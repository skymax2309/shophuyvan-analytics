import assert from 'node:assert/strict'
import {
  calculateAdjustedStock,
  mergeStockHistory,
  matchesStockCondition,
  normalizeStockReplacementChanges,
  pageLowStockProducts,
  productInternalStock
} from '../apps/worker-api/src/core/inventory/stock-adjustment-core.js'

assert.equal(productInternalStock({ stock: 7 }), 7)
assert.equal(productInternalStock({ stock: 99, stock_main: 3, stock_sub: 4 }), 7)
assert.equal(calculateAdjustedStock(8, 'set', 12), 12)
assert.equal(calculateAdjustedStock(8, 'add', 3), 11)
assert.equal(calculateAdjustedStock(8, 'subtract', 3), 5)
assert.throws(() => calculateAdjustedStock(2, 'subtract', 3), /âm/)
assert.throws(() => calculateAdjustedStock(2, 'unknown', 1), /không hợp lệ/)
assert.deepEqual(normalizeStockReplacementChanges([
  { sku: 'SKU-A', stock_main: 0, stock_sub: 4 },
  { sku: 'SKU-B', stock_main: 7, stock_sub: 0 }
]), [
  { sku: 'SKU-A', stock_main: 0, stock_sub: 4, stock_after: 4 },
  { sku: 'SKU-B', stock_main: 7, stock_sub: 0, stock_after: 7 }
])
assert.throws(() => normalizeStockReplacementChanges([{ sku: 'SKU-A', stock_main: -1, stock_sub: 0 }]), /không được âm/)

const row = { internal_stock: 5, min_stock: 8 }
assert.equal(matchesStockCondition(row, { field: 'internal_stock', operator: 'lte', value: 5 }), true)
assert.equal(matchesStockCondition(row, { field: 'min_stock', operator: 'gt', value: 8 }), false)
assert.throws(() => matchesStockCondition(row, { field: 'price', operator: 'eq', value: 1 }), /không hỗ trợ/)

const lowStockPage = pageLowStockProducts([
  { sku: 'A-EMPTY', product_name: 'Hết hàng', internal_stock: 0, min_stock: 5 },
  { sku: 'B-LOW', product_name: 'Sắp hết', internal_stock: 4, min_stock: 5 },
  { sku: 'C-OK', product_name: 'Đủ hàng', internal_stock: 12, min_stock: 5 },
  { sku: 'D-NEGATIVE', product_name: 'Âm kho', internal_stock: -2, min_stock: 5 }
], { limit: 2, offset: 0 })
assert.equal(lowStockPage.total, 3)
assert.deepEqual(lowStockPage.rows.map(item => item.sku), ['D-NEGATIVE', 'A-EMPTY'])
assert.equal(pageLowStockProducts(lowStockPage.rows, { query: 'a-empty' }).total, 1)
assert.equal(pageLowStockProducts(lowStockPage.rows).limit, 100)

const stockHistory = mergeStockHistory([
  {
    id: 5,
    sku: 'MANUAL-1',
    delta: -1,
    stock_before: 4,
    stock_after: 3,
    sync_result: 'not_applicable',
    created_at: '2026-07-26T08:00:00.000Z'
  },
  {
    id: 6,
    sku: 'FAILED-1',
    delta: -2,
    stock_before: 5,
    stock_after: 3,
    sync_result: 'failed',
    created_at: '2026-07-26T07:00:00.000Z'
  }
], [{
  movement_key: 'shop|order|ORDER-1|SKU-1|main',
  sku: 'SKU-1',
  order_id: 'ORDER-1',
  delta: -3,
  created_at: '2026-07-26T09:00:00.000Z'
}])
assert.equal(stockHistory[0].entry_type, 'order_movement')
assert.equal(stockHistory[0].display_status, 'Đã ghi nhận từ đơn')
assert.equal(stockHistory[0].display_reason, 'Biến động tồn kho từ đơn hàng')
assert.equal(stockHistory[0].stock_after, null)
assert.equal(mergeStockHistory(stockHistory, [], { filter: 'sync_failed' }).length, 1)

console.log('stock-adjustment-core tests passed')
