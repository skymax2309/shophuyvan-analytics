/**
 * OmiHub Returns Management Service (M5 Slice 2)
 * Separates Failed Delivery (Giao không thành công) vs Return/Refund (Trả hàng/Hoàn tiền) vs Lost/Damaged
 * backed by `return_orders`, polled Shopee/Lazada/TikTok return events, and idempotent inventory restock.
 */

import type { ConnectorRegistry } from '../../core/connector-registry.ts';
import type { ShopRecord } from '../auth/shop-credentials.service.ts';
import { TokenManagerService } from '../auth/token-manager.service.ts';
import { InventoryLedgerError, type InventoryLedgerService } from '../inventory/inventory-ledger.service.ts';
import { isGenuineCarrierTracking } from './order-metadata.util.ts';
import { invalidateOrderReadCache } from './order-read-cache.util.ts';

export type ReturnOrderType = 'FAILED_DELIVERY' | 'RETURN_REFUND' | 'LOST';
export type ReturnOrderStatus = 'PENDING' | 'SHIPPER_RETURNED' | 'RECEIVED' | 'RESTOCKED' | 'REJECTED';
export type ReturnConditionInput = 'SELLABLE' | 'DAMAGED';

export interface ReturnOrderItemPreview {
  readonly sku: string;
  readonly item_name: string;
  readonly quantity: number;
  readonly price: number;
  readonly image_url?: string | null;
}

export interface ReturnOrderView {
  readonly id: string;
  readonly return_sn: string;
  readonly order_sn: string;
  readonly shop_id: string;
  readonly shop_name: string;
  readonly channel: string;
  readonly return_type: ReturnOrderType;
  readonly return_status: ReturnOrderStatus;
  readonly ui_status: 'PENDING' | 'SHIPPER_RETURNED' | 'RESTOCKED' | 'DAMAGED' | 'LOST';
  readonly tracking_number: string | null;
  readonly shipping_carrier: string | null;
  readonly buyer_name: string | null;
  readonly order_status: string | null;
  readonly total_amount: number;
  readonly refund_amount: number;
  readonly reason: string | null;
  readonly restocked: number;
  readonly r2_video_key: string | null;
  readonly items: ReadonlyArray<ReturnOrderItemPreview>;
  readonly created_at: number;
  readonly updated_at: number;
}

export interface ReturnSummaryCounts {
  readonly all: number;
  readonly failedDelivery: number;
  readonly returnRefund: number;
  readonly lost: number;
  readonly pending: number;
  readonly shipperReturned: number;
  readonly restocked: number;
}

const MAX_RETURN_REASON_CHARS = 500;
const FAILED_DELIVERY_STATUSES = new Set([
  'FAILED_DELIVERY',
  'DELIVERY_FAILED',
  'TO_RETURN',
  'RETURNED',
  'RETURN',
]);
const LOST_STATUSES = new Set(['LOST_BY_3PL', 'DAMAGED_BY_3PL', 'LOST']);
const SHIPPER_RETURNED_RAW_STATUSES = new Set([
  'REFUND_PAID',
  'COMPLETED',
  'DONE',
  'RETURNED',
  'SELLER_RECEIVED',
  'RECEIVED',
  'REVERSE_COMPLETE',
]);
const REJECTED_RAW_STATUSES = new Set(['CANCELLED', 'CLOSED', 'REJECTED', 'JUDGEMENT']);

export function classifyReturnType(
  rawStatus: string,
  hint?: string | null
): ReturnOrderType {
  const norm = String(rawStatus || '').trim().toUpperCase();
  const hintNorm = String(hint || '').trim().toUpperCase();
  if (LOST_STATUSES.has(norm) || hintNorm === 'LOST') {
    return 'LOST';
  }
  if (FAILED_DELIVERY_STATUSES.has(norm) || hintNorm === 'FAILED_DELIVERY') {
    return 'FAILED_DELIVERY';
  }
  return 'RETURN_REFUND';
}

export function mapMarketplaceReturnToStatus(rawStatus: string): ReturnOrderStatus {
  const norm = String(rawStatus || '').trim().toUpperCase();
  if (SHIPPER_RETURNED_RAW_STATUSES.has(norm)) {
    return 'SHIPPER_RETURNED';
  }
  if (REJECTED_RAW_STATUSES.has(norm)) {
    return 'REJECTED';
  }
  return 'PENDING';
}

export function buildDeterministicReturnId(
  channel: string,
  shopId: string,
  returnOrOrderKey: string,
  isOrderDerived = false
): string {
  const ch = String(channel || '').trim().toLowerCase() || 'unknown';
  const safeKey = String(returnOrOrderKey || '')
    .trim()
    .replace(/[^A-Za-z0-9._-]/g, '_');
  const prefix = isOrderDerived ? 'ret-ord' : 'ret';
  return `${prefix}:${ch}:${String(shopId || '').trim()}:${safeKey}`.slice(0, 128);
}

function normalizeUiStatus(row: {
  readonly return_type: string;
  readonly return_status: string;
  readonly restocked: number;
}): ReturnOrderView['ui_status'] {
  if (Number(row.restocked || 0) === 1 || row.return_status === 'RESTOCKED') {
    return 'RESTOCKED';
  }
  if (row.return_status === 'RECEIVED') {
    return 'DAMAGED';
  }
  if (row.return_type === 'LOST') {
    return 'LOST';
  }
  if (row.return_status === 'SHIPPER_RETURNED') {
    return 'SHIPPER_RETURNED';
  }
  return 'PENDING';
}

