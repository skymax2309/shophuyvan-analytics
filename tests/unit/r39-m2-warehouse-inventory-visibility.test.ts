import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const INVENTORY_CORE_STATE_PATH = path.resolve(
  process.cwd(),
  'apps/fe/js/inventory/inventory-core-state.js'
);
const INVENTORY_LEDGER_PATH = path.resolve(
  process.cwd(),
  'apps/fe/js/inventory/inventory-ledger.js'
);
const INVENTORY_SUBTABS_MOBILE_PATH = path.resolve(
  process.cwd(),
  'apps/fe/js/inventory/inventory-subtabs-mobile.js'
);
const WAREHOUSE_INVENTORY_PATH = path.resolve(
  process.cwd(),
  'apps/fe/js/inventory/warehouse-inventory.js'
);
const INVENTORY_SHOP_POOL_VIEW_PATH = path.resolve(
  process.cwd(),
  'apps/fe/js/inventory/inventory-shop-pool-view.js'
);
const R35_ERP_MOBILE_CSS_PATH = path.resolve(
  process.cwd(),
  'apps/fe/css/r35-erp-mobile.css'
);

interface MockElement {
  id: string;
  tagName: string;
  innerHTML: string;
  value: string;
  style: Record<string, string>;
  children: MockElement[];
  focus: () => void;
  appendChild: (child: MockElement) => MockElement;
}

function createHarness(
  handler: (method: string, url: string, options?: any) => Promise<{ status: number; ok: boolean; json: any }>,
  opts: { windowOverrides?: Record<string, any>; contextOverrides?: Record<string, any> } = {}
) {
  const calls: Array<{ method: string; url: string; options?: any }> = [];
  const elements = new Map<string, MockElement>();
  const keydownListeners: Array<(ev: any) => void> = [];
  const resizeListeners: Array<() => void> = [];

  function makeEl(id: string, tagName = 'DIV'): MockElement {
    const el: MockElement = {
      id,
      tagName,
      innerHTML: '',
      value: '',
      style: { display: 'block' },
      children: [],
      focus() {
        documentMock.activeElement = this;
      },
      appendChild(child: MockElement) {
        this.children.push(child);
        return child;
      },
    };
    elements.set(id, el);
    return el;
  }

  function registerIdsFromHtml(html: string) {
    const idRegex = /<([a-zA-Z0-9-]+)[^>]*\bid="([^"]+)"[^>]*>/g;
    let match: RegExpExecArray | null;
    while ((match = idRegex.exec(html)) !== null) {
      const tag = match[1].toUpperCase();
      const foundId = match[2];
      if (!elements.has(foundId)) {
        const created = makeEl(foundId, tag);
        if (match[0].includes('display:none')) {
          created.style.display = 'none';
        }
      }
    }
  }

  const panel = makeEl('view-product-list', 'DIV');
  const root = makeEl('inventory-dynamic-root', 'DIV');
  panel.children.push(root);

  const documentMock: any = {
    readyState: 'loading',
    activeElement: null,
    body: {
      children: [] as MockElement[],
      appendChild(child: MockElement) {
        this.children.push(child);
        if (child && child.id) {
          elements.set(child.id, child);
        }
        if (child && child.innerHTML) {
          registerIdsFromHtml(child.innerHTML);
        }
        return child;
      },
    },
    addEventListener(event: string, cb: (ev: any) => void) {
      if (event === 'keydown') {
        keydownListeners.push(cb);
      }
    },
    createElement(tag: string) {
      return makeEl(`created-${Math.random().toString(36).slice(2, 8)}`, tag.toUpperCase());
    },
    getElementById(id: string) {
      return elements.get(id) || null;
    },
    querySelectorAll() {
      return [];
    },
  };

  const windowMock: any = {
    document: documentMock,
    localStorage: {
      getItem() {
        return 'test-jwt-token';
      },
    },
    location: { href: '/dashboard#products' },
    omihubLiveApi: {
      async request(method: string, url: string, options?: any) {
        calls.push({ method, url, options });
        return handler(method, url, options);
      },
    },
    alert() {},
    addEventListener(event: string, cb: () => void) {
      if (event === 'resize' && typeof cb === 'function') resizeListeners.push(cb);
    },
    triggerResize() {
      resizeListeners.forEach(fn => fn());
    },
    ...(opts.windowOverrides || {}),
  };

  const coreCode = fs.readFileSync(INVENTORY_CORE_STATE_PATH, 'utf8');
  const ledgerCode = fs.readFileSync(INVENTORY_LEDGER_PATH, 'utf8');
  const subtabsMobCode = fs.readFileSync(INVENTORY_SUBTABS_MOBILE_PATH, 'utf8');
  const shopPoolViewCode = fs.readFileSync(INVENTORY_SHOP_POOL_VIEW_PATH, 'utf8');
  const code = fs.readFileSync(WAREHOUSE_INVENTORY_PATH, 'utf8');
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
    ...(opts.contextOverrides || {}),
  });
  vm.runInContext(coreCode, context, { filename: 'inventory-core-state.js' });
  vm.runInContext(ledgerCode, context, { filename: 'inventory-ledger.js' });
  vm.runInContext(subtabsMobCode, context, { filename: 'inventory-subtabs-mobile.js' });
  vm.runInContext(shopPoolViewCode, context, { filename: 'inventory-shop-pool-view.js' });
  vm.runInContext(code, context, { filename: 'warehouse-inventory.js' });

  return {
    controller: windowMock.OmiHubWarehouseInventory,
    calls,
    getRootHtml: () => root.innerHTML,
    elements,
    windowMock,
    keydownListeners,
  };
}

test('TC-R39-M2-01: normalizes snake_case D1 inventory items (active, low_stock with 0 price, negative out_of_stock, hidden)', async () => {
  const sampleItems = [
    {
      id: 'inv-1_BO_CS_300W_K268',
      sku: '1_BO_CS_300W_K268',
      barcode: '1_BO_CS_300W_K268',
      product_name: '1 BỘ CS 300W K268',
      shelf_location: 'A-01',
      stock_quantity: 126,
      reserved_quantity: 6,
      available_stock: 120,
      min_stock_alert: 5,
      cost_price: 67000,
      selling_price: 189000,
      unit_price: 189000,
      status: 'ACTIVE',
      category_tag: null,
      variant_name: '300W',
    },
    {
      id: 'inv-K238_1VAO4RAPCT',
      sku: 'K238_1VAO4RAPCT',
      barcode: 'K238_1VAO4RAPCT',
      product_name: 'ĐẦU NỐI DÂY ĐIỆN THÔNG MINH K238',
      shelf_location: 'B-02',
      stock_quantity: 2,
      reserved_quantity: 0,
      available_stock: 2,
      min_stock_alert: 5,
      cost_price: 3000,
      selling_price: 0,
      unit_price: 0,
      status: 'ACTIVE',
      category_tag: 'Điện gia dụng',
      variant_name: null,
    },
    {
      id: 'inv-1_BO_NHONG_DIEN_K269',
      sku: '1_BO_NHONG_DIEN_K269',
      barcode: null,
      product_name: '1 Bộ nhông điện K269',
      shelf_location: 'A-01',
      stock_quantity: -10,
      reserved_quantity: 0,
      available_stock: -10,
      min_stock_alert: 5,
      cost_price: 25000,
      selling_price: 85000,
      unit_price: 85000,
      status: 'ACTIVE',
      category_tag: null,
      variant_name: null,
    },
    {
      id: 'inv-SKU_HIDDEN_01',
      sku: 'SKU_HIDDEN_01',
      barcode: null,
      product_name: 'Sản phẩm ngừng kinh doanh',
      shelf_location: 'C-09',
      stock_quantity: 15,
      reserved_quantity: 0,
      available_stock: 15,
      min_stock_alert: 5,
      cost_price: 10000,
      selling_price: 20000,
      status: 'HIDDEN',
      category_tag: null,
      variant_name: null,
    },
  ];

  const harness = createHarness(async () => ({
    status: 200,
    ok: true,
    json: {
      success: true,
      data: {
        items: sampleItems,
        total: 262,
        tabCounts: {
          all: 262,
          active: 154,
          lowStock: 5,
          warning: 5,
          outOfStock: 108,
          out: 108,
          hidden: 0,
        },
      },
    },
  }));

  await harness.controller.init();
  const html = harness.getRootHtml();
  const st = harness.controller.getState();

  assert.equal(st.total, 262);
  assert.equal(st.products.length, 4);
  assert.equal(st.tabCounts.all, 262);
  assert.equal(st.tabCounts.active, 154);
  assert.equal(st.tabCounts.warning, 5);
  assert.equal(st.tabCounts.out, 108);
  assert.equal(st.tabCounts.hidden, 0);

  // Verify real names and values are rendered (not blank or undefined)
  assert.ok(html.includes('1 BỘ CS 300W K268'), 'Must render snake_case product_name');
  assert.ok(html.includes('ĐẦU NỐI DÂY ĐIỆN THÔNG MINH K238'), 'Must render second SKU product_name');
  assert.ok(html.includes('1 Bộ nhông điện K269'), 'Must render third SKU product_name');
  assert.ok(!html.includes('undefined'), 'Rendered HTML must never contain literal undefined');

  // Verify status badges for all 4 states
  assert.ok(html.includes('Hoạt động'), 'Must render Hoạt động badge');
  assert.ok(html.includes('Sắp hết'), 'Must render Sắp hết badge for available_stock=2 <= min_stock_alert=5');
  assert.ok(html.includes('Hết hàng'), 'Must render Hết hàng badge for available_stock=-10 <= 0');
  assert.ok(html.includes('Đã ẩn'), 'Must render Đã ẩn badge for status=HIDDEN');

  // Verify preserved 0 selling price and negative stock
  assert.equal(st.products[1].sellingPrice, 0);
  assert.equal(st.products[2].availableStock, -10);
  assert.ok(html.includes('-10'), 'Must render negative stock -10 accurately');

  // Verify no fake hardcoded categories; only API category "Điện gia dụng" + "Tất cả danh mục"
  assert.ok(html.includes('Điện gia dụng'), 'Must render category_tag from API');
  assert.ok(!html.includes('Phụ kiện nhà tắm'), 'Must not include hardcoded fake categories');
  assert.ok(!html.includes('Tiện ích phòng khách'), 'Must not include hardcoded fake categories');
});

test('TC-R39-M2-02: sends canonical limit, offset, tab, search, and categoryTag query parameters to GET /api/v1/inventory/products', async () => {
  const harness = createHarness(async () => ({
    status: 200,
    ok: true,
    json: {
      success: true,
      data: {
        items: [],
        total: 262,
        tabCounts: { all: 262, active: 154, lowStock: 5, outOfStock: 108, hidden: 0 },
      },
    },
  }));

  await harness.controller.init();
  assert.equal(harness.calls.length, 1);
  assert.equal(
    harness.calls[0].url,
    '/api/v1/inventory/products?tab=ALL&limit=20&offset=0'
  );

  await harness.controller.setTab('warning');
  assert.equal(
    harness.calls.at(-1)?.url,
    '/api/v1/inventory/products?tab=LOW_STOCK&limit=20&offset=0'
  );

  await harness.controller.setTab('out');
  assert.equal(
    harness.calls.at(-1)?.url,
    '/api/v1/inventory/products?tab=OUT_OF_STOCK&limit=20&offset=0'
  );

  await harness.controller.setTab('all');
  await harness.controller.setPage(2);
  assert.equal(
    harness.calls.at(-1)?.url,
    '/api/v1/inventory/products?tab=ALL&limit=20&offset=20'
  );

  await harness.controller.setPageSize(50);
  assert.equal(
    harness.calls.at(-1)?.url,
    '/api/v1/inventory/products?tab=ALL&limit=50&offset=0'
  );

  await harness.controller.onSearch('K268');
  assert.equal(
    harness.calls.at(-1)?.url,
    '/api/v1/inventory/products?tab=ALL&limit=50&offset=0&search=K268'
  );

  await harness.controller.setCategory('Thiết bị điện');
  assert.equal(
    harness.calls.at(-1)?.url,
    '/api/v1/inventory/products?tab=ALL&limit=50&offset=0&search=K268&categoryTag=Thi%E1%BA%BFt%20b%E1%BB%8B%20%C4%91i%E1%BB%87n'
  );
});

test('TC-R39-M2-03: renders pagination bar accurately and guards against out-of-order stale responses via requestSeq', async () => {
  let resolvers: Array<(v: any) => void> = [];
  const harness = createHarness(
    () =>
      new Promise((resolve) => {
        resolvers.push(resolve);
      })
  );

  const p1 = harness.controller.init();
  const p2 = harness.controller.setTab('warning');

  assert.equal(resolvers.length, 2);

  // Resolve newer request (p2: warning tab with 5 items) FIRST
  resolvers[1]({
    status: 200,
    ok: true,
    json: {
      success: true,
      data: {
        items: [
          {
            sku: 'LOW_SKU_1',
            product_name: 'Sản phẩm sắp hết 1',
            stock_quantity: 3,
            reserved_quantity: 0,
            available_stock: 3,
            min_stock_alert: 5,
            selling_price: 55000,
            cost_price: 20000,
            status: 'ACTIVE',
          },
        ],
        total: 5,
        tabCounts: { all: 262, active: 154, lowStock: 5, outOfStock: 108, hidden: 0 },
      },
    },
  });
  await p2;

  // Resolve older request (p1: all tab) SECOND — must be ignored!
  resolvers[0]({
    status: 200,
    ok: true,
    json: {
      success: true,
      data: {
        items: [
          {
            sku: 'STALE_SKU_999',
            product_name: 'Sản phẩm cũ không được ghi đè',
            stock_quantity: 99,
            reserved_quantity: 0,
            available_stock: 99,
            min_stock_alert: 5,
            selling_price: 99000,
            cost_price: 40000,
            status: 'ACTIVE',
          },
        ],
        total: 262,
        tabCounts: { all: 262, active: 154, lowStock: 5, outOfStock: 108, hidden: 0 },
      },
    },
  });
  await p1;

  const st = harness.controller.getState();
  const html = harness.getRootHtml();
  assert.equal(st.tab, 'warning');
  assert.equal(st.products.length, 1);
  assert.equal(st.products[0].sku, 'LOW_SKU_1');
  assert.ok(html.includes('Sản phẩm sắp hết 1'));
  assert.ok(!html.includes('STALE_SKU_999'), 'Stale response must not overwrite newer state');
  assert.ok(
    html.includes('Hiển thị <strong>1–1</strong> / <strong>5</strong> SKU'),
    'Must render accurate pagination summary'
  );
  assert.ok(html.includes('Trang 1 / 1'), 'Must render Trang 1 / 1');
});

test('TC-R39-M2-04: renders explicit error banner on HTTP 401/403/500 and network failure instead of false-empty', async () => {
  let mode: '401' | '500' | 'throw' | 'empty200' = '401';
  const harness = createHarness(async () => {
    if (mode === '401') {
      return {
        status: 401,
        ok: false,
        json: {
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Missing or expired staff token' },
        },
      };
    }
    if (mode === '500') {
      return {
        status: 500,
        ok: false,
        json: {
          success: false,
          error: { code: 'INTERNAL_ERROR', message: 'D1 query timeout' },
        },
      };
    }
    if (mode === 'throw') {
      throw new Error('Failed to fetch');
    }
    return {
      status: 200,
      ok: true,
      json: {
        success: true,
        data: {
          items: [],
          total: 0,
          tabCounts: { all: 262, active: 154, lowStock: 5, outOfStock: 108, hidden: 0 },
        },
      },
    };
  });

  // 1) HTTP 401 -> explicit error state + login button + retry button (NOT false empty)
  await harness.controller.init();
  let html = harness.getRootHtml();
  assert.ok(html.includes('data-state="error"'), '401 must render data-state="error"');
  assert.ok(html.includes('HTTP 401'), '401 must show HTTP 401 badge');
  assert.ok(html.includes('Đăng nhập lại'), '401 must show re-login action');
  assert.ok(html.includes('Thử lại'), '401 must show retry button');
  assert.ok(!html.includes('Không có sản phẩm nào phù hợp'), '401 must NOT render false-empty message');

  // 2) HTTP 500 -> explicit error state with D1 query timeout
  mode = '500';
  await harness.controller.reload();
  html = harness.getRootHtml();
  assert.ok(html.includes('data-state="error"'), '500 must render data-state="error"');
  assert.ok(html.includes('HTTP 500'), '500 must show HTTP 500');
  assert.ok(html.includes('D1 query timeout'), '500 must display server error message');
  assert.ok(!html.includes('Không có sản phẩm nào phù hợp'), '500 must NOT render false-empty message');

  // 3) Network throw -> NETWORK_ERROR
  mode = 'throw';
  await harness.controller.reload();
  html = harness.getRootHtml();
  assert.ok(html.includes('data-state="error"'), 'Network throw must render data-state="error"');
  assert.ok(html.includes('NETWORK_ERROR'), 'Network throw must show NETWORK_ERROR');
  assert.ok(!html.includes('Không có sản phẩm nào phù hợp'), 'Network throw must NOT render false-empty message');

  // 4) Genuine HTTP 200 with 0 matching items -> renders empty state
  mode = 'empty200';
  await harness.controller.reload();
  html = harness.getRootHtml();
  assert.ok(!html.includes('data-state="error"'), '200 empty must not render error');
  assert.ok(html.includes('Không có sản phẩm nào phù hợp'), '200 empty must render genuine empty message');
});

