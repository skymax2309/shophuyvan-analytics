/**
 * Scoped Order Source Creation Timestamp Reconciler Service
 *
 * Repairs corrupted/import-time `orders.created_at` values strictly within a single
 * authorized `(shopId, channel)` scope using verified source creation timestamps:
 * - TikTok: verified Seller Center Chrome read-model (`mode: 'verified_source_map'`)
 * - Shopee / Lazada: official Partner/LazOP APIs (`mode: 'provider_api'`) or verified source map
 *
 * Strictly preserves `status`, `warehouse_status`, `total_amount`, `order_items`,
 * `tracking_number`, `shipping_carrier`, `r2_payload_key`, `updated_at`,
 * `order_event_cursors`, and `inventory`.
 */

import { randomUUID } from 'node:crypto';
import {
  parseAuthoritativeProviderTimestampMs,
  resolveOrderSourceCreatedAtStatus,
} from '../channels/provider-timestamp.util.ts';
import type { ChannelAuthContext, IChannelConnector } from '../../../../packages/contracts/channel-connector.contract.ts';
import { ShopeeConnector } from '../channels/shopee/shopee.connector.ts';
import { LazadaOmsConnector } from '../channels/lazada/lazada.connector.ts';

const VIETNAM_UTC_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_ITEMS_PER_CALL = 200;
const MAX_SHOPEE_PROVIDER_API_FETCH = 100;
const DEFAULT_SHOPEE_PROVIDER_API_FETCH = 50;
const MAX_LAZADA_PROVIDER_API_FETCH = 25;
const DEFAULT_LAZADA_PROVIDER_API_FETCH = 20;
const DB_BATCH_CHUNK = 40;
const FUTURE_SKEW_LIMIT_MS = 24 * 60 * 60 * 1000;

export type TimestampReconcileChannel = 'tiktok' | 'shopee' | 'lazada';

export interface OrderTimestampReconcileCursor {
  readonly updatedAt: number;
  readonly id: string;
}

export interface VerifiedSourceTimestampItem {
  readonly orderSn: string;
  readonly providerCreatedAt: unknown;
}

export interface ReconcileFromSourceMapParams {
  readonly shopId: string;
  readonly channel: string;
  readonly sourceRef: string;
  readonly reason?: string;
  readonly dryRun?: boolean;
  readonly operatorId: string;
  readonly nowMs?: number;
  readonly items: ReadonlyArray<VerifiedSourceTimestampItem>;
}

export interface ReconcileFromProviderApiParams {
  readonly shopId: string;
  readonly channel: string;
  readonly sourceRef?: string;
  readonly reason?: string;
  readonly dryRun?: boolean;
  readonly operatorId: string;
  readonly nowMs?: number;
  readonly sinceDays?: number;
  readonly limit?: number;
  readonly cursor?: OrderTimestampReconcileCursor | null;
  readonly orderSns?: ReadonlyArray<string>;
  readonly authContext: ChannelAuthContext;
  readonly connector: IChannelConnector;
}

export interface DayBucketSummary {
  readonly count: number;
  readonly gmv: number;
}

export interface ReconciledTimestampSample {
  readonly maskedOrderSn: string;
  readonly status: string;
  readonly warehouseStatus: string;
  readonly totalAmount: number;
  readonly beforeCreatedAt: number;
  readonly afterCreatedAt: number;
  readonly beforeVnDate: string;
  readonly afterVnDate: string;
  readonly dayChanged: boolean;
  readonly verifiedAfterReadback?: boolean;
}

export interface OrderTimestampReconcileResult {
  readonly shopId: string;
  readonly channel: TimestampReconcileChannel;
  readonly sourceRef: string;
  readonly dryRun: boolean;
  readonly requestedCount: number;
  readonly matchedCount: number;
  readonly unchangedCount: number;
  readonly affectedCount: number;
  readonly repairedCount: number;
  readonly missingInD1Count: number;
  readonly shopMismatchCount: number;
  readonly unverifiedSourceCount: number;
  readonly dayChangedCount: number;
  readonly invariantCheckPassed: boolean;
  readonly auditLogId: string | null;
  readonly nextCursor?: OrderTimestampReconcileCursor;
  readonly hasMoreCandidates?: boolean;
  readonly beforeByVnDay: Readonly<Record<string, DayBucketSummary>>;
  readonly afterByVnDay: Readonly<Record<string, DayBucketSummary>>;
  readonly affectedSamples: ReadonlyArray<ReconciledTimestampSample>;
  readonly blockers: ReadonlyArray<{ readonly maskedOrderSn: string; readonly reason: string }>;
}

