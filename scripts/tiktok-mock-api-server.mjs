// TikTok mock Order API server (SHV-TIKTOK-API-BRIDGE-20261116).
// A REAL HTTP server on loopback only (default 127.0.0.1:18990). It is NOT a
// JS object and NOT a live TikTok endpoint: every order, shop, buyer, SKU
// and amount is synthetic. No real shop names, no real customer info.
// Never written to production D1. Shapes follow the TikTok Shop Partner
// Center Order API contract (order search / detail / status / updates /
// events) closely enough for the adapter + OMS import to exercise the real
// code paths, including: cursor pagination, updated-time search, new /
// duplicate / cancelled / return-refund / logistics orders, missing field,
// invalid response, rate-limit simulation, HTTP timeout, retryable and
// non-retryable errors, event ordering, replay / duplicate events.
//
// MOCK DIVERGENCE (deliberate): order search is served over GET here for
// test simplicity; the real Partner API uses POST
// /order/202309/orders/search with HMAC signing. The future official
// client must implement POST + signing, never reuse this mock's GET calls.
//
// Usage (CLI): node scripts/tiktok-mock-api-server.mjs [--port 18990]
// Usage (import): createTikTokMockApiServer(port, options) -> server handle.
import http from 'node:http'

export const TIKTOK_MOCK_SHOP = 'TT-MOCK-SHOP-01'
export const TIKTOK_MOCK_SHOP_OTHER = 'TT-MOCK-SHOP-02'

function mockItem(sku, name, qty, price, variation = '') {
  return { sku, platform_sku: sku, product_name: name, qty, sale_price: price, variation_name: variation, amount: price * qty }
}

function mockOrder(partial) {
  return {
    order_id: '',
    shop_id: TIKTOK_MOCK_SHOP,
    order_status: 'AWAITING_SHIPMENT',
    order_type: 'normal',
    create_time: '2026-11-10T08:00:00+07:00',
    update_time: '2026-11-10T08:00:00+07:00',
    total_price: '45.000',
    currency: 'VND',
    payment_method: 'COD',
    buyer_name: 'MOCK BUYER 01',
    buyer_username: 'mock_buyer_01',
    customer_name: 'MOCK BUYER 01',
    tracking_number: '',
    shipping_carrier: '',
    logistics_provider: '',
    cancel_reason: '',
    return_status: '',
    refund_status: '',
    fee_platform: 0,
    items: [mockItem('TT-MOCK-SKU-01', 'Mock Chopsticks 27cm', 1, 45000, '27cm Black')],
    ...partial
  }
}

export function buildMockOrders() {
  return [
    mockOrder({ order_id: '5771000000000000001', order_status: 'UNPAID', create_time: '2026-11-10T08:00:00+07:00', update_time: '2026-11-10T08:00:00+07:00', total_price: '45.000' }),
    mockOrder({ order_id: '5771000000000000002', order_status: 'AWAITING_SHIPMENT', create_time: '2026-11-10T09:00:00+07:00', update_time: '2026-11-11T09:30:00+07:00', total_price: '120.000', items: [mockItem('TT-MOCK-SKU-01', 'Mock Chopsticks 27cm', 2, 45000, '27cm Black'), mockItem('TT-MOCK-SKU-02', 'Mock Bowl Set', 1, 30000, 'White')] }),
    mockOrder({ order_id: '5771000000000000003', order_status: 'AWAITING_COLLECTION', create_time: '2026-11-10T10:00:00+07:00', update_time: '2026-11-11T10:00:00+07:00', total_price: '90.000', tracking_number: 'TT-MOCK-TRACK-003', shipping_carrier: 'MockExpress', logistics_provider: 'MockExpress' }),
    mockOrder({ order_id: '5771000000000000004', order_status: 'IN_TRANSIT', create_time: '2026-11-09T14:00:00+07:00', update_time: '2026-11-12T08:15:00+07:00', total_price: '75.000', tracking_number: 'TT-MOCK-TRACK-004', shipping_carrier: 'MockExpress', logistics_provider: 'MockExpress' }),
    mockOrder({ order_id: '5771000000000000005', order_status: 'DELIVERED', create_time: '2026-11-08T11:00:00+07:00', update_time: '2026-11-12T18:00:00+07:00', total_price: '200.000' }),
    mockOrder({ order_id: '5771000000000000006', order_status: 'COMPLETED', create_time: '2026-11-07T09:00:00+07:00', update_time: '2026-11-13T09:00:00+07:00', total_price: '150.000' }),
    mockOrder({ order_id: '5771000000000000007', order_status: 'CANCELLED', order_type: 'cancel', create_time: '2026-11-10T12:00:00+07:00', update_time: '2026-11-11T12:00:00+07:00', total_price: '60.000', cancel_reason: 'Buyer cancelled before shipment' }),
    mockOrder({ order_id: '5771000000000000008', order_status: 'COMPLETED', order_type: 'return', create_time: '2026-11-06T16:00:00+07:00', update_time: '2026-11-13T16:00:00+07:00', total_price: '85.000', return_status: 'RETURN_REFUND', refund_status: 'REFUNDED' }),
    mockOrder({ order_id: '5771000000000000009', shop_id: TIKTOK_MOCK_SHOP_OTHER, order_status: 'AWAITING_SHIPMENT', create_time: '2026-11-10T07:00:00+07:00', update_time: '2026-11-10T07:00:00+07:00', total_price: '33.000', buyer_name: 'MOCK BUYER 02', buyer_username: 'mock_buyer_02', customer_name: 'MOCK BUYER 02' })
  ]
}

