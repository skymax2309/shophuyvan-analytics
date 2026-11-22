import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { app } from '../../services/app/src/index.ts';
import { OrderService } from '../../services/app/src/modules/orders/order.service.ts';
import { ManifestService } from '../../services/app/src/modules/orders/manifest.service.ts';
import { AnalyticsService } from '../../services/app/src/modules/analytics/analytics.service.ts';
import { WebhookIngestionService } from '../../services/app/src/modules/channels/webhook-ingestion.service.ts';
import { StaffAuthService } from '../../services/app/src/modules/auth/staff-auth.service.ts';
import { ConnectorRegistry } from '../../services/app/src/core/connector-registry.ts';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';

const MIGRATIONS_DIR = path.resolve(import.meta.dirname, '../../services/app/migrations');

function buildTestSqlite(options?: { relaxUniqueOrderSn?: boolean }): DatabaseSync {
  const sqlite = new DatabaseSync(':memory:');
  for (const m of [
    '0001_initial_schema.sql',
    '0002_saas_modules_schema.sql',
    '0003_schema_fixes.sql',
    '0004_oauth_sessions.sql',
    '0005_marketplace_apps.sql',
    '0006_packing_proof_index.sql',
    '0007_d1_quota_indexes.sql',
    '0008_order_event_sequencing.sql',
  ]) {
    let sql = readFileSync(path.join(MIGRATIONS_DIR, m), 'utf8');
    if (m === '0001_initial_schema.sql' && options?.relaxUniqueOrderSn) {
      sql = sql.replace('order_sn TEXT NOT NULL UNIQUE,', 'order_sn TEXT NOT NULL,');
    }
    sqlite.exec(sql);
  }
  return sqlite;
}

const dummyAuthCtx = {
  tenantId: 'inhouse_default',
  shopId: 'shopA',
  channelId: 'shopee',
  credentials: {
    channelId: 'shopee',
    shopId: 'shopA',
    environment: 'live' as const,
    partnerId: '2032909',
    partnerKey: 'secret',
  },
  tokens: {
    accessToken: 'tok_a',
    refreshToken: 'ref_a',
    expireAtEpochMs: Date.now() + 3600_000,
  },
};

