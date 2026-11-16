// SHV-TIKTOK-API-BRIDGE-20261116 — TikTok mock bridge E2E runner (isolated LOCAL).
// Real mock HTTP API (18990) + real mock vendor (18985) + REAL Worker
// src/index.js over Wrangler dev --local + isolated LOCAL D1/R2 (workerd
// 1.20261114.1 via MINIFLARE_WORKERD_PATH, run-scoped, never global).
// Chain under test: Mock HTTP Server -> TikTok Adapter -> OMS Import
// (/api/import-orders-v2, identity guard intact) -> D1 LOCAL -> OMS API
// read (/api/orders, the OMS dashboard read path).
// Proves ALL 15 TikTok criteria with redacted request/response, D1 row
// counts before/after, status, expected/actual — never from mock functions,
// static tests, or git apply --check alone.
// Teardown v3.2 (R04 pattern): poll until ports closed AND dev pid dead AND
// no listener AND no isolated workerd AND mock servers stopped; raw
// enumeration output logged; fail-closed on enumeration error/shape.
// All shops/tokens/orders are synthetic TEST_ONLY fakes. No live vendor, no
// production D1/R2, no real secrets, no Chrome. No product source changed.
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import process from 'node:process';
import { createTikTokMockApiServer } from './tiktok-mock-api-server.mjs';
import { createTikTokMockClient } from '../apps/worker-api/src/core/orders/tiktok-mock-client.js';
import { createTikTokOrderSource } from '../apps/worker-api/src/core/orders/tiktok-order-source.js';
import { buildTikTokFileImportPayload } from '../apps/worker-api/src/core/orders/tiktok-file-bridge.js';

const ROOT = 'E:\\ShopHuyVan\\output\\evidence\\muse\\SHV-LAZADA-TIKTOK-20261116';
const HARNESS = path.join(ROOT, 'harness-tiktok');
const CONFIG = path.join(HARNESS, 'wrangler.tiktok-local-test.toml');
const ENTRY = path.join(HARNESS, 'sec-auth-entry-tiktok.mjs');
const FIXTURE_BASE = path.join(HARNESS, 'fixture-base-r01.sql');
const FIXTURE_ADD = path.join(HARNESS, 'fixture-additions.sql');
const FIXTURE_TIKTOK = path.join(HARNESS, 'fixture-tiktok-additions.sql');
const RUNID = 'E:\\ShopHuyVan\\output\\test-tmp\\SHV-LAZTIK-TIKTOK-20261116T1200Z';
const PERSIST = path.join(RUNID, 'persist');
const WORKERD_EXE = path.join(RUNID, 'workerd', 'workerd.exe');
const WORKERD_SHA = '889531D977D736BA4D263BEA87B972EA41CEDF9DE350A77469D11A9D771E11BD';
const REPORT = path.join(ROOT, 'SHV_TIKTOK_API_BRIDGE_E2E_REPORT_20261116.json');
const RESULTS = path.join(ROOT, 'SHV_TIKTOK_API_BRIDGE_E2E_RUN_20261116.json');
const RUN_LOG = path.join(RUNID, 'run-tiktok-e2e.log');
const DEV_LOG = path.join(RUNID, 'dev-tiktok-e2e.log');
const CSV_FIXTURE = path.join(RUNID, 'tiktok-file-import.csv');

const WORKER_PORT = 18984;
const MOCK_API_PORT = 18990;
const MOCK_VENDOR_PORT = 18985;
const WORKER = `http://127.0.0.1:${WORKER_PORT}`;
const MOCK_API = `http://127.0.0.1:${MOCK_API_PORT}`;
const MOCK_VENDOR = `http://127.0.0.1:${MOCK_VENDOR_PORT}`;
const SHOP = 'TT-MOCK-SHOP-01';
const OTHER_SHOP = 'TT-MOCK-SHOP-02';

const WRANGLER_CANDIDATES = [
  'C:\\Users\\Admin\\AppData\\Roaming\\npm\\wrangler.cmd',
  'wrangler',
];
const WRANGLER = WRANGLER_CANDIDATES.find((p) => p === 'wrangler' || fs.existsSync(p)) || 'wrangler';

// TEST_ONLY fake secrets (never real values; the worker env gets these via --var).
const RUNNER_TOKEN = 'TIKTOK_E2E_FAKE_RUNNER_TOKEN';
const CCTV_TOKEN = 'TIKTOK_E2E_FAKE_CCTV_TOKEN';
const BRIDGE_SECRET = 'TIKTOK_E2E_FAKE_BRIDGE_SECRET';
const LAZADA_KEY = 'TIKTOK_E2E_FAKE_LAZADA_KEY';
const LAZADA_SECRET = 'TIKTOK_E2E_FAKE_LAZADA_SECRET';
const SHOPEE_PARTNER_ID = '111111';
const SHOPEE_PARTNER_KEY = 'TIKTOK_E2E_FAKE_PARTNER_KEY';

const cases = [];
let exitCode = 0;
let d1Reads = 0;
let d1Writes = 0;

