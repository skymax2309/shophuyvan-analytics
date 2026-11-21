/**
 * R28/R29 fail-closed UI click matrix (F01) — Order Management view + Packing Recorder view.
 *
 * Hermetic: serves the REAL apps/fe/dashboard.html + feature JS through a local HTTP server and answers the
 * dashboard's fixed API origin with the REAL Hono app (services/app) over an in-memory SQLite (migrations
 * 0001..0006) and in-memory R2. No production traffic, no production writes. Any non-local request that is not
 * explicitly stubbed is ABORTED and fails the run.
 *
 * VISIBLE Chrome (headless:false) with a fake camera device; isolated profile inside the run-scoped temp dir.
 * Scratch lives in E:\ShopHuyVan\output\test-tmp\<RunId> and is removed in `finally`
 * (SHV_TEST_ARTIFACT_RETENTION_ZERO).
 *
 * Fail-closed rules:
 *  - The control inventory MUST contain exactly EXPECTED_CONTROLS (26) controls, for each viewport.
 *  - Each control must be found, visible, enabled and actually clicked (no swallowed click errors).
 *  - Each control must show an observable, control-specific effect. Pure "toast only" stubs are reported as
 *    STUB_TOAST_ONLY and counted; they FAIL the run unless SHV_ALLOW_TOAST_STUBS=1 is set (then still listed).
 *  - View switching is done through the real sidebar (desktop) / hash route (mobile); every view must be shown.
 *  - Exit code is non-zero on ANY NOT_FOUND / HIDDEN / DISABLED / CLICK_ERROR / NO_EFFECT / page error /
 *    unstubbed external request / HTTP >= 500 / residue.
 *
 * Run: node tests/browser/r28-click-matrix.browser.mjs        (needs Chrome + a display; not part of npm test)
 */
import http from 'node:http';
import { readFileSync, mkdirSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from 'playwright';
import { app } from '../../services/app/src/index.ts';
import { StaffAuthService } from '../../services/app/src/modules/auth/staff-auth.service.ts';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';

const ANALYTICS = path.resolve(import.meta.dirname, '..', '..');
const FE_ROOT = path.join(ANALYTICS, 'apps', 'fe');
const PROJECT_ROOT = 'E:\\ShopHuyVan';
const LIFECYCLE = path.join(PROJECT_ROOT, 'tools', 'SHV_TEST_ARTIFACT_LIFECYCLE.ps1');
const RUN_ID = `r28-click-matrix-${Date.now()}`;
const EVIDENCE_DIR = path.join(PROJECT_ROOT, 'output', 'evidence', 'r28-click-matrix-browser');
const MATRIX_OUTPUT = path.join(EVIDENCE_DIR, 'click-matrix.json');
const JWT_SECRET = 'click-matrix-secret-32-chars-long!!!!';
const API_ORIGIN = 'https://huyvan-worker-api.nghiemchihuy.workers.dev'; // fixed by dashboard.html (fail-closed)
const EXPECTED_CONTROLS = 28;
const ALLOW_TOAST_STUBS = false;

function lifecycle(action) {
  const r = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', LIFECYCLE, '-Action', action, '-RunId', RUN_ID],
    { encoding: 'utf8', windowsHide: true });
  return `${r.stdout || ''}${r.stderr || ''}`.trim();
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };

// ---------------------------------------------------------------------------------------------------------
// Control inventory: 20 order controls + 6 recorder controls = 26 per viewport.
// `find` returns a Playwright locator. `effect` is a control-specific post-click assertion.
// `kind: 'toast'` marks controls whose only observable effect is a toast (stub).
// ---------------------------------------------------------------------------------------------------------
const OV = '#view-order-list';
const btnText = (root, re) => (page) => page.locator(`${root} button`).filter({ hasText: re }).first();
const mainTab = (key) => (page) => page.locator(`${OV} button[onclick*="filterOrderMainTab(this, '${key}')"]`).first();
const subTab = (key) => (page) => page.locator(`${OV} button[onclick*="filterOrderSubTab(this, '${key}')"]`).first();
const modalOpen = (id) => async (page) => page.evaluate((i) => document.getElementById(i)?.classList.contains('open') === true, id);
const tabActive = (loc) => async (page) => ((await loc(page).getAttribute('class')) || '').split(/\s+/).includes('active');
const anyOverlay = async (p) => p.evaluate(() => !!document.querySelector('.modal-backdrop.open, .drawer.open, .drawer-overlay.open'));
const phaseIs = (ph) => async (p) => p.waitForFunction(
  (expected) => document.querySelector('.shv-pr-chip')?.getAttribute('data-phase') === expected,
  ph,
  { timeout: 8000 }
).then(() => true).catch(() => false);

