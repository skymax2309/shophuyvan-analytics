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

test('preview of empty database is readonly and returns completed cursor', async () => {
  const f = await fixture()
  try {
    const p = await backfill(f)
    assert.equal(p.mode, 'preview')
    assert.equal(p.counts.scanned, 0)
    assert.equal(p.hasMore, false)
    assert.equal(p.nextCursor, '')
    assert.deepEqual(receiptRows(f), [])
  } finally { f.close() }
})

test('legacy fee-only and dated fee both preview without any writes', async () => {
  const f = await fixture()
  try {
    legacy(f, 'L001')
    legacy(f, 'L002')
    order(f, 'L002')
    const p = await backfill(f, { limit: 2 })
    assert.equal(p.status, 'PASS')
    assert.equal(p.counts.planned, 2)
    assert.equal(p.counts.unresolved, 1)
    assert.equal(p.counts.dated, 1)
    assert.deepEqual(receiptRows(f), [])
  } finally { f.close() }
})

test('apply marks exact dated/unresolved keys; identical replay adds zero writes', async () => {
  const f = await fixture()
  try {
    legacy(f, 'L001')
    legacy(f, 'L002')
    order(f, 'L002')
    const a = await backfill(f, {mode:'apply'})
    assert.equal(a.marked, 2)
    assert.equal(a.status, 'PASS')
    assert.deepEqual(receiptRows(f).map(x=>x.scope_key), [pending(),unresolved('L001')])
    const b = await backfill(f, {mode:'apply'})
    assert.equal(b.counts.alreadyProtected, 2)
    assert.equal(b.marked, 0)
    assert.deepEqual(receiptRows(f).map(x=>x.generation), [1, 1])
  } finally { f.close() }
})

test('two historic orders share a date/shop marker with one new write', async () => {
  const f = await fixture()
  try {
    legacy(f, 'L001')
    legacy(f, 'L002')
    order(f, 'L001')
    order(f, 'L002')
    const r = await backfill(f, {mode:'apply'})
    assert.equal(r.status, 'PASS')
    assert.equal(r.marked, 1)
    assert.deepEqual(receiptRows(f).map(x=>x.scope_key), [pending()])
  } finally { f.close() }
})

test('one owner conflict blocks entire page, preserves all original fee rows', async () => {
  const f = await fixture()
  try {
    legacy(f, 'L001')
    legacy(f, 'L002')
    order(f, 'L002', 'other-shop')
    const r = await backfill(f, {mode:'apply'})
    assert.equal(r.status, 'BLOCKED')
    assert.equal(r.counts.ownerConflicts, 1)
    assert.equal(r.nextCursor, '')
    assert.deepEqual(receiptRows(f), [])
    assert.equal(f.sqlite.prepare('SELECT count(*) n FROM order_fee_details').get().n, 2)
  } finally { f.close() }
})

test('blank shop/identity blocks page and does not fabricate an unscoped scope', async () => {
  const f = await fixture()
  try {
    legacy(f, 'L001', '')
    const r = await backfill(f, {mode:'apply'})
    assert.equal(r.status, 'BLOCKED')
    assert.equal(r.counts.invalidIdentity, 1)
    assert.deepEqual(receiptRows(f), [])
  } finally { f.close() }
})

test('keyset cursor advances one bounded page and never skips the next order', async () => {
  const f = await fixture()
  try {
    for (let i=1;i<=4;i++) legacy(f, 'L00'+i)
    const p1 = await backfill(f,{mode:'apply',limit:2})
    assert.equal(p1.counts.scanned,2)
    assert.equal(p1.nextCursor,'L002')
    assert.equal(p1.hasMore,true)
    const p2 = await backfill(f,{mode:'apply',limit:2,afterOrderId:p1.nextCursor})
    assert.equal(p2.nextCursor,'L004')
    assert.equal(p2.hasMore,false)
    assert.equal(p2.marked,2)
    assert.equal(receiptRows(f).length,4)
  } finally { f.close() }
})

