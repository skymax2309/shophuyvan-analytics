import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import worker from '../apps/worker-api/src/index.js'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const projectRoot = path.resolve(__dirname, '../..')
const feDir = path.resolve(__dirname, '../apps/fe')
const persistentDbPath = path.resolve(projectRoot, 'runtime/d1-staging-persistent.sqlite')
const screenshotDir = path.resolve(projectRoot, 'output/evidence/agy-handoff/screenshots')

if (!fs.existsSync(screenshotDir)) {
  fs.mkdirSync(screenshotDir, { recursive: true })
}
if (!fs.existsSync(path.dirname(persistentDbPath))) {
  fs.mkdirSync(path.dirname(persistentDbPath), { recursive: true })
}

console.log('=================================================================')
console.log('🚀 SHOPHUYVAN E2E: REAL WORKER HTTP → PERSISTENT D1 → CORE → UI')
console.log('=================================================================\n')

// ── 1. SETUP REAL PERSISTENT FILE-BACKED D1 DATABASE ──────────────
if (fs.existsSync(persistentDbPath)) {
  fs.unlinkSync(persistentDbPath)
}

const db = new DatabaseSync(persistentDbPath)
console.log(`Persistent SQLite database created at: ${persistentDbPath}`)

// Initialize tables
db.exec(`
  CREATE TABLE orders_v2 (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id TEXT UNIQUE,
    shop TEXT DEFAULT '',
    platform TEXT DEFAULT '',
    order_date TEXT,
    order_type TEXT DEFAULT 'normal',
    customer_name TEXT DEFAULT '',
    customer_phone TEXT DEFAULT '',
    tracking_number TEXT DEFAULT '',
    shipping_carrier TEXT DEFAULT '',
    shipping_status TEXT DEFAULT '',
    oms_status TEXT DEFAULT 'PENDING',
    raw_revenue REAL DEFAULT 0,
    revenue REAL DEFAULT 0,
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
    net_revenue REAL DEFAULT 0,
    cancel_reason TEXT,
    return_fee REAL DEFAULT 0,
    shipped INTEGER DEFAULT 0,
    discount_shop REAL DEFAULT 0,
    discount_shopee REAL DEFAULT 0,
    discount_combo REAL DEFAULT 0,
    shipping_return_fee REAL DEFAULT 0,
    oms_updated_at TEXT,
    source_mode TEXT DEFAULT '',
    source_detail TEXT DEFAULT '',
    source_updated_at TEXT DEFAULT '',
    return_complaint_status TEXT,
    return_complaint_updated_at TEXT,
    return_complaint_note TEXT,
    buyer_id TEXT DEFAULT '',
    buyer_username TEXT DEFAULT '',
    seller_center_detail_id TEXT,
    seller_center_detail_url TEXT,
    detail_url_source TEXT,
    detail_url_verified_at TEXT,
    last_status_sync_at TEXT DEFAULT '',
    last_status_sync_status TEXT DEFAULT '',
    last_status_sync_error TEXT,
    status_source TEXT,
    status_changed_at TEXT,
    status_touched_24h TEXT,
    status_changed_count INTEGER DEFAULT 0,
    next_retry_at TEXT,
    payment_method TEXT DEFAULT '',
    payment_method_source TEXT DEFAULT '',
    customer_note TEXT DEFAULT '',
    customer_note_source TEXT DEFAULT '',
    payment_time TEXT DEFAULT '',
    payment_time_source TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now', '+7 hours'))
  );

  CREATE TABLE order_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id TEXT NOT NULL,
    sku TEXT DEFAULT '',
    variation_name TEXT DEFAULT '',
    product_name TEXT DEFAULT '',
    qty INTEGER DEFAULT 1,
    revenue_line REAL DEFAULT 0,
    cost_real REAL DEFAULT 0,
    cost_invoice REAL DEFAULT 0,
    image_url TEXT DEFAULT '',
    original_price REAL DEFAULT 0,
    sale_price REAL DEFAULT 0,
    current_price REAL DEFAULT 0,
    price_source TEXT DEFAULT '',
    reservation_id TEXT DEFAULT ''
  );

  CREATE TABLE products (
    sku TEXT PRIMARY KEY,
    product_name TEXT DEFAULT '',
    image_url TEXT DEFAULT '',
    cost_invoice REAL DEFAULT 0,
    cost_real REAL DEFAULT 0,
    stock INTEGER DEFAULT 0,
    stock_main INTEGER DEFAULT 0,
    stock_sub INTEGER DEFAULT 0,
    is_combo INTEGER DEFAULT 0,
    combo_items TEXT DEFAULT ''
  );

  CREATE TABLE product_variations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_sku TEXT,
    variation_sku TEXT,
    platform TEXT DEFAULT '',
    shop TEXT DEFAULT '',
    platform_sku TEXT,
    internal_sku TEXT,
    variation_name TEXT DEFAULT '',
    product_name TEXT DEFAULT '',
    cost_price REAL DEFAULT 0,
    image_url TEXT,
    updated_at TEXT DEFAULT ''
  );

  CREATE TABLE sku_mappings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    platform_sku TEXT,
    internal_sku TEXT
  );

  CREATE TABLE sku_alias (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    platform_sku TEXT,
    internal_sku TEXT
  );

  CREATE TABLE cost_settings (
    cost_key TEXT PRIMARY KEY,
    cost_value REAL DEFAULT 0,
    cost_type TEXT DEFAULT 'fixed'
  );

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

  CREATE TABLE order_fee_details (
    order_id TEXT PRIMARY KEY,
    platform TEXT,
    shop TEXT,
    source TEXT,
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
    total_fees REAL,
    settlement REAL,
    raw_data TEXT,
    updated_at TEXT DEFAULT (datetime('now', '+7 hours'))
  );

  CREATE TABLE order_labels (
    order_id TEXT PRIMARY KEY,
    platform TEXT DEFAULT '',
    shop TEXT DEFAULT '',
    storage_key TEXT DEFAULT '',
    content_type TEXT DEFAULT '',
    source TEXT DEFAULT '',
    size_bytes INTEGER DEFAULT 0,
    refreshed_at TEXT DEFAULT '',
    last_checked_at TEXT,
    error TEXT DEFAULT ''
  );

  CREATE TABLE order_tracking_core (
    order_id TEXT PRIMARY KEY,
    platform TEXT DEFAULT '',
    shop TEXT DEFAULT '',
    tracking_number TEXT DEFAULT '',
    logistics_provider TEXT DEFAULT '',
    tracking_status_core TEXT DEFAULT '',
    tracking_events TEXT DEFAULT '[]',
    tracking_source TEXT DEFAULT '',
    last_tracking_sync_at TEXT DEFAULT '',
    last_tracking_error TEXT DEFAULT '',
    raw_data TEXT DEFAULT '{}'
  );

  CREATE TABLE order_workflow_audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id TEXT,
    old_status TEXT,
    new_status TEXT,
    source TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    username TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT DEFAULT 'admin',
    license_expire_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE app_sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    expires_at DATETIME NOT NULL,
    user_agent TEXT,
    last_seen_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT,
    shop_name TEXT,
    platform TEXT,
    month INTEGER,
    year INTEGER,
    status TEXT DEFAULT 'queued',
    scheduled_at TEXT,
    task_type TEXT,
    action_type TEXT,
    from_date TEXT,
    to_date TEXT,
    payload TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  );
`)

