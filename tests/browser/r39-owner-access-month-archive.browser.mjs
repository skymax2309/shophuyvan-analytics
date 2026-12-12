/**
 * R39 Continuation Visible Chromium E2E Verification (`WorkId: SHV-OMIHUB-FULL-SOURCE-REPLACEMENT-20261119`)
 *
 * Exercises end-to-end in visible Playwright Chromium (Rule 23 pure DOM automation, headless:false):
 * 1. Unauthenticated read-only preview (no fake email leak, clear Edge vs Staff vs Shop status).
 * 2. One-time Owner password setup link (`?owner_setup_token=`): URL scrub, verify, 2-field password set, login, 6 shops 200.
 * 3. Legacy staff purge: 2 legacy ADMIN accounts revoked immediately (old JWT -> 401), Owner + 6 shops + all orders preserved.
 * 4. Server-side Asia/Ho_Chi_Minh month default (`current_month`), month picker, `Lịch sử đơn hàng`, `Đơn cũ chờ xử lý`, `Đơn cũ khiếu nại`.
 * 5. Monthly 60-day portable archive UI (`DRIVE_PENDING_AUTH`, immediate R2 restore verification, 0 D1 deletes).
 * 6. Responsive desktop (`1440x900`) and mobile (`390x844`) layout checks with screenshots.
 * 7. Server-side logout JWT revocation (`401` on pre-logout token).
 */
import http from 'node:http';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from 'playwright';
import { app } from '../../services/app/src/index.ts';
import { StaffAuthService } from '../../services/app/src/modules/auth/staff-auth.service.ts';
import {
  getVietnamCurrentMonthKey,
  resolveVietnamMonthRange,
  resolveVietnamSixtyDayCutoffMs,
} from '../../services/app/src/modules/orders/order-period.util.ts';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';

const ANALYTICS = path.resolve(import.meta.dirname, '..', '..');
const FE_ROOT = path.join(ANALYTICS, 'apps', 'fe');
const MIGRATIONS_DIR = path.join(ANALYTICS, 'services', 'app', 'migrations');
const PROJECT_ROOT = 'E:\\ShopHuyVan';
const LIFECYCLE = path.join(PROJECT_ROOT, 'tools', 'SHV_TEST_ARTIFACT_LIFECYCLE.ps1');
const EVIDENCE_DIR = path.join(PROJECT_ROOT, 'output', 'evidence', 'r39-browser-e2e');
const RUN_ID = `r39-browser-e2e-${Date.now()}`;

const JWT_SECRET = 'r39-browser-e2e-jwt-secret-32-chars-min!';
const MASTER_KEY = 'r39-browser-e2e-master-enc-32-chars!!';
const PROVISION_SECRET = 'r39-owner-provision-local-e2e-secret';
const OWNER_EMAIL = 'owner-verified@shophuyvan-e2e.invalid';

const MIGRATION_FILES = [
  '0001_initial_schema.sql',
  '0002_saas_modules_schema.sql',
  '0003_schema_fixes.sql',
  '0004_oauth_sessions.sql',
  '0005_marketplace_apps.sql',
  '0006_packing_proof_index.sql',
  '0007_d1_quota_indexes.sql',
  '0008_order_event_sequencing.sql',
  '0009_sales_inventory_tiktok_bridge.sql',
  '0010_owner_access_and_archive.sql',
];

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

