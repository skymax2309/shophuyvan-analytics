// Unit tests for Lazada incremental sync + scheduler planning
// (SHV-LAZADA-REALTIME-20261116, A3/A4). Run: node scripts/test-lazada-incremental-sync.mjs
// Pure: no Worker, no D1, no network. DB access is via a stub env.DB.
// Also covers the sync.js owner-conflict filter through the real
// installApiSyncLazadaOrdersSync core stub (same style as the baseline
// test-cron-order-incremental-lazada.mjs).
import assert from 'node:assert/strict'
import {
  classifyLazadaStatusTransition,
  assessLazadaSyncCoverage,
  countMissingUpdatedAt,
  validateLazadaOrderOwnership,
  isTransientLazadaError,
  withLazadaRetry,
  runLazadaIncrementalSync,
  LAZADA_TERMINAL_STATUSES
} from '../apps/worker-api/src/core/marketplace/lazada-incremental-sync.js'
import {
  coalesceLazadaQueueSignals,
  planLazadaSyncRun,
  summarizeLazadaSyncBacklog,
  estimateCronChangeCost,
  estimateLazadaSyncCost,
  LAZADA_REALTIME_LIMITS
} from '../apps/worker-api/src/core/marketplace/lazada-sync-scheduler.js'
import { installApiSyncLazadaOrdersSync } from '../apps/worker-api/src/routes/api-sync/lazada/orders/sync.js'

// ---- A3.1 status transitions (advisory classification) ----
assert.equal(classifyLazadaStatusTransition('pending', 'packed').allowed, true)
assert.equal(classifyLazadaStatusTransition('packed', 'ready_to_ship').allowed, true)
assert.equal(classifyLazadaStatusTransition('pending', 'ready_to_ship').allowed, false, 'packing cannot be skipped: pending -> packed -> ready_to_ship')
assert.equal(classifyLazadaStatusTransition('ready_to_ship', 'shipped').allowed, true)
assert.equal(classifyLazadaStatusTransition('shipped', 'delivered').allowed, true)
assert.equal(classifyLazadaStatusTransition('delivered', 'returned').allowed, true)
assert.equal(classifyLazadaStatusTransition('pending', 'delivered').allowed, false)
assert.equal(classifyLazadaStatusTransition('pending', 'delivered').reason, 'unexpected_transition')
assert.equal(classifyLazadaStatusTransition('delivered', 'pending').allowed, false)
assert.equal(classifyLazadaStatusTransition('canceled', 'pending').allowed, false)
assert.equal(classifyLazadaStatusTransition('canceled', 'canceled').terminal, true)
assert.equal(LAZADA_TERMINAL_STATUSES.includes('canceled'), true)
assert.equal(LAZADA_TERMINAL_STATUSES.includes('shipped'), false)
assert.equal(classifyLazadaStatusTransition('pending', 'no_such_status').reason, 'unknown_status')
assert.equal(classifyLazadaStatusTransition('', 'pending').reason, 'missing_status')

// ---- A3.2 coverage assessment: fallback / missing updated_at are DEGRADED ----
assert.deepEqual(assessLazadaSyncCoverage({ warnings: [], fetchedCount: 2, missingUpdatedAtCount: 0, maxUpdatedEpoch: 1700000000 }), { coverage: 'full', degraded: false, reasons: [] })
assert.equal(assessLazadaSyncCoverage({ warnings: [{ stage: 'orders/get', message: 'fallback' }], fetchedCount: 2 }).coverage, 'degraded_created_window')
assert.equal(assessLazadaSyncCoverage({ warnings: [{ stage: 'orders/get', message: 'fallback' }], fetchedCount: 2 }).degraded, true)
assert.equal(assessLazadaSyncCoverage({ warnings: [], fetchedCount: 2, missingUpdatedAtCount: 2, maxUpdatedEpoch: 0 }).coverage, 'degraded_missing_updated_at')
assert.equal(assessLazadaSyncCoverage({ warnings: [], fetchedCount: 0, missingUpdatedAtCount: 0, maxUpdatedEpoch: 0 }).coverage, 'full')
assert.equal(countMissingUpdatedAt([{ updated_at: '2026-01-01 00:00:00' }, { created_at: '2026-01-01 00:00:00' }, {}]), 2)

