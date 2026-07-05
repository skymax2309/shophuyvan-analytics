function renderIncomeSource(data = {}) {
  const box = incomeEl('incomeSourceCaption')
  if (!box) return
  const status = data.ok_count
    ? 'Số dư hiện tại lấy từ dữ liệu sàn đã đồng bộ.'
    : 'Chưa lấy được dữ liệu thanh toán từ sàn.'
  box.innerHTML = `<b>Nguồn số liệu:</b> ${incomeEscape(status)} Dùng để vận hành và đối soát nhanh; báo cáo chính thức nằm tại mục Báo cáo sàn.`
}

window.loadIncomeOverview = async function() {
  const btn = incomeEl('incomeRefreshBtn')
  const oldText = btn?.textContent || ''
  if (btn) {
    btn.disabled = true
    btn.textContent = 'Đang tải...'
  }
  try {
    const data = await incomeFetch(`/api/income/shopee/overview?${incomeQuery()}`)
    incomeState.data = data
    populateIncomeShopOptions(data.shops || [])
    renderIncomeKpis(data.summary || {}, data)
    renderIncomeShops(data.shops || [])
    renderIncomeSource(data)
    incomeState.loaded = true
    loadIncomeOverviewWalletBalances()
  } catch (error) {
    const box = incomeEl('incomeKpiGrid')
    if (box) box.innerHTML = `<div class="income-error">Không tải được số dư doanh thu: ${incomeEscape(incomeReadableMessage(error.message))}</div>`
    renderIncomeShops([])
    renderIncomeSource({ ok_count: 0, note: error.message })
  } finally {
    if (btn) {
      btn.disabled = false
      btn.textContent = oldText || 'Làm mới'
    }
  }
}

window.loadIncomeOverviewWalletBalances = async function() {
  if (incomeState.walletLatestBalanceStatus === 'loading') return
  incomeState.walletLatestBalanceStatus = 'loading'
  incomeState.walletLatestBalanceError = ''
  incomeRefreshOverviewWalletBadges()
  try {
    const data = await incomeFetch(`/api/income/shopee/wallet-transactions?${incomeOverviewWalletQuery()}`)
    incomeStoreWalletLatestRows(incomeWalletRowsFromResponse(data))
    incomeState.walletLatestBalanceStatus = 'loaded'
    incomeState.walletLatestBalanceUpdatedAt = new Date().toISOString()
  } catch (error) {
    incomeState.walletLatestBalanceStatus = 'error'
    incomeState.walletLatestBalanceError = error.message || String(error)
  }
  incomeRefreshOverviewWalletBadges()
}

window.loadIncomeDetail = async function(reset = true) {
  const btn = incomeEl('incomeDetailLoadBtn')
  const moreBtn = incomeEl('incomeDetailMoreBtn')
  const oldText = btn?.textContent || ''
  const cursor = reset ? '' : incomeState.detailCursor
  if (!reset && !cursor) return
  if (btn) {
    btn.disabled = true
    btn.textContent = 'Đang tải...'
  }
  if (moreBtn) moreBtn.disabled = true
  try {
    const data = await incomeFetch(`/api/income/shopee/detail?${incomeDetailQuery(cursor)}`)
    renderIncomeDetailRows(data, !reset)
  } catch (error) {
    incomeState.detailRows = []
    incomeState.detailCursor = ''
    const tbody = incomeEl('incomeDetailTable')
    if (tbody) tbody.innerHTML = `<tr><td colspan="8" class="income-detail-empty income-detail-error">Không tải được chi tiết thu nhập: ${incomeEscape(incomeReadableMessage(error.message))}</td></tr>`
    const summary = incomeEl('incomeDetailSummary')
    if (summary) summary.textContent = 'Lỗi tải chi tiết'
    if (moreBtn) moreBtn.hidden = true
  } finally {
    if (btn) {
      btn.disabled = false
      btn.textContent = oldText || 'Tải chi tiết'
    }
    if (moreBtn) moreBtn.disabled = false
  }
}

