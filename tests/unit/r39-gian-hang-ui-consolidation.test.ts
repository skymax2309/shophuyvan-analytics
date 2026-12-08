import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const OMIHUB_LIVE_BOOTSTRAP_PATH = path.resolve(
  import.meta.dirname,
  '../../apps/fe/js/dashboard/omihub-live-bootstrap.js'
);
const TIKTOK_CHROME_CONNECT_PATH = path.resolve(
  import.meta.dirname,
  '../../apps/fe/js/channels/tiktok-chrome-connect.js'
);

test('TC-R39-GIAN-HANG-01: #view-shop-list merges duplicate catalog list into main #shop-table-tbody & mobile cards without duplicate buttons', async () => {
  const code = fs.readFileSync(OMIHUB_LIVE_BOOTSTRAP_PATH, 'utf8');
  const ttCode = fs.readFileSync(TIKTOK_CHROME_CONNECT_PATH, 'utf8');

  // Desktop TikTok bridge mount no longer renders duplicate r35-btn-bridge-sync-catalog
  assert.ok(!ttCode.includes('id="r35-btn-bridge-sync-catalog"'), 'Desktop bridge toolbar must not duplicate sync catalog button');
  assert.ok(ttCode.includes('id="r35-btn-bridge-sync-catalog-mobile"'), 'Mobile bridge action preserved for mobile E2E');

  const makeNode = (id = '', tagName = 'DIV') => {
    const attrs: Record<string, string> = {};
    const node: any = {
      id,
      tagName,
      children: [] as any[],
      style: {},
      className: '',
      innerHTML: '',
      textContent: '',
      innerText: '',
      parentNode: null as any,
      disabled: false,
      setAttribute(k: string, v: string) {
        attrs[k] = String(v);
      },
      getAttribute(k: string) {
        return attrs[k] ?? null;
      },
      appendChild(child: any) {
        child.parentNode = node;
        if (child.id) elements.set(child.id, child);
        node.children.push(child);
        return child;
      },
      insertBefore(child: any) {
        return node.appendChild(child);
      },
      querySelector: () => null,
      querySelectorAll: () => [],
    };
    if (id) elements.set(id, node);
    return node;
  };

  const elements = new Map<string, any>();
  const shopView = makeNode('view-shop-list');
  const tbody = makeNode('shop-table-tbody', 'TBODY');
  const mobCards = makeNode('shv-shops-mobile-cards');
  shopView.appendChild(tbody);
  shopView.appendChild(mobCards);

  const apiCalls: Array<{ method: string; path: string; body: any }> = [];
  const documentMock: any = {
    readyState: 'complete',
    title: 'OmiHub',
    hidden: false,
    visibilityState: 'visible',
    getElementById: (id: string) => elements.get(id) || null,
    createElement: (tag: string) => makeNode('', tag.toUpperCase()),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
  };
  const windowMock: any = {
    document: documentMock,
    location: { hash: '#shops', search: '', pathname: '/dashboard' },
    history: { replaceState() {} },
    localStorage: { getItem: () => 'jwt', setItem() {}, removeItem() {} },
    addEventListener: () => {},
    scrollTo: () => {},
    showToast: () => {},
    OmiHubAdminGate: {
      resolveApiBaseUrl: () => 'https://api.omihub.test',
      getStaffToken: () => 'jwt',
      clearSessionAndRedirectToLogin() {},
      async apiFetch(_base: string, method: string, pathname: string, opts?: any) {
        apiCalls.push({ method, path: pathname, body: opts?.body });
        if (method === 'GET' && pathname.startsWith('/api/v1/inventory/catalog/checkpoint')) {
          return {
            ok: true,
            status: 200,
            json: { success: true, data: { channel: 'shopee', shopId: '100001', revision: 1, nextCursor: null, completed: true, updatedAt: Date.now() } },
          };
        }
        if (method === 'POST' && pathname === '/api/v1/inventory/catalog/sync-page') {
          return {
            ok: true,
            status: 200,
            json: { success: true, data: { revision: 2, nextCursor: null, completed: true, variantCount: 12, changedCount: 0, skippedCount: 12 } },
          };
        }
        return { ok: true, status: 200, json: { success: true, data: [] } };
      },
    },
  };

  vm.runInContext(
    code,
    vm.createContext({
      window: windowMock,
      document: documentMock,
      fetch: async () => ({ ok: false, status: 503, json: async () => ({}) }),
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
    }),
    { filename: 'omihub-live-bootstrap.js' }
  );

  const shops = [
    { id: 'row-1', shopId: '100001', channel: 'shopee', name: 'chihuy2309', region: 'VN', status: 'connected' },
    { id: 'row-2', shopId: '7494533', channel: 'tiktok', name: 'TikTok Huy Van', region: 'VN', status: 'connected' },
  ];
  shops.forEach((s) => windowMock.appendShopRowToTable(s));
  windowMock.renderShopsMobileCards(shops, 'all');
  windowMock.OmiHubShopCatalogSync.setShops(
    shops.map((s) => ({ channel: s.channel, shop_id: s.shopId, shop_name: s.name }))
  );

  assert.equal(tbody.children.length, 2);
  for (const row of tbody.children) {
    assert.equal((String(row.innerHTML).match(/<td\b/g) || []).length, 9, 'Keep exact 9 table columns');
    assert.ok(String(row.innerHTML).includes('btn-api-catalog-sync'), 'Main table row keeps Đồng bộ sản phẩm button');
  }
  assert.ok(String(mobCards.innerHTML).includes('btn-api-catalog-sync'), 'Mobile shop card includes Đồng bộ sản phẩm button');
  assert.ok(String(mobCards.innerHTML).includes('shv-shop-catalog-status-slot'), 'Mobile card includes catalog status slot');

  const syncCardHtml = String(elements.get('shv-shop-catalog-sync-card')?.innerHTML || '');
  assert.ok(!syncCardHtml.includes('shv-catalog-sync-shop-list'), 'Duplicate per-shop list container must NOT render');
  assert.ok(!syncCardHtml.includes('r35-catalog-sync-row'), 'Duplicate per-shop catalog rows must NOT render');
  assert.ok(!syncCardHtml.includes('shv-btn-sync-catalog-single'), 'Duplicate per-shop sync buttons must NOT render');
  assert.ok(syncCardHtml.includes('shv-btn-catalog-sync-all'), 'Batch sync button kept in consolidated header');

  // Clicking main table Đồng bộ sản phẩm calls POST /api/v1/inventory/catalog/sync-page
  const res = await windowMock.OmiHubShopCatalogSync.syncShopCatalog('shopee', '100001');
  assert.equal(res.ok, true);
  assert.equal(res.variants, 12);
  assert.ok(apiCalls.some((c) => c.method === 'POST' && c.path === '/api/v1/inventory/catalog/sync-page'));
});
