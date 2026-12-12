import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import {
  AnalyticsService,
  resolveVietnamRange,
} from '../../services/app/src/modules/analytics/analytics.service.ts';
import { createAnalyticsRoutes } from '../../services/app/src/modules/analytics/analytics.routes.ts';
import {
  InventoryLedgerService,
  InventoryLedgerError,
} from '../../services/app/src/modules/inventory/inventory-ledger.service.ts';
import { createInventoryRoutes } from '../../services/app/src/modules/inventory/inventory.routes.ts';
import { SkuMappingService } from '../../services/app/src/modules/inventory/sku-mapping.service.ts';
import { InventoryService } from '../../services/app/src/modules/inventory/inventory.service.ts';
import { ConnectorRegistry } from '../../services/app/src/core/connector-registry.ts';
import { TikTokConnector } from '../../services/app/src/modules/channels/tiktok/tiktok.connector.ts';
import { StaffAuthService } from '../../services/app/src/modules/auth/staff-auth.service.ts';
import { createD1 } from '../helpers/d1-r2-fixtures.ts';

const MIGRATIONS_DIR = path.resolve(import.meta.dirname, '../../services/app/migrations');

function buildTestDb(maxMigrationPrefix?: string): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql') && (!maxMigrationPrefix || f <= maxMigrationPrefix))
    .sort();
  for (const f of files) {
    db.exec(readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8'));
  }
  return db;
}

