/**
 * OmiHub Returns Management Service (M5 Slice 2)
 * Separates Failed Delivery (Giao không thành công) vs Return/Refund (Trả hàng/Hoàn tiền) vs Lost/Damaged
 * backed by `return_orders`, polled Shopee/Lazada/TikTok return events, and idempotent inventory restock.
 */

import type { ConnectorRegistry } from '../../core/connector-registry.ts';
import type { ShopRecord } from '../auth/shop-credentials.service.ts';
import { TokenManagerService } from '../auth/token-manager.service.ts';
import type { InventoryLedgerService } from '../inventory/inventory-ledger.service.ts';
import { isGenuineCarrierTracking } from './order-metadata.util.ts';
import { invalidateOrderReadCache } from './order-read-cache.util.ts';
import type { OrderFinanceSummary } from './order-read-model.service.ts';
import { TikTokRemoteQueueService } from '../channels/tiktok/tiktok-remote-queue.service.ts';
import { TikTokBridgeService } from '../channels/tiktok/tiktok-bridge.service.ts';
import { OrderLogisticsTimelineService } from './order-logistics-timeline.service.ts';
import {
  batchEnrichReturnItemsWithProductCore,
  batchLoadFinanceCoreForReturns,
  deriveShipXanhReturnStage,
  detectFailedDeliveryFromOrderAndTimeline,
  hydrateReturnOrderIntoOrderCore,
  loadOrderItemsByOrderId,
  loadScopedOrdersMap,
  normalizeReturnReasonVi,
  type ReturnOrderItemPreview,
  type ShipXanhReturnStage,
} from './order-returns-core-enricher.ts';

export type { ReturnOrderItemPreview } from './order-returns-core-enricher.ts';

export type ReturnOrderType = 'FAILED_DELIVERY' | 'RETURN_REFUND' | 'LOST';
export type ReturnOrderStatus = 'PENDING' | 'SHIPPER_RETURNED' | 'RECEIVED' | 'RESTOCKED' | 'REJECTED';
export type ReturnConditionInput = 'SELLABLE' | 'DAMAGED';

export interface ReturnChannelCounts {
  readonly all: number;
  readonly shopee: number;
  readonly lazada: number;
  readonly tiktok: number;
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
  readonly reason_vi?: string | null;
  readonly finance_summary?: OrderFinanceSummary | null;
  readonly restocked: number;
  readonly restocked_ledger_count?: number;
  readonly restocked_ledger_qty?: number;
  readonly needs_restock_reconcile?: boolean;
  readonly r2_video_key: string | null;
  readonly items: ReadonlyArray<ReturnOrderItemPreview>;
  readonly created_at: number;
  readonly updated_at: number;
  readonly order_created_at?: number | null;
  readonly return_stage?: ShipXanhReturnStage;
  readonly tracking_events?: ReadonlyArray<{
    readonly timeMs: number;
    readonly title: string;
    readonly description: string;
  }>;
  readonly warehouse_status?: string | null;
  readonly print_count?: number | null;
}

export interface ReturnSummaryCounts {
  readonly all: number;
  readonly failedDelivery: number;
  readonly returnRefund: number;
  readonly lost: number;
  readonly pending: number;
  readonly requested?: number;
  readonly waitingShip?: number;
  readonly inTransit?: number;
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

/**
 * Repairs inflated/zero `order_event_ledger` timestamps AND trailing `:ts` inside `payload_hash`
 * (`ret:<reverseId>:<status>:<ts>`) so pruned or repaired returns never resurrect on future syncs.
 */
async function repairOrderEventLedgerTimestamps(
  db: D1Database,
  shopId: string,
  orderSn: string,
  targetTs: number
): Promise<void> {
  if (!(targetTs > 0)) return;
  const safeTarget = Math.trunc(targetTs);
  try {
    const ledgerRes = await db
      .prepare('SELECT event_id, payload_hash, event_ts FROM order_event_ledger WHERE shop_id = ? AND order_sn = ?;')
      .bind(shopId, orderSn)
      .all<{ event_id: string; payload_hash: string | null; event_ts: number }>();

    for (const row of ledgerRes.results ?? []) {
      const curTs = Number(row.event_ts || 0);
      const hashStr = String(row.payload_hash || '').trim();
      let nextHash = row.payload_hash ?? null;
      let hashChanged = false;
      if (hashStr.startsWith('ret:')) {
        const parts = hashStr.split(':');
        if (parts.length >= 3) {
          const suffixTs = Number(parts[parts.length - 1]);
          if (!Number.isFinite(suffixTs) || suffixTs <= 0 || suffixTs > safeTarget) {
            parts[parts.length - 1] = String(safeTarget);
            nextHash = parts.join(':');
            hashChanged = nextHash !== row.payload_hash;
          }
        }
      }
      const tsNeedsRepair = curTs <= 0 || curTs > safeTarget;
      if (!tsNeedsRepair && !hashChanged) continue;
      const nextTs = tsNeedsRepair ? safeTarget : curTs;
      await db
        .prepare('UPDATE order_event_ledger SET event_ts = ?, payload_hash = ? WHERE event_id = ? AND shop_id = ?;')
        .bind(nextTs, nextHash, row.event_id, shopId)
        .run();
    }
  } catch {
    // Minimal test DB stubs without order_event_ledger safely ignore ledger timestamp repair.
  }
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
      readonly createdAtTs?: number | null;
      readonly eventTs?: number | null;
      readonly authoritativeEventTs?: boolean;
      readonly repairTimestamps?: boolean;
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
    const validEventTs =
      Number.isFinite(Number(params.eventTs)) && Number(params.eventTs) > 0
        ? Math.trunc(Number(params.eventTs))
        : 0;
    const validCreatedTs =
      Number.isFinite(Number(params.createdAtTs)) && Number(params.createdAtTs) > 0
        ? Math.trunc(Number(params.createdAtTs))
        : validEventTs;
    const isAuthoritative = params.authoritativeEventTs === true ? 1 : 0;
    const isRepair = params.repairTimestamps === true ? 1 : 0;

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
          validCreatedTs,
          validEventTs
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
           created_at = CASE
             WHEN ? = 1 AND ? > 0 THEN ?
             WHEN ? = 1 AND ? > 0 AND (return_orders.created_at <= 0 OR ? < return_orders.created_at) THEN ?
             WHEN return_orders.created_at <= 0 AND ? > 0 THEN ?
             ELSE return_orders.created_at
           END,
           updated_at = CASE
             WHEN ? = 1 AND ? > 0 THEN ?
             WHEN ? = 1 AND ? > 0 THEN CASE
               WHEN return_orders.return_status IN ('RECEIVED', 'RESTOCKED') OR return_orders.restocked = 1
                 THEN CASE WHEN return_orders.updated_at > 0 THEN return_orders.updated_at ELSE ? END
               ELSE ?
             END
             WHEN ? > 0 THEN MAX(return_orders.updated_at, ?)
             ELSE return_orders.updated_at
           END;`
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
        validCreatedTs,
        validEventTs,
        isRepair,
        validCreatedTs,
        validCreatedTs,
        isAuthoritative,
        validCreatedTs,
        validCreatedTs,
        validCreatedTs,
        validCreatedTs,
        validCreatedTs,
        isRepair,
        validEventTs,
        validEventTs,
        isAuthoritative,
        validEventTs,
        validEventTs,
        validEventTs,
        validEventTs,
        validEventTs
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

    const ordersByShopSn = await loadScopedOrdersMap(
      db,
      ledgerRows.map((r) => ({ shop_id: r.shop_id, order_sn: r.order_sn }))
    );

    const cutoffMs = nowMs - 45 * 24 * 3600 * 1000;
    const seenLedgerReturnOrders = new Set<string>();
    for (const row of ledgerRows) {
      const parsed = parseLedgerPayloadMeta(row.event_id, row.payload_hash);
      const ord = ordersByShopSn.get(`${row.shop_id}\0${row.order_sn}`);
      const rowEventTs = Number(row.event_ts) || 0;
      const effectiveEventTs =
        parsed.eventTs != null && parsed.eventTs > 0 && rowEventTs > 0
          ? Math.min(parsed.eventTs, rowEventTs)
          : (parsed.eventTs ?? rowEventTs);
      const ordCreatedAt = Number(ord?.created_at || 0);
      if (effectiveEventTs > 0 && effectiveEventTs < cutoffMs) {
        continue;
      }
      if (ordCreatedAt > 0 && ordCreatedAt < cutoffMs && (parsed.eventTs == null || effectiveEventTs < cutoffMs)) {
        continue;
      }
      // Pre-R4 poisoned ledger rows stamped with a recent poll timestamp (in event_ts or payload_hash)
      // cannot belong to an ancient (>45d) order with >90 days between order creation and return timestamp.
      if (
        ordCreatedAt > 0 &&
        ordCreatedAt < cutoffMs &&
        effectiveEventTs > 0 &&
        effectiveEventTs - ordCreatedAt > 90 * 24 * 3600 * 1000
      ) {
        continue;
      }
      // Block legacy pre-R4 Lazada ledger entries (non-zero fake poll event_ts without parsed authoritative ts)
      // when order creation time is missing or stale (>45d), while preserving honest event_ts = 0 entries.
      if (
        String(row.channel || '').toLowerCase() === 'lazada' &&
        parsed.eventTs == null &&
        rowEventTs > 0 &&
        (!ord || ordCreatedAt <= 0 || ordCreatedAt < cutoffMs)
      ) {
        continue;
      }

      seenLedgerReturnOrders.add(`${row.shop_id}\0${row.order_sn}`);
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
        createdAtTs: ordCreatedAt > 0 ? ordCreatedAt : effectiveEventTs,
        eventTs: effectiveEventTs,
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

    let hasOrdersPrintCount = false;
    try {
      const pragma = await db.prepare('PRAGMA table_info(orders);').all<{ name: string }>();
      hasOrdersPrintCount = (pragma.results ?? []).some(
        (c) => String(c.name || '').trim().toLowerCase() === 'print_count'
      );
    } catch {
      hasOrdersPrintCount = false;
    }
    const timelineService = new OrderLogisticsTimelineService();

    for (const sId of targetShopIds) {
      const ordRes = await db
        .prepare(
          `SELECT order_sn, shop_id, channel, status, tracking_number, total_amount, created_at, updated_at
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
          created_at: number;
          updated_at: number;
        }>();

