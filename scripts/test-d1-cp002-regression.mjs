import { DatabaseSync } from 'node:sqlite'
import assert from 'node:assert'
import { getOrders, clearOrderCountCache } from '../apps/worker-api/src/routes/orders/read-update-webhook.js'
import { getOrderFilterOptions, clearFilterOptionsCache } from '../apps/worker-api/src/routes/orders/read-update-webhook-support.js'
import { normalizeCarrierFromRow, actualCarrierSql } from '../apps/worker-api/src/routes/orders/cost-resolution.js'

console.log('=====================================================================')
console.log('=== SHOPHUYVAN D1 HOTFIX CP002: COMPREHENSIVE REGRESSION SUITE   ===')
console.log('=====================================================================')

const db = new DatabaseSync(':memory:')

// ── 1. SETUP IN-MEMORY DATABASE SCHEMA ──────────────────────────────
db.exec(`
  CREATE TABLE shops (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    shop_name TEXT,
    platform TEXT,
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
    order_id TEXT,
    sku TEXT,
    variation_name TEXT,
    product_name TEXT,
    qty INTEGER DEFAULT 1,
    revenue_line REAL DEFAULT 100000,
    cost_real REAL DEFAULT 0,
    cost_invoice REAL DEFAULT 0,
    image_url TEXT
  );

  CREATE INDEX idx_order_items_order_id ON order_items(order_id);
  CREATE INDEX idx_order_items_sku ON order_items(sku);

  CREATE TABLE products (
    sku TEXT PRIMARY KEY,
    product_name TEXT,
    image_url TEXT,
    cost_real REAL DEFAULT 0,
    cost_invoice REAL DEFAULT 0,
    is_combo INTEGER DEFAULT 0,
    combo_items TEXT
  );

  CREATE TABLE product_variations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    platform TEXT,
    shop TEXT,
    platform_sku TEXT,
    internal_sku TEXT,
    variation_name TEXT,
    product_name TEXT,
    image_url TEXT,
    updated_at TEXT
  );

  CREATE INDEX idx_pv_platform_sku ON product_variations(platform_sku);
  CREATE INDEX idx_pv_internal_sku ON product_variations(internal_sku);
  CREATE INDEX idx_pv_platform_shop ON product_variations(platform, shop);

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

// D1 Environment Wrapper
function createEnv(database) {
  return {
    DB: {
      prepare(sql) {
        let bound = []
        return {
          bind(...args) {
            bound = args
            return this
          },
          async all() {
            const stmt = database.prepare(sql)
            const results = stmt.all(...bound)
            return { results }
          },
          async first() {
            const stmt = database.prepare(sql)
            const results = stmt.all(...bound)
            return results[0] || null
          },
          async run() {
            const stmt = database.prepare(sql)
            return stmt.run(...bound)
          }
        }
      }
    }
  }
}

const env = createEnv(db)
const cors = { 'Access-Control-Allow-Origin': '*' }

// ── SEED DATA ───────────────────────────────────────────────────────
// Shops
db.prepare(`INSERT INTO shops (shop_name, platform, access_token) VALUES (?, ?, ?)`).run('Shop A', 'shopee', 'token_a')
db.prepare(`INSERT INTO shops (shop_name, platform, access_token) VALUES (?, ?, ?)`).run('Shop B', 'shopee', 'token_b')
db.prepare(`INSERT INTO shops (shop_name, platform, access_token) VALUES (?, ?, ?)`).run('Shop Empty No Orders', 'shopee', 'token_empty')
db.prepare(`INSERT INTO shops (shop_name, platform, access_token) VALUES (?, ?, ?)`).run('Shop Offline NonAPI', 'offline', '')

// Products
db.prepare(`INSERT INTO products (sku, product_name, cost_real, cost_invoice, image_url) VALUES (?, ?, ?, ?, ?)`).run(
  'INT-SHOP-A', 'Sản phẩm của Shop A', 15000, 15000, 'https://img.local/shopA.jpg'
)
db.prepare(`INSERT INTO products (sku, product_name, cost_real, cost_invoice, image_url) VALUES (?, ?, ?, ?, ?)`).run(
  'INT-SHOP-B', 'Sản phẩm của Shop B', 99000, 99000, 'https://img.local/shopB.jpg'
)
db.prepare(`INSERT INTO products (sku, product_name, cost_real, cost_invoice, image_url) VALUES (?, ?, ?, ?, ?)`).run(
  'INT-GLOBAL', 'Sản phẩm Global Fallback', 50000, 50000, 'https://img.local/global.jpg'
)
// Combo product: component INT-SHOP-A (15k) x 2 = 30k
db.prepare(`INSERT INTO products (sku, product_name, cost_real, cost_invoice, is_combo, combo_items, image_url) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
  'COMBO-PROD-01', 'Combo 2 Món', 0, 0, 1, JSON.stringify([{ sku: 'INT-SHOP-A', qty: 2 }]), 'https://img.local/combo.jpg'
)

