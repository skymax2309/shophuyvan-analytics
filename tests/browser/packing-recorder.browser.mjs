/**
 * Browser E2E for the packing recorder (REAL Chrome MediaRecorder + fake camera device,
 * REAL Hono Worker app, REAL SQLite migrations, in-memory R2).
 *
 * Run manually (opens a VISIBLE Chrome window; it does not touch your profiles or mouse):
 *   node tests/browser/packing-recorder.browser.mjs
 *
 * All scratch lives in E:\ShopHuyVan\output\test-tmp\<RunId> and is removed in `finally`
 * via tools\SHV_TEST_ARTIFACT_LIFECYCLE.ps1 (SHV_TEST_ARTIFACT_RETENTION_ZERO).
 * Not part of `npm test` (needs Chrome + display).
 */
import http from 'node:http';
import assert from 'node:assert/strict';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from 'playwright';
import { app } from '../../services/app/src/index.ts';
import { StaffAuthService } from '../../services/app/src/modules/auth/staff-auth.service.ts';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';

const ANALYTICS = path.resolve(import.meta.dirname, '..', '..');
const PROJECT_ROOT = 'E:\\ShopHuyVan';
const LIFECYCLE = path.join(PROJECT_ROOT, 'tools', 'SHV_TEST_ARTIFACT_LIFECYCLE.ps1');
const RUN_ID = `packing-recorder-browser-${Date.now()}`;
const EVIDENCE_DIR = path.join(PROJECT_ROOT, 'output', 'evidence', 'packing-recorder-browser-e2e');
const JWT_SECRET = 'packing-browser-e2e-secret-32-chars!!!';
const STOP_CODE = 'SHV_STOP_PACKING';

function lifecycle(action) {
  const r = spawnSync(
    'powershell',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', LIFECYCLE, '-Action', action, '-RunId', RUN_ID],
    { encoding: 'utf8', windowsHide: true }
  );
  return `${r.stdout || ''}${r.stderr || ''}`.trim();
}

const PAGE_HTML = `<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>Packing recorder E2E</title></head>
<body style="margin:0;padding:16px;background:#f8fafc">
<div data-shv-packing-recorder data-operator="Nhân viên kiểm thử"></div>
<script>window.SHV_API = location.origin</script>
<script src="/packing-recorder.js"></script></body></html>`;

const report = { runId: RUN_ID, steps: [], startedAt: new Date().toISOString() };
const step = (name, detail = {}) => {
  report.steps.push({ name, ...detail });
  console.log(`✔ ${name}`);
};

let server;
let context;
let sqlite;
const tempOutputs = lifecycle('Create');
console.log(tempOutputs);
const tempDir = path.join(PROJECT_ROOT, 'output', 'test-tmp', RUN_ID);

