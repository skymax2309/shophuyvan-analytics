/**
 * Pure Utilities & 3-Channel Normalizers for Order Logistics Timeline
 *
 * Channels supported:
 * - Shopee: `v2.logistics.get_tracking_info` (read-only; NEVER `ship_order`)
 * - Lazada: `/logistic/order/trace` (GetOrderTrace read-only)
 * - TikTok: Seller Center private `GET /api/v1/fulfillment/logistic_detail/list`
 *   (NO TikTok Partner API / OAuth / CSV; NO legacy python automation)
 */

import {
  sanitizePackageNumber,
  sanitizeTrackingNumber,
} from './order-metadata.util.ts';
import { sanitizeSellerCarrierName } from '../channels/tiktok/tiktok-seller-private-readmodel.ts';
import type { LazadaTraceMilestone } from '../channels/lazada/lazada.connector.ts';

export type SupportedTimelineChannel = 'shopee' | 'lazada' | 'tiktok';

export type OrderTimelineSyncStatus =
  | 'OK'
  | 'EMPTY'
  | 'ERROR'
  | 'STALE'
  | 'MISSING'
  | 'SCHEMA_PENDING';

export interface OrderLogisticsTimelineEvent {
  readonly eventKey: string;
  readonly timestampMs: number;
  readonly timeIso: string;
  readonly title: string;
  readonly description: string;
  readonly location: string | null;
  readonly statusCode: string | null;
  readonly trackingNumber: string | null;
  readonly packageNumber: string | null;
  readonly sourceChannel: SupportedTimelineChannel;
  readonly isWarehouseEvent: false;
}

export interface OrderLogisticsTimelineSummary {
  readonly syncStatus: OrderTimelineSyncStatus;
  readonly sourceEndpoint: string | null;
  readonly trackingNumber: string | null;
  readonly packageNumber: string | null;
  readonly shippingCarrier: string | null;
  readonly isTerminal: boolean;
  readonly isStale: boolean;
  readonly lastSyncedAt: number | null;
  readonly nextRetryAfter: number | null;
  readonly lastError: string | null;
  readonly eventsCount: number;
  readonly events: ReadonlyArray<OrderLogisticsTimelineEvent>;
}

export interface OrderLogisticsTimelineSchemaState {
  readonly hasTable: boolean;
  readonly columns: ReadonlyArray<string>;
}

export const TERMINAL_ORDER_STATUSES = new Set([
  'COMPLETED',
  'DELIVERED',
  'CANCELLED',
  'CANCELED',
  'RETURNED',
  'REFUNDED',
]);

export const MAX_STORED_TIMELINE_EVENTS = 50;
export const ACTIVE_SYNC_TTL_MS = 10 * 60 * 1000;
export const READY_SYNC_TTL_MS = 3 * 60 * 1000;
export const STALE_TIMELINE_THRESHOLD_MS = 30 * 60 * 1000;
const ERROR_BACKOFF_SCHEDULE_MS = [
  5 * 60 * 1000,
  15 * 60 * 1000,
  45 * 60 * 1000,
  2 * 60 * 60 * 1000,
  6 * 60 * 60 * 1000,
];

const SCHEMA_CACHE_TTL_MS = 30_000;
const timelineSchemaCache = new WeakMap<
  object,
  { readonly expiresAtMs: number; readonly state: OrderLogisticsTimelineSchemaState }
>();

const WAREHOUSE_INTERNAL_PREFIXES = [
  'CHO_XAC_NHAN',
  'CHO_IN_DON',
  'CHO_DONG_GOI',
  'CHO_GIAO_HANG',
  'DA_GIAO_HANG',
  'PACK_CONFIRM',
  'PRINT_LABEL',
  'WAREHOUSE_',
];

const INTERNAL_STATUS_TOKENS = new Set([
  'TRACE_EVENT',
  'CHO_XAC_NHAN',
  'CHO_IN_DON',
  'CHO_DONG_GOI',
  'CHO_GIAO_HANG',
  'DA_GIAO_HANG',
  'KHIEU_NAI',
]);

