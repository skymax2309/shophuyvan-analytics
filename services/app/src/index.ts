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
import type { CloudflareEnv } from './config/env.schema.ts';
import { validateCloudflareEnv } from './config/env.schema.ts';
import { ConnectorRegistry } from './core/connector-registry.ts';
import { ShopeeConnector } from './modules/channels/shopee/shopee.connector.ts';
import { LazadaOmsConnector } from './modules/channels/lazada/lazada.connector.ts';
import { TikTokConnector } from './modules/channels/tiktok/tiktok.connector.ts';
import {
  ShopCredentialsService,
  isMaskedOrPlaceholderKey,
  type ShopRecord,
} from './modules/auth/shop-credentials.service.ts';
import { TokenManagerService } from './modules/auth/token-manager.service.ts';
import {
  StaffAuthService,
  type StaffJwtClaims,
  type StaffRole,
} from './modules/auth/staff-auth.service.ts';
import { CronReconcilerService } from './modules/ops/cron-reconciler.service.ts';
import { OrderService } from './modules/orders/order.service.ts';
import { ShippingLabelService } from './modules/orders/shipping-label.service.ts';
import { WebhookIngestionService } from './modules/channels/webhook-ingestion.service.ts';
import { InventoryService } from './modules/inventory/inventory.service.ts';
import { SkuMappingService } from './modules/inventory/sku-mapping.service.ts';
import { ChatService } from './modules/chat/chat.service.ts';
import { ShopeeAdsService } from './modules/ads/shopee-ads.service.ts';
import { BotOrchestratorService } from './modules/ai/bot-orchestrator.service.ts';
import { AnalyticsService } from './modules/analytics/analytics.service.ts';
import { PosService } from './modules/pos/pos.service.ts';
import { PackingProofService } from './modules/packing/packing-proof.service.ts';
import {
  createSuccessResponse,
  createErrorResponse,
  StandardErrorCodes,
} from '../../../packages/contracts/api-envelope.contract.ts';

type AppVariables = {
  staffClaims?: StaffJwtClaims;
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
  allowHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'],
  allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
}));

// Initialize Singletons
const registry = new ConnectorRegistry();
registry.register(new ShopeeConnector());
registry.register(new LazadaOmsConnector());
registry.register(new TikTokConnector());

const orderService = new OrderService();
const labelService = new ShippingLabelService();
const webhookService = new WebhookIngestionService();
const skuMappingService = new SkuMappingService();
const inventoryService = new InventoryService(skuMappingService);
const chatService = new ChatService();
const adsService = new ShopeeAdsService();
const botService = new BotOrchestratorService();
const analyticsService = new AnalyticsService();
const posService = new PosService(inventoryService);
const packingService = new PackingProofService();
const cronReconciler = new CronReconcilerService(webhookService);

function resolveMasterKey(env: CloudflareEnv): string {
  const key = env.OMIHUB_MASTER_ENCRYPTION_KEY;
  if (env.ENVIRONMENT === 'production' && (!key || key.length < 32)) {
    throw new Error('PRODUCTION_MASTER_ENCRYPTION_KEY_REQUIRED');
  }
  return key || 'omihub-default-master-encryption-key-32chars!';
}