function parseLedgerPayloadMeta(
  eventId: string,
  payloadHash: string | null
): { readonly returnSn: string; readonly rawStatus: string; readonly eventTs: number | null } {
  const hashStr = String(payloadHash || '').trim();
  if (hashStr.startsWith('ret:')) {
    const parts = hashStr.split(':');
    if (parts.length >= 3) {
      const ts = Number(parts[parts.length - 1]);
      return {
        returnSn: parts[1] || '',
        rawStatus: parts.slice(2, parts.length - 1).join(':') || '',
        eventTs: Number.isFinite(ts) && ts > 0 ? ts : null,
      };
    }
  }
  const evParts = String(eventId || '').split('_');
  const suffix = evParts.length >= 4 ? evParts[evParts.length - 1] : '';
  return { returnSn: suffix || '', rawStatus: '', eventTs: null };
}

export class OrderReturnsService {
  private lastAutoBackfillAt = 0;

  async upsertMarketplaceReturn(
    db: D1Database,
    params: {
      readonly id?: string;
      readonly returnId?: string;
      readonly orderSn: string;
      readonly shopId: string;
      readonly channel: string;
      readonly returnType?: ReturnOrderType;
      readonly returnStatus?: ReturnOrderStatus;
      readonly rawStatus?: string;
      readonly trackingNumber?: string | null;
      readonly reason?: string | null;
      readonly refundAmount?: number;
      readonly eventTs?: number;
      readonly insertOnly?: boolean;
    }
  ): Promise<{ readonly id: string; readonly changed: boolean }> {
    const cleanOrderSn = String(params.orderSn || '').trim();
    const cleanShopId = String(params.shopId || '').trim();
    const cleanChannel = String(params.channel || '').trim().toLowerCase();
    if (!cleanOrderSn || !cleanShopId || !cleanChannel) {
      return { id: '', changed: false };
    }

    const rawStat = String(params.rawStatus || '').trim();
    const returnType = params.returnType ?? classifyReturnType(rawStat);
    const returnStatus = params.returnStatus ?? mapMarketplaceReturnToStatus(rawStat);
    const tsNow = Number.isFinite(Number(params.eventTs)) && Number(params.eventTs) > 0
      ? Math.trunc(Number(params.eventTs))
      : Date.now();

    const deterministicId =
      params.id?.trim() ||
      buildDeterministicReturnId(
        cleanChannel,
        cleanShopId,
        params.returnId?.trim() || cleanOrderSn,
        !params.returnId?.trim()
      );

    const trackingClean =
      params.trackingNumber && isGenuineCarrierTracking(params.trackingNumber)
        ? String(params.trackingNumber).trim()
        : null;
    const reasonClean =
      typeof params.reason === 'string' && params.reason.trim()
        ? params.reason.trim().slice(0, MAX_RETURN_REASON_CHARS)
        : null;
    const refundNum =
      Number.isFinite(Number(params.refundAmount)) && Number(params.refundAmount) > 0
        ? Math.round(Number(params.refundAmount))
        : 0;

    if (params.insertOnly) {
      const res = await db
        .prepare(
          `INSERT INTO return_orders (
             id, order_sn, shop_id, channel, return_type, return_status,
             tracking_number, reason, refund_amount, restocked, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
           ON CONFLICT(id) DO NOTHING;`
        )
        .bind(
          deterministicId,
          cleanOrderSn,
          cleanShopId,
          cleanChannel,
          returnType,
          returnStatus,
          trackingClean,
          reasonClean,
          refundNum,
          tsNow,
          tsNow
        )
        .run();
      return { id: deterministicId, changed: Number((res as any)?.meta?.changes ?? 0) > 0 };
    }

    const res = await db
      .prepare(
        `INSERT INTO return_orders (
           id, order_sn, shop_id, channel, return_type, return_status,
           tracking_number, reason, refund_amount, restocked, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           return_type = CASE
             WHEN return_orders.return_status IN ('RECEIVED', 'RESTOCKED') OR return_orders.restocked = 1
               THEN return_orders.return_type
             WHEN excluded.return_type = 'LOST' OR excluded.return_type = 'RETURN_REFUND'
               THEN excluded.return_type
             ELSE return_orders.return_type
           END,
           return_status = CASE
             WHEN return_orders.return_status IN ('RECEIVED', 'RESTOCKED') OR return_orders.restocked = 1
               THEN return_orders.return_status
             ELSE excluded.return_status
           END,
           tracking_number = COALESCE(excluded.tracking_number, return_orders.tracking_number),
           reason = COALESCE(excluded.reason, return_orders.reason),
           refund_amount = CASE
             WHEN excluded.refund_amount > 0 THEN excluded.refund_amount
             ELSE return_orders.refund_amount
           END,
           updated_at = MAX(return_orders.updated_at, excluded.updated_at);`
      )
      .bind(
        deterministicId,
        cleanOrderSn,
        cleanShopId,
        cleanChannel,
        returnType,
        returnStatus,
        trackingClean,
        reasonClean,
        refundNum,
        tsNow,
        tsNow
      )
      .run();

    return { id: deterministicId, changed: Number((res as any)?.meta?.changes ?? 0) > 0 };
  }

