// TikTok MarketplaceOrderSource adapter (SHV-TIKTOK-API-BRIDGE-20261116).
// One unified contract for TikTok orders inside OMS core. Three source modes:
//
//   mock_fixture         LOCAL_ONLY deterministic fixture/mock HTTP API.
//                        Never a real TikTok call, never production D1.
//   file_import          Seller Center report file parsed by the file bridge.
//                        Real data, but NOT live and NOT realtime.
//   official_partner_api Interface ONLY. NOT activated in this round: every
//                        data method throws TIKTOK_PARTNER_API_NOT_ACTIVATED
//                        and health() reports activated:false. No LIVE call,
//                        no token, no OAuth is attempted.
//
// The adapter never hardcodes a runtime, AI provider, browser, or profile
// into OMS core, never sets order_api_available, and never displays
// "TikTok API connected" while on mock. The OMS source_mode vocabulary is
// owned by transport-core.js (api_sync / browser_sync / import_file_sync /
// manual_reference); the adapter mode is a SEPARATE vocabulary carried in
// tiktok_source_mode and in source_detail, and mapped to an OMS mode only
// for the import payload (mock -> manual_reference, file -> import_file_sync).
// Mock must never be reported as api_sync: a fixture is not a real API.

export const TIKTOK_SOURCE_MODES = {
  MOCK_FIXTURE: 'mock_fixture',
  FILE_IMPORT: 'file_import',
  OFFICIAL_PARTNER_API: 'official_partner_api'
}

export const TIKTOK_ADAPTER_SOURCE = 'tiktok-order-source'
export const TIKTOK_PARTNER_API_NOT_ACTIVATED = 'TIKTOK_PARTNER_API_NOT_ACTIVATED'

const ADAPTER_MODES = new Set(Object.values(TIKTOK_SOURCE_MODES))

function cleanText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim()
}

function lowerText(value) {
  return cleanText(value).toLowerCase()
}

export function normalizeTikTokSourceMode(value) {
  const text = lowerText(value)
  if (ADAPTER_MODES.has(text)) return text
  return ''
}

export function isTikTokSourceMode(value) {
  return normalizeTikTokSourceMode(value) !== ''
}

// OMS source_mode (transport-core.js vocabulary) that an import row from
// this adapter mode must carry. Mock is honest manual_reference: a fixture
// is not a live API sync.
export function tiktokSourceModeToOmsSourceMode(sourceMode) {
  const mode = normalizeTikTokSourceMode(sourceMode)
  if (mode === TIKTOK_SOURCE_MODES.FILE_IMPORT) return 'import_file_sync'
  return 'manual_reference'
}

export function tiktokSourceModeDetail(sourceMode) {
  const mode = normalizeTikTokSourceMode(sourceMode)
  if (mode === TIKTOK_SOURCE_MODES.MOCK_FIXTURE) return 'tiktok_mock_fixture'
  if (mode === TIKTOK_SOURCE_MODES.FILE_IMPORT) return 'tiktok_file_import'
  if (mode === TIKTOK_SOURCE_MODES.OFFICIAL_PARTNER_API) return 'tiktok_partner_api'
  return 'tiktok_manual_or_local_helper'
}

// TikTok Shop Partner Center order_status values -> OMS workflow pair.
// The import route (import-orders-v2) re-normalizes via
// normalizeImportedWorkflowStatus; this map keeps the adapter's suggestion
// consistent with that normalizer so a mock order lands in the same bucket
// a real order with the same platform status would.
export const TIKTOK_STATUS_MAP = {
  UNPAID: { oms_status: 'UNPAID', shipping_status: 'UNPAID', order_type: 'normal' },
  AWAITING_SHIPMENT: { oms_status: 'PENDING', shipping_status: 'READY_TO_SHIP', order_type: 'normal' },
  AWAITING_COLLECTION: { oms_status: 'PENDING', shipping_status: 'LOGISTICS_REQUEST_CREATED', order_type: 'normal' },
  IN_TRANSIT: { oms_status: 'SHIPPING', shipping_status: 'SHIPPED', order_type: 'normal' },
  DELIVERED: { oms_status: 'COMPLETED', shipping_status: 'DELIVERED', order_type: 'normal' },
  COMPLETED: { oms_status: 'COMPLETED', shipping_status: 'COMPLETED', order_type: 'normal' },
  CANCELLED: { oms_status: 'CANCELLED', shipping_status: 'CANCELLED', order_type: 'cancel' }
}