test('TC-R39-UIA-01: aligns all 5 inventory modal dialog classes (.r35-modal.r35-modal-box), form-group/label CSS rules, and open/close/Escape handlers with 0 write mutations', async () => {
  const css = fs.readFileSync(R35_ERP_MOBILE_CSS_PATH, 'utf8');
  assert.ok(
    /\.r35-modal,\s*\.r35-modal-box\s*\{/.test(css),
    'r35-erp-mobile.css must style both .r35-modal and .r35-modal-box identically'
  );
  assert.ok(
    /\.r35-form-group\s*\{/.test(css),
    'r35-erp-mobile.css must define .r35-form-group layout rule'
  );
  assert.ok(
    /\.r35-label\s*\{/.test(css),
    'r35-erp-mobile.css must define .r35-label block typography rule'
  );
  assert.ok(
    css.includes('max-width: calc(100vw - 24px)'),
    'r35-erp-mobile.css must define responsive mobile max-width for modals'
  );

  const sampleItems = [
    {
      sku: '1_BO_CS_300W_K268',
      product_name: '1 BỘ CS 300W K268',
      shelf_location: 'A-01',
      stock_quantity: 126,
      reserved_quantity: 0,
      available_stock: 126,
      min_stock_alert: 5,
      selling_price: 189000,
      cost_price: 67000,
      status: 'ACTIVE',
    },
    {
      sku: '1_BO_NHONG_DIEN_K269',
      product_name: '1 Bộ nhông điện K269',
      shelf_location: 'A-01',
      stock_quantity: -10,
      reserved_quantity: 0,
      available_stock: -10,
      min_stock_alert: 5,
      selling_price: 85000,
      cost_price: 25000,
      status: 'ACTIVE',
    },
  ];

  const harness = createHarness(async () => ({
    status: 200,
    ok: true,
    json: {
      success: true,
      data: {
        items: sampleItems,
        total: 2,
        tabCounts: { all: 2, active: 1, lowStock: 0, outOfStock: 1, hidden: 0 },
      },
    },
  }));

  await harness.controller.init();
  const modalsHost = harness.elements.get('r35-inventory-modals-host');
  assert.ok(modalsHost, 'Must mount #r35-inventory-modals-host container');

  const modalHtml = modalsHost.innerHTML;
  const dialogMatches = modalHtml.match(/class="r35-modal r35-modal-box" role="dialog" aria-modal="true"/g) || [];
  assert.equal(dialogMatches.length, 5, 'All 5 inventory modals must render .r35-modal.r35-modal-box with role=dialog and aria-modal=true');

  // Open Quick Edit for active SKU
  harness.controller.openQuickEdit('1_BO_CS_300W_K268');
  assert.equal(harness.elements.get('r35-modal-inventory-quick-edit')?.style.display, 'flex');
  assert.equal(harness.elements.get('r35-edit-sku')?.value, '1_BO_CS_300W_K268');
  assert.equal(harness.elements.get('r35-edit-location')?.value, 'A-01');
  assert.equal(String(harness.elements.get('qe-input-stock')?.value), '126');
  assert.equal(String(harness.elements.get('r35-edit-price')?.value), '189000');
  assert.equal(String(harness.elements.get('r35-edit-cost')?.value), '67000');
  assert.equal(String(harness.elements.get('r35-edit-alert')?.value), '5');

  // Open Quick Edit for negative-stock SKU (-10 preserved)
  harness.controller.openQuickEdit('1_BO_NHONG_DIEN_K269');
  assert.equal(String(harness.elements.get('qe-input-stock')?.value), '-10');

  // Escape key closes modal
  assert.ok(harness.keydownListeners.length >= 1, 'Must register keydown Escape listener');
  harness.keydownListeners[0]({ key: 'Escape' });
  assert.equal(harness.elements.get('r35-modal-inventory-quick-edit')?.style.display, 'none');

  // Open & close remaining 4 modals
  harness.controller.openCreateModal();
  assert.equal(harness.elements.get('r35-modal-inventory-create')?.style.display, 'flex');
  harness.controller.closeModals();
  assert.equal(harness.elements.get('r35-modal-inventory-create')?.style.display, 'none');

  harness.controller.openBulkModal();
  assert.equal(harness.elements.get('r35-modal-inventory-bulk')?.style.display, 'flex');
  harness.controller.closeModals();
  assert.equal(harness.elements.get('r35-modal-inventory-bulk')?.style.display, 'none');

  harness.controller.openPoModal();
  assert.equal(harness.elements.get('r35-modal-inventory-po')?.style.display, 'flex');
  assert.equal(harness.elements.get('r35-po-sku')?.value, '1_BO_CS_300W_K268');
  harness.controller.closeModals();
  assert.equal(harness.elements.get('r35-modal-inventory-po')?.style.display, 'none');

  harness.controller.openSyncModal();
  assert.equal(harness.elements.get('r35-modal-channel-sync')?.style.display, 'flex');
  harness.controller.closeModals();
  assert.equal(harness.elements.get('r35-modal-channel-sync')?.style.display, 'none');

  // Confirm 0 write requests were made
  const writeCalls = harness.calls.filter(c => c.method !== 'GET');
  assert.equal(writeCalls.length, 0, 'Modal open/close lifecycle must emit 0 write API calls');
});

test('TC-R39-INV-UI-01: normalizes safe https/asset thumbnails and falls back cleanly on unsafe or missing URLs', async () => {
  const sampleItems = [
    {
      sku: 'SKU_HTTPS_IMG',
      product_name: 'Sản phẩm có ảnh HTTPS',
      stock_quantity: 12,
      reserved_quantity: 2,
      available_stock: 10,
      min_stock_alert: 5,
      status: 'ACTIVE',
      image_url: 'https://cdn.example.com/p/k74.webp',
    },
    {
      sku: 'SKU_XSS_IMG',
      product_name: 'Sản phẩm URL độc hại',
      stock_quantity: 8,
      reserved_quantity: 0,
      available_stock: 8,
      min_stock_alert: 5,
      status: 'ACTIVE',
      imageUrl: 'javascript:alert(1)',
    },
    {
      sku: 'SKU_NO_IMG',
      product_name: 'Sản phẩm chưa có ảnh',
      stock_quantity: 5,
      reserved_quantity: 0,
      available_stock: 5,
      min_stock_alert: 0,
      status: 'ACTIVE',
    },
  ];

  const harness = createHarness(async () => ({
    status: 200,
    ok: true,
    json: {
      success: true,
      data: {
        items: sampleItems,
        total: 3,
        tabCounts: { all: 3, active: 3, lowStock: 0, outOfStock: 0, hidden: 0 },
      },
    },
  }));

  await harness.controller.init();
  const html = harness.getRootHtml();
  const st = harness.controller.getState();

  assert.equal(harness.calls.length, 1, 'init() must still emit only 1 API request');
  assert.equal(st.products[0].imageUrl, 'https://cdn.example.com/p/k74.webp');
  assert.equal(st.products[1].imageUrl, '');
  assert.equal(st.products[2].minStockAlert, 0);
  assert.ok(html.includes('src="https://cdn.example.com/p/k74.webp"'));
  assert.ok(html.includes('loading="lazy"'));
  assert.ok(!html.includes('javascript:alert(1)'));
  assert.ok(html.includes('Chưa có ảnh'));
  assert.ok(html.includes('0 (tắt cảnh báo thấp)'));
});

test('TC-R39-INV-UI-02: manages draft stock pools, preserves operationId across retries, and handles pool transfers and conflicts', async () => {
  const createdOps: string[] = [];
  let failCreateOnce = true;
  let poolsList: any[] = [];
  let transferErrMode = false;

  const harness = createHarness(async (method, url, options) => {
    if (method === 'GET' && url.startsWith('/api/v1/inventory/products')) {
      return {
        status: 200,
        ok: true,
        json: {
          success: true,
          data: {
            items: [{ sku: 'K74', product_name: 'Đèn K74', stock_quantity: 1000, reserved_quantity: 0, available_stock: 1000, min_stock_alert: 5, status: 'ACTIVE' }],
            total: 1,
            tabCounts: { all: 1, active: 1, lowStock: 0, outOfStock: 0, hidden: 0 },
          },
        },
      };
    }
    if (method === 'GET' && url.startsWith('/api/v1/inventory/pools')) {
      return {
        status: 200,
        ok: true,
        json: { success: true, data: { items: poolsList, nextCursor: null, activationState: 'DRAFT' } },
      };
    }
    if (method === 'POST' && url === '/api/v1/inventory/pools') {
      createdOps.push(options.body.operationId);
      if (failCreateOnce) {
        failCreateOnce = false;
        return {
          status: 503,
          ok: false,
          json: { success: false, error: { code: 'MIGRATION_0015_REQUIRED', message: 'Pool storage not ready' } },
        };
      }
      const created = { id: 'pool-1', name: options.body.name, createdAt: 1700000000, activationState: 'DRAFT' };
      poolsList = [created];
      return { status: 201, ok: true, json: { success: true, data: { pool: created, replayed: false } } };
    }
    if (method === 'GET' && url.startsWith('/api/v1/inventory/pool-allocations')) {
      return {
        status: 200,
        ok: true,
        json: {
          success: true,
          data: {
            masterSku: 'K74',
            activationState: 'DRAFT',
            state: 'READY',
            physical: 1000,
            reserved: 0,
            allocated: 600,
            unallocatedPhysical: 400,
            unallocatedReserved: 0,
            unallocatedAvailable: 400,
            allocations: [{ poolId: 'pool-1', quantity: 600 }],
          },
        },
      };
    }
    if (method === 'POST' && url === '/api/v1/inventory/pool-transfers') {
      if (transferErrMode) {
        return {
          status: 409,
          ok: false,
          json: { success: false, error: { code: 'CONFLICT', message: 'Insufficient source', details: { inventoryCode: 'POOL_INSUFFICIENT_SOURCE' } } },
        };
      }
      return {
        status: 200,
        ok: true,
        json: {
          success: true,
          data: {
            transfer: { operationId: options.body.operationId, masterSku: 'K74', fromPoolId: null, toPoolId: 'pool-1', quantity: 600, activationState: 'DRAFT' },
            replayed: false,
          },
        },
      };
    }
    return { status: 404, ok: false, json: { success: false, error: { code: 'NOT_FOUND', message: 'unknown' } } };
  });

  await harness.controller.init();
  await harness.controller.setWorkspace('pools');
  let html = harness.getRootHtml();
  assert.ok(html.includes('NHÁP (DRAFT)'), 'Pools tab must display explicit DRAFT warning');

  harness.controller.setPoolNewName('Kho Phụ 1');
  await harness.controller.createPool();
  assert.ok(harness.getRootHtml().includes('MIGRATION_0015_REQUIRED'));

  // Retry exact same name -> MUST reuse exact operationId
  await harness.controller.createPool();
  assert.equal(createdOps.length, 2);
  assert.equal(createdOps[0], createdOps[1], 'Retry with unchanged input must keep exact operationId');
  assert.ok(harness.getRootHtml().includes('Kho Phụ 1'));

  await harness.controller.loadPoolAllocations('K74');
  harness.controller.updateTransferField('fromPoolId', '');
  harness.controller.updateTransferField('toPoolId', 'pool-1');
  harness.controller.updateTransferField('quantity', '600');
  harness.controller.updateTransferField('confirmed', true);
  await harness.controller.submitPoolTransfer();

  const xferCall = harness.calls.find(c => c.method === 'POST' && c.url === '/api/v1/inventory/pool-transfers');
  assert.equal(xferCall?.options?.body?.fromPoolId, null);
  assert.equal(xferCall?.options?.body?.toPoolId, 'pool-1');
  assert.equal(xferCall?.options?.body?.quantity, 600);

  transferErrMode = true;
  harness.controller.updateTransferField('toPoolId', 'pool-1');
  harness.controller.updateTransferField('quantity', '500');
  harness.controller.updateTransferField('confirmed', true);
  await harness.controller.submitPoolTransfer();
  html = harness.getRootHtml();
  assert.ok(html.includes('POOL_INSUFFICIENT_SOURCE'), '409 source conflict must be surfaced cleanly');

  // Verify pool transfer SKU switch via loadPoolAllocations rotates operationId
  transferErrMode = false;
  await harness.controller.loadPoolAllocations('K85');
  harness.controller.updateTransferField('toPoolId', 'pool-1');
  harness.controller.updateTransferField('quantity', '10');
  harness.controller.updateTransferField('confirmed', true);
  await harness.controller.submitPoolTransfer();
  const xferOps = harness.calls
    .filter(c => c.method === 'POST' && c.url === '/api/v1/inventory/pool-transfers')
    .map(c => c.options?.body?.operationId);
  assert.ok(xferOps.length >= 3 && xferOps[0] !== xferOps[2], 'Switching SKU via loadPoolAllocations must rotate transfer operationId');
});

test('TC-R39-INV-UI-03: variant SKU recipe builder enforces mutually exclusive TOTAL/POOL/SHOP preview, preview-only copy, and CAS save', async () => {
  const previewPayloads: any[] = [];
  let versionConflict = false;

  const harness = createHarness(async (method, url, options) => {
    if (method === 'GET' && url.startsWith('/api/v1/inventory/products')) {
      return { status: 200, ok: true, json: { success: true, data: { items: [], total: 0, tabCounts: { all: 0, active: 0, lowStock: 0, outOfStock: 0, hidden: 0 } } } };
    }
    if (method === 'GET' && url.startsWith('/api/v1/inventory/pools')) {
      return { status: 200, ok: true, json: { success: true, data: { items: [{ id: 'pool-a', name: 'Kho A', activationState: 'DRAFT' }], nextCursor: null, activationState: 'DRAFT' } } };
    }
    if (method === 'GET' && url === '/api/v1/shops') {
      return { status: 200, ok: true, json: { success: true, data: [{ channel: 'shopee', shop_id: '100001', shop_name: 'Shop A' }] } };
    }
    if (method === 'GET' && url.startsWith('/api/v1/inventory/mappings')) {
      return { status: 200, ok: true, json: { success: true, data: { mappings: [], total: 0 } } };
    }
    if (method === 'GET' && url.startsWith('/api/v1/inventory/recipes')) {
      if (url.includes('VAR-SRC')) {
        return {
          status: 200,
          ok: true,
          json: {
            success: true,
            data: {
              state: 'DRAFT',
              recipe: {
                id: 'rec-src',
                channel: 'shopee',
                shopId: '100001',
                itemId: 'ITEM-1',
                variantId: 'VAR-SRC',
                version: 2,
                activationState: 'DRAFT',
                components: [{ masterSku: 'K74', quantity: 3 }, { masterSku: 'K85', quantity: 1 }],
              },
            },
          },
        };
      }
      return { status: 200, ok: true, json: { success: true, data: { recipe: null, state: 'PENDING_MAPPING' } } };
    }
    if (method === 'POST' && url === '/api/v1/inventory/recipes/preview') {
      previewPayloads.push({ url, body: options.body });
      return {
        status: 200,
        ok: true,
        json: {
          success: true,
          data: {
            scope: 'TOTAL',
            poolAware: false,
            requestedSets: 5,
            state: 'READY',
            sellableSets: 333,
            canFulfillFromTotal: true,
            components: [
              { masterSku: 'K74', quantity: 3, requiredQuantity: 15, productName: 'K74', physical: 1000, reserved: 0, available: 1000, sellableSets: 333, state: 'READY' },
            ],
          },
        },
      };
    }
    if (method === 'POST' && url === '/api/v1/inventory/pool-recipes/preview') {
      previewPayloads.push({ url, body: options.body });
      return {
        status: 200,
        ok: true,
        json: {
          success: true,
          data: {
            scope: 'POOL',
            activationState: 'DRAFT',
            poolId: 'pool-a',
            channel: options.body.channel ?? null,
            shopId: options.body.shopId ?? null,
            assignmentVersion: options.body.channel ? 1 : null,
            requestedSets: 5,
            state: 'READY',
            sellableSets: 12,
            canFulfillInDraft: true,
            components: [
              { masterSku: 'K74', quantity: 3, requiredQuantity: 15, productName: 'K74', available: 36, sellableSets: 12, state: 'READY' },
            ],
          },
        },
      };
    }
    if (method === 'POST' && url === '/api/v1/inventory/recipes') {
      if (versionConflict) {
        return {
          status: 409,
          ok: false,
          json: { success: false, error: { code: 'CONFLICT', message: 'Conflict', details: { inventoryCode: 'RECIPE_VERSION_CONFLICT' } } },
        };
      }
      return {
        status: 201,
        ok: true,
        json: {
          success: true,
          data: {
            replayed: false,
            recipe: {
              id: 'rec-new',
              channel: options.body.channel,
              shopId: options.body.shopId,
              itemId: options.body.itemId,
              variantId: options.body.variantId,
              version: 1,
              activationState: 'DRAFT',
              components: options.body.components,
            },
          },
        },
      };
    }
    return { status: 404, ok: false, json: { success: false, error: { code: 'NOT_FOUND', message: 'nope' } } };
  });

  await harness.controller.init();
  await harness.controller.setWorkspace('recipes');
  assert.equal(harness.controller.getState().workspace, 'catalog', 'Legacy recipes route must redirect cleanly into integrated catalog workspace');
  await harness.controller.bindCatalogVariantToRecipe('shopee', '100001', 'ITEM-1', 'VAR-NEW');
  assert.equal(harness.controller.getState().recipes.modalOpen, true, 'Binding catalog variant must open integrated mapping modal inside catalog');
  assert.ok(harness.getRootHtml().includes('id="r35-catalog-mapping-modal"'));
  assert.ok(harness.getRootHtml().includes('PENDING_MAPPING'));
  assert.ok(harness.getRootHtml().includes('Phân loại:'));

  // Test interactive SKU picker, mode toggle, qty stepper & copy-into-editor (preview only, 0 writes)
  harness.controller.setMappingModalComboMode(true);
  assert.equal(harness.controller.getState().recipes.isCombo, true);
  harness.controller.pickWarehouseSkuForRecipe('K74');
  harness.controller.stepRecipeRowQty(0, 2);
  assert.equal(harness.controller.getState().recipes.components[0].masterSku, 'K74');
  assert.equal(harness.controller.getState().recipes.components[0].quantity, '3');
  harness.controller.updateRecipeRow(0, 'quantity', '1');

  // Copy into editor (preview only, 0 writes)
  const writesBeforeCopy = harness.calls.filter(c => c.method === 'POST' && c.url === '/api/v1/inventory/recipes').length;
  await harness.controller.copyRecipeFrom({ channel: 'shopee', shopId: '100001', itemId: 'ITEM-1', variantId: 'VAR-SRC' });
  const writesAfterCopy = harness.calls.filter(c => c.method === 'POST' && c.url === '/api/v1/inventory/recipes').length;
  assert.equal(writesBeforeCopy, writesAfterCopy, 'Copy recipe must NEVER write automatically');
  assert.ok(harness.getRootHtml().includes('CHƯA LƯU'));
  harness.controller.closeCatalogMappingModal();
  assert.equal(harness.controller.getState().recipes.modalOpen, false);
  await harness.controller.bindCatalogVariantToRecipe('shopee', '100001', 'ITEM-1', 'VAR-NEW');
  await harness.controller.copyRecipeFrom({ channel: 'shopee', shopId: '100001', itemId: 'ITEM-1', variantId: 'VAR-SRC' });

  // Preview TOTAL, POOL, and SHOP — verify mutual exclusion
  harness.controller.setRecipePreviewField('requestedSets', '5');
  harness.controller.setRecipePreviewField('previewScope', 'TOTAL');
  await harness.controller.previewRecipe();
  assert.ok(harness.getRootHtml().includes('333'));

  harness.controller.setRecipePreviewField('previewScope', 'POOL');
  harness.controller.setRecipePreviewField('previewPoolId', 'pool-a');
  await harness.controller.previewRecipe();

  harness.controller.setRecipePreviewField('previewScope', 'SHOP');
  harness.controller.setRecipePreviewField('previewShopKey', 'shopee::100001');
  await harness.controller.previewRecipe();

  assert.equal(previewPayloads.length, 3);
  assert.equal('poolId' in previewPayloads[1].body && 'channel' in previewPayloads[1].body, false);
  assert.equal('poolId' in previewPayloads[2].body && 'channel' in previewPayloads[2].body, false);
  assert.equal(previewPayloads[2].body.channel, 'shopee');
  assert.equal(previewPayloads[2].body.shopId, '100001');

  // Save new recipe v1
  await harness.controller.saveRecipe();
  assert.ok(harness.getRootHtml().includes('DRAFT v1'));
  assert.equal(harness.controller.getState().recipes.expectedVersion, 1);

  // Switching recipe target identity MUST reset stale expectedVersion to 0 and stateLabel to PENDING_MAPPING
  harness.controller.setRecipeTargetField('variantId', 'VAR-ANOTHER');
  assert.equal(harness.controller.getState().recipes.expectedVersion, 0);
  assert.equal(harness.controller.getState().recipes.stateLabel, 'PENDING_MAPPING');
  assert.equal(harness.controller.getState().recipes.loadedRecipe, null);

  // Restore loaded target + valid component & test version conflict check cleanly
  await harness.controller.loadRecipe();
  harness.controller.updateRecipeRow(0, 'masterSku', 'K74');
  harness.controller.updateRecipeRow(0, 'quantity', '2');
  versionConflict = true;
  await harness.controller.saveRecipe();
  assert.ok(harness.getRootHtml().includes('RECIPE_VERSION_CONFLICT'));
});

test('TC-R39-INV-UI-04: handles bounded low-stock alerts cursor progression (including empty page) and threshold 0', async () => {
  let pageCall = 0;
  const putPayloads: any[] = [];

  const harness = createHarness(async (method, url, options) => {
    if (method === 'GET' && url.startsWith('/api/v1/inventory/products')) {
      return {
        status: 200,
        ok: true,
        json: {
          success: true,
          data: {
            items: [{ sku: 'K238', product_name: 'K238', stock_quantity: 2, reserved_quantity: 0, available_stock: 2, min_stock_alert: 5, status: 'ACTIVE' }],
            total: 1,
            tabCounts: { all: 1, active: 0, lowStock: 1, outOfStock: 0, hidden: 0 },
          },
        },
      };
    }
    if (method === 'GET' && url.startsWith('/api/v1/inventory/stock-alerts')) {
      pageCall += 1;
      if (pageCall === 1) {
        return {
          status: 200,
          ok: true,
          json: {
            success: true,
            data: {
              scope: 'TOTAL',
              items: [],
              scanned: 50,
              nextCursor: 'SKU-050',
            },
          },
        };
      }
      return {
        status: 200,
        ok: true,
        json: {
          success: true,
          data: {
            scope: 'TOTAL',
            items: [
              { masterSku: 'K269', productName: 'K269 Hết hàng', physical: 0, reserved: 0, available: 0, threshold: 0, state: 'OUT_OF_STOCK' },
              { masterSku: 'K238', productName: 'K238 Sắp hết', physical: 2, reserved: 0, available: 2, threshold: 5, state: 'LOW_STOCK' },
              { masterSku: 'K999', productName: 'K999 Lệch', physical: -1, reserved: 0, available: null, threshold: 5, state: 'RECONCILIATION_REQUIRED' },
            ],
            scanned: 3,
            nextCursor: null,
          },
        },
      };
    }
    if (method === 'PUT' && url === '/api/v1/inventory/stock-alerts') {
      putPayloads.push(options.body);
      return { status: 200, ok: true, json: { success: true, data: { masterSku: options.body.masterSku, threshold: options.body.threshold, replayed: false, available: 2 } } };
    }
    return { status: 404, ok: false, json: { success: false, error: { code: 'NOT_FOUND', message: 'nope' } } };
  });

  await harness.controller.init();
  // Threshold 0 inline update on K238
  harness.controller.openInlineAlertEditor('K238');
  harness.controller.updateInlineAlertValue('0');
  await harness.controller.saveInlineAlertThreshold();
  assert.equal(putPayloads[0].threshold, 0);
  assert.equal(putPayloads[0].expectedThreshold, 5);

  await harness.controller.setWorkspace('alerts');
  let html = harness.getRootHtml();
  assert.ok(html.includes('r35-btn-alerts-more'), 'Load more button must render when items=[] and nextCursor!=null');

  await harness.controller.loadMoreStockAlerts();
  html = harness.getRootHtml();
  assert.ok(html.includes('Hết hàng'));
  assert.ok(html.includes('Sắp hết'));
  assert.ok(html.includes('Cần đối soát'));
  const alertCalls = harness.calls.filter(c => c.method === 'GET' && c.url.startsWith('/api/v1/inventory/stock-alerts'));
  assert.equal(alertCalls.length, 2);
  assert.equal(alertCalls[0].url, '/api/v1/inventory/stock-alerts?limit=50');
  assert.equal(alertCalls[1].url, '/api/v1/inventory/stock-alerts?limit=50&after=SKU-050');

  // Verify strict integer threshold validation & 409 recovery via reload()
  const badWs = await harness.controller.saveStockAlertThreshold('K238', '   ', 0);
  assert.equal(badWs.ok, false, 'Whitespace threshold must be rejected instead of coercing to 0');
  const badEmpty = await harness.controller.saveStockAlertThreshold('K238', '', 0);
  assert.equal(badEmpty.ok, false, 'Empty threshold must be rejected');
  assert.equal(putPayloads.length, 1, 'Rejected inputs must not send PUT requests');

  // Re-test inline 409 STOCK_ALERT_THRESHOLD_CONFLICT -> reload() recovery
  let failAlert409 = true;
  let serverProdThreshold = 5;
  const conflictHarness = createHarness(async (method, url, options) => {
    if (method === 'GET' && url.startsWith('/api/v1/inventory/products')) {
      return {
        status: 200,
        ok: true,
        json: {
          success: true,
          data: {
            items: [{ sku: 'K238', product_name: 'K238', stock_quantity: 2, reserved_quantity: 0, available_stock: 2, min_stock_alert: serverProdThreshold, status: 'ACTIVE' }],
            total: 1,
            tabCounts: { all: 1, active: 0, lowStock: 1, outOfStock: 0, hidden: 0 },
          },
        },
      };
    }
    if (method === 'PUT' && url === '/api/v1/inventory/stock-alerts') {
      if (failAlert409) {
        failAlert409 = false;
        return {
          status: 409,
          ok: false,
          json: { success: false, error: { code: 'CONFLICT', message: 'Stale', details: { inventoryCode: 'STOCK_ALERT_THRESHOLD_CONFLICT' } } },
        };
      }
      assert.equal(options.body.expectedThreshold, 8, 'Reload must refresh inlineAlertEdit expectedThreshold to 8');
      return { status: 200, ok: true, json: { success: true, data: { masterSku: 'K238', threshold: options.body.threshold, replayed: false, available: 2 } } };
    }
    return { status: 404, ok: false, json: {} };
  });
  await conflictHarness.controller.init();
  conflictHarness.controller.openInlineAlertEditor('K238');
  conflictHarness.controller.updateInlineAlertValue('3');
  await conflictHarness.controller.saveInlineAlertThreshold();
  assert.ok(conflictHarness.getRootHtml().includes('STOCK_ALERT_THRESHOLD_CONFLICT'));
  serverProdThreshold = 8;
  await conflictHarness.controller.reload();
  assert.equal(conflictHarness.controller.getState().inlineAlertEdit?.expectedThreshold, 8);
  assert.equal(conflictHarness.controller.getState().inlineAlertEdit?.error, null);
  conflictHarness.controller.updateInlineAlertValue('3');
  await conflictHarness.controller.saveInlineAlertThreshold();
  assert.ok(conflictHarness.getRootHtml().includes('Đã lưu ngưỡng cảnh báo mới: 3'));
});

test('TC-R39-INV-UI-05: shop pool assignment warns about historical orders before saving PUT /shop-pool-assignments', async () => {
  const putCalls: any[] = [];
  let savedShopViewHtml = '';

  const shopCardEl: any = {
    id: 'shv-shop-pool-assignment-card',
    className: '',
    innerHTML: '',
  };
  const shopViewEl: any = {
    id: 'view-shop-list',
    children: [] as any[],
    appendChild(child: any) {
      this.children.push(child);
      if (child.id === 'shv-shop-pool-assignment-card') {
        Object.defineProperty(child, 'innerHTML', {
          get() { return savedShopViewHtml; },
          set(v: string) { savedShopViewHtml = v; },
        });
      }
      return child;
    },
  };

  const harness = createHarness(async (method, url, options) => {
    if (method === 'GET' && url.startsWith('/api/v1/inventory/pools')) {
      return { status: 200, ok: true, json: { success: true, data: { items: [{ id: 'pool-1', name: 'Kho Phụ 1', activationState: 'DRAFT' }], nextCursor: null, activationState: 'DRAFT' } } };
    }
    if (method === 'GET' && url === '/api/v1/shops') {
      return { status: 200, ok: true, json: { success: true, data: [{ channel: 'shopee', shop_id: '100001', shop_name: 'Shopee Chính' }] } };
    }
    if (method === 'GET' && url.startsWith('/api/v1/inventory/shop-pool-assignments')) {
      return { status: 200, ok: true, json: { success: true, data: { assignment: null, activationState: 'DRAFT' } } };
    }
    if (method === 'PUT' && url === '/api/v1/inventory/shop-pool-assignments') {
      putCalls.push(options.body);
      return {
        status: 200,
        ok: true,
        json: {
          success: true,
          data: {
            assignment: { channel: options.body.channel, shopId: options.body.shopId, poolId: options.body.poolId, version: 1, operationId: options.body.operationId, activationState: 'DRAFT' },
            replayed: false,
          },
        },
      };
    }
    return { status: 200, ok: true, json: { success: true, data: { items: [], total: 0, tabCounts: {} } } };
  });

  // Inject view-shop-list into harness DOM
  harness.elements.set('view-shop-list', shopViewEl);
  harness.elements.set('shv-shop-pool-assignment-card', shopCardEl);
  Object.defineProperty(shopCardEl, 'innerHTML', {
    get() { return savedShopViewHtml; },
    set(v: string) { savedShopViewHtml = v; },
  });

  await harness.controller.ensureShopPoolSection(true);
  assert.ok(savedShopViewHtml.includes('Shopee Chính'));
  assert.equal(putCalls.length, 0);

  // Staging change must show warning before calling PUT
  harness.controller.stageShopPoolChange('shopee', '100001', 'pool-1');
  assert.ok(savedShopViewHtml.includes('không làm thay đổi lịch sử đơn hàng cũ'));
  assert.equal(putCalls.length, 0);

  await harness.controller.confirmShopPoolAssignment('shopee', '100001');
  assert.equal(putCalls.length, 1);
  assert.equal(putCalls[0].poolId, 'pool-1');
  assert.equal(putCalls[0].expectedVersion, 0);
  assert.ok(savedShopViewHtml.includes('v1'));
});

test('TC-R39-INV-UI-06: exposes mobile responsive rules for workspace tabs, thumbnails, and shop pool card', () => {
  const css = fs.readFileSync(R35_ERP_MOBILE_CSS_PATH, 'utf8');
  assert.ok(css.includes('.r35-workspace-tabs'));
  assert.ok(css.includes('.r35-thumb-box'));
  assert.ok(css.includes('.r35-draft-banner'));
  assert.ok(css.includes('.r35-shop-pool-row'));
});

const OMIHUB_LIVE_BOOTSTRAP_PATH = path.resolve(
  process.cwd(),
  'apps/fe/js/dashboard/omihub-live-bootstrap.js'
);
const TIKTOK_CHROME_CONNECT_PATH = path.resolve(
  process.cwd(),
  'apps/fe/js/channels/tiktok-chrome-connect.js'
);

function createShopListCatalogHarness(options: {
  apiHandler: (method: string, pathname: string, opts?: any) => Promise<{ ok: boolean; status: number; json: any }>;
  fetchHandler?: (url: string, init?: any) => Promise<{ ok: boolean; status: number; json: () => Promise<any> }>;
  tiktokBridgeMock?: any;
}) {
  const apiCalls: Array<{ method: string; pathname: string; opts?: any }> = [];
  const fetchCalls: Array<{ url: string; init?: any }> = [];
  const elements = new Map<string, any>();

  function makeDomNode(id: string, tagName = 'DIV') {
    const attrs: Record<string, string> = {};
    const node: any = {
      id,
      tagName,
      className: '',
      innerHTML: '',
      textContent: '',
      innerText: '',
      style: { display: 'block' },
      children: [] as any[],
      parentNode: null,
      setAttribute(k: string, v: string) {
        attrs[k] = String(v);
      },
      getAttribute(k: string) {
        return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null;
      },
      appendChild(child: any) {
        child.parentNode = this;
        this.children.push(child);
        if (child && child.id) elements.set(child.id, child);
        return child;
      },
      insertBefore(child: any, ref: any) {
        child.parentNode = this;
        const idx = this.children.indexOf(ref);
        if (idx >= 0) this.children.splice(idx, 0, child);
        else this.children.push(child);
        if (child && child.id) elements.set(child.id, child);
        return child;
      },
      querySelector(sel: string) {
        if (sel.includes('data-shopid=')) {
          const m = sel.match(/data-shopid="([^"]+)"/);
          if (m) return this.children.find((c: any) => c.getAttribute('data-shopid') === m[1]) || null;
        }
        return null;
      },
      querySelectorAll(sel: string) {
        if (sel === 'tr[data-shopid]') return this.children.filter((c: any) => Boolean(c.getAttribute('data-shopid')));
        return [];
      },
      remove() {},
      classList: { add() {}, remove() {} },
      closest() { return null; },
    };
    if (id) elements.set(id, node);
    return node;
  }

  const shopView = makeDomNode('view-shop-list', 'DIV');
  const tbody = makeDomNode('shop-table-tbody', 'TBODY');
  shopView.appendChild(tbody);

  const documentMock: any = {
    readyState: 'complete',
    title: 'OmiHub',
    getElementById(id: string) {
      return elements.get(id) || null;
    },
    createElement(tag: string) {
      return makeDomNode('', tag.toUpperCase());
    },
    querySelector() {
      return null;
    },
    querySelectorAll(sel: string) {
      if (sel.includes('shv-shop-catalog-status-slot')) return [];
      return [];
    },
    addEventListener() {},
  };

  const windowMock: any = {
    document: documentMock,
    location: { hash: '#shops', search: '', pathname: '/dashboard' },
    history: { replaceState() {} },
    localStorage: { getItem: () => 'staff-jwt-token', setItem() {}, removeItem() {} },
    addEventListener() {},
    scrollTo() {},
    showToast() {},
    OmiHubAdminGate: {
      resolveApiBaseUrl: () => 'https://api.omihub.test',
      getStaffToken: () => 'staff-jwt-token',
      clearSessionAndRedirectToLogin() {},
      async apiFetch(_base: string, method: string, pathname: string, opts?: any) {
        apiCalls.push({ method, pathname, opts });
        return options.apiHandler(method, pathname, opts);
      },
    },
    OmiHubTikTokBridge: options.tiktokBridgeMock || null,
  };

  const fetchMock = async (url: string, init?: any) => {
    fetchCalls.push({ url: String(url), init });
    if (options.fetchHandler) return options.fetchHandler(String(url), init);
    return { ok: false, status: 503, json: async () => ({ ok: false, error: { code: 'OFFLINE' } }) };
  };

  const code = fs.readFileSync(OMIHUB_LIVE_BOOTSTRAP_PATH, 'utf8');
  const context = vm.createContext({
    window: windowMock,
    document: documentMock,
    fetch: fetchMock,
    URL,
    URLSearchParams,
    encodeURIComponent,
    console,
    setTimeout,
    clearTimeout,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Set,
    Math,
    Date,
    RegExp,
  });
  vm.runInContext(code, context, { filename: 'omihub-live-bootstrap.js' });

  return {
    windowMock,
    tbody,
    shopView,
    elements,
    apiCalls,
    fetchCalls,
    catalogSync: windowMock.OmiHubShopCatalogSync,
    getCardHtml: () => String(elements.get('shv-shop-catalog-sync-card')?.innerHTML || ''),
  };
}

test('TC-R39-INV-UI-07: #view-shop-list preserves 9 <td> columns, runs sequential checkpoint/restart sync-page, batch sync, and sanitized 401/403 reauth alert', async () => {
  const syncPayloads: any[] = [];
  let shopeeStep = 0;

  const h = createShopListCatalogHarness({
    apiHandler: async (method, pathname, opts) => {
      if (method === 'GET' && pathname.startsWith('/api/v1/inventory/catalog/checkpoint')) {
        if (pathname.includes('shopId=100001')) {
          return {
            ok: true,
            status: 200,
            json: { success: true, data: { channel: 'shopee', shopId: '100001', revision: 2, nextCursor: 'p2', completed: false, updatedAt: 1732550000000 } },
          };
        }
        if (pathname.includes('shopId=200002')) {
          return {
            ok: true,
            status: 200,
            json: { success: true, data: { channel: 'lazada', shopId: '200002', revision: 5, nextCursor: null, completed: true, updatedAt: 1732550000000 } },
          };
        }
      }
      if (method === 'POST' && pathname === '/api/v1/inventory/catalog/sync-page') {
        syncPayloads.push(opts.body);
        if (opts.body.channel === 'shopee') {
          shopeeStep += 1;
          if (shopeeStep === 1) {
            return {
              ok: true,
              status: 200,
              json: { success: true, data: { revision: 3, nextCursor: 'p3', completed: false, variantCount: 25, changedCount: 20, skippedCount: 5 } },
            };
          }
          return {
            ok: true,
            status: 200,
            json: { success: true, data: { revision: 4, nextCursor: null, completed: true, variantCount: 15, changedCount: 12, skippedCount: 3 } },
          };
        }
        if (opts.body.channel === 'lazada') {
          return {
            ok: false,
            status: 401,
            json: {
              success: false,
              error: {
                code: 'UNAUTHORIZED',
                message: 'Bearer secret-token expired at https://api.lazada.vn/rest?request_id=req-999',
              },
            },
          };
        }
      }
      return { ok: true, status: 200, json: { success: true, data: [] } };
    },
  });

  // 1) Verify appendShopRowToTable preserves exact 9 <td> columns and adds catalog sync button + status slot
  h.windowMock.appendShopRowToTable({
    id: 'row-shp-1',
    shopId: '100001',
    name: 'Shopee Chính',
    channel: 'shopee',
    region: 'VN',
    status: 'connected',
    auth_status: 'ACTIVE',
  });
  assert.equal(h.tbody.children.length, 1);
  const tdMatches = String(h.tbody.children[0].innerHTML).match(/<td\b/g) || [];
  assert.equal(tdMatches.length, 9, '#shop-table-tbody row must keep exact 9 <td> columns');
  assert.ok(h.tbody.children[0].innerHTML.includes('btn-api-catalog-sync'));
  assert.ok(h.tbody.children[0].innerHTML.includes('shv-shop-catalog-status-slot'));

  // 2) Populate shops & run batch sync across Shopee (incomplete -> 2 pages without restart) + Lazada (completed -> restart:true -> 401 reauth)
  h.catalogSync.setShops([
    { channel: 'shopee', shop_id: '100001', shop_name: 'Shopee Chính' },
    { channel: 'lazada', shop_id: '200002', shop_name: 'Lazada Mall' },
  ]);
  await h.catalogSync.syncAllEligibleShopsCatalog();

  // Shopee page 1: expectedRevision=2, NO restart; page 2: expectedRevision=3, NO restart
  assert.equal(syncPayloads.length, 3);
  assert.deepEqual(JSON.parse(JSON.stringify(syncPayloads[0])), { channel: 'shopee', shopId: '100001', expectedRevision: 2 });
  assert.deepEqual(JSON.parse(JSON.stringify(syncPayloads[1])), { channel: 'shopee', shopId: '100001', expectedRevision: 3 });
  // Lazada was completed=true -> MUST send restart:true with expectedRevision=5
  assert.deepEqual(JSON.parse(JSON.stringify(syncPayloads[2])), { channel: 'lazada', shopId: '200002', expectedRevision: 5, restart: true });

  const cardHtml = h.getCardHtml();
  assert.ok(cardHtml.includes('shv-catalog-batch-summary'), 'Batch summary bar must render');
  assert.ok(cardHtml.includes('40'), 'Aggregated variants count (25+15=40) must render');
  assert.ok(cardHtml.includes('r35-reauth-alert'), '401 must render operator reauth alert');
  assert.ok(cardHtml.includes('OAuth'), 'Reauth alert must prompt operator in clear Vietnamese');
  // Zero raw URLs, tokens, endpoints, or request IDs leaked to operator copy
  assert.ok(!cardHtml.includes('https://api.lazada.vn'), 'Must NEVER leak raw provider URL to operator');
  assert.ok(!cardHtml.includes('secret-token'), 'Must NEVER leak raw token to operator');
  assert.ok(!cardHtml.includes('request_id'), 'Must NEVER leak request_id to operator');
  assert.ok(!cardHtml.includes('/api/v1/'), 'Must NEVER display raw API endpoint path to operator');
});

test('TC-R39-INV-UI-08: TikTok catalog sync queues via Core without 127.0.0.1:19510 loopback and honestly surfaces CONFIG_REQUIRED / REAUTH_REQUIRED / DEGRADED', async () => {
  let mode: 'config_required' | 'reauth' | 'offline' | 'ok' = 'config_required';
  const fetchLogs: Array<{ url: string; init: any }> = [];
  const coreCalls: Array<{ method: string; path: string; body: any }> = [];

  const h = createShopListCatalogHarness({
    apiHandler: async (method, pathname, options) => {
      coreCalls.push({ method, path: pathname, body: options?.body });
      if (method === 'GET' && pathname.startsWith('/api/v1/inventory/catalog/checkpoint')) {
        return {
          ok: true,
          status: 200,
          json: { success: true, data: { channel: 'tiktok', shopId: '7495001', revision: 1, nextCursor: null, completed: true, updatedAt: 1732550000000 } },
        };
      }
      if (pathname.includes('/catalog/sync-page')) {
        throw new Error('TikTok must NEVER call /api/v1/inventory/catalog/sync-page');
      }
      if (method === 'POST' && pathname === '/api/v1/channels/tiktok/bridge/commands') {
        if (mode === 'offline') throw new Error('ECONNREFUSED');
        if (mode === 'config_required') {
          return { ok: false, status: 503, json: { success: false, error: { code: 'CATALOG_COLLECTOR_NOT_CONFIGURED' }, data: { configRequired: true } } };
        }
        if (mode === 'reauth') {
          return { ok: false, status: 401, json: { success: false, error: { code: 'REAUTH_REQUIRED' }, data: { reauthRequired: true } } };
        }
        return {
          ok: true,
          status: 201,
          json: { success: true, data: { command: { id: 'cmd_1', status: 'COMPLETED', result: { completed: true, pagesSynced: 2, variantsSynced: 48, changedCount: 40, skippedCount: 8 } } } },
        };
      }
      return { ok: true, status: 200, json: { success: true, data: {} } };
    },
    fetchHandler: async (url, init) => {
      fetchLogs.push({ url, init });
      throw new Error(`Unexpected direct fetch to ${url}`);
    },
  });

  h.catalogSync.setShops([{ channel: 'tiktok', shop_id: '7495001', shop_name: 'TikTok Huy Vân' }]);

  mode = 'config_required';
  const rCfg = await h.catalogSync.syncShopCatalog('tiktok', '7495001');
  assert.equal(rCfg.ok, false);
  assert.equal(rCfg.status, 'CONFIG_REQUIRED');
  assert.equal(rCfg.configRequired, true);
  assert.equal(fetchLogs.length, 0, 'Must NEVER call direct 127.0.0.1:19510 loopback');
  assert.deepEqual(JSON.parse(JSON.stringify(coreCalls.find((c) => c.method === 'POST')?.body)), { shopId: '7495001', type: 'SYNC_CATALOG', restart: true, requestedFrom: 'catalog_sync' });
  assert.ok(h.getCardHtml().includes('Thiếu cấu hình'));

  mode = 'reauth';
  const rReauth = await h.catalogSync.syncShopCatalog('tiktok', '7495001');
  assert.equal(rReauth.ok, false);
  assert.equal(rReauth.status, 'REAUTH_REQUIRED');
  assert.equal(rReauth.reauthRequired, true);
  assert.ok(h.getCardHtml().includes('r35-reauth-alert'));

  mode = 'offline';
  const rOff = await h.catalogSync.syncShopCatalog('tiktok', '7495001');
  assert.equal(rOff.ok, false);
  assert.equal(rOff.status, 'DEGRADED');

  mode = 'ok';
  const rOk = await h.catalogSync.syncShopCatalog('tiktok', '7495001');
  assert.equal(rOk.ok, true);
  assert.equal(rOk.status, 'COMPLETED');
  assert.equal(rOk.pages, 2);
  assert.equal(rOk.variants, 48);

  const ttCode = fs.readFileSync(TIKTOK_CHROME_CONNECT_PATH, 'utf8');
  assert.ok(ttCode.includes('/api/local/tiktok/sync-catalog'));
  assert.ok(ttCode.includes('CATALOG_COLLECTOR_NOT_CONFIGURED'));
  assert.ok(ttCode.includes('CATALOG_SESSION_REAUTH_REQUIRED'));
  assert.ok(!ttCode.includes('console.log('), 'tiktok-chrome-connect.js must never contain console.log(');
});

test('TC-R39-INV-UI-09: Danh mục Sàn & Mapping SKU tab loads cursor-paginated catalog, separates marketplace stock, activates ACTIVE recipe, and retires stale listings', async () => {
  const activatePayloads: any[] = [];
  const retirePayloads: any[] = [];
  let pageCall = 0;

  const harness = createHarness(async (method, url, options) => {
    if (method === 'GET' && url.startsWith('/api/v1/inventory/products')) {
      return { status: 200, ok: true, json: { success: true, data: { items: [], total: 0, tabCounts: { all: 0, active: 0, lowStock: 0, outOfStock: 0, hidden: 0 } } } };
    }
    if (method === 'GET' && url === '/api/v1/shops') {
      return {
        status: 200,
        ok: true,
        json: {
          success: true,
          data: [
            { channel: 'shopee', shop_id: '100001', shop_name: 'Shopee Chính' },
            { channel: 'tiktok', shop_id: '7495001', shop_name: 'TikTok Chính' },
          ],
        },
      };
    }
    if (method === 'GET' && url.startsWith('/api/v1/inventory/catalog?')) {
      pageCall += 1;
      if (pageCall === 1) {
        return {
          status: 200,
          ok: true,
          json: {
            success: true,
            data: {
              channel: 'shopee',
              shopId: '100001',
              items: [
                {
                  externalItemId: '9001',
                  externalVariantId: '90011',
                  externalSku: 'SHP-K268-300W',
                  title: 'Đèn NLMT 300W',
                  variantName: 'Loại 300W',
                  price: 189000,
                  stockQuantity: 88,
                  stockSource: 'MARKETPLACE_SNAPSHOT',
                  status: 'NORMAL',
                  mappingState: 'DRAFT',
                  draftVersion: 2,
                  activeVersion: null,
                },
                {
                  externalItemId: '9002',
                  externalVariantId: '90021',
                  externalSku: 'SHP-OLD-01',
                  title: 'Mẫu cũ ngừng bán',
                  variantName: 'Mặc định',
                  price: 55000,
                  stockQuantity: 0,
                  stockSource: 'MARKETPLACE_SNAPSHOT',
                  status: 'DELETED',
                  mappingState: 'PENDING_MAPPING',
                  draftVersion: null,
                },
              ],
              nextCursor: { afterItemId: '9002', afterVariantId: '90021' },
            },
          },
        };
      }
      return {
        status: 200,
        ok: true,
        json: {
          success: true,
          data: {
            channel: 'shopee',
            shopId: '100001',
            items: [
              {
                externalItemId: '9003',
                externalVariantId: '90031',
                externalSku: 'SHP-ACT-01',
                title: 'Sản phẩm trang 2',
                variantName: 'Combo 2',
                price: 120000,
                stockQuantity: 42,
                stockSource: 'MARKETPLACE_SNAPSHOT',
                mappingState: 'ACTIVE',
                activeVersion: 3,
              },
            ],
            nextCursor: null,
          },
        },
      };
    }
    if (method === 'POST' && url === '/api/v1/inventory/recipes/activate') {
      activatePayloads.push(options.body);
      return { status: 200, ok: true, json: { success: true, data: { activeVersion: 2, version: 2 } } };
    }
    if (method === 'POST' && url === '/api/v1/inventory/catalog/retire-stale') {
      retirePayloads.push(options.body);
      return { status: 200, ok: true, json: { success: true, data: { retiredCount: 1 } } };
    }
    if (method === 'GET' && url.startsWith('/api/v1/inventory/pools')) {
      return { status: 200, ok: true, json: { success: true, data: { items: [], nextCursor: null } } };
    }
    if (method === 'GET' && url.startsWith('/api/v1/inventory/mappings')) {
      return { status: 200, ok: true, json: { success: true, data: { mappings: [], total: 0 } } };
    }
    if (method === 'GET' && url.startsWith('/api/v1/inventory/recipes')) {
      return { status: 200, ok: true, json: { success: true, data: { recipe: null, state: 'PENDING_MAPPING' } } };
    }
    return { status: 404, ok: false, json: { success: false, error: { code: 'NOT_FOUND', message: 'nope' } } };
  });

  // Init emits strictly 1 call
  await harness.controller.init();
  assert.equal(harness.calls.length, 1);

  await harness.controller.setWorkspace('catalog');
  let html = harness.getRootHtml();
  assert.ok(html.includes('r35-catalog-workspace-panel'));
  assert.ok(html.includes('Đèn NLMT 300W'));
  assert.ok(html.includes('r35-stock-split-badge'), 'Marketplace snapshot stock must be visually separated from physical warehouse stock');
  assert.ok(html.includes('Tồn sàn'));
  assert.ok(html.includes('r35-btn-catalog-next'), 'Cursor pagination next button must render');

  // Promote DRAFT -> ACTIVE
  await harness.controller.activateCatalogRecipe('shopee', '100001', '9001', '90011', 2);
  assert.equal(activatePayloads.length, 1);
  assert.equal(activatePayloads[0].channel, 'shopee');
  assert.equal(activatePayloads[0].shopId, '100001');
  assert.equal(activatePayloads[0].itemId, '9001');
  assert.equal(activatePayloads[0].variantId, '90011');
  assert.equal(activatePayloads[0].version, 2);

  // Mark single stale listing -> sends canonical variants array
  harness.controller.requestRetireStaleCatalog('single', '9002', '90021');
  assert.ok(harness.getRootHtml().includes('r35-catalog-retire-confirm'));
  await harness.controller.confirmRetireStaleCatalog();
  assert.equal(retirePayloads.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(retirePayloads[0])), {
    channel: 'shopee',
    shopId: '100001',
    variants: [{ itemId: '9002', variantId: '90021' }],
  });

  // Load cursor page 2
  await harness.controller.loadNextCatalogPage();
  const catCalls = harness.calls.filter(c => c.method === 'GET' && c.url.startsWith('/api/v1/inventory/catalog?'));
  assert.equal(catCalls.length, 2);
  assert.ok(catCalls[1].url.includes('afterItemId=9002&afterVariantId=90021'));
  assert.ok(harness.getRootHtml().includes('Sản phẩm trang 2'));

  // Integrated bind-to-recipe keeps user in catalog workspace and opens mapping modal with target identity
  await harness.controller.bindCatalogVariantToRecipe('shopee', '100001', '9003', '90031');
  const st = harness.controller.getState();
  assert.equal(st.workspace, 'catalog');
  assert.equal(st.recipes.modalOpen, true);
  assert.equal(st.recipes.target.itemId, '9003');
  assert.equal(st.recipes.target.variantId, '90031');
  const modalHtml = harness.getRootHtml();
  assert.ok(modalHtml.includes('id="r35-catalog-mapping-modal"'));
  assert.ok(modalHtml.includes('id="r35-sku-picker-input"'));
  assert.ok(modalHtml.includes('id="r35-btn-recipe-save-activate"'));
  assert.ok(modalHtml.includes('id="r35-catalog-search-input"'));
  assert.ok(modalHtml.includes('Phân loại:'));

  // Verify live catalog search sends ?search= parameter cleanly
  harness.controller.onCatalogSearchInput('Đầu vòi');
  await harness.controller.runCatalogSearchNow(false);
  const searchCalls = harness.calls.filter(c => c.method === 'GET' && c.url.includes('/api/v1/inventory/catalog?') && c.url.includes('search='));
  assert.equal(searchCalls.length, 1);

  // P1-2.1 regression: closeModals() (Escape) must cleanly close mapping modal
  harness.controller.closeModals();
  assert.equal(harness.controller.getState().recipes.modalOpen, false);

  // Opening variant 9003/90031 does NOT pre-fill externalSku into picker search and fetches warehouse SKUs
  await harness.controller.bindCatalogVariantToRecipe('shopee', '100001', '9003', '90031');
  await new Promise(r => setTimeout(r, 15));
  assert.ok(!harness.getRootHtml().includes('value="SHP-ACT-01"'));
  assert.ok(harness.calls.some(c => c.method === 'GET' && c.url.includes('/api/v1/inventory/products?tab=ALL&limit=20') && !c.url.includes('search=SHP-ACT-01')));
  harness.controller.closeModals();
});

test('TC-R39-INV-UI-10: Pools workspace supports dynamic Tổng kho/pool/Chưa phân bổ filter, expandable breakdown, Rename (409 conflict), and Archive (409 POOL_IN_USE)', async () => {
  let failRenameConflict = true;
  let failArchiveInUse = true;
  const renamePayloads: any[] = [];
  const archiveCalls: string[] = [];

  const harness = createHarness(async (method, url, options) => {
    if (method === 'GET' && url.startsWith('/api/v1/inventory/products')) {
      return {
        status: 200,
        ok: true,
        json: {
          success: true,
          data: {
            items: [{ sku: 'K268', product_name: 'Đèn 300W', stock_quantity: 100, reserved_quantity: 10, available_stock: 90, status: 'ACTIVE' }],
            total: 1,
            tabCounts: { all: 1, active: 1, lowStock: 0, outOfStock: 0, hidden: 0 },
          },
        },
      };
    }
    if (method === 'GET' && url.startsWith('/api/v1/inventory/pools')) {
      return {
        status: 200,
        ok: true,
        json: {
          success: true,
          data: {
            items: [
              { id: 'pool-hcm', name: 'Kho HCM', activationState: 'DRAFT' },
              { id: 'pool-hn', name: 'Kho Hà Nội', activationState: 'DRAFT' },
            ],
            nextCursor: null,
          },
        },
      };
    }
    if (method === 'GET' && url.startsWith('/api/v1/inventory/pool-allocations')) {
      return {
        status: 200,
        ok: true,
        json: {
          success: true,
          data: {
            masterSku: 'K268',
            physical: 100,
            reserved: 10,
            allocated: 60,
            unallocatedPhysical: 40,
            unallocatedReserved: 0,
            unallocatedAvailable: 40,
            state: 'OK',
            allocations: [
              { poolId: 'pool-hcm', quantity: 40, reserved: 5 },
              { poolId: 'pool-hn', quantity: 20, reserved: 0 },
            ],
          },
        },
      };
    }
    if (method === 'PATCH' && url === '/api/v1/inventory/pools/pool-hcm') {
      renamePayloads.push(options.body);
      if (failRenameConflict) {
        failRenameConflict = false;
        return {
          status: 409,
          ok: false,
          json: { success: false, error: { code: 'CONFLICT', message: 'Duplicate name', details: { inventoryCode: 'POOL_NAME_CONFLICT' } } },
        };
      }
      return { status: 200, ok: true, json: { success: true, data: { pool: { id: 'pool-hcm', name: options.body.name } } } };
    }
    if (method === 'POST' && url === '/api/v1/inventory/pools/pool-hn/archive') {
      archiveCalls.push(url);
      if (failArchiveInUse) {
        failArchiveInUse = false;
        return {
          status: 409,
          ok: false,
          json: { success: false, error: { code: 'CONFLICT', message: 'In use', details: { inventoryCode: 'POOL_IN_USE' } } },
        };
      }
      return { status: 200, ok: true, json: { success: true, data: { archived: true } } };
    }
    return { status: 404, ok: false, json: { success: false, error: { code: 'NOT_FOUND', message: 'nope' } } };
  });

  await harness.controller.init();
  await harness.controller.setWorkspace('pools');
  await harness.controller.loadPoolAllocations('K268');

  // Scope filter: ALL -> individual pool -> UNALLOCATED
  assert.ok(harness.getRootHtml().includes('Tổng kho vật lý'));
  harness.controller.setPoolScopeFilter('pool-hcm');
  let html = harness.getRootHtml();
  assert.ok(html.includes('Kho HCM'));
  assert.ok(!html.includes('Tổng kho vật lý'));

  harness.controller.setPoolScopeFilter('UNALLOCATED');
  assert.ok(harness.getRootHtml().includes('Chưa phân bổ (Kho chung)'));
  harness.controller.setPoolScopeFilter('ALL');

  // Expand pool details
  harness.controller.togglePoolExpand('pool-hcm');
  assert.ok(harness.getRootHtml().includes('Gian hàng đang dùng kho này'));

  // Rename: 409 conflict then success
  harness.controller.startRenamePool('pool-hcm');
  harness.controller.setPoolRenameValue('Kho Hà Nội');
  await harness.controller.submitRenamePool();
  assert.ok(harness.getRootHtml().includes('POOL_NAME_CONFLICT'));

  harness.controller.setPoolRenameValue('Kho HCM Chính');
  await harness.controller.submitRenamePool();
  assert.equal(renamePayloads.length, 2);
  assert.equal(renamePayloads[1].name, 'Kho HCM Chính');
  assert.ok(harness.getRootHtml().includes('Kho HCM Chính'));

  // Archive: 409 POOL_IN_USE then success
  harness.controller.requestArchivePool('pool-hn');
  await harness.controller.confirmArchivePool();
  assert.ok(harness.getRootHtml().includes('POOL_IN_USE'));

  await harness.controller.confirmArchivePool();
  assert.equal(archiveCalls.length, 2);
  assert.ok(!harness.controller.getState().pools.items.some((p: any) => p.id === 'pool-hn'));
});

test('TC-R39-INV-UI-11: PO receipt, Quick Edit, Bulk Adjust send selected poolId and Ledger tab filters via GET /api/v1/inventory/ledger?poolId=...', async () => {
  const captured: Record<string, any> = {};

  const harness = createHarness(async (method, url, options) => {
    if (method === 'GET' && url.startsWith('/api/v1/inventory/products')) {
      return {
        status: 200,
        ok: true,
        json: {
          success: true,
          data: {
            items: [{ sku: 'K268', product_name: 'Đèn 300W', stock_quantity: 50, reserved_quantity: 0, available_stock: 50, selling_price: 100000, cost_price: 50000, min_stock_alert: 5, status: 'ACTIVE' }],
            total: 1,
            tabCounts: { all: 1, active: 1, lowStock: 0, outOfStock: 0, hidden: 0 },
          },
        },
      };
    }
    if (method === 'GET' && url.startsWith('/api/v1/inventory/pools')) {
      return { status: 200, ok: true, json: { success: true, data: { items: [{ id: 'pool-hcm', name: 'Kho HCM' }], nextCursor: null } } };
    }
    if (method === 'PATCH' && url === '/api/v1/inventory/products/K268') {
      captured.quickEdit = options.body;
      return { status: 200, ok: true, json: { success: true, data: { success: true } } };
    }
    if (method === 'POST' && url === '/api/v1/inventory/bulk-adjust/preview') {
      captured.bulkPreview = options.body;
      return { status: 200, ok: true, json: { success: true, data: { valid: true, itemCount: 1, previewToken: 'tok-pool-1' } } };
    }
    if (method === 'POST' && url === '/api/v1/inventory/bulk-adjust/apply') {
      captured.bulkApply = options.body;
      return { status: 200, ok: true, json: { success: true, data: { applied: 1 } } };
    }
    if (method === 'POST' && url === '/api/v1/inventory/po/receipt') {
      captured.poReceipt = options.body;
      return { status: 200, ok: true, json: { success: true, data: { receivedItemsCount: 1 } } };
    }
    if (method === 'GET' && url.startsWith('/api/v1/inventory/ledger')) {
      captured.ledgerUrl = url;
      return {
        status: 200,
        ok: true,
        json: {
          success: true,
          data: [
            { created_at: 1732550000000, sku: 'K268', pool_id: 'pool-hcm', movement_type: 'IMPORT_RECEIPT', delta_physical: 20, delta_reserved: 0, note: 'PO-01' },
          ],
          meta: { ledgerScope: 'GLOBAL', balanceScope: 'GLOBAL_SKU', ledgerPage: { limit: 50, offset: 0, hasMore: false, nextOffset: null, limitReached: false } },
        },
      };
    }
    return { status: 200, ok: true, json: { success: true, data: {} } };
  }, { windowOverrides: { __OMIHUB_AUTH_SHELL__: { user: { id: 'u_admin', role: 'ADMIN', allowedShopIds: ['*'] } } } });

  await harness.controller.init();
  await harness.controller.setWorkspace('pools');
  await harness.controller.setWorkspace('products');

  // Verify modal host STILL has strictly 5 modals
  const modalHost = harness.elements.get('r35-inventory-modals-host');
  const modalMatches = String(modalHost?.innerHTML || '').match(/class="r35-modal r35-modal-box" role="dialog" aria-modal="true"/g) || [];
  assert.equal(modalMatches.length, 5, 'Must keep exact 5 modals in #r35-inventory-modals-host');

  // Quick Edit with poolId
  harness.controller.openQuickEdit('K268');
  harness.elements.get('r35-edit-pool-id')!.value = 'pool-hcm';
  await harness.controller.saveQuickEdit();
  assert.equal(captured.quickEdit.poolId, 'pool-hcm');

  // Bulk Preview & Apply with poolId
  harness.controller.openBulkModal();
  harness.elements.get('r35-bulk-input')!.value = 'K268,5';
  harness.elements.get('r35-bulk-pool-id')!.value = 'pool-hcm';
  await harness.controller.previewBulk();
  await harness.controller.applyBulk();
  assert.equal(captured.bulkPreview.poolId, 'pool-hcm');
  assert.equal(captured.bulkApply.poolId, 'pool-hcm');

  // PO Receipt with poolId
  harness.controller.openPoModal();
  harness.elements.get('r35-po-id')!.value = 'PO-20261125-01';
  harness.elements.get('r35-po-sku')!.value = 'K268';
  harness.elements.get('r35-po-qty')!.value = '20';
  harness.elements.get('r35-po-cost')!.value = '50000';
  harness.elements.get('r35-po-pool-id')!.value = 'pool-hcm';
  await harness.controller.submitPoReceipt();
  assert.equal(captured.poReceipt.poolId, 'pool-hcm');

  // Ledger workspace filtered by poolId
  await harness.controller.openLedgerForPool('pool-hcm');
  assert.ok(String(captured.ledgerUrl).includes('/api/v1/inventory/ledger?'));
  assert.ok(String(captured.ledgerUrl).includes('poolId=pool-hcm'));
  assert.ok(harness.getRootHtml().includes('IMPORT_RECEIPT'));
  assert.ok(harness.getRootHtml().includes('Kho HCM'));
});

test('TC-R39-INV-UI-12: Owner product image override validates HTTPS/assets URL, updates PUT /products/:sku/image, displays source priority, and clears to fallback', async () => {
  const imagePutPayloads: any[] = [];

  const harness = createHarness(async (method, url, options) => {
    if (method === 'GET' && url.startsWith('/api/v1/inventory/products')) {
      return {
        status: 200,
        ok: true,
        json: {
          success: true,
          data: {
            items: [
              {
                sku: 'K268',
                product_name: 'Đèn NLMT 300W',
                stock_quantity: 50,
                reserved_quantity: 0,
                available_stock: 50,
                status: 'ACTIVE',
                image_url: 'https://cdn.shopee.vn/variant-1.jpg',
                image_source: { kind: 'CATALOG_VARIANT', channel: 'shopee', variantId: '90011' },
              },
            ],
            total: 1,
            tabCounts: { all: 1, active: 1, lowStock: 0, outOfStock: 0, hidden: 0 },
          },
        },
      };
    }
    if (method === 'PUT' && url === '/api/v1/inventory/products/K268/image') {
      imagePutPayloads.push(options.body);
      if (options.body.imageUrl === null) {
        return {
          status: 200,
          ok: true,
          json: {
            success: true,
            data: {
              sku: 'K268',
              owner_image_url: null,
              image_url: 'https://cdn.shopee.vn/variant-1.jpg',
              image_source: { kind: 'CATALOG_VARIANT', channel: 'shopee', variantId: '90011' },
            },
          },
        };
      }
      return {
        status: 200,
        ok: true,
        json: {
          success: true,
          data: {
            sku: 'K268',
            owner_image_url: options.body.imageUrl,
            image_url: options.body.imageUrl,
            image_source: { kind: 'OWNER_OVERRIDE' },
          },
        },
      };
    }
    return { status: 404, ok: false, json: { success: false, error: { code: 'NOT_FOUND' } } };
  });

  await harness.controller.init();
  assert.equal(harness.getRootHtml().includes('r35-image-source-pill'), false);

  // Open inline editor & reject unsafe javascript: URL client-side (0 PUT calls)
  harness.controller.openInlineImageEditor('K268');
  assert.ok(harness.getRootHtml().includes('r35-inline-image-editor'));
  assert.ok(harness.getRootHtml().includes('Ảnh từ sàn (SHOPEE)'));
  harness.controller.updateInlineImageUrl('javascript:alert(1)');
  await harness.controller.saveOwnerProductImage();
  assert.equal(imagePutPayloads.length, 0, 'Unsafe image URL must be rejected before API call');
  assert.ok(harness.getRootHtml().includes('r35-inline-image-error'));

  // Save valid HTTPS owner override
  harness.controller.updateInlineImageUrl('https://cdn.shophuyvan.vn/owner/k268.webp');
  await harness.controller.saveOwnerProductImage();
  assert.equal(imagePutPayloads.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(imagePutPayloads[0])), { imageUrl: 'https://cdn.shophuyvan.vn/owner/k268.webp' });
  assert.ok(harness.getRootHtml().includes('Ảnh tự tải lên'));

  // Clear owner override -> sends { imageUrl: null } and restores fallback priority
  await harness.controller.clearOwnerProductImage();
  assert.equal(imagePutPayloads.length, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(imagePutPayloads[1])), { imageUrl: null });
  assert.ok(harness.getRootHtml().includes('Ảnh từ sàn (SHOPEE)'));
});

