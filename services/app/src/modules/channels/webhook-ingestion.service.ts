/**
 * High-Throughput Webhook Ingestion Service (Rule 28 Free-Tier Architecture)
 * 1. Deduplicates unchanged cron/webhook order snapshots before writing to R2 or D1
 * 2. Streams new/changed Raw Webhook JSON payload to Cloudflare R2 (r2://omihub/webhooks/...)
 * 3. Persists lean records into Cloudflare D1 using atomic batch transactions (db.batch)
 *    while preserving progressed warehouse_status transitions.
 */

import {
  OrderEventCursorService,
  type EvaluatedOrderEvent,
  type OrderEventIngestSource,
} from './order-event-cursor.service.ts';
import {
  parseAuthoritativeProviderTimestampMs,
  resolveOrderSourceCreatedAtStatus,
  UNVERIFIED_ORDER_CREATED_AT_MS,
  type OrderSourceCreatedAtStatus,
} from './provider-timestamp.util.ts';
import {
  inspectOrdersMetadataColumns,
  isShopeePackageNumber,
  sanitizePackageNumber,
  sanitizeTrackingNumber,
} from '../orders/order-metadata.util.ts';
import { invalidateOrderReadCache } from '../orders/order-read-cache.util.ts';
import {
  sanitizeSellerCarrierName,
  sanitizeSellerHttpsImageUrl,
} from './tiktok/tiktok-seller-private-readmodel.ts';

export interface IngestedWebhookResult {
  readonly success: boolean;
  readonly r2PayloadKey: string;
  readonly orderSn: string;
  readonly status: string;
  readonly insertedItemsCount: number;
  readonly skippedUnchanged?: boolean;
  readonly acknowledged?: boolean;
  readonly action?: string;
  readonly skippedStale?: boolean;
  readonly conflictFlagged?: boolean;
  readonly cursorEventTs?: number | null;
  readonly eventVersion?: number;
  readonly createdAtMs?: number;
  readonly sourceCreatedAtStatus?: OrderSourceCreatedAtStatus;
}

export interface WebhookRawOrderInput {
  readonly orderSn: string;
  readonly channel: string;
  readonly shopId: string;
  readonly status: string;
  readonly warehouseStatus?: string;
  readonly totalAmount?: number;
  readonly currency?: string;
  readonly buyerName?: string;
  readonly buyerPhone?: string;
  readonly trackingNumber?: string;
  readonly packageNumber?: string;
  readonly shippingCarrier?: string;
  readonly paymentMethod?: string;
  readonly paymentMethodRaw?: string;
  readonly paymentStatus?: string;
  readonly shipByDate?: unknown;
  readonly providerCreatedAt?: unknown;
  readonly providerEventTimestamp?: unknown;
  readonly providerEventId?: string | null;
  readonly providerEventType?: string | null;
  readonly items?: ReadonlyArray<{
    readonly sku: string;
    readonly itemName: string;
    readonly quantity: number;
    readonly price: number;
    readonly imageUrl?: string;
    readonly marketplaceItemId?: string | null;
    readonly marketplaceVariantId?: string | null;
    readonly externalItemId?: string | null;
    readonly externalVariantId?: string | null;
  }>;
}

const orderItemsIdentityColumnsCache = new WeakSet<object>();

function sanitizeExactMarketplaceId(value: unknown): string | null {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
    return String(value);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length > 0 && trimmed.length <= 256 && !/[\u0000-\u001f\u007f]/.test(trimmed)) {
      return trimmed;
    }
  }
  return null;
}

async function hasOrderItemsMarketplaceColumns(db: D1Database): Promise<boolean> {
  if (!db || typeof db !== 'object' || typeof db.prepare !== 'function') {
    return false;
  }
  if (orderItemsIdentityColumnsCache.has(db as unknown as object)) {
    return true;
  }
  try {
    const stmt = db.prepare('PRAGMA table_info(order_items)') as any;
    if (!stmt || typeof stmt.all !== 'function') {
      return false;
    }
    const res = await stmt.all();
    const rows = Array.isArray(res?.results) ? res.results : [];
    const cols = new Set(rows.map((r: any) => String(r?.name ?? '').trim()));
    const ok = cols.has('marketplace_item_id') && cols.has('marketplace_variant_id');
    if (ok) {
      orderItemsIdentityColumnsCache.add(db as unknown as object);
    }
    return ok;
  } catch {
    return false;
  }
}

export interface WebhookIngestOptions {
  readonly skipIfUnchanged?: boolean;
  readonly ingestSource?: OrderEventIngestSource;
  readonly repairAuthoritativeCreatedAt?: boolean;
}

interface ExistingOrderSnapshot {
  readonly id: string;
  readonly shop_id?: string;
  readonly channel?: string;
  readonly status?: string;
  readonly warehouse_status?: string;
  readonly total_amount?: number;
  readonly tracking_number?: string | null;
  readonly package_number?: string | null;
  readonly shipping_carrier?: string | null;
  readonly payment_method?: string | null;
  readonly payment_method_raw?: string | null;
  readonly payment_status?: string | null;
  readonly ship_by_date?: number | null;
  readonly internal_note?: string | null;
  readonly r2_payload_key?: string | null;
  readonly created_at?: number;
}

export class WebhookIngestionService {
  private readonly eventCursorService: OrderEventCursorService;

  constructor(eventCursorService?: OrderEventCursorService) {
    this.eventCursorService = eventCursorService ?? new OrderEventCursorService();
  }

