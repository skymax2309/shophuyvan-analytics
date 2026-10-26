import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { recordShopOrderStatusSyncDiagnostic, recordShopOrderSyncDiagnostic } from '../apps/worker-api/src/modules/api-sync/sync-diagnostics.js'
import { getCostSettings, calcProfit } from '../apps/worker-api/src/utils/db.js'
import { installApiSyncCommonFoundationOrders } from '../apps/worker-api/src/routes/api-sync/common/foundation-orders.js'

// Counting D1 shim: records every statement + rows changed.
const db = new DatabaseSync(':memory:')
const log = []
let stage = 'setup'
function exec(sql, args, mode) {
  const st = db.prepare(sql)
  if (mode === 'run') { const r = st.run(...args); log.push({ stage, sql, changes: Number(r.changes) }); return { success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } } }
  if (mode === 'first') { const row = st.get(...args) ?? null; log.push({ stage, sql, changes: 0 }); return row }
  const rows = st.all(...args); log.push({ stage, sql, changes: 0 }); return { results: rows, success: true, meta: {} }
}
function stmt(sql, args) {
  return {
    bind(...a) { return stmt(sql, a) },
    first: async () => exec(sql, args, 'first'),
    all: async () => exec(sql, args, 'all'),
    run: async () => exec(sql, args, 'run'),
    _sql: sql, _args: args
  }
}
const DB = {
  prepare: (sql) => stmt(sql, []),
  batch: async (stmts) => { const out = []; for (const s of stmts) out.push(await exec(s._sql, s._args, 'run')); return out },
  exec: async (sql) => { db.exec(sql); return { count: 1 } }
}
const env = { DB }
const stageStats = (name) => {
  const rows = log.filter((e) => e.stage === name)
  return { statements: rows.length, changes: rows.reduce((a, e) => a + e.changes, 0), alters: rows.filter((e) => /^\s*ALTER/i.test(e.sql)).length, shopWrites: rows.filter((e) => /UPDATE shops/i.test(e.sql)).reduce((a, e) => a + e.changes, 0) }
}

db.exec(`
CREATE TABLE shops (id INTEGER PRIMARY KEY, platform TEXT, shop_name TEXT, user_name TEXT, api_shop_id TEXT,
  last_order_sync_at TEXT DEFAULT '', last_order_sync_status TEXT DEFAULT '', last_order_sync_error TEXT DEFAULT '',
  last_order_status_sync_at TEXT DEFAULT '', last_order_status_sync_status TEXT DEFAULT '', last_order_status_sync_error TEXT DEFAULT '',
  last_webhook_event_at TEXT DEFAULT '', last_webhook_event_status TEXT DEFAULT '', last_webhook_event_error TEXT DEFAULT '');
INSERT INTO shops (id, platform, shop_name, user_name, api_shop_id) VALUES (1, 'shopee', 'Shop A', 'Shop A', 'A1');
CREATE TABLE orders_v2 (order_id TEXT PRIMARY KEY, platform TEXT, shop TEXT, order_date TEXT, revenue REAL, cost_invoice REAL DEFAULT 0, cost_real REAL DEFAULT 0,
  fee REAL, profit_invoice REAL, profit_real REAL, tax_flat REAL, tax_income REAL, fee_platform REAL, fee_payment REAL, fee_affiliate REAL, fee_ads REAL, fee_piship REAL, fee_service REAL,
  oms_status TEXT, shipping_status TEXT, order_type TEXT DEFAULT 'normal', shipping_carrier TEXT DEFAULT '', tracking_number TEXT DEFAULT '', cancel_reason TEXT DEFAULT '',
  status_source TEXT DEFAULT '', last_status_sync_at TEXT DEFAULT '', last_status_sync_status TEXT DEFAULT '', last_status_sync_error TEXT DEFAULT '',
  status_changed_at TEXT DEFAULT '', status_changed_count INTEGER DEFAULT 0, status_touched_24h INTEGER DEFAULT 0, next_retry_at TEXT DEFAULT '', oms_updated_at TEXT DEFAULT '', return_fee REAL DEFAULT 0);
CREATE TABLE order_items (order_id TEXT, cost_invoice REAL DEFAULT 0, cost_real REAL DEFAULT 0);
CREATE TABLE cost_settings (cost_key TEXT PRIMARY KEY, cost_value TEXT, cost_type TEXT DEFAULT 'percent');
INSERT INTO orders_v2 (order_id, platform, shop, order_date, revenue, oms_status, shipping_status) VALUES ('ORD-1', 'shopee', 'Shop A', '2026-10-23 10:00:00', 100000, 'PROCESSED', 'PROCESSED');
INSERT INTO order_items (order_id, cost_invoice, cost_real) VALUES ('ORD-1', 60000, 58000);
`)
const shopA = { id: 1, platform: 'shopee', shop_name: 'Shop A', user_name: 'Shop A', api_shop_id: 'A1' }

