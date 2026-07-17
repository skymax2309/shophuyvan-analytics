import { aggregateCampaignRows, dedupeCampaignSnapshotRows } from '../ads/campaign-snapshot-core.js'
import { calculateOperationCostsByScopes } from '../operations/cost-core.js'

function clean(value, max = 160) {
  return String(value ?? '').trim().slice(0, max)
}

function number(value) {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

function scopeKey(month, platform, shop) {
  return [clean(month), clean(platform).toLowerCase(), clean(shop).toLowerCase()].join('|')
}

function reportMonth(value) {
  const match = clean(value).match(/^(\d{4}-\d{2})/)
  return match ? match[1] : ''
}

function reportScopeSql(reportRows, alias, params) {
  const scopes = [...new Map((reportRows || []).map(row => {
    const platform = clean(row.platform).toLowerCase()
    const shop = clean(row.shop)
    return [`${platform}|${shop.toLowerCase()}`, { platform, shop }]
  })).values()]
  if (!scopes.length) return '1 = 0'
  const clauses = scopes.map(() => `(LOWER(COALESCE(${alias}.platform, '')) = ? AND LOWER(COALESCE(${alias}.shop, '')) = ?)`)
  scopes.forEach(scope => params.push(scope.platform, scope.shop.toLowerCase()))
  return `(${clauses.join(' OR ')})`
}

function dateFilters(url, alias, column, params) {
  const filters = []
  const from = clean(url.searchParams.get('from')).slice(0, 10)
  const to = clean(url.searchParams.get('to')).slice(0, 10)
  if (from) { filters.push(`date(COALESCE(${alias}.${column}, '')) >= ?`); params.push(from) }
  if (to) { filters.push(`date(COALESCE(${alias}.${column}, '')) <= ?`); params.push(to) }
  return filters
}

function monthBounds(month, url) {
  const from = clean(url.searchParams.get('from')).slice(0, 10)
  const to = clean(url.searchParams.get('to')).slice(0, 10)
  const start = `${month}-01`
  const end = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10)
  return { from: from && from > start ? from : start, to: to && to < end ? to : end }
}

function annualAdsRows(snapshotRows = []) {
  const grouped = new Map()
  for (const row of aggregateCampaignRows(dedupeCampaignSnapshotRows(snapshotRows))) {
    const month = reportMonth(row.snapshot_date)
    if (!month) continue
    const key = scopeKey(month, row.platform, row.shop)
    const current = grouped.get(key) || {
      report_month: month,
      platform: clean(row.platform).toLowerCase(),
      shop: clean(row.shop),
      snapshot_count: 0,
      ads: 0
    }
    current.snapshot_count += 1
    current.ads += number(row.spend ?? row.ads_spend)
    grouped.set(key, current)
  }
  return [...grouped.values()].map(row => ({ ...row, ads: Math.round(row.ads) }))
}

export function mergeAnnualOperationRows(observedRows = [], customRows = []) {
  const merged = new Map()
  for (const row of observedRows) {
    merged.set(scopeKey(row.report_month, row.platform, row.shop), {
      report_month: clean(row.report_month), platform: clean(row.platform).toLowerCase(), shop: clean(row.shop),
      order_count: number(row.order_count), coverage_count: number(row.order_count) > 0 ? 1 : 0,
      operation_cost: number(row.operation_cost)
    })
  }
  for (const row of customRows) {
    const key = scopeKey(row.report_month, row.platform, row.shop)
    const current = merged.get(key) || {
      report_month: clean(row.report_month), platform: clean(row.platform).toLowerCase(), shop: clean(row.shop),
      order_count: number(row.order_count), coverage_count: 0, operation_cost: 0
    }
    current.order_count = Math.max(current.order_count, number(row.order_count))
    current.operation_cost += number(row.custom_operation_cost)
    current.coverage_count = 1
    merged.set(key, current)
  }
  return [...merged.values()].map(row => ({ ...row, operation_cost: Math.round(row.operation_cost) }))
}

