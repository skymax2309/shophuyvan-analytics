// Product finance-core generation CAS regression against real local SQLite.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  rebuildOrderFinanceDailySnapshots,
  markFinanceSnapshotsDirty,
} from '../apps/worker-api/src/core/orders/finance-core.js';

const day='2026-11-15', platform='shopee', shop='shop-a';
const scope={date:day, platform, shop};
const scopeKey=day+'|'+platform+'|'+shop;
function setup() {
  const sqlite=new DatabaseSync(':memory:');
  sqlite.exec('CREATE TABLE order_analytics ('+
    'order_sn TEXT PRIMARY KEY, order_date TEXT, platform TEXT, shop TEXT,'+
    'revenue REAL, actual_income REAL, actual_income_source TEXT,'+
    'platform_fees REAL, cost_of_goods REAL, ads_cost_allocated REAL,'+
    'refund_deduction REAL, net_profit REAL)');
  sqlite.prepare('INSERT INTO order_analytics '+
    '(order_sn,order_date,platform,shop,revenue,actual_income,actual_income_source,'+
    'platform_fees,cost_of_goods,ads_cost_allocated,refund_deduction,net_profit)'+
    ' VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run(
    'SHV-TEST-1',day,platform,shop,100000,90000,'shopee.payment.get_income_detail',
    5000,30000,0,0,55000);
  let beforeCas=null;
  function sqlStatement(sql) {
    const stmt=sqlite.prepare(sql);
    function wrap(args) {
      return {
        text:sql,
        first() {return stmt.get(...args) ?? null;},
        all() {return {results:stmt.all(...args)};},
        run() {const r=stmt.run(...args);return {meta:{changes:r.changes},changes:r.changes};},
      };
    }
    return {...wrap([]),bind(...params) {return wrap(params);}};
  }
  const DB={
    prepare:sqlStatement,
    batch(statements) {
      if (beforeCas && statements.some(stmt=>/DELETE FROM marketplace_order_finance_snapshot_dirty WHERE scope_key = \? AND generation = \?/.test(stmt.text))) {
        const fn=beforeCas;beforeCas=null;fn(sqlite);
      }
      return statements.map(stmt=>stmt.run());
    },
  };
  return {
    sqlite, env:{DB},
    setBeforeCas(fn) {beforeCas=fn;},
    dirty() {return sqlite.prepare('SELECT generation FROM marketplace_order_finance_snapshot_dirty WHERE scope_key = ?').get(scopeKey) || null;},
    snapshot() {return sqlite.prepare('SELECT actual_income FROM marketplace_order_finance_daily_snapshots WHERE snapshot_key = ?').get(scopeKey) || null;},
    live() {return sqlite.prepare('SELECT actual_income FROM order_analytics WHERE order_sn = ?').get('SHV-TEST-1');},
    close() {sqlite.close();},
  };
}

test('first marker generation=1, normal rebuild clears exact generation and writes snapshot', async()=>{
  const t=setup();
  try {
    assert.equal((await markFinanceSnapshotsDirty(t.env,[scope])).marked,1);
    assert.equal(t.dirty()?.generation,1);
    const r=await rebuildOrderFinanceDailySnapshots(t.env,{from:day,to:day});
    assert.equal(r.status,'ok');
    assert.equal(r.dirty_cleared,1);
    assert.equal(t.dirty(),null);
    assert.equal(t.snapshot()?.actual_income,90000);
  } finally {t.close();}
});

test('race: new marker during stale rebuild survives generation-conditional delete, then clears next rebuild',async()=>{
  const t=setup();
  try {
    await markFinanceSnapshotsDirty(t.env,[scope]);
    t.setBeforeCas((sqlite)=>{
      sqlite.prepare('UPDATE order_analytics SET actual_income = ?, net_profit = ? WHERE order_sn = ?')
        .run(80000,45000,'SHV-TEST-1');
      sqlite.prepare('UPDATE marketplace_order_finance_snapshot_dirty SET generation = generation + 1 WHERE scope_key = ?')
        .run(scopeKey);
    });
    const first=await rebuildOrderFinanceDailySnapshots(t.env,{from:day,to:day});
    assert.equal(first.dirty_cleared,0);
    assert.equal(t.snapshot()?.actual_income,90000);
    assert.equal(t.live()?.actual_income,80000);
    assert.equal(t.dirty()?.generation,2);
    const second=await rebuildOrderFinanceDailySnapshots(t.env,{from:day,to:day});
    assert.equal(second.dirty_cleared,1);
    assert.equal(t.dirty(),null);
    assert.equal(t.snapshot()?.actual_income,80000);
  } finally {t.close();}
});

test('repeated mark increments generation before rebuild, no false fresh signal',async()=>{
  const t=setup();
  try{
    await markFinanceSnapshotsDirty(t.env,[scope]);
    await markFinanceSnapshotsDirty(t.env,[scope]);
    assert.equal(t.dirty()?.generation,2);
    assert.equal((await rebuildOrderFinanceDailySnapshots(t.env,{from:day,to:day})).dirty_cleared,1);
    assert.equal(t.dirty(),null);
  } finally{t.close();}
});

test('exceeding configured dirty-scope cap fails before writes or clears',async()=>{
  const t=setup();
  try{
    const second={date:'2026-11-14', platform:'lazada',shop:'shop-b'};
    await markFinanceSnapshotsDirty(t.env,[scope,second]);
    t.env.FINANCE_DIRTY_CAS_MAX_SCOPES='1';
    await assert.rejects(()=>rebuildOrderFinanceDailySnapshots(t.env,{from:'2026-11-14',to:day}),
      /FINANCE_DIRTY_CAS_SCOPE_CAP_EXCEEDED/);
    assert.equal(t.dirty()?.generation,1);
    assert.equal(t.snapshot(),null);
  } finally{t.close();}
});
