import assert from 'node:assert/strict'
import {
  extractModelCode,
  extractModelCodes,
  filterAvailablePublicProducts,
  groupPublicProducts
} from '../apps/worker-api/src/core/products/public-site-catalog-grouping.js'
import { canonicalPublicCatalogLookupId, publicProductFromRow } from '../apps/worker-api/src/core/products/public-site-catalog-core.js'

function product(overrides = {}) {
  const sku = overrides.sku || 'SKU'
  const title = overrides.title || sku
  const listingId = overrides.platform_product_id !== undefined
    ? overrides.platform_product_id
    : (overrides.listingId || sku)
  const variantId = overrides.platform_variation_id || `${sku}-variant`
  const variantName = overrides.variant_name || title
  return {
    id: overrides.id || sku,
    key: overrides.id || sku,
    sku,
    platform_sku: overrides.platform_sku || sku.toLowerCase(),
    platform: 'shopee',
    shop: overrides.shop || 'chihuy1984',
    platform_product_id: listingId,
    platform_variation_id: variantId,
    title,
    name: title,
    image: overrides.image || `https://example.test/${sku}.jpg`,
    images: overrides.image ? [overrides.image] : [`https://example.test/${sku}.jpg`],
    product_images: overrides.product_images || [],
    detail_images: overrides.detail_images || [],
    description_images: overrides.description_images || [],
    price: overrides.price || 10000,
    price_display: overrides.price || 10000,
    price_final: overrides.price || 10000,
    stock: overrides.stock === undefined ? 1 : overrides.stock,
    sold: overrides.sold || 1,
    sold_count: overrides.sold || 1,
    total_sold: overrides.sold || 1,
    rating: overrides.rating || 5,
    rating_avg: overrides.rating || 5,
    rating_count: overrides.rating_count || 1,
    review_count: overrides.rating_count || 1,
    variants: [
      {
        id: variantId,
        sku,
        platform_sku: overrides.platform_sku || sku.toLowerCase(),
        name: variantName,
        title: variantName,
        price: overrides.price || 10000,
        sale_price: overrides.price || 10000,
        price_sale: overrides.price || 10000,
        stock: overrides.stock === undefined ? 1 : overrides.stock,
        image: overrides.variant_image || overrides.image || `https://example.test/${sku}-variant.jpg`,
        images: overrides.variant_image ? [overrides.variant_image] : [],
        platform_product_id: listingId,
        platform_variation_id: variantId,
        platform: 'shopee',
        shop: overrides.shop || 'chihuy1984',
        sold: overrides.sold || 1,
        sold_count: overrides.sold || 1,
        total_sold: overrides.sold || 1,
        rating: overrides.rating || 5,
        rating_avg: overrides.rating || 5,
        rating_count: overrides.rating_count || 1,
        review_count: overrides.rating_count || 1
      }
    ],
    legacy_ids: [sku, listingId, variantId].filter(Boolean)
  }
}

assert.equal(extractModelCode('20BOTACKE5X30MMK243'), 'K243')
assert.equal(extractModelCode('20BOTACKE5X30MMH243'), 'K243')
assert.equal(extractModelCode('H269'), 'K269')
assert.equal(extractModelCode('K269'), 'K269')
assert.equal(extractModelCode('H54'), 'K54')
assert.equal(extractModelCode('K54'), 'K54')
assert.deepEqual(extractModelCodes('K054 K54'), ['K54'])
assert.equal(canonicalPublicCatalogLookupId('H269'), 'K269')
assert.equal(canonicalPublicCatalogLookupId('K269'), 'K269')
assert.equal(canonicalPublicCatalogLookupId('H54'), 'K54')
assert.equal(canonicalPublicCatalogLookupId('K54'), 'K54')
assert.deepEqual(extractModelCodes('REMOTEK242K102'), ['K242', 'K102'])
assert.equal(extractModelCode('REMOTEK242K102'), '')

