// R13 WP1 — cron */5 -> */30 dispatch tests (TDD, node-direct ticks).
// Task SHV-PROFIT-D1-OVERLOAD-LOCAL-REMEDIATION-20261107, ROUND R13.
// Method: node-direct runWorkerScheduledJobs(event, env, ctx) with the
// R04 stub geometry (fake D1 + strict canned-fetch interceptor + [CRON]
// console capture). ZERO real marketplace requests: the original fetch is
// never called (asserted 0 per tick), unhandled routes are violations.
// The 7 promotion tasks are indexed by promotionTasks.length (7), NOT 8:
// minute 15 -> tasks[3] shopee_flash, minute 30 -> tasks[6]
// lazada_flexicombo (proven by the R04 E2E route pins). At 30-min cadence
// the old minute/5 rotation would cover only tasks 0 and 6; the new
// rotation uses reviewSlot (30-min slot) so all 7 rotate in 3.5 hours.
// HONESTY NOTES:
// - This proves ROUTER dispatch + sub-job scheduling under node-direct
//   ticks, not a live Workers cron runtime. The wrangler.toml value is a
//   static pin: the config edit is NOT a live schedule change without a
//   separately authorized deploy.
// - Tick count 12/hour -> 2/hour is proven (T11). D1 rows-read reduction
//   is NOT measured here and is NOT claimed (see G9 metrics).
// - The inventory/ADS re-map keeps each platform HOURLY (:00 shopee,
//   :30 lazada), the same per-platform frequency as :05/:35 and :20/:50.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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

const print = (...values) => process.stdout.write(values.map(String).join(' ') + '\n');
const findCron = (parsed, event) => parsed.find((p) => p.event === event);
const WRANGLER = readFileSync(new URL('../apps/worker-api/wrangler.toml', import.meta.url), 'utf8');
const CRON_SRC = readFileSync(new URL('../apps/worker-api/src/cron/worker-scheduled-jobs.js', import.meta.url), 'utf8');

