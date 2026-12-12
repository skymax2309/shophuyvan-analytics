import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { DatabaseSync } from 'node:sqlite';
import { app as canonicalWorkerApp } from '../../services/app/src/index.ts';
import { OrderService } from '../../services/app/src/modules/orders/order.service.ts';
import { StaffAuthService } from '../../services/app/src/modules/auth/staff-auth.service.ts';
import { buildAuthenticatedAppShell } from '../../services/app/src/modules/auth/app-shell.service.ts';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';

const financeJs = fs.readFileSync(
  path.resolve(process.cwd(), 'apps/fe/js/orders/order-finance-detail.js'),
  'utf8'
);

function createOrderDomMock(tbodyRowsCapture: any[] = []) {
  const counters: Record<string, { innerText: string; innerHTML: string; style: Record<string, string> }> = {
    'order-tab-cnt-all': { innerText: '0', innerHTML: '0', style: {} },
    'order-tab-cnt-ready': { innerText: '0', innerHTML: '0', style: {} },
    'order-tab-cnt-shipping': { innerText: '0', innerHTML: '0', style: {} },
    'order-tab-cnt-delivered': { innerText: '0', innerHTML: '0', style: {} },
    'order-tab-cnt-completed': { innerText: '0', innerHTML: '0', style: {} },
    'order-tab-cnt-cancelled': { innerText: '0', innerHTML: '0', style: {} },
    'order-tab-cnt-return': { innerText: '0', innerHTML: '0', style: {} },
    'sub-cnt-unpaid': { innerText: '0', innerHTML: '0', style: {} },
    'sub-cnt-pending': { innerText: '0', innerHTML: '0', style: {} },
    'sub-cnt-processed': { innerText: '0', innerHTML: '0', style: {} },
    'sub-cnt-packed': { innerText: '0', innerHTML: '0', style: {} },
    'btn-sub-unpaid': { innerText: '', innerHTML: '', style: {} },
    'empty-orders-row': { innerText: '', innerHTML: '', style: { display: 'table-row' } },
    'filter-empty-orders-row': { innerText: '', innerHTML: '', style: { display: 'none' } },
    'selected-orders-count': { innerText: '0', innerHTML: '0', style: {} },
  };
  (counters['selected-orders-count'] as any).parentElement = { innerHTML: '' };

  const tbody = {
    querySelectorAll: (sel: string) => {
      if (sel.includes(':not(')) return tbodyRowsCapture.slice();
      return tbodyRowsCapture.slice();
    },
    appendChild: (tr: any) => {
      tbodyRowsCapture.push(tr);
    },
  };

  const doc: any = {
    readyState: 'complete',
    body: { appendChild: () => {} },
    addEventListener: () => {},
    getElementById: (id: string) => {
      if (id === 'orders-table-tbody') return tbody;
      return counters[id] || null;
    },
    querySelector: () => null,
    querySelectorAll: (sel: string) => {
      if (sel === '#orders-table-tbody tr') return tbodyRowsCapture.slice();
      return [];
    },
    createElement: (tag: string) => {
      const attrs: Record<string, string> = {};
      return {
        tagName: tag.toUpperCase(),
        style: {},
        innerHTML: '',
        id: '',
        setAttribute: (k: string, v: string) => { attrs[k] = String(v); },
        getAttribute: (k: string) => (attrs[k] !== undefined ? attrs[k] : null),
        remove: () => {},
      };
    },
  };

  return { doc, counters };
}

describe('R39-M1 Order Status Classification, 8-Column Alignment & Period Pagination', () => {
  const fulfillmentJs = fs.readFileSync(
    path.resolve(process.cwd(), 'apps/fe/js/orders/order-fulfillment.js'),
    'utf8'
  );
  const periodJs = fs.readFileSync(
    path.resolve(process.cwd(), 'apps/fe/js/orders/order-period-history.js'),
    'utf8'
  );
  const mobileOrdersJs = fs.readFileSync(
    path.resolve(process.cwd(), 'apps/fe/js/orders/order-fulfillment-mobile.js'),
    'utf8'
  );

  it('TC-R39-M1-01: classifies every marketplace + warehouse status truthfully without mislabeling CHO_DONG_GOI or COMPLETED', () => {
    const { doc } = createOrderDomMock();
    const win: any = {
      __OMIHUB_LIVE_STATE__: { orders: [], shops: [] },
      showToast: () => {},
    };
    const fn = new Function('window', 'document', `${fulfillmentJs}\nreturn window.classifyOrderDisplayState;`);
    const classify = fn(win, doc);

    // 1. UNPAID
    const unpaid = classify({ status: 'UNPAID', warehouse_status: 'CHO_XAC_NHAN', tracking_number: 'OFG123' });
    assert.equal(unpaid.mainStatus, 'cho-lay-hang');
    assert.equal(unpaid.subStatus, 'cho-thanh-toan');
    assert.equal(unpaid.canPrepare, false);
    assert.ok(unpaid.statusBadge.includes('Chờ thanh toán'));

    // 2. READY_TO_SHIP + CHO_DONG_GOI + OFG package ID (not real tracking) -> chua-xu-ly (NOT da-dong-goi)
    const rtsOfg = classify({ status: 'READY_TO_SHIP', warehouse_status: 'CHO_DONG_GOI', tracking_number: 'OFG249000123' });
    assert.equal(rtsOfg.mainStatus, 'cho-lay-hang');
    assert.equal(rtsOfg.subStatus, 'chua-xu-ly');
    assert.equal(rtsOfg.canPrepare, true);
    assert.equal(rtsOfg.isShopeePackageId, true);
    assert.equal(rtsOfg.hasRealTracking, false);
    assert.ok(!rtsOfg.statusBadge.includes('Đã đóng gói'));

    // 3. READY_TO_SHIP + CHO_DONG_GOI + real carrier tracking -> da-xu-ly (NOT da-dong-goi)
    const rtsSpx = classify({ status: 'READY_TO_SHIP', warehouse_status: 'CHO_DONG_GOI', tracking_number: 'SPXVN06999888' });
    assert.equal(rtsSpx.mainStatus, 'cho-lay-hang');
    assert.equal(rtsSpx.subStatus, 'da-xu-ly');
    assert.equal(rtsSpx.canPrepare, false);

    // 4. READY_TO_SHIP + DA_DONG_GOI -> da-dong-goi
    const packed = classify({ status: 'READY_TO_SHIP', warehouse_status: 'DA_DONG_GOI', tracking_number: 'SPXVN06999888' });
    assert.equal(packed.mainStatus, 'cho-lay-hang');
    assert.equal(packed.subStatus, 'da-dong-goi');
    assert.ok(packed.statusBadge.includes('Đã đóng gói'));

    // 5. COMPLETED + real tracking (must NOT say Đã xử lý or allow Prepare)
    const completed = classify({ status: 'COMPLETED', warehouse_status: 'CHO_DONG_GOI', tracking_number: 'SPXVN06111222' });
    assert.equal(completed.mainStatus, 'hoan-thanh');
    assert.equal(completed.canPrepare, false);
    assert.ok(completed.statusBadge.includes('Hoàn thành'));
    assert.ok(!completed.statusBadge.includes('Đã xử lý'));
    assert.equal(completed.warehouseLabel, 'Kho: Đã xuất kho');

    // 6. SHIPPED / TO_CONFIRM_RECEIVE
    const shipped = classify({ status: 'TO_CONFIRM_RECEIVE', warehouse_status: 'CHO_DONG_GOI', tracking_number: 'SPXVN06333444' });
    assert.equal(shipped.mainStatus, 'dang-giao');
    assert.equal(shipped.canPrepare, false);
    assert.ok(shipped.statusBadge.includes('Đang giao hàng'));

    // 7. DELIVERED
    const delivered = classify({ status: 'DELIVERED', tracking_number: 'SPXVN06555666' });
    assert.equal(delivered.mainStatus, 'da-giao');
    assert.equal(delivered.canPrepare, false);
    assert.ok(delivered.statusBadge.includes('Đã giao hàng'));

    // 8. CANCELLED + OFG package ID (must NOT show Prepare)
    const cancelled = classify({ status: 'CANCELLED', warehouse_status: 'CHO_DONG_GOI', tracking_number: 'OFG249000999' });
    assert.equal(cancelled.mainStatus, 'da-huy');
    assert.equal(cancelled.canPrepare, false);
    assert.ok(cancelled.statusBadge.includes('Đã huỷ'));

    // 9. Unknown marketplace status renders explicit unverified label instead of READY_TO_SHIP/COMPLETED
    const unknown = classify({ status: 'CUSTOM_HOLD', warehouse_status: 'CHO_XAC_NHAN' });
    assert.equal(unknown.mainStatus, 'chua-phan-loai');
    assert.ok(unknown.statusBadge.includes('Chưa xác minh'));
    assert.ok(unknown.statusBadge.includes('CUSTOM_HOLD'));

    // 10. Lazada + TikTok raw marketplace statuses + PROCESSED/IN_CANCEL/RETURNED/FAILED_DELIVERY
    const lzdPending = classify({ channel: 'lazada', status: 'PENDING', warehouse_status: 'CHO_XAC_NHAN' });
    assert.equal(lzdPending.mainStatus, 'cho-lay-hang');
    assert.equal(lzdPending.subStatus, 'chua-xu-ly');
    assert.equal(lzdPending.canPrepare, true);

    const ttkAwaiting = classify({ channel: 'tiktok', status: 'AWAITING_SHIPMENT', warehouse_status: 'CHO_DONG_GOI' });
    assert.equal(ttkAwaiting.mainStatus, 'cho-lay-hang');
    assert.equal(ttkAwaiting.subStatus, 'chua-xu-ly');
    assert.equal(ttkAwaiting.canPrepare, true);

    const lzdPacked = classify({ channel: 'lazada', status: 'PACKED' });
    assert.equal(lzdPacked.mainStatus, 'cho-lay-hang');
    assert.equal(lzdPacked.subStatus, 'da-dong-goi');
    assert.equal(lzdPacked.canPrepare, false);

    const ttkCollection = classify({ channel: 'tiktok', status: 'AWAITING_COLLECTION' });
    assert.equal(ttkCollection.mainStatus, 'cho-lay-hang');
    assert.equal(ttkCollection.subStatus, 'da-dong-goi');
    assert.equal(ttkCollection.canPrepare, false);

    const processed = classify({ status: 'PROCESSED', tracking_number: 'SPXVN0999' });
    assert.equal(processed.mainStatus, 'cho-lay-hang');
    assert.equal(processed.subStatus, 'da-xu-ly');
    assert.equal(processed.canPrepare, false);

    const ttkTransit = classify({ channel: 'tiktok', status: 'IN_TRANSIT' });
    assert.equal(ttkTransit.mainStatus, 'dang-giao');
    assert.equal(ttkTransit.canPrepare, false);

    const lzdConfirmed = classify({ channel: 'lazada', status: 'CONFIRMED' });
    assert.equal(lzdConfirmed.mainStatus, 'hoan-thanh');
    assert.equal(lzdConfirmed.canPrepare, false);

    const lzdCanceled = classify({ channel: 'lazada', status: 'CANCELED' });
    assert.equal(lzdCanceled.mainStatus, 'da-huy');
    assert.equal(lzdCanceled.canPrepare, false);

    const inCancel = classify({ status: 'IN_CANCEL' });
    assert.equal(inCancel.mainStatus, 'da-huy');
    assert.equal(inCancel.canPrepare, false);

    for (const retSt of ['RETURNED', 'REVERSE_ORDER', 'FAILED_DELIVERY', 'DELIVERY_FAILED']) {
      const ret = classify({ status: retSt });
      assert.equal(ret.mainStatus, 'tra-hang', `${retSt} must map to tra-hang`);
      assert.equal(ret.isReturn, true);
      assert.equal(ret.canPrepare, false);
    }
  });

  it('TC-R39-M1-02: renderOrdersTable produces 9 aligned columns, resolves shopName, and suppresses Prepare on COMPLETED/CANCELLED', () => {
    const rows: any[] = [];
    const { doc, counters } = createOrderDomMock(rows);
    const sampleOrders = [
      {
        order_sn: '261123COMPLETED01',
        shop_id: '170044686',
        channel: 'shopee',
        status: 'COMPLETED',
        warehouse_status: 'CHO_DONG_GOI',
        tracking_number: 'SPXVN06111',
        shipping_carrier: 'SPX Express',
        total_amount: 189000,
        buyer_name: 'nguyen_van_a',
        created_at: Date.now() - 3600_000,
        items: [{ item_name: 'Kệ nhà tắm inox', sku: 'K268', quantity: 1, price: 189000 }],
      },
      {
        order_sn: '261123RTSOFG02',
        shop_id: '200166591213',
        channel: 'lazada',
        status: 'READY_TO_SHIP',
        warehouse_status: 'CHO_DONG_GOI',
        tracking_number: 'OFG249111',
        shipping_carrier: 'LEX VN',
        total_amount: 95000,
        buyer_name: 'tran_thi_b',
        created_at: Date.now() - 1800_000,
        items: [{ item_name: 'Phích cắm điện', sku: 'K259', quantity: 2, price: 47500 }],
      },
      {
        order_sn: '261123CANCEL03',
        shop_id: '166563639',
        channel: 'shopee',
        status: 'CANCELLED',
        warehouse_status: 'CHO_XAC_NHAN',
        tracking_number: '',
        shipping_carrier: 'SPX Express',
        total_amount: 50000,
        created_at: Date.now() - 7200_000,
        items: [],
      },
    ];

    let hijackedSubTab = false;
    const win: any = {
      currentOrderMainStatus: 'cho-lay-hang',
      currentOrderSubStatus: 'da-xu-ly',
      filterOrderSubTab: () => { hijackedSubTab = true; },
      __OMIHUB_LIVE_STATE__: {
        orders: sampleOrders,
        shops: [
          { shop_id: '170044686', shop_name: 'GIA DỤNG HUY VÂN' },
          { shop_id: '200166591213', shop_name: 'kinhdoanhonlinegiasoc@gmail.com' },
          { shop_id: '166563639', shop_name: 'chihuy2309' },
        ],
      },
      showToast: () => {},
    };

    const fn = new Function('window', 'document', `${fulfillmentJs}\nreturn { renderOrdersTable: window.renderOrdersTable, updateOrderTabCounters: window.updateOrderTabCounters };`);
    const api = fn(win, doc);
    api.renderOrdersTable(sampleOrders);
    api.updateOrderTabCounters(sampleOrders);

    assert.equal(rows.length, 3);
    assert.equal(hijackedSubTab, false, 'Must NOT hijack active da-xu-ly sub-tab');
    assert.equal(counters['order-tab-cnt-all'].innerText, 3);
    assert.equal(counters['order-tab-cnt-completed'].innerText, 1);
    assert.equal(counters['order-tab-cnt-cancelled'].innerText, 1);
    assert.equal(counters['sub-cnt-pending'].innerText, 1);
    assert.equal(counters['sub-cnt-packed'].innerText, 0);

    for (const row of rows) {
      const tdMatches = row.innerHTML.match(/<td[\s>]/g) || [];
      assert.equal(tdMatches.length, 9, 'Every row must have exact 9 <td> columns aligned with <thead> including Hành Trình');
      assert.ok(row.innerHTML.includes('order-timeline-cell'), 'Every row must render separate order-timeline-cell column');
    }

    const completedRow = rows[0].innerHTML;
    assert.ok(completedRow.includes('GIA DỤNG HUY VÂN'), 'Must render resolved shopName in row');
    assert.ok(completedRow.includes('nguyen_van_a'), 'Must render D1 buyer_name in row');
    assert.ok(completedRow.includes('Hoàn thành'), 'Completed order must render Hoàn thành badge');
    assert.ok(!completedRow.includes('singlePrepareOrder('), 'Completed order must NOT have Prepare button');

    const readyOfgRow = rows[1].innerHTML;
    assert.ok(readyOfgRow.includes('kinhdoanhonlinegiasoc@gmail.com'), 'Must render Lazada shopName');
    assert.ok(readyOfgRow.includes('Mã kiện sàn: OFG249111'), 'Must label OFG as package ID rather than MVĐ');
    assert.ok(readyOfgRow.includes('singlePrepareOrder('), 'READY_TO_SHIP order without real tracking must allow Prepare');

    const cancelRow = rows[2].innerHTML;
    assert.ok(cancelRow.includes('Đã huỷ'));
    assert.ok(!cancelRow.includes('singlePrepareOrder('), 'Cancelled order must NOT have Prepare button');

    // Empty orders reset filter-empty row and denominator to / 0 đơn
    counters['filter-empty-orders-row'].style.display = 'table-row';
    rows.length = 0;
    api.renderOrdersTable([]);
    assert.equal(counters['empty-orders-row'].style.display, 'table-row');
    assert.equal(counters['filter-empty-orders-row'].style.display, 'none');
    assert.ok((counters['selected-orders-count'] as any).parentElement.innerHTML.includes('/ 0 đơn'));
  });

  it('TC-R39-M1-03: OmiHubOrderPeriodHistory defaults to lazy single-page cache_total=1 and loads Page 2 on demand', async () => {
    const requestedCalls: Array<{ page?: number; cache_total?: string; include_total?: string; cursor?: string }> = [];
    let renderedOrders: any[] = [];
    let counterOrders: any[] = [];
    const { doc } = createOrderDomMock();

    const makeOrder = (i: number) => ({
      id: `ord_m1_${i}`,
      order_sn: `SN_M1_${i}`,
      shop_id: '170044686',
      channel: 'shopee',
      status: 'COMPLETED',
      warehouse_status: 'DA_GIAO_HANG',
      created_at: 1763856000000 - i * 1000,
    });
    const page1 = Array.from({ length: 200 }, (_, i) => makeOrder(i));
    const page2 = Array.from({ length: 133 }, (_, i) => makeOrder(200 + i));

    const win: any = {
      __OMIHUB_LIVE_STATE__: { orders: [] },
      localStorage: { getItem: () => '' },
      renderOrdersTable: (o: any[]) => { renderedOrders = o; },
      updateOrderTabCounters: (o: any[]) => { counterOrders = o; },
      showToast: () => {},
      apiRequest: async (_method: string, pathname: string, opts: any) => {
        if (pathname === '/api/v1/orders') {
          const q = opts?.query || {};
          requestedCalls.push({
            page: q.page !== undefined ? Number(q.page) : undefined,
            cache_total: q.cache_total,
            include_total: q.include_total,
            cursor: q.cursor,
          });
          const isPage1 = !q.cursor && Number(q.page || 1) === 1;
          return {
            ok: true,
            status: 200,
            json: {
              success: true,
              data: isPage1 ? page1 : page2,
              meta: {
                pagination: {
                  page: isPage1 ? 1 : 2,
                  limit: 200,
                  total: isPage1 ? 333 : null,
                  totalPages: isPage1 ? 2 : null,
                  hasNext: isPage1,
                },
                nextCursor: isPage1 ? 'cur_page2_m1' : null,
                period: { scope: 'current_month', month: '2026-11', currentMonth: '2026-11', timezone: 'Asia/Ho_Chi_Minh' },
              },
            },
          };
        }
        return { ok: true, status: 200, json: { success: true, data: {} } };
      },
    };

    const fn = new Function('window', 'document', `${periodJs}\nreturn window.OmiHubOrderPeriodHistory;`);
    const periodApi = fn(win, doc);
    assert.deepEqual(periodApi.getActiveQuery(), {
      scope: 'current_month',
      page: 1,
      limit: 200,
      cache_total: '1',
    });

    // Initial selectPeriod loads Page 1 ONLY (0 eager multi-page fanout)
    await periodApi.selectPeriod('current_month', '');
    assert.equal(requestedCalls.length, 1);
    assert.equal(requestedCalls[0].page, 1);
    assert.equal(requestedCalls[0].cache_total, '1');
    assert.equal(win.__OMIHUB_LIVE_STATE__.orders.length, 200);
    assert.equal(renderedOrders.length, 200);
    assert.equal(counterOrders.length, 200);
    assert.equal(periodApi.hasMorePages(), true);

    // Explicit lazy loadNextPage uses cursor + include_total='false' and merges Page 2 cleanly
    await periodApi.loadNextPage();
    assert.equal(requestedCalls.length, 2);
    assert.equal(requestedCalls[1].cursor, 'cur_page2_m1');
    assert.equal(requestedCalls[1].include_total, 'false');
    assert.equal(win.__OMIHUB_LIVE_STATE__.orders.length, 333);
    assert.equal(renderedOrders.length, 333);
    assert.equal(counterOrders.length, 333);
    assert.equal(periodApi.hasMorePages(), false);
    assert.equal(periodApi.getPaginationState().totalServer, 333);
  });

  it('TC-R39-M1-04: refreshSummary does NOT eagerly auto-expand pages and monotonic seq blocks A->B->A race', async () => {
    const requestedScopes: string[] = [];
    let renderedCount = 0;
    const { doc } = createOrderDomMock();

    const makeOrder = (prefix: string, i: number) => ({
      id: `ord_${prefix}_${i}`,
      order_sn: `${prefix}_${i}`,
      shop_id: '170044686',
      channel: 'shopee',
      status: 'COMPLETED',
      created_at: 1763856000000 - i * 1000,
    });
    const page1 = Array.from({ length: 200 }, (_, i) => makeOrder('INIT', i));

    let resolveSlowFirst: ((v: any) => void) | null = null;
    const win: any = {
      __OMIHUB_LIVE_STATE__: { orders: page1.slice() },
      localStorage: { getItem: () => '' },
      renderOrdersTable: (o: any[]) => { renderedCount = o.length; },
      updateOrderTabCounters: () => {},
      showToast: () => {},
      apiRequest: async (_method: string, pathname: string, opts: any) => {
        if (pathname === '/api/v1/orders') {
          const scope = opts?.query?.scope;
          const p = Number(opts?.query?.page || 1);
          requestedScopes.push(`${scope}:${p}`);
          if (scope === 'month' && opts?.query?.month === '2026-10' && !resolveSlowFirst) {
            return await new Promise((resolve) => { resolveSlowFirst = resolve; });
          }
          return {
            ok: true,
            status: 200,
            json: {
              success: true,
              data: Array.from({ length: 200 }, (_, i) => makeOrder(`${scope}_P${p}`, i)),
              meta: {
                pagination: { page: p, limit: 200, total: 2400, totalPages: 12, hasNext: p < 12 },
                period: { scope, month: opts?.query?.month || '2026-11', currentMonth: '2026-11', timezone: 'Asia/Ho_Chi_Minh' },
              },
            },
          };
        }
        return { ok: true, status: 200, json: { success: true, data: {} } };
      },
    };

    const fn = new Function('window', 'document', `${periodJs}\nreturn window.OmiHubOrderPeriodHistory;`);
    const periodApi = fn(win, doc);

    // Trigger refreshSummary with 12 totalPages -> must NOT eagerly fire pages 2..5
    await periodApi.refreshSummary({
      pagination: { page: 1, limit: 200, total: 2400, totalPages: 12, hasNext: true },
      nextCursor: 'cur_init_2',
      period: { scope: 'current_month', month: '2026-11', currentMonth: '2026-11', timezone: 'Asia/Ho_Chi_Minh' },
    });
    await new Promise(r => setTimeout(r, 20));
    assert.deepEqual(requestedScopes, [], 'refreshSummary must not trigger eager background order fetches');
    assert.equal(win.__OMIHUB_LIVE_STATE__.orders.length, 200);
    assert.equal(periodApi.hasMorePages(), true);
    assert.equal(periodApi.getPaginationState().totalServer, 2400);

    // Verify rapid A -> B -> A race: slow first request for 2026-10 must NOT overwrite later 2026-10 selection
    const pSlow = periodApi.selectPeriod('month', '2026-10');
    await periodApi.selectPeriod('history', '');
    await periodApi.selectPeriod('month', '2026-10');
    assert.equal(renderedCount, 200);
    const latestFirstSn = win.__OMIHUB_LIVE_STATE__.orders[0].order_sn;
    assert.ok(latestFirstSn.startsWith('month_P1_'));
    if (resolveSlowFirst) {
      resolveSlowFirst({
        ok: true,
        status: 200,
        json: {
          success: true,
          data: [{ order_sn: 'STALE_SLOW_ORDER', shop_id: '170044686', status: 'UNPAID' }],
          meta: { pagination: { page: 1, limit: 200, total: 1, totalPages: 1, hasNext: false }, period: { scope: 'month', month: '2026-10', currentMonth: '2026-11', timezone: 'Asia/Ho_Chi_Minh' } },
        },
      });
    }
    await pSlow;
    assert.notEqual(win.__OMIHUB_LIVE_STATE__.orders[0].order_sn, 'STALE_SLOW_ORDER', 'Stale request must be dropped by requestSeq');
  });
});