// ---- A3.3 owner-conflict pre-check mirrors the 409 guard ----
function stubDb(rows) {
  return {
    prepare(sql) {
      assert.match(sql, /FROM orders_v2/)
      return {
        bind(...ids) {
          return {
            async all() {
              return { results: rows.filter(row => ids.includes(row.order_id)) }
            }
          }
        }
      }
    }
  }
}
{
  const env = { DB: stubDb([
    { order_id: 'LZ-OWN-1', platform: 'lazada', shop: 'shop-gamma' },
    { order_id: 'LZ-OWN-2', platform: 'lazada', shop: 'shop-delta' },
    { order_id: 'LZ-OWN-3', platform: 'shopee', shop: 'shop-gamma' },
    { order_id: 'LZ-OWN-4', platform: 'lazada', shop: '' }
  ]) }
  const shop = { shop_name: 'shop-gamma', user_name: 'shop-gamma', api_shop_id: '2001' }
  const result = await validateLazadaOrderOwnership(env, shop, ['LZ-OWN-1', 'LZ-OWN-2', 'LZ-OWN-3', 'LZ-OWN-4', 'LZ-OWN-5'])
  assert.equal(result.checked, 5)
  assert.equal(result.conflicts.length, 2)
  assert.deepEqual(result.conflicts.map(c => c.order_id).sort(), ['LZ-OWN-2', 'LZ-OWN-3'])
  // Rows without owner info are not provable conflicts at list stage;
  // the import-orders-v2 409 guard remains the backstop at fee-save.
  assert.equal(result.conflicts.some(c => c.order_id === 'LZ-OWN-4'), false)
}

// ---- A3.4 bounded retry: transient only, never auth ----
assert.equal(isTransientLazadaError(new Error('HTTP 429 rate limit')), true)
assert.equal(isTransientLazadaError(new Error('503 Service Unavailable')), true)
assert.equal(isTransientLazadaError(new Error('ECONNRESET')), true)
assert.equal(isTransientLazadaError(new Error('IllegalAccessToken')), false)
assert.equal(isTransientLazadaError(new Error('401 Unauthorized')), false)
assert.equal(isTransientLazadaError(new Error('permission denied')), false)
{
  let calls = 0
  const { value, attempts } = await withLazadaRetry(async () => {
    calls += 1
    if (calls === 1) throw new Error('503 Service Unavailable')
    return 'ok'
  }, { maxAttempts: 2, baseDelayMs: 1, sleep: async () => {} })
  assert.equal(value, 'ok')
  assert.equal(attempts, 2)
}
{
  let calls = 0
  await assert.rejects(
    withLazadaRetry(async () => { calls += 1; throw new Error('IllegalAccessToken') }, { maxAttempts: 3, baseDelayMs: 1, sleep: async () => {} }),
    /IllegalAccessToken/
  )
  assert.equal(calls, 1, 'auth errors must not be retried')
}
{
  let calls = 0
  await assert.rejects(
    withLazadaRetry(async () => { calls += 1; throw new Error('503 Service Unavailable') }, { maxAttempts: 2, baseDelayMs: 1, sleep: async () => {} }),
    /503/
  )
  assert.equal(calls, 2, 'transient errors retry at most maxAttempts times')
}

// ---- A3.5 runner: watermark before/after + coverage, no double advance ----
{
  const watermarkEpochs = [1700000000]
  const env = {
    DB: {
      prepare(sql) {
        if (/CREATE TABLE IF NOT EXISTS marketplace_sync_watermarks/.test(sql)) {
          return { async run() { return {} } }
        }
        if (/FROM marketplace_sync_watermarks/.test(sql)) {
          return {
            bind() {
              return { async first() { return { watermark_epoch: watermarkEpochs[0], last_status: 'ok', last_error: '', updated_at: '' } } }
            }
          }
        }
        throw new Error('unexpected SQL in runner test: ' + sql.slice(0, 80))
      }
    }
  }
  const result = await runLazadaIncrementalSync(env, {}, { shop_name: 'shop-gamma', api_shop_id: '2001' }, {
    maxAttempts: 2,
    importLazadaShop: async () => {
      watermarkEpochs[0] = 1700001000
      return { warnings: [], fetched: 2, imported_orders: 2, imported_items: 2, skipped_unchanged: 0, watermark_advanced: true, missing_updated_at_count: 0, max_updated_epoch: 1700001000 }
    }
  })
  assert.equal(result.coverage, 'full')
  assert.equal(result.degraded, false)
  assert.equal(result.watermark_before_epoch, 1700000000)
  assert.equal(result.watermark_after_epoch, 1700001000)
  assert.equal(result.watermark_advanced, true)
  assert.equal(result.retry_attempts, 1)
}
{
  // Degraded run surfaces through the runner (fallback warning).
  const env = { DB: { prepare() { throw new Error('no db in this branch') } } }
  const result = await runLazadaIncrementalSync(
    { DB: { prepare(sql) { if (/CREATE TABLE/.test(sql)) return { async run() { return {} } }; return { bind() { return { async first() { return null } } } } } } },
    {},
    { shop_name: 'shop-gamma' },
    {
      importLazadaShop: async () => ({
        warnings: [{ stage: 'orders/get', message: 'fallback to created window' }],
        fetched: 1, imported_orders: 1, imported_items: 1, skipped_unchanged: 0,
        watermark_advanced: false, missing_updated_at_count: 0, max_updated_epoch: 1700001000
      })
    }
  )
  assert.equal(result.coverage, 'degraded_created_window')
  assert.equal(result.degraded, true)
  assert.equal(result.watermark_advanced, false)
}

