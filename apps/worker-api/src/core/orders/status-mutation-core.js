import {
  isOperationalPendingStatus,
  normalizeOrderStatusPair,
  normalizeOrderStatusText,
  orderStatusParent,
  orderTypeFromStatus
} from './status-core.js'
import { resolveOrderAuditDatabase } from './order-audit-database-core.js'

function cleanText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim()
}

function compactJson(value) {
  try {
    return JSON.stringify(value ?? {}).slice(0, 16000)
  } catch {
    return '{}'
  }
}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object || {}, key)
}

function currentWorkflowState(row = {}) {
  return {
    oms_status: cleanText(row.oms_status),
    shipping_status: cleanText(row.shipping_status),
    tracking_number: cleanText(row.tracking_number),
    order_type: cleanText(row.order_type).toLowerCase() || 'normal'
  }
}

export function shouldPersistNormalizedOrderType(row = {}, nextOrderType = '') {
  // `currentWorkflowState` có fallback `normal` cho nghiệp vụ, nhưng write Core
  // phải nhìn giá trị đang lưu thật để sửa lịch sử bị trống mà không bỏ qua update.
  const storedOrderType = cleanText(row.order_type).toLowerCase()
  const normalizedNextOrderType = cleanText(nextOrderType).toLowerCase()
  return Boolean(normalizedNextOrderType) && storedOrderType !== normalizedNextOrderType
}

export function normalizeRequestedWorkflowChange(requested = {}) {
  const hasOms = hasOwn(requested, 'oms_status') && cleanText(requested.oms_status)
  const hasShipping = hasOwn(requested, 'shipping_status') && cleanText(requested.shipping_status)
  if (!hasOms && !hasShipping) return { oms_status: '', shipping_status: '' }
  if (hasOms) {
    const normalized = normalizeOrderStatusPair(requested.oms_status, hasShipping ? requested.shipping_status : '')
    return {
      oms_status: cleanText(normalized.oms || requested.oms_status),
      shipping_status: cleanText(normalized.shipping || requested.shipping_status)
    }
  }
  const shipping = cleanText(requested.shipping_status)
  return {
    oms_status: cleanText(orderStatusParent(shipping)),
    shipping_status: shipping
  }
}

function orderStateBucket(row = {}) {
  return [
    row.oms_status,
    row.shipping_status,
    row.order_type
  ].map(value => cleanText(value).toUpperCase()).join(' ')
}

const KNOWN_WORKFLOW_PARENTS = new Set([
  'UNPAID',
  'PENDING',
  'SHIPPING',
  'COMPLETED',
  'CANCELLED',
  'RETURN'
])

function normalizedWorkflowParent(value = '') {
  const parent = normalizeOrderStatusText(orderStatusParent(value) || value)
  return KNOWN_WORKFLOW_PARENTS.has(parent) ? parent : ''
}

function workflowParentFromState(row = {}) {
  const type = cleanText(row.order_type).toLowerCase()
  const shippingParent = normalizedWorkflowParent(row.shipping_status)
  const omsParent = normalizedWorkflowParent(row.oms_status)
  if (shippingParent === 'RETURN' || shippingParent === 'CANCELLED') return shippingParent
  if (omsParent === 'RETURN' || omsParent === 'CANCELLED') return omsParent
  if (type === 'return' && (shippingParent === 'COMPLETED' || omsParent === 'COMPLETED' || (!shippingParent && !omsParent))) {
    return 'RETURN'
  }
  if (type === 'cancel' && (shippingParent === 'COMPLETED' || omsParent === 'COMPLETED' || (!shippingParent && !omsParent))) {
    return 'CANCELLED'
  }
  if (shippingParent) return shippingParent
  if (omsParent) return omsParent
  if (type === 'return') return 'RETURN'
  if (type === 'cancel') return 'CANCELLED'
  return ''
}

const PENDING_PROGRESS_RANK = {
  LOGISTICS_PENDING_ARRANGE: 1,
  READY_TO_SHIP: 1,
  LOGISTICS_REQUEST_CREATED: 2,
  PROCESSED: 2,
  LOGISTICS_PACKAGED: 3,
  ADVANCE_FULFILMENT: 3
}

