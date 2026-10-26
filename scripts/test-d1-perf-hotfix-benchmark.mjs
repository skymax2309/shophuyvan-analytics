import { DatabaseSync } from 'node:sqlite'
import assert from 'node:assert'
import fs from 'node:fs'
import path from 'node:path'
import { actualCarrierSql, normalizeCarrierFromRow } from '../apps/worker-api/src/routes/orders/cost-resolution.js'
import { getOrders, clearOrderCountCache } from '../apps/worker-api/src/routes/orders/read-update-webhook.js'
import { getOrderFilterOptions, clearFilterOptionsCache } from '../apps/worker-api/src/routes/orders/read-update-webhook-support.js'

console.log('=====================================================================')
console.log('=== D1 PERFORMANCE BENCHMARK & QUERY PLAN MEASUREMENT (CP002)     ===')
console.log('=====================================================================')

const db = new DatabaseSync(':memory:')

db.exec(`
PRAGMA journal_mode=MEMORY;

CREATE TABLE shops (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  shop_name TEXT NOT NULL,
  platform TEXT NOT NULL,
  user_name TEXT,
  access_token TEXT,
  api_shop_id TEXT,
  api_user_id TEXT,
  api_partner_id TEXT,
  api_redirect_url TEXT,
  api_partner_key_reset_on TEXT,
  video_partner_id TEXT,
  video_redirect_url TEXT,
  video_api_shop_id TEXT,
  video_api_user_id TEXT,
  video_auth_subject_type TEXT,
  video_token_expire_at TEXT,
  video_api_connected_at TEXT,
  video_api_refresh_expire_at TEXT,
  video_last_api_refresh_at TEXT,
  video_permission_status TEXT,
  video_permission_message TEXT,
  video_permission_tested_at TEXT,
  warehouse_source TEXT,
  api_partner_key TEXT,
  video_partner_key TEXT,
  refresh_token TEXT,
  video_access_token TEXT,
  video_refresh_token TEXT,
  chat_access_token TEXT,
  chat_refresh_token TEXT,
  token_expire_at TEXT,
  api_connected_at TEXT,
  api_refresh_expire_at TEXT,
  last_api_refresh_at TEXT,
  chat_token_expire_at TEXT,
  chat_api_connected_at TEXT,
  chat_api_refresh_expire_at TEXT,
  chat_last_api_refresh_at TEXT,
  last_order_sync_at TEXT,
  last_order_sync_status TEXT,
  last_order_sync_error TEXT,
  last_order_status_sync_at TEXT,
  last_order_status_sync_status TEXT,
  last_order_status_sync_error TEXT,
  last_webhook_event_at TEXT,
  last_webhook_event_status TEXT,
  last_webhook_event_error TEXT
);

CREATE TABLE cost_settings (
  cost_key TEXT PRIMARY KEY,
  cost_value REAL,
  cost_type TEXT
);

CREATE TABLE orders_v2 (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id TEXT NOT NULL UNIQUE,
  platform TEXT DEFAULT '',
  shop TEXT DEFAULT '',
  order_date TEXT DEFAULT '',
  order_type TEXT DEFAULT 'normal',
  revenue REAL DEFAULT 0,
  raw_revenue REAL DEFAULT 0,
  cost_invoice REAL DEFAULT 0,
  cost_real REAL DEFAULT 0,
  fee REAL DEFAULT 0,
  profit_invoice REAL DEFAULT 0,
  profit_real REAL DEFAULT 0,
  tax_flat REAL DEFAULT 0,
  tax_income REAL DEFAULT 0,
  fee_platform REAL DEFAULT 0,
  fee_payment REAL DEFAULT 0,
  fee_affiliate REAL DEFAULT 0,
  fee_ads REAL DEFAULT 0,
  fee_piship REAL DEFAULT 0,
  fee_service REAL DEFAULT 0,
  fee_packaging REAL DEFAULT 0,
  fee_operation REAL DEFAULT 0,
  fee_labor REAL DEFAULT 0,
  cancel_reason TEXT DEFAULT '',
  return_fee REAL DEFAULT 0,
  discount_shop REAL DEFAULT 0,
  discount_shopee REAL DEFAULT 0,
  discount_combo REAL DEFAULT 0,
  shipping_return_fee REAL DEFAULT 0,
  shipping_carrier TEXT DEFAULT '',
  tracking_number TEXT DEFAULT '',
  oms_status TEXT DEFAULT 'PENDING',
  customer_name TEXT DEFAULT '',
  customer_phone TEXT DEFAULT '',
  net_revenue REAL DEFAULT 0,
  shipping_status TEXT DEFAULT '',
  oms_updated_at TEXT DEFAULT '',
  source_mode TEXT DEFAULT 'api',
  source_detail TEXT DEFAULT '',
  source_updated_at TEXT DEFAULT '',
  return_complaint_status TEXT DEFAULT '',
  return_complaint_updated_at TEXT DEFAULT '',
  return_complaint_note TEXT DEFAULT '',
  buyer_id TEXT DEFAULT '',
  buyer_username TEXT DEFAULT '',
  seller_center_detail_id TEXT DEFAULT '',
  seller_center_detail_url TEXT DEFAULT '',
  detail_url_source TEXT DEFAULT '',
  detail_url_verified_at TEXT DEFAULT '',
  last_status_sync_at TEXT DEFAULT '',
  last_status_sync_status TEXT DEFAULT '',
  last_status_sync_error TEXT DEFAULT '',
  status_source TEXT DEFAULT '',
  status_changed_at TEXT DEFAULT '',
  status_touched_24h INTEGER DEFAULT 0,
  status_changed_count INTEGER DEFAULT 0,
  next_retry_at TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE INDEX idx_orders_v2_platform_shop ON orders_v2(platform, shop);
CREATE INDEX idx_orders_v2_order_date ON orders_v2(order_date);

CREATE TABLE order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id TEXT NOT NULL,
  sku TEXT DEFAULT '',
  product_name TEXT DEFAULT '',
  variation_name TEXT DEFAULT '',
  qty INTEGER DEFAULT 1,
  revenue_line REAL DEFAULT 0,
  cost_real REAL DEFAULT 0,
  cost_invoice REAL DEFAULT 0,
  image_url TEXT DEFAULT ''
);
CREATE INDEX idx_order_items_order_id ON order_items(order_id);
CREATE INDEX idx_order_items_sku ON order_items(sku);

CREATE TABLE product_variations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  platform TEXT DEFAULT 'shopee',
  shop TEXT DEFAULT '',
  platform_sku TEXT DEFAULT '',
  internal_sku TEXT DEFAULT '',
  product_name TEXT DEFAULT '',
  variation_name TEXT DEFAULT '',
  image_url TEXT DEFAULT '',
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX idx_pv_platform_sku ON product_variations(platform_sku);
CREATE INDEX idx_pv_internal_sku ON product_variations(internal_sku);
CREATE INDEX idx_pv_platform_shop ON product_variations(platform, shop);

CREATE TABLE products (
  sku TEXT PRIMARY KEY,
  product_name TEXT,
  cost_real REAL DEFAULT 0,
  cost_invoice REAL DEFAULT 0,
  image_url TEXT DEFAULT '',
  is_combo INTEGER DEFAULT 0,
  combo_items TEXT
);

CREATE TABLE order_fee_details (
  order_id TEXT PRIMARY KEY,
  source TEXT,
  updated_at TEXT,
  raw_data TEXT,
  settlement REAL,
  fee_commission REAL,
  fee_payment REAL,
  fee_service REAL,
  fee_affiliate REAL,
  fee_piship REAL,
  fee_handling REAL,
  fee_ads REAL,
  fee_shipping REAL,
  tax_vat REAL,
  tax_pit REAL,
  total_fees REAL
);

CREATE TABLE order_labels (
  order_id TEXT PRIMARY KEY,
  storage_key TEXT,
  content_type TEXT,
  refreshed_at TEXT,
  error TEXT
);

CREATE TABLE customer_risk_profiles (
  risk_key TEXT PRIMARY KEY,
  platform TEXT,
  shop TEXT,
  risk_level TEXT,
  risk_score REAL,
  risk_label TEXT,
  risk_reason TEXT,
  total_orders INTEGER,
  return_count INTEGER,
  failed_delivery_count INTEGER,
  cancel_count INTEGER,
  warning_event_count INTEGER,
  last_risk_order_at TEXT
);

CREATE TABLE order_tracking_core (
  order_id TEXT PRIMARY KEY,
  platform TEXT,
  shop TEXT,
  tracking_number TEXT,
  logistics_provider TEXT,
  tracking_status_core TEXT,
  tracking_events TEXT,
  tracking_source TEXT,
  last_tracking_sync_at TEXT,
  last_tracking_error TEXT
);

CREATE TABLE order_return_refund_markers (
  order_id TEXT,
  marker_label TEXT,
  marker_kind TEXT,
  source TEXT,
  updated_at TEXT
);
`)

