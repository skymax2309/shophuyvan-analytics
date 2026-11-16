// LOCAL-only fee-before-order receipt and CAS regression using actual Finance Core + API writer.
import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { installApiSyncCommonFoundationOrders } from '../apps/worker-api/src/routes/api-sync/common/foundation-orders.js'
import { ensureSourceTables } from '../apps/worker-api/src/core/orders/analytics-shared-core.js'
import {
  ensureOrderFinanceCoreTables, readFinanceFeePendingForRebuild,
  clearFinanceFeePendingAfterRebuild, rebuildOrderFinanceDailySnapshots,
  loadOrderFinanceCore
} from '../apps/worker-api/src/core/orders/finance-core.js'

const fee = {
  order_id: 'FEE-FIRST-1', platform: 'shopee', shop: 'scope-shop',
  source: 'shopee.payment.get_income_detail', fee_commission: 5000,
  fee_payment: 1000, fee_service: 100, fee_affiliate: 0, fee_piship: 0,
  fee_handling: 0, fee_ads: 0, fee_shipping: 0, tax_vat: 0, tax_pit: 0,
  total_fees: 6100, settlement: 93900, raw_data: '{"confidence":"confirmed"}'
}
const key = 'fee_unresolved:FEE-FIRST-1'
const datedKey = 'fee_pending:2026-11-15|shopee|scope-shop'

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
const options = { from: '2026-11-15', to: '2026-11-15', platform: 'shopee', shop: 'scope-shop' }

test('fee arrives without order: unknown date stays explicitly unresolved; no synthetic scope', async () => {
  const f = await fixture()
  try {
    assert.equal(await f.core.saveOrderFeeDetails(f.env, [fee]), 1)
    assert.deepEqual({ key: f.get().scope_key, date: f.get().snapshot_date, generation: f.get().generation },
      { key, date: '', generation: 1 })
    assert.equal(f.feeStored(), 5000)
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM marketplace_order_finance_snapshot_dirty WHERE scope_key LIKE 'fee_pending:%'").get().n, 0)
    assert.deepEqual(await readFinanceFeePendingForRebuild(f.env, options), [])
  } finally { f.close() }
})

test('unchanged replay costs no dirty increment; changing fee increments unresolved generation', async () => {
  const f = await fixture()
  try {
    await f.core.saveOrderFeeDetails(f.env, [fee])
    await f.core.saveOrderFeeDetails(f.env, [fee])
    assert.equal(f.get().generation, 1)
    await f.core.saveOrderFeeDetails(f.env, [{ ...fee, fee_commission: 5500, total_fees: 6600 }])
    assert.equal(f.get().generation, 2)
    assert.equal(f.feeStored(), 5500)
  } finally { f.close() }
})

test('health query always reports unresolved fee as stale for matching shop, regardless date window', async () => {
  const f = await fixture()
  try {
    await f.core.saveOrderFeeDetails(f.env, [fee])
    const health = await loadOrderFinanceCore(f.env, options)
    assert.equal(health.status, 'stale', JSON.stringify(health.snapshot_health))
    assert.ok(health.snapshot_health.stale_reasons.includes('finance_snapshot_dirty_since_rebuild'), JSON.stringify(health.snapshot_health))
    const unrelated = await loadOrderFinanceCore(f.env, { ...options, shop: 'other-shop' })
    assert.equal(unrelated.snapshot_health.daily_snapshot_dirty_scopes, 0)
    const otherDate = await loadOrderFinanceCore(f.env, { ...options, from: '2025-01-01', to: '2025-01-01' })
    assert.equal(otherDate.snapshot_health.daily_snapshot_dirty_scopes, 1)
  } finally { f.close() }
})

test('snapshot-only cannot clear unresolved; CAS cannot ACK an unmatched fee', async () => {
  const f = await fixture()
  try {
    await f.core.saveOrderFeeDetails(f.env, [fee])
    await rebuildOrderFinanceDailySnapshots(f.env, options)
    assert.equal(f.get().generation, 1)
    assert.deepEqual(await readFinanceFeePendingForRebuild(f.env, options), [])
    assert.equal((await clearFinanceFeePendingAfterRebuild(f.env, [{ key, generation: 1 }])).cleared, 0)
    assert.equal(f.get().generation, 1)
  } finally { f.close() }
})