export function invalidateOrderLogisticsTimelinesSchemaCache(db?: unknown): void {
  if (db && typeof db === 'object') {
    timelineSchemaCache.delete(db);
  }
}

export async function inspectOrderLogisticsTimelinesSchema(
  db: any
): Promise<OrderLogisticsTimelineSchemaState> {
  if (!db || typeof db !== 'object' || typeof db.prepare !== 'function') {
    return { hasTable: false, columns: [] };
  }
  const now = Date.now();
  const cached = timelineSchemaCache.get(db);
  if (cached && (cached.state.hasTable || cached.expiresAtMs > now)) {
    return cached.state;
  }

  try {
    const tbl = await db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'order_logistics_timelines' LIMIT 1"
      )
      .first();
    if (!tbl || String(tbl.name || '') !== 'order_logistics_timelines') {
      const missingState: OrderLogisticsTimelineSchemaState = { hasTable: false, columns: [] };
      timelineSchemaCache.set(db, { expiresAtMs: now + SCHEMA_CACHE_TTL_MS, state: missingState });
      return missingState;
    }

    const pragma = await db.prepare('PRAGMA table_info(order_logistics_timelines)').all();
    const cols = Array.isArray(pragma?.results)
      ? pragma.results.map((r: any) => String(r?.name ?? '').trim()).filter(Boolean)
      : [];
    const readyState: OrderLogisticsTimelineSchemaState = {
      hasTable: cols.includes('events_json') && cols.includes('order_id'),
      columns: cols,
    };
    timelineSchemaCache.set(db, { expiresAtMs: now + SCHEMA_CACHE_TTL_MS, state: readyState });
    return readyState;
  } catch {
    return { hasTable: false, columns: [] };
  }
}

export function cleanTimelineText(value: unknown, maxLen = 280): string {
  if (value === null || value === undefined) return '';
  const str = String(value)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[url ẩn]')
    .replace(/(?<![\p{L}\p{N}_])(?:\+?84|0)(?:[\s.\-]*\d){8,10}(?![\p{L}\p{N}_])/gu, '[phone ẩn]')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email ẩn]')
    .replace(
      /(?<![\p{L}\p{N}_])(người nhận|nguoi nhan|khách hàng|khach hang|người mua|nguoi mua|shipper|tài xế|tai xe|bưu tá|buu ta)\s*[:\-]\s*[^,.;()|\[\]\n]{2,50}/giu,
      '$1: [đã ẩn]'
    )
    .replace(/(?<![\p{L}\p{N}_])(địa chỉ|dia chi)\s*[:\-]\s*[^.;()\n]{4,90}/giu, '$1: [địa chỉ ẩn]')
    .replace(
      /(?<![\p{L}\p{N}_])(?:(?:số|so)\s*)?\d+[A-Za-z]?(?:\/\d+[A-Za-z]?)*\s+(?:đường|duong|phố|pho|ngõ|ngo|ngách|ngach|hẻm|hem|chung cư|chung cu|khu phố|khu pho|tòa nhà|toa nha)(?![\p{L}\p{N}_])[^,.;()\n]{0,60}/giu,
      '[địa chỉ ẩn]'
    )
    .replace(/\s+/g, ' ')
    .trim();
  return str.slice(0, maxLen);
}

export function isWarehouseOnlyTimelineText(text: string): boolean {
  const upper = cleanTimelineText(text, 120).toUpperCase();
  if (!upper) return false;
  if (INTERNAL_STATUS_TOKENS.has(upper)) return true;
  return WAREHOUSE_INTERNAL_PREFIXES.some((prefix) => upper === prefix || upper.startsWith(`${prefix}:`));
}

/**
 * Parses epoch seconds, epoch milliseconds, ISO-8601 strings, or timezone-naive
 * `YYYY-MM-DD HH:mm:ss` timestamps (defaulting tz-naive VN marketplace strings to +07:00).
 */