const SHIPPING_PROGRESS_RANK = {
  SHIPPED: 1,
  TO_CONFIRM_RECEIVE: 2
}

const RETURN_PROGRESS_RANK = {
  RETURN: 1,
  TO_RETURN: 1,
  RETURN_REFUND: 1,
  FAILED_DELIVERY: 1,
  FAILED_DELIVERY_ATTEMPT: 1,
  RETURN_COMPLAINT: 2,
  LOGISTICS_IN_RETURN: 2,
  LOGISTICS_RETURNED_BY_SHIPPER: 3,
  LOGISTICS_RETURN_PACKAGE_RECEIVED: 4,
  LOGISTICS_LOST: 4
}

function workflowChildRank(parent = '', shippingStatus = '') {
  const parentKey = cleanText(parent).toUpperCase()
  const shippingKey = normalizeOrderStatusText(shippingStatus)
  if (!shippingKey) return 0
  if (parentKey === 'PENDING') return PENDING_PROGRESS_RANK[shippingKey] || 0
  if (parentKey === 'SHIPPING') return SHIPPING_PROGRESS_RANK[shippingKey] || 0
  if (parentKey === 'RETURN') return RETURN_PROGRESS_RANK[shippingKey] || 0
  return 0
}

export function preserveMarketplaceWorkflowProgress(row = {}, next = {}) {
  const beforeParent = workflowParentFromState(row)
  const nextParent = workflowParentFromState(next)
  if (!beforeParent || !nextParent || beforeParent !== nextParent) return next
  const beforeRank = workflowChildRank(beforeParent, row.shipping_status)
  const nextRank = workflowChildRank(nextParent, next.shipping_status)
  if (beforeRank > nextRank) {
    return {
      ...next,
      oms_status: cleanText(row.oms_status) || cleanText(next.oms_status),
      shipping_status: cleanText(row.shipping_status) || cleanText(next.shipping_status)
    }
  }
  return next
}

export function guardAutoPackagingEvidenceTransition(row = {}) {
  const text = orderStateBucket(row)
  if (!cleanText(row.order_id)) return { ok: false, reason: 'order_not_found' }
  if (text.includes('RETURN') || text.includes('REFUND') || text.includes('FAILED_DELIVERY') || text.includes('TO_RETURN')) {
    return { ok: false, reason: 'return_workflow_cannot_auto_pack' }
  }
  if (text.includes('CANCEL')) return { ok: false, reason: 'cancelled_workflow_cannot_auto_pack' }
  if (text.includes('COMPLETED')) return { ok: false, reason: 'completed_workflow_cannot_auto_pack' }
  if (text.includes('SHIPPING') || text.includes('SHIPPED') || text.includes('TO_CONFIRM_RECEIVE')) {
    return { ok: false, reason: 'shipping_workflow_cannot_auto_pack' }
  }
  if (
    isOperationalPendingStatus(row.oms_status, row.shipping_status)
    || normalizeOrderStatusText(row.shipping_status) === 'LOGISTICS_PACKAGED'
    || normalizeOrderStatusText(row.shipping_status) === 'ADVANCE_FULFILMENT'
  ) {
    return { ok: true }
  }
  return { ok: false, reason: 'non_operational_pending_cannot_auto_pack' }
}

export function guardMarketplaceWorkflowRollback(row = {}, next = {}) {
  if (!cleanText(row.order_id)) return { ok: false, reason: 'order_not_found' }
  const beforeParent = workflowParentFromState(row)
  const nextParent = workflowParentFromState(next)
  if (!beforeParent || !nextParent) return { ok: true }
  if (beforeParent === 'RETURN' && nextParent !== 'RETURN') {
    return { ok: false, reason: 'return_workflow_cannot_rollback' }
  }
  if (beforeParent === 'CANCELLED' && nextParent !== 'CANCELLED') {
    return { ok: false, reason: 'cancelled_workflow_cannot_rollback' }
  }
  if (beforeParent === 'COMPLETED' && nextParent !== 'COMPLETED' && nextParent !== 'RETURN') {
    return { ok: false, reason: 'completed_workflow_cannot_rollback' }
  }
  if (beforeParent === 'SHIPPING' && nextParent === 'PENDING') {
    return { ok: false, reason: 'shipping_workflow_cannot_rollback_to_pending' }
  }
  return { ok: true }
}

