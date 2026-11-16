// Worker-side TikTok mock API client (SHV-TIKTOK-API-BRIDGE-20261116).
// Talks to the LOCAL mock HTTP server only (default 127.0.0.1:18990).
// Bounded fetch: timeout, max retries with exponential backoff + jitter,
// retry ONLY on retryable failures (429, 5xx, timeout, network error).
// 4xx (except 429) is non-retryable and throws immediately.
// No real TikTok host is ever contacted: the baseUrl must be loopback.
// In the Worker E2E the egress shim rewrites official TikTok API hosts to
// the local mock vendor port instead; this client itself only ever fetches
// the configured loopback baseUrl.

export const TIKTOK_MOCK_TIMEOUT = 'TIKTOK_MOCK_TIMEOUT'
export const TIKTOK_MOCK_RATE_LIMITED = 'TIKTOK_MOCK_RATE_LIMITED'
export const TIKTOK_MOCK_HTTP_ERROR = 'TIKTOK_MOCK_HTTP_ERROR'
export const TIKTOK_MOCK_INVALID_RESPONSE = 'TIKTOK_MOCK_INVALID_RESPONSE'

const DEFAULT_TIMEOUT_MS = 5000
const DEFAULT_MAX_RETRIES = 3
const DEFAULT_BASE_DELAY_MS = 200
const MAX_DELAY_MS = 5000

function cleanText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim()
}

export function isLoopbackUrl(value) {
  try {
    const url = new URL(String(value))
    return url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '::1'
  } catch {
    return false
  }
}

export class TikTokMockClientError extends Error {
  constructor(code, message, details = {}) {
    super(message)
    this.name = 'TikTokMockClientError'
    this.code = code
    this.status = details.status ?? null
    this.retryable = details.retryable ?? false
    this.attempts = details.attempts ?? 0
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function backoffDelayMs(attempt, baseDelayMs) {
  const delay = Math.min(MAX_DELAY_MS, baseDelayMs * (2 ** attempt))
  return delay + Math.floor(Math.random() * 100)
}

export function createTikTokMockClient(options = {}) {
  const baseUrl = cleanText(options.baseUrl || 'http://127.0.0.1:18990').replace(/\/+$/, '')
  if (!isLoopbackUrl(baseUrl)) {
    throw new Error('TikTok mock client refuses non-loopback baseUrl (LOCAL_ONLY): ' + baseUrl)
  }
  const shop = cleanText(options.shop || '')
  const timeoutMs = Math.max(100, Number(options.timeoutMs || DEFAULT_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS)
  const maxRetries = Math.max(0, Math.min(5, Number(options.maxRetries ?? DEFAULT_MAX_RETRIES) || 0))
  const baseDelayMs = Math.max(0, Number(options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS) || 0)
  const fetchImpl = options.fetchImpl || globalThis.fetch.bind(globalThis)
  const sleepImpl = options.sleepImpl || sleep
  let lastAttemptCount = 0

  function buildUrl(path, query = {}) {
    const url = new URL(baseUrl + path)
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value))
    }
    return url.toString()
  }

