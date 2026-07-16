import { normalizeOrderListRowForCore } from '../../core/orders/read-core.js'

const TIKTOK_RUNNER_PROFILE = 'E:\\shophuyvan-python-automation\\profiles\\browser\\shophuyvan-runner-tiktok'
const SHOPEE_NO_API_RUNNER_PROFILE = 'E:\\shophuyvan-python-automation\\profiles\\browser\\HuyVan_Bot_Data_khogiadungcona'
const ACTION_PULL_ORDERS = 'pull_orders'
const ACTION_REFRESH_STATUS = 'refresh_status'
const ACTION_REFRESH_TRACKING = 'refresh_tracking'
const ACTION_SYNC_DETAIL = 'sync_detail'
const ACTION_SYNC_FINANCE = 'sync_finance'
const ACTION_RETRY_LABEL = 'retry_label'
const ACTION_SCAN_ALL_ERRORS = 'scan_all_errors'
const DATE_SCAN_FIELDS = new Set(['created_at', 'updated_at', 'status_updated_at', 'last_synced_at'])
const LABEL_RETRY_STATUSES = new Set(['pending_retry', 'document_generating', 'pending_document_generation', 'not_ready', 'failed', 'error', 'missing_file', 'shopee_pdf_not_ready', 'lazada_batch_requeued'])
const FINANCE_RESYNC_STATUSES = new Set(['missing', 'fallback_only', 'estimated_from_cost_setting', 'pending_settlement', 'pending_return_settlement', 'failed'])
const TRACKING_RESYNC_STATUSES = new Set(['missing', 'stale', 'failed'])
const TERMINAL_MARKETPLACE_STATUSES = new Set(['completed', 'delivered', 'cancelled', 'canceled', 'returned', 'return', 'refund', 'refunded'])

function cleanText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim()
}

function normalizeActionType(value) {
  const action = cleanText(value).toLowerCase()
  if (action === ACTION_PULL_ORDERS || action === 'pull' || action === 'scrape_orders' || action === 'keodonmoi') return ACTION_PULL_ORDERS
  if (action === ACTION_REFRESH_STATUS || action === 'refresh' || action === 'sync_status' || action === 'capnhattrangthai') return ACTION_REFRESH_STATUS
  if (action === ACTION_REFRESH_TRACKING || action === 'tracking' || action === 'sync_tracking') return ACTION_REFRESH_TRACKING
  if (action === ACTION_SYNC_DETAIL || action === 'dongbochitiet') return ACTION_SYNC_DETAIL
  if (action === ACTION_SYNC_FINANCE || action === 'capnhattaichinh') return ACTION_SYNC_FINANCE
  if (action === ACTION_RETRY_LABEL || action === 'taitem') return ACTION_RETRY_LABEL
  if (action === ACTION_SCAN_ALL_ERRORS) return ACTION_SCAN_ALL_ERRORS
  return ''
}

function normalizeDate(value) {
  const text = cleanText(value)
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : ''
}

function normalizeDateField(value) {
  const text = cleanText(value).toLowerCase()
  return DATE_SCAN_FIELDS.has(text) ? text : ''
}

function readList(value) {
  if (Array.isArray(value)) return value.map(cleanText).filter(Boolean)
  return cleanText(value).split(',').map(cleanText).filter(Boolean)
}

function defaultShopForPlatform(platform, shop) {
  const cleanShop = cleanText(shop)
  if (cleanShop) return cleanShop
  if (platform === 'tiktok') return '0909128999'
  if (platform === 'shopee') return 'HuyVan_Bot_Data_khogiadungcona'
  if (platform === 'lazada') return 'kinhdoanhonlinegiasoc@gmail.com'
  return cleanShop
}

function sourceRouting(platform, shop) {
  const normalizedPlatform = cleanText(platform).toLowerCase()
  const normalizedShop = defaultShopForPlatform(normalizedPlatform, shop)
  const shopeeApiShops = new Set(['chihuy1984', 'chihuy2309', 'phambich2312'])
  const lazadaApiShops = new Set(['kinhdoanhonlinegiasoc@gmail.com'])
  const apiConnected = (normalizedPlatform === 'shopee' && shopeeApiShops.has(normalizedShop)) || (normalizedPlatform === 'lazada' && lazadaApiShops.has(normalizedShop))
  return {
    platform: normalizedPlatform,
    shop: normalizedShop,
    api_connected: apiConnected,
    seller_center_allowed: !apiConnected && ['tiktok', 'shopee'].includes(normalizedPlatform),
    runner_profile: normalizedPlatform === 'tiktok' ? TIKTOK_RUNNER_PROFILE : SHOPEE_NO_API_RUNNER_PROFILE
  }
}

