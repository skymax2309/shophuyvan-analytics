/**
 * R39 Slice B Visible Chromium E2E Verification (`WorkId: SHV-OMIHUB-FULL-SOURCE-REPLACEMENT-20261119`)
 *
 * Pure DOM/Playwright automation (Rule 23, headless: false) verifying:
 * 1. Unauthenticated /, /dashboard, /dashboard#orders, /dashboard#shops, /pages/login.html redirect to /login with 0 leaked business DOM or business API calls.
 * 2. Open-redirect protection (?next=//evil.example & https://evil.example sanitized away).
 * 3. Invalid login feedback + password visibility toggle on /login.
 * 4. Valid Owner ADMIN login -> returns to /dashboard#orders with live orders/shops intact + reload persistence.
 * 5. Logout + Browser Back (bfcache) protection -> DOM wiped and redirected to /login.
 * 6. Server-side session revocation (status=DISABLED / logout) forces /login on next navigation.
 * 7. Non-ADMIN (PACKER) physically lacks #view-organization-members in DOM and gets 403 on /api/v1/staff.
 * 8. Responsive 1366x768 & 390x844 on both /login and /dashboard with 0 console/pageErrors/5xx.
 */
import http from 'node:http';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from 'playwright';
import { app } from '../../services/app/src/index.ts';
import { StaffAuthService } from '../../services/app/src/modules/auth/staff-auth.service.ts';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';

const ANALYTICS = path.resolve(import.meta.dirname, '..', '..');
const FE_ROOT = path.join(ANALYTICS, 'apps', 'fe');
const MIGRATIONS_DIR = path.join(ANALYTICS, 'services', 'app', 'migrations');
const PROJECT_ROOT = 'E:\\ShopHuyVan';
const LIFECYCLE = path.join(PROJECT_ROOT, 'tools', 'SHV_TEST_ARTIFACT_LIFECYCLE.ps1');
const EVIDENCE_DIR = path.join(PROJECT_ROOT, 'output', 'evidence', 'r39-admin-login-gate-browser');
const RUN_ID = `r39-slice-b-e2e-${Date.now()}`;

const JWT_SECRET = 'r39-slice-b-e2e-jwt-secret-min-32-chars!';
const MASTER_KEY = 'r39-slice-b-e2e-master-key-min-32-chars!';
const OWNER_EMAIL = 'owner-e2e@shophuyvan-test.invalid';
const OWNER_PWD = 'OwnerGate#2026Strong!';
const PACKER_EMAIL = 'packer-e2e@shophuyvan-test.invalid';
const PACKER_PWD = 'PackerGate#2026Strong!';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
};

function lifecycle(action) {
  const res = spawnSync(
    'powershell',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', LIFECYCLE, '-Action', action, '-RunId', RUN_ID],
    { encoding: 'utf8', windowsHide: true }
  );
  return `${res.stdout || ''}${res.stderr || ''}`.trim();
}

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex').toUpperCase();
}

async function seedDatabase() {
  const sqlite = new DatabaseSync(':memory:');
  const migrationFiles = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  for (const mf of migrationFiles) {
    sqlite.exec(readFileSync(path.join(MIGRATIONS_DIR, mf), 'utf8'));
  }

  const db = createD1(sqlite);
  const { bucket } = createR2();
  const nowMs = Date.now();
  const auth = new StaffAuthService(JWT_SECRET);

  const owner = await auth.createStaffUser(db, {
    email: OWNER_EMAIL,
    password: OWNER_PWD,
    fullName: 'Owner Slice B E2E',
    role: 'ADMIN',
    allowedShopIds: ['*'],
    operatorId: 'e2e_seed',
  });

  const packer = await auth.createStaffUser(db, {
    email: PACKER_EMAIL,
    password: PACKER_PWD,
    fullName: 'Packer Slice B E2E',
    role: 'PACKER',
    allowedShopIds: ['shop_e2e_1'],
    operatorId: 'e2e_seed',
  });

  sqlite
    .prepare(
      `INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, app_category, environment, created_at, updated_at)
       VALUES (?, 'tiktok', ?, 'Shop Huy Van E2E TikTok', 'AUTHORIZED', 'inhouse', 'live', ?, ?)`
    )
    .run('shop_row_1', 'shop_e2e_1', nowMs, nowMs);

  sqlite
    .prepare(
      `INSERT INTO orders (
        id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency,
        tracking_number, shipping_carrier, payment_method, payment_status, created_at, updated_at
      ) VALUES (?, ?, 'ORD-SLICE-B-01', 'tiktok', 'READY_TO_SHIP', 'CHO_IN_DON', 245000, 'VND', 'TTVN88990011', 'J&T Express', 'COD', 'UNPAID', ?, ?)`
    )
    .run('ord_row_1', 'shop_e2e_1', nowMs - 3600_000, nowMs);

  sqlite
    .prepare(
      `INSERT INTO order_items (id, order_id, order_sn, sku, item_name, quantity, price, created_at)
       VALUES (?, ?, ?, ?, ?, 1, 245000, ?)`
    )
    .run('item_ord_1', 'ord_row_1', 'ORD-SLICE-B-01', 'SKU-E2E-1', 'San pham test gate', nowMs);

  return { sqlite, db, bucket, ownerId: owner.user.id, packerId: packer.user.id };
}

