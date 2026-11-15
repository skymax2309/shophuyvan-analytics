// Finance P7/B2 upstream fee snapshot-freshness contract on actual product modules.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { installApiSyncCommonFoundationOrders } from '../apps/worker-api/src/routes/api-sync/common/foundation-orders.js';
import {
  readFinanceFeePendingForRebuild,
  clearFinanceFeePendingAfterRebuild,
  rebuildOrderFinanceDailySnapshots,
} from '../apps/worker-api/src/core/orders/finance-core.js';

const key='fee_pending:2026-11-15|shopee|shop-a';
const fee={order_id:'CASE-FEE-1',platform:'shopee',shop:'shop-a',source:'shopee.payment.get_income_detail',
 fee_commission:5000,fee_payment:1000,fee_service:2000,fee_affiliate:0,
 fee_piship:0,fee_handling:0,fee_ads:0,fee_shipping:0,tax_vat:0,tax_pit:0,
 total_fees:8000,settlement:92000,raw_data:'{"source":"finance-confirmed"}'};

function envFixture(){
  const sqlite=new DatabaseSync(':memory:');
  sqlite.exec([
    'CREATE TABLE orders_v2 (order_id TEXT PRIMARY KEY, platform TEXT, shop TEXT,order_date TEXT,order_type TEXT);',
    'CREATE TABLE order_analytics (order_sn TEXT PRIMARY KEY,order_date TEXT,platform TEXT,shop TEXT,revenue REAL,',
    'actual_income REAL,actual_income_source TEXT,platform_fees REAL,cost_of_goods REAL,',
    'ads_cost_allocated REAL,refund_deduction REAL,net_profit REAL);',
    "INSERT INTO orders_v2 VALUES ('CASE-FEE-1','shopee','shop-a','2026-11-15','normal');",
    "INSERT INTO order_analytics VALUES ('CASE-FEE-1','2026-11-15','shopee','shop-a',100000,90000,",
    "'shopee.payment.get_income_detail',8000,30000,0,0,52000);"
  ].join(' '));
  const DB={
    prepare(sql){
      const stmt=sqlite.prepare(sql);
      function bound(params) {
        return {
          run(){const result=stmt.run(...params);return {success:true,meta:{changes:result.changes},changes:result.changes};},
          first(){return stmt.get(...params)??null;},
          all(){return {results:stmt.all(...params)};},
          bind(...args){return bound(args);}
        };
      }
      return bound([]);
    },
    batch(stmts){
      sqlite.exec('BEGIN IMMEDIATE');
      try{
        const results=stmts.map(stmt=>stmt.run());
        sqlite.exec('COMMIT');
        return results;
      }catch(error){sqlite.exec('ROLLBACK');throw error;}
    }
  };
  const env={DB};
  const core={};
  installApiSyncCommonFoundationOrders(core);
  return {
    sqlite,env,core,
    pending(){return sqlite.prepare('SELECT scope_key,generation FROM marketplace_order_finance_snapshot_dirty WHERE scope_key=?').get(key)||null;},
    stored(){return sqlite.prepare('SELECT fee_commission,total_fees,settlement FROM order_fee_details WHERE order_id=?').get(fee.order_id)||null;},
    close(){sqlite.close();}
  };
}

test('first fee write atomically marks pending and identical replay adds zero writes',async()=>{
  const f=envFixture();
  try{
    assert.equal(await f.core.saveOrderFeeDetails(f.env,[fee]),1);
    assert.equal(f.pending().generation,1);
    assert.equal(f.stored().fee_commission,5000);
    assert.equal(await f.core.saveOrderFeeDetails(f.env,[fee]),1);
    assert.equal(f.pending().generation,1);
    assert.equal(f.stored().total_fees,8000);
  }finally{f.close();}
});

