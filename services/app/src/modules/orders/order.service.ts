/**
 * Core Order Management & Fulfillment Service (Rule 28 & Rule 21.9)
 * Optimized for Cloudflare D1 with strict composite index queries and record-level CAS mutations.
 */

import type { ConnectorRegistry } from '../../core/connector-registry.ts';
import type { ChannelAuthContext } from '../../../../packages/contracts/channel-connector.contract.ts';
import {
  getVietnamCurrentMonthKey,
  isValidOrderPeriodScope,
  resolveVietnamMonthRange,
  type OrderPeriodScope,
} from './order-period.util.ts';
import {
  resolveOrderSourceCreatedAtStatus,
  type OrderSourceCreatedAtStatus,
} from '../channels/provider-timestamp.util.ts';
import {
  inspectOrdersMetadataColumns,
  isGenuineCarrierTracking,
} from './order-metadata.util.ts';
import { OrderLogisticsTimelineService } from './order-logistics-timeline.service.ts';
import {
  batchEnrichOrderReadModels,
  buildBucketPredicateSql,
  queryOrderBucketCounts,
  resolveOrderBySql,
  type OrderBucketCountsSnapshot,
  type OrderFinanceSummary,
  type OrderOmsReadModel,
  type OrderPickSummary,
  type OrderSortMode,
} from './order-read-model.service.ts';
import {
  MAX_STORED_TIMELINE_EVENTS,
  type OrderLogisticsTimelineSummary,
} from './order-logistics-timeline.util.ts';
import {
  buildOrderReadCacheScopePrefix,
  decodeOrderCursor,
  encodeOrderCursor,
  getCachedOrderCount,
  getCachedOrderPeriodSummary,
  getOrderReadCacheMutationEpoch,
  invalidateOrderReadCache,
  setCachedOrderCount,
  setCachedOrderPeriodSummary,
  type OrderCursorMode,
  type OrderCursorPayload,
} from './order-read-cache.util.ts';

export type { OrderPeriodScope } from './order-period.util.ts';

export type WarehouseStatus =
  | 'CHO_XAC_NHAN'
  | 'CHO_IN_DON'
  | 'DA_IN_DON'
  | 'CHO_DONG_GOI'
  | 'DA_DONG_GOI'
  | 'CHO_GIAO_HANG'
  | 'DA_GIAO_HANG'
  | 'KHIEU_NAI';

export interface OrderEntity {
  readonly id: string;
  readonly shop_id: string;
  readonly order_sn: string;
  readonly channel: string;
  readonly status: string;
  readonly warehouse_status: WarehouseStatus;
  readonly total_amount: number;
  readonly currency: string;
  readonly buyer_name?: string | null;
  readonly buyer_phone?: string | null;
  readonly tracking_number?: string | null;
  readonly package_number?: string | null;
  readonly shipping_carrier?: string | null;
  readonly payment_method?: string | null;
  readonly payment_method_raw?: string | null;
  readonly payment_status?: string | null;
  readonly ship_by_date?: number | null;
  readonly internal_note?: string | null;
  readonly label_r2_key?: string | null;
  readonly printed_at?: number | null;
  readonly print_count?: number | null;
  readonly pack_proof_video_key?: string | null;
  readonly r2_payload_key?: string | null;
  readonly created_at: number;
  readonly updated_at: number;
}

export interface OrderItemEntity {
  readonly id: string;
  readonly order_id: string;
  readonly order_sn: string;
  readonly sku: string;
  readonly item_name: string;
  readonly quantity: number;
  readonly price: number;
  readonly image_url?: string | null;
  readonly marketplace_item_id?: string | null;
  readonly marketplace_variant_id?: string | null;
}

export type OrderDataIntegrityStatus =
  | 'COMPLETE'
  | 'INCOMPLETE_MISSING_ITEMS'
  | 'INCOMPLETE_UNVERIFIED_STATUS'
  | 'INCOMPLETE_UNVERIFIED_PRICE';

const INCOMPLETE_ORDER_STATUSES: ReadonlySet<string> = new Set([
  'UNVERIFIED_PENDING_ITEMS',
  'UNVERIFIED_STATUS',
  'INCOMPLETE_ORDER',
]);

const TERMINAL_NON_ACTIONABLE_STATUSES: ReadonlySet<string> = new Set([
  'CANCELLED',
  'CANCELED',
  'IN_CANCEL',
  'RETURNED',
  'TO_RETURN',
  'REFUNDED',
  'REVERSE_ORDER',
  'LOST_BY_3PL',
  'DAMAGED_BY_3PL',
]);

export function evaluateOrderDataIntegrity(
  order: Pick<OrderEntity, 'status' | 'total_amount' | 'channel'>,
  items: ReadonlyArray<Pick<OrderItemEntity, 'price' | 'quantity'>>
): OrderDataIntegrityStatus {
  const st = String(order.status ?? '').trim().toUpperCase();
  if (!st || INCOMPLETE_ORDER_STATUSES.has(st)) {
    return 'INCOMPLETE_UNVERIFIED_STATUS';
  }
  const itemsCount = Array.isArray(items) ? items.length : 0;
  if (itemsCount === 0) {
    return 'INCOMPLETE_MISSING_ITEMS';
  }
  const totalAmt = Number(order.total_amount ?? 0);
  const itemsSum = items.reduce(
    (sum, it) => sum + Number(it.price ?? 0) * Number(it.quantity || 1),
    0
  );
  if (!TERMINAL_NON_ACTIONABLE_STATUSES.has(st) && totalAmt <= 0 && itemsSum > 0) {
    return 'INCOMPLETE_UNVERIFIED_PRICE';
  }
  return 'COMPLETE';
}

export interface OrderWithItems extends OrderEntity {
  readonly items: ReadonlyArray<OrderItemEntity>;
  readonly source_created_at_status?: OrderSourceCreatedAtStatus;
  readonly data_integrity_status?: OrderDataIntegrityStatus;
  readonly logistics_timeline?: OrderLogisticsTimelineSummary;
  readonly oms?: OrderOmsReadModel;
  readonly finance_summary?: OrderFinanceSummary;
  readonly pick_summary?: OrderPickSummary;
}

export interface OrderQueryFilter {
  readonly tenantId?: string;
  readonly role?: string;
  readonly shopId?: string;
  readonly allowedShopIds?: ReadonlyArray<string>;
  readonly warehouseStatus?: WarehouseStatus;
  readonly status?: string;
  readonly search?: string;
  readonly orderSn?: string;
  readonly channel?: string;
  readonly mainBucket?: string;
  readonly subBucket?: string;
  readonly printState?: string;
  readonly shippingSpeed?: string;
  readonly skuSearch?: string;
  readonly sort?: OrderSortMode | string;
  readonly bucket?: R2Bucket;
  readonly scope?: OrderPeriodScope;
  readonly month?: string;
  readonly createdFromMs?: number;
  readonly createdToMs?: number;
  readonly referenceNowMs?: number;
  readonly page?: number;
  readonly limit?: number;
  readonly includeTotal?: boolean;
  readonly cursor?: string;
  readonly countCacheTtlMs?: number;
  readonly enforcePeriodOnSearch?: boolean;
}

export interface OrderListPeriodMeta {
  readonly scope: OrderPeriodScope | 'custom';
  readonly month?: string;
  readonly startMs?: number;
  readonly endMs?: number;
  readonly currentMonth: string;
  readonly timezone: 'Asia/Ho_Chi_Minh';
}

export interface OrderPeriodSummaryFilter {
  readonly tenantId?: string;
  readonly role?: string;
  readonly shopId?: string;
  readonly allowedShopIds?: ReadonlyArray<string>;
  readonly referenceNowMs?: number;
  readonly summaryCacheTtlMs?: number;
}

export interface OrderPeriodSummary {
  readonly currentMonth: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly currentMonthOrders: number;
  readonly historyOrders: number;
  readonly oldPendingCount: number;
  readonly oldComplaintsCount: number;
}

export interface BatchArrangeShipmentResult {
  readonly succeeded: ReadonlyArray<{
    readonly orderSn: string;
    readonly trackingNumber: string;
    readonly carrier: string;
    readonly idempotentReplay?: boolean;
  }>;
  readonly failed: ReadonlyArray<{
    readonly orderSn: string;
    readonly reason: string;
    readonly status?: string;
    readonly carrier?: string;
  }>;
}

const ARRANGED_WAREHOUSE_STATUSES: ReadonlySet<string> = new Set([
  'CHO_IN_DON',
  'DA_IN_DON',
  'CHO_DONG_GOI',
  'DA_DONG_GOI',
  'CHO_GIAO_HANG',
  'DA_GIAO_HANG',
]);

export class OrderService {
  private readonly inFlightArrangements = new Set<string>();
  private readonly periodSummaryInFlight = new WeakMap<object, Map<string, Promise<OrderPeriodSummary>>>();
  private readonly logisticsTimelineService = new OrderLogisticsTimelineService();

