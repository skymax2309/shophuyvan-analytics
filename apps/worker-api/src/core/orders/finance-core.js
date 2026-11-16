import { FINANCE_CORE_CALC_VERSION, FINANCE_CORE_SOURCE_MARKER, LAZADA_FINANCE_SOURCE, runFinanceSchemaEnsure } from './analytics-shared-core.js'

const PAYMENT_SOURCE = 'shopee.payment.get_income_detail'
const ESCROW_SOURCE = 'shopee.payment.get_escrow_detail'
const ESTIMATE_SOURCE = 'orders_v2_estimate_no_ads'

function cleanText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim()
}

function num(value) {
  const number = Number(value)
  return Number.isFinite(number) ? number : 0
}

function roundMoney(value) {
  return Math.round((num(value) + Number.EPSILON) * 100) / 100
}

function cleanYmd(value) {
  const text = cleanText(value)
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : ''
}

function cleanList(value) {
  if (Array.isArray(value)) return value.map(cleanText).filter(Boolean)
  return cleanText(value).split(',').map(cleanText).filter(Boolean)
}

function addDaysYmd(ymd, days = 1) {
  const [year, month, day] = String(ymd || '').split('-').map(Number)
  if (!year || !month || !day) return ymd
  const date = new Date(Date.UTC(year, month - 1, day + days))
  return date.toISOString().slice(0, 10)
}

function dateYmd(date) {
  const shifted = new Date(date.getTime() + 7 * 3600 * 1000)
  const yyyy = shifted.getUTCFullYear()
  const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(shifted.getUTCDate()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd}`
}

function defaultRange(days = 30) {
  const to = new Date()
  const from = new Date(to)
  from.setDate(from.getDate() - Math.max(Number(days || 30) - 1, 0))
  return { from: dateYmd(from), to: dateYmd(to) }
}

export function parseOrderFinanceOptions(options = {}) {
  const defaults = defaultRange(options.days || 30)
  const shops = cleanList(options.shops || options.shop)
  return {
    from: cleanYmd(options.from || options.date_from) || defaults.from,
    to: cleanYmd(options.to || options.date_to) || defaults.to,
    platform: cleanText(options.platform).toLowerCase(),
    shop: shops.length === 1 ? shops[0] : cleanText(options.shop),
    shops,
    limit: Math.min(Math.max(Number(options.limit || 80) || 80, 1), 500)
  }
}

function financeWhere(options, alias = 'oa') {
  const prefix = alias ? `${alias}.` : ''
  const conds = ['1=1']
  const params = []

  if (options.from) {
    conds.push(`${prefix}order_date >= ?`)
    params.push(options.from)
  }

  if (options.to) {
    conds.push(`${prefix}order_date < ?`)
    params.push(addDaysYmd(options.to, 1))
  }

  if (options.platform) {
    conds.push(`LOWER(COALESCE(${prefix}platform, '')) = ?`)
    params.push(options.platform)
  }

  const shops = Array.isArray(options.shops) && options.shops.length
    ? options.shops.map(cleanText).filter(Boolean)
    : (options.shop ? [cleanText(options.shop)] : [])
  if (shops.length > 1) {
    conds.push(`${prefix}shop IN (${shops.map(() => '?').join(',')})`)
    params.push(...shops)
  } else if (shops.length === 1) {
    conds.push(`${prefix}shop = ?`)
    params.push(shops[0])
  }

  return { where: `WHERE ${conds.join(' AND ')}`, params }
}

async function tableExists(env, name) {
  const row = await env.DB.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name=?`).bind(name).first()
  return Boolean(row)
}

function financeNormalOrderWhere(options, alias = 'o') {
  const prefix = alias ? `${alias}.` : ''
  const conds = [`${prefix}order_type = 'normal'`]
  const params = []

  if (options.from) {
    conds.push(`${prefix}order_date >= ?`)
    params.push(options.from)
  }

  if (options.to) {
    conds.push(`${prefix}order_date < ?`)
    params.push(addDaysYmd(options.to, 1))
  }

  if (options.platform) {
    conds.push(`LOWER(COALESCE(${prefix}platform, '')) = ?`)
    params.push(options.platform)
  }

  const shops = Array.isArray(options.shops) && options.shops.length
    ? options.shops.map(cleanText).filter(Boolean)
    : (options.shop ? [cleanText(options.shop)] : [])
  if (shops.length > 1) {
    conds.push(`${prefix}shop IN (${shops.map(() => '?').join(',')})`)
    params.push(...shops)
  } else if (shops.length === 1) {
    conds.push(`${prefix}shop = ?`)
    params.push(shops[0])
  }

  return { where: `WHERE ${conds.join(' AND ')}`, params }
}

function financeDailySnapshotWhere(options, alias = 's') {
  const prefix = alias ? `${alias}.` : ''
  const conds = ['1=1']
  const params = []

  if (options.from) {
    conds.push(`${prefix}snapshot_date >= ?`)
    params.push(options.from)
  }
  if (options.to) {
    conds.push(`${prefix}snapshot_date <= ?`)
    params.push(options.to)
  }
  if (options.platform) {
    conds.push(`LOWER(COALESCE(${prefix}platform, '')) = ?`)
    params.push(options.platform)
  }
  const shops = Array.isArray(options.shops) && options.shops.length
    ? options.shops.map(cleanText).filter(Boolean)
    : (options.shop ? [cleanText(options.shop)] : [])
  if (shops.length > 1) {
    conds.push(`${prefix}shop IN (${shops.map(() => '?').join(',')})`)
    params.push(...shops)
  } else if (shops.length === 1) {
    conds.push(`${prefix}shop = ?`)
    params.push(shops[0])
  }

  return { where: `WHERE ${conds.join(' AND ')}`, params }
}

export function summarizeFinanceSnapshotHealth(raw = {}) {
  const health = {
    current_calc_version: FINANCE_CORE_CALC_VERSION,
    source_marker: FINANCE_CORE_SOURCE_MARKER,
    analytics_rows: num(raw.analytics_rows),
    source_normal_orders: num(raw.source_normal_orders),
    missing_order_analytics_rows: num(raw.missing_order_analytics_rows),
    orphan_order_analytics_rows: num(raw.orphan_order_analytics_rows),
    invalid_source_json_rows: num(raw.invalid_source_json_rows),
    partial_sync_rows: num(raw.partial_sync_rows),
    missing_calc_version_rows: num(raw.missing_calc_version_rows),
    outdated_calc_version_rows: num(raw.outdated_calc_version_rows),
    revenue_formula_mismatch_orders: num(raw.revenue_formula_mismatch_orders),
    revenue_formula_mismatch_delta: roundMoney(raw.revenue_formula_mismatch_delta),
    daily_snapshot_rows: num(raw.daily_snapshot_rows),
    daily_snapshot_missing_calc_version_rows: num(raw.daily_snapshot_missing_calc_version_rows),
    daily_snapshot_outdated_calc_version_rows: num(raw.daily_snapshot_outdated_calc_version_rows),
    daily_snapshot_dirty_scopes: num(raw.daily_snapshot_dirty_scopes),
    dirty_snapshot_scope_sample: Array.isArray(raw.dirty_snapshot_scope_sample) ? raw.dirty_snapshot_scope_sample.slice(0, 5) : []
  }
  const reasons = []
  if (health.missing_order_analytics_rows) reasons.push('missing_order_analytics_rows')
  if (health.orphan_order_analytics_rows) reasons.push('orphan_order_analytics_rows')
  if (health.invalid_source_json_rows) reasons.push('invalid_source_json_rows')
  if (health.partial_sync_rows) reasons.push('payment_sync_partial_requires_rebuild')
  if (health.missing_calc_version_rows) reasons.push('missing_calc_version')
  if (health.outdated_calc_version_rows) reasons.push('outdated_calc_version')
  if (health.revenue_formula_mismatch_orders) reasons.push('revenue_formula_mismatch')
  if (health.daily_snapshot_missing_calc_version_rows) reasons.push('daily_snapshot_missing_calc_version')
  if (health.daily_snapshot_outdated_calc_version_rows) reasons.push('daily_snapshot_outdated_calc_version')
  if (health.daily_snapshot_dirty_scopes) reasons.push('finance_snapshot_dirty_since_rebuild')
  return {
    ...health,
    is_stale: reasons.length > 0,
    stale_reasons: reasons,
    action: reasons.length ? 'rebuild_order_analytics_without_live_payment_sync' : 'ok'
  }
}