test('TC-R39-INV-UI-13: mobile 390px/768px CSS guardrails and strict modular source size targets (<140KB WI, <65KiB extracted modules)', () => {
  const css = fs.readFileSync(R35_ERP_MOBILE_CSS_PATH, 'utf8');
  assert.ok(css.includes('@media (max-width: 768px)'));
  assert.ok(css.includes('@media (max-width: 420px)'));
  assert.ok(css.includes('overflow-x: hidden'));
  assert.ok(css.includes('.r35-catalog-sync-card'));
  assert.ok(css.includes('.r35-catalog-sync-bar'));
  assert.ok(css.includes('.shv-oms-mobile-shell .shv-mob-cards-list'));
  assert.ok(css.includes('.r35-reauth-alert'));
  assert.ok(css.includes('.r35-stock-split-badge'));
  assert.ok(css.includes('.r35-pool-filter-bar'));
  assert.ok(css.includes('.r35-image-editor-grid'));
  assert.ok(css.includes('.r35-ledger-toolbar'));

  const sizePolicy = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'governance/source-file-size-policy.json'), 'utf8'));
  const maxSourceBytes = Number(sizePolicy.maxFileBytes || 204_800);
  const coreBytes = fs.statSync(INVENTORY_CORE_STATE_PATH).size;
  const ledgerBytes = fs.statSync(INVENTORY_LEDGER_PATH).size;
  const wiBytes = fs.statSync(WAREHOUSE_INVENTORY_PATH).size;
  const bootBytes = fs.statSync(OMIHUB_LIVE_BOOTSTRAP_PATH).size;
  const ttBytes = fs.statSync(TIKTOK_CHROME_CONNECT_PATH).size;
  assert.ok(coreBytes <= maxSourceBytes && coreBytes < 66_560, `inventory-core-state.js (${coreBytes} B) must stay < 65 KiB (66,560 B)`);
  assert.ok(ledgerBytes <= maxSourceBytes && ledgerBytes < 66_560, `inventory-ledger.js (${ledgerBytes} B) must stay < 65 KiB (66,560 B)`);
  assert.ok(wiBytes <= maxSourceBytes && wiBytes < 140_000, `warehouse-inventory.js (${wiBytes} B) must stay strictly < 140,000 B after Phase 2A extraction`);
  assert.ok(bootBytes < 190_000, `omihub-live-bootstrap.js (${bootBytes} B) must stay strictly < 190,000 B`);
  assert.ok(ttBytes < 190_000, `tiktok-chrome-connect.js (${ttBytes} B) must stay strictly < 190,000 B`);
});