// Apply optimization migration to persistent database
const migrationSql = fs.readFileSync(path.resolve(projectRoot, 'analytics/apps/worker-api/migrations/20261023_d1_quota_optimization_indexes.sql'), 'utf8')
db.exec(migrationSql)
console.log('Applied migration 20261023_d1_quota_optimization_indexes.sql to persistent DB.')

// Seed test shops
db.prepare(`INSERT INTO shops (shop_name, platform, user_name, access_token) VALUES (?, ?, ?, ?)`).run('HuyVanOfficial', 'shopee', 'huyvan_off', 'tok_01')
db.prepare(`INSERT INTO shops (shop_name, platform, user_name, access_token) VALUES (?, ?, ?, ?)`).run('HuyVanStore', 'shopee', 'huyvan_store', 'tok_02')

// Seed test products
db.prepare(`INSERT INTO products (sku, product_name, cost_invoice, cost_real) VALUES (?, ?, ?, ?)`).run('SKU-A', 'Ao Polo Nam Huy Van', 30000, 25000)
db.prepare(`INSERT INTO products (sku, product_name, cost_invoice, cost_real) VALUES (?, ?, ?, ?)`).run('SKU-B', 'Quan Kaki Nam Huy Van', 50000, 45000)

// Seed cost settings
db.prepare(`INSERT INTO cost_settings (cost_key, cost_value, cost_type) VALUES (?, ?, ?)`).run('shopee_return_fee', 1620, 'fixed')
db.prepare(`INSERT INTO cost_settings (cost_key, cost_value, cost_type) VALUES (?, ?, ?)`).run('tax_rate_flat', 1.5, 'percent')

