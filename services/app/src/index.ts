/**
 * OmiHub In-House ERP — Canonical Cloudflare Workers Hono Modular Monolith (Rule 28 & Rule 21.9)
 * High-performance edge backend (< 15KB bundle, < 5ms cold start)
 * Includes:
 * - Internal Staff Authentication & Per-Shop RBAC Middleware
 * - Per-Shop AES-256-GCM Credentials & Single-Flight OAuth Rotation
 * - 10-Minute Scheduled Cron Reconciliation (every 10 minutes)
 */

import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import type { CloudflareEnv } from './config/env.schema.ts';
import { validateCloudflareEnv } from './config/env.schema.ts';
import { encryptSecret } from './core/crypto-vault.ts';
import { ConnectorRegistry } from './core/connector-registry.ts';
import { ShopeeConnector } from './modules/channels/shopee/shopee.connector.ts';
import { LazadaOmsConnector, parseLazadaAmount } from './modules/channels/lazada/lazada.connector.ts';
import { TikTokConnector } from './modules/channels/tiktok/tiktok.connector.ts';
import {
  ShopCredentialsService,
  isMaskedOrPlaceholderKey,
  type ShopRecord,
} from './modules/auth/shop-credentials.service.ts';
import {
  MarketplaceAppsService,
  type AppCategory,
} from './modules/auth/marketplace-apps.service.ts';
import { TokenManagerService } from './modules/auth/token-manager.service.ts';
import {
  StaffAuthService,
  isTransientD1ConnectionError,
  verifyActiveSession,
  type StaffJwtClaims,
  type StaffRole,
} from './modules/auth/staff-auth.service.ts';
import { registerOwnerAccessRoutes } from './modules/auth/owner-access.routes.ts';
import { buildAuthenticatedAppShell, isKnownStaffRole } from './modules/auth/app-shell.service.ts';
import { CronReconcilerService } from './modules/ops/cron-reconciler.service.ts';
import { registerMonthlyArchiveRoutes } from './modules/ops/monthly-archive.routes.ts';
import {
  runMonthlyClosedOrderArchive,
} from './modules/ops/monthly-archive.service.ts';
import { resolveGoogleDriveArchiveConfig } from './modules/ops/google-drive-archive.adapter.ts';
import {
  isValidOrderPeriodScope,
  getVietnamCurrentMonthKey,
  resolveVietnamSixtyDayCutoffMs,
  type OrderPeriodScope,
} from './modules/orders/order-period.util.ts';
import { OrderService } from './modules/orders/order.service.ts';
import { OrderReturnsService } from './modules/orders/order-returns.service.ts';
import { ManifestService } from './modules/orders/manifest.service.ts';
import { invalidateOrderReadCache } from './modules/orders/order-read-cache.util.ts';
import {
  OrderTimestampReconcilerService,
  OrderTimestampReconcileError,
} from './modules/orders/order-timestamp-reconciler.service.ts';
import {
  LazadaOrderReconcilerService,
  LazadaOrderReconcileError,
} from './modules/orders/lazada-order-reconciler.service.ts';
import {
  OrderTrackingPaymentReconcilerService,
  OrderTrackingPaymentReconcileError,
  type SupportedReconcileChannel,
} from './modules/orders/order-tracking-payment-reconciler.service.ts';
import {
  OrderLogisticsTimelineService,
  OrderLogisticsTimelineError,
} from './modules/orders/order-logistics-timeline.service.ts';
import type { SupportedTimelineChannel } from './modules/orders/order-logistics-timeline.util.ts';
import {
  isShopeePackageNumber,
  normalizeOrderPaymentMetadata,
  sanitizeTrackingNumber,
} from './modules/orders/order-metadata.util.ts';
import { ShippingLabelService } from './modules/orders/shipping-label.service.ts';
import { WebhookIngestionService } from './modules/channels/webhook-ingestion.service.ts';
import { OrderEventSchemaError } from './modules/channels/order-event-cursor.service.ts';
import { InventoryService } from './modules/inventory/inventory.service.ts';
import { SkuMappingService } from './modules/inventory/sku-mapping.service.ts';
import { ChatService } from './modules/chat/chat.service.ts';
import { ShopeeAdsService } from './modules/ads/shopee-ads.service.ts';
import { BotOrchestratorService } from './modules/ai/bot-orchestrator.service.ts';
import { AnalyticsService } from './modules/analytics/analytics.service.ts';
import { FinanceSyncService } from './modules/channels/finance-sync.service.ts';
import { PosService } from './modules/pos/pos.service.ts';
import { PackingProofService } from './modules/packing/packing-proof.service.ts';
import { createPackingRoutes } from './modules/packing/packing-recorder.routes.ts';
import { createAnalyticsRoutes } from './modules/analytics/analytics.routes.ts';
import { InventoryLedgerError, InventoryLedgerService } from './modules/inventory/inventory-ledger.service.ts';
import { createInventoryRoutes } from './modules/inventory/inventory.routes.ts';
import {
  TikTokBridgeService,
  containsForbiddenField,
  containsForbiddenProfileOverride,
  validateAndNormalizeShopId,
} from './modules/channels/tiktok/tiktok-bridge.service.ts';
import {
  createTikTokBridgeRoutes,
  createTikTokInternalBridgeRoutes,
} from './modules/channels/tiktok/tiktok-bridge.routes.ts';
import {
  createSuccessResponse,
  createErrorResponse,
  StandardErrorCodes,
} from '../../../packages/contracts/api-envelope.contract.ts';
import {
  resolveQuotaStatus,
  isQuotaExemptPath,
  getRequestPriority,
  resolveCronDeferral,
  createQuotaExceededResponse,
  createQuotaThrottledResponse,
  applyQuotaHeaders,
  formatQuotaHealthSummary,
  type D1QuotaStatus,
} from './core/d1-quota-guard.ts';

type AppVariables = {
  staffClaims?: StaffJwtClaims;
  d1QuotaStatus?: D1QuotaStatus;
};

export const app = new Hono<{ Bindings: CloudflareEnv; Variables: AppVariables }>();

// Global CORS Middleware (supports production Pages, preview deployments, and local dev)
app.use('*', cors({
  origin: (origin) => {
    if (!origin) return 'https://shophuyvan-analytics.nghiemchihuy.workers.dev';
    if (
      origin === 'https://shophuyvan-analytics.nghiemchihuy.workers.dev' ||
      origin.startsWith('http://localhost:') ||
      origin.startsWith('http://127.0.0.1:')
    ) {
      return origin;
    }
    return 'https://shophuyvan-analytics.nghiemchihuy.workers.dev';
  },
  allowHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'X-Owner-Setup-Provision-Key'],
  exposeHeaders: [
    'X-D1-Quota-Level',
    'X-D1-Quota-Provenance',
    'X-D1-Quota-Metrics-Status',
    'X-D1-Quota-Read-Percent',
    'X-D1-Quota-Write-Percent',
    'X-D1-Quota-Status',
    'X-D1-Quota-Warning',
    'Retry-After',
  ],
  allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
}));

function isDisabledFeatureRoute(normalizedPath: string, env?: Partial<CloudflareEnv>): boolean {
  if (
    (normalizedPath === '/api/v1/auth/owner-setup' ||
      normalizedPath.startsWith('/api/v1/auth/owner-setup/')) &&
    env?.OMIHUB_ENABLE_OWNER_SETUP?.trim().toLowerCase() !== 'true'
  ) {
    return true;
  }
  if (
    (normalizedPath === '/api/v1/ops/archive' ||
      normalizedPath.startsWith('/api/v1/ops/archive/') ||
      normalizedPath === '/api/v1/ops/monthly-archive' ||
      normalizedPath.startsWith('/api/v1/ops/monthly-archive/')) &&
    env?.OMIHUB_ENABLE_MONTHLY_ARCHIVE?.trim().toLowerCase() !== 'true'
  ) {
    return true;
  }
  return false;
}

// Global CP116 D1 Quota Guard & Graduated Traffic Controller
app.use('*', async (c, next) => {
  if (c.req.method === 'OPTIONS') {
    return next();
  }
  const normalizedPath = new URL(c.req.url).pathname.replace(/\/+/g, '/').toLowerCase();
  if (isDisabledFeatureRoute(normalizedPath, c.env)) {
    return next();
  }
  const quotaStatus = await resolveQuotaStatus(c.env ?? {});
  c.set('d1QuotaStatus', quotaStatus);

  if (!isQuotaExemptPath(normalizedPath, c.req.method)) {
    const priority = getRequestPriority(normalizedPath, c.req.method);
    if (!quotaStatus.canExecute(priority)) {
      if (quotaStatus.level === 'EXCEEDED') {
        const exceededRes = createQuotaExceededResponse(
          {},
          `D1 daily quota exceeded on ${normalizedPath}`,
          quotaStatus
        );
        applyQuotaHeaders(exceededRes, quotaStatus);
        return exceededRes;
      }
      const throttledRes = createQuotaThrottledResponse({}, normalizedPath, {
        level: quotaStatus.level,
        quotaStatus,
      });
      applyQuotaHeaders(throttledRes, quotaStatus);
      return throttledRes;
    }
  }

  await next();
  applyQuotaHeaders(c.res, quotaStatus);
});

// Initialize Singletons
const registry = new ConnectorRegistry();
registry.register(new ShopeeConnector());
registry.register(new LazadaOmsConnector());
registry.register(new TikTokConnector());

const orderService = new OrderService();
const orderReturnsService = new OrderReturnsService();
const orderTimestampReconciler = new OrderTimestampReconcilerService();
const lazadaOrderReconciler = new LazadaOrderReconcilerService();
const orderTrackingPaymentReconciler = new OrderTrackingPaymentReconcilerService();
const orderLogisticsTimelineService = new OrderLogisticsTimelineService();
const labelService = new ShippingLabelService();
const manifestService = new ManifestService();
const webhookService = new WebhookIngestionService();
const skuMappingService = new SkuMappingService();
const inventoryService = new InventoryService(skuMappingService);
const chatService = new ChatService();
const adsService = new ShopeeAdsService();
const botService = new BotOrchestratorService();
const analyticsService = new AnalyticsService();
const posService = new PosService(inventoryService);
const inventoryLedgerService = new InventoryLedgerService(skuMappingService);
const tiktokBridgeService = new TikTokBridgeService();
const financeSyncService = new FinanceSyncService({ analyticsService, tiktokBridgeService });
const packingService = new PackingProofService();
const cronReconciler = new CronReconcilerService(webhookService);

function resolveMasterKey(env: CloudflareEnv): string {
  const key = env.OMIHUB_MASTER_ENCRYPTION_KEY;
  if (!key || key.length < 32) {
    throw new Error('MASTER_ENCRYPTION_KEY_REQUIRED_MIN_32_CHARS');
  }
  return key;
}

function escapeHtml(str: string): string {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function resolveHistoricalKeys(env: CloudflareEnv): string[] {
  const raw = env.HISTORICAL_ENCRYPTION_KEYS;
  if (!raw) return [];
  return raw.split(',').map((k) => k.trim()).filter((k) => k.length >= 16);
}

function getCredentialsService(c: { env: CloudflareEnv }): ShopCredentialsService {
  return new ShopCredentialsService(resolveMasterKey(c.env), resolveHistoricalKeys(c.env));
}

function getTokenManagerService(c: { env: CloudflareEnv }): TokenManagerService {
  return new TokenManagerService(resolveMasterKey(c.env), resolveHistoricalKeys(c.env));
}

function getMarketplaceAppsService(c: { env: CloudflareEnv }): MarketplaceAppsService {
  return new MarketplaceAppsService(resolveMasterKey(c.env), resolveHistoricalKeys(c.env));
}

function getStaffAuthService(c: { env: CloudflareEnv }): StaffAuthService {
  const jwtSecret = c.env.OMIHUB_JWT_SECRET || c.env.OMIHUB_MASTER_ENCRYPTION_KEY;
  if (!jwtSecret || jwtSecret.length < 32) {
    throw new Error('JWT_OR_MASTER_SECRET_REQUIRED_MIN_32_CHARS');
  }
  return new StaffAuthService(jwtSecret);
}

function enforceStaffRbac(
  c: { env: CloudflareEnv; get: (key: 'staffClaims') => StaffJwtClaims | undefined },
  options: { readonly shopId?: string | null; readonly allowedRoles?: ReadonlyArray<StaffRole> }
): void {
  const claims = c.get('staffClaims');
  if (!claims) return;
  const staffAuth = getStaffAuthService(c);
  if (options.allowedRoles && options.allowedRoles.length > 0) {
    staffAuth.assertRoleAccess(claims, options.allowedRoles);
  }
  if (options.shopId) {
    staffAuth.assertShopAccess(claims, options.shopId);
  }
}

function isForbiddenError(err: unknown): boolean {
  const msg = (err as Error)?.message || '';
  return msg.startsWith('SHOP_ACCESS_DENIED') || msg.startsWith('ROLE_ACCESS_DENIED');
}

// ==============================================================================
// Internal Staff JWT Authentication Middleware on /api/v1/*
// ==============================================================================
app.use('/api/v1/*', async (c, next) => {
  const path = new URL(c.req.url).pathname;
  const normalizedPath = path.replace(/\/+/g, '/').toLowerCase();

  // Fail-closed feature isolation gates BEFORE any auth DB lookup (verifyActiveSession)
  if (
    (normalizedPath === '/api/v1/auth/owner-setup' ||
      normalizedPath.startsWith('/api/v1/auth/owner-setup/')) &&
    c.env?.OMIHUB_ENABLE_OWNER_SETUP?.trim().toLowerCase() !== 'true'
  ) {
    c.header('Cache-Control', 'no-store');
    return c.json(
      createErrorResponse(
        StandardErrorCodes.NOT_FOUND,
        'FEATURE_DISABLED: Owner setup routes are disabled in this slice.'
      ),
      404
    );
  }

  if (
    (normalizedPath === '/api/v1/ops/archive' ||
      normalizedPath.startsWith('/api/v1/ops/archive/') ||
      normalizedPath === '/api/v1/ops/monthly-archive' ||
      normalizedPath.startsWith('/api/v1/ops/monthly-archive/')) &&
    c.env?.OMIHUB_ENABLE_MONTHLY_ARCHIVE?.trim().toLowerCase() !== 'true'
  ) {
    c.header('Cache-Control', 'no-store');
    return c.json(
      createErrorResponse(
        StandardErrorCodes.NOT_FOUND,
        'FEATURE_DISABLED: Monthly archive routes are disabled in this slice.'
      ),
      404
    );
  }

  // Public authentication endpoints (login, one-time owner setup, OAuth redirect callbacks)
  if (
    path === '/api/v1/auth/login' ||
    path === '/api/v1/auth/bootstrap-admin' ||
    path === '/api/v1/auth/owner-setup/verify' ||
    (c.req.method === 'POST' && path === '/api/v1/auth/owner-setup/complete') ||
    path.startsWith('/api/v1/auth/callback/')
  ) {
    return next();
  }

  const authHeader = c.req.header('Authorization') || c.req.header('authorization') || '';
  const hasBearer = authHeader.toLowerCase().startsWith('bearer ');

  // POST /api/v1/auth/owner-setup/issue accepts either an ADMIN Bearer JWT (verified below)
  // OR constant-time X-Owner-Setup-Provision-Key verified fail-closed in owner-access.routes.ts.
  if (!hasBearer && c.req.method === 'POST' && path === '/api/v1/auth/owner-setup/issue') {
    return next();
  }

  if (!hasBearer) {
    if (c.env?.ENVIRONMENT === 'production' || c.env?.OMIHUB_ENFORCE_AUTH !== 'false') {
      c.header('Cache-Control', 'no-store');
      return c.json(
        createErrorResponse(StandardErrorCodes.UNAUTHORIZED, 'MISSING_AUTH_TOKEN: Bearer JWT token is required.'),
        401
      );
    }
    return next();
  }

  const token = authHeader.slice(7).trim();
  if (!token) {
    c.header('Cache-Control', 'no-store');
    return c.json(
      createErrorResponse(StandardErrorCodes.UNAUTHORIZED, 'EMPTY_AUTH_TOKEN: Bearer JWT token is empty.'),
      401
    );
  }

  try {
    const staffAuth = getStaffAuthService(c);
    const claims = await staffAuth.verifyJwt(token);
    if (c.env?.DB && typeof c.env.DB.prepare === 'function') {
      await verifyActiveSession(c.env.DB, claims);
    }
    c.set('staffClaims', claims);
    return next();
  } catch (err: any) {
    c.header('Cache-Control', 'no-store');
    return c.json(
      createErrorResponse(StandardErrorCodes.UNAUTHORIZED, err.message || 'Invalid or expired session token.'),
      401
    );
  }
});

// 1. Health Check
app.get('/health', async (c) => {
  const quotaStatus = c.get('d1QuotaStatus') ?? (await resolveQuotaStatus(c.env ?? {}));
  return c.json(createSuccessResponse({
    status: 'ONLINE',
    version: '1.0.0',
    region: 'APAC',
    channels: registry.listManifests().map((m) => m.channelId),
    cronSchedule: '*/10 * * * *',
    d1Quota: formatQuotaHealthSummary(quotaStatus),
    timestamp: new Date().toISOString(),
  }));
});

// ==============================================================================
// 1B. Internal Staff Authentication & Per-Shop RBAC Routes
// ==============================================================================
app.post('/api/v1/auth/bootstrap-admin', async (c) => {
  try {
    const validatedEnv = validateCloudflareEnv(c.env);
    const body = await c.req.json();
    const staffAuth = getStaffAuthService(c);
    const result = await staffAuth.bootstrapInitialAdmin(validatedEnv.DB, {
      email: String(body.email || ''),
      password: String(body.password || ''),
      fullName: String(body.fullName || body.full_name || 'OmiHub Admin'),
    });
    c.header('Cache-Control', 'no-store');
    return c.json(createSuccessResponse(result));
  } catch (err: any) {
    const msg = err?.message || 'Bootstrap admin failed';
    c.header('Cache-Control', 'no-store');
    if (msg.startsWith('PUBLIC_BOOTSTRAP_DISABLED')) {
      return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, msg), 403);
    }
    if (msg.startsWith('ADMIN_ALREADY_EXISTS')) {
      return c.json(createErrorResponse(StandardErrorCodes.CONFLICT, msg), 409);
    }
    return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, msg), 400);
  }
});