function parseJsonSafe(value, fallback = null) {
  if (value && typeof value === 'object') return value
  const text = cleanText(value)
  if (!text) return fallback
  try {
    return JSON.parse(text)
  } catch {
    return fallback
  }
}

function numberOrNull(value) {
  if (value === null || value === undefined || value === '') return null
  const num = Number(value)
  return Number.isFinite(num) ? num : null
}

function dateOnly(value) {
  const text = cleanText(value)
  if (!text) return ''
  const match = text.match(/\d{4}-\d{2}-\d{2}/)
  return match ? match[0] : ''
}

function timestampValue(value) {
  const text = cleanText(value)
  if (!text) return 0
  const parsed = Date.parse(text.includes('T') ? text : text.replace(' ', 'T'))
  return Number.isFinite(parsed) ? parsed : 0
}

function readDateFieldValue(row = {}, dateField = 'created_at') {
  if (dateField === 'created_at') {
    return row.created_at || row.order_date || row.source_created_at || row.source_updated_at || row.oms_updated_at
  }
  if (dateField === 'updated_at') {
    return row.updated_at || row.oms_updated_at || row.source_updated_at || row.order_date
  }
  if (dateField === 'status_updated_at') {
    return row.status_updated_at || row.status_changed_at || row.last_status_sync_at || row.source_updated_at || row.oms_updated_at || row.order_date
  }
  return row.last_synced_at || row.source_updated_at || row.last_finance_synced_at || row.last_tracking_synced_at || row.last_label_synced_at || row.last_status_sync_at || row.oms_updated_at || row.order_date
}

function inDateRange(row = {}, options = {}) {
  const dateField = normalizeDateField(options.date_field) || 'created_at'
  const value = dateOnly(readDateFieldValue(row, dateField))
  if (!value) return false
  const from = normalizeDate(options.from || options.from_date)
  const to = normalizeDate(options.to || options.to_date)
  if (from && value < from) return false
  if (to && value > to) return false
  return true
}

function trackingEventsFromRow(row = {}) {
  const rawEvents = row.tracking_events ?? row.events ?? row.tracking_core_events ?? row.tracking_events_json
  if (Array.isArray(rawEvents)) return rawEvents
  const parsed = parseJsonSafe(rawEvents, [])
  return Array.isArray(parsed) ? parsed : []
}

function hasRealValue(value) {
  return cleanText(value) !== ''
}

function hasRealTracking(row = {}, core = {}) {
  return hasRealValue(core.tracking_number || row.tracking_number || row.tracking_core_tracking_number || row.order_tracking_number)
}

function statusUpdatedAt(row = {}, core = {}) {
  return cleanText(row.status_updated_at || row.status_changed_at || row.last_status_sync_at || core.updated_at || row.source_updated_at || row.oms_updated_at)
}

function terminalOrder(row = {}, core = {}) {
  if (core.terminal_status === true) return true
  const raw = [
    row.marketplace_status,
    row.order_status_core,
    row.status_parent,
    row.oms_status,
    row.shipping_status,
    row.order_type,
    core.order_status_core,
    core.status_parent
  ].map(value => cleanText(value).toLowerCase()).filter(Boolean)
  return raw.some(value => TERMINAL_MARKETPLACE_STATUSES.has(value))
}

