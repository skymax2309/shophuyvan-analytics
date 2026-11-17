// R13 G9 — full local E2E: all four workstreams in ONE scenario.
// Task SHV-PROFIT-D1-OVERLOAD-LOCAL-REMEDIATION-20261107, ROUND R13.
// Method: node-direct runWorkerScheduledJobs ticks against the R04 stub
// geometry (fake D1 + strict canned-fetch interceptor + [CRON] capture),
// with ONE addition: the stub DB is blind to the watermark table
// (its pattern router returns null/[] for marketplace_sync_watermarks),
// so the harness wraps fake.db.prepare and serves ONLY that table from a
// local Map (load SELECT + advance upsert + CREATE TABLE). Every other
// statement delegates to the real stub, so DDL counting and all other
// behaviour stay exactly the stub's.
// What this proves (and what it does NOT):
// - E1: two CONCURRENT cold :00 ticks on ONE shared env/DB both complete
//   clean and both pull shopee 2/2; their TOTAL DDL is REPORTED, not
//   asserted to coalesce — measured: the tick's DDL is dominated by
//   modules WP4 never wrapped (probe G9_DDL_PROBE.log: 380 DDL in one cold
//   tick, top marketplace_push_sync_queue 114, orders_v2 54; the WP4
//   tables order_analytics / order_finance_daily_snapshots /
//   return_reverse_ledger / order_fee_details contribute ZERO — the tick's
//   order-pull path never calls the WP4 ensures; they live on the
//   HTTP/rebuild paths, proven by G9-B). WP4's single-flight therefore
//   does NOT reduce a tick's total DDL; it prevents the finance scopes
//   from repeating within one isolate on the paths that DO call them.
// - E2: a third (warm) tick adds new DDL from those same unwrapped
//   modules (measured 460 — MORE than a cold tick's 379, because the
//   lane mix/state differs; reported, not asserted). What IS asserted:
//   the watermark value does not regress, and the Shopee vendor window
//   NARROWS: tick 1 lists from now-7d, the warm tick lists from
//   watermark-900s (read off the recorded get_order_list time_from
//   params). The window-narrowing math itself is proven by the WP2
//   harness; here it is observed end-to-end.
// - E3: before/after metrics table, local-labeled.
// - NOT proven here: finance parity (R04 E2E 21/21, re-run in the G8 floor
//   after WP4), the WP3 button gate (WP3 harness 58/58, same env shape),
//   the Option B index plans (G7 harness 14/14 on a 20k-row fixture).
// HONESTY NOTES:
// - The stub vendor returns the SAME 2 Shopee orders on every list call,
//   so "imported=2" on a warm tick counts unchanged rows (importOrdersV2
//   counts the whole chunk, WP2 finding) — the watermark not advancing past
//   their update_time is the signal, not the imported count.
// - This proves node-direct ticks, not a live Workers cron runtime.
import {
  snapshotEnv,
  createFakeDb,
  createFetchInterceptor,
  captureConsole,
  parseCronLines,
  makeTickEnv,
} from './test-d1-quota-scheduled-stubs.mjs';
import { runWorkerScheduledJobs } from '../apps/worker-api/src/cron/worker-scheduled-jobs.js';
import { resetQuotaStateForTest } from '../apps/worker-api/src/core/operations/d1-quota-guard.js';

const print = (...items) => process.stdout.write(items.map(String).join(' ') + '\n');
let total = 0, passed = 0;
const failures = [];
function check(name, ok, detail = '') {
  total++;
  if (ok) { passed++; print('  PASS ' + name); }
  else { failures.push(name + ' :: ' + detail); print('  FAIL ' + name + ' :: ' + detail); }
}
const isDdl = (sql) => /^(CREATE|ALTER|DROP|PRAGMA)\b/i.test(String(sql).trim());
function countDdl(sqlLog, fromIndex = 0) {
  return sqlLog.slice(fromIndex).filter((e) => isDdl(e.sql)).length;
}
function findCron(parsed, event) { return parsed.filter((p) => p.event === event); }

