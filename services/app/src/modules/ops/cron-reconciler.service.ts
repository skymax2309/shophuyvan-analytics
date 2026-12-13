/**
 * Scheduled 10-Minute Cron Reconciliation & Proactive Token Rotation Service (Rule 28)
 * Triggered by Cloudflare Workers `scheduled` event (every 10 minutes):
 * 1. Single-Flight execution guard prevents overlapping cron cycles in the same isolate.
 * 2. Proactively refreshes expiring OAuth tokens (Shopee 4h / Lazada 30d) via Single-Flight TokenManager.
 * 3. Pulls recent orders across active shops to catch any missed webhook events and offloads ONLY
 *    new or changed orders to R2 + D1 (`skipIfUnchanged: true`).
 */

import type { ConnectorRegistry } from '../../core/connector-registry.ts';
import {
  resolveQuotaStatus,
  resolveCronDeferral,
  canExecuteWriteClass,
  type D1QuotaEnvLike,
  type D1QuotaLevel,
} from '../../core/d1-quota-guard.ts';
import { ShopCredentialsService, type ShopRecord } from '../auth/shop-credentials.service.ts';
import type { FinanceSyncService } from '../channels/finance-sync.service.ts';
import { TokenManagerService } from '../auth/token-manager.service.ts';
import { WebhookIngestionService } from '../channels/webhook-ingestion.service.ts';
import type { OrderLogisticsTimelineService } from '../orders/order-logistics-timeline.service.ts';
import { sanitizeTrackingNumber } from '../orders/order-metadata.util.ts';
import { OrderReturnsService, classifyReturnType } from '../orders/order-returns.service.ts';
import { TikTokRemoteQueueService } from '../channels/tiktok/tiktok-remote-queue.service.ts';
import { SkuMappingService } from '../inventory/sku-mapping.service.ts';
import { loadInventoryDefaultsPolicy } from '../inventory/inventory-defaults.config.ts';

export interface ShopReconcileOutcome {
  readonly channel: string;
  readonly shopId: string;
  readonly shopName: string;
  readonly tokenRefreshed: boolean;
  readonly ordersSyncedCount: number;
  readonly ordersSkippedUnchangedCount?: number;
  readonly ordersSkippedStaleCount?: number;
  readonly ordersSkippedMissingTimestampCount?: number;
  readonly ordersConflictSkippedCount?: number;
  readonly ordersFailedCount?: number;
  readonly financeSyncedCount?: number;
  readonly financeEstimatesCount?: number;
  readonly timelinesRefreshedCount?: number;
  readonly timelinesUpdatedCount?: number;
  readonly returnsEventsEmittedCount?: number;
  readonly catalogPagesFetched?: number;
  readonly catalogVariantsChanged?: number;
  readonly catalogSyncError?: string;
  readonly status: 'OK' | 'SKIPPED' | 'ERROR';
  readonly error?: string;
}

export interface CronReconciliationReport {
  readonly cronExpression: string;
  readonly startedAtIso: string;
  readonly finishedAtIso: string;
  readonly totalShopsProcessed: number;
  readonly totalOrdersSynced: number;
  readonly totalOrdersSkippedUnchanged?: number;
  readonly totalOrdersSkippedStale?: number;
  readonly totalOrdersSkippedMissingTimestamp?: number;
  readonly totalOrdersConflictSkipped?: number;
  readonly totalFinanceSynced?: number;
  readonly totalFinanceEstimates?: number;
  readonly totalTimelinesRefreshed?: number;
  readonly totalTimelinesUpdated?: number;
  readonly totalReturnsEventsEmitted?: number;
  readonly totalCatalogPagesFetched?: number;
  readonly totalCatalogVariantsChanged?: number;
  readonly catalogErrorCount?: number;
  readonly deduplicatedSingleFlight?: boolean;
  readonly skippedByQuotaGuard?: boolean;
  readonly quotaLevel?: D1QuotaLevel;
  readonly quotaProvenance?: string;
  readonly errorCount: number;
  readonly outcomes: ReadonlyArray<ShopReconcileOutcome>;
}

const DEFAULT_CATCHUP_WINDOW_MS = 24 * 60 * 60 * 1000; // 24 hours rolling catch-up
const MAX_CRON_ORDER_PAGES_PER_PASS = 6;
const DEFAULT_TIMELINE_LOOKBACK_MS = 30 * 24 * 60 * 60 * 1000;
const DEFAULT_TIMELINE_LIMIT_PER_SHOP = 3;
const DEFAULT_MAX_TIMELINES_PER_CYCLE = 8;
const MAX_CRON_ESTIMATED_SUBREQUESTS = 36;

export type MappedReturnLedgerStatus =
  | 'RETURN_REQUESTED'
  | 'REVERSE_APPROVED'
  | 'RETURNED'
  | 'REFUNDED';

export function mapReturnStatusToLedgerStatus(
  channel: string,
  rawStatus: string
): MappedReturnLedgerStatus | null {
  const norm = String(rawStatus || '').trim().toUpperCase();
  if (!norm) return null;
  if (
    norm === 'CANCELLED' ||
    norm === 'CANCELED' ||
    norm === 'CANCEL' ||
    norm === 'CANCEL_SUCCESS' ||
    norm === 'BUYER_CANCEL' ||
    norm === 'SELLER_CANCEL' ||
    norm === 'CLOSED' ||
    norm === 'CLOSE' ||
    norm === 'REJECTED' ||
    norm === 'REJECT' ||
    norm === 'REJECT_SUCCESS'
  ) {
    return null;
  }
  const ch = String(channel || '').trim().toLowerCase();
  if (ch === 'shopee') {
    if (norm === 'REFUND_PAID' || norm === 'REFUNDED') return 'REFUNDED';
    if (norm === 'ACCEPTED' || norm === 'REVERSE_APPROVED') return 'REVERSE_APPROVED';
    return 'RETURN_REQUESTED';
  }
  if (ch === 'lazada') {
    if (norm === 'REFUND_SUCCESS' || norm === 'REFUNDED') return 'REFUNDED';
    if (norm === 'RETURN_SUCCESS' || norm === 'RETURNED') return 'RETURNED';
    if (
      norm === 'AGREE' ||
      norm === 'WAIT_BUYER_RETURN' ||
      norm === 'WAIT_SELLER_RECEIVE' ||
      norm === 'REVERSE_APPROVED'
    ) {
      return 'REVERSE_APPROVED';
    }
    return 'RETURN_REQUESTED';
  }
  return null;
}