app.post('/api/v1/auth/login', async (c) => {
  try {
    const validatedEnv = validateCloudflareEnv(c.env);
    const body = await c.req.json();
    const staffAuth = getStaffAuthService(c);
    const result = await staffAuth.loginWithPassword(
      validatedEnv.DB,
      String(body.email || ''),
      String(body.password || '')
    );
    c.header('Cache-Control', 'no-store');
    return c.json(createSuccessResponse(result));
  } catch (err: any) {
    c.header('Cache-Control', 'no-store');
    if (isTransientD1ConnectionError(err)) {
      return c.json(
        createErrorResponse(
          'DATABASE_TEMPORARILY_UNAVAILABLE',
          'Kết nối cơ sở dữ liệu tạm thời gián đoạn, vui lòng thử đăng nhập lại.'
        ),
        503
      );
    }
    return c.json(createErrorResponse(StandardErrorCodes.UNAUTHORIZED, err.message), 401);
  }
});

app.get('/api/v1/auth/me', (c) => {
  c.header('Cache-Control', 'no-store');
  const claims = c.get('staffClaims');
  if (!claims) {
    return c.json(
      createErrorResponse(StandardErrorCodes.UNAUTHORIZED, 'No authenticated staff session in context.'),
      401
    );
  }
  return c.json(createSuccessResponse(claims));
});

app.get('/api/v1/auth/app-shell', (c) => {
  c.header('Cache-Control', 'no-store, private');
  const claims = c.get('staffClaims');
  if (!claims) {
    return c.json(
      createErrorResponse(StandardErrorCodes.UNAUTHORIZED, 'No authenticated staff session in context.'),
      401
    );
  }
  if (!isKnownStaffRole(claims.role)) {
    return c.json(
      createErrorResponse(StandardErrorCodes.FORBIDDEN, 'ROLE_ACCESS_DENIED: Unrecognized staff role.'),
      403
    );
  }
  const ownerSetupEnabled = c.env?.OMIHUB_ENABLE_OWNER_SETUP?.trim().toLowerCase() === 'true';
  const monthlyArchiveEnabled = c.env?.OMIHUB_ENABLE_MONTHLY_ARCHIVE?.trim().toLowerCase() === 'true';
  return c.json(
    createSuccessResponse(
      buildAuthenticatedAppShell(claims, {
        ownerSetupEnabled,
        monthlyArchiveEnabled,
      })
    )
  );
});

app.get('/api/v1/staff', async (c) => {
  try {
    const validatedEnv = validateCloudflareEnv(c.env);
    enforceStaffRbac(c, { allowedRoles: ['ADMIN'] });
    const staffAuth = getStaffAuthService(c);
    const users = await staffAuth.listStaffUsers(validatedEnv.DB);
    return c.json(createSuccessResponse(users));
  } catch (err: any) {
    if (isForbiddenError(err)) {
      return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
    }
    return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, err.message), 500);
  }
});

app.post('/api/v1/staff', async (c) => {
  try {
    const validatedEnv = validateCloudflareEnv(c.env);
    enforceStaffRbac(c, { allowedRoles: ['ADMIN'] });
    const claims = c.get('staffClaims');
    const body = await c.req.json();
    const staffAuth = getStaffAuthService(c);

    const created = await staffAuth.createStaffUser(validatedEnv.DB, {
      email: String(body.email || ''),
      password: String(body.password || ''),
      fullName: String(body.fullName || body.full_name || ''),
      role: (body.role || 'OPERATOR') as StaffRole,
      allowedShopIds: Array.isArray(body.allowedShopIds)
        ? body.allowedShopIds.map((s: unknown) => String(s))
        : [],
      operatorId: claims?.sub || 'admin_operator',
    });

    return c.json(createSuccessResponse(created.user));
  } catch (err: any) {
    if (isForbiddenError(err)) {
      return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
    }
    return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, err.message), 400);
  }
});

app.put('/api/v1/staff/:userId/permissions', async (c) => {
  try {
    const validatedEnv = validateCloudflareEnv(c.env);
    enforceStaffRbac(c, { allowedRoles: ['ADMIN'] });
    const claims = c.get('staffClaims');
    const targetUserId = c.req.param('userId');
    const body = await c.req.json();
    const staffAuth = getStaffAuthService(c);

    await staffAuth.updateStaffPermissions(validatedEnv.DB, {
      targetUserId,
      role: body.role as StaffRole | undefined,
      allowedShopIds: Array.isArray(body.allowedShopIds)
        ? body.allowedShopIds.map((s: unknown) => String(s))
        : undefined,
      status: body.status as 'ACTIVE' | 'LOCKED' | undefined,
      operatorId: claims?.sub || 'admin_operator',
    });

    return c.json(createSuccessResponse({ updated: true, userId: targetUserId }));
  } catch (err: any) {
    if (isForbiddenError(err)) {
      return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
    }
    return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, err.message), 400);
  }
});

// 1C. Owner Initial Setup, Session Revocation, Legacy Staff Purge & Monthly 60-Day Archive Routes (R39)
// Feature isolation gates live at the top of app.use('/api/v1/*') so disabled routes fail closed (404)
// before any auth DB lookup (verifyActiveSession).
registerOwnerAccessRoutes(app, {
  getStaffAuthService,
  enforceRbac: (c, options) => enforceStaffRbac(c, options),
  isForbiddenError,
});
registerMonthlyArchiveRoutes(app, {
  enforceRbac: (c, options) => enforceStaffRbac(c, options),
  isForbiddenError,
});

// 2. Dashboard KPIs (Edge-Cached)
app.get('/api/v1/dashboard/stats', async (c) => {
  try {
    const validatedEnv = validateCloudflareEnv(c.env);
    const shopId = c.req.query('shop_id');
    enforceStaffRbac(c, { shopId });
    const cacheStorage = typeof caches !== 'undefined' ? caches.default : undefined;
    const stats = await analyticsService.getDashboardStats(validatedEnv.DB, cacheStorage, shopId);
    return c.json(createSuccessResponse(stats, undefined, stats.isEdgeCached));
  } catch (err: any) {
    if (isForbiddenError(err)) {
      return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
    }
    return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, err.message), 500);
  }
});

// 3. Shop Management, OAuth & Single-Flight Token Rotation
// Owner-facing public read-only preview: never return shop IDs, credentials, grants,
// tokens, expiry, order data, customer information or any permission to mutate.
app.get('/api/v1/public/shop-preview', async (c) => {
  try {
    const { DB } = validateCloudflareEnv(c.env);
    const result = await DB.prepare(
      'SELECT channel, shop_name FROM shops ORDER BY created_at DESC LIMIT 100'
    ).all<{ channel: string; shop_name: string }>();
    const shops = (result.results || []).map((shop, index) => {
      const rawName = String(shop.shop_name || '').trim();
      const displayName = (rawName || `Gian hàng ${index + 1}`)
        .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email ẩn]')
        .replace(/\b\d{9,11}\b/g, (number) => `****${number.slice(-4)}`)
        .slice(0, 80);
      const channel = ['shopee', 'tiktok', 'lazada'].includes(shop.channel)
        ? shop.channel : 'other';
      return { displayName, channel };
    });
    c.header('Cache-Control', 'no-store');
    return c.json(createSuccessResponse({ count: shops.length, shops, mode: 'AUTHENTICATED' }));
  } catch {
    return c.json(createErrorResponse(
      StandardErrorCodes.INTERNAL_ERROR,
      'PUBLIC_SHOP_PREVIEW_UNAVAILABLE'
    ), 503);
  }
});

app.get('/api/v1/shops', async (c) => {
  try {
    const validatedEnv = validateCloudflareEnv(c.env);
    const credService = getCredentialsService(c);
    const appsService = getMarketplaceAppsService(c);
    const shops = await credService.listMaskedShops(validatedEnv.DB);

    const claims = c.get('staffClaims');
    let filteredShops = shops;
    if (claims && claims.role !== 'ADMIN' && !claims.allowedShopIds.includes('*')) {
      const allowedSet = new Set(claims.allowedShopIds);
      filteredShops = shops.filter((s) => allowedSet.has(s.shop_id));
    }

    const enrichedShops = await Promise.all(filteredShops.map(async (s) => {
      const appGrants = await appsService.getShopAppAuthorizations(validatedEnv.DB, s.id);
      return {
        ...s,
        apps: appGrants,
      };
    }));

    return c.json(createSuccessResponse(enrichedShops));
  } catch (err: any) {
    return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, err.message), 500);
  }
});

app.get('/api/v1/apps', async (c) => {
  try {
    const validatedEnv = validateCloudflareEnv(c.env);
    enforceStaffRbac(c, { allowedRoles: ['ADMIN'] });
    const appsService = getMarketplaceAppsService(c);
    const channel = c.req.query('channel');
    const apps = await appsService.listMaskedApps(validatedEnv.DB, channel);
    return c.json(createSuccessResponse(apps));
  } catch (err: any) {
    if (isForbiddenError(err)) {
      return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
    }
    return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, err.message), 500);
  }
});

app.post('/api/v1/apps', async (c) => {
  try {
    const validatedEnv = validateCloudflareEnv(c.env);
    enforceStaffRbac(c, { allowedRoles: ['ADMIN'] });
    const appsService = getMarketplaceAppsService(c);
    const body = await c.req.json();
    const appId = await appsService.registerApp(validatedEnv.DB, {
      channel: String(body.channel || 'shopee'),
      appCategory: (String(body.appCategory || body.app_category || 'inhouse')) as AppCategory,
      partnerId: String(body.partnerId || body.partner_id || ''),
      partnerKey: String(body.partnerKey || body.partner_key || ''),
      appName: body.appName || body.app_name,
      redirectUri: body.redirectUri || body.redirect_uri,
      environment: body.environment || 'live',
    });
    return c.json(createSuccessResponse({ registered: true, appId }));
  } catch (err: any) {
    if (isForbiddenError(err)) {
      return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
    }
    return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, err.message), 400);
  }
});

app.post('/api/v1/shops', async (c) => {
  try {
    const validatedEnv = validateCloudflareEnv(c.env);
    enforceStaffRbac(c, { allowedRoles: ['ADMIN'] });
    const credService = getCredentialsService(c);
    const body = await c.req.json();

    if (!body.channel || typeof body.channel !== 'string') {
      return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'INVALID_CHANNEL: channel is required.'), 400);
    }
    if (!body.shop_id || typeof body.shop_id !== 'string' || body.shop_id.trim().length === 0) {
      return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'INVALID_SHOP_ID: shop_id is required.'), 400);
    }
    body.shop_id = body.shop_id.trim();
    if (body.partner_id && String(body.shop_id).trim() === String(body.partner_id).trim()) {
      return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'INVALID_SHOP_ID: Partner ID cannot be used as Shop ID. Shop ID must be a vendor shop identifier.'), 400);
    }
    const isSyntheticShopId =
      /^shop_\d{13,}$/i.test(body.shop_id) ||
      /^\d{13,14}$/.test(body.shop_id) ||
      (String(body.channel).trim().toLowerCase() !== 'tiktok' && /^\d{13,}$/.test(body.shop_id));
    if (isSyntheticShopId) {
      return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'INVALID_SHOP_ID: Synthetic or timestamp-based Shop ID is not permitted.'), 400);
    }

    if (!body.id && body.channel && body.shop_id) {
      body.id = 'shop_' + body.channel + '_' + body.shop_id;
    }

    body.shop_name = (body.shop_name && typeof body.shop_name === 'string' && body.shop_name.trim().length > 0)
      ? body.shop_name.trim()
      : ('@' + body.shop_id);

    // Prevent masked/placeholder keys from overwriting or being saved as raw ciphertext
    if (body.partner_key && isMaskedOrPlaceholderKey(body.partner_key)) {
      const existing = await validatedEnv.DB.prepare('SELECT partner_key FROM shops WHERE channel = ? AND shop_id = ?')
        .bind(body.channel, body.shop_id)
        .first();
      if (!existing) {
        return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'INVALID_PARTNER_KEY: Cannot create new shop with masked or placeholder partner_key.'), 400);
      }
      delete body.partner_key;
    }
    if (body.chat_app_secret && isMaskedOrPlaceholderKey(body.chat_app_secret)) {
      delete body.chat_app_secret;
    }
    if (body.ads_partner_key && isMaskedOrPlaceholderKey(body.ads_partner_key)) {
      delete body.ads_partner_key;
    }

    await credService.upsertShop(validatedEnv.DB, body);
    return c.json(createSuccessResponse({ saved: true, shopId: body.shop_id, channel: body.channel }));
  } catch (err: any) {
    if (isForbiddenError(err)) {
      return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
    }
    if (err?.message?.startsWith('PERSISTENCE_READBACK_FAILED') || err?.message?.startsWith('D1_WRITE_FAILED')) {
      return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, err.message), 500);
    }
    return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, err.message), 400);
  }
});

app.delete('/api/v1/shops/:id', async (c) => {
  try {
    const validatedEnv = validateCloudflareEnv(c.env);
    enforceStaffRbac(c, { allowedRoles: ['ADMIN'] });
    const id = c.req.param('id');
    const credService = getCredentialsService(c);
    const deleted = await credService.deleteShop(validatedEnv.DB, id);
    return c.json(createSuccessResponse({ deleted, id }));
  } catch (err: any) {
    if (isForbiddenError(err)) {
      return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
    }
    return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, err.message), 400);
  }
});

app.get('/api/v1/shops/:id/apps', async (c) => {
  try {
    const validatedEnv = validateCloudflareEnv(c.env);
    enforceStaffRbac(c, { allowedRoles: ['ADMIN', 'OPERATOR', 'VIEWER'] });
    const id = c.req.param('id');
    const appsService = getMarketplaceAppsService(c);
    const auths = await appsService.getShopAppAuthorizations(validatedEnv.DB, id);
    return c.json(createSuccessResponse(auths));
  } catch (err: any) {
    if (isForbiddenError(err)) {
      return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
    }
    return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, err.message), 400);
  }
});

// 4. OAuth Initiation & Callbacks (Two-field Onboarding & Multi-App Support - F46 & F47)
app.post('/api/v1/auth/oauth-initiate/:channel', async (c) => {
  try {
    const validatedEnv = validateCloudflareEnv(c.env);
    const channel = c.req.param('channel').toLowerCase();
    enforceStaffRbac(c, { allowedRoles: ['ADMIN'] });

    const body = await c.req.json().catch(() => ({}));
    const partnerId = String(body.partner_id || body.partnerId || '').trim();
    const partnerKey = String(body.partner_key || body.partnerKey || '').trim();
    const appCategory = (String(body.app_category || body.appCategory || 'inhouse').toLowerCase()) as AppCategory;
    const shopId = String(body.shop_id || body.shopId || '').trim() || null;
    const redirectUrl = String(body.redirect_url || body.redirectUrl || '').trim() || null;

    if (!partnerId || !/^\d+$/.test(partnerId)) {
      return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'Missing or invalid required parameter: partnerId (must be numeric digits).'), 400);
    }

    const appsService = getMarketplaceAppsService(c);
    await appsService.ensureAppTables(validatedEnv.DB);

    let resolvedPartnerKey = partnerKey;

    if (partnerKey && partnerKey.length >= 16) {
      await appsService.registerApp(validatedEnv.DB, {
        channel,
        appCategory,
        partnerId,
        partnerKey,
        redirectUri: redirectUrl || undefined,
      });
    } else {
      const existingApp = await appsService.getDecryptedAppByPartnerId(validatedEnv.DB, channel, partnerId);
      if (existingApp) {
        resolvedPartnerKey = existingApp.partnerKey;
      } else if (shopId) {
        const credService = getCredentialsService(c);
        const decryptedShop = await credService.getDecryptedShop(validatedEnv.DB, channel, shopId);
        if (decryptedShop && decryptedShop.credentials.partnerKey) {
          resolvedPartnerKey = decryptedShop.credentials.partnerKey;
        }
      }
      if (!resolvedPartnerKey) {
        const fallbackShop = await validatedEnv.DB.prepare(
          'SELECT partner_key FROM shops WHERE channel = ? AND partner_id = ? AND partner_key IS NOT NULL LIMIT 1'
        ).bind(channel, partnerId).first<{ partner_key: string }>();
        if (fallbackShop && fallbackShop.partner_key) {
          try {
            resolvedPartnerKey = await decryptSecret(fallbackShop.partner_key, resolveMasterKey(validatedEnv), resolveHistoricalKeys(validatedEnv));
          } catch {}
        }
      }
    }

    if (!resolvedPartnerKey) {
      return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'Partner Key is required for this Partner ID to initiate authorization.'), 400);
    }

    const connector = registry.resolve(channel);
    if (!connector.buildAuthorizationUrl) {
      return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, `Channel ${channel} does not support OAuth URL.`), 400);
    }

    const stateNonce = crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, '');
    const now = Date.now();
    const expiresAt = now + 15 * 60 * 1000;
    const staffClaims = c.get('staffClaims');
    const operatorId = staffClaims?.userId || 'admin';

    await validatedEnv.DB.prepare(`
      INSERT INTO oauth_sessions (state_nonce, channel, shop_id, partner_id, operator_id, status, redirect_url, created_at, expires_at)
      VALUES (?, ?, ?, ?, ?, 'PENDING', ?, ?, ?);
    `).bind(
      stateNonce,
      channel,
      shopId,
      partnerId,
      operatorId,
      redirectUrl,
      now,
      expiresAt
    ).run();

    const appId = `${channel}_${appCategory}_${partnerId}`;
    const credentials = {
      channelId: channel,
      shopId: shopId || 'pending',
      partnerId,
      partnerKey: resolvedPartnerKey,
      redirectUrl: redirectUrl || undefined,
      environment: 'live' as const,
    };

    const authUrl = await connector.buildAuthorizationUrl(credentials, stateNonce);

    setCookie(c, 'shv_oauth_session', stateNonce, {
      path: '/',
      httpOnly: true,
      secure: true,
      sameSite: 'Lax',
      maxAge: 900,
    });

    return c.json(createSuccessResponse({
      channel,
      shopId,
      appId,
      appCategory,
      partnerId,
      authUrl,
      state: stateNonce,
      expiresAtEpochMs: expiresAt,
    }));
  } catch (err: any) {
    if (isForbiddenError(err)) {
      return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
    }
    return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, err.message), 400);
  }
});

