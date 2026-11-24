import { API } from '../oms-dashboard/oms-api.js'
import { fmt, showToast as defaultToast } from '../utils/helpers.js'

const ORDER_POLL_MS = 30000
const MODULE_POLL_MS = 60000
const IDLE_TIMEOUT_MS = 5 * 60 * 1000
const REALTIME_BACKOFF_MS = 90000
const ROW_LIMIT = 120

const tabs = [
  { id: 'realtime', label: 'Realtime đơn' },
  { id: 'finance', label: 'Phí & lãi' },
  { id: 'returns', label: 'Hoàn/trả' },
  { id: 'chat', label: 'Chat/CSKH' },
  { id: 'ads', label: 'ADS/Marketing' }
]

const state = {
  activeTab: 'realtime',
  modules: null,
  recentOrders: [],
  visibleOrders: [],
  totalVisibleOrders: 0,
  signatures: null,
  lastOrderCheckAt: '',
  lastModuleCheckAt: '',
  lastChangeAt: '',
  lastChanges: [],
  orderCursor: '',
  orderTimer: null,
  moduleTimer: null,
  visibilityHandler: null,
  activityHandler: null,
  isPollingOrders: false,
  isPollingModules: false,
  inFlightDashboardNow: null,
  lastOrderPollAt: 0,
  lastModulePollAt: 0,
  lastActivityAt: Date.now(),
  activityThrottleAt: 0,
  isIdle: false,
  loadOrders: null,
  toast: defaultToast
}