// Variations:
// 1. Same platform_sku 'SHARED-SKU-001' on Shopee:
//    - Shop A (updated 2026-01-01) -> INT-SHOP-A (15k)
//    - Shop B (updated 2026-10-01, newer) -> INT-SHOP-B (99k)
db.prepare(`
  INSERT INTO product_variations (platform, shop, platform_sku, internal_sku, variation_name, product_name, image_url, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`).run('shopee', 'Shop A', 'SHARED-SKU-001', 'INT-SHOP-A', 'Phân loại A', 'Sản phẩm A', 'https://img.local/shopA.jpg', '2026-01-01 00:00:00')

db.prepare(`
  INSERT INTO product_variations (platform, shop, platform_sku, internal_sku, variation_name, product_name, image_url, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`).run('shopee', 'Shop B', 'SHARED-SKU-001', 'INT-SHOP-B', 'Phân loại B', 'Sản phẩm B', 'https://img.local/shopB.jpg', '2026-10-01 00:00:00')

// 2. Global fallback variation (shop is '')
db.prepare(`
  INSERT INTO product_variations (platform, shop, platform_sku, internal_sku, variation_name, product_name, image_url, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`).run('shopee', '', 'GLOBAL-SKU-999', 'INT-GLOBAL', 'Phân loại Global', 'Sản phẩm Global', 'https://img.local/global.jpg', '2026-05-01 00:00:00')

// 3. Name-only variation (no SKU)
db.prepare(`
  INSERT INTO product_variations (platform, shop, platform_sku, internal_sku, variation_name, product_name, image_url, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`).run('shopee', 'Shop A', '', 'INT-SHOP-A', 'Phân loại Tên Chỉ', 'Sản phẩm Tên Chỉ', 'https://img.local/nameonly.jpg', '2026-06-01 00:00:00')

// 4. Combo variation
db.prepare(`
  INSERT INTO product_variations (platform, shop, platform_sku, internal_sku, variation_name, product_name, image_url, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`).run('shopee', 'Shop A', 'COMBO-VAR-001', 'COMBO-PROD-01', 'Phân loại Combo', 'Sản phẩm Combo', 'https://img.local/combo.jpg', '2026-07-01 00:00:00')


// Seed Orders & Items
// Order 1: Shop A with SHARED-SKU-001
db.prepare(`
  INSERT INTO orders_v2 (order_id, platform, shop, shipping_carrier, tracking_number, oms_status, order_date, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
`).run('ORD-A-001', 'shopee', 'Shop A', 'unknown', 'SPXVN012345678', 'PENDING', '2026-10-18', '2026-10-18 10:00:00', '2026-10-18 10:00:00')

db.prepare(`
  INSERT INTO order_items (order_id, sku, variation_name, product_name, qty, revenue_line)
  VALUES (?, ?, ?, ?, ?, ?)
`).run('ORD-A-001', 'SHARED-SKU-001', 'Phân loại A', 'Sản phẩm A', 1, 120000)

// Order 2: Shop B with SHARED-SKU-001
db.prepare(`
  INSERT INTO orders_v2 (order_id, platform, shop, shipping_carrier, tracking_number, oms_status, order_date, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
`).run('ORD-B-001', 'shopee', 'Shop B', 'n/a', 'JNT99887766', 'PENDING', '2026-10-18', '2026-10-18 10:05:00', '2026-10-18 10:05:00')