  /**
   * Generates deterministic R2 storage key without listing
   * Pattern: webhooks/{channel}/{YYYY-MM-DD}/{order_sn}_{timestamp}.json
   */
  buildR2Key(
    channel: string,
    orderSn: string,
    timestampEpochMs: number = Date.now(),
    uniqueSuffix?: string
  ): string {
    const dateIso = new Date(timestampEpochMs).toISOString().split('T')[0];
    const safeOrderSn = orderSn.replace(/[^a-zA-Z0-9_-]/g, '_');
    const safeSuffix =
      typeof uniqueSuffix === 'string' ? uniqueSuffix.replace(/[^a-zA-Z0-9_-]/g, '') : '';
    return safeSuffix
      ? `webhooks/${channel}/${dateIso}/${safeOrderSn}_${timestampEpochMs}_${safeSuffix}.json`
      : `webhooks/${channel}/${dateIso}/${safeOrderSn}_${timestampEpochMs}.json`;
  }

  /**
   * Ingests a raw webhook event or cron catch-up order:
   * 1. Checks existing order state in D1 (if skipIfUnchanged is true, skips redundant R2 put + D1 writes)
   * 2. Puts raw body into R2
   * 3. Writes order + items atomically into D1 via db.batch()
   */
  async ingestOrderWebhook(
    bucket: R2Bucket,
    db: D1Database,
    rawPayloadString: string,
    parsed: WebhookRawOrderInput,
    options?: WebhookIngestOptions
  ): Promise<IngestedWebhookResult> {
    if (!parsed.orderSn || !String(parsed.orderSn).trim()) {
      throw new Error('INVALID_ORDER_SN: orderSn is required');
    }
    if (!parsed.shopId || !String(parsed.shopId).trim() || String(parsed.shopId).trim().endsWith('_default')) {
      throw new Error(`INVALID_SHOP_ID: Valid configured seller shopId is required (received '${parsed.shopId}')`);
    }
    if (!parsed.channel || !String(parsed.channel).trim()) {
      throw new Error('INVALID_CHANNEL: channel is required');
    }

    const schemaCols = await inspectOrdersMetadataColumns(db);
    const incomingTrackingNumber = sanitizeTrackingNumber(parsed.trackingNumber, parsed.orderSn) ?? null;
    const incomingCarrier = sanitizeSellerCarrierName(parsed.shippingCarrier) ?? null;
    const inferredPackageFromTracking = isShopeePackageNumber(parsed.trackingNumber)
      ? parsed.trackingNumber
      : undefined;
    const incomingPackageNumber =
      sanitizePackageNumber(parsed.packageNumber ?? inferredPackageFromTracking) ?? null;
    const incomingPaymentMethod =
      typeof parsed.paymentMethod === 'string' && parsed.paymentMethod.trim()
        ? parsed.paymentMethod.trim()
        : null;
    const incomingPaymentMethodRaw =
      typeof parsed.paymentMethodRaw === 'string' && parsed.paymentMethodRaw.trim()
        ? parsed.paymentMethodRaw.trim()
        : null;
    const incomingPaymentStatus =
      typeof parsed.paymentStatus === 'string' && parsed.paymentStatus.trim()
        ? parsed.paymentStatus.trim().toUpperCase()
        : null;
    const incomingShipByDateMs = parseAuthoritativeProviderTimestampMs(parsed.shipByDate);

    const selectCols = [
      'id',
      'shop_id',
      'channel',
      'status',
      'warehouse_status',
      'total_amount',
      'tracking_number',
      'shipping_carrier',
      'r2_payload_key',
      'created_at',
      ...(schemaCols.hasPackageNumber ? ['package_number'] : []),
      ...(schemaCols.hasPaymentMethod ? ['payment_method'] : []),
      ...(schemaCols.hasPaymentMethodRaw ? ['payment_method_raw'] : []),
      ...(schemaCols.hasPaymentStatus ? ['payment_status'] : []),
      ...(schemaCols.hasShipByDate ? ['ship_by_date'] : []),
    ].join(', ');

    const ingestSource: OrderEventIngestSource = options?.ingestSource ?? 'external_webhook';
    const hasExplicitTotal =
      parsed.totalAmount !== undefined &&
      parsed.totalAmount !== null &&
      Number.isFinite(parsed.totalAmount);
    const parsedProviderCreatedAtMs = parseAuthoritativeProviderTimestampMs(parsed.providerCreatedAt);
    const insertCreatedAtMs = parsedProviderCreatedAtMs ?? UNVERIFIED_ORDER_CREATED_AT_MS;
    let latestExistingOrder: ExistingOrderSnapshot | null = null;

    // 1B. R35 Phase A: Tenant-scoped event sequencing & state-graph guard BEFORE R2/D1 writes.
    // Re-read D1 order/item snapshot inside the retry loop so concurrent CAS retries see committed state.
    const maxAttempts = 3;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      // 1. Resolve existing order record in D1 by order_sn to verify tenant ownership and prevent cross-shop corruption
      let existingOrderBySn: ExistingOrderSnapshot | null = null;
      try {
        const stmt = db
          .prepare(`SELECT ${selectCols} FROM orders WHERE order_sn = ? LIMIT 1`)
          .bind(parsed.orderSn);
        if (typeof (stmt as any)?.first === 'function') {
          existingOrderBySn = await (stmt as any).first();
        }
      } catch (_) {
        // Safe fallback for mock statements in test fixtures
      }

      // Tenant Isolation Guard: If an order already exists with this order_sn, it MUST belong to the exact same shop_id and channel
      if (existingOrderBySn) {
        const existingShopId = existingOrderBySn.shop_id ? String(existingOrderBySn.shop_id).trim() : '';
        const incomingShopId = parsed.shopId ? String(parsed.shopId).trim() : '';
        const existingChannel = existingOrderBySn.channel ? String(existingOrderBySn.channel).trim().toLowerCase() : '';
        const incomingChannel = parsed.channel ? String(parsed.channel).trim().toLowerCase() : '';

        if (
          (existingShopId && incomingShopId && existingShopId !== incomingShopId) ||
          (existingChannel && incomingChannel && existingChannel !== incomingChannel)
        ) {
          throw new Error(
            `ORDER_TENANT_COLLISION: order_sn '${parsed.orderSn}' is already registered under shop '${existingShopId}' on channel '${existingChannel}'; incoming webhook from shop '${incomingShopId}' on channel '${incomingChannel}' rejected.`
          );
        }
      }

      const existingOrder = existingOrderBySn;
      latestExistingOrder = existingOrder;
      let existingItemsCount: number | null = null;
      let existingMissingItemImagesCount: number | null = null;
      const hasItemIdentityCols = await hasOrderItemsMarketplaceColumns(db);
      const existingItemImageById = new Map<string, boolean>();
      const existingItemMissingSkus = new Set<string>();
      const existingItemsById = new Map<
        string,
        {
          sku: string;
          itemName: string;
          quantity: number;
          price: number;
          imageUrl: string | null;
          marketplaceItemId: string | null;
          marketplaceVariantId: string | null;
        }
      >();
      let loadedPerItem = false;
      if (existingOrder?.id && parsed.items && parsed.items.length > 0) {
        try {
          const itemSelectSql = hasItemIdentityCols
            ? 'SELECT id, sku, item_name, quantity, price, image_url, marketplace_item_id, marketplace_variant_id FROM order_items WHERE order_id = ? LIMIT 100'
            : 'SELECT id, sku, item_name, quantity, price, image_url FROM order_items WHERE order_id = ? LIMIT 100';
          const itemsStmt = db.prepare(itemSelectSql).bind(existingOrder.id);
          if (typeof (itemsStmt as any)?.all === 'function') {
            const itemsRes = await (itemsStmt as any).all();
            const rows = Array.isArray(itemsRes?.results) ? itemsRes.results : [];
            existingItemsCount = rows.length;
            let missingCnt = 0;
            for (const row of rows) {
              const safeImg = sanitizeSellerHttpsImageUrl(row?.image_url);
              const hasImg = Boolean(safeImg);
              const itemId = typeof row?.id === 'string' ? row.id.trim() : '';
              const skuKey = typeof row?.sku === 'string' ? row.sku.trim() : '';
              if (itemId) {
                existingItemImageById.set(itemId, hasImg);
                existingItemsById.set(itemId, {
                  sku: typeof row?.sku === 'string' ? row.sku : '',
                  itemName: typeof row?.item_name === 'string' ? row.item_name : '',
                  quantity: Number(row?.quantity ?? 0),
                  price: Number(row?.price ?? 0),
                  imageUrl: safeImg,
                  marketplaceItemId:
                    typeof row?.marketplace_item_id === 'string' && row.marketplace_item_id.trim()
                      ? row.marketplace_item_id.trim()
                      : null,
                  marketplaceVariantId:
                    typeof row?.marketplace_variant_id === 'string' && row.marketplace_variant_id.trim()
                      ? row.marketplace_variant_id.trim()
                      : null,
                });
              }
              if (!hasImg) {
                missingCnt++;
                if (skuKey) {
                  existingItemMissingSkus.add(skuKey);
                }
              }
            }
            existingMissingItemImagesCount = missingCnt;
            loadedPerItem = true;
          }
        } catch (_) {
          // Fallback below for mock statements without .all()
        }
        if (!loadedPerItem) {
          try {
            const cntStmt = db
              .prepare(
                "SELECT COUNT(*) as cnt, SUM(CASE WHEN image_url IS NULL OR TRIM(image_url) = '' THEN 1 ELSE 0 END) as missing_img_cnt FROM order_items WHERE order_id = ?"
              )
              .bind(existingOrder.id);
            if (typeof (cntStmt as any)?.first === 'function') {
              const cntRow = await (cntStmt as any).first();
              if (cntRow && Number.isFinite(Number(cntRow.cnt))) {
                existingItemsCount = Number(cntRow.cnt);
                if (
                  cntRow.missing_img_cnt !== undefined &&
                  cntRow.missing_img_cnt !== null &&
                  Number.isFinite(Number(cntRow.missing_img_cnt))
                ) {
                  existingMissingItemImagesCount = Number(cntRow.missing_img_cnt);
                }
              }
            }
          } catch (_) {
            // Safe fallback for mock statements in unit tests
          }
        }
      }
      const resolvedItems = Array.isArray(parsed.items)
        ? parsed.items.map((item) => ({
            ...item,
            imageUrl: sanitizeSellerHttpsImageUrl(item.imageUrl) ?? undefined,
            marketplaceItemId: sanitizeExactMarketplaceId(
              item.marketplaceItemId ?? item.externalItemId
            ),
            marketplaceVariantId: sanitizeExactMarketplaceId(
              item.marketplaceVariantId ?? item.externalVariantId
            ),
          }))
        : [];
      const skusNeedingImages = Array.from(
        new Set(
          resolvedItems
            .filter((item) => {
              if (item.imageUrl || typeof item.sku !== 'string') return false;
              const trimmedSku = item.sku.trim();
              return trimmedSku.length > 0 && trimmedSku.toUpperCase() !== 'TIKTOK_SKU';
            })
            .map((item) => item.sku.trim())
        )
      ).slice(0, 25);
      if (skusNeedingImages.length > 0 && parsed.shopId && parsed.channel) {
        try {
          const skuPlaceholders = skusNeedingImages.map(() => '?').join(', ');
          const skuImgStmt = db
            .prepare(
              `SELECT oi.sku, oi.image_url FROM order_items oi INNER JOIN orders o ON o.id = oi.order_id WHERE o.shop_id = ? AND o.channel = ? AND oi.sku IN (${skuPlaceholders}) AND oi.image_url IS NOT NULL AND TRIM(oi.image_url) != '' ORDER BY oi.created_at DESC LIMIT 50`
            )
            .bind(parsed.shopId, parsed.channel, ...skusNeedingImages);
          if (typeof (skuImgStmt as any)?.all === 'function') {
            const skuImgRes = await (skuImgStmt as any).all();
            const rows = Array.isArray(skuImgRes?.results) ? skuImgRes.results : [];
            const skuImageMap = new Map<string, string>();
            for (const row of rows) {
              const skuKey = typeof row?.sku === 'string' ? row.sku.trim() : '';
              const safeUrl = sanitizeSellerHttpsImageUrl(row?.image_url);
              if (skuKey && safeUrl && !skuImageMap.has(skuKey)) {
                skuImageMap.set(skuKey, safeUrl);
              }
            }
            for (const item of resolvedItems) {
              if (!item.imageUrl && typeof item.sku === 'string') {
                const fallbackUrl = skuImageMap.get(item.sku.trim());
                if (fallbackUrl) {
                  item.imageUrl = fallbackUrl;
                }
              }
            }
          }
        } catch (_) {
          // Safe fallback for mock statements in unit tests
        }
      }
      const incomingItemImagesCount = resolvedItems.filter((item) => Boolean(item.imageUrl)).length;
      let upgradesItemImagesExplicit: boolean | undefined;
      if (existingOrder?.id && loadedPerItem && resolvedItems.length > 0) {
        let foundUpgrade = false;
        for (let i = 0; i < resolvedItems.length; i++) {
          const item = resolvedItems[i];
          if (!item.imageUrl) continue;
          const itemId = `item_${parsed.orderSn}_${i}`;
          if (existingItemImageById.has(itemId)) {
            if (!existingItemImageById.get(itemId)) {
              foundUpgrade = true;
              break;
            }
          } else {
            const skuKey = typeof item.sku === 'string' ? item.sku.trim() : '';
            if (i >= existingItemImageById.size || (skuKey && existingItemMissingSkus.has(skuKey))) {
              foundUpgrade = true;
              break;
            }
          }
        }
        upgradesItemImagesExplicit = foundUpgrade;
      }
      let existingItemsDiffer = false;
      const itemsToPersist: Array<{ index: number; item: (typeof resolvedItems)[number] }> = [];
      if (existingOrder?.id && loadedPerItem && resolvedItems.length > 0) {
        if (existingItemsById.size !== resolvedItems.length) {
          existingItemsDiffer = true;
        }
        for (let i = 0; i < resolvedItems.length; i++) {
          const item = resolvedItems[i];
          const itemId = `item_${parsed.orderSn}_${i}`;
          const prev = existingItemsById.get(itemId);
          if (!prev) {
            existingItemsDiffer = true;
            itemsToPersist.push({ index: i, item });
            continue;
          }
          const nextImg = item.imageUrl ? String(item.imageUrl).trim() : null;
          const nextMktItemId = item.marketplaceItemId ? String(item.marketplaceItemId).trim() : null;
          const nextMktVarId = item.marketplaceVariantId ? String(item.marketplaceVariantId).trim() : null;
          const sameCore =
            prev.sku === String(item.sku ?? '') &&
            prev.itemName === String(item.itemName ?? '') &&
            prev.quantity === Number(item.quantity ?? 0) &&
            prev.price === Number(item.price ?? 0);
          const upgradesImg = Boolean(nextImg && nextImg !== (prev.imageUrl ?? ''));
          const upgradesMktIds =
            hasItemIdentityCols &&
            ((Boolean(nextMktItemId && nextMktItemId !== (prev.marketplaceItemId ?? ''))) ||
              Boolean(nextMktVarId && nextMktVarId !== (prev.marketplaceVariantId ?? '')));
          if (!sameCore || upgradesImg || upgradesMktIds) {
            existingItemsDiffer = true;
            itemsToPersist.push({ index: i, item });
          }
        }
      } else {
        for (let i = 0; i < resolvedItems.length; i++) {
          itemsToPersist.push({ index: i, item: resolvedItems[i] });
        }
      }
      const existingCreatedAtMs =
        existingOrder && Number.isFinite(Number(existingOrder.created_at)) && Number(existingOrder.created_at) > 0
          ? Math.trunc(Number(existingOrder.created_at))
          : UNVERIFIED_ORDER_CREATED_AT_MS;
      const allowBackfillUnverifiedCreatedAt =
        Boolean(existingOrder) && existingCreatedAtMs <= 0 && parsedProviderCreatedAtMs !== null;
      const shouldRepairAuthoritativeCreatedAt =
        Boolean(options?.repairAuthoritativeCreatedAt) &&
        Boolean(existingOrder) &&
        parsedProviderCreatedAtMs !== null &&
        existingCreatedAtMs !== parsedProviderCreatedAtMs;
      const effectiveCreatedAtMs =
        shouldRepairAuthoritativeCreatedAt && parsedProviderCreatedAtMs !== null
          ? parsedProviderCreatedAtMs
          : existingCreatedAtMs > 0
            ? existingCreatedAtMs
            : insertCreatedAtMs;
      const sourceCreatedAtStatus = resolveOrderSourceCreatedAtStatus(effectiveCreatedAtMs);

      const evaluated: EvaluatedOrderEvent = await this.eventCursorService.evaluateEvent(db, {
        channel: parsed.channel,
        shopId: parsed.shopId,
        orderSn: parsed.orderSn,
        incomingStatus: parsed.status,
        rawEventTimestamp: parsed.providerEventTimestamp,
        rawPayloadString,
        existingOrderStatus: existingOrder?.status ?? null,
        existingTotalAmount: existingOrder?.total_amount ?? null,
        existingTracking: existingOrder?.tracking_number ?? null,
        existingPackageNumber: existingOrder?.package_number ?? null,
        existingCarrier: sanitizeSellerCarrierName(existingOrder?.shipping_carrier) ?? null,
        existingPaymentMethod: existingOrder?.payment_method ?? null,
        existingPaymentMethodRaw: existingOrder?.payment_method_raw ?? null,
        existingPaymentStatus: existingOrder?.payment_status ?? null,
        existingItemsCount,
        existingMissingItemImagesCount,
        incomingTotalAmount: parsed.totalAmount,
        incomingTracking: incomingTrackingNumber,
        incomingPackageNumber,
        incomingCarrier,
        incomingPaymentMethod,
        incomingPaymentMethodRaw,
        incomingPaymentStatus,
        incomingItemsCount: resolvedItems.length,
        incomingItemImagesCount,
        upgradesItemImagesExplicit,
        existingItemsDiffer,
        metadataPersistenceEnabled: schemaCols.hasAllMetadataColumns,
        skipIfUnchanged: options?.skipIfUnchanged,
        ingestSource,
      });

      if (!evaluated.shouldApply) {
        let repairedDuplicateCreatedAt = false;
        if (shouldRepairAuthoritativeCreatedAt && existingOrder?.id && parsedProviderCreatedAtMs !== null) {
          try {
            const normalizedChannel = String(parsed.channel).trim().toLowerCase();
            const repairStmt = db
              .prepare('UPDATE orders SET created_at = ? WHERE id = ? AND shop_id = ? AND LOWER(TRIM(channel)) = ?')
              .bind(parsedProviderCreatedAtMs, existingOrder.id, String(parsed.shopId).trim(), normalizedChannel);
            if (typeof (repairStmt as any)?.run === 'function') {
              const runRes = await (repairStmt as any).run();
              const rawChanges = (runRes as any)?.meta?.changes ?? (runRes as any)?.changes;
              if (rawChanges === undefined || Number(rawChanges) > 0) {
                invalidateOrderReadCache(db as unknown as object, parsed.shopId);
                repairedDuplicateCreatedAt = true;
              }
            }
          } catch (_) {
            // Best-effort repair guard when mock statement lacks .run()
          }
        }
        if (
          schemaCols.hasShipByDate &&
          incomingShipByDateMs !== null &&
          existingOrder?.id &&
          evaluated.decision === 'ACK_DUPLICATE' &&
          (existingOrder.ship_by_date == null || Number(existingOrder.ship_by_date) !== incomingShipByDateMs)
        ) {
          try {
            const normalizedChannel = String(parsed.channel).trim().toLowerCase();
            const deadlineStmt = db
              .prepare('UPDATE orders SET ship_by_date = ? WHERE id = ? AND shop_id = ? AND LOWER(TRIM(channel)) = ?')
              .bind(incomingShipByDateMs, existingOrder.id, String(parsed.shopId).trim(), normalizedChannel);
            if (typeof (deadlineStmt as any)?.run === 'function') {
              const runRes = await (deadlineStmt as any).run();
              const rawChanges = (runRes as any)?.meta?.changes ?? (runRes as any)?.changes;
              if (rawChanges === undefined || Number(rawChanges) > 0) {
                invalidateOrderReadCache(db as unknown as object, parsed.shopId);
              }
            }
          } catch (_) {
            // Best-effort backfill guard when mock statement lacks .run()
          }
        }
        const shouldSuppressSkipLedger =
          ingestSource !== 'external_webhook' &&
          options?.skipIfUnchanged === true &&
          evaluated.decision === 'ACK_DUPLICATE' &&
          !evaluated.conflictFlagged;

        if (!shouldSuppressSkipLedger) {
          await this.eventCursorService.recordSkippedEvent(db, {
            channel: parsed.channel,
            shopId: parsed.shopId,
            orderSn: parsed.orderSn,
            evaluated,
          });
        }
        const isStaleOrRegression =
          evaluated.decision === 'ACK_SKIPPED_STALE' ||
          evaluated.decision === 'ACK_SKIPPED_REGRESSION' ||
          evaluated.decision === 'ACK_MISSING_TS_SKIPPED';
        const resolvedExistingCreatedAt = repairedDuplicateCreatedAt
          ? parsedProviderCreatedAtMs!
          : existingCreatedAtMs;
        return {
          success: true,
          acknowledged: true,
          action: evaluated.decision,
          skippedStale: isStaleOrRegression,
          skippedUnchanged: evaluated.decision === 'ACK_DUPLICATE',
          conflictFlagged: evaluated.conflictFlagged,
          r2PayloadKey: existingOrder?.r2_payload_key || '',
          orderSn: parsed.orderSn,
          status: existingOrder?.status || evaluated.existingCursor?.last_status || evaluated.normalizedStatus,
          insertedItemsCount: 0,
          cursorEventTs: evaluated.existingCursor?.last_event_ts ?? null,
          eventVersion: evaluated.existingCursor?.event_version,
          createdAtMs: resolvedExistingCreatedAt,
          sourceCreatedAtStatus: resolveOrderSourceCreatedAtStatus(resolvedExistingCreatedAt),
        };
      }

      const attemptNow = Date.now();
      const r2Key = this.buildR2Key(
        parsed.channel,
        parsed.orderSn,
        attemptNow,
        crypto.randomUUID().slice(0, 8)
      );

      // Preserve legacy R28/cron mock-DB compatibility when SQLite reads are absent
      if (!evaluated.hasRealSql && options?.skipIfUnchanged && existingOrder) {
        const incomingTotal = hasExplicitTotal ? parsed.totalAmount! : (existingOrder.total_amount ?? 0);
        const incomingTracking = incomingTrackingNumber ?? existingOrder.tracking_number ?? null;
        const incomingCarrier = parsed.shippingCarrier ?? existingOrder.shipping_carrier ?? null;
        if (
          existingOrder.status === evaluated.normalizedStatus &&
          (existingOrder.total_amount ?? 0) === incomingTotal &&
          (existingOrder.tracking_number ?? null) === incomingTracking &&
          (existingOrder.shipping_carrier ?? null) === incomingCarrier
        ) {
          return {
            success: true,
            acknowledged: true,
            action: 'ACK_DUPLICATE',
            r2PayloadKey: existingOrder.r2_payload_key || r2Key,
            orderSn: parsed.orderSn,
            status: evaluated.normalizedStatus,
            insertedItemsCount: 0,
            skippedUnchanged: true,
            createdAtMs:
              allowBackfillUnverifiedCreatedAt && parsedProviderCreatedAtMs !== null
                ? parsedProviderCreatedAtMs
                : existingCreatedAtMs,
            sourceCreatedAtStatus: resolveOrderSourceCreatedAtStatus(
              allowBackfillUnverifiedCreatedAt && parsedProviderCreatedAtMs !== null
                ? parsedProviderCreatedAtMs
                : existingCreatedAtMs
            ),
          };
        }
      }

      // 2. Offload raw JSON payload to Cloudflare R2 (rolled back via delete if concurrent CAS loses)
      await bucket.put(r2Key, rawPayloadString, {
        httpMetadata: {
          contentType: 'application/json',
        },
        customMetadata: {
          channel: parsed.channel,
          shopId: parsed.shopId,
          orderSn: parsed.orderSn,
          ingestedAt: new Date(attemptNow).toISOString(),
          sourceCreatedAtStatus,
          ...(parsedProviderCreatedAtMs !== null
            ? { providerCreatedAtIso: new Date(parsedProviderCreatedAtMs).toISOString() }
            : {}),
        },
      });

      // 3. Prepare atomic batch for D1
      const orderId = existingOrder?.id || `ord_${parsed.channel}_${parsed.orderSn}`;
      const warehouseStatus = parsed.warehouseStatus || 'CHO_XAC_NHAN';
      const totalAmount = hasExplicitTotal ? parsed.totalAmount! : (existingOrder?.total_amount ?? 0);
      const currency = parsed.currency || 'VND';
      const cursorChannel = String(parsed.channel).trim().toLowerCase();
      const cursorShopId = String(parsed.shopId).trim();

      const insertColumns = [
        'id',
        'shop_id',
        'order_sn',
        'channel',
        'status',
        'warehouse_status',
        'total_amount',
        'currency',
        'buyer_name',
        'buyer_phone',
        'tracking_number',
        'shipping_carrier',
        'r2_payload_key',
        'created_at',
        'updated_at',
      ];
      const orderBinds: unknown[] = [
        orderId,
        parsed.shopId,
        parsed.orderSn,
        parsed.channel,
        evaluated.normalizedStatus,
        warehouseStatus,
        totalAmount,
        currency,
        parsed.buyerName ?? null,
        parsed.buyerPhone ?? null,
        incomingTrackingNumber,
        incomingCarrier,
        r2Key,
        insertCreatedAtMs,
        attemptNow,
      ];
      const extraConflictUpdates: string[] = [];

      if (schemaCols.hasPackageNumber) {
        insertColumns.push('package_number');
        orderBinds.push(incomingPackageNumber);
        extraConflictUpdates.push('package_number = COALESCE(excluded.package_number, orders.package_number)');
      }
      if (schemaCols.hasPaymentMethod) {
        insertColumns.push('payment_method');
        orderBinds.push(incomingPaymentMethod);
        extraConflictUpdates.push(
          "payment_method = CASE WHEN excluded.payment_method IS NOT NULL AND TRIM(excluded.payment_method) != '' THEN excluded.payment_method ELSE orders.payment_method END"
        );
      }
      if (schemaCols.hasPaymentMethodRaw) {
        insertColumns.push('payment_method_raw');
        orderBinds.push(incomingPaymentMethodRaw);
        extraConflictUpdates.push(
          "payment_method_raw = CASE WHEN excluded.payment_method_raw IS NOT NULL AND TRIM(excluded.payment_method_raw) != '' THEN excluded.payment_method_raw ELSE orders.payment_method_raw END"
        );
      }
      if (schemaCols.hasPaymentStatus) {
        insertColumns.push('payment_status');
        orderBinds.push(incomingPaymentStatus);
        extraConflictUpdates.push(
          "payment_status = CASE WHEN excluded.payment_status IS NOT NULL AND (orders.payment_status IS NULL OR orders.payment_status = 'UNKNOWN' OR excluded.payment_status != 'UNKNOWN') THEN excluded.payment_status ELSE orders.payment_status END"
        );
      }
      if (schemaCols.hasShipByDate) {
        insertColumns.push('ship_by_date');
        orderBinds.push(incomingShipByDateMs);
        extraConflictUpdates.push(
          'ship_by_date = COALESCE(excluded.ship_by_date, orders.ship_by_date)'
        );
      }

      const placeholders = insertColumns.map(() => '?').join(', ');
      const extraConflictSql =
        extraConflictUpdates.length > 0 ? `\n        ${extraConflictUpdates.join(',\n        ')},` : '';

      const valuesOrSelectSql = evaluated.hasRealSql
        ? `SELECT ${placeholders}
      WHERE changes() > 0
        AND EXISTS (
          SELECT 1 FROM order_event_cursors c
          WHERE c.channel = ? AND c.shop_id = ? AND c.order_sn = ?
            AND c.last_event_ts = ? AND c.last_event_hash = ?
        )`
        : `VALUES (${placeholders})`;

      if (evaluated.hasRealSql) {
        orderBinds.push(
          cursorChannel,
          cursorShopId,
          parsed.orderSn,
          evaluated.effectiveEventTs,
          evaluated.payloadHash
        );
      }
      orderBinds.push(hasExplicitTotal ? 1 : 0);
      orderBinds.push(shouldRepairAuthoritativeCreatedAt ? 1 : 0);

      const orderUpsertQuery = `
      INSERT INTO orders (
        ${insertColumns.join(', ')}
      )
      ${valuesOrSelectSql}
      ON CONFLICT(order_sn) DO UPDATE SET
        status = excluded.status,
        warehouse_status = CASE
          WHEN orders.warehouse_status IN ('CHO_IN_DON', 'CHO_DONG_GOI', 'CHO_GIAO_HANG', 'DA_GIAO_HANG', 'KHIEU_NAI')
               AND excluded.warehouse_status = 'CHO_XAC_NHAN'
          THEN orders.warehouse_status
          ELSE excluded.warehouse_status
        END,
        total_amount = CASE WHEN ? = 1 THEN excluded.total_amount ELSE orders.total_amount END,
        buyer_name = COALESCE(excluded.buyer_name, orders.buyer_name),
        buyer_phone = COALESCE(excluded.buyer_phone, orders.buyer_phone),
        tracking_number = CASE
          WHEN excluded.tracking_number IS NOT NULL AND TRIM(excluded.tracking_number) != ''
               AND UPPER(TRIM(excluded.tracking_number)) NOT LIKE 'OFG%'
          THEN excluded.tracking_number
          WHEN UPPER(TRIM(COALESCE(orders.tracking_number, ''))) LIKE 'OFG%'
          THEN NULL
          ELSE orders.tracking_number
        END,
        shipping_carrier = COALESCE(NULLIF(TRIM(excluded.shipping_carrier), ''), NULLIF(TRIM(orders.shipping_carrier), '')),${extraConflictSql}
        r2_payload_key = excluded.r2_payload_key,
        created_at = CASE
          WHEN ? = 1 AND excluded.created_at > 0 THEN excluded.created_at
          WHEN orders.created_at > 0 THEN orders.created_at
          WHEN excluded.created_at > 0 THEN excluded.created_at
          ELSE orders.created_at
        END,
        updated_at = excluded.updated_at
      WHERE orders.shop_id = excluded.shop_id AND orders.channel = excluded.channel;
    `;

      const statements: Array<D1PreparedStatement> = [];
      let applyTuple: { readonly cursorCasStmt: D1PreparedStatement; readonly ledgerStmt: D1PreparedStatement } | null = null;
      if (evaluated.hasRealSql) {
        applyTuple = this.eventCursorService.buildApplyStatements(db, {
          channel: parsed.channel,
          shopId: parsed.shopId,
          orderSn: parsed.orderSn,
          evaluated,
          nowMs: attemptNow,
        });
        statements.push(applyTuple.cursorCasStmt);
      }

      statements.push(db.prepare(orderUpsertQuery).bind(...orderBinds));

      if (itemsToPersist.length > 0) {
        if (evaluated.hasRealSql) {
          const itemInsertQuery = hasItemIdentityCols
            ? `
            INSERT INTO order_items (
              id, order_id, order_sn, sku, item_name, quantity, price, image_url, created_at, marketplace_item_id, marketplace_variant_id
            )
            SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
            WHERE changes() > 0
              AND EXISTS (
                SELECT 1 FROM order_event_cursors c
                WHERE c.channel = ? AND c.shop_id = ? AND c.order_sn = ?
                  AND c.last_event_ts = ? AND c.last_event_hash = ?
              )
            ON CONFLICT(id) DO UPDATE SET
              order_id = excluded.order_id,
              order_sn = excluded.order_sn,
              sku = excluded.sku,
              item_name = excluded.item_name,
              quantity = excluded.quantity,
              price = excluded.price,
              image_url = COALESCE(NULLIF(TRIM(excluded.image_url), ''), order_items.image_url),
              marketplace_item_id = COALESCE(NULLIF(TRIM(excluded.marketplace_item_id), ''), order_items.marketplace_item_id),
              marketplace_variant_id = COALESCE(NULLIF(TRIM(excluded.marketplace_variant_id), ''), order_items.marketplace_variant_id);
          `
            : `
            INSERT INTO order_items (
              id, order_id, order_sn, sku, item_name, quantity, price, image_url, created_at
            )
            SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
            WHERE changes() > 0
              AND EXISTS (
                SELECT 1 FROM order_event_cursors c
                WHERE c.channel = ? AND c.shop_id = ? AND c.order_sn = ?
                  AND c.last_event_ts = ? AND c.last_event_hash = ?
              )
            ON CONFLICT(id) DO UPDATE SET
              order_id = excluded.order_id,
              order_sn = excluded.order_sn,
              sku = excluded.sku,
              item_name = excluded.item_name,
              quantity = excluded.quantity,
              price = excluded.price,
              image_url = COALESCE(NULLIF(TRIM(excluded.image_url), ''), order_items.image_url);
          `;
          for (const { index: i, item } of itemsToPersist) {
            const itemId = `item_${parsed.orderSn}_${i}`;
            const itemBinds: unknown[] = [
              itemId,
              orderId,
              parsed.orderSn,
              item.sku,
              item.itemName,
              item.quantity,
              item.price,
              item.imageUrl ?? null,
              attemptNow,
            ];
            if (hasItemIdentityCols) {
              itemBinds.push(
                item.marketplaceItemId ?? null,
                item.marketplaceVariantId ?? null
              );
            }
            itemBinds.push(
              cursorChannel,
              cursorShopId,
              parsed.orderSn,
              evaluated.effectiveEventTs,
              evaluated.payloadHash
            );
            statements.push(db.prepare(itemInsertQuery).bind(...itemBinds));
          }
        } else {
          const itemInsertQuery = hasItemIdentityCols
            ? `
            INSERT OR REPLACE INTO order_items (
              id, order_id, order_sn, sku, item_name, quantity, price, image_url, created_at, marketplace_item_id, marketplace_variant_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
          `
            : `
            INSERT OR REPLACE INTO order_items (
              id, order_id, order_sn, sku, item_name, quantity, price, image_url, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);
          `;
          for (const { index: i, item } of itemsToPersist) {
            const itemId = `item_${parsed.orderSn}_${i}`;
            const itemBinds: unknown[] = [
              itemId,
              orderId,
              parsed.orderSn,
              item.sku,
              item.itemName,
              item.quantity,
              item.price,
              item.imageUrl ?? null,
              attemptNow,
            ];
            if (hasItemIdentityCols) {
              itemBinds.push(item.marketplaceItemId ?? null, item.marketplaceVariantId ?? null);
            }
            statements.push(db.prepare(itemInsertQuery).bind(...itemBinds));
          }
        }
      }

      if (applyTuple) {
        statements.push(applyTuple.ledgerStmt);
      }

      const batchResults = await db.batch(statements);

      if (evaluated.hasRealSql) {
        const cursorChanges = (batchResults?.[0] as { meta?: { changes?: number } } | undefined)?.meta?.changes;
        if (typeof cursorChanges === 'number' && cursorChanges === 0) {
          // Concurrent race lost to another writer: clean up speculative R2 object and retry evaluation
          if (typeof (bucket as any).delete === 'function') {
            try {
              await (bucket as any).delete(r2Key);
            } catch {
              // Best effort cleanup
            }
          }
          continue;
        }
      }

      invalidateOrderReadCache(db as unknown as object, parsed.shopId);

      return {
        success: true,
        acknowledged: true,
        action: evaluated.decision,
        skippedStale: false,
        r2PayloadKey: r2Key,
        orderSn: parsed.orderSn,
        status: evaluated.normalizedStatus,
        insertedItemsCount: parsed.items?.length ?? 0,
        skippedUnchanged: false,
        cursorEventTs: evaluated.effectiveEventTs,
        eventVersion: evaluated.nextVersion,
        createdAtMs: effectiveCreatedAtMs,
        sourceCreatedAtStatus,
      };
    }

    // Defensive fallback if max concurrent CAS retries exhausted
    await this.eventCursorService.recordSkippedEvent(db, {
      channel: parsed.channel,
      shopId: parsed.shopId,
      orderSn: parsed.orderSn,
      evaluated: await this.eventCursorService.evaluateEvent(db, {
        channel: parsed.channel,
        shopId: parsed.shopId,
        orderSn: parsed.orderSn,
        incomingStatus: parsed.status,
        rawEventTimestamp: parsed.providerEventTimestamp,
        rawPayloadString,
        ingestSource,
      }),
      overrideOutcome: 'ACK_SKIPPED_CONCURRENT_RACE',
    });

    return {
      success: true,
      acknowledged: true,
      action: 'ACK_SKIPPED_CONCURRENT_RACE',
      skippedStale: true,
      skippedUnchanged: false,
      r2PayloadKey: latestExistingOrder?.r2_payload_key || '',
      orderSn: parsed.orderSn,
      status: latestExistingOrder?.status || parsed.status,
      insertedItemsCount: 0,
    };
  }
}
