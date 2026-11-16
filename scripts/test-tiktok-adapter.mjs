// TikTok adapter + mock client tests (SHV-TIKTOK-API-BRIDGE-20261116).
// LOCAL_ONLY: spins up the real mock HTTP server on an ephemeral loopback
// port, drives the real adapter + mock client against it, and asserts
// pagination, status/revenue mapping, shop scoping, event ordering +
// replay dedupe, retry/backoff/timeout behaviour, and the official-mode
// not-activated guard. No LIVE TikTok call, no Chrome, no D1.
import assert from 'node:assert/strict'

import { createTikTokMockApiServer, TIKTOK_MOCK_SHOP, TIKTOK_MOCK_SHOP_OTHER } from './tiktok-mock-api-server.mjs'
import { createTikTokMockClient, TikTokMockClientError } from '../apps/worker-api/src/core/orders/tiktok-mock-client.js'
import {
  createTikTokOrderSource,
  normalizeTikTokSourceMode,
  tiktokRevenueFromTotalPrice,
  tiktokSourceModeToOmsSourceMode,
  TIKTOK_PARTNER_API_NOT_ACTIVATED,
  TIKTOK_SOURCE_MODES
} from '../apps/worker-api/src/core/orders/tiktok-order-source.js'
import { resolveOrderDataSource, normalizeTikTokSourceMode as resolverNormalize } from '../apps/worker-api/src/core/orders/order-data-source-resolver.js'
import { writeLine } from './test-output.mjs'

const SHOP = TIKTOK_MOCK_SHOP
const OTHER_SHOP = TIKTOK_MOCK_SHOP_OTHER

async function setScenario(port, scenario, uses = 1) {
  const res = await fetch(`http://127.0.0.1:${port}/__test__/scenario`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ scenario, uses })
  })
  assert.equal(res.status, 200, 'scenario set must be 200')
}

async function resetScenario(port) {
  await fetch(`http://127.0.0.1:${port}/__test__/reset`, { method: 'POST' })
}

