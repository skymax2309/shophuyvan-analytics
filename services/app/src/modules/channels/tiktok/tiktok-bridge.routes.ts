/**
 * TikTok Chrome Bridge HTTP Routes (R35 Phase C)
 *
 * UI routes: export createTikTokBridgeRoutes(deps)
 *   Mounted at /api/v1/channels/tiktok/bridge by index.ts
 *   Requires staff JWT authentication matching packing-recorder.routes.ts pattern.
 *   Routes:
 *     GET  /status
 *     POST /connect
 *     POST /verify-session
 *     POST /reauth
 *     POST /sync-readonly
 *     POST /disconnect
 *     POST /heartbeat
 *     POST /ingest-snapshot
 *
 * Internal collector routes: export createTikTokInternalBridgeRoutes(deps)
 *   Mounted at /api/internal/tiktok-bridge
 *   HMAC+timestamp+nonce verified, replay-protected via audit_logs, no Staff JWT.
 *   Routes:
 *     POST /heartbeat
 *     POST /snapshot
 *
 * Security:
 * - Reject any payload containing secret/credential field names (cookies, tokens, passwords).
 * - Enforce tenant shop isolation and channel='tiktok' verification.
 */

import { Hono } from 'hono';
import type { Context } from 'hono';
import type { CloudflareEnv } from '../../../config/env.schema.ts';
import type { StaffJwtClaims, StaffRole } from '../../auth/staff-auth.service.ts';
import {
  createErrorResponse,
  createSuccessResponse,
  StandardErrorCodes,
} from '../../../../../../packages/contracts/api-envelope.contract.ts';
import {
  TikTokBridgeService,
  containsForbiddenField,
  hasForbiddenSecretKeys,
  verifyBridgeSignature,
  type BridgeStatusResult,
} from './tiktok-bridge.service.ts';
import type { WebhookIngestionService } from '../webhook-ingestion.service.ts';

// ---------------------------------------------------------------------------
// Types & Context
// ---------------------------------------------------------------------------

export type BridgeRouteVariables = { staffClaims?: StaffJwtClaims };
type BridgeContext = Context<{ Bindings: CloudflareEnv; Variables: BridgeRouteVariables }>;

export interface TikTokBridgeRouteDeps {
  readonly service?: TikTokBridgeService;
  readonly bridgeService?: TikTokBridgeService;
  readonly webhookService?: WebhookIngestionService;
  readonly ingestionService?: WebhookIngestionService;
  readonly enforceRbac: (
    c: BridgeContext,
    options: { readonly shopId?: string | null; readonly allowedRoles?: ReadonlyArray<StaffRole> }
  ) => void;
  readonly isForbiddenError: (err: unknown) => boolean;
}

export interface TikTokInternalBridgeRouteDeps {
  readonly service?: TikTokBridgeService;
  readonly bridgeService?: TikTokBridgeService;
  readonly webhookService?: WebhookIngestionService;
  readonly ingestionService?: WebhookIngestionService;
  readonly bridgeSecret?: string;
}

// ---------------------------------------------------------------------------
// Role constants
// ---------------------------------------------------------------------------

const MUTATION_ROLES: ReadonlyArray<StaffRole> = ['ADMIN', 'WAREHOUSE_LEAD', 'OPERATOR'];
const VIEW_ROLES: ReadonlyArray<StaffRole> = ['ADMIN', 'WAREHOUSE_LEAD', 'OPERATOR', 'CSKH', 'PACKER'];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function resolveService(deps: TikTokBridgeRouteDeps | TikTokInternalBridgeRouteDeps): TikTokBridgeService {
  const s = deps.service ?? deps.bridgeService;
  if (!s) throw new Error('TikTokBridgeService dependency is required');
  return s;
}

function resolveWebhookService(deps: TikTokBridgeRouteDeps | TikTokInternalBridgeRouteDeps): WebhookIngestionService {
  const w = deps.webhookService ?? deps.ingestionService;
  if (!w) throw new Error('WebhookIngestionService dependency is required');
  return w;
}