describe('R30 Integration: Shop-Scoped Order Mutations (R29-F02) & D1 Quota Optimization Addendum', () => {
  it('R29-F02: blocks wrong-shop shipment arrangement before calling vendor and mutates 0 rows', async () => {
    const sqlite = buildTestSqlite();
    const db = createD1(sqlite);
    const now = Date.now();

    sqlite
      .prepare(
        `INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'READY_TO_SHIP', 'CHO_XAC_NHAN', 250000, ?, ?)`
      )
      .run('ord_shopB_1', 'shopB', 'SN-COLLIDE-01', 'tiktok', now, now);

    let vendorCalls = 0;
    const registry = new ConnectorRegistry();
    registry.register({
      manifest: {
        channelId: 'shopee',
        displayName: 'Shopee',
        version: '2.0.0',
        supportsWebhook: true,
        supportsPolling: true,
        supportsChat: false,
        supportsAds: true,
      },
      async arrangeShipment() {
        vendorCalls++;
        return { success: true, trackingNumber: 'SPX-WRONG-SHOP', carrier: 'SPX Express' };
      },
    } as any);

    const orderService = new OrderService();
    const res = await orderService.batchArrangeShipment(db, registry, {
      shopId: 'shopA',
      channelId: 'shopee',
      orderSns: ['SN-COLLIDE-01'],
      authContext: dummyAuthCtx,
      operatorId: 'staff_01',
    });

    assert.equal(vendorCalls, 0, 'Must NOT call vendor when order belongs to another shop/channel');
    assert.equal(res.succeeded.length, 0);
    assert.equal(res.failed.length, 1);
    assert.match(res.failed[0].reason, /ORDER_SHOP_SCOPE_MISMATCH/);

    const rowAfter = sqlite.prepare('SELECT shop_id, warehouse_status, tracking_number FROM orders WHERE id = ?').get('ord_shopB_1') as any;
    assert.equal(rowAfter.shop_id, 'shopB');
    assert.equal(rowAfter.warehouse_status, 'CHO_XAC_NHAN');
    assert.equal(rowAfter.tracking_number, null);
  });

  it('R29-F02: isolates multi-shop duplicate order_sn during batchArrangeShipment and updateWarehouseStatus', async () => {
    const sqlite = buildTestSqlite({ relaxUniqueOrderSn: true });
    const db = createD1(sqlite);
    const now = Date.now();

    const ins = sqlite.prepare(
      `INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'READY_TO_SHIP', 'CHO_XAC_NHAN', 100000, ?, ?)`
    );
    ins.run('ord_A', 'shopA', 'DUP-SN-999', 'shopee', now, now);
    ins.run('ord_B', 'shopB', 'DUP-SN-999', 'tiktok', now, now);

    let vendorCalls = 0;
    const registry = new ConnectorRegistry();
    registry.register({
      manifest: {
        channelId: 'shopee',
        displayName: 'Shopee',
        version: '2.0.0',
        supportsWebhook: true,
        supportsPolling: true,
        supportsChat: false,
        supportsAds: true,
      },
      async arrangeShipment() {
        vendorCalls++;
        return { success: true, trackingNumber: 'SPXVN-SHOP-A-999', carrier: 'SPX Express' };
      },
    } as any);

    const orderService = new OrderService();
    const res = await orderService.batchArrangeShipment(db, registry, {
      shopId: 'shopA',
      channelId: 'shopee',
      orderSns: ['DUP-SN-999'],
      authContext: dummyAuthCtx,
      operatorId: 'staff_01',
    });

    assert.equal(vendorCalls, 1);
    assert.equal(res.succeeded.length, 1);
    assert.equal(res.succeeded[0].trackingNumber, 'SPXVN-SHOP-A-999');

    const rowA = sqlite.prepare('SELECT warehouse_status, tracking_number FROM orders WHERE id = ?').get('ord_A') as any;
    const rowB = sqlite.prepare('SELECT warehouse_status, tracking_number FROM orders WHERE id = ?').get('ord_B') as any;

    assert.equal(rowA.warehouse_status, 'CHO_IN_DON');
    assert.equal(rowA.tracking_number, 'SPXVN-SHOP-A-999');
    assert.equal(rowB.warehouse_status, 'CHO_XAC_NHAN', 'shopB row with identical order_sn MUST NOT be mutated');
    assert.equal(rowB.tracking_number, null, 'shopB tracking_number MUST remain null');

    // Ambiguous updateWarehouseStatus without shopId must throw ORDER_AMBIGUOUS
    await assert.rejects(
      async () =>
        orderService.updateWarehouseStatus(db, {
          orderSn: 'DUP-SN-999',
          newStatus: 'CHO_DONG_GOI',
          operatorId: 'staff_01',
        }),
      /ORDER_AMBIGUOUS/
    );

    // Scoped updateWarehouseStatus updates ONLY shopA
    const updatedOk = await orderService.updateWarehouseStatus(db, {
      orderSn: 'DUP-SN-999',
      shopId: 'shopA',
      channel: 'shopee',
      newStatus: 'CHO_DONG_GOI',
      operatorId: 'staff_01',
    });
    assert.equal(updatedOk, true);
    const rowAAfter = sqlite.prepare('SELECT warehouse_status FROM orders WHERE id = ?').get('ord_A') as any;
    const rowBAfter = sqlite.prepare('SELECT warehouse_status FROM orders WHERE id = ?').get('ord_B') as any;
    assert.equal(rowAAfter.warehouse_status, 'CHO_DONG_GOI');
    assert.equal(rowBAfter.warehouse_status, 'CHO_XAC_NHAN');
  });

  it('R29-F02: supports idempotent replay, rejects stale state, guards in-flight concurrency, and fails closed on unknown carrier', async () => {
    const sqlite = buildTestSqlite();
    const db = createD1(sqlite);
    const now = Date.now();

    const ins = sqlite.prepare(
      `INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, tracking_number, shipping_carrier, total_amount, created_at, updated_at)
       VALUES (?, ?, ?, 'shopee', ?, ?, ?, ?, 150000, ?, ?)`
    );
    // 1. Already arranged order
    ins.run('o_arranged', 'shopA', 'SN-ARRANGED-1', 'READY_TO_SHIP', 'CHO_IN_DON', 'SPXVN-EXISTING-1', 'SPX Express', now, now);
    // 2. Cancelled order (ineligible state)
    ins.run('o_cancelled', 'shopA', 'SN-CANCELLED-1', 'CANCELLED', 'CHO_XAC_NHAN', null, null, now, now);
    // 3. Uncertain carrier order
    ins.run('o_uncertain', 'shopA', 'SN-UNCERTAIN-1', 'READY_TO_SHIP', 'CHO_XAC_NHAN', null, null, now, now);
    // 4. Slow concurrent order
    ins.run('o_concurrent', 'shopA', 'SN-CONCURRENT-1', 'READY_TO_SHIP', 'CHO_XAC_NHAN', null, null, now, now);

    let vendorCalls = 0;
    const registry = new ConnectorRegistry();
    registry.register({
      manifest: {
        channelId: 'shopee',
        displayName: 'Shopee',
        version: '2.0.0',
        supportsWebhook: true,
        supportsPolling: true,
        supportsChat: false,
        supportsAds: true,
      },
      async arrangeShipment(_ctx: any, req: { orderSn: string }) {
        vendorCalls++;
        if (req.orderSn === 'SN-UNCERTAIN-1') {
          return { success: true, trackingNumber: '', carrier: 'UNKNOWN' };
        }
        if (req.orderSn === 'SN-CONCURRENT-1') {
          await new Promise((r) => setTimeout(r, 40));
          return { success: true, trackingNumber: 'SPXVN-CONC-1', carrier: 'SPX Express' };
        }
        return { success: true, trackingNumber: `SPXVN-${req.orderSn}`, carrier: 'SPX Express' };
      },
    } as any);

    const orderService = new OrderService();

    // Test A: Idempotent replay makes 0 vendor calls
    const replayRes = await orderService.batchArrangeShipment(db, registry, {
      shopId: 'shopA',
      channelId: 'shopee',
      orderSns: ['SN-ARRANGED-1'],
      authContext: dummyAuthCtx,
      operatorId: 'staff_01',
    });
    assert.equal(vendorCalls, 0);
    assert.equal(replayRes.succeeded.length, 1);
    assert.equal(replayRes.succeeded[0].trackingNumber, 'SPXVN-EXISTING-1');
    assert.equal(replayRes.succeeded[0].idempotentReplay, true);

    // Test B: Cancelled order makes 0 vendor calls
    const cancelRes = await orderService.batchArrangeShipment(db, registry, {
      shopId: 'shopA',
      channelId: 'shopee',
      orderSns: ['SN-CANCELLED-1'],
      authContext: dummyAuthCtx,
      operatorId: 'staff_01',
    });
    assert.equal(vendorCalls, 0);
    assert.equal(cancelRes.failed.length, 1);
    assert.match(cancelRes.failed[0].reason, /ORDER_STATE_INVALID/);

    // Test C: Uncertain carrier fails closed with NEEDS_RECONCILIATION and does not move to CHO_IN_DON
    const uncertainRes = await orderService.batchArrangeShipment(db, registry, {
      shopId: 'shopA',
      channelId: 'shopee',
      orderSns: ['SN-UNCERTAIN-1'],
      authContext: dummyAuthCtx,
      operatorId: 'staff_01',
    });
    assert.equal(vendorCalls, 1);
    assert.equal(uncertainRes.succeeded.length, 0);
    assert.equal(uncertainRes.failed.length, 1);
    assert.equal(uncertainRes.failed[0].status, 'NEEDS_RECONCILIATION');
    const uncRow = sqlite.prepare('SELECT warehouse_status, tracking_number FROM orders WHERE id = ?').get('o_uncertain') as any;
    assert.equal(uncRow.warehouse_status, 'CHO_XAC_NHAN');
    assert.equal(uncRow.tracking_number, null);

    // Test D: Concurrent requests for the same order only call vendor once
    const [conc1, conc2] = await Promise.all([
      orderService.batchArrangeShipment(db, registry, {
        shopId: 'shopA',
        channelId: 'shopee',
        orderSns: ['SN-CONCURRENT-1'],
        authContext: dummyAuthCtx,
        operatorId: 'staff_01',
      }),
      orderService.batchArrangeShipment(db, registry, {
        shopId: 'shopA',
        channelId: 'shopee',
        orderSns: ['SN-CONCURRENT-1'],
        authContext: dummyAuthCtx,
        operatorId: 'staff_01',
      }),
    ]);
    assert.equal(vendorCalls, 2, 'Concurrent duplicate call must be blocked by in-flight lock');
    assert.equal(conc1.succeeded.length + conc2.succeeded.length, 1);
    assert.equal(conc1.failed.length + conc2.failed.length, 1);
    const inFlightFail = [...conc1.failed, ...conc2.failed][0];
    assert.match(inFlightFail.reason, /ORDER_ARRANGE_IN_FLIGHT/);
  });

  it('R29-F02: enforces strict HTTP route RBAC on POST /api/v1/orders/arrange-shipment including missing shopId', async () => {
    const sqlite = buildTestSqlite();
    const r2 = createR2();
    const jwtSecret = 'r30-rbac-test-secret-32-chars-long!!!!';
    const env = {
      DB: createD1(sqlite),
      BUCKET: r2.bucket,
      EVIDENCE_BUCKET: r2.bucket,
      OMIHUB_JWT_SECRET: jwtSecret,
      OMIHUB_MASTER_ENCRYPTION_KEY: 'r30-master-encryption-key-32-chars!',
      OMIHUB_ENFORCE_AUTH: 'true',
      ENVIRONMENT: 'production' as const,
    };

    const staffAuth = new StaffAuthService(jwtSecret);
    const shopAOperatorToken = await staffAuth.issueJwt({
      id: 'staff_op_a',
      email: 'opa@omihub.vn',
      fullName: 'Operator Shop A',
      role: 'OPERATOR',
      allowedShopIds: ['shopA'],
      status: 'ACTIVE',
      createdAt: Date.now(),
    });

    // 1. Omitting shopId must fail with 400 (cannot bypass enforceStaffRbac)
    const missingShopRes = await app.fetch(
      new Request('https://omihub.api/api/v1/orders/arrange-shipment', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${shopAOperatorToken}`,
        },
        body: JSON.stringify({ channelId: 'shopee', orderSns: ['SN-01'] }),
      }),
      env as any
    );
    assert.equal(missingShopRes.status, 400);

    // 2. Calling arrange-shipment for unauthorized shopB must fail with 403 FORBIDDEN
    const forbiddenShopRes = await app.fetch(
      new Request('https://omihub.api/api/v1/orders/arrange-shipment', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${shopAOperatorToken}`,
        },
        body: JSON.stringify({ shopId: 'shopB', channelId: 'shopee', orderSns: ['SN-01'] }),
      }),
      env as any
    );
    assert.equal(forbiddenShopRes.status, 403);
  });

  it('D1 Quota Addendum: EXPLAIN QUERY PLAN proves index usage and zero full-table scans on all 5 top query shapes', () => {
    const sqlite = buildTestSqlite();

    const explain = (sql: string): string => {
      const rows = sqlite.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as Array<{ detail: string }>;
      return rows.map((r) => r.detail).join(' | ');
    };

    // Shape 1A: order_items by order_id (R29/R30 canonical path)
    const planItemsById = explain('SELECT * FROM order_items WHERE order_id IN (?, ?)');
    assert.match(planItemsById, /USING INDEX idx_order_items_order/);
    assert.doesNotMatch(planItemsById, /SCAN order_items$/);

    // Shape 1B: order_items by order_sn (fallback index from 0007)
    const planItemsBySn = explain('SELECT * FROM order_items WHERE order_sn IN (?, ?)');
    assert.match(planItemsBySn, /USING INDEX idx_order_items_order_sn/);
    assert.doesNotMatch(planItemsBySn, /SCAN order_items$/);

    // Shape 2: listOrders global ordered by updated_at DESC (must use idx_orders_updated_at without TEMP B-TREE)
    const planGlobalList = explain(
      "SELECT * FROM orders WHERE (order_sn NOT LIKE 'SHP_%' AND order_sn NOT LIKE 'LZD_%') ORDER BY updated_at DESC LIMIT 20 OFFSET 0"
    );
    assert.match(planGlobalList, /idx_orders_updated_at/);
    assert.doesNotMatch(planGlobalList, /USE TEMP B-TREE/);

    // Shape 3: Dashboard stats COUNT(*) + SUM(total_amount) WHERE created_at >= ?
    const planStatsGlobal = explain(
      'SELECT COUNT(*) as total_orders, COALESCE(SUM(total_amount), 0) as total_gmv FROM orders WHERE created_at >= ?'
    );
    assert.match(planStatsGlobal, /USING COVERING INDEX idx_orders_created_amount/);

    const planStatsShop = explain(
      'SELECT COUNT(*) as total_orders, COALESCE(SUM(total_amount), 0) as total_gmv FROM orders WHERE shop_id = ? AND created_at >= ?'
    );
    assert.match(planStatsShop, /USING COVERING INDEX idx_orders_shop_created_amount/);

    // Shape 4: Dashboard stats pending warehouse_status IN (...)
    const planPendingGlobal = explain(
      "SELECT COUNT(*) as pending_count FROM orders WHERE warehouse_status IN ('CHO_XAC_NHAN', 'CHO_IN_DON', 'CHO_DONG_GOI')"
    );
    assert.match(planPendingGlobal, /USING COVERING INDEX idx_orders_wh_status_updated/);

    const planPendingShop = explain(
      "SELECT COUNT(*) as pending_count FROM orders WHERE shop_id = ? AND warehouse_status IN ('CHO_XAC_NHAN', 'CHO_IN_DON', 'CHO_DONG_GOI')"
    );
    assert.match(planPendingShop, /USING COVERING INDEX idx_orders_warehouse_status/);

    // Shape 5: COUNT(*) FROM orders WHERE (order_sn NOT LIKE ...) uses covering index instead of full table scan
    const planCountGlobal = explain(
      "SELECT COUNT(*) as total FROM orders WHERE (order_sn NOT LIKE 'SHP_%' AND order_sn NOT LIKE 'LZD_%')"
    );
    assert.match(planCountGlobal, /USING COVERING INDEX/);
  });

  it('D1 Quota Addendum: AnalyticsService coalesces concurrent cold calls via Single-Flight and caches in isolate memory', async () => {
    const sqlite = buildTestSqlite();
    const now = Date.now();
    sqlite
      .prepare(
        `INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, created_at, updated_at)
         VALUES ('o1', 'shopA', 'SN-STAT-1', 'shopee', 'READY_TO_SHIP', 'CHO_XAC_NHAN', 320000, ?, ?)`
      )
      .run(now, now);

    const baseDb = createD1(sqlite);
    let d1PrepareCount = 0;
    const countingDb = {
      prepare(sql: string) {
        d1PrepareCount++;
        return baseDb.prepare(sql);
      },
      batch: baseDb.batch.bind(baseDb),
    } as any;

    const analytics = new AnalyticsService(60);

    // 10 concurrent cold requests without Edge Cache (simulating *.workers.dev stampede)
    const results = await Promise.all(
      Array.from({ length: 10 }, () => analytics.getDashboardStats(countingDb, undefined, 'shopA'))
    );

    // Must execute D1 queries only ONCE (3 statements: orderStats, pendingStats, stockStats)
    assert.equal(d1PrepareCount, 3, 'Single-flight must coalesce 10 concurrent requests into 1 D1 query batch');
    assert.equal(results[0].todayOrders, 1);
    assert.equal(results[0].todayGmv, 320000);
    assert.equal(results[0].pendingFulfillment, 1);

    // Subsequent call within TTL hits isolate memory cache with 0 additional D1 queries
    const cachedHit = await analytics.getDashboardStats(countingDb, undefined, 'shopA');
    assert.equal(cachedHit.isEdgeCached, true);
    assert.equal(d1PrepareCount, 3);
  });

  it('D1 Quota Addendum: WebhookIngestionService skips unchanged cron snapshots and preserves progressed warehouse_status', async () => {
    const sqlite = buildTestSqlite();
    const db = createD1(sqlite);
    const r2 = createR2();
    const ingestion = new WebhookIngestionService();

    let r2PutCalls = 0;
    const origPut = r2.bucket.put.bind(r2.bucket);
    r2.bucket.put = (async (...args: any[]) => {
      r2PutCalls++;
      return (origPut as any)(...args);
    }) as any;

    const payload = {
      orderSn: 'SN-CRON-DEDUP-1',
      channel: 'shopee',
      shopId: 'shopA',
      status: 'READY_TO_SHIP',
      warehouseStatus: 'CHO_XAC_NHAN',
      totalAmount: 450000,
      trackingNumber: 'SPXVN-DEDUP-1',
      shippingCarrier: 'SPX Express',
      items: [{ sku: 'SKU-1', itemName: 'Item 1', quantity: 1, price: 450000 }],
    };

    // 1st ingestion: writes to R2 and D1
    const first = await ingestion.ingestOrderWebhook(r2.bucket, db, JSON.stringify(payload), payload, {
      skipIfUnchanged: true,
    });
    assert.equal(first.skippedUnchanged, false);
    assert.equal(r2PutCalls, 1);

    // 2nd ingestion with identical order snapshot (10-min cron catch-up): skipped with 0 R2 puts and 0 D1 writes
    const second = await ingestion.ingestOrderWebhook(r2.bucket, db, JSON.stringify(payload), payload, {
      skipIfUnchanged: true,
    });
    assert.equal(second.skippedUnchanged, true);
    assert.equal(r2PutCalls, 1, 'Unchanged cron order must not trigger redundant R2 put');

    // Progress warehouse_status in D1 to CHO_DONG_GOI
    sqlite.prepare("UPDATE orders SET warehouse_status = 'CHO_DONG_GOI' WHERE order_sn = ?").run('SN-CRON-DEDUP-1');

    // 3rd ingestion where marketplace status changed to SHIPPED, but cron passes default warehouseStatus='CHO_XAC_NHAN'
    const third = await ingestion.ingestOrderWebhook(
      r2.bucket,
      db,
      JSON.stringify({ ...payload, status: 'SHIPPED' }),
      { ...payload, status: 'SHIPPED', warehouseStatus: 'CHO_XAC_NHAN' },
      { skipIfUnchanged: true }
    );
    assert.equal(third.skippedUnchanged, false);
    const rowAfter = sqlite
      .prepare('SELECT status, warehouse_status FROM orders WHERE order_sn = ?')
      .get('SN-CRON-DEDUP-1') as any;
    assert.equal(rowAfter.status, 'SHIPPED');
    assert.equal(rowAfter.warehouse_status, 'CHO_DONG_GOI', 'Must preserve progressed warehouse_status on conflict');
  });

  it('D1 Quota Addendum: ManifestService.createPickList resolves scoped order_ids and isolates items per shop', async () => {
    const sqlite = buildTestSqlite({ relaxUniqueOrderSn: true });
    const db = createD1(sqlite);
    const r2 = createR2();
    const now = Date.now();

    sqlite
      .prepare(
        `INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'READY_TO_SHIP', 'CHO_IN_DON', 100000, ?, ?)`
      )
      .run('ord_pick_A', 'shopA', 'PICK-DUP-01', 'shopee', now, now);
    sqlite
      .prepare(
        `INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'READY_TO_SHIP', 'CHO_IN_DON', 100000, ?, ?)`
      )
      .run('ord_pick_B', 'shopB', 'PICK-DUP-01', 'tiktok', now, now);

    sqlite
      .prepare(
        `INSERT INTO order_items (id, order_id, order_sn, sku, item_name, quantity, price, created_at)
         VALUES ('it_A', 'ord_pick_A', 'PICK-DUP-01', 'SKU-SHOP-A', 'Sản phẩm Shop A', 2, 50000, ?)`
      )
      .run(now);
    sqlite
      .prepare(
        `INSERT INTO order_items (id, order_id, order_sn, sku, item_name, quantity, price, created_at)
         VALUES ('it_B', 'ord_pick_B', 'PICK-DUP-01', 'SKU-SHOP-B', 'Sản phẩm Shop B', 5, 20000, ?)`
      )
      .run(now);

    const manifestService = new ManifestService();
    const res = await manifestService.createPickList(db, r2.bucket, {
      orderSns: ['PICK-DUP-01'],
      shopId: 'shopA',
      channel: 'shopee',
      operatorId: 'staff_01',
    });

    assert.equal(res.totalItems, 2, 'Must only aggregate items belonging to shopA order_id');
  });
});
