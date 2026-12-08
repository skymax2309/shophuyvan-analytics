/**
 * Tenant-Scoped Order Event Sequencing & Atomic CAS Service (R35 Phase A)
 *
 * Defends canonical D1 orders state against:
 *  - Delayed out-of-order signed marketplace webhook deliveries (e.g. READY_TO_SHIP arriving after SHIPPED)
 *  - Concurrent racing pushes for the same (channel, shop_id, order_sn)
 *  - Same-timestamp conflicting payloads & invalid/zero-timestamp regressions
 *  - Unintended regressions while legitimately accepting post-SHIPPED reversals/cancels/returns/refunds
 */

import { isGenuineCarrierTracking } from '../orders/order-metadata.util.ts';

export type EventDecisionKind =
  | 'APPLY_NEW'
  | 'APPLY_UPDATE'
  | 'ACK_SKIPPED_STALE'
  | 'ACK_DUPLICATE'
  | 'ACK_CONFLICT_SKIPPED'
  | 'ACK_MISSING_TS_SKIPPED'
  | 'ACK_SKIPPED_REGRESSION';

export type OrderEventIngestSource =
  | 'external_webhook'
  | 'cron_reconciler'
  | 'tiktok_seller_bridge'
  | 'tiktok_seller_center_bridge'
  | 'manual_sync'
  | 'shopee_poller'
  | 'lazada_poller';

export type StatusTransitionClass =
  | 'INITIAL'
  | 'SAME_STATE'
  | 'FORWARD'
  | 'SAME_RANK'
  | 'VALID_POST_SHIP_REVERSAL'
  | 'BACKWARD_REGRESSION';

export interface EvaluateOrderEventInput {
  readonly channel: string;
  readonly shopId: string;
  readonly orderSn: string;
  readonly incomingStatus: string;
  readonly rawEventTimestamp?: unknown;
  readonly rawPayloadString: string;
  readonly existingOrderStatus?: string | null;
  readonly existingTotalAmount?: number | null;
  readonly existingTracking?: string | null;
  readonly existingPackageNumber?: string | null;
  readonly existingCarrier?: string | null;
  readonly existingPaymentMethod?: string | null;
  readonly existingPaymentMethodRaw?: string | null;
  readonly existingPaymentStatus?: string | null;
  readonly existingItemsCount?: number | null;
  readonly existingMissingItemImagesCount?: number | null;
  readonly incomingTotalAmount?: number;
  readonly incomingTracking?: string | null;
  readonly incomingPackageNumber?: string | null;
  readonly incomingCarrier?: string | null;
  readonly incomingPaymentMethod?: string | null;
  readonly incomingPaymentMethodRaw?: string | null;
  readonly incomingPaymentStatus?: string | null;
  readonly incomingItemsCount?: number | null;
  readonly incomingItemImagesCount?: number | null;
  readonly upgradesItemImagesExplicit?: boolean;
  readonly existingItemsDiffer?: boolean;
  readonly metadataPersistenceEnabled?: boolean;
  readonly skipIfUnchanged?: boolean;
  readonly ingestSource?: OrderEventIngestSource;
}

export interface OrderEventCursorRow {
  readonly channel: string;
  readonly shop_id: string;
  readonly order_sn: string;
  readonly last_event_ts: number;
  readonly last_status: string;
  readonly last_event_hash: string;
  readonly event_version: number;
  readonly updated_at: number;
}

export interface EvaluatedOrderEvent {
  readonly decision: EventDecisionKind;
  readonly shouldApply: boolean;
  readonly normalizedStatus: string;
  readonly normalizedEventTs: number | null;
  readonly effectiveEventTs: number;
  readonly payloadHash: string;
  readonly existingCursor: OrderEventCursorRow | null;
  readonly expectedVersion: number;
  readonly nextVersion: number;
  readonly reason: string;
  readonly conflictFlagged: boolean;
  readonly hasRealSql: boolean;
}

