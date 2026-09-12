import assert from 'node:assert/strict'
import {
  buildProductRootBackfillPlan,
  collectListingSkus,
  computeRootInventory,
  planSourceLink
} from '../apps/worker-api/src/core/products/website-publication/root-planner.js'
import {
  resolveInheritedValue,
  resolveWebsiteProductState
} from '../apps/worker-api/src/core/products/website-publication/profile-core.js'
import {
  normalizeWebsiteProfilePatch
} from '../apps/worker-api/src/core/products/website-publication/profile-mutation-core.js'
import {
  composeWebsitePublicationRecord
} from '../apps/worker-api/src/core/products/website-publication/read-model.js'
import {
  publicProductFromWebsiteRecord
} from '../apps/worker-api/src/core/products/website-publication/public-read-model.js'

const products = [
  { sku: 'PARENT-A', is_parent: 1, stock: 999 },
  { sku: 'A-RED', parent_sku: 'PARENT-A', stock_main: 3, stock_sub: 2 },
  { sku: 'A-BLUE', parent_sku: 'PARENT-A', stock: 4 },
  { sku: 'SINGLE-1', stock_main: 1, stock_sub: 2 },
  {
    sku: 'COMBO-1',
    is_combo: 1,
    combo_items: JSON.stringify([
      { sku: 'SINGLE-1', qty: 1 },
      { sku: 'A-RED', qty: 2 }
    ])
  }
]

const plan = await buildProductRootBackfillPlan(products, [])
assert.equal(plan.groups.length, 3)
assert.equal(plan.members.length, products.length)
assert.equal(new Set(plan.members.map(row => row.sku)).size, products.length)

const parentRoot = plan.groups.find(group => group.member_skus.includes('PARENT-A'))
assert.ok(parentRoot)
assert.equal(parentRoot.root_kind, 'merged_group')
assert.deepEqual(new Set(parentRoot.member_skus), new Set(['PARENT-A', 'A-RED', 'A-BLUE']))

const comboRoot = plan.groups.find(group => group.member_skus.includes('COMBO-1'))
assert.equal(comboRoot.root_kind, 'combo')

const inventory = computeRootInventory(products, plan.members)
assert.equal(inventory[parentRoot.root_id].available_stock, 9)
assert.equal(inventory[comboRoot.root_id].available_stock, 2)

const rerun = await buildProductRootBackfillPlan(products, plan.members)
assert.equal(rerun.groups.length, 0)
assert.equal(rerun.members.length, 0)
assert.equal(rerun.already_mapped, products.length)

const listing = {
  item_sku: 'PARENT-A',
  variations: JSON.stringify([
    { sku: 'A-RED' },
    { sku: 'A-BLUE' },
    { sku: 'A-RED' }
  ])
}
assert.deepEqual(collectListingSkus(listing), ['PARENT-A', 'A-RED', 'A-BLUE'])

const exactLink = planSourceLink(listing, plan.members)
assert.equal(exactLink.relationship_status, 'linked')
assert.equal(exactLink.root_id, parentRoot.root_id)

const ambiguousLink = planSourceLink({
  item_sku: 'A-RED',
  variations: JSON.stringify([{ sku: 'SINGLE-1' }])
}, plan.members)
assert.equal(ambiguousLink.relationship_status, 'ambiguous')
assert.equal(ambiguousLink.root_id, null)
assert.equal(ambiguousLink.candidate_root_ids.length, 2)

const pendingLink = planSourceLink({ item_sku: 'UNKNOWN-9', variations: '[]' }, plan.members)
assert.equal(pendingLink.relationship_status, 'pending')
assert.equal(pendingLink.root_id, null)

const caseSensitivePlan = await buildProductRootBackfillPlan([
  { sku: 'case_parent_k1', is_parent: 1, stock: 0 },
  { sku: 'CASE_PARENT_K1', parent_sku: 'case_parent_k1', stock_main: 7 }
], [])
assert.equal(caseSensitivePlan.groups.length, 1)
assert.equal(caseSensitivePlan.members.length, 2)
assert.equal(new Set(caseSensitivePlan.members.map(member => member.membership_id)).size, 2)
assert.deepEqual(new Set(caseSensitivePlan.members.map(member => member.sku)), new Set(['case_parent_k1', 'CASE_PARENT_K1']))
const caseInventory = computeRootInventory([
  { sku: 'case_parent_k1', is_parent: 1, stock: 0 },
  { sku: 'CASE_PARENT_K1', parent_sku: 'case_parent_k1', stock_main: 7 }
], caseSensitivePlan.members)
assert.equal(caseInventory[caseSensitivePlan.groups[0].root_id].available_stock, 7)

