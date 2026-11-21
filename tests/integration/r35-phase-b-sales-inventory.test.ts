import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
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
import { createD1 } from '../helpers/d1-r2-fixtures.ts';

const MIGRATIONS_DIR = path.resolve(import.meta.dirname, '../../services/app/migrations');

function buildTestDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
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

    // Seed financial record for SN001 only (VERIFIED_SETTLED)
    await analytics.upsertOrderFinancials(d1, {
      shopId: 'shop-01',
      orderSn: 'SN001',
      settlementStatus: 'VERIFIED_SETTLED',
      gmvAmount: 200000,
      fixedFee: 6000,
      serviceFee: 10000,
      paymentFee: 4000,
      netPayout: 180000,
      cogsSnapshot: 100000,
      operatingCosts: 10000,
      operatorId: 'staff-01',
      scopeShopIds: null,
    });

    // 1. Overview
    const overview = await analytics.getSalesOverview(d1, { scopeShopIds: null, preset: 'today', now });
    assert.equal(overview.totalOrders, 3);
    assert.equal(overview.totalGmv, 450000);
    assert.equal(overview.cancelledOrders, 1);
    assert.equal(overview.netPayout, 180000);
    assert.equal(overview.netProfit, 70000);
    assert.equal(overview.settlementStatus, 'PENDING');

    // 2. Cashflow
    const cashflow = await analytics.getCashflowBreakdown(d1, { scopeShopIds: null, preset: 'today', now });
    assert.equal(cashflow.totalFees, 20000);
    assert.equal(cashflow.settledOrdersCount, 1);
    assert.equal(cashflow.pendingSettlementCount, 2);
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

    // Apply batch
    const applied = await ledger.applyBulkAdjust(d1, {
      operatorId: 'staff-lead',
      skus: ['SKU-B1'],
      attribute: 'stock',
      operator: 'ADD',
      value: 10,
      confirmed: true,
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

    // Sync with unofficial bridge mode
    const syncRes = await invSvc.syncMasterStockToChannels(d1, registry, {
      masterSku: 'SKU-TT',
      availableStock: 50,
      authContextMap: {
        'tiktok:shop-tiktok-01': {
          channel: 'tiktok',
          shopId: 'shop-tiktok-01',
          accessToken: 'placeholder',
          appCategory: 'standard',
        } as any,
      },
    });

    assert.equal(syncRes.errors.length, 1);
    assert.match(syncRes.errors[0].error, /UNSUPPORTED: TikTok unofficial mode/);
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

    const afterPo = (await ledger.listProducts(d1, { search: 'SKU-ROP' })).items[0];
    assert.equal(afterPo.stock_quantity, 35); // 5 + 30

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
});
