/**
 * =========================================================================
 * R36 Integration & Negative Regression Suite
 * Covers ALL GPT-6 R35 Findings (R35-F01..F04, Migration 0008 Runtime DDL,
 * Financial Settlement Provenance, Concurrency, Rollback, & Local D1 Metering)
 * with explicit assertions that FAIL if any bug regresses.
 * =========================================================================
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { app } from '../../services/app/src/index.ts';
import { encryptSecret } from '../../services/app/src/core/crypto-vault.ts';
import {
  InventoryLedgerService,
  InventoryLedgerError,
} from '../../services/app/src/modules/inventory/inventory-ledger.service.ts';
import { createInventoryRoutes } from '../../services/app/src/modules/inventory/inventory.routes.ts';
import { SkuMappingService } from '../../services/app/src/modules/inventory/sku-mapping.service.ts';
import { InventoryService } from '../../services/app/src/modules/inventory/inventory.service.ts';
import { InventoryPoolService } from '../../services/app/src/modules/inventory/inventory-pool.service.ts';
import { LazadaOrderReconcilerService } from '../../services/app/src/modules/orders/lazada-order-reconciler.service.ts';
import { OrderService } from '../../services/app/src/modules/orders/order.service.ts';
import { PosService } from '../../services/app/src/modules/pos/pos.service.ts';
import { OrderEventSchemaError } from '../../services/app/src/modules/channels/order-event-cursor.service.ts';
import {
  TikTokBridgeService,
  sanitizeShopId as serverSanitizeShopId,
  deriveProfileKey,
} from '../../services/app/src/modules/channels/tiktok/tiktok-bridge.service.ts';
import {
  createTikTokBridgeRoutes,
  createTikTokInternalBridgeRoutes,
} from '../../services/app/src/modules/channels/tiktok/tiktok-bridge.routes.ts';
import {
  sanitizeShopId as helperSanitizeShopId,
  resolveIsolatedProfileDir,
  buildManualLoginLaunchSpec,
  signBridgeRequest,
} from '../helpers/tiktok-bridge-test-helpers.mjs';
import { WebhookIngestionService } from '../../services/app/src/modules/channels/webhook-ingestion.service.ts';
import {
  AnalyticsService,
  AnalyticsError,
} from '../../services/app/src/modules/analytics/analytics.service.ts';
import { createAnalyticsRoutes } from '../../services/app/src/modules/analytics/analytics.routes.ts';
import { StaffAuthService } from '../../services/app/src/modules/auth/staff-auth.service.ts';
import { createD1, createR2, type D1Hooks } from '../helpers/d1-r2-fixtures.ts';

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
] as const;

function buildDbUpTo(maxMigrationIndexInclusive: number): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  for (let i = 0; i <= maxMigrationIndexInclusive; i++) {
    db.exec(readFileSync(path.join(MIGRATIONS_DIR, ALL_MIGRATIONS[i]), 'utf8'));
  }
  return db;
}

describe('R36 Data Integrity, Fail-Closed Migrations & Provenance', () => {
  // -------------------------------------------------------------------------
  // 1. P0 R35-F01: Inventory CAS Failure -> Zero Phantom Ledger Row + Lifecycle
  // -------------------------------------------------------------------------
  it('R36-F01A: failed CAS race writes ZERO phantom ledger rows and subsequent replay cannot claim fake success', async () => {
    const sqlite = buildDbUpTo(8); // 0001..0009
    sqlite
      .prepare(
        "INSERT INTO inventory (id,sku,product_name,stock_quantity,reserved_quantity,min_stock_alert,cost_price,selling_price,updated_at) VALUES ('local_inv','LOCAL_SKU','Local item',5,0,2,100,200,?)"
      )
      .run(Date.now());

    const real = createD1(sqlite);
    let concurrentInjected = false;
    const racingDb = {
      ...real,
      prepare(sql: string) {
        const stmt = real.prepare(sql);
        if (!/SELECT \* FROM inventory WHERE sku = \? LIMIT 1/i.test(sql)) return stmt;
        return {
          ...stmt,
          bind(...params: unknown[]) {
            const bound = stmt.bind(...params);
            return {
              ...bound,
              async first() {
                const prior = await bound.first();
                if (!concurrentInjected) {
                  concurrentInjected = true;
                  sqlite
                    .prepare('UPDATE inventory SET reserved_quantity = 4, updated_at = updated_at + 1 WHERE sku = ?')
                    .run('LOCAL_SKU');
                }
                return prior;
              },
            };
          },
        };
      },
    } as any;

    const svc = new InventoryLedgerService();
    let rejected: any = null;
    try {
      await svc.adjustStockAtomic(racingDb, {
        sku: 'LOCAL_SKU',
        idempotencyKey: 'race_local_order_reserve_002',
        deltaPhysical: 0,
        deltaReserved: 4,
        movementType: 'RESERVE',
        operatorId: 'LOCAL_OWNER_TEST',
        orderSn: 'ORDER_B',
        shopId: 'SHOP_LOCAL',
      });
    } catch (e) {
      rejected = e;
    }

    assert.ok(rejected instanceof InventoryLedgerError, 'Must throw InventoryLedgerError on CAS failure');
    assert.equal(rejected.code, 'INSUFFICIENT_STOCK');
    assert.equal(concurrentInjected, true, 'Interleaving hook must have fired');

    const stock = sqlite.prepare("SELECT stock_quantity, reserved_quantity FROM inventory WHERE sku = 'LOCAL_SKU'").get() as any;
    assert.deepEqual({ stock_quantity: stock.stock_quantity, reserved_quantity: stock.reserved_quantity }, { stock_quantity: 5, reserved_quantity: 4 });

    const phantomRows = sqlite
      .prepare("SELECT * FROM stock_movements_ledger WHERE idempotency_key = 'race_local_order_reserve_002'")
      .all();
    assert.equal(phantomRows.length, 0, 'ZERO phantom ledger rows may exist after rejected CAS');

    // Replay with exact same idempotencyKey MUST STILL reject with INSUFFICIENT_STOCK (cannot fake replay success)
    await assert.rejects(
      async () => {
        await svc.adjustStockAtomic(createD1(sqlite), {
          sku: 'LOCAL_SKU',
          idempotencyKey: 'race_local_order_reserve_002',
          deltaPhysical: 0,
          deltaReserved: 4,
          movementType: 'RESERVE',
          operatorId: 'LOCAL_OWNER_TEST',
          orderSn: 'ORDER_B',
          shopId: 'SHOP_LOCAL',
        });
      },
      (err: any) => err instanceof InventoryLedgerError && err.code === 'INSUFFICIENT_STOCK'
    );

    sqlite.close();
  });

  it('R36-F01B: concurrent last-item reserve, ambiguous post-commit timeout replay, ratio mapping & full order lifecycle', async () => {
    const sqlite = buildDbUpTo(8);
    const now = Date.now();
    sqlite
      .prepare(
        "INSERT INTO inventory (id,sku,product_name,stock_quantity,reserved_quantity,min_stock_alert,cost_price,selling_price,updated_at) VALUES ('inv_last','SKU-MASTER-1','Master Item',3,0,1,50000,120000,?)"
      )
      .run(now);

    const hooks: D1Hooks = { failBatch: false };
    const rawDb = createD1(sqlite, hooks);
    let batchChain = Promise.resolve();
    const db = {
      ...rawDb,
      batch(stmts: any[]) {
        const next = batchChain.then(() => rawDb.batch(stmts));
        batchChain = next.catch(() => {});
        return next;
      },
    } as any;
    const mappingSvc = new SkuMappingService();
    const svc = new InventoryLedgerService(mappingSvc);

    await mappingSvc.upsertMapping(db, {
      tenantId: 'default',
      masterSku: 'SKU-MASTER-1',
      shopId: 'shop-1',
      channel: 'shopee',
      externalItemId: 'ext-item-1',
      externalSku: 'PACK-2X',
      ratio: 2,
    });

    // Two competing reservations via PACK-2X (each needs 2 physical units out of 3 total): only 1 may win!
    const [r1, r2] = await Promise.allSettled([
      svc.reserveStockForOrder(db, {
        channel: 'shopee',
        shopId: 'shop-1',
        orderSn: 'ORD-CONC-1',
        items: [{ sku: 'PACK-2X', quantity: 1 }],
        operatorId: 'op-1',
      }),
      svc.reserveStockForOrder(db, {
        channel: 'shopee',
        shopId: 'shop-1',
        orderSn: 'ORD-CONC-2',
        items: [{ sku: 'PACK-2X', quantity: 1 }],
        operatorId: 'op-2',
      }),
    ]);

    const wins = [r1, r2].filter((r) => r.status === 'fulfilled');
    const losses = [r1, r2].filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    assert.equal(wins.length, 1, 'Exactly one competing last-item reservation must succeed');
    assert.equal(losses.length, 1, 'Exactly one competing last-item reservation must reject');
    assert.equal((losses[0].reason as any)?.code, 'INSUFFICIENT_STOCK');

    let row = sqlite.prepare("SELECT stock_quantity, reserved_quantity FROM inventory WHERE sku = 'SKU-MASTER-1'").get() as any;
    assert.equal(row.stock_quantity, 3);
    assert.equal(row.reserved_quantity, 2);
    assert.equal(sqlite.prepare('SELECT COUNT(*) as cnt FROM stock_movements_ledger').get().cnt, 1);

    // Non-conflicting concurrent reserves (2 separate 1-unit orders against 10 units): both should succeed via CAS retry
    sqlite
      .prepare(
        "INSERT INTO inventory (id,sku,product_name,stock_quantity,reserved_quantity,min_stock_alert,cost_price,selling_price,updated_at) VALUES ('inv_many','SKU-CONC','Concurrent OK',10,0,1,10000,20000,?)"
      )
      .run(now);
    await Promise.all([
      svc.adjustStockAtomic(db, {
        sku: 'SKU-CONC',
        idempotencyKey: 'conc-ok-1',
        deltaReserved: 2,
        movementType: 'RESERVE',
      }),
      svc.adjustStockAtomic(db, {
        sku: 'SKU-CONC',
        idempotencyKey: 'conc-ok-2',
        deltaReserved: 3,
        movementType: 'RESERVE',
      }),
    ]);
    const concRow = sqlite.prepare("SELECT reserved_quantity FROM inventory WHERE sku = 'SKU-CONC'").get() as any;
    assert.equal(concRow.reserved_quantity, 5, 'Optimistic CAS retry must allow both non-conflicting concurrent reserves');

    // Ambiguous post-commit timeout followed by idempotent retry must replay cleanly without double deduction
    hooks.throwAfterCommitWhen = (sqls) => sqls.some((s) => s.includes('stock_movements_ledger'));
    await assert.rejects(
      async () => {
        await svc.adjustStockAtomic(db, {
          sku: 'SKU-CONC',
          idempotencyKey: 'ambig-timeout-1',
          deltaReserved: 1,
          movementType: 'RESERVE',
        });
      },
      /simulated D1 timeout after commit/
    );
    hooks.throwAfterCommitWhen = undefined;
    const replay = await svc.adjustStockAtomic(db, {
      sku: 'SKU-CONC',
      idempotencyKey: 'ambig-timeout-1',
      deltaReserved: 1,
      movementType: 'RESERVE',
    });
    assert.equal(replay.replayed, true, 'Retry after committed timeout must detect existing ledger row and replay idempotently');
    assert.equal((sqlite.prepare("SELECT reserved_quantity FROM inventory WHERE sku = 'SKU-CONC'").get() as any).reserved_quantity, 6);

    // Fulfill + return restock on winning order
    const winnerSn = r1.status === 'fulfilled' ? 'ORD-CONC-1' : 'ORD-CONC-2';
    await svc.commitOrderFulfillment(db, {
      channel: 'shopee',
      shopId: 'shop-1',
      orderSn: winnerSn,
      items: [{ sku: 'PACK-2X', quantity: 1 }],
      operatorId: 'packer',
    });
    row = sqlite.prepare("SELECT stock_quantity, reserved_quantity FROM inventory WHERE sku = 'SKU-MASTER-1'").get() as any;
    assert.deepEqual({ s: row.stock_quantity, r: row.reserved_quantity }, { s: 1, r: 0 });

    await svc.restockReturnedOrder(db, {
      channel: 'shopee',
      shopId: 'shop-1',
      orderSn: winnerSn,
      items: [{ sku: 'PACK-2X', quantity: 1 }],
      operatorId: 'returns',
    });
    row = sqlite.prepare("SELECT stock_quantity, reserved_quantity FROM inventory WHERE sku = 'SKU-MASTER-1'").get() as any;
    assert.deepEqual({ s: row.stock_quantity, r: row.reserved_quantity }, { s: 3, r: 0 });

    sqlite.close();
  });

  // -------------------------------------------------------------------------
  // 2. P0 R35-F02: Pre-0009 Stock Write Fail-Closed & Pre-0008 No Runtime DDL
  // -------------------------------------------------------------------------
  it('R36-F02A: pre-0009 database fails closed with MIGRATION_0009_REQUIRED on all stock mutations', async () => {
    const sqlite = buildDbUpTo(7); // 0001..0008 only (NO 0009)
    sqlite
      .prepare(
        "INSERT INTO inventory (id,sku,product_name,stock_quantity,reserved_quantity,min_stock_alert,cost_price,selling_price,updated_at) VALUES ('id','LOCAL_SKU','Local',10,0,2,10,20,?)"
      )
      .run(Date.now());
    const db = createD1(sqlite);
    const svc = new InventoryLedgerService();

    await assert.rejects(
      async () => {
        await svc.adjustStockAtomic(db, {
          sku: 'LOCAL_SKU',
          idempotencyKey: 'UNMIGRATED_TEST_EDIT',
          deltaPhysical: 5,
          deltaReserved: 0,
          movementType: 'MANUAL_EDIT',
          operatorId: 'LOCAL_USER',
        });
      },
      (err: any) => err instanceof InventoryLedgerError && err.code === 'MIGRATION_0009_REQUIRED' && err.httpStatus === 503
    );

    await assert.rejects(
      async () => {
        await svc.reserveStockForOrder(db, {
          channel: 'shopee',
          shopId: 'shop-1',
          orderSn: 'ORD-PRE0009',
          items: [{ sku: 'LOCAL_SKU', quantity: 2 }],
          operatorId: 'system',
        });
      },
      (err: any) => err instanceof InventoryLedgerError && err.code === 'MIGRATION_0009_REQUIRED'
    );

    const row = sqlite.prepare("SELECT stock_quantity, reserved_quantity FROM inventory WHERE sku = 'LOCAL_SKU'").get() as any;
    assert.equal(row.stock_quantity, 10, 'Stock must remain completely untouched without 0009');
    assert.equal(row.reserved_quantity, 0);
    assert.equal(
      Boolean(sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='stock_movements_ledger'").get()),
      false
    );

    sqlite.close();
  });

  it('R36-F02B: pre-0008 webhook fails closed with HTTP 503 MIGRATION_0008_REQUIRED and creates ZERO runtime DDL', async () => {
    const sqlite = buildDbUpTo(6); // 0001..0007 ONLY (NO 0008)
    const masterKey = 'r36-master-encryption-key-32-chars!';
    const appKey = 'LZD_KEY_36';
    const secret = 'LZD_SEC_36';
    const shopId = 'LZD_SHOP_36';
    const enc = await encryptSecret(secret, masterKey);
    sqlite
      .prepare(
        "INSERT INTO shops(id,channel,shop_id,shop_name,partner_id,partner_key,app_category,auth_status,created_at,updated_at) VALUES(?,?,?,?,?,?,'inhouse','ACTIVE',?,?)"
      )
      .run('s_lzd_36', 'lazada', shopId, 'Lazada 36', appKey, enc, Date.now(), Date.now());

    const r2 = createR2();
    const env = {
      DB: createD1(sqlite),
      BUCKET: r2.bucket,
      EVIDENCE_BUCKET: r2.bucket,
      OMIHUB_JWT_SECRET: 'r36-jwt-secret-32-chars-minimum!!',
      OMIHUB_MASTER_ENCRYPTION_KEY: masterKey,
      OMIHUB_ENFORCE_AUTH: 'true',
      ENVIRONMENT: 'production',
    } as any;

    const raw = JSON.stringify({
      seller_id: shopId,
      message_type: 0,
      data: { trade_order_id: 'SN-PRE-0008', order_status: 'shipped', status_update_time: 1800000200, price: 300000 },
    });
    const sig = crypto.createHmac('sha256', secret).update(appKey + raw).digest('hex').toUpperCase();
    const res = await app.fetch(
      new Request('https://omihub.api/api/webhooks/lazada', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: sig },
        body: raw,
      }),
      env
    );

    assert.equal(res.status, 503, 'Pre-0008 webhook MUST fail closed with 503');
    const json = (await res.json()) as any;
    assert.equal(json.success, false);
    assert.equal(json.error?.code, 'MIGRATION_0008_REQUIRED');
    assert.equal(r2.store.size, 0, 'Pre-0008 rejection must write ZERO R2 objects');
    assert.equal(sqlite.prepare('SELECT COUNT(*) as cnt FROM orders').get().cnt, 0);
    assert.equal(
      Boolean(sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='order_event_cursors'").get()),
      false,
      'Runtime webhook path MUST NOT create order_event_cursors via hidden DDL'
    );
    assert.equal(
      Boolean(sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='order_event_ledger'").get()),
      false,
      'Runtime webhook path MUST NOT create order_event_ledger via hidden DDL'
    );

    // Apply 0008 now -> exact same DB wrapper re-checks readiness cleanly and processes webhook + blocks older stale push
    sqlite.exec(readFileSync(path.join(MIGRATIONS_DIR, '0008_order_event_sequencing.sql'), 'utf8'));
    const okRes = await app.fetch(
      new Request('https://omihub.api/api/webhooks/lazada', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: sig },
        body: raw,
      }),
      env
    );
    assert.equal(okRes.status, 200);
    assert.equal((sqlite.prepare("SELECT status FROM orders WHERE order_sn = 'SN-PRE-0008'").get() as any).status, 'SHIPPED');

    sqlite.close();
  });

  // -------------------------------------------------------------------------
  // 3. P1 R35-F03: Bulk Confirmation, Preview Token, Scope & All-or-Nothing Batch
  // -------------------------------------------------------------------------
  it('R36-F03: rejects confirmed:false at service AND HTTP routes, enforces previewToken, RBAC/shop scope, and atomic all-or-nothing rollback', async () => {
    const sqlite = buildDbUpTo(8);
    const now = Date.now();
    sqlite
      .prepare(
        "INSERT INTO inventory (id,sku,product_name,stock_quantity,reserved_quantity,min_stock_alert,cost_price,selling_price,updated_at) VALUES ('inv1','LOCAL_SKU','Item 1',10,0,2,10,20,?), ('inv2','LOW_SKU','Item 2',2,0,2,10,20,?)"
      )
      .run(now, now);
    const d1 = createD1(sqlite);
    const mappingSvc = new SkuMappingService();
    await mappingSvc.upsertMapping(d1, {
      tenantId: 'default',
      masterSku: 'LOCAL_SKU',
      shopId: 'shopA',
      channel: 'shopee',
      externalItemId: 'ext-1',
      externalSku: 'LOCAL_SKU',
      ratio: 1,
    });

    const ledger = new InventoryLedgerService(mappingSvc);

    // 1. Direct service confirmed:false MUST throw
    await assert.rejects(
      async () => {
        await ledger.applyBulkAdjust(d1, {
          operatorId: 'LOCAL_TEST_ADMIN',
          confirmed: false,
          items: [{ sku: 'LOCAL_SKU', deltaStock: 5 }],
          batchId: 'LOCAL_UNCONFIRMED_BULK',
        });
      },
      (err: any) => err instanceof InventoryLedgerError && err.code === 'CONFIRMATION_REQUIRED'
    );
    assert.equal((sqlite.prepare("SELECT stock_quantity FROM inventory WHERE sku = 'LOCAL_SKU'").get() as any).stock_quantity, 10);
    assert.equal(sqlite.prepare('SELECT COUNT(*) as cnt FROM stock_movements_ledger').get().cnt, 0);

    // 2. HTTP app routes (/bulk-update/apply AND /bulk-adjust/apply) with role/shop RBAC
    const hono = new Hono<{ Bindings: any; Variables: any }>();
    hono.use('*', async (c, next) => {
      c.env = { DB: d1 };
      const hdrRole = (c.req.header('x-test-role') || 'ADMIN') as any;
      const hdrShops = (c.req.header('x-test-shops') || '*').split(',');
      c.set('staffClaims', {
        sub: 'staff-1',
        role: hdrRole,
        allowedShopIds: hdrShops,
        tenantId: 'default',
      });
      return next();
    });
    hono.route(
      '/api/v1/inventory',
      createInventoryRoutes({
        ledgerService: ledger,
        skuMappingService: mappingSvc,
        enforceRbac: (c, opts) => {
          const claims = c.get('staffClaims')!;
          if (opts.allowedRoles && !opts.allowedRoles.includes(claims.role)) {
            throw Object.assign(new Error('FORBIDDEN_ROLE'), { isForbidden: true });
          }
          if (opts.shopId && !claims.allowedShopIds.includes('*') && !claims.allowedShopIds.includes(opts.shopId)) {
            throw Object.assign(new Error('FORBIDDEN_SHOP'), { isForbidden: true });
          }
        },
        isForbiddenError: (err: any) => Boolean(err?.isForbidden),
      })
    );

    // 2A. Route confirmed:false -> 400
    for (const endpoint of ['/api/v1/inventory/bulk-update/apply', '/api/v1/inventory/bulk-adjust/apply']) {
      const rUnconf = await hono.request(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmed: false, items: [{ sku: 'LOCAL_SKU', deltaStock: 5 }] }),
      });
      assert.equal(rUnconf.status, 400);
    }

    // 2B. Non-admin role -> 403
    const rPacker = await hono.request('/api/v1/inventory/bulk-update/apply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-role': 'OPERATOR' },
      body: JSON.stringify({ confirmed: true, previewToken: 'tok', items: [{ sku: 'LOCAL_SKU', deltaStock: 5 }] }),
    });
    assert.equal(rPacker.status, 403);

    // 2C. Cross-shop owner attempt -> 403 SHOP_ACCESS_DENIED
    const rCrossShop = await hono.request('/api/v1/inventory/bulk-update/apply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-role': 'WAREHOUSE_LEAD', 'x-test-shops': 'shopB' },
      body: JSON.stringify({ confirmed: true, previewToken: 'tok', items: [{ sku: 'LOCAL_SKU', deltaStock: 5 }] }),
    });
    assert.equal(rCrossShop.status, 403);

    // 2D. Mid-batch multi-SKU failure -> ZERO partial writes (LOCAL_SKU stays 10, LOW_SKU stays 2)
    sqlite.prepare("UPDATE inventory SET stock_quantity = 10 WHERE sku = 'LOW_SKU'").run();
    const prevMidFail = await ledger.previewBulkAdjust(d1, {
      items: [
        { sku: 'LOCAL_SKU', deltaStock: 5 },
        { sku: 'LOW_SKU', deltaStock: -10 },
      ],
    });
    assert.equal(prevMidFail.valid, true);
    assert.ok(prevMidFail.previewToken);
    sqlite.prepare("UPDATE inventory SET stock_quantity = 2 WHERE sku = 'LOW_SKU'").run();

    await assert.rejects(
      async () => {
        await ledger.applyBulkAdjust(d1, {
          operatorId: 'admin',
          confirmed: true,
          previewToken: prevMidFail.previewToken,
          batchId: 'partial_fail_batch',
          items: [
            { sku: 'LOCAL_SKU', deltaStock: 5 },
            { sku: 'LOW_SKU', deltaStock: -10 }, // invalid negative
          ],
        });
      },
      (err: any) => err instanceof InventoryLedgerError && err.code === 'INSUFFICIENT_STOCK'
    );
    assert.equal((sqlite.prepare("SELECT stock_quantity FROM inventory WHERE sku = 'LOCAL_SKU'").get() as any).stock_quantity, 10);
    assert.equal((sqlite.prepare("SELECT stock_quantity FROM inventory WHERE sku = 'LOW_SKU'").get() as any).stock_quantity, 2);
    assert.equal(sqlite.prepare('SELECT COUNT(*) as cnt FROM stock_movements_ledger').get().cnt, 0);

    // 2E. Happy path: Preview -> Confirmed Apply with matching previewToken -> Rollback
    const prevRes = await hono.request('/api/v1/inventory/bulk-adjust/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: [{ sku: 'LOCAL_SKU', deltaStock: 5 }] }),
    });
    assert.equal(prevRes.status, 200);
    const prevJson = (await prevRes.json()) as any;
    assert.ok(prevJson.data.previewToken);

    // Tampered token rejected
    const badTokRes = await hono.request('/api/v1/inventory/bulk-adjust/apply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        confirmed: true,
        previewToken: 'stale-or-wrong-token',
        items: [{ sku: 'LOCAL_SKU', deltaStock: 5 }],
      }),
    });
    assert.equal(badTokRes.status, 409);

    const applyRes = await hono.request('/api/v1/inventory/bulk-adjust/apply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        confirmed: true,
        previewToken: prevJson.data.previewToken,
        batchId: 'confirmed_batch_36',
        items: [{ sku: 'LOCAL_SKU', deltaStock: 5 }],
      }),
    });
    assert.equal(applyRes.status, 200);
    assert.equal((sqlite.prepare("SELECT stock_quantity FROM inventory WHERE sku = 'LOCAL_SKU'").get() as any).stock_quantity, 15);

    const rbRes = await hono.request('/api/v1/inventory/bulk-adjust/rollback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ batchId: 'confirmed_batch_36' }),
    });
    assert.equal(rbRes.status, 200);
    assert.equal((sqlite.prepare("SELECT stock_quantity FROM inventory WHERE sku = 'LOCAL_SKU'").get() as any).stock_quantity, 10);

    sqlite.close();
  });

  it('R37-F01: direct-service applyBulkAdjust strictly requires live-preview-bound previewToken without opt-in bypass', async () => {
    const sqlite = buildDbUpTo(8);
    const now = Date.now();
    sqlite
      .prepare(
        "INSERT INTO inventory (id,sku,product_name,stock_quantity,reserved_quantity,min_stock_alert,cost_price,selling_price,updated_at) VALUES ('inv_r37_1','TEST_ONLY_SKU','R37 Item 1',10,0,2,10000,25000,?), ('inv_r37_2','SKU_PRICE_37','R37 Price Item',20,0,2,15000,30000,?)"
      )
      .run(now, now);
    const d1 = createD1(sqlite);
    const mappingSvc = new SkuMappingService();
    await mappingSvc.upsertMapping(d1, {
      tenantId: 'default',
      masterSku: 'TEST_ONLY_SKU',
      shopId: 'shopA',
      channel: 'shopee',
      externalItemId: 'ext-r37-1',
      externalSku: 'TEST_ONLY_SKU',
      ratio: 1,
    });
    const ledger = new InventoryLedgerService(mappingSvc);

    // 1. Exact GPT-6 R36 direct-service repro (no previewToken) MUST fail closed with 400 PREVIEW_TOKEN_REQUIRED & zero DB writes
    await assert.rejects(
      () =>
        ledger.applyBulkAdjust(d1, {
          confirmed: true,
          items: [{ sku: 'TEST_ONLY_SKU', deltaStock: 1 }],
          operatorId: 'TEST_ONLY',
        }),
      (err: any) => err instanceof InventoryLedgerError && err.code === 'PREVIEW_TOKEN_REQUIRED' && err.httpStatus === 400
    );
    assert.equal((sqlite.prepare("SELECT stock_quantity FROM inventory WHERE sku = 'TEST_ONLY_SKU'").get() as any).stock_quantity, 10);
    assert.equal(sqlite.prepare('SELECT COUNT(*) as cnt FROM stock_movements_ledger').get().cnt, 0);

    // 2. Opt-out requirePreviewToken:false, whitespace, and non-string tokens all fail with 400 PREVIEW_TOKEN_REQUIRED & zero DB writes
    for (const payload of [
      { confirmed: true, requirePreviewToken: false, items: [{ sku: 'TEST_ONLY_SKU', deltaStock: 1 }], operatorId: 'TEST_ONLY' },
      { confirmed: true, requirePreviewToken: false, previewToken: '', items: [{ sku: 'TEST_ONLY_SKU', deltaStock: 1 }], operatorId: 'TEST_ONLY' },
      { confirmed: true, previewToken: '   \t ', items: [{ sku: 'TEST_ONLY_SKU', deltaStock: 1 }], operatorId: 'TEST_ONLY' },
      { confirmed: true, previewToken: null, items: [{ sku: 'TEST_ONLY_SKU', deltaStock: 1 }], operatorId: 'TEST_ONLY' },
      { confirmed: true, previewToken: 12345, items: [{ sku: 'TEST_ONLY_SKU', deltaStock: 1 }], operatorId: 'TEST_ONLY' },
      { confirmed: true, previewToken: { token: 'blkprev_fake' }, items: [{ sku: 'TEST_ONLY_SKU', deltaStock: 1 }], operatorId: 'TEST_ONLY' },
    ]) {
      await assert.rejects(
        () => ledger.applyBulkAdjust(d1, payload),
        (err: any) => err instanceof InventoryLedgerError && err.code === 'PREVIEW_TOKEN_REQUIRED' && err.httpStatus === 400
      );
    }
    assert.equal((sqlite.prepare("SELECT stock_quantity FROM inventory WHERE sku = 'TEST_ONLY_SKU'").get() as any).stock_quantity, 10);
    assert.equal(sqlite.prepare('SELECT COUNT(*) as cnt FROM stock_movements_ledger').get().cnt, 0);

    // 3. Duplicate SKU rejected with 400 INVALID_INPUT (both items & skus modes)
    await assert.rejects(
      () =>
        ledger.applyBulkAdjust(d1, {
          confirmed: true,
          previewToken: 'blkprev_dup',
          items: [
            { sku: 'TEST_ONLY_SKU', deltaStock: 1 },
            { sku: 'TEST_ONLY_SKU', deltaStock: 2 },
          ],
          operatorId: 'TEST_ONLY',
        }),
      (err: any) => err instanceof InventoryLedgerError && err.code === 'INVALID_INPUT' && err.httpStatus === 400
    );
    await assert.rejects(
      () =>
        ledger.applyBulkAdjust(d1, {
          confirmed: true,
          previewToken: 'blkprev_dup',
          skus: ['TEST_ONLY_SKU', 'TEST_ONLY_SKU'],
          attribute: 'stock',
          operator: 'ADD',
          value: 1,
          operatorId: 'TEST_ONLY',
        }),
      (err: any) => err instanceof InventoryLedgerError && err.code === 'INVALID_INPUT' && err.httpStatus === 400
    );

    // 4. Tampered & stale post-concurrent-mutation previewTokens rejected with 409 PREVIEW_TOKEN_MISMATCH & zero bulk writes
    await assert.rejects(
      () =>
        ledger.applyBulkAdjust(d1, {
          confirmed: true,
          previewToken: 'blkprev_tampered_r37_0000',
          items: [{ sku: 'TEST_ONLY_SKU', deltaStock: 2 }],
          operatorId: 'TEST_ONLY',
        }),
      (err: any) => err instanceof InventoryLedgerError && err.code === 'PREVIEW_TOKEN_MISMATCH' && err.httpStatus === 409
    );

    const prevBeforeConc = await ledger.previewBulkAdjust(d1, {
      items: [{ sku: 'TEST_ONLY_SKU', deltaStock: 2 }],
    });
    assert.equal(prevBeforeConc.valid, true);
    assert.ok(prevBeforeConc.previewToken);

    await ledger.adjustStockAtomic(d1, {
      sku: 'TEST_ONLY_SKU',
      idempotencyKey: 'r37_conc_mutation_1',
      deltaPhysical: 3,
      movementType: 'MANUAL_EDIT',
      operatorId: 'concurrent-staff',
    });
    assert.equal((sqlite.prepare("SELECT stock_quantity FROM inventory WHERE sku = 'TEST_ONLY_SKU'").get() as any).stock_quantity, 13);

    await assert.rejects(
      () =>
        ledger.applyBulkAdjust(d1, {
          confirmed: true,
          previewToken: prevBeforeConc.previewToken,
          items: [{ sku: 'TEST_ONLY_SKU', deltaStock: 2 }],
          operatorId: 'TEST_ONLY',
        }),
      (err: any) => err instanceof InventoryLedgerError && err.code === 'PREVIEW_TOKEN_MISMATCH' && err.httpStatus === 409
    );
    assert.equal((sqlite.prepare("SELECT stock_quantity FROM inventory WHERE sku = 'TEST_ONLY_SKU'").get() as any).stock_quantity, 13);
    assert.equal(
      sqlite.prepare("SELECT COUNT(*) as cnt FROM stock_movements_ledger WHERE movement_type = 'BULK_ADJUST'").get().cnt,
      0
    );

    // 5. Cross-shop direct service call (scopeShopIds: ['shopB']) rejected with 403 & zero writes
    const prevShopA = await ledger.previewBulkAdjust(d1, {
      items: [{ sku: 'TEST_ONLY_SKU', deltaStock: 2 }],
    });
    assert.equal(prevShopA.valid, true);
    await assert.rejects(
      () =>
        ledger.applyBulkAdjust(d1, {
          confirmed: true,
          previewToken: prevShopA.previewToken,
          scopeShopIds: ['shopB'],
          items: [{ sku: 'TEST_ONLY_SKU', deltaStock: 2 }],
          operatorId: 'cross-shop-caller',
        }),
      (err: any) => err instanceof InventoryLedgerError && err.code === 'SHOP_ACCESS_DENIED' && err.httpStatus === 403
    );
    assert.equal((sqlite.prepare("SELECT stock_quantity FROM inventory WHERE sku = 'TEST_ONLY_SKU'").get() as any).stock_quantity, 13);
    assert.equal(
      sqlite.prepare("SELECT COUNT(*) as cnt FROM stock_movements_ledger WHERE movement_type = 'BULK_ADJUST'").get().cnt,
      0
    );

    // 6a. Valid direct-service preview -> apply (items mode), matching replay, mismatched-token replay (409), and rollback
    const prevItems = await ledger.previewBulkAdjust(d1, {
      shopId: 'shopA',
      scopeShopIds: ['shopA'],
      items: [{ sku: 'TEST_ONLY_SKU', deltaStock: 4 }],
    });
    assert.equal(prevItems.valid, true);
    const itemsApply = await ledger.applyBulkAdjust(d1, {
      confirmed: true,
      previewToken: prevItems.previewToken,
      batchId: 'r37_batch_items',
      shopId: 'shopA',
      scopeShopIds: ['shopA'],
      items: [{ sku: 'TEST_ONLY_SKU', deltaStock: 4 }],
      operatorId: 'staff-r37',
    });
    assert.equal(itemsApply.updatedCount, 1);
    assert.equal(itemsApply.replayed, undefined);
    assert.equal((sqlite.prepare("SELECT stock_quantity FROM inventory WHERE sku = 'TEST_ONLY_SKU'").get() as any).stock_quantity, 17);

    const itemsReplay = await ledger.applyBulkAdjust(d1, {
      confirmed: true,
      previewToken: prevItems.previewToken,
      batchId: 'r37_batch_items',
      shopId: 'shopA',
      scopeShopIds: ['shopA'],
      items: [{ sku: 'TEST_ONLY_SKU', deltaStock: 4 }],
      operatorId: 'staff-r37',
    });
    assert.equal(itemsReplay.replayed, true);
    assert.equal(itemsReplay.updatedCount, 1);
    assert.equal((sqlite.prepare("SELECT stock_quantity FROM inventory WHERE sku = 'TEST_ONLY_SKU'").get() as any).stock_quantity, 17);

    await assert.rejects(
      () =>
        ledger.applyBulkAdjust(d1, {
          confirmed: true,
          previewToken: 'blkprev_mismatched_replay',
          batchId: 'r37_batch_items',
          shopId: 'shopA',
          scopeShopIds: ['shopA'],
          items: [{ sku: 'TEST_ONLY_SKU', deltaStock: 4 }],
          operatorId: 'staff-r37',
        }),
      (err: any) => err instanceof InventoryLedgerError && err.code === 'PREVIEW_TOKEN_MISMATCH' && err.httpStatus === 409
    );

    const rbItems = await ledger.rollbackBulkAdjust(d1, 'r37_batch_items', 'staff-r37', {
      shopId: 'shopA',
      scopeShopIds: ['shopA'],
    });
    assert.equal(rbItems.rolledBackCount, 1);
    assert.equal((sqlite.prepare("SELECT stock_quantity FROM inventory WHERE sku = 'TEST_ONLY_SKU'").get() as any).stock_quantity, 13);

    // 6b. Valid direct-service preview -> apply (skus stock mode), matching replay, mismatched-token replay (409), and rollback
    const prevSkus = await ledger.previewBulkAdjust(d1, {
      skus: ['TEST_ONLY_SKU'],
      attribute: 'stock',
      operator: 'ADD',
      value: 5,
    });
    assert.equal(prevSkus.valid, true);
    const skusApply = await ledger.applyBulkAdjust(d1, {
      confirmed: true,
      previewToken: prevSkus.previewToken,
      batchId: 'r37_batch_skus',
      skus: ['TEST_ONLY_SKU'],
      attribute: 'stock',
      operator: 'ADD',
      value: 5,
      operatorId: 'staff-r37',
    });
    assert.equal(skusApply.updatedCount, 1);
    assert.equal((sqlite.prepare("SELECT stock_quantity FROM inventory WHERE sku = 'TEST_ONLY_SKU'").get() as any).stock_quantity, 18);

    const skusReplay = await ledger.applyBulkAdjust(d1, {
      confirmed: true,
      previewToken: prevSkus.previewToken,
      batchId: 'r37_batch_skus',
      skus: ['TEST_ONLY_SKU'],
      attribute: 'stock',
      operator: 'ADD',
      value: 5,
      operatorId: 'staff-r37',
    });
    assert.equal(skusReplay.replayed, true);

    await assert.rejects(
      () =>
        ledger.applyBulkAdjust(d1, {
          confirmed: true,
          previewToken: 'blkprev_mismatched_skus_replay',
          batchId: 'r37_batch_skus',
          skus: ['TEST_ONLY_SKU'],
          attribute: 'stock',
          operator: 'ADD',
          value: 5,
          operatorId: 'staff-r37',
        }),
      (err: any) => err instanceof InventoryLedgerError && err.code === 'PREVIEW_TOKEN_MISMATCH' && err.httpStatus === 409
    );

    const rbSkus = await ledger.rollbackBulkAdjust(d1, 'r37_batch_skus', 'staff-r37');
    assert.equal(rbSkus.rolledBackCount, 1);
    assert.equal((sqlite.prepare("SELECT stock_quantity FROM inventory WHERE sku = 'TEST_ONLY_SKU'").get() as any).stock_quantity, 13);

    // 6c. skus mode price adjustment enforces previewToken too
    await assert.rejects(
      () =>
        ledger.applyBulkAdjust(d1, {
          confirmed: true,
          skus: ['SKU_PRICE_37'],
          attribute: 'selling_price',
          operator: 'ADD',
          value: 5000,
          operatorId: 'staff-r37',
        }),
      (err: any) => err instanceof InventoryLedgerError && err.code === 'PREVIEW_TOKEN_REQUIRED' && err.httpStatus === 400
    );
    const prevPrice = await ledger.previewBulkAdjust(d1, {
      skus: ['SKU_PRICE_37'],
      attribute: 'selling_price',
      operator: 'ADD',
      value: 5000,
    });
    assert.equal(prevPrice.valid, true);
    const priceApply = await ledger.applyBulkAdjust(d1, {
      confirmed: true,
      previewToken: prevPrice.previewToken,
      skus: ['SKU_PRICE_37'],
      attribute: 'selling_price',
      operator: 'ADD',
      value: 5000,
      operatorId: 'staff-r37',
    });
    assert.equal(priceApply.updatedCount, 1);
    assert.equal((sqlite.prepare("SELECT selling_price FROM inventory WHERE sku = 'SKU_PRICE_37'").get() as any).selling_price, 35000);

    sqlite.close();
  });

  // -------------------------------------------------------------------------
  // 4. P1 R35-F04A & F04B: TikTok Profile Isolation & Honest Seller Proof
  // -------------------------------------------------------------------------
  it('R36-F04A: distinct shop IDs never collide on Chrome profileDir or server profileKey and reject overrides', () => {
    const ids = [
      'shop.a',
      'shop_a',
      'ShopA',
      'shopa',
      'longprefix_' + 'a'.repeat(72) + '1',
      'longprefix_' + 'a'.repeat(72) + '2',
    ];
    const sanitized = ids.map((id) => serverSanitizeShopId(id));
    const helperSanitized = ids.map((id) => helperSanitizeShopId(id));
    const keys = ids.map((id) => deriveProfileKey(id));
    const dirs = ids.map((id) => resolveIsolatedProfileDir(id));

    assert.deepEqual(sanitized, helperSanitized);
    assert.equal(new Set(sanitized).size, ids.length, 'Every distinct shopId must have a unique sanitized dir name');
    assert.equal(new Set(keys).size, ids.length, 'Every distinct shopId must have a unique profileKey');
    assert.equal(new Set(dirs).size, ids.length, 'Every distinct shopId must have a unique Chrome user-data-dir');

    assert.throws(() => resolveIsolatedProfileDir('../escape'));
    assert.throws(() => resolveIsolatedProfileDir('shop1', 'C:\\Users\\Admin\\AppData\\Local\\Google\\Chrome\\User Data'));
    const spec = buildManualLoginLaunchSpec('shop.a');
    assert.ok(spec.profileDir.includes('shop_a__'));
  });

  it('R36-F04B: bare heartbeat cannot fake CONNECTED_VERIFIED; enforces HMAC, seller identity proof, reauth stickiness, and sync honesty', async () => {
    const sqlite = buildDbUpTo(8);
    const now = Date.now();
    sqlite
      .prepare(
        "INSERT INTO shops(id,channel,shop_id,shop_name,created_at,updated_at) VALUES ('tt_1','tiktok','SHOP_TT_1','TikTok 1',?,?), ('tt_2','tiktok','SHOP_TT_2','TikTok 2',?,?)"
      )
      .run(now, now, now, now);

    const d1 = createD1(sqlite);
    const r2 = createR2();
    const bridge = new TikTokBridgeService();
    const ingestion = new WebhookIngestionService();
    const secret = 'r36-tiktok-bridge-secret-32-chars-long!';

    const appBridge = new Hono<{ Bindings: any; Variables: any }>();
    appBridge.use('*', async (c, next) => {
      c.env = { DB: d1, BUCKET: r2.bucket, TIKTOK_BRIDGE_SECRET: secret };
      c.set('staffClaims', { sub: 'staff-1', role: 'ADMIN', allowedShopIds: ['*'], tenantId: 'default' });
      return next();
    });
    appBridge.route(
      '/api/v1/channels/tiktok/bridge',
      createTikTokBridgeRoutes({ bridgeService: bridge, ingestionService: ingestion, enforceRbac: () => {}, isForbiddenError: () => false })
    );
    appBridge.route(
      '/api/internal/tiktok-bridge',
      createTikTokInternalBridgeRoutes({ bridgeService: bridge, ingestionService: ingestion, bridgeSecret: secret })
    );

    // 1. Connect -> WAITING_USER_LOGIN
    const conn = await bridge.connect(d1, 'SHOP_TT_1', 'staff-1');
    assert.equal(conn.status, 'WAITING_USER_LOGIN');

    // 2. Staff JWT /heartbeat MUST be forbidden (403 STAFF_HEARTBEAT_FORBIDDEN)
    const staffHbRes = await appBridge.request('/api/v1/channels/tiktok/bridge/heartbeat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ shopId: 'SHOP_TT_1', hostLabel: 'STAFF_SPOOF' }),
    });
    assert.equal(staffHbRes.status, 403);

    // 3. Client override of profileDir / profileKey MUST be rejected (400)
    const overrideRes = await appBridge.request('/api/v1/channels/tiktok/bridge/connect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ shopId: 'SHOP_TT_1', profileDir: 'C:\\evil' }),
    });
    assert.equal(overrideRes.status, 400);

    // 4. Signed internal bare heartbeat (no seller proof) -> COLLECTOR_HEARTBEAT_ONLY, lastSuccessAt === null
    const nowS = Math.floor(Date.now() / 1000);
    const bareBody = JSON.stringify({ shopId: 'SHOP_TT_1', maskedAccountIdentity: 's***@example.com', hostLabel: 'WIN_PC' });
    const bareSig = signBridgeRequest({ secret, timestamp: String(nowS), nonce: 'n-bare-1', rawBody: bareBody });
    const bareHbRes = await appBridge.request('/api/internal/tiktok-bridge/heartbeat', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-omihub-bridge-signature': bareSig,
        'x-omihub-bridge-timestamp': String(nowS),
        'x-omihub-bridge-nonce': 'n-bare-1',
      },
      body: bareBody,
    });
    assert.equal(bareHbRes.status, 200);
    const bareJson = (await bareHbRes.json()) as any;
    assert.equal(bareJson.data.status, 'COLLECTOR_HEARTBEAT_ONLY');

    const verifyUnproven = await bridge.verifySession(d1, 'SHOP_TT_1');
    assert.equal(verifyUnproven.status, 'COLLECTOR_HEARTBEAT_ONLY');
    assert.equal(verifyUnproven.verified, false);
    const stAfterBare = await bridge.getStatus(d1, 'SHOP_TT_1');
    assert.equal(stAfterBare?.lastSuccessAt, null);

    // 5. syncReadOnly must NOT falsely claim dispatch/pull
    const syncHonest = await bridge.syncReadOnly(d1, 'SHOP_TT_1');
    assert.equal(syncHonest.requested, false);

    // 6. Forged shopId mismatch in proof -> 403 SHOP_IDENTITY_MISMATCH
    const mismatchBody = JSON.stringify({
      shopId: 'SHOP_TT_1',
      sellerVerificationProof: {
        proofType: 'SELLER_CENTER_SESSION_VERIFIED',
        verifiedShopId: 'SHOP_TT_2',
        verifiedSellerOrigin: 'https://seller-vn.tiktok.com',
        maskedAccountIdentity: 's***@example.com',
        verifiedAtEpochMs: Date.now(),
        proofDigest: 'a'.repeat(32),
      },
    });
    const mismatchSig = signBridgeRequest({ secret, timestamp: String(nowS), nonce: 'n-mis-1', rawBody: mismatchBody });
    const misRes = await appBridge.request('/api/internal/tiktok-bridge/heartbeat', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-omihub-bridge-signature': mismatchSig,
        'x-omihub-bridge-timestamp': String(nowS),
        'x-omihub-bridge-nonce': 'n-mis-1',
      },
      body: mismatchBody,
    });
    assert.equal(misRes.status, 403);

    // 7a. Self-attested SELLER_CENTER_SESSION_VERIFIED over HMAC collector MUST fail closed (403 VENDOR_ATTESTATION_REQUIRED)
    const selfAttestedBody = JSON.stringify({
      shopId: 'SHOP_TT_1',
      hostLabel: 'WIN_PC',
      sellerVerificationProof: {
        proofType: 'SELLER_CENTER_SESSION_VERIFIED',
        verifiedShopId: 'SHOP_TT_1',
        verifiedSellerOrigin: 'https://seller-vn.tiktok.com',
        maskedAccountIdentity: 'sh***@gmail.com',
        verifiedAtEpochMs: Date.now(),
        proofDigest: 'b'.repeat(32),
        collectorAuthenticated: true,
        vendorAttestedByServer: true,
      },
    });
    const selfAttestedSig = signBridgeRequest({ secret, timestamp: String(nowS), nonce: 'n-proof-self-1', rawBody: selfAttestedBody });
    const rejectedProofRes = await appBridge.request('/api/internal/tiktok-bridge/heartbeat', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-omihub-bridge-signature': selfAttestedSig,
        'x-omihub-bridge-timestamp': String(nowS),
        'x-omihub-bridge-nonce': 'n-proof-self-1',
      },
      body: selfAttestedBody,
    });
    assert.equal(rejectedProofRes.status, 403);
    assert.equal(((await rejectedProofRes.json()) as any).error?.code, 'VENDOR_ATTESTATION_REQUIRED');

    // 7b. Honest signed collector MANUAL_LOGIN_REPORTED_UNVERIFIED -> MANUAL_LOGIN_REPORTED_UNVERIFIED (verified=false)
    const manualBody = JSON.stringify({
      shopId: 'SHOP_TT_1',
      hostLabel: 'WIN_PC',
      sellerVerificationProof: {
        proofType: 'MANUAL_LOGIN_REPORTED_UNVERIFIED',
        verifiedShopId: 'SHOP_TT_1',
        verifiedSellerOrigin: 'https://seller-vn.tiktok.com',
        maskedAccountIdentity: 'sh***@gmail.com',
        verifiedAtEpochMs: Date.now(),
        proofDigest: 'b'.repeat(32),
      },
    });
    const manualSig = signBridgeRequest({ secret, timestamp: String(nowS), nonce: 'n-proof-1', rawBody: manualBody });
    const okReportRes = await appBridge.request('/api/internal/tiktok-bridge/heartbeat', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-omihub-bridge-signature': manualSig,
        'x-omihub-bridge-timestamp': String(nowS),
        'x-omihub-bridge-nonce': 'n-proof-1',
      },
      body: manualBody,
    });
    assert.equal(okReportRes.status, 200);
    assert.equal(((await okReportRes.json()) as any).data.status, 'MANUAL_LOGIN_REPORTED_UNVERIFIED');
    const verifiedRes = await bridge.verifySession(d1, 'SHOP_TT_1');
    assert.equal(verifiedRes.verified, false);
    assert.equal(verifiedRes.status, 'MANUAL_LOGIN_REPORTED_UNVERIFIED');
    assert.equal(verifiedRes.reason, 'VENDOR_ATTESTATION_UNAVAILABLE');

    // 8. Reauth sticky -> rejects subsequent snapshot with 409 SESSION_REAUTH_REQUIRED
    await bridge.requestReauth(d1, 'SHOP_TT_1', { requestedFrom: 'iphone_safari' });
    const snapBody = JSON.stringify({ shopId: 'SHOP_TT_1', orders: [{ orderSn: 'TT-REAUTH-1', status: 'READY_TO_SHIP', providerEventTimestamp: nowS }] });
    const snapSig = signBridgeRequest({ secret, timestamp: String(nowS), nonce: 'n-snap-1', rawBody: snapBody });
    const snapRes = await appBridge.request('/api/internal/tiktok-bridge/snapshot', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-omihub-bridge-signature': snapSig,
        'x-omihub-bridge-timestamp': String(nowS),
        'x-omihub-bridge-nonce': 'n-snap-1',
      },
      body: snapBody,
    });
    assert.equal(snapRes.status, 409);

    sqlite.close();
  });

  // -------------------------------------------------------------------------
  // 5. P1 Financial Settlement Provenance & D1 Local Metering
  // -------------------------------------------------------------------------
  it('R36-FIN: enforces settlement provenance for VERIFIED_SETTLED, preserves 45s cache, and pre-0009 read fallback', async () => {
    const sqlite = buildDbUpTo(8);
    const now = Date.now();
    sqlite.exec(`
      INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, created_at, updated_at)
      VALUES ('s1', 'shop-a', 'shopee', 'Shop A', 'ACTIVE', ${now}, ${now});
      INSERT INTO orders (id, order_sn, shop_id, channel, status, warehouse_status, total_amount, currency, created_at, updated_at)
      VALUES ('o1', 'SN-FIN-01', 'shop-a', 'shopee', 'DELIVERED', 'DA_GIAO_HANG', 250000, 'VND', ${now}, ${now});
    `);
    const d1 = createD1(sqlite);
    const analytics = new AnalyticsService();

    // 1. VERIFIED_SETTLED without sourceRef MUST FAIL (400 SETTLEMENT_PROVENANCE_REQUIRED)
    await assert.rejects(
      async () => {
        await analytics.upsertOrderFinancials(d1, {
          shopId: 'shop-a',
          orderSn: 'SN-FIN-01',
          settlementStatus: 'VERIFIED_SETTLED',
          gmvAmount: 250000,
          fixedFee: 10000,
          netPayout: 240000,
          sourceRef: null,
          settledAtEpochMs: now,
          operatorId: 'staff-1',
          scopeShopIds: null,
        });
      },
      (err: any) => err instanceof AnalyticsError && err.code === 'SETTLEMENT_PROVENANCE_REQUIRED'
    );

    // 2. VERIFIED_SETTLED without settledAtEpochMs MUST FAIL
    await assert.rejects(
      async () => {
        await analytics.upsertOrderFinancials(d1, {
          shopId: 'shop-a',
          orderSn: 'SN-FIN-01',
          settlementStatus: 'VERIFIED_SETTLED',
          gmvAmount: 250000,
          fixedFee: 10000,
          netPayout: 240000,
          sourceRef: 'shopee_payout:PAYOUT-20261122-01',
          settledAtEpochMs: null,
          operatorId: 'staff-1',
          scopeShopIds: null,
        });
      },
      (err: any) => err instanceof AnalyticsError && err.code === 'SETTLEMENT_PROVENANCE_REQUIRED'
    );

    // 3. Amount mismatch MUST FAIL (SETTLEMENT_AMOUNT_MISMATCH)
    await assert.rejects(
      async () => {
        await analytics.upsertOrderFinancials(d1, {
          shopId: 'shop-a',
          orderSn: 'SN-FIN-01',
          settlementStatus: 'VERIFIED_SETTLED',
          gmvAmount: 250000,
          fixedFee: 10000,
          netPayout: 245000, // doesn't match 250k - 10k = 240k
          sourceRef: 'shopee_payout:PAYOUT-20261122-01',
          settledAtEpochMs: now,
          operatorId: 'staff-1',
          scopeShopIds: null,
        });
      },
      (err: any) => err instanceof AnalyticsError && err.code === 'SETTLEMENT_AMOUNT_MISMATCH'
    );

    // 4. MANUALLY_ENTERED_UNVERIFIED accepted without sourceRef and NEVER badged VERIFIED_SETTLED
    await analytics.upsertOrderFinancials(d1, {
      shopId: 'shop-a',
      orderSn: 'SN-FIN-01',
      settlementStatus: 'MANUALLY_ENTERED_UNVERIFIED',
      gmvAmount: 250000,
      netPayout: 240000,
      operatorId: 'staff-1',
      scopeShopIds: null,
    });
    const manualOverview = await analytics.getSalesOverview(d1, { scopeShopIds: null, preset: 'today', now });
    assert.notEqual(manualOverview.settlementStatus, 'VERIFIED_SETTLED');
    assert.equal(manualOverview.settlementStatus, 'MANUALLY_ENTERED_UNVERIFIED');

    // 5. Provenance-backed VERIFIED_SETTLED succeeds + 45s cache hits (0 extra SQL on repeated call)
    await analytics.upsertOrderFinancials(d1, {
      shopId: 'shop-a',
      orderSn: 'SN-FIN-01',
      settlementStatus: 'VERIFIED_SETTLED',
      gmvAmount: 250000,
      fixedFee: 10000,
      netPayout: 240000,
      sourceRef: 'shopee_payout:PAYOUT-20261122-01',
      settledAtEpochMs: now,
      operatorId: 'staff-1',
      scopeShopIds: null,
    });

    let queryCount = 0;
    const meteredDb = {
      ...d1,
      prepare(sql: string) {
        queryCount++;
        return d1.prepare(sql);
      },
    } as any;
    const ov1 = await analytics.getSalesOverview(meteredDb, { scopeShopIds: null, preset: 'today', now });
    assert.equal(ov1.settlementStatus, 'VERIFIED_SETTLED');
    const qAfterMiss = queryCount;
    assert.ok(qAfterMiss > 0);
    await analytics.getSalesOverview(meteredDb, { scopeShopIds: null, preset: 'today', now });
    assert.equal(queryCount, qAfterMiss, 'Second read within 45s TTL MUST hit isolate cache with 0 D1 queries');

    sqlite.close();

    // 6. Pre-0009 read-only fallback intact for legacy compatibility, while write fails closed
    const pre0009 = buildDbUpTo(7);
    const preD1 = createD1(pre0009);
    const legacyOv = await new AnalyticsService().getSalesOverview(preD1, { scopeShopIds: null, preset: 'today', now });
    assert.equal(legacyOv.settlementStatus, 'MISSING_SOURCE');
    assert.equal(legacyOv.migrationWarning, 'MIGRATION_0009_PENDING_ORDER_FINANCIALS');
    pre0009.close();
  });

  it('R39-IDENTITY-01: persists exact marketplace_item_id & marketplace_variant_id across Shopee, Lazada (webhook+reconciler) & TikTok without inferring from seller SKU', async () => {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec('PRAGMA foreign_keys = ON');
    for (const file of readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()) {
      sqlite.exec(readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'));
    }
    try {
      const d1 = createD1(sqlite);
      const r2 = createR2().bucket;
      const now = Date.now();
      sqlite.exec(`
        INSERT INTO shops (id, channel, shop_id, shop_name, created_at, updated_at) VALUES
          ('sh-sp', 'shopee', 'sp-shop-1', 'Shopee 1', 1, 1),
          ('sh-lz', 'lazada', 'lz-shop-1', 'Lazada 1', 1, 1),
          ('sh-tt', 'tiktok', 'tt-shop-1', 'TikTok 1', 1, 1);
      `);

      const webhook = new WebhookIngestionService();

      // 1. Shopee webhook: persists exact externalItemId & externalVariantId (including '0' single-model), NEVER infers from seller SKU
      await webhook.ingestOrderWebhook(
        r2,
        d1,
        JSON.stringify({ order_sn: 'SP-ID-01' }),
        {
          channel: 'shopee',
          shopId: 'sp-shop-1',
          orderSn: 'SP-ID-01',
          status: 'READY_TO_SHIP',
          customerName: 'Nguyen Van A',
          totalAmount: 150000,
          providerEventTimestamp: now,
          providerCreatedAt: now,
          providerEventType: 'ORDER_STATUS_UPDATE',
          items: [
            {
              sku: 'SELLER-SKU-1',
              itemName: 'Variant Item',
              quantity: 2,
              price: 50000,
              imageUrl: 'https://cdn.example.test/sp-1.webp',
              externalItemId: '900111',
              externalVariantId: '900111_v2',
            },
            {
              sku: 'SELLER-SKU-SINGLE',
              itemName: 'Single Model Item',
              quantity: 1,
              price: 50000,
              externalItemId: '900222',
              externalVariantId: '0',
            },
            {
              sku: 'SELLER-SKU-ONLY',
              itemName: 'Missing IDs Item',
              quantity: 1,
              price: 10000,
            },
          ],
        }
      );

      const spItems = sqlite
        .prepare(
          'SELECT sku, image_url, created_at, marketplace_item_id, marketplace_variant_id FROM order_items WHERE order_sn = ? ORDER BY id ASC'
        )
        .all('SP-ID-01') as any[];
      assert.equal(spItems.length, 3);
      assert.equal(spItems[0].marketplace_item_id, '900111');
      assert.equal(spItems[0].marketplace_variant_id, '900111_v2');
      assert.equal(spItems[0].image_url, 'https://cdn.example.test/sp-1.webp');
      assert.equal(spItems[1].marketplace_item_id, '900222');
      assert.equal(spItems[1].marketplace_variant_id, '0');
      assert.equal(spItems[2].marketplace_item_id, null, 'MUST NEVER infer marketplace_item_id from seller SKU');
      assert.equal(spItems[2].marketplace_variant_id, null, 'MUST NEVER infer marketplace_variant_id from seller SKU');

      // Re-ingesting newer Shopee update without imageUrl/IDs preserves existing image_url, created_at, marketplace_item_id & marketplace_variant_id
      const origCreatedAt = spItems[0].created_at;
      await webhook.ingestOrderWebhook(
        r2,
        d1,
        JSON.stringify({ order_sn: 'SP-ID-01', v: 2 }),
        {
          channel: 'shopee',
          shopId: 'sp-shop-1',
          orderSn: 'SP-ID-01',
          status: 'PROCESSED',
          totalAmount: 150000,
          providerEventTimestamp: now + 5000,
          providerEventType: 'ORDER_STATUS_UPDATE',
          items: [{ sku: 'SELLER-SKU-1', itemName: 'Variant Item', quantity: 2, price: 50000 }],
        }
      );
      const spPreserved = sqlite
        .prepare(
          'SELECT image_url, created_at, marketplace_item_id, marketplace_variant_id FROM order_items WHERE order_sn = ? ORDER BY id ASC LIMIT 1'
        )
        .get('SP-ID-01') as any;
      assert.equal(spPreserved.image_url, 'https://cdn.example.test/sp-1.webp');
      assert.equal(spPreserved.created_at, origCreatedAt);
      assert.equal(spPreserved.marketplace_item_id, '900111');
      assert.equal(spPreserved.marketplace_variant_id, '900111_v2');

      // 2. Lazada webhook + LazadaOrderReconcilerService: exact product/variant IDs preserved, never inferred from seller SKU or order_item_id
      await webhook.ingestOrderWebhook(
        r2,
        d1,
        JSON.stringify({ order_sn: 'LZ-ID-01' }),
        {
          channel: 'lazada',
          shopId: 'lz-shop-1',
          orderSn: 'LZ-ID-01',
          status: 'READY_TO_SHIP',
          totalAmount: 99000,
          providerEventTimestamp: now,
          providerCreatedAt: now,
          providerEventType: 'ORDER_STATUS_UPDATE',
          items: [
            {
              sku: 'LZ-SELLER-SKU',
              itemName: 'Lazada Placeholder',
              quantity: 1,
              price: 99000,
              imageUrl: 'https://cdn.example.test/lz-orig.webp',
            },
          ],
        }
      );
      const lzOrigCreatedAt = (
        sqlite.prepare('SELECT created_at FROM order_items WHERE order_sn = ? LIMIT 1').get('LZ-ID-01') as any
      ).created_at;

      const lazadaReconciler = new LazadaOrderReconcilerService();
      const fakeLazadaConnector = {
        async fetchOrderFullDetail(_auth: any, orderSn: string) {
          return {
            orderSn,
            status: 'READY_TO_SHIP',
            rawStatuses: ['ready_to_ship'],
            totalAmount: 99000,
            priceVerified: true,
            buyerName: 'Tran B',
            trackingNumber: 'LZD-TRK-01',
            shippingCarrier: 'LEX',
            createdAtEpochMs: now,
            updatedAtEpochMs: now + 10000,
            itemsFetchStatus: 'OK',
            items: [
              {
                sku: 'LZ-SELLER-SKU',
                name: 'Lazada Exact Item',
                quantity: 1,
                itemPrice: 99000,
                paidPrice: 99000,
                priceVerified: true,
                status: 'ready_to_ship',
                imageUrl: '',
                marketplaceItemId: '330011',
                marketplaceVariantId: '440022',
              },
            ],
            trace: null,
          };
        },
      } as any;
      const lzRes = await lazadaReconciler.reconcileOrders(d1, {
        shopId: 'lz-shop-1',
        authContext: {
          channelId: 'lazada',
          shopId: 'lz-shop-1',
          credentials: { channelId: 'lazada', shopId: 'lz-shop-1' } as any,
        },
        connector: fakeLazadaConnector,
        dryRun: false,
        orderSns: ['LZ-ID-01'],
        operatorId: 'owner-admin',
        reason: 'R39 identity verification reconcile',
        nowMs: now + 15000,
      });
      assert.equal(lzRes.repairedCount, 1);
      const lzItem = sqlite
        .prepare(
          'SELECT sku, image_url, created_at, marketplace_item_id, marketplace_variant_id FROM order_items WHERE order_sn = ? LIMIT 1'
        )
        .get('LZ-ID-01') as any;
      assert.equal(lzItem.marketplace_item_id, '330011');
      assert.equal(lzItem.marketplace_variant_id, '440022');
      assert.equal(lzItem.image_url, 'https://cdn.example.test/lz-orig.webp', 'Existing image_url must be preserved');
      assert.equal(lzItem.created_at, lzOrigCreatedAt, 'Original created_at must be preserved');

      // 3. TikTok bridge snapshot ingestion: exact productId/skuId persisted, readable via OrderService
      const ttBridge = new TikTokBridgeService();
      const ttIngest = await ttBridge.ingestSnapshot(
        d1,
        r2,
        'tt-shop-1',
        [
          {
            orderSn: 'TT-ID-01',
            status: 'READY_TO_SHIP',
            totalAmount: 120000,
            buyerName: 'Le C',
            createdAt: now,
            updatedAt: now,
            items: [
              {
                sku: 'TT-SELLER-SKU',
                itemName: 'TikTok Variant',
                quantity: 1,
                price: 120000,
                imageUrl: 'https://p16-oec-sg.ibyteimg.com/tt-exact.webp',
                productId: '1729111000',
                skuId: '1729111999',
              },
            ],
          },
        ],
        webhook,
        now
      );
      assert.equal(ttIngest.ingested, 1);

      const orderService = new OrderService();
      const ttOrder = await orderService.getOrderDetail(d1, 'TT-ID-01', { shopId: 'tt-shop-1', channel: 'tiktok' });
      assert.ok(ttOrder);
      assert.equal(ttOrder!.items[0].marketplace_item_id, '1729111000');
      assert.equal(ttOrder!.items[0].marketplace_variant_id, '1729111999');
      assert.equal(ttOrder!.items[0].image_url, 'https://p16-oec-sg.ibyteimg.com/tt-exact.webp');
    } finally {
      sqlite.close();
    }
  });

  it('R39-WRITER-CUTOVER-01: all canonical stock writers (adjust/quickEdit/bulk/PO/POS/order fulfill) obey pool_id & write scope under enabled=1 while blocking raw SQL writes', async () => {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec('PRAGMA foreign_keys = ON');
    for (const file of readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()) {
      sqlite.exec(readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'));
    }
    try {
      const d1 = createD1(sqlite);
      // Confirm runtime disabled by default
      assert.equal((sqlite.prepare('SELECT enabled FROM inventory_pool_runtime WHERE singleton=1').get() as any).enabled, 0);

      sqlite.exec(`
        INSERT INTO inventory(id,sku,product_name,stock_quantity,reserved_quantity,min_stock_alert,cost_price,selling_price,updated_at)
        VALUES
          ('inv_w1','WR_SKU_1','Writer SKU 1',1000,0,10,50000,100000,100),
          ('inv_w2','WR_SKU_2','Writer SKU 2',200,0,10,30000,60000,100);
        INSERT INTO inventory_products(id,sku,status,unit_price,cost_price,updated_at)
        VALUES
          ('prod_w1','WR_SKU_1','ACTIVE',100000,50000,100),
          ('prod_w2','WR_SKU_2','ACTIVE',60000,30000,100);
        INSERT INTO shops(id,channel,shop_id,shop_name,created_at,updated_at)
        VALUES ('sh_w1','shopee','sp-w1','Shopee W1',1,1);
      `);

      const poolSvc = new InventoryPoolService();
      const skuMap = new SkuMappingService();
      const ledger = new InventoryLedgerService(skuMap);
      const pos = new PosService(new InventoryService(skuMap), ledger);
      const orderSvc = new OrderService();

      const p1 = (await poolSvc.createPool(d1, { name: 'Pool Alpha', operationId: 'w-p1' }, 'admin')).pool.id;
      const p2 = (await poolSvc.createPool(d1, { name: 'Pool Beta', operationId: 'w-p2' }, 'admin')).pool.id;
      await poolSvc.transfer(d1, { masterSku: 'WR_SKU_1', fromPoolId: null, toPoolId: p1, quantity: 600, operationId: 'w-t1' }, 'admin');
      await poolSvc.transfer(d1, { masterSku: 'WR_SKU_1', fromPoolId: null, toPoolId: p2, quantity: 300, operationId: 'w-t2' }, 'admin');
      await poolSvc.transfer(d1, { masterSku: 'WR_SKU_2', fromPoolId: null, toPoolId: p1, quantity: 100, operationId: 'w-t3' }, 'admin');
      await poolSvc.assignShop(d1, { channel: 'shopee', shopId: 'sp-w1', poolId: p1, expectedVersion: 0, operationId: 'w-asg1' }, 'admin');

      await skuMap.saveVariantRecipe(
        d1,
        {
          channel: 'shopee',
          shopId: 'sp-w1',
          itemId: 'w-item-1',
          variantId: 'w-var-1',
          expectedVersion: 0,
          operationId: 'w-rec1',
          components: [{ masterSku: 'WR_SKU_1', quantity: 1 }],
        },
        'admin'
      );
      await skuMap.activateVariantRecipe(
        d1,
        { channel: 'shopee', shopId: 'sp-w1', itemId: 'w-item-1', variantId: 'w-var-1', version: 1 },
        'admin'
      );

      // Raw runtime enable MUST fail closed under 0018 activation gate
      assert.throws(
        () => sqlite.exec('UPDATE inventory_pool_runtime SET enabled = 1 WHERE singleton = 1'),
        /POOL_ACTIVATION_GATE_REQUIRED/
      );

      // Explicitly activate pool runtime through sanctioned activation gate for cutover test
      const readiness = await poolSvc.checkActivationReadiness(d1);
      assert.equal(readiness.ready, true, 'Unexpected blockers: ' + JSON.stringify(readiness.blockers));
      await poolSvc.activatePoolRuntime(
        d1,
        {
          confirmed: true,
          operationId: 'w-act-1',
          approvalRef: 'r36-writer-cutover-test',
          expectedRevision: readiness.revision,
          expectedReadinessDigest: readiness.readinessDigest,
        },
        'admin'
      );

      const assertScopeEmpty = () => {
        const cnt = (sqlite.prepare('SELECT COUNT(*) as cnt FROM inventory_pool_write_scope').get() as any).cnt;
        assert.equal(cnt, 0, 'inventory_pool_write_scope MUST be empty after commit/rollback');
      };

      // Raw unguarded write MUST still fail closed with POOL_LEGACY_WRITE_BLOCKED
      assert.throws(
        () => sqlite.exec("UPDATE inventory SET stock_quantity = 999 WHERE sku = 'WR_SKU_1'"),
        /POOL_LEGACY_WRITE_BLOCKED/
      );
      assertScopeEmpty();

      // 1. quickEditSku targeting p1 (-20): 1000->980, p1 600->580, p2 stays 300, unalloc stays 100
      await ledger.quickEditSku(d1, {
        sku: 'WR_SKU_1',
        deltaPhysical: -20,
        poolId: p1,
        operatorId: 'admin',
        note: 'Quick edit pool 1',
      });
      assertScopeEmpty();
      let state = await poolSvc.getAllocation(d1, 'WR_SKU_1');
      assert.equal(state.physical, 980);
      assert.equal(state.allocations.find((x) => x.poolId === p1)?.quantity, 580);
      assert.equal(state.allocations.find((x) => x.poolId === p2)?.quantity, 300);
      assert.equal(state.unallocatedAvailable, 100);

      // 2. PO receivePurchaseOrder targeting p2 (+50): 980->1030, p2 300->350
      const po = await ledger.createPurchaseOrder(d1, {
        supplierName: 'Supplier Pool Test',
        items: [{ sku: 'WR_SKU_1', quantity: 50, unitCost: 48000 }],
        operatorId: 'admin',
      });
      await ledger.receivePurchaseOrder(d1, { poId: po.id, poolId: p2, operatorId: 'admin' });
      assertScopeEmpty();
      state = await poolSvc.getAllocation(d1, 'WR_SKU_1');
      assert.equal(state.physical, 1030);
      assert.equal(state.allocations.find((x) => x.poolId === p2)?.quantity, 350);

      // 3. Bulk preview -> apply -> rollback targeting p1 (+40 then rollback -40)
      const bPrev = await ledger.previewBulkAdjust(d1, {
        poolId: p1,
        items: [{ sku: 'WR_SKU_1', deltaStock: 40 }],
      });
      assert.equal(bPrev.valid, true);
      const bApply = await ledger.applyBulkAdjust(d1, {
        confirmed: true,
        previewToken: bPrev.previewToken,
        batchId: 'cutover_bulk_p1',
        poolId: p1,
        items: [{ sku: 'WR_SKU_1', deltaStock: 40 }],
        operatorId: 'admin',
      });
      assert.equal(bApply.updatedCount, 1);
      assertScopeEmpty();
      state = await poolSvc.getAllocation(d1, 'WR_SKU_1');
      assert.equal(state.physical, 1070);
      assert.equal(state.allocations.find((x) => x.poolId === p1)?.quantity, 620);

      await ledger.rollbackBulkAdjust(d1, 'cutover_bulk_p1', 'admin');
      assertScopeEmpty();
      state = await poolSvc.getAllocation(d1, 'WR_SKU_1');
      assert.equal(state.physical, 1030);
      assert.equal(state.allocations.find((x) => x.poolId === p1)?.quantity, 580);

      // 4. POS checkout targeting p1 (-10 WR_SKU_1, -5 WR_SKU_2) + refuse cross-pool borrowing on unallocated!
      const posReceipt = await pos.checkout(d1, {
        cashierId: 'cashier-1',
        paymentMethod: 'CASH',
        poolId: p1,
        posCode: 'POS_CUTOVER_01',
        items: [
          { sku: 'WR_SKU_1', quantity: 10, price: 100000 },
          { sku: 'WR_SKU_2', quantity: 5, price: 60000 },
        ],
      });
      assert.equal(posReceipt.success, true);
      assert.equal(posReceipt.poolId, p1);
      assertScopeEmpty();
      state = await poolSvc.getAllocation(d1, 'WR_SKU_1');
      assert.equal(state.physical, 1020);
      assert.equal(state.allocations.find((x) => x.poolId === p1)?.quantity, 570);
      const state2 = await poolSvc.getAllocation(d1, 'WR_SKU_2');
      assert.equal(state2.physical, 195);
      assert.equal(state2.allocations.find((x) => x.poolId === p1)?.quantity, 95);

      // POS checkout on unallocated requesting 150 (> 100 unallocated) MUST fail all-or-nothing without touching WR_SKU_2!
      await assert.rejects(
        () =>
          pos.checkout(d1, {
            cashierId: 'cashier-1',
            paymentMethod: 'CASH',
            poolId: null,
            posCode: 'POS_BORROW_FAIL',
            items: [
              { sku: 'WR_SKU_2', quantity: 5, price: 60000 },
              { sku: 'WR_SKU_1', quantity: 150, price: 100000 },
            ],
          }),
        /POOL_INSUFFICIENT_SOURCE/
      );
      assertScopeEmpty();
      assert.equal((await poolSvc.getAllocation(d1, 'WR_SKU_2')).physical, 195, 'All-or-nothing POS rollback must preserve WR_SKU_2');

      // 5. OrderService.updateWarehouseStatus -> CHO_GIAO_HANG fulfills existing RESERVED pool reservation atomically!
      sqlite.exec(`
        INSERT INTO orders(id,shop_id,order_sn,channel,status,warehouse_status,total_amount,created_at,updated_at)
        VALUES('ord-cut-1','sp-w1','SN-CUT-1','shopee','READY_TO_SHIP','CHO_DONG_GOI',2000000,200,200);
        INSERT INTO order_items(id,order_id,order_sn,sku,item_name,quantity,price,created_at,marketplace_item_id,marketplace_variant_id)
        VALUES('oi-cut-1','ord-cut-1','SN-CUT-1','SP-W1','Writer Item',20,100000,200,'w-item-1','w-var-1');
      `);
      await ledger.reservePoolOrderCandidate(d1, 'ord-cut-1', 'admin');
      assertScopeEmpty();
      const updated = await orderSvc.updateWarehouseStatus(d1, {
        orderSn: 'SN-CUT-1',
        orderId: 'ord-cut-1',
        shopId: 'sp-w1',
        channel: 'shopee',
        newStatus: 'CHO_GIAO_HANG',
        operatorId: 'packer-1',
      });
      assert.equal(updated, true);
      assertScopeEmpty();
      const ordAfterShip = await orderSvc.getOrderDetail(d1, 'SN-CUT-1', { shopId: 'sp-w1', channel: 'shopee' });
      assert.equal(ordAfterShip?.warehouse_status, 'CHO_GIAO_HANG');
      const resAfterShip = await ledger.readPoolOrderReservation(d1, 'ord-cut-1');
      assert.equal(resAfterShip?.state, 'FULFILLED');
      state = await poolSvc.getAllocation(d1, 'WR_SKU_1');
      assert.equal(state.physical, 1000);
      assert.equal(state.reserved, 0);
      assert.equal(state.allocations.find((x) => x.poolId === p1)?.quantity, 550);
    } finally {
      sqlite.close();
    }
  });
});
