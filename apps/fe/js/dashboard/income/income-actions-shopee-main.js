function renderIncomeSource(data = {}) {
  const box = incomeEl('incomeSourceNotice')
  if (!box) return
  const operatorNote = incomeOperatorText(
    data.note,
    'Đây là số dư hiện tại, không phải lịch sử từng ngày. Mục nào thiếu quyền hoặc chưa có dữ liệu sẽ hiển thị trạng thái rõ ràng, không tạo số ước tính.'
  )
  box.innerHTML = `
    <div class="income-source-line ${data.ok_count ? 'ok' : 'empty'}">
      <b>${data.ok_count ? 'Đang dùng dữ liệu thanh toán đã đồng bộ từ sàn' : 'Chưa lấy được dữ liệu thanh toán từ sàn'}</b>
      <span><b>Số dư hiện tại:</b> tiền chờ đơn hoàn tất, tiền chờ giải ngân và tiền đã ghi nhận.</span>
      <span><b>Chi tiết thu nhập:</b> dùng để đối soát từng đơn, phí, voucher, giảm giá và dòng tiền ví shop.</span>
      <span><b>File báo cáo/sao kê:</b> chỉ tạo hoặc kiểm tra khi cần lưu hồ sơ đối soát.</span>
      <span>${incomeEscape(operatorNote)}</span>
      <span class="income-source-missing"><b>Không đưa vào doanh thu:</b> các nguồn không đại diện cho số dư người bán chỉ được ghi chú, không đưa vào báo cáo tài chính.</span>
    </div>
  `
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
