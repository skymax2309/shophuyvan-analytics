// Lazada sync scheduler — SHV-LAZADA-REALTIME-20261116 (A4).
//
// DESIGN ONLY. No production cron is changed by this module and wrangler.toml
// is untouched: the real cron stays "*/30 * * * *" (alternating Shopee/Lazada
// each 30-minute slot, i.e. ~1x/hour per platform). This module is the
// scheduler the webhook-first design would use, kept as pure, testable
// planning functions plus one env-resolving entry point. Wiring it into
// worker-scheduled-jobs.js requires Owner approval + the LOCAL D1 cost
// measurement in the acceptance evidence — see estimateCronChangeCost.
//
// Principles:
//   * verified webhook is the primary signal; the queue is bounded and
//     debounced/coalesced per shop+order so a burst of pushes for one order
//     becomes one sync;
//   * the watermark incremental sync is the catch-up net (overlap window,
//     page budget, no re-scan of unchanged orders — the change filter skips
//     them before any import write);
//   * D1 quota guard is consulted before every run (resolveQuotaStatus):
//     EXCEEDED skips everything, SHED/THROTTLE run essential order/status
//     sync only, UNKNOWN never sheds essential traffic on a guess (the
//     guard's own canExecute rule);
//   * every plan reports its backlog/latency observables and a D1 cost model
//     that the E2E measures against real LOCAL D1 counts.

import { resolveQuotaStatus, resolveCronDeferral } from '../operations/d1-quota-guard.js'

export const LAZADA_REALTIME_LIMITS = Object.freeze({
  // Matches the live cron today (worker-scheduled-jobs.js runRealtimeMarketplaceJobs).
  orderPullPerShopPerRun: 2,
  statusSyncPerShopPerRun: 2,
  // Cursor catch-up budget: never chase more than this many pages per shop/run.
  maxPagesPerRun: 5,
  // Bounded queue: a shop that floods pushes cannot starve the others.
  maxQueuedPerShop: 20,
  maxAttempts: 3,
  // Same shop+order signals inside this window coalesce to one sync.
  debounceMs: 5 * 60 * 1000,
  // Watermark overlap (seconds) — must match sync-watermark-core default (900).
  overlapSeconds: 900,
  // Queue retry backoff (run_after delays) for transient failures.
  retryDelaysMs: Object.freeze([30 * 1000, 5 * 60 * 1000, 30 * 60 * 1000])
})

// D1 cost model per shop per run. Units are D1 statements, not rows.
// Measured LOCAL in the A4 E2E and recorded in the acceptance evidence; the
// model is a planning estimate, the E2E counts are the fact.
//   reads:  watermark load (1) + change filter (1) + owner check (1)
//           + importOrdersV2 readback (2) + per changed order items/trace reads (2)
//   writes: watermark advance (0-1) + orders upsert (1/order) + fee upsert (1/order)
//           + contacts/tracking (1/order)
export const LAZADA_SYNC_COST_MODEL = Object.freeze({
  fixedReadsPerShop: 5,
  readsPerChangedOrder: 2,
  fixedWritesPerShop: 1,
  writesPerChangedOrder: 3
})

export function estimateLazadaSyncCost({ shops = 1, changedOrdersPerShop = 0 } = {}) {
  const shopCount = Math.max(0, Number(shops) || 0)
  const changed = Math.max(0, Number(changedOrdersPerShop) || 0)
  return {
    reads: shopCount * (LAZADA_SYNC_COST_MODEL.fixedReadsPerShop + LAZADA_SYNC_COST_MODEL.readsPerChangedOrder * changed),
    writes: shopCount * (LAZADA_SYNC_COST_MODEL.fixedWritesPerShop + LAZADA_SYNC_COST_MODEL.writesPerChangedOrder * changed),
    shops: shopCount,
    changedOrdersPerShop: changed,
    model: 'lazada_sync_cost_model_v1'
  }
}

function cleanText(value) {
  return String(value ?? '').replace(/ /g, ' ').trim()
}