// ---- A3.6 sync.js filter: wrong-shop order excluded, same-shop kept (real core) ----
{
  let importedPayload = null
  const core = {
    ORDER_SOURCE_MODES: { API_SYNC: 'api_sync' },
    buildLazadaOrderWindow: () => ({ update_after: '2026-09-02T00:00:00+07:00', update_before: '2026-09-03T23:59:59+07:00' }),
    callLazadaWithShop: async (_env, _shop, path) => {
      if (path === '/orders/get') return { data: { orders: [
        { order_id: 'LZ-KEEP-1', updated_at: '2026-09-03 07:10:00', created_at: '2026-09-03 06:10:00', statuses: ['pending'] },
        { order_id: 'LZ-WRONG-SHOP-1', updated_at: '2026-09-03 07:11:00', created_at: '2026-09-03 06:11:00', statuses: ['pending'] }
      ] } }
      if (path === '/order/items/get') return { data: [] }
      return { data: {} }
    },
    cleanCarrier: value => String(value || ''),
    cleanText: value => String(value ?? '').trim(),
    compactFeeDetail: value => value,
    feeDetailToPayload: () => ({}),
    firstText: (...values) => values.map(value => String(value ?? '').trim()).find(Boolean) || '',
    importOrdersV2: async request => {
      importedPayload = await request.json()
      return Response.json({ imported_orders: importedPayload.orders.length, imported_items: importedPayload.items.length, order_push: { sent: 0, total: 0, notified: 0 } })
    },
    mapLazadaTraceStatus: () => null,
    mapPlatformStatus: () => ({ oms: 'PENDING', type: 'normal', reason: '', shipping: 'pending' }),
    normalizeLazadaDate: value => String(value || '').trim(),
    marketplaceContactFromLazadaOrder: () => ({}),
    nowBangkokText: () => '2026-09-03 07:20:00',
    pickFee: () => 0,
    preferOrderOrItems: () => 0,
    saveOrderFeeDetails: async () => 0,
    saveOrderTrackingCore: async () => ({}),
    upsertMarketplaceCustomerContact: async () => ({ status: 'ok' }),
    toMoney: value => Number(value || 0),
    trackingSummary: () => ({ events: [] }),
    uniqueTexts: values => [...new Set((values || []).map(value => String(value || '').trim()).filter(Boolean))]
  }
  installApiSyncLazadaOrdersSync(core)
  const env = {
    DB: {
      prepare(sql) {
        assert.match(sql, /FROM orders_v2/)
        return {
          bind(...ids) {
            assert.deepEqual([...ids].sort(), ['LZ-KEEP-1', 'LZ-WRONG-SHOP-1'])
            return {
              async all() {
                return { results: [
                  { order_id: 'LZ-WRONG-SHOP-1', platform: 'lazada', shop: 'shop-delta', source_mode: 'api_sync', source_updated_at: '2026-09-03 07:00:00', revenue: 100 }
                ] }
              }
            }
          }
        }
      }
    }
  }
  const result = await core.importLazadaShop(env, {}, { api_shop_id: '2001', shop_name: 'shop-gamma', user_name: 'shop-gamma' }, { fetch_trace: false, limit: 2 })
  assert.equal(result.owner_conflicts, 1)
  assert.equal(result.fetched, 1)
  assert.equal(result.imported_orders, 1)
  assert.deepEqual(importedPayload.orders.map(row => row.order_id), ['LZ-KEEP-1'])
  assert.equal(result.coverage, 'full')
  assert.equal(result.degraded, false)
}

