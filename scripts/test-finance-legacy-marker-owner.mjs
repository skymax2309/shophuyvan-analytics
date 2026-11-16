// LOCAL_ONLY historical finance receipt backfill: actual Finance Core SQL and transactional node:sqlite.
import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { installApiSyncCommonFoundationOrders } from '../apps/worker-api/src/routes/api-sync/common/foundation-orders.js'
import { ensureSourceTables } from '../apps/worker-api/src/core/orders/analytics-shared-core.js'
import {
  ensureOrderFinanceCoreTables, backfillHistoricalFinanceFeeReceipts,
  readFinanceFeePendingForRebuild, clearFinanceFeePendingAfterRebuild
} from '../apps/worker-api/src/core/orders/finance-core.js'

async function fixture() {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec("CREATE TABLE orders_v2 (order_id TEXT PRIMARY KEY,platform TEXT,shop TEXT,order_date TEXT,order_type TEXT DEFAULT 'normal',revenue REAL DEFAULT 0);")
  const DB = {
    prepare(sql) {
      const statement = sqlite.prepare(sql)
      const bound = params => ({
        run() {
          const result = statement.run(...params)
          return { success: true, meta: { changes: result.changes }, changes: result.changes }
        },
        first() { return statement.get(...params) ?? null },
        all() { return { results: statement.all(...params) } },
        bind(...args) { return bound(args) }
      })
      return bound([])
    },
    batch(statements) {
      sqlite.exec('BEGIN IMMEDIATE')
      try {
        const result = statements.map(stmt => stmt.run())
        sqlite.exec('COMMIT')
        return result
      } catch (error) { sqlite.exec('ROLLBACK'); throw error }
    }
  }
  const env = { DB }
  const core = {}
  installApiSyncCommonFoundationOrders(core)
  await ensureSourceTables(env)
  await ensureOrderFinanceCoreTables(env)
  const get = () => sqlite.prepare('SELECT scope_key, snapshot_date, platform, shop, generation FROM marketplace_order_finance_snapshot_dirty WHERE scope_key=?').get(key) ?? null
  const feeStored = () => sqlite.prepare('SELECT fee_commission FROM order_fee_details WHERE order_id=?').get(fee.order_id)?.fee_commission
  return { sqlite, env, core, get, feeStored, close: () => sqlite.close() }
}

function legacy(f, id, shop = 'scope-shop', platform = 'shopee') {
  f.sqlite.prepare('INSERT INTO order_fee_details (order_id,platform,shop,source,fee_commission,total_fees,raw_data) VALUES (?,?,?,?,?,?,?)')
    .run(id,platform,shop,'legacy-import',900,900,'{}')
}
function order(f, id, shop = 'scope-shop', date = '2026-11-15', platform = 'shopee') {
  f.sqlite.prepare('INSERT INTO orders_v2(order_id,platform,shop,order_date) VALUES (?,?,?,?)')
    .run(id,platform,shop,date)
}
function receiptRows(f) {
  return f.sqlite.prepare("SELECT scope_key,snapshot_date,platform,shop,generation FROM marketplace_order_finance_snapshot_dirty WHERE scope_key LIKE 'fee_%' ORDER BY scope_key").all()
}
const backfill = (f, options = {}) => backfillHistoricalFinanceFeeReceipts(f.env, options)
const unresolved = id => 'fee_unresolved:' + id
const pending = (date = '2026-11-15', shop = 'scope-shop') => 'fee_pending:' + date + '|shopee|' + shop


function mark(f, scopeKey, { platform='shopee', shop='scope-shop', date='', generation=1 } = {}) {
  f.sqlite.prepare('INSERT INTO marketplace_order_finance_snapshot_dirty (scope_key,snapshot_date,platform,shop,generation) VALUES (?,?,?,?,?)')
    .run(scopeKey,date,platform,shop,generation)
}

test('mismatched unresolved shop rejects preview and entire apply page without new writes',async()=>{
  const f=await fixture()
  try {
    legacy(f,'AA01')
    legacy(f,'AA02')
    mark(f,unresolved('AA02'),{shop:'wrong-shop'})
    const before=await backfill(f,{limit:2})
    assert.equal(before.status,'BLOCKED')
    assert.equal(before.counts.markerConflicts,1)
    assert.equal(before.counts.planned,1)
    assert.equal(before.nextCursor,'')
    const after=await backfill(f,{mode:'apply',limit:2})
    assert.equal(after.status,'BLOCKED')
    assert.equal(after.marked,0)
    assert.equal(after.blocked[0].reason,'DIRTY_MARKER_OWNER_CONFLICT')
    assert.deepEqual(receiptRows(f).map(x=>x.scope_key),[unresolved('AA02')])
  }finally{f.close()}
})