  /**
   * Queries orders using strict Composite Index patterns (Rule 28)
   */
  async listOrders(
    db: D1Database,
    filter: OrderQueryFilter
  ): Promise<{
    orders: ReadonlyArray<OrderWithItems>;
    total: number | null;
    hasNext?: boolean;
    nextCursor?: string | null;
    period?: OrderListPeriodMeta;
  }> {
    const rawPage = Number(filter.page);
    const page = Number.isFinite(rawPage) ? Math.max(1, Math.trunc(rawPage)) : 1;
    const rawLimit = Number(filter.limit);
    const limit = Number.isFinite(rawLimit) ? Math.min(200, Math.max(1, Math.trunc(rawLimit))) : 20;
    const offset = (page - 1) * limit;
    const includeTotal = filter.includeTotal !== false;
    const requestedShopId = filter.shopId?.trim() || '';

    // Defense-in-depth fail-closed RBAC parity with getOrderPeriodSummary
    if (filter.allowedShopIds && !filter.allowedShopIds.includes('*')) {
      if (
        filter.allowedShopIds.length === 0 ||
        (requestedShopId && !filter.allowedShopIds.includes(requestedShopId))
      ) {
        return {
          orders: [],
          total: includeTotal ? 0 : null,
          hasNext: false,
          nextCursor: null,
        };
      }
    }

    const baseWhereClauses: string[] = [];
    const baseBindArgs: any[] = [];

    // Filter out synthetic test pings (SHP_... / LZD_...)
    baseWhereClauses.push("(order_sn NOT LIKE 'SHP_%' AND order_sn NOT LIKE 'LZD_%')");

    if (requestedShopId) {
      baseWhereClauses.push('shop_id = ?');
      baseBindArgs.push(requestedShopId);
    } else if (filter.allowedShopIds && filter.allowedShopIds.length > 0 && !filter.allowedShopIds.includes('*')) {
      const ph = filter.allowedShopIds.map(() => '?').join(',');
      baseWhereClauses.push(`shop_id IN (${ph})`);
      baseBindArgs.push(...filter.allowedShopIds);
    }

    if (filter.warehouseStatus) {
      baseWhereClauses.push('warehouse_status = ?');
      baseBindArgs.push(filter.warehouseStatus);
    } else if (filter.status) {
      baseWhereClauses.push('status = ?');
      baseBindArgs.push(filter.status);
    }

    if (filter.orderSn?.trim()) {
      baseWhereClauses.push('order_sn = ?');
      baseBindArgs.push(filter.orderSn.trim());
    }

    if (filter.channel?.trim()) {
      baseWhereClauses.push('channel = ?');
      baseBindArgs.push(filter.channel.trim());
    }

    const schemaCols = await inspectOrdersMetadataColumns(db);
    if (filter.search?.trim()) {
      const search = filter.search.trim();
      if (schemaCols.hasPackageNumber) {
        baseWhereClauses.push('(order_sn = ? OR tracking_number = ? OR package_number = ?)');
        baseBindArgs.push(search, search, search);
      } else {
        baseWhereClauses.push('(order_sn = ? OR tracking_number = ?)');
        baseBindArgs.push(search, search);
      }
    }

    const bucketSql = buildBucketPredicateSql(
      {
        mainBucket: filter.mainBucket,
        subBucket: filter.subBucket,
        printState: filter.printState,
        shippingSpeed: filter.shippingSpeed,
        skuSearch: filter.skuSearch,
      },
      schemaCols
    );
    if (bucketSql.clauses.length > 0) {
      baseWhereClauses.push(...bucketSql.clauses);
      baseBindArgs.push(...bucketSql.binds);
    }

    const hasExactLookup = Boolean(filter.orderSn?.trim() || filter.search?.trim());
    const hasExplicitFrom = typeof filter.createdFromMs === 'number' && Number.isFinite(filter.createdFromMs);
    const hasExplicitTo = typeof filter.createdToMs === 'number' && Number.isFinite(filter.createdToMs);
    const rawScope = typeof filter.scope === 'string' ? filter.scope.trim() : undefined;
    if (rawScope !== undefined && rawScope !== '' && !isValidOrderPeriodScope(rawScope)) {
      throw new Error(`INVALID_ORDER_PERIOD_SCOPE: Unsupported order period scope "${rawScope}".`);
    }
    const rawMonth = typeof filter.month === 'string' ? filter.month.trim() : '';
    const hasPeriodParam = Boolean(hasExplicitFrom || hasExplicitTo || rawScope || rawMonth);

    let dateFilterApplied = false;
    let periodMeta: OrderListPeriodMeta | undefined;
    let upperCreatedBoundMs: number | undefined;
    let trailingPeriodClause: string | undefined;

    if ((!hasExactLookup || filter.enforcePeriodOnSearch === true) && hasPeriodParam) {
      const currentMonth = getVietnamCurrentMonthKey(filter.referenceNowMs);
      const currentMonthRange = resolveVietnamMonthRange(currentMonth);

      if (hasExplicitFrom || hasExplicitTo) {
        if (hasExplicitFrom) {
          baseWhereClauses.push('created_at >= ?');
          baseBindArgs.push(filter.createdFromMs);
        } else {
          baseWhereClauses.push('created_at > 0');
        }
        if (hasExplicitTo) {
          upperCreatedBoundMs = filter.createdToMs;
        }
        dateFilterApplied = true;
        periodMeta = {
          scope: rawScope && isValidOrderPeriodScope(rawScope) ? rawScope : 'custom',
          ...(hasExplicitFrom ? { startMs: filter.createdFromMs } : {}),
          ...(hasExplicitTo ? { endMs: filter.createdToMs } : {}),
          currentMonth,
          timezone: 'Asia/Ho_Chi_Minh',
        };
      } else if (rawScope === 'month' || (rawMonth !== '' && rawScope !== 'all')) {
        const range = resolveVietnamMonthRange(rawMonth);
        baseWhereClauses.push('created_at >= ?');
        baseBindArgs.push(range.startMs);
        upperCreatedBoundMs = range.endMs;
        dateFilterApplied = true;
        periodMeta = {
          scope: 'month',
          month: range.month,
          startMs: range.startMs,
          endMs: range.endMs,
          currentMonth,
          timezone: 'Asia/Ho_Chi_Minh',
        };
      } else if (rawScope === 'current_month') {
        baseWhereClauses.push('created_at >= ?');
        baseBindArgs.push(currentMonthRange.startMs);
        upperCreatedBoundMs = currentMonthRange.endMs;
        dateFilterApplied = true;
        periodMeta = {
          scope: 'current_month',
          month: currentMonthRange.month,
          startMs: currentMonthRange.startMs,
          endMs: currentMonthRange.endMs,
          currentMonth,
          timezone: 'Asia/Ho_Chi_Minh',
        };
      } else if (rawScope === 'history') {
        baseWhereClauses.push('created_at > 0');
        upperCreatedBoundMs = currentMonthRange.startMs;
        dateFilterApplied = true;
        periodMeta = {
          scope: 'history',
          endMs: currentMonthRange.startMs,
          currentMonth,
          timezone: 'Asia/Ho_Chi_Minh',
        };
      } else if (rawScope === 'old_pending') {
        baseWhereClauses.push('created_at > 0');
        upperCreatedBoundMs = currentMonthRange.startMs;
        trailingPeriodClause =
          "warehouse_status IN ('CHO_XAC_NHAN', 'CHO_IN_DON', 'CHO_DONG_GOI', 'CHO_GIAO_HANG')";
        dateFilterApplied = true;
        periodMeta = {
          scope: 'old_pending',
          endMs: currentMonthRange.startMs,
          currentMonth,
          timezone: 'Asia/Ho_Chi_Minh',
        };
      } else if (rawScope === 'old_complaints') {
        baseWhereClauses.push('created_at > 0');
        upperCreatedBoundMs = currentMonthRange.startMs;
        trailingPeriodClause = "warehouse_status = 'KHIEU_NAI'";
        dateFilterApplied = true;
        periodMeta = {
          scope: 'old_complaints',
          endMs: currentMonthRange.startMs,
          currentMonth,
          timezone: 'Asia/Ho_Chi_Minh',
        };
      } else if (rawScope === 'all') {
        periodMeta = {
          scope: 'all',
          currentMonth,
          timezone: 'Asia/Ho_Chi_Minh',
        };
      }
    }

    let decodedCursor: OrderCursorPayload | null = null;
    if (filter.cursor !== undefined) {
      decodedCursor = decodeOrderCursor(filter.cursor);
      const expectedMode: OrderCursorMode = dateFilterApplied ? 'created_at' : 'updated_at';
      if (decodedCursor.m !== expectedMode) {
        throw new Error('INVALID_ORDER_CURSOR: Cursor mode mismatch for current sort order.');
      }
    }

    const dataWhereClauses: string[] = [...baseWhereClauses];
    const dataBindArgs: any[] = [...baseBindArgs];

    if (upperCreatedBoundMs !== undefined) {
      baseWhereClauses.push('created_at < ?');
      baseBindArgs.push(upperCreatedBoundMs);
      // Omit redundant created_at < upperCreatedBoundMs on cursor data reads when cursor.ts < upperCreatedBoundMs
      // so SQLite performs a tighter upper-bounded range seek on existing `(created_at, ...)` / `(shop_id, created_at, ...)` indexes before partial tie sorting on `id`.
      if (!decodedCursor || decodedCursor.ts >= upperCreatedBoundMs) {
        dataWhereClauses.push('created_at < ?');
        dataBindArgs.push(upperCreatedBoundMs);
      }
    }

    if (trailingPeriodClause) {
      baseWhereClauses.push(trailingPeriodClause);
      dataWhereClauses.push(trailingPeriodClause);
    }

    if (decodedCursor) {
      dataWhereClauses.push(dateFilterApplied ? '(created_at, id) < (?, ?)' : '(updated_at, id) < (?, ?)');
      dataBindArgs.push(decodedCursor.ts, decodedCursor.id);
    }

    const baseWhereSql = baseWhereClauses.length > 0 ? `WHERE ${baseWhereClauses.join(' AND ')}` : '';
    const dataWhereSql = dataWhereClauses.length > 0 ? `WHERE ${dataWhereClauses.join(' AND ')}` : '';
    const sortResolution = resolveOrderBySql(filter.sort, dateFilterApplied);
    const orderBySql = sortResolution.orderBySql;

    // Data query FIRST using composite index (updated_at DESC, id DESC or created_at DESC, id DESC)
    const dataQuery = decodedCursor
      ? `
      SELECT * FROM orders
      ${dataWhereSql}
      ${orderBySql}
      LIMIT ?;
    `
      : `
      SELECT * FROM orders
      ${dataWhereSql}
      ${orderBySql}
      LIMIT ? OFFSET ?;
    `;
    const dataRes = decodedCursor
      ? await db.prepare(dataQuery).bind(...dataBindArgs, limit + 1).all<OrderEntity>()
      : await db.prepare(dataQuery).bind(...dataBindArgs, limit + 1, offset).all<OrderEntity>();

    let rawOrders = dataRes.results ?? [];
    if (
      rawOrders.length === 0 &&
      !decodedCursor &&
      page === 1 &&
      filter.search?.trim() &&
      !filter.orderSn?.trim() &&
      baseWhereClauses.length > 0
    ) {
      const searchStr = filter.search.trim();
      const escapedSearch = `%${searchStr.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_')}%`;
      const searchClauseIdx = baseWhereClauses.findIndex((c) => c.startsWith('(order_sn = ? OR tracking_number = ?'));
      const searchBindCount = schemaCols.hasPackageNumber ? 3 : 2;
      if (searchClauseIdx >= 0) {
        const nonSearchClauses = [
          ...baseWhereClauses.slice(0, searchClauseIdx),
          ...baseWhereClauses.slice(searchClauseIdx + 1),
        ];
        const prefixBindCount = baseWhereClauses
          .slice(0, searchClauseIdx)
          .reduce((n, clause) => n + (clause.match(/\?/g) || []).length, 0);
        const nonSearchBinds = [
          ...baseBindArgs.slice(0, prefixBindCount),
          ...baseBindArgs.slice(prefixBindCount + searchBindCount),
        ];
        if (upperCreatedBoundMs !== undefined) {
          nonSearchClauses.push('created_at < ?');
          nonSearchBinds.push(upperCreatedBoundMs);
        }
        if (trailingPeriodClause) {
          nonSearchClauses.push(trailingPeriodClause);
        }
        nonSearchClauses.push(
          "(LOWER(COALESCE(buyer_name,'')) LIKE LOWER(?) ESCAPE '\\' OR EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = orders.id AND (UPPER(COALESCE(oi.sku,'')) LIKE UPPER(?) ESCAPE '\\' OR UPPER(COALESCE(oi.item_name,'')) LIKE UPPER(?) ESCAPE '\\')))"
        );
        nonSearchBinds.push(escapedSearch, escapedSearch, escapedSearch);
        const fallbackSql = `SELECT * FROM orders WHERE ${nonSearchClauses.join(' AND ')} ${orderBySql} LIMIT ?;`;
        const fallbackRes = await db.prepare(fallbackSql).bind(...nonSearchBinds, limit + 1).all<OrderEntity>();
        rawOrders = fallbackRes.results ?? [];
      }
    }
    const hasNext = rawOrders.length > limit;
    const orders = hasNext ? rawOrders.slice(0, limit) : rawOrders;

    let nextCursor: string | null = null;
    if (hasNext && orders.length > 0 && sortResolution.usesDefaultCursorOrder) {
      const lastOrder = orders[orders.length - 1];
      const cursorTs = dateFilterApplied
        ? Number(lastOrder.created_at)
        : Number(lastOrder.updated_at);
      const cursorId = String(lastOrder.id ?? '').trim();
      if (Number.isFinite(cursorTs) && Number.isInteger(cursorTs) && cursorId.length > 0) {
        nextCursor = encodeOrderCursor({
          m: dateFilterApplied ? 'created_at' : 'updated_at',
          ts: cursorTs,
          id: cursorId,
        });
      }
    }

    const countCacheTtlMs =
      typeof filter.countCacheTtlMs === 'number' &&
      Number.isFinite(filter.countCacheTtlMs) &&
      filter.countCacheTtlMs > 0
        ? filter.countCacheTtlMs
        : 0;
    const isPartialPageShortCircuit =
      !decodedCursor && orders.length < limit && (page === 1 || orders.length > 0);

    let total: number | null;
    if (isPartialPageShortCircuit) {
      total = offset + orders.length;
    } else if (!includeTotal) {
      total = null;
    } else if (countCacheTtlMs > 0 && !hasExactLookup) {
      const cacheScope = {
        tenantId: filter.tenantId,
        role: filter.role,
        shopId: requestedShopId || undefined,
        allowedShopIds: filter.allowedShopIds,
      };
      const scopePrefix = buildOrderReadCacheScopePrefix(cacheScope);
      const countCacheKey = `${scopePrefix}|${JSON.stringify({
        warehouseStatus: filter.warehouseStatus || '',
        status: !filter.warehouseStatus && filter.status ? filter.status : '',
        channel: filter.channel?.trim() || '',
        mainBucket: filter.mainBucket || '',
        subBucket: filter.subBucket || '',
        printState: filter.printState || '',
        shippingSpeed: filter.shippingSpeed || '',
        skuSearch: filter.skuSearch || '',
        dateFilterApplied,
        scope: periodMeta?.scope || '',
        month: periodMeta?.month || '',
        startMs: periodMeta?.startMs ?? null,
        endMs: periodMeta?.endMs ?? null,
      })}`;
      const epochBefore = getOrderReadCacheMutationEpoch(db as unknown as object);
      const cachedTotal = getCachedOrderCount(db as unknown as object, countCacheKey);
      if (cachedTotal !== undefined) {
        total = cachedTotal;
      } else {
        const countQuery = `SELECT COUNT(*) as total FROM orders ${baseWhereSql};`;
        const countRes = await db.prepare(countQuery).bind(...baseBindArgs).first<{ total: number }>();
        total = Number(countRes?.total ?? 0);
        setCachedOrderCount(
          db as unknown as object,
          cacheScope,
          countCacheKey,
          total,
          countCacheTtlMs,
          epochBefore
        );
      }
    } else {
      // Direct uncached COUNT(*) guarantees exact pagination across all isolates and out-of-band writers.
      const countQuery = `SELECT COUNT(*) as total FROM orders ${baseWhereSql};`;
      const countRes = await db.prepare(countQuery).bind(...baseBindArgs).first<{ total: number }>();
      total = Number(countRes?.total ?? 0);
    }

    if (orders.length === 0) {
      return {
        orders: [],
        total,
        hasNext,
        nextCursor,
        ...(periodMeta ? { period: periodMeta } : {}),
      };
    }

    // Batch fetch order_items keyed by the SCOPED order ids selected above (never by order_sn:
    // the same order_sn can exist in more than one shop/channel, which would leak line items).
    try {
      const orderIds = orders.map((o) => o.id).filter(Boolean);
      if (orderIds.length > 0) {
        const wanted = new Set(orderIds);
        const chunkSize = 50;
        const itemsByOrderId = new Map<string, OrderItemEntity[]>();
        for (let i = 0; i < orderIds.length; i += chunkSize) {
          const chunk = orderIds.slice(i, i + chunkSize);
          const placeholders = chunk.map(() => '?').join(',');
          const itemsRes = await db
            .prepare(`SELECT * FROM order_items WHERE order_id IN (${placeholders})`)
            .bind(...chunk)
            .all<OrderItemEntity>();
          for (const item of itemsRes?.results ?? []) {
            if (!wanted.has(item.order_id)) continue; // isolation: ignore rows outside the scoped order set
            const list = itemsByOrderId.get(item.order_id) || [];
            list.push(item);
            itemsByOrderId.set(item.order_id, list);
          }
        }

        const timelinesByOrderId = await this.logisticsTimelineService.getTimelinesByOrderIds(
          db,
          orderIds,
          {
            previewLimit: 2,
            shopId: filter.shopId,
            allowedShopIds: filter.allowedShopIds,
          }
        );

        const readModelsByKey = await batchEnrichOrderReadModels(db, filter.bucket, orders);

        return {
          orders: orders.map((o) => {
            const items = itemsByOrderId.get(o.id) || [];
            const timeline = timelinesByOrderId.get(o.id);
            const rmKey = `${String(o.channel || '').trim().toLowerCase()}\0${String(o.shop_id || '').trim()}\0${String(o.order_sn || '').trim()}`;
            const rm = readModelsByKey.get(rmKey);
            return {
              ...o,
              source_created_at_status: resolveOrderSourceCreatedAtStatus(o.created_at),
              data_integrity_status: evaluateOrderDataIntegrity(o, items),
              items,
              ...(timeline ? { logistics_timeline: timeline } : {}),
              ...(rm ? { oms: rm.oms, finance_summary: rm.finance, pick_summary: rm.pick } : {}),
            };
          }),
          total,
          hasNext,
          nextCursor,
          ...(periodMeta ? { period: periodMeta } : {}),
        };
      }
    } catch (_err) {
      // In case of mockDb in unit tests or older schema without order_items
    }
    const fallbackReadModels = await batchEnrichOrderReadModels(db, filter.bucket, orders);
    return {
      orders: orders.map((o) => {
        const items = (o as any).items || [];
        const rmKey = `${String(o.channel || '').trim().toLowerCase()}\0${String(o.shop_id || '').trim()}\0${String(o.order_sn || '').trim()}`;
        const rm = fallbackReadModels.get(rmKey);
        return {
          ...o,
          source_created_at_status: resolveOrderSourceCreatedAtStatus(o.created_at),
          data_integrity_status: evaluateOrderDataIntegrity(o, items),
          items,
          ...(rm ? { oms: rm.oms, finance_summary: rm.finance, pick_summary: rm.pick } : {}),
        };
      }),
      total,
      hasNext,
      nextCursor,
      ...(periodMeta ? { period: periodMeta } : {}),
    };
  }

