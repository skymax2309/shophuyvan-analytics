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
import { AnalyticsError, normalizeSettlementTab } from './analytics.service.ts';
import type { AnalyticsService, SettlementTab, TopProductTab } from './analytics.service.ts';
import { InventoryLedgerError } from '../inventory/inventory-ledger.service.ts';
import { FinanceSyncService } from '../channels/finance-sync.service.ts';
import type { ShopCredentialsService } from '../auth/shop-credentials.service.ts';

export type AnalyticsRouteVariables = { staffClaims?: StaffJwtClaims };
type AnalyticsContext = Context<{ Bindings: CloudflareEnv; Variables: AnalyticsRouteVariables }>;

export interface AnalyticsRouteDeps {
  readonly service: AnalyticsService;
  readonly financeSyncService?: FinanceSyncService;
  readonly credentialsService?: ShopCredentialsService;
  readonly getCredentialsService?: (c: AnalyticsContext) => ShopCredentialsService;
  readonly enforceRbac: (
    c: AnalyticsContext,
    options: { readonly shopId?: string | null; readonly allowedRoles?: ReadonlyArray<StaffRole> }
  ) => void;
  readonly isForbiddenError: (err: unknown) => boolean;
}

const VIEW_ROLES: ReadonlyArray<StaffRole> = ['ADMIN', 'WAREHOUSE_LEAD', 'PACKER', 'OPERATOR', 'CSKH'];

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
  if (err instanceof AnalyticsError || err instanceof InventoryLedgerError) {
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

function readSettlementTab(query: Record<string, string>): SettlementTab {
  const tab = normalizeSettlementTab(query.tab ?? query.settlement_status);
  if (query.tab !== undefined && query.settlement_status !== undefined && tab !== normalizeSettlementTab(query.settlement_status)) {
    throw new AnalyticsError('INVALID_SETTLEMENT_TAB', 400, 'Conflicting settlement tabs.');
  }
  return tab;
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
        tab: readSettlementTab(query),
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
        tab: readSettlementTab(query),
        scopeShopIds: shopScope(claims),
      });

      return c.json(createSuccessResponse(cashflow));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // Owner/admin-only source settlement drill-down. No source calls on render.
  routes.get('/order-finance-detail', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      if (claims.role !== 'ADMIN') throw new AnalyticsError('FINANCE_ACCESS_DENIED',403,'Finance detail requires an administrator.');
      const q = c.req.query();
      deps.enforceRbac(c,{shopId:q.shopId || null,allowedRoles:['ADMIN']});
      const integer = (v: string | undefined) => v === undefined ? undefined : /^\d+$/.test(v) ? Number(v) : NaN;
      const detail = await deps.service.getOrderFinanceDetail(getDb(c),{
        channel:q.channel ?? '',shopId:q.shopId ?? '',orderSn:q.orderSn ?? '',
        scopeShopIds:shopScope(claims),beforeRevision:integer(q.beforeRevision),limit:integer(q.limit),
      });
      return c.json(createSuccessResponse(detail));
    } catch (err) {
      return fail(c,deps,err);
    }
  });

  // GET /order-settlements — Paginated per-order settlement + estimate + catalog COGS list
  routes.get('/order-settlements', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      const db = getDb(c);
      const query = c.req.query();
      const shopId = query.shopId?.trim() || undefined;
      deps.enforceRbac(c, { shopId: shopId || null, allowedRoles: VIEW_ROLES });

      const parseOptInt = (v: string | undefined) => (v !== undefined && /^\d+$/.test(v) ? Number(v) : undefined);
      const result = await deps.service.getOrderSettlementsList(db, {
        preset: query.preset,
        from: query.from,
        to: query.to,
        shopId,
        channel: query.channel?.trim() || undefined,
        tab: readSettlementTab(query),
        limit: parseOptInt(query.limit),
        offset: parseOptInt(query.offset),
        search: query.search?.trim() || undefined,
        scopeShopIds: shopScope(claims),
      });
      return c.json(createSuccessResponse(result));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // GET /finance-authority — read capability summary (VIEW_ROLES) or live signed probe (ADMIN only with ?probe=1)
  routes.get('/finance-authority', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      const db = getDb(c);
      const query = c.req.query();
      const shopId = query.shopId?.trim() || undefined;
      const channel = query.channel?.trim() || undefined;
      const probe = query.probe === '1' || query.probe === 'true';

      if (probe) {
        if (claims.role !== 'ADMIN') {
          throw new AnalyticsError('FINANCE_ACCESS_DENIED', 403, 'Live finance authority probe requires an administrator.');
        }
        deps.enforceRbac(c, { shopId: shopId || null, allowedRoles: ['ADMIN'] });
      } else {
        deps.enforceRbac(c, { shopId: shopId || null, allowedRoles: VIEW_ROLES });
      }

      const credService = deps.credentialsService ?? (deps.getCredentialsService ? deps.getCredentialsService(c) : undefined);
      const finService = deps.financeSyncService ?? new FinanceSyncService({
        analyticsService: deps.service,
        credentialsService: credService,
      });

      const result = await finService.checkShopFinanceAuthority(db, shopId, {
        probe,
        channel,
        credentialsService: credService,
        scopeShopIds: shopScope(claims),
      });

      return c.json(createSuccessResponse(result));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // POST /sync-finance — bounded finance sync execution (ADMIN only)
  routes.post('/sync-finance', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      if (claims.role !== 'ADMIN') {
        throw new AnalyticsError('FINANCE_ACCESS_DENIED', 403, 'Finance synchronization requires an administrator.');
      }

      let body: any = {};
      try { body = await c.req.json(); } catch { body = {}; }
      const shopId = String(body.shopId || body.shop_id || '').trim();
      if (!shopId) {
        throw new AnalyticsError('INVALID_SHOP_ID', 400, 'shopId is required.');
      }

      deps.enforceRbac(c, { shopId, allowedRoles: ['ADMIN'] });
      const db = getDb(c);

      const credService = deps.credentialsService ?? (deps.getCredentialsService ? deps.getCredentialsService(c) : undefined);
      const finService = deps.financeSyncService ?? new FinanceSyncService({
        analyticsService: deps.service,
        credentialsService: credService,
      });

      const allowedShops = shopScope(claims) ?? [shopId];
      const result = await finService.syncShopFinance(db, {
        shopId,
        channel: body.channel ? String(body.channel).trim() : undefined,
        preset: body.preset ? String(body.preset).trim() : undefined,
        from: body.from ? String(body.from).trim() : undefined,
        to: body.to ? String(body.to).trim() : undefined,
        limit: body.limit !== undefined ? Number(body.limit) : undefined,
        sampleOrderSns: Array.isArray(body.sampleOrderSns) ? body.sampleOrderSns : undefined,
        cursor: body.cursor ?? undefined,
        skipExistingSettled: body.skipExistingSettled !== undefined ? Boolean(body.skipExistingSettled) : undefined,
        forceResync: body.forceResync === true,
        includePendingEstimates: body.includePendingEstimates === true,
        scopeShopIds: allowedShops,
        credentialsService: credService,
      });

      return c.json(createSuccessResponse(result));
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
        tab: ((query.tab || query.status) as TopProductTab) || undefined,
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

  // GET /operating-costs — Read Owner-configured packaging / fixed / ads / daily operating cost settings
  routes.get('/operating-costs', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      deps.enforceRbac(c, { shopId: null, allowedRoles: VIEW_ROLES });
      const config = await deps.service.getOperatingCostConfig(getDb(c), { bypassCache: true });
      return c.json(createSuccessResponse(config));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // PUT /operating-costs — Persist Owner-configured operating cost settings (ADMIN only)
  routes.put('/operating-costs', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      if (claims.role !== 'ADMIN') {
        throw new AnalyticsError('FINANCE_ACCESS_DENIED', 403, 'Updating operating cost settings requires an administrator.');
      }
      deps.enforceRbac(c, { shopId: null, allowedRoles: ['ADMIN'] });
      let body: any;
      try {
        body = await c.req.json();
      } catch {
        throw new AnalyticsError('INVALID_JSON_BODY', 400, 'Request body must be valid JSON.');
      }
      const saved = await deps.service.saveOperatingCostConfig(getDb(c), body, claims.sub);
      return c.json(createSuccessResponse(saved));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // GET /missing-cogs-skus — Cohort SKU cost gaps sorted by order volume (no-0007 indexed query)
  routes.get('/missing-cogs-skus', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      const db = getDb(c);
      const query = c.req.query();
      const shopId = query.shopId?.trim() || undefined;
      deps.enforceRbac(c, { shopId: shopId || null, allowedRoles: VIEW_ROLES });
      const parseOptInt = (v: string | undefined) => (v !== undefined && /^\d+$/.test(v) ? Number(v) : undefined);
      const result = await deps.service.getMissingCogsSkus(db, {
        preset: query.preset,
        from: query.from,
        to: query.to,
        shopId,
        channel: query.channel?.trim() || undefined,
        search: query.search?.trim() || undefined,
        includeAll: query.includeAll === '1' || query.includeAll === 'true',
        limit: parseOptInt(query.limit),
        scopeShopIds: shopScope(claims),
      });
      return c.json(createSuccessResponse(result));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // PUT /sku-costs — Batch-update inventory.cost_price on existing warehouse SKUs only (ADMIN only)
  routes.put('/sku-costs', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      if (claims.role !== 'ADMIN') {
        throw new AnalyticsError('FINANCE_ACCESS_DENIED', 403, 'Updating SKU cost prices requires an administrator.');
      }
      deps.enforceRbac(c, { shopId: null, allowedRoles: ['ADMIN'] });
      let body: any;
      try {
        body = await c.req.json();
      } catch {
        throw new AnalyticsError('INVALID_JSON_BODY', 400, 'Request body must be valid JSON.');
      }
      const result = await deps.service.batchUpdateSkuCostPrices(getDb(c), body?.items, claims.sub);
      return c.json(createSuccessResponse(result));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  return routes;
}