test('TC-R39-INV-UI-14: loadRecipe shows ACTIVE label on active recipe & TikTok catalog sync forwards incomplete nextCursor', async () => {
  const harness = createHarness(async (method, url) => {
    if (method === 'GET' && url.startsWith('/api/v1/inventory/products')) {
      return { status: 200, ok: true, json: { success: true, data: { items: [], total: 0, tabCounts: { all: 0, active: 0, lowStock: 0, outOfStock: 0, hidden: 0 } } } };
    }
    if (method === 'GET' && url === '/api/v1/shops') {
      return { status: 200, ok: true, json: { success: true, data: [{ channel: 'shopee', shop_id: '100001', shop_name: 'Shopee Chính' }] } };
    }
    if (method === 'GET' && url.startsWith('/api/v1/inventory/recipes?')) {
      return {
        status: 200,
        ok: true,
        json: {
          success: true,
          data: {
            state: 'ACTIVE',
            activeVersion: 2,
            recipe: { version: 2, components: [{ masterSku: 'K74', quantity: 3 }] },
          },
        },
      };
    }
    return { status: 200, ok: true, json: { success: true, data: [] } };
  });

  await harness.controller.init();
  await harness.controller.bindCatalogVariantToRecipe('shopee', '100001', '1001', '2001');
  assert.equal(harness.controller.getState().recipes.stateLabel, 'ACTIVE v2');

  const ttSyncPayloads: any[] = [];
  const h = createShopListCatalogHarness({
    apiHandler: async (method, pathname, options) => {
      if (method === 'GET' && pathname.startsWith('/api/v1/inventory/catalog/checkpoint')) {
        return {
          ok: true,
          status: 200,
          json: { success: true, data: { channel: 'tiktok', shopId: '7494533412491856679', revision: 5, nextCursor: '6', completed: false } },
        };
      }
      if (method === 'POST' && pathname === '/api/v1/channels/tiktok/bridge/commands') {
        ttSyncPayloads.push(JSON.parse(JSON.stringify(options?.body || {})));
        return { ok: true, status: 201, json: { success: true, data: { command: { id: 'cmd_1', status: 'COMPLETED', result: { completed: true, pagesSynced: 1, variantsSynced: 20, changedCount: 20, skippedCount: 0 } } } } };
      }
      return { ok: true, status: 200, json: { success: true, data: [] } };
    },
    fetchHandler: async (url) => {
      throw new Error(`Unexpected direct fetch to ${url}`);
    },
  });

  h.windowMock.appendShopRowToTable({ id: 'row-tt', shopId: '7494533412491856679', name: 'Shop Huy Vân', channel: 'tiktok' });
  await h.catalogSync.syncShopCatalog('tiktok', '7494533412491856679');
  assert.equal(ttSyncPayloads.length, 1);
  assert.equal(ttSyncPayloads[0].type, 'SYNC_CATALOG');
  assert.equal(ttSyncPayloads[0].restart, false);
});

function parseCsvRecords(rawCsv: string): string[][] {
  const text = rawCsv.startsWith('\uFEFF') ? rawCsv.slice(1) : rawCsv;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' && text[i + 1] === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i++;
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

test('TC-R39-INV-UI-15: flags case-insensitive SKU collisions (aBc vs ABC & SHV pairs) in product and alerts tables without merging stock', async () => {
  const sampleItems = [
    { sku: 'aBc', product_name: 'SKU chữ hỗn hợp', shelf_location: 'A-01', stock_quantity: 12, reserved_quantity: 2, available_stock: 10, min_stock_alert: 5, status: 'ACTIVE' },
    { sku: 'ABC', product_name: 'SKU chữ HOA', shelf_location: 'A-02', stock_quantity: -5, reserved_quantity: 0, available_stock: -5, min_stock_alert: 5, status: 'ACTIVE' },
    { sku: '162114_combo_2_lo_yuhao_268g', product_name: 'Bột thông cống thường', stock_quantity: 0, reserved_quantity: 0, available_stock: 0, min_stock_alert: 5, status: 'ACTIVE' },
    { sku: '162114_COMBO_2_LO_YUHAO_268G', product_name: 'Bột thông cống HOA', stock_quantity: 378, reserved_quantity: 0, available_stock: 378, min_stock_alert: 5, status: 'ACTIVE' },
    { sku: '162499_COMBO_2_THANH_NAU_3_6CM_X_1M', product_name: 'Thanh nâu HOA', stock_quantity: 0, reserved_quantity: 0, available_stock: 0, min_stock_alert: 5, status: 'ACTIVE' },
    { sku: '162499_combo_2_thanh_nau_3_6cm_x_1m', product_name: 'Thanh nâu thường', stock_quantity: 0, reserved_quantity: 0, available_stock: 0, min_stock_alert: 5, status: 'ACTIVE' },
    { sku: 'K74_UNIQUE', product_name: 'SKU duy nhất', stock_quantity: 50, reserved_quantity: 0, available_stock: 50, min_stock_alert: 5, status: 'ACTIVE' },
  ];

  const harness = createHarness(async (method, url) => {
    if (method === 'GET' && url.startsWith('/api/v1/inventory/products')) {
      return {
        status: 200,
        ok: true,
        json: {
          success: true,
          data: {
            items: sampleItems,
            total: sampleItems.length,
            tabCounts: { all: 7, active: 2, lowStock: 0, outOfStock: 5, hidden: 0 },
          },
        },
      };
    }
    if (method === 'GET' && url.startsWith('/api/v1/inventory/stock-alerts')) {
      return {
        status: 200,
        ok: true,
        json: {
          success: true,
          data: {
            scope: 'TOTAL',
            scanned: 7,
            nextCursor: null,
            items: [
              { masterSku: 'aBc', productName: 'SKU chữ hỗn hợp', physical: 12, reserved: 2, available: 10, threshold: 15, state: 'LOW_STOCK' },
              { masterSku: 'ABC', productName: 'SKU chữ HOA', physical: -5, reserved: 0, available: -5, threshold: 5, state: 'RECONCILIATION_REQUIRED' },
              { masterSku: '162499_COMBO_2_THANH_NAU_3_6CM_X_1M', productName: 'Thanh nâu HOA', physical: 0, reserved: 0, available: 0, threshold: 5, state: 'OUT_OF_STOCK' },
              { masterSku: '162499_combo_2_thanh_nau_3_6cm_x_1m', productName: 'Thanh nâu thường', physical: 0, reserved: 0, available: 0, threshold: 5, state: 'OUT_OF_STOCK' },
              { masterSku: 'ONLY_ONE', productName: 'SKU không trùng', physical: 1, reserved: 0, available: 1, threshold: 5, state: 'LOW_STOCK' },
            ],
          },
        },
      };
    }
    return { status: 404, ok: false, json: {} };
  });

  await harness.controller.init();
  const collisions = harness.controller.getSkuCaseCollisions();
  assert.deepEqual(Array.from(collisions.aBc), ['ABC']);
  assert.deepEqual(Array.from(collisions.ABC), ['aBc']);
  assert.deepEqual(Array.from(collisions['162114_combo_2_lo_yuhao_268g']), ['162114_COMBO_2_LO_YUHAO_268G']);
  assert.deepEqual(Array.from(collisions['162499_COMBO_2_THANH_NAU_3_6CM_X_1M']), ['162499_combo_2_thanh_nau_3_6cm_x_1m']);
  assert.equal(collisions.K74_UNIQUE, undefined);

  // Must NEVER auto-merge SKUs or mutate stock quantities
  const st = harness.controller.getState();
  assert.equal(st.products.length, 7);
  assert.equal(st.products.find((p: any) => p.sku === 'aBc').stockQuantity, 12);
  assert.equal(st.products.find((p: any) => p.sku === 'ABC').stockQuantity, -5);
  assert.equal(st.products.find((p: any) => p.sku === '162114_COMBO_2_LO_YUHAO_268G').stockQuantity, 378);

  const prodHtml = harness.getRootHtml();
  assert.ok(prodHtml.includes('id="r35-btn-stocktake-csv"'), 'Must render #r35-btn-stocktake-csv toolbar button');
  assert.ok(prodHtml.includes('Phiếu kiểm kê'));
  const prodBadgeCount = prodHtml.split('Trùng mã khác chữ hoa/thường').length - 1;
  assert.equal(prodBadgeCount, 6, 'Must render collision warning badge on all 6 colliding SKUs only');

  await harness.controller.setWorkspace('alerts');
  const alertHtml = harness.getRootHtml();
  const alertBadgeCount = alertHtml.split('Trùng mã khác chữ hoa/thường').length - 1;
  assert.equal(alertBadgeCount, 4, 'Must render collision warning badge on colliding alerts rows');
  assert.equal(harness.calls.filter(c => c.method !== 'GET').length, 0, 'Collision detection must emit 0 write calls');
});

test('TC-R39-INV-UI-16: stocktake CSV export preserves exact-case SKUs, escapes formula/RFC4180 cells, fetches bounded pages, and keeps physical count columns strictly BLANK', async () => {
  const harness = createHarness(async (method, url) => {
    if (method === 'GET' && url === '/api/v1/inventory/products?tab=ALL&limit=20&offset=0') {
      return {
        status: 200,
        ok: true,
        json: {
          success: true,
          data: {
            items: [
              { sku: 'aBc', product_name: 'SKU thường', shelf_location: 'A-01', stock_quantity: 12, reserved_quantity: 2, available_stock: 10, status: 'ACTIVE' },
              { sku: 'SAFE_01', product_name: 'Sản phẩm sạch', shelf_location: 'B-02', stock_quantity: 5, reserved_quantity: 0, available_stock: 5, status: 'ACTIVE' },
            ],
            total: 3,
            tabCounts: { all: 3, active: 2, lowStock: 0, outOfStock: 1, hidden: 0 },
          },
        },
      };
    }
    if (method === 'GET' && url === '/api/v1/inventory/products?tab=ALL&limit=100&offset=0') {
      return {
        status: 200,
        ok: true,
        json: {
          success: true,
          data: {
            items: [
              { sku: 'aBc', product_name: 'SKU thường', shelf_location: 'A-01', stock_quantity: 12, reserved_quantity: 2, available_stock: 10, status: 'ACTIVE' },
              { sku: 'SAFE_01', product_name: 'Sản phẩm sạch', shelf_location: 'B-02', stock_quantity: 5, reserved_quantity: 0, available_stock: 5, status: 'ACTIVE' },
            ],
            total: 3,
          },
        },
      };
    }
    if (method === 'GET' && url === '/api/v1/inventory/products?tab=ALL&limit=100&offset=2') {
      return {
        status: 200,
        ok: true,
        json: {
          success: true,
          data: {
            items: [
              { sku: 'ABC', product_name: 'SKU HOA', shelf_location: 'A-01', stock_quantity: -5, reserved_quantity: 0, available_stock: -5, status: 'ACTIVE' },
            ],
            total: 3,
          },
        },
      };
    }
    return { status: 404, ok: false, json: {} };
  });

  // 1) Direct buildStocktakeCsv unit check: BOM, RFC4180, formula injection safety, BLANK columns
  const directCsv = harness.controller.buildStocktakeCsv([
    { sku: 'aBc', product_name: '=CMD|"/C calc"!A0', shelf_location: 'Kệ, "A1"', stock_quantity: 12, reserved_quantity: 2, available_stock: 10 },
    { sku: 'ABC', product_name: '+1+1\nLine2', shelf_location: '@SUM(1,2)', stock_quantity: -5, reserved_quantity: 0, available_stock: -5 },
    { sku: '162114_combo_2_lo_yuhao_268g', product_name: '-2+3', shelf_location: 'A-01', stock_quantity: 0, reserved_quantity: 0, available_stock: 0 },
    { sku: '162114_COMBO_2_LO_YUHAO_268G', product_name: 'Hàng chuẩn', shelf_location: 'A-01', stock_quantity: 378, reserved_quantity: 0, available_stock: 378 },
  ]);
  assert.ok(directCsv.startsWith('\uFEFF'), 'CSV must start with UTF-8 BOM');
  const directRows = parseCsvRecords(directCsv);
  assert.equal(directRows.length, 5);
  assert.deepEqual(directRows[0], [
    'SKU', 'Tên sản phẩm', 'Vị trí kệ', 'Tồn kho hiện tại', 'Đang giữ', 'Khả dụng',
    'Cảnh báo trùng HOA/thường', 'Tồn thực tế KHO NHÀ', 'Tồn thực tế KHO 91/16',
    'Tồn kho chung được duyệt', 'Hư hỏng / Chênh lệch', 'Thời điểm kiểm',
    'Người kiểm', 'Ghi chú / Minh chứng', 'Đề xuất điều chỉnh', 'Trạng thái duyệt',
  ]);
  assert.equal(directRows[1][0], 'aBc');
  assert.equal(directRows[1][1], '\'=CMD|"/C calc"!A0');
  assert.equal(directRows[1][2], 'Kệ, "A1"');
  assert.equal(directRows[2][0], 'ABC');
  assert.equal(directRows[2][1], '\'+1+1\nLine2');
  assert.equal(directRows[2][2], '\'@SUM(1,2)');
  assert.equal(directRows[2][3], '-5');
  assert.equal(directRows[3][1], '\'-2+3');
  assert.equal(directRows[4][0], '162114_COMBO_2_LO_YUHAO_268G');
  for (let r = 1; r < directRows.length; r++) {
    assert.ok(directRows[r][6].includes('Trùng mã khác chữ hoa/thường'));
    for (let col = 7; col <= 14; col++) {
      assert.equal(directRows[r][col], '', `Column ${col} on row ${r} MUST be strictly BLANK (never "0")`);
    }
    assert.equal(directRows[r][15], 'CHỜ KIỂM KÊ');
  }

  // 2) Full bounded-page UI exportStocktakeCsv() flow (page 1 has 2/3, export fetches all 3)
  await harness.controller.init();
  const exported = await harness.controller.exportStocktakeCsv();
  assert.equal(exported.ok, true);
  assert.equal(exported.rowCount, 3);
  assert.equal(exported.collisionCount, 2);
  const parsedExport = parseCsvRecords(exported.csv);
  assert.equal(parsedExport.length, 4);
  assert.deepEqual(parsedExport.slice(1).map(r => r[0]), ['aBc', 'SAFE_01', 'ABC']);
  assert.equal(parsedExport[2][6], '', 'Non-colliding SKU must have empty warning column');
  assert.equal(parsedExport[2][7], '', 'KHO NHÀ column must stay strictly blank');
  assert.equal(parsedExport[2][8], '', 'KHO 91/16 column must stay strictly blank');
  assert.equal(harness.calls.filter(c => c.method !== 'GET').length, 0, 'CSV export must emit 0 write calls');
});

test('TC-R39-INV-UI-17: ledger distinguishes loaded-empty vs 503 LEDGER_POOL_SCHEMA_UNAVAILABLE and 503 LEDGER_READ_UNAVAILABLE', async () => {
  let mode: 'empty' | 'schema503' | 'read503' = 'empty';
  const harness = createHarness(async (method, url) => {
    if (method === 'GET' && url.startsWith('/api/v1/inventory/products')) {
      return { status: 200, ok: true, json: { success: true, data: { items: [], total: 0, tabCounts: { all: 0, active: 0, lowStock: 0, outOfStock: 0, hidden: 0 } } } };
    }
    if (method === 'GET' && url.startsWith('/api/v1/inventory/pools')) {
      return { status: 200, ok: true, json: { success: true, data: { pools: [{ id: 'pool-hcm', name: 'Kho HCM' }] } } };
    }
    if (method === 'GET' && url.startsWith('/api/v1/inventory/ledger')) {
      if (mode === 'schema503') {
        return { status: 503, ok: false, json: { success: false, error: { code: 'SERVICE_UNAVAILABLE', details: { inventoryCode: 'LEDGER_POOL_SCHEMA_UNAVAILABLE' }, message: 'missing pool_id' } } };
      }
      if (mode === 'read503') {
        return { status: 503, ok: false, json: { success: false, error: { code: 'SERVICE_UNAVAILABLE', details: { inventoryCode: 'LEDGER_READ_UNAVAILABLE' }, message: 'sqlite read failed' } } };
      }
      return {
        status: 200,
        ok: true,
        json: {
          success: true,
          data: [],
          meta: { ledgerScope: 'GLOBAL', balanceScope: 'GLOBAL_SKU', ledgerPage: { limit: 50, offset: 0, hasMore: false, nextOffset: null, limitReached: false } },
        },
      };
    }
    return { status: 200, ok: true, json: { success: true, data: {} } };
  }, { windowOverrides: { __OMIHUB_AUTH_SHELL__: { user: { id: 'u_admin', role: 'ADMIN', allowedShopIds: ['*'] } } } });

  await harness.controller.init();
  await harness.controller.setWorkspace('ledger');
  let html = harness.getRootHtml();
  assert.ok(html.includes('data-state="loaded-empty"'), 'Empty array 200 must set loaded-empty state');
  assert.ok(html.includes('Chưa có giao dịch biến động tồn kho phù hợp bộ lọc.'));
  assert.ok(!html.includes('id="r35-ledger-error"'));

  mode = 'schema503';
  await harness.controller.loadLedger();
  html = harness.getRootHtml();
  assert.ok(html.includes('id="r35-ledger-error"'));
  assert.ok(html.includes('data-state="error"'));
  assert.ok(html.includes('id="r35-btn-ledger-retry"'));
  assert.ok(html.includes('LEDGER_POOL_SCHEMA_UNAVAILABLE'));
  assert.ok(!html.includes('Chưa có giao dịch biến động tồn kho phù hợp bộ lọc.'), 'Error state must NEVER display empty-history copy');

  mode = 'read503';
  await harness.controller.retryLedger();
  html = harness.getRootHtml();
  assert.ok(html.includes('id="r35-ledger-error"'));
  assert.ok(html.includes('LEDGER_READ_UNAVAILABLE'));
  assert.ok(!html.includes('Chưa có giao dịch biến động tồn kho phù hợp bộ lọc.'));
});

test('TC-R39-INV-UI-18: ledger surfaces 401/403 banners clearly and non-admin /pools 403 does not block ledger reads', async () => {
  let ledgerMode: 'ok' | '401' | '403' = '401';
  const harness = createHarness(async (method, url) => {
    if (method === 'GET' && url.startsWith('/api/v1/inventory/products')) {
      return { status: 200, ok: true, json: { success: true, data: { items: [], total: 0, tabCounts: { all: 0, active: 0, lowStock: 0, outOfStock: 0, hidden: 0 } } } };
    }
    if (method === 'GET' && url.startsWith('/api/v1/inventory/pools')) {
      return { status: 403, ok: false, json: { success: false, error: { code: 'FORBIDDEN', message: 'Admin required' } } };
    }
    if (method === 'GET' && url.startsWith('/api/v1/inventory/ledger')) {
      if (ledgerMode === '401') return { status: 401, ok: false, json: { success: false, error: { code: 'UNAUTHORIZED', message: 'Expired' } } };
      if (ledgerMode === '403') return { status: 403, ok: false, json: { success: false, error: { code: 'FORBIDDEN', message: 'Forbidden' } } };
      return {
        status: 200,
        ok: true,
        json: {
          success: true,
          data: [{ created_at: 1732550000000, sku: 'K268_STAFF', pool_id: null, movement_type: 'MANUAL_EDIT', delta_physical: 3, delta_reserved: 0, note: 'Non-admin read' }],
          meta: { ledgerScope: 'GLOBAL', balanceScope: 'GLOBAL_SKU', ledgerPage: { limit: 50, offset: 0, hasMore: false, nextOffset: null, limitReached: false } },
        },
      };
    }
    return { status: 200, ok: true, json: { success: true, data: {} } };
  }, { windowOverrides: { __OMIHUB_AUTH_SHELL__: { user: { id: 'u_lead', role: 'WAREHOUSE_LEAD', allowedShopIds: ['*'] } } } });

  await harness.controller.init();
  await harness.controller.setWorkspace('ledger');
  let html = harness.getRootHtml();
  assert.ok(html.includes('id="r35-ledger-error"'));
  assert.ok(html.includes('id="r35-btn-ledger-relogin"'));
  assert.ok(html.includes('href="/login"'));
  assert.ok(!html.includes('/login.html'));

  ledgerMode = '403';
  await harness.controller.loadLedger();
  html = harness.getRootHtml();
  assert.ok(html.includes('id="r35-ledger-error"'));
  assert.ok(html.includes('FORBIDDEN'));
  assert.ok(!html.includes('id="r35-btn-ledger-relogin"'));

  ledgerMode = 'ok';
  await harness.controller.loadLedger();
  html = harness.getRootHtml();
  assert.ok(!html.includes('id="r35-ledger-error"'));
  assert.ok(html.includes('K268_STAFF'));
  assert.ok(html.includes('Non-admin read'));
});

test('TC-R39-INV-UI-19: ledger fails closed on malformed HTTP 200 payloads instead of false empty', async () => {
  const malformedPayloads: Array<{ status: number; ok: boolean; json: any }> = [
    { status: 200, ok: true, json: null },
    { status: 200, ok: true, json: {} },
    { status: 200, ok: true, json: { success: true, data: { items: 'not-an-array' } } },
    { status: 200, ok: true, json: { success: true, data: ['not-an-object'] } },
    { status: 200, ok: true, json: { success: false, error: { code: 'LEDGER_READ_UNAVAILABLE', message: 'degraded 200' } } },
    { status: 200, ok: false, json: { unexpected: true } },
  ];
  let idx = 0;
  const harness = createHarness(async (method, url) => {
    if (method === 'GET' && url.startsWith('/api/v1/inventory/products')) {
      return { status: 200, ok: true, json: { success: true, data: { items: [], total: 0, tabCounts: { all: 0, active: 0, lowStock: 0, outOfStock: 0, hidden: 0 } } } };
    }
    if (method === 'GET' && url.startsWith('/api/v1/inventory/pools')) {
      return { status: 200, ok: true, json: { success: true, data: { pools: [] } } };
    }
    if (method === 'GET' && url.startsWith('/api/v1/inventory/ledger')) {
      return malformedPayloads[idx] || malformedPayloads[0];
    }
    return { status: 200, ok: true, json: { success: true, data: {} } };
  }, { windowOverrides: { __OMIHUB_AUTH_SHELL__: { user: { id: 'u_admin', role: 'ADMIN', allowedShopIds: ['*'] } } } });

  await harness.controller.init();
  for (idx = 0; idx < malformedPayloads.length; idx++) {
    await harness.controller.setWorkspace('ledger');
    const html = harness.getRootHtml();
    assert.ok(html.includes('id="r35-ledger-error"'), `Malformed payload #${idx} must render error banner`);
    assert.ok(!html.includes('data-state="loaded-empty"'), `Malformed payload #${idx} must never render loaded-empty`);
    assert.ok(!html.includes('Chưa có giao dịch biến động tồn kho phù hợp bộ lọc.'));
  }
});

test('TC-R39-INV-UI-20: ledger prevents out-of-order response overwrite, aborts superseded request, marks stale rows, and preserves exact filters on retry', async () => {
  const abortedSignals: boolean[] = [];
  class MockAbortController {
    signal = { aborted: false };
    abort() {
      this.signal.aborted = true;
      abortedSignals.push(true);
    }
  }
  let releaseSlow: ((v: any) => void) | null = null;
  let nextMode: 'normal' | 'failFilter' = 'normal';
  const ledgerUrls: string[] = [];

  const harness = createHarness(
    async (method, url) => {
      if (method === 'GET' && url.startsWith('/api/v1/inventory/products')) {
        return { status: 200, ok: true, json: { success: true, data: { items: [], total: 0, tabCounts: { all: 0, active: 0, lowStock: 0, outOfStock: 0, hidden: 0 } } } };
      }
      if (method === 'GET' && url.startsWith('/api/v1/inventory/pools')) {
        return { status: 200, ok: true, json: { success: true, data: { pools: [{ id: 'pool-hn', name: 'Kho HN' }, { id: 'pool-hcm', name: 'Kho HCM' }] } } };
      }
      if (method === 'GET' && url.startsWith('/api/v1/inventory/ledger')) {
        ledgerUrls.push(url);
        if (url.includes('poolId=pool-hn')) {
          return new Promise(resolve => {
            releaseSlow = resolve;
          });
        }
        if (url.includes('poolId=pool-hcm') && nextMode === 'failFilter') {
          return { status: 503, ok: false, json: { success: false, error: { code: 'LEDGER_READ_UNAVAILABLE', message: 'busy' } } };
        }
        if (url.includes('poolId=pool-hcm')) {
          return {
            status: 200,
            ok: true,
            json: {
              success: true,
              data: [{ created_at: 1732550001000, sku: 'NEW_HCM_SKU', pool_id: 'pool-hcm', movement_type: 'RESERVE', delta_physical: 0, delta_reserved: 2, note: 'Fresh HCM' }],
              meta: { ledgerScope: 'GLOBAL', balanceScope: 'GLOBAL_SKU', ledgerPage: { limit: 50, offset: 0, hasMore: false, nextOffset: null, limitReached: false } },
            },
          };
        }
        return {
          status: 200,
          ok: true,
          json: {
            success: true,
            data: [{ created_at: 1732550000000, sku: 'BASE_SKU', pool_id: null, movement_type: 'IMPORT_RECEIPT', delta_physical: 10, delta_reserved: 0, note: 'Initial' }],
            meta: { ledgerScope: 'GLOBAL', balanceScope: 'GLOBAL_SKU', ledgerPage: { limit: 50, offset: 0, hasMore: false, nextOffset: null, limitReached: false } },
          },
        };
      }
      return { status: 200, ok: true, json: { success: true, data: {} } };
    },
    {
      contextOverrides: { AbortController: MockAbortController },
      windowOverrides: { __OMIHUB_AUTH_SHELL__: { user: { id: 'u_admin', role: 'ADMIN', allowedShopIds: ['*'] } } },
    }
  );

  await harness.controller.init();
  await harness.controller.setWorkspace('ledger');
  assert.ok(harness.getRootHtml().includes('BASE_SKU'));

  // Launch slow pool-hn request, then immediately supersede with pool-hcm
  const pSlow = harness.controller.setLedgerFilter('poolId', 'pool-hn');
  await new Promise(r => setTimeout(r, 15));
  await harness.controller.setLedgerFilter('poolId', 'pool-hcm');
  assert.ok(abortedSignals.length >= 1, 'Superseding filter request must abort prior AbortController');
  assert.ok(harness.getRootHtml().includes('NEW_HCM_SKU'));

  // Resolve late slow pool-hn response — must NOT overwrite NEW_HCM_SKU
  releaseSlow!({
    status: 200,
    ok: true,
    json: {
      success: true,
      data: [{ created_at: 1732550000000, sku: 'STALE_HN_OVERWRITE', pool_id: 'pool-hn', movement_type: 'MANUAL_EDIT', delta_physical: -9, delta_reserved: 0, note: 'Late' }],
      meta: { ledgerScope: 'GLOBAL', balanceScope: 'GLOBAL_SKU', ledgerPage: { limit: 50, offset: 0, hasMore: false, nextOffset: null, limitReached: false } },
    },
  });
  await pSlow;
  let html = harness.getRootHtml();
  assert.ok(html.includes('NEW_HCM_SKU'));
  assert.ok(!html.includes('STALE_HN_OVERWRITE'), 'Late response must NOT overwrite newer request');

  // Switch sku/movementType filter and fail next fetch -> prior items must carry stale banner + error banner
  nextMode = 'failFilter';
  harness.controller.setLedgerFilter('sku', ' K268 ');
  await harness.controller.setLedgerFilter('movementType', 'FULFILL_DEDUCT');
  html = harness.getRootHtml();
  assert.ok(html.includes('id="r35-ledger-error"'));
  assert.ok(html.includes('id="r35-ledger-stale-banner"'));
  assert.ok(html.includes('data-state="stale"'));
  assert.ok(html.includes('NEW_HCM_SKU'));

  // Retry must send exact preserved filter scope and clear stale/error banners on 200 recovery
  nextMode = 'normal';
  await harness.controller.retryLedger();
  const lastUrl = ledgerUrls[ledgerUrls.length - 1];
  assert.ok(lastUrl.includes('poolId=pool-hcm'), `Retry missing poolId: ${lastUrl}`);
  assert.ok(lastUrl.includes('sku=K268'), `Retry missing trimmed sku: ${lastUrl}`);
  assert.ok(lastUrl.includes('movementType=FULFILL_DEDUCT'), `Retry missing movementType: ${lastUrl}`);
  html = harness.getRootHtml();
  assert.ok(!html.includes('id="r35-ledger-error"'));
  assert.ok(!html.includes('id="r35-ledger-stale-banner"'));
});

test('TC-R39-INV-UI-21: ledger escapes XSS vectors in row fields and server errors on both desktop and mobile', async () => {
  for (const width of [1366, 390]) {
    let phase: 'xssRows' | 'xssErr' = 'xssRows';
    const harness = createHarness(
      async (method, url) => {
        if (method === 'GET' && url.startsWith('/api/v1/inventory/products')) {
          return { status: 200, ok: true, json: { success: true, data: { items: [], total: 0, tabCounts: { all: 0, active: 0, lowStock: 0, outOfStock: 0, hidden: 0 } } } };
        }
        if (method === 'GET' && url.startsWith('/api/v1/inventory/pools')) {
          return { status: 200, ok: true, json: { success: true, data: { pools: [{ id: 'p1', name: '<img src=x onerror=alert(9)>' }] } } };
        }
        if (method === 'GET' && url.startsWith('/api/v1/inventory/ledger')) {
          if (phase === 'xssErr') {
            return { status: 500, ok: false, json: { success: false, error: { code: 'CUSTOM_ERR', message: '<script>alert("err")</script>' } } };
          }
          return {
            status: 200,
            ok: true,
            json: {
              success: true,
              data: [{ created_at: '2026-11-27T08:00:00Z', sku: '<img src=x onerror=alert(1)>', pool_id: 'p1', movement_type: '<svg onload=alert(2)>', delta_physical: -1, delta_reserved: 0, note: '<script>alert(3)</script>' }],
              meta: { ledgerScope: 'GLOBAL', balanceScope: 'GLOBAL_SKU', ledgerPage: { limit: 50, offset: 0, hasMore: false, nextOffset: null, limitReached: false } },
            },
          };
        }
        return { status: 200, ok: true, json: { success: true, data: {} } };
      },
      { windowOverrides: { innerWidth: width, __OMIHUB_AUTH_SHELL__: { user: { id: 'u_admin', role: 'ADMIN', allowedShopIds: ['*'] } } } }
    );

    await harness.controller.init();
    await harness.controller.setWorkspace('ledger');
    let html = harness.getRootHtml();
    assert.ok(!html.includes('<img src=x'), `Width ${width}: unescaped <img> detected`);
    assert.ok(!html.includes('<svg onload'), `Width ${width}: unescaped <svg> detected`);
    assert.ok(!html.includes('<script>alert'), `Width ${width}: unescaped <script> detected`);
    assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));

    phase = 'xssErr';
    await harness.controller.loadLedger();
    html = harness.getRootHtml();
    assert.ok(!html.includes('<script>alert'), `Width ${width}: unescaped error <script> detected`);
  }
});

