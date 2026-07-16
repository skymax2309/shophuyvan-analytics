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

function observedExpense(row, valueKey, missingKey = '') {
  if (!row || Number(row.order_count || 0) <= 0) return null
  if (missingKey && Number(row[missingKey] || 0) > 0) return null
  return numberOrNull(row[valueKey]) ?? 0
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
    refund: numberOrNull(row.refund_amount),
    cogs,
    operationCost,
    tax,
    netProfit: netProfitForRow({ payout, ads, cogs, operationCost, tax }),
    source: clean(row.platform).toLowerCase() === 'shopee' ? 'gross_minus_refund' : 'gross_revenue'
  }
}

export function mergeMarketplaceExpenseReadModels(reportRows = [], financeRows = [], operationRows = [], policy = 'none') {
  const financeByScope = new Map((financeRows || []).map(row => [
    expenseScopeKey(row.report_month, row.platform, row.shop),
    row
  ]))
  const operationByScope = new Map((operationRows || []).map(row => [
    expenseScopeKey(row.report_month, row.platform, row.shop),
    row
  ]))
  return (reportRows || []).map(row => {
    const scope = expenseScopeKey(row.report_month, row.platform, row.shop)
    const finance = financeByScope.get(scope)
    const operation = operationByScope.get(scope)
    const zeroActivity = isZeroActivityReport(row)
    return reportRow(row, policy, {
      cogs: finance ? observedExpense(finance, 'cogs', 'missing_cogs_count') : (zeroActivity ? 0 : null),
      ads: finance ? observedExpense(finance, 'ads', 'missing_ads_count') : (zeroActivity ? 0 : null),
      operationCost: operation ? observedExpense(operation, 'operation_cost') : (zeroActivity ? 0 : null)
    })
  })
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

function marketplaceScopeSql(reportRows, alias, params) {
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

function orderDateFilter(url, alias, params) {
  const filters = []
  const from = clean(url.searchParams.get('from')).slice(0, 10)
  const to = clean(url.searchParams.get('to')).slice(0, 10)
  if (from) {
    filters.push(`date(COALESCE(${alias}.order_date, '')) >= ?`)
    params.push(from)
  }
  if (to) {
    filters.push(`date(COALESCE(${alias}.order_date, '')) <= ?`)
    params.push(to)
  }
  return filters
}

async function marketplaceExpenseRows(env, url, reportRows) {
  if (!reportRows.length) return { financeRows: [], operationRows: [] }
  const financeParams = []
  const financeFilters = orderDateFilter(url, 'oa', financeParams)
  financeFilters.push(marketplaceScopeSql(reportRows, 'oa', financeParams))
  const operationParams = []
  const operationFilters = [`COALESCE(o.order_type, 'normal') = 'normal'`, ...orderDateFilter(url, 'o', operationParams)]
  operationFilters.push(marketplaceScopeSql(reportRows, 'o', operationParams))

  // NEO: Chi phí năm phải đọc đúng Finance/Order Core theo tháng-sàn-shop; không lấy cột ADS rỗng từ file đối soát.
  const [financeResult, operationResult] = await Promise.all([
    env.DB.prepare(`
      SELECT substr(COALESCE(oa.order_date, ''), 1, 7) AS report_month,
             LOWER(COALESCE(oa.platform, '')) AS platform,
             COALESCE(oa.shop, '') AS shop,
             COUNT(*) AS order_count,
             SUM(CASE WHEN oa.cost_of_goods IS NULL THEN 1 ELSE 0 END) AS missing_cogs_count,
             SUM(CASE WHEN oa.ads_cost_allocated IS NULL THEN 1 ELSE 0 END) AS missing_ads_count,
             SUM(COALESCE(oa.cost_of_goods, 0)) AS cogs,
             SUM(COALESCE(oa.ads_cost_allocated, 0)) AS ads
      FROM order_analytics oa
      WHERE ${financeFilters.join(' AND ')}
      GROUP BY substr(COALESCE(oa.order_date, ''), 1, 7), LOWER(COALESCE(oa.platform, '')), COALESCE(oa.shop, '')
    `).bind(...financeParams).all(),
    env.DB.prepare(`
      WITH settlement_fee_orders AS (
        SELECT LOWER(COALESCE(platform, '')) AS platform_key, order_id
        FROM order_fee_details
        GROUP BY LOWER(COALESCE(platform, '')), order_id
      )
      SELECT substr(COALESCE(o.order_date, ''), 1, 7) AS report_month,
             LOWER(COALESCE(o.platform, '')) AS platform,
             COALESCE(o.shop, '') AS shop,
             COUNT(*) AS order_count,
             SUM(CASE WHEN settled.order_id IS NULL THEN
               COALESCE(o.fee_piship, 0) + COALESCE(o.fee_packaging, 0) + COALESCE(o.fee_operation, 0) + COALESCE(o.fee_labor, 0)
             ELSE 0 END) AS operation_cost
      FROM orders_v2 o
      LEFT JOIN settlement_fee_orders settled
        ON settled.platform_key = LOWER(COALESCE(o.platform, '')) AND settled.order_id = o.order_id
      WHERE ${operationFilters.join(' AND ')}
      GROUP BY substr(COALESCE(o.order_date, ''), 1, 7), LOWER(COALESCE(o.platform, '')), COALESCE(o.shop, '')
    `).bind(...operationParams).all()
  ])
  return {
    financeRows: financeResult.results || [],
    operationRows: operationResult.results || []
  }
}

function totalOf(rows, key) {
  const values = rows.map(row => row[key])
  return values.some(value => value === null) ? null : money(values.reduce((total, value) => total + value, 0))
}

function summaryFor(rows, channel, policy) {
  const revenue = totalOf(rows, 'revenue')
  const tax = totalOf(rows, 'tax')
  const cogs = totalOf(rows, 'cogs')
  const operationCost = totalOf(rows, 'operationCost')
  const payout = totalOf(rows, 'payout')
  const marketplaceFee = totalOf(rows, 'marketplaceFee')
  const ads = totalOf(rows, 'ads')
  const refund = totalOf(rows, 'refund')
  const netProfit = [payout, ads, cogs, operationCost, tax].some(value => value === null)
    ? null
    : money(payout - ads - cogs - operationCost - tax)
  return { channel, taxPolicy: normalizeFinanceTaxPolicy(policy), revenue, payout, marketplaceFee, ads, refund, cogs, operationCost, tax, netProfit }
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
      SELECT report_month, platform, shop, gross_revenue, refund_amount, total_payout,
             fee_total, fee_ads, tax_total
      FROM platform_reports
      WHERE ${where}
      ORDER BY report_month, platform, shop, id
    `).bind(...params).all()
    const reports = result.results || []
    const expenses = await marketplaceExpenseRows(env, url, reports)
    rows.push(...mergeMarketplaceExpenseReadModels(reports, expenses.financeRows, expenses.operationRows, taxPolicy))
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
    summary: summaryFor(rows, channel, taxPolicy),
    marketplace_summary: summaryFor(marketplaceRows, 'marketplace', taxPolicy),
    off_market_summary: summaryFor(offMarketRows, 'off_market', taxPolicy),
    rows
  }, { headers: { ...cors, 'Cache-Control': 'no-store' } })
}