const listingRow = publicProductFromRow({
  product_sku: '233418_COMBO_50_BO_TAC_KE_VIT_8MMX_60MM',
  product_name: '50Bo 8mmx60mm+ Vit',
  catalog_product_name: 'BỘ 50 Tắc Kê Sắt + 50 Vít Chịu Lực K243',
  variation_product_name: 'BỘ 50 Tắc Kê Sắt + 50 Vít Chịu Lực K243',
  variation_name: '50Bộ 8mmx60mm+ Vít',
  platform: 'shopee',
  shop: 'chihuy2309',
  platform_product_id: '28883656335',
  platform_variation_id: '243197874725',
  platform_sku: '527040_50_bo_kt_8mm_x_60mm'
})
assert.equal(listingRow.title, 'BỘ 50 Tắc Kê Sắt + 50 Vít Chịu Lực K243')

const modelMatchRow = groupPublicProducts([
  publicProductFromRow({
    product_sku: '1_DUI_DEN_DK_K84',
    product_name: 'ĐUI ĐÈN DK K84',
    catalog_product_name: 'Đui Đèn Thông Minh E27 Điều Khiển Từ Xa K84',
    platform: 'shopee',
    shop: 'chihuy1984',
    platform_product_id: '2907252325',
    platform_variation_id: '290174216058'
  })
])
assert.equal(modelMatchRow[0].product_group_key, 'model:K84')

const catalogNameWinsSkuRow = publicProductFromRow({
  product_sku: '1_DUI_DEN_DK_K84',
  product_name: 'ĐUI ĐÈN DK K84',
  variation_product_name: 'ĐUI ĐÈN DK K84',
  catalog_product_name: 'Đui Đèn Thông Minh E27 Điều Khiển Từ Xa K84',
  platform: 'shopee',
  shop: 'chihuy1984',
  platform_product_id: '2907252325',
  platform_variation_id: '290174216058'
})
assert.equal(catalogNameWinsSkuRow.title, 'Đui Đèn Thông Minh E27 Điều Khiển Từ Xa K84')

const catalogTitleGroup = groupPublicProducts([
  publicProductFromRow({
    product_sku: '1_MAY_HUT_XANH_K148',
    product_name: '1 MAY HUT XANH',
    variation_product_name: 'May Hut Xanh Pro K148',
    variation_name: 'May Hut Xanh Pro K148',
    catalog_product_name: 'May Hut Chan Khong Nho Gon Tien Mang Theo Di Du Lich Giup Tiet Kiem Khong Gian K148',
    platform: 'shopee',
    shop: 'chihuy2309',
    platform_product_id: '3124379936',
    platform_variation_id: '3124379936'
  })
])
assert.equal(catalogTitleGroup[0].title, 'May Hut Chan Khong Nho Gon Tien Mang Theo Di Du Lich Giup Tiet Kiem Khong Gian')
assert.equal(catalogTitleGroup[0].title.includes('K148'), false)

const skuOnlyRow = publicProductFromRow({
  product_sku: '162114_COMBO_2_LO_YUHAO_268G',
  product_name: '162114_COMBO_2_LO_YUHAO_268G',
  platform: '',
  shop: ''
})
assert.equal(skuOnlyRow.title, 'COMBO 2 LO YUHAO 268G')
const skuOnlyGroup = groupPublicProducts([skuOnlyRow])
assert.equal(skuOnlyGroup[0].title, 'YUHAO 268G')

const k265 = groupPublicProducts([
  product({ sku: '1_MUIKHOAN_10MM_K265', title: '1 MUIKHOAN 10MM K265', platform_product_id: '28581579375', platform_variation_id: '10' }),
  product({ sku: '1_MUIKHOAN_12MM_K265', title: '1 MUIKHOAN 12MM K265', platform_product_id: '28581579375', platform_variation_id: '12' }),
  product({ sku: '1_MUI_KHOAN_6MM_K265', title: '1 MUI KHOAN 6MM K265', platform_product_id: '24393383787', platform_variation_id: '6' }),
  product({ sku: '205706_COMBO_4_MUI_6_8_10_12MM_K265', title: 'COMBO 6-8-10-12MM', platform_product_id: '24393383787', platform_variation_id: 'combo' })
])
assert.equal(k265.length, 1)
assert.equal(k265[0].id, 'K265')
assert.equal(k265[0].variant_count, 4)
assert.equal(k265[0].title, 'MUI KHOAN')
assert.equal(/10MM|12MM|6MM/.test(k265[0].title), false)

