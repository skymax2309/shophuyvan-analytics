function monthlyClean(value) {
  return String(value ?? '').trim()
}

function monthlyEscape(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' })[char])
}

function monthlyMoney(value) {
  if (value === null || value === undefined) return 'Chưa có dữ liệu'
  const amount = Number(value)
  if (!Number.isFinite(amount)) return 'Chưa có dữ liệu'
  return `${Math.round(amount).toLocaleString('vi-VN')} đ`
}

function monthlyAdsMoney(value) {
  return value === null || value === undefined ? 'Chưa có dữ liệu ADS' : monthlyMoney(value)
}

function monthlyAdsSource(row = {}) {
  return monthlyClean(row.adsSource)
}

function monthlyAdsBadge(row = {}) {
  const source = monthlyAdsSource(row)
  if (source === 'actual') return '<span class="profit-monthly-ads-source is-actual" title="ADS thực tế đủ kỳ">Thực tế</span>'
  if (source === 'fallback_10pct') {
    const coverage = monthlyClean(row.adsCoverage)
    const title = coverage === 'partial'
      ? 'Dữ liệu ADS mới có một phần kỳ; đang ước tính 10% doanh thu đối soát'
      : 'Chưa có dữ liệu ADS thực tế; đang ước tính 10% doanh thu đối soát'
    return `<span class="profit-monthly-ads-source is-estimate" title="${monthlyEscape(title)}">Ước 10%</span>`
  }
  return '<span class="profit-monthly-ads-source is-missing" title="Chưa có cấu hình ADS fallback">Chưa có</span>'
}

function monthlyAdsCell(row = {}) {
  return `<td class="profit-monthly-number danger profit-monthly-ads-cell"><div class="profit-monthly-ads-value">${monthlyAdsBadge(row)}<span class="profit-monthly-ads-amount">${monthlyEscape(monthlyAdsMoney(row.ads))}</span></div></td>`
}

function monthlyShort(value) {
  if (value === null || value === undefined) return 'Chưa có dữ liệu'
  const amount = Number(value)
  if (!Number.isFinite(amount)) return 'Chưa có dữ liệu'
  if (Math.abs(amount) >= 1e9) return `${(amount / 1e9).toFixed(1)} tỷ`
  if (Math.abs(amount) >= 1e6) return `${(amount / 1e6).toFixed(1)} tr`
  return amount.toLocaleString('vi-VN')
}

function monthlyEnsureYearRange() {
  const from = document.getElementById('filterFrom')
  const to = document.getElementById('filterTo')
  const year = Number((from?.value || to?.value || '').slice(0, 4)) || new Date().getFullYear()
  if (from) from.value = `${year}-01-01`
  if (to) to.value = `${year}-12-31`
  return year
}

function selectedShopCount() {
  return monthlyClean(document.getElementById('filterShop')?.value).split(',').filter(Boolean).length
}

function monthlyCard(label, value, detail, tone = '') {
  return `<div class="monthly-kpi-card ${tone}"><span>${monthlyEscape(label)}</span><strong>${monthlyEscape(value)}</strong><small>${monthlyEscape(detail)}</small></div>`
}

function monthlyCoverageDetail(summary, key, fallback) {
  const coverage = summary?.coverage?.[key]
  if (coverage?.status === 'partial') {
    return `Đã cộng ${Number(coverage.observed || 0)}/${Number(coverage.total || 0)} báo cáo đã tải`
  }
  if (coverage?.status === 'none' && Number(coverage.total || 0) > 0) {
    return `Chưa đọc được số từ ${Number(coverage.total)} báo cáo đã tải`
  }
  return fallback
}

