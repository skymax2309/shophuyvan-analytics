import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { handleReturns } from '../apps/worker-api/src/routes/returns/index.js';
import { handleOrderWorkerRoutes } from '../apps/worker-api/src/worker-router/order-routes.js';
import { normalizeOmsStatusPair } from '../apps/worker-api/src/routes/orders/status-workflow.js';
import { updateOmsStatus } from '../apps/worker-api/src/routes/orders/read-update-webhook-support.js';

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

export const TOKENS = {
  admin: 'test_token_admin_999',
  warehouse: 'test_token_warehouse_888',
  warehouse_shop_b: 'test_token_warehouse_shop_b_777',
  reviewer: 'test_token_reviewer_666'
};

function hashToken(tok) {
  return crypto.createHash('sha256').update(tok).digest('base64url');
}

function createTestEnv() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT DEFAULT 'user',
      shop TEXT DEFAULT '',
      assigned_shops TEXT DEFAULT '',
      license_expire_at DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS app_sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      expires_at DATETIME NOT NULL,
      last_seen_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      user_agent TEXT DEFAULT '',
      FOREIGN KEY(user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS orders_v2 (
      order_id TEXT PRIMARY KEY,
      platform TEXT,
      shop TEXT,
      oms_status TEXT,
      shipping_status TEXT,
      order_type TEXT,
      tracking_number TEXT,
      shipping_carrier TEXT,
      reverse_tracking_number TEXT DEFAULT '',
      rma_number TEXT DEFAULT '',
      order_date TEXT,
      oms_updated_at TEXT,
      return_received_at TEXT DEFAULT '',
      return_received_by TEXT DEFAULT '',
      return_received_note TEXT DEFAULT '',
      return_complaint_status TEXT DEFAULT '',
      return_complaint_updated_at TEXT DEFAULT '',
      return_complaint_note TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS marketplace_return_reverse_ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id TEXT NOT NULL,
      platform TEXT DEFAULT '',
      shop TEXT DEFAULT '',
      reverse_id TEXT DEFAULT '',
      tracking_number TEXT DEFAULT '',
      reverse_status TEXT DEFAULT '',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS order_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id TEXT NOT NULL,
      item_name TEXT DEFAULT '',
      original_price REAL DEFAULT 0,
      sale_price REAL DEFAULT 0,
      current_price REAL DEFAULT 0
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

  // Seed Users
  const insertUser = sqlite.prepare(`
    INSERT INTO users (id, username, password_hash, role, shop, license_expire_at)
    VALUES (?, ?, ?, ?, ?, datetime('now', '+30 days'))
  `);
  insertUser.run('usr-admin', 'admin_boss', 'hash', 'admin', '');
  insertUser.run('usr-warehouse', 'kho_huyvan', 'hash', 'warehouse', '');
  insertUser.run('usr-warehouse-b', 'kho_shop_b', 'hash', 'warehouse', 'Shop_B');
  insertUser.run('usr-reviewer', 'shopee_auditor', 'hash', 'reviewer', '');

  // Seed Sessions
  const insertSession = sqlite.prepare(`
    INSERT INTO app_sessions (token_hash, user_id, expires_at)
    VALUES (?, ?, datetime('now', '+7 days'))
  `);
  insertSession.run(hashToken(TOKENS.admin), 'usr-admin');
  insertSession.run(hashToken(TOKENS.warehouse), 'usr-warehouse');
  insertSession.run(hashToken(TOKENS.warehouse_shop_b), 'usr-warehouse-b');
  insertSession.run(hashToken(TOKENS.reviewer), 'usr-reviewer');

  // Seed Orders
  const insertOrder = sqlite.prepare(`
    INSERT INTO orders_v2 (
      order_id, platform, shop, oms_status, shipping_status, order_type, tracking_number, shipping_carrier, order_date
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
  `);

  // Cross-shop tracking collision orders
  insertOrder.run('ORD_SHOPEE_001', 'shopee', 'Shop_A', 'RETURN', 'TO_RETURN', 'return', 'TRK_COLLISION_999', 'SPX');
  insertOrder.run('ORD_LAZADA_002', 'lazada', 'Shop_B', 'RETURN', 'TO_RETURN', 'return', 'TRK_COLLISION_999', 'LEX');

  // Return order with distinct reverse ledger entry
  insertOrder.run('ORD_UNIQUE_003', 'shopee', 'Shop_A', 'RETURN', 'TO_RETURN', 'return', 'TRK_OUTBOUND_888', 'SPX');

  // Outbound / packing order
  insertOrder.run('ORD_PACK_004', 'shopee', 'Shop_A', 'CONFIRMED', 'LOGISTICS_REQUEST_CREATED', 'normal', 'TRK_PACK_777', 'SPX');

  // Seed reverse ledger for ORD_UNIQUE_003
  const insertRev = sqlite.prepare(`
    INSERT INTO marketplace_return_reverse_ledger (
      order_id, platform, shop, reverse_id, tracking_number, reverse_status
    ) VALUES (?, ?, ?, ?, ?, ?)
  `);
  insertRev.run('ORD_UNIQUE_003', 'shopee', 'Shop_A', 'RMA_REV_003', 'REV_TRK_003', 'IN_TRANSIT');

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

function authHeader(token) {
  return {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${token}`
  };
}

// ---------------------------------------------------------
// P0 AUTH & PERMISSION GATES
// ---------------------------------------------------------
test('R39-INTEGRATION-AUTH-1: Fail-Closed Unauthenticated Warehouse Access (HTTP 401)', async () => {
  const { env, cors } = createTestEnv();
  const ctx = {};
  const deps = { normalizeOmsStatusPair, updateOmsStatus };

  // 1. Returns endpoint without auth header
  const reqRet = new Request('https://api.shophuyvan.vn/api/returns/receive-scan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: 'REV_TRK_003', order_id: 'ORD_UNIQUE_003' })
  });
  const resRet = await handleReturns(reqRet, env, cors);
  assert.equal(resRet.status, 401, 'POST /api/returns/receive-scan must return 401 unauthenticated');
  const jsonRet = await resRet.json();
  assert.equal(jsonRet.status, 'unauthorized');

  // 2. Order PATCH oms-status without auth header
  const reqPatch = new Request('https://api.shophuyvan.vn/api/orders/ORD_PACK_004/oms-status', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ oms_status: 'PENDING', shipping_status: 'LOGISTICS_PACKAGED' })
  });
  const urlPatch = new URL(reqPatch.url);
  const resPatch = await handleOrderWorkerRoutes(reqPatch, env, ctx, cors, urlPatch, deps);
  assert.equal(resPatch.status, 401, 'PATCH /api/orders/:id/oms-status must return 401 unauthenticated');

  // 3. Order bulk-oms-status without auth header
  const reqBulk = new Request('https://api.shophuyvan.vn/api/orders/bulk-oms-status', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ order_ids: ['ORD_PACK_004'], oms_status: 'PENDING', shipping_status: 'LOGISTICS_PACKAGED' })
  });
  const urlBulk = new URL(reqBulk.url);
  const resBulk = await handleOrderWorkerRoutes(reqBulk, env, ctx, cors, urlBulk, deps);
  assert.equal(resBulk.status, 401, 'POST /api/orders/bulk-oms-status must return 401 unauthenticated');
});

test('R39-INTEGRATION-AUTH-2: Reviewer Role Forbidden on Warehouse Write (HTTP 403)', async () => {
  const { env, cors } = createTestEnv();
  const ctx = {};
  const deps = { normalizeOmsStatusPair, updateOmsStatus };

  // 1. Returns endpoint with reviewer token
  const reqRet = new Request('https://api.shophuyvan.vn/api/returns/receive-scan', {
    method: 'POST',
    headers: authHeader(TOKENS.reviewer),
    body: JSON.stringify({ code: 'REV_TRK_003', order_id: 'ORD_UNIQUE_003' })
  });
  const resRet = await handleReturns(reqRet, env, cors);
  assert.equal(resRet.status, 403, 'POST /api/returns/receive-scan must return 403 for reviewer role');
  const jsonRet = await resRet.json();
  assert.equal(jsonRet.status, 'forbidden');

  // 2. Order PATCH oms-status with reviewer token
  const reqPatch = new Request('https://api.shophuyvan.vn/api/orders/ORD_PACK_004/oms-status', {
    method: 'PATCH',
    headers: authHeader(TOKENS.reviewer),
    body: JSON.stringify({ oms_status: 'PENDING', shipping_status: 'LOGISTICS_PACKAGED' })
  });
  const urlPatch = new URL(reqPatch.url);
  const resPatch = await handleOrderWorkerRoutes(reqPatch, env, ctx, cors, urlPatch, deps);
  assert.equal(resPatch.status, 403, 'PATCH /api/orders/:id/oms-status must return 403 for reviewer role');
});

test('R39-INTEGRATION-AUTH-3: Tenant / Shop Boundary Enforcement (HTTP 403)', async () => {
  const { env, cors } = createTestEnv();

  // User usr-warehouse-b is restricted to 'Shop_B', attempting to scan return for 'Shop_A' order
  const reqRet = new Request('https://api.shophuyvan.vn/api/returns/receive-scan', {
    method: 'POST',
    headers: authHeader(TOKENS.warehouse_shop_b),
    body: JSON.stringify({
      code: 'REV_TRK_003',
      order_id: 'ORD_UNIQUE_003'
    })
  });
  const resRet = await handleReturns(reqRet, env, cors);
  assert.equal(resRet.status, 403, 'Must return 403 when warehouse user accesses foreign shop');
  const jsonRet = await resRet.json();
  assert.ok(jsonRet.error.includes('không có quyền xử lý đơn thuộc shop "Shop_A"'));
});

// ---------------------------------------------------------
// P0 REVERSE LABEL VS OUTBOUND LABEL DIRECTION GUARD
// ---------------------------------------------------------
test('R39-INTEGRATION-LABEL-1: Outbound Tracking Scanned on Return Parcel Blocked (HTTP 409 BLOCKED_RETURN_LABEL_IDENTITY)', async () => {
  const { env, cors } = createTestEnv();

  // Scanning only the outbound tracking number (TRK_OUTBOUND_888) on a RETURN parcel
  const req = new Request('https://api.shophuyvan.vn/api/returns/receive-scan', {
    method: 'POST',
    headers: authHeader(TOKENS.warehouse),
    body: JSON.stringify({
      code: 'TRK_OUTBOUND_888'
    })
  });

  const res = await handleReturns(req, env, cors);
  assert.equal(res.status, 409, 'Must return HTTP 409 for scanning outbound tracking on return parcel');

  const json = await res.json();
  assert.equal(json.status, 'blocked');
  assert.equal(json.blocked_code, 'BLOCKED_RETURN_LABEL_IDENTITY');
  assert.ok(json.error.includes('mã vận đơn giao đi ban đầu'));
});

test('R39-INTEGRATION-LABEL-2: Reverse Tracking / RMA Scanned on Return Parcel Permitted (HTTP 200)', async () => {
  const { env, cors, sqlite } = createTestEnv();

  // Scanning verified reverse tracking number (REV_TRK_003) from reverse ledger
  const req = new Request('https://api.shophuyvan.vn/api/returns/receive-scan', {
    method: 'POST',
    headers: authHeader(TOKENS.warehouse),
    body: JSON.stringify({
      code: 'REV_TRK_003'
    })
  });

  const res = await handleReturns(req, env, cors);
  assert.equal(res.status, 200, 'Must succeed when scanning valid reverse tracking number');

  const json = await res.json();
  assert.equal(json.status, 'ok');
  assert.equal(json.already_received, false);
  assert.equal(json.order.order_id, 'ORD_UNIQUE_003');

  // Verify server-derived operator from session (NOT client claim)
  const ord = sqlite.prepare("SELECT shipping_status, return_received_by FROM orders_v2 WHERE order_id = 'ORD_UNIQUE_003'").get();
  assert.equal(ord.shipping_status, 'LOGISTICS_RETURN_PACKAGE_RECEIVED');
  assert.equal(ord.return_received_by, 'kho_huyvan', 'Operator must be server-derived from verified user session');
});

// ---------------------------------------------------------
// WORKFLOW INTEGRITY & COLLISION TESTS
// ---------------------------------------------------------
test('R39-INTEGRATION-COLLISION: Cross-Shop Tracking Collision Guard (HTTP 409 Ambiguous Block)', async () => {
  const { env, cors, sqlite } = createTestEnv();

  const req = new Request('https://api.shophuyvan.vn/api/returns/receive-scan', {
    method: 'POST',
    headers: authHeader(TOKENS.warehouse),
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

  // Zero side-effects
  const scanRows = sqlite.prepare('SELECT * FROM return_receive_scans').all();
  assert.equal(scanRows.length, 0);
});

test('R39-INTEGRATION-EXPLICIT: Explicit Scoped Return Scan Success (Shop & Order ID Verified)', async () => {
  const { env, cors, sqlite } = createTestEnv();

  const req = new Request('https://api.shophuyvan.vn/api/returns/receive-scan', {
    method: 'POST',
    headers: authHeader(TOKENS.warehouse),
    body: JSON.stringify({
      code: 'ORD_SHOPEE_001',
      order_id: 'ORD_SHOPEE_001',
      shop: 'Shop_A',
      note: 'Nhận hàng hoàn kho A'
    })
  });

  const res = await handleReturns(req, env, cors);
  assert.equal(res.status, 200);

  const json = await res.json();
  assert.equal(json.status, 'ok');
  assert.equal(json.already_received, false);
  assert.equal(json.order.order_id, 'ORD_SHOPEE_001');
  assert.equal(json.order.shop, 'Shop_A');

  // Verify Shop B order with same tracking is completely UNTOUCHED
  const ordB = sqlite.prepare("SELECT * FROM orders_v2 WHERE order_id = 'ORD_LAZADA_002'").get();
  assert.equal(ordB.shipping_status, 'TO_RETURN', 'Shop B order must NOT be mutated');
  assert.equal(ordB.return_received_at, '');
});

test('R39-INTEGRATION-IDEMPOTENT: Idempotent Return Scan Readback', async () => {
  const { env, cors } = createTestEnv();

  // First scan
  const req1 = new Request('https://api.shophuyvan.vn/api/returns/receive-scan', {
    method: 'POST',
    headers: authHeader(TOKENS.warehouse),
    body: JSON.stringify({
      code: 'REV_TRK_003',
      order_id: 'ORD_UNIQUE_003',
      shop: 'Shop_A'
    })
  });
  const res1 = await handleReturns(req1, env, cors);
  assert.equal(res1.status, 200);
  const json1 = await res1.json();
  assert.equal(json1.already_received, false);

  // Second duplicate scan
  const req2 = new Request('https://api.shophuyvan.vn/api/returns/receive-scan', {
    method: 'POST',
    headers: authHeader(TOKENS.warehouse),
    body: JSON.stringify({
      code: 'REV_TRK_003',
      order_id: 'ORD_UNIQUE_003',
      shop: 'Shop_A'
    })
  });
  const res2 = await handleReturns(req2, env, cors);
  assert.equal(res2.status, 200);
  const json2 = await res2.json();
  assert.equal(json2.status, 'ok');
  assert.equal(json2.already_received, true, 'Second scan must return already_received: true');
});

test('R39-INTEGRATION-MISMATCH: Mismatched Identity & Outbound Return Protection', async () => {
  const { env, cors } = createTestEnv();

  // Mismatched shop
  const reqWrongShop = new Request('https://api.shophuyvan.vn/api/returns/receive-scan', {
    method: 'POST',
    headers: authHeader(TOKENS.warehouse),
    body: JSON.stringify({
      code: 'REV_TRK_003',
      order_id: 'ORD_UNIQUE_003',
      shop: 'WRONG_SHOP_NAME'
    })
  });
  const resWrongShop = await handleReturns(reqWrongShop, env, cors);
  assert.equal(resWrongShop.status, 409);
  const jsonShop = await resWrongShop.json();
  assert.equal(jsonShop.status, 'blocked');
  assert.ok(jsonShop.error.includes('không khớp'));

  // Outbound order not in return workflow
  const reqOutbound = new Request('https://api.shophuyvan.vn/api/returns/receive-scan', {
    method: 'POST',
    headers: authHeader(TOKENS.warehouse),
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

// ---------------------------------------------------------
// BULK & PATCH OMS STATUS CONTRACT TESTS
// ---------------------------------------------------------
test('R39-INTEGRATION-BULK: Bulk OMS Status Fail-Closed Contract & Partial Handling', async () => {
  const { env, cors, sqlite } = createTestEnv();
  const ctx = {};
  const deps = { normalizeOmsStatusPair };

  // Case A: All orders fail -> HTTP 400 status: 'error'
  const reqFail = new Request('https://api.shophuyvan.vn/api/orders/bulk-oms-status', {
    method: 'POST',
    headers: authHeader(TOKENS.warehouse),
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
  assert.equal(jsonFail.error_count, 2);

  // Case B: Partial failure (1 existing, 1 missing) -> HTTP 200 status: 'partial'
  const reqPartial = new Request('https://api.shophuyvan.vn/api/orders/bulk-oms-status', {
    method: 'POST',
    headers: authHeader(TOKENS.warehouse),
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

test('R39-INTEGRATION-AUTHORITATIVE: Authoritative D1 Order Readback on Mutation', async () => {
  const { env, cors } = createTestEnv();
  const ctx = {};
  const deps = { normalizeOmsStatusPair, updateOmsStatus };

  // 1. PATCH /api/orders/:id/oms-status returns authoritative order object
  const reqPatch = new Request('https://api.shophuyvan.vn/api/orders/ORD_PACK_004/oms-status', {
    method: 'PATCH',
    headers: authHeader(TOKENS.warehouse),
    body: JSON.stringify({
      oms_status: 'PENDING',
      shipping_status: 'LOGISTICS_PACKAGED'
    })
  });
  const urlPatch = new URL(reqPatch.url);
  const resPatch = await handleOrderWorkerRoutes(reqPatch, env, ctx, cors, urlPatch, deps);
  assert.equal(resPatch.status, 200);
  const jsonPatch = await resPatch.json();
  assert.equal(jsonPatch.status, 'ok');
  assert.ok(jsonPatch.order, 'Must return order object on PATCH');
  assert.equal(jsonPatch.order.order_id, 'ORD_PACK_004');
  assert.equal(jsonPatch.order.shipping_status, 'LOGISTICS_PACKAGED');
  assert.equal(jsonPatch.order.oms_status, 'PENDING');

  // 2. Single target POST /api/orders/bulk-oms-status also returns authoritative order object
  const reqBulk = new Request('https://api.shophuyvan.vn/api/orders/bulk-oms-status', {
    method: 'POST',
    headers: authHeader(TOKENS.warehouse),
    body: JSON.stringify({
      order_ids: ['ORD_PACK_004'],
      oms_status: 'PENDING',
      shipping_status: 'LOGISTICS_PACKAGED'
    })
  });
  const urlBulk = new URL(reqBulk.url);
  const resBulk = await handleOrderWorkerRoutes(reqBulk, env, ctx, cors, urlBulk, deps);
  assert.equal(resBulk.status, 200);
  const jsonBulk = await resBulk.json();
  assert.equal(jsonBulk.status, 'ok');
  assert.ok(jsonBulk.order, 'Must return order object on single bulk mutation');
  assert.equal(jsonBulk.order.order_id, 'ORD_PACK_004');
  assert.equal(jsonBulk.order.shipping_status, 'LOGISTICS_PACKAGED');
});