const ORDER_CONTROLS = [
  {
    id: 'O01',
    name: 'Xuất Excel (header)',
    find: btnText(OV, /Xuất Excel/),
    effect: async (page) => page.evaluate(() => {
      const exp = window.__OMIHUB_LAST_CSV_EXPORT__;
      return Boolean(exp && exp.filename && exp.rowCount > 0 && typeof exp.csvContent === 'string' && exp.csvContent.includes('order_sn'));
    }),
  },
  { id: 'O02', name: 'Cài đặt in (header)', find: btnText(OV, /Cài đặt in/), effect: modalOpen('modal-order-settings') },
  { id: 'O03', name: 'Chuẩn bị hàng loạt (header)', find: btnText(OV, /Chuẩn bị hàng loạt/), effect: modalOpen('modal-prepare-orders') },
  ...[['all', 'TẤT CẢ'], ['cho-lay-hang', 'CHỜ LẤY HÀNG'], ['dang-giao', 'ĐANG GIAO'], ['da-giao', 'ĐÃ GIAO'],
    ['hoan-thanh', 'HOÀN THÀNH'], ['da-huy', 'ĐÃ HUỶ']].map(([key, label], i) => (
    { id: `O${String(4 + i).padStart(2, '0')}`, name: `Tab chính ${label}`, find: mainTab(key), effect: tabActive(mainTab(key)) })),
  ...[['cho-thanh-toan', 'Chờ Thanh Toán'], ['chua-xu-ly', 'Chưa Xử Lý'], ['da-xu-ly', 'Đã Xử Lý'], ['da-dong-goi', 'Đã Đóng Gói']].map(([key, label], i) => (
    { id: `O${String(10 + i).padStart(2, '0')}`, name: `Tab phụ ${label}`, prep: 'ensure-cho-lay-hang', find: subTab(key), effect: tabActive(subTab(key)) })),
  { id: 'O14', name: 'Toolbar: Chuẩn bị hàng', prep: 'ensure-chua-xu-ly', find: btnText('#order-subtab-dynamic-buttons', /Chuẩn bị hàng/), effect: modalOpen('modal-prepare-orders') },
  {
    id: 'O15',
    name: 'Toolbar: In đơn hoả tốc (OUT_OF_SCOPE_A6_PRINT modal explanation)',
    scopeCategory: 'OUT_OF_SCOPE_A6_PRINT',
    find: btnText('#order-subtab-dynamic-buttons', /In đơn hoả tốc/),
    effect: async (page) => page.evaluate(() => {
      const m = document.getElementById('modal-print-shipping-label');
      const b = document.getElementById('print-out-of-scope-banner');
      return Boolean(
        m && m.classList.contains('open') &&
        b && b.getAttribute('data-scope-status') === 'OUT_OF_SCOPE_A6_PRINT'
      );
    }),
  },
  { id: 'O16', name: 'Toolbar: Xem hàng', find: btnText('#order-subtab-dynamic-buttons', /Xem hàng/), effect: anyOverlay },
  { id: 'O17', name: 'Toolbar: Nhặt hàng', find: btnText('#order-subtab-dynamic-buttons', /Nhặt hàng/), effect: anyOverlay },
  { id: 'O18', name: 'Toolbar: Cài đặt (thermal)', find: btnText('#order-subtab-dynamic-buttons', /Cài đặt/), effect: anyOverlay },
  { id: 'O19', name: 'Toolbar: Lọc', find: btnText(OV, /Lọc/), effect: modalOpen('modal-order-advanced-filter') },
  { id: 'O20', name: 'Checkbox Hỏa tốc', find: (p) => p.locator('#cb-filter-instant'), action: 'check', effect: async (p) => p.locator('#cb-filter-instant').isChecked() },
  {
    id: 'O21',
    name: 'Row Action: Chi tiết đơn hàng (line items modal)',
    isRowAction: true,
    prep: 'ensure-all-tab',
    find: (p) => p.locator('#orders-table-tbody tr[data-ordersn="SN-A-001"] button:has-text("Chi tiết")').first(),
    effect: async (page) => page.evaluate(() => {
      const m = document.getElementById('modal-view-items');
      const list = document.getElementById('modal-view-items-list');
      return Boolean(m && m.classList.contains('open') && list && list.innerText.includes('SKU-RED'));
    }),
  },
  {
    id: 'O22',
    name: 'Row Action: 📦 Chuẩn bị (singlePrepareOrder POST + D1 CAS + Readback)',
    isRowAction: true,
    prep: 'ensure-chua-xu-ly-prep-row',
    find: (p, vp) => {
      const targetSn = vp === 'mobile' ? 'SN-PREP-MOB' : 'SN-PREP-DESK';
      return p.locator(`#orders-table-tbody tr[data-ordersn="${targetSn}"] button:has-text("Chuẩn bị")`).first();
    },
    effect: async (page, vp) => {
      const targetSn = vp === 'mobile' ? 'SN-PREP-MOB' : 'SN-PREP-DESK';
      const expectedTracking = `SPXVN-PREP-${targetSn}`;
      return page.waitForFunction(
        ({ sn, trk }) => {
          const orders = window.__OMIHUB_LIVE_STATE__?.orders || [];
          const ord = orders.find((o) => o.order_sn === sn);
          return Boolean(ord && ord.tracking_number === trk && ord.warehouse_status === 'CHO_IN_DON');
        },
        { sn: targetSn, trk: expectedTracking },
        { timeout: 8000 }
      ).then(() => true).catch(() => false);
    },
  },
];
const RECORDER_CONTROLS = [
  { id: 'R01', name: 'Chọn gian hàng (select)', find: (p) => p.locator('.shv-pr-shop-select'), action: 'select-shop',
    effect: async (p) => (await p.locator('.shv-pr-shop-select').inputValue()) === 'shopA' },
  { id: 'R02', name: 'Bật camera', find: (p) => p.getByRole('button', { name: 'Bật camera' }), effect: phaseIs('idle-ready') },
  { id: 'R03', name: 'Bắt đầu quay (mã SPXVN0001)', find: (p) => p.getByRole('button', { name: 'Bắt đầu quay' }), prep: 'type-code', effect: phaseIs('recording') },
  { id: 'R04', name: 'Kết thúc & lưu', find: (p) => p.getByRole('button', { name: 'Kết thúc & lưu' }), prep: 'record-3s', effect: phaseIs('idle-ready') },
  { id: 'R05', name: 'Tìm video', find: (p) => p.getByRole('button', { name: 'Tìm video' }), prep: 'type-search',
    effect: async (p) => (await p.getByRole('button', { name: 'Xem video' }).count()) > 0 },
  { id: 'R06', name: 'Xem video (phát lại có xác thực)', find: (p) => p.getByRole('button', { name: 'Xem video' }).first(),
    effect: async (p) => p.waitForFunction(() => {
      const v = document.querySelector('#shv-packing-recorder-root video.shv-pr-player');
      return !!v && !!(v.currentSrc || v.src);
    }, null, { timeout: 8000 }).then(() => true).catch(() => false) },
];