// ---------- 1. Diagnostics change gating ----------
{
  stage = 'diag-tick1'
  await recordShopOrderSyncDiagnostic(env, shopA, { status: 'ok', fetched: 0 })
  await recordShopOrderStatusSyncDiagnostic(env, shopA, { status: 'ok', checked: 0 })
  let s = stageStats('diag-tick1')
  assert.equal(s.alters, 0, 'no ALTER in the hot path once schema exists')
  assert.equal(s.shopWrites, 2, 'first tick records both stages')

  stage = 'diag-tick2-unchanged'
  await recordShopOrderSyncDiagnostic(env, shopA, { status: 'ok', fetched: 0 })
  await recordShopOrderStatusSyncDiagnostic(env, shopA, { status: 'ok', checked: 0 })
  s = stageStats('diag-tick2-unchanged')
  assert.equal(s.shopWrites, 0, 'unchanged tick writes nothing')
  assert.equal(s.alters, 0, 'unchanged tick attempts no DDL')

  stage = 'diag-error'
  await recordShopOrderSyncDiagnostic(env, shopA, { status: 'error', fetched: 0 }, new Error('token expired'))
  s = stageStats('diag-error')
  assert.equal(s.shopWrites, 1, 'an error is a status change and is always recorded')

  stage = 'diag-recover'
  await recordShopOrderSyncDiagnostic(env, shopA, { status: 'ok', fetched: 3 })
  s = stageStats('diag-recover')
  assert.equal(s.shopWrites, 1, 'recovery (error cleared) is recorded')

  // Heartbeat: same status but the stored timestamp is 7h old -> one write.
  db.prepare("UPDATE shops SET last_order_sync_at = ? WHERE id = 1").run(new Date(Date.now() - 7 * 3600 * 1000).toISOString())
  stage = 'diag-heartbeat'
  await recordShopOrderSyncDiagnostic(env, shopA, { status: 'ok', fetched: 0 })
  s = stageStats('diag-heartbeat')
  assert.equal(s.shopWrites, 1, 'stale heartbeat refreshes exactly once')
  console.log('1. diagnostics gating PASS')
}

