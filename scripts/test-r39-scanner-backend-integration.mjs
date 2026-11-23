import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { handleReturns } from '../apps/worker-api/src/routes/returns/index.js';
import { handleOrderWorkerRoutes } from '../apps/worker-api/src/worker-router/order-routes.js';
import { normalizeOmsStatusPair } from '../apps/worker-api/src/routes/orders/status-workflow.js';
import { updateOmsStatus } from '../apps/worker-api/src/routes/orders/read-update-webhook-support.js';
import { authorizeShopAccess, normalizeAllowedShopScope } from '../apps/worker-api/src/routes/admin/index.js';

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
  warehouse_shop_a_empty_list: 'test_token_warehouse_shop_a_empty_list_555',
  warehouse_multi_ac: 'test_token_warehouse_multi_ac_444',
  warehouse_explicit_empty: 'test_token_warehouse_explicit_empty_333',
  reviewer: 'test_token_reviewer_666',
  cskh: 'test_token_cskh_222',
  expired: 'test_token_expired_111'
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

    CREATE TABLE IF NOT EXISTS shops (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      shop_id TEXT DEFAULT '',
      api_shop_id TEXT DEFAULT '',
      shop_name TEXT NOT NULL,
      user_name TEXT DEFAULT '',
      platform TEXT DEFAULT '',
      warehouse_source TEXT DEFAULT 'main',
      access_token TEXT DEFAULT '',
      is_active INTEGER DEFAULT 1,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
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
      sku TEXT DEFAULT '',
      variation_name TEXT DEFAULT '',
      quantity INTEGER DEFAULT 1,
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
    INSERT INTO users (id, username, password_hash, role, shop, assigned_shops, license_expire_at)
    VALUES (?, ?, ?, ?, ?, ?, datetime('now', '+30 days'))
  `);
  insertUser.run('usr-admin', 'admin_boss', 'hash', 'admin', '', '');
  insertUser.run('usr-warehouse', 'kho_huyvan', 'hash', 'warehouse', '', '');
  insertUser.run('usr-warehouse-b', 'kho_shop_b', 'hash', 'warehouse', 'Shop_B', '');
  insertUser.run('usr-warehouse-a-empty-list', 'kho_shop_a_empty_arr', 'hash', 'warehouse', 'Shop_A', '[]');
  insertUser.run('usr-warehouse-multi-ac', 'kho_multi_ac', 'hash', 'warehouse', 'Shop_A', '["Shop_A","Shop_C"]');
  insertUser.run('usr-warehouse-explicit-empty', 'kho_zero_shops', 'hash', 'warehouse', '', '[]');
  insertUser.run('usr-reviewer', 'shopee_auditor', 'hash', 'reviewer', '', '');
  insertUser.run('usr-cskh', 'cskh_staff', 'hash', 'cskh', '', '');

  // Seed Sessions
  const insertSession = sqlite.prepare(`
    INSERT INTO app_sessions (token_hash, user_id, expires_at)
    VALUES (?, ?, datetime('now', '+7 days'))
  `);
  insertSession.run(hashToken(TOKENS.admin), 'usr-admin');
  insertSession.run(hashToken(TOKENS.warehouse), 'usr-warehouse');
  insertSession.run(hashToken(TOKENS.warehouse_shop_b), 'usr-warehouse-b');
  insertSession.run(hashToken(TOKENS.warehouse_shop_a_empty_list), 'usr-warehouse-a-empty-list');
  insertSession.run(hashToken(TOKENS.warehouse_multi_ac), 'usr-warehouse-multi-ac');
  insertSession.run(hashToken(TOKENS.warehouse_explicit_empty), 'usr-warehouse-explicit-empty');
  insertSession.run(hashToken(TOKENS.reviewer), 'usr-reviewer');
  insertSession.run(hashToken(TOKENS.cskh), 'usr-cskh');

  // Seed Expired Session
  sqlite.prepare(`
    INSERT INTO app_sessions (token_hash, user_id, expires_at)
    VALUES (?, ?, datetime('now', '-1 day'))
  `).run(hashToken(TOKENS.expired), 'usr-warehouse');

  // Seed Orders
  const insertOrder = sqlite.prepare(`
    INSERT INTO orders_v2 (
      order_id, platform, shop, oms_status, shipping_status, order_type, tracking_number, shipping_carrier, order_date
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
  `);

  // Cross-shop tracking collision orders (no reverse ledger seeded by default for ORD_SHOPEE_001 / ORD_LAZADA_002)
  insertOrder.run('ORD_SHOPEE_001', 'shopee', 'Shop_A', 'RETURN', 'TO_RETURN', 'return', 'TRK_COLLISION_999', 'SPX');
  insertOrder.run('ORD_LAZADA_002', 'lazada', 'Shop_B', 'RETURN', 'TO_RETURN', 'return', 'TRK_COLLISION_999', 'LEX');

  // Return order with distinct reverse ledger entry
  insertOrder.run('ORD_UNIQUE_003', 'shopee', 'Shop_A', 'RETURN', 'TO_RETURN', 'return', 'TRK_OUTBOUND_888', 'SPX');

  // Outbound / packing orders for Shop_A and Shop_B
  insertOrder.run('ORD_PACK_004', 'shopee', 'Shop_A', 'CONFIRMED', 'LOGISTICS_REQUEST_CREATED', 'normal', 'TRK_PACK_777', 'SPX');
  insertOrder.run('ORD_PACK_SHOP_B', 'lazada', 'Shop_B', 'CONFIRMED', 'LOGISTICS_REQUEST_CREATED', 'normal', 'TRK_PACK_B_666', 'LEX');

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
      LOG_DB: d1,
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
test('R39-INTEGRATION-AUTH-1: Fail-Closed Unauthenticated & Expired Session Warehouse Access (HTTP 401)', async () => {
  const { env, cors, sqlite } = createTestEnv();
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

  // 2. Returns endpoint with EXPIRED session token
  const reqExp = new Request('https://api.shophuyvan.vn/api/returns/receive-scan', {
    method: 'POST',
    headers: authHeader(TOKENS.expired),
    body: JSON.stringify({ code: 'REV_TRK_003', order_id: 'ORD_UNIQUE_003' })
  });
  const resExp = await handleReturns(reqExp, env, cors);
  assert.equal(resExp.status, 401, 'Expired session token must return 401');

  // 3. Order PATCH oms-status without auth header
  const reqPatch = new Request('https://api.shophuyvan.vn/api/orders/ORD_PACK_004/oms-status', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ oms_status: 'PENDING', shipping_status: 'LOGISTICS_PACKAGED' })
  });
  const resPatch = await handleOrderWorkerRoutes(reqPatch, env, ctx, cors, new URL(reqPatch.url), deps);
  assert.equal(resPatch.status, 401, 'PATCH /api/orders/:id/oms-status must return 401 unauthenticated');

  // 4. Order bulk-oms-status without auth header
  const reqBulk = new Request('https://api.shophuyvan.vn/api/orders/bulk-oms-status', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ order_ids: ['ORD_PACK_004'], oms_status: 'PENDING', shipping_status: 'LOGISTICS_PACKAGED' })
  });
  const resBulk = await handleOrderWorkerRoutes(reqBulk, env, ctx, cors, new URL(reqBulk.url), deps);
  assert.equal(resBulk.status, 401, 'POST /api/orders/bulk-oms-status must return 401 unauthenticated');

  // Verify 0 audit and 0 scan rows written
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS c FROM return_receive_scans').get().c, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS c FROM order_workflow_mutation_audit').get().c, 0);
});

test('R39-INTEGRATION-AUTH-2: Reviewer & CSKH Roles Forbidden on Warehouse Write (HTTP 403)', async () => {
  const { env, cors, sqlite } = createTestEnv();
  const ctx = {};
  const deps = { normalizeOmsStatusPair, updateOmsStatus };

  for (const roleToken of [TOKENS.reviewer, TOKENS.cskh]) {
    const reqRet = new Request('https://api.shophuyvan.vn/api/returns/receive-scan', {
      method: 'POST',
      headers: authHeader(roleToken),
      body: JSON.stringify({ code: 'REV_TRK_003', order_id: 'ORD_UNIQUE_003' })
    });
    const resRet = await handleReturns(reqRet, env, cors);
    assert.equal(resRet.status, 403, 'POST /api/returns/receive-scan must return 403 for non-warehouse role');

    const reqPatch = new Request('https://api.shophuyvan.vn/api/orders/ORD_PACK_004/oms-status', {
      method: 'PATCH',
      headers: authHeader(roleToken),
      body: JSON.stringify({ oms_status: 'PENDING', shipping_status: 'LOGISTICS_PACKAGED' })
    });
    const resPatch = await handleOrderWorkerRoutes(reqPatch, env, ctx, cors, new URL(reqPatch.url), deps);
    assert.equal(resPatch.status, 403, 'PATCH /api/orders/:id/oms-status must return 403 for non-warehouse role');

    const reqBulk = new Request('https://api.shophuyvan.vn/api/orders/bulk-oms-status', {
      method: 'POST',
      headers: authHeader(roleToken),
      body: JSON.stringify({ order_ids: ['ORD_PACK_004'], oms_status: 'PENDING', shipping_status: 'LOGISTICS_PACKAGED' })
    });
    const resBulk = await handleOrderWorkerRoutes(reqBulk, env, ctx, cors, new URL(reqBulk.url), deps);
    assert.equal(resBulk.status, 403, 'POST /api/orders/bulk-oms-status must return 403 for non-warehouse role');
  }

  assert.equal(sqlite.prepare('SELECT COUNT(*) AS c FROM return_receive_scans').get().c, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS c FROM order_workflow_mutation_audit').get().c, 0);
});

test('R39-INTEGRATION-AUTH-3: Tenant / Shop Scope Enforcement with Explicit shop + Empty assigned_shops=[] Across All 3 Write Routes (HTTP 403)', async () => {
  const { env, cors, sqlite } = createTestEnv();
  const ctx = {};
  const deps = { normalizeOmsStatusPair, updateOmsStatus };

  // 1. Direct unit check of exported authorizeShopAccess edge case reported by GPT-6 Watchdog
  assert.equal(
    authorizeShopAccess({ role: 'warehouse', shop: 'Shop_A', assigned_shops: [] }, 'Shop_B'),
    false,
    'Explicit shop=Shop_A with empty assigned_shops=[] MUST reject foreign Shop_B'
  );
  assert.equal(
    authorizeShopAccess({ role: 'warehouse', shop: 'Shop_A', assigned_shops: [] }, 'Shop_A'),
    true,
    'Explicit shop=Shop_A with empty assigned_shops=[] MUST allow Shop_A'
  );
  assert.equal(
    authorizeShopAccess({ role: 'warehouse', shop: '', assigned_shops: '[]' }, 'Shop_A'),
    false,
    'Explicit empty JSON array assigned_shops="[]" with no shop MUST fail closed'
  );
  assert.equal(
    normalizeAllowedShopScope({ role: 'warehouse', shop: 'Shop_A', assigned_shops: '["Shop_A","Shop_C"]' }).allowedShops.length,
    2
  );

  // Seed reverse ledger for Shop_B order ORD_LAZADA_002 to test foreign shop rejection on return route
  sqlite.prepare(`
    INSERT INTO marketplace_return_reverse_ledger (order_id, platform, shop, reverse_id, tracking_number, reverse_status)
    VALUES ('ORD_LAZADA_002', 'lazada', 'Shop_B', 'RMA_LAZ_002', 'REV_TRK_B_002', 'IN_TRANSIT')
  `).run();

  // 2. Route 1: POST /api/returns/receive-scan with usr-warehouse-a-empty-list (shop='Shop_A', assigned_shops='[]') targeting Shop_B
  const reqRetB = new Request('https://api.shophuyvan.vn/api/returns/receive-scan', {
    method: 'POST',
    headers: authHeader(TOKENS.warehouse_shop_a_empty_list),
    body: JSON.stringify({
      code: 'REV_TRK_B_002',
      order_id: 'ORD_LAZADA_002'
    })
  });
  const resRetB = await handleReturns(reqRetB, env, cors);
  assert.equal(resRetB.status, 403, 'Return receive-scan must return 403 when shop=Shop_A, assigned_shops=[] targets Shop_B');

  // 3. Route 2: PATCH /api/orders/ORD_PACK_SHOP_B/oms-status with usr-warehouse-a-empty-list targeting Shop_B
  const reqPatchB = new Request('https://api.shophuyvan.vn/api/orders/ORD_PACK_SHOP_B/oms-status', {
    method: 'PATCH',
    headers: authHeader(TOKENS.warehouse_shop_a_empty_list),
    body: JSON.stringify({ oms_status: 'PENDING', shipping_status: 'LOGISTICS_PACKAGED' })
  });
  const resPatchB = await handleOrderWorkerRoutes(reqPatchB, env, ctx, cors, new URL(reqPatchB.url), deps);
  assert.equal(resPatchB.status, 403, 'Single PATCH oms-status must return 403 when shop=Shop_A, assigned_shops=[] targets Shop_B');

  // 4. Route 3: POST /api/orders/bulk-oms-status with usr-warehouse-a-empty-list targeting Shop_B
  const reqBulkB = new Request('https://api.shophuyvan.vn/api/orders/bulk-oms-status', {
    method: 'POST',
    headers: authHeader(TOKENS.warehouse_shop_a_empty_list),
    body: JSON.stringify({
      order_ids: ['ORD_PACK_SHOP_B'],
      oms_status: 'PENDING',
      shipping_status: 'LOGISTICS_PACKAGED'
    })
  });
  const resBulkB = await handleOrderWorkerRoutes(reqBulkB, env, ctx, cors, new URL(reqBulkB.url), deps);
  assert.equal(resBulkB.status, 403, 'Bulk oms-status must return 403 when shop=Shop_A, assigned_shops=[] targets Shop_B');

  // Verify 0 mutations on Shop_B orders, 0 scan logs, 0 audit rows
  const ordPackB = sqlite.prepare("SELECT shipping_status FROM orders_v2 WHERE order_id = 'ORD_PACK_SHOP_B'").get();
  assert.equal(ordPackB.shipping_status, 'LOGISTICS_REQUEST_CREATED');
  const ordRetB = sqlite.prepare("SELECT shipping_status, return_received_at FROM orders_v2 WHERE order_id = 'ORD_LAZADA_002'").get();
  assert.equal(ordRetB.shipping_status, 'TO_RETURN');
  assert.equal(ordRetB.return_received_at, '');
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS c FROM return_receive_scans').get().c, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS c FROM order_workflow_mutation_audit').get().c, 0);

  // 5. Positive control: same user usr-warehouse-a-empty-list targeting own Shop_A succeeds
  const reqRetA = new Request('https://api.shophuyvan.vn/api/returns/receive-scan', {
    method: 'POST',
    headers: authHeader(TOKENS.warehouse_shop_a_empty_list),
    body: JSON.stringify({
      code: 'REV_TRK_003',
      order_id: 'ORD_UNIQUE_003'
    })
  });
  const resRetA = await handleReturns(reqRetA, env, cors);
  assert.equal(resRetA.status, 200, 'Must allow Shop_A user with assigned_shops=[] to process Shop_A order');
});

// ---------------------------------------------------------
// P0 REVERSE LABEL VS OUTBOUND LABEL & ORDER_ID DIRECTION GUARD
// ---------------------------------------------------------
test('R39-INTEGRATION-LABEL-1: Outbound Tracking & Forged Bypass Flags on Return Parcel Blocked (HTTP 409 BLOCKED_RETURN_LABEL_IDENTITY)', async () => {
  const { env, cors, sqlite } = createTestEnv();

  // Scanning outbound tracking number (TRK_OUTBOUND_888) even with forged bypass flags
  const req = new Request('https://api.shophuyvan.vn/api/returns/receive-scan', {
    method: 'POST',
    headers: authHeader(TOKENS.warehouse),
    body: JSON.stringify({
      code: 'TRK_OUTBOUND_888',
      order_id: 'ORD_UNIQUE_003',
      shop: 'Shop_A',
      allow_outbound_rts: true,
      outbound_is_reverse: true,
      operator: 'FORGED_CLIENT_OP'
    })
  });

  const res = await handleReturns(req, env, cors);
  assert.equal(res.status, 409, 'Must return HTTP 409 for scanning outbound tracking on return parcel');

  const json = await res.json();
  assert.equal(json.status, 'blocked');
  assert.equal(json.blocked_code, 'BLOCKED_RETURN_LABEL_IDENTITY');
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS c FROM return_receive_scans').get().c, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS c FROM order_workflow_mutation_audit').get().c, 0);
});

test('R39-INTEGRATION-LABEL-2: Plain ORDER_ID Scanned on Return Parcel Blocked from Mutation (HTTP 409) While Read-Only Lookup Permitted', async () => {
  const { env, cors, sqlite } = createTestEnv();

  // Case A: RETURN order without reverse ledger entry scanned by plain order_id (ORD_SHOPEE_001) -> HTTP 409
  const reqNoLedger = new Request('https://api.shophuyvan.vn/api/returns/receive-scan', {
    method: 'POST',
    headers: authHeader(TOKENS.warehouse),
    body: JSON.stringify({
      code: 'ORD_SHOPEE_001',
      order_id: 'ORD_SHOPEE_001',
      shop: 'Shop_A'
    })
  });
  const resNoLedger = await handleReturns(reqNoLedger, env, cors);
  assert.equal(resNoLedger.status, 409, 'Plain order_id scan without verified reverse code must return HTTP 409');
  const jsonNoLedger = await resNoLedger.json();
  assert.equal(jsonNoLedger.status, 'blocked');
  assert.equal(jsonNoLedger.blocked_code, 'BLOCKED_RETURN_LABEL_IDENTITY');
  assert.ok(jsonNoLedger.error.includes('Read-Only'));

  // Case B: RETURN order WITH reverse ledger entry (ORD_UNIQUE_003) but operator scans plain order_id instead of reverse tracking/RMA -> HTTP 409
  const reqWithLedgerOrderId = new Request('https://api.shophuyvan.vn/api/returns/receive-scan', {
    method: 'POST',
    headers: authHeader(TOKENS.warehouse),
    body: JSON.stringify({
      code: 'ORD_UNIQUE_003',
      order_id: 'ORD_UNIQUE_003',
      shop: 'Shop_A'
    })
  });
  const resWithLedgerOrderId = await handleReturns(reqWithLedgerOrderId, env, cors);
  assert.equal(resWithLedgerOrderId.status, 409, 'Plain order_id scan must not bypass reverse label check even when ledger row exists');
  const jsonWithLedger = await resWithLedgerOrderId.json();
  assert.equal(jsonWithLedger.blocked_code, 'BLOCKED_RETURN_LABEL_IDENTITY');

  // Verify zero mutations
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS c FROM return_receive_scans').get().c, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS c FROM order_workflow_mutation_audit').get().c, 0);

  // Case C: Read-Only GET /api/returns/evidence?code=ORD_SHOPEE_001 remains permitted
  const reqReadOnly = new Request('https://api.shophuyvan.vn/api/returns/evidence?code=ORD_SHOPEE_001', {
    method: 'GET',
    headers: authHeader(TOKENS.warehouse)
  });
  const resReadOnly = await handleReturns(reqReadOnly, env, cors);
  assert.equal(resReadOnly.status, 200, 'Read-only order evidence lookup by order_id must remain permitted');
  const jsonReadOnly = await resReadOnly.json();
  assert.equal(jsonReadOnly.status, 'ok');
  assert.equal(jsonReadOnly.order.order_id, 'ORD_SHOPEE_001');
});

test('R39-INTEGRATION-LABEL-3: Contradictory Reverse Ledger (Wrong Shop, Platform, Order or Cancelled Status) Blocked (HTTP 409)', async () => {
  const { env, cors, sqlite } = createTestEnv();

  // Seed contradictory reverse ledger entries for ORD_SHOPEE_001 (which is shopee / Shop_A)
  const insertRev = sqlite.prepare(`
    INSERT INTO marketplace_return_reverse_ledger (order_id, platform, shop, reverse_id, tracking_number, reverse_status)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  insertRev.run('ORD_SHOPEE_001', 'shopee', 'Shop_WRONG', 'RMA_BAD_SHOP_01', 'REV_BAD_SHOP_01', 'IN_TRANSIT');
  insertRev.run('ORD_SHOPEE_001', 'lazada', 'Shop_A', 'RMA_BAD_PLAT_02', 'REV_BAD_PLAT_02', 'IN_TRANSIT');
  insertRev.run('ORD_SHOPEE_001', 'shopee', 'Shop_A', 'RMA_CANCELLED_03', 'REV_CANCELLED_03', 'CANCELLED');

  for (const badCode of ['REV_BAD_SHOP_01', 'REV_BAD_PLAT_02', 'REV_CANCELLED_03']) {
    const req = new Request('https://api.shophuyvan.vn/api/returns/receive-scan', {
      method: 'POST',
      headers: authHeader(TOKENS.warehouse),
      body: JSON.stringify({
        code: badCode,
        order_id: 'ORD_SHOPEE_001',
        shop: 'Shop_A'
      })
    });
    const res = await handleReturns(req, env, cors);
    assert.equal(res.status, 409, `Contradictory reverse ledger code ${badCode} must be blocked with 409`);
    const json = await res.json();
    assert.equal(json.blocked_code, 'BLOCKED_RETURN_LABEL_IDENTITY');
  }

  assert.equal(sqlite.prepare('SELECT COUNT(*) AS c FROM return_receive_scans').get().c, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS c FROM order_workflow_mutation_audit').get().c, 0);
});

test('R39-INTEGRATION-LABEL-4: Verified Reverse Tracking / RMA Permitted with Server-Derived Operator & Audit Proof (HTTP 200)', async () => {
  const { env, cors, sqlite } = createTestEnv();

  // Scanning verified reverse tracking number (REV_TRK_003) from reverse ledger, passing forged client operator
  const req = new Request('https://api.shophuyvan.vn/api/returns/receive-scan', {
    method: 'POST',
    headers: authHeader(TOKENS.warehouse),
    body: JSON.stringify({
      code: 'REV_TRK_003',
      operator: 'FORGED_CLIENT_NAME'
    })
  });

  const res = await handleReturns(req, env, cors);
  assert.equal(res.status, 200, 'Must succeed when scanning valid reverse tracking number');

  const json = await res.json();
  assert.equal(json.status, 'ok');
  assert.equal(json.already_received, false);
  assert.equal(json.order.order_id, 'ORD_UNIQUE_003');
  assert.equal(json.order.shipping_status, 'LOGISTICS_RETURN_PACKAGE_RECEIVED');
  assert.ok(json.order.return_received_at.length > 0, 'Must return populated return_received_at in poststate');

  // Verify server-derived operator from session (NOT client claim) and audit log written
  const ord = sqlite.prepare("SELECT shipping_status, return_received_by, return_received_at FROM orders_v2 WHERE order_id = 'ORD_UNIQUE_003'").get();
  assert.equal(ord.shipping_status, 'LOGISTICS_RETURN_PACKAGE_RECEIVED');
  assert.equal(ord.return_received_by, 'kho_huyvan', 'Operator must be server-derived from verified user session');
  assert.ok(ord.return_received_at.length > 0);

  const audits = sqlite.prepare("SELECT * FROM order_workflow_mutation_audit WHERE order_id = 'ORD_UNIQUE_003'").all();
  assert.equal(audits.length, 1, 'Must write 1 workflow mutation audit record to LOG_DB');
  assert.equal(audits[0].next_shipping_status, 'LOGISTICS_RETURN_PACKAGE_RECEIVED');
});

// ---------------------------------------------------------
// WORKFLOW INTEGRITY & COLLISION TESTS
// ---------------------------------------------------------
test('R39-INTEGRATION-COLLISION: Cross-Shop Tracking & Reverse Code Collision Guard (HTTP 409 Ambiguous Block)', async () => {
  const { env, cors, sqlite } = createTestEnv();

  // Seed duplicate reverse tracking across Shop_A and Shop_B
  sqlite.prepare(`
    INSERT INTO marketplace_return_reverse_ledger (order_id, platform, shop, reverse_id, tracking_number, reverse_status)
    VALUES ('ORD_SHOPEE_001', 'shopee', 'Shop_A', 'RMA_A_001', 'REV_COLLISION_999', 'IN_TRANSIT'),
           ('ORD_LAZADA_002', 'lazada', 'Shop_B', 'RMA_B_002', 'REV_COLLISION_999', 'IN_TRANSIT')
  `).run();

  const req = new Request('https://api.shophuyvan.vn/api/returns/receive-scan', {
    method: 'POST',
    headers: authHeader(TOKENS.warehouse),
    body: JSON.stringify({
      code: 'REV_COLLISION_999'
    })
  });

  const res = await handleReturns(req, env, cors);
  assert.equal(res.status, 409, 'Must return HTTP 409 for duplicate reverse tracking across shops');

  const json = await res.json();
  assert.equal(json.status, 'blocked');
  assert.equal(json.ambiguous, true);
  assert.ok(json.distinct_shops.includes('Shop_A') && json.distinct_shops.includes('Shop_B'));

  assert.equal(sqlite.prepare('SELECT COUNT(*) AS c FROM return_receive_scans').get().c, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS c FROM order_workflow_mutation_audit').get().c, 0);
});

test('R39-INTEGRATION-EXPLICIT: Explicit Scoped Return Scan with Verified Reverse RMA Success (Shop & Order ID Verified)', async () => {
  const { env, cors, sqlite } = createTestEnv();

  // Seed verified reverse ledger for ORD_SHOPEE_001
  sqlite.prepare(`
    INSERT INTO marketplace_return_reverse_ledger (order_id, platform, shop, reverse_id, tracking_number, reverse_status)
    VALUES ('ORD_SHOPEE_001', 'shopee', 'Shop_A', 'RMA_SHOPEE_001', 'REV_SHOPEE_001', 'IN_TRANSIT')
  `).run();

  const req = new Request('https://api.shophuyvan.vn/api/returns/receive-scan', {
    method: 'POST',
    headers: authHeader(TOKENS.warehouse),
    body: JSON.stringify({
      code: 'RMA_SHOPEE_001',
      order_id: 'ORD_SHOPEE_001',
      shop: 'Shop_A',
      note: 'Nhận hàng hoàn kho A qua RMA'
    })
  });

  const res = await handleReturns(req, env, cors);
  assert.equal(res.status, 200);

  const json = await res.json();
  assert.equal(json.status, 'ok');
  assert.equal(json.already_received, false);
  assert.equal(json.order.order_id, 'ORD_SHOPEE_001');
  assert.equal(json.order.shop, 'Shop_A');
  assert.equal(json.order.shipping_status, 'LOGISTICS_RETURN_PACKAGE_RECEIVED');
  assert.ok(json.order.return_received_at.length > 0);

  // Verify Shop B order with same outbound tracking is completely UNTOUCHED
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
  assert.equal(json2.order.shipping_status, 'LOGISTICS_RETURN_PACKAGE_RECEIVED');
  assert.ok(json2.order.return_received_at.length > 0);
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
  const deps = { normalizeOmsStatusPair, updateOmsStatus };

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
  const resFail = await handleOrderWorkerRoutes(reqFail, env, ctx, cors, new URL(reqFail.url), deps);
  assert.equal(resFail.status, 400, 'Must return HTTP 400 when all requested orders fail');
  const jsonFail = await resFail.json();
  assert.equal(jsonFail.status, 'error');
  assert.equal(jsonFail.updated, 0);
  assert.equal(jsonFail.error_count, 2);

  // Case B: Partial failure (1 existing, 1 missing) -> HTTP 200 status: 'partial' with authoritative orders readback
  const reqPartial = new Request('https://api.shophuyvan.vn/api/orders/bulk-oms-status', {
    method: 'POST',
    headers: authHeader(TOKENS.warehouse),
    body: JSON.stringify({
      order_ids: ['ORD_PACK_004', 'NON_EXISTENT_3'],
      oms_status: 'PENDING',
      shipping_status: 'LOGISTICS_PACKAGED'
    })
  });
  const resPartial = await handleOrderWorkerRoutes(reqPartial, env, ctx, cors, new URL(reqPartial.url), deps);
  assert.equal(resPartial.status, 200);
  const jsonPartial = await resPartial.json();
  assert.equal(jsonPartial.status, 'partial', 'Must indicate partial status');
  assert.equal(jsonPartial.updated, 1);
  assert.deepEqual(jsonPartial.updated_ids, ['ORD_PACK_004']);
  assert.equal(jsonPartial.error_count, 1);
  assert.equal(jsonPartial.errors[0].order_id, 'NON_EXISTENT_3');
  assert.ok(Array.isArray(jsonPartial.orders) && jsonPartial.orders.length === 1);
  assert.equal(jsonPartial.orders[0].order_id, 'ORD_PACK_004');
  assert.equal(jsonPartial.orders[0].shipping_status, 'LOGISTICS_PACKAGED');

  // Verify SQLite order mutation and audit record
  const ordPack = sqlite.prepare("SELECT shipping_status FROM orders_v2 WHERE order_id = 'ORD_PACK_004'").get();
  assert.equal(ordPack.shipping_status, 'LOGISTICS_PACKAGED');
  const audits = sqlite.prepare("SELECT * FROM order_workflow_mutation_audit WHERE order_id = 'ORD_PACK_004'").all();
  assert.equal(audits.length, 1);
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
  const resPatch = await handleOrderWorkerRoutes(reqPatch, env, ctx, cors, new URL(reqPatch.url), deps);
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
  const resBulk = await handleOrderWorkerRoutes(reqBulk, env, ctx, cors, new URL(reqBulk.url), deps);
  assert.equal(resBulk.status, 200);
  const jsonBulk = await resBulk.json();
  assert.equal(jsonBulk.status, 'ok');
  assert.ok(jsonBulk.order, 'Must return order object on single bulk mutation');
  assert.equal(jsonBulk.order.order_id, 'ORD_PACK_004');
  assert.equal(jsonBulk.order.shipping_status, 'LOGISTICS_PACKAGED');
});
