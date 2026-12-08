/**
 * Orders, Returns, Print Labels, Pick Lists & Handover Manifest HTTP Routes
 * Extracted from src/index.ts to enforce Rule 21 modularity and keep < 200KB per file.
 */

import type { Context, Hono } from 'hono';
import type { CloudflareEnv } from '../../config/env.schema.ts';
import { validateCloudflareEnv } from '../../config/env.schema.ts';
import type { ConnectorRegistry } from '../../core/connector-registry.ts';
import {
  createErrorResponse,
  createSuccessResponse,
  StandardErrorCodes,
} from '../../../../../packages/contracts/api-envelope.contract.ts';
import type { StaffJwtClaims, StaffRole } from '../auth/staff-auth.service.ts';
import type { TokenManagerService } from '../auth/token-manager.service.ts';
import type { AnalyticsService } from '../analytics/analytics.service.ts';
import type { LazadaOmsConnector } from '../channels/lazada/lazada.connector.ts';
import { OrderEventSchemaError } from '../channels/order-event-cursor.service.ts';
import { containsForbiddenField, TikTokBridgeService } from '../channels/tiktok/tiktok-bridge.service.ts';
import { TikTokRemoteQueueService } from '../channels/tiktok/tiktok-remote-queue.service.ts';
import { InventoryLedgerError, type InventoryLedgerService } from '../inventory/inventory-ledger.service.ts';
import {
  LazadaOrderReconcileError,
  type LazadaOrderReconcilerService,
} from './lazada-order-reconciler.service.ts';
import type { ManifestService } from './manifest.service.ts';
import {
  OrderLogisticsTimelineError,
  type OrderLogisticsTimelineService,
} from './order-logistics-timeline.service.ts';
import type { SupportedTimelineChannel } from './order-logistics-timeline.util.ts';
import {
  isValidOrderPeriodScope,
  type OrderPeriodScope,
} from './order-period.util.ts';
import { invalidateOrderReadCache } from './order-read-cache.util.ts';
import type { OrderReturnsService } from './order-returns.service.ts';
import type { OrderService } from './order.service.ts';
import {
  OrderTimestampReconcileError,
  type OrderTimestampReconcilerService,
} from './order-timestamp-reconciler.service.ts';
import {
  OrderTrackingPaymentReconcileError,
  type OrderTrackingPaymentReconcilerService,
  type SupportedReconcileChannel,
} from './order-tracking-payment-reconciler.service.ts';
import type { ShippingLabelService } from './shipping-label.service.ts';

type OrderAppVariables = { staffClaims?: StaffJwtClaims; d1QuotaStatus?: any };
type OrderContext = Context<{ Bindings: CloudflareEnv; Variables: OrderAppVariables }>;

export interface OrderRouteDeps {
  readonly orderService: OrderService;
  readonly orderReturnsService: OrderReturnsService;
  readonly orderTimestampReconciler: OrderTimestampReconcilerService;
  readonly lazadaOrderReconciler: LazadaOrderReconcilerService;
  readonly orderTrackingPaymentReconciler: OrderTrackingPaymentReconcilerService;
  readonly orderLogisticsTimelineService: OrderLogisticsTimelineService;
  readonly labelService: ShippingLabelService;
  readonly manifestService: ManifestService;
  readonly analyticsService: AnalyticsService;
  readonly inventoryLedgerService: InventoryLedgerService;
  readonly registry: ConnectorRegistry;
  readonly getTokenManagerService: (c: OrderContext) => TokenManagerService;
  readonly resolveMasterKey: (env: CloudflareEnv) => string;
  readonly enforceStaffRbac: (
    c: OrderContext,
    options: { readonly shopId?: string | null; readonly allowedRoles?: ReadonlyArray<StaffRole> }
  ) => void;
  readonly isForbiddenError: (err: unknown) => boolean;
}

function parseOptionalEpoch(raw: string | undefined, label: string): number | undefined {
  if (raw === undefined || raw.trim() === '') return undefined;
  const n = Number(raw.trim());
  if (!Number.isFinite(n)) {
    throw new Error(`INVALID_REFERENCE_TIME: ${label} must be a finite epoch millisecond timestamp.`);
  }
  return n;
}

