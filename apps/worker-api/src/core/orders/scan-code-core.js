const ORDER_SCAN_FIELD_HINTS = new Set([
  'orderid',
  'ordersn',
  'orderno',
  'ordernumber',
  'trackingnumber',
  'trackingno',
  'waybill',
  'waybillno',
  'logisticsno',
  'shippingcode',
  'packageno',
  'packagenumber',
  'returnsn'
])

function cleanScanText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim()
}

function isOrderScanToken(value) {
  const token = cleanScanText(value).replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9._-]+$/g, '')
  if (!token || token.length < 6 || token.length > 60) return false
  if (!/[0-9]/.test(token)) return false
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(token)) return false
  return !/^(HTTPS?|WWW|SELLER|SHOPEE|LAZADA|TIKTOK|ORDER|TRACKING|WAYBILL|NUMBER|RETURN)$/i.test(token)
}

function addOrderScanCandidate(list, seen, value) {
  const token = cleanScanText(value).replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9._-]+$/g, '')
  if (!isOrderScanToken(token)) return
  const key = token.toUpperCase()
  if (seen.has(key)) return
  seen.add(key)
  list.push(token)
}

function addOrderScanJsonValues(list, seen, value, depth = 0) {
  if (depth > 3 || value == null) return
  if (typeof value === 'string' || typeof value === 'number') {
    addOrderScanCandidate(list, seen, value)
    return
  }
  if (Array.isArray(value)) {
    value.slice(0, 20).forEach(item => addOrderScanJsonValues(list, seen, item, depth + 1))
    return
  }
  if (typeof value !== 'object') return
  for (const [key, child] of Object.entries(value)) {
    const normalizedKey = cleanScanText(key).replace(/[^a-z0-9]/gi, '').toLowerCase()
    if (ORDER_SCAN_FIELD_HINTS.has(normalizedKey)) addOrderScanJsonValues(list, seen, child, depth + 1)
  }
}

function addOrderScanParams(list, seen, params) {
  for (const [key, value] of params.entries()) {
    const normalizedKey = cleanScanText(key).replace(/[^a-z0-9]/gi, '').toLowerCase()
    if (ORDER_SCAN_FIELD_HINTS.has(normalizedKey)) addOrderScanCandidate(list, seen, value)
  }
}

function safeDecodeScanText(value) {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

export function collectOrderScanCodes(value) {
  const raw = cleanScanText(value)
  if (!raw) return []
  const seen = new Set()
  const candidates = []
  const decoded = safeDecodeScanText(raw)
  const texts = [raw, decoded].filter((item, index, arr) => item && arr.indexOf(item) === index)

  for (const text of texts) {
    try {
      const parsedUrl = /^https?:\/\//i.test(text) ? new URL(text) : null
      if (parsedUrl) {
        addOrderScanParams(candidates, seen, parsedUrl.searchParams)
        parsedUrl.pathname.split(/[\/\s]+/).forEach(part => addOrderScanCandidate(candidates, seen, part))
      }
    } catch {}

    try {
      const params = new URLSearchParams(text.replace(/^[?#]/, ''))
      if ([...params.keys()].length) addOrderScanParams(candidates, seen, params)
    } catch {}

    if (/^[\[{]/.test(text.trim())) {
      try {
        addOrderScanJsonValues(candidates, seen, JSON.parse(text))
      } catch {}
    }

    const keyedPattern = /(?:order|tracking|waybill|logistics|package|shipping|return)[_\-\s]*(?:id|sn|no|number|code)?\s*[:=]\s*["']?([A-Za-z0-9._-]{6,60})/gi
    for (const match of text.matchAll(keyedPattern)) addOrderScanCandidate(candidates, seen, match[1])

    addOrderScanCandidate(candidates, seen, text)
    for (const match of text.matchAll(/[A-Za-z0-9][A-Za-z0-9._-]{5,59}/g)) {
      addOrderScanCandidate(candidates, seen, match[0])
    }
  }

  return candidates.slice(0, 12)
}