try {
  mkdirSync(EVIDENCE_DIR, { recursive: true });

  sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync(path.join(ANALYTICS, 'services/app/migrations/0001_initial_schema.sql'), 'utf8'));
  sqlite.exec(readFileSync(path.join(ANALYTICS, 'services/app/migrations/0006_packing_proof_index.sql'), 'utf8'));
  const ins = sqlite.prepare(
    `INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, tracking_number, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'CHO_DONG_GOI', ?, 1, 1)`
  );
  ins.run('o1', 'shopA', 'SN-A-001', 'shopee', 'READY_TO_SHIP', 'SPXVN0001');
  ins.run('o2', 'shopA', 'SN-A-002', 'lazada', 'READY_TO_SHIP', 'SPXVN0002');
  ins.run('o4', 'shopA', 'SN-A-004', 'shopee', 'READY_TO_SHIP', 'SPXVN0004');
  ins.run('o3', 'shopB', 'SN-B-001', 'tiktok', 'READY_TO_SHIP', 'GHN0003');
  ins.run('o5', 'shopB', 'SN-B-CANCEL', 'tiktok', 'CANCELLED', 'JT999888');
  const shopIns = sqlite.prepare(`INSERT INTO shops (id, channel, shop_id, shop_name, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)`);
  shopIns.run('s1', 'shopee', 'shopA', 'Shop Gia Dụng A');
  shopIns.run('s2', 'tiktok', 'shopB', 'Shop Thời Trang B');
  const itemIns = sqlite.prepare(`INSERT INTO order_items (id, order_id, order_sn, sku, item_name, quantity, price, image_url, created_at) VALUES (?, ?, ?, ?, ?, ?, 1000, NULL, ?)`);
  itemIns.run('i1', 'o1', 'SN-A-001', 'SKU-RED', 'Áo thun đỏ', 2, 1);
  itemIns.run('i2', 'o1', 'SN-A-001', 'SKU-BLUE', 'Áo thun xanh', 1, 2);
  itemIns.run('i3', 'o4', 'SN-A-004', 'SKU-HAT', 'Nón lưỡi trai', 3, 1);

  const evidence = createR2();
  const general = createR2();
  const env = {
    DB: createD1(sqlite),
    BUCKET: general.bucket,
    EVIDENCE_BUCKET: evidence.bucket,
    OMIHUB_JWT_SECRET: JWT_SECRET,
    OMIHUB_MASTER_ENCRYPTION_KEY: 'test-master-secret-key-32-chars-long!',
    OMIHUB_ENFORCE_AUTH: 'true',
    ENVIRONMENT: 'test',
  };
  const jwt = await new StaffAuthService(JWT_SECRET).issueJwt({
    id: 'packer_e2e',
    email: 'packer_e2e@test.local',
    fullName: 'Nhân viên kiểm thử',
    role: 'PACKER',
    allowedShopIds: ['shopA', 'shopB'],
    status: 'ACTIVE',
    createdAt: Date.now(),
  });

  const recorderJs = readFileSync(path.join(ANALYTICS, 'apps/fe/js/packing-recorder/packing-recorder.js'));
  server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.pathname === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(PAGE_HTML);
      }
      if (url.pathname === '/packing-recorder.js') {
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
        return res.end(recorderJs);
      }
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = chunks.length ? Buffer.concat(chunks) : undefined;
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string' && k !== 'host') headers.set(k, v);
      const request = new Request(`http://${req.headers.host}${req.url}`, {
        method: req.method,
        headers,
        body: req.method === 'GET' || req.method === 'HEAD' ? undefined : body,
      });
      const response = await app.fetch(request, env);
      const out = {};
      response.headers.forEach((v, k) => { out[k] = v; });
      res.writeHead(response.status, out);
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (err) {
      res.writeHead(500);
      res.end(String(err));
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;

  // VISIBLE Chrome (Rule 23), fake camera device, isolated profile inside the run-scoped temp dir.
  context = await chromium.launchPersistentContext(path.join(tempDir, 'chrome-profile'), {
    channel: 'chrome',
    headless: false,
    viewport: { width: 1100, height: 900 },
    permissions: ['camera'],
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  });
  await context.addInitScript((token) => {
    window.localStorage.setItem('shv_admin_token', token);
  }, jwt);
  const page = context.pages()[0] ?? (await context.newPage());
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  await page.goto(origin);

  const chip = page.locator('.shv-pr-chip');
  const status = page.locator('.shv-pr-status');
  const scan = async (code) => {
    await page.evaluate(() => document.activeElement && document.activeElement.blur());
    await page.keyboard.type(code, { delay: 10 });
    await page.keyboard.press('Enter');
  };
  const waitPhase = (phase) => page.waitForFunction(
    (p) => document.querySelector('.shv-pr-chip')?.getAttribute('data-phase') === p, phase, { timeout: 15000 }
  );
  const dbKey = (id) => sqlite.prepare('SELECT pack_proof_video_key k FROM orders WHERE id=?').get(id).k;

  // A. camera (default ShipXanh station view, no shop pre-selection needed)
  await page.getByRole('button', { name: /Bật camera/i }).click();
  await waitPhase('idle-ready');
  step('camera started with fake device', { chip: await chip.textContent() });

  // A2. Auto-detect CANCELLED order warning in packing mode (no shop selection needed!)
  await scan('JT999888');
  await page.waitForFunction(() => document.querySelector('.shv-pr-status')?.textContent.includes('ĐÃ HUỶ'), null, { timeout: 10000 });
  assert.equal(await chip.getAttribute('data-phase'), 'idle-ready');
  assert.equal(evidence.store.size, 0);
  step('cancelled order blocked in packing mode without manual shop select');

  // B. unknown code => no recording, no storage
  await scan('NOPE-123');
  await page.waitForFunction(() => document.querySelector('.shv-pr-status')?.textContent.includes('Không tìm thấy'), null, { timeout: 10000 });
  assert.equal(await chip.getAttribute('data-phase'), 'idle-ready');
  assert.equal(evidence.store.size, 0);
  step('unknown scan rejected, nothing recorded');

  // C. scan real order on shopA without choosing shop => MediaRecorder auto-resolves Shop Gia Dụng A & starts
  await scan('https://spx.vn/track?tracking_number=SPXVN0001');
  await waitPhase('recording');
  assert.match(await chip.textContent(), /SN-A-001/);
  const checklist = await page.locator('.shv-pr-order').innerText();
  assert.match(checklist, /SKU-RED/);
  assert.match(checklist, /x2/);
  assert.match(checklist, /Áo thun xanh/);
  assert.match(checklist, /Shop Gia Dụng A/);
  await page.waitForTimeout(3500);
  await page.locator('.shv-pr-stage').screenshot({ path: path.join(EVIDENCE_DIR, 'recording-canvas-watermark.png') });
  const recorderState = await page.evaluate(() => ({
    canvasW: document.querySelector('.shv-pr-stage canvas').width,
    canvasH: document.querySelector('.shv-pr-stage canvas').height,
  }));
  assert.ok(recorderState.canvasW > 0 && recorderState.canvasH > 0);
  step('recording auto-started with auto-resolved shopA from QR URL', recorderState);

  // D. scan next order belonging to DIFFERENT shop (shopB!) while recording => finishes o1 & auto-starts SN-B-001
  await scan('GHN0003');
  await page.waitForFunction(() => document.querySelector('.shv-pr-chip')?.textContent.includes('SN-B-001'), null, { timeout: 15000 });
  assert.match(await page.locator('.shv-pr-order').innerText(), /Shop Thời Trang B/);
  step('cross-shop next-order scan finalised SN-A-001 and started SN-B-001 on shopB');
  await page.waitForTimeout(2500);

  // E. scan ShipXanh-compatible stop code SXSTOP
  await scan('SXSTOP');
  await waitPhase('idle-ready');

  // F. server-side truth: D1 key + R2 bytes for both orders (o1 shopA + o3 shopB), nothing for o2
  const deadline = Date.now() + 25000;
  while ((!dbKey('o1') || !dbKey('o3')) && Date.now() < deadline) await page.waitForTimeout(250);
  const results = {};
  for (const id of ['o1', 'o3']) {
    const key = dbKey(id);
    assert.ok(key, `${id} must have persisted pack_proof_video_key`);
    const obj = evidence.store.get(key);
    assert.ok(obj, `${id} object must exist in EVIDENCE_BUCKET`);
    assert.ok(obj.bytes.length > 2000, `${id} video must be non-trivial (${obj.bytes.length})`);
    assert.deepEqual(Array.from(obj.bytes.slice(0, 4)), [0x1a, 0x45, 0xdf, 0xa3], 'real WebM EBML header');
    assert.equal(obj.httpMetadata.contentType, 'video/webm');
    results[id] = { key, bytes: obj.bytes.length };
  }
  assert.equal(dbKey('o2'), null);
  assert.equal(general.store.size, 0);
  const audit = sqlite.prepare("SELECT target_id FROM audit_logs WHERE action='PACKING_VIDEO_UPLOADED' ORDER BY target_id").all().map((r) => r.target_id);
  assert.deepEqual(audit, ['SN-A-001', 'SN-B-001']);
  const statuses = sqlite.prepare('SELECT id, warehouse_status FROM orders').all();
  assert.ok(statuses.every((r) => r.warehouse_status === 'CHO_DONG_GOI'), 'status untouched');
  await page.waitForFunction(() => document.querySelector('.shv-pr-status')?.textContent.includes('máy chủ đã xác nhận'), null, { timeout: 15000 });
  step('D1 pack_proof_video_key + R2 WebM persisted and server-verified', results);

  // G. already-recorded order is refused
  await scan('SPXVN0001');
  await page.waitForFunction(() => document.querySelector('.shv-pr-status')?.textContent.includes('gói rồi') || document.querySelector('.shv-pr-status')?.textContent.includes('đã có video'), null, { timeout: 10000 });
  step('duplicate order scan refused without privilege tick');

  // H. Switch to Video Library tab + lookup + authenticated playback
  await page.getByRole('button', { name: /Thư viện video/i }).click();
  await page.locator('.shv-pr-card input[aria-label="Tìm video đóng gói"]').fill('SN-A');
  await page.getByRole('button', { name: /Tìm video/i }).click();
  await page.waitForFunction(() => document.querySelectorAll('.shv-pr-card ul.shv-pr-list li button').length >= 1, null, { timeout: 10000 });
  await page.getByRole('button', { name: 'Xem video' }).first().click();
  await page.waitForFunction(() => {
    const v = document.querySelector('video.shv-pr-player');
    return v && v.style.display !== 'none' && v.readyState >= 2 && v.videoWidth > 0;
  }, null, { timeout: 20000 });
  await page.waitForTimeout(1200);
  await page.locator('video.shv-pr-player').screenshot({ path: path.join(EVIDENCE_DIR, 'playback-frame-with-watermark.png') });
  const playback = await page.evaluate(() => {
    const v = document.querySelector('video.shv-pr-player');
    return { videoWidth: v.videoWidth, videoHeight: v.videoHeight, src: v.src.startsWith('blob:') };
  });
  assert.equal(playback.src, true, 'playback must come from an authenticated fetch, not a public URL');
  step('lookup + authenticated blob playback', playback);

  // I. unauthenticated fetch of the stream is refused
  const anon = await fetch(`${origin}/api/v1/packing/videos/stream?code=SN-A-001&shop_id=shopA`);
  assert.equal(anon.status, 401);
  step('anonymous stream request refused (401)');

  assert.deepEqual(pageErrors, [], 'no uncaught page errors');
  report.result = 'PASS';
} catch (err) {
  report.result = 'FAIL';
  report.error = String(err?.stack || err);
  console.error(report.error);
  process.exitCode = 1;
} finally {
  try { if (context) await context.close(); } catch { /* best effort */ }
  try { if (server) await new Promise((r) => server.close(r)); } catch { /* best effort */ }
  try { if (sqlite) sqlite.close(); } catch { /* best effort */ }
  report.finishedAt = new Date().toISOString();
  try {
    mkdirSync(EVIDENCE_DIR, { recursive: true });
    writeFileSync(path.join(EVIDENCE_DIR, 'report.json'), JSON.stringify(report, null, 2));
  } catch { /* best effort */ }
  console.log(lifecycle('Cleanup'));
  const verify = lifecycle('VerifyAll');
  console.log(verify);
  report.cleanup = verify;
}
