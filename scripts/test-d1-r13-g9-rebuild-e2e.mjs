// R13 G9-B — rebuild-path single-flight + finance parity (real SQLite).
// Task SHV-PROFIT-D1-OVERLOAD-LOCAL-REMEDIATION-20261107, ROUND R13.
// The cron tick path NEVER calls the WP4 ensures (proven by the G9-A
// probe: 0 DDL on the WP4 tables in a cold tick; the ensures live on the
// HTTP/rebuild paths). So this harness proves WP4 THROUGH THE REAL ENTRY
// POINTS that actually call them, on a real node:sqlite DB:
//   B1/B2: ensureSourceTables (the dashboard/rebuild entry — it nests
//     ensureOrderAnalyticsTable -> ensureReturnReverseLedgerTable ->
//     order_fee_details + ads tables) concurrent x4 == 1x, warm == 0.
//   B3/B4: rebuildOrderFinanceDailySnapshots (the real finance rebuild —
//     it calls ensureOrderFinanceCoreTables internally AND aggregates
//     order_analytics into daily snapshots) concurrent x4: finance DDL
//     == 1x (CREATE TABLE + CREATE INDEX), snapshot totals == hand-
//     computed expected values (finance parity on the patched code);
//     warm rebuild: 0 new finance DDL, totals unchanged.
//   B5: ensureReturnReverseLedgerTable + ensureOrderFeeDetailsReadTable
//     (the returns / fee-context entries) concurrent x4 == 1x, warm == 0.
// DDL counted = CREATE/ALTER/DROP statements on the shim; PRAGMA is
// counted separately and reported. The WP4 unit harness (92/92) proves
// the same scopes at the function level; this proves them through the
// composed entry points plus the finance aggregation.
import { DatabaseSync } from 'node:sqlite';
import {
  ensureSourceTables,
  PAYMENT_SOURCE,
  LAZADA_FINANCE_SOURCE,
  ESCROW_SOURCE,
} from '../apps/worker-api/src/core/orders/analytics-shared-core.js';
import { rebuildOrderFinanceDailySnapshots } from '../apps/worker-api/src/core/orders/finance-core.js';
import { ensureReturnReverseLedgerTable } from '../apps/worker-api/src/core/returns/reverse-core.js';
import { ensureOrderFeeDetailsReadTable } from '../apps/worker-api/src/routes/orders/cost-resolution.js';

const print = (...values) => process.stdout.write(values.map(String).join(' ') + '\n');
let total = 0, passed = 0;
const failures = [];
function check(name, ok, detail = '') {
  total++;
  if (ok) { passed++; print('  PASS ' + name); }
  else { failures.push(name + ' :: ' + detail); print('  FAIL ' + name + ' :: ' + detail); }
}
const isDdl = (sql) => /^(CREATE|ALTER|DROP)\b/i.test(String(sql).trim());
const isPragma = (sql) => /^PRAGMA\b/i.test(String(sql).trim());

// Fake D1 over one DatabaseSync, with DDL/PRAGMA counters.
function makeEnv() {
  const raw = new DatabaseSync(':memory:');
  const counters = { ddl: 0, pragma: 0, select: 0 };
  const ddlLog = [];
  const db = {
    prepare(sql) {
      const normalized = String(sql).replace(/\s+/g, ' ').trim();
      const stmt = raw.prepare(sql);
      let params = [];
      const wrapped = {
        bind(...args) { params = args; return wrapped; },
        all(...args) {
          if (isDdl(normalized)) { counters.ddl++; ddlLog.push(normalized); }
          else if (isPragma(normalized)) counters.pragma++;
          else counters.select++;
          const rows = stmt.all(...(params.length ? params : args));
          params = [];
          return { results: rows };
        },
        first(...args) {
          if (isDdl(normalized)) { counters.ddl++; ddlLog.push(normalized); }
          else if (isPragma(normalized)) counters.pragma++;
          else counters.select++;
          const row = stmt.get(...(params.length ? params : args));
          params = [];
          return row === undefined ? null : row;
        },
        run(...args) {
          if (isDdl(normalized)) { counters.ddl++; ddlLog.push(normalized); }
          else if (isPragma(normalized)) counters.pragma++;
          const info = stmt.run(...(params.length ? params : args));
          params = [];
          return { success: true, meta: { changes: info.changes, last_row_id: Number(info.lastInsertRowid) || 0 } };
        },
      };
      return wrapped;
    },
    async batch(statements = []) {
      const out = [];
      for (const s of statements) out.push(await s.run());
      return out;
    },
  };
  return { env: { DB: db }, raw, counters, ddlLog };
}

function snapshotCounters(counters) { return { ddl: counters.ddl, pragma: counters.pragma, select: counters.select }; }
function deltaCounters(before, after) { return { ddl: after.ddl - before.ddl, pragma: after.pragma - before.pragma, select: after.select - before.select }; }