export async function loadAnnualMarketplaceExpenseRows(env, url, reportRows = []) {
  if (!reportRows.length) return { financeRows: [], operationRows: [], adsRows: [] }
  const financeParams = []
  const financeFilters = dateFilters(url, 'oa', 'order_date', financeParams)
  financeFilters.push(reportScopeSql(reportRows, 'oa', financeParams))
  const operationParams = []
  const operationFilters = [`COALESCE(o.order_type, 'normal') = 'normal'`, ...dateFilters(url, 'o', 'order_date', operationParams)]
  operationFilters.push(reportScopeSql(reportRows, 'o', operationParams))
  const adsParams = []
  const adsFilters = dateFilters(url, 'ads', 'snapshot_date', adsParams)
  adsFilters.push(reportScopeSql(reportRows, 'ads', adsParams))
  const scopes = reportRows.map(row => ({
    report_month: clean(row.report_month), platform: clean(row.platform), shop: clean(row.shop),
    ...monthBounds(clean(row.report_month), url)
  }))

  // NEO: Giá vốn, vận hành và ADS là ba nguồn độc lập; ADS không bao giờ lấy từ tỷ lệ Cài đặt chi phí.
  const [financeResult, operationResult, adsResult, customOperationRows] = await Promise.all([
    env.DB.prepare(`
      SELECT substr(COALESCE(oa.order_date, ''), 1, 7) AS report_month,
             LOWER(COALESCE(oa.platform, '')) AS platform, COALESCE(oa.shop, '') AS shop,
             COUNT(*) AS order_count,
             SUM(CASE WHEN oa.cost_of_goods IS NULL THEN 1 ELSE 0 END) AS missing_cogs_count,
             SUM(COALESCE(oa.cost_of_goods, 0)) AS cogs
      FROM order_analytics oa WHERE ${financeFilters.join(' AND ')}
      GROUP BY substr(COALESCE(oa.order_date, ''), 1, 7), LOWER(COALESCE(oa.platform, '')), COALESCE(oa.shop, '')
    `).bind(...financeParams).all(),
    env.DB.prepare(`
      WITH settlement_fee_orders AS (
        SELECT LOWER(COALESCE(platform, '')) AS platform_key, order_id
        FROM order_fee_details GROUP BY LOWER(COALESCE(platform, '')), order_id
      )
      SELECT substr(COALESCE(o.order_date, ''), 1, 7) AS report_month,
             LOWER(COALESCE(o.platform, '')) AS platform, COALESCE(o.shop, '') AS shop,
             COUNT(*) AS order_count,
             SUM(CASE WHEN settled.order_id IS NULL THEN
               COALESCE(o.fee_piship, 0) + COALESCE(o.fee_operation, 0) + COALESCE(o.fee_labor, 0)
             ELSE 0 END) AS operation_cost
      FROM orders_v2 o
      LEFT JOIN settlement_fee_orders settled
        ON settled.platform_key = LOWER(COALESCE(o.platform, '')) AND settled.order_id = o.order_id
      WHERE ${operationFilters.join(' AND ')}
      GROUP BY substr(COALESCE(o.order_date, ''), 1, 7), LOWER(COALESCE(o.platform, '')), COALESCE(o.shop, '')
    `).bind(...operationParams).all(),
    env.DB.prepare(`
      SELECT platform, shop, snapshot_date, updated_at, campaign_id, campaign_type,
             product_sku, product_name, spend
      FROM marketplace_ads_campaign_snapshots ads WHERE ${adsFilters.join(' AND ')}
      ORDER BY snapshot_date DESC, updated_at DESC, spend DESC
    `).bind(...adsParams).all(),
    calculateOperationCostsByScopes(env, scopes)
  ])
  return {
    financeRows: financeResult.results || [],
    operationRows: mergeAnnualOperationRows(operationResult.results || [], customOperationRows),
    adsRows: annualAdsRows(adsResult.results || [])
  }
}