app.get('/api/v1/auth/oauth-url/:channel', async (c) => {
  try {
    const validatedEnv = validateCloudflareEnv(c.env);
    const channel = c.req.param('channel').toLowerCase();
    const shopId = (c.req.query('shop_id') || '').trim() || null;
    const queryPartnerId = (c.req.query('partner_id') || '').trim();
    const appCategory = ((c.req.query('app_category') || 'inhouse').toLowerCase()) as AppCategory;

    if (!shopId && !queryPartnerId) {
      return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'Missing required query parameter: shop_id or partner_id.'), 400);
    }
    enforceStaffRbac(c, { shopId: shopId || undefined, allowedRoles: ['ADMIN'] });

    const credService = getCredentialsService(c);
    const appsService = getMarketplaceAppsService(c);
    await appsService.ensureAppTables(validatedEnv.DB);

    let partnerId = queryPartnerId;
    let partnerKey = '';
    let redirectUrl: string | undefined;

    if (queryPartnerId) {
      const app = await appsService.getDecryptedAppByPartnerId(validatedEnv.DB, channel, queryPartnerId);
      if (app) {
        partnerKey = app.partnerKey;
        redirectUrl = app.redirectUri || undefined;
      }
    }

    if (!partnerKey && shopId) {
      const decrypted = await credService.getDecryptedShop(validatedEnv.DB, channel, shopId);
      if (decrypted && decrypted.credentials.partnerKey && decrypted.credentials.partnerId) {
        partnerId = decrypted.credentials.partnerId;
        partnerKey = decrypted.credentials.partnerKey;
        redirectUrl = decrypted.credentials.redirectUrl;
      }
    }

    if (!partnerId || !partnerKey) {
      return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, `Partner ID or Partner Key not configured for shop ${channel}:${shopId || queryPartnerId}.`), 400);
    }

    const connector = registry.resolve(channel);
    if (!connector.buildAuthorizationUrl) {
      return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, `Channel ${channel} does not support OAuth URL.`), 400);
    }

    // Cryptographically secure random single-use state nonce (64 hex characters)
    const stateNonce = crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, '');
    const now = Date.now();
    const expiresAt = now + 15 * 60 * 1000; // 15-minute TTL

    const staffClaims = c.get('staffClaims');
    const operatorId = staffClaims?.userId || 'admin';

    // Persist pending OAuth session to D1
    await validatedEnv.DB.prepare(`
      INSERT INTO oauth_sessions (state_nonce, channel, shop_id, partner_id, operator_id, status, redirect_url, created_at, expires_at)
      VALUES (?, ?, ?, ?, ?, 'PENDING', ?, ?, ?);
    `).bind(
      stateNonce,
      channel,
      shopId,
      partnerId,
      operatorId,
      redirectUrl || null,
      now,
      expiresAt
    ).run();

    const credentials = {
      channelId: channel,
      shopId: shopId || 'pending',
      partnerId,
      partnerKey,
      redirectUrl,
      environment: 'live' as const,
    };

    const authUrl = await connector.buildAuthorizationUrl(credentials, stateNonce);

    // Cryptographically bind initiating browser to this OAuth session via secure cookie
    setCookie(c, 'shv_oauth_session', stateNonce, {
      path: '/',
      httpOnly: true,
      secure: true,
      sameSite: 'Lax',
      maxAge: 900,
    });

    return c.json(createSuccessResponse({
      channel,
      shopId,
      partnerId,
      authUrl,
      state: stateNonce,
      expiresAtEpochMs: expiresAt
    }));
  } catch (err: any) {
    if (isForbiddenError(err)) {
      return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
    }
    return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, err.message), 400);
  }
});

app.get('/api/v1/auth/callback/:channel', async (c) => {
  const correlationId = crypto.randomUUID().slice(0, 8);
  try {
    const validatedEnv = validateCloudflareEnv(c.env);
    const channel = c.req.param('channel');
    const code = (c.req.query('code') || '').trim();
    const queryState = (c.req.query('state') || '').trim();
    const cookieState = (getCookie(c, 'shv_oauth_session') || '').trim();
    const state = queryState || cookieState;
    const rawShopId = (c.req.query('shop_id') || '').trim();
    const isBrowserRequest = (c.req.header('Accept') || '').includes('text/html');

    if (!code) {
      deleteCookie(c, 'shv_oauth_session', { path: '/' });
      return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'MISSING_OAUTH_CODE'), 400);
    }

    let resolvedState = state;
    // Graceful recovery when marketplace strips state in callback (legacy flow compatibility)
    if (!resolvedState) {
      const now = Date.now();
      const candidate = await validatedEnv.DB.prepare(
        `SELECT * FROM oauth_sessions 
         WHERE channel = ? 
           AND status = 'PENDING' 
           AND expires_at >= ? 
           AND (shop_id = ? OR shop_id IS NULL OR ? = '')
         ORDER BY created_at DESC LIMIT 1`
      ).bind(channel, now, rawShopId, rawShopId).first<{
        state_nonce: string;
        channel: string;
        shop_id: string | null;
        partner_id: string;
        redirect_url: string | null;
        status: string;
        expires_at: number;
      }>();
      if (candidate) {
        resolvedState = candidate.state_nonce;
      }
    }

    if (!resolvedState) {
      deleteCookie(c, 'shv_oauth_session', { path: '/' });
      return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'MISSING_OAUTH_STATE'), 400);
    }

    // Validate state session in D1
    const session = await validatedEnv.DB.prepare(
      'SELECT * FROM oauth_sessions WHERE state_nonce = ? AND channel = ? LIMIT 1'
    ).bind(resolvedState, channel).first<{
      state_nonce: string;
      channel: string;
      shop_id: string | null;
      partner_id: string;
      redirect_url: string | null;
      status: string;
      expires_at: number;
    }>();

    if (!session) {
      return c.json(createErrorResponse(StandardErrorCodes.CHANNEL_AUTH_FAILED, 'INVALID_OAUTH_STATE'), 400);
    }
    if (session.status !== 'PENDING') {
      return c.json(createErrorResponse(StandardErrorCodes.CHANNEL_AUTH_FAILED, 'OAUTH_SESSION_ALREADY_CONSUMED'), 400);
    }
    if (Date.now() > session.expires_at) {
      return c.json(createErrorResponse(StandardErrorCodes.CHANNEL_AUTH_FAILED, 'OAUTH_SESSION_EXPIRED'), 400);
    }

    const targetShopId = session.shop_id || rawShopId;
    if (session.shop_id && rawShopId && rawShopId !== session.shop_id) {
      return c.json(createErrorResponse(StandardErrorCodes.CHANNEL_AUTH_FAILED, 'SHOP_ID_MISMATCH'), 400);
    }
    if (!targetShopId) {
      return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'MISSING_SHOP_ID'), 400);
    }

    const credsService = getCredentialsService(c);
    const appsService = getMarketplaceAppsService(c);
    await appsService.ensureAppTables(validatedEnv.DB);

    // Look up credentials from registered apps first, then fall back to shop credentials
    let appRecord = await appsService.getDecryptedAppByPartnerId(validatedEnv.DB, channel, session.partner_id);
    let resolvedPartnerKey = appRecord?.partnerKey;
    let appCategory: AppCategory = appRecord?.appCategory || 'inhouse';

    if (!resolvedPartnerKey) {
      const shopData = await credsService.getDecryptedShop(validatedEnv.DB, channel, targetShopId);
      if (shopData && shopData.credentials.partnerKey) {
        resolvedPartnerKey = shopData.credentials.partnerKey;
        if (session.partner_id && shopData.credentials.partnerId && session.partner_id !== shopData.credentials.partnerId) {
          return c.json(createErrorResponse(StandardErrorCodes.CHANNEL_AUTH_FAILED, 'PARTNER_ID_MISMATCH'), 400);
        }
      }
      if (!resolvedPartnerKey) {
        const fallbackShop = await validatedEnv.DB.prepare(
          'SELECT partner_key FROM shops WHERE channel = ? AND partner_id = ? AND partner_key IS NOT NULL LIMIT 1'
        ).bind(channel, session.partner_id).first<{ partner_key: string }>();
        if (fallbackShop && fallbackShop.partner_key) {
          try {
            resolvedPartnerKey = await decryptSecret(fallbackShop.partner_key, resolveMasterKey(validatedEnv), resolveHistoricalKeys(validatedEnv));
          } catch {}
        }
      }
    }

    if (!resolvedPartnerKey) {
      return c.json(createErrorResponse(StandardErrorCodes.CHANNEL_AUTH_FAILED, 'APP_CREDENTIAL_MISSING'), 400);
    }

    // Atomically consume session with strict CAS
    const consumeRes = await validatedEnv.DB.prepare(
      `UPDATE oauth_sessions 
       SET status = 'CONSUMED', consumed_at = ? 
       WHERE state_nonce = ? 
         AND channel = ? 
         AND status = 'PENDING' 
         AND expires_at >= ?`
    ).bind(Date.now(), resolvedState, channel, Date.now()).run();

    if ((consumeRes?.meta?.changes ?? 0) !== 1) {
      return c.json(createErrorResponse(StandardErrorCodes.CHANNEL_AUTH_FAILED, 'REPLAY_ATTACK_DETECTED'), 400);
    }

    const appCreds = {
      channelId: channel,
      shopId: targetShopId,
      partnerId: session.partner_id,
      partnerKey: resolvedPartnerKey,
      redirectUrl: session.redirect_url || undefined,
      environment: 'live' as const,
    };

    const tokenManager = getTokenManagerService(c);
    const tokenPair = await tokenManager.completeOAuthCallback(validatedEnv.DB, registry, {
      channel,
      shopId: targetShopId,
      code,
      credentials: appCreds,
      appCategory,
    });

    // Check if canonical shop row exists
    let existingShop = await validatedEnv.DB.prepare(
      'SELECT id, shop_name FROM shops WHERE channel = ? AND shop_id = ? LIMIT 1'
    ).bind(channel, targetShopId).first<{ id: string; shop_name: string }>();

    const shopPk = existingShop?.id || `${channel}_${targetShopId}`;

    // Attach normalized grant to shop_app_authorizations
    const appId = appRecord ? appRecord.appId : `${channel}_${appCategory}_${session.partner_id}`;
    if (!appRecord) {
      try {
        await appsService.registerApp(validatedEnv.DB, {
          channel,
          appCategory,
          partnerId: session.partner_id,
          partnerKey: resolvedPartnerKey,
          appName: `${channel.toUpperCase()} App ${session.partner_id}`,
          redirectUri: session.redirect_url || undefined,
        });
      } catch {
        // Safe fallback if already registered or mock D1
      }
    }
    // Initial save: store tokens with TOKEN_STORED status, verifiedAt is null until signed vendor verification (F61)
    await appsService.saveShopAppAuthorization(validatedEnv.DB, {
      shopPk,
      shopId: targetShopId,
      appId,
      appCategory,
      tokens: tokenPair,
      authStatus: 'TOKEN_STORED',
      verifiedAt: undefined,
    });

    // F61 & F63: Real vendor verification check (read-only get_shop_info or ads balance)
    let verifiedAt: number | null = null;
    let actualShopName: string | null = null;

    try {
      if (channel === 'shopee') {
        const connector = registry.resolve(channel);
        if (appCategory === 'inhouse' && connector.getShopInfo) {
          const checkAuthCtx = {
            tenantId: 'inhouse_default',
            shopId: targetShopId,
            channelId: channel,
            credentials: {
              channelId: channel,
              shopId: targetShopId,
              partnerId: session.partner_id,
              partnerKey: resolvedPartnerKey,
              environment: 'live' as const,
            },
            tokens: tokenPair,
          };
          const shopInfo = await connector.getShopInfo(checkAuthCtx);
          if (shopInfo.shopName) {
            actualShopName = shopInfo.shopName;
            verifiedAt = Date.now();
          }
        } else if (appCategory === 'ads' && connector.getAdsTotalBalance) {
          const checkAuthCtx = {
            tenantId: 'inhouse_default',
            shopId: targetShopId,
            channelId: channel,
            credentials: {
              channelId: channel,
              shopId: targetShopId,
              adsPartnerId: session.partner_id,
              adsPartnerKey: resolvedPartnerKey,
              environment: 'live' as const,
            },
            tokens: tokenPair,
          };
          await connector.getAdsTotalBalance(checkAuthCtx);
          verifiedAt = Date.now();
        } else if (appCategory === 'video' && connector.getShopInfo) {
          const checkAuthCtx = {
            tenantId: 'inhouse_default',
            shopId: targetShopId,
            channelId: channel,
            credentials: {
              channelId: channel,
              shopId: targetShopId,
              partnerId: session.partner_id,
              partnerKey: resolvedPartnerKey,
              environment: 'live' as const,
            },
            tokens: tokenPair,
          };
          const shopInfo = await connector.getShopInfo(checkAuthCtx);
          if (shopInfo.shopName) {
            verifiedAt = Date.now();
          }
        }
      }
    } catch {
      // Vendor check failed; token is stored but auth_status remains TOKEN_STORED, verifiedAt null
    }

    if (verifiedAt) {
      await appsService.saveShopAppAuthorization(validatedEnv.DB, {
        shopPk,
        shopId: targetShopId,
        appId,
        appCategory,
        tokens: tokenPair,
        authStatus: 'VERIFIED',
        verifiedAt,
      });

      if (actualShopName) {
        const updateNameRes = await validatedEnv.DB.prepare(`
          UPDATE shops SET shop_name = ?, updated_at = ? WHERE id = ?;
        `).bind(actualShopName, Date.now(), shopPk).run();
        if (!updateNameRes || !updateNameRes.meta || typeof updateNameRes.meta.changes !== 'number' || updateNameRes.meta.changes < 1) {
          throw new Error(`D1_UPDATE_FAILED: Failed to update shop_name for ${shopPk}`);
        }
        const nameReadback = await validatedEnv.DB.prepare('SELECT shop_name FROM shops WHERE id = ? LIMIT 1')
          .bind(shopPk)
          .first<{ shop_name: string }>();
        if (!nameReadback || nameReadback.shop_name !== actualShopName) {
          throw new Error(`PERSISTENCE_READBACK_FAILED: Verified shop_name readback mismatch for ${shopPk}`);
        }
      }
    }

    // If appCategory === 'ads', also update ads columns in shops for backward compatibility
    if (appCategory === 'ads') {
      const encAdsPartnerKey = await encryptSecret(resolvedPartnerKey, resolveMasterKey(validatedEnv));
      const encAdsAccess = await encryptSecret(tokenPair.accessToken, resolveMasterKey(validatedEnv));
      const encAdsRefresh = await encryptSecret(tokenPair.refreshToken, resolveMasterKey(validatedEnv));
      await validatedEnv.DB.prepare(`
        UPDATE shops
        SET ads_partner_id = ?,
            ads_partner_key = ?,
            ads_access_token = ?,
            ads_refresh_token = ?,
            updated_at = ?
        WHERE channel = ? AND shop_id = ?;
      `).bind(session.partner_id, encAdsPartnerKey, encAdsAccess, encAdsRefresh, Date.now(), channel, targetShopId).run();
    }

    deleteCookie(c, 'shv_oauth_session', { path: '/' });
    if (isBrowserRequest) {
      return c.redirect(`https://shophuyvan-analytics.nghiemchihuy.workers.dev/dashboard.html#shops?auth=success&channel=${encodeURIComponent(channel)}&shop_id=${encodeURIComponent(targetShopId)}&app=${encodeURIComponent(appCategory)}`);
    }

    return c.json(createSuccessResponse({
      authorized: true,
      channel,
      shopId: targetShopId,
      appCategory,
      expireAtEpochMs: tokenPair.expireAtEpochMs,
    }));
  } catch (err: any) {
    deleteCookie(c, 'shv_oauth_session', { path: '/' });
    const rawMsg = String(err?.message || 'UNKNOWN_ERROR');
    let reasonCode = 'TOKEN_EXCHANGE_FAILED';
    if (rawMsg.includes('INVALID_OAUTH_STATE')) reasonCode = 'INVALID_OAUTH_STATE';
    else if (rawMsg.includes('OAUTH_SESSION_ALREADY_CONSUMED')) reasonCode = 'OAUTH_SESSION_ALREADY_CONSUMED';
    else if (rawMsg.includes('OAUTH_SESSION_EXPIRED')) reasonCode = 'OAUTH_SESSION_EXPIRED';
    else if (rawMsg.includes('SHOP_ID_MISMATCH')) reasonCode = 'SHOP_ID_MISMATCH';
    else if (rawMsg.includes('PARTNER_ID_MISMATCH')) reasonCode = 'PARTNER_ID_MISMATCH';
    else if (rawMsg.includes('REDIRECT_URL_MISMATCH')) reasonCode = 'REDIRECT_URL_MISMATCH';
    else if (rawMsg.includes('REPLAY_ATTACK_DETECTED')) reasonCode = 'REPLAY_ATTACK_DETECTED';
    else if (rawMsg.includes('SHOP_NOT_FOUND')) reasonCode = 'SHOP_NOT_FOUND';
    else if (rawMsg.includes('APP_CREDENTIAL_MISSING')) reasonCode = 'APP_CREDENTIAL_MISSING';
    else if (rawMsg.includes('DECRYPT_FAILED') || rawMsg.includes('DECRYPTION_FAILED')) reasonCode = 'DECRYPT_FAILED';
    else if (rawMsg.includes('PERSIST_FAILED') || rawMsg.includes('PERSIST_VERIFICATION_FAILED')) reasonCode = 'PERSIST_FAILED';
    else if (rawMsg.includes('OAUTH_EXCHANGE_UNSUPPORTED')) reasonCode = 'OAUTH_EXCHANGE_UNSUPPORTED';
    else if (rawMsg.includes('invalid_grant') || rawMsg.includes('error_auth') || rawMsg.includes('400') || rawMsg.includes('403')) reasonCode = 'TOKEN_EXCHANGE_REJECTED';

    console.error(JSON.stringify({
      event: 'oauth_api_callback_failed',
      channel: c.req.param('channel'),
      correlationId,
      reasonCode,
      timestamp: new Date().toISOString()
    }));

    if (c.req.header('Accept')?.includes('text/html')) {
      return c.html(`
        <!DOCTYPE html>
        <html>
        <head><meta charset="utf-8"><title>Ủy Quyền Gian Hàng - Thất Bại</title></head>
        <body style="font-family:sans-serif; text-align:center; padding:50px; background:#f8fafc; color:#1e293b;">
          <div style="max-width:500px; margin:0 auto; background:#fff; padding:30px; border-radius:12px; box-shadow:0 4px 6px -1px rgba(0,0,0,0.1); border:1px solid #e2e8f0;">
            <h2 style="color:#ef4444; margin-top:0;">⚠️ Kết Nối Gian Hàng Thất Bại</h2>
            <p style="color:#64748b; font-size:14px;">Không thể hoàn tất ủy quyền OAuth cho kênh <b>${escapeHtml(c.req.param('channel'))}</b>.</p>
            <div style="background:#fef2f2; border:1px solid #fee2e2; border-radius:6px; padding:12px; margin:15px 0; font-family:monospace; font-size:13px; color:#991b1b; text-align:left;">
              <div><b>Mã nguyên nhân:</b> ${escapeHtml(reasonCode)}</div>
              <div style="margin-top:4px; font-size:12px; color:#7f1d1d;"><b>Mã tra cứu:</b> ${escapeHtml(correlationId)}</div>
            </div>
            <a href="https://shophuyvan-analytics.nghiemchihuy.workers.dev/dashboard.html#shops" style="display:inline-block; margin-top:10px; padding:10px 24px; background:#ea580c; color:#fff; text-decoration:none; border-radius:6px; font-weight:bold;">Quay Lại Cấu Hình Gian Hàng</a>
          </div>
        </body>
        </html>
      `, 400);
    }

    return c.json(createErrorResponse(StandardErrorCodes.CHANNEL_AUTH_FAILED, reasonCode), 400);
  }
});