test('default no-write and invalid mode, limit, cursor are rejected fail closed', async () => {
  const f = await fixture()
  try {
    legacy(f,'L001')
    await assert.rejects(()=>backfill(f,{mode:'unexpected'}),/MODE_INVALID/)
    await assert.rejects(()=>backfill(f,{mode:'apply',limit:51}),/PAGE_LIMIT_INVALID/)
    await assert.rejects(()=>backfill(f,{mode:'apply',limit:0}),/PAGE_LIMIT_INVALID/)
    await assert.rejects(()=>backfill(f,{mode:'apply',afterOrderId:'x'.repeat(241)}),/CURSOR_INVALID/)
    assert.equal((await backfill(f)).marked,0)
    assert.deepEqual(receiptRows(f),[])
  } finally { f.close() }
})

test('injected D1 page INSERT failure rolls back every marker within one batch', async () => {
  const f = await fixture()
  try {
    legacy(f,'L001')
    legacy(f,'L002')
    f.sqlite.exec("CREATE TRIGGER fail_legacy_mark BEFORE INSERT ON marketplace_order_finance_snapshot_dirty WHEN NEW.scope_key='fee_unresolved:L002' BEGIN SELECT RAISE(ABORT,'TEST_PAGE_ATOMIC'); END;")
    await assert.rejects(()=>backfill(f,{mode:'apply'}),/TEST_PAGE_ATOMIC/)
    assert.deepEqual(receiptRows(f),[])
  } finally { f.close() }
})

test('a previously pending unresolved marker prevents duplicated dated mark', async () => {
  const f = await fixture()
  try {
    legacy(f,'L001')
    f.sqlite.prepare("INSERT INTO marketplace_order_finance_snapshot_dirty(scope_key,snapshot_date,platform,shop,generation) VALUES (?,'','shopee','scope-shop',4)").run(unresolved('L001'))
    order(f,'L001')
    const a=await backfill(f,{mode:'apply'})
    assert.equal(a.counts.alreadyProtected,1)
    assert.equal(a.marked,0)
    assert.deepEqual(receiptRows(f).map(x=>[x.scope_key,x.generation]),[[unresolved('L001'),4]])
    const observed=await readFinanceFeePendingForRebuild(f.env,{from:'2026-11-15',to:'2026-11-15',platform:'shopee',shop:'scope-shop'})
    assert.equal(observed[0].generation,4)
  } finally { f.close() }
})

test('source owner changes between preview and apply blocks without claiming success', async () => {
  const f=await fixture()
  try {
    legacy(f,'L001')
    const before=await backfill(f)
    assert.equal(before.counts.planned,1)
    order(f,'L001','wrong-shop')
    const after=await backfill(f,{mode:'apply'})
    assert.equal(after.status,'BLOCKED')
    assert.deepEqual(receiptRows(f),[])
  } finally { f.close() }
})

test('trusted dated fee marker remains pending until analytics rebuild CAS', async () => {
  const f=await fixture()
  try {
    legacy(f,'L001')
    order(f,'L001')
    const a=await backfill(f,{mode:'apply'})
    assert.equal(a.marked,1)
    const observed=await readFinanceFeePendingForRebuild(f.env,{from:'2026-11-15',to:'2026-11-15',shop:'scope-shop'})
    assert.equal(observed[0].key,pending())
    const newer=await f.env.DB.prepare(
      'UPDATE marketplace_order_finance_snapshot_dirty SET generation=generation+1 WHERE scope_key=?'
    ).bind(pending()).run()
    assert.equal(newer.meta.changes,1)
    const ack=await clearFinanceFeePendingAfterRebuild(f.env,observed)
    assert.equal(ack.cleared,0)
    assert.equal(receiptRows(f)[0].generation,2)
  } finally { f.close() }
})