const MOBILE_TEST_ROOT = path.resolve(import.meta.dirname, '../..');
const fulfillmentJs = fs.readFileSync(path.join(MOBILE_TEST_ROOT, 'apps/fe/js/orders/order-fulfillment.js'), 'utf8');
const periodHistoryJs = fs.readFileSync(path.join(MOBILE_TEST_ROOT, 'apps/fe/js/orders/order-period-history.js'), 'utf8');
const mobileOrdersJs = fs.readFileSync(path.join(MOBILE_TEST_ROOT, 'apps/fe/js/orders/order-fulfillment-mobile.js'), 'utf8');
const gateBootJs = fs.readFileSync(path.join(MOBILE_TEST_ROOT, 'apps/fe/js/dashboard/omihub-gate-boot.js'), 'utf8');
const mobileCss = fs.readFileSync(path.join(MOBILE_TEST_ROOT, 'apps/fe/css/r35-erp-mobile.css'), 'utf8');

function createMockElement(tagName: string, id = ''): any {
  const attrs: Record<string, string> = {};
  const classSet = new Set<string>();
  const children: any[] = [];
  let innerHtmlVal = '';
  let textVal = '';
  const listeners: Record<string, Array<(ev: any) => void>> = {};

  const el: any = {
    tagName: tagName.toUpperCase(),
    id,
    value: '',
    checked: false,
    disabled: false,
    scrollLeft: 0,
    style: {},
    parentNode: null,
    parentElement: null,
    get firstChild() {
      return children[0] || null;
    },
    get children() {
      return children;
    },
    get className() {
      return Array.from(classSet).join(' ');
    },
    set className(val: string) {
      classSet.clear();
      String(val || '')
        .split(/\s+/)
        .filter(Boolean)
        .forEach((c) => classSet.add(c));
    },
    classList: {
      add: (...cls: string[]) => cls.forEach((c) => c && classSet.add(c)),
      remove: (...cls: string[]) => cls.forEach((c) => classSet.delete(c)),
      toggle: (c: string, force?: boolean) => {
        if (force === true) {
          classSet.add(c);
          return true;
        }
        if (force === false) {
          classSet.delete(c);
          return false;
        }
        if (classSet.has(c)) {
          classSet.delete(c);
          return false;
        }
        classSet.add(c);
        return true;
      },
      contains: (c: string) => classSet.has(c),
    },
    set innerHTML(val: string) {
      innerHtmlVal = String(val ?? '');
    },
    get innerHTML() {
      return innerHtmlVal;
    },
    set innerText(val: string) {
      textVal = String(val ?? '');
    },
    get innerText() {
      return textVal;
    },
    set textContent(val: string) {
      textVal = String(val ?? '');
    },
    get textContent() {
      return textVal;
    },
    setAttribute(k: string, v: string) {
      attrs[k] = String(v);
      if (k === 'id') el.id = String(v);
      if (k === 'class') el.className = String(v);
    },
    getAttribute(k: string) {
      if (k === 'id') return el.id || null;
      return attrs[k] !== undefined ? attrs[k] : null;
    },
    appendChild(child: any) {
      children.push(child);
      child.parentNode = el;
      child.parentElement = el;
      return child;
    },
    insertBefore(newNode: any, refNode: any) {
      const idx = refNode ? children.indexOf(refNode) : -1;
      if (idx >= 0) {
        children.splice(idx, 0, newNode);
      } else {
        children.unshift(newNode);
      }
      newNode.parentNode = el;
      newNode.parentElement = el;
      return newNode;
    },
    remove() {
      if (el.parentNode && Array.isArray(el.parentNode.children)) {
        const idx = el.parentNode.children.indexOf(el);
        if (idx >= 0) el.parentNode.children.splice(idx, 1);
      }
      el.parentNode = null;
      el.parentElement = null;
    },
    addEventListener(type: string, fn: (ev: any) => void) {
      if (!listeners[type]) listeners[type] = [];
      listeners[type].push(fn);
    },
    dispatchEvent(ev: any) {
      const list = listeners[ev?.type] || [];
      list.forEach((fn) => fn(ev));
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    closest: () => null,
  };
  return el;
}

function createOrderMobileHarness(options: { innerWidth?: number; orders?: any[]; shops?: any[] } = {}) {
  const byIdMap = new Map<string, any>();
  const tbodyRows: any[] = [];
  const toastCalls: string[] = [];
  const modalOpens: string[] = [];

  const viewOrderList = createMockElement('div', 'view-order-list');
  const tbody = createMockElement('tbody', 'orders-table-tbody');
  const emptyRow = createMockElement('tr', 'empty-orders-row');
  const filterEmptyRow = createMockElement('tr', 'filter-empty-orders-row');
  const searchInput = createMockElement('input', 'order-search-input');
  const instantCb = createMockElement('input', 'cb-filter-instant');
  const selCountSpan = createMockElement('strong', 'selected-orders-count');
  const selParent = createMockElement('span', '');
  selParent.appendChild(selCountSpan);
  const quickViewList = createMockElement('div', 'modal-view-items-list');
  const quickSearchInput = createMockElement('input', 'modal-view-search-input');

  const counterIds = [
    'order-tab-cnt-all',
    'order-tab-cnt-ready',
    'order-tab-cnt-shipping',
    'order-tab-cnt-delivered',
    'order-tab-cnt-completed',
    'order-tab-cnt-cancelled',
    'order-tab-cnt-return',
    'sub-cnt-unpaid',
    'sub-cnt-pending',
    'sub-cnt-processed',
    'sub-cnt-packed',
    'btn-sub-unpaid',
    'order-sub-tabs-bar',
    'label-period-current-month',
    'badge-current-month-count',
    'badge-history-count',
    'badge-old-pending-count',
    'badge-old-complaints-count',
    'order-period-active-label',
  ];

  [
    viewOrderList,
    tbody,
    emptyRow,
    filterEmptyRow,
    searchInput,
    instantCb,
    selCountSpan,
    quickViewList,
    quickSearchInput,
  ].forEach((node) => {
    if (node.id) byIdMap.set(node.id, node);
  });
  counterIds.forEach((id) => byIdMap.set(id, createMockElement('div', id)));

  tbody.appendChild = (tr: any) => {
    tbodyRows.push(tr);
    return tr;
  };
  tbody.querySelectorAll = (sel: string) => {
    if (sel.includes(':not(')) {
      return tbodyRows.filter(
        (r) => !['empty-orders-row', 'filter-empty-orders-row', 'orders-auth-error-row'].includes(r.id)
      );
    }
    return tbodyRows.slice();
  };

  function wrapInnerHtmlObserver(node: any) {
    const origSetInner = Object.getOwnPropertyDescriptor(node, 'innerHTML')?.set;
    Object.defineProperty(node, 'innerHTML', {
      configurable: true,
      get: () => node.__htmlVal || '',
      set: (v: string) => {
        node.__htmlVal = String(v ?? '');
        if (origSetInner) origSetInner.call(node, v);
        collectSubContainersFromHtml(node);
      },
    });
  }

  function collectSubContainersFromHtml(root: any): Record<string, any> {
    const out: Record<string, any> = {};
    const idMatches = Array.from(String(root.innerHTML || '').matchAll(/id="([^"]+)"/g));
    for (const m of idMatches) {
      const id = m[1];
      if (!byIdMap.has(id)) {
        const tag = id.includes('input') ? 'input' : (id.includes('sel') ? 'select' : 'div');
        const stub = createMockElement(tag, id);
        if (id === 'shv-ord-mob-list') {
          stub.querySelectorAll = (sel: string) => {
            if (sel === 'table') {
              const matches = String(stub.innerHTML || '').match(/<table\b/gi);
              return matches ? matches.map(() => ({ tagName: 'TABLE' })) : [];
            }
            return [];
          };
        }
        wrapInnerHtmlObserver(stub);
        byIdMap.set(id, stub);
        out[id] = stub;
      }
    }
    return out;
  }

  const origViewInsert = viewOrderList.insertBefore.bind(viewOrderList);
  viewOrderList.insertBefore = (node: any, ref: any) => {
    if (node.id) byIdMap.set(node.id, node);
    wrapInnerHtmlObserver(node);
    return origViewInsert(node, ref);
  };

  const doc: any = {
    readyState: 'complete',
    activeElement: null,
    body: createMockElement('body', 'body'),
    head: createMockElement('head', 'head'),
    addEventListener: () => {},
    getElementById: (id: string) => {
      if (byIdMap.has(id)) return byIdMap.get(id);
      if (id === 'shv-orders-mobile-root') return null;
      return null;
    },
    querySelector: (sel: string) => {
      if (sel === '.feature-tabs-bar') return null;
      if (sel === '.data-card') return null;
      if (sel === '#modal-view-items-list .order-detail-timeline-card') return null;
      if (sel.includes('.shv-ord-sheet-backdrop.is-open')) {
        const fs = byIdMap.get('shv-ord-filter-sheet');
        const as = byIdMap.get('shv-ord-actions-sheet');
        if (fs && fs.classList?.contains('is-open')) return fs;
        if (as && as.classList?.contains('is-open')) return as;
        return null;
      }
      return null;
    },
    querySelectorAll: (sel: string) => {
      if (sel === '#orders-table-tbody tr') return tbodyRows.slice();
      if (sel === '.order-cb:checked' || sel === '.order-cb:checked, .shv-ord-mob-cb:checked') {
        return tbodyRows
          .filter((r) => Boolean(r.__checked))
          .map((r) => ({
            checked: true,
            getAttribute: (k: string) => (k === 'data-ordersn' ? r.getAttribute('data-ordersn') : null),
            closest: () => r,
          }));
      }
      if (sel === '#orders-table-tbody .order-cb' || sel === 'input.order-cb') {
        return tbodyRows.map((r) => ({
          get checked() {
            return Boolean(r.__checked);
          },
          set checked(v: boolean) {
            r.__checked = Boolean(v);
          },
          getAttribute: (k: string) => (k === 'data-ordersn' ? r.getAttribute('data-ordersn') : null),
          closest: () => r,
        }));
      }
      if (sel === '#shv-orders-mobile-root table') {
        const list = byIdMap.get('shv-ord-mob-list');
        const root = byIdMap.get('shv-orders-mobile-root');
        const combined = String(root?.innerHTML || '') + String(list?.innerHTML || '');
        const matches = combined.match(/<table\b/gi);
        return matches ? matches.map(() => ({ tagName: 'TABLE' })) : [];
      }
      return [];
    },
    createElement: (tag: string) => createMockElement(tag),
  };

  const win: any = {
    innerWidth: options.innerWidth ?? 390,
    currentOrderMainStatus: 'all',
    currentOrderSubStatus: 'all',
    __OMIHUB_LIVE_STATE__: {
      orders: options.orders || [],
      shops: options.shops || [],
    },
    localStorage: { getItem: () => 'staff-token-test' },
    showToast: (msg: string) => toastCalls.push(msg),
    openModal: (id: string) => modalOpens.push(id),
    closeModal: () => {},
    updateSelectedOrdersCount: () => {
      const checkedCount = tbodyRows.filter((r) => Boolean(r.__checked)).length;
      selCountSpan.innerText = String(checkedCount);
    },
    addEventListener: () => {},
  };
  win.window = win;
  win.document = doc;

  const ctx = vm.createContext({
    window: win,
    document: doc,
    globalThis: win,
    Map,
    Set,
    URL,
    URLSearchParams,
    Date,
    Number,
    String,
    Array,
    Math,
    JSON,
    setTimeout,
    clearTimeout,
    Promise,
  });

  vm.runInContext(financeJs, ctx);
  vm.runInContext(fulfillmentJs, ctx);
  vm.runInContext(periodHistoryJs, ctx);
  vm.runInContext(mobileOrdersJs, ctx);

  return { win, doc, byIdMap, tbodyRows, quickViewList, modalOpens, toastCalls };
}

describe('R39 Orders Mobile WebApp (Rule 0F, Zero-Table)', () => {
  it('TC-ORD-MOB-01: loads the period controller and extracted mobile adapter in gate-boot with 0-<table> and Rule 0F mobile CSS', () => {
    assert.ok(gateBootJs.includes('./js/orders/order-period-history.js'), 'Boot loader must load order-period-history.js');
    assert.ok(gateBootJs.includes('./js/orders/order-fulfillment-mobile.js'), 'Boot loader must load the extracted mobile adapter');
    assert.ok(gateBootJs.indexOf('./js/orders/order-fulfillment-mobile.js') > gateBootJs.indexOf('./js/orders/order-period-history.js'), 'Mobile adapter must load after period history');
    assert.ok(mobileOrdersJs.includes('window.OmiHubOrdersMobile'), 'order-fulfillment-mobile.js must expose OmiHubOrdersMobile');
    const mobileIdx = mobileOrdersJs.indexOf('OMIHUB ERP — ORDERS MOBILE WEBAPP');
    assert.ok(mobileIdx > 0, 'Mobile orders section marker must exist');
    const mobileSection = mobileOrdersJs.slice(mobileIdx);
    assert.ok(!/<table\b/i.test(mobileSection), 'Mobile orders section must contain zero <table> tags');
    assert.ok(mobileCss.includes('body[data-active-view="view-order-list"] .content-topbar'), 'Mobile CSS must hide duplicate topbar on #view-order-list');
    assert.ok(mobileCss.includes('#view-order-list #shv-ord-desk-channel-bar'), 'Mobile CSS must hide #shv-ord-desk-channel-bar on mobile viewports and frame');
    assert.ok(mobileCss.includes('.canvas-stage.mobile-frame-active #view-order-list #shv-ord-desk-channel-bar'), 'Mobile CSS must hide #shv-ord-desk-channel-bar in mobile-frame-active');
    assert.ok(mobileCss.includes('#shv-orders-mobile-root {\n  display: none;\n}') || mobileCss.includes('#shv-orders-mobile-root {\r\n  display: none;\r\n}'), 'Mobile orders root must stay hidden by default on desktop');
    assert.ok(mobileCss.includes('.order-detail-meta-strip'), 'Mobile CSS must format order detail metadata cleanly');
  });

  it('TC-ORD-MOB-02: renders 0-<table> vertical cards with marketplace status, warehouse status, revenue, tracking, timeline, and actions', () => {
    const sampleOrders = [
      {
        id: 'o1',
        order_sn: '261130SHP001',
        channel: 'shopee',
        shop_id: 'sp_1',
        status: 'SHIPPED',
        warehouse_status: 'CHO_XAC_NHAN',
        total_amount: 159000,
        payment_method: 'COD',
        payment_status: 'COD',
        tracking_number: 'SPXVN06999888',
        shipping_carrier: 'SPX Express - Hỏa Tốc',
        buyer_username: 'nguyenvana',
        created_at: 1796000000000,
        items: [{ item_name: 'Gioăng Bồn Cầu Chống Mùi H168', sku: 'H168', quantity: 1, price: 159000 }],
        logistics_timeline: {
          syncStatus: 'OK',
          eventsCount: 2,
          events: [
            {
              title: 'Đang giao hàng',
              description: 'Shipper đang giao tại Quận Bình Thạnh',
              location: 'TP.HCM',
              timestampMs: 1796005000000,
              isWarehouseEvent: false,
            },
          ],
        },
      },
      {
        id: 'o2',
        order_sn: '531159400417600',
        channel: 'tiktok',
        shop_id: 'tt_1',
        status: 'AWAITING_SHIPMENT',
        warehouse_status: 'CHO_XAC_NHAN',
        total_amount: 41400,
        payment_method: 'Online',
        payment_status: 'PAID',
        tracking_number: '',
        shipping_carrier: 'J&T Express',
        created_at: 1796001000000,
        items: [{ item_name: 'Đầu vòi tăng áp K189', sku: 'K189', quantity: 1, price: 41400 }],
        logistics_timeline: { syncStatus: 'MISSING', eventsCount: 0, events: [] },
      },
      {
        id: 'o3',
        order_sn: 'LZD99887766',
        channel: 'lazada',
        shop_id: 'lz_1',
        status: 'READY_TO_SHIP',
        warehouse_status: 'DA_DONG_GOI',
        total_amount: 250000,
        tracking_number: 'LEXVN001122',
        shipping_carrier: 'LEX VN',
        created_at: 1796002000000,
        items: [{ item_name: 'Set 50 Túi Lưới Lọc Rác', sku: 'K98', quantity: 2, price: 125000 }],
        logistics_timeline: { syncStatus: 'ERROR', eventsCount: 0, events: [] },
      },
    ];

    const h = createOrderMobileHarness({
      innerWidth: 390,
      orders: sampleOrders,
      shops: [
        { shop_id: 'sp_1', shop_name: 'Shop Huy Vân Shopee' },
        { shop_id: 'tt_1', shop_name: 'Gia Dụng Huy Vân TT' },
        { shop_id: 'lz_1', shop_name: 'Huy Vân Lazada' },
      ],
    });

    h.win.renderOrdersTable(sampleOrders);
    h.win.updateOrderTabCounters(sampleOrders);

    assert.equal(h.doc.querySelectorAll('#shv-orders-mobile-root table').length, 0, 'Mobile Orders root must render 0 <table> elements');

    const listEl = h.byIdMap.get('shv-ord-mob-list');
    const html = String(listEl.innerHTML || '');
    assert.ok(!/<table\b/i.test(html), 'Mobile card list HTML must not contain <table>');
    assert.ok(html.includes('#261130SHP001'));
    assert.ok(html.includes('159.000 đ'));
    assert.ok(html.includes('COD'));
    assert.ok(html.includes('SPXVN06999888'));
    assert.ok(html.includes('HỎA TỐC'));
    assert.ok(html.includes('Đang giao hàng'));
    assert.ok(html.includes('Shipper đang giao tại Quận Bình Thạnh'));
    assert.ok(html.includes('>Kho: Đã xuất kho<'));
    assert.ok(!html.includes('Kho: Kho:'), 'Warehouse badge must not duplicate Kho: prefix');

    assert.ok(html.includes('#531159400417600'));
    assert.ok(html.includes('Chưa xử lý'));
    assert.ok(html.includes('Kho: Chờ xác nhận'));
    assert.ok(html.includes('41.400 đ'));
    assert.ok(html.includes('Chưa có hành trình vận chuyển'));
    assert.ok(html.includes('Chuẩn bị'));

    assert.ok(html.includes('Lỗi đồng bộ hành trình'));
    assert.ok(html.includes('In'));
    assert.ok(html.includes('Chi tiết &amp; Tài chính'));
  });

  it('TC-ORD-MOB-03: filters by status, search, express, and advanced filters cleanly and syncs checkboxes without double counting', () => {
    const sampleOrders = [
      {
        id: 'o1',
        order_sn: '261130EXP01',
        channel: 'shopee',
        shop_id: 'sp_1',
        status: 'READY_TO_SHIP',
        warehouse_status: 'CHO_XAC_NHAN',
        total_amount: 120000,
        shipping_carrier: 'SPX Instant - Hỏa Tốc',
        items: [{ item_name: 'Kệ bếp', sku: 'KB01', quantity: 1, price: 120000 }],
      },
      {
        id: 'o2',
        order_sn: '261130STD02',
        channel: 'tiktok',
        shop_id: 'tt_1',
        status: 'SHIPPED',
        warehouse_status: 'CHO_XAC_NHAN',
        total_amount: 80000,
        shipping_carrier: 'J&T Express',
        tracking_number: 'JT123456',
        items: [{ item_name: 'Vòi sen', sku: 'VS02', quantity: 1, price: 80000 }],
      },
    ];

    const h = createOrderMobileHarness({ innerWidth: 390, orders: sampleOrders });
    h.win.renderOrdersTable(sampleOrders);

    assert.equal(h.win.OmiHubOrdersMobile.getFilteredOrders().length, 2);

    h.win.currentOrderMainStatus = 'cho-lay-hang';
    h.win.applyOrderFilters();
    assert.equal(h.win.OmiHubOrdersMobile.getFilteredOrders().length, 1);
    assert.equal(h.win.OmiHubOrdersMobile.getFilteredOrders()[0].order_sn, '261130EXP01');

    h.win.currentOrderMainStatus = 'all';
    h.byIdMap.get('order-search-input').value = 'JT123456';
    h.win.applyOrderFilters();
    assert.equal(h.win.OmiHubOrdersMobile.getFilteredOrders().length, 1);
    assert.equal(h.win.OmiHubOrdersMobile.getFilteredOrders()[0].order_sn, '261130STD02');

    // Verify checkbox sync deduplicates and keeps getSelectedOrders() at 1
    h.byIdMap.get('order-search-input').value = '';
    h.win.applyOrderFilters();
    h.tbodyRows[0].__checked = true;
    h.win.updateSelectedOrdersCount();
    h.win.OmiHubOrderFulfillmentCore.syncSelectionScopeTransparency();
    assert.equal(h.win.getSelectedOrders().length, 1);
    const selBarHtml = String(h.byIdMap.get('shv-ord-mob-selection-bar').innerHTML || '');
    assert.ok(selBarHtml.includes('Đã chọn <strong>1</strong> đơn'));
  });

  it('TC-ORD-MOB-04: renderItemsInQuickView displays enriched metadata, timeline card, and finance card + auth notice card renders on 401', () => {
    const order = {
      id: 'o1',
      order_sn: '261130DETAIL1',
      channel: 'shopee',
      shop_id: 'sp_1',
      status: 'READY_TO_SHIP',
      warehouse_status: 'CHO_XAC_NHAN',
      total_amount: 199000,
      payment_method: 'COD',
      tracking_number: 'SPXVN123456',
      shipping_carrier: 'SPX Express',
      buyer_username: 'khach_vip',
      created_at: 1796000000000,
      items: [{ item_name: 'Kệ gia vị', sku: 'KGV1', quantity: 1, price: 199000 }],
    };
    const h = createOrderMobileHarness({
      innerWidth: 390,
      orders: [order],
      shops: [{ shop_id: 'sp_1', shop_name: 'Huy Vân Official' }],
    });

    h.win.viewOrderDetail('261130DETAIL1');
    const detailHtml = String(h.quickViewList.innerHTML || '');
    assert.ok(h.modalOpens.includes('modal-view-items'));
    assert.ok(detailHtml.includes('Trạng thái sàn:'));
    assert.ok(detailHtml.includes('Trạng thái kho:'));
    assert.ok(detailHtml.includes('Doanh thu đơn:'));
    assert.ok(detailHtml.includes('199.000 đ'));
    assert.ok(detailHtml.includes('Shopee · Huy Vân Official'));
    assert.ok(detailHtml.includes('khach_vip'));
    assert.ok(detailHtml.includes('order-detail-timeline-card'));
    assert.ok(detailHtml.includes('order-detail-finance-card'));

    h.win.renderOrdersAuthNotice();
    const mobHtml = String(h.byIdMap.get('shv-ord-mob-list').innerHTML || '');
    assert.ok(mobHtml.includes('Chưa xác thực phiên nhân viên OmiHub'));
    assert.ok(mobHtml.includes('Đăng Nhập Nhân Viên OmiHub'));
  });

  it('TC-ORD-MOB-05: Filter and Actions bottom sheets open/close cleanly without <table> tags', () => {
    const h = createOrderMobileHarness({
      innerWidth: 390,
      orders: [],
      shops: [{ shop_id: 'sp_1', shop_name: 'Shop 1', channel: 'shopee' }],
    });

    h.win.OmiHubOrdersMobile.openFilterSheet();
    let sheetsHtml = String(h.byIdMap.get('shv-ord-mob-sheets').innerHTML || '');
    assert.ok(sheetsHtml.includes('id="shv-ord-filter-sheet" class="shv-fin-sheet-backdrop shv-ord-sheet-backdrop is-open"'));
    assert.ok(!/<table\b/i.test(sheetsHtml));

    h.win.OmiHubOrdersMobile.openActionsSheet();
    sheetsHtml = String(h.byIdMap.get('shv-ord-mob-sheets').innerHTML || '');
    assert.ok(sheetsHtml.includes('id="shv-ord-actions-sheet" class="shv-fin-sheet-backdrop shv-ord-sheet-backdrop is-open"'));
    assert.ok(sheetsHtml.includes('Chuẩn bị hàng loạt'));
    assert.ok(sheetsHtml.includes('Xuất Excel (CSV)'));

    h.win.OmiHubOrdersMobile.closeActionsSheet();
    sheetsHtml = String(h.byIdMap.get('shv-ord-mob-sheets').innerHTML || '');
    assert.ok(!sheetsHtml.includes('shv-ord-actions-sheet" class="shv-fin-sheet-backdrop shv-ord-sheet-backdrop is-open"'));
  });

  it('TC-ORD-MOB-06: real DOM input/change/click events sync search, checkbox selection, filters sheet, and card detail open', () => {
    const sampleOrders = [
      {
        id: 'o1',
        order_sn: '261130EVT01',
        channel: 'shopee',
        shop_id: 'sp_1',
        status: 'READY_TO_SHIP',
        warehouse_status: 'CHO_XAC_NHAN',
        total_amount: 99000,
        shipping_carrier: 'SPX Express',
        items: [{ item_name: 'Kệ nhà tắm', sku: 'KNT01', quantity: 1, price: 99000 }],
      },
      {
        id: 'o2',
        order_sn: '261130EVT02',
        channel: 'tiktok',
        shop_id: 'tt_1',
        status: 'SHIPPED',
        warehouse_status: 'CHO_XAC_NHAN',
        total_amount: 145000,
        shipping_carrier: 'J&T Express',
        items: [{ item_name: 'Móc treo', sku: 'MT02', quantity: 1, price: 145000 }],
      },
    ];

    const h = createOrderMobileHarness({
      innerWidth: 390,
      orders: sampleOrders,
      shops: [
        { shop_id: 'sp_1', shop_name: 'Shopee 1', channel: 'shopee' },
        { shop_id: 'tt_1', shop_name: 'TikTok 1', channel: 'tiktok' },
      ],
    });
    h.win.renderOrdersTable(sampleOrders);

    const mobRoot = h.byIdMap.get('shv-orders-mobile-root');
    const mobSearch = h.byIdMap.get('shv-ord-mob-search-input');

    // 1. Real input event syncs desktop #order-search-input and filters mobile list
    mobSearch.value = '261130EVT02';
    mobRoot.dispatchEvent({ type: 'input', target: mobSearch });
    assert.equal(h.byIdMap.get('order-search-input').value, '261130EVT02');
    assert.equal(h.win.OmiHubOrdersMobile.getFilteredOrders().length, 1);
    assert.equal(h.win.OmiHubOrdersMobile.getFilteredOrders()[0].order_sn, '261130EVT02');

    // Clear search via real click on clear button
    const clearBtn: any = {
      closest: (sel: string) =>
        sel === '[data-mob-action]' ? { getAttribute: () => 'clear-search' } : null,
      classList: { contains: () => false },
    };
    mobRoot.dispatchEvent({ type: 'click', target: clearBtn, stopPropagation: () => {} });
    assert.equal(h.win.OmiHubOrdersMobile.getFilteredOrders().length, 2);

    // 2. Real change event on .shv-ord-mob-cb syncs .order-cb without double counting
    const mobCb: any = {
      checked: true,
      classList: { contains: (c: string) => c === 'shv-ord-mob-cb' },
      getAttribute: (k: string) => (k === 'data-mob-ordersn' ? '261130EVT01' : null),
    };
    mobRoot.dispatchEvent({ type: 'change', target: mobCb });
    assert.equal(h.win.getSelectedOrders().length, 1);
    assert.equal(h.win.getSelectedOrders()[0].order_sn, '261130EVT01');
    assert.ok(String(h.byIdMap.get('shv-ord-mob-selection-bar').innerHTML || '').includes('Đã chọn <strong>1</strong> đơn'));

    // 3. Real click on card opens modal-view-items via viewOrderDetail
    const cardTarget: any = {
      classList: { contains: () => false },
      closest: (sel: string) => (sel === '.shv-ord-card' ? { getAttribute: () => '261130EVT02' } : null),
    };
    mobRoot.dispatchEvent({ type: 'click', target: cardTarget });
    assert.ok(h.modalOpens.includes('modal-view-items'));
    assert.ok(String(h.quickViewList.innerHTML || '').includes('#261130EVT02'));

    // 4. Real click on apply-filters-sheet applies shop/channel filters from sheet selects
    h.win.OmiHubOrdersMobile.openFilterSheet();
    const shopSel = h.byIdMap.get('shv-ord-mob-shop-sel');
    const chSel = h.byIdMap.get('shv-ord-mob-ch-sel');
    const crSel = h.byIdMap.get('shv-ord-mob-carrier-sel');
    const vdSel = h.byIdMap.get('shv-ord-mob-video-sel');
    const instCb = h.byIdMap.get('shv-ord-mob-instant-cb');
    assert.ok(shopSel && chSel && crSel && vdSel && instCb, 'Filter sheet inputs must be mounted in DOM');
    shopSel.value = 'tt_1';
    chSel.value = 'tiktok';
    crSel.value = 'all';
    vdSel.value = 'all';
    instCb.checked = false;
    const applyFilterBtn: any = {
      classList: { contains: () => false },
      closest: (sel: string) =>
        sel === '[data-mob-action]' ? { getAttribute: () => 'apply-filters-sheet' } : null,
    };
    mobRoot.dispatchEvent({ type: 'click', target: applyFilterBtn, stopPropagation: () => {} });
    assert.equal(h.win.OmiHubOrdersMobile.getFilteredOrders().length, 1);
    assert.equal(h.win.OmiHubOrdersMobile.getFilteredOrders()[0].order_sn, '261130EVT02');
  });

  it('TC-ORD-MOB-07: modal detail removes duplicate Kho: prefix and triggers live timeline refresh button cleanly', async () => {
    const order = {
      id: 'o_tl_1',
      order_sn: '261130TL99',
      channel: 'shopee',
      shop_id: '178449745',
      status: 'SHIPPED',
      warehouse_status: 'DA_XUAT_KHO',
      total_amount: 320000,
      payment_method: 'COD',
      tracking_number: 'OFG261130999',
      shipping_carrier: 'SPX Express',
      created_at: 1796000000000,
      items: [{ item_name: 'Kệ bếp đa năng', sku: 'KBDN-1', quantity: 1, price: 320000 }],
      logistics_timeline: { syncStatus: 'MISSING', eventsCount: 0, events: [] },
    };
    const h = createOrderMobileHarness({
      innerWidth: 390,
      orders: [order],
      shops: [{ shop_id: '178449745', shop_name: 'phambich2312' }],
    });
    const apiCalls: Array<{ method: string; url: string; body?: any }> = [];
    h.win.apiRequest = async (method: string, url: string, opts?: any) => {
      apiCalls.push({ method, url, body: opts?.body });
      if (url === '/api/v1/orders/reconcile-logistics-timeline') {
        return { ok: true, status: 200, json: { success: true, data: { updatedCount: 1 } } };
      }
      if (url.startsWith('/api/v1/orders/261130TL99/logistics-timeline')) {
        return {
          ok: true,
          status: 200,
          json: {
            success: true,
            data: {
              trackingNumber: 'SPXVN261130REAL',
              shippingCarrier: 'SPX Express',
              timeline: {
                syncStatus: 'OK',
                lastSyncedAt: 1796018000000,
                eventsCount: 1,
                events: [{ timestampMs: 1796017900000, title: 'Đang giao hàng', description: 'Bưu tá đang giao', location: 'Q.12, TP.HCM' }],
              },
            },
          },
        };
      }
      return { ok: false, status: 404, json: {} };
    };

    h.win.viewOrderDetail('261130TL99');
    const initialHtml = String(h.quickViewList.innerHTML || '');
    assert.ok(!initialHtml.includes('Trạng thái kho:</strong> <span style="background:#f1f5f9; padding:2px 6px; border-radius:4px; font-weight:600;">Kho:'), 'Modal meta strip must NOT duplicate Kho: prefix');
    assert.ok(initialHtml.includes('order-timeline-refresh-btn'), 'Modal timeline card must include manual refresh button');

    const mockCard: any = {
      outerHTML: '',
      getAttribute: (k: string) => (k === 'data-order-sn' ? '261130TL99' : null),
    };
    h.quickViewList.querySelector = (sel: string) => (sel === '.order-detail-timeline-card' ? mockCard : null);
    const mockBtn: any = {
      isConnected: true,
      disabled: false,
      innerHTML: '🔄 Cập nhật',
      getAttribute: (k: string) =>
        k === 'data-order-sn' ? '261130TL99' : k === 'data-shop-id' ? '178449745' : k === 'data-channel' ? 'shopee' : null,
    };

    // Seed checked desktop checkbox on table row so we prove targeted timeline update does NOT wipe .order-cb selection
    const timelineCellMock: any = { innerHTML: '' };
    const desktopRowMock: any = {
      __checked: true,
      getAttribute: (k: string) => (k === 'data-ordersn' ? '261130TL99' : null),
      querySelector: (sel: string) => (sel === '.order-timeline-cell' ? timelineCellMock : null),
    };
    h.tbodyRows.push(desktopRowMock);

    const res = await h.win.refreshOrderDetailTimeline(mockBtn);
    assert.equal(res.ok, true);
    assert.ok(apiCalls.some((c) => c.method === 'POST' && c.url === '/api/v1/orders/reconcile-logistics-timeline'));
    assert.ok(apiCalls.some((c) => c.method === 'GET' && c.url.includes('/api/v1/orders/261130TL99/logistics-timeline')));
    assert.ok(mockCard.outerHTML.includes('Bưu tá đang giao'));
    assert.equal(order.tracking_number, 'SPXVN261130REAL', 'Placeholder OFG tracking should upgrade to real SPXVN tracking');
    assert.equal(desktopRowMock.__checked, true, 'Targeted timeline update must NOT wipe checked desktop .order-cb selections');

    // TikTok refresh sends targeted orderSns and breaks immediately when bridge status returns 507
    const ttOrder = {
      id: 'o_tt_99',
      order_sn: '261130TT99',
      channel: 'tiktok',
      shop_id: '7494533412491856679',
      status: 'SHIPPED',
      warehouse_status: 'DA_XUAT_KHO',
      total_amount: 199000,
      items: [{ item_name: 'Kệ bếp', sku: 'KB-99', quantity: 1, price: 199000 }],
      logistics_timeline: { syncStatus: 'MISSING', eventsCount: 0, events: [] },
    };
    h.win.__OMIHUB_LIVE_STATE__.orders.push(ttOrder);
    h.win.viewOrderDetail('261130TT99');
    mockCard.getAttribute = (k: string) => (k === 'data-order-sn' ? '261130TT99' : null);

    const ttCalls: any[] = [];
    let pollCalls = 0;
    h.win.apiRequest = async (method: string, url: string, opts?: any) => {
      ttCalls.push({ method, url, body: opts?.body });
      if (url === '/api/v1/channels/tiktok/bridge/commands') {
        return { ok: true, status: 201, json: { success: true, data: { command: { id: '1700_aa11bb22', status: 'QUEUED' } } } };
      }
      pollCalls++;
      return { ok: false, status: 507, json: { error: { message: 'D1 quota exceeded' } } };
    };
    h.win.setTimeout = ((fn: any) => {
      if (typeof fn === 'function') fn();
      return 0;
    }) as any;
    const ttBtn: any = {
      isConnected: true,
      disabled: false,
      innerHTML: '🔄 Cập nhật',
      getAttribute: (k: string) =>
        k === 'data-order-sn' ? '261130TT99' : k === 'data-shop-id' ? '7494533412491856679' : k === 'data-channel' ? 'tiktok' : null,
    };
    const ttAbortRes = await h.win.refreshOrderDetailTimeline(ttBtn);
    assert.equal(ttAbortRes.ok, false);
    assert.equal(pollCalls, 1, 'Must abort TikTok polling immediately on 507 without 26 retries');
    assert.deepEqual(Array.from(ttCalls[0].body.orderSns), ['261130TT99']);
  });

  it('TC-ORD-MOB-08: silentRefreshCurrentPeriod respects guards/cooldown/429 backoff and preserves active status tab', async () => {
    const h = createOrderMobileHarness({
      innerWidth: 390,
      orders: [
        { id: 'o1', order_sn: '261130A', channel: 'shopee', shop_id: 'sp_1', status: 'SHIPPED', warehouse_status: 'DA_XUAT_KHO', total_amount: 100000 },
      ],
    });
    h.doc.visibilityState = 'visible';
    h.doc.body.setAttribute('data-active-view', 'view-order-list');
    h.win.currentOrderMainStatus = 'dang-giao';

    let fetchCount = 0;
    let nextStatus = 200;
    h.win.apiRequest = async () => {
      fetchCount++;
      if (nextStatus === 429 || nextStatus === 507) {
        return { ok: false, status: nextStatus, json: {} };
      }
      return {
        ok: true,
        status: 200,
        json: {
          success: true,
          data: [
            { id: 'o1', order_sn: '261130A', channel: 'shopee', shop_id: 'sp_1', status: 'SHIPPED', warehouse_status: 'DA_XUAT_KHO', total_amount: 100000 },
            { id: 'o2', order_sn: '261130B', channel: 'shopee', shop_id: 'sp_1', status: 'SHIPPED', warehouse_status: 'DA_XUAT_KHO', total_amount: 200000 },
          ],
          meta: { pagination: { page: 1, limit: 200, hasNext: false, totalServer: 2 } },
        },
      };
    };

    // Skips when checkbox is checked
    h.tbodyRows.push({ __checked: true, getAttribute: () => '261130A' });
    const skippedCheck = await h.win.OmiHubOrderPeriodHistory.silentRefreshCurrentPeriod({ minIntervalMs: 0 });
    assert.equal(skippedCheck.ok, false);
    assert.equal(skippedCheck.skipped, 'INTERACTION_OPEN');
    h.tbodyRows.pop();

    // Skips when mobile Filter sheet (.shv-ord-sheet-backdrop.is-open) is open
    h.win.OmiHubOrdersMobile.openFilterSheet();
    const sheetEl = h.byIdMap.get('shv-ord-filter-sheet');
    if (sheetEl?.classList) sheetEl.classList.add('is-open');
    const skippedSheet = await h.win.OmiHubOrderPeriodHistory.silentRefreshCurrentPeriod({ minIntervalMs: 0 });
    assert.equal(skippedSheet.skipped, 'INTERACTION_OPEN');
    if (sheetEl?.classList) sheetEl.classList.remove('is-open');

    // Succeeds when eligible & preserves active tab 'dang-giao'
    const okRefresh = await h.win.OmiHubOrderPeriodHistory.silentRefreshCurrentPeriod({ minIntervalMs: 0 });
    assert.equal(okRefresh.ok, true);
    assert.equal(fetchCount, 1);
    assert.equal(h.win.currentOrderMainStatus, 'dang-giao', 'Silent refresh must NEVER reset user active tab');
    assert.ok(h.win.OmiHubOrderPeriodHistory.getLastSyncAt() > 0);

    // Cooldown skips immediate repeat
    const cooldownSkip = await h.win.OmiHubOrderPeriodHistory.silentRefreshCurrentPeriod({ minIntervalMs: 90000 });
    assert.equal(cooldownSkip.skipped, 'COOLDOWN');
    assert.equal(fetchCount, 1);

    // HTTP 507 triggers backoff
    nextStatus = 507;
    const quotaLimited = await h.win.OmiHubOrderPeriodHistory.silentRefreshCurrentPeriod({ minIntervalMs: 0 });
    assert.equal(quotaLimited.skipped, 'HTTP_507');
    nextStatus = 200;
    const backedOff = await h.win.OmiHubOrderPeriodHistory.silentRefreshCurrentPeriod({ minIntervalMs: 0 });
    assert.equal(backedOff.skipped, 'BACKOFF');
  });

  it('TC-ORD-MOB-09: quick channel chips render counts on Mobile & Desktop, switch from cho-lay-hang to all for TikTok, and trigger SYNC_ORDERS', async () => {
    const h = createOrderMobileHarness({
      innerWidth: 390,
      shops: [
        { shop_id: 'sp_1', channel: 'shopee', shop_name: 'Shopee 1' },
        { shop_id: '7494533412491856679', channel: 'tiktok', shop_name: 'Shop Huy Vân' },
        { shop_id: 'lzd_1', channel: 'lazada', shop_name: 'Lazada 1' },
      ],
      orders: [
        { id: 'o_sp', order_sn: '261130SP01', channel: 'shopee', shop_id: 'sp_1', status: 'READY_TO_SHIP', warehouse_status: 'CHO_XAC_NHAN', total_amount: 100000 },
        { id: 'o_tt', order_sn: '587438337783727715', channel: 'tiktok', shop_id: '7494533412491856679', status: 'SHIPPED', warehouse_status: 'DA_XUAT_KHO', total_amount: 99000 },
        { id: 'o_lz', order_sn: '531159400417600', channel: 'lazada', shop_id: 'lzd_1', status: 'READY_TO_SHIP', warehouse_status: 'CHO_DONG_GOI', total_amount: 180000 },
      ],
    });
    h.win.currentOrderMainStatus = 'cho-lay-hang';
    h.win.OmiHubOrdersMobile.sync();

    const mobChEl = h.byIdMap.get('shv-ord-mob-channel-pills');
    const deskChBar = h.byIdMap.get('shv-ord-desk-channel-bar');
    assert.ok(mobChEl && mobChEl.innerHTML.includes('TikTok') && mobChEl.innerHTML.includes('Shopee') && mobChEl.innerHTML.includes('Lazada'));
    assert.ok(deskChBar && deskChBar.innerHTML.includes('btn-sync-tiktok-orders-desk') && deskChBar.innerHTML.includes('TikTok'));

    const counts = h.win.OmiHubOrdersMobile.computeChannelCounts(h.win.__OMIHUB_LIVE_STATE__.orders);
    assert.deepEqual({ ...counts }, { all: 3, shopee: 1, tiktok: 1, lazada: 1 });

    // Select TikTok while active status tab was 'cho-lay-hang' (0 ready TikTok orders) -> must auto-switch to 'all'
    h.win.OmiHubOrdersMobile.selectChannel('tiktok');
    assert.equal(h.win.OmiHubOrderFulfillmentCore.getActiveAdvancedFilters().channel, 'tiktok');
    assert.equal(h.win.currentOrderMainStatus, 'all', 'Switching to TikTok with 0 cho-lay-hang orders must auto-switch main tab to all');
    const filtered = h.win.OmiHubOrdersMobile.getFilteredOrders();
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0].order_sn, '587438337783727715');

    // Sync TikTok orders dispatches POST SYNC_ORDERS -> polls to COMPLETED -> refreshes orders
    const toastEvents: Array<[string, any]> = [];
    h.win.showToast = (msg: string, dur?: any) => {
      toastEvents.push([msg, dur]);
    };
    const calls: any[] = [];
    h.win.setTimeout = ((fn: any) => {
      if (typeof fn === 'function') fn();
      return 0;
    }) as any;
    h.win.apiRequest = async (method: string, url: string, opts?: any) => {
      calls.push({ method, url, body: opts?.body });
      if (method === 'POST' && url === '/api/v1/channels/tiktok/bridge/commands') {
        return { ok: true, status: 201, json: { success: true, data: { command: { id: 'cmd_tt_sync_1', status: 'QUEUED' } } } };
      }
      if (method === 'GET' && url.includes('/commands/cmd_tt_sync_1')) {
        return {
          ok: true,
          status: 200,
          json: {
            success: true,
            data: { command: { id: 'cmd_tt_sync_1', status: 'COMPLETED', result: { syncedOrdersCount: 2, message: 'TikTok đơn hàng: 2 đơn đọc được' } } },
          },
        };
      }
      if (method === 'GET' && url === '/api/v1/orders') {
        return {
          ok: true,
          status: 200,
          json: {
            success: true,
            data: [
              { id: 'o_sp', order_sn: '261130SP01', channel: 'shopee', shop_id: 'sp_1', status: 'READY_TO_SHIP', total_amount: 100000 },
              { id: 'o_tt_new', order_sn: '587499999999999001', channel: 'tiktok', shop_id: '7494533412491856679', status: 'SHIPPED', total_amount: 145000 },
            ],
            meta: { pagination: { page: 1, limit: 200, hasNext: false, totalServer: 2 } },
          },
        };
      }
      return { ok: false, status: 404, json: {} };
    };

    const syncRes = await h.win.OmiHubOrdersMobile.syncTikTokOrders();
    assert.equal(syncRes.ok, true);
    assert.ok(calls.some((c) => c.method === 'POST' && c.url === '/api/v1/channels/tiktok/bridge/commands' && c.body?.type === 'SYNC_ORDERS'));
    assert.ok(calls.some((c) => c.method === 'GET' && c.url.includes('/commands/cmd_tt_sync_1')));
    assert.ok(calls.some((c) => c.method === 'GET' && c.url === '/api/v1/orders'));
    assert.ok(h.win.__OMIHUB_LIVE_STATE__.orders.some((o: any) => o.order_sn === '587499999999999001'));

    // (a) Concurrent IN_FLIGHT guard & button disabled/restored lifecycle
    const hConc = createOrderMobileHarness({
      innerWidth: 1366,
      shops: [{ shop_id: '7494533412491856679', channel: 'tiktok', shop_name: 'Shop Huy Vân' }],
      orders: [],
    });
    hConc.win.showToast = (msg: string, dur?: any) => { toastEvents.push([msg, dur]); };
    hConc.win.setTimeout = ((fn: any) => { if (typeof fn === 'function') fn(); return 0; }) as any;
    let releasePost: ((v: any) => void) | null = null;
    hConc.win.apiRequest = (method: string, url: string) => {
      if (method === 'POST' && url === '/api/v1/channels/tiktok/bridge/commands') {
        return new Promise((resolve) => { releasePost = resolve; });
      }
      if (method === 'GET' && url === '/api/v1/orders') {
        return Promise.resolve({ ok: true, status: 200, json: { success: true, data: [], meta: { pagination: { page: 1, limit: 200, hasNext: false, totalServer: 0 } } } });
      }
      return Promise.resolve({ ok: false, status: 404, json: {} });
    };
    const btnConc: any = { tagName: 'BUTTON', innerHTML: '🎵 Đồng bộ TikTok', disabled: false, isConnected: true };
    const pConc1 = hConc.win.OmiHubOrdersMobile.syncTikTokOrders(btnConc);
    assert.equal(btnConc.disabled, true);
    const rConc2 = await hConc.win.OmiHubOrdersMobile.syncTikTokOrders(btnConc);
    assert.equal(rConc2.ok, false);
    assert.equal(rConc2.error, 'IN_FLIGHT');
    assert.ok(releasePost, 'Expected POST /commands promise to be pending');
    (releasePost as any)({
      ok: true,
      status: 201,
      json: { success: true, data: { command: { id: 'cmd_conc', status: 'COMPLETED', result: { syncedOrdersCount: 0, message: 'OK' } } } },
    });
    const rConc1 = await pConc1;
    assert.equal(rConc1.ok, true);
    assert.equal(btnConc.disabled, false);

    // (b) POST /commands HTTP 500 failure restores button enabled cleanly
    const h500 = createOrderMobileHarness({
      innerWidth: 390,
      shops: [{ shop_id: '7494533412491856679', channel: 'tiktok', shop_name: 'Shop Huy Vân' }],
      orders: [],
    });
    h500.win.showToast = (msg: string, dur?: any) => { toastEvents.push([msg, dur]); };
    h500.win.apiRequest = async () => ({
      ok: false,
      status: 500,
      json: { success: false, error: { message: 'Bridge queue failed' } },
    });
    const btn500: any = { tagName: 'BUTTON', innerHTML: '🎵 Đồng bộ TikTok', disabled: false, isConnected: true };
    const res500 = await h500.win.OmiHubOrdersMobile.syncTikTokOrders(btn500);
    assert.equal(res500.ok, false);
    assert.equal(res500.error, 'Bridge queue failed');
    assert.equal(btn500.disabled, false);

    // (c) GET /commands/:id 401/403/404/429/507 aborts on poll #1 without retrying
    for (const code of [401, 403, 404, 429, 507]) {
      const hAbort = createOrderMobileHarness({
        innerWidth: 390,
        shops: [{ shop_id: '7494533412491856679', channel: 'tiktok', shop_name: 'Shop Huy Vân' }],
        orders: [],
      });
      hAbort.win.showToast = (msg: string, dur?: any) => { toastEvents.push([msg, dur]); };
      hAbort.win.setTimeout = ((fn: any) => { if (typeof fn === 'function') fn(); return 0; }) as any;
      let pollCalls = 0;
      hAbort.win.apiRequest = async (method: string, url: string) => {
        if (method === 'POST' && url === '/api/v1/channels/tiktok/bridge/commands') {
          return { ok: true, status: 201, json: { success: true, data: { command: { id: `cmd_${code}`, status: 'QUEUED' } } } };
        }
        if (method === 'GET' && url.includes(`/commands/cmd_${code}`)) {
          pollCalls++;
          return { ok: false, status: code, json: { error: { message: `HTTP_${code}` } } };
        }
        return { ok: false, status: 500, json: {} };
      };
      const resAbort = await hAbort.win.OmiHubOrdersMobile.syncTikTokOrders();
      assert.equal(resAbort.ok, false);
      assert.equal(resAbort.httpStatus, code);
      assert.equal(pollCalls, 1, `Expected HTTP ${code} to abort on poll #1 without retrying`);
    }

    // (c2) Null network poll response emits toast and aborts cleanly
    const hNetErr = createOrderMobileHarness({
      innerWidth: 390,
      shops: [{ shop_id: '7494533412491856679', channel: 'tiktok', shop_name: 'Shop Huy Vân' }],
      orders: [],
    });
    hNetErr.win.showToast = (msg: string, dur?: any) => { toastEvents.push([msg, dur]); };
    hNetErr.win.setTimeout = ((fn: any) => { if (typeof fn === 'function') fn(); return 0; }) as any;
    let netPollCalls = 0;
    hNetErr.win.apiRequest = async (method: string) => {
      if (method === 'POST') {
        return { ok: true, status: 201, json: { success: true, data: { command: { id: 'cmd_net', status: 'QUEUED' } } } };
      }
      netPollCalls++;
      return null;
    };
    const resNet = await hNetErr.win.OmiHubOrdersMobile.syncTikTokOrders();
    assert.equal(resNet.ok, false);
    assert.equal(resNet.error, 'NETWORK_ERROR');
    assert.equal(netPollCalls, 1);

    // (d) REAUTH_REQUIRED command result surfaces warning toast (duration 5500ms)
    const hReauth = createOrderMobileHarness({
      innerWidth: 390,
      shops: [{ shop_id: '7494533412491856679', channel: 'tiktok', shop_name: 'Shop Huy Vân' }],
      orders: [],
    });
    hReauth.win.showToast = (msg: string, dur?: any) => { toastEvents.push([msg, dur]); };
    hReauth.win.setTimeout = ((fn: any) => { if (typeof fn === 'function') fn(); return 0; }) as any;
    hReauth.win.apiRequest = async (method: string) => {
      if (method === 'POST') {
        return { ok: true, status: 201, json: { success: true, data: { command: { id: 'cmd_reauth', status: 'QUEUED' } } } };
      }
      return {
        ok: true,
        status: 200,
        json: { success: true, data: { command: { id: 'cmd_reauth', status: 'REAUTH_REQUIRED', errorMessage: 'Phiên TikTok hết hạn' } } },
      };
    };
    const resReauth = await hReauth.win.OmiHubOrdersMobile.syncTikTokOrders();
    assert.equal(resReauth.ok, false);
    assert.equal(resReauth.command?.status, 'REAUTH_REQUIRED');
    const lastToast = toastEvents[toastEvents.length - 1];
    assert.ok(lastToast && String(lastToast[0]).includes('Phiên TikTok hết hạn') && lastToast[1] === 5500);

    // (e) Multiple TikTok shops honor #filter-shop-select preferred shopId
    const hMultiShop = createOrderMobileHarness({
      innerWidth: 1366,
      shops: [
        { shop_id: 'tt_1', channel: 'tiktok', shop_name: 'TikTok Shop 1' },
        { shop_id: 'tt_2', channel: 'tiktok', shop_name: 'TikTok Shop 2' },
      ],
      orders: [],
    });
    hMultiShop.win.showToast = (msg: string, dur?: any) => { toastEvents.push([msg, dur]); };
    hMultiShop.byIdMap.set('filter-shop-select', { value: 'tt_2' });
    let dispatchedShopId = '';
    hMultiShop.win.apiRequest = async (method: string, url: string, opts?: any) => {
      if (method === 'POST' && url === '/api/v1/channels/tiktok/bridge/commands') {
        dispatchedShopId = String(opts?.body?.shopId || '');
        return { ok: true, status: 201, json: { success: true, data: { command: { id: 'cmd_tt2', status: 'COMPLETED', result: { message: 'OK' } } } } };
      }
      return { ok: true, status: 200, json: { success: true, data: [], meta: { pagination: { page: 1, limit: 200, hasNext: false, totalServer: 0 } } } };
    };
    const resMulti = await hMultiShop.win.OmiHubOrdersMobile.syncTikTokOrders();
    assert.equal(resMulti.ok, true);
    assert.equal(dispatchedShopId, 'tt_2');

    // Every showToast call must pass undefined or positive numeric ms duration (never a string)
    assert.ok(toastEvents.length >= 6);
    for (const [msg, dur] of toastEvents) {
      assert.ok(
        dur === undefined || (typeof dur === 'number' && Number.isFinite(dur) && dur > 0),
        `Invalid showToast duration (${typeof dur}: ${String(dur)}) for message: ${msg}`
      );
    }
  });

  it('TC-ORD-MOB-10: order detail modal renders effectiveCogs SKU badge without MISSING_COST_PROVENANCE, SKU components, configured ops, and 14-field estimatedDetails', async () => {
    const contentEl: any = { innerHTML: '', style: {} };
    const win: any = {
      __OMIHUB_LIVE_STATE__: { orders: [], shops: [] },
      showToast: () => {},
      omihubLiveApi: {
        async request(_m: string, reqPath: string) {
          if (reqPath.includes('orderSn=SP_EST_MODAL')) {
            return {
              ok: true,
              status: 200,
              json: {
                success: true,
                data: {
                  orderStatus: 'READY_TO_SHIP',
                  orderGmv: 180000,
                  buyerPaid: 165000,
                  actualIncome: null,
                  incomeProvenance: 'MISSING_SOURCE',
                  estimatedIncome: 145000,
                  details: {},
                  estimatedDetails: {
                    fixedFee: -8000,
                    serviceFee: -7000,
                    totalFees: -26000,
                    platformVoucher: 10000,
                  },
                  cogsSnapshot: null,
                  catalogCogs: {
                    amountVnd: 80000,
                    source: 'CATALOG',
                    components: [{ sku: 'SKU_S2_A', masterSku: 'SKU_S2_A', quantity: 2, unitCostVnd: 40000, lineCostVnd: 80000 }],
                  },
                  configuredOperatingCost: { packagingPerOrderVnd: 3000, handlingPerOrderVnd: 2000, totalPerOrderVnd: 5000 },
                  effectiveCogs: 80000,
                  effectiveOperatingCost: 5000,
                  effectiveEstimatedProfit: 60000,
                  costProvenance: 'MISSING_COST_PROVENANCE',
                  events: [],
                },
              },
            };
          }
          return {
            ok: true,
            status: 200,
            json: {
              success: true,
              data: {
                orderStatus: 'COMPLETED',
                orderGmv: 200000,
                buyerPaid: 190000,
                actualIncome: 175000,
                incomeProvenance: 'SOURCE_EVENT',
                details: { fixedFee: -12000, totalFees: -12000 },
                estimatedDetails: null,
                cogsSnapshot: 70000,
                costProvenance: 'FULFILLMENT_COST_EVIDENCE',
                fulfillmentCostSnapshot: { components: [{ masterSku: 'SKU_REAL', quantity: 1, unitCostVnd: 70000 }] },
                operatingCosts: 5000,
                netProfit: 100000,
                estimatedProfit: 100000,
                events: [{ revision: 1, sourceEventId: 'ev1', eventKind: 'INITIAL_SETTLEMENT', amountVnd: 175000, occurredAt: 1796000000000 }],
              },
            },
          };
        },
      },
    };
    const { doc } = createOrderDomMock();
    doc.getElementById = (id: string) => (id === 'finance-panel-content-SP_EST_MODAL' || id === 'finance-panel-content-SP_SET_MODAL' ? contentEl : null);
    new Function('window', 'document', `${financeJs}\n${fulfillmentJs}`)(win, doc);

    await win.loadOrderFinanceDetail('SP_EST_MODAL', 'shop_1', 'shopee');
    assert.equal(contentEl.innerHTML.includes('MISSING_COST_PROVENANCE'), false, 'Must NEVER display raw MISSING_COST_PROVENANCE code');
    assert.equal(contentEl.innerHTML.includes('Khách thanh toán (Observation)'), false, 'Tab 1 must use clean Vietnamese label');
    assert.ok(contentEl.innerHTML.includes('Theo giá vốn SKU'), 'Unsettled order with catalog COGS must display Vietnamese SKU badge');
    assert.ok(contentEl.innerHTML.includes('80.000'));
    assert.ok(contentEl.innerHTML.includes('SKU_S2_A'));
    assert.ok(contentEl.innerHTML.includes('60.000'));
    assert.ok(contentEl.innerHTML.includes('Chi tiết phí &amp; trợ giá ước tính') || contentEl.innerHTML.includes('Chi tiết phí & trợ giá ước tính'));
    assert.ok(contentEl.innerHTML.includes('-26.000'));

    await win.loadOrderFinanceDetail('SP_SET_MODAL', 'shop_1', 'shopee');
    assert.ok(contentEl.innerHTML.includes('✓ Xuất kho thực tế'));
    assert.ok(contentEl.innerHTML.includes('-12.000'));
    assert.ok(contentEl.innerHTML.includes('Các khoản khấu trừ sàn (14 chỉ số nguồn)'));
  });
});

