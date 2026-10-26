import { DatabaseSync } from 'node:sqlite'
import assert from 'node:assert'
import { productCoreUnitCostSql } from '../apps/worker-api/src/routes/orders/orders-list-route-helpers.js'

console.log('--- TESTING ORDER_ITEMS ENRICHMENT OPTIMIZATION & PARITY ---')

const db = new DatabaseSync(':memory:')
db.exec(`
PRAGMA journal_mode=MEMORY;

CREATE TABLE orders_v2 (
  order_id TEXT PRIMARY KEY,
  platform TEXT DEFAULT '',
  shop TEXT DEFAULT ''
);

CREATE TABLE order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id TEXT NOT NULL,
  sku TEXT DEFAULT '',
  product_name TEXT DEFAULT '',
  qty INTEGER DEFAULT 1,
  revenue_line REAL DEFAULT 0,
  cost_real REAL DEFAULT 0,
  cost_invoice REAL DEFAULT 0,
  image_url TEXT DEFAULT '',
  variation_name TEXT DEFAULT ''
);
CREATE INDEX idx_order_items_order_id ON order_items(order_id);

CREATE TABLE products (
  sku TEXT PRIMARY KEY,
  name TEXT,
  cost_real REAL DEFAULT 0,
  cost_invoice REAL DEFAULT 0,
  image_url TEXT DEFAULT '',
  combo_items TEXT DEFAULT ''
);

CREATE TABLE product_variations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  platform TEXT DEFAULT 'shopee',
  shop TEXT DEFAULT '',
  platform_item_id TEXT DEFAULT '',
  product_name TEXT DEFAULT '',
  variation_name TEXT DEFAULT '',
  platform_sku TEXT DEFAULT '',
  internal_sku TEXT DEFAULT '',
  image_url TEXT DEFAULT '',
  price REAL DEFAULT 0,
  stock INTEGER DEFAULT 0,
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX idx_product_variations_platform_sku ON product_variations(platform_sku);
CREATE INDEX idx_product_variations_internal_sku ON product_variations(internal_sku);
`)

// Seed 1,000 products, 2,000 variations, 500 orders, 1,000 items
for (let i = 1; i <= 1000; i++) {
  db.prepare(`INSERT INTO products VALUES (?, ?, ?, ?, ?, ?)`).run(
    `SKU-${i}`, `Product ${i}`, i * 10000, i * 9000, `http://img/p-${i}.jpg`, ''
  )
}

for (let i = 1; i <= 2000; i++) {
  const pSku = `VAR-SKU-${i}`
  const intSku = `SKU-${Math.floor(i / 2) + 1}`
  db.prepare(`INSERT INTO product_variations VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    i, 'shopee', 'Shop A', `ITEM-${i}`, `Product ${i}`, `Var ${i}`, pSku, intSku, `http://img/var-${i}.jpg`, 50000, 10, '2026-10-18 10:00:00'
  )
}

for (let i = 1; i <= 500; i++) {
  const orderId = `ORD-${i}`
  db.prepare(`INSERT INTO orders_v2 VALUES (?, ?, ?)`).run(orderId, 'shopee', 'Shop A')
  // 1 mapped item and 1 variation-only item
  db.prepare(`INSERT INTO order_items VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    i * 2 - 1, orderId, `SKU-${i}`, `Product ${i}`, 1, 100000, 0, 0, '', `Var 1`
  )
  db.prepare(`INSERT INTO order_items VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    i * 2, orderId, `VAR-SKU-${i}`, `Product ${i}`, 2, 200000, 0, 0, '', `Var ${i}`
  )
}

console.log('Seeded database!')

const pageOrderIds = ['ORD-1', 'ORD-2', 'ORD-3', 'ORD-4', 'ORD-5', 'ORD-6', 'ORD-7', 'ORD-8', 'ORD-9', 'ORD-10']
const placeholders = pageOrderIds.map(() => '?').join(',')