function escapeHtml(value = '') {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function money(value) {
  return fmt(Number(value || 0))
}

function clean(value) {
  return String(value ?? '').trim()
}

function orderSortValue(order = {}) {
  return clean(order.oms_updated_at) || clean(order.order_date)
}

function compareRecentOrders(a, b) {
  const updated = orderSortValue(b).localeCompare(orderSortValue(a))
  if (updated) return updated
  return clean(b.order_id).localeCompare(clean(a.order_id))
}

function mergeRecentOrders(previous = [], incoming = []) {
  const rows = new Map(previous.map(order => [clean(order.order_id), order]))
  for (const order of incoming) {
    const id = clean(order.order_id)
    if (id) rows.set(id, order)
  }
  return [...rows.values()].sort(compareRecentOrders).slice(0, ROW_LIMIT)
}

function statusLabel(order = {}) {
  return clean(order.shipping_status) || clean(order.oms_status) || 'Chưa rõ'
}

function orderSignature(order = {}) {
  return [
    order.order_id,
    order.platform,
    order.shop,
    order.oms_status,
    order.shipping_status,
    order.shipping_carrier,
    order.tracking_number,
    Number(order.revenue || 0),
    Number(order.fee || 0),
    Number(order.profit_real || 0),
    Number(order.return_fee || 0)
  ].join('|')
}

function describeOrderChange(previous, current) {
  if (!previous) return 'Đơn mới'
  const changes = []
  if (clean(previous.oms_status) !== clean(current.oms_status)) changes.push('trạng thái OMS')
  if (clean(previous.shipping_status) !== clean(current.shipping_status)) changes.push('trạng thái vận chuyển')
  if (clean(previous.tracking_number) !== clean(current.tracking_number)) changes.push('tracking')
  if (Number(previous.fee || 0) !== Number(current.fee || 0)) changes.push('phí')
  if (Number(previous.profit_real || 0) !== Number(current.profit_real || 0)) changes.push('lãi thực')
  return changes.length ? `Đổi ${changes.join(', ')}` : 'Có cập nhật'
}

function isSafeToRefreshTable() {
  return document.visibilityState === 'visible' && !document.querySelector('.oms-chk:checked')
}

function isUserIdle(now = Date.now()) {
  return (now - state.lastActivityAt) >= IDLE_TIMEOUT_MS
}

function shouldSkipOrderPollForRealtime(now = Date.now()) {
  const wsUpdatedAt = Number(window.__omsRealtimeUpdatedAt || 0)
  if (!wsUpdatedAt) return false
  return (now - wsUpdatedAt) < REALTIME_BACKOFF_MS && (now - state.lastOrderPollAt) < REALTIME_BACKOFF_MS
}

function stopPollingTimers() {
  if (state.orderTimer) {
    clearInterval(state.orderTimer)
    state.orderTimer = null
  }
  if (state.moduleTimer) {
    clearInterval(state.moduleTimer)
    state.moduleTimer = null
  }
}

function startPollingTimers() {
  if (document.visibilityState !== 'visible' || isUserIdle()) return
  if (!state.orderTimer) {
    state.orderTimer = setInterval(() => {
      if (document.visibilityState !== 'visible') {
        stopPollingTimers()
        return
      }
      if (isUserIdle()) {
        state.isIdle = true
        stopPollingTimers()
        return
      }
      if (shouldSkipOrderPollForRealtime()) return
      pollApiDashboardOrders({ silent: true })
    }, ORDER_POLL_MS)
  }
  if (!state.moduleTimer) {
    state.moduleTimer = setInterval(() => {
      if (document.visibilityState !== 'visible') {
        stopPollingTimers()
        return
      }
      if (isUserIdle()) {
        state.isIdle = true
        stopPollingTimers()
        return
      }
      loadApiDashboardTabs({ silent: true })
    }, MODULE_POLL_MS)
  }
}

function renderTabs() {
  const host = document.getElementById('apiDashboardTabs')
  if (!host) return
  host.innerHTML = tabs.map(tab => `
    <button type="button"
      class="api-dashboard-tab ${state.activeTab === tab.id ? 'active' : ''}"
      onclick="switchApiDashboardTab('${tab.id}')">
      ${escapeHtml(tab.label)}
    </button>
  `).join('')
  const active = host.querySelector('.api-dashboard-tab.active')
  active?.scrollIntoView({ block: 'nearest', inline: 'center' })
}

function metric(label, value, tone = '') {
  return `
    <div class="api-dashboard-metric ${tone ? `is-${tone}` : ''}">
      <span>${escapeHtml(label)}</span>
      <b>${escapeHtml(value)}</b>
    </div>
  `
}

function renderOrderRows(rows = state.recentOrders.slice(0, 10)) {
  if (!rows.length) return `<div class="api-dashboard-empty">Chưa có đơn gần đây để theo dõi realtime.</div>`
  return rows.slice(0, 10).map(order => `
    <div class="api-dashboard-row">
      <div>
        <b>${escapeHtml(order.order_id || 'Chưa rõ mã đơn')}</b>
        <span>${escapeHtml(clean(order.platform).toUpperCase() || 'SÀN')} · ${escapeHtml(order.shop || 'Chưa rõ shop')}</span>
      </div>
      <div>
        <b>${escapeHtml(statusLabel(order))}</b>
        <span>${escapeHtml(order.tracking_number || order.shipping_carrier || 'Chưa có tracking')}</span>
      </div>
      <div>
        <b>${money(order.profit_real)}</b>
        <span>Phí ${money(order.fee)}</span>
      </div>
    </div>
  `).join('')
}

function renderChangeRows() {
  if (!state.lastChanges.length) return ''
  return `
    <div class="api-dashboard-change-list">
      ${state.lastChanges.slice(0, 5).map(change => `
        <div class="api-dashboard-change">
          <b>${escapeHtml(change.order.order_id)}</b>
          <span>${escapeHtml(change.reason)} · ${escapeHtml(statusLabel(change.order))}</span>
        </div>
      `).join('')}
    </div>
  `
}

function workspaceById(id) {
  return (state.modules?.workspaces || []).find(workspace => workspace.id === id) || null
}

function renderWorkspaceRows(rows = []) {
  if (!rows.length) return `<div class="api-dashboard-empty">Chưa có dữ liệu chi tiết.</div>`
  return rows.slice(0, 8).map(row => `
    <div class="api-dashboard-row">
      <div>
        <b>${escapeHtml(row.title || 'Dữ liệu mới')}</b>
        <span>${escapeHtml(row.meta || row.time || '')}</span>
      </div>
      <div class="api-dashboard-row-wide">
        <span>${escapeHtml(row.detail || '')}</span>
      </div>
      <div>
        <span>${escapeHtml(row.status || '')}</span>
      </div>
    </div>
  `).join('')
}

function actionButton(action, label) {
  return `
    <button type="button" class="api-dashboard-action" onclick="runApiDashboardAction('${action}')">
      ${escapeHtml(label)}
    </button>
  `
}

function renderWorkspaceTab(id, emptyTitle, action, actionLabel) {
  const workspace = workspaceById(id)
  if (!workspace) {
    return `<div class="api-dashboard-empty">${escapeHtml(emptyTitle)}</div>`
  }

  return `
    <div class="api-dashboard-head">
      <div>
        <span>${escapeHtml(workspace.group || '')}</span>
        <h3>${escapeHtml(workspace.title || emptyTitle)}</h3>
      </div>
      ${actionButton(action, actionLabel)}
    </div>
    <div class="api-dashboard-metrics">
      ${(workspace.metrics || []).map(item => metric(item.label, item.value, item.tone)).join('')}
    </div>
    <div class="api-dashboard-split">
      <div>
        <div class="api-dashboard-subtitle">Theo shop / nhóm dữ liệu</div>
        ${renderWorkspaceRows(workspace.breakdown || [])}
      </div>
      <div>
        <div class="api-dashboard-subtitle">Dữ liệu mới nhất</div>
        ${renderWorkspaceRows(workspace.rows || [])}
      </div>
    </div>
  `
}

function renderRealtimeTab() {
  const counters = state.modules?.counters || {}
  const changedText = state.lastChangeAt ? state.lastChangeAt : 'Chưa có thay đổi mới'
  return `
    <div class="api-dashboard-head">
      <div>
        <span class="api-live-pill"><i></i> Đang tự theo dõi mỗi ${ORDER_POLL_MS / 1000} giây</span>
        <h3>Đơn hàng, tracking, phí và lãi thực realtime</h3>
      </div>
      <button type="button" class="api-dashboard-action" onclick="loadApiDashboardNow()">Kiểm tra ngay</button>
    </div>
    <div class="api-dashboard-metrics">
      ${metric('Shop có API', Number(counters.api_shops || 0).toLocaleString('vi-VN'), 'ok')}
      ${metric('Đơn đang theo dõi', Number(state.recentOrders.length || 0).toLocaleString('vi-VN'), 'ok')}
      ${metric('Đơn có phí API', Number(counters.fee_details || 0).toLocaleString('vi-VN'), 'warning')}
      ${metric('Lần đổi gần nhất', changedText, state.lastChangeAt ? 'ok' : '')}
    </div>
    ${renderChangeRows()}
    <div class="api-dashboard-subtitle">Đơn gần đây đang được soi realtime</div>
    ${renderOrderRows()}
  `
}

function renderPanel() {
  const panel = document.getElementById('apiDashboardPanel')
  if (!panel) return
  renderTabs()
  if (state.activeTab === 'finance') {
    panel.innerHTML = renderWorkspaceTab('finance_reconcile', 'Đối soát phí và lãi thực', 'refresh_finance', 'Cập nhật phí/lãi')
    return
  }
  if (state.activeTab === 'returns') {
    panel.innerHTML = renderWorkspaceTab('returns_claims', 'Theo dõi hoàn/trả/khiếu nại', 'refresh_returns', 'Cập nhật hoàn/trả')
    return
  }
  if (state.activeTab === 'chat') {
    panel.innerHTML = renderWorkspaceTab('chat_reviews', 'Chat, đánh giá và hiệu suất shop', 'refresh_customer_care', 'Làm mới CSKH')
    return
  }
  if (state.activeTab === 'ads') {
    panel.innerHTML = renderWorkspaceTab('marketing', 'ADS, voucher, freeship, flash sale', 'refresh_marketing', 'Làm mới marketing')
    return
  }
  panel.innerHTML = renderRealtimeTab()
}

async function fetchRecentOrders() {
  const params = new URLSearchParams({ limit: String(ROW_LIMIT) })
  if (state.orderCursor) params.set('cursor', state.orderCursor)
  const response = await fetch(`${API}/api/orders/changes?${params.toString()}`, { cache: 'no-store' })
  if (!response.ok) throw new Error('Không tải được đơn realtime')
  const payload = await response.json()
  const rows = Array.isArray(payload.data) ? payload.data : []
  return {
    rows,
    cursor: clean(payload.cursor),
    isDelta: payload.mode === 'delta' && Boolean(state.orderCursor) && payload.cursor_invalid !== true,
    cursorInvalid: payload.cursor_invalid === true
  }
}

function snapshotMap(rows) {
  return Object.fromEntries(rows.map(order => [String(order.order_id), { order, signature: orderSignature(order) }]))
}

export async function pollApiDashboardOrders({ silent = false, force = false } = {}) {
  if (document.visibilityState !== 'visible' || state.isPollingOrders) return
  if (!force && (isUserIdle() || shouldSkipOrderPollForRealtime())) return
  state.isPollingOrders = true
  try {
    const payload = await fetchRecentOrders()
    const rows = payload.isDelta ? mergeRecentOrders(state.recentOrders, payload.rows) : payload.rows
    state.orderCursor = payload.cursor || (payload.cursorInvalid ? '' : state.orderCursor)
    const next = snapshotMap(rows)
    const changes = []
    if (state.signatures) {
      for (const [id, current] of Object.entries(next)) {
        const previous = state.signatures[id]
        if (!previous) {
          changes.push({ order: current.order, reason: 'Đơn mới' })
        } else if (previous.signature !== current.signature) {
          changes.push({ order: current.order, reason: describeOrderChange(previous.order, current.order) })
        }
      }
    }

    state.recentOrders = rows
    state.signatures = next
    state.lastOrderPollAt = Date.now()
    state.lastOrderCheckAt = new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })

    if (changes.length) {
      state.lastChanges = changes
      state.lastChangeAt = state.lastOrderCheckAt
      if (!silent && isSafeToRefreshTable() && typeof state.loadOrders === 'function') {
        await state.loadOrders()
      }
    }
    renderPanel()
  } catch (error) {
    console.warn('[API_DASHBOARD_REALTIME]', error)
  } finally {
    state.isPollingOrders = false
  }
}