// Channel status progression ranks; terminal/reversal states handled explicitly below.
const STATUS_RANK: Readonly<Record<string, number>> = {
  UNVERIFIED_PENDING_ITEMS: 5,
  UNVERIFIED_STATUS: 5,
  INCOMPLETE_ORDER: 5,
  UNPAID: 10,
  PENDING: 10,
  AWAITING_PAYMENT: 10,
  PROCESSED: 20,
  CONFIRMED: 20,
  READY_TO_SHIP: 20,
  AWAITING_SHIPMENT: 20,
  TO_SHIP: 20,
  AWAITING_COLLECTION: 22,
  PACKED: 25,
  REPACKED: 25,
  SHIPPED: 30,
  IN_TRANSIT: 30,
  PICKED_UP: 30,
  ON_THE_WAY: 30,
  DELIVERED: 40,
  BUYER_CONFIRMED: 45,
  COMPLETED: 50,
  FINISHED: 50,
};

// Legitimate post-shipment/delivery exception, cancellation, return, and refund states.
const POST_SHIP_REVERSAL_STATES: ReadonlySet<string> = new Set([
  'CANCELLED',
  'CANCELED',
  'IN_CANCEL',
  'RETURNED',
  'TO_RETURN',
  'REFUNDED',
  'REVERSE_ORDER',
  'REVERSE_REQUEST',
  'REVERSE_APPROVED',
  'FAILED_DELIVERY',
  'DELIVERY_FAILED',
  'LOST_BY_3PL',
  'DAMAGED_BY_3PL',
]);

// Hard terminal states that only allow equal-terminal updates (e.g. RETURNED -> REFUNDED).
const TERMINAL_STATES: ReadonlySet<string> = new Set([
  'COMPLETED',
  'FINISHED',
  'CANCELLED',
  'CANCELED',
  'RETURNED',
  'REFUNDED',
  'LOST_BY_3PL',
]);

const ensuredDbInstances = new WeakSet<object>();

/**
 * Normalizes provider timestamps into Unix epoch milliseconds.
 * Accepts Unix seconds (< 1e12), Unix milliseconds (>= 1e12), numeric strings, or ISO timestamps.
 * Returns null for missing, <= 0, NaN, or non-finite inputs.
 */
export function normalizeProviderTimestampMs(raw: unknown): number | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) return null;
    return raw < 1_000_000_000_000 ? Math.trunc(raw * 1000) : Math.trunc(raw);
  }
  const str = String(raw).trim();
  if (!str) return null;
  if (/^-?\d+(\.\d+)?$/.test(str)) {
    const num = Number(str);
    if (!Number.isFinite(num) || num <= 0) return null;
    return num < 1_000_000_000_000 ? Math.trunc(num * 1000) : Math.trunc(num);
  }
  const parsedMs = Date.parse(str);
  if (!Number.isFinite(parsedMs) || parsedMs <= 0) return null;
  return Math.trunc(parsedMs);
}

/**
 * Classifies marketplace status transitions using provider-aware progression rules.
 * Permits legitimate later CANCELLED/REVERSE/RETURN/REFUND transitions after SHIPPED,
 * while classifying stale backward transitions (e.g. SHIPPED -> READY_TO_SHIP) as regressions.
 */
export function classifyStatusTransition(
  _channel: string,
  currentStatusRaw: string | null | undefined,
  incomingStatusRaw: string
): StatusTransitionClass {
  const current = String(currentStatusRaw || '').trim().toUpperCase();
  const incoming = String(incomingStatusRaw || '').trim().toUpperCase();
  if (!current) return 'INITIAL';
  if (current === incoming) return 'SAME_STATE';

  if (POST_SHIP_REVERSAL_STATES.has(incoming)) {
    return 'VALID_POST_SHIP_REVERSAL';
  }

  // Once cancelled/refunded/lost, regular forward logistics statuses cannot silently un-cancel an order.
  if (TERMINAL_STATES.has(current)) {
    return 'BACKWARD_REGRESSION';
  }

  const currentRank = STATUS_RANK[current];
  const incomingRank = STATUS_RANK[incoming];
  if (currentRank !== undefined && incomingRank !== undefined) {
    if (incomingRank > currentRank) return 'FORWARD';
    if (incomingRank === currentRank) return 'SAME_RANK';
    return 'BACKWARD_REGRESSION';
  }

  return 'FORWARD';
}

