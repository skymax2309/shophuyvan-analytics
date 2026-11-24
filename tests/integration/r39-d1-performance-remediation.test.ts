import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { app } from '../../services/app/src/index.ts';
import {
  OrderService,
  type WarehouseStatus,
} from '../../services/app/src/modules/orders/order.service.ts';
import {
  invalidateOrderReadCache,
} from '../../services/app/src/modules/orders/order-read-cache.util.ts';
import { AnalyticsService } from '../../services/app/src/modules/analytics/analytics.service.ts';
import {
  revokeUserSessions,
  StaffAuthService,
  verifyActiveSession,
} from '../../services/app/src/modules/auth/staff-auth.service.ts';
import { WebhookIngestionService } from '../../services/app/src/modules/channels/webhook-ingestion.service.ts';
import {
  getVietnamCurrentMonthKey,
  resolveVietnamMonthRange,
} from '../../services/app/src/modules/orders/order-period.util.ts';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';

const MIGRATIONS_DIR = path.resolve(import.meta.dirname, '../../services/app/migrations');
const ALL_MIGRATIONS = [
  '0001_initial_schema.sql',
  '0002_saas_modules_schema.sql',
  '0003_schema_fixes.sql',
  '0004_oauth_sessions.sql',
  '0005_marketplace_apps.sql',
  '0006_packing_proof_index.sql',
  '0007_d1_quota_indexes.sql',
  '0008_order_event_sequencing.sql',
  '0009_sales_inventory_tiktok_bridge.sql',
  '0010_owner_access_and_archive.sql',
  '0011_order_tracking_payment.sql',
  '0012_order_logistics_timelines.sql',
  '0013_d1_perf_indexes.sql',
] as const;

const JWT_SECRET = 'r39-perf-int-jwt-secret-min-32-chars!!';
const MASTER_KEY = 'r39-perf-int-master-key-min-32-chars!';

function buildDb(
  migrations: ReadonlyArray<string> = ALL_MIGRATIONS,
  options?: { relaxUniqueOrderSn?: boolean }
): DatabaseSync {
  const sqlite = new DatabaseSync(':memory:');
  for (const m of migrations) {
    let sql = readFileSync(path.join(MIGRATIONS_DIR, m), 'utf8');
    if (m === '0001_initial_schema.sql' && options?.relaxUniqueOrderSn) {
      sql = sql.replace('order_sn TEXT NOT NULL UNIQUE,', 'order_sn TEXT NOT NULL,');
    }
    sqlite.exec(sql);
  }
  return sqlite;
}

function createSpyD1(sqlite: DatabaseSync) {
  const base = createD1(sqlite);
  const queries: string[] = [];
  const wrapStmt = (stmt: any, sql: string): any => ({
    bind(...args: unknown[]) {
      return wrapStmt(stmt.bind(...args), sql);
    },
    async first() {
      queries.push(sql);
      return stmt.first();
    },
    async all() {
      queries.push(sql);
      return stmt.all();
    },
    async run() {
      queries.push(sql);
      return stmt.run();
    },
  });
  const db: D1Database = {
    prepare(sql: string) {
      return wrapStmt(base.prepare(sql), sql);
    },
    async batch(stmts: any[]) {
      queries.push(`BATCH(${stmts.length})`);
      return base.batch(stmts);
    },
    async exec(sql: string) {
      queries.push(sql);
      return base.exec(sql);
    },
    async dump() {
      return base.dump();
    },
  } as unknown as D1Database;

  return {
    db,
    queries,
    reset() {
      queries.length = 0;
    },
    countMatching(substr: string) {
      return queries.filter((q) => q.includes(substr)).length;
    },
  };
}