async function readFinanceSnapshotHealth(env, options) {
  const hasOrders = await tableExists(env, 'orders_v2')
  const hasItems = await tableExists(env, 'order_items')
  const hasFees = await tableExists(env, 'order_fee_details')
  const hasAnalytics = await tableExists(env, 'order_analytics')
  const hasDailySnapshots = await tableExists(env, 'marketplace_order_finance_daily_snapshots')
  if (!hasAnalytics || !hasOrders) {
    return summarizeFinanceSnapshotHealth({
      missing_order_analytics_rows: hasOrders && !hasAnalytics ? 1 : 0,
      source_normal_orders: 0
    })
  }

  const analyticsFilter = financeWhere(options, 'oa')
  const sourceFilter = financeNormalOrderWhere(options, 'o')
  const snapshotFilter = financeDailySnapshotWhere(options, 's')

  const analyticsRow = await env.DB.prepare(`
    SELECT COUNT(*) AS analytics_rows,
           COUNT(CASE WHEN NOT json_valid(COALESCE(oa.source_json, '')) THEN 1 END) AS invalid_source_json_rows,
           COUNT(CASE
             WHEN json_valid(COALESCE(oa.source_json, '')) THEN
               CASE WHEN COALESCE(json_extract(oa.source_json, '$.source_marker'), '') = 'order_analytics.payment_sync_partial' THEN 1 END
           END) AS partial_sync_rows,
           COUNT(CASE
             WHEN NOT json_valid(COALESCE(oa.source_json, '')) THEN 1
             WHEN COALESCE(json_extract(oa.source_json, '$.calc_version'), '') = '' THEN 1
           END) AS missing_calc_version_rows,
           COUNT(CASE
             WHEN json_valid(COALESCE(oa.source_json, '')) THEN
               CASE
                 WHEN COALESCE(json_extract(oa.source_json, '$.calc_version'), '') != ''
                  AND COALESCE(json_extract(oa.source_json, '$.calc_version'), '') != ?
                 THEN 1
               END
           END) AS outdated_calc_version_rows
    FROM order_analytics oa
    ${analyticsFilter.where}
  `).bind(FINANCE_CORE_CALC_VERSION, ...analyticsFilter.params).first()

  // Restrict the health check to the selected normal orders before aggregating items/fees.
  const scopedOrdersCte = `scoped_orders AS (
    SELECT o.order_id, o.revenue FROM orders_v2 o
    ${sourceFilter.where}
  )`
  const itemRevenueCte = hasItems
    ? `item_revenue AS (
        SELECT oi.order_id, SUM(COALESCE(oi.revenue_line, 0)) AS item_revenue
        FROM scoped_orders so
        INNER JOIN order_items oi ON oi.order_id = so.order_id
        GROUP BY oi.order_id
      )`
    : `item_revenue AS (SELECT '' AS order_id, 0 AS item_revenue WHERE 0)`
  const feeRevenueCte = hasFees
    ? `fee_revenue AS (
        SELECT f.order_id,
               MAX(CASE WHEN json_valid(COALESCE(raw_data, '')) THEN max(
                 COALESCE(CAST(json_extract(raw_data, '$.order_income.order_selling_price') AS REAL), 0) +
                   COALESCE(CAST(json_extract(raw_data, '$.order_income.buyer_paid_shipping_fee') AS REAL), 0),
                 COALESCE(CAST(json_extract(raw_data, '$.escrow_detail.order_income.order_selling_price') AS REAL), 0) +
                   COALESCE(CAST(json_extract(raw_data, '$.escrow_detail.order_income.buyer_paid_shipping_fee') AS REAL), 0),
                 COALESCE(CAST(json_extract(raw_data, '$.order_income.order_selling_price') AS REAL), 0),
                 COALESCE(CAST(json_extract(raw_data, '$.escrow_detail.order_income.order_selling_price') AS REAL), 0),
                 COALESCE(CAST(json_extract(raw_data, '$.order_selling_price') AS REAL), 0),
                 COALESCE(CAST(json_extract(raw_data, '$.order_income.order_discounted_price') AS REAL), 0) +
                   COALESCE(CAST(json_extract(raw_data, '$.order_income.buyer_paid_shipping_fee') AS REAL), 0),
                 COALESCE(CAST(json_extract(raw_data, '$.escrow_detail.order_income.order_discounted_price') AS REAL), 0) +
                   COALESCE(CAST(json_extract(raw_data, '$.escrow_detail.order_income.buyer_paid_shipping_fee') AS REAL), 0),
                 COALESCE(CAST(json_extract(raw_data, '$.order_income.order_discounted_price') AS REAL), 0),
                 COALESCE(CAST(json_extract(raw_data, '$.escrow_detail.order_income.order_discounted_price') AS REAL), 0),
                 COALESCE(CAST(json_extract(raw_data, '$.order_discounted_price') AS REAL), 0),
                 COALESCE(CAST(json_extract(raw_data, '$.order_income.buyer_payment_info.merchant_subtotal') AS REAL), 0) +
                   COALESCE(CAST(json_extract(raw_data, '$.order_income.buyer_payment_info.shipping_fee') AS REAL), 0),
                 COALESCE(CAST(json_extract(raw_data, '$.escrow_detail.order_income.buyer_payment_info.merchant_subtotal') AS REAL), 0) +
                   COALESCE(CAST(json_extract(raw_data, '$.escrow_detail.order_income.buyer_payment_info.shipping_fee') AS REAL), 0),
                 COALESCE(CAST(json_extract(raw_data, '$.buyer_payment_info.merchant_subtotal') AS REAL), 0) +
                   COALESCE(CAST(json_extract(raw_data, '$.buyer_payment_info.shipping_fee') AS REAL), 0),
                 COALESCE(CAST(json_extract(raw_data, '$.order_income.buyer_payment_info.merchant_subtotal') AS REAL), 0),
                 COALESCE(CAST(json_extract(raw_data, '$.escrow_detail.order_income.buyer_payment_info.merchant_subtotal') AS REAL), 0),
                 COALESCE(CAST(json_extract(raw_data, '$.buyer_payment_info.merchant_subtotal') AS REAL), 0),
                 COALESCE(CAST(json_extract(raw_data, '$.order_income.buyer_payment_info.order_amount') AS REAL), 0),
                 COALESCE(CAST(json_extract(raw_data, '$.escrow_detail.order_income.buyer_payment_info.order_amount') AS REAL), 0),
                 COALESCE(CAST(json_extract(raw_data, '$.buyer_payment_info.order_amount') AS REAL), 0)
               ) ELSE 0 END) AS finance_revenue_basis
        FROM scoped_orders so
        INNER JOIN order_fee_details f ON f.order_id = so.order_id
        GROUP BY f.order_id
      )`
    : `fee_revenue AS (SELECT '' AS order_id, 0 AS finance_revenue_basis WHERE 0)`

  const formulaRow = await env.DB.prepare(`
    WITH ${scopedOrdersCte}, ${itemRevenueCte}, ${feeRevenueCte}, expected_orders AS (
      SELECT o.order_id,
             max(
               COALESCE(o.revenue, 0),
               COALESCE(ir.item_revenue, 0),
               COALESCE(fr.finance_revenue_basis, 0)
             ) AS expected_revenue,
             COALESCE(oa.revenue, 0) AS analytics_revenue,
             oa.order_sn AS analytics_order_sn
      FROM scoped_orders o
      LEFT JOIN order_analytics oa ON oa.order_sn = o.order_id
      LEFT JOIN item_revenue ir ON ir.order_id = o.order_id
      LEFT JOIN fee_revenue fr ON fr.order_id = o.order_id
    )
    SELECT COUNT(*) AS source_normal_orders,
           COUNT(CASE WHEN analytics_order_sn IS NULL THEN 1 END) AS missing_order_analytics_rows,
           COUNT(CASE WHEN analytics_order_sn IS NOT NULL AND ABS(analytics_revenue - expected_revenue) > 0.5 THEN 1 END) AS revenue_formula_mismatch_orders,
           SUM(CASE WHEN analytics_order_sn IS NOT NULL AND ABS(analytics_revenue - expected_revenue) > 0.5 THEN ABS(analytics_revenue - expected_revenue) ELSE 0 END) AS revenue_formula_mismatch_delta
    FROM expected_orders
  `).bind(...sourceFilter.params).first()

  const orphanRow = await env.DB.prepare(`
    SELECT COUNT(*) AS orphan_order_analytics_rows
    FROM order_analytics oa
    LEFT JOIN orders_v2 o ON o.order_id = oa.order_sn
    ${analyticsFilter.where}
      AND (o.order_id IS NULL OR COALESCE(o.order_type, '') != 'normal')
  `).bind(...analyticsFilter.params).first()

  let dailyRow = {}
  if (hasDailySnapshots) {
    dailyRow = await env.DB.prepare(`
      SELECT COUNT(*) AS daily_snapshot_rows,
             COUNT(CASE
               WHEN NOT json_valid(COALESCE(s.source_json, '')) THEN 1
               WHEN COALESCE(json_extract(s.source_json, '$.calc_version'), '') = '' THEN 1
             END) AS daily_snapshot_missing_calc_version_rows,
             COUNT(CASE
               WHEN json_valid(COALESCE(s.source_json, '')) THEN
                 CASE
                   WHEN COALESCE(json_extract(s.source_json, '$.calc_version'), '') != ''
                    AND COALESCE(json_extract(s.source_json, '$.calc_version'), '') != ?
                   THEN 1
                 END
             END) AS daily_snapshot_outdated_calc_version_rows
      FROM marketplace_order_finance_daily_snapshots s
      ${snapshotFilter.where}
    `).bind(FINANCE_CORE_CALC_VERSION, ...snapshotFilter.params).first()
  }

  let dirtyRow = {}
  if (hasDailySnapshots) {
    const hasDirtyTable = await tableExists(env, 'marketplace_order_finance_snapshot_dirty')
    if (!hasDirtyTable) {
      dirtyRow = { daily_snapshot_dirty_scopes: 1, dirty_snapshot_scope_sample: ['finance_dirty_state_unknown'] }
    } else {
      const dirtyConds = [
        "(s.snapshot_date >= ? AND s.snapshot_date <= ? OR (s.snapshot_date = '' AND s.scope_key LIKE 'fee_unresolved:%'))",
        "s.platform != '__seed__'"
      ]
      const dirtyParams = [options.from || '0000-01-01', options.to || '9999-12-31']
      if (options.platform) {
        dirtyConds.push(`LOWER(COALESCE(s.platform, '')) = ?`)
        dirtyParams.push(options.platform)
      }
      const dirtyShops = Array.isArray(options.shops) && options.shops.length
        ? options.shops.map(cleanText).filter(Boolean)
        : (options.shop ? [cleanText(options.shop)] : [])
      if (dirtyShops.length > 1) {
        dirtyConds.push(`s.shop IN (${dirtyShops.map(() => '?').join(',')})`)
        dirtyParams.push(...dirtyShops)
      } else if (dirtyShops.length === 1) {
        dirtyConds.push(`s.shop = ?`)
        dirtyParams.push(dirtyShops[0])
      }
      const dirtyWhere = 'WHERE ' + dirtyConds.join(' AND ')
      const dirtyCount = await env.DB.prepare(`
        SELECT COUNT(*) AS dirty_scopes
        FROM marketplace_order_finance_snapshot_dirty s
        ${dirtyWhere}
      `).bind(...dirtyParams).first()
      let dirtySample = []
      if (num(dirtyCount?.dirty_scopes) > 0) {
        const sample = await env.DB.prepare(`
          SELECT scope_key
          FROM marketplace_order_finance_snapshot_dirty s
          ${dirtyWhere}
          ORDER BY snapshot_date, platform, shop
          LIMIT 5
        `).bind(...dirtyParams).all()
        dirtySample = (sample.results || []).map((r) => r.scope_key)
      }
      dirtyRow = { daily_snapshot_dirty_scopes: num(dirtyCount?.dirty_scopes), dirty_snapshot_scope_sample: dirtySample }
    }
  }

  return summarizeFinanceSnapshotHealth({
    ...analyticsRow,
    ...formulaRow,
    ...orphanRow,
    ...dailyRow,
    ...dirtyRow
  })
}

