import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { OrderService } from '../../services/app/src/modules/orders/order.service.ts';

describe('R28-F01 Order Readback, Query Filtering & Anti-Duplicate Booking', () => {
  const feJsPath = path.resolve(process.cwd(), 'apps/fe/js/orders/order-fulfillment.js');
  const indexTsPath = path.resolve(process.cwd(), 'services/app/src/index.ts');
  const feJs = fs.readFileSync(feJsPath, 'utf8');
  const indexTs = fs.readFileSync(indexTsPath, 'utf8');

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

  it('TC-R28-F01-03: singlePrepareOrder verifies shop_id, channel, tracking_number and warehouse_status transition', () => {
    assert.ok(
      feJs.includes('persistedShop && persistedShop !== String(shopId)'),
      'Must verify shop_id match in readback'
    );
    assert.ok(
      feJs.includes('persistedChannel && persistedChannel !== String(channelId)'),
      'Must verify channel match in readback'
    );
    assert.ok(
      feJs.includes('persistedTracking !== genuineTracking'),
      'Must verify exact tracking_number match'
    );
    assert.ok(
      feJs.includes('validStatusTransitions.includes(persisted.warehouse_status)'),
      'Must verify warehouse_status transition in readback'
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
});
