/**
 * R39 Gian hang (#view-shop-list) Real Chrome 6-Viewport Responsive & Consolidation E2E.
 * Uses real dashboard stylesheets + real #view-shop-list shell HTML + real omihub-live-bootstrap.js
 * and tiktok-chrome-connect.js inside visible Chrome (headless: false, Rule 23 pure DOM automation).
 * Verifies 1920, 1366, 1024, 769, 768, and 390px viewports with isolated temp dir cleanup.
 */
import http from 'node:http';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { chromium } from 'playwright';
import { SHELL_VIEW_PANELS_PART1 } from '../../services/app/src/modules/auth/shell/dashboard-shell-part1.ts';

const ANALYTICS = path.resolve(import.meta.dirname, '..', '..');
const FE_ROOT = path.join(ANALYTICS, 'apps', 'fe');
const PROJECT_ROOT = 'E:\\ShopHuyVan';
const LIFECYCLE = path.join(PROJECT_ROOT, 'tools', 'SHV_TEST_ARTIFACT_LIFECYCLE.ps1');
const RUN_ID = `r39-gh-resp-${Date.now()}`;
const SCREENSHOT_DIR = process.env.SHV_SCREENSHOT_DIR ? path.resolve(process.env.SHV_SCREENSHOT_DIR) : '';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
};

function lifecycle(action) {
  const out = spawnSync(
    'powershell',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', LIFECYCLE, '-Action', action, '-RunId', RUN_ID],
    { encoding: 'utf8', windowsHide: true }
  );
  if (out.status !== 0) {
    throw new Error(`Lifecycle ${action} failed: ${out.stderr || out.stdout}`);
  }
  return `${out.stdout || ''}`.trim();
}

const VIEWPORTS = [
  { width: 1920, height: 1080, isDesktop: true, tag: '1920' },
  { width: 1366, height: 768, isDesktop: true, tag: '1366' },
  { width: 1024, height: 768, isDesktop: true, tag: '1024' },
  { width: 769, height: 900, isDesktop: true, tag: '769' },
  { width: 768, height: 900, isDesktop: false, tag: '768' },
  { width: 390, height: 844, isDesktop: false, tag: '390' },
];

const FIXTURE_SHOPS = [
  { id: 'shop-shp-1', shop_id: '100001', shopId: '100001', channel: 'shopee', name: 'Shopee Chinh', shop_name: 'Shopee Chinh', region: 'VN', status: 'connected', auth_status: 'ACTIVE' },
  { id: 'shop-laz-1', shop_id: '200002', shopId: '200002', channel: 'lazada', name: 'Lazada Mall', shop_name: 'Lazada Mall', region: 'VN', status: 'connected', auth_status: 'ACTIVE' },
  { id: 'shop-tt-1', shop_id: '7494533', shopId: '7494533', channel: 'tiktok', name: 'TikTok Huy Van', shop_name: 'TikTok Huy Van', region: 'VN', status: 'connected', auth_status: 'ACTIVE' },
];

const shopView = SHELL_VIEW_PANELS_PART1.find((v) => v.viewId === 'view-shop-list');
assert.ok(shopView && shopView.html, 'Canonical view-shop-list shell fragment missing');