function buildMockEvents(orders) {
  const events = []
  const byStatus = {
    UNPAID: 'ORDER_CREATED',
    AWAITING_SHIPMENT: 'ORDER_PAID',
    AWAITING_COLLECTION: 'ORDER_PACKED',
    IN_TRANSIT: 'ORDER_SHIPPED',
    DELIVERED: 'ORDER_DELIVERED',
    COMPLETED: 'ORDER_COMPLETED',
    CANCELLED: 'ORDER_CANCELLED'
  }
  for (const order of orders) {
    const type = order.order_type === 'return' ? 'ORDER_RETURN_REFUND' : (byStatus[order.order_status] || 'ORDER_UPDATED')
    events.push({
      event_id: `evt-${order.order_id}-01`,
      type,
      order_id: order.order_id,
      shop_id: order.shop_id,
      order_status: order.order_status,
      event_time: order.update_time
    })
  }
  events.sort((a, b) => String(a.event_time).localeCompare(String(b.event_time)))
  return events
}

function encodeCursor(index) {
  return Buffer.from(String(index), 'utf8').toString('base64url')
}

function decodeCursor(token) {
  if (!token) return 0
  const n = Number(Buffer.from(String(token), 'base64url').toString('utf8'))
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : 0
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(body))
}

function readBody(req) {
  return new Promise((resolve) => {
    let text = ''
    req.on('data', (chunk) => { text += chunk })
    req.on('end', () => resolve(text))
  })
}