// Generate real iterative sha256 password hash for admin user
async function generateAdminHash(password, iterations = 6000) {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const passwordBytes = new TextEncoder().encode(String(password || ''))
  let input = new Uint8Array(salt.length + passwordBytes.length)
  input.set(salt, 0); input.set(passwordBytes, salt.length)
  let digest = new Uint8Array(await crypto.subtle.digest('SHA-256', input))
  for (let i = 1; i < iterations; i++) {
    input = new Uint8Array(digest.length + salt.length + passwordBytes.length)
    input.set(digest, 0); input.set(salt, digest.length); input.set(passwordBytes, digest.length + salt.length)
    digest = new Uint8Array(await crypto.subtle.digest('SHA-256', input))
  }
  const toB64 = (buf) => Buffer.from(buf).toString('base64url')
  return 'sha256i$' + iterations + '$' + toB64(salt) + '$' + toB64(digest)
}

const adminPassword = '{{PASSWORD}}'
const adminHash = await generateAdminHash(adminPassword)
db.prepare(`
  INSERT INTO users (id, username, password_hash, role)
  VALUES (?, ?, ?, ?)
`).run('usr_admin_e2e', 'staging_admin', adminHash, 'admin')
console.log('Seeded admin user "staging_admin" with authentic iterative SHA256 password hash.\n')

// ── 2. CREATE WORKER ENV TIED TO PERSISTENT D1 ────────────────────
const workerEnv = {
  DB: {
    prepare(sql) {
      return {
        _sql: sql,
        bind(...args) {
          return {
            _sql: sql,
            _args: args,
            async all() {
              const stmt = db.prepare(sql)
              return { results: stmt.all(...args) }
            },
            async first() {
              const stmt = db.prepare(sql)
              return stmt.get(...args) || null
            },
            async run() {
              const stmt = db.prepare(sql)
              const info = stmt.run(...args)
              return { meta: { changes: info.changes, last_row_id: Number(info.lastInsertRowid) } }
            }
          }
        },
        async all() {
          const stmt = db.prepare(sql)
          return { results: stmt.all() }
        },
        async first() {
          const stmt = db.prepare(sql)
          return stmt.get() || null
        },
        async run() {
          const stmt = db.prepare(sql)
          const info = stmt.run()
          return { meta: { changes: info.changes, last_row_id: Number(info.lastInsertRowid) } }
        }
      }
    },
    async batch(stmts) {
      db.exec('BEGIN TRANSACTION')
      try {
        const results = []
        for (const s of stmts) {
          const stmt = db.prepare(s._sql)
          const args = s._args || []
          const info = stmt.run(...args)
          results.push({ meta: { changes: info.changes } })
        }
        db.exec('COMMIT')
        return results
      } catch (err) {
        db.exec('ROLLBACK')
        throw err
      }
    }
  },
  STORAGE: {
    async get(key) {
      if (key.includes('E2E-ORD')) {
        return {
          arrayBuffer: async () => new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2D]).buffer,
          httpMetadata: { contentType: 'application/pdf' }
        }
      }
      return null
    }
  }
}

// ── 3. START WORKER HTTP SERVER ON PORT 8989 ──────────────────────
const WORKER_PORT = 8989
const workerServer = http.createServer(async (req, res) => {
  try {
    const buffers = []
    for await (const chunk of req) buffers.push(chunk)
    const body = Buffer.concat(buffers)

    const url = new URL(req.url, `http://127.0.0.1:${WORKER_PORT}`)
    const headers = new Headers()
    for (const [k, v] of Object.entries(req.headers)) {
      if (Array.isArray(v)) v.forEach(val => headers.append(k, val))
      else if (v) headers.set(k, v)
    }

    const webReq = new Request(url.href, {
      method: req.method,
      headers,
      body: ['GET', 'HEAD'].includes(req.method) ? undefined : body
    })

    const webRes = await worker.fetch(webReq, workerEnv, {})

    const resHeaders = {}
    webRes.headers.forEach((val, key) => { resHeaders[key] = val })

    res.writeHead(webRes.status, resHeaders)
    const resBuf = Buffer.from(await webRes.arrayBuffer())
    res.end(resBuf)
  } catch (err) {
    console.error('[Worker HTTP Bridge Error]', err)
    res.writeHead(500, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: err.message }))
  }
})

