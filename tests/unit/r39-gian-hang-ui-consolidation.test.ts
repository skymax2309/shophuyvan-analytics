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

  const makeNode = (id = '', tagName = 'DIV', className = '') => {
    const attrs: Record<string, string> = {};
    const node: any = {
      id,
      tagName,
      children: [] as any[],
      style: {},
      className,
      innerHTML: '',
      textContent: '',
      innerText: '',
      parentNode: null as any,
      nextSibling: null as any,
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
        for (let i = 0; i < node.children.length; i += 1) {
          node.children[i].nextSibling = node.children[i + 1] || null;
        }
        return child;
      },
      insertBefore(child: any, refNode?: any) {
        const prevIdx = node.children.indexOf(child);
        if (prevIdx >= 0) node.children.splice(prevIdx, 1);
        child.parentNode = node;
        if (child.id) elements.set(child.id, child);
        const refIdx = refNode ? node.children.indexOf(refNode) : -1;
        if (refIdx >= 0) node.children.splice(refIdx, 0, child);
        else node.children.push(child);
        for (let i = 0; i < node.children.length; i += 1) {
          node.children[i].nextSibling = node.children[i + 1] || null;
        }
        return child;
      },
      querySelector(sel: string) {
        if (sel === '.data-card') {
          return node.children.find((c: any) => String(c.className || '').split(/\s+/).includes('data-card')) || null;
        }
        return null;
      },
      querySelectorAll: () => [],
    };
    if (id) elements.set(id, node);
    return node;
  };

  const elements = new Map<string, any>();
  const shopView = makeNode('view-shop-list');
  const dataCard = makeNode('', 'DIV', 'data-card');
  const tbody = makeNode('shop-table-tbody', 'TBODY');
  const mobCards = makeNode('shv-shops-mobile-cards', 'DIV', 'shv-mob-cards-list');
  dataCard.appendChild(tbody);
  shopView.appendChild(dataCard);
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

  // Consolidated batch toolbar mounts directly before .data-card inside #view-shop-list
  const syncCardEl = elements.get('shv-shop-catalog-sync-card');
  assert.ok(syncCardEl, 'Consolidated batch toolbar must exist');
  const syncCardIdx = shopView.children.indexOf(syncCardEl);
  const dataCardIdx = shopView.children.indexOf(dataCard);
  assert.ok(syncCardIdx >= 0 && dataCardIdx >= 0 && syncCardIdx < dataCardIdx, 'Batch toolbar must mount directly before .data-card');
  assert.equal(syncCardEl.nextSibling, dataCard, 'Batch toolbar must sit immediately before main .data-card table container');

  // Dead selection controls/APIs removed cleanly without breaking active handlers
  assert.equal('toggleShopSelect' in windowMock.OmiHubShopCatalogSync, false, 'Dead toggleShopSelect must be removed');
  assert.equal('toggleSelectAll' in windowMock.OmiHubShopCatalogSync, false, 'Dead toggleSelectAll must be removed');
  assert.equal('syncSelectedShopsCatalog' in windowMock.OmiHubShopCatalogSync, false, 'Dead syncSelectedShopsCatalog must be removed');
  assert.equal('selectedKeys' in windowMock.OmiHubShopCatalogSync.getState(), false, 'Dead selectedKeys state must be removed');

  const wiCode = fs.readFileSync(
    path.resolve(import.meta.dirname, '../../apps/fe/js/inventory/warehouse-inventory.js'),
    'utf8'
  );
  assert.ok(!wiCode.includes('toggleCatalogSyncShopSelect'), 'Dead toggleCatalogSyncShopSelect wrapper must be removed from warehouse-inventory.js');
  assert.ok(!wiCode.includes('toggleSelectAllCatalogSyncShops'), 'Dead toggleSelectAllCatalogSyncShops wrapper must be removed from warehouse-inventory.js');
  assert.ok(!wiCode.includes('syncSelectedShopsCatalog'), 'Dead syncSelectedShopsCatalog wrapper must be removed from warehouse-inventory.js');

  // CSS scope regression checks: desktop keeps mobile cards hidden; mobile orders container scoped cleanly
  const mobileCss = fs.readFileSync(
    path.resolve(import.meta.dirname, '../../apps/fe/css/r35-erp-mobile.css'),
    'utf8'
  );
  assert.ok(!mobileCss.includes('.r35-catalog-sync-row'), 'Dead .r35-catalog-sync-row rule must be removed');
  assert.ok(!mobileCss.includes('.r35-catalog-metrics'), 'Dead .r35-catalog-metrics rule must be removed');
  assert.match(mobileCss, /\.shv-mob-cards-list\s*\{\s*display:\s*none;\s*\}/, 'Desktop rule hiding .shv-mob-cards-list must remain intact');
  assert.match(mobileCss, /\.shv-oms-mobile-shell\s+\.shv-mob-cards-list\s*,\s*#shv-mob-orders-list\s*\{/, 'Orders mobile flex override must be scoped to .shv-oms-mobile-shell and #shv-mob-orders-list');
  // Ensure every .shv-mob-cards-list selector outside .shv-oms-mobile-shell and @media (max-width: 768px) stays display: none
  const normalizedCss = mobileCss.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.equal(
    /(?:^|\n)\.shv-mob-cards-list\s*\{\s*display:\s*flex\b/.test(normalizedCss),
    false,
    'Unscoped top-level .shv-mob-cards-list { display: flex } override is forbidden'
  );
});
