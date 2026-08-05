import assert from 'node:assert/strict'
import { normalizeManualComboCreatePayload, summarizeManualComboComponents } from '../apps/worker-api/src/core/products/manual-combo-create-core.js'

const combo = normalizeManualComboCreatePayload({
  product_name: 'Combo kệ bếp',
  sku: 'COMBO-KE-01',
  sale_price: 0,
  tags: ['combo', 'Nhà bếp', 'combo'],
  components: [{ sku: 'KE-01', qty: 2 }, { sku: 'MOC-01', qty: 1 }]
})

assert.equal(combo.sku, 'COMBO-KE-01')
assert.equal(combo.sale_price, 0, 'Giá 0 là dữ liệu thật')
assert.deepEqual(combo.tags, ['combo', 'Nhà bếp'])
assert.deepEqual(combo.components, [{ sku: 'KE-01', qty: 2 }, { sku: 'MOC-01', qty: 1 }])
assert.throws(() => normalizeManualComboCreatePayload({ product_name: 'Combo', sku: 'C-1', components: [{ sku: 'C-1', qty: 1 }] }), /không được tự chứa/)
assert.throws(() => normalizeManualComboCreatePayload({ product_name: 'Combo', sku: 'C-1', components: [] }), /ít nhất một SKU/)

const calculation = summarizeManualComboComponents([
  { sku: 'KE-01', qty: 2, sale_price: 12000, cost_invoice: 7000, cost_real: 8000, stock_total: 10 },
  { sku: 'MOC-01', qty: 3, sale_price: 5000, cost_invoice: 2000, cost_real: 2500, stock_total: 8 }
])
assert.equal(calculation.sale_price, 39000)
assert.equal(calculation.cost_invoice, 20000)
assert.equal(calculation.cost_real, 23500)
assert.equal(calculation.stock_total, 2)

console.log('manual combo create core: ok')
