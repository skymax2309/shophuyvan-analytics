/**
 * Packing Recorder HTTP routes — mounted at /api/v1/packing by services/app/src/index.ts.
 *
 * Every route requires an authenticated staff session (the /api/v1/* JWT middleware sets
 * `staffClaims`; this module additionally refuses requests without claims), enforces role
 * and per-shop access, and scopes every D1 read to the caller's allowed shops.
 */

import { Hono } from 'hono';
import type { Context } from 'hono';
import type { CloudflareEnv } from '../../config/env.schema.ts';
import { validateCloudflareEnv } from '../../config/env.schema.ts';
import type { StaffJwtClaims, StaffRole } from '../auth/staff-auth.service.ts';
import {
  createErrorResponse,
  createSuccessResponse,
  StandardErrorCodes,
} from '../../../../../packages/contracts/api-envelope.contract.ts';
import { PACKING_VIDEO_MAX_BYTES } from './packing-recorder.contract.ts';
import { PackingError, sanitizePackingVideoType } from './packing-proof.service.ts';
import type { PackingProofService } from './packing-proof.service.ts';

export type PackingRouteVariables = { staffClaims?: StaffJwtClaims };
type PackingContext = Context<{ Bindings: CloudflareEnv; Variables: PackingRouteVariables }>;

export interface PackingRouteDeps {
  readonly service: PackingProofService;
  /** Throws ROLE_ACCESS_DENIED / SHOP_ACCESS_DENIED errors (shared RBAC from index.ts). */
  readonly enforceRbac: (
    c: PackingContext,
    options: { readonly shopId?: string | null; readonly allowedRoles?: ReadonlyArray<StaffRole> }
  ) => void;
  readonly isForbiddenError: (err: unknown) => boolean;
}

const RECORD_ROLES: ReadonlyArray<StaffRole> = ['ADMIN', 'WAREHOUSE_LEAD', 'PACKER', 'OPERATOR'];
const VIEW_ROLES: ReadonlyArray<StaffRole> = ['ADMIN', 'WAREHOUSE_LEAD', 'PACKER', 'OPERATOR', 'CSKH'];
const REPLACE_ROLES: ReadonlyArray<StaffRole> = ['ADMIN', 'WAREHOUSE_LEAD'];

function evidenceBucket(env: CloudflareEnv): R2Bucket {
  return env.EVIDENCE_BUCKET ?? env.BUCKET;
}

/** `null` = unrestricted (ADMIN or wildcard shop); otherwise the explicit shop allow-list. */
function shopScope(claims: StaffJwtClaims): ReadonlyArray<string> | null {
  if (claims.role === 'ADMIN' || claims.allowedShopIds.includes('*')) return null;
  return claims.allowedShopIds;
}

function fail(c: PackingContext, deps: PackingRouteDeps, err: unknown): Response {
  if (err instanceof PackingError) {
    const code =
      err.httpStatus === 404
        ? StandardErrorCodes.NOT_FOUND
        : err.httpStatus === 409
          ? StandardErrorCodes.CONFLICT
          : err.httpStatus === 500
            ? StandardErrorCodes.INTERNAL_ERROR
            : StandardErrorCodes.BAD_REQUEST;
    return c.json(
      createErrorResponse(code, err.message, { ...(err.details ?? {}), packingCode: err.code }),
      err.httpStatus
    );
  }
  if (deps.isForbiddenError(err)) {
    return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, (err as Error).message), 403);
  }
  return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, (err as Error)?.message ?? 'Packing error'), 500);
}

function requireClaims(c: PackingContext): StaffJwtClaims | null {
  return c.get('staffClaims') ?? null;
}

function unauthorized(c: PackingContext): Response {
  return c.json(
    createErrorResponse(StandardErrorCodes.UNAUTHORIZED, 'Packing evidence requires an authenticated staff session.'),
    401
  );
}