test('unresolved marker with wrong platform cannot claim protection',async()=>{
  const f=await fixture()
  try {
    legacy(f,'BB01')
    mark(f,unresolved('BB01'),{platform:'tiktok'})
    const v=await backfill(f,{mode:'apply'})
    assert.equal(v.status,'BLOCKED')
    assert.equal(v.counts.alreadyProtected,0)
    assert.equal(v.counts.markerConflicts,1)
  }finally{f.close()}
})

test('unresolved marker with a fabricated date is blocked',async()=>{
  const f=await fixture()
  try{
    legacy(f,'CC01')
    mark(f,unresolved('CC01'),{date:'2026-11-15'})
    const v=await backfill(f,{mode:'apply'})
    assert.equal(v.status,'BLOCKED')
    assert.equal(v.marked,0)
  }finally{f.close()}
})

test('unresolved marker with zero generation is not valid provenance',async()=>{
  const f=await fixture()
  try{
    legacy(f,'DD01')
    mark(f,unresolved('DD01'),{generation:0})
    const v=await backfill(f,{mode:'apply'})
    assert.equal(v.status,'BLOCKED')
    assert.equal(v.counts.markerConflicts,1)
  }finally{f.close()}
})

test('dated marker with same scope key but wrong owner shop blocks',async()=>{
  const f=await fixture()
  try{
    legacy(f,'EE01');order(f,'EE01')
    mark(f,pending(),{shop:'another-shop',date:'2026-11-15'})
    const v=await backfill(f,{mode:'apply'})
    assert.equal(v.status,'BLOCKED')
    assert.equal(v.counts.alreadyProtected,0)
    assert.equal(receiptRows(f).length,1)
  }finally{f.close()}
})

test('dated marker with incorrect snapshot_date is blocked',async()=>{
  const f=await fixture()
  try{
    legacy(f,'FF01');order(f,'FF01')
    mark(f,pending(),{date:'2026-11-14'})
    const v=await backfill(f,{mode:'apply'})
    assert.equal(v.status,'BLOCKED')
    assert.equal(v.counts.markerConflicts,1)
  }finally{f.close()}
})

test('valid unresolved receipt plus invalid dated receipt still blocks',async()=>{
  const f=await fixture()
  try{
    legacy(f,'GG01');order(f,'GG01')
    mark(f,unresolved('GG01'))
    mark(f,pending(),{shop:'wrong-shop',date:'2026-11-15'})
    const v=await backfill(f,{mode:'apply'})
    assert.equal(v.status,'BLOCKED')
    assert.equal(v.counts.markerConflicts,1)
  }finally{f.close()}
})

test('correct pre-existing dated and unresolved receipts remain idempotent',async()=>{
  const f=await fixture()
  try{
    legacy(f,'HH01')
    legacy(f,'HH02');order(f,'HH02')
    mark(f,unresolved('HH01'),{generation:4})
    mark(f,pending(),{date:'2026-11-15',generation:9})
    const v=await backfill(f,{mode:'apply'})
    assert.equal(v.status,'PASS')
    assert.equal(v.marked,0)
    assert.equal(v.counts.alreadyProtected,2)
    assert.deepEqual(receiptRows(f).map(x=>x.generation),[9,4])
  }finally{f.close()}
})

test('owner corruption between preview and apply is not passed',async()=>{
  const f=await fixture()
  try{
    legacy(f,'II01')
    const preview=await backfill(f)
    assert.equal(preview.counts.planned,1)
    mark(f,unresolved('II01'),{shop:'wrong-shop'})
    const result=await backfill(f,{mode:'apply'})
    assert.equal(result.status,'BLOCKED')
    assert.equal(result.marked,0)
  }finally{f.close()}
})

test('postbatch owner corruption is flagged BLOCKED and rewinds cursor, never green',async()=>{
  const f=await fixture()
  try{
    legacy(f,'JJ01')
    const original=f.env.DB.batch.bind(f.env.DB)
    f.env.DB.batch=async statements=>{
      const result=await original(statements)
      f.sqlite.prepare("UPDATE marketplace_order_finance_snapshot_dirty SET shop='attacker-shop' WHERE scope_key=?").run(unresolved('JJ01'))
      return result
    }
    const result=await backfill(f,{mode:'apply'})
    assert.equal(result.status,'BLOCKED')
    assert.equal(result.nextCursor,'')
    assert.equal(result.marked,1) // batch already committed; no false rollback claim
    assert.equal(result.counts.markerConflicts,1)
    assert.equal(result.blocked[0].reason,'DIRTY_MARKER_OWNER_CONFLICT')
  }finally{f.close()}
})
