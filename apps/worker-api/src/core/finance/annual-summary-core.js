import { loadAnnualMarketplaceExpenseRows } from './annual-summary-expenses-core.js'

function clean(value, max = 160) {
  return String(value ?? '').trim().slice(0, max)
}

function numberOrNull(value) {
  if (value === null || value === undefined || value === '') return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

function money(value) {
  return Math.round(Number(value || 0))
}

function listParam(url, name) {
  return url.searchParams.getAll(name)
    .flatMap(value => clean(value).split(','))
    .map(value => clean(value))
    .filter(Boolean)
}

function reportMonthFromDate(value) {
  const match = clean(value).match(/^(\d{4}-\d{2})/)
  return match ? match[1] : ''
}

function expenseScopeKey(month, platform, shop) {
  return [clean(month), clean(platform).toLowerCase(), clean(shop).toLowerCase()].join('|')
}

function annualReportSourcePriority(row) {
  const platform = clean(row?.platform).toLowerCase()
  const fileName = clean(row?.file_name).toLowerCase()
  if (platform === 'shopee' && fileName.endsWith('.pdf')) return 2
  return 1
}

function annualReportCompleteness(row) {
  return ['gross_revenue', 'refund_amount', 'total_payout', 'fee_total']
    .filter(key => numberOrNull(row?.[key]) !== null)
    .length
}

function canonicalAnnualReportRank(row) {
  return [
    annualReportSourcePriority(row),
    annualReportCompleteness(row),
    Number(row?.id || 0)
  ]
}

function hasHigherAnnualReportRank(candidate, current) {
  const candidateRank = canonicalAnnualReportRank(candidate)
  const currentRank = canonicalAnnualReportRank(current)
  for (let index = 0; index < candidateRank.length; index += 1) {
    if (candidateRank[index] === currentRank[index]) continue
    return candidateRank[index] > currentRank[index]
  }
  return false
}

export function selectCanonicalAnnualReportRows(reportRows = []) {
  const selected = new Map()
  for (const [index, row] of (reportRows || []).entries()) {
    const month = clean(row?.report_month)
    const platform = clean(row?.platform).toLowerCase()
    const shop = clean(row?.shop).toLowerCase()
    const scope = month && platform && shop
      ? expenseScopeKey(month, platform, shop)
      : `incomplete|${Number(row?.id || 0)}|${index}`
    const current = selected.get(scope)
    if (!current || hasHigherAnnualReportRank(row, current)) selected.set(scope, row)
  }
  return [...selected.values()]
}

function observedExpense(row, valueKey, missingKey = '') {
  if (!row || Number(row.order_count || 0) <= 0) return null
  if (missingKey && Number(row[missingKey] || 0) > 0) return null
  return numberOrNull(row[valueKey]) ?? 0
}

export function resolveAnnualAdsExpense(row, revenue, fallbackRate) {
  const coverage = clean(row?.ads_coverage).toLowerCase()
  if (coverage === 'full' && Number(row?.snapshot_count || 0) > 0) {
    return { ads: numberOrNull(row.ads) ?? 0, adsSource: 'actual', adsCoverage: 'full' }
  }
  const rate = numberOrNull(fallbackRate)
  if (revenue === null || rate === null) {
    return { ads: null, adsSource: null, adsCoverage: coverage === 'partial' ? 'partial' : 'none' }
  }
  return {
    ads: money(revenue * rate),
    adsSource: 'fallback_10pct',
    adsCoverage: coverage === 'partial' ? 'partial' : 'none'
  }
}

function observedOperationExpense(row) {
  if (!row || Number(row.coverage_count || 0) <= 0) return null
  return numberOrNull(row.operation_cost)
}

function netProfitForRow({ payout, ads, cogs, operationCost, tax }) {
  if ([payout, ads, cogs, operationCost, tax].some(value => value === null)) return null
  return money(payout - ads - cogs - operationCost - tax)
}

function isZeroActivityReport(row) {
  return ['gross_revenue', 'refund_amount', 'total_payout', 'fee_total']
    .map(key => numberOrNull(row[key]))
    .every(value => value === 0)
}

export function normalizeFinanceChannel(value) {
  const channel = clean(value).toLowerCase()
  return ['marketplace', 'off_market', 'all_channels'].includes(channel) ? channel : 'marketplace'
}

export function normalizeFinanceTaxPolicy(value) {
  return clean(value).toLowerCase() === 'revenue_1_5' ? 'revenue_1_5' : 'none'
}

export function calculateMarketplaceReportRevenue(row = {}) {
  const grossRevenue = numberOrNull(row.grossRevenue ?? row.gross_revenue)
  if (grossRevenue === null) return null
  const platform = clean(row.platform).toLowerCase()
  if (platform !== 'shopee') return money(grossRevenue)
  const refundAmount = numberOrNull(row.refundAmount ?? row.refund_amount)
  return money(grossRevenue - (refundAmount ?? 0))
}

export function calculateSelectedTax(revenue, policy) {
  if (normalizeFinanceTaxPolicy(policy) !== 'revenue_1_5' || revenue === null) return null
  return money(revenue * 0.015)
}

export async function ensureAnnualFinanceTables(env) {
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS finance_off_market_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id TEXT UNIQUE,
      source_kind TEXT NOT NULL DEFAULT 'manual_order',
      channel TEXT NOT NULL DEFAULT 'off_market',
      status TEXT NOT NULL DEFAULT 'confirmed',
      business_date TEXT,
      period_start TEXT,
      period_end TEXT,
      document_number TEXT DEFAULT '',
      description TEXT DEFAULT '',
      payment_method TEXT DEFAULT '',
      shipping_method TEXT DEFAULT '',
      tracking_number TEXT DEFAULT '',
      gross_revenue REAL NOT NULL,
      vat_rate REAL,
      vat_amount REAL,
      pit_rate REAL,
      pit_amount REAL,
      tax_total REAL,
      cogs_total REAL,
      operation_cost REAL,
      payload_json TEXT DEFAULT '{}',
      created_by TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `).run()
  await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_finance_off_market_period ON finance_off_market_entries(status, business_date, period_start, period_end)`).run()
}

