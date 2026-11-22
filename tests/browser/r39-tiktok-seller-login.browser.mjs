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
} from '../../ops/dev/tiktok-chrome-bridge-collector.mjs';

const ANALYTICS = path.resolve(import.meta.dirname, '..', '..');
const FE_ROOT = path.join(ANALYTICS, 'apps', 'fe');
const PROJECT_ROOT = 'E:\\ShopHuyVan';
const LIFECYCLE = path.join(PROJECT_ROOT, 'tools', 'SHV_TEST_ARTIFACT_LIFECYCLE.ps1');
const RUN_ID = `r39-tiktok-browser-${Date.now()}`;
const EVIDENCE_DIR = path.join(PROJECT_ROOT, 'output', 'evidence', 'r39-tiktok-seller-login');
const REPORT_PATH = path.join(EVIDENCE_DIR, 'browser-e2e-report.json');
const DESKTOP_SHOT = path.join(EVIDENCE_DIR, 'desktop-tiktok-login.png');
const MOBILE_SHOT = path.join(EVIDENCE_DIR, 'mobile-tiktok-login.png');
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
    if (rel === '/' || rel === '/dashboard') rel = '/dashboard.html';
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
  // Phase 1: Unauthenticated + stale localStorage token on 401 — zero 'shopB', locked UI
  // -----------------------------------------------------------------------
  await page.addInitScript(() => {
    window.localStorage.setItem('omihub_staff_token', 'stale.expired.jwt.token');
  });
  await page.goto(`${origin}/dashboard.html#shops`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () =>
      window.__OMIHUB_LIVE_STATE__?.connected === true &&
      Array.isArray(window.__OMIHUB_LIVE_STATE__?.publicShopPreview) &&
      window.__OMIHUB_LIVE_STATE__.publicShopPreview.length === 6,
    null,
    { timeout: 10000 }
  );
  await page.waitForSelector('#r35-btn-bridge-staff-login', { state: 'visible', timeout: 10000 });
  const hasShopBCallUnauth = report.bridgeRequests.some((r) => r.includes('shopB'));
  recordCheck('1_unauthenticated_no_shopB_bridge_call', !hasShopBCallUnauth, `bridgeCalls=${JSON.stringify(report.bridgeRequests)}`);

  // -----------------------------------------------------------------------
  // Phase 2: Authenticated 6-shop desktop flow
  // -----------------------------------------------------------------------
  await page.evaluate((t) => {
    window.localStorage.setItem('omihub_staff_token', t);
    return window.hydrateFromLiveApi();
  }, token);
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
    connectReqBody.shopId === '74990123456' && officialLinkHref === 'https://seller-vn.tiktok.com',
    `reqShopId=${connectReqBody.shopId}, officialHref=${officialLinkHref}`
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
      const txt = document.getElementById('r35-tiktok-bridge-card')?.innerText || '';
      return txt.includes('Đang chờ xác minh phiên TikTok') &&
        !txt.includes('Đã đăng nhập Seller Center') &&
        txt.includes('Official Partner API (OAuth): Chưa ủy quyền');
    },
    null,
    { timeout: 8000 }
  );
  recordCheck('5_manual_login_report_honest_unverified_and_rejects_self_attested_proof', true, 'Rejected self-attested 403; rendered MANUAL_LOGIN_REPORTED_UNVERIFIED & separate OAuth badge');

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
        providerEventTimestamp: Math.floor(Date.now() / 1000),
        items: [{ sku: 'SKU-E2E-1', itemName: 'Ấm siêu tốc SHV', quantity: 1, price: 350000 }],
      }],
    },
    fetcher: appFetcher,
  });

  // Row '✓ Phiên' action + honest syncReadOnly + Row '📁 CSV' modal preview & commit E2E
  await page.locator('button.btn-api-tiktok-verify[data-tiktok-verify-shop="74990123456"]').click();
  await page.waitForFunction(
    () => {
      const txt = document.getElementById('r35-tiktok-bridge-card')?.innerText || '';
      return txt.includes('Đang chờ xác minh phiên TikTok') && txt.includes('Đã nhận đơn qua Collector/CSV');
    },
    null,
    { timeout: 8000 }
  );
  const syncPromise = page.waitForResponse(
    (res) => res.url().includes('/api/v1/channels/tiktok/bridge/sync-readonly') && res.request().method() === 'POST',
    { timeout: 10000 }
  );
  await page.locator('#r35-btn-bridge-sync').click();
  const syncHttpRes = await syncPromise;
  const syncJson = await syncHttpRes.json();
  if (syncJson?.data?.requested !== false || syncJson?.data?.dispatched !== false) {
    throw new Error(`Expected sync-readonly requested=false,dispatched=false got ${JSON.stringify(syncJson)}`);
  }

  // Open CSV modal from row button, check .r35-modal-box solid white surface, preview + commit CSV order
  await page.locator('button.btn-api-tiktok-csv[data-tiktok-csv-shop="74990123456"]').click();
  await page.waitForSelector('#r35-modal-tiktok-csv.open', { state: 'visible', timeout: 8000 });
  const modalBg = await page.evaluate(() => {
    const box = document.querySelector('#r35-modal-tiktok-csv .r35-modal-box');
    return box ? getComputedStyle(box).backgroundColor : '';
  });
  await page.locator('#tt-csv-textarea').fill([
    'Order ID,Order Status,Seller SKU,Product Name,Quantity,SKU Unit Original Price',
    'TT-E2E-CSV-7499,Awaiting_Shipment,SKU-CSV-1,Bình nước SHV,1,185000',
  ].join('\n'));
  await page.locator('#btn-tt-csv-preview').click();
  await page.waitForSelector('#r35-btn-csv-commit', { state: 'visible', timeout: 8000 });
  const csvCommitPromise = page.waitForResponse(
    (res) => res.url().includes('/api/v1/channels/tiktok/import-csv') && res.request().method() === 'POST',
    { timeout: 10000 }
  );
  await page.locator('#r35-btn-csv-commit').click();
  await csvCommitPromise;
  await page.waitForSelector('#r35-modal-tiktok-csv', { state: 'hidden', timeout: 8000 });
  recordCheck(
    '5b_row_verify_sync_and_csv_modal_workflow',
    modalBg === 'rgb(255, 255, 255)',
    `modalBg=${modalBg}`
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
      return txt.includes('Đang chờ xác minh phiên TikTok') && txt.includes('Đã nhận đơn qua Collector/CSV');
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

  recordCheck(
    '8_mobile_390px_honest_notice_no_overflow_reauth',
    mobileState.scrollWidth <= 392 &&
      mobileState.hasOfficialLink &&
      mobileState.noticeText.includes('không tự xác thực collector trên máy tính') &&
      mobileState.desktopNoticeDisplay === 'none',
    JSON.stringify({ scrollWidth: mobileState.scrollWidth, hasOfficialLink: mobileState.hasOfficialLink, desktopNoticeDisplay: mobileState.desktopNoticeDisplay })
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
  const verifyOut = lifecycle('VerifyAll');
  process.stdout.write(`${verifyOut}\n`);
  if (!/RESIDUE_COUNT=0/.test(verifyOut)) {
    report.failures.push('TEST_RESIDUE_DETECTED');
    exitCode = 1;
  }
  report.verdict = exitCode === 0 ? 'PASS' : 'FAIL';
  try {
    writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2), 'utf8');
  } catch { /* best-effort */ }
  process.stdout.write(`R39_TIKTOK_BROWSER_E2E_VERDICT=${report.verdict} failures=${report.failures.length}\n`);
  process.exit(exitCode);
}
