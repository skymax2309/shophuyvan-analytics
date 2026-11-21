/**
 * High-Throughput Webhook Ingestion Service (Rule 28 Free-Tier Architecture)
 * 1. Streams Raw Webhook JSON payload directly to Cloudflare R2 (r2://omihub/webhooks/...)
 * 2. Parses critical indexed metadata (order_sn, status, total_amount, tracking_number)
 * 3. Persists lean records into Cloudflare D1 using atomic batch transactions (db.batch)
 */

export interface IngestedWebhookResult {
  readonly success: boolean;
  readonly r2PayloadKey: string;
  readonly orderSn: string;
  readonly status: string;
  readonly insertedItemsCount: number;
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
   * Ingests a raw webhook event:
   * 1. Puts raw body into R2
   * 2. Writes order + items atomically into D1 via db.batch()
   */
  async ingestOrderWebhook(
    bucket: R2Bucket,
    db: D1Database,
    rawPayloadString: string,
    parsed: WebhookRawOrderInput
  ): Promise<IngestedWebhookResult> {
    const now = Date.now();
    const r2Key = this.buildR2Key(parsed.channel, parsed.orderSn, now);

    // 1. Offload raw JSON payload to Cloudflare R2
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

    // 2. Prepare atomic batch for D1
    // Resolve existing order ID if this order_sn was previously ingested to preserve FK integrity with order_items
    let existingOrder: { id: string } | null = null;
    try {
      const checkStmt = db.prepare('SELECT id FROM orders WHERE order_sn = ? LIMIT 1').bind(parsed.orderSn);
      if (typeof (checkStmt as any)?.first === 'function') {
        existingOrder = await (checkStmt as any).first();
      }
    } catch (_) {}
    const orderId = existingOrder?.id || `ord_${parsed.channel}_${parsed.orderSn}`;
    const warehouseStatus = parsed.warehouseStatus || 'CHO_XAC_NHAN';
    const totalAmount = parsed.totalAmount || 0;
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
        warehouse_status = excluded.warehouse_status,
        total_amount = excluded.total_amount,
        buyer_name = COALESCE(excluded.buyer_name, orders.buyer_name),
        buyer_phone = COALESCE(excluded.buyer_phone, orders.buyer_phone),
        tracking_number = COALESCE(excluded.tracking_number, orders.tracking_number),
        shipping_carrier = COALESCE(excluded.shipping_carrier, orders.shipping_carrier),
        r2_payload_key = excluded.r2_payload_key,
        updated_at = excluded.updated_at;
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
        now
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
    };
  }
}