// --- B0: reference 1x for ensureSourceTables -------------------------------
print('== G9-B Phase B0/B1/B2: ensureSourceTables (dashboard entry) ==');
const ref = makeEnv();
{
  const before = snapshotCounters(ref.counters);
  await ensureSourceTables(ref.env);
  const d = deltaCounters(before, snapshotCounters(ref.counters));
  print(`  reference single ensureSourceTables: ddl=${d.ddl} pragma=${d.pragma}`);
  var refDdl = d.ddl;
  check('G9-B B0 reference ensureSourceTables runs', d.ddl > 0, `ddl=${d.ddl}`);
}

const m = makeEnv();
{
  const before = snapshotCounters(m.counters);
  await Promise.all([
    ensureSourceTables(m.env),
    ensureSourceTables(m.env),
    ensureSourceTables(m.env),
    ensureSourceTables(m.env),
  ]);
  const d = deltaCounters(before, snapshotCounters(m.counters));
  print(`  concurrent x4 ensureSourceTables: ddl=${d.ddl} (reference 1x=${refDdl}) pragma=${d.pragma}`);
  check('G9-B B1 concurrent x4 ensureSourceTables DDL == 1x', d.ddl === refDdl, `concurrent=${d.ddl} reference=${refDdl}`);
}
{
  const before = snapshotCounters(m.counters);
  await ensureSourceTables(m.env);
  const d = deltaCounters(before, snapshotCounters(m.counters));
  print(`  warm ensureSourceTables: ddl=${d.ddl} pragma=${d.pragma}`);
  check('G9-B B2 warm ensureSourceTables adds ZERO DDL', d.ddl === 0, `ddl=${d.ddl}`);
}