export function mapTikTokOrderStatus(order = {}) {
  const raw = cleanText(order.order_status || order.status || '').toUpperCase()
  const mapped = TIKTOK_STATUS_MAP[raw]
  const isReturn = cleanText(order.order_type).toLowerCase() === 'return'
    || cleanText(order.return_status || order.refund_status || '').toLowerCase() !== ''
    || order.is_return_refund === true
  if (isReturn && raw !== 'CANCELLED') {
    return { oms_status: 'RETURN', shipping_status: 'RETURN_REFUND', order_type: 'return', raw_status: raw || 'RETURN_REFUND' }
  }
  if (mapped) return { ...mapped, raw_status: raw }
  return { oms_status: 'PENDING', shipping_status: 'LOGISTICS_PENDING_ARRANGE', order_type: 'normal', raw_status: raw || 'UNKNOWN' }
}

// R04 TikTok revenue rule (danhsach_donhang.py): revenue == raw_revenue ==
// float(total_price with thousand separators removed). total_price is a
// Vietnamese-formatted string such as "45.000". Missing/invalid price is
// recorded as 0 with missing_total_price=true, never invented.
export function tiktokRevenueFromTotalPrice(totalPrice) {
  const raw = String(totalPrice ?? '').trim()
  if (!raw) return { revenue: 0, raw_revenue: 0, missing_total_price: true }
  const digits = raw.replace(/[^0-9.]/g, '').replace(/\./g, '')
  const value = Number(digits || 0)
  if (!Number.isFinite(value)) return { revenue: 0, raw_revenue: 0, missing_total_price: true }
  return { revenue: value, raw_revenue: value, missing_total_price: false }
}

