// Lazada incremental sync helpers — SHV-LAZADA-REALTIME-20261116 (A3).
//
// This module does NOT re-implement the order pull: importLazadaShop
// (routes/api-sync/lazada/orders/sync.js) remains the single list+import path.
// What lives here:
//   * the Lazada raw-status transition table (advisory classification only —
//     Lazada is the source of truth, an unexpected transition is a warning,
//     never a reason to drop an order),
//   * coverage assessment: the update_after -> created_after fallback and a
//     missing updated_at must be reported as DEGRADED, never as healthy
//     realtime,
//   * the ORDER_ID_OWNER_CONFLICT pre-check, mirroring the import-orders-v2
//     409 guard (foundation-orders.js saveOrderFeeDetails): same order_id
//     under a different (platform, shop) owner is rejected before import,
//   * bounded retry/backoff for transient API errors (never for auth errors),
//   * a thin runner that wraps importLazadaShop with that retry, reads the
//     watermark before/after, and returns one structured result.
// The watermark itself still advances ONLY inside importLazadaShop, and only
// when the list stayed clean and the import fully persisted (existing guard).

import {
  advanceSyncWatermark,
  loadSyncWatermark,
  syncWindowStartEpoch,
  resolveWatermarkOverlapSeconds,
  resolveWatermarkMaxCatchupSeconds,
  bangkokIsoFromEpoch
} from '../marketplace/sync-watermark-core.js'

export { loadSyncWatermark, advanceSyncWatermark, syncWindowStartEpoch, bangkokIsoFromEpoch }

// Lazada /orders/get documented statuses (open.lazada.com order reference,
// corroborated by docs.intelligent.page/connectors/lazada): unpaid, pending,
// packed, canceled, ready_to_ship, delivered, returned, shipped, failed,
// topack, toship, lost, lost_by_3pl, damaged_by_3pl, failed_delivery,
// shipped_back, shipped_back_success, shipped_back_failed, package_scrapped.
export const LAZADA_ORDER_STATUS_TRANSITIONS = Object.freeze({
  unpaid: ['pending', 'canceled'],
  pending: ['packed', 'topack', 'canceled'],
  topack: ['packed', 'toship', 'canceled'],
  packed: ['ready_to_ship', 'toship', 'canceled'],
  toship: ['shipped', 'ready_to_ship', 'canceled'],
  ready_to_ship: ['shipped', 'canceled'],
  shipped: ['delivered', 'failed_delivery', 'lost', 'lost_by_3pl', 'damaged_by_3pl', 'returned', 'shipped_back'],
  delivered: ['returned', 'shipped_back'],
  failed_delivery: ['shipped_back', 'returned', 'shipped_back_success', 'shipped_back_failed'],
  returned: [],
  canceled: [],
  shipped_back: ['shipped_back_success', 'shipped_back_failed'],
  shipped_back_success: [],
  shipped_back_failed: [],
  lost: [],
  lost_by_3pl: [],
  damaged_by_3pl: [],
  failed: [],
  package_scrapped: []
})

export const LAZADA_TERMINAL_STATUSES = Object.freeze(
  Object.entries(LAZADA_ORDER_STATUS_TRANSITIONS)
    .filter(([, next]) => next.length === 0)
    .map(([status]) => status)
)

function cleanText(value) {
  return String(value ?? '').replace(/ /g, ' ').trim()
}

function normalizeLazadaRawStatus(value) {
  return cleanText(value).toLowerCase().replace(/[\s-]+/g, '_')
}

