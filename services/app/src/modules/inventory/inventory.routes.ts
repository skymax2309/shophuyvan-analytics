/**
 * Warehouse Inventory HTTP routes — mounted at /api/v1/inventory (and /api/v1/products)
 * by services/app/src/index.ts.
 *
 * Implements:
 * - Product list, CRUD, quick-update, safe delete/hide
 * - Bulk adjustments (preview, apply, rollback)
 * - Stock movement ledger audit trail
 * - ROP warnings & alerts
 * - Import orders (PO creation and atomic receipt)
 * - Warehouse locations CRUD
 * - SKU channel mappings and capability-aware sync
 */

import { Hono } from 'hono';
import type { Context } from 'hono';
import type { CloudflareEnv } from '../../config/env.schema.ts';
import { validateCloudflareEnv } from '../../config/env.schema.ts';
import type { StaffJwtClaims, StaffRole } from '../auth/staff-auth.service.ts';
import type { ConnectorRegistry } from '../../core/connector-registry.ts';
import type { ChannelAuthContext, NormalizedProductPage } from '../../../../../packages/contracts/channel-connector.contract.ts';
import {
  createErrorResponse,
  createSuccessResponse,
  StandardErrorCodes,
} from '../../../../../packages/contracts/api-envelope.contract.ts';
import { InventoryLedgerError } from './inventory-ledger.service.ts';
import type { InventoryLedgerService, ProductStatusTab } from './inventory-ledger.service.ts';
import { InventoryService } from './inventory.service.ts';
import { InventoryPoolService, type PoolActivationPolicy } from './inventory-pool.service.ts';
import { RecipeValidationError, SkuMappingService } from './sku-mapping.service.ts';
import { MarketplaceStockSyncService } from './marketplace-stock-sync.service.ts';
import { TikTokRemoteQueueService } from '../channels/tiktok/tiktok-remote-queue.service.ts';

export type InventoryRouteVariables = { staffClaims?: StaffJwtClaims };
type InventoryContext = Context<{ Bindings: CloudflareEnv; Variables: InventoryRouteVariables }>;

export interface InventoryRouteDeps {
  readonly ledgerService: InventoryLedgerService;
  readonly inventoryService?: InventoryService;
  readonly skuMappingService?: SkuMappingService;
  readonly connectorRegistry?: ConnectorRegistry;
  readonly resolveCatalogAuth?: (c:InventoryContext, key:{channel:string;shopId:string})=>Promise<ChannelAuthContext>;
  readonly enforceRbac: (
    c: InventoryContext,
    options: { readonly shopId?: string | null; readonly allowedRoles?: ReadonlyArray<StaffRole> }
  ) => void;
  readonly isForbiddenError: (err: unknown) => boolean;
}

function getDb(c: InventoryContext): D1Database {
  if (c.env && (c.env as any).DB) {
    return (c.env as any).DB;
  }
  return validateCloudflareEnv(c.env).DB;
}

const VIEW_ROLES: ReadonlyArray<StaffRole> = ['ADMIN', 'WAREHOUSE_LEAD', 'PACKER', 'OPERATOR', 'CSKH'];
const MUTATE_ROLES: ReadonlyArray<StaffRole> = ['ADMIN', 'WAREHOUSE_LEAD', 'OPERATOR'];
const ADMIN_ROLES: ReadonlyArray<StaffRole> = ['ADMIN', 'WAREHOUSE_LEAD'];

function requireClaims(c: InventoryContext): StaffJwtClaims | null {
  return c.get('staffClaims') ?? null;
}

function shopScope(claims: StaffJwtClaims): ReadonlyArray<string> | null {
  const allowed = Array.isArray(claims.allowedShopIds) ? claims.allowedShopIds : [];
  if (claims.role === 'ADMIN' || allowed.includes('*')) return null;
  return allowed;
}

function unauthorized(c: InventoryContext): Response {
  return c.json(
    createErrorResponse(StandardErrorCodes.UNAUTHORIZED, 'Inventory operations require an authenticated staff session.'),
    401
  );
}

function fail(c: InventoryContext, deps: InventoryRouteDeps, err: unknown): Response {
  if (err instanceof RecipeValidationError) {
    const code = err.httpStatus === 503 ? err.code : err.httpStatus === 409 ? StandardErrorCodes.CONFLICT
      : err.httpStatus === 404 ? StandardErrorCodes.NOT_FOUND : StandardErrorCodes.BAD_REQUEST;
    return c.json(createErrorResponse(code, err.message, { inventoryCode: err.code }), err.httpStatus);
  }
  if (err instanceof InventoryLedgerError) {
    if (err.httpStatus === 503) {
      return c.json(createErrorResponse(err.code, err.message, { inventoryCode: err.code }), 503);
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
    return c.json(createErrorResponse(code, err.message, { inventoryCode: err.code }), err.httpStatus);
  }
  if (deps.isForbiddenError(err)) {
    return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, (err as Error).message), 403);
  }
  return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, (err as Error)?.message ?? 'Inventory error'), 500);
}

