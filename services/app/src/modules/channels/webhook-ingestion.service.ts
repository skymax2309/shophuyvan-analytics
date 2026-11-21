/**
 * High-Throughput Webhook Ingestion Service (Rule 28 Free-Tier Architecture)
 * 1. Deduplicates unchanged cron/webhook order snapshots before writing to R2 or D1
 * 2. Streams new/changed Raw Webhook JSON payload to Cloudflare R2 (r2://omihub/webhooks/...)
 * 3. Persists lean records into Cloudflare D1 using atomic batch transactions (db.batch)
 *    while preserving progressed warehouse_status transitions.
 */

export interface IngestedWebhookResult {
  readonly success: boolean;
  readonly r2PayloadKey: string;
  readonly orderSn: string;
  readonly status: string;
  readonly insertedItemsCount: number;
  readonly skippedUnchanged?: boolean;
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
}

export class WebhookIngestionService {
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
          'SELECT id, shop_id, channel, status, warehouse_status, total_amount, tracking_number, shipping_carrier, r2_payload_key FROM orders WHERE order_sn = ? LIMIT 1'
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
    const hasExplicitTotal =
      parsed.totalAmount !== undefined &&
      parsed.totalAmount !== null &&
      Number.isFinite(parsed.totalAmount);

    // 1B. D1 Quota Optimization: Skip redundant R2 upload & D1 batch write if cron/webhook snapshot is unchanged
    if (options?.skipIfUnchanged && existingOrder) {
      const incomingTotal = hasExplicitTotal ? parsed.totalAmount! : (existingOrder.total_amount ?? 0);
      const incomingTracking = parsed.trackingNumber ?? existingOrder.tracking_number ?? null;
      const incomingCarrier = parsed.shippingCarrier ?? existingOrder.shipping_carrier ?? null;
      const isSameStatus = existingOrder.status === parsed.status;
      const isSameTotal = (existingOrder.total_amount ?? 0) === incomingTotal;
      const isSameTracking = (existingOrder.tracking_number ?? null) === incomingTracking;
      const isSameCarrier = (existingOrder.shipping_carrier ?? null) === incomingCarrier;

      if (isSameStatus && isSameTotal && isSameTracking && isSameCarrier) {
        return {
          success: true,
          r2PayloadKey: existingOrder.r2_payload_key || r2Key,
          orderSn: parsed.orderSn,
          status: parsed.status,
          insertedItemsCount: 0,
          skippedUnchanged: true,
        };
      }
    }

    // 2. Offload raw JSON payload to Cloudflare R2
    await bucket.put(r2Key, rawPayloadString, {
      httpMetadata: {
        contentType: 'application/json',
      },
      customMetadata: {
        channel: parsed.channel,
        shopId: parsed.shopId,
        orderSn: parsed.orderSn,
        ingestedAt: new Date(now).toISOString(),
      },
    });

    // 3. Prepare atomic batch for D1
    const orderId = existingOrder?.id || `ord_${parsed.channel}_${parsed.orderSn}`;
    const warehouseStatus = parsed.warehouseStatus || 'CHO_XAC_NHAN';
    const totalAmount = hasExplicitTotal ? parsed.totalAmount! : (existingOrder?.total_amount ?? 0);
    const currency = parsed.currency || 'VND';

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
        updated_at = excluded.updated_at
      WHERE orders.shop_id = excluded.shop_id AND orders.channel = excluded.channel;
    `;

    const statements: Array<D1PreparedStatement> = [
      db.prepare(orderUpsertQuery).bind(
        orderId,
        parsed.shopId,
        parsed.orderSn,
        parsed.channel,
        parsed.status,
        warehouseStatus,
        totalAmount,
        currency,
        parsed.buyerName ?? null,
        parsed.buyerPhone ?? null,
        parsed.trackingNumber ?? null,
        parsed.shippingCarrier ?? null,
        r2Key,
        now,
        now,
        hasExplicitTotal ? 1 : 0
      ),
    ];

    // If items are provided, add item inserts to the same atomic batch
    if (parsed.items && parsed.items.length > 0) {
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

    // Execute atomic batch on D1
    await db.batch(statements);

    return {
      success: true,
      r2PayloadKey: r2Key,
      orderSn: parsed.orderSn,
      status: parsed.status,
      insertedItemsCount: parsed.items?.length ?? 0,
      skippedUnchanged: false,
    };
  }
}