// Baseline query
function runBaselineEnrichment(orderIds) {
  const t0 = performance.now()
  const rows = db.prepare(`
    SELECT
      oi.id,
      oi.order_id,
      oi.sku,
      oi.variation_name,
      oi.product_name,
      oi.qty,
      oi.revenue_line,
      oi.cost_real,
      oi.cost_invoice,
      COALESCE(
        NULLIF(TRIM(oi.image_url), ''),
        NULLIF(TRIM(p.image_url), ''),
        (
          SELECT NULLIF(TRIM(v.image_url), '')
          FROM product_variations v
          WHERE LOWER(COALESCE(v.platform, '')) = LOWER(COALESCE(oix.platform, ''))
            AND (COALESCE(v.shop, '') = COALESCE(oix.shop, '') OR COALESCE(v.shop, '') = '')
            AND (
              COALESCE(v.platform_sku, '') = COALESCE(oi.sku, '')
              OR COALESCE(v.internal_sku, '') = COALESCE(oi.sku, '')
              OR COALESCE(v.variation_name, '') = COALESCE(oi.variation_name, '')
              OR COALESCE(v.product_name, '') = COALESCE(oi.product_name, '')
            )
            AND NULLIF(TRIM(v.image_url), '') IS NOT NULL
          ORDER BY datetime(COALESCE(NULLIF(v.updated_at, ''), '1970-01-01')) DESC
          LIMIT 1
        ),
        (
          SELECT NULLIF(TRIM(p2.image_url), '')
          FROM product_variations v
          JOIN products p2 ON p2.sku = v.internal_sku
          WHERE LOWER(COALESCE(v.platform, '')) = LOWER(COALESCE(oix.platform, ''))
            AND (COALESCE(v.shop, '') = COALESCE(oix.shop, '') OR COALESCE(v.shop, '') = '')
            AND (
              COALESCE(v.platform_sku, '') = COALESCE(oi.sku, '')
              OR COALESCE(v.internal_sku, '') = COALESCE(oi.sku, '')
              OR COALESCE(v.variation_name, '') = COALESCE(oi.variation_name, '')
              OR COALESCE(v.product_name, '') = COALESCE(oi.product_name, '')
            )
            AND NULLIF(TRIM(p2.image_url), '') IS NOT NULL
          ORDER BY datetime(COALESCE(NULLIF(v.updated_at, ''), '1970-01-01')) DESC
          LIMIT 1
        ),
        ''
      ) AS image_url,
      COALESCE(
        p.sku,
        (
          SELECT NULLIF(TRIM(v.internal_sku), '')
          FROM product_variations v
          WHERE LOWER(COALESCE(v.platform, '')) = LOWER(COALESCE(oix.platform, ''))
            AND (COALESCE(v.shop, '') = COALESCE(oix.shop, '') OR COALESCE(v.shop, '') = '')
            AND (
              COALESCE(v.platform_sku, '') = COALESCE(oi.sku, '')
              OR COALESCE(v.internal_sku, '') = COALESCE(oi.sku, '')
              OR COALESCE(v.variation_name, '') = COALESCE(oi.variation_name, '')
              OR COALESCE(v.product_name, '') = COALESCE(oi.product_name, '')
            )
          ORDER BY datetime(COALESCE(NULLIF(v.updated_at, ''), '1970-01-01')) DESC
          LIMIT 1
        )
      ) AS db_sku_check,
      COALESCE(
        NULLIF(p.cost_real, 0),
        NULLIF(p.cost_invoice, 0),
        (
          SELECT COALESCE(
            NULLIF(p2.cost_real, 0),
            NULLIF(p2.cost_invoice, 0)
          )
          FROM product_variations v
          JOIN products p2 ON p2.sku = v.internal_sku
          WHERE LOWER(COALESCE(v.platform, '')) = LOWER(COALESCE(oix.platform, ''))
            AND (COALESCE(v.shop, '') = COALESCE(oix.shop, '') OR COALESCE(v.shop, '') = '')
            AND (
              COALESCE(v.platform_sku, '') = COALESCE(oi.sku, '')
              OR COALESCE(v.internal_sku, '') = COALESCE(oi.sku, '')
              OR COALESCE(v.variation_name, '') = COALESCE(oi.variation_name, '')
              OR COALESCE(v.product_name, '') = COALESCE(oi.product_name, '')
            )
          ORDER BY datetime(COALESCE(NULLIF(v.updated_at, ''), '1970-01-01')) DESC
          LIMIT 1
        ),
        0
      ) AS product_core_unit_cost
    FROM order_items oi
    LEFT JOIN orders_v2 oix ON oix.order_id = oi.order_id
    LEFT JOIN products p ON p.sku = oi.sku
    WHERE oi.order_id IN (${placeholders})
  `).all(...orderIds)
  const duration = performance.now() - t0
  return { duration, rows }
}

