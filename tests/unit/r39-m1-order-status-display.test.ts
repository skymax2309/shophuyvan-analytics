import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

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
