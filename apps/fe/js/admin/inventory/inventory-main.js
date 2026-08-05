(() => {
  const app = document.getElementById('inventoryApp')
  const title = document.getElementById('inventoryTitle')
  const subtitle = document.getElementById('inventorySubtitle')
  const api = window.SHV_AUTH?.API || window.SHV_API || 'https://huyvan-worker-api.nghiemchihuy.workers.dev'
  const view = new URLSearchParams(location.search).get('view') || 'bulk'
  const state = {
    rows: [],
    preview: null,
    previewRequest: null,
    historyFilter: 'all',
    warning: { limit: 25, offset: 0, query: '', total: 0 }
  }
  const copy = {
    bulk: ['Sửa tồn hàng loạt', 'Chọn điều kiện, xem trước và xác nhận thay đổi kho nội bộ.'],
    history: ['Lịch sử trừ tồn', 'Theo dõi mọi lần điều chỉnh kho và trạng thái đồng bộ.'],
    warning: ['Cảnh báo hết hàng', 'Theo dõi tồn hiện tại và chỉnh ngưỡng cảnh báo từng SKU.']
  }

  function esc(value) {
    return String(value ?? '').replace(/[&<>'"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[char]))
  }

  function number(value) {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : 0
  }

  function format(value) {
    return new Intl.NumberFormat('vi-VN').format(number(value))
  }

  function formatNullable(value) {
    return value === null || value === undefined || value === '' ? '—' : format(value)
  }

  function toast(message, isError = false) {
    const target = document.getElementById('inventoryToast')
    target.textContent = message
    target.className = `inventory-toast is-visible ${isError ? 'is-error' : ''}`
    window.setTimeout(() => { target.className = 'inventory-toast' }, 3500)
  }

  async function request(path, options = {}) {
    const method = String(options.method || 'GET').toUpperCase()
    const separator = path.includes('?') ? '&' : '?'
    const url = method === 'GET' ? `${api}${path}${separator}fresh=${Date.now()}` : `${api}${path}`
    const response = await fetch(url, {
      cache: 'no-store',
      ...options
    })
    const payload = await response.json().catch(() => ({}))
    if (!response.ok || payload.status === 'error') throw new Error(payload.message || 'Không thể tải dữ liệu.')
    return payload
  }

  function modeLabel(mode) {
    return ({ set: 'Đặt tồn mới', add: 'Cộng thêm', subtract: 'Trừ bớt' })[mode] || 'Điều chỉnh'
  }

  function loading() {
    app.innerHTML = '<section class="inventory-state"><strong>Đang tải dữ liệu tồn kho…</strong><span>Vui lòng chờ trong giây lát.</span></section>'
  }

  function empty(message) {
    return `<section class="inventory-state"><strong>${esc(message)}</strong><span>Hãy điều chỉnh bộ lọc hoặc làm mới danh sách.</span></section>`
  }

  function renderBulkDesktop() {
    const rows = state.preview?.rows || []
    return `<section class="inventory-workspace inventory-bulk-workspace">
      <form id="inventoryBulkForm" class="inventory-rule-form">
        <span>Nếu tồn kho</span><select name="operator"><option value="lte">không quá</option><option value="lt">nhỏ hơn</option><option value="eq">bằng</option><option value="gte">ít nhất</option><option value="gt">lớn hơn</option></select>
        <input name="conditionValue" type="number" min="0" value="0" aria-label="Ngưỡng tồn kho"><span>thì</span>
        <select name="mode"><option value="set">đặt tồn mới là</option><option value="add">cộng thêm</option><option value="subtract">trừ bớt</option></select>
        <input name="amount" type="number" min="0" value="0" aria-label="Số lượng điều chỉnh"><span>sản phẩm.</span>
        <button class="inventory-btn inventory-btn-primary" type="submit">Xem trước</button>
      </form>
      ${previewPanel(rows)}
    </section>`
  }

  function renderBulkTablet() {
    return `<section class="inventory-workspace inventory-bulk-workspace inventory-tablet-layout">
      <form id="inventoryBulkForm" class="inventory-rule-form"><label>Tồn kho <select name="operator"><option value="lte">không quá</option><option value="gte">ít nhất</option></select><input name="conditionValue" type="number" min="0" value="0"></label><label>Thay đổi <select name="mode"><option value="set">Đặt mới</option><option value="add">Cộng</option><option value="subtract">Trừ</option></select><input name="amount" type="number" min="0" value="0"></label><button class="inventory-btn inventory-btn-primary" type="submit">Xem trước</button></form>${previewPanel(state.preview?.rows || [])}</section>`
  }

  function renderBulkMobile() {
    return `<section class="inventory-workspace inventory-bulk-workspace inventory-mobile-layout"><form id="inventoryBulkForm" class="inventory-mobile-form"><label>Chọn sản phẩm có tồn kho<select name="operator"><option value="lte">Không quá</option><option value="gte">Ít nhất</option></select><input name="conditionValue" type="number" min="0" value="0"></label><label>Thay đổi tồn kho<select name="mode"><option value="set">Đặt mới</option><option value="add">Cộng thêm</option><option value="subtract">Trừ bớt</option></select><input name="amount" type="number" min="0" value="0"></label><button class="inventory-btn inventory-btn-primary" type="submit">Xem trước thay đổi</button></form>${previewPanel(state.preview?.rows || [])}</section>`
  }

  function previewPanel(rows) {
    if (!state.preview) return empty('Chưa có thay đổi nào để xem trước.')
    if (!rows.length) return empty('Không có SKU nào phù hợp với điều kiện này.')
    const items = rows.map(row => `<tr><td>${esc(row.product_name || row.sku)}<small>${esc(row.sku)}</small></td><td>${format(row.stock_before)}</td><td class="inventory-number ${row.delta < 0 ? 'is-negative' : 'is-positive'}">${row.delta > 0 ? '+' : ''}${format(row.delta)}</td><td>${format(row.stock_after)}</td></tr>`).join('')
    return `<section class="inventory-preview"><div class="inventory-preview-head"><div><strong>${state.preview.selected_count} SKU sẽ ${esc(modeLabel(state.preview.mode).toLowerCase())}</strong><span>Chỉ thay đổi kho nội bộ; chưa gửi lên sàn.</span></div><button id="inventoryConfirm" class="inventory-btn inventory-btn-warning" type="button">Xác nhận áp dụng</button></div><div class="inventory-table-wrap"><table class="inventory-table"><thead><tr><th>Sản phẩm</th><th>Tồn hiện tại</th><th>Thay đổi</th><th>Tồn sau</th></tr></thead><tbody>${items}</tbody></table></div></section>`
  }

  function renderHistory() {
    const controls = `<div class="inventory-tabs"><button data-filter="all" class="inventory-tab ${state.historyFilter === 'all' ? 'is-active' : ''}">Tất cả</button><button data-filter="sync_failed" class="inventory-tab ${state.historyFilter === 'sync_failed' ? 'is-active' : ''}">Đồng bộ chưa thành công</button></div>`
    if (!state.rows.length) return `<section class="inventory-workspace">${controls}${empty('Chưa có lần điều chỉnh tồn kho nào.')}</section>`
    const items = state.rows.map(row => `<tr><td data-label="Sản phẩm">${esc(row.product_name || row.sku)}<small>${esc(row.sku)}${row.order_id ? ` · Đơn ${esc(row.order_id)}` : ''}</small></td><td data-label="Biến động" class="inventory-number ${number(row.delta) < 0 ? 'is-negative' : 'is-positive'}">${number(row.delta) > 0 ? '+' : ''}${format(row.delta)}</td><td data-label="Tồn sau" class="inventory-number">${formatNullable(row.stock_after)}</td><td data-label="Trạng thái"><span class="inventory-badge ${row.sync_result === 'failed' ? 'is-danger' : 'is-muted'}">${esc(row.display_status || 'Đã ghi nhận')}</span></td><td data-label="Lý do">${esc(row.display_reason || 'Điều chỉnh tồn kho')}</td><td data-label="Thời gian">${esc(row.created_at || '')}</td></tr>`).join('')
    return `<section class="inventory-workspace">${controls}<div class="inventory-table-wrap"><table class="inventory-table"><thead><tr><th>Sản phẩm</th><th>Biến động</th><th>Tồn sau</th><th>Trạng thái</th><th>Lý do</th><th>Thời gian</th></tr></thead><tbody>${items}</tbody></table></div></section>`
  }

  function warningLevel(row) {
    return number(row.internal_stock) <= 0
      ? ['Hết hàng', 'is-danger']
      : ['Sắp hết', 'is-warning']
  }

  function warningControls() {
    return `<form id="inventoryWarningSearch" class="inventory-warning-controls">
      <label>Tìm sản phẩm hoặc SKU<input name="query" type="search" value="${esc(state.warning.query)}" placeholder="Nhập tên hoặc SKU"></label>
      <button class="inventory-btn inventory-btn-secondary" type="submit">Tìm</button>
      <button class="inventory-btn inventory-btn-secondary" id="inventoryWarningRefresh" type="button">Làm mới</button>
      <span class="inventory-result-count">${format(state.warning.total)} SKU cần chú ý</span>
    </form>`
  }

  function warningPagination() {
    const { limit, offset, total } = state.warning
    if (total <= limit) return ''
    const from = offset + 1
    const to = Math.min(offset + limit, total)
    return `<nav class="inventory-pagination" aria-label="Phân trang cảnh báo tồn kho"><span>${from}–${to} / ${total}</span><div><button class="inventory-btn inventory-btn-secondary" type="button" data-warning-offset="${Math.max(offset - limit, 0)}" ${offset === 0 ? 'disabled' : ''}>Trước</button><button class="inventory-btn inventory-btn-secondary" type="button" data-warning-offset="${offset + limit}" ${offset + limit >= total ? 'disabled' : ''}>Sau</button></div></nav>`
  }

  function warningDesktopTable(rows) {
    const items = rows.map(row => {
      const [label, className] = warningLevel(row)
      return `<tr><td>${esc(row.product_name || row.sku)}<small>${esc(row.sku)}</small></td><td class="inventory-number ${className === 'is-danger' ? 'is-negative' : ''}">${format(row.internal_stock)}</td><td class="inventory-number">${format(row.min_stock)}</td><td><span class="inventory-badge ${className}">${label}</span></td><td><label class="inventory-threshold-field"><span>Ngưỡng</span><input data-sku="${esc(row.sku)}" class="inventory-threshold" type="number" min="0" value="${number(row.min_stock)}"></label></td><td><button class="inventory-btn inventory-btn-secondary" data-save-threshold="${esc(row.sku)}">Lưu ngưỡng</button></td></tr>`
    }).join('')
    return `<div class="inventory-warning-table-wrap"><table class="inventory-table inventory-warning-table"><thead><tr><th>Sản phẩm</th><th>Tồn hiện tại</th><th>Ngưỡng</th><th>Mức độ</th><th>Chỉnh ngưỡng</th><th></th></tr></thead><tbody>${items}</tbody></table></div>`
  }

  function warningMobileCards(rows) {
    return `<div class="inventory-warning-cards">${rows.map(row => {
      const [label, className] = warningLevel(row)
      return `<article class="inventory-warning-card"><div class="inventory-warning-card-head"><div><strong>${esc(row.product_name || row.sku)}</strong><small>${esc(row.sku)}</small></div><span class="inventory-badge ${className}">${label}</span></div><dl><div><dt>Tồn hiện tại</dt><dd class="${className === 'is-danger' ? 'is-negative' : ''}">${format(row.internal_stock)}</dd></div><div><dt>Ngưỡng cảnh báo</dt><dd>${format(row.min_stock)}</dd></div></dl><label>Điều chỉnh ngưỡng<input data-sku="${esc(row.sku)}" class="inventory-threshold" type="number" min="0" value="${number(row.min_stock)}"></label><button class="inventory-btn inventory-btn-secondary" data-save-threshold="${esc(row.sku)}">Lưu ngưỡng</button></article>`
    }).join('')}</div>`
  }

  function renderWarning() {
    const content = state.rows.length
      ? `${warningDesktopTable(state.rows)}${warningMobileCards(state.rows)}${warningPagination()}`
      : empty('Chưa có SKU nào chạm ngưỡng cảnh báo tồn kho.')
    return `<section class="inventory-workspace inventory-warning-workspace">${warningControls()}${content}</section>`
  }

  function render() {
    ;[title.textContent, subtitle.textContent] = copy[view] || copy.bulk
    if (view === 'history') app.innerHTML = renderHistory()
    else if (view === 'warning') app.innerHTML = renderWarning()
    else if (matchMedia('(max-width: 600px)').matches) app.innerHTML = renderBulkMobile()
    else if (matchMedia('(max-width: 1023px)').matches) app.innerHTML = renderBulkTablet()
    else app.innerHTML = renderBulkDesktop()
  }

  async function load(options = {}) {
    loading()
    try {
      if (view === 'history') {
        state.historyFilter = options.filter || state.historyFilter
        state.rows = (await request(`/api/inventory/adjustments?filter=${state.historyFilter}`)).rows || []
      } else if (view === 'warning') {
        state.warning.query = options.query ?? state.warning.query
        state.warning.offset = Number.isFinite(Number(options.offset)) ? Number(options.offset) : state.warning.offset
        const query = new URLSearchParams({ limit: String(state.warning.limit), offset: String(state.warning.offset) })
        if (state.warning.query) query.set('q', state.warning.query)
        const payload = await request(`/api/inventory/low-stock?${query}`)
        state.rows = payload.rows || []
        state.warning.total = number(payload.total)
        if (state.warning.offset >= state.warning.total && state.warning.total > 0) {
          state.warning.offset = Math.max(0, state.warning.total - state.warning.limit)
          return load({ offset: state.warning.offset })
        }
      }
      render()
    } catch (error) {
      app.innerHTML = `<section class="inventory-state is-error"><strong>Chưa thể tải dữ liệu tồn kho.</strong><button class="inventory-btn inventory-btn-secondary" id="inventoryRetry">Thử lại</button></section>`
      toast(error.message, true)
    }
  }

  document.addEventListener('submit', async event => {
    if (event.target.id === 'inventoryWarningSearch') {
      event.preventDefault()
      const data = new FormData(event.target)
      return load({ query: String(data.get('query') || '').trim(), offset: 0 })
    }
    if (event.target.id !== 'inventoryBulkForm') return
    event.preventDefault()
    const data = new FormData(event.target)
    const button = event.target.querySelector('button[type="submit"]')
    button.disabled = true; button.textContent = 'Đang xem trước…'
    try {
      state.previewRequest = { condition: { field: 'internal_stock', operator: data.get('operator'), value: data.get('conditionValue') }, mode: data.get('mode'), amount: data.get('amount') }
      state.preview = await request('/api/inventory/bulk-adjust/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(state.previewRequest) })
      render()
    } catch (error) { toast(error.message, true); button.disabled = false; button.textContent = 'Xem trước' }
  })

  document.addEventListener('click', async event => {
    const target = event.target
    if (target.id === 'inventoryRetry') return load()
    if (target.id === 'inventoryWarningRefresh') return load({ offset: 0 })
    if (target.dataset.filter) return load({ filter: target.dataset.filter })
    if (target.dataset.warningOffset !== undefined) return load({ offset: Number(target.dataset.warningOffset) })
    if (target.id === 'inventoryConfirm' && state.preview) {
      target.disabled = true; target.textContent = 'Đang áp dụng…'
      try {
        await request('/api/inventory/bulk-adjust/confirm', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...state.previewRequest, reason: 'Điều chỉnh từ màn hình hàng loạt' }) })
        state.preview = null; state.previewRequest = null; toast('Đã áp dụng thay đổi vào kho nội bộ.'); render()
      } catch (error) { toast(error.message, true); target.disabled = false; target.textContent = 'Xác nhận áp dụng' }
    }
    const sku = target.dataset.saveThreshold
    if (sku) {
      const input = app.querySelector(`.inventory-threshold[data-sku="${CSS.escape(sku)}"]`)
      target.disabled = true; target.textContent = 'Đang lưu…'
      try { await request('/api/inventory/low-stock-threshold', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sku, min_stock: input.value }) }); toast('Đã lưu ngưỡng cảnh báo.'); await load() } catch (error) { toast(error.message, true); target.disabled = false; target.textContent = 'Lưu ngưỡng' }
    }
  })

  addEventListener('resize', () => { if (view === 'bulk') render() })
  load()
})()