async function ensureOrderFinanceCoreTablesInner(env) {
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS marketplace_order_finance_daily_snapshots (
      snapshot_key TEXT PRIMARY KEY,
      platform TEXT DEFAULT '',
      shop TEXT DEFAULT '',
      snapshot_date TEXT DEFAULT '',
      orders INTEGER DEFAULT 0,
      actual_income REAL DEFAULT 0,
      platform_fees REAL DEFAULT 0,
      cost_of_goods REAL DEFAULT 0,
      ads_cost_allocated REAL DEFAULT 0,
      refund_deduction REAL DEFAULT 0,
      net_profit REAL DEFAULT 0,
      payment_api_orders INTEGER DEFAULT 0,
      escrow_orders INTEGER DEFAULT 0,
      estimated_orders INTEGER DEFAULT 0,
      loss_orders INTEGER DEFAULT 0,
      source_json TEXT DEFAULT '{}',
      updated_at TEXT DEFAULT (datetime('now', '+7 hours'))
    )
  `).run()
  await env.DB.prepare(`
    CREATE INDEX IF NOT EXISTS idx_order_finance_daily_snapshots_date
    ON marketplace_order_finance_daily_snapshots(snapshot_date, platform, shop)
  `).run()
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS marketplace_order_finance_snapshot_dirty (
      scope_key TEXT PRIMARY KEY,
      snapshot_date TEXT DEFAULT '',
      platform TEXT DEFAULT '',
      shop TEXT DEFAULT '',
      generation INTEGER DEFAULT 1,
      updated_at TEXT DEFAULT (datetime('now', '+7 hours'))
    )
  `).run()
  await env.DB.prepare(`
    CREATE INDEX IF NOT EXISTS idx_order_finance_snapshot_dirty_date
    ON marketplace_order_finance_snapshot_dirty(snapshot_date, platform, shop)
  `).run()
  await seedFinanceSnapshotDirtyState(env)
}


// P7/B2 v2 (R04): bounded dirty-flag design. A snapshot scope is trusted only
// until a finance-value mutation marks its (date, platform, shop) scope dirty;
// the health check then costs ONE small indexed lookup on the dirty table
// instead of recomputing live GROUP BY aggregates over the whole window (the
// R03 candidate's cost, which GPT-6 blocked for D1 quota/CPU/memory risk).
// The full value comparison lives in verifyDailySnapshotFingerprint, which is
// NOT on the dashboard read path: it runs on demand / on schedule as a
// backstop for mutations that bypass the mark (unknown write path).
// CAS: a mutation marked dirty between the rebuild's GROUP BY read and
// its compare-and-delete stays dirty (fail-closed) for the next rebuild;
// a mutation landing after the clear step is marked dirty by its writer and
// likewise cleared by the next rebuild. The dirty table never claims fresh a
// scope a later mutation touched. The R13 orphan cleanup (stale-DELETE in the
// snapshot rebuild) is untouched by this design.
const FINANCE_DIRTY_SEED_MARKER = '__finance_dirty_seed_v1__'

function financeDirtyScopeKey(date, platform, shop) {
  return [cleanText(date), cleanText(platform).toLowerCase(), cleanText(shop).toLowerCase()].join('|')
}

function normalizeFinanceDirtyScopes(scopes = []) {
  const seen = new Set()
  const out = []
  for (const scope of scopes || []) {
    if (!scope) continue
    const date = cleanYmd(scope.date || scope.snapshot_date || '')
    if (!date) continue
    const platform = cleanText(scope.platform).toLowerCase()
    const shop = cleanText(scope.shop)
    if (!platform && !shop) continue
    const key = financeDirtyScopeKey(date, platform, shop)
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ key, date, platform, shop })
  }
  return out
}

// Finance-owned SQL factory: source and dirty marker belong to ONE D1 batch.
// Capture old and new groups when a source row moves dates/shops. Only internal
// query-builder predicates and bound IDs reach these SQL statements.
function prepareFinanceDirtyMarkFromSource(env, predicate, bindings = []) {
  return env.DB.prepare(`
    INSERT INTO marketplace_order_finance_snapshot_dirty
      (scope_key, snapshot_date, platform, shop, generation, updated_at)
    SELECT src.snapshot_date || '|' || src.platform || '|' || LOWER(src.shop),
           src.snapshot_date, src.platform, src.shop, 1,
           datetime('now', '+7 hours')
    FROM (
      SELECT DISTINCT
             date(COALESCE(NULLIF(a.order_date, ''), o.order_date)) AS snapshot_date,
             LOWER(COALESCE(NULLIF(a.platform, ''), o.platform, '')) AS platform,
             COALESCE(NULLIF(a.shop, ''), o.shop, '') AS shop
      FROM order_analytics a
      LEFT JOIN orders_v2 o ON o.order_id = a.order_sn
      WHERE ${predicate}
    ) AS src
    WHERE src.snapshot_date IS NOT NULL
      AND (src.platform <> '' OR src.shop <> '')
    ON CONFLICT(scope_key) DO UPDATE SET
      generation = marketplace_order_finance_snapshot_dirty.generation + 1,
      updated_at = datetime('now', '+7 hours')
  `).bind(...bindings)
}

export function prepareFinanceDirtyMarkForOrderIds(env, orderIds = []) {
  const ids = [...new Set((orderIds || []).map(cleanText).filter(Boolean))]
  if (!ids.length || ids.length > 100) throw new Error('FINANCE_DIRTY_ORDER_IDS_OUT_OF_BOUNDS')
  return prepareFinanceDirtyMarkFromSource(
    env, `a.order_sn IN (${ids.map(() => '?').join(',')})`, ids
  )
}

