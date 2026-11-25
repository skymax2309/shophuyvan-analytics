/**
 * =========================================================================
 * R39 Headed Browser E2E — TikTok Shop Seller Center Row Action & Bridge
 * File: analytics/tests/browser/r39-tiktok-seller-login.browser.mjs
 *
 * Verifies in real headed Chrome (DOM automation only, zero mouse/keyboard capture):
 *  1. Unauthenticated 401 public preview: zero /bridge/* calls with 'shopB', staff login gate visible.
 *  2. 6-shop table (4 Shopee + 1 Lazada + 1 TikTok): ONLY TikTok row displays
 *     "Đăng nhập TikTok Shop", bound strictly to canonical shops.shop_id (never 'shopB').
 *  3. Separate status: Seller Center Browser Session vs Official Partner API (OAuth).
 *  4. Collector bare heartbeat -> COLLECTOR_HEARTBEAT_ONLY (not verified);
 *     self-attested SELLER_CENTER_SESSION_VERIFIED rejected 403 VENDOR_ATTESTATION_REQUIRED;
 *     manual login report -> MANUAL_LOGIN_REPORTED_UNVERIFIED ("🟡 Đang chờ xác minh phiên TikTok ...", verified=false);
 *     signed snapshot -> order visible in #view-order-list under exact shop_id.
 *  5. Multi-TikTok-shop isolation & switching + mobile 390px iPhone layout & reauth request.
 *  6. 0 console errors, 0 page errors, 0 HTTP 5xx, 0 external network leaks, 0 test-tmp residue.
 * =========================================================================
 */

import http from 'node:http';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from 'playwright';
import { app } from '../../services/app/src/index.ts';
import { StaffAuthService } from '../../services/app/src/modules/auth/staff-auth.service.ts';
import { encryptSecret } from '../../services/app/src/core/crypto-vault.ts';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';
import {
  buildManualLoginReport,
  postSignedBridgeRequest,
} from '../helpers/tiktok-bridge-test-helpers.mjs';

const ANALYTICS = path.resolve(import.meta.dirname, '..', '..');
const FE_ROOT = path.join(ANALYTICS, 'apps', 'fe');
const PROJECT_ROOT = 'E:\\ShopHuyVan';
const LIFECYCLE = path.join(PROJECT_ROOT, 'tools', 'SHV_TEST_ARTIFACT_LIFECYCLE.ps1');
const RUN_ID = `r39-tiktok-browser-${Date.now()}`;
const EVIDENCE_DIR = path.join(PROJECT_ROOT, 'output', 'evidence', 'r39-tiktok-seller-login');
const REPORT_PATH = path.join(EVIDENCE_DIR, 'browser-e2e-report.json');
const DESKTOP_SHOT = path.join(EVIDENCE_DIR, 'desktop-tiktok-login.png');
const MOBILE_SHOT = path.join(EVIDENCE_DIR, 'mobile-tiktok-login.png');
const DESKTOP_MODAL_SHOT = path.join(EVIDENCE_DIR, 'desktop-tiktok-modal.png');
const MOBILE_MODAL_SHOT = path.join(EVIDENCE_DIR, 'mobile-tiktok-modal.png');
const API_ORIGIN = 'https://huyvan-worker-api.nghiemchihuy.workers.dev';
const JWT_SECRET = 'r39-tiktok-browser-jwt-32-chars-long!!';
const MASTER_KEY = 'r39-tiktok-browser-master-32-chars-!!';
const BRIDGE_SECRET = 'r39-tiktok-browser-bridge-32-chars-!!';

function lifecycle(action) {
  const r = spawnSync(
    'powershell',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', LIFECYCLE, '-Action', action, '-RunId', RUN_ID],
    { encoding: 'utf8', windowsHide: true }
  );
  return `${r.stdout || ''}${r.stderr || ''}`.trim();
}

function fileSha256(p) {
  return createHash('sha256').update(readFileSync(p)).digest('hex').toUpperCase();
}

async function openDiagnostics(p) {
  await p.evaluate(() => {
    const d = document.getElementById('r35-tiktok-diagnostics-details');
    if (d) d.open = true;
  });
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
};

function buildDb() {
  const db = new DatabaseSync(':memory:');
  const migDir = path.join(ANALYTICS, 'services', 'app', 'migrations');
  const files = readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    db.exec(readFileSync(path.join(migDir, f), 'utf8'));
  }
  return db;
}

const report = {
  runId: RUN_ID,
  startedAt: new Date().toISOString(),
  checks: [],
  consoleErrors: [],
  expectedHttpNotices: [],
  bridgeUnexpected404s: [],
  pageErrors: [],
  http5xx: [],
  externalRequests: [],
  bridgeRequests: [],
  failures: [],
  screenshots: {},
};

function recordCheck(name, ok, detail) {
  report.checks.push({ name, status: ok ? 'PASS' : 'FAIL', detail });
  if (!ok) report.failures.push(`${name}: ${detail}`);
}

let server, context, sqlite;
let exitCode = 1;
process.stdout.write(`${lifecycle('Create')}\n`);
const tempDir = path.join(PROJECT_ROOT, 'output', 'test-tmp', RUN_ID);