function renderMonthlyKpis(container, result, year) {
  const summary = result.summary || {}
  const channelLabel = {
    marketplace: 'Doanh thu sàn đã đối soát',
    off_market: 'Bán Ngoài Sàn',
    all_channels: 'Tất cả kênh'
  }[result.channel] || 'Doanh thu'
  const shops = selectedShopCount()
  const marketplaceSummary = result.marketplace_summary || {}
  const hasExpenseGap = summary.cogs === null || summary.ads === null || summary.operationCost === null
  const defaultRevenueDetail = result.channel === 'all_channels'
    ? `${year} · Đã gồm Bán Ngoài Sàn`
    : `${year} · ${shops ? `Đã chọn ${shops} shop` : 'Tất cả shop'}`
  const payoutSummary = result.channel === 'all_channels' ? marketplaceSummary : summary
  const revenueDetail = monthlyCoverageDetail(summary, 'revenue', defaultRevenueDetail)
  container.innerHTML = `<div class="monthly-kpi-grid">
    ${monthlyCard(channelLabel, monthlyMoney(summary.revenue), revenueDetail, 'blue')}
    ${monthlyCard('Tiền sàn thanh toán', monthlyMoney(payoutSummary.payout), monthlyCoverageDetail(payoutSummary, 'payout', 'Theo file đối soát sàn'), 'green')}
    ${monthlyCard('Khấu trừ sàn', monthlyMoney(payoutSummary.marketplaceFee), monthlyCoverageDetail(payoutSummary, 'marketplaceFee', 'Không gộp voucher shop hay ADS'), 'orange')}
    ${monthlyCard('Chi phí ADS', monthlyMoney(payoutSummary.ads), monthlyCoverageDetail(payoutSummary, 'ads', 'Thực tế; thiếu dữ liệu: ước tính 10%'), 'red')}
    ${monthlyCard('Hoàn / refund', monthlyMoney(payoutSummary.refund), monthlyCoverageDetail(payoutSummary, 'refund', 'Shopee: doanh thu = gross − refund'), 'amber')}
    ${monthlyCard('Giá vốn · vận hành · thuế', `${monthlyShort(summary.cogs)} · ${monthlyShort(summary.operationCost)} · ${monthlyShort(summary.tax)}`, hasExpenseGap ? 'Thiếu dữ liệu chi phí trong kỳ đã chọn' : 'Vốn, ADS và vận hành theo dữ liệu đã chốt', 'slate')}
    ${monthlyCard('Lãi bỏ túi năm', monthlyMoney(summary.netProfit), summary.netProfit === null ? 'Chờ đủ nguồn giá vốn và vận hành' : 'Theo số liệu đã chốt', summary.netProfit !== null && summary.netProfit >= 0 ? 'green' : 'red')}
  </div>`
}

function tableNumber(value, extra = '', formatter = monthlyMoney) {
  return `<td class="profit-monthly-number ${extra}">${monthlyEscape(formatter(value))}</td>`
}

function renderMonthlyTable(container, rows) {
  if (!rows.length) {
    container.innerHTML = '<tr><td colspan="11" class="monthly-empty-cell">Chưa có dữ liệu theo phạm vi đã chọn.</td></tr>'
    return
  }
  container.innerHTML = rows.map(row => `<tr>
    <td><b>${monthlyEscape(row.month || 'Đối soát kỳ')}</b></td>
    <td><div class="monthly-platform">${monthlyEscape(row.platform)}</div><div class="monthly-shop">${monthlyEscape(row.shop)}</div></td>
    ${tableNumber(row.revenue)}${tableNumber(row.payout)}${tableNumber(row.marketplaceFee, 'danger')}${monthlyAdsCell(row)}${tableNumber(row.refund, 'danger')}${tableNumber(row.cogs)}${tableNumber(row.operationCost)}${tableNumber(row.tax)}${tableNumber(row.netProfit, row.netProfit !== null && row.netProfit !== undefined && row.netProfit >= 0 ? 'profit-pos' : 'profit-neg')}
  </tr>`).join('')
}

function monthlyMobileMetric(label, value, tone = '', formatter = monthlyMoney) {
  return `<div class="profit-monthly-card-metric ${tone}"><span>${monthlyEscape(label)}</span><strong>${monthlyEscape(formatter(value))}</strong></div>`
}

function monthlyMobileAdsMetric(row = {}) {
  return `<div class="profit-monthly-card-metric is-deduction is-ads"><span>ADS</span><strong>${monthlyAdsBadge(row)}<span>${monthlyEscape(monthlyAdsMoney(row.ads))}</span></strong></div>`
}

// NEO: Cùng một annual Finance Core row được hiển thị ở bảng và mobile; UI không tự tính lại giá vốn, ADS hay lợi nhuận.
function renderMonthlyMobileCards(container, rows, emptyMessage = 'Chưa có dữ liệu theo phạm vi đã chọn.') {
  if (!container) return
  if (!rows.length) {
    container.innerHTML = `<p class="profit-monthly-card-state">${monthlyEscape(emptyMessage)}</p>`
    return
  }
  container.innerHTML = rows.map(row => {
    const netTone = row.netProfit !== null && row.netProfit !== undefined && row.netProfit >= 0 ? 'is-profit' : 'is-loss'
    const platform = monthlyClean(row.platform) || 'Kênh chưa xác định'
    const shop = monthlyClean(row.shop) || 'Chưa xác định shop'
    const month = monthlyClean(row.month) || 'Đối soát kỳ'
    return `<article class="profit-monthly-card">
      <header class="profit-monthly-card-header">
        <strong>${monthlyEscape(month)}</strong>
        <div><b>${monthlyEscape(platform)}</b><span>${monthlyEscape(shop)}</span></div>
      </header>
      <div class="profit-monthly-card-metrics">
        ${monthlyMobileMetric('Doanh thu chốt', row.revenue, 'is-revenue')}
        ${monthlyMobileMetric('Tiền sàn trả', row.payout)}
        ${monthlyMobileMetric('Khấu trừ sàn', row.marketplaceFee, 'is-deduction')}
        ${monthlyMobileAdsMetric(row)}
        ${monthlyMobileMetric('Hoàn / refund', row.refund, 'is-deduction')}
        ${monthlyMobileMetric('Giá vốn', row.cogs)}
        ${monthlyMobileMetric('Vận hành', row.operationCost)}
        ${monthlyMobileMetric('Thuế', row.tax)}
        ${monthlyMobileMetric('Lãi bỏ túi', row.netProfit, netTone)}
      </div>
    </article>`
  }).join('')
}