  /**
   * Authoritative server-side bucket counters across the active shop/period/channel scope.
   */
  async getOrderBucketCounts(
    db: D1Database,
    filter: Pick<
      OrderQueryFilter,
      'tenantId' | 'role' | 'shopId' | 'allowedShopIds' | 'channel' | 'scope' | 'month' | 'createdFromMs' | 'createdToMs' | 'referenceNowMs'
    > & { readonly useCache?: boolean } = {}
  ): Promise<OrderBucketCountsSnapshot> {
    const requestedShopId = filter.shopId?.trim() || '';
    const whereClauses: string[] = ["(order_sn NOT LIKE 'SHP_%' AND order_sn NOT LIKE 'LZD_%')"];
    const bindArgs: unknown[] = [];

    if (requestedShopId) {
      whereClauses.push('shop_id = ?');
      bindArgs.push(requestedShopId);
    } else if (filter.allowedShopIds && filter.allowedShopIds.length > 0 && !filter.allowedShopIds.includes('*')) {
      whereClauses.push(`shop_id IN (${filter.allowedShopIds.map(() => '?').join(',')})`);
      bindArgs.push(...filter.allowedShopIds);
    }

    if (filter.channel?.trim() && filter.channel.trim().toLowerCase() !== 'all') {
      whereClauses.push('channel = ?');
      bindArgs.push(filter.channel.trim().toLowerCase());
    }

    const hasExplicitFrom = typeof filter.createdFromMs === 'number' && Number.isFinite(filter.createdFromMs);
    const hasExplicitTo = typeof filter.createdToMs === 'number' && Number.isFinite(filter.createdToMs);
    const rawScope = typeof filter.scope === 'string' ? filter.scope.trim() : '';
    const rawMonth = typeof filter.month === 'string' ? filter.month.trim() : '';

    if (hasExplicitFrom || hasExplicitTo) {
      if (hasExplicitFrom) {
        whereClauses.push('created_at >= ?');
        bindArgs.push(filter.createdFromMs);
      } else {
        whereClauses.push('created_at > 0');
      }
      if (hasExplicitTo) {
        whereClauses.push('created_at < ?');
        bindArgs.push(filter.createdToMs);
      }
    } else if (rawScope === 'month' || (rawMonth !== '' && rawScope !== 'all')) {
      const range = resolveVietnamMonthRange(rawMonth);
      whereClauses.push('created_at >= ? AND created_at < ?');
      bindArgs.push(range.startMs, range.endMs);
    } else if (rawScope === 'current_month') {
      const range = resolveVietnamMonthRange(getVietnamCurrentMonthKey(filter.referenceNowMs));
      whereClauses.push('created_at >= ? AND created_at < ?');
      bindArgs.push(range.startMs, range.endMs);
    } else if (rawScope === 'history') {
      const range = resolveVietnamMonthRange(getVietnamCurrentMonthKey(filter.referenceNowMs));
      whereClauses.push('created_at > 0 AND created_at < ?');
      bindArgs.push(range.startMs);
    }

    return queryOrderBucketCounts(db, {
      tenantId: filter.tenantId,
      role: filter.role,
      shopId: requestedShopId || undefined,
      allowedShopIds: filter.allowedShopIds,
      channel: filter.channel,
      whereClauses,
      bindArgs,
      scopeKeySuffix: JSON.stringify({
        ch: filter.channel?.trim() || '',
        sc: rawScope || '',
        mo: rawMonth || '',
        from: hasExplicitFrom ? filter.createdFromMs : null,
        to: hasExplicitTo ? filter.createdToMs : null,
      }),
      useCache: filter.useCache,
    });
  }