// Optimized query
function runOptimizedEnrichment(orderIds) {
  const t0 = performance.now()
  // Step 1: Fetch raw order items joined with orders_v2 and products directly
  const rawItems = db.prepare(`
    SELECT
      oi.id,
      oi.order_id,
      oi.sku,
      oi.variation_name,
      oi.product_name,
      oi.qty,
      oi.revenue_line,
      oi.cost_real,
      oi.cost_invoice,
      oi.image_url AS oi_image_url,
      p.image_url AS p_image_url,
      p.sku AS p_sku,
      p.cost_real AS p_cost_real,
      p.cost_invoice AS p_cost_invoice,
      oix.platform AS order_platform,
      oix.shop AS order_shop
    FROM order_items oi
    LEFT JOIN orders_v2 oix ON oix.order_id = oi.order_id
    LEFT JOIN products p ON p.sku = oi.sku
    WHERE oi.order_id IN (${placeholders})
  `).all(...orderIds)

  // Step 2: Identify unmapped items that need variation lookup
  const unmappedSkuList = []
  for (const item of rawItems) {
    if (!item.p_sku || !item.p_image_url || (!item.p_cost_real && !item.p_cost_invoice)) {
      if (item.sku) unmappedSkuList.push(item.sku)
    }
  }

  // Step 3: Targeted variation batch lookup using index idx_product_variations_platform_sku
  const varMap = new Map()
  if (unmappedSkuList.length > 0) {
    const varPlaceholders = unmappedSkuList.map(() => '?').join(',')
    const vars = db.prepare(`
      SELECT
        v.platform, v.shop, v.platform_sku, v.internal_sku, v.variation_name, v.product_name, v.image_url, v.updated_at,
        p2.image_url AS p2_image_url, p2.cost_real AS p2_cost_real, p2.cost_invoice AS p2_cost_invoice
      FROM product_variations v
      LEFT JOIN products p2 ON p2.sku = v.internal_sku
      WHERE v.platform_sku IN (${varPlaceholders}) OR v.internal_sku IN (${varPlaceholders})
      ORDER BY datetime(COALESCE(NULLIF(v.updated_at, ''), '1970-01-01')) DESC
    `).all(...unmappedSkuList, ...unmappedSkuList)

    for (const v of vars) {
      const key = `${(v.platform || '').toLowerCase()}|${v.platform_sku || v.internal_sku}`
      if (!varMap.has(key)) varMap.set(key, v)
    }
  }

  // Step 4: Resolve in JS
  const rows = rawItems.map(item => {
    let img = item.oi_image_url || item.p_image_url || ''
    let dbSku = item.p_sku || null
    let cost = (Number(item.p_cost_real) > 0 ? Number(item.p_cost_real) : (Number(item.p_cost_invoice) > 0 ? Number(item.p_cost_invoice) : 0))

    if (!img || !dbSku || cost === 0) {
      const varKey = `${(item.order_platform || '').toLowerCase()}|${item.sku}`
      const v = varMap.get(varKey)
      if (v) {
        if (!img) img = v.image_url || v.p2_image_url || ''
        if (!dbSku) dbSku = v.internal_sku || null
        if (cost === 0) cost = (Number(v.p2_cost_real) > 0 ? Number(v.p2_cost_real) : (Number(v.p2_cost_invoice) > 0 ? Number(v.p2_cost_invoice) : 0))
      }
    }

    return {
      id: item.id,
      order_id: item.order_id,
      sku: item.sku,
      variation_name: item.variation_name,
      product_name: item.product_name,
      qty: item.qty,
      revenue_line: item.revenue_line,
      cost_real: item.cost_real,
      cost_invoice: item.cost_invoice,
      image_url: img,
      db_sku_check: dbSku,
      product_core_unit_cost: cost
    }
  })

  const duration = performance.now() - t0
  return { duration, rows }
}

const base = runBaselineEnrichment(pageOrderIds)
const opt = runOptimizedEnrichment(pageOrderIds)

console.log(`Baseline duration:  ${base.duration.toFixed(2)} ms (rows returned: ${base.rows.length})`)
console.log(`Optimized duration: ${opt.duration.toFixed(2)} ms (rows returned: ${opt.rows.length}) - Speedup: ${(base.duration / opt.duration).toFixed(1)}x`)

assert.strictEqual(opt.rows.length, base.rows.length)
for (let i = 0; i < base.rows.length; i++) {
  assert.strictEqual(opt.rows[i].id, base.rows[i].id)
  assert.strictEqual(opt.rows[i].image_url, base.rows[i].image_url, `Image mismatch at index ${i}`)
  assert.strictEqual(opt.rows[i].db_sku_check, base.rows[i].db_sku_check, `db_sku_check mismatch at index ${i}`)
  assert.strictEqual(opt.rows[i].product_core_unit_cost, base.rows[i].product_core_unit_cost, `Cost mismatch at index ${i}`)
}
console.log('ORDER ITEMS ENRICHMENT PARITY: 100% MATCH!')