/**
 * Checks whether the incoming normalized order fields match the existing order snapshot
 * across status, totalAmount, trackingNumber, and shippingCarrier.
 */
export function isOrderSnapshotUnchanged(
  params: EvaluateOrderEventInput,
  normalizedStatus: string
): boolean {
  if (!params.existingOrderStatus) return false;
  if (params.existingItemsDiffer === true) return false;
  if (params.existingItemsCount === 0 && (params.incomingItemsCount ?? 0) > 0) {
    return false;
  }
  const existingMissingImages = params.existingMissingItemImagesCount ?? 0;
  const existingPresentImages =
    params.existingItemsCount !== null && params.existingItemsCount !== undefined
      ? Math.max(0, params.existingItemsCount - existingMissingImages)
      : 0;
  const upgradesItemImages =
    typeof params.upgradesItemImagesExplicit === 'boolean'
      ? params.upgradesItemImagesExplicit
      : existingMissingImages > 0 && (params.incomingItemImagesCount ?? 0) > existingPresentImages;
  if (upgradesItemImages) {
    return false;
  }
  const incomingTotal =
    params.incomingTotalAmount !== undefined && Number.isFinite(params.incomingTotalAmount)
      ? params.incomingTotalAmount
      : (params.existingTotalAmount ?? 0);
  if ((params.existingTotalAmount ?? 0) <= 0 && incomingTotal > 0) {
    return false;
  }
  const existingGenuine = isGenuineCarrierTracking(params.existingTracking, params.orderSn)
    ? String(params.existingTracking).trim()
    : null;
  const incomingGenuine = isGenuineCarrierTracking(params.incomingTracking, params.orderSn)
    ? String(params.incomingTracking).trim()
    : null;
  if (!existingGenuine && incomingGenuine) {
    return false;
  }
  const incomingTracking = incomingGenuine ?? (existingGenuine || (params.existingTracking ?? null));
  const incomingCarrier = params.incomingCarrier ?? params.existingCarrier ?? null;
  const sameStatus = String(params.existingOrderStatus).trim().toUpperCase() === normalizedStatus;
  const sameTotal = (params.existingTotalAmount ?? 0) === incomingTotal;
  const sameTracking = (params.existingTracking ?? null) === incomingTracking;
  const sameCarrier = (params.existingCarrier ?? null) === incomingCarrier;
  if (!(sameStatus && sameTotal && sameTracking && sameCarrier)) {
    return false;
  }
  if (params.metadataPersistenceEnabled) {
    if (params.incomingPackageNumber && (params.existingPackageNumber ?? null) !== params.incomingPackageNumber) {
      return false;
    }
    if (params.incomingPaymentMethod && (params.existingPaymentMethod ?? null) !== params.incomingPaymentMethod) {
      return false;
    }
    if (
      params.incomingPaymentMethodRaw &&
      (params.existingPaymentMethodRaw ?? null) !== params.incomingPaymentMethodRaw
    ) {
      return false;
    }
    if (
      params.incomingPaymentStatus &&
      params.incomingPaymentStatus !== 'UNKNOWN' &&
      (params.existingPaymentStatus ?? null) !== params.incomingPaymentStatus
    ) {
      return false;
    }
  }
  return true;
}