function escapeHtml(str: string): string {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function getCredentialsService(c: { env: CloudflareEnv }): ShopCredentialsService {
  return new ShopCredentialsService(resolveMasterKey(c.env));
}

function getTokenManagerService(c: { env: CloudflareEnv }): TokenManagerService {
  return new TokenManagerService(resolveMasterKey(c.env));
}

function getStaffAuthService(c: { env: CloudflareEnv }): StaffAuthService {
  const jwtSecret = c.env.OMIHUB_JWT_SECRET;
  if (c.env.ENVIRONMENT === 'production' && (!jwtSecret || jwtSecret.length < 32)) {
    throw new Error('PRODUCTION_JWT_SECRET_REQUIRED');
  }
  return new StaffAuthService(jwtSecret || resolveMasterKey(c.env));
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

  // Public authentication endpoints (login, initial admin bootstrap, OAuth redirect callbacks)
  if (
    path === '/api/v1/auth/login' ||
    path === '/api/v1/auth/bootstrap-admin' ||
    path.startsWith('/api/v1/auth/callback/')
  ) {
    return next();
  }

  const authHeader = c.req.header('Authorization') || c.req.header('authorization') || '';
  const hasBearer = authHeader.toLowerCase().startsWith('bearer ');

  if (!hasBearer) {
    if (c.env?.ENVIRONMENT === 'production' || c.env?.OMIHUB_ENFORCE_AUTH !== 'false') {
      return c.json(
        createErrorResponse(StandardErrorCodes.UNAUTHORIZED, 'MISSING_AUTH_TOKEN: Bearer JWT token is required.'),
        401
      );
    }
    return next();
  }

  const token = authHeader.slice(7).trim();
  if (!token) {
    return c.json(
      createErrorResponse(StandardErrorCodes.UNAUTHORIZED, 'EMPTY_AUTH_TOKEN: Bearer JWT token is empty.'),
      401
    );
  }

  try {
    const staffAuth = getStaffAuthService(c);
    const claims = await staffAuth.verifyJwt(token);
    c.set('staffClaims', claims);
    return next();
  } catch (err: any) {
    return c.json(
      createErrorResponse(StandardErrorCodes.UNAUTHORIZED, err.message || 'Invalid or expired session token.'),
      401
    );
  }
});

