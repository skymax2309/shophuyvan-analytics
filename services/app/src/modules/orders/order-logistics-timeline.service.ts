/**
 * Order Logistics Timeline Service
 *
 * Responsibilities:
 * - Batch read cached carrier logistics milestones in `listOrders` (<= 1 SQL query, ZERO N+1)
 * - Scoped full timeline lookup for order detail (`getOrderTimeline`)
 * - Graceful pre-0012 D1 fallback on reads; fail-closed 503 MIGRATION_0012_REQUIRED on writes
 * - Bounded incremental refresh across Shopee (`get_tracking_info`), Lazada (`/logistic/order/trace`),
 *   and TikTok Seller Center private `/api/v1/fulfillment/logistic_detail/list`
 * - Preserves prior valid milestones on transient empty/error responses and stops polling terminal orders
 * - NEVER mutates `orders` status/amount/warehouse_status/tracking or `inventory`
 */

import { randomUUID } from 'node:crypto';
import type { D1Database } from '@cloudflare/workers-types';
import type { ChannelAuthContext, IChannelConnector } from '../../../../packages/contracts/channel-connector.contract.ts';
import type { ShopeeConnector } from '../channels/shopee/shopee.connector.ts';
import type { LazadaOmsConnector } from '../channels/lazada/lazada.connector.ts';
import {
  TIKTOK_SELLER_CENTER_PROVIDER_LABEL,
  parseSellerCenterLogisticDetailResponse,
  sanitizeSellerCarrierName,
  verifySellerCenterEndpointAttestation,
  type SellerCenterEndpointAttestation,
} from '../channels/tiktok/tiktok-seller-private-readmodel.ts';
import { OFFICIAL_SELLER_CENTER_ORIGINS } from '../channels/tiktok/tiktok-bridge.service.ts';
import {
  isGenuineCarrierTracking,
  isShopeePackageNumber,
  sanitizePackageNumber,
  sanitizeTrackingNumber,
} from './order-metadata.util.ts';
import {
  MAX_STORED_TIMELINE_EVENTS,
  cleanTimelineText,
  computeNextRetryAfterMs,
  inspectOrderLogisticsTimelinesSchema,
  isTerminalTimelineOrder,
  normalizeLazadaTraceEvents,
  normalizeShopeeTrackingInfoEvents,
  normalizeTikTokLogisticDetailEvents,
  parseStoredTimelineRow,
  type OrderLogisticsTimelineEvent,
  type OrderLogisticsTimelineSummary,
  type SupportedTimelineChannel,
} from './order-logistics-timeline.util.ts';

export class OrderLogisticsTimelineError extends Error {
  readonly code: string;
  readonly httpStatus: number;
  readonly details?: Record<string, unknown>;

  constructor(code: string, httpStatus: number, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'OrderLogisticsTimelineError';
    this.code = code;
    this.httpStatus = httpStatus;
    this.details = details;
  }
}

export interface OrderTimelineDetailResponse {
  readonly orderSn: string;
  readonly shopId: string;
  readonly channel: string;
  readonly orderStatus: string;
  readonly warehouseStatus: string;
  readonly trackingNumber: string | null;
  readonly packageNumber: string | null;
  readonly shippingCarrier: string | null;
  readonly schemaMigrationPending: boolean;
  readonly timeline: OrderLogisticsTimelineSummary;
}

export interface ReconcileOrderTimelineInput {
  readonly shopId: string;
  readonly channel: SupportedTimelineChannel;
  readonly connector?: IChannelConnector | null;
  readonly authContext?: ChannelAuthContext | null;
  readonly orderSns?: ReadonlyArray<string>;
  readonly limit?: number;
  readonly lookbackWindowMs?: number;
  readonly dryRun?: boolean;
  readonly forceRefresh?: boolean;
  readonly sellerCenterAttestation?: SellerCenterEndpointAttestation;
  readonly rawSellerCenterLogisticDetails?: ReadonlyArray<unknown>;
  readonly sellerCenterProviderLabel?: string;
  readonly nowMs?: number;
}

export interface ReconcileOrderTimelineItemResult {
  readonly orderSn: string;
  readonly syncStatus: string;
  readonly eventsCount: number;
  readonly fetchedEventsCount: number;
  readonly preservedPriorEvents: boolean;
  readonly skippedReason?: string;
  readonly error?: string;
  readonly latestEventTimeMs: number | null;
  readonly latestEventTitle: string | null;
  readonly nextRetryAfter: number | null;
}

export interface ReconcileOrderTimelineResult {
  readonly shopId: string;
  readonly channel: SupportedTimelineChannel;
  readonly dryRun: boolean;
  readonly requestedCount: number;
  readonly matchedCount: number;
  readonly refreshedCount: number;
  readonly updatedCount: number;
  readonly skippedTerminalCount: number;
  readonly skippedBackoffCount: number;
  readonly errorCount: number;
  readonly preservedPriorCount: number;
  readonly schemaMigrationPending: boolean;
  readonly invariantCheckPassed: boolean;
  readonly subrequestBudgetExhausted?: boolean;
  readonly items: ReadonlyArray<ReconcileOrderTimelineItemResult>;
}