function actionPath(platform, shop, actionType) {
  const route = sourceRouting(platform, shop)
  if (route.api_connected || platform === 'lazada') {
    return 'Open Platform / Worker API -> Core'
  }
  const base = platform === 'tiktok'
    ? 'local_python_chrome:platforms/tiktok/orders'
    : 'local_python_chrome:platforms/shopee/orders'
  if (actionType === ACTION_RETRY_LABEL) return `${base}/taitem.py -> Label Core`
  if (actionType === ACTION_SYNC_FINANCE) return `${base}/capnhattaichinh.py -> Finance Core`
  if (actionType === ACTION_REFRESH_TRACKING || actionType === ACTION_REFRESH_STATUS) return `${base}/capnhattrangthai.py -> Tracking Core`
  if (actionType === ACTION_SYNC_DETAIL) return `${base}/dongbochitiet.py -> Order Core`
  return `${base}/run_report_jobs.py -> Core`
}

export function sourceCoreForAction(actionType) {
  if (actionType === ACTION_PULL_ORDERS) return 'Order Core + Order Item Core + Status Core + Tracking Core + Finance Core'
  if (actionType === ACTION_RETRY_LABEL) return 'Order Core + Label Core + Tracking Core'
  if (actionType === ACTION_SYNC_FINANCE) return 'Order Core + Finance Core'
  if (actionType === ACTION_REFRESH_TRACKING || actionType === ACTION_REFRESH_STATUS) return 'Order Core + Tracking Core'
  if (actionType === ACTION_SYNC_DETAIL) return 'Order Core + Order Item Core + Customer Core'
  return 'Order Core + Label Core + Finance Core + Tracking Core + Order Item Core + Customer Core'
}

function labelQueuePayload(row = {}, core = {}, reason = '') {
  const tracking = cleanText(core.tracking_number || row.tracking_number || row.tracking_core_tracking_number)
  const labelStatus = cleanText(row.label_status || core.label_status || core.label_sync_status || (row.label_file_path ? 'complete' : 'missing')).toLowerCase()
  const filePath = cleanText(row.label_file_path || core.label_file_path)
  return {
    order_id: cleanText(core.order_id || row.order_id),
    label_needs_retry: true,
    label_status: labelStatus || 'missing',
    label_reason: cleanText(row.label_reason || core.label_reason || reason),
    label_error: cleanText(row.label_error || row.last_label_error || core.last_label_error),
    label_file_path: filePath || null,
    retry_count: Number(row.retry_count || row.label_retry_count || 0) || 0,
    max_retry: Number(row.max_retry || row.max_label_retry || 3) || 3,
    next_label_retry_at: cleanText(row.next_label_retry_at || row.next_retry_at),
    last_label_synced_at: cleanText(row.last_label_synced_at || row.last_label_download_at),
    label_source: cleanText(row.label_source || core.label_download_source || core.label_refresh_mode || 'Label Core'),
    raw_payload: parseJsonSafe(row.label_raw_payload, {
      order_id: cleanText(core.order_id || row.order_id),
      tracking_number: tracking,
      source_core: 'Label Core'
    })
  }
}

function financeQueuePayload(row = {}, core = {}, reason = '') {
  const rawPayload = parseJsonSafe(row.fee_raw_data || row.raw_payload, {
    order_id: cleanText(core.order_id || row.order_id),
    source_core: 'Finance Core'
  })
  return {
    order_id: cleanText(core.order_id || row.order_id),
    finance_needs_resync: true,
    finance_sync_status: cleanText(core.finance_sync_status || row.finance_sync_status || reason || 'missing'),
    finance_source: cleanText(core.finance_source || row.finance_source || row.fee_source || 'missing'),
    finance_confidence: cleanText(core.finance_confidence || row.finance_confidence || 'missing'),
    settlement_status: cleanText(row.settlement_status || core.settlement_status || row.profit_status || core.finance_sync_status),
    actual_income: numberOrNull(row.actual_income ?? row.actual_income_settlement ?? row.fee_detail_settlement),
    estimated_income: numberOrNull(row.estimated_income ?? row.settlement_total),
    settlement_total: numberOrNull(row.settlement_total ?? row.estimated_income),
    last_finance_synced_at: cleanText(row.last_finance_synced_at || row.fee_synced_at || row.fee_updated_at || row.source_updated_at),
    next_finance_retry_at: cleanText(row.next_finance_retry_at || row.next_retry_at),
    last_finance_error: cleanText(row.last_finance_error || row.finance_error || row.last_fee_error),
    raw_payload: rawPayload
  }
}