export function prepareFinanceDirtyMarkForStaleOrders(env, filter) {
  if (!filter || !/^WHERE\s/i.test(filter.where || '') || !Array.isArray(filter.params)) {
    throw new Error('FINANCE_DIRTY_STALE_FILTER_INVALID')
  }
  const internalWhere = filter.where.replace(/^WHERE\s+/i, '')
  return prepareFinanceDirtyMarkFromSource(env,
    `(${internalWhere}) AND (o.order_id IS NULL OR COALESCE(o.order_type, '') != 'normal')`,
    filter.params)
}

// Fee rows are upstream inputs to order_analytics. Keep a separate pending
// dirty key until the analytics rebuild, NOT the snapshot-only rebuild,
// completes. The conditional mark and fee UPSERT run in one D1.batch.
const FINANCE_FEE_CHANGE_COLUMNS = [
  'source', 'fee_commission', 'fee_payment', 'fee_service',
  'fee_affiliate', 'fee_piship', 'fee_handling', 'fee_ads',
  'fee_shipping', 'tax_vat', 'tax_pit', 'total_fees', 'settlement',
  'raw_data'
]

export function prepareFinanceFeePendingForRow(env, row) {
  const orderId = cleanText(row?.order_id)
  const platform = cleanText(row?.platform)
  const shop = cleanText(row?.shop)
  if (!orderId || !platform || !shop) throw new Error('FINANCE_FEE_PENDING_SCOPE_INVALID')
  const comparison = FINANCE_FEE_CHANGE_COLUMNS.map(field => `f.${field} IS NOT ?`).join(' OR ')
  const values = FINANCE_FEE_CHANGE_COLUMNS.map(field => field === 'raw_data' ? row.raw_data || null : row[field] ?? null)
  return env.DB.prepare(`
    INSERT INTO marketplace_order_finance_snapshot_dirty
      (scope_key, snapshot_date, platform, shop, generation, updated_at)
    SELECT
      CASE WHEN date(o.order_date) IS NOT NULL
        THEN 'fee_pending:' || date(o.order_date) || '|' || LOWER(o.platform) || '|' || LOWER(o.shop)
        ELSE 'fee_unresolved:' || input.order_id END,
      COALESCE(date(o.order_date), ''),
      LOWER(input.platform), input.shop, 1, datetime('now', '+7 hours')
    FROM (SELECT ? AS order_id, ? AS platform, ? AS shop) AS input
    LEFT JOIN orders_v2 o ON o.order_id = input.order_id
    LEFT JOIN order_fee_details f ON f.order_id = input.order_id
    WHERE (o.order_id IS NULL OR (o.platform = input.platform AND o.shop = input.shop))
      AND (f.order_id IS NULL
        OR (f.platform IS input.platform AND f.shop IS input.shop AND (${comparison})))
    ON CONFLICT(scope_key) DO UPDATE SET
      generation = marketplace_order_finance_snapshot_dirty.generation + 1,
      updated_at = datetime('now', '+7 hours')
  `).bind(orderId, platform, shop, ...values)
}

// 'fee_unresolved:<order_id>' has no trustworthy date. It must keep every
// matching shop's Finance range stale until a dated, same-owner orders_v2 row
// has been incorporated by a full analytics rebuild. Never guess a date from
// sync/parse time.
// Opt-in, bounded legacy reconciliation. The default is a NO-WRITE preview.
// One call scans at most 51 indexed fee rows (50 writable records); a caller
// must explicitly request each page and should not run this on dashboard reads.
// No synthetic order date or owner can be invented for historical fee rows.
const FINANCE_LEGACY_FEE_BACKFILL_MAX_PAGE = 50

// A scope key alone is not proof of marker ownership or valid generation.
function isOwnedHistoricalFinanceFeeMarker(marker, platform, shop, date) {
  return Boolean(marker &&
    String(marker.platform ?? '').toLowerCase() === String(platform).toLowerCase() &&
    marker.shop === shop &&
    marker.snapshot_date === date &&
    Number.isSafeInteger(Number(marker.generation)) && Number(marker.generation) > 0)
}

