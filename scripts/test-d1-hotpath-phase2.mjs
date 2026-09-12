import fs from 'node:fs'

const read = path => fs.readFileSync(path, 'utf8')
const assert = (condition, message) => {
  if (!condition) throw new Error(message)
}

const handlers = read('apps/worker-api/src/routes/api-sync/common/handlers.js')
assert(handlers.includes('cleanup_source_meta ?? options.cleanupSourceMeta'), 'cleanup must be explicit opt-in')
assert(handlers.includes("reason: 'explicit_maintenance_only'"), 'cleanup skipped marker missing')

const coreData = read('apps/worker-api/src/core/shared-data/core-data-core.js')
const convStart = coreData.indexOf('export async function getCoreOrdersByConversation')
const conv = coreData.slice(convStart)
assert(
  conv.includes("for (const identityColumn of ['buyer_id', 'buyer_username', 'customer_name'])"),
  'conversation exact-identity allowlist missing'
)
assert(conv.includes('AND ${identityColumn} = ?'), 'conversation exact identity predicate missing')
assert(!conv.includes('customer_name, \'\') LIKE ?'), 'conversation fuzzy LIKE must not run automatically')
assert(conv.includes('LOWER(platform) = ?'), 'conversation platform query must be index-friendly')

const cron = read('apps/worker-api/src/cron/worker-scheduled-jobs.js')
assert(cron.includes("minute === 5 ? 'shopee' : 'lazada'"), 'inventory platform staggering missing')
assert(cron.includes('minute === 5 || minute === 35'), 'inventory hourly cadence missing')
assert(cron.includes('minute % 15 === 0'), 'label maintenance cadence missing')
assert(cron.includes('14 * 86400 * 1000'), 'label 14-day bound missing')
assert(cron.includes("minute === 20 ? 'shopee' : 'lazada'"), 'ADS platform staggering missing')
assert(cron.includes('minute === 20 || minute === 50'), 'ADS hourly snapshot cadence missing')
assert(cron.includes("event.cron === '23 * * * *'"), 'ADS automation hourly cron missing')
assert(cron.includes('minute % 30 === 0'), 'review 30-minute cadence missing')
assert(cron.includes('scheduledTime / (30 * 60 * 1000)'), 'review platform alternation slot missing')

const wrangler = read('apps/worker-api/wrangler.toml')
assert(wrangler.includes('crons = ["17 1 * * *", "*/5 * * * *", "23 * * * *"]'), 'wrangler cron contract mismatch')

const labels = read('apps/worker-api/src/routes/labels/index.js')
assert(labels.includes("params.push(`${options.from} 00:00:00`)"), 'label from range must use ISO timestamp')
assert(!labels.includes("date(COALESCE(NULLIF(o.order_date, ''), NULLIF(o.oms_updated_at, ''), NULLIF(o.source_updated_at, ''))) >= date(?)"), 'label hot from path still wraps date()')

const push = read('apps/worker-api/src/core/marketplace/push-subscriptions-core.js')
assert(push.includes("AND run_after <= datetime('now', '+7 hours')"), 'push due query must use raw run_after')
assert(!push.includes("AND COALESCE(run_after, '') <= datetime('now', '+7 hours')"), 'push due query still disables index')

const costResolution = read('apps/worker-api/src/routes/orders/cost-resolution.js')
assert(costResolution.includes("AND platform = ?\n          AND shop = ?"), 'scoped variation lookup must compare normalized platform directly')
assert(!costResolution.includes("AND LOWER(platform) = ?"), 'scoped variation lookup must not wrap indexed platform in LOWER()')

const adsStorage = read('apps/worker-api/src/routes/api-sync/ads/common/storage.js')
assert(adsStorage.includes('const recentCutoff = new Date('), 'ADS recent cutoff missing')
assert(adsStorage.includes('AND snapshot_date >= ?'), 'ADS campaign discovery must be recent-window bounded')

const retention = read('apps/worker-api/src/core/operations/d1-retention-ads-core.js')
assert(!retention.includes('date(snapshot_date) < date(?)'), 'ADS retention still wraps indexed date column')
assert((retention.match(/AND snapshot_date < \?/g) || []).length === 2, 'ADS retention direct comparisons missing')

const mainMigration = read('apps/worker-api/migrations/20260903_d1_hotpath_main.sql')
for (const marker of ['idx_orders_v2_conv_buyer_id', 'idx_orders_v2_conv_buyer_username', 'idx_orders_v2_conv_customer_name', 'idx_orders_v2_label_recent', 'idx_marketplace_push_sync_queue_due']) {
  assert(mainMigration.includes(marker), `main hotpath index missing: ${marker}`)
}

const adsMigration = read('scripts/d1-maintenance/sql/20260903_ads_hotpath_indexes.sql')
for (const marker of ['idx_ads_campaign_snapshots_recent_campaign', 'idx_ads_campaign_snapshots_retention', 'idx_ads_hourly_snapshots_retention']) {
  assert(adsMigration.includes(marker), `ADS hotpath index missing: ${marker}`)
}

console.log('D1 hotpath phase2 regression passed')