describe('R35 Phase B — Sales Analytics & Warehouse Inventory SSOT Ledger', () => {
  it('B1: correctly resolves Vietnam UTC+7 date boundaries without DST', () => {
    const fixedNow = Date.UTC(2026, 10, 22, 10, 0, 0);
    const today = resolveVietnamRange({ preset: 'today' }, fixedNow);
    assert.equal(today.from, '2026-11-22');
    assert.equal(today.to, '2026-11-22');
    assert.equal(today.toEpochMsExclusive - today.fromEpochMs, 24 * 60 * 60 * 1000);

    const sevenDays = resolveVietnamRange({ preset: '7d' }, fixedNow);
    assert.equal(sevenDays.to, '2026-11-22');
    assert.equal(sevenDays.from, '2026-11-16');

    const custom = resolveVietnamRange({ from: '2026-11-01', to: '2026-11-10' }, fixedNow);
    assert.equal(custom.from, '2026-11-01');
    assert.equal(custom.to, '2026-11-10');
  });
  it('B1: aggregates Sales Overview & Cashflow distinguishing verified settled from estimated', async () => {
    const rawDb = buildTestDb();
    const d1 = createD1(rawDb);
    const analytics = new AnalyticsService();

    // Seed shop
    rawDb.exec(`INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, created_at, updated_at) VALUES ('shop-01', 'shop-01', 'shopee', 'Shop 1', 'ACTIVE', 1000, 1000);`);

    // Seed orders
    const now = Date.now();
    rawDb.exec(`
      INSERT INTO orders (id, order_sn, shop_id, channel, status, warehouse_status, total_amount, currency, created_at, updated_at)
      VALUES
        ('ord-1', 'SN001', 'shop-01', 'shopee', 'COMPLETED', 'DA_DONG_GOI', 200000, 'VND', ${now}, ${now}),
        ('ord-2', 'SN002', 'shop-01', 'shopee', 'READY_TO_SHIP', 'CHO_DONG_GOI', 150000, 'VND', ${now}, ${now}),
        ('ord-3', 'SN003', 'shop-01', 'shopee', 'CANCELLED', 'DA_HUY', 100000, 'VND', ${now}, ${now});
    `);

    // Source-event fixture, not an imported or manually claimed settlement.
    await analytics.recordSourceSettlementEvent(d1, {
      channel:'shopee',shopId:'shop-01',orderSn:'SN001',sourceEventId:'fixture-sn001',
      sourceDigest:'a'.repeat(64),sourceRef:'shopee_payout:fixture-sn001',
      eventKind:'INITIAL_SETTLEMENT',amountVnd:180000,occurredAt:now,expectedRevision:0,scopeShopIds:['shop-01']
    });

    // 1. Overview
    const overview = await analytics.getSalesOverview(d1, { scopeShopIds: null, preset: 'today', now });
    assert.equal(overview.totalOrders, 3);
    assert.equal(overview.totalGmv, 450000);
    assert.equal(overview.cancelledOrders, 1);
    assert.equal(overview.netPayout, null);
    assert.equal(overview.netProfit, null);
    assert.equal(overview.netRevenue, null);
    assert.equal(overview.actualIncomeSubtotal, 180000);
    assert.equal(overview.actualProfitSubtotal, null);
    assert.equal(overview.coverage.actualProfitCount, 0);
    assert.equal(overview.coverage.missingActualProfitCount, 3);
    assert.equal(overview.settlementStatus, 'PENDING');

    // 2. Cashflow
    const cashflow = await analytics.getCashflowBreakdown(d1, { scopeShopIds: null, preset: 'today', now });
    assert.equal(cashflow.totalFees, null);
    assert.equal(cashflow.settledOrdersCount, 1);
    assert.equal(cashflow.pendingSettlementCount, 2);
    assert.equal(cashflow.netProfit, null);
    assert.equal(cashflow.actualProfitSubtotal, null);
    const settled = await analytics.getCashflowBreakdown(d1, { scopeShopIds: null, preset: 'today', now, tab: 'SETTLED' });
    assert.equal(settled.totalOrders, 1);
    assert.equal(settled.gmvAmount, 200000);
    assert.equal(settled.netProfit, null);
    assert.equal(settled.netPayout, 180000);
    const pending = await analytics.getCashflowBreakdown(d1, { scopeShopIds: null, preset: 'today', now, tab: 'PENDING_SETTLEMENT' });
    assert.equal(pending.totalOrders, 1);
    assert.equal(pending.gmvAmount, 150000);
    assert.equal(pending.netPayout, null);
    assert.equal(pending.productDiscount, null);
    const cancelled = await analytics.getCashflowBreakdown(d1, { scopeShopIds: null, preset: 'today', now, tab: 'CANCELLED' });
    assert.equal(cancelled.totalOrders, 1);
    assert.equal(cancelled.gmvAmount, 100000);
    assert.equal(cancelled.netProfit, null);
    await assert.rejects(() => analytics.getCashflowBreakdown(d1, { scopeShopIds: null, preset: 'today', now, tab: 'INVALID' as any }), /INVALID_SETTLEMENT_TAB/);

    const app = new Hono<{ Bindings: any; Variables: any }>();
    app.use('*', async (c, next) => {
      c.env = { DB: d1 };
      c.set('staffClaims', { sub: 'fixture-admin', role: 'ADMIN', allowedShopIds: ['*'], tenantId: 'default' });
      return next();
    });
    app.route('/api/v1/analytics', createAnalyticsRoutes({ service: analytics, enforceRbac: () => {}, isForbiddenError: () => false }));
    for (const [tab, expectedGmv] of [['pending', 150000], ['settled', 200000], ['cancelled', 100000]] as const) {
      const cf = await app.request(`/api/v1/analytics/cashflow-breakdown?preset=today&tab=${tab}`);
      const ov = await app.request(`/api/v1/analytics/overview?preset=today&settlement_status=${tab}`);
      assert.equal(cf.status, 200);
      assert.equal(ov.status, 200);
      const c = (await cf.json() as any).data;
      const o = (await ov.json() as any).data;
      assert.equal(c.totalOrders, 1);
      assert.equal(c.gmvAmount, expectedGmv);
      assert.equal(o.totalOrders, 1);
      assert.equal(o.totalGmv, expectedGmv);
      assert.equal(o.timeSeries.reduce((sum: number, row: any) => sum + row.gmv, 0), expectedGmv);
      assert.equal(o.byChannel.reduce((sum: number, row: any) => sum + row.gmv, 0), expectedGmv);
    }
    for (const endpoint of ['overview', 'cashflow-breakdown']) {
      for (const query of ['tab=INVALID', 'tab=settled&settlement_status=pending']) {
        const res = await app.request(`/api/v1/analytics/${endpoint}?preset=today&${query}`);
        assert.equal(res.status, 400);
      }
    }
  });
  it('B1 finance: never subtracts costs from an unrelated order; genuine zero stays zero', async () => {
    const rawDb = buildTestDb();
    try {
      const d1 = createD1(rawDb);
      const analytics = new AnalyticsService();
      const now = Date.UTC(2026, 10, 26, 4);
      rawDb.exec(`INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, created_at, updated_at) VALUES ('finance-test', 'finance-test', 'shopee', 'Fixture only', 'ACTIVE', 1000, 1000);`);
      const insert = rawDb.prepare(`INSERT INTO orders (id, order_sn, shop_id, channel, status, warehouse_status, total_amount, currency, created_at, updated_at) VALUES (?, ?, 'finance-test', 'shopee', 'COMPLETED', 'DA_DONG_GOI', ?, 'VND', ?, ?)`);
      insert.run('finance-a', 'A', 200000, now, now);
      insert.run('finance-b', 'B', 100000, now, now);
      const fin = rawDb.prepare(`INSERT INTO order_financials (order_sn, shop_id, channel, settlement_status, gmv_amount, net_payout, cogs_snapshot, operating_costs, source_ref, settled_at, updated_at) VALUES (?, 'finance-test', 'shopee', ?, ?, ?, ?, 0, ?, ?, ?)`);
      fin.run('A', 'VERIFIED_SETTLED', 200000, 180000, null, 'fixture:statement-a', now, now);
      fin.run('B', 'PENDING', 100000, null, 70000, null, null, now);
      // Old snapshot fields, even a VERIFIED_SETTLED claim, cannot feed new reports.
      const q = { scopeShopIds: ['finance-test'], preset: 'today', now };
      for (const result of [await analytics.getSalesOverview(d1,q),await analytics.getCashflowBreakdown(d1,q)]) {
        assert.equal(result.netProfit,null);
        assert.equal(result.actualIncomeSubtotal,null);
        assert.equal(result.coverage.sourceIncomeCount,0);
      }
      await analytics.recordSourceSettlementEvent(d1,{channel:'shopee',shopId:'finance-test',orderSn:'A',sourceEventId:'fixture-A',sourceDigest:'a'.repeat(64),sourceRef:'shopee_payout:fixture-A',eventKind:'INITIAL_SETTLEMENT',amountVnd:180000,occurredAt:now,expectedRevision:0,scopeShopIds:['finance-test']});
      const settled = await analytics.getCashflowBreakdown(d1,{...q,tab:'SETTLED'});
      assert.equal(settled.netPayout,180000);
      assert.equal(settled.netProfit,null);
      assert.equal(settled.cogsSnapshot,null);
      insert.run('finance-zero','ZERO',50000,now,now);
      await analytics.recordSourceSettlementEvent(d1,{channel:'shopee',shopId:'finance-test',orderSn:'ZERO',sourceEventId:'fixture-ZERO',sourceDigest:'b'.repeat(64),sourceRef:'shopee_payout:fixture-ZERO',eventKind:'INITIAL_SETTLEMENT',amountVnd:0,occurredAt:now,expectedRevision:0,scopeShopIds:['finance-test']});
      const result = await analytics.getCashflowBreakdown(d1,{...q,tab:'SETTLED'});
      assert.equal(result.netPayout,180000);
      assert.equal(result.coverage.sourceIncomeCount,2);
      assert.equal(result.netProfit,null);
    } finally { rawDb.close(); }
  });

  it('B2: enforces single physical pool invariant and prevents overselling via atomic CAS', async () => {
    const rawDb = buildTestDb();
    const d1 = createD1(rawDb);
    const ledger = new InventoryLedgerService();

    // Seed product with physical 10, reserved 0 -> available 10
    rawDb.exec(`
      INSERT INTO inventory (id, sku, product_name, shelf_location, stock_quantity, reserved_quantity, min_stock_alert, cost_price, selling_price, updated_at)
      VALUES ('inv-01', 'SKU-TEST', 'Bình nước giữ nhiệt', 'A-01', 10, 0, 5, 50000, 100000, 1000);
    `);

    // 1. Reserve 7 items for order 1
    const mov1 = await ledger.adjustStockAtomic(d1, {
      sku: 'SKU-TEST',
      deltaPhysical: 0,
      deltaReserved: 7,
      movementType: 'RESERVE',
      orderSn: 'ORD-01',
      idempotencyKey: 'res:shopee:shop-01:ORD-01:SKU-TEST',
    });
    assert.equal(mov1.physicalAfter, 10);
    assert.equal(mov1.reservedAfter, 7);
    assert.equal(mov1.availableAfter, 3);

    // Verify DB state: physical 10, reserved 7 -> available 3
    const check1 = rawDb.prepare(`SELECT stock_quantity, reserved_quantity FROM inventory WHERE sku = 'SKU-TEST'`).get() as any;
    assert.equal(check1.stock_quantity, 10);
    assert.equal(check1.reserved_quantity, 7);

    // 2. Attempting to reserve 5 items when available is 3 MUST THROW INSUFFICIENT_STOCK
    await assert.rejects(
      async () => {
        await ledger.adjustStockAtomic(d1, {
          sku: 'SKU-TEST',
          deltaPhysical: 0,
          deltaReserved: 5,
          movementType: 'RESERVE',
          orderSn: 'ORD-02',
          idempotencyKey: 'res:shopee:shop-01:ORD-02:SKU-TEST',
        });
      },
      (err: any) => err instanceof InventoryLedgerError && err.code === 'INSUFFICIENT_STOCK'
    );

    // 3. Idempotent replay with same idempotency key returns existing movement without mutating DB
    const replay = await ledger.adjustStockAtomic(d1, {
      sku: 'SKU-TEST',
      deltaPhysical: 0,
      deltaReserved: 7,
      movementType: 'RESERVE',
      orderSn: 'ORD-01',
      idempotencyKey: 'res:shopee:shop-01:ORD-01:SKU-TEST',
    });
    assert.equal(replay.replayed, true);
    assert.equal(replay.ledgerId, mov1.ledgerId);
    const checkReplay = rawDb.prepare(`SELECT stock_quantity, reserved_quantity FROM inventory WHERE sku = 'SKU-TEST'`).get() as any;
    assert.equal(checkReplay.stock_quantity, 10);
    assert.equal(checkReplay.reserved_quantity, 7);
  });

  it('B2: order lifecycle hooks correctly reserve, fulfill, cancel, and restock', async () => {
    const rawDb = buildTestDb();
    const d1 = createD1(rawDb);
    const ledger = new InventoryLedgerService();

    rawDb.exec(`
      INSERT INTO inventory (id, sku, product_name, shelf_location, stock_quantity, reserved_quantity, min_stock_alert, updated_at)
      VALUES ('inv-02', 'SKU-HOOK', 'Khăn lau đa năng', 'B-02', 20, 0, 5, 1000);
    `);

    // A. Reserve 4
    await ledger.reserveStockForOrder(d1, {
      channel: 'shopee',
      shopId: 'shop-01',
      orderSn: 'SN-HOOK-1',
      items: [{ sku: 'SKU-HOOK', quantity: 4 }],
    });
    let s = rawDb.prepare(`SELECT stock_quantity, reserved_quantity FROM inventory WHERE sku = 'SKU-HOOK'`).get() as any;
    assert.equal(s.stock_quantity, 20);
    assert.equal(s.reserved_quantity, 4);

    // B. Fulfill 4 -> stock becomes 16, reserved becomes 0
    await ledger.commitOrderFulfillment(d1, {
      channel: 'shopee',
      shopId: 'shop-01',
      orderSn: 'SN-HOOK-1',
      items: [{ sku: 'SKU-HOOK', quantity: 4 }],
    });
    s = rawDb.prepare(`SELECT stock_quantity, reserved_quantity FROM inventory WHERE sku = 'SKU-HOOK'`).get() as any;
    assert.equal(s.stock_quantity, 16);
    assert.equal(s.reserved_quantity, 0);

    // C. Return 4 -> restocks to 20
    await ledger.restockReturnedOrder(d1, {
      channel: 'shopee',
      shopId: 'shop-01',
      orderSn: 'SN-HOOK-1',
      items: [{ sku: 'SKU-HOOK', quantity: 4 }],
    });
    s = rawDb.prepare(`SELECT stock_quantity, reserved_quantity FROM inventory WHERE sku = 'SKU-HOOK'`).get() as any;
    assert.equal(s.stock_quantity, 20);
    assert.equal(s.reserved_quantity, 0);
  });

  it('B2: product listing returns accurate 5 status tabs with counts', async () => {
    const rawDb = buildTestDb();
    const d1 = createD1(rawDb);
    const ledger = new InventoryLedgerService();

    // 1 Active (> min_stock_alert), 1 Warning (available <= min_stock_alert), 1 Out (available <= 0)
    rawDb.exec(`
      INSERT INTO inventory (id, sku, product_name, shelf_location, stock_quantity, reserved_quantity, min_stock_alert, updated_at)
      VALUES
        ('inv-a', 'SKU-ACT', 'Sản phẩm hoạt động', 'A-01', 50, 0, 10, 1000),
        ('inv-w', 'SKU-WARN', 'Sản phẩm sắp hết', 'A-02', 5, 0, 10, 1000),
        ('inv-o', 'SKU-OUT', 'Sản phẩm hết hàng', 'A-03', 0, 0, 10, 1000);
      INSERT INTO inventory_products (id, sku, variant_name, category_tag, status, updated_at)
      VALUES
        ('p-a', 'SKU-ACT', 'Sản phẩm hoạt động', 'Gia dụng', 'ACTIVE', 1000),
        ('p-w', 'SKU-WARN', 'Sản phẩm sắp hết', 'Gia dụng', 'ACTIVE', 1000),
        ('p-o', 'SKU-OUT', 'Sản phẩm hết hàng', 'Gia dụng', 'ACTIVE', 1000);
    `);

    const list = await ledger.listProducts(d1, { tab: 'ALL' });
    assert.equal(list.tabCounts.all, 3);
    assert.equal(list.tabCounts.active, 2);
    assert.equal(list.tabCounts.lowStock, 1);
    assert.equal(list.tabCounts.outOfStock, 1);
    assert.equal(list.tabCounts.hidden, 0);
  });

  it('B2: bulk adjust preview, apply, and rollback execute cleanly', async () => {
    const rawDb = buildTestDb();
    const d1 = createD1(rawDb);
    const ledger = new InventoryLedgerService();

    rawDb.exec(`
      INSERT INTO inventory (id, sku, product_name, shelf_location, stock_quantity, reserved_quantity, min_stock_alert, updated_at)
      VALUES
        ('inv-b1', 'SKU-B1', 'Bulk Item 1', 'C-01', 30, 0, 5, 1000),
        ('inv-b2', 'SKU-B2', 'Bulk Item 2', 'C-02', 40, 0, 5, 1000);
    `);

    // Preview
    const prev = await ledger.previewBulkAdjust(d1, {
      skus: ['SKU-B1', 'SKU-B2'],
      attribute: 'stock',
      operator: 'ADD',
      value: 10,
    });
    assert.equal(prev.length, 2);
    assert.equal(prev[0].sku, 'SKU-B1');
    assert.equal(prev[0].newValue, 40);

    const prevApply = await ledger.previewBulkAdjust(d1, {
      skus: ['SKU-B1'],
      attribute: 'stock',
      operator: 'ADD',
      value: 10,
    });
    assert.equal(prevApply.valid, true);
    assert.ok(prevApply.previewToken);

    // Apply batch
    const applied = await ledger.applyBulkAdjust(d1, {
      operatorId: 'staff-lead',
      skus: ['SKU-B1'],
      attribute: 'stock',
      operator: 'ADD',
      value: 10,
      confirmed: true,
      previewToken: prevApply.previewToken,
    });

    let s1 = rawDb.prepare(`SELECT stock_quantity FROM inventory WHERE sku = 'SKU-B1'`).get() as any;
    assert.equal(s1.stock_quantity, 40);

    // Rollback batch
    await ledger.rollbackBulkAdjust(d1, applied.batchId, 'staff-lead');
    s1 = rawDb.prepare(`SELECT stock_quantity FROM inventory WHERE sku = 'SKU-B1'`).get() as any;
    assert.equal(s1.stock_quantity, 30);
  });

  it('B2: capability-aware channel sync marks TikTok unofficial outbound push as UNSUPPORTED', async () => {
    const rawDb = buildTestDb();
    const d1 = createD1(rawDb);
    const mappingSvc = new SkuMappingService();
    const invSvc = new InventoryService(mappingSvc);
    const registry = new ConnectorRegistry();
    registry.register(new TikTokConnector());

    // Map Master SKU to TikTok channel
    rawDb.exec(`
      INSERT INTO inventory (id, sku, product_name, shelf_location, stock_quantity, reserved_quantity, min_stock_alert, updated_at)
      VALUES ('inv-tt', 'SKU-TT', 'TikTok Item', 'D-01', 50, 0, 5, 1000);
    `);
    await mappingSvc.upsertMapping(d1, {
      tenantId: 'default',
      masterSku: 'SKU-TT',
      shopId: 'shop-tiktok-01',
      channel: 'tiktok',
      externalItemId: 'tt-item-1',
      externalSku: 'SKU-TT-EXT',
      ratio: 1,
    });

    // TikTok stock push is intentionally unsupported; Seller Center bridge is the only path.
    const syncRes = await invSvc.syncChannels(d1, registry, { channel: 'tiktok', shopId: 'shop-tiktok-01' });

    assert.equal(syncRes.results.length, 1);
    assert.equal(syncRes.results[0].status, 'UNSUPPORTED');
    assert.equal(syncRes.results[0].reason, 'TIKTOK_UNOFFICIAL_NO_OUTBOUND_STOCK_PUSH');
    let unscopedPushCalls = 0;
    const unscopedRegistry = {
      resolve: () => ({ pushInventory: async () => { unscopedPushCalls++; return { successCount: 1 }; } }),
    } as any;
    const unscoped = await invSvc.syncChannels(d1, unscopedRegistry, { channel: 'shopee', shopId: 'shop-shopee-01', masterSku: 'SKU-TT' });
    assert.equal(unscoped.results[0].status, 'FAILED');
    assert.equal(unscoped.results[0].error, 'POOL_ID_REQUIRED_FOR_OUTBOUND_STOCK_SYNC');
    assert.equal(unscopedPushCalls, 0, 'Unscoped legacy path must never push marketplace stock');
  });

  it('B1 & B2: HTTP routes enforce RBAC and respond with standard envelopes', async () => {
    const rawDb = buildTestDb();
    const d1 = createD1(rawDb);
    const analytics = new AnalyticsService();
    const ledger = new InventoryLedgerService();
    const mappingSvc = new SkuMappingService();
    const invSvc = new InventoryService(mappingSvc);

    const app = new Hono<{ Bindings: any; Variables: any }>();
    app.use('*', async (c, next) => {
      c.env = {
        DB: d1,
        OMIHUB_MASTER_ENCRYPTION_KEY: 'test-master-key-min-32-characters-long!!',
        STAFF_JWT_SECRET: 'test-jwt-secret-min-32-characters-long!!',
      };
      c.set('staffClaims', {
        sub: 'user-01',
        role: 'ADMIN',
        allowedShopIds: ['*'],
        tenantId: 'default',
      });
      return next();
    });

    app.route(
      '/api/v1/analytics',
      createAnalyticsRoutes({
        service: analytics,
        enforceRbac: () => {},
        isForbiddenError: () => false,
      })
    );
    app.route(
      '/api/v1/inventory',
      createInventoryRoutes({
        ledgerService: ledger,
        inventoryService: invSvc,
        skuMappingService: mappingSvc,
        enforceRbac: () => {},
        isForbiddenError: () => false,
      })
    );

    // Test GET /api/v1/analytics/overview
    const resAnalytics = await app.request('/api/v1/analytics/overview?preset=today');
    assert.equal(resAnalytics.status, 200);
    const jsonAnalytics = await resAnalytics.json();
    assert.equal(jsonAnalytics.success, true);
    assert.ok(jsonAnalytics.data.range);

    // Test GET /api/v1/inventory/products
    const resInv = await app.request('/api/v1/inventory/products?tab=ALL');
    assert.equal(resInv.status, 200);
    const jsonInv = await resInv.json();
    assert.equal(jsonInv.success, true);
    assert.ok(jsonInv.data.tabCounts);
  });
  it('B1: top products grouped by SKU and staff packing stats from audit logs', async () => {
    const rawDb = buildTestDb();
    const d1 = createD1(rawDb);
    const analytics = new AnalyticsService();
    const now = Date.now();

    rawDb.exec(`
      INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, created_at, updated_at)
      VALUES ('shop-01', 'shop-01', 'shopee', 'Shop 1', 'ACTIVE', 1000, 1000);
      INSERT INTO orders (id, order_sn, shop_id, channel, status, warehouse_status, total_amount, currency, created_at, updated_at)
      VALUES
        ('ord-top1', 'SN_TOP_1', 'shop-01', 'shopee', 'COMPLETED', 'DA_GIAO_HANG', 500000, 'VND', ${now}, ${now}),
        ('ord-top2', 'SN_TOP_2', 'shop-01', 'shopee', 'READY_TO_SHIP', 'CHO_DONG_GOI', 300000, 'VND', ${now}, ${now});
      INSERT INTO order_items (id, order_id, order_sn, sku, item_name, quantity, price, created_at)
      VALUES
        ('oi-top1', 'ord-top1', 'SN_TOP_1', 'SKU-A', 'Mặt hàng A', 2, 250000, ${now}),
        ('oi-top2', 'ord-top2', 'SN_TOP_2', 'SKU-B', 'Mặt hàng B', 1, 300000, ${now});
      INSERT INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
      VALUES
        ('al-1', 'staff-hai-luu', 'PACKING_VIDEO_UPLOADED', 'ORDER', 'SN_TOP_1', 'Packed SN_TOP_1', ${now}),
        ('al-2', 'staff-hai-luu', 'PACKING_VIDEO_UPLOADED', 'ORDER', 'SN_TOP_2', 'Packed SN_TOP_2', ${now});
    `);

    const topDelivered = await analytics.getTopProducts(d1, { tab: 'DELIVERED', now });
    assert.equal(topDelivered.length, 1);
    assert.equal(topDelivered[0].sku, 'SKU-A');

    const packing = await analytics.getStaffPackingStats(d1, { now });
    assert.equal(packing.length, 1);
    assert.equal(packing[0].operatorId, 'staff-hai-luu');
    assert.equal(packing[0].packedCount, 2);
  });

  it('B2: ROP warnings, Purchase Order receipt, and warehouse locations CRUD', async () => {
    const rawDb = buildTestDb();
    const d1 = createD1(rawDb);
    const ledger = new InventoryLedgerService();

    // 1. Seed item with sales velocity
    rawDb.exec(`
      INSERT INTO inventory (id, sku, product_name, shelf_location, stock_quantity, reserved_quantity, min_stock_alert, daily_sales_velocity, updated_at)
      VALUES ('inv-rop', 'SKU-ROP', 'Mặt hàng ROP', 'A-01', 5, 0, 10, 3, 1000);
      INSERT INTO inventory_products (id, sku, variant_name, category_tag, status, lead_time_days, safety_buffer, updated_at)
      VALUES ('p-rop', 'SKU-ROP', 'ROP Variant', 'Gia dụng', 'ACTIVE', 5, 5, 1000);
    `);

    const warnings = await ledger.getRopWarnings(d1);
    assert.ok(warnings.some((w) => w.sku === 'SKU-ROP'));

    // 2. PO Creation & Receipt
    const poRes = await ledger.createPurchaseOrder(d1, {
      supplierName: 'Nhà máy ABC',
      items: [{ sku: 'SKU-ROP', quantity: 30, unitCost: 50000 }],
      operatorId: 'admin',
    });
    assert.ok(poRes.poCode);

    const recvRes = await ledger.receivePurchaseOrder(d1, {
      poId: poRes.id,
      operatorId: 'lead',
    });
    assert.equal(recvRes.success, true);

    // Replaying a committed PO receipt must not double-count the PO line or physical stock.
    await ledger.receivePurchaseOrder(d1, { poId: poRes.id, operatorId: 'lead' });
    const afterPo = (await ledger.listProducts(d1, { search: 'SKU-ROP' })).items[0];
    assert.equal(afterPo.stock_quantity, 35); // 5 + 30, not 5 + 30 + 30
    const receivedLine = rawDb.prepare('SELECT received_quantity FROM purchase_order_items WHERE po_id = ? AND sku = ?').get(poRes.id, 'SKU-ROP') as { received_quantity: number };
    assert.equal(receivedLine.received_quantity, 30);
    const receiptMovements = rawDb.prepare('SELECT COUNT(*) AS count FROM stock_movements_ledger WHERE idempotency_key = ?').get(`po_recv:${poRes.id}:SKU-ROP`) as { count: number };
    assert.equal(receiptMovements.count, 1);

    // 3. Locations CRUD
    await ledger.upsertLocation(d1, {
      code: 'KHO-A1',
      zone: 'DÃY A',
      description: 'Kệ A1',
      capacity: 500,
    });
    const locs = await ledger.listLocations(d1);
    assert.ok(locs.some((l) => l.code === 'KHO-A1'));
  });

  it('R39 PO receipts: accumulates distinct partial batches, replays once, caps ordered quantity and derives status', async () => {
    const rawDb = buildTestDb();
    try {
      const d1 = createD1(rawDb);
      const ledger = new InventoryLedgerService();
      rawDb.exec(`
        INSERT INTO inventory (id, sku, product_name, shelf_location, stock_quantity, reserved_quantity, min_stock_alert, updated_at)
        VALUES ('po-part-a', 'SKU-PO-A', 'PO A', 'A-01', 10, 0, 0, 1000),
               ('po-part-b', 'SKU-PO-B', 'PO B', 'A-02', 20, 0, 0, 1000);
      `);
      const po = await ledger.createPurchaseOrder(d1, {
        supplierName: 'Partial supplier',
        items: [{ sku: 'SKU-PO-A', quantity: 10, unitCost: 100 }, { sku: 'SKU-PO-B', quantity: 5, unitCost: 200 }],
        operatorId: 'admin',
      });

      await ledger.receivePurchaseOrder(d1, {
        poId: po.id, operatorId: 'lead', receiptId: 'batch-001',
        items: [{ sku: 'SKU-PO-A', receivedQuantity: 4 }],
      });
      let line = rawDb.prepare('SELECT received_quantity FROM purchase_order_items WHERE po_id = ? AND sku = ?').get(po.id, 'SKU-PO-A') as any;
      let header = rawDb.prepare('SELECT status FROM purchase_orders WHERE id = ?').get(po.id) as any;
      assert.equal(line.received_quantity, 4);
      assert.equal(header.status, 'PARTIALLY_RECEIVED');

      await ledger.receivePurchaseOrder(d1, {
        poId: po.id, operatorId: 'lead', receiptId: 'batch-001',
        items: [{ sku: 'SKU-PO-A', receivedQuantity: 4 }],
      });
      line = rawDb.prepare('SELECT received_quantity FROM purchase_order_items WHERE po_id = ? AND sku = ?').get(po.id, 'SKU-PO-A') as any;
      assert.equal(line.received_quantity, 4, 'same receipt ID must replay without incrementing');
      await assert.rejects(
        () => ledger.receivePurchaseOrder(d1, {
          poId: po.id, operatorId: 'lead', receiptId: 'batch-001',
          items: [{ sku: 'SKU-PO-A', receivedQuantity: 3 }],
        }),
        (err: any) => err instanceof InventoryLedgerError && err.code === 'RECEIPT_ID_REUSED'
      );

      await ledger.receivePurchaseOrder(d1, {
        poId: po.id, operatorId: 'lead', receiptId: 'batch-002',
        items: [{ sku: 'SKU-PO-A', receivedQuantity: 6 }, { sku: 'SKU-PO-B', receivedQuantity: 5 }],
      });
      await ledger.receivePurchaseOrder(d1, {
        poId: po.id, operatorId: 'lead', receiptId: 'batch-001',
        items: [{ sku: 'SKU-PO-A', receivedQuantity: 4 }],
      });
      const lines = rawDb.prepare('SELECT sku, received_quantity, quantity FROM purchase_order_items WHERE po_id = ? ORDER BY sku').all(po.id) as any[];
      assert.deepEqual(lines.map((row) => [row.sku, row.received_quantity, row.quantity]), [['SKU-PO-A', 10, 10], ['SKU-PO-B', 5, 5]]);
      header = rawDb.prepare('SELECT status FROM purchase_orders WHERE id = ?').get(po.id) as any;
      assert.equal(header.status, 'RECEIVED');

      const stockBefore = rawDb.prepare('SELECT stock_quantity FROM inventory WHERE sku = ?').get('SKU-PO-A') as any;
      const ledgerBefore = rawDb.prepare("SELECT COUNT(*) AS count FROM stock_movements_ledger WHERE movement_type = 'IMPORT_RECEIPT' AND sku = 'SKU-PO-A'").get() as any;
      await assert.rejects(
        () => ledger.receivePurchaseOrder(d1, {
          poId: po.id, operatorId: 'lead', receiptId: 'batch-003',
          items: [{ sku: 'SKU-PO-A', receivedQuantity: 1 }],
        }),
        (err: any) => err instanceof InventoryLedgerError && err.httpStatus === 409
      );
      const stockAfter = rawDb.prepare('SELECT stock_quantity FROM inventory WHERE sku = ?').get('SKU-PO-A') as any;
      const ledgerAfter = rawDb.prepare("SELECT COUNT(*) AS count FROM stock_movements_ledger WHERE movement_type = 'IMPORT_RECEIPT' AND sku = 'SKU-PO-A'").get() as any;
      assert.equal(stockAfter.stock_quantity, stockBefore.stock_quantity);
      assert.equal(ledgerAfter.count, ledgerBefore.count);

      const concurrentPo = await ledger.createPurchaseOrder(d1, {
        supplierName: 'Concurrent supplier', items: [{ sku: 'SKU-PO-B', quantity: 10, unitCost: 200 }], operatorId: 'admin',
      });
      const concurrentResults = await Promise.allSettled([
        ledger.receivePurchaseOrder(d1, { poId: concurrentPo.id, operatorId: 'lead', receiptId: 'race-1', items: [{ sku: 'SKU-PO-B', receivedQuantity: 6 }] }),
        ledger.receivePurchaseOrder(d1, { poId: concurrentPo.id, operatorId: 'lead', receiptId: 'race-2', items: [{ sku: 'SKU-PO-B', receivedQuantity: 6 }] }),
      ]);
      assert.equal(concurrentResults.filter((result) => result.status === 'fulfilled').length, 1);
      const concurrentLine = rawDb.prepare('SELECT received_quantity FROM purchase_order_items WHERE po_id = ?').get(concurrentPo.id) as any;
      assert.equal(concurrentLine.received_quantity, 6);
      const concurrentLedger = rawDb.prepare("SELECT COUNT(*) AS count FROM stock_movements_ledger WHERE movement_type = 'IMPORT_RECEIPT' AND po_receipt_id IN ('race-1', 'race-2')").get() as any;
      assert.equal(concurrentLedger.count, 1);
    } finally {
      rawDb.close();
    }
  });

  it('R39 PO receipts: fails closed until migration 0022 installs receipt event columns and triggers', async () => {
    const rawDb = buildTestDb('0021_shipping_label_print_history.sql');
    try {
      const ledger = new InventoryLedgerService();
      await assert.rejects(
        () => ledger.receivePurchaseOrder(createD1(rawDb), { poId: 'not-created', operatorId: 'admin' }),
        (err: any) => err instanceof InventoryLedgerError && err.code === 'MIGRATION_0022_REQUIRED' && err.httpStatus === 503
      );
    } finally {
      rawDb.close();
    }
  });

  it('B2-R36-F01: atomic CAS eliminates phantom ledger rows, retries cleanly, and survives timeout-after-commit idempotently', async () => {
    const rawDb = buildTestDb();
    const realD1 = createD1(rawDb);
    const ledger = new InventoryLedgerService();

    rawDb.exec(`
      INSERT INTO inventory (id, sku, product_name, shelf_location, stock_quantity, reserved_quantity, min_stock_alert, updated_at)
      VALUES
        ('inv-cas-1', 'SKU-CAS-RACE', 'Race SKU', 'A-01', 5, 0, 2, 1000),
        ('inv-cas-2', 'SKU-CAS-RETRY', 'Retry SKU', 'A-02', 10, 0, 2, 1000),
        ('inv-cas-3', 'SKU-CAS-TIMEOUT', 'Timeout SKU', 'A-03', 10, 0, 2, 1000);
    `);

    // 1. Phantom-ledger repro interleaving: concurrent actor reserves 4 -> our +4 must fail AND commit 0 ledger rows
    let raceInjected = false;
    const raceDb = {
      ...realD1,
      prepare(sql: string) {
        const stmt = realD1.prepare(sql);
        if (!/SELECT \* FROM inventory WHERE sku = \? LIMIT 1/i.test(sql)) return stmt;
        return {
          ...stmt,
          bind(...params: unknown[]) {
            const bound = stmt.bind(...params);
            return {
              ...bound,
              async first() {
                const prior = await bound.first();
                if (!raceInjected && params[0] === 'SKU-CAS-RACE') {
                  raceInjected = true;
                  rawDb.prepare('UPDATE inventory SET reserved_quantity = 4 WHERE sku = ?').run('SKU-CAS-RACE');
                }
                return prior;
              },
            };
          },
        };
      },
    } as any;

    await assert.rejects(
      async () => {
        await ledger.adjustStockAtomic(raceDb, {
          sku: 'SKU-CAS-RACE',
          idempotencyKey: 'race_key_001',
          deltaPhysical: 0,
          deltaReserved: 4,
          movementType: 'RESERVE',
          operatorId: 'op-1',
        });
      },
      (err: any) => err instanceof InventoryLedgerError && err.code === 'INSUFFICIENT_STOCK'
    );

    const ledgerAfterRace = rawDb
      .prepare("SELECT * FROM stock_movements_ledger WHERE idempotency_key = 'race_key_001'")
      .all();
    assert.equal(ledgerAfterRace.length, 0);
    const stockAfterRace = rawDb
      .prepare("SELECT stock_quantity, reserved_quantity FROM inventory WHERE sku = 'SKU-CAS-RACE'")
      .get() as any;
    assert.equal(stockAfterRace.stock_quantity, 5);
    assert.equal(stockAfterRace.reserved_quantity, 4);

    // Calling again with same key must NOT falsely replay a phantom entry
    await assert.rejects(
      async () => {
        await ledger.adjustStockAtomic(realD1, {
          sku: 'SKU-CAS-RACE',
          idempotencyKey: 'race_key_001',
          deltaPhysical: 0,
          deltaReserved: 4,
          movementType: 'RESERVE',
          operatorId: 'op-1',
        });
      },
      (err: any) => err instanceof InventoryLedgerError && err.code === 'INSUFFICIENT_STOCK'
    );

    // 2. Concurrent reserve that still leaves enough stock: retries CAS cleanly with accurate reserved_after
    let retryInjected = false;
    const retryDb = {
      ...realD1,
      prepare(sql: string) {
        const stmt = realD1.prepare(sql);
        if (!/SELECT \* FROM inventory WHERE sku = \? LIMIT 1/i.test(sql)) return stmt;
        return {
          ...stmt,
          bind(...params: unknown[]) {
            const bound = stmt.bind(...params);
            return {
              ...bound,
              async first() {
                const prior = await bound.first();
                if (!retryInjected && params[0] === 'SKU-CAS-RETRY') {
                  retryInjected = true;
                  rawDb.prepare('UPDATE inventory SET reserved_quantity = 2, updated_at = updated_at + 1 WHERE sku = ?').run('SKU-CAS-RETRY');
                }
                return prior;
              },
            };
          },
        };
      },
    } as any;

    const retryRes = await ledger.adjustStockAtomic(retryDb, {
      sku: 'SKU-CAS-RETRY',
      idempotencyKey: 'retry_key_001',
      deltaPhysical: 0,
      deltaReserved: 4,
      movementType: 'RESERVE',
      operatorId: 'op-1',
    });
    assert.equal(retryRes.replayed, false);
    assert.equal(retryRes.reservedAfter, 6);
    assert.equal(retryRes.availableAfter, 4);

    // 3. Exhausting MAX_CAS_ATTEMPTS (5) throws 409 INSUFFICIENT_STOCK with 0 ledger rows
    let alwaysLoseCount = 0;
    const alwaysLoseDb = {
      ...realD1,
      prepare(sql: string) {
        const stmt = realD1.prepare(sql);
        if (!/SELECT \* FROM inventory WHERE sku = \? LIMIT 1/i.test(sql)) return stmt;
        return {
          ...stmt,
          bind(...params: unknown[]) {
            const bound = stmt.bind(...params);
            return {
              ...bound,
              async first() {
                const prior = await bound.first();
                if (params[0] === 'SKU-CAS-RETRY') {
                  alwaysLoseCount++;
                  rawDb.prepare('UPDATE inventory SET updated_at = updated_at + 1 WHERE sku = ?').run('SKU-CAS-RETRY');
                }
                return prior;
              },
            };
          },
        };
      },
    } as any;

    await assert.rejects(
      async () => {
        await ledger.adjustStockAtomic(alwaysLoseDb, {
          sku: 'SKU-CAS-RETRY',
          idempotencyKey: 'always_lose_001',
          deltaPhysical: 0,
          deltaReserved: 1,
          movementType: 'RESERVE',
          operatorId: 'op-1',
        });
      },
      (err: any) => err instanceof InventoryLedgerError && err.code === 'INSUFFICIENT_STOCK' && err.httpStatus === 409
    );
    assert.equal(alwaysLoseCount, 5);
    assert.equal(
      rawDb.prepare("SELECT COUNT(*) as cnt FROM stock_movements_ledger WHERE idempotency_key = 'always_lose_001'").get().cnt,
      0
    );

    // 4. Ambiguous timeout after batch COMMIT: retry returns idempotent replay without double deduction
    let throwOnce = true;
    const timeoutDb = createD1(rawDb, {
      failBatch: false,
      throwAfterCommitWhen: (sqls) => {
        if (throwOnce && sqls.some((s) => s.includes('stock_movements_ledger'))) {
          throwOnce = false;
          return true;
        }
        return false;
      },
    });

    await assert.rejects(
      async () => {
        await ledger.adjustStockAtomic(timeoutDb, {
          sku: 'SKU-CAS-TIMEOUT',
          idempotencyKey: 'timeout_key_001',
          deltaPhysical: 0,
          deltaReserved: 3,
          movementType: 'RESERVE',
          operatorId: 'op-1',
        });
      },
      /simulated D1 timeout after commit/
    );

    const replayedAfterTimeout = await ledger.adjustStockAtomic(realD1, {
      sku: 'SKU-CAS-TIMEOUT',
      idempotencyKey: 'timeout_key_001',
      deltaPhysical: 0,
      deltaReserved: 3,
      movementType: 'RESERVE',
      operatorId: 'op-1',
    });
    assert.equal(replayedAfterTimeout.replayed, true);
    assert.equal(replayedAfterTimeout.reservedAfter, 3);
    assert.equal(
      (rawDb.prepare("SELECT reserved_quantity FROM inventory WHERE sku = 'SKU-CAS-TIMEOUT'").get() as any).reserved_quantity,
      3
    );
  });

  it('B2-R36-F02: all write paths and HTTP routes fail closed with MIGRATION_0009_REQUIRED (503) when 0009 is absent', async () => {
    const rawDb = buildTestDb('0008_order_event_sequencing.sql');
    const d1 = createD1(rawDb);
    const ledger = new InventoryLedgerService();

    const now = Date.now();
    rawDb.exec(`
      INSERT INTO inventory (id, sku, product_name, shelf_location, stock_quantity, reserved_quantity, min_stock_alert, cost_price, selling_price, updated_at)
      VALUES ('inv-pre', 'SKU-PRE-0009', 'Legacy SKU', 'A-01', 10, 0, 2, 10000, 20000, ${now});
      INSERT INTO purchase_orders (id, po_code, supplier_name, total_cost, status, created_at, updated_at)
      VALUES ('po-pre-1', 'PO001', 'Supplier', 10000, 'ORDERED', ${now}, ${now});
    `);

    const is503Missing0009 = (err: any) =>
      err instanceof InventoryLedgerError && err.code === 'MIGRATION_0009_REQUIRED' && err.httpStatus === 503;

    await assert.rejects(
      () =>
        ledger.adjustStockAtomic(d1, {
          sku: 'SKU-PRE-0009',
          idempotencyKey: 'pre0009_adj',
          deltaPhysical: 5,
          movementType: 'MANUAL_EDIT',
        }),
      is503Missing0009
    );
    await assert.rejects(
      () =>
        ledger.reserveStockForOrder(d1, {
          channel: 'shopee',
          shopId: 'shop-1',
          orderSn: 'ORD-PRE-1',
          items: [{ sku: 'SKU-PRE-0009', quantity: 2 }],
          operatorId: 'sys',
        }),
      is503Missing0009
    );
    await assert.rejects(
      () =>
        ledger.commitOrderFulfillment(d1, {
          channel: 'shopee',
          shopId: 'shop-1',
          orderSn: 'ORD-PRE-1',
          items: [{ sku: 'SKU-PRE-0009', quantity: 2 }],
          operatorId: 'sys',
        }),
      is503Missing0009
    );
    await assert.rejects(
      () =>
        ledger.releaseOrderReservation(d1, {
          channel: 'shopee',
          shopId: 'shop-1',
          orderSn: 'ORD-PRE-1',
          items: [{ sku: 'SKU-PRE-0009', quantity: 2 }],
          operatorId: 'sys',
        }),
      is503Missing0009
    );
    await assert.rejects(
      () =>
        ledger.restockReturnedOrder(d1, {
          channel: 'shopee',
          shopId: 'shop-1',
          orderSn: 'ORD-PRE-1',
          items: [{ sku: 'SKU-PRE-0009', quantity: 2 }],
          operatorId: 'sys',
        }),
      is503Missing0009
    );
    await assert.rejects(
      () =>
        ledger.upsertProduct(d1, {
          sku: 'SKU-NEW-PRE',
          productName: 'New Pre',
          stockQuantity: 5,
          operatorId: 'admin',
        }),
      is503Missing0009
    );
    await assert.rejects(
      () =>
        ledger.quickEditSku(d1, {
          sku: 'SKU-PRE-0009',
          stockQuantity: 15,
          sellingPrice: 25000,
          operatorId: 'admin',
        }),
      is503Missing0009
    );
    await assert.rejects(() => ledger.hideOrDeleteProduct(d1, 'SKU-PRE-0009', 'HIDE'), is503Missing0009);
    await assert.rejects(
      () =>
        ledger.createPurchaseOrder(d1, {
          supplierName: 'Supp 2',
          items: [{ sku: 'SKU-PRE-0009', quantity: 5, unitCost: 10000 }],
          operatorId: 'admin',
        }),
      is503Missing0009
    );
    await assert.rejects(
      () =>
        ledger.receivePurchaseOrder(d1, {
          poId: 'po-pre-1',
          operatorId: 'admin',
          items: [{ sku: 'SKU-PRE-0009', receivedQuantity: 5 }],
        }),
      is503Missing0009
    );
    await assert.rejects(
      () =>
        ledger.applyBulkAdjust(d1, {
          confirmed: true,
          items: [{ sku: 'SKU-PRE-0009', deltaStock: 5 }],
          operatorId: 'admin',
        }),
      is503Missing0009
    );
    await assert.rejects(() => ledger.rollbackBulkAdjust(d1, 'batch-pre-1', 'admin'), is503Missing0009);

    // Zero silent writes to inventory or purchase_orders
    assert.equal(
      (rawDb.prepare("SELECT stock_quantity FROM inventory WHERE sku = 'SKU-PRE-0009'").get() as any).stock_quantity,
      10
    );
    assert.equal((rawDb.prepare('SELECT COUNT(*) as cnt FROM purchase_orders').get() as any).cnt, 1);

    // HTTP route returns 503 with MIGRATION_0009_REQUIRED
    const app = new Hono<{ Bindings: any; Variables: any }>();
    app.use('*', async (c, next) => {
      c.env = { DB: d1 };
      c.set('staffClaims', { sub: 'admin-1', role: 'ADMIN', allowedShopIds: ['*'], email: 'a@shv.vn', fullName: 'Admin', iat: 1, exp: 9999999999 });
      return next();
    });
    app.route(
      '/api/v1/inventory',
      createInventoryRoutes({
        ledgerService: ledger,
        enforceRbac: () => {},
        isForbiddenError: () => false,
      })
    );

    const resProd = await app.request('/api/v1/inventory/products', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sku: 'SKU-NEW-PRE', productName: 'Test', stockQuantity: 5 }),
    });
    assert.equal(resProd.status, 503);
    const jsonProd = await resProd.json();
    assert.equal(jsonProd.error.code, 'MIGRATION_0009_REQUIRED');
    assert.equal(jsonProd.error.details.inventoryCode, 'MIGRATION_0009_REQUIRED');
  });

  it('B2-R36-F03: bulk adjust enforces confirmed:true, previewToken, shop/SKU scope, and all-or-nothing batch rollback', async () => {
    const rawDb = buildTestDb();
    const d1 = createD1(rawDb);
    const ledger = new InventoryLedgerService();
    const mappingSvc = new SkuMappingService();
    const staffAuth = new StaffAuthService('test-jwt-secret-min-32-characters-long!!');
    const now = Date.now();

    rawDb.exec(`
      INSERT INTO inventory (id, sku, product_name, shelf_location, stock_quantity, reserved_quantity, min_stock_alert, cost_price, selling_price, updated_at)
      VALUES
        ('inv-1', 'SKU-A1', 'Shop A Item 1', 'A-01', 20, 2, 5, 10000, 20000, ${now}),
        ('inv-2', 'SKU-A2', 'Shop A Item 2', 'A-02', 15, 0, 5, 10000, 20000, ${now}),
        ('inv-3', 'SKU-B1', 'Shop B Item 1', 'B-01', 30, 0, 5, 10000, 20000, ${now});
    `);
    await mappingSvc.upsertMapping(d1, {
      tenantId: 'default',
      masterSku: 'SKU-A1',
      shopId: 'shop-a',
      channel: 'shopee',
      externalItemId: 'ext-a1',
      externalSku: 'EXT-A1',
    });
    await mappingSvc.upsertMapping(d1, {
      tenantId: 'default',
      masterSku: 'SKU-A2',
      shopId: 'shop-a',
      channel: 'shopee',
      externalItemId: 'ext-a2',
      externalSku: 'EXT-A2',
    });
    await mappingSvc.upsertMapping(d1, {
      tenantId: 'default',
      masterSku: 'SKU-B1',
      shopId: 'shop-b',
      channel: 'shopee',
      externalItemId: 'ext-b1',
      externalSku: 'EXT-B1',
    });

    // 1. Service-level confirmed:false / non-boolean confirmation rejected BEFORE any DB mutation
    for (const badConfirmed of [false, undefined, 'true', 1]) {
      await assert.rejects(
        () =>
          ledger.applyBulkAdjust(d1, {
            confirmed: badConfirmed,
            items: [{ sku: 'SKU-A1', deltaStock: 5 }],
            operatorId: 'admin',
          }),
        (err: any) => err instanceof InventoryLedgerError && err.code === 'CONFIRMATION_REQUIRED' && err.httpStatus === 400
      );
    }
    assert.equal((rawDb.prepare("SELECT stock_quantity FROM inventory WHERE sku = 'SKU-A1'").get() as any).stock_quantity, 20);
    assert.equal((rawDb.prepare('SELECT COUNT(*) as cnt FROM stock_movements_ledger').get() as any).cnt, 0);

    // 1b. Direct-service omitted, blank, null, or requirePreviewToken:false MUST throw 400 PREVIEW_TOKEN_REQUIRED with zero DB mutation
    for (const badTokenPayload of [
      { confirmed: true, items: [{ sku: 'SKU-A1', deltaStock: 5 }], operatorId: 'admin' },
      { confirmed: true, previewToken: '', items: [{ sku: 'SKU-A1', deltaStock: 5 }], operatorId: 'admin' },
      { confirmed: true, previewToken: '   ', items: [{ sku: 'SKU-A1', deltaStock: 5 }], operatorId: 'admin' },
      { confirmed: true, previewToken: null, items: [{ sku: 'SKU-A1', deltaStock: 5 }], operatorId: 'admin' },
      { confirmed: true, requirePreviewToken: false, items: [{ sku: 'SKU-A1', deltaStock: 5 }], operatorId: 'admin' },
    ]) {
      await assert.rejects(
        () => ledger.applyBulkAdjust(d1, badTokenPayload),
        (err: any) => err instanceof InventoryLedgerError && err.code === 'PREVIEW_TOKEN_REQUIRED' && err.httpStatus === 400
      );
    }
    assert.equal((rawDb.prepare("SELECT stock_quantity FROM inventory WHERE sku = 'SKU-A1'").get() as any).stock_quantity, 20);
    assert.equal((rawDb.prepare('SELECT COUNT(*) as cnt FROM stock_movements_ledger').get() as any).cnt, 0);

    // 2. All-or-nothing multi-SKU batch: preview SKU-A1 (+10) & SKU-A2 (-10) while SKU-A2=15, then drop SKU-A2 to 5 -> ZERO partial mutation on SKU-A1
    const prevAtom = await ledger.previewBulkAdjust(d1, {
      items: [
        { sku: 'SKU-A1', deltaStock: 10 },
        { sku: 'SKU-A2', deltaStock: -10 },
      ],
    });
    assert.equal(prevAtom.valid, true);
    assert.ok(prevAtom.previewToken);
    rawDb.prepare('UPDATE inventory SET stock_quantity = 5, updated_at = ? WHERE sku = ?').run(now + 1, 'SKU-A2');

    await assert.rejects(
      () =>
        ledger.applyBulkAdjust(d1, {
          confirmed: true,
          previewToken: prevAtom.previewToken,
          items: [
            { sku: 'SKU-A1', deltaStock: 10 },
            { sku: 'SKU-A2', deltaStock: -10 },
          ],
          operatorId: 'admin',
        }),
      (err: any) => err instanceof InventoryLedgerError && err.code === 'INSUFFICIENT_STOCK'
    );
    assert.equal((rawDb.prepare("SELECT stock_quantity FROM inventory WHERE sku = 'SKU-A1'").get() as any).stock_quantity, 20);
    assert.equal((rawDb.prepare("SELECT stock_quantity FROM inventory WHERE sku = 'SKU-A2'").get() as any).stock_quantity, 5);
    assert.equal((rawDb.prepare('SELECT COUNT(*) as cnt FROM stock_movements_ledger').get() as any).cnt, 0);
    rawDb.prepare('UPDATE inventory SET stock_quantity = 15, updated_at = ? WHERE sku = ?').run(now + 2, 'SKU-A2');

    // 3. Mid-batch concurrent CAS conflict rolls back ALL SKUs in the batch atomically
    const prevConflict = await ledger.previewBulkAdjust(d1, {
      items: [
        { sku: 'SKU-A1', deltaStock: 10 },
        { sku: 'SKU-A2', deltaStock: -5 },
      ],
    });
    assert.equal(prevConflict.valid, true);
    assert.ok(prevConflict.previewToken);

    let midBatchConflictInjected = false;
    const conflictBatchDb = {
      ...d1,
      async batch(stmts: any[]) {
        if (!midBatchConflictInjected && stmts.some((s) => String(s.sql).includes('BULK_ADJUST'))) {
          midBatchConflictInjected = true;
          rawDb.prepare('UPDATE inventory SET stock_quantity = 1, updated_at = updated_at + 1 WHERE sku = ?').run('SKU-A2');
        }
        return d1.batch(stmts);
      },
    } as any;

    await assert.rejects(
      () =>
        ledger.applyBulkAdjust(conflictBatchDb, {
          confirmed: true,
          previewToken: prevConflict.previewToken,
          items: [
            { sku: 'SKU-A1', deltaStock: 10 },
            { sku: 'SKU-A2', deltaStock: -5 },
          ],
          operatorId: 'admin',
        }),
      (err: any) => err instanceof InventoryLedgerError && err.code === 'INSUFFICIENT_STOCK' && err.httpStatus === 409
    );
    assert.equal((rawDb.prepare("SELECT stock_quantity FROM inventory WHERE sku = 'SKU-A1'").get() as any).stock_quantity, 20);
    assert.equal((rawDb.prepare("SELECT stock_quantity FROM inventory WHERE sku = 'SKU-A2'").get() as any).stock_quantity, 1);
    assert.equal((rawDb.prepare('SELECT COUNT(*) as cnt FROM stock_movements_ledger').get() as any).cnt, 0);
    // Restore SKU-A2 to 15 for HTTP tests
    rawDb.prepare('UPDATE inventory SET stock_quantity = 15, updated_at = ? WHERE sku = ?').run(now + 10, 'SKU-A2');

    // 4. HTTP routes (/bulk-adjust/* AND /bulk-update/*) RBAC, confirmation, previewToken, and shop scoping
    let currentClaims: any = {
      sub: 'lead-a',
      email: 'leada@shv.vn',
      fullName: 'Lead A',
      role: 'WAREHOUSE_LEAD',
      allowedShopIds: ['shop-a'],
      iat: 1,
      exp: 9999999999,
    };

    const app = new Hono<{ Bindings: any; Variables: any }>();
    app.use('*', async (c, next) => {
      c.env = { DB: d1 };
      c.set('staffClaims', currentClaims);
      return next();
    });
    app.route(
      '/api/v1/inventory',
      createInventoryRoutes({
        ledgerService: ledger,
        skuMappingService: mappingSvc,
        enforceRbac: (c, opts) => {
          const claims = c.get('staffClaims');
          if (opts.allowedRoles?.length) staffAuth.assertRoleAccess(claims, opts.allowedRoles);
          if (opts.shopId) staffAuth.assertShopAccess(claims, opts.shopId);
        },
        isForbiddenError: (err) => {
          const msg = (err as Error)?.message || '';
          return msg.startsWith('SHOP_ACCESS_DENIED') || msg.startsWith('ROLE_ACCESS_DENIED');
        },
      })
    );

    // 4a. Non-admin role (OPERATOR) rejected with 403
    currentClaims = { ...currentClaims, role: 'OPERATOR', allowedShopIds: ['*'] };
    const resRole = await app.request('/api/v1/inventory/bulk-adjust/apply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirmed: true, previewToken: 'tok', items: [{ sku: 'SKU-A1', deltaStock: 5 }] }),
    });
    assert.equal(resRole.status, 403);

    // 4b. WAREHOUSE_LEAD scoped to shop-a cannot bulk-update shop-b or SKU-B1
    currentClaims = { ...currentClaims, role: 'WAREHOUSE_LEAD', allowedShopIds: ['shop-a'] };
    const resShopHeader = await app.request('/api/v1/inventory/bulk-update/apply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        confirmed: true,
        previewToken: 'tok',
        shopId: 'shop-b',
        items: [{ sku: 'SKU-B1', deltaStock: 5 }],
      }),
    });
    assert.equal(resShopHeader.status, 403);

    const prevB = await ledger.previewBulkAdjust(d1, { items: [{ sku: 'SKU-B1', deltaStock: 5 }] });
    assert.equal(prevB.valid, true);
    const resCrossShopSku = await app.request('/api/v1/inventory/bulk-adjust/apply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        confirmed: true,
        previewToken: prevB.previewToken,
        items: [{ sku: 'SKU-B1', deltaStock: 5 }],
      }),
    });
    assert.equal(resCrossShopSku.status, 403);

    // 4c. Route rejects confirmed:false (400) and missing previewToken (400)
    const resUnconf = await app.request('/api/v1/inventory/bulk-adjust/apply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirmed: false, previewToken: 'tok', items: [{ sku: 'SKU-A1', deltaStock: 5 }] }),
    });
    assert.equal(resUnconf.status, 400);
    assert.equal((await resUnconf.json()).error.details.inventoryCode, 'CONFIRMATION_REQUIRED');

    const resNoTok = await app.request('/api/v1/inventory/bulk-update/apply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirmed: true, items: [{ sku: 'SKU-A1', deltaStock: 5 }] }),
    });
    assert.equal(resNoTok.status, 400);
    assert.equal((await resNoTok.json()).error.details.inventoryCode, 'PREVIEW_TOKEN_REQUIRED');

    // 4d. Preview -> stale token (409) -> fresh preview -> confirmed apply (200) -> idempotent replay (200) -> rollback (200)
    const resPrev = await app.request('/api/v1/inventory/bulk-adjust/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        shopId: 'shop-a',
        items: [
          { sku: 'SKU-A1', deltaStock: 5 },
          { sku: 'SKU-A2', deltaStock: -3 },
        ],
      }),
    });
    assert.equal(resPrev.status, 200);
    const prevJson = await resPrev.json();
    assert.equal(prevJson.data.valid, true);
    assert.ok(prevJson.data.previewToken);

    const resBadTok = await app.request('/api/v1/inventory/bulk-adjust/apply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        confirmed: true,
        previewToken: 'blkprev_tampered_0000',
        shopId: 'shop-a',
        items: [
          { sku: 'SKU-A1', deltaStock: 5 },
          { sku: 'SKU-A2', deltaStock: -3 },
        ],
      }),
    });
    assert.equal(resBadTok.status, 409);
    assert.equal((await resBadTok.json()).error.details.inventoryCode, 'PREVIEW_TOKEN_MISMATCH');

    const batchId = 'batch-r36-shop-a-01';
    const applyBody = {
      confirmed: true,
      previewToken: prevJson.data.previewToken,
      batchId,
      shopId: 'shop-a',
      items: [
        { sku: 'SKU-A1', deltaStock: 5 },
        { sku: 'SKU-A2', deltaStock: -3 },
      ],
    };
    const resApply = await app.request('/api/v1/inventory/bulk-adjust/apply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(applyBody),
    });
    assert.equal(resApply.status, 200);
    const applyJson = await resApply.json();
    assert.equal(applyJson.data.updatedCount, 2);
    assert.equal((rawDb.prepare("SELECT stock_quantity FROM inventory WHERE sku = 'SKU-A1'").get() as any).stock_quantity, 25);
    assert.equal((rawDb.prepare("SELECT stock_quantity FROM inventory WHERE sku = 'SKU-A2'").get() as any).stock_quantity, 12);

    // Idempotent replay via /bulk-update/apply returns replayed:true without double mutating stock
    const resReplay = await app.request('/api/v1/inventory/bulk-update/apply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(applyBody),
    });
    assert.equal(resReplay.status, 200);
    const replayJson = await resReplay.json();
    assert.equal(replayJson.data.replayed, true);
    assert.equal((rawDb.prepare("SELECT stock_quantity FROM inventory WHERE sku = 'SKU-A1'").get() as any).stock_quantity, 25);

    // Atomic rollback via /bulk-adjust/rollback restores both SKUs
    const resRb = await app.request('/api/v1/inventory/bulk-adjust/rollback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ batchId, shopId: 'shop-a' }),
    });
    assert.equal(resRb.status, 200);
    assert.equal((rawDb.prepare("SELECT stock_quantity FROM inventory WHERE sku = 'SKU-A1'").get() as any).stock_quantity, 20);
    assert.equal((rawDb.prepare("SELECT stock_quantity FROM inventory WHERE sku = 'SKU-A2'").get() as any).stock_quantity, 15);
  });

  it('B5-SLICE1B: listProducts returns activePools + pool_balances; quickEditSku updates metadata, safe SKU rename, and Cach A multi-pool stock', async () => {
    const rawDb = buildTestDb();
    const d1 = createD1(rawDb);
    const ledger = new InventoryLedgerService();
    const now = Date.now();

    rawDb.exec(`
      INSERT INTO inventory_pools (id, name, operation_id, created_by, created_at)
      VALUES
        ('pool-nha', 'KHO NHÀ', 'op_p1', 'u_admin', ${now}),
        ('pool-91', 'KHO 91/16', 'op_p2', 'u_admin', ${now + 1});
      INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, created_at, updated_at)
      VALUES ('shop-1', 'shop-1', 'shopee', 'Shop 1', 'ACTIVE', ${now}, ${now});
      INSERT INTO sku_channel_mappings (id, tenant_id, master_sku, shop_id, channel, external_item_id, external_sku, updated_at)
      VALUES ('map-1', 't-1', 'OLD-SKU-1', 'shop-1', 'shopee', 'item-1', 'EXT-1', ${now});
      INSERT INTO purchase_order_items (id, po_id, sku, quantity, unit_cost, received_quantity, created_at)
      VALUES ('poi-1', 'po-1', 'OLD-SKU-1', 20, 19000, 0, ${now});
    `);

    await ledger.upsertProduct(d1, {
      sku: 'OLD-SKU-1',
      productName: 'Tên cũ SP',
      shelfLocation: 'A-01',
      stockQuantity: 0,
      minStockAlert: 5,
      sellingPrice: 85000,
      costPrice: 19000,
    });
    await ledger.upsertProduct(d1, {
      sku: 'TAKEN-SKU',
      productName: 'Đã tồn tại',
      shelfLocation: 'B-01',
      stockQuantity: 1,
      minStockAlert: 2,
      sellingPrice: 50000,
      costPrice: 10000,
    });

    // Duplicate newSku rejected 409
    await assert.rejects(
      () => ledger.quickEditSku(d1, { sku: 'OLD-SKU-1', newSku: 'TAKEN-SKU', operatorId: 'u_admin' }),
      /SKU_ALREADY_EXISTS/
    );

    // Increase + rename + update metadata & Cách A multi-pool: KHO 1 = 10, KHO 2 = 5, shared = 2 => total = 17
    const r1 = await ledger.quickEditSku(d1, {
      sku: 'OLD-SKU-1',
      newSku: 'NEW-SKU-1',
      productName: 'Tên mới SP 1',
      shelfLocation: 'Kệ C-09',
      minStockAlert: 8,
      sellingPrice: 99000,
      costPrice: 22000,
      poolBalances: [
        { poolId: 'pool-nha', quantity: 10 },
        { poolId: 'pool-91', quantity: 5 },
      ],
      sharedQuantity: 2,
      operatorId: 'u_admin',
    });
    assert.equal(r1.success, true);
    assert.equal(r1.sku, 'NEW-SKU-1');
    assert.equal(r1.renamed, true);

    const invRow = rawDb.prepare("SELECT * FROM inventory WHERE sku = 'NEW-SKU-1'").get() as any;
    assert.equal(invRow.product_name, 'Tên mới SP 1');
    assert.equal(invRow.shelf_location, 'Kệ C-09');
    assert.equal(invRow.min_stock_alert, 8);
    assert.equal(invRow.selling_price, 99000);
    assert.equal(invRow.cost_price, 22000);
    assert.equal(invRow.stock_quantity, 17);
    assert.equal(rawDb.prepare("SELECT master_sku FROM sku_channel_mappings WHERE id = 'map-1'").get().master_sku, 'NEW-SKU-1');
    assert.equal(rawDb.prepare("SELECT sku FROM purchase_order_items WHERE id = 'poi-1'").get().sku, 'NEW-SKU-1');

    const listed = await ledger.listProducts(d1, { search: 'NEW-SKU-1' });
    assert.equal(listed.activePools?.length, 2);
    assert.equal(listed.items[0].pool_balances?.length, 2);

    // Rebalance + zero pool-nha: KHO 1 = 0, KHO 2 = 8, shared = 0 => total = 8
    const r2 = await ledger.quickEditSku(d1, {
      sku: 'NEW-SKU-1',
      poolBalances: [
        { poolId: 'pool-nha', quantity: 0 },
        { poolId: 'pool-91', quantity: 8 },
      ],
      sharedQuantity: 0,
      operatorId: 'u_admin',
    });
    assert.equal(r2.sku, 'NEW-SKU-1');
    assert.equal((rawDb.prepare("SELECT stock_quantity FROM inventory WHERE sku = 'NEW-SKU-1'").get() as any).stock_quantity, 8);
    assert.equal(rawDb.prepare("SELECT quantity FROM inventory_pool_draft_balances WHERE master_sku = 'NEW-SKU-1' AND pool_id = 'pool-nha'").get(), undefined);
    assert.equal((rawDb.prepare("SELECT quantity FROM inventory_pool_draft_balances WHERE master_sku = 'NEW-SKU-1' AND pool_id = 'pool-91'").get() as any).quantity, 8);

    // Active reservation blocks rename (409 SKU_HAS_ACTIVE_RESERVATION)
    rawDb.exec("UPDATE inventory SET reserved_quantity = 1 WHERE sku = 'NEW-SKU-1'");
    await assert.rejects(
      () => ledger.quickEditSku(d1, { sku: 'NEW-SKU-1', newSku: 'FAIL-RENAME', operatorId: 'u_admin' }),
      /SKU_HAS_ACTIVE_RESERVATION/
    );

    // Invalid poolBalances rejects BEFORE rename/stock mutation (no partial rename)
    rawDb.exec("UPDATE inventory SET reserved_quantity = 0 WHERE sku = 'NEW-SKU-1'");
    await assert.rejects(
      () => ledger.quickEditSku(d1, {
        sku: 'NEW-SKU-1',
        newSku: 'SHOULD-NOT-RENAME',
        poolBalances: [{ poolId: 'pool-nha', quantity: -1 }],
        operatorId: 'u_admin',
      }),
      /INVALID_POOL_INPUT/
    );
    assert.ok(rawDb.prepare("SELECT sku FROM inventory WHERE sku = 'NEW-SKU-1'").get());
    assert.equal(rawDb.prepare("SELECT sku FROM inventory WHERE sku = 'SHOULD-NOT-RENAME'").get(), undefined);

    // P1-01 + P1-03: Migration 0015 trigger abort (POOL_ALLOCATION_STALE) maps to HTTP 409 and never partially renames SKU
    rawDb.exec("INSERT INTO inventory_pool_draft_balances (pool_id, master_sku, quantity) VALUES ('pool-nha', 'NEW-SKU-1', 10)");
    await assert.rejects(
      () => ledger.quickEditSku(d1, {
        sku: 'NEW-SKU-1',
        newSku: 'NO-RENAME-ON-409',
        poolBalances: [
          { poolId: 'pool-nha', quantity: 5 },
          { poolId: 'pool-91', quantity: 0 },
        ],
        sharedQuantity: 3,
        operatorId: 'u_admin',
      }),
      (err: any) => err?.httpStatus === 409 && err?.code === 'POOL_ALLOCATION_STALE'
    );
    assert.ok(rawDb.prepare("SELECT sku FROM inventory WHERE sku = 'NEW-SKU-1'").get());
    assert.equal(rawDb.prepare("SELECT sku FROM inventory WHERE sku = 'NO-RENAME-ON-409'").get(), undefined);

    // P1-03: Missing pool draft balance schema returns 503 POOL_SCHEMA_UNAVAILABLE before rename
    rawDb.exec('DROP TABLE inventory_pool_draft_balances');
    await assert.rejects(
      () => ledger.quickEditSku(d1, {
        sku: 'NEW-SKU-1',
        newSku: 'NO-RENAME-ON-503',
        poolBalances: [{ poolId: 'pool-nha', quantity: 1 }],
        operatorId: 'u_admin',
      }),
      (err: any) => err?.httpStatus === 503 && err?.code === 'POOL_SCHEMA_UNAVAILABLE'
    );
    assert.ok(rawDb.prepare("SELECT sku FROM inventory WHERE sku = 'NEW-SKU-1'").get());
    assert.equal(rawDb.prepare("SELECT sku FROM inventory WHERE sku = 'NO-RENAME-ON-503'").get(), undefined);

    // P1-03: FULFILLED order reservation components block SKU rename (409 SKU_HAS_ACTIVE_RESERVATION)
    const fulDb = buildTestDb('0015_inventory_pool_drafts.sql');
    try {
      const fulD1 = createD1(fulDb);
      await ledger.upsertProduct(fulD1, {
        sku: 'FULFILLED-SKU',
        productName: 'SP Đã Xuất Kho',
        shelfLocation: 'A-02',
        stockQuantity: 10,
        minStockAlert: 2,
        sellingPrice: 50000,
        costPrice: 10000,
      });
      fulDb.exec(`
        CREATE TABLE inventory_order_reservations (id TEXT PRIMARY KEY, state TEXT);
        CREATE TABLE inventory_order_reservation_components (reservation_id TEXT, master_sku TEXT);
        INSERT INTO inventory_order_reservations (id, state) VALUES ('res-ful-1', 'FULFILLED');
        INSERT INTO inventory_order_reservation_components (reservation_id, master_sku) VALUES ('res-ful-1', 'FULFILLED-SKU');
      `);
      await assert.rejects(
        () => ledger.quickEditSku(fulD1, { sku: 'FULFILLED-SKU', newSku: 'RENAMED-FUL', operatorId: 'u_admin' }),
        (err: any) => err?.httpStatus === 409 && err?.code === 'SKU_HAS_ACTIVE_RESERVATION'
      );
      assert.ok(fulDb.prepare("SELECT sku FROM inventory WHERE sku = 'FULFILLED-SKU'").get());
    } finally {
      fulDb.close();
    }
  });

  it('Slice 1C: POST /recipes/auto-activate-exact and POST /catalog/sync-page auto-link exact 1:1 SKUs', async () => {
    const rawDb = buildTestDb();
    const d1 = createD1(rawDb);
    const ledger = new InventoryLedgerService();
    const mappingSvc = new SkuMappingService();
    const invSvc = new InventoryService(mappingSvc);

    rawDb.exec(`
      INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, created_at, updated_at)
      VALUES ('s-sp', 'sp-101', 'shopee', 'Shopee 101', 'ACTIVE', 1000, 1000);
      INSERT INTO inventory (id, sku, product_name, shelf_location, stock_quantity, reserved_quantity, min_stock_alert, updated_at)
      VALUES ('inv-k1', 'SP-MATCHED', 'Khớp Sẵn', 'A-01', 25, 0, 5, 1000);
    `);

    const mockRegistry = {
      has: (ch: string) => ch === 'shopee',
      resolve: () => ({
        fetchProducts: async () => ({
          channelId: 'shopee',
          shopId: 'sp-101',
          hasMore: false,
          products: [
            { externalItemId: '9001', externalVariantId: '1', externalSku: 'SP-MATCHED', title: 'SP Trùng Mã', variantName: null, price: 45000, stockQuantity: 9, stockSource: 'SHOPEE_AVAILABLE', status: 'NORMAL' },
            { externalItemId: '9002', externalVariantId: '2', externalSku: 'SP-UNMATCHED', title: 'SP Chưa Có', variantName: null, price: 30000, stockQuantity: 3, stockSource: 'SHOPEE_AVAILABLE', status: 'NORMAL' },
          ],
        }),
      }),
    } as any;

    let currentRole = 'ADMIN';
    const app = new Hono<any>();
    app.use('*', async (c, next) => {
      c.set('staffClaims', { sub: 'owner-1', role: currentRole, allowedShopIds: ['*'] });
      await next();
    });
    app.route('/api/v1/inventory', createInventoryRoutes({
      ledgerService: ledger,
      inventoryService: invSvc,
      skuMappingService: mappingSvc,
      connectorRegistry: mockRegistry,
      resolveCatalogAuth: async (_c, q) => ({ channelId: q.channel, shopId: q.shopId, credentials: { channelId: q.channel, shopId: q.shopId } } as any),
      enforceRbac: (_c, { allowedRoles }) => {
        if (!allowedRoles.includes(currentRole)) {
          const err: any = new Error('Forbidden');
          err.status = 403;
          throw err;
        }
      },
      isForbiddenError: (err: any) => err?.status === 403,
    }));

    try {
      // Non-ADMIN 403
      currentRole = 'STAFF';
      const forbiddenRes = await app.request('/api/v1/inventory/recipes/auto-activate-exact', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      }, { DB: d1 });
      assert.equal(forbiddenRes.status, 403);

      // Sync page auto-activates SP-MATCHED cleanly
      currentRole = 'ADMIN';
      const syncRes = await app.request('/api/v1/inventory/catalog/sync-page', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channel: 'shopee', shopId: 'sp-101', expectedRevision: 0 }),
      }, { DB: d1 });
      assert.equal(syncRes.status, 200);
      const syncData = (await syncRes.json() as any).data;
      assert.equal(syncData.autoActivated.activatedCount, 1);
      assert.equal(syncData.autoActivated.unmatchedCount, 1);

      const catAfter = await mappingSvc.listCatalogVariants(d1, { channel: 'shopee', shopId: 'sp-101', limit: 10 });
      assert.equal(catAfter.items[0].mappingState, 'ACTIVE');
      assert.equal(catAfter.items[1].mappingState, 'PENDING_MAPPING');

      // Explicit POST /recipes/auto-activate-exact after creating SP-UNMATCHED links the second item
      rawDb.exec("INSERT INTO inventory (id, sku, product_name, stock_quantity, reserved_quantity, min_stock_alert, updated_at) VALUES ('inv-k2', 'SP-UNMATCHED', 'Vừa Tạo', 0, 0, 5, 2000)");
      const actRes = await app.request('/api/v1/inventory/recipes/auto-activate-exact', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channel: 'shopee', shopId: 'sp-101' }),
      }, { DB: d1 });
      assert.equal(actRes.status, 200);
      assert.equal((await actRes.json() as any).data.activatedCount, 1);

      // Unknown shop returns 404
      const missingRes = await app.request('/api/v1/inventory/recipes/auto-activate-exact', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channel: 'shopee', shopId: 'no-such-shop' }),
      }, { DB: d1 });
      assert.equal(missingRes.status, 404);
    } finally {
      rawDb.close();
    }
  });

  it('Slice 1C Round 2: POST /catalog/sync-page chunks >200 variants & POST /products createOnly prevents stock reset on conflict', async () => {
    const rawDb = buildTestDb();
    const d1 = createD1(rawDb);
    const ledger = new InventoryLedgerService();
    const mappingSvc = new SkuMappingService();
    const invSvc = new InventoryService(mappingSvc);

    rawDb.exec(`
      INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, created_at, updated_at)
      VALUES ('s-sp2', 'sp-205', 'shopee', 'Shopee 205', 'ACTIVE', 1000, 1000);
      INSERT INTO inventory (id, sku, product_name, shelf_location, stock_quantity, reserved_quantity, cost_price, min_stock_alert, updated_at)
      VALUES
        ('inv-c1', 'SKU_CHUNK_1', 'Chunk First', 'A-01', 42, 0, 15000, 5, 1000),
        ('inv-c2', 'SKU_CHUNK_205', 'Chunk Tail', 'A-02', 18, 0, 12000, 5, 1000);
    `);

    const bigProducts = Array.from({ length: 205 }, (_, idx) => {
      const n = idx + 1;
      const extSku = n === 1 ? 'SKU_CHUNK_1' : n === 205 ? 'SKU_CHUNK_205' : `SKU_MISS_${n}`;
      return {
        externalItemId: String(50000 + n),
        externalVariantId: '1',
        externalSku: extSku,
        title: `Variant ${n}`,
        variantName: null,
        price: 55000,
        stockQuantity: 10,
        stockSource: 'SHOPEE_AVAILABLE',
        status: 'NORMAL',
      };
    });

    const app = new Hono<any>();
    app.use('*', async (c, next) => {
      c.set('staffClaims', { sub: 'owner-1', role: 'ADMIN', allowedShopIds: ['*'] });
      await next();
    });
    app.route('/api/v1/inventory', createInventoryRoutes({
      ledgerService: ledger,
      inventoryService: invSvc,
      skuMappingService: mappingSvc,
      connectorRegistry: {
        has: (ch: string) => ch === 'shopee',
        resolve: () => ({ fetchProducts: async () => ({ channelId: 'shopee', shopId: 'sp-205', hasMore: false, products: bigProducts }) }),
      } as any,
      resolveCatalogAuth: async (_c, q) => ({ channelId: q.channel, shopId: q.shopId, credentials: { channelId: q.channel, shopId: q.shopId } } as any),
      enforceRbac: () => {},
      isForbiddenError: () => false,
    }));

    try {
      const syncRes = await app.request('/api/v1/inventory/catalog/sync-page', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channel: 'shopee', shopId: 'sp-205', expectedRevision: 0 }),
      }, { DB: d1 });
      assert.equal(syncRes.status, 200);
      const syncJson = (await syncRes.json() as any).data;
      assert.equal(syncJson.autoActivated.scannedCount, 205);
      assert.equal(syncJson.autoActivated.activatedCount, 2, 'Both chunk 1 (1) and chunk 2 (205) must activate');

      // P1-04: createOnly: true returns 409 SKU_ALREADY_EXISTS and preserves existing stock_quantity & cost_price
      const conflictRes = await app.request('/api/v1/inventory/products', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sku: 'SKU_CHUNK_1',
          productName: 'Attempt Reset',
          stockQuantity: 0,
          costPrice: 0,
          minStockAlert: 5,
          createOnly: true,
        }),
      }, { DB: d1 });
      assert.equal(conflictRes.status, 409);
      const errBody = await conflictRes.json() as any;
      assert.equal(errBody?.error?.details?.inventoryCode, 'SKU_ALREADY_EXISTS');
      const rowAfter = rawDb.prepare("SELECT stock_quantity, cost_price FROM inventory WHERE sku = 'SKU_CHUNK_1'").get() as any;
      assert.equal(rowAfter.stock_quantity, 42);
      assert.equal(rowAfter.cost_price, 15000);
    } finally {
      rawDb.close();
    }
  });

  it('Catalog search, mappingState filter, draftComponents & masterSkuMeta roundtrip cleanly', async () => {
    const rawDb = buildTestDb();
    const d1 = createD1(rawDb);
    const invSvc = new InventoryService();
    const ledger = new InventoryLedgerService();
    const mappingSvc = new SkuMappingService();
    rawDb.prepare(`
      INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, created_at, updated_at)
      VALUES ('shop-search-1', 'shopee', 'sp-search', 'Shopee Search Test', 'ACTIVE', 1700000000000, 1700000000000)
    `).run();
    rawDb.prepare(`
      INSERT INTO inventory (id, sku, product_name, shelf_location, stock_quantity, reserved_quantity, min_stock_alert, selling_price, cost_price, updated_at)
      VALUES
        ('inv-s1', 'SKU_KEO_50', 'Keo Chống Thấm 50ml', 'A-01', 40, 5, 5, 75000, 30000, 1700000000000),
        ('inv-s2', 'SKU_VOI_360', 'Vòi Rửa 360 Độ Inox', 'A-02', 22, 2, 5, 45000, 20000, 1700000000000),
        ('inv-s3', 'SKU_VOI_PRO', 'Vòi Rửa Bản Pro', 'A-03', 10, 0, 5, 69000, 32000, 1700000000000)
    `).run();
    await mappingSvc.saveCatalogPage(d1, {
      channelId: 'shopee',
      shopId: 'sp-search',
      hasMore: false,
      products: [
        { externalItemId: '501', externalVariantId: '5011', externalSku: 'SKU_KEO_50', title: 'Keo đa năng', variantName: 'Tuýp 50ml', status: 'NORMAL', price: 75000, stockQuantity: 35, stockSource: 'SHOPEE_AVAILABLE', imageUrl: 'https://example.test/501.png' },
        { externalItemId: '502', externalVariantId: '5021', externalSku: 'COMBO_KEO_2', title: 'Keo siêu dính', variantName: 'Combo 2 tuýp', status: 'NORMAL', price: 140000, stockQuantity: 10, stockSource: 'SHOPEE_AVAILABLE', imageUrl: 'https://example.test/502.png' },
        { externalItemId: '503', externalVariantId: '5031', externalSku: 'SKU_VOI_360', title: 'Vòi nước bồn rửa', variantName: 'Inox mờ', status: 'NORMAL', price: 45000, stockQuantity: 20, stockSource: 'SHOPEE_AVAILABLE', imageUrl: 'https://example.test/503.png' },
      ],
    }, { operationId: 'seed-search-1', expectedRevision: 0, cursor: null });
    // Variant 502: DRAFT (2x SKU_KEO_50)
    await mappingSvc.saveVariantRecipe(d1, {
      channel: 'shopee', shopId: 'sp-search', itemId: '502', variantId: '5021',
      expectedVersion: 0, operationId: 'op-502-v1',
      components: [{ masterSku: 'SKU_KEO_50', quantity: 2 }],
    }, 'owner-1');
    // Variant 503: ACTIVE v1 (1x SKU_VOI_360), then newer draft v2 (2x SKU_VOI_PRO)
    await mappingSvc.saveVariantRecipe(d1, {
      channel: 'shopee', shopId: 'sp-search', itemId: '503', variantId: '5031',
      expectedVersion: 0, operationId: 'op-503-v1',
      components: [{ masterSku: 'SKU_VOI_360', quantity: 1 }],
    }, 'owner-1');
    await mappingSvc.activateVariantRecipe(d1, {
      channel: 'shopee', shopId: 'sp-search', itemId: '503', variantId: '5031',
      version: 1, operationId: 'op-503-act',
    }, 'owner-1');
    await mappingSvc.saveVariantRecipe(d1, {
      channel: 'shopee', shopId: 'sp-search', itemId: '503', variantId: '5031',
      expectedVersion: 1, operationId: 'op-503-v2',
      components: [{ masterSku: 'SKU_VOI_PRO', quantity: 2 }],
    }, 'owner-1');

    const app = new Hono<any>();
    app.use('*', async (c, next) => {
      c.set('staffClaims', { sub: 'owner-1', role: 'ADMIN', allowedShopIds: ['*'] });
      await next();
    });
    app.route('/api/v1/inventory', createInventoryRoutes({
      ledgerService: ledger, inventoryService: invSvc, skuMappingService: mappingSvc,
      enforceRbac: () => {}, isForbiddenError: () => false,
    }));

    try {
      // 1) Search by variantName ("Combo") filters cleanly before LIMIT and returns draftComponents + masterSkuMeta
      const r1 = await app.request('/api/v1/inventory/catalog?channel=shopee&shopId=sp-search&search=Combo&limit=10', { method: 'GET' }, { DB: d1 });
      assert.equal(r1.status, 200);
      const d1Data = (await r1.json() as any).data;
      assert.equal(d1Data.items.length, 1);
      assert.equal(d1Data.items[0].externalItemId, '502');
      assert.deepEqual(d1Data.items[0].draftComponents, [{ masterSku: 'SKU_KEO_50', quantity: 2 }]);
      assert.equal(d1Data.masterSkuMeta['SKU_KEO_50'].productName, 'Keo Chống Thấm 50ml');
      assert.equal(d1Data.masterSkuMeta['SKU_KEO_50'].available, 35);

      // 2) Search by linked component SKU ("SKU_VOI_PRO") finds 503 via draft/active component join
      const r2 = await app.request('/api/v1/inventory/catalog?channel=shopee&shopId=sp-search&search=SKU_VOI_PRO', { method: 'GET' }, { DB: d1 });
      assert.equal(r2.status, 200);
      const d2Data = (await r2.json() as any).data;
      assert.equal(d2Data.items.length, 1);
      assert.equal(d2Data.items[0].externalItemId, '503');
      assert.deepEqual(d2Data.items[0].activeComponents, [{ masterSku: 'SKU_VOI_360', quantity: 1 }]);
      assert.deepEqual(d2Data.items[0].draftComponents, [{ masterSku: 'SKU_VOI_PRO', quantity: 2 }]);
      assert.equal(d2Data.masterSkuMeta['SKU_VOI_360'].available, 20);
      assert.equal(d2Data.masterSkuMeta['SKU_VOI_PRO'].available, 10);

      // 3) mappingState=PENDING_MAPPING returns strictly unmapped item 501 with matchedMasterSku meta
      const r3 = await app.request('/api/v1/inventory/catalog?channel=shopee&shopId=sp-search&mappingState=PENDING_MAPPING', { method: 'GET' }, { DB: d1 });
      assert.equal(r3.status, 200);
      const d3Data = (await r3.json() as any).data;
      assert.equal(d3Data.items.length, 1);
      assert.equal(d3Data.items[0].externalItemId, '501');
      assert.equal(d3Data.masterSkuMeta['SKU_KEO_50'].available, 35);
    } finally {
      rawDb.close();
    }
  });

  it('POST /api/v1/inventory/recipes/unlink: ADMIN unlinks ACTIVE variant, preserves immutable history, moves to PENDING_MAPPING, and rejects non-ADMIN (403)', async () => {
    const rawDb = buildTestDb();
    const d1 = createD1(rawDb);
    const invSvc = new InventoryService();
    const ledger = new InventoryLedgerService();
    const mappingSvc = new SkuMappingService();
    rawDb.prepare(`
      INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, created_at, updated_at)
      VALUES ('shop-unlink-1', 'tiktok', 'tt-unlink-1', 'TikTok Unlink Shop', 'ACTIVE', 1700000000000, 1700000000000)
    `).run();
    rawDb.prepare(`
      INSERT INTO inventory (id, sku, product_name, shelf_location, stock_quantity, reserved_quantity, min_stock_alert, selling_price, cost_price, updated_at)
      VALUES
        ('inv-u1', 'SKU_OLD', 'Old SKU', 'A-01', 15, 0, 5, 50000, 20000, 1700000000000),
        ('inv-u2', 'SKU_NEW', 'New SKU', 'A-02', 30, 0, 5, 65000, 25000, 1700000000000)
    `).run();
    await mappingSvc.saveCatalogPage(d1, {
      channelId: 'tiktok',
      shopId: 'tt-unlink-1',
      hasMore: false,
      products: [
        { externalItemId: '701', externalVariantId: '7011', externalSku: 'SKU_OLD', title: 'San pham go', variantName: 'Loai A', status: 'NORMAL', price: 55000, stockQuantity: 10, stockSource: 'TIKTOK_SELLER_CENTER_REPORTED' },
      ],
    }, { operationId: 'seed-unlink-1', expectedRevision: 0, cursor: null });
    await mappingSvc.saveVariantRecipe(d1, {
      channel: 'tiktok', shopId: 'tt-unlink-1', itemId: '701', variantId: '7011',
      expectedVersion: 0, operationId: 'op-u-v1',
      components: [{ masterSku: 'SKU_OLD', quantity: 1 }],
    }, 'owner-1');
    await mappingSvc.activateVariantRecipe(d1, {
      channel: 'tiktok', shopId: 'tt-unlink-1', itemId: '701', variantId: '7011',
      version: 1, operationId: 'op-u-act1',
    }, 'owner-1');

    let callerRole = 'STAFF';
    const app = new Hono<any>();
    app.use('*', async (c, next) => {
      c.set('staffClaims', { sub: 'staff-1', role: callerRole, allowedShopIds: ['*'] });
      await next();
    });
    app.route('/api/v1/inventory', createInventoryRoutes({
      ledgerService: ledger, inventoryService: invSvc, skuMappingService: mappingSvc,
      enforceRbac: (c, opts) => {
        const claims = c.get('staffClaims') as { role: string };
        if (opts.allowedRoles && !opts.allowedRoles.includes(claims.role)) {
          throw Object.assign(new Error('FORBIDDEN'), { httpStatus: 403 });
        }
      },
      isForbiddenError: (err) => Boolean(err && (err as any).httpStatus === 403),
    }));

    try {
      const staffRes = await app.request('/api/v1/inventory/recipes/unlink', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channel: 'tiktok', shopId: 'tt-unlink-1', itemId: '701', variantId: '7011' }),
      }, { DB: d1 });
      assert.equal(staffRes.status, 403);

      callerRole = 'ADMIN';
      const unlinkRes = await app.request('/api/v1/inventory/recipes/unlink', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channel: 'tiktok', shopId: 'tt-unlink-1', itemId: '701', variantId: '7011' }),
      }, { DB: d1 });
      assert.equal(unlinkRes.status, 200);
      const unlinkBody = (await unlinkRes.json() as any).data;
      assert.equal(unlinkBody.unlinked, true);
      assert.equal(unlinkBody.removedActive, true);
      assert.equal(unlinkBody.latestVersion, 1);
      assert.equal(unlinkBody.state, 'PENDING_MAPPING');

      // Immutable version 1 remains in recipe_versions while active_recipe_versions row is removed
      const verCount = (rawDb.prepare(`SELECT COUNT(*) AS cnt FROM inventory_variant_recipe_versions WHERE channel='tiktok' AND shop_id='tt-unlink-1' AND item_id='701' AND variant_id='7011'`).get() as any).cnt;
      const actCount = (rawDb.prepare(`SELECT COUNT(*) AS cnt FROM inventory_active_recipe_versions WHERE channel='tiktok' AND shop_id='tt-unlink-1' AND item_id='701' AND variant_id='7011'`).get() as any).cnt;
      assert.equal(verCount, 1);
      assert.equal(actCount, 0);

      // Catalog listing moves variant out of ACTIVE/DRAFT to PENDING_MAPPING
      const pendRes = await app.request('/api/v1/inventory/catalog?channel=tiktok&shopId=tt-unlink-1&mappingState=PENDING_MAPPING', { method: 'GET' }, { DB: d1 });
      assert.equal(pendRes.status, 200);
      const pendData = (await pendRes.json() as any).data;
      assert.equal(pendData.items.length, 1);
      assert.equal(pendData.items[0].mappingState, 'PENDING_MAPPING');
      assert.equal(pendData.items[0].unlinkedManually, true);
      assert.deepEqual(pendData.items[0].activeComponents, []);
      assert.deepEqual(pendData.items[0].draftComponents, []);

      // GET /recipes surfaces PENDING_MAPPING + unlinkedManually + latestVersion=1 for safe v2 save
      const recRes = await app.request('/api/v1/inventory/recipes?channel=tiktok&shopId=tt-unlink-1&itemId=701&variantId=7011', { method: 'GET' }, { DB: d1 });
      assert.equal(recRes.status, 200);
      const recData = (await recRes.json() as any).data;
      assert.equal(recData.state, 'PENDING_MAPPING');
      assert.equal(recData.unlinkedManually, true);
      assert.equal(recData.latestVersion, 1);
      assert.equal(recData.activeVersion, null);
    } finally {
      rawDb.close();
    }
  });

  it('Unlink persists across sync-page and bulk auto-activate-exact, and allows manual or allowRelink recovery', async () => {
    const rawDb = buildTestDb();
    const d1 = createD1(rawDb);
    const invSvc = new InventoryService();
    const ledger = new InventoryLedgerService();
    const mappingSvc = new SkuMappingService();
    rawDb.prepare(`
      INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, created_at, updated_at)
      VALUES ('shop-relink-1', 'lazada', 'lzd-rel-1', 'Lazada Relink Shop', 'ACTIVE', 1700000000000, 1700000000000)
    `).run();
    rawDb.prepare(`
      INSERT INTO inventory (id, sku, product_name, shelf_location, stock_quantity, reserved_quantity, min_stock_alert, selling_price, cost_price, updated_at)
      VALUES
        ('inv-r1', 'SKU_REL_1', 'SP 1', 'A-01', 20, 0, 5, 10000, 5000, 1700000000000),
        ('inv-r2', 'SKU_REL_2', 'SP 2', 'A-02', 20, 0, 5, 10000, 5000, 1700000000000),
        ('inv-r3', 'SKU_REL_2_OTHER', 'SP Other', 'A-03', 20, 0, 5, 10000, 5000, 1700000000000)
    `).run();

    let pageRev = 0;
    const sampleProducts = [
      { externalItemId: '801', externalVariantId: '8011', externalSku: 'SKU_REL_1', title: 'Item 1', variantName: null, status: 'NORMAL', price: 10000, stockQuantity: 20, stockSource: 'LAZADA_REPORTED' as const },
      { externalItemId: '802', externalVariantId: '8021', externalSku: 'SKU_REL_2', title: 'Item 2', variantName: null, status: 'NORMAL', price: 10000, stockQuantity: 20, stockSource: 'LAZADA_REPORTED' as const },
    ];
    const connectorRegistry = {
      has: (ch: string) => ch === 'lazada',
      resolve: () => ({
        fetchProducts: async () => {
          pageRev += 1;
          return { channelId: 'lazada', shopId: 'lzd-rel-1', hasMore: false, products: sampleProducts.map(p => ({ ...p, price: p.price + pageRev })) };
        },
      }),
    } as any;

    const app = new Hono<any>();
    app.use('*', async (c, next) => {
      c.set('staffClaims', { sub: 'owner-1', role: 'ADMIN', allowedShopIds: ['*'] });
      await next();
    });
    app.route('/api/v1/inventory', createInventoryRoutes({
      ledgerService: ledger, inventoryService: invSvc, skuMappingService: mappingSvc,
      connectorRegistry,
      resolveCatalogAuth: async () => ({ channelId: 'lazada', shopId: 'lzd-rel-1', credentials: { channelId: 'lazada', shopId: 'lzd-rel-1' } as any }),
      enforceRbac: () => {}, isForbiddenError: () => false,
    }));

    try {
      // Initial sync-page auto-activates both 801 & 802 to v1
      const s1 = await app.request('/api/v1/inventory/catalog/sync-page', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channel: 'lazada', shopId: 'lzd-rel-1', expectedRevision: 0 }),
      }, { DB: d1 });
      assert.equal(s1.status, 200);
      assert.equal((await s1.json() as any).data.autoActivated.activatedCount, 2);

      // Unlink 801; update 802 manually to a different SKU (v2) then unlink 802 as well
      await mappingSvc.unlinkVariantRecipe(d1, { channel: 'lazada', shopId: 'lzd-rel-1', itemId: '801', variantId: '8011' }, 'owner-1');
      await mappingSvc.saveVariantRecipe(d1, {
        channel: 'lazada', shopId: 'lzd-rel-1', itemId: '802', variantId: '8021',
        expectedVersion: 1, operationId: 'op-802-v2',
        components: [{ masterSku: 'SKU_REL_2_OTHER', quantity: 1 }],
      }, 'owner-1');
      await mappingSvc.activateVariantRecipe(d1, {
        channel: 'lazada', shopId: 'lzd-rel-1', itemId: '802', variantId: '8021',
        version: 2, operationId: 'op-802-act2',
      }, 'owner-1');
      await mappingSvc.unlinkVariantRecipe(d1, { channel: 'lazada', shopId: 'lzd-rel-1', itemId: '802', variantId: '8021' }, 'owner-1');

      // Resync page with restart=true must preserve $.manualUnlinkAt and NOT auto-reactivate 801 or 802
      const s2 = await app.request('/api/v1/inventory/catalog/sync-page', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channel: 'lazada', shopId: 'lzd-rel-1', expectedRevision: 1, restart: true }),
      }, { DB: d1 });
      assert.equal(s2.status, 200);
      const s2Body = (await s2.json() as any).data;
      assert.equal(s2Body.autoActivated.activatedCount, 0);
      assert.equal(s2Body.autoActivated.skippedManualUnlinkCount, 2);

      // Bulk auto-activate without allowRelink skips both
      const bulkRes = await app.request('/api/v1/inventory/recipes/auto-activate-exact', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channel: 'lazada', shopId: 'lzd-rel-1' }),
      }, { DB: d1 });
      assert.equal(bulkRes.status, 200);
      const bulkBody = (await bulkRes.json() as any).data;
      assert.equal(bulkBody.activatedCount, 0);
      assert.equal(bulkBody.skippedManualUnlinkCount, 2);

      // Explicit single-variant relink on 802 (where latest v2 was SKU_REL_2_OTHER) creates v3 for SKU_REL_2 and activates
      const relink802 = await app.request('/api/v1/inventory/recipes/auto-activate-exact', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channel: 'lazada', shopId: 'lzd-rel-1', variants: [{ itemId: '802', variantId: '8021' }], allowRelink: true }),
      }, { DB: d1 });
      assert.equal(relink802.status, 200);
      assert.equal((await relink802.json() as any).data.activatedCount, 1);

      // Manual save + activate on 801 (expectedVersion=1 -> v2) clears manualUnlinkAt and reaches ACTIVE v2
      const save801 = await app.request('/api/v1/inventory/recipes', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channel: 'lazada', shopId: 'lzd-rel-1', itemId: '801', variantId: '8011',
          expectedVersion: 1, operationId: 'op-801-v2',
          components: [{ masterSku: 'SKU_REL_2', quantity: 2 }],
        }),
      }, { DB: d1 });
      assert.equal(save801.status, 201);
      const act801 = await app.request('/api/v1/inventory/recipes/activate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channel: 'lazada', shopId: 'lzd-rel-1', itemId: '801', variantId: '8011', version: 2 }),
      }, { DB: d1 });
      assert.equal(act801.status, 200);
      const flags801 = await mappingSvc.getCatalogVariantFlags(d1, { channel: 'lazada', shopId: 'lzd-rel-1', itemId: '801', variantId: '8011' });
      assert.equal(flags801.manualUnlinkAt, null);
    } finally {
      rawDb.close();
    }
  });

  it('Safe unique case-insensitive LOWER(sku) matching matches unique 1:1 variants and fails closed on colliding SKUs', async () => {
    const rawDb = buildTestDb();
    const d1 = createD1(rawDb);
    const mappingSvc = new SkuMappingService();
    rawDb.prepare(`
      INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, created_at, updated_at)
      VALUES ('shop-ci-1', 'tiktok', 'tt-ci-1', 'TikTok Case Shop', 'ACTIVE', 1700000000000, 1700000000000)
    `).run();
    rawDb.prepare(`
      INSERT INTO inventory (id, sku, product_name, shelf_location, stock_quantity, reserved_quantity, min_stock_alert, selling_price, cost_price, updated_at)
      VALUES
        ('inv-ci-1', '162115_COMBO_3_LO_YUHAO_268G', 'Yuhao Combo 3 Lo', 'A-01', 233, 0, 10, 99000, 45000, 1700000000000),
        ('inv-dup-1', 'case_dup', 'Dup Lower', 'A-02', 5, 0, 1, 10000, 5000, 1700000000000),
        ('inv-dup-2', 'CASE_DUP', 'Dup Upper', 'A-03', 8, 0, 1, 10000, 5000, 1700000000000)
    `).run();
    await mappingSvc.saveCatalogPage(d1, {
      channelId: 'tiktok',
      shopId: 'tt-ci-1',
      hasMore: false,
      products: [
        { externalItemId: '901', externalVariantId: '9011', externalSku: '162115_combo_3_lo_yuhao_268g', title: 'Yuhao 3 Lo', variantName: null, status: 'NORMAL', price: 99000, stockQuantity: 50, stockSource: 'TIKTOK_SELLER_CENTER_REPORTED' },
        { externalItemId: '902', externalVariantId: '9021', externalSku: 'Case_Dup', title: 'Ambiguous Case', variantName: null, status: 'NORMAL', price: 10000, stockQuantity: 5, stockSource: 'TIKTOK_SELLER_CENTER_REPORTED' },
        { externalItemId: '903', externalVariantId: '9031', externalSku: 'CASE_DUP', title: 'Exact Match Over Collision', variantName: null, status: 'NORMAL', price: 10000, stockQuantity: 8, stockSource: 'TIKTOK_SELLER_CENTER_REPORTED' },
      ],
    }, { operationId: 'seed-ci-1', expectedRevision: 0, cursor: null });

    try {
      const catBefore = await mappingSvc.listCatalogVariants(d1, { channel: 'tiktok', shopId: 'tt-ci-1', limit: 20 });
      const byItem = new Map(catBefore.items.map((x: any) => [x.externalItemId, x]));
      assert.equal(byItem.get('901').matchedMasterSku, '162115_COMBO_3_LO_YUHAO_268G');
      assert.equal(byItem.get('902').matchedMasterSku, null, 'Colliding LOWER(sku) with no exact match must fail closed');
      assert.equal(byItem.get('903').matchedMasterSku, 'CASE_DUP', 'Exact-case match still resolves deterministically');

      const autoRes = await mappingSvc.autoActivateExactCatalogMappings(d1, { channel: 'tiktok', shopId: 'tt-ci-1' }, 'owner-1');
      assert.equal(autoRes.activatedCount, 2, 'Unique lowercase->UPPERCASE pair and exact-case pair both activate');
      assert.equal(autoRes.unmatchedCount, 1, 'Mixed-case colliding variant stays unlinked');

      const catAfter = await mappingSvc.listCatalogVariants(d1, { channel: 'tiktok', shopId: 'tt-ci-1', limit: 20 });
      const afterByItem = new Map(catAfter.items.map((x: any) => [x.externalItemId, x]));
      assert.equal(afterByItem.get('901').mappingState, 'ACTIVE');
      assert.deepEqual(afterByItem.get('901').activeComponents, [{ masterSku: '162115_COMBO_3_LO_YUHAO_268G', quantity: 1 }]);
      assert.equal(afterByItem.get('902').mappingState, 'PENDING_MAPPING');
      assert.equal(afterByItem.get('903').mappingState, 'ACTIVE');
    } finally {
      rawDb.close();
    }
  });

  it('FE UX contract: promotes catalog tab, renders filter pills + unlink confirms, clears picker query, quick-create & guards userEdited', async () => {
    const rootEl = { innerHTML: '' };
    const apiCalls: Array<{ method: string; url: string; body: any }> = [];
    let item102Unlinked = false;
    let resolveDelayedRecipe: ((v: any) => void) | null = null;
    const delayedRecipePromise = new Promise<any>((res) => { resolveDelayedRecipe = res; });

    const sandbox: Record<string, any> = {
      console, setTimeout, clearTimeout, Date, Math, JSON, Number, String, Boolean, Array, Object, Set, Map, RegExp, Error, Promise,
      encodeURIComponent, decodeURIComponent, URLSearchParams,
      innerWidth: 1366,
      localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
      sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
      __OMIHUB_LIVE_STATE__: { shops: [{ channel: 'lazada', shop_id: 'lzd-fe-1', shop_name: 'Lazada FE' }] },
      document: {
        activeElement: null,
        body: { appendChild: () => {} },
        getElementById: (id: string) => (id === 'inventory-dynamic-root' || id === 'warehouse-inventory-root' ? rootEl : null),
        createElement: () => ({ id: '', className: '', style: {}, innerHTML: '', appendChild: () => {}, remove: () => {} }),
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener: () => {},
        removeEventListener: () => {},
      },
      omihubLiveApi: {
        request: async (method: string, url: string, opts: any = {}) => {
          apiCalls.push({ method, url, body: opts?.body ? JSON.parse(JSON.stringify(opts.body)) : null });
          if (method === 'GET' && url.startsWith('/api/v1/inventory/products?')) {
            return {
              status: 200, ok: true,
              json: {
                success: true,
                data: {
                  items: [
                    { sku: '162115_COMBO_3_LO_YUHAO_268G', product_name: 'Yuhao 3 Lo', stock_quantity: 50, reserved_quantity: 2, available_stock: 48, status: 'ACTIVE' },
                    { sku: 'OTHER_SKU', product_name: 'SP Khac', stock_quantity: 12, reserved_quantity: 0, available_stock: 12, status: 'ACTIVE' },
                  ],
                  total: 2, tabCounts: { all: 2, active: 2, lowStock: 0, outOfStock: 0, hidden: 0 },
                },
              },
            };
          }
          if (method === 'GET' && url.startsWith('/api/v1/inventory/catalog?')) {
            return {
              status: 200, ok: true,
              json: {
                success: true,
                data: {
                  channel: 'lazada', shopId: 'lzd-fe-1',
                  items: [
                    {
                      externalItemId: '101', externalVariantId: '1011', externalSku: 'UNMATCHED_LZD_SKU',
                      title: 'Tui Dong Hang 40x60', variantName: 'Combo 2 cuon', price: 45000, stockQuantity: 99,
                      matchedMasterSku: '162115_COMBO_3_LO_YUHAO_268G', mappingState: 'PENDING_MAPPING',
                    },
                    item102Unlinked
                      ? {
                          externalItemId: '102', externalVariantId: '1021', externalSku: 'LINKED_SKU',
                          title: 'SP Da Lien Ket', variantName: 'Mac dinh', price: 90000, stockQuantity: 10,
                          mappingState: 'PENDING_MAPPING', unlinkedManually: true, draftVersion: 1, activeVersion: null,
                          activeComponents: [], draftComponents: [],
                        }
                      : {
                          externalItemId: '102', externalVariantId: '1021', externalSku: 'LINKED_SKU',
                          title: 'SP Da Lien Ket', variantName: 'Mac dinh', price: 90000, stockQuantity: 10,
                          mappingState: 'ACTIVE', activeVersion: 1, activeComponents: [{ masterSku: 'OTHER_SKU', quantity: 1 }],
                        },
                  ],
                  masterSkuMeta: { OTHER_SKU: { productName: 'SP Khac', available: 12 } },
                  nextCursor: null,
                },
              },
            };
          }
          if (method === 'GET' && url === '/api/v1/inventory/pools?limit=50') {
            return { status: 200, ok: true, json: { success: true, data: { items: [], nextCursor: null } } };
          }
          if (method === 'GET' && url === '/api/v1/shops') {
            return { status: 200, ok: true, json: { success: true, data: [{ channel: 'lazada', shop_id: 'lzd-fe-1', shop_name: 'Lazada FE' }] } };
          }
          if (method === 'GET' && url.startsWith('/api/v1/inventory/recipes?')) {
            return delayedRecipePromise;
          }
          if (method === 'POST' && url === '/api/v1/inventory/products') {
            return { status: 201, ok: true, json: { success: true, data: { sku: opts.body.sku } } };
          }
          if (method === 'POST' && url === '/api/v1/inventory/recipes/unlink') {
            if (opts?.body?.itemId === '102') item102Unlinked = true;
            return { status: 200, ok: true, json: { success: true, data: { unlinked: true, latestVersion: 1, state: 'PENDING_MAPPING' } } };
          }
          return { status: 200, ok: true, json: { success: true, data: {} } };
        },
      },
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;

    const feDir = path.resolve(import.meta.dirname, '../../apps/fe/js/inventory');
    for (const f of ['inventory-core-state.js', 'inventory-ledger.js', 'inventory-subtabs-mobile.js', 'inventory-shop-pool-view.js', 'warehouse-inventory.js']) {
      vm.runInNewContext(readFileSync(path.join(feDir, f), 'utf8'), sandbox);
    }

    const inv = sandbox.OmiHubInventory;
    await inv.init();
    // Main tab bar promotes #r35-ws-catalog with advancedOpen still false
    assert.equal(inv.getState().advancedOpen, false);
    assert.ok(rootEl.innerHTML.includes('id="r35-ws-catalog"'));

    await inv.setWorkspace('catalog');
    assert.equal(inv.getState().advancedOpen, false, 'Opening catalog tab keeps advanced tools bar collapsed');
    assert.ok(rootEl.innerHTML.includes('shv-cat-filter-pills'));
    assert.ok(rootEl.innerHTML.includes('Gỡ liên kết'));

    // Row inline 2-step unlink confirm & PENDING_MAPPING filter persistence (even with preserved historical draftVersion)
    inv.requestCatalogUnlink('lazada', 'lzd-fe-1', '102', '1021');
    assert.ok(rootEl.innerHTML.includes('data-action="confirm-unlink"'));
    const unlinkedOk = await inv.unlinkCatalogRecipe('lazada', 'lzd-fe-1', '102', '1021');
    assert.equal(unlinkedOk, true);
    assert.ok(apiCalls.some(c => c.method === 'POST' && c.url === '/api/v1/inventory/recipes/unlink' && c.body.itemId === '102'));
    assert.equal(inv.getState().catalog.items[1].mappingState, 'PENDING_MAPPING');
    assert.equal(inv.getState().catalog.items[1].unlinkedManually, true);

    await inv.setCatalogMappingFilter('PENDING_MAPPING');
    assert.ok(rootEl.innerHTML.includes('data-catalog-item="102"'), 'Unlinked item with historical draftVersion must appear under PENDING_MAPPING filter');
    await inv.setCatalogMappingFilter('ALL');

    // Open modal while GET /recipes is delayed: input must NOT prefill externalSku & quick pick must survive delayed loadRecipe
    const openPromise = inv.bindCatalogVariantToRecipe('lazada', 'lzd-fe-1', '101', '1011');
    await new Promise(r => setTimeout(r, 10));
    assert.ok(!rootEl.innerHTML.includes('value="UNMATCHED_LZD_SKU"'), 'Picker search must stay empty, not pre-filled with externalSku');
    assert.ok(rootEl.innerHTML.includes('id="r35-sku-suggestion-banner"'));
    assert.ok(rootEl.innerHTML.includes('id="r35-btn-open-quick-create-sku"'));
    assert.ok(rootEl.innerHTML.includes('id="r35-btn-recipe-save-activate"'));
    assert.ok(rootEl.innerHTML.includes('Lưu liên kết'));

    // Quick-create inside modal creates SKU and selects it (userEdited=true)
    inv.toggleQuickCreateSkuInModal(true);
    inv.setQuickCreateSkuField('quickCreateSku', 'NEW_QUICK_40X60');
    await inv.submitQuickCreateSkuInModal();
    assert.equal(inv.getState().recipes.components[0].masterSku, 'NEW_QUICK_40X60');

    // Now delayed GET /recipes arrives with PENDING_MAPPING; userEdited guard MUST preserve NEW_QUICK_40X60
    resolveDelayedRecipe!({
      status: 200, ok: true,
      json: { success: true, data: { recipe: null, state: 'PENDING_MAPPING', latestVersion: 0, unlinkedManually: false, matchedMasterSku: '162115_COMBO_3_LO_YUHAO_268G' } },
    });
    await openPromise;
    assert.equal(inv.getState().recipes.components[0].masterSku, 'NEW_QUICK_40X60');
  });
});