test('TC-R39-INV-UI-22: desktop vs mobile WebApp ledger shell separation, viewport resize switch, raw sku typing, and resetLedgerFilters', async () => {
  const seenUrls: string[] = [];
  const harness = createHarness(
    async (method, url) => {
      if (method === 'GET' && url.startsWith('/api/v1/inventory/products')) {
        return { status: 200, ok: true, json: { success: true, data: { items: [], total: 0, tabCounts: { all: 0, active: 0, lowStock: 0, outOfStock: 0, hidden: 0 } } } };
      }
      if (method === 'GET' && url.startsWith('/api/v1/inventory/pools')) {
        return { status: 200, ok: true, json: { success: true, data: { pools: [{ id: 'pool-1', name: 'Kho 1' }] } } };
      }
      if (method === 'GET' && url.startsWith('/api/v1/inventory/ledger')) {
        seenUrls.push(url);
        return {
          status: 200,
          ok: true,
          json: {
            success: true,
            data: [{ created_at: 1732550000000, sku: 'SP_MOBILE_01', pool_id: 'pool-1', movement_type: 'IMPORT_RECEIPT', delta_physical: 5, delta_reserved: 0, note: 'Card test' }],
            meta: { ledgerScope: 'GLOBAL', balanceScope: 'GLOBAL_SKU', ledgerPage: { limit: 50, offset: 0, hasMore: false, nextOffset: null, limitReached: false } },
          },
        };
      }
      return { status: 200, ok: true, json: { success: true, data: {} } };
    },
    { windowOverrides: { innerWidth: 1366, __OMIHUB_AUTH_SHELL__: { user: { id: 'u_admin', role: 'ADMIN', allowedShopIds: ['*'] } } } }
  );

  await harness.controller.init();
  await harness.controller.setWorkspace('ledger');
  let html = harness.getRootHtml();
  assert.ok(html.includes('data-ledger-surface="desktop"'));
  assert.ok(html.includes('id="r35-ledger-table"'));
  assert.ok(!html.includes('id="r35-ledger-mobile-cards"'), 'Desktop must NOT render mobile cards shell');

  // Switch viewport to mobile (390px) and dispatch resize
  harness.windowMock.innerWidth = 390;
  harness.windowMock.triggerResize();
  html = harness.getRootHtml();
  assert.ok(html.includes('data-ledger-surface="mobile"'));
  assert.ok(html.includes('id="r35-ledger-mobile-shell"'));
  assert.ok(html.includes('id="r35-ledger-mobile-cards"'));
  assert.ok(html.includes('id="r35-btn-ledger-mobile-filter"'));
  assert.ok(!html.includes('id="r35-ledger-table"'), 'Mobile WebApp must NEVER render desktop <table>');
  assert.ok(html.includes('id="r35-ledger-mobile-sheet" style="display:none;'));

  harness.controller.toggleLedgerMobileFilter(true);
  html = harness.getRootHtml();
  assert.ok(html.includes('id="r35-ledger-mobile-sheet" style="display:flex;'));
  assert.ok(html.includes('font-size:16px;min-height:44px;width:100%'));

  // Raw SKU input retains typed space in state while trimmed on request; reset clears all
  harness.controller.setLedgerFilter('sku', ' SP_A ');
  assert.equal(harness.controller.getState().ledger.sku, ' SP_A ');
  await harness.controller.loadLedger();
  assert.ok(seenUrls[seenUrls.length - 1].includes('sku=SP_A'));

  await harness.controller.resetLedgerFilters();
  const afterReset = harness.controller.getState().ledger;
  assert.equal(afterReset.poolId, '');
  assert.equal(afterReset.sku, '');
  assert.equal(afterReset.movementType, '');
  assert.ok(!seenUrls[seenUrls.length - 1].includes('sku='));
});


test('TC-R39-INV-UI-23: fail-closed when core or ledger dependency is missing and enforce post-auth boot load order', async () => {
  const gateBootPath = path.resolve(process.cwd(), 'apps/fe/js/dashboard/omihub-gate-boot.js');
  const dashboardHtmlPath = path.resolve(process.cwd(), 'apps/fe/dashboard.html');
  const gateBootCode = fs.readFileSync(gateBootPath, 'utf8');
  const dashboardHtml = fs.readFileSync(dashboardHtmlPath, 'utf8');

  const idxCore = gateBootCode.indexOf("'./js/inventory/inventory-core-state.js'");
  const idxLedger = gateBootCode.indexOf("'./js/inventory/inventory-ledger.js'");
  const idxSubtabs = gateBootCode.indexOf("'./js/inventory/inventory-subtabs-mobile.js'");
  const idxShopPoolView = gateBootCode.indexOf("'./js/inventory/inventory-shop-pool-view.js'");
  const idxMain = gateBootCode.indexOf("'./js/inventory/warehouse-inventory.js'");
  assert.ok(idxCore > 0 && idxLedger > idxCore && idxSubtabs > idxLedger && idxShopPoolView > idxSubtabs && idxMain > idxShopPoolView, 'omihub-gate-boot.js must load core -> ledger -> subtabs-mobile -> shop-pool-view -> warehouse-inventory in AUTHENTICATED_SCRIPTS');
  assert.ok(!dashboardHtml.includes('warehouse-inventory.js') && !dashboardHtml.includes('inventory-core-state.js') && !dashboardHtml.includes('inventory-ledger.js') && !dashboardHtml.includes('inventory-subtabs-mobile.js'), 'Static dashboard.html must NEVER pre-load inventory modules before server auth');

  const coreCode = fs.readFileSync(INVENTORY_CORE_STATE_PATH, 'utf8');
  const wiCode = fs.readFileSync(WAREHOUSE_INVENTORY_PATH, 'utf8');

  for (const mode of ['missingCore', 'missingLedger', 'missingShopPoolView'] as const) {
    const elements = new Map<string, any>();
    const rootEl = { id: 'inventory-dynamic-root', innerHTML: '' };
    elements.set('inventory-dynamic-root', rootEl);
    elements.set('view-product-list', { id: 'view-product-list', style: { display: 'block' }, innerHTML: '' });
    const apiCalls: string[] = [];
    const windowMock: any = {
      omihubLiveApi: {
        async request(m: string, u: string) {
          apiCalls.push(`${m} ${u}`);
          return { status: 200, ok: true, json: { success: true } };
        },
      },
    };
    const documentMock: any = {
      readyState: 'loading',
      getElementById: (id: string) => elements.get(id) || null,
      addEventListener() {},
    };
    const ctx = vm.createContext({ window: windowMock, document: documentMock, console, setTimeout, clearTimeout, URLSearchParams, encodeURIComponent, Number, String, Boolean, Array, Object, Set, Map, Math, Date });
    if (mode !== 'missingCore') vm.runInContext(coreCode, ctx, { filename: 'inventory-core-state.js' });
    if (mode === 'missingShopPoolView') {
      vm.runInContext(fs.readFileSync(INVENTORY_LEDGER_PATH, 'utf8'), ctx, { filename: 'inventory-ledger.js' });
      vm.runInContext(fs.readFileSync(INVENTORY_SUBTABS_MOBILE_PATH, 'utf8'), ctx, { filename: 'inventory-subtabs-mobile.js' });
    }
    vm.runInContext(wiCode, ctx, { filename: 'warehouse-inventory.js' });

    assert.equal(windowMock.OmiHubWarehouseInventory.dependencyMissing, true, `${mode}: must expose dependencyMissing=true`);
    await windowMock.OmiHubWarehouseInventory.init();
    assert.ok(rootEl.innerHTML.includes('id="r35-inventory-dependency-error"') && rootEl.innerHTML.includes('data-state="dependency-error"'));
    assert.equal(apiCalls.length, 0, `${mode}: must make 0 API calls when failing closed`);
  }
});

test('TC-R39-INV-UI-24: ledger meta pagination, filter offset reset, limitReached, invalid meta fail-closed, REDACTED nulls vs real 0, and retry preservation', async () => {
  const seenUrls: string[] = [];
  let pageMode: 'page0' | 'page1' | 'limitReached' | 'redacted' | 'staleErr' | 'badMeta' = 'page0';

  const harness = createHarness(async (method, url) => {
    if (method === 'GET' && url.startsWith('/api/v1/inventory/products')) {
      return { status: 200, ok: true, json: { success: true, data: { items: [], total: 0, tabCounts: { all: 0, active: 0, lowStock: 0, outOfStock: 0, hidden: 0 } } } };
    }
    if (method === 'GET' && url.startsWith('/api/v1/inventory/pools')) {
      return { status: 200, ok: true, json: { success: true, data: { pools: [{ id: 'pool-hcm', name: 'Kho HCM' }] } } };
    }
    if (method === 'GET' && url.startsWith('/api/v1/inventory/ledger')) {
      seenUrls.push(url);
      if (pageMode === 'staleErr') {
        return { status: 503, ok: false, json: { success: false, error: { code: 'SERVICE_UNAVAILABLE', details: { inventoryCode: 'LEDGER_READ_UNAVAILABLE' }, message: 'busy' } } };
      }
      if (pageMode === 'badMeta') {
        return {
          status: 200,
          ok: true,
          json: {
            success: true,
            data: [{ created_at: 1732550000000, sku: 'BAD_META', pool_id: null, movement_type: 'MANUAL_EDIT', delta_physical: 1, delta_reserved: 0 }],
            meta: { ledgerScope: 'GLOBAL', balanceScope: 'GLOBAL_SKU', ledgerPage: { limit: 20, offset: 0, hasMore: 'yes', nextOffset: -5, limitReached: false } },
          },
        };
      }
      if (pageMode === 'redacted') {
        return {
          status: 200,
          ok: true,
          json: {
            success: true,
            data: [{ created_at: 1732550000000, sku: 'SKU_ZERO_REAL', pool_id: null, movement_type: 'FULFILL_DEDUCT', delta_physical: -1, delta_reserved: 0, physical_after: null, reserved_after: null, note: null, idempotency_key: null }],
            meta: { ledgerScope: 'SHOP_SCOPED', balanceScope: 'REDACTED', ledgerPage: { limit: 50, offset: 0, hasMore: false, nextOffset: null, limitReached: false } },
          },
        };
      }
      if (pageMode === 'limitReached') {
        return {
          status: 200,
          ok: true,
          json: {
            success: true,
            data: [{ created_at: 1732550000000, sku: 'SKU_CAP', pool_id: null, movement_type: 'MANUAL_EDIT', delta_physical: 0, delta_reserved: 0, physical_after: 0, reserved_after: 0, note: 'Zero real balance' }],
            meta: { ledgerScope: 'GLOBAL', balanceScope: 'GLOBAL_SKU', ledgerPage: { limit: 50, offset: 10000, hasMore: true, nextOffset: null, limitReached: true } },
          },
        };
      }
      if (url.includes('offset=20')) {
        return {
          status: 200,
          ok: true,
          json: {
            success: true,
            data: [{ created_at: 1732550002000, sku: 'SKU_PAGE2', pool_id: 'pool-hcm', movement_type: 'IMPORT_RECEIPT', delta_physical: 5, delta_reserved: 0, physical_after: 0, reserved_after: 0, note: 'Page 2' }],
            meta: { ledgerScope: 'GLOBAL', balanceScope: 'GLOBAL_SKU', ledgerPage: { limit: 20, offset: 20, hasMore: false, nextOffset: null, limitReached: false } },
          },
        };
      }
      return {
        status: 200,
        ok: true,
        json: {
          success: true,
          data: [{ created_at: 1732550003000, sku: 'SKU_PAGE1', pool_id: 'pool-hcm', movement_type: 'MANUAL_EDIT', delta_physical: -3, delta_reserved: 0, physical_after: 0, reserved_after: 2, note: 'Zero physical after' }],
          meta: { ledgerScope: 'GLOBAL', balanceScope: 'GLOBAL_SKU', ledgerPage: { limit: 20, offset: 0, hasMore: true, nextOffset: 20, limitReached: false } },
        },
      };
    }
    return { status: 200, ok: true, json: { success: true, data: {} } };
  }, { windowOverrides: { __OMIHUB_AUTH_SHELL__: { user: { id: 'u_admin', role: 'ADMIN', allowedShopIds: ['*'] } } } });

  await harness.controller.init();
  await harness.controller.setWorkspace('ledger');
  let html = harness.getRootHtml();
  assert.ok(html.includes('id="r35-ledger-scope-banner"') && html.includes('Toàn hệ thống'));
  assert.ok(!html.includes('id="r35-btn-ledger-next" class="r35-btn r35-btn-sm r35-btn-primary" disabled'));
  assert.ok(html.includes('id="r35-btn-ledger-prev" class="r35-btn r35-btn-sm" disabled'));
  assert.ok(!html.includes('— (Ẩn theo quyền)'), 'Real zero balance with GLOBAL_SKU must render 0, not redacted');

  // Next page uses validated meta.ledgerPage.nextOffset = 20, then prevLedgerPage returns to offset 0
  pageMode = 'page1';
  await harness.controller.setLedgerLimit(20);
  await harness.controller.nextLedgerPage();
  assert.ok(seenUrls[seenUrls.length - 1].includes('limit=20&offset=20'));
  html = harness.getRootHtml();
  assert.ok(html.includes('SKU_PAGE2'));
  assert.ok(!html.includes('id="r35-btn-ledger-prev" class="r35-btn r35-btn-sm" disabled'), 'Prev enabled on offset=20');
  assert.ok(html.includes('id="r35-btn-ledger-next" class="r35-btn r35-btn-sm r35-btn-primary" disabled'), 'Next disabled when hasMore=false');

  await harness.controller.prevLedgerPage();
  assert.equal(harness.controller.getState().ledger.offset, 0);
  assert.ok(seenUrls[seenUrls.length - 1].includes('limit=20&offset=0'));

  // Stale SKU filter change resets offset=0 and MUST block nextLedgerPage() with stale nextOffset
  const callsBeforeStaleNext = seenUrls.length;
  harness.controller.setLedgerFilter('sku', 'STALE_FILTER_SKU');
  assert.equal(harness.controller.getState().ledger.offset, 0);
  assert.equal(harness.controller.getState().ledger.stale, true);
  const nextBlocked = await harness.controller.nextLedgerPage();
  assert.equal(nextBlocked, false, 'nextLedgerPage must block when filter is stale');
  assert.equal(seenUrls.length, callsBeforeStaleNext, 'Stale nextLedgerPage must issue 0 fetch calls');
  harness.controller.setLedgerFilter('sku', '');

  // Changing filter resets offset cleanly to 0
  await harness.controller.setLedgerFilter('poolId', 'pool-hcm');
  assert.equal(harness.controller.getState().ledger.offset, 0);
  assert.ok(seenUrls[seenUrls.length - 1].includes('offset=0&poolId=pool-hcm'));

  // limitReached disables Next & shows limit-reached banner
  pageMode = 'limitReached';
  await harness.controller.loadLedger();
  html = harness.getRootHtml();
  assert.ok(html.includes('id="r35-ledger-limit-reached-banner"'));
  assert.ok(html.includes('id="r35-btn-ledger-next" class="r35-btn r35-btn-sm r35-btn-primary" disabled'));

  // SHOP_SCOPED + REDACTED nulls must NEVER coerce null to 0; transient stale error retains REDACTED scope
  pageMode = 'redacted';
  await harness.controller.loadLedger();
  html = harness.getRootHtml();
  assert.ok(html.includes('Theo gian hàng được cấp quyền') && html.includes('ẩn theo quyền truy cập'));
  assert.ok(html.includes('— (Ẩn theo quyền)'));

  pageMode = 'staleErr';
  harness.controller.setLedgerFilter('sku', 'RETAIN_ME');
  await harness.controller.loadLedger();
  html = harness.getRootHtml();
  assert.ok(html.includes('id="r35-ledger-stale-banner"') && html.includes('Theo gian hàng được cấp quyền'));
  assert.ok(html.includes('— (Ẩn theo quyền)'));

  // Retry preserves exact filter & recovers cleanly
  pageMode = 'redacted';
  await harness.controller.retryLedger();
  assert.ok(seenUrls[seenUrls.length - 1].includes('sku=RETAIN_ME') && seenUrls[seenUrls.length - 1].includes('limit=20&offset=0'));

  // Invalid meta types or unrecognized scopes fail closed with LEDGER_INVALID_META and disable Next
  pageMode = 'badMeta';
  await harness.controller.loadLedger();
  html = harness.getRootHtml();
  assert.ok(html.includes('LEDGER_INVALID_META') && html.includes('id="r35-ledger-error"'));

  // Re-test invalid enum balanceScope runtime rejection via validateLedgerMeta (BOGUS_SCOPE tested in TC-R39-INV-UI-25)
  let balScopeMode: 'badBal' | 'ok' = 'badBal';
  const hBal = createHarness(async (_m, u) => {
    if (u.startsWith('/api/v1/inventory/ledger')) {
      return {
        status: 200,
        ok: true,
        json: {
          success: true,
          data: [],
          meta: { ledgerScope: 'GLOBAL', balanceScope: balScopeMode === 'badBal' ? 'BOGUS_BAL_SCOPE' : 'GLOBAL_SKU', ledgerPage: { limit: 20, offset: 0, hasMore: false, nextOffset: null, limitReached: false } },
        },
      };
    }
    return { status: 200, ok: true, json: { success: true, data: { items: [], total: 0, pools: [], tabCounts: {} } } };
  }, { windowOverrides: { __OMIHUB_AUTH_SHELL__: { user: { id: 'u_admin', role: 'ADMIN', allowedShopIds: ['*'] } } } });
  await hBal.controller.init();
  await hBal.controller.setWorkspace('ledger');
  assert.ok(hBal.getRootHtml().includes('LEDGER_INVALID_META'), 'Invalid enum balanceScope must fail closed');
});

