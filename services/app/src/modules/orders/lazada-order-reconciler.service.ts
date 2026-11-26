/**
 * Lazada Order Reconciliation Service
 *
 * Scoped repair of corrupted / incomplete Lazada orders in D1:
 * - Fetches authoritative order data & line items via official LazOP endpoints:
 *   - `/order/get` (order status, prices, masked buyer info)
 *   - `/order/items/get` + fallback `/orders/items/get` (SKUs, prices, tracking, carrier, status)
 *   - `/logistic/order/trace` (real handover & delivery milestones)
 * - Enforces cross-shop ownership rejection (403) & bounded batch limits (<= 15 orders)
 * - Uses official monetary semantics (distinguishing verified 0 VND from missing price)
 * - Aggregates multi-item split/cancelled/returned statuses without fake `READY_TO_SHIP` or `LEX` defaults
 * - Blocks backward status regression while allowing forward & incomplete upgrades
 * - Strictly PRESERVES valid `created_at` (P0 #1) and progressed `warehouse_status`
 * - Executes atomic D1 `db.batch()` replacement of `order_items`, order update, and cursor sync,
 *   plus post-write readback verification & audit logging without customer PII leaks.
 */

import { randomUUID } from 'node:crypto';
import type { ChannelAuthContext } from '../../../../packages/contracts/channel-connector.contract.ts';
import {
  resolveLazadaItemUnitPrice,
  type LazadaOmsConnector,
  type LazadaOrderFullDetail,
  type LazadaOrderItemDetail,
  type LazadaTraceHandoverEvidence,
} from '../channels/lazada/lazada.connector.ts';
import { classifyStatusTransition, sha256Hex } from '../channels/order-event-cursor.service.ts';

const DB_BATCH_CHUNK = 25;
export const MAX_LAZADA_RECONCILE_BATCH = 15;

export interface ReconcileLazadaOrdersParams {
  readonly shopId: string;
  readonly authContext: ChannelAuthContext;
  readonly connector: LazadaOmsConnector;
  readonly dryRun?: boolean;
  readonly orderSns?: ReadonlyArray<string>;
  readonly operatorId?: string;
  readonly reason?: string;
  readonly nowMs?: number;
}

export interface ReconciledLazadaSample {
  readonly orderSn: string;
  readonly maskedOrderSn: string;
  readonly before: {
    readonly totalAmount: number;
    readonly status: string;
    readonly warehouseStatus: string;
    readonly itemsCount: number;
    readonly trackingNumber: string | null;
    readonly shippingCarrier: string | null;
  };
  readonly after: {
    readonly totalAmount: number;
    readonly status: string;
    readonly warehouseStatus: string;
    readonly itemsCount: number;
    readonly trackingNumber: string | null;
    readonly shippingCarrier: string | null;
    readonly maskedBuyerName: string | null;
  };
  readonly sourceTruthSummary: {
    readonly rawStatuses: ReadonlyArray<string>;
    readonly itemStatuses: ReadonlyArray<string>;
    readonly mixedItemStatuses: boolean;
    readonly priceVerified: boolean;
    readonly priceSource: string;
    readonly itemsEndpointUsed: string;
    readonly itemsFetchStatus: string;
    readonly traceFetchStatus: string;
    readonly traceHandoverEvidence: LazadaTraceHandoverEvidence;
    readonly traceEventsCount: number;
    readonly statusRegressionBlocked: boolean;
  };
  readonly items: ReadonlyArray<{
    readonly sku: string;
    readonly itemName: string;
    readonly quantity: number;
    readonly price: number;
    readonly status: string;
  }>;
  readonly verifiedAfterReadback?: boolean;
}

export interface LazadaOrderReconcileResult {
  readonly shopId: string;
  readonly channel: 'lazada';
  readonly dryRun: boolean;
  readonly requestedCount: number;
  readonly matchedCount: number;
  readonly repairedCount: number;
  readonly unchangedCount: number;
  readonly invariantCheckPassed: boolean;
  readonly auditLogId: string | null;
  readonly samples: ReadonlyArray<ReconciledLazadaSample>;
  readonly blockers: ReadonlyArray<{ readonly orderSn: string; readonly reason: string }>;
}

