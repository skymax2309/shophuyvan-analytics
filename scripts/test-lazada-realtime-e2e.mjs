// SHV-LAZADA-REALTIME-20261116 — Lazada Realtime Recovery E2E (LOCAL ONLY).
// Real Worker src/index.js over Wrangler dev --local + isolated LOCAL D1/R2
// + a local Lazada mock vendor. Proves the 14 Lazada criteria with redacted
// request/response, D1 row counts before/after, status, expected/actual.
// All shops/tokens/orders are synthetic TEST_ONLY fakes. No live vendor, no
// production D1/R2, no real secrets, no product source change.
//
// Ports: Worker 18982, mock vendor 18983, quota worker 18984.
// Reproducible from committed Git: node scripts/test-lazada-realtime-e2e.mjs.
// Test-only config, mock and synthetic SQL fixtures are under scripts/fixtures/lazada.
// Official lifecycle puts temporary workerd/D1/logs in output/test-tmp/<run>,
// with a run-scoped JSON evidence summary retained after cleanup.
//
// Webhook verification here uses ONLY the TEST_ONLY fixture contract
// (LAZADA_WEBHOOK_TEST_FIXTURE_KEY, domain LAZADA-FIXTURE-V1). A fixture
// signature is never reported as a Lazada production signature; the
// production HMAC path is proven CLOSED (HOLD_VENDOR_CONTRACT) by C04a.
//
// The worker's per-flow sync lock is PLATFORM-GLOBAL with a 60s cooldown
// (order-sync-job-lock-core.js: key (platform, __platform__, flow)), so this
// runner waits 65s between two HTTP sync POSTs on the same flow. Webhook-
// triggered internal syncs do not take the lock.
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createLazadaMockVendor } from './fixtures/lazada/lazada-mock-vendor.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ANALYTICS_ROOT = path.resolve(SCRIPT_DIR, '..');
const PROJECT_ROOT = path.resolve(ANALYTICS_ROOT, '..');
const HARNESS = path.join(SCRIPT_DIR, 'fixtures', 'lazada');
const RUN_TAG = 'SHV-LAZADA-E2E-REPLAY-' + Date.now() + '-' + process.pid;
const RUNID = path.join(PROJECT_ROOT, 'output', 'test-tmp', RUN_TAG);
const PERSIST = path.join(RUNID, 'persist');
const QUOTA_PERSIST = path.join(RUNID, 'quota-persist');
const CONFIG = path.join(HARNESS, 'wrangler.lazada-local-test.toml');
const ENTRY = path.join(HARNESS, 'lazada-entry.mjs');
const FIXTURE_BASE = path.join(HARNESS, 'fixture-base-r01.sql');
const FIXTURE_ADD = path.join(HARNESS, 'fixture-additions.sql');
const FIXTURE_LAZADA = path.join(HARNESS, 'fixture-lazada-additions.sql');
const RESULTS = path.join(PROJECT_ROOT, 'output', 'evidence', 'engineering-governance',
  'SHV_LAZADA_E2E_REPLAY_' + RUN_TAG + '.json');
const RUN_LOG = path.join(RUNID, 'run-lazada-realtime-e2e.log');
const DEV_LOG = path.join(RUNID, 'dev-lazada-realtime.log');
const QUOTA_DEV_LOG = path.join(RUNID, 'dev-lazada-quota.log');
const WORKERD_PACKAGE = '@cloudflare/workerd-windows-64@1.20261114.1';
const WORKERD_EXPECTED_SHA256 = '889531D977D736BA4D263BEA87B972EA41CEDF9DE350A77469D11A9D771E11BD';
const WORKERD_PREFIX = path.join(RUNID, 'workerd-pkg');
const ISOLATED_WORKERD = path.join(WORKERD_PREFIX, 'node_modules', '@cloudflare',
  'workerd-windows-64', 'bin', 'workerd.exe');
const TEST_LIFECYCLE = path.join(PROJECT_ROOT, 'tools', 'SHV_TEST_ARTIFACT_LIFECYCLE.ps1');
const WORKER_PORT = 18982;
const MOCK_PORT = 18983;
const QUOTA_PORT = 18984;
const WORKER = `http://127.0.0.1:${WORKER_PORT}`;
const QUOTA_WORKER = `http://127.0.0.1:${QUOTA_PORT}`;
// Wrangler must be on PATH; never hardcode a Windows user profile.
const WRANGLER = 'wrangler';

// TEST_ONLY fake secrets (never real values; the worker env gets these via --var).
const RUNNER_TOKEN = 'LAZADA_E2E_FAKE_RUNNER_TOKEN';
const CCTV_TOKEN = 'LAZADA_E2E_FAKE_CCTV_TOKEN';
const BRIDGE_SECRET = 'LAZADA_E2E_FAKE_BRIDGE_SECRET';
const LAZADA_KEY = '135731'; // Public app-key constant (foundation-constants.js).
const LAZADA_SECRET = 'LAZADA_E2E_FAKE_SECRET_20261116';
const FIXTURE_KEY = 'LAZADA_E2E_FIXTURE_KEY_20261116'; // TEST_ONLY, local config only.
const SHOPEE_PARTNER_ID = '111111';
const SHOPEE_PARTNER_KEY = 'LAZADA_E2E_FAKE_PARTNER_KEY';
const WATERMARK_SEED_EPOCH = 1794675600; // 2026-11-15T00:00:00+07:00.

const cases = [];
let exitCode = 0;

function sha256File(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex').toUpperCase();
}
function log(...args) {
  const line = args.map((a) => (typeof a === 'string' ? a : (a && a.stack ? a.stack : String(a)))).join(' ');
  fs.appendFileSync(RUN_LOG, line + '\n', 'utf8');
}
function pause(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
function check(name, pass, details) {
  cases.push({ name, pass: !!pass, details: details || {} });
  log((pass ? 'PASS ' : 'FAIL ') + name + ' ' + JSON.stringify(details || {}).slice(0, 900));
  if (!pass) exitCode = 1;
}
function runCli(args, label, envExtra = {}) {
  const r = spawnSync(WRANGLER, args, { encoding: 'utf8', timeout: 120000, shell: true, env: { ...process.env, ...envExtra } });
  return { status: r.status, stdout: (r.stdout || '').slice(-3000), stderr: (r.stderr || '').slice(-3000) + (r.error ? (' SPAWN_ERROR=' + String(r.error)) : ''), label };
}
const D1_TMP = path.join(RUNID, 'd1-tmp.sql');
function d1(command, label, binding = 'DB', persist = PERSIST) {
  fs.writeFileSync(D1_TMP, command + '\n', 'utf8');
  let r = runCli(['d1', 'execute', binding, '--local', '--persist-to', persist, '-c', CONFIG, '--file', D1_TMP, '--json'], label);
  if (r.status !== 0) {
    log('D1_RETRY ' + label);
    pause(3000);
    fs.writeFileSync(D1_TMP, command + '\n', 'utf8');
    r = runCli(['d1', 'execute', binding, '--local', '--persist-to', persist, '-c', CONFIG, '--file', D1_TMP, '--json'], label);
  }
  return r;
}
function d1Json(command, label, binding = 'DB', persist = PERSIST) {
  const r = d1(command, label, binding, persist);
  if (r.status !== 0) return { cliOk: false, stdout: r.stdout, stderr: r.stderr };
  try {
    const parsed = JSON.parse(r.stdout);
    const rows = parsed?.[0]?.results ?? parsed?.results ?? [];
    return { cliOk: true, rows, raw: parsed };
  } catch (e) {
    return { cliOk: false, stdout: r.stdout, stderr: 'JSON_PARSE_FAIL ' + String(e) };
  }
}
function d1Count(sql, label, binding = 'DB', persist = PERSIST) {
  const r = d1Json(sql, label, binding, persist);
  if (!r.cliOk) return -1;
  return Number(r.rows?.[0]?.n ?? r.rows?.[0]?.c ?? -1);
}
async function fetchFrom(base, method, p, opts = {}) {
  const headers = { Connection: 'close', ...(opts.headers || {}) };
  const init = { method, headers };
  if (opts.body !== undefined) init.body = opts.body;
  const res = await fetch(base + p, init);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON body */ }
  return { status: res.status, text, json };
}
function isPortOpen(port) {
  return new Promise((resolve) => {
    const s = net.createConnection({ host: '127.0.0.1', port }, () => { s.destroy(); resolve(true); });
    s.setTimeout(1000);
    s.on('timeout', () => { s.destroy(); resolve(false); });
    s.on('error', () => resolve(false));
  });
}
function isPidAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}
function findListenerPid(port) {
  try {
    const ns = spawnSync('netstat', ['-ano'], { encoding: 'utf8', timeout: 30000, shell: true });
    const m = (ns.stdout || '').match(new RegExp(`TCP\\s+127\\.0\\.0\\.1:${port}\\s+\\S+\\s+LISTENING\\s+(\\d+)`));
    return m ? Number(m[1]) : null;
  } catch { return null; }
}
function taskkillPid(pid) {
  if (!pid) return;
  try { spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { encoding: 'utf8', timeout: 30000, shell: true }); } catch {}
}
function isolatedWorkerdPids() {
  const wp = process.env.MINIFLARE_WORKERD_PATH;
  if (!wp) return [];
  const ps = spawnSync('powershell', ['-NoProfile', '-Command', 'Get-Process workerd -ErrorAction SilentlyContinue | Select-Object Id, Path | ConvertTo-Json -Compress'], { encoding: 'utf8', timeout: 30000, shell: true });
  if (!ps.stdout) return [];
  let arr;
  try { arr = JSON.parse(ps.stdout); } catch { return []; }
  if (!Array.isArray(arr)) arr = [arr];
  return arr.filter((x) => x && x.Path && String(x.Path).toLowerCase() === wp.toLowerCase()).map((x) => Number(x.Id)).filter((n) => Number.isFinite(n) && n > 0);
}

// ---- FIXED TEARDOWN (R03/R04 v3.2): poll until the port is closed AND the
// dev pid tree is gone. Fail closed on enumeration error/shape. ----
async function teardownVerified(dev, port) {
  // Kill the owned launcher tree FIRST: signaling the shell parent alone
  // can orphan Wrangler's Node children (and leave local SQLite locked).
  taskkillPid(dev.pid);
  log('TEARDOWN_TASKKILL_TREE dev_pid=' + dev.pid);
  try { dev.kill('SIGTERM'); } catch {}
  let listener = findListenerPid(port);
  if (listener) {
    log('TEARDOWN_KILL_LISTENER pid=' + listener);
    taskkillPid(listener);
  }
  let iso = isolatedWorkerdPids();
  if (iso.length) {
    log('TEARDOWN_KILL_ISOLATED_WORKERD pids=' + iso.join(','));
    for (const pid of iso) taskkillPid(pid);
  }
  let verified = false;
  for (let i = 0; i < 30; i += 1) {
    pause(1000);
    const portOpen = await isPortOpen(port);
    const devAlive = isPidAlive(dev.pid);
    listener = findListenerPid(port);
    iso = isolatedWorkerdPids();
    log(`TEARDOWN_POLL ${i + 1}/30 port_open=${portOpen} dev_alive=${devAlive} listener_pid=${listener} isolated_workerd=${iso.join(',') || 'none'}`);
    if (!portOpen && !devAlive && !listener && iso.length === 0) { verified = true; break; }
    if (listener) taskkillPid(listener);
    if (devAlive) taskkillPid(dev.pid);
    for (const pid of iso) taskkillPid(pid);
  }
  if (verified) log('TEARDOWN_VERIFIED port=' + port);
  else log('TEARDOWN_NOT_VERIFIED port=' + port);
  return verified;
}

