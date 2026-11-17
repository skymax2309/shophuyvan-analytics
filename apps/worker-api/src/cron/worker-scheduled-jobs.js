import { autoRefreshShopeeTokens } from '../routes/shops/index.js'
import {
  getApiShops,
  syncApiOrders,
  syncApiOrderStatuses,
  syncApiProducts,
  syncAdsCampaignSnapshots,
  syncLazadaReverseOrders,
  syncShopeeReturns
} from '../routes/api/index.js'
import { backfillEligibleLabels } from '../routes/labels/index.js'
import { runMarketplacePushSyncQueueBatch } from '../routes/marketplace/index.js'
import { rebuildOrderAnalytics } from '../routes/order-analytics/index.js'
import { syncShopeeTopPicks } from '../routes/top-picks/index.js'
import { syncShopeeDiscounts, runPromotionDeepCacheBatch } from '../routes/discounts/index.js'
import { runVideoUploadQueueBatch } from '../routes/video/index.js'
import { syncLazadaProductReviews, syncShopeeProductReviews } from '../routes/reviews/index.js'
import { runAdsAutomationCron } from './ads-automation.js'
import { runNonBlockingScheduledStep } from './scheduled-step-core.js'
import { runD1RetentionMaintenance } from '../core/operations/d1-retention-core.js'
import { runPackingVideoRetentionMaintenance } from '../core/operations/packing-video-retention-core.js'
import { buildR2UsageReport, runR2RetentionMaintenance } from '../core/operations/r2-storage-maintenance-core.js'
import { runLightweightBackup } from '../core/operations/lightweight-backup-core.js'
import { listScheduledShopSyncRows } from '../core/marketplace/shop-sync-settings-core.js'
import { requireReviewDatabase } from '../core/reviews/review-database-core.js'
import { getQuotaStatus, resolveCronDeferral, resolveQuotaStatus } from '../core/operations/d1-quota-guard.js'

// Emits operational counters only. Never write shop identities, object keys or API credentials to Cron telemetry.
function logCronProgress(event, fields = {}) {
  const allowedStatuses = new Set(["ok", "error", "success", "complete", "completed", "partial", "skipped", "failed", "pending", "running", "ready", "no_data", "noop"])
  const counters = {}
  for (const [key, value] of Object.entries(fields)) {
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(key) || /(shop|name|id|token|secret|key|url|path|email)/i.test(key)) continue
    if (typeof value === "number" && Number.isFinite(value)) counters[key] = value
    else if (typeof value === "boolean") counters[key] = value
    else if (key === "status" && allowedStatuses.has(value)) counters[key] = value
    else if (key === "platform" && (value === "shopee" || value === "lazada")) counters[key] = value
  }
  console.info("[CRON]", JSON.stringify({ event, counters }))
}