export function parseTimelineTimestampMs(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) return null;
    if (raw < 1e11) return Math.trunc(raw * 1000);
    if (raw < 1e12) return Math.trunc(raw * 1000);
    return Math.trunc(raw);
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (/^\d{9,16}$/.test(trimmed)) {
      const n = Number(trimmed);
      if (!Number.isFinite(n) || n <= 0) return null;
      return n < 1e12 ? Math.trunc(n * 1000) : Math.trunc(n);
    }
    if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?$/.test(trimmed)) {
      const isoVn = `${trimmed.replace(' ', 'T').slice(0, 19)}${trimmed.length === 16 ? ':00' : ''}+07:00`;
      const parsedVn = Date.parse(isoVn);
      return Number.isFinite(parsedVn) && parsedVn > 0 ? parsedVn : null;
    }
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

/**
 * Formats an epoch millisecond timestamp in canonical Vietnam local time (UTC+7),
 * independent of the host OS/runtime timezone.
 */
export function formatVietnamTimelineTime(timestampMs: number, includeSeconds = false): string {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return '—';
  const vnDate = new Date(Math.trunc(timestampMs) + 7 * 3600 * 1000);
  const dd = String(vnDate.getUTCDate()).padStart(2, '0');
  const mm = String(vnDate.getUTCMonth() + 1).padStart(2, '0');
  const hh = String(vnDate.getUTCHours()).padStart(2, '0');
  const mi = String(vnDate.getUTCMinutes()).padStart(2, '0');
  const ss = String(vnDate.getUTCSeconds()).padStart(2, '0');
  return includeSeconds ? `${dd}/${mm} ${hh}:${mi}:${ss}` : `${dd}/${mm} ${hh}:${mi}`;
}

function buildTimelineEventKey(parts: {
  sourceChannel: SupportedTimelineChannel;
  timestampMs: number;
  title: string;
  description: string;
  trackingNumber: string | null;
  packageNumber: string | null;
}): string {
  return [
    parts.sourceChannel,
    String(parts.timestampMs),
    parts.trackingNumber || '-',
    parts.packageNumber || '-',
    parts.title.toLowerCase(),
    parts.description.toLowerCase(),
  ].join('|');
}

export function dedupeAndSortTimelineEvents(
  events: ReadonlyArray<OrderLogisticsTimelineEvent>,
  maxEvents: number = MAX_STORED_TIMELINE_EVENTS
): ReadonlyArray<OrderLogisticsTimelineEvent> {
  const byKey = new Map<string, OrderLogisticsTimelineEvent>();
  for (const ev of events) {
    if (!Number.isFinite(ev.timestampMs) || ev.timestampMs <= 0) continue;
    if (isWarehouseOnlyTimelineText(ev.title) || isWarehouseOnlyTimelineText(ev.description)) {
      continue;
    }
    if (!ev.title && !ev.description) continue;
    const dedupeKey = [
      ev.sourceChannel,
      ev.timestampMs,
      ev.trackingNumber || '',
      ev.packageNumber || '',
      ev.title.toLowerCase(),
      ev.description.toLowerCase(),
    ].join('|');
    if (!byKey.has(dedupeKey)) {
      byKey.set(dedupeKey, ev);
    }
  }

  return Array.from(byKey.values())
    .sort((a, b) => {
      if (b.timestampMs !== a.timestampMs) return b.timestampMs - a.timestampMs;
      if (a.title !== b.title) return a.title.localeCompare(b.title);
      return a.description.localeCompare(b.description);
    })
    .slice(0, Math.max(1, maxEvents));
}

