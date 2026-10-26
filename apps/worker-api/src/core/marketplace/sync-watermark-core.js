// Durable per-shop/per-flow sync watermarks for marketplace order sync.
//
// Purpose: scheduled syncs must fetch only what changed since the last
// successful run instead of re-scanning a fixed 7/30-day window. The
// watermark is the highest source update_time (epoch seconds) that was
// fully listed AND imported. It only advances after a clean list+import;
// a small configurable overlap re-reads the boundary so late updates are
// never missed, and the existing import change filters deduplicate the
// overlap. State lives in D1 (main DB), one row per platform+shop+flow.

const WATERMARK_TABLE = 'marketplace_sync_watermarks'
const ensuredDbs = new WeakSet()

function cleanText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim()
}

export function syncShopKey(shop = {}) {
  return cleanText(shop.api_shop_id || shop.shop_name || shop.user_name).toLowerCase()
}

export function resolveWatermarkOverlapSeconds(env = {}, options = {}) {
  const raw = Number(options.watermark_overlap_seconds ?? options.watermarkOverlapSeconds ?? env.SYNC_WATERMARK_OVERLAP_SECONDS)
  if (!Number.isFinite(raw)) return 900
  return Math.max(0, Math.min(Math.round(raw), 86400))
}

export function resolveWatermarkMaxCatchupSeconds(env = {}, options = {}) {
  const raw = Number(options.watermark_max_catchup_seconds ?? options.watermarkMaxCatchupSeconds ?? env.SYNC_WATERMARK_MAX_CATCHUP_SECONDS)
  if (!Number.isFinite(raw)) return 30 * 86400
  return Math.max(0, Math.min(Math.round(raw), 90 * 86400))
}

// Pure window math, exported for tests. Returns the epoch second the next
// list call should start from.
// - No watermark yet: the caller's configured lookback window.
// - Fresh watermark: watermark minus overlap (steady state, unchanged).
// - Stale watermark (shop paused longer than the lookback): CATCH UP from
//   watermark minus overlap, widened beyond the lookback but bounded by
//   maxCatchupSeconds, so a long pause cannot silently skip orders whose
//   update_time falls between the lookback floor and the watermark.
//   Updates older than the catch-up cap remain the responsibility of the
//   status-sync backstop (30-day DB-driven) and manual full syncs.
export function syncWindowStartEpoch({ nowEpoch, lookbackSeconds, watermarkEpoch = 0, overlapSeconds = 900, maxCatchupSeconds = 30 * 86400 } = {}) {
  const now = Number(nowEpoch) || Math.floor(Date.now() / 1000)
  const lookback = Math.max(0, Number(lookbackSeconds) || 0)
  const floor = now - lookback
  const wm = Number(watermarkEpoch) || 0
  if (!wm) return floor
  const candidate = wm - Math.max(0, Number(overlapSeconds) || 0)
  if (candidate >= floor) return candidate
  const cap = Math.max(lookback, Math.max(0, Number(maxCatchupSeconds) || 0))
  return Math.max(now - cap, candidate)
}

// Format an epoch second the way the Lazada window builder does
// (Bangkok wall time with explicit +07:00 offset).
export function bangkokIsoFromEpoch(epochSeconds) {
  const shifted = new Date((Number(epochSeconds) || 0) * 1000 + 7 * 3600 * 1000)
  const pad = (n) => String(n).padStart(2, '0')
  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}T${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}:${pad(shifted.getUTCSeconds())}+07:00`
}

export async function ensureSyncWatermarkTable(env) {
  if (!env?.DB || ensuredDbs.has(env.DB)) return
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS ${WATERMARK_TABLE} (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      platform TEXT NOT NULL,
      shop_key TEXT NOT NULL,
      flow TEXT NOT NULL DEFAULT 'orders',
      watermark_epoch INTEGER NOT NULL DEFAULT 0,
      last_status TEXT DEFAULT '',
      last_error TEXT DEFAULT '',
      last_fetched INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now', '+7 hours')),
      updated_at TEXT DEFAULT (datetime('now', '+7 hours')),
      UNIQUE(platform, shop_key, flow)
    )
  `).run()
  ensuredDbs.add(env.DB)
}

export async function loadSyncWatermark(env, { platform, shop, flow = 'orders' } = {}) {
  if (!env?.DB) return null
  await ensureSyncWatermarkTable(env)
  const shopKey = typeof shop === 'string' ? cleanText(shop).toLowerCase() : syncShopKey(shop)
  if (!shopKey) return null
  const row = await env.DB.prepare(`
    SELECT watermark_epoch, last_status, last_error, updated_at
    FROM ${WATERMARK_TABLE}
    WHERE platform = ? AND shop_key = ? AND flow = ?
    LIMIT 1
  `).bind(cleanText(platform).toLowerCase(), shopKey, cleanText(flow) || 'orders').first()
  if (!row) return null
  return {
    epoch: Number(row.watermark_epoch) || 0,
    status: cleanText(row.last_status),
    error: cleanText(row.last_error),
    updatedAt: cleanText(row.updated_at)
  }
}

// Advance-only upsert. Callers invoke this strictly after a fully
// successful list+import; when the candidate epoch does not exceed the
// stored one the write is skipped entirely (no-op ticks stay write-free).
export async function advanceSyncWatermark(env, { platform, shop, flow = 'orders', epoch, fetched = 0 } = {}) {
  if (!env?.DB) return { advanced: false, reason: 'no_db' }
  const candidate = Math.floor(Number(epoch) || 0)
  if (!candidate) return { advanced: false, reason: 'no_epoch' }
  const shopKey = typeof shop === 'string' ? cleanText(shop).toLowerCase() : syncShopKey(shop)
  if (!shopKey) return { advanced: false, reason: 'no_shop' }
  await ensureSyncWatermarkTable(env)
  const current = await loadSyncWatermark(env, { platform, shop, flow })
  if (current && candidate <= current.epoch) return { advanced: false, reason: 'not_newer', epoch: current.epoch }
  await env.DB.prepare(`
    INSERT INTO ${WATERMARK_TABLE} (platform, shop_key, flow, watermark_epoch, last_status, last_error, last_fetched, updated_at)
    VALUES (?, ?, ?, ?, 'ok', '', ?, datetime('now', '+7 hours'))
    ON CONFLICT(platform, shop_key, flow) DO UPDATE SET
      watermark_epoch = excluded.watermark_epoch,
      last_status = 'ok',
      last_error = '',
      last_fetched = excluded.last_fetched,
      updated_at = excluded.updated_at
    WHERE excluded.watermark_epoch > ${WATERMARK_TABLE}.watermark_epoch
  `).bind(cleanText(platform).toLowerCase(), shopKey, cleanText(flow) || 'orders', candidate, Math.max(0, Math.floor(Number(fetched) || 0))).run()
  return { advanced: true, epoch: candidate }
}