function isWorkerSubrequestLimitError(message: unknown): boolean {
  return /too many subrequests/i.test(String(message ?? ''));
}

function isShopeeTransientAllocatingError(errorCode: unknown, errorMessage: unknown): boolean {
  const code = String(errorCode ?? '');
  const msg = String(errorMessage ?? '');
  return /being allocated/i.test(msg) || (/error_param/i.test(code) && /allocat/i.test(msg));
}

function emptyMissingSummary(): OrderLogisticsTimelineSummary {
  return {
    syncStatus: 'MISSING',
    sourceEndpoint: null,
    trackingNumber: null,
    packageNumber: null,
    shippingCarrier: null,
    isTerminal: false,
    isStale: false,
    lastSyncedAt: null,
    nextRetryAfter: null,
    lastError: null,
    eventsCount: 0,
    events: [],
  };
}

export class OrderLogisticsTimelineService {
  /**
   * Batch loads compact timeline summaries for a page of orders in <= 1 SQL query (ZERO N+1).
   * Gracefully returns empty map if migration 0012 is not yet applied on D1.
   */
  async getTimelinesByOrderIds(
    db: D1Database,
    orderIds: ReadonlyArray<string>,
    options: {
      readonly previewLimit?: number;
      readonly shopId?: string;
      readonly allowedShopIds?: ReadonlyArray<string>;
      readonly nowMs?: number;
    } = {}
  ): Promise<Map<string, OrderLogisticsTimelineSummary>> {
    const out = new Map<string, OrderLogisticsTimelineSummary>();
    const cleanIds = Array.from(new Set(orderIds.map((id) => String(id || '').trim()).filter(Boolean)));
    if (cleanIds.length === 0) return out;

    const schema = await inspectOrderLogisticsTimelinesSchema(db);
    if (!schema.hasTable) {
      return out;
    }

    const previewLimit = Math.max(1, Math.min(10, options.previewLimit ?? 2));
    const nowMs = options.nowMs ?? Date.now();
    try {
      const chunkSize = 50;
      const scopeClauses: string[] = [];
      const scopeBinds: unknown[] = [];

      if (options.shopId?.trim()) {
        scopeClauses.push('shop_id = ?');
        scopeBinds.push(options.shopId.trim());
      } else if (options.allowedShopIds !== undefined) {
        if (!options.allowedShopIds.includes('*')) {
          if (options.allowedShopIds.length === 0) {
            return out;
          }
          const shopPh = options.allowedShopIds.map(() => '?').join(', ');
          scopeClauses.push(`shop_id IN (${shopPh})`);
          scopeBinds.push(...options.allowedShopIds);
        }
      }
      const scopeSql = scopeClauses.length > 0 ? ` AND ${scopeClauses.join(' AND ')}` : '';

      for (let i = 0; i < cleanIds.length; i += chunkSize) {
        const chunk = cleanIds.slice(i, i + chunkSize);
        const ph = chunk.map(() => '?').join(', ');
        const res = await db
          .prepare(
            `SELECT order_id, shop_id, channel, order_sn, tracking_number, package_number,
                    shipping_carrier, source_endpoint, sync_status, latest_event_time_ms,
                    latest_event_title, latest_event_description, latest_event_location,
                    events_json, events_count, is_terminal, last_synced_at, next_retry_after, last_error
             FROM order_logistics_timelines
             WHERE order_id IN (${ph})${scopeSql}`
          )
          .bind(...chunk, ...scopeBinds)
          .all<Record<string, any>>();

        for (const row of res?.results ?? []) {
          const oid = String(row?.order_id ?? '').trim();
          if (!oid) continue;
          out.set(oid, parseStoredTimelineRow(row, { previewLimit, nowMs }));
        }
      }
    } catch {
      // Safe fail-open on list read if D1 migration 0012 not yet applied
      return out;
    }

    return out;
  }

