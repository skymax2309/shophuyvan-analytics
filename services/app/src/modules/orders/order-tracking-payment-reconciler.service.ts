/**
 * Scoped Order Tracking Number & Payment Method Reconciler Service
 *
 * Responsibilities:
 * - Shopee: Separates `package_number` (`OFG...`) from true carrier `tracking_number` via
 *   read-only `v2.order.get_order_detail` + `v2.logistics.get_tracking_number` (NEVER `ship_order`).
 * - Lazada: Extracts real carrier `tracking_number`, `package_number`, and `payment_method`
 *   via official `/order/get` + `/order/items/get`.
 * - TikTok: Inspects/reconciles ONLY via Seller Center private readmodel / D1 / R2 snapshots
 *   (NEVER TikTok Partner API, OAuth, or manual CSV).
 * - Schema-adaptive on Cloudflare D1 via `PRAGMA table_info(orders)`:
 *   Works both BEFORE and AFTER migration `0011_order_tracking_payment.sql` without SQL errors.
 * - Preserves `created_at`, `status`, `warehouse_status`, `total_amount`, and genuine tracking.
 */

import { randomUUID } from 'node:crypto';
import type { ChannelAuthContext, IChannelConnector } from '../../../../packages/contracts/channel-connector.contract.ts';
import type { ShopeeConnector, ShopeeOrderTimestampDetail } from '../channels/shopee/shopee.connector.ts';
import type { LazadaOmsConnector } from '../channels/lazada/lazada.connector.ts';
import {
  mapSellerCenterPageToVerifiedCoreOrders,
  parseSellerCenterOrderPage,
  resolveSellerOrderShippingCarrier,
  sanitizeSellerCarrierName,
  type SellerCenterDeliveryPackage,
  type SellerCenterOrderPage,
  type VerifiedCoreIngestOrder,
} from '../channels/tiktok/tiktok-seller-private-readmodel.ts';
import {
  inspectOrdersMetadataColumns,
  isFabricatedTrackingNumber,
  isGenuineCarrierTracking,
  isShopeePackageNumber,
  normalizeOrderPaymentMetadata,
  sanitizePackageNumber,
  sanitizeTrackingNumber,
  type CanonicalPaymentStatus,
  type OrdersMetadataColumnsState,
} from './order-metadata.util.ts';

export const MAX_TRACKING_PAYMENT_BATCH = 25;
const SHOPEE_TRACKING_ELIGIBLE_STATUSES = new Set([
  'READY_TO_SHIP',
  'PROCESSED',
  'SHIPPED',
  'COMPLETED',
  'TO_CONFIRM_RECEIVE',
  'TO_RETURN',
]);

export type SupportedReconcileChannel = 'shopee' | 'lazada' | 'tiktok';

export interface ReconcileOrderTrackingPaymentParams {
  readonly shopId: string;
  readonly channel?: SupportedReconcileChannel;
  readonly connector?: IChannelConnector | null;
  readonly authContext?: ChannelAuthContext | null;
  readonly bucket?: any;
  readonly dryRun?: boolean;
  readonly orderSns?: ReadonlyArray<string>;
  readonly limit?: number;
  readonly offset?: number;
  readonly onlyOfg?: boolean;
  readonly onlyInvalidTracking?: boolean;
  readonly forceTrackingLookup?: boolean;
  readonly rawSellerCenterPage?: unknown;
  readonly sellerCenterOrders?: ReadonlyArray<VerifiedCoreIngestOrder>;
  readonly operatorId?: string;
  readonly reason?: string;
  readonly nowMs?: number;
}

export interface ReconciledTrackingPaymentItem {
  readonly orderSn: string;
  readonly maskedOrderSn: string;
  readonly channel: SupportedReconcileChannel;
  readonly status: string;
  readonly warehouseStatus: string;
  readonly createdAt: number;
  readonly updated: boolean;
  readonly lookupStatus: 'OK' | 'EMPTY' | 'SKIPPED_GENUINE' | 'SKIPPED_NOT_FOUND' | 'ERROR';
  readonly lookupError?: string;
  readonly before: {
    readonly trackingNumber: string | null;
    readonly packageNumber: string | null;
    readonly shippingCarrier: string | null;
    readonly paymentMethod: string | null;
    readonly paymentMethodRaw: string | null;
    readonly paymentStatus: string | null;
  };
  readonly after: {
    readonly trackingNumber: string | null;
    readonly packageNumber: string | null;
    readonly shippingCarrier: string | null;
    readonly paymentMethod: string | null;
    readonly paymentMethodRaw: string | null;
    readonly paymentStatus: string | null;
  };
  readonly packageCount: number;
  readonly persistedColumns: ReadonlyArray<string>;
}