async function startServer(env, apiCallsLog) {
  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = reqUrl.pathname;

      if (pathname === '/health' || pathname.startsWith('/api/') || pathname.startsWith('/channels/')) {
        apiCallsLog.push(`${req.method} ${pathname}${reqUrl.search}`);
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = chunks.length ? Buffer.concat(chunks) : undefined;
        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers)) {
          if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(',') : v);
        }
        const webReq = new Request(`https://omihub.local${pathname}${reqUrl.search}`, {
          method: req.method,
          headers,
          body: req.method === 'GET' || req.method === 'HEAD' ? undefined : body,
        });
        const webRes = await app.fetch(webReq, env);
        res.statusCode = webRes.status;
        webRes.headers.forEach((v, k) => res.setHeader(k, v));
        res.end(Buffer.from(await webRes.arrayBuffer()));
        return;
      }

      const relPath =
        pathname === '/'
          ? '/index.html'
          : pathname === '/dashboard'
            ? '/dashboard.html'
            : pathname === '/login'
              ? '/login.html'
              : pathname === '/pages/login'
                ? '/pages/login.html'
                : pathname;
      const safePath = path.resolve(FE_ROOT, '.' + decodeURIComponent(relPath));
      if (!safePath.startsWith(FE_ROOT) || !existsSync(safePath) || statSync(safePath).isDirectory()) {
        res.statusCode = 404;
        res.end('Not Found');
        return;
      }
      const ext = path.extname(safePath).toLowerCase();
      res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
      res.end(readFileSync(safePath));
    } catch (err) {
      res.statusCode = 500;
      res.end(String(err?.message || 'Error'));
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  return { server, origin: `http://127.0.0.1:${addr.port}` };
}