function localJsonRequest(path, body = {}) {
  return new Request(`https://worker.local${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {})
  })
}

async function selectReviewShop(env, platform, shops, reviewSlot) {
  if (platform !== 'shopee' || shops.length <= 1) return shops[0] || null
  try {
    const { results } = await requireReviewDatabase(env).prepare(`
      SELECT shop, COUNT(*) AS coverage_rows, MAX(last_checked_at) AS latest_checked
      FROM review_sync_coverage_cursor
      WHERE platform = ?
      GROUP BY shop
    `).bind(platform).all()
    const coverage = new Map((results || []).map(row => [String(row.shop || '').toLowerCase(), {
      rows: Number(row.coverage_rows || 0) || 0,
      latest: String(row.latest_checked || '')
    }]))
    return [...shops].sort((left, right) => {
      const leftKey = String(left.shop_name || left.user_name || left.api_shop_id || '').toLowerCase()
      const rightKey = String(right.shop_name || right.user_name || right.api_shop_id || '').toLowerCase()
      const leftCoverage = coverage.get(leftKey) || { rows: 0, latest: '' }
      const rightCoverage = coverage.get(rightKey) || { rows: 0, latest: '' }
      return leftCoverage.rows - rightCoverage.rows
        || leftCoverage.latest.localeCompare(rightCoverage.latest)
        || leftKey.localeCompare(rightKey)
    })[0] || null
  } catch {
    const index = Math.floor(reviewSlot / 2) % shops.length
    return shops[index] || shops[0] || null
  }
}

async function runReviewCoverageJobs(event, env) {
  const scheduledTime = Number(event.scheduledTime || Date.now())
  const realtimePlatforms = ['shopee', 'lazada']
  const reviewSlot = Math.floor(scheduledTime / (30 * 60 * 1000))
  const platform = realtimePlatforms[reviewSlot % realtimePlatforms.length]
  const reviewShops = await getApiShops(env, platform).catch(() => [])
  const reviewShop = await selectReviewShop(env, platform, reviewShops, reviewSlot)
  const reviewTargets = reviewShop ? [reviewShop] : []
  for (const reviewShop of reviewTargets) {
    const reviewShopName = reviewShop?.shop_name || reviewShop?.user_name || reviewShop?.api_shop_id || ''
    const reviewSync = platform === 'shopee'
      ? await syncShopeeProductReviews(env, {
          platform,
          shop: reviewShopName,
          shop_limit: 1,
          item_limit: 3,
          max_pages: 2,
          page_size: 100,
          coverage_interval_hours: 6
        }).catch(error => ({ status: 'error', error: error.message || String(error), fetched: 0, saved: 0 }))
      : await syncLazadaProductReviews(env, {
          platform,
          shop: reviewShopName,
          shop_limit: 1,
          item_limit: 8,
          max_windows: 1,
          max_pages: 1,
          page_size: 50,
          history_days: 7,
          window_days: 7,
          subrequest_budget: 18,
          coverage_interval_hours: 6
        }).catch(error => ({ status: 'error', error: error.message || String(error), fetched: 0, saved: 0 }))
    logCronProgress('review_sync', { platform, status: reviewSync.status, fetched: reviewSync.fetched, saved: reviewSync.saved, warnings: reviewSync.warnings?.length })
  }
}

function shopIdentityTerms(shop = {}) {
  return [shop.api_shop_id, shop.shop_name, shop.user_name, shop.id]
    .map(value => String(value || '').trim().toLowerCase())
    .filter(Boolean)
}

async function listScheduledApiShops(env, platform, action) {
  const [credentials, enabledRows] = await Promise.all([
    getApiShops(env, platform),
    listScheduledShopSyncRows(env, platform, action)
  ])
  const enabledTerms = new Set(enabledRows.flatMap(shopIdentityTerms))
  return credentials.filter(shop => shopIdentityTerms(shop).some(term => enabledTerms.has(term)))
}

// Night hour-gate (Step 2): 22:00-06:00 VN = 15:00-23:00 UTC.
// The 30-minute tick calls this function every 30 minutes; at night
// both ticks run (minute % 15 === 0); promotion/video/ads sections are night-skipped
// and daytime queues are staggered (promotion %15, video %10).
// The status-sync window is 3 days by day; night %15 ticks keep
// 30 days because no warehouse step performs an order-status deep
// scan (verified: warehouse does ads 30d, returns, reverse, top
// picks, discounts, analytics rebuild - no syncApiOrderStatuses).
async function runRealtimeMarketplaceJobs(event, env, minute, isNightWindow = false, defer = new Set()) {
  // Defer set is passed by runWorkerScheduledJobs from resolveCronDeferral.
  // Groups used here: ads_snapshot (hourly ADS), discounts (promotion
  // deep cache: voucher/bundle/add-on/flash/free-shipping/flexicombo),
  // video_upload (scheduled video queue, persisted as queued rows).
  const scheduledTime = Number(event.scheduledTime || Date.now())
  const realtimePlatforms = ['shopee', 'lazada']
  const reviewSlot = Math.floor(scheduledTime / (30 * 60 * 1000))
  const platform = realtimePlatforms[reviewSlot % realtimePlatforms.length]
  const scheduledOrderShops = await listScheduledApiShops(env, platform, 'order')
  for (const shop of scheduledOrderShops) {
    const shopName = shop.shop_name || shop.user_name || shop.api_shop_id || ''
    const imported = await syncApiOrders(env, {}, {
      platform,
      shop: shopName,
      days: 7,
      limit: platform === 'lazada' ? 2 : 20,
      offset: 0,
      fetch_fees: '0',
      fetch_tracking: platform === 'shopee' ? '0' : '',
      fetch_trace: platform === 'lazada' ? '0' : '',
      trace_budget: platform === 'lazada' ? 0 : undefined,
      use_watermark: true,
      suppress_push: true,
      statuses: 'PENDING,READY_TO_SHIP,PROCESSED,SHIPPED,COMPLETED,CANCELLED,IN_CANCEL'
    })
    logCronProgress('api_order_pull', { platform, fetched: imported.fetched, imported: imported.imported_orders, status: imported.status })

    const synced = await syncApiOrderStatuses(env, {
      platform,
      shop: shopName,
      limit: platform === 'lazada' ? 2 : 10,
      offset: 0,
      days: isNightWindow ? 30 : 3,
      fetch_fees: '0',
      fetch_tracking: platform === 'shopee' ? '1' : '',
      fetch_tracking_timeline: platform === 'shopee' ? '0' : '',
      fetch_trace: platform === 'lazada' ? '0' : '',
      suppress_push: true
    })
    logCronProgress('api_status_sync', { platform, checked: synced.checked, updated: synced.updated, status: synced.status })
  }

  // Inventory/product sync is hourly per platform: Shopee at :00, Lazada at :30 (R13: 30-min cadence).
  // This keeps product data fresh without running the 30-product pipeline every tick.
  if (minute === 0 || minute === 30) {
    const inventoryPlatform = minute === 0 ? 'shopee' : 'lazada'
    const scheduledInventoryShops = await listScheduledApiShops(env, inventoryPlatform, 'inventory')
    const inventoryShop = scheduledInventoryShops.length
      ? scheduledInventoryShops[reviewSlot % scheduledInventoryShops.length]
      : null
    if (inventoryShop) {
      const shopName = inventoryShop.shop_name || inventoryShop.user_name || inventoryShop.api_shop_id || ''
      const inventory = await syncApiProducts(env, {}, {
        platform: inventoryPlatform,
        shop: shopName,
        limit: 30,
        suppress_push: true
      })
      logCronProgress('api_inventory_sync', { platform: inventoryPlatform, fetched: inventory.fetched_products, synced: inventory.synced_products, status: inventory.status })
    }
  }

  // Label retry is maintenance, not realtime. Bound the scan to recent orders.
  if (minute % 15 === 0) {
    const labelFrom = new Date((event.scheduledTime || Date.now()) + 7 * 60 * 60 * 1000 - 14 * 86400 * 1000)
      .toISOString()
      .slice(0, 10)
    const labels = await backfillEligibleLabels(localJsonRequest('/api/label/retry-failed', {
      platform,
      from: labelFrom,
      limit: platform === 'lazada' ? 2 : 4,
      trigger: 'cron_after_status_sync',
      dry_run: false
    }), env, {})
      .then(res => res.json())
      .catch(error => ({ error: error.message || String(error) }))
    logCronProgress('auto_label_retry', { platform, eligible: labels.eligible, downloaded: labels.downloaded, manual: labels.manual_required, errors: labels.errors })
  }
  logCronProgress('browser_fallback_skipped')

  // ADS snapshots are hourly per platform: Shopee at :00, Lazada at :30 (R13: 30-min cadence).
  // Night-skipped (Step 2); unreachable at night via the tick gate,
  // guarded here as well for any direct caller.
  if (!isNightWindow && !defer.has('ads_snapshot') && (minute === 0 || minute === 30)) {
    const adsPlatform = minute === 0 ? 'shopee' : 'lazada'
    const adsToday = new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10)
    const ads = await syncAdsCampaignSnapshots(env, {
      platform: adsPlatform,
      from: adsToday,
      to: adsToday,
      performance_date: adsToday,
      days: 1,
      limit: 80,
      shopLimit: 20
    })
    logCronProgress('ads_hourly_snapshot', { platform: adsPlatform, fetched: ads.fetched_campaigns, saved: ads.saved, warnings: ads.warnings?.length })
  }
  const promotionTasks = [
    'shopee_vouchers',
    'shopee_bundle',
    'shopee_add_on',
    'shopee_flash',
    'lazada_vouchers',
    'lazada_free_shipping',
    'lazada_flexicombo'
  ]
  const promotionTask = promotionTasks[reviewSlot % promotionTasks.length]
  const promotionPlatform = promotionTask.startsWith('lazada') ? 'lazada' : 'shopee'
  // Daytime stagger (Step 2): promotion cache only every 15 minutes;
  // never at night. The gate sits before the shops read so a
  // skipped tick costs no D1 read at all.
  if (!isNightWindow && !defer.has('discounts') && minute % 15 === 0) {
    const promotionShops = await getApiShops(env, promotionPlatform)
    const promotionShop = promotionShops.length
      ? promotionShops[reviewSlot % promotionShops.length].shop_name
      : ''
    if (promotionShop) {
      const promo = await runPromotionDeepCacheBatch(env, {
        task: promotionTask,
        shop: promotionShop,
        max_jobs: 1,
        shop_limit: 1
      })
      logCronProgress('promotion_cache', { platform: promotionPlatform, jobs: promo.selected_jobs, available: promo.available_jobs })
    }
  }

  const pushQueue = await runMarketplacePushSyncQueueBatch(env, {}, {
    max_jobs: 1,
    include_failed: false
  })
  if (pushQueue.selected_jobs) {
    logCronProgress('push_queue', { jobs: pushQueue.selected_jobs, done: pushQueue.done, failed: pushQueue.failed })
  }

  // Daytime stagger (Step 2): video upload queue only every 10
  // minutes; never at night.
  if (!isNightWindow && !defer.has('video_upload') && minute % 10 === 0) {
    const videoQueue = await runVideoUploadQueueBatch(env, {
      max_jobs: 1
    })
    if (videoQueue.selected_jobs) {
      logCronProgress('video_upload_queue', { jobs: videoQueue.selected_jobs, done: videoQueue.done, failed: videoQueue.failed })
    }
  }
}

async function runDailyWarehouseJobs(env, scheduledAt, defer = new Set()) {
  // Option B: ads snapshots are nonessential and deferred while quota
  // telemetry is UNKNOWN; returns/reverse (finance) always run.
  if (!defer.has('ads_snapshot')) {
    const ads = await syncAdsCampaignSnapshots(env, {
      days: 30,
      limit: 150
    })
    logCronProgress('ads_30day_snapshot', { fetched: ads.fetched_campaigns, saved: ads.saved, warnings: ads.warnings?.length })
  }

  const returns = await syncShopeeReturns(env, {
    hours: 24,
    page_size: 100,
    max_pages: 10,
    include_detail: true
  })
  logCronProgress('shopee_returns_24h', { fetched: returns.fetched_returns, saved: returns.saved, closed: returns.closed_returns, refund: returns.refund_amount })

  const lazadaReverse = await syncLazadaReverseOrders(env, {
    days: 30,
    page_size: 80,
    max_pages: 4
  })
  logCronProgress('lazada_reverse_30day', { fetched: lazadaReverse.fetched_returns, saved: lazadaReverse.ledger_saved, warnings: lazadaReverse.warnings?.length })

  if (!defer.has('top_picks')) {
    const topPicks = await syncShopeeTopPicks(env, {
      shopLimit: 100
    })
    logCronProgress('shopee_top_picks', { collections: topPicks.total_collections, active: topPicks.active_collections, saved: topPicks.saved_collections })
  }

  if (!defer.has('discounts')) {
    const discounts = await syncShopeeDiscounts(env, {
      discount_status: 'ongoing',
      include_detail: 1,
      shopLimit: 100
    })
    logCronProgress('shopee_discounts', { discounts: discounts.total_discounts, items: discounts.total_items, saved: discounts.saved_discounts })
  }

  if (!defer.has('analytics_rebuild')) {
    // Explicit Bangkok window, narrowed 30d -> 7d on 2026-10-27 (D1 quota
    // decision: the 30d warehouse rebuild is timing-correlated with the
    // 01:17 UTC spike on 2026-10-27 (query-level attribution still
    // unmeasured - see D1_QUERY_TOP_CONSUMERS_20261027.json BLOCKED record);
    // only the last 7 days refresh daily, older analytics rows
    // stay as last built). The rebuild core does not translate `days`
    // into from/to itself, and the ads loader binds options.from/options.to
    // directly. Base time is the scheduledAt Date passed by the caller
    // (a previous revision read event.scheduledTime here, which is not in
    // scope in this function).
    const analyticsBaseMs = (scheduledAt instanceof Date ? scheduledAt.getTime() : Number(scheduledAt)) || Date.now()
    const analyticsTo = new Date(analyticsBaseMs + 7 * 60 * 60 * 1000).toISOString().slice(0, 10)
    const analyticsFrom = new Date(analyticsBaseMs + 7 * 60 * 60 * 1000 - 6 * 86400 * 1000).toISOString().slice(0, 10)
    const analytics = await rebuildOrderAnalytics(env, {
      days: 7,
      from: analyticsFrom,
      to: analyticsTo,
      sync_payment: false,
      income_statuses: ['1', '2'],
      page_size: 30,
      shopLimit: 100
    })
    logCronProgress('order_analytics_rebuild', { orders: analytics.orders, saved: analytics.saved, payment: analytics.payment_sync?.saved, truncated: analytics.truncated === true, total_orders: analytics.total_orders_in_window })
  }

  const packingVideoRetention = await runPackingVideoRetentionMaintenance(env, { now: scheduledAt })
  logCronProgress('packing_video_retention', { rows_deleted: packingVideoRetention.rows_deleted, storage_deleted: packingVideoRetention.storage_objects_deleted, batches: packingVideoRetention.batches, status: packingVideoRetention.status })

  const r2Retention = await runR2RetentionMaintenance(env, { now: scheduledAt })
  logCronProgress('r2_retention', { full_db_deleted: r2Retention.full_db?.objects_deleted, archive_deleted: r2Retention.archives?.objects_deleted, archive_metadata_deleted: r2Retention.archives?.metadata_rows_deleted, backup_deleted: r2Retention.lightweight_backups?.objects_deleted, status: r2Retention.status })

  const r2Usage = await buildR2UsageReport(env)
  const heaviestGroup = [...(r2Usage.groups || []), r2Usage.untracked_other || {}]
    .sort((left, right) => (Number(right.total_bytes || 0) || 0) - (Number(left.total_bytes || 0) || 0))[0]
  logCronProgress('r2_usage', { total_bytes: r2Usage.total?.total_bytes, total_objects: r2Usage.total?.object_count, heaviest_bytes: heaviestGroup?.total_bytes, status: r2Usage.status })
}

export async function runWorkerScheduledJobs(event, env, ctx) {
  void ctx
  try {
    const quotaStatus = await resolveQuotaStatus(env)
    if (quotaStatus.level === 'EXCEEDED') {
      logCronProgress('quota_exceeded_skip_all', { level: 'EXCEEDED', reset_seconds: quotaStatus.secondsUntilReset })
      return
    }
    // Graduated deferral (Step 1 + Step 2): UNKNOWN, THROTTLE (>=80%)
    // or SHED (>=90%) telemetry defers nonessential cron groups only;
    // orders, token refresh, returns, retention and backups run. The
    // log records the real level, never a hardcoded label.
    const deferral = resolveCronDeferral(quotaStatus)
    const deferNonessential = new Set(deferral.deferred)
    if (deferNonessential.size) {
      logCronProgress('quota_defer_nonessential', { level: quotaStatus.level, groups: deferNonessential.size })
    }

    const scheduledAt = new Date(event.scheduledTime || Date.now())
    if (event.cron === '17 1 * * *') {
      const retention = await runD1RetentionMaintenance(env, { now: scheduledAt })
      logCronProgress('d1_retention', { archives: retention.archive_objects, audit_deleted: retention.order_workflow_audit?.rows_deleted, webhook_deleted: retention.webhook?.rows_deleted, ads_compacted: retention.ads_snapshots?.rows_compacted, bytes_freed: retention.approx_bytes_freed, dedupe_deleted: retention.order_push_dedupe?.rows_deleted, status: retention.status })

      const backup = await runLightweightBackup(env, {
        now: scheduledAt,
        source: 'worker_cron'
      })
      logCronProgress('lightweight_backup', { status: backup.status, bytes: backup.bytes_written, replaced: backup.replaced_existing })
    }

    // NEO: Lỗi refresh token không được chặn cron ADS và các job độc lập phía sau.
    const tokenRefresh = await runNonBlockingScheduledStep(
      'Shopee token auto-refresh',
      () => autoRefreshShopeeTokens(env)
    )
    logCronProgress('shopee_token_refresh', { status: tokenRefresh.ok ? 'ok' : 'error', refreshed: tokenRefresh.value })

    if (event.cron === '23 * * * *' && !deferNonessential.has('ads_automation')) {
      const adsAutomation = await runAdsAutomationCron(env)
      logCronProgress('ads_automation', { shops_processed: adsAutomation.shops_processed, evaluated: adsAutomation.campaigns_evaluated, executed: adsAutomation.actions_executed, skipped: adsAutomation.actions_skipped, errors: adsAutomation.errors })
    }

    if (event.cron === '*/30 * * * *') {
      const minute = scheduledAt.getUTCMinutes()
      const utcHour = scheduledAt.getUTCHours()
      const isNightWindow = utcHour >= 15 && utcHour < 23
      if (!isNightWindow && minute % 30 === 0 && !deferNonessential.has('review_coverage')) await runReviewCoverageJobs(event, env)
      if (!isNightWindow || minute % 15 === 0) await runRealtimeMarketplaceJobs(event, env, minute, isNightWindow, deferNonessential)
    }
    if (event.cron === '17 1 * * *') {
      await runDailyWarehouseJobs(env, scheduledAt, deferNonessential)
    }
  } catch (error) {
    console.error('[CRON] Scheduled worker job failed:', error)
  }
}