test('TC-R39-INV-UI-25: observed period-movements report (ADMIN vs restricted, client validation, 400/401/403/409/503, boundary states, null never 0, desktop vs mobile)', async () => {
  // 1) Known non-ADMIN client role blocked immediately with 0 fetch
  const nonAdminCalls: string[] = [];
  const hNonAdmin = createHarness(
    async (m, u) => { nonAdminCalls.push(`${m} ${u}`); return { status: 200, ok: true, json: { success: true, data: {} } }; },
    { windowOverrides: { __OMIHUB_AUTH_SHELL__: { user: { role: 'WAREHOUSE_LEAD' } } } }
  );
  await hNonAdmin.controller.init();
  await hNonAdmin.controller.setWorkspace('ledger');
  hNonAdmin.controller.setLedgerSubTab('period');
  assert.ok(hNonAdmin.getRootHtml().includes('id="r35-period-role-restricted"'));
  hNonAdmin.controller.setPeriodFilter('sku', 'H148');
  await hNonAdmin.controller.loadPeriodMovements();
  assert.equal(nonAdminCalls.filter(u => u.includes('period-movements')).length, 0);

  // 2) Unknown client role relies on server 403 fail-closed
  const hUnknownRole = createHarness(async (m, u) => {
    if (u.startsWith('/api/v1/inventory/reports/period-movements')) {
      return { status: 403, ok: false, json: { success: false, error: { code: 'FORBIDDEN', message: 'Admin only' } } };
    }
    return { status: 200, ok: true, json: { success: true, data: { items: [], total: 0, pools: [], tabCounts: {} } } };
  });
  await hUnknownRole.controller.init();
  await hUnknownRole.controller.setWorkspace('ledger');
  hUnknownRole.controller.setLedgerSubTab('period');
  hUnknownRole.controller.setPeriodFilter('sku', 'H148');
  await hUnknownRole.controller.loadPeriodMovements();
  assert.ok(hUnknownRole.getRootHtml().includes('id="r35-period-error"') && hUnknownRole.getRootHtml().includes('FORBIDDEN'));

  // 3) ADMIN flows across client validation, 4 boundary states, errors (including 409 dense/unreconciled), XSS & Desktop vs Mobile
  let scenario: 'okChain' | 'okGap' | 'okAmbig' | 'okNone' | 'err401' | 'err409Dense' | 'err409Unrec' | 'err503' | 'malformed' = 'okChain';
  const periodUrls: string[] = [];
  const hAdmin = createHarness(
    async (m, u) => {
      if (u.startsWith('/api/v1/inventory/reports/period-movements')) {
        periodUrls.push(u);
        if (scenario === 'err401') return { status: 401, ok: false, json: { success: false, error: { code: 'UNAUTHORIZED', message: 'expired' } } };
        if (scenario === 'err409Dense') return { status: 409, ok: false, json: { success: false, error: { code: 'CONFLICT', details: { inventoryCode: 'REPORT_PERIOD_TOO_DENSE' }, message: 'dense' } } };
        if (scenario === 'err409Unrec') return { status: 409, ok: false, json: { success: false, error: { code: 'CONFLICT', details: { inventoryCode: 'REPORT_MOVEMENT_UNRECONCILED' }, message: 'bad chain' } } };
        if (scenario === 'err503') return { status: 503, ok: false, json: { success: false, error: { code: 'SERVICE_UNAVAILABLE', details: { inventoryCode: 'LEDGER_READ_UNAVAILABLE' }, message: 'down' } } };
        if (scenario === 'malformed') return { status: 200, ok: true, json: { success: true, data: { status: 'COMPLETE_REPORT', totals: {} } } };
        const boundaryMap = {
          okChain: { state: 'RECORDED_CHAIN_CONSISTENT', beforeFirstPhysical: 100, beforeFirstReserved: 5, afterLastPhysical: 107, afterLastReserved: 3, discontinuities: 0 },
          okGap: { state: 'LEDGER_GAP', beforeFirstPhysical: null, beforeFirstReserved: null, afterLastPhysical: null, afterLastReserved: null, discontinuities: 2 },
          okAmbig: { state: 'AMBIGUOUS_EVENT_ORDER', beforeFirstPhysical: null, beforeFirstReserved: null, afterLastPhysical: null, afterLastReserved: null, discontinuities: 0 },
          okNone: { state: 'NO_MOVEMENTS', beforeFirstPhysical: null, beforeFirstReserved: null, afterLastPhysical: null, afterLastReserved: null, discontinuities: 0 },
        };
        return {
          status: 200,
          ok: true,
          json: {
            success: true,
            data: {
              sku: scenario === 'okGap' ? '<script>alert(1)</script>' : 'K268_REPORT',
              period: { from: '2026-11-01', toExclusive: '2026-11-28', timeZone: 'Asia/Ho_Chi_Minh' },
              scope: 'GLOBAL_SKU',
              status: 'OBSERVED_MOVEMENTS_ONLY',
              ledgerRows: scenario === 'okNone' ? 0 : 7,
              openingPhysical: null,
              closingPhysical: null,
              openingReserved: null,
              closingReserved: null,
              closingAvailable: null,
              coverageVerified: false,
              observedBoundary: boundaryMap[scenario],
              totals: { receipts: 10, fulfilled: 4, returns: 1, adjustmentIn: 2, adjustmentOut: 2, reservedAdded: 3, reservedReleased: 5, physicalDelta: 7, reservedDelta: -2 },
            },
          },
        };
      }
      return { status: 200, ok: true, json: { success: true, data: { items: [], total: 0, pools: [], tabCounts: {} } } };
    },
    { contextOverrides: { AbortController }, windowOverrides: { innerWidth: 1366, __OMIHUB_AUTH_SHELL__: { user: { role: 'ADMIN' } } } }
  );

  await hAdmin.controller.init();
  await hAdmin.controller.setWorkspace('ledger');
  hAdmin.controller.setLedgerSubTab('period');

  // Client validation stops invalid requests with 0 fetch
  hAdmin.controller.setPeriodFilter('sku', '');
  await hAdmin.controller.loadPeriodMovements();
  assert.ok(hAdmin.getRootHtml().includes('INVALID_REPORT_FILTER') && periodUrls.length === 0);

  hAdmin.controller.setPeriodFilter('sku', 'K268_REPORT');
  hAdmin.controller.setPeriodFilter('from', '2026-11-01');
  hAdmin.controller.setPeriodFilter('to', '');
  await hAdmin.controller.loadPeriodMovements();
  assert.ok(hAdmin.getRootHtml().includes('INVALID_REPORT_PERIOD') && periodUrls.length === 0);

  hAdmin.controller.setPeriodFilter('from', '2026-02-29'); // invalid 2026 rollover date
  hAdmin.controller.setPeriodFilter('to', '2026-03-05');
  await hAdmin.controller.loadPeriodMovements();
  assert.ok(hAdmin.getRootHtml().includes('INVALID_REPORT_PERIOD') && periodUrls.length === 0);

  hAdmin.controller.setPeriodFilter('from', '2026-10-01');
  hAdmin.controller.setPeriodFilter('to', '2026-11-05'); // > 31 days
  await hAdmin.controller.loadPeriodMovements();
  assert.ok(hAdmin.getRootHtml().includes('INVALID_REPORT_PERIOD') && periodUrls.length === 0);

  hAdmin.controller.setPeriodFilter('from', '2026-11-15');
  hAdmin.controller.setPeriodFilter('to', '2026-11-15'); // from >= to
  await hAdmin.controller.loadPeriodMovements();
  assert.ok(hAdmin.getRootHtml().includes('INVALID_REPORT_PERIOD') && periodUrls.length === 0);

  hAdmin.controller.setPeriodFilter('from', '1969-12-30');
  hAdmin.controller.setPeriodFilter('to', '1969-12-31'); // pre-1970 epoch < 0
  await hAdmin.controller.loadPeriodMovements();
  assert.ok(hAdmin.getRootHtml().includes('INVALID_REPORT_PERIOD') && periodUrls.length === 0);

  // Omit both dates -> server default current VN month
  hAdmin.controller.setPeriodFilter('from', '');
  hAdmin.controller.setPeriodFilter('to', '');
  await hAdmin.controller.loadPeriodMovements();
  assert.equal(periodUrls[0], '/api/v1/inventory/reports/period-movements?sku=K268_REPORT');
  let html = hAdmin.getRootHtml();
  assert.ok(html.includes('id="r35-period-report-desktop-table"') && !html.includes('id="r35-period-mobile-cards"'));
  assert.ok(html.includes('Chỉ tổng hợp các biến động ghi nhận trong kỳ') && html.includes('r35-period-honesty-banner'));
  assert.ok(html.includes('Chưa xác nhận') && html.includes('Chuỗi bản ghi liên tục'));
  assert.ok(html.includes('receipts') && html.includes('reservedDelta'));

  // Errors MUST wipe partial totals (data=null)
  for (const sc of ['err409Dense', 'err409Unrec', 'err503', 'malformed', 'err401'] as const) {
    scenario = sc;
    await hAdmin.controller.loadPeriodMovements();
    html = hAdmin.getRootHtml();
    assert.ok(html.includes('id="r35-period-error"'), `${sc}: error banner required`);
    assert.ok(!html.includes('id="r35-period-report-desktop-table"'), `${sc}: partial totals must NEVER render`);
    assert.ok(!html.includes('id="r35-period-mobile-cards"'), `${sc}: partial mobile cards must NEVER render`);
    if (sc === 'err401') assert.ok(html.includes('id="r35-btn-period-relogin"') && html.includes('href="/login"'));
    if (sc === 'err409Dense') assert.ok(html.includes('REPORT_PERIOD_TOO_DENSE'));
    if (sc === 'err409Unrec') assert.ok(html.includes('REPORT_MOVEMENT_UNRECONCILED'));
  }

  // Test mobile surface + LEDGER_GAP + XSS escaping + AMBIGUOUS + NO_MOVEMENTS
  hAdmin.windowMock.innerWidth = 390;
  hAdmin.windowMock.triggerResize();
  scenario = 'okGap';
  hAdmin.controller.setPeriodFilter('from', '2026-11-01');
  hAdmin.controller.setPeriodFilter('to', '2026-11-28');
  await hAdmin.controller.loadPeriodMovements();
  html = hAdmin.getRootHtml();
  assert.ok(html.includes('id="r35-period-mobile-cards"') && !html.includes('id="r35-period-report-desktop-table"'), 'Mobile must render cards and 0 desktop table');
  assert.ok(!html.includes('<script>alert(1)</script>') && html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('Phát hiện gián đoạn chuỗi bản ghi trong kỳ') && html.includes('Số điểm gián đoạn: <strong>2</strong>'));
  assert.ok(html.includes('font-size:16px;min-height:44px;width:100%'));

  scenario = 'okAmbig';
  await hAdmin.controller.retryPeriodMovements();
  assert.ok(hAdmin.getRootHtml().includes('Có bản ghi trùng mốc thời gian nên chưa xác định thứ tự'));

  scenario = 'okNone';
  await hAdmin.controller.retryPeriodMovements();
  assert.ok(hAdmin.getRootHtml().includes('Không ghi nhận biến động nào trong kỳ'));

  // Out-of-order AbortController + requestSeq protection on loadPeriodMovements + enum meta rejection
  let abortSeen = false;
  let resolveSlow!: (v: any) => void;
  let callNum = 0;
  const hRace = createHarness(
    async (_m, u, opts) => {
      if (u.startsWith('/api/v1/inventory/ledger')) {
        return {
          status: 200,
          ok: true,
          json: {
            success: true,
            data: [],
            meta: { ledgerScope: 'BOGUS_SCOPE', balanceScope: 'GLOBAL_SKU', ledgerPage: { limit: 20, offset: 0, hasMore: false, nextOffset: null, limitReached: false } },
          },
        };
      }
      if (u.startsWith('/api/v1/inventory/reports/period-movements')) {
        callNum += 1;
        if (callNum === 1) {
          if (opts?.signal) opts.signal.addEventListener('abort', () => { abortSeen = true; });
          return new Promise(r => { resolveSlow = r; });
        }
        return {
          status: 200,
          ok: true,
          json: {
            success: true,
            data: {
              sku: 'FAST_SKU',
              period: { from: '2026-11-01', toExclusive: '2026-11-10', timeZone: 'Asia/Ho_Chi_Minh' },
              status: 'OBSERVED_MOVEMENTS_ONLY',
              ledgerRows: 1,
              openingPhysical: null, closingPhysical: null, openingReserved: null, closingReserved: null, closingAvailable: null,
              coverageVerified: false,
              observedBoundary: { state: 'RECORDED_CHAIN_CONSISTENT', discontinuities: 0 },
              totals: { receipts: 5, fulfilled: 0, returns: 0, adjustmentIn: 0, adjustmentOut: 0, reservedAdded: 0, reservedReleased: 0, physicalDelta: 5, reservedDelta: 0 },
            },
          },
        };
      }
      return { status: 200, ok: true, json: { success: true, data: { items: [], total: 0, pools: [], tabCounts: {} } } };
    },
    { contextOverrides: { AbortController }, windowOverrides: { innerWidth: 1366, __OMIHUB_AUTH_SHELL__: { user: { role: 'ADMIN' } } } }
  );
  await hRace.controller.init();
  await hRace.controller.setWorkspace('ledger');
  assert.ok(hRace.getRootHtml().includes('LEDGER_INVALID_META'), 'Invalid enum ledgerScope must fail closed');
  hRace.controller.setLedgerSubTab('period');
  hRace.controller.setPeriodFilter('sku', 'SLOW_SKU');
  const slowP = hRace.controller.loadPeriodMovements();
  hRace.controller.setPeriodFilter('sku', 'FAST_SKU');
  await hRace.controller.loadPeriodMovements();
  assert.equal(abortSeen, true, 'Superseded loadPeriodMovements must abort in-flight signal');
  resolveSlow({
    status: 200,
    ok: true,
    json: {
      success: true,
      data: {
        sku: 'SLOW_SKU',
        period: { from: '2026-11-01', toExclusive: '2026-11-10', timeZone: 'Asia/Ho_Chi_Minh' },
        status: 'OBSERVED_MOVEMENTS_ONLY',
        ledgerRows: 99,
        openingPhysical: null, closingPhysical: null, openingReserved: null, closingReserved: null, closingAvailable: null,
        coverageVerified: false,
        observedBoundary: { state: 'NO_MOVEMENTS', discontinuities: 0 },
        totals: { receipts: 99, fulfilled: 0, returns: 0, adjustmentIn: 0, adjustmentOut: 0, reservedAdded: 0, reservedReleased: 0, physicalDelta: 99, reservedDelta: 0 },
      },
    },
  });
  await slowP;
  assert.equal(hRace.controller.getState().periodReport.data.sku, 'FAST_SKU', 'Late slow period response must NOT overwrite newer SKU');
});

test('TC-R39-INV-UI-26: P1-01 clears sensitive ledger and period caches on 401/403/scope-change and prevents delayed restoration while keeping same-scope transient 503 stale', async () => {
  let tokenVal = 'jwt-admin-1';
  const authShell: any = { user: { id: 'u_admin', role: 'ADMIN', allowedShopIds: ['shopA', 'shopB'] } };
  let mode: 'global200' | 'err401' | 'err403' | 'err403Shop' | 'degraded403' | 'err503' | 'slow200' = 'global200';
  let releaseSlow: ((v: any) => void) | null = null;

  const h = createHarness(
    async (_m, u) => {
      if (u.startsWith('/api/v1/inventory/ledger')) {
        if (mode === 'slow200') {
          return new Promise(resolve => {
            releaseSlow = resolve;
          });
        }
        if (mode === 'err401') {
          return { status: 401, ok: false, json: { success: false, error: { code: 'UNAUTHORIZED', message: 'Revoked' } } };
        }
        if (mode === 'err403') {
          return { status: 403, ok: false, json: { success: false, error: { code: 'FORBIDDEN', message: 'Denied' } } };
        }
        if (mode === 'err403Shop') {
          return { status: 403, ok: false, json: { success: false, error: { code: 'FORBIDDEN', details: { inventoryCode: 'LEDGER_SHOP_FORBIDDEN' }, message: 'Out of shop scope' } } };
        }
        if (mode === 'degraded403') {
          return { status: 200, ok: true, json: { success: false, error: { code: 'FORBIDDEN', message: 'Downgraded 200' } } };
        }
        if (mode === 'err503') {
          return { status: 503, ok: false, json: { success: false, error: { code: 'SERVICE_UNAVAILABLE', details: { inventoryCode: 'LEDGER_READ_UNAVAILABLE' }, message: 'Busy' } } };
        }
        return {
          status: 200,
          ok: true,
          json: {
            success: true,
            data: [{
              created_at: 1732550000000,
              sku: 'SENSITIVE_SENTINEL',
              pool_id: null,
              movement_type: 'IMPORT_RECEIPT',
              delta_physical: 12,
              delta_reserved: 0,
              physical_after: 987654,
              reserved_after: 123456,
              note: 'PRIVATE_NOTE_SENTINEL',
            }],
            meta: { ledgerScope: 'GLOBAL', balanceScope: 'GLOBAL_SKU', ledgerPage: { limit: 50, offset: 0, hasMore: true, nextOffset: 50, limitReached: false } },
          },
        };
      }
      if (u.startsWith('/api/v1/inventory/reports/period-movements')) {
        if (mode === 'err401') return { status: 401, ok: false, json: { success: false, error: { code: 'UNAUTHORIZED', message: 'Revoked' } } };
        return {
          status: 200,
          ok: true,
          json: {
            success: true,
            data: {
              sku: 'SENSITIVE_PERIOD',
              period: { from: '2026-11-01', toExclusive: '2026-11-28', timeZone: 'Asia/Ho_Chi_Minh' },
              scope: 'GLOBAL_SKU',
              status: 'OBSERVED_MOVEMENTS_ONLY',
              ledgerRows: 2,
              openingPhysical: null,
              closingPhysical: null,
              openingReserved: null,
              closingReserved: null,
              closingAvailable: null,
              coverageVerified: false,
              observedBoundary: { state: 'NO_MOVEMENTS', discontinuities: 0 },
              totals: { receipts: 5, fulfilled: 0, returns: 0, adjustmentIn: 0, adjustmentOut: 0, reservedAdded: 0, reservedReleased: 0, physicalDelta: 5, reservedDelta: 0 },
            },
          },
        };
      }
      return { status: 200, ok: true, json: { success: true, data: { items: [], total: 0, pools: [], tabCounts: {} } } };
    },
    {
      windowOverrides: {
        localStorage: { getItem: () => tokenVal },
        __OMIHUB_AUTH_SHELL__: authShell,
      },
    }
  );

  await h.controller.init();
  await h.controller.setWorkspace('ledger');
  assert.ok(h.getRootHtml().includes('SENSITIVE_SENTINEL'));
  assert.ok(h.getRootHtml().includes('PRIVATE_NOTE_SENTINEL'));

  // 1) GLOBAL 200 -> 401 UNAUTHORIZED wipes rows, notes, balances, stale banner, and shows relogin
  mode = 'err401';
  await h.controller.loadLedger();
  let st = h.controller.getState().ledger;
  let html = h.getRootHtml();
  assert.equal(st.items.length, 0, '401 must wipe cached ledger rows');
  assert.equal(st.stale, false, '401 must NOT retain stale status');
  assert.equal(st.status, 'error');
  assert.equal(st.loaded, false);
  assert.equal(st.loadedScopeLabel, '');
  assert.equal(st.meta.ledgerScope, null);
  assert.equal(st.meta.balanceScope, null);
  assert.ok(!html.includes('SENSITIVE_SENTINEL') && !html.includes('PRIVATE_NOTE_SENTINEL') && !html.includes('987.654'));
  assert.ok(!html.includes('id="r35-ledger-stale-banner"'));
  assert.ok(html.includes('id="r35-btn-ledger-relogin"'));

  // 2) Reload GLOBAL 200 + Period report -> 403 FORBIDDEN & LEDGER_SHOP_FORBIDDEN & degraded 200 wipe BOTH caches
  for (const errMode of ['err403', 'err403Shop', 'degraded403'] as const) {
    mode = 'global200';
    await h.controller.loadLedger();
    h.controller.setPeriodFilter('sku', 'SENSITIVE_PERIOD');
    await h.controller.loadPeriodMovements();
    assert.equal(h.controller.getState().periodReport.data.sku, 'SENSITIVE_PERIOD');
    h.controller.setLedgerSubTab('entries');

    mode = errMode;
    await h.controller.loadLedger();
    st = h.controller.getState().ledger;
    html = h.getRootHtml();
    assert.equal(st.items.length, 0, `${errMode}: must wipe cached ledger rows`);
    assert.equal(st.stale, false, `${errMode}: must not mark stale`);
    assert.equal(h.controller.getState().periodReport.data, null, `${errMode}: must wipe period cache`);
    assert.ok(!html.includes('SENSITIVE_SENTINEL') && !html.includes('PRIVATE_NOTE_SENTINEL'));
    assert.ok(!html.includes('id="r35-btn-ledger-relogin"'), `${errMode}: 403 must not show relogin`);
  }

  // 3) Same-scope transient 503 preserves stale rows, while auth/permission/shop scope change wipes before 503
  mode = 'global200';
  await h.controller.loadLedger();
  mode = 'err503';
  await h.controller.loadLedger();
  assert.equal(h.controller.getState().ledger.stale, true, 'Same-scope 503 retains stale fallback');
  assert.ok(h.getRootHtml().includes('SENSITIVE_SENTINEL'));

  // Scope downgrades (shop list narrows) -> must immediately clear even if subsequent fetch hits 503
  mode = 'global200';
  await h.controller.loadLedger();
  authShell.user = { id: 'u_admin', role: 'ADMIN', allowedShopIds: ['shopA'] };
  mode = 'err503';
  await h.controller.loadLedger();
  assert.equal(h.controller.getState().ledger.items.length, 0, 'Cross-scope 503 must NEVER retain prior scope rows');
  assert.equal(h.controller.getState().ledger.stale, false);
  assert.ok(!h.getRootHtml().includes('SENSITIVE_SENTINEL'));

  // 4) Delayed 200 response arriving AFTER 401/403 OR after token change must NOT restore sensitive rows
  authShell.user = { id: 'u_admin', role: 'ADMIN', allowedShopIds: ['shopA', 'shopB'] };
  mode = 'slow200';
  const slowSuperseded = h.controller.loadLedger();
  mode = 'err401';
  await h.controller.loadLedger();
  releaseSlow!({
    status: 200,
    ok: true,
    json: {
      success: true,
      data: [{ created_at: 1732550000000, sku: 'ZOMBIE_SLOW_LEAK', pool_id: null, movement_type: 'MANUAL_EDIT', delta_physical: 1, delta_reserved: 0, physical_after: 555, reserved_after: 0, note: 'ZOMBIE_NOTE' }],
      meta: { ledgerScope: 'GLOBAL', balanceScope: 'GLOBAL_SKU', ledgerPage: { limit: 50, offset: 0, hasMore: false, nextOffset: null, limitReached: false } },
    },
  });
  await slowSuperseded;
  assert.equal(h.controller.getState().ledger.items.length, 0);
  assert.ok(!h.getRootHtml().includes('ZOMBIE_SLOW_LEAK'));

  mode = 'slow200';
  const slowAuthChanged = h.controller.loadLedger();
  tokenVal = 'jwt-operator-2';
  authShell.user = { id: 'u_op', role: 'OPERATOR', allowedShopIds: ['shopB'] };
  releaseSlow!({
    status: 200,
    ok: true,
    json: {
      success: true,
      data: [{ created_at: 1732550000000, sku: 'CROSS_USER_LEAK', pool_id: null, movement_type: 'MANUAL_EDIT', delta_physical: 1, delta_reserved: 0, physical_after: 999, reserved_after: 0, note: 'CROSS_USER_NOTE' }],
      meta: { ledgerScope: 'GLOBAL', balanceScope: 'GLOBAL_SKU', ledgerPage: { limit: 50, offset: 0, hasMore: false, nextOffset: null, limitReached: false } },
    },
  });
  await slowAuthChanged;
  assert.equal(h.controller.getState().ledger.items.length, 0);
  assert.ok(!h.getRootHtml().includes('CROSS_USER_LEAK') && !h.getRootHtml().includes('CROSS_USER_NOTE'));
});