describe('Slice 2 — OmiHub Core Native Order & Status Notification Feed', () => {
  function setupNotificationSqlite() {
    const sqlite = new DatabaseSync(':memory:');
    const migrationsDir = path.resolve(process.cwd(), 'services/app/migrations');
    for (const file of ['0001_initial_schema.sql', '0008_order_event_sequencing.sql']) {
      sqlite.exec(fs.readFileSync(path.join(migrationsDir, file), 'utf8'));
    }
    const db = createD1(sqlite);
    const now = 1796100000000;
    sqlite.exec(`
      INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, created_at, updated_at)
      VALUES
        ('s_a', 'shopee', 'shop_a', 'Shop A Official', 'ACTIVE', ${now - 50000}, ${now}),
        ('s_b', 'tiktok', 'shop_b', 'Shop B TikTok', 'ACTIVE', ${now - 50000}, ${now});

      INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, tracking_number, shipping_carrier, created_at, updated_at)
      VALUES
        ('o_1', 'shop_a', 'ORD_NEW_1', 'shopee', 'READY_TO_SHIP', 'CHO_XAC_NHAN', 195000, 'VND', 'SPX001', 'SPX Express', ${now - 3000}, ${now - 3000}),
        ('o_2', 'shop_a', 'ORD_SHIP_2', 'shopee', 'SHIPPED', 'CHO_GIAO_HANG', 320000, 'VND', 'SPX002', 'SPX Express', ${now - 2000}, ${now - 2000}),
        ('o_3', 'shop_b', 'ORD_CANCEL_3', 'tiktok', 'CANCELLED', 'DA_GIAO_HANG', 150000, 'VND', NULL, 'J&T Express', ${now - 1000}, ${now - 1000});

      INSERT INTO order_event_ledger (event_id, channel, shop_id, order_sn, event_ts, status, outcome, payload_hash, created_at)
      VALUES
        ('ev_1', 'shopee', 'shop_a', 'ORD_NEW_1', ${now - 3000}, 'READY_TO_SHIP', 'APPLY_NEW', 'h1', ${now - 3000}),
        ('ev_dup', 'shopee', 'shop_a', 'ORD_NEW_1', ${now - 2500}, 'READY_TO_SHIP', 'ACK_DUPLICATE', 'h1b', ${now - 2500}),
        ('ev_2', 'shopee', 'shop_a', 'ORD_SHIP_2', ${now - 2000}, 'SHIPPED', 'APPLY_UPDATE', 'h2', ${now - 2000}),
        ('ev_3', 'tiktok', 'shop_b', 'ORD_CANCEL_3', ${now - 1000}, 'CANCELLED', 'APPLY_UPDATE', 'h3', ${now - 1000});
    `);
    return { sqlite, db, now };
  }

  it('TC-NOTIF-BE-01: OrderService.listOrderNotifications excludes skipped/duplicate events, classifies statuses, and enforces since/allowedShopIds', async () => {
    const { sqlite, db, now } = setupNotificationSqlite();
    try {
      const svc = new OrderService();
      const all = await svc.listOrderNotifications(db);
      assert.equal(all.count, 3, 'ACK_DUPLICATE must be excluded');
      assert.deepEqual(
        all.items.map((x) => [x.eventId, x.kind, x.shopName]),
        [
          ['ev_3', 'CANCELLED', 'Shop B TikTok'],
          ['ev_2', 'SHIPPED', 'Shop A Official'],
          ['ev_1', 'NEW_ORDER', 'Shop A Official'],
        ]
      );
      assert.equal(all.latestCursorMs, now - 1000);
      assert.ok(all.items[2].title.includes('Đơn hàng mới #ORD_NEW_1'));
      assert.ok(all.items[1].message.includes('SPX Express SPX002'));

      const incremental = await svc.listOrderNotifications(db, { sinceMs: now - 2000 });
      assert.equal(incremental.count, 1);
      assert.equal(incremental.items[0].eventId, 'ev_3');

      // Tie-timestamp + burst catchup regression (P1 #2)
      sqlite.exec(`
        INSERT INTO order_event_ledger (event_id, channel, shop_id, order_sn, event_ts, status, outcome, payload_hash, created_at)
        VALUES
          ('ev_tie_4a', 'shopee', 'shop_a', 'ORD_NEW_1', ${now}, 'READY_TO_SHIP', 'APPLY_UPDATE', 'h4a', ${now}),
          ('ev_tie_4b', 'shopee', 'shop_a', 'ORD_SHIP_2', ${now}, 'DELIVERED', 'APPLY_UPDATE', 'h4b', ${now});
      `);
      const burstPage1 = await svc.listOrderNotifications(db, { sinceMs: now - 2000, sinceEventId: 'ev_2', limit: 2 });
      assert.equal(burstPage1.hasMore, true, 'Burst > limit must signal hasMore');
      assert.deepEqual(burstPage1.items.map((x) => x.eventId), ['ev_tie_4a', 'ev_3']);
      assert.equal(burstPage1.latestCursorMs, now);
      assert.equal(burstPage1.latestCursorEventId, 'ev_tie_4a');

      const burstPage2 = await svc.listOrderNotifications(db, {
        sinceMs: burstPage1.latestCursorMs,
        sinceEventId: burstPage1.latestCursorEventId || undefined,
        limit: 2,
      });
      assert.equal(burstPage2.hasMore, false);
      assert.deepEqual(burstPage2.items.map((x) => x.eventId), ['ev_tie_4b'], 'Same-millisecond tie must NOT be dropped');

      const scopedA = await svc.listOrderNotifications(db, { allowedShopIds: ['shop_a'] });
      assert.equal(scopedA.count, 4);
      assert.ok(scopedA.items.every((x) => x.shopId === 'shop_a'));

      const blockedEmpty = await svc.listOrderNotifications(db, { allowedShopIds: [] });
      assert.equal(blockedEmpty.count, 0);
    } finally {
      sqlite.close();
    }
  });

  it('TC-NOTIF-HTTP-02: GET /api/v1/notifications/orders enforces JWT auth, shop RBAC, cursor validation, and shell RBAC gating', async () => {
    const sqlite = new DatabaseSync(':memory:');
    const migrationsDir = path.resolve(process.cwd(), 'services/app/migrations');
    for (const file of fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort()) {
      sqlite.exec(fs.readFileSync(path.join(migrationsDir, file), 'utf8'));
    }
    const db = createD1(sqlite);
    const { bucket } = createR2();
    const jwtSecret = 'r39-slice-2-notif-jwt-secret-min-32c!';
    const masterKey = 'r39-slice-2-notif-master-min-32chars!';
    const env: any = {
      DB: db,
      BUCKET: bucket,
      REPORTS_BUCKET: bucket,
      OMIHUB_JWT_SECRET: jwtSecret,
      OMIHUB_MASTER_ENCRYPTION_KEY: masterKey,
    };
    const now = 1796100000000;
    sqlite.exec(`
      INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, created_at, updated_at)
      VALUES
        ('s_a', 'shopee', 'shop_a', 'Shop A Official', 'ACTIVE', ${now - 50000}, ${now}),
        ('s_b', 'tiktok', 'shop_b', 'Shop B TikTok', 'ACTIVE', ${now - 50000}, ${now});
      INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at)
      VALUES
        ('o_1', 'shop_a', 'ORD_A1', 'shopee', 'READY_TO_SHIP', 'CHO_XAC_NHAN', 120000, 'VND', ${now - 2000}, ${now - 2000}),
        ('o_2', 'shop_b', 'ORD_B1', 'tiktok', 'SHIPPED', 'CHO_GIAO_HANG', 240000, 'VND', ${now - 1000}, ${now - 1000});
      INSERT INTO order_event_ledger (event_id, channel, shop_id, order_sn, event_ts, status, outcome, payload_hash, created_at)
      VALUES
        ('ev_a1', 'shopee', 'shop_a', 'ORD_A1', ${now - 2000}, 'READY_TO_SHIP', 'APPLY_NEW', 'ha1', ${now - 2000}),
        ('ev_b1', 'tiktok', 'shop_b', 'ORD_B1', ${now - 1000}, 'SHIPPED', 'APPLY_UPDATE', 'hb1', ${now - 1000});
    `);

    try {
      const auth = new StaffAuthService(jwtSecret);
      await db
        .prepare(
          `INSERT OR IGNORE INTO tenants (id, name, created_at)
           VALUES ('inhouse_default', 'Shop Huy Van', ${now});`
        )
        .run();
      await db
        .prepare(
          `INSERT INTO users (id, tenant_id, email, password_hash, full_name, role, allowed_shop_ids_json, status, created_at, updated_at)
           VALUES
             ('u_admin', 'inhouse_default', 'admin@shophuyvan.vn', 'hash', 'Admin', 'ADMIN', '["*"]', 'ACTIVE', ${now}, ${now}),
             ('u_pack', 'inhouse_default', 'pack@shophuyvan.vn', 'hash', 'Packer A', 'PACKER', '["shop_a"]', 'ACTIVE', ${now}, ${now});`
        )
        .run();

      const adminToken = await auth.issueJwt(
        {
          id: 'u_admin',
          tenantId: 'inhouse_default',
          email: 'admin@shophuyvan.vn',
          fullName: 'Admin',
          role: 'ADMIN',
          allowedShopIds: ['*'],
          status: 'ACTIVE',
          createdAt: now,
        },
        { tv: 1, sv: 1 }
      );
      const packerToken = await auth.issueJwt(
        {
          id: 'u_pack',
          tenantId: 'inhouse_default',
          email: 'pack@shophuyvan.vn',
          fullName: 'Packer A',
          role: 'PACKER',
          allowedShopIds: ['shop_a'],
          status: 'ACTIVE',
          createdAt: now,
        },
        { tv: 1, sv: 1 }
      );

      const unauth = await canonicalWorkerApp.fetch(new Request('https://omihub.api/api/v1/notifications/orders'), env);
      assert.equal(unauth.status, 401);

      const badSince = await canonicalWorkerApp.fetch(
        new Request('https://omihub.api/api/v1/notifications/orders?since=-10', {
          headers: { Authorization: `Bearer ${adminToken}` },
        }),
        env
      );
      assert.equal(badSince.status, 400);

      const forbiddenCrossShop = await canonicalWorkerApp.fetch(
        new Request('https://omihub.api/api/v1/notifications/orders?shop_id=shop_b', {
          headers: { Authorization: `Bearer ${packerToken}` },
        }),
        env
      );
      assert.equal(forbiddenCrossShop.status, 403);

      const packerRes = await canonicalWorkerApp.fetch(
        new Request('https://omihub.api/api/v1/notifications/orders', {
          headers: { Authorization: `Bearer ${packerToken}` },
        }),
        env
      );
      assert.equal(packerRes.status, 200);
      assert.equal(packerRes.headers.get('cache-control'), 'no-store, private');
      const packerBody: any = await packerRes.json();
      assert.equal(packerBody.data.count, 1);
      assert.equal(packerBody.data.items[0].shopId, 'shop_a');

      const adminRes = await canonicalWorkerApp.fetch(
        new Request('https://omihub.api/api/v1/notifications/orders', {
          headers: { Authorization: `Bearer ${adminToken}` },
        }),
        env
      );
      assert.equal(adminRes.status, 200);
      const adminBody: any = await adminRes.json();
      assert.equal(adminBody.data.count, 2);

      const adminShell = buildAuthenticatedAppShell({
        sub: 'u_admin',
        email: 'admin@shophuyvan.vn',
        fullName: 'Admin',
        role: 'ADMIN',
        allowedShopIds: ['*'],
        iat: 1,
        exp: 9999999999,
        tv: 1,
        sv: 1,
      });
      assert.ok(adminShell.shellHtml.includes('id="btn-order-notif-desktop"'));

      const cskhShell = buildAuthenticatedAppShell({
        sub: 'u_chat',
        email: 'chat@shophuyvan.vn',
        fullName: 'Chat Staff',
        role: 'CSKH',
        allowedShopIds: ['shop_a'],
        iat: 1,
        exp: 9999999999,
        tv: 1,
        sv: 1,
      });
      assert.ok(cskhShell.shellHtml.includes('id="btn-order-notif-desktop"'));
      assert.equal(cskhShell.shellHtml.includes('id="view-shop-list"'), false);
    } finally {
      sqlite.close();
    }
  });

  it('TC-NOTIF-FE-03: OmiHubOrderNotifications loads feed, renders badges/mobile bell/panel, handles incremental toasts, and navigates to order', async () => {
    const bootSrc = fs.readFileSync(path.resolve(process.cwd(), 'apps/fe/js/dashboard/omihub-live-bootstrap.js'), 'utf8');
    const cssSrc = fs.readFileSync(path.resolve(process.cwd(), 'apps/fe/css/omihub-dashboard-shell.css'), 'utf8');
    assert.ok(cssSrc.includes('.shv-notif-panel'));
    assert.ok(cssSrc.includes('@media (max-width: 1024px)'));

    function makeEl(id: string) {
      const classes = new Set<string>();
      const attrs: Record<string, string> = {};
      return {
        id,
        children: [] as any[],
        innerHTML: '',
        textContent: '',
        value: '',
        style: {} as Record<string, string>,
        parentNode: null as any,
        classList: {
          add: (...c: string[]) => c.forEach((x) => classes.add(x)),
          remove: (...c: string[]) => c.forEach((x) => classes.delete(x)),
          contains: (c: string) => classes.has(c),
        },
        setAttribute: (k: string, v: string) => { attrs[k] = v; },
        getAttribute: (k: string) => attrs[k] ?? null,
        addEventListener: () => {},
        contains: () => false,
        insertBefore(node: any, ref: any) {
          node.parentNode = this;
          const idx = ref ? this.children.indexOf(ref) : -1;
          if (idx >= 0) this.children.splice(idx, 0, node);
          else this.children.push(node);
          if (node.id) reg.set(node.id, node);
        },
        appendChild(node: any) {
          node.parentNode = this;
          this.children.push(node);
          if (node.id) reg.set(node.id, node);
        },
      };
    }

    const reg = new Map<string, any>();
    const desktopBadge = makeEl('notif-unread-badge-desktop');
    const desktopBtn = makeEl('btn-order-notif-desktop');
    const mobShopBtn = makeEl('btn-mobile-shop-selector');
    const mobActions = makeEl('mobile-header-actions');
    mobActions.appendChild(mobShopBtn);
    const viewOrderPanel = makeEl('view-order-list');
    const orderSearchInput = makeEl('order-search-input');
    const bodyEl = makeEl('body');
    for (const el of [desktopBadge, desktopBtn, mobShopBtn, mobActions, viewOrderPanel, orderSearchInput]) {
      reg.set(el.id, el);
    }

    const docListeners: Record<string, Array<(ev: any) => void>> = {};
    const doc: any = {
      visibilityState: 'visible',
      body: bodyEl,
      createElement: (tag: string) => makeEl(tag + '-' + Math.random().toString(36).slice(2, 6)),
      getElementById: (id: string) => reg.get(id) || null,
      querySelector: (sel: string) => {
        if (sel === '.mobile-header-actions') return mobActions;
        return null;
      },
      querySelectorAll: () => [],
      addEventListener: (evName: string, fn: (ev: any) => void) => {
        docListeners[evName] = docListeners[evName] || [];
        docListeners[evName].push(fn);
      },
    };

    const lsStore = new Map<string, string>();
    const toasts: any[] = [];
    const openedDetails: string[] = [];
    let pollStep = 0;

    let silentRefreshCalls = 0;
    const win: any = {
      innerWidth: 390,
      location: { hash: '#products', search: '' },
      __OMIHUB_AUTH_SHELL__: {
        navigation: { allowedViews: ['view-sales-statistics', 'view-order-list', 'view-product-list'], defaultView: 'view-sales-statistics' },
      },
      localStorage: {
        getItem: (k: string) => lsStore.get(k) ?? null,
        setItem: (k: string, v: string) => { lsStore.set(k, String(v)); },
      },
      showToast: (msg: string, ms: number) => toasts.push({ msg, ms }),
      viewOrderDetail: (sn: string) => openedDetails.push(sn),
      OmiHubOrderPeriodHistory: {
        ensureLoaded: async () => {},
        silentRefreshCurrentPeriod: () => { silentRefreshCalls++; },
      },
      OmiHubAdminGate: {
        resolveApiBaseUrl: () => 'https://api.test',
        apiFetch: async (_base: string, _method: string, pathname: string, opts: any) => {
          if (pathname === '/api/v1/notifications/orders') {
            if (pollStep === 0) {
              pollStep = 1;
              return {
                ok: true,
                status: 200,
                json: {
                  data: {
                    latestCursorMs: Date.now() - 1000,
                    latestCursorEventId: 'e1',
                    items: [
                      { eventId: 'e1', orderSn: 'ORD_100', kind: 'NEW_ORDER', badge: 'Đơn mới', title: 'Đơn hàng mới #ORD_100', message: 'Shopee (Shop A) • 250.000 ₫', createdAt: Date.now() - 1000 },
                    ],
                  },
                },
              };
            }
            assert.ok(opts?.query?.since > 0, 'Incremental refresh must send cursor');
            assert.equal(opts?.query?.since_event_id, 'e1', 'Incremental refresh must send cursor eventId tie-breaker');
            return {
              ok: true,
              status: 200,
              json: {
                data: {
                  latestCursorMs: Date.now(),
                  latestCursorEventId: 'e2',
                  items: [
                    { eventId: 'e2', orderSn: 'ORD_101', kind: 'SHIPPED', badge: 'Đang giao', title: 'Đang vận chuyển #ORD_101<img src=x onerror=alert(1)>', message: 'TikTok (<script>bad</script>)', createdAt: Date.now() },
                  ],
                },
              },
            };
          }
          return { ok: true, status: 200, json: { data: [] } };
        },
      },
      setInterval: () => 42,
      clearInterval: () => {},
    };

    new Function('window', 'document', bootSrc)(win, doc);
    try {
      win.OmiHubOrderNotifications.init();
      await new Promise((r) => setTimeout(r, 20));
      const mobBell = reg.get('btn-order-notif-mobile');
      assert.ok(mobBell, 'Mobile notification bell must be injected into .mobile-header-actions');
      assert.equal(mobActions.children[0].id, 'btn-order-notif-mobile');
      assert.equal(desktopBadge.textContent, '1');
      assert.equal(desktopBadge.classList.contains('hidden'), false);

      win.OmiHubOrderNotifications.togglePanel();
      const panel = reg.get('shv-order-notif-panel');
      assert.ok(panel);
      assert.equal(panel.classList.contains('hidden'), false);
      assert.ok(panel.innerHTML.includes('ORD_100'));

      // Re-render click (detached target isConnected: false) must keep panel open
      for (const fn of docListeners.click || []) fn({ target: { isConnected: false } });
      assert.equal(panel.classList.contains('hidden'), false, 'Detached target after innerHTML re-render must not close panel');

      // Switch to view-order-list then trigger incremental poll -> verifies XSS escaping & silentRefreshCurrentPeriod (P1 #1, P2 #3)
      win.switchMainView('view-order-list', 'Orders');
      await win.OmiHubOrderNotifications.refresh(false);
      assert.equal(toasts.length, 1, 'Incremental arrival must raise foreground toast');
      assert.ok(toasts[0].msg.includes('ORD_101'));
      assert.equal(toasts[0].msg.includes('<img'), false, 'Toast HTML payload must be escaped via escapeHtml');
      assert.equal(toasts[0].msg.includes('<script>'), false, 'Toast script tag must be escaped via escapeHtml');
      assert.ok(toasts[0].msg.includes('&lt;img src=x onerror=alert(1)&gt;'));
      assert.equal(silentRefreshCalls, 1, 'view-order-list active view must invoke silentRefreshCurrentPeriod');
      assert.equal(win.OmiHubOrderNotifications.getState().unreadCount, 2);

      // Click item -> navigate & open detail
      await win.OmiHubOrderNotifications.openOrder('ORD_101', Date.now() + 5000);
      assert.deepEqual(openedDetails, ['ORD_101']);
      assert.equal(orderSearchInput.value, 'ORD_101');
      assert.equal(win.OmiHubOrderNotifications.getState().unreadCount, 0);
      assert.equal(panel.classList.contains('hidden'), true);
    } finally {
      win.OmiHubOrderNotifications.stop();
    }
  });
});