function seedShopAndUsers(sqlite: DatabaseSync) {
  const now = Date.now();
  sqlite
    .prepare(
      `INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'ACTIVE', ?, ?)`
    )
    .run('shopA', 'shopee', 'shopA', 'Shop A', now, now);
  sqlite
    .prepare(
      `INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'ACTIVE', ?, ?)`
    )
    .run('shopB', 'lazada', 'shopB', 'Shop B', now, now);

  sqlite
    .prepare(
      `INSERT OR IGNORE INTO tenants (id, name, plan_tier, status, created_at) VALUES ('tenant_default', 'Default', 'FREE', 'ACTIVE', ?)`
    )
    .run(now);
  sqlite
    .prepare(`INSERT OR REPLACE INTO system_auth_settings (key, value, updated_at) VALUES ('strict_user_existence', 'true', ?)`)
    .run(now);
  for (const u of [
    { id: 'admin_1', email: 'admin@omihub.vn', role: 'ADMIN', shops: '["*"]' },
    { id: 'staff_a', email: 'a@omihub.vn', role: 'OPERATOR', shops: '["shopA"]' },
    { id: 'staff_ab', email: 'ab@omihub.vn', role: 'OPERATOR', shops: '["shopA","shopB"]' },
  ]) {
    sqlite
      .prepare(
        `INSERT INTO users (id, tenant_id, email, password_hash, full_name, role, allowed_shop_ids_json, status, created_at, updated_at)
         VALUES (?, 'tenant_default', ?, 'hash', ?, ?, ?, 'ACTIVE', ?, ?)`
      )
      .run(u.id, u.email, u.id, u.role, u.shops, now, now);
    sqlite
      .prepare(
        `INSERT INTO staff_session_controls (user_id, token_version, min_iat_sec, is_owner, revoked_permanently, updated_at)
         VALUES (?, 1, 0, ?, 0, ?)`
      )
      .run(u.id, u.role === 'ADMIN' ? 1 : 0, now);
  }
}

