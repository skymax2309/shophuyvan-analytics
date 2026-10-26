import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { importOrdersV2 } from '../apps/worker-api/src/routes/orders/import-orders-v2.js'

console.log('--- RUNNING REAL SQLITE / D1 LOSSLESS & INTEGRITY TESTS ---')

function createRealD1() {
  const db = new DatabaseSync(':memory:')

  // Create schemas for orders_v2, order_items, products, cost_settings, etc.
  db.exec(`
    CREATE TABLE orders_v2 (
      order_id TEXT PRIMARY KEY,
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
      cancel_reason TEXT,
      return_fee REAL DEFAULT 0,
      shipped INTEGER DEFAULT 0,
      discount_shop REAL DEFAULT 0,
      discount_shopee REAL DEFAULT 0,
      discount_combo REAL DEFAULT 0,
      shipping_return_fee REAL DEFAULT 0,
      shipping_status TEXT DEFAULT '',
      shipping_carrier TEXT DEFAULT '',
      tracking_number TEXT DEFAULT '',
      customer_name TEXT DEFAULT '',
      buyer_id TEXT DEFAULT '',
      buyer_username TEXT DEFAULT '',
      payment_method TEXT DEFAULT '',
      payment_method_source TEXT DEFAULT '',
      customer_note TEXT DEFAULT '',
      customer_note_source TEXT DEFAULT '',
      oms_status TEXT DEFAULT 'PENDING',
      source_mode TEXT DEFAULT '',
      source_detail TEXT DEFAULT '',
      source_updated_at TEXT DEFAULT '',
      oms_updated_at TEXT DEFAULT '',
      last_status_sync_at TEXT DEFAULT '',
      last_status_sync_status TEXT DEFAULT '',
      payment_time TEXT DEFAULT '',
      payment_time_source TEXT DEFAULT ''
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
      fee_platform REAL,
      fee_payment REAL,
      fee_affiliate REAL,
      fee_ads REAL,
      fee_piship REAL,
      fee_service REAL,
      fee_packaging REAL,
      fee_operation REAL,
      fee_labor REAL
    );

    CREATE TABLE product_variations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_sku TEXT,
      variation_sku TEXT,
      platform_sku TEXT,
      internal_sku TEXT,
      cost_price REAL DEFAULT 0,
      image_url TEXT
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
  `)

  // D1 adapter wrapping node:sqlite
  const env = {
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
                const rows = stmt.all(...args)
                return { results: rows }
              },
              async first() {
                const stmt = db.prepare(sql)
                const row = stmt.get(...args)
                return row || null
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
            const rows = stmt.all()
            return { results: rows }
          },
          async first() {
            const stmt = db.prepare(sql)
            const row = stmt.get()
            return row || null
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
    }
  }

  return { db, env }
}

const cors = { 'Access-Control-Allow-Origin': '*' }