// 1. Health Check
app.get('/health', (c) => {
  return c.json(createSuccessResponse({
    status: 'ONLINE',
    version: '1.0.0',
    region: 'APAC',
    channels: registry.listManifests().map((m) => m.channelId),
    cronSchedule: '*/10 * * * *',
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
    return c.json(createSuccessResponse(result));
  } catch (err: any) {
    const msg = err?.message || 'Bootstrap admin failed';
    const status = msg.startsWith('ADMIN_ALREADY_EXISTS') ? 409 : 400;
    return c.json(createErrorResponse(StandardErrorCodes.CONFLICT, msg), status);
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
    return c.json(createSuccessResponse(result));
  } catch (err: any) {
    return c.json(createErrorResponse(StandardErrorCodes.UNAUTHORIZED, err.message), 401);
  }
});

app.get('/api/v1/auth/me', (c) => {
  const claims = c.get('staffClaims');
  if (!claims) {
    return c.json(
      createErrorResponse(StandardErrorCodes.UNAUTHORIZED, 'No authenticated staff session in context.'),
      401
    );
  }
  return c.json(createSuccessResponse(claims));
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
app.get('/api/v1/shops', async (c) => {
  try {
    const validatedEnv = validateCloudflareEnv(c.env);
    const credService = getCredentialsService(c);
    const shops = await credService.listMaskedShops(validatedEnv.DB);

    const claims = c.get('staffClaims');
    if (claims && claims.role !== 'ADMIN' && !claims.allowedShopIds.includes('*')) {
      const allowedSet = new Set(claims.allowedShopIds);
      return c.json(createSuccessResponse(shops.filter((s) => allowedSet.has(s.shop_id))));
    }

    return c.json(createSuccessResponse(shops));
  } catch (err: any) {
    return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, err.message), 500);
  }
});

app.post('/api/v1/shops', async (c) => {
  try {
    const validatedEnv = validateCloudflareEnv(c.env);
    enforceStaffRbac(c, { allowedRoles: ['ADMIN'] });
    const credService = getCredentialsService(c);
    const body = await c.req.json();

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
    return c.json(createSuccessResponse({ saved: true, shopId: body.shop_id }));
  } catch (err: any) {
    if (isForbiddenError(err)) {
      return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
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

app.get('/api/v1/auth/oauth-url/:channel', async (c) => {
  try {
    const validatedEnv = validateCloudflareEnv(c.env);
    const channel = c.req.param('channel');
    const shopId = c.req.query('shop_id') || '';
    enforceStaffRbac(c, { shopId, allowedRoles: ['ADMIN'] });
    const state = c.req.query('state') || `${channel}:${shopId}:${Date.now()}`;

    const credService = getCredentialsService(c);
    let decrypted = await credService.getDecryptedShop(validatedEnv.DB, channel, shopId);
    if (!decrypted) {
      // If shopId is new/unregistered, try to resolve channel default app credentials from existing shop of this channel
      const fallback = await validatedEnv.DB.prepare(
        'SELECT * FROM shops WHERE channel = ? AND partner_key IS NOT NULL LIMIT 1'
      ).bind(channel).first<ShopRecord>();
      if (fallback) {
        decrypted = await credService.getDecryptedShop(validatedEnv.DB, channel, fallback.shop_id);
      }
    }
    if (!decrypted || !decrypted.credentials.partnerKey || !decrypted.credentials.partnerId) {
      return c.json(createErrorResponse(StandardErrorCodes.NOT_FOUND, `Shop credentials for ${channel}:${shopId} not found in D1.`), 404);
    }

    const connector = registry.resolve(channel);
    if (!connector.buildAuthorizationUrl) {
      return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, `Channel ${channel} does not support OAuth URL.`), 400);
    }

    const authUrl = await connector.buildAuthorizationUrl(decrypted.credentials, state);
    return c.json(createSuccessResponse({ channel, shopId, authUrl, state }));
  } catch (err: any) {
    if (isForbiddenError(err)) {
      return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
    }
    return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, err.message), 400);
  }
});

app.get('/api/v1/auth/callback/:channel', async (c) => {
  try {
    const validatedEnv = validateCloudflareEnv(c.env);
    const channel = c.req.param('channel');
    const code = c.req.query('code') || '';
    const state = c.req.query('state') || '';
    const shopId = c.req.query('shop_id') || state.split(':')[1] || '';

    if (!code || !shopId) {
      return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'Missing OAuth code or shop_id.'), 400);
    }

    const tokenManager = getTokenManagerService(c);
    const tokenPair = await tokenManager.completeOAuthCallback(validatedEnv.DB, registry, {
      channel,
      shopId,
      code,
    });

    return c.json(createSuccessResponse({
      authorized: true,
      channel,
      shopId,
      expireAtEpochMs: tokenPair.expireAtEpochMs,
    }));
  } catch (err: any) {
    return c.json(createErrorResponse(StandardErrorCodes.CHANNEL_AUTH_FAILED, err.message), 400);
  }
});