export async function ensureOrderWorkflowMutationAuditTable(env) {
  const auditDb = resolveOrderAuditDatabase(env)
  if (!auditDb) throw new Error('order_audit_database_unavailable')
  await auditDb.prepare(`
    CREATE TABLE IF NOT EXISTS order_workflow_mutation_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id TEXT NOT NULL,
      mutation_source TEXT DEFAULT '',
      mutation_reason TEXT DEFAULT '',
      mutation_status TEXT DEFAULT 'applied',
      block_reason TEXT DEFAULT '',
      previous_oms_status TEXT DEFAULT '',
      previous_shipping_status TEXT DEFAULT '',
      previous_tracking_number TEXT DEFAULT '',
      previous_order_type TEXT DEFAULT '',
      requested_oms_status TEXT DEFAULT '',
      requested_shipping_status TEXT DEFAULT '',
      requested_tracking_number TEXT DEFAULT '',
      next_oms_status TEXT DEFAULT '',
      next_shipping_status TEXT DEFAULT '',
      next_tracking_number TEXT DEFAULT '',
      next_order_type TEXT DEFAULT '',
      metadata_json TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now', '+7 hours'))
    )
  `).run()
  await auditDb.prepare(`
    CREATE INDEX IF NOT EXISTS idx_order_workflow_mutation_audit_order
    ON order_workflow_mutation_audit(order_id, created_at DESC)
  `).run()
}