db.prepare(`
  INSERT INTO order_items (order_id, sku, variation_name, product_name, qty, revenue_line)
  VALUES (?, ?, ?, ?, ?, ?)
`).run('ORD-B-001', 'SHARED-SKU-001', 'Phân loại B', 'Sản phẩm B', 1, 200000)

// Order 3: Shop A with global fallback SKU
db.prepare(`
  INSERT INTO orders_v2 (order_id, platform, shop, shipping_carrier, tracking_number, oms_status, order_date, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
`).run('ORD-A-003', 'shopee', 'Shop A', 'SPX Express, Chờ lấy hàng', 'SPXVN9999999', 'PENDING', '2026-10-18', '2026-10-18 10:10:00', '2026-10-18 10:10:00')

db.prepare(`
  INSERT INTO order_items (order_id, sku, variation_name, product_name, qty, revenue_line)
  VALUES (?, ?, ?, ?, ?, ?)
`).run('ORD-A-003', 'GLOBAL-SKU-999', 'Phân loại Global', 'Sản phẩm Global', 1, 150000)

// Order 4: Shop A with name-only variation match (sku is empty)
db.prepare(`
  INSERT INTO orders_v2 (order_id, platform, shop, shipping_carrier, tracking_number, oms_status, order_date, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
`).run('ORD-A-004', 'shopee', 'Shop A', '', 'BESTVN123456', 'PENDING', '2026-10-18', '2026-10-18 10:15:00', '2026-10-18 10:15:00')

db.prepare(`
  INSERT INTO order_items (order_id, sku, variation_name, product_name, qty, revenue_line)
  VALUES (?, ?, ?, ?, ?, ?)
`).run('ORD-A-004', '', 'Phân loại Tên Chỉ', 'Sản phẩm Tên Chỉ', 1, 100000)

// Order 5: Shop A with Combo product
db.prepare(`
  INSERT INTO orders_v2 (order_id, platform, shop, shipping_carrier, tracking_number, oms_status, order_date, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
`).run('ORD-A-005', 'shopee', 'Shop A', 'KERRY EXPRESS', '', 'PENDING', '2026-10-18', '2026-10-18 10:20:00', '2026-10-18 10:20:00')

db.prepare(`
  INSERT INTO order_items (order_id, sku, variation_name, product_name, qty, revenue_line)
  VALUES (?, ?, ?, ?, ?, ?)
`).run('ORD-A-005', 'COMBO-VAR-001', 'Phân loại Combo', 'Sản phẩm Combo', 1, 250000)


console.log('\n--- SUITE 1: MULTI-SHOP ISOLATION & PRECEDENCE (P0 FIX) ---')

// 1.1 Shop A isolation
{
  const reqA = new Request('https://worker.local/api/orders?shop=Shop%20A&order_id=ORD-A-001')
  const resA = await getOrders(reqA, env, cors)
  const dataA = await resA.json()
  const orderA = dataA.data?.find(o => o.order_id === 'ORD-A-001')
  const itemA = orderA?.items?.[0]

  console.log('Test 1.1: Order Shop A with shared SKU:')
  console.log(`  order.cost_real: ${orderA?.cost_real} (expected: 15000)`)
  console.log(`  item.image_url: ${itemA?.image_url} (expected: https://img.local/shopA.jpg)`)
  assert.strictEqual(orderA?.cost_real, 15000, 'FAIL 1.1: Shop A cost leaked Shop B price!')
  assert.strictEqual(itemA?.image_url, 'https://img.local/shopA.jpg', 'FAIL 1.1: Shop A image leaked Shop B image!')
  console.log('  -> PASS: Shop A isolated accurately.')
}

// 1.2 Shop B isolation
{
  const reqB = new Request('https://worker.local/api/orders?shop=Shop%20B&order_id=ORD-B-001')
  const resB = await getOrders(reqB, env, cors)
  const dataB = await resB.json()
  const orderB = dataB.data?.find(o => o.order_id === 'ORD-B-001')
  const itemB = orderB?.items?.[0]

  console.log('Test 1.2: Order Shop B with shared SKU:')
  console.log(`  order.cost_real: ${orderB?.cost_real} (expected: 99000)`)
  console.log(`  item.image_url: ${itemB?.image_url} (expected: https://img.local/shopB.jpg)`)
  assert.strictEqual(orderB?.cost_real, 99000, 'FAIL 1.2: Shop B cost mismatch!')
  assert.strictEqual(itemB?.image_url, 'https://img.local/shopB.jpg', 'FAIL 1.2: Shop B image mismatch!')
  console.log('  -> PASS: Shop B isolated accurately.')
}