export function normalizeShopeeTrackingInfoEvents(params: {
  readonly orderSn: string;
  readonly rawTrackingInfoList: ReadonlyArray<Record<string, any>>;
  readonly trackingNumber?: string | null;
  readonly packageNumber?: string | null;
}): ReadonlyArray<OrderLogisticsTimelineEvent> {
  const cleanTracking = sanitizeTrackingNumber(params.trackingNumber, params.orderSn) ?? null;
  const cleanPackage = sanitizePackageNumber(params.packageNumber) ?? null;
  const out: OrderLogisticsTimelineEvent[] = [];

  for (const item of params.rawTrackingInfoList) {
    const ts = parseTimelineTimestampMs(item?.update_time ?? item?.updateTime ?? item?.timestamp);
    if (!ts) continue;
    const rawStatus = cleanTimelineText(item?.logistics_status ?? item?.status, 80);
    const rawDesc = cleanTimelineText(item?.description ?? item?.message ?? rawStatus, 260);
    const rawTitle = cleanTimelineText(item?.title || rawStatus || rawDesc, 120);
    const rawLoc = cleanTimelineText(item?.current_location ?? item?.location, 120) || null;
    if (!rawTitle && !rawDesc) continue;
    if (isWarehouseOnlyTimelineText(rawTitle) || isWarehouseOnlyTimelineText(rawDesc)) continue;

    out.push({
      eventKey: buildTimelineEventKey({
        sourceChannel: 'shopee',
        timestampMs: ts,
        title: rawTitle || rawDesc,
        description: rawDesc || rawTitle,
        trackingNumber: cleanTracking,
        packageNumber: cleanPackage,
      }),
      timestampMs: ts,
      timeIso: new Date(ts).toISOString(),
      title: rawTitle || rawDesc,
      description: rawDesc || rawTitle,
      location: rawLoc,
      statusCode: rawStatus || null,
      trackingNumber: cleanTracking,
      packageNumber: cleanPackage,
      sourceChannel: 'shopee',
      isWarehouseEvent: false,
    });
  }

  return dedupeAndSortTimelineEvents(out);
}

export function normalizeLazadaTraceEvents(params: {
  readonly orderSn: string;
  readonly milestones: ReadonlyArray<LazadaTraceMilestone>;
  readonly trackingNumber?: string | null;
  readonly packageNumber?: string | null;
}): ReadonlyArray<OrderLogisticsTimelineEvent> {
  const fallbackTracking = sanitizeTrackingNumber(params.trackingNumber, params.orderSn) ?? null;
  const fallbackPackage = sanitizePackageNumber(params.packageNumber) ?? null;
  const out: OrderLogisticsTimelineEvent[] = [];

  for (const m of params.milestones) {
    const ts = parseTimelineTimestampMs(m.time);
    if (!ts) continue;
    const rawCode = cleanTimelineText(m.code, 80) || null;
    const title = cleanTimelineText(m.title || m.event || m.description || rawCode, 120);
    const description = cleanTimelineText(m.description || m.event || m.title || rawCode, 260);
    const location = cleanTimelineText(m.location, 120) || null;
    if (!title && !description) continue;
    if (isWarehouseOnlyTimelineText(title) || isWarehouseOnlyTimelineText(description)) continue;

    const evTracking = sanitizeTrackingNumber(m.trackingNumber ?? fallbackTracking, params.orderSn) ?? fallbackTracking;
    const evPackage = sanitizePackageNumber(m.packageId ?? fallbackPackage) ?? fallbackPackage;

    out.push({
      eventKey: buildTimelineEventKey({
        sourceChannel: 'lazada',
        timestampMs: ts,
        title: title || description,
        description: description || title,
        trackingNumber: evTracking,
        packageNumber: evPackage,
      }),
      timestampMs: ts,
      timeIso: new Date(ts).toISOString(),
      title: title || description,
      description: description || title,
      location,
      statusCode: rawCode,
      trackingNumber: evTracking,
      packageNumber: evPackage,
      sourceChannel: 'lazada',
      isWarehouseEvent: false,
    });
  }

  return dedupeAndSortTimelineEvents(out);
}