function reportFilterSql(url, params) {
  const filters = ['report_type = \'income\'']
  const fromMonth = reportMonthFromDate(url.searchParams.get('from'))
  const toMonth = reportMonthFromDate(url.searchParams.get('to'))
  const shops = listParam(url, 'shop')
  if (fromMonth) {
    filters.push('report_month >= ?')
    params.push(fromMonth)
  }
  if (toMonth) {
    filters.push('report_month <= ?')
    params.push(toMonth)
  }
  if (shops.length === 1) {
    filters.push('shop = ?')
    params.push(shops[0])
  } else if (shops.length > 1) {
    filters.push(`shop IN (${shops.map(() => '?').join(',')})`)
    params.push(...shops)
  }
  return filters.join(' AND ')
}

function ledgerFilterSql(url, params) {
  const filters = [`status = 'confirmed'`, `channel = 'off_market'`]
  const from = clean(url.searchParams.get('from')).slice(0, 10)
  const to = clean(url.searchParams.get('to')).slice(0, 10)
  if (from) {
    filters.push(`COALESCE(business_date, period_end, period_start, '') >= ?`)
    params.push(from)
  }
  if (to) {
    filters.push(`COALESCE(business_date, period_start, period_end, '') <= ?`)
    params.push(to)
  }
  return filters.join(' AND ')
}

function reportRow(row, policy, expenses = {}) {
  const revenue = calculateMarketplaceReportRevenue(row)
  const tax = normalizeFinanceTaxPolicy(policy) === 'revenue_1_5'
    ? calculateSelectedTax(revenue, policy)
    : null
  const payout = numberOrNull(row.total_payout)
  const cogs = expenses.cogs ?? null
  const ads = expenses.ads ?? null
  const operationCost = expenses.operationCost ?? null
  return {
    channel: 'marketplace',
    month: clean(row.report_month),
    platform: clean(row.platform),
    shop: clean(row.shop),
    revenue,
    payout,
    marketplaceFee: numberOrNull(row.fee_total),
    ads,
    adsSource: clean(expenses.adsSource) || null,
    adsCoverage: clean(expenses.adsCoverage) || null,
    refund: numberOrNull(row.refund_amount),
    cogs,
    operationCost,
    tax,
    netProfit: netProfitForRow({ payout, ads, cogs, operationCost, tax }),
    source: clean(row.platform).toLowerCase() === 'shopee' ? 'gross_minus_refund' : 'gross_revenue'
  }
}

export function mergeMarketplaceExpenseReadModels(reportRows = [], financeRows = [], operationRows = [], adsRows = [], policy = 'none', adsFallbackRates = new Map()) {
  const financeByScope = new Map((financeRows || []).map(row => [
    expenseScopeKey(row.report_month, row.platform, row.shop),
    row
  ]))
  const operationByScope = new Map((operationRows || []).map(row => [
    expenseScopeKey(row.report_month, row.platform, row.shop),
    row
  ]))
  const adsByScope = new Map((adsRows || []).map(row => [
    expenseScopeKey(row.report_month, row.platform, row.shop),
    row
  ]))
  return (reportRows || []).map(row => {
    const scope = expenseScopeKey(row.report_month, row.platform, row.shop)
    const finance = financeByScope.get(scope)
    const operation = operationByScope.get(scope)
    const ads = adsByScope.get(scope)
    const zeroActivity = isZeroActivityReport(row)
    const resolvedAds = resolveAnnualAdsExpense(ads, calculateMarketplaceReportRevenue(row), adsFallbackRates.get(clean(row.platform).toLowerCase()))
    return reportRow(row, policy, {
      cogs: finance ? observedExpense(finance, 'cogs', 'missing_cogs_count') : (zeroActivity ? 0 : null),
      ...resolvedAds,
      operationCost: operation ? observedOperationExpense(operation) : (zeroActivity ? 0 : null)
    })
  })
}