async function run() {
  mkdirSync(EVIDENCE_DIR, { recursive: true });
  const initTmp = lifecycle('Create');
  if (!initTmp.includes('PASS') && !existsSync(path.join(PROJECT_ROOT, 'output', 'test-tmp', RUN_ID))) {
    throw new Error(`Failed to initialize temp dir: ${initTmp}`);
  }
  const tmpDir = path.join(PROJECT_ROOT, 'output', 'test-tmp', RUN_ID);
  let seeded;
  let server;
  let context;
  const consoleErrors = [];
  const pageErrors = [];
  const server5xx = [];
  const screenshots = {};

  try {
    seeded = await seedDatabase();
    const apiCallsLog = [];
    const env = {
      DB: seeded.db,
      BUCKET: seeded.bucket,
      REPORTS_BUCKET: seeded.bucket,
      OMIHUB_JWT_SECRET: JWT_SECRET,
      OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
      OMIHUB_ENFORCE_AUTH: 'true',
      ENVIRONMENT: 'production',
    };

    const started = await startServer(env, apiCallsLog);
    server = started.server;
    const origin = started.origin;
    context = await chromium.launchPersistentContext(path.join(tmpDir, 'chrome-profile'), {
      channel: 'chrome',
      headless: false,
      viewport: { width: 1366, height: 768 },
    });
    await context.route('**/*', async (route) => {
      const req = route.request();
      const u = new URL(req.url());
      if (u.origin === origin) return route.continue();
      if (u.origin === 'https://huyvan-worker-api.nghiemchihuy.workers.dev') {
        apiCallsLog.push(`${req.method()} ${u.pathname}${u.search}`);
        const method = req.method();
        const bodyBuf = method === 'GET' || method === 'HEAD' ? undefined : req.postDataBuffer();
        const webRes = await app.fetch(
          new Request(req.url(), { method, headers: req.headers(), body: bodyBuf }),
          env
        );
        const headers = {};
        webRes.headers.forEach((v, k) => {
          headers[k] = v;
        });
        if (webRes.status >= 500) {
          server5xx.push(`${webRes.status()} ${req.url()}`);
        }
        return route.fulfill({
          status: webRes.status,
          headers,
          body: Buffer.from(await webRes.arrayBuffer()),
        });
      }
      if (/(fonts\.(googleapis|gstatic)\.com|cdn\.jsdelivr\.net)$/.test(u.hostname) || u.protocol === 'data:' || u.protocol === 'blob:') {
        return route.continue();
      }
      return route.abort();
    });
    const page = context.pages()[0] || (await context.newPage());
    let allow403Notice = false;
    page.on('console', (msg) => {
      if (msg.type() !== 'error') return;
      const text = msg.text();
      if (/status of 401/.test(text)) return;
      if (allow403Notice && /status of 403/.test(text)) return;
      consoleErrors.push(text);
    });
    page.on('pageerror', (err) => pageErrors.push(String(err)));
    page.on('response', (res) => {
      if (res.url().startsWith(origin) && res.status() >= 500) {
        server5xx.push(`${res.status()} ${res.url()}`);
      }
    });

    // 1. Unauthenticated routes (including legacy sub-pages) must ALL redirect to /login with 0 protected DOM & 0 business API calls
    const unauthRoutes = [
      '/',
      '/dashboard',
      '/dashboard#orders',
      '/dashboard#shops',
      '/pages/login.html',
      '/pages/chat-cskh.html',
      '/pages/finance-legacy-backfill.html',
      '/pages/inventory-control.html',
      '/pages/video_dong_goi.html',
      '/pages/oms-dashboard.html',
      '/pages/profit-dashboard.html',
      '/settings.html',
    ];
    for (const route of unauthRoutes) {
      apiCallsLog.length = 0;
      await page.goto(`${origin}${route}`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(
        () => window.location.pathname.endsWith('/login') && document.getElementById('omi-login-form') !== null,
        null,
        { timeout: 10000 }
      );
      const domLeak = await page.evaluate(() => ({
        ordersView: Boolean(document.getElementById('view-order-list')),
        membersView: Boolean(document.getElementById('view-organization-members')),
        shopsView: Boolean(document.getElementById('view-shop-list')),
        chatApp: Boolean(document.getElementById('chatApp')),
        inventoryApp: Boolean(document.getElementById('inventoryApp')),
        financeMain: Boolean(document.querySelector('.finance-legacy-main')),
        videoMain: Boolean(document.querySelector('.video-main')),
        systemMain: Boolean(document.querySelector('.shv-system-main')),
      }));
      assert.deepEqual(domLeak, {
        ordersView: false,
        membersView: false,
        shopsView: false,
        chatApp: false,
        inventoryApp: false,
        financeMain: false,
        videoMain: false,
        systemMain: false,
      });
      const bizCalls = apiCallsLog.filter((c) => /\/api\/v1\/(shops|orders|dashboard|staff|public\/shop-preview|chat|finance|inventory)/.test(c));
      assert.equal(bizCalls.length, 0, `Unauth ${route} triggered business API calls: ${JSON.stringify(bizCalls)}`);
    }

    // Desktop login screenshot
    const loginDesktopPath = path.join(EVIDENCE_DIR, 'login-desktop-1366.png');
    await page.screenshot({ path: loginDesktopPath, fullPage: false });
    screenshots['login-desktop-1366.png'] = sha256File(loginDesktopPath);

    // 2. Password visibility toggle & invalid credentials feedback + dot-segment open-redirect target
    await page.goto(`${origin}/login?next=${encodeURIComponent('/a/..//evil.example/steal')}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#omi-login-form', { state: 'visible', timeout: 10000 });
    assert.equal(await page.getAttribute('#omi-login-password', 'type'), 'password');
    await page.click('#omi-btn-toggle-password');
    assert.equal(await page.getAttribute('#omi-login-password', 'type'), 'text');
    await page.click('#omi-btn-toggle-password');
    assert.equal(await page.getAttribute('#omi-login-password', 'type'), 'password');

    await page.fill('#omi-login-email', OWNER_EMAIL);
    await page.fill('#omi-login-password', 'WrongPassword#123');
    await page.click('#omi-btn-login-submit');
    await page.waitForSelector('#omi-login-alert.error.show', { state: 'visible', timeout: 10000 });
    assert.equal(await page.evaluate(() => window.localStorage.getItem('omihub_staff_token')), null);

    // 3. Valid login with malicious open-redirect ?next=//evil.example must stay on origin /dashboard
    await page.fill('#omi-login-password', OWNER_PWD);
    await page.click('#omi-btn-login-submit');
    await page.waitForFunction(
      (expectedOrigin) =>
        window.location.origin === expectedOrigin &&
        window.location.pathname.endsWith('/dashboard') &&
        document.getElementById('view-order-list') !== null &&
        document.getElementById('view-organization-members') !== null,
      origin,
      { timeout: 15000 }
    );
    assert.ok(page.url().startsWith(origin), `Open redirect escaped origin: ${page.url()}`);

    // Navigate to #orders, verify deep-link via reload + order metadata intact
    await page.goto(`${origin}/dashboard#orders`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
      () =>
        (window.__OMIHUB_LIVE_STATE__?.shops || []).length === 1 &&
        window.state?.activeView === 'view-order-list' &&
        document.getElementById('view-order-list')?.style.display === 'block',
      null,
      { timeout: 15000 }
    );

    // Reload persistence & wait for OwnerAccess profile + logout buttons to render
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
      (expectedEmail) =>
        window.location.pathname.endsWith('/dashboard') &&
        window.state?.activeView === 'view-order-list' &&
        document.getElementById('view-order-list')?.style.display === 'block' &&
        document.getElementById('sidebar-staff-email')?.textContent === expectedEmail &&
        getComputedStyle(document.getElementById('btn-staff-logout') || document.body).display !== 'none',
      OWNER_EMAIL,
      { timeout: 15000 }
    );

    const dashDesktopPath = path.join(EVIDENCE_DIR, 'dashboard-admin-1366.png');
    await page.screenshot({ path: dashDesktopPath, fullPage: false });
    screenshots['dashboard-admin-1366.png'] = sha256File(dashDesktopPath);

    // 3b. Verify Packing Recorder (#view-recorder) initialized with non-empty API base (no NO_API_BASE)
    await page.evaluate(() => window.switchMainView('view-recorder', 'Quay Video Đóng Hàng'));
    await page.waitForFunction(
      () =>
        document.getElementById('view-recorder')?.style.display === 'block' &&
        document.getElementById('shv-packing-recorder-root')?.children.length > 0 &&
        !(document.getElementById('shv-packing-recorder-root')?.innerText || '').includes('Thiếu cấu hình địa chỉ API'),
      null,
      { timeout: 10000 }
    );

    // 3c. Verify Sales Report delegates topbar filter & custom date to OmiHubSalesReport
    await page.evaluate(() => window.switchMainView('view-sales-statistics', 'Báo Cáo'));
    apiCallsLog.length = 0;
    await page.evaluate(() => {
      window.switchShopFilter('shop_e2e_1');
      const f = document.getElementById('input-date-from');
      const t = document.getElementById('input-date-to');
      if (f) f.value = '2026-11-01';
      if (t) t.value = '2026-11-25';
      window.applyCustomDate();
    });
    await page.waitForFunction(
      () => window.OmiHubSalesReport?.getState?.().shopId === 'shop_e2e_1' &&
        window.OmiHubSalesReport?.getState?.().preset === 'custom',
      null,
      { timeout: 10000 }
    );

    // Mobile 390x844 on dashboard: header & drawer logout controls available and 0 overflow
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForFunction(
      () =>
        document.documentElement.scrollWidth <= 394 &&
        getComputedStyle(document.getElementById('btn-mobile-header-logout') || document.body).display !== 'none',
      null,
      { timeout: 10000 }
    );
    const mobileLogoutState = await page.evaluate(() => ({
      headerLogoutVisible: getComputedStyle(document.getElementById('btn-mobile-header-logout')).display !== 'none',
      drawerLogoutVisible: getComputedStyle(document.getElementById('btn-mobile-drawer-logout')).display !== 'none',
    }));
    assert.deepEqual(mobileLogoutState, { headerLogoutVisible: true, drawerLogoutVisible: true });
    const dashMobilePath = path.join(EVIDENCE_DIR, 'dashboard-mobile-390.png');
    await page.screenshot({ path: dashMobilePath, fullPage: false });
    screenshots['dashboard-mobile-390.png'] = sha256File(dashMobilePath);

    // 4. Logout + Browser Back button (bfcache protection)
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.click('#btn-staff-logout');
    await page.waitForFunction(
      () =>
        window.location.pathname.endsWith('/login') &&
        window.localStorage.getItem('omihub_staff_token') === null,
      null,
      { timeout: 10000 }
    );

    await page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {});
    await page.waitForFunction(
      () => window.location.pathname.endsWith('/login') && document.getElementById('view-order-list') === null,
      null,
      { timeout: 10000 }
    );

    // Mobile 390x844 on /login
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForFunction(() => document.documentElement.scrollWidth <= 394, null, { timeout: 10000 });
    const loginMobilePath = path.join(EVIDENCE_DIR, 'login-mobile-390.png');
    await page.screenshot({ path: loginMobilePath, fullPage: false });
    screenshots['login-mobile-390.png'] = sha256File(loginMobilePath);

    // 5. Non-ADMIN (PACKER) role stripping + 403 on /api/v1/staff + server-side deactivation -> /login
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.fill('#omi-login-email', PACKER_EMAIL);
    await page.fill('#omi-login-password', PACKER_PWD);
    await page.click('#omi-btn-login-submit');
    await page.waitForFunction(
      () => window.location.pathname.endsWith('/dashboard') && document.getElementById('view-order-list') !== null,
      null,
      { timeout: 15000 }
    );
    allow403Notice = true;
    const packerUi = await page.evaluate(async () => {
      const tok = window.localStorage.getItem('omihub_staff_token');
      const staffRes = await fetch('/api/v1/staff', { headers: { Authorization: `Bearer ${tok}` } });
      return {
        hasMembersPanel: Boolean(document.getElementById('view-organization-members')),
        hasShopListPanel: Boolean(document.getElementById('view-shop-list')),
        staffStatus: staffRes.status,
      };
    });
    allow403Notice = false;
    assert.deepEqual(packerUi, { hasMembersPanel: false, hasShopListPanel: false, staffStatus: 403 });

    // Server-side account deactivation forces /login immediately on next load
    seeded.sqlite.prepare("UPDATE users SET status = 'DISABLED' WHERE id = ?").run(seeded.packerId);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
      () => window.location.pathname.endsWith('/login') && window.localStorage.getItem('omihub_staff_token') === null,
      null,
      { timeout: 10000 }
    );

    assert.equal(consoleErrors.length, 0, `Console errors: ${consoleErrors.join('; ')}`);
    assert.equal(pageErrors.length, 0, `Page errors: ${pageErrors.join('; ')}`);
    assert.equal(server5xx.length, 0, `HTTP 5xx: ${server5xx.join('; ')}`);

    const receipt = {
      status: 'PASS',
      workId: 'SHV-OMIHUB-FULL-SOURCE-REPLACEMENT-20261119',
      slice: 'SLICE_B_ADMIN_LOGIN_GATE',
      round: 'R39',
      executedAtIso: new Date().toISOString(),
      unauthRoutesVerified: unauthRoutes,
      packerUi,
      consoleErrorsCount: consoleErrors.length,
      pageErrorsCount: pageErrors.length,
      server5xxCount: server5xx.length,
      screenshots,
    };
    const receiptPath = path.join(EVIDENCE_DIR, 'r39-admin-login-gate-browser-receipt.json');
    writeFileSync(receiptPath, JSON.stringify(receipt, null, 2), 'utf8');
    console.log(JSON.stringify({ status: 'PASS', receiptPath, receiptSha256: sha256File(receiptPath), screenshots }));
  } finally {
    if (context) await context.close().catch(() => {});
    if (server) await new Promise((resolve) => server.close(resolve));
    if (seeded?.sqlite) seeded.sqlite.close();
    lifecycle('Cleanup');
    if (!process.env.OUTER_SANDBOX_ACTIVE) {
      const verifyOut = lifecycle('VerifyAll');
      if (!verifyOut.includes('RESIDUE_COUNT=0')) {
        console.error('Temp verify output:', verifyOut);
      }
    }
  }
}

run().catch((err) => {
  console.error('R39_ADMIN_LOGIN_GATE_E2E_FAILED:', err);
  process.exit(1);
});