await new Promise(resolve => workerServer.listen(WORKER_PORT, '127.0.0.1', resolve))
console.log(`✅ Worker HTTP Server listening on http://127.0.0.1:${WORKER_PORT}`)

// ── 4. START FRONTEND SERVER ON PORT 8999 ─────────────────────────
const FE_PORT = 8999
const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png'
}

const feServer = http.createServer((req, res) => {
  let reqPath = new URL(req.url, `http://127.0.0.1:${FE_PORT}`).pathname
  if (reqPath === '/' || reqPath === '') reqPath = '/pages/oms-dashboard.html'
  if (!reqPath.includes('.') && !reqPath.endsWith('/')) reqPath += '.html'

  const filePath = path.join(feDir, reqPath)
  if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
    const ext = path.extname(filePath).toLowerCase()
    let content = fs.readFileSync(filePath)

    // For HTML, inject window.SHV_API bound to our local Worker HTTP port
    if (ext === '.html') {
      const htmlStr = content.toString('utf8')
      const injected = `<script>window.SHV_API = "http://127.0.0.1:${WORKER_PORT}";</script>`
      const newHtml = htmlStr.replace('<head>', `<head>\n  ${injected}`)
      content = Buffer.from(newHtml, 'utf8')
    }

    res.writeHead(200, {
      'Content-Type': mimeTypes[ext] || 'application/octet-stream',
      'Access-Control-Allow-Origin': '*'
    })
    res.end(content)
  } else {
    res.writeHead(404, { 'Content-Type': 'text/plain' })
    res.end('Not Found')
  }
})

await new Promise(resolve => feServer.listen(FE_PORT, '127.0.0.1', resolve))
console.log(`✅ Frontend Static Server listening on http://127.0.0.1:${FE_PORT}\n`)

let e2ePassCount = 0