function buildFixtureHtml() {
  const activeShopHtml = shopView.html.replace('style="display:none;"', 'style="display:block;"');
  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>R39 Gian Hang Responsive E2E</title>
  <link rel="icon" href="data:," />
  <link rel="stylesheet" href="/css/orders/order-fulfillment.css" />
  <link rel="stylesheet" href="/css/orders/orders-desktop.css" />
  <link rel="stylesheet" href="/css/r35-erp-mobile.css" />
  <link rel="stylesheet" href="/css/omihub-dashboard-shell.css" />
  <link rel="stylesheet" href="/css/dashboard-gate-shell.css" />
</head>
<body data-active-view="view-shop-list">
  <div id="omihub-app-host">
    <div class="canvas-stage" id="canvas-stage">
      <div class="app-root" id="app-root">
        <div class="main-wrapper">
          <div class="dashboard-body" style="padding:16px;">
            ${activeShopHtml}
            <div class="view-panel" id="view-organization-members" style="display:none;">
              <div class="feature-card">Staff Table</div>
              <div id="shv-staff-mobile-cards" class="shv-mob-cards-list"><div class="shv-mob-card">Staff Card</div></div>
            </div>
            <div id="orders-mobile-orders-fixture" style="display:none;">
              <div class="shv-oms-mobile-shell">
                <div class="shv-mob-cards-list" id="shv-mob-orders-list">
                  <div class="shv-ord-card">Order Card</div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>

  <script>
    window.__OMIHUB_AUTH_SHELL__ = {
      navigation: {
        allowedViews: ['view-shop-list', 'view-organization-members'],
        defaultView: 'view-shop-list',
      },
    };
    window.__OMIHUB_LIVE_STATE__ = { shops: ${JSON.stringify(FIXTURE_SHOPS)} };
    window.shopList = window.__OMIHUB_LIVE_STATE__.shops;
    window.OmiHubAdminGate = {
      resolveApiBaseUrl: () => window.location.origin,
      getStaffToken: () => 'test-e2e-jwt',
      clearSessionAndRedirectToLogin: () => {},
      async apiFetch(_base, method, pathname, opts) {
        const res = await fetch(pathname, {
          method,
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: opts && opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        });
        const json = await res.json().catch(() => null);
        return { ok: Boolean(res.ok && json && json.success === true), status: res.status, json };
      },
    };
  </script>
  <script src="/js/dashboard/omihub-live-bootstrap.js"></script>
  <script src="/js/channels/tiktok-chrome-connect.js"></script>
</body>
</html>`;
}

let server = null;
let context = null;

try {
  lifecycle('Create');
  const tempRoot = path.join(PROJECT_ROOT, 'output', 'test-tmp', RUN_ID);
  const syncCalls = [];

  server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const pathname = decodeURIComponent(u.pathname);

    if (pathname === '/__test/gian-hang.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(buildFixtureHtml());
    }

    if (pathname === '/api/v1/shops') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: true, data: FIXTURE_SHOPS }));
    }

    if (pathname === '/api/v1/inventory/catalog/checkpoint') {
      const ch = u.searchParams.get('channel') || 'shopee';
      const shopId = u.searchParams.get('shopId') || '100001';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({
        success: true,
        data: { channel: ch, shopId, revision: 2, nextCursor: null, completed: true, updatedAt: Date.now() },
      }));
    }

    if (pathname === '/api/v1/inventory/catalog/sync-page' && req.method === 'POST') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      syncCalls.push(body);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({
        success: true,
        data: { revision: 3, nextCursor: null, completed: true, variantCount: 18, changedCount: 2, skippedCount: 16 },
      }));
    }

    if (pathname.startsWith('/api/v1/channels/tiktok/bridge/')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: true, data: { shops: [], sessions: [] } }));
    }

    if (pathname.startsWith('/api/')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: true, data: [] }));
    }

    const filePath = path.join(FE_ROOT, pathname.replace(/^\/+/, ''));
    if (!filePath.startsWith(FE_ROOT) || !existsSync(filePath) || !statSync(filePath).isFile()) {
      res.writeHead(404);
      return res.end('Not Found');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
    return res.end(readFileSync(filePath));
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const origin = `http://127.0.0.1:${port}`;

  context = await chromium.launchPersistentContext(path.join(tempRoot, 'chrome-profile'), {
    channel: 'chrome',
    headless: false,
    viewport: { width: 1920, height: 1080 },
    args: ['--no-first-run', '--no-default-browser-check'],
  });

  const page = context.pages()[0] || (await context.newPage());
  const consoleErrors = [];
  const pageErrors = [];
  const server5xx = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('response', (res) => {
    if (res.status() >= 500) server5xx.push(`${res.status()} ${res.url()}`);
  });

  await page.goto(`${origin}/__test/gian-hang.html`, { waitUntil: 'networkidle' });

  await page.evaluate(async (shops) => {
    const tbody = document.getElementById('shop-table-tbody');
    if (tbody) tbody.innerHTML = '';
    for (const s of shops) {
      window.appendShopRowToTable(s);
    }
    window.renderShopsMobileCards(shops, 'all');
    if (window.OmiHubShopCatalogSync) {
      window.OmiHubShopCatalogSync.setShops(shops);
      await window.OmiHubShopCatalogSync.loadCheckpoints();
    }
  }, FIXTURE_SHOPS);

  if (SCREENSHOT_DIR) {
    mkdirSync(SCREENSHOT_DIR, { recursive: true });
  }

  const results = [];
  for (const vp of VIEWPORTS) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.waitForTimeout(120);

    const metrics = await page.evaluate(() => {
      const isVisible = (el) => {
        if (!el) return false;
        const st = getComputedStyle(el);
        if (st.display === 'none' || st.visibility === 'hidden') return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };

      const view = document.getElementById('view-shop-list');
      const dataCard = view ? view.querySelector('.data-card') : null;
      const tbodyRows = Array.from(document.querySelectorAll('#shop-table-tbody tr[data-shopid]'));
      const tbodyBtns = Array.from(document.querySelectorAll('#shop-table-tbody .btn-api-catalog-sync'));
      const mobHost = document.getElementById('shv-shops-mobile-cards');
      const mobCards = mobHost ? Array.from(mobHost.querySelectorAll('.shv-mob-card')) : [];
      const mobBtns = mobHost ? Array.from(mobHost.querySelectorAll('.btn-api-catalog-sync')) : [];
      const batchCard = document.getElementById('shv-shop-catalog-sync-card');
      const staffMob = document.getElementById('shv-staff-mobile-cards');
      const ordersMobList = document.getElementById('shv-mob-orders-list');

      const batchPrecedesDataCard = Boolean(
        batchCard && dataCard && (batchCard.compareDocumentPosition(dataCard) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
      );

      return {
        innerWidth: window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        dataCardDisplay: dataCard ? getComputedStyle(dataCard).display : 'missing',
        dataCardVisible: isVisible(dataCard),
        visibleTableRows: tbodyRows.filter(isVisible).length,
        visibleTableSyncBtns: tbodyBtns.filter(isVisible).length,
        mobHostDisplay: mobHost ? getComputedStyle(mobHost).display : 'missing',
        mobHostVisible: isVisible(mobHost),
        visibleMobCards: mobCards.filter(isVisible).length,
        visibleMobSyncBtns: mobBtns.filter(isVisible).length,
        batchCardVisible: isVisible(batchCard),
        batchPrecedesDataCard,
        hasBatchSyncAllBtn: Boolean(document.getElementById('shv-btn-catalog-sync-all')),
        dupCatalogRows: document.querySelectorAll('.r35-catalog-sync-row').length,
        dupShopListEl: Boolean(document.getElementById('shv-catalog-sync-shop-list')),
        dupBridgeBtn: Boolean(document.getElementById('r35-btn-bridge-sync-catalog')),
        staffMobDisplay: staffMob ? getComputedStyle(staffMob).display : 'missing',
        ordersMobDisplay: ordersMobList ? getComputedStyle(ordersMobList).display : 'missing',
      };
    });

    if (vp.isDesktop) {
      assert.notEqual(metrics.dataCardDisplay, 'none', `${vp.tag}: Desktop table .data-card must be visible`);
      assert.equal(metrics.visibleTableRows, 3, `${vp.tag}: Desktop must show 3 shop table rows`);
      assert.equal(metrics.visibleTableSyncBtns, 3, `${vp.tag}: Desktop table must show 3 sync buttons`);
      assert.equal(metrics.mobHostDisplay, 'none', `${vp.tag}: Desktop must hide #shv-shops-mobile-cards`);
      assert.equal(metrics.visibleMobCards, 0, `${vp.tag}: Desktop must have 0 visible mobile cards`);
      assert.equal(metrics.visibleMobSyncBtns, 0, `${vp.tag}: Desktop must have 0 visible mobile card buttons`);
      assert.equal(metrics.staffMobDisplay, 'none', `${vp.tag}: Desktop must hide #shv-staff-mobile-cards`);
    } else {
      assert.equal(metrics.dataCardDisplay, 'none', `${vp.tag}: Mobile must hide desktop .data-card`);
      assert.equal(metrics.visibleTableRows, 0, `${vp.tag}: Mobile must show 0 table rows`);
      assert.equal(metrics.visibleTableSyncBtns, 0, `${vp.tag}: Mobile must show 0 table sync buttons`);
      assert.equal(metrics.mobHostDisplay, 'flex', `${vp.tag}: Mobile must render #shv-shops-mobile-cards as flex`);
      assert.equal(metrics.visibleMobCards, 3, `${vp.tag}: Mobile must show 3 mobile cards`);
      assert.equal(metrics.visibleMobSyncBtns, 3, `${vp.tag}: Mobile must show 3 mobile sync buttons`);
      assert.equal(metrics.staffMobDisplay, 'flex', `${vp.tag}: Mobile must render #shv-staff-mobile-cards as flex`);
    }

    assert.equal(metrics.ordersMobDisplay, 'flex', `${vp.tag}: Scoped .shv-oms-mobile-shell #shv-mob-orders-list must remain flex`);
    assert.equal(metrics.batchCardVisible, true, `${vp.tag}: Integrated batch toolbar must be visible`);
    assert.equal(metrics.batchPrecedesDataCard, true, `${vp.tag}: Batch toolbar must be placed directly above .data-card`);
    assert.equal(metrics.hasBatchSyncAllBtn, true, `${vp.tag}: Batch sync-all button must be present`);
    assert.equal(metrics.dupCatalogRows, 0, `${vp.tag}: Zero duplicate .r35-catalog-sync-row allowed`);
    assert.equal(metrics.dupShopListEl, false, `${vp.tag}: Zero duplicate #shv-catalog-sync-shop-list allowed`);
    assert.equal(metrics.dupBridgeBtn, false, `${vp.tag}: Zero duplicate #r35-btn-bridge-sync-catalog allowed`);
    assert.ok(metrics.scrollWidth <= metrics.innerWidth + 1, `${vp.tag}: Horizontal overflow (${metrics.scrollWidth} > ${metrics.innerWidth})`);

    // Test interactive single-shop sync click on Desktop 1366 and Mobile 390
    if (vp.tag === '1366') {
      await page.click('#shop-table-tbody .btn-api-catalog-sync[data-catalog-channel="shopee"]');
      await page.waitForTimeout(150);
      assert.equal(syncCalls.length, 1);
      assert.equal(syncCalls[0].channel, 'shopee');
      assert.equal(syncCalls[0].shopId, '100001');
      const statusText = await page.textContent('#shop-table-tbody .shv-shop-catalog-status-slot[data-catalog-status-channel="shopee"]');
      assert.ok(String(statusText).includes('18 SP'), `Expected updated variant badge on desktop, got: ${statusText}`);
    }
    if (vp.tag === '390') {
      await page.click('#shv-shops-mobile-cards .btn-api-catalog-sync[data-catalog-channel="lazada"]');
      await page.waitForTimeout(150);
      assert.equal(syncCalls.length, 2);
      assert.equal(syncCalls[1].channel, 'lazada');
      assert.equal(syncCalls[1].shopId, '200002');
      const statusText = await page.textContent('#shv-shops-mobile-cards .shv-shop-catalog-status-slot[data-catalog-status-channel="lazada"]');
      assert.ok(String(statusText).includes('18 SP'), `Expected updated variant badge on mobile, got: ${statusText}`);
    }

    if (SCREENSHOT_DIR) {
      await page.screenshot({ path: path.join(SCREENSHOT_DIR, `r39-gh-${vp.tag}.png`), fullPage: false });
    }
    results.push({ viewport: vp.tag, ...metrics });
  }

  assert.deepEqual(consoleErrors, [], `Console errors observed: ${consoleErrors.join('; ')}`);
  assert.deepEqual(pageErrors, [], `Page errors observed: ${pageErrors.join('; ')}`);
  assert.deepEqual(server5xx, [], `Server 5xx observed: ${server5xx.join('; ')}`);

  console.log('R39_GIAN_HANG_6VP_BROWSER_RESULT=' + JSON.stringify({ ok: true, syncCallsCount: syncCalls.length, results }));
} finally {
  if (context) await context.close().catch(() => {});
  if (server) server.close();
  lifecycle('Cleanup');
}