test('trusted order date and owner resolve fee; wrong window/shop/platform remain isolated', async () => {
  const f = await fixture()
  try {
    await f.core.saveOrderFeeDetails(f.env, [fee])
    f.sqlite.prepare('INSERT INTO orders_v2 (order_id,platform,shop,order_date) VALUES (?,?,?,?)')
      .run(fee.order_id, 'shopee', 'scope-shop', '2026-11-15')
    const observed = await readFinanceFeePendingForRebuild(f.env, options)
    assert.deepEqual(observed, [{ key, generation: 1 }])
    assert.deepEqual(await readFinanceFeePendingForRebuild(f.env, { ...options, shop: 'other-shop' }), [])
    assert.deepEqual(await readFinanceFeePendingForRebuild(f.env, { ...options, platform: 'lazada' }), [])
    assert.deepEqual(await readFinanceFeePendingForRebuild(f.env, { ...options, from: '2026-11-16', to: '2026-11-16' }), [])
    assert.equal((await clearFinanceFeePendingAfterRebuild(f.env, observed)).cleared, 1)
    assert.equal(f.get(), null)
  } finally { f.close() }
})

test('new unresolved generation survives stale CAS ACK until a complete later rebuild', async () => {
  const f = await fixture()
  try {
    await f.core.saveOrderFeeDetails(f.env, [fee])
    f.sqlite.prepare('INSERT INTO orders_v2 (order_id,platform,shop,order_date) VALUES (?,?,?,?)')
      .run(fee.order_id, 'shopee', 'scope-shop', '2026-11-15')
    const observed = await readFinanceFeePendingForRebuild(f.env, options)
    f.sqlite.prepare("UPDATE orders_v2 SET order_date='' WHERE order_id=?").run(fee.order_id)
    await f.core.saveOrderFeeDetails(f.env, [{ ...fee, fee_commission: 5200, total_fees: 6300 }])
    assert.equal(f.get().generation, 2)
    f.sqlite.prepare('UPDATE orders_v2 SET order_date=? WHERE order_id=?').run('2026-11-15', fee.order_id)
    assert.equal((await clearFinanceFeePendingAfterRebuild(f.env, observed)).cleared, 0)
    assert.equal(f.get().generation, 2)
    const latest = await readFinanceFeePendingForRebuild(f.env, options)
    assert.deepEqual(latest, [{ key, generation: 2 }])
  } finally { f.close() }
})

test('dated order writes standard fee_pending while previous unresolved receipt persists', async () => {
  const f = await fixture()
  try {
    await f.core.saveOrderFeeDetails(f.env, [fee])
    f.sqlite.prepare('INSERT INTO orders_v2 (order_id,platform,shop,order_date) VALUES (?,?,?,?)')
      .run(fee.order_id, 'shopee', 'scope-shop', '2026-11-15')
    await f.core.saveOrderFeeDetails(f.env, [{ ...fee, fee_commission: 6500, total_fees: 7600 }])
    assert.equal(f.get().generation, 1)
    assert.equal(f.sqlite.prepare('SELECT generation FROM marketplace_order_finance_snapshot_dirty WHERE scope_key=?').get(datedKey).generation, 1)
    const observed = await readFinanceFeePendingForRebuild(f.env, options)
    assert.equal(observed.length, 2)
  } finally { f.close() }
})

test('transaction failure rolls back both fee row and unresolved marker', async () => {
  const f = await fixture()
  try {
    f.sqlite.exec("CREATE TRIGGER fail_fee BEFORE INSERT ON order_fee_details BEGIN SELECT RAISE(ABORT,'LOCAL_FEE_FAILURE'); END;")
    await assert.rejects(() => f.core.saveOrderFeeDetails(f.env, [fee]), /LOCAL_FEE_FAILURE/)
    assert.equal(f.get(), null)
    assert.equal(f.feeStored(), undefined)
  } finally { f.close() }
})

test('owner collision fails closed and cannot fabricate another shop pending record', async () => {
  const f = await fixture()
  try {
    f.sqlite.prepare('INSERT INTO orders_v2 (order_id,platform,shop,order_date) VALUES (?,?,?,?)')
      .run(fee.order_id, 'shopee', 'other-shop', '')
    await assert.rejects(() => f.core.saveOrderFeeDetails(f.env, [fee]), /ORDER_ID_OWNER_CONFLICT/)
    assert.equal(f.get(), null)
  } finally { f.close() }
})

test('unresolved and standard fee pending count toward same fail-closed scope cap', async () => {
  const f = await fixture()
  try {
    await f.core.saveOrderFeeDetails(f.env, [fee])
    f.sqlite.prepare('INSERT INTO orders_v2 (order_id,platform,shop,order_date) VALUES (?,?,?,?)')
      .run(fee.order_id, 'shopee', 'scope-shop', '2026-11-15')
    await f.core.saveOrderFeeDetails(f.env, [{ ...fee, fee_commission: 7000, total_fees: 8100 }])
    f.env.FINANCE_DIRTY_CAS_MAX_SCOPES = 1
    await assert.rejects(() => readFinanceFeePendingForRebuild(f.env, options), /SCOPE_CAP_EXCEEDED/)
  } finally { f.close() }
})