// Browser OAuth Callback Redirect Handler (e.g. https://huyvan-worker-api.nghiemchihuy.workers.dev/channels/shopee/callback)
app.get('/channels/:channel/callback', async (c) => {
  const correlationId = crypto.randomUUID().slice(0, 8);
  const channel = c.req.param('channel');
  const code = (c.req.query('code') || '').trim();
  const queryState = (c.req.query('state') || '').trim();
  const cookieState = (getCookie(c, 'shv_oauth_session') || '').trim();
  let state = queryState || cookieState;
  const rawShopId = (c.req.query('shop_id') || '').trim();

  let reasonCode = 'UNKNOWN_ERROR';

  if (!code) {
    deleteCookie(c, 'shv_oauth_session', { path: '/' });
    reasonCode = 'MISSING_OAUTH_CODE';
    console.error(JSON.stringify({
      event: 'oauth_callback_failed',
      channel,
      correlationId,
      reasonCode,
      timestamp: new Date().toISOString()
    }));
    return c.html(`
      <!DOCTYPE html>
      <html>
      <head><meta charset="utf-8"><title>Ủy Quyền Gian Hàng - Thiếu Thông Tin</title></head>
      <body style="font-family:sans-serif; text-align:center; padding:50px; background:#f8fafc; color:#1e293b;">
        <div style="max-width:500px; margin:0 auto; background:#fff; padding:30px; border-radius:12px; box-shadow:0 4px 6px -1px rgba(0,0,0,0.1); border:1px solid #e2e8f0;">
          <h2 style="color:#ef4444; margin-top:0;">⚠️ Thiếu Thông Tin Xác Thực</h2>
          <p style="color:#64748b; font-size:14px;">Không tìm thấy mã xác thực (code) từ sàn <b>${escapeHtml(channel)}</b>.</p>
          <div style="background:#fef2f2; border:1px solid #fee2e2; border-radius:6px; padding:10px; margin:15px 0; font-family:monospace; font-size:12px; color:#991b1b; text-align:left;">
            <div><b>Mã nguyên nhân:</b> ${escapeHtml(reasonCode)}</div>
            <div><b>Mã tra cứu:</b> ${escapeHtml(correlationId)}</div>
          </div>
          <a href="https://shophuyvan-analytics.nghiemchihuy.workers.dev/dashboard.html#shops" style="display:inline-block; margin-top:15px; padding:10px 24px; background:#ea580c; color:#fff; text-decoration:none; border-radius:6px; font-weight:bold;">Về OmiHub Dashboard</a>
        </div>
      </body>
      </html>
    `, 400);
  }

  try {
    const validatedEnv = validateCloudflareEnv(c.env);

    // Graceful recovery when marketplace (e.g. Shopee) strips state in callback
    if (!state) {
      const now = Date.now();
      const candidate = await validatedEnv.DB.prepare(
        `SELECT * FROM oauth_sessions 
         WHERE channel = ? 
           AND status = 'PENDING' 
           AND expires_at >= ? 
           AND (shop_id = ? OR shop_id IS NULL OR ? = '')
         ORDER BY created_at DESC LIMIT 1`
      ).bind(channel, now, rawShopId, rawShopId).first<{
        state_nonce: string;
        channel: string;
        shop_id: string | null;
        partner_id: string;
        redirect_url: string | null;
        status: string;
        expires_at: number;
      }>();
      if (candidate) {
        state = candidate.state_nonce;
      }
    }

    if (!state) {
      deleteCookie(c, 'shv_oauth_session', { path: '/' });
      reasonCode = 'MISSING_OAUTH_STATE';
      console.error(JSON.stringify({
        event: 'oauth_callback_failed',
        channel,
        correlationId,
        reasonCode,
        timestamp: new Date().toISOString()
      }));
      return c.html(`
        <!DOCTYPE html>
        <html>
        <head><meta charset="utf-8"><title>Ủy Quyền Gian Hàng - Thiếu Thông Tin</title></head>
        <body style="font-family:sans-serif; text-align:center; padding:50px; background:#f8fafc; color:#1e293b;">
          <div style="max-width:500px; margin:0 auto; background:#fff; padding:30px; border-radius:12px; box-shadow:0 4px 6px -1px rgba(0,0,0,0.1); border:1px solid #e2e8f0;">
            <h2 style="color:#ef4444; margin-top:0;">⚠️ Thiếu Thông Tin Xác Thực</h2>
            <p style="color:#64748b; font-size:14px;">Không tìm thấy mã phiên (state) hợp lệ từ sàn <b>${escapeHtml(channel)}</b>.</p>
            <div style="background:#fef2f2; border:1px solid #fee2e2; border-radius:6px; padding:10px; margin:15px 0; font-family:monospace; font-size:12px; color:#991b1b; text-align:left;">
              <div><b>Mã nguyên nhân:</b> ${escapeHtml(reasonCode)}</div>
              <div><b>Mã tra cứu:</b> ${escapeHtml(correlationId)}</div>
            </div>
            <a href="https://shophuyvan-analytics.nghiemchihuy.workers.dev/dashboard.html#shops" style="display:inline-block; margin-top:15px; padding:10px 24px; background:#ea580c; color:#fff; text-decoration:none; border-radius:6px; font-weight:bold;">Về OmiHub Dashboard</a>
          </div>
        </body>
        </html>
      `, 400);
    }

    // Validate single-use state nonce in D1
    const session = await validatedEnv.DB.prepare(
      'SELECT * FROM oauth_sessions WHERE state_nonce = ? AND channel = ? LIMIT 1'
    ).bind(state, channel).first<{
      state_nonce: string;
      channel: string;
      shop_id: string | null;
      partner_id: string;
      redirect_url: string | null;
      status: string;
      expires_at: number;
    }>();

    if (!session) {
      reasonCode = 'INVALID_OAUTH_STATE';
      throw new Error(reasonCode);
    }

    if (session.status !== 'PENDING') {
      reasonCode = 'OAUTH_SESSION_ALREADY_CONSUMED';
      throw new Error(reasonCode);
    }

    if (Date.now() > session.expires_at) {
      reasonCode = 'OAUTH_SESSION_EXPIRED';
      throw new Error(reasonCode);
    }

    let targetShopId = session.shop_id || rawShopId;
    if (session.shop_id && rawShopId && rawShopId !== session.shop_id) {
      reasonCode = 'SHOP_ID_MISMATCH';
      throw new Error(reasonCode);
    }

    if (!targetShopId) {
      reasonCode = 'MISSING_SHOP_ID';
      throw new Error(reasonCode);
    }

    const credsService = getCredentialsService(c);
    const appsService = getMarketplaceAppsService(c);
    await appsService.ensureAppTables(validatedEnv.DB);

    // Look up credentials from registered apps first, then fall back to shop credentials
    let appRecord = await appsService.getDecryptedAppByPartnerId(validatedEnv.DB, channel, session.partner_id);
    let resolvedPartnerKey = appRecord?.partnerKey;
    let appCategory: AppCategory = appRecord?.appCategory || 'inhouse';

    if (!resolvedPartnerKey) {
      const shopData = await credsService.getDecryptedShop(validatedEnv.DB, channel, targetShopId);
      if (shopData && shopData.credentials.partnerKey) {
        resolvedPartnerKey = shopData.credentials.partnerKey;
        if (session.partner_id && shopData.credentials.partnerId && session.partner_id !== shopData.credentials.partnerId) {
          reasonCode = 'PARTNER_ID_MISMATCH';
          throw new Error(reasonCode);
        }
      }
      if (!resolvedPartnerKey) {
        const fallbackShop = await validatedEnv.DB.prepare(
          'SELECT partner_key FROM shops WHERE channel = ? AND partner_id = ? AND partner_key IS NOT NULL LIMIT 1'
        ).bind(channel, session.partner_id).first<{ partner_key: string }>();
        if (fallbackShop && fallbackShop.partner_key) {
          try {
            resolvedPartnerKey = await decryptSecret(fallbackShop.partner_key, resolveMasterKey(validatedEnv), resolveHistoricalKeys(validatedEnv));
          } catch {}
        }
      }
    }

    if (!resolvedPartnerKey) {
      reasonCode = 'APP_CREDENTIAL_MISSING';
      throw new Error(reasonCode);
    }

    // Atomically consume session with strict channel, shop association, and TTL check
    const consumeRes = await validatedEnv.DB.prepare(
      `UPDATE oauth_sessions 
       SET status = 'CONSUMED', consumed_at = ? 
       WHERE state_nonce = ? 
         AND channel = ? 
         AND status = 'PENDING' 
         AND expires_at >= ?`
    ).bind(Date.now(), state, channel, Date.now()).run();

    if ((consumeRes?.meta?.changes ?? 0) !== 1) {
      reasonCode = 'REPLAY_ATTACK_DETECTED';
      throw new Error(reasonCode);
    }

    const appCreds = {
      channelId: channel,
      shopId: targetShopId,
      partnerId: session.partner_id,
      partnerKey: resolvedPartnerKey,
      redirectUrl: session.redirect_url || undefined,
      environment: 'live' as const,
    };

    // Complete token exchange and persistence
    const tokenManager = getTokenManagerService(c);
    const tokenPair = await tokenManager.completeOAuthCallback(validatedEnv.DB, registry, {
      channel,
      shopId: targetShopId,
      code,
      credentials: appCreds,
      appCategory,
    });

    // Check if canonical shop row exists
    let existingShop = await validatedEnv.DB.prepare(
      'SELECT id, shop_name FROM shops WHERE channel = ? AND shop_id = ? LIMIT 1'
    ).bind(channel, targetShopId).first<{ id: string; shop_name: string }>();

    const shopPk = existingShop?.id || `${channel}_${targetShopId}`;

    // Attach normalized grant to shop_app_authorizations
    const appId = appRecord ? appRecord.appId : `${channel}_${appCategory}_${session.partner_id}`;
    if (!appRecord) {
      try {
        await appsService.registerApp(validatedEnv.DB, {
          channel,
          appCategory,
          partnerId: session.partner_id,
          partnerKey: resolvedPartnerKey,
          appName: `${channel.toUpperCase()} App ${session.partner_id}`,
          redirectUri: session.redirect_url || undefined,
        });
      } catch {
        // Safe fallback if already registered or mock D1
      }
    }
    // Initial save: store tokens with TOKEN_STORED status, verifiedAt is null until signed vendor verification (F61)
    await appsService.saveShopAppAuthorization(validatedEnv.DB, {
      shopPk,
      shopId: targetShopId,
      appId,
      appCategory,
      tokens: tokenPair,
      authStatus: 'TOKEN_STORED',
      verifiedAt: undefined,
    });

    // F61 & F63: Real vendor verification check (read-only get_shop_info or ads balance)
    let verifiedAt: number | null = null;
    let actualShopName: string | null = null;

    try {
      if (channel === 'shopee') {
        const connector = registry.resolve(channel);
        if (appCategory === 'inhouse' && connector.getShopInfo) {
          const checkAuthCtx = {
            tenantId: 'inhouse_default',
            shopId: targetShopId,
            channelId: channel,
            credentials: {
              channelId: channel,
              shopId: targetShopId,
              partnerId: session.partner_id,
              partnerKey: resolvedPartnerKey,
              environment: 'live' as const,
            },
            tokens: tokenPair,
          };
          const shopInfo = await connector.getShopInfo(checkAuthCtx);
          if (shopInfo.shopName) {
            actualShopName = shopInfo.shopName;
            verifiedAt = Date.now();
          }
        } else if (appCategory === 'ads' && connector.getAdsTotalBalance) {
          const checkAuthCtx = {
            tenantId: 'inhouse_default',
            shopId: targetShopId,
            channelId: channel,
            credentials: {
              channelId: channel,
              shopId: targetShopId,
              adsPartnerId: session.partner_id,
              adsPartnerKey: resolvedPartnerKey,
              environment: 'live' as const,
            },
            tokens: tokenPair,
          };
          await connector.getAdsTotalBalance(checkAuthCtx);
          verifiedAt = Date.now();
        } else if (appCategory === 'video' && connector.getShopInfo) {
          const checkAuthCtx = {
            tenantId: 'inhouse_default',
            shopId: targetShopId,
            channelId: channel,
            credentials: {
              channelId: channel,
              shopId: targetShopId,
              partnerId: session.partner_id,
              partnerKey: resolvedPartnerKey,
              environment: 'live' as const,
            },
            tokens: tokenPair,
          };
          const shopInfo = await connector.getShopInfo(checkAuthCtx);
          if (shopInfo.shopName) {
            verifiedAt = Date.now();
          }
        }
      }
    } catch {
      // Vendor check failed; token is stored but auth_status remains TOKEN_STORED, verifiedAt null
    }

    if (verifiedAt) {
      await appsService.saveShopAppAuthorization(validatedEnv.DB, {
        shopPk,
        shopId: targetShopId,
        appId,
        appCategory,
        tokens: tokenPair,
        authStatus: 'VERIFIED',
        verifiedAt,
      });

      if (actualShopName) {
        const updateNameRes = await validatedEnv.DB.prepare(`
          UPDATE shops SET shop_name = ?, updated_at = ? WHERE id = ?;
        `).bind(actualShopName, Date.now(), shopPk).run();
        if (!updateNameRes || !updateNameRes.meta || typeof updateNameRes.meta.changes !== 'number' || updateNameRes.meta.changes < 1) {
          throw new Error(`D1_UPDATE_FAILED: Failed to update shop_name for ${shopPk}`);
        }
        const nameReadback = await validatedEnv.DB.prepare('SELECT shop_name FROM shops WHERE id = ? LIMIT 1')
          .bind(shopPk)
          .first<{ shop_name: string }>();
        if (!nameReadback || nameReadback.shop_name !== actualShopName) {
          throw new Error(`PERSISTENCE_READBACK_FAILED: Verified shop_name readback mismatch for ${shopPk}`);
        }
      }
    }

    // If appCategory === 'ads', also update ads columns in shops for backward compatibility
    if (appCategory === 'ads') {
      const encAdsPartnerKey = await encryptSecret(resolvedPartnerKey, resolveMasterKey(validatedEnv));
      const encAdsAccess = await encryptSecret(tokenPair.accessToken, resolveMasterKey(validatedEnv));
      const encAdsRefresh = await encryptSecret(tokenPair.refreshToken, resolveMasterKey(validatedEnv));
      await validatedEnv.DB.prepare(`
        UPDATE shops
        SET ads_partner_id = ?,
            ads_partner_key = ?,
            ads_access_token = ?,
            ads_refresh_token = ?,
            updated_at = ?
        WHERE channel = ? AND shop_id = ?;
      `).bind(session.partner_id, encAdsPartnerKey, encAdsAccess, encAdsRefresh, Date.now(), channel, targetShopId).run();
    }

    // Success redirect
    deleteCookie(c, 'shv_oauth_session', { path: '/' });
    return c.redirect(`https://shophuyvan-analytics.nghiemchihuy.workers.dev/dashboard.html#shops?auth=success&channel=${encodeURIComponent(channel)}&shop_id=${encodeURIComponent(targetShopId)}&app=${encodeURIComponent(appCategory)}`);
  } catch (err: any) {
    deleteCookie(c, 'shv_oauth_session', { path: '/' });
    const rawMsg = String(err?.message || 'UNKNOWN_ERROR');
    if (rawMsg.includes('INVALID_OAUTH_STATE')) reasonCode = 'INVALID_OAUTH_STATE';
    else if (rawMsg.includes('OAUTH_SESSION_ALREADY_CONSUMED')) reasonCode = 'OAUTH_SESSION_ALREADY_CONSUMED';
    else if (rawMsg.includes('OAUTH_SESSION_EXPIRED')) reasonCode = 'OAUTH_SESSION_EXPIRED';
    else if (rawMsg.includes('SHOP_ID_MISMATCH')) reasonCode = 'SHOP_ID_MISMATCH';
    else if (rawMsg.includes('PARTNER_ID_MISMATCH')) reasonCode = 'PARTNER_ID_MISMATCH';
    else if (rawMsg.includes('REDIRECT_URL_MISMATCH')) reasonCode = 'REDIRECT_URL_MISMATCH';
    else if (rawMsg.includes('REPLAY_ATTACK_DETECTED')) reasonCode = 'REPLAY_ATTACK_DETECTED';
    else if (rawMsg.includes('SHOP_NOT_FOUND')) reasonCode = 'SHOP_NOT_FOUND';
    else if (rawMsg.includes('APP_CREDENTIAL_MISSING')) reasonCode = 'APP_CREDENTIAL_MISSING';
    else if (rawMsg.includes('DECRYPT_FAILED') || rawMsg.includes('DECRYPTION_FAILED')) reasonCode = 'DECRYPT_FAILED';
    else if (rawMsg.includes('PERSIST_FAILED') || rawMsg.includes('PERSIST_ZERO_ROWS') || rawMsg.includes('PERSIST_VERIFICATION_FAILED')) reasonCode = 'PERSIST_FAILED';
    else if (rawMsg.includes('OAUTH_EXCHANGE_UNSUPPORTED')) reasonCode = 'OAUTH_EXCHANGE_UNSUPPORTED';
    else if (rawMsg.includes('invalid_grant') || rawMsg.includes('error_auth') || rawMsg.includes('invalid_code') || rawMsg.includes('error_sign') || rawMsg.includes('error_param') || rawMsg.includes('400') || rawMsg.includes('403')) reasonCode = 'TOKEN_EXCHANGE_REJECTED';
    else if (reasonCode === 'UNKNOWN_ERROR') reasonCode = 'TOKEN_EXCHANGE_FAILED';

    // Structured logging WITHOUT secrets, raw OAuth code, raw upstream error text, or shop PII
    console.error(JSON.stringify({
      event: 'oauth_callback_failed',
      channel,
      correlationId,
      reasonCode,
      timestamp: new Date().toISOString()
    }));

    const sanitizedDetail = rawMsg !== reasonCode && rawMsg !== 'UNKNOWN_ERROR'
      ? rawMsg.replace(/https?:\/\/[^\s]+/g, '[URL]').replace(/key=[^\s&]+/g, 'key=[REDACTED]').slice(0, 150)
      : '';

    return c.html(`
      <!DOCTYPE html>
      <html>
      <head><meta charset="utf-8"><title>Ủy Quyền Gian Hàng - Thất Bại</title></head>
      <body style="font-family:sans-serif; text-align:center; padding:50px; background:#f8fafc; color:#1e293b;">
        <div style="max-width:500px; margin:0 auto; background:#fff; padding:30px; border-radius:12px; box-shadow:0 4px 6px -1px rgba(0,0,0,0.1); border:1px solid #e2e8f0;">
          <h2 style="color:#ef4444; margin-top:0;">⚠️ Kết Nối Gian Hàng Thất Bại</h2>
          <p style="color:#64748b; font-size:14px;">Không thể hoàn tất ủy quyền OAuth cho kênh <b>${escapeHtml(channel)}</b>.</p>
          <div style="background:#fef2f2; border:1px solid #fee2e2; border-radius:6px; padding:12px; margin:15px 0; font-family:monospace; font-size:13px; color:#991b1b; text-align:left;">
            <div><b>Mã nguyên nhân:</b> ${escapeHtml(reasonCode)}</div>
            ${sanitizedDetail ? `<div style="margin-top:4px; font-size:12px; color:#b91c1c;"><b>Chi tiết:</b> ${escapeHtml(sanitizedDetail)}</div>` : ''}
            <div style="margin-top:4px; font-size:12px; color:#7f1d1d;"><b>Mã tra cứu:</b> ${escapeHtml(correlationId)}</div>
          </div>
          <p style="color:#94a3b8; font-size:12px;">Gợi ý: Kiểm tra Partner ID, Partner Key trong Cấu Hình Gian Hàng và thử tạo liên kết ủy quyền mới.</p>
          <a href="https://shophuyvan-analytics.nghiemchihuy.workers.dev/dashboard.html#shops" style="display:inline-block; margin-top:15px; padding:10px 24px; background:#ea580c; color:#fff; text-decoration:none; border-radius:6px; font-weight:bold;">Quay Lại Cấu Hình Gian Hàng</a>
        </div>
      </body>
      </html>
    `, 502);
  }
});