// --- R39 Orders UX, D1 Quota Guard & Packer Scannability (appended in owned test suite) ---
function createInteractiveOrdersDomHarness() {
  const elements = new Map<string, any>();

  const makeEl = (tag: string, id = '') => {
    const classes = new Set<string>();
    const attrs: Record<string, string> = {};
    const listeners = new Map<string, Function[]>();
    const children: any[] = [];
    let html = '';

    const el: any = {
      tagName: tag.toUpperCase(),
      id,
      style: {} as Record<string, string>,
      value: '',
      checked: false,
      disabled: false,
      parentNode: null as any,
      parentElement: null as any,
      children,
      firstChild: null as any,
      nextSibling: null as any,
      get innerHTML() {
        return html;
      },
      set innerHTML(val: string) {
        html = String(val || '');
      },
      get innerText() {
        return html;
      },
      set innerText(val: string) {
        html = String(val || '');
      },
      get textContent() {
        return html;
      },
      set textContent(val: string) {
        html = String(val || '');
      },
      get className() {
        return Array.from(classes).join(' ');
      },
      set className(val: string) {
        classes.clear();
        String(val || '').split(/\s+/).filter(Boolean).forEach((c) => classes.add(c));
      },
      classList: {
        add: (...c: string[]) => c.forEach((k) => classes.add(k)),
        remove: (...c: string[]) => c.forEach((k) => classes.delete(k)),
        toggle: (c: string, force?: boolean) => {
          if (force === true) classes.add(c);
          else if (force === false) classes.delete(c);
          else if (classes.has(c)) classes.delete(c);
          else classes.add(c);
        },
        contains: (c: string) => classes.has(c),
      },
      setAttribute: (k: string, v: string) => {
        attrs[k] = String(v);
        if (k === 'id') {
          el.id = String(v);
          elements.set(el.id, el);
        }
      },
      getAttribute: (k: string) => (attrs[k] !== undefined ? attrs[k] : null),
      addEventListener: (ev: string, fn: Function) => {
        const list = listeners.get(ev) || [];
        list.push(fn);
        listeners.set(ev, list);
      },
      dispatchEvent: (evObj: any) => {
        const list = listeners.get(evObj?.type) || [];
        for (const fn of list) fn(evObj);
      },
      appendChild: (child: any) => {
        child.parentNode = el;
        child.parentElement = el;
        children.push(child);
        el.firstChild = children[0] || null;
        if (child.id) elements.set(child.id, child);
        return child;
      },
      insertBefore: (newNode: any, refNode: any) => {
        newNode.parentNode = el;
        newNode.parentElement = el;
        const idx = refNode ? children.indexOf(refNode) : -1;
        if (idx >= 0) children.splice(idx, 0, newNode);
        else children.push(newNode);
        el.firstChild = children[0] || null;
        if (newNode.id) elements.set(newNode.id, newNode);
        return newNode;
      },
      remove: () => {
        if (el.id && elements.get(el.id) === el) elements.delete(el.id);
        if (el.parentNode && Array.isArray(el.parentNode.children)) {
          const i = el.parentNode.children.indexOf(el);
          if (i >= 0) el.parentNode.children.splice(i, 1);
          el.parentNode.firstChild = el.parentNode.children[0] || null;
        }
      },
      querySelectorAll: (sel: string) => {
        if (sel === '#orders-table-tbody tr') {
          return tbody.children.slice();
        }
        return children.filter((c) => {
          if (sel === 'tr') return c.tagName === 'TR';
          return false;
        });
      },
      querySelector: (sel: string) => {
        if (sel === '.data-card') return dataCard;
        if (sel === '.feature-tabs-bar') return featureTabsBar;
        if (sel === 'thead tr') return theadRow;
        return null;
      },
      closest: () => null,
    };
    if (id) elements.set(id, el);
    return el;
  };

  const viewOrderList = makeEl('div', 'view-order-list');
  const featureTabsBar = makeEl('div');
  featureTabsBar.className = 'feature-tabs-bar';
  const dataCard = makeEl('div');
  dataCard.className = 'data-card';
  const theadRow = makeEl('tr');
  theadRow.appendChild(makeEl('th'));
  const tbody = makeEl('tbody', 'orders-table-tbody');
  const emptyRow = makeEl('tr', 'empty-orders-row');
  emptyRow.style.display = 'table-row';
  const filterEmptyRow = makeEl('tr', 'filter-empty-orders-row');
  filterEmptyRow.style.display = 'none';
  tbody.appendChild(emptyRow);
  tbody.appendChild(filterEmptyRow);

  viewOrderList.appendChild(featureTabsBar);
  viewOrderList.appendChild(dataCard);

  [
    'order-tab-cnt-all',
    'order-tab-cnt-ready',
    'order-tab-cnt-shipping',
    'order-tab-cnt-delivered',
    'order-tab-cnt-completed',
    'order-tab-cnt-cancelled',
    'order-tab-cnt-return',
    'sub-cnt-unpaid',
    'sub-cnt-pending',
    'sub-cnt-processed',
    'sub-cnt-packed',
    'btn-sub-unpaid',
    'order-search-input',
    'shv-orders-mobile-root',
    'shv-ord-mob-top',
    'shv-ord-mob-period-btn',
    'shv-ord-mob-filter-btn',
    'shv-ord-mob-instant-btn',
    'shv-ord-mob-actions-btn',
    'shv-ord-mob-search-input',
    'shv-ord-mob-search-clear',
    'shv-ord-mob-channel-pills',
    'shv-ord-mob-main-tabs',
    'shv-ord-mob-sub-tabs',
    'shv-ord-mob-selection-bar',
    'shv-ord-mob-kpi-bar',
    'shv-ord-mob-list',
    'shv-ord-mob-load-more',
    'shv-ord-mob-sheets',
  ].forEach((id) => makeEl('div', id));

  const selCount = makeEl('strong', 'selected-orders-count');
  selCount.parentElement = makeEl('span');

  const docObj: any = {
    readyState: 'complete',
    visibilityState: 'visible',
    activeElement: null,
    body: {
      getAttribute: () => 'view-order-list',
      appendChild: () => {},
    },
    head: { appendChild: () => {} },
    addEventListener: () => {},
    getElementById: (id: string) => elements.get(id) || null,
    querySelector: (sel: string) => {
      if (sel === '#orders-table-tbody tr') return tbody.children[0] || null;
      if (sel === '#orders-table-tbody thead tr') return theadRow;
      return null;
    },
    querySelectorAll: (sel: string) => {
      if (sel === '#orders-table-tbody tr') return tbody.children.slice();
      return [];
    },
    createElement: (tag: string) => makeEl(tag),
  };

  return { docObj, elements, viewOrderList, tbody, emptyRow, filterEmptyRow };
}

