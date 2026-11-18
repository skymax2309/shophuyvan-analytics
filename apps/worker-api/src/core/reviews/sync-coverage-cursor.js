import { requireReviewDatabase, resolveReviewMainDatabase } from './review-database-core.js'

const COVERAGE_TABLE = 'review_sync_coverage_cursor'

function cleanText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim()
}

function integerLimit(value, fallback, max) {
  const parsed = Number(value)
  return Math.max(1, Math.min(Number.isFinite(parsed) ? Math.round(parsed) : fallback, max))
}

export function reviewSyncBounds(options = {}) {
  return {
    shop_limit: integerLimit(options.shop_limit || options.shopLimit, 5, 5),
    item_limit: integerLimit(options.item_limit || options.itemLimit, 20, 30),
    max_pages: integerLimit(options.max_pages || options.maxPages, 1, 3),
    max_windows: integerLimit(options.max_windows || options.maxWindows, 1, 8),
    page_size: integerLimit(options.page_size || options.pageSize || options.limit, 50, 100),
    history_days: integerLimit(options.history_days || options.historyDays || options.days, 7, 84),
    window_days: integerLimit(options.window_days || options.windowDays, 7, 7),
    subrequest_budget: integerLimit(options.subrequest_budget, 32, 45),
    interval_hours: integerLimit(options.coverage_interval_hours || options.interval_hours, 24, 168)
  }
}

function parseCoverageTime(value) {
  const text = cleanText(value)
  if (!text) return 0
  const normalized = text.includes('T') ? text : text.replace(' ', 'T')
  const timestamp = Date.parse(/[zZ]|[+-]\d{2}:?\d{2}$/.test(normalized) ? normalized : `${normalized}+07:00`)
  return Number.isFinite(timestamp) ? timestamp : 0
}

export function isReviewCoverageStale(lastCheckedAt, now = Date.now(), intervalHours = 24) {
  const checkedAt = parseCoverageTime(lastCheckedAt)
  if (!checkedAt) return true
  const interval = integerLimit(intervalHours, 24, 168) * 60 * 60 * 1000
  return checkedAt <= Number(now) - interval
}

export function selectReviewCoverageCandidates(rows = [], options = {}) {
  const limit = integerLimit(options.limit || options.item_limit, 20, 30)
  const interval = options.interval_hours || options.coverage_interval_hours || 24
  const now = Number(options.now) || Date.now()
  return rows
    .filter(row => isReviewCoverageStale(row.last_checked_at, now, interval))
    .slice(0, limit)
}

export async function ensureReviewSyncCoverageTable(env) {
  const reviewDb = requireReviewDatabase(env)
  await reviewDb.prepare(`
    CREATE TABLE IF NOT EXISTS ${COVERAGE_TABLE} (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      platform TEXT NOT NULL,
      shop TEXT NOT NULL DEFAULT '',
      platform_item_id TEXT NOT NULL,
      last_checked_at TEXT DEFAULT '',
      last_status TEXT DEFAULT 'unknown',
      last_fetched_count INTEGER DEFAULT 0,
      last_saved_count INTEGER DEFAULT 0,
      last_media_count INTEGER DEFAULT 0,
      last_error TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now', '+7 hours')),
      updated_at TEXT DEFAULT (datetime('now', '+7 hours')),
      UNIQUE(platform, shop, platform_item_id)
    )
  `).run()
  await reviewDb.prepare(`
    CREATE INDEX IF NOT EXISTS idx_review_sync_coverage_due
    ON ${COVERAGE_TABLE}(platform, shop, last_checked_at)
  `).run()
}

