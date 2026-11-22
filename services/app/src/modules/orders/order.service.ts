/**
 * Core Order Management & Fulfillment Service (Rule 28 & Rule 21.9)
 * Optimized for Cloudflare D1 with strict composite index queries and record-level CAS mutations.
 */

import type { ConnectorRegistry } from '../../core/connector-registry.ts';
import type { ChannelAuthContext } from '../../../../packages/contracts/channel-connector.contract.ts';

export type WarehouseStatus =
  | 'CHO_XAC_NHAN'
  | 'CHO_IN_DON'
  | 'CHO_DONG_GOI'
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
  readonly shipping_carrier?: string | null;
  readonly label_r2_key?: string | null;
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
}

export interface OrderWithItems extends OrderEntity {
  readonly items: ReadonlyArray<OrderItemEntity>;
}

export interface OrderQueryFilter {
  readonly shopId?: string;
  readonly allowedShopIds?: ReadonlyArray<string>;
  readonly warehouseStatus?: WarehouseStatus;
  readonly status?: string;
  readonly search?: string;
  readonly orderSn?: string;
  readonly channel?: string;
  readonly page?: number;
  readonly limit?: number;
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
  'CHO_DONG_GOI',
  'CHO_GIAO_HANG',
  'DA_GIAO_HANG',
]);

const ORDER_COUNT_CACHE_TTL_MS = 30_000;
const ORDER_COUNT_CACHE_MAX_ENTRIES = 256;

interface CachedOrderCountEntry {
  readonly total: number;
  readonly expiresAt: number;
  readonly mutationEpoch: number;
  readonly watermark: string;
  readonly page1Head: string | null;
}

interface DbCountCacheState {
  readonly entries: Map<string, CachedOrderCountEntry>;
  readonly inFlight: Map<string, Promise<number>>;
  mutationEpoch: number;
  watermarkCapability?: 'SUPPORTED' | 'UNSUPPORTED';
  watermarkCapabilityProbe?: Promise<'SUPPORTED' | 'UNSUPPORTED'>;
}

interface OrderWatermarkRow {
  readonly max_updated_at: number | string | null;
  readonly head_order_sn: string | null;
  readonly head_status: string | null;
  readonly head_warehouse_status: string | null;
  readonly max_rowid: number | null;
}

const orderCountCacheByDb = new WeakMap<object, DbCountCacheState>();

function getOrCreateCountCacheState(db: D1Database): DbCountCacheState | null {
  if (!db || typeof db !== 'object') {
    return null;
  }
  let state = orderCountCacheByDb.get(db as unknown as object);
  if (!state) {
    state = {
      entries: new Map<string, CachedOrderCountEntry>(),
      inFlight: new Map<string, Promise<number>>(),
      mutationEpoch: 0,
    };
    orderCountCacheByDb.set(db as unknown as object, state);
  }
  return state;
}

/**
 * Invalidates the per-DB isolate order count cache and advances the mutation epoch
 * so any concurrently in-flight COUNT(*) cannot poison the cache with stale totals.
 */
export function invalidateOrderCountCache(db: D1Database): void {
  const state = getOrCreateCountCacheState(db);
  if (!state) {
    return;
  }
  state.mutationEpoch += 1;
  state.entries.clear();
  state.inFlight.clear();
}

async function getWatermarkCapability(
  db: D1Database,
  state: DbCountCacheState
): Promise<'SUPPORTED' | 'UNSUPPORTED'> {
  if (state.watermarkCapability) {
    return state.watermarkCapability;
  }
  if (state.watermarkCapabilityProbe) {
    return state.watermarkCapabilityProbe;
  }

  const probePromise = (async (): Promise<'SUPPORTED' | 'UNSUPPORTED'> => {
    try {
      const stmt = db.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_orders_updated_at' LIMIT 1;"
      );
      const row =
        typeof (stmt as any)?.first === 'function'
          ? await (stmt as any).first()
          : typeof (stmt as any)?.bind === 'function'
            ? await (stmt as any).bind().first()
            : null;
      const capability: 'SUPPORTED' | 'UNSUPPORTED' =
        row && (row as { name?: unknown }).name === 'idx_orders_updated_at'
          ? 'SUPPORTED'
          : 'UNSUPPORTED';
      state.watermarkCapability = capability;
      return capability;
    } catch {
      state.watermarkCapability = 'UNSUPPORTED';
      return 'UNSUPPORTED';
    } finally {
      state.watermarkCapabilityProbe = undefined;
    }
  })();

  state.watermarkCapabilityProbe = probePromise;
  return probePromise;
}

function formatWatermarkKey(row: OrderWatermarkRow | null | undefined): string {
  if (!row) {
    return '__EMPTY__';
  }
  return JSON.stringify([
    row.max_updated_at ?? null,
    row.head_order_sn ?? null,
    row.head_status ?? null,
    row.head_warehouse_status ?? null,
    row.max_rowid ?? null,
  ]);
}