export async function loadApiDashboardTabs({ silent = false, force = false } = {}) {
  if (document.visibilityState !== 'visible' || state.isPollingModules) return
  if (!force && isUserIdle()) return
  state.isPollingModules = true
  try {
    const response = await fetch(`${API}/api/advanced/modules?limit=8`, { cache: 'no-store' })
    if (!response.ok) throw new Error('Không tải được module API')
    state.modules = await response.json()
    state.lastModulePollAt = Date.now()
    state.lastModuleCheckAt = new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    renderPanel()
  } catch (error) {
    if (!silent) state.toast(`Không tải được dữ liệu API: ${error.message}`, 5000)
  } finally {
    state.isPollingModules = false
  }
}

export async function loadApiDashboardNow(options = {}) {
  if (document.visibilityState !== 'visible') return
  if (state.inFlightDashboardNow) return state.inFlightDashboardNow

  const skipOrdersForRealtime = Boolean(options && options.skipRealtimeOrders)
  const run = Promise.all([
    skipOrdersForRealtime
      ? Promise.resolve()
      : pollApiDashboardOrders({ silent: true, force: true }),
    loadApiDashboardTabs({ silent: true, force: true })
  ]).finally(() => {
    if (state.inFlightDashboardNow === run) {
      state.inFlightDashboardNow = null
    }
  })
  state.inFlightDashboardNow = run
  return run
}