export class CronReconcilerService {
  private readonly webhookService: WebhookIngestionService;
  private readonly returnsService: OrderReturnsService;
  private readonly skuMappingService: SkuMappingService;
  private static readonly SINGLE_FLIGHT_MAX_AGE_MS = 15_000;
  private activeCyclePromise: { readonly promise: Promise<CronReconciliationReport>; readonly createdAt: number } | null = null;

  constructor(webhookService?: WebhookIngestionService, returnsService?: OrderReturnsService) {
    this.webhookService = webhookService ?? new WebhookIngestionService();
    this.returnsService = returnsService ?? new OrderReturnsService();
    this.skuMappingService = new SkuMappingService();
  }

  /**
   * Executes one full 10-minute reconciliation cycle across all ACTIVE shops in D1
   * with Single-Flight overlap protection and unchanged-order D1/R2 deduplication.
   */
  async runCycle(params: {
    readonly db: D1Database;
    readonly bucket: R2Bucket;
    readonly registry: ConnectorRegistry;
    readonly masterEncryptionKey: string;
    readonly cronExpression?: string;
    readonly catchupWindowMs?: number;
    readonly quotaEnv?: D1QuotaEnvLike;
    readonly financeSyncService?: FinanceSyncService;
    readonly credentialsService?: ShopCredentialsService;
    readonly orderLogisticsTimelineService?: OrderLogisticsTimelineService;
    readonly timelineLimitPerShop?: number;
    readonly maxTimelinesPerCycle?: number;
  }): Promise<CronReconciliationReport> {
    const quotaStatus = await resolveQuotaStatus(params.quotaEnv ?? {});
    const cronDeferral = resolveCronDeferral(quotaStatus);
    if (!canExecuteWriteClass(quotaStatus, 'P1_OPERATIONAL_SYNC') || cronDeferral.skipAll) {
      const nowIso = new Date().toISOString();
      return {
        cronExpression: params.cronExpression ?? '*/10 * * * *',
        startedAtIso: nowIso,
        finishedAtIso: nowIso,
        totalShopsProcessed: 0,
        totalOrdersSynced: 0,
        skippedByQuotaGuard: true,
        quotaLevel: quotaStatus.level,
        quotaProvenance: quotaStatus.provenance,
        errorCount: 0,
        outcomes: [],
      };
    }
    const allowBackgroundEnrichment =
      canExecuteWriteClass(quotaStatus, 'P2_BACKGROUND_ENRICHMENT') && cronDeferral.deferred.length === 0;
    if (this.activeCyclePromise) {
      const existing = this.activeCyclePromise;
      if (Date.now() - existing.createdAt <= CronReconcilerService.SINGLE_FLIGHT_MAX_AGE_MS) {
        try {
          const joined = await existing.promise;
          return {
            ...joined,
            deduplicatedSingleFlight: true,
          };
        } catch {
          if (this.activeCyclePromise === existing) {
            this.activeCyclePromise = null;
          }
        }
      } else {
        this.activeCyclePromise = null;
      }
    }

    const cycleTask = this.executeCycleInternal(params, cronDeferral, allowBackgroundEnrichment);
    const flightEntry = { promise: cycleTask, createdAt: Date.now() };
    flightEntry.promise.catch(() => {});
    this.activeCyclePromise = flightEntry;
    try {
      return await cycleTask;
    } finally {
      if (this.activeCyclePromise === flightEntry) {
        this.activeCyclePromise = null;
      }
    }
  }

