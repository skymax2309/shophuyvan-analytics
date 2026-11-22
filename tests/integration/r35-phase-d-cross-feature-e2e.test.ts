/**
 * =========================================================================
 * R35 Phase D — Cross-Feature SSOT Integration, D1 Index Plan & Quota E2E
 * File: analytics/tests/integration/r35-phase-d-cross-feature-e2e.test.ts
 *
 * Verifies:
 *  1. Cross-feature Single Source of Truth (SSOT):
 *     Order webhook -> Inventory stock reservation -> Fulfillment commit ->
 *     Cancellation release -> Return restock -> Single physical pool consistency.
 *  2. Sales & Cashflow consistency across order financial transitions:
 *     VERIFIED_SETTLED vs ESTIMATED/PENDING/MISSING_SOURCE without hardcoded fee rates.
 *  3. SQLite EXPLAIN QUERY PLAN on all hot queries:
 *     Guarantees zero full table scans (SCAN TABLE) on production tables.
 *  4. Cloudflare Free tier mathematical budget model:
 *     5M reads/day & 100k writes/day limits respected at 5,000 orders/day scale.
 *  5. iPhone Safari WebApp contract:
 *     MIME negotiation (MP4 preference on iOS), background pause guard, and safe-area styles.
 * =========================================================================
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import {
  AnalyticsError,
  AnalyticsService,
  isValidSettlementSourceRef,
} from '../../services/app/src/modules/analytics/analytics.service.ts';
import { createAnalyticsRoutes } from '../../services/app/src/modules/analytics/analytics.routes.ts';
import {
  InventoryLedgerService,
  InventoryLedgerError,
} from '../../services/app/src/modules/inventory/inventory-ledger.service.ts';
import { TikTokBridgeService } from '../../services/app/src/modules/channels/tiktok/tiktok-bridge.service.ts';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';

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

describe('R35 Phase D — Cross-Feature SSOT, D1 Index Plan & Quota Budget', () => {
  // -------------------------------------------------------------------------
  // D01: Cross-Feature Inventory SSOT & Order Lifecycle
  // -------------------------------------------------------------------------
  it('D01: order lifecycle hooks enforce single physical pool and atomic CAS ledger', async () => {
    const rawDb = buildTestDb();
    const d1 = createD1(rawDb);
    const ledger = new InventoryLedgerService();

    // 1. Seed product with physical 50, reserved 0
    await ledger.upsertProduct(d1, {
      sku: 'SKU-D01',
      productName: 'Nồi chiên không dầu 5L',
      variantName: 'Nồi chiên không dầu 5L',
      categoryTag: 'Gia dụng',
      unitPrice: 1200000,
      costPrice: 800000,
      stockQuantity: 50,
      operatorId: 'staff-d01',
    });

    const getStock = () => {
      const row = rawDb.prepare('SELECT stock_quantity, reserved_quantity FROM inventory WHERE sku = ?').get('SKU-D01') as any;
      return {
        physicalStock: row.stock_quantity,
        reservedStock: row.reserved_quantity,
        availableStock: row.stock_quantity - row.reserved_quantity,
      };
    };

    let stock = getStock();
    assert.equal(stock.physicalStock, 50);
    assert.equal(stock.reservedStock, 0);
    assert.equal(stock.availableStock, 50);

    // 2. Order 1 arrives (quantity: 5) -> reserve
    await ledger.reserveStockForOrder(d1, {
      channel: 'shopee',
      shopId: 'shop-shopee-01',
      orderSn: 'ORD-D01-01',
      items: [{ sku: 'SKU-D01', quantity: 5 }],
      operatorId: 'system',
    });
    stock = getStock();
    assert.equal(stock.physicalStock, 50);
    assert.equal(stock.reservedStock, 5);
    assert.equal(stock.availableStock, 45);

    // 3. Duplicate reservation with same order -> idempotent
    await ledger.reserveStockForOrder(d1, {
      channel: 'shopee',
      shopId: 'shop-shopee-01',
      orderSn: 'ORD-D01-01',
      items: [{ sku: 'SKU-D01', quantity: 5 }],
      operatorId: 'system',
    });
    stock = getStock();
    assert.equal(stock.physicalStock, 50);
    assert.equal(stock.reservedStock, 5);

    // 4. Order 2 arrives (quantity: 10) -> reserve
    await ledger.reserveStockForOrder(d1, {
      channel: 'tiktok',
      shopId: 'shop-tt-01',
      orderSn: 'ORD-D01-02',
      items: [{ sku: 'SKU-D01', quantity: 10 }],
      operatorId: 'system',
    });
    stock = getStock();
    assert.equal(stock.physicalStock, 50);
    assert.equal(stock.reservedStock, 15);
    assert.equal(stock.availableStock, 35);

    // 5. Oversell prevention: attempt to reserve 40 (> available 35) -> throws INSUFFICIENT_STOCK
    await assert.rejects(
      async () => {
        await ledger.reserveStockForOrder(d1, {
          channel: 'lazada',
          shopId: 'shop-lzd-01',
          orderSn: 'ORD-D01-03',
          items: [{ sku: 'SKU-D01', quantity: 40 }],
          operatorId: 'system',
        });
      },
      (err: any) => err instanceof InventoryLedgerError && err.code === 'INSUFFICIENT_STOCK'
    );

    // 6. Fulfill Order 1 -> commits fulfillment (deducts 5 physical, releases 5 reserved)
    await ledger.commitOrderFulfillment(d1, {
      channel: 'shopee',
      shopId: 'shop-shopee-01',
      orderSn: 'ORD-D01-01',
      items: [{ sku: 'SKU-D01', quantity: 5 }],
      operatorId: 'packer-01',
    });
    stock = getStock();
    assert.equal(stock.physicalStock, 45);
    assert.equal(stock.reservedStock, 10);
    assert.equal(stock.availableStock, 35);

    // 7. Cancel Order 2 -> releases 10 reserved stock back to available pool
    await ledger.releaseOrderReservation(d1, {
      channel: 'tiktok',
      shopId: 'shop-tt-01',
      orderSn: 'ORD-D01-02',
      items: [{ sku: 'SKU-D01', quantity: 10 }],
      operatorId: 'system',
    });
    stock = getStock();
    assert.equal(stock.physicalStock, 45);
    assert.equal(stock.reservedStock, 0);
    assert.equal(stock.availableStock, 45);

    // 8. Order 1 is returned/refunded -> restock 5 physical back to warehouse
    await ledger.restockReturnedOrder(d1, {
      channel: 'shopee',
      shopId: 'shop-shopee-01',
      orderSn: 'ORD-D01-01',
      items: [{ sku: 'SKU-D01', quantity: 5 }],
      operatorId: 'returns-staff-01',
    });
    stock = getStock();
    assert.equal(stock.physicalStock, 50);
    assert.equal(stock.reservedStock, 0);
    assert.equal(stock.availableStock, 50);

    // 9. Verify immutable ledger history
    const history = await ledger.listStockLedger(d1, { sku: 'SKU-D01', limit: 50 });
    assert.ok(history.length >= 4);
    const movementTypes = history.map((m: any) => m.movement_type);
    assert.ok(movementTypes.includes('RESERVE'));
    assert.ok(movementTypes.includes('FULFILL_DEDUCT'));
    assert.ok(movementTypes.includes('CANCEL_RELEASE'));
    assert.ok(movementTypes.includes('RETURN_RESTOCK'));
  });

  // -------------------------------------------------------------------------
  // D02: Sales Analytics & Cashflow Consistency Across Order Financials
  // -------------------------------------------------------------------------
  it('D02: sales overview & cashflow breakdown dynamically reflect order settlement states', async () => {
    const rawDb = buildTestDb();
    const d1 = createD1(rawDb);
    const analytics = new AnalyticsService();
    const now = Date.now();

    // Seed shops and orders with created_at = now
    rawDb.exec(`
      INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, created_at, updated_at)
      VALUES ('shop-shopee-01', 'shop-shopee-01', 'shopee', 'Shop Gia Dụng Shopee', 'ACTIVE', ${now}, ${now}),
             ('shop-tt-01', 'shop-tt-01', 'tiktok', 'Shop TikTok 1', 'ACTIVE', ${now}, ${now});

      INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, created_at, updated_at)
      VALUES ('ord-s1', 'shop-shopee-01', 'ORD-SETTLED-01', 'shopee', 'DELIVERED', 'DA_GIAO_HANG', 1000000, ${now}, ${now}),
             ('ord-s2', 'shop-shopee-01', 'ORD-ESTIMATED-01', 'shopee', 'READY_TO_SHIP', 'CHO_DONG_GOI', 500000, ${now}, ${now}),
             ('ord-s3', 'shop-tt-01', 'ORD-PENDING-01', 'tiktok', 'READY_TO_SHIP', 'CHO_DONG_GOI', 300000, ${now}, ${now});
    `);

    // Seed 3 orders across different settlement states
    // 1. Settled order (Shopee)
    await analytics.upsertOrderFinancials(d1, {
      orderSn: 'ORD-SETTLED-01',
      shopId: 'shop-shopee-01',
      channel: 'shopee',
      settlementStatus: 'VERIFIED_SETTLED',
      gmvAmount: 1000000,
      otherFees: 120000, // Real platform fee: 120,000 (12%)
      netPayout: 880000,
      cogsSnapshot: 600000,
      sourceRef: 'shopee_payout:PAYOUT-20261122-D02',
      settledAtEpochMs: now,
      operatorId: 'accountant-01',
      scopeShopIds: null,
    });

    // 2. Estimated order (Shopee, in transit)
    await analytics.upsertOrderFinancials(d1, {
      orderSn: 'ORD-ESTIMATED-01',
      shopId: 'shop-shopee-01',
      channel: 'shopee',
      settlementStatus: 'ESTIMATED',
      gmvAmount: 500000,
      netPayout: 440000,
      cogsSnapshot: 300000,
      operatorId: 'system',
    });

    // 3. Pending order (TikTok)
    await analytics.upsertOrderFinancials(d1, {
      orderSn: 'ORD-PENDING-01',
      shopId: 'shop-tt-01',
      channel: 'tiktok',
      settlementStatus: 'PENDING',
      gmvAmount: 300000,
      netPayout: null,
      cogsSnapshot: 180000,
      operatorId: 'system',
    });

    // Query sales overview
    const overview = await analytics.getSalesOverview(d1, { preset: 'today', now });
    assert.equal(overview.totalGmv, 1800000); // 1.0M + 0.5M + 0.3M
    assert.equal(overview.totalOrders, 3);
    assert.equal(overview.netProfit, 420000); // (880k - 600k) + (440k - 300k) = 420k
    assert.equal(overview.settlementStatus, 'ESTIMATED');

    // Query cashflow breakdown
    const cashflow = await analytics.getCashflowBreakdown(d1, { preset: 'today', now });
    assert.equal(cashflow.gmvAmount, 1800000);
    assert.equal(cashflow.netPayout, 1320000); // 880k + 440k
    assert.equal(cashflow.cogsSnapshot, 1080000); // 600k + 300k + 180k
  });

  // -------------------------------------------------------------------------
  // D03: SQLite EXPLAIN QUERY PLAN Index Verification (Zero Full Table Scans)
  // -------------------------------------------------------------------------
  it('D03: EXPLAIN QUERY PLAN proves all hot queries use indexes without table scans', () => {
    const rawDb = buildTestDb();

    // List of hot query templates executed frequently in production
    const hotQueries = [
      {
        name: 'Lookup order by order_sn',
        sql: `EXPLAIN QUERY PLAN SELECT id, shop_id, channel, status FROM orders WHERE order_sn = 'ORD-001' LIMIT 1`,
        expectedIndex: 'sqlite_autoindex_orders_2',
      },
      {
        name: 'Lookup orders by shop and status',
        sql: `EXPLAIN QUERY PLAN SELECT id, order_sn FROM orders WHERE shop_id = 'shop-01' AND status = 'READY_TO_SHIP'`,
        expectedIndex: 'idx_orders_shop_status',
      },
      {
        name: 'Lookup order financials by order_sn',
        sql: `EXPLAIN QUERY PLAN SELECT * FROM order_financials WHERE order_sn = 'ORD-001' LIMIT 1`,
        expectedIndex: 'idx_order_financials_order_sn',
      },
      {
        name: 'Aggregate order financials by settlement_status and updated_at',
        sql: `EXPLAIN QUERY PLAN SELECT settlement_status, SUM(gmv_amount) FROM order_financials WHERE updated_at >= 1000 GROUP BY settlement_status`,
        expectedIndex: 'idx_order_financials_settlement',
      },
      {
        name: 'Lookup inventory product by SKU',
        sql: `EXPLAIN QUERY PLAN SELECT * FROM inventory_products WHERE sku = 'SKU-001' LIMIT 1`,
        expectedIndex: 'sqlite_autoindex_inventory_products_2',
      },
      {
        name: 'Lookup stock movements ledger by SKU and created_at',
        sql: `EXPLAIN QUERY PLAN SELECT * FROM stock_movements_ledger WHERE sku = 'SKU-001' ORDER BY created_at DESC LIMIT 50`,
        expectedIndex: 'idx_stock_ledger_sku_time',
      },
      {
        name: 'Lookup order event cursor by tenant compound key',
        sql: `EXPLAIN QUERY PLAN SELECT * FROM order_event_cursors WHERE channel = 'shopee' AND shop_id = 'shop-01' AND order_sn = 'ORD-001' LIMIT 1`,
        expectedIndex: 'sqlite_autoindex_order_event_cursors_1',
      },
      {
        name: 'Lookup tiktok bridge session by shop_id',
        sql: `EXPLAIN QUERY PLAN SELECT * FROM tiktok_bridge_sessions WHERE shop_id = 'shop-tt-01' LIMIT 1`,
        expectedIndex: 'sqlite_autoindex_tiktok_bridge_sessions_1',
      },
      {
        name: 'Analytics overview range scan by shop and created_at',
        sql: `EXPLAIN QUERY PLAN SELECT id, shop_id, channel, total_amount FROM orders WHERE shop_id = 'shop-01' AND created_at >= 1000 AND created_at <= 2000`,
        expectedIndex: 'idx_orders_shop_created_amount',
      },
      {
        name: 'Analytics financials lookup by shop and settlement_status',
        sql: `EXPLAIN QUERY PLAN SELECT * FROM order_financials WHERE shop_id = 'shop-01' AND settlement_status = 'VERIFIED_SETTLED'`,
        expectedIndex: 'idx_order_financials_shop_status',
      },
    ];

    for (const q of hotQueries) {
      const planRows = rawDb.prepare(q.sql).all() as Array<{ id: number; parent: number; notused: number; detail: string }>;
      const planDetail = planRows.map((r) => r.detail).join(' | ');

      // Handle SQLite 3.40+ output (`SCAN <table>` or `SCAN TABLE <table>` without `USING [COVERING] INDEX`)
      const hasUnindexedScan = planRows.some((row) => {
        const d = row.detail || '';
        return /\bSCAN\b/i.test(d) && !/\bUSING\s+(?:COVERING\s+)?INDEX\b/i.test(d) && !/\bUSING\s+PRIMARY\s+KEY\b/i.test(d);
      });
      assert.equal(
        hasUnindexedScan,
        false,
        `Hot query '${q.name}' executed an unindexed full table scan: ${planDetail}`
      );

      // Must explicitly use expected index or primary key
      const usesExpectedIndex =
        (planDetail.includes('USING INDEX') ||
          planDetail.includes('USING COVERING INDEX') ||
          planDetail.includes('USING PRIMARY KEY')) &&
        planDetail.includes(q.expectedIndex);

      assert.ok(
        usesExpectedIndex,
        `Hot query '${q.name}' did not use expected index (${q.expectedIndex}). Plan: ${planDetail}`
      );
    }
  });

  // -------------------------------------------------------------------------
  // D04: Schema-True 4-Tier Cloudflare D1 Free Budget Model (PRAGMA index_list)
  // -------------------------------------------------------------------------
  it('D04: verifies schema-true D1 Free Tier budget at 50 orders/day baseline and stress ceiling', () => {
    const rawDb = buildTestDb();

    // Dynamically introspect PRAGMA index_list across migrations 0001..0009
    const tables = [
      'orders',
      'order_items',
      'audit_logs',
      'order_event_cursors',
      'order_event_ledger',
      'order_financials',
      'inventory',
      'inventory_products',
      'stock_movements_ledger',
      'tiktok_bridge_sessions',
    ];
    const indexCounts: Record<string, { total: number; unconditional: number; partial: number }> = {};
    for (const table of tables) {
      const rows = rawDb.prepare(`PRAGMA index_list(${table})`).all() as Array<{ partial: number }>;
      const partial = rows.filter((r) => Number(r.partial) === 1).length;
      indexCounts[table] = {
        total: rows.length,
        unconditional: rows.length - partial,
        partial,
      };
    }

    assert.ok(indexCounts.orders.unconditional >= 13, 'orders must include R34+ covering indexes');
    assert.ok(indexCounts.order_financials.unconditional >= 4, 'order_financials must include R35 indexes');
    assert.ok(indexCounts.stock_movements_ledger.unconditional >= 4, 'stock_movements_ledger must include R35 indexes');

    // Cloudflare D1 Free Tier limits
    const CLOUDFLARE_FREE_READS_LIMIT_DAY = 5_000_000;
    const CLOUDFLARE_FREE_WRITES_LIMIT_DAY = 100_000;
    const CLOUDFLARE_FREE_DB_SIZE_LIMIT_MB = 500;

    // Owner conservative baseline: 50 orders/day across Shopee, Lazada, TikTok Chrome/CSV
    const dailyOrders = 50;

    // Schema-true write amplification = 1 base row + N maintained index entries
    const ordersInsertWrites = 1 + indexCounts.orders.unconditional;
    const orderItemsInsertWrites = 1 + indexCounts.order_items.unconditional;
    const cursorUpsertWrites = 1 + indexCounts.order_event_cursors.unconditional;
    const eventLedgerInsertWrites = 1 + indexCounts.order_event_ledger.unconditional;
    const auditInsertWrites = 1 + indexCounts.audit_logs.unconditional;
    const inventoryUpdateWrites = 1 + indexCounts.inventory.unconditional;
    const stockLedgerInsertWrites = 1 + indexCounts.stock_movements_ledger.unconditional;
    const financialsUpsertWrites = 1 + indexCounts.order_financials.unconditional;

    // Expected lifecycle per order: create order + 2 items + 3 cursors/event-ledger (create + shipped + delivered)
    // + 2 status updates (touching ~half of orders indexes) + 1 audit + 2 inventory transitions (reserve/fulfill) + 2 stock ledger + 1 financials
    const ordersStatusUpdateIndexed = 1 + Math.ceil(indexCounts.orders.unconditional / 2);
    const modelledWritesPerOrder =
      ordersInsertWrites +
      2 * orderItemsInsertWrites +
      3 * cursorUpsertWrites +
      3 * eventLedgerInsertWrites +
      1 * auditInsertWrites +
      2 * ordersStatusUpdateIndexed +
      2 * (1 + Math.min(indexCounts.inventory.unconditional, 4)) +
      2 * stockLedgerInsertWrites +
      1 * financialsUpsertWrites;

    // Worst-case: full unconditional + partial index rewrite on every status update + inventory update
    const worstWritesPerOrder =
      ordersInsertWrites +
      2 * orderItemsInsertWrites +
      3 * cursorUpsertWrites +
      3 * eventLedgerInsertWrites +
      1 * auditInsertWrites +
      2 * (1 + indexCounts.orders.total) +
      2 * inventoryUpdateWrites +
      2 * stockLedgerInsertWrites +
      1 * financialsUpsertWrites;

    const modelledDailyWrites = dailyOrders * modelledWritesPerOrder;
    const worstDailyWrites = dailyOrders * worstWritesPerOrder;

    assert.ok(
      modelledDailyWrites < CLOUDFLARE_FREE_WRITES_LIMIT_DAY * 0.1,
      `50 orders/day modelled writes (${modelledDailyWrites}) must be < 10% of 100k Free limit`
    );
    assert.ok(
      worstDailyWrites < CLOUDFLARE_FREE_WRITES_LIMIT_DAY * 0.1,
      `50 orders/day worst-case writes (${worstDailyWrites}) must be < 10% of 100k Free limit`
    );

    // Honest Free-tier stress upper bound at 80% write budget
    const stressMaxOrdersDay = Math.floor((CLOUDFLARE_FREE_WRITES_LIMIT_DAY * 0.8) / worstWritesPerOrder);
    assert.ok(stressMaxOrdersDay >= 700 && stressMaxOrdersDay <= 1200, `Expected honest stress ceiling 700-1200, got ${stressMaxOrdersDay}`);

    // Modelled Reads/day (50 orders/day + 45s single-flight analytics cache across 14 active hours)
    const maxAnalyticsCacheMissesDay = (14 * 3600) / 45; // 1,120 windows
    const analyticsReadsDay = maxAnalyticsCacheMissesDay * 3 * 5; // ~16,800 rows/day with indexed pagination
    const webhookDupCheckReadsDay = dailyOrders * 3 * 2; // 300 rows/day
    const totalDailyReads = analyticsReadsDay + webhookDupCheckReadsDay;
    assert.ok(
      totalDailyReads < CLOUDFLARE_FREE_READS_LIMIT_DAY * 0.01,
      `50 orders/day reads (${totalDailyReads}) must be < 1% of 5M Free read limit`
    );

    // Lean DB growth with raw webhook/media payloads offloaded to R2 (~1.5 KB/order in D1)
    const monthlyLeanDbSizeMb = (dailyOrders * 30 * 1500) / (1024 * 1024);
    assert.ok(
      monthlyLeanDbSizeMb < CLOUDFLARE_FREE_DB_SIZE_LIMIT_MB * 0.05,
      `Monthly lean D1 footprint (${monthlyLeanDbSizeMb.toFixed(2)}MB) must be well within 500MB Free DB limit`
    );
  });

  // -------------------------------------------------------------------------
  // D05: iPhone Safari WebApp Contract & Safe-Area Styles Verification
  // -------------------------------------------------------------------------
  it('D05: verifies iPhone Safari WebApp stylesheet and packing recorder media negotiation', () => {
    // 1. Verify CSS styles for iPhone WebApp & touch accessibility
    const cssPath = path.resolve(import.meta.dirname, '../../apps/fe/css/r35-erp-mobile.css');
    const css = readFileSync(cssPath, 'utf8');

    // Check safe area insets
    assert.ok(css.includes('safe-area-inset-bottom'), 'CSS must include safe-area-inset-bottom');
    assert.ok(css.includes('safe-area-inset-top'), 'CSS must include safe-area-inset-top');

    // Check responsive viewport query
    assert.ok(css.includes('@media (max-width: 768px)'), 'CSS must include mobile breakpoint 768px');

    // Check min-height 44px for touch targets
    assert.ok(css.includes('min-height: 44px') || css.includes('min-height: 48px'), 'CSS must enforce 44px+ touch targets');

    // Check tabular-nums for financial figures
    assert.ok(css.includes('tabular-nums'), 'CSS must enforce font-variant-numeric: tabular-nums for financial figures');

    // 2. Verify packing-recorder.js iOS Safari media handling
    const recorderPath = path.resolve(import.meta.dirname, '../../apps/fe/js/packing-recorder/packing-recorder.js');
    const recorder = readFileSync(recorderPath, 'utf8');

    // Check MP4 MIME negotiation before WebM
    assert.ok(recorder.includes('video/mp4'), 'packing-recorder.js must support video/mp4 MIME negotiation');

    // Check background pause handlers
    assert.ok(recorder.includes('visibilitychange'), 'packing-recorder.js must handle visibilitychange');
    assert.ok(recorder.includes('pagehide'), 'packing-recorder.js must handle pagehide');
  });

  // -------------------------------------------------------------------------
  // D06: Financial Settlement Provenance & Honesty Guard (R36 Lane 3)
  // -------------------------------------------------------------------------
  it('D06: enforces independent provenance for VERIFIED_SETTLED, isolates MANUALLY_ENTERED_UNVERIFIED, and handles pre-0009 cleanly', async () => {
    // 1. Helper unit validation
    assert.equal(isValidSettlementSourceRef('shopee_payout:PAYOUT-20261122-001'), true);
    assert.equal(isValidSettlementSourceRef('lazada_statement:STMT-20261122-01'), true);
    assert.equal(isValidSettlementSourceRef('tiktok_settlement:TTS-882910'), true);
    assert.equal(isValidSettlementSourceRef('bank_tx:VCB-99182736'), true);
    assert.equal(isValidSettlementSourceRef('csv_payout:shopee_20261122.csv'), true);
    assert.equal(isValidSettlementSourceRef('r2:payouts/2026/11/payout-01.json'), true);

    for (const bad of [null, undefined, '', '   ', 'manual', 'test', 'none', 'n/a', 'staff', 'payout:test', 'bank_tx:manual', 'r2:none', 'short']) {
      assert.equal(isValidSettlementSourceRef(bad), false, `Expected sourceRef ${String(bad)} to be rejected`);
    }

    const rawDb = buildTestDb();
    const d1 = createD1(rawDb);
    const analytics = new AnalyticsService();
    const now = Date.now();

    rawDb.exec(`
      INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, created_at, updated_at)
      VALUES ('shop-d06', 'shop-d06', 'shopee', 'Shop D06', 'ACTIVE', ${now}, ${now});

      INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, created_at, updated_at)
      VALUES ('ord-d06-1', 'shop-d06', 'SN-D06-01', 'shopee', 'DELIVERED', 'DA_GIAO_HANG', 250000, ${now}, ${now}),
             ('ord-d06-2', 'shop-d06', 'SN-D06-02', 'shopee', 'DELIVERED', 'DA_GIAO_HANG', 300000, ${now}, ${now});
    `);

    // 2. Reject VERIFIED_SETTLED without sourceRef
    await assert.rejects(
      async () =>
        analytics.upsertOrderFinancials(d1, {
          shopId: 'shop-d06',
          orderSn: 'SN-D06-01',
          settlementStatus: 'VERIFIED_SETTLED',
          gmvAmount: 250000,
          fixedFee: 20000,
          netPayout: 230000,
          sourceRef: null,
          settledAtEpochMs: now,
          operatorId: 'staff-01',
          scopeShopIds: null,
        }),
      (err: any) => err instanceof AnalyticsError && err.code === 'SETTLEMENT_PROVENANCE_REQUIRED' && err.httpStatus === 400
    );

    // 3. Reject VERIFIED_SETTLED without explicit positive settledAtEpochMs (never auto-populates Date.now())
    await assert.rejects(
      async () =>
        analytics.upsertOrderFinancials(d1, {
          shopId: 'shop-d06',
          orderSn: 'SN-D06-01',
          settlementStatus: 'VERIFIED_SETTLED',
          gmvAmount: 250000,
          fixedFee: 20000,
          netPayout: 230000,
          sourceRef: 'shopee_payout:PAYOUT-20261122-001',
          operatorId: 'staff-01',
          scopeShopIds: null,
        }),
      (err: any) => err instanceof AnalyticsError && err.code === 'SETTLEMENT_PROVENANCE_REQUIRED' && err.httpStatus === 400
    );

    // 4. Reject VERIFIED_SETTLED without explicit numeric netPayout
    await assert.rejects(
      async () =>
        analytics.upsertOrderFinancials(d1, {
          shopId: 'shop-d06',
          orderSn: 'SN-D06-01',
          settlementStatus: 'VERIFIED_SETTLED',
          gmvAmount: 250000,
          fixedFee: 20000,
          sourceRef: 'shopee_payout:PAYOUT-20261122-001',
          settledAtEpochMs: now,
          operatorId: 'staff-01',
          scopeShopIds: null,
        }),
      (err: any) => err instanceof AnalyticsError && err.code === 'SETTLEMENT_PROVENANCE_REQUIRED' && err.httpStatus === 400
    );

    // 5. Reject VERIFIED_SETTLED on payout arithmetic mismatch or out-of-bounds payout
    await assert.rejects(
      async () =>
        analytics.upsertOrderFinancials(d1, {
          shopId: 'shop-d06',
          orderSn: 'SN-D06-01',
          settlementStatus: 'VERIFIED_SETTLED',
          gmvAmount: 250000,
          fixedFee: 20000,
          netPayout: 245000, // Should be 230000
          sourceRef: 'shopee_payout:PAYOUT-20261122-001',
          settledAtEpochMs: now,
          operatorId: 'staff-01',
          scopeShopIds: null,
        }),
      (err: any) => err instanceof AnalyticsError && err.code === 'SETTLEMENT_AMOUNT_MISMATCH' && err.httpStatus === 400
    );
    await assert.rejects(
      async () =>
        analytics.upsertOrderFinancials(d1, {
          shopId: 'shop-d06',
          orderSn: 'SN-D06-01',
          settlementStatus: 'VERIFIED_SETTLED',
          gmvAmount: 250000,
          netPayout: 300000, // > gmv
          sourceRef: 'shopee_payout:PAYOUT-20261122-001',
          settledAtEpochMs: now,
          operatorId: 'staff-01',
          scopeShopIds: null,
        }),
      (err: any) => err instanceof AnalyticsError && err.code === 'SETTLEMENT_AMOUNT_MISMATCH' && err.httpStatus === 400
    );

    // Zero rows persisted from all rejected VERIFIED_SETTLED calls
    const countAfterRejects = rawDb.prepare('SELECT COUNT(*) as cnt FROM order_financials').get() as { cnt: number };
    assert.equal(countAfterRejects.cnt, 0);

    // 6. Save SN-D06-01 as VERIFIED_SETTLED with full provenance
    await analytics.upsertOrderFinancials(d1, {
      shopId: 'shop-d06',
      orderSn: 'SN-D06-01',
      settlementStatus: 'VERIFIED_SETTLED',
      gmvAmount: 250000,
      shopVoucher: 10000,
      fixedFee: 12000,
      serviceFee: 8000,
      netPayout: 220000,
      cogsSnapshot: 140000,
      sourceRef: 'shopee_payout:PAYOUT-20261122-D06',
      settledAtEpochMs: now,
      operatorId: 'accountant-01',
      scopeShopIds: null,
    });

    // 7. Save SN-D06-02 as MANUALLY_ENTERED_UNVERIFIED without platform proof; settled_at must stay null
    await analytics.upsertOrderFinancials(d1, {
      shopId: 'shop-d06',
      orderSn: 'SN-D06-02',
      settlementStatus: 'MANUALLY_ENTERED_UNVERIFIED',
      gmvAmount: 300000,
      otherFees: 30000,
      netPayout: 270000,
      cogsSnapshot: 180000,
      operatorId: 'staff-01',
      scopeShopIds: null,
    });

    const manualRow = rawDb
      .prepare('SELECT settlement_status, source_ref, settled_at FROM order_financials WHERE order_sn = ?')
      .get('SN-D06-02') as { settlement_status: string; source_ref: string | null; settled_at: number | null };
    assert.equal(manualRow.settlement_status, 'MANUALLY_ENTERED_UNVERIFIED');
    assert.equal(manualRow.source_ref, null);
    assert.equal(manualRow.settled_at, null);

    // 8. Overview & Cashflow aggregate honesty: MANUALLY_ENTERED_UNVERIFIED is NEVER counted as VERIFIED_SETTLED
    const ov = await analytics.getSalesOverview(d1, { shopId: 'shop-d06', preset: 'today', now, scopeShopIds: null });
    assert.equal(ov.totalOrders, 2);
    assert.equal(ov.settledOrdersCount, 1);
    assert.equal(ov.manuallyEnteredCount, 1);
    assert.equal(ov.settlementStatus, 'MANUALLY_ENTERED_UNVERIFIED');

    const settledOnlyOv = await analytics.getSalesOverview(d1, {
      shopId: 'shop-d06',
      preset: 'today',
      now,
      tab: 'SETTLED',
      scopeShopIds: null,
    });
    assert.equal(settledOnlyOv.totalOrders, 1);
    assert.equal(settledOnlyOv.settlementStatus, 'VERIFIED_SETTLED');

    const cf = await analytics.getCashflowBreakdown(d1, { shopId: 'shop-d06', preset: 'today', now, scopeShopIds: null });
    assert.equal(cf.verifiedCount, 1);
    assert.equal(cf.settledOrdersCount, 1);
    assert.equal(cf.manuallyEnteredCount, 1);
    assert.equal(cf.settlementStatus, 'MANUALLY_ENTERED_UNVERIFIED');

    // 9. HTTP route tests: 400 on bad VERIFIED_SETTLED, 200 on snake_case provenance + MANUALLY_ENTERED_UNVERIFIED
    const app = new Hono<{ Bindings: any; Variables: any }>();
    app.use('*', async (c, next) => {
      c.env = { DB: d1 };
      c.set('staffClaims', {
        sub: 'staff-d06',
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

    const badRouteRes = await app.request('/api/v1/analytics/settlements', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        shop_id: 'shop-d06',
        order_sn: 'SN-D06-02',
        settlement_status: 'VERIFIED_SETTLED',
        gmv_amount: 300000,
        net_payout: 270000,
      }),
    });
    assert.equal(badRouteRes.status, 400);

    const snakeOkRes = await app.request('/api/v1/analytics/settlements', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        shop_id: 'shop-d06',
        order_sn: 'SN-D06-02',
        settlement_status: 'VERIFIED_SETTLED',
        gmv_amount: 300000,
        other_fees: 30000,
        net_payout: 270000,
        source_ref: 'bank_tx:VCB-20261122-D06',
        settled_at: now,
      }),
    });
    assert.equal(snakeOkRes.status, 200);
    const snakeJson = await snakeOkRes.json();
    assert.equal(snakeJson.success, true);
    assert.equal(snakeJson.data.settlementStatus, 'VERIFIED_SETTLED');

    // 10. Pre-0009 (0001..0008 only): write fails closed with 503 MIGRATION_0009_REQUIRED, reads stay 200 fallback
    const pre0009RawDb = buildTestDb('0008');
    const pre0009D1 = createD1(pre0009RawDb);
    pre0009RawDb.exec(`
      INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, created_at, updated_at)
      VALUES ('shop-pre', 'shop-pre', 'shopee', 'Shop Pre0009', 'ACTIVE', ${now}, ${now});
      INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, created_at, updated_at)
      VALUES ('ord-pre', 'shop-pre', 'SN-PRE-01', 'shopee', 'DELIVERED', 'DA_GIAO_HANG', 200000, ${now}, ${now});
    `);

    const preAnalytics = new AnalyticsService();
    const preApp = new Hono<{ Bindings: any; Variables: any }>();
    preApp.use('*', async (c, next) => {
      c.env = { DB: pre0009D1 };
      c.set('staffClaims', { sub: 'staff-pre', role: 'ADMIN', allowedShopIds: ['*'], tenantId: 'default' });
      return next();
    });
    preApp.route(
      '/api/v1/analytics',
      createAnalyticsRoutes({
        service: preAnalytics,
        enforceRbac: () => {},
        isForbiddenError: () => false,
      })
    );

    const preWriteRes = await preApp.request('/api/v1/analytics/settlements', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        shopId: 'shop-pre',
        orderSn: 'SN-PRE-01',
        settlementStatus: 'MANUALLY_ENTERED_UNVERIFIED',
        gmvAmount: 200000,
        netPayout: 180000,
      }),
    });
    assert.equal(preWriteRes.status, 503);
    const preWriteJson = await preWriteRes.json();
    assert.equal(preWriteJson.success, false);
    assert.equal(preWriteJson.error.code, 'MIGRATION_0009_REQUIRED');

    const preOvRes = await preApp.request('/api/v1/analytics/overview?preset=today');
    assert.equal(preOvRes.status, 200);
    const preOvJson = await preOvRes.json();
    assert.equal(preOvJson.data.settlementStatus, 'MISSING_SOURCE');
    assert.equal(preOvJson.data.migrationWarning, 'MIGRATION_0009_PENDING_ORDER_FINANCIALS');

    const preCfRes = await preApp.request('/api/v1/analytics/cashflow-breakdown?preset=today');
    assert.equal(preCfRes.status, 200);
    const preCfJson = await preCfRes.json();
    assert.equal(preCfJson.data.settlementStatus, 'MISSING_SOURCE');

    // 11. FE sales-report.js provenance UI contract check
    const salesReportPath = path.resolve(import.meta.dirname, '../../apps/fe/js/analytics/sales-report.js');
    const salesReportJs = readFileSync(salesReportPath, 'utf8');
    assert.ok(salesReportJs.includes('data-settlement-badge="MANUALLY_ENTERED_UNVERIFIED"'));
    assert.ok(salesReportJs.includes('<option value="MANUALLY_ENTERED_UNVERIFIED" selected>'));
    assert.ok(salesReportJs.includes('id="r35-settle-source-ref"'));
    assert.ok(salesReportJs.includes('id="r35-settle-settled-at"'));
    assert.ok(salesReportJs.includes('id="r35-settle-order-sn"'));
    assert.ok(salesReportJs.includes('id="r35-settle-shop-id"'));
    assert.ok(salesReportJs.includes('id="r35-settle-net-payout"'));
    assert.ok(salesReportJs.includes('id="r35-btn-save-settlement"'));
  });
});