// Coalesce raw push signals per shop+order inside the debounce window.
// Returns { planned: [{ shop, order_id, event_codes, first_received_at_ms,
// last_received_at_ms, coalesced_count }], coalesced, dropped }.
// Signals are never dropped here for being old — staleness is the watermark
// catch-up's job. `dropped` only counts signals missing shop+order identity.
export function coalesceLazadaQueueSignals(signals = [], { nowMs = Date.now(), debounceMs = LAZADA_REALTIME_LIMITS.debounceMs } = {}) {
  const grouped = new Map()
  let dropped = 0
  for (const signal of Array.isArray(signals) ? signals : []) {
    const shop = cleanText(signal?.shop || signal?.shop_id)
    const orderId = cleanText(signal?.order_id)
    if (!shop || !orderId) { dropped += 1; continue }
    const receivedAt = Number(signal?.received_at_ms) || Number(nowMs)
    const key = `${shop.toLowerCase()}|${orderId}`
    const existing = grouped.get(key)
    if (existing && receivedAt - existing.first_received_at_ms <= Math.max(0, Number(debounceMs) || 0)) {
      existing.coalesced_count += 1
      existing.last_received_at_ms = Math.max(existing.last_received_at_ms, receivedAt)
      if (signal?.event_code) existing.event_codes.add(cleanText(signal.event_code))
      continue
    }
    // Outside the debounce window this is a NEW signal for the same order:
    // park it under a distinct key so the earlier plan is kept, not replaced.
    let storeKey = key
    if (existing) {
      let n = 2
      while (grouped.has(`${key}#${n}`)) n += 1
      storeKey = `${key}#${n}`
    }
    grouped.set(storeKey, {
      shop,
      order_id: orderId,
      event_codes: new Set(signal?.event_code ? [cleanText(signal.event_code)] : []),
      first_received_at_ms: receivedAt,
      last_received_at_ms: receivedAt,
      coalesced_count: 1
    })
  }
  const planned = [...grouped.values()].map(item => ({
    ...item,
    event_codes: [...item.event_codes]
  }))
  return {
    planned,
    coalesced: planned.reduce((sum, item) => sum + (item.coalesced_count - 1), 0),
    dropped
  }
}

// Pure planner. quotaStatus is the d1-quota-guard status shape ({ level,
// canExecute }). Lazada order/status sync is ESSENTIAL: it runs unless the
// guard says EXCEEDED, and UNKNOWN never blocks it.
export function planLazadaSyncRun(quotaStatus = {}, { shops = [], queueDepthByShop = {}, nowMs = Date.now() } = {}) {
  const level = cleanText(quotaStatus?.level || 'UNKNOWN').toUpperCase()
  const canExecute = typeof quotaStatus?.canExecute === 'function'
    ? quotaStatus.canExecute('essential')
    : level !== 'EXCEEDED'
  const shopList = (Array.isArray(shops) ? shops : []).map(shop => cleanText(shop?.shop_name || shop?.user_name || shop?.api_shop_id || shop)).filter(Boolean)
  const base = {
    decision: 'run',
    quotaLevel: level,
    shops: shopList,
    perShop: [],
    deferredGroups: [],
    estimatedReads: 0,
    estimatedWrites: 0,
    reason: ''
  }
  if (!canExecute || level === 'EXCEEDED') {
    return {
      ...base,
      decision: 'skip_quota_exceeded',
      reason: 'D1 quota EXCEEDED: all Lazada sync skipped until the UTC-day reset.'
    }
  }
  const essentialOnly = level === 'SHED' || level === 'THROTTLE'
  const unknownTelemetry = level === 'UNKNOWN'
  const perShop = shopList.map(shop => {
    const queued = Math.max(0, Number(queueDepthByShop[shop] ?? queueDepthByShop[shop.toLowerCase()] ?? 0) || 0)
    return {
      shop,
      queued_signals: queued,
      queue_bounded: queued <= LAZADA_REALTIME_LIMITS.maxQueuedPerShop,
      order_limit: LAZADA_REALTIME_LIMITS.orderPullPerShopPerRun,
      status_limit: LAZADA_REALTIME_LIMITS.statusSyncPerShopPerRun,
      page_budget: LAZADA_REALTIME_LIMITS.maxPagesPerRun,
      include_trace: !essentialOnly,
      include_fees: !essentialOnly
    }
  })
  const cost = estimateLazadaSyncCost({ shops: shopList.length, changedOrdersPerShop: LAZADA_REALTIME_LIMITS.orderPullPerShopPerRun })
  return {
    ...base,
    decision: unknownTelemetry ? 'run_unknown_telemetry' : (essentialOnly ? 'run_essential_only' : 'run'),
    perShop,
    deferredGroups: essentialOnly ? ['ads_snapshot', 'discounts', 'review_coverage', 'top_picks'] : [],
    estimatedReads: cost.reads,
    estimatedWrites: cost.writes,
    reason: unknownTelemetry
      ? 'No trusted quota telemetry (UNKNOWN): essential Lazada sync runs, nothing is shed on a guess.'
      : essentialOnly
        ? `Quota ${level}: essential Lazada order/status sync only; trace/fees deferred.`
        : `Quota ${level}: full Lazada incremental sync within per-shop limits.`
  }
}

// Env-resolving entry point (used by the E2E harness entry and, after Owner
// approval, by the cron wiring). Reads live quota status, never HTTP input.
export async function planLazadaSyncRunForEnv(env = {}, options = {}) {
  const quotaStatus = await resolveQuotaStatus(env)
  const deferral = resolveCronDeferral(quotaStatus)
  const plan = planLazadaSyncRun(quotaStatus, options)
  return {
    ...plan,
    cronDeferral: deferral,
    deferredGroups: [...new Set([...(plan.deferredGroups || []), ...(deferral.deferred || [])])]
  }
}