  /**
   * Computes exact RBAC-scoped order counts across current Vietnam month, prior history,
   * historical pending fulfillment queues, and historical complaints.
   */
  async getOrderPeriodSummary(
    db: D1Database,
    filter: OrderPeriodSummaryFilter = {}
  ): Promise<OrderPeriodSummary> {
    const currentMonth = getVietnamCurrentMonthKey(filter.referenceNowMs);
    const range = resolveVietnamMonthRange(currentMonth);
    const requestedShopId = filter.shopId?.trim() || '';

    if (filter.allowedShopIds && !filter.allowedShopIds.includes('*')) {
      if (
        filter.allowedShopIds.length === 0 ||
        (requestedShopId && !filter.allowedShopIds.includes(requestedShopId))
      ) {
        return {
          currentMonth,
          startMs: range.startMs,
          endMs: range.endMs,
          currentMonthOrders: 0,
          historyOrders: 0,
          oldPendingCount: 0,
          oldComplaintsCount: 0,
        };
      }
    }

    const summaryCacheTtlMs =
      typeof filter.summaryCacheTtlMs === 'number' &&
      Number.isFinite(filter.summaryCacheTtlMs) &&
      filter.summaryCacheTtlMs > 0
        ? filter.summaryCacheTtlMs
        : 0;
    const cacheScope = {
      tenantId: filter.tenantId,
      role: filter.role,
      shopId: requestedShopId || undefined,
      allowedShopIds: filter.allowedShopIds,
    };
    const summaryCacheKey =
      summaryCacheTtlMs > 0
        ? `${buildOrderReadCacheScopePrefix(cacheScope)}|${currentMonth}|${range.startMs}|${range.endMs}`
        : '';
    const epochBefore =
      summaryCacheTtlMs > 0 ? getOrderReadCacheMutationEpoch(db as unknown as object) : 0;

    if (summaryCacheTtlMs > 0) {
      const cachedSummary = getCachedOrderPeriodSummary(
        db as unknown as object,
        summaryCacheKey
      );
      if (cachedSummary) {
        return cachedSummary;
      }
      const dbFlightMap = this.periodSummaryInFlight.get(db as unknown as object);
      const existingFlight = dbFlightMap?.get(summaryCacheKey);
      if (existingFlight) {
        return existingFlight;
      }
    }

    const baseClauses: string[] = [
      "(order_sn NOT LIKE 'SHP_%' AND order_sn NOT LIKE 'LZD_%')",
    ];
    const baseBinds: unknown[] = [];
    let isShopScoped = false;

    if (requestedShopId) {
      isShopScoped = true;
      baseClauses.push('shop_id = ?');
      baseBinds.push(requestedShopId);
    } else if (
      filter.allowedShopIds &&
      filter.allowedShopIds.length > 0 &&
      !filter.allowedShopIds.includes('*')
    ) {
      isShopScoped = true;
      const ph = filter.allowedShopIds.map(() => '?').join(',');
      baseClauses.push(`shop_id IN (${ph})`);
      baseBinds.push(...filter.allowedShopIds);
    }

    const baseWhere = baseClauses.join(' AND ');
    const complaintsQuerySql = isShopScoped
      ? `SELECT COUNT(*) as total FROM orders WHERE ${baseWhere} AND created_at > 0 AND created_at < ? AND warehouse_status = 'KHIEU_NAI';`
      : `WITH RECURSIVE distinct_shops(s) AS (
          SELECT MIN(shop_id) FROM orders
          UNION ALL
          SELECT (SELECT MIN(shop_id) FROM orders WHERE shop_id > s)
          FROM distinct_shops
          WHERE s IS NOT NULL
        )
        SELECT COUNT(*) as total FROM orders WHERE ${baseWhere} AND shop_id IN (SELECT s FROM distinct_shops WHERE s IS NOT NULL) AND created_at > 0 AND created_at < ? AND warehouse_status = 'KHIEU_NAI';`;

    const runSummaryQueries = async (): Promise<OrderPeriodSummary> => {
      const [currentRes, historyRes, pendingRes, complaintsRes] = await Promise.all([
        db
          .prepare(
            `SELECT COUNT(*) as total FROM orders WHERE ${baseWhere} AND created_at >= ? AND created_at < ?;`
          )
          .bind(...baseBinds, range.startMs, range.endMs)
          .first<{ total: number }>(),
        db
          .prepare(`SELECT COUNT(*) as total FROM orders WHERE ${baseWhere} AND created_at > 0 AND created_at < ?;`)
          .bind(...baseBinds, range.startMs)
          .first<{ total: number }>(),
        db
          .prepare(
            `SELECT COUNT(*) as total FROM orders WHERE ${baseWhere} AND created_at > 0 AND created_at < ? AND warehouse_status IN ('CHO_XAC_NHAN', 'CHO_IN_DON', 'CHO_DONG_GOI', 'CHO_GIAO_HANG');`
          )
          .bind(...baseBinds, range.startMs)
          .first<{ total: number }>(),
        db
          .prepare(complaintsQuerySql)
          .bind(...baseBinds, range.startMs)
          .first<{ total: number }>(),
      ]);

      const summary: OrderPeriodSummary = {
        currentMonth,
        startMs: range.startMs,
        endMs: range.endMs,
        currentMonthOrders: Number(currentRes?.total ?? 0),
        historyOrders: Number(historyRes?.total ?? 0),
        oldPendingCount: Number(pendingRes?.total ?? 0),
        oldComplaintsCount: Number(complaintsRes?.total ?? 0),
      };

      if (summaryCacheTtlMs > 0) {
        setCachedOrderPeriodSummary(
          db as unknown as object,
          cacheScope,
          summaryCacheKey,
          summary,
          summaryCacheTtlMs,
          epochBefore
        );
      }

      return summary;
    };

    if (summaryCacheTtlMs > 0 && db && typeof db === 'object') {
      const dbKey = db as unknown as object;
      let dbFlightMap = this.periodSummaryInFlight.get(dbKey);
      if (!dbFlightMap) {
        dbFlightMap = new Map<string, Promise<OrderPeriodSummary>>();
        this.periodSummaryInFlight.set(dbKey, dbFlightMap);
      }
      const inflightPromise = runSummaryQueries().finally(() => {
        const currentMap = this.periodSummaryInFlight.get(dbKey);
        if (currentMap && currentMap.get(summaryCacheKey) === inflightPromise) {
          currentMap.delete(summaryCacheKey);
        }
      });
      dbFlightMap.set(summaryCacheKey, inflightPromise);
      return inflightPromise;
    }

    return runSummaryQueries();
  }

  /**
   * Retrieves full order detail including line items.
   * Items are fetched by the resolved order id (never order_sn). When the same order_sn exists in
   * more than one shop/channel the caller MUST pass `scope`; otherwise the lookup fails closed.
   */
  async getOrderDetail(
    db: D1Database,
    orderSn: string,
    scope: { readonly shopId?: string; readonly channel?: string } = {}
  ): Promise<OrderWithItems | null> {
    const clauses = ['order_sn = ?'];
    const binds: unknown[] = [orderSn];
    if (scope.shopId?.trim()) {
      clauses.push('shop_id = ?');
      binds.push(scope.shopId.trim());
    }
    if (scope.channel?.trim()) {
      clauses.push('channel = ?');
      binds.push(scope.channel.trim());
    }
    const matches = await db
      .prepare(`SELECT * FROM orders WHERE ${clauses.join(' AND ')} LIMIT 2`)
      .bind(...binds)
      .all<OrderEntity>();
    const rows = matches.results ?? [];

    if (rows.length === 0) return null;
    if (rows.length > 1) {
      throw new Error(`ORDER_AMBIGUOUS: order_sn "${orderSn}" exists in more than one shop/channel; pass shopId and channel.`);
    }
    const order = rows[0];

    const itemsRes = await db
      .prepare('SELECT * FROM order_items WHERE order_id = ?')
      .bind(order.id)
      .all<OrderItemEntity>();

    const orderItems = (itemsRes.results ?? []).filter((item) => item.order_id === order.id);
    const timelinesByOrderId = await this.logisticsTimelineService.getTimelinesByOrderIds(
      db,
      [order.id],
      {
        previewLimit: MAX_STORED_TIMELINE_EVENTS,
        shopId: scope.shopId,
      }
    );
    const timeline = timelinesByOrderId.get(order.id);
    return {
      ...order,
      source_created_at_status: resolveOrderSourceCreatedAtStatus(order.created_at),
      data_integrity_status: evaluateOrderDataIntegrity(order, orderItems),
      items: orderItems,
      ...(timeline ? { logistics_timeline: timeline } : {}),
    };
  }