  /**
   * Backfills `return_orders` idempotently from already-polled `order_event_ledger` return events
   * and recent return/failed-delivery `orders` using indexed D1 queries (no full-table scans).
   */
  async syncReturnsFromExistingData(
    db: D1Database,
    params: {
      readonly allowedShopIds?: ReadonlyArray<string>;
      readonly shopId?: string;
      readonly nowMs?: number;
    } = {}
  ): Promise<{ readonly upsertedFromLedger: number; readonly upsertedFromOrders: number }> {
    const nowMs = params.nowMs ?? Date.now();
    const scopedShopSet = params.allowedShopIds
      ? new Set(params.allowedShopIds.map((s) => String(s).trim()).filter(Boolean))
      : null;

    let upsertedFromLedger = 0;
    let upsertedFromOrders = 0;

    // 1. Indexed recent notifications/returns scan (`idx_order_event_ledger_notif_created`)
    const ledgerQuery = params.shopId
      ? db
          .prepare(
            `SELECT event_id, channel, shop_id, order_sn, event_ts, status, payload_hash, created_at
             FROM order_event_ledger
             WHERE outcome IN ('APPLY_NEW', 'APPLY_UPDATE') AND shop_id = ?
             ORDER BY created_at DESC, event_id DESC
             LIMIT 100;`
          )
          .bind(params.shopId)
      : db.prepare(
          `SELECT event_id, channel, shop_id, order_sn, event_ts, status, payload_hash, created_at
           FROM order_event_ledger
           WHERE outcome IN ('APPLY_NEW', 'APPLY_UPDATE')
           ORDER BY created_at DESC, event_id DESC
           LIMIT 120;`
        );

    const ledgerRes = await ledgerQuery.all<{
      event_id: string;
      channel: string;
      shop_id: string;
      order_sn: string;
      event_ts: number;
      status: string;
      payload_hash: string | null;
      created_at: number;
    }>();

    const ledgerRows = (ledgerRes.results ?? []).filter((row) => {
      if (scopedShopSet && !scopedShopSet.has(row.shop_id)) return false;
      const evId = String(row.event_id || '');
      const st = String(row.status || '').toUpperCase();
      return (
        evId.startsWith('ret_') ||
        st === 'RETURN_REQUESTED' ||
        st === 'REVERSE_APPROVED' ||
        st === 'REVERSE_ORDER' ||
        st === 'RETURNED' ||
        st === 'TO_RETURN' ||
        st === 'REFUNDED' ||
        st === 'FAILED_DELIVERY' ||
        st === 'DELIVERY_FAILED' ||
        st === 'LOST_BY_3PL' ||
        st === 'DAMAGED_BY_3PL'
      );
    });

    const ordersBySn = await this.loadOrdersMap(
      db,
      ledgerRows.map((r) => r.order_sn)
    );

    const seenLedgerReturnOrders = new Set<string>();
    for (const row of ledgerRows) {
      seenLedgerReturnOrders.add(row.order_sn);
      const parsed = parseLedgerPayloadMeta(row.event_id, row.payload_hash);
      const ord = ordersBySn.get(row.order_sn);
      const rawStatus = parsed.rawStatus || row.status;
      const returnType = row.event_id.startsWith('ret_')
        ? classifyReturnType(rawStatus, 'RETURN_REFUND')
        : classifyReturnType(row.status);
      const up = await this.upsertMarketplaceReturn(db, {
        returnId: parsed.returnSn || undefined,
        orderSn: row.order_sn,
        shopId: row.shop_id,
        channel: row.channel,
        returnType,
        returnStatus: mapMarketplaceReturnToStatus(rawStatus),
        rawStatus,
        trackingNumber: ord?.tracking_number ?? null,
        refundAmount: Number(ord?.total_amount ?? 0),
        eventTs: parsed.eventTs ?? (Number(row.event_ts) || Number(row.created_at) || nowMs),
      });
      if (up.changed) upsertedFromLedger++;
    }

    // 2. Indexed per-shop recent orders lookup (`idx_orders_shop_created`) for orders already marked RETURNED/FAILED_DELIVERY
    let targetShopIds: string[] = [];
    if (params.shopId) {
      if (!scopedShopSet || scopedShopSet.has(params.shopId)) {
        targetShopIds = [params.shopId];
      }
    } else if (scopedShopSet) {
      targetShopIds = Array.from(scopedShopSet).slice(0, 12);
    } else {
      const shopsRes = await db
        .prepare("SELECT shop_id FROM shops WHERE auth_status = 'ACTIVE' LIMIT 12;")
        .all<{ shop_id: string }>();
      targetShopIds = (shopsRes.results ?? []).map((s) => s.shop_id);
    }

    const cutoffMs = nowMs - 45 * 24 * 3600 * 1000;
    for (const sId of targetShopIds) {
      const ordRes = await db
        .prepare(
          `SELECT order_sn, shop_id, channel, status, tracking_number, total_amount, updated_at
           FROM orders
           WHERE shop_id = ? AND created_at >= ?
             AND status IN ('RETURNED','TO_RETURN','REVERSE_ORDER','REVERSE_REQUEST','REVERSE_APPROVED','REFUNDED','FAILED_DELIVERY','DELIVERY_FAILED','LOST_BY_3PL','DAMAGED_BY_3PL')
           ORDER BY created_at DESC
           LIMIT 50;`
        )
        .bind(sId, cutoffMs)
        .all<{
          order_sn: string;
          shop_id: string;
          channel: string;
          status: string;
          tracking_number: string | null;
          total_amount: number;
          updated_at: number;
        }>();

      for (const ord of ordRes.results ?? []) {
        if (seenLedgerReturnOrders.has(ord.order_sn)) continue;
        const returnType = classifyReturnType(ord.status);
        const returnStatus =
          ord.status === 'RETURNED' || ord.status === 'REFUNDED'
            ? 'SHIPPER_RETURNED'
            : 'PENDING';
        const up = await this.upsertMarketplaceReturn(db, {
          orderSn: ord.order_sn,
          shopId: ord.shop_id,
          channel: ord.channel,
          returnType,
          returnStatus,
          trackingNumber: ord.tracking_number,
          refundAmount: Number(ord.total_amount ?? 0),
          eventTs: Number(ord.updated_at || nowMs),
          insertOnly: true,
        });
        if (up.changed) upsertedFromOrders++;
      }
    }

    return { upsertedFromLedger, upsertedFromOrders };
  }