app.post('/api/v1/shops/:shopId/refresh-token', async (c) => {
  try {
    const validatedEnv = validateCloudflareEnv(c.env);
    const shopId = c.req.param('shopId');
    enforceStaffRbac(c, { shopId, allowedRoles: ['ADMIN'] });
    const body = await c.req.json().catch(() => ({} as Record<string, unknown>));
    const channel = String(body.channel || c.req.query('channel') || '');
    const appCategory = (body.app_category || body.appCategory || c.req.query('app_category')) as AppCategory | undefined;
    const appId = (body.app_id || body.appId || c.req.query('app_id')) as string | undefined;
    if (!channel) {
      return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'Channel is required for token refresh.'), 400);
    }

    const tokenManager = getTokenManagerService(c);
    const authCtx = await tokenManager.ensureValidShopAuth(validatedEnv.DB, registry, {
      channel,
      shopId,
      appCategory,
      appId,
      forceRefresh: true,
    });

    return c.json(createSuccessResponse({
      refreshed: true,
      channel,
      shopId,
      expireAtEpochMs: authCtx.tokens?.expireAtEpochMs,
    }));
  } catch (err: any) {
    if (isForbiddenError(err)) {
      return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
    }
    return c.json(createErrorResponse(StandardErrorCodes.CHANNEL_AUTH_FAILED, err.message), 400);
  }
});

app.post('/api/v1/shops/:shopId/sync-orders', async (c) => {
  try {
    const validatedEnv = validateCloudflareEnv(c.env);
    const shopId = c.req.param('shopId');
    const body = await c.req.json().catch(() => ({} as Record<string, unknown>));
    const repairCreatedAt = body?.repairCreatedAt === true;
    enforceStaffRbac(c, {
      shopId,
      ...(repairCreatedAt ? { allowedRoles: ['ADMIN', 'OPERATOR'] } : {}),
    });
    let channel = String(body.channel || c.req.query('channel') || '').trim().toLowerCase();
    if (!channel) {
      const row = await validatedEnv.DB.prepare('SELECT channel FROM shops WHERE shop_id = ? OR id = ? LIMIT 1')
        .bind(shopId, shopId)
        .first<{ channel: string }>();
      if (row?.channel) {
        channel = String(row.channel).trim().toLowerCase();
      }
    }
    if (!channel) {
      return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'Channel is required for order sync.'), 400);
    }

    const tokenManager = getTokenManagerService(c);
    const authCtx = await tokenManager.ensureValidShopAuth(validatedEnv.DB, registry, {
      channel,
      shopId,
    });

    const connector = registry.resolve(channel);
    let existingTrackingByOrderSn: Record<string, string> | undefined;
    if (String(channel).toLowerCase() === 'shopee') {
      try {
        const trackRows = await validatedEnv.DB
          .prepare(
            `SELECT order_sn, tracking_number FROM orders
             WHERE shop_id = ? AND channel = 'shopee'
               AND tracking_number IS NOT NULL AND TRIM(tracking_number) != ''
               AND UPPER(TRIM(tracking_number)) NOT LIKE 'OFG%'
             ORDER BY updated_at DESC LIMIT 200`
          )
          .bind(shopId)
          .all();
        const cachedMap: Record<string, string> = {};
        for (const row of trackRows?.results ?? []) {
          const sn = String((row as any)?.order_sn ?? '').trim();
          const trk = sanitizeTrackingNumber((row as any)?.tracking_number, sn);
          if (sn && trk) cachedMap[sn] = trk;
        }
        if (Object.keys(cachedMap).length > 0) {
          existingTrackingByOrderSn = cachedMap;
        }
      } catch (_) {}
    }

    const maxPages = Math.min(5, Math.max(1, typeof body.maxPages === 'number' && Number.isFinite(body.maxPages) ? Math.trunc(body.maxPages) : 1));
    const untilIso = typeof body.untilIso === 'string' && body.untilIso.trim() ? body.untilIso.trim() : undefined;
    const timeRangeField = body.timeRangeField === 'create_time' ? 'create_time' : (body.timeRangeField === 'update_time' ? 'update_time' : undefined);
    let cursor: string | undefined = typeof body.cursor === 'string' && body.cursor.trim() ? body.cursor.trim() : undefined;
    let totalSyncedCount = 0;
    let lastHasMore = false;
    let lastNextCursor: string | undefined = undefined;
    let pagesFetched = 0;

    for (let pageIdx = 0; pageIdx < maxPages; pageIdx++) {
      const page = await connector.fetchOrders(authCtx, {
        sinceIso: typeof body.sinceIso === 'string' ? body.sinceIso : undefined,
        ...(untilIso ? { untilIso } : {}),
        updatedAfterIso: typeof body.updatedAfterIso === 'string' ? body.updatedAfterIso : undefined,
        ...(timeRangeField ? { timeRangeField } : {}),
        pageSize: typeof body.pageSize === 'number' ? body.pageSize : 50,
        ...(cursor ? { cursor } : {}),
        ...(existingTrackingByOrderSn ? { existingTrackingByOrderSn } : {}),
      });
      pagesFetched++;

      for (const order of page.orders) {
        await webhookService.ingestOrderWebhook(validatedEnv.BUCKET, validatedEnv.DB, JSON.stringify(order), {
          orderSn: order.externalOrderId,
          channel,
          shopId,
          status: order.status,
          warehouseStatus: 'CHO_XAC_NHAN',
          totalAmount: order.priceVerified === false ? undefined : order.totalAmount,
          currency: order.currency,
          buyerName: order.buyerName,
          trackingNumber: order.trackingNumber,
          packageNumber: order.packageNumber,
          shippingCarrier: order.shippingCarrier,
          paymentMethod: order.paymentMethod,
          paymentMethodRaw: order.paymentMethodRaw,
          paymentStatus: order.paymentStatus,
          ...(order.shipByDateIso ? { shipByDate: order.shipByDateIso } : {}),
          providerCreatedAt: order.createdAtIso,
          providerEventTimestamp: order.updatedAtIso ?? order.createdAtIso,
          items: order.items.map((it) => ({
            sku: it.externalSku,
            itemName: it.itemName,
            quantity: it.quantity,
            price: it.unitPrice,
            imageUrl: it.imageUrl,
          })),
        }, {
          ...(repairCreatedAt ? { repairAuthoritativeCreatedAt: true } : {}),
        });
        totalSyncedCount++;
      }

      lastHasMore = Boolean(page.hasMore);
      lastNextCursor = page.nextCursor;
      if (!page.hasMore || !page.nextCursor || page.nextCursor === cursor || page.orders.length === 0) {
        break;
      }
      cursor = page.nextCursor;
    }

    if (totalSyncedCount > 0) {
      invalidateOrderReadCache(validatedEnv.DB, shopId);
      analyticsService.invalidateCache(shopId);
      const cacheStorage = typeof caches !== 'undefined' ? (caches as any).default : undefined;
      if (cacheStorage && typeof cacheStorage.delete === 'function') {
        await Promise.all([
          cacheStorage.delete(analyticsService.buildCacheKey('all')).catch(() => false),
          cacheStorage.delete(analyticsService.buildCacheKey(shopId)).catch(() => false),
        ]);
      }
    }

    return c.json(createSuccessResponse({
      syncedCount: totalSyncedCount,
      pagesFetched,
      hasMore: lastHasMore,
      nextCursor: lastNextCursor,
    }));
  } catch (err: any) {
    if (isForbiddenError(err)) {
      return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
    }
    if (err instanceof OrderEventSchemaError) {
      return c.json(createErrorResponse(err.code, err.message), err.httpStatus);
    }
    return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, err.message), 400);
  }
});

// 4. Orders & Fulfillment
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
    const createdFromRaw = c.req.query('created_from') || c.req.query('createdFrom');
    const createdToRaw = c.req.query('created_to') || c.req.query('createdTo');
    const refNowRaw = c.req.query('reference_now_ms') || c.req.query('referenceNowMs');

    const parseOptionalEpoch = (raw: string | undefined, label: string): number | undefined => {
      if (raw === undefined || raw.trim() === '') return undefined;
      const n = Number(raw.trim());
      if (!Number.isFinite(n)) {
        throw new Error(`INVALID_REFERENCE_TIME: ${label} must be a finite epoch millisecond timestamp.`);
      }
      return n;
    };

    const createdFromMs = parseOptionalEpoch(createdFromRaw, 'created_from');
    const createdToMs = parseOptionalEpoch(createdToRaw, 'created_to');
    const referenceNowMs = parseOptionalEpoch(refNowRaw, 'reference_now_ms');

    const rawIncludeTotal = c.req.query('include_total') ?? c.req.query('includeTotal');
    const includeTotal = rawIncludeTotal === 'false' || rawIncludeTotal === '0' ? false : true;
    const rawCursor = c.req.query('cursor');
    const rawEnforcePeriod = (c.req.query('enforce_period') ?? c.req.query('enforcePeriod') ?? '').trim().toLowerCase();
    const enforcePeriodOnSearch = rawEnforcePeriod === '1' || rawEnforcePeriod === 'true';
    const rawNoCache = (c.req.query('no_cache') ?? c.req.query('noCache') ?? '').trim().toLowerCase();
    const noCache = rawNoCache === '1' || rawNoCache === 'true';
    const rawCacheTotalParam =
      c.req.query('cache_total') ??
      c.req.query('cacheTotal') ??
      c.req.query('use_cache') ??
      c.req.query('useCache');
    const rawCacheTotal = (rawCacheTotalParam ?? '').trim().toLowerCase();
    const cacheTotalOptIn = rawCacheTotal === '1' || rawCacheTotal === 'true';
    const countCacheTtlMs = !noCache && cacheTotalOptIn ? 15_000 : 0;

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

    // Validate or server-resolve seller OAuth authorization context (R30-F02 / R31-F02)
    const tokenManager = getTokenManagerService(c);

    // R31-F02 P0 Remediation: Reject any client-provided authContext.
    // Seller credentials must always originate server-side via trusted TokenManager.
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

    // Always ensure server-resolved valid OAuth credentials bound to shopId and channelId
    const authContext = await tokenManager.ensureValidShopAuth(validatedEnv.DB, registry, {
      channel: channelId,
      shopId,
    });

    // Operator ID strictly from verified JWT claims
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
    try {
      body = await c.req.json();
    } catch {
      body = {};
    }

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
  const purgeAnalyticsCaches = async (targetShopId: string): Promise<void> => {
    if (!targetShopId) return;
    invalidateOrderReadCache(c.env?.DB, targetShopId);
    analyticsService.invalidateCache(targetShopId);
    const cacheStorage = typeof caches !== 'undefined' ? (caches as any).default : undefined;
    if (cacheStorage && typeof cacheStorage.delete === 'function') {
      await Promise.all([
        cacheStorage.delete(analyticsService.buildCacheKey('all')).catch(() => false),
        cacheStorage.delete(analyticsService.buildCacheKey(targetShopId)).catch(() => false),
      ]);
    }
  };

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
          createErrorResponse(
            'UNSUPPORTED_CHANNEL',
            'TikTok Shop uses verified_source_map from Seller Center session, never Partner API.'
          ),
          400
        );
      }
      const tokenManager = getTokenManagerService(c);
      const authCtx = await tokenManager.ensureValidShopAuth(validatedEnv.DB, registry, {
        channel,
        shopId,
      });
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
      await purgeAnalyticsCaches(shopId);
    }

    return c.json(createSuccessResponse(result));
  } catch (err: any) {
    if (isForbiddenError(err)) {
      return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
    }
    if (err instanceof OrderTimestampReconcileError) {
      if (err.details?.mutated === true && shopId) {
        await purgeAnalyticsCaches(shopId);
      }
      return c.json(createErrorResponse(err.code, err.message), err.httpStatus);
    }
    return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, err.message), 400);
  }
});