  /**
   * Returns full sorted carrier logistics timeline for one scoped order.
   */
  async getOrderTimeline(
    db: D1Database,
    params: {
      readonly orderSn: string;
      readonly shopId?: string;
      readonly channel?: string;
      readonly allowedShopIds?: ReadonlyArray<string>;
      readonly nowMs?: number;
    }
  ): Promise<OrderTimelineDetailResponse | null> {
    const cleanSn = String(params.orderSn ?? '').trim();
    if (!cleanSn) {
      throw new OrderLogisticsTimelineError('INVALID_ORDER_SN', 400, 'orderSn is required.');
    }

    const clauses = ['order_sn = ?'];
    const binds: unknown[] = [cleanSn];
    if (params.shopId?.trim()) {
      clauses.push('shop_id = ?');
      binds.push(params.shopId.trim());
    }
    if (params.channel?.trim()) {
      clauses.push('channel = ?');
      binds.push(params.channel.trim().toLowerCase());
    }

    const matches = await db
      .prepare(
        `SELECT id, shop_id, channel, order_sn, status, warehouse_status, tracking_number, package_number, shipping_carrier
         FROM orders WHERE ${clauses.join(' AND ')} LIMIT 2`
      )
      .bind(...binds)
      .all<Record<string, any>>();
    const rows = matches?.results ?? [];
    if (rows.length === 0) return null;
    if (rows.length > 1) {
      throw new OrderLogisticsTimelineError(
        'ORDER_AMBIGUOUS',
        409,
        `order_sn '${cleanSn}' exists in more than one shop/channel; pass shop_id and channel.`
      );
    }

    const order = rows[0];
    const orderShopId = String(order.shop_id ?? '').trim();
    if (
      params.allowedShopIds &&
      !params.allowedShopIds.includes('*') &&
      !params.allowedShopIds.includes(orderShopId)
    ) {
      throw new OrderLogisticsTimelineError(
        'FORBIDDEN_SHOP_ACCESS',
        403,
        `Access denied for shop '${orderShopId}'.`
      );
    }

    const cleanTrk = sanitizeTrackingNumber(order.tracking_number, cleanSn) ?? null;
    const cleanPkg = sanitizePackageNumber(order.package_number) ?? null;
    const cleanCarrier = sanitizeSellerCarrierName(order.shipping_carrier) ?? null;
    const schema = await inspectOrderLogisticsTimelinesSchema(db);

    if (!schema.hasTable) {
      return {
        orderSn: cleanSn,
        shopId: orderShopId,
        channel: String(order.channel ?? ''),
        orderStatus: String(order.status ?? ''),
        warehouseStatus: String(order.warehouse_status ?? ''),
        trackingNumber: cleanTrk,
        packageNumber: cleanPkg,
        shippingCarrier: cleanCarrier,
        schemaMigrationPending: true,
        timeline: {
          ...emptyMissingSummary(),
          syncStatus: 'SCHEMA_PENDING',
          trackingNumber: cleanTrk,
          packageNumber: cleanPkg,
          shippingCarrier: cleanCarrier,
          isTerminal: isTerminalTimelineOrder({
            orderStatus: order.status,
            warehouseStatus: order.warehouse_status,
          }),
        },
      };
    }

    const row = await db
      .prepare(
        `SELECT * FROM order_logistics_timelines
         WHERE channel = ? AND shop_id = ? AND order_sn = ? LIMIT 1`
      )
      .bind(String(order.channel).toLowerCase(), orderShopId, cleanSn)
      .first<Record<string, any>>();

    const timeline: OrderLogisticsTimelineSummary = row
      ? parseStoredTimelineRow(row, { nowMs: params.nowMs })
      : {
          ...emptyMissingSummary(),
          trackingNumber: cleanTrk,
          packageNumber: cleanPkg,
          shippingCarrier: cleanCarrier,
          isTerminal: isTerminalTimelineOrder({
            orderStatus: order.status,
            warehouseStatus: order.warehouse_status,
          }),
        };

    return {
      orderSn: cleanSn,
      shopId: orderShopId,
      channel: String(order.channel ?? ''),
      orderStatus: String(order.status ?? ''),
      warehouseStatus: String(order.warehouse_status ?? ''),
      trackingNumber: timeline.trackingNumber ?? cleanTrk,
      packageNumber: timeline.packageNumber ?? cleanPkg,
      shippingCarrier: timeline.shippingCarrier ?? cleanCarrier,
      schemaMigrationPending: false,
      timeline,
    };
  }

