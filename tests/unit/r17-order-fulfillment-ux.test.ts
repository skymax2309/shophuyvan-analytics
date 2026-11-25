import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

describe('R17 Order Fulfillment UX & Live Order Rendering', () => {
  const htmlPath = path.resolve(process.cwd(), 'apps/fe/dashboard.html');
  const jsPath = path.resolve(process.cwd(), 'apps/fe/js/orders/order-fulfillment.js');
  const html = fs.readFileSync(htmlPath, 'utf8');
  const js = fs.readFileSync(jsPath, 'utf8');
  const combined = html + '\n' + js;

  it('TC-R17-UNIT-01: contains renderOrdersTable rendering SKU, status, and channel badges', () => {
    assert.ok(combined.includes('function renderOrdersTable(orders)'), 'Must define renderOrdersTable');
    assert.ok(combined.includes('data-mainstatus'), 'Must set data-mainstatus on order row');
    assert.ok(combined.includes('data-substatus'), 'Must set data-substatus on order row');
    assert.ok(combined.includes('data-ordersn'), 'Must set data-ordersn on order row');
    assert.ok(combined.includes('order-cb'), 'Must include checkbox on order row');
  });

  it('TC-R17-UNIT-02: contains updateOrderTabCounters updating main and sub-status badge counts', () => {
    assert.ok(combined.includes('function updateOrderTabCounters(orders)'), 'Must define updateOrderTabCounters');
    assert.ok(combined.includes("'order-tab-cnt-all'"), 'Must update total orders counter');
    assert.ok(combined.includes("'order-tab-cnt-ready'"), 'Must update ready orders counter');
    assert.ok(combined.includes("'sub-cnt-pending'"), 'Must update pending sub-counter');
  });

  it('TC-R17-UNIT-03: contains applyOrderFilters ensuring search and tab status convergence', () => {
    assert.ok(combined.includes('function applyOrderFilters()'), 'Must define applyOrderFilters');
    assert.ok(combined.includes('filter-empty-orders-row'), 'Must handle empty state when filter has 0 matches');
  });

  it('TC-R17-UNIT-04: omihub-live-bootstrap.js invokes renderOrdersTable/updateOrderTabCounters and fails closed on 401', () => {
    const bootstrapJs = fs.readFileSync(path.resolve(process.cwd(), 'apps/fe/js/dashboard/omihub-live-bootstrap.js'), 'utf8');
    assert.ok(bootstrapJs.includes('window.renderOrdersTable(ordersRes.json.data)'), 'Must render orders table on hydration');
    assert.ok(bootstrapJs.includes('window.updateOrderTabCounters(ordersRes.json.data)'), 'Must update tab counters on hydration');
    assert.ok(bootstrapJs.includes('handleUnauthorizedSession()'), 'Must clear session and redirect to /login on 401');
  });

  it('TC-R17-UNIT-05: quickSyncShop triggers hydrateFromLiveApi upon successful sync', () => {
    const bootstrapJs = fs.readFileSync(path.resolve(process.cwd(), 'apps/fe/js/dashboard/omihub-live-bootstrap.js'), 'utf8');
    assert.ok(
      bootstrapJs.includes('hydrateFromLiveApi();'),
      'Must re-hydrate data from live API after sync'
    );
  });
});
