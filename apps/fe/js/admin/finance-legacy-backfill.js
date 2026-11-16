/* Finance legacy maintenance UI — admin-only by real /auth/me check plus server enforcement.
   Never scan or write automatically. Do not persist receipts or credentials. */
(function financeLegacyBackfillPage() {
  'use strict'

  const ROUTES = Object.freeze({
    preview: '/api/finance/legacy-fee-backfill/preview',
    apply: '/api/finance/legacy-fee-backfill'
  })
  const MAX_CURSOR_LENGTH = 240
  const REQUEST_TIMEOUT_MS = 16000
  const messages = Object.freeze({
    denied: 'Trang này chỉ dành cho tài khoản quản trị viên đã đăng nhập. Vui lòng đăng nhập lại bằng đúng tài khoản quản trị.',
    unavailable: 'Chưa kết nối được máy chủ. Vui lòng kiểm tra mạng rồi thử lại.',
    loading: 'Đang kiểm tra trang phí lịch sử. Dữ liệu đang được đọc, chưa có thay đổi nào.',
    blocked: 'Phát hiện dữ liệu không khớp. Hệ thống đã khóa thao tác ghi của trang này để bảo vệ chủ sở hữu đơn hàng.',
    empty: 'Không có bản ghi cần kiểm tra trong trang này.',
    noChange: 'Trang này đã được bảo vệ hoặc không có khoản phí nào cần đánh dấu thêm.',
    ready: 'Đã xem trước thành công. Kiểm tra kỹ số bản ghi rồi xác nhận nếu cần ghi.',
    disabled: 'Máy chủ chưa bật quyền ghi. Bạn vẫn có thể tiếp tục xem trước; không thay đổi dữ liệu nào.',
    stale: 'Dữ liệu xem trước đã thay đổi. Hãy bấm Xem trước lại trước khi ghi.',
    quota: 'Tác vụ bảo trì đang tạm dừng để bảo vệ hạn mức D1. Không tự động thử lại.',
    success: 'Đã ghi dấu đối soát hợp lệ. Hãy xem trước lại trước khi thực hiện lượt tiếp theo.',
    unexpected: 'Không thể hoàn tất thao tác. Vui lòng thử lại sau; dữ liệu chưa được xác nhận thay đổi.'
  })

  const names = {
    limit: 'financeLegacyLimit',
    form: 'financeLegacyPreviewForm',
    preview: 'financeLegacyPreviewButton',
    start: 'financeLegacyStartOver',
    next: 'financeLegacyNext',
    pageLabel: 'financeLegacyPageLabel',
    results: 'financeLegacyResults',
    scanned: 'financeLegacyScanned',
    planned: 'financeLegacyPlanned',
    unresolved: 'financeLegacyUnresolved',
    protected: 'financeLegacyProtected',
    note: 'financeLegacyResultNote',
    conflict: 'financeLegacyConflict',
    confirm: 'financeLegacyConfirm',
    apply: 'financeLegacyApplyButton',
    message: 'financeLegacyMessage',
    login: 'financeLegacyLoginLink'
  }

  const ui = {}
  const state = {
    authorized: false, busy: false, cursor: '', page: 1, preview: null
  }

  function byName(name) { return ui[name] }
  function setText(node, text) { if (node) node.textContent = String(text) }
  function setMessage(text, kind = 'idle') {
    if (!ui.message) return
    setText(ui.message, text)
    ui.message.dataset.state = kind
  }
  function showLoginLink() {
    const login = ui.login
    if (!login) return
    const link = new URL('login.html', window.location.href)
    link.searchParams.set('next', window.location.href)
    login.href = link.href
    login.hidden = false
  }
  function validCount(value) {
    return Number.isSafeInteger(value) && value >= 0 ? value : null
  }
  function formatNumber(value) {
    return new Intl.NumberFormat('vi-VN').format(value)
  }
  function safeLimit() {
    const n = Number(ui.limit?.value)
    return [10, 25, 50].includes(n) ? n : 25
  }
  function canWrite() {
    return state.authorized && !state.busy && state.preview?.status === 'PASS' &&
      (validCount(state.preview.counts?.planned) ?? 0) > 0 && ui.confirm?.checked === true
  }
  function updateControls() {
    const enabled = state.authorized && !state.busy
    ui.limit.disabled = !enabled
    ui.preview.disabled = !enabled
    ui.start.disabled = !enabled || (state.cursor === '' && state.page === 1)
    ui.next.disabled = !enabled || !state.preview || state.preview.status !== 'PASS' ||
      !state.preview.hasMore
    const eligible = enabled && state.preview?.status === 'PASS' &&
      (validCount(state.preview.counts?.planned) ?? 0) > 0
    ui.confirm.disabled = !eligible
    if (!eligible) ui.confirm.checked = false
    ui.apply.disabled = !canWrite()
  }
  function invalidatePreview({ clearResults = false } = {}) {
    state.preview = null
    ui.confirm.checked = false
    ui.conflict.hidden = true
    if (clearResults) ui.results.hidden = true
    updateControls()
  }
  function renderPreview(preview) {
    const counts = preview.counts
    ui.results.hidden = false
    setText(ui.scanned, formatNumber(counts.scanned))
    setText(ui.planned, formatNumber(counts.planned))
    setText(ui.unresolved, formatNumber(counts.unresolved))
    setText(ui.protected, formatNumber(counts.alreadyProtected))
    setText(ui.pageLabel, 'Trang ' + formatNumber(state.page) +
      (preview.hasMore ? ' · Còn trang tiếp theo' : ' · Trang cuối'))
    ui.conflict.hidden = preview.status !== 'BLOCKED'
    if (preview.status === 'BLOCKED') {
      setText(ui.note, 'Cần kiểm tra lại dữ liệu gốc trước khi tiếp tục.')
    } else if (counts.scanned === 0) {
      setText(ui.note, messages.empty)
    } else if (counts.planned === 0) {
      setText(ui.note, messages.noChange)
    } else {
      setText(ui.note, 'Có ' + formatNumber(counts.planned) +
        ' bản ghi cần đánh dấu. Việc đánh dấu không tự chạy Finance rebuild.')
    }
    updateControls()
  }

  function apiUrl(path) {
    const origin = window.SHV_AUTH?.API
    if (typeof origin !== 'string' || !origin.trim()) {
      throw new Error('API_UNCONFIGURED')
    }
    const base = new URL(origin)
    if (!['https:', 'http:'].includes(base.protocol)) {
      throw new Error('API_PROTOCOL_INVALID')
    }
    return new URL(path, base)
  }
  async function request(action, payload) {
    const token = window.SHV_AUTH?.getToken?.()
    if (!token || !state.authorized) throw { status: 401 }
    const url = apiUrl(ROUTES[action])
    const init = {
      method: action === 'preview' ? 'GET' : 'POST',
      headers: { Authorization: 'Bearer ' + token },
      cache: 'no-store',
      credentials: 'omit'
    }
    if (action === 'preview') {
      if (payload.cursor) url.searchParams.set('afterOrderId', payload.cursor)
      url.searchParams.set('limit', String(payload.limit))
    } else {
      init.headers['Content-Type'] = 'application/json'
      init.body = JSON.stringify(payload)
    }
    const controller = new AbortController()
    const timeout = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
    try {
      const response = await window.fetch(url.href, { ...init, signal: controller.signal })
      const data = await response.json().catch(() => ({}))
      if (action === 'preview' && response.status === 409 &&
          data?.status === 'BLOCKED') return data
      if (!response.ok || data?.ok === false) {
        throw { status: response.status, error: data?.error }
      }
      return data
    } finally {
      window.clearTimeout(timeout)
    }
  }
  function describeError(error, action) {
    if (error?.status === 401 || error?.status === 403 && action === 'preview') {
      return [messages.denied, 'error']
    }
    if (error?.status === 429 || error?.status === 507) return [messages.quota, 'warning']
    if (error?.status === 403 && error?.error === 'apply_disabled') {
      return [messages.disabled, 'warning']
    }
    if (error?.status === 409) return [messages.stale, 'warning']
    return [error?.name === 'AbortError' ? messages.unavailable : messages.unexpected, 'error']
  }
  function validatePreview(data, requestedCursor, limit) {
    const counts = data?.counts
    if (!data || !['PASS', 'BLOCKED'].includes(data.status) || !counts ||
        typeof data.cursor !== 'string' || data.cursor !== requestedCursor ||
        typeof data.nextCursor !== 'string' ||
        data.nextCursor.length > MAX_CURSOR_LENGTH ||
        typeof data.hasMore !== 'boolean') {
      throw new Error('UNEXPECTED_PREVIEW_CONTRACT')
    }
    for (const field of ['scanned', 'planned', 'unresolved', 'alreadyProtected']) {
      if (validCount(counts[field]) === null) throw new Error('INVALID_PREVIEW_COUNT')
    }
    if (counts.scanned > limit || counts.planned > counts.scanned ||
        counts.unresolved > counts.scanned || counts.alreadyProtected > counts.scanned) {
      throw new Error('PREVIEW_COUNT_OVERFLOW')
    }
    return data
  }

  async function loadPreview(cursor = state.cursor, page = state.page) {
    if (state.busy || !state.authorized) return
    state.busy = true
    invalidatePreview({ clearResults: true })
    setMessage(messages.loading, 'loading')
    updateControls()
    try {
      const limit = safeLimit()
      const data = validatePreview(await request('preview', { cursor, limit }), cursor, limit)
      state.cursor = cursor
      state.page = page
      state.preview = data.status === 'PASS' ? data : null
      renderPreview(data)
      setMessage(data.status === 'BLOCKED' ? messages.blocked :
        data.counts.scanned === 0 ? messages.empty :
        data.counts.planned === 0 ? messages.noChange : messages.ready,
      data.status === 'BLOCKED' ? 'warning' : 'success')
    } catch (error) {
      const [message, kind] = describeError(error, 'preview')
      if (error?.status === 401 || error?.status === 403) state.authorized = false
      setMessage(message, kind)
    } finally {
      state.busy = false
      updateControls()
    }
  }

  async function applyConfirmedPage() {
    if (!canWrite()) return
    if (!window.confirm('Bạn chắc chắn muốn ghi dấu đối soát cho đúng trang vừa xem trước?')) return
    const preview = state.preview
    state.busy = true
    updateControls()
    setMessage('Đang ghi dấu hợp lệ. Vui lòng không đóng trang.', 'loading')
    try {
      const data = await request('apply', {
        mode: 'apply',
        afterOrderId: state.cursor,
        limit: safeLimit(),
        confirmation: {
          cursor: preview.cursor,
          nextCursor: preview.nextCursor,
          scanned: preview.counts.scanned,
          planned: preview.counts.planned
        }
      })
      if (data?.status !== 'PASS' || validCount(data?.marked) === null) {
        throw new Error('UNEXPECTED_APPLY_CONTRACT')
      }
      invalidatePreview()
      setText(ui.note, 'Dữ liệu xem trước đã hết hiệu lực. Vui lòng kiểm tra lại trước khi tiếp tục.')
      setMessage(messages.success + ' Đã đánh dấu ' + formatNumber(data.marked) + ' bản ghi.', 'success')
    } catch (error) {
      const [message, kind] = describeError(error, 'apply')
      invalidatePreview()
      if (error?.status === 401) state.authorized = false
      setMessage(message, kind)
    } finally {
      state.busy = false
      updateControls()
    }
  }

  function bindActions() {
    ui.form.addEventListener('submit', (event) => {
      event.preventDefault()
      loadPreview()
    })
    ui.limit.addEventListener('change', () => {
      if (state.busy) return
      state.cursor = ''
      state.page = 1
      invalidatePreview({ clearResults: true })
      setText(ui.pageLabel, 'Chưa kiểm tra trang nào')
      setMessage('Đã thay đổi số bản ghi mỗi lượt. Bấm Xem trước để kiểm tra lại.')
    })
    ui.start.addEventListener('click', () => {
      if (state.busy) return
      loadPreview('', 1)
    })
    ui.next.addEventListener('click', () => {
      if (!state.preview?.hasMore || state.busy) return
      loadPreview(state.preview.nextCursor, state.page + 1)
    })
    ui.confirm.addEventListener('change', updateControls)
    ui.apply.addEventListener('click', applyConfirmedPage)
  }

  async function initialize() {
    for (const [name, id] of Object.entries(names)) {
      ui[name] = document.getElementById(id)
      if (!ui[name]) return
    }
    bindActions()
    updateControls()
    setMessage('Đang xác minh quyền quản trị...', 'loading')
    try {
      const auth = window.SHV_AUTH
      if (!auth?.getToken?.() || !auth?.getCurrentUser) {
        setMessage(messages.denied, 'warning')
        showLoginLink()
        return
      }
      const user = await auth.getCurrentUser()
      if (!user || user.role !== 'admin') {
        setMessage(messages.denied, 'warning')
        showLoginLink()
        return
      }
      state.authorized = true
      document.documentElement.dataset.userRole = 'admin'
      const host = document.querySelector('[data-account-widget-host]')
      if (host) {
        const display = document.createElement('span')
        display.className = 'finance-legacy-account'
        display.textContent = user.username ? 'Quản trị: ' + user.username : 'Quản trị viên'
        host.appendChild(display)
      }
      setMessage('Quản trị viên đã xác thực. Nhấn Xem trước khi muốn kiểm tra phí lịch sử.', 'success')
    } catch {
      setMessage(messages.unavailable, 'error')
    } finally {
      updateControls()
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initialize, { once: true })
  } else {
    initialize()
  }
})()