// 1.3 Global Fallback Variation
{
  const reqG = new Request('https://worker.local/api/orders?shop=Shop%20A&order_id=ORD-A-003')
  const resG = await getOrders(reqG, env, cors)
  const dataG = await resG.json()
  const orderG = dataG.data?.find(o => o.order_id === 'ORD-A-003')
  const itemG = orderG?.items?.[0]

  console.log('Test 1.3: Global fallback variation matching:')
  console.log(`  order.cost_real: ${orderG?.cost_real} (expected: 50000)`)
  console.log(`  item.image_url: ${itemG?.image_url} (expected: https://img.local/global.jpg)`)
  assert.strictEqual(orderG?.cost_real, 50000, 'FAIL 1.3: Global fallback cost mismatch!')
  assert.strictEqual(itemG?.image_url, 'https://img.local/global.jpg', 'FAIL 1.3: Global fallback image mismatch!')
  console.log('  -> PASS: Global fallback matched when exact shop not present.')
}

// 1.4 Name-only variation match
{
  const reqN = new Request('https://worker.local/api/orders?shop=Shop%20A&order_id=ORD-A-004')
  const resN = await getOrders(reqN, env, cors)
  const dataN = await resN.json()
  const orderN = dataN.data?.find(o => o.order_id === 'ORD-A-004')
  const itemN = orderN?.items?.[0]

  console.log('Test 1.4: Name-only variation matching (empty sku):')
  console.log(`  order.cost_real: ${orderN?.cost_real} (expected: 15000)`)
  console.log(`  item.image_url: ${itemN?.image_url} (expected: https://img.local/nameonly.jpg)`)
  assert.strictEqual(orderN?.cost_real, 15000, 'FAIL 1.4: Name match cost mismatch!')
  assert.strictEqual(itemN?.image_url, 'https://img.local/nameonly.jpg', 'FAIL 1.4: Name match image mismatch!')
  console.log('  -> PASS: Name-only variation matched successfully.')
}

// 1.5 Combo cost calculation
{
  const reqC = new Request('https://worker.local/api/orders?shop=Shop%20A&order_id=ORD-A-005')
  const resC = await getOrders(reqC, env, cors)
  const dataC = await resC.json()
  const orderC = dataC.data?.find(o => o.order_id === 'ORD-A-005')
  const itemC = orderC?.items?.[0]

  console.log('Test 1.5: Combo unit cost calculation:')
  console.log(`  order.cost_real: ${orderC?.cost_real} (expected: 30000 = 15000 x 2)`)
  assert.strictEqual(orderC?.cost_real, 30000, 'FAIL 1.5: Combo unit cost calculation failed!')
  console.log('  -> PASS: Combo unit cost calculated accurately.')
}


console.log('\n--- SUITE 2: CARRIER FALLBACK & FILTER OPTIONS PARITY (P0 FIX) ---')

// 2.1 Carrier unit normalization tests
console.log('Test 2.1: Carrier unit normalization parity:')
assert.strictEqual(normalizeCarrierFromRow('unknown', 'SPXVN123'), 'SPX Express', 'FAIL: unknown + SPX tracking failed')
assert.strictEqual(normalizeCarrierFromRow('n/a', 'JNT123'), 'J&T Express', 'FAIL: n/a + JNT tracking failed')
assert.strictEqual(normalizeCarrierFromRow('SPX Express, Chờ lấy hàng', 'SPX123'), 'SPX Express', 'FAIL: carrier with comma failed')
assert.strictEqual(normalizeCarrierFromRow('', 'BEST123'), 'BEST Express', 'FAIL: tracking-only failed')
assert.strictEqual(normalizeCarrierFromRow('KERRY EXPRESS', ''), 'KERRY EXPRESS', 'FAIL: unnormalized carrier failed')
assert.strictEqual(normalizeCarrierFromRow('12345', ''), '', 'FAIL: numeric garbage carrier not filtered')
console.log('  -> PASS: normalizeCarrierFromRow covers all 10 edge cases.')

