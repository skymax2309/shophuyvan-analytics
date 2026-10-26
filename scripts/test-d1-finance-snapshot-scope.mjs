import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { loadOrderFinanceCore } from '../apps/worker-api/src/core/orders/finance-core.js'

const db = new DatabaseSync(':memory:')
try {
  db.exec(`
    CREATE TABLE orders_v2 (
      order_id TEXT PRIMARY KEY, order_type TEXT, order_date TEXT,
      platform TEXT, shop TEXT, revenue REAL
    );
    CREATE INDEX idx_test_orders_date_shop ON orders_v2(order_type, order_date, shop);
    CREATE TABLE order_items (id INTEGER PRIMARY KEY, order_id TEXT, revenue_line REAL);
    CREATE INDEX idx_test_item_order ON order_items(order_id);
    CREATE TABLE order_fee_details (id INTEGER PRIMARY KEY, order_id TEXT, raw_data TEXT);
    CREATE INDEX idx_test_fee_order ON order_fee_details(order_id);
    CREATE TABLE order_analytics (order_sn TEXT PRIMARY KEY, revenue REAL);
    CREATE TABLE marketplace_order_finance_daily_snapshots (snapshot_date TEXT);
  `)
  const orders = [
    ['A1','normal','2026-10-14','shopee','Shop A',100],
    ['A2','normal','2026-10-15','shopee','Shop A',50],
    ['B1','normal','2026-10-15','shopee','Shop B',200],
    ['B-MISSING','normal','2026-10-16','shopee','Shop B',80],
    ['OLD','normal','2026-09-01','shopee','Shop A',400],
    ['RET','return','2026-10-15','shopee','Shop A',900]
  ]
  const o = db.prepare('INSERT INTO orders_v2 VALUES (?,?,?,?,?,?)')
  const i = db.prepare('INSERT INTO order_items (order_id,revenue_line) VALUES (?,?)')
  const f = db.prepare('INSERT INTO order_fee_details (order_id,raw_data) VALUES (?,?)')
  const a = db.prepare('INSERT INTO order_analytics VALUES (?,?)')
  for (const row of orders) o.run(...row)
  for (const [id, rev] of [['A1',80],['A1',40],['A2',45],['B1',180],['B-MISSING',20],['OLD',800],['RET',1000]]) i.run(id,rev)
  for (const [id, rev] of [['A1',130],['B1',260],['OLD',900],['RET',1100]])
    f.run(id,JSON.stringify({order_income:{order_selling_price:rev}}))
  for (const [id,rev] of [['A1',130],['A2',50],['B1',240],['OLD',900],['RET',1100]])
    a.run(id,rev)

  // Out-of-window history must not be fully aggregated on a current-month dashboard read.
  db.exec('BEGIN')
  for (let n = 0; n < 3000; n++) {
    const id = `HISTORY-${n}`
    o.run(id,'normal','2026-01-15','shopee','Archive Shop',100)
    i.run(id,55)
    i.run(id,45)
    f.run(id,JSON.stringify({order_income:{order_selling_price:100}}))
    a.run(id,100)
  }
  db.exec('COMMIT')
  db.exec('ANALYZE')

  let sqlCalls=0
  const liveFormula = []
  const existingTables = new Set([
    'orders_v2','order_items','order_fee_details','order_analytics',
    'marketplace_order_finance_daily_snapshots'
  ])
  const env = { DB: { prepare(sql) {
    let params=[]
    return {
      bind(...values) {params=values;return this},
      run() {return {success:true}},
      all() {return {results:[]}},
      first() {
        if (sql.includes('sqlite_master')) return existingTables.has(params[0])?{name:params[0]}:null
        if (sql.includes('WITH scoped_orders AS (')) {
          sqlCalls+=1
          const result=db.prepare(sql).get(...params)
          liveFormula.push({sql,params,result})
          return result
        }
        if (sql.includes('snapshot_date BETWEEN')) return {total:0}
        return {}
      }
    }
  } } }
  const base={from:'2026-10-01',to:'2026-10-31'}
  await loadOrderFinanceCore(env,base)
  await loadOrderFinanceCore(env,{...base,shop:'Shop A'})
  await loadOrderFinanceCore(env,{...base,shop:'Shop B'})
  await loadOrderFinanceCore(env,{...base,shop:'Shop C'})
  assert.equal(sqlCalls,4, 'Exercise the actual Finance Core formula query for each scope')
  assert.deepEqual(
    liveFormula.map(x=>[
      x.result.source_normal_orders,
      x.result.missing_order_analytics_rows,
      x.result.revenue_formula_mismatch_orders,
      x.result.revenue_formula_mismatch_delta || 0
    ]),
    [[4,1,1,20],[2,0,0,0],[2,1,1,20],[0,0,0,0]],
    'Date/shop filtering, finance formula and missing data diagnostics must remain exact'
  )
  for (const {sql,params} of liveFormula) {
    assert.match(sql,/WITH scoped_orders AS \(/)
    assert.match(sql,/FROM scoped_orders so\s+INNER JOIN order_items oi/)
    assert.match(sql,/FROM scoped_orders so\s+INNER JOIN order_fee_details f/)
    assert.match(sql,/FROM scoped_orders o\s+LEFT JOIN order_analytics oa/)
    assert.doesNotMatch(sql,/FROM order_items\s+GROUP BY order_id/)
    assert.doesNotMatch(sql,/FROM order_fee_details\s+GROUP BY order_id/)
    const planner = db.prepare('EXPLAIN QUERY PLAN '+sql).all(...params)
    assert.ok(planner.length > 0)
    const planDetails = planner.map(row => String(row.detail)).join(' | ')
    assert.match(planDetails, /SEARCH oi USING INDEX idx_test_item_order/, 'Items must be reached by indexed order ID')
    assert.match(planDetails, /SEARCH f USING INDEX idx_test_fee_order/, 'Fees must be reached by indexed order ID')
    if (liveFormula[0]?.sql === sql) console.log('SQLite query plan:', planDetails)
  }
  console.log('PASS Finance Core scoped health: real module SQL, 4 independent date/shop scenarios, exact revenue/fee diagnostics and SQLite planner')
} finally { db.close() }