export async function runApiDashboardAction(action) {
  const label = tabs.find(tab => tab.id === state.activeTab)?.label || 'API'
  state.toast(`Đang chạy ${label.toLowerCase()}...`)
  try {
    const response = await fetch(`${API}/api/advanced/modules/actions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, limit: 80 })
    })
    const payload = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(payload.error || 'Thao tác API lỗi')
    state.toast(payload.message || 'Đã cập nhật dữ liệu API.')
    await loadApiDashboardNow()
    if (typeof state.loadOrders === 'function') await state.loadOrders()
  } catch (error) {
    state.toast(`Lỗi API: ${error.message}`, 7000)
  }
}

export function switchApiDashboardTab(tab) {
  if (!tabs.some(item => item.id === tab)) return
  state.activeTab = tab
  renderPanel()
}

export function updateApiDashboardVisibleOrders(rows = [], total = 0) {
  state.visibleOrders = Array.isArray(rows) ? rows : []
  state.totalVisibleOrders = total || 0
}

function resumeDashboardIfStale() {
  const now = Date.now()
  if (document.visibilityState !== 'visible') return
  startPollingTimers()
  const orderStale = (!state.lastOrderPollAt || (now - state.lastOrderPollAt) >= ORDER_POLL_MS) && !shouldSkipOrderPollForRealtime(now)
  const moduleStale = !state.lastModulePollAt || (now - state.lastModulePollAt) >= MODULE_POLL_MS
  if (orderStale || moduleStale) {
    loadApiDashboardNow({ skipRealtimeOrders: !orderStale })
  }
}

export function initApiDashboardTabs(options = {}) {
  state.loadOrders = options.loadOrders || null
  state.toast = options.showToast || defaultToast
  window.switchApiDashboardTab = switchApiDashboardTab
  window.runApiDashboardAction = runApiDashboardAction
  window.loadApiDashboardNow = loadApiDashboardNow
  window.updateApiDashboardVisibleOrders = updateApiDashboardVisibleOrders
  if (!state.activityHandler) {
    state.activityHandler = () => {
      const now = Date.now()
      if ((now - state.activityThrottleAt) < 1000) return
      state.activityThrottleAt = now
      const wasIdle = state.isIdle || isUserIdle(now)
      state.lastActivityAt = now
      state.isIdle = false
      if (wasIdle && document.visibilityState === 'visible') {
        resumeDashboardIfStale()
      }
    }
    document.addEventListener('pointerdown', state.activityHandler, { passive: true })
    document.addEventListener('keydown', state.activityHandler, { passive: true })
    document.addEventListener('scroll', state.activityHandler, { passive: true, capture: true })
  }
  if (!state.visibilityHandler) {
    state.visibilityHandler = () => {
      if (document.visibilityState === 'visible') {
        state.lastActivityAt = Date.now()
        state.isIdle = false
        resumeDashboardIfStale()
      } else {
        stopPollingTimers()
      }
    }
    document.addEventListener('visibilitychange', state.visibilityHandler)
  }
  renderPanel()
  loadApiDashboardNow()
  startPollingTimers()
}
