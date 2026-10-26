window.loadIncomeLazadaTransactions = async function() {
  incomeInitLazadaDates()
  const btn = incomeEl('incomeLazadaDetailLoadBtn')
  const oldText = btn?.textContent || ''
  if (btn) {
    btn.disabled = true
    btn.textContent = 'Đang tải...'
  }
  try {
    const data = await incomeFetch(`/api/income/lazada/transactions?${incomeLazadaQuery()}`)
    renderIncomeLazadaRows(data, 'detail')
  } catch (error) {
    renderIncomeLazadaRows({ status: 'error', message: error.message, details: [] }, 'detail')
  } finally {
    if (btn) {
      btn.disabled = false
      btn.textContent = oldText || 'Tải giao dịch'
    }
  }
}

window.loadIncomeLazadaAccountTransactions = async function() {
  incomeInitLazadaDates()
  const btn = incomeEl('incomeLazadaAccountLoadBtn')
  const oldText = btn?.textContent || ''
  if (btn) {
    btn.disabled = true
    btn.textContent = 'Đang tải...'
  }
  try {
    const data = await incomeFetch(`/api/income/lazada/account-transactions?${incomeLazadaQuery()}`)
    renderIncomeLazadaRows(data, 'account')
  } catch (error) {
    renderIncomeLazadaRows({ status: 'error', message: error.message, details: [] }, 'account')
  } finally {
    if (btn) {
      btn.disabled = false
      btn.textContent = oldText || 'Tải giao dịch tài khoản'
    }
  }
}

window.loadIncomeLazadaPayoutStatus = async function() {
  incomeInitLazadaDates()
  const btn = incomeEl('incomeLazadaPayoutLoadBtn')
  const oldText = btn?.textContent || ''
  if (btn) {
    btn.disabled = true
    btn.textContent = 'Đang tải...'
  }
  try {
    const data = await incomeFetch(`/api/income/lazada/payout-status?${incomeLazadaQuery()}`)
    renderIncomeLazadaRows(data, 'payout')
  } catch (error) {
    renderIncomeLazadaRows({ status: 'error', message: error.message, payouts: [] }, 'payout')
  } finally {
    if (btn) {
      btn.disabled = false
      btn.textContent = oldText || 'Tải trạng thái chi trả'
    }
  }
}

window.loadIncomeStatement = async function() {
  const btn = incomeEl('incomeStatementLoadBtn')
  const statementId = String(incomeEl('incomeStatementId')?.value || '').trim()
  const tbody = incomeEl('incomeStatementTable')
  const summary = incomeEl('incomeStatementSummary')
  if (!statementId) {
    incomeState.statementRows = []
    if (summary) summary.textContent = 'Thiếu mã sao kê'
    if (tbody) tbody.innerHTML = '<tr><td colspan="7" class="income-detail-empty income-detail-error">Vui lòng nhập mã sao kê trước khi kiểm tra.</td></tr>'
    return
  }
  const oldText = btn?.textContent || ''
  if (btn) {
    btn.disabled = true
    btn.textContent = 'Đang kiểm tra...'
  }
  try {
    const data = await incomeFetch(`/api/income/shopee/statement?${incomeStatementQuery()}`)
    renderIncomeStatementRows(data)
  } catch (error) {
    incomeState.statementRows = []
    if (tbody) tbody.innerHTML = `<tr><td colspan="7" class="income-detail-empty income-detail-error">Không kiểm tra được sao kê: ${incomeEscape(error.message)}</td></tr>`
    if (summary) summary.textContent = 'Lỗi kiểm tra sao kê'
  } finally {
    if (btn) {
      btn.disabled = false
      btn.textContent = oldText || 'Kiểm tra sao kê'
    }
  }
}

window.useIncomeStatementId = function(id, shop = '') {
  const input = incomeEl('incomeStatementId')
  if (!input) return
  input.value = String(id || '').trim()
  incomeSelectShop(shop)
  loadIncomeStatement()
}

window.useIncomeReportId = function(id, shop = '') {
  const input = incomeEl('incomeReportId')
  if (!input) return
  input.value = String(id || '').trim()
  incomeSelectShop(shop)
  loadIncomeReport()
}

window.useIncomePayoutId = function(id) {
  const input = incomeEl('incomeBillingPayoutIds')
  const type = incomeEl('incomeBillingType')
  if (!input) return
  input.value = String(id || '').trim()
  if (type) type.value = '2'
  loadIncomeBilling(true)
}

