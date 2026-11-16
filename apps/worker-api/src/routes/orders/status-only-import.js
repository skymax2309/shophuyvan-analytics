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

export function isMoneyChanged(existingVal, incomingVal) {
  if (incomingVal === undefined) return false
  if (incomingVal === null) return existingVal !== null && existingVal !== undefined
  if (existingVal === null || existingVal === undefined) return true
  return Math.abs(Number(existingVal) - Number(incomingVal)) > 0.01
}

// Source revision is metadata, not a workflow or finance mutation. Persist
// a genuinely newer full-import version once so the next incremental fetch
// does not re-import the same remote version forever (PHANTOM_REIMPORT).
// The OMS uses Asia/Bangkok (+07:00) for SQL-style wall-clock timestamps.
// Unknown/unparseable revisions are not used to force writes.
export function isSourceTimestampAdvanced(storedValue, incomingValue) {
  const stored = cleanOrderText(storedValue)
  const incoming = cleanOrderText(incomingValue)
  if (!incoming || incoming === stored) return false
  const parse = value => {
    const sqlLocal = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(value)
    return Date.parse(sqlLocal ? `${value.replace(' ', 'T')}+07:00` : value)
  }
  const newMs = parse(incoming)
  if (!Number.isFinite(newMs)) return false
  if (!stored) return true
  const oldMs = parse(stored)
  return !Number.isFinite(oldMs) || newMs > oldMs
}
export function isOrderRowChanged(existingRow, incomingOrder = {}, statusOnly = false, workflowStatus = {}, carrier = '', tracking = '', orderType = '') {
  if (!existingRow) return true
  const incomingShipping = cleanOrderText(workflowStatus.shipping || incomingOrder.shipping_status)
  const incomingOms = cleanOrderText(workflowStatus.oms || incomingOrder.oms_status)
  const incomingType = cleanOrderText(orderType || incomingOrder.order_type).toLowerCase()
  const incomingTracking = cleanOrderText(tracking || incomingOrder.tracking_number)
  const incomingCarrier = cleanOrderText(carrier || incomingOrder.shipping_carrier)
  const incomingCancel = cleanOrderText(incomingOrder.cancel_reason)

  if (cleanOrderText(existingRow.shipping_status) !== incomingShipping) return true
  if (cleanOrderText(existingRow.oms_status) !== incomingOms) return true
  if (incomingType && cleanOrderText(existingRow.order_type).toLowerCase() !== incomingType) return true
  if (incomingTracking && cleanOrderText(existingRow.tracking_number) !== incomingTracking) return true
  if (incomingCarrier && cleanOrderText(existingRow.shipping_carrier) !== incomingCarrier) return true
  if (incomingCancel && cleanOrderText(existingRow.cancel_reason) !== incomingCancel) return true

  if (!statusOnly) {
    if (isSourceTimestampAdvanced(existingRow.source_updated_at, incomingOrder.source_updated_at || incomingOrder.sourceUpdatedAt)) return true
    // Parity for all persisted financial fields
    const financeFields = [
      'revenue', 'raw_revenue', 'cost_invoice', 'cost_real', 'fee',
      'profit_invoice', 'profit_real', 'tax_flat', 'tax_income',
      'fee_platform', 'fee_payment', 'fee_affiliate', 'fee_ads', 'fee_piship', 'fee_service', 'fee_packaging', 'fee_operation', 'fee_labor',
      'return_fee', 'discount_shop', 'discount_shopee', 'discount_combo', 'shipping_return_fee'
    ]
    for (const f of financeFields) {
      if (isMoneyChanged(existingRow[f], incomingOrder[f])) {
        return true
      }
    }

    if (incomingOrder.customer_name && cleanOrderText(existingRow.customer_name) !== cleanOrderText(incomingOrder.customer_name)) return true
    if (incomingOrder.buyer_id && cleanOrderText(existingRow.buyer_id) !== cleanOrderText(incomingOrder.buyer_id)) return true
    if (incomingOrder.buyer_username && cleanOrderText(existingRow.buyer_username) !== cleanOrderText(incomingOrder.buyer_username)) return true
    if (incomingOrder.payment_method && cleanOrderText(existingRow.payment_method) !== cleanOrderText(incomingOrder.payment_method)) return true
    if (incomingOrder.payment_time && cleanOrderText(existingRow.payment_time) !== cleanOrderText(incomingOrder.payment_time)) return true
    if (incomingOrder.customer_note && cleanOrderText(existingRow.customer_note) !== cleanOrderText(incomingOrder.customer_note)) return true
  }

  return false
}