export function createPackingRoutes(deps: PackingRouteDeps) {
  const routes = new Hono<{ Bindings: CloudflareEnv; Variables: PackingRouteVariables }>();

  // Shops the caller may record for (drives the explicit shop selector in the recorder UI).
  routes.get('/shops', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      const env = validateCloudflareEnv(c.env);
      deps.enforceRbac(c, { allowedRoles: VIEW_ROLES });
      return c.json(createSuccessResponse(await deps.service.listScopedShops(env.DB, shopScope(claims))));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // Resolve a scanned code to a real order and report whether proof video already exists.
  routes.get('/orders/resolve', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      const env = validateCloudflareEnv(c.env);
      const shopId = c.req.query('shop_id') || undefined;
      deps.enforceRbac(c, { shopId, allowedRoles: VIEW_ROLES });

      const order = await deps.service.resolveOrder(env.DB, c.req.query('code') ?? '', shopId, shopScope(claims));
      const [items, shopName] = await Promise.all([
        deps.service.getOrderItems(env.DB, order.orderId),
        deps.service.getShopName(env.DB, order.shopId, order.channel),
      ]);
      const totalQuantity = items.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0);
      const isMultiItem = items.length > 1 || totalQuantity > 1;
      const hasCombo = items.some((item) => /combo/i.test(item.itemName) || /combo/i.test(item.sku));
      return c.json(
        createSuccessResponse({
          orderId: order.orderId,
          orderSn: order.orderSn,
          shopId: order.shopId,
          shopName: shopName ?? order.shopId,
          channel: order.channel,
          status: order.status,
          warehouseStatus: order.warehouseStatus,
          buyerName: order.buyerName,
          shippingCarrier: order.shippingCarrier,
          trackingNumber: order.trackingNumber,
          hasVideo: order.packProofVideoKey !== null,
          totalQuantity,
          isMultiItem,
          hasCombo,
          items,
        })
      );
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // Upload a recorded video (raw body). Order is resolved from the scanned code, never trusted from the client.
  routes.post('/videos', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      const env = validateCloudflareEnv(c.env);
      const shopId = c.req.query('shop_id');
      deps.enforceRbac(c, { shopId, allowedRoles: RECORD_ROLES });

      const replaceExisting = c.req.query('replace') === 'true';
      if (replaceExisting) {
        deps.enforceRbac(c, { shopId, allowedRoles: REPLACE_ROLES });
      }

      const declared = Number(c.req.header('content-length') ?? '0');
      if (Number.isFinite(declared) && declared > PACKING_VIDEO_MAX_BYTES) {
        throw new PackingError('PACK_VIDEO_TOO_LARGE', 413, `Video exceeds ${PACKING_VIDEO_MAX_BYTES} bytes.`);
      }
      const videoBytes = new Uint8Array(await c.req.arrayBuffer());

      const durationMs = Number(c.req.query('duration_ms'));
      const videoType = sanitizePackingVideoType(c.req.query('video_type'));
      const result = await deps.service.uploadPackingVideo(
        evidenceBucket(env),
        env.DB,
        {
          code: c.req.query('code') ?? '',
          shopId,
          durationSeconds: Number.isFinite(durationMs) && c.req.query('duration_ms') ? durationMs / 1000 : undefined,
          videoType,
          videoBytes,
          replaceExisting,
          expectedSha256: c.req.query('sha256') ?? undefined,
        },
        claims.sub,
        shopScope(claims)
      );

      return c.json(
        createSuccessResponse({
          videoId: result.videoId,
          orderSn: result.orderSn,
          trackingNumber: result.trackingNumber,
          shopId: result.shopId,
          videoType,
          contentType: result.contentType,
          fileSizeBytes: result.fileSizeBytes,
          sha256: result.sha256,
          idempotentReplay: result.idempotentReplay,
          verified: result.verified,
        })
      );
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // Paginated lookup of orders that have persisted proof video.
  routes.get('/videos', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      const env = validateCloudflareEnv(c.env);
      const shopId = c.req.query('shop_id');
      deps.enforceRbac(c, { shopId, allowedRoles: VIEW_ROLES });

      const result = await deps.service.lookupPackingVideos(env.DB, {
        search: c.req.query('search') ?? undefined,
        shopId,
        scopeShopIds: shopScope(claims),
        page: c.req.query('page') ? Number.parseInt(c.req.query('page')!, 10) : undefined,
        limit: c.req.query('limit') ? Number.parseInt(c.req.query('limit')!, 10) : undefined,
      });
      return c.json(
        createSuccessResponse(result.items, {
          page: result.page,
          limit: result.limit,
          total: result.total,
          totalPages: Math.ceil(result.total / result.limit),
          hasNext: result.page * result.limit < result.total,
        })
      );
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // Authenticated playback with HTTP Range support (fetch with Bearer token; not a public URL).
  routes.get('/videos/stream', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      const env = validateCloudflareEnv(c.env);
      const shopId = c.req.query('shop_id');
      deps.enforceRbac(c, { shopId, allowedRoles: VIEW_ROLES });

      const playback = await deps.service.getPackingVideoPlayback(
        evidenceBucket(env),
        env.DB,
        { code: c.req.query('code') ?? '', shopId, scopeShopIds: shopScope(claims) },
        c.req.header('range')
      );

      const headers = new Headers({
        'Content-Type': playback.contentType,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      if (playback.etag) headers.set('ETag', playback.etag);

      if (playback.range) {
        headers.set('Content-Range', `bytes ${playback.range.start}-${playback.range.end}/${playback.totalSize}`);
        headers.set('Content-Length', String(playback.range.end - playback.range.start + 1));
        return new Response(playback.body, { status: 206, headers });
      }
      headers.set('Content-Length', String(playback.totalSize));
      return new Response(playback.body, { status: 200, headers });
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  return routes;
}