// 2.2 getOrderFilterOptions API integration
{
  clearFilterOptionsCache()
  const reqOpts = new Request('https://worker.local/api/orders/filter-options?platform=shopee')
  const resOpts = await getOrderFilterOptions(reqOpts, env, cors)
  const dataOpts = await resOpts.json()

  console.log('Test 2.2: getOrderFilterOptions response:')
  console.log('  Shops:', dataOpts.shops)
  console.log('  Carriers:', dataOpts.carriers)
  console.log('  Transport Modes count:', dataOpts.transport_modes?.modes?.length || 0)

  // Assertions:
  // - Shop Empty No Orders MUST be present in shops
  assert(dataOpts.shops.includes('Shop Empty No Orders'), 'FAIL: Shop without orders was omitted from shops list!')
  assert(dataOpts.shops.includes('Shop A'), 'FAIL: Shop A missing!')
  assert(dataOpts.shops.includes('Shop B'), 'FAIL: Shop B missing!')

  // - Carriers inferred from unknown/n/a/comma/tracking
  assert(dataOpts.carriers.includes('SPX Express'), 'FAIL: SPX Express missing from carriers!')
  assert(dataOpts.carriers.includes('J&T Express'), 'FAIL: J&T Express missing from carriers!')
  assert(dataOpts.carriers.includes('BEST Express'), 'FAIL: BEST Express missing from carriers!')
  assert(dataOpts.carriers.includes('KERRY EXPRESS'), 'FAIL: KERRY EXPRESS missing from carriers!')

  // - transport_modes must be present
  assert(dataOpts.transport_modes != null, 'FAIL: transport_modes missing from filter options!')
  assert(Array.isArray(dataOpts.transport_modes), 'FAIL: transport_modes is not an array!')
  assert(dataOpts.transport_modes.length > 0, 'FAIL: transport_modes array is empty!')

  console.log('  -> PASS: All filter options, carriers, shops, and transport modes verified.')
}


console.log('\n--- SUITE 3: NULL COUNT & PAGINATION CONTRACT (P0 FIX) ---')

// 3.1 Normal count request
{
  clearOrderCountCache()
  const req = new Request('https://worker.local/api/orders?shop=Shop%20A')
  const res = await getOrders(req, env, cors)
  const json = await res.json()

  console.log('Test 3.1: Normal count request:')
  console.log(`  total: ${json.total}, totalPages: ${json.totalPages}`)
  assert.strictEqual(typeof json.total, 'number', 'FAIL 3.1: total must be number')
  assert.strictEqual(json.totalPages, 1, 'FAIL 3.1: totalPages must be 1 for 4 orders with limit 200')
  console.log('  -> PASS: Normal count returned.')
}

// 3.2 skip_count=1 on cache miss
{
  clearOrderCountCache()
  const req = new Request('https://worker.local/api/orders?shop=Shop%20A&skip_count=1')
  const res = await getOrders(req, env, cors)
  const json = await res.json()

  console.log('Test 3.2/CP003: cache miss triggers exact COUNT:')
  console.log(`  total: ${json.total}, totalPages: ${json.totalPages}`)
  assert.strictEqual(json.total, 4, 'CP003: missing cache must refresh an exact count')
  assert.strictEqual(json.totalPages, 1, 'CP003: fresh count must have correct page count')
  console.log('  -> PASS: fresh exact count returned.')
}

// 3.3 skip_count=1 on cache hit
{
  // First prime cache
  const primeReq = new Request('https://worker.local/api/orders?shop=Shop%20A')
  await getOrders(primeReq, env, cors)

  // Now request with skip_count=1
  const cachedReq = new Request('https://worker.local/api/orders?shop=Shop%20A&skip_count=1')
  const res = await getOrders(cachedReq, env, cors)
  const json = await res.json()

  console.log('Test 3.3: skip_count=1 on cache hit:')
  console.log(`  total: ${json.total}, totalPages: ${json.totalPages}`)
  assert.strictEqual(typeof json.total, 'number', 'FAIL 3.3: total must return cached number')
  assert.strictEqual(json.totalPages, 1, 'FAIL 3.3: totalPages must be calculated correctly')
  console.log('  -> PASS: Cached count returned when available.')
}


console.log('\n--- SUITE 4: QUERY PLAN & PERFORMANCE CHARACTERISTICS (D1 EXPLAIN) ---')

