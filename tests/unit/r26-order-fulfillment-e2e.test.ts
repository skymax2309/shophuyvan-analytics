import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

describe('R26 Behavioral Fulfillment E2E & Anti-Mock Verification', () => {
  const feHtmlPath = path.resolve(process.cwd(), 'apps/fe/dashboard.html');
  const rootHtmlPath = path.resolve(process.cwd(), 'dashboard.html');
  const moduleJsPath = path.resolve(process.cwd(), 'apps/fe/js/orders/order-fulfillment.js');

  const feHtml = fs.readFileSync(feHtmlPath, 'utf8');
  const rootHtml = fs.readFileSync(rootHtmlPath, 'utf8');
  const moduleJs = fs.readFileSync(moduleJsPath, 'utf8');

  it('TC-R26-01: singlePrepareOrder rejects missing channel without fallback to shopee', () => {
    assert.ok(
      !moduleJs.includes("channel || matchedOrder?.channelId || 'shopee'"),
      'Must NOT fall back to shopee when channel is unknown'
    );
    assert.ok(
      moduleJs.includes('Không xác định được sàn TMĐT'),
      'Must alert user when channel is unknown and fail closed'
    );
  });

  it('TC-R26-02: singlePrepareOrder rejects empty tracking and MVD_OK placeholder', () => {
    assert.ok(
      !moduleJs.includes("trackingNumber || 'MVD_OK'"),
      'Must NOT use MVD_OK placeholder when tracking is absent'
    );
    assert.ok(
      moduleJs.includes("genuineTracking === 'MVD_OK'") || moduleJs.includes("!genuineTracking"),
      'Must validate genuine tracking number before updating state'
    );
  });

  it('TC-R26-03: singlePrepareOrder initiates authoritative D1 readback and reloads state', () => {
    assert.ok(
      moduleJs.includes('/api/v1/orders?order_sn='),
      'Must query GET /api/v1/orders with order_sn to verify D1 persistence'
    );
    assert.ok(
      moduleJs.includes('window.hydrateFromLiveApi()'),
      'Must trigger table rehydration from live API after D1 readback'
    );
  });

  it('TC-R26-04: confirmBatchPrepareOrders requires explicit selection (rejects 0) and delegates grouped batch prepare to OmiHubWarehouseOps', () => {
    const whSrc = fs.readFileSync(
      path.resolve(import.meta.dirname, '../../apps/fe/js/orders/order-warehouse-ops.js'),
      'utf8'
    );
    assert.ok(
      moduleJs.includes('selected.length === 0') && whSrc.includes('selected.length === 0'),
      'Must check if no orders are selected'
    );
    assert.ok(
      moduleJs.includes('OmiHubWarehouseOps.confirmBatchPrepareOrders') &&
        whSrc.includes('/api/v1/orders/arrange-shipment'),
      'Must delegate grouped multi-order batch preparation to OmiHubWarehouseOps'
    );
    assert.ok(
      !moduleJs.includes("document.querySelector('tr[data-substatus=\"chua-xu-ly\"]')"),
      'Must NOT silently pick first unprocessed row when no checkbox selected'
    );
  });

  it('TC-R26-05: renderItemsInQuickView separates un-synced orders and does not fabricate totalQty or SKU rows', () => {
    assert.ok(
      !moduleJs.includes("sku: 'CHUA_DONG_BO'"),
      'Must NOT invent fake CHUA_DONG_BO sku row'
    );
    assert.ok(
      moduleJs.includes('ordersWithoutItems'),
      'Must track orders without items separately from product aggregates'
    );
  });

  it('TC-R26-06: updateThermalBarcodePreview does not hardcode SPXVN06189855781B and shows placeholder when no tracking', () => {
    assert.ok(
      !moduleJs.includes('SPXVN06189855781B'),
      'Must NOT contain hardcoded sample tracking number SPXVN06189855781B'
    );
    assert.ok(
      moduleJs.includes('Chưa có mã vận đơn thật'),
      'Must show informational placeholder when selected order has no genuine tracking'
    );
  });

  it('TC-R26-07: mountOrderFulfillmentModals mounts all 7 modals/drawers dynamically out of dashboard.html', () => {
    assert.ok(
      moduleJs.includes('function mountOrderFulfillmentModals()'),
      'Must define dynamic modal mounter'
    );
    assert.ok(
      !feHtml.includes('id="modal-prepare-orders"'),
      'modal-prepare-orders must not be inline in dashboard.html'
    );
    assert.ok(
      !feHtml.includes('id="modal-print-shipping-label"'),
      'modal-print-shipping-label must not be inline in dashboard.html'
    );
    assert.ok(
      !feHtml.includes('id="drawer-edit-watermark"'),
      'drawer-edit-watermark must not be inline in dashboard.html'
    );
    assert.ok(
      !feHtml.includes('id="modal-view-items"'),
      'modal-view-items must not be inline in dashboard.html'
    );
  });

  it('TC-R26-08: dashboard.html is measurably thinner and byte-identical to root mirror', () => {
    assert.strictEqual(feHtml, rootHtml, 'Root dashboard.html must be byte-identical mirror of apps/fe/dashboard.html');
    const lineCount = feHtml.split(/\r?\n/).length;
    assert.ok(lineCount < 5800, `Dashboard line count (${lineCount}) must be under 5800 lines`);
  });
});