// ---------- 2+3. Fee UPSERT + financials change predicates ----------
{
  const core = { calcProfit, getCostSettings }
  installApiSyncCommonFoundationOrders(core)
  const feeRow = { order_id: 'ORD-1', platform: 'shopee', shop: 'Shop A', source: 'test', fee_commission: 5000, fee_payment: 1000, fee_service: 2000, fee_affiliate: 0, fee_piship: 0, fee_handling: 0, fee_ads: 0, fee_shipping: 0, tax_vat: 0, tax_pit: 0, total_fees: 8000, settlement: 92000, raw_data: null }
  const rows = Array.from({ length: 20 }, (_, i) => ({ ...feeRow, order_id: `FEE-${i + 1}` }))

  stage = 'fee-first'
  await core.saveOrderFeeDetails(env, rows)
  let feeChanges = log.filter((e) => e.stage === 'fee-first' && /^\s*INSERT INTO order_fee_details/i.test(e.sql)).reduce((a, e) => a + e.changes, 0)
  assert.equal(feeChanges, 20, 'first save writes all rows')

  stage = 'fee-identical'
  await core.saveOrderFeeDetails(env, rows)
  feeChanges = log.filter((e) => e.stage === 'fee-identical' && /^\s*INSERT INTO order_fee_details/i.test(e.sql)).reduce((a, e) => a + e.changes, 0)
  assert.equal(feeChanges, 0, 'identical fee re-save writes nothing')

  stage = 'fee-one-changed'
  await core.saveOrderFeeDetails(env, rows.map((r) => (r.order_id === 'FEE-7' ? { ...r, fee_commission: 6000, total_fees: 9000 } : r)))
  feeChanges = log.filter((e) => e.stage === 'fee-one-changed' && /^\s*INSERT INTO order_fee_details/i.test(e.sql)).reduce((a, e) => a + e.changes, 0)
  assert.equal(feeChanges, 1, 'only the genuinely changed fee row is written')
  const stored = db.prepare('SELECT fee_commission FROM order_fee_details WHERE order_id = ?').get('FEE-7')
  assert.equal(stored.fee_commission, 6000, 'changed value persisted')

  const detail = { fee_commission: 5000, fee_payment: 1000, fee_service: 2000, fee_affiliate: 0, fee_piship: 0, fee_handling: 0, fee_ads: 0, fee_shipping: 0, tax_vat: 0, tax_pit: 0, total_fees: 8000, settlement: 92000 }
  stage = 'fin-first'
  const c1 = await core.updateOrderFinancialsFromFeeDetail(env, 'ORD-1', detail)
  assert.equal(c1, 1, 'first financial application writes')
  // The phase-1 calc reads the order's current fee fields as inputs, so the
  // second application converges (profit drops by the now-recorded fee)
  // and writes once; from the third application on the values are stable.
  stage = 'fin-converge'
  const c2 = await core.updateOrderFinancialsFromFeeDetail(env, 'ORD-1', detail)
  assert.equal(c2, 1, 'second application converges the calc inputs')
  const converged = db.prepare('SELECT profit_invoice FROM orders_v2 WHERE order_id = ?').get('ORD-1')
  assert.equal(converged.profit_invoice, 32000, 'converged profit reflects the recorded fee')
  stage = 'fin-identical'
  const c3 = await core.updateOrderFinancialsFromFeeDetail(env, 'ORD-1', detail)
  assert.equal(c3, 0, 'stable financial recompute writes nothing')
  stage = 'fin-changed'
  const c4 = await core.updateOrderFinancialsFromFeeDetail(env, 'ORD-1', { ...detail, fee_commission: 7000, total_fees: 10000 })
  assert.equal(c4, 1, 'changed fee recomputes and writes once')
  console.log('2+3. fee/financial predicates PASS')

  // ---------- 4. Status metadata 6h window ----------
  const bkkText = (epochMs) => {
    const d = new Date(epochMs + 7 * 3600 * 1000)
    const pad = (n) => String(n).padStart(2, '0')
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`
  }
  const metaChanges = (stageName) => log.filter((e) => e.stage === stageName && /last_status_sync_at =/.test(e.sql)).reduce((a, e) => a + e.changes, 0)
  // Warm-up call: the first touch may legitimately normalize legacy row
  // state (order_type etc.) and counts as a change; the window assertions
  // below measure only the metadata predicate on a normalized row.
  await core.updateSyncedOrder(env, 'ORD-1', { oms: 'PROCESSED', shipping: 'PROCESSED', reason: '' }, '', '')
  db.prepare("UPDATE orders_v2 SET last_status_sync_at = ?, last_status_sync_status = 'ok' WHERE order_id = 'ORD-1'").run(bkkText(Date.now() - 2 * 3600 * 1000))
  stage = 'meta-2h'
  await core.updateSyncedOrder(env, 'ORD-1', { oms: 'PROCESSED', shipping: 'PROCESSED', reason: '' }, '', '')
  assert.equal(metaChanges('meta-2h'), 0, 'metadata stays quiet inside the 6h window')
  db.prepare("UPDATE orders_v2 SET last_status_sync_at = ? WHERE order_id = 'ORD-1'").run(bkkText(Date.now() - 7 * 3600 * 1000))
  stage = 'meta-7h'
  await core.updateSyncedOrder(env, 'ORD-1', { oms: 'PROCESSED', shipping: 'PROCESSED', reason: '' }, '', '')
  assert.equal(metaChanges('meta-7h'), 1, 'metadata refreshes after the 6h window')
  console.log('4. status metadata window PASS')
}

console.log('D1 CHANGE-ONLY WRITES (CP3) TESTS PASSED')