// Browser OAuth Callback Redirect Handler (e.g. https://huyvan-worker-api.nghiemchihuy.workers.dev/channels/shopee/callback)
app.get('/channels/:channel/callback', async (c) => {
  const channel = c.req.param('channel');
  const code = c.req.query('code') || '';
  const state = c.req.query('state') || '';
  const shopId = c.req.query('shop_id') || state.split(':')[1] || '';

  if (!code || !shopId) {
    return c.html(`
      <!DOCTYPE html>
      <html>
      <head><meta charset="utf-8"><title>Ủy Quyền Gian Hàng - Thiếu Mã</title></head>
      <body style="font-family:sans-serif; text-align:center; padding:50px; background:#f8fafc; color:#1e293b;">
        <div style="max-width:500px; margin:0 auto; background:#fff; padding:30px; border-radius:12px; box-shadow:0 4px 6px -1px rgba(0,0,0,0.1); border:1px solid #e2e8f0;">
          <h2 style="color:#ef4444; margin-top:0;">⚠️ Thiếu Mã Xác Thực</h2>
          <p style="color:#64748b; font-size:14px;">Không tìm thấy mã xác thực (code) hoặc Shop ID từ sàn <b>${escapeHtml(channel)}</b>.</p>
          <div style="background:#fef2f2; border:1px solid #fee2e2; border-radius:6px; padding:10px; margin:15px 0; font-family:monospace; font-size:12px; color:#991b1b;">
            Mã lỗi: MISSING_CODE_OR_SHOP_ID
          </div>
          <a href="https://shophuyvan-analytics.nghiemchihuy.workers.dev/dashboard.html#shops" style="display:inline-block; margin-top:15px; padding:10px 24px; background:#ea580c; color:#fff; text-decoration:none; border-radius:6px; font-weight:bold;">Về OmiHub Dashboard</a>
        </div>
      </body>
      </html>
    `, 400);
  }

  try {
    const validatedEnv = validateCloudflareEnv(c.env);
    const tokenManager = getTokenManagerService(c);
    await tokenManager.completeOAuthCallback(validatedEnv.DB, registry, {
      channel,
      shopId,
      code,
    });
  } catch (err: any) {
    const rawMsg = String(err?.message || 'UNKNOWN_ERROR');
    let reasonCode = 'TOKEN_EXCHANGE_FAILED';
    if (rawMsg.includes('SHOP_NOT_FOUND')) reasonCode = 'SHOP_NOT_FOUND';
    else if (rawMsg.includes('APP_CREDENTIAL_MISSING')) reasonCode = 'APP_CREDENTIAL_MISSING';
    else if (rawMsg.includes('DECRYPT_FAILED') || rawMsg.includes('DECRYPTION_FAILED')) reasonCode = 'DECRYPT_FAILED';
    else if (rawMsg.includes('PERSIST_ZERO_ROWS')) reasonCode = 'PERSIST_ZERO_ROWS';
    else if (rawMsg.includes('OAUTH_EXCHANGE_UNSUPPORTED')) reasonCode = 'OAUTH_EXCHANGE_UNSUPPORTED';
    else if (rawMsg.includes('invalid_grant') || rawMsg.includes('error_auth') || rawMsg.includes('400') || rawMsg.includes('403')) reasonCode = 'TOKEN_EXCHANGE_REJECTED';

    // Structured logging WITHOUT secrets or code
    console.error(JSON.stringify({
      event: 'oauth_callback_failed',
      channel,
      shopId,
      reasonCode,
      errorDetail: rawMsg.slice(0, 100),
      timestamp: new Date().toISOString()
    }));

    return c.html(`
      <!DOCTYPE html>
      <html>
      <head><meta charset="utf-8"><title>Ủy Quyền Gian Hàng - Thất Bại</title></head>
      <body style="font-family:sans-serif; text-align:center; padding:50px; background:#f8fafc; color:#1e293b;">
        <div style="max-width:500px; margin:0 auto; background:#fff; padding:30px; border-radius:12px; box-shadow:0 4px 6px -1px rgba(0,0,0,0.1); border:1px solid #e2e8f0;">
          <h2 style="color:#ef4444; margin-top:0;">⚠️ Kết Nối Gian Hàng Thất Bại</h2>
          <p style="color:#64748b; font-size:14px;">Không thể hoàn tất ủy quyền OAuth cho gian hàng <b>${escapeHtml(shopId)}</b> trên kênh <b>${escapeHtml(channel)}</b>.</p>
          <div style="background:#fef2f2; border:1px solid #fee2e2; border-radius:6px; padding:10px; margin:15px 0; font-family:monospace; font-size:12px; color:#991b1b; text-align:left;">
            <div><b>Mã nguyên nhân:</b> ${reasonCode}</div>
            <div style="margin-top:4px; font-size:11px; color:#7f1d1d;">${escapeHtml(rawMsg.slice(0, 120))}</div>
          </div>
          <p style="color:#94a3b8; font-size:12px;">Gợi ý: Kiểm tra Partner ID, Partner Key trong Cấu Hình Gian Hàng và thử tạo liên kết ủy quyền mới.</p>
          <a href="https://shophuyvan-analytics.nghiemchihuy.workers.dev/dashboard.html#shops" style="display:inline-block; margin-top:15px; padding:10px 24px; background:#ea580c; color:#fff; text-decoration:none; border-radius:6px; font-weight:bold;">Quay Lại Cấu Hình Gian Hàng</a>
        </div>
      </body>
      </html>
    `, 502);
  }

  // Redirect to Dashboard with success indicator
  return c.redirect(`https://shophuyvan-analytics.nghiemchihuy.workers.dev/dashboard.html#shops?auth=success&channel=${encodeURIComponent(channel)}&shop_id=${encodeURIComponent(shopId)}`);
});