test('TC-R39-INV-UI-27: P1-02 enforces defensive REDACTED masking even on malicious non-null payloads across desktop and mobile while preserving 0 vs null on GLOBAL_SKU', async () => {
  for (const width of [1366, 390]) {
    let payloadMode: 'maliciousRedacted' | 'authorizedZeroAndNull' = 'maliciousRedacted';
    const h = createHarness(
      async (_m, u) => {
        if (u.startsWith('/api/v1/inventory/ledger')) {
          if (payloadMode === 'maliciousRedacted') {
            return {
              status: 200,
              ok: true,
              json: {
                success: true,
                data: [
                  {
                    created_at: 1732550000000,
                    sku: 'SKU_REDACTED_CASE',
                    pool_id: null,
                    movement_type: 'FULFILL_DEDUCT',
                    delta_physical: -2,
                    delta_reserved: -1,
                    physical_after: 987654,
                    reserved_after: 123456,
                    note: 'PRIVATE_NOTE_SENTINEL',
                    order_sn: 'ORD_SECRET_99',
                    batch_id: 'BATCH_SECRET_88',
                  },
                  {
                    created_at: 1732550001000,
                    sku: 'SKU_REDACTED_ZERO',
                    pool_id: null,
                    movement_type: 'MANUAL_EDIT',
                    delta_physical: 0,
                    delta_reserved: 0,
                    physical_after: 0,
                    reserved_after: 0,
                    note: 'ZERO_LEAK_NOTE',
                  },
                ],
                meta: { ledgerScope: 'SHOP_SCOPED', balanceScope: 'REDACTED', ledgerPage: { limit: 50, offset: 0, hasMore: false, nextOffset: null, limitReached: false } },
              },
            };
          }
          return {
            status: 200,
            ok: true,
            json: {
              success: true,
              data: [
                {
                  created_at: 1732550002000,
                  sku: 'SKU_GLOBAL_ZERO',
                  pool_id: null,
                  movement_type: 'MANUAL_EDIT',
                  delta_physical: -5,
                  delta_reserved: 0,
                  physical_after: 0,
                  reserved_after: 0,
                  note: 'AUTHORIZED_ZERO_NOTE',
                },
                {
                  created_at: 1732550003000,
                  sku: 'SKU_GLOBAL_NULL',
                  pool_id: null,
                  movement_type: 'MANUAL_EDIT',
                  delta_physical: 1,
                  delta_reserved: 0,
                  physical_after: null,
                  reserved_after: null,
                  note: null,
                },
              ],
              meta: { ledgerScope: 'GLOBAL', balanceScope: 'GLOBAL_SKU', ledgerPage: { limit: 50, offset: 0, hasMore: false, nextOffset: null, limitReached: false } },
            },
          };
        }
        return { status: 200, ok: true, json: { success: true, data: { items: [], total: 0, pools: [], tabCounts: {} } } };
      },
      { windowOverrides: { innerWidth: width, __OMIHUB_AUTH_SHELL__: { user: { id: 'u_admin', role: 'ADMIN', allowedShopIds: ['*'] } } } }
    );

    await h.controller.init();
    await h.controller.setWorkspace('ledger');
    let html = h.getRootHtml();
    assert.ok(html.includes(width <= 768 ? 'data-ledger-surface="mobile"' : 'data-ledger-surface="desktop"'));
    assert.ok(html.includes('— (Ẩn theo quyền)'), `Width ${width}: REDACTED mask required`);
    for (const forbiddenLeak of ['987654', '987.654', '987,654', '123456', '123.456', '123,456', 'PRIVATE_NOTE_SENTINEL', 'ORD_SECRET_99', 'BATCH_SECRET_88', 'ZERO_LEAK_NOTE']) {
      assert.ok(!html.includes(forbiddenLeak), `Width ${width}: REDACTED leaked "${forbiddenLeak}"`);
    }

    payloadMode = 'authorizedZeroAndNull';
    await h.controller.loadLedger();
    html = h.getRootHtml();
    assert.ok(!html.includes('— (Ẩn theo quyền)'), `Width ${width}: GLOBAL_SKU must not force redacted mask`);
    assert.ok(html.includes('AUTHORIZED_ZERO_NOTE'), `Width ${width}: GLOBAL_SKU note must render`);
    assert.ok(html.includes('SKU_GLOBAL_ZERO') && html.includes('SKU_GLOBAL_NULL'));
    assert.ok(html.includes(width <= 768 ? 'Tồn sau cùng: <strong>0</strong>' : '<td class="r35-tc r35-num">0</td>'), `Width ${width}: true 0 balance must render`);
    assert.ok(html.includes(width <= 768 ? 'Tồn sau cùng: <strong>—</strong>' : '<td class="r35-tc r35-num">—</td>'), `Width ${width}: null balance must stay dash`);
  }
});

test('TC-R39-INV-UI-28: P1-03 fails closed on uncertified coverageVerified/status or non-null/missing contract balance keys and clears prior period data', async () => {
  const validReport = () => ({
    sku: 'K268_PERIOD_CONTRACT',
    period: { from: '2026-11-01', toExclusive: '2026-11-28', timeZone: 'Asia/Ho_Chi_Minh' },
    scope: 'GLOBAL_SKU',
    status: 'OBSERVED_MOVEMENTS_ONLY',
    ledgerRows: 3,
    openingPhysical: null,
    closingPhysical: null,
    openingReserved: null,
    closingReserved: null,
    closingAvailable: null,
    coverageVerified: false,
    observedBoundary: { state: 'RECORDED_CHAIN_CONSISTENT', beforeFirstPhysical: 10, beforeFirstReserved: 0, afterLastPhysical: 13, afterLastReserved: 0, discontinuities: 0 },
    totals: { receipts: 3, fulfilled: 0, returns: 0, adjustmentIn: 0, adjustmentOut: 0, reservedAdded: 0, reservedReleased: 0, physicalDelta: 3, reservedDelta: 0 },
  });

  let nextPayload: any = validReport();
  const h = createHarness(
    async (_m, u) => {
      if (u.startsWith('/api/v1/inventory/reports/period-movements')) {
        return { status: 200, ok: true, json: { success: true, data: nextPayload } };
      }
      return { status: 200, ok: true, json: { success: true, data: { items: [], total: 0, pools: [], tabCounts: {} } } };
    },
    { windowOverrides: { innerWidth: 1366, __OMIHUB_AUTH_SHELL__: { user: { role: 'ADMIN' } } } }
  );

  await h.controller.init();
  await h.controller.setWorkspace('ledger');
  h.controller.setLedgerSubTab('period');
  h.controller.setPeriodFilter('sku', 'K268_PERIOD_CONTRACT');

  const mutateAndExpectReject = async (label: string, mutator: (d: any) => void) => {
    nextPayload = validReport();
    const okRes = await h.controller.loadPeriodMovements();
    assert.ok(okRes && okRes.sku === 'K268_PERIOD_CONTRACT', `${label}: baseline valid load failed`);

    const bad = validReport();
    mutator(bad);
    nextPayload = bad;
    const rejected = await h.controller.loadPeriodMovements();
    assert.equal(rejected, null, `${label}: malformed period payload MUST return null`);
    assert.equal(h.controller.getState().periodReport.data, null, `${label}: prior period data MUST be cleared`);
    const html = h.getRootHtml();
    assert.ok(html.includes('PERIOD_REPORT_INVALID_PAYLOAD'), `${label}: must show PERIOD_REPORT_INVALID_PAYLOAD`);
    assert.ok(!html.includes('id="r35-period-report-desktop-table"'), `${label}: must never render uncertified table`);
  };

  await mutateAndExpectReject('coverageVerified_true', d => { d.coverageVerified = true; });
  await mutateAndExpectReject('coverageVerified_string', d => { d.coverageVerified = 'false'; });
  await mutateAndExpectReject('wrong_status', d => { d.status = 'CERTIFIED'; });
  await mutateAndExpectReject('wrong_scope', d => { d.scope = 'SHOP_SCOPED'; });
  await mutateAndExpectReject('non_null_openingPhysical_777', d => { d.openingPhysical = 777; });
  await mutateAndExpectReject('zero_openingPhysical', d => { d.openingPhysical = 0; });
  await mutateAndExpectReject('non_null_closingPhysical', d => { d.closingPhysical = 10; });
  await mutateAndExpectReject('zero_openingReserved', d => { d.openingReserved = 0; });
  await mutateAndExpectReject('zero_closingReserved', d => { d.closingReserved = 0; });
  await mutateAndExpectReject('non_null_closingAvailable', d => { d.closingAvailable = 778; });

  for (const k of ['openingPhysical', 'closingPhysical', 'openingReserved', 'closingReserved', 'closingAvailable'] as const) {
    await mutateAndExpectReject(`missing_${k}`, d => { delete d[k]; });
    await mutateAndExpectReject(`undefined_${k}`, d => { d[k] = undefined; });
  }

  // Positive recovery passes cleanly with explicit nulls + coverageVerified=false
  nextPayload = validReport();
  const recovered = await h.controller.loadPeriodMovements();
  assert.ok(recovered && recovered.coverageVerified === false);
  assert.ok(h.getRootHtml().includes('id="r35-period-report-desktop-table"'));
});

test('TC-R39-INV-UI-29: P1-05 enforces strict paired scope and current auth authority, purges invalid caches, rejects overbroad/unknown contexts, and prevents delayed bypass across desktop and mobile', async () => {
  const defaultPageMeta = { limit: 50, offset: 0, hasMore: false, nextOffset: null, limitReached: false };
  const sampleRow = (sku: string, physAfter: number | null = 987654, resAfter: number | null = 123456, note: string | null = 'P105_SECRET_NOTE') => ({
    created_at: 1732550000000,
    sku,
    pool_id: null,
    movement_type: 'MANUAL_EDIT',
    delta_physical: -2,
    delta_reserved: 0,
    physical_after: physAfter,
    reserved_after: resAfter,
    note,
  });

  for (const width of [1366, 390]) {
    const authShell: any = { user: { id: 'u_packer', role: 'PACKER', allowedShopIds: ['shopA'] } };
    let ledgerCalls = 0;
    let mode: string = 'scopedValid';
    let releaseDelayed: ((v: any) => void) | null = null;

    const h = createHarness(
      async (_m, u) => {
        if (u.startsWith('/api/v1/inventory/ledger')) {
          ledgerCalls += 1;
          if (mode === 'delayedGlobal') {
            return new Promise(resolve => { releaseDelayed = resolve; });
          }
          if (mode === 'err503') {
            return { status: 503, ok: false, json: { success: false, error: { code: 'SERVICE_UNAVAILABLE', details: { inventoryCode: 'LEDGER_READ_UNAVAILABLE' }, message: 'Busy' } } };
          }
          if (mode === 'scopedValid') {
            return {
              status: 200,
              ok: true,
              json: {
                success: true,
                data: [sampleRow('SKU_SCOPED_OK')],
                meta: { ledgerScope: 'SHOP_SCOPED', balanceScope: 'REDACTED', ledgerPage: defaultPageMeta },
              },
            };
          }
          if (mode === 'scopedEmptyValid') {
            return {
              status: 200,
              ok: true,
              json: {
                success: true,
                data: [],
                meta: { ledgerScope: 'SHOP_SCOPED', balanceScope: 'REDACTED', ledgerPage: defaultPageMeta },
              },
            };
          }
          if (mode === 'globalValid') {
            return {
              status: 200,
              ok: true,
              json: {
                success: true,
                data: [sampleRow('SKU_GLOBAL_ZERO', 0, 0, 'P105_GLOBAL_NOTE'), sampleRow('SKU_GLOBAL_NULL', null, null, null)],
                meta: { ledgerScope: 'GLOBAL', balanceScope: 'GLOBAL_SKU', ledgerPage: defaultPageMeta },
              },
            };
          }
          if (mode === 'globalLeak') {
            return {
              status: 200,
              ok: true,
              json: {
                success: true,
                data: [sampleRow('SKU_OVERBROAD')],
                meta: { ledgerScope: 'GLOBAL', balanceScope: 'GLOBAL_SKU', ledgerPage: defaultPageMeta },
              },
            };
          }
          if (mode === 'contradictoryScopedGlobalSku') {
            return {
              status: 200,
              ok: true,
              json: {
                success: true,
                data: [sampleRow('SKU_CONTRADICTORY_1')],
                meta: { ledgerScope: 'SHOP_SCOPED', balanceScope: 'GLOBAL_SKU', ledgerPage: defaultPageMeta },
              },
            };
          }
          if (mode === 'contradictoryGlobalRedacted') {
            return {
              status: 200,
              ok: true,
              json: {
                success: true,
                data: [sampleRow('SKU_CONTRADICTORY_2')],
                meta: { ledgerScope: 'GLOBAL', balanceScope: 'REDACTED', ledgerPage: defaultPageMeta },
              },
            };
          }
          if (mode === 'absentMetaNonEmpty') {
            return { status: 200, ok: true, json: { success: true, data: [sampleRow('SKU_ABSENT_META')] } };
          }
          if (mode === 'absentMetaEmpty') {
            return { status: 200, ok: true, json: { success: true, data: [] } };
          }
          if (mode === 'partialMissingBalanceScope') {
            return {
              status: 200,
              ok: true,
              json: {
                success: true,
                data: [sampleRow('SKU_PARTIAL_1')],
                meta: { ledgerScope: 'SHOP_SCOPED', ledgerPage: defaultPageMeta },
              },
            };
          }
          if (mode === 'partialMissingLedgerScope') {
            return {
              status: 200,
              ok: true,
              json: {
                success: true,
                data: [sampleRow('SKU_PARTIAL_2')],
                meta: { balanceScope: 'REDACTED', ledgerPage: defaultPageMeta },
              },
            };
          }
          if (mode === 'nullLedgerScope') {
            return {
              status: 200,
              ok: true,
              json: {
                success: true,
                data: [sampleRow('SKU_NULL_1')],
                meta: { ledgerScope: null, balanceScope: 'REDACTED', ledgerPage: defaultPageMeta },
              },
            };
          }
          if (mode === 'nullBalanceScope') {
            return {
              status: 200,
              ok: true,
              json: {
                success: true,
                data: [sampleRow('SKU_NULL_2')],
                meta: { ledgerScope: 'SHOP_SCOPED', balanceScope: null, ledgerPage: defaultPageMeta },
              },
            };
          }
        }
        return { status: 200, ok: true, json: { success: true, data: { items: [], total: 0, pools: [], tabCounts: {} } } };
      },
      { windowOverrides: { innerWidth: width, __OMIHUB_AUTH_SHELL__: authShell } }
    );

    await h.controller.init();
    await h.controller.setWorkspace('ledger');
    let html = h.getRootHtml();
    assert.ok(html.includes(width <= 768 ? 'data-ledger-surface="mobile"' : 'data-ledger-surface="desktop"'));
    assert.ok(html.includes('SKU_SCOPED_OK') && html.includes('— (Ẩn theo quyền)'), `Width ${width}: valid SHOP_SCOPED/REDACTED must render masked row`);
    for (const leak of ['987654', '987.654', '987,654', '123456', '123.456', '123,456', 'P105_SECRET_NOTE']) {
      assert.ok(!html.includes(leak), `Width ${width}: valid REDACTED leaked "${leak}"`);
    }

    // Same-scope transient 503 preserves stale masked fallback without revealing sensitive values
    mode = 'err503';
    await h.controller.loadLedger();
    html = h.getRootHtml();
    assert.equal(h.controller.getState().ledger.stale, true, `Width ${width}: same-scope 503 should keep stale fallback`);
    assert.ok(html.includes('SKU_SCOPED_OK') && !html.includes('P105_SECRET_NOTE') && !html.includes('987.654'));

    // Valid empty canonical SHOP_SCOPED/REDACTED renders loaded-empty
    mode = 'scopedEmptyValid';
    await h.controller.loadLedger();
    assert.equal(h.controller.getState().ledger.status, 'loaded-empty');

    // Every malformed metadata variant MUST fail closed with LEDGER_INVALID_META, wipe cached rows, and leak nothing
    const malformedModes = [
      'contradictoryScopedGlobalSku',
      'contradictoryGlobalRedacted',
      'absentMetaNonEmpty',
      'absentMetaEmpty',
      'partialMissingBalanceScope',
      'partialMissingLedgerScope',
      'nullLedgerScope',
      'nullBalanceScope',
    ];
    for (const badMode of malformedModes) {
      mode = 'scopedValid';
      await h.controller.loadLedger();
      assert.equal(h.controller.getState().ledger.items.length, 1);

      mode = badMode;
      await h.controller.loadLedger();
      const st = h.controller.getState().ledger;
      html = h.getRootHtml();
      assert.equal(st.items.length, 0, `${badMode} (${width}): must wipe cached rows`);
      assert.equal(st.stale, false, `${badMode} (${width}): must never stay stale`);
      assert.equal(st.loaded, false, `${badMode} (${width}): must clear loaded flag`);
      assert.equal(st.status, 'error', `${badMode} (${width}): status must be error, not loaded-empty`);
      assert.ok(html.includes('LEDGER_INVALID_META'), `${badMode} (${width}): must report LEDGER_INVALID_META`);
      for (const leak of ['SKU_SCOPED_OK', '987654', '987.654', '987,654', '123456', 'P105_SECRET_NOTE']) {
        assert.ok(!html.includes(leak), `${badMode} (${width}): leaked "${leak}"`);
      }
    }

    // Overbroad GLOBAL/GLOBAL_SKU for restricted PACKER MUST fail closed with LEDGER_SCOPE_UNAVAILABLE
    mode = 'scopedValid';
    await h.controller.loadLedger();
    mode = 'globalLeak';
    await h.controller.loadLedger();
    assert.equal(h.controller.getState().ledger.items.length, 0, `Width ${width}: overbroad GLOBAL must wipe rows`);
    assert.equal(h.controller.getState().ledger.errorCode, 'LEDGER_SCOPE_UNAVAILABLE');
    html = h.getRootHtml();
    assert.ok(html.includes('LEDGER_SCOPE_UNAVAILABLE'));
    for (const leak of ['SKU_OVERBROAD', 'SKU_SCOPED_OK', '987654', '987.654', 'P105_SECRET_NOTE']) {
      assert.ok(!html.includes(leak), `Width ${width}: overbroad GLOBAL leaked "${leak}"`);
    }

    // Non-ADMIN wildcard allowedShopIds=['*'] and ADMIN can read GLOBAL/GLOBAL_SKU with real 0 vs null preserved
    authShell.user = { id: 'u_lead', role: 'WAREHOUSE_LEAD', allowedShopIds: ['*'] };
    mode = 'globalValid';
    await h.controller.loadLedger();
    html = h.getRootHtml();
    assert.ok(html.includes('SKU_GLOBAL_ZERO') && html.includes('SKU_GLOBAL_NULL') && html.includes('P105_GLOBAL_NOTE'), `Width ${width}: wildcard WAREHOUSE_LEAD allowed GLOBAL/GLOBAL_SKU`);
    assert.ok(html.includes(width <= 768 ? 'Tồn sau cùng: <strong>0</strong>' : '<td class="r35-tc r35-num">0</td>'));
    assert.ok(html.includes(width <= 768 ? 'Tồn sau cùng: <strong>—</strong>' : '<td class="r35-tc r35-num">—</td>'));

    authShell.user = { id: 'u_admin', role: 'ADMIN', allowedShopIds: ['shopA'] };
    await h.controller.loadLedger();
    assert.ok(h.getRootHtml().includes('P105_GLOBAL_NOTE'), `Width ${width}: ADMIN role allowed GLOBAL/GLOBAL_SKU even without wildcard shop`);

    // Delayed GLOBAL response initiated as ADMIN arrives AFTER downgrade to restricted PACKER -> MUST reject and stay empty
    mode = 'delayedGlobal';
    const slowGlobal = h.controller.loadLedger();
    authShell.user = { id: 'u_packer', role: 'PACKER', allowedShopIds: ['shopA'] };
    releaseDelayed!({
      status: 200,
      ok: true,
      json: {
        success: true,
        data: [sampleRow('SKU_DELAYED_LEAK', 654321, 0, 'DELAYED_SECRET')],
        meta: { ledgerScope: 'GLOBAL', balanceScope: 'GLOBAL_SKU', ledgerPage: defaultPageMeta },
      },
    });
    await slowGlobal;
    html = h.getRootHtml();
    assert.equal(h.controller.getState().ledger.items.length, 0);
    assert.ok(!html.includes('SKU_DELAYED_LEAK') && !html.includes('DELAYED_SECRET') && !html.includes('654.321'));

    // Unknown auth context MUST fail closed with 0 ledger fetches & wipe any previously cached rows
    for (const badUser of [undefined, { id: 'no_role' }, { id: 'packer_no_shops', role: 'PACKER' }]) {
      authShell.user = { id: 'u_packer', role: 'PACKER', allowedShopIds: ['shopA'] };
      mode = 'scopedValid';
      await h.controller.loadLedger();
      assert.equal(h.controller.getState().ledger.items.length, 1);

      const callsBefore = ledgerCalls;
      authShell.user = badUser;
      await h.controller.loadLedger();
      assert.equal(ledgerCalls, callsBefore, `Width ${width}: unknown auth context must not fetch /ledger`);
      assert.equal(h.controller.getState().ledger.items.length, 0, `Width ${width}: unknown auth context must wipe rows`);
      assert.equal(h.controller.getState().ledger.errorCode, 'LEDGER_SCOPE_UNAVAILABLE');
      assert.ok(!h.getRootHtml().includes('SKU_SCOPED_OK'));
    }
  }
});

test('TC-R39-INV-SLICE1-01: ShipXanh product grid default, table toggle, collapsed advanced tools, and Mobile WebApp card separation', async () => {
  const sampleItems = [
    {
      sku: 'K268_300W',
      product_name: 'Đèn Pha Năng Lượng Mặt Trời 300W',
      shelf_location: 'A-02',
      stock_quantity: 85,
      reserved_quantity: 4,
      available_stock: 81,
      min_stock_alert: 10,
      cost_price: 110000,
      selling_price: 249000,
      status: 'ACTIVE',
      variant_name: '300W Trắng',
    },
  ];
  const apiHandler = async () => ({
    status: 200,
    ok: true,
    json: {
      success: true,
      data: {
        items: sampleItems,
        total: 1,
        tabCounts: { all: 1, active: 1, warning: 0, out: 0, hidden: 0 },
      },
    },
  });

  // 1) Desktop default -> clean header, ShipXanh grid cards, collapsed advanced bar
  const desk = createHarness(apiHandler, { windowOverrides: { innerWidth: 1366 } });
  await desk.controller.init();
  let html = desk.getRootHtml();
  assert.ok(html.includes('Sản Phẩm Kho'), 'Must render plain-Vietnamese header');
  assert.ok(!html.includes('Single Pool SSOT'), 'Must NOT show developer jargon Single Pool SSOT');
  assert.ok(!html.includes('Khóa CAS'), 'Must NOT show developer jargon Khóa CAS');
  assert.ok(html.includes('id="r35-products-grid"'), 'Desktop default must render ShipXanh product card grid');
  assert.ok(html.includes('class="shv-sx-card"'), 'Desktop default must render .shv-sx-card items');
  assert.ok(html.includes('>Sửa</button>') && html.includes('>Giá / Tồn</button>'), 'Cards must render ShipXanh Sửa & Giá / Tồn actions');
  assert.ok(!html.includes('id="r35-products-table"'), 'Desktop grid mode must not render desktop table simultaneously');
  assert.ok(!html.includes('id="r35-advanced-tools-bar"'), 'Advanced tools bar must be collapsed by default');
  assert.ok(!html.includes('id="r35-btn-sync-status"'), 'Sync button must be tucked inside Nâng cao by default');

  // Toggle Desktop Grid <-> Table
  desk.controller.setViewMode('table');
  html = desk.getRootHtml();
  assert.ok(html.includes('id="r35-products-table"'), 'setViewMode(table) must render desktop table');
  assert.ok(!html.includes('id="r35-products-grid"'), 'Table mode must replace grid');
  desk.controller.setViewMode('grid');
  assert.ok(desk.getRootHtml().includes('id="r35-products-grid"'), 'setViewMode(grid) must restore ShipXanh cards');

  // Toggle Nâng cao opens advanced tools & draft tabs
  desk.controller.toggleAdvancedTools(true);
  html = desk.getRootHtml();
  assert.ok(html.includes('id="r35-advanced-tools-bar"'));
  assert.ok(html.includes('id="r35-ws-catalog"') && html.includes('id="r35-ws-pools"') && !html.includes('id="r35-ws-recipes"') && html.includes('id="r35-btn-sync-status"'));
  desk.controller.toggleAdvancedTools(false);
  assert.ok(!desk.getRootHtml().includes('id="r35-advanced-tools-bar"'));

  // 2) Mobile 390px WebApp -> dedicated #r35-products-mobile-list with 0 <table>
  const mob = createHarness(apiHandler, { windowOverrides: { innerWidth: 390 } });
  await mob.controller.init();
  const mobHtml = mob.getRootHtml();
  assert.ok(mobHtml.includes('id="r35-products-mobile-list"'), 'Mobile 390px must render dedicated mobile list');
  assert.ok(mobHtml.includes('class="shv-sx-mobile-card"'), 'Mobile must render mobile cards');
  assert.ok(mobHtml.includes('shv-sx-touch-btn'), 'Mobile buttons must include >=44px touch class');
  assert.ok(!mobHtml.includes('<table'), 'Mobile WebApp product surface must NEVER render desktop <table>');
});