  async function requestJson(path, query = {}) {
    let attempts = 0
    let lastError = null
    while (attempts <= maxRetries) {
      attempts += 1
      lastAttemptCount = attempts
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      try {
        const response = await fetchImpl(buildUrl(path, query), {
          method: 'GET',
          headers: { Accept: 'application/json' },
          signal: controller.signal
        })
        clearTimeout(timer)
        const text = await response.text()
        let body = null
        try {
          body = JSON.parse(text)
        } catch {
          throw new TikTokMockClientError(TIKTOK_MOCK_INVALID_RESPONSE, `Mock API returned non-JSON on ${path}`, { status: response.status, retryable: false, attempts })
        }
        if (response.status === 429) {
          const retryAfter = Number(response.headers?.get?.('Retry-After') || 0) || 0
          lastError = new TikTokMockClientError(TIKTOK_MOCK_RATE_LIMITED, `Mock API rate limited on ${path}`, { status: 429, retryable: true, attempts })
          if (attempts <= maxRetries) {
            await sleepImpl(Math.max(backoffDelayMs(attempts - 1, baseDelayMs), retryAfter * 1000))
            continue
          }
          throw lastError
        }
        if (response.status >= 500) {
          lastError = new TikTokMockClientError(TIKTOK_MOCK_HTTP_ERROR, `Mock API HTTP ${response.status} on ${path}`, { status: response.status, retryable: true, attempts })
          if (attempts <= maxRetries) {
            await sleepImpl(backoffDelayMs(attempts - 1, baseDelayMs))
            continue
          }
          throw lastError
        }
        if (response.status >= 400) {
          throw new TikTokMockClientError(TIKTOK_MOCK_HTTP_ERROR, `Mock API HTTP ${response.status} on ${path}`, { status: response.status, retryable: false, attempts })
        }
        if (!body || typeof body !== 'object' || body.code !== 0) {
          throw new TikTokMockClientError(TIKTOK_MOCK_INVALID_RESPONSE, `Mock API invalid envelope on ${path}: ${JSON.stringify(body).slice(0, 200)}`, { status: response.status, retryable: false, attempts })
        }
        return body.data ?? null
      } catch (error) {
        clearTimeout(timer)
        if (error instanceof TikTokMockClientError) {
          if (error.retryable && attempts <= maxRetries) continue
          throw error
        }
        const isAbort = error?.name === 'AbortError' || String(error?.message || '').includes('aborted')
        lastError = new TikTokMockClientError(
          TIKTOK_MOCK_TIMEOUT,
          isAbort ? `Mock API timeout after ${timeoutMs}ms on ${path}` : `Mock API network error on ${path}: ${String(error?.message || error)}`,
          { retryable: true, attempts }
        )
        if (attempts <= maxRetries) {
          await sleepImpl(backoffDelayMs(attempts - 1, baseDelayMs))
          continue
        }
        throw lastError
      }
    }
    throw lastError
  }

  return {
    baseUrl,
    shop,
    get lastAttemptCount() { return lastAttemptCount },
    async health() {
      const data = await requestJson('/health')
      return { status: data?.status === 'ok' ? 'ok' : 'degraded', ...data }
    },
    async listOrders({ cursor = '', shop: shopOverride = '', pageSize = 20 } = {}) {
      const data = await requestJson('/order/202309/orders/search', {
        shop_id: shopOverride || shop,
        page_token: cursor,
        page_size: pageSize
      })
      return {
        orders: Array.isArray(data?.orders) ? data.orders : [],
        next_cursor: cleanText(data?.next_cursor || ''),
        has_more: data?.has_more === true,
        total: Number(data?.total || 0) || 0
      }
    },
    async getOrder(orderIdOrOptions) {
      const args = typeof orderIdOrOptions === 'string' ? { orderId: orderIdOrOptions } : (orderIdOrOptions || {})
      const { orderId, shop: shopOverride = '' } = args
      const data = await requestJson('/order/202309/orders/detail/query', {
        shop_id: shopOverride || shop,
        ids: cleanText(orderId)
      })
      const order = Array.isArray(data?.orders) ? data.orders[0] : null
      if (!order) throw new TikTokMockClientError(TIKTOK_MOCK_INVALID_RESPONSE, `Mock API returned no order for ${orderId}`, { status: 200, retryable: false, attempts: lastAttemptCount })
      return order
    },
    async getOrderStatus(orderIdOrOptions) {
      const args = typeof orderIdOrOptions === 'string' ? { orderId: orderIdOrOptions } : (orderIdOrOptions || {})
      const { orderId, shop: shopOverride = '' } = args
      const data = await requestJson('/order/202309/orders/status', {
        shop_id: shopOverride || shop,
        ids: cleanText(orderId)
      })
      const row = Array.isArray(data?.orders) ? data.orders[0] : null
      if (!row) throw new TikTokMockClientError(TIKTOK_MOCK_INVALID_RESPONSE, `Mock API returned no status for ${orderId}`, { status: 200, retryable: false, attempts: lastAttemptCount })
      return row
    },
    async listOrderUpdates({ watermark = '', shop: shopOverride = '' } = {}) {
      const data = await requestJson('/order/202309/orders/updates', {
        shop_id: shopOverride || shop,
        update_after: watermark
      })
      return {
        orders: Array.isArray(data?.orders) ? data.orders : [],
        next_watermark: cleanText(data?.next_watermark || watermark),
        has_more: data?.has_more === true
      }
    },
    async listEvents({ cursor = '', shop: shopOverride = '' } = {}) {
      const data = await requestJson('/events', {
        shop_id: shopOverride || shop,
        cursor
      })
      return {
        events: Array.isArray(data?.events) ? data.events : [],
        next_cursor: cleanText(data?.next_cursor || '')
      }
    }
  }
}