function requireClaims(c: BridgeContext): StaffJwtClaims | null {
  return c.get('staffClaims') ?? null;
}

function unauthorized(c: BridgeContext): Response {
  return c.json(
    createErrorResponse(StandardErrorCodes.UNAUTHORIZED, 'TikTok bridge requires an authenticated staff session.'),
    401
  ) as unknown as Response;
}

function shopScope(claims: StaffJwtClaims): ReadonlyArray<string> | null {
  if (claims.role === 'ADMIN' || claims.allowedShopIds.includes('*')) return null;
  return claims.allowedShopIds;
}

function fail(c: BridgeContext, deps: TikTokBridgeRouteDeps, err: unknown): Response {
  if (deps.isForbiddenError(err)) {
    return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, (err as Error).message), 403) as unknown as Response;
  }
  const e = err as any;
  if (e?.httpStatus === 400 || e?.message?.startsWith('DISCONNECT_NOT_CONFIRMED') || e?.message?.startsWith('UNMASKED_IDENTITY')) {
    return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, e.message), 400) as unknown as Response;
  }
  if (e?.httpStatus === 404 || e?.message?.startsWith('SHOP_NOT_FOUND') || e?.message?.startsWith('SESSION_NOT_FOUND')) {
    return c.json(createErrorResponse(StandardErrorCodes.NOT_FOUND, e.message), 404) as unknown as Response;
  }
  if (e?.httpStatus === 403 || e?.message?.startsWith('WRONG_CHANNEL_SHOP')) {
    return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, e.message), 403) as unknown as Response;
  }
  return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, e?.message ?? 'Internal bridge error'), 500) as unknown as Response;
}

function rejectForbiddenFields(c: BridgeContext, body: unknown): Response | null {
  const forbidden = containsForbiddenField(body);
  if (forbidden !== null) {
    return c.json(
      createErrorResponse('BRIDGE_FORBIDDEN_SECRET_FIELD', `Request payload contains forbidden credential/secret field: '${forbidden}'. Nothing was persisted.`),
      400
    ) as unknown as Response;
  }
  return null;
}

// ---------------------------------------------------------------------------
// UI Routes: createTikTokBridgeRoutes
// ---------------------------------------------------------------------------

