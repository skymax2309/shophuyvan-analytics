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
    console.log(`[CRON] Review sync ${platform}/${reviewShopName || 'unknown'}: status=${reviewSync.status}, fetched=${reviewSync.fetched || 0}, saved=${reviewSync.saved || 0}, warnings=${reviewSync.warnings?.length || 0}`)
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

async function runRealtimeMarketplaceJobs(event, env) {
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
      suppress_push: true,
      statuses: 'PENDING,READY_TO_SHIP,PROCESSED,SHIPPED,COMPLETED,CANCELLED,IN_CANCEL'
    })
    console.log(`[CRON] API order pull ${platform}/${shopName}: fetched=${imported.fetched}, imported=${imported.imported_orders}, status=${imported.status}`)

    const synced = await syncApiOrderStatuses(env, {
      platform,
      shop: shopName,
      limit: platform === 'lazada' ? 2 : 10,
      offset: 0,
      days: 30,
      fetch_fees: '0',
      fetch_tracking: platform === 'shopee' ? '1' : '',
      fetch_tracking_timeline: platform === 'shopee' ? '0' : '',
      fetch_trace: platform === 'lazada' ? '0' : '',
      suppress_push: true
    })
    console.log(`[CRON] API status sync ${platform}/${shopName}: checked=${synced.checked}, updated=${synced.updated}, status=${synced.status}`)
  }

  // Inventory/product sync is hourly per platform: Shopee at :05, Lazada at :35.
  // This keeps product data fresh without running the 30-product pipeline every 5 minutes.
  if (minute === 5 || minute === 35) {
    const inventoryPlatform = minute === 5 ? 'shopee' : 'lazada'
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
      console.log(`[CRON] API inventory sync ${inventoryPlatform}/${shopName}: fetched=${inventory.fetched_products}, synced=${inventory.synced_products}, status=${inventory.status}`)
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
    console.log(`[CRON] Auto label retry ${platform}: eligible=${labels.eligible || 0}, downloaded=${labels.downloaded || 0}, manual=${labels.manual_required || 0}, errors=${labels.errors || 0}`)
  }
  console.log('[CRON] Skipped no-API Chrome fallback in Worker cron; Radar/local scheduler owns browser jobs.')

  // ADS snapshots are hourly per platform: Shopee at :20, Lazada at :50.
  if (minute === 20 || minute === 50) {
    const adsPlatform = minute === 20 ? 'shopee' : 'lazada'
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
    console.log(`[CRON] ADS hourly snapshot ${adsPlatform}/${adsToday}: fetched=${ads.fetched_campaigns}, saved=${ads.saved}, warnings=${ads.warnings?.length || 0}`)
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
  const promotionTask = promotionTasks[Math.floor(minute / 5) % promotionTasks.length]
  const promotionPlatform = promotionTask.startsWith('lazada') ? 'lazada' : 'shopee'
  const promotionShops = await getApiShops(env, promotionPlatform)
  const promotionShop = promotionShops.length
    ? promotionShops[Math.floor(minute / 5) % promotionShops.length].shop_name
    : ''
  if (promotionShop) {
    const promo = await runPromotionDeepCacheBatch(env, {
      task: promotionTask,
      shop: promotionShop,
      max_jobs: 1,
      shop_limit: 1
    })
    console.log(`[CRON] Promotion ${promotionTask}/${promotionShop}: jobs=${promo.selected_jobs}, available=${promo.available_jobs}`)
  }

  const pushQueue = await runMarketplacePushSyncQueueBatch(env, {}, {
    max_jobs: 1,
    include_failed: false
  })
  if (pushQueue.selected_jobs) {
    console.log(`[CRON] Push queue incremental: jobs=${pushQueue.selected_jobs}, done=${pushQueue.done}, failed=${pushQueue.failed}`)
  }

  const videoQueue = await runVideoUploadQueueBatch(env, {
    max_jobs: 1
  })
  if (videoQueue.selected_jobs) {
    console.log(`[CRON] Video upload queue: jobs=${videoQueue.selected_jobs}, done=${videoQueue.done}, failed=${videoQueue.failed}`)
  }
}