const k243 = groupPublicProducts([
  product({ sku: '20BOTACKE5X30MMK243', platform_sku: '20BOTACKE5X30MMH243', title: '20 BO KT 5mm X 30mm', platform_product_id: '25168640503', platform_variation_id: '20' }),
  product({ sku: '40TACKE5X30MMK243', title: '40 TAC KE 5mm x 30mm', platform_product_id: '29106645772', platform_variation_id: '40' })
])
assert.equal(k243.length, 1)
assert.equal(k243[0].id, 'K243')
assert.equal(k243[0].product_model_code, 'K243')
assert.equal(k243[0].title, 'TAC KE')

const hk269 = groupPublicProducts([
  product({ sku: 'SAN_PHAM_H269', title: 'San pham H269', platform_product_id: '269-h', platform_variation_id: 'h' }),
  product({ sku: 'SAN_PHAM_K269', title: 'San pham K269', platform_product_id: '269-k', platform_variation_id: 'k' })
])
assert.equal(hk269.length, 1)
assert.equal(hk269[0].product_group_key, 'model:K269')
assert.equal(hk269[0].product_model_code, 'K269')

const hk54 = groupPublicProducts([
  product({ sku: 'SAN_PHAM_H54', title: 'San pham H54', platform_product_id: '54-h', platform_variation_id: 'h' }),
  product({ sku: 'SAN_PHAM_K54', title: 'San pham K54', platform_product_id: '54-k', platform_variation_id: 'k' })
])
assert.equal(hk54.length, 1)
assert.equal(hk54[0].product_group_key, 'model:K54')
assert.equal(hk54[0].product_model_code, 'K54')

const remote = groupPublicProducts([
  product({ sku: 'REMOTEK242K102', title: '1 Remote', variant_name: '1 Remote khong mach', platform_product_id: '42473565023', platform_variation_id: 'remote-a' }),
  product({ sku: 'REMOTEK242K102', title: '1 Remote', variant_name: '1 Remote', platform_product_id: '43573109988', platform_variation_id: 'remote-b', shop: 'chihuy2309' })
])
assert.equal(remote.length, 1)
assert.equal(remote[0].ambiguous_model_code, true)
assert.equal(remote[0].product_group_key, 'sku:remotek242k102')
assert.equal(remote[0].title, 'Remote')

const combo = groupPublicProducts([
  product({ sku: '233418_COMBO_50_BO_TAC_KE_VIT_8MMX_60MM', title: '50Bo 8mmx60mm+ Vit', platform_product_id: '28883656335', platform_variation_id: 'combo-a' }),
  product({ sku: '233418_COMBO_50_BO_TAC_KE_VIT_8MMX_60MM', title: '50Bo 8mmx60mm+ Vit', platform_product_id: '28083598775', platform_variation_id: 'combo-b', shop: 'chihuy2309' }),
  product({ sku: '233418_COMBO_50_BO_TAC_KE_VIT_8MMX_60MM', title: '50Bo 8mmx60mm+ Vit', platform_product_id: '27683656363', platform_variation_id: 'combo-c', shop: 'phambich2312' })
])
assert.equal(combo.length, 1)
assert.equal(combo[0].product_group_key, 'sku:233418 combo 50 bo tac ke vit 8mmx 60mm')
assert.equal(/^50/.test(combo[0].title), false)

const listingFamily = groupPublicProducts([
  product({ sku: 'PINSAC_2PIN2000', title: 'pin AA2000mAh', platform_product_id: '14026905450', platform_variation_id: '2000-a' }),
  product({ sku: 'PINSAC_2PIN3300', title: 'pin AA3300mAh', platform_product_id: '14026905450', platform_variation_id: '3300-a' }),
  product({ sku: 'PINSAC_2PIN2000', title: 'pin AA2000mAh', platform_product_id: '13564716780', platform_variation_id: '2000-b' }),
  product({ sku: 'PINSAC_2PIN3300', title: 'pin AA3300mAh', platform_product_id: '13564716780', platform_variation_id: '3300-b' })
])
assert.equal(listingFamily.length, 1)
assert.equal(listingFamily[0].product_group_key, 'listing:shopee-chihuy1984-13564716780')
assert.equal(listingFamily[0].variant_count, 2)
assert.deepEqual(new Set(listingFamily[0].variants.map(variant => variant.sku)), new Set(['PINSAC_2PIN2000', 'PINSAC_2PIN3300']))