app.post('/api/v1/shops/:shopId/refresh-token', async (c) => {
  try {
    const validatedEnv = validateCloudflareEnv(c.env);
    const shopId = c.req.param('shopId');
    enforceStaffRbac(c, { shopId, allowedRoles: ['ADMIN'] });
    const body = await c.req.json().catch(() => ({} as Record<string, unknown>));
    const channel = String(body.channel || c.req.query('channel') || '');
    if (!channel) {
      return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'Channel is required for token refresh.'), 400);
    }

    const tokenManager = getTokenManagerService(c);
    const authCtx = await tokenManager.ensureValidShopAuth(validatedEnv.DB, registry, {
      channel,
      shopId,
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
    enforceStaffRbac(c, { shopId });
    const body = await c.req.json().catch(() => ({} as Record<string, unknown>));
    const channel = String(body.channel || c.req.query('channel') || '');
    if (!channel) {
      return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'Channel is required for order sync.'), 400);
    }

    const tokenManager = getTokenManagerService(c);
    const authCtx = await tokenManager.ensureValidShopAuth(validatedEnv.DB, registry, {
      channel,
      shopId,
    });

    const connector = registry.resolve(channel);
    const page = await connector.fetchOrders(authCtx, {
      sinceIso: typeof body.sinceIso === 'string' ? body.sinceIso : undefined,
      pageSize: typeof body.pageSize === 'number' ? body.pageSize : 50,
    });

    for (const order of page.orders) {
      await webhookService.ingestOrderWebhook(validatedEnv.BUCKET, validatedEnv.DB, JSON.stringify(order), {
        orderSn: order.externalOrderId,
        channel,
        shopId,
        status: order.status,
        warehouseStatus: 'CHO_XAC_NHAN',
        totalAmount: order.totalAmount,
        currency: order.currency,
        buyerName: order.buyerName,
        trackingNumber: order.trackingNumber,
        shippingCarrier: order.shippingCarrier,
        items: order.items.map((it) => ({
          sku: it.externalSku,
          itemName: it.itemName,
          quantity: it.quantity,
          price: it.unitPrice,
          imageUrl: it.imageUrl,
        })),
      });
    }

    return c.json(createSuccessResponse({
      syncedCount: page.orders.length,
      hasMore: page.hasMore,
      nextCursor: page.nextCursor,
    }));
  } catch (err: any) {
    if (isForbiddenError(err)) {
      return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
    }
    return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, err.message), 400);
  }
});