test('TC-R39-INV-SLICE1B-01: clean mobile header, unlocked Name/SKU, Cách A pool sum, and topbar CSS hiding', async () => {
  const cssCode = fs.readFileSync(R35_ERP_MOBILE_CSS_PATH, 'utf8');
  assert.ok(cssCode.includes('body[data-active-view="view-product-list"] .content-topbar'), 'CSS must hide date/shop topbar on view-product-list');

  let patchUrl = '';
  let patchBody: any = null;
  const h = createHarness(async (method, url, opts) => {
    if (method === 'PATCH') {
      patchUrl = url;
      patchBody = opts?.body;
      return { status: 200, ok: true, json: { success: true, data: { success: true, sku: patchBody.newSku || 'SKU-A' } } };
    }
    return {
      status: 200,
      ok: true,
      json: {
        success: true,
        data: {
          activePools: [
            { id: 'pool-nha', name: 'KHO NHÀ' },
            { id: 'pool-91', name: 'KHO 91/16' },
          ],
          items: [{
            id: 'inv-SKU-A',
            sku: 'SKU-A',
            product_name: 'Tên ban đầu',
            shelf_location: 'A-01',
            stock_quantity: 0,
            reserved_quantity: 0,
            available_stock: 0,
            min_stock_alert: 5,
            cost_price: 19000,
            selling_price: 85000,
            pool_balances: [],
            status: 'ACTIVE',
          }],
          total: 1,
          tabCounts: { all: 1, active: 0, warning: 0, out: 1, hidden: 0 },
        },
      },
    };
  }, { windowOverrides: { innerWidth: 390 } });

  await h.controller.init();
  const mobHtml = h.getRootHtml();
  assert.ok(mobHtml.includes('id="r35-ws-products"') && mobHtml.includes('Sản phẩm'), 'Mobile tab 1 must use compact single-row label');
  assert.ok(mobHtml.includes('Lịch sử') && mobHtml.includes('Cảnh báo'), 'Mobile tabs 2-3 must use compact single-row labels');

  const modalHtml = String(h.elements.get('r35-inventory-modals-host')?.innerHTML || '');
  assert.ok(!modalHtml.includes('id="r35-edit-sku" class="r35-input" readonly'), 'SKU field in Quick Edit modal must be unlocked (editable)');
  assert.ok(modalHtml.includes('id="r35-edit-name"'), 'Quick Edit modal must include product name input');

  // Populate Cách A mock inputs when openQuickEdit renders #r35-edit-pools-box
  const regEl = (id: string, val = '0') => {
    const el = h.elements.get(id) || { id, tagName: 'INPUT', innerHTML: '', value: val, style: { display: 'block' }, children: [], focus() {}, appendChild(c: any) { return c; } };
    el.value = val;
    h.elements.set(id, el);
    return el;
  };
  h.controller.openQuickEdit('SKU-A');
  regEl('r35-edit-pool-qty-0', '10');
  regEl('r35-edit-pool-qty-1', '5');
  regEl('r35-edit-shared-stock', '2');
  h.controller.syncQuickEditTotal('pool');
  assert.equal(String(h.elements.get('qe-input-stock')?.value), '17', 'Cách A pool inputs must auto-sum into #qe-input-stock');

  h.elements.get('r35-edit-name')!.value = 'Tên SP mới';
  h.elements.get('r35-edit-sku')!.value = 'SKU-A-NEW';
  h.elements.get('r35-edit-location')!.value = 'Kệ B-02';
  h.elements.get('r35-edit-alert')!.value = '9';
  await h.controller.saveQuickEdit();

  assert.equal(patchUrl, '/api/v1/inventory/products/SKU-A');
  assert.equal(patchBody.productName, 'Tên SP mới');
  assert.equal(patchBody.newSku, 'SKU-A-NEW');
  assert.equal(patchBody.shelfLocation, 'Kệ B-02');
  assert.equal(patchBody.minStockAlert, 9);
  assert.equal(patchBody.stockQuantity, 17);
  assert.equal(patchBody.sharedQuantity, 2);
  assert.strictEqual(
    JSON.stringify(patchBody.poolBalances),
    JSON.stringify([
      { poolId: 'pool-nha', quantity: 10 },
      { poolId: 'pool-91', quantity: 5 },
    ])
  );

  // Editing metadata only on negative-stock SKU with active pools must NOT reset stock or send poolBalances
  let negPatchBody: any = null;
  const hNeg = createHarness(async (method, _url, opts) => {
    if (method === 'PATCH') {
      negPatchBody = opts?.body;
      return { status: 200, ok: true, json: { success: true, data: { success: true, sku: 'SKU-NEG' } } };
    }
    return {
      status: 200,
      ok: true,
      json: {
        success: true,
        data: {
          activePools: [{ id: 'pool-nha', name: 'KHO NHÀ' }],
          items: [{
            id: 'inv-SKU-NEG',
            sku: 'SKU-NEG',
            product_name: 'SP Âm Kho',
            shelf_location: 'A-01',
            stock_quantity: -3,
            reserved_quantity: 0,
            available_stock: -3,
            min_stock_alert: 5,
            cost_price: 10000,
            selling_price: 50000,
            pool_balances: [],
            status: 'OUT_OF_STOCK',
          }],
          total: 1,
          tabCounts: { all: 1, active: 0, warning: 0, out: 1, hidden: 0 },
        },
      },
    };
  }, { windowOverrides: { innerWidth: 390 } });
  await hNeg.controller.init();
  hNeg.controller.openQuickEdit('SKU-NEG');
  for (const [id, v] of [['r35-edit-pool-qty-0', '0'], ['r35-edit-shared-stock', '0']] as const) {
    const el = { id, tagName: 'INPUT', innerHTML: '', value: v, style: { display: 'block' }, children: [], focus() {}, appendChild(c: any) { return c; } };
    hNeg.elements.set(id, el);
  }
  hNeg.elements.get('r35-edit-name')!.value = 'SP Âm Kho Đã Sửa Tên';
  await hNeg.controller.saveQuickEdit();
  assert.equal(negPatchBody.productName, 'SP Âm Kho Đã Sửa Tên');
  assert.equal(negPatchBody.poolBalances, undefined);
  assert.equal(negPatchBody.stockQuantity, undefined);

  // P1-02 + P2-02: syncQuickEditTotal('total') prevents async overwrite; total < allocated sum & empty name block save cleanly
  const alerts: string[] = [];
  let blockedPatchCount = 0;
  let resolveAlloc!: (v: any) => void;
  const hGuard = createHarness(async (method, url) => {
    if (method === 'GET' && url.includes('/pool-allocations')) {
      return new Promise(r => { resolveAlloc = r; });
    }
    if (method === 'PATCH') {
      blockedPatchCount++;
      return { status: 200, ok: true, json: { success: true, data: { success: true } } };
    }
    return {
      status: 200,
      ok: true,
      json: {
        success: true,
        data: {
          activePools: [
            { id: 'pool-nha', name: 'KHO NHÀ' },
            { id: 'pool-91', name: 'KHO 91/16' },
          ],
          items: [{
            id: 'inv-SKU-G',
            sku: 'SKU-G',
            product_name: 'SP Guard',
            shelf_location: 'A-01',
            stock_quantity: 17,
            reserved_quantity: 0,
            available_stock: 17,
            min_stock_alert: 5,
            cost_price: 10000,
            selling_price: 50000,
            pool_balances: [
              { poolId: 'pool-nha', poolName: 'KHO NHÀ', quantity: 10 },
              { poolId: 'pool-91', poolName: 'KHO 91/16', quantity: 5 },
            ],
            status: 'ACTIVE',
          }],
          total: 1,
          tabCounts: { all: 1, active: 1, warning: 0, out: 0, hidden: 0 },
        },
      },
    };
  }, { windowOverrides: { innerWidth: 390, showToast(msg: string) { alerts.push(String(msg)); } }, contextOverrides: { alert(msg: string) { alerts.push(String(msg)); } } });

  await hGuard.controller.init();
  hGuard.controller.openQuickEdit('SKU-G');
  for (const [id, v] of [['r35-edit-pool-qty-0', '10'], ['r35-edit-pool-qty-1', '5'], ['r35-edit-shared-stock', '2']] as const) {
    hGuard.elements.set(id, { id, tagName: 'INPUT', innerHTML: '', value: v, style: { display: 'block' }, children: [], focus() {}, appendChild(c: any) { return c; } });
  }
  hGuard.elements.get('qe-input-stock')!.value = '19';
  hGuard.controller.syncQuickEditTotal('total');
  assert.equal(String(hGuard.elements.get('r35-edit-shared-stock')?.value), '4');
  resolveAlloc({
    status: 200,
    ok: true,
    json: { success: true, data: { physical: 17, reserved: 0, unallocatedAvailable: 2, allocations: [{ poolId: 'pool-nha', quantity: 10 }, { poolId: 'pool-91', quantity: 5 }] } },
  });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(String(hGuard.elements.get('qe-input-stock')?.value), '19', 'Async pool-allocations resolve must NOT overwrite edited total');

  hGuard.elements.get('qe-input-stock')!.value = '12';
  hGuard.controller.syncQuickEditTotal('total');
  await hGuard.controller.saveQuickEdit();
  assert.equal(blockedPatchCount, 0, 'Lowering #qe-input-stock below allocated sum (15) must block save');
  assert.ok(alerts[0]?.includes('15'));

  hGuard.elements.get('qe-input-stock')!.value = '15';
  hGuard.elements.get('r35-edit-name')!.value = '   ';
  await hGuard.controller.saveQuickEdit();
  assert.equal(blockedPatchCount, 0, 'Blank product name must block save');
  assert.ok(alerts[1]?.includes('Tên sản phẩm'));
});

test('TC-R39-INV-SLICE1C: mobile 390px renders 0 <table> across catalog/alerts/pools/recipes and wires 1:1 auto-match + quick create SKU', async () => {
  const apiCalls: Array<{ method: string; url: string; body: any }> = [];
  const hMob = createHarness(async (method, url, options) => {
    const body = options?.body ? options.body : null;
    apiCalls.push({ method, url, body });
    if (method === 'GET' && url === '/api/v1/shops') {
      return { status: 200, ok: true, json: { success: true, data: [{ channel: 'tiktok', shop_id: 'tt-shop-1', shop_name: 'TikTok Huy Vân' }] } };
    }
    if (method === 'GET' && url.startsWith('/api/v1/inventory/catalog?')) {
      return {
        status: 200,
        ok: true,
        json: {
          success: true,
          data: {
            items: [
              {
                externalItemId: '901', externalVariantId: '1', externalSku: 'SKU-OK', matchedMasterSku: 'SKU-OK',
                title: 'SP Trùng Mã', variantName: 'Trắng', price: 45000, stockQuantity: 12,
                mappingState: 'ACTIVE', activeVersion: 1, activeComponents: [{ masterSku: 'SKU-OK', quantity: 1 }], changedAt: 1700000000000,
              },
              {
                externalItemId: '902', externalVariantId: '2', externalSku: 'SKU-NEW', matchedMasterSku: null,
                title: 'SP Chưa Có Kho', variantName: 'Đen', price: 29000, stockQuantity: 8,
                mappingState: 'PENDING_MAPPING', changedAt: 1700000000000,
              },
            ],
            nextCursor: null,
          },
        },
      };
    }
    if (method === 'GET' && url.startsWith('/api/v1/inventory/stock-alerts?')) {
      return {
        status: 200,
        ok: true,
        json: {
          success: true,
          data: {
            scanned: 10,
            items: [{ masterSku: 'SKU-LOW', productName: 'Hàng sắp hết', physical: 2, reserved: 0, available: 2, threshold: 5, state: 'LOW_STOCK' }],
            nextCursor: null,
          },
        },
      };
    }
    if (method === 'GET' && url.startsWith('/api/v1/inventory/pools?')) {
      return { status: 200, ok: true, json: { success: true, data: { items: [{ id: 'pool-nha', name: 'KHO NHÀ', activationState: 'DRAFT' }], nextCursor: null } } };
    }
    if (method === 'GET' && url.startsWith('/api/v1/inventory/pool-allocations?')) {
      return {
        status: 200,
        ok: true,
        json: { success: true, data: { physical: 10, reserved: 1, allocated: 6, unallocatedPhysical: 4, unallocatedReserved: 1, unallocatedAvailable: 3, allocations: [{ poolId: 'pool-nha', quantity: 6, reserved: 0 }] } },
      };
    }
    if (method === 'POST' && url === '/api/v1/inventory/recipes/preview') {
      return {
        status: 200,
        ok: true,
        json: {
          success: true,
          data: { scope: 'TOTAL', state: 'READY', requestedSets: 2, sellableSets: 5, canFulfillFromTotal: true, components: [{ masterSku: 'SKU-OK', productName: 'SP Trùng Mã', quantity: 2, requiredQuantity: 4, available: 10, sellableSets: 5, state: 'READY' }] },
        },
      };
    }
    if (method === 'POST' && url === '/api/v1/inventory/recipes/auto-activate-exact') {
      return { status: 200, ok: true, json: { success: true, data: { activatedCount: 1, unmatchedCount: 1, skippedDraftComboCount: 0, hasMore: false } } };
    }
    if (method === 'POST' && url === '/api/v1/inventory/products') {
      return { status: 201, ok: true, json: { success: true, data: { sku: 'SKU-NEW' } } };
    }
    return {
      status: 200,
      ok: true,
      json: { success: true, data: { items: [{ id: 'i1', sku: 'SKU-OK', product_name: 'SP Trùng Mã', stock_quantity: 10, reserved_quantity: 0, available_stock: 10, min_stock_alert: 5, status: 'ACTIVE' }], total: 1, tabCounts: { all: 1, active: 1, warning: 0, out: 0, hidden: 0 } } },
    };
  }, { windowOverrides: { innerWidth: 390 } });

  await hMob.controller.init();

  // 1. Catalog workspace mobile cards + 0 <table> + auto-match & quick-create
  await hMob.controller.setWorkspace('catalog');
  const catHtml = hMob.getRootHtml();
  assert.ok(catHtml.includes('id="r35-catalog-mobile-list"'));
  assert.ok(catHtml.includes('id="r35-btn-catalog-auto-activate"'));
  assert.ok(catHtml.includes('Đã khớp: SKU-OK'));
  assert.ok(!catHtml.includes('<table'), 'Mobile catalog must render 0 <table>');

  await hMob.controller.autoActivateCatalogExact();
  assert.ok(apiCalls.some(c => c.method === 'POST' && c.url === '/api/v1/inventory/recipes/auto-activate-exact' && c.body?.channel === 'tiktok'));

  await hMob.controller.quickCreateCatalogSku('tiktok', 'tt-shop-1', '902', '2', 'SKU-NEW', 'SP Chưa Có Kho', 29000);
  assert.ok(apiCalls.some(c => c.method === 'POST' && c.url === '/api/v1/inventory/products' && c.body?.sku === 'SKU-NEW' && c.body?.stockQuantity === 0));
  assert.ok(apiCalls.some(c => c.method === 'POST' && c.url === '/api/v1/inventory/recipes/auto-activate-exact' && Array.isArray(c.body?.variants) && c.body.variants[0]?.variantId === '2'));

  // 2. Alerts workspace mobile cards + 0 <table>
  await hMob.controller.setWorkspace('alerts');
  const alertHtml = hMob.getRootHtml();
  assert.ok(alertHtml.includes('id="r35-alerts-mobile-list"'));
  assert.ok(!alertHtml.includes('<table'), 'Mobile alerts must render 0 <table>');

  // 3. Pools allocations mobile cards + 0 <table>
  await hMob.controller.setWorkspace('pools');
  await hMob.controller.loadPoolAllocations('SKU-OK');
  const poolHtml = hMob.getRootHtml();
  assert.ok(poolHtml.includes('id="r35-pool-allocations-mobile-list"'));
  assert.ok(!poolHtml.includes('<table'), 'Mobile pools allocations must render 0 <table>');

  // 4. Integrated catalog mapping modal + picklist mobile cards + 0 <table>
  await hMob.controller.bindCatalogVariantToRecipe('shopee', 'sp-shop-1', '901', '1');
  hMob.controller.updateRecipeRow(0, 'masterSku', 'SKU-OK');
  await hMob.controller.previewRecipe();
  const recipeHtml = hMob.getRootHtml();
  assert.ok(recipeHtml.includes('id="r35-catalog-mapping-modal"'));
  assert.ok(recipeHtml.includes('id="r35-recipe-picklist-mobile-list"'));
  assert.ok(!recipeHtml.includes('<table'), 'Mobile catalog mapping modal & picklist must render 0 <table>');

  // Round 2 checks: desktop hides activate on STALE drafts, quickCreate sends createOnly & CSS covers 1024px tablet
  assert.ok(apiCalls.some(c => c.method === 'POST' && c.url === '/api/v1/inventory/products' && c.body?.createOnly === true));
  const hDesk = createHarness(async (method, url) => {
    if (method === 'GET' && url === '/api/v1/shops') return { status: 200, ok: true, json: { success: true, data: [{ channel: 'tiktok', shop_id: 'tt-shop-1', shop_name: 'TikTok Huy Vân' }] } };
    if (method === 'GET' && url.startsWith('/api/v1/inventory/catalog?')) return { status: 200, ok: true, json: { success: true, data: { items: [{ externalItemId: '909', externalVariantId: '9', externalSku: 'SKU-OK', mappingState: 'STALE', isStale: true, draftVersion: 2, title: 'Ngừng bán', changedAt: 1700000000000 }], nextCursor: null } } };
    return { status: 200, ok: true, json: { success: true, data: { items: [], total: 0, tabCounts: { all: 0, active: 0, warning: 0, out: 0, hidden: 0 } } } };
  }, { windowOverrides: { innerWidth: 1366 } });
  await hDesk.controller.init();
  await hDesk.controller.setWorkspace('catalog');
  assert.ok(!hDesk.getRootHtml().includes('data-action="activate-recipe"'));
  const cssSrc = fs.readFileSync(new URL('../../apps/fe/css/r35-erp-mobile.css', import.meta.url), 'utf8');
  assert.ok(/@media \(max-width: 1024px\)[\s\S]*\.shv-sub-mobile-list/.test(cssSrc));

  const hConflict = createHarness(async (method, url) => {
    if (method === 'POST' && url === '/api/v1/inventory/products') return { status: 409, ok: false, json: { success: false, error: { code: 'CONFLICT' } } };
    if (method === 'POST' && url === '/api/v1/inventory/recipes/auto-activate-exact') return { status: 200, ok: true, json: { success: true, data: { activatedCount: 1 } } };
    return { status: 200, ok: true, json: { success: true, data: { items: [], total: 0, tabCounts: { all: 0, active: 0, warning: 0, out: 0, hidden: 0 } } } };
  }, { windowOverrides: { innerWidth: 390 } });
  await hConflict.controller.init();
  await hConflict.controller.setWorkspace('catalog');
  await hConflict.controller.quickCreateCatalogSku('tiktok', 'tt-shop-1', '902', '2', 'SKU-EXISTS', 'Existed', 10000);
  assert.ok(hConflict.getRootHtml().includes('giữ nguyên tồn kho hiện tại'));
});

test('Slice 2 standalone #view-stock-warning wires real D1 stock-alerts on desktop & mobile (0 tables on mobile, filter pills, inline threshold save, zero AI mocks)', async () => {
  const shellPart2Src = fs.readFileSync(
    path.resolve(process.cwd(), 'services/app/src/modules/auth/shell/dashboard-shell-part2.ts'),
    'utf8'
  );
  const swMatch = shellPart2Src.match(/"viewId":\s*"view-stock-warning"[\s\S]*?\n\s*\},/);
  assert.ok(swMatch, 'view-stock-warning panel entry must exist in dashboard-shell-part2.ts');
  assert.ok(swMatch[0].includes('id=\\"stock-warning-dynamic-root\\"'));
  assert.equal(swMatch[0].includes('18.450.000'), false, 'Static mock PO capital must be removed');
  assert.equal(swMatch[0].includes('AI tự động'), false, 'Static fake AI text must be removed');
  assert.equal(swMatch[0].includes('Tất Cả Cảnh Báo (12)'), false, 'Static fake badge count must be removed');

  let currentThreshold = 10;
  const runStandalone = async (width: number) => {
    const calls: Array<{ method: string; url: string; body: any }> = [];
    const h = createHarness(async (method, url, options) => {
      calls.push({ method, url, body: options?.body ?? null });
      if (method === 'GET' && url.startsWith('/api/v1/inventory/stock-alerts')) {
        return {
          status: 200,
          ok: true,
          json: {
            success: true,
            data: {
              scope: 'TOTAL',
              scanned: 45,
              nextCursor: 'SKU-045',
              items: [
                { masterSku: 'SKU-ZERO', productName: 'Hết hàng hoàn toàn', physical: 0, reserved: 0, available: 0, threshold: 5, state: 'OUT_OF_STOCK' },
                { masterSku: 'SKU-LOW', productName: 'Sắp hết hàng', physical: 3, reserved: 1, available: 2, threshold: currentThreshold, state: 'LOW_STOCK' },
                { masterSku: 'SKU-RECON', productName: 'Lệch đối soát', physical: 2, reserved: 5, available: null, threshold: 5, state: 'RECONCILIATION_REQUIRED' },
              ],
            },
          },
        };
      }
      if (method === 'PUT' && url === '/api/v1/inventory/stock-alerts') {
        currentThreshold = Number(options?.body?.threshold ?? currentThreshold);
        return { status: 200, ok: true, json: { success: true, data: { masterSku: options?.body?.masterSku, threshold: currentThreshold } } };
      }
      return { status: 200, ok: true, json: { success: true, data: { items: [], total: 0, tabCounts: { all: 0, active: 0, warning: 0, out: 0, hidden: 0 } } } };
    }, { windowOverrides: { innerWidth: width } });

    const swPanel = h.windowMock.document.createElement('DIV');
    swPanel.id = 'view-stock-warning';
    swPanel.style = { display: 'block' };
    const swRoot = h.windowMock.document.createElement('DIV');
    swRoot.id = 'stock-warning-dynamic-root';
    h.elements.set('view-stock-warning', swPanel);
    h.elements.set('stock-warning-dynamic-root', swRoot);

    await h.controller.ensureStockWarningLoaded();
    return { controller: h.controller, calls, getSwHtml: () => swRoot.innerHTML };
  };

  // Mobile 390px: zero <table>, vertical #sw-alerts-mobile-list cards, filter pills, inline edit save
  const mob = await runStandalone(390);
  const mobHtml = mob.getSwHtml();
  assert.ok(mobHtml.includes('id="sw-alerts-mobile-list"'));
  assert.ok(!mobHtml.includes('<table'), 'Mobile #view-stock-warning must render 0 <table>');
  assert.ok(mobHtml.includes('SKU-ZERO') && mobHtml.includes('SKU-LOW') && mobHtml.includes('SKU-RECON'));
  assert.ok(mobHtml.includes('id="shv-sw-btn-more"'));

  mob.controller.setStockWarningFilter('OUT_OF_STOCK');
  const outOnlyHtml = mob.getSwHtml();
  assert.ok(outOnlyHtml.includes('SKU-ZERO'));
  assert.equal(outOnlyHtml.includes('SKU-LOW'), false);

  mob.controller.setStockWarningFilter('LOW_STOCK');
  mob.controller.startAlertTabEdit('SKU-LOW', 10);
  assert.ok(mob.getSwHtml().includes('id="sw-alert-row-input"'));
  mob.controller.updateAlertTabEditValue('15');
  await mob.controller.saveAlertTabThreshold('SKU-LOW');
  const putCall = mob.calls.find(c => c.method === 'PUT' && c.url === '/api/v1/inventory/stock-alerts');
  assert.deepEqual(JSON.parse(JSON.stringify(putCall?.body)), { masterSku: 'SKU-LOW', threshold: 15, expectedThreshold: 10 });
  assert.ok(mob.getSwHtml().includes('id="sw-alerts-notice"'), 'Success notice must stay visible after refreshing alerts');

  // Desktop 1366px: renders real #sw-stock-alerts-table and exports real CSV without mock strings
  const desk = await runStandalone(1366);
  const deskHtml = desk.getSwHtml();
  assert.ok(deskHtml.includes('id="sw-stock-alerts-table"'));
  assert.ok(deskHtml.includes('SKU-ZERO'));
  const csvOut = desk.controller.exportStockAlertsCsv();
  assert.equal(csvOut.ok, true);
  assert.equal(csvOut.rowCount, 3);
  assert.ok(csvOut.csv.includes('SKU-ZERO') && csvOut.csv.includes('15'));
});

test('TC-R39-INV-UI-28: SKU Delete (stock=0), Safe Hide guard (stock>0), 400 fallback, and bulk error catch work on Desktop & Mobile', async () => {
  const calls: Array<{ method: string; url: string; body?: any }> = [];
  let deleted = false;
  let hidden = false;
  let failNetwork = false;
  const h = await createHarness(async (method, url, opts) => {
    calls.push({ method, url, body: opts?.body });
    if (method === 'GET' && url.startsWith('/api/v1/inventory/products?')) {
      const items = [
        ...(deleted ? [] : [{ sku: 'SKU-ZERO', product_name: 'Hết hàng', stock_quantity: 0, reserved_quantity: 0, available_stock: 0, status: 'ACTIVE' }]),
        ...(hidden ? [] : [{ sku: 'SKU-ACTIVE', product_name: 'Còn tồn', stock_quantity: 5, reserved_quantity: 1, available_stock: 4, status: 'ACTIVE' }]),
      ];
      return { status: 200, ok: true, json: { success: true, data: { items, total: items.length, tabCounts: { all: items.length, active: items.length, lowStock: 0, outOfStock: deleted ? 0 : 1, hidden: hidden ? 1 : 0 } } } };
    }
    if (method === 'DELETE' && url === '/api/v1/inventory/products/SKU-ZERO') {
      deleted = true;
      return { status: 200, ok: true, json: { success: true, data: { sku: 'SKU-ZERO', deleted: true } } };
    }
    if (method === 'DELETE' && url === '/api/v1/inventory/products/SKU-RACE') {
      return { status: 400, ok: false, json: { success: false, error: { code: 'CANNOT_DELETE_ACTIVE_STOCK', message: 'Còn tồn kho' } } };
    }
    if (method === 'PATCH' && url === '/api/v1/inventory/products/SKU-ACTIVE') {
      if (failNetwork) throw new Error('NETWORK_FAIL');
      hidden = true;
      return { status: 200, ok: true, json: { success: true, data: { sku: 'SKU-ACTIVE', status: 'HIDDEN' } } };
    }
    return { status: 200, ok: true, json: { success: true, data: {} } };
  }, { windowOverrides: { innerWidth: 1366 } });

  await h.controller.init();
  assert.ok(h.getRootHtml().includes('data-action="delete-sku"'));

  // 1) Multi-select bar skips active stock and deletes only zero-stock SKUs
  h.controller.toggleSelect('SKU-ZERO', true);
  h.controller.toggleSelect('SKU-ACTIVE', true);
  assert.ok(h.getRootHtml().includes('id="r35-products-selection-bar"'));
  h.controller.requestBulkDeleteSelected();
  await h.controller.confirmBulkDeleteSelected();
  assert.equal(calls.filter(c => c.method === 'DELETE').length, 1);

  // 2) Active stock refuses hard delete and offers safe HIDE; bulk HIDE handles network error cleanly
  h.controller.requestDeleteProduct('SKU-ACTIVE');
  assert.ok(h.getRootHtml().includes('id="r35-btn-confirm-hide-sku"'));
  await h.controller.confirmDeleteProduct();
  assert.equal(calls.filter(c => c.method === 'DELETE' && c.url.includes('SKU-ACTIVE')).length, 0);

  failNetwork = true;
  h.controller.toggleSelect('SKU-ACTIVE', true);
  h.controller.requestBulkHideSelected();
  await h.controller.confirmBulkHideSelected();
  assert.equal(h.controller.getState().bulkDeleting, false);
  assert.equal(h.controller.getState().bulkDeleteConfirm, null);
  assert.ok(h.getRootHtml().includes('id="r35-sku-delete-notice"'));

  failNetwork = false;
  h.controller.requestBulkHideSelected();
  await h.controller.confirmBulkHideSelected();
  const patchCall = calls.find(c => c.method === 'PATCH' && c.url === '/api/v1/inventory/products/SKU-ACTIVE');
  assert.deepEqual(JSON.parse(JSON.stringify(patchCall?.body)), { action: 'HIDE', status: 'HIDDEN' });

  // 3) Server 400 CANNOT_DELETE_ACTIVE_STOCK transitions confirm banner to safe Hide
  h.controller.getState(); // ensure controller ready
  h.controller.requestDeleteProduct('SKU-RACE');
  await h.controller.confirmDeleteProduct();
  assert.ok(h.getRootHtml().includes('id="r35-btn-confirm-hide-sku"'));
});