function trackingQueuePayload(row = {}, core = {}, reason = '') {
  const rawStatus = cleanText(row.tracking_sync_status || core.tracking_sync_status).toLowerCase()
  const retryStatus = reason === 'tracking_events_empty' || reason === 'tracking_stale_after_status_update'
    ? 'stale'
    : reason === 'tracking_number_missing'
      ? 'missing'
      : reason
  const trackingStatus = TRACKING_RESYNC_STATUSES.has(rawStatus) ? rawStatus : retryStatus
  return {
    order_id: cleanText(core.order_id || row.order_id),
    tracking_needs_resync: true,
    tracking_sync_status: cleanText(trackingStatus || 'missing'),
    tracking_number: cleanText(core.tracking_number || row.tracking_number || row.tracking_core_tracking_number) || null,
    carrier: cleanText(row.carrier || row.shipping_carrier || row.tracking_core_logistics_provider),
    events: trackingEventsFromRow(row),
    last_tracking_synced_at: cleanText(row.last_tracking_synced_at || row.tracking_last_sync_at || row.tracking_core_last_sync_at),
    next_tracking_retry_at: cleanText(row.next_tracking_retry_at || row.next_retry_at),
    last_tracking_error: cleanText(row.last_tracking_error || row.tracking_last_error || row.tracking_core_last_error),
    raw_payload: parseJsonSafe(row.tracking_raw_payload, {
      order_id: cleanText(core.order_id || row.order_id),
      source_core: 'Tracking Core'
    })
  }
}

function evaluateLabel(row = {}, core = {}) {
  const status = cleanText(row.label_status || core.label_status || core.label_sync_status).toLowerCase()
  const filePath = cleanText(row.label_file_path || core.label_file_path)
  const labelValid = core.label_valid === true || row.label_valid === true
  const reason = cleanText(row.label_reason || core.label_reason || row.last_label_error || core.last_label_error)
  const tracking = hasRealTracking(row, core)
  if (!tracking && ['not_ready', 'missing_file'].includes(status)) return { eligible: false, reason: 'tracking_number_missing' }
  if (LABEL_RETRY_STATUSES.has(status)) return { eligible: true, reason: status || 'label_status_retry' }
  if ((!filePath || !labelValid) && tracking) return { eligible: true, reason: filePath ? 'label_file_invalid_with_tracking' : 'label_file_path_missing_with_tracking' }
  if (reason && /(retry|not_ready|failed|error|pending_retry|document_generating)/i.test(reason)) {
    return { eligible: true, reason: 'label_reason_retry' }
  }
  return { eligible: false, reason: tracking ? 'label_ready_or_not_requested' : 'tracking_number_missing' }
}

function evaluateFinance(row = {}, core = {}) {
  const status = cleanText(core.finance_sync_status || row.finance_sync_status).toLowerCase()
  const source = cleanText(core.finance_source || row.finance_source || row.fee_source).toLowerCase()
  const settlement = cleanText(row.settlement_status || core.settlement_status || row.profit_status || status).toLowerCase()
  const statusAt = timestampValue(statusUpdatedAt(row, core))
  const financeAt = timestampValue(row.last_finance_synced_at || row.fee_synced_at || row.fee_updated_at || row.source_updated_at)
  const terminal = terminalOrder(row, core)
  const confirmedMarketplaceFinance = (
    source.includes('tiktok_seller_center_finance_transaction')
    || source.includes('seller_center_finance_transaction')
    || source.includes('payment_api')
    || source.includes('order_fee_details')
  )
  if (core.finance_needs_resync === true || row.finance_needs_resync === true) return { eligible: true, reason: status || 'finance_needs_resync' }
  if (FINANCE_RESYNC_STATUSES.has(status)) return { eligible: true, reason: status }
  if (confirmedMarketplaceFinance && financeAt && (!statusAt || financeAt >= statusAt)) return { eligible: false, reason: 'finance_confirmed' }
  if (source.includes('cost_setting') || source.includes('cost settings')) return { eligible: true, reason: 'cost_setting_fallback' }
  if (settlement === 'pending_settlement' || settlement === 'pending_return_settlement') return { eligible: true, reason: settlement }
  if (terminal && (!financeAt || (statusAt && financeAt < statusAt))) return { eligible: true, reason: 'terminal_finance_stale' }
  return { eligible: false, reason: status === 'complete' ? 'finance_confirmed' : 'finance_not_requested' }
}