const yuhaoDetailImages = [
  'https://example.test/yuhao-detail-1.jpg',
  'https://example.test/yuhao-detail-2.jpg',
  'https://example.test/yuhao-detail-3.jpg'
]
const yuhaoFamily = groupPublicProducts([
  product({ sku: '1 LỌ YUHAO 268G', title: 'LỌ YUHAO 268G', platform_product_id: '', platform_variation_id: 'yuhao-1', detail_images: yuhaoDetailImages, stock: 761 }),
  product({ sku: '162114_COMBO_2_LO_YUHAO_268G', title: 'combo 2 lo yuhao 268g', platform_product_id: '', platform_variation_id: 'yuhao-2', detail_images: yuhaoDetailImages, stock: 378 }),
  product({ sku: '162115_COMBO_3_LO_YUHAO_268G', title: 'combo 3 lo yuhao 268g', platform_product_id: '', platform_variation_id: 'yuhao-3', detail_images: yuhaoDetailImages, stock: 234 }),
  product({ sku: '162116_COMBO_4_LO_YUHAO_268G', title: 'combo 4 lo yuhao 268g', platform_product_id: '', platform_variation_id: 'yuhao-4', detail_images: yuhaoDetailImages, stock: 170 })
])
assert.equal(yuhaoFamily.length, 1)
assert.match(yuhaoFamily[0].id, /^SP-yuhao-268g-[a-z0-9]+$/)
assert.equal(yuhaoFamily[0].variant_count, 4)
assert.equal(yuhaoFamily[0].title.toLocaleLowerCase('vi'), 'yuhao 268g')
assert.deepEqual(new Set(yuhaoFamily[0].variants.map(variant => variant.sku)), new Set([
  '1 LỌ YUHAO 268G',
  '162114_COMBO_2_LO_YUHAO_268G',
  '162115_COMBO_3_LO_YUHAO_268G',
  '162116_COMBO_4_LO_YUHAO_268G'
]))
assert.deepEqual(yuhaoFamily[0].variants.map(variant => variant.name), [
  '1 lọ',
  'Combo 2 lọ',
  'Combo 3 lọ',
  'Combo 4 lọ'
])
assert.equal(canonicalPublicCatalogLookupId(yuhaoFamily[0].id), 'yuhao 268g')

const sharedSingleImage = ['https://example.test/shared-template.jpg']
const unrelatedProducts = groupPublicProducts([
  product({ sku: 'UNRELATED-A', title: 'Sản phẩm A', platform_product_id: '', detail_images: sharedSingleImage }),
  product({ sku: 'UNRELATED-B', title: 'Sản phẩm B', platform_product_id: '', detail_images: sharedSingleImage })
])
assert.equal(unrelatedProducts.length, 2)

const stockStates = groupPublicProducts([
  product({ sku: 'AVAILABLE', title: 'Còn hàng', stock: 5 }),
  product({ sku: 'SOLD-OUT', title: 'Hết hàng', stock: 0 }),
  product({ sku: 'UNKNOWN-STOCK', title: 'Chưa có dữ liệu kho', stock: null })
])
assert.equal(stockStates.find(item => item.sku === 'SOLD-OUT').stock_total, 0)
assert.equal(stockStates.find(item => item.sku === 'UNKNOWN-STOCK').stock_total, null)
assert.deepEqual(filterAvailablePublicProducts(stockStates).map(item => item.sku), ['AVAILABLE'])

const variationStockWins = publicProductFromRow({
  product_sku: 'VARIATION-STOCK-WINS',
  product_name: 'Tồn phân loại là nguồn hiển thị',
  product_stock: 0,
  variation_stock: 7
})
assert.equal(variationStockWins.stock, 7)

const availablePage = filterAvailablePublicProducts([
  { sku: 'SOLD-OUT-FIRST', stock_total: 0 },
  { sku: 'AVAILABLE-A', stock_total: 3 },
  { sku: 'AVAILABLE-B', stock_total: 2 },
  { sku: 'AVAILABLE-C', stock_total: 1 }
], 2)
assert.deepEqual(availablePage.map(item => item.sku), ['AVAILABLE-A', 'AVAILABLE-B'])

console.log('public site catalog grouping test passed')