export async function backfillHistoricalFinanceFeeReceipts(env, options = {}) {
  const mode = options.mode ?? 'preview'
  if (mode !== 'preview' && mode !== 'apply') throw new Error('FINANCE_LEGACY_BACKFILL_MODE_INVALID')
  const limit = options.limit === undefined ? 25 : Number(options.limit)
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > FINANCE_LEGACY_FEE_BACKFILL_MAX_PAGE)
    throw new Error('FINANCE_LEGACY_BACKFILL_PAGE_LIMIT_INVALID')
  const afterOrderId = cleanText(options.afterOrderId)
  if (afterOrderId.length > 240) throw new Error('FINANCE_LEGACY_BACKFILL_CURSOR_INVALID')

  // The fee PK is the keyset index; no unbounded OFFSET or COUNT(*) scan.
  // Only project-owned tables participate, with no outbound marketplace calls.
  const result = await env.DB.prepare([
    'SELECT f.order_id, f.platform, f.shop,',
    'o.order_id AS owning_order_id, o.platform AS order_platform,',
    'o.shop AS order_shop, date(o.order_date) AS snapshot_date,',
    'u.scope_key AS unresolved_receipt, u.platform AS unresolved_platform,',
    'u.shop AS unresolved_shop, u.snapshot_date AS unresolved_date,',
    'u.generation AS unresolved_generation,',
    'd.scope_key AS dated_receipt, d.platform AS dated_platform,',
    'd.shop AS dated_shop, d.snapshot_date AS dated_date,',
    'd.generation AS dated_generation',
    'FROM order_fee_details f',
    'LEFT JOIN orders_v2 o ON o.order_id = f.order_id',
    "LEFT JOIN marketplace_order_finance_snapshot_dirty u ON u.scope_key = 'fee_unresolved:' || f.order_id",
    'LEFT JOIN marketplace_order_finance_snapshot_dirty d ON d.scope_key =',
    "  'fee_pending:' || date(o.order_date) || '|' || LOWER(o.platform) || '|' || LOWER(o.shop)",
    'WHERE f.order_id > ? ORDER BY f.order_id LIMIT ?'
  ].join(' ')).bind(afterOrderId, limit + 1).all()
  const allRows = result?.results || []
  const hasMore = allRows.length > limit
  const rows = allRows.slice(0, limit)
  const records = []
  const blocked = []
  const counts = { scanned: rows.length, dated: 0, unresolved: 0,
    alreadyProtected: 0, planned: 0, invalidIdentity: 0, ownerConflicts: 0,
    markerConflicts: 0 }

  for (const row of rows) {
    const id = cleanText(row.order_id)
    const platform = cleanText(row.platform)
    const shop = cleanText(row.shop)
    if (!id || !platform || !shop || id !== row.order_id ||
        platform !== row.platform || shop !== row.shop) {
      counts.invalidIdentity++
      blocked.push({ order_id: id, reason: 'INVALID_FEE_IDENTITY' })
      continue
    }
    if (row.owning_order_id &&
        (cleanText(row.order_platform) !== platform || cleanText(row.order_shop) !== shop)) {
      counts.ownerConflicts++
      blocked.push({ order_id: id, reason: 'ORDER_ID_OWNER_CONFLICT' })
      continue
    }
    const date = row.snapshot_date || ''
    const unresolvedKey = 'fee_unresolved:' + id
    const key = date
      ? 'fee_pending:' + date + '|' + platform.toLowerCase() + '|' + shop.toLowerCase()
      : unresolvedKey
    if (date) counts.dated++
    else counts.unresolved++
    const hasUnresolved = !!row.unresolved_receipt
    const hasDated = !!row.dated_receipt
    const unresolvedValid = !hasUnresolved || isOwnedHistoricalFinanceFeeMarker({
      platform: row.unresolved_platform, shop: row.unresolved_shop,
      snapshot_date: row.unresolved_date, generation: row.unresolved_generation
    }, platform, shop, '')
    const datedValid = !hasDated || isOwnedHistoricalFinanceFeeMarker({
      platform: row.dated_platform, shop: row.dated_shop,
      snapshot_date: row.dated_date, generation: row.dated_generation
    }, platform, shop, date)
    if (!unresolvedValid || !datedValid) {
      counts.markerConflicts++
      blocked.push({ order_id: id, reason: 'DIRTY_MARKER_OWNER_CONFLICT' })
      continue
    }
    const protectedByMarker = hasUnresolved || (date && hasDated)
    if (protectedByMarker) counts.alreadyProtected++
    else counts.planned++
    records.push({ order_id: id, platform, shop, date, key, unresolvedKey,
      needsMark: !protectedByMarker })
  }

  const nextCursor = rows.length ? rows[rows.length - 1].order_id : afterOrderId
  const receipt = {
    mode, status: blocked.length ? 'BLOCKED' : 'PASS',
    cursor: afterOrderId, nextCursor: blocked.length ? afterOrderId : nextCursor,
    hasMore, counts, blocked: blocked.slice(0, 5), marked: 0
  }
  // Never partially apply a page if even one fee row has unknown or
  // conflicting ownership; surface it for explicit reconciliation instead.
  if (mode === 'preview' || blocked.length || !counts.planned) return receipt

  const statements = records.filter(record => record.needsMark).map(record =>
    env.DB.prepare([
      'INSERT INTO marketplace_order_finance_snapshot_dirty',
      '(scope_key, snapshot_date, platform, shop, generation, updated_at)',
      'SELECT CASE WHEN o.order_id IS NOT NULL AND o.platform = f.platform',
      '  AND o.shop = f.shop AND date(o.order_date) IS NOT NULL',
      "THEN 'fee_pending:' || date(o.order_date) || '|' || LOWER(o.platform) || '|' || LOWER(o.shop)",
      "ELSE 'fee_unresolved:' || f.order_id END,",
      'CASE WHEN o.order_id IS NOT NULL AND o.platform = f.platform',
      "  AND o.shop = f.shop THEN COALESCE(date(o.order_date), '') ELSE '' END,",
      "LOWER(f.platform), f.shop, 1, datetime('now', '+7 hours')",
      'FROM order_fee_details f LEFT JOIN orders_v2 o ON o.order_id = f.order_id',
      'WHERE f.order_id = ? AND f.platform = ? AND f.shop = ?',
      '  AND (o.order_id IS NULL OR (o.platform = f.platform AND o.shop = f.shop))',
      '  AND NOT EXISTS (SELECT 1 FROM marketplace_order_finance_snapshot_dirty existing',
      "    WHERE existing.scope_key = 'fee_unresolved:' || f.order_id",
      '      OR (o.order_id IS NOT NULL AND o.platform = f.platform AND o.shop = f.shop',
      '        AND date(o.order_date) IS NOT NULL AND existing.scope_key =',
      "        'fee_pending:' || date(o.order_date) || '|' || LOWER(o.platform) || '|' || LOWER(o.shop)))",
      'ON CONFLICT(scope_key) DO NOTHING'
    ].join(' ')).bind(record.order_id, record.platform, record.shop))
  // A D1.batch is a single transaction; any SQL error must roll the page back.
  const batch = await env.DB.batch(statements)
  if (!Array.isArray(batch) || batch.length !== statements.length ||
      batch.some(r => r?.success !== true || !Number.isInteger(r?.meta?.changes) ||
        r.meta.changes < 0 || r.meta.changes > 1)) {
    throw new Error('FINANCE_LEGACY_BACKFILL_BATCH_INVALID')
  }
  receipt.marked = batch.reduce((sum, entry) => sum + entry.meta.changes, 0)

  // A change-only concurrent writer or a grouped receipt can make the insert a
  // no-op. Check actual protection rather than treating changes=0 as success.
  const keys = [...new Set(records.flatMap(row => [row.key, row.unresolvedKey]))]
  if (keys.length) {
    const actual = await env.DB.prepare(
      'SELECT scope_key, snapshot_date, platform, shop, generation ' +
      'FROM marketplace_order_finance_snapshot_dirty WHERE scope_key IN (' +
        keys.map(() => '?').join(',') + ')'
    ).bind(...keys).all()
    const present = new Map((actual.results || []).map(row => [row.scope_key, row]))
    const unprotected = []
    const conflicted = []
    for (const row of records) {
      const pending = present.get(row.key)
      const unresolved = present.get(row.unresolvedKey)
      const pendingInvalid = pending && !isOwnedHistoricalFinanceFeeMarker(
        pending, row.platform, row.shop, row.date)
      const unresolvedInvalid = unresolved && !isOwnedHistoricalFinanceFeeMarker(
        unresolved, row.platform, row.shop, '')
      if (pendingInvalid || unresolvedInvalid) conflicted.push(row.order_id)
      else if (!pending && !unresolved) unprotected.push(row.order_id)
    }
    if (conflicted.length) {
      // This batch already committed. Never claim an after-the-fact rollback;
      // block and rewind so the operator can reconcile the offending marker.
      receipt.status = 'BLOCKED'
      receipt.nextCursor = afterOrderId
      receipt.counts.markerConflicts += conflicted.length
      receipt.blocked = [
        ...receipt.blocked, ...conflicted.map(id => ({
          order_id: id, reason: 'DIRTY_MARKER_OWNER_CONFLICT'
        }))
      ].slice(0, 5)
    } else if (unprotected.length) {
      receipt.status = 'PARTIAL_RETRY'
      receipt.nextCursor = afterOrderId
      receipt.unprotected = unprotected.slice(0, 5)
    }
  }
  return receipt
}

export async function readFinanceFeePendingForRebuild(env, rawOptions = {}) {
  await ensureOrderFinanceCoreTables(env)
  const options = parseOrderFinanceOptions(rawOptions)
  const filter = financeDailySnapshotWhere(options, 'd')
  const cap = Math.max(1, Math.min(10000, Math.floor(Number(env?.FINANCE_DIRTY_CAS_MAX_SCOPES) || 2500)))
  const rows = await env.DB.prepare(`
    SELECT d.scope_key, d.generation
    FROM marketplace_order_finance_snapshot_dirty d
    ${filter.where} AND d.scope_key LIKE 'fee_pending:%'
    LIMIT ?
  `).bind(...filter.params, cap + 1).all()
  const pending = rows.results || []
  if (pending.length > cap) throw new Error('FINANCE_FEE_PENDING_SCOPE_CAP_EXCEEDED')

  // Resolve previously undated fees ONLY after the owning order has a real
  // date. Look up the unresolved key by its order-id suffix through indexed
  // fee/order PK joins; never scan all orders or arbitrarily assign a day.
  const conds = [
    "d.snapshot_date = ''",
    "d.scope_key LIKE 'fee_unresolved:%'",
    'd.platform = LOWER(f.platform)',
    'd.shop = f.shop',
    'o.platform = f.platform',
    'o.shop = f.shop',
    'date(o.order_date) >= ?',
    'date(o.order_date) <= ?'
  ]
  const params = [options.from, options.to]
  if (options.platform) {
    conds.push('d.platform = ?')
    params.push(options.platform)
  }
  const shops = Array.isArray(options.shops) && options.shops.length
    ? options.shops.map(cleanText).filter(Boolean)
    : (options.shop ? [cleanText(options.shop)] : [])
  if (shops.length) {
    conds.push(`d.shop IN (${shops.map(() => '?').join(',')})`)
    params.push(...shops)
  }
  const unresolved = await env.DB.prepare(`
    SELECT d.scope_key, d.generation
    FROM marketplace_order_finance_snapshot_dirty d
    JOIN order_fee_details f ON f.order_id = substr(d.scope_key, 16)
    JOIN orders_v2 o ON o.order_id = f.order_id
    WHERE ${conds.join(' AND ')}
    LIMIT ?
  `).bind(...params, cap - pending.length + 1).all()
  if ((unresolved.results || []).length > cap - pending.length)
    throw new Error('FINANCE_FEE_PENDING_SCOPE_CAP_EXCEEDED')
  return [...pending, ...(unresolved.results || [])]
    .map(row => ({ key: row.scope_key, generation: Number(row.generation) }))
}

export async function clearFinanceFeePendingAfterRebuild(env, observed = []) {
  if (!observed.length) return { cleared: 0 }
  let cleared = 0
  for (let i = 0; i < observed.length; i += 50) {
    const result = await env.DB.batch(observed.slice(i, i + 50).map(row => env.DB.prepare(`
      DELETE FROM marketplace_order_finance_snapshot_dirty
      WHERE scope_key = ? AND generation = ?
        AND (scope_key LIKE 'fee_pending:%'
          OR (scope_key LIKE 'fee_unresolved:%'
            AND EXISTS (
              SELECT 1 FROM order_fee_details f
              JOIN orders_v2 o ON o.order_id = f.order_id
              WHERE f.order_id = substr(marketplace_order_finance_snapshot_dirty.scope_key, 16)
                AND o.platform = f.platform AND o.shop = f.shop
                AND date(o.order_date) IS NOT NULL
            )))
    `).bind(row.key, row.generation)))
    for (const item of result || []) cleared += Number(item?.meta?.changes ?? item?.changes ?? 0) || 0
  }
  return { cleared }
}