describe('R39 Orders UX, D1 Quota Guard & Packer Scannability', () => {
  const fulfillmentJs = fs.readFileSync(
    path.resolve(process.cwd(), 'apps/fe/js/orders/order-fulfillment.js'),
    'utf8'
  );
  const periodJs = fs.readFileSync(
    path.resolve(process.cwd(), 'apps/fe/js/orders/order-period-history.js'),
    'utf8'
  );
  const mobileOrdersJs = fs.readFileSync(
    path.resolve(process.cwd(), 'apps/fe/js/orders/order-fulfillment-mobile.js'),
    'utf8'
  );
  const bootstrapJs = fs.readFileSync(
    path.resolve(process.cwd(), 'apps/fe/js/dashboard/omihub-live-bootstrap.js'),
    'utf8'
  );
  const desktopCss = fs.readFileSync(
    path.resolve(process.cwd(), 'apps/fe/css/orders/order-fulfillment.css'),
    'utf8'
  );
  const mobileCss = fs.readFileSync(
    path.resolve(process.cwd(), 'apps/fe/css/r35-erp-mobile.css'),
    'utf8'
  );

  it('TC-ORD-UX-01: 429 D1_QUOTA_SHED sets explicit error state on Desktop & Mobile instead of fake empty state, and clears cleanly on retry success', async () => {
    const dom = createInteractiveOrdersDomHarness();
    const toasts: string[] = [];
    let attempt = 0;

    const win: any = {
      innerWidth: 390,
      __OMIHUB_LIVE_STATE__: { orders: [], shops: [{ shop_id: 'sp_1', shop_name: 'Shop Huy Vân', channel: 'shopee' }] },
      localStorage: { getItem: () => 'staff-token' },
      showToast: (msg: string) => toasts.push(String(msg)),
      apiRequest: async (_method: string, url: string) => {
        if (url === '/api/v1/orders') {
          attempt += 1;
          if (attempt === 1) {
            return {
              ok: false,
              status: 429,
              headers: { get: (k: string) => (k === 'Retry-After' ? '120' : null) },
              json: {
                success: false,
                error: { code: 'D1_QUOTA_SHED', message: 'D1 read quota at 97.33%', retryAfterSeconds: 120 },
              },
            };
          }
          return {
            ok: true,
            status: 200,
            json: {
              success: true,
              data: [
                {
                  id: 'ord_retry_1',
                  order_sn: '261202RETRY01',
                  channel: 'shopee',
                  shop_id: 'sp_1',
                  status: 'READY_TO_SHIP',
                  warehouse_status: 'CHO_IN_DON',
                  total_amount: 145000,
                  payment_method: 'COD',
                  tracking_number: 'SPXVN888999',
                  shipping_carrier: 'SPX Express',
                  label_r2_key: 'labels/sp_1/261202RETRY01.pdf',
                  created_at: Date.now() - 15 * 60 * 1000,
                  items: [{ item_name: 'Bộ 4 bánh xe dán', variant_name: 'Loại dày 4 cái - Trắng', sku: 'BX-4C-T', quantity: 2, price: 72500 }],
                },
              ],
              meta: { pagination: { page: 1, limit: 200, total: 1, hasNext: false }, period: { scope: 'current_month', month: '2026-12', currentMonth: '2026-12', timezone: 'Asia/Ho_Chi_Minh' } },
            },
          };
        }
        return { ok: true, status: 200, json: { success: true, data: { currentMonth: '2026-12', currentMonthOrders: 1 } } };
      },
    };
    win.window = win;

    vm.runInNewContext(fulfillmentJs, {
      window: win,
      document: dom.docObj,
      setTimeout,
      clearTimeout,
      Set,
      Map,
      Array,
      Promise,
      Number,
      String,
      Boolean,
      Object,
      Date,
      Error,
      encodeURIComponent,
    });
    vm.runInNewContext(periodJs, {
      window: win,
      document: dom.docObj,
      setTimeout,
      clearTimeout,
      Set,
      Map,
      Array,
      Promise,
      Number,
      String,
      Boolean,
      Object,
      Date,
      Error,
      encodeURIComponent,
    });
    vm.runInNewContext(mobileOrdersJs, {
      window: win,
      document: dom.docObj,
      setTimeout,
      clearTimeout,
      Set,
      Map,
      Array,
      Promise,
      Number,
      String,
      Boolean,
      Object,
      Date,
      Error,
      encodeURIComponent,
    });

    await win.OmiHubOrderPeriodHistory.selectPeriod('current_month', '');

    assert.equal(win.__OMIHUB_LIVE_STATE__.ordersLoadError.status, 429);
    assert.equal(win.__OMIHUB_LIVE_STATE__.ordersLoadError.code, 'D1_QUOTA_SHED');
    assert.equal(win.__OMIHUB_LIVE_STATE__.ordersLoadError.retryAfterSec, 120);

    // Desktop must show #orders-load-error-row and hide #empty-orders-row
    const errRow = dom.elements.get('orders-load-error-row');
    assert.ok(errRow, 'Desktop #orders-load-error-row must be rendered on 429');
    assert.ok(errRow.innerHTML.includes('HTTP 429'));
    assert.ok(errRow.innerHTML.includes('retryLoadOrdersFromError()'));
    assert.equal(dom.emptyRow.style.display, 'none');

    // applyOrderFilters must NOT wipe #orders-load-error-row back to #empty-orders-row
    win.applyOrderFilters();
    assert.equal(dom.emptyRow.style.display, 'none');

    // Mobile must show .shv-ord-state-card.is-error instead of fake empty message
    const mobListHtml = String(dom.elements.get('shv-ord-mob-list').innerHTML || '');
    assert.ok(mobListHtml.includes('shv-ord-state-card is-error'));
    assert.ok(mobListHtml.includes('HTTP 429'));
    assert.ok(mobListHtml.includes('data-mob-action="retry-load-orders"'));
    assert.ok(!mobListHtml.includes('Chưa có đơn hàng nào phát sinh'));
    assert.ok(!/<table\b/i.test(mobListHtml));

    // Retry via window.retryLoadOrdersFromError() clears error and renders populated rows
    await win.retryLoadOrdersFromError();
    assert.equal(win.__OMIHUB_LIVE_STATE__.ordersLoadError, null);
    assert.equal(dom.elements.get('orders-load-error-row'), undefined);
    const mobAfterRetry = String(dom.elements.get('shv-ord-mob-list').innerHTML || '');
    assert.ok(mobAfterRetry.includes('#261202RETRY01'));
    assert.ok(mobAfterRetry.includes('Loại dày 4 cái - Trắng'));
    assert.ok(mobAfterRetry.includes('shv-ord-qty-hot'));
    assert.ok(mobAfterRetry.includes('shv-ord-label-badge'));
    assert.ok(!mobAfterRetry.includes('shv-ord-state-card is-error'));
  });

  it('TC-ORD-UX-02: omihub-live-bootstrap hydrateFromLiveApi handles network rejection, 507 D1_QUOTA_EXCEEDED, and clears cleanly on 200 OK', async () => {
    const dom = createInteractiveOrdersDomHarness();
    let mode: 'reject' | '507' | 'ok' = 'reject';
    const win: any = {
      innerWidth: 390,
      location: { search: '', hash: '#order-list' },
      localStorage: { getItem: () => 'staff-tok', setItem: () => {}, removeItem: () => {} },
      __OMIHUB_AUTH_SHELL__: {
        navigation: { allowedViews: ['view-order-list', 'view-shop-list'], defaultView: 'view-order-list' },
        user: { role: 'ADMIN', email: 'owner@test.local' },
      },
      __OMIHUB_LIVE_STATE__: { orders: [], shops: [] },
      OmiHubAdminGate: {
        getStaffToken: () => 'staff-tok',
        resolveApiBaseUrl: () => 'https://api.test.local',
        clearStaffSession: () => {},
        apiFetch: async (_base: string, _method: string, url: string) => {
          if (url.includes('/api/v1/orders')) {
            if (mode === 'reject') {
              throw new Error('Failed to fetch orders');
            }
            if (mode === '507') {
              return {
                ok: false,
                status: 507,
                headers: new Map(),
                json: { success: false, error: { message: 'D1 read cap exceeded' } },
              };
            }
            return {
              ok: true,
              status: 200,
              json: {
                success: true,
                data: [
                  {
                    id: 'ord_boot_1',
                    order_sn: '261202BOOT01',
                    channel: 'shopee',
                    shop_id: 'sp_1',
                    status: 'READY_TO_SHIP',
                    warehouse_status: 'CHO_XAC_NHAN',
                    total_amount: 99000,
                    created_at: Date.now() - 60000,
                    items: [{ item_name: 'Kệ bếp mini', sku: 'KBM-1', quantity: 1, price: 99000 }],
                  },
                ],
                meta: { pagination: { page: 1, limit: 200, total: 1, hasNext: false } },
              },
            };
          }
          if (url.includes('/api/v1/shops')) {
            return { ok: true, status: 200, json: { success: true, data: [{ shop_id: 'sp_1', shop_name: 'Shop 1', channel: 'shopee' }] } };
          }
          if (url.includes('/health')) {
            return { ok: true, status: 200, json: { success: true, data: { region: 'APAC' } } };
          }
          return { ok: true, status: 200, json: { success: true, data: {} } };
        },
      },
      addEventListener: () => {},
      matchMedia: () => ({ matches: false }),
      requestAnimationFrame: (cb: Function) => cb(),
      showToast: () => {},
    };
    win.window = win;

    const ctx = {
      window: win,
      document: dom.docObj,
      location: win.location,
      localStorage: win.localStorage,
      URLSearchParams,
      AbortController,
      setTimeout,
      clearTimeout,
      Set,
      Map,
      Array,
      Promise,
      Number,
      String,
      Boolean,
      Object,
      Date,
      Error,
      encodeURIComponent,
      console,
    };

    vm.runInNewContext(fulfillmentJs, ctx);
    vm.runInNewContext(periodJs, ctx);
    vm.runInNewContext(mobileOrdersJs, ctx);
    vm.runInNewContext(bootstrapJs, ctx);

    await win.hydrateFromLiveApi({ includeOrders: true });
    assert.equal(win.__OMIHUB_LIVE_STATE__.ordersLoadError.code, 'NETWORK_ERROR');
    assert.ok(dom.elements.get('orders-load-error-row'), 'Desktop must render error row on network rejection');
    const mobRejectHtml = String(dom.elements.get('shv-ord-mob-list').innerHTML || '');
    assert.ok(mobRejectHtml.includes('shv-ord-state-card is-error'));
    assert.ok(!mobRejectHtml.includes('Chưa có đơn hàng nào phát sinh'));

    mode = '507';
    await win.hydrateFromLiveApi({ includeOrders: true });
    assert.equal(win.__OMIHUB_LIVE_STATE__.ordersLoadError.status, 507);
    assert.equal(win.__OMIHUB_LIVE_STATE__.ordersLoadError.code, 'D1_QUOTA_EXCEEDED');

    mode = 'ok';
    await win.hydrateFromLiveApi({ includeOrders: true });
    assert.equal(win.__OMIHUB_LIVE_STATE__.ordersLoadError, null);
    assert.equal(dom.elements.get('orders-load-error-row'), undefined);
    assert.ok(String(dom.elements.get('shv-ord-mob-list').innerHTML || '').includes('#261202BOOT01'));
  });

  it('TC-ORD-UX-03: real selectPeriod failure after loaded orders preserves rows + shows top alert banner + mobile retry fallback avoids ReferenceError', async () => {
    const dom = createInteractiveOrdersDomHarness();
    const existingOrder = {
      id: 'ord_keep_1',
      order_sn: '261202KEEP01',
      channel: 'tiktok',
      shop_id: 'tt_1',
      status: 'AWAITING_SHIPMENT',
      warehouse_status: 'CHO_DONG_GOI',
      total_amount: 210000,
      tracking_number: 'JNT888111',
      shipping_carrier: 'J&T Express',
      created_at: Date.now() - 2 * 3600 * 1000,
      items: [{ item_name: 'Thanh treo tường inox', variant_name: '40cm - Đen', sku: 'TTT-40-D', quantity: 3, price: 70000 }],
    };
    const requestedScopes: string[] = [];
    const win: any = {
      innerWidth: 1366,
      __OMIHUB_LIVE_STATE__: { orders: [], shops: [{ shop_id: 'tt_1', shop_name: 'Huy Vân TikTok', channel: 'tiktok' }] },
      localStorage: { getItem: () => 'staff-token' },
      showToast: () => {},
      apiRequest: async (_m: string, url: string, opts: any) => {
        if (url === '/api/v1/orders') {
          const sc = opts?.query?.scope || 'current_month';
          requestedScopes.push(sc);
          if (sc === 'history') {
            throw new Error('Offline during history switch <img src=x onerror=alert(1)>');
          }
          return {
            ok: true,
            status: 200,
            json: {
              success: true,
              data: [existingOrder],
              meta: { pagination: { page: 1, limit: 200, total: 1, hasNext: false }, period: { scope: sc, month: '2026-12', currentMonth: '2026-12', timezone: 'Asia/Ho_Chi_Minh' } },
            },
          };
        }
        return { ok: true, status: 200, json: { success: true, data: {} } };
      },
    };
    win.window = win;

    const ctx = {
      window: win,
      document: dom.docObj,
      setTimeout,
      clearTimeout,
      Set,
      Map,
      Array,
      Promise,
      Number,
      String,
      Boolean,
      Object,
      Date,
      Error,
      encodeURIComponent,
    };
    vm.runInNewContext(fulfillmentJs, ctx);
    vm.runInNewContext(periodJs, ctx);
    vm.runInNewContext(mobileOrdersJs, ctx);

    await win.OmiHubOrderPeriodHistory.selectPeriod('current_month', '');
    assert.equal(win.__OMIHUB_LIVE_STATE__.orders.length, 1);

    await win.OmiHubOrderPeriodHistory.selectPeriod('history', '');
    assert.equal(win.__OMIHUB_LIVE_STATE__.orders.length, 1, 'Existing loaded orders must stay intact');

    const banner = dom.elements.get('orders-quota-alert-banner');
    assert.ok(banner, 'Desktop banner must appear above data-card when loaded orders already exist');
    assert.ok(!banner.innerHTML.includes('<img src=x'), 'Error message must be HTML-escaped in banner');
    assert.equal(dom.elements.get('orders-load-error-row'), undefined, 'Must not replace existing order rows');

    const mobHtml = String(dom.elements.get('shv-ord-mob-list').innerHTML || '');
    assert.ok(mobHtml.includes('shv-ord-mob-err-banner'));
    assert.ok(!mobHtml.includes('<img src=x'));
    assert.ok(mobHtml.includes('#261202KEEP01'));

    // Test mobile fallback handler with window.retryLoadOrdersFromError explicitly removed
    win.retryLoadOrdersFromError = undefined;
    const mobRoot = dom.elements.get('shv-orders-mobile-root');
    const actionTarget: any = {
      classList: { contains: () => false },
      getAttribute: (k: string) => (k === 'data-mob-action' ? 'retry-load-orders' : null),
      closest: (sel: string) => (sel === '[data-mob-action]' ? actionTarget : null),
    };
    await mobRoot.dispatchEvent({ type: 'click', target: actionTarget, stopPropagation: () => {} });
    assert.equal(requestedScopes.at(-1), 'history');
  });

  it('TC-ORD-UX-04: Desktop row renders packer-focused variant pill, hot quantity (>1), label badge, relative SLA lead, and escapes malicious payloads', () => {
    const dom = createInteractiveOrdersDomHarness();
    const win: any = {
      innerWidth: 1366,
      __OMIHUB_LIVE_STATE__: { orders: [], shops: [{ shop_id: 'sp_1', shop_name: 'Huy Vân Shop', channel: 'shopee' }] },
      showToast: () => {},
    };
    win.window = win;

    vm.runInNewContext(fulfillmentJs, {
      window: win,
      document: dom.docObj,
      setTimeout,
      clearTimeout,
      Set,
      Map,
      Array,
      Promise,
      Number,
      String,
      Boolean,
      Object,
      Date,
      Error,
      encodeURIComponent,
    });

    const order = {
      id: 'ord_pack_1',
      order_sn: '261202PACK01',
      channel: 'shopee',
      shop_id: 'sp_1',
      status: 'READY_TO_SHIP',
      warehouse_status: 'CHO_DONG_GOI',
      total_amount: 198000,
      payment_method: 'SPAY',
      tracking_number: 'SPXVN555666',
      shipping_carrier: 'SPX Express',
      label_r2_key: 'labels/sp_1/261202PACK01.pdf',
      created_at: Date.now() - 45 * 60 * 1000,
      items: [
        {
          item_name: 'Móc dán tường chịu lực',
          variant_name: 'Combo 10 cái <b>trong suốt</b>',
          sku: 'MDT-10-TS',
          quantity: '<script>xss</script>' as any,
          price: 49500,
        },
        {
          item_name: 'Sản phẩm phụ',
          variant_name: 'Phân loại 2',
          sku: 'SP-2',
          quantity: 4,
          price: 1000,
        },
      ],
    };

    win.renderOrdersTable([order]);
    const tr = dom.tbody.children.find((r: any) => r.getAttribute && r.getAttribute('data-ordersn') === '261202PACK01');
    assert.ok(tr, 'Desktop order row must be mounted');
    assert.ok(tr.innerHTML.includes('shv-ord-variant-pill'));
    assert.ok(!tr.innerHTML.includes('<script>xss</script>'), 'Malicious quantity must be escaped');
    assert.ok(tr.innerHTML.includes('&lt;script&gt;xss&lt;/script&gt;'));
    assert.ok(!tr.innerHTML.includes('<b>trong suốt</b>'), 'Variant name must be escaped');
    assert.ok(tr.innerHTML.includes('shv-ord-label-badge'));
    assert.ok(tr.innerHTML.includes('trước'));

    // Also verify numeric quantity > 1 renders .shv-ord-qty-hot
    const numericOrder = {
      ...order,
      id: 'ord_pack_2',
      order_sn: '261202PACK02',
      items: [{ item_name: 'Kẹp dây', variant_name: 'Đen', sku: 'KD-D', quantity: 4, price: 10000 }],
    };
    win.renderOrdersTable([numericOrder]);
    const tr2 = dom.tbody.children.find((r: any) => r.getAttribute && r.getAttribute('data-ordersn') === '261202PACK02');
    assert.ok(tr2.innerHTML.includes('shv-ord-qty-hot'));
    assert.ok(tr2.innerHTML.includes('× 4'));
  });

  it('TC-ORD-UX-05: Compact desktop toolbar and mobile error/packer CSS rules exist cleanly', () => {
    assert.match(desktopCss, /#view-order-list #order-period-toolbar/);
    assert.match(desktopCss, /\.shv-ord-alert-banner/);
    assert.match(desktopCss, /\.shv-ord-variant-pill/);
    assert.match(desktopCss, /\.shv-ord-qty-hot/);
    assert.match(desktopCss, /\.shv-ord-label-badge/);

    assert.match(mobileCss, /\.shv-ord-state-card\.is-error/);
    assert.match(mobileCss, /\.shv-ord-mob-err-banner/);
    assert.match(mobileCss, /\.shv-ord-variant-pill/);
  });
});
