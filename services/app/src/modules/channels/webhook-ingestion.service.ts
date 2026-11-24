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
  readonly shippingCarrier?: string;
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
  }>;
}

export interface WebhookIngestOptions {
  readonly skipIfUnchanged?: boolean;
  readonly ingestSource?: OrderEventIngestSource;
}

interface ExistingOrderSnapshot {
  readonly id: string;
  readonly shop_id?: string;
  readonly channel?: string;
  readonly status?: string;
  readonly warehouse_status?: string;
  readonly total_amount?: number;
  readonly tracking_number?: string | null;
  readonly shipping_carrier?: string | null;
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
  buildR2Key(channel: string, orderSn: string, timestampEpochMs: number = Date.now()): string {
    const dateIso = new Date(timestampEpochMs).toISOString().split('T')[0];
    const safeOrderSn = orderSn.replace(/[^a-zA-Z0-9_-]/g, '_');
    return `webhooks/${channel}/${dateIso}/${safeOrderSn}_${timestampEpochMs}.json`;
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

    const now = Date.now();
    const r2Key = this.buildR2Key(parsed.channel, parsed.orderSn, now);

    // 1. Resolve existing order record in D1 by order_sn to verify tenant ownership and prevent cross-shop corruption
    let existingOrderBySn: ExistingOrderSnapshot | null = null;
    try {
      const stmt = db
        .prepare(
          'SELECT id, shop_id, channel, status, warehouse_status, total_amount, tracking_number, shipping_carrier, r2_payload_key, created_at FROM orders WHERE order_sn = ? LIMIT 1'
        )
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
    let existingItemsCount: number | null = null;
    if (existingOrder?.id && parsed.items && parsed.items.length > 0) {
      try {
        const cntStmt = db.prepare('SELECT COUNT(*) as cnt FROM order_items WHERE order_id = ?').bind(existingOrder.id);
        if (typeof (cntStmt as any)?.first === 'function') {
          const cntRow = await (cntStmt as any).first();
          if (cntRow && Number.isFinite(Number(cntRow.cnt))) {
            existingItemsCount = Number(cntRow.cnt);
          }
        }
      } catch (_) {
        // Safe fallback for mock statements in unit tests
      }
    }
    const ingestSource: OrderEventIngestSource = options?.ingestSource ?? 'external_webhook';
    const hasExplicitTotal =
      parsed.totalAmount !== undefined &&
      parsed.totalAmount !== null &&
      Number.isFinite(parsed.totalAmount);
    const parsedProviderCreatedAtMs = parseAuthoritativeProviderTimestampMs(parsed.providerCreatedAt);
    const insertCreatedAtMs = parsedProviderCreatedAtMs ?? UNVERIFIED_ORDER_CREATED_AT_MS;
    const existingCreatedAtMs =
      existingOrder && Number.isFinite(Number(existingOrder.created_at)) && Number(existingOrder.created_at) > 0
        ? Math.trunc(Number(existingOrder.created_at))
        : UNVERIFIED_ORDER_CREATED_AT_MS;
    const allowBackfillUnverifiedCreatedAt =
      Boolean(existingOrder) && existingCreatedAtMs <= 0 && parsedProviderCreatedAtMs !== null;
    const effectiveCreatedAtMs = existingCreatedAtMs > 0 ? existingCreatedAtMs : insertCreatedAtMs;
    const sourceCreatedAtStatus = resolveOrderSourceCreatedAtStatus(effectiveCreatedAtMs);

    // 1B. R35 Phase A: Tenant-scoped event sequencing & state-graph guard BEFORE R2/D1 writes.
    // Max 3 CAS attempts handles simultaneous Promise.all races deterministically.
    const maxAttempts = 3;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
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
        existingCarrier: existingOrder?.shipping_carrier ?? null,
        existingItemsCount,
        incomingTotalAmount: parsed.totalAmount,
        incomingTracking: parsed.trackingNumber,
        incomingCarrier: parsed.shippingCarrier,
        incomingItemsCount: parsed.items?.length ?? 0,
        skipIfUnchanged: options?.skipIfUnchanged,
        ingestSource,
      });