function renderMonthlyCharts(rows) {
  const byMonth = new Map()
  for (const row of rows) {
    if (!row.month) continue
    const group = byMonth.get(row.month) || { revenue: 0, deduction: 0, payout: 0, netProfit: 0, hasNetProfit: false, hasRevenueGap: false, hasFeeGap: false, hasAdsGap: false, hasPayoutGap: false }
    if (row.revenue === null || row.revenue === undefined) group.hasRevenueGap = true
    else group.revenue += Number(row.revenue)
    if (row.marketplaceFee === null || row.marketplaceFee === undefined) group.hasFeeGap = true
    else group.deduction += Number(row.marketplaceFee)
    if (row.ads === null || row.ads === undefined) group.hasAdsGap = true
    else group.deduction += Number(row.ads)
    if (row.payout === null || row.payout === undefined) group.hasPayoutGap = true
    else group.payout += Number(row.payout)
    if (row.netProfit !== null && row.netProfit !== undefined) { group.netProfit += Number(row.netProfit); group.hasNetProfit = true }
    byMonth.set(row.month, group)
  }
  for (const group of byMonth.values()) {
    if (group.hasRevenueGap) group.revenue = null
    if (group.hasFeeGap || group.hasAdsGap) group.deduction = null
    if (group.hasPayoutGap) group.payout = null
  }
  const months = [...byMonth.keys()].sort()
  if (typeof makeChart !== 'function') return
  makeChart('chartMonthlyRevenue', 'bar', months, [
    { label: 'Doanh thu đã chọn', data: months.map(month => byMonth.get(month).revenue), backgroundColor: '#2563eb' },
    { label: 'Khấu trừ + ADS', data: months.map(month => byMonth.get(month).deduction), backgroundColor: '#ef4444' }
  ], { legend: true })
  makeChart('chartMonthlyProfit', 'line', months, [
    { label: 'Lãi bỏ túi khi đủ dữ liệu', data: months.map(month => byMonth.get(month).hasNetProfit ? byMonth.get(month).netProfit : null), borderColor: '#10b981', backgroundColor: 'rgba(16,185,129,.12)', fill: true, tension: .3 },
    { label: 'Tiền sàn thanh toán', data: months.map(month => byMonth.get(month).payout), borderColor: '#6366f1', backgroundColor: 'transparent', fill: false, tension: .3 }
  ], { legend: true })
}

window.loadMonthly = async function () {
  const kpis = document.getElementById('kpiGridMonthly')
  const table = document.getElementById('tableMonthlySettlement')
  const cards = document.getElementById('monthlySettlementCards')
  const year = monthlyEnsureYearRange()
  const channel = document.getElementById('financeChannel')?.value || 'marketplace'
  const taxPolicy = document.getElementById('financeTaxPolicy')?.value || 'revenue_1_5'
  const params = new URLSearchParams({ from: `${year}-01-01`, to: `${year}-12-31`, channel, tax_policy: taxPolicy })
  monthlyClean(document.getElementById('filterShop')?.value).split(',').filter(Boolean).forEach(shop => params.append('shop', shop.trim()))
  try {
    if (kpis) kpis.innerHTML = '<div class="loading">Đang tải doanh thu năm đã đối soát...</div>'
    const response = await fetch(`${API}/api/finance/annual-summary?${params.toString()}`)
    const result = await response.json()
    if (!response.ok || result.status !== 'ok') throw new Error(result.message || 'Không tải được dữ liệu đối soát.')
    const rows = Array.isArray(result.rows) ? result.rows : []
    renderMonthlyKpis(kpis, result, year)
    renderMonthlyTable(table, rows)
    renderMonthlyMobileCards(cards, rows)
    renderMonthlyCharts(rows)
  } catch (error) {
    if (kpis) kpis.innerHTML = `<div class="monthly-empty error">${monthlyEscape(error.message || 'Không tải được doanh thu năm.')}</div>`
    if (table) table.innerHTML = '<tr><td colspan="11" class="monthly-empty-cell">Không tải được dữ liệu đối soát.</td></tr>'
    renderMonthlyMobileCards(cards, [], 'Không tải được dữ liệu đối soát.')
  }
}
