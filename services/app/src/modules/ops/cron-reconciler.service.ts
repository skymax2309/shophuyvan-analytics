/**
 * Scheduled 10-Minute Cron Reconciliation & Proactive Token Rotation Service (Rule 28)
 * Triggered by Cloudflare Workers `scheduled` event (every 10 minutes):
 * 1. Proactively refreshes expiring OAuth tokens (Shopee 4h / Lazada 30d) via Single-Flight TokenManager.
 * 2. Pulls recent orders across active shops to catch any missed webhook events and offloads to R2 + D1.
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
  readonly status: 'OK' | 'SKIPPED' | 'ERROR';
  readonly error?: string;
}

export interface CronReconciliationReport {
  readonly cronExpression: string;
  readonly startedAtIso: string;
  readonly finishedAtIso: string;
  readonly totalShopsProcessed: number;
  readonly totalOrdersSynced: number;
  readonly errorCount: number;
  readonly outcomes: ReadonlyArray<ShopReconcileOutcome>;
}

const DEFAULT_CATCHUP_WINDOW_MS = 24 * 60 * 60 * 1000; // 24 hours rolling catch-up

export class CronReconcilerService {
  private readonly webhookService: WebhookIngestionService;

  constructor(webhookService?: WebhookIngestionService) {
    this.webhookService = webhookService ?? new WebhookIngestionService();
  }

  /**
   * Executes one full 10-minute reconciliation cycle across all ACTIVE shops in D1.
   */
  async runCycle(params: {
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
    let errorCount = 0;

    for (const shop of activeShops) {
      if (!params.registry.has(shop.channel)) {
        outcomes.push({
          channel: shop.channel,
          shopId: shop.shop_id,
          shopName: shop.shop_name,
          tokenRefreshed: false,
          ordersSyncedCount: 0,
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
        if (shop.sync_orders === 1) {
          const connector = params.registry.resolve(shop.channel);
          const page = await connector.fetchOrders(authCtx, {
            sinceIso,
            pageSize: 50,
          });

          for (const order of page.orders) {
            await this.webhookService.ingestOrderWebhook(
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
              }
            );
            syncedForShop++;
          }
        }

        totalOrdersSynced += syncedForShop;
        outcomes.push({
          channel: shop.channel,
          shopId: shop.shop_id,
          shopName: shop.shop_name,
          tokenRefreshed,
          ordersSyncedCount: syncedForShop,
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
        `Processed ${activeShops.length} active shops, synced ${totalOrdersSynced} orders, errors=${errorCount}`,
        finishedAt
      )
      .run();

    return {
      cronExpression: cronExpr,
      startedAtIso: new Date(startedAt).toISOString(),
      finishedAtIso: new Date(finishedAt).toISOString(),
      totalShopsProcessed: activeShops.length,
      totalOrdersSynced,
      errorCount,
      outcomes,
    };
  }
}