const existingCaseChild = caseSensitivePlan.members.find(member => member.sku === 'CASE_PARENT_K1')
const caseRepairPlan = await buildProductRootBackfillPlan([
  { sku: 'case_parent_k1', is_parent: 1, stock: 0 },
  { sku: 'CASE_PARENT_K1', parent_sku: 'case_parent_k1', stock_main: 7 }
], [existingCaseChild])
assert.equal(caseRepairPlan.groups.length, 0)
assert.equal(caseRepairPlan.members.length, 1)
assert.equal(caseRepairPlan.members[0].sku, 'case_parent_k1')
assert.equal(caseRepairPlan.members[0].root_id, existingCaseChild.root_id)

const sameRootCaseLink = planSourceLink({ item_sku: 'case_parent_k1' }, caseSensitivePlan.members)
assert.equal(sameRootCaseLink.relationship_status, 'linked')
assert.equal(sameRootCaseLink.root_id, caseSensitivePlan.groups[0].root_id)
const splitRootCaseLink = planSourceLink({ item_sku: 'case_parent_k1' }, [
  { ...caseSensitivePlan.members[0], root_id: 'root-lower' },
  { ...caseSensitivePlan.members[1], root_id: 'root-upper' }
])
assert.equal(splitRootCaseLink.relationship_status, 'ambiguous')
assert.deepEqual(new Set(splitRootCaseLink.candidate_root_ids), new Set(['root-lower', 'root-upper']))

const conflictPlan = await buildProductRootBackfillPlan([
  { sku: 'conflict_parent', is_parent: 1 },
  { sku: 'CONFLICT_PARENT', parent_sku: 'conflict_parent', stock: 2 },
  { sku: 'CONFLICT-NEW', parent_sku: 'conflict_parent', stock: 3 }
], [
  { membership_id: 'conflict-lower', root_id: 'root-lower', sku: 'conflict_parent', status: 'active' },
  { membership_id: 'conflict-upper', root_id: 'root-upper', sku: 'CONFLICT_PARENT', status: 'active' }
])
assert.equal(conflictPlan.conflicts.length, 1)
assert.equal(conflictPlan.members.length, 0)
assert.deepEqual(new Set(conflictPlan.conflicts[0].root_ids), new Set(['root-lower', 'root-upper']))
assert.deepEqual(conflictPlan.conflicts[0].unmapped_skus, ['CONFLICT-NEW'])

const comboCaseProducts = [
  { sku: 'component-exact', stock: 5 },
  { sku: 'COMPONENT-EXACT', stock: 9 },
  { sku: 'COMBO-EXACT', is_combo: 1, combo_items: JSON.stringify([{ sku: 'component-exact', qty: 1 }]) },
  { sku: 'COMBO-MISMATCH', is_combo: 1, combo_items: JSON.stringify([{ sku: 'Component-Exact', qty: 1 }]) }
]
const comboCaseMemberships = [
  { root_id: 'root-combo-exact', sku: 'COMBO-EXACT', member_role: 'primary', status: 'active' },
  { root_id: 'root-combo-mismatch', sku: 'COMBO-MISMATCH', member_role: 'primary', status: 'active' }
]
const comboCaseInventory = computeRootInventory(comboCaseProducts, comboCaseMemberships)
assert.equal(comboCaseInventory['root-combo-exact'].available_stock, 5)
assert.equal(comboCaseInventory['root-combo-mismatch'].available_stock, 0)

const nbspInventory = computeRootInventory(
  [{ sku: 'SKU\u00a0NBSP', stock_main: 4 }],
  [{ root_id: 'root-nbsp', sku: 'SKU NBSP', member_role: 'primary', status: 'active' }]
)
assert.equal(nbspInventory['root-nbsp'].available_stock, 4)

assert.equal(resolveInheritedValue(null, 'Ten tu Shopee'), 'Ten tu Shopee')
assert.equal(resolveInheritedValue('', 'Ten tu Shopee'), '')
assert.deepEqual(resolveInheritedValue(null, ['source.jpg']), ['source.jpg'])
assert.deepEqual(resolveInheritedValue([], ['source.jpg']), [])

assert.equal(resolveWebsiteProductState({
  root_status: 'active',
  publication_status: 'published',
  available_stock: 8,
  primary_source_link_id: 'src-1',
  source_relationship_status: 'linked',
  source_listing_status: 'NORMAL',
  effective_title: 'San pham A'
}), 'published')

assert.equal(resolveWebsiteProductState({
  root_status: 'active',
  publication_status: 'published',
  available_stock: 0,
  primary_source_link_id: 'src-1',
  source_relationship_status: 'linked',
  source_listing_status: 'NORMAL',
  effective_title: 'San pham A'
}), 'out_of_stock')