// 4C. Scoped Lazada Order Detail & Items Reconcile / Audited Repair
app.post('/api/v1/orders/reconcile-lazada', async (c) => {
  let shopId = '';
  const purgeAnalyticsCaches = async (targetShopId: string): Promise<void> => {
    if (!targetShopId) return;
    invalidateOrderReadCache(c.env?.DB, targetShopId);
    analyticsService.invalidateCache(targetShopId);
    const cacheStorage = typeof caches !== 'undefined' ? (caches as any).default : undefined;
    if (cacheStorage && typeof cacheStorage.delete === 'function') {
      await Promise.all([
        cacheStorage.delete(analyticsService.buildCacheKey('all')).catch(() => false),
        cacheStorage.delete(analyticsService.buildCacheKey(targetShopId)).catch(() => false),
      ]);
    }
  };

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
    const authCtx = await tokenManager.ensureValidShopAuth(validatedEnv.DB, registry, {
      channel: 'lazada',
      shopId,
    });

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
      await purgeAnalyticsCaches(shopId);
    }

    return c.json(createSuccessResponse(result));
  } catch (err: any) {
    if (isForbiddenError(err)) {
      return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
    }
    if (err instanceof LazadaOrderReconcileError) {
      if (err.details?.mutated === true && shopId) {
        await purgeAnalyticsCaches(shopId);
      }
      return c.json(createErrorResponse(err.code, err.message), err.httpStatus);
    }
    return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, err.message), 400);
  }
});

// 4D. Scoped 3-Channel Order Tracking Number & Payment Method Reconcile / Audited Repair
app.post('/api/v1/orders/reconcile-tracking-payment', async (c) => {
  let shopId = '';
  const purgeAnalyticsCaches = async (targetShopId: string): Promise<void> => {
    if (!targetShopId) return;
    invalidateOrderReadCache(c.env?.DB, targetShopId);
    analyticsService.invalidateCache(targetShopId);
    const cacheStorage = typeof caches !== 'undefined' ? (caches as any).default : undefined;
    if (cacheStorage && typeof cacheStorage.delete === 'function') {
      await Promise.all([
        cacheStorage.delete(analyticsService.buildCacheKey('all')).catch(() => false),
        cacheStorage.delete(analyticsService.buildCacheKey(targetShopId)).catch(() => false),
      ]);
    }
  };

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
        createErrorResponse(
          StandardErrorCodes.BAD_REQUEST,
          `Unsupported channel '${channelRaw}'. Allowed: shopee, lazada, tiktok.`
        ),
        400
      );
    }
    const channel = channelRaw as SupportedReconcileChannel;
    const dryRun = (body as any).dryRun !== false;
    const reason = typeof (body as any).reason === 'string' ? (body as any).reason : undefined;
    const orderSns = Array.isArray((body as any).orderSns) ? (body as any).orderSns : undefined;
    const limit =
      typeof (body as any).limit === 'number' && Number.isFinite((body as any).limit)
        ? (body as any).limit
        : undefined;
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
      authCtx = await tokenManager.ensureValidShopAuth(validatedEnv.DB, registry, {
        channel,
        shopId,
      });
      connector = registry.resolve(channel);
    } else {
      // TikTok uses Seller Center private readmodel / D1 / R2 snapshots (NEVER Partner API / OAuth)
      const shopRow = await validatedEnv.DB
        .prepare('SELECT shop_id, channel FROM shops WHERE shop_id = ? LIMIT 1')
        .bind(shopId)
        .first<{ shop_id: string; channel: string }>();
      if (shopRow && String(shopRow.channel || '').trim().toLowerCase() !== 'tiktok') {
        return c.json(
          createErrorResponse(StandardErrorCodes.FORBIDDEN, `Shop '${shopId}' is not a TikTok shop.`),
          403
        );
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
      sellerCenterOrders: Array.isArray((body as any).sellerCenterOrders)
        ? (body as any).sellerCenterOrders
        : undefined,
      operatorId,
      reason,
      nowMs: Date.now(),
    });

    if (!dryRun && result.repairedCount > 0) {
      await purgeAnalyticsCaches(shopId);
    }

    return c.json(createSuccessResponse(result));
  } catch (err: any) {
    if (isForbiddenError(err)) {
      return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
    }
    if (err instanceof OrderTrackingPaymentReconcileError) {
      if (err.details?.mutated === true && shopId) {
        await purgeAnalyticsCaches(shopId);
      }
      return c.json(createErrorResponse(err.code, err.message), err.httpStatus as any);
    }
    return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, err.message), 400);
  }
});

