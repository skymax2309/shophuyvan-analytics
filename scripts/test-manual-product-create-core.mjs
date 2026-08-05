import assert from 'node:assert/strict'
import { buildManualProductCreatePreview, normalizeManualProductCreatePayload } from '../apps/worker-api/src/core/products/manual-product-create-core.js'

function basePayload(overrides = {}) {
  return {
    product_name: 'Kệ bếp chống gỉ',
    parent_sku: 'KE-BEP-01',
    tags: ['Nhà bếp', 'Chống gỉ', 'Nhà bếp'],
    weight_g: '',
    length_cm: 24,
    width_cm: '',
    height_cm: 18,
    variant_groups: [],
    variants: [{
      sku: 'KE-BEP-01',
      variant_name: '',
      sale_price: 0,
      cost_invoice: '',
      cost_real: 12000,
      stock_main: 0,
      stock_sub: '',
      min_stock: ''
    }],
    ...overrides
  }
}

const single = normalizeManualProductCreatePayload(basePayload())
assert.equal(single.has_variants, false)
assert.equal(single.tags.length, 2)
assert.equal(single.weight_g, null)
assert.equal(single.width_cm, null)
assert.equal(single.variants[0].sale_price, 0)
assert.equal(single.variants[0].stock_main, 0)
assert.equal(single.variants[0].stock_sub, null)
assert.equal(single.variants[0].stock, null)
assert.equal(single.variants[0].min_stock, null)

const matrix = buildManualProductCreatePreview(basePayload({
  parent_sku: 'KE-BEP',
  variant_groups: [{ name: 'Màu', options: ['Đen', 'Trắng'] }],
  variants: [
    { sku: 'KE-BEP-DEN', variant_name: 'Đen', stock_main: 4, stock_sub: 1, min_stock: 2 },
    { sku: 'KE-BEP-TRANG', variant_name: 'Trắng', stock_main: 0, stock_sub: 0, min_stock: 0 }
  ]
}))
assert.equal(matrix.summary.sku_count, 2)
assert.equal(matrix.summary.marketplace_action, 'none')
assert.equal(matrix.product.has_variants, true)
assert.equal(matrix.product.variants[0].stock, 5)
assert.equal(matrix.product.variants[1].min_stock, 0)

assert.throws(() => normalizeManualProductCreatePayload(basePayload({
  parent_sku: 'KE-BEP',
  variant_groups: [{ name: 'Màu', options: ['Đen', 'Trắng'] }],
  variants: [{ sku: 'KE-BEP-01', variant_name: 'Đen' }, { sku: 'ke-bep-01', variant_name: 'Trắng' }]
})), /không được trùng/)
assert.throws(() => normalizeManualProductCreatePayload(basePayload({
  variant_groups: [{ name: 'Màu', options: ['Đen'] }],
  variants: [{ sku: 'KE-BEP-01', variant_name: 'Đen', stock_main: -1 }]
})), /không được âm/)

console.log('manual-product-create-core: ok')