export interface TikTokLogisticDetailPackagePayload {
  readonly mainOrderId?: string | null;
  readonly packageId?: string | null;
  readonly trackingNumber?: string | null;
  readonly shippingCarrier?: string | null;
  readonly tracks: ReadonlyArray<{
    readonly time: number | string | null;
    readonly title: string | null;
    readonly content: string | null;
    readonly trackStatus?: number | string | null;
    readonly location?: string | null;
  }>;
}

export function normalizeTikTokLogisticDetailEvents(params: {
  readonly orderSn: string;
  readonly packages: ReadonlyArray<TikTokLogisticDetailPackagePayload>;
  readonly fallbackTrackingNumber?: string | null;
  readonly fallbackPackageNumber?: string | null;
}): {
  readonly events: ReadonlyArray<OrderLogisticsTimelineEvent>;
  readonly trackingNumber: string | null;
  readonly packageNumber: string | null;
  readonly shippingCarrier: string | null;
} {
  const cleanFallbackTrk = sanitizeTrackingNumber(params.fallbackTrackingNumber, params.orderSn) ?? null;
  const cleanFallbackPkg = sanitizePackageNumber(params.fallbackPackageNumber) ?? null;
  let resolvedTracking = cleanFallbackTrk;
  let resolvedPackage = cleanFallbackPkg;
  let resolvedCarrier: string | null = null;
  const out: OrderLogisticsTimelineEvent[] = [];

  for (const pkg of params.packages) {
    if (pkg.mainOrderId && String(pkg.mainOrderId).trim() !== params.orderSn.trim()) {
      continue;
    }
    const pkgTrk = sanitizeTrackingNumber(pkg.trackingNumber, params.orderSn) ?? cleanFallbackTrk;
    const pkgId = sanitizePackageNumber(pkg.packageId) ?? cleanFallbackPkg;
    const pkgCarrier = sanitizeSellerCarrierName(pkg.shippingCarrier) ?? null;
    if (!resolvedTracking && pkgTrk) resolvedTracking = pkgTrk;
    if (!resolvedPackage && pkgId) resolvedPackage = pkgId;
    if (!resolvedCarrier && pkgCarrier) resolvedCarrier = pkgCarrier;

    for (const track of pkg.tracks ?? []) {
      const ts = parseTimelineTimestampMs(track?.time);
      if (!ts) continue;
      const title = cleanTimelineText(track?.title || track?.content, 120);
      const description = cleanTimelineText(track?.content || track?.title, 280);
      const location = cleanTimelineText(track?.location, 120) || null;
      const statusCode =
        track?.trackStatus !== undefined && track?.trackStatus !== null
          ? cleanTimelineText(String(track.trackStatus), 40) || null
          : null;
      if (!title && !description) continue;
      if (isWarehouseOnlyTimelineText(title) || isWarehouseOnlyTimelineText(description)) continue;

      out.push({
        eventKey: buildTimelineEventKey({
          sourceChannel: 'tiktok',
          timestampMs: ts,
          title: title || description,
          description: description || title,
          trackingNumber: pkgTrk,
          packageNumber: pkgId,
        }),
        timestampMs: ts,
        timeIso: new Date(ts).toISOString(),
        title: title || description,
        description: description || title,
        location,
        statusCode,
        trackingNumber: pkgTrk,
        packageNumber: pkgId,
        sourceChannel: 'tiktok',
        isWarehouseEvent: false,
      });
    }
  }

  return {
    events: dedupeAndSortTimelineEvents(out),
    trackingNumber: resolvedTracking,
    packageNumber: resolvedPackage,
    shippingCarrier: resolvedCarrier,
  };
}

export function isTerminalTimelineOrder(params: {
  readonly orderStatus?: string | null;
  readonly warehouseStatus?: string | null;
}): boolean {
  const st = String(params.orderStatus ?? '').trim().toUpperCase();
  // Warehouse status `DA_GIAO_HANG` means "Đã bàn giao vận chuyển" (in transit), NOT delivered/completed.
  return TERMINAL_ORDER_STATUSES.has(st);
}

