const ACTIVE_JOB_STATUSES = [
  'pending',
  'queued',
  'picked',
  'browser_launch_requested',
  'browser_launched',
  'login_checking',
  'running',
  'processing'
]

function cleanText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim()
}

function normalize(value) {
  return cleanText(value).toLowerCase()
}

function parseJobPayload(value) {
  if (!value) return {}
  if (typeof value === 'object') return value
  try {
    return JSON.parse(String(value))
  } catch {
    return {}
  }
}

function listFromValue(value) {
  if (!Array.isArray(value)) return []
  return value.map(item => {
    if (typeof item === 'object' && item) {
      return cleanText(item.order_id || item.order_sn || item.order_no || item.orderNo)
    }
    return cleanText(item)
  }).filter(Boolean)
}

export function jobPayloadOrderIds(payload = {}) {
  return [...new Set([
    ...listFromValue(payload.order_ids),
    ...listFromValue(payload.orderIds),
    ...listFromValue(payload.selected_order_ids),
    ...listFromValue(payload.selectedOrderIds),
    ...listFromValue(payload.orders),
    cleanText(payload.order_id || payload.orderId || payload.order_no || payload.orderNo)
  ].filter(Boolean))].sort()
}

function sameList(left = [], right = []) {
  if (left.length !== right.length) return false
  return left.every((value, index) => value === right[index])
}

function dateScope(payload = {}, row = {}) {
  return {
    from: cleanText(payload.from || payload.from_date || row.from_date),
    to: cleanText(payload.to || payload.to_date || row.to_date),
    date_field: cleanText(payload.date_field || payload.dateField)
  }
}

function actionTypeFrom(payload = {}, fallback = '') {
  return normalize(payload.action_type || payload.actionType || fallback)
}

export function isDuplicateJobPayload(candidate = {}, existing = {}) {
  const candidatePayload = parseJobPayload(candidate.payload)
  const existingPayload = parseJobPayload(existing.payload)
  if (normalize(candidate.platform) !== normalize(existing.platform)) return false
  if (normalize(candidate.shop) !== normalize(existing.shop_name || existing.shop)) return false
  if (normalize(candidate.taskType || candidate.task_type) !== normalize(existing.task_type)) return false
  if (actionTypeFrom(candidatePayload, candidate.actionType) !== actionTypeFrom(existingPayload, existing.task_type)) return false

  const candidateIds = jobPayloadOrderIds(candidatePayload)
  const existingIds = jobPayloadOrderIds(existingPayload)
  if (candidateIds.length || existingIds.length) {
    return sameList(candidateIds, existingIds)
  }

  const candidateDate = dateScope(candidatePayload, {
    from_date: candidate.fromDate,
    to_date: candidate.toDate
  })
  const existingDate = dateScope(existingPayload, existing)
  return candidateDate.from === existingDate.from
    && candidateDate.to === existingDate.to
    && candidateDate.date_field === existingDate.date_field
}

export async function findActiveDuplicateJob(env, candidate = {}) {
  const platform = normalize(candidate.platform)
  const shop = normalize(candidate.shop)
  const taskType = cleanText(candidate.taskType || candidate.task_type)
  if (!platform || !shop || !taskType) return null
  const placeholders = ACTIVE_JOB_STATUSES.map(() => '?').join(',')
  const { results } = await env.DB.prepare(`
    SELECT id, status, platform, shop_name, task_type, from_date, to_date, payload, created_at
    FROM jobs
    WHERE LOWER(COALESCE(platform, '')) = ?
      AND LOWER(COALESCE(shop_name, '')) = ?
      AND task_type = ?
      AND status IN (${placeholders})
    ORDER BY id DESC
    LIMIT 25
  `).bind(platform, shop, taskType, ...ACTIVE_JOB_STATUSES).all()

  return (results || []).find(row => isDuplicateJobPayload(candidate, row)) || null
}

export function duplicateJobReference(row, fallback = {}) {
  if (!row) return null
  return {
    id: row.id,
    shop: cleanText(row.shop_name || fallback.shop),
    platform: cleanText(row.platform || fallback.platform),
    task_type: cleanText(row.task_type || fallback.taskType),
    action_type: cleanText(fallback.actionType),
    status: cleanText(row.status),
    deduped: true
  }
}
