import assert from 'node:assert/strict'
import { buildSkuListReadModel } from '../apps/worker-api/src/core/products/sku-list-read-model.js'

const rows = [
  { sku: 'PARENT-A', product_name: 'Kệ bếp A', is_parent: 1, sale_price: null, stock: null, stock_main: null, stock_sub: null, min_stock: null },
  { sku: 'A-RED', parent_sku: 'PARENT-A', product_name: 'Kệ bếp A đỏ', sale_price: 45000, stock: 0, stock_main: 0, stock_sub: 0, min_stock: 3 },
  { sku: 'A-BLUE', parent_sku: 'PARENT-A', product_name: 'Kệ bếp A xanh', sale_price: 55000, stock: null, stock_main: null, stock_sub: null, min_stock: null },
  { sku: 'LOW-1', product_name: 'Sản phẩm sắp hết', sale_price: 0, stock: 2, stock_main: 2, stock_sub: 0, min_stock: 3 },
  { sku: 'OUT-1', product_name: 'Sản phẩm hết hàng', sale_price: 12000, stock: 0, stock_main: 0, stock_sub: 0 },
  { sku: 'PART-1', product_name: 'Thành phần 1', sale_price: 15000, cost_invoice: 7000, cost_real: 8000, stock: 8, stock_main: 8, stock_sub: 0 },
  { sku: 'PART-2', product_name: 'Thành phần 2', sale_price: 20000, cost_invoice: 11000, cost_real: 12000, stock: 4, stock_main: 4, stock_sub: 0 },
  { sku: 'COMBO-1', product_name: 'Combo thử', is_combo: 1, sale_price: null, combo_items: JSON.stringify([{ sku: 'PART-1', qty: 1 }, { sku: 'PART-2', qty: 2 }]) },
  { sku: 'HIDE-1', product_name: 'Sản phẩm ẩn', hidden_from_mapping: 1, sale_price: 10000, stock: 0, stock_main: 0, stock_sub: 0 }
]

const model = buildSkuListReadModel(rows, { status: 'all', page: 1, perPage: 30 })
const parent = model.items.find(item => item.sku === 'PARENT-A')
const low = model.items.find(item => item.sku === 'LOW-1')
const combo = model.items.find(item => item.sku === 'COMBO-1')
const hidden = model.items.find(item => item.sku === 'HIDE-1')

assert.equal(parent.variant_count, 2)
assert.equal(parent.stock_total, null, 'Dữ liệu tồn thiếu phải giữ null, không ép thành 0')
assert.equal(parent.price_min, 45000)
assert.equal(parent.price_max, 55000)
assert.equal(low.sale_price, 0, 'Giá 0 là dữ liệu thật')
assert.equal(low.status, 'low_stock')
assert.equal(combo.is_combo, true)
assert.equal(combo.stock_total, 2, 'Tồn combo phải được chuẩn hoá trong Core')
assert.equal(combo.cost_invoice, 29000)
assert.equal(combo.cost_real, 32000)
assert.equal(combo.sale_price, 55000)
assert.equal(hidden.status, 'hidden')
assert.equal(model.counts.out_of_stock, 1, 'SKU có tồn 0 phải được nhận diện là hết hàng')

const outOfStock = buildSkuListReadModel(rows, { status: 'out_of_stock', page: 1, perPage: 30 })
assert.deepEqual(outOfStock.items.map(item => item.sku), ['OUT-1'], 'Lọc hết hàng chỉ trả SKU độc lập hết hàng; SKU con đã được gộp vào sản phẩm cha')

console.log('sku-list read model: ok')