export interface OrderTrackingPaymentReconcileResult {
  readonly shopId: string;
  readonly channel: SupportedReconcileChannel;
  readonly dryRun: boolean;
  readonly requestedCount: number;
  readonly matchedCount: number;
  readonly repairedCount: number;
  readonly trackingRepairedCount: number;
  readonly paymentExtractedCount: number;
  readonly paymentPersistedCount: number;
  readonly unchangedCount: number;
  readonly failedCount: number;
  readonly schemaColumns: OrdersMetadataColumnsState;
  readonly schemaMigrationPending: boolean;
  readonly pendingMigrationColumns: ReadonlyArray<string>;
  readonly invariantCheckPassed: boolean;
  readonly auditLogId: string | null;
  readonly items: ReadonlyArray<ReconciledTrackingPaymentItem>;
}

export class OrderTrackingPaymentReconcileError extends Error {
  readonly code: string;
  readonly httpStatus: number;
  readonly details?: Record<string, unknown>;

  constructor(code: string, httpStatus: number, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'OrderTrackingPaymentReconcileError';
    this.code = code;
    this.httpStatus = httpStatus;
    this.details = details;
  }
}

interface ExistingOrderRow {
  readonly id: string;
  readonly shop_id: string;
  readonly channel: string;
  readonly order_sn: string;
  readonly status: string;
  readonly warehouse_status: string;
  readonly total_amount: number;
  readonly tracking_number: string | null;
  readonly shipping_carrier: string | null;
  readonly r2_payload_key?: string | null;
  readonly created_at: number;
  readonly updated_at: number;
  readonly package_number?: string | null;
  readonly payment_method?: string | null;
  readonly payment_method_raw?: string | null;
  readonly payment_status?: string | null;
}

function maskOrderSn(orderSn: string): string {
  const s = String(orderSn || '').trim();
  if (s.length <= 6) return '***';
  return `${s.slice(0, 4)}***${s.slice(-4)}`;
}

function buildSelectOrderColumns(schemaCols: OrdersMetadataColumnsState): string {
  return [
    'id',
    'shop_id',
    'channel',
    'order_sn',
    'status',
    'warehouse_status',
    'total_amount',
    'tracking_number',
    'shipping_carrier',
    'r2_payload_key',
    'created_at',
    'updated_at',
    ...(schemaCols.hasPackageNumber ? ['package_number'] : []),
    ...(schemaCols.hasPaymentMethod ? ['payment_method'] : []),
    ...(schemaCols.hasPaymentMethodRaw ? ['payment_method_raw'] : []),
    ...(schemaCols.hasPaymentStatus ? ['payment_status'] : []),
  ].join(', ');
}