// ---- A4.1 coalescing: one order, three pushes -> one plan ----
{
  const nowMs = 1700000000000
  const out = coalesceLazadaQueueSignals([
    { shop: 'shop-gamma', order_id: 'LZ-1', event_code: 'order', received_at_ms: nowMs },
    { shop: 'shop-gamma', order_id: 'LZ-1', event_code: 'order', received_at_ms: nowMs + 1000 },
    { shop: 'shop-gamma', order_id: 'LZ-1', event_code: 'order', received_at_ms: nowMs + 2000 },
    { shop: 'shop-gamma', order_id: 'LZ-2', event_code: 'order', received_at_ms: nowMs },
    { shop: 'shop-gamma', order_id: '', event_code: 'order', received_at_ms: nowMs }
  ], { nowMs })
  assert.equal(out.planned.length, 2)
  assert.equal(out.coalesced, 2)
  assert.equal(out.dropped, 1)
  assert.equal(out.planned.find(p => p.order_id === 'LZ-1').coalesced_count, 3)
  // Outside the debounce window the same order plans again (new signal).
  const out2 = coalesceLazadaQueueSignals([
    { shop: 'shop-gamma', order_id: 'LZ-1', event_code: 'order', received_at_ms: nowMs },
    { shop: 'shop-gamma', order_id: 'LZ-1', event_code: 'order', received_at_ms: nowMs + LAZADA_REALTIME_LIMITS.debounceMs + 1000 }
  ], { nowMs })
  assert.equal(out2.planned.length, 2)
}

// ---- A4.2 planner: quota levels drive the decision ----
{
  const shops = [{ shop_name: 'shop-gamma' }, { shop_name: 'shop-delta' }]
  const normal = planLazadaSyncRun({ level: 'NORMAL', canExecute: () => true }, { shops })
  assert.equal(normal.decision, 'run')
  assert.equal(normal.perShop[0].order_limit, 2)
  assert.equal(normal.perShop[0].status_limit, 2)
  assert.equal(normal.perShop[0].include_trace, true)
  assert.equal(normal.estimatedReads > 0, true)
  const exceeded = planLazadaSyncRun({ level: 'EXCEEDED', canExecute: () => false }, { shops })
  assert.equal(exceeded.decision, 'skip_quota_exceeded')
  assert.equal(exceeded.perShop.length, 0)
  const shed = planLazadaSyncRun({ level: 'SHED', canExecute: () => true }, { shops })
  assert.equal(shed.decision, 'run_essential_only')
  assert.equal(shed.perShop[0].include_trace, false)
  assert.equal(shed.deferredGroups.includes('ads_snapshot'), true)
  const unknown = planLazadaSyncRun({ level: 'UNKNOWN', canExecute: () => true }, { shops })
  assert.equal(unknown.decision, 'run_unknown_telemetry', 'UNKNOWN must never shed essential traffic on a guess')
  const cost = estimateLazadaSyncCost({ shops: 2, changedOrdersPerShop: 2 })
  assert.equal(cost.reads, 2 * (5 + 2 * 2))
  assert.equal(cost.writes, 2 * (1 + 3 * 2))
}

// ---- A4.3 backlog summary ----
{
  const nowMs = Date.parse('2026-11-16T12:00:00Z')
  const summary = summarizeLazadaSyncBacklog({
    queueRows: [
      { shop: 'shop-gamma', status: 'queued', created_at: '2026-11-16 11:00:00' },
      { shop: 'shop-gamma', status: 'quarantined', created_at: '2026-11-16 11:00:00' },
      { shop: 'shop-delta', status: 'done', created_at: '2026-11-16 10:00:00' }
    ],
    watermarkByShop: new Map([['shop-delta', { epoch: 1700000000 }]]),
    nowMs
  })
  assert.equal(summary.totals.queued, 1)
  assert.equal(summary.totals.quarantined, 1)
  assert.equal(summary.totals.done, 1)
  const gamma = summary.shops.find(s => s.shop === 'shop-gamma')
  assert.equal(gamma.health, 'backlogged', 'queued 1h with no successful sync is backlogged')
  const delta = summary.shops.find(s => s.shop === 'shop-delta')
  assert.equal(delta.health, 'ok')
}

// ---- A4.4 cron-change estimate is a linear upper bound ----
{
  const est = estimateCronChangeCost({ measuredReadsPerRun: 10, measuredWritesPerRun: 6, currentCronMinutes: 30, proposedCronMinutes: 15 })
  assert.equal(est.runs_per_day_current, 48)
  assert.equal(est.runs_per_day_proposed, 96)
  assert.equal(est.estimated_daily_reads_proposed, 960)
  assert.equal(est.estimated_daily_writes_proposed, 576)
}