function evaluateTracking(row = {}, core = {}) {
  const status = cleanText(row.tracking_sync_status || core.tracking_sync_status).toLowerCase()
  const events = trackingEventsFromRow(row)
  const tracking = hasRealTracking(row, core)
  const statusAt = timestampValue(statusUpdatedAt(row, core))
  const trackingAt = timestampValue(row.last_tracking_synced_at || row.tracking_last_sync_at || row.tracking_core_last_sync_at)
  if (TRACKING_RESYNC_STATUSES.has(status)) return { eligible: true, reason: status }
  if (!tracking && !terminalOrder(row, core)) return { eligible: true, reason: 'tracking_number_missing' }
  if (tracking && events.length === 0) return { eligible: true, reason: 'tracking_events_empty' }
  if (statusAt && (!trackingAt || trackingAt < statusAt)) return { eligible: true, reason: 'tracking_stale_after_status_update' }
  return { eligible: false, reason: tracking ? 'tracking_ready' : 'terminal_without_tracking_retry' }
}

function evaluateDetail(row = {}, core = {}) {
  const status = cleanText(core.detail_sync_status || row.detail_sync_status).toLowerCase()
  const hasCustomer = hasRealValue(row.customer_name || row.customer_phone || core.customer_name || core.customer_phone)
  const customerPiiLocked = cleanText(core.platform || row.platform).toLowerCase() === 'tiktok'
  const itemCount = Number(row.item_count || row.items_count || 0) || 0
  const hasDetail = hasRealValue(row.seller_center_detail_url || row.detail_url_verified_at || row.source_updated_at)
  if (['missing', 'manual_required', 'failed'].includes(status)) return { eligible: true, reason: status || 'detail_sync_status_missing' }
  if (!customerPiiLocked && !hasCustomer) return { eligible: true, reason: 'customer_core_missing' }
  if (itemCount <= 0) return { eligible: true, reason: 'order_item_core_missing' }
  if (!hasDetail && cleanText(row.source_mode).toLowerCase() !== 'api') return { eligible: true, reason: 'detail_core_missing' }
  return { eligible: false, reason: 'detail_ready' }
}

export function selectedOrderSet(options = {}) {
  const selected = Array.isArray(options.selected_order_ids)
    ? options.selected_order_ids
    : readList(options.selected_order_ids || options.selectedOrderIds)
  return new Set(selected.map(cleanText).filter(Boolean))
}

