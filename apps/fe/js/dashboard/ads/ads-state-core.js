(() => {
  const Ads = window.ShvAdsUI = window.ShvAdsUI || {}
  // State, formatting, API, and row decision helpers. Keep functions on the shared ADS UI object while the old monolith is split.
  with (Ads) {

  const API_BASE = window.API || 'https://huyvan-worker-api.nghiemchihuy.workers.dev'
  const state = {
    data: {},
    overview: {},
    catalog: [],
    selectedCampaignId: '',
    logs: [],
    lastRun: null,
    preview: null,
    activeTab: 'overview',
    autoRefreshTimer: null,
    autoSyncing: false,
    trendDaily: [],
    settings: {},
    filters: {
      platform: '',
      shop: '',
      status: '',
      query: ''
    }
  }

  function el(id) {
    return document.getElementById(id)
  }

  function fmtText(value, fallback = '-') {
    const text = String(value ?? '').replace(/\u00a0/g, ' ').trim()
    if (!text) return fallback
    return text
      .replace(/\bCore\b/g, 'dữ liệu chuẩn')
      .replace(/\bread-model\b/gi, 'bảng tổng hợp')
      .replace(/\bguard\b/gi, 'kiểm tra an toàn')
      .replace(/\bpayload\b/gi, 'nội dung gửi')
      .replace(/\bendpoint\b/gi, 'kết nối')
      .replace(/\broute\b/gi, 'đường xử lý')
      .replace(/\brequest_id\b/gi, 'mã thao tác')
      .replace(/\bcache\b/gi, 'dữ liệu đã lưu')
      .replace(/\braw response\b/gi, 'kết quả trả về')
      .replace(/\bJSON\b/g, 'dữ liệu')
      .replace(/\bcurrent_cost\b/gi, 'giá vốn hiện tại')
      .replace(/\bprofit_after_ads\b/gi, 'lãi sau ADS')
      .replace(/\broas\b/gi, 'ROAS')
      .replace(/\bacos\b/gi, 'ACOS')
      .replace(/Finance dữ liệu chuẩn/gi, 'Dữ liệu tài chính')
      .replace(/Warehouse dữ liệu chuẩn/gi, 'Dữ liệu kho')
      .replace(/Product dữ liệu chuẩn/gi, 'Dữ liệu sản phẩm')
      .replace(/Promotion dữ liệu chuẩn/gi, 'Dữ liệu khuyến mãi')
      .replace(/ADS dữ liệu chuẩn/gi, 'Dữ liệu ADS')
  }

  function esc(value) {
    return fmtText(value, '').replace(/[&<>"']/g, char => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    })[char])
  }

  function rawEsc(value) {
    return String(value ?? '').replace(/[&<>"']/g, char => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    })[char])
  }


  function money(value) {
    const n = Number(value || 0)
    return `${Math.round(n).toLocaleString('vi-VN')}đ`
  }

  function number(value, digits = 0) {
    const n = Number(value || 0)
    return n.toLocaleString('vi-VN', {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits
    })
  }

  function todayText(offsetDays = 0) {
    const d = new Date(Date.now() + offsetDays * 86400000)
    return d.toISOString().slice(0, 10)
  }

  function storageKey() {
    return 'shophuyvan_ads_user_settings_v1'
  }

  function loadSettings() {
    const fallback = {
      roas_target: '5.0',
      good_roas: '5.0',
      minimum_roas: '2.5',
      high_acos: '25%',
      negative_profit: '0đ',
      low_stock: '20',
      high_stock: '500',
      minimum_runtime_hours: '2',
      minimum_runtime_minutes: '0',
      minimum_ads_spend: '50000',
      minimum_stock_for_budget: '30',
      require_cost_for_budget: true,
      require_positive_profit_for_budget: true,
      good_budget_increase_percent: '10',
      max_budget_increase_per_day: '2',
      max_campaign_daily_budget: '300000',
      max_shop_daily_budget: '2000000',
      medium_action: 'keep',
      medium_budget_decrease_percent: '10',
      auto_resume_enabled: true,
      resume_roas_multiplier: '1.3',
      resume_stock_multiplier: '2',
      max_resume_per_day: '2',
      poor_retry_action: 'pause_until_tomorrow',
      missing_data_action: 'watch',
      automation_enabled: false,
      emergency_stop: false,
      dry_run_mode: 1,
      max_campaigns_per_run: '10',
      max_budget_increase_pct: '30',
      max_budget_decrease_pct: '30',
      require_admin_confirm_above_pct: '50',
      schedules: [
        { id: 'morning', days: [1, 2, 3, 4, 5, 6], from: '08:00', to: '11:30', enabled: true },
        { id: 'evening', days: [1, 2, 3, 4, 5, 6, 0], from: '19:00', to: '22:30', enabled: true }
      ],
      missing_cost_alert: true,
      auto_recommendation: true,
      notification: true
    }
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey()) || '{}')
      const hasSavedRoasTarget = Object.prototype.hasOwnProperty.call(saved, 'roas_target')
      state.settings = { ...fallback, ...saved }
      if (!hasSavedRoasTarget && saved.good_roas) state.settings.roas_target = saved.good_roas
      state.settings.roas_target = state.settings.roas_target || state.settings.good_roas || fallback.roas_target
    } catch {
      state.settings = fallback
    }
  }

  function saveSettings() {
    localStorage.setItem(storageKey(), JSON.stringify(state.settings || {}))
  }

  let _saveTimer = null
  let _remoteSaveTimer = null

  function debouncedSave() {
    clearTimeout(_saveTimer)
    _saveTimer = setTimeout(() => saveSettings(), 400)
  }

  function debouncedRemoteSave() {
    clearTimeout(_remoteSaveTimer)
    _remoteSaveTimer = setTimeout(() => saveAdsAutomationSettings().catch(() => {}), 500)
  }

  function normalizeSchedule(row = {}, index = 0) {
    const defaultDays = [1, 2, 3, 4, 5, 6, 0]
    const days = Array.isArray(row.days) && row.days.length
      ? row.days.map(day => Number(day)).filter(day => defaultDays.includes(day))
      : defaultDays
    return {
      id: row.id || `slot_${index}`,
      days: days.length ? days : defaultDays,
      from: row.from || '08:00',
      to: row.to || '09:00',
      enabled: row.enabled !== false
    }
  }

  function scheduleRows() {
    const rows = Array.isArray(state.settings.schedules) ? state.settings.schedules : []
    return rows.map(normalizeSchedule)
  }

  function validateSchedules() {
    const rows = scheduleRows().filter(row => row.enabled !== false)
    const errors = []
    for (const row of rows) {
      if (!row.from || !row.to) errors.push('Khung giờ không được để trống.')
      if (row.from && row.to && row.to <= row.from) errors.push('Giờ kết thúc phải lớn hơn giờ bắt đầu.')
      if (!Array.isArray(row.days) || !row.days.length) errors.push('Khung giờ phải chọn ít nhất một ngày trong tuần.')
    }
    rows.forEach((row, index) => {
      rows.slice(index + 1).forEach(next => {
        const sameDay = (row.days || []).some(day => (next.days || []).includes(day))
        if (sameDay && row.from < next.to && next.from < row.to) errors.push('Không được lưu khung giờ trùng nhau.')
      })
    })
    return [...new Set(errors)]
  }

  function settingValue(key, fallback = '') {
    return state.settings?.[key] ?? fallback
  }

  function updateSettingValue(key, value) {
    state.settings[key] = value
    if (key === 'roas_target') state.settings.good_roas = value
    if (key === 'good_roas' && !state.settings.roas_target) state.settings.roas_target = value
    debouncedSave()
  }

  function qs() {
    const query = new URLSearchParams()
    const from = el('filterFrom')?.value || ''
    const to = el('filterTo')?.value || ''
    const platform = state.filters.platform || el('adsPlatform')?.value || ''
    const shop = state.filters.shop || el('adsShop')?.value || ''
    if (from) query.set('from', from)
    if (to) query.set('to', to)
    if (platform) query.set('platform', platform)
    if (shop) query.set('shop', shop)
    return query.toString()
  }

  function trendQs() {
    const query = new URLSearchParams()
    const to = el('filterTo')?.value || todayText()
    const platform = state.filters.platform || el('adsPlatform')?.value || ''
    const shop = state.filters.shop || el('adsShop')?.value || ''
    query.set('from', dateText(addDays(parseDateText(to) || new Date(), -6)))
    query.set('to', to)
    query.set('limit', '50')
    if (platform) query.set('platform', platform)
    if (shop) query.set('shop', shop)
    return query.toString()
  }

  async function apiGet(path) {
    const separator = path.includes('?') ? '&' : '?'
    let res
    try {
      res = await fetch(`${API_BASE}${path}${separator}_ads_ts=${Date.now()}`, { cache: 'no-store' })
    } catch (error) {
      throw new Error(friendlyFetchError(error, 'Không tải được dữ liệu ADS'))
    }
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(fmtText(data.message || data.error || `Không tải được dữ liệu ADS (${res.status})`))
    return data
  }

  async function apiPost(path, bodyData = {}) {
    let res
    try {
      res = await fetch(API_BASE + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify(bodyData)
      })
    } catch (error) {
      throw new Error(friendlyFetchError(error, 'Thao tác ADS chưa chạy được'))
    }
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(fmtText(data.message || data.error || `Thao tác ADS chưa chạy được (${res.status})`))
    return data
  }

  function friendlyFetchError(error, prefix) {
    const text = error?.message || ''
    if (/Failed to fetch|NetworkError|Load failed/i.test(text)) {
      return `${prefix}. Vui lòng bấm Làm mới. Nếu vẫn lỗi, kiểm tra kết nối hoặc đăng nhập lại.`
    }
    return fmtText(text || `${prefix}. Vui lòng bấm Làm mới.`)
  }

  function toast(message, tone = 'ok') {
    let host = el('adsUserToastHost')
    if (!host) {
      host = document.createElement('div')
      host.id = 'adsUserToastHost'
      host.className = 'ads-user-toast-host'
      document.body.appendChild(host)
    }
    const item = document.createElement('div')
    item.className = `ads-user-toast ${tone}`
    item.textContent = fmtText(message)
    host.appendChild(item)
    setTimeout(() => item.remove(), 5200)
  }

  function statusLabel(value) {
    if (value === 'good' || value === 'keep_ads') return 'Đang hiệu quả'
    if (value === 'danger' || value === 'need_stop') return 'Không hiệu quả'
    if (value === 'watch' || value === 'need_reduce') return 'ROAS thấp'
    if (value === 'missing_cost') return 'Thiếu giá vốn'
    if (value === 'low_stock') return 'Sắp hết hàng'
    return 'Thiếu dữ liệu'
  }

  function problemLabel(row = {}) {
    const recommendation = row.recommendation || row.status || ''
    const spend = Number(row.ads_spend ?? row.spend ?? 0)
    const revenue = Number(row.ads_revenue ?? row.revenue ?? 0)
    const roas = Number(row.roas || 0)
    if (row.cost_status === 'missing' || row.current_cost === null || row.current_cost === undefined) return 'Thiếu giá vốn'
    if (Number(row.profit_after_ads || 0) < 0) return 'Lãi âm'
    if (recommendation === 'low_stock' || Number(row.current_stock || 0) <= 20) return 'Sắp hết hàng'
    if (recommendation === 'need_stop') return 'Không hiệu quả'
    if (recommendation === 'need_reduce') return roas <= 0 || revenue <= 0 ? 'Không hiệu quả' : 'ROAS thấp'
    if (recommendation === 'insufficient_data') {
      if (spend > 0 && revenue <= 0) return 'Thiếu doanh thu ADS'
      return 'Thiếu dữ liệu'
    }
    if (Number(row.current_stock || 0) >= 500) return 'Tồn nhiều'
    if (recommendation === 'keep_ads') return roas >= 5 ? 'Đang tốt' : 'Đang hiệu quả'
    return statusLabel(recommendation)
  }

  function actionForRow(row = {}) {
    const recommendation = row.recommendation || row.status || ''
    const spend = Number(row.ads_spend ?? row.spend ?? 0)
    const revenue = Number(row.ads_revenue ?? row.revenue ?? 0)
    if (row.cost_status === 'missing' || row.current_cost === null || row.current_cost === undefined) return 'Kiểm giá vốn'
    if (recommendation === 'low_stock' || Number(row.current_stock || 0) <= 20) return 'Kiểm tồn kho'
    if (recommendation === 'need_stop' || Number(row.profit_after_ads || 0) < 0) return 'Tạm dừng'
    if (recommendation === 'need_reduce' || (spend > 0 && revenue <= 0)) return 'Giảm ngân sách'
    if (recommendation === 'insufficient_data') return 'Chưa đủ dữ liệu'
    if (recommendation === 'keep_ads') return 'Giữ ADS'
    return 'Xem'
  }

  function problemTone(row = {}) {
    const label = problemLabel(row)
    if (['Không hiệu quả', 'Lãi âm'].includes(label)) return 'danger'
    if (['ROAS thấp', 'Thiếu giá vốn', 'Sắp hết hàng', 'Tồn nhiều', 'Thiếu doanh thu ADS', 'Thiếu dữ liệu'].includes(label)) return 'watch'
    if (['Đang tốt', 'Đang hiệu quả'].includes(label)) return 'good'
    return 'neutral'
  }

  function rowClass(row = {}) {
    const tone = problemTone(row)
    if (tone === 'danger') return 'row-danger'
    if (tone === 'watch') return 'row-watch'
    if (tone === 'good') return 'row-good'
    return ''
  }

  function emptyState(message, action = '') {
    return `<div class="ads-empty-state"><div class="ads-empty-icon">ADS</div><p>${esc(message)}</p>${action ? `<button type="button" class="ads-user-btn primary" onclick="${rawEsc(action)}">Tải dữ liệu</button>` : ''}</div>`
  }

  function actionTone(row = {}) {
    const label = actionForRow(row)
    if (label === 'Tạm dừng') return 'danger'
    if (['Giảm ngân sách', 'Kiểm giá vốn', 'Kiểm tồn kho'].includes(label)) return 'watch'
    if (['Giữ ADS', 'Bật lại'].includes(label)) return 'good'
    return 'neutral'
  }

  function recommendationTone(row = {}) {
    const key = row.recommendation || row.status
    if (['need_stop', 'danger', 'negative_profit'].includes(key)) return 'danger'
    if (['need_reduce', 'missing_cost', 'low_stock', 'watch'].includes(key)) return 'watch'
    if (['keep_ads', 'good'].includes(key)) return 'good'
    return 'neutral'
  }

  function rows() {
    const q = (state.filters.query || '').toLowerCase()
    const status = state.filters.status || ''
    return (state.data.product_performance || []).filter(row => {
      const haystack = [row.product_name, row.sku_id, row.seller_sku, row.internal_sku, row.shop, row.platform]
        .map(value => String(value || '').toLowerCase())
        .join(' ')
      if (q && !haystack.includes(q)) return false
      if (!status) return true
      if (status === 'stop') return row.recommendation === 'need_stop' || Number(row.profit_after_ads || 0) < 0
      if (status === 'reduce') return row.recommendation === 'need_reduce'
      if (status === 'increase') return row.recommendation === 'keep_ads' && Number(row.roas || 0) >= 5
      if (status === 'good') return row.recommendation === 'keep_ads'
      if (status === 'negative') return Number(row.profit_after_ads || 0) < 0
      if (status === 'missing_cost') return row.cost_status === 'missing' || row.current_cost === null
      if (status === 'low_stock') return row.recommendation === 'low_stock' || Number(row.current_stock || 0) <= 20
      if (status === 'high_stock') return Number(row.current_stock || 0) >= 500
      if (status === 'missing_data') return row.recommendation === 'insufficient_data'
      return true
    })
  }

  function taskCards() {
    const cards = Array.isArray(state.data.decision_cards) ? state.data.decision_cards : []
    const currentRows = rows()
    const extra = [
      { key: 'increase', label: 'Nên tăng ADS', count: currentRows.filter(row => row.recommendation === 'keep_ads' && Number(row.roas || 0) >= 5).length, description: 'ROAS tốt, còn lãi' },
      { key: 'high_stock', label: 'Tồn nhiều cần đẩy', count: currentRows.filter(row => Number(row.current_stock || 0) >= 500).length, description: 'Tồn kho cao' },
      { key: 'missing_data', label: 'Thiếu dữ liệu', count: currentRows.filter(row => row.recommendation === 'insufficient_data').length, description: 'Cần kéo thêm số liệu' }
    ]
    return [...cards, ...extra].filter(card => {
      const count = Number(card.count ?? 0)
      if (!Number.isFinite(count)) return true
      return count > 0
    })
  }

  function helpKeyForDecision(key = '') {
    const map = {
      need_stop: 'need_stop',
      need_reduce: 'need_reduce',
      missing_cost: 'missing_cost',
      low_stock: 'low_stock',
      high_stock: 'high_stock',
      increase: 'increase',
      negative_profit: 'negative_profit'
    }
    return map[key] || 'sku_action'
  }

  function helpKeyForMetric(label = '') {
    const text = String(label).toLowerCase()
    if (text.includes('roas')) return 'roas'
    if (text.includes('acos')) return 'acos'
    if (text.includes('doanh')) return 'ads_revenue'
    if (text.includes('chi')) return 'ads_spend'
    if (text.includes('lãi')) return 'profit_after_ads'
    if (text.includes('tồn')) return 'stock'
    if (text.includes('giá vốn')) return 'cost'
    if (text.includes('sku')) return 'sku_action'
    return 'recommendation'
  }

  function helpKeyForRecommendation(row = {}) {
    const key = row.recommendation || row.status
    if (key === 'need_stop') return 'need_stop'
    if (key === 'need_reduce') return 'need_reduce'
    if (key === 'missing_cost' || row.cost_status === 'missing' || row.current_cost === null) return 'missing_cost'
    if (key === 'low_stock') return 'low_stock'
    if (key === 'keep_ads' && Number(row.roas || 0) >= 5) return 'increase'
    if (key === 'keep_ads') return 'keep_ads'
    if (Number(row.profit_after_ads || 0) < 0) return 'negative_profit'
    return 'recommendation'
  }


  function parseDateText(value) {
    const text = String(value || '').slice(0, 10)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null
    const date = new Date(`${text}T00:00:00`)
    return Number.isNaN(date.getTime()) ? null : date
  }

  function dateText(date) {
    const year = date.getFullYear()
    const month = String(date.getMonth() + 1).padStart(2, '0')
    const day = String(date.getDate()).padStart(2, '0')
    return `${year}-${month}-${day}`
  }

  function addDays(date, offset) {
    const next = new Date(date)
    next.setDate(next.getDate() + Number(offset || 0))
    return next
  }

  Object.assign(Ads, {
    state,
    el,
    fmtText,
    esc,
    rawEsc,
    money,
    number,
    todayText,
    storageKey,
    loadSettings,
    saveSettings,
    debouncedSave,
    debouncedRemoteSave,
    normalizeSchedule,
    scheduleRows,
    validateSchedules,
    settingValue,
    updateSettingValue,
    qs,
    trendQs,
    apiGet,
    apiPost,
    friendlyFetchError,
    toast,
    statusLabel,
    problemLabel,
    actionForRow,
    problemTone,
    rowClass,
    emptyState,
    actionTone,
    recommendationTone,
    rows,
    taskCards,
    helpKeyForDecision,
    helpKeyForMetric,
    helpKeyForRecommendation,
    parseDateText,
    dateText,
    addDays
  })
  Object.assign(window, Ads)
  }
})()