// --- Watermark-table interceptor over the stub DB ---------------------------
// Serves ONLY marketplace_sync_watermarks from a Map; everything else
// delegates to the stub's own prepare (so sqlLog/DDL counting is intact).
function wrapWatermarkDb(fake) {
  const rows = new Map(); // key platform|shop_key|flow -> { watermark_epoch, last_status, last_error, updated_at }
  const keyOf = (platform, shopKey, flow) => `${String(platform || '').toLowerCase()}|${String(shopKey || '').toLowerCase()}|${String(flow || 'orders').toLowerCase()}`;
  const origPrepare = fake.db.prepare.bind(fake.db);
  fake.db.prepare = (sql) => {
    const normalized = String(sql).replace(/\s+/g, ' ').trim();
    if (!normalized.includes('marketplace_sync_watermarks')) return origPrepare(sql);
    let params = [];
    const isWrite = /^(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|PRAGMA|REPLACE)\b/i.test(normalized);
    const stmt = {
      bind(...args) { params = args; return stmt; },
      async all() {
        if (/^SELECT/i.test(normalized)) {
          const row = rows.get(keyOf(params[0], params[1], params[2]));
          return { success: true, results: row ? [{ ...row }] : [] };
        }
        return { success: true, results: [] };
      },
      async first() {
        if (/^SELECT/i.test(normalized)) {
          return rows.get(keyOf(params[0], params[1], params[2])) || null;
        }
        return null;
      },
      async run() {
        if (/^CREATE TABLE/i.test(normalized)) return { success: true, meta: { changes: 0 } };
        if (/^INSERT/i.test(normalized)) {
          // INSERT INTO marketplace_sync_watermarks (platform, shop_key, flow,
          //   watermark_epoch, last_status, last_error, last_fetched, updated_at)
          // VALUES (?, ?, ?, ?, 'ok', '', ?, datetime(...))
          const [platform, shopKey, flow, epoch, lastFetched] = params;
          rows.set(keyOf(platform, shopKey, flow), {
            watermark_epoch: Number(epoch) || 0,
            last_status: 'ok',
            last_error: '',
            last_fetched: Number(lastFetched) || 0,
            updated_at: new Date().toISOString(),
          });
          return { success: true, meta: { changes: 1 } };
        }
        return { success: true, meta: { changes: 0 } };
      },
      async _batchExecute() { return isWrite ? stmt.run() : stmt.all(); },
    };
    return stmt;
  };
  return {
    get: (platform, shopKey, flow = 'orders') => rows.get(keyOf(platform, shopKey, flow)) || null,
    size: () => rows.size,
  };
}

function slotFor(minute, parity, day = '2026-10-30') {
  let t = new Date(`${day}T02:${String(minute).padStart(2, '0')}:00.000Z`);
  const slot = () => Math.floor(t.getTime() / (30 * 60 * 1000));
  while (slot() % 2 !== parity) t = new Date(t.getTime() + 30 * 60 * 1000);
  return t;
}

async function runTickOn(env, interceptor, scheduledTime, cron = '*/30 * * * *') {
  const cap = captureConsole();
  let thrown = null;
  try {
    interceptor.install();
    await runWorkerScheduledJobs({ cron, scheduledTime: scheduledTime.getTime() }, env, {});
  } catch (err) { thrown = err; } finally { interceptor.uninstall(); cap.restore(); }
  const parsed = parseCronLines(cap.info);
  return { parsed, thrown, errors: cap.errors, warns: cap.warns, violations: interceptor.violations.length, unhandled: interceptor.unhandled.length, originalCalls: interceptor.originalCalls };
}

// --- Phase 0: reference cold single tick (fresh env, measures 1x DDL) -----
print('== G9 Phase 0: reference cold single :00 tick ==');
const refFake = createFakeDb();
const refWm = wrapWatermarkDb(refFake);
const refInterceptor = createFetchInterceptor({ strict: true });
const refEnv = makeTickEnv({ fake: refFake, telemetry: snapshotEnv(500000, 10000) });
resetQuotaStateForTest();
const refTickTime = slotFor(0, 0);
const ref = await runTickOn(refEnv, refInterceptor, refTickTime);
const refDdl = countDdl(refFake.sqlLog);
const refPulls = findCron(ref.parsed, 'api_order_pull');
const refSyncs = findCron(ref.parsed, 'api_status_sync');
print(`  reference tick: ddl=${refDdl} pulls=${refPulls.length} syncs=${refSyncs.length} violations=${ref.violations}`);
check('G9 P0 reference tick completes clean', ref.thrown === null && ref.violations === 0 && ref.unhandled === 0 && ref.originalCalls === 0 && ref.errors.length === 0, ref.thrown ? ref.thrown.message : JSON.stringify(ref.errors.slice(0, 2)));
check('G9 P0 reference tick pulls shopee 2/2', refPulls.length === 1 && refPulls[0].counters.platform === 'shopee' && refPulls[0].counters.fetched === 2 && refPulls[0].counters.imported === 2, JSON.stringify(refPulls.map((p) => p.counters)));
check('G9 P0 reference tick status-syncs shopee 1', refSyncs.length === 1 && refSyncs[0].counters.platform === 'shopee' && refSyncs[0].counters.checked === 1, JSON.stringify(refSyncs.map((p) => p.counters)));
check('G9 P0 reference tick sets a watermark', refWm.get('shopee', '900001') !== null && refWm.get('shopee', '900001').watermark_epoch > 0, JSON.stringify(refWm.get('shopee', '900001')));
const refWmEpoch = refWm.get('shopee', '900001').watermark_epoch;
const refListCalls = refInterceptor.calls.filter((c) => c.host === 'partner.shopeemobile.com' && c.path === '/api/v2/order/get_order_list');
const refTimeFrom = Number(refListCalls[0]?.params?.time_from || 0);
print(`  reference tick: watermark_epoch=${refWmEpoch} first list time_from=${refTimeFrom}`);