// Advisory only. Returns { allowed, terminal, reason }.
// Unknown statuses are NOT allowed silently: they return allowed:false with
// reason 'unknown_status' so the caller can warn, while the API data itself
// is still imported (Lazada remains authoritative).
export function classifyLazadaStatusTransition(fromStatus, toStatus) {
  const from = normalizeLazadaRawStatus(fromStatus)
  const to = normalizeLazadaRawStatus(toStatus)
  if (!from || !to) return { allowed: false, terminal: false, reason: 'missing_status' }
  if (from === to) return { allowed: true, terminal: LAZADA_TERMINAL_STATUSES.includes(from), reason: 'unchanged' }
  const knownFrom = Object.prototype.hasOwnProperty.call(LAZADA_ORDER_STATUS_TRANSITIONS, from)
  const knownTo = Object.prototype.hasOwnProperty.call(LAZADA_ORDER_STATUS_TRANSITIONS, to)
  if (!knownFrom || !knownTo) return { allowed: false, terminal: false, reason: 'unknown_status' }
  const allowed = LAZADA_ORDER_STATUS_TRANSITIONS[from].includes(to)
  return {
    allowed,
    terminal: LAZADA_TERMINAL_STATUSES.includes(to),
    reason: allowed ? 'allowed_transition' : 'unexpected_transition'
  }
}

export function countMissingUpdatedAt(rows = []) {
  let missing = 0
  for (const row of Array.isArray(rows) ? rows : []) {
    const updated = cleanText(row?.updated_at || row?.updated_time || row?.update_time)
    if (!updated) missing += 1
  }
  return missing
}

// Coverage is a reporting fact, not a vibe. Any of these makes the run
// DEGRADED and it must never be presented as healthy realtime:
//   * the list fell back from update_after to created_after (an
//     orders/get warning) — old-order status changes can be missed, so the
//     next run must retry the same window (importLazadaShop already refuses
//     to advance the watermark in this case),
//   * fetched rows carry no usable updated_at, so no watermark can be
//     computed from them.
export function assessLazadaSyncCoverage({ warnings = [], fetchedCount = 0, missingUpdatedAtCount = 0, maxUpdatedEpoch = 0 } = {}) {
  const reasons = []
  const fallbackUsed = (Array.isArray(warnings) ? warnings : [])
    .some(warning => cleanText(warning?.stage) === 'orders/get')
  if (fallbackUsed) reasons.push('degraded_created_window')
  if (fetchedCount > 0 && missingUpdatedAtCount >= fetchedCount) {
    reasons.push('degraded_missing_updated_at')
  } else if (missingUpdatedAtCount > 0 && !maxUpdatedEpoch) {
    reasons.push('degraded_missing_updated_at')
  }
  if (!reasons.length) return { coverage: 'full', degraded: false, reasons }
  return { coverage: reasons[0], degraded: true, reasons }
}

// Mirror of the import-orders-v2 ORDER_ID_OWNER_CONFLICT guard, applied at
// the list stage: an order_id that already exists in orders_v2 under a
// different shop must not be imported under this shop. Comparison matches
// the 409 guard (exact cleanText platform+shop, no case folding).
export async function validateLazadaOrderOwnership(env, shop = {}, orderIds = []) {
  const ids = [...new Set((Array.isArray(orderIds) ? orderIds : []).map(cleanText).filter(Boolean))]
  if (!ids.length) return { checked: 0, conflicts: [] }
  const expectedShopNames = new Set(
    [shop.shop_name, shop.user_name, shop.api_shop_id].map(cleanText).filter(Boolean)
  )
  const conflicts = []
  for (let offset = 0; offset < ids.length; offset += 80) {
    const part = ids.slice(offset, offset + 80)
    const placeholders = part.map(() => '?').join(',')
    const { results } = await env.DB.prepare(`
      SELECT order_id, platform, shop
      FROM orders_v2
      WHERE order_id IN (${placeholders})
    `).bind(...part).all()
    for (const found of results || []) {
      const orderId = cleanText(found.order_id)
      const platform = cleanText(found.platform)
      const ownerShop = cleanText(found.shop)
      // Only NON-EMPTY owner info can prove a conflict at list stage. A row
      // with no owner recorded is not provable — the import-orders-v2
      // ORDER_ID_OWNER_CONFLICT 409 guard remains the backstop at fee-save.
      // (Mirrors the filter in lazada/orders/sync.js.)
      const otherPlatform = platform && platform !== 'lazada'
      const otherShop = ownerShop && !expectedShopNames.has(ownerShop)
      if (otherPlatform || otherShop) {
        conflicts.push({ order_id: orderId, existing_platform: platform, existing_shop: ownerShop })
      }
    }
  }
  return { checked: ids.length, conflicts }
}

