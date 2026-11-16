// LOCAL-only full entry test fixture. All /api/ requests delegated to unmodified product index.js.
import fullWorker from '../apps/worker-api/src/index.js'
import { installApiSyncCommonFoundationOrders } from '../apps/worker-api/src/routes/api-sync/common/foundation-orders.js'
import { ensureSourceTables } from '../apps/worker-api/src/core/orders/analytics-shared-core.js'
import {
  ensureOrderFinanceCoreTables, readFinanceFeePendingForRebuild,
  clearFinanceFeePendingAfterRebuild, rebuildOrderFinanceDailySnapshots,
  loadOrderFinanceCore, backfillHistoricalFinanceFeeReceipts
} from '../apps/worker-api/src/core/orders/finance-core.js'

let testApplyEnabled = false
let testQuotaLevel = ''
const core = {}
installApiSyncCommonFoundationOrders(core)
const dateRange = { from: '2026-11-15', to: '2026-11-15', platform: 'shopee', shop: 'scope-shop' }
const orderColumns = [
  'order_id TEXT PRIMARY KEY', 'platform TEXT', 'shop TEXT', 'order_date TEXT',
  "order_type TEXT DEFAULT 'normal'", "oms_status TEXT DEFAULT 'PENDING'",
  "shipping_status TEXT DEFAULT 'LOGISTICS_REQUEST_CREATED'",
  "shipping_carrier TEXT DEFAULT ''", "tracking_number TEXT DEFAULT ''",
  'revenue REAL DEFAULT 0', 'raw_revenue REAL DEFAULT 0',
  'discount_shop REAL DEFAULT 0', 'discount_shopee REAL DEFAULT 0',
  "source_detail TEXT DEFAULT ''", "source_updated_at TEXT DEFAULT ''",
  "oms_updated_at TEXT DEFAULT ''"
]
function feeRow(p = {}) {
  const commission = p.commission ?? 5000
  return {
    order_id: p.order_id || 'FEE-FIRST-HTTP-1', platform: 'shopee',
    shop: p.shop === undefined ? 'scope-shop' : p.shop,
    source: 'shopee.payment.get_income_detail',
    fee_commission: commission,
    fee_payment: 1000, fee_service: 100, fee_affiliate: 0, fee_piship: 0,
    fee_handling: 0, fee_ads: 0, fee_shipping: 0, tax_vat: 0, tax_pit: 0,
    total_fees: commission + 1100, settlement: 100000 - commission - 1100,
    raw_data: '{"source":"verified_local_fixture"}'
  }
}
async function route(url, p, env) {
  const pathname = new URL(url).pathname
  if (pathname === '/init') {
    await env.DB.prepare('CREATE TABLE IF NOT EXISTS orders_v2 (' + orderColumns.join(',') + ')').run()
    await ensureSourceTables(env)
    await ensureOrderFinanceCoreTables(env)
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, username TEXT, password_hash TEXT, role TEXT, license_expire_at TEXT, created_at TEXT)").run()
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS app_sessions (token_hash TEXT PRIMARY KEY, user_id TEXT, expires_at TEXT, created_at TEXT, last_seen_at TEXT, user_agent TEXT)").run()
    for (const role of ['admin', 'manager', 'reviewer']) {
      const token = 'fixture-' + role + '-session'
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)))
      const hash = btoa(String.fromCharCode(...digest)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
      await env.DB.prepare('INSERT OR REPLACE INTO users (id,username,password_hash,role) VALUES (?,?,?,?)')
        .bind('local-' + role, 'fixture-' + role, 'synthetic-not-a-password', role).run()
      await env.DB.prepare('INSERT OR REPLACE INTO app_sessions (token_hash,user_id,expires_at,last_seen_at) VALUES (?,?,?,?)')
        .bind(hash, 'local-' + role, '2099-01-01T00:00:00Z', '2000-01-01 00:00:00').run()
    }
    return { initialized: true }
  }
  if (pathname === '/local/quota-level') {
    testQuotaLevel = String(p.level || '')
    return { quotaLevel: testQuotaLevel }
  }
  if (pathname === '/local/d1-meta') {
    const probe = await env.DB.prepare('SELECT order_id FROM order_fee_details WHERE order_id > ? ORDER BY order_id LIMIT ?').bind('', 1).all()
    return { dbMeta: probe.meta || null }
  }
  if (pathname === '/local/apply-flag') {
    testApplyEnabled = p.enabled === true
    return { applyEnabled: testApplyEnabled }
  }
  if (pathname === '/local/session-state') {
    const result = await env.DB.prepare('SELECT user_id,last_seen_at FROM app_sessions ORDER BY user_id').all()
    return { sessions: result.results }
  }
  if (pathname === '/legacy-seed') {
    const items = Array.isArray(p.rows) ? p.rows : []
    if (items.length > 30) throw new Error('LOCAL_LEGACY_SEED_TOO_LARGE')
    for (const item of items) {
      await env.DB.prepare(
        'INSERT OR IGNORE INTO order_fee_details ' +
        '(order_id,platform,shop,source,fee_commission,total_fees,raw_data) ' +
        'VALUES (?,?,?,?,?,?,?)'
      ).bind(item.id, item.platform ?? 'shopee', item.shop ?? 'scope-shop',
        'legacy-local-fixture', 900, 900, '{}').run()
    }
    return { seeded: items.length }
  }
  if (pathname === '/legacy-order') {
    await env.DB.prepare(
      'INSERT OR REPLACE INTO orders_v2 (order_id,platform,shop,order_date) VALUES (?,?,?,?)'
    ).bind(p.id, p.platform ?? 'shopee', p.shop ?? 'scope-shop', p.date ?? '').run()
    return { orderSeeded: true }
  }
  if (pathname === '/legacy-backfill') {
    return await backfillHistoricalFinanceFeeReceipts(env, p)
  }
  if (pathname === '/legacy-trigger') {
    if (p.enabled) {
      await env.DB.prepare(
        "CREATE TRIGGER fail_legacy_backfill BEFORE INSERT ON marketplace_order_finance_snapshot_dirty " +
        "WHEN NEW.scope_key = 'fee_unresolved:HIST-B2' BEGIN SELECT RAISE(ABORT, 'LOCAL_BACKFILL_BATCH_FAIL'); END;"
      ).run()
    } else {
      await env.DB.prepare('DROP TRIGGER IF EXISTS fail_legacy_backfill').run()
    }
    return { enabled: !!p.enabled }
  }
  if (pathname === '/legacy-plan') {
    const result = await env.DB.prepare(
      'EXPLAIN QUERY PLAN SELECT f.order_id FROM order_fee_details f ' +
      'WHERE f.order_id > ? ORDER BY f.order_id LIMIT ?'
    ).bind(p.afterOrderId ?? '', p.limit ?? 25).all()
    return { queryPlan: result.results }
  }
  if (pathname === '/write') {
    return { saved: await core.saveOrderFeeDetails(env, [feeRow(p)]) }
  }
  if (pathname === '/state') {
    const fees = await env.DB.prepare('SELECT order_id,platform,shop,fee_commission,total_fees FROM order_fee_details ORDER BY order_id').all()
    const pending = await env.DB.prepare('SELECT scope_key,snapshot_date,platform,shop,generation FROM marketplace_order_finance_snapshot_dirty WHERE platform != ? ORDER BY scope_key').bind('__seed__').all()
    const orders = await env.DB.prepare('SELECT order_id,platform,shop,order_date FROM orders_v2').all()
    return { fees: fees.results, pending: pending.results, orders: orders.results }
  }
  if (pathname === '/resolve') {
    if (!p.date || !p.shop) return { error: 'missing_date_or_shop' }
    await env.DB.prepare(
      "INSERT INTO orders_v2(order_id,platform,shop,order_date) VALUES(?, 'shopee', ?, ?) " +
      "ON CONFLICT(order_id) DO UPDATE SET order_date=excluded.order_date " +
      "WHERE orders_v2.platform='shopee' AND orders_v2.shop=excluded.shop"
    ).bind(p.order_id || 'FEE-FIRST-HTTP-1', p.shop, p.date).run()
    return { resolved: true }
  }
  if (pathname === '/date-clear') {
    await env.DB.prepare('UPDATE orders_v2 SET order_date=? WHERE order_id=?')
      .bind(p.date ?? '', p.order_id || 'FEE-FIRST-HTTP-1').run()
    return { adjusted: true }
  }
  if (pathname === '/observe') {
    return { observed: await readFinanceFeePendingForRebuild(env, { ...dateRange, ...p }) }
  }
  if (pathname === '/ack') {
    return await clearFinanceFeePendingAfterRebuild(env, p.observed || [])
  }
  if (pathname === '/snapshot') {
    return await rebuildOrderFinanceDailySnapshots(env, { ...dateRange, ...p })
  }
  if (pathname === '/health') {
    const result = await loadOrderFinanceCore(env, { ...dateRange, ...p })
    return { status: result.status, snapshot_health: result.snapshot_health }
  }
  if (pathname === '/failure') {
    if (p.enabled === true) {
      await env.DB.prepare("CREATE TRIGGER fail_fee_unscoped BEFORE UPDATE ON order_fee_details BEGIN SELECT RAISE(ABORT,'TEST_UNSCOPED_ROLLBACK'); END;").run()
    } else {
      await env.DB.prepare('DROP TRIGGER IF EXISTS fail_fee_unscoped').run()
    }
    return { enabled: p.enabled === true }
  }
  return { error: 'unknown_test_route' }
}
export default {
  async fetch(request, env) {
    try {
      const url = new URL(request.url)
      if (url.pathname === '/api/admin/auth/me' ||
          url.pathname === '/api/finance/legacy-fee-backfill' ||
          url.pathname === '/api/finance/legacy-fee-backfill/preview') {
        const testEnv = testApplyEnabled
          ? { ...env, FINANCE_LEGACY_FEE_BACKFILL_APPLY_ENABLED: '1' }
          : { ...env, FINANCE_LEGACY_FEE_BACKFILL_APPLY_ENABLED: '' }
        testEnv.D1_QUOTA_SIMULATED_LEVEL = testQuotaLevel
        return fullWorker.fetch(request, testEnv, { waitUntil() {} })
      }
      const payload = request.method === 'POST' ? await request.json() : {}
      return Response.json(await route(request.url, payload, env))
    } catch (error) {
      return Response.json({ error: String(error?.message || error) }, { status: 500 })
    }
  }
}
