const REPORT_TYPE_LABELS = {
  income: 'Doanh thu',
  expense: 'Chi phí',
  orders: 'Đơn hàng',
  'phi-dau-thau': 'Quảng cáo'
}

function reportEscapeHtml(value) {
  if (typeof escapeHtml === 'function') return escapeHtml(value)
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function reportToast(message, type = 'info') {
  if (typeof showToast === 'function') {
    showToast(message, type)
  }
}

async function reportConfirm(message, title = 'Xác nhận') {
  if (typeof window.reportConfirmAction === 'function') {
    return window.reportConfirmAction({ title, message, danger: true })
  }
  return window.confirm(message)
}

function reportFmtMoney(value) {
  const amount = Number(value || 0)
  if (!amount) return '0đ'
  return `${Math.round(amount).toLocaleString('vi-VN')}đ`
}

function reportFmtBytes(value) {
  const bytes = Number(value || 0)
  if (!bytes) return '—'
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${Math.max(1, Math.round(bytes / 1024)).toLocaleString('vi-VN')} KB`
}

function reportFmtDateTime(value) {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })
}

function reportTypeLabel(value) {
  return REPORT_TYPE_LABELS[String(value || '').trim()] || String(value || 'Khác')
}

function reportFileUrl(row) {
  if (row?.id) return `${API}/api/report-file?id=${encodeURIComponent(row.id)}`
  return `${API}/api/report-file?key=${encodeURIComponent(row?.storage_key || row?.r2_key || '')}`
}

function reportMoneySummary(row) {
  const type = String(row.report_type || '')
  if (type === 'orders') return 'File đơn hàng dùng để nhập OMS, không tính doanh thu.'
  if (type === 'expense') return `Chi phí sàn ${reportFmtMoney(row.fee_total || row.total_payout)} · Thuế ${reportFmtMoney(row.tax_total)}`
  if (type === 'phi-dau-thau') return `Chi phí quảng cáo ${reportFmtMoney(row.fee_ads || row.fee_total)} · Thuế ${reportFmtMoney(row.tax_total)}`
  return `Doanh thu ${reportFmtMoney(row.gross_revenue)} · Về túi ${reportFmtMoney(row.total_payout)}`
}

function reportOwnerLabel(row) {
  const owner = String(row?.account_owner_name || '').trim()
  return owner ? `Người đứng tên: ${owner}` : 'Chưa có tên người đứng'
}

function reportSummaryCards(rows = []) {
  const totalFiles = rows.length
  const totalBytes = rows.reduce((sum, row) => sum + Number(row.file_size_bytes || 0), 0)
  const totalIncome = rows
    .filter(row => row.report_type === 'income')
    .reduce((sum, row) => sum + Number(row.total_payout || 0), 0)
  const shopeeRows = rows.filter(row => row.platform === 'shopee').length
  const ownerCount = new Set(rows.map(row => String(row.account_owner_name || '').trim()).filter(Boolean)).size

  return [
    {
      label: 'Số file đang thấy',
      value: totalFiles.toLocaleString('vi-VN'),
      note: shopeeRows ? `${shopeeRows.toLocaleString('vi-VN')} file Shopee trong bộ lọc hiện tại` : 'Đã áp dụng bộ lọc hiện tại'
    },
    {
      label: 'Dung lượng file',
      value: reportFmtBytes(totalBytes),
      note: 'Tính theo file đang hiển thị'
    },
    {
      label: 'Tổng về túi',
      value: reportFmtMoney(totalIncome),
      note: 'Chỉ cộng các file doanh thu trong bộ lọc'
    },
    {
      label: 'Người đứng tên',
      value: ownerCount.toLocaleString('vi-VN'),
      note: ownerCount ? 'Theo tên chủ tài khoản đã đọc từ file' : 'Chưa có dữ liệu người đứng tên'
    }
  ]
}

function renderHistorySummary(rows = []) {
  const element = document.getElementById('historySummary')
  if (!element) return
  const cards = reportSummaryCards(rows)
  element.innerHTML = cards.map(card => `
    <article class="report-summary-card">
      <small>${reportEscapeHtml(card.label)}</small>
      <strong>${reportEscapeHtml(card.value)}</strong>
      <span>${reportEscapeHtml(card.note)}</span>
    </article>
  `).join('')
}

function selectedReportCheckboxes() {
  return [...document.querySelectorAll('.report-cb:checked')]
}

function updateSelectedCount() {
  const checked = selectedReportCheckboxes().length
  const total = document.querySelectorAll('.report-cb').length
  const element = document.getElementById('selectedCount')
  if (element) {
    element.textContent = checked ? `Đã chọn ${checked}/${total} file` : 'Chưa chọn file nào'
  }
  const checkAll = document.getElementById('checkAll')
  if (checkAll) checkAll.indeterminate = checked > 0 && checked < total
}

function toggleAllReports(checked) {
  document.querySelectorAll('.report-cb').forEach(cb => {
    cb.checked = checked
  })
  updateSelectedCount()
}

function currentReportFilters() {
  return {
    month: document.getElementById('filterMonth')?.value || '',
    platform: document.getElementById('filterPlatform')?.value || '',
    shop: document.getElementById('filterShop')?.value || '',
    type: document.getElementById('filterType')?.value || '',
    accountOwner: document.getElementById('filterOwner')?.value || ''
  }
}

function resetReportFilters() {
  const platform = document.getElementById('filterPlatform')
  const shop = document.getElementById('filterShop')
  const owner = document.getElementById('filterOwner')
  const month = document.getElementById('filterMonth')
  const type = document.getElementById('filterType')
  if (platform) platform.value = ''
  if (shop) shop.value = ''
  if (owner) owner.value = ''
  if (month) month.value = ''
  if (type) type.value = ''
  if (typeof setActivePlatformButtons === 'function') setActivePlatformButtons('history', 'all')
  if (typeof refreshHistoryShopSelect === 'function') refreshHistoryShopSelect()
  loadHistory()
}

async function onFilterPlatformChange() {
  const platform = document.getElementById('filterPlatform')?.value || ''
  if (typeof setActivePlatformButtons === 'function') {
    setActivePlatformButtons('history', platform || 'all')
  }
  if (typeof refreshHistoryShopSelect === 'function') {
    refreshHistoryShopSelect()
  }
  loadHistory()
}

function refreshOwnerFilterOptions(rows = [], currentOwner = '') {
  const select = document.getElementById('filterOwner')
  if (!select) return
  const owners = [...new Set(rows.map(row => String(row.account_owner_name || '').trim()).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, 'vi'))
  const current = currentOwner || select.value || ''
  select.innerHTML = '<option value="">Tất cả người đứng tên</option>'
    + owners.map(owner => `<option value="${reportEscapeHtml(owner)}" ${owner === current ? 'selected' : ''}>${reportEscapeHtml(owner)}</option>`).join('')
  if (current && !owners.includes(current)) {
    select.innerHTML += `<option value="${reportEscapeHtml(current)}" selected>${reportEscapeHtml(current)}</option>`
  }
}

function renderHistoryRows(rows = []) {
  const element = document.getElementById('historyList')
  if (!element) return

  if (!rows.length) {
    element.innerHTML = '<div class="report-history-empty">Chưa có báo cáo nào trong bộ lọc này.</div>'
    renderHistorySummary([])
    updateSelectedCount()
    return
  }

  renderHistorySummary(rows)
  element.innerHTML = `
    <div class="report-history-head">
      <label><input type="checkbox" id="checkAll" onchange="toggleAllReports(this.checked)"></label>
      <span>Sàn</span>
      <span>Shop</span>
      <span>Tháng</span>
      <span>Loại</span>
      <span>Tên file / nội dung</span>
      <span class="report-history-number">Dung lượng</span>
      <span>Ngày lưu</span>
      <span class="report-history-number">Thao tác</span>
    </div>
    ${rows.map(row => `
      <article class="report-history-row">
        <div class="report-history-check">
          <input
            type="checkbox"
            class="report-cb"
            value="${reportEscapeHtml(row.id)}"
            data-file="${reportEscapeHtml(row.file_name || '')}"
            onchange="updateSelectedCount()"
          >
        </div>
        <div class="report-history-cell">
          <span class="report-chip report-chip--${reportEscapeHtml(row.platform)}">${reportEscapeHtml(String(row.platform || '').toUpperCase())}</span>
        </div>
        <div class="report-history-cell report-history-meta">
          <strong>${reportEscapeHtml(row.shop || 'Chưa gắn shop')}</strong>
          <small>${reportEscapeHtml(reportOwnerLabel(row))}</small>
        </div>
        <div class="report-history-cell report-history-meta">${reportEscapeHtml(row.report_month || '—')}</div>
        <div class="report-history-cell">
          <span class="report-chip report-chip--${reportEscapeHtml(row.report_type)}">${reportEscapeHtml(reportTypeLabel(row.report_type))}</span>
        </div>
        <div class="report-history-main">
          <strong>${reportEscapeHtml(row.file_name || 'Không có tên file')}</strong>
          <small>${reportEscapeHtml(reportMoneySummary(row))}</small>
        </div>
        <div class="report-history-cell report-history-number">
          <strong>${reportEscapeHtml(reportFmtBytes(row.file_size_bytes))}</strong>
        </div>
        <div class="report-history-cell report-history-meta">
          <strong>${reportEscapeHtml(reportFmtDateTime(row.storage_uploaded_at))}</strong>
          <small>${reportEscapeHtml(row.id ? `Mã #${row.id}` : '')}</small>
        </div>
        <div class="report-history-actions">
          <a class="report-history-link" href="${reportEscapeHtml(reportFileUrl(row))}" target="_blank" rel="noopener">Mở</a>
          <a class="report-history-link" href="${reportEscapeHtml(reportFileUrl(row))}" download="${reportEscapeHtml(row.file_name || '')}">Tải</a>
          ${row.platform === 'tiktok' && row.report_type === 'income'
            ? `<button type="button" class="report-history-btn" onclick='exportPDF(${JSON.stringify(row)})'>PDF</button>`
            : ''}
          <button type="button" class="report-history-btn report-history-btn--danger" onclick="deleteReport(${Number(row.id || 0)})">Xóa</button>
        </div>
      </article>
    `).join('')}
  `
  updateSelectedCount()
}

async function loadHistory() {
  const filters = currentReportFilters()
  const params = new URLSearchParams()
  if (filters.platform) params.set('platform', filters.platform)
  if (filters.shop) params.set('shop', filters.shop)
  if (filters.month) params.set('month', filters.month)
  if (filters.type) params.set('type', filters.type)
  if (filters.accountOwner) params.set('account_owner', filters.accountOwner)

  const element = document.getElementById('historyList')
  if (element) {
    element.innerHTML = '<div class="report-history-empty">Đang tải danh sách báo cáo...</div>'
  }

  try {
    const rows = await fetch(`${API}/api/reports${params.toString() ? `?${params.toString()}` : ''}`).then(response => response.json())
    refreshOwnerFilterOptions(rows, filters.accountOwner)
    const months = [...new Set(rows.map(row => row.report_month).filter(Boolean))].sort().reverse()
    const monthSelect = document.getElementById('filterMonth')
    if (monthSelect) {
      const currentMonth = filters.month
      monthSelect.innerHTML = '<option value="">Tất cả tháng</option>'
        + months.map(month => `<option value="${reportEscapeHtml(month)}" ${month === currentMonth ? 'selected' : ''}>${reportEscapeHtml(month)}</option>`).join('')
    }
    renderHistoryRows(rows)
    if (typeof window.renderReportStatusFromRows === 'function') {
      window.renderReportStatusFromRows(rows)
    }
  } catch (error) {
    if (element) {
      element.innerHTML = '<div class="report-history-empty">Không tải được danh sách báo cáo. Hãy thử lại.</div>'
    }
    renderHistorySummary([])
    if (typeof window.renderReportStatusFromRows === 'function') {
      window.renderReportStatusFromRows([], { error: error.message || 'Không tải được danh sách báo cáo.' })
    }
    reportToast(`Không tải được danh sách báo cáo: ${error.message}`, 'error')
  }
}

async function deleteReport(id) {
  if (!id) return
  const approved = await reportConfirm('Bạn có chắc muốn xóa báo cáo này không?', 'Xóa báo cáo')
  if (!approved) return

  try {
    const response = await fetch(`${API}/api/reports/${id}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    })
    const data = await response.json()
    if (data.status === 'ok') {
      reportToast('Đã xóa báo cáo')
      loadHistory()
      return
    }
    reportToast(`Không xóa được báo cáo: ${data.error || 'unknown'}`, 'error')
  } catch (error) {
    reportToast(`Không xóa được báo cáo: ${error.message}`, 'error')
  }
}

async function bulkDelete() {
  const checked = selectedReportCheckboxes()
  if (!checked.length) {
    reportToast('Bạn chưa chọn file nào.', 'error')
    return
  }
  const approved = await reportConfirm(`Bạn có chắc muốn xóa ${checked.length} báo cáo đã chọn không?`, 'Xóa nhiều báo cáo')
  if (!approved) return

  let success = 0
  for (const checkbox of checked) {
    try {
      const response = await fetch(`${API}/api/reports/${checkbox.value}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({})
      })
      const data = await response.json()
      if (data.status === 'ok') success += 1
    } catch {}
  }
  reportToast(`Đã xóa ${success}/${checked.length} báo cáo`)
  loadHistory()
}

async function bulkDownload() {
  const checked = selectedReportCheckboxes()
  if (!checked.length) {
    reportToast('Bạn chưa chọn file nào.', 'error')
    return
  }
  reportToast(`Đang mở ${checked.length} file để tải...`)
  for (const checkbox of checked) {
    const url = `${API}/api/report-file?id=${encodeURIComponent(checkbox.value)}`
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = checkbox.dataset.file || ''
    anchor.target = '_blank'
    document.body.appendChild(anchor)
    anchor.click()
    document.body.removeChild(anchor)
    await new Promise(resolve => setTimeout(resolve, 350))
  }
}

window.toggleAllReports = toggleAllReports
window.updateSelectedCount = updateSelectedCount
window.bulkDelete = bulkDelete
window.bulkDownload = bulkDownload
window.deleteReport = deleteReport
window.loadHistory = loadHistory
window.onFilterPlatformChange = onFilterPlatformChange
window.resetReportFilters = resetReportFilters

loadHistory()