// ── TEST 1: Pre-seed order with rich financial data, then update ONLY customer_name ──
{
  const { db, env } = createRealD1()

  // Pre-seed order
  db.prepare(`
    INSERT INTO orders_v2 (
      order_id, platform, shop, order_date, order_type,
      revenue, raw_revenue, cost_invoice, cost_real, fee,
      profit_invoice, profit_real, tax_flat, tax_income,
      fee_platform, fee_payment, customer_name, oms_status, shipping_status
    ) VALUES (
      'ORD-001', 'shopee', 'HuyVan', '2026-10-22 10:00:00', 'normal',
      100000, 110000, 40000, 35000, 12000,
      48000, 53000, 1500, 17000,
      8000, 4000, 'Original Name', 'PENDING', 'LOGISTICS_PACKAGED'
    )
  `).run()

  // Pre-seed items
  db.prepare(`
    INSERT INTO order_items (order_id, sku, product_name, qty, revenue_line, cost_real, cost_invoice)
    VALUES ('ORD-001', 'SKU-A', 'Product A', 2, 60000, 20000, 25000),
           ('ORD-001', 'SKU-B', 'Product B', 1, 40000, 15000, 15000)
  `).run()

  // Call importOrdersV2 updating ONLY customer_name (NO finance fields, NO items in payload)
  const req = new Request('https://worker.local/api/import-orders-v2', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      mode: 'api_sync',
      suppress_push: true,
      orders: [{
        order_id: 'ORD-001',
        customer_name: 'Updated Name'
      }]
    })
  })

  const res = await importOrdersV2(req, env, cors)
  assert.equal(res.status, 200)

  // Query DB directly
  const row = db.prepare('SELECT * FROM orders_v2 WHERE order_id = ?').get('ORD-001')
  console.log('After updating customer_name only, row in DB:', {
    customer_name: row.customer_name,
    raw_revenue: row.raw_revenue,
    cost_invoice: row.cost_invoice,
    fee_platform: row.fee_platform,
    tax_flat: row.tax_flat,
    revenue: row.revenue
  })

  assert.equal(row.customer_name, 'Updated Name', 'Customer name must be updated')
  assert.equal(row.raw_revenue, 110000, 'raw_revenue must NOT be clobbered to 0 when omitted')
  assert.equal(row.cost_invoice, 40000, 'cost_invoice must NOT be clobbered to 0 when omitted')
  assert.equal(row.fee_platform, 8000, 'fee_platform must NOT be clobbered to 0 when omitted')
  assert.equal(row.tax_flat, 1500, 'tax_flat must NOT be clobbered to 0 when omitted')
  assert.equal(row.revenue, 100000, 'revenue must NOT be clobbered to 0 when omitted')

  // Query order_items: must still have both items
  const items = db.prepare('SELECT sku, qty FROM order_items WHERE order_id = ? ORDER BY sku').all('ORD-001')
  assert.equal(items.length, 2, 'order_items must NOT be deleted when items array is omitted from payload')
  console.log('TEST 1 (Omitted finance fields + empty items preserve existing): PASS')
}

// ── TEST 2: Pre-seed order, then update ONLY revenue ──
{
  const { db, env } = createRealD1()

  db.prepare(`
    INSERT INTO orders_v2 (
      order_id, platform, shop, order_date, order_type,
      revenue, raw_revenue, cost_invoice, cost_real, fee,
      profit_invoice, profit_real, tax_flat, tax_income,
      fee_platform, fee_payment, customer_name, oms_status, shipping_status
    ) VALUES (
      'ORD-002', 'shopee', 'HuyVan', '2026-10-22 10:00:00', 'normal',
      100000, 110000, 40000, 35000, 12000,
      48000, 53000, 1500, 17000,
      8000, 4000, 'Alice', 'PENDING', 'LOGISTICS_PACKAGED'
    )
  `).run()

  const req = new Request('https://worker.local/api/import-orders-v2', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      mode: 'api_sync',
      suppress_push: true,
      orders: [{
        order_id: 'ORD-002',
        revenue: 150000
      }]
    })
  })

  const res = await importOrdersV2(req, env, cors)
  assert.equal(res.status, 200)

  const row = db.prepare('SELECT * FROM orders_v2 WHERE order_id = ?').get('ORD-002')
  assert.equal(row.revenue, 150000, 'revenue must be updated to 150000')
  assert.equal(row.raw_revenue, 110000, 'raw_revenue must be preserved (not clobbered to 0)')
  assert.equal(row.cost_invoice, 40000, 'cost_invoice must be preserved (not clobbered to 0)')
  assert.equal(row.fee_platform, 8000, 'fee_platform must be preserved (not clobbered to 0)')
  console.log('TEST 2 (Update revenue only preserves other finance fields): PASS')
}