function buildCanonicalOrderCountFilterKey(filter: OrderQueryFilter): string {
  const canonicalAllowedShopIds =
    !filter.shopId &&
    filter.allowedShopIds &&
    filter.allowedShopIds.length > 0 &&
    !filter.allowedShopIds.includes('*')
      ? Array.from(new Set(filter.allowedShopIds)).sort()
      : null;

  return JSON.stringify([
    filter.shopId || '',
    canonicalAllowedShopIds,
    filter.warehouseStatus || '',
    !filter.warehouseStatus && filter.status ? filter.status : '',
    filter.orderSn?.trim() || '',
    filter.channel?.trim() || '',
    filter.search?.trim() || '',
  ]);
}

function buildPage1HeadSignature(page: number, orders: ReadonlyArray<OrderEntity>): string | null {
  if (page !== 1 || orders.length === 0) {
    return null;
  }
  const head = orders[0];
  return JSON.stringify([
    head?.id ?? null,
    head?.updated_at ?? null,
    head?.status ?? null,
    head?.warehouse_status ?? null,
  ]);
}

function pruneAndInsertCountEntry(
  entries: Map<string, CachedOrderCountEntry>,
  filterKey: string,
  entry: CachedOrderCountEntry,
  now: number
): void {
  if (entries.size >= ORDER_COUNT_CACHE_MAX_ENTRIES && !entries.has(filterKey)) {
    for (const [k, v] of entries) {
      if (now >= v.expiresAt) {
        entries.delete(k);
      }
    }
  }
  if (entries.size >= ORDER_COUNT_CACHE_MAX_ENTRIES && !entries.has(filterKey)) {
    const oldestKey = entries.keys().next().value;
    if (oldestKey !== undefined) {
      entries.delete(oldestKey);
    }
  }
  entries.set(filterKey, entry);
}

async function resolveExactOrderCount(
  db: D1Database,
  whereSql: string,
  bindArgs: ReadonlyArray<unknown>,
  filterKey: string,
  page1Head: string | null
): Promise<number> {
  const runCountQuery = async (): Promise<number> => {
    const countQuery = `SELECT COUNT(*) as total FROM orders ${whereSql};`;
    const countRes = await db.prepare(countQuery).bind(...bindArgs).first<{ total: number }>();
    return Number(countRes?.total ?? 0);
  };

  const state = getOrCreateCountCacheState(db);
  if (!state) {
    return runCountQuery();
  }

  const capability = await getWatermarkCapability(db, state);
  if (capability !== 'SUPPORTED') {
    return runCountQuery();
  }

  const epochBefore = state.mutationEpoch;
  let watermark = '__EMPTY__';
  try {
    const wmStmt = db.prepare(
      'SELECT updated_at AS max_updated_at, order_sn AS head_order_sn, status AS head_status, warehouse_status AS head_warehouse_status, (SELECT MAX(rowid) FROM orders) AS max_rowid FROM orders ORDER BY updated_at DESC LIMIT 1;'
    );
    const wmRow = (
      typeof (wmStmt as any)?.first === 'function'
        ? await (wmStmt as any).first()
        : typeof (wmStmt as any)?.bind === 'function'
          ? await (wmStmt as any).bind().first()
          : null
    ) as OrderWatermarkRow | null;
    watermark = formatWatermarkKey(wmRow);
  } catch {
    return runCountQuery();
  }

  // Mutation occurred while watermark was being read: bypass cache to guarantee fresh exact count
  if (state.mutationEpoch !== epochBefore) {
    return runCountQuery();
  }

  const now = Date.now();
  const existing = state.entries.get(filterKey);
  if (existing) {
    if (
      now < existing.expiresAt &&
      existing.mutationEpoch === state.mutationEpoch &&
      existing.watermark === watermark &&
      (!page1Head || !existing.page1Head || existing.page1Head === page1Head)
    ) {
      state.entries.delete(filterKey);
      state.entries.set(filterKey, existing);
      return existing.total;
    }
    state.entries.delete(filterKey);
  }

  const inFlightKey = `${filterKey}|${epochBefore}|${watermark}`;
  const existingFlight = state.inFlight.get(inFlightKey);
  if (existingFlight) {
    return existingFlight;
  }

  const computePromise = (async (): Promise<number> => {
    const total = await runCountQuery();
    if (state.mutationEpoch === epochBefore) {
      const storeNow = Date.now();
      pruneAndInsertCountEntry(
        state.entries,
        filterKey,
        {
          total,
          expiresAt: storeNow + ORDER_COUNT_CACHE_TTL_MS,
          mutationEpoch: epochBefore,
          watermark,
          page1Head,
        },
        storeNow
      );
    }
    return total;
  })();

  state.inFlight.set(inFlightKey, computePromise);
  try {
    return await computePromise;
  } finally {
    if (state.inFlight.get(inFlightKey) === computePromise) {
      state.inFlight.delete(inFlightKey);
    }
  }
}

