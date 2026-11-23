import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { handleReturns } from '../apps/worker-api/src/routes/returns/index.js';
import { handleOrderWorkerRoutes } from '../apps/worker-api/src/worker-router/order-routes.js';
import { normalizeOmsStatusPair } from '../apps/worker-api/src/routes/orders/status-workflow.js';

function wrapD1(db) {
  const wrapStmt = (sql, params = []) => ({
    bind: (...boundParams) => wrapStmt(sql, boundParams),
    all: async () => {
      const stmt = db.prepare(sql);
      const rows = stmt.all(...params);
      return { results: rows };
    },
    first: async () => {
      const stmt = db.prepare(sql);
      const row = stmt.get(...params);
      return row ?? null;
    },
    run: async () => {
      const stmt = db.prepare(sql);
      const r = stmt.run(...params);
      return { success: true, meta: { changes: r.changes, lastRowId: r.lastInsertRowid }, changes: r.changes };
    }
  });

  return {
    prepare: (sql) => wrapStmt(sql),
    batch: async (stmts) => {
      const results = [];
      for (const s of stmts) {
        results.push(await s.run());
      }
      return results;
    },
    exec: async (sql) => {
      db.exec(sql);
      return { success: true };
    }
  };
}

function createTestEnv() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS orders_v2 (
      order_id TEXT PRIMARY KEY,
      platform TEXT,
      shop TEXT,
      oms_status TEXT,
      shipping_status TEXT,
      order_type TEXT,
      tracking_number TEXT,
      shipping_carrier TEXT,
      order_date TEXT,
      oms_updated_at TEXT,
      return_received_at TEXT DEFAULT '',
      return_received_by TEXT DEFAULT '',
      return_received_note TEXT DEFAULT '',
      return_complaint_status TEXT DEFAULT '',
      return_complaint_updated_at TEXT DEFAULT '',
      return_complaint_note TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS return_receive_scans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      scan_code TEXT NOT NULL,
      order_id TEXT NOT NULL,
      platform TEXT DEFAULT '',
      shop TEXT DEFAULT '',
      tracking_number TEXT DEFAULT '',
      operator TEXT DEFAULT '',
      note TEXT DEFAULT '',
      result_status TEXT DEFAULT 'received',
      created_at TEXT DEFAULT (datetime('now', '+7 hours'))
    );

    CREATE TABLE IF NOT EXISTS packing_videos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id TEXT NOT NULL,
      video_url TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now', '+7 hours'))
    );

    CREATE TABLE IF NOT EXISTS order_labels (
      order_id TEXT PRIMARY KEY,
      platform TEXT DEFAULT '',
      shop TEXT DEFAULT '',
      storage_key TEXT NOT NULL,
      content_type TEXT DEFAULT '',
      source TEXT DEFAULT '',
      size_bytes INTEGER DEFAULT 0,
      refreshed_at TEXT DEFAULT (datetime('now', '+7 hours')),
      last_checked_at TEXT,
      error TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS order_workflow_mutation_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id TEXT NOT NULL,
      mutation_source TEXT,
      mutation_reason TEXT,
      mutation_status TEXT,
      block_reason TEXT,
      previous_oms_status TEXT,
      previous_shipping_status TEXT,
      previous_tracking_number TEXT,
      previous_order_type TEXT,
      requested_oms_status TEXT,
      requested_shipping_status TEXT,
      requested_tracking_number TEXT,
      next_oms_status TEXT,
      next_shipping_status TEXT,
      next_tracking_number TEXT,
      next_order_type TEXT,
      metadata_json TEXT,
      created_at TEXT DEFAULT (datetime('now', '+7 hours'))
    );
  `);

  // Seed sample orders
  const insertOrder = sqlite.prepare(`
    INSERT INTO orders_v2 (
      order_id, platform, shop, oms_status, shipping_status, order_type, tracking_number, shipping_carrier, order_date
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
  `);

  // Two orders sharing same tracking number across different shops!
  insertOrder.run('ORD_SHOPEE_001', 'shopee', 'Shop_A', 'RETURN', 'TO_RETURN', 'return', 'TRK_COLLISION_999', 'SPX');
  insertOrder.run('ORD_LAZADA_002', 'lazada', 'Shop_B', 'RETURN', 'TO_RETURN', 'return', 'TRK_COLLISION_999', 'LEX');

  // Distinct return order
  insertOrder.run('ORD_UNIQUE_003', 'shopee', 'Shop_A', 'RETURN', 'TO_RETURN', 'return', 'TRK_UNIQUE_888', 'SPX');

  // Outbound / packing order
  insertOrder.run('ORD_PACK_004', 'shopee', 'Shop_A', 'CONFIRMED', 'LOGISTICS_REQUEST_CREATED', 'normal', 'TRK_PACK_777', 'SPX');

  const d1 = wrapD1(sqlite);
  return {
    sqlite,
    env: {
      DB: d1,
      ORDER_AUDIT_DB: d1
    },
    cors: { 'Access-Control-Allow-Origin': '*' }
  };
}

test('R39-INTEGRATION-1: Cross-Shop Tracking Collision Guard (HTTP 409 Ambiguous Block)', async () => {
  const { env, cors, sqlite } = createTestEnv();

  // 1. Scan tracking number shared between Shop_A and Shop_B without specifying order_id or shop
  const req = new Request('https://api.shophuyvan.vn/api/returns/receive-scan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      code: 'TRK_COLLISION_999'
    })
  });

  const res = await handleReturns(req, env, cors);
  assert.equal(res.status, 409, 'Must return HTTP 409 for duplicate tracking across shops');

  const json = await res.json();
  assert.equal(json.status, 'blocked');
  assert.equal(json.ambiguous, true);
  assert.ok(json.error.includes('trùng lặp'), 'Must warn about cross-shop tracking collision');
  assert.ok(json.distinct_shops.includes('Shop_A') && json.distinct_shops.includes('Shop_B'));

  // Verify zero side-effects in SQLite
  const scanRows = sqlite.prepare('SELECT * FROM return_receive_scans').all();
  assert.equal(scanRows.length, 0, 'Must NOT record return scan on ambiguous block');

  const ord1 = sqlite.prepare("SELECT shipping_status, return_received_at FROM orders_v2 WHERE order_id = 'ORD_SHOPEE_001'").get();
  assert.equal(ord1.shipping_status, 'TO_RETURN', 'Must not mutate order on ambiguous block');
  assert.equal(ord1.return_received_at, '', 'Must not set return_received_at');
});

test('R39-INTEGRATION-2: Explicit Scoped Return Scan Success (Shop & Order ID Verified)', async () => {
  const { env, cors, sqlite } = createTestEnv();

  // Scan tracking number with explicit target order_id and shop
  const req = new Request('https://api.shophuyvan.vn/api/returns/receive-scan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      code: 'TRK_COLLISION_999',
      order_id: 'ORD_SHOPEE_001',
      shop: 'Shop_A',
      operator: 'NV_Kho_01',
      note: 'Nhận hàng hoàn kho A'
    })
  });

  const res = await handleReturns(req, env, cors);
  assert.equal(res.status, 200, 'Must succeed when explicit order_id and shop are provided');

  const json = await res.json();
  assert.equal(json.status, 'ok');
  assert.equal(json.already_received, false);
  assert.equal(json.order.order_id, 'ORD_SHOPEE_001');
  assert.equal(json.order.shop, 'Shop_A');

  // Verify DB state for Shop A order
  const ordA = sqlite.prepare("SELECT * FROM orders_v2 WHERE order_id = 'ORD_SHOPEE_001'").get();
  assert.equal(ordA.shipping_status, 'LOGISTICS_RETURN_PACKAGE_RECEIVED');
  assert.equal(ordA.return_received_by, 'NV_Kho_01');
  assert.ok(ordA.return_received_at.length > 0);

  // Verify Shop B order with same tracking is completely UNTOUCHED!
  const ordB = sqlite.prepare("SELECT * FROM orders_v2 WHERE order_id = 'ORD_LAZADA_002'").get();
  assert.equal(ordB.shipping_status, 'TO_RETURN', 'Shop B order must NOT be mutated');
  assert.equal(ordB.return_received_at, '');

  // Verify return_receive_scans log
  const scans = sqlite.prepare('SELECT * FROM return_receive_scans').all();
  assert.equal(scans.length, 1);
  assert.equal(scans[0].order_id, 'ORD_SHOPEE_001');
  assert.equal(scans[0].shop, 'Shop_A');
  assert.equal(scans[0].operator, 'NV_Kho_01');
});

test('R39-INTEGRATION-3: Idempotent Return Scan Readback', async () => {
  const { env, cors, sqlite } = createTestEnv();

  // First scan
  const req1 = new Request('https://api.shophuyvan.vn/api/returns/receive-scan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      code: 'TRK_UNIQUE_888',
      order_id: 'ORD_UNIQUE_003',
      shop: 'Shop_A',
      operator: 'Kho_HuyVan'
    })
  });
  const res1 = await handleReturns(req1, env, cors);
  assert.equal(res1.status, 200);
  const json1 = await res1.json();
  assert.equal(json1.already_received, false);

  // Second scan (idempotent duplicate scan)
  const req2 = new Request('https://api.shophuyvan.vn/api/returns/receive-scan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      code: 'TRK_UNIQUE_888',
      order_id: 'ORD_UNIQUE_003',
      shop: 'Shop_A',
      operator: 'Kho_HuyVan'
    })
  });
  const res2 = await handleReturns(req2, env, cors);
  assert.equal(res2.status, 200);
  const json2 = await res2.json();
  assert.equal(json2.status, 'ok');
  assert.equal(json2.already_received, true, 'Second scan must return already_received: true');
  assert.ok(json2.message.includes('đã được xác nhận nhận hoàn trước đó'));
});

test('R39-INTEGRATION-4: Mismatched Identity & Outbound Return Protection', async () => {
  const { env, cors } = createTestEnv();

  // Mismatched shop
  const reqWrongShop = new Request('https://api.shophuyvan.vn/api/returns/receive-scan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      code: 'TRK_UNIQUE_888',
      order_id: 'ORD_UNIQUE_003',
      shop: 'WRONG_SHOP_NAME'
    })
  });
  const resWrongShop = await handleReturns(reqWrongShop, env, cors);
  assert.equal(resWrongShop.status, 409);
  const jsonShop = await resWrongShop.json();
  assert.equal(jsonShop.status, 'blocked');
  assert.ok(jsonShop.error.includes('không khớp'));

  // Mismatched order_id
  const reqWrongOrder = new Request('https://api.shophuyvan.vn/api/returns/receive-scan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      code: 'TRK_UNIQUE_888',
      order_id: 'ORD_DIFFERENT_ID',
      shop: 'Shop_A'
    })
  });
  const resWrongOrder = await handleReturns(reqWrongOrder, env, cors);
  assert.equal(resWrongOrder.status, 404); // Scanned code not found with that order_id

  // Outbound order not in return workflow
  const reqOutbound = new Request('https://api.shophuyvan.vn/api/returns/receive-scan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      code: 'TRK_PACK_777',
      order_id: 'ORD_PACK_004',
      shop: 'Shop_A'
    })
  });
  const resOutbound = await handleReturns(reqOutbound, env, cors);
  assert.equal(resOutbound.status, 409);
  const jsonOutbound = await resOutbound.json();
  assert.equal(jsonOutbound.status, 'blocked');
  assert.ok(jsonOutbound.error.includes('chưa nằm trong luồng hoàn/trả'));
});

test('R39-INTEGRATION-5: Bulk OMS Status Fail-Closed Contract & Partial Handling', async () => {
  const { env, cors, sqlite } = createTestEnv();
  const ctx = {};
  const deps = { normalizeOmsStatusPair };

  // Case A: All orders fail -> HTTP 400 status: 'error'
  const reqFail = new Request('https://api.shophuyvan.vn/api/orders/bulk-oms-status', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      order_ids: ['NON_EXISTENT_1', 'NON_EXISTENT_2'],
      oms_status: 'PENDING',
      shipping_status: 'LOGISTICS_PACKAGED'
    })
  });
  const urlFail = new URL(reqFail.url);
  const resFail = await handleOrderWorkerRoutes(reqFail, env, ctx, cors, urlFail, deps);
  assert.equal(resFail.status, 400, 'Must return HTTP 400 when all requested orders fail');
  const jsonFail = await resFail.json();
  assert.equal(jsonFail.status, 'error');
  assert.equal(jsonFail.updated, 0);
  assert.equal(jsonFail.updated_ids.length, 0);
  assert.equal(jsonFail.error_count, 2);
  assert.equal(jsonFail.errors.length, 2);

  // Case B: Partial failure (1 existing, 1 missing) -> HTTP 200 status: 'partial'
  const reqPartial = new Request('https://api.shophuyvan.vn/api/orders/bulk-oms-status', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      order_ids: ['ORD_PACK_004', 'NON_EXISTENT_3'],
      oms_status: 'PENDING',
      shipping_status: 'LOGISTICS_PACKAGED'
    })
  });
  const urlPartial = new URL(reqPartial.url);
  const resPartial = await handleOrderWorkerRoutes(reqPartial, env, ctx, cors, urlPartial, deps);
  assert.equal(resPartial.status, 200);
  const jsonPartial = await resPartial.json();
  assert.equal(jsonPartial.status, 'partial', 'Must indicate partial status');
  assert.equal(jsonPartial.updated, 1);
  assert.deepEqual(jsonPartial.updated_ids, ['ORD_PACK_004']);
  assert.equal(jsonPartial.error_count, 1);
  assert.equal(jsonPartial.errors[0].order_id, 'NON_EXISTENT_3');

  // Verify SQLite order mutation
  const ordPack = sqlite.prepare("SELECT shipping_status FROM orders_v2 WHERE order_id = 'ORD_PACK_004'").get();
  assert.equal(ordPack.shipping_status, 'LOGISTICS_PACKAGED');
});