export function evaluateManualDateScanRows(rows = [], options = {}) {
  const actionType = normalizeActionType(options.action_type)
  const platform = cleanText(options.platform).toLowerCase()
  const shop = defaultShopForPlatform(platform, options.shop)
  const dateField = normalizeDateField(options.date_field) || 'created_at'
  const selected = selectedOrderSet(options)
  const liveMode = options.dry_run === false
  const filteredRows = rows.filter(row => inDateRange(row, { ...options, date_field: dateField }))
  const labelQueue = []
  const financeQueue = []
  const trackingQueue = []
  const perOrder = []

  for (const row of filteredRows) {
    const core = normalizeOrderListRowForCore(row, {
      fee: {
        source: row.fee_source || row.finance_source,
        updated_at: row.fee_synced_at || row.last_finance_synced_at
      }
    })
    const orderId = cleanText(core.order_id || row.order_id)
    const checks = []
    if (actionType === ACTION_SCAN_ALL_ERRORS || actionType === ACTION_RETRY_LABEL) {
      const check = evaluateLabel(row, core)
      checks.push({ action: ACTION_RETRY_LABEL, check, queue: () => labelQueuePayload(row, core, check.reason) })
    }
    if (actionType === ACTION_SCAN_ALL_ERRORS || actionType === ACTION_SYNC_FINANCE) {
      const check = evaluateFinance(row, core)
      checks.push({ action: ACTION_SYNC_FINANCE, check, queue: () => financeQueuePayload(row, core, check.reason) })
    }
    if (actionType === ACTION_SCAN_ALL_ERRORS || actionType === ACTION_REFRESH_TRACKING) {
      const check = evaluateTracking(row, core)
      checks.push({ action: ACTION_REFRESH_TRACKING, check, queue: () => trackingQueuePayload(row, core, check.reason) })
    }
    if (actionType === ACTION_SCAN_ALL_ERRORS || actionType === ACTION_SYNC_DETAIL) {
      const check = evaluateDetail(row, core)
      checks.push({ action: ACTION_SYNC_DETAIL, check, queue: () => ({
        order_id: orderId,
        detail_needs_resync: true,
        detail_sync_status: cleanText(core.detail_sync_status || row.detail_sync_status || check.reason),
        raw_payload: parseJsonSafe(row.raw_payload, { order_id: orderId, source_core: 'Order Core' })
      }) })
    }
    if (actionType === ACTION_PULL_ORDERS) {
      checks.push({
        action: ACTION_PULL_ORDERS,
        check: { eligible: true, reason: 'manual_pull_orders_anchor' },
        queue: () => ({ order_id: orderId, pull_orders_anchor: true, source_core: 'Order Core' })
      })
    }
    if (actionType === ACTION_REFRESH_STATUS) {
      checks.push({
        action: ACTION_REFRESH_STATUS,
        check: { eligible: true, reason: 'manual_refresh_status_selected' },
        queue: () => ({ order_id: orderId, refresh_status: true, source_core: 'Order Core' })
      })
    }

    if (options.force && liveMode && selected.has(orderId)) {
      // Người vận hành đã chọn trực tiếp order_id và bật force thì vẫn phải queue runner để kiểm lại Core/readback.
      checks.forEach(item => {
        if (!item.check.eligible) item.check = { eligible: true, reason: 'force_selected_order' }
      })
    }
    const eligibleActions = checks.filter(item => item.check.eligible)
    const eligible = eligibleActions.length > 0
    if (eligible) {
      for (const item of eligibleActions) {
        const payload = item.queue()
        if (item.action === ACTION_RETRY_LABEL) labelQueue.push(payload)
        if (item.action === ACTION_SYNC_FINANCE) financeQueue.push(payload)
        if (item.action === ACTION_REFRESH_TRACKING) trackingQueue.push(payload)
      }
    }
    const firstAction = actionType === ACTION_SCAN_ALL_ERRORS
      ? eligibleActions.map(item => item.action).join(',') || 'none'
      : actionType
    const skipReason = eligible
      ? ''
      : (checks.map(item => item.check.reason).filter(Boolean).join('; ') || 'not_eligible')
    perOrder.push({
      order_id: orderId,
      action: firstAction,
      eligible,
      selected_for_live: liveMode && selected.has(orderId),
      skip_reason: skipReason,
      source_core: sourceCoreForAction(actionType),
      current_status: cleanText(core.display_status_vi || core.order_status_core || row.marketplace_status || row.oms_status || row.shipping_status),
      runner_api_path: actionPath(platform, shop, actionType === ACTION_SCAN_ALL_ERRORS ? firstAction.split(',')[0] : actionType),
      action_path: actionPath(platform, shop, actionType === ACTION_SCAN_ALL_ERRORS ? firstAction.split(',')[0] : actionType)
    })
  }

  const selectedEligible = perOrder.filter(row => row.eligible && (!liveMode || selected.has(row.order_id)))
  return {
    status: 'ok',
    date_scan: true,
    dry_run: options.dry_run !== false,
    action_type: actionType,
    platform,
    shop,
    from_date: normalizeDate(options.from || options.from_date),
    to_date: normalizeDate(options.to || options.to_date),
    date_field: dateField,
    limit: Number(options.limit || filteredRows.length || 0) || 0,
    total_orders_in_date_range: filteredRows.length,
    eligible_count: liveMode ? selectedEligible.length : perOrder.filter(row => row.eligible).length,
    skipped_count: filteredRows.length - (liveMode ? selectedEligible.length : perOrder.filter(row => row.eligible).length),
    selected_order_ids: [...selected],
    selected_eligible_order_ids: selectedEligible.map(row => row.order_id),
    per_order: perOrder,
    details: perOrder,
    label_retry_queue: labelQueue,
    finance_resync_queue: financeQueue,
    tracking_resync_queue: trackingQueue
  }
}