// Transient = worth ONE bounded retry: rate limits, 5xx, network blips.
// Auth/permission errors (401/403, IllegalAccessToken, invalid token) and
// validation errors are NEVER retried.
export function isTransientLazadaError(error) {
  const message = String(error?.message || error || '')
  if (/illegalaccesstoken|invalid.?token|unauthor|forbidden|permission|400|401|403|404/i.test(message)) return false
  return /429|rate.?limit|too many requests|timeout|timed out|ECONN|EAI_AGAIN|ENOTFOUND|ECONNRESET|502|503|504|5\d\d|service unavailable|bad gateway|gateway timeout|network/i.test(message)
}

const sleepDefault = ms => new Promise(resolve => setTimeout(resolve, ms))

export async function withLazadaRetry(fn, { maxAttempts = 2, baseDelayMs = 500, isTransient = isTransientLazadaError, sleep = sleepDefault } = {}) {
  const attempts = Math.max(1, Math.min(Number(maxAttempts) || 2, 3))
  let lastError = null
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const value = await fn(attempt)
      return { value, attempts: attempt }
    } catch (error) {
      lastError = error
      if (attempt >= attempts || !isTransient(error)) throw error
      await sleep(baseDelayMs * attempt)
    }
  }
  throw lastError
}

// Thin runner around an injected importLazadaShop (core.importLazadaShop in
// production; a stub in unit tests). The import itself is idempotent — the
// change filter dedups the overlap window and importOrdersV2 upserts — so
// ONE retry of a transient failure cannot double-write. The watermark is
// read before/after for the report only; advancing stays inside the import.
export async function runLazadaIncrementalSync(env, cors, shop, options = {}) {
  const importLazadaShop = options.importLazadaShop
  if (typeof importLazadaShop !== 'function') throw new Error('runLazadaIncrementalSync requires importLazadaShop')
  const watermarkBefore = await loadSyncWatermark(env, { platform: 'lazada', shop, flow: 'orders' }).catch(() => null)
  const { value: result, attempts } = await withLazadaRetry(
    () => importLazadaShop(env, cors, shop, { ...(options.syncOptions || {}), use_watermark: true }),
    { maxAttempts: options.maxAttempts ?? 2, baseDelayMs: options.baseDelayMs ?? 500 }
  )
  const watermarkAfter = await loadSyncWatermark(env, { platform: 'lazada', shop, flow: 'orders' }).catch(() => null)
  const coverage = assessLazadaSyncCoverage({
    warnings: result?.warnings || [],
    fetchedCount: Number(result?.fetched || 0),
    missingUpdatedAtCount: Number(result?.missing_updated_at_count || 0),
    maxUpdatedEpoch: Number(result?.max_updated_epoch || 0)
  })
  return {
    shop: cleanText(shop?.shop_name || shop?.user_name || shop?.api_shop_id),
    coverage: coverage.coverage,
    degraded: coverage.degraded,
    coverage_reasons: coverage.reasons,
    retry_attempts: attempts,
    watermark_before_epoch: watermarkBefore?.epoch || 0,
    watermark_after_epoch: watermarkAfter?.epoch || 0,
    watermark_advanced: Boolean(result?.watermark_advanced),
    fetched: Number(result?.fetched || 0),
    imported_orders: Number(result?.imported_orders || 0),
    imported_items: Number(result?.imported_items || 0),
    skipped_unchanged: Number(result?.skipped_unchanged || 0),
    owner_conflicts: Number(result?.owner_conflicts || 0),
    missing_updated_at_count: Number(result?.missing_updated_at_count || 0),
    warnings: result?.warnings || []
  }
}

export default runLazadaIncrementalSync