export function parseItemQty(qty) {
  if (qty === undefined || qty === null || qty === '') return 1
  const n = Number(qty)
  return isNaN(n) ? 1 : n
}

export function canonicalItemSignature(item = {}) {
  const rev = item.revenue_line ?? item.price ?? 0
  const qty = parseItemQty(item.qty)
  return [
    cleanOrderText(item.sku || ''),
    cleanOrderText(item.variation_name || ''),
    cleanOrderText(item.product_name || ''),
    qty,
    Math.round(Number(rev) * 100) / 100,
    Math.round(Number(item.cost_real || 0) * 100) / 100,
    Math.round(Number(item.cost_invoice || 0) * 100) / 100,
    cleanOrderText(item.image_url || '')
  ].join('||')
}

export function mergeOrderItems(existingItems = [], incomingItems = [], isSnapshot = false) {
  if (!incomingItems || incomingItems.length === 0) return existingItems
  if (isSnapshot) return incomingItems
  // Partial / delta update: incoming items update or add to existing items; other existing items are preserved.
  const itemMap = new Map()
  for (const item of existingItems) {
    const key = `${cleanOrderText(item.sku || '')}__${cleanOrderText(item.variation_name || '')}`
    itemMap.set(key, item)
  }
  for (const item of incomingItems) {
    const key = `${cleanOrderText(item.sku || '')}__${cleanOrderText(item.variation_name || '')}`
    const existing = itemMap.get(key)
    if (existing) {
      itemMap.set(key, { ...existing, ...item })
    } else {
      itemMap.set(key, item)
    }
  }
  return [...itemMap.values()]
}

export function areOrderItemsChanged(existingItems = [], incomingItems = []) {
  if (!incomingItems || incomingItems.length === 0) return false
  if (existingItems.length !== incomingItems.length) return true
  const existingSigs = existingItems.map(canonicalItemSignature).sort()
  const incomingSigs = incomingItems.map(canonicalItemSignature).sort()
  for (let i = 0; i < existingSigs.length; i++) {
    if (existingSigs[i] !== incomingSigs[i]) return true
  }
  return false
}

export async function loadExistingOrderItems(env, orderIds = []) {
  const ids = [...new Set(orderIds.map(cleanOrderText).filter(Boolean))]
  if (!ids.length) return new Map()
  const map = new Map()
  for (const id of ids) map.set(id, [])
  const BATCH = 50
  for (let i = 0; i < ids.length; i += BATCH) {
    const chunk = ids.slice(i, i + BATCH)
    const placeholders = chunk.map(() => '?').join(',')
    const res = await env.DB.prepare(`
      SELECT order_id, sku, variation_name, product_name, qty, revenue_line, cost_real, cost_invoice, image_url
      FROM order_items
      WHERE order_id IN (${placeholders})
    `).bind(...chunk).all()
    const rows = Array.isArray(res?.results) ? res.results : []
    for (const r of rows) {
      const oid = cleanOrderText(r.order_id)
      if (map.has(oid)) map.get(oid).push(r)
    }
  }
  return map
}

export async function loadExistingWorkflowRows(env, chunk = []) {
  const orderIds = [...new Set(chunk.map(order => cleanOrderText(order.order_id)).filter(Boolean))]
  if (!orderIds.length) return new Map()
  const placeholders = orderIds.map(() => '?').join(',')
  const result = await env.DB.prepare(`
    SELECT order_id, oms_status, shipping_status, order_type, tracking_number, shipping_carrier,
           revenue, raw_revenue, cost_invoice, cost_real, fee,
           profit_invoice, profit_real, tax_flat, tax_income,
           fee_platform, fee_payment, fee_affiliate, fee_ads, fee_piship, fee_service, fee_packaging, fee_operation, fee_labor,
           return_fee, discount_shop, discount_shopee, discount_combo, shipping_return_fee,
           customer_name, buyer_id, buyer_username, payment_method, payment_time, customer_note, cancel_reason,
           source_updated_at, last_status_sync_at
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
  const result = await env.DB.prepare(`
    UPDATE orders_v2
    SET last_status_sync_at = datetime('now', '+7 hours'),
        last_status_sync_status = 'ok',
        last_status_sync_error = ''
    WHERE order_id IN (${placeholders})
      AND (
        COALESCE(last_status_sync_status, '') != 'ok'
        OR COALESCE(last_status_sync_at, '') = ''
        OR COALESCE(last_status_sync_at, '') < datetime('now', '+6 hours')
      )
  `).bind(...orderIds).run()
  return result?.meta?.changes ?? orderIds.length
}