window.generateIncomeReport = async function() {
  const btn = incomeEl('incomeReportGenerateBtn')
  const tbody = incomeEl('incomeReportTable')
  const summary = incomeEl('incomeReportSummary')
  if (btn) {
    btn.disabled = true
    btn.textContent = 'Đã chuyển S2A'
  }
  incomeState.reportRows = []
  if (summary) summary.textContent = 'Đã chuyển S2A'
  if (tbody) tbody.innerHTML = '<tr><td colspan="6" class="income-detail-empty">Tính năng tạo báo cáo thu nhập qua API sàn đã được chuyển hẳn sang dự án S2A. Vui lòng sử dụng tính năng tra cứu báo cáo lịch sử.</td></tr>'
  if (typeof window.showToast === 'function') {
    window.showToast('Tính năng tạo báo cáo thu nhập đã chuyển sang dự án S2A.', 'info')
  }
}

window.loadIncomeReport = async function() {
  const btn = incomeEl('incomeReportLoadBtn')
  const reportId = String(incomeEl('incomeReportId')?.value || '').trim()
  const tbody = incomeEl('incomeReportCheckTable')
  const summary = incomeEl('incomeReportCheckSummary')
  if (!reportId) {
    incomeState.reportCheckRows = []
    if (summary) summary.textContent = 'Thiếu mã báo cáo'
    if (tbody) tbody.innerHTML = '<tr><td colspan="7" class="income-detail-empty income-detail-error">Vui lòng nhập mã báo cáo trước khi kiểm tra.</td></tr>'
    return
  }
  const oldText = btn?.textContent || ''
  if (btn) {
    btn.disabled = true
    btn.textContent = 'Đang kiểm tra...'
  }
  try {
    const data = await incomeFetch(`/api/income/shopee/report?${incomeReportCheckQuery()}`)
    renderIncomeReportCheckRows(data)
  } catch (error) {
    incomeState.reportCheckRows = []
    if (tbody) tbody.innerHTML = `<tr><td colspan="7" class="income-detail-empty income-detail-error">Không kiểm tra được báo cáo thu nhập: ${incomeEscape(error.message)}</td></tr>`
    if (summary) summary.textContent = 'Lỗi kiểm tra báo cáo'
  } finally {
    if (btn) {
      btn.disabled = false
      btn.textContent = oldText || 'Kiểm tra báo cáo'
    }
  }
}

window.generateIncomeStatement = async function() {
  const btn = incomeEl('incomeStatementGenerateBtn')
  const tbody = incomeEl('incomeStatementGenerateTable')
  const summary = incomeEl('incomeStatementGenerateSummary')
  if (btn) {
    btn.disabled = true
    btn.textContent = 'Đã chuyển S2A'
  }
  incomeState.statementGenerateRows = []
  if (summary) summary.textContent = 'Đã chuyển S2A'
  if (tbody) tbody.innerHTML = '<tr><td colspan="7" class="income-detail-empty">Tính năng tạo sao kê thu nhập qua API sàn đã được chuyển hẳn sang dự án S2A. Vui lòng sử dụng tính năng tra cứu sao kê lịch sử.</td></tr>'
  if (typeof window.showToast === 'function') {
    window.showToast('Tính năng tạo sao kê thu nhập đã chuyển sang dự án S2A.', 'info')
  }
}

window.loadIncomeForShop = function() {
  incomeState.sectionLoaded = {}
  loadIncomeActiveSection(true)
  if (String(incomeEl('incomeReportId')?.value || '').trim()) loadIncomeReport()
  if (String(incomeEl('incomeStatementId')?.value || '').trim()) loadIncomeStatement()
}

window.refreshIncomeAll = function() {
  incomeInitDetailDates()
  incomeInitWalletDates()
  incomeInitPayoutDates()
  incomeInitEscrowDates()
  incomeInitFeeDiscountDates()
  incomeInitLazadaDates()
  incomeInitReportDates()
  incomeInitStatementDates()
  incomeState.sectionLoaded = {}
  loadIncomeActiveSection(true)
}

window.loadIncome = function() {
  bindIncomeSections()
  applyIncomeSectionVisibility()
  incomeInitDetailDates()
  incomeInitWalletDates()
  incomeInitPayoutDates()
  incomeInitEscrowDates()
  incomeInitFeeDiscountDates()
  incomeInitLazadaDates()
  incomeInitReportDates()
  incomeInitStatementDates()
  loadIncomeActiveSection(true)
}
