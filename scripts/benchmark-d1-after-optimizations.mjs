import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'

console.log('=== TESTING D1 CP01 OPTIMIZATIONS WITH REAL SQLITE ===')

const db = new DatabaseSync(':memory:')

// Create schema
db.exec(`
  CREATE TABLE orders_v2 (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id TEXT UNIQUE NOT NULL,
    platform TEXT DEFAULT '',
    shop TEXT DEFAULT '',
    order_date TEXT,
    order_type TEXT DEFAULT 'normal',
    revenue REAL DEFAULT 0,
    raw_revenue REAL DEFAULT 0,
    cost_invoice REAL DEFAULT 0,
    cost_real REAL DEFAULT 0,
    fee REAL DEFAULT 0,
    profit_invoice REAL DEFAULT 0,
    profit_real REAL DEFAULT 0,
    shipping_status TEXT DEFAULT '',
    shipping_carrier TEXT DEFAULT '',
    tracking_number TEXT DEFAULT '',
    customer_name TEXT DEFAULT '',
    oms_status TEXT DEFAULT 'PENDING',
    oms_updated_at TEXT DEFAULT '',
    last_status_sync_at TEXT DEFAULT ''
  );

  CREATE TABLE order_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id TEXT NOT NULL,
    sku TEXT DEFAULT '',
    product_name TEXT DEFAULT '',
    variation_name TEXT DEFAULT '',
    qty INTEGER DEFAULT 1,
    price REAL DEFAULT 0,
    cost_real REAL DEFAULT 0,
    cost_invoice REAL DEFAULT 0,
    revenue_line REAL DEFAULT 0
  );

  CREATE TABLE products (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sku TEXT UNIQUE NOT NULL,
    product_name TEXT DEFAULT '',
    cost_invoice REAL DEFAULT 0,
    cost_real REAL DEFAULT 0,
    is_combo INTEGER DEFAULT 0,
    combo_items TEXT DEFAULT '[]'
  );
`)