export function createInventoryRoutes(deps: InventoryRouteDeps) {
  const routes = new Hono<{ Bindings: CloudflareEnv; Variables: InventoryRouteVariables }>();
  const skuMappingService = deps.skuMappingService ?? new SkuMappingService();
  const inventoryService = deps.inventoryService ?? new InventoryService(skuMappingService);
  const marketplaceStockSyncService = new MarketplaceStockSyncService({
    ledgerService: deps.ledgerService,
    skuMappingService,
  });

  // ==============================================================================
  // Products Endpoints
  // ==============================================================================

  // GET /products — 5 tabs, search, category filter, pagination
  routes.get('/products', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      deps.enforceRbac(c, { allowedRoles: VIEW_ROLES });
      const db = getDb(c);
      const q = c.req.query();

      const result = await deps.ledgerService.listProducts(db, {
        tab: (q.tab as ProductStatusTab) || undefined,
        search: q.search?.trim() || undefined,
        categoryTag: q.categoryTag?.trim() || undefined,
        limit: q.limit ? parseInt(q.limit, 10) : undefined,
        offset: q.offset ? parseInt(q.offset, 10) : undefined,
      });

      return c.json(createSuccessResponse(result));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // POST /products — create or full update product
  routes.post('/products', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      deps.enforceRbac(c, { allowedRoles: MUTATE_ROLES });
      const db = getDb(c);
      const body = await c.req.json();

      const result = await deps.ledgerService.upsertProduct(db, {
        ...body,
        operatorId: claims.sub,
      });

      let autoActivated: Awaited<ReturnType<typeof skuMappingService.autoActivateForMasterSku>> | null = null;
      const savedSku = String((result as any)?.sku || body?.sku || '').trim();
      if (savedSku) {
        try {
          autoActivated = await skuMappingService.autoActivateForMasterSku(db, savedSku, claims.sub);
        } catch {
          // Additive: catalog tables may be absent in isolated unit DBs; never fail product upsert.
        }
      }

      return c.json(createSuccessResponse({ ...result, autoActivated }));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // POST /products/quick-update — in-place edit for stock or price
  routes.post('/products/quick-update', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      deps.enforceRbac(c, { allowedRoles: MUTATE_ROLES });
      const db = getDb(c);
      const body = await c.req.json();

      const result = await deps.ledgerService.quickEditSku(db, {
        ...body,
        operatorId: claims.sub,
      });

      return c.json(createSuccessResponse(result));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // PATCH /products/:sku — status update (e.g. hide)
  routes.patch('/products/:sku', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      deps.enforceRbac(c, { allowedRoles: MUTATE_ROLES });
      const db = getDb(c);
      const sku = c.req.param('sku');
      const body = await c.req.json();

      if (body.action === 'HIDE' || body.status === 'HIDDEN') {
        const result = await deps.ledgerService.hideOrDeleteProduct(db, sku, 'HIDE');
        return c.json(createSuccessResponse(result));
      }

      const result = await deps.ledgerService.quickEditSku(db, {
        sku,
        ...body,
        operatorId: claims.sub,
      });
      return c.json(createSuccessResponse(result));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // PUT /products/:sku/image — Owner product photo override (HTTPS or relative assets/*, or null to clear)
  routes.put('/products/:sku/image', async (c) => {
    c.header('Cache-Control', 'no-store');
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      deps.enforceRbac(c, { allowedRoles: MUTATE_ROLES });
      const db = getDb(c);
      const sku = c.req.param('sku');
      const body = await c.req.json().catch(() => null);
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new InventoryLedgerError('INVALID_IMAGE_URL', 400, 'Provide a JSON object with imageUrl (HTTPS, relative assets/*, or null).');
      }
      const hasExplicitField =
        Object.prototype.hasOwnProperty.call(body, 'imageUrl') ||
        Object.prototype.hasOwnProperty.call(body, 'image_url') ||
        Object.prototype.hasOwnProperty.call(body, 'ownerImageUrl') ||
        Object.prototype.hasOwnProperty.call(body, 'owner_image_url');
      if (!hasExplicitField) {
        throw new InventoryLedgerError('INVALID_IMAGE_URL', 400, 'Explicit imageUrl field (string or null) is required.');
      }
      const rawImageUrl =
        Object.prototype.hasOwnProperty.call(body, 'imageUrl')
          ? (body as any).imageUrl
          : Object.prototype.hasOwnProperty.call(body, 'image_url')
            ? (body as any).image_url
            : Object.prototype.hasOwnProperty.call(body, 'ownerImageUrl')
              ? (body as any).ownerImageUrl
              : (body as any).owner_image_url;

      const result = await deps.ledgerService.setProductOwnerImage(db, {
        sku,
        imageUrl: rawImageUrl,
        operatorId: claims.sub,
      });
      return c.json(createSuccessResponse(result));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // DELETE /products/:sku — safe delete (refuses if active stock exists)
  routes.delete('/products/:sku', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      deps.enforceRbac(c, { allowedRoles: ADMIN_ROLES });
      const db = getDb(c);
      const sku = c.req.param('sku');

      const result = await deps.ledgerService.hideOrDeleteProduct(db, sku, 'DELETE');
      return c.json(createSuccessResponse(result));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // ==============================================================================
  // Bulk Adjustments Endpoints (/bulk-update/* and /bulk-adjust/*)
  // ==============================================================================

  const handleBulkPreview = async (c: InventoryContext): Promise<Response> => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      const body = await c.req.json().catch(() => null);
      if (!body || (typeof body !== 'object' && !Array.isArray(body))) {
        throw new InventoryLedgerError('INVALID_INPUT', 400, 'Bulk preview requires a JSON body.');
      }
      const requestedShopId =
        !Array.isArray(body) && typeof body.shopId === 'string' ? body.shopId.trim() || undefined : undefined;
      deps.enforceRbac(c, { shopId: requestedShopId ?? null, allowedRoles: VIEW_ROLES });
      const db = getDb(c);
      const scopeShopIds = shopScope(claims);

      const previewPayload = Array.isArray(body)
        ? { items: body, operatorId: claims.sub, scopeShopIds }
        : {
            items: body.items,
            skus: body.skus,
            attribute: body.attribute,
            operator: body.operator,
            value: body.value,
            shopId: requestedShopId,
            ...(body.poolId !== undefined ? { poolId: body.poolId } : {}),
            operatorId: claims.sub,
            scopeShopIds,
          };

      const preview = await deps.ledgerService.previewBulkAdjust(db, previewPayload);
      return c.json(createSuccessResponse(preview));
    } catch (err) {
      return fail(c, deps, err);
    }
  };

  const handleBulkApply = async (c: InventoryContext): Promise<Response> => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      const body = await c.req.json().catch(() => null);
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new InventoryLedgerError('INVALID_INPUT', 400, 'Bulk apply requires a JSON object body.');
      }

      const requestedShopId = typeof body.shopId === 'string' ? body.shopId.trim() || undefined : undefined;
      deps.enforceRbac(c, { shopId: requestedShopId ?? null, allowedRoles: ADMIN_ROLES });

      // Explicit confirmation gate at route boundary before service invocation
      if (body?.confirmed !== true) {
        throw new InventoryLedgerError(
          'CONFIRMATION_REQUIRED',
          400,
          'Bulk adjustment requires explicit confirmation (confirmed: true).'
        );
      }

      if (typeof body.previewToken !== 'string' || !body.previewToken.trim()) {
        throw new InventoryLedgerError(
          'PREVIEW_TOKEN_REQUIRED',
          400,
          'A valid previewToken from bulk preview is required before applying changes.'
        );
      }

      const db = getDb(c);
      const whitelistedPayload: Record<string, unknown> = {
        confirmed: true,
        previewToken: body.previewToken.trim(),
        requirePreviewToken: true,
        operatorId: claims.sub,
        scopeShopIds: shopScope(claims),
      };
      if (body.batchId !== undefined) whitelistedPayload.batchId = body.batchId;
      if (requestedShopId !== undefined) whitelistedPayload.shopId = requestedShopId;
      if (body.poolId !== undefined) whitelistedPayload.poolId = body.poolId;
      if (body.note !== undefined) whitelistedPayload.note = body.note;
      if (body.items !== undefined) whitelistedPayload.items = body.items;
      if (body.skus !== undefined) whitelistedPayload.skus = body.skus;
      if (body.attribute !== undefined) whitelistedPayload.attribute = body.attribute;
      if (body.operator !== undefined) whitelistedPayload.operator = body.operator;
      if (body.value !== undefined) whitelistedPayload.value = body.value;

      const result = await deps.ledgerService.applyBulkAdjust(db, whitelistedPayload);
      return c.json(createSuccessResponse(result));
    } catch (err) {
      return fail(c, deps, err);
    }
  };

  const handleBulkRollback = async (c: InventoryContext): Promise<Response> => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      const body = await c.req.json().catch(() => null);
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new InventoryLedgerError('INVALID_INPUT', 400, 'Bulk rollback requires a JSON object body.');
      }
      const requestedShopId = typeof body.shopId === 'string' ? body.shopId.trim() || undefined : undefined;
      deps.enforceRbac(c, { shopId: requestedShopId ?? null, allowedRoles: ADMIN_ROLES });
      if (typeof body.batchId !== 'string' || !body.batchId.trim()) {
        throw new InventoryLedgerError('INVALID_INPUT', 400, 'batchId is required.');
      }

      const db = getDb(c);
      const result = await deps.ledgerService.rollbackBulkAdjust(db, body.batchId, claims.sub, {
        shopId: requestedShopId,
        scopeShopIds: shopScope(claims),
      });
      return c.json(createSuccessResponse(result));
    } catch (err) {
      return fail(c, deps, err);
    }
  };

  routes.post('/bulk-update/preview', handleBulkPreview);
  routes.post('/bulk-adjust/preview', handleBulkPreview);

  routes.post('/bulk-update/apply', handleBulkApply);
  routes.post('/bulk-adjust/apply', handleBulkApply);

  routes.post('/bulk-update/rollback', handleBulkRollback);
  routes.post('/bulk-adjust/rollback', handleBulkRollback);

  // ==============================================================================
  // Ledger & ROP Warnings Endpoints
  // ==============================================================================

  // Read-only company-wide observed movements. No pool attribution or certified balance.
  routes.get('/reports/period-movements', async (c) => {
    c.header('Cache-Control', 'no-store');
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      deps.enforceRbac(c, { allowedRoles: ['ADMIN'] });
      const q = c.req.query();
      const keys = Object.keys(q);
      if (keys.some(k => !['sku', 'from', 'to'].includes(k)) ||
          keys.some(k => (c.req.queries(k)?.length ?? 0) !== 1)) {
        throw new InventoryLedgerError('INVALID_REPORT_FILTER', 400, 'Only one exact SKU and one date range are supported.');
      }
      const sku = q.sku ?? '';
      const parseDate = (value: string): number => {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
        const t = Date.parse(value + 'T00:00:00+07:00');
        if (!Number.isFinite(t) || new Date(t + 7 * 3600000).toISOString().slice(0, 10) !== value) return NaN;
        return t;
      };
      const vn = new Date(Date.now() + 7 * 3600000);
      const defaultFrom = new Date(Date.UTC(vn.getUTCFullYear(), vn.getUTCMonth(), 1)).toISOString().slice(0, 10);
      const defaultTo = new Date(Date.UTC(vn.getUTCFullYear(), vn.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
      if ((q.from === undefined) !== (q.to === undefined)) {
        throw new InventoryLedgerError('INVALID_REPORT_PERIOD', 400, 'Supply both dates or omit both.');
      }
      const from = q.from ?? defaultFrom;
      const to = q.to ?? defaultTo;
      const result = await deps.ledgerService.summarizeObservedPeriod(getDb(c), {
        sku, fromEpochMs: parseDate(from), toEpochMs: parseDate(to),
      });
      return c.json(createSuccessResponse({ ...result, period: { from, toExclusive: to, timeZone: 'Asia/Ho_Chi_Minh' } }));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // GET /ledger — immutable stock movements audit trail
  routes.get('/ledger', async (c) => {
    c.header('Cache-Control', 'no-store');
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      deps.enforceRbac(c, { allowedRoles: VIEW_ROLES });
      const db = getDb(c);
      const q = c.req.query();
      const query = new URL(c.req.url).searchParams;
      for (const key of ['sku', 'movementType', 'batchId', 'poolId', 'shopId', 'limit', 'offset']) {
        if (query.getAll(key).length > 1) {
          throw new InventoryLedgerError('INVALID_LEDGER_FILTER', 400, 'Ledger filters must not be repeated.');
        }
      }
      const readPageValue = (raw: string | undefined, fallback: number, min: number, max: number) => {
        if (raw === undefined) return fallback;
        const value = Number(raw);
        if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < min || value > max) {
          throw new InventoryLedgerError('INVALID_LEDGER_PAGINATION', 400, 'Ledger limit must be 1-200 and offset 0-10000.');
        }
        return value;
      };
      const limit = readPageValue(q.limit, 50, 1, 200);
      const offset = readPageValue(q.offset, 0, 0, 10000);
      const scopeShopIds = shopScope(claims);
      const shopId = q.shopId?.trim() || undefined;
      if (q.shopId !== undefined && (!shopId || shopId.length > 256)) {
        throw new InventoryLedgerError('INVALID_LEDGER_FILTER', 400, 'Provide a valid shop identifier.');
      }

      const rows = await deps.ledgerService.listStockLedger(db, {
        sku: q.sku?.trim() || undefined,
        movementType: q.movementType?.trim() || undefined,
        batchId: q.batchId?.trim() || undefined,
        poolId: q.poolId?.trim() || undefined,
        shopId,
        scopeShopIds,
        limit,
        offset,
        includeNextPage: true,
      });
      // Read at most one extra row; do not run a global COUNT to populate pagination.
      const hasMore = rows.length > limit;
      const nextOffset = hasMore && offset + limit <= 10000 ? offset + limit : null;
      const response = createSuccessResponse(rows.slice(0, limit));
      return c.json({
        ...response,
        meta: {
          ...response.meta,
          ledgerScope: scopeShopIds === null ? 'GLOBAL' : 'SHOP_SCOPED',
          balanceScope: scopeShopIds === null ? 'GLOBAL_SKU' : 'REDACTED',
          ledgerPage: { limit, offset, hasMore, nextOffset, limitReached: hasMore && nextOffset === null },
        },
      });
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // GET /warnings — Reorder Point (ROP) & low stock alerts
  routes.get('/warnings', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      deps.enforceRbac(c, { allowedRoles: VIEW_ROLES });
      const db = getDb(c);

      const warnings = await deps.ledgerService.getRopWarnings(db);
      return c.json(createSuccessResponse(warnings));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // ==============================================================================
  // Import Orders (Purchase Orders) Endpoints
  // ==============================================================================

  // GET /import-orders — list POs
  routes.get('/import-orders', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      deps.enforceRbac(c, { allowedRoles: VIEW_ROLES });
      const db = getDb(c);
      const q = c.req.query();

      const pos = await deps.ledgerService.listPurchaseOrders(db, {
        status: q.status?.trim() || undefined,
        limit: q.limit ? parseInt(q.limit, 10) : undefined,
        offset: q.offset ? parseInt(q.offset, 10) : undefined,
      });

      return c.json(createSuccessResponse(pos));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // POST /import-orders — create PO
  routes.post('/import-orders', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      deps.enforceRbac(c, { allowedRoles: MUTATE_ROLES });
      const db = getDb(c);
      const body = await c.req.json();

      const result = await deps.ledgerService.createPurchaseOrder(db, {
        ...body,
        operatorId: claims.sub,
      });

      return c.json(createSuccessResponse(result));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // POST /import-orders/:id/confirm — receive PO and atomically increase stock
  routes.post('/import-orders/:id/confirm', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      deps.enforceRbac(c, { allowedRoles: MUTATE_ROLES });
      const db = getDb(c);
      const poId = c.req.param('id');
      const body = (await c.req.json().catch(() => ({}))) || {};

      const result = await deps.ledgerService.receivePurchaseOrder(db, {
        poId,
        operatorId: claims.sub,
        poolId: body.poolId,
        receiptId: body.receiptId,
        items: body.items,
      });

      return c.json(createSuccessResponse(result));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // POST /po/receipt — direct PO receipt from modal (creates missing PO idempotently and receives into poolId if given)
  routes.post('/po/receipt', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      deps.enforceRbac(c, { allowedRoles: MUTATE_ROLES });
      const db = getDb(c);
      const body = (await c.req.json().catch(() => ({}))) || {};

      const result = await deps.ledgerService.receiveQuickPoReceipt(db, {
        poId: body.poId,
        supplierName: body.supplierName,
        operatorId: claims.sub,
        poolId: body.poolId,
        receiptId: body.receiptId,
        items: body.items,
      });

      return c.json(createSuccessResponse(result));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // ==============================================================================
  // Warehouse Locations Endpoints
  // ==============================================================================

  // GET /locations — list warehouse locations
  routes.get('/locations', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      deps.enforceRbac(c, { allowedRoles: VIEW_ROLES });
      const db = getDb(c);

      const locations = await deps.ledgerService.listLocations(db);
      return c.json(createSuccessResponse(locations));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // POST /locations — upsert location
  routes.post('/locations', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      deps.enforceRbac(c, { allowedRoles: MUTATE_ROLES });
      const db = getDb(c);
      const body = await c.req.json();

      const result = await deps.ledgerService.upsertLocation(db, body);
      return c.json(createSuccessResponse(result));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // ==============================================================================
  // Channel SKU Mappings & Sync Endpoints
  // ==============================================================================

  // Draft pool configuration. Never consumed by the current order lifecycle.
  const poolService = new InventoryPoolService();
  const poolRequest = async (c: InventoryContext, run: (db:D1Database, actor:string)=>Promise<unknown>) => {
    c.header('Cache-Control','no-store');
    try {
      const claims=requireClaims(c);
      if(!claims) return unauthorized(c);
      deps.enforceRbac(c,{allowedRoles:['ADMIN']});
      return c.json(createSuccessResponse(await run(getDb(c),claims.sub)));
    } catch(err) { return fail(c,deps,err); }
  };
  // Catalog is reference data. Only the server-resolved connector may supply a sync page.
  routes.get('/catalog', c=>poolRequest(c,db=>{
    const q=c.req.query();
    return skuMappingService.listCatalogVariants(db,{
      channel:q.channel,shopId:q.shopId,afterItemId:q.afterItemId,afterVariantId:q.afterVariantId,
      includeStale: q.includeStale === 'false' || q.includeStale === '0' ? false : true,
      limit:q.limit===undefined?undefined:Number(q.limit),
      search:q.search,
      mappingState:q.mappingState,
    });
  }));
  routes.post('/catalog/retire-stale', c=>poolRequest(c,async(db,actor)=>
    skuMappingService.retireStaleCatalogVariants(db,await c.req.json().catch(()=>null),actor)
  ));
  routes.get('/catalog/checkpoint', c=>poolRequest(c,db=>{
    const q=c.req.query();
    return skuMappingService.getCatalogCheckpoint(db,{channel:q.channel,shopId:q.shopId});
  }));
  routes.post('/catalog/sync-page', c=>poolRequest(c,async (db,actor)=>{
    const raw=await c.req.json().catch(()=>null);
    const invalid=()=>{throw new RecipeValidationError('CATALOG_SYNC_INVALID','Provide channel, shopId, expectedRevision and optional restart.');};
    if(!raw||typeof raw!=='object'||Array.isArray(raw)||
      Object.keys(raw).some(k=>!['channel','shopId','expectedRevision','restart'].includes(k)))invalid();
    const {channel,shopId,expectedRevision,restart}=raw;
    if(!['shopee','lazada','tiktok'].includes(channel)||typeof shopId!=='string'||!shopId||
      shopId!==shopId.trim()||shopId.length>256||!Number.isSafeInteger(expectedRevision)||
      expectedRevision<0||expectedRevision>=Number.MAX_SAFE_INTEGER||
      (restart!==undefined&&typeof restart!=='boolean'))invalid();
    // Never fall back to TikTok partner OAuth; the authorized browser route is a separate path.
    if(channel==='tiktok')throw new RecipeValidationError('TIKTOK_CATALOG_BRIDGE_REQUIRED','Use the authorized Seller Center catalog transport.',503);
    const checkpoint=await skuMappingService.getCatalogCheckpoint(db,{channel,shopId});
    if(checkpoint.revision!==expectedRevision)
      throw new RecipeValidationError('CATALOG_CHECKPOINT_CONFLICT','Reload the catalog checkpoint before retrying.',409);
    if(checkpoint.completed!==Boolean(restart))
      throw new RecipeValidationError('CATALOG_RESTART_REQUIRED','Restart only after a completed catalog scan.',409);
    if(!deps.connectorRegistry||!deps.resolveCatalogAuth||!deps.connectorRegistry.has(channel))
      throw new RecipeValidationError('CATALOG_CONNECTOR_UNAVAILABLE','Catalog connector is not configured.',503);
    const connector=deps.connectorRegistry.resolve(channel);
    if(!connector.fetchProducts)throw new RecipeValidationError('CATALOG_CONNECTOR_UNAVAILABLE','Catalog read is unsupported.',503);
    let page: NormalizedProductPage;
    try{
      const auth=await deps.resolveCatalogAuth(c,{channel,shopId});
      if(auth.channelId!==channel||auth.shopId!==shopId||auth.credentials.channelId!==channel||auth.credentials.shopId!==shopId)
        throw new Error('CATALOG_AUTH_IDENTITY_MISMATCH');
      page=await connector.fetchProducts(auth,checkpoint.nextCursor??undefined);
    }catch{
      // Provider errors can contain signed URLs; never return their raw messages.
      throw new RecipeValidationError('CATALOG_PROVIDER_READ_FAILED','Could not read this shop catalog. Check the connection and retry the same checkpoint.',503);
    }
    if(page?.channelId!==channel||page?.shopId!==shopId)
      throw new RecipeValidationError('CATALOG_PROVIDER_IDENTITY_MISMATCH','Catalog response does not match the selected shop.',409);
    const saved=await skuMappingService.saveCatalogPage(db,page,{
      operationId:'catalog-page:'+String(expectedRevision+1),expectedRevision,cursor:checkpoint.nextCursor,
    });
    let autoActivated:Awaited<ReturnType<typeof skuMappingService.autoActivateCatalogPageMappings>>|null=null;
    if(page.products.length>0&&!saved.replayed){
      try{
        autoActivated=await skuMappingService.autoActivateCatalogPageMappings(db,channel,shopId,page.products,actor);
      }catch{
        // Auto-activation is additive; never fail a committed catalog page save.
      }
    }
    return {...saved,autoActivated};
  }));
  routes.post('/pool-recipes/preview', c=>poolRequest(c,async db=>poolService.previewRecipeForPool(db,await c.req.json().catch(()=>null))));
  routes.get('/stock-alerts', c=>poolRequest(c,db=>{
    const q=c.req.query();
    return deps.ledgerService.listStockAlerts(db,{after:q.after,limit:q.limit===undefined?undefined:Number(q.limit)});
  }));
  routes.put('/stock-alerts', c=>poolRequest(c,async db=>deps.ledgerService.updateStockAlertThreshold(db,await c.req.json().catch(()=>null))));
  routes.get('/pools', c=>poolRequest(c,db=>{
    const q=c.req.query();
    return poolService.listPools(db,{
      after:q.after,
      limit:q.limit===undefined?undefined:Number(q.limit),
      includeArchived: q.includeArchived === 'true' || q.includeArchived === '1',
    });
  }));
  routes.post('/pools', c=>poolRequest(c,async(db,actor)=>poolService.createPool(db,await c.req.json().catch(()=>null),actor)));
  routes.patch('/pools/:poolId', c=>poolRequest(c,async(db,actor)=>poolService.renamePool(db,c.req.param('poolId'),await c.req.json().catch(()=>null),actor)));
  routes.post('/pools/:poolId/archive', c=>poolRequest(c,async(db,actor)=>poolService.archivePool(db,c.req.param('poolId'),actor)));
  routes.get('/pool-allocations', c=>poolRequest(c,db=>poolService.getAllocation(db,c.req.query('masterSku'))));
  routes.post('/pool-transfers', c=>poolRequest(c,async(db,actor)=>poolService.transfer(db,await c.req.json().catch(()=>null),actor)));
  routes.get('/shop-pool-assignments', c=>poolRequest(c,db=>poolService.getAssignment(db,c.req.query())));
  routes.put('/shop-pool-assignments', c=>poolRequest(c,async(db,actor)=>poolService.assignShop(db,await c.req.json().catch(()=>null),actor)));
  const parseReadinessPolicy = (c: InventoryContext): PoolActivationPolicy | undefined => {
    const q = c.req.query();
    const parseJsonParam = (raw: string, field: string): unknown => {
      try {
        return JSON.parse(raw);
      } catch {
        throw new InventoryLedgerError('INVALID_POOL_INPUT', 400, `${field} query parameter must be valid JSON.`);
      }
    };
    if (q.policy !== undefined) {
      return parseJsonParam(q.policy, 'policy') as PoolActivationPolicy;
    }
    const ackQueries = c.req.queries('acknowledgedCaseCollisionKeys');
    const hasAny =
      q.allowSharedResidual !== undefined ||
      q.sharedResidualApprovedShops !== undefined ||
      q.intentionallyDisabledVariants !== undefined ||
      (ackQueries !== undefined && ackQueries.length > 0);
    if (!hasAny) return undefined;

    const policy: Record<string, unknown> = {};
    if (q.allowSharedResidual !== undefined) {
      if (q.allowSharedResidual === 'true' || q.allowSharedResidual === '1') {
        policy.allowSharedResidual = true;
      } else if (q.allowSharedResidual === 'false' || q.allowSharedResidual === '0') {
        policy.allowSharedResidual = false;
      } else {
        throw new InventoryLedgerError('INVALID_POOL_INPUT', 400, 'allowSharedResidual query parameter must be true or false.');
      }
    }
    if (q.sharedResidualApprovedShops !== undefined) {
      policy.sharedResidualApprovedShops = parseJsonParam(q.sharedResidualApprovedShops, 'sharedResidualApprovedShops');
    }
    if (q.intentionallyDisabledVariants !== undefined) {
      policy.intentionallyDisabledVariants = parseJsonParam(q.intentionallyDisabledVariants, 'intentionallyDisabledVariants');
    }
    if (ackQueries !== undefined && ackQueries.length > 0) {
      if (ackQueries.length === 1 && ackQueries[0].trim().startsWith('[')) {
        policy.acknowledgedCaseCollisionKeys = parseJsonParam(ackQueries[0], 'acknowledgedCaseCollisionKeys');
      } else {
        policy.acknowledgedCaseCollisionKeys = ackQueries;
      }
    }
    return policy as PoolActivationPolicy;
  };
  routes.get('/pool-runtime/readiness', c=>poolRequest(c,db=>poolService.checkActivationReadiness(db,parseReadinessPolicy(c))));
  routes.post('/pool-runtime/activate', c=>poolRequest(c,async(db,actor)=>poolService.activatePoolRuntime(db,await c.req.json().catch(()=>null),actor)));


  // Recipe versions & activation (ADMIN-only).
  routes.get('/recipes', async (c) => {
    c.header('Cache-Control', 'no-store');
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      deps.enforceRbac(c, { allowedRoles: ['ADMIN'] });
      const q = c.req.query();
      if (q.version !== undefined && !/^[1-9][0-9]*$/.test(q.version)) {
        throw new RecipeValidationError('INVALID_RECIPE_VERSION', 'version must be a positive integer.');
      }
      const db = getDb(c);
      const recipe = await skuMappingService.getVariantRecipe(db, q,
        q.version === undefined ? undefined : Number(q.version));
      const active = await skuMappingService.getActiveVariantRecipe(db, q).catch(() => null);
      const flags = await skuMappingService.getCatalogVariantFlags(db, q);
      const isActive = Boolean(recipe && active && active.recipeVersionId === recipe.id);
      const unlinkedManually = !isActive && flags.manualUnlinkAt !== null;
      return c.json(createSuccessResponse({
        recipe,
        state: isActive ? 'ACTIVE' : unlinkedManually ? 'PENDING_MAPPING' : recipe ? 'DRAFT' : 'PENDING_MAPPING',
        activeVersion: active?.version ?? null,
        activeRecipeVersionId: active?.recipeVersionId ?? null,
        latestVersion: recipe?.version ?? 0,
        unlinkedManually,
        manualUnlinkAt: unlinkedManually ? flags.manualUnlinkAt : null,
        matchedMasterSku: flags.matchedMasterSku,
      }));
    } catch (err) { return fail(c, deps, err); }
  });

  routes.post('/recipes', async (c) => {
    c.header('Cache-Control', 'no-store');
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      deps.enforceRbac(c, { allowedRoles: ['ADMIN'] });
      const body = await c.req.json().catch(() => null);
      const result = await skuMappingService.saveVariantRecipe(getDb(c), body, claims.sub);
      return c.json(createSuccessResponse(result), result.replayed ? 200 : 201);
    } catch (err) { return fail(c, deps, err); }
  });

  routes.post('/recipes/activate', c=>poolRequest(c,async(db,actor)=>
    skuMappingService.activateVariantRecipe(db,await c.req.json().catch(()=>null),actor)
  ));

  routes.post('/recipes/unlink', c=>poolRequest(c,async(db,actor)=>
    skuMappingService.unlinkVariantRecipe(db,await c.req.json().catch(()=>null),actor)
  ));

  routes.post('/recipes/auto-activate-exact', c=>poolRequest(c,async(db,actor)=>
    skuMappingService.autoActivateExactCatalogMappings(db,await c.req.json().catch(()=>({})),actor)
  ));


  // POST /recipes/preview — admin-only read of canonical total stock, never a reservation.
  routes.post('/recipes/preview', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      deps.enforceRbac(c, { allowedRoles: ['ADMIN'] });
      const body = await c.req.json().catch(() => null);
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new RecipeValidationError('INVALID_RECIPE_BODY', 'A recipe object is required.');
      }
      if (body.poolId !== undefined || body.shopId !== undefined ||
          (body.scope !== undefined && body.scope !== 'TOTAL')) {
        throw new RecipeValidationError('POOL_PREVIEW_NOT_READY', 'Only total physical stock preview is available.');
      }
      const result = await skuMappingService.previewRecipe(getDb(c), body.components, body.requestedSets);
      c.header('Cache-Control', 'no-store');
      return c.json(createSuccessResponse(result));
    } catch (err) {
      if (err instanceof RecipeValidationError) {
        return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, err.message, { inventoryCode: err.code }), 400);
      }
      return fail(c, deps, err);
    }
  });

  // GET /mappings — list SKU mappings
  routes.get('/mappings', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      deps.enforceRbac(c, { allowedRoles: VIEW_ROLES });
      const db = getDb(c);
      const q = c.req.query();

      const result = await skuMappingService.listMappings(db, {
        tenantId: q.tenantId?.trim() || undefined,
        shopId: q.shopId?.trim() || undefined,
        channel: q.channel?.trim() || undefined,
        masterSku: q.masterSku?.trim() || undefined,
        limit: q.limit ? parseInt(q.limit, 10) : undefined,
        offset: q.offset ? parseInt(q.offset, 10) : undefined,
      });

      return c.json(createSuccessResponse(result));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // POST /mappings — upsert SKU mapping
  routes.post('/mappings', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      deps.enforceRbac(c, { allowedRoles: MUTATE_ROLES });
      const db = getDb(c);
      const body = await c.req.json();

      await skuMappingService.upsertMapping(db, body);
      return c.json(createSuccessResponse({ success: true }));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // POST /sync-channels — capability-aware channel stock sync
  routes.post('/sync-channels', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      deps.enforceRbac(c, { allowedRoles: MUTATE_ROLES });
      const db = getDb(c);
      const body = (await c.req.json().catch(() => ({}))) || {};

      const registry = deps.connectorRegistry ?? ({} as any);
      const result = await inventoryService.syncChannels(db, registry, body);

      return c.json(createSuccessResponse(result));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // ==============================================================================
  // Slice R7: Marketplace Catalog -> Core Physical Stock Baseline Sync
  // ==============================================================================

  routes.post('/marketplace-stock/refresh-catalog', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      deps.enforceRbac(c, { allowedRoles: ADMIN_ROLES });
      const db = getDb(c);
      await marketplaceStockSyncService.assertMarketplacePullAllowed(db);

      const body = ((await c.req.json().catch(() => ({}))) || {}) as Record<string, unknown>;
      const filterChannel = typeof body.channel === 'string' && body.channel.trim() ? body.channel.trim().toLowerCase() : null;
      const filterShopId = typeof body.shopId === 'string' && body.shopId.trim() ? body.shopId.trim() : null;
      const serverNow = Date.now();
      const parsedMin = Number(body.minUpdatedAt);
      const minUpdatedAt = Number.isFinite(parsedMin) && parsedMin > 0 ? Math.min(Math.trunc(parsedMin), serverNow) : serverNow;
      const parsedBudget = Number(body.maxSubrequests);
      const maxSubrequests = Number.isFinite(parsedBudget) ? Math.min(30, Math.max(8, Math.trunc(parsedBudget))) : 24;

      const shops =
        (
          await db
            .prepare(
              `SELECT shop_id, shop_name, channel, auth_status, environment, access_token, refresh_token
               FROM shops
               WHERE COALESCE(auth_status, 'ACTIVE') = 'ACTIVE'
                 AND LOWER(COALESCE(environment, 'live')) <> 'test'
               ORDER BY channel, shop_id`
            )
            .all<{
              shop_id: string;
              shop_name: string | null;
              channel: string;
              auth_status: string | null;
              environment: string | null;
              access_token: string | null;
              refresh_token: string | null;
            }>()
        ).results ?? [];

      const shopOutcomes: Array<{
        channel: string;
        shopId: string;
        shopName: string;
        status: 'FRESH' | 'PARTIAL' | 'COMPLETED' | 'QUEUED_BRIDGE' | 'BRIDGE_OFFLINE' | 'UNSUPPORTED' | 'ERROR';
        completed: boolean;
        pagesFetched: number;
        variantsSaved: number;
        updatedAt: number | null;
        error?: string;
      }> = [];

      let subrequestsUsed = 0;
      let hasMore = false;
      let totalPagesFetched = 0;
      let totalVariantsSaved = 0;
      const tiktokQueue = new TikTokRemoteQueueService();

      for (const shop of shops) {
        const ch = String(shop.channel || '').trim().toLowerCase();
        const sid = String(shop.shop_id || '').trim();
        const shopName = String(shop.shop_name || sid);
        if (!ch || !sid) continue;
        if (filterChannel && ch !== filterChannel) continue;
        if (filterShopId && sid !== filterShopId) continue;

        if (ch === 'tiktok') {
          let bridgeSess: { status?: string; last_heartbeat_at?: number | null } | null = null;
          try {
            bridgeSess = await db
              .prepare('SELECT status, last_heartbeat_at FROM tiktok_bridge_sessions WHERE shop_id = ? LIMIT 1;')
              .bind(sid)
              .first<{ status?: string; last_heartbeat_at?: number | null }>();
          } catch {
            bridgeSess = null;
          }
          const isOnline =
            bridgeSess?.status === 'CONNECTED_VERIFIED' &&
            Number(bridgeSess?.last_heartbeat_at || 0) > 0 &&
            Date.now() - Number(bridgeSess?.last_heartbeat_at || 0) <= 5 * 60_000;
          let cp = await skuMappingService.getCatalogCheckpoint(db, { channel: ch, shopId: sid }).catch(() => ({
            channel: ch,
            shopId: sid,
            revision: 0,
            nextCursor: null,
            completed: false,
            updatedAt: null,
          }));
          if (cp.completed && cp.updatedAt && cp.updatedAt >= minUpdatedAt) {
            shopOutcomes.push({
              channel: ch,
              shopId: sid,
              shopName,
              status: 'FRESH',
              completed: true,
              pagesFetched: 0,
              variantsSaved: 0,
              updatedAt: cp.updatedAt,
            });
            continue;
          }
          if (!isOnline) {
            shopOutcomes.push({
              channel: ch,
              shopId: sid,
              shopName,
              status: 'BRIDGE_OFFLINE',
              completed: Boolean(cp.completed),
              pagesFetched: 0,
              variantsSaved: 0,
              updatedAt: cp.updatedAt,
            });
            continue;
          }
          try {
            await tiktokQueue.enqueueCommand(db, {
              shopId: sid,
              type: 'SYNC_CATALOG',
              restart: Boolean(cp.completed),
              maxPages: 10,
              requestedBy: claims.sub,
              requestedFrom: 'marketplace-stock-refresh',
              now: Date.now(),
            });
          } catch (qErr: any) {
            if (String(qErr?.code || '') !== 'COMMAND_ALREADY_ACTIVE') {
              shopOutcomes.push({
                channel: ch,
                shopId: sid,
                shopName,
                status: 'ERROR',
                completed: Boolean(cp.completed),
                pagesFetched: 0,
                variantsSaved: 0,
                updatedAt: cp.updatedAt,
                error: String(qErr?.code || 'TIKTOK_QUEUE_FAILED'),
              });
              continue;
            }
          }
          shopOutcomes.push({
            channel: ch,
            shopId: sid,
            shopName,
            status: 'QUEUED_BRIDGE',
            completed: false,
            pagesFetched: 0,
            variantsSaved: 0,
            updatedAt: cp.updatedAt,
          });
          continue;
        }

        if (ch !== 'shopee' && ch !== 'lazada') continue;
        if (!deps.connectorRegistry || !deps.resolveCatalogAuth || !deps.connectorRegistry.has(ch)) {
          shopOutcomes.push({
            channel: ch,
            shopId: sid,
            shopName,
            status: 'UNSUPPORTED',
            completed: false,
            pagesFetched: 0,
            variantsSaved: 0,
            updatedAt: null,
          });
          continue;
        }
        const connector = deps.connectorRegistry.resolve(ch);
        if (!connector.fetchProducts) {
          shopOutcomes.push({
            channel: ch,
            shopId: sid,
            shopName,
            status: 'UNSUPPORTED',
            completed: false,
            pagesFetched: 0,
            variantsSaved: 0,
            updatedAt: null,
          });
          continue;
        }

        let cp = await skuMappingService.getCatalogCheckpoint(db, { channel: ch, shopId: sid });
        if (cp.completed && cp.updatedAt && cp.updatedAt >= minUpdatedAt) {
          shopOutcomes.push({
            channel: ch,
            shopId: sid,
            shopName,
            status: 'FRESH',
            completed: true,
            pagesFetched: 0,
            variantsSaved: 0,
            updatedAt: cp.updatedAt,
          });
          continue;
        }

        const pageCost = ch === 'shopee' ? 12 : 2;
        if (subrequestsUsed > 0 && subrequestsUsed + pageCost > maxSubrequests) {
          hasMore = true;
          shopOutcomes.push({
            channel: ch,
            shopId: sid,
            shopName,
            status: 'PARTIAL',
            completed: false,
            pagesFetched: 0,
            variantsSaved: 0,
            updatedAt: cp.updatedAt,
          });
          continue;
        }

        let pagesFetched = 0;
        let variantsSaved = 0;
        let errored = false;
        let safeErr = '';

        try {
          const auth = await deps.resolveCatalogAuth(c, { channel: ch, shopId: sid });
          if (
            auth.channelId !== ch ||
            auth.shopId !== sid ||
            auth.credentials.channelId !== ch ||
            auth.credentials.shopId !== sid
          ) {
            throw new Error('CATALOG_AUTH_IDENTITY_MISMATCH');
          }
          for (let pageGuard = 0; pageGuard < 8; pageGuard++) {
            if (subrequestsUsed > 0 && subrequestsUsed + pageCost > maxSubrequests) {
              break;
            }
            const cursor = cp.completed ? null : cp.nextCursor;
            const page = await connector.fetchProducts(auth, cursor ?? undefined);
            if (page?.channelId !== ch || page?.shopId !== sid) {
              throw new Error('CATALOG_PROVIDER_IDENTITY_MISMATCH');
            }
            subrequestsUsed += pageCost;
            const saved = await skuMappingService.saveCatalogPage(db, page, {
              operationId: `catalog-page:${cp.revision + 1}`,
              expectedRevision: cp.revision,
              cursor,
            });
            pagesFetched++;
            totalPagesFetched++;
            variantsSaved += page.products.length;
            totalVariantsSaved += page.products.length;
            if (page.products.length > 0) {
              try {
                await skuMappingService.autoActivateCatalogPageMappings(db, ch, sid, page.products, claims.sub);
              } catch {
                // Non-fatal
              }
            }
            cp = {
              channel: ch,
              shopId: sid,
              revision: saved.revision,
              nextCursor: saved.nextCursor,
              completed: saved.completed,
              updatedAt: Date.now(),
            };
            if (saved.completed) break;
          }
        } catch (err: any) {
          errored = true;
          const msg = String(err?.message || err || 'CATALOG_REFRESH_FAILED');
          if (/401|auth|token|unauthorized/i.test(msg)) safeErr = 'AUTH_EXPIRED_OR_INVALID';
          else if (/429|rate_limit|too_many/i.test(msg)) safeErr = 'RATE_LIMITED';
          else if (/subrequest/i.test(msg)) safeErr = 'SUBREQUEST_LIMIT';
          else safeErr = String(err?.code || 'CATALOG_PROVIDER_READ_FAILED');
        }

        if (errored) {
          shopOutcomes.push({
            channel: ch,
            shopId: sid,
            shopName,
            status: 'ERROR',
            completed: Boolean(cp.completed),
            pagesFetched,
            variantsSaved,
            updatedAt: cp.updatedAt,
            error: safeErr,
          });
        } else {
          const doneNow = Boolean(cp.completed && cp.updatedAt && cp.updatedAt >= minUpdatedAt);
          if (!doneNow) hasMore = true;
          shopOutcomes.push({
            channel: ch,
            shopId: sid,
            shopName,
            status: doneNow ? 'COMPLETED' : 'PARTIAL',
            completed: doneNow,
            pagesFetched,
            variantsSaved,
            updatedAt: cp.updatedAt,
          });
        }
      }

      c.header('Cache-Control', 'no-store');
      return c.json(
        createSuccessResponse({
          minUpdatedAt,
          anchorUpdatedAt: minUpdatedAt,
          hasMore,
          totalPagesFetched,
          totalVariantsSaved,
          subrequestsUsed,
          shops: shopOutcomes,
        })
      );
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  routes.post('/marketplace-stock/preview', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      deps.enforceRbac(c, { allowedRoles: ADMIN_ROLES });
      const db = getDb(c);
      const body = ((await c.req.json().catch(() => ({}))) || {}) as Record<string, unknown>;
      if (body.freshWindowMs !== undefined && typeof body.freshWindowMs !== 'number') {
        throw new InventoryLedgerError('INVALID_FRESHNESS_OVERRIDE', 400, 'freshWindowMs must be an integer.');
      }
      if (body.maxObservationAgeMs !== undefined && typeof body.maxObservationAgeMs !== 'number') {
        throw new InventoryLedgerError('INVALID_FRESHNESS_OVERRIDE', 400, 'maxObservationAgeMs must be an integer.');
      }
      const result = await marketplaceStockSyncService.previewMarketplaceStockSync(db, {
        createMissingSkus: body.createMissingSkus !== false,
        freshWindowMs: body.freshWindowMs,
        maxObservationAgeMs: body.maxObservationAgeMs,
      });
      c.header('Cache-Control', 'no-store');
      return c.json(createSuccessResponse(result));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  routes.post('/marketplace-stock/apply', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      deps.enforceRbac(c, { allowedRoles: ADMIN_ROLES });
      const db = getDb(c);
      const body = ((await c.req.json().catch(() => null)) || null) as Record<string, unknown> | null;
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new InventoryLedgerError('INVALID_INPUT', 400, 'Apply payload must be a JSON object.');
      }
      if (body.freshWindowMs !== undefined && typeof body.freshWindowMs !== 'number') {
        throw new InventoryLedgerError('INVALID_FRESHNESS_OVERRIDE', 400, 'freshWindowMs must be an integer.');
      }
      if (body.maxObservationAgeMs !== undefined && typeof body.maxObservationAgeMs !== 'number') {
        throw new InventoryLedgerError('INVALID_FRESHNESS_OVERRIDE', 400, 'maxObservationAgeMs must be an integer.');
      }
      const result = await marketplaceStockSyncService.applyMarketplaceStockSync(db, {
        confirmed: body.confirmed === true,
        previewToken: typeof body.previewToken === 'string' ? body.previewToken : '',
        createMissingSkus: body.createMissingSkus !== false,
        freshWindowMs: body.freshWindowMs,
        maxObservationAgeMs: body.maxObservationAgeMs,
        batchId: typeof body.batchId === 'string' ? body.batchId : undefined,
        operatorId: claims.sub,
        skuMappingService,
      });
      return c.json(createSuccessResponse(result));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  return routes;
}
