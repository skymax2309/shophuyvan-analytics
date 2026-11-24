import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ShopeeConnector } from '../../services/app/src/modules/channels/shopee/shopee.connector.ts';
import { LazadaOmsConnector } from '../../services/app/src/modules/channels/lazada/lazada.connector.ts';
import {
  TIKTOK_SELLER_LOGISTIC_DETAIL,
  parseSellerCenterLogisticDetailResponse,
} from '../../services/app/src/modules/channels/tiktok/tiktok-seller-private-readmodel.ts';
import {
  cleanTimelineText,
  computeNextRetryAfterMs,
  dedupeAndSortTimelineEvents,
  formatVietnamTimelineTime,
  isTerminalTimelineOrder,
  normalizeLazadaTraceEvents,
  normalizeShopeeTrackingInfoEvents,
  normalizeTikTokLogisticDetailEvents,
  parseTimelineTimestampMs,
} from '../../services/app/src/modules/orders/order-logistics-timeline.util.ts';

describe('R39 Order Logistics Timeline Unit Suite', () => {
  it('TC-R39-TL-U01: ShopeeConnector.getTrackingInfo calls v2.logistics.get_tracking_info read-only (never ship_order) and retries 429', async () => {
    const requestedUrls: string[] = [];
    let attempt = 0;
    const connector = new ShopeeConnector(
      (async (url: string) => {
        requestedUrls.push(url);
        attempt++;
        if (attempt === 1) {
          return new Response(JSON.stringify({ error: 'error_rate_limit', message: 'Too many requests' }), {
            status: 429,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(
          JSON.stringify({
            error: '',
            response: {
              order_sn: '261124SHP01',
              logistics_status: 'LOGISTICS_DELIVERY_DONE',
              tracking_info: [
                {
                  update_time: 1795500000,
                  description: 'Giao hàng thành công cho người nhận',
                  logistics_status: 'DELIVERED',
                  current_location: 'Quận Bình Thạnh, TP.HCM',
                },
                {
                  update_time: 1795492800,
                  description: 'Đơn hàng đang được giao bởi bưu tá',
                  logistics_status: 'DELIVERING',
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as any,
      async () => {}
    );

    const res = await connector.getTrackingInfo(
      {
        tenantId: 'inhouse',
        shopId: '178449745',
        channelId: 'shopee',
        credentials: {
          channelId: 'shopee',
          shopId: '178449745',
          environment: 'live',
          partnerId: '2032909',
          partnerKey: 'secret-key-test',
        },
        tokens: {
          accessToken: 'tok-shopee-live',
          refreshToken: 'ref-shopee-live',
          expireAtEpochMs: Date.now() + 3600_000,
        },
      },
      '261124SHP01',
      'OFG99887766'
    );

    assert.equal(res.ok, true);
    assert.equal(attempt, 2);
    assert.equal(res.trackingInfo.length, 2);
    assert.ok(requestedUrls[0].includes('/api/v2/logistics/get_tracking_info'));
    assert.equal(requestedUrls.some((u) => u.includes('ship_order')), false);

    const events = normalizeShopeeTrackingInfoEvents({
      orderSn: '261124SHP01',
      rawTrackingInfoList: res.trackingInfo as any,
      trackingNumber: 'SPXVN06609593380B',
      packageNumber: 'OFG99887766',
    });
    assert.equal(events.length, 2);
    assert.equal(events[0].title, 'DELIVERED');
    assert.equal(events[0].description, 'Giao hàng thành công cho người nhận');
    assert.equal(events[0].location, 'Quận Bình Thạnh, TP.HCM');
    assert.equal(events[0].trackingNumber, 'SPXVN06609593380B');
    assert.equal(events[0].packageNumber, 'OFG99887766');
    assert.equal(events[0].isWarehouseEvent, false);
  });

  it('TC-R39-TL-U02: Lazada /logistic/order/trace enriches LazadaTraceMilestone fields and rejects OFG/internal warehouse noise', async () => {
    const urls: string[] = [];
    const connector = new LazadaOmsConnector(
      (async (url: string) => {
        urls.push(url);
        return new Response(
          JSON.stringify({
            code: '0',
            result: {
              module: [
                {
                  package_detail_info_list: [
                    {
                      ofc_package_id: 'OFG_LZD_PKG_01',
                      tracking_number: 'LEXVN00112233',
                      logistic_detail_info_list: [
                        {
                          title: 'Đã xuất kho trung chuyển',
                          description: 'Kiện hàng rời kho phân loại Bình Dương',
                          event_time: '2026-11-24 14:30:00',
                          status_code: 'IN_TRANSIT',
                          location: 'Bình Dương SOC',
                        },
                        {
                          title: 'CHO_DONG_GOI',
                          description: 'CHO_DONG_GOI',
                          event_time: '2026-11-24 10:00:00',
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as any
    );

    const traceRes = await connector.fetchOrderTraceWithStatus(
      {
        tenantId: 'inhouse',
        shopId: '200166591213',
        channelId: 'lazada',
        credentials: {
          channelId: 'lazada',
          shopId: '200166591213',
          environment: 'live',
          partnerId: '135731',
          partnerKey: 'lzd-secret-test',
        },
        tokens: {
          accessToken: 'lzd-token',
          refreshToken: 'lzd-ref',
          expireAtEpochMs: Date.now() + 3600_000,
        },
      },
      '998877665544'
    );
    assert.equal(traceRes.fetchStatus, 'VERIFIED');
    assert.ok(urls[0].includes('/logistic/order/trace'));
    assert.equal(traceRes.milestones[0].title, 'Đã xuất kho trung chuyển');
    assert.equal(traceRes.milestones[0].location, 'Bình Dương SOC');
    assert.equal(traceRes.milestones[0].packageId, 'OFG_LZD_PKG_01');
    assert.equal(traceRes.milestones[0].trackingNumber, 'LEXVN00112233');

    const normalized = normalizeLazadaTraceEvents({
      orderSn: '998877665544',
      milestones: traceRes.milestones,
    });
    assert.equal(normalized.length, 1, 'Warehouse-only internal token CHO_DONG_GOI must be excluded');
    assert.equal(normalized[0].location, 'Bình Dương SOC');
    assert.equal(normalized[0].timestampMs, Date.parse('2026-11-24T14:30:00+07:00'));
  });

  it('TC-R39-TL-U03: TikTok Seller Center parseSellerCenterLogisticDetailResponse handles live track_list shape, carrier, multi-package, and fails closed on non-zero code', () => {
    assert.equal(TIKTOK_SELLER_LOGISTIC_DETAIL, '/api/v1/fulfillment/logistic_detail/list');

    const bad = parseSellerCenterLogisticDetailResponse({ code: 10001, message: 'Session invalid' }, '581001');
    assert.equal(bad.ok, false);
    assert.equal(bad.packages.length, 0);

    const missingCodeFailClosed = parseSellerCenterLogisticDetailResponse({ message: 'Session expired' }, '581001');
    assert.equal(missingCodeFailClosed.ok, false);
    assert.equal(missingCodeFailClosed.packages.length, 0);

    const missingListFailClosed = parseSellerCenterLogisticDetailResponse({ code: 0, data: {} }, '581001');
    assert.equal(missingListFailClosed.ok, false);

    const parsed = parseSellerCenterLogisticDetailResponse(
      {
        code: 0,
        data: {
          package_list: [
            {
              main_order_id: '581001',
              package_id: '115300011',
              tracking_no: '860499887766',
              logistic_supplier: { supplier_id: 'jt_vn', supplier_name: 'J&T Express' },
              logistic_detail: {
                track_list: [
                  {
                    time: 1795483364,
                    title: 'Đã rời trung tâm phân loại',
                    content: 'Kiện hàng của bạn đã rời trung tâm khai thác tại Xã Củ Chi.',
                    track_status: 2,
                  },
                  {
                    time: 1795479000,
                    title: 'Đơn vị vận chuyển đã lấy hàng',
                    content: 'Bưu tá J&T đã nhận kiện hàng.',
                    track_status: 1,
                  },
                ],
              },
            },
            {
              main_order_id: 'OTHER_ORDER_999',
              package_id: '999999',
              tracking_no: '860400000000',
              logistic_detail: { track_list: [{ time: 1795499999, title: 'Leak', content: 'Must skip' }] },
            },
          ],
        },
      },
      '581001'
    );
    assert.equal(parsed.ok, true);
    assert.equal(parsed.packages.length, 1);
    assert.equal(parsed.packages[0].shippingCarrier, 'J&T Express');
    assert.equal(parsed.packages[0].trackingNumber, '860499887766');

    const normalized = normalizeTikTokLogisticDetailEvents({
      orderSn: '581001',
      packages: parsed.packages,
    });
    assert.equal(normalized.shippingCarrier, 'J&T Express');
    assert.equal(normalized.events.length, 2);
    assert.ok(normalized.events[0].timestampMs > normalized.events[1].timestampMs);
  });

  it('TC-R39-TL-U04: Deduplication, Vietnam UTC+7 formatting, PII masking, terminal detection & backoff intervals', () => {
    const tsUtc = Date.parse('2026-11-25T03:00:00Z'); // 10:00 VN
    assert.equal(formatVietnamTimelineTime(tsUtc), '25/11 10:00');
    assert.equal(parseTimelineTimestampMs('1795500000'), 1795500000 * 1000);
    assert.equal(parseTimelineTimestampMs('2026-11-25 10:00:00'), tsUtc);

    const events = normalizeShopeeTrackingInfoEvents({
      orderSn: 'ORD-DEDUPE',
      trackingNumber: 'SPXVN00112233',
      rawTrackingInfoList: [
        { update_time: 1795480000, description: 'Kho gửi', logistics_status: 'PICKED_UP' },
        { update_time: 1795480000, description: 'Kho gửi', logistics_status: 'PICKED_UP' },
        { update_time: 1795490000, description: 'Giao bưu tá 0909123456', logistics_status: 'DELIVERING' },
      ],
    });
    assert.equal(events.length, 2);
    assert.equal(events[0].timestampMs, 1795490000 * 1000);
    assert.equal(events[0].description.includes('0909123456'), false);
    assert.ok(events[0].description.includes('[phone ẩn]'));

    const deduped = dedupeAndSortTimelineEvents([...events, ...events]);
    assert.equal(deduped.length, 2);

    assert.equal(isTerminalTimelineOrder({ orderStatus: 'COMPLETED', warehouseStatus: 'DA_GIAO_HANG' }), true);
    assert.equal(isTerminalTimelineOrder({ orderStatus: 'SHIPPED', warehouseStatus: 'DA_GIAO_HANG' }), false);
    assert.equal(isTerminalTimelineOrder({ orderStatus: 'SHIPPED', warehouseStatus: 'CHO_GIAO_HANG' }), false);
    assert.equal(isTerminalTimelineOrder({ orderStatus: 'CANCELED', warehouseStatus: 'CHO_IN_DON' }), true);

    assert.equal(cleanTimelineText('Giao hàng thành công cho người nhận'), 'Giao hàng thành công cho người nhận');
    const maskedPii = cleanTimelineText(
      'Người nhận: Nguyễn Văn A, +84 909.123.456, 123 Đường Lê Lợi, Q.1, test@mail.com https://secret.test/x?token=1'
    );
    assert.equal(maskedPii.includes('Nguyễn Văn A'), false);
    assert.equal(maskedPii.includes('909.123.456'), false);
    assert.equal(maskedPii.includes('123 Đường Lê Lợi'), false);
    assert.equal(maskedPii.includes('test@mail.com'), false);
    assert.equal(maskedPii.includes('token=1'), false);

    // Unicode boundary checks for Vietnamese diacritics & non-mangling of embedded tracking numbers
    assert.equal(cleanTimelineText('Địa chỉ: 123 Nguyễn Trãi, Quận 1').includes('123 Nguyễn Trãi'), false);
    assert.equal(cleanTimelineText('Giao lại - địa chỉ: 45/2 Hai Bà Trưng, P.6, Q.3').includes('45/2 Hai Bà Trưng'), false);
    assert.equal(cleanTimelineText('Đã giao đến 88/12A Phố Huế, Hai Bà Trưng').includes('88/12A Phố Huế'), false);
    assert.equal(cleanTimelineText('Giao đến 12 Ngõ 5 Đội Cấn').includes('Ngõ 5 Đội Cấn'), false);
    assert.equal(cleanTimelineText('Giao tại Số 45 Chung cư Times City').includes('Times City'), false);
    assert.equal(cleanTimelineText('Đang giao SPXVN0123456789'), 'Đang giao SPXVN0123456789');

    const now = 1_795_500_000_000;
    assert.equal(computeNextRetryAfterMs({ consecutiveErrors: 1, isTerminal: false, nowMs: now }), now + 5 * 60_000);
    assert.equal(computeNextRetryAfterMs({ consecutiveErrors: 2, isTerminal: false, nowMs: now }), now + 15 * 60_000);
    assert.equal(computeNextRetryAfterMs({ consecutiveErrors: 3, isTerminal: false, nowMs: now }), now + 45 * 60_000);
  });

  it('TC-R39-TL-U05: FE order-fulfillment.js injects Hành Trình header, updates colspan=9, renders 2 newest events (bold + muted), escapes XSS, and defines mobile CSS', () => {
    const jsPath = path.resolve(process.cwd(), 'apps/fe/js/orders/order-fulfillment.js');
    const cssPath = path.resolve(process.cwd(), 'apps/fe/css/orders/order-fulfillment.css');
    const jsCode = fs.readFileSync(jsPath, 'utf8');
    const cssCode = fs.readFileSync(cssPath, 'utf8');

    assert.ok(cssCode.includes('.order-timeline-cell'));
    assert.ok(cssCode.includes('@media (max-width: 768px)'));
    assert.ok(cssCode.includes('overflow-wrap: anywhere'));

    const injectedHeaders: any[] = [];
    const headerRow = {
      querySelector: (sel: string) =>
        sel === '[data-col="logistics-timeline"]'
          ? injectedHeaders.find((h) => h.attrs['data-col'] === 'logistics-timeline') || null
          : null,
      querySelectorAll: () => [
        { textContent: 'Chọn', innerText: 'Chọn' },
        { textContent: 'Mặt Hàng', innerText: 'Mặt Hàng' },
        { textContent: 'Mã Đơn Hàng', innerText: 'Mã Đơn Hàng' },
        { textContent: 'Doanh Thu', innerText: 'Doanh Thu' },
        {
          textContent: 'Mã Vận Đơn & Vận Hành Kho',
          innerText: 'Mã Vận Đơn & Vận Hành Kho',
          insertAdjacentElement: (_pos: string, el: any) => injectedHeaders.push(el),
        },
        { textContent: 'Thời Gian & SLA', innerText: 'Thời Gian & SLA' },
      ],
      insertBefore: (el: any) => injectedHeaders.push(el),
    };
    const emptyColspanTd = {
      attrs: { colspan: '8' } as Record<string, string>,
      setAttribute: function (k: string, v: string) { this.attrs[k] = v; },
    };
    const rows: any[] = [];
    const tbody = {
      closest: () => ({ querySelector: () => headerRow }),
      querySelectorAll: () => rows.slice(),
      appendChild: (tr: any) => rows.push(tr),
    };
    const elements: Record<string, any> = {
      'orders-table-tbody': tbody,
      'empty-orders-row': { style: {}, querySelector: () => emptyColspanTd },
      'filter-empty-orders-row': { style: {}, querySelector: () => null },
      'orders-auth-error-row': null,
      'selected-orders-count': { parentElement: { innerHTML: '' } },
      'modal-view-items-list': { innerHTML: '', querySelector: () => null },
      'modal-view-search-input': { placeholder: '' },
    };

    const doc: any = {
      readyState: 'complete',
      body: { appendChild: () => {} },
      addEventListener: () => {},
      getElementById: (id: string) => elements[id] || null,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: (tag: string) => {
        const attrs: Record<string, string> = {};
        return {
          tagName: tag.toUpperCase(),
          attrs,
          style: {},
          innerHTML: '',
          innerText: '',
          textContent: '',
          setAttribute: (k: string, v: string) => { attrs[k] = String(v); },
          getAttribute: (k: string) => attrs[k] ?? null,
          remove: () => {},
        };
      },
    };

    const win: any = {
      __OMIHUB_LIVE_STATE__: { orders: [], shops: [{ shop_id: 's1', shop_name: 'Shop 1' }] },
      openModal: () => {},
      showToast: () => {},
    };
    const fn = new Function(
      'window',
      'document',
      `${jsCode}\nreturn { renderOrdersTable: window.renderOrdersTable, viewOrderDetail: window.viewOrderDetail, formatVietnamTimelineTime: window.formatVietnamTimelineTime };`
    );
    const api = fn(win, doc);

    const ts1 = Date.parse('2026-11-25T05:15:00Z'); // 12:15 VN
    const ts2 = Date.parse('2026-11-25T02:05:00Z'); // 09:05 VN
    const orders = [
      {
        order_sn: 'ORD-TL-FE-1',
        shop_id: 's1',
        channel: 'tiktok',
        status: 'SHIPPED',
        warehouse_status: 'CHO_GIAO_HANG',
        tracking_number: '860412345678',
        shipping_carrier: 'J&T Express',
        total_amount: 150000,
        created_at: ts2,
        items: [{ sku: 'K1', item_name: 'Den Pin', quantity: 1, price: 150000 }],
        logistics_timeline: {
          syncStatus: 'STALE',
          isStale: true,
          eventsCount: 3,
          lastSyncedAt: ts1,
          events: [
            { timestampMs: ts1, title: '<script>alert(1)</script>Rời kho Củ Chi', description: 'Đang trung chuyển', location: 'Củ Chi SOC', isWarehouseEvent: false },
            { timestampMs: ts2, title: 'ĐVVC đã lấy hàng', description: 'ĐVVC đã lấy hàng', location: null, isWarehouseEvent: false },
          ],
        },
      },
      {
        order_sn: 'ORD-TL-FE-ERR',
        shop_id: 's1',
        channel: 'shopee',
        status: 'READY_TO_SHIP',
        warehouse_status: 'CHO_IN_DON',
        total_amount: 90000,
        created_at: ts2,
        items: [],
        logistics_timeline: { syncStatus: 'ERROR', eventsCount: 0, events: [] },
      },
    ];
    win.__OMIHUB_LIVE_STATE__.orders = orders;

    api.renderOrdersTable(orders);
    assert.equal(injectedHeaders.length, 1);
    assert.equal(injectedHeaders[0].innerText, 'Hành Trình');
    assert.equal(emptyColspanTd.attrs.colspan, '9');
    assert.equal(rows.length, 2);

    const row1Html = rows[0].innerHTML;
    assert.ok(row1Html.includes('order-timeline-item-latest'));
    assert.ok(row1Html.includes('order-timeline-item-prev'));
    assert.ok(row1Html.includes('order-timeline-badge-stale'));
    assert.ok(row1Html.includes('25/11 12:15'));
    assert.ok(row1Html.includes('+1 mốc trước'));
    assert.equal(row1Html.includes('<script>alert(1)</script>'), false);

    assert.ok(rows[1].innerHTML.includes('Lỗi đồng bộ hành trình'));

    api.viewOrderDetail('ORD-TL-FE-1');
    const detailHtml = elements['modal-view-items-list'].innerHTML;
    assert.ok(detailHtml.includes('order-detail-timeline-card'));
    assert.ok(detailHtml.includes('Hành Trình Vận Chuyển Thực Tế'));
    assert.ok(detailHtml.includes('ĐVVC đã lấy hàng'));
  });

  it('TC-R39-TL-U06: viewOrderDetail async A->B race guard ignores stale timeline response and ShopeeConnector catches network throws', async () => {
    const throwingShopee = new ShopeeConnector(
      (async () => {
        throw new TypeError('socket hang up');
      }) as any,
      async () => {}
    );
    const netErrRes = await throwingShopee.getTrackingInfo(
      {
        tenantId: 'inhouse',
        shopId: '178449745',
        channelId: 'shopee',
        credentials: {
          channelId: 'shopee',
          shopId: '178449745',
          environment: 'live',
          partnerId: '2032909',
          partnerKey: 'k',
        },
        tokens: { accessToken: 'tok', refreshToken: 'ref', expireAtEpochMs: Date.now() + 3600_000 },
      },
      '261124NETERR'
    );
    assert.equal(netErrRes.ok, false);
    assert.equal(netErrRes.errorCode, 'SHOPEE_TRACKING_INFO_ERROR');

    const jsPath = path.resolve(process.cwd(), 'apps/fe/js/orders/order-fulfillment.js');
    const jsCode = fs.readFileSync(jsPath, 'utf8');
    let currentCard = {
      attrs: { 'data-order-sn': 'ORD-A' } as Record<string, string>,
      outerHTML: '',
      getAttribute(k: string) { return this.attrs[k] ?? null; },
    };
    const elements: Record<string, any> = {
      'modal-view-items-list': {
        innerHTML: '',
        querySelector: (sel: string) => (sel === '.order-detail-timeline-card' ? currentCard : null),
      },
      'modal-view-search-input': { placeholder: '' },
    };
    const doc: any = {
      readyState: 'complete',
      body: { appendChild: () => {} },
      addEventListener: () => {},
      getElementById: (id: string) => elements[id] || null,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: () => ({ style: {}, attrs: {}, setAttribute: () => {}, remove: () => {} }),
    };
    const pendingResolvers: Record<string, (v: any) => void> = {};
    const win: any = {
      __OMIHUB_LIVE_STATE__: {
        orders: [
          { order_sn: 'ORD-A', shop_id: 's1', channel: 'shopee', items: [], logistics_timeline: { syncStatus: 'OK', eventsCount: 3, events: [{ timestampMs: 1795480000000, title: 'Preview A', description: 'Preview A' }] } },
          { order_sn: 'ORD-B', shop_id: 's1', channel: 'shopee', items: [], logistics_timeline: { syncStatus: 'OK', eventsCount: 3, events: [{ timestampMs: 1795490000000, title: 'Preview B', description: 'Preview B' }] } },
        ],
      },
      apiRequest: (_method: string, url: string) =>
        new Promise((resolve) => {
          if (url.includes('ORD-A')) pendingResolvers['A'] = resolve;
          else pendingResolvers['B'] = resolve;
        }),
      openModal: () => {},
      showToast: () => {},
    };
    const fn = new Function('window', 'document', `${jsCode}\nreturn { viewOrderDetail: window.viewOrderDetail };`);
    const api = fn(win, doc);

    api.viewOrderDetail('ORD-A');
    currentCard.attrs['data-order-sn'] = 'ORD-B';
    api.viewOrderDetail('ORD-B');

    pendingResolvers['B']({
      ok: true,
      json: { data: { timeline: { syncStatus: 'OK', eventsCount: 1, events: [{ timestampMs: 1795500000000, title: 'Fresh B Event', description: 'Fresh B Event' }] } } },
    });
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(currentCard.outerHTML.includes('Fresh B Event'));

    const savedBHtml = currentCard.outerHTML;
    pendingResolvers['A']({
      ok: true,
      json: { data: { timeline: { syncStatus: 'OK', eventsCount: 1, events: [{ timestampMs: 1795500000000, title: 'Stale A Overwrite', description: 'Must NOT appear' }] } } },
    });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(currentCard.outerHTML, savedBHtml, 'Stale ORD-A callback MUST NOT overwrite active ORD-B card');
  });
});
