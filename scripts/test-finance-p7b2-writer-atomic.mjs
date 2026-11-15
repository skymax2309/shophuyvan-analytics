// Finance P7/B2 transaction regression: actual Finance Core SQL + local SQLite.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ensureOrderFinanceCoreTables,
  prepareFinanceDirtyMarkForOrderIds,
  prepareFinanceDirtyMarkForStaleOrders,
  rebuildOrderFinanceDailySnapshots,
} from '../apps/worker-api/src/core/orders/finance-core.js';

const sourcePath=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../apps/worker-api/src/routes/order-analytics/order-analytics-rebuild-core.js');

function makeDb() {
  const sqlite=new DatabaseSync(':memory:');
  sqlite.exec('CREATE TABLE orders_v2 (order_id TEXT PRIMARY KEY,order_date TEXT,platform TEXT,shop TEXT,order_type TEXT);'+
    'CREATE TABLE order_analytics (order_sn TEXT PRIMARY KEY,order_date TEXT,platform TEXT,shop TEXT,'+
    'revenue REAL,actual_income REAL,actual_income_source TEXT,platform_fees REAL,cost_of_goods REAL,'+
    'ads_cost_allocated REAL,refund_deduction REAL,net_profit REAL);');
  sqlite.prepare('INSERT INTO orders_v2 VALUES (?,?,?,?,?)').run('CASE-1','2026-11-15','shopee','shop-a','normal');
  sqlite.prepare('INSERT INTO order_analytics VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
    .run('CASE-1','2026-11-15','shopee','shop-a',100000,90000,'shopee.payment.get_income_detail',5000,30000,0,0,55000);
  const ddlCount={value:0};
  const DB={
    prepare(sql){
      const s=sqlite.prepare(sql);
      let args=[];
      const wrap={
        bind(...params){args=params;return wrap;},
        run(){if(/^\s*CREATE (?:TABLE|INDEX)\b/i.test(sql)) ddlCount.value++;
          const r=s.run(...args);return {success:true,meta:{changes:r.changes},changes:r.changes};},
        first(){return s.get(...args)??null;},
        all(){return {results:s.all(...args)};},
      };
      return wrap;
    },
    async batch(statements) {
      sqlite.exec('BEGIN IMMEDIATE');
      try{
        const results=statements.map(x=>x.run());
        sqlite.exec('COMMIT');
        return results;
      }catch(error){
        sqlite.exec('ROLLBACK');
        throw error;
      }
    }
  };
  const env={DB};
  return {
    env, sqlite,
    async init(){await ensureOrderFinanceCoreTables(env);},
    ddlCount(){return ddlCount.value;},
    rows(){return sqlite.prepare('SELECT scope_key,generation FROM marketplace_order_finance_snapshot_dirty WHERE platform != ? ORDER BY scope_key').all('__seed__');},
    live(){return sqlite.prepare('SELECT actual_income,shop FROM order_analytics WHERE order_sn = ?').get('CASE-1');},
    close(){sqlite.close();}
  };
}

test('concurrent cold finance ensures create two tables and two indexes once; warm DDL zero',async()=>{
  const d=makeDb();
  try{
    await Promise.all([d.init(),d.init(),d.init(),d.init()]);
    assert.equal(d.ddlCount(),4);
    await d.init();
    assert.equal(d.ddlCount(),4);
  }finally{d.close();}
});

test('income update and mark commit together, CAS can later clear marker',async()=>{
  const d=makeDb();
  try {
    await d.init();
    const old=prepareFinanceDirtyMarkForOrderIds(d.env,['CASE-1']);
    const update=d.env.DB.prepare('UPDATE order_analytics SET actual_income=?,net_profit=? WHERE order_sn=?').bind(80000,45000,'CASE-1');
    const newest=prepareFinanceDirtyMarkForOrderIds(d.env,['CASE-1']);
    await d.env.DB.batch([old,update,newest]);
    assert.equal(d.live().actual_income,80000);
    assert.ok(d.rows().some(x=>x.scope_key==='2026-11-15|shopee|shop-a'&&x.generation===2));
    const rebuilt=await rebuildOrderFinanceDailySnapshots(d.env,{from:'2026-11-15',to:'2026-11-15'});
    assert.equal(rebuilt.dirty_cleared,1);
    assert.equal(d.rows().length,0);
  } finally{d.close();}
});

test('shop move marks old and new exact scopes atomically',async()=>{
  const d=makeDb();
  try{
    await d.init();
    await d.env.DB.batch([
      prepareFinanceDirtyMarkForOrderIds(d.env,['CASE-1']),
      d.env.DB.prepare('UPDATE order_analytics SET shop = ? WHERE order_sn=?').bind('shop-b','CASE-1'),
      prepareFinanceDirtyMarkForOrderIds(d.env,['CASE-1'])
    ]);
    assert.deepEqual(d.rows().map(x=>x.scope_key),['2026-11-15|shopee|shop-a','2026-11-15|shopee|shop-b']);
  }finally{d.close();}
});

test('failed source update atomically rolls back prior dirty marker',async()=>{
  const d=makeDb();
  try {
    await d.init();
    await assert.rejects(()=>d.env.DB.batch([
      prepareFinanceDirtyMarkForOrderIds(d.env,['CASE-1']),
      d.env.DB.prepare('INSERT INTO order_analytics (order_sn,order_date) VALUES (?,?)').bind('CASE-1','2026-11-15'),
      prepareFinanceDirtyMarkForOrderIds(d.env,['CASE-1'])
    ]),/UNIQUE constraint failed/);
    assert.equal(d.rows().length,0);
    assert.equal(d.live().actual_income,90000);
  }finally{d.close();}
});

test('failed dirty INSERT rolls back source update in same batch',async()=>{
  const d=makeDb();
  try{
    await d.init();
    await d.env.DB.batch([prepareFinanceDirtyMarkForOrderIds(d.env,['CASE-1'])]);
    await assert.rejects(()=>d.env.DB.batch([
      d.env.DB.prepare('UPDATE order_analytics SET actual_income=? WHERE order_sn=?').bind(70000,'CASE-1'),
      d.env.DB.prepare('INSERT INTO marketplace_order_finance_snapshot_dirty (scope_key,snapshot_date,platform,shop) VALUES (?,?,?,?)')
        .bind('2026-11-15|shopee|shop-a','2026-11-15','shopee','shop-a')
    ]),/UNIQUE constraint failed/);
    assert.equal(d.live().actual_income,90000);
    assert.equal(d.rows().length,1);
    assert.equal(d.rows()[0].generation,1);
  }finally{d.close();}
});

test('stale deletion and mark commit together',async()=>{
  const d=makeDb();
  try{
    await d.init();
    d.sqlite.prepare('UPDATE orders_v2 SET order_type=? WHERE order_id=?').run('cancelled','CASE-1');
    const filter={where:'WHERE a.order_date >= ? AND a.order_date < ?',params:['2026-11-15','2026-11-16']};
    const mark=prepareFinanceDirtyMarkForStaleOrders(d.env,filter);
    const remove=d.env.DB.prepare('DELETE FROM order_analytics WHERE order_sn IN (SELECT a.order_sn FROM order_analytics a LEFT JOIN orders_v2 o ON o.order_id=a.order_sn WHERE a.order_date >= ? AND a.order_date < ? AND (o.order_id IS NULL OR COALESCE(o.order_type, \'\') != \'normal\'))')
      .bind(...filter.params);
    const results=await d.env.DB.batch([mark,remove]);
    assert.equal(results[1].meta.changes,1);
    assert.equal(d.live(),undefined);
    assert.equal(d.rows()[0].scope_key,'2026-11-15|shopee|shop-a');
  }finally{d.close();}
});

test('writer IDs bounds and stale scope filter fail closed',()=>{
  const d=makeDb();
  try{
    assert.throws(()=>prepareFinanceDirtyMarkForOrderIds(d.env,[]),/OUT_OF_BOUNDS/);
    assert.throws(()=>prepareFinanceDirtyMarkForOrderIds(d.env,Array.from({length:101},(_,i)=>'id'+i)),/OUT_OF_BOUNDS/);
    assert.throws(()=>prepareFinanceDirtyMarkForStaleOrders(d.env,{where:'1=1',params:[]}),/STALE_FILTER_INVALID/);
  }finally{d.close();}
});

test('real source routes all mutation categories through transaction marker statements',()=>{
  const src=fs.readFileSync(sourcePath,'utf8');
  assert.match(src,/const sourceStatements = chunk\.map\(/);
  assert.equal((src.match(/prepareFinanceDirtyMarkForOrderIds\(env, changedIds\)/g)||[]).length,4);
  assert.match(src,/env\.DB\.batch\(\[markStaleScopes, deleteStatement\]\)/);
  assert.match(src,/await ensureOrderFinanceCoreTables\(env\)/);
});