export async function markFinanceSnapshotsDirty(env, scopes = []) {
  const list = normalizeFinanceDirtyScopes(scopes)
  if (!list.length) return { marked: 0 }
  await ensureOrderFinanceCoreTables(env)
  const stmts = list.map((s) => env.DB.prepare(`
    INSERT INTO marketplace_order_finance_snapshot_dirty
      (scope_key, snapshot_date, platform, shop, generation, updated_at)
    VALUES (?, ?, ?, ?, 1, datetime('now', '+7 hours'))
    ON CONFLICT(scope_key) DO UPDATE SET
      generation = marketplace_order_finance_snapshot_dirty.generation + 1,
      updated_at = datetime('now', '+7 hours')
  `).bind(s.key, s.date, s.platform, s.shop))
  for (let i = 0; i < stmts.length; i += 50) {
    await env.DB.batch(stmts.slice(i, i + 50))
  }
  return { marked: list.length }
}

async function clearFinanceSnapshotsDirty(env, scopes = [], observedGenerations = new Map()) {
  const list = normalizeFinanceDirtyScopes(scopes).filter((scope) => observedGenerations.has(scope.key))
  if (!list.length) return { cleared: 0 }
  let cleared = 0
  for (let i = 0; i < list.length; i += 50) {
    const chunk = list.slice(i, i + 50)
    const results = await env.DB.batch(chunk.map((s) => env.DB.prepare(`
      DELETE FROM marketplace_order_finance_snapshot_dirty WHERE scope_key = ? AND generation = ?
    `).bind(s.key, observedGenerations.get(s.key))))
    for (const r of results || []) cleared += Number(r?.meta?.changes ?? r?.changes ?? 0) || 0
  }
  return { cleared }
}

async function seedFinanceSnapshotDirtyState(env) {
  // One-time legacy backfill, fail-closed: if snapshots already exist but the
  // dirty table was never populated, assume every snapshot scope is dirty
  // until a rebuild clears it. Exact-date rows (not wildcards) so a windowed
  // rebuild only clears the dates it re-proved. The marker row (platform
  // '__seed__') is never matched by health queries.
  const marker = await env.DB.prepare(`
    SELECT scope_key FROM marketplace_order_finance_snapshot_dirty WHERE scope_key = ?
  `).bind(FINANCE_DIRTY_SEED_MARKER).first()
  if (marker) return { seeded: false, reason: 'marker_present' }
  const snaps = await env.DB.prepare(`
    SELECT DISTINCT snapshot_date, LOWER(COALESCE(platform, '')) AS platform, COALESCE(shop, '') AS shop
    FROM marketplace_order_finance_daily_snapshots
  `).all()
  const rows = snaps.results || []
  const stmts = rows.map((r) => env.DB.prepare(`
    INSERT OR IGNORE INTO marketplace_order_finance_snapshot_dirty
      (scope_key, snapshot_date, platform, shop, generation, updated_at)
    VALUES (?, ?, ?, ?, 1, datetime('now', '+7 hours'))
  `).bind(financeDirtyScopeKey(r.snapshot_date, r.platform, r.shop), cleanText(r.snapshot_date), cleanText(r.platform).toLowerCase(), cleanText(r.shop)))
  stmts.push(env.DB.prepare(`
    INSERT OR IGNORE INTO marketplace_order_finance_snapshot_dirty
      (scope_key, snapshot_date, platform, shop, generation, updated_at)
    VALUES (?, '', '__seed__', '', 1, datetime('now', '+7 hours'))
  `).bind(FINANCE_DIRTY_SEED_MARKER))
  for (let i = 0; i < stmts.length; i += 50) {
    await env.DB.batch(stmts.slice(i, i + 50))
  }
  return { seeded: true, scopes: rows.length }
}

export async function verifyDailySnapshotFingerprint(env, rawOptions = {}) {
  // Bounded backstop (NOT on the dashboard read path): two single-row
  // aggregates over the requested scope — live order_analytics totals +
  // group count vs snapshot totals + row count — compared with a 0.01
  // epsilon. Catches missing/orphan groups and value drift, including
  // mutations that bypassed markFinanceSnapshotsDirty. Limitation: scope
  // totals can mask compensating per-group errors of equal size; per-group
  // comparison remains the R03 candidate's checkDailySnapshotValues, kept
  // off-tree for on-demand use.
  const options = parseOrderFinanceOptions(rawOptions)
  const liveFilter = financeWhere(options, 'oa')
  const live = await env.DB.prepare(`
    SELECT COUNT(*) AS orders,
           COUNT(DISTINCT date(oa.order_date) || '|' || LOWER(COALESCE(oa.platform, '')) || '|' || COALESCE(oa.shop, '')) AS groups_count,
           SUM(COALESCE(oa.actual_income, 0)) AS actual_income,
           SUM(COALESCE(oa.net_profit, 0)) AS net_profit,
           SUM(COALESCE(oa.platform_fees, 0)) AS platform_fees,
           SUM(COALESCE(oa.cost_of_goods, 0)) AS cost_of_goods,
           SUM(COALESCE(oa.ads_cost_allocated, 0)) AS ads_cost_allocated,
           SUM(COALESCE(oa.refund_deduction, 0)) AS refund_deduction
    FROM order_analytics oa
    ${liveFilter.where}
  `).bind(...liveFilter.params).first()
  const snapFilter = financeDailySnapshotWhere(options, 's')
  const snap = await env.DB.prepare(`
    SELECT COUNT(*) AS groups_count,
           SUM(COALESCE(s.orders, 0)) AS orders,
           SUM(COALESCE(s.actual_income, 0)) AS actual_income,
           SUM(COALESCE(s.net_profit, 0)) AS net_profit,
           SUM(COALESCE(s.platform_fees, 0)) AS platform_fees,
           SUM(COALESCE(s.cost_of_goods, 0)) AS cost_of_goods,
           SUM(COALESCE(s.ads_cost_allocated, 0)) AS ads_cost_allocated,
           SUM(COALESCE(s.refund_deduction, 0)) AS refund_deduction
    FROM marketplace_order_finance_daily_snapshots s
    ${snapFilter.where}
  `).bind(...snapFilter.params).first()
  const eps = 0.01
  const diffs = []
  const cmpMoney = (name, a, b) => {
    if (Math.abs(roundMoney(a) - roundMoney(b)) > eps) diffs.push(name + ' live=' + roundMoney(a) + ' snapshot=' + roundMoney(b))
  }
  if (num(live?.groups_count) !== num(snap?.groups_count)) diffs.push('groups_count live=' + num(live?.groups_count) + ' snapshot=' + num(snap?.groups_count))
  cmpMoney('orders', live?.orders, snap?.orders)
  cmpMoney('actual_income', live?.actual_income, snap?.actual_income)
  cmpMoney('net_profit', live?.net_profit, snap?.net_profit)
  cmpMoney('platform_fees', live?.platform_fees, snap?.platform_fees)
  cmpMoney('cost_of_goods', live?.cost_of_goods, snap?.cost_of_goods)
  cmpMoney('ads_cost_allocated', live?.ads_cost_allocated, snap?.ads_cost_allocated)
  cmpMoney('refund_deduction', live?.refund_deduction, snap?.refund_deduction)
  return {
    match: diffs.length === 0,
    diffs,
    live: { orders: num(live?.orders), groups_count: num(live?.groups_count), actual_income: roundMoney(live?.actual_income), net_profit: roundMoney(live?.net_profit) },
    snapshot: { orders: num(snap?.orders), groups_count: num(snap?.groups_count), actual_income: roundMoney(snap?.actual_income), net_profit: roundMoney(snap?.net_profit) },
    filters: options
  }
}

export async function ensureOrderFinanceCoreTables(env) {
  await runFinanceSchemaEnsure(env, 'finance-core-tables', () => ensureOrderFinanceCoreTablesInner(env));
}