// Seed 5000 orders and 10000 items, 1000 products
console.log('Seeding data...')
const insertProduct = db.prepare(`INSERT INTO products (sku, product_name, cost_invoice, cost_real, is_combo, combo_items) VALUES (?, ?, ?, ?, ?, ?)`)
const insertOrder = db.prepare(`INSERT INTO orders_v2 (order_id, platform, shop, order_date, order_type, oms_status, shipping_status, revenue, cost_real, customer_name, tracking_number) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
const insertItem = db.prepare(`INSERT INTO order_items (order_id, sku, product_name, qty, price, cost_real) VALUES (?, ?, ?, ?, ?, ?)`)

for (let i = 1; i <= 1000; i++) {
  const isCombo = i > 900 ? 1 : 0
  const combo = isCombo ? JSON.stringify([{ sku: `SKU-${i - 800}`, qty: 2 }]) : '[]'
  insertProduct.run(`SKU-${i}`, `Product ${i}`, 50000, 45000, isCombo, combo)
}

const platforms = ['shopee', 'lazada', 'tiktok']
const shops = ['HuyVanOfficial', 'HuyVanStore']
const omsStatuses = ['PENDING', 'SHIPPED', 'COMPLETED', 'CANCELLED', 'RETURN']
const shipStatuses = ['READY_TO_SHIP', 'LOGISTICS_REQUEST_CREATED', 'SHIPPED', 'DELIVERED', 'CANCELLED']

for (let i = 1; i <= 5000; i++) {
  const plt = platforms[i % platforms.length]
  const shp = shops[i % shops.length]
  const oms = omsStatuses[i % omsStatuses.length]
  const ship = shipStatuses[i % shipStatuses.length]
  const date = `2026-10-${String((i % 23) + 1).padStart(2, '0')} 12:00:00`
  const orderId = `ORD-${i}`
  insertOrder.run(orderId, plt, shp, date, 'normal', oms, ship, 150000, 90000, `Customer ${i}`, `TRK-${i}`)
  insertItem.run(orderId, `SKU-${(i % 1000) + 1}`, `Product Item 1`, 1, 100000, 45000)
  if (i % 2 === 0) {
    insertItem.run(orderId, `SKU-${((i + 1) % 1000) + 1}`, `Product Item 2`, 1, 50000, 45000)
  }
}

// 1. Check order_items plan BEFORE adding index
const beforeExplainItems = db.prepare(`EXPLAIN QUERY PLAN SELECT * FROM order_items WHERE order_id IN ('ORD-1', 'ORD-2', 'ORD-3')`).all()
console.log('Items lookup BEFORE index:', beforeExplainItems.map(r => r.detail).join(' | '))
assert.ok(beforeExplainItems.some(r => r.detail.includes('SCAN order_items')), 'Must be SCAN before index')

// Apply new indexes
console.log('\nApplying CP01 indexes...')
db.exec(`
  CREATE INDEX IF NOT EXISTS idx_order_items_order_id ON order_items(order_id);
  CREATE INDEX IF NOT EXISTS idx_orders_v2_oms_status_order_date ON orders_v2(oms_status, order_date DESC, order_id DESC);
  CREATE INDEX IF NOT EXISTS idx_orders_v2_shop_oms_status_order_date ON orders_v2(shop, oms_status, order_date DESC, order_id DESC);
  CREATE INDEX IF NOT EXISTS idx_orders_v2_shipping_status_order_date ON orders_v2(shipping_status, order_date DESC, order_id DESC);
  CREATE INDEX IF NOT EXISTS idx_orders_v2_order_date ON orders_v2(order_date DESC, order_id DESC);
`)

// 2. Check order_items plan AFTER index
const afterExplainItems = db.prepare(`EXPLAIN QUERY PLAN SELECT * FROM order_items WHERE order_id IN ('ORD-1', 'ORD-2', 'ORD-3')`).all()
console.log('Items lookup AFTER index:', afterExplainItems.map(r => r.detail).join(' | '))
assert.ok(afterExplainItems.some(r => r.detail.includes('SEARCH order_items USING INDEX idx_order_items_order_id')), 'Must be SEARCH after index')

// 3. Check orders_v2 status + date plan AFTER index
const afterExplainStatus = db.prepare(`EXPLAIN QUERY PLAN SELECT o.id, o.order_id FROM orders_v2 o WHERE o.oms_status = 'PENDING' AND o.order_date >= '2026-10-01' ORDER BY o.order_date DESC, o.order_id DESC LIMIT 50`).all()
console.log('Status + Date filter AFTER index:', afterExplainStatus.map(r => r.detail).join(' | '))
assert.ok(afterExplainStatus.some(r => r.detail.includes('USING INDEX idx_orders_v2_oms_status_order_date') || r.detail.includes('USING COVERING INDEX idx_orders_v2_oms_status_order_date')), 'Must use idx_orders_v2_oms_status_order_date')

// 4. Check shop + status + date plan AFTER index
const afterExplainShopStatus = db.prepare(`EXPLAIN QUERY PLAN SELECT o.id, o.order_id FROM orders_v2 o WHERE o.shop = 'HuyVanOfficial' AND o.oms_status = 'PENDING' AND o.order_date >= '2026-10-01' ORDER BY o.order_date DESC, o.order_id DESC LIMIT 50`).all()
console.log('Shop + Status + Date filter AFTER index:', afterExplainShopStatus.map(r => r.detail).join(' | '))
assert.ok(afterExplainShopStatus.some(r => r.detail.includes('USING INDEX idx_orders_v2_shop_oms_status_order_date') || r.detail.includes('USING COVERING INDEX idx_orders_v2_shop_oms_status_order_date')), 'Must use idx_orders_v2_shop_oms_status_order_date')

// 5. Test targeted SKU batch lookup for importOrdersV2
console.log('\nTesting targeted SKU batch lookup vs full table scan...')
// Scenario: Incoming order has SKU-1 and SKU-950 (which is a combo of SKU-150)
const incomingSkus = ['SKU-1', 'SKU-950']
const placeholders = incomingSkus.map(() => '?').join(',')

// Step 1: Query only candidate SKUs
const candidateProducts = db.prepare(`SELECT sku, product_name, cost_invoice, cost_real, is_combo, combo_items FROM products WHERE sku IN (${placeholders})`).all(...incomingSkus)
console.log(`Candidate products fetched: ${candidateProducts.length} rows (out of 1000 rows in DB)`)
assert.equal(candidateProducts.length, 2)

// Step 2: Check for combos and fetch component SKUs if any
const childSkus = new Set()
for (const p of candidateProducts) {
  if (p.is_combo === 1 && p.combo_items) {
    try {
      const components = JSON.parse(p.combo_items)
      for (const comp of components) {
        if (comp.sku) childSkus.add(comp.sku)
      }
    } catch {}
  }
}

if (childSkus.size > 0) {
  const childPlaceholders = Array.from(childSkus).map(() => '?').join(',')
  const childProducts = db.prepare(`SELECT sku, product_name, cost_invoice, cost_real FROM products WHERE sku IN (${childPlaceholders})`).all(...Array.from(childSkus))
  console.log(`Combo child products fetched: ${childProducts.length} rows`)
  assert.equal(childProducts.length, 1)
  assert.equal(childProducts[0].sku, 'SKU-150')
}

console.log('Total product rows read: 3 rows vs 1000 rows (99.7% reduction)!')
console.log('\nALL CP01 OPTIMIZATION CHECKS PASSED!')