function cleanStringOrNull(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function resolveNextTrackingValue(input: {
  readonly currentTracking: string | null;
  readonly orderSn: string;
  readonly lookupOk: boolean;
  readonly providerGenuineTracking?: string;
}): string | null {
  const currentTrimmed = cleanStringOrNull(input.currentTracking);
  const currentIsGenuine = currentTrimmed ? isGenuineCarrierTracking(currentTrimmed, input.orderSn) : false;
  const currentIsInvalid =
    currentTrimmed !== null &&
    (isShopeePackageNumber(currentTrimmed) || isFabricatedTrackingNumber(currentTrimmed, input.orderSn));

  if (input.providerGenuineTracking && isGenuineCarrierTracking(input.providerGenuineTracking, input.orderSn)) {
    return input.providerGenuineTracking;
  }

  // Never overwrite a valid carrier tracking number with empty/OFG
  if (currentIsGenuine) {
    return currentTrimmed;
  }

  // Only clear a corrupted OFG/fabricated value when the carrier lookup succeeded and confirmed empty tracking
  if (input.lookupOk && currentIsInvalid) {
    return null;
  }

  return currentTrimmed;
}

export class OrderTrackingPaymentReconcilerService {
  async reconcile(
    db: any,
    params: ReconcileOrderTrackingPaymentParams
  ): Promise<OrderTrackingPaymentReconcileResult> {
    const shopId = String(params.shopId || '').trim();
    if (!shopId || shopId.endsWith('_default')) {
      throw new OrderTrackingPaymentReconcileError(
        'BAD_REQUEST',
        400,
        'Valid seller shopId is required.'
      );
    }

    const channel = (String(params.channel || 'shopee').trim().toLowerCase() || 'shopee') as SupportedReconcileChannel;
    if (channel !== 'shopee' && channel !== 'lazada' && channel !== 'tiktok') {
      throw new OrderTrackingPaymentReconcileError(
        'UNSUPPORTED_CHANNEL',
        400,
        `Unsupported reconciliation channel '${channel}'. Allowed: shopee, lazada, tiktok.`
      );
    }

    const dryRun = params.dryRun !== false;
    if (
      channel === 'tiktok' &&
      !dryRun &&
      (Boolean(params.rawSellerCenterPage) ||
        (Array.isArray(params.sellerCenterOrders) && params.sellerCenterOrders.length > 0))
    ) {
      throw new OrderTrackingPaymentReconcileError(
        'TIKTOK_UNATTESTED_WRITE_REJECTED',
        403,
        'Direct TikTok client-supplied writes via reconcile-tracking-payment are forbidden; use dryRun: true or attested /api/v1/channels/tiktok/bridge/sync-seller-center-orders.'
      );
    }

    const nowMs = params.nowMs ?? Date.now();
    const operatorId = cleanStringOrNull(params.operatorId) || 'staff_operator';
    const reason = cleanStringOrNull(params.reason) || 'Scoped tracking & payment metadata reconciliation';
    const requestedCap = channel === 'lazada' ? 15 : MAX_TRACKING_PAYMENT_BATCH;
    const limit = Math.min(requestedCap, Math.max(1, Math.trunc(params.limit ?? 15)));
    const offset =
      typeof params.offset === 'number' && Number.isFinite(params.offset) && params.offset >= 0
        ? Math.trunc(params.offset)
        : 0;

    const schemaCols = await inspectOrdersMetadataColumns(db);
    const selectCols = buildSelectOrderColumns(schemaCols);
    const pendingMigrationColumns: string[] = [];
    if (!schemaCols.hasPackageNumber) pendingMigrationColumns.push('package_number');
    if (!schemaCols.hasPaymentMethod) pendingMigrationColumns.push('payment_method');
    if (!schemaCols.hasPaymentMethodRaw) pendingMigrationColumns.push('payment_method_raw');
    if (!schemaCols.hasPaymentStatus) pendingMigrationColumns.push('payment_status');

    const requestedOrderSns = Array.isArray(params.orderSns)
      ? Array.from(new Set(params.orderSns.map((s) => String(s || '').trim()).filter(Boolean)))
      : [];
    if (requestedOrderSns.length > requestedCap) {
      throw new OrderTrackingPaymentReconcileError(
        'BATCH_LIMIT_EXCEEDED',
        400,
        `Too many orderSns (${requestedOrderSns.length}); max ${requestedCap} orders per request.`
      );
    }

    // 1. Cross-shop ownership guard & target row selection
    let targetRows: ExistingOrderRow[] = [];
    if (requestedOrderSns.length > 0) {
      const placeholders = requestedOrderSns.map(() => '?').join(', ');
      const existingRes = await db
        .prepare(`SELECT ${selectCols} FROM orders WHERE order_sn IN (${placeholders})`)
        .bind(...requestedOrderSns)
        .all();
      const fetched: ExistingOrderRow[] = Array.isArray(existingRes?.results) ? existingRes.results : [];
      const rowBySn = new Map<string, ExistingOrderRow>();
      for (const r of fetched) {
        const rowShop = String(r.shop_id || '').trim();
        const rowChan = String(r.channel || '').trim().toLowerCase();
        if (rowShop !== shopId || rowChan !== channel) {
          throw new OrderTrackingPaymentReconcileError(
            'ORDER_TENANT_COLLISION',
            403,
            `Order '${maskOrderSn(r.order_sn)}' belongs to shop '${rowShop}' (${rowChan}), not '${shopId}' (${channel}).`
          );
        }
        rowBySn.set(r.order_sn, r);
      }
      targetRows = requestedOrderSns
        .map((sn) => rowBySn.get(sn))
        .filter((r): r is ExistingOrderRow => Boolean(r));
    } else {
      const whereParts = ['shop_id = ?', 'channel = ?'];
      if (params.onlyOfg) {
        whereParts.push("UPPER(TRIM(COALESCE(tracking_number, ''))) LIKE 'OFG%'");
      } else if (params.onlyInvalidTracking) {
        whereParts.push(
          "(UPPER(TRIM(COALESCE(tracking_number, ''))) LIKE 'OFG%' OR UPPER(TRIM(COALESCE(tracking_number, ''))) = UPPER('SPX' || order_sn) OR (COALESCE(TRIM(tracking_number), '') = '' AND status IN ('READY_TO_SHIP', 'PROCESSED', 'SHIPPED', 'COMPLETED', 'TO_CONFIRM_RECEIVE', 'TO_RETURN')))"
        );
      }
      const orderClause =
        "CASE WHEN UPPER(TRIM(COALESCE(tracking_number, ''))) LIKE 'OFG%' THEN 0 WHEN UPPER(TRIM(COALESCE(tracking_number, ''))) = UPPER('SPX' || order_sn) THEN 1 WHEN COALESCE(TRIM(tracking_number), '') = '' THEN 2 ELSE 3 END ASC, created_at DESC";
      const rowsRes = await db
        .prepare(`SELECT ${selectCols} FROM orders WHERE ${whereParts.join(' AND ')} ORDER BY ${orderClause} LIMIT ? OFFSET ?`)
        .bind(shopId, channel, limit, offset)
        .all();
      targetRows = Array.isArray(rowsRes?.results) ? rowsRes.results : [];
    }

    const items: ReconciledTrackingPaymentItem[] = [];
    const pendingDbStatements: any[] = [];
    const mutatedOrderSns: Array<{ readonly orderSn: string; readonly expectedCreatedAt: number; readonly expectedStatus: string; readonly expectedWarehouseStatus: string; readonly expectedTotalAmount: number }> = [];

    let trackingRepairedCount = 0;
    let paymentExtractedCount = 0;
    let paymentPersistedCount = 0;
    let unchangedCount = 0;
    let failedCount = 0;

    // Pre-fetch batch Shopee details if channel === 'shopee'
    let shopeeDetailsBySn = new Map<string, ShopeeOrderTimestampDetail>();
    if (channel === 'shopee' && targetRows.length > 0) {
      if (!params.connector || !params.authContext) {
        throw new OrderTrackingPaymentReconcileError(
          'CONNECTOR_AUTH_REQUIRED',
          400,
          'Shopee connector and authContext are required for Shopee reconciliation.'
        );
      }
      const shopeeConnector = params.connector as ShopeeConnector;
      const details = await shopeeConnector.fetchOrderDetailsBySn(
        params.authContext,
        targetRows.map((r) => r.order_sn)
      );
      for (const d of details) {
        shopeeDetailsBySn.set(d.orderSn, d);
      }
    }

    // Parse optional TikTok Seller Center readmodel inputs (NO Partner API!)
    const tiktokVerifiedBySn = new Map<string, VerifiedCoreIngestOrder>();
    if (channel === 'tiktok') {
      if (params.rawSellerCenterPage) {
        const parsedPage: SellerCenterOrderPage = parseSellerCenterOrderPage(
          params.rawSellerCenterPage,
          shopId,
          [shopId]
        );
        const mapped = mapSellerCenterPageToVerifiedCoreOrders(parsedPage, shopId);
        for (const ord of mapped.verifiedOrders) {
          tiktokVerifiedBySn.set(ord.orderSn, ord);
        }
      }
      if (Array.isArray(params.sellerCenterOrders)) {
        for (const ord of params.sellerCenterOrders) {
          if (ord?.orderSn && String(ord.shopId || shopId).trim() === shopId) {
            tiktokVerifiedBySn.set(ord.orderSn, ord);
          }
        }
      }
    }

    for (const row of targetRows) {
      const before = {
        trackingNumber: cleanStringOrNull(row.tracking_number),
        packageNumber: schemaCols.hasPackageNumber ? cleanStringOrNull(row.package_number) : null,
        shippingCarrier: sanitizeSellerCarrierName(row.shipping_carrier),
        paymentMethod: schemaCols.hasPaymentMethod ? cleanStringOrNull(row.payment_method) : null,
        paymentMethodRaw: schemaCols.hasPaymentMethodRaw ? cleanStringOrNull(row.payment_method_raw) : null,
        paymentStatus: schemaCols.hasPaymentStatus ? cleanStringOrNull(row.payment_status) : null,
      };

      let nextTracking = before.trackingNumber;
      let nextPackageNumber = before.packageNumber;
      let nextCarrier = before.shippingCarrier;
      let nextPaymentMethod = before.paymentMethod;
      let nextPaymentMethodRaw = before.paymentMethodRaw;
      let nextPaymentStatus = before.paymentStatus;
      let packageCount = before.packageNumber ? 1 : 0;
      let lookupStatus: ReconciledTrackingPaymentItem['lookupStatus'] = 'SKIPPED_GENUINE';
      let lookupError: string | undefined;

      if (channel === 'shopee') {
        const shopeeConnector = params.connector as ShopeeConnector;
        const detail = shopeeDetailsBySn.get(row.order_sn);
        if (!detail) {
          lookupStatus = 'SKIPPED_NOT_FOUND';
        } else {
          if (detail.packageNumber) {
            nextPackageNumber = detail.packageNumber;
            packageCount = detail.packages?.length ?? 1;
          } else if (before.trackingNumber && isShopeePackageNumber(before.trackingNumber)) {
            nextPackageNumber = before.trackingNumber;
          }
          const shopeeCarrier = sanitizeSellerCarrierName(detail.shippingCarrier);
          if (!nextCarrier && shopeeCarrier) {
            nextCarrier = shopeeCarrier;
          }
          if (detail.paymentMethod) nextPaymentMethod = detail.paymentMethod;
          if (detail.paymentMethodRaw) nextPaymentMethodRaw = detail.paymentMethodRaw;
          if (detail.paymentStatus) nextPaymentStatus = detail.paymentStatus;

          const currentIsGenuine = isGenuineCarrierTracking(before.trackingNumber, row.order_sn);
          const needsTrackingLookup =
            Boolean(params.forceTrackingLookup) ||
            !currentIsGenuine ||
            requestedOrderSns.includes(row.order_sn);
          const pkgTargets =
            detail.packages && detail.packages.length > 0
              ? detail.packages.map((p) => p.packageNumber)
              : [];

          const currentHasCorruptedTracking =
            isShopeePackageNumber(before.trackingNumber) ||
            isFabricatedTrackingNumber(before.trackingNumber, row.order_sn);
          if (
            needsTrackingLookup &&
            (pkgTargets.length > 0 ||
              currentHasCorruptedTracking ||
              SHOPEE_TRACKING_ELIGIBLE_STATUSES.has(detail.status || row.status))
          ) {
            const targetsToCall = pkgTargets.length > 0 ? pkgTargets : [''];
            const resolvedTrackings: string[] = [];
            let allLookupsOk = true;
            let lastErr: string | undefined;

            for (const pkgTarget of targetsToCall) {
              const pkgArg = pkgTarget || undefined;
              let lookup = await shopeeConnector.getTrackingNumber(params.authContext!, row.order_sn, pkgArg);
              if (!lookup.ok && pkgArg && targetsToCall.length === 1 && lookup.errorCode === 'error_param') {
                lookup = await shopeeConnector.getTrackingNumber(params.authContext!, row.order_sn);
              }
              if (!lookup.ok) {
                allLookupsOk = false;
                lastErr = `${lookup.errorCode || 'ERROR'}: ${lookup.errorMessage || 'Lookup failed'}`;
                continue;
              }
              if (lookup.trackingNumber && !resolvedTrackings.includes(lookup.trackingNumber)) {
                resolvedTrackings.push(lookup.trackingNumber);
              }
            }

            if (allLookupsOk) {
              const combined = resolvedTrackings.length > 0 ? resolvedTrackings.join(', ') : undefined;
              nextTracking = resolveNextTrackingValue({
                currentTracking: before.trackingNumber,
                orderSn: row.order_sn,
                lookupOk: true,
                providerGenuineTracking: combined,
              });
              lookupStatus = combined ? 'OK' : 'EMPTY';
            } else {
              lookupStatus = 'ERROR';
              lookupError = lastErr;
              failedCount++;
            }
          } else {
            lookupStatus = currentIsGenuine ? 'SKIPPED_GENUINE' : 'EMPTY';
          }
        }
      } else if (channel === 'lazada') {
        if (!params.connector || !params.authContext) {
          throw new OrderTrackingPaymentReconcileError(
            'CONNECTOR_AUTH_REQUIRED',
            400,
            'Lazada connector and authContext are required for Lazada reconciliation.'
          );
        }
        try {
          const lazadaConnector = params.connector as LazadaOmsConnector;
          const detail = await lazadaConnector.fetchOrderFullDetail(params.authContext, row.order_sn);
          if (!detail) {
            lookupStatus = 'SKIPPED_NOT_FOUND';
          } else {
            const pkg = sanitizePackageNumber(detail.packageNumber);
            if (pkg) {
              nextPackageNumber = pkg;
              packageCount = 1;
            }
            const lazadaCarrier = sanitizeSellerCarrierName(detail.shippingCarrier);
            if (!nextCarrier && lazadaCarrier) {
              nextCarrier = lazadaCarrier;
            }
            if (detail.paymentMethod) nextPaymentMethod = detail.paymentMethod;
            if (detail.paymentMethodRaw) nextPaymentMethodRaw = detail.paymentMethodRaw;
            if (detail.paymentStatus) nextPaymentStatus = detail.paymentStatus;

            nextTracking = resolveNextTrackingValue({
              currentTracking: before.trackingNumber,
              orderSn: row.order_sn,
              lookupOk: true,
              providerGenuineTracking: detail.trackingNumber,
            });
            lookupStatus = detail.trackingNumber ? 'OK' : 'EMPTY';
          }
        } catch (err: any) {
          lookupStatus = 'ERROR';
          lookupError = String(err?.message || err);
          failedCount++;
        }
      } else if (channel === 'tiktok') {
        const verified = tiktokVerifiedBySn.get(row.order_sn);
        let r2Snapshot: any = null;
        if (!verified && row.r2_payload_key && params.bucket && typeof params.bucket.get === 'function') {
          try {
            const obj = await params.bucket.get(row.r2_payload_key);
            if (obj && typeof obj.text === 'function') {
              r2Snapshot = JSON.parse(await obj.text());
            } else if (obj && typeof obj.json === 'function') {
              r2Snapshot = await obj.json();
            }
          } catch (_) {
            r2Snapshot = null;
          }
        }

        if (verified) {
          if (verified.packageNumber) {
            nextPackageNumber = verified.packageNumber;
            packageCount = 1;
          }
          const verifiedCarrier = sanitizeSellerCarrierName(verified.shippingCarrier);
          if (!nextCarrier && verifiedCarrier) {
            nextCarrier = verifiedCarrier;
          }
          if (verified.paymentMethod) nextPaymentMethod = verified.paymentMethod;
          if (verified.paymentMethodRaw) nextPaymentMethodRaw = verified.paymentMethodRaw;
          if (verified.paymentStatus) nextPaymentStatus = verified.paymentStatus;
          nextTracking = resolveNextTrackingValue({
            currentTracking: before.trackingNumber,
            orderSn: row.order_sn,
            lookupOk: Boolean(verified.trackingNumber),
            providerGenuineTracking: verified.trackingNumber,
          });
          lookupStatus = 'OK';
        } else if (r2Snapshot) {
          const pkg =
            sanitizePackageNumber(r2Snapshot.packageNumber) ??
            sanitizePackageNumber(r2Snapshot.package_number) ??
            sanitizePackageNumber(r2Snapshot.fulfill_unit_id_mapper?.[0]?.package_id);
          if (pkg) {
            nextPackageNumber = pkg;
            packageCount = 1;
          }
          const rawDeliveryModules = Array.isArray(r2Snapshot.delivery_module) ? r2Snapshot.delivery_module : [];
          const mappedR2Packages: SellerCenterDeliveryPackage[] = rawDeliveryModules.map((d: any) => ({
            fulfillUnitId: typeof d?.fulfill_unit_id === 'string' ? d.fulfill_unit_id : null,
            trackingNumber:
              sanitizeTrackingNumber(d?.last_tracking_no, row.order_sn) ??
              sanitizeTrackingNumber(d?.tracking_no, row.order_sn) ??
              null,
            shippingCarrier:
              sanitizeSellerCarrierName(d?.shipment_provider_info?.name) ??
              sanitizeSellerCarrierName(d?.shipping_provider_name) ??
              sanitizeSellerCarrierName(d?.shipping_provider),
            packageSubStatus: typeof d?.package_sub_status === 'number' ? d.package_sub_status : null,
          }));
          const trk =
            sanitizeTrackingNumber(r2Snapshot.trackingNumber, row.order_sn) ??
            sanitizeTrackingNumber(r2Snapshot.tracking_number, row.order_sn) ??
            mappedR2Packages.map((p) => p.trackingNumber).find((t): t is string => Boolean(t));
          const r2Carrier =
            sanitizeSellerCarrierName(r2Snapshot.shippingCarrier) ??
            sanitizeSellerCarrierName(r2Snapshot.shipping_carrier) ??
            resolveSellerOrderShippingCarrier(
              mappedR2Packages,
              trk ?? before.trackingNumber ?? undefined,
              null,
            );
          if (!nextCarrier && r2Carrier) {
            nextCarrier = r2Carrier;
          }
          const pay = normalizeOrderPaymentMetadata({
            paymentMethodRaw:
              r2Snapshot.paymentMethodRaw ??
              r2Snapshot.payment_method_raw ??
              r2Snapshot.paymentMethod ??
              r2Snapshot.payment_method ??
              r2Snapshot.trade_order_module?.pay_method,
            payTimeRaw:
              r2Snapshot.paymentTimeRaw ??
              r2Snapshot.payment_time ??
              r2Snapshot.trade_order_module?.payment_time,
            orderStatus: r2Snapshot.status ?? row.status,
          });
          if (pay.paymentMethod) nextPaymentMethod = pay.paymentMethod;
          if (pay.paymentMethodRaw) nextPaymentMethodRaw = pay.paymentMethodRaw;
          if (pay.paymentStatus) nextPaymentStatus = pay.paymentStatus;
          nextTracking = resolveNextTrackingValue({
            currentTracking: before.trackingNumber,
            orderSn: row.order_sn,
            lookupOk: Boolean(trk),
            providerGenuineTracking: trk,
          });
          lookupStatus = trk || pay.paymentMethodRaw || r2Carrier ? 'OK' : 'EMPTY';
        } else {
          lookupStatus = 'EMPTY';
        }
      }

      if (nextPaymentMethod || nextPaymentMethodRaw || (nextPaymentStatus && nextPaymentStatus !== 'UNKNOWN')) {
        paymentExtractedCount++;
      }

      // Build schema-adaptive UPDATE statement strictly for persistable columns
      const setClauses: string[] = [];
      const setBinds: unknown[] = [];
      const persistedColumns: string[] = [];

      const trackingChanged = nextTracking !== before.trackingNumber;
      if (trackingChanged) {
        setClauses.push('tracking_number = ?');
        setBinds.push(nextTracking);
        persistedColumns.push('tracking_number');
      }
      if (nextCarrier && nextCarrier !== before.shippingCarrier) {
        setClauses.push('shipping_carrier = ?');
        setBinds.push(nextCarrier);
        persistedColumns.push('shipping_carrier');
      }
      if (schemaCols.hasPackageNumber && nextPackageNumber !== before.packageNumber && nextPackageNumber !== null) {
        setClauses.push('package_number = ?');
        setBinds.push(nextPackageNumber);
        persistedColumns.push('package_number');
      }
      if (schemaCols.hasPaymentMethod && nextPaymentMethod !== before.paymentMethod && nextPaymentMethod !== null) {
        setClauses.push('payment_method = ?');
        setBinds.push(nextPaymentMethod);
        persistedColumns.push('payment_method');
      }
      if (schemaCols.hasPaymentMethodRaw && nextPaymentMethodRaw !== before.paymentMethodRaw && nextPaymentMethodRaw !== null) {
        setClauses.push('payment_method_raw = ?');
        setBinds.push(nextPaymentMethodRaw);
        persistedColumns.push('payment_method_raw');
      }
      if (
        schemaCols.hasPaymentStatus &&
        nextPaymentStatus !== null &&
        nextPaymentStatus !== before.paymentStatus &&
        (!before.paymentStatus || before.paymentStatus === 'UNKNOWN' || nextPaymentStatus !== 'UNKNOWN')
      ) {
        setClauses.push('payment_status = ?');
        setBinds.push(nextPaymentStatus);
        persistedColumns.push('payment_status');
      }

      const willPersistUpdate = setClauses.length > 0;
      if (willPersistUpdate && !dryRun) {
        setClauses.push('updated_at = ?');
        setBinds.push(nowMs);
        const stmt = db
          .prepare(
            `UPDATE orders SET ${setClauses.join(', ')} WHERE id = ? AND shop_id = ? AND channel = ? AND order_sn = ?`
          )
          .bind(...setBinds, row.id, shopId, channel, row.order_sn);
        pendingDbStatements.push(stmt);
        mutatedOrderSns.push({
          orderSn: row.order_sn,
          expectedCreatedAt: Number(row.created_at),
          expectedStatus: row.status,
          expectedWarehouseStatus: row.warehouse_status,
          expectedTotalAmount: Number(row.total_amount),
        });
        if (trackingChanged) trackingRepairedCount++;
        if (
          persistedColumns.includes('payment_method') ||
          persistedColumns.includes('payment_method_raw') ||
          persistedColumns.includes('payment_status')
        ) {
          paymentPersistedCount++;
        }
      } else if (!willPersistUpdate) {
        unchangedCount++;
      }

      items.push({
        orderSn: row.order_sn,
        maskedOrderSn: maskOrderSn(row.order_sn),
        channel,
        status: row.status,
        warehouseStatus: row.warehouse_status,
        createdAt: Number(row.created_at),
        updated: !dryRun && willPersistUpdate,
        lookupStatus,
        ...(lookupError ? { lookupError } : {}),
        before,
        after: {
          trackingNumber: nextTracking,
          packageNumber: nextPackageNumber,
          shippingCarrier: nextCarrier,
          paymentMethod: nextPaymentMethod,
          paymentMethodRaw: nextPaymentMethodRaw,
          paymentStatus: nextPaymentStatus,
        },
        packageCount,
        persistedColumns: dryRun ? [] : persistedColumns,
      });
    }

    let auditLogId: string | null = null;
    let invariantCheckPassed = true;

    if (!dryRun && pendingDbStatements.length > 0) {
      auditLogId = `aud_trkpay_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
      const auditDesc = [
        `Reconciled ${mutatedOrderSns.length} ${channel} order(s) for shop=${shopId}`,
        `trackingRepaired=${trackingRepairedCount}`,
        `paymentPersisted=${paymentPersistedCount}`,
        `schemaPending=${pendingMigrationColumns.join(',') || 'none'}`,
        `reason=${reason}`,
      ].join('; ');

      const auditStmt = db
        .prepare(
          `INSERT INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
           VALUES (?, ?, 'ORDER_TRACKING_PAYMENT_RECONCILED', 'SHOP', ?, ?, ?)`
        )
        .bind(auditLogId, operatorId, shopId, auditDesc, nowMs);
      pendingDbStatements.push(auditStmt);

      if (typeof db.batch === 'function') {
        await db.batch(pendingDbStatements);
      } else {
        for (const stmt of pendingDbStatements) {
          await stmt.run();
        }
      }

      // Post-write invariant readback verification (created_at, status, warehouse_status, total_amount preserved)
      if (mutatedOrderSns.length > 0) {
        const sns = mutatedOrderSns.map((m) => m.orderSn);
        const verifyPh = sns.map(() => '?').join(', ');
        const verifyRes = await db
          .prepare(
            `SELECT order_sn, created_at, status, warehouse_status, total_amount, tracking_number FROM orders WHERE shop_id = ? AND channel = ? AND order_sn IN (${verifyPh})`
          )
          .bind(shopId, channel, ...sns)
          .all();
        const postBySn = new Map<string, any>();
        for (const r of verifyRes?.results ?? []) {
          postBySn.set(String(r.order_sn), r);
        }
        for (const expected of mutatedOrderSns) {
          const post = postBySn.get(expected.orderSn);
          if (
            !post ||
            Number(post.created_at) !== expected.expectedCreatedAt ||
            String(post.status) !== expected.expectedStatus ||
            String(post.warehouse_status) !== expected.expectedWarehouseStatus ||
            Number(post.total_amount) !== expected.expectedTotalAmount
          ) {
            invariantCheckPassed = false;
            throw new OrderTrackingPaymentReconcileError(
              'INVARIANT_VIOLATION_POST_WRITE',
              500,
              `Post-write invariant verification failed on order '${maskOrderSn(expected.orderSn)}'.`,
              { mutated: true }
            );
          }
        }
      }
    }

    return {
      shopId,
      channel,
      dryRun,
      requestedCount: requestedOrderSns.length,
      matchedCount: targetRows.length,
      repairedCount: dryRun ? 0 : mutatedOrderSns.length,
      trackingRepairedCount,
      paymentExtractedCount,
      paymentPersistedCount,
      unchangedCount,
      failedCount,
      schemaColumns: schemaCols,
      schemaMigrationPending: pendingMigrationColumns.length > 0,
      pendingMigrationColumns,
      invariantCheckPassed,
      auditLogId,
      items,
    };
  }
}