export function createTikTokBridgeRoutes(deps: TikTokBridgeRouteDeps) {
  const routes = new Hono<{ Bindings: CloudflareEnv; Variables: BridgeRouteVariables }>();
  const service = resolveService(deps);
  const webhookService = resolveWebhookService(deps);

  // 1. GET /status - view bridge status for a shop (or all scoped shops)
  routes.get('/status', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      deps.enforceRbac(c, { allowedRoles: VIEW_ROLES });

      const env = c.env;
      const db = env.DB;
      const shopId = c.req.query('shop_id') || c.req.query('shopId');

      if (shopId) {
        deps.enforceRbac(c, { shopId, allowedRoles: VIEW_ROLES });
        const result = await service.getStatus(db, shopId);
        if (!result) {
          return c.json(createErrorResponse(StandardErrorCodes.NOT_FOUND, `No bridge session found for shop '${shopId}'`), 404);
        }
        return c.json(createSuccessResponse(result));
      }

      const scope = shopScope(claims);
      const results = await service.listStatuses(db, scope);
      return c.json(createSuccessResponse(results));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // 2. POST /connect - initiate manual login session
  routes.post('/connect', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);

      let body: unknown;
      try { body = await c.req.json(); } catch { body = {}; }

      const forbidden = rejectForbiddenFields(c, body);
      if (forbidden) return forbidden;

      const shopId = (body as any)?.shopId ?? (body as any)?.shop_id ?? c.req.query('shop_id') ?? c.req.query('shopId');
      if (!shopId) return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'shopId is required'), 400);

      deps.enforceRbac(c, { shopId, allowedRoles: MUTATION_ROLES });

      const env = c.env;
      const result = await service.connect(env.DB, shopId, claims.sub);
      return c.json(createSuccessResponse(result));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // 3. POST /verify-session - check if collector has sent a fresh heartbeat
  routes.post('/verify-session', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);

      let body: unknown;
      try { body = await c.req.json(); } catch { body = {}; }

      const forbidden = rejectForbiddenFields(c, body);
      if (forbidden) return forbidden;

      const shopId = (body as any)?.shopId ?? (body as any)?.shop_id ?? c.req.query('shop_id') ?? c.req.query('shopId');
      if (!shopId) return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'shopId is required'), 400);

      deps.enforceRbac(c, { shopId, allowedRoles: MUTATION_ROLES });

      const env = c.env;
      const result = await service.verifySession(env.DB, shopId);
      return c.json(createSuccessResponse(result));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // 4. POST /reauth - request reauth for a shop
  routes.post('/reauth', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);

      let body: unknown;
      try { body = await c.req.json(); } catch { body = {}; }

      const forbidden = rejectForbiddenFields(c, body);
      if (forbidden) return forbidden;

      const shopId = (body as any)?.shopId ?? (body as any)?.shop_id ?? c.req.query('shop_id') ?? c.req.query('shopId');
      if (!shopId) return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'shopId is required'), 400);

      deps.enforceRbac(c, { shopId, allowedRoles: MUTATION_ROLES });

      const env = c.env;
      const result = await service.requestReauth(env.DB, shopId, {
        requestedFrom: (body as any)?.requestedFrom ?? claims.sub,
      });
      return c.json(createSuccessResponse(result));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // 5. POST /sync-readonly - report honest sync state
  routes.post('/sync-readonly', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);

      let body: unknown;
      try { body = await c.req.json(); } catch { body = {}; }

      const forbidden = rejectForbiddenFields(c, body);
      if (forbidden) return forbidden;

      const shopId = (body as any)?.shopId ?? (body as any)?.shop_id ?? c.req.query('shop_id') ?? c.req.query('shopId');
      if (!shopId) return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'shopId is required'), 400);

      deps.enforceRbac(c, { shopId, allowedRoles: MUTATION_ROLES });

      const env = c.env;
      const result = await service.syncReadOnly(env.DB, shopId);
      return c.json(createSuccessResponse(result));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // 6. POST /disconnect - disconnect a session (requires confirmed: true)
  routes.post('/disconnect', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);

      let body: unknown;
      try { body = await c.req.json(); } catch { body = {}; }

      const forbidden = rejectForbiddenFields(c, body);
      if (forbidden) return forbidden;

      const shopId = (body as any)?.shopId ?? (body as any)?.shop_id ?? c.req.query('shop_id') ?? c.req.query('shopId');
      if (!shopId) return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'shopId is required'), 400);

      deps.enforceRbac(c, { shopId, allowedRoles: MUTATION_ROLES });

      const confirmed = (body as any)?.confirmed === true;
      const env = c.env;
      const result = await service.disconnectSession(env.DB, shopId, confirmed);
      return c.json(createSuccessResponse(result));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // 7. POST /heartbeat - UI-facing heartbeat
  routes.post('/heartbeat', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);

      let body: unknown;
      try { body = await c.req.json(); } catch { body = {}; }

      const forbidden = rejectForbiddenFields(c, body);
      if (forbidden) return forbidden;

      const shopId = (body as any)?.shopId ?? (body as any)?.shop_id ?? c.req.query('shop_id') ?? c.req.query('shopId');
      if (!shopId) return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'shopId is required'), 400);

      deps.enforceRbac(c, { shopId, allowedRoles: MUTATION_ROLES });

      const env = c.env;
      const result = await service.recordHeartbeat(env.DB, shopId, {
        maskedAccountIdentity: (body as any)?.maskedAccountIdentity,
        hostLabel: (body as any)?.hostLabel,
      });
      return c.json(createSuccessResponse(result));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // 8. POST /ingest-snapshot - UI-facing snapshot ingestion
  routes.post('/ingest-snapshot', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);

      let body: unknown;
      try { body = await c.req.json(); } catch { body = {}; }

      const forbidden = rejectForbiddenFields(c, body);
      if (forbidden) return forbidden;

      const shopId = (body as any)?.shopId ?? (body as any)?.shop_id ?? c.req.query('shop_id') ?? c.req.query('shopId');
      if (!shopId) return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'shopId is required'), 400);

      deps.enforceRbac(c, { shopId, allowedRoles: MUTATION_ROLES });

      const env = c.env;
      const orders = Array.isArray((body as any)?.orders) ? (body as any).orders : [];
      const result = await service.ingestSnapshot(env.DB, env.BUCKET, shopId, orders, webhookService);
      return c.json(createSuccessResponse(result));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  return routes;
}