async function appendOrderWorkflowAudit(env, payload = {}) {
  try {
    const auditDb = resolveOrderAuditDatabase(env)
    if (!auditDb) throw new Error('order_audit_database_unavailable')
    await ensureOrderWorkflowMutationAuditTable(env)
    await auditDb.prepare(`
      INSERT INTO order_workflow_mutation_audit (
        order_id,
        mutation_source,
        mutation_reason,
        mutation_status,
        block_reason,
        previous_oms_status,
        previous_shipping_status,
        previous_tracking_number,
        previous_order_type,
        requested_oms_status,
        requested_shipping_status,
        requested_tracking_number,
        next_oms_status,
        next_shipping_status,
        next_tracking_number,
        next_order_type,
        metadata_json
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      cleanText(payload.order_id),
      cleanText(payload.source),
      cleanText(payload.reason),
      cleanText(payload.status || 'applied'),
      cleanText(payload.block_reason),
      cleanText(payload.previous?.oms_status),
      cleanText(payload.previous?.shipping_status),
      cleanText(payload.previous?.tracking_number),
      cleanText(payload.previous?.order_type),
      cleanText(payload.requested?.oms_status),
      cleanText(payload.requested?.shipping_status),
      cleanText(payload.requested?.tracking_number),
      cleanText(payload.next?.oms_status),
      cleanText(payload.next?.shipping_status),
      cleanText(payload.next?.tracking_number),
      cleanText(payload.next?.order_type),
      compactJson(payload.metadata)
    ).run()
  } catch (error) {
    console.error('[ORDER_WORKFLOW_AUDIT]', error?.message || error)
  }
}

export async function mutateOrderWorkflowState(env, options = {}) {
  const orderId = cleanText(options.orderId)
  if (!orderId) return { ok: false, status: 'error', error: 'missing_order_id' }
  const requested = options.requested || {}
  const row = await env.DB.prepare(`
    SELECT *
    FROM orders_v2
    WHERE order_id = ?
    LIMIT 1
  `).bind(orderId).first()
  if (!row) return { ok: false, status: 'error', error: 'order_not_found', order_id: orderId }

  const before = currentWorkflowState(row)
  const requestedWorkflow = normalizeRequestedWorkflowChange(requested)
  const requestedTracking = hasOwn(requested, 'tracking_number') ? cleanText(requested.tracking_number) : undefined
  const statusRequested = Boolean(requestedWorkflow.oms_status || hasOwn(requested, 'shipping_status'))

  const next = { ...before }
  if (statusRequested) {
    if (requestedWorkflow.oms_status) next.oms_status = requestedWorkflow.oms_status
    if (hasOwn(requested, 'shipping_status')) next.shipping_status = requestedWorkflow.shipping_status
    next.order_type = orderTypeFromStatus({
      order_type: before.order_type,
      oms_status: next.oms_status,
      shipping_status: next.shipping_status
    }, before.order_type || 'normal')
  }
  if (requestedTracking !== undefined) next.tracking_number = requestedTracking

  if (typeof options.guard === 'function') {
    const decision = await options.guard({ row, before, next, requested, metadata: options.metadata || null })
    if (decision === false || decision?.ok === false) {
      await appendOrderWorkflowAudit(env, {
        order_id: orderId,
        source: options.source,
        reason: options.reason,
        status: 'blocked',
        block_reason: cleanText(decision?.reason || 'mutation_blocked'),
        previous: before,
        requested: {
          oms_status: requestedWorkflow.oms_status,
          shipping_status: hasOwn(requested, 'shipping_status') ? requestedWorkflow.shipping_status : '',
          tracking_number: requestedTracking
        },
        next,
        metadata: options.metadata
      })
      return { ok: false, status: 'blocked', reason: cleanText(decision?.reason || 'mutation_blocked'), order_id: orderId, row, before }
    }
  }

  const setClauses = []
  const bindValues = []
  const extraColumns = options.extraColumns || {}
  const extraRawSets = Array.isArray(options.extraRawSets) ? options.extraRawSets.filter(Boolean) : []

  if (statusRequested && next.oms_status !== before.oms_status) {
    setClauses.push('oms_status = ?')
    bindValues.push(next.oms_status)
  }
  if (hasOwn(requested, 'shipping_status') && next.shipping_status !== before.shipping_status) {
    setClauses.push('shipping_status = ?')
    bindValues.push(next.shipping_status)
  }
  if (statusRequested && shouldPersistNormalizedOrderType(row, next.order_type)) {
    setClauses.push('order_type = ?')
    bindValues.push(next.order_type)
  }
  if (requestedTracking !== undefined && next.tracking_number !== before.tracking_number) {
    setClauses.push('tracking_number = ?')
    bindValues.push(next.tracking_number)
  }

  for (const [column, value] of Object.entries(extraColumns)) {
    const nextValue = cleanText(value)
    if (cleanText(row[column]) === nextValue) continue
    setClauses.push(`${column} = ?`)
    bindValues.push(nextValue)
  }

  if (!setClauses.length && !extraRawSets.length) {
    const auditRecorded = options.auditNoChange === true
    if (auditRecorded) {
      await appendOrderWorkflowAudit(env, {
        order_id: orderId,
        source: options.source,
        reason: options.reason,
        status: 'skipped_no_change',
        previous: before,
        requested: {
          oms_status: requestedWorkflow.oms_status,
          shipping_status: hasOwn(requested, 'shipping_status') ? requestedWorkflow.shipping_status : '',
          tracking_number: requestedTracking
        },
        next: before,
        metadata: options.metadata
      })
    }
    return { ok: true, status: 'skipped_no_change', changed: false, audit_recorded: auditRecorded, order_id: orderId, row, before, after: before }
  }

  setClauses.push(...extraRawSets)
  if (options.touchOmsUpdatedAt !== false) setClauses.push(`oms_updated_at = datetime('now', '+7 hours')`)

  await env.DB.prepare(`
    UPDATE orders_v2
    SET ${setClauses.join(', ')}
    WHERE order_id = ?
  `).bind(...bindValues, orderId).run()

  const updatedRow = await env.DB.prepare(`
    SELECT *
    FROM orders_v2
    WHERE order_id = ?
    LIMIT 1
  `).bind(orderId).first()
  const after = currentWorkflowState(updatedRow || row)

  await appendOrderWorkflowAudit(env, {
    order_id: orderId,
    source: options.source,
    reason: options.reason,
    status: 'applied',
    previous: before,
    requested: {
      oms_status: requestedWorkflow.oms_status,
      shipping_status: hasOwn(requested, 'shipping_status') ? requestedWorkflow.shipping_status : '',
      tracking_number: requestedTracking
    },
    next: after,
    metadata: options.metadata
  })

  return {
    ok: true,
    status: 'applied',
    changed: true,
    order_id: orderId,
    previousRow: row,
    row: updatedRow || row,
    before,
    after
  }
}