test('changed fee increments pending generation, snapshot-only rebuild CANNOT clear it',async()=>{
  const f=envFixture();
  try {
    await f.core.saveOrderFeeDetails(f.env,[fee]);
    await f.core.saveOrderFeeDetails(f.env,[{...fee,fee_commission:6000,total_fees:9000,settlement:91000}]);
    assert.equal(f.pending().generation,2);
    await rebuildOrderFinanceDailySnapshots(f.env,{from:'2026-11-15',to:'2026-11-15',platform:'shopee',shop:'shop-a'});
    assert.equal(f.pending().generation,2);
    const seen=await readFinanceFeePendingForRebuild(f.env,{from:'2026-11-15',to:'2026-11-15',platform:'shopee',shop:'shop-a'});
    assert.deepEqual(seen,[{key,generation:2}]);
  }finally{f.close();}
});

test('CAS ACK only clears generation observed before analytics rebuild, not newer fee update',async()=>{
  const f=envFixture();
  try{
    await f.core.saveOrderFeeDetails(f.env,[fee]);
    const seen=await readFinanceFeePendingForRebuild(f.env,{from:'2026-11-15',to:'2026-11-15'});
    await f.core.saveOrderFeeDetails(f.env,[{...fee,fee_commission:7000,total_fees:10000,settlement:90000}]);
    assert.equal((await clearFinanceFeePendingAfterRebuild(f.env,seen)).cleared,0);
    assert.equal(f.pending().generation,2);
    const second=await readFinanceFeePendingForRebuild(f.env,{from:'2026-11-15',to:'2026-11-15'});
    assert.equal((await clearFinanceFeePendingAfterRebuild(f.env,second)).cleared,1);
    assert.equal(f.pending(),null);
  }finally{f.close();}
});

test('fee write failure after marker rolls entire D1 transaction back',async()=>{
  const f=envFixture();
  try{
    await f.core.ensureOrderFeeDetailsTable(f.env);
    f.sqlite.exec("CREATE TRIGGER abort_fee_insert BEFORE INSERT ON order_fee_details "+
      "BEGIN SELECT RAISE(ABORT, 'TEST_FEE_WRITE_FAILED'); END;");
    await assert.rejects(()=>f.core.saveOrderFeeDetails(f.env,[fee]),/TEST_FEE_WRITE_FAILED/);
    assert.equal(f.pending(),null);
    assert.equal(f.stored(),null);
  }finally{f.close();}
});

test('cross-shop owner collision fails closed without creating dirty marker',async()=>{
  const f=envFixture();
  try{
    await f.core.saveOrderFeeDetails(f.env,[fee]);
    await assert.rejects(()=>f.core.saveOrderFeeDetails(f.env,[{...fee,shop:'shop-wrong'}]),/ORDER_ID_OWNER_CONFLICT/);
    assert.equal(f.pending().generation,1);
    assert.equal(f.stored().fee_commission,5000);
  }finally{f.close();}
});

test('fee pending read respects platform/shop/date and bounded cap',async()=>{
  const f=envFixture();
  try{
    await f.core.saveOrderFeeDetails(f.env,[fee]);
    assert.equal((await readFinanceFeePendingForRebuild(f.env,{from:'2026-11-16',to:'2026-11-16'})).length,0);
    assert.equal((await readFinanceFeePendingForRebuild(f.env,{shop:'other'})).length,0);
    assert.equal((await readFinanceFeePendingForRebuild(f.env,{platform:'lazada'})).length,0);
    assert.equal((await readFinanceFeePendingForRebuild(f.env,{platform:'shopee',shop:'shop-a'})).length,1);
    f.env.FINANCE_DIRTY_CAS_MAX_SCOPES=1;
    f.sqlite.prepare('INSERT INTO marketplace_order_finance_snapshot_dirty '+
      '(scope_key,snapshot_date,platform,shop,generation) VALUES(?,?,?,?,?)')
      .run('fee_pending:2026-11-15|shopee|shop-b','2026-11-15','shopee','shop-b',1);
    await assert.rejects(()=>readFinanceFeePendingForRebuild(f.env,{from:'2026-11-15',to:'2026-11-15'}),/CAP_EXCEEDED/);
  }finally{f.close();}
});