interface D1OrderTimestampRow {
  readonly id: string;
  readonly shop_id: string;
  readonly channel: string;
  readonly order_sn: string;
  readonly status: string;
  readonly warehouse_status: string;
  readonly total_amount: number;
  readonly r2_payload_key: string | null;
  readonly created_at: number;
  readonly updated_at: number;
}

export class OrderTimestampReconcileError extends Error {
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
    this.name = 'OrderTimestampReconcileError';
    this.code = code;
    this.httpStatus = httpStatus;
    this.details = details;
  }
}

function formatVnDate(epochMs: number): string {
  const num = Number(epochMs);
  if (!Number.isFinite(num) || num <= 0) return 'UNVERIFIED';
  return new Date(num + VIETNAM_UTC_OFFSET_MS).toISOString().slice(0, 10);
}

function maskOrderSn(orderSn: string): string {
  const s = String(orderSn || '').trim();
  if (s.length <= 6) return '***';
  if (s.length <= 10) return `${s.slice(0, 3)}***${s.slice(-3)}`;
  return `${s.slice(0, 4)}***${s.slice(-4)}`;
}

function normalizeChannel(raw: string): TimestampReconcileChannel {
  const ch = String(raw || '').trim().toLowerCase();
  if (ch === 'tiktok' || ch === 'shopee' || ch === 'lazada') {
    return ch;
  }
  throw new OrderTimestampReconcileError(
    'UNSUPPORTED_CHANNEL',
    400,
    `Unsupported channel '${String(raw || '')}'. Allowed: tiktok, shopee, lazada.`
  );
}

function addDayBucket(
  map: Record<string, { count: number; gmv: number }>,
  vnDate: string,
  amount: number
): void {
  if (!map[vnDate]) {
    map[vnDate] = { count: 0, gmv: 0 };
  }
  map[vnDate].count += 1;
  map[vnDate].gmv += Number(amount || 0);
}

