import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const WAREHOUSE_INVENTORY_PATH = path.resolve(
  process.cwd(),
  'apps/fe/js/inventory/warehouse-inventory.js'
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
  handler: (method: string, url: string, options?: any) => Promise<{ status: number; ok: boolean; json: any }>
) {
  const calls: Array<{ method: string; url: string; options?: any }> = [];
  const elements = new Map<string, MockElement>();
  const keydownListeners: Array<(ev: any) => void> = [];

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
  };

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
    Math,
    Date,
  });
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
  harness.controller.setRecipeTargetField('itemId', 'ITEM-1');
  harness.controller.setRecipeTargetField('variantId', 'VAR-NEW');
  await harness.controller.loadRecipe();
  assert.ok(harness.getRootHtml().includes('PENDING_MAPPING'));

  // Copy into editor (preview only, 0 writes)
  const writesBeforeCopy = harness.calls.filter(c => c.method === 'POST' && c.url === '/api/v1/inventory/recipes').length;
  await harness.controller.copyRecipeFrom({ channel: 'shopee', shopId: '100001', itemId: 'ITEM-1', variantId: 'VAR-SRC' });
  const writesAfterCopy = harness.calls.filter(c => c.method === 'POST' && c.url === '/api/v1/inventory/recipes').length;
  assert.equal(writesBeforeCopy, writesAfterCopy, 'Copy recipe must NEVER write automatically');
  assert.ok(harness.getRootHtml().includes('CHƯA LƯU'));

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
  assert.ok(html.includes('OUT_OF_STOCK'));
  assert.ok(html.includes('LOW_STOCK'));
  assert.ok(html.includes('RECONCILIATION_REQUIRED'));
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