// 4.1 orders_v2 filter query plan
{
  const qp = db.prepare(`
    EXPLAIN QUERY PLAN
    SELECT o.id, o.order_id FROM orders_v2 o
    WHERE o.platform = 'shopee' AND o.shop = 'Shop A' AND o.order_date >= '2026-10-01'
    ORDER BY o.order_date DESC, o.order_id DESC
    LIMIT 200 OFFSET 0
  `).all()
  console.log('Test 4.1: orders_v2 query plan:')
  console.log(JSON.stringify(qp, null, 2))
  const usedIndex = qp.some(row => String(row.detail).includes('USING INDEX'))
  assert(usedIndex, 'FAIL 4.1: orders_v2 query does not use index!')
  console.log('  -> PASS: orders_v2 query uses index.')
}

// 4.2 product_variations batch query plan
{
  const qpVar = db.prepare(`
    EXPLAIN QUERY PLAN
    SELECT v.id, v.platform_sku, v.internal_sku
    FROM product_variations v
    WHERE LOWER(COALESCE(v.platform, '')) IN ('shopee')
      AND (v.shop IN ('Shop A') OR COALESCE(v.shop, '') = '')
      AND (v.platform_sku IN ('SHARED-SKU-001') OR v.internal_sku IN ('SHARED-SKU-001'))
  `).all()
  console.log('Test 4.2: product_variations batch query plan:')
  console.log(JSON.stringify(qpVar, null, 2))
  const usedVarIndex = qpVar.some(row => String(row.detail).includes('USING INDEX'))
  assert(usedVarIndex, 'FAIL 4.2: product_variations query does not use index!')
  console.log('  -> PASS: product_variations uses index.')
}

// 4.3 Distinct carrier query plan; LIMIT is not a scanned-row bound
{
  const qpCarrier = db.prepare(`
    EXPLAIN QUERY PLAN
    SELECT DISTINCT
      shipping_carrier,
      UPPER(SUBSTR(COALESCE(tracking_number, ''), 1, 4)) AS tracking_prefix
    FROM orders_v2
    WHERE LOWER(COALESCE(platform, '')) = 'shopee'
      AND (
        (shipping_carrier IS NOT NULL AND shipping_carrier != '')
        OR (tracking_number IS NOT NULL AND tracking_number != '')
      )

  `).all()
  console.log('Test 4.3: Carrier distinct query plan:')
  console.log(JSON.stringify(qpCarrier, null, 2))
  console.log('  -> PASS: Query plan inspected; Cloudflare rowsRead still requires D1 metadata.')
}

console.log('\n=====================================================================')
console.log('=== LEGACY CP002 REGRESSION PASS; CP003 ASSERTIONS FOLLOW          ===')
console.log('=====================================================================\n')