export class LazadaOrderReconcileError extends Error {
  readonly code: string;
  readonly httpStatus: 400 | 403 | 404 | 409 | 500;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    code: string,
    httpStatus: 400 | 403 | 404 | 409 | 500,
    message: string,
    details?: Readonly<Record<string, unknown>>
  ) {
    super(`${code}: ${message}`);
    this.name = 'LazadaOrderReconcileError';
    this.code = code;
    this.httpStatus = httpStatus;
    this.details = details;
  }
}

function maskOrderSn(sn: string): string {
  const s = String(sn || '').trim();
  if (s.length <= 6) return '***';
  if (s.length <= 10) return `${s.slice(0, 3)}***${s.slice(-3)}`;
  return `${s.slice(0, 4)}***${s.slice(-4)}`;
}

function maskBuyerName(name: string | null | undefined): string | null {
  const clean = String(name ?? '').trim();
  if (!clean) return null;
  if (clean.length <= 2) return `${clean[0]}*`;
  return `${clean[0]}***${clean[clean.length - 1]}`;
}

interface ExistingD1OrderRow {
  readonly id: string;
  readonly shop_id: string;
  readonly channel: string;
  readonly order_sn: string;
  readonly status: string;
  readonly warehouse_status: string;
  readonly total_amount: number;
  readonly buyer_name: string | null;
  readonly tracking_number: string | null;
  readonly shipping_carrier: string | null;
  readonly r2_payload_key: string | null;
  readonly created_at: number;
  readonly updated_at: number;
}

interface ExistingD1OrderItemRow {
  readonly id?: string;
  readonly order_id: string;
  readonly sku: string;
  readonly item_name: string;
  readonly quantity: number;
  readonly price: number;
  readonly image_url?: string | null;
  readonly created_at?: number | null;
  readonly marketplace_item_id?: string | null;
  readonly marketplace_variant_id?: string | null;
}

