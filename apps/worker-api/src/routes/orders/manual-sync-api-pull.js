import { syncApiOrders } from '../api/index.js'

const ACTION_PULL_ORDERS = 'pull_orders'

function cleanText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim()
}

function sourceCoreForAction(actionType) {
  if (actionType === ACTION_PULL_ORDERS) return 'Order Core + Order Item Core + Status Core + Tracking Core + Finance Core'
  return 'Order Core'
}

function normalizeDate(value) {
  const text = cleanText(value)
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : ''
}

function daysFromRange(from = '', to = '') {
  const start = normalizeDate(from)
  const end = normalizeDate(to)
  if (!start || !end) return 3
  const startDate = new Date(`${start}T00:00:00Z`)
  const endDate = new Date(`${end}T00:00:00Z`)
  if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) return 3
  const diffDays = Math.floor((endDate.getTime() - startDate.getTime()) / 86400000) + 1
  return Math.max(1, Math.min(diffDays, 30))
}

export async function runApiPullOrders(env, cors, options = {}, routing = {}) {
  const apiResult = await syncApiOrders(env, cors, {
    platform: options.platform,
    shop: options.shop,
    days: daysFromRange(options.from, options.to),
    limit: Math.max(1, Math.min(Number(options.limit || 40) || 40, 100)),
    fetch_fees: false,
    fetch_tracking: options.platform === 'lazada',
    suppress_push: true
  })
  const errors = Array.isArray(apiResult.errors) ? apiResult.errors : []
  const status = errors.length ? 'failed' : 'completed'
  return {
    status: errors.length ? 'error' : 'ok',
    dry_run: false,
    date_scan: true,
    action_type: ACTION_PULL_ORDERS,
    platform: options.platform,
    shop: options.shop,
    from_date: options.from,
    to_date: options.to,
    date_field: options.date_field,
    selected_order_ids: options.selected_order_ids,
    selected_eligible_order_ids: options.selected_order_ids,
    result_status: status,
    api_path: '/api/orders/sync-api-orders',
    runner_api_path: 'Open Platform / Worker API -> Core',
    source_routing: routing,
    total_orders_in_date_range: options.selected_order_ids.length,
    eligible_count: options.selected_order_ids.length,
    skipped_count: 0,
    fetched: Number(apiResult.fetched || 0) || 0,
    imported_orders: Number(apiResult.imported_orders || 0) || 0,
    imported_items: Number(apiResult.imported_items || 0) || 0,
    updated: (apiResult.shops || []).reduce((sum, row) => sum + (Number(row.updated || 0) || 0), 0),
    errors,
    jobs: [],
    core_readback: {
      source_core: sourceCoreForAction(ACTION_PULL_ORDERS),
      fetched: Number(apiResult.fetched || 0) || 0,
      imported_orders: Number(apiResult.imported_orders || 0) || 0,
      imported_items: Number(apiResult.imported_items || 0) || 0,
      api_status: apiResult.status
    },
    api_result: apiResult,
    message: errors.length
      ? 'Open Platform/API pull_orders kết thúc lỗi; không dùng Chrome fallback cho shop API.'
      : 'Open Platform/API pull_orders đã chạy xong và ghi về Core.'
  }
}