// 4E. Bounded 3-Channel Order Logistics Timeline Reconcile (Shopee get_tracking_info / Lazada trace / TikTok Seller Center)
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
        createErrorResponse(
          StandardErrorCodes.BAD_REQUEST,
          `Unsupported channel '${channelRaw}'. Allowed: shopee, lazada, tiktok.`
        ),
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
        return c.json(
          createErrorResponse(
            StandardErrorCodes.BAD_REQUEST,
            `lookbackWindowMs must be a positive number <= ${maxLookbackMs}.`
          ),
          400
        );
      }
      lookbackWindowMs = Math.trunc(parsedLookback);
    }
    const limit =
      typeof (body as any).limit === 'number' && Number.isFinite((body as any).limit)
        ? (body as any).limit
        : undefined;
    const hasRawTikTokDetails =
      Array.isArray((body as any).rawSellerCenterLogisticDetails) &&
      (body as any).rawSellerCenterLogisticDetails.length > 0;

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
      authCtx = await tokenManager.ensureValidShopAuth(validatedEnv.DB, registry, {
        channel,
        shopId,
      });
      connector = registry.resolve(channel);
    } else {
      const shopRow = await validatedEnv.DB
        .prepare('SELECT shop_id, channel FROM shops WHERE shop_id = ? LIMIT 1')
        .bind(shopId)
        .first<{ shop_id: string; channel: string }>();
      if (shopRow && String(shopRow.channel || '').trim().toLowerCase() !== 'tiktok') {
        return c.json(
          createErrorResponse(StandardErrorCodes.FORBIDDEN, `Shop '${shopId}' is not a TikTok shop.`),
          403
        );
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

// 4F. Full Logistics Timeline Lookup for Scoped Single Order Detail
app.get('/api/v1/orders/:orderSn/logistics-timeline', async (c) => {
  try {
    const validatedEnv = validateCloudflareEnv(c.env);
    const orderSn = c.req.param('orderSn');
    const shopId = c.req.query('shop_id') || c.req.query('shopId') || undefined;
    const channel = c.req.query('channel') || undefined;
    enforceStaffRbac(c, { shopId });

    const claims = c.get('staffClaims');
    const allowedShopIds =
      claims && claims.role !== 'ADMIN' && !claims.allowedShopIds.includes('*')
        ? claims.allowedShopIds
        : undefined;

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

// 4G. Scoped Order Internal Note Update
app.patch('/api/v1/orders/:orderSn/note', async (c) => {
  try {
    const validatedEnv = validateCloudflareEnv(c.env);
    const orderSn = c.req.param('orderSn');
    let body: any = {};
    try {
      body = await c.req.json();
    } catch {
      body = {};
    }
    const shopId =
      (typeof body?.shopId === 'string' && body.shopId.trim()) ||
      (typeof body?.shop_id === 'string' && body.shop_id.trim()) ||
      c.req.query('shop_id') ||
      c.req.query('shopId') ||
      undefined;
    enforceStaffRbac(c, {
      shopId,
      allowedRoles: ['ADMIN', 'WAREHOUSE_LEAD', 'OPERATOR', 'CSKH'],
    });

    const claims = c.get('staffClaims');
    const allowedShopIds =
      claims && claims.role !== 'ADMIN' && !claims.allowedShopIds.includes('*')
        ? claims.allowedShopIds
        : undefined;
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

// 4H. Returns Management (Failed Delivery vs Return/Refund + Confirm Return Receipt to Inventory)
app.get('/api/v1/returns', async (c) => {
  try {
    const validatedEnv = validateCloudflareEnv(c.env);
    const shopId = c.req.query('shop_id')?.trim() || undefined;
    enforceStaffRbac(c, {
      shopId,
      allowedRoles: ['ADMIN', 'WAREHOUSE_LEAD', 'OPERATOR', 'CSKH'],
    });
    const claims = c.get('staffClaims');
    const allowedShopIds =
      claims && claims.role !== 'ADMIN' && !claims.allowedShopIds.includes('*')
        ? claims.allowedShopIds
        : undefined;
    if (allowedShopIds && allowedShopIds.length === 0) {
      return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Staff has no assigned shops.'), 403);
    }

    const data = await orderReturnsService.listReturns(validatedEnv.DB, {
      allowedShopIds,
      shopId,
      channel: c.req.query('channel') || 'all',
      returnType: c.req.query('return_type') || 'all',
      status: c.req.query('status') || 'all',
      search: c.req.query('search') || '',
      limit: Number(c.req.query('limit') || 50) || 50,
      offset: Number(c.req.query('offset') || 0) || 0,
      autoBackfill: true,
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
    try {
      body = await c.req.json();
    } catch {
      body = {};
    }
    const shopId =
      (typeof body?.shopId === 'string' && body.shopId.trim()) ||
      (typeof body?.shop_id === 'string' && body.shop_id.trim()) ||
      c.req.query('shop_id')?.trim() ||
      undefined;
    enforceStaffRbac(c, {
      shopId,
      allowedRoles: ['ADMIN', 'WAREHOUSE_LEAD', 'OPERATOR', 'CSKH'],
    });
    const claims = c.get('staffClaims');
    const allowedShopIds =
      claims && claims.role !== 'ADMIN' && !claims.allowedShopIds.includes('*')
        ? claims.allowedShopIds
        : undefined;
    if (allowedShopIds && allowedShopIds.length === 0) {
      return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Staff has no assigned shops.'), 403);
    }

    const masterKey = resolveMasterKey(validatedEnv);
    const result = await orderReturnsService.syncLiveReturns(validatedEnv.DB, {
      registry,
      masterEncryptionKey: masterKey,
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

app.post('/api/v1/returns/:id/confirm-receipt', async (c) => {
  try {
    const validatedEnv = validateCloudflareEnv(c.env);
    const returnId = c.req.param('id');
    let body: any = {};
    try {
      body = await c.req.json();
    } catch {
      body = {};
    }
    const shopId =
      (typeof body?.shopId === 'string' && body.shopId.trim()) ||
      (typeof body?.shop_id === 'string' && body.shop_id.trim()) ||
      c.req.query('shop_id')?.trim() ||
      undefined;
    enforceStaffRbac(c, {
      shopId,
      allowedRoles: ['ADMIN', 'WAREHOUSE_LEAD', 'OPERATOR'],
    });
    const claims = c.get('staffClaims');
    const allowedShopIds =
      claims && claims.role !== 'ADMIN' && !claims.allowedShopIds.includes('*')
        ? claims.allowedShopIds
        : undefined;
    if (allowedShopIds && allowedShopIds.length === 0) {
      return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Staff has no assigned shops.'), 403);
    }

    const rawCond = String(body?.condition || 'SELLABLE').trim().toUpperCase();
    if (rawCond !== 'SELLABLE' && rawCond !== 'DAMAGED') {
      return c.json(
        createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'INVALID_CONDITION: Must be SELLABLE or DAMAGED.'),
        400
      );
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

// 5. Thermal Shipping Labels (Batch Print, Print Job History, & R2 PDF Proxy)
app.post('/api/v1/orders/print-labels', async (c) => {
  try {
    const validatedEnv = validateCloudflareEnv(c.env);
    let body: any = {};
    try {
      body = await c.req.json();
    } catch {
      body = {};
    }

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
      claims && claims.role !== 'ADMIN' && !claims.allowedShopIds.includes('*')
        ? claims.allowedShopIds
        : undefined;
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

    return c.json(createSuccessResponse(result));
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
      claims && claims.role !== 'ADMIN' && !claims.allowedShopIds.includes('*')
        ? claims.allowedShopIds
        : undefined;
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
      claims && claims.role !== 'ADMIN' && !claims.allowedShopIds.includes('*')
        ? claims.allowedShopIds
        : undefined;
    if (allowedShopIds && allowedShopIds.length === 0) {
      return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Staff has no assigned shops.'), 403);
    }

    const result = await labelService.getBatchPrintPdf(validatedEnv.DB, validatedEnv.BUCKET, jobCode, {
      allowedShopIds,
    });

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
      claims && claims.role !== 'ADMIN' && !claims.allowedShopIds.includes('*')
        ? claims.allowedShopIds
        : undefined;
    if (allowedShopIds && allowedShopIds.length === 0) {
      return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Staff has no assigned shops.'), 403);
    }

    const dbRowRes = queryShopId
      ? await validatedEnv.DB
          .prepare('SELECT * FROM orders WHERE order_sn = ? AND shop_id = ? LIMIT 1')
          .bind(orderSn, queryShopId)
          .all<any>()
      : await validatedEnv.DB
          .prepare('SELECT * FROM orders WHERE order_sn = ? ORDER BY updated_at DESC LIMIT 2')
          .bind(orderSn)
          .all<any>();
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
        return c.json(
          createErrorResponse(StandardErrorCodes.NOT_FOUND, resolved.error || 'Thermal label PDF not found.'),
          404
        );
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

    // Legacy / direct R2 lookup fallback when unit tests seed only R2 without an orders row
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

// 5A. Warehouse Pick Lists & Carrier Handover Manifests (M5 Slice 4)
app.get('/api/v1/orders/pick-lists', async (c) => {
  try {
    const validatedEnv = validateCloudflareEnv(c.env);
    enforceStaffRbac(c, {
      allowedRoles: ['ADMIN', 'WAREHOUSE_LEAD', 'OPERATOR', 'WAREHOUSE_STAFF', 'PACKER', 'CSKH'],
    });
    const claims = c.get('staffClaims');
    const allowedShopIds =
      claims && claims.role !== 'ADMIN' && !claims.allowedShopIds.includes('*')
        ? claims.allowedShopIds
        : undefined;
    if (allowedShopIds && allowedShopIds.length === 0) {
      return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Staff has no assigned shops.'), 403);
    }

    const res = await manifestService.listPickLists(validatedEnv.DB, validatedEnv.BUCKET, {
      status: c.req.query('status') || undefined,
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

app.post('/api/v1/orders/pick-lists', async (c) => {
  try {
    const validatedEnv = validateCloudflareEnv(c.env);
    let body: any = {};
    try {
      body = await c.req.json();
    } catch {
      body = {};
    }
    const orderSns = Array.isArray(body?.orderSns)
      ? body.orderSns
      : Array.isArray(body?.order_sns)
        ? body.order_sns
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
      claims && claims.role !== 'ADMIN' && !claims.allowedShopIds.includes('*')
        ? claims.allowedShopIds
        : undefined;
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

app.get('/api/v1/orders/pick-lists/:batchCode', async (c) => {
  try {
    const validatedEnv = validateCloudflareEnv(c.env);
    enforceStaffRbac(c, {
      allowedRoles: ['ADMIN', 'WAREHOUSE_LEAD', 'OPERATOR', 'WAREHOUSE_STAFF', 'PACKER', 'CSKH'],
    });
    const claims = c.get('staffClaims');
    const allowedShopIds =
      claims && claims.role !== 'ADMIN' && !claims.allowedShopIds.includes('*')
        ? claims.allowedShopIds
        : undefined;
    if (allowedShopIds && allowedShopIds.length === 0) {
      return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Staff has no assigned shops.'), 403);
    }
    const res = await manifestService.getPickListDetail(
      validatedEnv.DB,
      validatedEnv.BUCKET,
      c.req.param('batchCode'),
      { allowedShopIds }
    );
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
    enforceStaffRbac(c, {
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
    let body: any = {};
    try {
      body = await c.req.json();
    } catch {
      body = {};
    }
    const res = await manifestService.updatePickListStatus(
      validatedEnv.DB,
      validatedEnv.BUCKET,
      c.req.param('batchCode'),
      {
        status: String(body?.status || '').trim().toUpperCase() as any,
        allowedShopIds,
      }
    );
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
    enforceStaffRbac(c, {
      allowedRoles: ['ADMIN', 'WAREHOUSE_LEAD', 'OPERATOR', 'WAREHOUSE_STAFF', 'PACKER', 'CSKH'],
    });
    const claims = c.get('staffClaims');
    const allowedShopIds =
      claims && claims.role !== 'ADMIN' && !claims.allowedShopIds.includes('*')
        ? claims.allowedShopIds
        : undefined;
    if (allowedShopIds && allowedShopIds.length === 0) {
      return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Staff has no assigned shops.'), 403);
    }
    const res = await manifestService.listHandoverManifests(validatedEnv.DB, validatedEnv.BUCKET, {
      carrier: c.req.query('carrier') || undefined,
      status: c.req.query('status') || undefined,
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
    try {
      body = await c.req.json();
    } catch {
      body = {};
    }
    const orderSns = Array.isArray(body?.orderSns)
      ? body.orderSns
      : Array.isArray(body?.order_sns)
        ? body.order_sns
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
    const res = await manifestService.createHandoverManifest(validatedEnv.DB, validatedEnv.BUCKET, {
      carrier: String(body?.carrier || body?.shippingCarrier || '').trim() || 'VAN CHUYEN',
      orderSns,
      driverName: typeof body?.driverName === 'string' ? body.driverName : undefined,
      driverPhone: typeof body?.driverPhone === 'string' ? body.driverPhone : undefined,
      note: typeof body?.note === 'string' ? body.note : undefined,
      shopId,
      allowedShopIds,
      operatorId: claims?.sub || 'operator',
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
    enforceStaffRbac(c, {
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
    let body: any = {};
    try {
      body = await c.req.json();
    } catch {
      body = {};
    }
    const res = await manifestService.updateHandoverStatus(
      validatedEnv.DB,
      validatedEnv.BUCKET,
      c.req.param('manifestCode'),
      {
        status: String(body?.status || '').trim().toUpperCase() as any,
        driverName: typeof body?.driverName === 'string' ? body.driverName : undefined,
        driverPhone: typeof body?.driverPhone === 'string' ? body.driverPhone : undefined,
        allowedShopIds,
      }
    );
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
    enforceStaffRbac(c, {
      allowedRoles: ['ADMIN', 'WAREHOUSE_LEAD', 'OPERATOR', 'WAREHOUSE_STAFF', 'PACKER', 'CSKH'],
    });
    const claims = c.get('staffClaims');
    const allowedShopIds =
      claims && claims.role !== 'ADMIN' && !claims.allowedShopIds.includes('*')
        ? claims.allowedShopIds
        : undefined;
    if (allowedShopIds && allowedShopIds.length === 0) {
      return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, 'FORBIDDEN: Staff has no assigned shops.'), 403);
    }
    const download = c.req.query('download') === '1' || c.req.query('download') === 'true';
    const res = await manifestService.getHandoverPdf(
      validatedEnv.DB,
      validatedEnv.BUCKET,
      c.req.param('manifestCode'),
      { allowedShopIds }
    );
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

// 5B. Packing Proof Video (MediaRecorder upload -> R2 + D1 pack_proof_video_key, authenticated lookup/playback)
// Mounted after the /api/v1/* JWT middleware so every packing route runs behind staff authentication.
app.use('/api/v1/packing/videos', async (c, next) => {
  await next();
  if (c.req.method === 'POST' && c.res.ok && c.env?.DB) {
    const shopId = c.req.query('shop_id')?.trim();
    invalidateOrderReadCache(c.env.DB, shopId || undefined);
  }
});
app.route(
  '/api/v1/packing',
  createPackingRoutes({
    service: packingService,
    enforceRbac: (c, options) => enforceStaffRbac(c, options),
    isForbiddenError,
  })
);

// 5C. Sales & Settlement Analytics (R35 Phase B1)
app.route(
  '/api/v1/analytics',
  createAnalyticsRoutes({
    service: analyticsService,
    financeSyncService,
    getCredentialsService,
    enforceRbac: (c, options) => enforceStaffRbac(c, options),
    isForbiddenError,
  })
);

// 5D. Warehouse Inventory & Stock Movement Ledger (R35 Phase B2)
const inventoryRouter = createInventoryRoutes({
  ledgerService: inventoryLedgerService,
  inventoryService,
  skuMappingService,
  connectorRegistry: registry,
  resolveCatalogAuth: (c, key) => getTokenManagerService(c).ensureValidShopAuth(validateCloudflareEnv(c.env).DB, registry, key),
  enforceRbac: (c, options) => enforceStaffRbac(c, options),
  isForbiddenError,
});
app.route('/api/v1/inventory', inventoryRouter);
app.route('/api/v1/products', inventoryRouter);

// 5E. TikTok Chrome Seller Center Bridge UI Routes (R35 Phase C)
app.route(
  '/api/v1/channels/tiktok/bridge',
  createTikTokBridgeRoutes({
    bridgeService: tiktokBridgeService,
    ingestionService: webhookService,
    analyticsService,
    enforceRbac: (c, options) => enforceStaffRbac(c, options),
    isForbiddenError,
  })
);

// 5F. TikTok Chrome Bridge Internal Collector Routes (HMAC Authenticated)
app.route(
  '/api/internal/tiktok-bridge',
  createTikTokInternalBridgeRoutes({
    bridgeService: tiktokBridgeService,
    ingestionService: webhookService,
    analyticsService,
    orderLogisticsTimelineService,
  })
);

// 6. Webhooks (Shopee, Lazada OMS & Lazada IM Chat Callback 138495, TikTok Shop)
// R31-F01 P0 Remediation: Enforce cryptographic vendor authenticity and server-side seller validation
// BEFORE storing to Cloudflare R2 or persisting mutations in Cloudflare D1.

app.post('/api/webhooks/shopee', async (c) => {
  try {
    const validatedEnv = validateCloudflareEnv(c.env);
    const rawBody = await c.req.text();
    if (!rawBody || !rawBody.trim()) {
      return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'EMPTY_REQUEST_BODY'), 400);
    }

    let parsed: any;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'INVALID_JSON_BODY'), 400);
    }

    const shopId = String(parsed.shop_id || '').trim();
    if (!shopId || shopId.endsWith('_default')) {
      return c.json(
        createErrorResponse(
          StandardErrorCodes.BAD_REQUEST,
          'INVALID_SHOP_ID: Valid configured seller shop_id is required'
        ),
        400
      );
    }

    const authHeader = c.req.header('authorization') || c.req.header('Authorization');
    if (!authHeader) {
      return c.json(
        createErrorResponse(
          StandardErrorCodes.UNAUTHORIZED,
          'MISSING_WEBHOOK_SIGNATURE: Shopee webhook requires Authorization signature header'
        ),
        401
      );
    }

    const credService = getCredentialsService(c);
    const shopData = await credService.getDecryptedShop(validatedEnv.DB, 'shopee', shopId);
    if (!shopData || !shopData.credentials.partnerKey) {
      return c.json(
        createErrorResponse(
          StandardErrorCodes.UNAUTHORIZED,
          `UNAUTHORIZED_SHOP: Shop '${shopId}' is not configured or missing partner key`
        ),
        401
      );
    }

    const shopeeConnector = registry.resolve('shopee') as ShopeeConnector;
    const reqHeaders: Record<string, string> = {
      authorization: authHeader,
      'x-request-url': c.req.url,
    };
    const isValid = await shopeeConnector.verifyWebhookSignature(
      shopData.credentials,
      rawBody,
      reqHeaders,
      c.req.url
    );
    if (!isValid) {
      return c.json(
        createErrorResponse(
          StandardErrorCodes.UNAUTHORIZED,
          'INVALID_WEBHOOK_SIGNATURE: Shopee webhook signature verification failed'
        ),
        401
      );
    }

    const orderSn = parsed.data?.ordersn || parsed.ordersn || parsed.order_sn;
    if (!orderSn) {
      return c.json(createSuccessResponse({ acknowledged: true, testPing: true }));
    }

    const rawShopeeAmount = parsed.data?.total_amount ?? parsed.total_amount;
    const hasShopeeAmount =
      rawShopeeAmount !== undefined &&
      rawShopeeAmount !== null &&
      rawShopeeAmount !== '' &&
      Number.isFinite(Number(rawShopeeAmount));
    const providerCreatedAt =
      parsed.data?.create_time ?? parsed.create_time;
    const providerEventTimestamp =
      parsed.data?.update_time ?? parsed.update_time ?? parsed.timestamp;

    const rawShopeeTracking = parsed.data?.tracking_number ?? parsed.data?.tracking_no;
    const rawShopeePackage =
      parsed.data?.package_number ??
      (isShopeePackageNumber(rawShopeeTracking) ? rawShopeeTracking : undefined);
    const incomingRawStatus =
      typeof parsed.data?.status === 'string' && parsed.data.status.trim()
        ? parsed.data.status.trim()
        : '';
    let resolvedIncomingStatus = incomingRawStatus;
    if (!resolvedIncomingStatus) {
      const existingOrderRow = await validatedEnv.DB
        .prepare("SELECT status FROM orders WHERE shop_id = ? AND channel = 'shopee' AND order_sn = ? LIMIT 1")
        .bind(shopId, String(orderSn))
        .first<{ status?: string }>();
      if (!existingOrderRow || typeof existingOrderRow.status !== 'string' || !existingOrderRow.status.trim()) {
        return c.json(
          createSuccessResponse({
            orderSn: String(orderSn),
            shopId,
            channel: 'shopee',
            skippedUnknownOrder: true,
            action: 'DEFERRED_UNKNOWN_ORDER',
          })
        );
      }
      resolvedIncomingStatus = existingOrderRow.status.trim();
    }

    const hasShopeePaymentHint =
      parsed.data?.payment_method !== undefined ||
      typeof parsed.data?.cod === 'boolean' ||
      parsed.data?.pay_time !== undefined;
    const shopeePayment = hasShopeePaymentHint
      ? normalizeOrderPaymentMetadata({
          paymentMethodRaw: parsed.data?.payment_method,
          codFlag: typeof parsed.data?.cod === 'boolean' ? parsed.data.cod : null,
          payTimeRaw: parsed.data?.pay_time,
          orderStatus: resolvedIncomingStatus,
        })
      : undefined;

    const res = await webhookService.ingestOrderWebhook(
      validatedEnv.BUCKET,
      validatedEnv.DB,
      rawBody,
      {
        orderSn: String(orderSn),
        channel: 'shopee',
        shopId,
        status: resolvedIncomingStatus,
        warehouseStatus: 'CHO_XAC_NHAN',
        totalAmount: hasShopeeAmount ? Number(rawShopeeAmount) : undefined,
        trackingNumber: rawShopeeTracking,
        packageNumber: rawShopeePackage,
        ...(shopeePayment?.paymentMethod ? { paymentMethod: shopeePayment.paymentMethod } : {}),
        ...(shopeePayment?.paymentMethodRaw ? { paymentMethodRaw: shopeePayment.paymentMethodRaw } : {}),
        ...(shopeePayment?.paymentStatus ? { paymentStatus: shopeePayment.paymentStatus } : {}),
        providerCreatedAt,
        providerEventTimestamp,
        providerEventType: parsed.code !== undefined ? String(parsed.code) : parsed.event_type ?? null,
      },
      { skipIfUnchanged: true }
    );

    const shopeePushCode = Number(parsed.code);
    const hasTrackingHint = Boolean(rawShopeeTracking || rawShopeePackage);
    const wasAccepted = !res.skippedStale && res.action !== 'ACK_CONFLICT_SKIPPED';
    const shouldRefreshLogisticsTimeline =
      wasAccepted && (!res.skippedUnchanged || (shopeePushCode === 4 && hasTrackingHint));

    if (shouldRefreshLogisticsTimeline) {
      invalidateOrderReadCache(validatedEnv.DB, shopId);
      const webhookStatus = resolvedIncomingStatus.toUpperCase();
      if (!['CANCELLED', 'CANCELED', 'IN_CANCEL', 'RETURNED', 'REFUNDED'].includes(webhookStatus)) {
        try {
          if (c.executionCtx && typeof c.executionCtx.waitUntil === 'function') {
            if (!res.skippedUnchanged && !res.skippedStale) {
              c.executionCtx.waitUntil(
                financeSyncService
                  .syncSingleShopeeOrderFinance(
                    validatedEnv.DB,
                    shopId,
                    String(orderSn),
                    getCredentialsService({ env: validatedEnv })
                  )
                  .catch(() => null)
              );
            }
            if (webhookStatus !== 'UNPAID') {
              c.executionCtx.waitUntil(
                (async () => {
                  const quotaStatus = await resolveQuotaStatus(validatedEnv);
                  if (!quotaStatus.canExecute('standard')) return;
                  const tokenManager = getTokenManagerService({ env: validatedEnv });
                  const authCtx = await tokenManager.ensureValidShopAuth(validatedEnv.DB, registry, {
                    channel: 'shopee',
                    shopId,
                  });
                  await orderLogisticsTimelineService.reconcileTimelines(validatedEnv.DB, {
                    shopId,
                    channel: 'shopee',
                    connector: shopeeConnector,
                    authContext: authCtx,
                    orderSns: [String(orderSn)],
                    limit: 1,
                    dryRun: false,
                    forceRefresh: true,
                    nowMs: Date.now(),
                  });
                })().catch(() => null)
              );
            }
          }
        } catch {
          // ExecutionContext unavailable in bare app.fetch unit tests; worker runtime runs waitUntil cleanly
        }
      }
    }
    return c.json(createSuccessResponse(res));
  } catch (err: any) {
    if (err instanceof OrderEventSchemaError) {
      return c.json(createErrorResponse(err.code, err.message, { migrationCode: err.code }), err.httpStatus);
    }
    return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, err.message), 400);
  }
});

app.post('/api/webhooks/lazada', async (c) => {
  try {
    const validatedEnv = validateCloudflareEnv(c.env);
    const rawBody = await c.req.text();
    if (!rawBody || !rawBody.trim()) {
      return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'EMPTY_REQUEST_BODY'), 400);
    }

    let parsed: any;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'INVALID_JSON_BODY'), 400);
    }

    const url = new URL(c.req.url);
    const queryParams: Record<string, string> = {};
    url.searchParams.forEach((v, k) => {
      queryParams[k] = v;
    });

    const bodyShopId = String(parsed.seller_id || parsed.shop_id || '').trim();
    const queryShopId = String(queryParams.seller_id || queryParams.shop_id || '').trim();
    if (bodyShopId && queryShopId && bodyShopId !== queryShopId) {
      return c.json(
        createErrorResponse(
          StandardErrorCodes.FORBIDDEN,
          'FORBIDDEN_SHOP_MISMATCH: Query shop_id does not match body seller_id'
        ),
        403
      );
    }

    const shopId = (bodyShopId || queryShopId).trim();
    if (!shopId || shopId.endsWith('_default')) {
      return c.json(
        createErrorResponse(
          StandardErrorCodes.BAD_REQUEST,
          'INVALID_SHOP_ID: Valid configured seller seller_id is required'
        ),
        400
      );
    }

    const signHeader =
      c.req.header('authorization') ||
      c.req.header('Authorization') ||
      c.req.header('sign') ||
      c.req.header('Sign') ||
      queryParams.sign;
    if (!signHeader) {
      return c.json(
        createErrorResponse(
          StandardErrorCodes.UNAUTHORIZED,
          'MISSING_WEBHOOK_SIGNATURE: Lazada webhook requires sign header or query parameter'
        ),
        401
      );
    }

    const credService = getCredentialsService(c);
    const shopData = await credService.getDecryptedShop(validatedEnv.DB, 'lazada', shopId);
    if (!shopData || !shopData.credentials.partnerId || !shopData.credentials.partnerKey) {
      return c.json(
        createErrorResponse(
          StandardErrorCodes.UNAUTHORIZED,
          `UNAUTHORIZED_SHOP: Shop '${shopId}' is not configured or missing Lazada OMS appKey/appSecret`
        ),
        401
      );
    }

    const lazadaConnector = registry.resolve('lazada') as LazadaOmsConnector;
    const reqHeaders: Record<string, string> = {
      authorization: signHeader,
      sign: signHeader,
      'x-request-url': c.req.url,
      'x-webhook-path': url.pathname,
    };
    const isValid = await lazadaConnector.verifyWebhookSignature(
      shopData.credentials,
      rawBody,
      reqHeaders,
      queryParams
    );
    if (!isValid) {
      return c.json(
        createErrorResponse(
          StandardErrorCodes.UNAUTHORIZED,
          'INVALID_WEBHOOK_SIGNATURE: Lazada webhook signature verification failed'
        ),
        401
      );
    }

    // Parse official Lazada Open Platform Push Mechanism event fields (message_type, data.trade_order_id, data.order_status)
    const messageType = parsed.message_type;
    const rawOrderSn =
      parsed.data?.trade_order_id ??
      parsed.data?.order_id ??
      parsed.trade_order_id ??
      parsed.order_id;
    const orderSn =
      rawOrderSn !== undefined && rawOrderSn !== null ? String(rawOrderSn).trim() : '';

    if (!orderSn) {
      const isExplicitTestPing =
        parsed.event_type === 'TEST_PING' ||
        parsed.event_type === 'PING' ||
        parsed.type === 'TEST' ||
        parsed.type === 'PING' ||
        messageType === 'PING' ||
        messageType === 'TEST';
      if (isExplicitTestPing) {
        return c.json(createSuccessResponse({ acknowledged: true, testPing: true }));
      }
      return c.json(
        createErrorResponse(
          StandardErrorCodes.BAD_REQUEST,
          `UNSUPPORTED_LAZADA_WEBHOOK_EVENT: Missing data.trade_order_id / order_id (message_type=${String(messageType ?? 'unknown')})`
        ),
        400
      );
    }

    const rawStatus =
      parsed.data?.order_status ??
      parsed.order_status ??
      parsed.data?.status;
    const normalizedStatus = rawStatus
      ? String(rawStatus).trim().toUpperCase()
      : messageType === 2
      ? 'REVERSE_ORDER'
      : 'UNVERIFIED_STATUS';

    // Status-only Lazada pushes omit price; parse commas safely and never coerce missing price to 0.
    const rawPrice = parsed.data?.price ?? parsed.price ?? parsed.data?.total_amount;
    const parsedPrice = parseLazadaAmount(rawPrice);
    const totalAmount = parsedPrice.present && parsedPrice.value !== null ? parsedPrice.value : undefined;
    const providerCreatedAt =
      parsed.data?.created_at ?? parsed.created_at ?? parsed.data?.create_time ?? parsed.create_time;
    const providerEventTimestamp =
      parsed.data?.status_update_time ??
      parsed.data?.update_time ??
      parsed.update_time ??
      parsed.timestamp ??
      parsed.data?.timestamp;

    const rawLazadaPayMethod = parsed.data?.payment_method ?? parsed.payment_method;
    const lazadaPayment =
      rawLazadaPayMethod !== undefined && rawLazadaPayMethod !== null && String(rawLazadaPayMethod).trim() !== ''
        ? normalizeOrderPaymentMetadata({
            paymentMethodRaw: rawLazadaPayMethod,
            orderStatus: normalizedStatus,
          })
        : undefined;

    const res = await webhookService.ingestOrderWebhook(
      validatedEnv.BUCKET,
      validatedEnv.DB,
      rawBody,
      {
        orderSn,
        channel: 'lazada',
        shopId,
        status: normalizedStatus,
        warehouseStatus: 'CHO_XAC_NHAN',
        totalAmount,
        trackingNumber: parsed.data?.tracking_code || parsed.data?.tracking_number || parsed.tracking_number,
        packageNumber: parsed.data?.package_id || parsed.package_id,
        shippingCarrier: parsed.data?.shipment_provider || parsed.shipping_carrier,
        ...(lazadaPayment?.paymentMethod ? { paymentMethod: lazadaPayment.paymentMethod } : {}),
        ...(lazadaPayment?.paymentMethodRaw ? { paymentMethodRaw: lazadaPayment.paymentMethodRaw } : {}),
        ...(lazadaPayment?.paymentStatus ? { paymentStatus: lazadaPayment.paymentStatus } : {}),
        providerCreatedAt,
        providerEventTimestamp,
        providerEventId: parsed.data?.trade_order_line_id ? String(parsed.data.trade_order_line_id) : null,
        providerEventType: messageType !== undefined ? String(messageType) : parsed.event_type ?? null,
      },
      { skipIfUnchanged: true }
    );

    if (!res.skippedUnchanged && !res.skippedStale && res.action !== 'ACK_CONFLICT_SKIPPED') {
      invalidateOrderReadCache(validatedEnv.DB, shopId);
      const lazadaStatusUpper = normalizedStatus.toUpperCase();
      if (!['UNPAID', 'CANCELLED', 'CANCELED', 'IN_CANCEL', 'RETURNED', 'REFUNDED'].includes(lazadaStatusUpper)) {
        try {
          if (c.executionCtx && typeof c.executionCtx.waitUntil === 'function') {
            c.executionCtx.waitUntil(
              (async () => {
                const quotaStatus = await resolveQuotaStatus(validatedEnv);
                if (!quotaStatus.canExecute('standard')) return;
                const tokenManager = getTokenManagerService({ env: validatedEnv });
                const authCtx = await tokenManager.ensureValidShopAuth(validatedEnv.DB, registry, {
                  channel: 'lazada',
                  shopId,
                });
                await orderLogisticsTimelineService.reconcileTimelines(validatedEnv.DB, {
                  shopId,
                  channel: 'lazada',
                  connector: lazadaConnector,
                  authContext: authCtx,
                  orderSns: [String(orderSn)],
                  limit: 1,
                  dryRun: false,
                  forceRefresh: true,
                  nowMs: Date.now(),
                });
              })().catch(() => null)
            );
          }
        } catch {
          // ExecutionContext unavailable in bare app.fetch unit tests; worker runtime runs waitUntil cleanly
        }
      }
    }
    return c.json(createSuccessResponse(res));
  } catch (err: any) {
    if (err instanceof OrderEventSchemaError) {
      return c.json(createErrorResponse(err.code, err.message, { migrationCode: err.code }), err.httpStatus);
    }
    return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, err.message), 400);
  }
});

app.post('/api/webhooks/tiktok', async (c) => {
  try {
    const validatedEnv = validateCloudflareEnv(c.env);
    const rawBody = await c.req.text();
    if (!rawBody || !rawBody.trim()) {
      return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'EMPTY_REQUEST_BODY'), 400);
    }

    let parsed: any;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'INVALID_JSON_BODY'), 400);
    }

    const shopId = String(parsed.shop_id || parsed.seller_id || '').trim();
    if (!shopId || shopId.endsWith('_default')) {
      return c.json(
        createErrorResponse(
          StandardErrorCodes.BAD_REQUEST,
          'INVALID_SHOP_ID: Valid configured seller shop_id is required'
        ),
        400
      );
    }

    const signHeader =
      c.req.header('authorization') ||
      c.req.header('Authorization') ||
      c.req.header('x-tts-signature') ||
      c.req.header('signature');
    if (!signHeader) {
      return c.json(
        createErrorResponse(
          StandardErrorCodes.UNAUTHORIZED,
          'MISSING_WEBHOOK_SIGNATURE: TikTok webhook requires signature header'
        ),
        401
      );
    }

    const credService = getCredentialsService(c);
    const shopData = await credService.getDecryptedShop(validatedEnv.DB, 'tiktok', shopId);
    if (!shopData || !shopData.credentials.partnerKey) {
      return c.json(
        createErrorResponse(
          StandardErrorCodes.UNAUTHORIZED,
          `UNAUTHORIZED_SHOP: Shop '${shopId}' is not configured or missing app secret`
        ),
        401
      );
    }

    const tiktokConnector = registry.resolve('tiktok') as TikTokConnector;
    const integrationMode = tiktokConnector.getIntegrationMode(shopData.credentials, shopData.shopRecord);
    if (integrationMode !== 'OFFICIAL_PARTNER_API') {
      return c.json(
        createErrorResponse(
          StandardErrorCodes.FORBIDDEN,
          `TIKTOK_OFFICIAL_PARTNER_UNCONFIGURED: Shop '${shopId}' is operating in SELLER_CENTER_CHROME_OR_CSV_BRIDGE mode. Public vendor webhooks are disabled for this shop.`
        ),
        403
      );
    }

    const reqHeaders: Record<string, string> = {
      authorization: signHeader,
      'x-tts-signature': signHeader,
    };
    const isValid = await tiktokConnector.verifyWebhookSignature(
      shopData.credentials,
      rawBody,
      reqHeaders,
      shopData.shopRecord
    );
    if (!isValid) {
      return c.json(
        createErrorResponse(
          StandardErrorCodes.UNAUTHORIZED,
          'INVALID_WEBHOOK_SIGNATURE: TikTok webhook signature verification failed'
        ),
        401
      );
    }

    const rawOrderSn = parsed.data?.order_id || parsed.order_id;
    if (!rawOrderSn) {
      const eventType = parsed.type ?? parsed.event_type;
      if (eventType === 0 || eventType === 'TEST' || eventType === 'PING') {
        return c.json(createSuccessResponse({ acknowledged: true, testPing: true }));
      }
      return c.json(
        createErrorResponse(
          StandardErrorCodes.BAD_REQUEST,
          'INVALID_ORDER_SN: order_id is required for TikTok order event'
        ),
        400
      );
    }

    const rawTtsAmount = parsed.data?.payment?.total_amount ?? parsed.total_amount;
    const hasTtsAmount =
      rawTtsAmount !== undefined &&
      rawTtsAmount !== null &&
      rawTtsAmount !== '' &&
      Number.isFinite(Number(rawTtsAmount));
    const providerCreatedAt =
      parsed.data?.create_time ?? parsed.create_time;
    const providerEventTimestamp =
      parsed.data?.update_time ?? parsed.update_time ?? parsed.timestamp ?? parsed.data?.create_time;

    const res = await webhookService.ingestOrderWebhook(
      validatedEnv.BUCKET,
      validatedEnv.DB,
      rawBody,
      {
        orderSn: String(rawOrderSn),
        channel: 'tiktok',
        shopId,
        status: parsed.data?.order_status || parsed.order_status || 'READY_TO_SHIP',
        warehouseStatus: 'CHO_XAC_NHAN',
        totalAmount: hasTtsAmount ? Number(rawTtsAmount) : undefined,
        trackingNumber: parsed.data?.tracking_number || parsed.tracking_number,
        shippingCarrier: parsed.data?.shipping_provider || parsed.shipping_provider,
        providerCreatedAt,
        providerEventTimestamp,
        providerEventType: parsed.type !== undefined ? String(parsed.type) : parsed.event_type ?? null,
      },
      { skipIfUnchanged: true }
    );

    if (!res.skippedUnchanged && !res.skippedStale) {
      invalidateOrderReadCache(validatedEnv.DB, shopId);
    }
    return c.json(createSuccessResponse(res));
  } catch (err: any) {
    if (err instanceof OrderEventSchemaError) {
      return c.json(createErrorResponse(err.code, err.message, { migrationCode: err.code }), err.httpStatus);
    }
    return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, err.message), 400);
  }
});

app.post('/api/v1/channels/tiktok/import-csv', async (c) => {
  return c.json(
    createErrorResponse(
      'TIKTOK_MANUAL_CSV_RETIRED',
      'Manual TikTok CSV import is permanently retired under Rule 0T; use the Seller Center Local Bridge.'
    ),
    410
  );
});

// Exact Callback URL registered on Lazada Console for App Key 138495 (CHAT FOR SHOPHUYVAN LAZADA)
app.post('/channels/lazada/chat/callback', async (c) => {
  try {
    const validatedEnv = validateCloudflareEnv(c.env);
    const rawBody = await c.req.text();
    const parsed = JSON.parse(rawBody);
    const data = parsed.data ?? parsed;

    await chatService.ingestIncomingMessage(validatedEnv.DB, validatedEnv.BUCKET, {
      shopId: String(data.seller_id || parsed.seller_id || 'lazada_default'),
      channel: 'lazada',
      externalSessionId: String(data.session_id || `lz_sess_${Date.now()}`),
      buyerId: String(data.buyer_id || data.from_user_id || 'lazada_buyer'),
      buyerName: String(data.buyer_name || 'Khách Hàng Lazada'),
      messageId: String(data.message_id || `lz_msg_${Date.now()}`),
      text: String(data.content?.txt || data.txt || data.text || '[Tin nhắn hình ảnh/đơn hàng]'),
      timestampEpochMs: Number(data.send_time || Date.now()),
    });

    return c.json(createSuccessResponse({ received: true }));
  } catch (err: any) {
    return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, err.message), 400);
  }
});

// 7. Omnichannel Chat
app.get('/api/v1/chat/sessions', async (c) => {
  try {
    const validatedEnv = validateCloudflareEnv(c.env);
    const shopId = c.req.query('shop_id');
    enforceStaffRbac(c, { shopId, allowedRoles: ['ADMIN', 'CSKH', 'OPERATOR'] });
    const sessions = await chatService.listSessions(validatedEnv.DB, shopId);
    return c.json(createSuccessResponse(sessions));
  } catch (err: any) {
    if (isForbiddenError(err)) {
      return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
    }
    return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, err.message), 500);
  }
});

// 8. Shopee Ads Optimization
app.get('/api/v1/ads/suggestions', async (c) => {
  try {
    const validatedEnv = validateCloudflareEnv(c.env);
    const shopId = c.req.query('shop_id') || 'shop_giadunghuyvan_01';
    enforceStaffRbac(c, { shopId: c.req.query('shop_id'), allowedRoles: ['ADMIN', 'OPERATOR'] });
    const suggestions = await adsService.generateOptimizationSuggestions(validatedEnv.DB, shopId);
    return c.json(createSuccessResponse(suggestions));
  } catch (err: any) {
    if (isForbiddenError(err)) {
      return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
    }
    return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, err.message), 500);
  }
});

// 9. AI Bots Squad
app.get('/api/v1/ai/bots', (c) => {
  return c.json(createSuccessResponse(botService.listBots()));
});

// 10. POS Checkout
app.post('/api/v1/pos/checkout', async (c) => {
  try {
    const validatedEnv = validateCloudflareEnv(c.env);
    enforceStaffRbac(c, { allowedRoles: ['ADMIN', 'CASHIER', 'OPERATOR'] });
    const body = await c.req.json();
    const receipt = await posService.checkout(validatedEnv.DB, body);
    return c.json(createSuccessResponse(receipt));
  } catch (err: any) {
    if (isForbiddenError(err)) {
      return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
    }
    return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, err.message), 400);
  }
});

// 11. Manual Cron Trigger Endpoint (Admin Inspection / On-Demand Reconciliation)
app.post('/api/v1/ops/reconcile-now', async (c) => {
  try {
    const validatedEnv = validateCloudflareEnv(c.env);
    enforceStaffRbac(c, { allowedRoles: ['ADMIN'] });
    const report = await cronReconciler.runCycle({
      db: validatedEnv.DB,
      bucket: validatedEnv.BUCKET,
      registry,
      masterEncryptionKey: resolveMasterKey(validatedEnv),
      cronExpression: 'manual-trigger',
      quotaEnv: validatedEnv,
      financeSyncService,
      orderLogisticsTimelineService,
      credentialsService: getCredentialsService({ env: validatedEnv }),
    });
    if (report.totalOrdersSynced > 0 || (report.totalTimelinesUpdated ?? 0) > 0) {
      invalidateOrderReadCache(validatedEnv.DB);
    }
    return c.json(createSuccessResponse(report));
  } catch (err: any) {
    if (isForbiddenError(err)) {
      return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
    }
    return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, err.message), 500);
  }
});

// ==============================================================================
// Cloudflare Workers Module Export: HTTP Fetch + Scheduled Cron (`*/10 * * * *`)
// ==============================================================================
export default {
  fetch: app.fetch,
  async scheduled(
    controller: { readonly cron?: string; readonly scheduledTime?: number },
    env: CloudflareEnv,
    ctx: { waitUntil(promise: Promise<unknown>): void }
  ): Promise<void> {
    const cronExpr = controller.cron || '*/10 * * * *';

    // 1. Monthly 60-day closed-orders archive schedule (`0 3 1 * *`) — fail-closed unless explicitly enabled
    if (cronExpr === '0 3 1 * *') {
      if (env?.OMIHUB_ENABLE_MONTHLY_ARCHIVE?.trim().toLowerCase() !== 'true') {
        return;
      }
      const monthlyQuotaStatus = await resolveQuotaStatus(env ?? {});
      const deferral = resolveCronDeferral(monthlyQuotaStatus);
      if (
        deferral.skipAll ||
        (monthlyQuotaStatus.level !== 'UNKNOWN' && deferral.deferred.includes('monthly_archive'))
      ) {
        return;
      }
      const validatedEnv = validateCloudflareEnv(env);
      const nowMs = controller.scheduledTime ?? Date.now();
      const periodKey = getVietnamCurrentMonthKey(nowMs);
      const cutoffMs = resolveVietnamSixtyDayCutoffMs(nowMs);

      const archivePassphrase =
        validatedEnv.OMIHUB_ARCHIVE_PASSPHRASE?.trim() ||
        validatedEnv.OMIHUB_OWNER_RECOVERY_KEY?.trim();

      if (!archivePassphrase) {
        // Record an observable failure in order_archive_batches instead of silent failure or fall-through
        const batchId = `arch_err_${periodKey.replace('-', '')}_${crypto.randomUUID().slice(0, 8)}`;
        const errMsg =
          'ARCHIVE_PASSPHRASE_MISSING: Independent OMIHUB_ARCHIVE_PASSPHRASE or OMIHUB_OWNER_RECOVERY_KEY required for monthly scheduled archive. Master encryption key fallback is strictly forbidden for portable archive recovery.';
        const recordErrorTask = validatedEnv.DB.prepare(
          `INSERT INTO order_archive_batches (
             id, period_key, cutoff_epoch_ms, status, order_count, item_count,
             skipped_pending_count, skipped_complaint_count,
             encryption_mode, last_error, created_at, updated_at
           ) VALUES (?, ?, ?, 'ARCHIVE_FAILED', 0, 0, 0, 0, 'UNENCRYPTED_ERROR', ?, ?, ?)
           ON CONFLICT(period_key) DO UPDATE SET
             status = 'ARCHIVE_FAILED',
             last_error = excluded.last_error,
             updated_at = excluded.updated_at;`
        )
          .bind(batchId, periodKey, cutoffMs, errMsg, nowMs, nowMs)
          .run()
          .catch(() => {});

        ctx.waitUntil(recordErrorTask);
        return;
      }

      const reportsBucket = validatedEnv.REPORTS_BUCKET || validatedEnv.BUCKET;
      const driveConfig = resolveGoogleDriveArchiveConfig(validatedEnv);
      const archiveTask = runMonthlyClosedOrderArchive(validatedEnv.DB, reportsBucket, {
        passphrase: archivePassphrase,
        referenceNowMs: nowMs,
        periodKey,
        driveConfig,
      });
      ctx.waitUntil(archiveTask);
      return;
    }

    const cronQuotaStatus = await resolveQuotaStatus(env ?? {});
    if (!cronQuotaStatus.canExecute('standard')) {
      return;
    }

    const validatedEnv = validateCloudflareEnv(env);

    // 2. Regular 10-minute order & channel reconciliation cycle
    const task = cronReconciler.runCycle({
      db: validatedEnv.DB,
      bucket: validatedEnv.BUCKET,
      registry,
      masterEncryptionKey: resolveMasterKey(validatedEnv),
      cronExpression: cronExpr,
      quotaEnv: validatedEnv,
      financeSyncService,
      orderLogisticsTimelineService,
      credentialsService: getCredentialsService({ env: validatedEnv }),
    }).then((report) => {
      if (report.totalOrdersSynced > 0 || (report.totalTimelinesUpdated ?? 0) > 0) {
        invalidateOrderReadCache(validatedEnv.DB);
      }
      return report;
    });
    ctx.waitUntil(task);
  },
};