async function main() {
  // ---- resolver routing (no HTTP) ----
  const def = resolveOrderDataSource({ platform: 'tiktok', shop: '0909128999' })
  assert.equal(def.source_priority, 'tiktok_seller_center_or_manual', 'default TikTok routing unchanged')
  assert.equal(def.source_label, 'Manual')
  assert.equal(def.api_missing_reason, 'tiktok_api_not_enabled_in_order_core')
  assert.equal(def.tiktok_source_mode, undefined, 'default carries no adapter mode')

  const mock = resolveOrderDataSource({ platform: 'tiktok', shop: SHOP, tiktok_source_mode: 'mock_fixture' })
  assert.equal(mock.source_priority, 'tiktok_adapter_mock')
  assert.equal(mock.source_mode, 'manual_reference', 'mock is never api_sync')
  assert.equal(mock.tiktok_live_api, false)
  assert.equal(mock.source_detail, 'tiktok_mock_fixture')
  assert.equal(mock.api_missing_reason, 'tiktok_api_not_enabled_in_order_core')

  const file = resolveOrderDataSource({ platform: 'tiktok', shop: SHOP, tiktokSourceMode: 'file_import' })
  assert.equal(file.source_priority, 'tiktok_adapter_file')
  assert.equal(file.source_mode, 'import_file_sync')
  assert.equal(file.source_detail, 'tiktok_file_import')

  const official = resolveOrderDataSource({ platform: 'tiktok', shop: SHOP, sourceMode: 'official_partner_api' })
  assert.equal(official.source_priority, 'tiktok_adapter_official_not_activated')
  assert.equal(official.api_missing_reason, 'tiktok_partner_api_not_activated')
  assert.equal(official.source_mode, 'manual_reference', 'official mode is not api_sync until activated')

  const unknown = resolveOrderDataSource({ platform: 'tiktok', shop: SHOP, tiktok_source_mode: 'bogus_mode' })
  assert.equal(unknown.source_priority, 'tiktok_seller_center_or_manual', 'unknown mode falls back to default')
  assert.equal(resolverNormalize('MOCK_FIXTURE'), 'mock_fixture')
  assert.equal(normalizeTikTokSourceMode(''), '')
  assert.equal(tiktokSourceModeToOmsSourceMode('mock_fixture'), 'manual_reference')
  assert.equal(tiktokSourceModeToOmsSourceMode('file_import'), 'import_file_sync')

  // ---- revenue mapping (R04 rule) ----
  assert.deepEqual(tiktokRevenueFromTotalPrice('45.000'), { revenue: 45000, raw_revenue: 45000, missing_total_price: false })
  assert.deepEqual(tiktokRevenueFromTotalPrice('120.000'), { revenue: 120000, raw_revenue: 120000, missing_total_price: false })
  assert.deepEqual(tiktokRevenueFromTotalPrice(''), { revenue: 0, raw_revenue: 0, missing_total_price: true })
  assert.deepEqual(tiktokRevenueFromTotalPrice(undefined), { revenue: 0, raw_revenue: 0, missing_total_price: true })

  // ---- mock server + adapter over the real HTTP client ----
  const handle = createTikTokMockApiServer(0)
  await handle.start()
  const port = handle.server.address().port
  const baseUrl = `http://127.0.0.1:${port}`
  try {
    const client = createTikTokMockClient({ baseUrl, shop: SHOP, timeoutMs: 3000, maxRetries: 3 })
    const source = createTikTokOrderSource({ sourceMode: TIKTOK_SOURCE_MODES.MOCK_FIXTURE, shop: SHOP, client })

    const health = await source.health()
    assert.equal(health.status, 'ok')
    assert.equal(health.live, false)
    const caps = source.capabilities()
    assert.equal(caps.order_api_available, false, 'mock must never claim order_api_available')
    assert.equal(caps.live_api, false)
    assert.equal(caps.supports.listOrders, true)
    assert.equal(source.lastSyncAt !== '', true, 'health touches lastSyncAt')

    // cursor pagination: client default page_size is 20, so the whole
    // shop-01 list comes in one page here; explicit 3-per-page cursor
    // paging is exercised below via the client.
    const seen = []
    let cursor = ''
    let pages = 0
    do {
      const page = await source.listOrders(cursor)
      pages += 1
      seen.push(...page.orders.map((o) => o.order_id))
      cursor = page.next_cursor
    } while (cursor && pages < 10)
    assert.equal(seen.length, 8, 'all 8 shop-01 orders listed')
    assert.equal(new Set(seen).size, 8, 'no duplicate order across pages')

    const p1 = await client.listOrders({ cursor: '', shop: SHOP, pageSize: 3 })
    assert.equal(p1.orders.length, 3)
    assert.equal(p1.has_more, true)
    assert.notEqual(p1.next_cursor, '')
    const p2 = await client.listOrders({ cursor: p1.next_cursor, shop: SHOP, pageSize: 3 })
    assert.equal(p2.orders.length, 3)
    const p3 = await client.listOrders({ cursor: p2.next_cursor, shop: SHOP, pageSize: 3 })
    assert.equal(p3.orders.length, 2)
    assert.equal(p3.has_more, false)
    const allIds = [...p1.orders, ...p2.orders, ...p3.orders].map((o) => o.order_id)
    assert.equal(new Set(allIds).size, 8, 'cursor pages cover 8 distinct orders')

    // shop scope: other shop sees only its own order
    const other = await client.listOrders({ shop: OTHER_SHOP, pageSize: 20 })
    assert.equal(other.orders.length, 1)
    assert.equal(other.orders[0].order_id, '5771000000000000009')
    assert.ok(!allIds.includes('5771000000000000009'), 'shop-01 listing never leaks shop-02 order')

    // detail + status + revenue parity
    const detail = await source.getOrder('5771000000000000002')
    assert.equal(detail.order_status, 'AWAITING_SHIPMENT')
    const payload = source.toImportPayload(detail)
    assert.equal(payload.order.revenue, 120000, 'total_price 120.000 -> revenue 120000')
    assert.equal(payload.order.raw_revenue, 120000)
    assert.equal(payload.order.oms_status, 'PENDING')
    assert.equal(payload.order.shipping_status, 'READY_TO_SHIP')
    assert.equal(payload.order.source_mode, 'manual_reference')
    assert.equal(payload.order.tiktok_source_mode, 'mock_fixture')
    assert.equal(payload.order.source_detail, 'tiktok_mock_fixture')
    assert.equal(payload.items.length, 2, 'order 0002 carries 2 items')
    assert.equal(payload.items[0].sku, 'TT-MOCK-SKU-01')

    const cancelled = source.toImportPayload(await source.getOrder('5771000000000000007'))
    assert.equal(cancelled.order.oms_status, 'CANCELLED')
    assert.equal(cancelled.order.order_type, 'cancel')
    const returned = source.toImportPayload(await source.getOrder('5771000000000000008'))
    assert.equal(returned.order.oms_status, 'RETURN')
    assert.equal(returned.order.order_type, 'return')

    const status = await source.getOrderStatus('5771000000000000004')
    assert.equal(status.order_status, 'IN_TRANSIT')

    // updated-time search
    const updates = await source.listOrderUpdates('2026-11-12T00:00:00+07:00')
    assert.ok(updates.orders.length >= 3, 'updates after watermark found')
    assert.ok(updates.orders.every((o) => String(o.update_time) > '2026-11-12T00:00:00+07:00'))
    assert.equal(updates.next_watermark, updates.orders[updates.orders.length - 1].update_time)

    // events: ordered, full feed, replay deduped by the adapter instance
    const got = []
    const first = await source.subscribeEvents(async (event) => { got.push(event) })
    assert.equal(first.ingested, 8, '8 shop-01 events ingested')
    assert.equal(first.duplicates, 0)
    assert.ok(got.length === 8)
    for (let i = 1; i < got.length; i += 1) {
      assert.ok(String(got[i].event_time) >= String(got[i - 1].event_time), 'events arrive in time order')
    }
    const replay = await source.subscribeEvents(async () => { throw new Error('replayed event must not reach handler') })
    assert.equal(replay.ingested, 0, 'replay ingests nothing new')
    assert.equal(replay.duplicates, 8, 'replay counts 8 duplicates')
    const direct = await source.ingestEvents([{ event_id: 'evt-x-1' }, { event_id: 'evt-x-1' }, { event_id: 'evt-x-2' }])
    assert.deepEqual({ ingested: direct.ingested, duplicates: direct.duplicates }, { ingested: 2, duplicates: 1 })

    // duplicate events inside one feed page are counted, not double-ingested
    await setScenario(port, 'duplicate_events', 0)
    const dupSource = createTikTokOrderSource({ sourceMode: 'mock_fixture', shop: SHOP, client })
    const dupGot = []
    const dup = await dupSource.subscribeEvents(async (event) => { dupGot.push(event) })
    assert.equal(dupGot.length, 8, 'duplicate feed still delivers 8 unique events')
    assert.ok(dup.duplicates >= 1, 'in-feed duplicate counted')
    await resetScenario(port)

    // retryable 429 then success
    await setScenario(port, 'rate_limit_once', 1)
    const retryClient = createTikTokMockClient({ baseUrl, shop: SHOP, timeoutMs: 3000, maxRetries: 3, baseDelayMs: 10 })
    const retryList = await retryClient.listOrders({ shop: SHOP, pageSize: 1 })
    assert.equal(retryList.orders.length, 1)
    assert.equal(retryClient.lastAttemptCount, 2, '429 retried once then succeeded')
    await resetScenario(port)

    // retryable 500 then success
    await setScenario(port, 'server_error_once', 1)
    const errClient = createTikTokMockClient({ baseUrl, shop: SHOP, timeoutMs: 3000, maxRetries: 3, baseDelayMs: 10 })
    const errList = await errClient.listOrders({ shop: SHOP, pageSize: 1 })
    assert.equal(errList.orders.length, 1)
    assert.equal(errClient.lastAttemptCount, 2, '500 retried once then succeeded')
    await resetScenario(port)

    // invalid response: non-retryable, exactly 1 attempt
    await setScenario(port, 'invalid_response', 1)
    const badClient = createTikTokMockClient({ baseUrl, shop: SHOP, timeoutMs: 3000, maxRetries: 3, baseDelayMs: 10 })
    await assert.rejects(() => badClient.listOrders({ shop: SHOP }), (e) => e instanceof TikTokMockClientError && e.code === 'TIKTOK_MOCK_INVALID_RESPONSE' && e.retryable === false)
    assert.equal(badClient.lastAttemptCount, 1, 'invalid response is not retried')
    await resetScenario(port)

    // unknown order: 404 non-retryable
    await assert.rejects(() => client.getOrder('5771000000000000999'), (e) => e.code === 'TIKTOK_MOCK_HTTP_ERROR' && e.status === 404 && e.retryable === false)

    // timeout: server delays 12s, client times out at 500ms, retries bounded.
    // uses=2 so BOTH attempts (initial + 1 retry) hit the delay.
    await setScenario(port, 'timeout', 2)
    const slowClient = createTikTokMockClient({ baseUrl, shop: SHOP, timeoutMs: 500, maxRetries: 1, baseDelayMs: 10 })
    await assert.rejects(() => slowClient.listOrders({ shop: SHOP }), (e) => e.code === 'TIKTOK_MOCK_TIMEOUT' && e.retryable === true)
    assert.equal(slowClient.lastAttemptCount, 2, 'timeout retried exactly maxRetries times')
    await resetScenario(port)

    // missing field: order 0002 loses total_price -> revenue 0, flagged
    await setScenario(port, 'missing_field', 0)
    const missing = await client.getOrder('5771000000000000002')
    assert.equal(missing.total_price, undefined, 'mock omits total_price in this scenario')
    const missingPayload = source.toImportPayload(missing)
    assert.equal(missingPayload.order.revenue, 0)
    assert.equal(missingPayload.missing_total_price, true)
    await resetScenario(port)

    // non-loopback baseUrl refused
    assert.throws(() => createTikTokMockClient({ baseUrl: 'https://open-api.tiktokglobalshop.com' }), /non-loopback/)
  } finally {
    await handle.close()
  }

  // ---- official_partner_api: interface only, never calls LIVE ----
  const officialSource = createTikTokOrderSource({ sourceMode: 'official_partner_api', shop: SHOP })
  const officialHealth = await officialSource.health()
  assert.equal(officialHealth.status, 'not_activated')
  assert.equal(officialHealth.activated, false)
  assert.equal(officialSource.capabilities().supports.listOrders, false)
  await assert.rejects(() => officialSource.listOrders(), (e) => e.code === TIKTOK_PARTNER_API_NOT_ACTIVATED)
  await assert.rejects(() => officialSource.getOrder('5771000000000000001'), (e) => e.code === TIKTOK_PARTNER_API_NOT_ACTIVATED)
  await assert.rejects(() => officialSource.listOrderUpdates(), (e) => e.code === TIKTOK_PARTNER_API_NOT_ACTIVATED)

  // constructor guards
  assert.throws(() => createTikTokOrderSource({ sourceMode: 'bogus', shop: SHOP }), /requires a tiktok sourceMode/)
  assert.throws(() => createTikTokOrderSource({ sourceMode: 'mock_fixture', shop: '' }), /requires a shop/)

  writeLine('tiktok adapter + mock client guard passed')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