export class OrderTimestampReconcilerService {
  /**
   * Dry-run or execute audited `orders.created_at` repair using caller-supplied
   * verified source timestamps scoped to `(shopId, channel)`.
   */
  async reconcileFromVerifiedSourceMap(
    db: D1Database,
    params: ReconcileFromSourceMapParams
  ): Promise<OrderTimestampReconcileResult> {
    const shopId = String(params.shopId || '').trim();
    if (!shopId || shopId.endsWith('_default')) {
      throw new OrderTimestampReconcileError('INVALID_SHOP_ID', 400, 'Valid shopId is required.');
    }
    const channel = normalizeChannel(params.channel);
    const sourceRef = String(params.sourceRef || '').trim();
    if (sourceRef.length < 6 || sourceRef.length > 200) {
      throw new OrderTimestampReconcileError(
        'INVALID_SOURCE_REF',
        400,
        'sourceRef (6..200 chars) identifying verified evidence is required.'
      );
    }

    const dryRun = params.dryRun !== false;
    const reason = String(params.reason || '').trim();
    if (!dryRun && reason.length < 5) {
      throw new OrderTimestampReconcileError(
        'RECONCILE_REASON_REQUIRED',
        400,
        'Non-empty reason (>= 5 chars) is required when dryRun=false.'
      );
    }

    if (!Array.isArray(params.items) || params.items.length === 0) {
      throw new OrderTimestampReconcileError('EMPTY_RECONCILE_ITEMS', 400, 'At least 1 item is required.');
    }
    if (params.items.length > MAX_ITEMS_PER_CALL) {
      throw new OrderTimestampReconcileError(
        'RECONCILE_BATCH_TOO_LARGE',
        400,
        `Cannot reconcile more than ${MAX_ITEMS_PER_CALL} orders per request.`
      );
    }

    const nowMs = params.nowMs ?? Date.now();
    const deduped = new Map<string, { readonly rawTs: unknown; readonly verifiedMs: number | null }>();
    const blockers: Array<{ readonly maskedOrderSn: string; readonly reason: string }> = [];

    for (const item of params.items) {
      const orderSn = String(item?.orderSn || '').trim();
      if (!orderSn) {
        throw new OrderTimestampReconcileError('INVALID_ORDER_SN', 400, 'Each item requires a non-empty orderSn.');
      }
      const parsedMs = parseAuthoritativeProviderTimestampMs(item.providerCreatedAt, {
        maxFutureSkewMs: FUTURE_SKEW_LIMIT_MS,
        nowMs,
      });
      const existing = deduped.get(orderSn);
      if (existing) {
        if (existing.verifiedMs !== parsedMs) {
          throw new OrderTimestampReconcileError(
            'CONFLICTING_SOURCE_TIMESTAMPS',
            400,
            `Conflicting providerCreatedAt values provided for order '${maskOrderSn(orderSn)}'.`
          );
        }
        continue;
      }
      deduped.set(orderSn, { rawTs: item.providerCreatedAt, verifiedMs: parsedMs });
    }

    const beforeByVnDay: Record<string, { count: number; gmv: number }> = {};
    const afterByVnDay: Record<string, { count: number; gmv: number }> = {};
    const updates: Array<{
      readonly row: D1OrderTimestampRow;
      readonly verifiedMs: number;
      readonly beforeVnDate: string;
      readonly afterVnDate: string;
      readonly dayChanged: boolean;
    }> = [];

    let matchedCount = 0;
    let unchangedCount = 0;
    let missingInD1Count = 0;
    let shopMismatchCount = 0;
    let unverifiedSourceCount = 0;

    const rowsBySn = new Map<string, D1OrderTimestampRow[]>();
    const uniqueOrderSns = Array.from(deduped.keys());
    for (let i = 0; i < uniqueOrderSns.length; i += DB_BATCH_CHUNK) {
      const chunkSns = uniqueOrderSns.slice(i, i + DB_BATCH_CHUNK);
      const placeholders = chunkSns.map(() => '?').join(', ');
      const queryRes = await db
        .prepare(
          `SELECT id, shop_id, channel, order_sn, status, warehouse_status, total_amount, r2_payload_key, created_at, updated_at
           FROM orders
           WHERE order_sn IN (${placeholders});`
        )
        .bind(...chunkSns)
        .all<D1OrderTimestampRow>();

      for (const candidate of queryRes.results ?? []) {
        const list = rowsBySn.get(candidate.order_sn);
        if (list) {
          list.push(candidate);
        } else {
          rowsBySn.set(candidate.order_sn, [candidate]);
        }
      }
    }

    for (const [orderSn, entry] of deduped) {
      const maskedSn = maskOrderSn(orderSn);
      const candidateRows = rowsBySn.get(orderSn) ?? [];
      if (candidateRows.length === 0) {
        missingInD1Count++;
        blockers.push({ maskedOrderSn: maskedSn, reason: 'ORDER_NOT_FOUND_IN_D1' });
        continue;
      }

      const row = candidateRows.find(
        (r) =>
          String(r.shop_id || '').trim() === shopId &&
          String(r.channel || '').trim().toLowerCase() === channel
      );
      if (!row) {
        shopMismatchCount++;
        blockers.push({ maskedOrderSn: maskedSn, reason: 'SHOP_OR_CHANNEL_MISMATCH' });
        continue;
      }

      if (entry.verifiedMs === null) {
        unverifiedSourceCount++;
        blockers.push({ maskedOrderSn: maskedSn, reason: 'UNVERIFIED_SOURCE_CREATED_AT' });
        addDayBucket(beforeByVnDay, formatVnDate(row.created_at), row.total_amount);
        addDayBucket(afterByVnDay, formatVnDate(row.created_at), row.total_amount);
        continue;
      }

      matchedCount++;
      const beforeCreatedAt = Number(row.created_at || 0);
      const beforeVnDate = formatVnDate(beforeCreatedAt);
      const afterVnDate = formatVnDate(entry.verifiedMs);
      addDayBucket(beforeByVnDay, beforeVnDate, row.total_amount);

      if (beforeCreatedAt === entry.verifiedMs) {
        unchangedCount++;
        addDayBucket(afterByVnDay, afterVnDate, row.total_amount);
        continue;
      }

      addDayBucket(afterByVnDay, afterVnDate, row.total_amount);
      updates.push({
        row,
        verifiedMs: entry.verifiedMs,
        beforeVnDate,
        afterVnDate,
        dayChanged: beforeVnDate !== afterVnDate,
      });
    }

    let repairedCount = 0;
    let invariantCheckPassed = true;
    let auditLogId: string | null = null;
    const readbackVerifiedMap = new Map<string, boolean>();

    if (!dryRun && updates.length > 0) {
      for (let i = 0; i < updates.length; i += DB_BATCH_CHUNK) {
        const chunk = updates.slice(i, i + DB_BATCH_CHUNK);
        const stmts = chunk.map((u) =>
          db
            .prepare(
              `UPDATE orders
               SET created_at = ?
               WHERE id = ? AND shop_id = ? AND channel = ? AND order_sn = ?;`
            )
            .bind(u.verifiedMs, u.row.id, shopId, u.row.channel, u.row.order_sn)
        );
        await db.batch(stmts);
      }

      // Independent chunked post-write readback verifying created_at changed AND status/warehouse/amount/updated_at/R2 did not mutate.
      const afterById = new Map<string, D1OrderTimestampRow>();
      for (let i = 0; i < updates.length; i += DB_BATCH_CHUNK) {
        const chunkIds = updates.slice(i, i + DB_BATCH_CHUNK).map((u) => u.row.id);
        const placeholders = chunkIds.map(() => '?').join(', ');
        const readbackRes = await db
          .prepare(
            `SELECT id, shop_id, channel, order_sn, status, warehouse_status, total_amount, r2_payload_key, created_at, updated_at
             FROM orders
             WHERE shop_id = ? AND id IN (${placeholders});`
          )
          .bind(shopId, ...chunkIds)
          .all<D1OrderTimestampRow>();

        for (const afterRow of readbackRes.results ?? []) {
          afterById.set(afterRow.id, afterRow);
        }
      }

      for (const u of updates) {
        const afterRow = afterById.get(u.row.id);
        const ok =
          Boolean(afterRow) &&
          String(afterRow!.order_sn) === u.row.order_sn &&
          Number(afterRow!.created_at) === u.verifiedMs &&
          afterRow!.status === u.row.status &&
          afterRow!.warehouse_status === u.row.warehouse_status &&
          Number(afterRow!.total_amount) === Number(u.row.total_amount) &&
          (afterRow!.r2_payload_key ?? null) === (u.row.r2_payload_key ?? null) &&
          Number(afterRow!.updated_at) === Number(u.row.updated_at);

        readbackVerifiedMap.set(u.row.id, ok);
        if (ok) {
          repairedCount++;
        } else {
          invariantCheckPassed = false;
        }
      }

      auditLogId = `aud_ts_reconcile_${shopId}_${nowMs}_${randomUUID().slice(0, 8)}`;
      const auditMeta = JSON.stringify({
        channel,
        sourceRef,
        reason,
        repairedCount,
        affectedCount: updates.length,
        unchangedCount,
        dayChangedCount: updates.filter((u) => u.dayChanged).length,
        invariantCheckPassed,
      });
      await db
        .prepare(
          `INSERT INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
           VALUES (?, ?, 'ORDER_SOURCE_TIMESTAMP_REPAIR', 'SHOP_ORDERS', ?, ?, ?);`
        )
        .bind(auditLogId, params.operatorId || 'system', shopId, auditMeta, nowMs)
        .run();

      if (!invariantCheckPassed) {
        throw new OrderTimestampReconcileError(
          'PERSISTENCE_READBACK_FAILED',
          500,
          `Post-write readback invariant verification failed (${repairedCount}/${updates.length} verified).`,
          {
            auditLogId,
            mutated: true,
            affectedCount: updates.length,
            repairedCount,
          }
        );
      }
    }

    return {
      shopId,
      channel,
      sourceRef,
      dryRun,
      requestedCount: deduped.size,
      matchedCount,
      unchangedCount,
      affectedCount: updates.length,
      repairedCount,
      missingInD1Count,
      shopMismatchCount,
      unverifiedSourceCount,
      dayChangedCount: updates.filter((u) => u.dayChanged).length,
      invariantCheckPassed,
      auditLogId,
      beforeByVnDay,
      afterByVnDay,
      affectedSamples: updates.slice(0, 50).map((u) => ({
        maskedOrderSn: maskOrderSn(u.row.order_sn),
        status: u.row.status,
        warehouseStatus: u.row.warehouse_status,
        totalAmount: Number(u.row.total_amount || 0),
        beforeCreatedAt: Number(u.row.created_at || 0),
        afterCreatedAt: u.verifiedMs,
        beforeVnDate: u.beforeVnDate,
        afterVnDate: u.afterVnDate,
        dayChanged: u.dayChanged,
        ...(!dryRun ? { verifiedAfterReadback: readbackVerifiedMap.get(u.row.id) === true } : {}),
      })),
      blockers,
    };
  }

