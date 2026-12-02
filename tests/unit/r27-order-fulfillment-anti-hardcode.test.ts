import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

describe('R27 Order Fulfillment Anti-Hardcode & Exact-Match Readback Verification', () => {
  const moduleJsPath = path.resolve(process.cwd(), 'apps/fe/js/orders/order-fulfillment.js');
  const moduleJs = fs.readFileSync(moduleJsPath, 'utf8');

  it('TC-R27-01: renderOrdersTable eliminates hardcoded fallbacks (channel, status, warehouse_status, carrier, orderId)', () => {
    // Channel fallback check
    assert.ok(
      !moduleJs.includes("(order.channel || 'shopee')"),
      'Must NOT fall back to "shopee" when channel is missing'
    );
    assert.ok(
      !moduleJs.includes("channel || 'shopee'"),
      'Must NOT fall back to "shopee"'
    );

    // Status fallback check
    assert.ok(
      !moduleJs.includes("(order.status || 'READY_TO_SHIP')"),
      'Must NOT fall back to "READY_TO_SHIP" when status is missing'
    );

    // Warehouse status fallback check
    assert.ok(
      !moduleJs.includes("(order.warehouse_status || 'CHO_XAC_NHAN')"),
      'Must NOT fall back to "CHO_XAC_NHAN" when warehouse_status is missing'
    );

    // Carrier fallback check
    assert.ok(
      !moduleJs.includes("order.shipping_carrier || 'SPX Express'"),
      'Must NOT fall back to "SPX Express" when carrier is missing'
    );

    // Order ID synthetic fallback check
    assert.ok(
      !moduleJs.includes('`ORD-${idx + 1}`'),
      'Must NOT generate synthetic ORD-1, ORD-2 fallback IDs'
    );

    // SKU fallback check
    assert.ok(
      !moduleJs.includes("order.buyer_username || 'Sản phẩm sàn'"),
      'Must NOT fall back to "Sản phẩm sàn" or buyer_username for SKU'
    );

    // Payment method fallback check
    assert.ok(
      !moduleJs.includes("order.payment_method || 'Thanh toán trực tiếp'"),
      'Must NOT fall back to "Thanh toán trực tiếp"'
    );

    // Buyer username fallback check
    assert.ok(
      !moduleJs.includes("order.buyer_username || 'Khách hàng'"),
      'Must NOT fall back to "Khách hàng"'
    );
  });

  it('TC-R27-02: updateThermalBarcodePreview eliminates ĐVVC fallback', () => {
    assert.ok(
      !moduleJs.includes("orderWithTracking.shipping_carrier || 'ĐVVC'"),
      'Must NOT fall back to "ĐVVC" when shipping_carrier is absent'
    );
    assert.ok(
      !moduleJs.includes("'ĐVVC'"),
      'Must NOT contain hardcoded "ĐVVC" string'
    );
  });

  it('TC-R27-03: watermark modal eliminates static SPX Express, static hotline, and default message', () => {
    assert.ok(
      !moduleJs.includes("SPX Express</div>"),
      'Must NOT contain static "SPX Express" in watermark preview markup'
    );
    assert.ok(
      !moduleJs.includes("value=\"0909128999\""),
      'Must NOT contain hardcoded default hotline value "0909128999" in input'
    );
    assert.ok(
      !moduleJs.includes("0909128999'"),
      'Must NOT fall back to "0909128999"'
    );
    assert.ok(
      !moduleJs.includes("value=\"Quay video khi khui hàng\""),
      'Must NOT contain static value="Quay video khi khui hàng" in input'
    );
    assert.ok(
      moduleJs.includes('watermark-preview-platform-title'),
      'Must have dynamic platform title element in watermark preview'
    );
  });

  it('TC-R27-04: printInstantOrders eliminates hardcoded carrier names in toast', () => {
    assert.ok(
      !moduleJs.includes('(SPX Instant, Grab, Aha)'),
      'Must NOT assume carrier list (SPX Instant, Grab, Aha) in instant order toast'
    );
  });

  it('TC-R27-05: singlePrepareOrder requires exact match of D1 persisted tracking with vendor genuineTracking', () => {
    assert.ok(
      moduleJs.includes('persistedTracking === genuineTracking'),
      'Must require exact equality between D1 persisted tracking and vendor genuineTracking'
    );
    assert.ok(
      !moduleJs.includes("persisted.status === 'READY_TO_SHIP' || persisted.status === 'PROCESSED'"),
      'Must NOT consider readback successful purely because status is READY_TO_SHIP'
    );
  });

  it('TC-R27-06: singlePrepareOrder prevents false success toasts when D1 readback fails or mismatches', () => {
    assert.ok(
      moduleJs.includes('if (!readbackSuccess)'),
      'Must check if readback failed before displaying success toast'
    );
    assert.ok(
      moduleJs.includes('Chuẩn bị hàng thành công. Mã vận đơn:'),
      'Must explicitly indicate verified tracking number in success toast'
    );
  });

  it('TC-R27-07: complete click matrix functions are exposed on window', () => {
    const requiredFns = [
      'renderOrderFulfillmentToolbar',
      'getSelectedOrders',
      'singlePrepareOrder',
      'confirmBatchPrepareOrders',
      'printInstantOrders',
      'openModalPrintLabel',
      'switchPrintFilterTab',
      'executePrintShippingLabels',
      'openDrawerWatermark',
      'closeDrawerWatermark',
      'switchWatermarkPlatform',
      'selectWatermarkTemplate',
      'toggleWatermarkActive',
      'updateWatermarkPreview',
      'openModalAssignPick',
      'savePickAssignment',
      'openModalViewItems',
      'openDrawerOrderItems',
      'filterQuickViewItems',
      'renderItemsInQuickView',
      'openDrawerBatchPacking',
      'closeDrawerBatchPacking',
      'switchBatchPackMode',
      'switchBatchPackTab',
      'executeBatchPacking',
      'openModalThermalConfig',
      'updateThermalBarcodePreview',
      'executeThermalPrint',
      'toggleMoreOrderMenu',
      'selectPrepMethod',
      'switchPrepMode',
      'toggleFilterInstant',
      'applyOrderFilters',
      'renderOrdersTable',
      'updateOrderTabCounters',
      'renderOrdersAuthNotice',
      'mountOrderFulfillmentModals',
      'openSingleOrderPrint',
      'viewOrderDetail',
    ];

    for (const fn of requiredFns) {
      assert.ok(
        moduleJs.includes(`window.${fn} = ${fn};`),
        `Window must export ${fn} for complete click matrix`
      );
    }
  });

  it('TC-R27-08: singlePrepareOrder runtime simulation rejects mismatched D1 tracking without success toast', async () => {
    // Setup isolated mock window context
    const toasts: string[] = [];
    let hydrated = false;
    let buttonHtml = '📦 Chuẩn bị';
    let buttonDisabled = false;

    const mockBtn = {
      set innerHTML(val: string) { buttonHtml = val; },
      get innerHTML() { return buttonHtml; },
      set disabled(val: boolean) { buttonDisabled = val; },
      get disabled() { return buttonDisabled; },
    };

    const mockOrder = {
      order_sn: 'TEST_SN_001',
      shop_id: 'shop_test',
      channel: 'shopee',
      status: 'READY_TO_SHIP',
    };

    const mockWindow: any = {
      __OMIHUB_LIVE_STATE__: { orders: [mockOrder] },
      showToast: (msg: string) => toasts.push(msg),
      hydrateFromLiveApi: async () => { hydrated = true; },
      apiRequest: async (method: string, url: string, opts?: any) => {
        if (url === '/api/v1/orders/arrange-shipment') {
          return {
            ok: true,
            json: {
              data: {
                succeeded: [{ orderSn: 'TEST_SN_001', trackingNumber: 'GENUINE_TRACK_999' }],
                failed: [],
              },
            },
          };
        }
        if (url.includes('/api/v1/orders?order_sn=')) {
          // Return D1 state with MISMATCHED tracking
          return {
            ok: true,
            json: {
              data: [
                {
                  order_sn: 'TEST_SN_001',
                  tracking_number: 'OLD_OR_DIFFERENT_TRACK',
                  status: 'READY_TO_SHIP',
                },
              ],
            },
          };
        }
        return { ok: false };
      },
    };

    // Execute within simulated window context
    const fn = new Function('window', 'document', 'escapeHtml', `
      ${moduleJs}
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
    await singlePrepareOrder('TEST_SN_001', mockBtn);

    // Verify: must NOT have called hydrateFromLiveApi
    assert.strictEqual(hydrated, false, 'Must NOT hydrate when D1 tracking does not match');

    // Verify: must NOT have any success toast
    const hasSuccessToast = toasts.some(t => t.includes('Chuẩn bị hàng thành công'));
    assert.strictEqual(hasSuccessToast, false, 'Must NOT show success toast on D1 mismatch');

    // Verify: warning toast was issued
    const hasWarningToast = toasts.some(t => t.includes('Cảnh báo đối soát') || t.includes('không khớp') || t.includes('Không thể xác nhận'));
    assert.strictEqual(hasWarningToast, true, 'Must issue warning toast on D1 mismatch');

    // Verify: button was restored
    assert.strictEqual(mockBtn.disabled, false, 'Button must be re-enabled after mismatch');
  });

  it('TC-R27-09: singlePrepareOrder runtime simulation succeeds on exact D1 match and reloads state', async () => {
    const toasts: string[] = [];
    let hydrated = false;
    let buttonHtml = '📦 Chuẩn bị';
    let buttonDisabled = false;

    const mockBtn = {
      set innerHTML(val: string) { buttonHtml = val; },
      get innerHTML() { return buttonHtml; },
      set disabled(val: boolean) { buttonDisabled = val; },
      get disabled() { return buttonDisabled; },
    };

    const mockOrder = {
      order_sn: 'TEST_SN_MATCH',
      shop_id: 'shop_test',
      channel: 'shopee',
      status: 'READY_TO_SHIP',
    };

    const mockWindow: any = {
      __OMIHUB_LIVE_STATE__: { orders: [mockOrder] },
      showToast: (msg: string) => toasts.push(msg),
      hydrateFromLiveApi: async () => { hydrated = true; },
      apiRequest: async (method: string, url: string, opts?: any) => {
        if (url === '/api/v1/orders/arrange-shipment') {
          return {
            ok: true,
            json: {
              data: {
                succeeded: [{ orderSn: 'TEST_SN_MATCH', trackingNumber: 'GENUINE_EXACT_123' }],
                failed: [],
              },
            },
          };
        }
        if (url.includes('/api/v1/orders?order_sn=')) {
          // Return D1 state with EXACT MATCH tracking
          return {
            ok: true,
            json: {
              data: [
                {
                  order_sn: 'TEST_SN_MATCH',
                  shop_id: 'shop_test',
                  channel: 'shopee',
                  warehouse_status: 'CHO_IN_DON',
                  tracking_number: 'GENUINE_EXACT_123',
                  status: 'READY_TO_SHIP',
                },
              ],
            },
          };
        }
        return { ok: false };
      },
    };

    const fn = new Function('window', 'document', `
      ${moduleJs}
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
    await singlePrepareOrder('TEST_SN_MATCH', mockBtn);

    // Verify: must HAVE called hydrateFromLiveApi
    assert.strictEqual(hydrated, true, 'Must hydrate when D1 tracking matches exactly');

    // Verify: must have success toast
    const hasSuccessToast = toasts.some(t => t.includes('Chuẩn bị hàng thành công') && t.includes('Mã vận đơn:'));
    assert.strictEqual(hasSuccessToast, true, 'Must show success toast with D1 confirmation on exact match');

    // Verify: button is updated to completed
    assert.strictEqual(mockBtn.disabled, true, 'Button must be disabled after success');
  });
});
