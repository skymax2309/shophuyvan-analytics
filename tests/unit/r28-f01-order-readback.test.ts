import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { OrderService } from '../../services/app/src/modules/orders/order.service.ts';

describe('R28-F01 Order Readback, Query Filtering & Anti-Duplicate Booking', () => {
  const feJsPath = path.resolve(process.cwd(), 'apps/fe/js/orders/order-fulfillment.js');
  const indexTsPath = path.resolve(process.cwd(), 'services/app/src/index.ts');
  const ordersRoutesPath = path.resolve(process.cwd(), 'services/app/src/modules/orders/orders.routes.ts');
  const feJs = fs.readFileSync(feJsPath, 'utf8');
  const indexTs =
    fs.readFileSync(indexTsPath, 'utf8') +
    '\n' +
    (fs.existsSync(ordersRoutesPath) ? fs.readFileSync(ordersRoutesPath, 'utf8') : '');

  it('TC-R28-F01-01: index.ts GET /api/v1/orders extracts order_sn, channel, and shop_id', () => {
    assert.ok(
      indexTs.includes("c.req.query('order_sn')") || indexTs.includes("c.req.query('orderSn')"),
      'Must extract order_sn from query params'
    );
    assert.ok(
      indexTs.includes("c.req.query('channel')"),
      'Must extract channel from query params'
    );
    assert.ok(
      indexTs.includes("c.req.query('shop_id')") || indexTs.includes("c.req.query('shopId')"),
      'Must extract shop_id from query params'
    );
  });

  it('TC-R28-F01-02: OrderService.listOrders applies orderSn and channel WHERE filters', async () => {
    const orderService = new OrderService();
    const executedSqls: string[] = [];

    const mockDb = {
      prepare(sql: string) {
        executedSqls.push(sql);
        return {
          bind(..._args: any[]) {
            return {
              async first() {
                return { total: 1 };
              },
              async all() {
                return {
                  results: [
                    {
                      id: 'ord_100',
                      shop_id: 'shop_xyz',
                      order_sn: 'SN_TARGET_123',
                      channel: 'lazada',
                      status: 'READY_TO_SHIP',
                      warehouse_status: 'CHO_IN_DON',
                      total_amount: 150000,
                      currency: 'VND',
                      created_at: Date.now(),
                      updated_at: Date.now(),
                    },
                  ],
                };
              },
            };
          },
        };
      },
    } as any;

    const res = await orderService.listOrders(mockDb, {
      shopId: 'shop_xyz',
      orderSn: 'SN_TARGET_123',
      channel: 'lazada',
    });

    assert.equal(res.total, 1);
    assert.equal(res.orders.length, 1);
    assert.equal(res.orders[0].order_sn, 'SN_TARGET_123');
    assert.equal(res.orders[0].channel, 'lazada');
    const ordersQuery = executedSqls.find(s => s.includes('SELECT * FROM orders'));
    assert.ok(ordersQuery, 'Must execute SELECT * FROM orders query');
    assert.ok(ordersQuery.includes('order_sn = ?'), 'SQL must filter by order_sn');
    assert.ok(ordersQuery.includes('channel = ?'), 'SQL must filter by channel');
    assert.ok(ordersQuery.includes('shop_id = ?'), 'SQL must filter by shop_id');
  });

  it('TC-R28-F01-03: singlePrepareOrder verifies shop_id, channel, tracking_number and warehouse_status transition fail-closed', () => {
    assert.ok(
      feJs.includes('!persistedShop') && feJs.includes('persistedShop !== String(shopId)'),
      'Must verify shop_id presence and match in readback fail-closed'
    );
    assert.ok(
      feJs.includes('!persistedChannel') && feJs.includes('persistedChannel !== String(channelId)'),
      'Must verify channel presence and match in readback fail-closed'
    );
    assert.ok(
      feJs.includes('!persisted.warehouse_status') && feJs.includes('validStatusTransitions.includes(persisted.warehouse_status)'),
      'Must verify warehouse_status presence and transition in readback fail-closed'
    );
    assert.ok(
      feJs.includes('!persistedTracking') && feJs.includes('persistedTracking !== genuineTracking'),
      'Must verify exact tracking_number presence and match fail-closed'
    );
  });

  it('TC-R28-F01-04: singlePrepareOrder guards against duplicate booking prior to arrangement', async () => {
    const toasts: string[] = [];
    let apiCalled = false;

    const mockOrder = {
      order_sn: 'SN_ALREADY_PREPARED',
      shop_id: 'shop_1',
      channel: 'shopee',
      status: 'READY_TO_SHIP',
      warehouse_status: 'CHO_IN_DON', // Already transitioned
      tracking_number: 'SPXVN12345678', // Already has tracking
    };

    const mockWindow: any = {
      __OMIHUB_LIVE_STATE__: { orders: [mockOrder] },
      showToast: (msg: string) => toasts.push(msg),
      apiRequest: async () => {
        apiCalled = true;
        return { ok: true };
      },
    };

    const fn = new Function('window', 'document', `
      ${feJs}
      return window.singlePrepareOrder;
    `);

    const mockDoc = {
      readyState: 'complete',
      getElementById: () => null,
      querySelectorAll: () => [],
      querySelector: () => null,
      createElement: () => ({ setAttribute: () => {}, appendChild: () => {} }),
      body: { appendChild: () => {} },
      addEventListener: () => {},
    };

    const singlePrepareOrder = fn(mockWindow, mockDoc);
    await singlePrepareOrder('SN_ALREADY_PREPARED', null);

    assert.equal(apiCalled, false, 'Must NOT call arrange-shipment API when order already prepared');
    assert.ok(
      toasts.some((t) => t.includes('đã có MVĐ') || t.includes('trùng lặp') || t.includes('đã qua bước')),
      'Must inform user that order is already prepared'
    );
  });

  it('TC-R28-F01-05: singlePrepareOrder reconciles timeout by probing D1 before failing', async () => {
    const toasts: string[] = [];
    let probed = false;
    let buttonDisabled = false;

    const mockBtn = {
      set innerHTML(_v: string) {},
      get innerHTML() { return ''; },
      set disabled(v: boolean) { buttonDisabled = v; },
      get disabled() { return buttonDisabled; },
    };

    const mockOrder = {
      order_sn: 'SN_TIMEOUT_RECOVER',
      shop_id: 'shop_1',
      channel: 'shopee',
      status: 'READY_TO_SHIP',
      warehouse_status: 'CHO_XAC_NHAN',
    };

    const mockWindow: any = {
      __OMIHUB_LIVE_STATE__: { orders: [mockOrder] },
      showToast: (msg: string) => toasts.push(msg),
      hydrateFromLiveApi: async () => {},
      apiRequest: async (_method: string, url: string) => {
        if (url === '/api/v1/orders/arrange-shipment') {
          // Simulate network timeout error
          throw new Error('Network timeout talking to marketplace');
        }
        if (url.includes('/api/v1/orders?shop_id=')) {
          probed = true;
          // Return D1 state showing the backend did complete it
          return {
            ok: true,
            json: {
              data: [
                {
                  order_sn: 'SN_TIMEOUT_RECOVER',
                  shop_id: 'shop_1',
                  channel: 'shopee',
                  warehouse_status: 'CHO_IN_DON',
                  tracking_number: 'SPXVN_TIMEOUT_OK_999',
                },
              ],
            },
          };
        }
        return { ok: false };
      },
    };

    const fn = new Function('window', 'document', `
      ${feJs}
      return window.singlePrepareOrder;
    `);

    const mockDoc = {
      readyState: 'complete',
      getElementById: () => null,
      querySelectorAll: () => [],
      querySelector: () => null,
      createElement: () => ({ setAttribute: () => {}, appendChild: () => {} }),
      body: { appendChild: () => {} },
      addEventListener: () => {},
    };

    const singlePrepareOrder = fn(mockWindow, mockDoc);
    await singlePrepareOrder('SN_TIMEOUT_RECOVER', mockBtn);

    assert.equal(probed, true, 'Must probe D1 when arrange-shipment times out');
    assert.ok(
      toasts.some((t) => t.includes('Đối soát D1') || t.includes('SPXVN_TIMEOUT_OK_999')),
      'Must report recovered order from D1'
    );
    assert.equal(buttonDisabled, true, 'Button must be marked complete on recovered order');
  });

  it('TC-R28-F02-01: singlePrepareOrder fails closed when D1 readback has missing shop_id, channel, or warehouse_status', async () => {
    const fn = new Function('window', 'document', `
      ${feJs}
      return window.singlePrepareOrder;
    `);

    const mockDoc = {
      readyState: 'complete',
      getElementById: () => null,
      querySelectorAll: () => [],
      querySelector: () => null,
      createElement: () => ({ setAttribute: () => {}, appendChild: () => {} }),
      body: { appendChild: () => {} },
      addEventListener: () => {},
    };

    // Case 1: D1 order is missing shop_id
    {
      const toasts: string[] = [];
      let btnHtml = '';
      let btnDisabled = true;
      const mockBtn = {
        set innerHTML(v: string) { btnHtml = v; },
        get innerHTML() { return btnHtml; },
        set disabled(v: boolean) { btnDisabled = v; },
        get disabled() { return btnDisabled; },
      };

      const mockWindow: any = {
        __OMIHUB_LIVE_STATE__: {
          orders: [{
            order_sn: 'SN_MISSING_SHOP',
            shop_id: 'shop_target_1',
            channel: 'shopee',
            status: 'READY_TO_SHIP',
            warehouse_status: 'CHO_XAC_NHAN',
          }],
        },
        showToast: (msg: string) => toasts.push(msg),
        apiRequest: async (_method: string, url: string) => {
          if (url === '/api/v1/orders/arrange-shipment') {
            return {
              ok: true,
              json: { data: { succeeded: [{ trackingNumber: 'SPX_GENUINE_123', carrier: 'SPX' }] } },
            };
          }
          if (url.includes('/api/v1/orders?order_sn=')) {
            return {
              ok: true,
              json: {
                data: [{
                  order_sn: 'SN_MISSING_SHOP',
                  // shop_id is missing!
                  channel: 'shopee',
                  warehouse_status: 'CHO_IN_DON',
                  tracking_number: 'SPX_GENUINE_123',
                }],
              },
            };
          }
          return { ok: false };
        },
      };

      const singlePrepareOrder = fn(mockWindow, mockDoc);
      await singlePrepareOrder('SN_MISSING_SHOP', mockBtn);

      assert.ok(
        toasts.some(t => t.includes('thiếu trường shop_id')),
        'Must toast fail-closed error for missing shop_id'
      );
      assert.equal(btnHtml, 'Chuẩn bị', 'Must restore button text on fail-closed rejection');
      assert.equal(btnDisabled, false, 'Must enable button to allow retry');
    }

    // Case 2: D1 order is missing channel
    {
      const toasts: string[] = [];
      let btnHtml = '';
      let btnDisabled = true;
      const mockBtn = {
        set innerHTML(v: string) { btnHtml = v; },
        get innerHTML() { return btnHtml; },
        set disabled(v: boolean) { btnDisabled = v; },
        get disabled() { return btnDisabled; },
      };

      const mockWindow: any = {
        __OMIHUB_LIVE_STATE__: {
          orders: [{
            order_sn: 'SN_MISSING_CHANNEL',
            shop_id: 'shop_target_1',
            channel: 'shopee',
            status: 'READY_TO_SHIP',
            warehouse_status: 'CHO_XAC_NHAN',
          }],
        },
        showToast: (msg: string) => toasts.push(msg),
        apiRequest: async (_method: string, url: string) => {
          if (url === '/api/v1/orders/arrange-shipment') {
            return {
              ok: true,
              json: { data: { succeeded: [{ trackingNumber: 'SPX_GENUINE_123', carrier: 'SPX' }] } },
            };
          }
          if (url.includes('/api/v1/orders?order_sn=')) {
            return {
              ok: true,
              json: {
                data: [{
                  order_sn: 'SN_MISSING_CHANNEL',
                  shop_id: 'shop_target_1',
                  // channel is missing!
                  warehouse_status: 'CHO_IN_DON',
                  tracking_number: 'SPX_GENUINE_123',
                }],
              },
            };
          }
          return { ok: false };
        },
      };

      const singlePrepareOrder = fn(mockWindow, mockDoc);
      await singlePrepareOrder('SN_MISSING_CHANNEL', mockBtn);

      assert.ok(
        toasts.some(t => t.includes('thiếu trường channel')),
        'Must toast fail-closed error for missing channel'
      );
      assert.equal(btnHtml, 'Chuẩn bị');
      assert.equal(btnDisabled, false);
    }

    // Case 3: D1 order is missing warehouse_status
    {
      const toasts: string[] = [];
      let btnHtml = '';
      let btnDisabled = true;
      const mockBtn = {
        set innerHTML(v: string) { btnHtml = v; },
        get innerHTML() { return btnHtml; },
        set disabled(v: boolean) { btnDisabled = v; },
        get disabled() { return btnDisabled; },
      };

      const mockWindow: any = {
        __OMIHUB_LIVE_STATE__: {
          orders: [{
            order_sn: 'SN_MISSING_WH',
            shop_id: 'shop_target_1',
            channel: 'shopee',
            status: 'READY_TO_SHIP',
            warehouse_status: 'CHO_XAC_NHAN',
          }],
        },
        showToast: (msg: string) => toasts.push(msg),
        apiRequest: async (_method: string, url: string) => {
          if (url === '/api/v1/orders/arrange-shipment') {
            return {
              ok: true,
              json: { data: { succeeded: [{ trackingNumber: 'SPX_GENUINE_123', carrier: 'SPX' }] } },
            };
          }
          if (url.includes('/api/v1/orders?order_sn=')) {
            return {
              ok: true,
              json: {
                data: [{
                  order_sn: 'SN_MISSING_WH',
                  shop_id: 'shop_target_1',
                  channel: 'shopee',
                  // warehouse_status is missing!
                  tracking_number: 'SPX_GENUINE_123',
                }],
              },
            };
          }
          return { ok: false };
        },
      };

      const singlePrepareOrder = fn(mockWindow, mockDoc);
      await singlePrepareOrder('SN_MISSING_WH', mockBtn);

      assert.ok(
        toasts.some(t => t.includes('thiếu trường trạng thái kho')),
        'Must toast fail-closed error for missing warehouse_status'
      );
      assert.equal(btnHtml, 'Chuẩn bị');
      assert.equal(btnDisabled, false);
    }
  });

  it('TC-R28-F02-02: singlePrepareOrder represents unknown carrier result as NEEDS_RECONCILIATION without fake success toast', async () => {
    const fn = new Function('window', 'document', `
      ${feJs}
      return window.singlePrepareOrder;
    `);

    const mockDoc = {
      readyState: 'complete',
      getElementById: () => null,
      querySelectorAll: () => [],
      querySelector: () => null,
      createElement: () => ({ setAttribute: () => {}, appendChild: () => {} }),
      body: { appendChild: () => {} },
      addEventListener: () => {},
    };

    // Subcase A: succeeded with carrier === 'UNKNOWN'
    {
      const toasts: string[] = [];
      let btnHtml = '';
      let btnDisabled = true;
      const mockBtn = {
        set innerHTML(v: string) { btnHtml = v; },
        get innerHTML() { return btnHtml; },
        set disabled(v: boolean) { btnDisabled = v; },
        get disabled() { return btnDisabled; },
      };

      const mockWindow: any = {
        __OMIHUB_LIVE_STATE__: {
          orders: [{
            order_sn: 'SN_UNKNOWN_CARRIER',
            shop_id: 'shop_1',
            channel: 'tiktok',
            status: 'AWAITING_SHIPMENT',
            warehouse_status: 'CHO_XAC_NHAN',
          }],
        },
        showToast: (msg: string) => toasts.push(msg),
        apiRequest: async () => ({
          ok: true,
          json: {
            data: {
              succeeded: [{
                trackingNumber: 'TT_TRACK_999',
                carrier: 'UNKNOWN', // unknown carrier!
              }],
            },
          },
        }),
      };

      const singlePrepareOrder = fn(mockWindow, mockDoc);
      await singlePrepareOrder('SN_UNKNOWN_CARRIER', mockBtn);

      assert.ok(
        toasts.some(t => t.includes('NEEDS_RECONCILIATION')),
        'Must toast NEEDS_RECONCILIATION for UNKNOWN carrier'
      );
      assert.ok(
        !toasts.some(t => t.includes('Chuẩn bị hàng thành công')),
        'Must NOT emit fake success toast for UNKNOWN carrier'
      );
      assert.equal(btnHtml, 'Cần đối soát', 'Button must indicate reconciliation needed');
      assert.equal(btnDisabled, false);
    }

    // Subcase B: succeeded with status === 'NEEDS_RECONCILIATION'
    {
      const toasts: string[] = [];
      let btnHtml = '';
      let btnDisabled = true;
      const mockBtn = {
        set innerHTML(v: string) { btnHtml = v; },
        get innerHTML() { return btnHtml; },
        set disabled(v: boolean) { btnDisabled = v; },
        get disabled() { return btnDisabled; },
      };

      const mockWindow: any = {
        __OMIHUB_LIVE_STATE__: {
          orders: [{
            order_sn: 'SN_EXPLICIT_RECON',
            shop_id: 'shop_1',
            channel: 'shopee',
            status: 'READY_TO_SHIP',
            warehouse_status: 'CHO_XAC_NHAN',
          }],
        },
        showToast: (msg: string) => toasts.push(msg),
        apiRequest: async () => ({
          ok: true,
          json: {
            data: {
              succeeded: [{
                trackingNumber: 'SPX_PENDING_001',
                status: 'NEEDS_RECONCILIATION',
              }],
            },
          },
        }),
      };

      const singlePrepareOrder = fn(mockWindow, mockDoc);
      await singlePrepareOrder('SN_EXPLICIT_RECON', mockBtn);

      assert.ok(
        toasts.some(t => t.includes('NEEDS_RECONCILIATION')),
        'Must toast NEEDS_RECONCILIATION for explicit status'
      );
      assert.ok(
        !toasts.some(t => t.includes('Chuẩn bị hàng thành công')),
        'Must NOT emit fake success toast'
      );
      assert.equal(btnHtml, 'Cần đối soát');
      assert.equal(btnDisabled, false);
    }

    // Subcase C: failed with carrier === 'UNKNOWN' or status === 'NEEDS_RECONCILIATION'
    {
      const toasts: string[] = [];
      let btnHtml = '';
      let btnDisabled = true;
      const mockBtn = {
        set innerHTML(v: string) { btnHtml = v; },
        get innerHTML() { return btnHtml; },
        set disabled(v: boolean) { btnDisabled = v; },
        get disabled() { return btnDisabled; },
      };

      const mockWindow: any = {
        __OMIHUB_LIVE_STATE__: {
          orders: [{
            order_sn: 'SN_FAIL_RECON',
            shop_id: 'shop_1',
            channel: 'lazada',
            status: 'READY_TO_SHIP',
            warehouse_status: 'CHO_XAC_NHAN',
          }],
        },
        showToast: (msg: string) => toasts.push(msg),
        apiRequest: async () => ({
          ok: true,
          json: {
            data: {
              failed: [{
                orderSn: 'SN_FAIL_RECON',
                carrier: 'UNKNOWN',
                status: 'NEEDS_RECONCILIATION',
              }],
            },
          },
        }),
      };

      const singlePrepareOrder = fn(mockWindow, mockDoc);
      await singlePrepareOrder('SN_FAIL_RECON', mockBtn);

      assert.ok(
        toasts.some(t => t.includes('NEEDS_RECONCILIATION')),
        'Must toast NEEDS_RECONCILIATION for failed result with unknown carrier'
      );
      assert.equal(btnHtml, 'Cần đối soát');
    }
  });

  it('TC-R30-01: exportOrdersCsv, openModalOrderFilter, and printInstantOrders real DOM/state effects', () => {
    const shellPart1Path = path.resolve(process.cwd(), 'services/app/src/modules/auth/shell/dashboard-shell-part1.ts');
    const desktopViewPath = path.resolve(process.cwd(), 'apps/fe/js/orders/orders-desktop-view.js');
    const shellPart1 =
      fs.readFileSync(shellPart1Path, 'utf8') +
      '\n' +
      (fs.existsSync(desktopViewPath) ? fs.readFileSync(desktopViewPath, 'utf8') : '');

    assert.ok(
      shellPart1.includes('onclick=\\"exportOrdersCsv()\\"') || shellPart1.includes('onclick="exportOrdersCsv()"'),
      'Server-gated shell part1 O01 must wire onclick="exportOrdersCsv()"'
    );
    assert.ok(
      shellPart1.includes('onclick=\\"openModalOrderFilter()\\"') || shellPart1.includes('onclick="openModalOrderFilter()"'),
      'Server-gated shell part1 O19 must wire onclick="openModalOrderFilter()"'
    );
    assert.ok(
      feJs.includes('id="print-live-core-banner"') &&
        feJs.includes('data-scope-status="LIVE_CORE_A6_PRINT"') &&
        !feJs.includes('OUT_OF_SCOPE_A6_PRINT'),
      'order-fulfillment.js must mount live Core #print-live-core-banner (LIVE_CORE_A6_PRINT) with OUT_OF_SCOPE_A6_PRINT removed'
    );
    assert.ok(
      feJs.includes('id="modal-order-advanced-filter"'),
      'order-fulfillment.js must mount #modal-order-advanced-filter'
    );

    const toasts: string[] = [];
    const openedModals: string[] = [];
    const mockWindow: any = {
      __OMIHUB_LIVE_STATE__: {
        orders: [
          {
            order_sn: 'SN-R30-001',
            shop_id: 'shopA',
            channel: 'shopee',
            status: 'READY_TO_SHIP',
            warehouse_status: 'CHO_DONG_GOI',
            tracking_number: 'SPX001',
            shipping_carrier: 'SPX Express',
            total_amount: 120000,
            buyer_username: 'buyer_a',
          },
          {
            order_sn: 'SN-R30-002',
            shop_id: 'shopB',
            channel: 'tiktok',
            status: 'READY_TO_SHIP',
            warehouse_status: 'CHO_IN_DON',
            tracking_number: 'GHN002',
            shipping_carrier: 'GHN',
            total_amount: 250000,
            buyer_username: 'buyer_b',
          },
        ],
      },
      showToast: (msg: string) => toasts.push(msg),
      openModal: (id: string) => openedModals.push(id),
      closeModal: (_id: string) => {},
    };

    const mockDoc = {
      readyState: 'complete',
      getElementById: () => null,
      querySelectorAll: () => [],
      querySelector: () => null,
      createElement: () => ({ setAttribute: () => {}, appendChild: () => {}, style: {} }),
      body: { appendChild: () => {} },
      addEventListener: () => {},
    };

    const fn = new Function('window', 'document', `
      ${feJs}
      return {
        exportOrdersCsv: window.exportOrdersCsv,
        openModalOrderFilter: window.openModalOrderFilter,
        printInstantOrders: window.printInstantOrders,
      };
    `);

    const api = fn(mockWindow, mockDoc);
    const exp = api.exportOrdersCsv();
    assert.ok(exp, 'exportOrdersCsv must return export receipt');
    assert.equal(exp.rowCount, 2);
    assert.ok(exp.csvContent.startsWith('\uFEFF'), 'CSV must start with UTF-8 BOM');
    assert.ok(exp.csvContent.includes('SN-R30-001') && exp.csvContent.includes('SN-R30-002'));
    assert.strictEqual(mockWindow.__OMIHUB_LAST_CSV_EXPORT__, exp);

    api.openModalOrderFilter();
    assert.ok(openedModals.includes('modal-order-advanced-filter'), 'openModalOrderFilter must open modal-order-advanced-filter');

    api.printInstantOrders();
    assert.ok(openedModals.includes('modal-print-shipping-label'), 'printInstantOrders must always open modal-print-shipping-label');
  });
});