async function loadAnnualAdsFallbackRates(env) {
  const result = await env.DB.prepare(`
    SELECT cost_key, cost_value
    FROM cost_settings
    WHERE cost_key IN ('shopee_ads', 'lazada_ads', 'tiktok_ads')
  `).all()
  const rates = new Map()
  for (const row of result.results || []) {
    const platform = clean(row.cost_key).replace(/_ads$/, '').toLowerCase()
    const percent = numberOrNull(row.cost_value)
    if (platform && percent !== null && percent >= 0) rates.set(platform, percent / 100)
  }
  return rates
}

function ledgerRow(row, policy) {
  const revenue = numberOrNull(row.gross_revenue)
  const sourceKind = clean(row.source_kind)
  return {
    channel: 'off_market',
    month: sourceKind === 'reconciliation_pdf' ? '' : clean(row.business_date || row.period_start).slice(0, 7),
    platform: 'Bán Ngoài Sàn',
    shop: 'Bán Ngoài Sàn',
    revenue,
    payout: null,
    marketplaceFee: null,
    ads: null,
    refund: null,
    cogs: numberOrNull(row.cogs_total),
    operationCost: numberOrNull(row.operation_cost),
    tax: normalizeFinanceTaxPolicy(policy) === 'revenue_1_5' ? calculateSelectedTax(revenue, policy) : null,
    source: sourceKind,
    documentNumber: clean(row.document_number),
    periodStart: clean(row.period_start),
    periodEnd: clean(row.period_end)
  }
}

function totalWithCoverage(rows, key) {
  const values = rows.map(row => row[key])
  const observedValues = values
    .filter(value => value !== null && value !== undefined && Number.isFinite(Number(value)))
    .map(Number)
  const total = values.length
  const observed = observedValues.length
  const missing = total - observed
  const status = total === 0 || observed === 0 ? 'none' : (missing > 0 ? 'partial' : 'full')
  return {
    value: observed ? money(observedValues.reduce((sum, value) => sum + value, 0)) : null,
    coverage: { status, observed, total, missing, basis: 'loaded_reports' }
  }
}

export function summarizeAnnualRows(rows, channel, policy) {
  const fields = ['revenue', 'tax', 'cogs', 'operationCost', 'payout', 'marketplaceFee', 'ads', 'refund']
  const totals = Object.fromEntries(fields.map(key => [key, totalWithCoverage(rows, key)]))
  const values = Object.fromEntries(fields.map(key => [key, totals[key].value]))
  const coverage = Object.fromEntries(fields.map(key => [key, totals[key].coverage]))
  const profitFields = ['payout', 'ads', 'cogs', 'operationCost', 'tax']
  const profitReady = profitFields.every(key => coverage[key].status === 'full')
  const netProfit = !profitReady
    ? null
    : money(values.payout - values.ads - values.cogs - values.operationCost - values.tax)
  return { channel, taxPolicy: normalizeFinanceTaxPolicy(policy), ...values, netProfit, coverage }
}

export async function getAnnualFinanceSummary(request, env, cors) {
  await ensureAnnualFinanceTables(env)
  const url = new URL(request.url)
  const channel = normalizeFinanceChannel(url.searchParams.get('channel'))
  const taxPolicy = normalizeFinanceTaxPolicy(url.searchParams.get('tax_policy'))
  const rows = []
  if (channel !== 'off_market') {
    const params = []
    const where = reportFilterSql(url, params)
    const result = await env.DB.prepare(`
      SELECT id, report_month, platform, shop, file_name, gross_revenue, refund_amount,
             total_payout, fee_total, fee_ads, tax_total
      FROM platform_reports
      WHERE ${where}
      ORDER BY report_month, platform, shop, id
    `).bind(...params).all()
    const reports = selectCanonicalAnnualReportRows(result.results || [])
    const [expenses, adsFallbackRates] = await Promise.all([
      loadAnnualMarketplaceExpenseRows(env, url, reports),
      loadAnnualAdsFallbackRates(env)
    ])
    rows.push(...mergeMarketplaceExpenseReadModels(reports, expenses.financeRows, expenses.operationRows, expenses.adsRows, taxPolicy, adsFallbackRates))
  }
  if (channel !== 'marketplace') {
    const params = []
    const where = ledgerFilterSql(url, params)
    const result = await env.DB.prepare(`
      SELECT * FROM finance_off_market_entries
      WHERE ${where}
      ORDER BY COALESCE(business_date, period_start, period_end), id
    `).bind(...params).all()
    rows.push(...(result.results || []).map(row => ledgerRow(row, taxPolicy)))
  }
  const marketplaceRows = rows.filter(row => row.channel === 'marketplace')
  const offMarketRows = rows.filter(row => row.channel === 'off_market')
  return Response.json({
    status: 'ok',
    channel,
    tax_policy: taxPolicy,
    summary: summarizeAnnualRows(rows, channel, taxPolicy),
    marketplace_summary: summarizeAnnualRows(marketplaceRows, 'marketplace', taxPolicy),
    off_market_summary: summarizeAnnualRows(offMarketRows, 'off_market', taxPolicy),
    rows
  }, { headers: { ...cors, 'Cache-Control': 'no-store' } })
}
