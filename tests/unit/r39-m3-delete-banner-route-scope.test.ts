import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const FE_INV_DIR = path.resolve(process.cwd(), 'apps/fe/js/inventory');

function createHarness(getActiveView: () => string) {
  const elements = new Map<string, any>();
  const makeEl = (id: string, tagName = 'DIV') => {
    const el: any = {
      id,
      tagName,
      innerHTML: '',
      value: '',
      style: { display: 'block' },
      children: [],
      focus() { documentMock.activeElement = this; },
      appendChild(child: any) { this.children.push(child); return child; },
    };
    elements.set(id, el);
    return el;
  };

  const viewProducts = makeEl('view-product-list', 'DIV');
  const root = makeEl('inventory-dynamic-root', 'DIV');
  viewProducts.children.push(root);

  const swPanel = makeEl('view-stock-warning', 'DIV');
  swPanel.style = { display: 'none' };
  const swRoot = makeEl('stock-warning-dynamic-root', 'DIV');
  swPanel.children.push(swRoot);

  const documentMock: any = {
    readyState: 'loading',
    activeElement: null,
    body: {
      children: [],
      getAttribute(attr: string) { return attr === 'data-active-view' ? getActiveView() : null; },
      appendChild(child: any) {
        this.children.push(child);
        if (child?.id) elements.set(child.id, child);
        return child;
      },
    },
    addEventListener() {},
    createElement(tag: string) {
      return makeEl(`el-${Math.random().toString(36).slice(2, 8)}`, tag.toUpperCase());
    },
    getElementById(id: string) { return elements.get(id) || null; },
    querySelectorAll() { return []; },
  };

  const windowMock: any = {
    innerWidth: 1366,
    document: documentMock,
    localStorage: { getItem: () => 'test-jwt-token' },
    location: { href: '/dashboard#products', hash: '#products' },
    omihubLiveApi: {
      async request(method: string, url: string) {
        if (method === 'GET' && url.startsWith('/api/v1/inventory/products?')) {
          return {
            status: 200, ok: true,
            json: {
              success: true,
              data: {
                items: [{ sku: 'SKU-ZERO', product_name: 'Hết hàng', stock_quantity: 0, reserved_quantity: 0, available_stock: 0, status: 'ACTIVE' }],
                total: 1,
                tabCounts: { all: 1, active: 0, lowStock: 0, outOfStock: 1, hidden: 0 },
              },
            },
          };
        }
        if (method === 'GET' && url.startsWith('/api/v1/inventory/stock-alerts?')) {
          return {
            status: 200, ok: true,
            json: {
              success: true,
              data: {
                items: [{ masterSku: 'SKU-ZERO', productName: 'Hết hàng', physical: 0, reserved: 0, available: 0, threshold: 5, state: 'OUT_OF_STOCK' }],
                summary: { outOfStock: 1, lowStock: 0, reconciliationRequired: 0 },
                scanned: 1,
                nextCursor: null,
              },
            },
          };
        }
        if (method === 'DELETE' && url === '/api/v1/inventory/products/SKU-ZERO') {
          return { status: 200, ok: true, json: { success: true, data: { sku: 'SKU-ZERO', deleted: true } } };
        }
        return { status: 200, ok: true, json: { success: true, data: {} } };
      },
    },
    alert() {},
    addEventListener() {},
  };

  const context = vm.createContext({
    window: windowMock,
    document: documentMock,
    console,
    setTimeout,
    clearTimeout,
    URLSearchParams,
    encodeURIComponent,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Set,
    Map,
    Math,
    Date,
  });

  for (const file of ['inventory-core-state.js', 'inventory-ledger.js', 'inventory-subtabs-mobile.js', 'inventory-shop-pool-view.js', 'warehouse-inventory.js']) {
    vm.runInContext(fs.readFileSync(path.join(FE_INV_DIR, file), 'utf8'), context, { filename: file });
  }

  return { controller: windowMock.OmiHubWarehouseInventory, getRootHtml: () => root.innerHTML, swPanel, swRoot, windowMock };
}