  /**
   * Manually triggers live marketplace returns polling (`fetchReturnList` / `fetchReverseOrders`)
   * plus existing data backfill for operator on-demand sync.
   */
  async syncLiveReturns(
    db: D1Database,
    params: {
      readonly registry: ConnectorRegistry;
      readonly masterEncryptionKey: string;
      readonly allowedShopIds?: ReadonlyArray<string>;
      readonly shopId?: string;
    }
  ): Promise<{
    readonly polledShops: number;
    readonly upsertedLive: number;
    readonly upsertedFromLedger: number;
    readonly upsertedFromOrders: number;
    readonly errors: ReadonlyArray<string>;
  }> {
    const tokenManager = new TokenManagerService(params.masterEncryptionKey);
    const nowMs = Date.now();
    const scopedShopSet = params.allowedShopIds
      ? new Set(params.allowedShopIds.map((s) => String(s).trim()).filter(Boolean))
      : null;

    const shopsRes = await db
      .prepare("SELECT * FROM shops WHERE auth_status = 'ACTIVE' ORDER BY updated_at ASC LIMIT 20;")
      .all<ShopRecord>();
    const candidateShops = (shopsRes.results ?? []).filter((shop) => {
      if (params.shopId && shop.shop_id !== params.shopId) return false;
      if (scopedShopSet && !scopedShopSet.has(shop.shop_id)) return false;
      const ch = String(shop.channel || '').toLowerCase();
      return (ch === 'shopee' || ch === 'lazada') && (shop.environment || 'live').toLowerCase() !== 'test';
    });

    let polledShops = 0;
    let upsertedLive = 0;
    const errors: string[] = [];

    for (const shop of candidateShops) {
      if (!params.registry.has(shop.channel)) continue;
      try {
        const authCtx = await tokenManager.ensureValidShopAuth(db, params.registry, {
          channel: shop.channel,
          shopId: shop.shop_id,
        });
        const connector = params.registry.resolve(shop.channel) as any;
        const ch = shop.channel.toLowerCase();
        polledShops++;

        if (ch === 'shopee' && typeof connector?.fetchReturnList === 'function') {
          const retRes = await connector.fetchReturnList(authCtx, {
            lookbackWindowMs: 14 * 24 * 3600 * 1000,
            pageSize: 30,
            nowMs,
          });
          if (!retRes?.ok) {
            errors.push(`${shop.shop_name}: ${retRes?.errorMessage || retRes?.errorCode || 'Shopee poll lỗi'}`);
          } else {
            for (const item of retRes.items ?? []) {
              const up = await this.upsertMarketplaceReturn(db, {
                returnId: String(item.returnSn || '').trim(),
                orderSn: String(item.orderSn || '').trim(),
                shopId: shop.shop_id,
                channel: ch,
                returnType: 'RETURN_REFUND',
                rawStatus: String(item.status || ''),
                reason: item.reason ?? null,
                refundAmount: Number(item.refundAmount ?? 0),
                eventTs: Number(item.updateTimeMs ?? item.createTimeMs ?? nowMs),
              });
              if (up.changed) upsertedLive++;
            }
          }
        } else if (ch === 'lazada' && typeof connector?.fetchReverseOrders === 'function') {
          const retRes = await connector.fetchReverseOrders(authCtx, {
            lookbackWindowMs: 14 * 24 * 3600 * 1000,
            pageSize: 30,
            nowMs,
          });
          if (!retRes?.ok) {
            errors.push(`${shop.shop_name}: ${retRes?.errorMessage || retRes?.errorCode || 'Lazada poll lỗi'}`);
          } else {
            for (const item of retRes.items ?? []) {
              const up = await this.upsertMarketplaceReturn(db, {
                returnId: String(item.reverseOrderId || '').trim(),
                orderSn: String(item.orderSn || '').trim(),
                shopId: shop.shop_id,
                channel: ch,
                returnType: classifyReturnType(String(item.status || ''), item.requestType || 'RETURN_REFUND'),
                rawStatus: String(item.status || ''),
                reason: item.reasonText ?? null,
                refundAmount: Number(item.refundAmount ?? 0),
                eventTs: Number(item.updateTimeMs ?? item.createTimeMs ?? nowMs),
              });
              if (up.changed) upsertedLive++;
            }
          }
        }
      } catch (err: any) {
        errors.push(`${shop.shop_name}: ${err?.message || 'Lỗi kết nối sàn'}`);
      }
    }

    const backfill = await this.syncReturnsFromExistingData(db, {
      allowedShopIds: params.allowedShopIds,
      shopId: params.shopId,
      nowMs,
    });

    return {
      polledShops,
      upsertedLive,
      upsertedFromLedger: backfill.upsertedFromLedger,
      upsertedFromOrders: backfill.upsertedFromOrders,
      errors,
    };
  }