export function registerOrderRoutes(
  app: Hono<{ Bindings: CloudflareEnv; Variables: OrderAppVariables }>,
  deps: OrderRouteDeps
): void {
  const {
    orderService,
    orderReturnsService,
    orderTimestampReconciler,
    lazadaOrderReconciler,
    orderTrackingPaymentReconciler,
    orderLogisticsTimelineService,
    labelService,
    manifestService,
    analyticsService,
    inventoryLedgerService,
    registry,
    getTokenManagerService,
    resolveMasterKey,
    enforceStaffRbac,
    isForbiddenError,
  } = deps;

  const purgeAnalyticsCaches = async (env: CloudflareEnv, targetShopId: string): Promise<void> => {
    if (!targetShopId) return;
    invalidateOrderReadCache(env?.DB, targetShopId);
    analyticsService.invalidateCache(targetShopId);
    const cacheStorage = typeof caches !== 'undefined' ? (caches as any).default : undefined;
    if (cacheStorage && typeof cacheStorage.delete === 'function') {
      await Promise.all([
        cacheStorage.delete(analyticsService.buildCacheKey('all')).catch(() => false),
        cacheStorage.delete(analyticsService.buildCacheKey(targetShopId)).catch(() => false),
      ]);
    }
  };

  app.get('/api/v1/orders', async (c) => {
    try {
      const validatedEnv = validateCloudflareEnv(c.env);
      const shopId = c.req.query('shop_id') || c.req.query('shopId');
      enforceStaffRbac(c, { shopId });
      const warehouseStatus = (c.req.query('warehouse_status') || c.req.query('warehouseStatus')) as any;
      const orderSn = c.req.query('order_sn') || c.req.query('orderSn');
      const channel = c.req.query('channel');
      const search = c.req.query('search');
      const status = c.req.query('status');
      const mainBucket = c.req.query('main_bucket') || c.req.query('mainBucket') || undefined;
      const subBucket = c.req.query('sub_bucket') || c.req.query('subBucket') || undefined;
      const printState = c.req.query('print_state') || c.req.query('printState') || undefined;
      const shippingSpeed = c.req.query('shipping_speed') || c.req.query('shippingSpeed') || undefined;
      const skuSearch = c.req.query('sku_search') || c.req.query('skuSearch') || undefined;
      const sort = c.req.query('sort') || undefined;

      const rawPage = c.req.query('page') ? Number.parseInt(c.req.query('page')!, 10) : 1;
      const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
      const rawLimit = c.req.query('limit') ? Number.parseInt(c.req.query('limit')!, 10) : 50;
      const limit = Math.min(200, Math.max(1, Number.isFinite(rawLimit) ? rawLimit : 50));

      const rawScope = (c.req.query('scope') || '').trim();
      if (rawScope && !isValidOrderPeriodScope(rawScope)) {
        return c.json(
          createErrorResponse(
            StandardErrorCodes.BAD_REQUEST,
            `INVALID_ORDER_PERIOD_SCOPE: Unsupported order period scope "${rawScope}".`
          ),
          400
        );
      }
      const month = (c.req.query('month') || '').trim() || undefined;
      const createdFromMs = parseOptionalEpoch(c.req.query('created_from') || c.req.query('createdFrom'), 'created_from');
      const createdToMs = parseOptionalEpoch(c.req.query('created_to') || c.req.query('createdTo'), 'created_to');
      const referenceNowMs = parseOptionalEpoch(c.req.query('reference_now_ms') || c.req.query('referenceNowMs'), 'reference_now_ms');

      const rawIncludeTotal = c.req.query('include_total') ?? c.req.query('includeTotal');
      const includeTotal = rawIncludeTotal === 'false' || rawIncludeTotal === '0' ? false : true;
      const rawCursor = c.req.query('cursor');
      const rawEnforcePeriod = (c.req.query('enforce_period') ?? c.req.query('enforcePeriod') ?? '').trim().toLowerCase();
      const enforcePeriodOnSearch = rawEnforcePeriod === '1' || rawEnforcePeriod === 'true';
      const rawNoCache = (c.req.query('no_cache') ?? c.req.query('noCache') ?? '').trim().toLowerCase();
      const noCache = rawNoCache === '1' || rawNoCache === 'true';
      const rawCacheTotalParam =
        c.req.query('cache_total') ?? c.req.query('cacheTotal') ?? c.req.query('use_cache') ?? c.req.query('useCache');
      const rawCacheTotal = (rawCacheTotalParam ?? '').trim().toLowerCase();
      const countCacheTtlMs = !noCache && (rawCacheTotal === '1' || rawCacheTotal === 'true') ? 15_000 : 0;

      const claims = c.get('staffClaims');
      const isRestrictedStaff =
        Boolean(claims) && claims!.role !== 'ADMIN' && !claims!.allowedShopIds.includes('*');

      if (isRestrictedStaff) {
        if (!claims!.allowedShopIds || claims!.allowedShopIds.length === 0) {
          return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Staff has no assigned shops.'), 403);
        }
        if (shopId && !claims!.allowedShopIds.includes(shopId)) {
          return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, `FORBIDDEN_SHOP_ACCESS: Access denied to shop "${shopId}".`), 403);
        }
      }

      const hasExplicitPeriod =
        Boolean(rawScope) ||
        Boolean(month) ||
        createdFromMs !== undefined ||
        createdToMs !== undefined ||
        Boolean(orderSn?.trim()) ||
        Boolean(search?.trim());
      const configuredDefault =
        typeof validatedEnv.OMIHUB_DEFAULT_ORDERS_SCOPE === 'string' &&
        validatedEnv.OMIHUB_DEFAULT_ORDERS_SCOPE.trim().toLowerCase() === 'current_month';
      const resolvedScope: OrderPeriodScope | undefined = rawScope
        ? (rawScope as OrderPeriodScope)
        : !hasExplicitPeriod && configuredDefault
          ? 'current_month'
          : undefined;

      const result = await orderService.listOrders(validatedEnv.DB, {
        tenantId: typeof (claims as any)?.tenantId === 'string' ? (claims as any).tenantId : undefined,
        role: claims?.role,
        shopId,
        allowedShopIds: isRestrictedStaff && !shopId ? claims!.allowedShopIds : undefined,
        warehouseStatus,
        status,
        search,
        orderSn,
        channel,
        mainBucket,
        subBucket,
        printState,
        shippingSpeed,
        skuSearch,
        sort,
        bucket: validatedEnv.BUCKET,
        scope: resolvedScope,
        month,
        createdFromMs,
        createdToMs,
        referenceNowMs,
        page,
        limit,
        includeTotal,
        cursor: rawCursor,
        countCacheTtlMs,
        enforcePeriodOnSearch,
      });

      const hasNext =
        typeof result.hasNext === 'boolean'
          ? result.hasNext
          : result.total !== null
            ? page * limit < result.total
            : false;
      const totalPages = result.total === null ? null : Math.ceil(result.total / limit);

      const envelope = createSuccessResponse(result.orders, {
        page,
        limit,
        total: result.total as number,
        totalPages: totalPages as number,
        hasNext,
      });
      const emitNextCursor =
        rawCursor !== undefined || rawIncludeTotal !== undefined || rawCacheTotalParam !== undefined;
      if (result.period || emitNextCursor) {
        return c.json({
          ...envelope,
          meta: {
            ...envelope.meta,
            ...(result.period ? { period: result.period } : {}),
            ...(emitNextCursor ? { nextCursor: result.nextCursor ?? null } : {}),
          },
        });
      }
      return c.json(envelope);
    } catch (err: any) {
      if (isForbiddenError(err)) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
      }
      const msg = String(err?.message || 'Orders query failed');
      if (
        msg.startsWith('INVALID_ORDER_MONTH') ||
        msg.startsWith('INVALID_ORDER_PERIOD_SCOPE') ||
        msg.startsWith('INVALID_REFERENCE_TIME') ||
        msg.startsWith('INVALID_ORDER_CURSOR')
      ) {
        return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, msg), 400);
      }
      return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, msg), 500);
    }
  });

  app.get('/api/v1/orders/bucket-counts', async (c) => {
    try {
      const validatedEnv = validateCloudflareEnv(c.env);
      const shopId = c.req.query('shop_id') || c.req.query('shopId');
      enforceStaffRbac(c, { shopId });

      const claims = c.get('staffClaims');
      const isRestrictedStaff =
        Boolean(claims) && claims!.role !== 'ADMIN' && !claims!.allowedShopIds.includes('*');

      if (isRestrictedStaff) {
        if (!claims!.allowedShopIds || claims!.allowedShopIds.length === 0) {
          return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Staff has no assigned shops.'), 403);
        }
        if (shopId && !claims!.allowedShopIds.includes(shopId)) {
          return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, `FORBIDDEN_SHOP_ACCESS: Access denied to shop "${shopId}".`), 403);
        }
      }

      const rawScope = (c.req.query('scope') || '').trim();
      if (rawScope && !isValidOrderPeriodScope(rawScope)) {
        return c.json(
          createErrorResponse(
            StandardErrorCodes.BAD_REQUEST,
            `INVALID_ORDER_PERIOD_SCOPE: Unsupported order period scope "${rawScope}".`
          ),
          400
        );
      }
      const month = (c.req.query('month') || '').trim() || undefined;
      const createdFromMs = parseOptionalEpoch(c.req.query('created_from') || c.req.query('createdFrom'), 'created_from');
      const createdToMs = parseOptionalEpoch(c.req.query('created_to') || c.req.query('createdTo'), 'created_to');
      const referenceNowMs = parseOptionalEpoch(c.req.query('reference_now_ms') || c.req.query('referenceNowMs'), 'reference_now_ms');
      const rawNoCache = (c.req.query('no_cache') ?? c.req.query('noCache') ?? '').trim().toLowerCase();

      const counts = await orderService.getOrderBucketCounts(validatedEnv.DB, {
        tenantId: typeof (claims as any)?.tenantId === 'string' ? (claims as any).tenantId : undefined,
        role: claims?.role,
        shopId,
        allowedShopIds: isRestrictedStaff && !shopId ? claims!.allowedShopIds : undefined,
        channel: c.req.query('channel') || undefined,
        scope: rawScope ? (rawScope as OrderPeriodScope) : undefined,
        month,
        createdFromMs,
        createdToMs,
        referenceNowMs,
        useCache: !(rawNoCache === '1' || rawNoCache === 'true'),
      });
      return c.json(createSuccessResponse(counts));
    } catch (err: any) {
      if (isForbiddenError(err)) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
      }
      const msg = String(err?.message || 'Bucket counts query failed');
      if (
        msg.startsWith('INVALID_ORDER_MONTH') ||
        msg.startsWith('INVALID_ORDER_PERIOD_SCOPE') ||
        msg.startsWith('INVALID_REFERENCE_TIME')
      ) {
        return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, msg), 400);
      }
      return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, msg), 500);
    }
  });

  app.get('/api/v1/notifications/orders', async (c) => {
    try {
      c.header('Cache-Control', 'no-store, private');
      const validatedEnv = validateCloudflareEnv(c.env);
      const claims = c.get('staffClaims');
      const isRestrictedStaff =
        Boolean(claims) && claims!.role !== 'ADMIN' && !claims!.allowedShopIds.includes('*');

      const shopId = c.req.query('shop_id') || c.req.query('shopId');
      if (isRestrictedStaff) {
        if (!claims!.allowedShopIds || claims!.allowedShopIds.length === 0) {
          return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Staff has no assigned shops.'), 403);
        }
        if (shopId && !claims!.allowedShopIds.includes(shopId)) {
          return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, `FORBIDDEN_SHOP_ACCESS: Access denied to shop "${shopId}".`), 403);
        }
      }

      const rawSince = c.req.query('since') || c.req.query('since_ms');
      const sinceMs = rawSince !== undefined && rawSince.trim() !== '' ? Number(rawSince) : 0;
      if (!Number.isFinite(sinceMs) || sinceMs < 0) {
        return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'INVALID_SINCE_CURSOR'), 400);
      }
      const sinceEventId = c.req.query('since_event_id') || c.req.query('sinceEventId');
      const rawLimit = c.req.query('limit');
      const limit = rawLimit !== undefined && rawLimit.trim() !== '' ? Number(rawLimit) : 25;
      const rawCategory = (c.req.query('category') || '').trim().toLowerCase();
      if (rawCategory && rawCategory !== 'all' && rawCategory !== 'important' && rawCategory !== 'new' && rawCategory !== 'cancel_return') {
        return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'INVALID_NOTIFICATION_CATEGORY'), 400);
      }
      const category = (rawCategory || 'all') as 'all' | 'important' | 'new' | 'cancel_return';

      const result = await orderService.listOrderNotifications(validatedEnv.DB, {
        shopId,
        allowedShopIds: isRestrictedStaff && !shopId ? claims!.allowedShopIds : undefined,
        sinceMs,
        sinceEventId,
        limit,
        category,
      });

      return c.json(createSuccessResponse(result));
    } catch (err: any) {
      if (isForbiddenError(err)) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
      }
      return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, String(err?.message || 'Notifications query failed')), 500);
    }
  });

  app.get('/api/v1/orders/period-summary', async (c) => {
    try {
      const validatedEnv = validateCloudflareEnv(c.env);
      const shopId = c.req.query('shop_id') || c.req.query('shopId');
      enforceStaffRbac(c, { shopId });

      const claims = c.get('staffClaims');
      const isRestrictedStaff =
        Boolean(claims) && claims!.role !== 'ADMIN' && !claims!.allowedShopIds.includes('*');

      if (isRestrictedStaff) {
        if (!claims!.allowedShopIds || claims!.allowedShopIds.length === 0) {
          return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Staff has no assigned shops.'), 403);
        }
        if (shopId && !claims!.allowedShopIds.includes(shopId)) {
          return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, `FORBIDDEN_SHOP_ACCESS: Access denied to shop "${shopId}".`), 403);
        }
      }

      const refNowRaw = c.req.query('reference_now_ms') || c.req.query('referenceNowMs');
      let referenceNowMs: number | undefined;
      if (refNowRaw !== undefined && refNowRaw.trim() !== '') {
        const parsed = Number(refNowRaw.trim());
        if (!Number.isFinite(parsed)) {
          return c.json(
            createErrorResponse(
              StandardErrorCodes.BAD_REQUEST,
              'INVALID_REFERENCE_TIME: reference_now_ms must be a finite epoch millisecond timestamp.'
            ),
            400
          );
        }
        referenceNowMs = parsed;
      }

      const rawNoCache = (c.req.query('no_cache') ?? c.req.query('noCache') ?? '').trim().toLowerCase();
      const noCache = rawNoCache === '1' || rawNoCache === 'true';

      const summary = await orderService.getOrderPeriodSummary(validatedEnv.DB, {
        tenantId: typeof (claims as any)?.tenantId === 'string' ? (claims as any).tenantId : undefined,
        role: claims?.role,
        shopId,
        allowedShopIds: isRestrictedStaff && !shopId ? claims!.allowedShopIds : undefined,
        referenceNowMs,
        summaryCacheTtlMs: noCache ? 0 : 120_000,
      });
      return c.json(createSuccessResponse(summary));
    } catch (err: any) {
      if (isForbiddenError(err)) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
      }
      return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, err.message), 500);
    }
  });

  app.post('/api/v1/orders/arrange-shipment', async (c) => {
    try {
      const validatedEnv = validateCloudflareEnv(c.env);
      const body = await c.req.json();
      const shopId = typeof body?.shopId === 'string' ? body.shopId.trim() : '';
      const channelId = typeof body?.channelId === 'string' ? body.channelId.trim() : '';
      const orderSns = Array.isArray(body?.orderSns)
        ? body.orderSns.map((s: unknown) => String(s || '').trim()).filter(Boolean)
        : [];

      if (!shopId) {
        return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'MISSING_SHOP_ID: shopId is required for arrange-shipment.'), 400);
      }
      if (!channelId) {
        return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'MISSING_CHANNEL_ID: channelId is required for arrange-shipment.'), 400);
      }
      if (orderSns.length === 0) {
        return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'MISSING_ORDER_SNS: orderSns must contain at least one order.'), 400);
      }

      enforceStaffRbac(c, {
        shopId,
        allowedRoles: ['ADMIN', 'WAREHOUSE_LEAD', 'OPERATOR'],
      });
      const claims = c.get('staffClaims');
      const tokenManager = getTokenManagerService(c);

      if (body.authContext) {
        const clientAuth = body.authContext;
        const clientShopId = String(clientAuth.shopId || clientAuth.shop_id || '').trim();
        const clientChannel = String(clientAuth.channel || clientAuth.channelId || '').trim();
        if ((clientShopId && clientShopId !== shopId) || (clientChannel && clientChannel !== channelId)) {
          return c.json(
            createErrorResponse(
              StandardErrorCodes.FORBIDDEN,
              `FORBIDDEN_AUTH_CONTEXT_MISMATCH: Provided authContext belongs to shop "${clientShopId}" / channel "${clientChannel}", rejected for target shop "${shopId}" / channel "${channelId}".`
            ),
            403
          );
        }
        return c.json(
          createErrorResponse(
            StandardErrorCodes.BAD_REQUEST,
            'CLIENT_AUTH_CONTEXT_FORBIDDEN: Client-provided authContext is not permitted; seller credentials must be resolved server-side.'
          ),
          400
        );
      }

      const authContext = await tokenManager.ensureValidShopAuth(validatedEnv.DB, registry, {
        channel: channelId,
        shopId,
      });

      const operatorId = claims?.sub || 'lead_operator';
      const result = await orderService.batchArrangeShipment(validatedEnv.DB, registry, {
        shopId,
        channelId,
        orderSns,
        authContext,
        operatorId,
      });
      if (result.succeeded.length > 0) {
        invalidateOrderReadCache(validatedEnv.DB, shopId);
      }
      return c.json(createSuccessResponse(result));
    } catch (err: any) {
      if (isForbiddenError(err)) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
      }
      return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, err.message), 400);
    }
  });

  app.post('/api/v1/orders/batch-pack', async (c) => {
    try {
      const validatedEnv = validateCloudflareEnv(c.env);
      let body: any = {};
      try { body = await c.req.json(); } catch { body = {}; }

      const codes = Array.isArray(body?.codes)
        ? body.codes.map((s: unknown) => String(s || '').trim()).filter(Boolean)
        : [];
      const shopId =
        (typeof body?.shopId === 'string' && body.shopId.trim()) ||
        (typeof body?.shop_id === 'string' && body.shop_id.trim()) ||
        undefined;

      enforceStaffRbac(c, {
        shopId: shopId && shopId !== 'all' ? shopId : undefined,
        allowedRoles: ['ADMIN', 'WAREHOUSE_LEAD', 'OPERATOR', 'WAREHOUSE_STAFF', 'PACKER'],
      });
      const claims = c.get('staffClaims');
      const allowedShopIds =
        claims && claims.role !== 'ADMIN' && !claims.allowedShopIds.includes('*')
          ? claims.allowedShopIds
          : undefined;
      if (allowedShopIds && allowedShopIds.length === 0) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Staff has no assigned shops.'), 403);
      }

      const result = await orderService.batchPackOrders(validatedEnv.DB, {
        codes,
        shopId,
        allowedShopIds,
        operatorId: claims?.sub || 'packer',
        note: typeof body?.note === 'string' ? body.note : undefined,
      });

      if (!result.ok) {
        if (result.reason === 'FORBIDDEN_SHOP_SCOPE') {
          return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Shop scope rejected.'), 403);
        }
        if (result.reason === 'EMPTY_CODES' || result.reason === 'TOO_MANY_CODES') {
          return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, `${result.reason}: Cần 1..100 mã đơn hoặc mã vận đơn.`), 400);
        }
      }

      return c.json(createSuccessResponse(result));
    } catch (err: any) {
      if (isForbiddenError(err)) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
      }
      return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, err.message), 400);
    }
  });

  app.post('/api/v1/orders/reconcile-source-timestamps', async (c) => {
    let shopId = '';
    try {
      const validatedEnv = validateCloudflareEnv(c.env);
      const body = await c.req.json().catch(() => ({} as Record<string, unknown>));
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'JSON object body is required.'), 400);
      }
      shopId = String((body as any).shopId || (body as any).shop_id || '').trim();
      if (!shopId) {
        return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'shopId is required.'), 400);
      }
      enforceStaffRbac(c, { shopId, allowedRoles: ['ADMIN', 'OPERATOR'] });

      const channel = String((body as any).channel || '').trim().toLowerCase();
      const mode = String((body as any).mode || 'provider_api').trim();
      const dryRun = (body as any).dryRun !== false;
      const reason = typeof (body as any).reason === 'string' ? (body as any).reason : undefined;
      const sourceRef = typeof (body as any).sourceRef === 'string' ? (body as any).sourceRef : undefined;
      const claims = c.get('staffClaims');
      const operatorId = claims?.sub || 'staff_operator';

      let result;
      if (mode === 'verified_source_map') {
        const items = Array.isArray((body as any).items) ? (body as any).items : [];
        result = await orderTimestampReconciler.reconcileFromVerifiedSourceMap(validatedEnv.DB, {
          shopId,
          channel,
          sourceRef: sourceRef ?? '',
          reason,
          dryRun,
          operatorId,
          items,
        });
      } else if (mode === 'provider_api') {
        if (channel === 'tiktok') {
          return c.json(
            createErrorResponse('UNSUPPORTED_CHANNEL', 'TikTok Shop uses verified_source_map from Seller Center session, never Partner API.'),
            400
          );
        }
        const tokenManager = getTokenManagerService(c);
        const authCtx = await tokenManager.ensureValidShopAuth(validatedEnv.DB, registry, { channel, shopId });
        const connector = registry.resolve(channel);
        result = await orderTimestampReconciler.reconcileFromProviderApi(validatedEnv.DB, {
          shopId,
          channel,
          sourceRef,
          reason,
          dryRun,
          operatorId,
          sinceDays: typeof (body as any).sinceDays === 'number' ? (body as any).sinceDays : undefined,
          limit: typeof (body as any).limit === 'number' ? (body as any).limit : undefined,
          cursor: (body as any).cursor ?? undefined,
          orderSns: Array.isArray((body as any).orderSns) ? (body as any).orderSns : undefined,
          authContext: authCtx,
          connector,
        });
      } else {
        return c.json(
          createErrorResponse(StandardErrorCodes.BAD_REQUEST, `Unsupported mode '${mode}'. Use 'provider_api' or 'verified_source_map'.`),
          400
        );
      }

      if (!dryRun && (result.repairedCount > 0 || result.affectedCount > 0)) {
        await purgeAnalyticsCaches(validatedEnv, shopId);
      }

      return c.json(createSuccessResponse(result));
    } catch (err: any) {
      if (isForbiddenError(err)) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
      }
      if (err instanceof OrderTimestampReconcileError) {
        if (err.details?.mutated === true && shopId) {
          await purgeAnalyticsCaches(c.env, shopId);
        }
        return c.json(createErrorResponse(err.code, err.message), err.httpStatus);
      }
      return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, err.message), 400);
    }
  });

  app.post('/api/v1/orders/reconcile-lazada', async (c) => {
    let shopId = '';
    try {
      const validatedEnv = validateCloudflareEnv(c.env);
      const body = await c.req.json().catch(() => ({} as Record<string, unknown>));
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'JSON object body is required.'), 400);
      }
      shopId = String((body as any).shopId || (body as any).shop_id || '').trim();
      if (!shopId || shopId.endsWith('_default')) {
        return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'Valid shopId is required.'), 400);
      }
      enforceStaffRbac(c, { shopId, allowedRoles: ['ADMIN', 'OPERATOR'] });

      const dryRun = (body as any).dryRun !== false;
      const reason = typeof (body as any).reason === 'string' ? (body as any).reason : undefined;
      const orderSns = Array.isArray((body as any).orderSns) ? (body as any).orderSns : undefined;
      const tokenManager = getTokenManagerService(c);
      const authCtx = await tokenManager.ensureValidShopAuth(validatedEnv.DB, registry, { channel: 'lazada', shopId });
      const connector = registry.resolve('lazada') as LazadaOmsConnector;
      const claims = c.get('staffClaims');
      const operatorId = claims?.sub || 'staff_operator';

      const result = await lazadaOrderReconciler.reconcileOrders(validatedEnv.DB, {
        shopId,
        authContext: authCtx,
        connector,
        dryRun,
        orderSns,
        operatorId,
        reason,
        nowMs: Date.now(),
      });

      if (!dryRun && result.repairedCount > 0) {
        await purgeAnalyticsCaches(validatedEnv, shopId);
      }
      return c.json(createSuccessResponse(result));
    } catch (err: any) {
      if (isForbiddenError(err)) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
      }
      if (err instanceof LazadaOrderReconcileError) {
        if (err.details?.mutated === true && shopId) {
          await purgeAnalyticsCaches(c.env, shopId);
        }
        return c.json(createErrorResponse(err.code, err.message), err.httpStatus);
      }
      return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, err.message), 400);
    }
  });

  app.post('/api/v1/orders/reconcile-tracking-payment', async (c) => {
    let shopId = '';
    try {
      const validatedEnv = validateCloudflareEnv(c.env);
      const body = await c.req.json().catch(() => ({} as Record<string, unknown>));
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'JSON object body is required.'), 400);
      }
      shopId = String((body as any).shopId || (body as any).shop_id || '').trim();
      if (!shopId || shopId.endsWith('_default')) {
        return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'Valid shopId is required.'), 400);
      }
      enforceStaffRbac(c, { shopId, allowedRoles: ['ADMIN', 'OPERATOR'] });

      const channelRaw = String((body as any).channel || 'shopee').trim().toLowerCase();
      if (channelRaw !== 'shopee' && channelRaw !== 'lazada' && channelRaw !== 'tiktok') {
        return c.json(
          createErrorResponse(StandardErrorCodes.BAD_REQUEST, `Unsupported channel '${channelRaw}'. Allowed: shopee, lazada, tiktok.`),
          400
        );
      }
      const channel = channelRaw as SupportedReconcileChannel;
      const dryRun = (body as any).dryRun !== false;
      const reason = typeof (body as any).reason === 'string' ? (body as any).reason : undefined;
      const orderSns = Array.isArray((body as any).orderSns) ? (body as any).orderSns : undefined;
      const limit = typeof (body as any).limit === 'number' && Number.isFinite((body as any).limit) ? (body as any).limit : undefined;
      const offset =
        typeof (body as any).offset === 'number' && Number.isFinite((body as any).offset) && (body as any).offset >= 0
          ? Math.trunc((body as any).offset)
          : undefined;
      const onlyOfg = (body as any).onlyOfg === true;
      const onlyInvalidTracking = (body as any).onlyInvalidTracking === true;
      const forceTrackingLookup = (body as any).forceTrackingLookup === true;

      let connector: any = null;
      let authCtx: any = null;
      if (channel === 'shopee' || channel === 'lazada') {
        const tokenManager = getTokenManagerService(c);
        authCtx = await tokenManager.ensureValidShopAuth(validatedEnv.DB, registry, { channel, shopId });
        connector = registry.resolve(channel);
      } else {
        const shopRow = await validatedEnv.DB
          .prepare('SELECT shop_id, channel FROM shops WHERE shop_id = ? LIMIT 1')
          .bind(shopId)
          .first<{ shop_id: string; channel: string }>();
        if (shopRow && String(shopRow.channel || '').trim().toLowerCase() !== 'tiktok') {
          return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, `Shop '${shopId}' is not a TikTok shop.`), 403);
        }
        if (!shopRow) {
          const orderProbe = await validatedEnv.DB
            .prepare('SELECT id FROM orders WHERE shop_id = ? AND channel = ? LIMIT 1')
            .bind(shopId, 'tiktok')
            .first<{ id: string }>();
          if (!orderProbe) {
            return c.json(createErrorResponse(StandardErrorCodes.NOT_FOUND, `TikTok shop '${shopId}' not found.`), 404);
          }
        }
      }

      const claims = c.get('staffClaims');
      const operatorId = claims?.sub || 'staff_operator';

      const result = await orderTrackingPaymentReconciler.reconcile(validatedEnv.DB, {
        shopId,
        channel,
        connector,
        authContext: authCtx,
        bucket: validatedEnv.BUCKET,
        dryRun,
        orderSns,
        limit,
        offset,
        onlyOfg,
        onlyInvalidTracking,
        forceTrackingLookup,
        rawSellerCenterPage: (body as any).rawSellerCenterPage,
        sellerCenterOrders: Array.isArray((body as any).sellerCenterOrders) ? (body as any).sellerCenterOrders : undefined,
        operatorId,
        reason,
        nowMs: Date.now(),
      });

      if (!dryRun && result.repairedCount > 0) {
        await purgeAnalyticsCaches(validatedEnv, shopId);
      }
      return c.json(createSuccessResponse(result));
    } catch (err: any) {
      if (isForbiddenError(err)) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
      }
      if (err instanceof OrderTrackingPaymentReconcileError) {
        if (err.details?.mutated === true && shopId) {
          await purgeAnalyticsCaches(c.env, shopId);
        }
        return c.json(createErrorResponse(err.code, err.message), err.httpStatus as any);
      }
      return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, err.message), 400);
    }
  });

  app.post('/api/v1/orders/reconcile-logistics-timeline', async (c) => {
    try {
      const validatedEnv = validateCloudflareEnv(c.env);
      const body = await c.req.json().catch(() => ({} as Record<string, unknown>));
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'JSON object body is required.'), 400);
      }
      const forbiddenSecretKey = containsForbiddenField(body);
      if (forbiddenSecretKey !== null) {
        return c.json(
          createErrorResponse(
            'BRIDGE_FORBIDDEN_SECRET_FIELD',
            `Request payload contains forbidden credential/secret field: '${forbiddenSecretKey}'. Nothing was persisted.`
          ),
          400
        );
      }
      const shopId = String((body as any).shopId || (body as any).shop_id || '').trim();
      if (!shopId || shopId.endsWith('_default')) {
        return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'Valid shopId is required.'), 400);
      }
      enforceStaffRbac(c, { shopId, allowedRoles: ['ADMIN', 'OPERATOR'] });

      const channelRaw = String((body as any).channel || 'shopee').trim().toLowerCase();
      if (channelRaw !== 'shopee' && channelRaw !== 'lazada' && channelRaw !== 'tiktok') {
        return c.json(
          createErrorResponse(StandardErrorCodes.BAD_REQUEST, `Unsupported channel '${channelRaw}'. Allowed: shopee, lazada, tiktok.`),
          400
        );
      }
      const channel = channelRaw as SupportedTimelineChannel;
      const dryRun = (body as any).dryRun !== false;
      const forceRefresh = (body as any).forceRefresh === true;
      const orderSns = Array.isArray((body as any).orderSns) ? (body as any).orderSns : undefined;
      const rawLookbackMs = (body as any).lookbackWindowMs;
      const maxLookbackMs = 90 * 24 * 60 * 60 * 1000;
      let lookbackWindowMs: number | undefined;
      if (rawLookbackMs !== undefined && rawLookbackMs !== null) {
        const parsedLookback = Number(rawLookbackMs);
        if (!Number.isFinite(parsedLookback) || parsedLookback <= 0 || parsedLookback > maxLookbackMs) {
          return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, `lookbackWindowMs must be a positive number <= ${maxLookbackMs}.`), 400);
        }
        lookbackWindowMs = Math.trunc(parsedLookback);
      }
      const limit = typeof (body as any).limit === 'number' && Number.isFinite((body as any).limit) ? (body as any).limit : undefined;
      const hasRawTikTokDetails = Array.isArray((body as any).rawSellerCenterLogisticDetails) && (body as any).rawSellerCenterLogisticDetails.length > 0;

      if (channel === 'tiktok' && (!dryRun || hasRawTikTokDetails)) {
        return c.json(
          createErrorResponse(
            'TIKTOK_COLLECTOR_BRIDGE_REQUIRED',
            'TikTok logistics timeline writes are restricted to the HMAC-authenticated Local Chrome Bridge (/api/internal/tiktok-bridge/orders-batch).'
          ),
          403
        );
      }

      let connector: any = null;
      let authCtx: any = null;
      if (channel === 'shopee' || channel === 'lazada') {
        const tokenManager = getTokenManagerService(c);
        authCtx = await tokenManager.ensureValidShopAuth(validatedEnv.DB, registry, { channel, shopId });
        connector = registry.resolve(channel);
      } else {
        const shopRow = await validatedEnv.DB
          .prepare('SELECT shop_id, channel FROM shops WHERE shop_id = ? LIMIT 1')
          .bind(shopId)
          .first<{ shop_id: string; channel: string }>();
        if (shopRow && String(shopRow.channel || '').trim().toLowerCase() !== 'tiktok') {
          return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, `Shop '${shopId}' is not a TikTok shop.`), 403);
        }
        if (!shopRow) {
          const orderProbe = await validatedEnv.DB
            .prepare('SELECT id FROM orders WHERE shop_id = ? AND channel = ? LIMIT 1')
            .bind(shopId, 'tiktok')
            .first<{ id: string }>();
          if (!orderProbe) {
            return c.json(createErrorResponse(StandardErrorCodes.NOT_FOUND, `TikTok shop '${shopId}' not found.`), 404);
          }
        }
      }

      const result = await orderLogisticsTimelineService.reconcileTimelines(validatedEnv.DB, {
        shopId,
        channel,
        connector,
        authContext: authCtx,
        orderSns,
        lookbackWindowMs,
        limit,
        dryRun,
        forceRefresh,
        nowMs: Date.now(),
      });
      return c.json(createSuccessResponse(result));
    } catch (err: any) {
      if (isForbiddenError(err)) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
      }
      if (err instanceof OrderLogisticsTimelineError) {
        return c.json(createErrorResponse(err.code, err.message), err.httpStatus as any);
      }
      return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, err.message), 400);
    }
  });

  app.get('/api/v1/orders/:orderSn/logistics-timeline', async (c) => {
    try {
      const validatedEnv = validateCloudflareEnv(c.env);
      const orderSn = c.req.param('orderSn');
      const shopId = c.req.query('shop_id') || c.req.query('shopId') || undefined;
      const channel = c.req.query('channel') || undefined;
      enforceStaffRbac(c, { shopId });

      const claims = c.get('staffClaims');
      const allowedShopIds =
        claims && claims.role !== 'ADMIN' && !claims.allowedShopIds.includes('*') ? claims.allowedShopIds : undefined;
      if (allowedShopIds && allowedShopIds.length === 0) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Staff has no assigned shops.'), 403);
      }

      const detail = await orderLogisticsTimelineService.getOrderTimeline(validatedEnv.DB, {
        orderSn,
        shopId,
        channel,
        allowedShopIds,
        nowMs: Date.now(),
      });
      if (!detail) {
        return c.json(createErrorResponse(StandardErrorCodes.NOT_FOUND, `Order '${orderSn}' not found.`), 404);
      }
      return c.json(createSuccessResponse(detail));
    } catch (err: any) {
      if (isForbiddenError(err)) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
      }
      if (err instanceof OrderLogisticsTimelineError) {
        return c.json(createErrorResponse(err.code, err.message), err.httpStatus as any);
      }
      return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, err.message), 500);
    }
  });

  app.patch('/api/v1/orders/:orderSn/note', async (c) => {
    try {
      const validatedEnv = validateCloudflareEnv(c.env);
      const orderSn = c.req.param('orderSn');
      let body: any = {};
      try { body = await c.req.json(); } catch { body = {}; }
      const shopId =
        (typeof body?.shopId === 'string' && body.shopId.trim()) ||
        (typeof body?.shop_id === 'string' && body.shop_id.trim()) ||
        c.req.query('shop_id') ||
        c.req.query('shopId') ||
        undefined;
      enforceStaffRbac(c, { shopId, allowedRoles: ['ADMIN', 'WAREHOUSE_LEAD', 'OPERATOR', 'CSKH'] });

      const claims = c.get('staffClaims');
      const allowedShopIds =
        claims && claims.role !== 'ADMIN' && !claims.allowedShopIds.includes('*') ? claims.allowedShopIds : undefined;
      if (allowedShopIds && allowedShopIds.length === 0) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Staff has no assigned shops.'), 403);
      }

      const noteVal = body?.note === null || body?.note === undefined ? null : String(body.note);
      const result = await orderService.updateOrderInternalNote(validatedEnv.DB, {
        orderSn,
        shopId,
        allowedShopIds,
        note: noteVal,
        operatorId: claims?.sub || 'operator',
      });

      if (!result.ok) {
        if (result.reason === 'ORDER_NOT_FOUND') {
          return c.json(createErrorResponse(StandardErrorCodes.NOT_FOUND, `Order '${orderSn}' not found.`), 404);
        }
        if (result.reason === 'FORBIDDEN_SHOP_SCOPE') {
          return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Order belongs to another shop scope.'), 403);
        }
        if (result.reason === 'NOTE_TOO_LONG') {
          return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'NOTE_TOO_LONG: Note must not exceed 500 characters.'), 400);
        }
        if (result.reason === 'SCHEMA_NOT_READY') {
          return c.json(createErrorResponse('SCHEMA_NOT_READY', 'Database migration 0020 (internal_note) has not been applied yet.'), 503);
        }
        return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'Unable to update internal note.'), 400);
      }
      return c.json(createSuccessResponse(result));
    } catch (err: any) {
      if (isForbiddenError(err)) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
      }
      return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, err.message), 500);
    }
  });

  app.get('/api/v1/returns', async (c) => {
    try {
      const validatedEnv = validateCloudflareEnv(c.env);
      const shopId = c.req.query('shop_id')?.trim() || undefined;
      enforceStaffRbac(c, { shopId, allowedRoles: ['ADMIN', 'WAREHOUSE_LEAD', 'OPERATOR', 'CSKH'] });
      const claims = c.get('staffClaims');
      const allowedShopIds =
        claims && claims.role !== 'ADMIN' && !claims.allowedShopIds.includes('*') ? claims.allowedShopIds : undefined;
      if (allowedShopIds && allowedShopIds.length === 0) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Staff has no assigned shops.'), 403);
      }

      const rawFromMs = c.req.query('from_ms');
      const rawToMs = c.req.query('to_ms');
      const rawDays = c.req.query('days');
      const parsedFrom = rawFromMs !== undefined && rawFromMs !== '' ? Number(rawFromMs) : NaN;
      const parsedTo = rawToMs !== undefined && rawToMs !== '' ? Number(rawToMs) : NaN;
      const parsedDays = rawDays !== undefined && rawDays !== '' ? Number(rawDays) : NaN;
      const fromMs =
        Number.isFinite(parsedFrom) && parsedFrom > 0
          ? Math.trunc(parsedFrom)
          : Number.isFinite(parsedDays) && parsedDays > 0
            ? Date.now() - Math.trunc(parsedDays) * 86_400_000
            : undefined;
      const toMs = Number.isFinite(parsedTo) && parsedTo > 0 ? Math.trunc(parsedTo) : undefined;
      const rawSort = String(c.req.query('sort') || 'updated_desc').trim();
      const sort = (['updated_desc', 'updated_asc', 'created_desc', 'created_asc'].includes(rawSort)
        ? rawSort
        : 'updated_desc') as 'updated_desc' | 'updated_asc' | 'created_desc' | 'created_asc';

      const data = await orderReturnsService.listReturns(validatedEnv.DB, {
        allowedShopIds,
        shopId,
        channel: c.req.query('channel') || 'all',
        returnType: c.req.query('return_type') || 'all',
        status: c.req.query('status') || 'all',
        search: c.req.query('search') || '',
        fromMs,
        toMs,
        sort,
        limit: Number(c.req.query('limit') || 50) || 50,
        offset: Number(c.req.query('offset') || 0) || 0,
        autoBackfill: false,
        bucket: validatedEnv.BUCKET,
      });
      return c.json(createSuccessResponse(data));
    } catch (err: any) {
      if (isForbiddenError(err)) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
      }
      return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, err.message), 500);
    }
  });

  app.post('/api/v1/returns/sync', async (c) => {
    try {
      const validatedEnv = validateCloudflareEnv(c.env);
      let body: any = {};
      try { body = await c.req.json(); } catch { body = {}; }
      const shopId =
        (typeof body?.shopId === 'string' && body.shopId.trim()) ||
        (typeof body?.shop_id === 'string' && body.shop_id.trim()) ||
        c.req.query('shop_id')?.trim() ||
        undefined;
      enforceStaffRbac(c, { shopId, allowedRoles: ['ADMIN', 'WAREHOUSE_LEAD', 'OPERATOR', 'CSKH'] });
      const claims = c.get('staffClaims');
      const allowedShopIds =
        claims && claims.role !== 'ADMIN' && !claims.allowedShopIds.includes('*') ? claims.allowedShopIds : undefined;
      if (allowedShopIds && allowedShopIds.length === 0) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Staff has no assigned shops.'), 403);
      }

      const result = await orderReturnsService.syncLiveReturns(validatedEnv.DB, {
        registry,
        masterEncryptionKey: resolveMasterKey(validatedEnv),
        allowedShopIds,
        shopId,
      });
      return c.json(createSuccessResponse(result));
    } catch (err: any) {
      if (isForbiddenError(err)) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
      }
      return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, err.message), 500);
    }
  });

  app.post('/api/v1/returns/reconcile-timestamps', async (c) => {
    try {
      const validatedEnv = validateCloudflareEnv(c.env);
      let body: any = {};
      try { body = await c.req.json(); } catch { body = {}; }
      const shopId =
        (typeof body?.shopId === 'string' && body.shopId.trim()) ||
        (typeof body?.shop_id === 'string' && body.shop_id.trim()) ||
        c.req.query('shop_id')?.trim() ||
        undefined;
      enforceStaffRbac(c, { shopId, allowedRoles: ['ADMIN', 'WAREHOUSE_LEAD'] });
      const claims = c.get('staffClaims');
      const allowedShopIds =
        claims && claims.role !== 'ADMIN' && !claims.allowedShopIds.includes('*') ? claims.allowedShopIds : undefined;
      if (allowedShopIds && allowedShopIds.length === 0) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Staff has no assigned shops.'), 403);
      }

      const rawChannel = String(body?.channel ?? 'lazada').trim().toLowerCase();
      if (rawChannel !== 'lazada' && rawChannel !== 'all') {
        return c.json(
          createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'INVALID_CHANNEL: Supported channels are lazada or all.'),
          400
        );
      }
      const channel = rawChannel;
      const staleDays = body?.staleDays !== undefined ? Number(body.staleDays) : 45;
      const dryRun = body?.dryRun !== false;

      const result = await orderReturnsService.reconcileReturnTimestampsAndPruneStale(validatedEnv.DB, {
        registry,
        masterEncryptionKey: resolveMasterKey(validatedEnv),
        channel,
        shopId,
        allowedShopIds,
        staleDays,
        dryRun,
      });
      return c.json(createSuccessResponse(result));
    } catch (err: any) {
      if (isForbiddenError(err)) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
      }
      return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, err.message), 500);
    }
  });

  app.post('/api/v1/returns/batch-confirm-receipt', async (c) => {
    try {
      const validatedEnv = validateCloudflareEnv(c.env);
      let body: any = {};
      try { body = await c.req.json(); } catch { body = {}; }
      const shopId =
        (typeof body?.shopId === 'string' && body.shopId.trim()) ||
        (typeof body?.shop_id === 'string' && body.shop_id.trim()) ||
        c.req.query('shop_id')?.trim() ||
        undefined;
      enforceStaffRbac(c, { shopId, allowedRoles: ['ADMIN', 'WAREHOUSE_LEAD', 'OPERATOR'] });
      const claims = c.get('staffClaims');
      const allowedShopIds =
        claims && claims.role !== 'ADMIN' && !claims.allowedShopIds.includes('*') ? claims.allowedShopIds : undefined;
      if (allowedShopIds && allowedShopIds.length === 0) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Staff has no assigned shops.'), 403);
      }

      const rawCond = String(body?.condition || 'SELLABLE').trim().toUpperCase();
      if (rawCond !== 'SELLABLE' && rawCond !== 'DAMAGED') {
        return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'INVALID_CONDITION: Must be SELLABLE or DAMAGED.'), 400);
      }
      const rawIds = Array.isArray(body?.returnIds)
        ? body.returnIds
        : Array.isArray(body?.return_ids)
          ? body.return_ids
          : [];

      const result = await orderReturnsService.batchConfirmReturnReceipt(validatedEnv.DB, inventoryLedgerService, {
        returnIds: rawIds,
        condition: rawCond,
        note: typeof body?.note === 'string' ? body.note : null,
        operatorId: claims?.sub || 'operator',
        allowedShopIds,
        shopId,
      });

      if (!result.ok) {
        if (result.reason === 'EMPTY_RETURN_IDS') {
          return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'EMPTY_RETURN_IDS: Vui lòng chọn ít nhất 1 đơn hoàn để xác nhận.'), 400);
        }
        if (result.reason === 'TOO_MANY_RETURNS') {
          return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'TOO_MANY_RETURNS: Tối đa 50 đơn hoàn mỗi lượt xác nhận.'), 400);
        }
        if (result.reason === 'FORBIDDEN_SHOP_SCOPE') {
          return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Return belongs to another shop scope.'), 403);
        }
        return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'Unable to batch confirm return receipts.'), 400);
      }
      if (result.confirmedCount === 0 && result.alreadyConfirmedCount === 0 && result.notFoundIds.length === 0 && result.unmappedCount > 0) {
        const unmappedList = result.unmappedSkus.length ? ` (${result.unmappedSkus.join(', ')})` : '';
        return c.json(
          createErrorResponse(
            'UNMAPPED_RETURN_SKUS',
            `Chưa thể cộng kho ${result.unmappedCount} đơn do SKU sàn chưa liên kết SKU kho${unmappedList}. Vui lòng liên kết SKU trong Kho hàng hoặc chọn Hàng hỏng.`,
            { unmappedSkus: result.unmappedSkus, unmappedCount: result.unmappedCount }
          ),
          409
        );
      }
      return c.json(createSuccessResponse(result));
    } catch (err: any) {
      if (isForbiddenError(err)) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
      }
      if (err instanceof InventoryLedgerError) {
        return c.json(createErrorResponse(err.code, err.message), err.httpStatus as any);
      }
      return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, err.message), 500);
    }
  });

  app.post('/api/v1/returns/:id/confirm-receipt', async (c) => {
    try {
      const validatedEnv = validateCloudflareEnv(c.env);
      const returnId = c.req.param('id');
      let body: any = {};
      try { body = await c.req.json(); } catch { body = {}; }
      const shopId =
        (typeof body?.shopId === 'string' && body.shopId.trim()) ||
        (typeof body?.shop_id === 'string' && body.shop_id.trim()) ||
        c.req.query('shop_id')?.trim() ||
        undefined;
      enforceStaffRbac(c, { shopId, allowedRoles: ['ADMIN', 'WAREHOUSE_LEAD', 'OPERATOR'] });
      const claims = c.get('staffClaims');
      const allowedShopIds =
        claims && claims.role !== 'ADMIN' && !claims.allowedShopIds.includes('*') ? claims.allowedShopIds : undefined;
      if (allowedShopIds && allowedShopIds.length === 0) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Staff has no assigned shops.'), 403);
      }

      const rawCond = String(body?.condition || 'SELLABLE').trim().toUpperCase();
      if (rawCond !== 'SELLABLE' && rawCond !== 'DAMAGED') {
        return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'INVALID_CONDITION: Must be SELLABLE or DAMAGED.'), 400);
      }

      const result = await orderReturnsService.confirmReturnReceipt(validatedEnv.DB, inventoryLedgerService, {
        returnId,
        condition: rawCond,
        note: typeof body?.note === 'string' ? body.note : null,
        operatorId: claims?.sub || 'operator',
        allowedShopIds,
        shopId,
      });

      if (!result.ok) {
        if (result.reason === 'NOT_FOUND') {
          return c.json(createErrorResponse(StandardErrorCodes.NOT_FOUND, `Return record '${returnId}' not found.`), 404);
        }
        if (result.reason === 'FORBIDDEN_SHOP_SCOPE') {
          return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Return belongs to another shop scope.'), 403);
        }
        if (result.reason === 'UNMAPPED_RETURN_SKUS') {
          const unmappedList = result.unmappedSkus.length ? ` (${result.unmappedSkus.join(', ')})` : '';
          return c.json(
            createErrorResponse(
              'UNMAPPED_RETURN_SKUS',
              `Chưa thể cộng kho: SKU sàn chưa liên kết SKU kho${unmappedList}. Vui lòng liên kết SKU trong Kho hàng hoặc chọn Hàng hỏng.`,
              { unmappedSkus: result.unmappedSkus }
            ),
            409
          );
        }
        if (result.reason === 'NO_RETURN_ITEMS') {
          return c.json(
            createErrorResponse(
              'NO_RETURN_ITEMS',
              'Đơn hoàn chưa có chi tiết SKU sản phẩm nên chưa thể cộng tồn kho.'
            ),
            409
          );
        }
        return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'Unable to confirm return receipt.'), 400);
      }
      return c.json(createSuccessResponse(result));
    } catch (err: any) {
      if (isForbiddenError(err)) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
      }
      if (err instanceof InventoryLedgerError) {
        return c.json(createErrorResponse(err.code, err.message), err.httpStatus as any);
      }
      return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, err.message), 500);
    }
  });

  app.post('/api/v1/orders/print-labels', async (c) => {
    try {
      const validatedEnv = validateCloudflareEnv(c.env);
      let body: any = {};
      try { body = await c.req.json(); } catch { body = {}; }

      const rawOrderSns = Array.isArray(body?.orderSns)
        ? body.orderSns
        : Array.isArray(body?.order_sns)
          ? body.order_sns
          : typeof body?.orderSn === 'string'
            ? [body.orderSn]
            : [];
      const shopId =
        (typeof body?.shopId === 'string' && body.shopId.trim()) ||
        (typeof body?.shop_id === 'string' && body.shop_id.trim()) ||
        c.req.query('shop_id') ||
        undefined;

      enforceStaffRbac(c, {
        shopId: shopId && shopId !== 'all' ? shopId : undefined,
        allowedRoles: ['ADMIN', 'WAREHOUSE_LEAD', 'OPERATOR', 'WAREHOUSE_STAFF', 'PACKER'],
      });
      const claims = c.get('staffClaims');
      const allowedShopIds =
        claims && claims.role !== 'ADMIN' && !claims.allowedShopIds.includes('*') ? claims.allowedShopIds : undefined;
      if (allowedShopIds && allowedShopIds.length === 0) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Staff has no assigned shops.'), 403);
      }

      const result = await labelService.printOrdersBatch(validatedEnv.DB, validatedEnv.BUCKET, {
        orderSns: rawOrderSns,
        shopId: shopId && shopId !== 'all' ? shopId : undefined,
        allowedShopIds,
        registry,
        masterEncryptionKey: validatedEnv.OMIHUB_MASTER_ENCRYPTION_KEY,
        forceRefresh: Boolean(body?.forceRefresh ?? body?.force_refresh),
        watermarkText: typeof body?.watermarkText === 'string' ? body.watermarkText : null,
        printerName: typeof body?.printerName === 'string' ? body.printerName : null,
        note: typeof body?.note === 'string' ? body.note : null,
        operatorId: claims?.sub || 'operator',
      });

      if (!result.ok) {
        if (result.reason === 'EMPTY_ORDER_LIST') {
          return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'EMPTY_ORDER_LIST: Vui lòng chọn ít nhất 1 đơn hàng để in.'), 400);
        }
        if (result.reason === 'TOO_MANY_ORDERS') {
          return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'TOO_MANY_ORDERS: Tối đa 50 đơn mỗi lượt in.'), 400);
        }
        if (result.reason === 'FORBIDDEN_SHOP_SCOPE') {
          return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Order belongs to another shop scope.'), 403);
        }
        if (result.reason === 'ORDERS_NOT_FOUND') {
          return c.json(createErrorResponse(StandardErrorCodes.NOT_FOUND, 'Không tìm thấy đơn hàng yêu cầu để in.'), 404);
        }
      }

      const forceRefreshRequested = Boolean(body?.forceRefresh ?? body?.force_refresh);
      const tiktokSnsByShop = new Map<string, string[]>();
      for (const item of result.results ?? []) {
        if (
          String(item?.channel || '').toLowerCase() === 'tiktok' &&
          item?.shopId &&
          item?.orderSn &&
          (!item.ok || forceRefreshRequested || item.source !== 'R2_CACHE')
        ) {
          const list = tiktokSnsByShop.get(item.shopId) ?? [];
          if (!list.includes(item.orderSn)) list.push(item.orderSn);
          tiktokSnsByShop.set(item.shopId, list);
        }
      }

      const queuedCommands: Array<{
        shopId: string;
        commandId: string;
        orderCount: number;
        orderSns: string[];
        deduplicated: boolean;
      }> = [];
      const failedQueueCommands: Array<{
        shopId: string;
        orderSns: string[];
        code: string;
        message: string;
      }> = [];
      const bridgeOnlineShops: string[] = [];
      const offlineOrStaleShops: string[] = [];
      if (tiktokSnsByShop.size > 0) {
        const tiktokQueue = new TikTokRemoteQueueService();
        const tiktokBridge = new TikTokBridgeService();
        for (const [ttShopId, sns] of tiktokSnsByShop.entries()) {
          const cleanSns = Array.from(new Set(sns.map((s) => String(s || '').trim()).filter(Boolean)));
          if (cleanSns.length === 0) continue;
          const bStatus = await tiktokBridge.getStatus(validatedEnv.DB, ttShopId).catch(() => null);
          const effStatus = String(bStatus?.effectiveStatus || '');
          if (effStatus === 'CONNECTED_VERIFIED' || effStatus === 'SYNCING_READ_ONLY') {
            bridgeOnlineShops.push(ttShopId);
          } else {
            offlineOrStaleShops.push(ttShopId);
          }
          for (let offset = 0; offset < cleanSns.length; offset += 20) {
            const chunk = cleanSns.slice(offset, offset + 20);
            try {
              const enq = await tiktokQueue.enqueueCommand(validatedEnv.DB, {
                shopId: ttShopId,
                type: 'FETCH_LABELS',
                orderSns: chunk,
                requestedBy: claims?.sub || 'operator',
                requestedFrom: 'orders-print-labels',
              });
              queuedCommands.push({
                shopId: ttShopId,
                commandId: enq.command.id,
                orderCount: chunk.length,
                orderSns: chunk,
                deduplicated: enq.deduplicated,
              });
            } catch (qErr) {
              failedQueueCommands.push({
                shopId: ttShopId,
                orderSns: chunk,
                code: typeof (qErr as any)?.code === 'string' ? (qErr as any).code : 'QUEUE_ENQUEUE_FAILED',
                message: qErr instanceof Error ? qErr.message : String(qErr),
              });
            }
          }
        }
      }

      return c.json(
        createSuccessResponse({
          ...result,
          tiktokBridgeStatus: {
            queuedCommands,
            failedQueueCommands,
            partialQueueFailure: failedQueueCommands.length > 0,
            bridgeOnlineShops,
            offlineOrStaleShops,
          },
        })
      );
    } catch (err: any) {
      if (isForbiddenError(err)) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
      }
      return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, err.message), 500);
    }
  });

  app.get('/api/v1/orders/print-jobs', async (c) => {
    try {
      const validatedEnv = validateCloudflareEnv(c.env);
      const reqShopId = c.req.query('shop_id') || c.req.query('shopId') || undefined;
      const search = c.req.query('search') || c.req.query('q') || undefined;
      const limit = Number(c.req.query('limit') || 30);

      enforceStaffRbac(c, {
        shopId: reqShopId && reqShopId !== 'all' ? reqShopId : undefined,
        allowedRoles: ['ADMIN', 'WAREHOUSE_LEAD', 'OPERATOR', 'WAREHOUSE_STAFF', 'PACKER', 'CSKH'],
      });
      const claims = c.get('staffClaims');
      const allowedShopIds =
        claims && claims.role !== 'ADMIN' && !claims.allowedShopIds.includes('*') ? claims.allowedShopIds : undefined;
      if (allowedShopIds && allowedShopIds.length === 0) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Staff has no assigned shops.'), 403);
      }

      const result = await labelService.listPrintJobs(validatedEnv.DB, {
        shopId: reqShopId,
        allowedShopIds,
        search,
        limit,
      });
      return c.json(createSuccessResponse(result));
    } catch (err: any) {
      if (isForbiddenError(err)) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
      }
      return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, err.message), 500);
    }
  });

  app.get('/api/v1/orders/print-jobs/:jobCode', async (c) => {
    try {
      const validatedEnv = validateCloudflareEnv(c.env);
      const jobCode = c.req.param('jobCode');
      enforceStaffRbac(c, {
        allowedRoles: ['ADMIN', 'WAREHOUSE_LEAD', 'OPERATOR', 'WAREHOUSE_STAFF', 'PACKER', 'CSKH'],
      });
      const claims = c.get('staffClaims');
      const allowedShopIds =
        claims && claims.role !== 'ADMIN' && !claims.allowedShopIds.includes('*') ? claims.allowedShopIds : undefined;
      if (allowedShopIds && allowedShopIds.length === 0) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Staff has no assigned shops.'), 403);
      }

      const result = await labelService.getPrintJobDetail(validatedEnv.DB, jobCode, { allowedShopIds });
      if (!result.ok || !result.job) {
        if (result.reason === 'FORBIDDEN_SHOP_SCOPE') {
          return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Print job belongs to another shop scope.'), 403);
        }
        return c.json(createErrorResponse(StandardErrorCodes.NOT_FOUND, 'Print job not found.'), 404);
      }
      return c.json(createSuccessResponse(result.job));
    } catch (err: any) {
      if (isForbiddenError(err)) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
      }
      return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, err.message), 500);
    }
  });

  app.get('/api/v1/orders/print-jobs/:jobCode/pdf', async (c) => {
    try {
      const validatedEnv = validateCloudflareEnv(c.env);
      const jobCode = c.req.param('jobCode');
      const download = c.req.query('download') === '1' || c.req.query('download') === 'true';

      enforceStaffRbac(c, {
        allowedRoles: ['ADMIN', 'WAREHOUSE_LEAD', 'OPERATOR', 'WAREHOUSE_STAFF', 'PACKER', 'CSKH'],
      });
      const claims = c.get('staffClaims');
      const allowedShopIds =
        claims && claims.role !== 'ADMIN' && !claims.allowedShopIds.includes('*') ? claims.allowedShopIds : undefined;
      if (allowedShopIds && allowedShopIds.length === 0) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Staff has no assigned shops.'), 403);
      }

      const result = await labelService.getBatchPrintPdf(validatedEnv.DB, validatedEnv.BUCKET, jobCode, { allowedShopIds });
      if (!result.ok || !result.pdfBytes) {
        if (result.reason === 'FORBIDDEN_SHOP_SCOPE') {
          return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Print job belongs to another shop scope.'), 403);
        }
        return c.json(createErrorResponse(StandardErrorCodes.NOT_FOUND, 'Merged batch label PDF not found.'), 404);
      }

      const safeName = String(result.jobCode || jobCode).replace(/[^a-zA-Z0-9_-]/g, '_');
      return new Response(result.pdfBytes, {
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="${safeName}-BATCH-A6.pdf"`,
          'X-OmiHub-Merged-Pages': String(result.pageCount || 1),
          'Cache-Control': result.scoped ? 'private, no-store' : 'private, max-age=300',
        },
      });
    } catch (err: any) {
      if (isForbiddenError(err)) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
      }
      return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, err.message), 500);
    }
  });

  app.get('/api/v1/orders/:orderSn/label', async (c) => {
    try {
      const validatedEnv = validateCloudflareEnv(c.env);
      const orderSn = c.req.param('orderSn');
      const queryShopId = c.req.query('shop_id')?.trim() || undefined;
      const refresh = c.req.query('refresh') === '1' || c.req.query('refresh') === 'true';
      const download = c.req.query('download') === '1' || c.req.query('download') === 'true';

      enforceStaffRbac(c, {
        shopId: queryShopId && queryShopId !== 'default_shop' ? queryShopId : undefined,
        allowedRoles: ['ADMIN', 'WAREHOUSE_LEAD', 'OPERATOR', 'WAREHOUSE_STAFF', 'PACKER', 'CSKH'],
      });
      const claims = c.get('staffClaims');
      const allowedShopIds =
        claims && claims.role !== 'ADMIN' && !claims.allowedShopIds.includes('*') ? claims.allowedShopIds : undefined;
      if (allowedShopIds && allowedShopIds.length === 0) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Staff has no assigned shops.'), 403);
      }

      const dbRowRes = queryShopId
        ? await validatedEnv.DB.prepare('SELECT * FROM orders WHERE order_sn = ? AND shop_id = ? LIMIT 1').bind(orderSn, queryShopId).all<any>()
        : await validatedEnv.DB.prepare('SELECT * FROM orders WHERE order_sn = ? ORDER BY updated_at DESC LIMIT 2').bind(orderSn).all<any>();
      const dbRows = dbRowRes.results ?? [];

      if (dbRows.length > 0) {
        if (dbRows.length > 1 && !queryShopId) {
          return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'AMBIGUOUS_ORDER_SN: Provide shop_id query parameter.'), 400);
        }
        const orderRow = dbRows[0];
        if (allowedShopIds && !allowedShopIds.includes(orderRow.shop_id)) {
          return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Order belongs to another shop scope.'), 403);
        }

        const itemsRes = await validatedEnv.DB
          .prepare('SELECT sku, item_name, quantity, price FROM order_items WHERE order_id = ? ORDER BY id ASC LIMIT 20')
          .bind(orderRow.id)
          .all<any>();
        const shopRes = await validatedEnv.DB
          .prepare('SELECT shop_name FROM shops WHERE shop_id = ? LIMIT 1')
          .bind(orderRow.shop_id)
          .all<{ shop_name: string }>();

        const resolved = await labelService.getOrFetchOrderLabel(validatedEnv.DB, validatedEnv.BUCKET, {
          order: orderRow,
          items: itemsRes.results ?? [],
          shopName: shopRes.results?.[0]?.shop_name || orderRow.shop_id,
          registry,
          masterEncryptionKey: validatedEnv.OMIHUB_MASTER_ENCRYPTION_KEY,
          forceRefresh: refresh,
          allowFallbackA6: true,
        });
        if (!resolved.ok || !resolved.pdfBytes) {
          return c.json(createErrorResponse(StandardErrorCodes.NOT_FOUND, resolved.error || 'Thermal label PDF not found.'), 404);
        }

        return new Response(resolved.pdfBytes, {
          headers: {
            'Content-Type': 'application/pdf',
            'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="${orderSn.replace(/[^a-zA-Z0-9_-]/g, '_')}-A6.pdf"`,
            'X-OmiHub-Label-Source': resolved.source || 'UNKNOWN',
            'Cache-Control': 'private, max-age=300',
          },
        });
      }

      const fallbackShopId = queryShopId || 'default_shop';
      if (allowedShopIds && !allowedShopIds.includes(fallbackShopId)) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Order belongs to another shop scope.'), 403);
      }
      const r2Key = labelService.buildLabelKey(fallbackShopId, orderSn);
      const pdfObject = await labelService.getLabelPdf(validatedEnv.BUCKET, r2Key);
      if (!pdfObject) {
        return c.json(createErrorResponse(StandardErrorCodes.NOT_FOUND, 'Thermal label PDF not found.'), 404);
      }
      return new Response(pdfObject.body, {
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="${orderSn.replace(/[^a-zA-Z0-9_-]/g, '_')}-A6.pdf"`,
          'Cache-Control': 'public, max-age=604800, immutable',
        },
      });
    } catch (err: any) {
      if (isForbiddenError(err)) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
      }
      return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, err.message), 500);
    }
  });

  app.get('/api/v1/orders/pick-lists', async (c) => {
    try {
      const validatedEnv = validateCloudflareEnv(c.env);
      enforceStaffRbac(c, { allowedRoles: ['ADMIN', 'WAREHOUSE_LEAD', 'OPERATOR', 'WAREHOUSE_STAFF', 'PACKER', 'CSKH'] });
      const claims = c.get('staffClaims');
      const allowedShopIds =
        claims && claims.role !== 'ADMIN' && !claims.allowedShopIds.includes('*') ? claims.allowedShopIds : undefined;
      if (allowedShopIds && allowedShopIds.length === 0) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Staff has no assigned shops.'), 403);
      }
      const ownerScope =
        String(c.req.query('ownerScope') || '').trim().toLowerCase() === 'mine' ? 'mine' : 'all';
      const res = await manifestService.listPickLists(validatedEnv.DB, validatedEnv.BUCKET, {
        status: c.req.query('status') || undefined,
        search: c.req.query('search') || c.req.query('q') || undefined,
        limit: Number(c.req.query('limit') || 25),
        allowedShopIds,
        ownerScope,
        operatorId: claims?.sub || undefined,
      });
      return c.json(createSuccessResponse(res));
    } catch (err: any) {
      if (isForbiddenError(err)) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
      }
      return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, err.message), 500);
    }
  });

  app.post('/api/v1/orders/pick-lists', async (c) => {
    try {
      const validatedEnv = validateCloudflareEnv(c.env);
      let body: any = {};
      try { body = await c.req.json(); } catch { body = {}; }
      const orderSns = Array.isArray(body?.orderSns) ? body.orderSns : Array.isArray(body?.order_sns) ? body.order_sns : [];
      const shopId =
        (typeof body?.shopId === 'string' && body.shopId.trim()) ||
        (typeof body?.shop_id === 'string' && body.shop_id.trim()) ||
        c.req.query('shop_id') ||
        undefined;

      enforceStaffRbac(c, {
        shopId: shopId && shopId !== 'all' ? shopId : undefined,
        allowedRoles: ['ADMIN', 'WAREHOUSE_LEAD', 'OPERATOR', 'WAREHOUSE_STAFF', 'PACKER'],
      });
      const claims = c.get('staffClaims');
      const allowedShopIds =
        claims && claims.role !== 'ADMIN' && !claims.allowedShopIds.includes('*') ? claims.allowedShopIds : undefined;
      if (allowedShopIds && allowedShopIds.length === 0) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Staff has no assigned shops.'), 403);
      }

      const result = await manifestService.createPickList(validatedEnv.DB, validatedEnv.BUCKET, {
        orderSns,
        shopId,
        channel: typeof body?.channel === 'string' ? body.channel : undefined,
        assignee: typeof body?.assignee === 'string' ? body.assignee : null,
        note: typeof body?.note === 'string' ? body.note : null,
        operatorId: claims?.sub || 'operator',
        allowedShopIds,
      });
      return c.json(createSuccessResponse(result));
    } catch (err: any) {
      const msg = String(err?.message || err);
      if (isForbiddenError(err) || msg.includes('FORBIDDEN_SHOP_SCOPE')) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, msg), 403);
      }
      if (msg.includes('NO_ORDERS_SELECTED') || msg.includes('TOO_MANY_ORDERS') || msg.includes('AMBIGUOUS_ORDER_SN')) {
        return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, msg), 400);
      }
      return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, msg), 500);
    }
  });

  app.get('/api/v1/orders/pick-lists/:batchCode/pdf', async (c) => {
    try {
      const validatedEnv = validateCloudflareEnv(c.env);
      enforceStaffRbac(c, { allowedRoles: ['ADMIN', 'WAREHOUSE_LEAD', 'OPERATOR', 'WAREHOUSE_STAFF', 'PACKER', 'CSKH'] });
      const claims = c.get('staffClaims');
      const allowedShopIds =
        claims && claims.role !== 'ADMIN' && !claims.allowedShopIds.includes('*') ? claims.allowedShopIds : undefined;
      if (allowedShopIds && allowedShopIds.length === 0) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Staff has no assigned shops.'), 403);
      }
      const download = c.req.query('download') === '1' || c.req.query('download') === 'true';
      const res = await manifestService.generatePickListPdf(validatedEnv.DB, validatedEnv.BUCKET, c.req.param('batchCode'), { allowedShopIds });
      if (!res.ok || !res.pdfBytes) {
        if (res.reason === 'FORBIDDEN_SHOP_SCOPE') {
          return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Pick list belongs to another shop.'), 403);
        }
        return c.json(createErrorResponse(StandardErrorCodes.NOT_FOUND, 'Pick list not found.'), 404);
      }
      const cleanName = res.filename || 'pick_list.pdf';
      return new Response(res.pdfBytes, {
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="${cleanName}"`,
          'Cache-Control': 'private, max-age=120',
        },
      });
    } catch (err: any) {
      if (isForbiddenError(err)) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
      }
      return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, err.message), 500);
    }
  });

  app.get('/api/v1/orders/pick-lists/:batchCode', async (c) => {
    try {
      const validatedEnv = validateCloudflareEnv(c.env);
      enforceStaffRbac(c, { allowedRoles: ['ADMIN', 'WAREHOUSE_LEAD', 'OPERATOR', 'WAREHOUSE_STAFF', 'PACKER', 'CSKH'] });
      const claims = c.get('staffClaims');
      const allowedShopIds =
        claims && claims.role !== 'ADMIN' && !claims.allowedShopIds.includes('*') ? claims.allowedShopIds : undefined;
      if (allowedShopIds && allowedShopIds.length === 0) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Staff has no assigned shops.'), 403);
      }
      const res = await manifestService.getPickListDetail(validatedEnv.DB, validatedEnv.BUCKET, c.req.param('batchCode'), { allowedShopIds });
      if (!res.ok) {
        if (res.reason === 'FORBIDDEN_SHOP_SCOPE') {
          return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Pick list belongs to another shop.'), 403);
        }
        return c.json(createErrorResponse(StandardErrorCodes.NOT_FOUND, 'Pick list not found.'), 404);
      }
      return c.json(createSuccessResponse(res.pickList));
    } catch (err: any) {
      if (isForbiddenError(err)) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
      }
      return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, err.message), 500);
    }
  });

  app.patch('/api/v1/orders/pick-lists/:batchCode/status', async (c) => {
    try {
      const validatedEnv = validateCloudflareEnv(c.env);
      enforceStaffRbac(c, { allowedRoles: ['ADMIN', 'WAREHOUSE_LEAD', 'OPERATOR', 'WAREHOUSE_STAFF', 'PACKER'] });
      const claims = c.get('staffClaims');
      const allowedShopIds =
        claims && claims.role !== 'ADMIN' && !claims.allowedShopIds.includes('*') ? claims.allowedShopIds : undefined;
      if (allowedShopIds && allowedShopIds.length === 0) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Staff has no assigned shops.'), 403);
      }
      let body: any = {};
      try { body = await c.req.json(); } catch { body = {}; }
      const res = await manifestService.updatePickListStatus(validatedEnv.DB, validatedEnv.BUCKET, c.req.param('batchCode'), {
        status: String(body?.status || '').trim().toUpperCase() as any,
        allowedShopIds,
      });
      if (!res.ok) {
        if (res.reason === 'FORBIDDEN_SHOP_SCOPE') {
          return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Pick list belongs to another shop.'), 403);
        }
        if (res.reason === 'INVALID_STATUS') {
          return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'INVALID_STATUS: Must be PICKING, COMPLETED, or CANCELLED.'), 400);
        }
        return c.json(createErrorResponse(StandardErrorCodes.NOT_FOUND, 'Pick list not found.'), 404);
      }
      return c.json(createSuccessResponse(res));
    } catch (err: any) {
      if (isForbiddenError(err)) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
      }
      return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, err.message), 500);
    }
  });

  app.get('/api/v1/orders/handover-manifests', async (c) => {
    try {
      const validatedEnv = validateCloudflareEnv(c.env);
      enforceStaffRbac(c, { allowedRoles: ['ADMIN', 'WAREHOUSE_LEAD', 'OPERATOR', 'WAREHOUSE_STAFF', 'PACKER', 'CSKH'] });
      const claims = c.get('staffClaims');
      const allowedShopIds =
        claims && claims.role !== 'ADMIN' && !claims.allowedShopIds.includes('*') ? claims.allowedShopIds : undefined;
      if (allowedShopIds && allowedShopIds.length === 0) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Staff has no assigned shops.'), 403);
      }
      const res = await manifestService.listHandoverManifests(validatedEnv.DB, validatedEnv.BUCKET, {
        carrier: c.req.query('carrier') || undefined,
        status: c.req.query('status') || undefined,
        manifestType: c.req.query('manifestType') || undefined,
        search: c.req.query('search') || c.req.query('q') || undefined,
        limit: Number(c.req.query('limit') || 25),
        allowedShopIds,
      });
      return c.json(createSuccessResponse(res));
    } catch (err: any) {
      if (isForbiddenError(err)) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
      }
      return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, err.message), 500);
    }
  });

  app.post('/api/v1/orders/handover-manifests', async (c) => {
    try {
      const validatedEnv = validateCloudflareEnv(c.env);
      let body: any = {};
      try { body = await c.req.json(); } catch { body = {}; }
      const orderSns = Array.isArray(body?.orderSns) ? body.orderSns : Array.isArray(body?.order_sns) ? body.order_sns : [];
      const shopId =
        (typeof body?.shopId === 'string' && body.shopId.trim()) ||
        (typeof body?.shop_id === 'string' && body.shop_id.trim()) ||
        undefined;
      enforceStaffRbac(c, {
        shopId: shopId && shopId !== 'all' ? shopId : undefined,
        allowedRoles: ['ADMIN', 'WAREHOUSE_LEAD', 'OPERATOR', 'WAREHOUSE_STAFF', 'PACKER'],
      });
      const claims = c.get('staffClaims');
      const allowedShopIds =
        claims && claims.role !== 'ADMIN' && !claims.allowedShopIds.includes('*') ? claims.allowedShopIds : undefined;
      if (allowedShopIds && allowedShopIds.length === 0) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Staff has no assigned shops.'), 403);
      }
      const res = await manifestService.createHandoverManifest(validatedEnv.DB, validatedEnv.BUCKET, {
        carrier: String(body?.carrier || body?.shippingCarrier || '').trim() || 'VAN CHUYEN',
        orderSns,
        driverName: typeof body?.driverName === 'string' ? body.driverName : undefined,
        driverPhone: typeof body?.driverPhone === 'string' ? body.driverPhone : undefined,
        note: typeof body?.note === 'string' ? body.note : undefined,
        shopId,
        allowedShopIds,
        operatorId: claims?.sub || 'operator',
        manifestType: body?.manifestType === 'RETURN_RECEIPT' ? 'RETURN_RECEIPT' : 'DELIVERY',
        initialStatus: String(body?.initialStatus || '').trim().toUpperCase() === 'DRAFT' ? 'DRAFT' : 'CONFIRMED',
      });
      return c.json(createSuccessResponse(res));
    } catch (err: any) {
      const msg = String(err?.message || err);
      if (isForbiddenError(err) || msg.includes('FORBIDDEN_SHOP_SCOPE')) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, msg), 403);
      }
      if (msg.includes('NO_ORDERS_SELECTED') || msg.includes('TOO_MANY_ORDERS') || msg.includes('AMBIGUOUS_ORDER_SN')) {
        return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, msg), 400);
      }
      return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, msg), 500);
    }
  });

  app.patch('/api/v1/orders/handover-manifests/:manifestCode/status', async (c) => {
    try {
      const validatedEnv = validateCloudflareEnv(c.env);
      enforceStaffRbac(c, { allowedRoles: ['ADMIN', 'WAREHOUSE_LEAD', 'OPERATOR', 'WAREHOUSE_STAFF', 'PACKER'] });
      const claims = c.get('staffClaims');
      const allowedShopIds =
        claims && claims.role !== 'ADMIN' && !claims.allowedShopIds.includes('*') ? claims.allowedShopIds : undefined;
      if (allowedShopIds && allowedShopIds.length === 0) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Staff has no assigned shops.'), 403);
      }
      let body: any = {};
      try { body = await c.req.json(); } catch { body = {}; }
      const res = await manifestService.updateHandoverStatus(validatedEnv.DB, validatedEnv.BUCKET, c.req.param('manifestCode'), {
        status: String(body?.status || '').trim().toUpperCase() as any,
        driverName: typeof body?.driverName === 'string' ? body.driverName : undefined,
        driverPhone: typeof body?.driverPhone === 'string' ? body.driverPhone : undefined,
        allowedShopIds,
      });
      if (!res.ok) {
        if (res.reason === 'FORBIDDEN_SHOP_SCOPE') {
          return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Manifest belongs to another shop.'), 403);
        }
        if (res.reason === 'INVALID_STATUS') {
          return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'INVALID_STATUS: Must be CONFIRMED or HANDED_OVER.'), 400);
        }
        return c.json(createErrorResponse(StandardErrorCodes.NOT_FOUND, 'Handover manifest not found.'), 404);
      }
      return c.json(createSuccessResponse(res));
    } catch (err: any) {
      if (isForbiddenError(err)) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
      }
      return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, err.message), 500);
    }
  });

  app.get('/api/v1/orders/handover-manifests/:manifestCode/pdf', async (c) => {
    try {
      const validatedEnv = validateCloudflareEnv(c.env);
      enforceStaffRbac(c, { allowedRoles: ['ADMIN', 'WAREHOUSE_LEAD', 'OPERATOR', 'WAREHOUSE_STAFF', 'PACKER', 'CSKH'] });
      const claims = c.get('staffClaims');
      const allowedShopIds =
        claims && claims.role !== 'ADMIN' && !claims.allowedShopIds.includes('*') ? claims.allowedShopIds : undefined;
      if (allowedShopIds && allowedShopIds.length === 0) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Staff has no assigned shops.'), 403);
      }
      const download = c.req.query('download') === '1' || c.req.query('download') === 'true';
      const res = await manifestService.getHandoverPdf(validatedEnv.DB, validatedEnv.BUCKET, c.req.param('manifestCode'), { allowedShopIds });
      if (!res.ok || !res.pdfBytes) {
        if (res.reason === 'FORBIDDEN_SHOP_SCOPE') {
          return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Manifest belongs to another shop.'), 403);
        }
        return c.json(createErrorResponse(StandardErrorCodes.NOT_FOUND, 'Handover manifest PDF not found.'), 404);
      }
      const cleanCode = String(res.manifestCode || 'manifest').replace(/[^a-zA-Z0-9_-]/g, '_');
      return new Response(res.pdfBytes, {
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="${cleanCode}.pdf"`,
          'Cache-Control': 'private, max-age=300',
        },
      });
    } catch (err: any) {
      if (isForbiddenError(err)) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
      }
      return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, err.message), 500);
    }
  });

  app.delete('/api/v1/orders/handover-manifests/:manifestCode', async (c) => {
    try {
      const validatedEnv = validateCloudflareEnv(c.env);
      enforceStaffRbac(c, { allowedRoles: ['ADMIN', 'WAREHOUSE_LEAD', 'OPERATOR', 'WAREHOUSE_STAFF', 'PACKER'] });
      const claims = c.get('staffClaims');
      const allowedShopIds =
        claims && claims.role !== 'ADMIN' && !claims.allowedShopIds.includes('*') ? claims.allowedShopIds : undefined;
      if (allowedShopIds && allowedShopIds.length === 0) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Staff has no assigned shops.'), 403);
      }
      const res = await manifestService.deleteHandoverManifest(validatedEnv.DB, validatedEnv.BUCKET, c.req.param('manifestCode'), {
        allowedShopIds,
      });
      if (!res.deleted) {
        if (res.code === 'FORBIDDEN_SHOP_SCOPE') {
          return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Manifest belongs to another shop.'), 403);
        }
        if (res.code === 'MANIFEST_ALREADY_COMMITTED') {
          return c.json(createErrorResponse('MANIFEST_ALREADY_COMMITTED', 'Chỉ có thể xoá phiếu bàn giao ở trạng thái Nháp.'), 409);
        }
        return c.json(createErrorResponse(StandardErrorCodes.NOT_FOUND, 'Handover manifest not found.'), 404);
      }
      return c.json(createSuccessResponse(res));
    } catch (err: any) {
      if (isForbiddenError(err)) {
        return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
      }
      return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, err.message), 500);
    }
  });
}
