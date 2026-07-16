import assert from 'node:assert/strict'
import { getPublicSiteProduct } from '../apps/worker-api/src/core/products/public-site-catalog-core.js'

const productImages = [
  'https://cf.shopee.vn/file/vn-11134207-81ztc-mo7kd3fvhjib8a',
  'https://cf.shopee.vn/file/vn-11134207-81ztc-mp36hhcqvtam6e',
  'https://cf.shopee.vn/file/vn-11134207-81ztc-mp36k9dnvuo04c',
  'https://cf.shopee.vn/file/vn-11134207-81ztc-mp36hhhcfswb52',
  'https://cf.shopee.vn/file/vn-11134207-7r98o-lviq4zbogej126',
  'https://cf.shopee.vn/file/vn-11134207-7r98o-lviq4zboht3hd7',
  'https://cf.shopee.vn/file/vn-11134207-7r98o-lviq4zboj7nx8f',
  'https://cf.shopee.vn/file/vn-11134207-7r98o-lviq4zbonfd9b0',
  'https://cf.shopee.vn/file/vn-11134207-81ztc-mp36hq9pc4r16e'
]

const variantImages = [
  'https://cf.shopee.vn/file/21a8381997218103455a2c0980affc83',
  'https://cf.shopee.vn/file/vn-11134207-7ra0g-m7n0www8bycxb1',
  'https://cf.shopee.vn/file/vn-11134207-820l4-mfdltiw13jt61a'
]

function catalogRow(overrides = {}) {
  return {
    product_sku: '1 MAY HUT XANH',
    internal_sku: '1 MAY HUT XANH',
    product_name: 'May Hut Chan Khong Nho Gon K148',
    description: 'Mo ta san pham K148',
    images: JSON.stringify(productImages),
    product_image_url: productImages[0],
    video_url: 'https://down-ws-sg.vod.susercontent.com/api/v4/11110105/mms/vn-11110105-6ke14-lty9w8m05pnl1c.16000081723308287.mp4',
    product_stock: 10,
    platform: 'shopee',
    shop: 'chihuy2309',
    platform_sku: '1 MAY HUT XANH',
    platform_product_id: '3124379936',
    platform_variation_id: '43198439732',
    variation_product_name: 'May Hut Chan Khong Nho Gon K148',
    variation_name: 'May Hut Xanh Pro',
    variation_image_url: variantImages[0],
    price: 209000,
    discount_price: 209000,
    variation_stock: 10,
    sale_count: 100,
    comment_count: 12,
    rating_star: 4.9,
    review_count: 12,
    review_rating_avg: 4.9,
    updated_at: '2026-07-09 10:00:00',
    ...overrides
  }
}

const rows = [
  catalogRow({ shop: 'chihuy2309', platform_product_id: '3124379936', variation_image_url: variantImages[0] }),
  catalogRow({ shop: 'khogiadungcona', platform_product_id: '6753705291', variation_image_url: variantImages[1] }),
  catalogRow({ shop: 'chihuy1984', platform_product_id: '6208077680', variation_image_url: variantImages[2] })
]

const productColumns = [
  'sku',
  'product_name',
  'description',
  'images',
  'image_url',
  'video_url',
  'stock',
  'updated_at'
]

function prepare(sql) {
  const executeAll = async () => {
    if (sql.startsWith('PRAGMA table_info(products)')) {
      return { results: productColumns.map(name => ({ name })) }
    }
    if (sql.includes('FROM products p')) return { results: rows }
    return { results: [] }
  }
  return {
    all: executeAll,
    bind: (...params) => ({
      async first() {
        if (sql.includes('sqlite_master')) {
          const table = params[0]
          return ['products', 'product_variations', 'marketplace_product_catalog_snapshots', 'marketplace_product_reviews'].includes(table)
            ? { name: table }
            : null
        }
        if (sql.includes('COUNT(*) AS total')) return { total: rows.length }
        return null
      },
      all: executeAll
    })
  }
}

const env = { DB: { prepare } }
const product = await getPublicSiteProduct(env, 'K148')

assert.equal(product.id, 'K148')
assert.equal(product.variant_count, 1)
assert.equal(product.images.length, productImages.length + 1)
assert.deepEqual(product.detail_images, productImages.slice(1))
assert.deepEqual(product.description_images, productImages.slice(1))
assert.equal(product.images.includes(variantImages[0]), true)
assert.equal(product.images.includes(variantImages[1]), false)
assert.equal(product.images.includes(variantImages[2]), false)
assert.equal(product.description_images.includes(variantImages[1]), false)
assert.equal(product.description_images.includes(variantImages[2]), false)

console.log('public site catalog media test passed')