function sanitizeLazadaMarketplaceId(value: unknown): string | null {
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

function extractLazadaItemIdentity(it: LazadaOrderItemDetail): {
  readonly marketplaceItemId: string | null;
  readonly marketplaceVariantId: string | null;
} {
  // Exact marketplace product/variant IDs only — NEVER infer from seller SKU or orderItemId.
  const raw = it as unknown as Record<string, unknown>;
  return {
    marketplaceItemId: sanitizeLazadaMarketplaceId(
      raw.marketplaceItemId ?? raw.externalItemId ?? raw.productId ?? raw.product_id ?? raw.itemId ?? raw.item_id
    ),
    marketplaceVariantId: sanitizeLazadaMarketplaceId(
      raw.marketplaceVariantId ?? raw.externalVariantId ?? raw.skuId ?? raw.sku_id ?? raw.variantId ?? raw.variant_id
    ),
  };
}

export class LazadaOrderReconcilerService {
  private async hasOrderItemsMarketplaceColumns(db: D1Database): Promise<boolean> {
    try {
      const res = await db.prepare('PRAGMA table_info(order_items)').all<{ name: string }>();
      const cols = new Set((res.results ?? []).map((r) => String(r?.name ?? '').trim()));
      return cols.has('marketplace_item_id') && cols.has('marketplace_variant_id');
    } catch {
      return false;
    }
  }

  private async hasEventCursorsTable(db: D1Database): Promise<boolean> {
    try {
      const row = await db
        .prepare("SELECT COUNT(*) as cnt FROM sqlite_master WHERE type = 'table' AND name = 'order_event_cursors'")
        .first<{ cnt: number }>();
      return Number(row?.cnt ?? 0) === 1;
    } catch {
      return false;
    }
  }

  async reconcileOrders(
    db: D1Database,
    params: ReconcileLazadaOrdersParams
  ): Promise<LazadaOrderReconcileResult> {
    const shopId = String(params.shopId || '').trim();
    if (!shopId || shopId.endsWith('_default')) {
      throw new LazadaOrderReconcileError('INVALID_SHOP_ID', 400, 'Valid shopId is required.');
    }

    const dryRun = params.dryRun !== false;
    const reason = String(params.reason || '').trim();
    if (!dryRun && reason.length < 5) {
      throw new LazadaOrderReconcileError(
        'RECONCILE_REASON_REQUIRED',
        400,
        'Non-empty reason (>= 5 chars) is required when dryRun=false.'
      );
    }

    const nowMs = params.nowMs ?? Date.now();

    // 1. Resolve bounded candidate order_sns (<= MAX_LAZADA_RECONCILE_BATCH)
    let targetOrderSns: string[] = [];
    if (Array.isArray(params.orderSns) && params.orderSns.length > 0) {
      targetOrderSns = Array.from(
        new Set(params.orderSns.map((s) => String(s || '').trim()).filter(Boolean))
      );
      if (targetOrderSns.length > MAX_LAZADA_RECONCILE_BATCH) {
        throw new LazadaOrderReconcileError(
          'BOUNDED_BATCH_LIMIT_EXCEEDED',
          400,
          `Requested ${targetOrderSns.length} orders; max ${MAX_LAZADA_RECONCILE_BATCH} allowed per reconciliation call.`
        );
      }
    } else {
      const candidateRes = await db
        .prepare(
          `SELECT o.order_sn
           FROM orders o
           WHERE o.shop_id = ? AND o.channel = 'lazada'
             AND (
               o.total_amount <= 0
               OR o.status IN ('UNVERIFIED_PENDING_ITEMS', 'UNVERIFIED_STATUS', 'INCOMPLETE_ORDER')
               OR o.id NOT IN (SELECT DISTINCT order_id FROM order_items)
             )
           ORDER BY o.updated_at DESC
           LIMIT ?;`
        )
        .bind(shopId, MAX_LAZADA_RECONCILE_BATCH)
        .all<{ readonly order_sn: string }>();

      targetOrderSns = (candidateRes.results ?? []).map((r) => r.order_sn).filter(Boolean);
    }

    if (targetOrderSns.length === 0) {
      return {
        shopId,
        channel: 'lazada',
        dryRun,
        requestedCount: 0,
        matchedCount: 0,
        repairedCount: 0,
        unchangedCount: 0,
        invariantCheckPassed: true,
        auditLogId: null,
        samples: [],
        blockers: [],
      };
    }

    // 2. Cross-shop & wrong-channel check BEFORE upstream vendor API calls
    const placeholders = targetOrderSns.map(() => '?').join(', ');
    const anyMatchRes = await db
      .prepare(
        `SELECT id, shop_id, channel, order_sn
         FROM orders
         WHERE order_sn IN (${placeholders});`
      )
      .bind(...targetOrderSns)
      .all<{ readonly id: string; readonly shop_id: string; readonly channel: string; readonly order_sn: string }>();

    for (const row of anyMatchRes.results ?? []) {
      if (String(row.shop_id).trim() !== shopId || String(row.channel).trim().toLowerCase() !== 'lazada') {
        throw new LazadaOrderReconcileError(
          'FORBIDDEN_CROSS_SHOP_ORDER',
          403,
          `Order ${maskOrderSn(row.order_sn)} belongs to another shop/channel and is rejected for shop ${shopId}.`
        );
      }
    }

    // 3. Fetch scoped existing D1 order rows & scoped existing items by order_id (NEVER by order_sn)
    const existingRowsRes = await db
      .prepare(
        `SELECT id, shop_id, channel, order_sn, status, warehouse_status, total_amount,
                buyer_name, tracking_number, shipping_carrier, r2_payload_key, created_at, updated_at
         FROM orders
         WHERE shop_id = ? AND channel = 'lazada' AND order_sn IN (${placeholders});`
      )
      .bind(shopId, ...targetOrderSns)
      .all<ExistingD1OrderRow>();

    const existingBySn = new Map<string, ExistingD1OrderRow>();
    const scopedOrderIds: string[] = [];
    for (const row of existingRowsRes.results ?? []) {
      existingBySn.set(row.order_sn, row);
      scopedOrderIds.push(row.id);
    }

    const hasItemIdentityCols = await this.hasOrderItemsMarketplaceColumns(db);
    const existingItemsByOrderId = new Map<string, ExistingD1OrderItemRow[]>();
    if (scopedOrderIds.length > 0) {
      const oidPlaceholders = scopedOrderIds.map(() => '?').join(', ');
      const itemSelectCols = hasItemIdentityCols
        ? 'id, order_id, sku, item_name, quantity, price, image_url, created_at, marketplace_item_id, marketplace_variant_id'
        : 'id, order_id, sku, item_name, quantity, price, image_url, created_at';
      const existingItemsRes = await db
        .prepare(
          `SELECT ${itemSelectCols}
           FROM order_items
           WHERE order_id IN (${oidPlaceholders});`
        )
        .bind(...scopedOrderIds)
        .all<ExistingD1OrderItemRow>();

      for (const item of existingItemsRes.results ?? []) {
        const list = existingItemsByOrderId.get(item.order_id) ?? [];
        list.push(item);
        existingItemsByOrderId.set(item.order_id, list);
      }
    }

    // 4. Reconcile each target order against official LazOP API
    const updates: Array<{
      readonly orderSn: string;
      readonly d1Row: ExistingD1OrderRow;
      readonly existingItems: ReadonlyArray<ExistingD1OrderItemRow>;
      readonly fullDetail: LazadaOrderFullDetail;
      readonly resolvedTotalAmount: number;
      readonly resolvedStatus: string;
      readonly resolvedBuyerName: string | null;
      readonly resolvedTracking: string | null;
      readonly resolvedCarrier: string | null;
      readonly resolvedCreatedAt: number;
      readonly replaceItems: boolean;
      readonly items: ReadonlyArray<LazadaOrderItemDetail>;
      readonly statusRegressionBlocked: boolean;
    }> = [];

    const blockers: Array<{ readonly orderSn: string; readonly reason: string }> = [];
    let matchedCount = 0;
    let unchangedCount = 0;

    for (const sn of targetOrderSns) {
      const d1Row = existingBySn.get(sn);
      if (!d1Row) {
        blockers.push({ orderSn: sn, reason: 'ORDER_NOT_FOUND_IN_D1' });
        continue;
      }

      let fullDetail: LazadaOrderFullDetail | null = null;
      try {
        fullDetail = await params.connector.fetchOrderFullDetail(params.authContext, sn);
      } catch (err: any) {
        blockers.push({ orderSn: sn, reason: `LAZADA_API_FETCH_FAILED: ${err.message}` });
        continue;
      }

      if (!fullDetail) {
        blockers.push({ orderSn: sn, reason: 'LAZADA_ORDER_NOT_FOUND_IN_PROVIDER' });
        continue;
      }

      matchedCount++;
      const existingItems = existingItemsByOrderId.get(d1Row.id) ?? [];

      // Fail-closed guard when item endpoint errored: never erase existing items or pretend PASS
      if (fullDetail.itemsFetchStatus === 'ERROR') {
        blockers.push({
          orderSn: sn,
          reason: `LAZADA_ITEMS_FETCH_FAILED: ${fullDetail.itemsFetchError || 'Upstream error'}`,
        });
        continue;
      }

      // Guard against wiping valid existing items if provider returned empty items unexpectedly
      if (fullDetail.items.length === 0 && existingItems.length > 0) {
        blockers.push({
          orderSn: sn,
          reason: 'LAZADA_PROVIDER_RETURNED_EMPTY_ITEMS_EXISTING_PRESERVED',
        });
        continue;
      }

      // Compute non-regressing status
      const transition = classifyStatusTransition('lazada', d1Row.status, fullDetail.status);
      const statusRegressionBlocked = transition === 'BACKWARD_REGRESSION';
      const resolvedStatus = statusRegressionBlocked ? d1Row.status : fullDetail.status;
      if (statusRegressionBlocked) {
        blockers.push({
          orderSn: sn,
          reason: `STATUS_REGRESSION_BLOCKED: Refused regression '${d1Row.status}' -> '${fullDetail.status}'.`,
        });
      }

      // Compute monetary total respecting genuine 0 vs unverified missing price
      let resolvedTotalAmount = Number(d1Row.total_amount ?? 0);
      if (fullDetail.priceVerified) {
        resolvedTotalAmount = fullDetail.totalAmount;
      } else if (resolvedTotalAmount <= 0) {
        blockers.push({
          orderSn: sn,
          reason: `PRICE_UNVERIFIED: Provider returned no valid order/item price (source=${fullDetail.priceSource}).`,
        });
      }

      // If both provider & D1 still have 0 items, ensure order is explicitly flagged non-actionable if incomplete/unverified
      if (
        fullDetail.items.length === 0 &&
        existingItems.length === 0 &&
        (resolvedStatus === 'UNVERIFIED_PENDING_ITEMS' || fullDetail.isIncomplete)
      ) {
        blockers.push({
          orderSn: sn,
          reason: `LAZADA_ORDER_INCOMPLETE_NO_ITEMS: Marked ${resolvedStatus}.`,
        });
      }

      const buyerNameParts = [fullDetail.buyerFirstName, fullDetail.buyerLastName].filter(Boolean);
      const resolvedBuyerName = buyerNameParts.length > 0 ? buyerNameParts.join(' ').trim() : d1Row.buyer_name;
      const resolvedTracking = fullDetail.trackingNumber || d1Row.tracking_number;
      const resolvedCarrier = fullDetail.shippingCarrier || d1Row.shipping_carrier;

      // Preserve existing valid created_at (> 0) unconditionally; only fill when currently <= 0
      const resolvedCreatedAt =
        Number(d1Row.created_at) > 0
          ? Number(d1Row.created_at)
          : (fullDetail.createTimeMs && fullDetail.createTimeMs > 0 ? fullDetail.createTimeMs : Number(d1Row.created_at));

      const existingItemsSum = existingItems.reduce((sum, it) => sum + Number(it.price || 0) * Number(it.quantity || 1), 0);
      const newItemsSum = fullDetail.items.reduce((sum, it) => sum + resolveLazadaItemUnitPrice(it), 0);
      const itemsMatch =
        existingItems.length === fullDetail.items.length &&
        existingItemsSum === newItemsSum &&
        existingItems.every((it, idx) => {
          const incoming = fullDetail.items[idx];
          if (!incoming || it.sku !== incoming.sku) return false;
          if (hasItemIdentityCols) {
            const incomingId = extractLazadaItemIdentity(incoming);
            if (incomingId.marketplaceItemId && it.marketplace_item_id !== incomingId.marketplaceItemId) return false;
            if (incomingId.marketplaceVariantId && it.marketplace_variant_id !== incomingId.marketplaceVariantId) return false;
          }
          return true;
        });

      const isUnchanged =
        Number(d1Row.total_amount) === resolvedTotalAmount &&
        d1Row.status === resolvedStatus &&
        Number(d1Row.created_at) === resolvedCreatedAt &&
        (d1Row.tracking_number ?? null) === (resolvedTracking ?? null) &&
        (d1Row.shipping_carrier ?? null) === (resolvedCarrier ?? null) &&
        itemsMatch;

      if (isUnchanged) {
        unchangedCount++;
        continue;
      }

      updates.push({
        orderSn: sn,
        d1Row,
        existingItems,
        fullDetail,
        resolvedTotalAmount,
        resolvedStatus,
        resolvedBuyerName,
        resolvedTracking,
        resolvedCarrier,
        resolvedCreatedAt,
        replaceItems: fullDetail.items.length > 0,
        items: fullDetail.items,
        statusRegressionBlocked,
      });
    }

    let repairedCount = 0;
    let invariantCheckPassed = true;
    let auditLogId: string | null = null;
    const readbackVerifiedMap = new Map<string, boolean>();
    const hasCursorsTable = !dryRun && updates.length > 0 ? await this.hasEventCursorsTable(db) : false;

    // 5. Apply atomic D1 mutations when dryRun is false
    if (!dryRun && updates.length > 0) {
      let anyMutated = false;
      try {
        for (let i = 0; i < updates.length; i += DB_BATCH_CHUNK) {
          const chunk = updates.slice(i, i + DB_BATCH_CHUNK);
          const stmts: D1PreparedStatement[] = [];

          for (const u of chunk) {
            stmts.push(
              db
                .prepare(
                  `UPDATE orders
                   SET total_amount = ?,
                       status = ?,
                       buyer_name = COALESCE(?, buyer_name),
                       tracking_number = COALESCE(?, tracking_number),
                       shipping_carrier = COALESCE(?, shipping_carrier),
                       created_at = CASE WHEN created_at > 0 THEN created_at ELSE ? END,
                       updated_at = ?
                   WHERE id = ? AND shop_id = ? AND channel = 'lazada';`
                )
                .bind(
                  u.resolvedTotalAmount,
                  u.resolvedStatus,
                  u.resolvedBuyerName,
                  u.resolvedTracking,
                  u.resolvedCarrier,
                  u.resolvedCreatedAt,
                  nowMs,
                  u.d1Row.id,
                  shopId
                )
            );

            if (u.replaceItems) {
              stmts.push(
                db.prepare(`DELETE FROM order_items WHERE order_id = ?;`).bind(u.d1Row.id)
              );

              for (let itemIdx = 0; itemIdx < u.items.length; itemIdx++) {
                const it = u.items[itemIdx];
                const itemId = `item_${u.orderSn}_${itemIdx}`;
                const priorItem =
                  u.existingItems.find((ex) => ex.id === itemId) ?? u.existingItems[itemIdx];
                const linePrice = resolveLazadaItemUnitPrice(it);
                const resolvedImageUrl =
                  (typeof it.productMainImage === 'string' && it.productMainImage.trim()
                    ? it.productMainImage.trim()
                    : null) ?? (priorItem?.image_url ?? null);
                const resolvedItemCreatedAt =
                  priorItem && Number(priorItem.created_at) > 0 ? Number(priorItem.created_at) : nowMs;
                if (hasItemIdentityCols) {
                  const identity = extractLazadaItemIdentity(it);
                  const resolvedItemId = identity.marketplaceItemId ?? (priorItem?.marketplace_item_id ?? null);
                  const resolvedVariantId = identity.marketplaceVariantId ?? (priorItem?.marketplace_variant_id ?? null);
                  stmts.push(
                    db
                      .prepare(
                        `INSERT INTO order_items (
                           id, order_id, order_sn, sku, item_name, quantity, price, image_url, created_at, marketplace_item_id, marketplace_variant_id
                         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
                      )
                      .bind(
                        itemId,
                        u.d1Row.id,
                        u.orderSn,
                        it.sku,
                        it.name,
                        1,
                        linePrice,
                        resolvedImageUrl,
                        resolvedItemCreatedAt,
                        resolvedItemId,
                        resolvedVariantId
                      )
                  );
                } else {
                  stmts.push(
                    db
                      .prepare(
                        `INSERT INTO order_items (
                           id, order_id, order_sn, sku, item_name, quantity, price, image_url, created_at
                         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);`
                      )
                      .bind(
                        itemId,
                        u.d1Row.id,
                        u.orderSn,
                        it.sku,
                        it.name,
                        1,
                        linePrice,
                        resolvedImageUrl,
                        resolvedItemCreatedAt
                      )
                  );
                }
              }
            }

            if (hasCursorsTable) {
              const vendorEventTs =
                u.fullDetail.updateTimeMs && u.fullDetail.updateTimeMs > 0 ? u.fullDetail.updateTimeMs : 0;
              const insertCursorTs =
                vendorEventTs > 0 ? vendorEventTs : (u.resolvedCreatedAt > 0 ? u.resolvedCreatedAt : 0);
              const cursorHash = await sha256Hex(
                JSON.stringify({
                  source: 'lazada_order_reconciler',
                  orderSn: u.orderSn,
                  status: u.resolvedStatus,
                  totalAmount: u.resolvedTotalAmount,
                  itemsCount: u.items.length,
                  eventTs: insertCursorTs,
                })
              );
              stmts.push(
                db
                  .prepare(
                    `INSERT INTO order_event_cursors (
                       channel, shop_id, order_sn, last_event_ts, last_status, last_event_hash, event_version, updated_at
                     ) VALUES ('lazada', ?, ?, ?, ?, ?, 1, ?)
                     ON CONFLICT(channel, shop_id, order_sn) DO UPDATE SET
                       last_event_ts = CASE WHEN ? > 0 THEN MAX(order_event_cursors.last_event_ts, ?) ELSE order_event_cursors.last_event_ts END,
                       last_status = excluded.last_status,
                       last_event_hash = excluded.last_event_hash,
                       event_version = order_event_cursors.event_version + 1,
                       updated_at = excluded.updated_at;`
                  )
                  .bind(shopId, u.orderSn, insertCursorTs, u.resolvedStatus, cursorHash, nowMs, vendorEventTs, vendorEventTs)
              );
            }
          }

          await db.batch(stmts);
          anyMutated = true;
        }

        // Post-write readback verification
        for (const u of updates) {
          const orderReadback = await db
            .prepare(
              `SELECT total_amount, status, tracking_number, shipping_carrier, created_at
               FROM orders
               WHERE id = ? AND shop_id = ?;`
            )
            .bind(u.d1Row.id, shopId)
            .first<{
              readonly total_amount: number;
              readonly status: string;
              readonly tracking_number: string | null;
              readonly shipping_carrier: string | null;
              readonly created_at: number;
            }>();

          const itemsReadback = await db
            .prepare(
              `SELECT COUNT(*) as cnt
               FROM order_items
               WHERE order_id = ?;`
            )
            .bind(u.d1Row.id)
            .first<{ readonly cnt: number }>();

          const readbackItemsCount = Number(itemsReadback?.cnt || 0);
          const expectedItemsCount = u.replaceItems ? u.items.length : u.existingItems.length;
          const orderAmountOk = Number(orderReadback?.total_amount) === u.resolvedTotalAmount;
          const statusOk = orderReadback?.status === u.resolvedStatus;
          const itemsCountOk = readbackItemsCount === expectedItemsCount;
          const createdAtPreserved =
            Number(u.d1Row.created_at) > 0
              ? Number(orderReadback?.created_at) === Number(u.d1Row.created_at)
              : Number(orderReadback?.created_at) === u.resolvedCreatedAt;

          const ok = orderAmountOk && statusOk && itemsCountOk && createdAtPreserved;
          readbackVerifiedMap.set(u.orderSn, ok);

          if (ok) {
            repairedCount++;
          } else {
            invariantCheckPassed = false;
          }
        }

        auditLogId = `aud_lzd_reconcile_${shopId}_${nowMs}_${randomUUID().slice(0, 8)}`;
        const auditMeta = JSON.stringify({
          channel: 'lazada',
          reason,
          repairedCount,
          affectedCount: updates.length,
          invariantCheckPassed,
          orderSnsMasked: updates.map((u) => maskOrderSn(u.orderSn)),
        });

        await db
          .prepare(
            `INSERT INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
             VALUES (?, ?, 'LAZADA_ORDER_RECONCILE', 'SHOP_ORDERS', ?, ?, ?);`
          )
          .bind(auditLogId, params.operatorId || 'staff_operator', shopId, auditMeta, nowMs)
          .run();

        if (!invariantCheckPassed) {
          throw new LazadaOrderReconcileError(
            'PERSISTENCE_READBACK_FAILED',
            500,
            `Post-write readback invariant verification failed (${repairedCount}/${updates.length} verified).`,
            { mutated: true }
          );
        }
      } catch (err) {
        if (err instanceof LazadaOrderReconcileError) {
          throw err;
        }
        throw new LazadaOrderReconcileError(
          'LAZADA_RECONCILE_PERSISTENCE_ERROR',
          500,
          String((err as Error)?.message || 'Failed to persist reconciled Lazada orders'),
          { mutated: anyMutated }
        );
      }
    }

    const samples: ReconciledLazadaSample[] = updates.map((u) => ({
      orderSn: u.orderSn,
      maskedOrderSn: maskOrderSn(u.orderSn),
      before: {
        totalAmount: Number(u.d1Row.total_amount || 0),
        status: u.d1Row.status,
        warehouseStatus: u.d1Row.warehouse_status,
        itemsCount: u.existingItems.length,
        trackingNumber: u.d1Row.tracking_number,
        shippingCarrier: u.d1Row.shipping_carrier,
      },
      after: {
        totalAmount: u.resolvedTotalAmount,
        status: u.resolvedStatus,
        warehouseStatus: u.d1Row.warehouse_status,
        itemsCount: u.replaceItems ? u.items.length : u.existingItems.length,
        trackingNumber: u.resolvedTracking,
        shippingCarrier: u.resolvedCarrier,
        maskedBuyerName: maskBuyerName(u.resolvedBuyerName),
      },
      sourceTruthSummary: {
        rawStatuses: u.fullDetail.rawStatuses,
        itemStatuses: u.fullDetail.itemStatuses,
        mixedItemStatuses: u.fullDetail.mixedItemStatuses,
        priceVerified: u.fullDetail.priceVerified,
        priceSource: u.fullDetail.priceSource,
        itemsEndpointUsed: u.fullDetail.itemsEndpointUsed,
        itemsFetchStatus: u.fullDetail.itemsFetchStatus,
        traceFetchStatus: u.fullDetail.traceFetchStatus,
        traceHandoverEvidence: u.fullDetail.traceHandoverEvidence,
        traceEventsCount: u.fullDetail.traceMilestones?.length ?? 0,
        statusRegressionBlocked: u.statusRegressionBlocked,
      },
      items: u.items.map((it) => ({
        sku: it.sku,
        itemName: it.name,
        quantity: 1,
        price: resolveLazadaItemUnitPrice(it),
        status: it.status,
      })),
      ...(!dryRun ? { verifiedAfterReadback: readbackVerifiedMap.get(u.orderSn) === true } : {}),
    }));

    return {
      shopId,
      channel: 'lazada',
      dryRun,
      requestedCount: targetOrderSns.length,
      matchedCount,
      repairedCount: dryRun ? updates.length : repairedCount,
      unchangedCount,
      invariantCheckPassed,
      auditLogId,
      samples,
      blockers,
    };
  }
}