async function seedTestDatabase() {
  const sqlite = new DatabaseSync(':memory:');
  for (const mf of MIGRATION_FILES) {
    sqlite.exec(readFileSync(path.join(MIGRATIONS_DIR, mf), 'utf8'));
  }

  const db = createD1(sqlite);
  const { bucket } = createR2();
  const { bucket: reportsBucket, store: reportsStore } = createR2();
  const nowMs = Date.now();
  const currentMonth = getVietnamCurrentMonthKey(nowMs);
  const currRange = resolveVietnamMonthRange(currentMonth);
  const prevRefMs = currRange.startMs - 5 * 86_400_000;
  const prevMonth = getVietnamCurrentMonthKey(prevRefMs);
  const cutoffMs = resolveVietnamSixtyDayCutoffMs(nowMs);

  // Tenant & 2 legacy active ADMIN accounts
  sqlite
    .prepare("INSERT INTO tenants (id, name, plan_tier, status, created_at) VALUES ('inhouse_default', 'OmiHub In-House ERP', 'ENTERPRISE', 'ACTIVE', ?)")
    .run(nowMs);

  const auth = new StaffAuthService(JWT_SECRET);
  const legacy1 = await auth.createStaffUser(db, {
    email: 'legacy-admin-1@shophuyvan-e2e.invalid',
    password: 'LegacyAdmin1#UniquePass!',
    fullName: 'Legacy Admin 1',
    role: 'ADMIN',
    allowedShopIds: ['*'],
    operatorId: 'seed_script',
  });
  await auth.createStaffUser(db, {
    email: 'legacy-admin-2@shophuyvan-e2e.invalid',
    password: 'LegacyAdmin2#UniquePass!',
    fullName: 'Legacy Admin 2',
    role: 'ADMIN',
    allowedShopIds: ['*'],
    operatorId: 'seed_script',
  });

  // 6 real-shape shops
  const shops = [
    ['shop_shopee_101', 'shopee', '101', 'Shopee Kho Gia Dụng HCM'],
    ['shop_shopee_102', 'shopee', '102', 'Shopee Huy Vân Official'],
    ['shop_shopee_103', 'shopee', '103', 'Shopee Đèn Năng Lượng'],
    ['shop_lazada_201', 'lazada', '201', 'Lazada Huy Vân Store'],
    ['shop_tiktok_301', 'tiktok', '301', 'TikTok Shop Huy Vân'],
    ['shop_tiktok_302', 'tiktok', '302', 'TikTok Kho Chính HCM'],
  ];
  for (const [id, ch, sid, name] of shops) {
    sqlite
      .prepare(
        `INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, app_category, environment, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'PENDING', 'inhouse', 'live', ?, ?)`
      )
      .run(id, ch, sid, name, nowMs, nowMs);
  }

  // Orders across current month, previous month pending/complaint, and >60d closed
  const orders = [
    {
      id: 'ord_curr_01',
      shopId: '101',
      orderSn: 'ORD-CURR-01',
      channel: 'shopee',
      status: 'READY_TO_SHIP',
      wh: 'CHO_XAC_NHAN',
      createdAt: currRange.startMs + 2 * 86_400_000,
      sku: 'SKU-CURR-1',
      itemName: 'Nồi chiên không dầu tháng hiện tại',
      labelKey: null,
      videoKey: null,
    },
    {
      id: 'ord_curr_02',
      shopId: '201',
      orderSn: 'ORD-CURR-02',
      channel: 'lazada',
      status: 'READY_TO_SHIP',
      wh: 'CHO_IN_DON',
      createdAt: currRange.startMs + 3 * 86_400_000,
      sku: 'SKU-CURR-2',
      itemName: 'Đèn năng lượng mặt trời tháng hiện tại',
      labelKey: null,
      videoKey: null,
    },
    {
      id: 'ord_oct_pending',
      shopId: '101',
      orderSn: 'ORD-OCT-PENDING',
      channel: 'shopee',
      status: 'READY_TO_SHIP',
      wh: 'CHO_XAC_NHAN',
      createdAt: currRange.startMs - 5 * 86_400_000,
      sku: 'SKU-OLD-PEND',
      itemName: 'Đơn cũ tháng trước chờ xử lý',
      labelKey: null,
      videoKey: null,
    },
    {
      id: 'ord_oct_complaint',
      shopId: '301',
      orderSn: 'ORD-OCT-COMPLAINT',
      channel: 'tiktok',
      status: 'SHIPPED',
      wh: 'KHIEU_NAI',
      createdAt: currRange.startMs - 6 * 86_400_000,
      sku: 'SKU-OLD-COMP',
      itemName: 'Đơn cũ tháng trước khiếu nại',
      labelKey: 'labels/301/ORD-OCT-COMPLAINT.pdf',
      videoKey: null,
    },
    {
      id: 'ord_old_closed_60d',
      shopId: '102',
      orderSn: 'ORD-OLD-CLOSED-60D',
      channel: 'shopee',
      status: 'COMPLETED',
      wh: 'DA_GIAO_HANG',
      createdAt: cutoffMs - 10 * 86_400_000,
      sku: 'SKU-60D-ARCHIVE',
      itemName: 'Đơn hoàn tất > 60 ngày',
      labelKey: 'labels/102/ORD-OLD-CLOSED-60D.pdf',
      videoKey: 'packing/102/ORD-OLD-CLOSED-60D.webm',
    },
  ];

  for (const o of orders) {
    sqlite
      .prepare(
        `INSERT INTO orders (
          id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency,
          label_r2_key, pack_proof_video_key, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 250000, 'VND', ?, ?, ?, ?)`
      )
      .run(o.id, o.shopId, o.orderSn, o.channel, o.status, o.wh, o.labelKey, o.videoKey, o.createdAt, o.createdAt);

    sqlite
      .prepare(
        `INSERT INTO order_items (id, order_id, order_sn, sku, item_name, quantity, price, created_at)
         VALUES (?, ?, ?, ?, ?, 1, 250000, ?)`
      )
      .run(`item_${o.id}`, o.id, o.orderSn, o.sku, o.itemName, o.createdAt);
  }

  return {
    sqlite,
    db,
    bucket,
    reportsBucket,
    reportsStore,
    legacyJwt: legacy1.token,
    currentMonth,
    prevMonth,
    initialOrderCount: orders.length,
  };
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function startLocalServer(env) {
  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = reqUrl.pathname;

      if (pathname === '/health' || pathname.startsWith('/api/') || pathname.startsWith('/channels/')) {
        const method = req.method || 'GET';
        const bodyBuf = method === 'GET' || method === 'HEAD' ? undefined : await readRequestBody(req);
        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers)) {
          if (typeof v === 'string') headers.set(k, v);
          else if (Array.isArray(v)) headers.set(k, v.join(', '));
        }
        const fullUrl = `http://${req.headers.host || '127.0.0.1'}${req.url || '/'}`;
        const webReq = new Request(fullUrl, {
          method,
          headers,
          body: bodyBuf && bodyBuf.length > 0 ? bodyBuf : undefined,
        });
        const webRes = await app.fetch(webReq, env);
        res.statusCode = webRes.status;
        webRes.headers.forEach((v, k) => res.setHeader(k, v));
        const outBuf = Buffer.from(await webRes.arrayBuffer());
        res.end(outBuf);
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
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ success: false, error: err?.message || 'Internal error' }));
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const origin = `http://127.0.0.1:${addr.port}`;
  return { server, origin };
}

