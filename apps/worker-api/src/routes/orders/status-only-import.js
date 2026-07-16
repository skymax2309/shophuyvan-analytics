import { cleanOrderText } from './status-workflow.js'

export function statusOnlyQueueSkipped(scanned = 0) {
  return {
    eligible_count: 0,
    queued_jobs: 0,
    queued_orders: 0,
    orders: [],
    scanned,
    skipped: scanned,
    status_only_skipped: true,
    reason: 'status_only_action_separation'
  }
}

export function partitionStatusOnlyOrders(chunk = [], existingRows = new Map()) {
  const existingOrders = []
  const missingOrderIds = []
  for (const order of chunk) {
    const orderId = cleanOrderText(order?.order_id)
    if (!orderId) continue
    if (existingRows.has(orderId)) existingOrders.push(order)
    else missingOrderIds.push(orderId)
  }
  return { existingOrders, missingOrderIds }
}

export async function loadExistingWorkflowRows(env, chunk = []) {
  const orderIds = [...new Set(chunk.map(order => cleanOrderText(order.order_id)).filter(Boolean))]
  if (!orderIds.length) return new Map()
  const placeholders = orderIds.map(() => '?').join(',')
  const result = await env.DB.prepare(`
    SELECT order_id, oms_status, shipping_status, order_type, tracking_number, shipping_carrier
    FROM orders_v2
    WHERE order_id IN (${placeholders})
  `).bind(...orderIds).all()
  const rows = Array.isArray(result?.results) ? result.results : []
  return new Map(rows.map(row => [cleanOrderText(row.order_id), row]))
}

export async function markStatusOnlySyncAttempt(env, chunk = []) {
  const orderIds = [...new Set(chunk.map(order => cleanOrderText(order.order_id)).filter(Boolean))]
  if (!orderIds.length) return 0
  const placeholders = orderIds.map(() => '?').join(',')
  await env.DB.prepare(`
    UPDATE orders_v2
    SET last_status_sync_at = datetime('now', '+7 hours'),
        last_status_sync_status = 'ok',
        last_status_sync_error = ''
    WHERE order_id IN (${placeholders})
  `).bind(...orderIds).run()
  return orderIds.length
}