export async function rebuildOrderFinanceDailySnapshots(env, rawOptions = {}) {
  await ensureOrderFinanceCoreTables(env)
  const options = parseOrderFinanceOptions(rawOptions)
  if (!await tableExists(env, 'order_analytics')) {
    return { status: 'ok', saved: 0, skipped: true, message: 'Chưa có bảng order_analytics để tạo snapshot tài chính.' }
  }

  // Capture every dirty generation before reading the source aggregate. If a
  // concurrent source writer marks a newer generation during this rebuild,
  // the final compare-and-delete cannot erase its newer dirty signal.
  const dirtyScopeCap = Math.max(1, Math.min(10000, Math.floor(Number(env?.FINANCE_DIRTY_CAS_MAX_SCOPES) || 2500)))
  const dirtyFilter = financeDailySnapshotWhere(options, 'd')
  const observedDirtyRows = await env.DB.prepare(
    'SELECT d.scope_key, d.generation FROM marketplace_order_finance_snapshot_dirty d ' + dirtyFilter.where + ' LIMIT ?'
  ).bind(...dirtyFilter.params, dirtyScopeCap + 1).all()
  if ((observedDirtyRows.results || []).length > dirtyScopeCap) {
    throw new Error('FINANCE_DIRTY_CAS_SCOPE_CAP_EXCEEDED')
  }
  const observedDirtyGenerations = new Map((observedDirtyRows.results || []).map((row) => [row.scope_key, Number(row.generation)]))
  const filter = financeWhere(options, 'oa')
  const rows = await env.DB.prepare(`
    SELECT date(oa.order_date) AS snapshot_date,
           COALESCE(oa.platform, '') AS platform,
           COALESCE(oa.shop, '') AS shop,
           COUNT(*) AS orders,
           SUM(COALESCE(oa.revenue, 0)) AS gross_revenue,
           SUM(COALESCE(oa.actual_income, 0)) AS actual_income,
           SUM(COALESCE(oa.platform_fees, 0)) AS platform_fees,
           SUM(COALESCE(oa.cost_of_goods, 0)) AS cost_of_goods,
           SUM(COALESCE(oa.ads_cost_allocated, 0)) AS ads_cost_allocated,
           SUM(COALESCE(oa.refund_deduction, 0)) AS refund_deduction,
           SUM(COALESCE(oa.net_profit, 0)) AS net_profit,
           COUNT(CASE WHEN oa.actual_income_source IN (?, ?) THEN 1 END) AS payment_api_orders,
           COUNT(CASE WHEN oa.actual_income_source = ? THEN 1 END) AS escrow_orders,
           COUNT(CASE WHEN oa.actual_income_source = ? THEN 1 END) AS estimated_orders,
           COUNT(CASE WHEN oa.net_profit < 0 THEN 1 END) AS loss_orders
    FROM order_analytics oa
    ${filter.where}
    GROUP BY date(oa.order_date), COALESCE(oa.platform, ''), COALESCE(oa.shop, '')
    ORDER BY snapshot_date DESC
  `).bind(PAYMENT_SOURCE, LAZADA_FINANCE_SOURCE, ESCROW_SOURCE, ESTIMATE_SOURCE, ...filter.params).all()

  const stmts = []
  for (const row of rows.results || []) {
    const snapshotKey = [
      cleanText(row.snapshot_date),
      cleanText(row.platform).toLowerCase(),
      cleanText(row.shop).toLowerCase()
    ].join('|')
    if (!cleanText(row.snapshot_date) || !snapshotKey) continue
    // Snapshot D1 giúp báo cáo ngày/tháng đọc lại nhanh, không phải gọi API sàn cho từng lần mở dashboard.
    stmts.push(env.DB.prepare(`
      INSERT INTO marketplace_order_finance_daily_snapshots
        (snapshot_key, platform, shop, snapshot_date, orders, actual_income, platform_fees,
         cost_of_goods, ads_cost_allocated, refund_deduction, net_profit, payment_api_orders,
         escrow_orders, estimated_orders, loss_orders, source_json, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', '+7 hours'))
      ON CONFLICT(snapshot_key) DO UPDATE SET
        orders = excluded.orders,
        actual_income = excluded.actual_income,
        platform_fees = excluded.platform_fees,
        cost_of_goods = excluded.cost_of_goods,
        ads_cost_allocated = excluded.ads_cost_allocated,
        refund_deduction = excluded.refund_deduction,
        net_profit = excluded.net_profit,
        payment_api_orders = excluded.payment_api_orders,
        escrow_orders = excluded.escrow_orders,
        estimated_orders = excluded.estimated_orders,
        loss_orders = excluded.loss_orders,
        source_json = excluded.source_json,
        updated_at = datetime('now', '+7 hours')
      WHERE marketplace_order_finance_daily_snapshots.orders IS NOT excluded.orders
         OR marketplace_order_finance_daily_snapshots.actual_income IS NOT excluded.actual_income
         OR marketplace_order_finance_daily_snapshots.platform_fees IS NOT excluded.platform_fees
         OR marketplace_order_finance_daily_snapshots.cost_of_goods IS NOT excluded.cost_of_goods
         OR marketplace_order_finance_daily_snapshots.ads_cost_allocated IS NOT excluded.ads_cost_allocated
         OR marketplace_order_finance_daily_snapshots.refund_deduction IS NOT excluded.refund_deduction
         OR marketplace_order_finance_daily_snapshots.net_profit IS NOT excluded.net_profit
         OR marketplace_order_finance_daily_snapshots.payment_api_orders IS NOT excluded.payment_api_orders
         OR marketplace_order_finance_daily_snapshots.escrow_orders IS NOT excluded.escrow_orders
         OR marketplace_order_finance_daily_snapshots.estimated_orders IS NOT excluded.estimated_orders
         OR marketplace_order_finance_daily_snapshots.loss_orders IS NOT excluded.loss_orders
         OR marketplace_order_finance_daily_snapshots.source_json IS NOT excluded.source_json
    `).bind(
      snapshotKey,
      cleanText(row.platform).toLowerCase(),
      cleanText(row.shop),
      cleanText(row.snapshot_date),
      num(row.orders),
      roundMoney(row.actual_income),
      roundMoney(row.platform_fees),
      roundMoney(row.cost_of_goods),
      roundMoney(row.ads_cost_allocated),
      roundMoney(row.refund_deduction),
      roundMoney(row.net_profit),
      num(row.payment_api_orders),
      num(row.escrow_orders),
      num(row.estimated_orders),
      num(row.loss_orders),
      JSON.stringify({
        source_marker: 'marketplace_order_finance_daily_snapshot',
        calc_version: FINANCE_CORE_CALC_VERSION,
        source: 'order_analytics',
        source_calc_marker: FINANCE_CORE_SOURCE_MARKER,
        payment_api: PAYMENT_SOURCE,
        lazada_finance_api: LAZADA_FINANCE_SOURCE,
        escrow_api: ESCROW_SOURCE,
        estimate: ESTIMATE_SOURCE
      })
    ))
  }

  for (let index = 0; index < stmts.length; index += 50) {
    await env.DB.batch(stmts.slice(index, index + 50))
  }

  // A cancel/return or date correction may remove the last analytics order
  // from a day. UPSERT alone leaves that day's old finance snapshot behind.
  // Retire only snapshots within the requested date/platform/shop window.
  const staleFilter = financeDailySnapshotWhere(options, 's')
  // P7/B2 v2: capture the snapshot scopes about to be retired BEFORE the
  // DELETE, so the dirty-clear below can also cover scopes whose last live
  // row is gone (the GROUP BY above has no row for them).
  const preDeletePairs = await env.DB.prepare(`
    SELECT DISTINCT snapshot_date, platform, shop
    FROM marketplace_order_finance_daily_snapshots AS s
    ${staleFilter.where}
  `).bind(...staleFilter.params).all()
  const stale = await env.DB.prepare(`
    DELETE FROM marketplace_order_finance_daily_snapshots AS s
    ${staleFilter.where}
      AND NOT EXISTS (
        SELECT 1 FROM order_analytics oa
        WHERE date(oa.order_date) = s.snapshot_date
          AND LOWER(COALESCE(oa.platform, '')) = LOWER(COALESCE(s.platform, ''))
          AND COALESCE(oa.shop, '') = COALESCE(s.shop, '')
      )
  `).bind(...staleFilter.params).run()
  const deletedStale = Number(stale?.meta?.changes ?? stale?.changes ?? 0) || 0

  // P7/B2 v2: this rebuild just proved the processed scopes fresh. Clear
  // their dirty marks (exact-date pairs from the GROUP BY rows + the retired
  // pairs above). Scopes outside this window keep their marks, so a windowed
  // rebuild never clears staleness it did not re-prove.
  const clearScopes = []
  const addClearScope = (date, platform, shop) => {
    const exact = { date: cleanText(date), platform: cleanText(platform).toLowerCase(), shop: cleanText(shop) }
    if (cleanYmd(exact.date)) clearScopes.push(exact)
  }
  for (const row of rows.results || []) addClearScope(row.snapshot_date, row.platform, row.shop)
  for (const pair of preDeletePairs.results || []) addClearScope(pair.snapshot_date, pair.platform, pair.shop)
  const dirtyCleared = await clearFinanceSnapshotsDirty(env, clearScopes, observedDirtyGenerations)

  return {
    status: 'ok',
    mode: 'order_finance_daily_snapshot',
    from: options.from,
    to: options.to,
    saved: stmts.length,
    deleted_stale: deletedStale,
    dirty_cleared: dirtyCleared.cleared
  }
}