function cleanNumber(value, fallback = 0) {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

// Map one adapter order to an import-orders-v2 order row. Preserves the
// identity guard contract: platform + shop are always present per order_id,
// sourceMode is explicit on every row.
export function tiktokOrderToImportPayload(order = {}, options = {}) {
  const sourceMode = normalizeTikTokSourceMode(options.sourceMode || order.tiktok_source_mode || order.sourceMode)
  const shop = cleanText(options.shop || order.shop || order.shop_name || '')
  const orderId = cleanText(order.order_id || order.orderId || '')
  const status = mapTikTokOrderStatus(order)
  const revenue = tiktokRevenueFromTotalPrice(order.total_price ?? order.totalPrice ?? order.revenue)
  const items = Array.isArray(order.items) ? order.items : []
  return {
    order: {
      order_id: orderId,
      platform: 'tiktok',
      shop,
      order_date: cleanText(order.order_date || order.create_time || order.created_at || '').slice(0, 10),
      order_type: status.order_type,
      order_status: status.raw_status,
      oms_status: status.oms_status,
      shipping_status: status.shipping_status,
      revenue: revenue.revenue,
      raw_revenue: revenue.raw_revenue,
      fee_platform: cleanNumber(order.fee_platform ?? order.fee ?? 0),
      cancel_reason: cleanText(order.cancel_reason || ''),
      return_fee: cleanNumber(order.return_fee || 0),
      customer_name: cleanText(order.customer_name || order.buyer_name || ''),
      buyer_username: cleanText(order.buyer_username || order.buyer_id || ''),
      tracking_number: cleanText(order.tracking_number || ''),
      shipping_carrier: cleanText(order.shipping_carrier || order.logistics_provider || ''),
      payment_method: cleanText(order.payment_method || ''),
      source_mode: tiktokSourceModeToOmsSourceMode(sourceMode),
      source_detail: tiktokSourceModeDetail(sourceMode),
      tiktok_source_mode: sourceMode,
      source_updated_at: cleanText(order.updated_at || order.update_time || order.source_updated_at || '')
    },
    items: items.map((item) => ({
      order_id: orderId,
      sku: cleanText(item.sku || item.platform_sku || ''),
      platform_sku: cleanText(item.platform_sku || item.sku || ''),
      product_name: cleanText(item.product_name || item.name || ''),
      qty: Math.max(1, Math.trunc(cleanNumber(item.qty ?? item.quantity ?? 1, 1))),
      variation_name: cleanText(item.variation_name || item.variation || ''),
      sale_price: cleanNumber(item.sale_price ?? item.price ?? 0),
      revenue_line: cleanNumber(item.revenue_line ?? item.amount ?? 0)
    })),
    missing_total_price: revenue.missing_total_price
  }
}

function notActivatedError(method) {
  const error = new Error(`TikTok official Partner API is not activated (mode=official_partner_api, method=${method}). No LIVE call was attempted.`)
  error.code = TIKTOK_PARTNER_API_NOT_ACTIVATED
  error.method = method
  return error
}

// The single MarketplaceOrderSource contract for TikTok.
// `client` is a transport with listOrders/getOrder/listOrderUpdates/
// listEvents (the mock client implements it; the official client does not
// exist yet). `now` is injectable for deterministic tests.
export function createTikTokOrderSource(options = {}) {
  const sourceMode = normalizeTikTokSourceMode(options.sourceMode || options.mode)
  if (!sourceMode) {
    throw new Error('createTikTokOrderSource requires a tiktok sourceMode: mock_fixture, file_import, or official_partner_api')
  }
  const shop = cleanText(options.shop || options.shopName || '')
  if (!shop) throw new Error('createTikTokOrderSource requires a shop')
  const client = options.client || null
  const now = typeof options.now === 'function' ? options.now : () => new Date().toISOString()
  let lastSyncAt = cleanText(options.lastSyncAt || '')
  let lastError = null
  let eventCursor = cleanText(options.eventCursor || '')
  // Event ids already handed to a handler by THIS adapter instance.
  // Replay protection across subscribeEvents/ingestEvents calls: a replayed
  // event is counted as a duplicate and never re-delivered. Cross-process
  // replay protection is the import's idempotency (same order_id upsert),
  // not this in-memory set.
  const seenEventIds = new Set()

  const base = {
    platform: 'tiktok',
    shop,
    source: TIKTOK_ADAPTER_SOURCE,
    sourceMode,
    tiktok_source_mode: sourceMode,
    oms_source_mode: tiktokSourceModeToOmsSourceMode(sourceMode),
    source_detail: tiktokSourceModeDetail(sourceMode),
    live: false,
    live_api: false,
    order_api_available: false,
    get lastSyncAt() { return lastSyncAt },
    get lastError() { return lastError }
  }

  function requireClient(method) {
    if (sourceMode === TIKTOK_SOURCE_MODES.OFFICIAL_PARTNER_API) throw notActivatedError(method)
    if (!client) throw new Error(`TikTok adapter (${sourceMode}) has no client for ${method}`)
    return client
  }

  function touchOk() {
    lastSyncAt = now()
    lastError = null
  }

  function touchError(error) {
    lastError = { code: error?.code || 'TIKTOK_ADAPTER_ERROR', message: String(error?.message || error) }
    return lastError
  }

  return {
    ...base,
    // Getters (not the spread snapshot): lastSyncAt/lastError must reflect
    // the closure state after health()/listOrders() calls.
    get lastSyncAt() { return lastSyncAt },
    get lastError() { return lastError },
    capabilities() {
      return {
        platform: 'tiktok',
        shop,
        sourceMode,
        tiktok_source_mode: sourceMode,
        oms_source_mode: tiktokSourceModeToOmsSourceMode(sourceMode),
        live: false,
        live_api: false,
        order_api_available: false,
        supports: {
          listOrders: sourceMode !== TIKTOK_SOURCE_MODES.OFFICIAL_PARTNER_API,
          getOrder: sourceMode !== TIKTOK_SOURCE_MODES.OFFICIAL_PARTNER_API,
          listOrderUpdates: sourceMode !== TIKTOK_SOURCE_MODES.OFFICIAL_PARTNER_API,
          subscribeEvents: sourceMode !== TIKTOK_SOURCE_MODES.OFFICIAL_PARTNER_API,
          fileImport: sourceMode === TIKTOK_SOURCE_MODES.FILE_IMPORT
        },
        notes: sourceMode === TIKTOK_SOURCE_MODES.OFFICIAL_PARTNER_API
          ? 'official_partner_api interface only; activation requires Owner approval, Partner Center app, scopes, and token management (see docs/tiktok-partner-api-readiness.md)'
          : sourceMode === TIKTOK_SOURCE_MODES.MOCK_FIXTURE
            ? 'mock_fixture LOCAL_ONLY: synthetic orders from the local mock API; never a real TikTok call, never production D1'
            : 'file_import: Seller Center report file via the file bridge; real data, not live, not realtime'
      }
    },
    async health() {
      if (sourceMode === TIKTOK_SOURCE_MODES.OFFICIAL_PARTNER_API) {
        return { status: 'not_activated', code: TIKTOK_PARTNER_API_NOT_ACTIVATED, sourceMode, shop, live: false, activated: false, lastSyncAt }
      }
      if (!client || typeof client.health !== 'function') {
        return { status: 'unknown', sourceMode, shop, live: false, activated: false, lastSyncAt, note: 'no transport client attached' }
      }
      try {
        const result = await client.health()
        touchOk()
        return { status: result?.status === 'ok' ? 'ok' : 'degraded', sourceMode, shop, live: false, activated: false, lastSyncAt, transport: result || null }
      } catch (error) {
        touchError(error)
        return { status: 'error', sourceMode, shop, live: false, activated: false, lastSyncAt, error: touchError(error) }
      }
    },
    async listOrders(cursor = '') {
      const transport = requireClient('listOrders')
      try {
        const result = await transport.listOrders({ cursor: cleanText(cursor), shop })
        touchOk()
        return result
      } catch (error) {
        touchError(error)
        throw error
      }
    },
    async getOrder(orderId) {
      const transport = requireClient('getOrder')
      const id = cleanText(orderId)
      if (!id) throw new Error('getOrder requires an orderId')
      try {
        const result = await transport.getOrder({ orderId: id, shop })
        touchOk()
        return result
      } catch (error) {
        touchError(error)
        throw error
      }
    },
    async getOrderStatus(orderId) {
      const transport = requireClient('getOrderStatus')
      const id = cleanText(orderId)
      if (!id) throw new Error('getOrderStatus requires an orderId')
      try {
        const result = await transport.getOrderStatus({ orderId: id, shop })
        touchOk()
        return result
      } catch (error) {
        touchError(error)
        throw error
      }
    },
    async listOrderUpdates(watermark = '') {
      const transport = requireClient('listOrderUpdates')
      try {
        const result = await transport.listOrderUpdates({ watermark: cleanText(watermark), shop })
        touchOk()
        return result
      } catch (error) {
        touchError(error)
        throw error
      }
    },
    // Controlled event ingestion: pulls the ordered event feed from the
    // transport page by page, dedupes by event id (including across calls
    // on this adapter instance, so a replayed feed is never re-delivered),
    // and hands each new event to `handler`. Returns { ingested,
    // duplicates, lastEventId }. Never auto-applies an event to D1: the
    // caller decides the import.
    async subscribeEvents(handler) {
      const transport = requireClient('subscribeEvents')
      if (typeof handler !== 'function') throw new Error('subscribeEvents requires a handler function')
      let ingested = 0
      let duplicates = 0
      let cursor = eventCursor
      let lastEventId = eventCursor
      for (let page = 0; page < 20; page += 1) {
        const feed = await transport.listEvents({ cursor, shop })
        const events = Array.isArray(feed?.events) ? feed.events : []
        for (const event of events) {
          const id = cleanText(event.event_id || event.id || '')
          if (!id || seenEventIds.has(id)) { duplicates += 1; continue }
          seenEventIds.add(id)
          await handler(event)
          ingested += 1
          lastEventId = id
        }
        const next = cleanText(feed?.next_cursor || '')
        if (!next) { cursor = ''; break }
        if (next === cursor) break
        cursor = next
      }
      eventCursor = cursor
      touchOk()
      return { ingested, duplicates, lastEventId, sourceMode, shop }
    },
    async ingestEvents(events = []) {
      if (sourceMode === TIKTOK_SOURCE_MODES.OFFICIAL_PARTNER_API) throw notActivatedError('ingestEvents')
      const list = Array.isArray(events) ? events : []
      let ingested = 0
      let duplicates = 0
      for (const event of list) {
        const id = cleanText(event?.event_id || event?.id || '')
        if (!id || seenEventIds.has(id)) { duplicates += 1; continue }
        seenEventIds.add(id)
        ingested += 1
      }
      touchOk()
      return { ingested, duplicates, sourceMode, shop }
    },
    toImportPayload(order, overrides = {}) {
      return tiktokOrderToImportPayload(order, { sourceMode, shop, ...overrides })
    }
  }
}
