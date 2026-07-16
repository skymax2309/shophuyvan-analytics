import assert from 'node:assert/strict'
import {
  buildWebsiteRootMergePreview,
  createWebsiteRootMergeToken
} from '../apps/worker-api/src/core/products/website-publication/root-merge-planner.js'

const source = {
  source_link_id: 'src_shopee_chihuy1984_1001',
  platform: 'shopee',
  shop: 'chihuy1984',
  platform_item_id: '1001',
  relationship_status: 'ambiguous',
  candidate_root_ids_json: JSON.stringify(['root-a', 'root-b', 'root-c']),
  matched_skus_json: JSON.stringify(['K185-XAM', 'K185-TRANG', 'K185-NAU']),
  product_name: 'Ron PVC chan khe ho K185',
  item_status: 'NORMAL',
  updated_at: '2026-07-10 18:00:00'
}

const roots = [
  { root_id: 'root-a', root_kind: 'single', status: 'active', updated_at: '2026-07-10 17:00:00' },
  { root_id: 'root-b', root_kind: 'single', status: 'active', updated_at: '2026-07-10 17:00:00' },
  { root_id: 'root-c', root_kind: 'single', status: 'active', updated_at: '2026-07-10 17:00:00' }
]

const members = [
  { membership_id: 'm-a', root_id: 'root-a', sku: 'K185-XAM', member_role: 'primary', product_name: 'Mau xam', available_stock: 8 },
  { membership_id: 'm-b', root_id: 'root-b', sku: 'K185-TRANG', member_role: 'primary', product_name: 'Mau trang', available_stock: 5 },
  { membership_id: 'm-c', root_id: 'root-c', sku: 'K185-NAU', member_role: 'primary', product_name: 'Mau nau', available_stock: 0 }
]

const profiles = [
  { root_id: 'root-a', publication_status: 'draft', version: 1 },
  { root_id: 'root-b', title_override: 'Ten website da sua', publication_status: 'published', version: 3 },
  { root_id: 'root-c', publication_status: 'draft', version: 1 }
]

const preview = buildWebsiteRootMergePreview({ source, roots, members, profiles })
assert.equal(preview.can_merge, true)
assert.equal(preview.survivor_root_id, 'root-b')
assert.deepEqual(preview.absorbed_root_ids, ['root-a', 'root-c'])
assert.equal(preview.root_count, 3)
assert.equal(preview.member_count, 3)
assert.equal(preview.available_stock, 13)
assert.equal(preview.source.platform_item_id, '1001')
assert.equal(preview.roots.find(root => root.root_id === 'root-b').has_manual_content, true)

const tokenA = await createWebsiteRootMergeToken(preview)
const tokenB = await createWebsiteRootMergeToken(preview)
assert.equal(tokenA, tokenB)
assert.match(tokenA, /^merge_[a-f0-9]{32}$/)

const conflicting = buildWebsiteRootMergePreview({
  source,
  roots,
  members,
  profiles: [
    ...profiles,
    { root_id: 'root-c', description_override: 'Mo ta khac', publication_status: 'draft', version: 2 }
  ]
})
assert.equal(conflicting.can_merge, false)
assert.equal(conflicting.block_reason, 'WEBSITE_ROOT_MERGE_PROFILE_CONFLICT')
assert.deepEqual(new Set(conflicting.manual_profile_root_ids), new Set(['root-b', 'root-c']))

const alreadyLinked = buildWebsiteRootMergePreview({
  source: {
    ...source,
    relationship_status: 'linked',
    root_id: 'root-a',
    candidate_root_ids_json: JSON.stringify(['root-a'])
  },
  roots: [roots[0]],
  members: [members[0]],
  profiles: [profiles[0]]
})
assert.equal(alreadyLinked.can_merge, false)
assert.equal(alreadyLinked.block_reason, 'WEBSITE_ROOT_MERGE_NOT_REQUIRED')

console.log('website root merge tests passed')