// ---------------------------------------------------------------------------
// Internal Collector Routes: createTikTokInternalBridgeRoutes
// ---------------------------------------------------------------------------

async function verifyAndConsumeNonce(
  db: any,
  secret: string | undefined,
  timestamp: string,
  nonce: string,
  signature: string,
  rawBody: string,
  now: number
): Promise<{ ok: true } | { ok: false; status: number; code: string; message: string }> {
  if (!secret || secret.length < 32) {
    return { ok: false, status: 503, code: 'BRIDGE_SECRET_NOT_CONFIGURED', message: 'TIKTOK_BRIDGE_SECRET is missing or shorter than 32 chars' };
  }

  const sigResult = verifyBridgeSignature({ secret, timestamp, nonce, signature, rawBody, now });
  if (!sigResult.valid) {
    return { ok: false, status: 401, code: sigResult.errorCode ?? 'BRIDGE_SIGNATURE_INVALID', message: sigResult.errorMessage ?? 'Invalid signature' };
  }

  // Nonce replay protection via audit_logs
  const nonceId = `tts_bridge_nonce_${nonce}`;
  const insertResult = await db.prepare(
    `INSERT OR IGNORE INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    nonceId,
    'tiktok_bridge_collector',
    'TIKTOK_BRIDGE_NONCE',
    'BRIDGE',
    nonce,
    `Nonce used at ts=${timestamp}`,
    Math.floor(now / 1000)
  ).run();

  const changes = insertResult?.meta?.changes;
  if (typeof changes === 'number' && changes === 0) {
    return { ok: false, status: 401, code: 'BRIDGE_REPLAY', message: 'Nonce has already been used (replay attack rejected)' };
  }

  return { ok: true };
}

export function createTikTokInternalBridgeRoutes(deps: TikTokInternalBridgeRouteDeps) {
  const routes = new Hono<{ Bindings: CloudflareEnv }>();
  const service = resolveService(deps);
  const webhookService = resolveWebhookService(deps);

  // POST /heartbeat - collector heartbeat (HMAC verified, no JWT)
  routes.post('/heartbeat', async (c) => {
    const rawBody = await c.req.text();

    const timestamp = c.req.header('x-omihub-bridge-timestamp') || c.req.header('X-OmiHub-Bridge-Timestamp') || '';
    const nonce = c.req.header('x-omihub-bridge-nonce') || c.req.header('X-OmiHub-Bridge-Nonce') || '';
    const signature = c.req.header('x-omihub-bridge-signature') || c.req.header('X-OmiHub-Bridge-Signature') || '';

    const env = c.env;
    const secret = env?.TIKTOK_BRIDGE_SECRET ?? deps.bridgeSecret;
    const now = Date.now();

    const auth = await verifyAndConsumeNonce(env.DB, secret, timestamp, nonce, signature, rawBody, now);
    if (!auth.ok) {
      return c.json(createErrorResponse(auth.code, auth.message), auth.status as any);
    }

    let body: unknown;
    try { body = JSON.parse(rawBody); } catch {
      return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'Invalid JSON body'), 400);
    }

    const forbidden = containsForbiddenField(body);
    if (forbidden !== null) {
      return c.json(createErrorResponse('BRIDGE_FORBIDDEN_SECRET_FIELD', `Forbidden field '${forbidden}' in payload`), 400);
    }

    const shopId = (body as any)?.shopId ?? (body as any)?.shop_id;
    if (!shopId) return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'shopId is required'), 400);

    // Verify shop exists and has channel='tiktok'
    try {
      const shopRow = await (env.DB.prepare('SELECT channel FROM shops WHERE shop_id = ? LIMIT 1').bind(shopId) as any).first<{ channel: string }>();
      if (!shopRow) return c.json(createErrorResponse(StandardErrorCodes.NOT_FOUND, `Shop '${shopId}' not found`), 404);
      if (shopRow.channel !== 'tiktok') return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, `Shop '${shopId}' is channel '${shopRow.channel}', not 'tiktok'`), 403);
    } catch (err) {
      return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, (err as Error).message), 500);
    }

    try {
      const result = await service.recordHeartbeat(env.DB, shopId, {
        maskedAccountIdentity: (body as any)?.maskedAccountIdentity,
        hostLabel: (body as any)?.hostLabel,
        now,
      });
      return c.json(createSuccessResponse(result));
    } catch (err) {
      const e = err as any;
      if (e?.httpStatus === 400 || e?.message?.startsWith('UNMASKED_IDENTITY')) {
        return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, e.message), 400);
      }
      return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, e?.message ?? 'Internal error'), 500);
    }
  });

  // POST /snapshot - collector snapshot ingestion (HMAC verified, no JWT)
  routes.post('/snapshot', async (c) => {
    const rawBody = await c.req.text();

    const timestamp = c.req.header('x-omihub-bridge-timestamp') || c.req.header('X-OmiHub-Bridge-Timestamp') || '';
    const nonce = c.req.header('x-omihub-bridge-nonce') || c.req.header('X-OmiHub-Bridge-Nonce') || '';
    const signature = c.req.header('x-omihub-bridge-signature') || c.req.header('X-OmiHub-Bridge-Signature') || '';

    const env = c.env;
    const secret = env?.TIKTOK_BRIDGE_SECRET ?? deps.bridgeSecret;
    const now = Date.now();

    const auth = await verifyAndConsumeNonce(env.DB, secret, timestamp, nonce, signature, rawBody, now);
    if (!auth.ok) {
      return c.json(createErrorResponse(auth.code, auth.message), auth.status as any);
    }

    let body: unknown;
    try { body = JSON.parse(rawBody); } catch {
      return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'Invalid JSON body'), 400);
    }

    const forbidden = containsForbiddenField(body);
    if (forbidden !== null) {
      return c.json(createErrorResponse('BRIDGE_FORBIDDEN_SECRET_FIELD', `Forbidden field '${forbidden}' in payload`), 400);
    }

    const shopId = (body as any)?.shopId ?? (body as any)?.shop_id;
    if (!shopId) return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'shopId is required'), 400);

    try {
      const shopRow = await (env.DB.prepare('SELECT channel FROM shops WHERE shop_id = ? LIMIT 1').bind(shopId) as any).first<{ channel: string }>();
      if (!shopRow) return c.json(createErrorResponse(StandardErrorCodes.NOT_FOUND, `Shop '${shopId}' not found`), 404);
      if (shopRow.channel !== 'tiktok') return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, `Shop '${shopId}' is channel '${shopRow.channel}', not 'tiktok'`), 403);
    } catch (err) {
      return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, (err as Error).message), 500);
    }

    try {
      const orders = Array.isArray((body as any)?.orders) ? (body as any).orders : [];
      const bucket = env.BUCKET;
      const result = await service.ingestSnapshot(env.DB, bucket, shopId, orders, webhookService, now);
      return c.json(createSuccessResponse(result));
    } catch (err) {
      return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, (err as Error).message), 500);
    }
  });

  return routes;
}