  /**
   * Updates warehouse status with record-level shop/channel scoping and audit log inside an atomic batch.
   */
  async updateWarehouseStatus(
    db: D1Database,
    params: {
      readonly orderSn: string;
      readonly newStatus: WarehouseStatus;
      readonly operatorId: string;
      readonly shopId?: string;
      readonly channel?: string;
      readonly orderId?: string;
      readonly expectedCurrentStatus?: WarehouseStatus;
      readonly note?: string;
    }
  ): Promise<boolean> {
    const now = Date.now();
    const auditId = `aud_${params.orderSn}_${now}`;

    // Validate live query capability on D1
    const probeStmt = db.prepare('SELECT id, shop_id, channel, warehouse_status FROM orders WHERE order_sn = ? LIMIT 2').bind(params.orderSn);
    if (typeof (probeStmt as any)?.all !== 'function') {
      throw new Error('D1_CAPABILITY_ERROR: Database adapter must support .all() and .run() query execution.');
    }

    const clauses = ['order_sn = ?'];
    const binds: unknown[] = [params.orderSn];
    if (params.shopId?.trim()) {
      clauses.push('shop_id = ?');
      binds.push(params.shopId.trim());
    }
    if (params.channel?.trim()) {
      clauses.push('channel = ?');
      binds.push(params.channel.trim());
    }
    if (params.orderId?.trim()) {
      clauses.push('id = ?');
      binds.push(params.orderId.trim());
    }

    const lookupRes = await db
      .prepare(`SELECT id, shop_id, channel, status, warehouse_status, total_amount FROM orders WHERE ${clauses.join(' AND ')} LIMIT 2`)
      .bind(...binds)
      .all<Pick<OrderEntity, 'id' | 'shop_id' | 'channel' | 'status' | 'warehouse_status' | 'total_amount'>>();
    const rows = lookupRes.results ?? [];

    if (rows.length === 0) {
      return false;
    }
    if (rows.length > 1) {
      throw new Error(`ORDER_AMBIGUOUS: order_sn "${params.orderSn}" exists in more than one shop/channel; shopId and channel are required.`);
    }

    const target = rows[0];
    if (params.expectedCurrentStatus && target.warehouse_status !== params.expectedCurrentStatus) {
      return false;
    }

    if (ARRANGED_WAREHOUSE_STATUSES.has(params.newStatus)) {
      const targetStatusUpper = String(target.status ?? '').trim().toUpperCase();
      if (!targetStatusUpper || INCOMPLETE_ORDER_STATUSES.has(targetStatusUpper)) {
        return false;
      }
      let itemsCount = 0;
      let itemsSum = 0;
      let hasItemsQuery = false;
      try {
        const itemsStats = await db
          .prepare('SELECT COUNT(*) as cnt, COALESCE(SUM(price * quantity), 0) as items_sum FROM order_items WHERE order_id = ?')
          .bind(target.id)
          .first<{ cnt: number; items_sum: number }>();
        if (itemsStats && Number.isFinite(Number(itemsStats.cnt))) {
          hasItemsQuery = true;
          itemsCount = Number(itemsStats.cnt);
          itemsSum = Number(itemsStats.items_sum || 0);
        }
      } catch (_) {}

      const totalAmt = Number(target.total_amount ?? 0);
      if (hasItemsQuery) {
        if (String(target.channel || '').toLowerCase() === 'lazada' && itemsCount === 0) {
          return false;
        }
        if (totalAmt <= 0 && (itemsCount === 0 || itemsSum > 0)) {
          return false;
        }
      }
    }

    const updateStmt = db
      .prepare(`
        UPDATE orders
        SET warehouse_status = ?, updated_at = ?
        WHERE order_sn = ?
          AND id = ?
          AND shop_id = ?
          AND channel = ?
          AND warehouse_status = ?;
      `)
      .bind(
        params.newStatus,
        now,
        params.orderSn,
        target.id,
        target.shop_id,
        target.channel,
        target.warehouse_status
      );

    const updateRes = await updateStmt.run();
    const changes = (updateRes as any)?.meta?.changes;
    if (typeof changes === 'number' && changes !== 1) {
      return false;
    }

    const auditStmt = db
      .prepare(`
        INSERT INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
        VALUES (?, ?, ?, 'ORDER', ?, ?, ?);
      `)
      .bind(
        auditId,
        params.operatorId,
        `STATUS_CHANGE_TO_${params.newStatus}`,
        params.orderSn,
        params.note ?? `Moved to ${params.newStatus} (shop=${target.shop_id}, channel=${target.channel})`,
        now
      );

    try {
      await auditStmt.run();
    } catch (_) {
      // Safe fallback if audit table is absent in custom mock
    }

    // Pool runtime cutover hook (active only when inventory_pool_runtime.enabled = 1):
    // Fulfill an existing RESERVED pool reservation when warehouse handover completes.
    if (
      (params.newStatus === 'CHO_GIAO_HANG' || params.newStatus === 'DA_GIAO_HANG') &&
      String(target.status ?? '').trim().toUpperCase() !== 'CANCELLED'
    ) {
      try {
        const runtimeStmt = db.prepare('SELECT enabled FROM inventory_pool_runtime WHERE singleton = 1') as any;
        const runtimeRow =
          runtimeStmt && typeof runtimeStmt.first === 'function'
            ? await runtimeStmt.first<{ enabled?: number }>()
            : null;
        if (Number(runtimeRow?.enabled ?? 0) === 1) {
          const resRow = await db
            .prepare("SELECT id FROM inventory_order_reservations WHERE order_id = ? AND state = 'RESERVED' LIMIT 1")
            .bind(target.id)
            .first<{ id: string }>();
          if (resRow?.id) {
            await db
              .prepare(
                "INSERT OR IGNORE INTO inventory_order_reservation_events (id, reservation_id, event_type, created_by, created_at) VALUES (?, ?, 'FULFILL', ?, ?)"
              )
              .bind(crypto.randomUUID(), resRow.id, params.operatorId, now)
              .run();
          }
        }
      } catch (poolErr: unknown) {
        const msg = String((poolErr as Error)?.message ?? poolErr);
        if (!/no such table:\s*(?:main\.)?inventory_(?:pool_runtime|order_reservation)/i.test(msg)) {
          throw poolErr;
        }
      }
    }

    invalidateOrderReadCache(db as unknown as object, target.shop_id);
    return true;
  }

  /**
   * Updates the operator internal note (`orders.internal_note`) with strict shop/tenant scoping.
   */
  async updateOrderInternalNote(
    db: D1Database,
    params: {
      readonly orderSn: string;
      readonly shopId?: string;
      readonly allowedShopIds?: ReadonlyArray<string>;
      readonly note: string | null;
      readonly operatorId: string;
    }
  ): Promise<{
    readonly ok: boolean;
    readonly reason?: 'ORDER_NOT_FOUND' | 'FORBIDDEN_SHOP_SCOPE' | 'SCHEMA_NOT_READY' | 'NOTE_TOO_LONG';
    readonly orderSn?: string;
    readonly shopId?: string;
    readonly internalNote?: string | null;
    readonly updatedAt?: number;
  }> {
    const cleanOrderSn = String(params.orderSn || '').trim();
    if (!cleanOrderSn) {
      return { ok: false, reason: 'ORDER_NOT_FOUND' };
    }
    const cleanShopId = typeof params.shopId === 'string' && params.shopId.trim() ? params.shopId.trim() : undefined;
    const rawNote = params.note === null || params.note === undefined ? '' : String(params.note).trim();
    if (rawNote.length > 500) {
      return { ok: false, reason: 'NOTE_TOO_LONG' };
    }
    const normalizedNote = rawNote.length > 0 ? rawNote : null;

    const schemaCols = await inspectOrdersMetadataColumns(db);
    if (!schemaCols.hasInternalNote) {
      return { ok: false, reason: 'SCHEMA_NOT_READY' };
    }

    const res = cleanShopId
      ? await db
          .prepare('SELECT id, shop_id, channel, order_sn FROM orders WHERE order_sn = ? AND shop_id = ? LIMIT 1')
          .bind(cleanOrderSn, cleanShopId)
          .all<{ id: string; shop_id: string; channel: string; order_sn: string }>()
      : await db
          .prepare('SELECT id, shop_id, channel, order_sn FROM orders WHERE order_sn = ? LIMIT 2')
          .bind(cleanOrderSn)
          .all<{ id: string; shop_id: string; channel: string; order_sn: string }>();
    const rows = res.results ?? [];
    if (rows.length === 0) {
      return { ok: false, reason: 'ORDER_NOT_FOUND' };
    }
    if (rows.length > 1 && !cleanShopId) {
      return { ok: false, reason: 'FORBIDDEN_SHOP_SCOPE' };
    }

    const target = rows[0];
    if (params.allowedShopIds && params.allowedShopIds.length > 0 && !params.allowedShopIds.includes(target.shop_id)) {
      return { ok: false, reason: 'FORBIDDEN_SHOP_SCOPE' };
    }

    const now = Date.now();
    await db
      .prepare('UPDATE orders SET internal_note = ?, updated_at = ? WHERE id = ? AND shop_id = ? AND order_sn = ?')
      .bind(normalizedNote, now, target.id, target.shop_id, target.order_sn)
      .run();

    try {
      await db
        .prepare(`
          INSERT INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
          VALUES (?, ?, 'ORDER_INTERNAL_NOTE_UPDATE', 'ORDER', ?, ?, ?);
        `)
        .bind(
          `aud_note_${target.order_sn}_${now}_${crypto.randomUUID().slice(0, 6)}`,
          params.operatorId || 'operator',
          target.order_sn,
          normalizedNote
            ? `Updated note (len=${normalizedNote.length}, shop=${target.shop_id})`
            : `Cleared internal note (shop=${target.shop_id})`,
          now
        )
        .run();
    } catch (_) {}

    invalidateOrderReadCache(db as unknown as object, target.shop_id);
    return {
      ok: true,
      orderSn: target.order_sn,
      shopId: target.shop_id,
      internalNote: normalizedNote,
      updatedAt: now,
    };
  }