      const rawOrdRows = ordRes.results ?? [];
      const candidateSns = rawOrdRows
        .map((o) => String(o.order_sn || '').trim())
        .filter((sn) => sn && !seenLedgerReturnOrders.has(`${sId}\0${sn}`));
      const existingRetOrderSns = new Set<string>();
      if (candidateSns.length > 0) {
        const snPh = candidateSns.map(() => '?').join(', ');
        const existingRetRes = await db
          .prepare(`SELECT order_sn FROM return_orders WHERE shop_id = ? AND order_sn IN (${snPh});`)
          .bind(sId, ...candidateSns)
          .all<{ order_sn: string }>();
        for (const r of existingRetRes.results ?? []) {
          if (r.order_sn) existingRetOrderSns.add(r.order_sn);
        }
      }

      for (const ord of rawOrdRows) {
        if (seenLedgerReturnOrders.has(`${ord.shop_id}\0${ord.order_sn}`) || existingRetOrderSns.has(ord.order_sn)) continue;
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
          createdAtTs: Number(ord.created_at || 0),
          eventTs: Number(ord.updated_at || ord.created_at || 0),
          insertOnly: true,
        });
        if (up.changed) {
          existingRetOrderSns.add(ord.order_sn);
          upsertedFromOrders++;
        }
      }

      // 2b. Shipped/packed CANCELLED orders (e.g. Shopee Giao không thành công with tracking & carrier failure/return events)
      try {
        const printColSql = hasOrdersPrintCount ? ', print_count' : '';
        const cancRes = await db
          .prepare(
            `SELECT id, order_sn, shop_id, channel, status, warehouse_status, tracking_number, total_amount, created_at, updated_at${printColSql}
               FROM orders
              WHERE shop_id = ? AND created_at >= ?
                AND status = 'CANCELLED'
                AND tracking_number IS NOT NULL
                AND TRIM(tracking_number) != ''
              ORDER BY created_at DESC
              LIMIT 100;`
          )
          .bind(sId, cutoffMs)
          .all<any>();

        const rawCancRows = (cancRes.results ?? []).filter((o: any) => {
          const sn = String(o.order_sn || '').trim();
          return sn && !seenLedgerReturnOrders.has(`${sId}\0${sn}`) && !existingRetOrderSns.has(sn);
        });

        if (rawCancRows.length > 0) {
          const cancSns = rawCancRows.map((o: any) => String(o.order_sn).trim());
          for (let i = 0; i < cancSns.length; i += 40) {
            const batch = cancSns.slice(i, i + 40);
            const cancSnPh = batch.map(() => '?').join(', ');
            const exCancRet = await db
              .prepare(`SELECT order_sn FROM return_orders WHERE shop_id = ? AND order_sn IN (${cancSnPh});`)
              .bind(sId, ...batch)
              .all<{ order_sn: string }>();
            for (const r of exCancRet.results ?? []) {
              if (r.order_sn) existingRetOrderSns.add(r.order_sn);
            }
          }

          const remainingCanc = rawCancRows.filter(
            (o: any) => !existingRetOrderSns.has(String(o.order_sn || '').trim())
          );
          if (remainingCanc.length > 0) {
            const timelineMap = await timelineService.getTimelinesByOrderIds(
              db,
              remainingCanc.map((o: any) => String(o.id || '').trim()).filter(Boolean),
              { previewLimit: 5, shopId: sId }
            );
            for (const ord of remainingCanc) {
              const tl = timelineMap.get(String(ord.id || '').trim()) ?? null;
              const detection = detectFailedDeliveryFromOrderAndTimeline(ord, tl);
              if (!detection.matched) continue;
              const up = await this.upsertMarketplaceReturn(db, {
                orderSn: ord.order_sn,
                shopId: ord.shop_id,
                channel: ord.channel,
                returnType: detection.returnType,
                returnStatus: detection.returnStatus,
                trackingNumber: ord.tracking_number,
                reason: detection.reason,
                refundAmount: Number(ord.total_amount ?? 0),
                createdAtTs: Number(ord.created_at || 0),
                eventTs: detection.eventTs,
                insertOnly: true,
              });
              if (up.changed) {
                existingRetOrderSns.add(ord.order_sn);
                upsertedFromOrders++;
              }
            }
          }
        }
      } catch {
        // Minimal test stubs without optional columns safely skip cancelled-tracking probe.
      }

      try {
        const finRes = await db
          .prepare(
            `SELECT f.order_sn, f.shop_id, f.channel, f.source_refund_vnd, f.updated_at,
                    o.tracking_number, o.total_amount, o.created_at AS order_created_at
               FROM order_financials f
               LEFT JOIN orders o ON o.shop_id = f.shop_id AND o.order_sn = f.order_sn
              WHERE f.shop_id = ? AND ABS(COALESCE(f.source_refund_vnd, 0)) > 0
              ORDER BY f.updated_at DESC
              LIMIT 50;`
          )
          .bind(sId)
          .all<{
            order_sn: string;
            shop_id: string;
            channel: string;
            source_refund_vnd: number;
            updated_at: number;
            tracking_number: string | null;
            total_amount: number | null;
            order_created_at: number | null;
          }>();
        const finRows = finRes.results ?? [];
        const finCandidateSns = finRows
          .map((f) => String(f.order_sn || '').trim())
          .filter((sn) => sn && !seenLedgerReturnOrders.has(`${sId}\0${sn}`));
        const existingFinRetSns = new Set<string>();
        if (finCandidateSns.length > 0) {
          const snPh = finCandidateSns.map(() => '?').join(', ');
          const exFinRes = await db
            .prepare(`SELECT order_sn FROM return_orders WHERE shop_id = ? AND order_sn IN (${snPh});`)
            .bind(sId, ...finCandidateSns)
            .all<{ order_sn: string }>();
          for (const r of exFinRes.results ?? []) {
            if (r.order_sn) existingFinRetSns.add(r.order_sn);
          }
        }
        for (const fin of finRows) {
          const finSn = String(fin.order_sn || '').trim();
          if (!finSn || seenLedgerReturnOrders.has(`${fin.shop_id}\0${finSn}`) || existingFinRetSns.has(finSn)) continue;
          const refundVnd = Math.round(Math.abs(Number(fin.source_refund_vnd || 0))) || Math.round(Number(fin.total_amount || 0));
          const up = await this.upsertMarketplaceReturn(db, {
            orderSn: finSn,
            shopId: fin.shop_id,
            channel: fin.channel,
            returnType: 'RETURN_REFUND',
            returnStatus: 'SHIPPER_RETURNED',
            trackingNumber: fin.tracking_number ?? null,
            refundAmount: refundVnd,
            createdAtTs: Number(fin.order_created_at || fin.updated_at || 0),
            eventTs: Number(fin.updated_at || fin.order_created_at || 0),
            insertOnly: true,
          });
          if (up.changed) {
            existingFinRetSns.add(finSn);
            upsertedFromOrders++;
          }
        }
      } catch {
        // Minimal unit-test DB stubs without order_financials safely ignore Finance Core backfill.
      }
    }

    return { upsertedFromLedger, upsertedFromOrders };
  }

  /**
   * Immediately projects an accepted marketplace order webhook (`RETURNED` / `REFUNDED` / `CANCELLED`
   * with carrier failed-delivery signal) into `return_orders` so dashboards update in realtime.
   */
  async syncReturnFromWebhookEvent(
    db: D1Database,
    params: {
      readonly shopId: string;
      readonly channel: string;
      readonly orderSn: string;
      readonly status: string;
      readonly trackingNumber?: string | null;
      readonly totalAmount?: number | null;
      readonly eventTs?: number | null;
      readonly orderCreatedAt?: number | null;
      readonly timelineService?: OrderLogisticsTimelineService | null;
    }
  ): Promise<{ readonly matched: boolean; readonly changed: boolean; readonly returnType?: ReturnOrderType }> {
    const st = String(params.status || '').trim().toUpperCase();
    if (!st || !params.shopId || !params.orderSn) {
      return { matched: false, changed: false };
    }

    const directReturnStatuses = new Set([
      'RETURNED',
      'REFUNDED',
      'TO_RETURN',
      'RETURN_REQUESTED',
      'REVERSE_APPROVED',
      'REVERSE_ORDER',
      'FAILED_DELIVERY',
      'DELIVERY_FAILED',
      'LOST_BY_3PL',
      'DAMAGED_BY_3PL',
    ]);

    if (directReturnStatuses.has(st)) {
      const returnType = classifyReturnType(st);
      const returnStatus = mapMarketplaceReturnToStatus(st);
      const eventTs = params.eventTs && params.eventTs > 0 ? Math.trunc(params.eventTs) : null;
      const up = await this.upsertMarketplaceReturn(db, {
        orderSn: params.orderSn,
        shopId: params.shopId,
        channel: params.channel,
        returnType,
        returnStatus,
        rawStatus: st,
        trackingNumber: params.trackingNumber ?? null,
        refundAmount: Number(params.totalAmount ?? 0) || 0,
        createdAtTs: params.orderCreatedAt ?? null,
        eventTs,
        authoritativeEventTs: Boolean(eventTs),
      });
      return { matched: true, changed: up.changed, returnType };
    }

    if (st === 'CANCELLED' || st === 'CANCELED') {
      try {
        let hasPrintCol = false;
        try {
          const pragma = await db.prepare('PRAGMA table_info(orders);').all<{ name: string }>();
          hasPrintCol = (pragma.results ?? []).some(
            (c) => String(c.name || '').trim().toLowerCase() === 'print_count'
          );
        } catch {
          hasPrintCol = false;
        }
        const printColSql = hasPrintCol ? ', print_count' : '';
        const ord = await db
          .prepare(
            `SELECT id, order_sn, shop_id, channel, status, warehouse_status, tracking_number, total_amount, created_at, updated_at${printColSql}
               FROM orders
              WHERE shop_id = ? AND order_sn = ?
              LIMIT 1;`
          )
          .bind(params.shopId, params.orderSn)
          .first<any>();
        if (!ord) return { matched: false, changed: false };

        const mergedOrder = {
          ...ord,
          tracking_number: ord.tracking_number || params.trackingNumber || null,
        };
        const tlSvc = params.timelineService ?? new OrderLogisticsTimelineService();
        const timelineMap = ord.id
          ? await tlSvc.getTimelinesByOrderIds(db, [String(ord.id)], { previewLimit: 5, shopId: params.shopId })
          : new Map();
        const tl = ord.id ? timelineMap.get(String(ord.id)) ?? null : null;
        const detection = detectFailedDeliveryFromOrderAndTimeline(mergedOrder, tl);
        if (!detection.matched) return { matched: false, changed: false };

        const up = await this.upsertMarketplaceReturn(db, {
          orderSn: ord.order_sn,
          shopId: ord.shop_id,
          channel: ord.channel || params.channel,
          returnType: detection.returnType,
          returnStatus: detection.returnStatus,
          trackingNumber: mergedOrder.tracking_number,
          reason: detection.reason,
          refundAmount: Number(ord.total_amount ?? params.totalAmount ?? 0) || 0,
          createdAtTs: Number(ord.created_at || params.orderCreatedAt || 0) || null,
          eventTs: detection.eventTs || params.eventTs || 0,
          insertOnly: true,
        });
        return { matched: true, changed: up.changed, returnType: detection.returnType };
      } catch {
        return { matched: false, changed: false };
      }
    }

    return { matched: false, changed: false };
  }

  /**
   * Manually triggers live marketplace returns polling (`fetchReturnList` / `fetchReverseOrders`),
   * enqueues bounded TikTok Seller Center `SYNC_RETURNS`, plus existing data backfill.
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
    readonly tiktokQueuedShops: number;
    readonly tiktokBridgeStatus: {
      readonly queuedShops: ReadonlyArray<string>;
      readonly bridgeOnlineShops: ReadonlyArray<string>;
      readonly offlineOrStaleShops: ReadonlyArray<string>;
      readonly reauthShops: ReadonlyArray<string>;
    };
    readonly upsertedLive: number;
    readonly upsertedFromLedger: number;
    readonly upsertedFromOrders: number;
    readonly hydratedOrders: number;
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
    const activeScopedShops = (shopsRes.results ?? []).filter((shop) => {
      if (params.shopId && shop.shop_id !== params.shopId) return false;
      if (scopedShopSet && !scopedShopSet.has(shop.shop_id)) return false;
      return (shop.environment || 'live').toLowerCase() !== 'test';
    });
    const candidateShops = activeScopedShops.filter((shop) => {
      const ch = String(shop.channel || '').toLowerCase();
      return ch === 'shopee' || ch === 'lazada';
    });
    const candidateTiktokShops = activeScopedShops.filter(
      (shop) => String(shop.channel || '').toLowerCase() === 'tiktok'
    );

    let polledShops = 0;
    let upsertedLive = 0;
    let hydratedOrders = 0;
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
            maxPages: 2,
            nowMs,
          });
          const byOrderSn = new Map<string, any>();
          if (!retRes?.ok) {
            errors.push(`${shop.shop_name}: ${retRes?.errorMessage || retRes?.errorCode || 'Shopee poll lỗi'}`);
          } else {
            for (const item of retRes.items ?? []) {
              const sn = String(item.orderSn || '').trim();
              if (sn) byOrderSn.set(sn, item);
              const reasonCombined = normalizeReturnReasonVi(item.reason ?? null, item.textReason ?? null);
              const authEventTs = Number(item.updateTimeMs ?? item.createTimeMs ?? 0) || null;
              const up = await this.upsertMarketplaceReturn(db, {
                returnId: String(item.returnSn || '').trim(),
                orderSn: sn,
                shopId: shop.shop_id,
                channel: ch,
                returnType: 'RETURN_REFUND',
                rawStatus: String(item.status || ''),
                trackingNumber: item.trackingNumber ?? null,
                reason: reasonCombined ?? item.reason ?? null,
                refundAmount: Number(item.refundAmount ?? 0),
                createdAtTs: Number(item.createTimeMs ?? 0) || null,
                eventTs: authEventTs,
                authoritativeEventTs: Boolean(authEventTs),
              });
              if (up.changed) upsertedLive++;
            }
          }
          hydratedOrders += await this.hydrateMissingShopReturnOrders(db, {
            shopId: shop.shop_id,
            channel: 'shopee',
            connector,
            authCtx,
            polledByOrderSn: byOrderSn,
          });
        } else if (ch === 'lazada' && typeof connector?.fetchReverseOrders === 'function') {
          const lookbackWindowMs = 45 * 24 * 3600 * 1000;
          const cutoffMs = nowMs - lookbackWindowMs;
          const retRes = await connector.fetchReverseOrders(authCtx, {
            lookbackWindowMs,
            pageSize: 30,
            maxPages: 2,
            nowMs,
          });
          const byOrderSn = new Map<string, any>();
          if (!retRes?.ok) {
            errors.push(`${shop.shop_name}: ${retRes?.errorMessage || retRes?.errorCode || 'Lazada poll lỗi'}`);
          } else {
            const rawPolledItems: any[] = retRes.items ?? [];
            const needsTsResolveSns = rawPolledItems
              .filter((item) => !item.updateTimeMs && !item.createTimeMs && !item.tradeOrderCreateTimeMs)
              .map((item) => String(item.orderSn || '').trim())
              .filter(Boolean);
            let resolvedMetaBySn = new Map<string, any>();
            if (
              needsTsResolveSns.length > 0 &&
              typeof connector?.fetchOrdersItemsBatchForHydration === 'function'
            ) {
              try {
                const tsBatch = await connector.fetchOrdersItemsBatchForHydration(authCtx, needsTsResolveSns, {
                  detailFetchLimit: 0,
                });
                if (tsBatch?.orderMetaByOrderId instanceof Map) {
                  resolvedMetaBySn = tsBatch.orderMetaByOrderId;
                }
              } catch {
                // Keep fail-soft if timestamp backfill batch call errors
              }
            }

            for (const item of rawPolledItems) {
              const sn = String(item.orderSn || '').trim();
              const resolvedMeta = sn ? resolvedMetaBySn.get(sn) : undefined;
              const resolvedCreatedMs =
                Number(item.createTimeMs ?? item.tradeOrderCreateTimeMs ?? resolvedMeta?.createdAtMs ?? 0) || null;
              const resolvedEventMs =
                Number(
                  item.updateTimeMs ??
                    item.createTimeMs ??
                    item.tradeOrderCreateTimeMs ??
                    resolvedMeta?.updatedAtMs ??
                    resolvedMeta?.createdAtMs ??
                    0
                ) || null;
              if (resolvedEventMs !== null && resolvedEventMs < cutoffMs) {
                continue;
              }
              if (sn) {
                byOrderSn.set(sn, {
                  ...item,
                  createTimeMs: item.createTimeMs ?? resolvedCreatedMs,
                  updateTimeMs: item.updateTimeMs ?? resolvedEventMs,
                });
              }
              const up = await this.upsertMarketplaceReturn(db, {
                returnId: String(item.reverseOrderId || '').trim(),
                orderSn: sn,
                shopId: shop.shop_id,
                channel: ch,
                returnType: classifyReturnType(String(item.status || ''), item.requestType || 'RETURN_REFUND'),
                rawStatus: String(item.status || ''),
                trackingNumber: item.trackingNumber ?? null,
                reason: item.reasonText ?? null,
                refundAmount: Number(item.refundAmount ?? 0),
                createdAtTs: resolvedCreatedMs,
                eventTs: resolvedEventMs,
                authoritativeEventTs: Boolean(resolvedEventMs),
              });
              if (up.changed) upsertedLive++;
            }
          }
          hydratedOrders += await this.hydrateMissingShopReturnOrders(db, {
            shopId: shop.shop_id,
            channel: 'lazada',
            connector,
            authCtx,
            polledByOrderSn: byOrderSn,
          });
        }
      } catch (err: any) {
        errors.push(`${shop.shop_name}: ${err?.message || 'Lỗi kết nối sàn'}`);
      }
    }

    let tiktokQueuedShops = 0;
    const queuedShops: string[] = [];
    const bridgeOnlineShops: string[] = [];
    const offlineOrStaleShops: string[] = [];
    const reauthShops: string[] = [];
    if (candidateTiktokShops.length > 0) {
      const tiktokQueue = new TikTokRemoteQueueService();
      const tiktokBridge = new TikTokBridgeService();
      for (const shop of candidateTiktokShops) {
        try {
          const bStatus = await tiktokBridge.getStatus(db, shop.shop_id, nowMs).catch(() => null);
          const effStatus = String(bStatus?.effectiveStatus || '');
          if (effStatus === 'REAUTH_REQUIRED' || effStatus === 'SESSION_EXPIRED') {
            reauthShops.push(shop.shop_id);
          } else if (bStatus && (effStatus === 'CONNECTED_VERIFIED' || effStatus === 'SYNCING_READ_ONLY')) {
            bridgeOnlineShops.push(shop.shop_id);
          } else {
            offlineOrStaleShops.push(shop.shop_id);
          }
          await tiktokQueue.enqueueCommand(db, {
            shopId: shop.shop_id,
            type: 'SYNC_RETURNS',
            mode: 'HEAD',
            maxPages: 2,
            limit: 40,
            requestedBy: 'returns-sync',
            requestedFrom: 'order-returns-service',
            now: nowMs,
          });
          tiktokQueuedShops++;
          queuedShops.push(shop.shop_id);
        } catch (err: any) {
          const code = String(err?.code || '');
          if (code === 'COMMAND_ALREADY_ACTIVE') {
            tiktokQueuedShops++;
            queuedShops.push(shop.shop_id);
          } else {
            errors.push(`${shop.shop_name}: ${err?.message || 'Không thể xếp hàng đồng bộ hoàn TikTok'}`);
          }
        }
      }
    }

    const backfill = await this.syncReturnsFromExistingData(db, {
      allowedShopIds: params.allowedShopIds,
      shopId: params.shopId,
      nowMs,
    });

    invalidateOrderReadCache(db);

    return {
      polledShops,
      tiktokQueuedShops,
      tiktokBridgeStatus: {
        queuedShops,
        bridgeOnlineShops,
        offlineOrStaleShops,
        reauthShops,
      },
      upsertedLive,
      upsertedFromLedger: backfill.upsertedFromLedger,
      upsertedFromOrders: backfill.upsertedFromOrders,
      hydratedOrders,
      errors,
    };
  }

  /**
   * Hydrates return orders whose Order Core rows (`orders` / `order_items`) are absent or incomplete
   * directly into the canonical `orders` & `order_items` tables.
   */
  private async hydrateMissingShopReturnOrders(
    db: D1Database,
    params: {
      readonly shopId: string;
      readonly channel: 'shopee' | 'lazada';
      readonly connector: any;
      readonly authCtx: any;
      readonly polledByOrderSn: ReadonlyMap<string, any>;
    }
  ): Promise<number> {
    const existingRet = await db
      .prepare(
        `SELECT order_sn
           FROM return_orders
          WHERE shop_id = ? AND channel = ?
          ORDER BY updated_at DESC
          LIMIT 60;`
      )
      .bind(params.shopId, params.channel)
      .all<{ order_sn: string }>();

    const candidateSns = Array.from(
      new Set([
        ...(existingRet.results ?? []).map((r) => String(r.order_sn || '').trim()),
        ...Array.from(params.polledByOrderSn.keys()),
      ].filter(Boolean))
    ).slice(0, 60);

    if (candidateSns.length === 0) return 0;

    const existingOrders = await loadScopedOrdersMap(
      db,
      candidateSns.map((sn) => ({ shop_id: params.shopId, order_sn: sn }))
    );
    const existingItems = await loadOrderItemsByOrderId(
      db,
      Array.from(existingOrders.values()).map((o) => o.id)
    );

    const missingSns: string[] = [];
    for (const sn of candidateSns) {
      const ord = existingOrders.get(`${params.shopId}\0${sn}`);
      const items = ord ? (existingItems.get(ord.id) ?? []) : [];
      const lacksMediaAndPrice =
        items.length > 0 && items.every((it) => !it.image_url && Number(it.price || 0) <= 0);
      if (!ord || items.length === 0 || lacksMediaAndPrice || !ord.tracking_number) {
        missingSns.push(sn);
      }
    }

    if (missingSns.length === 0) return 0;

    let hydratedCount = 0;
    if (params.channel === 'lazada') {
      const batch =
        typeof params.connector?.fetchOrdersItemsBatchForHydration === 'function'
          ? await params.connector.fetchOrdersItemsBatchForHydration(params.authCtx, missingSns, {
              detailFetchLimit: 6,
            })
          : { ok: false, itemsByOrderId: new Map(), orderMetaByOrderId: new Map() };

      for (const sn of missingSns) {
        const fetchedItems = batch.itemsByOrderId?.get(sn) ?? [];
        const meta = batch.orderMetaByOrderId?.get(sn);
        const polled = params.polledByOrderSn.get(sn);
        const polledItems: any[] = Array.isArray(polled?.items) ? polled.items : [];

        const normalizedItems =
          fetchedItems.length > 0
            ? fetchedItems.map((it: any) => ({
                sku: String(it.sku || it.orderItemId || 'NOSKU'),
                itemName: String(it.name || it.sku || 'Lazada Item'),
                quantity: 1,
                price: Number(it.paidPrice || it.itemPrice || 0),
                imageUrl: it.productMainImage || null,
                marketplaceItemId: it.productId || null,
                marketplaceVariantId: it.skuId || null,
              }))
            : polledItems.map((it: any) => ({
                sku: String(it.sku || 'NOSKU'),
                itemName: String(it.itemName || it.sku || 'Lazada Item'),
                quantity: Number(it.quantity || 1),
                price: Number(it.unitPrice || 0),
                imageUrl: it.imageUrl || null,
                marketplaceItemId: it.marketplaceItemId || null,
                marketplaceVariantId: it.marketplaceVariantId || null,
              }));

        const firstFetched = fetchedItems[0];
        const firstPolledItem = polledItems[0];
        const resolvedTracking =
          firstFetched?.trackingCode || polled?.trackingNumber || firstPolledItem?.trackingNumber || null;
        const resolvedCarrier =
          firstFetched?.shipmentProvider || polled?.shippingCarrier || firstPolledItem?.shippingCarrier || null;
        const resolvedBuyer = meta?.buyerName || polled?.buyerName || null;
        const resolvedAmount =
          (meta?.totalAmount && meta.totalAmount > 0 ? meta.totalAmount : null) ??
          (polled?.refundAmount && polled.refundAmount > 0 ? polled.refundAmount : null) ??
          normalizedItems.reduce((s: number, it: any) => s + Number(it.price || 0) * Number(it.quantity || 1), 0);

        if (normalizedItems.length === 0 && !resolvedTracking && !resolvedBuyer && resolvedAmount <= 0) {
          continue;
        }

        const hy = await hydrateReturnOrderIntoOrderCore(db, {
          channel: 'lazada',
          shopId: params.shopId,
          orderSn: sn,
          status: meta?.status || polled?.status || 'RETURNED',
          totalAmount: resolvedAmount,
          buyerName: resolvedBuyer,
          trackingNumber: resolvedTracking,
          shippingCarrier: resolvedCarrier,
          paymentMethod: meta?.paymentMethod ?? null,
          createdAtMs: meta?.createdAtMs ?? polled?.createTimeMs ?? polled?.tradeOrderCreateTimeMs ?? null,
          updatedAtMs: meta?.updatedAtMs ?? polled?.updateTimeMs ?? polled?.createTimeMs ?? null,
          items: normalizedItems,
        });
        if (hy.hydratedItems > 0 || hy.orderCreated) hydratedCount++;

        if (resolvedTracking && isGenuineCarrierTracking(resolvedTracking, sn)) {
          await db
            .prepare(
              `UPDATE return_orders
                  SET tracking_number = COALESCE(tracking_number, ?)
                WHERE shop_id = ? AND order_sn = ?;`
            )
            .bind(String(resolvedTracking).trim(), params.shopId, sn)
            .run();
        }
      }
    } else if (params.channel === 'shopee') {
      const payloads: ReadonlyArray<any> =
        typeof params.connector?.fetchOrdersForReturnHydration === 'function'
          ? await params.connector.fetchOrdersForReturnHydration(params.authCtx, missingSns)
          : [];
      const payloadBySn = new Map<string, any>();
      for (const p of payloads) {
        if (p?.externalOrderId) payloadBySn.set(String(p.externalOrderId).trim(), p);
      }

      for (const sn of missingSns) {
        const p = payloadBySn.get(sn);
        const polled = params.polledByOrderSn.get(sn);
        const pItems: any[] = Array.isArray(p?.items) ? p.items : [];
        const polledItems: any[] = Array.isArray(polled?.items) ? polled.items : [];
        const normalizedItems =
          pItems.length > 0
            ? pItems.map((it: any) => ({
                sku: String(it.externalSku || 'NOSKU'),
                itemName: String(it.itemName || it.externalSku || 'Shopee Item'),
                quantity: Number(it.quantity || 1),
                price: Number(it.unitPrice || 0),
                imageUrl: it.imageUrl || null,
                marketplaceItemId: it.externalItemId || null,
                marketplaceVariantId: it.externalVariantId || null,
              }))
            : polledItems.map((it: any) => ({
                sku: String(it.sku || 'NOSKU'),
                itemName: String(it.itemName || it.sku || 'Shopee Item'),
                quantity: Number(it.quantity || 1),
                price: Number(it.unitPrice || 0),
                imageUrl: it.imageUrl || null,
                marketplaceItemId: it.marketplaceItemId || null,
                marketplaceVariantId: it.marketplaceVariantId || null,
              }));

        const resolvedTracking = p?.trackingNumber || polled?.trackingNumber || null;
        if (normalizedItems.length === 0 && !p && !resolvedTracking) continue;

        const hy = await hydrateReturnOrderIntoOrderCore(db, {
          channel: 'shopee',
          shopId: params.shopId,
          orderSn: sn,
          status: p?.status || polled?.status || 'TO_RETURN',
          totalAmount: p?.totalAmount ?? polled?.refundAmount ?? 0,
          buyerName: p?.buyerName || polled?.buyerName || null,
          trackingNumber: resolvedTracking,
          shippingCarrier: p?.shippingCarrier || null,
          paymentMethod: p?.paymentMethod || null,
          createdAtMs: p?.createdAtIso ? Date.parse(p.createdAtIso) : (polled?.createTimeMs ?? null),
          updatedAtMs: p?.updatedAtIso ? Date.parse(p.updatedAtIso) : (polled?.updateTimeMs ?? null),
          items: normalizedItems,
        });
        if (hy.hydratedItems > 0 || hy.orderCreated) hydratedCount++;

        if (resolvedTracking && isGenuineCarrierTracking(resolvedTracking, sn)) {
          await db
            .prepare(
              `UPDATE return_orders
                  SET tracking_number = COALESCE(tracking_number, ?)
                WHERE shop_id = ? AND order_sn = ?;`
            )
            .bind(String(resolvedTracking).trim(), params.shopId, sn)
            .run();
        }
      }
    }

    return hydratedCount;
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
      readonly fromMs?: number;
      readonly toMs?: number;
      readonly sort?: 'updated_desc' | 'updated_asc' | 'created_desc' | 'created_asc';
      readonly limit?: number;
      readonly offset?: number;
      readonly autoBackfill?: boolean;
      readonly bucket?: R2Bucket;
    } = {}
  ): Promise<{
    readonly items: ReadonlyArray<ReturnOrderView>;
    readonly total: number;
    readonly counts: ReturnSummaryCounts;
    readonly channelCounts: ReturnChannelCounts;
  }> {
    const emptyCounts: ReturnSummaryCounts = {
      all: 0,
      failedDelivery: 0,
      returnRefund: 0,
      lost: 0,
      pending: 0,
      requested: 0,
      waitingShip: 0,
      inTransit: 0,
      shipperReturned: 0,
      restocked: 0,
    };
    const emptyChannelCounts: ReturnChannelCounts = { all: 0, shopee: 0, lazada: 0, tiktok: 0 };
    const scopedShopSet = params.allowedShopIds
      ? new Set(params.allowedShopIds.map((s) => String(s).trim()).filter(Boolean))
      : null;

    if (scopedShopSet && scopedShopSet.size === 0) {
      return { items: [], total: 0, counts: emptyCounts, channelCounts: emptyChannelCounts };
    }
    if (params.shopId && scopedShopSet && !scopedShopSet.has(params.shopId)) {
      return { items: [], total: 0, counts: emptyCounts, channelCounts: emptyChannelCounts };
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

    const fromMsFilter = Number.isFinite(Number(params.fromMs)) && Number(params.fromMs) > 0 ? Math.trunc(Number(params.fromMs)) : 0;
    const toMsFilter = Number.isFinite(Number(params.toMs)) && Number(params.toMs) > 0 ? Math.trunc(Number(params.toMs)) : 0;
    const dateScopedRows =
      fromMsFilter > 0 || toMsFilter > 0
        ? rawRows.filter((r) => {
            const effTs = Number(r.updated_at || r.created_at || 0);
            if (fromMsFilter > 0 && (effTs <= 0 || effTs < fromMsFilter)) return false;
            if (toMsFilter > 0 && effTs > toMsFilter) return false;
            return true;
          })
        : rawRows;

    const channelCounts: ReturnChannelCounts = {
      all: dateScopedRows.length,
      shopee: dateScopedRows.filter((r) => String(r.channel || '').toLowerCase() === 'shopee').length,
      lazada: dateScopedRows.filter((r) => String(r.channel || '').toLowerCase() === 'lazada').length,
      tiktok: dateScopedRows.filter((r) => String(r.channel || '').toLowerCase() === 'tiktok').length,
    };

    const chFilter = params.channel && params.channel !== 'all' ? params.channel.trim().toLowerCase() : '';
    const channelFiltered = dateScopedRows.filter((r) => !chFilter || String(r.channel || '').toLowerCase() === chFilter);

    const ordersMap = await loadScopedOrdersMap(
      db,
      channelFiltered.map((r) => ({ shop_id: r.shop_id, order_sn: r.order_sn }))
    );
    const orderIds = Array.from(
      new Set(
        Array.from(ordersMap.values())
          .map((o) => String(o.id || '').trim())
          .filter(Boolean)
      )
    );
    const timelineService = new OrderLogisticsTimelineService();
    const [itemsByOrderId, shopsMap, timelinesByOrderId] = await Promise.all([
      loadOrderItemsByOrderId(db, orderIds),
      this.loadShopsMap(db),
      timelineService.getTimelinesByOrderIds(db, orderIds, {
        previewLimit: 2,
        shopId: params.shopId,
        allowedShopIds: params.allowedShopIds,
      }),
    ]);
    const itemsByPairMap = await batchEnrichReturnItemsWithProductCore(
      db,
      channelFiltered,
      ordersMap,
      itemsByOrderId
    );

    const enriched: ReturnOrderView[] = channelFiltered.map((r) => {
      const pairKey = `${r.shop_id}\0${r.order_sn}`;
      const ord = ordersMap.get(pairKey);
      const timeline = ord?.id ? timelinesByOrderId.get(String(ord.id)) ?? null : null;
      const rawTracking = r.tracking_number || ord?.tracking_number || timeline?.trackingNumber || null;
      const tracking = rawTracking && isGenuineCarrierTracking(rawTracking) ? rawTracking : null;
      const parts = String(r.id || '').split(':');
      const returnSn = parts.length >= 4 && parts[0] === 'ret' ? parts.slice(3).join(':') : r.order_sn;
      const rType = (['FAILED_DELIVERY', 'RETURN_REFUND', 'LOST'].includes(r.return_type)
        ? r.return_type
        : 'RETURN_REFUND') as ReturnOrderType;
      const rStatus = (['PENDING', 'SHIPPER_RETURNED', 'RECEIVED', 'RESTOCKED', 'REJECTED'].includes(r.return_status)
        ? r.return_status
        : 'PENDING') as ReturnOrderStatus;
      const uiStatus = normalizeUiStatus({ return_type: rType, return_status: rStatus, restocked: Number(r.restocked || 0) });
      const returnStage = deriveShipXanhReturnStage(
        { order_sn: r.order_sn, return_type: rType, ui_status: uiStatus, tracking_number: tracking },
        timeline
      );
      const trackingEvents = Array.isArray(timeline?.events)
        ? timeline!.events.slice(0, 2).map((ev) => ({
            timeMs: ev.timestampMs,
            title: ev.title,
            description: ev.description,
          }))
        : [];
      const rowItems = itemsByPairMap.get(pairKey) ?? [];
      const fallbackAmount =
        Number(ord?.total_amount ?? 0) > 0
          ? Number(ord?.total_amount ?? 0)
          : rowItems.reduce((sum, it) => sum + Number(it.price || 0) * Number(it.quantity || 1), 0);
      return {
        id: r.id,
        return_sn: returnSn,
        order_sn: r.order_sn,
        shop_id: r.shop_id,
        shop_name: shopsMap.get(r.shop_id) || r.shop_id,
        channel: String(r.channel || '').toLowerCase(),
        return_type: rType,
        return_status: rStatus,
        ui_status: uiStatus,
        return_stage: returnStage,
        tracking_number: tracking,
        shipping_carrier: ord?.shipping_carrier ?? timeline?.shippingCarrier ?? null,
        tracking_events: trackingEvents,
        buyer_name: ord?.buyer_name ?? null,
        order_status: ord?.status ?? null,
        warehouse_status: ord?.warehouse_status ?? null,
        print_count: Number(ord?.print_count ?? 0) || 0,
        order_created_at: Number(ord?.created_at || 0) || null,
        total_amount: fallbackAmount,
        refund_amount: Number(r.refund_amount ?? 0),
        reason: r.reason ?? null,
        reason_vi: normalizeReturnReasonVi(r.reason),
        restocked: Number(r.restocked ?? 0),
        r2_video_key: r.r2_video_key ?? null,
        items: rowItems,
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
          if ((row.reason_vi || '').toLowerCase().includes(q)) return true;
          return row.items.some(
            (it) =>
              it.sku.toLowerCase().includes(q) ||
              it.item_name.toLowerCase().includes(q) ||
              (it.master_sku || '').toLowerCase().includes(q) ||
              (it.warehouse_product_name || '').toLowerCase().includes(q)
          );
        });

    const subCountBase = typeFilter ? searched.filter((r) => r.return_type === typeFilter) : searched;
    const counts: ReturnSummaryCounts = {
      all: searched.length,
      failedDelivery: searched.filter((r) => r.return_type === 'FAILED_DELIVERY').length,
      returnRefund: searched.filter((r) => r.return_type === 'RETURN_REFUND').length,
      lost: subCountBase.filter((r) => r.return_type === 'LOST' || r.ui_status === 'LOST').length,
      pending: subCountBase.filter((r) => r.ui_status === 'PENDING').length,
      requested: subCountBase.filter((r) => r.return_stage === 'REQUESTED').length,
      waitingShip: subCountBase.filter((r) => r.return_stage === 'WAITING_SHIP').length,
      inTransit: subCountBase.filter((r) => r.return_stage === 'IN_TRANSIT').length,
      shipperReturned: subCountBase.filter((r) => r.ui_status === 'SHIPPER_RETURNED').length,
      restocked: subCountBase.filter((r) => r.ui_status === 'RESTOCKED' || r.ui_status === 'DAMAGED').length,
    };

    const filtered = searched.filter((r) => {
      if (typeFilter && r.return_type !== typeFilter) return false;
      if (statusFilter) {
        if (statusFilter === 'RESTOCKED' || statusFilter === 'RECEIVED') {
          if (r.ui_status !== 'RESTOCKED' && r.ui_status !== 'DAMAGED') return false;
        } else if (statusFilter === 'LOST') {
          if (r.return_type !== 'LOST' && r.ui_status !== 'LOST') return false;
        } else if (
          statusFilter === 'REQUESTED' ||
          statusFilter === 'WAITING_SHIP' ||
          statusFilter === 'IN_TRANSIT'
        ) {
          if (r.return_stage !== statusFilter) return false;
        } else if (r.ui_status !== statusFilter) {
          return false;
        }
      }
      return true;
    });

    const sortMode = params.sort || 'updated_desc';
    filtered.sort((a, b) => {
      if (sortMode === 'updated_asc') {
        return (a.updated_at || a.created_at) - (b.updated_at || b.created_at);
      }
      if (sortMode === 'created_desc') {
        return (b.order_created_at || b.created_at || b.updated_at) - (a.order_created_at || a.created_at || a.updated_at);
      }
      if (sortMode === 'created_asc') {
        return (a.order_created_at || a.created_at || a.updated_at) - (b.order_created_at || b.created_at || b.updated_at);
      }
      return (b.updated_at || b.created_at) - (a.updated_at || a.created_at);
    });

    const limit = Math.max(1, Math.min(100, Number(params.limit || 50) || 50));
    const offset = Math.max(0, Number(params.offset || 0) || 0);
    const paged = filtered.slice(offset, offset + limit);

    const [financeMap, restockLedgerMap] = await Promise.all([
      batchLoadFinanceCoreForReturns(
        db,
        params.bucket,
        ordersMap,
        paged.map((r) => ({
          shop_id: r.shop_id,
          order_sn: r.order_sn,
          channel: r.channel,
          total_amount: r.total_amount || r.refund_amount,
        }))
      ),
      this.batchLoadReturnRestockLedger(db, paged),
    ]);

    const pagedWithFinance: ReturnOrderView[] = paged.map((row) => {
      const ledgerStats = restockLedgerMap.get(`${row.shop_id}\0${row.order_sn}`) ?? { count: 0, totalQty: 0 };
      const markedRestocked = row.return_status === 'RESTOCKED' || Number(row.restocked || 0) === 1;
      const needsReconcile = markedRestocked && row.return_status !== 'RECEIVED' && ledgerStats.count === 0;
      return {
        ...row,
        restocked_ledger_count: ledgerStats.count,
        restocked_ledger_qty: ledgerStats.totalQty,
        needs_restock_reconcile: needsReconcile,
        finance_summary: financeMap.get(`${row.shop_id}\0${row.order_sn}`) ?? null,
      };
    });

    return {
      items: pagedWithFinance,
      total: filtered.length,
      counts,
      channelCounts,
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
    readonly reason?: 'NOT_FOUND' | 'FORBIDDEN_SHOP_SCOPE' | 'UNMAPPED_RETURN_SKUS' | 'NO_RETURN_ITEMS';
    readonly alreadyConfirmed?: boolean;
    readonly reconciled?: boolean;
    readonly condition: ReturnConditionInput;
    readonly restockedSkus: ReadonlyArray<string>;
    readonly restockedDetails?: ReadonlyArray<{ readonly masterSku: string; readonly quantity: number; readonly stockAfter?: number }>;
    readonly unmappedSkus: ReadonlyArray<string>;
    readonly item?: ReturnOrderView;
  }> {
    const cleanId = String(params.returnId || '').trim();
    if (!cleanId) {
      return { ok: false, reason: 'NOT_FOUND', condition: 'SELLABLE', restockedSkus: [], restockedDetails: [], unmappedSkus: [] };
    }

    const row = await db
      .prepare('SELECT * FROM return_orders WHERE id = ? LIMIT 1;')
      .bind(cleanId)
      .first<any>();

    if (!row) {
      return { ok: false, reason: 'NOT_FOUND', condition: 'SELLABLE', restockedSkus: [], restockedDetails: [], unmappedSkus: [] };
    }

    if (params.shopId && row.shop_id !== params.shopId) {
      return { ok: false, reason: 'FORBIDDEN_SHOP_SCOPE', condition: 'SELLABLE', restockedSkus: [], restockedDetails: [], unmappedSkus: [] };
    }
    if (params.allowedShopIds && !params.allowedShopIds.includes(row.shop_id)) {
      return { ok: false, reason: 'FORBIDDEN_SHOP_SCOPE', condition: 'SELLABLE', restockedSkus: [], restockedDetails: [], unmappedSkus: [] };
    }

    const condition: ReturnConditionInput = params.condition === 'DAMAGED' ? 'DAMAGED' : 'SELLABLE';
    if (row.return_status === 'RECEIVED') {
      const { items } = await this.listReturns(db, { shopId: row.shop_id, autoBackfill: false, limit: 200 });
      return {
        ok: true,
        alreadyConfirmed: true,
        condition: 'DAMAGED',
        restockedSkus: [],
        restockedDetails: [],
        unmappedSkus: [],
        item: items.find((i) => i.id === row.id),
      };
    }

    let reconcileMode = false;
    if (row.return_status === 'RESTOCKED' || Number(row.restocked || 0) === 1) {
      const existingLedgerCount = await this.countReturnRestockLedger(db, row.shop_id, row.order_sn);
      if (existingLedgerCount > 0) {
        const { items } = await this.listReturns(db, { shopId: row.shop_id, autoBackfill: false, limit: 200 });
        return {
          ok: true,
          alreadyConfirmed: true,
          condition: 'SELLABLE',
          restockedSkus: [],
          restockedDetails: [],
          unmappedSkus: [],
          item: items.find((i) => i.id === row.id),
        };
      }
      // Previously marked RESTOCKED with 0 stock movements written: allow real recovery/reconciliation.
      reconcileMode = true;
    }

    const nowMs = Date.now();
    let restockedSkus: string[] = [];
    let restockedDetails: Array<{ masterSku: string; quantity: number; stockAfter?: number }> = [];
    const unmappedSkus: string[] = [];
    const trimmedNote = typeof params.note === 'string' && params.note.trim() ? params.note.trim().slice(0, 200) : '';
    const updatedReason = trimmedNote
      ? [row.reason ? String(row.reason).trim() : '', `[Kho: ${condition === 'DAMAGED' ? 'Hàng hỏng' : 'Đã kiểm tốt'} - ${trimmedNote}]`]
          .filter(Boolean)
          .join(' • ')
          .slice(0, MAX_RETURN_REASON_CHARS)
      : row.reason ?? null;

    if (condition === 'DAMAGED') {
      const dmgRes = reconcileMode
        ? await db
            .prepare(
              `UPDATE return_orders
               SET return_status = 'RECEIVED', restocked = 0, reason = ?, updated_at = ?
               WHERE id = ? AND return_status <> 'RECEIVED';`
            )
            .bind(updatedReason, nowMs, row.id)
            .run()
        : await db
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
          restockedDetails: [],
          unmappedSkus: [],
          item: items.find((i) => i.id === row.id),
        };
      }
    } else {
      const ordersMap = await loadScopedOrdersMap(db, [{ shop_id: row.shop_id, order_sn: row.order_sn }]);
      const ordId = ordersMap.get(`${row.shop_id}\0${row.order_sn}`)?.id || '';
      const itemsMap = ordId ? await loadOrderItemsByOrderId(db, [ordId]) : new Map();
      const orderItems = ordId ? (itemsMap.get(ordId) ?? []) : [];

      const aggregatedBySku = new Map<string, number>();
      for (const item of orderItems) {
        const cleanSku = String(item.sku || '').trim();
        const qty = Math.trunc(Number(item.quantity || 0));
        if (!cleanSku || qty <= 0) continue;
        aggregatedBySku.set(cleanSku, (aggregatedBySku.get(cleanSku) ?? 0) + qty);
      }

      if (aggregatedBySku.size === 0) {
        return {
          ok: false,
          reason: 'NO_RETURN_ITEMS',
          condition: 'SELLABLE',
          restockedSkus: [],
          restockedDetails: [],
          unmappedSkus: [],
        };
      }

      let enrichedMasterBySku: Map<string, string> | null = null;
      const resolveFallbackMasterSku = async (channelSku: string): Promise<string | null> => {
        if (!enrichedMasterBySku) {
          enrichedMasterBySku = new Map();
          const enrichedMap = await batchEnrichReturnItemsWithProductCore(db, [row], ordersMap, itemsMap);
          for (const item of enrichedMap.get(`${row.shop_id}\0${row.order_sn}`) ?? []) {
            if (item.warehouse_linked && item.master_sku) {
              enrichedMasterBySku.set(String(item.sku || '').trim(), item.master_sku);
            }
          }
        }
        return enrichedMasterBySku.get(channelSku) ?? null;
      };

      const resolvedByMasterSku = new Map<string, number>();
      for (const [sku, quantity] of aggregatedBySku.entries()) {
        let comps = await ledgerService.resolveReturnRestockComponents(db, {
          channel: row.channel,
          shopId: row.shop_id,
          rawSku: sku,
          quantity,
        });
        if (!comps || comps.length === 0) {
          const fallbackMasterSku = await resolveFallbackMasterSku(sku);
          if (fallbackMasterSku) {
            comps = await ledgerService.resolveReturnRestockComponents(db, {
              channel: row.channel,
              shopId: row.shop_id,
              rawSku: fallbackMasterSku,
              quantity,
            });
          }
        }
        if (!comps || comps.length === 0) {
          unmappedSkus.push(sku);
          continue;
        }
        for (const comp of comps) {
          resolvedByMasterSku.set(comp.masterSku, (resolvedByMasterSku.get(comp.masterSku) ?? 0) + comp.quantity);
        }
      }

      // Fail-closed: NEVER mark RESTOCKED when 0 master SKUs were resolved to physical inventory
      if (resolvedByMasterSku.size === 0) {
        return {
          ok: false,
          reason: 'UNMAPPED_RETURN_SKUS',
          condition: 'SELLABLE',
          restockedSkus: [],
          restockedDetails: [],
          unmappedSkus,
        };
      }

      const restockNote = params.note
        ? `Nhận hoàn kho đơn #${row.order_sn}: ${params.note}`
        : `Xác nhận nhận hàng hoàn đơn #${row.order_sn}`;

      const restockOut = await ledgerService.restockReturnedOrder(db, {
        orderSn: row.order_sn,
        shopId: row.shop_id,
        channel: row.channel,
        preResolved: true,
        items: Array.from(resolvedByMasterSku.entries()).map(([sku, quantity]) => ({ sku, quantity })),
        operatorId: params.operatorId,
        note: restockNote,
      });

      restockedDetails = restockOut.restocked.map((r) => ({
        masterSku: r.masterSku,
        quantity: r.quantity,
        stockAfter: r.stockAfter,
      }));
      restockedSkus = restockOut.restocked.map((r) => r.masterSku);

      const sellRes = reconcileMode
        ? await db
            .prepare(
              `UPDATE return_orders
               SET return_status = 'RESTOCKED', restocked = 1, reason = ?, updated_at = ?
               WHERE id = ? AND return_status <> 'RECEIVED';`
            )
            .bind(updatedReason, nowMs, row.id)
            .run()
        : await db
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
          restockedDetails: [],
          unmappedSkus: [],
          item: items.find((i) => i.id === row.id),
        };
      }
    }

    const detailLabel = restockedDetails.length
      ? restockedDetails.map((d) => `${d.masterSku}(+${d.quantity})`).join(', ')
      : '0 SKU';
    await db
      .prepare(
        `INSERT INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
         VALUES (?, ?, ?, 'RETURN_ORDER', ?, ?, ?);`
      )
      .bind(
        `aud_ret_${row.order_sn}_${nowMs}_${crypto.randomUUID().slice(0, 6)}`,
        params.operatorId || 'operator',
        reconcileMode ? 'RETURN_RESTOCK_RECONCILED' : 'RETURN_RECEIPT_CONFIRMED',
        row.id,
        `${reconcileMode ? 'Nhập kho bổ sung' : 'Xác nhận nhận hoàn'} đơn #${row.order_sn} (${condition}): cộng kho ${detailLabel}, chưa liên kết kho ${unmappedSkus.length} SKU.`,
        nowMs
      )
      .run();

    invalidateOrderReadCache(db, row.shop_id);

    const { items } = await this.listReturns(db, { shopId: row.shop_id, autoBackfill: false, limit: 200 });
    return {
      ok: true,
      alreadyConfirmed: false,
      reconciled: reconcileMode,
      condition,
      restockedSkus,
      restockedDetails,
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
    readonly unmappedCount: number;
    readonly notFoundIds: ReadonlyArray<string>;
    readonly restockedSkus: ReadonlyArray<string>;
    readonly restockedDetails: ReadonlyArray<{ readonly masterSku: string; readonly quantity: number }>;
    readonly unmappedSkus: ReadonlyArray<string>;
    readonly results: ReadonlyArray<{
      readonly returnId: string;
      readonly ok: boolean;
      readonly alreadyConfirmed?: boolean;
      readonly reconciled?: boolean;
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
      unmappedCount: 0,
      notFoundIds: [] as string[],
      restockedSkus: [] as string[],
      restockedDetails: [] as Array<{ masterSku: string; quantity: number }>,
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
    let unmappedCount = 0;
    const notFoundIds: string[] = [];
    const restockedQtyBySku = new Map<string, number>();
    const unmappedSkuSet = new Set<string>();
    const results: Array<{
      returnId: string;
      ok: boolean;
      alreadyConfirmed?: boolean;
      reconciled?: boolean;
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
        if (single.reason === 'UNMAPPED_RETURN_SKUS' || single.reason === 'NO_RETURN_ITEMS') {
          unmappedCount++;
          for (const sku of single.unmappedSkus) unmappedSkuSet.add(sku);
        }
        results.push({ returnId: rid, ok: false, restockedSkus: [], unmappedSkus: single.unmappedSkus, reason: single.reason });
        continue;
      }
      if (single.alreadyConfirmed) alreadyConfirmedCount++;
      else confirmedCount++;
      if (Array.isArray(single.restockedDetails) && single.restockedDetails.length > 0) {
        for (const d of single.restockedDetails) {
          restockedQtyBySku.set(d.masterSku, (restockedQtyBySku.get(d.masterSku) ?? 0) + Number(d.quantity || 0));
        }
      } else {
        for (const sku of single.restockedSkus) {
          restockedQtyBySku.set(sku, restockedQtyBySku.get(sku) ?? 0);
        }
      }
      for (const sku of single.unmappedSkus) unmappedSkuSet.add(sku);
      results.push({
        returnId: rid,
        ok: true,
        alreadyConfirmed: single.alreadyConfirmed,
        reconciled: single.reconciled,
        restockedSkus: single.restockedSkus,
        unmappedSkus: single.unmappedSkus,
      });
    }

    return {
      ok: true,
      condition,
      confirmedCount,
      alreadyConfirmedCount,
      unmappedCount,
      notFoundIds,
      restockedSkus: Array.from(restockedQtyBySku.keys()),
      restockedDetails: Array.from(restockedQtyBySku.entries()).map(([masterSku, quantity]) => ({ masterSku, quantity })),
      unmappedSkus: Array.from(unmappedSkuSet),
      results,
    };
  }

  private async countReturnRestockLedger(db: D1Database, shopId: string, orderSn: string): Promise<number> {
    try {
      const row = await db
        .prepare(
          `SELECT COUNT(*) AS cnt
           FROM stock_movements_ledger
           WHERE movement_type = 'RETURN_RESTOCK' AND shop_id = ? AND order_sn = ?;`
        )
        .bind(shopId, orderSn)
        .first<{ cnt: number }>();
      return Number(row?.cnt ?? 0);
    } catch (err) {
      if (/no such table:\s*stock_movements_ledger/i.test(String(err))) {
        return 0;
      }
      throw err;
    }
  }

  private async batchLoadReturnRestockLedger(
    db: D1Database,
    rows: ReadonlyArray<{ readonly shop_id: string; readonly order_sn: string }>
  ): Promise<Map<string, { count: number; totalQty: number; lastTs: number }>> {
    const out = new Map<string, { count: number; totalQty: number; lastTs: number }>();
    const uniquePairs: Array<{ shopId: string; orderSn: string }> = [];
    const seen = new Set<string>();
    for (const r of rows) {
      const key = `${r.shop_id}\0${r.order_sn}`;
      if (!r.shop_id || !r.order_sn || seen.has(key)) continue;
      seen.add(key);
      uniquePairs.push({ shopId: r.shop_id, orderSn: r.order_sn });
    }
    if (uniquePairs.length === 0) return out;

    try {
      for (let i = 0; i < uniquePairs.length; i += 40) {
        const chunk = uniquePairs.slice(i, i + 40);
        const clauses = chunk.map(() => '(shop_id = ? AND order_sn = ?)').join(' OR ');
        const binds: string[] = [];
        for (const p of chunk) {
          binds.push(p.shopId, p.orderSn);
        }
        const res = await db
          .prepare(
            `SELECT shop_id, order_sn, COUNT(*) AS cnt, COALESCE(SUM(delta_physical), 0) AS total_qty, COALESCE(MAX(created_at), 0) AS last_ts
             FROM stock_movements_ledger
             WHERE movement_type = 'RETURN_RESTOCK' AND (${clauses})
             GROUP BY shop_id, order_sn;`
          )
          .bind(...binds)
          .all<{ shop_id: string; order_sn: string; cnt: number; total_qty: number; last_ts: number }>();
        for (const row of res.results ?? []) {
          out.set(`${row.shop_id}\0${row.order_sn}`, {
            count: Number(row.cnt ?? 0),
            totalQty: Number(row.total_qty ?? 0),
            lastTs: Number(row.last_ts ?? 0),
          });
        }
      }
    } catch (err) {
      if (!/no such table:\s*stock_movements_ledger/i.test(String(err))) {
        throw err;
      }
    }
    return out;
  }

  /**
   * Repairs poisoned return/order timestamps from authoritative marketplace sources (Lazada reverse + order items)
   * and prunes stale return_orders rows older than `staleDays` that have zero real RETURN_RESTOCK ledger entries.
   */
  async reconcileReturnTimestampsAndPruneStale(
    db: D1Database,
    params: {
      readonly registry: ConnectorRegistry;
      readonly masterEncryptionKey: string;
      readonly channel?: 'lazada' | 'all';
      readonly shopId?: string;
      readonly allowedShopIds?: ReadonlyArray<string>;
      readonly staleDays?: number;
      readonly dryRun?: boolean;
      readonly nowMs?: number;
    }
  ): Promise<{
    readonly dryRun: boolean;
    readonly staleDays: number;
    readonly cutoffIso: string;
    readonly inspected: number;
    readonly repairedTimestamps: number;
    readonly prunedStale: number;
    readonly preservedRestocked: number;
    readonly unresolvedTimestamps: number;
    readonly samples: ReadonlyArray<{
      readonly id: string;
      readonly order_sn: string;
      readonly channel: string;
      readonly action: 'PRUNE_STALE' | 'REPAIR_TIMESTAMP' | 'PRESERVE_RESTOCKED' | 'UNCHANGED' | 'UNRESOLVED';
      readonly beforeUpdatedIso: string | null;
      readonly afterUpdatedIso: string | null;
      readonly ledgerCount: number;
    }>;
  }> {
    const nowMs = params.nowMs ?? Date.now();
    const staleDays = Math.min(365, Math.max(7, Math.trunc(Number(params.staleDays || 45) || 45)));
    const cutoffMs = nowMs - staleDays * 86_400_000;
    const cutoffIso = new Date(cutoffMs).toISOString();
    const dryRun = Boolean(params.dryRun);
    const channelFilter = params.channel === 'all' ? 'all' : 'lazada';
    const scopedShopSet = params.allowedShopIds
      ? new Set(params.allowedShopIds.map((s) => String(s).trim()).filter(Boolean))
      : null;

    const whereClauses: string[] = [];
    const binds: any[] = [];
    if (channelFilter !== 'all') {
      whereClauses.push('LOWER(channel) = ?');
      binds.push(channelFilter);
    }
    if (params.shopId) {
      whereClauses.push('shop_id = ?');
      binds.push(params.shopId);
    } else if (scopedShopSet) {
      const scopedIds = Array.from(scopedShopSet).slice(0, 20);
      if (scopedIds.length === 0) {
        return {
          dryRun,
          staleDays,
          cutoffIso,
          inspected: 0,
          repairedTimestamps: 0,
          prunedStale: 0,
          preservedRestocked: 0,
          unresolvedTimestamps: 0,
          samples: [],
        };
      }
      whereClauses.push(`shop_id IN (${scopedIds.map(() => '?').join(', ')})`);
      binds.push(...scopedIds);
    }
    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const rawRes = await db
      .prepare(
        `SELECT id, order_sn, shop_id, channel, return_status, restocked, created_at, updated_at
           FROM return_orders
           ${whereSql}
          ORDER BY updated_at DESC
          LIMIT 200;`
      )
      .bind(...binds)
      .all<{
        id: string;
        order_sn: string;
        shop_id: string;
        channel: string;
        return_status: string;
        restocked: number;
        created_at: number;
        updated_at: number;
      }>();

    const rows = (rawRes.results ?? []).filter((r) => !scopedShopSet || scopedShopSet.has(r.shop_id));
    if (rows.length === 0) {
      return {
        dryRun,
        staleDays,
        cutoffIso,
        inspected: 0,
        repairedTimestamps: 0,
        prunedStale: 0,
        preservedRestocked: 0,
        unresolvedTimestamps: 0,
        samples: [],
      };
    }

    const tokenManager = new TokenManagerService(params.masterEncryptionKey);
    const [ledgerMap, ordersMap] = await Promise.all([
      this.batchLoadReturnRestockLedger(db, rows),
      loadScopedOrdersMap(
        db,
        rows.map((r) => ({ shop_id: r.shop_id, order_sn: r.order_sn }))
      ),
    ]);

    const rowsByShop = new Map<string, typeof rows>();
    for (const r of rows) {
      const list = rowsByShop.get(r.shop_id) ?? [];
      list.push(r);
      rowsByShop.set(r.shop_id, list);
    }

    const resolvedByReturnId = new Map<string, { createdMs: number; updatedMs: number }>();

    for (const [shopId, shopRows] of rowsByShop.entries()) {
      const ch = String(shopRows[0]?.channel || '').toLowerCase();
      if (ch !== 'lazada' || !params.registry.has('lazada')) continue;

      let authCtx: any;
      try {
        authCtx = await tokenManager.ensureValidShopAuth(db, params.registry, {
          channel: 'lazada',
          shopId,
        });
      } catch {
        continue;
      }
      const connector = params.registry.resolve('lazada') as any;

      const byReverseId = new Map<string, { createdMs: number; updatedMs: number }>();
      const byOrderSn = new Map<string, { createdMs: number; updatedMs: number }>();
      if (typeof connector?.fetchReverseOrders === 'function') {
        const revRes = await connector.fetchReverseOrders(authCtx, {
          pageSize: 50,
          maxPages: 4,
          skipCutoffFilter: true,
          nowMs,
        });
        if (revRes?.ok && Array.isArray(revRes.items)) {
          for (const item of revRes.items) {
            const cMs = Number(item.createTimeMs ?? item.tradeOrderCreateTimeMs ?? 0) || 0;
            const uMs = Number(item.updateTimeMs ?? item.createTimeMs ?? item.tradeOrderCreateTimeMs ?? 0) || 0;
            if (cMs <= 0 && uMs <= 0) continue;
            const entry = { createdMs: cMs || uMs, updatedMs: uMs || cMs };
            if (item.reverseOrderId) byReverseId.set(String(item.reverseOrderId).trim(), entry);
            if (item.orderSn) byOrderSn.set(String(item.orderSn).trim(), entry);
          }
        }
      }

      const missingOrderSns: string[] = [];
      for (const r of shopRows) {
        const parts = String(r.id || '').split(':');
        const revSn = parts.length >= 4 && parts[0] === 'ret' ? parts.slice(3).join(':') : '';
        const match = (revSn ? byReverseId.get(revSn) : undefined) ?? byOrderSn.get(r.order_sn);
        if (match) {
          resolvedByReturnId.set(r.id, match);
        } else {
          missingOrderSns.push(r.order_sn);
        }
      }

      if (
        missingOrderSns.length > 0 &&
        typeof connector?.fetchOrdersItemsBatchForHydration === 'function'
      ) {
        try {
          const itemBatch = await connector.fetchOrdersItemsBatchForHydration(authCtx, missingOrderSns, {
            detailFetchLimit: 0,
          });
          for (const r of shopRows) {
            if (resolvedByReturnId.has(r.id)) continue;
            const meta = itemBatch?.orderMetaByOrderId?.get(r.order_sn);
            const cMs = Number(meta?.createdAtMs ?? 0) || 0;
            const uMs = Number(meta?.updatedAtMs ?? cMs) || 0;
            if (cMs > 0 || uMs > 0) {
              resolvedByReturnId.set(r.id, { createdMs: cMs || uMs, updatedMs: uMs || cMs });
            }
          }
        } catch {
          // Keep unresolved rows untouched if fallback lookup fails
        }
      }
    }

    let repairedTimestamps = 0;
    let prunedStale = 0;
    let preservedRestocked = 0;
    let unresolvedTimestamps = 0;
    const samples: Array<{
      id: string;
      order_sn: string;
      channel: string;
      action: 'PRUNE_STALE' | 'REPAIR_TIMESTAMP' | 'PRESERVE_RESTOCKED' | 'UNCHANGED' | 'UNRESOLVED';
      beforeUpdatedIso: string | null;
      afterUpdatedIso: string | null;
      ledgerCount: number;
    }> = [];

    for (const r of rows) {
      const resolved = resolvedByReturnId.get(r.id);
      const ledgerStats = ledgerMap.get(`${r.shop_id}\0${r.order_sn}`) ?? { count: 0, totalQty: 0, lastTs: 0 };
      const hasRealRestock = ledgerStats.count > 0;
      const beforeIso = Number(r.updated_at || 0) > 0 ? new Date(Number(r.updated_at)).toISOString() : null;

      if (!resolved || (resolved.createdMs <= 0 && resolved.updatedMs <= 0)) {
        unresolvedTimestamps++;
        if (samples.length < 10) {
          samples.push({
            id: r.id,
            order_sn: r.order_sn,
            channel: r.channel,
            action: 'UNRESOLVED',
            beforeUpdatedIso: beforeIso,
            afterUpdatedIso: beforeIso,
            ledgerCount: ledgerStats.count,
          });
        }
        continue;
      }

      const authCreatedMs = resolved.createdMs || resolved.updatedMs;
      const authUpdatedMs = resolved.updatedMs || resolved.createdMs;
      const isStale = authUpdatedMs < cutoffMs;
      const isProtectedReceipt = hasRealRestock || r.return_status === 'RECEIVED';

      if (isStale && !isProtectedReceipt) {
        prunedStale++;
        if (!dryRun) {
          await db.prepare('DELETE FROM return_orders WHERE id = ?;').bind(r.id).run();
          const staleOrd = ordersMap.get(`${r.shop_id}\0${r.order_sn}`);
          if (
            staleOrd &&
            authCreatedMs > 0 &&
            (Number(staleOrd.created_at || 0) <= 0 || Number(staleOrd.created_at || 0) > authCreatedMs + 60_000)
          ) {
            await db
              .prepare('UPDATE orders SET created_at = ?, updated_at = MAX(updated_at, ?) WHERE id = ? AND shop_id = ?;')
              .bind(authCreatedMs, authUpdatedMs, staleOrd.id, r.shop_id)
              .run();
          }
          await repairOrderEventLedgerTimestamps(db, r.shop_id, r.order_sn, authUpdatedMs);
        }
        if (samples.length < 10) {
          samples.push({
            id: r.id,
            order_sn: r.order_sn,
            channel: r.channel,
            action: 'PRUNE_STALE',
            beforeUpdatedIso: beforeIso,
            afterUpdatedIso: new Date(authUpdatedMs).toISOString(),
            ledgerCount: ledgerStats.count,
          });
        }
        continue;
      }

      const nextCreated = authCreatedMs;
      const nextUpdated = hasRealRestock && ledgerStats.lastTs > authUpdatedMs ? ledgerStats.lastTs : authUpdatedMs;
      const tsChanged = Number(r.created_at || 0) !== nextCreated || Number(r.updated_at || 0) !== nextUpdated;
      if (isStale && isProtectedReceipt) preservedRestocked++;

      if (tsChanged) {
        repairedTimestamps++;
        if (!dryRun) {
          await db
            .prepare('UPDATE return_orders SET created_at = ?, updated_at = ? WHERE id = ?;')
            .bind(nextCreated, nextUpdated, r.id)
            .run();
          await repairOrderEventLedgerTimestamps(db, r.shop_id, r.order_sn, nextUpdated);
        }
      }

      const ord = ordersMap.get(`${r.shop_id}\0${r.order_sn}`);
      if (
        ord &&
        authCreatedMs > 0 &&
        (Number(ord.created_at || 0) <= 0 || Number(ord.created_at || 0) > authCreatedMs + 60_000) &&
        !dryRun
      ) {
        await db
          .prepare('UPDATE orders SET created_at = ?, updated_at = MAX(updated_at, ?) WHERE id = ? AND shop_id = ?;')
          .bind(authCreatedMs, nextUpdated, ord.id, r.shop_id)
          .run();
      }

      const action = isStale && isProtectedReceipt
        ? 'PRESERVE_RESTOCKED'
        : tsChanged
          ? 'REPAIR_TIMESTAMP'
          : 'UNCHANGED';
      if (samples.length < 10 && action !== 'UNCHANGED') {
        samples.push({
          id: r.id,
          order_sn: r.order_sn,
          channel: r.channel,
          action,
          beforeUpdatedIso: beforeIso,
          afterUpdatedIso: new Date(nextUpdated).toISOString(),
          ledgerCount: ledgerStats.count,
        });
      }
    }

    if (!dryRun && (repairedTimestamps > 0 || prunedStale > 0)) {
      invalidateOrderReadCache(db, params.shopId);
    }

    return {
      dryRun,
      staleDays,
      cutoffIso,
      inspected: rows.length,
      repairedTimestamps,
      prunedStale,
      preservedRestocked,
      unresolvedTimestamps,
      samples,
    };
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