async function runDailyWarehouseJobs(env, scheduledAt) {
  const ads = await syncAdsCampaignSnapshots(env, {
    days: 30,
    limit: 150
  })
  console.log(`[CRON] ADS 30-day snapshot: fetched=${ads.fetched_campaigns}, saved=${ads.saved}, warnings=${ads.warnings?.length || 0}`)

  const returns = await syncShopeeReturns(env, {
    hours: 24,
    page_size: 100,
    max_pages: 10,
    include_detail: true
  })
  console.log(`[CRON] Returns Shopee 24h: fetched=${returns.fetched_returns}, saved=${returns.saved}, closed=${returns.closed_returns}, refund=${returns.refund_amount}`)

  const lazadaReverse = await syncLazadaReverseOrders(env, {
    days: 30,
    page_size: 80,
    max_pages: 4
  })
  console.log(`[CRON] Reverse Lazada 30-day sync: fetched=${lazadaReverse.fetched_returns}, ledger=${lazadaReverse.ledger_saved}, warnings=${lazadaReverse.warnings?.length || 0}`)

  const topPicks = await syncShopeeTopPicks(env, {
    shopLimit: 100
  })
  console.log(`[CRON] TopPicks Shopee: collections=${topPicks.total_collections}, active=${topPicks.active_collections}, saved=${topPicks.saved_collections}`)

  const discounts = await syncShopeeDiscounts(env, {
    discount_status: 'ongoing',
    include_detail: 1,
    shopLimit: 100
  })
  console.log(`[CRON] Discount Shopee: discounts=${discounts.total_discounts}, items=${discounts.total_items}, saved=${discounts.saved_discounts}`)

  const analytics = await rebuildOrderAnalytics(env, {
    days: 30,
    sync_payment: false,
    income_statuses: ['1', '2'],
    page_size: 30,
    shopLimit: 100
  })
  console.log(`[CRON] Order analytics 30-day rebuild: orders=${analytics.orders}, saved=${analytics.saved}, payment=${analytics.payment_sync?.saved || 0}`)

  const packingVideoRetention = await runPackingVideoRetentionMaintenance(env, { now: scheduledAt })
  console.log(`[CRON] Packing video retention: status=${packingVideoRetention.status}, rows_deleted=${packingVideoRetention.rows_deleted || 0}, storage_deleted=${packingVideoRetention.storage_objects_deleted || 0}, batches=${packingVideoRetention.batches || 0}`)

  const r2Retention = await runR2RetentionMaintenance(env, { now: scheduledAt })
  console.log(`[CRON] R2 retention: status=${r2Retention.status}, full_db_deleted=${r2Retention.full_db?.objects_deleted || 0}, archive_deleted=${r2Retention.archives?.objects_deleted || 0}, archive_metadata_deleted=${r2Retention.archives?.metadata_rows_deleted || 0}, lightweight_backup_deleted=${r2Retention.lightweight_backups?.objects_deleted || 0}`)

  const r2Usage = await buildR2UsageReport(env)
  const heaviestGroup = [...(r2Usage.groups || []), r2Usage.untracked_other || {}]
    .sort((left, right) => (Number(right.total_bytes || 0) || 0) - (Number(left.total_bytes || 0) || 0))[0]
  console.log(`[CRON] R2 usage: status=${r2Usage.status}, total_bytes=${r2Usage.total?.total_bytes || 0}, total_objects=${r2Usage.total?.object_count || 0}, heaviest_group=${heaviestGroup?.key || 'none'}, heaviest_bytes=${heaviestGroup?.total_bytes || 0}`)
}

export async function runWorkerScheduledJobs(event, env, ctx) {
  void ctx
  try {
    const scheduledAt = new Date(event.scheduledTime || Date.now())
    if (event.cron === '17 1 * * *') {
      const retention = await runD1RetentionMaintenance(env, { now: scheduledAt })
      console.log(`[CRON] D1 retention first: status=${retention.status}, archives=${retention.archive_objects || 0}, order_audit_deleted=${retention.order_workflow_audit?.rows_deleted || 0}, webhook_deleted=${retention.webhook?.rows_deleted || 0}, ads_compacted=${retention.ads_snapshots?.rows_compacted || 0}, bytes_freed=${retention.approx_bytes_freed || 0}`)

      const backup = await runLightweightBackup(env, {
        now: scheduledAt,
        source: 'worker_cron'
      })
      console.log(`[CRON] Lightweight backup: status=${backup.status}, key=${backup.key || ''}, bytes=${backup.bytes_written || 0}, replaced=${backup.replaced_existing ? 1 : 0}`)
    }

    // NEO: Lỗi refresh token không được chặn cron ADS và các job độc lập phía sau.
    const tokenRefresh = await runNonBlockingScheduledStep(
      'Shopee token auto-refresh',
      () => autoRefreshShopeeTokens(env)
    )
    console.log(`[CRON] Shopee token auto-refresh: status=${tokenRefresh.ok ? 'ok' : 'error'}, refreshed=${tokenRefresh.value || 0}`)

    if (event.cron === '23 * * * *') {
      const adsAutomation = await runAdsAutomationCron(env)
      console.log(`[CRON] ADS automation: shops=${adsAutomation.shops_processed}, evaluated=${adsAutomation.campaigns_evaluated}, executed=${adsAutomation.actions_executed}, skipped=${adsAutomation.actions_skipped}, errors=${adsAutomation.errors}`)
    }

    if (event.cron === '*/5 * * * *') {
      const minute = scheduledAt.getUTCMinutes()
      if (minute % 30 === 0) await runReviewCoverageJobs(event, env)
      await runRealtimeMarketplaceJobs(event, env)
    }
    if (event.cron === '17 1 * * *') {
      await runDailyWarehouseJobs(env, scheduledAt)
    }
  } catch (error) {
    console.error('[CRON] Scheduled worker job failed:', error)
  }
}