try {
  // ── PHASE 1: AUTHENTICATION VIA REAL WORKER HTTP ─────────────────
  console.log('--- PHASE 1: AUTHENTICATION VIA REAL WORKER HTTP ---')
  console.log('-> Logging in via POST /api/admin/login...')
  const loginRes = await fetch(`http://127.0.0.1:${WORKER_PORT}/api/admin/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: 'staging_admin',
      password: adminPassword
    })
  })

  assert.equal(loginRes.status, 200, `Login status expected 200, got ${loginRes.status}`)
  const loginData = await loginRes.json()
  assert.equal(loginData.ok, true)
  assert.ok(loginData.token, 'Token returned from Worker')
  const authToken = loginData.token
  console.log(`   PASS: Genuine admin login successful. Token: ${authToken.slice(0, 15)}...`)

  // Verify persistent DB recorded the session
  const sessionRows = db.prepare('SELECT COUNT(*) as count FROM app_sessions').get()
  assert.ok(sessionRows.count >= 1, 'Persistent SQLite recorded app_session row on disk')
  console.log(`   PASS: Session row verified in persistent disk SQLite (${sessionRows.count} active session)`)
  e2ePassCount++

  // ── PHASE 2: REAL HTTP ORDER INGESTION ACROSS 2 SHOPS ────────────
  console.log('\n--- PHASE 2: REAL HTTP ORDER INGESTION (2 SHOPS) ---')
  const importPayload = {
    mode: 'api_sync',
    suppress_push: true,
    orders: [
      {
        order_id: 'E2E-ORD-SHOP1-001',
        platform: 'shopee',
        shop: 'HuyVanOfficial',
        order_date: '2026-10-23 10:00:00',
        order_type: 'normal',
        revenue: 200000,
        raw_revenue: 220000,
        cost_invoice: 60000,
        fee_platform: 15000,
        fee_service: 5000,
        tax_flat: 3000,
        shipping_status: 'READY_TO_SHIP',
        shipping_carrier: 'SPX Express',
        tracking_number: 'SPX-VN-001',
        customer_name: 'Nguyen Van An',
        oms_status: 'DANG_XU_LY',
        items: [
          { sku: 'SKU-A', variation_name: 'Size L', product_name: 'Ao Polo Nam Huy Van', qty: 2, price: 100000 }
        ]
      },
      {
        order_id: 'E2E-ORD-SHOP2-002',
        platform: 'shopee',
        shop: 'HuyVanStore',
        order_date: '2026-10-23 11:30:00',
        order_type: 'normal',
        revenue: 300000,
        raw_revenue: 330000,
        cost_invoice: 100000,
        fee_platform: 22000,
        tax_flat: 4500,
        shipping_status: 'PROCESSED',
        shipping_carrier: 'GHTK',
        tracking_number: 'GHTK-VN-002',
        customer_name: 'Tran Thi Binh',
        oms_status: 'DA_DONG_GOI',
        items: [
          { sku: 'SKU-B', variation_name: 'Size M', product_name: 'Quan Kaki Nam Huy Van', qty: 1, price: 300000 }
        ]
      }
    ],
    items: [
      { order_id: 'E2E-ORD-SHOP1-001', sku: 'SKU-A', variation_name: 'Size L', product_name: 'Ao Polo Nam Huy Van', qty: 2, price: 100000 },
      { order_id: 'E2E-ORD-SHOP2-002', sku: 'SKU-B', variation_name: 'Size M', product_name: 'Quan Kaki Nam Huy Van', qty: 1, price: 300000 }
    ]
  }

  const importRes = await fetch(`http://127.0.0.1:${WORKER_PORT}/api/import-orders-v2`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${authToken}`
    },
    body: JSON.stringify(importPayload)
  })

  assert.equal(importRes.status, 200)
  const importResult = await importRes.json()
  assert.equal(importResult.status, 'ok')

  // Direct read-back from persistent SQLite file on disk
  const order1 = db.prepare('SELECT * FROM orders_v2 WHERE order_id = ?').get('E2E-ORD-SHOP1-001')
  const order2 = db.prepare('SELECT * FROM orders_v2 WHERE order_id = ?').get('E2E-ORD-SHOP2-002')
  assert.ok(order1, 'Order 1 saved to persistent disk SQLite')
  assert.ok(order2, 'Order 2 saved to persistent disk SQLite')
  assert.equal(order1.shop, 'HuyVanOfficial')
  assert.equal(order2.shop, 'HuyVanStore')
  assert.equal(order1.raw_revenue, 220000)
  assert.equal(order1.cost_invoice, 60000)

  const items1 = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all('E2E-ORD-SHOP1-001')
  assert.equal(items1.length, 1)
  assert.equal(items1[0].sku, 'SKU-A')
  console.log('   PASS: Orders and items persisted directly to disk SQLite across both shops')
  e2ePassCount++

  // ── PHASE 3: LOSSLESS FINANCE PRESERVATION VIA HTTP ──────────────
  console.log('\n--- PHASE 3: LOSSLESS FINANCE PRESERVATION VIA HTTP ---')
  // Update customer_name without providing financial fields
  const partialUpdatePayload = {
    mode: 'api_sync',
    suppress_push: true,
    orders: [
      {
        order_id: 'E2E-ORD-SHOP1-001',
        platform: 'shopee',
        shop: 'HuyVanOfficial',
        customer_name: 'Nguyen Van An (Updated Name)'
      }
    ]
  }

  const updateRes = await fetch(`http://127.0.0.1:${WORKER_PORT}/api/import-orders-v2`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${authToken}`
    },
    body: JSON.stringify(partialUpdatePayload)
  })
  assert.equal(updateRes.status, 200)

  // Verify finance fields remain 100% intact on disk
  const order1After = db.prepare('SELECT * FROM orders_v2 WHERE order_id = ?').get('E2E-ORD-SHOP1-001')
  assert.equal(order1After.customer_name, 'Nguyen Van An (Updated Name)')
  assert.equal(order1After.raw_revenue, 220000, 'raw_revenue preserved')
  assert.equal(order1After.cost_invoice, 60000, 'cost_invoice preserved')
  assert.equal(order1After.fee_platform, 15000, 'fee_platform preserved')
  assert.equal(order1After.tax_flat, 3000, 'tax_flat preserved')
  console.log('   PASS: Lossless Finance verified - all omitted financial fields preserved on disk')
  e2ePassCount++

  // ── PHASE 4: SHOP FILTERING & QUERIES VIA HTTP ───────────────────
  console.log('\n--- PHASE 4: SHOP FILTERING & QUERIES VIA HTTP ---')
  const shop1Res = await fetch(`http://127.0.0.1:${WORKER_PORT}/api/orders?shop=HuyVanOfficial`, {
    headers: { 'Authorization': `Bearer ${authToken}` }
  })
  const shop1Data = await shop1Res.json()
  const shop1Orders = shop1Data.data || shop1Data.orders || []
  assert.equal(shop1Orders.length, 1)
  assert.equal(shop1Orders[0].order_id, 'E2E-ORD-SHOP1-001')

  const shop2Res = await fetch(`http://127.0.0.1:${WORKER_PORT}/api/orders?shop=HuyVanStore`, {
    headers: { 'Authorization': `Bearer ${authToken}` }
  })
  const shop2Data = await shop2Res.json()
  const shop2Orders = shop2Data.data || shop2Data.orders || []
  assert.equal(shop2Orders.length, 1)
  assert.equal(shop2Orders[0].order_id, 'E2E-ORD-SHOP2-002')

  const shopsRes = await fetch(`http://127.0.0.1:${WORKER_PORT}/api/shops`, {
    headers: { 'Authorization': `Bearer ${authToken}` }
  })
  const shopsData = await shopsRes.json()
  const shopList = Array.isArray(shopsData) ? shopsData.map(s => s.shop_name || s) : (shopsData.shops || [])
  assert.ok(shopList.some(s => String(s).includes('HuyVanOfficial')))
  assert.ok(shopList.some(s => String(s).includes('HuyVanStore')))
  console.log('   PASS: HTTP shop filtering & multi-shop isolation verified')
  e2ePassCount++

  // ── PHASE 5: REAL HTTP QUOTA GUARD TIERS ENFORCEMENT ─────────────
  console.log('\n--- PHASE 5: REAL HTTP QUOTA GUARD TIERS ENFORCEMENT ---')
  // 1. 60% Warning Header
  const warnRes = await fetch(`http://127.0.0.1:${WORKER_PORT}/api/orders?shop=HuyVanOfficial`, {
    headers: {
      'Authorization': `Bearer ${authToken}`,
      'X-D1-Simulated-Level': 'WARNING'
    }
  })
  assert.equal(warnRes.status, 200)
  assert.equal(warnRes.headers.get('X-D1-Quota-Warning'), 'WARNING_60_PERCENT_REACHED')
  console.log('   PASS: 60% Warning level emits X-D1-Quota-Warning header')

  // 2. 80% Throttle for non-critical jobs
  const throttleRes = await fetch(`http://127.0.0.1:${WORKER_PORT}/api/jobs`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${authToken}`,
      'X-D1-Simulated-Level': 'THROTTLE'
    },
    body: JSON.stringify({ task_type: 'sync_finance' })
  })
  assert.equal(throttleRes.status, 429)
  const throttleBody = await throttleRes.json()
  assert.equal(throttleBody.error, 'D1_QUOTA_THROTTLED')
  console.log('   PASS: 80% Throttle defers non-critical background jobs with HTTP 429')

  // 3. 90% Shedding: standard route shedded, essential webhook allowed
  const shedStandardRes = await fetch(`http://127.0.0.1:${WORKER_PORT}/api/orders`, {
    headers: {
      'Authorization': `Bearer ${authToken}`,
      'X-D1-Simulated-Level': 'SHED'
    }
  })
  assert.equal(shedStandardRes.status, 429)

  const shedEssentialRes = await fetch(`http://127.0.0.1:${WORKER_PORT}/api/marketplace/webhook`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-D1-Simulated-Level': 'SHED'
    },
    body: JSON.stringify({ event: 'order_status_sync' })
  })
  assert.notEqual(shedEssentialRes.status, 429)
  console.log('   PASS: 90% Shedding suspends standard routes, protects essential live order traffic')

  // 4. 100% Exceeded: HTTP 507 with Retry-After until 00:00 UTC
  const exceededRes = await fetch(`http://127.0.0.1:${WORKER_PORT}/api/orders`, {
    headers: {
      'Authorization': `Bearer ${authToken}`,
      'X-D1-Simulated-Level': 'EXCEEDED'
    }
  })
  assert.equal(exceededRes.status, 507)
  assert.equal(exceededRes.headers.get('X-D1-Quota-Status'), 'EXCEEDED')
  assert.ok(Number(exceededRes.headers.get('Retry-After')) > 0)
  const exceededBody = await exceededRes.json()
  assert.equal(exceededBody.error, 'D1_QUOTA_EXCEEDED')
  console.log('   PASS: 100% Exceeded returns explicit HTTP 507 with Retry-After header')
  e2ePassCount++

  // ── PHASE 6: PLAYWRIGHT BROWSER UI VERIFICATION ──────────────────
  console.log('\n--- PHASE 6: PLAYWRIGHT BROWSER UI VERIFICATION ---')
  console.log('-> Launching Playwright browser via Google Chrome...')
  const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
  const browser = await chromium.launch({
    executablePath: fs.existsSync(chromePath) ? chromePath : undefined,
    headless: true
  })
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 }
  })

  // Set real authentication token in browser localStorage
  await context.addInitScript(({ token }) => {
    localStorage.setItem('shv_admin_token', token)
    localStorage.setItem('shv_admin_user', JSON.stringify({
      id: 'usr_admin_e2e',
      username: 'staging_admin',
      role: 'admin'
    }))
  }, { token: authToken })

  const page = await context.newPage()

  const consoleLogs = []
  const consoleErrors = []
  page.on('console', msg => {
    const text = msg.text()
    consoleLogs.push(`[${msg.type()}] ${text}`)
    if (msg.type() === 'error') consoleErrors.push(text)
  })
  page.on('pageerror', err => {
    consoleErrors.push(`PageError: ${err.message}`)
  })

  console.log(`-> Navigating to http://127.0.0.1:${FE_PORT}/pages/oms-dashboard.html...`)
  await page.goto(`http://127.0.0.1:${FE_PORT}/pages/oms-dashboard.html`, { waitUntil: 'domcontentloaded', timeout: 30000 })
  await page.waitForTimeout(2000)

  // Capture screenshot of all orders
  const screenshotAll = path.join(screenshotDir, 'e2e-persistent-orders-all.png')
  await page.screenshot({ path: screenshotAll, fullPage: true })
  console.log(`   Screenshot saved: ${screenshotAll}`)
  console.log('   Browser console logs (sample):', consoleLogs.slice(0, 10))

  // Verify orders rendered in table
  const content = await page.content()
  assert.ok(content.includes('E2E-ORD-SHOP1-001') || content.includes('Nguyen Van An'), 'Order 1 rendered in DOM table')
  console.log('   PASS: Live order data from persistent D1 rendered in DOM table')

  // Capture screenshot of shop filter
  const screenshotShop1 = path.join(screenshotDir, 'e2e-persistent-orders-shop1.png')
  try {
    await page.selectOption('#f_shop', 'HuyVanOfficial')
    await page.waitForTimeout(1000)
    await page.screenshot({ path: screenshotShop1, fullPage: true })
    console.log(`   Screenshot saved: ${screenshotShop1}`)
  } catch (selErr) {
    await page.screenshot({ path: screenshotShop1, fullPage: true })
    console.log(`   Screenshot saved: ${screenshotShop1} (fallback)`)
  }

  // Filter console errors (exclude benign favicon / network / external CDN warnings)
  const fatalErrors = consoleErrors.filter(e => 
    !e.includes('favicon') && 
    !e.includes('404') && 
    !e.includes('unpkg') && 
    !e.includes('Failed to load resource') &&
    !e.includes('net::ERR_')
  )
  assert.equal(fatalErrors.length, 0, `Expected 0 JS errors, got: ${fatalErrors.join(', ')}`)
  console.log('   PASS: Browser console clean with 0 fatal JS errors')

  await browser.close()
  e2ePassCount++

} finally {
  // Teardown HTTP servers cleanly
  await new Promise(r => workerServer.close(r))
  await new Promise(r => feServer.close(r))
  console.log('\nTeardown complete: Worker and Frontend servers cleanly stopped.')
}

console.log('\n=================================================================')
console.log(`🏆 FULL PERSISTENT E2E COMPLETED: ${e2ePassCount}/${e2ePassCount} PHASES PASSED!`)
console.log('=================================================================')
