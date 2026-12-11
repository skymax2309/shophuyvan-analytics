import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

describe('R25 Modular Order Fulfillment & Clean Architecture (Diátaxis)', () => {
  const feHtmlPath = path.resolve(process.cwd(), 'apps/fe/dashboard.html');
  const rootHtmlPath = path.resolve(process.cwd(), 'dashboard.html');
  const moduleJsPath = path.resolve(process.cwd(), 'apps/fe/js/orders/order-fulfillment.js');
  const moduleCssPath = path.resolve(process.cwd(), 'apps/fe/css/orders/order-fulfillment.css');

  const feHtml = fs.readFileSync(feHtmlPath, 'utf8');
  const rootHtml = fs.readFileSync(rootHtmlPath, 'utf8');
  const moduleJs = fs.readFileSync(moduleJsPath, 'utf8');
  const moduleCss = fs.readFileSync(moduleCssPath, 'utf8');

  it('TC-R25-01: apps/fe/dashboard.html and root dashboard.html are byte-identical mirrors', () => {
    assert.strictEqual(feHtml, rootHtml, 'Root dashboard.html must be byte-identical to apps/fe/dashboard.html');
  });

  it('TC-R25-02: dashboard.html links modular CSS and omihub-gate-boot.js loads order-fulfillment.js post-auth', () => {
    const gateBootJs = fs.readFileSync(path.resolve(process.cwd(), 'apps/fe/js/dashboard/omihub-gate-boot.js'), 'utf8');
    assert.ok(
      feHtml.includes('<link rel="stylesheet" href="./css/orders/order-fulfillment.css"'),
      'Must link order-fulfillment.css'
    );
    assert.ok(
      gateBootJs.includes('./js/orders/order-finance-detail.js'),
      'omihub-gate-boot.js must load order finance detail after server auth'
    );
    assert.ok(
      gateBootJs.includes('./js/orders/order-fulfillment.js'),
      'omihub-gate-boot.js must load order-fulfillment.js after server auth'
    );
    assert.ok(
      gateBootJs.indexOf('./js/orders/order-finance-detail.js') < gateBootJs.indexOf('./js/orders/order-fulfillment.js'),
      'order finance detail must load before order fulfillment controller'
    );
  });

  it('TC-R25-03: dashboard.html no longer contains bulky inline fulfillment handlers', () => {
    assert.ok(
      !feHtml.includes('function executeBatchPacking()'),
      'executeBatchPacking must be in order-fulfillment.js, not inline in dashboard.html'
    );
    assert.ok(
      !feHtml.includes('function executePrintShippingLabels('),
      'executePrintShippingLabels must be in order-fulfillment.js, not inline in dashboard.html'
    );
    assert.ok(
      !feHtml.includes('function updateWatermarkPreview()'),
      'updateWatermarkPreview must be in order-fulfillment.js, not inline in dashboard.html'
    );
  });

  it('TC-R25-04: order-fulfillment.js defines canonical singlePrepareOrder with Hono contract payload', () => {
    assert.ok(moduleJs.includes('async function singlePrepareOrder(orderId, btn)'), 'Must define singlePrepareOrder');
    assert.ok(moduleJs.includes("'/api/v1/orders/arrange-shipment'"), 'Must call Hono arrange-shipment endpoint');
    assert.ok(moduleJs.includes('shopId: String(shopId)'), 'Payload must include shopId');
    assert.ok(moduleJs.includes('channelId: String(channelId)'), 'Payload must include channelId');
    assert.ok(moduleJs.includes('orderSns: [String(orderId)]'), 'Payload must include orderSns array');
  });

  it('TC-R25-05: unconnected fulfillment actions report honest status and do NOT fake client-side success', () => {
    // Print shipping labels
    assert.ok(moduleJs.includes('function executePrintShippingLabels('), 'Must define executePrintShippingLabels');
    assert.ok(
      !moduleJs.includes("o.warehouse_status = 'DA_IN_DON'"),
      'Must NOT mutate warehouse_status to DA_IN_DON on client side without server'
    );

    // Batch packing
    assert.ok(moduleJs.includes('function executeBatchPacking()'), 'Must define executeBatchPacking');
    assert.ok(
      !moduleJs.includes("o.warehouse_status = 'CHO_GIAO_HANG'"),
      'Must NOT mutate warehouse_status to CHO_GIAO_HANG without video proof'
    );
  });

  it('TC-R25-06: renderItemsInQuickView does NOT generate synthetic SKU fallback or 50000 VND prices', () => {
    assert.ok(
      !moduleJs.includes("'SKU_' + o.order_sn.slice(-8)"),
      'Must NOT generate synthetic SKU_ strings for real orders'
    );
    assert.ok(
      !moduleJs.includes('o.total_amount || 50000'),
      'Must NOT generate fabricated 50000 VND fallback price'
    );
    assert.ok(
      !moduleJs.includes("sku: 'CHUA_DONG_BO'"),
      'Must NOT generate synthetic CHUA_DONG_BO item row'
    );
  });

  it('TC-R25-07: order-fulfillment.css defines necessary drawer and watermark classes', () => {
    assert.ok(moduleCss.includes('.drawer-backdrop'), 'Must define .drawer-backdrop');
    assert.ok(moduleCss.includes('.drawer-box'), 'Must define .drawer-box');
    assert.ok(moduleCss.includes('.watermark-switch'), 'Must define .watermark-switch');
    assert.ok(moduleCss.includes('.floating-dropdown-menu'), 'Must define .floating-dropdown-menu');
  });
});
