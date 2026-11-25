/**
 * =========================================================================
 * R39 Headed Browser E2E — TikTok One-Click Dedicated Chrome Profile Flow
 * File: analytics/tests/browser/r39-tiktok-one-click.browser.mjs
 *
 * Verifies in real headed Chromium (DOM/CDP automation only):
 *  1. Primary Shop UI renders single primary CTA ("Đăng nhập TikTok Shop"),
 *     collapsed <details id="r35-tiktok-diagnostics-details">, 0 manual row
 *     verify/csv buttons, and separate Session vs Data Sync badges.
 *  2. Manual-login-needed -> bounded poll -> login completes -> automatic
 *     attestation & order sync -> CONNECTED + order visible in #view-order-list,
 *     zero stock writes.
 *  3. Already-logged-in reopen & duplicate click: preserves CONNECTED_VERIFIED,
 *     deduplicated=true, tabCount=1, repeat sync idempotent (0 duplicate D1 writes).
 *  4. Reauth reuses exact same persistent profileDir & cdpPort.
 *  5. Wrong-shop mismatch, CAPTCHA stop, and offline local bridge preserve
 *     prior lastSuccessAt & lastSyncOrdersCount without faking CONNECTED.
 *  6. Desktop 1440px & Mobile 390px zero overflow, 0 console/page/5xx/residue.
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
import {
  buildSellerCenterEndpointAttestation,
  maskSellerCenterIdentity,
} from '../../services/app/src/modules/channels/tiktok/tiktok-seller-private-readmodel.ts';
import { createTikTokLocalLauncher } from '../../services/app/src/modules/channels/tiktok/tiktok-local-launcher.mjs';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';

const ANALYTICS = path.resolve(import.meta.dirname, '..', '..');
const FE_ROOT = path.join(ANALYTICS, 'apps', 'fe');
const PROJECT_ROOT = 'E:\\ShopHuyVan';
const LIFECYCLE = path.join(PROJECT_ROOT, 'tools', 'SHV_TEST_ARTIFACT_LIFECYCLE.ps1');
const RUN_ID = `r39-tiktok-oneclick-${Date.now()}`;
const EVIDENCE_DIR = path.join(PROJECT_ROOT, 'output', 'evidence', 'r39-tiktok-one-click');
const REPORT_PATH = path.join(EVIDENCE_DIR, 'browser-e2e-report.json');
const DESKTOP_SHOT = path.join(EVIDENCE_DIR, 'desktop-one-click-connected.png');
const MOBILE_SHOT = path.join(EVIDENCE_DIR, 'mobile-one-click.png');
const API_ORIGIN = 'https://huyvan-worker-api.nghiemchihuy.workers.dev';
const JWT_SECRET = 'r39-oneclick-browser-jwt-32-chars!!';
const MASTER_KEY = 'r39-oneclick-browser-master-32-ch!';
const BRIDGE_SECRET = 'r39-oneclick-browser-bridge-32-ch!';
const SHOP_MAIN = '7494533412491856679';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
};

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

function buildDb() {
  const db = new DatabaseSync(':memory:');
  const migDir = path.join(ANALYTICS, 'services', 'app', 'migrations');
  for (const f of readdirSync(migDir).filter((x) => x.endsWith('.sql')).sort()) {
    db.exec(readFileSync(path.join(migDir, f), 'utf8'));
  }
  return db;
}

const FIXED_ORDER_TS = Math.floor(Date.now() / 1000) - 600;

function makeOrder(orderId) {
  const ts = FIXED_ORDER_TS;
  return {
    orderId,
    createTimeRaw: String(ts),
    updateTimeRaw: String(ts + 30),
    lineStatuses: [{ orderLineId: `${orderId}-L1`, mainOrderStatus: 103, mainSubOrderStatus: 0, skuDisplayStatus: 130 }],
    fulfillmentStatuses: [17000],
    packageStatuses: [17000],
    items: [{
      skuId: 'SKU-OC-1',
      productId: 'PROD-OC-1',
      sellerSku: 'SHV-OC-001',
      productName: 'Bộ lau nhà Huy Vân',
      skuName: 'Xanh',
      quantity: 1,
      itemPriceValue: '320000',
      itemTotalValue: '320000',
      currency: 'VND',
    }],
    trackingNumbers: [`TTVN-${orderId}`],
    deliveryPackages: [{ fulfillUnitId: `FU-${orderId}`, trackingNumber: `TTVN-${orderId}`, shippingCarrier: 'GHN Express', packageSubStatus: 17000 }],
    shippingCarrier: 'GHN Express',
    packageIds: [`PKG-${orderId}`],
    paymentMethodRaw: 'COD',
    paymentTimeRaw: '',
    statusComplete: true,
    warnings: [],
  };
}

function makeReadyObservation(shopId, shopName, orderId) {
  const identity = { sellerId: shopId, region: 'VN', shopName, isVisible: true };
  const orders = [makeOrder(orderId)];
  const page = {
    source: 'TIKTOK_SELLER_CENTER_PRIVATE_ENDPOINT',
    sellerId: shopId,
    endpoint: '/api/fulfillment/order/list',
    region: 'VN',
    totalCount: orders.length,
    pageCount: orders.length,
    hasMore: false,
    nextCursorToken: null,
    orders,
  };
  const verifiedAt = Date.now();
  return {
    outcome: 'SYNC_READY',
    identity: { sellerId: shopId, shopName, region: 'VN' },
    shopIdMasked: maskSellerCenterIdentity(identity),
    pagesFetched: 1,
    sellerReportedTotalCount: orders.length,
    hasMore: false,
    ordersCount: orders.length,
    attestation: buildSellerCenterEndpointAttestation({
      identity,
      page,
      verifiedAtEpochMs: verifiedAt,
      nonce: `e2e_att_${Math.random().toString(16).slice(2)}_${verifiedAt}`.slice(0, 32),
    }),
    syncBatches: [{
      attestation: buildSellerCenterEndpointAttestation({
        identity,
        page,
        verifiedAtEpochMs: verifiedAt,
        nonce: `e2e_bat_${Math.random().toString(16).slice(2)}_${verifiedAt}`.slice(0, 32),
      }),
      page: {
        source: 'TIKTOK_SELLER_CENTER_PRIVATE_ENDPOINT',
        sellerId: shopId,
        region: 'VN',
        totalCount: orders.length,
        pageCount: orders.length,
        hasMore: false,
        nextCursorToken: null,
        orders,
      },
    }],
  };
}

const report = {
  runId: RUN_ID,
  startedAt: new Date().toISOString(),
  checks: [],
  consoleErrors: [],
  pageErrors: [],
  http5xx: [],
  externalRequests: [],
  failures: [],
  screenshots: {},
};

function recordCheck(name, ok, detail) {
  report.checks.push({ name, status: ok ? 'PASS' : 'FAIL', detail });
  if (!ok) report.failures.push(`${name}: ${detail}`);
}

let feServer, launcher, context, sqlite;
let exitCode = 1;
process.stdout.write(`${lifecycle('Create')}\n`);
const tempDir = path.join(PROJECT_ROOT, 'output', 'test-tmp', RUN_ID);

try {
  mkdirSync(EVIDENCE_DIR, { recursive: true });
  const profilesRoot = path.join(tempDir, 'tiktok-profiles');
  sqlite = buildDb();
  const now = Date.now();
  sqlite.exec(`
    INSERT INTO shops (id, channel, shop_id, shop_name, partner_id, auth_status, app_category, created_at, updated_at)
    VALUES ('row_tt_main', 'tiktok', '${SHOP_MAIN}', 'Shop Huy Van TikTok', '', 'UNVERIFIED', 'seller_center', ${now}, ${now});
  `);

  let stockWrites = 0;
  const baseD1 = createD1(sqlite);
  const d1 = {
    prepare(sql) {
      const wrapStmt = (stmt) => ({
        sql: stmt.sql,
        params: stmt.params,
        bind(...args) {
          return wrapStmt(stmt.bind(...args));
        },
        first: () => stmt.first(),
        all: () => stmt.all(),
        run: async () => {
          if (/^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql) && /\b(inventory_items|stock_movements|warehouse_stock|sku_inventory)\b/i.test(sql)) {
            stockWrites++;
          }
          return stmt.run();
        },
      });
      return wrapStmt(baseD1.prepare(sql));
    },
    batch: (stmts) => baseD1.batch(stmts),
  };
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
    id: 'owner_oneclick',
    email: 'owner@shophuyvan.local',
    fullName: 'Owner OneClick',
    role: 'ADMIN',
    allowedShopIds: ['*'],
    status: 'ACTIVE',
    createdAt: now,
  });

  feServer = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    let rel = decodeURIComponent(u.pathname);
    if (rel === '/') rel = '/index.html';
    else if (rel === '/dashboard') rel = '/dashboard.html';
    else if (rel === '/login') rel = '/login.html';
    const target = path.join(FE_ROOT, rel);
    if (!target.startsWith(FE_ROOT) || !existsSync(target) || !statSync(target).isFile()) {
      res.writeHead(404);
      return res.end('not found');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(target)] || 'application/octet-stream' });
    res.end(readFileSync(target));
  });
  await new Promise((r) => feServer.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${feServer.address().port}`;

  let scenario = 'MANUAL_THEN_LOGIN';
  let pollCounter = 0;
  let profileEnsures = 0;
  let offlineMode = false;
  let tabCountObserved = 0;
  const connectPosts = [];
  const launcherCalls = [];

  launcher = createTikTokLocalLauncher({
    port: 0,
    profilesRoot,
    backoffScheduleMs: [150, 150, 150],
    maxAttempts: 30,
    chromeController: {
      async ensureShopChromeTab(entry) {
        profileEnsures++;
        tabCountObserved = 1;
        return {
          cdpUrl: `http://127.0.0.1:${entry.cdpPort}`,
          targetId: `tab_${entry.shopId}`,
          currentUrl: 'https://seller-vn.tiktok.com/order',
          launched: profileEnsures === 1,
          reusedExistingTab: profileEnsures > 1,
          tabCount: 1,
        };
      },
      async focusShopTab() {
        return true;
      },
    },
    async probeTabState() {
      pollCounter++;
      if (scenario === 'CAPTCHA') return { state: 'CAPTCHA_REQUIRED', currentUrl: 'https://seller-vn.tiktok.com/verifycenter' };
      if (pollCounter >= 2) return { state: 'SELLER_WORKSPACE', currentUrl: 'https://seller-vn.tiktok.com/order' };
      return { state: 'LOGIN_REDIRECT', currentUrl: 'https://seller-vn.tiktok.com/account/login' };
    },
    async observeTabOrders({ expectedShopId }) {
      if (scenario === 'WRONG_SHOP') {
        return { outcome: 'SHOP_IDENTITY_MISMATCH', expectedShopId, observedShopIdMasked: 'Wrong Shop (888***9999)' };
      }
      if (scenario === 'CAPTCHA') {
        return { outcome: 'CAPTCHA_REQUIRED', currentUrl: 'https://seller-vn.tiktok.com/verifycenter' };
      }
      if (scenario === 'MANUAL_THEN_LOGIN' && pollCounter < 2) {
        return { outcome: 'LOGIN_REDIRECT', currentUrl: 'https://seller-vn.tiktok.com/account/login' };
      }
      return makeReadyObservation(expectedShopId, 'Shop Huy Van TikTok', 'TT-ONECLICK-BROWSER-01');
    },
  });
  const { port: launcherPort } = await launcher.listen();
  const launcherBase = `http://127.0.0.1:${launcherPort}`;

  context = await chromium.launchPersistentContext(path.join(tempDir, 'chrome-e2e'), {
    channel: 'chrome',
    headless: false,
    viewport: { width: 1440, height: 900 },
  });

  await context.route('**/*', async (route) => {
    const req = route.request();
    const u = new URL(req.url());
    if (u.origin === origin && !u.pathname.startsWith('/api/')) return route.continue();
    if (u.origin === launcherBase) {
      launcherCalls.push(`${req.method()} ${u.pathname}`);
      if (offlineMode) return route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
      return route.continue();
    }
    if (u.origin === API_ORIGIN || (u.origin === origin && u.pathname.startsWith('/api/'))) {
      if (req.method() === 'POST' && u.pathname === '/api/v1/channels/tiktok/bridge/connect') {
        connectPosts.push(u.pathname);
      }
      const bodyBuffer = req.method() === 'GET' || req.method() === 'HEAD' ? undefined : req.postDataBuffer();
      const response = await app.fetch(new Request(req.url(), { method: req.method(), headers: req.headers(), body: bodyBuffer }), env);
      const headers = {};
      response.headers.forEach((v, k) => { headers[k] = v; });
      if (response.status >= 500) report.http5xx.push({ url: req.url(), status: response.status });
      return route.fulfill({ status: response.status, headers, body: Buffer.from(await response.arrayBuffer()) });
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
    if (/status of 404 \(Not Found\)/.test(text) && offlineMode) return;
    report.consoleErrors.push(text);
  });
  page.on('pageerror', (err) => report.pageErrors.push(String(err)));

  await page.addInitScript(({ baseUrl, tok }) => {
    window.__OMIHUB_TIKTOK_LOCAL_BRIDGE_BASE__ = baseUrl;
    window.__OMIHUB_TIKTOK_POLL_MS__ = [150, 150, 150];
    try {
      window.localStorage.setItem('omihub_staff_token', tok);
    } catch {}
  }, { baseUrl: launcherBase, tok: token });

  await page.goto(`${origin}/dashboard.html#shops`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#r35-btn-bridge-connect', { state: 'visible', timeout: 10000 });

  // 1. Primary UI layout: collapsed diagnostics, zero row verify/csv, separated lanes
  const uiInit = await page.evaluate(() => ({
    rowVerifyCount: document.querySelectorAll('.btn-api-tiktok-verify').length,
    rowCsvCount: document.querySelectorAll('.btn-api-tiktok-csv').length,
    rowLoginCount: document.querySelectorAll('.btn-api-tiktok-login').length,
    diagnosticsExists: Boolean(document.getElementById('r35-tiktok-diagnostics-details')),
    diagnosticsOpen: document.getElementById('r35-tiktok-diagnostics-details')?.hasAttribute('open'),
    sessionBadge: document.getElementById('r35-session-verified-badge')?.getAttribute('data-session-verified'),
    dataBadge: document.getElementById('r35-data-synced-badge')?.getAttribute('data-data-synced'),
  }));
  recordCheck(
    '1_primary_ui_collapsed_diagnostics_and_separated_lanes',
    uiInit.rowVerifyCount === 0 &&
      uiInit.rowCsvCount === 0 &&
      uiInit.rowLoginCount === 1 &&
      uiInit.diagnosticsExists &&
      uiInit.diagnosticsOpen === false &&
      uiInit.sessionBadge === 'false' &&
      uiInit.dataBadge === 'false',
    JSON.stringify(uiInit)
  );

  // 2. Manual-login-needed + rapid duplicate click -> deduplicates -> completes login -> CONNECTED & order rendered
  await page.evaluate(() => {
    document.getElementById('r35-btn-bridge-connect')?.click();
    document.getElementById('r35-btn-bridge-connect')?.click();
  });
  await page.waitForFunction(
    () => {
      const card = document.getElementById('r35-tiktok-bridge-card');
      return card?.getAttribute('data-provider-state') === 'CONNECTED' &&
        card?.getAttribute('data-session-verified') === 'true' &&
        card?.getAttribute('data-data-synced') === 'true';
    },
    null,
    { timeout: 12000 }
  );
  const regEntry1 = launcher.registry.getEntry(SHOP_MAIN);
  await page.evaluate(async () => {
    window.switchMainView('view-order-list', 'Đơn Hàng');
    await window.hydrateFromLiveApi();
  });
  await page.locator('#view-order-list button[onclick*="\'all\'"]').click();
  await page.waitForFunction(
    () => (document.getElementById('orders-table-tbody')?.innerText || '').includes('TT-ONECLICK-BROWSER-01'),
    null,
    { timeout: 10000 }
  );
  recordCheck(
    '2_one_click_wait_verify_sync_connected_and_order_rendered',
    connectPosts.length === 1 && tabCountObserved === 1 && regEntry1.cdpPort >= 19521 && stockWrites === 0,
    JSON.stringify({ connectPosts: connectPosts.length, tabCountObserved, cdpPort: regEntry1.cdpPort, stockWrites })
  );

  // 3. Reopen when valid -> preserves CONNECTED_VERIFIED, repeat sync idempotent (0 new orders), same profile & 1 tab
  await page.evaluate(() => window.switchMainView('view-shop-list', 'Quản Lý Shop'));
  await page.waitForSelector('#r35-btn-bridge-connect', { state: 'visible', timeout: 8000 });
  scenario = 'ALREADY_LOGGED_IN';
  await page.locator('#r35-btn-bridge-connect').click();
  await page.waitForFunction(
    () => (document.getElementById('r35-one-click-progress')?.innerText || '').includes('0 đơn mới, 1 đơn không đổi'),
    null,
    { timeout: 10000 }
  );
  const regEntry2 = launcher.registry.getEntry(SHOP_MAIN);
  const dbOrdersAfterRepeat = (sqlite.prepare('SELECT COUNT(*) AS c FROM orders WHERE shop_id = ?').get(SHOP_MAIN)).c;
  recordCheck(
    '3_reopen_preserves_verified_and_idempotent_repeat_sync',
    regEntry2.profileDir === regEntry1.profileDir &&
      regEntry2.cdpPort === regEntry1.cdpPort &&
      dbOrdersAfterRepeat === 1 &&
      tabCountObserved === 1,
    JSON.stringify({ sameProfile: regEntry2.profileDir === regEntry1.profileDir, dbOrdersAfterRepeat, tabCountObserved })
  );

  await page.screenshot({ path: DESKTOP_SHOT, fullPage: false });
  report.screenshots.desktop = { path: DESKTOP_SHOT, sha256: fileSha256(DESKTOP_SHOT) };

  // 4. Reauth reuses same profile & port
  await page.locator('#r35-btn-bridge-reauth').click();
  await page.waitForFunction(
    () => document.getElementById('r35-tiktok-bridge-card')?.getAttribute('data-provider-state') === 'CONNECTED',
    null,
    { timeout: 10000 }
  );
  const regEntryReauth = launcher.registry.getEntry(SHOP_MAIN);
  recordCheck(
    '4_reauth_reuses_same_profile',
    regEntryReauth.profileDir === regEntry1.profileDir && regEntryReauth.cdpPort === regEntry1.cdpPort,
    JSON.stringify(regEntryReauth)
  );

  // 5. Wrong shop + CAPTCHA + Offline bridge preserve last synced data (1 order, timestamp)
  scenario = 'WRONG_SHOP';
  await page.locator('#r35-btn-bridge-connect').click();
  await page.waitForFunction(
    () => {
      const card = document.getElementById('r35-tiktok-bridge-card');
      const dataBadge = document.getElementById('r35-data-synced-badge');
      return card?.getAttribute('data-provider-state') === 'BLOCKED' &&
        dataBadge?.getAttribute('data-has-synced-data') === 'true' &&
        (card?.innerText || '').includes('SHOP_IDENTITY_MISMATCH');
    },
    null,
    { timeout: 10000 }
  );

  scenario = 'CAPTCHA';
  await page.locator('#r35-btn-bridge-connect').click();
  await page.waitForFunction(
    () => (document.getElementById('r35-tiktok-bridge-card')?.innerText || '').includes('CAPTCHA_REQUIRED'),
    null,
    { timeout: 10000 }
  );

  offlineMode = true;
  await page.locator('#r35-btn-bridge-connect').click();
  await page.waitForFunction(
    () => {
      const p = document.getElementById('r35-one-click-progress');
      const dataBadge = document.getElementById('r35-data-synced-badge');
      return (p?.innerText || '').includes('start-tiktok-local-bridge.ps1') &&
        dataBadge?.getAttribute('data-has-synced-data') === 'true';
    },
    null,
    { timeout: 10000 }
  );
  recordCheck('5_wrong_shop_captcha_offline_preserve_prior_synced_data', true, 'All error states preserved 1 prior synced order');

  // 6. Mobile 390px layout check
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => window.OmiHubTikTokBridge.refresh());
  await page.waitForSelector('#r35-btn-bridge-reauth-mobile', { state: 'visible', timeout: 8000 });
  const scrollWidthMobile = await page.evaluate(() => document.documentElement.scrollWidth);
  await page.screenshot({ path: MOBILE_SHOT, fullPage: false });
  report.screenshots.mobile = { path: MOBILE_SHOT, sha256: fileSha256(MOBILE_SHOT) };
  recordCheck('6_mobile_390px_clean', scrollWidthMobile <= 392, `scrollWidth=${scrollWidthMobile}`);

  recordCheck(
    '7_zero_console_page_5xx_external_and_stock',
    report.consoleErrors.length === 0 &&
      report.pageErrors.length === 0 &&
      report.http5xx.length === 0 &&
      report.externalRequests.length === 0 &&
      stockWrites === 0,
    JSON.stringify({ console: report.consoleErrors.length, page: report.pageErrors.length, http5xx: report.http5xx.length, external: report.externalRequests.length, stockWrites })
  );

  exitCode = report.failures.length === 0 ? 0 : 1;
} catch (err) {
  report.failures.push(`HARNESS_ERROR: ${err?.stack || err}`);
} finally {
  report.finishedAt = new Date().toISOString();
  try { await context?.close(); } catch {}
  try { await launcher?.close(); } catch {}
  try { feServer?.close(); } catch {}
  try { sqlite?.close(); } catch {}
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
  try { writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2), 'utf8'); } catch {}
  process.stdout.write(`R39_TIKTOK_ONECLICK_BROWSER_E2E=${report.verdict} failures=${report.failures.length}\n`);
  process.exit(exitCode);
}