  /**
   * Batch arranges shipment via channel connector with pre-vendor shop/channel ownership validation,
   * idempotent replay protection, single-flight concurrency lock, and post-result CAS D1 mutation.
   */
  async batchArrangeShipment(
    db: D1Database,
    registry: ConnectorRegistry,
    params: {
      readonly shopId: string;
      readonly channelId: string;
      readonly orderSns: ReadonlyArray<string>;
      readonly authContext: ChannelAuthContext;
      readonly operatorId: string;
    }
  ): Promise<BatchArrangeShipmentResult> {
    const shopId = String(params.shopId || '').trim();
    const channelId = String(params.channelId || '').trim();
    if (!shopId) {
      throw new Error('MISSING_SHOP_ID: shopId is required for batchArrangeShipment.');
    }
    if (!channelId) {
      throw new Error('MISSING_CHANNEL_ID: channelId is required for batchArrangeShipment.');
    }

    const connector = registry.resolve(channelId);
    const succeeded: Array<{ orderSn: string; trackingNumber: string; carrier: string; idempotentReplay?: boolean }> = [];
    const failed: Array<{ orderSn: string; reason: string; status?: string; carrier?: string }> = [];
    const now = Date.now();

    const probeStmt = db.prepare('SELECT id FROM orders WHERE order_sn = ? LIMIT 1').bind('__probe__');
    if (typeof (probeStmt as any)?.all !== 'function') {
      throw new Error('D1_CAPABILITY_ERROR: Database adapter must support .all() and .run() query execution.');
    }

    for (const rawOrderSn of params.orderSns) {
      const orderSn = String(rawOrderSn || '').trim();
      if (!orderSn) continue;

      const lockKey = `${shopId}:${channelId}:${orderSn}`;
      if (this.inFlightArrangements.has(lockKey)) {
        failed.push({
          orderSn,
          reason: 'ORDER_ARRANGE_IN_FLIGHT: Concurrent shipment arrangement already in progress for this order.',
        });
        continue;
      }

      this.inFlightArrangements.add(lockKey);
      try {
        // 1. Validate exact record ownership (shop_id + channel + order_sn) BEFORE calling vendor
        const scopedRes = await db
          .prepare('SELECT * FROM orders WHERE order_sn = ? AND shop_id = ? AND channel = ? LIMIT 2')
          .bind(orderSn, shopId, channelId)
          .all<OrderEntity>();
        const scopedRows = scopedRes.results ?? [];

        if (scopedRows.length === 0) {
          const foreignRes = await db
            .prepare('SELECT shop_id, channel FROM orders WHERE order_sn = ? LIMIT 1')
            .bind(orderSn)
            .all<{ shop_id: string; channel: string }>();
          const foreignRows = foreignRes.results ?? [];
          if (foreignRows.length > 0) {
            failed.push({
              orderSn,
              reason: `ORDER_SHOP_SCOPE_MISMATCH: Order "${orderSn}" does not belong to shop "${shopId}" on channel "${channelId}".`,
            });
          } else {
            failed.push({
              orderSn,
              reason: `ORDER_NOT_FOUND: Order "${orderSn}" was not found for shop "${shopId}" on channel "${channelId}".`,
            });
          }
          continue;
        }

        if (scopedRows.length > 1) {
          failed.push({
            orderSn,
            reason: `ORDER_AMBIGUOUS: Multiple records matched order_sn "${orderSn}" in shop "${shopId}" on channel "${channelId}".`,
          });
          continue;
        }

        const targetOrder = scopedRows[0];

        // 2. Idempotent Replay Check: avoid double carrier booking on retry/timeout
        const existingTracking = targetOrder.tracking_number ? String(targetOrder.tracking_number).trim() : '';
        const hasGenuineTracking = Boolean(
          existingTracking && !/^OFG/i.test(existingTracking) && existingTracking !== 'MVD_OK'
        );
        if (hasGenuineTracking && ARRANGED_WAREHOUSE_STATUSES.has(targetOrder.warehouse_status)) {
          succeeded.push({
            orderSn,
            trackingNumber: existingTracking,
            carrier: targetOrder.shipping_carrier || 'CARRIER',
            idempotentReplay: true,
          });
          continue;
        }

        // 3. Prior State & Data Integrity Validation: only verified, eligible orders in CHO_XAC_NHAN
        const mktStatus = String(targetOrder.status || '').trim().toUpperCase();
        if (!mktStatus || INCOMPLETE_ORDER_STATUSES.has(mktStatus)) {
          failed.push({
            orderSn,
            reason: `ORDER_INCOMPLETE_UNVERIFIED: Order "${orderSn}" has unverified status "${targetOrder.status || 'EMPTY'}" and cannot arrange shipment.`,
          });
          continue;
        }
        if (
          mktStatus === 'CANCELLED' ||
          mktStatus === 'CANCELED' ||
          mktStatus === 'IN_CANCEL' ||
          mktStatus === 'UNPAID' ||
          targetOrder.warehouse_status !== 'CHO_XAC_NHAN'
        ) {
          failed.push({
            orderSn,
            reason: `ORDER_STATE_INVALID: Cannot arrange shipment for order "${orderSn}" in status="${targetOrder.status}", warehouse_status="${targetOrder.warehouse_status}".`,
          });
          continue;
        }

        let itemStatsRow: { cnt?: number; items_sum?: number } | null = null;
        try {
          const itemStatsStmt = db
            .prepare('SELECT COUNT(*) as cnt, COALESCE(SUM(price * quantity), 0) as items_sum FROM order_items WHERE order_id = ?')
            .bind(targetOrder.id);
          if (typeof (itemStatsStmt as any)?.first === 'function') {
            itemStatsRow = await (itemStatsStmt as any).first();
          }
        } catch (_) {}

        if (itemStatsRow && Number.isFinite(Number(itemStatsRow.cnt))) {
          const itemsCnt = Number(itemStatsRow.cnt);
          const itemsSum = Number(itemStatsRow.items_sum || 0);
          const totalAmt = Number(targetOrder.total_amount ?? 0);
          if (String(targetOrder.channel || channelId).toLowerCase() === 'lazada' && itemsCnt === 0) {
            failed.push({
              orderSn,
              reason: `ORDER_INCOMPLETE_UNVERIFIED: Lazada order "${orderSn}" has 0 synchronized line items; reconcile before preparing.`,
            });
            continue;
          }
          if (totalAmt <= 0 && (itemsCnt === 0 || itemsSum > 0)) {
            failed.push({
              orderSn,
              reason: `ORDER_INCOMPLETE_UNVERIFIED: Order "${orderSn}" has unreconciled total_amount=${totalAmt} (items=${itemsCnt}, itemsSum=${itemsSum}).`,
            });
            continue;
          }
        }

        if (!connector.arrangeShipment) {
          throw new Error(`Connector for ${channelId} does not support arrangeShipment.`);
        }

        // 4. Execute vendor carrier booking
        const res = await connector.arrangeShipment(params.authContext, { orderSn });
        if (!res.success) {
          failed.push({ orderSn, reason: res.message || 'Shipment arrangement failed at marketplace.' });
          continue;
        }

        const trackingNumber = String(res.trackingNumber || '').trim();
        const carrier = String(res.carrier || '').trim();

        // 5. Fail-Closed Unknown Carrier / Empty or Unresolved Tracking Reconciliation Guard
        if (
          !isGenuineCarrierTracking(trackingNumber, orderSn) ||
          trackingNumber === 'MVD_OK' ||
          !carrier ||
          carrier.toUpperCase() === 'UNKNOWN'
        ) {
          const recAuditStmt = db
            .prepare(`
              INSERT INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
              VALUES (?, ?, 'ARRANGE_SHIPMENT_NEEDS_RECONCILIATION', 'ORDER', ?, ?, ?);
            `)
            .bind(
              `aud_ship_rec_${orderSn}_${now}`,
              params.operatorId,
              orderSn,
              `Needs reconciliation (shop=${shopId}, channel=${channelId}): carrier="${carrier}", tracking="${trackingNumber}"`,
              now
            );
          try {
            await recAuditStmt.run();
          } catch (_) {}

          failed.push({
            orderSn,
            reason: 'NEEDS_RECONCILIATION: Carrier returned uncertain or empty tracking number.',
            status: 'NEEDS_RECONCILIATION',
            carrier: carrier || 'UNKNOWN',
          });
          continue;
        }

        // 6. Scoped Compare-And-Set D1 Mutation
        const casUpdateStmt = db
          .prepare(`
            UPDATE orders
            SET warehouse_status = 'CHO_IN_DON',
                tracking_number = ?,
                shipping_carrier = ?,
                updated_at = ?
            WHERE order_sn = ?
              AND shop_id = ?
              AND channel = ?
              AND id = ?
              AND warehouse_status = ?;
          `)
          .bind(
            trackingNumber,
            carrier,
            now,
            orderSn,
            shopId,
            channelId,
            targetOrder.id,
            targetOrder.warehouse_status
          );

        const casRes = await casUpdateStmt.run();
        const changes = (casRes as any)?.meta?.changes;
        if (typeof changes === 'number' && changes !== 1) {
          const casConflictAuditStmt = db
            .prepare(`
              INSERT INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
              VALUES (?, ?, 'ARRANGE_SHIPMENT_CAS_CONFLICT', 'ORDER', ?, ?, ?);
            `)
            .bind(
              `aud_ship_cas_${targetOrder.id}_${now}`,
              params.operatorId,
              orderSn,
              `CAS conflict for order ${orderSn}: vendor succeeded (${carrier}: ${trackingNumber}) but order state changed concurrently.`,
              now
            );
          try {
            await casConflictAuditStmt.run();
          } catch (_) {}

          failed.push({
            orderSn,
            reason: 'CAS_CONFLICT_NEEDS_RECONCILIATION: Order state changed concurrently during vendor call.',
            status: 'NEEDS_RECONCILIATION',
            carrier,
          });
          continue;
        }

        const auditStmt = db
          .prepare(`
            INSERT INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
            VALUES (?, ?, 'ARRANGE_SHIPMENT_SUCCESS', 'ORDER', ?, ?, ?);
          `)
          .bind(
            `aud_ship_${targetOrder.id}_${now}`,
            params.operatorId,
            orderSn,
            `Shop: ${shopId}, Channel: ${channelId}, Carrier: ${carrier}, Tracking: ${trackingNumber}`,
            now
          );
        try {
          await auditStmt.run();
        } catch (_) {}

        succeeded.push({
          orderSn,
          trackingNumber,
          carrier,
        });
      } catch (err: any) {
        failed.push({ orderSn, reason: err.message || 'Unknown network error' });
      } finally {
        this.inFlightArrangements.delete(lockKey);
      }
    }

    if (succeeded.length > 0) {
      invalidateOrderReadCache(db as unknown as object, shopId);
    }

    return { succeeded, failed };
  }

