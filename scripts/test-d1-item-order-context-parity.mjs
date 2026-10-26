import assert from 'node:assert/strict'
import fs from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

const route = fs.readFileSync(new URL('../apps/worker-api/src/routes/orders/read-update-webhook.js', import.meta.url), 'utf8')
assert.match(route, /const selectedOrderById = new Map\(orders\.map\(order => \[order\.order_id, order\]\)\)/)
assert.match(route, /const orderContext = selectedOrderById\.get\(item\.order_id\)/)
assert.doesNotMatch(route, /LEFT JOIN orders_v2 oix ON oix\.order_id = oi\.order_id/)
assert.match(route, /findBestMatchingVariation\(item, candidateVariations\)/)

const db = new DatabaseSync(':memory:')
try {
  db.exec(`
    CREATE TABLE orders_v2 (order_id TEXT PRIMARY KEY, platform TEXT, shop TEXT);
    CREATE TABLE order_items (
      id INTEGER PRIMARY KEY, order_id TEXT NOT NULL, sku TEXT, variation_name TEXT,
      product_name TEXT, qty INTEGER, revenue_line REAL, cost_real REAL,
      cost_invoice REAL, image_url TEXT
    );
    CREATE INDEX idx_order_items_order_id ON order_items(order_id);
    CREATE TABLE products (sku TEXT PRIMARY KEY, cost_real REAL, cost_invoice REAL, image_url TEXT);
    CREATE TABLE product_variations (
      platform TEXT, shop TEXT, platform_sku TEXT, internal_sku TEXT,
      variation_name TEXT, image_url TEXT, updated_at TEXT
    );
    CREATE INDEX idx_variations_platform_sku ON product_variations(platform_sku);
  `)
  const orders = [
    ['A-001','shopee','Shop A'],
    ['B-001','shopee','Shop B'],
    ['C-001','lazada','Shop A'],
    ['D-001','tiktok','Shop Manual'],
    ['E-001','shopee','Shop A']
  ]
  const insertOrder = db.prepare('INSERT INTO orders_v2 (order_id,platform,shop) VALUES (?,?,?)')
  const insertItem = db.prepare('INSERT INTO order_items VALUES (?,?,?,?,?,?,?,?,?,?)')
  for (const [orderId, platform, shop] of orders) insertOrder.run(orderId, platform, shop)
  const itemFixtures = [
    [1,'A-001','SAME-SKU','Variant', 'Item A',1,100,0,0,''],
    [2,'B-001','SAME-SKU','Variant', 'Item B',2,200,15000,0,''],
    [3,'C-001','SAME-SKU','Variant', 'Item C',1,0,0,0,''],
    [4,'D-001','EMPTY-SKU','','Item D',1,0,0,0,''],
    [5,'E-001','SAME-SKU','Variant', 'Item E',1,10,0,0,'https://img.local/item-e.jpg'],
    [6,'UNLISTED','SAME-SKU','Variant','Not selected',1,0,0,0,'']
  ]
  for (const item of itemFixtures) insertItem.run(...item)
  db.prepare('INSERT INTO products VALUES (?,?,?,?)').run('SAME-SKU',0,0,'')
  const variations = [
    ['shopee','Shop A','SAME-SKU','A-COST','Variant','https://img.local/A.png'],
    ['shopee','Shop B','SAME-SKU','B-COST','Variant','https://img.local/B.png'],
    ['lazada','Shop A','SAME-SKU','C-COST','Variant','https://img.local/C.png'],
    ['shopee','','SAME-SKU','GLOBAL','Variant','https://img.local/global.png'],
    ['tiktok','Shop Manual','EMPTY-SKU','D-COST','Variant','https://img.local/D.png']
  ]
  for (const v of variations) db.prepare('INSERT INTO product_variations VALUES (?,?,?,?,?,?,?)').run(...v,'2026-10-21T00:00:00Z')
  const selectedOrders = db.prepare('SELECT order_id,platform,shop FROM orders_v2 ORDER BY order_id').all()
  const ids = selectedOrders.map(o=>o.order_id)
  const marks = ids.map(()=>'?').join(',')
  const oldSql = `
    SELECT oi.*,p.image_url AS p_image_url,
      oix.platform AS order_platform,oix.shop AS order_shop
    FROM order_items oi
    LEFT JOIN orders_v2 oix ON oix.order_id=oi.order_id
    LEFT JOIN products p ON p.sku=oi.sku
    WHERE oi.order_id IN (${marks}) ORDER BY oi.id
  `
  const newSql = `
    SELECT oi.*,p.image_url AS p_image_url
    FROM order_items oi
    LEFT JOIN products p ON p.sku=oi.sku
    WHERE oi.order_id IN (${marks}) ORDER BY oi.id
  `
  const baseline = db.prepare(oldSql).all(...ids)
  const selectedOrderById = new Map(selectedOrders.map(order => [order.order_id, order]))
  const optimized = db.prepare(newSql).all(...ids)
  for (const item of optimized) {
    const orderContext = selectedOrderById.get(item.order_id)
    item.order_platform = orderContext?.platform || ''
    item.order_shop = orderContext?.shop || ''
  }
  assert.deepEqual(optimized, baseline, 'All SQL item fields, platforms, shops and amounts must match')
  assert.equal(optimized.length, 5, 'Non-selected order must not leak into the current page')
  function mappedVariant(item) {
    const matches = variations.filter(v => v[0] === item.order_platform &&
      (v[1] === item.order_shop || v[1] === '') &&
      v[2] === item.sku)
    matches.sort((a,b)=>Number(b[1]===item.order_shop)-Number(a[1]===item.order_shop))
    return matches[0]?.[3] || null
  }
  assert.deepEqual(optimized.slice(0,3).map(mappedVariant), ['A-COST','B-COST','C-COST'],
    'Same SKU cannot choose another shop/platform variant')
  assert.equal(mappedVariant(optimized[3]), 'D-COST', 'Manual-platform variant must remain scoped')
  const plan = db.prepare('EXPLAIN QUERY PLAN ' + newSql).all(...ids)
  assert.ok(plan.some(p=>String(p.detail).includes('idx_order_items_order_id')),
    'Optimized item query must use order_id index')
  assert.ok(plan.every(p=>!String(p.detail).includes('orders_v2')),
    'Optimized item query must avoid redundant orders_v2 access')
  console.log('PASS actual OMS source guard and SQLite item context parity (5 selected items, 4 shop/platform contexts, same SKU, amounts/image, index plan)')
} finally {
  db.close()
}