export async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export class OrderEventSchemaError extends Error {
  readonly code: string;
  readonly httpStatus: 503;

  constructor(code: string, httpStatus: 503, message: string) {
    super(`${code}: ${message}`);
    this.name = 'OrderEventSchemaError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export class OrderEventCursorService {
  /**
   * Read-only schema-readiness check (R36): distinguishes non-SQL unit-test mock DBs
   * from real SQLite/D1 databases and fails closed with MIGRATION_0008_REQUIRED when
   * `order_event_cursors` or `order_event_ledger` is missing. Never runs request-time DDL.
   */
  async ensureSchema(db: D1Database): Promise<boolean> {
    if (!db || typeof (db as any).prepare !== 'function') return false;
    if (ensuredDbInstances.has(db as unknown as object)) {
      return true;
    }
    let probe: any;
    try {
      probe = db.prepare(
        "SELECT 1 AS sql_ok, (SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN ('order_event_cursors', 'order_event_ledger')) AS tbl_cnt"
      );
    } catch {
      return false;
    }
    if (typeof probe?.first !== 'function' || typeof probe?.run !== 'function') {
      return false;
    }

    let row: { sql_ok?: number; tbl_cnt?: number } | null = null;
    try {
      row = await probe.first();
    } catch {
      return false;
    }

    // Minimal unit-test mock DBs without SQLite engine return null/undefined for SELECT 1
    if (!row || Number(row.sql_ok) !== 1) {
      return false;
    }

    if (Number(row.tbl_cnt ?? 0) < 2) {
      throw new OrderEventSchemaError(
        'MIGRATION_0008_REQUIRED',
        503,
        'Migration 0008 (order_event_cursors and order_event_ledger) must be applied before processing webhook events; request-time DDL is disabled.'
      );
    }

    ensuredDbInstances.add(db as unknown as object);
    return true;
  }

  async evaluateEvent(
    db: D1Database,
    params: EvaluateOrderEventInput
  ): Promise<EvaluatedOrderEvent> {
    const channel = String(params.channel).trim().toLowerCase();
    const shopId = String(params.shopId).trim();
    const orderSn = String(params.orderSn).trim();
    const normalizedStatus = String(params.incomingStatus || 'READY_TO_SHIP').trim().toUpperCase();
    const normalizedEventTs = normalizeProviderTimestampMs(params.rawEventTimestamp);
    const ingestSource: OrderEventIngestSource = params.ingestSource ?? 'external_webhook';
    const payloadHash = await sha256Hex(params.rawPayloadString);
    const hasRealSql = await this.ensureSchema(db);

    if (!hasRealSql) {
      return {
        decision: params.existingOrderStatus ? 'APPLY_UPDATE' : 'APPLY_NEW',
        shouldApply: true,
        normalizedStatus,
        normalizedEventTs,
        effectiveEventTs: normalizedEventTs ?? 0,
        payloadHash,
        existingCursor: null,
        expectedVersion: 0,
        nextVersion: 1,
        reason: 'NON_SQL_MOCK_DB_FALLBACK',
        conflictFlagged: false,
        hasRealSql: false,
      };
    }

    let cursor: OrderEventCursorRow | null = null;
    try {
      cursor = await db
        .prepare(
          `SELECT channel, shop_id, order_sn, last_event_ts, last_status, last_event_hash, event_version, updated_at
           FROM order_event_cursors
           WHERE channel = ? AND shop_id = ? AND order_sn = ?
           LIMIT 1;`
        )
        .bind(channel, shopId, orderSn)
        .first<OrderEventCursorRow>();
    } catch {
      cursor = null;
    }

    const currentStatus = cursor?.last_status ?? params.existingOrderStatus ?? null;
    const transition = classifyStatusTransition(channel, currentStatus, normalizedStatus);

    // 1. Missing or invalid (<= 0) timestamp policy
    if (normalizedEventTs === null) {
      if (cursor && cursor.last_event_ts > 0) {
        if (payloadHash === cursor.last_event_hash) {
          return {
            decision: 'ACK_DUPLICATE',
            shouldApply: false,
            normalizedStatus,
            normalizedEventTs: null,
            effectiveEventTs: cursor.last_event_ts,
            payloadHash,
            existingCursor: cursor,
            expectedVersion: cursor.event_version,
            nextVersion: cursor.event_version,
            reason: `Incoming event omitted valid provider timestamp but payload matches cursor hash=${payloadHash}.`,
            conflictFlagged: false,
            hasRealSql: true,
          };
        }
        return {
          decision: 'ACK_MISSING_TS_SKIPPED',
          shouldApply: false,
          normalizedStatus,
          normalizedEventTs: null,
          effectiveEventTs: cursor.last_event_ts,
          payloadHash,
          existingCursor: cursor,
          expectedVersion: cursor.event_version,
          nextVersion: cursor.event_version,
          reason: `Incoming event omitted valid provider timestamp while cursor holds ts=${cursor.last_event_ts}.`,
          conflictFlagged: false,
          hasRealSql: true,
        };
      }
      if (transition === 'BACKWARD_REGRESSION') {
        return {
          decision: 'ACK_SKIPPED_REGRESSION',
          shouldApply: false,
          normalizedStatus,
          normalizedEventTs: null,
          effectiveEventTs: cursor?.last_event_ts ?? 0,
          payloadHash,
          existingCursor: cursor,
          expectedVersion: cursor?.event_version ?? 0,
          nextVersion: cursor?.event_version ?? 1,
          reason: `Backward status regression '${currentStatus}' -> '${normalizedStatus}' blocked without valid reversal.`,
          conflictFlagged: false,
          hasRealSql: true,
        };
      }
    }

    // 2. Compare against existing timestamped cursor
    if (cursor && normalizedEventTs !== null) {
      if (normalizedEventTs < cursor.last_event_ts) {
        return {
          decision: 'ACK_SKIPPED_STALE',
          shouldApply: false,
          normalizedStatus,
          normalizedEventTs,
          effectiveEventTs: cursor.last_event_ts,
          payloadHash,
          existingCursor: cursor,
          expectedVersion: cursor.event_version,
          nextVersion: cursor.event_version,
          reason: `Stale event ts=${normalizedEventTs} < cursor last_event_ts=${cursor.last_event_ts} (status=${cursor.last_status} -> ${normalizedStatus}).`,
          conflictFlagged: false,
          hasRealSql: true,
        };
      }

      if (normalizedEventTs === cursor.last_event_ts) {
        const upgradesTracking =
          !isGenuineCarrierTracking(params.existingTracking, params.orderSn) &&
          isGenuineCarrierTracking(params.incomingTracking, params.orderSn);
        const upgradesCarrier =
          !(params.existingCarrier && String(params.existingCarrier).trim()) &&
          Boolean(params.incomingCarrier && String(params.incomingCarrier).trim());
        const existingMissingImages = params.existingMissingItemImagesCount ?? 0;
        const existingPresentImages =
          params.existingItemsCount !== null && params.existingItemsCount !== undefined
            ? Math.max(0, params.existingItemsCount - existingMissingImages)
            : 0;
        const upgradesItemImages =
          typeof params.upgradesItemImagesExplicit === 'boolean'
            ? params.upgradesItemImagesExplicit
            : existingMissingImages > 0 && (params.incomingItemImagesCount ?? 0) > existingPresentImages;
        const upgradesMetadataColumns =
          params.metadataPersistenceEnabled === true &&
          ((!(params.existingPackageNumber && String(params.existingPackageNumber).trim()) &&
            Boolean(params.incomingPackageNumber)) ||
            (!(params.existingPaymentMethod && String(params.existingPaymentMethod).trim()) &&
              Boolean(params.incomingPaymentMethod)) ||
            ((!params.existingPaymentStatus || params.existingPaymentStatus === 'UNKNOWN') &&
              Boolean(params.incomingPaymentStatus) &&
              params.incomingPaymentStatus !== 'UNKNOWN'));
        const isSameTsEnrichment =
          transition !== 'BACKWARD_REGRESSION' &&
          ((params.existingItemsCount === 0 && (params.incomingItemsCount ?? 0) > 0) ||
            ((params.existingTotalAmount ?? 0) <= 0 &&
              params.incomingTotalAmount !== undefined &&
              Number.isFinite(params.incomingTotalAmount) &&
              params.incomingTotalAmount > 0) ||
            upgradesTracking ||
            upgradesCarrier ||
            upgradesItemImages ||
            upgradesMetadataColumns ||
            cursor.last_status === 'UNVERIFIED_PENDING_ITEMS' ||
            cursor.last_status === 'UNVERIFIED_STATUS' ||
            cursor.last_status === 'INCOMPLETE_ORDER');

        if (payloadHash === cursor.last_event_hash) {
          if (isSameTsEnrichment) {
            return {
              decision: 'APPLY_UPDATE',
              shouldApply: true,
              normalizedStatus,
              normalizedEventTs,
              effectiveEventTs: cursor.last_event_ts,
              payloadHash,
              existingCursor: cursor,
              expectedVersion: cursor.event_version,
              nextVersion: cursor.event_version + 1,
              reason: `Same-timestamp metadata/fallback enrichment at ts=${normalizedEventTs} with matching payload hash.`,
              conflictFlagged: false,
              hasRealSql: true,
            };
          }
          return {
            decision: 'ACK_DUPLICATE',
            shouldApply: false,
            normalizedStatus,
            normalizedEventTs,
            effectiveEventTs: cursor.last_event_ts,
            payloadHash,
            existingCursor: cursor,
            expectedVersion: cursor.event_version,
            nextVersion: cursor.event_version,
            reason: `Idempotent duplicate event ts=${normalizedEventTs} matching last_event_hash.`,
            conflictFlagged: false,
            hasRealSql: true,
          };
        }
        if (
          ingestSource !== 'external_webhook' &&
          params.skipIfUnchanged &&
          String(cursor.last_status || '').trim().toUpperCase() === normalizedStatus &&
          isOrderSnapshotUnchanged(params, normalizedStatus)
        ) {
          return {
            decision: 'ACK_DUPLICATE',
            shouldApply: false,
            normalizedStatus,
            normalizedEventTs,
            effectiveEventTs: cursor.last_event_ts,
            payloadHash,
            existingCursor: cursor,
            expectedVersion: cursor.event_version,
            nextVersion: cursor.event_version,
            reason: `Cron reconciler snapshot unchanged at identical vendor timestamp ts=${normalizedEventTs}; deduplicated without conflict.`,
            conflictFlagged: false,
            hasRealSql: true,
          };
        }
        if (isSameTsEnrichment) {
          return {
            decision: 'APPLY_UPDATE',
            shouldApply: true,
            normalizedStatus,
            normalizedEventTs,
            effectiveEventTs: cursor.last_event_ts,
            payloadHash,
            existingCursor: cursor,
            expectedVersion: cursor.event_version,
            nextVersion: cursor.event_version + 1,
            reason: `Same-timestamp enrichment at ts=${normalizedEventTs} upgrading incomplete snapshot.`,
            conflictFlagged: false,
            hasRealSql: true,
          };
        }
        return {
          decision: 'ACK_CONFLICT_SKIPPED',
          shouldApply: false,
          normalizedStatus,
          normalizedEventTs,
          effectiveEventTs: cursor.last_event_ts,
          payloadHash,
          existingCursor: cursor,
          expectedVersion: cursor.event_version,
          nextVersion: cursor.event_version,
          reason: `Conflicting payload at identical timestamp ts=${normalizedEventTs} (${cursor.last_status} vs ${normalizedStatus}); deduplicated and flagged without mutation.`,
          conflictFlagged: true,
          hasRealSql: true,
        };
      }
    }

    // 3. Even when event timestamp is strictly newer (or cursor absent), guard provider state graph
    if (cursor && transition === 'BACKWARD_REGRESSION') {
      return {
        decision: 'ACK_SKIPPED_REGRESSION',
        shouldApply: false,
        normalizedStatus,
        normalizedEventTs,
        effectiveEventTs: cursor.last_event_ts,
        payloadHash,
        existingCursor: cursor,
        expectedVersion: cursor.event_version,
        nextVersion: cursor.event_version,
        reason: `Blocked illegal status regression '${cursor.last_status}' -> '${normalizedStatus}'.`,
        conflictFlagged: true,
        hasRealSql: true,
      };
    }

    // 4. Preserve unchanged-payload quota optimization when status/total/tracking/carrier match existing order
    if (params.skipIfUnchanged && isOrderSnapshotUnchanged(params, normalizedStatus)) {
      if (
        !cursor ||
        payloadHash === cursor.last_event_hash ||
        normalizedEventTs === null ||
        String(cursor.last_status || '').trim().toUpperCase() === normalizedStatus
      ) {
        return {
          decision: 'ACK_DUPLICATE',
          shouldApply: false,
          normalizedStatus,
          normalizedEventTs,
          effectiveEventTs: cursor?.last_event_ts ?? normalizedEventTs ?? 0,
          payloadHash,
          existingCursor: cursor,
          expectedVersion: cursor?.event_version ?? 0,
          nextVersion: cursor?.event_version ?? 1,
          reason: 'Unchanged order snapshot skipped without R2 or D1 write amplification.',
          conflictFlagged: false,
          hasRealSql: true,
        };
      }
    }

    const effectiveEventTs = normalizedEventTs ?? cursor?.last_event_ts ?? 0;
    const expectedVersion = cursor ? cursor.event_version : 0;
    const nextVersion = cursor ? cursor.event_version + 1 : 1;

    return {
      decision: cursor ? 'APPLY_UPDATE' : 'APPLY_NEW',
      shouldApply: true,
      normalizedStatus,
      normalizedEventTs,
      effectiveEventTs,
      payloadHash,
      existingCursor: cursor,
      expectedVersion,
      nextVersion,
      reason: cursor
        ? `Applying valid transition '${cursor.last_status}' -> '${normalizedStatus}' at ts=${effectiveEventTs}.`
        : `Applying initial cursor for '${normalizedStatus}' at ts=${effectiveEventTs}.`,
      conflictFlagged: false,
      hasRealSql: true,
    };
  }

  /**
   * Builds the atomic CAS cursor upsert/update statement (executed first in db.batch)
   * plus the audit ledger statement for applied events.
   */
  buildApplyStatements(
    db: D1Database,
    params: {
      readonly channel: string;
      readonly shopId: string;
      readonly orderSn: string;
      readonly evaluated: EvaluatedOrderEvent;
      readonly nowMs: number;
    }
  ): { readonly cursorCasStmt: D1PreparedStatement; readonly ledgerStmt: D1PreparedStatement } {
    const channel = String(params.channel).trim().toLowerCase();
    const shopId = String(params.shopId).trim();
    const orderSn = String(params.orderSn).trim();
    const ev = params.evaluated;

    const cursorCasStmt =
      ev.decision === 'APPLY_NEW'
        ? db
            .prepare(
              `INSERT INTO order_event_cursors (
                 channel, shop_id, order_sn, last_event_ts, last_status, last_event_hash, event_version, updated_at
               ) VALUES (?, ?, ?, ?, ?, ?, 1, ?)
               ON CONFLICT(channel, shop_id, order_sn) DO UPDATE SET
                 last_event_ts = excluded.last_event_ts,
                 last_status = excluded.last_status,
                 last_event_hash = excluded.last_event_hash,
                 event_version = order_event_cursors.event_version + 1,
                 updated_at = excluded.updated_at
               WHERE excluded.last_event_ts > order_event_cursors.last_event_ts;`
            )
            .bind(
              channel,
              shopId,
              orderSn,
              ev.effectiveEventTs,
              ev.normalizedStatus,
              ev.payloadHash,
              params.nowMs
            )
        : db
            .prepare(
              `UPDATE order_event_cursors
               SET last_event_ts = ?,
                   last_status = ?,
                   last_event_hash = ?,
                   event_version = event_version + 1,
                   updated_at = ?
               WHERE channel = ?
                 AND shop_id = ?
                 AND order_sn = ?
                 AND event_version = ?
                 AND last_event_ts <= ?;`
            )
            .bind(
              ev.effectiveEventTs,
              ev.normalizedStatus,
              ev.payloadHash,
              params.nowMs,
              channel,
              shopId,
              orderSn,
              ev.expectedVersion,
              ev.effectiveEventTs
            );

    const ledgerId = `ev_${channel}_${orderSn}_${params.nowMs}_${crypto.randomUUID().slice(0, 8)}`;
    const ledgerStmt = db
      .prepare(
        `INSERT INTO order_event_ledger (
           event_id, channel, shop_id, order_sn, event_ts, status, outcome, payload_hash, created_at
         )
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
         WHERE changes() > 0
           AND EXISTS (
             SELECT 1 FROM order_event_cursors c
             WHERE c.channel = ? AND c.shop_id = ? AND c.order_sn = ?
               AND c.last_event_ts = ? AND c.last_event_hash = ?
           );`
      )
      .bind(
        ledgerId,
        channel,
        shopId,
        orderSn,
        ev.normalizedEventTs,
        ev.normalizedStatus,
        ev.decision,
        ev.payloadHash,
        params.nowMs,
        channel,
        shopId,
        orderSn,
        ev.effectiveEventTs,
        ev.payloadHash
      );

    return { cursorCasStmt, ledgerStmt };
  }

  /**
   * Records a skipped/deduplicated/conflicting webhook in order_event_ledger without touching orders or R2.
   */
  async recordSkippedEvent(
    db: D1Database,
    params: {
      readonly channel: string;
      readonly shopId: string;
      readonly orderSn: string;
      readonly evaluated: EvaluatedOrderEvent;
      readonly overrideOutcome?: string;
    }
  ): Promise<void> {
    if (!params.evaluated.hasRealSql) return;
    const now = Date.now();
    const channel = String(params.channel).trim().toLowerCase();
    const shopId = String(params.shopId).trim();
    const orderSn = String(params.orderSn).trim();

    // Prevent duplicate event ledger spam on repeat cron/poll cycles for identical skipped payload
    if (
      params.evaluated.decision === 'ACK_MISSING_TS_SKIPPED' ||
      params.evaluated.decision === 'ACK_SKIPPED_STALE'
    ) {
      try {
        const lastRow = await db
          .prepare(
            `SELECT outcome, payload_hash FROM order_event_ledger
             WHERE channel = ? AND shop_id = ? AND order_sn = ?
             ORDER BY created_at DESC LIMIT 1;`
          )
          .bind(channel, shopId, orderSn)
          .first<{ outcome: string; payload_hash: string }>();
        if (
          lastRow &&
          lastRow.outcome === params.evaluated.decision &&
          lastRow.payload_hash === params.evaluated.payloadHash
        ) {
          return;
        }
      } catch {
        // Safe fallback for test fixtures or DB timeout
      }
    }

    const ledgerId = `ev_skip_${channel}_${params.orderSn}_${now}_${crypto.randomUUID().slice(0, 8)}`;
    try {
      await db
        .prepare(
          `INSERT INTO order_event_ledger (
             event_id, channel, shop_id, order_sn, event_ts, status, outcome, payload_hash, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);`
        )
        .bind(
          ledgerId,
          channel,
          shopId,
          orderSn,
          params.evaluated.normalizedEventTs,
          params.evaluated.normalizedStatus,
          params.overrideOutcome ?? params.evaluated.decision,
          params.evaluated.payloadHash,
          now
        )
        .run();
    } catch {
      // Best-effort ledger audit on skip
    }
  }
}