  /**
   * Verifies/repairs `orders.created_at` from official Shopee or Lazada APIs
   * for orders in `(shopId, channel)` within a bounded window (`<= 100` Shopee, `<= 25` Lazada).
   * Uses stable keyset pagination over `(updated_at DESC, id DESC)` so repaired rows never skip backlog pages.
   * Explicitly rejects `tiktok` (Seller Center automation does not use Partner API).
   */
  async reconcileFromProviderApi(
    db: D1Database,
    params: ReconcileFromProviderApiParams
  ): Promise<OrderTimestampReconcileResult> {
    const shopId = String(params.shopId || '').trim();
    if (!shopId || shopId.endsWith('_default')) {
      throw new OrderTimestampReconcileError('INVALID_SHOP_ID', 400, 'Valid shopId is required.');
    }
    const channel = normalizeChannel(params.channel);
    if (channel === 'tiktok') {
      throw new OrderTimestampReconcileError(
        'UNSUPPORTED_CHANNEL',
        400,
        'TikTok Shop does not use Partner API; use mode="verified_source_map" from verified Seller Center session.'
      );
    }

    const dryRun = params.dryRun !== false;
    const reason = String(params.reason || '').trim();
    if (!dryRun && reason.length < 5) {
      throw new OrderTimestampReconcileError(
        'RECONCILE_REASON_REQUIRED',
        400,
        'Non-empty reason (>= 5 chars) is required when dryRun=false.'
      );
    }

    const nowMs = params.nowMs ?? Date.now();
    const defaultSourceRef =
      channel === 'shopee'
        ? `shopee_v2_order_detail:${shopId}:${new Date(nowMs).toISOString().slice(0, 10)}`
        : `lazop_order_get:${shopId}:${new Date(nowMs).toISOString().slice(0, 10)}`;
    const sourceRef =
      params.sourceRef !== undefined ? String(params.sourceRef || '').trim() : defaultSourceRef;
    if (sourceRef.length < 6 || sourceRef.length > 200) {
      throw new OrderTimestampReconcileError(
        'INVALID_SOURCE_REF',
        400,
        'sourceRef (6..200 chars) identifying verified evidence is required.'
      );
    }

    let keysetCursor: OrderTimestampReconcileCursor | null = null;
    if (params.cursor !== undefined && params.cursor !== null) {
      const rawUpdatedAt = Number((params.cursor as any).updatedAt);
      const rawId = typeof (params.cursor as any).id === 'string' ? (params.cursor as any).id.trim() : '';
      if (!Number.isInteger(rawUpdatedAt) || rawUpdatedAt < 0 || !rawId) {
        throw new OrderTimestampReconcileError(
          'INVALID_CURSOR',
          400,
          'cursor requires non-negative integer updatedAt and non-empty string id.'
        );
      }
      keysetCursor = { updatedAt: rawUpdatedAt, id: rawId };
    }

    const maxFetch = channel === 'lazada' ? MAX_LAZADA_PROVIDER_API_FETCH : MAX_SHOPEE_PROVIDER_API_FETCH;
    const defaultFetch = channel === 'lazada' ? DEFAULT_LAZADA_PROVIDER_API_FETCH : DEFAULT_SHOPEE_PROVIDER_API_FETCH;
    const limit = Math.min(
      maxFetch,
      Math.max(1, Number.isFinite(Number(params.limit)) ? Math.trunc(Number(params.limit)) : defaultFetch)
    );
    const sinceDays = Math.min(
      90,
      Math.max(1, Number.isFinite(Number(params.sinceDays)) ? Math.trunc(Number(params.sinceDays)) : 30)
    );

    let targetOrderSns: string[];
    let hasMoreCandidates = false;
    let nextCursor: OrderTimestampReconcileCursor | undefined;
    const usesExplicitSns = Array.isArray(params.orderSns) && params.orderSns.length > 0;
    if (usesExplicitSns) {
      targetOrderSns = Array.from(
        new Set(params.orderSns!.map((s) => String(s || '').trim()).filter(Boolean))
      ).slice(0, maxFetch);
    } else {
      const cutoffMs = nowMs - sinceDays * DAY_MS;
      const cursorSql = keysetCursor ? ' AND (updated_at < ? OR (updated_at = ? AND id < ?))' : '';
      const bindings: unknown[] = [shopId, channel, cutoffMs, cutoffMs];
      if (keysetCursor) {
        bindings.push(keysetCursor.updatedAt, keysetCursor.updatedAt, keysetCursor.id);
      }
      bindings.push(limit + 1);

      const rowsRes = await db
        .prepare(
          `SELECT id, order_sn, updated_at
           FROM orders
           WHERE shop_id = ?
             AND channel = ?
             AND (order_sn NOT LIKE 'SHP_%' AND order_sn NOT LIKE 'LZD_%')
             AND (created_at <= 0 OR created_at >= ? OR updated_at >= ?)${cursorSql}
           ORDER BY updated_at DESC, id DESC
           LIMIT ?;`
        )
        .bind(...bindings)
        .all<{ readonly id: string; readonly order_sn: string; readonly updated_at: number }>();

      const allFetched = (rowsRes.results ?? []).filter((r) => Boolean(r.order_sn));
      hasMoreCandidates = allFetched.length > limit;
      const pageRows = allFetched.slice(0, limit);
      targetOrderSns = pageRows.map((r) => r.order_sn);
      if (hasMoreCandidates && pageRows.length > 0) {
        const lastRow = pageRows[pageRows.length - 1];
        nextCursor = {
          updatedAt: Number(lastRow.updated_at || 0),
          id: String(lastRow.id),
        };
      }
    }

    const sourceItems: VerifiedSourceTimestampItem[] = [];
    if (targetOrderSns.length > 0) {
      if (channel === 'shopee') {
        const shopee = params.connector as ShopeeConnector;
        if (typeof shopee?.fetchOrderDetailsBySn !== 'function') {
          throw new OrderTimestampReconcileError(
            'CONNECTOR_CAPABILITY_MISSING',
            500,
            'ShopeeConnector.fetchOrderDetailsBySn is required.'
          );
        }
        const details = await shopee.fetchOrderDetailsBySn(params.authContext, targetOrderSns);
        const bySn = new Map(details.map((d) => [d.orderSn, d]));
        for (const sn of targetOrderSns) {
          const detail = bySn.get(sn);
          sourceItems.push({
            orderSn: sn,
            providerCreatedAt: detail?.createTimeMs ?? null,
          });
        }
      } else {
        const lazada = params.connector as LazadaOmsConnector;
        if (typeof lazada?.fetchOrderDetailById !== 'function') {
          throw new OrderTimestampReconcileError(
            'CONNECTOR_CAPABILITY_MISSING',
            500,
            'LazadaOmsConnector.fetchOrderDetailById is required.'
          );
        }
        for (const sn of targetOrderSns) {
          const detail = await lazada.fetchOrderDetailById(params.authContext, sn);
          sourceItems.push({
            orderSn: sn,
            providerCreatedAt: detail?.createTimeMs ?? null,
          });
        }
      }
    }

    if (sourceItems.length === 0) {
      return {
        shopId,
        channel,
        sourceRef,
        dryRun,
        requestedCount: 0,
        matchedCount: 0,
        unchangedCount: 0,
        affectedCount: 0,
        repairedCount: 0,
        missingInD1Count: 0,
        shopMismatchCount: 0,
        unverifiedSourceCount: 0,
        dayChangedCount: 0,
        invariantCheckPassed: true,
        auditLogId: null,
        ...(!usesExplicitSns ? { hasMoreCandidates: false } : {}),
        beforeByVnDay: {},
        afterByVnDay: {},
        affectedSamples: [],
        blockers: [],
      };
    }

    const res = await this.reconcileFromVerifiedSourceMap(db, {
      shopId,
      channel,
      sourceRef,
      reason,
      dryRun,
      operatorId: params.operatorId,
      nowMs,
      items: sourceItems,
    });
    if (usesExplicitSns) return res;
    return {
      ...res,
      hasMoreCandidates,
      ...(nextCursor ? { nextCursor } : {}),
    };
  }
}

export { resolveOrderSourceCreatedAtStatus };