export async function loadReviewCoverageCandidates(env, options = {}) {
  const bounds = reviewSyncBounds(options)
  const platform = cleanText(options.platform || 'lazada').toLowerCase()
  const shop = cleanText(options.shop)
  const params = [platform]
  const shopFilter = shop ? 'AND LOWER(s.shop) = ?' : ''
  if (shop) params.push(shop.toLowerCase())
  const coveragePoolLimit = Math.min(Math.max(bounds.item_limit * 32, 200), 1000)
  params.push(coveragePoolLimit)
  await ensureReviewSyncCoverageTable(env)
  const mainDb = resolveReviewMainDatabase(env)
  const reviewDb = requireReviewDatabase(env)
  const { results } = await mainDb.prepare(`
    SELECT s.platform, s.shop, s.shop_id, s.platform_item_id, s.item_sku,
           s.product_name, s.comment_count, s.rating_star, s.updated_at
    FROM marketplace_product_catalog_snapshots s
    WHERE s.platform = ?
      AND COALESCE(s.platform_item_id, '') != ''
      ${shopFilter}
    ORDER BY COALESCE(s.comment_count, 0) DESC,
             CASE WHEN COALESCE(s.rating_star, 0) > 0 THEN s.rating_star ELSE 999 END ASC,
             s.updated_at DESC
    LIMIT ?
  `).bind(...params).all()
  const cursorParams = [platform]
  const cursorShopFilter = shop ? 'AND LOWER(shop) = ?' : ''
  if (shop) cursorParams.push(shop.toLowerCase())
  const { results: cursorRows } = await reviewDb.prepare(`
    SELECT platform, shop, platform_item_id, last_checked_at, last_status
    FROM ${COVERAGE_TABLE}
    WHERE platform = ?
      ${cursorShopFilter}
  `).bind(...cursorParams).all()
  const cursorByKey = new Map((cursorRows || []).map(row => [
    `${cleanText(row.platform).toLowerCase()}|${cleanText(row.shop).toLowerCase()}|${cleanText(row.platform_item_id)}`,
    row
  ]))
  const merged = (results || []).map(row => {
    const cursor = cursorByKey.get(`${cleanText(row.platform).toLowerCase()}|${cleanText(row.shop).toLowerCase()}|${cleanText(row.platform_item_id)}`) || {}
    return { ...row, last_checked_at: cursor.last_checked_at || '', last_status: cursor.last_status || '' }
  }).sort((left, right) => {
    const leftTime = parseCoverageTime(left.last_checked_at)
    const rightTime = parseCoverageTime(right.last_checked_at)
    return leftTime - rightTime || Number(right.comment_count || 0) - Number(left.comment_count || 0)
  })
  return selectReviewCoverageCandidates(merged, { ...bounds, limit: bounds.item_limit })
}

export async function markReviewCoverageItem(env, item = {}, result = {}) {
  const platform = cleanText(item.platform).toLowerCase()
  // Keep the existing shop identity: cursor UNIQUE(platform, shop, item) is case-sensitive.
  // Lowercasing here would create a duplicate beside a legacy 'ShopA' cursor row.
  const shop = cleanText(item.shop)
  const platformItemId = cleanText(item.platform_item_id)
  if (!platform || !platformItemId) return
  try {
    await ensureReviewSyncCoverageTable(env)
    const reviewDb = requireReviewDatabase(env)
    const error = cleanText(result.error).slice(0, 500)
    const observedCount = Number(result.fetched_count || 0) || Number(result.saved_count || 0)
    await reviewDb.prepare(`
      INSERT INTO ${COVERAGE_TABLE} (
        platform, shop, platform_item_id, last_checked_at, last_status,
        last_fetched_count, last_saved_count, last_media_count, last_error,
        created_at, updated_at
      ) VALUES (?, ?, ?, datetime('now', '+7 hours'), ?, ?, ?, ?, ?, datetime('now', '+7 hours'), datetime('now', '+7 hours'))
      ON CONFLICT(platform, shop, platform_item_id) DO UPDATE SET
        last_checked_at = excluded.last_checked_at,
        last_status = excluded.last_status,
        last_fetched_count = excluded.last_fetched_count,
        last_saved_count = excluded.last_saved_count,
        last_media_count = excluded.last_media_count,
        last_error = excluded.last_error,
        updated_at = excluded.updated_at
    `).bind(
      platform,
      shop,
      platformItemId,
      error ? 'error' : (observedCount ? 'ok' : 'empty'),
      Number(result.fetched_count || 0),
      Number(result.saved_count || 0),
      Number(result.media_count || 0),
      error
    ).run()
  } catch {
    // Cursor telemetry must never turn a successful review sync into a failed sync.
  }
}