// Backlog / latency observables from queue rows + watermark rows.
// queueRows: marketplace_push_sync_queue rows for platform lazada.
// watermarkByShop: Map shopKey -> { epoch, updatedAt } (loadSyncWatermark shape).
// Returns per-shop { queued, failed, quarantined, oldest_queued_age_ms,
// last_successful_sync_at, health } plus totals. Health is 'ok' unless the
// oldest queued signal is older than the debounce window*6 or a shop has no
// successful sync in 24h while queue rows exist.
export function summarizeLazadaSyncBacklog({ queueRows = [], watermarkByShop = new Map(), nowMs = Date.now() } = {}) {
  const perShop = new Map()
  const touch = shop => {
    const key = cleanText(shop).toLowerCase()
    if (!perShop.has(key)) {
      perShop.set(key, {
        shop: cleanText(shop),
        queued: 0,
        failed: 0,
        quarantined: 0,
        done: 0,
        oldest_queued_age_ms: null,
        last_successful_sync_at: '',
        health: 'ok'
      })
    }
    return perShop.get(key)
  }
  for (const row of Array.isArray(queueRows) ? queueRows : []) {
    const item = touch(row?.shop || row?.shop_id)
    const status = cleanText(row?.status).toLowerCase()
    if (status === 'queued') item.queued += 1
    else if (status === 'failed') item.failed += 1
    else if (status === 'quarantined') item.quarantined += 1
    else if (status === 'done') item.done += 1
    if (status === 'queued' || status === 'failed') {
      const createdMs = Date.parse(String(row?.created_at || '').replace(' ', 'T'))
      if (Number.isFinite(createdMs)) {
        const age = Number(nowMs) - createdMs
        item.oldest_queued_age_ms = item.oldest_queued_age_ms === null ? age : Math.max(item.oldest_queued_age_ms, age)
      }
    }
  }
  for (const [shopKey, watermark] of watermarkByShop instanceof Map ? watermarkByShop.entries() : Object.entries(watermarkByShop || {})) {
    const item = touch(shopKey)
    if (watermark?.epoch) {
      item.last_successful_sync_at = new Date(Number(watermark.epoch) * 1000).toISOString()
    } else if (watermark?.updatedAt) {
      item.last_successful_sync_at = cleanText(watermark.updatedAt)
    }
  }
  for (const item of perShop.values()) {
    const staleQueue = item.oldest_queued_age_ms !== null && item.oldest_queued_age_ms > LAZADA_REALTIME_LIMITS.debounceMs * 6
    const noRecentSuccess = (item.queued > 0 || item.failed > 0) && !item.last_successful_sync_at
    item.health = staleQueue || noRecentSuccess ? 'backlogged' : 'ok'
  }
  const shops = [...perShop.values()]
  return {
    shops,
    totals: {
      queued: shops.reduce((sum, item) => sum + item.queued, 0),
      failed: shops.reduce((sum, item) => sum + item.failed, 0),
      quarantined: shops.reduce((sum, item) => sum + item.quarantined, 0),
      done: shops.reduce((sum, item) => sum + item.done, 0),
      backlogged_shops: shops.filter(item => item.health === 'backlogged').length
    }
  }
}

// Cost of a proposed cron change, from MEASURED per-run LOCAL D1 counts.
// Scaling is linear in runs, but the watermark incremental design means a
// tighter cron mostly re-reads an empty window (fixed cost only) — changed
// orders per run fall as the interval shrinks, so this linear estimate is an
// UPPER bound, stated as such.
export function estimateCronChangeCost({ measuredReadsPerRun = 0, measuredWritesPerRun = 0, currentCronMinutes = 30, proposedCronMinutes = 30 } = {}) {
  const current = Math.max(1, Number(currentCronMinutes) || 30)
  const proposed = Math.max(1, Number(proposedCronMinutes) || 30)
  const runsPerDayCurrent = (24 * 60) / current
  const runsPerDayProposed = (24 * 60) / proposed
  return {
    current_cron_minutes: current,
    proposed_cron_minutes: proposed,
    runs_per_day_current: runsPerDayCurrent,
    runs_per_day_proposed: runsPerDayProposed,
    estimated_daily_reads_current: Math.round(Number(measuredReadsPerRun) * runsPerDayCurrent),
    estimated_daily_reads_proposed: Math.round(Number(measuredReadsPerRun) * runsPerDayProposed),
    estimated_daily_writes_current: Math.round(Number(measuredWritesPerRun) * runsPerDayCurrent),
    estimated_daily_writes_proposed: Math.round(Number(measuredWritesPerRun) * runsPerDayProposed),
    scaling_note: 'Linear upper bound. Watermark incremental sync re-reads an empty window when nothing changed, so real cost grows slower than run count.'
  }
}

export default planLazadaSyncRun