export function createTikTokMockApiServer(port = 18990, options = {}) {
  const orders = buildMockOrders()
  const events = buildMockEvents(orders)
  const log = []
  let scenario = 'default'
  let scenarioUsesLeft = 0
  let requestCount = 0
  const timeoutDelayMs = Number(options.timeoutDelayMs || 12000)

  function setScenario(name, uses = 1) {
    scenario = String(name || 'default')
    scenarioUsesLeft = Number(uses || 0)
  }

  function consumeScenario(name) {
    if (scenario !== name) return false
    if (scenarioUsesLeft > 0) {
      scenarioUsesLeft -= 1
      if (scenarioUsesLeft === 0) scenario = 'default'
      return true
    }
    return scenarioUsesLeft === 0 && name === scenario
  }

  function shopOrders(shopId) {
    if (!shopId) return [...orders]
    return orders.filter((o) => o.shop_id === shopId)
  }

  // missing_field scenario: order 5771000000000000002 arrives without
  // total_price (the adapter must record revenue 0 + missing_total_price).
  function stripMissingField(order) {
    if (scenario === 'missing_field' && order.order_id === '5771000000000000002') {
      const { total_price, ...rest } = order
      return rest
    }
    return { ...order }
  }

  const server = http.createServer(async (req, res) => {
    const startedAt = Date.now()
    const url = new URL(req.url, `http://127.0.0.1:${port}`)
    const entry = {
      ts: new Date().toISOString(),
      method: req.method,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams.entries()),
      shop_id: url.searchParams.get('shop_id') || '',
      status: 404,
      ms: 0
    }
    const finish = (status) => {
      entry.status = status
      entry.ms = Date.now() - startedAt
      log.push(entry)
    }
    const json = (status, body) => { finish(status); sendJson(res, status, body) }
    const data = (payload) => json(200, { code: 0, message: 'Success', data: payload })
    try {
      // ---- test controls (loopback only by construction) ----
      if (req.method === 'POST' && url.pathname === '/__test__/scenario') {
        const body = JSON.parse((await readBody(req)) || '{}')
        setScenario(body.scenario || 'default', body.uses ?? 1)
        return json(200, { code: 0, data: { scenario, uses_left: scenarioUsesLeft } })
      }
      if (req.method === 'POST' && url.pathname === '/__test__/reset') {
        setScenario('default', 0)
        return json(200, { code: 0, data: { scenario: 'default' } })
      }
      if (req.method === 'GET' && url.pathname === '/__test__/access-log') {
        return json(200, { code: 0, data: { entries: [...log], request_count: requestCount } })
      }
      if (req.method === 'GET' && url.pathname === '/__test__/state') {
        return json(200, { code: 0, data: { scenario, uses_left: scenarioUsesLeft, request_count: requestCount, order_count: orders.length } })
      }
      if (req.method === 'GET' && url.pathname === '/health') {
        return data({ status: 'ok', service: 'tiktok-mock-api', mock: true, live: false, scenario })
      }

      // ---- failure-injection scenarios (consume one use, then default) ----
      if (consumeScenario('rate_limit_always') || consumeScenario('rate_limit_once')) {
        res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '1' })
        finish(429)
        return res.end(JSON.stringify({ code: 429, message: 'Too Many Requests (mock)' }))
      }
      if (consumeScenario('server_error_once')) {
        return json(500, { code: 500, message: 'Internal Server Error (mock, retryable)' })
      }
      if (consumeScenario('invalid_response')) {
        finish(200)
        res.writeHead(200, { 'Content-Type': 'application/json' })
        return res.end('{not valid json')
      }
      if (consumeScenario('timeout')) {
        await new Promise((resolve) => setTimeout(resolve, timeoutDelayMs))
        if (res.writableEnded) return
        return data({ timed_out: false })
      }

      requestCount += 1
      const shopId = url.searchParams.get('shop_id') || ''

      if (req.method === 'GET' && url.pathname === '/order/202309/orders/search') {
        const pageSize = Math.max(1, Math.min(100, Number(url.searchParams.get('page_size') || 20) || 20))
        const updateAfter = url.searchParams.get('update_after') || ''
        let list = shopOrders(shopId)
        if (updateAfter) list = list.filter((o) => String(o.update_time) > updateAfter)
        list = [...list].sort((a, b) => String(a.create_time).localeCompare(String(b.create_time)))
        const start = decodeCursor(url.searchParams.get('page_token') || '')
        const page = list.slice(start, start + pageSize)
        const next = start + pageSize < list.length ? encodeCursor(start + pageSize) : ''
        const out = page.map((o) => stripMissingField(o))
        return data({ orders: out, next_cursor: next, has_more: next !== '', total: list.length })
      }
      if (req.method === 'GET' && url.pathname === '/order/202309/orders/detail/query') {
        const ids = (url.searchParams.get('ids') || '').split(',').map((s) => s.trim()).filter(Boolean)
        const found = shopOrders(shopId).filter((o) => ids.includes(o.order_id)).map((o) => stripMissingField(o))
        if (!found.length) return json(404, { code: 404, message: 'Order not found (mock)', data: { orders: [] } })
        return data({ orders: found })
      }
      if (req.method === 'GET' && url.pathname === '/order/202309/orders/status') {
        const ids = (url.searchParams.get('ids') || '').split(',').map((s) => s.trim()).filter(Boolean)
        const found = shopOrders(shopId).filter((o) => ids.includes(o.order_id))
          .map((o) => ({ order_id: o.order_id, shop_id: o.shop_id, order_status: o.order_status, update_time: o.update_time }))
        if (!found.length) return json(404, { code: 404, message: 'Order not found (mock)', data: { orders: [] } })
        return data({ orders: found })
      }
      if (req.method === 'GET' && url.pathname === '/order/202309/orders/updates') {
        const watermark = url.searchParams.get('update_after') || ''
        const list = shopOrders(shopId).filter((o) => String(o.update_time) > watermark)
          .sort((a, b) => String(a.update_time).localeCompare(String(b.update_time)))
        const nextWatermark = list.length ? list[list.length - 1].update_time : watermark
        return data({ orders: list, next_watermark: nextWatermark, has_more: false })
      }
      if (req.method === 'GET' && url.pathname === '/events') {
        const start = decodeCursor(url.searchParams.get('cursor') || '')
        const feed = events.filter((e) => !shopId || e.shop_id === shopId)
        const pageSize = 5
        let page = feed.slice(start, start + pageSize)
        if (scenario === 'duplicate_events' && page.length) {
          page = [page[0], ...page]
        }
        const next = start + pageSize < feed.length ? encodeCursor(start + pageSize) : ''
        return data({ events: page, next_cursor: next })
      }
      return json(404, { code: 404, message: 'Unknown mock path', data: null })
    } catch (error) {
      if (!res.writableEnded) json(500, { code: 500, message: String(error?.message || error), data: null })
    }
  })

  return {
    server,
    port,
    getLog: () => [...log],
    resetLog: () => { log.length = 0 },
    getScenario: () => scenario,
    setScenario,
    getState: () => ({ scenario, uses_left: scenarioUsesLeft, request_count: requestCount, order_count: orders.length }),
    start: () => new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, '127.0.0.1', () => resolve(port))
    }),
    close: () => new Promise((resolve) => {
      try { server.closeAllConnections() } catch {}
      server.close(() => resolve())
    })
  }
}

const isCli = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop())
if (isCli) {
  const portArg = process.argv.find((arg) => arg.startsWith('--port='))
  const portIndex = process.argv.indexOf('--port')
  const port = Number((portArg ? portArg.split('=')[1] : (portIndex >= 0 ? process.argv[portIndex + 1] : 18990)) || 18990)
  const handle = createTikTokMockApiServer(port)
  handle.start().then(() => {
    process.stdout.write(`tiktok-mock-api listening on 127.0.0.1:${port} (LOCAL_ONLY, synthetic data)\n`)
  }).catch((error) => {
    console.error('tiktok-mock-api failed to start: ' + String(error?.message || error))
    process.exit(1)
  })
}
