/**
 * Analytics HTTP routes — mounted at /api/v1/analytics by services/app/src/index.ts.
 *
 * Every route requires an authenticated staff session, enforces role
 * and per-shop access, and scopes every D1 read/write to the caller's allowed shops.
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
import { AnalyticsError } from './analytics.service.ts';
import type { AnalyticsService, SettlementTab, TopProductTab } from './analytics.service.ts';

export type AnalyticsRouteVariables = { staffClaims?: StaffJwtClaims };
type AnalyticsContext = Context<{ Bindings: CloudflareEnv; Variables: AnalyticsRouteVariables }>;

export interface AnalyticsRouteDeps {
  readonly service: AnalyticsService;
  readonly enforceRbac: (
    c: AnalyticsContext,
    options: { readonly shopId?: string | null; readonly allowedRoles?: ReadonlyArray<StaffRole> }
  ) => void;
  readonly isForbiddenError: (err: unknown) => boolean;
}

const VIEW_ROLES: ReadonlyArray<StaffRole> = ['ADMIN', 'WAREHOUSE_LEAD', 'PACKER', 'OPERATOR', 'CSKH'];
const MUTATE_ROLES: ReadonlyArray<StaffRole> = ['ADMIN', 'WAREHOUSE_LEAD', 'OPERATOR'];

function shopScope(claims: StaffJwtClaims): ReadonlyArray<string> | null {
  if (claims.role === 'ADMIN' || claims.allowedShopIds.includes('*')) return null;
  return claims.allowedShopIds;
}

function getDb(c: AnalyticsContext): D1Database {
  if (c.env && (c.env as any).DB) {
    return (c.env as any).DB;
  }
  return validateCloudflareEnv(c.env).DB;
}

function requireClaims(c: AnalyticsContext): StaffJwtClaims | null {
  return c.get('staffClaims') ?? null;
}

function unauthorized(c: AnalyticsContext): Response {
  return c.json(
    createErrorResponse(StandardErrorCodes.UNAUTHORIZED, 'Analytics requires an authenticated staff session.'),
    401
  );
}

function fail(c: AnalyticsContext, deps: AnalyticsRouteDeps, err: unknown): Response {
  if (err instanceof AnalyticsError) {
    if (err.httpStatus === 503) {
      return c.json(createErrorResponse(err.code, err.message, { analyticsCode: err.code }), 503);
    }
    const code =
      err.httpStatus === 404
        ? StandardErrorCodes.NOT_FOUND
        : err.httpStatus === 409
          ? StandardErrorCodes.CONFLICT
          : err.httpStatus === 403
            ? StandardErrorCodes.FORBIDDEN
            : err.httpStatus === 500
              ? StandardErrorCodes.INTERNAL_ERROR
              : StandardErrorCodes.BAD_REQUEST;
    return c.json(createErrorResponse(code, err.message, { analyticsCode: err.code }), err.httpStatus);
  }
  if (deps.isForbiddenError(err)) {
    return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, (err as Error).message), 403);
  }
  return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, (err as Error)?.message ?? 'Analytics error'), 500);
}

function pickOpt<T>(primary: T | undefined, fallback: T | undefined): T | undefined {
  return primary !== undefined ? primary : fallback;
}

export function createAnalyticsRoutes(deps: AnalyticsRouteDeps) {
  const routes = new Hono<{ Bindings: CloudflareEnv; Variables: AnalyticsRouteVariables }>();

  // GET /overview — Sales Overview KPI, channel breakdown, and trend
  routes.get('/overview', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      const db = getDb(c);
      const query = c.req.query();
      const shopId = query.shopId?.trim() || undefined;

      deps.enforceRbac(c, { shopId: shopId || null, allowedRoles: VIEW_ROLES });

      const overview = await deps.service.getSalesOverview(db, {
        preset: query.preset,
        from: query.from,
        to: query.to,
        shopId,
        channel: query.channel?.trim() || undefined,
        tab: (query.tab as SettlementTab) || undefined,
        scopeShopIds: shopScope(claims),
      });

      return c.json(createSuccessResponse(overview));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // GET /cashflow-breakdown — Financial waterfall and net payout breakdown
  routes.get('/cashflow-breakdown', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      const db = getDb(c);
      const query = c.req.query();
      const shopId = query.shopId?.trim() || undefined;

      deps.enforceRbac(c, { shopId: shopId || null, allowedRoles: VIEW_ROLES });

      const cashflow = await deps.service.getCashflowBreakdown(db, {
        preset: query.preset,
        from: query.from,
        to: query.to,
        shopId,
        channel: query.channel?.trim() || undefined,
        scopeShopIds: shopScope(claims),
      });

      return c.json(createSuccessResponse(cashflow));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // GET /top-products — Top moving products by status tab
  routes.get('/top-products', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      const db = getDb(c);
      const query = c.req.query();
      const shopId = query.shopId?.trim() || undefined;

      deps.enforceRbac(c, { shopId: shopId || null, allowedRoles: VIEW_ROLES });

      const limit = query.limit ? parseInt(query.limit, 10) : undefined;
      const topProducts = await deps.service.getTopProducts(db, {
        preset: query.preset,
        from: query.from,
        to: query.to,
        shopId,
        channel: query.channel?.trim() || undefined,
        tab: (query.tab as TopProductTab) || undefined,
        limit,
        scopeShopIds: shopScope(claims),
      });

      return c.json(createSuccessResponse(topProducts));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // GET /staff-packing — Packing throughput by operator from audit logs
  routes.get('/staff-packing', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      const db = getDb(c);
      const query = c.req.query();
      const shopId = query.shopId?.trim() || undefined;

      deps.enforceRbac(c, { shopId: shopId || null, allowedRoles: VIEW_ROLES });

      const packingStats = await deps.service.getStaffPackingStats(db, {
        preset: query.preset,
        from: query.from,
        to: query.to,
        shopId,
        channel: query.channel?.trim() || undefined,
        scopeShopIds: shopScope(claims),
      });

      return c.json(createSuccessResponse(packingStats));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // POST /settlements — Manual or backfill financial settlement upsert
  routes.post('/settlements', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      const db = getDb(c);
      let body: Record<string, any>;
      try {
        body = await c.req.json();
      } catch {
        throw new AnalyticsError('INVALID_INPUT', 400, 'Request body must be valid JSON.');
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new AnalyticsError('INVALID_INPUT', 400, 'Request body must be a JSON object.');
      }

      const shopId = String(body.shopId ?? body.shop_id ?? '').trim();
      const orderSn = String(body.orderSn ?? body.order_sn ?? '').trim();
      const settlementStatus = body.settlementStatus ?? body.settlement_status;
      if (!shopId) {
        throw new AnalyticsError('INVALID_INPUT', 400, 'shopId is required.');
      }

      deps.enforceRbac(c, { shopId, allowedRoles: MUTATE_ROLES });

      const result = await deps.service.upsertOrderFinancials(db, {
        shopId,
        orderSn,
        channel: pickOpt(body.channel, body.platform),
        settlementStatus,
        gmvAmount: pickOpt(body.gmvAmount, body.gmv_amount),
        productDiscount: pickOpt(body.productDiscount, body.product_discount),
        shopVoucher: pickOpt(body.shopVoucher, body.shop_voucher),
        taxWithheld: pickOpt(body.taxWithheld, body.tax_withheld),
        fixedFee: pickOpt(body.fixedFee, body.fixed_fee),
        serviceFee: pickOpt(body.serviceFee, body.service_fee),
        paymentFee: pickOpt(body.paymentFee, body.payment_fee),
        affiliateFee: pickOpt(body.affiliateFee, body.affiliate_fee),
        otherFees: pickOpt(body.otherFees, body.other_fees),
        netPayout: pickOpt(body.netPayout, body.net_payout),
        cogsSnapshot: pickOpt(body.cogsSnapshot, body.cogs_snapshot),
        operatingCosts: pickOpt(body.operatingCosts, body.operating_costs),
        sourceRef: body.sourceRef ?? body.source_ref ?? null,
        settledAtEpochMs: body.settledAtEpochMs ?? body.settled_at ?? body.settledAt ?? null,
        operatorId: claims.sub,
        scopeShopIds: shopScope(claims),
      });

      return c.json(createSuccessResponse(result));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  return routes;
}