  async listReturns(
    db: D1Database,
    params: {
      readonly allowedShopIds?: ReadonlyArray<string>;
      readonly shopId?: string;
      readonly channel?: string;
      readonly returnType?: string;
      readonly status?: string;
      readonly search?: string;
      readonly limit?: number;
      readonly offset?: number;
      readonly autoBackfill?: boolean;
    } = {}
  ): Promise<{
    readonly items: ReadonlyArray<ReturnOrderView>;
    readonly total: number;
    readonly counts: ReturnSummaryCounts;
  }> {
    const emptyCounts: ReturnSummaryCounts = {
      all: 0,
      failedDelivery: 0,
      returnRefund: 0,
      lost: 0,
      pending: 0,
      shipperReturned: 0,
      restocked: 0,
    };
    const scopedShopSet = params.allowedShopIds
      ? new Set(params.allowedShopIds.map((s) => String(s).trim()).filter(Boolean))
      : null;

    if (scopedShopSet && scopedShopSet.size === 0) {
      return { items: [], total: 0, counts: emptyCounts };
    }
    if (params.shopId && scopedShopSet && !scopedShopSet.has(params.shopId)) {
      return { items: [], total: 0, counts: emptyCounts };
    }

    const isInitialUnfilteredRead =
      !params.search &&
      (!params.returnType || params.returnType === 'all') &&
      (!params.status || params.status === 'all') &&
      (!params.offset || params.offset === 0);
    const nowMs = Date.now();
    const allowBackfillNow =
      params.autoBackfill === true &&
      isInitialUnfilteredRead &&
      nowMs - this.lastAutoBackfillAt > 60_000;
    if (allowBackfillNow) {
      this.lastAutoBackfillAt = nowMs;
      await this.syncReturnsFromExistingData(db, {
        allowedShopIds: params.allowedShopIds,
        shopId: params.shopId,
        nowMs,
      });
    }

    let rawRows: Array<{
      id: string;
      order_sn: string;
      shop_id: string;
      channel: string;
      return_type: string;
      return_status: string;
      tracking_number: string | null;
      reason: string | null;
      refund_amount: number;
      restocked: number;
      r2_video_key: string | null;
      created_at: number;
      updated_at: number;
    }> = [];

    if (params.shopId) {
      const res = await db
        .prepare(
          `SELECT id, order_sn, shop_id, channel, return_type, return_status, tracking_number, reason, refund_amount, restocked, r2_video_key, created_at, updated_at
           FROM return_orders
           WHERE shop_id = ?
           ORDER BY updated_at DESC
           LIMIT 200;`
        )
        .bind(params.shopId)
        .all<any>();
      rawRows = res.results ?? [];
    } else if (scopedShopSet && scopedShopSet.size > 0) {
      const ids = Array.from(scopedShopSet).slice(0, 20);
      const placeholders = ids.map(() => '?').join(', ');
      const res = await db
        .prepare(
          `SELECT id, order_sn, shop_id, channel, return_type, return_status, tracking_number, reason, refund_amount, restocked, r2_video_key, created_at, updated_at
           FROM return_orders
           WHERE shop_id IN (${placeholders})
           ORDER BY updated_at DESC
           LIMIT 200;`
        )
        .bind(...ids)
        .all<any>();
      rawRows = res.results ?? [];
    } else {
      const res = await db
        .prepare(
          `SELECT id, order_sn, shop_id, channel, return_type, return_status, tracking_number, reason, refund_amount, restocked, r2_video_key, created_at, updated_at
           FROM return_orders
           ORDER BY updated_at DESC
           LIMIT 200;`
        )
        .all<any>();
      rawRows = res.results ?? [];
    }

    const chFilter = params.channel && params.channel !== 'all' ? params.channel.trim().toLowerCase() : '';
    const channelFiltered = rawRows.filter((r) => !chFilter || String(r.channel || '').toLowerCase() === chFilter);

    const orderSns = Array.from(new Set(channelFiltered.map((r) => r.order_sn).filter(Boolean)));
    const ordersMap = await this.loadOrdersMap(db, orderSns);
    const orderIds = Array.from(
      new Set(
        Array.from(ordersMap.values())
          .map((o) => String(o.id || '').trim())
          .filter(Boolean)
      )
    );
    const [itemsMap, shopsMap] = await Promise.all([
      this.loadOrderItemsMap(db, orderIds),
      this.loadShopsMap(db),
    ]);

    const enriched: ReturnOrderView[] = channelFiltered.map((r) => {
      const ord = ordersMap.get(r.order_sn);
      const rawTracking = r.tracking_number || ord?.tracking_number || null;
      const tracking = rawTracking && isGenuineCarrierTracking(rawTracking) ? rawTracking : null;
      const parts = String(r.id || '').split(':');
      const returnSn = parts.length >= 4 && parts[0] === 'ret' ? parts.slice(3).join(':') : r.order_sn;
      const rType = (['FAILED_DELIVERY', 'RETURN_REFUND', 'LOST'].includes(r.return_type)
        ? r.return_type
        : 'RETURN_REFUND') as ReturnOrderType;
      const rStatus = (['PENDING', 'SHIPPER_RETURNED', 'RECEIVED', 'RESTOCKED', 'REJECTED'].includes(r.return_status)
        ? r.return_status
        : 'PENDING') as ReturnOrderStatus;
      return {
        id: r.id,
        return_sn: returnSn,
        order_sn: r.order_sn,
        shop_id: r.shop_id,
        shop_name: shopsMap.get(r.shop_id) || r.shop_id,
        channel: String(r.channel || '').toLowerCase(),
        return_type: rType,
        return_status: rStatus,
        ui_status: normalizeUiStatus({ return_type: rType, return_status: rStatus, restocked: Number(r.restocked || 0) }),
        tracking_number: tracking,
        shipping_carrier: ord?.shipping_carrier ?? null,
        buyer_name: ord?.buyer_name ?? null,
        order_status: ord?.status ?? null,
        total_amount: Number(ord?.total_amount ?? 0),
        refund_amount: Number(r.refund_amount ?? 0),
        reason: r.reason ?? null,
        restocked: Number(r.restocked ?? 0),
        r2_video_key: r.r2_video_key ?? null,
        items: itemsMap.get(r.order_sn) ?? [],
        created_at: Number(r.created_at || 0),
        updated_at: Number(r.updated_at || 0),
      };
    });

    const typeFilter = params.returnType && params.returnType !== 'all' ? params.returnType.trim().toUpperCase() : '';
    const statusFilter = params.status && params.status !== 'all' ? params.status.trim().toUpperCase() : '';
    const q = String(params.search || '').trim().toLowerCase();

    const searched = !q
      ? enriched
      : enriched.filter((row) => {
          if (row.order_sn.toLowerCase().includes(q)) return true;
          if (row.return_sn.toLowerCase().includes(q)) return true;
          if ((row.tracking_number || '').toLowerCase().includes(q)) return true;
          if ((row.reason || '').toLowerCase().includes(q)) return true;
          return row.items.some(
            (it) => it.sku.toLowerCase().includes(q) || it.item_name.toLowerCase().includes(q)
          );
        });

    const counts: ReturnSummaryCounts = {
      all: searched.length,
      failedDelivery: searched.filter((r) => r.return_type === 'FAILED_DELIVERY').length,
      returnRefund: searched.filter((r) => r.return_type === 'RETURN_REFUND').length,
      lost: searched.filter((r) => r.return_type === 'LOST').length,
      pending: searched.filter((r) => r.ui_status === 'PENDING').length,
      shipperReturned: searched.filter((r) => r.ui_status === 'SHIPPER_RETURNED').length,
      restocked: searched.filter((r) => r.ui_status === 'RESTOCKED' || r.ui_status === 'DAMAGED').length,
    };

    const filtered = searched.filter((r) => {
      if (typeFilter && r.return_type !== typeFilter) return false;
      if (statusFilter) {
        if (statusFilter === 'RESTOCKED' || statusFilter === 'RECEIVED') {
          if (r.ui_status !== 'RESTOCKED' && r.ui_status !== 'DAMAGED') return false;
        } else if (statusFilter === 'LOST') {
          if (r.return_type !== 'LOST' && r.ui_status !== 'LOST') return false;
        } else if (r.ui_status !== statusFilter) {
          return false;
        }
      }
      return true;
    });

    const limit = Math.max(1, Math.min(100, Number(params.limit || 50) || 50));
    const offset = Math.max(0, Number(params.offset || 0) || 0);
    return {
      items: filtered.slice(offset, offset + limit),
      total: filtered.length,
      counts,
    };
  }