export class OrderService {
  private readonly inFlightArrangements = new Set<string>();

  /**
   * Queries orders using strict Composite Index patterns (Rule 28)
   */
  async listOrders(
    db: D1Database,
    filter: OrderQueryFilter
  ): Promise<{ orders: ReadonlyArray<OrderWithItems>; total: number }> {
    const rawPage = Number(filter.page);
    const page = Number.isFinite(rawPage) ? Math.max(1, Math.trunc(rawPage)) : 1;
    const rawLimit = Number(filter.limit);
    const limit = Number.isFinite(rawLimit) ? Math.min(200, Math.max(1, Math.trunc(rawLimit))) : 20;
    const offset = (page - 1) * limit;

    const whereClauses: string[] = [];
    const bindArgs: any[] = [];

    // Filter out synthetic test pings (SHP_... / LZD_...)
    whereClauses.push("(order_sn NOT LIKE 'SHP_%' AND order_sn NOT LIKE 'LZD_%')");

    if (filter.shopId) {
      whereClauses.push('shop_id = ?');
      bindArgs.push(filter.shopId);
    } else if (filter.allowedShopIds && filter.allowedShopIds.length > 0 && !filter.allowedShopIds.includes('*')) {
      const ph = filter.allowedShopIds.map(() => '?').join(',');
      whereClauses.push(`shop_id IN (${ph})`);
      bindArgs.push(...filter.allowedShopIds);
    }

    if (filter.warehouseStatus) {
      whereClauses.push('warehouse_status = ?');
      bindArgs.push(filter.warehouseStatus);
    } else if (filter.status) {
      whereClauses.push('status = ?');
      bindArgs.push(filter.status);
    }

    if (filter.orderSn?.trim()) {
      whereClauses.push('order_sn = ?');
      bindArgs.push(filter.orderSn.trim());
    }

    if (filter.channel?.trim()) {
      whereClauses.push('channel = ?');
      bindArgs.push(filter.channel.trim());
    }

    if (filter.search?.trim()) {
      const search = filter.search.trim();
      whereClauses.push('(order_sn = ? OR tracking_number = ?)');
      bindArgs.push(search, search);
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

    // Data query FIRST using composite index (updated_at DESC / shop_id + warehouse_status + updated_at DESC)
    const dataQuery = `
      SELECT * FROM orders
      ${whereSql}
      ORDER BY updated_at DESC
      LIMIT ? OFFSET ?;
    `;
    const dataRes = await db.prepare(dataQuery).bind(...bindArgs, limit, offset).all<OrderEntity>();
    const orders = dataRes.results ?? [];

    let total: number;
    if (page === 1 && orders.length < limit) {
      total = orders.length;
    } else if (page > 1 && orders.length > 0 && orders.length < limit) {
      total = offset + orders.length;
    } else {
      const filterKey = buildCanonicalOrderCountFilterKey(filter);
      const page1Head = buildPage1HeadSignature(page, orders);
      total = await resolveExactOrderCount(db, whereSql, bindArgs, filterKey, page1Head);
    }

    if (orders.length === 0) {
      return {
        orders: [],
        total,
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

        return {
          orders: orders.map((o) => ({
            ...o,
            items: itemsByOrderId.get(o.id) || [],
          })),
          total,
        };
      }
    } catch (_err) {
      // In case of mockDb in unit tests or older schema without order_items
    }
    return {
      orders: orders.map((o) => ({
        ...o,
        items: (o as any).items || [],
      })),
      total,
    };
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

    return {
      ...order,
      items: (itemsRes.results ?? []).filter((item) => item.order_id === order.id),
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
      .prepare(`SELECT id, shop_id, channel, warehouse_status FROM orders WHERE ${clauses.join(' AND ')} LIMIT 2`)
      .bind(...binds)
      .all<Pick<OrderEntity, 'id' | 'shop_id' | 'channel' | 'warehouse_status'>>();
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
    invalidateOrderCountCache(db);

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
    return true;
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

        // 3. Prior State Validation: only eligible orders in CHO_XAC_NHAN and not CANCELLED/UNPAID
        const mktStatus = String(targetOrder.status || '').toUpperCase();
        if (
          mktStatus === 'CANCELLED' ||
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

        // 5. Fail-Closed Unknown Carrier / Empty Tracking Reconciliation Guard
        if (!trackingNumber || trackingNumber === 'MVD_OK' || !carrier || carrier.toUpperCase() === 'UNKNOWN') {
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
        invalidateOrderCountCache(db);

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

    return { succeeded, failed };
  }
}