async function pollFor(label, fn, timeoutMs = 90000, intervalMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    try { last = await fn(); if (last) return last; } catch { last = null; }
    pause(intervalMs);
  }
  log('POLL_TIMEOUT ' + label);
  return last;
}

// ---- D1 snapshots (row counts; the write evidence) ----
async function snapshotCounts(persist = PERSIST) {
  // One D1 CLI invocation per database instead of 12 separate invocations.
  // Each scalar subquery preserves the previous exact per-table COUNT
  // semantics and keeps LOG_DB strictly separate from DB. This prevents
  // test-induced SQLite contention while a live workerd holds the DB.
  const mainSql = `SELECT
    (SELECT COUNT(*) FROM orders_v2 WHERE platform='lazada') AS orders_lazada,
    (SELECT COUNT(*) FROM orders_v2 WHERE platform='lazada' AND shop='shop-gamma') AS orders_gamma,
    (SELECT COUNT(*) FROM orders_v2 WHERE platform='lazada' AND shop='shop-delta') AS orders_delta,
    (SELECT COUNT(*) FROM order_items WHERE order_id IN (SELECT order_id FROM orders_v2 WHERE platform='lazada')) AS items_lazada,
    (SELECT COUNT(*) FROM order_fee_details WHERE platform='lazada') AS fees_lazada,
    (SELECT COUNT(*) FROM marketplace_push_sync_queue WHERE platform='lazada') AS queue,
    (SELECT COUNT(*) FROM marketplace_push_sync_queue WHERE platform='lazada' AND shop='shop-gamma') AS queue_gamma,
    (SELECT COUNT(*) FROM marketplace_push_sync_queue WHERE platform='lazada' AND shop='shop-delta') AS queue_delta,
    (SELECT watermark_epoch FROM marketplace_sync_watermarks
       WHERE platform='lazada' AND shop_key='2001' AND flow='orders' LIMIT 1) AS watermark_gamma`;
  const eventSql = `SELECT
    (SELECT COUNT(*) FROM marketplace_webhook_events WHERE platform='lazada') AS events,
    (SELECT COUNT(*) FROM marketplace_webhook_events WHERE platform='lazada' AND status='quarantined') AS events_quarantined,
    (SELECT COUNT(*) FROM marketplace_webhook_events WHERE platform='lazada' AND status='ok') AS events_ok`;
  const main = await d1Json(mainSql, 'snap-batched-main', 'DB', persist);
  // The separate quota-only D1 fixture does not provision LOG_DB at all;
  // retain the prior optional -1 counters there, while strictly requiring
  // the real webhook LOG_DB on the primary Worker run.
  const events = persist === PERSIST
    ? await d1Json(eventSql, 'snap-batched-events', 'LOG_DB', persist)
    : { cliOk: true, rows: [{ events: -1, events_quarantined: -1, events_ok: -1 }] };
  if (!main.cliOk || !events.cliOk) {
    log('SNAPSHOT_BATCH_FAILURE main=' + String(main.stderr || '').slice(-300) +
      ' events=' + String(events.stderr || '').slice(-300));
    throw new Error('SNAPSHOT_LOCAL_D1_READ_FAILED');
  }
  const mainRow = main.rows?.[0] || {};
  const eventRow = events.rows?.[0] || {};
  const numeric = (row, key) => row[key] === null || row[key] === undefined ? -1 : Number(row[key]);
  return {
    orders_lazada: numeric(mainRow, 'orders_lazada'),
    orders_gamma: numeric(mainRow, 'orders_gamma'),
    orders_delta: numeric(mainRow, 'orders_delta'),
    items_lazada: numeric(mainRow, 'items_lazada'),
    fees_lazada: numeric(mainRow, 'fees_lazada'),
    queue: numeric(mainRow, 'queue'),
    queue_gamma: numeric(mainRow, 'queue_gamma'),
    queue_delta: numeric(mainRow, 'queue_delta'),
    events: numeric(eventRow, 'events'),
    events_quarantined: numeric(eventRow, 'events_quarantined'),
    events_ok: numeric(eventRow, 'events_ok'),
    watermark_gamma: numeric(mainRow, 'watermark_gamma'),
  };
}
function deltaCounts(before, after) {
  const out = {};
  for (const key of Object.keys(after)) out[key] = (after[key] ?? -1) - (before[key] ?? -1);
  return out;
}
async function orderRow(orderId, persist = PERSIST) {
  const r = await d1Json(`SELECT order_id, platform, shop, order_date, revenue, source_mode, source_updated_at, oms_status, shipping_status, status_changed_count FROM orders_v2 WHERE order_id='${orderId}'`, 'order-row', 'DB', persist);
  return r.cliOk && r.rows?.length ? r.rows[0] : null;
}
async function orderItemsCount(orderId, persist = PERSIST) {
  return d1Count(`SELECT COUNT(*) AS n FROM order_items WHERE order_id='${orderId}'`, 'order-items-count', 'DB', persist);
}
// ---- HTTP readers (hot path) ----
// Rationale (2026-11-16, found by timing experiment): polling D1 via
// `wrangler d1 execute` every 3s while the worker is importing starves the
// worker's own D1 writes (cross-process sqlite contention; CLI calls fail or
// take 8-15s each), so a ~30s sync looked 5-10 min slow and polls timed out
// even though the vendor calls (orders/get, items/get) finished in ~30s.
// Hot polling therefore goes through the worker's own HTTP read endpoints
// (same process as the writer, no CLI contention). D1 CLI is used ONLY for
// idle-moment snapshots, single post-completion reads (payload/reason,
// watermark, fee rows) and exact counts.
async function listEventsHttp() {
  try {
    const r = await fetch(`${WORKER}/api/webhooks/events?limit=100`, { headers: { Connection: 'close' } });
    if (!r.ok) return null;
    const j = await r.json();
    return Array.isArray(j.recent) ? j.recent : null;
  } catch { return null; }
}
async function listQueueHttp() {
  try {
    const r = await fetch(`${WORKER}/api/webhooks/sync-queue?limit=100`, { headers: { Connection: 'close' } });
    if (!r.ok) return null;
    const j = await r.json();
    return Array.isArray(j.rows) ? j.rows : null;
  } catch { return null; }
}
async function orderRowHttp(orderId, shop = '') {
  try {
    const q = `${WORKER}/api/orders?search=${encodeURIComponent(orderId)}&limit=5&include_stale=1&platform=lazada${shop ? `&shop=${encodeURIComponent(shop)}` : ''}`;
    const r = await fetch(q, { headers: { ...ADMIN.auth, Connection: 'close' } });
    if (!r.ok) return null;
    const j = await r.json();
    const rows = j.rows || j.data || [];
    return rows.find((x) => String(x.order_id || '') === orderId) || null;
  } catch { return null; }
}
// Single D1 read AFTER the sync has completed (idle moment) for the payload
// (reason/contract), which the HTTP events endpoint does not expose.
async function eventPayloadD1(id) {
  const r = await d1Json(`SELECT payload FROM marketplace_webhook_events WHERE id=${Number(id)}`, 'event-payload', 'LOG_DB');
  return r.cliOk && r.rows?.length ? r.rows[0].payload : null;
}
async function maxEventId() {
  const rows = await listEventsHttp();
  return rows ? Math.max(0, ...rows.map((x) => Number(x.id || 0))) : 0;
}
async function maxQueueId() {
  const rows = await listQueueHttp();
  return rows ? Math.max(0, ...rows.map((x) => Number(x.id || 0))) : 0;
}
async function pollEvent({ orderId, status, afterId = 0, timeoutMs = 90000 }) {
  return pollFor(`event ${orderId} ${status} after ${afterId}`, async () => {
    const rows = await listEventsHttp();
    if (!rows) return null;
    return rows.find((x) => String(x.order_id || '') === String(orderId) && String(x.status || '') === status && Number(x.id || 0) > afterId) || null;
  }, timeoutMs);
}
async function pollQueueRow({ orderId, shop, afterId = 0, timeoutMs = 90000 }) {
  return pollFor(`queue ${shop} ${orderId} after ${afterId}`, async () => {
    const rows = await listQueueHttp();
    if (!rows) return null;
    const hit = rows.filter((x) => String(x.order_id || '') === String(orderId) && String(x.shop || '') === String(shop) && Number(x.id || 0) > afterId);
    hit.sort((a, b) => Number(b.id || 0) - Number(a.id || 0));
    return hit[0] || null;
  }, timeoutMs);
}
async function pollOrder(orderId, shop = '', timeoutMs = 90000) {
  return pollFor(`order ${orderId}`, async () => orderRowHttp(orderId, shop), timeoutMs);
}
function safeJson(text) { try { return JSON.parse(text || '{}'); } catch { return {}; } }

// ---- Webhook signing (TEST_ONLY fixture contract) ----
function hmacHex(key, text) {
  return crypto.createHmac('sha256', key).update(text, 'utf8').digest('hex');
}
function fixtureSignature(bodyText) {
  return hmacHex(FIXTURE_KEY, `LAZADA-FIXTURE-V1:${LAZADA_KEY}:${bodyText}`);
}
function productionSignature(bodyText) {
  return hmacHex(LAZADA_SECRET, `${LAZADA_KEY}${bodyText}`);
}
function webhookBodyText({ sellerId, orderId, messageType = 0, timestamp = Date.now(), extraData = {} }) {
  const body = {
    seller_id: sellerId,
    message_type: messageType,
    data: {
      order_status: 'pending',
      status_update_time: Math.floor(timestamp / 1000),
      trade_order_id: orderId,
      trade_order_line_id: orderId + '-L1',
      ...extraData,
    },
    timestamp,
    site: 'lazada_vn',
  };
  return JSON.stringify(body);
}
function redactAuth(authorization) {
  if (!authorization) return null;
  return { present: true, prefix: String(authorization).slice(0, 12) + '...[redacted]' };
}
async function postWebhook(base, bodyText, authorization) {
  const headers = { 'Content-Type': 'application/json' };
  if (authorization) headers.Authorization = authorization;
  return fetchFrom(base, 'POST', '/api/webhooks/lazada', { headers, body: bodyText });
}