  async confirmReturnReceipt(
    db: D1Database,
    ledgerService: InventoryLedgerService,
    params: {
      readonly returnId: string;
      readonly condition?: ReturnConditionInput;
      readonly note?: string | null;
      readonly operatorId: string;
      readonly allowedShopIds?: ReadonlyArray<string>;
      readonly shopId?: string;
    }
  ): Promise<{
    readonly ok: boolean;
    readonly reason?: 'NOT_FOUND' | 'FORBIDDEN_SHOP_SCOPE';
    readonly alreadyConfirmed?: boolean;
    readonly condition: ReturnConditionInput;
    readonly restockedSkus: ReadonlyArray<string>;
    readonly unmappedSkus: ReadonlyArray<string>;
    readonly item?: ReturnOrderView;
  }> {
    const cleanId = String(params.returnId || '').trim();
    if (!cleanId) {
      return { ok: false, reason: 'NOT_FOUND', condition: 'SELLABLE', restockedSkus: [], unmappedSkus: [] };
    }

    const row = await db
      .prepare('SELECT * FROM return_orders WHERE id = ? LIMIT 1;')
      .bind(cleanId)
      .first<any>();

    if (!row) {
      return { ok: false, reason: 'NOT_FOUND', condition: 'SELLABLE', restockedSkus: [], unmappedSkus: [] };
    }

    if (params.shopId && row.shop_id !== params.shopId) {
      return { ok: false, reason: 'FORBIDDEN_SHOP_SCOPE', condition: 'SELLABLE', restockedSkus: [], unmappedSkus: [] };
    }
    if (params.allowedShopIds && !params.allowedShopIds.includes(row.shop_id)) {
      return { ok: false, reason: 'FORBIDDEN_SHOP_SCOPE', condition: 'SELLABLE', restockedSkus: [], unmappedSkus: [] };
    }

    const condition: ReturnConditionInput = params.condition === 'DAMAGED' ? 'DAMAGED' : 'SELLABLE';
    if (row.return_status === 'RESTOCKED' || Number(row.restocked || 0) === 1 || row.return_status === 'RECEIVED') {
      const { items } = await this.listReturns(db, { shopId: row.shop_id, autoBackfill: false, limit: 200 });
      return {
        ok: true,
        alreadyConfirmed: true,
        condition: row.return_status === 'RECEIVED' ? 'DAMAGED' : 'SELLABLE',
        restockedSkus: [],
        unmappedSkus: [],
        item: items.find((i) => i.id === row.id),
      };
    }

    const nowMs = Date.now();
    const restockedSkus: string[] = [];
    const unmappedSkus: string[] = [];
    const trimmedNote = typeof params.note === 'string' && params.note.trim() ? params.note.trim().slice(0, 200) : '';
    const updatedReason = trimmedNote
      ? [row.reason ? String(row.reason).trim() : '', `[Kho: ${condition === 'DAMAGED' ? 'Hàng hỏng' : 'Đã kiểm tốt'} - ${trimmedNote}]`]
          .filter(Boolean)
          .join(' • ')
          .slice(0, MAX_RETURN_REASON_CHARS)
      : row.reason ?? null;

    if (condition === 'DAMAGED') {
      const dmgRes = await db
        .prepare(
          `UPDATE return_orders
           SET return_status = 'RECEIVED', restocked = 0, reason = ?, updated_at = ?
           WHERE id = ? AND return_status NOT IN ('RECEIVED', 'RESTOCKED') AND restocked = 0;`
        )
        .bind(updatedReason, nowMs, row.id)
        .run();
      if (Number((dmgRes as any)?.meta?.changes ?? 0) === 0) {
        const { items } = await this.listReturns(db, { shopId: row.shop_id, autoBackfill: false, limit: 200 });
        return {
          ok: true,
          alreadyConfirmed: true,
          condition: 'DAMAGED',
          restockedSkus: [],
          unmappedSkus: [],
          item: items.find((i) => i.id === row.id),
        };
      }
    } else {
      const ordersMap = await this.loadOrdersMap(db, [row.order_sn]);
      const ordId = ordersMap.get(row.order_sn)?.id || row.order_sn;
      const itemsMap = await this.loadOrderItemsMap(db, [ordId]);
      const orderItems = itemsMap.get(row.order_sn) ?? [];

      const aggregatedBySku = new Map<string, number>();
      for (const item of orderItems) {
        const cleanSku = String(item.sku || '').trim();
        const qty = Number(item.quantity || 0);
        if (!cleanSku || qty <= 0) continue;
        aggregatedBySku.set(cleanSku, (aggregatedBySku.get(cleanSku) ?? 0) + qty);
      }

      for (const [sku, quantity] of aggregatedBySku.entries()) {
        try {
          await ledgerService.restockReturnedOrder(db, {
            orderSn: row.order_sn,
            shopId: row.shop_id,
            channel: row.channel,
            items: [{ sku, quantity }],
            operatorId: params.operatorId,
            note: params.note
              ? `Nhận hoàn kho đơn #${row.order_sn}: ${params.note}`
              : `Xác nhận nhận hàng hoàn đơn #${row.order_sn}`,
          });
          restockedSkus.push(sku);
        } catch (err: any) {
          if (err instanceof InventoryLedgerError && err.code === 'SKU_NOT_FOUND') {
            unmappedSkus.push(sku);
          } else {
            throw err;
          }
        }
      }

      const sellRes = await db
        .prepare(
          `UPDATE return_orders
           SET return_status = 'RESTOCKED', restocked = 1, reason = ?, updated_at = ?
           WHERE id = ? AND return_status NOT IN ('RECEIVED', 'RESTOCKED') AND restocked = 0;`
        )
        .bind(updatedReason, nowMs, row.id)
        .run();
      if (Number((sellRes as any)?.meta?.changes ?? 0) === 0) {
        const { items } = await this.listReturns(db, { shopId: row.shop_id, autoBackfill: false, limit: 200 });
        return {
          ok: true,
          alreadyConfirmed: true,
          condition: 'SELLABLE',
          restockedSkus: [],
          unmappedSkus: [],
          item: items.find((i) => i.id === row.id),
        };
      }
    }

    await db
      .prepare(
        `INSERT INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
         VALUES (?, ?, 'RETURN_RECEIPT_CONFIRMED', 'RETURN_ORDER', ?, ?, ?);`
      )
      .bind(
        `aud_ret_${row.order_sn}_${nowMs}_${crypto.randomUUID().slice(0, 6)}`,
        params.operatorId || 'operator',
        row.id,
        `Xác nhận nhận hoàn đơn #${row.order_sn} (${condition}): cộng kho ${restockedSkus.length} SKU, chưa liên kết kho ${unmappedSkus.length} SKU.`,
        nowMs
      )
      .run();

    invalidateOrderReadCache(db, row.shop_id);

    const { items } = await this.listReturns(db, { shopId: row.shop_id, autoBackfill: false, limit: 200 });
    return {
      ok: true,
      alreadyConfirmed: false,
      condition,
      restockedSkus,
      unmappedSkus,
      item: items.find((i) => i.id === row.id),
    };
  }

