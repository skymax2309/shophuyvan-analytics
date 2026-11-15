export function buildOrdersJsonHeaders(cors = {}, extra = {}) {
  return {
    ...cors,
    'Cache-Control': 'no-store',
    ...extra
  }
}

export function ordersRequestId(request) {
  const headerId = request.headers.get('X-Request-Id')
  if (headerId) return headerId.slice(0, 120)
  return `orders-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

export function ordersErrorResponse(error, cors, requestId, status = 500) {
  const message = error?.message || String(error || 'Không rõ lỗi')
  // Missing schema objects are deterministic until migration/deployment fixes
  // the DB. Advertising them as retryable amplifies readback polling without
  // changing the outcome. Keep quota/timeout/lock errors retryable.
  const retryable = !/\b(?:no such table|no such column|has no column named)\b/i.test(message)
  console.error('[OMS orders] fetch failed', { requestId, message })
  return Response.json({
    status: 'error',
    error: 'oms_orders_fetch_failed',
    message: 'Không tải được danh sách đơn.',
    detail: message,
    request_id: requestId,
    retryable
  }, {
    status,
    headers: buildOrdersJsonHeaders(cors, {
      'X-Request-Id': requestId,
      'X-OMS-Error': 'orders_fetch_failed'
    })
  })
}

export function cleanYmdParam(value) {
  const text = String(value || '').trim()
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : ''
}

export function addDaysYmd(ymd, days = 1) {
  const [year, month, day] = String(ymd || '').split('-').map(Number)
  if (!year || !month || !day) return ymd
  const date = new Date(Date.UTC(year, month - 1, day + days))
  return date.toISOString().slice(0, 10)
}