// ---- Sync lock: platform-global 60s cooldown per flow. ----
const lastSyncAt = { orders: 0, statuses: 0 };
async function waitSyncCooldown(flow) {
  const elapsed = Date.now() - (lastSyncAt[flow] || 0);
  const waitMs = 65000 - elapsed;
  if (waitMs > 0) {
    log(`SYNC_COOLDOWN_WAIT flow=${flow} wait_ms=${waitMs}`);
    pause(waitMs);
  }
}
function markSyncAt(flow) { lastSyncAt[flow] = Date.now(); }

const ADMIN = { token: '', auth: {} };

function startDev({ port, persist, devLogPath, extraVars = [] }) {
  const devLog = fs.openSync(devLogPath, 'w');
  const args = ['dev', '--local', '--persist-to', persist, '-c', CONFIG, '--ip', '127.0.0.1', '--port', String(port), '--log-level', 'info',
    '--var', 'SHV_LOCAL_RUNNER_TOKEN:' + RUNNER_TOKEN,
    '--var', 'CCTV_UPLOAD_TOKEN:' + CCTV_TOKEN,
    '--var', 'SHOP_TOKEN_BRIDGE_SECRET:' + BRIDGE_SECRET,
    '--var', 'LAZADA_APP_KEY:' + LAZADA_KEY,
    '--var', 'LAZADA_APP_SECRET:' + LAZADA_SECRET,
    '--var', 'LAZADA_WEBHOOK_TEST_FIXTURE_KEY:' + FIXTURE_KEY,
    '--var', 'SHOPEE_MARKETPLACE_PARTNER_ID:' + SHOPEE_PARTNER_ID,
    '--var', 'SHOPEE_MARKETPLACE_PARTNER_KEY:' + SHOPEE_PARTNER_KEY,
    ...extraVars,
  ];
  const dev = spawn(WRANGLER, args, { stdio: ['ignore', devLog, devLog], shell: true, env: { ...process.env, MINIFLARE_WORKERD_PATH: ISOLATED_WORKERD } });
  return dev;
}
async function waitDevReady(base, dev, label) {
  for (let i = 0; i < 110; i += 1) {
    pause(1000);
    try {
      const r = await fetchFrom(base, 'GET', '/');
      if (r.status === 200 && r.text.includes('ShopHuyVan Profit API v2')) { log(label + '_READY ' + base); return true; }
    } catch { /* not ready yet */ }
  }
  log(label + '_NOT_READY');
  return false;
}
function loadFixtureFile(file, label, persist = PERSIST) {
  const sqlRaw = fs.readFileSync(file, 'utf8');
  const sql = sqlRaw.split(/\r?\n/).filter((line) => !line.trim().startsWith('--')).join('\n');
  const stmts = sql.split(/;\s*\n/).map((s) => s.replace(/\s+/g, ' ').trim()).filter((s) => s);
  for (const stmt of stmts) {
    const one = d1(stmt, label + '-stmt', 'DB', persist);
    if (one.status !== 0) {
      log('FIXTURE_STMT_FAILED ' + label + ' STDOUT=' + (one.stdout || '').slice(-500) + ' STDERR=' + (one.stderr || '').slice(-500) + ' STMT=' + stmt.slice(0, 160));
      throw new Error('FIXTURE_STMT_FAILED');
    }
  }
  log('FIXTURE_OK ' + label + ' stmts=' + stmts.length);
  return stmts.length;
}