// ── TEST 3: Explicit Zero vs Explicit Null ──
{
  const { db, env } = createRealD1()

  db.prepare(`
    INSERT INTO orders_v2 (
      order_id, platform, shop, revenue, fee_platform, oms_status, shipping_status
    ) VALUES (
      'ORD-003', 'shopee', 'HuyVan', 100000, 8000, 'PENDING', 'LOGISTICS_PACKAGED'
    )
  `).run()

  // 3.1 Explicit 0 must set fee_platform to 0
  const reqZero = new Request('https://worker.local/api/import-orders-v2', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      mode: 'api_sync',
      suppress_push: true,
      orders: [{
        order_id: 'ORD-003',
        fee_platform: 0
      }]
    })
  })
  await importOrdersV2(reqZero, env, cors)
  const rowZero = db.prepare('SELECT fee_platform FROM orders_v2 WHERE order_id = ?').get('ORD-003')
  assert.equal(rowZero.fee_platform, 0, 'Explicit 0 must update fee_platform to 0')

  // 3.2 Explicit null must set fee_platform to null
  const reqNull = new Request('https://worker.local/api/import-orders-v2', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      mode: 'api_sync',
      suppress_push: true,
      orders: [{
        order_id: 'ORD-003',
        fee_platform: null
      }]
    })
  })
  await importOrdersV2(reqNull, env, cors)
  const rowNull = db.prepare('SELECT fee_platform FROM orders_v2 WHERE order_id = ?').get('ORD-003')
  assert.equal(rowNull.fee_platform, null, 'Explicit null must update fee_platform to null')
  console.log('TEST 3 (Explicit zero and null): PASS')
}

// ── TEST 4: Partial Items Payload (Delta/Merge) ──
{
  const { db, env } = createRealD1()

  db.prepare(`
    INSERT INTO orders_v2 (order_id, platform, shop, oms_status, shipping_status)
    VALUES ('ORD-004', 'shopee', 'HuyVan', 'PENDING', 'LOGISTICS_PACKAGED')
  `).run()

  db.prepare(`
    INSERT INTO order_items (order_id, sku, variation_name, product_name, qty, revenue_line)
    VALUES ('ORD-004', 'SKU-A', 'Den', 'Ao Thun', 1, 50000),
           ('ORD-004', 'SKU-B', 'Trang', 'Quan Jean', 2, 100000)
  `).run()

  // Incoming payload has ONLY SKU-A updated to qty: 3, but NO SKU-B (partial update, not snapshot)
  const req = new Request('https://worker.local/api/import-orders-v2', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      mode: 'api_sync',
      suppress_push: true,
      orders: [{ order_id: 'ORD-004' }],
      items: [{
        order_id: 'ORD-004',
        sku: 'SKU-A',
        variation_name: 'Den',
        product_name: 'Ao Thun',
        qty: 3,
        price: 150000
      }]
    })
  })

  await importOrdersV2(req, env, cors)

  const items = db.prepare('SELECT sku, variation_name, qty, revenue_line FROM order_items WHERE order_id = ? ORDER BY sku').all('ORD-004')
  assert.equal(items.length, 2, 'Partial item update must NOT delete SKU-B')
  assert.equal(items[0].sku, 'SKU-A')
  assert.equal(items[0].qty, 3, 'SKU-A qty must be updated to 3')
  assert.equal(items[1].sku, 'SKU-B')
  assert.equal(items[1].qty, 2, 'SKU-B must be preserved')
  console.log('TEST 4 (Partial items update preserves non-mentioned items): PASS')
}

