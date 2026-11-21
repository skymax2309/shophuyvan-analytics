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
import {
  createErrorResponse,
  createSuccessResponse,
  StandardErrorCodes,
} from '../../../../../packages/contracts/api-envelope.contract.ts';
import { InventoryLedgerError } from './inventory-ledger.service.ts';
import type { InventoryLedgerService, ProductStatusTab } from './inventory-ledger.service.ts';
import type { InventoryService } from './inventory.service.ts';
import type { SkuMappingService } from './sku-mapping.service.ts';

export type InventoryRouteVariables = { staffClaims?: StaffJwtClaims };
type InventoryContext = Context<{ Bindings: CloudflareEnv; Variables: InventoryRouteVariables }>;

export interface InventoryRouteDeps {
  readonly ledgerService: InventoryLedgerService;
  readonly inventoryService?: InventoryService;
  readonly skuMappingService?: SkuMappingService;
  readonly connectorRegistry?: ConnectorRegistry;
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

function unauthorized(c: InventoryContext): Response {
  return c.json(
    createErrorResponse(StandardErrorCodes.UNAUTHORIZED, 'Inventory operations require an authenticated staff session.'),
    401
  );
}

function fail(c: InventoryContext, deps: InventoryRouteDeps, err: unknown): Response {
  if (err instanceof InventoryLedgerError) {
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

      return c.json(createSuccessResponse(result));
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
  // Bulk Adjustments Endpoints
  // ==============================================================================

  // POST /bulk-update/preview — mathematical preview
  routes.post('/bulk-update/preview', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      deps.enforceRbac(c, { allowedRoles: VIEW_ROLES });
      const db = getDb(c);
      const body = await c.req.json();

      const preview = await deps.ledgerService.previewBulkAdjust(db, {
        ...body,
        operatorId: claims.sub,
      });

      return c.json(createSuccessResponse(preview));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // POST /bulk-update/apply — confirmed apply
  routes.post('/bulk-update/apply', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      deps.enforceRbac(c, { allowedRoles: ADMIN_ROLES });
      const db = getDb(c);
      const body = await c.req.json();

      const result = await deps.ledgerService.applyBulkAdjust(db, {
        ...body,
        operatorId: claims.sub,
      });

      return c.json(createSuccessResponse(result));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // POST /bulk-update/rollback — idempotent rollback
  routes.post('/bulk-update/rollback', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      deps.enforceRbac(c, { allowedRoles: ADMIN_ROLES });
      const db = getDb(c);
      const body = await c.req.json();

      const result = await deps.ledgerService.rollbackBulkAdjust(db, body.batchId, claims.sub);
      return c.json(createSuccessResponse(result));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // ==============================================================================
  // Ledger & ROP Warnings Endpoints
  // ==============================================================================

  // GET /ledger — immutable stock movements audit trail
  routes.get('/ledger', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      deps.enforceRbac(c, { allowedRoles: VIEW_ROLES });
      const db = getDb(c);
      const q = c.req.query();

      const rows = await deps.ledgerService.listStockLedger(db, {
        sku: q.sku?.trim() || undefined,
        movementType: q.movementType?.trim() || undefined,
        batchId: q.batchId?.trim() || undefined,
        limit: q.limit ? parseInt(q.limit, 10) : undefined,
        offset: q.offset ? parseInt(q.offset, 10) : undefined,
      });

      return c.json(createSuccessResponse(rows));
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

  return routes;
}
