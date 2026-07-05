function renderIncomeShops(rows = []) {
  const list = incomeEl('incomeShopList')
  const summary = incomeEl('incomeShopSummary')
  if (!list) return
  const okRows = rows.filter(row => row.ok)
  if (summary) summary.textContent = `${okRows.length.toLocaleString('vi-VN')}/${rows.length.toLocaleString('vi-VN')} shop có dữ liệu`
  if (!rows.length) {
    list.innerHTML = '<div class="income-empty">Chưa có shop Shopee để kiểm tra số dư.</div>'
    return
  }
  list.classList.add('income-wallet-board')
  list.innerHTML = rows.map(row => `
    <article class="income-shop-card income-wallet-card ${row.ok ? 'ok is-ok' : 'error is-error'}">
      <header class="income-shop-head income-wallet-card-head">
        <b class="income-wallet-shop-name">${incomeEscape(row.shop || 'Shop Shopee')}</b>
        <span class="income-wallet-status-pill ${row.ok ? 'ok' : 'warn'}">${row.ok ? 'Đã kết nối' : 'Cần kiểm tra'}</span>
      </header>
      ${row.ok ? `
        ${incomeWalletBadgeHtml(row.shop || '')}
        <div class="income-shop-money income-wallet-breakdown">
          <div><span>Chờ đơn hoàn tất</span><b>${incomeMoney(row.pending_amount)}</b></div>
          <div><span>Chờ Shopee giải ngân</span><b>${incomeMoney(row.to_release_amount)}</b></div>
          <div><span>Đã ghi nhận</span><b>${incomeMoney(row.released_amount)}</b></div>
        </div>
        <small class="income-wallet-card-foot">${row.latest_payout_date ? `Lần chi trả gần nhất: ${incomeEscape(row.latest_payout_date)}` : 'Đã cập nhật số dư hiện tại'}</small>
      ` : `
        <p class="income-wallet-error-text">${incomeEscape(incomeReadableMessage(row.message || row.error || 'Chưa lấy được số dư doanh thu của shop này'))}</p>
      `}
    </article>
  `).join('')
}

function incomeWalletRowsFromResponse(data = {}) {
  if (Array.isArray(data.transactions)) return data.transactions
  if (Array.isArray(data.rows)) return data.rows
  if (!Array.isArray(data.shops)) return []
  return data.shops.flatMap(shop => {
    const shopRows = Array.isArray(shop.transactions) ? shop.transactions : (Array.isArray(shop.rows) ? shop.rows : [])
    return shopRows.map(row => ({ ...row, shop: row.shop || shop.shop, api_shop_id: row.api_shop_id || shop.api_shop_id }))
  })
}

function incomeWalletRowTimeMs(row = {}) {
  const epochSeconds = Number(row.create_time)
  if (Number.isFinite(epochSeconds) && epochSeconds > 0) return epochSeconds * 1000
  const parsed = Date.parse(row.create_at || row.transaction_time || row.time || '')
  return Number.isFinite(parsed) ? parsed : 0
}

function incomeStoreWalletLatestRows(rows = []) {
  const latest = { ...(incomeState.walletLatestBalance || {}) }
  rows.forEach(row => {
    const shop = String(row.shop || '').trim()
    if (!shop || row.current_balance === null || row.current_balance === undefined || row.current_balance === '') return
    const timeMs = incomeWalletRowTimeMs(row)
    const existing = latest[shop]
    if (!existing || timeMs >= Number(existing.timeMs || 0)) {
      latest[shop] = {
        balance: row.current_balance,
        time: row.create_at || row.create_time || row.transaction_time || row.time || '',
        timeMs
      }
    }
  })
  incomeState.walletLatestBalance = latest
}

function incomeWalletDisplayTime(entry = {}) {
  if (entry.time && !/^\d+$/.test(String(entry.time))) return incomeFormatTime(entry.time)
  if (entry.timeMs) return incomeFormatTime(new Date(entry.timeMs).toISOString())
  return entry.time ? incomeFormatTime(entry.time) : ''
}

function incomeWalletBadgeHtml(shop) {
  const key = String(shop || '').trim()
  const latest = incomeState.walletLatestBalance || {}
  const entry = latest[key]
  if (!entry && incomeState.walletLatestBalanceStatus === 'loading') {
    return `
      <div class="income-shop-wallet income-wallet-balance is-loading">
        <span class="income-wallet-balance-label">Số dư ví Shopee (số dư cuối)</span>
        <b class="income-wallet-balance-value">Đang cập nhật...</b>
      </div>
    `
  }
  if (!entry) {
    const text = incomeState.walletLatestBalanceStatus === 'error' ? 'Chưa lấy được số dư ví' : 'Chưa có dữ liệu ví'
    return `
      <div class="income-shop-wallet income-wallet-balance is-empty">
        <span class="income-wallet-balance-label">Số dư ví Shopee (số dư cuối)</span>
        <b class="income-wallet-balance-value">${incomeEscape(text)}</b>
      </div>
    `
  }
  const timeText = incomeWalletDisplayTime(entry)
  return `
    <div class="income-shop-wallet income-wallet-balance">
      <span class="income-wallet-balance-label">Số dư ví Shopee (số dư cuối)</span>
      <b class="income-wallet-balance-value">${incomeMoney(entry.balance)}</b>
      ${timeText ? `<small class="income-wallet-balance-time">Cập nhật lúc ${incomeEscape(timeText)}</small>` : ''}
    </div>
  `
}

function incomeRefreshOverviewWalletBadges() {
  const rows = incomeState.data?.shops || []
  if (!rows.length) return
  renderIncomeShops(rows)
}