function slotFor(minute, parity, day = '2026-10-30') {
  let t = new Date(`${day}T02:${String(minute).padStart(2, '0')}:00.000Z`);
  const slot = () => Math.floor(t.getTime() / (30 * 60 * 1000));
  while (slot() % 2 !== parity) t = new Date(t.getTime() + 30 * 60 * 1000);
  return t;
}
function slotAligned7(day = '2026-10-30') {
  // First tick whose reviewSlot % 7 === 0, then 7 ticks 30 min apart.
  let t = new Date(`${day}T02:00:00.000Z`);
  const slot = () => Math.floor(t.getTime() / (30 * 60 * 1000));
  while (slot() % 7 !== 0) t = new Date(t.getTime() + 30 * 60 * 1000);
  return Array.from({ length: 7 }, (_, i) => new Date(t.getTime() + i * 30 * 60 * 1000));
}
function makeTick({ cron, scheduledTime, telemetry }) {
  const fake = createFakeDb();
  const interceptor = createFetchInterceptor({ strict: true });
  const env = makeTickEnv({ fake, telemetry });
  return { fake, interceptor, env, cron, scheduledTime };
}
async function runTick(tick) {
  resetQuotaStateForTest();
  const { fake, interceptor, env, cron, scheduledTime } = tick;
  const cap = captureConsole();
  let thrown = null;
  try {
    interceptor.install();
    await runWorkerScheduledJobs({ cron, scheduledTime: scheduledTime.getTime() }, env, {});
  } catch (err) { thrown = err; } finally { interceptor.uninstall(); cap.restore(); }
  const cronLines = parseCronLines(cap.info);
  return { ...tick, cap, cronLines, events: cronLines.map((l) => l.event), thrown,
    violations: interceptor.violations.length, unhandled: interceptor.unhandled.length,
    originalCalls: interceptor.originalCalls };
}
function fetchRouteCounts(result) {
  const counts = new Map();
  for (const c of result.interceptor.calls) {
    const key = `${c.method} ${c.host}${c.path}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return counts;
}
function assertNoViolations(result, name) {
  assert.equal(result.thrown, null, `${name}: tick threw: ${result.thrown?.message}`);
  assert.equal(result.violations, 0, `${name}: violations != 0: ${JSON.stringify(result.interceptor.violations)}`);
  assert.equal(result.unhandled, 0, `${name}: unhandled routes != 0: ${JSON.stringify(result.interceptor.unhandled)}`);
  assert.equal(result.originalCalls, 0, `${name}: original fetch called`);
  assert.equal(result.cap.errors.length, 0, `${name}: console errors: ${result.cap.errors.slice(0, 3).join(' | ')}`);
  assert.equal(result.cap.warns.length, 0, `${name}: console warns: ${result.cap.warns.slice(0, 3).join(' | ')}`);
}
function assertCoreShopee(result, name) {
  const pull = findCron(result.cronLines, 'api_order_pull');
  assert.ok(pull, `${name}: missing api_order_pull`);
  assert.equal(pull.counters.platform, 'shopee');
  assert.equal(pull.counters.fetched, 2);
  assert.equal(pull.counters.imported, 2);
  assert.equal(pull.counters.status, 'ok');
  const sync = findCron(result.cronLines, 'api_status_sync');
  assert.ok(sync, `${name}: missing api_status_sync`);
  assert.equal(sync.counters.platform, 'shopee');
  assert.equal(sync.counters.checked, 1);
  assert.equal(sync.counters.status, 'ok');
}
function assertCoreLazada(result, name) {
  const pull = findCron(result.cronLines, 'api_order_pull');
  assert.ok(pull, `${name}: missing api_order_pull`);
  assert.equal(pull.counters.platform, 'lazada');
  assert.equal(pull.counters.fetched, 1);
  assert.equal(pull.counters.imported, 1);
  assert.equal(pull.counters.status, 'ok');
  const sync = findCron(result.cronLines, 'api_status_sync');
  assert.ok(sync, `${name}: missing api_status_sync`);
  assert.equal(sync.counters.platform, 'lazada');
  assert.equal(sync.counters.checked, 1);
  assert.equal(sync.counters.status, 'ok');
}

const cases = [];
function addCase(name, fn) { cases.push({ name, fn }); }

// S1. wrangler.toml pins the 30-min order/status cron and keeps the others.
addCase('S1-wrangler-cron-30', async () => {
  assert.ok(WRANGLER.includes('"*/30 * * * *"'), 'wrangler must contain "*/30 * * * *"');
  assert.ok(!WRANGLER.includes('"*/5 * * * *"'), 'wrangler must NOT contain "*/5 * * * *"');
  assert.ok(WRANGLER.includes('"17 1 * * *"'), 'daily 01:17 cron must stay');
  assert.ok(WRANGLER.includes('"23 * * * *"'), 'hourly ADS :23 cron must stay');
  print('S1 wrangler cron */30, daily + ADS kept: PASS');
});
// S2. Router dispatches on the */30 literal; old minute gates are gone.
addCase('S2-router-literal-30', async () => {
  assert.ok(CRON_SRC.includes("event.cron === '*/30 * * * *'"), 'router must dispatch on */30');
  assert.ok(!CRON_SRC.includes("event.cron === '*/5 * * * *'"), 'router must NOT dispatch on */5');
  assert.ok(!CRON_SRC.includes('minute === 5 || minute === 35'), 'inventory :05/:35 gate must be gone');
  assert.ok(!CRON_SRC.includes('minute === 20 || minute === 50'), 'ADS :20/:50 gate must be gone');
  assert.ok(!CRON_SRC.includes('Math.floor(minute / 5)'), 'promotion minute/5 rotation must be gone');
  print('S2 router */30 literal, old minute gates gone: PASS');
});
// T1. */30 tick at :00 daytime dispatches realtime (shopee slot).
addCase('T1-realtime-00', async () => {
  const r = await runTick(makeTick({ cron: '*/30 * * * *', scheduledTime: slotFor(0, 0), telemetry: snapshotEnv(500000, 10000) }));
  assertNoViolations(r, 'T1');
  assertCoreShopee(r, 'T1');
  assert.ok(findCron(r.cronLines, 'review_sync'), 'T1: missing review_sync at :00');
  print('T1 */30 :00 realtime shopee + review: PASS');
});
// T2. */30 tick at :30 daytime dispatches realtime (lazada slot).
addCase('T2-realtime-30', async () => {
  const r = await runTick(makeTick({ cron: '*/30 * * * *', scheduledTime: slotFor(30, 1), telemetry: snapshotEnv(500000, 10000) }));
  assertNoViolations(r, 'T2');
  assertCoreLazada(r, 'T2');
  assert.ok(findCron(r.cronLines, 'review_sync'), 'T2: missing review_sync at :30');
  print('T2 */30 :30 realtime lazada + review: PASS');
});
// T3. The old */5 cron string dispatches NOTHING realtime (dead string).
addCase('T3-old-string-dead', async () => {
  const r = await runTick(makeTick({ cron: '*/5 * * * *', scheduledTime: slotFor(5, 0), telemetry: snapshotEnv(500000, 10000) }));
  assertNoViolations(r, 'T3');
  assert.ok(!r.events.includes('api_order_pull'), 'T3: old */5 string must not pull orders');
  assert.ok(!r.events.includes('api_status_sync'), 'T3: old */5 string must not sync statuses');
  assert.ok(!r.events.includes('api_inventory_sync'), 'T3: old */5 string must not sync inventory');
  assert.ok(findCron(r.cronLines, 'shopee_token_refresh'), 'T3: token refresh must still run on every tick');
  print('T3 old */5 string dispatches nothing realtime: PASS');
});
// T4. Inventory runs hourly per platform at the new slots.
addCase('T4-inventory-00-30', async () => {
  const r0 = await runTick(makeTick({ cron: '*/30 * * * *', scheduledTime: slotFor(0, 0), telemetry: snapshotEnv(500000, 10000) }));
  assertNoViolations(r0, 'T4-:00');
  const inv0 = findCron(r0.cronLines, 'api_inventory_sync');
  assert.ok(inv0, 'T4: missing api_inventory_sync at :00');
  assert.equal(inv0.counters.platform, 'shopee');
  assert.equal(inv0.counters.status, 'ok');
  const r30 = await runTick(makeTick({ cron: '*/30 * * * *', scheduledTime: slotFor(30, 1), telemetry: snapshotEnv(500000, 10000) }));
  assertNoViolations(r30, 'T4-:30');
  const inv30 = findCron(r30.cronLines, 'api_inventory_sync');
  assert.ok(inv30, 'T4: missing api_inventory_sync at :30');
  assert.equal(inv30.counters.platform, 'lazada');
  assert.equal(inv30.counters.status, 'ok');
  print('T4 inventory shopee :00 + lazada :30: PASS');
});
// T5. ADS hourly snapshots run at the new slots.
addCase('T5-ads-00-30', async () => {
  const r0 = await runTick(makeTick({ cron: '*/30 * * * *', scheduledTime: slotFor(0, 0), telemetry: snapshotEnv(500000, 10000) }));
  assertNoViolations(r0, 'T5-:00');
  const ads0 = findCron(r0.cronLines, 'ads_hourly_snapshot');
  assert.ok(ads0, 'T5: missing ads_hourly_snapshot at :00');
  assert.equal(ads0.counters.platform, 'shopee');
  const r30 = await runTick(makeTick({ cron: '*/30 * * * *', scheduledTime: slotFor(30, 1), telemetry: snapshotEnv(500000, 10000) }));
  assertNoViolations(r30, 'T5-:30');
  const ads30 = findCron(r30.cronLines, 'ads_hourly_snapshot');
  assert.ok(ads30, 'T5: missing ads_hourly_snapshot at :30');
  assert.equal(ads30.counters.platform, 'lazada');
  print('T5 ADS snapshot shopee :00 + lazada :30: PASS');
});
// T6. Promotion rotation covers ALL 7 tasks over 7 consecutive ticks.
addCase('T6-promotion-rotation-7', async () => {
  const starts = slotAligned7();
  const platforms = [];
  for (let i = 0; i < 7; i++) {
    const r = await runTick(makeTick({ cron: '*/30 * * * *', scheduledTime: starts[i], telemetry: snapshotEnv(500000, 10000) }));
    assertNoViolations(r, `T6-tick${i}`);
    const promo = findCron(r.cronLines, 'promotion_cache');
    assert.ok(promo, `T6: missing promotion_cache on tick ${i}`);
    platforms.push(promo.counters.platform);
  }
  assert.deepEqual(platforms, ['shopee', 'shopee', 'shopee', 'shopee', 'lazada', 'lazada', 'lazada'],
    `T6: promotion platforms over 7 ticks must be S,S,S,S,L,L,L, got ${platforms.join(',')}`);
  print('T6 promotion rotation all 7 tasks S,S,S,S,L,L,L: PASS');
});
// T7. Label retry runs at :00 and :30 (minute % 15 === 0 preserved).
addCase('T7-label-retry', async () => {
  const r0 = await runTick(makeTick({ cron: '*/30 * * * *', scheduledTime: slotFor(0, 0), telemetry: snapshotEnv(500000, 10000) }));
  assertNoViolations(r0, 'T7-:00');
  assert.ok(findCron(r0.cronLines, 'auto_label_retry'), 'T7: missing auto_label_retry at :00');
  const r30 = await runTick(makeTick({ cron: '*/30 * * * *', scheduledTime: slotFor(30, 1), telemetry: snapshotEnv(500000, 10000) }));
  assertNoViolations(r30, 'T7-:30');
  assert.ok(findCron(r30.cronLines, 'auto_label_retry'), 'T7: missing auto_label_retry at :30');
  print('T7 label retry :00 + :30: PASS');
});
// T8. Night tick: realtime runs (minute % 15 == 0), promotion + ADS + review skipped.
addCase('T8-night-gate', async () => {
  const night = new Date('2026-10-30T16:00:00.000Z');
  const r = await runTick(makeTick({ cron: '*/30 * * * *', scheduledTime: night, telemetry: snapshotEnv(500000, 10000) }));
  assertNoViolations(r, 'T8');
  assert.ok(findCron(r.cronLines, 'api_order_pull'), 'T8: night tick must still pull orders');
  assert.ok(!r.events.includes('promotion_cache'), 'T8: promotion must be night-skipped');
  assert.ok(!r.events.includes('ads_hourly_snapshot'), 'T8: ADS snapshot must be night-skipped');
  assert.ok(!r.events.includes('review_sync'), 'T8: review coverage must be night-skipped');
  print('T8 night tick orders run, promotion/ADS/review skipped: PASS');
});
// T9. EXCEEDED skip-all is preserved on the new cron string.
addCase('T9-exceeded-skip', async () => {
  const r = await runTick(makeTick({ cron: '*/30 * * * *', scheduledTime: slotFor(0, 0), telemetry: snapshotEnv(5200000, 10000) }));
  assert.equal(r.cronLines.length, 1, 'T9: EXCEEDED tick must emit exactly one [CRON] line');
  assert.equal(r.cronLines[0].event, 'quota_exceeded_skip_all', 'T9: the one line must be skip-all');
  assert.equal(r.cap.errors.length, 0, 'T9: EXCEEDED tick must not error');
  print('T9 EXCEEDED skip-all on */30: PASS');
});
// T10. Daily + ADS crons are untouched.
addCase('T10-other-crons-preserved', async () => {
  const rd = await runTick(makeTick({ cron: '17 1 * * *', scheduledTime: new Date('2026-10-30T01:17:00.000Z'), telemetry: snapshotEnv(500000, 10000) }));
  assertNoViolations(rd, 'T10-daily');
  assert.ok(rd.events.includes('d1_retention'), 'T10: daily tick must run d1_retention');
  assert.ok(rd.events.includes('lightweight_backup'), 'T10: daily tick must run lightweight_backup');
  const ra = await runTick(makeTick({ cron: '23 * * * *', scheduledTime: new Date('2026-10-30T02:23:00.000Z'), telemetry: snapshotEnv(500000, 10000) }));
  assertNoViolations(ra, 'T10-ads');
  assert.ok(ra.events.includes('ads_automation'), 'T10: :23 tick must run ads_automation');
  print('T10 daily 01:17 + ADS :23 preserved: PASS');
});
// T11. Cadence: 8 ticks over 4h give exactly 8 order pulls (2/hour).
addCase('T11-cadence-2-per-hour', async () => {
  let pulls = 0;
  let t = new Date('2026-10-30T02:00:00.000Z');
  for (let i = 0; i < 8; i++) {
    const r = await runTick(makeTick({ cron: '*/30 * * * *', scheduledTime: t, telemetry: snapshotEnv(500000, 10000) }));
    assertNoViolations(r, `T11-tick${i}`);
    pulls += r.cronLines.filter((l) => l.event === 'api_order_pull').length;
    t = new Date(t.getTime() + 30 * 60 * 1000);
  }
  assert.equal(pulls, 8, `T11: 8 ticks over 4h must give 8 order pulls, got ${pulls}`);
  print('T11 cadence 8 ticks / 4h = 8 pulls (2/hour): PASS');
});

let failed = 0;
for (const c of cases) {
  try { await c.fn(); } catch (err) { failed++; console.error(`FAIL ${c.name}: ${err.message}`); }
}
print(failed === 0
  ? `R13 WP1 CRON DISPATCH TESTS PASSED (${cases.length}/${cases.length})`
  : `R13 WP1 CRON DISPATCH TESTS FAILED (${cases.length - failed}/${cases.length} passed)`);
process.exit(failed === 0 ? 0 : 1);