try {
  mkdirSync(EVIDENCE_DIR, { recursive: true });
  sqlite = buildDb();

  const now = Date.now();
  const encKey = await encryptSecret('synthetic-partner-key', MASTER_KEY);
  const encTok = await encryptSecret('synthetic-access-tok', MASTER_KEY);
  const encRef = await encryptSecret('synthetic-refresh-tok', MASTER_KEY);

  const insShop = sqlite.prepare(`
    INSERT INTO shops (id, channel, shop_id, shop_name, partner_id, partner_key, access_token, refresh_token, token_expire_at, auth_status, app_category, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  // 4 Shopee + 1 Lazada + 1 primary TikTok (6-shop topology) + 1 second TikTok for multi-shop isolation
  insShop.run('row_s1', 'shopee', '1001001', 'Gia Dung Huy Van 1', '2032989', encKey, encTok, encRef, now + 3600_000, 'ACTIVE', 'inhouse', now, now);
  insShop.run('row_s2', 'shopee', '1001002', 'Gia Dung Huy Van 2', '2032989', encKey, encTok, encRef, now + 3600_000, 'ACTIVE', 'inhouse', now, now);
  insShop.run('row_s3', 'shopee', '1001003', 'Gia Dung Huy Van 3', '2032989', encKey, encTok, encRef, now + 3600_000, 'ACTIVE', 'inhouse', now, now);
  insShop.run('row_s4', 'shopee', '1001004', 'Gia Dung Huy Van 4', '2032989', encKey, encTok, encRef, now + 3600_000, 'ACTIVE', 'inhouse', now, now);
  insShop.run('row_l1', 'lazada', '2002001', 'Lazada Huy Van', '135731', encKey, encTok, encRef, now + 3600_000, 'ACTIVE', 'inhouse', now, now);
  insShop.run('row_t1', 'tiktok', '74990123456', 'TikTok Shop Huy Van 1', '', null, null, null, null, 'UNVERIFIED', 'seller_center', now, now);

  const d1 = createD1(sqlite);
  const r2 = createR2();
  const env = {
    DB: d1,
    BUCKET: r2.bucket,
    EVIDENCE_BUCKET: r2.bucket,
    OMIHUB_JWT_SECRET: JWT_SECRET,
    OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
    OMIHUB_ENFORCE_AUTH: 'true',
    TIKTOK_BRIDGE_SECRET: BRIDGE_SECRET,
    ENVIRONMENT: 'test',
  };

  const token = await new StaffAuthService(JWT_SECRET).issueJwt({
    id: 'owner_r39_e2e',
    email: 'owner-e2e@shophuyvan.local',
    fullName: 'Owner R39 E2E',
    role: 'ADMIN',
    allowedShopIds: ['*'],
    status: 'ACTIVE',
    createdAt: now,
  });

  server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    let rel = decodeURIComponent(u.pathname);
    if (rel === '/') rel = '/index.html';
    else if (rel === '/dashboard') rel = '/dashboard.html';
    else if (rel === '/login') rel = '/login.html';
    else if (rel === '/pages/login') rel = '/pages/login.html';
    const target = path.join(FE_ROOT, rel);
    if (!target.startsWith(FE_ROOT) || !existsSync(target) || !statSync(target).isFile()) {
      res.writeHead(404);
      return res.end('not found');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(target)] || 'application/octet-stream' });
    res.end(readFileSync(target));
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;

  context = await chromium.launchPersistentContext(path.join(tempDir, 'chrome-profile'), {
    channel: 'chrome',
    headless: false,
    viewport: { width: 1440, height: 900 },
  });

  await context.route('**/*', async (route) => {
    const req = route.request();
    const u = new URL(req.url());
    if (u.origin === origin && !u.pathname.startsWith('/api/')) return route.continue();
    if (u.origin === API_ORIGIN || (u.origin === origin && u.pathname.startsWith('/api/'))) {
      if (u.pathname.includes('/channels/tiktok/bridge')) {
        report.bridgeRequests.push(`${req.method()} ${u.pathname}${u.search}`);
      }
      const method = req.method();
      const bodyBuffer = method === 'GET' || method === 'HEAD' ? undefined : req.postDataBuffer();
      const response = await app.fetch(new Request(req.url(), { method, headers: req.headers(), body: bodyBuffer }), env);
      const headers = {};
      response.headers.forEach((v, k) => {
        headers[k] = v;
      });
      if (response.status >= 500) {
        report.http5xx.push({ url: req.url(), status: response.status });
      } else if (response.status === 404 && u.pathname.includes('/channels/tiktok/bridge')) {
        report.bridgeUnexpected404s.push(`${req.method()} ${u.pathname}${u.search}`);
      }
      return route.fulfill({
        status: response.status,
        headers,
        body: Buffer.from(await response.arrayBuffer()),
      });
    }
    if (u.origin === 'http://127.0.0.1:19510' || u.origin === 'http://localhost:19510') {
      return route.fulfill({ status: 404, contentType: 'application/json', body: '{"ok":false}' });
    }
    if (u.origin === 'https://seller-vn.tiktok.com') {
      return route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><html><head><title>TikTok Seller Center</title></head><body>TikTok Seller Center</body></html>',
      });
    }
    if (/fonts\.(googleapis|gstatic)\.com$/.test(u.hostname)) {
      return route.fulfill({ status: 200, contentType: 'text/css', body: '' });
    }
    if (u.protocol === 'data:' || u.protocol === 'blob:') return route.continue();
    report.externalRequests.push(req.url());
    return route.abort();
  });

  const page = context.pages()[0] ?? (await context.newPage());
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    if (/Failed to load resource: the server responded with a status of (401 \(Unauthorized\)|404 \(Not Found\))/.test(text)) {
      report.expectedHttpNotices.push(text);
      return;
    }
    report.consoleErrors.push(text);
  });
  page.on('pageerror', (err) => report.pageErrors.push(String(err)));

  // -----------------------------------------------------------------------
  // Phase 1: Unauthenticated + stale localStorage token — redirects to /login, zero 'shopB', zero shell DOM
  // -----------------------------------------------------------------------
  await page.goto(`${origin}/login`, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => {
    window.localStorage.setItem('omihub_staff_token', 'stale.expired.jwt.token');
  });
  await page.goto(`${origin}/dashboard.html#shops`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () =>
      window.location.pathname.endsWith('/login') &&
      document.getElementById('omi-login-form') !== null &&
      document.getElementById('view-shop-list') === null,
    null,
    { timeout: 10000 }
  );
  const hasShopBCallUnauth = report.bridgeRequests.some((r) => r.includes('shopB'));
  recordCheck('1_unauthenticated_no_shopB_bridge_call', !hasShopBCallUnauth, `bridgeCalls=${JSON.stringify(report.bridgeRequests)}`);

  // -----------------------------------------------------------------------
  // Phase 2: Authenticated 6-shop desktop flow
  // -----------------------------------------------------------------------
  await page.evaluate((t) => {
    window.localStorage.setItem('omihub_staff_token', t);
  }, token);
  await page.goto(`${origin}/dashboard.html#shops`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('button.btn-api-tiktok-login[data-tiktok-login-shop="74990123456"]', { state: 'visible', timeout: 10000 });

  const rowCounts = await page.evaluate(() => ({
    totalRows: document.querySelectorAll('#shop-table-tbody tr[data-shopid]').length,
    tiktokLoginBtns: document.querySelectorAll('#shop-table-tbody tr[data-shoptype="tiktok"] button.btn-api-tiktok-login').length,
    shopeeTiktokBtns: document.querySelectorAll('#shop-table-tbody tr[data-shoptype="shopee"] button.btn-api-tiktok-login').length,
    lazadaTiktokBtns: document.querySelectorAll('#shop-table-tbody tr[data-shoptype="lazada"] button.btn-api-tiktok-login').length,
  }));
  recordCheck(
    '2_six_shop_table_tiktok_only_row_button',
    rowCounts.totalRows === 6 && rowCounts.tiktokLoginBtns === 1 && rowCounts.shopeeTiktokBtns === 0 && rowCounts.lazadaTiktokBtns === 0,
    JSON.stringify(rowCounts)
  );

  // Click TikTok row login button -> verify connect uses canonical '74990123456'
  const connectPromise = page.waitForResponse(
    (res) => res.url().includes('/api/v1/channels/tiktok/bridge/connect') && res.request().method() === 'POST',
    { timeout: 10000 }
  );
  await page.locator('button.btn-api-tiktok-login[data-tiktok-login-shop="74990123456"]').click();
  const connectRes = await connectPromise;
  const connectReqBody = JSON.parse(connectRes.request().postData() || '{}');
  await page.waitForFunction(
    () => (document.getElementById('r35-tiktok-bridge-card')?.innerText || '').includes('Đã mở Seller Center — chờ chủ shop tự đăng nhập'),
    null,
    { timeout: 8000 }
  );
  const diagCollapsedInitially = await page.evaluate(() => {
    const d = document.getElementById('r35-tiktok-diagnostics-details');
    return Boolean(d) && !d.open;
  });
  await openDiagnostics(page);
  await page.waitForFunction(
    () => {
      const notice = document.getElementById('r35-bridge-launch-notice')?.innerText || '';
      const card = document.getElementById('r35-tiktok-bridge-card')?.innerText || '';
      const row = document.querySelector('#shop-table-tbody tr[data-canonical-shopid="74990123456"] .tt-row-bridge-status')?.innerText || '';
      return notice.includes('seller-vn.tiktok.com') &&
        card.includes('Đã mở Seller Center — chờ chủ shop tự đăng nhập') &&
        row.includes('Đã mở Seller Center');
    },
    null,
    { timeout: 8000 }
  );
  const officialLinkHref = await page.locator('#r35-link-official-seller-center').getAttribute('href');
  recordCheck(
    '3_row_click_binds_canonical_shop_id_and_official_url',
    diagCollapsedInitially && connectReqBody.shopId === '74990123456' && officialLinkHref === 'https://seller-vn.tiktok.com',
    `diagCollapsed=${diagCollapsedInitially}, reqShopId=${connectReqBody.shopId}, officialHref=${officialLinkHref}`
  );

  // Phase 2b: Modal separation check — opening "+ Liên kết shop mới" -> TikTok AND row "⚙️ Cấu hình" on TikTok
  // enforces Seller Center (NO API), hides Mode Switcher / Partner API / CSV import button,
  // preserves Shopee/Lazada Open API form, and preserves shopId isolation.
  await page.evaluate(() => window.openShopApiConfigModal('new_tiktok'));
  await page.waitForSelector('#modal-shop-api-config.open', { state: 'visible', timeout: 6000 });
  const modalNewTikTokState = await page.evaluate(() => ({
    channel: document.getElementById('cfg-shop-channel')?.value,
    switcherHidden: getComputedStyle(document.getElementById('cfg-tiktok-mode-switcher')).display === 'none',
    partnerBtnHidden: getComputedStyle(document.getElementById('btn-tiktok-mode-partner-api')).display === 'none',
    csvModalBtnHidden: getComputedStyle(document.getElementById('btn-tt-import-csv-modal')).display === 'none',
    sellerPanelVisible: getComputedStyle(document.getElementById('cfg-tiktok-seller-panel')).display !== 'none',
    openApiHidden: getComputedStyle(document.getElementById('cfg-open-api-sections')).display === 'none',
    partnerKeyHidden: document.getElementById('cfg-partner-key')?.offsetParent === null,
    saveBtnHidden: getComputedStyle(document.getElementById('btn-save-shop-config')).display === 'none',
    shopIdVal: document.getElementById('cfg-shop-id')?.value || '',
  }));

  // Attempting to switch TikTok to partner_api stays locked to Seller Center (NO API)
  await page.evaluate(() => window.selectTikTokConnectMode && window.selectTikTokConnectMode('partner_api'));
  const modalPartnerApiState = await page.evaluate(() => ({
    sellerPanelVisible: getComputedStyle(document.getElementById('cfg-tiktok-seller-panel')).display !== 'none',
    openApiHidden: getComputedStyle(document.getElementById('cfg-open-api-sections')).display === 'none',
    saveBtnHidden: getComputedStyle(document.getElementById('btn-save-shop-config')).display === 'none',
  }));

  // Click Shopee/Lazada to confirm Open API compatibility remains intact
  await page.locator('#btn-chan-shopee').click();
  const shopeeModalState = await page.evaluate(() => ({
    channel: document.getElementById('cfg-shop-channel')?.value,
    tiktokSwitcherHidden: getComputedStyle(document.getElementById('cfg-tiktok-mode-switcher')).display === 'none',
    openApiVisible: getComputedStyle(document.getElementById('cfg-open-api-sections')).display !== 'none',
    partnerIdValue: document.getElementById('cfg-partner-id')?.value || '',
    saveBtnVisible: getComputedStyle(document.getElementById('btn-save-shop-config')).display !== 'none',
  }));
  await page.locator('#btn-chan-lazada').click();
  const lazadaModalState = await page.evaluate(() => ({
    channel: document.getElementById('cfg-shop-channel')?.value,
    tiktokSwitcherHidden: getComputedStyle(document.getElementById('cfg-tiktok-mode-switcher')).display === 'none',
    openApiVisible: getComputedStyle(document.getElementById('cfg-open-api-sections')).display !== 'none',
    partnerIdValue: document.getElementById('cfg-partner-id')?.value || '',
    saveBtnVisible: getComputedStyle(document.getElementById('btn-save-shop-config')).display !== 'none',
  }));
  await page.evaluate(() => window.closeModal('modal-shop-api-config'));

  // Open row "⚙️ Cấu hình" on canonical TikTok row 74990123456 -> defaults to Seller Center with 74990123456 context
  await page.locator('#shop-table-tbody tr[data-canonical-shopid="74990123456"] button.btn-api-config').click();
  await page.waitForSelector('#modal-shop-api-config.open', { state: 'visible', timeout: 6000 });
  const modalRowConfigState = await page.evaluate(() => ({
    channel: document.getElementById('cfg-shop-channel')?.value,
    shopId: document.getElementById('cfg-shop-id')?.value,
    sellerPanelVisible: getComputedStyle(document.getElementById('cfg-tiktok-seller-panel')).display !== 'none',
    openApiHidden: getComputedStyle(document.getElementById('cfg-open-api-sections')).display === 'none',
    saveBtnHidden: getComputedStyle(document.getElementById('btn-save-shop-config')).display === 'none',
  }));
  await page.screenshot({ path: DESKTOP_MODAL_SHOT, fullPage: false });
  report.screenshots.desktopModal = { path: DESKTOP_MODAL_SHOT, sha256: fileSha256(DESKTOP_MODAL_SHOT) };

  // Click direct Seller Center button inside modal with REAL window.open (zero mock)
  // Verify real popup opens with opener isolated (window.opener === null), NO false popup-blocked error,
  // official URL, WAITING_USER_LOGIN + no CONNECTED_VERIFIED, and double-click debouncing -> 1 POST
  const preConnectCount = report.bridgeRequests.length;
  const popupPromise = context.waitForEvent('page', { timeout: 10000 });
  const modalConnectPromise = page.waitForResponse(
    (res) => res.url().includes('/api/v1/channels/tiktok/bridge/connect') && res.request().method() === 'POST',
    { timeout: 10000 }
  );
  await page.locator('#btn-tt-open-official-seller').click();
  await page.evaluate(() => document.getElementById('btn-tt-open-official-seller')?.click());
  const [popupPage] = await Promise.all([popupPromise, modalConnectPromise]);
  await popupPage.waitForLoadState('domcontentloaded');
  const popupCheck = {
    url: popupPage.url(),
    openerIsNull: await popupPage.evaluate(() => window.opener === null),
  };
  await popupPage.close();
  await page.waitForTimeout(150);
  const modalConnectCountDelta = report.bridgeRequests
    .slice(preConnectCount)
    .filter((r) => r.startsWith('POST /api/v1/channels/tiktok/bridge/connect')).length;

  // Verify modal "✓ Kiểm tra phiên Seller Center" button calls verify-session cleanly
  const modalVerifyPromise = page.waitForResponse(
    (res) => res.url().includes('/api/v1/channels/tiktok/bridge/verify-session') && res.request().method() === 'POST',
    { timeout: 10000 }
  );
  await page.locator('#btn-tt-verify-seller-session').click();
  await modalVerifyPromise;

  const afterModalOpenSeller = await page.evaluate(() => {
    const statusTxt = document.getElementById('cfg-tt-seller-status')?.innerText || '';
    const feedbackTxt = document.getElementById('cfg-tt-seller-feedback')?.innerText || '';
    return { statusTxt, feedbackTxt };
  });

  // Close & reopen modal via new_tiktok -> keeps shared form #cfg-shop-id empty while Mode A panel retains canonical 74990123456
  await page.evaluate(() => window.closeModal('modal-shop-api-config'));
  await page.evaluate(() => window.openShopApiConfigModal('new_tiktok'));
  await page.waitForSelector('#modal-shop-api-config.open', { state: 'visible', timeout: 6000 });
  const reopenedState = await page.evaluate(() => ({
    formShopId: document.getElementById('cfg-shop-id')?.value || '',
    headerText: document.getElementById('cfg-shop-name-header')?.innerText || '',
    panelSelectVal: document.getElementById('cfg-tt-modal-shop-select')?.value || '',
    panelText: document.getElementById('cfg-tt-seller-shop-context')?.innerText || '',
    sellerPanelVisible: getComputedStyle(document.getElementById('cfg-tiktok-seller-panel')).display !== 'none',
  }));
  await page.evaluate(() => window.closeModal('modal-shop-api-config'));

  recordCheck(
    '3b_modal_enforces_tiktok_seller_center_no_api_and_keeps_shopee_lazada',
    modalNewTikTokState.channel === 'tiktok' &&
      modalNewTikTokState.switcherHidden &&
      modalNewTikTokState.partnerBtnHidden &&
      modalNewTikTokState.csvModalBtnHidden &&
      modalNewTikTokState.sellerPanelVisible &&
      modalNewTikTokState.openApiHidden &&
      modalNewTikTokState.partnerKeyHidden &&
      modalNewTikTokState.saveBtnHidden &&
      modalNewTikTokState.shopIdVal === '' &&
      modalPartnerApiState.sellerPanelVisible &&
      modalPartnerApiState.openApiHidden &&
      modalPartnerApiState.saveBtnHidden &&
      shopeeModalState.channel === 'shopee' &&
      shopeeModalState.tiktokSwitcherHidden &&
      shopeeModalState.openApiVisible &&
      shopeeModalState.partnerIdValue === '2032989' &&
      shopeeModalState.saveBtnVisible &&
      lazadaModalState.channel === 'lazada' &&
      lazadaModalState.tiktokSwitcherHidden &&
      lazadaModalState.openApiVisible &&
      lazadaModalState.partnerIdValue === '135731' &&
      lazadaModalState.saveBtnVisible &&
      modalRowConfigState.channel === 'tiktok' &&
      modalRowConfigState.shopId === '74990123456' &&
      modalRowConfigState.sellerPanelVisible &&
      modalRowConfigState.openApiHidden &&
      modalRowConfigState.saveBtnHidden &&
      modalConnectCountDelta === 1 &&
      popupCheck.url.startsWith('https://seller-vn.tiktok.com') &&
      popupCheck.openerIsNull &&
      !afterModalOpenSeller.feedbackTxt.includes('Popup bị trình duyệt chặn') &&
      afterModalOpenSeller.statusTxt.includes('Đã mở Seller Center') &&
      !afterModalOpenSeller.statusTxt.includes('Đã xác minh') &&
      reopenedState.formShopId === '' &&
      reopenedState.headerText === 'Thêm Gian Hàng Mới' &&
      (reopenedState.panelSelectVal === '74990123456' || reopenedState.panelText.includes('74990123456')) &&
      reopenedState.sellerPanelVisible,
    JSON.stringify({
      modalNewTikTokState,
      modalPartnerApiState,
      shopeeModalState,
      lazadaModalState,
      modalRowConfigState,
      popupCheck,
      feedback: afterModalOpenSeller.feedbackTxt,
      reopenedState,
    })
  );

  // Flow 3c: Cross-channel & button-driven regressions
  // (1) Real "+ Liên kết shop mới" -> TikTok enforces Seller Center (NO API) -> Shopee -> Lazada
  await page.locator('#view-shop-list .page-header-row button.btn-primary').click();
  await page.waitForSelector('#modal-shop-api-config.open', { state: 'visible', timeout: 6000 });
  await page.locator('#btn-chan-tiktok').click();
  const addNewTikTokModeA = await page.evaluate(() => ({
    shopId: document.getElementById('cfg-shop-id')?.value || '',
    header: document.getElementById('cfg-shop-name-header')?.innerText || '',
    switcherHidden: getComputedStyle(document.getElementById('cfg-tiktok-mode-switcher')).display === 'none',
    openApiHidden: getComputedStyle(document.getElementById('cfg-open-api-sections')).display === 'none',
  }));
  await page.evaluate(() => window.selectTikTokConnectMode && window.selectTikTokConnectMode('partner_api'));
  const addNewTikTokModeB = await page.evaluate(() => ({
    shopId: document.getElementById('cfg-shop-id')?.value || '',
    shopName: document.getElementById('cfg-shop-name')?.value || '',
    header: document.getElementById('cfg-shop-name-header')?.innerText || '',
    switcherHidden: getComputedStyle(document.getElementById('cfg-tiktok-mode-switcher')).display === 'none',
    openApiHidden: getComputedStyle(document.getElementById('cfg-open-api-sections')).display === 'none',
  }));
  await page.locator('#btn-chan-shopee').click();
  await page.locator('#btn-chan-lazada').click();
  const addNewThenLazada = await page.evaluate(() => ({
    channel: document.getElementById('cfg-shop-channel')?.value || '',
    shopId: document.getElementById('cfg-shop-id')?.value || '',
    shopName: document.getElementById('cfg-shop-name')?.value || '',
    header: document.getElementById('cfg-shop-name-header')?.innerText || '',
    partnerId: document.getElementById('cfg-partner-id')?.value || '',
  }));
  await page.evaluate(() => window.closeModal('modal-shop-api-config'));

  // (2) Shopee row "⚙️ Cấu hình" -> click TikTok -> verify resolves 74990123456 with HTTP 200 (never 403 WRONG_CHANNEL_SHOP)
  //     then click Shopee back -> original Shopee row ID/shopId preserved
  await page.locator('#shop-table-tbody tr[data-shoptype="shopee"] button.btn-api-config').first().click();
  await page.waitForSelector('#modal-shop-api-config.open', { state: 'visible', timeout: 6000 });
  const beforeSwitchShopee = await page.evaluate(() => ({
    internalId: document.getElementById('cfg-shop-internal-id')?.value || '',
    shopId: document.getElementById('cfg-shop-id')?.value || '',
    shopName: document.getElementById('cfg-shop-name')?.value || '',
  }));
  await page.locator('#btn-chan-tiktok').click();
  const verifyFromShopeeRowPromise = page.waitForResponse(
    (res) => res.url().includes('/api/v1/channels/tiktok/bridge/verify-session') && res.request().method() === 'POST',
    { timeout: 10000 }
  );
  await page.locator('#btn-tt-verify-seller-session').click();
  const verifyFromShopeeRowRes = await verifyFromShopeeRowPromise;
  const verifyFromShopeeRowReq = JSON.parse(verifyFromShopeeRowRes.request().postData() || '{}');
  await page.locator('#btn-chan-shopee').click();
  const afterReturnShopee = await page.evaluate(() => ({
    internalId: document.getElementById('cfg-shop-internal-id')?.value || '',
    shopId: document.getElementById('cfg-shop-id')?.value || '',
    shopName: document.getElementById('cfg-shop-name')?.value || '',
  }));
  await page.evaluate(() => window.closeModal('modal-shop-api-config'));

  // (3) Shopee "+ Thêm App" (preserves Shopee Ads 2034206 & pill), while TikTok row hides legacy "+ Thêm App" & "📁 CSV"
  await page.locator('#shop-table-tbody tr[data-shoptype="shopee"] button.btn-api-add-app').first().click();
  await page.waitForSelector('#modal-shop-api-config.open', { state: 'visible', timeout: 6000 });
  const shopeeAddAppState = await page.evaluate(() => ({
    partnerId: document.getElementById('cfg-partner-id')?.value || '',
    pill: document.getElementById('cfg-app-badge-pill')?.innerText || '',
  }));
  await page.evaluate(() => window.closeModal('modal-shop-api-config'));

  const tiktokRowLegacyHidden = {
    addAppVisible: await page.locator('#shop-table-tbody tr[data-canonical-shopid="74990123456"] button.btn-api-add-app').isVisible(),
    csvVisible: await page.locator('#shop-table-tbody tr[data-canonical-shopid="74990123456"] button.btn-api-tiktok-csv').isVisible(),
  };

  // (4) Modal 401 triggers fail-closed gate redirect + session cleanup when token is cleared
  await page.locator('#shop-table-tbody tr[data-canonical-shopid="74990123456"] button.btn-api-config').click();
  await page.waitForSelector('#modal-shop-api-config.open', { state: 'visible', timeout: 6000 });
  await page.evaluate(() => window.localStorage.removeItem('omihub_staff_token'));
  const modal401Promise = page.waitForResponse(
    (res) => res.url().includes('/api/v1/channels/tiktok/bridge/verify-session') && res.request().method() === 'POST',
    { timeout: 10000 }
  );
  await page.locator('#btn-tt-verify-seller-session').click();
  const modal401Res = await modal401Promise;
  await page.waitForFunction(
    () =>
      window.location.pathname.endsWith('/login') ||
      (document.getElementById('cfg-tt-seller-feedback')?.innerText || '').includes('401'),
    null,
    { timeout: 8000 }
  );
  const modal401Feedback = await page.evaluate(
    () => (window.location.pathname.endsWith('/login') ? 'REDIRECTED_401' : (document.getElementById('cfg-tt-seller-feedback')?.innerText || ''))
  );
  await page.evaluate((t) => {
    window.localStorage.setItem('omihub_staff_token', t);
  }, token);
  if (modal401Feedback === 'REDIRECTED_401') {
    await page.goto(`${origin}/dashboard.html#shops`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#r35-tiktok-diagnostics-details', { state: 'visible', timeout: 10000 });
    await openDiagnostics(page);
    await page.waitForSelector('#r35-btn-bridge-verify', { state: 'visible', timeout: 10000 });
  } else {
    await page.evaluate(() => window.closeModal('modal-shop-api-config'));
  }

  recordCheck(
    '3c_modal_no_cross_channel_contamination_add_app_pill_and_401_feedback',
    addNewTikTokModeA.shopId === '' &&
      addNewTikTokModeA.header === 'Thêm Gian Hàng Mới' &&
      addNewTikTokModeA.switcherHidden &&
      addNewTikTokModeA.openApiHidden &&
      addNewTikTokModeB.shopId === '' &&
      addNewTikTokModeB.shopName === '' &&
      addNewTikTokModeB.header === 'Thêm Gian Hàng Mới' &&
      addNewTikTokModeB.switcherHidden &&
      addNewTikTokModeB.openApiHidden &&
      addNewThenLazada.channel === 'lazada' &&
      addNewThenLazada.shopId === '' &&
      addNewThenLazada.shopName === '' &&
      addNewThenLazada.header === 'Thêm Gian Hàng Mới' &&
      addNewThenLazada.partnerId === '135731' &&
      verifyFromShopeeRowRes.status() === 200 &&
      verifyFromShopeeRowReq.shopId === '74990123456' &&
      afterReturnShopee.internalId === beforeSwitchShopee.internalId &&
      afterReturnShopee.shopId === beforeSwitchShopee.shopId &&
      afterReturnShopee.shopName === beforeSwitchShopee.shopName &&
      shopeeAddAppState.partnerId === '2034206' &&
      shopeeAddAppState.pill === 'Shopee Ads API' &&
      tiktokRowLegacyHidden.addAppVisible === false &&
      tiktokRowLegacyHidden.csvVisible === false &&
      modal401Res.status() === 401 &&
      modal401Feedback.includes('401'),
    JSON.stringify({
      addNewTikTokModeA,
      addNewTikTokModeB,
      addNewThenLazada,
      verifyFromShopeeRow: { status: verifyFromShopeeRowRes.status(), shopId: verifyFromShopeeRowReq.shopId },
      beforeSwitchShopee,
      afterReturnShopee,
      shopeeAddAppState,
      tiktokRowLegacyHidden,
      modal401Status: modal401Res.status(),
      modal401Feedback,
    })
  );

  // Collector posts bare heartbeat -> verifySession shows COLLECTOR_HEARTBEAT_ONLY (NOT verified)
  const appFetcher = async (url, init) => app.fetch(new Request(url, init), env);
  await postSignedBridgeRequest({
    apiBase: 'https://omihub.test',
    endpointPath: '/api/internal/tiktok-bridge/heartbeat',
    secret: BRIDGE_SECRET,
    payload: { shopId: '74990123456', hostLabel: 'WAREHOUSE-PC', maskedAccountIdentity: '09******99' },
    fetcher: appFetcher,
  });
  await openDiagnostics(page);
  await page.locator('#r35-btn-bridge-verify').click();
  await page.waitForFunction(
    () => (document.getElementById('r35-tiktok-bridge-card')?.innerText || '').includes('Máy tính có tín hiệu nhưng chưa xác minh Seller Center'),
    null,
    { timeout: 8000 }
  );
  recordCheck('4_bare_heartbeat_shows_unverified_pc_signal', true, 'COLLECTOR_HEARTBEAT_ONLY honest message rendered');

  // Forged self-attested SELLER_CENTER_SESSION_VERIFIED proof via collector HMAC MUST fail closed 403
  const forgedProofRes = await postSignedBridgeRequest({
    apiBase: 'https://omihub.test',
    endpointPath: '/api/internal/tiktok-bridge/heartbeat',
    secret: BRIDGE_SECRET,
    payload: {
      shopId: '74990123456',
      hostLabel: 'WAREHOUSE-PC',
      maskedAccountIdentity: '09******99',
      sellerVerificationProof: {
        proofType: 'SELLER_CENTER_SESSION_VERIFIED',
        verifiedShopId: '74990123456',
        verifiedSellerOrigin: 'https://seller-vn.tiktok.com',
        maskedAccountIdentity: '09******99',
        verifiedAtEpochMs: Date.now(),
        proofDigest: 'e'.repeat(64),
        collectorAuthenticated: true,
        vendorAttestedByServer: true,
      },
    },
    fetcher: appFetcher,
  });
  if (forgedProofRes.status !== 403 || forgedProofRes.json?.error?.code !== 'VENDOR_ATTESTATION_REQUIRED') {
    throw new Error(`Expected 403 VENDOR_ATTESTATION_REQUIRED for self-attested proof, got ${JSON.stringify(forgedProofRes)}`);
  }

  // Collector posts honest manual login report -> MANUAL_LOGIN_REPORTED_UNVERIFIED + separate OAuth badge + verified=false
  const manualReport = buildManualLoginReport({
    shopId: '74990123456',
    sellerOrigin: 'https://seller-vn.tiktok.com',
    maskedAccountIdentity: '0909128999',
    verifiedAtEpochMs: Date.now(),
    sessionMarker: 'e2e-manual-report-1',
  });
  await postSignedBridgeRequest({
    apiBase: 'https://omihub.test',
    endpointPath: '/api/internal/tiktok-bridge/heartbeat',
    secret: BRIDGE_SECRET,
    payload: { shopId: '74990123456', hostLabel: 'WAREHOUSE-PC', maskedAccountIdentity: manualReport.maskedAccountIdentity, sellerVerificationProof: manualReport },
    fetcher: appFetcher,
  });
  const verifyAfterReportPromise = page.waitForResponse(
    (res) => res.url().includes('/api/v1/channels/tiktok/bridge/verify-session') && res.request().method() === 'POST',
    { timeout: 10000 }
  );
  await openDiagnostics(page);
  await page.locator('#r35-btn-bridge-verify').click();
  const verifyAfterReportJson = await (await verifyAfterReportPromise).json();
  if (
    verifyAfterReportJson?.data?.verified !== false ||
    verifyAfterReportJson?.data?.status !== 'MANUAL_LOGIN_REPORTED_UNVERIFIED' ||
    verifyAfterReportJson?.data?.reason !== 'VENDOR_ATTESTATION_UNAVAILABLE'
  ) {
    throw new Error(`Expected verified=false MANUAL_LOGIN_REPORTED_UNVERIFIED, got ${JSON.stringify(verifyAfterReportJson)}`);
  }
  await page.waitForFunction(
    () => {
      const card = document.getElementById('r35-tiktok-bridge-card');
      const txt = card?.innerText || '';
      return txt.includes('Đang chờ xác minh phiên TikTok') &&
        !txt.includes('Đã đăng nhập Seller Center') &&
        !txt.includes('Official Partner API (OAuth)') &&
        !txt.includes('tiktok-chrome-bridge-collector') &&
        document.getElementById('r35-btn-open-csv-modal') === null &&
        document.getElementById('r35-modal-tiktok-csv') === null;
    },
    null,
    { timeout: 8000 }
  );
  recordCheck('5_manual_login_report_honest_unverified_and_rejects_self_attested_proof', true, 'Rejected self-attested 403; rendered MANUAL_LOGIN_REPORTED_UNVERIFIED without legacy OAuth/CSV controls');

  // Signed snapshot -> order visible in #view-order-list
  await postSignedBridgeRequest({
    apiBase: 'https://omihub.test',
    endpointPath: '/api/internal/tiktok-bridge/snapshot',
    secret: BRIDGE_SECRET,
    payload: {
      shopId: '74990123456',
      sourceShopId: '74990123456',
      orders: [{
        orderSn: 'TT-E2E-ORDER-7499',
        status: 'READY_TO_SHIP',
        totalAmount: 350000,
        currency: 'VND',
        createTime: Math.floor(Date.now() / 1000),
        providerEventTimestamp: Math.floor(Date.now() / 1000),
        items: [{ sku: 'SKU-E2E-1', itemName: 'Ấm siêu tốc SHV', quantity: 1, price: 350000 }],
      }],
    },
    fetcher: appFetcher,
  });

  // Verify primary row removes manual verify button + open collapsed diagnostics for verify & honest syncReadOnly
  const rowManualVerifyCount = await page.locator('#shop-table-tbody button.btn-api-tiktok-verify').count();
  if (rowManualVerifyCount !== 0) {
    throw new Error(`Expected 0 primary row btn-api-tiktok-verify buttons, found ${rowManualVerifyCount}`);
  }
  await openDiagnostics(page);
  await page.locator('#r35-btn-bridge-verify').click();
  await page.waitForFunction(
    () => {
      const txt = document.getElementById('r35-tiktok-bridge-card')?.innerText || '';
      return txt.includes('Đang chờ xác minh phiên TikTok') && txt.includes('Đã nhận dữ liệu tạm thời');
    },
    null,
    { timeout: 8000 }
  );
  const syncPromise = page.waitForResponse(
    (res) => res.url().includes('/api/v1/channels/tiktok/bridge/sync-readonly') && res.request().method() === 'POST',
    { timeout: 10000 }
  );
  await openDiagnostics(page);
  await page.locator('#r35-btn-bridge-sync').click();
  const syncHttpRes = await syncPromise;
  const syncJson = await syncHttpRes.json();
  if (syncJson?.data?.requested !== false || syncJson?.data?.dispatched !== false) {
    throw new Error(`Expected sync-readonly requested=false,dispatched=false got ${JSON.stringify(syncJson)}`);
  }

  const retiredCsvState = await page.evaluate(() => ({
    cardCsvBtnCount: document.querySelectorAll('#r35-btn-open-csv-modal').length,
    csvModalCount: document.querySelectorAll('#r35-modal-tiktok-csv').length,
    rowCsvBtnCount: Array.from(document.querySelectorAll('button.btn-api-tiktok-csv')).filter((el) => getComputedStyle(el).display !== 'none').length,
    openResult: window.OmiHubTikTokBridge?.openCsvModal?.() || null,
  }));
  recordCheck(
    '5b_row_verify_sync_and_retired_csv_negative_contract',
    retiredCsvState.cardCsvBtnCount === 0 &&
      retiredCsvState.csvModalCount === 0 &&
      retiredCsvState.rowCsvBtnCount === 0 &&
      retiredCsvState.openResult?.retired === true,
    JSON.stringify(retiredCsvState)
  );

  // Refresh TikTok card to pick up lastSuccessAt & capture desktop screenshot without sticky header clipping
  await page.evaluate(async () => {
    await window.OmiHubTikTokBridge.refresh();
    const el = document.getElementById('r35-tiktok-bridge-card');
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'instant', block: 'start' });
    }
  });
  await page.waitForFunction(
    () => {
      const txt = document.getElementById('r35-tiktok-bridge-card')?.innerText || '';
      return txt.includes('Đang chờ xác minh phiên TikTok') && txt.includes('Đã nhận dữ liệu tạm thời');
    },
    null,
    { timeout: 8000 }
  );
  const cardTopY = await page.evaluate(() => {
    const h3 = document.querySelector('#r35-tiktok-bridge-card h3');
    return h3 ? h3.getBoundingClientRect().top : -1;
  });
  recordCheck('5c_desktop_card_title_unclipped_below_sticky_header', cardTopY >= 64, `cardTopY=${cardTopY}`);
  await page.screenshot({ path: DESKTOP_SHOT, fullPage: false });
  report.screenshots.desktop = { path: DESKTOP_SHOT, sha256: fileSha256(DESKTOP_SHOT) };

  await page.evaluate(async () => {
    window.switchMainView('view-order-list', 'Đơn Hàng');
    await window.hydrateFromLiveApi();
  });
  await page.waitForFunction(
    () => (document.getElementById('orders-table-tbody')?.innerText || '').includes('TT-E2E-ORDER-7499'),
    null,
    { timeout: 10000 }
  );
  recordCheck('6_ingested_tiktok_order_visible_in_order_list', true, 'TT-E2E-ORDER-7499 rendered in #orders-table-tbody');

  // Multi-TikTok-shop switching isolation
  insShop.run('row_t2', 'tiktok', '74990999888', 'TikTok Shop Huy Van 2', '', null, null, null, null, 'UNVERIFIED', 'seller_center', now, now);
  await page.evaluate(async () => {
    window.switchMainView('view-shop-list', 'Quản Lý Shop');
    await window.hydrateFromLiveApi();
  });
  await page.waitForSelector('#r35-tiktok-shop-selector', { state: 'visible', timeout: 8000 });
  await page.locator('#r35-tiktok-shop-selector').selectOption('74990999888');
  await page.waitForFunction(
    () => (document.getElementById('r35-bridge-active-shop-id')?.textContent || '').trim() === '74990999888' &&
      (document.getElementById('r35-tiktok-bridge-card')?.innerText || '').includes('Chưa đăng nhập Seller Center'),
    null,
    { timeout: 8000 }
  );
  recordCheck('7_multi_tiktok_shop_isolation', true, 'Switching to 74990999888 shows isolated NOT_CONNECTED state');

  // Multi-TikTok-shop modal edit-mode switch keeps #cfg-shop-internal-id, #cfg-shop-id, #cfg-shop-name synchronized
  await page.locator('#shop-table-tbody tr[data-canonical-shopid="74990123456"] button.btn-api-config').click();
  await page.waitForSelector('#modal-shop-api-config.open', { state: 'visible', timeout: 6000 });
  const beforeMultiSwitch = await page.evaluate(() => ({
    internalId: document.getElementById('cfg-shop-internal-id')?.value || '',
    shopId: document.getElementById('cfg-shop-id')?.value || '',
  }));
  await page.locator('#cfg-tt-modal-shop-select').selectOption('74990999888');
  await page.waitForFunction(
    () => (document.getElementById('cfg-shop-internal-id')?.value || '') === 'row_t2',
    null,
    { timeout: 6000 }
  );
  const afterMultiSwitch = await page.evaluate(() => ({
    internalId: document.getElementById('cfg-shop-internal-id')?.value || '',
    shopId: document.getElementById('cfg-shop-id')?.value || '',
    shopName: document.getElementById('cfg-shop-name')?.value || '',
    header: document.getElementById('cfg-shop-name-header')?.innerText || '',
  }));
  await page.evaluate(() => window.closeModal('modal-shop-api-config'));
  recordCheck(
    '7b_modal_edit_multi_tiktok_switch_syncs_internal_id_and_shop_fields',
    beforeMultiSwitch.internalId === 'row_t1' &&
      beforeMultiSwitch.shopId === '74990123456' &&
      afterMultiSwitch.internalId === 'row_t2' &&
      afterMultiSwitch.shopId === '74990999888' &&
      afterMultiSwitch.shopName === 'TikTok Shop Huy Van 2' &&
      afterMultiSwitch.header === 'TikTok Shop Huy Van 2',
    JSON.stringify({ beforeMultiSwitch, afterMultiSwitch })
  );

  // -----------------------------------------------------------------------
  // Phase 3: Mobile iPhone 390x844 viewport & reauth flow
  // -----------------------------------------------------------------------
  await page.locator('#r35-tiktok-shop-selector').selectOption('74990123456');
  await page.waitForFunction(
    () => (document.getElementById('r35-bridge-active-shop-id')?.textContent || '').trim() === '74990123456',
    null,
    { timeout: 6000 }
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => window.OmiHubTikTokBridge.refresh());
  await page.waitForSelector('#r35-btn-bridge-reauth-mobile', { state: 'visible', timeout: 8000 });

  const mobileState = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    hasOfficialLink: document.getElementById('r35-link-official-seller-center-mobile')?.getAttribute('href') === 'https://seller-vn.tiktok.com',
    noticeText: document.getElementById('r35-mobile-collector-notice')?.innerText || '',
    desktopNoticeDisplay: getComputedStyle(document.getElementById('r35-bridge-launch-notice')).display,
  }));
  await page.locator('#r35-btn-bridge-reauth-mobile').click();
  await page.waitForFunction(
    () => (document.getElementById('r35-tiktok-bridge-card')?.innerText || '').includes('Cần đăng nhập lại trên Seller Center'),
    null,
    { timeout: 8000 }
  );
  await page.screenshot({ path: MOBILE_SHOT, fullPage: false });
  report.screenshots.mobile = { path: MOBILE_SHOT, sha256: fileSha256(MOBILE_SHOT) };

  // Also check mobile 390px modal scrollability & footer visibility inside #modal-shop-api-config
  await page.evaluate(() => window.openShopApiConfigModal('new_tiktok'));
  await page.waitForSelector('#modal-shop-api-config.open', { state: 'visible', timeout: 6000 });
  await page.screenshot({ path: MOBILE_MODAL_SHOT, fullPage: false });
  report.screenshots.mobileModal = { path: MOBILE_MODAL_SHOT, sha256: fileSha256(MOBILE_MODAL_SHOT) };
  const mobileModalGeom = await page.evaluate(() => {
    const body = document.querySelector('#modal-shop-api-config .modal-body');
    const footer = document.querySelector('#modal-shop-api-config .modal-footer');
    const closeBtn = document.querySelector('#modal-shop-api-config .modal-footer .btn-secondary');
    const bodyStyle = body ? getComputedStyle(body) : null;
    const closeRect = closeBtn ? closeBtn.getBoundingClientRect() : null;
    const footerRect = footer ? footer.getBoundingClientRect() : null;
    return {
      docScrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      overflowY: bodyStyle ? bodyStyle.overflowY : '',
      footerBottom: footerRect ? Math.round(footerRect.bottom) : -1,
      closeBtnBottom: closeRect ? Math.round(closeRect.bottom) : -1,
      closeBtnTop: closeRect ? Math.round(closeRect.top) : -1,
    };
  });
  await page.evaluate(() => window.closeModal('modal-shop-api-config'));

  recordCheck(
    '8_mobile_390px_honest_notice_no_overflow_reauth_and_modal_unclipped',
    mobileState.scrollWidth <= 392 &&
      mobileState.hasOfficialLink &&
      mobileState.noticeText.includes('không tự xác thực collector trên máy tính') &&
      mobileState.desktopNoticeDisplay === 'none' &&
      mobileModalGeom.docScrollWidth <= 392 &&
      (mobileModalGeom.overflowY === 'auto' || mobileModalGeom.overflowY === 'scroll') &&
      mobileModalGeom.footerBottom <= mobileModalGeom.innerHeight &&
      mobileModalGeom.closeBtnBottom <= mobileModalGeom.innerHeight &&
      mobileModalGeom.closeBtnTop >= 0,
    JSON.stringify({ scrollWidth: mobileState.scrollWidth, hasOfficialLink: mobileState.hasOfficialLink, desktopNoticeDisplay: mobileState.desktopNoticeDisplay, mobileModalGeom })
  );

  // Global error invariants
  const anyShopBCall = report.bridgeRequests.some((r) => r.includes('shopB'));
  recordCheck('9_zero_shopB_calls_across_all_requests', !anyShopBCall, JSON.stringify(report.bridgeRequests));
  recordCheck(
    '10_zero_console_page_5xx_external_errors',
    report.consoleErrors.length === 0 &&
      report.bridgeUnexpected404s.length === 0 &&
      report.pageErrors.length === 0 &&
      report.http5xx.length === 0 &&
      report.externalRequests.length === 0,
    JSON.stringify({
      consoleErrors: report.consoleErrors.length,
      bridgeUnexpected404s: report.bridgeUnexpected404s.length,
      expectedHttpNotices: report.expectedHttpNotices.length,
      pageErrors: report.pageErrors.length,
      http5xx: report.http5xx.length,
      external: report.externalRequests.length,
    })
  );

  exitCode = report.failures.length === 0 ? 0 : 1;
} catch (err) {
  report.failures.push(`HARNESS_ERROR: ${err?.stack || err}`);
} finally {
  report.finishedAt = new Date().toISOString();
  try { await context?.close(); } catch { /* ignore */ }
  try { server?.close(); } catch { /* ignore */ }
  try { sqlite?.close(); } catch { /* ignore */ }

  process.stdout.write(`${lifecycle('Cleanup')}\n`);
  if (!process.env.OUTER_SANDBOX_ACTIVE) {
    const verifyOut = lifecycle('VerifyAll');
    process.stdout.write(`${verifyOut}\n`);
    if (!/RESIDUE_COUNT=0/.test(verifyOut)) {
      report.failures.push('TEST_RESIDUE_DETECTED');
      exitCode = 1;
    }
  }
  report.verdict = exitCode === 0 ? 'PASS' : 'FAIL';
  try {
    writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2), 'utf8');
  } catch { /* best-effort */ }
  process.stdout.write(`R39_TIKTOK_BROWSER_E2E_VERDICT=${report.verdict} failures=${report.failures.length}\n`);
  process.exit(exitCode);
}