  async batchConfirmReturnReceipt(
    db: D1Database,
    ledgerService: InventoryLedgerService,
    params: {
      readonly returnIds: ReadonlyArray<string>;
      readonly condition?: ReturnConditionInput;
      readonly note?: string | null;
      readonly operatorId: string;
      readonly allowedShopIds?: ReadonlyArray<string>;
      readonly shopId?: string;
    }
  ): Promise<{
    readonly ok: boolean;
    readonly reason?: 'EMPTY_RETURN_IDS' | 'TOO_MANY_RETURNS' | 'FORBIDDEN_SHOP_SCOPE';
    readonly condition: ReturnConditionInput;
    readonly confirmedCount: number;
    readonly alreadyConfirmedCount: number;
    readonly notFoundIds: ReadonlyArray<string>;
    readonly restockedSkus: ReadonlyArray<string>;
    readonly unmappedSkus: ReadonlyArray<string>;
    readonly results: ReadonlyArray<{
      readonly returnId: string;
      readonly ok: boolean;
      readonly alreadyConfirmed?: boolean;
      readonly restockedSkus: ReadonlyArray<string>;
      readonly unmappedSkus: ReadonlyArray<string>;
      readonly reason?: string;
    }>;
  }> {
    const condition: ReturnConditionInput = params.condition === 'DAMAGED' ? 'DAMAGED' : 'SELLABLE';
    const uniqueIds = Array.from(
      new Set((Array.isArray(params.returnIds) ? params.returnIds : []).map((x) => String(x || '').trim()).filter(Boolean))
    );
    const emptyBase = {
      condition,
      confirmedCount: 0,
      alreadyConfirmedCount: 0,
      notFoundIds: [] as string[],
      restockedSkus: [] as string[],
      unmappedSkus: [] as string[],
      results: [] as any[],
    };

    if (uniqueIds.length === 0) {
      return { ok: false, reason: 'EMPTY_RETURN_IDS', ...emptyBase };
    }
    if (uniqueIds.length > 50) {
      return { ok: false, reason: 'TOO_MANY_RETURNS', ...emptyBase };
    }

    const allowedSet =
      params.allowedShopIds !== undefined
        ? new Set(params.allowedShopIds.map((s) => String(s).trim()).filter(Boolean))
        : null;
    if (allowedSet && allowedSet.size === 0) {
      return { ok: false, reason: 'FORBIDDEN_SHOP_SCOPE', ...emptyBase };
    }
    const cleanShopId = params.shopId && params.shopId.trim() && params.shopId.trim() !== 'all' ? params.shopId.trim() : undefined;
    if (cleanShopId && allowedSet && !allowedSet.has(cleanShopId)) {
      return { ok: false, reason: 'FORBIDDEN_SHOP_SCOPE', ...emptyBase };
    }

    // Fail-closed pre-validation before any mutation
    for (let i = 0; i < uniqueIds.length; i += 30) {
      const chunk = uniqueIds.slice(i, i + 30);
      const ph = chunk.map(() => '?').join(', ');
      const preRes = await db
        .prepare(`SELECT id, shop_id FROM return_orders WHERE id IN (${ph});`)
        .bind(...chunk)
        .all<{ id: string; shop_id: string }>();
      for (const row of preRes.results ?? []) {
        if (cleanShopId && row.shop_id !== cleanShopId) {
          return { ok: false, reason: 'FORBIDDEN_SHOP_SCOPE', ...emptyBase };
        }
        if (allowedSet && !allowedSet.has(String(row.shop_id || '').trim())) {
          return { ok: false, reason: 'FORBIDDEN_SHOP_SCOPE', ...emptyBase };
        }
      }
    }

    let confirmedCount = 0;
    let alreadyConfirmedCount = 0;
    const notFoundIds: string[] = [];
    const restockedSkuSet = new Set<string>();
    const unmappedSkuSet = new Set<string>();
    const results: Array<{
      returnId: string;
      ok: boolean;
      alreadyConfirmed?: boolean;
      restockedSkus: ReadonlyArray<string>;
      unmappedSkus: ReadonlyArray<string>;
      reason?: string;
    }> = [];

    for (const rid of uniqueIds) {
      const single = await this.confirmReturnReceipt(db, ledgerService, {
        returnId: rid,
        condition,
        note: params.note,
        operatorId: params.operatorId,
        allowedShopIds: params.allowedShopIds,
        shopId: cleanShopId,
      });
      if (!single.ok) {
        if (single.reason === 'NOT_FOUND') notFoundIds.push(rid);
        results.push({ returnId: rid, ok: false, restockedSkus: [], unmappedSkus: [], reason: single.reason });
        continue;
      }
      if (single.alreadyConfirmed) alreadyConfirmedCount++;
      else confirmedCount++;
      for (const sku of single.restockedSkus) restockedSkuSet.add(sku);
      for (const sku of single.unmappedSkus) unmappedSkuSet.add(sku);
      results.push({
        returnId: rid,
        ok: true,
        alreadyConfirmed: single.alreadyConfirmed,
        restockedSkus: single.restockedSkus,
        unmappedSkus: single.unmappedSkus,
      });
    }

    return {
      ok: true,
      condition,
      confirmedCount,
      alreadyConfirmedCount,
      notFoundIds,
      restockedSkus: Array.from(restockedSkuSet),
      unmappedSkus: Array.from(unmappedSkuSet),
      results,
    };
  }