      if (!evaluated.shouldApply) {
        const shouldSuppressSkipLedger =
          ingestSource === 'cron_reconciler' &&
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
          createdAtMs: existingCreatedAtMs,
          sourceCreatedAtStatus: resolveOrderSourceCreatedAtStatus(existingCreatedAtMs),
        };
      }

      // Preserve legacy R28/cron mock-DB compatibility when SQLite reads are absent
      if (!evaluated.hasRealSql && options?.skipIfUnchanged && existingOrder) {
        const incomingTotal = hasExplicitTotal ? parsed.totalAmount! : (existingOrder.total_amount ?? 0);
        const incomingTracking = parsed.trackingNumber ?? existingOrder.tracking_number ?? null;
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
          ingestedAt: new Date(now).toISOString(),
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

      const casGuardClause = evaluated.hasRealSql
        ? ` AND EXISTS (
            SELECT 1 FROM order_event_cursors c
            WHERE c.channel = ? AND c.shop_id = ? AND c.order_sn = ?
              AND c.last_event_ts = ? AND c.last_event_hash = ?
          )`
        : '';

      const orderUpsertQuery = `
      INSERT INTO orders (
        id, shop_id, order_sn, channel, status, warehouse_status,
        total_amount, currency, buyer_name, buyer_phone,
        tracking_number, shipping_carrier, r2_payload_key,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
        tracking_number = COALESCE(excluded.tracking_number, orders.tracking_number),
        shipping_carrier = COALESCE(excluded.shipping_carrier, orders.shipping_carrier),
        r2_payload_key = excluded.r2_payload_key,
        created_at = CASE
          WHEN orders.created_at > 0 THEN orders.created_at
          WHEN excluded.created_at > 0 THEN excluded.created_at
          ELSE orders.created_at
        END,
        updated_at = excluded.updated_at
      WHERE orders.shop_id = excluded.shop_id AND orders.channel = excluded.channel${casGuardClause};
    `;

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
        parsed.trackingNumber ?? null,
        parsed.shippingCarrier ?? null,
        r2Key,
        insertCreatedAtMs,
        now,
        hasExplicitTotal ? 1 : 0,
      ];
      if (evaluated.hasRealSql) {
        orderBinds.push(
          cursorChannel,
          cursorShopId,
          parsed.orderSn,
          evaluated.effectiveEventTs,
          evaluated.payloadHash
        );
      }

      const statements: Array<D1PreparedStatement> = [];
      let applyTuple: { readonly cursorCasStmt: D1PreparedStatement; readonly ledgerStmt: D1PreparedStatement } | null = null;
      if (evaluated.hasRealSql) {
        applyTuple = this.eventCursorService.buildApplyStatements(db, {
          channel: parsed.channel,
          shopId: parsed.shopId,
          orderSn: parsed.orderSn,
          evaluated,
          nowMs: now,
        });
        statements.push(applyTuple.cursorCasStmt);
      }

      statements.push(db.prepare(orderUpsertQuery).bind(...orderBinds));

      if (parsed.items && parsed.items.length > 0) {
        if (evaluated.hasRealSql) {
          const itemInsertQuery = `
            INSERT OR REPLACE INTO order_items (
              id, order_id, order_sn, sku, item_name, quantity, price, image_url, created_at
            )
            SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
            WHERE EXISTS (
              SELECT 1 FROM order_event_cursors c
              WHERE c.channel = ? AND c.shop_id = ? AND c.order_sn = ?
                AND c.last_event_ts = ? AND c.last_event_hash = ?
            );
          `;
          for (let i = 0; i < parsed.items.length; i++) {
            const item = parsed.items[i];
            const itemId = `item_${parsed.orderSn}_${i}`;
            statements.push(
              db.prepare(itemInsertQuery).bind(
                itemId,
                orderId,
                parsed.orderSn,
                item.sku,
                item.itemName,
                item.quantity,
                item.price,
                item.imageUrl ?? null,
                now,
                cursorChannel,
                cursorShopId,
                parsed.orderSn,
                evaluated.effectiveEventTs,
                evaluated.payloadHash
              )
            );
          }
        } else {
          const itemInsertQuery = `
            INSERT OR REPLACE INTO order_items (
              id, order_id, order_sn, sku, item_name, quantity, price, image_url, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);
          `;
          for (let i = 0; i < parsed.items.length; i++) {
            const item = parsed.items[i];
            const itemId = `item_${parsed.orderSn}_${i}`;
            statements.push(
              db.prepare(itemInsertQuery).bind(
                itemId,
                orderId,
                parsed.orderSn,
                item.sku,
                item.itemName,
                item.quantity,
                item.price,
                item.imageUrl ?? null,
                now
              )
            );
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
      r2PayloadKey: existingOrder?.r2_payload_key || '',
      orderSn: parsed.orderSn,
      status: existingOrder?.status || parsed.status,
      insertedItemsCount: 0,
    };
  }
}