async function readFinanceSummary(env, options) {
  const filter = financeWhere(options, 'oa')
  const row = await env.DB.prepare(`
    SELECT COUNT(*) AS orders,
           SUM(COALESCE(oa.revenue, 0)) AS gross_revenue,
           SUM(COALESCE(oa.actual_income, 0)) AS actual_income,
           SUM(COALESCE(oa.platform_fees, 0)) AS platform_fees,
           SUM(COALESCE(oa.cost_of_goods, 0)) AS cost_of_goods,
           SUM(COALESCE(oa.ads_cost_allocated, 0)) AS ads_cost_allocated,
           SUM(COALESCE(oa.refund_deduction, 0)) AS refund_deduction,
           SUM(COALESCE(oa.net_profit, 0)) AS net_profit,
           COUNT(CASE WHEN oa.net_profit < 0 THEN 1 END) AS loss_orders,
           COUNT(CASE WHEN oa.actual_income_source IN (?, ?) THEN 1 END) AS payment_api_orders,
           COUNT(CASE WHEN oa.actual_income_source = ? THEN 1 END) AS shopee_payment_orders,
           COUNT(CASE WHEN oa.actual_income_source = ? THEN 1 END) AS lazada_finance_orders,
           COUNT(CASE WHEN oa.actual_income_source = ? THEN 1 END) AS escrow_orders,
           COUNT(CASE WHEN oa.actual_income_source = ? THEN 1 END) AS estimated_orders,
           COUNT(CASE WHEN COALESCE(oa.refund_deduction, 0) > 0 THEN 1 END) AS refund_orders
    FROM order_analytics oa
    ${filter.where}
  `).bind(PAYMENT_SOURCE, LAZADA_FINANCE_SOURCE, PAYMENT_SOURCE, LAZADA_FINANCE_SOURCE, ESCROW_SOURCE, ESTIMATE_SOURCE, ...filter.params).first()
  return row || {}
}

async function readGrouped(env, options, groupExpr, orderExpr, limit = 120) {
  const filter = financeWhere(options, 'oa')
  const rows = await env.DB.prepare(`
    SELECT ${groupExpr} AS bucket,
           COALESCE(oa.platform, '') AS platform,
           COALESCE(oa.shop, '') AS shop,
           COUNT(*) AS orders,
           SUM(COALESCE(oa.revenue, 0)) AS gross_revenue,
           SUM(COALESCE(oa.actual_income, 0)) AS actual_income,
           SUM(COALESCE(oa.platform_fees, 0)) AS platform_fees,
           SUM(COALESCE(oa.cost_of_goods, 0)) AS cost_of_goods,
           SUM(COALESCE(oa.ads_cost_allocated, 0)) AS ads_cost_allocated,
           SUM(COALESCE(oa.refund_deduction, 0)) AS refund_deduction,
           SUM(COALESCE(oa.net_profit, 0)) AS net_profit,
           COUNT(CASE WHEN oa.actual_income_source IN (?, ?) THEN 1 END) AS payment_api_orders,
           COUNT(CASE WHEN oa.actual_income_source = ? THEN 1 END) AS escrow_orders,
           COUNT(CASE WHEN oa.actual_income_source = ? THEN 1 END) AS estimated_orders,
           COUNT(CASE WHEN oa.net_profit < 0 THEN 1 END) AS loss_orders
    FROM order_analytics oa
    ${filter.where}
    GROUP BY ${groupExpr}, COALESCE(oa.platform, ''), COALESCE(oa.shop, '')
    ORDER BY ${orderExpr}
    LIMIT ?
  `).bind(PAYMENT_SOURCE, LAZADA_FINANCE_SOURCE, ESCROW_SOURCE, ESTIMATE_SOURCE, ...filter.params, limit).all()
  return (rows.results || []).map(row => ({
    ...row,
    gross_revenue: roundMoney(row.gross_revenue),
    actual_income: roundMoney(row.actual_income),
    platform_fees: roundMoney(row.platform_fees),
    cost_of_goods: roundMoney(row.cost_of_goods),
    ads_cost_allocated: roundMoney(row.ads_cost_allocated),
    refund_deduction: roundMoney(row.refund_deduction),
    net_profit: roundMoney(row.net_profit)
  }))
}

async function readMissingPaymentRows(env, options) {
  const filter = financeWhere(options, 'oa')
  const rows = await env.DB.prepare(`
    SELECT oa.order_sn, oa.platform, oa.shop, oa.order_date, oa.actual_income_source,
           oa.actual_income, oa.net_profit, oa.warning
    FROM order_analytics oa
    ${filter.where}
      AND (oa.actual_income_source = ? OR COALESCE(oa.actual_income_source, '') = '')
    ORDER BY oa.order_date DESC, oa.order_sn DESC
    LIMIT ?
  `).bind(...filter.params, ESTIMATE_SOURCE, options.limit).all()
  return rows.results || []
}

export async function loadOrderFinanceCore(env, rawOptions = {}) {
  await ensureOrderFinanceCoreTables(env)
  const options = parseOrderFinanceOptions(rawOptions)
  if (!await tableExists(env, 'order_analytics')) {
    return {
      status: 'ok',
      mode: 'order_finance_core',
      source: 'order_analytics',
      summary: {},
      by_day: [],
      by_month: [],
      by_shop: [],
      missing_payment_rows: [],
      warning: 'Chưa có bảng order_analytics. Cần chạy rebuild trước khi đọc order_finance_core.'
    }
  }

  const [summary, byDay, byMonth, byShop, missingPaymentRows, snapshotCount] = await Promise.all([
    readFinanceSummary(env, options),
    readGrouped(env, options, 'date(oa.order_date)', 'bucket DESC, net_profit ASC', 120),
    readGrouped(env, options, "substr(oa.order_date, 1, 7)", 'bucket DESC, net_profit ASC', 36),
    readGrouped(env, options, "COALESCE(oa.shop, '')", 'net_profit ASC', 120),
    readMissingPaymentRows(env, options),
    env.DB.prepare(`
      SELECT COUNT(*) AS total
      FROM marketplace_order_finance_daily_snapshots
      WHERE snapshot_date BETWEEN ? AND ?
    `).bind(options.from, options.to).first()
  ])

  let snapshotHealth
  try {
    snapshotHealth = await readFinanceSnapshotHealth(env, options)
  } catch (error) {
    snapshotHealth = {
      current_calc_version: FINANCE_CORE_CALC_VERSION,
      source_marker: FINANCE_CORE_SOURCE_MARKER,
      is_stale: true,
      stale_reasons: ['snapshot_health_check_failed'],
      action: 'rebuild_order_analytics_without_live_payment_sync',
      error: error?.message || String(error)
    }
  }

  const orders = num(summary.orders)
  const isStale = Boolean(snapshotHealth?.is_stale)
  return {
    status: isStale ? 'stale' : 'ok',
    mode: 'order_finance_core',
    source: 'order_analytics + order_fee_details + marketplace_return_reverse_ledger + marketplace_ads_*',
    calc_version: FINANCE_CORE_CALC_VERSION,
    filters: options,
    summary: {
      orders,
      gross_revenue: roundMoney(summary.gross_revenue),
      actual_income: roundMoney(summary.actual_income),
      platform_fees: roundMoney(summary.platform_fees),
      cost_of_goods: roundMoney(summary.cost_of_goods),
      ads_cost_allocated: roundMoney(summary.ads_cost_allocated),
      refund_deduction: roundMoney(summary.refund_deduction),
      net_profit: roundMoney(summary.net_profit),
      margin_pct: orders && num(summary.actual_income) ? roundMoney(num(summary.net_profit) * 100 / num(summary.actual_income)) : 0,
      payment_api_orders: num(summary.payment_api_orders),
      shopee_payment_orders: num(summary.shopee_payment_orders),
      lazada_finance_orders: num(summary.lazada_finance_orders),
      escrow_orders: num(summary.escrow_orders),
      estimated_orders: num(summary.estimated_orders),
      refund_orders: num(summary.refund_orders),
      loss_orders: num(summary.loss_orders),
      daily_snapshots: num(snapshotCount?.total)
    },
    stale_snapshot: isStale,
    snapshot_health: snapshotHealth,
    warning: isStale ? `Finance snapshot stale: ${(snapshotHealth?.stale_reasons || []).join(', ')}` : '',
    by_day: byDay,
    by_month: byMonth,
    by_shop: byShop,
    missing_payment_rows: missingPaymentRows,
    source_policy: {
      api_shop: 'Shop có API ưu tiên Shopee Payment và Lazada Finance/LazPay thật, lưu snapshot D1 rồi báo cáo ngày/tháng chỉ đọc lại core.',
      non_api_shop: 'Shop không có API chỉ đọc import_file_sync/browser_sync/manual_reference và phải hiện rõ là dữ liệu tham chiếu.',
      tax_note: 'Báo cáo thuế cần dùng statement/payout chính thức; không dùng ước tính để chốt thuế.'
    },
    next_step: 'Đối soát payout/statement theo kỳ và ghi rõ shop/app nào bị chặn quyền Finance nếu Lazada trả lỗi.'
  }
}