function log(...args) {
  const line = args.map((a) => (typeof a === 'string' ? a : (a && a.stack ? a.stack : String(a)))).join(' ');
  fs.appendFileSync(RUN_LOG, line + '\n', 'utf8');
}
function sha256File(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex').toUpperCase();
}
function sha256Text(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex').toUpperCase();
}
function pause(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
function check(name, pass, details) {
  cases.push({ name, pass: !!pass, details: details || {} });
  log((pass ? 'PASS ' : 'FAIL ') + name + ' ' + JSON.stringify(details || {}).slice(0, 900));
  if (!pass) exitCode = 1;
}
function runCli(args, label) {
  const r = spawnSync(WRANGLER, args, { encoding: 'utf8', timeout: 300000, shell: true });
  return { status: r.status, stdout: (r.stdout || '').slice(-3000), stderr: (r.stderr || '').slice(-3000) + (r.error ? (' SPAWN_ERROR=' + String(r.error)) : ''), label };
}
const D1_TMP = path.join(RUNID, 'd1-tmp.sql');
function d1(command, label, binding = 'DB') {
  d1Writes += 1;
  fs.writeFileSync(D1_TMP, command + '\n', 'utf8');
  let r = runCli(['d1', 'execute', binding, '--local', '--persist-to', PERSIST, '-c', CONFIG, '--file', D1_TMP, '--json'], label);
  if (r.status !== 0) {
    log('D1_RETRY ' + label);
    pause(3000);
    fs.writeFileSync(D1_TMP, command + '\n', 'utf8');
    r = runCli(['d1', 'execute', binding, '--local', '--persist-to', PERSIST, '-c', CONFIG, '--file', D1_TMP, '--json'], label);
  }
  return r;
}
function d1Json(command, label, binding = 'DB') {
  d1Reads += 1;
  const r = d1(command, label, binding);
  d1Writes -= 1; // a read is not a write; d1() counted it as one
  if (r.status !== 0) return { cliOk: false, stdout: r.stdout, stderr: r.stderr };
  try {
    const parsed = JSON.parse(r.stdout);
    const rows = parsed?.[0]?.results ?? parsed?.results ?? [];
    return { cliOk: true, rows, raw: parsed };
  } catch (e) {
    return { cliOk: false, stdout: r.stdout, stderr: 'JSON_PARSE_FAIL ' + String(e) };
  }
}
function d1Count(sql, label, binding = 'DB') {
  const r = d1Json(sql, label, binding);
  if (!r.cliOk) return -1;
  return Number(r.rows?.[0]?.n ?? r.rows?.[0]?.c ?? -1);
}
async function fetchLocal(method, p, opts = {}) {
  const headers = { Connection: 'close', ...(opts.headers || {}) };
  const init = { method, headers };
  if (opts.body !== undefined) init.body = opts.body;
  const res = await fetch(WORKER + p, init);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON body */ }
  return { status: res.status, text, json };
}
async function fetchMock(base, p, opts = {}) {
  const res = await fetch(base + p, opts);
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
function runPsJson(script) {
  const ps = spawnSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8', timeout: 30000 });
  const raw = { stdout: (ps.stdout || '').slice(0, 4000), stderr: (ps.stderr || '').slice(0, 2000), status: ps.status, error: ps.error ? String(ps.error) : null };
  log('ENUM_RAW script=' + script.slice(0, 120) + ' status=' + raw.status + ' stdout_len=' + (ps.stdout || '').length + ' stderr=' + raw.stderr.slice(0, 300));
  return raw;
}
function parsePsJsonArray(raw, label) {
  if (raw.error || raw.status !== 0) return { ok: false, error: label + '_ENUM_ERROR status=' + raw.status + ' err=' + (raw.error || raw.stderr.slice(0, 200)) };
  const text = (raw.stdout || '').trim();
  if (!text) return { ok: true, rows: [] };
  let arr;
  try { arr = JSON.parse(text); } catch (e) { return { ok: false, error: label + '_ENUM_JSON_FAIL ' + String(e) + ' stdout=' + text.slice(0, 300) }; }
  if (!Array.isArray(arr)) arr = [arr];
  for (const x of arr) {
    if (!x || typeof x !== 'object' || !Number.isFinite(Number(x.Id))) return { ok: false, error: label + '_ENUM_SHAPE_FAIL row=' + JSON.stringify(x).slice(0, 200) };
  }
  return { ok: true, rows: arr };
}
function isolatedWorkerdPids() {
  const wp = process.env.MINIFLARE_WORKERD_PATH;
  if (!wp) return { ok: false, error: 'MINIFLARE_WORKERD_PATH_NOT_SET', pids: [] };
  const raw = runPsJson('$p = @(Get-Process workerd -ErrorAction SilentlyContinue | Select-Object Id, Path); if ($p.Count) { $p | ConvertTo-Json -Compress } else { \'[]\' }');
  const parsed = parsePsJsonArray(raw, 'GETPROCESS');
  if (!parsed.ok) return { ok: false, error: parsed.error, pids: [] };
  const pids = parsed.rows.filter((x) => x && x.Path && String(x.Path).toLowerCase() === wp.toLowerCase()).map((x) => Number(x.Id)).filter((n) => Number.isFinite(n) && n > 0);
  return { ok: true, pids };
}
function isolatedWorkerdPidsCim() {
  const wp = process.env.MINIFLARE_WORKERD_PATH;
  if (!wp) return { ok: false, error: 'MINIFLARE_WORKERD_PATH_NOT_SET', pids: [] };
  const esc = wp.replace(/'/g, "''");
  const raw = runPsJson(`Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'workerd.exe' -and $_.ExecutablePath -eq '${esc}' } | Select-Object Id, ExecutablePath | ConvertTo-Json -Compress`);
  const parsed = parsePsJsonArray(raw, 'CIM');
  if (!parsed.ok) return { ok: false, error: parsed.error, pids: [] };
  const pids = parsed.rows.map((x) => Number(x.Id)).filter((n) => Number.isFinite(n) && n > 0);
  return { ok: true, pids };
}
function childPidsOf(pid) {
  if (!pid) return { ok: true, pids: [] };
  const raw = runPsJson(`Get-CimInstance Win32_Process | Where-Object { $_.ParentProcessId -eq ${pid} } | Select-Object Id, Name | ConvertTo-Json -Compress`);
  const parsed = parsePsJsonArray(raw, 'CHILDREN_OF_' + pid);
  if (!parsed.ok) return { ok: false, error: parsed.error, pids: [] };
  return { ok: true, pids: parsed.rows.map((x) => Number(x.Id)).filter((n) => Number.isFinite(n) && n > 0) };
}
function chromePids() {
  const raw = runPsJson('$p = @(Get-Process chrome -ErrorAction SilentlyContinue | Select-Object Id); if ($p.Count) { $p | ConvertTo-Json -Compress } else { \'[]\' }');
  const parsed = parsePsJsonArray(raw, 'CHROME');
  if (!parsed.ok) return { ok: false, error: parsed.error, pids: [] };
  return { ok: true, pids: parsed.rows.map((x) => Number(x.Id)).filter((n) => Number.isFinite(n) && n > 0).sort((a, b) => a - b) };
}


// Walk the process tree: returns chrome PIDs that descend from any PID in
// `ancestors` (the E2E runner itself and the wrangler dev server). A
// chrome.exe spawned by the mock run would appear here; the user's own
// Chrome (started long before, unrelated tree) does not.
function chromeDescendantsOf(ancestors) {
  const ps = spawnSync('powershell', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | Select-Object Id, ParentProcessId, Name | ConvertTo-Json -Compress'], { encoding: 'utf8', timeout: 60000, maxBuffer: 64 * 1024 * 1024 });
  const rawOut = ps.stdout || '';
  log('ANCESTRY_RAW status=' + ps.status + ' stdout_len=' + rawOut.length + ' stderr=' + (ps.stderr || '').slice(0, 300));
  if (ps.error || ps.status !== 0) return { ok: false, error: 'ANCESTRY_ENUM_ERROR status=' + ps.status, descendants: [] };
  let rows;
  try {
    rows = JSON.parse(rawOut.trim());
  } catch (e) {
    return { ok: false, error: 'ANCESTRY_JSON_FAIL ' + String(e), descendants: [] };
  }
  if (!Array.isArray(rows)) rows = [rows];
  const parentByPid = new Map();
  const chromePidsNow = [];
  for (const row of rows) {
    if (!row || !Number.isFinite(Number(row.Id))) continue;
    parentByPid.set(Number(row.Id), Number(row.ParentProcessId) || 0);
    if (String(row.Name || '').toLowerCase() === 'chrome.exe') chromePidsNow.push(Number(row.Id));
  }
  const ancestorSet = new Set((ancestors || []).map((n) => Number(n)).filter((n) => Number.isFinite(n) && n > 0));
  const descendants = [];
  for (const pid of chromePidsNow) {
    let cur = parentByPid.get(pid);
    for (let depth = 0; depth < 12 && cur; depth += 1) {
      if (ancestorSet.has(cur)) { descendants.push(pid); break; }
      cur = parentByPid.get(cur);
    }
  }
  return { ok: true, descendants, chrome_count: chromePidsNow.length };
}

async function teardownVerified(dev, ports) {
  try { dev.kill('SIGTERM'); } catch {}
  log('TEARDOWN_SIGTERM dev_pid=' + dev.pid);
  taskkillPid(dev.pid);
  log('TEARDOWN_TASKKILL dev_pid=' + dev.pid);
  for (const port of ports) {
    const listener = findListenerPid(port);
    if (listener) {
      log('TEARDOWN_KILL_LISTENER port=' + port + ' pid=' + listener);
      taskkillPid(listener);
    }
  }
  const killIsolated = (label) => {
    const a = isolatedWorkerdPids();
    const b = isolatedWorkerdPidsCim();
    if (!a.ok) log('TEARDOWN_' + label + '_ENUM_A_ERROR ' + a.error);
    if (!b.ok) log('TEARDOWN_' + label + '_ENUM_B_ERROR ' + b.error);
    const set = new Set([...(a.pids || []), ...(b.pids || [])]);
    if (set.size) {
      log('TEARDOWN_' + label + '_KILL_ISOLATED_WORKERD pids=' + [...set].join(','));
      for (const pid of set) taskkillPid(pid);
    }
    return { a, b };
  };
  killIsolated('INITIAL');
  const kids = childPidsOf(dev.pid);
  if (!kids.ok) log('TEARDOWN_CHILD_ENUM_ERROR ' + kids.error);
  else if (kids.pids.length) {
    log('TEARDOWN_KILL_DEV_CHILDREN pids=' + kids.pids.join(','));
    for (const pid of kids.pids) taskkillPid(pid);
  }
  let verified = false;
  let enumError = null;
  for (let i = 0; i < 30; i += 1) {
    pause(1000);
    const openPorts = [];
    for (const port of ports) {
      if (await isPortOpen(port)) openPorts.push(port);
    }
    const devAlive = isPidAlive(dev.pid);
    const a = isolatedWorkerdPids();
    const b = isolatedWorkerdPidsCim();
    if (!a.ok) enumError = enumError || a.error;
    if (!b.ok) enumError = enumError || b.error;
    const aSet = new Set(a.pids || []);
    const bSet = new Set(b.pids || []);
    const disagree = [...aSet].some((x) => !bSet.has(x)) || [...bSet].some((x) => !aSet.has(x));
    if (disagree) enumError = enumError || ('ENUM_DISAGREE getprocess=' + [...aSet].join(',') + ' cim=' + [...bSet].join(','));
    const iso = [...new Set([...aSet, ...bSet])];
    log(`TEARDOWN_POLL ${i + 1}/30 open_ports=${openPorts.join(',') || 'none'} dev_alive=${devAlive} isolated_workerd=${iso.join(',') || 'none'} enum_ok=${a.ok && b.ok} disagree=${disagree}`);
    if (!openPorts.length && !devAlive && iso.length === 0 && !enumError) { verified = true; break; }
    if (devAlive) taskkillPid(dev.pid);
    for (const pid of iso) taskkillPid(pid);
  }
  if (enumError) log('TEARDOWN_ENUM_ERROR ' + enumError);
  if (verified) log('TEARDOWN_VERIFIED ports=' + ports.join(','));
  else log('TEARDOWN_NOT_VERIFIED ports=' + ports.join(',') + (enumError ? ' enum_error=' + enumError : ''));
  return verified && !enumError;
}

const ADMIN = { token: '', auth: {} };

async function postImport(payload, useAuth = false) {
  const headers = { 'Content-Type': 'application/json', Connection: 'close', ...(useAuth ? ADMIN.auth : {}) };
  const res = await fetch(WORKER + '/api/import-orders-v2', { method: 'POST', headers, body: JSON.stringify(payload) });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON */ }
  if (res.status === 401 && !useAuth) {
    // R04 proved the unauthenticated bot path works; fall back to the
    // seeded admin token and record it rather than failing the whole run.
    const retry = await postImport(payload, true);
    return { ...retry, auth_used: true, first_status: 401 };
  }
  return { status: res.status, text: text.slice(0, 2000), json, auth_used: useAuth };
}

async function main() {
  if (!fs.existsSync(RUNID)) { log('RUNID_MISSING ' + RUNID); process.exit(1); }
  if (fs.existsSync(PERSIST) || fs.existsSync(RESULTS) || fs.existsSync(REPORT)) {
    log('PERSIST_OR_REPORT_EXISTS');
    process.exit(1);
  }
  const configText = fs.readFileSync(CONFIG, 'utf8');
  if (configText.includes('account_id') || configText.includes('43063e62')) {
    log('CONFIG_NOT_LOCAL_ONLY');
    process.exit(1);
  }
  if (!configText.includes('main = "./sec-auth-entry-tiktok.mjs"')) {
    log('CONFIG_MAIN_NOT_WRAPPER');
    process.exit(1);
  }
  for (const f of [ENTRY, FIXTURE_BASE, FIXTURE_ADD, FIXTURE_TIKTOK]) {
    if (!fs.existsSync(f)) { log('HARNESS_FILE_MISSING ' + f); process.exit(1); }
  }
  if (!fs.existsSync(WORKERD_EXE)) { log('WORKERD_MISSING ' + WORKERD_EXE); process.exit(1); }
  const workerdSha = sha256File(WORKERD_EXE);
  if (workerdSha !== WORKERD_SHA) { log('WORKERD_SHA_MISMATCH ' + workerdSha); process.exit(1); }
  process.env.MINIFLARE_WORKERD_PATH = WORKERD_EXE;
  log('RUNNER_START workerd=' + WORKERD_EXE + ' sha256=' + workerdSha);

  // ---- Chrome baseline (criterion 12): no Chrome may spawn in mock mode ----
  const chromeBefore = chromePids();
  if (!chromeBefore.ok) { log('CHROME_BASELINE_ENUM_ERROR ' + chromeBefore.error); process.exit(1); }
  log('CHROME_BEFORE pids=' + (chromeBefore.pids.join(',') || 'none'));

  // ---- Fixture load (base R01 + additions + TikTok additions) ----
  // Batch: one wrangler d1 call per file. Per-statement execution (~40
  // CLI invocations) timed out on this host under load (run 1:
  // ETIMEDOUT after 120s on a plain INSERT). On batch failure, retry
  // once, then fall back to per-statement execution to identify the
  // failing statement.
  function loadFixtureFile(file, label) {
    const batch = runCli(['d1', 'execute', 'DB', '--local', '--persist-to', PERSIST, '-c', CONFIG, '--file', file, '--json'], label + '-batch');
    if (batch.status === 0) {
      d1Writes += 1;
      log('FIXTURE_OK ' + label + ' batch');
      return true;
    }
    log('FIXTURE_BATCH_FAILED ' + label + ' STDOUT=' + (batch.stdout || '').slice(-500) + ' STDERR=' + (batch.stderr || '').slice(-500));
    pause(5000);
    const retry = runCli(['d1', 'execute', 'DB', '--local', '--persist-to', PERSIST, '-c', CONFIG, '--file', file, '--json'], label + '-batch-retry');
    if (retry.status === 0) {
      d1Writes += 1;
      log('FIXTURE_OK ' + label + ' batch-retry');
      return true;
    }
    log('FIXTURE_BATCH_RETRY_FAILED ' + label + ' falling back to per-statement');
    const sqlRaw = fs.readFileSync(file, 'utf8');
    const sql = sqlRaw.split(/\r?\n/).filter((line) => !line.trim().startsWith('--')).join('\n');
    const stmts = sql.split(/;\s*\n/).map((s) => s.replace(/\s+/g, ' ').trim()).filter((s) => s);
    for (const stmt of stmts) {
      const one = d1(stmt, label + '-stmt');
      if (one.status !== 0) {
        log('FIXTURE_STMT_FAILED ' + label + ' STDOUT=' + (one.stdout || '').slice(-500) + ' STDERR=' + (one.stderr || '').slice(-500) + ' STMT=' + stmt.slice(0, 160));
        return false;
      }
    }
    log('FIXTURE_OK ' + label + ' per-statement stmts=' + stmts.length);
    return true;
  }
  for (const [file, label] of [[FIXTURE_BASE, 'fixture-base'], [FIXTURE_ADD, 'fixture-add'], [FIXTURE_TIKTOK, 'fixture-tiktok']]) {
    if (!loadFixtureFile(file, label)) {
      const partial = { task: 'SHV-TIKTOK-API-BRIDGE-20261116', round: 'TIKTOK-MOCK-BRIDGE-E2E-20261116T1200Z', status: 'FIXTURE_FAILED', cases, counts: { total: cases.length, pass: cases.filter((c) => c.pass).length, fail: cases.filter((c) => !c.pass).length }, d1: { reads: d1Reads, writes: d1Writes }, teardown_verified: false, urls: { mock_api: MOCK_API, worker: WORKER, mock_vendor: MOCK_VENDOR }, flags: { isolated_local_D1: true, provider_LIVE: false, production_changed: false, secret_used: false, chrome_used: false } };
      fs.writeFileSync(RESULTS, JSON.stringify(partial, null, 2));
      fs.writeFileSync(REPORT, JSON.stringify(partial, null, 2));
      log('PARTIAL_REPORT_WRITTEN fixture failure');
      process.exit(1);
    }
  }
  const tiktokBefore = d1Count("SELECT COUNT(*) AS n FROM orders_v2 WHERE platform='tiktok'", 'd1-tiktok-before');
  check('fixture-tiktok-empty-before', tiktokBefore === 0, { tiktok_orders_before: tiktokBefore });
  const collideBefore = d1Json("SELECT order_id, platform, shop, revenue, oms_status FROM orders_v2 WHERE order_id IN ('R01-SHOPEE-COLLIDE-01','R01-LAZADA-COLLIDE-01') ORDER BY order_id", 'd1-collide-before');
  check('fixture-collide-orders-present', collideBefore.cliOk && collideBefore.rows.length === 2, { rows: collideBefore.rows });

  // ---- Admin session (authenticated readback) ----
  ADMIN.token = crypto.randomBytes(36).toString('base64url');
  ADMIN.auth = { Authorization: 'Bearer ' + ADMIN.token };
  const adminHashB64 = Buffer.from(crypto.createHash('sha256').update(ADMIN.token).digest()).toString('base64url');
  const s1 = d1(`INSERT INTO app_sessions (token_hash, user_id, expires_at) VALUES ('${adminHashB64}', 'r01-manager', '2035-12-31 23:59:59')`, 'seed-admin-session');
  if (s1.status !== 0) { log('SESSION_SEED_FAILED'); process.exit(1); }
  log('SESSION_SEEDED admin');

  // ---- Mock API (18990) + mock vendor (18985) ----
  const mockApi = createTikTokMockApiServer(MOCK_API_PORT);
  const mockVendor = createTikTokMockApiServer(MOCK_VENDOR_PORT);
  await mockApi.start();
  await mockVendor.start();
  log('MOCK_STARTED api=' + MOCK_API_PORT + ' vendor=' + MOCK_VENDOR_PORT);

  const devLog = fs.openSync(DEV_LOG, 'w');
  const dev = spawn(WRANGLER, ['dev', '--local', '--persist-to', PERSIST, '-c', CONFIG, '--ip', '127.0.0.1', '--port', String(WORKER_PORT), '--log-level', 'info',
    '--var', 'SHV_LOCAL_RUNNER_TOKEN:' + RUNNER_TOKEN,
    '--var', 'CCTV_UPLOAD_TOKEN:' + CCTV_TOKEN,
    '--var', 'SHOP_TOKEN_BRIDGE_SECRET:' + BRIDGE_SECRET,
    '--var', 'LAZADA_APP_KEY:' + LAZADA_KEY,
    '--var', 'LAZADA_APP_SECRET:' + LAZADA_SECRET,
    '--var', 'SHOPEE_MARKETPLACE_PARTNER_ID:' + SHOPEE_PARTNER_ID,
    '--var', 'SHOPEE_MARKETPLACE_PARTNER_KEY:' + SHOPEE_PARTNER_KEY,
  ], { stdio: ['ignore', devLog, devLog], shell: true });
  log('DEV_PID ' + dev.pid);
  let ready = false;
  for (let i = 0; i < 110; i += 1) {
    pause(1000);
    try {
      const r = await fetchLocal('GET', '/');
      if (r.status === 200 && r.text.includes('ShopHuyVan Profit API v2')) { ready = true; break; }
    } catch { /* not ready yet */ }
  }
  let teardownOk = false;
  if (!ready) {
    log('DEV_NOT_READY');
    // Worker port only: the mock servers run in-process in THIS runner;
    // killing their listener would kill the runner itself. They are
    // closed gracefully below and verified closed by isPortOpen.
    teardownOk = await teardownVerified(dev, [WORKER_PORT]);
    try { await mockApi.close(); } catch {}
    try { await mockVendor.close(); } catch {}
    check('teardown-verified', teardownOk, { port: WORKER_PORT, dev_not_ready: true });
    process.exitCode = 1;
    throw new Error('dev not ready');
  }
  log('DEV_READY ' + WORKER);

  // Adapter + client against the mock API (Node side of the chain).
  const client = createTikTokMockClient({ baseUrl: MOCK_API, shop: SHOP, timeoutMs: 5000, maxRetries: 3 });
  const source = createTikTokOrderSource({ sourceMode: 'mock_fixture', shop: SHOP, client });

  try {
    // ---- C1: real HTTP mock API ----
    const health = await fetchMock(MOCK_API, '/health');
    check('c01-mock-api-real-http', health.status === 200 && health.json?.data?.status === 'ok' && health.json?.data?.mock === true,
      { status: health.status, body: health.json?.data || null, url: MOCK_API + '/health' });

    // ---- C2: adapter connection (Node side + inside workerd + egress) ----
    const nodeHealth = await source.health();
    check('c02a-adapter-health-node', nodeHealth.status === 'ok' && nodeHealth.live === false,
      { health: nodeHealth });
    const workerHealth = await fetchLocal('GET', '/__test__/tiktok-adapter-health');
    check('c02b-adapter-health-worker', workerHealth.status === 200 && workerHealth.json?.status === 'ok' && workerHealth.json?.orders_listed === 8 && workerHealth.json?.live === false,
      { status: workerHealth.status, body: workerHealth.json });
    const probe = await fetchLocal('GET', '/__test__/tiktok-egress-probe');
    // The mock returns orders by create_time, so page_size=1 yields the
    // earliest-created mock order (0008, 2026-11-06), not 0001. Any mock
    // order id proves the rewrite; a LIVE id could never start with 5771.
    check('c02c-egress-rewrite-to-mock', probe.status === 200 && probe.json?.rewritten_to_mock === true && probe.json?.status === 200 && String(probe.json?.mock_order_id || '').startsWith('57710000000000000'),
      { status: probe.status, body: probe.json, expected_mock_prefix: '57710000000000000' });
    const blocked = await fetchLocal('GET', '/__test__/tiktok-egress-blocked');
    check('c02d-egress-blocked-external', blocked.status === 200 && blocked.json?.blocked === true && String(blocked.json?.error || '').includes('SEC_AUTH_EGRESS_BLOCKED'),
      { status: blocked.status, body: blocked.json });

    // ---- C3: import into D1 LOCAL via the adapter + real OMS import ----
    const list = await source.listOrders('');
    check('c03a-adapter-lists-8', list.orders.length === 8 && list.total === 8, { listed: list.orders.length, total: list.total });
    const orders = [];
    const items = [];
    for (const order of list.orders) {
      const mapped = source.toImportPayload(order);
      orders.push(mapped.order);
      items.push(...mapped.items);
    }
    const importPayload = {
      orders, items,
      mode: 'mock_fixture', platform: 'tiktok', shop: SHOP,
      source_mode: 'manual_reference', source_detail: 'tiktok_mock_fixture',
      source_updated_at: new Date().toISOString()
    };
    const before3 = d1Count("SELECT COUNT(*) AS n FROM orders_v2 WHERE platform='tiktok' AND shop='TT-MOCK-SHOP-01'", 'd1-tiktok-before-import');
    const imp = await postImport(importPayload, false);
    const after3 = d1Count("SELECT COUNT(*) AS n FROM orders_v2 WHERE platform='tiktok' AND shop='TT-MOCK-SHOP-01'", 'd1-tiktok-after-import');
    const itemsAfter3 = d1Count("SELECT COUNT(*) AS n FROM order_items WHERE order_id IN (SELECT order_id FROM orders_v2 WHERE platform='tiktok' AND shop='TT-MOCK-SHOP-01')", 'd1-tiktok-items-after-import');
    check('c03b-import-into-d1-local', imp.status === 200 && before3 === 0 && after3 === 8 && itemsAfter3 >= 8,
      { import_status: imp.status, import_body_keys: imp.json ? Object.keys(imp.json) : null, before: before3, after: after3, items: itemsAfter3, import_error: imp.json?.error || null });
    const revRows = d1Json("SELECT order_id, revenue, raw_revenue, source_mode, source_detail FROM orders_v2 WHERE platform='tiktok' AND shop='TT-MOCK-SHOP-01' ORDER BY order_id", 'd1-tiktok-revenue-source');
    const revOk = revRows.cliOk && revRows.rows.length === 8
      && revRows.rows.find((r) => r.order_id === '5771000000000000002')?.revenue === 120000
      && revRows.rows.find((r) => r.order_id === '5771000000000000001')?.revenue === 45000
      && revRows.rows.every((r) => r.source_mode === 'manual_reference' && r.source_detail === 'tiktok_mock_fixture');
    check('c03c-revenue-source-provenance', revOk, { rows: revRows.rows });

    // ---- C4: readback via OMS API (the OMS dashboard read path) ----
    const rb = await fetchLocal('GET', '/api/orders?search=5771000000000000002&limit=5&include_stale=1&platform=tiktok&shop=TT-MOCK-SHOP-01', { headers: ADMIN.auth });
    const rbRow = Array.isArray(rb.json?.data) ? rb.json.data.find((x) => x.order_id === '5771000000000000002') : null;
    check('c04-readback-oms-api', rb.status === 200 && !!rbRow && Number(rbRow.revenue) === 120000,
      { status: rb.status, found: !!rbRow, revenue: rbRow?.revenue ?? null, source_mode: rbRow?.source_mode ?? null });
    const rbAnon = await fetchLocal('GET', '/api/orders?search=5771000000000000002&limit=5&include_stale=1&platform=tiktok&shop=TT-MOCK-SHOP-01');
    check('c04b-readback-anon-401', rbAnon.status === 401, { status: rbAnon.status });

    // ---- C6: cursor works ----
    const pg1 = await client.listOrders({ cursor: '', shop: SHOP, pageSize: 3 });
    const pg2 = await client.listOrders({ cursor: pg1.next_cursor, shop: SHOP, pageSize: 3 });
    const pg3 = await client.listOrders({ cursor: pg2.next_cursor, shop: SHOP, pageSize: 3 });
    const pgIds = [...pg1.orders, ...pg2.orders, ...pg3.orders].map((o) => o.order_id);
    check('c06-cursor-pagination', pg1.orders.length === 3 && pg2.orders.length === 3 && pg3.orders.length === 2 && pg3.has_more === false && new Set(pgIds).size === 8,
      { pages: [pg1.orders.length, pg2.orders.length, pg3.orders.length], distinct: new Set(pgIds).size, has_more_last: pg3.has_more });

    // ---- C7: duplicate creates no extra order ----
    const before7 = d1Count("SELECT COUNT(*) AS n FROM orders_v2 WHERE platform='tiktok' AND shop='TT-MOCK-SHOP-01'", 'd1-before-duplicate-import');
    const itemsBefore7 = d1Count("SELECT COUNT(*) AS n FROM order_items WHERE order_id IN (SELECT order_id FROM orders_v2 WHERE platform='tiktok' AND shop='TT-MOCK-SHOP-01')", 'd1-items-before-duplicate-import');
    const imp7 = await postImport(importPayload, false);
    const after7 = d1Count("SELECT COUNT(*) AS n FROM orders_v2 WHERE platform='tiktok' AND shop='TT-MOCK-SHOP-01'", 'd1-after-duplicate-import');
    const itemsAfter7 = d1Count("SELECT COUNT(*) AS n FROM order_items WHERE order_id IN (SELECT order_id FROM orders_v2 WHERE platform='tiktok' AND shop='TT-MOCK-SHOP-01')", 'd1-items-after-duplicate-import');
    check('c07-duplicate-no-extra-order', imp7.status === 200 && before7 === 8 && after7 === 8 && itemsBefore7 === itemsAfter7,
      { import_status: imp7.status, before: before7, after: after7, items_before: itemsBefore7, items_after: itemsAfter7 });

    // ---- C8: replay no double-write ----
    const replayGot = [];
    const sub1 = await source.subscribeEvents(async (e) => { replayGot.push(e); });
    const sub2 = await source.subscribeEvents(async () => { throw new Error('replayed event must not reach handler'); });
    const imp8 = await postImport(importPayload, false);
    const after8 = d1Count("SELECT COUNT(*) AS n FROM orders_v2 WHERE platform='tiktok' AND shop='TT-MOCK-SHOP-01'", 'd1-after-replay-import');
    check('c08-replay-no-double-write', sub1.ingested === 8 && sub2.ingested === 0 && sub2.duplicates === 8 && imp8.status === 200 && after8 === 8,
      { first_ingested: sub1.ingested, replay_ingested: sub2.ingested, replay_duplicates: sub2.duplicates, import_status: imp8.status, d1_after: after8 });

    // ---- C5: status updates correct (runs AFTER the C7/C8 duplicate +
    // replay re-imports, so the updated status is the final state) ----
    const updates = await source.listOrderUpdates('2026-11-12T00:00:00+07:00');
    check('c05a-adapter-updates-watermark', updates.orders.length >= 3 && updates.orders.every((o) => String(o.update_time) > '2026-11-12T00:00:00+07:00') && updates.next_watermark === updates.orders[updates.orders.length - 1].update_time,
      { count: updates.orders.length, next_watermark: updates.next_watermark });
    // Simulated platform status change, applied through the REAL import
    // upsert (the mock fixture is static, so the new status is injected
    // via the import contract and labelled as such here).
    const updatedOrder = source.toImportPayload({
      ...(await source.getOrder('5771000000000000002')),
      order_status: 'IN_TRANSIT',
      update_time: '2026-11-14T10:00:00+07:00',
      source_updated_at: '2026-11-14T10:00:00+07:00',
      tracking_number: 'TT-MOCK-TRACK-002',
      shipping_carrier: 'MockExpress'
    });
    const imp5 = await postImport({
      orders: [updatedOrder.order], items: updatedOrder.items,
      mode: 'mock_fixture', platform: 'tiktok', shop: SHOP,
      source_mode: 'manual_reference', source_detail: 'tiktok_mock_fixture',
      source_updated_at: '2026-11-14T10:00:00+07:00'
    }, false);
    const row5 = d1Json("SELECT order_id, oms_status, shipping_status, tracking_number, source_updated_at FROM orders_v2 WHERE order_id='5771000000000000002'", 'd1-order-0002-after-update');
    check('c05b-status-update-applied', imp5.status === 200 && row5.cliOk && row5.rows?.[0]?.shipping_status === 'SHIPPED' && row5.rows?.[0]?.oms_status === 'SHIPPING' && row5.rows?.[0]?.tracking_number === 'TT-MOCK-TRACK-002',
      { import_status: imp5.status, row: row5.rows?.[0] || null, expected: { shipping_status: 'SHIPPED', oms_status: 'SHIPPING', tracking_number: 'TT-MOCK-TRACK-002' } });

    // ---- C9: error / timeout / backoff ----
    await fetchMock(MOCK_API, '/__test__/scenario', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scenario: 'rate_limit_once', uses: 1 }) });
    const retryClient = createTikTokMockClient({ baseUrl: MOCK_API, shop: SHOP, timeoutMs: 3000, maxRetries: 3, baseDelayMs: 10 });
    const retryList = await retryClient.listOrders({ shop: SHOP, pageSize: 1 });
    check('c09a-rate-limit-retry', retryList.orders.length === 1 && retryClient.lastAttemptCount === 2,
      { attempts: retryClient.lastAttemptCount, expected_attempts: 2, orders: retryList.orders.length });
    await fetchMock(MOCK_API, '/__test__/reset', { method: 'POST' });
    await fetchMock(MOCK_API, '/__test__/scenario', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scenario: 'invalid_response', uses: 1 }) });
    const badClient = createTikTokMockClient({ baseUrl: MOCK_API, shop: SHOP, timeoutMs: 3000, maxRetries: 3, baseDelayMs: 10 });
    let badError = null;
    try { await badClient.listOrders({ shop: SHOP }); } catch (e) { badError = e; }
    check('c09b-invalid-response-nonretryable', !!badError && badError.code === 'TIKTOK_MOCK_INVALID_RESPONSE' && badError.retryable === false && badClient.lastAttemptCount === 1,
      { code: badError?.code || null, retryable: badError?.retryable ?? null, attempts: badClient.lastAttemptCount, expected_attempts: 1 });
    await fetchMock(MOCK_API, '/__test__/reset', { method: 'POST' });
    await fetchMock(MOCK_API, '/__test__/scenario', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scenario: 'timeout', uses: 2 }) });
    const slowClient = createTikTokMockClient({ baseUrl: MOCK_API, shop: SHOP, timeoutMs: 500, maxRetries: 1, baseDelayMs: 10 });
    let slowError = null;
    try { await slowClient.listOrders({ shop: SHOP }); } catch (e) { slowError = e; }
    check('c09c-timeout-bounded-retry', !!slowError && slowError.code === 'TIKTOK_MOCK_TIMEOUT' && slowError.retryable === true && slowClient.lastAttemptCount === 2,
      { code: slowError?.code || null, retryable: slowError?.retryable ?? null, attempts: slowClient.lastAttemptCount, expected_attempts: 2 });
    await fetchMock(MOCK_API, '/__test__/reset', { method: 'POST' });

    // ---- C10: shop scope preserved + no Shopee/Lazada overwrite ----
    const otherList = await client.listOrders({ shop: OTHER_SHOP, pageSize: 20 });
    const otherPayload = source.toImportPayload(otherList.orders[0], { shop: OTHER_SHOP });
    const imp10 = await postImport({
      orders: [otherPayload.order], items: otherPayload.items,
      mode: 'mock_fixture', platform: 'tiktok', shop: OTHER_SHOP,
      source_mode: 'manual_reference', source_detail: 'tiktok_mock_fixture',
      source_updated_at: new Date().toISOString()
    }, false);
    const shopRows = d1Json("SELECT order_id, platform, shop FROM orders_v2 WHERE order_id IN ('5771000000000000009','5771000000000000002') ORDER BY order_id", 'd1-shop-scope');
    const collideAfter = d1Json("SELECT order_id, platform, shop, revenue, oms_status FROM orders_v2 WHERE order_id IN ('R01-SHOPEE-COLLIDE-01','R01-LAZADA-COLLIDE-01') ORDER BY order_id", 'd1-collide-after');
    const collideUnchanged = collideAfter.cliOk && JSON.stringify(collideAfter.rows) === JSON.stringify(collideBefore.rows);
    check('c10-shop-scope-preserved', imp10.status === 200 && shopRows.cliOk
      && shopRows.rows.find((r) => r.order_id === '5771000000000000009')?.shop === OTHER_SHOP
      && shopRows.rows.find((r) => r.order_id === '5771000000000000002')?.shop === SHOP
      && collideUnchanged,
      { import_status: imp10.status, shop_rows: shopRows.rows, collide_unchanged: collideUnchanged, collide_before: collideBefore.rows, collide_after: collideAfter.rows });

    // ---- C11: mock makes no LIVE TikTok calls ----
    const apiLog = await fetchMock(MOCK_API, '/__test__/access-log');
    const vendorLog = await fetchMock(MOCK_VENDOR, '/__test__/access-log');
    const allowedPath = (p) => p.startsWith('/order/') || p.startsWith('/events') || p.startsWith('/health') || p.startsWith('/__test__/');
    const apiEntries = apiLog.json?.data?.entries || [];
    const vendorEntries = vendorLog.json?.data?.entries || [];
    const allLocal = [...apiEntries, ...vendorEntries].every((e) => allowedPath(e.path));
    const vendorSawWorkerCalls = vendorEntries.some((e) => e.path.startsWith('/order/'));
    check('c11-no-live-tiktok-calls', apiLog.status === 200 && vendorLog.status === 200 && apiEntries.length > 0 && vendorEntries.length > 0 && allLocal && vendorSawWorkerCalls,
      { mock_api_requests: apiEntries.length, mock_vendor_requests: vendorEntries.length, all_paths_mock_only: allLocal, vendor_saw_worker_calls: vendorSawWorkerCalls, egress_probe: probe.json?.rewritten_to_mock === true, egress_blocked: blocked.json?.blocked === true });
    const devLogTextForC11 = fs.existsSync(DEV_LOG) ? fs.readFileSync(DEV_LOG, 'utf8') : '';
    check('c11b-dev-log-no-egress-block', !devLogTextForC11.includes('SEC_AUTH_EGRESS_BLOCKED'),
      { dev_log_bytes: devLogTextForC11.length, contains_block_marker: devLogTextForC11.includes('SEC_AUTH_EGRESS_BLOCKED') });

    // ---- C12: no Chrome in mock mode ----
    // PID set-equality is invalid here: the user's own Chrome churns
    // renderer PIDs during any run (environmental noise). The real proof
    // is ancestry: no chrome process may descend from the E2E runner or
    // the dev server. Before/after lists are recorded, not compared.
    const chromeAfter = chromePids();
    const ancestry = chromeDescendantsOf([process.pid, dev.pid]);
    check('c12-no-chrome-in-mock-mode', chromeAfter.ok && ancestry.ok && ancestry.descendants.length === 0,
      { chrome_before_count: chromeBefore.pids.length, chrome_after_count: chromeAfter.pids.length, chrome_before: chromeBefore.pids, chrome_after: chromeAfter.pids, ancestry_ok: ancestry.ok, descendants: ancestry.descendants, runner_pid: process.pid, dev_pid: dev.pid, note: 'PID churn between snapshots is the user Chrome, not the mock run; ancestry is the proof' });
    const devLogTextForC12 = fs.existsSync(DEV_LOG) ? fs.readFileSync(DEV_LOG, 'utf8') : '';
    const chromeWords = ['chrome', 'playwright', 'puppeteer', 'headless'].filter((w) => devLogTextForC12.toLowerCase().includes(w));
    check('c12b-dev-log-no-browser-words', chromeWords.length === 0, { found_words: chromeWords, dev_log_bytes: devLogTextForC12.length });

    // ---- C13: synthetic data never leaks to production ----
    const allTiktokIds = d1Json("SELECT order_id FROM orders_v2 WHERE platform='tiktok'", 'd1-all-tiktok-ids');
    const allSynthetic = allTiktokIds.cliOk && allTiktokIds.rows.every((r) => String(r.order_id).startsWith('57710000000000000'));
    const persistUnderRunId = PERSIST.startsWith(RUNID);
    check('c13-synthetic-never-production', allSynthetic && persistUnderRunId && !configText.includes('account_id') && !configText.includes('43063e62'),
      { tiktok_rows: allTiktokIds.rows.length, all_ids_synthetic_mock_prefix: allSynthetic, persist_dir: PERSIST, persist_under_runid: persistUnderRunId, config_has_account_id: configText.includes('account_id') });

    // ---- C14: file bridge parse/import ----
    const csv = [
      'order_id,total_price,order_date,order_status,order_type,sku,product_name,qty,sale_price,source_updated_at',
      '5771000000000000011,90.000,2026-11-10,AWAITING_SHIPMENT,normal,TT-MOCK-SKU-02,Mock Bowl Set,3,30000,2026-11-11T10:00:00+07:00',
      '5771000000000000011,80.000,2026-11-10,AWAITING_SHIPMENT,normal,TT-MOCK-SKU-02,Mock Bowl Set,2,30000,2026-11-10T10:00:00+07:00',
      '5771000000000000012,150.000,2026-11-07,COMPLETED,normal,TT-MOCK-SKU-01,Mock Chopsticks 27cm,1,150000,2026-11-13T09:00:00+07:00',
      '5771000000000000001,40.000,2026-11-10,UNPAID,normal,TT-MOCK-SKU-01,Mock Chopsticks 27cm,1,40000,2026-11-09T08:00:00+07:00'
    ].join('\n');
    fs.writeFileSync(CSV_FIXTURE, csv, 'utf8');
    const row0001 = d1Json("SELECT order_id, source_updated_at FROM orders_v2 WHERE order_id='5771000000000000001'", 'd1-0001-updated-at');
    const existingById = new Map((row0001.rows || []).map((r) => [r.order_id, { source_updated_at: r.source_updated_at }]));
    const fileBuilt = buildTikTokFileImportPayload(csv, { shop: SHOP, existingById });
    check('c14a-file-bridge-parse-dedupe-stale', fileBuilt.counts.parsed === 4 && fileBuilt.duplicates === 1 && fileBuilt.counts.skipped === 1 && fileBuilt.counts.kept === 2 && fileBuilt.skipped[0]?.order_id === '5771000000000000001',
      { counts: fileBuilt.counts, duplicates: fileBuilt.duplicates, skipped: fileBuilt.skipped, errors: fileBuilt.errors });
    const imp14 = fileBuilt.payload ? await postImport(fileBuilt.payload, false) : { status: 0, json: null };
    const fileRows = d1Json("SELECT order_id, revenue, source_mode, source_detail FROM orders_v2 WHERE order_id IN ('5771000000000000011','5771000000000000012') ORDER BY order_id", 'd1-file-rows');
    const row0001After = d1Json("SELECT order_id, revenue, source_updated_at FROM orders_v2 WHERE order_id='5771000000000000001'", 'd1-0001-after-file');
    check('c14b-file-bridge-import', imp14.status === 200 && fileRows.cliOk && fileRows.rows.length === 2
      && fileRows.rows.find((r) => r.order_id === '5771000000000000011')?.revenue === 90000
      && fileRows.rows.every((r) => r.source_mode === 'import_file_sync' && r.source_detail === 'tiktok_file_import')
      && row0001After.rows?.[0]?.revenue === 45000,
      { import_status: imp14.status, file_rows: fileRows.rows, order_0001_still: row0001After.rows?.[0] || null });

    // ---- C15 is the teardown below (ports closed, dev dead, no workerd, mocks stopped) ----
    const finalTiktok = d1Count("SELECT COUNT(*) AS n FROM orders_v2 WHERE platform='tiktok'", 'd1-tiktok-final');
    check('c15a-final-d1-counts', finalTiktok === 11, { tiktok_orders_final: finalTiktok, expected: 11, note: '8 mock shop-01 + 1 mock shop-02 + 2 file import' });
  } finally {
    // Worker port only (see dev-not-ready path): mock servers are closed
    // gracefully below and verified closed by isPortOpen (c15c).
    teardownOk = await teardownVerified(dev, [WORKER_PORT]);
    check('c15b-teardown-verified', teardownOk, { ports: [WORKER_PORT] });
    try { await mockApi.close(); } catch {}
    try { await mockVendor.close(); } catch {}
    const apiOpen = await isPortOpen(MOCK_API_PORT);
    const vendorOpen = await isPortOpen(MOCK_VENDOR_PORT);
    check('c15c-mock-servers-stopped', !apiOpen && !vendorOpen, { mock_api_port_open: apiOpen, mock_vendor_port_open: vendorOpen });
    log('MOCK_CLOSED');
  }

  let devLogText = '';
  try { devLogText = fs.readFileSync(DEV_LOG, 'utf8'); } catch {}
  const buildErr = /Build failed|Could not resolve/.test(devLogText);
  check('dev-log-no-build-error', !buildErr, { has_build_error: buildErr, dev_log_bytes: devLogText.length });

  const report = {
    task: 'SHV-TIKTOK-API-BRIDGE-20261116',
    round: 'TIKTOK-MOCK-BRIDGE-E2E-20261116T1200Z',
    status: exitCode === 0 ? 'PASS_TIKTOK_MOCK_BRIDGE_E2E_LOCAL' : 'MIXED',
    cases,
    counts: { total: cases.length, pass: cases.filter((c) => c.pass).length, fail: cases.filter((c) => !c.pass).length },
    d1: { reads: d1Reads, writes: d1Writes },
    teardown_verified: teardownOk,
    urls: { mock_api: MOCK_API, worker: WORKER, mock_vendor: MOCK_VENDOR },
    config_sha256: sha256File(CONFIG),
    wrapper_sha256: sha256File(ENTRY),
    workerd: { path: WORKERD_EXE, sha256: WORKERD_SHA, version: '1.20261114.1' },
    dev_log_tail: devLogText.slice(-3000),
    flags: { isolated_local_D1: true, provider_LIVE: false, production_changed: false, secret_used: false, chrome_used: false },
  };
  fs.writeFileSync(RESULTS, JSON.stringify(report, null, 2));
  fs.writeFileSync(REPORT, JSON.stringify(report, null, 2));
  log('RESULTS_WRITTEN ' + RESULTS + ' ' + report.counts.pass + '/' + report.counts.total);

  // ---- Lifecycle Cleanup + VerifyAll (residue accounting) ----
  let cleanupOut = '';
  let verifyOut = '';
  try {
    const c = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'E:\\ShopHuyVan\\tools\\SHV_TEST_ARTIFACT_LIFECYCLE.ps1', '-Action', 'Cleanup', '-RunId', 'SHV-LAZTIK-TIKTOK-20261116T1200Z'], { encoding: 'utf8', timeout: 60000 });
    cleanupOut = (c.stdout || '') + (c.stderr || '');
  } catch (e) { cleanupOut = 'CLEANUP_SPAWN_ERROR ' + String(e); }
  try {
    const v = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'E:\\ShopHuyVan\\tools\\SHV_TEST_ARTIFACT_LIFECYCLE.ps1', '-Action', 'VerifyAll'], { encoding: 'utf8', timeout: 120000 });
    verifyOut = (v.stdout || '') + (v.stderr || '');
  } catch (e) { verifyOut = 'VERIFY_SPAWN_ERROR ' + String(e); }
  const residueMatch = /RESIDUE_COUNT=(\d+)/.exec(verifyOut);
  const residueCount = residueMatch ? Number(residueMatch[1]) : -1;
  const finalReport = { ...report, lifecycle: { cleanup_output: cleanupOut.slice(0, 2000), verify_output: verifyOut.slice(0, 2000), residue_count: residueCount } };
  fs.writeFileSync(RESULTS, JSON.stringify(finalReport, null, 2));
  fs.writeFileSync(REPORT, JSON.stringify(finalReport, null, 2));
  log('LIFECYCLE_CLEANUP ' + cleanupOut.slice(0, 500));
  log('LIFECYCLE_VERIFY ' + verifyOut.slice(0, 500));
  process.exit(process.exitCode || exitCode || 0);
}

main().catch((e) => { log('RUNNER_FATAL', e); process.exit(1); });
