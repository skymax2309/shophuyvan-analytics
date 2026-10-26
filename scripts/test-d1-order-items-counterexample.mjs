import { DatabaseSync } from 'node:sqlite'
import assert from 'node:assert'
import { getOrders } from '../apps/worker-api/src/routes/orders/read-update-webhook.js'

console.log('=== TEST COUNTEREXAMPLE: CROSS-SHOP ISOLATION IN ORDER ITEMS ENRICHMENT ===')

const db = new DatabaseSync(':memory:')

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

// Seed products p2 for Shop A and Shop B
db.prepare(`INSERT INTO products (sku, product_name, cost_real, cost_invoice, image_url) VALUES (?, ?, ?, ?, ?)`).run(
  'INT-SHOP-A', 'Sản phẩm của Shop A', 15000, 15000, 'https://img.local/shopA.jpg'
)
db.prepare(`INSERT INTO products (sku, product_name, cost_real, cost_invoice, image_url) VALUES (?, ?, ?, ?, ?)`).run(
  'INT-SHOP-B', 'Sản phẩm của Shop B', 99000, 99000, 'https://img.local/shopB.jpg'
)

// Seed variations: SAME SKU 'SHARED-SKU-001' on Shopee, but distinct shops!
// Shop B was updated LATER ('2026-10-01') than Shop A ('2026-01-01')
db.prepare(`
  INSERT INTO product_variations (platform, shop, platform_sku, internal_sku, variation_name, product_name, image_url, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`).run('shopee', 'Shop A', 'SHARED-SKU-001', 'INT-SHOP-A', 'Phân loại A', 'Sản phẩm A', 'https://img.local/shopA.jpg', '2026-01-01 00:00:00')

db.prepare(`
  INSERT INTO product_variations (platform, shop, platform_sku, internal_sku, variation_name, product_name, image_url, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`).run('shopee', 'Shop B', 'SHARED-SKU-001', 'INT-SHOP-B', 'Phân loại B', 'Sản phẩm B', 'https://img.local/shopB.jpg', '2026-10-01 00:00:00')

// Seed shops
db.prepare(`INSERT INTO shops (shop_name, platform, access_token) VALUES (?, ?, ?)`).run('Shop A', 'shopee', 'token_a')
db.prepare(`INSERT INTO shops (shop_name, platform, access_token) VALUES (?, ?, ?)`).run('Shop B', 'shopee', 'token_b')

// Seed Order 1 for Shop A
db.prepare(`
  INSERT INTO orders_v2 (order_id, platform, shop, oms_status, order_date, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?)
`).run('ORD-SHOP-A-001', 'shopee', 'Shop A', 'PENDING', '2026-10-18', '2026-10-18 10:00:00', '2026-10-18 10:00:00')

db.prepare(`
  INSERT INTO order_items (order_id, sku, variation_name, product_name, qty, revenue_line)
  VALUES (?, ?, ?, ?, ?, ?)
`).run('ORD-SHOP-A-001', 'SHARED-SKU-001', 'Phân loại A', 'Sản phẩm A', 1, 120000)

function createEnvDb(db) {
  return {
    prepare(sql) {
      let boundParams = []
      return {
        bind(...args) {
          boundParams = args
          return this
        },
        async all() {
          const stmt = db.prepare(sql)
          const results = stmt.all(...boundParams)
          return { results }
        },
        async first() {
          const stmt = db.prepare(sql)
          const results = stmt.all(...boundParams)
          return results[0] || null
        },
        async run() {
          const stmt = db.prepare(sql)
          return stmt.run(...boundParams)
        }
      }
    }
  }
}

const env = { DB: createEnvDb(db) }
const cors = { 'Access-Control-Allow-Origin': '*' }

const req = new Request('https://worker.local/api/orders?shop=Shop%20A')
const res = await getOrders(req, env, cors)
const data = await res.json()

const order = data.data?.[0]
const items = order?.items || []
console.log('Result order:', JSON.stringify({
  order_id: order?.order_id,
  shop: order?.shop,
  cost_real: order?.cost_real,
  items: items
}, null, 2))

const item = items[0]
console.log('\n--- ASSERTING SHOP A ORDER INTEGRITY ---')
console.log(`Expected order cost_real: 15000, Actual: ${order?.cost_real}`)
console.log(`Expected image_url: 'https://img.local/shopA.jpg', Actual: '${item?.image_url}'`)

// Strict assertions proving cross-shop leakage
assert.strictEqual(order?.cost_real, 15000, `FAIL: order.cost_real leaked Shop B cost (${order?.cost_real} vs 15000)!`)
assert.strictEqual(item?.image_url, 'https://img.local/shopA.jpg', `FAIL: item.image_url leaked Shop B image (${item?.image_url})!`)

console.log('COUNTEREXAMPLE TEST PASSED (NO CROSS-SHOP LEAKAGE)!')