  private async loadOrdersMap(
    db: D1Database,
    orderSns: ReadonlyArray<string>
  ): Promise<Map<string, { id: string; order_sn: string; status: string; tracking_number: string | null; shipping_carrier: string | null; buyer_name: string | null; total_amount: number }>> {
    const map = new Map<string, any>();
    const unique = Array.from(new Set(orderSns.filter(Boolean)));
    for (let i = 0; i < unique.length; i += 30) {
      const chunk = unique.slice(i, i + 30);
      const ph = chunk.map(() => '?').join(', ');
      const res = await db
        .prepare(
          `SELECT id, order_sn, status, tracking_number, shipping_carrier, buyer_name, total_amount
           FROM orders
           WHERE order_sn IN (${ph});`
        )
        .bind(...chunk)
        .all<any>();
      for (const r of res.results ?? []) {
        map.set(r.order_sn, r);
      }
    }
    return map;
  }

  private async loadOrderItemsMap(
    db: D1Database,
    orderIds: ReadonlyArray<string>
  ): Promise<Map<string, ReturnOrderItemPreview[]>> {
    const map = new Map<string, ReturnOrderItemPreview[]>();
    const unique = Array.from(new Set(orderIds.filter(Boolean)));
    for (let i = 0; i < unique.length; i += 30) {
      const chunk = unique.slice(i, i + 30);
      const ph = chunk.map(() => '?').join(', ');
      const res = await db
        .prepare(
          `SELECT order_id, order_sn, sku, item_name, quantity, price, image_url
           FROM order_items
           WHERE order_id IN (${ph});`
        )
        .bind(...chunk)
        .all<any>();
      for (const r of res.results ?? []) {
        const list = map.get(r.order_sn) ?? [];
        list.push({
          sku: String(r.sku || ''),
          item_name: String(r.item_name || r.sku || ''),
          quantity: Number(r.quantity || 1),
          price: Number(r.price || 0),
          image_url: r.image_url ?? null,
        });
        map.set(r.order_sn, list);
      }
    }
    return map;
  }

  private async loadShopsMap(db: D1Database): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    const res = await db.prepare('SELECT shop_id, shop_name FROM shops LIMIT 50;').all<{ shop_id: string; shop_name: string }>();
    for (const s of res.results ?? []) {
      map.set(s.shop_id, s.shop_name || s.shop_id);
    }
    return map;
  }
}