window.loadIncomeBilling = async function(reset = true) {
  const btn = incomeEl('incomeBillingLoadBtn')
  const moreBtn = incomeEl('incomeBillingMoreBtn')
  const oldText = btn?.textContent || ''
  const cursor = reset ? '' : incomeState.billingCursor
  if (!reset && !cursor) return
  if (btn) {
    btn.disabled = true
    btn.textContent = 'Đang tải...'
  }
  if (moreBtn) moreBtn.disabled = true
  try {
    const data = await incomeFetch(`/api/income/shopee/billing-transactions?${incomeBillingQuery(cursor)}`)
    renderIncomeBillingRows(data, !reset)
  } catch (error) {
    incomeState.billingRows = []
    incomeState.billingCursor = ''
    const tbody = incomeEl('incomeBillingTable')
    if (tbody) tbody.innerHTML = `<tr><td colspan="8" class="income-detail-empty income-detail-error">Không tải được khoản ghi nhận: ${incomeEscape(incomeReadableMessage(error.message))}</td></tr>`
    const summary = incomeEl('incomeBillingSummary')
    if (summary) summary.textContent = 'Lỗi tải khoản ghi nhận'
    if (moreBtn) moreBtn.hidden = true
  } finally {
    if (btn) {
      btn.disabled = false
      btn.textContent = oldText || 'Tải khoản ghi nhận'
    }
    if (moreBtn) moreBtn.disabled = false
  }
}

window.loadIncomePayout = async function(reset = true) {
  incomeInitPayoutDates()
  const btn = incomeEl('incomePayoutLoadBtn')
  const moreBtn = incomeEl('incomePayoutMoreBtn')
  const oldText = btn?.textContent || ''
  const cursor = reset ? '' : incomeState.payoutCursor
  const dateFrom = incomeEl('incomePayoutFrom')?.value || ''
  const dateTo = incomeEl('incomePayoutTo')?.value || ''
  if (!dateFrom || !dateTo || dateFrom > dateTo) {
    incomeState.payoutRows = []
    incomeState.payoutCursor = ''
    const tbody = incomeEl('incomePayoutTable')
    const summary = incomeEl('incomePayoutSummary')
    if (summary) summary.textContent = 'Khoảng ngày không hợp lệ'
    if (tbody) tbody.innerHTML = '<tr><td colspan="9" class="income-detail-empty income-detail-error">Vui lòng chọn ngày bắt đầu và ngày kết thúc hợp lệ.</td></tr>'
    if (moreBtn) moreBtn.hidden = true
    return
  }
  if (!reset && !cursor) return
  if (btn) {
    btn.disabled = true
    btn.textContent = 'Đang tải...'
  }
  if (moreBtn) moreBtn.disabled = true
  try {
    const data = await incomeFetch(`/api/income/shopee/payout-info?${incomePayoutQuery(cursor)}`)
    renderIncomePayoutRows(data, !reset)
  } catch (error) {
    incomeState.payoutRows = []
    incomeState.payoutCursor = ''
    const tbody = incomeEl('incomePayoutTable')
    if (tbody) tbody.innerHTML = `<tr><td colspan="9" class="income-detail-empty income-detail-error">Không tải được danh sách chi trả: ${incomeEscape(incomeReadableMessage(error.message))}</td></tr>`
    const summary = incomeEl('incomePayoutSummary')
    if (summary) summary.textContent = 'Lỗi tải danh sách chi trả'
    if (moreBtn) moreBtn.hidden = true
  } finally {
    if (btn) {
      btn.disabled = false
      btn.textContent = oldText || 'Tải danh sách chi trả'
    }
    if (moreBtn) moreBtn.disabled = false
  }
}

