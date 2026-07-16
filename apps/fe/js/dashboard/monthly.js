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
  const revenueDetail = result.channel === 'all_channels'
    ? `${year} · Đã gồm Bán Ngoài Sàn`
    : `${year} · ${shops ? `Đã chọn ${shops} shop` : 'Tất cả shop'}`
  container.innerHTML = `<div class="monthly-kpi-grid">
    ${monthlyCard(channelLabel, monthlyMoney(summary.revenue), revenueDetail, 'blue')}
    ${monthlyCard('Tiền sàn thanh toán', monthlyMoney(result.channel === 'all_channels' ? marketplaceSummary.payout : summary.payout), 'Theo file đối soát sàn', 'green')}
    ${monthlyCard('Khấu trừ sàn', monthlyMoney(result.channel === 'all_channels' ? marketplaceSummary.marketplaceFee : summary.marketplaceFee), 'Không gộp voucher shop hay ADS', 'orange')}
    ${monthlyCard('Chi phí ADS', monthlyMoney(result.channel === 'all_channels' ? marketplaceSummary.ads : summary.ads), 'Theo dữ liệu đơn đã chốt', 'red')}
    ${monthlyCard('Hoàn / refund', monthlyMoney(result.channel === 'all_channels' ? marketplaceSummary.refund : summary.refund), 'Shopee: doanh thu = gross − refund', 'amber')}
    ${monthlyCard('Giá vốn · vận hành · thuế', `${monthlyShort(summary.cogs)} · ${monthlyShort(summary.operationCost)} · ${monthlyShort(summary.tax)}`, hasExpenseGap ? 'Thiếu dữ liệu chi phí trong kỳ đã chọn' : 'Vốn, ADS và vận hành theo dữ liệu đã chốt', 'slate')}
    ${monthlyCard('Lãi bỏ túi năm', monthlyMoney(summary.netProfit), summary.netProfit === null ? 'Chờ đủ nguồn giá vốn và vận hành' : 'Theo số liệu đã chốt', summary.netProfit !== null && summary.netProfit >= 0 ? 'green' : 'red')}
  </div>`
}

function tableNumber(value, extra = '') {
  return `<td class="num ${extra}">${monthlyEscape(monthlyMoney(value))}</td>`
}

function renderMonthlyTable(container, rows) {
  if (!rows.length) {
    container.innerHTML = '<tr><td colspan="11" class="monthly-empty-cell">Chưa có dữ liệu theo phạm vi đã chọn.</td></tr>'
    return
  }
  container.innerHTML = rows.map(row => `<tr>
    <td><b>${monthlyEscape(row.month || 'Đối soát kỳ')}</b></td>
    <td><div class="monthly-platform">${monthlyEscape(row.platform)}</div><div class="monthly-shop">${monthlyEscape(row.shop)}</div></td>
    ${tableNumber(row.revenue)}${tableNumber(row.payout)}${tableNumber(row.marketplaceFee, 'danger')}${tableNumber(row.ads, 'danger')}${tableNumber(row.refund, 'danger')}${tableNumber(row.cogs)}${tableNumber(row.operationCost)}${tableNumber(row.tax)}${tableNumber(row.netProfit, row.netProfit !== null && row.netProfit >= 0 ? 'profit-pos' : 'profit-neg')}
  </tr>`).join('')
}

function renderMonthlyCharts(rows) {
  const byMonth = new Map()
  for (const row of rows) {
    if (!row.month) continue
    const group = byMonth.get(row.month) || { revenue: 0, deduction: 0, payout: 0, netProfit: 0, hasNetProfit: false }
    group.revenue += Number(row.revenue || 0)
    group.deduction += Number(row.marketplaceFee || 0) + Number(row.ads || 0)
    group.payout += Number(row.payout || 0)
    if (row.netProfit !== null && row.netProfit !== undefined) { group.netProfit += Number(row.netProfit); group.hasNetProfit = true }
    byMonth.set(row.month, group)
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
  const year = monthlyEnsureYearRange()
  const channel = document.getElementById('financeChannel')?.value || 'marketplace'
  const taxPolicy = document.getElementById('financeTaxPolicy')?.value || 'none'
  const params = new URLSearchParams({ from: `${year}-01-01`, to: `${year}-12-31`, channel, tax_policy: taxPolicy })
  monthlyClean(document.getElementById('filterShop')?.value).split(',').filter(Boolean).forEach(shop => params.append('shop', shop.trim()))
  try {
    if (kpis) kpis.innerHTML = '<div class="loading">Đang tải doanh thu năm đã đối soát...</div>'
    const response = await fetch(`${API}/api/finance/annual-summary?${params.toString()}`)
    const result = await response.json()
    if (!response.ok || result.status !== 'ok') throw new Error(result.message || 'Không tải được dữ liệu đối soát.')
    renderMonthlyKpis(kpis, result, year)
    renderMonthlyTable(table, Array.isArray(result.rows) ? result.rows : [])
    renderMonthlyCharts(Array.isArray(result.rows) ? result.rows : [])
  } catch (error) {
    if (kpis) kpis.innerHTML = `<div class="monthly-empty error">${monthlyEscape(error.message || 'Không tải được doanh thu năm.')}</div>`
    if (table) table.innerHTML = '<tr><td colspan="11" class="monthly-empty-cell">Không tải được dữ liệu đối soát.</td></tr>'
  }
}