  /**
   * Bounded incremental logistics timeline sync for active orders.
   */
  async reconcileTimelines(
    db: D1Database,
    input: ReconcileOrderTimelineInput
  ): Promise<ReconcileOrderTimelineResult> {
    const shopId = String(input.shopId ?? '').trim();
    if (!shopId || shopId.endsWith('_default')) {
      throw new OrderLogisticsTimelineError('INVALID_SHOP_ID', 400, 'Valid shopId is required.');
    }
    const channel = String(input.channel ?? '').trim().toLowerCase() as SupportedTimelineChannel;
    if (channel !== 'shopee' && channel !== 'lazada' && channel !== 'tiktok') {
      throw new OrderLogisticsTimelineError(
        'UNSUPPORTED_CHANNEL',
        400,
        `Unsupported timeline channel '${channel}'. Allowed: shopee, lazada, tiktok.`
      );
    }

    const dryRun = input.dryRun !== false;
    const nowMs = input.nowMs ?? Date.now();
    const limit = Math.min(25, Math.max(1, Math.trunc(input.limit ?? 10)));
    const forceRefresh = input.forceRefresh === true;

    const schema = await inspectOrderLogisticsTimelinesSchema(db);
    if (!schema.hasTable && !dryRun) {
      throw new OrderLogisticsTimelineError(
        'MIGRATION_0012_REQUIRED',
        503,
        'Migration 0012 (order_logistics_timelines) is required before writing logistics timeline cache.'
      );
    }

    // Fail-closed TikTok Seller Center attestation gate (NO TikTok Partner API / OAuth / CSV)
    const tiktokByOrderSn = new Map<
      string,
      {
        readonly packages: ReturnType<typeof parseSellerCenterLogisticDetailResponse>['packages'];
        readonly ok: boolean;
        readonly error?: string;
      }
    >();
    if (channel === 'tiktok') {
      const payloads = Array.isArray(input.rawSellerCenterLogisticDetails)
        ? input.rawSellerCenterLogisticDetails
        : [];
      if (payloads.length > 0 || !dryRun) {
        if (!input.sellerCenterAttestation) {
          throw new OrderLogisticsTimelineError(
            'TIKTOK_ATTESTATION_REQUIRED',
            403,
            'TikTok timeline writes require verified Seller Center session attestation (Partner API/OAuth/CSV forbidden).'
          );
        }
        const attRes = verifySellerCenterEndpointAttestation(
          input.sellerCenterAttestation,
          shopId,
          nowMs,
          OFFICIAL_SELLER_CENTER_ORIGINS
        );
        if (!attRes.ok) {
          throw new OrderLogisticsTimelineError(
            'INVALID_TIKTOK_ATTESTATION',
            403,
            attRes.message || 'Seller Center endpoint attestation failed.'
          );
        }
        if (
          input.sellerCenterProviderLabel &&
          input.sellerCenterProviderLabel !== TIKTOK_SELLER_CENTER_PROVIDER_LABEL
        ) {
          throw new OrderLogisticsTimelineError(
            'FORBIDDEN_TIKTOK_PROVIDER',
            403,
            'Only verified TikTok Seller Center private endpoint snapshots are permitted.'
          );
        }
      }

      for (const rawItem of payloads) {
        const rawObj = (rawItem && typeof rawItem === 'object' ? rawItem : {}) as any;
        if (
          rawObj.observed === false ||
          ('payload' in rawObj && (rawObj.payload === null || rawObj.payload === undefined))
        ) {
          continue;
        }
        const parsedDetail = parseSellerCenterLogisticDetailResponse(
          rawObj.payload ?? rawObj,
          rawObj.mainOrderId ?? rawObj.orderSn ?? rawObj.main_order_id ?? null
        );
        for (const pkg of parsedDetail.packages) {
          const sn = String(pkg.mainOrderId || rawObj.mainOrderId || rawObj.orderSn || '').trim();
          if (!sn) continue;
          const prev = tiktokByOrderSn.get(sn);
          tiktokByOrderSn.set(sn, {
            ok: (prev ? prev.ok : true) && parsedDetail.ok,
            packages: prev ? [...prev.packages, pkg] : [pkg],
            error: cleanTimelineText(parsedDetail.error ?? prev?.error, 200) || undefined,
          });
        }
        if (parsedDetail.packages.length === 0) {
          const fallbackSn = String(rawObj.mainOrderId || rawObj.orderSn || rawObj.main_order_id || '').trim();
          if (fallbackSn && !tiktokByOrderSn.has(fallbackSn)) {
            tiktokByOrderSn.set(fallbackSn, {
              ok: parsedDetail.ok,
              packages: [],
              error: cleanTimelineText(parsedDetail.error, 200) || undefined,
            });
          }
        }
      }
    }

    if ((channel === 'shopee' || channel === 'lazada') && (!input.connector || !input.authContext)) {
      throw new OrderLogisticsTimelineError(
        'CONNECTOR_AUTH_REQUIRED',
        400,
        `${channel === 'shopee' ? 'Shopee' : 'Lazada'} connector and authContext are required for timeline sync.`
      );
    }

    const requestedOrderSns = Array.isArray(input.orderSns)
      ? Array.from(new Set(input.orderSns.map((s) => String(s || '').trim()).filter(Boolean))).slice(0, 25)
      : [];

    const defaultLookbackMs = 30 * 24 * 60 * 60 * 1000;
    const maxLookbackMs = 90 * 24 * 60 * 60 * 1000;
    const rawLookbackMs =
      typeof input.lookbackWindowMs === 'number' &&
      Number.isFinite(input.lookbackWindowMs) &&
      input.lookbackWindowMs > 0
        ? Math.trunc(input.lookbackWindowMs)
        : defaultLookbackMs;
    const effectiveLookbackMs = Math.min(maxLookbackMs, Math.max(1, rawLookbackMs));
    const createdCutoffMs = Math.max(0, nowMs - effectiveLookbackMs);

    let targetOrders: Array<Record<string, any>> = [];
    if (requestedOrderSns.length > 0) {
      const ph = requestedOrderSns.map(() => '?').join(', ');
      const qRes = await db
        .prepare(
          `SELECT id, shop_id, order_sn, channel, status, warehouse_status, total_amount,
                  tracking_number, package_number, shipping_carrier, created_at
           FROM orders
           WHERE shop_id = ? AND channel = ? AND order_sn IN (${ph})
           ORDER BY updated_at DESC
           LIMIT ?`
        )
        .bind(shopId, channel, ...requestedOrderSns, limit)
        .all<Record<string, any>>();
      targetOrders = qRes?.results ?? [];
    } else if (schema.hasTable && !forceRefresh) {
      // Mandatory bounded lookback: ALWAYS uses production idx_orders_shop_created_amount (no 0007 or full-shop scan).
      const dueSql = `SELECT o.id, o.shop_id, o.order_sn, o.channel, o.status, o.warehouse_status, o.total_amount,
                    o.tracking_number, o.package_number, o.shipping_carrier, o.created_at
             FROM orders o
             LEFT JOIN order_logistics_timelines olt
               ON olt.channel = o.channel AND olt.shop_id = o.shop_id AND olt.order_sn = o.order_sn
             WHERE o.shop_id = ? AND o.created_at >= ? AND (+o.channel) = ?
               AND SUBSTR(o.order_sn, 1, 4) NOT IN ('SHP_', 'LZD_')
               AND UPPER(o.status) NOT IN ('COMPLETED', 'DELIVERED', 'CANCELLED', 'CANCELED', 'RETURNED', 'REFUNDED')
               AND (olt.id IS NULL OR (olt.is_terminal = 0 AND (olt.next_retry_after <= ? OR olt.last_error LIKE '%Too many subrequests%' OR olt.last_error LIKE '%being allocated%')))
             ORDER BY CASE
               WHEN olt.id IS NULL THEN 0
               WHEN olt.last_error LIKE '%Too many subrequests%' OR olt.last_error LIKE '%being allocated%' THEN 1
               ELSE COALESCE(olt.next_retry_after, 0)
             END ASC, o.created_at DESC
             LIMIT ?`;
      const qRes = await db
        .prepare(dueSql)
        .bind(shopId, createdCutoffMs, channel, nowMs, limit)
        .all<Record<string, any>>();
      targetOrders = qRes?.results ?? [];
    } else {
      const fallbackSql = `SELECT id, shop_id, order_sn, channel, status, warehouse_status, total_amount,
                    tracking_number, package_number, shipping_carrier, created_at
             FROM orders
             WHERE shop_id = ? AND created_at >= ? AND (+channel) = ?
               AND SUBSTR(order_sn, 1, 4) NOT IN ('SHP_', 'LZD_')
               AND UPPER(status) NOT IN ('COMPLETED', 'DELIVERED', 'CANCELLED', 'CANCELED', 'RETURNED', 'REFUNDED')
             ORDER BY created_at DESC
             LIMIT ?`;
      const qRes = await db
        .prepare(fallbackSql)
        .bind(shopId, createdCutoffMs, channel, limit)
        .all<Record<string, any>>();
      targetOrders = qRes?.results ?? [];
    }

    const existingBySn = new Map<string, Record<string, any>>();
    if (schema.hasTable && targetOrders.length > 0) {
      const sns = targetOrders.map((o) => String(o.order_sn));
      const ph = sns.map(() => '?').join(', ');
      const exRes = await db
        .prepare(
          `SELECT * FROM order_logistics_timelines
           WHERE channel = ? AND shop_id = ? AND order_sn IN (${ph})`
        )
        .bind(channel, shopId, ...sns)
        .all<Record<string, any>>();
      for (const r of exRes?.results ?? []) {
        existingBySn.set(String(r.order_sn), r);
      }
    }

    const items: ReconcileOrderTimelineItemResult[] = [];
    let refreshedCount = 0;
    let updatedCount = 0;
    let skippedTerminalCount = 0;
    let skippedBackoffCount = 0;
    let errorCount = 0;
    let preservedPriorCount = 0;
    let subrequestBudgetExhausted = false;

    for (const order of targetOrders) {
      const orderSn = String(order.order_sn);
      const orderId = String(order.id);
      const existing = existingBySn.get(orderSn);
      const existingParsed = existing ? parseStoredTimelineRow(existing, { nowMs }) : null;
      const isTerminal = isTerminalTimelineOrder({
        orderStatus: order.status,
        warehouseStatus: order.warehouse_status,
      });

      if (!forceRefresh && (isTerminal || existingParsed?.isTerminal)) {
        if (existing && (existingParsed?.eventsCount ?? 0) > 0) {
          skippedTerminalCount++;
          items.push({
            orderSn,
            syncStatus: existingParsed!.syncStatus,
            eventsCount: existingParsed!.eventsCount,
            fetchedEventsCount: 0,
            preservedPriorEvents: true,
            skippedReason: 'TERMINAL_ORDER',
            latestEventTimeMs: existingParsed!.events[0]?.timestampMs ?? null,
            latestEventTitle: existingParsed!.events[0]?.title ?? null,
            nextRetryAfter: existingParsed!.nextRetryAfter,
          });
          continue;
        }
        if (isTerminal && existing) {
          skippedTerminalCount++;
          items.push({
            orderSn,
            syncStatus: existingParsed?.syncStatus ?? 'EMPTY',
            eventsCount: existingParsed?.eventsCount ?? 0,
            fetchedEventsCount: 0,
            preservedPriorEvents: true,
            skippedReason: 'TERMINAL_ORDER',
            latestEventTimeMs: existingParsed?.events[0]?.timestampMs ?? null,
            latestEventTitle: existingParsed?.events[0]?.title ?? null,
            nextRetryAfter: existingParsed?.nextRetryAfter ?? null,
          });
          continue;
        }
      }

      const existingSelfHealBypass = Boolean(
        existing &&
          !isTerminal &&
          (isWorkerSubrequestLimitError(existing.last_error) ||
            isShopeeTransientAllocatingError(undefined, existing.last_error))
      );

      if (
        !forceRefresh &&
        !existingSelfHealBypass &&
        existing &&
        Number(existing.next_retry_after ?? 0) > nowMs
      ) {
        skippedBackoffCount++;
        items.push({
          orderSn,
          syncStatus: existingParsed?.syncStatus ?? 'STALE',
          eventsCount: existingParsed?.eventsCount ?? 0,
          fetchedEventsCount: 0,
          preservedPriorEvents: (existingParsed?.eventsCount ?? 0) > 0,
          skippedReason: 'BACKOFF_ACTIVE',
          latestEventTimeMs: existingParsed?.events[0]?.timestampMs ?? null,
          latestEventTitle: existingParsed?.events[0]?.title ?? null,
          nextRetryAfter: Number(existing.next_retry_after),
        });
        continue;
      }

      const genuineTracking = sanitizeTrackingNumber(order.tracking_number, orderSn) ?? null;
      const cleanPkg =
        sanitizePackageNumber(order.package_number) ??
        (isShopeePackageNumber(order.tracking_number)
          ? sanitizePackageNumber(order.tracking_number) ?? null
          : null);
      let cleanCarrier = sanitizeSellerCarrierName(order.shipping_carrier) ?? null;

      let fetchedEvents: ReadonlyArray<OrderLogisticsTimelineEvent> = [];
      let fetchOk = true;
      let fetchErr: string | undefined;
      let resolvedTracking = genuineTracking;
      let resolvedPkg = cleanPkg;
      let sourceEndpoint = '';

      if (channel === 'shopee') {
        sourceEndpoint = '/api/v2/logistics/get_tracking_info';
        const statusUpper = String(order.status ?? '').trim().toUpperCase();
        if (!genuineTracking && !cleanPkg && statusUpper !== 'SHIPPED' && statusUpper !== 'IN_TRANSIT') {
          fetchOk = true;
          fetchedEvents = [];
        } else {
          try {
            const shopeeConnector = input.connector as ShopeeConnector;
            const infoRes = await shopeeConnector.getTrackingInfo(
              input.authContext!,
              orderSn,
              cleanPkg ?? undefined
            );
            if (!infoRes.ok) {
              if (isShopeeTransientAllocatingError(infoRes.errorCode, infoRes.errorMessage)) {
                fetchOk = true;
                fetchErr = undefined;
                fetchedEvents = [];
              } else {
                fetchOk = false;
                fetchErr = cleanTimelineText(
                  `${infoRes.errorCode || 'SHOPEE_ERROR'}: ${infoRes.errorMessage || 'Tracking info lookup failed'}`,
                  220
                );
              }
            } else {
              fetchedEvents = normalizeShopeeTrackingInfoEvents({
                orderSn,
                rawTrackingInfoList: infoRes.trackingInfo ?? [],
                trackingNumber: genuineTracking,
                packageNumber: cleanPkg,
              });
            }
          } catch (err: any) {
            fetchOk = false;
            fetchErr = cleanTimelineText(err?.message || 'SHOPEE_TRACKING_INFO_FAILED', 220);
            fetchedEvents = [];
          }
        }
      } else if (channel === 'lazada') {
        sourceEndpoint = '/logistic/order/trace';
        try {
          const lazadaConnector = input.connector as LazadaOmsConnector;
          const traceRes = await lazadaConnector.fetchOrderTraceWithStatus(
            input.authContext!,
            orderSn,
            cleanPkg ? [cleanPkg] : undefined
          );
          if (traceRes.fetchStatus === 'ERROR') {
            fetchOk = false;
            fetchErr = cleanTimelineText(traceRes.error || 'LAZADA_TRACE_ERROR', 220);
          } else {
            fetchedEvents = normalizeLazadaTraceEvents({
              orderSn,
              milestones: traceRes.milestones ?? [],
              trackingNumber: genuineTracking,
              packageNumber: cleanPkg,
            });
          }
        } catch (err: any) {
          fetchOk = false;
          fetchErr = cleanTimelineText(err?.message || 'LAZADA_TRACE_ERROR', 220);
          fetchedEvents = [];
        }
      } else {
        sourceEndpoint = '/api/v1/fulfillment/logistic_detail/list';
        const ttEntry = tiktokByOrderSn.get(orderSn);
        if (!ttEntry) {
          if (existing && (existingParsed?.eventsCount ?? 0) > 0) preservedPriorCount++;
          items.push({
            orderSn,
            syncStatus: existingParsed?.syncStatus ?? 'MISSING',
            eventsCount: existingParsed?.eventsCount ?? 0,
            fetchedEventsCount: 0,
            preservedPriorEvents: (existingParsed?.eventsCount ?? 0) > 0,
            skippedReason: 'TIKTOK_LOGISTIC_DETAIL_NOT_OBSERVED',
            latestEventTimeMs: existingParsed?.events[0]?.timestampMs ?? null,
            latestEventTitle: existingParsed?.events[0]?.title ?? null,
            nextRetryAfter: existingParsed?.nextRetryAfter ?? null,
          });
          continue;
        } else if (!ttEntry.ok) {
          fetchOk = false;
          fetchErr = cleanTimelineText(ttEntry.error || 'TIKTOK_LOGISTIC_DETAIL_ERROR', 220);
        } else {
          const normalizedTt = normalizeTikTokLogisticDetailEvents({
            orderSn,
            packages: ttEntry.packages,
            fallbackTrackingNumber: genuineTracking,
            fallbackPackageNumber: cleanPkg,
          });
          fetchedEvents = normalizedTt.events;
          if (normalizedTt.trackingNumber && isGenuineCarrierTracking(normalizedTt.trackingNumber, orderSn)) {
            resolvedTracking = normalizedTt.trackingNumber;
          }
          if (normalizedTt.packageNumber) resolvedPkg = normalizedTt.packageNumber;
          if (normalizedTt.shippingCarrier && !cleanCarrier) cleanCarrier = normalizedTt.shippingCarrier;
        }
      }

      if (!fetchOk && isWorkerSubrequestLimitError(fetchErr)) {
        subrequestBudgetExhausted = true;
        if (existing && (existingParsed?.eventsCount ?? 0) > 0) preservedPriorCount++;
        items.push({
          orderSn,
          syncStatus: existingParsed?.syncStatus ?? 'MISSING',
          eventsCount: existingParsed?.eventsCount ?? 0,
          fetchedEventsCount: 0,
          preservedPriorEvents: (existingParsed?.eventsCount ?? 0) > 0,
          skippedReason: 'SUBREQUEST_BUDGET_EXHAUSTED',
          latestEventTimeMs: existingParsed?.events[0]?.timestampMs ?? null,
          latestEventTitle: existingParsed?.events[0]?.title ?? null,
          nextRetryAfter: existingParsed?.nextRetryAfter ?? null,
        });
        break;
      }

      refreshedCount++;
      const safeFetchErr = fetchErr ? cleanTimelineText(fetchErr, 240) : undefined;
      const priorEvents = existingParsed?.events ?? [];
      const preservedPrior = (fetchedEvents.length === 0 || !fetchOk) && priorEvents.length > 0;
      if (preservedPrior) preservedPriorCount++;

      const effectiveEvents =
        fetchedEvents.length > 0
          ? fetchedEvents
          : preservedPrior
            ? priorEvents
            : [];
      const prevErrs = Number(existing?.consecutive_errors ?? 0);
      const nextErrs = fetchOk ? 0 : prevErrs + 1;
      const syncStatus = !fetchOk
        ? priorEvents.length > 0
          ? 'STALE'
          : 'ERROR'
        : effectiveEvents.length > 0
          ? 'OK'
          : 'EMPTY';
      if (!fetchOk) errorCount++;

      const nextRetryAfter = computeNextRetryAfterMs({
        consecutiveErrors: nextErrs,
        isTerminal,
        orderStatus: order.status,
        nowMs,
      });

      const latest = effectiveEvents[0] ?? null;
      const existingEventsJson = existing?.events_json ? String(existing.events_json) : '[]';
      const nextEventsJson = JSON.stringify(effectiveEvents.slice(0, MAX_STORED_TIMELINE_EVENTS));
      const changed =
        !existing ||
        existingEventsJson !== nextEventsJson ||
        String(existing.sync_status ?? '') !== syncStatus ||
        Number(existing.is_terminal ?? 0) !== (isTerminal ? 1 : 0);

      if (!dryRun && schema.hasTable) {
        const rowId = existing?.id ? String(existing.id) : `olt_${channel}_${orderSn}_${randomUUID().slice(0, 8)}`;
        await db
          .prepare(
            `INSERT INTO order_logistics_timelines (
               id, order_id, shop_id, channel, order_sn, tracking_number, package_number,
               shipping_carrier, source_endpoint, sync_status, latest_event_time_ms,
               latest_event_title, latest_event_description, latest_event_location,
               events_json, events_count, is_terminal, last_synced_at, next_retry_after,
               consecutive_errors, last_error, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(channel, shop_id, order_sn) DO UPDATE SET
               tracking_number = COALESCE(excluded.tracking_number, order_logistics_timelines.tracking_number),
               package_number = COALESCE(excluded.package_number, order_logistics_timelines.package_number),
               shipping_carrier = COALESCE(excluded.shipping_carrier, order_logistics_timelines.shipping_carrier),
               source_endpoint = excluded.source_endpoint,
               sync_status = excluded.sync_status,
               latest_event_time_ms = COALESCE(excluded.latest_event_time_ms, order_logistics_timelines.latest_event_time_ms),
               latest_event_title = COALESCE(excluded.latest_event_title, order_logistics_timelines.latest_event_title),
               latest_event_description = COALESCE(excluded.latest_event_description, order_logistics_timelines.latest_event_description),
               latest_event_location = COALESCE(excluded.latest_event_location, order_logistics_timelines.latest_event_location),
               events_json = excluded.events_json,
               events_count = excluded.events_count,
               is_terminal = excluded.is_terminal,
               last_synced_at = excluded.last_synced_at,
               next_retry_after = excluded.next_retry_after,
               consecutive_errors = excluded.consecutive_errors,
               last_error = excluded.last_error,
               updated_at = excluded.updated_at;`
          )
          .bind(
            rowId,
            orderId,
            shopId,
            channel,
            orderSn,
            resolvedTracking,
            resolvedPkg,
            cleanCarrier,
            sourceEndpoint,
            syncStatus,
            latest ? latest.timestampMs : null,
            latest ? latest.title : null,
            latest ? latest.description : null,
            latest ? latest.location : null,
            nextEventsJson,
            effectiveEvents.length,
            isTerminal ? 1 : 0,
            nowMs,
            nextRetryAfter,
            nextErrs,
            safeFetchErr ?? null,
            nowMs
          )
          .run();
        if (changed) updatedCount++;
      }

      items.push({
        orderSn,
        syncStatus,
        eventsCount: effectiveEvents.length,
        fetchedEventsCount: fetchedEvents.length,
        preservedPriorEvents: preservedPrior,
        ...(safeFetchErr ? { error: safeFetchErr } : {}),
        latestEventTimeMs: latest ? latest.timestampMs : null,
        latestEventTitle: latest ? latest.title : null,
        nextRetryAfter,
      });
    }

    // Readback verification: reconcileTimelines NEVER mutates orders status/total_amount/warehouse_status
    let invariantCheckPassed = true;
    if (!dryRun && targetOrders.length > 0) {
      const sns = targetOrders.map((o) => String(o.order_sn));
      const ph = sns.map(() => '?').join(', ');
      const verifyRes = await db
        .prepare(
          `SELECT order_sn, status, warehouse_status, total_amount, created_at FROM orders WHERE shop_id = ? AND channel = ? AND order_sn IN (${ph})`
        )
        .bind(shopId, channel, ...sns)
        .all<Record<string, any>>();
      const postBySn = new Map<string, Record<string, any>>();
      for (const r of verifyRes?.results ?? []) postBySn.set(String(r.order_sn), r);
      for (const beforeOrder of targetOrders) {
        const post = postBySn.get(String(beforeOrder.order_sn));
        if (
          !post ||
          String(post.status) !== String(beforeOrder.status) ||
          String(post.warehouse_status) !== String(beforeOrder.warehouse_status) ||
          Number(post.total_amount) !== Number(beforeOrder.total_amount) ||
          Number(post.created_at) !== Number(beforeOrder.created_at)
        ) {
          invariantCheckPassed = false;
          throw new OrderLogisticsTimelineError(
            'TIMELINE_INVARIANT_VIOLATION',
            500,
            'Orders table was unexpectedly modified during timeline reconciliation.'
          );
        }
      }
    }

    return {
      shopId,
      channel,
      dryRun,
      requestedCount: requestedOrderSns.length,
      matchedCount: targetOrders.length,
      refreshedCount,
      updatedCount: dryRun ? 0 : updatedCount,
      skippedTerminalCount,
      skippedBackoffCount,
      errorCount,
      preservedPriorCount,
      schemaMigrationPending: !schema.hasTable,
      invariantCheckPassed,
      ...(subrequestBudgetExhausted ? { subrequestBudgetExhausted: true } : {}),
      items,
    };
  }
}