describe('R39 D1 Performance Remediation — Integration Suite', () => {
  it('TC-R39-PERF-I01: keyset cursor pagination with exact timestamp ties returns complete union with 0 duplicates/skips and 0 extra COUNT(*)', async () => {
    const sqlite = buildDb();
    seedShopAndUsers(sqlite);
    const spy = createSpyD1(sqlite);

    const monthKey = getVietnamCurrentMonthKey(1795500000000);
    const monthRange = resolveVietnamMonthRange(monthKey);
    // Insert 23 orders with exact timestamp ties across multiple timestamps inside current month
    for (let i = 0; i < 23; i++) {
      const tieGroup = Math.floor(i / 5);
      const ts = monthRange.endMs - 10_000 - tieGroup * 1000;
      sqlite
        .prepare(
          `INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at)
           VALUES (?, 'shopA', ?, 'shopee', 'READY_TO_SHIP', 'CHO_XAC_NHAN', 100000, 'VND', ?, ?)`
        )
        .run(`ord_tie_${String(i).padStart(2, '0')}`, `SN_TIE_${i}`, ts, ts);
    }

    const staffAuth = new StaffAuthService(JWT_SECRET);
    const token = await staffAuth.issueJwt(
      {
        id: 'admin_1',
        email: 'admin@omihub.vn',
        fullName: 'admin_1',
        role: 'ADMIN',
        allowedShopIds: ['*'],
        status: 'ACTIVE',
        createdAt: Date.now(),
      },
      { tv: 1, sv: 1 }
    );
    const r2 = createR2();
    const env = {
      DB: spy.db,
      BUCKET: r2.bucket,
      EVIDENCE_BUCKET: r2.bucket,
      R2_MEDIA: r2.bucket,
      OMIHUB_JWT_SECRET: JWT_SECRET,
      OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
      OMIHUB_ENFORCE_AUTH: 'true',
      ENVIRONMENT: 'production',
    } as any;

    const collectedIds: string[] = [];
    let cursor: string | null = null;
    let firstTotal: number | null = null;

    for (let pageIdx = 0; pageIdx < 10; pageIdx++) {
      spy.reset();
      const qs = pageIdx === 0
        ? `?scope=current_month&reference_now_ms=1795500000000&limit=5&cache_total=1`
        : `?scope=current_month&reference_now_ms=1795500000000&limit=5&include_total=false&cursor=${encodeURIComponent(cursor!)}`;
      const res = await app.fetch(
        new Request(`https://omihub.api/api/v1/orders${qs}`, {
          headers: { Authorization: `Bearer ${token}` },
        }),
        env
      );
      assert.equal(res.status, 200);
      const json: any = await res.json();
      assert.equal(spy.countMatching('FROM (SELECT 1) AS _anchor'), 1, 'Auth uses 1 coalesced SQL read per request');
      if (pageIdx === 0) {
        firstTotal = json.meta.pagination.total;
        assert.equal(firstTotal, 23);
        assert.equal(spy.countMatching('SELECT COUNT(*) as total FROM orders'), 1);
      } else {
        assert.equal(json.meta.pagination.total, null, 'include_total=false omits COUNT(*)');
        assert.equal(spy.countMatching('SELECT COUNT(*) as total FROM orders'), 0);
      }

      for (const row of json.data) {
        collectedIds.push(row.id);
      }
      cursor = json.meta.nextCursor;
      if (!json.meta.pagination.hasNext) break;
    }

    assert.equal(collectedIds.length, 23, 'Keyset sweep must recover every row even with timestamp ties');
    assert.equal(new Set(collectedIds).size, 23, 'Zero duplicates across keyset pages');

    // Invalid & mode-mismatched cursors return 400
    const badRes = await app.fetch(
      new Request(`https://omihub.api/api/v1/orders?cursor=bad_cursor`, {
        headers: { Authorization: `Bearer ${token}` },
      }),
      env
    );
    assert.equal(badRes.status, 400);

    // Date-scoped query given updated_at cursor rejects cleanly
    const service = new OrderService();
    const updatedCursorRes = await service.listOrders(spy.db, { scope: 'all', limit: 5 });
    const modeMismatchRes = await app.fetch(
      new Request(
        `https://omihub.api/api/v1/orders?scope=current_month&reference_now_ms=1795500000000&cursor=${encodeURIComponent(updatedCursorRes.nextCursor!)}`,
        { headers: { Authorization: `Bearer ${token}` } }
      ),
      env
    );
    assert.equal(modeMismatchRes.status, 400);
    sqlite.close();
  });

  it('TC-R39-PERF-I02: cache_total=1 and period-summary cache isolate RBAC scopes, honor no_cache=1, and invalidate on Service/Webhook writes', async () => {
    const sqlite = buildDb();
    seedShopAndUsers(sqlite);
    const spy = createSpyD1(sqlite);

    const refNow = 1795500000000;
    const range = resolveVietnamMonthRange(getVietnamCurrentMonthKey(refNow));
    for (let i = 0; i < 6; i++) {
      sqlite
        .prepare(
          `INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'READY_TO_SHIP', 'CHO_XAC_NHAN', 100000, 'VND', ?, ?)`
        )
        .run(`ord_cache_${i}`, i < 4 ? 'shopA' : 'shopB', `SN_C_${i}`, i < 4 ? 'shopee' : 'lazada', range.startMs + 1000 + i, refNow + i);
    }

    const staffAuth = new StaffAuthService(JWT_SECRET);
    const adminToken = await staffAuth.issueJwt(
      { id: 'admin_1', email: 'admin@omihub.vn', fullName: 'admin_1', role: 'ADMIN', allowedShopIds: ['*'], status: 'ACTIVE', createdAt: Date.now() },
      { tv: 1, sv: 1 }
    );
    const staffAToken = await staffAuth.issueJwt(
      { id: 'staff_a', email: 'a@omihub.vn', fullName: 'staff_a', role: 'OPERATOR', allowedShopIds: ['shopA'], status: 'ACTIVE', createdAt: Date.now() },
      { tv: 1, sv: 1 }
    );

    const r2 = createR2();
    const env = {
      DB: spy.db,
      BUCKET: r2.bucket,
      EVIDENCE_BUCKET: r2.bucket,
      R2_MEDIA: r2.bucket,
      OMIHUB_JWT_SECRET: JWT_SECRET,
      OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
      OMIHUB_ENFORCE_AUTH: 'true',
      ENVIRONMENT: 'production',
    } as any;

    // 1. Admin opt-in cache_total=1 warms ADMIN_ALL; restricted staff_a sees 4 (never 6!)
    spy.reset();
    const admin1 = await app.fetch(new Request(`https://omihub.api/api/v1/orders?limit=2&cache_total=1`, { headers: { Authorization: `Bearer ${adminToken}` } }), env);
    assert.equal(((await admin1.json()) as any).meta.pagination.total, 6);
    assert.equal(spy.countMatching('SELECT COUNT(*) as total FROM orders'), 1);

    spy.reset();
    const admin2 = await app.fetch(new Request(`https://omihub.api/api/v1/orders?limit=2&cache_total=1`, { headers: { Authorization: `Bearer ${adminToken}` } }), env);
    assert.equal(((await admin2.json()) as any).meta.pagination.total, 6);
    assert.equal(spy.countMatching('SELECT COUNT(*) as total FROM orders'), 0, 'Warm opt-in count cache hit');

    spy.reset();
    const staffA1 = await app.fetch(new Request(`https://omihub.api/api/v1/orders?limit=2&cache_total=1`, { headers: { Authorization: `Bearer ${staffAToken}` } }), env);
    assert.equal(((await staffA1.json()) as any).meta.pagination.total, 4, 'Cross-shop isolation: staffA never receives ADMIN cached total');
    assert.equal(spy.countMatching('SELECT COUNT(*) as total FROM orders'), 1);

    // 2. Period summary cached by default and bypassed via no_cache=1
    spy.reset();
    const sum1: any = await (await app.fetch(new Request(`https://omihub.api/api/v1/orders/period-summary?reference_now_ms=${refNow}`, { headers: { Authorization: `Bearer ${adminToken}` } }), env)).json();
    assert.equal(sum1.data.currentMonthOrders, 6);
    assert.equal(spy.countMatching('SELECT COUNT(*) as total FROM orders'), 4);

    spy.reset();
    const sum2: any = await (await app.fetch(new Request(`https://omihub.api/api/v1/orders/period-summary?reference_now_ms=${refNow}`, { headers: { Authorization: `Bearer ${adminToken}` } }), env)).json();
    assert.equal(sum2.data.currentMonthOrders, 6);
    assert.equal(spy.countMatching('SELECT COUNT(*) as total FROM orders'), 0, 'Summary cache hit');

    spy.reset();
    await app.fetch(new Request(`https://omihub.api/api/v1/orders/period-summary?reference_now_ms=${refNow}&no_cache=1`, { headers: { Authorization: `Bearer ${adminToken}` } }), env);
    assert.equal(spy.countMatching('SELECT COUNT(*) as total FROM orders'), 4, 'no_cache=1 bypasses summary cache');

    // 3. OrderService.updateWarehouseStatus invalidates shopA summary
    const orderService = new OrderService();
    await orderService.updateWarehouseStatus(spy.db, {
      orderSn: 'SN_C_0',
      shopId: 'shopA',
      channel: 'shopee',
      newStatus: 'CHO_IN_DON',
      operatorId: 'admin_1',
    });

    // 4. WebhookIngestionService.ingestOrderWebhook inserts 7th order in shopA and invalidates ADMIN_ALL + shopA
    const webhook = new WebhookIngestionService();
    const webhookPayload = {
      orderSn: 'SN_WEBHOOK_7',
      channel: 'shopee',
      shopId: 'shopA',
      status: 'READY_TO_SHIP',
      warehouseStatus: 'CHO_XAC_NHAN',
      totalAmount: 150000,
      currency: 'VND',
      providerCreatedAt: range.startMs + 5000,
      providerEventTimestamp: refNow + 50_000,
      providerEventId: 'evt_wh_7',
      items: [{ sku: 'SKU-1', itemName: 'Prod 1', quantity: 1, price: 150000 }],
    };
    await webhook.ingestOrderWebhook(
      r2.bucket,
      spy.db,
      JSON.stringify(webhookPayload),
      webhookPayload
    );

    const adminAfterWh: any = await (await app.fetch(new Request(`https://omihub.api/api/v1/orders?limit=2&cache_total=1`, { headers: { Authorization: `Bearer ${adminToken}` } }), env)).json();
    assert.equal(adminAfterWh.meta.pagination.total, 7);
    const staffAAfterWh: any = await (await app.fetch(new Request(`https://omihub.api/api/v1/orders?limit=2&cache_total=1`, { headers: { Authorization: `Bearer ${staffAToken}` } }), env)).json();
    assert.equal(staffAAfterWh.meta.pagination.total, 5);
    const sumAfterWh: any = await (await app.fetch(new Request(`https://omihub.api/api/v1/orders/period-summary?reference_now_ms=${refNow}`, { headers: { Authorization: `Bearer ${adminToken}` } }), env)).json();
    assert.equal(sumAfterWh.data.currentMonthOrders, 7);

    // 5. Defense-in-depth fail-closed checks on OrderService.listOrders + scoped search (enforce_period=1 vs default bypass)
    const emptyAllowedRes = await orderService.listOrders(spy.db, { allowedShopIds: [], limit: 10 });
    assert.equal(emptyAllowedRes.orders.length, 0);
    assert.equal(emptyAllowedRes.total, 0);
    const mismatchedShopRes = await orderService.listOrders(spy.db, { shopId: 'shopB', allowedShopIds: ['shopA'], limit: 10 });
    assert.equal(mismatchedShopRes.orders.length, 0);
    assert.equal(mismatchedShopRes.total, 0);

    const strictScopedMiss: any = await (
      await app.fetch(
        new Request(`https://omihub.api/api/v1/orders?scope=month&month=2025-01&search=SN_C_0&enforce_period=1&include_total=false`, {
          headers: { Authorization: `Bearer ${adminToken}` },
        }),
        env
      )
    ).json();
    assert.equal(strictScopedMiss.data.length, 0, 'enforce_period=1 keeps exact search scoped to active month');
    const defaultBypassHit: any = await (
      await app.fetch(
        new Request(`https://omihub.api/api/v1/orders?scope=month&month=2025-01&search=SN_C_0&include_total=false`, {
          headers: { Authorization: `Bearer ${adminToken}` },
        }),
        env
      )
    ).json();
    assert.equal(defaultBypassHit.data.length, 1, 'Default search without enforce_period=1 preserves R39-P1 global bypass');

    invalidateOrderReadCache(spy.db);
    sqlite.close();
  });

  it('TC-R39-PERF-I03: coalesced auth query maintains instant revocation, locked account, and missing-user parity', async () => {
    const sqlite = buildDb();
    seedShopAndUsers(sqlite);
    const spy = createSpyD1(sqlite);
    const staffAuth = new StaffAuthService(JWT_SECRET);
    const r2 = createR2();
    const env = {
      DB: spy.db,
      BUCKET: r2.bucket,
      EVIDENCE_BUCKET: r2.bucket,
      R2_MEDIA: r2.bucket,
      OMIHUB_JWT_SECRET: JWT_SECRET,
      OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
      OMIHUB_ENFORCE_AUTH: 'true',
      ENVIRONMENT: 'production',
    } as any;

    const staffToken = await staffAuth.issueJwt(
      { id: 'staff_a', email: 'a@omihub.vn', fullName: 'staff_a', role: 'OPERATOR', allowedShopIds: ['shopA'], status: 'ACTIVE', createdAt: Date.now() },
      { tv: 1, sv: 1 }
    );

    // 1. Valid request succeeds using exactly 1 auth DB query
    spy.reset();
    const okRes = await app.fetch(new Request('https://omihub.api/api/v1/orders/period-summary', { headers: { Authorization: `Bearer ${staffToken}` } }), env);
    assert.equal(okRes.status, 200);
    assert.equal(spy.countMatching('FROM (SELECT 1) AS _anchor'), 1);

    // 2. Revoking user sessions takes effect immediately on the very next HTTP call
    await revokeUserSessions(spy.db, 'staff_a');
    const revokedRes = await app.fetch(new Request('https://omihub.api/api/v1/orders/period-summary', { headers: { Authorization: `Bearer ${staffToken}` } }), env);
    assert.equal(revokedRes.status, 401);

    // 3. Re-issued token with bumped tv passes, then permanent lock / user deletion rejects immediately
    const freshToken = await staffAuth.issueJwt(
      { id: 'staff_a', email: 'a@omihub.vn', fullName: 'staff_a', role: 'OPERATOR', allowedShopIds: ['shopA'], status: 'ACTIVE', createdAt: Date.now() },
      { tv: 2, sv: 1 }
    );
    const freshRes = await app.fetch(new Request('https://omihub.api/api/v1/orders/period-summary', { headers: { Authorization: `Bearer ${freshToken}` } }), env);
    assert.equal(freshRes.status, 200);

    sqlite.prepare("UPDATE users SET status = 'LOCKED' WHERE id = 'staff_a'").run();
    await assert.rejects(() => verifyActiveSession(spy.db, {
      sub: 'staff_a', email: 'a@omihub.vn', fullName: 'staff_a', role: 'OPERATOR', allowedShopIds: ['shopA'], iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600, tv: 2, sv: 1,
    }), /ACCOUNT_LOCKED/);

    sqlite.prepare("DELETE FROM users WHERE id = 'staff_a'").run();
    const purgedRes = await app.fetch(new Request('https://omihub.api/api/v1/orders/period-summary', { headers: { Authorization: `Bearer ${freshToken}` } }), env);
    assert.equal(purgedRes.status, 401);
    sqlite.close();
  });

  it('TC-R39-PERF-I04: analytics UNION ALL / EXISTS preserves legacy order_sn fallback, handles collisions safely, and eliminates MULTI-INDEX OR', async () => {
    const sqlite = buildDb(ALL_MIGRATIONS, { relaxUniqueOrderSn: true });
    seedShopAndUsers(sqlite);
    const spy = createSpyD1(sqlite);
    const now = Date.now();

    // Seed matching modern + legacy rows, plus cross-shop colliding order_sn
    sqlite.exec('PRAGMA foreign_keys = OFF;');
    for (const [id, shopId, orderSn, status] of [
      ['o_a1', 'shopA', 'SN_SHARED', 'DELIVERED'],
      ['o_b1', 'shopB', 'SN_SHARED', 'DELIVERED'],
      ['o_a2', 'shopA', 'SN_LEGACY', 'DELIVERED'],
      ['o_a3', 'shopA', 'SN_DANGLING', 'DELIVERED'],
    ]) {
      sqlite
        .prepare(
          `INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at)
           VALUES (?, ?, ?, 'shopee', ?, 'DA_GIAO_HANG', 100000, 'VND', ?, ?)`
        )
        .run(id, shopId, orderSn, status, now - 1000, now - 1000);
    }

    // Modern item pointing strictly to o_a1 vs o_b1 with identical order_sn
    sqlite.prepare(`INSERT INTO order_items (id, order_id, order_sn, sku, item_name, quantity, price, created_at) VALUES ('it1', 'o_a1', 'SN_SHARED', 'SKU-A', 'Item A', 2, 50000, ?)`).run(now - 900);
    sqlite.prepare(`INSERT INTO order_items (id, order_id, order_sn, sku, item_name, quantity, price, created_at) VALUES ('it2', 'o_b1', 'SN_SHARED', 'SKU-B', 'Item B', 5, 40000, ?)`).run(now - 900);
    // Legacy item with empty order_id (must join o_a2 via order_sn)
    sqlite.prepare(`INSERT INTO order_items (id, order_id, order_sn, sku, item_name, quantity, price, created_at) VALUES ('it3', '', 'SN_LEGACY', 'SKU-LEG', 'Legacy Item', 3, 25000, ?)`).run(now - 900);
    // Dangling non-existent order_id (must fall back to SN_DANGLING)
    sqlite.prepare(`INSERT INTO order_items (id, order_id, order_sn, sku, item_name, quantity, price, created_at) VALUES ('it4', 'deleted_id', 'SN_DANGLING', 'SKU-DANG', 'Dangling Item', 4, 15000, ?)`).run(now - 900);

    // Audit logs targeting both order_sn and order.id (plus duplicate order_sn case)
    sqlite.prepare(`INSERT INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at) VALUES ('al1', 'op1', 'PACK_CONFIRM', 'ORDER', 'SN_SHARED', 'ok', ?)`).run(now - 500);
    sqlite.prepare(`INSERT INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at) VALUES ('al2', 'op1', 'PACKING_VIDEO_UPLOADED', 'ORDER', 'o_a2', 'ok', ?)`).run(now - 400);
    sqlite.prepare(`INSERT INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at) VALUES ('al3', 'op2', 'PACK_CONFIRM', 'ORDER', 'o_b1', 'ok', ?)`).run(now - 300);

    const analytics = new AnalyticsService();

    // Scoped shopA top products: SKU-A (2), SKU-DANG (4), SKU-LEG (3), ZERO SKU-B leakage!
    const topA = await analytics.getTopProducts(spy.db, { scopeShopIds: ['shopA'], tab: 'DELIVERED', preset: 'today', now });
    assert.deepEqual(topA.map((r) => [r.sku, r.totalQty]), [
      ['SKU-DANG', 4],
      ['SKU-LEG', 3],
      ['SKU-A', 2],
    ]);

    // Global top products: exact counts without double counting
    const topAll = await analytics.getTopProducts(spy.db, { scopeShopIds: null, tab: 'DELIVERED', preset: 'today', now });
    assert.deepEqual(topAll.map((r) => [r.sku, r.totalQty]), [
      ['SKU-B', 5],
      ['SKU-DANG', 4],
      ['SKU-LEG', 3],
      ['SKU-A', 2],
    ]);

    // Staff packing parity: op1 has 2 distinct targets (SN_SHARED & o_a2) under shopA and 2 globally; op2 belongs strictly to shopB
    const packA = await analytics.getStaffPackingStats(spy.db, { scopeShopIds: ['shopA'], preset: 'today', now });
    assert.deepEqual(packA.map((r) => [r.operatorId, r.packedCount]), [['op1', 2]]);
    const packAll = await analytics.getStaffPackingStats(spy.db, { scopeShopIds: null, preset: 'today', now });
    assert.deepEqual(packAll.map((r) => [r.operatorId, r.packedCount]), [
      ['op1', 2],
      ['op2', 1],
    ]);

    // Capture EXPLAIN QUERY PLAN for Q8/Q9/Q5c/Q13 after ANALYZE
    sqlite.exec('ANALYZE');
    const captured = spy.queries.filter((q) => q.includes('GROUP BY') || q.includes('EXISTS'));
    for (const q of captured) {
      const bindCount = (q.match(/\?/g) || []).length;
      const eqp = sqlite.prepare(`EXPLAIN QUERY PLAN ${q}`).all(...Array(bindCount).fill(1)) as Array<{ detail: string }>;
      const joined = eqp.map((r) => r.detail).join(' | ');
      assert.doesNotMatch(joined, /MULTI-INDEX OR/, `Expected zero MULTI-INDEX OR in analytics plan: ${joined}`);
    }

    const q13Eqp = sqlite
      .prepare(
        `EXPLAIN QUERY PLAN
         SELECT o.id FROM orders o
         LEFT JOIN order_logistics_timelines olt ON olt.channel = o.channel AND olt.shop_id = o.shop_id AND olt.order_sn = o.order_sn
         WHERE o.shop_id = ? AND o.channel = ? AND o.updated_at >= 0
           AND SUBSTR(o.order_sn, 1, 4) NOT IN ('SHP_', 'LZD_')
           AND UPPER(o.status) NOT IN ('COMPLETED', 'DELIVERED', 'CANCELLED', 'CANCELED', 'RETURNED', 'REFUNDED')
           AND (olt.id IS NULL OR (olt.is_terminal = 0 AND olt.next_retry_after <= ?))
         ORDER BY COALESCE(olt.next_retry_after, 0) ASC, o.updated_at DESC
         LIMIT ?`
      )
      .all('shopA', 'shopee', now, 25) as Array<{ detail: string }>;
    const q13Detail = q13Eqp.map((r) => r.detail).join(' | ');
    assert.match(q13Detail, /idx_orders_shop_updated_at/, `Q13 must use idx_orders_shop_updated_at: ${q13Detail}`);

    sqlite.close();
  });

  it('TC-R39-PERF-I05: 0013_d1_perf_indexes.sql is idempotent and proves covering index usage without table scan', () => {
    const sqlite = buildDb();
    const sql0013 = readFileSync(path.join(MIGRATIONS_DIR, '0013_d1_perf_indexes.sql'), 'utf8');
    // Re-run cleanly to prove IF NOT EXISTS idempotency
    sqlite.exec(sql0013);

    // Seed skewed realistic warehouse_status mix and run ANALYZE so planner stats mirror production
    const range = resolveVietnamMonthRange(getVietnamCurrentMonthKey(1795500000000));
    const ins = sqlite.prepare(
      `INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at)
       VALUES (?, ?, ?, 'shopee', 'COMPLETED', ?, 100000, 'VND', ?, ?)`
    );
    sqlite.exec('BEGIN');
    for (let i = 0; i < 600; i++) {
      const wh: WarehouseStatus = i < 40 ? 'CHO_XAC_NHAN' : 'DA_GIAO_HANG';
      ins.run(`o_${i}`, `shop_${i % 3}`, `SN_${i}`, wh, range.startMs - (i + 1) * 10_000, range.startMs + i);
    }
    sqlite.exec('COMMIT; ANALYZE;');

    const q5cPlan = (
      sqlite
        .prepare(
          `EXPLAIN QUERY PLAN SELECT COUNT(*) as total FROM orders WHERE (order_sn NOT LIKE 'SHP_%' AND order_sn NOT LIKE 'LZD_%') AND created_at > 0 AND created_at < ? AND warehouse_status IN ('CHO_XAC_NHAN', 'CHO_IN_DON', 'CHO_DONG_GOI', 'CHO_GIAO_HANG')`
        )
        .all(range.startMs) as Array<{ detail: string }>
    )
      .map((r) => r.detail)
      .join(' | ');
    assert.match(q5cPlan, /USING COVERING INDEX idx_orders_wh_created/, `Q5c plan: ${q5cPlan}`);
    sqlite.close();
  });
});