  private async executeCycleInternal(
    params: {
      readonly db: D1Database;
      readonly bucket: R2Bucket;
      readonly registry: ConnectorRegistry;
      readonly masterEncryptionKey: string;
      readonly cronExpression?: string;
      readonly catchupWindowMs?: number;
      readonly financeSyncService?: FinanceSyncService;
      readonly credentialsService?: ShopCredentialsService;
      readonly orderLogisticsTimelineService?: OrderLogisticsTimelineService;
      readonly timelineLimitPerShop?: number;
      readonly maxTimelinesPerCycle?: number;
    },
    cronDeferral: ReturnType<typeof resolveCronDeferral>,
    allowBackgroundEnrichment = true
  ): Promise<CronReconciliationReport> {
    const startedAt = Date.now();
    const tokenManager = new TokenManagerService(params.masterEncryptionKey);
    const catchupMs = params.catchupWindowMs ?? DEFAULT_CATCHUP_WINDOW_MS;
    const explicitCatchupOverride = params.catchupWindowMs !== undefined;

    const shopsRes = await params.db
      .prepare("SELECT * FROM shops WHERE auth_status = 'ACTIVE' ORDER BY updated_at ASC;")
      .all<ShopRecord>();
    const rawActiveShops = shopsRes.results ?? [];

    let rotationIdx = 0;
    try {
      const rotRow = await params.db
        .prepare("SELECT value FROM system_auth_settings WHERE key = 'cron_shop_rotation_idx' LIMIT 1")
        .first<{ value?: string }>();
      const parsedRot = Number.parseInt(String(rotRow?.value ?? '0'), 10);
      if (Number.isInteger(parsedRot) && parsedRot >= 0) {
        rotationIdx = parsedRot;
      }
    } catch {
      // Minimal test fixtures may omit system_auth_settings
    }
    const rotationOffset = rawActiveShops.length > 1 ? rotationIdx % rawActiveShops.length : 0;
    const activeShops =
      rotationOffset > 0
        ? [...rawActiveShops.slice(rotationOffset), ...rawActiveShops.slice(0, rotationOffset)]
        : [...rawActiveShops];

    const outcomes: ShopReconcileOutcome[] = [];
    let totalOrdersSynced = 0;
    let totalOrdersSkippedUnchanged = 0;
    let totalOrdersSkippedStale = 0;
    let totalOrdersSkippedMissingTimestamp = 0;
    let totalOrdersConflictSkipped = 0;
    let totalFinanceSynced = 0;
    let totalFinanceEstimates = 0;
    let totalTimelinesRefreshed = 0;
    let totalTimelinesUpdated = 0;
    let totalReturnsEventsEmitted = 0;
    let totalCatalogPagesFetched = 0;
    let totalCatalogVariantsChanged = 0;
    let catalogErrorCount = 0;
    let financeAttemptedForCycle = false;
    let estimatedSubrequests = 0;
    let subrequestBudgetExhausted = false;
    let errorCount = 0;
    const { policy: invPolicy } = await loadInventoryDefaultsPolicy(params.db);
    const catalogStaleMs = invPolicy.catalogStaleMs;
    const timelineLimitPerShop = Math.min(
      25,
      Math.max(1, Math.trunc(params.timelineLimitPerShop ?? DEFAULT_TIMELINE_LIMIT_PER_SHOP))
    );
    const maxTimelinesPerCycle = Math.min(
      50,
      Math.max(1, Math.trunc(params.maxTimelinesPerCycle ?? DEFAULT_MAX_TIMELINES_PER_CYCLE))
    );

    for (const shop of activeShops) {
      if (!params.registry.has(shop.channel)) {
        outcomes.push({
          channel: shop.channel,
          shopId: shop.shop_id,
          shopName: shop.shop_name,
          tokenRefreshed: false,
          ordersSyncedCount: 0,
          ordersSkippedUnchangedCount: 0,
          ordersSkippedStaleCount: 0,
          ordersSkippedMissingTimestampCount: 0,
          ordersConflictSkippedCount: 0,
          ordersFailedCount: 0,
          status: 'SKIPPED',
          error: `No connector registered for channel "${shop.channel}"`,
        });
        continue;
      }

      if (subrequestBudgetExhausted || estimatedSubrequests >= MAX_CRON_ESTIMATED_SUBREQUESTS - 1) {
        outcomes.push({
          channel: shop.channel,
          shopId: shop.shop_id,
          shopName: shop.shop_name,
          tokenRefreshed: false,
          ordersSyncedCount: 0,
          ordersSkippedUnchangedCount: 0,
          ordersSkippedStaleCount: 0,
          ordersSkippedMissingTimestampCount: 0,
          ordersConflictSkippedCount: 0,
          ordersFailedCount: 0,
          status: 'SKIPPED',
          error: 'Deferred: Worker subrequest budget reached for this cycle',
        });
        continue;
      }

      try {
        // Seller Center TikTok shops never use Partner OAuth tokens (Rule 0T). Enqueue bounded remote
        // SYNC_RETURNS when the local Chrome bridge heartbeat is live + backfill local D1 state.
        if (String(shop.channel || '').toLowerCase() === 'tiktok') {
          let bridgeSess: { status?: string; last_heartbeat_at?: number | null } | null = null;
          try {
            bridgeSess = await params.db
              .prepare('SELECT status, last_heartbeat_at FROM tiktok_bridge_sessions WHERE shop_id = ? LIMIT 1;')
              .bind(shop.shop_id)
              .first<{ status?: string; last_heartbeat_at?: number | null }>();
          } catch {
            bridgeSess = null;
          }
          let ttkCatalogSyncError: string | undefined;
          const isSellerCenterShop = Boolean(bridgeSess) || (!shop.access_token && !shop.refresh_token);
          if (isSellerCenterShop) {
            if (
              !cronDeferral.skipAll &&
              cronDeferral.deferred.length === 0 &&
              shop.sync_orders === 1 &&
              (shop.environment || 'live').toLowerCase() !== 'test'
            ) {
              try {
                const hbAt = Number(bridgeSess?.last_heartbeat_at || 0);
                if (
                  bridgeSess?.status === 'CONNECTED_VERIFIED' &&
                  hbAt > 0 &&
                  Date.now() - hbAt <= 5 * 60_000
                ) {
                  const tiktokQueue = new TikTokRemoteQueueService();
                  try {
                    await tiktokQueue.enqueueCommand(params.db, {
                      shopId: shop.shop_id,
                      type: 'SYNC_RETURNS',
                      mode: 'HEAD',
                      maxPages: 2,
                      limit: 40,
                      requestedBy: 'cron-reconciler',
                      requestedFrom: 'cron-reconciler',
                      now: Date.now(),
                    });
                  } catch (qErr: any) {
                    if (String(qErr?.code || '') !== 'COMMAND_ALREADY_ACTIVE') throw qErr;
                  }
                  if (allowBackgroundEnrichment) {
                    const catCp = await this.skuMappingService
                      .getCatalogCheckpoint(params.db, { channel: 'tiktok', shopId: shop.shop_id })
                      .catch(() => null);
                    const catStale =
                      Boolean(catCp && (catCp.revision > 0 || catCp.updatedAt !== null)) &&
                      (!catCp!.completed || !catCp!.updatedAt || Date.now() - catCp!.updatedAt >= catalogStaleMs);
                    if (catStale) {
                      try {
                        await tiktokQueue.enqueueCommand(params.db, {
                          shopId: shop.shop_id,
                          type: 'SYNC_CATALOG',
                          restart: Boolean(catCp!.completed),
                          maxPages: 10,
                          requestedBy: 'cron-reconciler',
                          requestedFrom: 'cron-reconciler',
                          now: Date.now(),
                        });
                      } catch (catErr: any) {
                        if (String(catErr?.code || '') !== 'COMMAND_ALREADY_ACTIVE') {
                          catalogErrorCount++;
                          ttkCatalogSyncError = String(catErr?.message || catErr?.code || 'TIKTOK_CATALOG_ENQUEUE_FAILED').slice(0, 160);
                        }
                      }
                    }
                  }
                }
              } catch {
                // Non-fatal: bridge table or queue absent in minimal unit fixtures
              }
              if (allowBackgroundEnrichment) {
                try {
                  await this.returnsService.syncReturnsFromExistingData(params.db, {
                    shopId: shop.shop_id,
                    nowMs: Date.now(),
                  });
                } catch {
                  // Non-fatal in minimal unit fixtures
                }
              }
            }
            outcomes.push({
              channel: shop.channel,
              shopId: shop.shop_id,
              shopName: shop.shop_name,
              tokenRefreshed: false,
              ordersSyncedCount: 0,
              ...(ttkCatalogSyncError ? { catalogSyncError: ttkCatalogSyncError } : {}),
              status: 'OK',
            });
            continue;
          }
        }

        const previousExpireAt = shop.token_expire_at ?? 0;

        // 1. Ensure valid OAuth token (automatically rotates if within 15-min expiry buffer)
        const authCtx = await tokenManager.ensureValidShopAuth(params.db, params.registry, {
          channel: shop.channel,
          shopId: shop.shop_id,
        });

        const tokenRefreshed =
          Boolean(authCtx.tokens?.expireAtEpochMs) &&
          authCtx.tokens!.expireAtEpochMs !== previousExpireAt;
        if (tokenRefreshed) {
          estimatedSubrequests += 1;
        }

        // 2. Catch up missed orders if sync_orders is enabled for this shop
        let syncedForShop = 0;
        let skippedUnchangedForShop = 0;
        let skippedStaleForShop = 0;
        let skippedMissingTsForShop = 0;
        let conflictSkippedForShop = 0;
        let failedOrdersForShop = 0;
        let orderFetchTruncated = false;
        let firstOrderError: string | undefined;

        let shopCatchupMs = catchupMs;
        const watermarkKey = `cron_order_watermark::${shop.channel}::${shop.shop_id}`;
        if (!explicitCatchupOverride) {
          try {
            const wmRow = await params.db
              .prepare('SELECT value FROM system_auth_settings WHERE key = ? LIMIT 1')
              .bind(watermarkKey)
              .first<{ value?: string }>();
            const lastSuccessMs = Number(wmRow?.value ?? 0);
            if (Number.isFinite(lastSuccessMs) && lastSuccessMs > 0 && lastSuccessMs < startedAt) {
              const gapMs = startedAt - lastSuccessMs;
              shopCatchupMs = Math.min(14 * 24 * 60 * 60 * 1000, Math.max(catchupMs, gapMs + 30 * 60 * 1000));
            }
          } catch {
            // Minimal test fixtures may omit system_auth_settings
          }
        }
        const shopSinceIso = new Date(startedAt - shopCatchupMs).toISOString();

        if (shop.sync_orders === 1) {
          const connector = params.registry.resolve(shop.channel);
          let existingTrackingByOrderSn: Record<string, string> | undefined;
          if (shop.channel === 'shopee') {
            try {
              const trackingLookbackCutoff = startedAt - Math.max(shopCatchupMs * 2, 14 * 24 * 60 * 60 * 1000);
              const trackRows = await params.db
                .prepare(
                  `SELECT order_sn, tracking_number FROM orders
                   WHERE shop_id = ? AND created_at >= ? AND (+channel) = 'shopee'
                     AND tracking_number IS NOT NULL AND TRIM(tracking_number) != ''
                     AND UPPER(TRIM(tracking_number)) NOT LIKE 'OFG%'
                   ORDER BY created_at DESC LIMIT 200`
                )
                .bind(shop.shop_id, trackingLookbackCutoff)
                .all();
              const cachedMap: Record<string, string> = {};
              for (const row of trackRows?.results ?? []) {
                const sn = String((row as any)?.order_sn ?? '').trim();
                const trk = sanitizeTrackingNumber((row as any)?.tracking_number, sn);
                if (sn && trk) cachedMap[sn] = trk;
              }
              if (Object.keys(cachedMap).length > 0) {
                existingTrackingByOrderSn = cachedMap;
              }
            } catch (_) {
              // Ignore in mock unit test DB fixtures that do not model tracking cache queries
            }
          }

          const fetchAllBoundedPages = async (
            baseFilter: {
              readonly sinceIso?: string;
              readonly updatedAfterIso?: string;
              readonly timeRangeField?: 'create_time' | 'update_time';
              readonly existingTrackingByOrderSn?: Readonly<Record<string, string>>;
              readonly maxTrackingLookups?: number;
              readonly skipUnarrangedReadyToShipTracking?: boolean;
            },
            maxPages: number
          ) => {
            const collected: typeof ordersToProcess = [];
            let cursor: string | undefined;
            let continuationPending = false;
            const seenCursors = new Set<string>();
            for (let pageIdx = 0; pageIdx < maxPages; pageIdx++) {
              if (pageIdx > 0 && (subrequestBudgetExhausted || estimatedSubrequests >= MAX_CRON_ESTIMATED_SUBREQUESTS - 6)) {
                orderFetchTruncated = true;
                break;
              }
              const page = await connector.fetchOrders(authCtx, {
                ...baseFilter,
                pageSize: 50,
                ...(cursor ? { cursor } : {}),
              });
              const used = Number((page as any)?.upstreamSubrequestsUsed);
              estimatedSubrequests += Number.isFinite(used) && used > 0 ? Math.trunc(used) : 2;
              if (estimatedSubrequests >= MAX_CRON_ESTIMATED_SUBREQUESTS - 1) {
                subrequestBudgetExhausted = true;
              }
              if (Array.isArray(page.orders) && page.orders.length > 0) {
                collected.push(...page.orders);
              }
              const nextCursor = typeof page.nextCursor === 'string' && page.nextCursor.trim().length > 0
                ? page.nextCursor.trim()
                : undefined;
              if (!page.hasMore) {
                continuationPending = false;
                break;
              }
              if (!nextCursor || seenCursors.has(nextCursor)) {
                // Provider indicates more data but gives no safe continuation; retain watermark.
                continuationPending = true;
                break;
              }
              continuationPending = true;
              seenCursors.add(nextCursor);
              cursor = nextCursor;
            }
            if (continuationPending) {
              // Also catches the exact maxPages boundary when the last page still has more.
              orderFetchTruncated = true;
            }
            return collected;
          };

          const mergeSecondaryOrders = (
            targetList: Array<any>,
            secondaryOrders: ReadonlyArray<any>
          ) => {
            const lastIndexBySn = new Map<string, number>();
            targetList.forEach((ord, idx) => {
              lastIndexBySn.set(ord.externalOrderId, idx);
            });
            for (const ord of secondaryOrders) {
              const existingIdx = lastIndexBySn.get(ord.externalOrderId);
              if (existingIdx === undefined) {
                lastIndexBySn.set(ord.externalOrderId, targetList.length);
                targetList.push(ord);
              } else {
                const existingOrd = targetList[existingIdx];
                const newerUpdatedTs = Date.parse(ord.updatedAtIso || '');
                const existingUpdatedTs = Date.parse(existingOrd.updatedAtIso || '');
                if (
                  ord.items.length > existingOrd.items.length ||
                  (ord.items.length === existingOrd.items.length &&
                    Number.isFinite(newerUpdatedTs) &&
                    (!Number.isFinite(existingUpdatedTs) || newerUpdatedTs > existingUpdatedTs))
                ) {
                  targetList[existingIdx] = ord;
                }
              }
            }
          };

          const ordersToProcess: Array<any> = [];
          const primaryOrders = await fetchAllBoundedPages(
            {
              sinceIso: shopSinceIso,
              ...(existingTrackingByOrderSn ? { existingTrackingByOrderSn } : {}),
              ...(shop.channel === 'shopee'
                ? { maxTrackingLookups: 4, skipUnarrangedReadyToShipTracking: true }
                : {}),
            },
            MAX_CRON_ORDER_PAGES_PER_PASS
          );
          ordersToProcess.push(...primaryOrders);

          // For Lazada, also pull recently updated older orders via `update_after` and merge
          // unseen orders or richer item snapshots without collapsing same-page created events.
          if (
            shop.channel === 'lazada' &&
            !subrequestBudgetExhausted &&
            estimatedSubrequests < MAX_CRON_ESTIMATED_SUBREQUESTS - 8
          ) {
            try {
              const updatedOrders = await fetchAllBoundedPages(
                { updatedAfterIso: shopSinceIso },
                4
              );
              mergeSecondaryOrders(ordersToProcess, updatedOrders);
            } catch (_) {
              // Best-effort secondary update_after pass; never fail primary created_after cycle
            }
          }

          for (const order of ordersToProcess) {
            try {
              const providerEventTimestamp =
                typeof order.updatedAtIso === 'string' && order.updatedAtIso.trim().length > 0
                  ? order.updatedAtIso.trim()
                  : undefined;
              const providerCreatedAt =
                typeof order.createdAtIso === 'string' && order.createdAtIso.trim().length > 0
                  ? order.createdAtIso.trim()
                  : undefined;

              const ingestRes = await this.webhookService.ingestOrderWebhook(
                params.bucket,
                params.db,
                JSON.stringify(order),
                {
                  orderSn: order.externalOrderId,
                  channel: shop.channel,
                  shopId: shop.shop_id,
                  status: order.status,
                  warehouseStatus: 'CHO_XAC_NHAN',
                  totalAmount: order.priceVerified === false ? undefined : order.totalAmount,
                  currency: order.currency,
                  buyerName: order.buyerName,
                  buyerPhone: order.buyerPhoneMasked,
                  trackingNumber: order.trackingNumber,
                  packageNumber: order.packageNumber,
                  shippingCarrier: order.shippingCarrier,
                  paymentMethod: order.paymentMethod,
                  paymentMethodRaw: order.paymentMethodRaw,
                  paymentStatus: order.paymentStatus,
                  ...(order.shipByDateIso ? { shipByDate: order.shipByDateIso } : {}),
                  providerCreatedAt,
                  providerEventTimestamp,
                  providerEventType: 'CRON_RECONCILE_POLL',
                  items: order.items.map((it) => ({
                    sku: it.externalSku,
                    itemName: it.itemName,
                    quantity: it.quantity,
                    price: it.unitPrice,
                    imageUrl: it.imageUrl,
                  })),
                },
                { skipIfUnchanged: true, ingestSource: 'cron_reconciler' }
              );

              if (ingestRes.action === 'ACK_DUPLICATE' || (!ingestRes.action && ingestRes.skippedUnchanged)) {
                skippedUnchangedForShop++;
              } else if (ingestRes.action === 'ACK_MISSING_TS_SKIPPED') {
                skippedMissingTsForShop++;
              } else if (ingestRes.action === 'ACK_CONFLICT_SKIPPED') {
                conflictSkippedForShop++;
              } else if (
                ingestRes.action === 'ACK_SKIPPED_STALE' ||
                ingestRes.action === 'ACK_SKIPPED_REGRESSION' ||
                ingestRes.action === 'ACK_SKIPPED_CONCURRENT_RACE' ||
                ingestRes.skippedStale
              ) {
                skippedStaleForShop++;
              } else {
                syncedForShop++;
              }
            } catch (orderErr: any) {
              failedOrdersForShop++;
              if (!firstOrderError) {
                firstOrderError = orderErr?.message || 'Unknown order reconciliation error';
              }
            }
          }
        }

        totalOrdersSynced += syncedForShop;
        totalOrdersSkippedUnchanged += skippedUnchangedForShop;
        totalOrdersSkippedStale += skippedStaleForShop;
        totalOrdersSkippedMissingTimestamp += skippedMissingTsForShop;
        totalOrdersConflictSkipped += conflictSkippedForShop;
        if (failedOrdersForShop > 0) {
          errorCount++;
        } else if (shop.sync_orders === 1 && !orderFetchTruncated) {
          try {
            await params.db
              .prepare(
                `INSERT INTO system_auth_settings (key, value, updated_at)
                 VALUES (?, ?, ?)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at;`
              )
              .bind(watermarkKey, String(startedAt), Date.now())
              .run();
          } catch {
            // Minimal mock DBs in unit tests may omit system_auth_settings
          }
        }

        let timelinesRefreshedForShop = 0;
        let timelinesUpdatedForShop = 0;
        const lowerChannel = String(shop.channel || '').toLowerCase();
        const remainingTimelineBudget = maxTimelinesPerCycle - totalTimelinesRefreshed;
        if (
          !subrequestBudgetExhausted &&
          allowBackgroundEnrichment &&
          !cronDeferral.skipAll &&
          cronDeferral.deferred.length === 0 &&
          params.orderLogisticsTimelineService &&
          remainingTimelineBudget > 0 &&
          estimatedSubrequests < MAX_CRON_ESTIMATED_SUBREQUESTS - 2 &&
          shop.sync_orders === 1 &&
          (lowerChannel === 'shopee' || lowerChannel === 'lazada') &&
          (shop.environment || 'live').toLowerCase() !== 'test'
        ) {
          try {
            const tlConnector = params.registry.resolve(shop.channel);
            const budgetSafeCap = Math.max(1, MAX_CRON_ESTIMATED_SUBREQUESTS - estimatedSubrequests);
            const shopTimelineLimit = Math.min(timelineLimitPerShop, remainingTimelineBudget, budgetSafeCap);
            const tlRes = await params.orderLogisticsTimelineService.reconcileTimelines(params.db, {
              shopId: shop.shop_id,
              channel: lowerChannel,
              connector: tlConnector,
              authContext: authCtx,
              limit: shopTimelineLimit,
              lookbackWindowMs: DEFAULT_TIMELINE_LOOKBACK_MS,
              dryRun: false,
              forceRefresh: false,
              nowMs: Date.now(),
            });
            timelinesRefreshedForShop = Number(tlRes.refreshedCount || 0);
            timelinesUpdatedForShop = Number(tlRes.updatedCount || 0);
            totalTimelinesRefreshed += timelinesRefreshedForShop;
            totalTimelinesUpdated += timelinesUpdatedForShop;
            estimatedSubrequests += timelinesRefreshedForShop;
            if (tlRes.subrequestBudgetExhausted === true) {
              subrequestBudgetExhausted = true;
            }
          } catch {
            // Non-fatal: cron order reconciliation stays resilient if logistics timeline lookup transiently fails or 0012 is pending
          }
        }

        let returnsEventsEmittedForShop = 0;
        const returnsChannel = (shop.channel || '').toLowerCase();
        if (
          !subrequestBudgetExhausted &&
          !cronDeferral.skipAll &&
          cronDeferral.deferred.length === 0 &&
          estimatedSubrequests < MAX_CRON_ESTIMATED_SUBREQUESTS - 3 &&
          shop.sync_orders === 1 &&
          (returnsChannel === 'shopee' || returnsChannel === 'lazada') &&
          (shop.environment || 'live').toLowerCase() !== 'test'
        ) {
          try {
            const retConnector = params.registry.resolve(shop.channel) as any;
            const pollNowMs = Date.now();
            const retEntries: Array<{
              readonly returnId: string;
              readonly orderSn: string;
              readonly rawStatus: string;
              readonly reason?: string | null;
              readonly refundAmount?: number;
              readonly requestType?: string | null;
              readonly createTimeMs: number | null;
              readonly eventTs: number | null;
            }> = [];
            if (returnsChannel === 'shopee' && typeof retConnector?.fetchReturnList === 'function') {
              estimatedSubrequests += 1;
              const retRes = await retConnector.fetchReturnList(authCtx, { pageSize: 20, nowMs: pollNowMs });
              if (retRes?.subrequestBudgetExhausted === true) {
                subrequestBudgetExhausted = true;
              }
              if (retRes?.ok && Array.isArray(retRes.items)) {
                for (const item of retRes.items) {
                  const createMs = Number(item.createTimeMs ?? 0) || null;
                  const eventMs = Number(item.updateTimeMs ?? item.createTimeMs ?? 0) || null;
                  retEntries.push({
                    returnId: String(item.returnSn ?? '').trim(),
                    orderSn: String(item.orderSn ?? '').trim(),
                    rawStatus: String(item.status ?? '').trim(),
                    reason: typeof item.reason === 'string' ? item.reason : null,
                    refundAmount: Number(item.refundAmount ?? 0) || 0,
                    requestType: 'RETURN_REFUND',
                    createTimeMs: createMs,
                    eventTs: eventMs,
                  });
                }
              }
            } else if (returnsChannel === 'lazada' && typeof retConnector?.fetchReverseOrders === 'function') {
              estimatedSubrequests += 1;
              const retRes = await retConnector.fetchReverseOrders(authCtx, {
                lookbackWindowMs: 45 * 24 * 3600 * 1000,
                pageSize: 20,
                nowMs: pollNowMs,
              });
              if (retRes?.subrequestBudgetExhausted === true) {
                subrequestBudgetExhausted = true;
              }
              if (retRes?.ok && Array.isArray(retRes.items)) {
                for (const item of retRes.items) {
                  const createMs = Number(item.createTimeMs ?? item.tradeOrderCreateTimeMs ?? 0) || null;
                  const eventMs = Number(item.updateTimeMs ?? item.createTimeMs ?? item.tradeOrderCreateTimeMs ?? 0) || null;
                  retEntries.push({
                    returnId: String(item.reverseOrderId ?? '').trim(),
                    orderSn: String(item.orderSn ?? '').trim(),
                    rawStatus: String(item.status ?? '').trim(),
                    reason: typeof item.reasonText === 'string' ? item.reasonText : null,
                    refundAmount: Number(item.refundAmount ?? 0) || 0,
                    requestType: typeof item.requestType === 'string' ? item.requestType : 'RETURN_REFUND',
                    createTimeMs: createMs,
                    eventTs: eventMs,
                  });
                }
              }
            }

            if (retEntries.length > 0) {
              const createdNowMs = Date.now();
              for (const entry of retEntries) {
                const mappedStatus = mapReturnStatusToLedgerStatus(returnsChannel, entry.rawStatus);
                if (!mappedStatus || !entry.returnId || !entry.orderSn) continue;
                try {
                  await this.returnsService.upsertMarketplaceReturn(params.db, {
                    returnId: entry.returnId,
                    orderSn: entry.orderSn,
                    shopId: shop.shop_id,
                    channel: returnsChannel,
                    returnType: classifyReturnType(entry.rawStatus, entry.requestType || undefined),
                    rawStatus: entry.rawStatus,
                    reason: entry.reason ?? null,
                    refundAmount: entry.refundAmount ?? 0,
                    createdAtTs: entry.createTimeMs,
                    eventTs: entry.eventTs,
                    authoritativeEventTs: Boolean(entry.eventTs),
                  });
                } catch {
                  // Non-fatal if return_orders table absent in isolated unit DBs
                }
                const ledgerTs = entry.eventTs ?? 0;
                const safeRetId = entry.returnId.replace(/[^A-Za-z0-9._-]/g, '_');
                const eventId = `ret_${returnsChannel}_${shop.shop_id}_${mappedStatus}_${safeRetId}`.slice(0, 128);
                const payloadHash = `ret:${entry.returnId}:${entry.rawStatus}:${ledgerTs}`.slice(0, 128);
                const insRes = await params.db
                  .prepare(
                    `INSERT OR IGNORE INTO order_event_ledger (
                       event_id, channel, shop_id, order_sn, event_ts, status, outcome, payload_hash, created_at
                     ) VALUES (?, ?, ?, ?, ?, ?, 'APPLY_UPDATE', ?, ?);`
                  )
                  .bind(
                    eventId,
                    returnsChannel,
                    shop.shop_id,
                    entry.orderSn,
                    ledgerTs,
                    mappedStatus,
                    payloadHash,
                    createdNowMs
                  )
                  .run();
                if (Number((insRes as any)?.meta?.changes ?? 0) > 0) {
                  returnsEventsEmittedForShop++;
                  totalReturnsEventsEmitted++;
                }
              }
            }
          } catch {
            // Non-fatal: returns polling is additive and must never break primary order cron reconciliation
          }
        }

        if (
          allowBackgroundEnrichment &&
          !cronDeferral.skipAll &&
          cronDeferral.deferred.length === 0 &&
          shop.sync_orders === 1 &&
          (returnsChannel === 'shopee' || returnsChannel === 'lazada') &&
          (shop.environment || 'live').toLowerCase() !== 'test'
        ) {
          try {
            await this.returnsService.syncReturnsFromExistingData(params.db, {
              shopId: shop.shop_id,
              nowMs: Date.now(),
            });
          } catch {
            // Non-fatal: failed-delivery cron backfill must not break primary order cycle
          }
        }

        let financeSyncedForShop = 0;
        let financeEstimatesForShop = 0;
        const financeChannel = (shop.channel || '').toLowerCase();
        if (
          allowBackgroundEnrichment &&
          !subrequestBudgetExhausted &&
          estimatedSubrequests < MAX_CRON_ESTIMATED_SUBREQUESTS - 6 &&
          params.financeSyncService &&
          (financeChannel === 'shopee' || financeChannel === 'lazada') &&
          (shop.environment || 'live').toLowerCase() !== 'test'
        ) {
          financeAttemptedForCycle = true;
          try {
            const finLimit = financeChannel === 'lazada' ? 8 : 6;
            const finCreds = params.credentialsService ?? new ShopCredentialsService(params.masterEncryptionKey);
            const finRes = await params.financeSyncService.syncShopFinance(params.db, {
              shopId: shop.shop_id,
              channel: financeChannel,
              preset: '30d',
              limit: finLimit,
              skipExistingSettled: true,
              skipPermissionProbe: true,
              includePendingEstimates: true,
              scopeShopIds: [shop.shop_id],
              credentialsService: finCreds,
            });
            financeSyncedForShop = Number(finRes.syncedCount || 0);
            financeEstimatesForShop = Number(finRes.estimatedSyncedCount || 0);
            totalFinanceSynced += financeSyncedForShop;
            totalFinanceEstimates += financeEstimatesForShop;
            estimatedSubrequests += Math.min(finLimit, Math.max(1, financeSyncedForShop + financeEstimatesForShop + 1));
          } catch {
            // Non-fatal: order cron reconciliation remains resilient if Shopee finance sync transiently fails
          }
        }

        // 5. Bounded marketplace catalog observation refresh (only updates catalog variants & recipes;
        //    cron MUST NEVER overwrite physical stock from unauthoritative marketplace observations).
        let catalogPagesFetchedForShop = 0;
        let catalogVariantsChangedForShop = 0;
        let catalogSyncErrorForShop: string | undefined;
        if (
          allowBackgroundEnrichment &&
          !cronDeferral.skipAll &&
          cronDeferral.deferred.length === 0 &&
          !subrequestBudgetExhausted &&
          shop.sync_orders === 1 &&
          (financeChannel === 'shopee' || financeChannel === 'lazada') &&
          (shop.environment || 'live').toLowerCase() !== 'test'
        ) {
          try {
            const catConnector = params.registry.resolve(shop.channel);
            if (catConnector && typeof catConnector.fetchProducts === 'function') {
              const catCost = financeChannel === 'shopee' ? 12 : 2;
              const maxPagesThisCycle = financeChannel === 'lazada' ? 2 : 1;
              if (estimatedSubrequests + catCost <= MAX_CRON_ESTIMATED_SUBREQUESTS) {
                let cp = await this.skuMappingService.getCatalogCheckpoint(params.db, {
                  channel: financeChannel,
                  shopId: shop.shop_id,
                });
                const needsRefresh =
                  !cp.completed || !cp.updatedAt || Date.now() - cp.updatedAt >= catalogStaleMs;
                if (needsRefresh) {
                  for (let catPageIdx = 0; catPageIdx < maxPagesThisCycle; catPageIdx++) {
                    if (estimatedSubrequests + catCost > MAX_CRON_ESTIMATED_SUBREQUESTS) break;
                    const cursor = cp.completed ? null : cp.nextCursor;
                    const catPage = await catConnector.fetchProducts(authCtx, cursor ?? undefined);
                    estimatedSubrequests += catCost;
                    const saved = await this.skuMappingService.saveCatalogPage(params.db, catPage, {
                      operationId: `catalog-page:${cp.revision + 1}`,
                      expectedRevision: cp.revision,
                      cursor,
                    });
                    catalogPagesFetchedForShop++;
                    totalCatalogPagesFetched++;
                    catalogVariantsChangedForShop += saved.changedCount;
                    totalCatalogVariantsChanged += saved.changedCount;
                    if (catPage.products.length > 0 && !saved.replayed) {
                      try {
                        await this.skuMappingService.autoActivateCatalogPageMappings(
                          params.db,
                          financeChannel,
                          shop.shop_id,
                          catPage.products,
                          'cron-reconciler'
                        );
                      } catch (mapErr: any) {
                        catalogErrorCount++;
                        catalogSyncErrorForShop = String(mapErr?.message || mapErr?.code || 'AUTO_ACTIVATE_FAILED').slice(0, 160);
                      }
                    }
                    cp = {
                      channel: financeChannel,
                      shopId: shop.shop_id,
                      revision: saved.revision,
                      nextCursor: saved.nextCursor,
                      completed: saved.completed,
                      updatedAt: Date.now(),
                    };
                    if (saved.completed) break;
                  }
                }
              }
            }
          } catch (catErr: any) {
            const catErrMsg = String(catErr?.message || 'CATALOG_REFRESH_FAILED');
            if (/too many subrequests/i.test(catErrMsg)) {
              subrequestBudgetExhausted = true;
            }
            catalogErrorCount++;
            catalogSyncErrorForShop = catErrMsg.replace(/[\r\n\t]+/g, ' ').slice(0, 160);
          }
        }

        outcomes.push({
          channel: shop.channel,
          shopId: shop.shop_id,
          shopName: shop.shop_name,
          tokenRefreshed,
          ordersSyncedCount: syncedForShop,
          ordersSkippedUnchangedCount: skippedUnchangedForShop,
          ordersSkippedStaleCount: skippedStaleForShop,
          ordersSkippedMissingTimestampCount: skippedMissingTsForShop,
          ordersConflictSkippedCount: conflictSkippedForShop,
          ordersFailedCount: failedOrdersForShop,
          ...(params.financeSyncService
            ? {
                financeSyncedCount: financeSyncedForShop,
                financeEstimatesCount: financeEstimatesForShop,
              }
            : {}),
          ...(params.orderLogisticsTimelineService
            ? {
                timelinesRefreshedCount: timelinesRefreshedForShop,
                timelinesUpdatedCount: timelinesUpdatedForShop,
              }
            : {}),
          ...(returnsEventsEmittedForShop > 0
            ? { returnsEventsEmittedCount: returnsEventsEmittedForShop }
            : {}),
          ...(catalogPagesFetchedForShop > 0
            ? {
                catalogPagesFetched: catalogPagesFetchedForShop,
                catalogVariantsChanged: catalogVariantsChangedForShop,
              }
            : {}),
          ...(catalogSyncErrorForShop ? { catalogSyncError: catalogSyncErrorForShop } : {}),
          status: failedOrdersForShop > 0 ? 'ERROR' : 'OK',
          ...(failedOrdersForShop > 0
            ? { error: `${failedOrdersForShop} order(s) failed during reconciliation: ${firstOrderError}` }
            : {}),
        });
      } catch (err: any) {
        const errMsg = String(err?.message || 'Unknown reconciliation error');
        if (/too many subrequests/i.test(errMsg)) {
          subrequestBudgetExhausted = true;
        }
        errorCount++;
        outcomes.push({
          channel: shop.channel,
          shopId: shop.shop_id,
          shopName: shop.shop_name,
          tokenRefreshed: false,
          ordersSyncedCount: 0,
          ordersSkippedUnchangedCount: 0,
          ordersSkippedStaleCount: 0,
          ordersSkippedMissingTimestampCount: 0,
          ordersConflictSkippedCount: 0,
          ordersFailedCount: 0,
          status: 'ERROR',
          error: errMsg,
        });
      }
    }

    const finishedAt = Date.now();
    const cronExpr = params.cronExpression || '*/10 * * * *';

    if (activeShops.length > 1) {
      try {
        await params.db
          .prepare(
            `INSERT INTO system_auth_settings (key, value, updated_at)
             VALUES ('cron_shop_rotation_idx', ?, ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at;`
          )
          .bind(String((rotationIdx + 1) % 1_000_000), finishedAt)
          .run();
      } catch {
        // Minimal mock DBs in unit tests may omit system_auth_settings
      }
    }

    if (financeAttemptedForCycle) {
      try {
        await params.db
          .prepare(
            `INSERT INTO system_auth_settings (key, value, updated_at)
             VALUES ('finance_auto_sync_last', ?, ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at;`
          )
          .bind(String(finishedAt), finishedAt)
          .run();
      } catch {
        // Minimal mock DBs in unit tests may omit system_auth_settings
      }
    }

    const failedDetails = outcomes
      .filter((o) => o.status === 'ERROR' && o.error)
      .map((o) => `${o.channel}:${o.shopId}:${String(o.error).replace(/[\r\n\t]+/g, ' ').slice(0, 48)}`)
      .slice(0, 4);
    const failedSuffix = failedDetails.length > 0 ? ` | failed=[${failedDetails.join('; ')}]` : '';

    const catErrDetails = outcomes
      .filter((o) => o.catalogSyncError)
      .map((o) => `${o.channel}:${o.shopId}:${String(o.catalogSyncError).slice(0, 48)}`)
      .slice(0, 4);
    const catSuffix =
      totalCatalogPagesFetched > 0 || catalogErrorCount > 0
        ? `, catalogPages=${totalCatalogPagesFetched}, catalogErrors=${catalogErrorCount}`
        : '';
    const catErrSuffix = catErrDetails.length > 0 ? ` | catalogErr=[${catErrDetails.join('; ')}]` : '';

    await params.db
      .prepare(
        `INSERT INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
         VALUES (?, 'system_cron', 'CRON_RECONCILE_SUMMARY', 'SYSTEM', ?, ?, ?);`
      )
      .bind(
        `aud_cron_${finishedAt}_${crypto.randomUUID().slice(0, 8)}`,
        cronExpr,
        `Processed ${activeShops.length} active shops, synced ${totalOrdersSynced} orders, skippedUnchanged=${totalOrdersSkippedUnchanged}, skippedStale=${totalOrdersSkippedStale}, skippedMissingTs=${totalOrdersSkippedMissingTimestamp}, conflicts=${totalOrdersConflictSkipped}, timelinesRefreshed=${totalTimelinesRefreshed}, timelinesUpdated=${totalTimelinesUpdated}, errors=${errorCount}${catSuffix}${failedSuffix}${catErrSuffix}`.slice(0, 480),
        finishedAt
      )
      .run();

    return {
      cronExpression: cronExpr,
      startedAtIso: new Date(startedAt).toISOString(),
      finishedAtIso: new Date(finishedAt).toISOString(),
      totalShopsProcessed: activeShops.length,
      totalOrdersSynced,
      totalOrdersSkippedUnchanged,
      totalOrdersSkippedStale,
      totalOrdersSkippedMissingTimestamp,
      totalOrdersConflictSkipped,
      ...(params.financeSyncService ? { totalFinanceSynced, totalFinanceEstimates } : {}),
      ...(params.orderLogisticsTimelineService ? { totalTimelinesRefreshed, totalTimelinesUpdated } : {}),
      ...(totalReturnsEventsEmitted > 0 ? { totalReturnsEventsEmitted } : {}),
      ...(totalCatalogPagesFetched > 0 ? { totalCatalogPagesFetched, totalCatalogVariantsChanged } : {}),
      ...(catalogErrorCount > 0 ? { catalogErrorCount } : {}),
      deduplicatedSingleFlight: false,
      errorCount,
      outcomes,
    };
  }
}
