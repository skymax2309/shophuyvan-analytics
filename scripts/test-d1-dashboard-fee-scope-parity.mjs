import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { buildWhere } from '../apps/worker-api/src/utils/filters.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const relative = 'apps/worker-api/src/routes/dashboard/index.js'
// Frozen pre-hotfix SQL fixture keeps this regression valid after the optimization is committed.
const baselineSql = readFileSync(path.join(root, 'scripts/d1-dashboard-fee-bucket-baseline.sql.txt'), 'utf8')
const updated = readFileSync(path.join(root, relative), 'utf8')

function captureFeeSql(source, whereAlias) {
  const marker = 'feeBucketRow = await env.DB.prepare(`'
  const start = source.indexOf(marker)
  assert.ok(start > 0, 'Actual dashboard fee aggregation must be present')
  const after = start + marker.length
  const end = source.indexOf('`).bind(', after)
  assert.ok(end > after)
  const tail = source.slice(end, end + 80)
  const repeats = tail.includes('...aliasParams, ...aliasParams') ? 2 : 1
  return { sql: source.slice(after, end).replaceAll('${whereAlias}', whereAlias), repeats }
}

assert.match(updated, /WITH scoped_fee_orders AS \(/)
assert.match(updated, /INNER JOIN order_fee_details fd ON fd.order_id = so.order_id/)
assert.ok(updated.includes("GROUP BY LOWER(COALESCE(fd.platform, '')), fd.order_id"))
assert.match(baselineSql, /FROM order_fee_details/)
assert.doesNotMatch(baselineSql, /scoped_fee_orders/)

const db = new DatabaseSync(':memory:')
try {
  const detailNames = ['fee_commission','fee_payment','fee_service','fee_affiliate','fee_ads','fee_piship','fee_handling','fee_shipping','tax_vat','tax_pit','total_fees']
  const fallbackNames = ['fee_platform','fee_payment','fee_service','fee_affiliate','fee_ads','fee_piship','fee']
  db.exec(`
    CREATE TABLE orders_v2 (
      order_id TEXT PRIMARY KEY, order_type TEXT, order_date TEXT,
      platform TEXT, shop TEXT,
      ${fallbackNames.map(n=>n+' REAL').join(', ')}
    );
    CREATE INDEX idx_orders_scope ON orders_v2(order_type,order_date,shop);
    CREATE TABLE order_fee_details (
      row_id INTEGER PRIMARY KEY, order_id TEXT, platform TEXT,
      ${detailNames.map(n=>n+' REAL').join(', ')}
    );
    CREATE INDEX idx_fee_order ON order_fee_details(order_id);
  `)
  const insertOrder = db.prepare('INSERT INTO orders_v2 VALUES (' + Array(5+fallbackNames.length).fill('?').join(',') + ')')
  const insertFee = db.prepare('INSERT INTO order_fee_details (order_id,platform,' + detailNames.join(',') + ') VALUES (' + Array(2+detailNames.length).fill('?').join(',') + ')')
  function addOrder(id, date, shop, platform='shopee', type='normal') {
    insertOrder.run(id,type,date,platform,shop,7,8,9,10,11,12,57)
  }
  function addFee(id, platform, values=[]) {
    insertFee.run(id,platform,...detailNames.map((_,i)=>values[i]??0))
  }
  addOrder('A1','2026-10-10','Shop A')
  addOrder('A2','2026-10-11','Shop A')
  addOrder('B1','2026-10-12','Shop B')
  addOrder('T1','2026-10-13','Shop C','tiktok')
  addOrder('RET','2026-10-14','Shop A','shopee','return')
  addOrder('OLD','2026-01-14','Shop A')
  addFee('A1','shopee',[1,2,3,4,5,6,7,8,9,10,55])
  addFee('A1','SHOPEE',[2,3,4,5,6,7,8,9,10,11,65])
  addFee('A1','tiktok',[1000,1000,1000,1000,1000,1000,1000,1000,1000,1000,10000]) // wrong platform
  addFee('B1','shopee',[4,4,4,4,4,4,4,4,4,4,40])
  addFee('T1','tiktok',[0,0,0,0,0,0,0,0,0,0,0]) // zero is valid, fallback to sum
  addFee('RET','shopee',[20,20,20,20,20,20,20,20,20,20,200])
  addFee('OLD','shopee',[30,30,30,30,30,30,30,30,30,30,300])
  db.exec('BEGIN')
  for (let i=0;i<3000;i++) {
    const id='HISTORY-'+i
    addOrder(id,'2026-01-15','Archive Shop')
    addFee(id,'shopee',[1,1,1,1,1,1,1,1,1,1,10])
  }
  db.exec('COMMIT')
  db.exec('ANALYZE')

  const cases = [
    {}, // no explicit date/shop constraints: preserve broad dashboard semantics
    {from:'2026-10-01',to:'2026-10-31'},
    {from:'2026-10-01',to:'2026-10-31',shop:'Shop A'},
    {from:'2026-10-01',to:'2026-10-31',shops:['Shop A','Shop B']},
    {from:'2026-10-01',to:'2026-10-31',platform:'tiktok'},
    {from:'2026-10-01',to:'2026-10-31',shop:'Shop Z'},
    {from:'2026-01-01',to:'2026-01-31',shop:'Archive Shop'}
  ]
  for (const [caseIndex,filters] of cases.entries()) {
    const {where,params} = buildWhere(filters,'o.')
    const oldQuery = {sql:baselineSql.replaceAll('${whereAlias}',where),repeats:1}
    const newQuery = captureFeeSql(updated,where)
    assert.equal(oldQuery.repeats,1)
    assert.equal(newQuery.repeats,2)
    const baseline = db.prepare(oldQuery.sql).get(...params)
    const optimized = db.prepare(newQuery.sql).get(...params,...params)
    assert.deepEqual(optimized,baseline,'Dashboard fee field mismatch for case '+caseIndex)
    if (caseIndex === 2) {
      assert.equal(optimized.fee_scope_orders,2)
      assert.equal(optimized.fee_detail_orders,1) // A1 has fee, A2 has fallback only
      const plan = db.prepare('EXPLAIN QUERY PLAN '+newQuery.sql).all(...params,...params).map(row=>String(row.detail)).join(' | ')
      assert.match(plan,/idx_fee_order/,'Scoped fee lookup must use indexed order ID')
      console.log('SQLite plan:',plan)
    }
  }
  console.log('PASS dashboard fee scope: 7/7 frozen-baseline-vs-new SQL parity, multi-shop/platform, missing/zero details, 3000 archived orders and indexed fee lookup')
} finally { db.close() }