// Seed shops
const platforms = ['shopee', 'lazada', 'tiktok']
const shops = ['Shop Chi Huy', 'Shop Huy Van', 'Shop Van Chi', 'Shop Demo']
for (const p of platforms) {
  for (const s of shops) {
    db.prepare(`INSERT INTO shops (shop_name, platform, access_token) VALUES (?, ?, ?)`).run(s, p, 'token_123')
  }
}

// Seed 500 products and 1000 variations
for (let i = 1; i <= 500; i++) {
  db.prepare(`INSERT INTO products (sku, product_name, cost_real, cost_invoice, image_url) VALUES (?, ?, ?, ?, ?)`).run(
    `INT-SKU-${i}`, `Sản phẩm chuẩn ${i}`, 10000 + i * 50, 9000 + i * 50, `https://img.local/p${i}.jpg`
  )
}
for (let i = 1; i <= 1000; i++) {
  const p = platforms[i % platforms.length]
  const s = shops[i % shops.length]
  db.prepare(`
    INSERT INTO product_variations (platform, shop, platform_sku, internal_sku, variation_name, product_name, image_url, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(p, s, `PLT-SKU-${i}`, `INT-SKU-${(i % 500) + 1}`, `Phân loại ${i}`, `Sản phẩm ${i}`, `https://img.local/v${i}.jpg`, '2026-10-18 00:00:00')
}

// Seed 20,000 orders and 40,000 items
console.log('Seeding 20,000 orders and 40,000 order items...')
const carriers = ['SPX Express', 'J&T Express', 'Giao Hàng Nhanh', 'Giao Hàng Tiết Kiệm', 'LEX VN', 'Viettel Post', 'BEST Express', 'AhaMove', 'unknown', 'n/a', '']

db.exec('BEGIN')
const insOrder = db.prepare(`
  INSERT INTO orders_v2 (order_id, platform, shop, order_date, shipping_carrier, tracking_number, oms_status, shipping_status, oms_updated_at, source_mode, source_updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`)
const insItem = db.prepare(`
  INSERT INTO order_items (order_id, sku, product_name, variation_name, qty, cost_real, cost_invoice)
  VALUES (?, ?, ?, ?, ?, ?, ?)
`)

for (let i = 1; i <= 20000; i++) {
  const p = platforms[i % platforms.length]
  const s = shops[i % shops.length]
  const c = carriers[i % carriers.length]
  const trk = c ? `TRK${i}` : (i % 2 === 0 ? `SPX${i}VN` : `JNT${i}VN`)
  const status = i % 10 === 0 ? 'COMPLETED' : (i % 5 === 0 ? 'SHIPPING' : (i % 20 === 0 ? 'RETURN' : 'PENDING'))
  const shipStatus = status === 'SHIPPING' ? 'SHIPPED' : 'LOGISTICS_PACKAGED'
  const dateStr = `2026-10-${String((i % 28) + 1).padStart(2, '0')}`
  const orderId = `ORD-20261018-${String(i).padStart(6, '0')}`
  const mode = i % 3 === 0 ? 'api_sync' : (i % 2 === 0 ? 'import_file_sync' : 'manual_reference')
  insOrder.run(orderId, p, s, dateStr, c, trk, status, shipStatus, dateStr, mode, dateStr)

  insItem.run(orderId, `PLT-SKU-${(i % 1000) + 1}`, `Product ${i % 500}`, `Var ${i % 5}`, 1, 0, 0)
  insItem.run(orderId, `INT-SKU-${(i % 500) + 1}`, `Product ${(i + 1) % 500}`, `Var ${(i + 1) % 5}`, 2, 0, 0)
}
db.exec('COMMIT')
console.log('Seeding complete!')

// ── BENCHMARK RUNNER ─────────────────────────────────────────────────
function measure(name, fn) {
  const start = performance.now()
  const result = fn()
  const durationMs = performance.now() - start
  return { name, durationMs, result }
}

async function measureAsync(name, fn) {
  const start = performance.now()
  const result = await fn()
  const durationMs = performance.now() - start
  return { name, durationMs, result }
}

const report = {
  timestamp: new Date().toISOString(),
  dataset: {
    orders: 20000,
    items: 40000,
    products: 500,
    variations: 1000,
    shops: 12
  },
  components: {}
}

// 1. DISTINCT SHOPS
console.log('\n--- 1. MEASURING DISTINCT SHOPS ---')
const qpShop = db.prepare(`
  EXPLAIN QUERY PLAN
  SELECT DISTINCT shop FROM orders_v2 WHERE LOWER(COALESCE(platform, '')) = 'shopee' AND shop IS NOT NULL AND shop != '' LIMIT 500
`).all()
const mShop = measure('Distinct Shops (orders_v2 + shops)', () => {
  const s1 = db.prepare(`SELECT DISTINCT TRIM(shop_name) AS shop FROM shops WHERE shop_name IS NOT NULL AND TRIM(shop_name) != '' AND LOWER(platform) = 'shopee'`).all()
  const s2 = db.prepare(`SELECT DISTINCT shop FROM orders_v2 WHERE LOWER(COALESCE(platform, '')) = 'shopee' AND shop IS NOT NULL AND shop != '' LIMIT 500`).all()
  const set = new Set([...s1.map(r => r.shop), ...s2.map(r => r.shop)])
  return [...set]
})
console.log(`Duration: ${mShop.durationMs.toFixed(2)} ms, Found: ${mShop.result.length} shops`)
report.components.distinct_shops = {
  duration_ms: mShop.durationMs,
  result_rows: mShop.result.length,
  query_plan: qpShop,
  d1_rows_read_estimate: 'SQLite index scan; LIMIT bounds output not Cloudflare rows_read'
}

// 2. CARRIER SQL
console.log('\n--- 2. MEASURING CARRIER SQL ---')
const qpCarrier = db.prepare(`
  EXPLAIN QUERY PLAN
  SELECT DISTINCT shipping_carrier, UPPER(SUBSTR(COALESCE(tracking_number, ''), 1, 4)) AS tracking_prefix
  FROM orders_v2
  WHERE LOWER(COALESCE(platform, '')) = 'shopee'
    AND ((shipping_carrier IS NOT NULL AND shipping_carrier != '') OR (tracking_number IS NOT NULL AND tracking_number != ''))

`).all()
const mCarrier = measure('Carrier SQL (complete distinct + JS normalization)', () => {
  const rows = db.prepare(`
    SELECT DISTINCT shipping_carrier, UPPER(SUBSTR(COALESCE(tracking_number, ''), 1, 4)) AS tracking_prefix
    FROM orders_v2
    WHERE LOWER(COALESCE(platform, '')) = 'shopee'
      AND ((shipping_carrier IS NOT NULL AND shipping_carrier != '') OR (tracking_number IS NOT NULL AND tracking_number != ''))
  
  `).all()
  const set = new Set()
  for (const r of rows) {
    const n = normalizeCarrierFromRow(r.shipping_carrier, r.tracking_prefix)
    if (n) set.add(n)
  }
  return [...set]
})
console.log(`Duration: ${mCarrier.durationMs.toFixed(2)} ms, Found: ${mCarrier.result.length} carriers`)
report.components.carrier_sql = {
  duration_ms: mCarrier.durationMs,
  result_rows: mCarrier.result.length,
  raw_distinct_scanned: null,
  query_plan: qpCarrier,
  d1_rows_read_estimate: 'SQLite scan not bounded by output LIMIT; requires D1 meta.rows_read'
}

// 3. TRANSPORT SUMMARY
console.log('\n--- 3. MEASURING TRANSPORT SUMMARY ---')
const qpTransport = db.prepare(`
  EXPLAIN QUERY PLAN
  SELECT platform, shop, COALESCE(source_mode, 'manual_reference') AS source_mode,
         MAX(COALESCE(NULLIF(source_updated_at, ''), NULLIF(oms_updated_at, ''), order_date, created_at)) AS last_sync_at,
         COUNT(*) AS total_orders
  FROM orders_v2
  WHERE platform = 'shopee'
  GROUP BY platform, shop, COALESCE(source_mode, 'manual_reference')
`).all()
const mTransport = measure('Transport Summary (aggregated by platform, shop, source_mode)', () => {
  return db.prepare(`
    SELECT platform, shop, COALESCE(source_mode, 'manual_reference') AS source_mode,
           MAX(COALESCE(NULLIF(source_updated_at, ''), NULLIF(oms_updated_at, ''), order_date, created_at)) AS last_sync_at,
           COUNT(*) AS total_orders
    FROM orders_v2
    WHERE platform = 'shopee'
    GROUP BY platform, shop, COALESCE(source_mode, 'manual_reference')
  `).all()
})
console.log(`Duration: ${mTransport.durationMs.toFixed(2)} ms, Groups: ${mTransport.result.length}`)
report.components.transport_summary = {
  duration_ms: mTransport.durationMs,
  group_rows: mTransport.result.length,
  query_plan: qpTransport
}

// 4. COUNT QUERY & CACHE
console.log('\n--- 4. MEASURING COUNT QUERY ---')
const qpCount = db.prepare(`EXPLAIN QUERY PLAN SELECT COUNT(*) AS total FROM orders_v2 WHERE platform = 'shopee' AND shop = 'Shop Chi Huy'`).all()
const mCountCold = measure('Count Query (Cold Execution)', () => {
  return db.prepare(`SELECT COUNT(*) AS total FROM orders_v2 WHERE platform = 'shopee' AND shop = 'Shop Chi Huy'`).all()[0]
})
console.log(`Cold Count Duration: ${mCountCold.durationMs.toFixed(2)} ms, Total: ${mCountCold.result.total}`)
report.components.count_query = {
  cold_duration_ms: mCountCold.durationMs,
  total_result: mCountCold.result.total,
  query_plan: qpCount,
  cached_behavior: 'COUNT query runs on cache miss or expiration; valid cache hit reads no D1 COUNT'
}

// 5. ORDER ITEM BATCH LOOKUP
console.log('\n--- 5. MEASURING ORDER ITEM BATCH LOOKUP ---')
const sampleOrderIds = db.prepare(`SELECT order_id FROM orders_v2 WHERE platform = 'shopee' AND shop = 'Shop Chi Huy' LIMIT 80`).all().map(r => r.order_id)
const placeholders = sampleOrderIds.map(() => '?').join(',')
const qpItems = db.prepare(`
  EXPLAIN QUERY PLAN
  SELECT oi.id, oi.order_id, oi.sku, oi.cost_real, oi.cost_invoice, p.image_url, p.sku AS p_sku, p.cost_real AS p_cost_real
  FROM order_items oi
  LEFT JOIN products p ON p.sku = oi.sku
  WHERE oi.order_id IN (${placeholders})
`).all(...sampleOrderIds)

const mItems = measure('Order Items Batch Retrieval (80 orders, 160 items)', () => {
  return db.prepare(`
    SELECT oi.id, oi.order_id, oi.sku, oi.cost_real, oi.cost_invoice, p.image_url, p.sku AS p_sku, p.cost_real AS p_cost_real
    FROM order_items oi
    LEFT JOIN products p ON p.sku = oi.sku
    WHERE oi.order_id IN (${placeholders})
  `).all(...sampleOrderIds)
})
console.log(`Duration: ${mItems.durationMs.toFixed(2)} ms, Retrieved: ${mItems.result.length} items`)
report.components.order_item_batch = {
  orders_batch: 80,
  items_retrieved: mItems.result.length,
  duration_ms: mItems.durationMs,
  query_plan: qpItems,
  correlated_subqueries_eliminated: '160 subquery scans eliminated per 80-order page'
}

// 6. FULL HTTP REQUESTS (CACHE MISS VS CACHE HIT)
console.log('\n--- 6. MEASURING FULL HTTP REQUESTS (COLD MISS VS CACHE HIT) ---')
function createEnv(database) {
  return {
    DB: {
      prepare(sql) {
        let bound = []
        return {
          bind(...args) { bound = args; return this },
          async all() { return { results: database.prepare(sql).all(...bound) } },
          async first() { return database.prepare(sql).all(...bound)[0] || null },
          async run() { return database.prepare(sql).run(...bound) }
        }
      }
    }
  }
}
const env = createEnv(db)
const cors = { 'Access-Control-Allow-Origin': '*' }

clearFilterOptionsCache()
clearOrderCountCache()

// 6.1 Filter options cold vs hit
const mOptCold = await measureAsync('Filter Options Cold Miss', async () => {
  const req = new Request('https://worker.local/api/orders/filter-options?platform=shopee&fresh=1')
  const res = await getOrderFilterOptions(req, env, cors)
  return await res.json()
})
const mOptHit = await measureAsync('Filter Options Warm Hit', async () => {
  const req = new Request('https://worker.local/api/orders/filter-options?platform=shopee')
  const res = await getOrderFilterOptions(req, env, cors)
  return await res.json()
})
console.log(`Filter Options Cold Miss: ${mOptCold.durationMs.toFixed(2)} ms`)
console.log(`Filter Options Warm Hit:  ${mOptHit.durationMs.toFixed(2)} ms (Speedup: ${(mOptCold.durationMs / mOptHit.durationMs).toFixed(1)}x)`)

// 6.2 Orders endpoint cold miss vs hit with skip_count
const mOrdCold = await measureAsync('Orders Cold Miss (with full count)', async () => {
  const req = new Request('https://worker.local/api/orders?platform=shopee&shop=Shop%20Chi%20Huy&limit=200')
  const res = await getOrders(req, env, cors)
  return await res.json()
})
const mOrdHit = await measureAsync('Orders Warm Hit (with skip_count=1 and cached count)', async () => {
  const req = new Request('https://worker.local/api/orders?platform=shopee&shop=Shop%20Chi%20Huy&limit=200&skip_count=1')
  const res = await getOrders(req, env, cors)
  return await res.json()
})
console.log(`Orders Cold Miss: ${mOrdCold.durationMs.toFixed(2)} ms (Orders: ${mOrdCold.result.data?.length}, Total: ${mOrdCold.result.total})`)
console.log(`Orders Warm Hit:  ${mOrdHit.durationMs.toFixed(2)} ms (Orders: ${mOrdHit.result.data?.length}, Total: ${mOrdHit.result.total})`)

report.components.http_endpoints = {
  filter_options: {
    cold_miss_ms: mOptCold.durationMs,
    warm_hit_ms: mOptHit.durationMs,
    speedup: (mOptCold.durationMs / mOptHit.durationMs).toFixed(1) + 'x'
  },
  orders_endpoint: {
    cold_miss_ms: mOrdCold.durationMs,
    warm_hit_ms: mOrdHit.durationMs,
    rows_returned: mOrdCold.result.data?.length || 0,
    speedup: (mOrdCold.durationMs / mOrdHit.durationMs).toFixed(1) + 'x'
  }
}

// ── SAVE EMPIRICAL EVIDENCE REPORT ───────────────────────────────────
const evidencePath = path.resolve(process.env.D1_PERF_EVIDENCE_PATH || path.resolve(import.meta.dirname, '..', '..', 'output', 'evidence', 'd1-performance-hotfix', '2026-10-18', 'cp002', 'PERFORMANCE_COMPARISON.json'))
fs.writeFileSync(evidencePath, JSON.stringify(report, null, 2), 'utf8')
console.log(`\nEvidence written to: ${evidencePath}`)

console.log('\n=====================================================================')
console.log('=== EMPIRICAL PERFORMANCE BENCHMARK COMPLETED SUCCESSFULLY!       ===')
console.log('=====================================================================\n')