// ── TEST 5: Authoritative Snapshot Items Payload ──
{
  const { db, env } = createRealD1()

  db.prepare(`
    INSERT INTO orders_v2 (order_id, platform, shop, oms_status, shipping_status)
    VALUES ('ORD-005', 'shopee', 'HuyVan', 'PENDING', 'LOGISTICS_PACKAGED')
  `).run()

  db.prepare(`
    INSERT INTO order_items (order_id, sku, variation_name, product_name, qty, revenue_line)
    VALUES ('ORD-005', 'SKU-A', 'Den', 'Ao Thun', 1, 50000),
           ('ORD-005', 'SKU-B', 'Trang', 'Quan Jean', 2, 100000)
  `).run()

  // Incoming payload has ONLY SKU-A, explicitly marked as snapshot/full items
  const req = new Request('https://worker.local/api/import-orders-v2', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      mode: 'api_sync',
      items_mode: 'snapshot',
      suppress_push: true,
      orders: [{ order_id: 'ORD-005' }],
      items: [{
        order_id: 'ORD-005',
        sku: 'SKU-A',
        variation_name: 'Den',
        product_name: 'Ao Thun',
        qty: 1,
        price: 50000
      }]
    })
  })

  await importOrdersV2(req, env, cors)

  const items = db.prepare('SELECT sku FROM order_items WHERE order_id = ? ORDER BY sku').all('ORD-005')
  assert.equal(items.length, 1, 'Authoritative snapshot removes omitted items')
  assert.equal(items[0].sku, 'SKU-A')
  console.log('TEST 5 (Authoritative snapshot mode removes omitted items): PASS')
}

// ── TEST 6: Zero Quantity Item ──
{
  const { db, env } = createRealD1()

  const req = new Request('https://worker.local/api/import-orders-v2', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      mode: 'api_sync',
      suppress_push: true,
      orders: [{ order_id: 'ORD-006', platform: 'shopee', shop: 'HuyVan' }],
      items: [{
        order_id: 'ORD-006',
        sku: 'SKU-ZERO',
        product_name: 'Free Gift or Canceled item',
        qty: 0,
        price: 0
      }]
    })
  })

  await importOrdersV2(req, env, cors)

  const items = db.prepare('SELECT sku, qty FROM order_items WHERE order_id = ?').all('ORD-006')
  assert.equal(items.length, 1)
  assert.equal(items[0].qty, 0, 'Zero qty must be preserved as 0, not coerced to 1')
  console.log('TEST 6 (Zero quantity item preserved): PASS')
}

// ── TEST 7: Transaction Atomicity on Insert Failure ──
{
  const { db, env } = createRealD1()

  db.prepare(`
    INSERT INTO orders_v2 (order_id, platform, shop, oms_status, shipping_status)
    VALUES ('ORD-007', 'shopee', 'HuyVan', 'PENDING', 'LOGISTICS_PACKAGED')
  `).run()

  db.prepare(`
    INSERT INTO order_items (order_id, sku, product_name, qty, revenue_line)
    VALUES ('ORD-007', 'SKU-ORIGINAL', 'Original Product', 1, 50000)
  `).run()

  // Make DB batch throw on item insert
  const originalBatch = env.DB.batch
  let batchCallCount = 0
  env.DB.batch = async function (stmts) {
    batchCallCount++
    // If it's the items update batch (or any batch with item inserts), inject a failure
    if (stmts.some(s => s._sql.includes('order_items'))) {
      throw new Error('SIMULATED_D1_DISK_FULL_OR_NETWORK_ERROR')
    }
    return originalBatch(stmts)
  }

  const req = new Request('https://worker.local/api/import-orders-v2', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      mode: 'api_sync',
      suppress_push: true,
      orders: [{ order_id: 'ORD-007' }],
      items: [{
        order_id: 'ORD-007',
        sku: 'SKU-NEW',
        qty: 2
      }]
    })
  })

  const res = await importOrdersV2(req, env, cors)
  assert.equal(res.status, 500, 'Batch error must return status 500')

  // Check DB: original item must NOT have been deleted!
  const items = db.prepare('SELECT sku, qty FROM order_items WHERE order_id = ?').all('ORD-007')
  assert.equal(items.length, 1, 'Original items must NOT be lost on batch failure')
  assert.equal(items[0].sku, 'SKU-ORIGINAL')
  console.log('TEST 7 (Transaction atomicity protects items on failure): PASS')
}