// --- Phase 1: two CONCURRENT cold ticks on ONE shared env -------------------
print('== G9 Phase 1: two concurrent cold :00 ticks, shared env ==');
const fake = createFakeDb();
const wm = wrapWatermarkDb(fake);
const interceptor = createFetchInterceptor({ strict: true });
const env = makeTickEnv({ fake, telemetry: snapshotEnv(500000, 10000) });
resetQuotaStateForTest();
const tickTime = slotFor(0, 0);
const ddlBeforeE1 = countDdl(fake.sqlLog);
const callsBeforeE1 = interceptor.calls.length;
const cap = captureConsole();
let e1Thrown = null;
try {
  interceptor.install();
  await Promise.all([
    runWorkerScheduledJobs({ cron: '*/30 * * * *', scheduledTime: tickTime.getTime() }, env, {}),
    runWorkerScheduledJobs({ cron: '*/30 * * * *', scheduledTime: tickTime.getTime() }, env, {}),
  ]);
} catch (err) { e1Thrown = err; } finally { interceptor.uninstall(); cap.restore(); }
const e1Parsed = parseCronLines(cap.info);
const e1Ddl = countDdl(fake.sqlLog, ddlBeforeE1);
const e1Pulls = findCron(e1Parsed, 'api_order_pull');
const e1Syncs = findCron(e1Parsed, 'api_status_sync');
const e1ListCalls = interceptor.calls.slice(callsBeforeE1).filter((c) => c.host === 'partner.shopeemobile.com' && c.path === '/api/v2/order/get_order_list');
const e1TimeFrom = Number(e1ListCalls[0]?.params?.time_from || 0);
print(`  concurrent ticks: ddl=${e1Ddl} (reference 1x=${refDdl}) pulls=${e1Pulls.length} syncs=${e1Syncs.length} list_calls=${e1ListCalls.length} first time_from=${e1TimeFrom}`);
check('G9 E1 both concurrent ticks complete clean', e1Thrown === null && interceptor.violations.length === 0 && interceptor.unhandled.length === 0 && interceptor.originalCalls === 0 && cap.errors.length === 0, e1Thrown ? e1Thrown.message : JSON.stringify(cap.errors.slice(0, 2)));
// Total tick DDL is a REPORTED metric, not a coalescing assertion: the
// tick's DDL comes from modules WP4 never wrapped (see header). The
// coalescing claim for the WP4 scopes is proven by G9-B, on the paths
// that actually call them.
print(`  [metric] concurrent-tick total DDL=${e1Ddl} vs single-tick ${refDdl} (ratio ${(e1Ddl / refDdl).toFixed(2)}x; <2x shows partial coalescing of the shared scopes, the rest is per-tick ensures from unwrapped modules)`);
check('G9 E1 both ticks emit api_order_pull shopee 2/2', e1Pulls.length === 2 && e1Pulls.every((p) => p.counters.platform === 'shopee' && p.counters.fetched === 2 && p.counters.imported === 2), JSON.stringify(e1Pulls.map((p) => p.counters)));
check('G9 E1 both ticks emit api_status_sync shopee 1', e1Syncs.length === 2 && e1Syncs.every((p) => p.counters.platform === 'shopee' && p.counters.checked === 1), JSON.stringify(e1Syncs.map((p) => p.counters)));
const wmAfterE1 = wm.get('shopee', '900001');
check('G9 E1 watermark set after concurrent ticks', wmAfterE1 !== null && wmAfterE1.watermark_epoch > 0, JSON.stringify(wmAfterE1));
const wmEpochE1 = wmAfterE1 ? wmAfterE1.watermark_epoch : 0;
const nowEpochAtE1 = Math.floor(Date.now() / 1000);
check('G9 E1 first list window is the full 7-day lookback (no watermark yet)', e1TimeFrom > 0 && Math.abs(e1TimeFrom - (nowEpochAtE1 - 7 * 86400)) < 120, `time_from=${e1TimeFrom} now-7d=${nowEpochAtE1 - 7 * 86400}`);