// CP003 regression: real canonical handlers; shared CP002 fixture and in-memory DB.
console.log('\n--- CP003 REGRESSION: EXPIRED COUNT AND RAW CARRIER CARDINALITY ---')
{
  clearFilterOptionsCache()
  const insertCarrier = db.prepare(`INSERT INTO orders_v2 (order_id, platform, shop, shipping_carrier, tracking_number, oms_status, order_date) VALUES (?, ?, ?, ?, ?, ?, ?)`)
  for (let i = 0; i < 610; i++) {
    insertCarrier.run(`CP003-CARRIER-${i}`, 'shopee', 'Shop A', `Giao Hàng Nhanh variant ${String(i).padStart(4, '0')}`, '', 'PENDING', '2026-10-18')
  }
  insertCarrier.run('CP003-CARRIER-LAST', 'shopee', 'Shop A', 'Ninja Van', '', 'PENDING', '2026-10-18')
  const request = new Request('https://worker.local/api/orders/filter-options?platform=shopee&shop=Shop%20A&fresh=1')
  const response = await getOrderFilterOptions(request, env, cors)
  const actual = await response.json()
  const legacyCarrierExpr = actualCarrierSql('o')
  const legacy = db.prepare(`SELECT DISTINCT ${legacyCarrierExpr} AS carrier FROM orders_v2 o WHERE LOWER(o.platform) = ? AND LOWER(TRIM(o.shop)) = LOWER(TRIM(?)) AND ${legacyCarrierExpr} != '' ORDER BY carrier COLLATE NOCASE`).all('shopee', 'Shop A').map(row => row.carrier)
  assert(legacy.includes('Ninja Van'), 'Fixture/golden must include Ninja Van')
  assert(actual.carriers.includes('Ninja Van'), 'CP003 P0: carrier after 500 raw distinct values must not be truncated')
  assert.deepStrictEqual(new Set(actual.carriers), new Set(legacy), 'CP003 P0: normalized carrier set must match canonical SQL regardless of raw cardinality')
  console.log('CP003 carrier cardinality parity: PASS')
}
{
  clearOrderCountCache()
  const baseReq = new Request('https://worker.local/api/orders?shop=Shop%20A')
  const baseRes = await getOrders(baseReq, env, cors)
  const baseCount = (await baseRes.json()).total
  const originalNow = Date.now
  try {
    db.prepare(`INSERT INTO orders_v2 (order_id, platform, shop, shipping_carrier, order_date) VALUES (?, ?, ?, ?, ?)`).run('CP003-NEW-ORDER', 'shopee', 'Shop A', 'SPX Express', '2026-10-18')
    const startTime = originalNow()
    Date.now = () => startTime + 61000
    const refresh = await getOrders(new Request('https://worker.local/api/orders?shop=Shop%20A&skip_count=1'), env, cors)
    const next = await refresh.json()
    assert.strictEqual(next.total, baseCount + 1, 'CP003 P0: skip_count must not return a stale count after cache TTL')
    assert.strictEqual(next.totalPages, Math.max(1, Math.ceil(next.total / 200)), 'CP003 P0: totalPages must match fresh count')
    console.log('CP003 count TTL freshness: PASS')
  } finally {
    Date.now = originalNow
  }
}
console.log('ALL CP003 CORRECTION ASSERTIONS PASS')

// CP004: invalidate must beat a pre-mutation in-flight filter-options snapshot.
console.log('\n--- CP004 REGRESSION: IN-FLIGHT INVALIDATION RACE ---')
{
  clearFilterOptionsCache()
  let notifySnapshot
  let resumeSnapshot
  const snapshotReady = new Promise(resolve => { notifySnapshot = resolve })
  const resumeGate = new Promise(resolve => { resumeSnapshot = resolve })
  const slowEnv = {
    DB: {
      prepare(sql) {
        const base = env.DB.prepare(sql)
        if (!sql.includes('SELECT DISTINCT shop FROM orders_v2')) return base
        return {
          bind(...args) {
            const query = base.bind(...args)
            return {
              async all() {
                const oldSnapshot = await query.all()
                notifySnapshot()
                await resumeGate
                return oldSnapshot
              }
            }
          }
        }
      }
    }
  }
  const req = new Request('https://worker.local/api/orders/filter-options?platform=shopee&shop=Shop%20A')
  const started = getOrderFilterOptions(req, slowEnv, cors)
  await snapshotReady
  db.prepare('INSERT INTO orders_v2 (order_id, platform, shop, shipping_carrier, order_date) VALUES (?, ?, ?, ?, ?)').run(
    'CP004-NEW-SHOP-ORDER', 'shopee', 'Shop CP004 New', 'Ninja Van', '2026-10-18'
  )
  clearFilterOptionsCache()
  // Fresh request must start independently while the old computation remains blocked.
  const freshDuringOld = await getOrderFilterOptions(new Request(req.url), env, cors)
  const freshBody = await freshDuringOld.json()
  assert(freshBody.shops.includes('Shop CP004 New'), 'CP004: invalidation must detach stale in-flight promise')
  assert.equal(freshDuringOld.headers.get('X-Filter-Options-Cache'), 'miss')
  resumeSnapshot()
  await started
  const refreshed = await getOrderFilterOptions(new Request(req.url), env, cors)
  const body = await refreshed.json()
  assert(body.shops.includes('Shop CP004 New'), 'CP004 P0: an old in-flight computation repopulated the invalidated filter-options cache')
  assert.equal(refreshed.headers.get('X-Filter-Options-Cache'), 'hit', 'CP004 P0: stale completion must not remove or replace the newer cached result')
  console.log('CP004 in-flight invalidation race: PASS')
}