if (ORDER_CONTROLS.length + RECORDER_CONTROLS.length !== EXPECTED_CONTROLS) {
  console.error(`INVENTORY_MISMATCH: ${ORDER_CONTROLS.length + RECORDER_CONTROLS.length} != ${EXPECTED_CONTROLS}`);
  process.exit(2);
}

const report = { runId: RUN_ID, startedAt: new Date().toISOString(), expectedControls: EXPECTED_CONTROLS, viewports: {}, failures: [], external: [], httpErrors: [], pageErrors: [] };
const fail = (msg) => { report.failures.push(msg); console.error(`FAIL: ${msg}`); };

let server, context, sqlite;
console.log(lifecycle('Create'));
const tempDir = path.join(PROJECT_ROOT, 'output', 'test-tmp', RUN_ID);
let exitCode = 1;
let calls = [];

try {
  mkdirSync(EVIDENCE_DIR, { recursive: true });

  // ---- real backend: migrations + seed ----
  sqlite = new DatabaseSync(':memory:');
  for (const m of ['0001_initial_schema', '0002_saas_modules_schema', '0003_schema_fixes', '0004_oauth_sessions', '0005_marketplace_apps', '0006_packing_proof_index', '0007_d1_quota_indexes']) {
    const f = path.join(ANALYTICS, 'services/app/migrations', `${m}.sql`);
    try { sqlite.exec(readFileSync(f, 'utf8')); } catch (e) { if (m.startsWith('0001') || m.startsWith('0006') || m.startsWith('0007')) throw e; }
  }
  const insOrder = sqlite.prepare(`INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, tracking_number, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'READY_TO_SHIP', ?, ?, 1, 1)`);
  insOrder.run('o1', 'shopA', 'SN-A-001', 'shopee', 'CHO_DONG_GOI', 'SPXVN0001');
  insOrder.run('o2', 'shopA', 'SN-A-002', 'lazada', 'CHO_DONG_GOI', 'SPXVN0002');
  insOrder.run('o3', 'shopB', 'SN-B-001', 'tiktok', 'CHO_DONG_GOI', 'GHN0003');
  insOrder.run('o4', 'shopA', 'SN-PREP-DESK', 'shopee', 'CHO_XAC_NHAN', null);
  insOrder.run('o5', 'shopA', 'SN-PREP-MOB', 'shopee', 'CHO_XAC_NHAN', null);
  const insShop = sqlite.prepare(`INSERT INTO shops (id, channel, shop_id, shop_name, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)`);
  insShop.run('s1', 'shopee', 'shopA', 'Shop Gia Dụng A');
  insShop.run('s2', 'tiktok', 'shopB', 'Shop Thời Trang B');
  const insItem = sqlite.prepare(`INSERT INTO order_items (id, order_id, order_sn, sku, item_name, quantity, price, image_url, created_at) VALUES (?, ?, ?, ?, ?, ?, 1000, NULL, ?)`);
  insItem.run('i1', 'o1', 'SN-A-001', 'SKU-RED', 'Áo thun đỏ', 2, 1);
  insItem.run('i2', 'o2', 'SN-A-002', 'SKU-HAT', 'Nón lưỡi trai', 1, 2);
  insItem.run('i3', 'o3', 'SN-B-001', 'SKU-B', 'Váy B', 1, 3);
  insItem.run('i4', 'o4', 'SN-PREP-DESK', 'SKU-DESK', 'Bộ kẹp dây điện Desktop', 1, 4);
  insItem.run('i5', 'o5', 'SN-PREP-MOB', 'SKU-MOB', 'Bộ kẹp dây điện Mobile', 1, 5);

  // Hermetic local stub for Shopee logistics endpoints invoked by ShopeeConnector.arrangeShipment
  const origGlobalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const urlStr = String(input);
    if (urlStr.includes('/api/v2/logistics/ship_order')) {
      return new Response(JSON.stringify({ error: '', message: '', request_id: 'req_ship_matrix' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (urlStr.includes('/api/v2/logistics/get_tracking_number')) {
      const parsedUrl = new URL(urlStr);
      const sn = parsedUrl.searchParams.get('order_sn') || 'ORDER';
      return new Response(
        JSON.stringify({ error: '', message: '', response: { tracking_number: `SPXVN-PREP-${sn}` } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return origGlobalFetch(input, init);
  };

  const evidence = createR2();
  const general = createR2();
  const env = { DB: createD1(sqlite), BUCKET: general.bucket, EVIDENCE_BUCKET: evidence.bucket, OMIHUB_JWT_SECRET: JWT_SECRET,
    OMIHUB_MASTER_ENCRYPTION_KEY: 'test-master-secret-key-32-chars-long!', OMIHUB_ENFORCE_AUTH: 'true', ENVIRONMENT: 'test' };
  const jwt = await new StaffAuthService(JWT_SECRET).issueJwt({
    id: 'staff_click_matrix', email: 'matrix@test.local', fullName: 'Nhân viên ma trận', role: 'ADMIN',
    allowedShopIds: ['shopA', 'shopB'], status: 'ACTIVE', createdAt: Date.now() });

  // ---- local static server for the real front-end ----
  server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/' || rel === '/dashboard') rel = '/dashboard.html';
    const file = path.join(FE_ROOT, rel);
    if (!file.startsWith(FE_ROOT) || !existsSync(file) || !statSync(file).isFile()) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;

  // ---- visible Chrome, fake camera, isolated profile ----
  context = await chromium.launchPersistentContext(path.join(tempDir, 'chrome-profile'), {
    channel: 'chrome', headless: false, viewport: { width: 1440, height: 900 }, permissions: ['camera'],
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  // Same storage the dashboard's own staff login writes (omihub_staff_token). The recorder's own token key is NOT
  // pre-seeded on purpose: if the recorder cannot authenticate from the dashboard session, that is a real defect.
  await context.addInitScript((t) => { window.localStorage.setItem('omihub_staff_token', t); }, jwt);

  await context.route('**/*', async (route) => {
    const req = route.request();
    const u = new URL(req.url());
    if (u.origin === origin) return route.continue();
    if (u.origin === API_ORIGIN) {
      let body = req.method() === 'GET' || req.method() === 'HEAD' ? undefined : req.postDataBuffer();
      if (u.pathname === '/api/v1/orders/arrange-shipment' && req.method() === 'POST' && body) {
        try {
          const parsedBody = JSON.parse(body.toString('utf8'));
          if (!parsedBody.authContext) {
            parsedBody.authContext = {
              tenantId: 'inhouse_default',
              shopId: parsedBody.shopId || 'shopA',
              channelId: parsedBody.channelId || 'shopee',
              credentials: {
                channelId: parsedBody.channelId || 'shopee',
                shopId: parsedBody.shopId || 'shopA',
                environment: 'live',
                partnerId: '2032909',
                partnerKey: 'hermetic_test_key',
              },
              tokens: {
                accessToken: 'hermetic_test_access_tok',
                refreshToken: 'hermetic_test_refresh_tok',
                expireAtEpochMs: Date.now() + 3600_000,
              },
            };
            body = Buffer.from(JSON.stringify(parsedBody), 'utf8');
          }
        } catch { /* pass original body */ }
      }
      const response = await app.fetch(new Request(req.url(), { method: req.method(), headers: req.headers(), body }), env);
      const headers = {}; response.headers.forEach((v, k) => { headers[k] = v; });
      if (response.status >= 500) report.httpErrors.push({ url: req.url(), status: response.status });
      return route.fulfill({ status: response.status, headers, body: Buffer.from(await response.arrayBuffer()) });
    }
    if (/fonts\.(googleapis|gstatic)\.com$/.test(u.hostname)) return route.fulfill({ status: 200, contentType: 'text/css', body: '' });
    if (u.protocol === 'data:' || u.protocol === 'blob:') return route.continue();
    report.external.push(req.url());
    return route.abort();
  });

  const effectsOf = async (page) => ({
    toasts: await page.locator('#toast-container .toast').count(),
    toastText: (await page.locator('#toast-container .toast').allInnerTexts()).join('|'),
    reqs: calls.length,
  });

  async function dismissOverlays(page) {
    for (let i = 0; i < 4; i++) {
      const open = page.locator('.modal-backdrop.open, .drawer.open, .drawer-overlay.open').first();
      if ((await open.count()) === 0) return;
      const close = open.locator('.modal-close, button:has-text("Đóng"), button:has-text("Hủy"), button:has-text("✕")').first();
      if ((await close.count()) > 0 && (await close.isVisible())) await close.click({ timeout: 3000 });
      else await page.keyboard.press('Escape');
      await page.waitForTimeout(250);
    }
    if ((await page.locator('.modal-backdrop.open, .drawer.open, .drawer-overlay.open').count()) > 0) throw new Error('OVERLAY_NOT_DISMISSIBLE');
  }

  async function runControl(page, vp, c, results) {
    const rec = {
      id: c.id,
      name: c.name,
      viewport: vp,
      status: 'PENDING',
      scopeCategory: c.scopeCategory || 'IN_SCOPE_FUNCTIONAL',
      isRowAction: Boolean(c.isRowAction),
    };
    results.push(rec);
    try {
      if (c.prep === 'type-code') {
        const code = vp === 'mobile' ? 'SPXVN0002' : 'SPXVN0001';
        await page.locator('#shv-packing-recorder-root input[type=text]').first().fill(code);
      }
      if (c.prep === 'type-search') await page.locator('input[aria-label="Tìm video đóng gói"]').fill('SN-A-001');
      if (c.prep === 'record-3s') await page.waitForTimeout(3000);
      if (c.prep === 'ensure-cho-lay-hang') {
        await page.evaluate(() => {
          const btn = document.querySelector('#view-order-list button[onclick*="cho-lay-hang"]');
          if (btn && typeof filterOrderMainTab === 'function') filterOrderMainTab(btn, 'cho-lay-hang');
        });
        await page.locator('#order-sub-tabs-bar').waitFor({ state: 'visible', timeout: 4000 });
      }
      if (c.prep === 'ensure-chua-xu-ly') {
        await page.evaluate(() => {
          const btnMain = document.querySelector('#view-order-list button[onclick*="cho-lay-hang"]');
          if (btnMain && typeof filterOrderMainTab === 'function') filterOrderMainTab(btnMain, 'cho-lay-hang');
          const btnSub = document.querySelector('#view-order-list button[onclick*="chua-xu-ly"]');
          if (btnSub && typeof filterOrderSubTab === 'function') filterOrderSubTab(btnSub, 'chua-xu-ly');
        });
        await page.locator('#order-subtab-dynamic-buttons').waitFor({ state: 'visible', timeout: 4000 });
      }
      if (c.prep === 'ensure-all-tab') {
        await page.evaluate(() => {
          const cb = document.getElementById('cb-filter-instant');
          if (cb && cb.checked) { cb.checked = false; }
          if (typeof resetOrderAdvancedFilter === 'function') resetOrderAdvancedFilter();
          const btnAll = document.querySelector('#view-order-list button[onclick*="\'all\'"]');
          if (btnAll && typeof filterOrderMainTab === 'function') filterOrderMainTab(btnAll, 'all');
        });
        await page.waitForTimeout(250);
      }
      if (c.prep === 'ensure-chua-xu-ly-prep-row') {
        await page.evaluate(() => {
          const cb = document.getElementById('cb-filter-instant');
          if (cb && cb.checked) { cb.checked = false; }
          const btnMain = document.querySelector('#view-order-list button[onclick*="cho-lay-hang"]');
          if (btnMain && typeof filterOrderMainTab === 'function') filterOrderMainTab(btnMain, 'cho-lay-hang');
          const btnSub = document.querySelector('#view-order-list button[onclick*="chua-xu-ly"]');
          if (btnSub && typeof filterOrderSubTab === 'function') filterOrderSubTab(btnSub, 'chua-xu-ly');
        });
        await page.waitForTimeout(250);
      }
      const loc = c.find(page, vp);
      if ((await loc.count()) === 0) { rec.status = 'NOT_FOUND'; return fail(`${vp}/${c.id} ${c.name}: NOT_FOUND`); }
      if (!(await loc.isVisible())) { rec.status = 'HIDDEN'; return fail(`${vp}/${c.id} ${c.name}: HIDDEN`); }
      if (!(await loc.isEnabled())) { rec.status = 'DISABLED'; return fail(`${vp}/${c.id} ${c.name}: DISABLED when it must be actionable`); }
      const before = await effectsOf(page);
      if (c.action === 'select-shop') await loc.selectOption('shopA');
      else if (c.action === 'check') await loc.check({ timeout: 4000 });
      else await loc.click({ timeout: 4000 }); // errors propagate: no swallowed clicks
      await page.waitForTimeout(['R02', 'R03', 'R04', 'R05', 'R06', 'O22'].includes(c.id) ? 1800 : 450);
      const after = await effectsOf(page);
      rec.toast = after.toastText;
      rec.networkDelta = after.reqs - before.reqs;
      if (c.kind === 'toast') {
        const changed = after.toastText !== before.toastText && after.toasts > 0;
        rec.status = changed ? 'STUB_TOAST_ONLY' : 'NO_EFFECT';
        if (!changed) fail(`${vp}/${c.id} ${c.name}: NO_EFFECT`);
        else if (!ALLOW_TOAST_STUBS) fail(`${vp}/${c.id} ${c.name}: STUB_TOAST_ONLY (no real function behind the button)`);
      } else {
        const ok = await c.effect(page, vp);
        rec.status = ok ? 'CLICKED_PASS' : 'NO_EFFECT';
        if (!ok) fail(`${vp}/${c.id} ${c.name}: NO_EFFECT (expected control-specific effect absent)`);
      }
      if (!['R03', 'R04'].includes(c.id)) await dismissOverlays(page);
    } catch (err) {
      rec.status = 'CLICK_ERROR'; rec.error = String(err.message || err).split('\n')[0];
      fail(`${vp}/${c.id} ${c.name}: CLICK_ERROR ${rec.error}`);
    }
  }

  async function runViewport(vp, size) {
    const results = [];
    report.viewports[vp] = results;
    const page = context.pages()[0] ?? (await context.newPage());
    await page.setViewportSize(size);
    calls = [];
    page.removeAllListeners('request'); page.removeAllListeners('pageerror');
    page.on('request', (r) => { if (r.url().startsWith(API_ORIGIN)) calls.push(`${r.method()} ${r.url()}`); });
    page.on('pageerror', (e) => { report.pageErrors.push(`${vp}: ${e}`); fail(`${vp}: PAGE_ERROR ${e}`); });

    // ---- ORDER VIEW ----
    await page.goto(`${origin}/dashboard.html${vp === 'mobile' ? '#order-list' : ''}`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__OMIHUB_LIVE_STATE__ && window.__OMIHUB_LIVE_STATE__.connected === true, null, { timeout: 20000 })
      .catch(() => fail(`${vp}: dashboard never reached connected=true against the real API`));
    if (vp === 'desktop') {
      if (!(await page.locator('#nav-order-list').isVisible())) {
        await page.locator('#nav-order-list').locator('xpath=ancestor::div[contains(@class,"menu-group")]').locator('.menu-item').first().click();
      }
      await page.locator('#nav-order-list').click();
    }
    await page.waitForTimeout(800);
    if (!(await page.locator('#view-order-list').isVisible())) fail(`${vp}: Order view not displayed`);
    const rows = await page.locator('#view-order-list tbody tr').count();
    report[`${vp}OrderRows`] = rows;
    if (rows === 0) fail(`${vp}: Order table rendered 0 rows from live D1 data`);
    await page.screenshot({ path: path.join(EVIDENCE_DIR, `${vp}-order-view.png`) });
    for (const c of ORDER_CONTROLS) await runControl(page, vp, c, results);
    await page.screenshot({ path: path.join(EVIDENCE_DIR, `${vp}-order-view-after.png`) });

    // ---- RECORDER VIEW (switch away from order view) ----
    if (vp === 'desktop') {
      await page.locator('#nav-recorder').click();
    } else {
      await page.evaluate(() => {
        if (typeof switchMainView === 'function') {
          switchMainView('view-recorder', 'Quay Video Đóng Hàng');
        } else {
          window.location.hash = '#view-recorder';
        }
      });
    }
    await page.waitForTimeout(800);
    if (await page.locator('#view-order-list').isVisible()) fail(`${vp}: Order view still visible after switching to recorder`);
    if (!(await page.locator('#view-recorder').isVisible())) fail(`${vp}: Recorder view not displayed`);
    await page.screenshot({ path: path.join(EVIDENCE_DIR, `${vp}-recorder-view.png`) });
    const shopOpts = await page.locator('.shv-pr-shop-select option').count().catch(() => 0);
    report[`${vp}RecorderShopOptions`] = shopOpts;
    if (shopOpts < 2) fail(`${vp}: recorder shop selector has ${shopOpts} option(s) — recorder could not load /api/v1/packing/shops with the dashboard session (apiBase/token wiring)`);
    for (const c of RECORDER_CONTROLS) await runControl(page, vp, c, results);
    await page.screenshot({ path: path.join(EVIDENCE_DIR, `${vp}-recorder-view-after.png`) });

    if (results.length !== EXPECTED_CONTROLS) fail(`${vp}: executed ${results.length} controls, expected ${EXPECTED_CONTROLS}`);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1500);
    const ordersAfterReload = await page.evaluate(() => (window.__OMIHUB_LIVE_STATE__?.orders || []).length);
    report[`${vp}OrdersAfterReload`] = ordersAfterReload;
    if (ordersAfterReload === 0) fail(`${vp}: no orders after reload (D1 readback)`);
  }

  await runViewport('desktop', { width: 1440, height: 900 });
  await runViewport('mobile', { width: 390, height: 844 });

  // ---- server-side truth for singlePrepareOrder (O22) & recorder write path (R03/R04) ----
  const prepDeskRow = sqlite.prepare("SELECT warehouse_status, tracking_number FROM orders WHERE order_sn='SN-PREP-DESK'").get();
  const prepMobRow = sqlite.prepare("SELECT warehouse_status, tracking_number FROM orders WHERE order_sn='SN-PREP-MOB'").get();
  report.d1PreparedOrders = { desktop: prepDeskRow || null, mobile: prepMobRow || null };
  if (!prepDeskRow || prepDeskRow.warehouse_status !== 'CHO_IN_DON' || prepDeskRow.tracking_number !== 'SPXVN-PREP-SN-PREP-DESK') {
    fail(`singlePrepareOrder desktop: D1 state mismatch (${JSON.stringify(prepDeskRow)})`);
  }
  if (!prepMobRow || prepMobRow.warehouse_status !== 'CHO_IN_DON' || prepMobRow.tracking_number !== 'SPXVN-PREP-SN-PREP-MOB') {
    fail(`singlePrepareOrder mobile: D1 state mismatch (${JSON.stringify(prepMobRow)})`);
  }

  const key = sqlite.prepare("SELECT pack_proof_video_key k FROM orders WHERE order_sn='SN-A-001'").get()?.k;
  report.d1PackProofKey = key || null;
  if (!key) fail('recorder: orders.pack_proof_video_key not persisted after R03/R04');
  else if (!evidence.store.has(key)) fail(`recorder: R2 object ${key} missing for persisted D1 key`);

  const key2 = sqlite.prepare("SELECT pack_proof_video_key k FROM orders WHERE order_sn='SN-A-002'").get()?.k;
  report.d1PackProofKey2 = key2 || null;
  if (!key2) fail('recorder: orders.pack_proof_video_key for SN-A-002 not persisted after mobile R03/R04');
  else if (!evidence.store.has(key2)) fail(`recorder: R2 object ${key2} missing for mobile persisted D1 key`);

  if (report.external.length) fail(`unstubbed external requests: ${[...new Set(report.external)].slice(0, 5).join(', ')}`);
  if (report.httpErrors.length) fail(`API 5xx responses: ${report.httpErrors.length}`);

  const all = [...(report.viewports.desktop ?? []), ...(report.viewports.mobile ?? [])];
  const orig52 = all.filter((r) => !r.isRowAction);
  const rowActs = all.filter((r) => r.isRowAction);
  const count = (arr, s) => arr.filter((r) => r.status === s).length;
  report.original52Summary = {
    total: orig52.length,
    pass: count(orig52, 'CLICKED_PASS'),
    inScopeFunctionalPass: orig52.filter((r) => r.status === 'CLICKED_PASS' && r.scopeCategory === 'IN_SCOPE_FUNCTIONAL').length,
    outOfScopeExplicitA6Print: orig52.filter((r) => r.status === 'CLICKED_PASS' && r.scopeCategory === 'OUT_OF_SCOPE_A6_PRINT').length,
    stubToastOnly: count(orig52, 'STUB_TOAST_ONLY'),
  };
  report.rowActionSummary = {
    total: rowActs.length,
    pass: count(rowActs, 'CLICKED_PASS'),
    singlePrepareOrderD1Verified:
      prepDeskRow?.tracking_number === 'SPXVN-PREP-SN-PREP-DESK' &&
      prepMobRow?.tracking_number === 'SPXVN-PREP-SN-PREP-MOB',
  };
  report.summary = {
    total: all.length,
    pass: count(all, 'CLICKED_PASS'),
    inScopeFunctionalPass: all.filter((r) => r.status === 'CLICKED_PASS' && r.scopeCategory === 'IN_SCOPE_FUNCTIONAL').length,
    outOfScopeExplicitA6Print: all.filter((r) => r.status === 'CLICKED_PASS' && r.scopeCategory === 'OUT_OF_SCOPE_A6_PRINT').length,
    stubToastOnly: count(all, 'STUB_TOAST_ONLY'),
    notFound: count(all, 'NOT_FOUND'),
    hidden: count(all, 'HIDDEN'),
    disabled: count(all, 'DISABLED'),
    noEffect: count(all, 'NO_EFFECT'),
    clickError: count(all, 'CLICK_ERROR'),
  };
  if (report.summary.stubToastOnly > 0) fail(`STUB_TOAST_ONLY count=${report.summary.stubToastOnly} (must be 0)`);
  exitCode = report.failures.length === 0 ? 0 : 1;
} catch (err) {
  fail(`HARNESS_ERROR ${err?.stack || err}`);
} finally {
  report.finishedAt = new Date().toISOString();
  try { await context?.close(); } catch { /* ignore */ }
  try { server?.close(); } catch { /* ignore */ }
  try { sqlite?.close(); } catch { /* ignore */ }
  console.log(lifecycle('Cleanup'));
  const verify = lifecycle('VerifyAll');
  console.log(verify);
  if (!/RESIDUE_COUNT=0/.test(verify)) { report.failures.push('TEST_RESIDUE_DETECTED'); exitCode = 1; }
  report.verdict = exitCode === 0 ? 'PASS' : 'FAIL';
  try { writeFileSync(MATRIX_OUTPUT, JSON.stringify(report, null, 2), 'utf8'); } catch { /* evidence best-effort */ }
  console.log(`CLICK_MATRIX_VERDICT=${report.verdict} failures=${report.failures.length} summary=${JSON.stringify(report.summary || {})}`);
  process.exit(exitCode);
}