test('TC-R39-INV-UI-29: delete banners stay single-instance across products, alerts subtab, stock-warning, and real SPA route switches', async () => {
  let activeView = 'view-product-list';
  const h = createHarness(() => activeView);

  await h.controller.init();
  await h.controller.ensureStockWarningLoaded();
  assert.equal(h.controller.getState().alerts.items.length, 1);

  // 1) Active view = products -> confirm banner, notice banner, and bulk confirm ONLY inside #r35-products-workspace-panel
  activeView = 'view-product-list';
  h.controller.requestDeleteProduct('SKU-ZERO');
  assert.ok(h.getRootHtml().includes('id="r35-sku-delete-confirm"'));
  assert.equal(h.swRoot.innerHTML.includes('id="r35-sku-delete-confirm"'), false);

  await h.controller.confirmDeleteProduct();
  assert.ok(h.getRootHtml().includes('id="r35-sku-delete-notice"'));
  assert.equal(h.swRoot.innerHTML.includes('id="r35-sku-delete-notice"'), false);

  h.controller.toggleSelect('SKU-ZERO', true);
  h.controller.requestBulkDeleteSelected();
  assert.ok(h.getRootHtml().includes('id="r35-sku-bulk-delete-confirm"'));
  assert.equal(h.swRoot.innerHTML.includes('id="r35-sku-bulk-delete-confirm"'), false);

  // 2) Real SPA switch #products -> #stock-warning via ensureStockWarningLoaded (alerts already loaded)
  activeView = 'view-stock-warning';
  h.swPanel.style.display = 'block';
  await h.controller.ensureStockWarningLoaded();
  assert.equal(h.controller.getState().deleteConfirm, null);
  assert.equal(h.controller.getState().bulkDeleteConfirm, null);
  assert.equal(h.controller.getState().deleteMsg, null);
  assert.equal(h.getRootHtml().includes('id="r35-sku-delete-confirm"'), false);
  assert.equal(h.getRootHtml().includes('id="r35-sku-delete-notice"'), false);
  assert.equal(h.getRootHtml().includes('id="r35-sku-bulk-delete-confirm"'), false);
  assert.equal(h.swRoot.innerHTML.includes('id="r35-sku-delete-confirm"'), false);
  assert.equal(h.swRoot.innerHTML.includes('id="r35-sku-delete-notice"'), false);

  // Opening delete on #stock-warning renders ONLY inside #stock-warning-dynamic-root
  h.controller.requestDeleteProduct('SKU-ZERO');
  assert.equal(h.getRootHtml().includes('id="r35-sku-delete-confirm"'), false);
  assert.ok(h.swRoot.innerHTML.includes('id="r35-sku-delete-confirm"'));

  // 3) Real SPA switch #stock-warning -> #products via ensureLoaded (_loaded already true)
  activeView = 'view-product-list';
  h.swPanel.style.display = 'none';
  h.controller.ensureLoaded();
  assert.equal(h.controller.getState().deleteConfirm, null);
  assert.equal(h.swRoot.innerHTML.includes('id="r35-sku-delete-confirm"'), false);
  assert.equal(h.getRootHtml().includes('id="r35-sku-delete-confirm"'), false);

  // 4) #products -> alerts subtab renders delete banner ONLY inside #r35-alerts-workspace-panel
  h.controller.requestDeleteProduct('SKU-ZERO');
  assert.ok(h.controller.getState().deleteConfirm);
  await h.controller.setWorkspace('alerts');
  assert.equal(h.controller.getState().deleteConfirm, null);
  assert.equal(h.controller.getState().bulkDeleteConfirm, null);
  h.controller.requestDeleteProduct('SKU-ZERO');
  assert.ok(h.getRootHtml().includes('id="r35-alerts-workspace-panel"'));
  assert.ok(h.getRootHtml().includes('id="r35-sku-delete-confirm"'));
  assert.equal(h.swRoot.innerHTML.includes('id="r35-sku-delete-confirm"'), false);
});