// --- B3/B4: finance rebuild (parity + single-flight) ------------------------
print('== G9-B Phase B3/B4: rebuildOrderFinanceDailySnapshots (finance parity) ==');
// Seed order_analytics with 4 rows of known values (ensure already ran in B1).
const seed = m.raw.prepare(`INSERT INTO order_analytics
  (order_sn, order_date, platform, shop, revenue, actual_income, platform_fees, cost_of_goods, ads_cost_allocated, refund_deduction, net_profit, actual_income_source)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
seed.run('SN-A', '2026-11-07', 'shopee', 'shop1', 100000, 90000, 10000, 40000, 5000, 0, 35000, PAYMENT_SOURCE);
seed.run('SN-B', '2026-11-07', 'shopee', 'shop1', 200000, 180000, 20000, 80000, 10000, 5000, 65000, PAYMENT_SOURCE);
seed.run('SN-C', '2026-11-07', 'lazada', 'shop2', 150000, 140000, 10000, 60000, 0, 0, 70000, LAZADA_FINANCE_SOURCE);
seed.run('SN-D', '2026-11-08', 'shopee', 'shop1', 50000, 45000, 5000, 20000, 0, 0, 20000, ESCROW_SOURCE);
const expected = [
  // Ordered by (snapshot_date, platform, shop) — the same ORDER BY the
  // harness reads the snapshot table with ('lazada' < 'shopee').
  { snapshot_date: '2026-11-07', platform: 'lazada', shop: 'shop2', orders: 1, actual_income: 140000, platform_fees: 10000, cost_of_goods: 60000, ads_cost_allocated: 0, refund_deduction: 0, net_profit: 70000, payment_api_orders: 1, escrow_orders: 0, estimated_orders: 0, loss_orders: 0 },
  { snapshot_date: '2026-11-07', platform: 'shopee', shop: 'shop1', orders: 2, actual_income: 270000, platform_fees: 30000, cost_of_goods: 120000, ads_cost_allocated: 15000, refund_deduction: 5000, net_profit: 100000, payment_api_orders: 2, escrow_orders: 0, estimated_orders: 0, loss_orders: 0 },
  { snapshot_date: '2026-11-08', platform: 'shopee', shop: 'shop1', orders: 1, actual_income: 45000, platform_fees: 5000, cost_of_goods: 20000, ads_cost_allocated: 0, refund_deduction: 0, net_profit: 20000, payment_api_orders: 0, escrow_orders: 1, estimated_orders: 0, loss_orders: 0 },
];
function readSnapshots(raw) {
  return raw.prepare(`SELECT snapshot_date, platform, shop, orders, actual_income, platform_fees, cost_of_goods, ads_cost_allocated, refund_deduction, net_profit, payment_api_orders, escrow_orders, estimated_orders, loss_orders
    FROM marketplace_order_finance_daily_snapshots ORDER BY snapshot_date, platform, shop`).all();
}
function snapshotsMatch(got) {
  if (got.length !== expected.length) return `rows ${got.length} != ${expected.length}`;
  for (let i = 0; i < expected.length; i++) {
    for (const k of Object.keys(expected[i])) {
      if (String(got[i][k]) !== String(expected[i][k])) return `row ${i} ${k}: got ${got[i][k]} expected ${expected[i][k]}`;
    }
  }
  return null;
}
{
  const isolatedReference = makeEnv();
  await ensureSourceTables(isolatedReference.env);
  const refStart = isolatedReference.counters.ddl;
  await rebuildOrderFinanceDailySnapshots(isolatedReference.env, {});
  const refFinanceDdl = isolatedReference.counters.ddl - refStart;
  const before = snapshotCounters(m.counters);
  const results = await Promise.all([
    rebuildOrderFinanceDailySnapshots(m.env, {}),
    rebuildOrderFinanceDailySnapshots(m.env, {}),
    rebuildOrderFinanceDailySnapshots(m.env, {}),
    rebuildOrderFinanceDailySnapshots(m.env, {}),
  ]);
  const d = deltaCounters(before, snapshotCounters(m.counters));
  const snaps = readSnapshots(m.raw);
  print(`  concurrent x4 rebuild: finance ddl=${d.ddl} pragma=${d.pragma} statuses=${results.map((r) => r.status).join(',')} saved=${results.map((r) => r.saved).join(',')}`);
  check('G9-B B3 concurrent x4 rebuild finance DDL == isolated 1x', refFinanceDdl > 0 && d.ddl === refFinanceDdl, `concurrent=${d.ddl} reference=${refFinanceDdl} log=${m.ddlLog.slice(-4).join(' | ')}`);
  check('G9-B B3 all four rebuilds report ok', results.every((r) => r.status === 'ok'), JSON.stringify(results.map((r) => r.status)));
  const mismatch = snapshotsMatch(snaps);
  check('G9-B B3 snapshot totals == hand-computed expected (finance parity)', mismatch === null, mismatch || '');
}
{
  const before = snapshotCounters(m.counters);
  const result = await rebuildOrderFinanceDailySnapshots(m.env, {});
  const d = deltaCounters(before, snapshotCounters(m.counters));
  const snaps = readSnapshots(m.raw);
  print(`  warm rebuild: finance ddl=${d.ddl} status=${result.status} saved=${result.saved}`);
  check('G9-B B4 warm rebuild adds ZERO finance DDL', d.ddl === 0, `ddl=${d.ddl}`);
  const mismatch = snapshotsMatch(snaps);
  check('G9-B B4 warm rebuild totals unchanged (idempotent)', mismatch === null, mismatch || '');
}

// --- B5: returns + fee-details entries ---------------------------------------
print('== G9-B Phase B5: ensureReturnReverseLedgerTable + ensureOrderFeeDetailsReadTable ==');
const ref2 = makeEnv();
let ref2Ddl = 0;
{
  const before = snapshotCounters(ref2.counters);
  await ensureReturnReverseLedgerTable(ref2.env);
  await ensureOrderFeeDetailsReadTable(ref2.env);
  const d = deltaCounters(before, snapshotCounters(ref2.counters));
  ref2Ddl = d.ddl;
  print(`  reference single (reverse + fee-details): ddl=${ref2Ddl}`);
}
const m2 = makeEnv();
{
  const before = snapshotCounters(m2.counters);
  await Promise.all([
    ensureReturnReverseLedgerTable(m2.env),
    ensureReturnReverseLedgerTable(m2.env),
    ensureReturnReverseLedgerTable(m2.env),
    ensureReturnReverseLedgerTable(m2.env),
    ensureOrderFeeDetailsReadTable(m2.env),
    ensureOrderFeeDetailsReadTable(m2.env),
    ensureOrderFeeDetailsReadTable(m2.env),
    ensureOrderFeeDetailsReadTable(m2.env),
  ]);
  const d = deltaCounters(before, snapshotCounters(m2.counters));
  print(`  concurrent x4+x4: ddl=${d.ddl} (reference 1x=${ref2Ddl})`);
  check('G9-B B5 concurrent x4+x4 DDL == 1x', d.ddl === ref2Ddl, `concurrent=${d.ddl} reference=${ref2Ddl}`);
}
{
  const before = snapshotCounters(m2.counters);
  await ensureReturnReverseLedgerTable(m2.env);
  await ensureOrderFeeDetailsReadTable(m2.env);
  const d = deltaCounters(before, snapshotCounters(m2.counters));
  print(`  warm (reverse + fee-details): ddl=${d.ddl}`);
  check('G9-B B5 warm adds ZERO DDL', d.ddl === 0, `ddl=${d.ddl}`);
}

print('---');
print(`G9-B REBUILD E2E: total=${total} passed=${passed} failed=${total - passed}`);
if (failures.length) {
  for (const f of failures) print(' - ' + f);
  print('D1 R13 G9-B REBUILD E2E TESTS FAILED');
  process.exit(1);
} else {
  print('D1 R13 G9-B REBUILD E2E TESTS PASSED');
}
