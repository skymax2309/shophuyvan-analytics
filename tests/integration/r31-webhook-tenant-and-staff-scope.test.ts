import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { app } from '../../services/app/src/index.ts';
import { WebhookIngestionService } from '../../services/app/src/modules/channels/webhook-ingestion.service.ts';
import { OrderService } from '../../services/app/src/modules/orders/order.service.ts';
import { StaffAuthService } from '../../services/app/src/modules/auth/staff-auth.service.ts';
import { ConnectorRegistry } from '../../services/app/src/core/connector-registry.ts';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';

const MIGRATIONS_DIR = path.resolve(import.meta.dirname, '../../services/app/migrations');

function buildTestSqlite(): DatabaseSync {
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
    const sql = readFileSync(path.join(MIGRATIONS_DIR, m), 'utf8');
    sqlite.exec(sql);
  }
  return sqlite;
}

describe('R31 Integration: Webhook Tenant Isolation, Server-Resolved OAuth & Multi-Shop Staff Scoping', () => {
  const jwtSecret = 'r31-test-jwt-secret-at-least-32-chars-long!';

  // =========================================================================
  // 1. P0 R30-F01: Webhook Tenant Collision & Isolation
  // =========================================================================
  it('P0 R30-F01: rejects incoming webhook with existing order_sn belonging to another shop, writes 0 R2 objects and 0 D1 mutations to existing order', async () => {
    const sqlite = buildTestSqlite();
    const db = createD1(sqlite);
    const r2 = createR2();
    const service = new WebhookIngestionService();
    const now = Date.now();

    // Seed existing Shop A order
    sqlite
      .prepare(
        `INSERT INTO orders (id, shop_id, channel, order_sn, status, warehouse_status, total_amount, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'READY_TO_SHIP', 'CHO_XAC_NHAN', 100, ?, ?)`
      )
      .run('ord_shopA_001', 'shopA', 'shopee', 'COLLIDE-SN-999', now, now);

    const beforeRow = sqlite
      .prepare('SELECT id, shop_id, channel, order_sn, status, warehouse_status, total_amount FROM orders WHERE order_sn = ?')
      .get('COLLIDE-SN-999') as any;
    assert.equal(beforeRow.shop_id, 'shopA');
    assert.equal(beforeRow.status, 'READY_TO_SHIP');
    assert.equal(beforeRow.total_amount, 100);

    // Incoming malicious or cross-shop collision webhook from Shop B
    const otherShopPayload = {
      orderSn: 'COLLIDE-SN-999',
      channel: 'shopee',
      shopId: 'shopB',
      status: 'SHIPPED',
      warehouseStatus: 'CHO_XAC_NHAN',
      totalAmount: 777777,
      currency: 'VND',
      items: [],
    };

    let caughtError: Error | null = null;
    try {
      await service.ingestOrderWebhook(
        r2.bucket,
        db,
        JSON.stringify(otherShopPayload),
        otherShopPayload,
        { skipIfUnchanged: true }
      );
    } catch (err: any) {
      caughtError = err;
    }

    // 1. Verify strict fail-closed rejection
    assert.ok(caughtError, 'Must throw error on cross-shop webhook collision');
    assert.match(
      caughtError.message,
      /ORDER_TENANT_COLLISION/,
      'Must explicitly report ORDER_TENANT_COLLISION'
    );

    // 2. Verify 0 R2 objects written
    const headCheck = await r2.bucket.head('webhooks/shopee/');
    assert.equal(headCheck, null, 'Must not offload raw webhook to R2 when tenant validation fails');

    // 3. Verify existing Shop A order row is completely untouched in D1
    const afterRow = sqlite
      .prepare('SELECT id, shop_id, channel, order_sn, status, warehouse_status, total_amount FROM orders WHERE order_sn = ?')
      .get('COLLIDE-SN-999') as any;
    assert.equal(afterRow.id, 'ord_shopA_001');
    assert.equal(afterRow.shop_id, 'shopA');
    assert.equal(afterRow.status, 'READY_TO_SHIP');
    assert.equal(afterRow.total_amount, 100);
    assert.equal(afterRow.warehouse_status, 'CHO_XAC_NHAN');
  });

  it('P0 R30-F01 Positive: correctly processes same-shop webhook and skips unchanged payloads without D1 write amplification', async () => {
    const sqlite = buildTestSqlite();
    const db = createD1(sqlite);
    const r2 = createR2();
    const service = new WebhookIngestionService();
    const now = Date.now();

    // Ingest initial order for Shop A
    const initialPayload = {
      orderSn: 'LEGIT-SN-101',
      channel: 'shopee',
      shopId: 'shopA',
      status: 'READY_TO_SHIP',
      warehouseStatus: 'CHO_XAC_NHAN',
      totalAmount: 250000,
      currency: 'VND',
      items: [{ sku: 'SKU-01', itemName: 'Item 1', quantity: 1, price: 250000 }],
    };

    const firstResult = await service.ingestOrderWebhook(
      r2.bucket,
      db,
      JSON.stringify(initialPayload),
      initialPayload,
      { skipIfUnchanged: true }
    );
    assert.equal(firstResult.skippedUnchanged, false);
    assert.equal(firstResult.orderSn, 'LEGIT-SN-101');

    const storedOrder = sqlite
      .prepare('SELECT id, shop_id, order_sn, status, total_amount FROM orders WHERE order_sn = ?')
      .get('LEGIT-SN-101') as any;
    assert.equal(storedOrder.shop_id, 'shopA');
    assert.equal(storedOrder.status, 'READY_TO_SHIP');
    assert.equal(storedOrder.total_amount, 250000);

    // Replay identical webhook with skipIfUnchanged
    const secondResult = await service.ingestOrderWebhook(
      r2.bucket,
      db,
      JSON.stringify(initialPayload),
      initialPayload,
      { skipIfUnchanged: true }
    );
    assert.equal(secondResult.skippedUnchanged, true, 'Replay with same payload must be skipped');
  });

  // =========================================================================
  // 2. P0/P1 R30-F02: Server-Resolved OAuth & Token Anti-Spoofing
  // =========================================================================
  it('P0/P1 R30-F02: blocks arrange-shipment when client passes forged or mismatched authContext', async () => {
    const sqlite = buildTestSqlite();
    const r2 = createR2();
    const env = {
      DB: createD1(sqlite),
      BUCKET: r2.bucket,
      EVIDENCE_BUCKET: r2.bucket,
      OMIHUB_JWT_SECRET: jwtSecret,
      OMIHUB_MASTER_ENCRYPTION_KEY: 'r31-master-encryption-key-32-chars!',
      OMIHUB_ENFORCE_AUTH: 'true',
      ENVIRONMENT: 'production' as const,
    };

    const staffAuth = new StaffAuthService(jwtSecret);
    const shopAStaffToken = await staffAuth.issueJwt({
      id: 'staff_op_a',
      email: 'opa@omihub.vn',
      fullName: 'Operator Shop A',
      role: 'OPERATOR',
      allowedShopIds: ['shopA'],
      status: 'ACTIVE',
      createdAt: Date.now(),
    });

    // Client requests arrange-shipment for shopA, but smuggles authContext belonging to shopB
    const res = await app.fetch(
      new Request('https://omihub.api/api/v1/orders/arrange-shipment', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${shopAStaffToken}`,
        },
        body: JSON.stringify({
          shopId: 'shopA',
          channelId: 'shopee',
          orderSns: ['SN-001'],
          authContext: {
            shopId: 'shopB',
            channel: 'shopee',
            credentials: { partnerId: '999999' },
          },
        }),
      }),
      env as any
    );

    assert.equal(res.status, 403);
    const body = await res.json() as any;
    assert.equal(body.success, false);
    assert.equal(body.error.code, 'FORBIDDEN');
    assert.match(body.error.message, /FORBIDDEN_AUTH_CONTEXT_MISMATCH/);
  });

  // =========================================================================
  // 3. P1 R30-F03: Multi-Shop Staff SQL Scoping in GET /api/v1/orders
  // =========================================================================
  describe('P1 R30-F03: Multi-Shop Staff SQL Scoping', () => {
    function seedMultiShopOrders(sqlite: DatabaseSync) {
      const now = Date.now();
      const insert = sqlite.prepare(
        `INSERT INTO orders (id, shop_id, channel, order_sn, status, warehouse_status, total_amount, created_at, updated_at)
         VALUES (?, ?, 'shopee', ?, 'READY_TO_SHIP', 'CHO_XAC_NHAN', 100000, ?, ?)`
      );
      // 2 orders for shopA
      insert.run('ord_a1', 'shopA', 'SN-A1', now, now);
      insert.run('ord_a2', 'shopA', 'SN-A2', now, now);
      // 3 orders for shopB
      insert.run('ord_b1', 'shopB', 'SN-B1', now, now);
      insert.run('ord_b2', 'shopB', 'SN-B2', now, now);
      insert.run('ord_b3', 'shopB', 'SN-B3', now, now);
      // 4 orders for shopC
      insert.run('ord_c1', 'shopC', 'SN-C1', now, now);
      insert.run('ord_c2', 'shopC', 'SN-C2', now, now);
      insert.run('ord_c3', 'shopC', 'SN-C3', now, now);
      insert.run('ord_c4', 'shopC', 'SN-C4', now, now);
    }

    it('returns exact multi-shop orders in SQL without shopId query param when staff has subset of shops', async () => {
      const sqlite = buildTestSqlite();
      seedMultiShopOrders(sqlite);
      const r2 = createR2();
      const env = {
        DB: createD1(sqlite),
        BUCKET: r2.bucket,
        EVIDENCE_BUCKET: r2.bucket,
        OMIHUB_JWT_SECRET: jwtSecret,
        OMIHUB_MASTER_ENCRYPTION_KEY: 'r31-master-encryption-key-32-chars!',
        OMIHUB_ENFORCE_AUTH: 'true',
        ENVIRONMENT: 'production' as const,
      };

      const staffAuth = new StaffAuthService(jwtSecret);
      // Staff allowed shopA and shopB (total 2 + 3 = 5 orders; shopC has 4 orders)
      const multiShopStaffToken = await staffAuth.issueJwt({
        id: 'staff_ab',
        email: 'staff_ab@omihub.vn',
        fullName: 'Staff AB',
        role: 'OPERATOR',
        allowedShopIds: ['shopA', 'shopB'],
        status: 'ACTIVE',
        createdAt: Date.now(),
      });

      const res = await app.fetch(
        new Request('https://omihub.api/api/v1/orders', {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${multiShopStaffToken}`,
          },
        }),
        env as any
      );

      assert.equal(res.status, 200);
      const body = await res.json() as any;
      assert.equal(body.success, true);
      assert.equal(body.meta.pagination.total, 5, 'Must return exactly 5 orders (2 from shopA + 3 from shopB)');
      assert.equal(body.data.length, 5);

      const returnedShopIds = new Set(body.data.map((o: any) => o.shop_id));
      assert.ok(returnedShopIds.has('shopA'));
      assert.ok(returnedShopIds.has('shopB'));
      assert.ok(!returnedShopIds.has('shopC'), 'Must never leak orders from shopC');
    });

    it('allows restricted staff to query specific allowed shopId', async () => {
      const sqlite = buildTestSqlite();
      seedMultiShopOrders(sqlite);
      const r2 = createR2();
      const env = {
        DB: createD1(sqlite),
        BUCKET: r2.bucket,
        EVIDENCE_BUCKET: r2.bucket,
        OMIHUB_JWT_SECRET: jwtSecret,
        OMIHUB_MASTER_ENCRYPTION_KEY: 'r31-master-encryption-key-32-chars!',
        OMIHUB_ENFORCE_AUTH: 'true',
        ENVIRONMENT: 'production' as const,
      };

      const staffAuth = new StaffAuthService(jwtSecret);
      const multiShopStaffToken = await staffAuth.issueJwt({
        id: 'staff_ab',
        email: 'staff_ab@omihub.vn',
        fullName: 'Staff AB',
        role: 'OPERATOR',
        allowedShopIds: ['shopA', 'shopB'],
        status: 'ACTIVE',
        createdAt: Date.now(),
      });

      const res = await app.fetch(
        new Request('https://omihub.api/api/v1/orders?shop_id=shopA', {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${multiShopStaffToken}`,
          },
        }),
        env as any
      );

      assert.equal(res.status, 200);
      const body = await res.json() as any;
      assert.equal(body.meta.pagination.total, 2);
      assert.ok(body.data.every((o: any) => o.shop_id === 'shopA'));
    });

    it('fails with 403 FORBIDDEN_SHOP_ACCESS when restricted staff queries unassigned shop', async () => {
      const sqlite = buildTestSqlite();
      seedMultiShopOrders(sqlite);
      const r2 = createR2();
      const env = {
        DB: createD1(sqlite),
        BUCKET: r2.bucket,
        EVIDENCE_BUCKET: r2.bucket,
        OMIHUB_JWT_SECRET: jwtSecret,
        OMIHUB_MASTER_ENCRYPTION_KEY: 'r31-master-encryption-key-32-chars!',
        OMIHUB_ENFORCE_AUTH: 'true',
        ENVIRONMENT: 'production' as const,
      };

      const staffAuth = new StaffAuthService(jwtSecret);
      const multiShopStaffToken = await staffAuth.issueJwt({
        id: 'staff_ab',
        email: 'staff_ab@omihub.vn',
        fullName: 'Staff AB',
        role: 'OPERATOR',
        allowedShopIds: ['shopA', 'shopB'],
        status: 'ACTIVE',
        createdAt: Date.now(),
      });

      const res = await app.fetch(
        new Request('https://omihub.api/api/v1/orders?shop_id=shopC', {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${multiShopStaffToken}`,
          },
        }),
        env as any
      );

      assert.equal(res.status, 403);
      const body = await res.json() as any;
      assert.equal(body.success, false);
      assert.match(body.error.message, /(SHOP_ACCESS_DENIED|FORBIDDEN_SHOP_ACCESS)/);
    });

    it('fails with 403 when restricted staff has empty allowedShopIds', async () => {
      const sqlite = buildTestSqlite();
      seedMultiShopOrders(sqlite);
      const r2 = createR2();
      const env = {
        DB: createD1(sqlite),
        BUCKET: r2.bucket,
        EVIDENCE_BUCKET: r2.bucket,
        OMIHUB_JWT_SECRET: jwtSecret,
        OMIHUB_MASTER_ENCRYPTION_KEY: 'r31-master-encryption-key-32-chars!',
        OMIHUB_ENFORCE_AUTH: 'true',
        ENVIRONMENT: 'production' as const,
      };

      const staffAuth = new StaffAuthService(jwtSecret);
      const orphanedStaffToken = await staffAuth.issueJwt({
        id: 'staff_none',
        email: 'staff_none@omihub.vn',
        fullName: 'Staff No Shops',
        role: 'VIEWER',
        allowedShopIds: [],
        status: 'ACTIVE',
        createdAt: Date.now(),
      });

      const res = await app.fetch(
        new Request('https://omihub.api/api/v1/orders', {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${orphanedStaffToken}`,
          },
        }),
        env as any
      );

      assert.equal(res.status, 403);
      const body = await res.json() as any;
      assert.match(body.error.message, /Staff has no assigned shops/);
    });
  });

  // =========================================================================
  // 4. Truthful CAS Audit Logs
  // =========================================================================
  describe('CAS Audit Truthfulness', () => {
    it('updateWarehouseStatus inserts 0 audit logs when target order does not exist or status unchanged', async () => {
      const sqlite = buildTestSqlite();
      const db = createD1(sqlite);
      const orderService = new OrderService();

      const auditCountBefore = (sqlite.prepare('SELECT COUNT(*) as count FROM audit_logs').get() as any).count;

      const result = await orderService.updateWarehouseStatus(db, {
        orderSn: 'NON-EXISTENT-SN',
        newStatus: 'DA_GIAO_HANG',
        operatorId: 'staff_test',
      });

      assert.equal(result, false);

      const auditCountAfter = (sqlite.prepare('SELECT COUNT(*) as count FROM audit_logs').get() as any).count;
      assert.equal(auditCountAfter, auditCountBefore, 'Must write ZERO audit logs when updateWarehouseStatus changes 0 rows');
    });

    it('batchArrangeShipment writes ARRANGE_SHIPMENT_CAS_CONFLICT and zero success audit logs when concurrent modification occurs', async () => {
      const sqlite = buildTestSqlite();
      const db = createD1(sqlite);
      const now = Date.now();

      sqlite
        .prepare(
          `INSERT INTO orders (id, shop_id, channel, order_sn, status, warehouse_status, total_amount, created_at, updated_at)
           VALUES (?, 'shopA', 'shopee', 'SN-RACE-001', 'READY_TO_SHIP', 'CHO_XAC_NHAN', 300000, ?, ?)`
        )
        .run('ord_race_1', now, now);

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
          // Simulate race condition: another operator cancelled the order while vendor call was in flight
          sqlite
            .prepare("UPDATE orders SET warehouse_status = 'HUY', updated_at = ? WHERE id = 'ord_race_1'")
            .run(Date.now());
          return { success: true, trackingNumber: 'SPX-RACE-999', carrier: 'Shopee Xpress' };
        },
      } as any);

      const orderService = new OrderService();
      const authCtx = {
        tenantId: 'inhouse_default',
        shopId: 'shopA',
        channelId: 'shopee',
        credentials: { partnerId: '12345', partnerKey: 'secret', environment: 'live' as const },
        tokens: { accessToken: 'tok', refreshToken: 'ref', expireAtEpochMs: Date.now() + 3600_000 },
      };

      const result = await orderService.batchArrangeShipment(db, registry, {
        shopId: 'shopA',
        channelId: 'shopee',
        orderSns: ['SN-RACE-001'],
        authContext: authCtx as any,
        operatorId: 'operator_race',
      });

      // 1. Verify batch outcome reports failure with CAS conflict
      assert.equal(result.succeeded.length, 0);
      assert.equal(result.failed.length, 1);
      assert.match(result.failed[0].reason, /CAS_CONFLICT_NEEDS_RECONCILIATION/);
      assert.equal(result.failed[0].status, 'NEEDS_RECONCILIATION');

      // 2. Verify audit logs: zero ARRANGE_SHIPMENT_SUCCESS, exactly one ARRANGE_SHIPMENT_CAS_CONFLICT
      const successAudits = sqlite
        .prepare("SELECT * FROM audit_logs WHERE action = 'ARRANGE_SHIPMENT_SUCCESS'")
        .all();
      assert.equal(successAudits.length, 0, 'Must NEVER insert ARRANGE_SHIPMENT_SUCCESS when CAS update returns changes !== 1');

      const conflictAudits = sqlite
        .prepare("SELECT * FROM audit_logs WHERE action = 'ARRANGE_SHIPMENT_CAS_CONFLICT'")
        .all();
      assert.equal(conflictAudits.length, 1, 'Must insert ARRANGE_SHIPMENT_CAS_CONFLICT when CAS update fails');
    });
  });
});