  /**
   * Transitions multiple prepared/printed orders (`CHO_IN_DON`, `DA_IN_DON`, `CHO_DONG_GOI`)
   * to `DA_DONG_GOI` by `order_sn` or `tracking_number` with strict shop-scope isolation and CAS.
   */
  async batchPackOrders(
    db: D1Database,
    params: {
      readonly codes: ReadonlyArray<string>;
      readonly shopId?: string;
      readonly allowedShopIds?: ReadonlyArray<string>;
      readonly operatorId: string;
      readonly note?: string;
    }
  ): Promise<{
    readonly ok: boolean;
    readonly reason?: 'EMPTY_CODES' | 'TOO_MANY_CODES' | 'FORBIDDEN_SHOP_SCOPE';
    readonly requestedCount: number;
    readonly succeeded: ReadonlyArray<{
      readonly code: string;
      readonly orderSn: string;
      readonly shopId: string;
      readonly trackingNumber: string | null;
      readonly warehouseStatus: 'DA_DONG_GOI';
    }>;
    readonly alreadyPacked: ReadonlyArray<{
      readonly code: string;
      readonly orderSn: string;
      readonly shopId: string;
      readonly trackingNumber: string | null;
    }>;
    readonly failed: ReadonlyArray<{
      readonly code: string;
      readonly orderSn?: string;
      readonly reason: string;
    }>;
  }> {
    const uniqueCodes = Array.from(
      new Set((params.codes || []).map((c) => String(c || '').trim()).filter(Boolean))
    );
    if (uniqueCodes.length === 0) {
      return { ok: false, reason: 'EMPTY_CODES', requestedCount: 0, succeeded: [], alreadyPacked: [], failed: [] };
    }
    if (uniqueCodes.length > 100) {
      return { ok: false, reason: 'TOO_MANY_CODES', requestedCount: uniqueCodes.length, succeeded: [], alreadyPacked: [], failed: [] };
    }

    const cleanShopId = typeof params.shopId === 'string' && params.shopId.trim() && params.shopId !== 'all'
      ? params.shopId.trim()
      : undefined;
    const allowedSet =
      params.allowedShopIds !== undefined
        ? new Set(params.allowedShopIds.map((s) => String(s).trim()).filter(Boolean))
        : null;

    if (allowedSet && allowedSet.size === 0) {
      return { ok: false, reason: 'FORBIDDEN_SHOP_SCOPE', requestedCount: uniqueCodes.length, succeeded: [], alreadyPacked: [], failed: [] };
    }
    if (cleanShopId && allowedSet && !allowedSet.has(cleanShopId)) {
      return { ok: false, reason: 'FORBIDDEN_SHOP_SCOPE', requestedCount: uniqueCodes.length, succeeded: [], alreadyPacked: [], failed: [] };
    }

    const PACKABLE_STATUSES = new Set<string>(['CHO_IN_DON', 'DA_IN_DON', 'CHO_DONG_GOI']);
    const BLOCKED_MKT_STATUSES = new Set<string>([
      'CANCELLED', 'CANCELED', 'IN_CANCEL', 'UNPAID', 'RETURNED', 'REFUNDED', 'RETURN_REQUESTED',
      'TO_RETURN', 'REVERSE_ORDER', 'REVERSE_REQUEST', 'REVERSE_APPROVED',
      'LOST_BY_3PL', 'DAMAGED_BY_3PL', 'FAILED_DELIVERY', 'DELIVERY_FAILED',
      'SHIPPED', 'DELIVERED', 'COMPLETED',
    ]);
    const allowedShopList = allowedSet ? Array.from(allowedSet) : null;
    const succeeded: Array<{
      orderSn: string;
      code: string;
      shopId: string;
      trackingNumber: string | null;
      warehouseStatus: 'DA_DONG_GOI';
    }> = [];
    const alreadyPacked: Array<{
      code: string;
      orderSn: string;
      shopId: string;
      trackingNumber: string | null;
    }> = [];
    const failed: Array<{ code: string; orderSn?: string; reason: string }> = [];
    const touchedShops = new Set<string>();

    for (const code of uniqueCodes) {
      let scopedMatches: Array<Pick<OrderEntity, 'id' | 'order_sn' | 'shop_id' | 'channel' | 'status' | 'warehouse_status' | 'tracking_number'>> = [];
      if (cleanShopId) {
        const res = await db
          .prepare(
            'SELECT id, order_sn, shop_id, channel, status, warehouse_status, tracking_number FROM orders WHERE (order_sn = ? OR tracking_number = ?) AND shop_id = ? LIMIT 3'
          )
          .bind(code, code, cleanShopId)
          .all<Pick<OrderEntity, 'id' | 'order_sn' | 'shop_id' | 'channel' | 'status' | 'warehouse_status' | 'tracking_number'>>();
        scopedMatches = res.results ?? [];
      } else if (allowedShopList) {
        const shopPlaceholders = allowedShopList.map(() => '?').join(', ');
        const res = await db
          .prepare(
            `SELECT id, order_sn, shop_id, channel, status, warehouse_status, tracking_number FROM orders WHERE (order_sn = ? OR tracking_number = ?) AND shop_id IN (${shopPlaceholders}) LIMIT 3`
          )
          .bind(code, code, ...allowedShopList)
          .all<Pick<OrderEntity, 'id' | 'order_sn' | 'shop_id' | 'channel' | 'status' | 'warehouse_status' | 'tracking_number'>>();
        scopedMatches = res.results ?? [];
      } else {
        const res = await db
          .prepare(
            'SELECT id, order_sn, shop_id, channel, status, warehouse_status, tracking_number FROM orders WHERE (order_sn = ? OR tracking_number = ?) LIMIT 3'
          )
          .bind(code, code)
          .all<Pick<OrderEntity, 'id' | 'order_sn' | 'shop_id' | 'channel' | 'status' | 'warehouse_status' | 'tracking_number'>>();
        scopedMatches = res.results ?? [];
      }

      if (scopedMatches.length === 0) {
        if (allowedShopList || cleanShopId) {
          const probe = await db
            .prepare('SELECT id FROM orders WHERE (order_sn = ? OR tracking_number = ?) LIMIT 1')
            .bind(code, code)
            .all<{ id: string }>();
          if ((probe.results ?? []).length > 0) {
            failed.push({ code, reason: 'FORBIDDEN_SHOP_SCOPE' });
            continue;
          }
        }
        failed.push({ code, reason: 'ORDER_NOT_FOUND' });
        continue;
      }

      if (scopedMatches.length > 1) {
        failed.push({ code, reason: 'AMBIGUOUS_ORDER_CODE' });
        continue;
      }

      const row = scopedMatches[0];
      const whUpper = String(row.warehouse_status || '').trim().toUpperCase();
      const mktUpper = String(row.status || '').trim().toUpperCase();

      if (whUpper === 'DA_DONG_GOI') {
        alreadyPacked.push({
          code,
          orderSn: row.order_sn,
          shopId: row.shop_id,
          trackingNumber: row.tracking_number ?? null,
        });
        continue;
      }

      if (
        !mktUpper ||
        INCOMPLETE_ORDER_STATUSES.has(mktUpper) ||
        BLOCKED_MKT_STATUSES.has(mktUpper) ||
        !PACKABLE_STATUSES.has(whUpper)
      ) {
        failed.push({
          code,
          orderSn: row.order_sn,
          reason: `ORDER_STATE_INVALID: status=${row.status}, warehouse_status=${row.warehouse_status}`,
        });
        continue;
      }

      const ok = await this.updateWarehouseStatus(db, {
        orderSn: row.order_sn,
        newStatus: 'DA_DONG_GOI',
        operatorId: params.operatorId,
        shopId: row.shop_id,
        channel: row.channel,
        orderId: row.id,
        expectedCurrentStatus: row.warehouse_status,
        note: params.note || 'BATCH_PACK_DA_DONG_GOI',
      });

      if (!ok) {
        failed.push({
          code,
          orderSn: row.order_sn,
          reason: 'CAS_CONFLICT_OR_UNVERIFIED_ORDER',
        });
        continue;
      }

      touchedShops.add(row.shop_id);
      succeeded.push({
        code,
        orderSn: row.order_sn,
        shopId: row.shop_id,
        trackingNumber: row.tracking_number ?? null,
        warehouseStatus: 'DA_DONG_GOI',
      });
    }

    for (const sid of touchedShops) {
      await invalidateOrderReadCache(db as unknown as object, sid);
    }

    return {
      ok: succeeded.length > 0 || alreadyPacked.length > 0,
      requestedCount: uniqueCodes.length,
      succeeded,
      alreadyPacked,
      failed,
    };
  }