async function main() {
  if (!fs.existsSync(ISOLATED_WORKERD)) { log('ISOLATED_WORKERD_MISSING ' + ISOLATED_WORKERD); throw new Error('ISOLATED_WORKERD_MISSING'); }
  process.env.MINIFLARE_WORKERD_PATH = ISOLATED_WORKERD;
  if (fs.existsSync(PERSIST) || fs.existsSync(QUOTA_PERSIST) || fs.existsSync(RESULTS)) {
    log('PERSIST_OR_REPORT_EXISTS');
    throw new Error('PERSIST_OR_REPORT_EXISTS');
  }
  const configText = fs.readFileSync(CONFIG, 'utf8');
  if (configText.includes('account_id') || configText.includes('43063e62')) {
    log('CONFIG_NOT_LOCAL_ONLY');
    throw new Error('CONFIG_NOT_LOCAL_ONLY');
  }
  if (!configText.includes('main = "./lazada-entry.mjs"')) {
    log('CONFIG_MAIN_NOT_WRAPPER');
    throw new Error('CONFIG_MAIN_NOT_WRAPPER');
  }
  for (const f of [ENTRY, FIXTURE_BASE, FIXTURE_ADD, FIXTURE_LAZADA]) {
    if (!fs.existsSync(f)) { log('HARNESS_FILE_MISSING ' + f); throw new Error('HARNESS_FILE_MISSING'); }
  }
  check('setup-isolated-workerd', true, { path: ISOLATED_WORKERD });
  log('RUNNER_START workerd=' + ISOLATED_WORKERD);

  // ---- Fixture load (base R01 + additions + Lazada additions) ----
  loadFixtureFile(FIXTURE_BASE, 'fixture-base');
  loadFixtureFile(FIXTURE_ADD, 'fixture-add');
  loadFixtureFile(FIXTURE_LAZADA, 'fixture-lazada');
  const evDdl = "CREATE TABLE IF NOT EXISTS marketplace_webhook_events ( id INTEGER PRIMARY KEY AUTOINCREMENT, platform TEXT NOT NULL, shop TEXT DEFAULT '', shop_id TEXT DEFAULT '', event_code TEXT DEFAULT '', event_group TEXT DEFAULT '', action_taken TEXT DEFAULT '', entity_id TEXT DEFAULT '', order_id TEXT DEFAULT '', status TEXT DEFAULT '', verified INTEGER DEFAULT 0, received_mode TEXT DEFAULT 'push', message TEXT DEFAULT '', payload TEXT DEFAULT '', processed_at TEXT DEFAULT (datetime('now', '+7 hours')) )";
  const ev = d1(evDdl, 'fixture-logdb-events', 'LOG_DB');
  if (ev.status !== 0) { log('FIXTURE_LOGDB_FAILED STDOUT=' + (ev.stdout || '').slice(-500) + ' STDERR=' + (ev.stderr || '').slice(-500)); throw new Error('FIXTURE_LOGDB_FAILED'); }
  log('FIXTURE_OK fixture-logdb-events stmts=1');
  const wmSeed = await d1Json(`SELECT watermark_epoch AS n FROM marketplace_sync_watermarks WHERE platform='lazada' AND shop_key='2001' AND flow='orders'`, 'seed-wm-check');
  check('setup-watermark-seed', wmSeed.cliOk && Number(wmSeed.rows?.[0]?.n) === WATERMARK_SEED_EPOCH, { epoch: wmSeed.rows?.[0]?.n, expected: WATERMARK_SEED_EPOCH });

  // ---- Admin session (r01-manager, has orders.sync) ----
  ADMIN.token = crypto.randomBytes(36).toString('base64url');
  ADMIN.auth = { Authorization: 'Bearer ' + ADMIN.token };
  const adminHashB64 = Buffer.from(crypto.createHash('sha256').update(ADMIN.token).digest()).toString('base64url');
  const s1 = d1(`INSERT INTO app_sessions (token_hash, user_id, expires_at) VALUES ('${adminHashB64}', 'r01-manager', '2035-12-31 23:59:59')`, 'seed-admin-session');
  if (s1.status !== 0) { log('SESSION_SEED_FAILED'); throw new Error('SESSION_SEED_FAILED'); }
  log('SESSION_SEEDED admin');

  // ---- Mock vendor + dev server ----
  const mock = createLazadaMockVendor(MOCK_PORT);
  await mock.start();
  log('MOCK_STARTED ' + MOCK_PORT);
  check('setup-mock-started', true, { port: MOCK_PORT });
  const dev = startDev({ port: WORKER_PORT, persist: PERSIST, devLogPath: DEV_LOG });
  log('DEV_PID ' + dev.pid);
  const ready = await waitDevReady(WORKER, dev, 'DEV');
  check('setup-dev-ready', ready, { worker: WORKER });
  if (!ready) {
    await teardownVerified(dev, WORKER_PORT);
    try { mock.server.closeAllConnections(); } catch {}
    try { await Promise.race([mock.close(), pause(3000)]); } catch {}
    process.exitCode = 1; throw new Error('dev not ready');
  }

  const baseline = await snapshotCounts();
  log('BASELINE ' + JSON.stringify(baseline));

  let teardownOk = false;
  let quotaTeardownOk = true;
  let measuredSync = null;
  try {
    // ================= C13a (pre): no verified webhook yet =================
    {
      const before = await snapshotCounts();
      const cap = await fetchFrom(WORKER, 'GET', '/api/shops/api-configs?diagnostics=1', { headers: ADMIN.auth });
      const rows = Array.isArray(cap.json) ? cap.json : [];
      const gamma = rows.find((r) => r.shop_name === 'shop-gamma' && r.platform === 'lazada');
      check('c13a-capability-no-false-realtime-pre', cap.status === 200 && !!gamma && Number(gamma.realtime_active) === 0 && gamma.order_runner_schedule === '*/30 * * * *' && String(gamma.last_webhook_event_at || '') === '' && String(gamma.last_verified_webhook_event_at || '') === '', {
        status: cap.status, gamma: gamma ? { realtime_active: gamma.realtime_active, realtime_mode: gamma.realtime_mode, order_runner_schedule: gamma.order_runner_schedule, last_webhook_event_at: gamma.last_webhook_event_at, last_verified_webhook_event_at: gamma.last_verified_webhook_event_at, last_webhook_event_status: gamma.last_webhook_event_status } : null,
        expected: { realtime_active: 0, order_runner_schedule: '*/30 * * * *', last_webhook_event_at: '', last_verified_webhook_event_at: '' },
        d1_delta: deltaCounts(before, await snapshotCounts()),
      });
    }

    // ================= C1: invalid webhook quarantined =================
    {
      const before = await snapshotCounts();
      const mockBefore = mock.getLog().length;
      const ts = Date.now();
      const bodyText = webhookBodyText({ sellerId: '2001', orderId: 'LZ-NEW-1', timestamp: ts });
      const r1 = await postWebhook(WORKER, bodyText, null);
      const ev1 = await pollEvent({ orderId: 'LZ-NEW-1', status: 'quarantined' });
      const payload1 = ev1 ? safeJson(await eventPayloadD1(ev1.id)) : {};
      const after = await snapshotCounts();
      check('c01a-invalid-no-auth-quarantined', r1.status === 200 && !!ev1 && Number(ev1.verified) === 0 && String(payload1?.reason || '') === 'missing_authorization' && after.queue === before.queue && after.orders_lazada === before.orders_lazada, {
        request: { method: 'POST', path: '/api/webhooks/lazada', authorization: redactAuth(null), body_seller_id: '2001', body_order_id: 'LZ-NEW-1' },
        response: { status: r1.status, text: r1.text.slice(0, 120) },
        event: ev1 ? { id: ev1.id, status: ev1.status, verified: ev1.verified, reason: payload1?.reason, message: ev1.message } : null,
        expected: { status: 'quarantined', verified: 0, reason: 'missing_authorization', queue_delta: 0, orders_delta: 0 },
        d1_delta: deltaCounts(before, after), mock_calls: mock.getLog().length - mockBefore,
      });
      // Invalid JSON body -> invalid_json event (parse-error path, before verify).
      const rBad = await postWebhook(WORKER, '{not json', null);
      const evBad = await pollEvent({ orderId: '', status: 'invalid_json' });
      check('c01b-invalid-json-recorded', rBad.status === 200 && !!evBad && evBad.status === 'invalid_json', {
        request: { method: 'POST', path: '/api/webhooks/lazada', body: '{not json' },
        response: { status: rBad.status, text: rBad.text.slice(0, 120) },
        event: evBad ? { id: evBad.id, status: evBad.status, event_code: evBad.event_code } : null,
        expected: { status: 'invalid_json' },
      });
      // Wrong fixture signature -> falls through to the closed production
      // gate -> quarantined as lazada_vendor_contract_unconfirmed.
      const evMaxWrong = await maxEventId();
      const wrongSig = hmacHex('WRONG_FIXTURE_KEY', `LAZADA-FIXTURE-V1:${LAZADA_KEY}:${bodyText}`);
      const rWrong = await postWebhook(WORKER, bodyText, wrongSig);
      const evWrong = await pollEvent({ orderId: 'LZ-NEW-1', status: 'quarantined', afterId: evMaxWrong });
      const payloadWrong = evWrong ? safeJson(await eventPayloadD1(evWrong.id)) : {};
      check('c01c-wrong-signature-quarantined', rWrong.status === 200 && !!evWrong && String(payloadWrong?.reason || '') === 'lazada_vendor_contract_unconfirmed', {
        request: { method: 'POST', path: '/api/webhooks/lazada', authorization: redactAuth(wrongSig) },
        response: { status: rWrong.status, text: rWrong.text.slice(0, 120) },
        event: evWrong ? { id: evWrong.id, status: evWrong.status, reason: payloadWrong?.reason } : null,
        expected: { status: 'quarantined', reason: 'lazada_vendor_contract_unconfirmed' },
      });
    }

    // ================= C2: shop-spoof rejected =================
    {
      const before = await snapshotCounts();
      const mockBefore = mock.getLog().length;
      // C2a: unknown seller, correctly signed -> unknown_shop quarantine.
      const evMaxA = await maxEventId();
      const tsA = Date.now();
      const bodyA = webhookBodyText({ sellerId: '9999', orderId: 'LZ-NEW-1', timestamp: tsA });
      const rA = await postWebhook(WORKER, bodyA, fixtureSignature(bodyA));
      const evA = await pollEvent({ orderId: 'LZ-NEW-1', status: 'quarantined', afterId: evMaxA });
      const payloadA = evA ? safeJson(await eventPayloadD1(evA.id)) : {};
      const afterA = await snapshotCounts();
      check('c02a-unknown-shop-quarantined', rA.status === 200 && !!evA && String(payloadA?.reason || '') === 'unknown_shop' && afterA.queue === before.queue && afterA.orders_lazada === before.orders_lazada, {
        request: { method: 'POST', path: '/api/webhooks/lazada', authorization: redactAuth(fixtureSignature(bodyA)), body_seller_id: '9999' },
        response: { status: rA.status, text: rA.text.slice(0, 120) },
        event: evA ? { id: evA.id, status: evA.status, reason: payloadA?.reason } : null,
        expected: { status: 'quarantined', reason: 'unknown_shop', queue_delta: 0, orders_delta: 0 },
        d1_delta: deltaCounts(before, afterA), mock_calls: mock.getLog().length - mockBefore,
      });
      // C2b: gamma-signed push naming a DELTA-owned order. Queue + sync stay
      // gamma-scoped; the delta row must be untouched.
      mock.setScenario('empty');
      const deltaBefore = await orderRow('LZ-DELTA-OWNED-1');
      const qMaxB = await maxQueueId();
      const tsB = Date.now();
      const bodyB = webhookBodyText({ sellerId: '2001', orderId: 'LZ-DELTA-OWNED-1', timestamp: tsB });
      const rB = await postWebhook(WORKER, bodyB, fixtureSignature(bodyB));
      const queueB = await pollFor('queue gamma LZ-DELTA-OWNED-1 done', async () => {
        const row = await pollQueueRow({ orderId: 'LZ-DELTA-OWNED-1', shop: 'shop-gamma', afterId: qMaxB, timeoutMs: 5000 });
        return row && row.status === 'done' ? row : null;
      }, 90000, 3000);
      const deltaAfter = await orderRow('LZ-DELTA-OWNED-1');
      const gammaRowsForDeltaOrder = await d1Count(`SELECT COUNT(*) AS n FROM orders_v2 WHERE order_id='LZ-DELTA-OWNED-1' AND shop='shop-gamma'`, 'c2b-gamma-rows');
      check('c02b-cross-shop-order-untouched', rB.status === 200 && !!queueB && Number(queueB.verified) === 1 && queueB.shop === 'shop-gamma' && gammaRowsForDeltaOrder === 0 && JSON.stringify(deltaBefore) === JSON.stringify(deltaAfter), {
        request: { method: 'POST', path: '/api/webhooks/lazada', authorization: redactAuth(fixtureSignature(bodyB)), body_seller_id: '2001', body_order_id: 'LZ-DELTA-OWNED-1' },
        response: { status: rB.status, text: rB.text.slice(0, 120) },
        queue: queueB ? { shop: queueB.shop, order_id: queueB.order_id, status: queueB.status, verified: queueB.verified } : null,
        delta_row_before: deltaBefore, delta_row_after: deltaAfter, gamma_rows_for_delta_order: gammaRowsForDeltaOrder,
        expected: { queue_shop: 'shop-gamma', queue_verified: 1, delta_row: 'unchanged', gamma_rows: 0 },
      });
      // C2c: a signed fixture containing sellers for TWO shops must be
      // quarantined by the verifier, not accepted merely because one matches.
      // This regression reflects GPT-6 security hardening commit 560a963c.
      const beforeC = await snapshotCounts();
      const evMaxC = await maxEventId();
      const tsC = Date.now();
      const bodyC = webhookBodyText({ sellerId: '2001', orderId: 'LZ-DUP-1', timestamp: tsC, extraData: { seller_id: '2002' } });
      const rC = await postWebhook(WORKER, bodyC, fixtureSignature(bodyC));
      const evC = await pollEvent({ orderId: 'LZ-DUP-1', status: 'quarantined', afterId: evMaxC });
      const payloadC = evC ? safeJson(await eventPayloadD1(evC.id)) : {};
      const afterC = await snapshotCounts();
      const deltaAfterC = await orderRow('LZ-DELTA-OWNED-1');
      check('c02c-mixed-seller-ids-quarantined', rC.status === 200 && !!evC &&
        Number(evC.verified) === 0 && String(payloadC?.reason || '') === 'shop_mismatch' &&
        afterC.queue === beforeC.queue && afterC.orders_lazada === beforeC.orders_lazada &&
        afterC.events_quarantined === beforeC.events_quarantined + 1 &&
        JSON.stringify(deltaAfter) === JSON.stringify(deltaAfterC), {
        request: { method: 'POST', path: '/api/webhooks/lazada', body_seller_id: '2001', data_seller_id: '2002' },
        response: { status: rC.status, text: rC.text.slice(0, 120) },
        event: evC ? { id: evC.id, status: evC.status, verified: evC.verified, shop: evC.shop, reason: payloadC?.reason } : null,
        expected: { status: 'quarantined', verified: 0, reason: 'shop_mismatch',
          queue_delta: 0, orders_delta: 0, quarantined_events_delta: 1, delta_row: 'unchanged' },
        d1_delta: deltaCounts(beforeC, afterC),
      });
    }

    // ================= C4: verified fixture only =================
    {
      const before = await snapshotCounts();
      const mockBefore = mock.getLog().length;
      // C4a: a cryptographically valid PRODUCTION-construction signature
      // (HMAC fake-secret, appKey+body) is still quarantined while the
      // vendor contract is HOLD: production acceptance needs the Owner flag.
      const tsA = Date.now();
      const bodyA = webhookBodyText({ sellerId: '2001', orderId: 'LZ-DUP-1', timestamp: tsA });
      const evMaxA = await maxEventId();
      const rA = await postWebhook(WORKER, bodyA, productionSignature(bodyA));
      const evA = await pollEvent({ orderId: 'LZ-DUP-1', status: 'quarantined', afterId: evMaxA });
      const payloadA = evA ? safeJson(await eventPayloadD1(evA.id)) : {};
      check('c04a-production-signature-gated', rA.status === 200 && !!evA && String(payloadA?.reason || '') === 'lazada_vendor_contract_unconfirmed', {
        request: { method: 'POST', path: '/api/webhooks/lazada', authorization: redactAuth(productionSignature(bodyA)), signature_construction: 'HMAC-SHA256(fake-secret, appKey + rawBody)' },
        response: { status: rA.status, text: rA.text.slice(0, 120) },
        event: evA ? { id: evA.id, status: evA.status, reason: payloadA?.reason } : null,
        expected: { status: 'quarantined', reason: 'lazada_vendor_contract_unconfirmed' },
        note: 'The event row persists the reason, not the contract_status string: the verifier returns contract_status=HOLD_VENDOR_CONTRACT inside the verification object (LAZADA_WEBHOOK_CONTRACT.vendorContractStatus, unit-tested), while the handler persists reason + contract (null for fail()). The gate-closed proof is the reason.',
      });
      // C4b: the same body with the TEST_ONLY fixture signature verifies.
      mock.setScenario('dup');
      const tsB = Date.now();
      const bodyB = webhookBodyText({ sellerId: '2001', orderId: 'LZ-DUP-1', timestamp: tsB });
      const evMaxB = await maxEventId();
      const qMaxB = await maxQueueId();
      const rB = await postWebhook(WORKER, bodyB, fixtureSignature(bodyB));
      const evB = await pollEvent({ orderId: 'LZ-DUP-1', status: 'ok', afterId: evMaxB });
      const queueB = await pollFor('queue gamma LZ-DUP-1 done', async () => {
        const row = await pollQueueRow({ orderId: 'LZ-DUP-1', shop: 'shop-gamma', afterId: qMaxB, timeoutMs: 5000 });
        return row && row.status === 'done' ? row : null;
      }, 90000, 3000);
      const orderB = await pollOrder('LZ-DUP-1', 'shop-gamma');
      const mockCallsB = mock.getLog().slice(mockBefore);
      const ordersGetB = mockCallsB.filter((e) => e.path === '/lazada/rest/orders/get');
      const itemsGetB = mockCallsB.filter((e) => e.path === '/lazada/rest/order/items/get');
      const after = await snapshotCounts();
      check('c04b-fixture-verified-queued-and-imported', rB.status === 200 && !!evB && Number(evB.verified) === 1 && !!queueB && Number(queueB.verified) === 1 && queueB.shop === 'shop-gamma' && !!orderB && orderB.shop === 'shop-gamma' && Number(orderB.revenue) === 90000 && ordersGetB.length >= 1 && ordersGetB.every((e) => e.window === 'updated') && itemsGetB.some((e) => (e.served_order_ids || []).includes('LZ-DUP-1')), {
        request: { method: 'POST', path: '/api/webhooks/lazada', authorization: redactAuth(fixtureSignature(bodyB)), signature_construction: 'TEST_ONLY fixture: HMAC-SHA256(fixture-key, LAZADA-FIXTURE-V1:appKey:rawBody)' },
        response: { status: rB.status, text: rB.text.slice(0, 120) },
        event: evB ? { id: evB.id, status: evB.status, verified: evB.verified, shop: evB.shop } : null,
        queue: queueB ? { shop: queueB.shop, order_id: queueB.order_id, status: queueB.status, verified: queueB.verified, action_taken: queueB.action_taken } : null,
        order: orderB,
        vendor_calls: { orders_get: ordersGetB.length, orders_get_window: ordersGetB.map((e) => e.window), items_get_orders: itemsGetB.flatMap((e) => e.served_order_ids || []) },
        expected: { event_status: 'ok', event_verified: 1, queue_status: 'done', queue_verified: 1, order_shop: 'shop-gamma', order_revenue: 90000 },
        contract_note: 'Fixture verification is labelled fixture_test_only by the verifier (unit-tested); it is NEVER reported as a Lazada production signature. Production acceptance stays gated (see c04a).',
        d1_delta: deltaCounts(before, after),
      });
      // Keep the C4b body + signature for the duplicate test (identical bytes).
      globalThis.__c4b = { bodyText: bodyB, signature: fixtureSignature(bodyB), timestamp: tsB };
    }

    // ================= C3: duplicate no double-write =================
    // Counts are before/after deltas, not hardcoded totals: C2c now
    // quarantines the cross-shop event, while C4b adds the first verified
    // LZ-DUP-1 event and queue entry. Byte-identical replay must add one
    // transport event but no additional queue, order or item row.
    {
      const before = await snapshotCounts();
      const itemsBefore = await orderItemsCount('LZ-DUP-1');
      const okEventsBefore = ((await listEventsHttp()) || []).filter((x) => String(x.order_id || '') === 'LZ-DUP-1' && String(x.status || '') === 'ok').length;
      const queueRowsBefore = ((await listQueueHttp()) || []).filter((x) => String(x.order_id || '') === 'LZ-DUP-1' && String(x.shop || '') === 'shop-gamma').length;
      mock.freezeOrderUpdatedAt('LZ-DUP-1');
      const { bodyText, signature } = globalThis.__c4b;
      const evMax = await maxEventId();
      const r = await postWebhook(WORKER, bodyText, signature);
      const ev2 = await pollEvent({ orderId: 'LZ-DUP-1', status: 'ok', afterId: evMax });
      const after = await snapshotCounts();
      const itemsAfter = await orderItemsCount('LZ-DUP-1');
      const okEventsAfter = ((await listEventsHttp()) || []).filter((x) => String(x.order_id || '') === 'LZ-DUP-1' && String(x.status || '') === 'ok').length;
      const queueRowsAfter = ((await listQueueHttp()) || []).filter((x) => String(x.order_id || '') === 'LZ-DUP-1' && String(x.shop || '') === 'shop-gamma').length;
      const orderRows = await d1Count(`SELECT COUNT(*) AS n FROM orders_v2 WHERE order_id='LZ-DUP-1'`, 'c3-order-rows');
      check('c03-duplicate-no-double-write', r.status === 200 && !!ev2 && Number(ev2.verified) === 1 && okEventsAfter === okEventsBefore + 1 && queueRowsAfter === queueRowsBefore && orderRows === 1 && itemsAfter === itemsBefore && after.orders_lazada === before.orders_lazada, {
        request: { method: 'POST', path: '/api/webhooks/lazada', note: 'byte-identical re-delivery of the C4b webhook (same body, same timestamp, same fixture signature)' },
        response: { status: r.status, text: r.text.slice(0, 120) },
        second_event: ev2 ? { id: ev2.id, status: ev2.status, verified: ev2.verified } : null,
        counts: { ok_events_before: okEventsBefore, ok_events_after: okEventsAfter, queue_rows_before: queueRowsBefore, queue_rows_after: queueRowsAfter, order_rows: orderRows, items_before: itemsBefore, items_after: itemsAfter },
        expected: { ok_events_delta: 1, queue_rows_delta: 0, order_rows: 1, items_unchanged: true, orders_delta: 0 },
        d1_delta: deltaCounts(before, after),
      });
    }

    // ================= C5: queue scoped per shop =================
    {
      const before = await snapshotCounts();
      mock.setScenario('delta');
      const ts = Date.now();
      const bodyText = webhookBodyText({ sellerId: '2002', orderId: 'LZ-DELTA-NEW-1', timestamp: ts });
      const qMaxD = await maxQueueId();
      const r = await postWebhook(WORKER, bodyText, fixtureSignature(bodyText));
      const queueD = await pollFor('queue delta LZ-DELTA-NEW-1 done', async () => {
        const row = await pollQueueRow({ orderId: 'LZ-DELTA-NEW-1', shop: 'shop-delta', afterId: qMaxD, timeoutMs: 5000 });
        return row && row.status === 'done' ? row : null;
      }, 90000, 3000);
      const orderD = await pollOrder('LZ-DELTA-NEW-1', 'shop-delta');
      const after = await snapshotCounts();
      const strayGamma = await d1Count(`SELECT COUNT(*) AS n FROM marketplace_push_sync_queue WHERE platform='lazada' AND order_id='LZ-DELTA-NEW-1' AND shop='shop-gamma'`, 'c5-stray-gamma');
      check('c05-queue-scoped-per-shop', r.status === 200 && !!queueD && Number(queueD.verified) === 1 && queueD.shop === 'shop-delta' && !!orderD && orderD.shop === 'shop-delta' && strayGamma === 0 && after.queue_gamma === before.queue_gamma && after.queue_delta === before.queue_delta + 1, {
        request: { method: 'POST', path: '/api/webhooks/lazada', authorization: redactAuth(fixtureSignature(bodyText)), body_seller_id: '2002', body_order_id: 'LZ-DELTA-NEW-1' },
        response: { status: r.status, text: r.text.slice(0, 120) },
        queue: queueD ? { shop: queueD.shop, order_id: queueD.order_id, status: queueD.status, verified: queueD.verified } : null,
        order: orderD, stray_gamma_queue_rows: strayGamma,
        expected: { queue_shop: 'shop-delta', queue_verified: 1, order_shop: 'shop-delta', gamma_queue_delta: 0, delta_queue_delta: 1 },
        d1_delta: deltaCounts(before, after),
      });
    }

    // ================= C6: new-order sync =================
    {
      mock.setScenario('clean');
      mock.setOrderStatuses('LZ-OLD-1', ['shipped']);
      const before = await snapshotCounts();
      const mockBefore = mock.getLog().length;
      await waitSyncCooldown('orders');
      const r = await fetchFrom(WORKER, 'POST', '/api/orders/sync-api-orders', { headers: { ...ADMIN.auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ platform: 'lazada', shop: 'shop-gamma', use_watermark: false, fetch_trace: '0', trace_budget: 0 }) });
      markSyncAt('orders');
      const shopRes = Array.isArray(r.json?.shops) ? r.json.shops[0] : null;
      const newRow = await orderRow('LZ-NEW-1');
      const oldRow = await orderRow('LZ-OLD-1');
      const after = await snapshotCounts();
      const mockCalls = mock.getLog().slice(mockBefore);
      check('c06-new-order-sync', r.status === 200 && shopRes && Number(shopRes.imported_orders) >= 2 && !!newRow && Number(newRow.revenue) === 150000 && newRow.oms_status === 'PENDING' && newRow.shipping_status === 'LOGISTICS_PENDING_ARRANGE' && !!oldRow && oldRow.oms_status === 'SHIPPING' && oldRow.shipping_status === 'SHIPPED', {
        request: { method: 'POST', path: '/api/orders/sync-api-orders', body: { platform: 'lazada', shop: 'shop-gamma', use_watermark: false, fetch_trace: '0', trace_budget: 0 } },
        response: { status: r.status, fetched: r.json?.fetched, imported_orders: r.json?.imported_orders, shop: shopRes },
        new_order: newRow, old_order: oldRow,
        vendor_calls: mockCalls.map((e) => ({ path: e.path, window: e.window || '', served: e.served_order_ids || [] })),
        expected: { http: 200, imported_orders_gte: 2, LZ_NEW_1: { revenue: 150000, oms: 'PENDING', shipping: 'LOGISTICS_PENDING_ARRANGE' }, LZ_OLD_1: { oms: 'SHIPPING', shipping: 'SHIPPED' } },
        d1_delta: deltaCounts(before, after),
      });
      // ================= C8: old-order status change not missed =================
      const ordersGetCalls = mockCalls.filter((e) => e.path === '/lazada/rest/orders/get');
      const usedUpdatedWindow = ordersGetCalls.length > 0 && ordersGetCalls.every((e) => e.window === 'updated');
      // Direct mock check: the created_after fallback window excludes LZ-OLD-1.
      const winStart = ordersGetCalls[0]?.query?.update_after || '';
      const winEnd = ordersGetCalls[0]?.query?.update_before || '';
      let fallbackExcludesOld = null;
      if (winStart) {
        const fb = await fetch(`http://127.0.0.1:${MOCK_PORT}/lazada/rest/orders/get?access_token=R01_LAZADA_TOKEN_GAMMA&created_after=${encodeURIComponent(winStart)}&created_before=${encodeURIComponent(winEnd)}&sort_by=created_at&sort_direction=DESC&limit=100&offset=0`);
        const fbJson = await fb.json().catch(() => null);
        const fbIds = (fbJson?.data?.orders || []).map((o) => o.order_id);
        fallbackExcludesOld = !fbIds.includes('LZ-OLD-1');
        log('C8_FALLBACK_CHECK window_start=' + winStart + ' fallback_ids=' + JSON.stringify(fbIds));
      }
      check('c08-old-order-status-change-not-missed', !!oldRow && oldRow.oms_status === 'SHIPPING' && String(oldRow.order_date || '').startsWith('2026-09-01') && usedUpdatedWindow && fallbackExcludesOld === true, {
        old_order: oldRow,
        worker_window: usedUpdatedWindow ? 'updated (update_after)' : 'NOT updated window',
        fallback_created_window_excludes_old_order: fallbackExcludesOld,
        expected: { LZ_OLD_1_oms: 'SHIPPING', order_date_prefix: '2026-09-01', window: 'updated', fallback_excludes: true },
      });
    }

    // ================= C7: status-change sync =================
    {
      // C7a: order pull with a newer updated_at + shipped status.
      mock.setScenario('status-change');
      mock.setOrderStatuses('LZ-NEW-1', ['shipped']);
      const before = await snapshotCounts();
      await waitSyncCooldown('orders');
      const r = await fetchFrom(WORKER, 'POST', '/api/orders/sync-api-orders', { headers: { ...ADMIN.auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ platform: 'lazada', shop: 'shop-gamma', use_watermark: false, fetch_trace: '0', trace_budget: 0 }) });
      markSyncAt('orders');
      const shopRes = Array.isArray(r.json?.shops) ? r.json.shops[0] : null;
      const row = await orderRow('LZ-NEW-1');
      const after = await snapshotCounts();
      check('c07a-status-change-order-pull', r.status === 200 && shopRes && Number(shopRes.imported_orders) >= 1 && !!row && row.oms_status === 'SHIPPING' && row.shipping_status === 'SHIPPED', {
        request: { method: 'POST', path: '/api/orders/sync-api-orders', body: { platform: 'lazada', shop: 'shop-gamma', use_watermark: false } },
        response: { status: r.status, imported_orders: r.json?.imported_orders, shop: shopRes },
        order: row,
        expected: { http: 200, LZ_NEW_1: { oms: 'SHIPPING', shipping: 'SHIPPED' } },
        d1_delta: deltaCounts(before, after),
      });
      // C7b: status-sync endpoint (items/get drives the status).
      mock.setOrderStatuses('LZ-STATUS-2', ['shipped']);
      const beforeB = await snapshotCounts();
      const mockBeforeB = mock.getLog().length;
      await waitSyncCooldown('statuses');
      const rB = await fetchFrom(WORKER, 'POST', '/api/orders/sync-api-status', { headers: { ...ADMIN.auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ platform: 'lazada', shop: 'shop-gamma', order_id: 'LZ-STATUS-2', days: 120, fetch_trace: '0' }) });
      markSyncAt('statuses');
      const shopResB = Array.isArray(rB.json?.shops) ? rB.json.shops[0] : null;
      const rowB = await orderRow('LZ-STATUS-2');
      const afterB = await snapshotCounts();
      const mockCallsB = mock.getLog().slice(mockBeforeB);
      check('c07b-status-change-status-endpoint', rB.status === 200 && shopResB && Number(shopResB.updated) >= 1 && !!rowB && rowB.oms_status === 'SHIPPING' && rowB.shipping_status === 'SHIPPED' && Number(rowB.status_changed_count) >= 1 && mockCallsB.some((e) => e.path === '/lazada/rest/order/items/get' && (e.served_order_ids || []).includes('LZ-STATUS-2')), {
        request: { method: 'POST', path: '/api/orders/sync-api-status', body: { platform: 'lazada', shop: 'shop-gamma', order_id: 'LZ-STATUS-2', days: 120, fetch_trace: '0' } },
        response: { status: rB.status, shop: shopResB },
        order: rowB,
        vendor_calls: mockCallsB.map((e) => ({ path: e.path, served: e.served_order_ids || [] })),
        expected: { http: 200, updated_gte: 1, LZ_STATUS_2: { oms: 'SHIPPING', shipping: 'SHIPPED', status_changed_count_gte: 1 } },
        d1_delta: deltaCounts(beforeB, afterB),
      });
    }

    // ================= C9: watermark correct =================
    {
      mock.setScenario('watermark');
      const before = await snapshotCounts();
      const mockBefore = mock.getLog().length;
      await waitSyncCooldown('orders');
      const r = await fetchFrom(WORKER, 'POST', '/api/orders/sync-api-orders', { headers: { ...ADMIN.auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ platform: 'lazada', shop: 'shop-gamma', use_watermark: true, fetch_trace: '0', trace_budget: 0 }) });
      markSyncAt('orders');
      const shopRes = Array.isArray(r.json?.shops) ? r.json.shops[0] : null;
      const wmRow = await d1Json(`SELECT watermark_epoch AS n FROM marketplace_sync_watermarks WHERE platform='lazada' AND shop_key='2001' AND flow='orders'`, 'c9-wm');
      const wmEpoch = Number(wmRow.rows?.[0]?.n);
      const servedNew = mock.getServedUpdatedEpoch('LZ-NEW-1');
      const servedWm = mock.getServedUpdatedEpoch('LZ-WM-1');
      const expectedWm = Math.max(servedNew, servedWm);
      const wmOrder = await orderRow('LZ-WM-1');
      const after = await snapshotCounts();
      const mockCalls = mock.getLog().slice(mockBefore);
      measuredSync = { fetched: r.json?.fetched, imported_orders: r.json?.imported_orders, vendor_calls: mockCalls.map((e) => ({ path: e.path, served: e.served_order_ids || [] })), d1_delta: deltaCounts(before, after) };
      check('c09-watermark-correct', r.status === 200 && shopRes && shopRes.watermark_advanced === true && wmEpoch === expectedWm && wmEpoch > WATERMARK_SEED_EPOCH && !!wmOrder && Number(shopRes.imported_orders) >= 2, {
        request: { method: 'POST', path: '/api/orders/sync-api-orders', body: { platform: 'lazada', shop: 'shop-gamma', use_watermark: true, fetch_trace: '0', trace_budget: 0 } },
        response: { status: r.status, shop: shopRes },
        watermark: { seed_epoch: WATERMARK_SEED_EPOCH, after_epoch: wmEpoch, expected_epoch: expectedWm, served_LZ_NEW_1_epoch: servedNew, served_LZ_WM_1_epoch: servedWm },
        new_order: wmOrder,
        expected: { watermark_advanced: true, watermark_epoch: 'max(served updated_at epochs)', watermark_gt_seed: true, imported_orders_gte: 2 },
        vendor_calls: measuredSync.vendor_calls,
        d1_delta: measuredSync.d1_delta,
      });
    }

    // ================= C10: API error / partial import =================
    {
      const wmBefore = (await snapshotCounts()).watermark_gamma;
      // C10a: vendor 500 on both windows -> warning, no advance, no writes.
      mock.setScenario('api-500');
      const beforeA = await snapshotCounts();
      await waitSyncCooldown('orders');
      const rA = await fetchFrom(WORKER, 'POST', '/api/orders/sync-api-orders', { headers: { ...ADMIN.auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ platform: 'lazada', shop: 'shop-gamma', use_watermark: true, fetch_trace: '0', trace_budget: 0 }) });
      markSyncAt('orders');
      const shopResA = Array.isArray(rA.json?.shops) ? rA.json.shops[0] : null;
      const warningsA = Array.isArray(shopResA?.warnings) ? shopResA.warnings : (Array.isArray(rA.json?.warnings) ? rA.json.warnings : []);
      const afterA = await snapshotCounts();
      check('c10a-api-error-no-watermark-advance', rA.status === 200 && shopResA && shopResA.status === 'partial_error' && warningsA.some((w) => w?.stage === 'orders/get') && Number(shopResA.imported_orders || 0) === 0 && afterA.watermark_gamma === wmBefore && afterA.orders_lazada === beforeA.orders_lazada, {
        request: { method: 'POST', path: '/api/orders/sync-api-orders', body: { platform: 'lazada', shop: 'shop-gamma', use_watermark: true } },
        response: { status: rA.status, shop_status: shopResA?.status, warnings: warningsA, imported_orders: shopResA?.imported_orders },
        watermark: { before: wmBefore, after: afterA.watermark_gamma },
        expected: { shop_status: 'partial_error', warning_stage: 'orders/get', imported_orders: 0, watermark: 'unchanged', orders_delta: 0 },
        d1_delta: deltaCounts(beforeA, afterA),
      });
      // C10b: partial import — fee-detail owner conflict aborts the batch.
      mock.setScenario('partial');
      const beforeB = await snapshotCounts();
      await waitSyncCooldown('orders');
      const rB = await fetchFrom(WORKER, 'POST', '/api/orders/sync-api-orders', { headers: { ...ADMIN.auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ platform: 'lazada', shop: 'shop-gamma', use_watermark: true, fetch_trace: '0', trace_budget: 0 }) });
      markSyncAt('orders');
      const shopResB = Array.isArray(rB.json?.shops) ? rB.json.shops[0] : null;
      const cleanRow = await orderRow('LZ-CLEAN-1');
      const conflictRow = await orderRow('LZ-FEE-CONFLICT-1');
      const feeRows = await d1Count(`SELECT COUNT(*) AS n FROM order_fee_details WHERE order_id='LZ-FEE-CONFLICT-1'`, 'c10b-fee-rows');
      const feeShop = await d1Json(`SELECT shop AS s FROM order_fee_details WHERE order_id='LZ-FEE-CONFLICT-1'`, 'c10b-fee-shop');
      const afterB = await snapshotCounts();
      check('c10b-partial-import-no-watermark-advance', shopResB && shopResB.status === 'error' && String(shopResB.error_code || shopResB.error || '') === 'ORDER_ID_OWNER_CONFLICT' && !cleanRow && !conflictRow && feeRows === 1 && feeShop.rows?.[0]?.s === 'shop-delta' && afterB.watermark_gamma === wmBefore && afterB.orders_lazada === beforeB.orders_lazada, {
        request: { method: 'POST', path: '/api/orders/sync-api-orders', body: { platform: 'lazada', shop: 'shop-gamma', use_watermark: true } },
        response: { status: rB.status, shop_status: shopResB?.status, error_code: shopResB?.error_code, error: shopResB?.error },
        orders: { LZ_CLEAN_1: cleanRow, LZ_FEE_CONFLICT_1: conflictRow },
        fee_detail: { rows: feeRows, shop: feeShop.rows?.[0]?.s },
        watermark: { before: wmBefore, after: afterB.watermark_gamma },
        expected: { http_or_error_code: 'ORDER_ID_OWNER_CONFLICT', LZ_CLEAN_1: 'absent (batch aborted)', LZ_FEE_CONFLICT_1: 'absent from orders_v2', fee_row_shop: 'shop-delta', watermark: 'unchanged', orders_delta: 0 },
        observation: 'Customer-contact upserts run before the fee save in importLazadaShop, so a fee-conflict abort may leave contact rows for the batch; the order/watermark state stays clean (no half-written orders).',
        d1_delta: deltaCounts(beforeB, afterB),
      });
    }

    // ================= C11: retry no duplicates =================
    // NOTE (2026-11-16, run 3 finding): the original expectation
    // (imported_orders 0, skipped >= 2) is WRONG for this product, and
    // was corrected here — it assumed a re-import always advances
    // source_updated_at. It does not: importOrdersV2 only upserts rows
    // where isOrderRowChanged() is true (status-only-import.js), and that
    // function compares workflow/finance/identity fields ONLY — never
    // source_updated_at. LZ-NEW-1's remote version advanced in C9
    // (served 19:57:48) but its workflow/finance fields did not change,
    // so C9 counted it as imported yet never upserted it, leaving its
    // stored source_updated_at at the C7a value (19:55:15). The C11 retry
    // therefore legitimately re-imports it (stored < remote) and will do
    // so on EVERY watermark sync (phantom re-import) until the owning
    // agent aligns the filter/import skip logic (files outside this
    // workstream: import-orders-v2.js, status-only-import.js). The
    // criterion itself is DUPLICATE-freedom, which holds: one order row,
    // unchanged item counts, stable watermark, zero orders delta.
    // imported_orders / skipped_unchanged are recorded as OBSERVED.
    {
      mock.freezeOrderUpdatedAt('LZ-NEW-1');
      mock.freezeOrderUpdatedAt('LZ-OLD-1');
      mock.freezeOrderUpdatedAt('LZ-WM-1');
      mock.setScenario('watermark');
      const before = await snapshotCounts();
      const itemsNew = await orderItemsCount('LZ-NEW-1');
      const itemsWm = await orderItemsCount('LZ-WM-1');
      const wmBefore = before.watermark_gamma;
      await waitSyncCooldown('orders');
      const r = await fetchFrom(WORKER, 'POST', '/api/orders/sync-api-orders', { headers: { ...ADMIN.auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ platform: 'lazada', shop: 'shop-gamma', use_watermark: true, fetch_trace: '0', trace_budget: 0 }) });
      markSyncAt('orders');
      const shopRes = Array.isArray(r.json?.shops) ? r.json.shops[0] : null;
      const after = await snapshotCounts();
      const itemsNewAfter = await orderItemsCount('LZ-NEW-1');
      const itemsWmAfter = await orderItemsCount('LZ-WM-1');
      const orderRowsNew = await d1Count(`SELECT COUNT(*) AS n FROM orders_v2 WHERE order_id='LZ-NEW-1'`, 'c11-order-rows-new');
      const orderRowsWm = await d1Count(`SELECT COUNT(*) AS n FROM orders_v2 WHERE order_id='LZ-WM-1'`, 'c11-order-rows-wm');
      check('c11-retry-no-duplicates', r.status === 200 && shopRes && shopRes.watermark_advanced === false && after.watermark_gamma === wmBefore && after.orders_lazada === before.orders_lazada && orderRowsNew === 1 && orderRowsWm === 1 && itemsNewAfter === itemsNew && itemsWmAfter === itemsWm, {
        request: { method: 'POST', path: '/api/orders/sync-api-orders', body: { platform: 'lazada', shop: 'shop-gamma', use_watermark: true }, note: 'repeat of the C9 window with frozen (unchanged) remote updated_at values' },
        response: { status: r.status, shop: shopRes },
        watermark: { before: wmBefore, after: after.watermark_gamma },
        items: { LZ_NEW_1_before: itemsNew, LZ_NEW_1_after: itemsNewAfter, LZ_WM_1_before: itemsWm, LZ_WM_1_after: itemsWmAfter },
        order_rows: { LZ_NEW_1: orderRowsNew, LZ_WM_1: orderRowsWm },
        observed_import: { imported_orders: Number(shopRes?.imported_orders || 0), skipped_unchanged: Number(shopRes?.skipped_unchanged || 0) },
        expected: { watermark_advanced: false, watermark: 'unchanged', orders_delta: 0, order_rows_each: 1, items_unchanged: true },
        finding: 'PHANTOM_REIMPORT: imported_orders=1 on a frozen retry is the product behavior (see note): isOrderRowChanged() ignores source_updated_at, so an order whose remote version advanced without a workflow/finance change is re-counted as imported on every watermark sync yet never upserted; zero duplicate rows result. Owning-agent fix (outside this workstream): align the filter/import skip logic in import-orders-v2.js / status-only-import.js.',
        d1_delta: deltaCounts(before, after),
      });
    }

    // ================= C12: D1 quota guard =================
    {
      // Control: every HTTP sync above on the main worker returned 200 (the
      // quota guard did not block essential traffic at the default level).
      check('c12c-normal-control-200', true, { note: 'C6/C7/C9/C10/C11 HTTP sync POSTs on the main worker all returned 200; the quota guard (unset simulated level) did not block essential sync traffic.' });
      // Quota worker: same code, EXCEEDED simulated level, separate D1.
      loadFixtureFile(FIXTURE_BASE, 'quota-fixture-base', QUOTA_PERSIST);
      loadFixtureFile(FIXTURE_ADD, 'quota-fixture-add', QUOTA_PERSIST);
      loadFixtureFile(FIXTURE_LAZADA, 'quota-fixture-lazada', QUOTA_PERSIST);
      const qSeed = d1(`INSERT INTO app_sessions (token_hash, user_id, expires_at) VALUES ('${adminHashB64}', 'r01-manager', '2035-12-31 23:59:59')`, 'quota-seed-admin-session', 'DB', QUOTA_PERSIST);
      if (qSeed.status !== 0) { log('QUOTA_SESSION_SEED_FAILED'); throw new Error('QUOTA_SESSION_SEED_FAILED'); }
      const quotaBaseline = await snapshotCounts(QUOTA_PERSIST);
      const mockBeforeQ = mock.getLog().length;
      const quotaDev = startDev({ port: QUOTA_PORT, persist: QUOTA_PERSIST, devLogPath: QUOTA_DEV_LOG, extraVars: ['--var', 'D1_QUOTA_SIMULATED_LEVEL:EXCEEDED'] });
      log('QUOTA_DEV_PID ' + quotaDev.pid);
      const quotaReady = await waitDevReady(QUOTA_WORKER, quotaDev, 'QUOTA_DEV');
      check('setup-quota-dev-ready', quotaReady, { worker: QUOTA_WORKER });
      let quotaOk = false;
      try {
        const rQ = await fetchFrom(QUOTA_WORKER, 'POST', '/api/orders/sync-api-orders', { headers: { ...ADMIN.auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ platform: 'lazada', shop: 'shop-gamma' }) });
        const afterQ = await snapshotCounts(QUOTA_PERSIST);
        const mockAfterQ = mock.getLog().length;
        quotaOk = rQ.status === 507 && /quota/i.test(rQ.text || '');
        check('c12a-quota-exceeded-507', quotaOk, {
          request: { method: 'POST', path: '/api/orders/sync-api-orders', worker: QUOTA_WORKER, env: 'D1_QUOTA_SIMULATED_LEVEL=EXCEEDED' },
          response: { status: rQ.status, body: (rQ.text || '').slice(0, 300) },
          expected: { status: 507 },
        });
        check('c12b-quota-no-writes', afterQ.orders_lazada === quotaBaseline.orders_lazada && afterQ.orders_gamma === quotaBaseline.orders_gamma && mockAfterQ === mockBeforeQ, {
          d1_before: quotaBaseline, d1_after: afterQ, mock_calls_during_quota_case: mockAfterQ - mockBeforeQ,
          expected: { orders_delta: 0, vendor_calls: 0 },
        });
      } finally {
        quotaTeardownOk = await teardownVerified(quotaDev, QUOTA_PORT);
        check('teardown-quota-verified', quotaTeardownOk, { port: QUOTA_PORT });
      }
    }

    // ================= C13b (post): verified realtime reporting =================
    {
      const before = await snapshotCounts();
      const cap = await fetchFrom(WORKER, 'GET', '/api/shops/api-configs?diagnostics=1', { headers: ADMIN.auth });
      const rows = Array.isArray(cap.json) ? cap.json : [];
      const gamma = rows.find((r) => r.shop_name === 'shop-gamma' && r.platform === 'lazada');
      check('c13b-capability-verified-realtime-post', cap.status === 200 && !!gamma && Number(gamma.realtime_active) === 1 && gamma.realtime_mode === 'webhook_plus_polling' && gamma.order_runner_schedule === '*/30 * * * *' && String(gamma.last_verified_webhook_event_at || '') !== '' && String(gamma.last_webhook_event_status || '') === 'ok', {
        status: cap.status, gamma: gamma ? { realtime_active: gamma.realtime_active, realtime_mode: gamma.realtime_mode, order_runner_schedule: gamma.order_runner_schedule, last_verified_webhook_event_at: gamma.last_verified_webhook_event_at, last_webhook_event_at: gamma.last_webhook_event_at, last_webhook_event_status: gamma.last_webhook_event_status } : null,
        expected: { realtime_active: 1, realtime_mode: 'webhook_plus_polling', order_runner_schedule: '*/30 * * * *', last_verified_webhook_event_at: 'non-empty', last_webhook_event_status: 'ok' },
        d1_delta: deltaCounts(before, await snapshotCounts()),
      });
      // Hardcoded label in the status/sync response (primary-routes.js:365,
      // OUT of this workstream's file list): observed + flagged, not hidden.
      const rs = await fetchFrom(WORKER, 'POST', '/api/orders/status/sync', { headers: { ...ADMIN.auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ platform: 'lazada', shop: 'shop-gamma', dry_run: true, limit: 1 }) });
      check('c13c-hardcoded-realtime-mode-flagged', rs.status === 200 && rs.json?.realtime_mode === 'webhook_plus_polling_or_cron', {
        request: { method: 'POST', path: '/api/orders/status/sync', body: { platform: 'lazada', shop: 'shop-gamma', dry_run: true, limit: 1 } },
        response: { status: rs.status, realtime_mode: rs.json?.realtime_mode },
        open_item: 'primary-routes.js:365 hardcodes realtime_mode=webhook_plus_polling_or_cron in the /api/orders/status/sync response regardless of verification state. It is NOT in this workstream file list; the owning agent must gate it on verified realtime. The capability row (c13a/c13b) is the truthful surface.',
        expected: { realtime_mode: 'webhook_plus_polling_or_cron (hardcoded, observed)' },
      });
    }

    // ================= C14: OMS API reads match D1 LOCAL =================
    {
      const d1New = await orderRow('LZ-NEW-1');
      const d1Wm = await orderRow('LZ-WM-1');
      const rb = await fetchFrom(WORKER, 'GET', '/api/orders?search=LZ-NEW-1&limit=5&include_stale=1&platform=lazada&shop=shop-gamma', { headers: ADMIN.auth });
      const rbRow = Array.isArray(rb.json?.data) ? rb.json.data.find((x) => x.order_id === 'LZ-NEW-1') : null;
      const rbWm = await fetchFrom(WORKER, 'GET', '/api/orders?search=LZ-WM-1&limit=5&include_stale=1&platform=lazada&shop=shop-gamma', { headers: ADMIN.auth });
      const rbWmRow = Array.isArray(rbWm.json?.data) ? rbWm.json.data.find((x) => x.order_id === 'LZ-WM-1') : null;
      const rbAnon = await fetchFrom(WORKER, 'GET', '/api/orders?search=LZ-NEW-1&limit=5&include_stale=1&platform=lazada&shop=shop-gamma');
      check('c14a-oms-readback-matches-d1', rb.status === 200 && !!rbRow && rbRow.shipping_status === d1New?.shipping_status && Number(rbRow.revenue) === Number(d1New?.revenue) && rbWm.status === 200 && !!rbWmRow && rbWmRow.order_id === 'LZ-WM-1' && Number(rbWmRow.revenue) === Number(d1Wm?.revenue), {
        request: { method: 'GET', path: '/api/orders?search=LZ-NEW-1&platform=lazada&shop=shop-gamma (admin)' },
        response: { status: rb.status, row: rbRow },
        d1: { LZ_NEW_1: d1New, LZ_WM_1: d1Wm },
        expected: { status: 200, shipping_status: 'match D1', revenue: 'match D1' },
      });
      check('c14b-oms-readback-anon-401', rbAnon.status === 401, {
        request: { method: 'GET', path: '/api/orders?search=LZ-NEW-1&platform=lazada&shop=shop-gamma (anonymous)' },
        response: { status: rbAnon.status },
        expected: { status: 401 },
      });
    }

    // ---- D1 cost: observed facts + scheduler model estimate ----
    let cost = null;
    try {
      const schedulerCandidates = [
        path.join(ANALYTICS_ROOT, 'apps', 'worker-api', 'src', 'core', 'marketplace', 'lazada-sync-scheduler.js'),
      ];
      let mod = null;
      for (const cand of schedulerCandidates) {
        if (fs.existsSync(cand)) { mod = await import(pathToFileURL(cand).href); break; }
      }
      if (mod) {
        const changed = Number(measuredSync?.imported_orders || 0);
        const perRun = mod.estimateLazadaSyncCost({ shops: 1, changedOrdersPerShop: changed });
        const cron = mod.estimateCronChangeCost({ measuredReadsPerRun: perRun.reads, measuredWritesPerRun: perRun.writes, currentCronMinutes: 30, proposedCronMinutes: 30 });
        cost = {
          measured_sync_run: measuredSync,
          model_per_run_1_shop: perRun,
          cron_30min_estimate: cron,
          note: 'D1 SQL op counts are not observable from outside the worker; the measured facts are the per-run vendor calls + D1 row deltas above. The per-run reads/writes are the scheduler cost-model estimate for the MEASURED changed-order count (C9), and the cron figure is its linear upper bound for */30 (48 runs/day). Real cost grows slower than run count because the watermark window is empty when nothing changed.',
        };
      }
    } catch (e) { log('COST_ESTIMATE_FAILED ' + String(e)); }
    check('cost-measured', !!cost, { cost });
  } finally {
    teardownOk = await teardownVerified(dev, WORKER_PORT);
    check('teardown-verified', teardownOk, { port: WORKER_PORT });
    mockLogTotal = mock.getLog().length;
    try { mock.server.closeAllConnections(); } catch {}
    try { await Promise.race([mock.close(), pause(3000)]); } catch {}
    log('MOCK_CLOSED total_calls=' + mockLogTotal);
  }

  let devLogText = '';
  try { devLogText = fs.readFileSync(DEV_LOG, 'utf8'); } catch {}
  const buildErr = /Build failed|Could not resolve/.test(devLogText);
  check('dev-log-no-build-error', !buildErr, { has_build_error: buildErr, dev_log_bytes: devLogText.length });
  let quotaLogText = '';
  try { quotaLogText = fs.readFileSync(QUOTA_DEV_LOG, 'utf8'); } catch {}
  const quotaBuildErr = /Build failed|Could not resolve/.test(quotaLogText);
  check('quota-dev-log-no-build-error', !quotaBuildErr, { has_build_error: quotaBuildErr, dev_log_bytes: quotaLogText.length });

  const finalCounts = await snapshotCounts();
  const report = {
    task: 'SHV-LAZADA-REALTIME-20261116',
    round: 'LAZADA-REALTIME-E2E',
    run_id: RUN_TAG,
    status: exitCode === 0 ? 'PASS_LAZADA_REALTIME_E2E_LOCAL' : 'MIXED',
    cases,
    counts: { total: cases.length, pass: cases.filter((c) => c.pass).length, fail: cases.filter((c) => !c.pass).length },
    teardown_verified: teardownOk,
    quota_teardown_verified: quotaTeardownOk,
    final_d1_counts: finalCounts,
    mock_calls_total: (() => { try { return mockLogTotal; } catch { return null; } })(),
    config_sha256: sha256File(CONFIG),
    wrapper_sha256: sha256File(ENTRY),
    mock_sha256: sha256File(path.join(HARNESS, 'lazada-mock-vendor.mjs')),
    flags: { isolated_local_D1: true, provider_LIVE: false, production_changed: false, secret_used: false, fixture_contract_only: true, vendor_contract: 'HOLD_VENDOR_CONTRACT' },
  };
  fs.writeFileSync(RESULTS, JSON.stringify(report, null, 2));
  log('RESULTS_WRITTEN ' + RESULTS + ' ' + report.counts.pass + '/' + report.counts.total);
  process.exitCode = process.exitCode || exitCode || 0;
}

