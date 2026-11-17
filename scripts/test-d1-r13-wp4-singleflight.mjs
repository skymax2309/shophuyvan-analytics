// R13 WP4 — single-flight v4.1 + reentrancy fail-fast + TOCTOU proof.
// TDD: RED on the unpatched product (no runFinanceSchemaEnsure export,
// 8x DDL under concurrent cold calls, duplicate-column race on two bindings).
// GREEN after the WP4 port. Plain Node import of product source (no Miniflare).
// Fixture DB is node:sqlite; the D1 shim mirrors the WP3 shim (D1 .all() returns
// { results }, .run() returns { meta: { changes } }).
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const print = (...values) => process.stdout.write(values.map(String).join(' ') + '\n');
const SCOPES = ['order-analytics-table', 'source-tables', 'finance-core-tables', 'return-reverse-ledger-table', 'order-fee-details-read-table'];
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let total = 0, passed = 0;
const failures = [];
function check(name, ok, detail = '') {
  total++;
  if (ok) { passed++; print('  PASS ' + name); }
  else { failures.push(name + ' :: ' + detail); print('  FAIL ' + name + ' :: ' + detail); }
}

// ---------------------------------------------------------------- fake D1
function createFakeDb() {
  const db = new DatabaseSync(':memory:');
  const counters = { ddl: 0, pragma: 0, select: 0, ddlByTable: {} };
  function note(sql) {
    const s = String(sql || '');
    if (/^\s*pragma\b/i.test(s)) { counters.pragma++; return; }
    if (/^\s*(create|alter|drop)\b/i.test(s)) {
      counters.ddl++;
      const m = /(?:table|index)\s+(?:if\s+not\s+exists\s+)?["'`]?([a-z0-9_]+)/i.exec(s);
      const table = (m && m[1] ? m[1].toLowerCase() : 'other');
      counters.ddlByTable[table] = (counters.ddlByTable[table] || 0) + 1;
    } else if (/^\s*select\b/i.test(s)) counters.select++;
  }
  // Two shims over ONE DatabaseSync = two D1 bindings on the same database
  // (the TOCTOU probe needs this: two WeakMap entries, one shared schema).
  function makeShim() {
    return {
      prepare(sql) {
        const stmt = db.prepare(sql);
        return {
          bind(...args) {
            const first = () => { note(sql); const r = stmt.get(...args); return r === undefined ? null : r; };
            const all = () => { note(sql); return { results: stmt.all(...args) }; };
            const run = () => { note(sql); const res = stmt.run(...args); return { meta: { changes: res.changes, lastRowId: res.lastInsertRowid } }; };
            return { first, all, run };
          },
          first() { return this.bind().first(); },
          all() { return this.bind().all(); },
          run() { return this.bind().run(); },
        };
      },
      exec(sql) { note(sql); return db.exec(sql); },
      async batch(statements = []) {
        const results = [];
        for (const statement of statements) results.push(await statement.run());
        return results;
      },
    };
  }
  const env = { DB: makeShim() };
  env._db = db;
  env.counters = counters;
  // A second binding on the SAME underlying database (shared schema, separate
  // WeakMap entry in the single-flight cache).
  env.secondBinding = () => ({ DB: makeShim(), counters });
  return env;
}

// ---------------------------------------------------------------- unit
print('== U single-flight unit (runFinanceSchemaEnsure) ==');
let asc = null, loadError = '';
try {
  asc = await import('../apps/worker-api/src/core/orders/analytics-shared-core.js');
} catch (e) { loadError = String(e && e.message || e).split('\n')[0]; }
check('U0 analytics-shared-core.js loads in Node', !!asc, loadError);
const runEnsure = asc && asc.runFinanceSchemaEnsure;
const readyCheck = asc && asc.financeSchemaEnsureReady;
check('U0 runFinanceSchemaEnsure is exported', typeof runEnsure === 'function', typeof runEnsure);
check('U0 financeSchemaEnsureReady is exported', typeof readyCheck === 'function', typeof readyCheck);

if (typeof runEnsure === 'function') {
  // U1 cold x2/x4/x8 per scope: exactly 1 doEnsure, maxInFlight 1.
  for (const scope of SCOPES) {
    for (const n of [2, 4, 8]) {
      const env = createFakeDb();
      let calls = 0, inFlight = 0, maxInFlight = 0;
      const doEnsure = async () => { calls++; inFlight++; maxInFlight = Math.max(maxInFlight, inFlight); await delay(40); inFlight--; };
      const results = await Promise.all(Array.from({ length: n }, () => runEnsure(env, scope, doEnsure)));
      check(`U1 cold x${n} ${scope}: 1 doEnsure`, calls === 1, 'calls=' + calls);
      check(`U1 cold x${n} ${scope}: maxInFlight 1`, maxInFlight === 1, 'max=' + maxInFlight);
      check(`U1 cold x${n} ${scope}: all fulfilled + ready`, results.every((r) => r === true) && readyCheck(env, scope) === true, JSON.stringify(results));
    }
  }
  // U2 warm x8: 0 new ensures.
  {
    const env = createFakeDb();
    let calls = 0;
    const doEnsure = async () => { calls++; await delay(5); };
    await runEnsure(env, 'source-tables', doEnsure);
    const before = calls;
    await Promise.all(Array.from({ length: 8 }, () => runEnsure(env, 'source-tables', doEnsure)));
    check('U2 warm x8: 0 new ensures', calls === before, 'calls=' + calls + ' before=' + before);
  }
  // U3 transient fail-once x8: all fulfilled, ready, exactly 2 doEnsure calls
  // (1 failed attempt + 1 success inside the single attempt group).
  {
    const env = createFakeDb();
    let calls = 0;
    const doEnsure = async () => { calls++; await delay(10); if (calls === 1) throw new Error('transient-boom'); };
    const results = await Promise.all(Array.from({ length: 8 }, () => runEnsure(env, 'finance-core-tables', doEnsure)));
    check('U3 transient x8: all fulfilled', results.every((r) => r === true), JSON.stringify(results));
    check('U3 transient x8: ready after', readyCheck(env, 'finance-core-tables') === true, '');
    check('U3 transient x8: 2 doEnsure calls (fail once + retry)', calls === 2, 'calls=' + calls);
  }
  // U4 persistent failure x8: all rejected with the SAME message, 2 attempts,
  // no ready; a later caller recovers.
  {
    const env = createFakeDb();
    let calls = 0;
    const bad = async () => { calls++; await delay(10); throw new Error('persistent-boom'); };
    const settled = await Promise.allSettled(Array.from({ length: 8 }, () => runEnsure(env, 'order-analytics-table', bad)));
    check('U4 persistent x8: all rejected', settled.every((r) => r.status === 'rejected'), JSON.stringify(settled.map((r) => r.status)));
    check('U4 persistent x8: same message', settled.every((r) => r.reason && r.reason.message === 'persistent-boom'), JSON.stringify(settled.map((r) => r.reason && r.reason.message)));
    check('U4 persistent x8: exactly 2 attempts', calls === 2, 'calls=' + calls);
    check('U4 persistent x8: no false ready', readyCheck(env, 'order-analytics-table') === false, '');
    let recovered = false;
    try { recovered = await runEnsure(env, 'order-analytics-table', async () => { await delay(5); }); } catch { recovered = false; }
    check('U4 persistent x8: later caller recovers', recovered === true && readyCheck(env, 'order-analytics-table') === true, 'recovered=' + recovered);
  }
  // U5 reentrancy fail-fast: a same-scope call made SYNCHRONOUSLY inside
  // doEnsure's head must reject IMMEDIATELY with a reentrant error (not hang),
  // and the outer ensure must complete normally (outer unaffected).
  {
    const env = createFakeDb();
    let innerOutcome = 'unsettled', innerError = '';
    let outerCalls = 0;
    const doEnsure = () => {
      outerCalls++;
      const inner = runEnsure(env, 'source-tables', async () => {});
      inner.then(() => { innerOutcome = 'fulfilled'; }, (e) => { innerOutcome = 'rejected'; innerError = String(e && e.message || e); });
      return delay(30);
    };
    const outer = runEnsure(env, 'source-tables', doEnsure);
    // The inner promise must settle fast: if it deadlocks, this times out.
    const fast = await Promise.race([delay(500).then(() => 'timeout'), (async () => { await delay(150); return innerOutcome; })()]);
    const outerResult = await outer;
    check('U5 reentrant same-scope: inner rejects fast (no deadlock)', fast === 'rejected', 'fast=' + fast + ' outcome=' + innerOutcome);
    check('U5 reentrant same-scope: distinct reentrant error', /reentrant/i.test(innerError), innerError);
    check('U5 reentrant same-scope: outer unaffected (1 call, ready)', outerCalls === 1 && outerResult === true && readyCheck(env, 'source-tables') === true, 'calls=' + outerCalls + ' outer=' + outerResult);
  }
  // U6 join-after-head: a same-scope call made AFTER the sync head, from an
  // INDEPENDENT concurrent caller arriving during the async DDL, joins the
  // pending promise instead of starting a second ensure. (A same-scope call
  // awaited from INSIDE the doEnsure whose completion the pending waits on
  // is a circular wait by construction - no single-flight design can or
  // should resolve it; that case is the U5 fail-fast probe, which only the
  // synchronous head can detect.)
  {
    const env = createFakeDb();
    let calls = 0;
    const doEnsure = async () => { calls++; await delay(40); };
    const outer = runEnsure(env, 'order-analytics-table', doEnsure);
    await delay(10); // the outer's sync head has finished; the ensure is in flight
    const inner = runEnsure(env, 'order-analytics-table', async () => {});
    check('U6 join-after-head: inner joins pending (same promise)', inner === outer, 'same=' + (inner === outer));
    const [outerResult, innerResult] = await Promise.all([outer, inner]);
    check('U6 join-after-head: both fulfill, 1 call', outerResult === true && innerResult === true && calls === 1, 'outer=' + outerResult + ' inner=' + innerResult + ' calls=' + calls);
  }
  // U7 nested different-scope (source-tables -> order-analytics-table) x4.
  {
    const env = createFakeDb();
    let innerCalls = 0, outerCalls = 0;
    const innerEnsure = async () => { innerCalls++; await delay(20); };
    const outerEnsure = async () => { outerCalls++; await runEnsure(env, 'order-analytics-table', innerEnsure); await delay(10); };
    const results = await Promise.all(Array.from({ length: 4 }, () => runEnsure(env, 'source-tables', outerEnsure)));
    check('U7 nested different-scope x4: no deadlock, all true', results.every((r) => r === true), JSON.stringify(results));
    check('U7 nested different-scope x4: inner 1, outer 1', innerCalls === 1 && outerCalls === 1, 'inner=' + innerCalls + ' outer=' + outerCalls);
    check('U7 nested different-scope x4: both ready', readyCheck(env, 'source-tables') === true && readyCheck(env, 'order-analytics-table') === true, '');
  }
  // U8 scope independence, binding independence, fresh isolate revalidates.
  {
    const env = createFakeDb();
    let a = 0, b = 0;
    await runEnsure(env, 'order-analytics-table', async () => { a++; });
    await runEnsure(env, 'finance-core-tables', async () => { b++; });
    check('U8 scope independence: each scope ensures once', a === 1 && b === 1, 'a=' + a + ' b=' + b);
    const env2 = createFakeDb();
    let c = 0;
    await Promise.all([runEnsure(env, 'source-tables', async () => { c++; }), runEnsure(env2, 'source-tables', async () => { c++; })]);
    check('U8 binding independence: 1 ensure per binding', c === 2, 'c=' + c);
    const freshDb = createFakeDb();
    let d = 0;
    await runEnsure(freshDb, 'source-tables', async () => { d++; });
    check('U8 fresh isolate revalidates', d === 1, 'd=' + d);
  }
  // U9 no-DB env runs directly.
  {
    let ran = false;
    const r = await runEnsure({}, 'source-tables', async () => { ran = true; });
    check('U9 no-DB env: runs directly, returns true', r === true && ran === true, 'r=' + r + ' ran=' + ran);
  }
}

// ---------------------------------------------------------------- integration
print('== I wrapped product ensures ==');
let fc = null, rr = null, cr = null, intLoadError = '';
try {
  fc = await import('../apps/worker-api/src/core/orders/finance-core.js');
  rr = await import('../apps/worker-api/src/core/returns/reverse-core.js');
  cr = await import('../apps/worker-api/src/routes/orders/cost-resolution.js');
} catch (e) { intLoadError = String(e && e.message || e).split('\n')[0]; }
check('I0 finance-core.js loads', !!fc, intLoadError);
check('I0 reverse-core.js loads (ESM cycle with asc is safe)', !!rr, intLoadError);
check('I0 cost-resolution.js loads', !!cr, intLoadError);

const WRAPPED = [];
if (asc && fc && rr && cr) {
  WRAPPED.push(['order-analytics-table', asc.ensureOrderAnalyticsTable]);
  WRAPPED.push(['source-tables', asc.ensureSourceTables]);
  WRAPPED.push(['finance-core-tables', fc.ensureOrderFinanceCoreTables]);
  WRAPPED.push(['return-reverse-ledger-table', rr.ensureReturnReverseLedgerTable]);
  WRAPPED.push(['order-fee-details-read-table', cr.ensureOrderFeeDetailsReadTable]);
  for (const [scope, fn] of WRAPPED) {
    check(`I0 ${scope} wrapper is a function`, typeof fn === 'function', typeof fn);
  }
}

// I1: concurrent x8 DDL == sequential 1x DDL per scope (fresh db each).
for (const [scope, fn] of WRAPPED) {
  const seqEnv = createFakeDb();
  await fn(seqEnv);
  const seqDdl = seqEnv.counters.ddl;
  const conEnv = createFakeDb();
  await Promise.all(Array.from({ length: 8 }, () => fn(conEnv)));
  const conDdl = conEnv.counters.ddl;
  check(`I1 ${scope}: concurrent x8 DDL == sequential 1x`, conDdl === seqDdl && seqDdl > 0, 'seq=' + seqDdl + ' con=' + conDdl);
}
// I3: warm x8 after cold: 0 new DDL.
for (const [scope, fn] of WRAPPED) {
  const env = createFakeDb();
  await fn(env);
  const before = env.counters.ddl;
  await Promise.all(Array.from({ length: 8 }, () => fn(env)));
  check(`I3 ${scope}: warm x8 adds 0 DDL`, env.counters.ddl === before, 'before=' + before + ' after=' + env.counters.ddl);
}
// I2: TOCTOU two-binding proof — order_analytics exists but LACKS
// loss_reason_code; two bindings ensure concurrently; both must fulfill and
// the column must exist exactly once (no duplicate-column escape).
{
  const env = createFakeDb();
  // Full product order_analytics column list MINUS loss_reason_code (the column
  // under race). A short fixture table breaks the ensure itself (the
  // idx_order_analytics_computed_at index needs computed_at to exist).
  env._db.exec(`CREATE TABLE order_analytics (
    order_sn TEXT PRIMARY KEY, platform TEXT DEFAULT '', shop TEXT DEFAULT '',
    order_date TEXT DEFAULT '', order_hour INTEGER DEFAULT 0,
    customer_name TEXT DEFAULT '', oms_status TEXT DEFAULT '',
    shipping_status TEXT DEFAULT '', revenue REAL DEFAULT 0,
    actual_income REAL DEFAULT 0, actual_income_source TEXT DEFAULT '',
    income_status TEXT DEFAULT '', income_synced_at TEXT DEFAULT '',
    platform_fees REAL DEFAULT 0, cost_of_goods REAL DEFAULT 0,
    ads_cost_allocated REAL DEFAULT 0, ads_cpo REAL DEFAULT 0,
    ads_cpo_basis TEXT DEFAULT '', ads_cpo_denominator INTEGER DEFAULT 0,
    ads_cpo_total_spend REAL DEFAULT 0, ads_allocation_method TEXT DEFAULT '',
    refund_deduction REAL DEFAULT 0, refund_reason TEXT DEFAULT '',
    return_status TEXT DEFAULT '', net_profit REAL DEFAULT 0,
    margin_pct REAL DEFAULT 0, sku_count INTEGER DEFAULT 0,
    qty_total REAL DEFAULT 0, warning TEXT DEFAULT '',
    loss_reason_label_vi TEXT DEFAULT '', loss_priority INTEGER DEFAULT 0,
    suggested_action_code TEXT DEFAULT 'NONE',
    suggested_action_label_vi TEXT DEFAULT '',
    data_confidence TEXT DEFAULT 'CONFIRMED', ads_note_label_vi TEXT DEFAULT '',
    formula_display_json TEXT DEFAULT '{}', source_json TEXT DEFAULT '{}',
    computed_at TEXT DEFAULT (datetime('now', '+7 hours'))
  )`);
  const env2 = env.secondBinding();
  let err1 = '', err2 = '';
  const p1 = asc.ensureOrderAnalyticsTable(env).catch((e) => { err1 = String(e && e.message || e); });
  const p2 = asc.ensureOrderAnalyticsTable(env2).catch((e) => { err2 = String(e && e.message || e); });
  await Promise.all([p1, p2]);
  const cols = env._db.prepare(`SELECT name FROM pragma_table_info('order_analytics') WHERE name = 'loss_reason_code'`).all();
  check('I2 TOCTOU two bindings: both fulfill (no duplicate-column escape)', err1 === '' && err2 === '', 'err1=' + err1 + ' err2=' + err2);
  check('I2 TOCTOU two bindings: column exists exactly once', cols.length === 1, 'cols=' + cols.length);
}
// I4: schema intact after concurrent ensures.
{
  const env = createFakeDb();
  await Promise.all([
    asc.ensureSourceTables(env),
    fc.ensureOrderFinanceCoreTables(env),
    rr.ensureReturnReverseLedgerTable(env),
    cr.ensureOrderFeeDetailsReadTable(env),
  ]);
  const has = (table, col) => env._db.prepare(`SELECT COUNT(*) c FROM pragma_table_info(?) WHERE name = ?`).get(table, col).c === 1;
  check('I4 schema: order_analytics has all 12 added columns',
    ['ads_cpo', 'ads_cpo_basis', 'ads_cpo_denominator', 'ads_cpo_total_spend', 'loss_reason_code', 'loss_reason_label_vi', 'loss_priority', 'suggested_action_code', 'suggested_action_label_vi', 'data_confidence', 'ads_note_label_vi', 'formula_display_json'].every((c) => has('order_analytics', c)), '');
  check('I4 schema: reverse ledger has source_detail + source_updated_at',
    has('marketplace_return_reverse_ledger', 'source_detail') && has('marketplace_return_reverse_ledger', 'source_updated_at'), '');
  const tables = env._db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all().map((r) => r.name);
  check('I4 schema: finance snapshots + fee details tables exist',
    tables.includes('marketplace_order_finance_daily_snapshots') && tables.includes('order_fee_details'), tables.join(','));
}

print('---');
print(`WP4 SINGLEFLIGHT: total=${total} passed=${passed} failed=${total - passed}`);
if (failures.length) {
  for (const f of failures) print(' - ' + f);
  print('D1 R13 WP4 SINGLEFLIGHT TESTS FAILED');
  process.exit(1);
} else {
  print('D1 R13 WP4 SINGLEFLIGHT TESTS PASSED');
}