// 4. Orders & Fulfillment
app.get('/api/v1/orders', async (c) => {
  try {
    const validatedEnv = validateCloudflareEnv(c.env);
    const shopId = c.req.query('shop_id');
    enforceStaffRbac(c, { shopId });
    const warehouseStatus = c.req.query('warehouse_status') as any;
    const page = c.req.query('page') ? parseInt(c.req.query('page')!, 10) : 1;
    const limit = c.req.query('limit') ? parseInt(c.req.query('limit')!, 10) : 20;

    const claims = c.get('staffClaims');
    const isRestrictedStaff =
      Boolean(claims) && claims!.role !== 'ADMIN' && !claims!.allowedShopIds.includes('*');

    if (!shopId && isRestrictedStaff && claims!.allowedShopIds.length === 1) {
      // Automatically scope single-shop staff to their sole assigned shop
      const scopedResult = await orderService.listOrders(validatedEnv.DB, {
        shopId: claims!.allowedShopIds[0],
        warehouseStatus,
        page,
        limit,
      });
      return c.json(createSuccessResponse(scopedResult.orders, {
        page,
        limit,
        total: scopedResult.total,
        totalPages: Math.ceil(scopedResult.total / limit),
        hasNext: page * limit < scopedResult.total,
      }));
    }

    const result = await orderService.listOrders(validatedEnv.DB, {
      shopId,
      warehouseStatus,
      page,
      limit,
    });

    const filteredOrders = isRestrictedStaff
      ? result.orders.filter((o) => claims!.allowedShopIds.includes(o.shop_id))
      : result.orders;

    return c.json(createSuccessResponse(filteredOrders, {
      page,
      limit,
      total: isRestrictedStaff ? filteredOrders.length : result.total,
      totalPages: Math.ceil((isRestrictedStaff ? filteredOrders.length : result.total) / limit),
      hasNext: page * limit < (isRestrictedStaff ? filteredOrders.length : result.total),
    }));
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
    enforceStaffRbac(c, {
      shopId: body.shopId,
      allowedRoles: ['ADMIN', 'WAREHOUSE_LEAD', 'OPERATOR'],
    });
    const claims = c.get('staffClaims');

    let authContext = body.authContext;
    if (!authContext && body.channelId && body.shopId) {
      const tokenManager = getTokenManagerService(c);
      authContext = await tokenManager.ensureValidShopAuth(validatedEnv.DB, registry, {
        channel: body.channelId,
        shopId: body.shopId,
      });
    }

    const result = await orderService.batchArrangeShipment(validatedEnv.DB, registry, {
      shopId: body.shopId,
      channelId: body.channelId,
      orderSns: body.orderSns,
      authContext,
      operatorId: claims?.sub || body.operatorId || 'lead_operator',
    });
    return c.json(createSuccessResponse(result));
  } catch (err: any) {
    if (isForbiddenError(err)) {
      return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
    }
    return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, err.message), 400);
  }
});

// 5. Thermal Shipping Label Proxy
app.get('/api/v1/orders/:orderSn/label', async (c) => {
  try {
    const validatedEnv = validateCloudflareEnv(c.env);
    const orderSn = c.req.param('orderSn');
    const shopId = c.req.query('shop_id') || 'default_shop';
    enforceStaffRbac(c, { shopId: c.req.query('shop_id') });
    const r2Key = labelService.buildLabelKey(shopId, orderSn);

    const pdfObject = await labelService.getLabelPdf(validatedEnv.BUCKET, r2Key);
    if (!pdfObject) {
      return c.json(createErrorResponse(StandardErrorCodes.NOT_FOUND, 'Thermal label PDF not found.'), 404);
    }

    return new Response(pdfObject.body, {
      headers: {
        'Content-Type': 'application/pdf',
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

// 6. Webhooks (Shopee, Lazada OMS & Lazada IM Chat Callback 138495)
app.post('/api/webhooks/shopee', async (c) => {
  try {
    const validatedEnv = validateCloudflareEnv(c.env);
    const rawBody = await c.req.text();
    const parsed = JSON.parse(rawBody);

    const res = await webhookService.ingestOrderWebhook(validatedEnv.BUCKET, validatedEnv.DB, rawBody, {
      orderSn: parsed.data?.ordersn || `SHP_${Date.now()}`,
      channel: 'shopee',
      shopId: String(parsed.shop_id || 'shopee_default'),
      status: parsed.data?.status || 'READY_TO_SHIP',
      warehouseStatus: 'CHO_XAC_NHAN',
      totalAmount: parsed.data?.total_amount || 0,
      trackingNumber: parsed.data?.tracking_number,
    });

    return c.json(createSuccessResponse(res));
  } catch (err: any) {
    return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, err.message), 400);
  }
});

app.post('/api/webhooks/lazada', async (c) => {
  try {
    const validatedEnv = validateCloudflareEnv(c.env);
    const rawBody = await c.req.text();
    const parsed = JSON.parse(rawBody);

    const res = await webhookService.ingestOrderWebhook(validatedEnv.BUCKET, validatedEnv.DB, rawBody, {
      orderSn: parsed.order_id ? String(parsed.order_id) : `LZD_${Date.now()}`,
      channel: 'lazada',
      shopId: String(parsed.seller_id || 'lazada_default'),
      status: parsed.order_status || 'READY_TO_SHIP',
      warehouseStatus: 'CHO_XAC_NHAN',
      totalAmount: parsed.price || 0,
    });

    return c.json(createSuccessResponse(res));
  } catch (err: any) {
    return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, err.message), 400);
  }
});

app.post('/api/webhooks/tiktok', async (c) => {
  try {
    const validatedEnv = validateCloudflareEnv(c.env);
    const rawBody = await c.req.text();
    const parsed = JSON.parse(rawBody);

    const res = await webhookService.ingestOrderWebhook(validatedEnv.BUCKET, validatedEnv.DB, rawBody, {
      orderSn: parsed.data?.order_id || parsed.order_id || `TTS_${Date.now()}`,
      channel: 'tiktok',
      shopId: String(parsed.shop_id || parsed.seller_id || 'tiktok_default'),
      status: parsed.data?.order_status || parsed.order_status || 'READY_TO_SHIP',
      warehouseStatus: 'CHO_XAC_NHAN',
      totalAmount: parsed.data?.payment?.total_amount || parsed.total_amount || 0,
      trackingNumber: parsed.data?.tracking_number || parsed.tracking_number,
      shippingCarrier: parsed.data?.shipping_provider || parsed.shipping_provider,
    });

    return c.json(createSuccessResponse(res));
  } catch (err: any) {
    return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, err.message), 400);
  }
});