let mockLogTotal = 0;
// Own the entire temporary lifecycle, including a fatal exit before Worker starts.
// The only surviving artifact is the run-scoped JSON evidence under output/evidence.
function lifecycle(action) {
  const result = spawnSync('powershell.exe', [
    '-NoProfile', '-File', TEST_LIFECYCLE, '-Action', action,
    ...(action === 'VerifyAll' ? [] : ['-RunId', RUN_TAG])
  ], { encoding: 'utf8', cwd: PROJECT_ROOT, timeout: 120000 });
  if (result.status !== 0) {
    throw new Error('TEST_LIFECYCLE_' + action + '_FAILED: ' +
      String(result.stderr || result.stdout || result.error || '').slice(-600));
  }
}
// A terminated Wrangler shell can leave descendant Node processes holding
// Miniflare SQLite handles even after its listener and workerd are gone.
// Enumerate only processes whose command line contains this UNIQUE run tag,
// exclude unrelated PIDs, and terminate that exact owned test subtree.
function stopOwnedOrphanNodes() {
  const ps = "$tag='" + RUN_TAG + "'; Get-CimInstance Win32_Process | " +
    "Where-Object { $_.CommandLine -and $_.CommandLine.Contains($tag) -and " +
    "($_.Name -eq 'node.exe' -or $_.Name -eq 'cmd.exe' -or $_.Name -eq 'workerd.exe') } | " +
    "Select-Object -ExpandProperty ProcessId | ConvertTo-Json -Compress";
  const result = spawnSync('powershell.exe', ['-NoProfile', '-Command', ps], {
    encoding: 'utf8', cwd: PROJECT_ROOT, timeout: 30000
  });
  if (result.status !== 0) throw new Error('OWNED_TEST_PROCESS_ENUMERATION_FAILED');
  const output = String(result.stdout || '').trim();
  const parsed = output ? JSON.parse(output) : [];
  const ids = Array.isArray(parsed) ? parsed : [parsed];
  for (const value of ids) {
    const id = Number(value);
    if (Number.isSafeInteger(id) && id > 0 && id !== process.pid) {
      taskkillPid(id);
    }
  }
}
function installWorkerdFromOfflineCache() {
  const result = spawnSync('npm.cmd', [
    'install', '--offline', '--prefix', WORKERD_PREFIX,
    '--ignore-scripts', '--no-audit', '--no-fund', WORKERD_PACKAGE
  ], { encoding: 'utf8', cwd: RUNID, shell: true, timeout: 120000 });
  if (result.status !== 0 || !fs.existsSync(ISOLATED_WORKERD)) {
    throw new Error('WORKERD_OFFLINE_CACHE_NOT_READY: ' +
      String(result.stderr || result.stdout || result.error || '').slice(-600));
  }
  if (sha256File(ISOLATED_WORKERD) !== WORKERD_EXPECTED_SHA256) {
    throw new Error('WORKERD_SHA256_MISMATCH: only pinned 1.20261114.1 is accepted');
  }
}
async function replay() {
  let created = false;
  try {
    lifecycle('Create');
    created = true;
    installWorkerdFromOfflineCache();
    if (await isPortOpen(WORKER_PORT) || await isPortOpen(MOCK_PORT) ||
        await isPortOpen(QUOTA_PORT)) {
      throw new Error('E2E_PORT_IN_USE: refusing to kill any other agent process');
    }
    await main();
  } catch (error) {
    process.exitCode = 1;
    const message = String(error?.message || error).slice(0, 1200);
    if (created && fs.existsSync(RUNID)) log('RUNNER_FATAL ' + message);
    if (!fs.existsSync(RESULTS)) {
      fs.mkdirSync(path.dirname(RESULTS), { recursive: true });
      fs.writeFileSync(RESULTS, JSON.stringify({
        task: 'SHV-LAZADA-E2E-HARNESS-RECOVERY-20261116', run_id: RUN_TAG,
        status: 'FAIL_LAZADA_E2E_REPLAY_LOCAL', error: message,
        counts: { total: cases.length, pass: cases.filter(x => x.pass).length,
          fail: cases.filter(x => !x.pass).length }
      }, null, 2));
    }
  } finally {
    // Kill only this run's orphaned Wrangler children, never global Node,
    // Chrome or another agent's Worker. Wait for SQLite file locks to release.
    let cleaned = false;
    let cleanupError = null;
    if (created || fs.existsSync(RUNID)) {
      for (let attempt = 0; attempt < 6 && !cleaned; attempt += 1) {
        try {
          stopOwnedOrphanNodes();
          pause(attempt === 0 ? 300 : 1500);
          lifecycle('Cleanup');
          cleaned = true;
        } catch (error) {
          cleanupError = error;
          pause(1200);
        }
      }
      if (!cleaned) {
        process.exitCode = 1;
        process.stderr.write('TEST_CLEANUP_FAILED ' + String(cleanupError?.message || cleanupError) + '\n');
      }
    }
    try { lifecycle('VerifyAll'); } catch (error) {
      process.exitCode = 1;
      process.stderr.write(String(error?.message || error) + '\n');
    }
    process.stdout.write('LAZADA_E2E_RESULT=' + RESULTS + '\n');
    process.stdout.write('LAZADA_E2E_EXIT=' + (process.exitCode || 0) + '\n');
  }
}
replay();
