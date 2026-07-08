const ORDER_TIME_FIELDS = [
  'order_date',
  'order_created_at',
  'created_at',
  'created_time',
  'create_time'
]

const DEADLINE_FIELDS = [
  'ship_by_date',
  'shipping_deadline',
  'fulfillment_deadline',
  'pickup_deadline',
  'latest_ship_time',
  'latest_ship_at',
  'ship_before',
  'deadline_at',
  'due_at'
]

const UPDATE_FIELDS = [
  'source_updated_at',
  'oms_updated_at',
  'updated_at',
  'last_sync_at'
]

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#039;'
  })[ch])
}

function firstValue(order, fields) {
  for (const field of fields) {
    const value = order?.[field]
    if (value !== null && value !== undefined && String(value).trim() !== '') return value
  }
  return ''
}

function parseDateValue(value) {
  if (value === null || value === undefined || value === '') return null

  if (typeof value === 'number' || /^\d+$/.test(String(value).trim())) {
    const numberValue = Number(value)
    if (!Number.isFinite(numberValue) || numberValue <= 0) return null
    const millis = numberValue > 100000000000 ? numberValue : numberValue * 1000
    const date = new Date(millis)
    return Number.isNaN(date.getTime()) ? null : date
  }

  const raw = String(value).trim()
  const localMatch = raw.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/)
  if (localMatch && !/[zZ]|[+-]\d{2}:?\d{2}$/.test(raw)) {
    const [, year, month, day, hour = '00', minute = '00', second = '00'] = localMatch
    const date = new Date(
      Number(year),
      Number(month) - 1,
      Number(day),
      Number(hour),
      Number(minute),
      Number(second)
    )
    return Number.isNaN(date.getTime()) ? null : date
  }

  const date = new Date(raw)
  return Number.isNaN(date.getTime()) ? null : date
}

function pad2(value) {
  return String(value).padStart(2, '0')
}

function formatDateTime(date) {
  if (!date) return ''
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())} ${pad2(date.getDate())}/${pad2(date.getMonth() + 1)}/${date.getFullYear()}`
}

function relativeTime(date) {
  if (!date) return ''
  const diffMs = date.getTime() - Date.now()
  const absMs = Math.abs(diffMs)
  const minute = 60 * 1000
  const hour = 60 * minute
  const day = 24 * hour
  const suffix = diffMs >= 0 ? 'tới' : 'trước'

  if (absMs < minute) return 'vừa xong'
  if (absMs < hour) return `${Math.max(1, Math.round(absMs / minute))} phút ${suffix}`
  if (absMs < day) return `${Math.max(1, Math.round(absMs / hour))} giờ ${suffix}`
  return `${Math.max(1, Math.round(absMs / day))} ngày ${suffix}`
}

function sameMinute(left, right) {
  if (!left || !right) return false
  return Math.abs(left.getTime() - right.getTime()) < 60 * 1000
}

function renderTimeRow(label, date, options = {}) {
  if (!date) return ''
  const cls = options.deadline ? ' is-deadline' : ''
  const icon = options.deadline ? '<span class="oms-time-icon" aria-hidden="true">⏳</span>' : ''
  return `
    <div class="oms-time-row${cls}">
      <span class="oms-time-label">${escapeHtml(label)}</span>
      <span class="oms-time-main">${escapeHtml(formatDateTime(date))}${icon}</span>
      <span class="oms-time-relative">${escapeHtml(relativeTime(date))}</span>
    </div>`
}

export function renderOrderTimeCell(order = {}) {
  const orderDate = parseDateValue(firstValue(order, ORDER_TIME_FIELDS))
  const deadlineDate = parseDateValue(firstValue(order, DEADLINE_FIELDS))
  const updatedDate = parseDateValue(firstValue(order, UPDATE_FIELDS))
  const secondaryDate = deadlineDate || (!sameMinute(orderDate, updatedDate) ? updatedDate : null)
  const secondaryLabel = deadlineDate ? 'Hạn xử lý' : 'Cập nhật'

  if (!orderDate && !secondaryDate) {
    return '<div class="oms-time-cell is-empty">Chưa có giờ đặt</div>'
  }

  return `
    <div class="oms-time-cell">
      ${renderTimeRow('Đặt lúc', orderDate)}
      ${renderTimeRow(secondaryLabel, secondaryDate, { deadline: Boolean(deadlineDate) })}
    </div>`
}