window.loadIncomePayoutDetail = async function() {
  incomeInitPayoutDates()
  const btn = incomeEl('incomePayoutDetailLoadBtn')
  const oldText = btn?.textContent || ''
  const dateFrom = incomeEl('incomePayoutFrom')?.value || ''
  const dateTo = incomeEl('incomePayoutTo')?.value || ''
  if (!dateFrom || !dateTo || dateFrom > dateTo) {
    const tbody = incomeEl('incomePayoutTable')
    const summary = incomeEl('incomePayoutSummary')
    if (summary) summary.textContent = 'Khoảng ngày không hợp lệ'
    if (tbody) tbody.innerHTML = '<tr><td colspan="9" class="income-detail-empty income-detail-error">Vui lòng chọn ngày bắt đầu và ngày kết thúc hợp lệ.</td></tr>'
    return
  }
  if (btn) {
    btn.disabled = true
    btn.textContent = 'Đang tải...'
  }
  try {
    const qs = new URLSearchParams(incomePayoutQuery(''))
    qs.set('page_no', '1')
    const data = await incomeFetch(`/api/income/shopee/payout-detail?${qs}`)
    renderIncomePayoutRows(data, false)
  } catch (error) {
    incomeState.payoutRows = []
    const tbody = incomeEl('incomePayoutTable')
    if (tbody) tbody.innerHTML = `<tr><td colspan="9" class="income-detail-empty income-detail-error">Không tải được chi tiết chi trả: ${incomeEscape(incomeReadableMessage(error.message))}</td></tr>`
    const summary = incomeEl('incomePayoutSummary')
    if (summary) summary.textContent = 'Lỗi tải chi tiết chi trả'
  } finally {
    if (btn) {
      btn.disabled = false
      btn.textContent = oldText || 'Tải chi tiết chi trả'
    }
  }
}

window.loadIncomeWallet = async function(reset = true) {
  incomeInitWalletDates()
  const btn = incomeEl('incomeWalletLoadBtn')
  const moreBtn = incomeEl('incomeWalletMoreBtn')
  const oldText = btn?.textContent || ''
  const dateFrom = incomeEl('incomeWalletFrom')?.value || ''
  const dateTo = incomeEl('incomeWalletTo')?.value || ''
  if (!dateFrom || !dateTo || dateFrom > dateTo) {
    incomeState.walletRows = []
    incomeState.walletMore = false
    const tbody = incomeEl('incomeWalletTable')
    const summary = incomeEl('incomeWalletSummary')
    if (summary) summary.textContent = 'Khoảng ngày không hợp lệ'
    if (tbody) tbody.innerHTML = '<tr><td colspan="9" class="income-detail-empty income-detail-error">Vui lòng chọn ngày bắt đầu và ngày kết thúc hợp lệ.</td></tr>'
    if (moreBtn) moreBtn.hidden = true
    return
  }
  const nextPage = reset ? 1 : incomeState.walletPageNo + 1
  if (!reset && !incomeState.walletMore) return
  if (btn) {
    btn.disabled = true
    btn.textContent = 'Đang tải...'
  }
  if (moreBtn) moreBtn.disabled = true
  try {
    const data = await incomeFetch(`/api/income/shopee/wallet-transactions?${incomeWalletQuery(nextPage)}`)
    renderIncomeWalletRows(data, !reset)
  } catch (error) {
    incomeState.walletRows = []
    incomeState.walletMore = false
    const tbody = incomeEl('incomeWalletTable')
    if (tbody) tbody.innerHTML = `<tr><td colspan="9" class="income-detail-empty income-detail-error">Không tải được giao dịch ví: ${incomeEscape(incomeReadableMessage(error.message))}</td></tr>`
    const summary = incomeEl('incomeWalletSummary')
    if (summary) summary.textContent = 'Lỗi tải giao dịch ví'
    if (moreBtn) moreBtn.hidden = true
  } finally {
    if (btn) {
      btn.disabled = false
      btn.textContent = oldText || 'Tải giao dịch ví'
    }
    if (moreBtn) moreBtn.disabled = false
  }
}