  /**
   * Lists recent applied order creation & status transitions from order_event_ledger for Core notifications.
   */
  async listOrderNotifications(
    db: D1Database,
    opts?: ListOrderNotificationsOptions
  ): Promise<ListOrderNotificationsResult> {
    const rawLimit = Number(opts?.limit ?? 25);
    const limit = Number.isFinite(rawLimit) ? Math.min(50, Math.max(1, Math.trunc(rawLimit))) : 25;
    const rawSince = Number(opts?.sinceMs ?? 0);
    const sinceMs = Number.isFinite(rawSince) && rawSince > 0 ? Math.trunc(rawSince) : 0;
    const sinceEventId =
      typeof opts?.sinceEventId === 'string' && opts.sinceEventId.trim()
        ? opts.sinceEventId.trim().slice(0, 128)
        : undefined;
    const shopId = typeof opts?.shopId === 'string' && opts.shopId.trim() ? opts.shopId.trim() : undefined;
    const allowed = Array.isArray(opts?.allowedShopIds)
      ? opts!.allowedShopIds.map((s) => String(s).trim()).filter(Boolean)
      : undefined;

    if (allowed !== undefined && allowed.length === 0) {
      return { items: [], latestCursorMs: sinceMs, latestCursorEventId: sinceEventId ?? null, hasMore: false, count: 0 };
    }
    if (shopId && allowed !== undefined && !allowed.includes(shopId)) {
      return { items: [], latestCursorMs: sinceMs, latestCursorEventId: sinceEventId ?? null, hasMore: false, count: 0 };
    }

    const where: string[] = ["e.outcome IN ('APPLY_NEW', 'APPLY_UPDATE')"];
    const binds: Array<string | number> = [];

    const category = opts?.category ?? 'all';
    const cancelReturnSqlList = "('CANCELLED','CANCELED','IN_CANCEL','UNPAID_CANCELLED','CANCEL_REQUESTED','BUYER_CANCEL','TO_RETURN','RETURNED','RETURN_REQUESTED','REFUNDED','DELIVERY_FAILED','FAILED_DELIVERY','REVERSE_ORDER','REVERSE_REQUEST','REVERSE_APPROVED')";
    const upperStatusExpr = "UPPER(COALESCE(e.status, o.status, ''))";
    if (category === 'important') {
      where.push(`(e.outcome = 'APPLY_NEW' OR ${upperStatusExpr} IN ${cancelReturnSqlList})`);
    } else if (category === 'new') {
      where.push(`(e.outcome = 'APPLY_NEW' AND ${upperStatusExpr} NOT IN ${cancelReturnSqlList})`);
    } else if (category === 'cancel_return') {
      where.push(`${upperStatusExpr} IN ${cancelReturnSqlList}`);
    }

    const isIncremental = sinceMs > 0;
    if (isIncremental) {
      if (sinceEventId) {
        where.push('(e.created_at > ? OR (e.created_at = ? AND e.event_id > ?))');
        binds.push(sinceMs, sinceMs, sinceEventId);
      } else {
        where.push('e.created_at > ?');
        binds.push(sinceMs);
      }
    }
    if (shopId) {
      where.push('e.shop_id = ?');
      binds.push(shopId);
    } else if (allowed !== undefined) {
      where.push(`e.shop_id IN (${allowed.map(() => '?').join(', ')})`);
      binds.push(...allowed);
    }
    binds.push(limit + 1);

    const orderDir = isIncremental ? 'ASC' : 'DESC';
    const sql = `
      SELECT
        e.event_id,
        e.channel,
        e.shop_id,
        e.order_sn,
        e.event_ts,
        e.status AS event_status,
        e.outcome,
        e.created_at,
        o.id AS order_id,
        o.status AS order_status,
        o.warehouse_status,
        o.total_amount,
        o.currency,
        o.tracking_number,
        o.shipping_carrier,
        COALESCE(NULLIF(TRIM(s.shop_name), ''), e.shop_id) AS shop_name
      FROM order_event_ledger e
      LEFT JOIN orders o
        ON o.order_sn = e.order_sn AND o.channel = e.channel AND o.shop_id = e.shop_id
      LEFT JOIN shops s
        ON s.shop_id = e.shop_id AND s.channel = e.channel
      WHERE ${where.join(' AND ')}
      ORDER BY e.created_at ${orderDir}, e.event_id ${orderDir}
      LIMIT ?;
    `;

    const res = await db.prepare(sql).bind(...binds).all<Record<string, unknown>>();
    const rawRows = Array.isArray(res?.results) ? res.results : [];
    const hasMore = rawRows.length > limit;
    const slicedRows = rawRows.slice(0, limit);

    const mapped: OrderNotificationItem[] = slicedRows.map((row) => {
      const eventId = String(row.event_id ?? '');
      const channel = String(row.channel ?? '').toLowerCase();
      const rowShopId = String(row.shop_id ?? '');
      const orderSn = String(row.order_sn ?? '');
      const outcome = String(row.outcome ?? 'APPLY_UPDATE');
      const status = String(row.event_status || row.order_status || 'UNKNOWN').toUpperCase();
      const createdAt = Number(row.created_at ?? 0) || 0;
      const eventTs = row.event_ts !== null && row.event_ts !== undefined ? Number(row.event_ts) || createdAt : createdAt;

      const shopName = String(row.shop_name || rowShopId);
      const totalAmount = Number(row.total_amount ?? 0) || 0;
      const trackingNumber = row.tracking_number ? String(row.tracking_number) : null;
      const shippingCarrier = row.shipping_carrier ? String(row.shipping_carrier) : null;
      const classified = classifyOrderNotification(outcome, status, orderSn, channel, shopName, totalAmount, trackingNumber, shippingCarrier);

      return {
        eventId,
        orderSn,
        channel,
        shopId: rowShopId,
        shopName,
        kind: classified.kind,
        badge: classified.badge,
        title: classified.title,
        message: classified.message,
        status,
        warehouseStatus: row.warehouse_status ? String(row.warehouse_status) : null,
        totalAmount,
        currency: String(row.currency || 'VND'),
        trackingNumber,
        shippingCarrier,
        outcome,
        eventTs,
        createdAt,
      };
    });

    if (isIncremental) {
      const last = mapped.length > 0 ? mapped[mapped.length - 1] : null;
      const itemsNewestFirst = mapped.slice().reverse();
      return {
        items: itemsNewestFirst,
        latestCursorMs: last ? last.createdAt : sinceMs,
        latestCursorEventId: last ? last.eventId : (sinceEventId ?? null),
        hasMore,
        count: itemsNewestFirst.length,
      };
    }

    const head = mapped.length > 0 ? mapped[0] : null;
    return {
      items: mapped,
      latestCursorMs: head ? head.createdAt : 0,
      latestCursorEventId: head ? head.eventId : null,
      hasMore,
      count: mapped.length,
    };
  }
}

export type OrderNotificationKind =
  | 'NEW_ORDER'
  | 'READY_TO_SHIP'
  | 'SHIPPED'
  | 'DELIVERED'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'RETURN_REFUND'
  | 'STATUS_UPDATE';

export interface OrderNotificationItem {
  readonly eventId: string;
  readonly orderSn: string;
  readonly channel: string;
  readonly shopId: string;
  readonly shopName: string;
  readonly kind: OrderNotificationKind;
  readonly badge: string;
  readonly title: string;
  readonly message: string;
  readonly status: string;
  readonly warehouseStatus: string | null;
  readonly totalAmount: number;
  readonly currency: string;
  readonly trackingNumber: string | null;
  readonly shippingCarrier: string | null;
  readonly outcome: string;
  readonly eventTs: number;
  readonly createdAt: number;
}

export type OrderNotificationCategory = 'all' | 'important' | 'new' | 'cancel_return';

export interface ListOrderNotificationsOptions {
  readonly shopId?: string;
  readonly allowedShopIds?: ReadonlyArray<string>;
  readonly sinceMs?: number;
  readonly sinceEventId?: string;
  readonly limit?: number;
  readonly category?: OrderNotificationCategory;
}

export interface ListOrderNotificationsResult {
  readonly items: ReadonlyArray<OrderNotificationItem>;
  readonly latestCursorMs: number;
  readonly latestCursorEventId: string | null;
  readonly hasMore: boolean;
  readonly count: number;
}

const CHANNEL_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  shopee: 'Shopee',
  tiktok: 'TikTok',
  lazada: 'Lazada',
  pos: 'POS',
};

const RETURN_NOTIFICATION_LABELS: Readonly<Record<string, string>> = {
  TO_RETURN: 'Đang hoàn trả',
  RETURNED: 'Đã hoàn trả',
  RETURN_REQUESTED: 'Yêu cầu trả hàng / hoàn tiền',
  REFUNDED: 'Đã hoàn tiền',
  DELIVERY_FAILED: 'Giao hàng thất bại',
  FAILED_DELIVERY: 'Giao hàng thất bại',
  REVERSE_ORDER: 'Đơn hoàn trả',
  REVERSE_REQUEST: 'Yêu cầu hoàn trả',
  REVERSE_APPROVED: 'Đã duyệt hoàn trả',
};

const READY_NOTIFICATION_LABELS: Readonly<Record<string, string>> = {
  READY_TO_SHIP: 'Chờ lấy hàng',
  READY_TO_SHIP_PENDING: 'Chờ xác nhận chuẩn bị',
  PROCESSED: 'Đã chuẩn bị hàng',
  AWAITING_SHIPMENT: 'Chờ giao vận chuyển',
  AWAITING_COLLECTION: 'Chờ ĐVVC lấy hàng',
  PENDING: 'Đang chờ xử lý',
  PACKED: 'Đã đóng gói',
};

function classifyOrderNotification(
  outcome: string,
  status: string,
  orderSn: string,
  channel: string,
  shopName: string,
  totalAmount: number,
  trackingNumber: string | null,
  shippingCarrier: string | null
): { kind: OrderNotificationKind; badge: string; title: string; message: string } {
  const chLabel = CHANNEL_DISPLAY_NAMES[channel] || (channel ? channel.toUpperCase() : 'TMĐT');
  const norm = String(status || '').toUpperCase();
  const amountText = totalAmount > 0 ? ` • ${Math.round(totalAmount).toLocaleString('vi-VN')} ₫` : '';
  const carrierText = shippingCarrier || trackingNumber
    ? ` • ${[shippingCarrier, trackingNumber].filter(Boolean).join(' ')}`
    : '';

  if (
    norm === 'CANCELLED' ||
    norm === 'CANCELED' ||
    norm === 'IN_CANCEL' ||
    norm === 'UNPAID_CANCELLED' ||
    norm === 'CANCEL_REQUESTED' ||
    norm === 'BUYER_CANCEL'
  ) {
    return {
      kind: 'CANCELLED',
      badge: 'Đã huỷ',
      title: `Đơn đã huỷ #${orderSn}`,
      message: `${chLabel} (${shopName})${amountText}${carrierText}`,
    };
  }
  if (norm in RETURN_NOTIFICATION_LABELS) {
    return {
      kind: 'RETURN_REFUND',
      badge: 'Hoàn / Trả hàng',
      title: `Hoàn / Trả hàng #${orderSn}`,
      message: `${chLabel} (${shopName}) • ${RETURN_NOTIFICATION_LABELS[norm]}${amountText}`,
    };
  }
  if (outcome === 'APPLY_NEW') {
    return {
      kind: 'NEW_ORDER',
      badge: 'Đơn mới',
      title: `Đơn hàng mới #${orderSn}`,
      message: `${chLabel} (${shopName})${amountText}${carrierText}`,
    };
  }
  if (norm === 'COMPLETED') {
    return {
      kind: 'COMPLETED',
      badge: 'Hoàn tất',
      title: `Đơn hoàn tất #${orderSn}`,
      message: `${chLabel} (${shopName})${amountText}`,
    };
  }
  if (norm === 'DELIVERED') {
    return {
      kind: 'DELIVERED',
      badge: 'Đã giao',
      title: `Đã giao hàng #${orderSn}`,
      message: `${chLabel} (${shopName})${carrierText}${amountText}`,
    };
  }
  if (norm === 'SHIPPED' || norm === 'TO_CONFIRM_RECEIVE' || norm === 'IN_TRANSIT') {
    return {
      kind: 'SHIPPED',
      badge: 'Đang giao',
      title: `Đang vận chuyển #${orderSn}`,
      message: `${chLabel} (${shopName})${carrierText}${amountText}`,
    };
  }
  if (norm in READY_NOTIFICATION_LABELS) {
    return {
      kind: 'READY_TO_SHIP',
      badge: 'Chuẩn bị hàng',
      title: `Cập nhật chuẩn bị #${orderSn}`,
      message: `${chLabel} (${shopName}) • ${READY_NOTIFICATION_LABELS[norm]}${carrierText}`,
    };
  }
  return {
    kind: 'STATUS_UPDATE',
    badge: 'Cập nhật đơn',
    title: `Cập nhật đơn #${orderSn}`,
    message: `${chLabel} (${shopName})${amountText}${carrierText}`,
  };
}