export function computeNextRetryAfterMs(params: {
  readonly consecutiveErrors: number;
  readonly isTerminal: boolean;
  readonly orderStatus?: string | null;
  readonly nowMs: number;
}): number {
  if (params.isTerminal) {
    return params.nowMs + 365 * 24 * 60 * 60 * 1000;
  }
  if (params.consecutiveErrors > 0) {
    const idx = Math.min(ERROR_BACKOFF_SCHEDULE_MS.length - 1, params.consecutiveErrors - 1);
    return params.nowMs + ERROR_BACKOFF_SCHEDULE_MS[idx];
  }
  const st = String(params.orderStatus ?? '').trim().toUpperCase();
  const ttl = st === 'READY_TO_SHIP' || st === 'PROCESSED' ? READY_SYNC_TTL_MS : ACTIVE_SYNC_TTL_MS;
  return params.nowMs + ttl;
}

export function parseStoredTimelineRow(
  row: Record<string, any>,
  options: { readonly previewLimit?: number; readonly nowMs?: number } = {}
): OrderLogisticsTimelineSummary {
  const nowMs = options.nowMs ?? Date.now();
  const previewLimit = options.previewLimit;
  let parsedEvents: OrderLogisticsTimelineEvent[] = [];
  if (typeof row?.events_json === 'string' && row.events_json.trim().startsWith('[')) {
    try {
      const arr = JSON.parse(row.events_json);
      if (Array.isArray(arr)) {
        parsedEvents = dedupeAndSortTimelineEvents(arr as OrderLogisticsTimelineEvent[], MAX_STORED_TIMELINE_EVENTS) as OrderLogisticsTimelineEvent[];
      }
    } catch {
      parsedEvents = [];
    }
  }
  const eventsCount = parsedEvents.length > 0 ? parsedEvents.length : Number(row?.events_count ?? 0);
  const slicedEvents =
    typeof previewLimit === 'number' && previewLimit > 0
      ? parsedEvents.slice(0, previewLimit)
      : parsedEvents;
  const isTerminal = Number(row?.is_terminal ?? 0) === 1;
  const lastSyncedAt = Number.isFinite(Number(row?.last_synced_at)) && Number(row.last_synced_at) > 0
    ? Math.trunc(Number(row.last_synced_at))
    : null;
  const nextRetryAfter = Number.isFinite(Number(row?.next_retry_after)) && Number(row.next_retry_after) > 0
    ? Math.trunc(Number(row.next_retry_after))
    : null;
  const rawSyncStatus = String(row?.sync_status ?? 'EMPTY').trim().toUpperCase();
  const isStale = Boolean(
    !isTerminal &&
      lastSyncedAt !== null &&
      nowMs - lastSyncedAt > STALE_TIMELINE_THRESHOLD_MS
  );
  let syncStatus: OrderTimelineSyncStatus =
    rawSyncStatus === 'OK' ||
    rawSyncStatus === 'EMPTY' ||
    rawSyncStatus === 'ERROR' ||
    rawSyncStatus === 'STALE'
      ? (rawSyncStatus as OrderTimelineSyncStatus)
      : eventsCount > 0
        ? 'OK'
        : 'EMPTY';
  if (syncStatus === 'OK' && isStale && eventsCount > 0) {
    syncStatus = 'STALE';
  }

  return {
    syncStatus,
    sourceEndpoint: row?.source_endpoint ? String(row.source_endpoint) : null,
    trackingNumber: row?.tracking_number ? String(row.tracking_number) : null,
    packageNumber: row?.package_number ? String(row.package_number) : null,
    shippingCarrier: row?.shipping_carrier ? String(row.shipping_carrier) : null,
    isTerminal,
    isStale,
    lastSyncedAt,
    nextRetryAfter,
    lastError: row?.last_error ? cleanTimelineText(row.last_error, 240) : null,
    eventsCount,
    events: slicedEvents,
  };
}
