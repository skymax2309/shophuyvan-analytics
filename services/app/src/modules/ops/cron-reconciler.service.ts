/**
 * Scheduled 10-Minute Cron Reconciliation & Proactive Token Rotation Service (Rule 28)
 * Triggered by Cloudflare Workers `scheduled` event (every 10 minutes):
 * 1. Single-Flight execution guard prevents overlapping cron cycles in the same isolate.
 * 2. Proactively refreshes expiring OAuth tokens (Shopee 4h / Lazada 30d) via Single-Flight TokenManager.
 * 3. Pulls recent orders across active shops to catch any missed webhook events and offloads ONLY
 *    new or changed orders to R2 + D1 (`skipIfUnchanged: true`).
 */

import type { ConnectorRegistry } from '../../core/connector-registry.ts';
import type { ShopRecord } from '../auth/shop-credentials.service.ts';
import { TokenManagerService } from '../auth/token-manager.service.ts';
import { WebhookIngestionService } from '../channels/webhook-ingestion.service.ts';

export interface ShopReconcileOutcome {
  readonly channel: string;
  readonly shopId: string;
  readonly shopName: string;
  readonly tokenRefreshed: boolean;
  readonly ordersSyncedCount: number;
  readonly ordersSkippedUnchangedCount?: number;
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
  readonly deduplicatedSingleFlight?: boolean;
  readonly errorCount: number;
  readonly outcomes: ReadonlyArray<ShopReconcileOutcome>;
}

const DEFAULT_CATCHUP_WINDOW_MS = 24 * 60 * 60 * 1000; // 24 hours rolling catch-up

export class CronReconcilerService {
  private readonly webhookService: WebhookIngestionService;
  private activeCyclePromise: Promise<CronReconciliationReport> | null = null;

  constructor(webhookService?: WebhookIngestionService) {
    this.webhookService = webhookService ?? new WebhookIngestionService();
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
  }): Promise<CronReconciliationReport> {
    if (this.activeCyclePromise) {
      const joined = await this.activeCyclePromise;
      return {
        ...joined,
        deduplicatedSingleFlight: true,
      };
    }

    const cycleTask = this.executeCycleInternal(params);
    this.activeCyclePromise = cycleTask;
    try {
      return await cycleTask;
    } finally {
      this.activeCyclePromise = null;
    }
  }

  private async executeCycleInternal(params: {
    readonly db: D1Database;
    readonly bucket: R2Bucket;
    readonly registry: ConnectorRegistry;
    readonly masterEncryptionKey: string;
    readonly cronExpression?: string;
    readonly catchupWindowMs?: number;
  }): Promise<CronReconciliationReport> {
    const startedAt = Date.now();
    const tokenManager = new TokenManagerService(params.masterEncryptionKey);
    const catchupMs = params.catchupWindowMs ?? DEFAULT_CATCHUP_WINDOW_MS;
    const sinceIso = new Date(startedAt - catchupMs).toISOString();

    const shopsRes = await params.db
      .prepare("SELECT * FROM shops WHERE auth_status = 'ACTIVE' ORDER BY updated_at ASC;")
      .all<ShopRecord>();
    const activeShops = shopsRes.results ?? [];

    const outcomes: ShopReconcileOutcome[] = [];
    let totalOrdersSynced = 0;
    let totalOrdersSkippedUnchanged = 0;
    let errorCount = 0;

    for (const shop of activeShops) {
      if (!params.registry.has(shop.channel)) {
        outcomes.push({
          channel: shop.channel,
          shopId: shop.shop_id,
          shopName: shop.shop_name,
          tokenRefreshed: false,
          ordersSyncedCount: 0,
          ordersSkippedUnchangedCount: 0,
          status: 'SKIPPED',
          error: `No connector registered for channel "${shop.channel}"`,
        });
        continue;
      }

      try {
        const previousExpireAt = shop.token_expire_at ?? 0;

        // 1. Ensure valid OAuth token (automatically rotates if within 15-min expiry buffer)
        const authCtx = await tokenManager.ensureValidShopAuth(params.db, params.registry, {
          channel: shop.channel,
          shopId: shop.shop_id,
        });

        const tokenRefreshed =
          Boolean(authCtx.tokens?.expireAtEpochMs) &&
          authCtx.tokens!.expireAtEpochMs !== previousExpireAt;

        // 2. Catch up missed orders if sync_orders is enabled for this shop
        let syncedForShop = 0;
        let skippedForShop = 0;
        if (shop.sync_orders === 1) {
          const connector = params.registry.resolve(shop.channel);
          const page = await connector.fetchOrders(authCtx, {
            sinceIso,
            pageSize: 50,
          });

          for (const order of page.orders) {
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
                totalAmount: order.totalAmount,
                currency: order.currency,
                buyerName: order.buyerName,
                buyerPhone: order.buyerPhoneMasked,
                trackingNumber: order.trackingNumber,
                shippingCarrier: order.shippingCarrier,
                items: order.items.map((it) => ({
                  sku: it.externalSku,
                  itemName: it.itemName,
                  quantity: it.quantity,
                  price: it.unitPrice,
                  imageUrl: it.imageUrl,
                })),
              },
              { skipIfUnchanged: true }
            );
            if (ingestRes.skippedUnchanged) {
              skippedForShop++;
            } else {
              syncedForShop++;
            }
          }
        }

        totalOrdersSynced += syncedForShop;
        totalOrdersSkippedUnchanged += skippedForShop;
        outcomes.push({
          channel: shop.channel,
          shopId: shop.shop_id,
          shopName: shop.shop_name,
          tokenRefreshed,
          ordersSyncedCount: syncedForShop,
          ordersSkippedUnchangedCount: skippedForShop,
          status: 'OK',
        });
      } catch (err: any) {
        errorCount++;
        outcomes.push({
          channel: shop.channel,
          shopId: shop.shop_id,
          shopName: shop.shop_name,
          tokenRefreshed: false,
          ordersSyncedCount: 0,
          ordersSkippedUnchangedCount: 0,
          status: 'ERROR',
          error: err?.message || 'Unknown reconciliation error',
        });
      }
    }

    const finishedAt = Date.now();
    const cronExpr = params.cronExpression || '*/10 * * * *';

    await params.db
      .prepare(
        `INSERT INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
         VALUES (?, 'system_cron', 'CRON_RECONCILE_SUMMARY', 'SYSTEM', ?, ?, ?);`
      )
      .bind(
        `aud_cron_${finishedAt}`,
        cronExpr,
        `Processed ${activeShops.length} active shops, synced ${totalOrdersSynced} orders, skippedUnchanged=${totalOrdersSkippedUnchanged}, errors=${errorCount}`,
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
      deduplicatedSingleFlight: false,
      errorCount,
      outcomes,
    };
  }
}