assert.equal(resolveWebsiteProductState({
  root_status: 'active',
  publication_status: 'published',
  available_stock: 8,
  primary_source_link_id: '',
  source_relationship_status: 'pending',
  effective_title: ''
}), 'pending_link')

assert.equal(resolveWebsiteProductState({
  root_status: 'active',
  publication_status: 'published',
  available_stock: 8,
  primary_source_link_id: 'src-1',
  source_relationship_status: 'linked',
  source_listing_status: 'UNLIST',
  effective_title: 'San pham A'
}), 'source_stale')

assert.deepEqual(normalizeWebsiteProfilePatch({
  expected_version: 3,
  title_override: null,
  image_urls_override: [],
  publication_status: 'published'
}), {
  expected_version: 3,
  changes: {
    title_override: null,
    image_urls_override_json: '[]',
    publication_status: 'published'
  }
})

assert.throws(
  () => normalizeWebsiteProfilePatch({ expected_version: 0, publication_status: 'published' }),
  /WEBSITE_PROFILE_VERSION_REQUIRED/
)
assert.throws(
  () => normalizeWebsiteProfilePatch({ expected_version: 1, publication_status: 'live_now' }),
  /WEBSITE_PROFILE_STATUS_INVALID/
)

const composed = composeWebsitePublicationRecord({
  root: { root_id: 'root-1', root_kind: 'single', status: 'active' },
  profile: {
    root_id: 'root-1',
    primary_source_link_id: 'src-1',
    title_override: null,
    description_override: null,
    image_urls_override_json: '[]',
    video_url_override: null,
    category_id_override: null,
    slug: 'san-pham-a',
    publication_status: 'published',
    version: 2
  },
  source: {
    source_link_id: 'src-1',
    relationship_status: 'linked',
    source_listing_status: 'NORMAL',
    source_product_name: 'Sản phẩm A từ Shopee',
    source_description: 'Mô tả nguồn',
    source_images: '["https://example.test/source.jpg"]',
    source_video_url: 'https://example.test/source.mp4',
    source_category_id: '101'
  },
  members: [{ sku: 'A-1', member_role: 'primary', product_name: 'Tên kho' }],
  inventory: { available_stock: 6, member_stock: [{ sku: 'A-1', stock: 6 }] }
})

assert.equal(composed.effective_title, 'Sản phẩm A từ Shopee')
assert.deepEqual(composed.effective_images, [])
assert.equal(composed.effective_description, 'Mô tả nguồn')
assert.equal(composed.website_state, 'published')
assert.equal(composed.is_public, true)

const publicProduct = publicProductFromWebsiteRecord({
  ...composed,
  source: {
    ...composed.source,
    platform: 'shopee',
    shop: 'chihuy1984',
    platform_item_id: '9001',
    variations: [{
      variation_name: 'Màu xanh',
      sku: 'A-1',
      model_id: 'm-1',
      price: 129000,
      discount_price: 99000,
      image_url: 'https://example.test/blue.jpg'
    }]
  }
}, {
  sold: 45,
  rating_avg: 4.9,
  rating_count: 21
})

assert.equal(publicProduct.id, 'san-pham-a')
assert.equal(publicProduct.title, 'Sản phẩm A từ Shopee')
assert.equal(publicProduct.price, 99000)
assert.equal(publicProduct.stock_total, 6)
assert.equal(publicProduct.sold, 45)
assert.equal(publicProduct.rating_avg, 4.9)
assert.equal(publicProduct.variants.length, 1)
assert.equal(publicProduct.variants[0].stock, 6)

const rootShelfProduct = publicProductFromWebsiteRecord({
  root_id: 'K62',
  slug: 'k62',
  effective_title: 'Nón Gội Đầu Bé – Chất Liệu Mút Xốp Mềm',
  effective_description: '',
  effective_category_id: '100970',
  member_skus: ['MUGOIDAU_DETHUONGK62'],
  available_stock: 5,
  source: { variations: [] },
  variants: []
}, {}, 'Đồ dùng nhà tắm')
assert.notEqual(rootShelfProduct.category_id, 'dien-gia-dung')

const rootElectricalAccessory = publicProductFromWebsiteRecord({
  root_id: 'K185',
  slug: 'k185',
  effective_title: 'Ron Dán Chân Cửa Giữ Nhiệt Điều Hòa – Tiết Kiệm Điện',
  effective_description: '',
  effective_category_id: '',
  member_skus: ['K185'],
  available_stock: 5,
  source: { variations: [] },
  variants: []
}, {}, '')
assert.notEqual(rootElectricalAccessory.category_id, 'dien-gia-dung')

console.log('website publication core tests passed')