app.post('/api/v1/channels/tiktok/import-csv', async (c) => {
  try {
    const validatedEnv = validateCloudflareEnv(c.env);
    const body = await c.req.json();
    const csvContent = String(body.csvContent || body.content || '');
    const shopId = String(body.shopId || body.shop_id || 'tiktok_default');
    enforceStaffRbac(c, { shopId });

    const tiktokConnector = registry.resolve('tiktok') as TikTokConnector;
    const parseResult = tiktokConnector.parseSellerExportOrders(csvContent, shopId);

    const shouldCommit = body.commit === true;
    let committedCount = 0;

    if (shouldCommit && parseResult.validOrders.length > 0) {
      for (const order of parseResult.validOrders) {
        await webhookService.ingestOrderWebhook(
          validatedEnv.BUCKET,
          validatedEnv.DB,
          JSON.stringify(order),
          {
            orderSn: order.externalOrderId,
            channel: 'tiktok',
            shopId,
            status: order.status,
            warehouseStatus: 'CHO_XAC_NHAN',
            totalAmount: order.totalAmount,
            currency: order.currency,
            buyerName: order.buyerName,
            buyerPhone: order.buyerPhoneMasked,
            trackingNumber: order.trackingNumber,
            shippingCarrier: order.shippingCarrier,
            items: order.items.map((it) => ({
              sku: it.externalSku,
              itemName: it.itemName,
              quantity: it.quantity,
              price: it.unitPrice,
            })),
          }
        );
        committedCount++;
      }
    }

    return c.json(createSuccessResponse({
      parseResult,
      committed: shouldCommit,
      committedCount,
    }));
  } catch (err: any) {
    if (isForbiddenError(err)) {
      return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, err.message), 403);
    }
    return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, err.message), 400);
  }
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
    });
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
    const validatedEnv = validateCloudflareEnv(env);
    const task = cronReconciler.runCycle({
      db: validatedEnv.DB,
      bucket: validatedEnv.BUCKET,
      registry,
      masterEncryptionKey: resolveMasterKey(validatedEnv),
      cronExpression: controller.cron || '*/10 * * * *',
    });
    ctx.waitUntil(task);
  },
};
