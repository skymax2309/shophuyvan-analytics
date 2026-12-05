import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { DatabaseSync } from 'node:sqlite';

import { AnalyticsService } from '../../services/app/src/modules/analytics/analytics.service.ts';
import {
  classifyOrderCoreBucket,
  batchEnrichOrderReadModels,
} from '../../services/app/src/modules/orders/order-read-model.service.ts';
import { OrderService } from '../../services/app/src/modules/orders/order.service.ts';
import {
  SHELL_NAV_ENTRIES,
  SHELL_VIEW_PANELS_PART1,
} from '../../services/app/src/modules/auth/shell/dashboard-shell-part1.ts';
import { SHELL_VIEW_PANELS_PART2 } from '../../services/app/src/modules/auth/shell/dashboard-shell-part2.ts';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';

function buildFullSqliteDb() {
  const sqlite = new DatabaseSync(':memory:');
  const migrationsDir = path.resolve(import.meta.dirname, '../../services/app/migrations');
  for (const f of fs.readdirSync(migrationsDir).filter((x) => x.endsWith('.sql')).sort()) {
    sqlite.exec(fs.readFileSync(path.join(migrationsDir, f), 'utf8'));
  }
  return sqlite;
}

describe('R39 Slice C1: Core-First Order Read-Model & Physical Desktop/Mobile Surface Separation', () => {
  it('TC-C1-01: batchEnrichOrderReadModels projects 3-tier Finance Core (settled vs estimated vs missing), preserves 0 vs null, excludes shopVoucher, and projects pick states', async () => {
    const sqlite = buildFullSqliteDb();
    const db = createD1(sqlite);
    const { bucket } = createR2();
    const now = Date.now();

    sqlite.exec(`
      INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, created_at, updated_at)
      VALUES ('s1', 'SP_01', 'shopee', 'Huy Van Shopee', 'ACTIVE', ${now}, ${now}),
             ('s2', 'TT_01', 'tiktok', 'Huy Van TikTok', 'ACTIVE', ${now}, ${now});

      INSERT INTO orders (id, shop_id, channel, order_sn, status, warehouse_status, total_amount, shipping_carrier, tracking_number, buyer_name, payment_method, payment_status, print_count, printed_at, created_at, updated_at)
      VALUES
        ('ord_settled', 'SP_01', 'shopee', 'SP261205SETTLED', 'PROCESSED', 'DA_IN_DON', 200000, 'SPX Express - Hỏa Tốc', 'SPXVN001', 'an.nguyen', 'COD', 'PAID', 2, ${now - 60000}, ${now - 7200000}, ${now - 10000}),
        ('ord_est', 'TT_01', 'tiktok', 'TT261205ESTIMAT', 'READY_TO_SHIP', 'CHO_XU_LY', 150000, 'J&T Express', '', 'minh.tran', 'ONLINE', 'PAID', 0, NULL, ${now - 3600000}, ${now - 5000}),
        ('ord_missing', 'SP_01', 'shopee', 'SP261205MISSING', 'UNPAID', 'CHO_XU_LY', 90000, '', '', 'hoa.le', 'BANK_TRANSFER', 'UNPAID', 0, NULL, ${now - 1800000}, ${now - 2000});

      INSERT INTO finance_order_observations (
        channel, shop_id, order_sn, observation_kind, source_event_id, source_digest, source_ref,
        amount_vnd, observed_at, expected_revision
      ) VALUES (
        'tiktok', 'TT_01', 'TT261205ESTIMAT', 'SELLER_ESTIMATE', 'evt_est_1',
        'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        'est_breakdown_v1:{"fixedFee":-10500,"serviceFee":-9000,"paymentFee":-3000,"totalFees":-22500,"shopVoucher":-10000}',
        127500, ${now}, 0
      );
    `);

    const analytics = new AnalyticsService();
    await analytics.recordSourceSettlementEvent(db, {
      channel: 'shopee',
      shopId: 'SP_01',
      orderSn: 'SP261205SETTLED',
      sourceEventId: 'stmt_c1_settled',
      sourceDigest: 'b'.repeat(64),
      sourceRef: 'shopee_payout:c1_settled',
      eventKind: 'INITIAL_SETTLEMENT',
      amountVnd: 161000,
      occurredAt: now,
      expectedRevision: 0,
      scopeShopIds: ['SP_01'],
      details: {
        fixedFee: -12000,
        serviceFee: -8000,
        paymentFee: -4000,
        totalFees: -24000,
        shopVoucher: -15000,
      },
    });

    sqlite.exec(`
      INSERT INTO pick_lists (id, batch_code, operator_id, order_count, total_items, status, r2_detail_key, created_at, updated_at)
      VALUES ('pk_1', 'PK_20261205_01', 'op_1', 1, 1, 'PICKING', 'pick_lists/PK_20261205_01.json', ${now}, ${now});
    `);
    await bucket.put(
      'pick_lists/PK_20261205_01.json',
      JSON.stringify({
        orders: ['SP261205SETTLED'],
        shopIds: ['SP_01'],
      })
    );

    const rows = sqlite.prepare('SELECT * FROM orders ORDER BY updated_at DESC').all() as any[];
    const enriched = await batchEnrichOrderReadModels(db, bucket, rows);
    assert.equal(enriched.size, 3);

    const obsPlanRows = sqlite
      .prepare(
        "EXPLAIN QUERY PLAN SELECT channel, shop_id, order_sn, observation_kind, expected_revision, amount_vnd, source_ref FROM finance_order_observations WHERE channel IN ('shopee','tiktok') AND shop_id IN ('SP_01','TT_01') AND order_sn IN ('TT261205ESTIMAT') AND observation_kind IN ('BUYER_PAYMENT','SELLER_ESTIMATE') ORDER BY expected_revision DESC"
      )
      .all() as Array<{ detail?: string }>;
    const obsPlanText = obsPlanRows.map((r) => String(r.detail || '')).join(' | ');
    assert.ok(!/SCAN\s+finance_order_observations/i.test(obsPlanText), `Unexpected SCAN: ${obsPlanText}`);
    assert.ok(/USING INDEX\s+idx_finance_observation_revision/i.test(obsPlanText), `Expected idx_finance_observation_revision, got: ${obsPlanText}`);

    const settled = enriched.get('shopee\0SP_01\0SP261205SETTLED')!;
    assert.equal(settled.oms.main_bucket, 'READY_TO_SHIP');
    assert.equal(settled.oms.sub_bucket, 'PROCESSED');
    assert.equal(settled.oms.shipping_speed, 'EXPRESS');
    assert.equal(settled.oms.label_state, 'PRINTED');
    assert.equal(settled.oms.print_count, 2);
    assert.equal(settled.finance.settlement_status, 'VERIFIED_SETTLED');
    assert.equal(settled.finance.buyer_paid_vnd, 200000);
    assert.equal(settled.finance.net_income_vnd, 161000);
    // Pure platform fees MUST exclude voucher_cost (15,000): 12,000 + 8,000 + 4,000 = 24,000
    assert.equal(Math.abs(settled.finance.pure_platform_fees_vnd!), 24000);
    assert.equal(Math.abs(settled.finance.fee_breakdown!.shopVoucher!), 15000);
    assert.equal(settled.pick.pick_state, 'PICKING');
    assert.equal(settled.pick.batch_code, 'PK_20261205_01');

    const est = enriched.get('tiktok\0TT_01\0TT261205ESTIMAT')!;
    assert.equal(est.oms.sub_bucket, 'PENDING_ARRANGE');
    assert.equal(est.oms.label_state, 'UNPRINTED');
    assert.equal(est.finance.settlement_status, 'ESTIMATED');
    assert.equal(est.finance.net_income_vnd, 127500);
    assert.equal(Math.abs(est.finance.pure_platform_fees_vnd!), 22500);
    assert.equal(Math.abs(est.finance.fee_breakdown!.shopVoucher!), 10000);
    assert.equal(est.pick.pick_state, 'UNASSIGNED');

    const missing = enriched.get('shopee\0SP_01\0SP261205MISSING')!;
    assert.equal(missing.oms.main_bucket, 'UNPAID');
    assert.equal(missing.oms.sub_bucket, 'UNPAID');
    // Missing finance must return null for net/fee, NEVER synthetic 0!
    assert.equal(missing.finance.net_income_vnd, null);
    assert.equal(missing.finance.pure_platform_fees_vnd, null);
    assert.equal(missing.finance.fee_rate_pct, null);
  });

  it('TC-C1-02: OrderService.listOrders & getOrderBucketCounts enforce server filtering, pagination, and fail-closed RBAC', async () => {
    const sqlite = buildFullSqliteDb();
    const db = createD1(sqlite);
    const { bucket } = createR2();
    const now = Date.now();
    const svc = new OrderService();

    sqlite.exec(`
      INSERT INTO orders (id, shop_id, channel, order_sn, status, warehouse_status, total_amount, shipping_carrier, tracking_number, print_count, created_at, updated_at)
      VALUES
        ('o1', 'SHOP_A', 'shopee', 'A_PEND', 'READY_TO_SHIP', 'CHO_XU_LY', 100000, 'SPX Instant', '', 0, ${now - 5000}, ${now - 1000}),
        ('o2', 'SHOP_A', 'shopee', 'A_PROC', 'PROCESSED', 'DA_IN_DON', 250000, 'GHN', 'GHN123', 1, ${now - 4000}, ${now - 500}),
        ('o3', 'SHOP_B', 'tiktok', 'B_SHIP', 'SHIPPED', 'DA_GIAO_HANG', 300000, 'J&T', 'JT999', 0, ${now - 3000}, ${now - 200});

      INSERT INTO order_items (id, order_id, order_sn, sku, item_name, quantity, price, created_at)
      VALUES
        ('oi1', 'o1', 'A_PEND', 'SKU-RED-01', 'Băng keo cuộn lớn', 2, 50000, ${now}),
        ('oi2', 'o2', 'A_PROC', 'SKU-BLUE-02', 'Ống nước PPR', 1, 250000, ${now});

      INSERT INTO return_orders (id, order_sn, shop_id, channel, return_type, return_status, restocked, created_at, updated_at)
      VALUES
        ('ret:shopee:SHOP_A:R1', 'A_PROC', 'SHOP_A', 'shopee', 'RETURN_REFUND', 'SHIPPER_RETURNED', 0, ${now}, ${now}),
        ('ret:shopee:SHOP_A:R2', 'A_PEND', 'SHOP_A', 'shopee', 'FAILED_DELIVERY', 'PENDING', 0, ${now}, ${now});
    `);

    const denied = await svc.getOrderBucketCounts(db, { allowedShopIds: [], scope: 'all' });
    assert.equal(denied.all, 0);
    assert.equal(denied.returnsActionable, 0);

    const scopedCounts = await svc.getOrderBucketCounts(db, {
      allowedShopIds: ['SHOP_A'],
      scope: 'all',
    });
    assert.equal(scopedCounts.all, 2);
    assert.equal(scopedCounts.readyToShip, 2);
    assert.equal(scopedCounts.subPendingArrange, 1);
    assert.equal(scopedCounts.subProcessed, 1);
    assert.equal(scopedCounts.expressReady, 1);
    assert.equal(scopedCounts.returnsActionable, 1);
    assert.equal(scopedCounts.returnsInTransit, 1);

    const pageRes = await svc.listOrders(
      db,
      {
        allowedShopIds: ['SHOP_A'],
        scope: 'all',
        subBucket: 'PROCESSED',
        printState: 'printed',
        page: 1,
        limit: 50,
        bucket,
      }
    );
    assert.equal(pageRes.total, 1);
    assert.equal(pageRes.orders[0].order_sn, 'A_PROC');
    assert.equal(pageRes.orders[0].oms?.label_state, 'PRINTED');

    const clsCancelled = classifyOrderCoreBucket({ status: 'CANCELLED', warehouse_status: 'CHO_XU_LY' });
    assert.equal(clsCancelled.main_bucket, 'CANCELLED');
    assert.equal(clsCancelled.actions.can_arrange, false);
  });

  it('TC-C1-03: 5-route Đơn hàng TMĐT sidebar & OmiHubOrderRouter maintain strict Desktop vs 0-<table> Mobile DOM separation', () => {
    const navStr = JSON.stringify(SHELL_NAV_ENTRIES);
    const panelStr = JSON.stringify([...SHELL_VIEW_PANELS_PART1, ...SHELL_VIEW_PANELS_PART2]);
    assert.ok(navStr.includes('id=\\"nav-group-orders\\"') || navStr.includes('id="nav-group-orders"'));
    for (const id of [
      'nav-order-list',
      'nav-order-returns',
      'nav-order-print-history',
      'nav-order-pick-lists',
      'nav-order-handover-bills',
    ]) {
      assert.ok(navStr.includes(id), `Missing ${id}`);
    }
    assert.ok(panelStr.includes('orders-module-dynamic-root'));
    assert.ok(!panelStr.includes('orders-table-tbody'), 'Shell HTML must not pre-render desktop table globally');

    const routerCode = fs.readFileSync(path.resolve(import.meta.dirname, '../../apps/fe/js/orders/orders-router.js'), 'utf8');
    const deskCode = fs.readFileSync(path.resolve(import.meta.dirname, '../../apps/fe/js/orders/orders-desktop-view.js'), 'utf8');
    const mobCode = fs.readFileSync(path.resolve(import.meta.dirname, '../../apps/fe/js/orders/orders-mobile-webapp.js'), 'utf8');

    class FakeEl {
      tagName: string;
      id = '';
      className = '';
      style: Record<string, string> = {};
      attrs: Record<string, string> = {};
      children: FakeEl[] = [];
      parentNode: FakeEl | null = null;
      _innerHTML = '';
      listeners: Record<string, Array<(e: any) => void>> = {};
      constructor(tag: string) {
        this.tagName = tag.toUpperCase();
      }
      set innerHTML(v: string) {
        this._innerHTML = String(v);
        this.children = [];
      }
      get innerHTML() {
        return this._innerHTML;
      }
      setAttribute(k: string, v: string) {
        this.attrs[k] = String(v);
      }
      getAttribute(k: string) {
        return this.attrs[k] ?? null;
      }
      appendChild(child: FakeEl) {
        child.parentNode = this;
        this.children.push(child);
        return child;
      }
      addEventListener(evt: string, fn: (e: any) => void) {
        this.listeners[evt] = this.listeners[evt] || [];
        this.listeners[evt].push(fn);
      }
      querySelector(sel: string): FakeEl | null {
        const m = sel.match(/^\[data-oms-surface="([^"]+)"\]$/);
        if (m) {
          return this.children.find((c) => c.attrs['data-oms-surface'] === m[1]) || null;
        }
        return null;
      }
    }

    const byIdMap = new Map<string, FakeEl>();

    class TrackedEl extends FakeEl {
      set innerHTML(v: string) {
        for (const ch of this.children) {
          if (ch.id) byIdMap.delete(ch.id);
        }
        this._innerHTML = String(v);
        this.children = [];
        const matches = this._innerHTML.matchAll(/\bid="([^"]+)"/g);
        for (const m of matches) {
          const sub = new TrackedEl('div');
          sub.id = m[1];
          sub.parentNode = this;
          this.children.push(sub);
          byIdMap.set(sub.id, sub);
        }
      }
      get innerHTML() {
        return this._innerHTML;
      }
    }

    const dynamicRoot = new TrackedEl('div');
    dynamicRoot.id = 'orders-module-dynamic-root';
    const viewOrderList = new TrackedEl('div');
    viewOrderList.id = 'view-order-list';
    byIdMap.set('orders-module-dynamic-root', dynamicRoot);
    byIdMap.set('view-order-list', viewOrderList);

    function collectHtml(el: FakeEl): string {
      return el._innerHTML + el.children.map((c) => collectHtml(c)).join('');
    }

    const docMock: any = {
      getElementById(id: string): FakeEl | null {
        return byIdMap.get(id) || null;
      },
      createElement(tag: string) {
        return new TrackedEl(tag);
      },
      querySelectorAll() {
        return [];
      },
      addEventListener() {},
    };

    const sandboxWindow: any = {
      innerWidth: 1366,
      addEventListener() {},
      __OMIHUB_LIVE_STATE__: {
        orders: [
          {
            order_sn: 'ORD_C1_1',
            channel: 'shopee',
            shop_id: 'S1',
            shop_name: 'Shopee HV',
            status: 'READY_TO_SHIP',
            total_amount: 120000,
            finance_summary: {
              buyer_paid_vnd: 120000,
              net_income_vnd: 98000,
              pure_platform_fees_vnd: 22000,
              fee_rate_pct: 18.3,
              settlement_status: 'VERIFIED_SETTLED',
              payment_method_label: 'COD',
              fee_breakdown: { fixedFee: 12000, serviceFee: 10000 },
            },
            pick_summary: { pick_state: 'UNASSIGNED', batch_code: null },
            oms: {
              main_bucket: 'READY_TO_SHIP',
              sub_bucket: 'PENDING_ARRANGE',
              display_status_vi: 'Chưa xử lý',
              warehouse_status_vi: 'Chưa xử lý',
              shipping_speed: 'STANDARD',
              label_state: 'UNPRINTED',
              print_count: 0,
              printed_at: null,
              unprinted_shipping_warning: false,
              seller_center_url: 'https://banhang.shopee.vn/portal/sale/order?search=ORD_C1_1',
              actions: { can_arrange: true, can_print: false, can_confirm_packed: false, can_handover: false },
            },
            items: [{ sku: 'SKU-1', item_name: 'Van nước', quantity: 1, price: 120000 }],
            created_at: Date.now(),
          },
        ],
        shops: [{ shop_id: 'S1', shop_name: 'Shopee HV' }],
        bucketCounts: { all: 5, readyToShip: 3, shipping: 1, returnsActionable: 2 },
      },
    };
    const ctx = vm.createContext({ window: sandboxWindow, document: docMock, Set, Map, console, setTimeout, clearTimeout });
    vm.runInContext(deskCode, ctx);
    vm.runInContext(mobCode, ctx);
    vm.runInContext(routerCode, ctx);

    sandboxWindow.OmiHubOrderRouter.activate('orders', { forceRemount: true });
    assert.equal(sandboxWindow.OmiHubOrderRouter.getActiveSurface(), 'desktop');
    const desktopMarkup = collectHtml(dynamicRoot);
    assert.ok(desktopMarkup.includes('<table class="data-table shv-oms-table"'), 'Desktop must render table');
    assert.ok(!desktopMarkup.includes('shv-mob-order-card'), 'Desktop DOM must contain 0 mobile cards');

    // Simulate legacy workspace overlays hiding siblings under #view-order-list (e.g. Print History / Pick Lists)
    const printMockOpen = { open: false };
    const whMockOpen = { open: false };
    const printWsEl = new TrackedEl('div');
    printWsEl.id = 'shv-print-history-workspace';
    byIdMap.set('shv-print-history-workspace', printWsEl);
    const whWsEl = new TrackedEl('div');
    whWsEl.id = 'shv-warehouse-ops-workspace';
    byIdMap.set('shv-warehouse-ops-workspace', whWsEl);

    sandboxWindow.OmiHubPrintManager = {
      openPrintHistoryWorkspace() {
        printMockOpen.open = true;
        dynamicRoot.style.display = 'none';
        printWsEl.style.display = 'block';
      },
      closePrintHistoryWorkspace() {
        printMockOpen.open = false;
        dynamicRoot.style.display = '';
        printWsEl.style.display = 'none';
      },
      isPrintHistoryOpen() {
        return printMockOpen.open;
      },
    };
    sandboxWindow.OmiHubWarehouseOps = {
      openWarehouseWorkspace() {
        whMockOpen.open = true;
        dynamicRoot.style.display = 'none';
        whWsEl.style.display = 'block';
      },
      closeWarehouseWorkspace() {
        whMockOpen.open = false;
        dynamicRoot.style.display = '';
        whWsEl.style.display = 'none';
      },
      isWarehouseWorkspaceOpen() {
        return whMockOpen.open;
      },
    };

    sandboxWindow.OmiHubOrderRouter.activate('print-history');
    assert.equal(sandboxWindow.OmiHubPrintManager.isPrintHistoryOpen(), true);
    assert.equal(dynamicRoot.style.display, 'none');

    sandboxWindow.OmiHubOrderRouter.activate('orders');
    assert.equal(sandboxWindow.OmiHubPrintManager.isPrintHistoryOpen(), false);
    assert.notEqual(dynamicRoot.style.display, 'none', '#orders root must be restored after #print-history -> #orders');
    assert.equal(printWsEl.style.display, 'none');

    sandboxWindow.OmiHubOrderRouter.activate('pick-lists');
    assert.equal(sandboxWindow.OmiHubWarehouseOps.isWarehouseWorkspaceOpen(), true);
    assert.equal(dynamicRoot.style.display, 'none');

    sandboxWindow.OmiHubOrderRouter.activate('orders');
    assert.equal(sandboxWindow.OmiHubWarehouseOps.isWarehouseWorkspaceOpen(), false);
    assert.notEqual(dynamicRoot.style.display, 'none', '#orders root must be restored after #pick-lists -> #orders');
    assert.equal(whWsEl.style.display, 'none');

    // Switch viewport to 390px mobile WebApp
    sandboxWindow.innerWidth = 390;
    sandboxWindow.OmiHubOrderRouter.handleViewportChange();
    assert.equal(sandboxWindow.OmiHubOrderRouter.getActiveSurface(), 'mobile');
    const mobileMarkup = collectHtml(dynamicRoot);
    assert.ok(!/<table\b/i.test(mobileMarkup), 'Mobile DOM across #orders must contain strictly 0 <table> tags');
    assert.ok(mobileMarkup.includes('shv-mob-subnav'), 'Mobile WebApp must mount 5-route subnav');
    assert.ok(mobileMarkup.includes('shv-mob-fin-strip'), 'Mobile WebApp must mount 3-tier finance strip');
  });
});