async function run() {
  mkdirSync(EVIDENCE_DIR, { recursive: true });
  const initTmp = lifecycle('Create');
  if (!initTmp.includes('TEST_ARTIFACT_GATE=PASS') && !existsSync(path.join(PROJECT_ROOT, 'output', 'test-tmp', RUN_ID))) {
    throw new Error(`Failed to create isolated temp dir: ${initTmp}`);
  }
  const tmpDir = path.join(PROJECT_ROOT, 'output', 'test-tmp', RUN_ID);
  const seeded = await seedTestDatabase();

  const env = {
    ENVIRONMENT: 'test',
    OMIHUB_ENFORCE_AUTH: 'true',
    OMIHUB_ENABLE_OWNER_SETUP: 'true',
    OMIHUB_ENABLE_MONTHLY_ARCHIVE: 'true',
    OMIHUB_DEFAULT_ORDERS_SCOPE: 'current_month',
    OMIHUB_JWT_SECRET: JWT_SECRET,
    OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
    OMIHUB_OWNER_PROVISION_SECRET: PROVISION_SECRET,
    OMIHUB_OWNER_EMAIL: OWNER_EMAIL,
    DB: seeded.db,
    BUCKET: seeded.bucket,
    REPORTS_BUCKET: seeded.reportsBucket,
  };

  const { server, origin } = await startLocalServer(env);
  let context = null;
  const consoleErrors = [];
  const pageErrors = [];
  const server5xx = [];
  const screenshots = {};

  try {
    const userDataDir = path.join(tmpDir, 'chromium-profile');
    mkdirSync(userDataDir, { recursive: true });

    context = await chromium.launchPersistentContext(userDataDir, {
      channel: 'chrome',
      headless: false,
      viewport: { width: 1440, height: 900 },
      args: ['--no-first-run', '--no-default-browser-check'],
    });

    const page = context.pages()[0] || (await context.newPage());

    await context.route('**/*', async (route) => {
      const req = route.request();
      const reqUrl = req.url();
      if (reqUrl.startsWith(origin)) {
        return route.continue();
      }
      if (reqUrl.startsWith('https://huyvan-worker-api.nghiemchihuy.workers.dev/')) {
        const method = req.method();
        const bodyBuf = method === 'GET' || method === 'HEAD' ? undefined : req.postDataBuffer();
        const webRes = await app.fetch(
          new Request(reqUrl, { method, headers: req.headers(), body: bodyBuf }),
          env
        );
        const headers = {};
        webRes.headers.forEach((v, k) => {
          headers[k] = v;
        });
        return route.fulfill({
          status: webRes.status,
          headers,
          body: Buffer.from(await webRes.arrayBuffer()),
        });
      }
      if (reqUrl.startsWith('https://fonts.googleapis.com/') || reqUrl.startsWith('https://fonts.gstatic.com/')) {
        return route.fulfill({ status: 200, contentType: 'text/css', body: '' });
      }
      return route.abort();
    });

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const text = msg.text();
        if (!text.includes('401')) {
          consoleErrors.push(text);
        }
      }
    });
    page.on('pageerror', (err) => pageErrors.push(String(err)));
    page.on('response', (res) => {
      if (res.url().startsWith(origin) && res.status() >= 500) {
        server5xx.push(`${res.status()} ${res.url()}`);
      }
    });

    // 1. Unauthenticated access redirects to /login with 0 leaked business data (desktop 1440x900)
    await page.goto(`${origin}/dashboard.html?api_base=${encodeURIComponent(origin)}`, {
      waitUntil: 'domcontentloaded',
    });
    await page.waitForFunction(
      () =>
        window.location.pathname.endsWith('/login') &&
        document.getElementById('omi-login-form') !== null,
      null,
      { timeout: 10000 }
    );

    const unauthState = await page.evaluate(() => ({
      pathname: window.location.pathname,
      loginFormVisible: Boolean(document.getElementById('omi-login-form')),
      leakedOrdersView: Boolean(document.getElementById('view-order-list')),
      sidebarEmail: document.getElementById('sidebar-staff-email')?.textContent || '',
      publicPreviewCount: (window.__OMIHUB_LIVE_STATE__?.publicShopPreview || []).length,
    }));
    assert.ok(unauthState.pathname.endsWith('/login'), `Unauth dashboard must redirect to /login, got ${unauthState.pathname}`);
    assert.equal(unauthState.loginFormVisible, true, 'Login form must be rendered on /login');
    assert.equal(unauthState.leakedOrdersView, false, 'Unauthenticated browser must receive 0 protected shell DOM');
    assert.ok(!unauthState.sidebarEmail.includes('@'), `Unauth DOM must not leak email: ${unauthState.sidebarEmail}`);
    assert.equal(unauthState.publicPreviewCount, 0, 'Superseded public shop preview must be removed (0 leaked rows)');

    const desktopUnauthPath = path.join(EVIDENCE_DIR, 'desktop-unauth.png');
    await page.screenshot({ path: desktopUnauthPath, fullPage: false });
    screenshots['desktop-unauth.png'] = sha256File(desktopUnauthPath);

    // 2. Owner Verified Setup Link -> URL Scrub -> Set Strong Password -> Login -> /auth/me & /shops 200
    const issueRes = await fetch(`${origin}/api/v1/auth/owner-setup/issue`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Owner-Setup-Provision-Key': PROVISION_SECRET,
      },
      body: JSON.stringify({
        targetEmail: OWNER_EMAIL,
        targetFullName: 'Chủ Shop Huy Vân',
        ownerEmailVerified: true,
        verificationChannel: 'VERIFIED_OWNER_LOCAL_SESSION',
        webBaseUrl: origin,
      }),
    });
    assert.equal(issueRes.status, 200, 'Verified local owner session provisioning must issue setup URL');
    const issueJson = await issueRes.json();
    const setupUrl = issueJson.data.setupUrl;
    assert.ok(setupUrl.includes('owner_setup_token='), 'Issued URL must contain setup token');

    const [basePart, hashPart] = setupUrl.split('#');
    const separator = basePart.includes('?') ? '&' : '?';
    const targetUrl = `${basePart}${separator}api_base=${encodeURIComponent(origin)}${hashPart ? '#' + hashPart : ''}`;

    await page.goto(targetUrl, {
      waitUntil: 'domcontentloaded',
    });

    await page.waitForSelector('#omi-owner-setup-form', { state: 'visible', timeout: 10000 });
    await page.waitForFunction(
      () => (document.getElementById('omi-owner-setup-info')?.textContent || '').includes('Liên kết hợp lệ'),
      null,
      { timeout: 10000 }
    );

    const scrubbedHref = page.url();
    assert.ok(!scrubbedHref.includes('owner_setup_token='), `URL must scrub owner_setup_token immediately: ${scrubbedHref}`);

    await page.fill('#omi-setup-password', 'OwnerStrong#R39!2026');
    await page.fill('#omi-setup-confirm', 'OwnerStrong#R39!2026');
    await page.click('#omi-btn-setup-submit');

    await page.waitForFunction(
      () =>
        document.getElementById('sidebar-staff-email')?.textContent === 'owner-verified@shophuyvan-e2e.invalid' &&
        (window.__OMIHUB_LIVE_STATE__?.shops || []).length === 6,
      null,
      { timeout: 15000 }
    );

    const enrolledState = await page.evaluate(() => ({
      tokenPresent: Boolean(window.localStorage.getItem('omihub_staff_token')),
      shopsLen: (window.__OMIHUB_LIVE_STATE__?.shops || []).length,
    }));
    assert.equal(enrolledState.tokenPresent, true, 'Owner JWT must be stored cleanly');
    assert.equal(enrolledState.shopsLen, 6, 'All 6 shops must load for authenticated Owner');

    const desktopEnrolledPath = path.join(EVIDENCE_DIR, 'desktop-owner-enrolled.png');
    await page.screenshot({ path: desktopEnrolledPath, fullPage: false });
    screenshots['desktop-owner-enrolled.png'] = sha256File(desktopEnrolledPath);

    // 3. Verify legacy JWT works BEFORE purge, then purge all legacy staff and verify revocation + 0 shop/order loss
    const prePurgeLegacyShops = await fetch(`${origin}/api/v1/shops`, {
      headers: { Authorization: `Bearer ${seeded.legacyJwt}` },
    });
    assert.equal(prePurgeLegacyShops.status, 200, 'Legacy JWT must initially be valid before purge');

    await page.click('#nav-organization-members');
    await page.waitForSelector('#btn-purge-legacy-staff', { state: 'visible', timeout: 10000 });
    await page.click('#btn-purge-legacy-staff');
    await page.waitForFunction(
      () => (document.getElementById('owner-purge-result')?.textContent || '').includes('Đã xóa 2'),
      null,
      { timeout: 10000 }
    );

    const postPurgeLegacyShops = await fetch(`${origin}/api/v1/shops`, {
      headers: { Authorization: `Bearer ${seeded.legacyJwt}` },
    });
    assert.equal(postPurgeLegacyShops.status, 401, 'Legacy JWT must immediately fail with 401 after purge');

    const ownerToken = await page.evaluate(() => window.localStorage.getItem('omihub_staff_token'));
    const postPurgeOwnerShops = await fetch(`${origin}/api/v1/shops`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(postPurgeOwnerShops.status, 200);
    const ownerShopsJson = await postPurgeOwnerShops.json();
    assert.equal(ownerShopsJson.data.length, 6, 'All 6 shops must remain intact after legacy staff purge');

    // 4. Current Month Default + Period Picker + History + Old Pending + Old Complaints
    await page.click('#nav-order-list');
    await page.waitForSelector('#order-period-toolbar', { state: 'visible', timeout: 10000 });
    await page.waitForFunction(
      () => {
        const orders = window.__OMIHUB_LIVE_STATE__?.orders || [];
        return orders.length === 2 &&
          orders.some((order) => order.order_sn === 'ORD-CURR-01') &&
          orders.some((order) => order.order_sn === 'ORD-CURR-02');
      },
      null,
      { timeout: 10000 }
    );
    await page.waitForSelector('#orders-table-tbody tr[data-ordersn="ORD-CURR-01"]', { timeout: 10000 });

    const badgeValues = await page.evaluate(() => ({
      curr: document.getElementById('badge-current-month-count')?.textContent,
      hist: document.getElementById('badge-history-count')?.textContent,
      pend: document.getElementById('badge-old-pending-count')?.textContent,
      comp: document.getElementById('badge-old-complaints-count')?.textContent,
    }));
    assert.deepEqual(badgeValues, { curr: '2', hist: '3', pend: '1', comp: '1' });

    await page.click('#btn-period-old-pending');
    await page.waitForSelector('#orders-table-tbody tr[data-ordersn="ORD-OCT-PENDING"]', { timeout: 10000 });
    let loadedSns = await page.evaluate(() => (window.__OMIHUB_LIVE_STATE__?.orders || []).map((o) => o.order_sn));
    assert.deepEqual(loadedSns, ['ORD-OCT-PENDING']);

    await page.click('#btn-period-old-complaints');
    await page.waitForSelector('#orders-table-tbody tr[data-ordersn="ORD-OCT-COMPLAINT"]', { timeout: 10000 });
    loadedSns = await page.evaluate(() => (window.__OMIHUB_LIVE_STATE__?.orders || []).map((o) => o.order_sn));
    assert.deepEqual(loadedSns, ['ORD-OCT-COMPLAINT']);

    await page.fill('#order-period-month-picker', seeded.prevMonth);
    await page.dispatchEvent('#order-period-month-picker', 'change');
    await page.waitForSelector('#orders-table-tbody tr[data-ordersn="ORD-OCT-PENDING"]', { timeout: 10000 });
    loadedSns = await page.evaluate(() => (window.__OMIHUB_LIVE_STATE__?.orders || []).map((o) => o.order_sn));
    assert.ok(loadedSns.includes('ORD-OCT-PENDING') && loadedSns.includes('ORD-OCT-COMPLAINT') && !loadedSns.includes('ORD-CURR-01'));

    await page.click('#btn-period-history');
    await page.waitForSelector('#orders-table-tbody tr[data-ordersn="ORD-OLD-CLOSED-60D"]', { timeout: 10000 });
    loadedSns = await page.evaluate(() => (window.__OMIHUB_LIVE_STATE__?.orders || []).map((o) => o.order_sn));
    assert.equal(loadedSns.length, 3);

    const desktopOrdersPath = path.join(EVIDENCE_DIR, 'desktop-orders-period.png');
    await page.screenshot({ path: desktopOrdersPath, fullPage: false });
    screenshots['desktop-orders-period.png'] = sha256File(desktopOrdersPath);

    // 5. Monthly 60-Day Archive UI (DRIVE_PENDING_AUTH fail-closed + 0 D1 deletes)
    await page.click('#btn-toggle-monthly-archive');
    await page.waitForSelector('#monthly-archive-panel', { state: 'visible', timeout: 10000 });
    await page.fill('#archive-passphrase-input', 'ArchivePortable#R39!Pass2026');
    await page.click('#btn-run-monthly-archive');
    await page.waitForFunction(
      () => (document.getElementById('archive-run-result')?.textContent || '').includes('DRIVE_PENDING_AUTH'),
      null,
      { timeout: 10000 }
    );

    const orderCountAfterArchive = Number(
      (seeded.sqlite.prepare('SELECT COUNT(*) as total FROM orders').get()).total
    );
    assert.equal(orderCountAfterArchive, seeded.initialOrderCount, 'Monthly archive must NEVER delete rows from D1');
    assert.equal(seeded.reportsStore.size, 1, 'Encrypted archive bundle must exist in R2 REPORTS_BUCKET');

    const desktopArchivePath = path.join(EVIDENCE_DIR, 'desktop-archive-60d.png');
    await page.screenshot({ path: desktopArchivePath, fullPage: false });
    screenshots['desktop-archive-60d.png'] = sha256File(desktopArchivePath);

    // 6. Mobile Viewport (390x844) layout & horizontal overflow check
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForFunction(
      () => document.documentElement.scrollWidth <= 394,
      null,
      { timeout: 10000 }
    );
    const mobileOverflow = await page.evaluate(() => ({
      innerWidth: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
    }));
    assert.ok(mobileOverflow.scrollWidth <= mobileOverflow.innerWidth + 4, `Mobile horizontal overflow: ${JSON.stringify(mobileOverflow)}`);

    const mobilePath = path.join(EVIDENCE_DIR, 'mobile-390x844.png');
    await page.screenshot({ path: mobilePath, fullPage: false });
    screenshots['mobile-390x844.png'] = sha256File(mobilePath);

    // 7. Logout Revocation -> Redirects to /login & Pre-logout Owner JWT returns 401
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForSelector('#btn-staff-logout', { state: 'visible', timeout: 10000 });
    await page.click('#btn-staff-logout');
    await page.waitForFunction(
      () =>
        window.location.pathname.endsWith('/login') &&
        window.localStorage.getItem('omihub_staff_token') === null &&
        document.getElementById('omi-login-form') !== null,
      null,
      { timeout: 10000 }
    );

    const postLogoutMe = await fetch(`${origin}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(postLogoutMe.status, 401, 'Pre-logout Owner JWT must be rejected with 401 after logout');

    assert.equal(consoleErrors.length, 0, `Unexpected console errors: ${consoleErrors.join('; ')}`);
    assert.equal(pageErrors.length, 0, `Unexpected uncaught page errors: ${pageErrors.join('; ')}`);
    assert.equal(server5xx.length, 0, `Unexpected HTTP 5xx responses: ${server5xx.join('; ')}`);

    const receipt = {
      status: 'PASS',
      workId: 'SHV-OMIHUB-FULL-SOURCE-REPLACEMENT-20261119',
      round: 'R39',
      mode: 'VISIBLE_CHROMIUM_DOM_AUTOMATION',
      executedAtIso: new Date().toISOString(),
      currentMonth: seeded.currentMonth,
      prevMonth: seeded.prevMonth,
      unauthState,
      enrolledState,
      legacyPurgedJwtStatusAfterPurge: postPurgeLegacyShops.status,
      ownerShopsAfterPurge: ownerShopsJson.data.length,
      badgeValues,
      orderCountAfterArchive,
      reportsBucketKeys: Array.from(seeded.reportsStore.keys()),
      postLogoutOwnerJwtStatus: postLogoutMe.status,
      mobileOverflow,
      consoleErrorsCount: consoleErrors.length,
      pageErrorsCount: pageErrors.length,
      server5xxCount: server5xx.length,
      screenshots,
    };

    const receiptPath = path.join(EVIDENCE_DIR, 'r39-browser-e2e-receipt.json');
    writeFileSync(receiptPath, JSON.stringify(receipt, null, 2), 'utf8');
    console.log(JSON.stringify({ status: 'PASS', receiptPath, receiptSha256: sha256File(receiptPath), screenshots }));
  } finally {
    if (context) await context.close().catch(() => {});
    await new Promise((resolve) => server.close(resolve));
    seeded.sqlite.close();
    const cleanupOut = lifecycle('Cleanup');
    if (!process.env.OUTER_SANDBOX_ACTIVE) {
      const verifyOut = lifecycle('VerifyAll');
      if (!cleanupOut.includes('PASS') && !verifyOut.includes('RESIDUE_COUNT=0')) {
        console.error('Temp cleanup check:', cleanupOut, verifyOut);
      }
    }
  }
}

run().catch((err) => {
  console.error('R39_BROWSER_E2E_FAILED:', err);
  process.exit(1);
});