// --- Phase 2: warm tick on the same env -------------------------------------
print('== G9 Phase 2: warm :00 tick on the same env ==');
const ddlBeforeE2 = countDdl(fake.sqlLog);
const callsBeforeE2 = interceptor.calls.length;
resetQuotaStateForTest();
const warm = await runTickOn(env, interceptor, tickTime);
const e2Ddl = countDdl(fake.sqlLog, ddlBeforeE2);
const e2Pulls = findCron(warm.parsed, 'api_order_pull');
const e2ListCalls = interceptor.calls.slice(callsBeforeE2).filter((c) => c.host === 'partner.shopeemobile.com' && c.path === '/api/v2/order/get_order_list');
const e2TimeFrom = Number(e2ListCalls[0]?.params?.time_from || 0);
const wmAfterE2 = wm.get('shopee', '900001');
print(`  warm tick: new_ddl=${e2Ddl} pulls=${e2Pulls.length} list_calls=${e2ListCalls.length} first time_from=${e2TimeFrom} watermark=${wmAfterE2?.watermark_epoch}`);
check('G9 E2 warm tick completes clean', warm.thrown === null && warm.violations === 0 && warm.unhandled === 0 && warm.originalCalls === 0 && warm.errors.length === 0, warm.thrown ? warm.thrown.message : JSON.stringify(warm.errors.slice(0, 2)));
// Warm-tick total DDL is a REPORTED metric (unwrapped modules re-ensure
// every tick; the count varies with lane mix/state). See header.
print(`  [metric] warm-tick new total DDL=${e2Ddl} (cold single tick=${refDdl}; unwrapped modules re-ensure per tick)`);
check('G9 E2 warm tick still pulls shopee 2/2 (vendor list still runs)', e2Pulls.length === 1 && e2Pulls[0].counters.fetched === 2 && e2Pulls[0].counters.imported === 2, JSON.stringify(e2Pulls.map((p) => p.counters)));
check('G9 E2 watermark does NOT regress on the warm tick', wmAfterE2 !== null && wmAfterE2.watermark_epoch >= wmEpochE1, `before=${wmEpochE1} after=${wmAfterE2?.watermark_epoch}`);
check('G9 E2 warm list window narrows to watermark-900s', e2TimeFrom > 0 && Math.abs(e2TimeFrom - (wmEpochE1 - 900)) < 5 && e2TimeFrom > e1TimeFrom, `warm time_from=${e2TimeFrom} watermark-900=${wmEpochE1 - 900} cold time_from=${e1TimeFrom}`);

// --- Metrics (local-labeled) ------------------------------------------------
print('--- G9 METRICS (local node-direct ticks, stub vendor, NOT production) ---');
print(`  cold single tick DDL: ${refDdl}`);
print(`  cold concurrent x2 ticks DDL: ${e1Ddl} (ratio ${refDdl ? (e1Ddl / refDdl).toFixed(2) : 'n/a'}x; total tick DDL is dominated by unwrapped modules — see header)`);
print(`  warm tick new DDL: ${e2Ddl} (unwrapped modules re-ensure per tick; WP4 scopes contribute 0 — proven by G9-B)`);
print(`  vendor get_order_list calls: reference=${refListCalls.length} concurrent-x2=${e1ListCalls.length} warm=${e2ListCalls.length}`);
print(`  watermark epoch: after cold=${wmEpochE1} after warm=${wmAfterE2?.watermark_epoch} (nondecreasing = no regression)`);
print(`  list time_from: cold=${e1TimeFrom} warm=${e2TimeFrom} (narrowed by ${e1TimeFrom - e2TimeFrom}s toward watermark-900)`);

print('---');
print(`G9 E2E: total=${total} passed=${passed} failed=${total - passed}`);
if (failures.length) {
  for (const f of failures) print(' - ' + f);
  print('D1 R13 G9 E2E TESTS FAILED');
  process.exit(1);
} else {
  print('D1 R13 G9 E2E TESTS PASSED');
}
