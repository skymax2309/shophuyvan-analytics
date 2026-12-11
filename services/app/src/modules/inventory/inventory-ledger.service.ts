/**
 * Warehouse Inventory Ledger & Atomic CAS Service (Rule 24, Rule 28)
 *
 * Implements:
 * 1. Single physical stock pool invariant in `inventory` (available = stock - reserved)
 * 2. Immutable `stock_movements_ledger` with idempotency & atomic CAS protection
 * 3. Deterministic order lifecycle hooks (reserve, fulfill, cancel, return)
 * 4. 5-tab product list (ALL, ACTIVE, LOW_STOCK, OUT_OF_STOCK, HIDDEN)
 * 5. Bulk adjust with preview, confirmed apply, and idempotent rollback
 * 6. ROP alerts, Purchase Order receipt with atomic stock import, and warehouse locations CRUD
 */

import { createHash } from 'node:crypto';
import {
  SkuMappingService,
  getInventoryReadRevision,
  bumpInventoryReadRevision,
} from './sku-mapping.service.ts';
import { catalogImageUrl } from '../../../../../packages/contracts/channel-connector.contract.ts';
import type { InventoryEntity } from './inventory.service.ts';
import {
  DEFAULT_INVENTORY_POLICY,
  buildConditionalCostProvenanceUpsertStatement,
  buildCostProvenanceUpsertStatement,
  bumpInventoryCostMutationEpoch,
  hasSystemAuthSettingsTable,
  loadInventoryDefaultsPolicy,
  loadVerifiedZeroCostSkus,
  resolveSkuCostStatus,
  type InventoryDefaultsPolicy,
} from './inventory-defaults.config.ts';
import {
  executeBatchSkuCostUpdate,
  executeMarketplaceReconciliationBatch,
  executeSummarizeObservedPeriod,
  type CanonicalSkuCostUpdateResult,
  type MarketplaceReconciliationWriteResult,
  type ReconciliationCreateItem,
  type ReconciliationUpdateItem,
} from './inventory-reconciliation-writer.ts';

export type StockMovementType =
  | 'RESERVE'
  | 'FULFILL_DEDUCT'
  | 'CANCEL_RELEASE'
  | 'RETURN_RESTOCK'
  | 'MANUAL_EDIT'
  | 'BULK_ADJUST'
  | 'BULK_ROLLBACK'
  | 'IMPORT_RECEIPT';

export type ProductStatusTab = 'ALL' | 'ACTIVE' | 'LOW_STOCK' | 'OUT_OF_STOCK' | 'HIDDEN';

export class InventoryLedgerError extends Error {
  readonly code: string;
  readonly httpStatus: 400 | 403 | 404 | 409 | 500 | 503;

  constructor(code: string, httpStatus: 400 | 403 | 404 | 409 | 500 | 503, message: string) {
    super(`${code}: ${message}`);
    this.name = 'InventoryLedgerError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

let lastCasStamp = 0;

function nextCasTimestamp(prevUpdatedAt: number): number {
  const prev = Number.isFinite(Number(prevUpdatedAt)) ? Math.trunc(Number(prevUpdatedAt)) : 0;
  const next = Math.max(Date.now(), prev + 1, lastCasStamp + 1);
  lastCasStamp = next;
  return next;
}

function getErrorMessage(err: unknown): string {
  if (!err) return '';
  if (typeof err === 'string') return err;
  if (err instanceof Error) {
    const causeMsg = (err as any).cause?.message;
    return causeMsg ? `${err.message} ${String(causeMsg)}` : err.message;
  }
  return String((err as any)?.message ?? err);
}

export function isMissingTableError(err: unknown): boolean {
  return /no such table/i.test(getErrorMessage(err));
}

function isCasSkuNotNullError(err: unknown): boolean {
  return /NOT NULL constraint failed:\s*stock_movements_ledger\.sku/i.test(getErrorMessage(err));
}

function isAuditTargetNotNullError(err: unknown): boolean {
  return /NOT NULL constraint failed:\s*audit_logs\.target_id/i.test(getErrorMessage(err));
}

function isLedgerIdempotencyUniqueError(err: unknown): boolean {
  return /UNIQUE constraint failed:\s*stock_movements_ledger\.idempotency_key/i.test(getErrorMessage(err));
}

function parseFiniteNumber(val: unknown): number | null {
  if (val === undefined || val === null || typeof val === 'boolean') return null;
  if (typeof val === 'string' && val.trim() === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function parseFiniteInteger(val: unknown): number | null {
  const n = parseFiniteNumber(val);
  return n !== null && Number.isInteger(n) ? n : null;
}

function normalizeScopeShopIds(scopeShopIds: unknown): ReadonlyArray<string> | null {
  if (!Array.isArray(scopeShopIds)) return null;
  const cleaned = scopeShopIds.map((s) => String(s).trim()).filter(Boolean);
  if (cleaned.includes('*')) return null;
  return cleaned;
}

const ledgerPoolColumnCache = new WeakSet<object>();
const ledgerReceiptColumnCache = new WeakSet<object>();
const productOwnerImageColumnCache = new WeakSet<object>();
const orderItemsMarketplaceColCache = new WeakSet<object>();

const LIST_PRODUCTS_TAB_COUNTS_TTL_MS = 15_000;
const LIST_PRODUCTS_THUMBNAIL_TTL_MS = 120_000;
const tabCountsCacheByDb = new WeakMap<object, { cachedAt: number; revision: number; row: any }>();
const thumbnailCacheByDb = new WeakMap<
  object,
  Map<string, { resolved: { url: string; source: ProductImageSource } | null; cachedAt: number; revision: number }>
>();

function invalidateInventoryProductReadCaches(db: D1Database, sku?: string): void {
  if (!db || typeof db !== 'object') return;
  const key = db as unknown as object;
  bumpInventoryReadRevision(db);
  bumpInventoryCostMutationEpoch();
  tabCountsCacheByDb.delete(key);
  const thumbMap = thumbnailCacheByDb.get(key);
  if (thumbMap) {
    if (sku) thumbMap.delete(sku);
    else thumbMap.clear();
  }
}

async function hasTableColumnCached(
  db: D1Database,
  table: string,
  column: string,
  cache: WeakSet<object>,
  strictRead = false
): Promise<boolean> {
  if (!db || typeof db !== 'object' || typeof db.prepare !== 'function') return false;
  if (cache.has(db as unknown as object)) return true;
  try {
    const stmt = db.prepare(`PRAGMA table_info(${table})`) as any;
    if (!stmt || typeof stmt.all !== 'function') {
      if (strictRead) throw new Error('Schema read unavailable.');
      return false;
    }
    const res = await stmt.all();
    if (strictRead && (res?.success === false || !Array.isArray(res?.results))) {
      throw new Error('Invalid schema read result.');
    }
    const rows = Array.isArray(res?.results) ? res.results : [];
    const found = rows.some((r: any) => String(r?.name ?? '').trim() === column);
    if (found) cache.add(db as unknown as object);
    return found;
  } catch {
    if (strictRead) throw new InventoryLedgerError('LEDGER_READ_UNAVAILABLE', 503, 'Stock movement history could not be read. Retry later.');
    return false;
  }
}

async function isPoolRuntimeEnabled(db: D1Database): Promise<boolean> {
  if (!db || typeof db !== 'object' || typeof db.prepare !== 'function') return false;
  try {
    const stmt = db.prepare('SELECT enabled FROM inventory_pool_runtime WHERE singleton = 1') as any;
    if (!stmt || typeof stmt.first !== 'function') return false;
    const row = await stmt.first<{ enabled?: number }>();
    return Number(row?.enabled ?? 0) === 1;
  } catch {
    return false;
  }
}

function normalizeTargetPoolId(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string') {
    throw new InventoryLedgerError('INVALID_POOL_INPUT', 400, 'poolId must be a string or null.');
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > 256 || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new InventoryLedgerError('INVALID_POOL_INPUT', 400, 'poolId must be a valid identifier.');
  }
  return trimmed;
}

export function validateOwnerProductImageUrl(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== 'string') {
    throw new InventoryLedgerError('INVALID_IMAGE_URL', 400, 'imageUrl must be a valid HTTPS URL, relative assets/* path, or null.');
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > 2048 || /[\u0000-\u001f\u007f\s\\]/.test(trimmed) || trimmed.includes('..')) {
    throw new InventoryLedgerError('INVALID_IMAGE_URL', 400, 'imageUrl contains invalid characters or path traversal.');
  }
  if (/^\/?assets\/[a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)*$/.test(trimmed)) {
    return trimmed;
  }
  const safeHttps = catalogImageUrl(trimmed);
  if (!safeHttps) {
    throw new InventoryLedgerError('INVALID_IMAGE_URL', 400, 'imageUrl must be a valid HTTPS URL or relative assets/* path.');
  }
  try {
    const parsed = new URL(safeHttps);
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (
      !host ||
      host === 'localhost' ||
      host === '::1' ||
      host.endsWith('.local') ||
      /^(?:127\.|10\.|0\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(host)
    ) {
      throw new InventoryLedgerError('INVALID_IMAGE_URL', 400, 'Local or private network image URLs are not allowed.');
    }
  } catch (err) {
    if (err instanceof InventoryLedgerError) throw err;
    throw new InventoryLedgerError('INVALID_IMAGE_URL', 400, 'Invalid HTTPS image URL.');
  }
  return safeHttps;
}

function computeBulkPreviewToken(payload: {
  shopId: string | null;
  poolId?: string | null;
  attribute: 'stock' | 'selling_price' | 'cost_price';
  rows: ReadonlyArray<{ sku: string; currentValue: number; newValue: number; delta: number }>;
}): string {
  const canonical = JSON.stringify({
    shopId: payload.shopId || null,
    ...(payload.poolId ? { poolId: payload.poolId } : {}),
    attribute: payload.attribute,
    rows: payload.rows.map((r) => ({
      sku: r.sku,
      currentValue: r.currentValue,
      newValue: r.newValue,
      delta: r.delta,
    })),
  });
  return `blkprev_${createHash('sha256').update(canonical, 'utf8').digest('hex').slice(0, 32)}`;
}

export interface StockMovementLedgerEntity {
  readonly id: string;
  readonly idempotency_key: string;
  readonly sku: string;
  readonly shop_id?: string | null;
  readonly order_sn?: string | null;
  readonly batch_id?: string | null;
  readonly pool_id?: string | null;
  readonly movement_type: StockMovementType;
  readonly delta_physical: number;
  readonly delta_reserved: number;
  readonly physical_after: number;
  readonly reserved_after: number;
  readonly operator_id: string;
  readonly note?: string | null;
  readonly created_at: number;
}

export interface AdjustStockAtomicParams {
  readonly idempotencyKey: string;
  readonly sku: string;
  readonly deltaPhysical?: number;
  readonly deltaReserved?: number;
  readonly deltaStock?: number;
  readonly movementType?: StockMovementType | string;
  readonly referenceType?: string;
  readonly referenceId?: string;
  readonly operatorId?: string;
  readonly shopId?: string | null;
  readonly orderSn?: string | null;
  readonly batchId?: string | null;
  readonly poolId?: string | null;
  readonly writeScopeOperation?: 'ADJUST' | 'BULK' | 'IMPORT' | 'POS';
  readonly note?: string | null;
  readonly allowNegativeAvailable?: boolean;
  readonly enforceAvailableNonNegative?: boolean;
  readonly purchaseOrderReceipt?: { readonly receiptId: string; readonly itemId: string };
}

export interface AdjustStockResult {
  readonly id: string;
  readonly ledgerId: string;
  readonly replayed: boolean;
  readonly sku: string;
  readonly poolId?: string | null;
  readonly movementType: StockMovementType;
  readonly deltaPhysical: number;
  readonly deltaReserved: number;
  readonly physicalAfter: number;
  readonly reservedAfter: number;
  readonly availableAfter: number;
  readonly previous_stock: number;
  readonly new_stock: number;
  readonly reserved_delta: number;
}

export interface OrderLifecycleParams {
  readonly channel: string;
  readonly shopId: string;
  readonly orderSn: string;
  readonly items: ReadonlyArray<{ readonly sku: string; readonly quantity: number }>;
  readonly operatorId: string;
  readonly note?: string;
}

export type ProductImageSource =
  | { readonly kind: 'OWNER_OVERRIDE' }
  | {
      readonly kind: 'CATALOG_VARIANT' | 'CATALOG_ITEM';
      readonly channel: string;
      readonly shopId: string;
      readonly itemId: string;
      readonly variantId: string;
      readonly recipeState: 'ACTIVE' | 'DRAFT';
    }
  | {
      readonly kind: 'ORDER_ITEM';
      readonly channel: string;
      readonly shopId: string;
      readonly orderId: string;
      readonly itemId?: string | null;
      readonly variantId?: string | null;
    };

export interface ProductPoolBalanceItem {
  readonly poolId: string;
  readonly poolName: string;
  readonly quantity: number;
}

export interface ActivePoolOption {
  readonly id: string;
  readonly name: string;
}

export interface ProductViewItem extends InventoryEntity {
  readonly owner_image_url?: string | null;
  readonly image_url?: string | null;
  readonly image_source?: ProductImageSource | null;
  readonly pool_balances?: ReadonlyArray<ProductPoolBalanceItem>;
  readonly available_stock: number;
  readonly parent_sku?: string | null;
  readonly variant_name?: string | null;
  readonly category_tag?: string | null;
  readonly status: 'ACTIVE' | 'HIDDEN';
  readonly unit_price: number;
  readonly weight_g: number;
  readonly lead_time_days: number;
  readonly safety_buffer: number;
}

export interface ListProductsParams {
  readonly tab?: ProductStatusTab;
  readonly search?: string;
  readonly categoryTag?: string;
  readonly limit?: number;
  readonly offset?: number;
}

export interface ListProductsResult {
  readonly items: ReadonlyArray<ProductViewItem>;
  readonly activePools?: ReadonlyArray<ActivePoolOption>;
  readonly total: number;
  readonly tabCounts: {
    readonly all: number;
    readonly active: number;
    readonly lowStock: number;
    readonly outOfStock: number;
    readonly hidden: number;
  };
}

export interface UpsertProductInput {
  readonly sku: string;
  readonly productName: string;
  readonly barcode?: string | null;
  readonly shelfLocation?: string;
  readonly stockQuantity?: number;
  readonly minStockAlert?: number;
  readonly costPrice?: number;
  readonly sellingPrice?: number;
  readonly parentSku?: string | null;
  readonly variantName?: string | null;
  readonly categoryTag?: string | null;
  readonly status?: 'ACTIVE' | 'HIDDEN';
  readonly weightG?: number;
  readonly leadTimeDays?: number;
  readonly safetyBuffer?: number;
  readonly createOnly?: boolean;
  readonly operatorId: string;
}

export interface BulkAdjustParams {
  readonly skus: ReadonlyArray<string>;
  readonly attribute: 'stock' | 'selling_price' | 'cost_price';
  readonly operator: 'SET' | 'ADD' | 'SUBTRACT' | 'PERCENT';
  readonly value: number;
  readonly confirmed?: boolean;
  readonly operatorId: string;
  readonly note?: string;
}

export interface BulkAdjustPreviewRow {
  readonly sku: string;
  readonly productName: string;
  readonly currentValue: number;
  readonly newValue: number;
  readonly delta: number;
  readonly warning?: string;
}

export interface RopWarningItem {
  readonly sku: string;
  readonly productName: string;
  readonly availableStock: number;
  readonly minStockAlert: number;
  readonly ropThreshold: number;
  readonly dailySalesVelocity: number;
  readonly leadTimeDays: number;
  readonly safetyBuffer: number;
  readonly suggestedPoQuantity: number;
}

export interface PurchaseOrderItemInput {
  readonly sku: string;
  readonly quantity: number;
  readonly unitCost: number;
}

export interface CreatePurchaseOrderInput {
  readonly supplierName: string;
  readonly items: ReadonlyArray<PurchaseOrderItemInput>;
  readonly expectedDeliveryAt?: number | null;
  readonly operatorId: string;
  readonly note?: string;
}

export class InventoryLedgerService {
  private readonly skuMappingService: SkuMappingService;

  constructor(skuMappingService?: SkuMappingService) {
    this.skuMappingService = skuMappingService ?? new SkuMappingService();
  }

  /**
   * Verifies that Migration 0009 tables (`stock_movements_ledger` & `inventory_products`) exist.
   * Non-SQL test doubles lacking `.first`/`.run` on `SELECT 1` are skipped gracefully.
   */
  async assertMigration0009Ready(db: D1Database): Promise<void> {
    if (!db || typeof db.prepare !== 'function') {
      return;
    }
    const probe = db.prepare('SELECT 1') as any;
    if (!probe || typeof probe.first !== 'function' || typeof probe.run !== 'function') {
      return;
    }
    const masterStmt = db.prepare(
      "SELECT COUNT(*) as cnt FROM sqlite_master WHERE type = 'table' AND name IN ('stock_movements_ledger', 'inventory_products')"
    ) as any;
    if (!masterStmt || typeof masterStmt.first !== 'function') {
      return;
    }
    const row = await masterStmt.first<{ cnt?: number }>();
    if (Number(row?.cnt ?? 0) < 2) {
      throw new InventoryLedgerError(
        'MIGRATION_0009_REQUIRED',
        503,
        'Migration 0009 (stock_movements_ledger & inventory_products) is required before any inventory write operation.'
      );
    }
  }

  private mapLedgerReplay(existing: StockMovementLedgerEntity): AdjustStockResult {
    return {
      id: existing.id,
      ledgerId: existing.id,
      replayed: true,
      sku: existing.sku,
      poolId: existing.pool_id ?? null,
      movementType: existing.movement_type,
      deltaPhysical: existing.delta_physical,
      deltaReserved: existing.delta_reserved,
      physicalAfter: existing.physical_after,
      reservedAfter: existing.reserved_after,
      availableAfter: Math.max(0, existing.physical_after - existing.reserved_after),
      previous_stock: existing.physical_after - existing.delta_physical,
      new_stock: existing.physical_after,
      reserved_delta: existing.delta_reserved,
    };
  }

  private resolveWriteScopeOperation(
    movementType: StockMovementType,
    override?: 'ADJUST' | 'BULK' | 'IMPORT' | 'POS'
  ): 'ADJUST' | 'BULK' | 'IMPORT' | 'POS' {
    if (override) return override;
    if (movementType === 'IMPORT_RECEIPT') return 'IMPORT';
    if (movementType === 'BULK_ADJUST' || movementType === 'BULK_ROLLBACK') return 'BULK';
    return 'ADJUST';
  }

  private async assertPoolWritable(db: D1Database, poolId: string): Promise<void> {
    try {
      const row = await db
        .prepare('SELECT id, archived_at FROM inventory_pools WHERE id = ? LIMIT 1')
        .bind(poolId)
        .first<{ id: string; archived_at?: number | null }>();
      if (!row) {
        throw new InventoryLedgerError('POOL_NOT_FOUND', 404, `Stock pool "${poolId}" not found.`);
      }
      if (row.archived_at !== null && row.archived_at !== undefined) {
        throw new InventoryLedgerError('POOL_ARCHIVED', 409, `Stock pool "${poolId}" is archived.`);
      }
    } catch (err: unknown) {
      if (err instanceof InventoryLedgerError) throw err;
      if (isMissingTableError(err) || /no such column:\s*archived_at/i.test(getErrorMessage(err))) {
        throw new InventoryLedgerError('MIGRATION_0016_REQUIRED', 503, 'Pool storage is not ready.');
      }
      throw err;
    }
  }

  private async readSkuPoolAllocationState(
    db: D1Database,
    sku: string,
    poolId: string | null
  ): Promise<{ totalAllocated: number; poolQty: number; poolCount: number }> {
    try {
      const row = await db
        .prepare(
          `SELECT
            COALESCE(SUM(quantity), 0) AS total_allocated,
            COALESCE(SUM(CASE WHEN pool_id = ? THEN quantity ELSE 0 END), 0) AS pool_qty,
            COUNT(*) AS pool_count
           FROM inventory_pool_draft_balances
           WHERE master_sku = ?`
        )
        .bind(poolId ?? '', sku)
        .first<{ total_allocated?: number; pool_qty?: number; pool_count?: number }>();
      return {
        totalAllocated: Number(row?.total_allocated ?? 0),
        poolQty: poolId === null ? 0 : Number(row?.pool_qty ?? 0),
        poolCount: Number(row?.pool_count ?? 0),
      };
    } catch (err: unknown) {
      if (isMissingTableError(err)) {
        throw new InventoryLedgerError('MIGRATION_0016_REQUIRED', 503, 'Pool balance storage is not ready.');
      }
      throw err;
    }
  }

  private appendPoolBalanceStatements(
    db: D1Database,
    stmts: D1PreparedStatement[],
    poolId: string | null,
    sku: string,
    poolFreeDelta: number
  ): void {
    if (poolId === null || poolFreeDelta === 0) return;
    if (poolFreeDelta > 0) {
      stmts.push(
        db
          .prepare(
            `INSERT INTO inventory_pool_draft_balances(pool_id, master_sku, quantity)
             VALUES (?, ?, ?)
             ON CONFLICT(pool_id, master_sku) DO UPDATE SET quantity = quantity + excluded.quantity;`
          )
          .bind(poolId, sku, poolFreeDelta)
      );
      return;
    }
    const deductQty = -poolFreeDelta;
    stmts.push(
      db
        .prepare(
          `DELETE FROM inventory_pool_draft_balances
           WHERE pool_id = ? AND master_sku = ? AND quantity = ?;`
        )
        .bind(poolId, sku, deductQty)
    );
    stmts.push(
      db
        .prepare(
          `UPDATE inventory_pool_draft_balances
           SET quantity = quantity - ?
           WHERE pool_id = ? AND master_sku = ? AND quantity > ?;`
        )
        .bind(deductQty, poolId, sku, deductQty)
    );
  }

  private async findLedgerByIdempotencyKey(
    db: D1Database,
    cleanIdempotencyKey: string
  ): Promise<StockMovementLedgerEntity | null> {
    try {
    const existing = await db
      .prepare('SELECT * FROM stock_movements_ledger WHERE idempotency_key = ? LIMIT 1')
        .bind(cleanIdempotencyKey)
        .first<StockMovementLedgerEntity>();
      return existing || null;
    } catch (err: unknown) {
      if (isMissingTableError(err)) {
        throw new InventoryLedgerError(
          'MIGRATION_0009_REQUIRED',
          503,
          'Migration 0009 (stock_movements_ledger & inventory_products) is required before any inventory write operation.'
        );
      }
      throw err;
    }
  }

  private async assertShopAndSkuOwnership(
    db: D1Database,
    skus: ReadonlyArray<string>,
    shopId: string | null,
    scopeShopIds: ReadonlyArray<string> | null
  ): Promise<void> {
    if (!shopId && scopeShopIds === null) {
      return;
    }
    if (shopId && scopeShopIds !== null && !scopeShopIds.includes(shopId)) {
      throw new InventoryLedgerError(
        'SHOP_ACCESS_DENIED',
        403,
        `Shop "${shopId}" is not within your authorized shop scope.`
      );
    }
    for (const sku of skus) {
      const mappingsRes = await db
        .prepare('SELECT shop_id FROM sku_channel_mappings WHERE master_sku = ?')
        .bind(sku)
        .all<{ shop_id: string }>();
      const mappedShops = (mappingsRes.results || []).map((m) => String(m.shop_id).trim()).filter(Boolean);
      if (mappedShops.length > 0) {
        if (shopId && !mappedShops.includes(shopId)) {
          throw new InventoryLedgerError(
            'SHOP_ACCESS_DENIED',
            403,
            `SKU "${sku}" does not belong to shop "${shopId}".`
          );
        }
        if (scopeShopIds !== null && !mappedShops.some((s) => scopeShopIds.includes(s))) {
          throw new InventoryLedgerError(
            'SHOP_ACCESS_DENIED',
            403,
            `SKU "${sku}" belongs to shops outside your authorized scope.`
          );
        }
      }
    }
  }

  /**
   * Atomic CAS Stock Adjustment with Idempotency & Immutable Ledger (Rule 24, Rule 28)
   */
  async adjustStockAtomic(
    db: D1Database,
    params: AdjustStockAtomicParams
  ): Promise<AdjustStockResult> {
    const cleanSku = typeof params?.sku === 'string' ? params.sku.trim() : '';
    if (!cleanSku) {
      throw new InventoryLedgerError('INVALID_SKU', 400, 'SKU is required.');
    }
    const cleanIdempotencyKey = typeof params?.idempotencyKey === 'string' ? params.idempotencyKey.trim() : '';
    if (!cleanIdempotencyKey) {
      throw new InventoryLedgerError('INVALID_IDEMPOTENCY_KEY', 400, 'idempotencyKey is required.');
    }

    const rawDeltaPhysical = params.deltaPhysical !== undefined ? params.deltaPhysical : params.deltaStock;
    let deltaPhysical = 0;
    if (rawDeltaPhysical !== undefined) {
      const parsed = parseFiniteInteger(rawDeltaPhysical);
      if (parsed === null) {
        throw new InventoryLedgerError('INVALID_INPUT', 400, 'deltaPhysical must be a finite integer.');
      }
      deltaPhysical = parsed;
    }

    let deltaReserved = 0;
    if (params.deltaReserved !== undefined) {
      const parsed = parseFiniteInteger(params.deltaReserved);
      if (parsed === null) {
        throw new InventoryLedgerError('INVALID_INPUT', 400, 'deltaReserved must be a finite integer.');
      }
      deltaReserved = parsed;
    }

    await this.assertMigration0009Ready(db);

    const targetPoolId = normalizeTargetPoolId(params.poolId);
    const runtimeEnabled = await isPoolRuntimeEnabled(db);
    const hasPoolCol = await hasTableColumnCached(db, 'stock_movements_ledger', 'pool_id', ledgerPoolColumnCache);
    if (typeof targetPoolId === 'string' && !hasPoolCol) {
      throw new InventoryLedgerError(
        'MIGRATION_0016_REQUIRED',
        503,
        'Migration 0016 (stock_movements_ledger.pool_id & pool runtime) is required to target a stock pool.'
      );
    }
    const effectivePoolId: string | null = typeof targetPoolId === 'string' ? targetPoolId : null;
    const applyPoolLogic = runtimeEnabled || effectivePoolId !== null;
    if (effectivePoolId !== null) {
      await this.assertPoolWritable(db, effectivePoolId);
    }

    const enforceNonNegative = params.enforceAvailableNonNegative ?? !params.allowNegativeAvailable;
    const allowNegativeFlag = enforceNonNegative ? 0 : 1;
    const movementType = (params.movementType || 'MANUAL_EDIT') as StockMovementType;
    const scopeOperation = this.resolveWriteScopeOperation(movementType, params.writeScopeOperation);
    const poolFreeDelta = deltaPhysical - deltaReserved;
    const MAX_CAS_ATTEMPTS = 5;

    for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
      // 1. Idempotent check
      const existing = await this.findLedgerByIdempotencyKey(db, cleanIdempotencyKey);
      if (existing) {
        if (params.purchaseOrderReceipt && (
          Number(existing.delta_physical) !== deltaPhysical ||
          String(existing.po_receipt_id || '') !== params.purchaseOrderReceipt.receiptId ||
          String(existing.po_receipt_item_id || '') !== params.purchaseOrderReceipt.itemId
        )) {
          throw new InventoryLedgerError('RECEIPT_ID_REUSED', 409, 'The receiptId is already committed with a different receipt payload.');
        }
        return this.mapLedgerReplay(existing);
      }

      // 2. Read current inventory (exact SQL preserved for concurrent interleaving hooks)
      const current = await db
        .prepare('SELECT * FROM inventory WHERE sku = ? LIMIT 1')
        .bind(cleanSku)
        .first<InventoryEntity>();

      if (!current) {
        throw new InventoryLedgerError('SKU_NOT_FOUND', 404, `SKU "${cleanSku}" not found in inventory.`);
      }

      const currentPhysical = Number(current.stock_quantity || 0);
      const currentReserved = Number(current.reserved_quantity || 0);
      const currentUpdatedAt = Number(current.updated_at || 0);

      const targetPhysical = currentPhysical + deltaPhysical;
      const targetReserved = currentReserved + deltaReserved;
      const targetAvailable = targetPhysical - targetReserved;

      // Fast-fail checks before DB call
      if (targetPhysical < 0) {
        throw new InventoryLedgerError(
          'INSUFFICIENT_STOCK',
          400,
          `Cannot reduce physical stock below 0 for ${cleanSku}. Current: ${currentPhysical}, Delta: ${deltaPhysical}`
        );
      }
      if (targetReserved < 0) {
        throw new InventoryLedgerError(
          'INSUFFICIENT_STOCK',
          400,
          `Cannot reduce reserved stock below 0 for ${cleanSku}. Current: ${currentReserved}, Delta: ${deltaReserved}`
        );
      }
      if (enforceNonNegative && targetAvailable < 0) {
        throw new InventoryLedgerError(
          'INSUFFICIENT_STOCK',
          400,
          `Insufficient available stock for ${cleanSku}. Available: ${currentPhysical - currentReserved}, Required: ${Math.abs(deltaPhysical || deltaReserved)}`
        );
      }

      if (applyPoolLogic) {
        const alloc = await this.readSkuPoolAllocationState(db, cleanSku, effectivePoolId);
        const currentAvailable = currentPhysical - currentReserved;
        if (alloc.totalAllocated > currentAvailable) {
          throw new InventoryLedgerError(
            'POOL_ALLOCATION_STALE',
            409,
            `Allocated pool balances (${alloc.totalAllocated}) exceed canonical available stock (${currentAvailable}) for ${cleanSku}. Reconcile pools before writing.`
          );
        }
        if (effectivePoolId !== null) {
          if (poolFreeDelta < 0 && alloc.poolQty + poolFreeDelta < 0) {
            throw new InventoryLedgerError(
              'INSUFFICIENT_STOCK',
              409,
              `POOL_INSUFFICIENT_SOURCE: Pool "${effectivePoolId}" has ${alloc.poolQty} available for ${cleanSku}, cannot apply delta ${poolFreeDelta}.`
            );
          }
          if (poolFreeDelta > 0 && alloc.poolQty === 0 && alloc.poolCount >= 100) {
            throw new InventoryLedgerError(
              'POOL_ALLOCATION_LIMIT',
              409,
              `SKU "${cleanSku}" already has the maximum number of allocated pools.`
            );
          }
        } else if (runtimeEnabled && enforceNonNegative && poolFreeDelta < 0) {
          const unallocatedAvailable = currentAvailable - alloc.totalAllocated;
          if (unallocatedAvailable + poolFreeDelta < 0) {
            throw new InventoryLedgerError(
              'INSUFFICIENT_STOCK',
              409,
              `POOL_INSUFFICIENT_SOURCE: Unallocated stock (${unallocatedAvailable}) for ${cleanSku} is insufficient for delta ${poolFreeDelta}; cannot silently borrow from allocated pools.`
            );
          }
        }
      }

      const casUpdatedAt = nextCasTimestamp(currentUpdatedAt);
      const ledgerId = `mov_${casUpdatedAt}_${attempt}_${Math.random().toString(36).slice(2, 8)}`;

      // 3. Truly atomic CAS + conditional ledger write (+ pool scope/balance updates) inside single transaction
      const stmts: D1PreparedStatement[] = [];
      if (runtimeEnabled) {
        stmts.push(
          db
            .prepare('INSERT INTO inventory_pool_write_scope(singleton, operation) VALUES (1, ?);')
            .bind(scopeOperation)
        );
      }

      const updateIdx = stmts.length;
      if (applyPoolLogic) {
        if (effectivePoolId !== null) {
          stmts.push(
            db
              .prepare(
                `UPDATE inventory SET stock_quantity = stock_quantity + ?, reserved_quantity = reserved_quantity + ?, updated_at = ?
                 WHERE sku = ? AND stock_quantity = ? AND reserved_quantity = ? AND updated_at = ?
                   AND (stock_quantity + ?) >= 0 AND (reserved_quantity + ?) >= 0
                   AND (? = 1 OR ((stock_quantity + ?) - (reserved_quantity + ?)) >= 0)
                   AND NOT EXISTS (SELECT 1 FROM stock_movements_ledger WHERE idempotency_key = ?)
                   AND EXISTS (SELECT 1 FROM inventory_pools WHERE id = ? AND archived_at IS NULL)
                   AND COALESCE((SELECT SUM(quantity) FROM inventory_pool_draft_balances WHERE master_sku = inventory.sku), 0) <= (stock_quantity - reserved_quantity)
                   AND (? >= 0 OR COALESCE((SELECT quantity FROM inventory_pool_draft_balances WHERE pool_id = ? AND master_sku = inventory.sku), 0) + ? >= 0);`
              )
              .bind(
                deltaPhysical,
                deltaReserved,
                casUpdatedAt,
                cleanSku,
                currentPhysical,
                currentReserved,
                currentUpdatedAt,
                deltaPhysical,
                deltaReserved,
                allowNegativeFlag,
                deltaPhysical,
                deltaReserved,
                cleanIdempotencyKey,
                effectivePoolId,
                poolFreeDelta,
                effectivePoolId,
                poolFreeDelta
              )
          );
        } else {
          stmts.push(
            db
              .prepare(
                `UPDATE inventory SET stock_quantity = stock_quantity + ?, reserved_quantity = reserved_quantity + ?, updated_at = ?
                 WHERE sku = ? AND stock_quantity = ? AND reserved_quantity = ? AND updated_at = ?
                   AND (stock_quantity + ?) >= 0 AND (reserved_quantity + ?) >= 0
                   AND (? = 1 OR ((stock_quantity + ?) - (reserved_quantity + ?)) >= 0)
                   AND NOT EXISTS (SELECT 1 FROM stock_movements_ledger WHERE idempotency_key = ?)
                   AND COALESCE((SELECT SUM(quantity) FROM inventory_pool_draft_balances WHERE master_sku = inventory.sku), 0) <= (stock_quantity - reserved_quantity)
                   AND (? = 1 OR ((stock_quantity + ?) - (reserved_quantity + ?) - COALESCE((SELECT SUM(quantity) FROM inventory_pool_draft_balances WHERE master_sku = inventory.sku), 0)) >= 0);`
              )
              .bind(
                deltaPhysical,
                deltaReserved,
                casUpdatedAt,
                cleanSku,
                currentPhysical,
                currentReserved,
                currentUpdatedAt,
                deltaPhysical,
                deltaReserved,
                allowNegativeFlag,
                deltaPhysical,
                deltaReserved,
                cleanIdempotencyKey,
                allowNegativeFlag,
                deltaPhysical,
                deltaReserved
              )
          );
        }
      } else {
        stmts.push(
          db
            .prepare(
              `UPDATE inventory SET stock_quantity = stock_quantity + ?, reserved_quantity = reserved_quantity + ?, updated_at = ? WHERE sku = ? AND stock_quantity = ? AND reserved_quantity = ? AND updated_at = ? AND (stock_quantity + ?) >= 0 AND (reserved_quantity + ?) >= 0 AND (? = 1 OR ((stock_quantity + ?) - (reserved_quantity + ?)) >= 0) AND NOT EXISTS (SELECT 1 FROM stock_movements_ledger WHERE idempotency_key = ?);`
            )
            .bind(
              deltaPhysical,
              deltaReserved,
              casUpdatedAt,
              cleanSku,
              currentPhysical,
              currentReserved,
              currentUpdatedAt,
              deltaPhysical,
              deltaReserved,
              allowNegativeFlag,
              deltaPhysical,
              deltaReserved,
              cleanIdempotencyKey
            )
        );
      }

      const ledgerIdx = stmts.length;
      const receiptColumns = params.purchaseOrderReceipt ? ', po_receipt_id, po_receipt_item_id' : '';
      const receiptValues = params.purchaseOrderReceipt ? ', ?, ?' : '';
      const receiptBinds = params.purchaseOrderReceipt
        ? [params.purchaseOrderReceipt.receiptId, params.purchaseOrderReceipt.itemId]
        : [];
      if (applyPoolLogic && hasPoolCol) {
        stmts.push(
          db
            .prepare(
              `INSERT INTO stock_movements_ledger (id, idempotency_key, sku, shop_id, order_sn, batch_id, movement_type, delta_physical, delta_reserved, physical_after, reserved_after, operator_id, note, created_at, pool_id${receiptColumns}) VALUES (?, ?, CASE WHEN changes() = 1 THEN ? ELSE NULL END, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?${receiptValues});`
            )
            .bind(
              ledgerId,
              cleanIdempotencyKey,
              cleanSku,
              params.shopId ?? null,
              params.orderSn ?? null,
              params.batchId ?? null,
              movementType,
              deltaPhysical,
              deltaReserved,
              targetPhysical,
              targetReserved,
              params.operatorId || 'system',
              params.note ?? null,
              casUpdatedAt,
              effectivePoolId,
              ...receiptBinds
            )
        );
      } else {
        stmts.push(
          db
            .prepare(
              `INSERT INTO stock_movements_ledger (id, idempotency_key, sku, shop_id, order_sn, batch_id, movement_type, delta_physical, delta_reserved, physical_after, reserved_after, operator_id, note, created_at${receiptColumns}) VALUES (?, ?, CASE WHEN changes() = 1 THEN ? ELSE NULL END, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?${receiptValues});`
            )
            .bind(
              ledgerId,
              cleanIdempotencyKey,
              cleanSku,
              params.shopId ?? null,
              params.orderSn ?? null,
              params.batchId ?? null,
              movementType,
              deltaPhysical,
              deltaReserved,
              targetPhysical,
              targetReserved,
              params.operatorId || 'system',
              params.note ?? null,
              casUpdatedAt,
              ...receiptBinds
            )
        );
      }

      if (applyPoolLogic && effectivePoolId !== null && poolFreeDelta !== 0) {
        this.appendPoolBalanceStatements(db, stmts, effectivePoolId, cleanSku, poolFreeDelta);
      }
      if (runtimeEnabled) {
        stmts.push(db.prepare('DELETE FROM inventory_pool_write_scope WHERE singleton = 1;'));
      }

      try {
        const results = await db.batch(stmts);
        const updateChanges = Number((results?.[updateIdx] as any)?.meta?.changes ?? 0);
        const ledgerChanges = Number((results?.[ledgerIdx] as any)?.meta?.changes ?? 0);
        if (updateChanges !== 1 || ledgerChanges !== 1) {
          throw new InventoryLedgerError(
            'INSUFFICIENT_STOCK',
            409,
            `CAS failed for SKU ${cleanSku}: stock changed concurrently or constraint violated.`
          );
        }

        invalidateInventoryProductReadCaches(db);

        return {
          id: ledgerId,
          ledgerId,
          replayed: false,
          sku: cleanSku,
          poolId: effectivePoolId,
          movementType,
          deltaPhysical,
          deltaReserved,
          physicalAfter: targetPhysical,
          reservedAfter: targetReserved,
          availableAfter: Math.max(0, targetAvailable),
          previous_stock: currentPhysical,
          new_stock: targetPhysical,
          reserved_delta: deltaReserved,
        };
      } catch (err: unknown) {
        if (err instanceof InventoryLedgerError) throw err;
        if (/PO_RECEIPT_OVER_ORDERED|PO_RECEIPT_INVALID/.test(getErrorMessage(err))) {
          throw new InventoryLedgerError('PO_RECEIPT_CONFLICT', 409, 'Purchase order receipt exceeds the remaining ordered quantity or the PO is cancelled.');
        }
        if (isMissingTableError(err)) {
          throw new InventoryLedgerError(
            'MIGRATION_0009_REQUIRED',
            503,
            'Migration 0009 (stock_movements_ledger & inventory_products) is required before any inventory write operation.'
          );
        }
        if (isCasSkuNotNullError(err) || isLedgerIdempotencyUniqueError(err)) {
          const replayed = await this.findLedgerByIdempotencyKey(db, cleanIdempotencyKey);
          if (replayed) {
            if (params.purchaseOrderReceipt && (
              Number(replayed.delta_physical) !== deltaPhysical ||
              String(replayed.po_receipt_id || '') !== params.purchaseOrderReceipt.receiptId ||
              String(replayed.po_receipt_item_id || '') !== params.purchaseOrderReceipt.itemId
            )) {
              throw new InventoryLedgerError('RECEIPT_ID_REUSED', 409, 'The receiptId is already committed with a different receipt payload.');
            }
            return this.mapLedgerReplay(replayed);
          }
          continue;
        }
        throw err;
      }
    }

    throw new InventoryLedgerError(
      'INSUFFICIENT_STOCK',
      409,
      `CAS failed for SKU ${cleanSku} after ${MAX_CAS_ATTEMPTS} concurrent retry attempts.`
    );
  }

  /**
   * All-or-nothing POS cart stock deduction honoring target poolId and pool runtime write scope.
   */
  async deductPosCartAtomic(
    db: D1Database,
    params: {
      readonly posCode: string;
      readonly items: ReadonlyArray<{ readonly sku: string; readonly quantity: number }>;
      readonly poolId?: string | null;
      readonly operatorId: string;
      readonly note?: string;
    }
  ): Promise<{ readonly posCode: string; readonly poolId: string | null; readonly replayed: boolean; readonly deductedCount: number }> {
    const cleanPosCode = typeof params?.posCode === 'string' ? params.posCode.trim() : '';
    if (!cleanPosCode) {
      throw new InventoryLedgerError('INVALID_INPUT', 400, 'posCode is required for POS deduction.');
    }
    if (!Array.isArray(params?.items) || params.items.length === 0) {
      throw new InventoryLedgerError('INVALID_INPUT', 400, 'At least one POS item is required.');
    }

    const aggregated = new Map<string, number>();
    for (const rawItem of params.items) {
      const sku = typeof rawItem?.sku === 'string' ? rawItem.sku.trim() : '';
      const qty = parseFiniteInteger(rawItem?.quantity);
      if (!sku || qty === null || qty <= 0) {
        throw new InventoryLedgerError('INVALID_INPUT', 400, 'Each POS item requires a non-empty SKU and positive integer quantity.');
      }
      aggregated.set(sku, (aggregated.get(sku) ?? 0) + qty);
    }

    await this.assertMigration0009Ready(db);

    const targetPoolId = normalizeTargetPoolId(params.poolId);
    const runtimeEnabled = await isPoolRuntimeEnabled(db);
    const hasPoolCol = await hasTableColumnCached(db, 'stock_movements_ledger', 'pool_id', ledgerPoolColumnCache);
    if (typeof targetPoolId === 'string' && !hasPoolCol) {
      throw new InventoryLedgerError(
        'MIGRATION_0016_REQUIRED',
        503,
        'Migration 0016 (stock_movements_ledger.pool_id & pool runtime) is required to target a stock pool.'
      );
    }
    const effectivePoolId: string | null = typeof targetPoolId === 'string' ? targetPoolId : null;
    const applyPoolLogic = runtimeEnabled || effectivePoolId !== null;
    if (effectivePoolId !== null) {
      await this.assertPoolWritable(db, effectivePoolId);
    }

    const entries = Array.from(aggregated.entries()).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const operatorId = typeof params.operatorId === 'string' && params.operatorId.trim() ? params.operatorId.trim() : 'pos';
    const noteText = params.note || `POS checkout ${cleanPosCode}`;
    const MAX_CAS_ATTEMPTS = 5;

    for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
      let existingCount = 0;
      for (const [sku] of entries) {
        const key = `pos:${cleanPosCode}:${sku}`;
        const existing = await this.findLedgerByIdempotencyKey(db, key);
        if (existing) existingCount++;
      }
      if (existingCount === entries.length) {
        return { posCode: cleanPosCode, poolId: effectivePoolId, replayed: true, deductedCount: entries.length };
      }

      const stmts: D1PreparedStatement[] = [];
      const checkIndices: Array<{ sku: string; updateIdx: number; ledgerIdx: number }> = [];
      if (runtimeEnabled) {
        stmts.push(
          db.prepare("INSERT INTO inventory_pool_write_scope(singleton, operation) VALUES (1, 'POS');")
        );
      }

      for (let idx = 0; idx < entries.length; idx++) {
        const [sku, qty] = entries[idx];
        const current = await db
          .prepare('SELECT * FROM inventory WHERE sku = ? LIMIT 1')
          .bind(sku)
          .first<InventoryEntity>();
        if (!current) {
          throw new InventoryLedgerError('SKU_NOT_FOUND', 404, `SKU "${sku}" not found in inventory.`);
        }

        const currentPhysical = Number(current.stock_quantity || 0);
        const currentReserved = Number(current.reserved_quantity || 0);
        const currentUpdatedAt = Number(current.updated_at || 0);
        const deltaPhysical = -qty;
        const targetPhysical = currentPhysical + deltaPhysical;
        const targetAvailable = targetPhysical - currentReserved;
        if (targetPhysical < 0 || targetAvailable < 0) {
          throw new InventoryLedgerError(
            'INSUFFICIENT_STOCK',
            409,
            `Insufficient available stock for ${sku}. Available: ${currentPhysical - currentReserved}, Required: ${qty}`
          );
        }

        if (applyPoolLogic) {
          const alloc = await this.readSkuPoolAllocationState(db, sku, effectivePoolId);
          const currentAvailable = currentPhysical - currentReserved;
          if (alloc.totalAllocated > currentAvailable) {
            throw new InventoryLedgerError(
              'POOL_ALLOCATION_STALE',
              409,
              `Allocated pool balances (${alloc.totalAllocated}) exceed canonical available stock (${currentAvailable}) for ${sku}.`
            );
          }
          if (effectivePoolId !== null) {
            if (alloc.poolQty < qty) {
              throw new InventoryLedgerError(
                'INSUFFICIENT_STOCK',
                409,
                `POOL_INSUFFICIENT_SOURCE: Pool "${effectivePoolId}" has ${alloc.poolQty} available for ${sku}, required ${qty}.`
              );
            }
          } else if (runtimeEnabled) {
            const unallocated = currentAvailable - alloc.totalAllocated;
            if (unallocated < qty) {
              throw new InventoryLedgerError(
                'INSUFFICIENT_STOCK',
                409,
                `POOL_INSUFFICIENT_SOURCE: Unallocated stock (${unallocated}) for ${sku} is insufficient for POS qty ${qty}; cannot borrow from allocated pools.`
              );
            }
          }
        }

        const casUpdatedAt = nextCasTimestamp(currentUpdatedAt);
        const idempotencyKey = `pos:${cleanPosCode}:${sku}`;
        const ledgerId = `mov_${casUpdatedAt}_pos_${attempt}_${idx}_${Math.random().toString(36).slice(2, 8)}`;

        const updateIdx = stmts.length;
        if (applyPoolLogic) {
          if (effectivePoolId !== null) {
            stmts.push(
              db
                .prepare(
                  `UPDATE inventory SET stock_quantity = stock_quantity + ?, reserved_quantity = reserved_quantity + 0, updated_at = ?
                   WHERE sku = ? AND stock_quantity = ? AND reserved_quantity = ? AND updated_at = ?
                     AND (stock_quantity + ?) >= 0 AND ((stock_quantity + ?) - reserved_quantity) >= 0
                     AND NOT EXISTS (SELECT 1 FROM stock_movements_ledger WHERE idempotency_key = ?)
                     AND EXISTS (SELECT 1 FROM inventory_pools WHERE id = ? AND archived_at IS NULL)
                     AND COALESCE((SELECT SUM(quantity) FROM inventory_pool_draft_balances WHERE master_sku = inventory.sku), 0) <= (stock_quantity - reserved_quantity)
                     AND COALESCE((SELECT quantity FROM inventory_pool_draft_balances WHERE pool_id = ? AND master_sku = inventory.sku), 0) >= ?;`
                )
                .bind(
                  deltaPhysical,
                  casUpdatedAt,
                  sku,
                  currentPhysical,
                  currentReserved,
                  currentUpdatedAt,
                  deltaPhysical,
                  deltaPhysical,
                  idempotencyKey,
                  effectivePoolId,
                  effectivePoolId,
                  qty
                )
            );
          } else {
            stmts.push(
              db
                .prepare(
                  `UPDATE inventory SET stock_quantity = stock_quantity + ?, reserved_quantity = reserved_quantity + 0, updated_at = ?
                   WHERE sku = ? AND stock_quantity = ? AND reserved_quantity = ? AND updated_at = ?
                     AND (stock_quantity + ?) >= 0 AND ((stock_quantity + ?) - reserved_quantity) >= 0
                     AND NOT EXISTS (SELECT 1 FROM stock_movements_ledger WHERE idempotency_key = ?)
                     AND COALESCE((SELECT SUM(quantity) FROM inventory_pool_draft_balances WHERE master_sku = inventory.sku), 0) <= (stock_quantity - reserved_quantity)
                     AND ((stock_quantity + ?) - reserved_quantity - COALESCE((SELECT SUM(quantity) FROM inventory_pool_draft_balances WHERE master_sku = inventory.sku), 0)) >= 0;`
                )
                .bind(
                  deltaPhysical,
                  casUpdatedAt,
                  sku,
                  currentPhysical,
                  currentReserved,
                  currentUpdatedAt,
                  deltaPhysical,
                  deltaPhysical,
                  idempotencyKey,
                  deltaPhysical
                )
            );
          }
        } else {
          stmts.push(
            db
              .prepare(
                `UPDATE inventory SET stock_quantity = stock_quantity + ?, reserved_quantity = reserved_quantity + 0, updated_at = ?
                 WHERE sku = ? AND stock_quantity = ? AND reserved_quantity = ? AND updated_at = ?
                   AND (stock_quantity + ?) >= 0 AND ((stock_quantity + ?) - reserved_quantity) >= 0
                   AND NOT EXISTS (SELECT 1 FROM stock_movements_ledger WHERE idempotency_key = ?);`
              )
              .bind(
                deltaPhysical,
                casUpdatedAt,
                sku,
                currentPhysical,
                currentReserved,
                currentUpdatedAt,
                deltaPhysical,
                deltaPhysical,
                idempotencyKey
              )
          );
        }

        const ledgerIdx = stmts.length;
        if (applyPoolLogic && hasPoolCol) {
          stmts.push(
            db
              .prepare(
                `INSERT INTO stock_movements_ledger (id, idempotency_key, sku, shop_id, order_sn, batch_id, movement_type, delta_physical, delta_reserved, physical_after, reserved_after, operator_id, note, created_at, pool_id)
                 VALUES (?, ?, CASE WHEN changes() = 1 THEN ? ELSE NULL END, NULL, ?, NULL, 'FULFILL_DEDUCT', ?, 0, ?, ?, ?, ?, ?, ?);`
              )
              .bind(
                ledgerId,
                idempotencyKey,
                sku,
                cleanPosCode,
                deltaPhysical,
                targetPhysical,
                currentReserved,
                operatorId,
                noteText,
                casUpdatedAt,
                effectivePoolId
              )
          );
        } else {
          stmts.push(
            db
              .prepare(
                `INSERT INTO stock_movements_ledger (id, idempotency_key, sku, shop_id, order_sn, batch_id, movement_type, delta_physical, delta_reserved, physical_after, reserved_after, operator_id, note, created_at)
                 VALUES (?, ?, CASE WHEN changes() = 1 THEN ? ELSE NULL END, NULL, ?, NULL, 'FULFILL_DEDUCT', ?, 0, ?, ?, ?, ?, ?);`
              )
              .bind(
                ledgerId,
                idempotencyKey,
                sku,
                cleanPosCode,
                deltaPhysical,
                targetPhysical,
                currentReserved,
                operatorId,
                noteText,
                casUpdatedAt
              )
          );
        }
        checkIndices.push({ sku, updateIdx, ledgerIdx });

        if (applyPoolLogic && effectivePoolId !== null) {
          this.appendPoolBalanceStatements(db, stmts, effectivePoolId, sku, deltaPhysical);
        }
      }

      if (runtimeEnabled) {
        stmts.push(db.prepare('DELETE FROM inventory_pool_write_scope WHERE singleton = 1;'));
      }

      try {
        const results = await db.batch(stmts);
        for (const chk of checkIndices) {
          const u = Number((results?.[chk.updateIdx] as any)?.meta?.changes ?? 0);
          const l = Number((results?.[chk.ledgerIdx] as any)?.meta?.changes ?? 0);
          if (u !== 1 || l !== 1) {
            throw new InventoryLedgerError(
              'INSUFFICIENT_STOCK',
              409,
              `POS checkout CAS conflict on SKU ${chk.sku}.`
            );
          }
        }
        invalidateInventoryProductReadCaches(db);
        return { posCode: cleanPosCode, poolId: effectivePoolId, replayed: false, deductedCount: entries.length };
      } catch (err: unknown) {
        if (err instanceof InventoryLedgerError) throw err;
        if (isCasSkuNotNullError(err) || isLedgerIdempotencyUniqueError(err)) {
          continue;
        }
        throw err;
      }
    }

    throw new InventoryLedgerError(
      'INSUFFICIENT_STOCK',
      409,
      `POS checkout CAS failed for ${cleanPosCode} after ${MAX_CAS_ATTEMPTS} attempts.`
    );
  }

  // ==============================================================================
  // Order Lifecycle Hooks
  // ==============================================================================

  // Candidate only: no runtime caller or activation endpoint until catalog and all writers are cut over.
  private poolLifecycleError(err: unknown): never {
    if (err instanceof InventoryLedgerError) throw err;
    const message=getErrorMessage(err);
    if (/no such table:.*inventory_(?:pool_runtime|order_reservation|active_recipe|order_return)/i.test(message) ||
        /no such column:.*marketplace_(?:item|variant)_id/i.test(message))
      throw new InventoryLedgerError('MIGRATION_0016_REQUIRED',503,'Order reservation storage is not ready.');
    for(const code of ['POOL_RUNTIME_DISABLED','ORDER_NOT_RESERVABLE','ORDER_POOL_ASSIGNMENT_CHANGED',
      'ORDER_LEGACY_MOVEMENT_EXISTS','ORDER_LINE_LIMIT','ORDER_RECIPE_MAPPING_REQUIRED','ORDER_COMPONENT_LIMIT',
      'ORDER_POOL_INSUFFICIENT_OR_STALE','ORDER_RESERVATION_TRANSITION_INVALID','ORDER_RETURN_NOT_ELIGIBLE','RETURN_COMPONENT_INVALID','RETURN_EXCEEDS_SHIPPED'] as const) {
      if(message.includes(code)) throw new InventoryLedgerError(code,code==='POOL_RUNTIME_DISABLED'?503:409,code);
    }
    throw err;
  }

  async readPoolOrderReservation(db:D1Database,orderId:string) {
    try {
      const row=await db.prepare('SELECT * FROM inventory_order_reservations WHERE order_id=?').bind(orderId).first<{
        id:string;order_id:string;channel:string;shop_id:string;order_sn:string;pool_id:string|null;
        assignment_version:number;state:'RESERVED'|'FULFILLED'|'CANCELLED';created_at:number;
      }>();
      if(!row)return null;
      const lines=(await db.prepare('SELECT * FROM inventory_order_reservation_lines WHERE reservation_id=? ORDER BY order_item_id')
        .bind(row.id).all<{order_item_id:string;item_id:string;variant_id:string;sold_sku:string;sold_quantity:number;recipe_version_id:string;recipe_version:number;components_json:string}>()).results??[];
      const components=(await db.prepare('SELECT master_sku,quantity FROM inventory_order_reservation_components WHERE reservation_id=? ORDER BY master_sku')
        .bind(row.id).all<{master_sku:string;quantity:number}>()).results??[];
      if(!lines.length||!components.length)throw new InventoryLedgerError('RESERVATION_READBACK_INCOMPLETE',503,'Reservation snapshot is incomplete.');
      return {id:row.id,orderId:row.order_id,channel:row.channel,shopId:row.shop_id,orderSn:row.order_sn,
        poolId:row.pool_id,assignmentVersion:row.assignment_version,state:row.state,createdAt:row.created_at,
        lines:lines.map(l=>({orderItemId:l.order_item_id,itemId:l.item_id,variantId:l.variant_id,soldSku:l.sold_sku,
          soldQuantity:l.sold_quantity,recipeVersionId:l.recipe_version_id,recipeVersion:l.recipe_version,components:JSON.parse(l.components_json)})),
        components:components.map(c=>({masterSku:c.master_sku,quantity:c.quantity}))};
    }catch(err){return this.poolLifecycleError(err);}
  }

  private validatePoolOrderCandidateInput(orderId:string,operatorId:string) {
    for(const value of [orderId,operatorId]) {
      if(typeof value!=='string'||!value||value!==value.trim()||value.length>256)
        throw new InventoryLedgerError('INVALID_ORDER_RESERVATION_INPUT',400,'Exact order and operator IDs are required.');
    }
  }

  /** SQL triggers snapshot the actual order, validate all components and write all or none. */
  async reservePoolOrderCandidate(db:D1Database,orderId:string,operatorId:string) {
    this.validatePoolOrderCandidateInput(orderId,operatorId);
    try {
      const prior=await this.readPoolOrderReservation(db,orderId);
      if(prior)return {reservation:prior,replayed:true};
      try {
        const result=await db.prepare(`
          INSERT INTO inventory_order_reservations(id,order_id,channel,shop_id,order_sn,pool_id,assignment_version,state,created_by,created_at)
          SELECT ?,o.id,o.channel,o.shop_id,o.order_sn,a.pool_id,COALESCE(a.version,0),'RESERVED',?,?
          FROM orders o LEFT JOIN inventory_shop_pool_drafts a ON a.channel=o.channel AND a.shop_id=o.shop_id
          WHERE o.id=?
        `).bind(crypto.randomUUID(),operatorId,Date.now(),orderId).run();
        if(result.meta?.changes!==1)throw new InventoryLedgerError('ORDER_NOT_FOUND',404,'Canonical order not found.');
      }catch(err){
        const recovered=await this.readPoolOrderReservation(db,orderId);
        if(recovered)return {reservation:recovered,replayed:true};
        throw err;
      }
      const saved=await this.readPoolOrderReservation(db,orderId);
      if(!saved)throw new InventoryLedgerError('RESERVATION_READBACK_INCOMPLETE',503,'Reservation could not be verified.');
      return {reservation:saved,replayed:false};
    }catch(err){return this.poolLifecycleError(err);}
  }

  /** Uses the immutable snapshot, never resolves current recipe or current shop pool. */
  async transitionPoolOrderCandidate(db:D1Database,orderId:string,eventType:'FULFILL'|'CANCEL',operatorId:string) {
    this.validatePoolOrderCandidateInput(orderId,operatorId);
    if(eventType!=='FULFILL'&&eventType!=='CANCEL')throw new InventoryLedgerError('INVALID_ORDER_RESERVATION_INPUT',400,'Invalid transition.');
    try {
      const snapshot=await this.readPoolOrderReservation(db,orderId);
      if(!snapshot)throw new InventoryLedgerError('ORDER_RESERVATION_NOT_FOUND',404,'Reservation not found.');
      const readEvent=()=>db.prepare('SELECT id FROM inventory_order_reservation_events WHERE reservation_id=? AND event_type=?')
        .bind(snapshot.id,eventType).first<{id:string}>();
      const replay=async()=>{
        const reservation=await this.readPoolOrderReservation(db,orderId);
        if(!reservation)throw new InventoryLedgerError('RESERVATION_READBACK_INCOMPLETE',503,'Reservation could not be verified.');
        return {reservation,replayed:true};
      };
      if(await readEvent())return replay();
      try {
        await db.prepare('INSERT INTO inventory_order_reservation_events(id,reservation_id,event_type,created_by,created_at) VALUES(?,?,?,?,?)')
          .bind(crypto.randomUUID(),snapshot.id,eventType,operatorId,Date.now()).run();
      }catch(err){
        if(await readEvent())return replay();
        throw err;
      }
      const reservation=await this.readPoolOrderReservation(db,orderId);
      if(!reservation||reservation.state!==(eventType==='FULFILL'?'FULFILLED':'CANCELLED'))
        throw new InventoryLedgerError('RESERVATION_READBACK_INCOMPLETE',503,'Transition could not be verified.');
      return {reservation,replayed:false};
    }catch(err){return this.poolLifecycleError(err);}
  }


  /** Internal warehouse inspection only. Never invoke on a marketplace status update alone.
   * Caller must verify physical receipt reference and operator authorization before invocation.
   */
  async receivePoolReturnCandidate(db:D1Database,orderId:string,input:unknown,operatorId:string) {
    this.validatePoolOrderCandidateInput(orderId,operatorId);
    const raw=input as Record<string,unknown>|null;
    if(!raw||typeof raw!=='object'||Array.isArray(raw)||typeof raw.receiptRef!=='string'||
      !raw.receiptRef||raw.receiptRef!==raw.receiptRef.trim()||raw.receiptRef.length>256||
      raw.inspected!==true||!Array.isArray(raw.components)||raw.components.length<1||raw.components.length>50)
      throw new InventoryLedgerError('INVALID_RETURN_RECEIPT',400,'Confirmed physical inspection and receipt reference are required.');
    const seen=new Set<string>();
    const components=raw.components.map((c:unknown)=>{
      const v=c as Record<string,unknown>|null;
      if(!v||typeof v!=='object'||Array.isArray(v)||typeof v.masterSku!=='string'||!v.masterSku||
        v.masterSku!==v.masterSku.trim()||v.masterSku.length>256||seen.has(v.masterSku)||
        typeof v.sellable!=='number'||typeof v.damaged!=='number'||!Number.isSafeInteger(v.sellable)||
        !Number.isSafeInteger(v.damaged)||v.sellable<0||v.damaged<0||
        !Number.isSafeInteger(v.sellable+v.damaged)||v.sellable+v.damaged<1)
        throw new InventoryLedgerError('RETURN_COMPONENT_INVALID',400,'Exact unique SKU and inspected quantities are required.');
      seen.add(v.masterSku);
      return {masterSku:v.masterSku,sellable:v.sellable,damaged:v.damaged};
    }).sort((a,b)=>a.masterSku<b.masterSku?-1:a.masterSku>b.masterSku?1:0);
    const json=JSON.stringify(components);
    try {
      const snapshot=await this.readPoolOrderReservation(db,orderId);
      if(!snapshot)throw new InventoryLedgerError('ORDER_RESERVATION_NOT_FOUND',404,'Reservation not found.');
      const read=()=>db.prepare('SELECT id,components_json,created_at FROM inventory_order_return_receipts WHERE reservation_id=? AND receipt_ref=?')
        .bind(snapshot.id,raw.receiptRef).first<{id:string;components_json:string;created_at:number}>();
      const verify=(row:{id:string;components_json:string;created_at:number},replayed:boolean)=>{
        if(row.components_json!==json)
          throw new InventoryLedgerError('RETURN_RECEIPT_CONFLICT',409,'Receipt reference already used with different quantities.');
        return {receiptId:row.id,receiptRef:raw.receiptRef,orderId,poolId:snapshot.poolId,components,receivedAt:row.created_at,replayed};
      };
      const prior=await read();
      if(prior)return verify(prior,true);
      try{
        await db.prepare('INSERT INTO inventory_order_return_receipts(id,reservation_id,receipt_ref,components_json,created_by,created_at) VALUES(?,?,?,?,?,?)')
          .bind(crypto.randomUUID(),snapshot.id,raw.receiptRef,json,operatorId,Date.now()).run();
      }catch(err){
        const recovered=await read();
        if(recovered)return verify(recovered,true);
        throw err;
      }
      const saved=await read();
      if(!saved)throw new InventoryLedgerError('RETURN_RECEIPT_READBACK_FAILED',503,'Receipt could not be verified.');
      return verify(saved,false);
    }catch(err){return this.poolLifecycleError(err);}
  }

  /** One bounded read for actual received quantities vs the immutable shipment. */
  async readPoolReturnProgress(db:D1Database,orderId:string) {
    try{
      const rows=(await db.prepare(`
        SELECT r.id,r.pool_id,r.state,c.master_sku,c.quantity,
          COALESCE(SUM(x.sellable),0) AS sellable,COALESCE(SUM(x.damaged),0) AS damaged
        FROM inventory_order_reservations r
        JOIN inventory_order_reservation_components c ON c.reservation_id=r.id
        LEFT JOIN inventory_order_return_components x ON x.reservation_id=r.id AND x.master_sku=c.master_sku
        WHERE r.order_id=? GROUP BY r.id,r.pool_id,r.state,c.master_sku,c.quantity ORDER BY c.master_sku
      `).bind(orderId).all<{id:string;pool_id:string|null;state:string;master_sku:string;quantity:number;sellable:number;damaged:number}>()).results??[];
      if(!rows.length)return null;
      const components=rows.map(r=>({masterSku:r.master_sku,shipped:r.quantity,sellable:r.sellable,damaged:r.damaged,remaining:r.quantity-r.sellable-r.damaged}));
      const state=rows[0].state!=='FULFILLED'?'NOT_SHIPPED':
        components.every(c=>c.remaining===0)?'FULL_RECEIVED':
        components.some(c=>c.sellable+c.damaged>0)?'PARTIAL_RECEIVED':'NOT_RECEIVED';
      return {orderId,poolId:rows[0].pool_id,state,components};
    }catch(err){return this.poolLifecycleError(err);}
  }


  private async resolveMasterSkuAndQty(
    db: D1Database,
    shopId: string,
    rawSku: string,
    qty: number
  ): Promise<{ masterSku: string; quantity: number }> {
    const cleanSku = rawSku.trim();
    const mapping = await this.skuMappingService.findByExternalSku(db, shopId, cleanSku);
    if (mapping) {
      const ratio = Math.max(1, mapping.ratio || 1);
      return { masterSku: mapping.master_sku, quantity: qty * ratio };
    }
    return { masterSku: cleanSku, quantity: qty };
  }

  /**
   * Reserves stock when an order is created / confirmed.
   */
  async reserveStockForOrder(db: D1Database, params: OrderLifecycleParams): Promise<void> {
    await this.assertMigration0009Ready(db);
    for (const item of params.items) {
      const { masterSku, quantity } = await this.resolveMasterSkuAndQty(db, params.shopId, item.sku, item.quantity);
      const idempotencyKey = `res:${params.channel}:${params.shopId}:${params.orderSn}:${masterSku}`;
      await this.adjustStockAtomic(db, {
        idempotencyKey,
        sku: masterSku,
        deltaPhysical: 0,
        deltaReserved: quantity,
        movementType: 'RESERVE',
        operatorId: params.operatorId,
        shopId: params.shopId,
        orderSn: params.orderSn,
        note: params.note || `Order ${params.orderSn} reserved`,
      });
    }
  }

  /**
   * Commits fulfillment when order is packed/shipped (deducts physical stock & reservation).
   */
  async commitOrderFulfillment(db: D1Database, params: OrderLifecycleParams): Promise<void> {
    await this.assertMigration0009Ready(db);
    for (const item of params.items) {
      const { masterSku, quantity } = await this.resolveMasterSkuAndQty(db, params.shopId, item.sku, item.quantity);
      const idempotencyKey = `fulfill:${params.channel}:${params.shopId}:${params.orderSn}:${masterSku}`;
      await this.adjustStockAtomic(db, {
        idempotencyKey,
        sku: masterSku,
        deltaPhysical: -quantity,
        deltaReserved: -quantity,
        movementType: 'FULFILL_DEDUCT',
        operatorId: params.operatorId,
        shopId: params.shopId,
        orderSn: params.orderSn,
        note: params.note || `Order ${params.orderSn} fulfilled`,
      });
    }
  }

  /**
   * Releases stock reservation when order is cancelled before shipping.
   */
  async releaseOrderReservation(db: D1Database, params: OrderLifecycleParams): Promise<void> {
    await this.assertMigration0009Ready(db);
    for (const item of params.items) {
      const { masterSku, quantity } = await this.resolveMasterSkuAndQty(db, params.shopId, item.sku, item.quantity);
      const idempotencyKey = `cancel:${params.channel}:${params.shopId}:${params.orderSn}:${masterSku}`;
      await this.adjustStockAtomic(db, {
        idempotencyKey,
        sku: masterSku,
        deltaPhysical: 0,
        deltaReserved: -quantity,
        movementType: 'CANCEL_RELEASE',
        operatorId: params.operatorId,
        shopId: params.shopId,
        orderSn: params.orderSn,
        note: params.note || `Order ${params.orderSn} cancelled`,
      });
    }
  }

  /**
   * Resolves Product-Core/legacy/warehouse restock components for a marketplace SKU.
   */
  async resolveReturnRestockComponents(
    db: D1Database,
    params: { readonly channel?: string; readonly shopId: string; readonly rawSku: string; readonly quantity: number }
  ): Promise<ReadonlyArray<{ masterSku: string; quantity: number }> | null> {
    return this.skuMappingService.resolveReturnRestockComponents(db, params);
  }

  /**
   * Restocks physical inventory when a returned order arrives at the warehouse.
   */
  async restockReturnedOrder(
    db: D1Database,
    params: OrderLifecycleParams & { readonly preResolved?: boolean }
  ): Promise<{
    readonly restocked: ReadonlyArray<{ masterSku: string; quantity: number; stockAfter: number; idempotentReplay: boolean }>;
  }> {
    await this.assertMigration0009Ready(db);
    const aggregated = new Map<string, number>();
    for (const item of params.items) {
      const cleanSku = String(item.sku || '').trim();
      const qty = Math.trunc(Number(item.quantity || 0));
      if (!cleanSku || qty <= 0) continue;
      if (params.preResolved) {
        aggregated.set(cleanSku, (aggregated.get(cleanSku) ?? 0) + qty);
      } else {
        const comps = await this.skuMappingService.resolveReturnRestockComponents(db, {
          channel: params.channel,
          shopId: params.shopId,
          rawSku: cleanSku,
          quantity: qty,
        });
        if (!comps || comps.length === 0) {
          throw new InventoryLedgerError('SKU_NOT_FOUND', 404, `SKU "${cleanSku}" not found in inventory.`);
        }
        for (const comp of comps) {
          aggregated.set(comp.masterSku, (aggregated.get(comp.masterSku) ?? 0) + comp.quantity);
        }
      }
    }
    const restocked: Array<{ masterSku: string; quantity: number; stockAfter: number; idempotentReplay: boolean }> = [];
    for (const [masterSku, totalQty] of aggregated.entries()) {
      const idempotencyKey = `return:${params.channel}:${params.shopId}:${params.orderSn}:${masterSku}`;
      const res = await this.adjustStockAtomic(db, {
        idempotencyKey,
        sku: masterSku,
        deltaPhysical: totalQty,
        deltaReserved: 0,
        movementType: 'RETURN_RESTOCK',
        operatorId: params.operatorId,
        shopId: params.shopId,
        orderSn: params.orderSn,
        note: params.note || `Order ${params.orderSn} returned restock`,
      });
      restocked.push({
        masterSku,
        quantity: totalQty,
        stockAfter: Number(res.physicalAfter ?? res.new_stock ?? 0),
        idempotentReplay: Boolean(res.replayed),
      });
    }
    return { restocked };
  }

  // ==============================================================================
  // 5-Tab Product List & Product CRUD
  // ==============================================================================

  /**
   * Lists products with 5 status tabs, category filtering, search, and pagination.
   */
  async listProducts(db: D1Database, params: ListProductsParams = {}): Promise<ListProductsResult> {
    const tab: ProductStatusTab = params.tab || 'ALL';
    const limit = Math.max(1, Math.min(params.limit || 50, 200));
    const offset = Math.max(0, params.offset || 0);

    const baseWhereClauses: string[] = [];
    const baseBinds: any[] = [];

    if (params.search?.trim()) {
      const term = `%${params.search.trim()}%`;
      baseWhereClauses.push('(i.sku LIKE ? OR i.product_name LIKE ? OR i.barcode LIKE ?)');
      baseBinds.push(term, term, term);
    }
    if (params.categoryTag?.trim()) {
      baseWhereClauses.push('p.category_tag = ?');
      baseBinds.push(params.categoryTag.trim());
    }

    // Tab-specific filters
    const tabWhereClauses = [...baseWhereClauses];
    const tabBinds = [...baseBinds];

    switch (tab) {
      case 'ACTIVE':
        tabWhereClauses.push("(COALESCE(p.status, 'ACTIVE') = 'ACTIVE' AND (i.stock_quantity - i.reserved_quantity) > 0)");
        break;
      case 'LOW_STOCK':
        tabWhereClauses.push("((i.stock_quantity - i.reserved_quantity) > 0 AND (i.stock_quantity - i.reserved_quantity) <= i.min_stock_alert)");
        break;
      case 'OUT_OF_STOCK':
        tabWhereClauses.push("((i.stock_quantity - i.reserved_quantity) <= 0)");
        break;
      case 'HIDDEN':
        tabWhereClauses.push("p.status = 'HIDDEN'");
        break;
      case 'ALL':
      default:
        break;
    }

    const whereSql = tabWhereClauses.length > 0 ? `WHERE ${tabWhereClauses.join(' AND ')}` : '';

    const hasOwnerImageCol = await hasTableColumnCached(
      db,
      'inventory_products',
      'owner_image_url',
      productOwnerImageColumnCache
    );

    const loadedPolicy = await loadInventoryDefaultsPolicy(db);
    const defaultPolicy = loadedPolicy.policy;

    const listQuery = `
      SELECT
        i.id,
        i.sku,
        i.barcode,
        i.product_name,
        i.shelf_location,
        i.stock_quantity,
        i.reserved_quantity,
        (i.stock_quantity - i.reserved_quantity) as available_stock,
        i.min_stock_alert,
        i.cost_price,
        i.selling_price,
        i.daily_sales_velocity,
        i.updated_at,
        p.parent_sku,
        p.variant_name,
        p.category_tag,
        ${hasOwnerImageCol ? 'p.owner_image_url,' : 'NULL as owner_image_url,'}
        COALESCE(p.status, 'ACTIVE') as status,
        COALESCE(p.unit_price, i.selling_price) as unit_price,
        COALESCE(p.weight_g, 0) as weight_g,
        COALESCE(p.lead_time_days, ?) as lead_time_days,
        COALESCE(p.safety_buffer, ?) as safety_buffer
      FROM inventory i
      LEFT JOIN inventory_products p ON p.sku = i.sku
      ${whereSql}
      ORDER BY i.updated_at DESC
      LIMIT ? OFFSET ?;
    `;

    const countQuery = `
      SELECT COUNT(i.id) as total
      FROM inventory i
      LEFT JOIN inventory_products p ON p.sku = i.sku
      ${whereSql};
    `;

    // Counts for all 5 tabs
    const tabCountsQuery = `
      SELECT
        COUNT(i.id) as count_all,
        SUM(CASE WHEN COALESCE(p.status, 'ACTIVE') = 'ACTIVE' AND (i.stock_quantity - i.reserved_quantity) > 0 THEN 1 ELSE 0 END) as count_active,
        SUM(CASE WHEN (i.stock_quantity - i.reserved_quantity) > 0 AND (i.stock_quantity - i.reserved_quantity) <= i.min_stock_alert THEN 1 ELSE 0 END) as count_low,
        SUM(CASE WHEN (i.stock_quantity - i.reserved_quantity) <= 0 THEN 1 ELSE 0 END) as count_oos,
        SUM(CASE WHEN p.status = 'HIDDEN' THEN 1 ELSE 0 END) as count_hidden
      FROM inventory i
      LEFT JOIN inventory_products p ON p.sku = i.sku;
    `;

    const cacheNowMs = Date.now();
    const dbRevision = getInventoryReadRevision(db);
    const dbCacheKey = db && typeof db === 'object' ? (db as unknown as object) : null;
    const isSearchFiltered = Boolean(params.search?.trim() || params.categoryTag?.trim());
    const cachedTabEntry = dbCacheKey && isSearchFiltered ? tabCountsCacheByDb.get(dbCacheKey) : undefined;
    const hasWarmTabCounts = Boolean(
      cachedTabEntry &&
        cachedTabEntry.revision === dbRevision &&
        cacheNowMs - cachedTabEntry.cachedAt < LIST_PRODUCTS_TAB_COUNTS_TTL_MS
    );
    const canReuseTotalFromTabCounts = tab === 'ALL' && !isSearchFiltered;

    const [itemsRes, countResRaw, tabCountsResRaw] = await Promise.all([
      db.prepare(listQuery).bind(defaultPolicy.leadTimeDays, defaultPolicy.safetyBuffer, ...tabBinds, limit, offset).all<any>(),
      canReuseTotalFromTabCounts
        ? Promise.resolve(null)
        : db.prepare(countQuery).bind(...tabBinds).first<{ total: number }>(),
      hasWarmTabCounts ? Promise.resolve(cachedTabEntry!.row) : db.prepare(tabCountsQuery).first<any>(),
    ]);
    const tabCountsRes = tabCountsResRaw;
    if (dbCacheKey && !hasWarmTabCounts && tabCountsRes) {
      tabCountsCacheByDb.set(dbCacheKey, { cachedAt: cacheNowMs, revision: dbRevision, row: tabCountsRes });
    }
    const countRes = canReuseTotalFromTabCounts
      ? { total: Number(tabCountsRes?.count_all || 0) }
      : countResRaw;

    // Page-scoped 4-tier thumbnail resolution (Spec §5):
    // (1) owner_image_url -> (2) catalog variant imageUrl -> (3) catalog itemImageUrl -> (4) verified order_items.image_url -> null
    const ownerOverrides = new Map<string, string>();
    const resolvedImages = new Map<string, { url: string; source: ProductImageSource }>();
    const rawPageRows = itemsRes.results || [];
    const unresolvedForCatalog: string[] = [];

    for (const r of rawPageRows) {
      let validOwnerUrl: string | null = null;
      if (typeof r.owner_image_url === 'string' && r.owner_image_url.trim()) {
        try {
          validOwnerUrl = validateOwnerProductImageUrl(r.owner_image_url);
        } catch {
          validOwnerUrl = null;
        }
      }
      if (validOwnerUrl) {
        ownerOverrides.set(r.sku, validOwnerUrl);
        resolvedImages.set(r.sku, { url: validOwnerUrl, source: { kind: 'OWNER_OVERRIDE' } });
      } else {
        unresolvedForCatalog.push(r.sku);
      }
    }

    let thumbMap = dbCacheKey ? thumbnailCacheByDb.get(dbCacheKey) : undefined;
    if (dbCacheKey && !thumbMap) {
      thumbMap = new Map();
      thumbnailCacheByDb.set(dbCacheKey, thumbMap);
    }

    if (unresolvedForCatalog.length > 0) {
      try {
        const keys = JSON.stringify(unresolvedForCatalog);
        const candidates =
          (
            await db
              .prepare(`
                WITH candidates AS (
                  SELECT rc.master_sku, r.channel, r.shop_id, r.item_id, r.variant_id,
                    CASE WHEN a.recipe_version_id=r.id THEN 'ACTIVE' ELSE 'DRAFT' END AS recipe_state,
                    CASE WHEN json_type(c.content_json,'$.imageUrl')='text' AND length(trim(json_extract(c.content_json,'$.imageUrl')))>0
                         THEN 'CATALOG_VARIANT' ELSE 'CATALOG_ITEM' END AS image_kind,
                    CASE WHEN json_type(c.content_json,'$.imageUrl')='text' AND length(trim(json_extract(c.content_json,'$.imageUrl')))>0
                         THEN json_extract(c.content_json,'$.imageUrl')
                         ELSE json_extract(c.content_json,'$.itemImageUrl') END AS image_url,
                    ROW_NUMBER() OVER(PARTITION BY rc.master_sku ORDER BY
                      CASE WHEN json_type(c.content_json,'$.imageUrl')='text' AND length(trim(json_extract(c.content_json,'$.imageUrl')))>0 THEN 0 ELSE 1 END,
                      CASE WHEN a.recipe_version_id=r.id THEN 0 ELSE 1 END,
                      c.changed_at DESC, r.channel, r.shop_id, r.item_id, r.variant_id) AS rank
                  FROM json_each(?) k
                  JOIN inventory_variant_recipe_components rc ON rc.master_sku=k.value
                  JOIN inventory_variant_recipe_versions r ON r.id=rc.recipe_version_id
                  JOIN inventory_catalog_variants c ON c.channel=r.channel AND c.shop_id=r.shop_id AND c.item_id=r.item_id AND c.variant_id=r.variant_id
                  JOIN shops s ON s.channel=r.channel AND s.shop_id=r.shop_id
                  LEFT JOIN inventory_active_recipe_versions a ON a.channel=r.channel AND a.shop_id=r.shop_id AND a.item_id=r.item_id AND a.variant_id=r.variant_id
                  WHERE rc.quantity=1
                    AND c.retired_at IS NULL
                    AND NOT EXISTS(SELECT 1 FROM inventory_variant_recipe_components other WHERE other.recipe_version_id=r.id AND other.master_sku<>rc.master_sku)
                    AND (a.recipe_version_id=r.id OR (a.recipe_version_id IS NULL AND r.version=(
                      SELECT MAX(v.version) FROM inventory_variant_recipe_versions v WHERE v.channel=r.channel AND v.shop_id=r.shop_id AND v.item_id=r.item_id AND v.variant_id=r.variant_id)))
                    AND (
                      (json_type(c.content_json,'$.imageUrl')='text' AND length(trim(json_extract(c.content_json,'$.imageUrl')))>0)
                      OR (json_type(c.content_json,'$.itemImageUrl')='text' AND length(trim(json_extract(c.content_json,'$.itemImageUrl')))>0)
                    )
                ) SELECT master_sku,channel,shop_id,item_id,variant_id,recipe_state,image_kind,image_url FROM candidates WHERE rank=1
              `)
              .bind(keys)
              .all<{
                master_sku: string;
                channel: string;
                shop_id: string;
                item_id: string;
                variant_id: string;
                recipe_state: 'ACTIVE' | 'DRAFT';
                image_kind: 'CATALOG_VARIANT' | 'CATALOG_ITEM';
                image_url: string;
              }>()
          ).results ?? [];
        for (const row of candidates) {
          const url = catalogImageUrl(row.image_url);
          if (url) {
            resolvedImages.set(row.master_sku, {
              url,
              source: {
                kind: row.image_kind,
                channel: row.channel,
                shopId: row.shop_id,
                itemId: row.item_id,
                variantId: row.variant_id,
                recipeState: row.recipe_state,
              },
            });
          }
        }
      } catch (err) {
        // Older schema has no catalog projection. Keep existing inventory list readable.
        if (
          !/no such table:.*inventory_(?:catalog_variants|variant_recipe_components|variant_recipe_versions|active_recipe_versions)/i.test(
            getErrorMessage(err)
          ) &&
          !/no such column:\s*c\.retired_at/i.test(getErrorMessage(err))
        ) {
          throw err;
        }
      }

      // Tier 4: Verified order_items.image_url fallback for remaining unresolved SKUs on this page (indexed via idx_order_items_sku)
      const unresolvedForOrdersAll = unresolvedForCatalog.filter((sku) => !resolvedImages.has(sku));
      const unresolvedForOrders: string[] = [];
      for (const sku of unresolvedForOrdersAll) {
        const cachedOrderThumb = thumbMap?.get(sku);
        if (
          cachedOrderThumb &&
          cachedOrderThumb.revision === dbRevision &&
          cacheNowMs - cachedOrderThumb.cachedAt < LIST_PRODUCTS_THUMBNAIL_TTL_MS
        ) {
          if (cachedOrderThumb.resolved) {
            resolvedImages.set(sku, cachedOrderThumb.resolved);
          }
        } else {
          unresolvedForOrders.push(sku);
        }
      }
      if (unresolvedForOrders.length > 0) {
        try {
          const hasOrderItemIds = await hasTableColumnCached(
            db,
            'order_items',
            'marketplace_item_id',
            orderItemsMarketplaceColCache
          );
          const orderKeys = JSON.stringify(unresolvedForOrders);
          const orderSql = hasOrderItemIds
            ? `
              WITH order_candidates AS (
                SELECT oi.sku AS master_sku, o.channel, o.shop_id, o.id AS order_id,
                  oi.marketplace_item_id, oi.marketplace_variant_id, oi.image_url,
                  ROW_NUMBER() OVER(PARTITION BY oi.sku ORDER BY oi.created_at DESC, oi.id DESC) AS rank
                FROM json_each(?) k
                JOIN order_items oi ON oi.sku = k.value
                JOIN orders o ON o.id = oi.order_id
                JOIN shops s ON s.channel = o.channel AND s.shop_id = o.shop_id
                WHERE oi.sku NOT IN ('TIKTOK_SKU', 'UNKNOWN_SKU')
                  AND oi.image_url IS NOT NULL AND length(trim(oi.image_url)) > 0
                  AND NOT EXISTS (
                    SELECT 1 FROM inventory_active_recipe_versions a
                    JOIN inventory_variant_recipe_components rc ON rc.recipe_version_id = a.recipe_version_id
                    WHERE a.channel = o.channel AND a.shop_id = o.shop_id
                      AND a.item_id = oi.marketplace_item_id AND a.variant_id = oi.marketplace_variant_id
                      AND (rc.master_sku <> oi.sku OR rc.quantity > 1)
                  )
              ) SELECT master_sku, channel, shop_id, order_id, marketplace_item_id, marketplace_variant_id, image_url FROM order_candidates WHERE rank = 1
            `
            : `
              WITH order_candidates AS (
                SELECT oi.sku AS master_sku, o.channel, o.shop_id, o.id AS order_id,
                  NULL AS marketplace_item_id, NULL AS marketplace_variant_id, oi.image_url,
                  ROW_NUMBER() OVER(PARTITION BY oi.sku ORDER BY oi.created_at DESC, oi.id DESC) AS rank
                FROM json_each(?) k
                JOIN order_items oi ON oi.sku = k.value
                JOIN orders o ON o.id = oi.order_id
                JOIN shops s ON s.channel = o.channel AND s.shop_id = o.shop_id
                WHERE oi.sku NOT IN ('TIKTOK_SKU', 'UNKNOWN_SKU')
                  AND oi.image_url IS NOT NULL AND length(trim(oi.image_url)) > 0
              ) SELECT master_sku, channel, shop_id, order_id, marketplace_item_id, marketplace_variant_id, image_url FROM order_candidates WHERE rank = 1
            `;
          const orderCandidates =
            (
              await db
                .prepare(orderSql)
                .bind(orderKeys)
                .all<{
                  master_sku: string;
                  channel: string;
                  shop_id: string;
                  order_id: string;
                  marketplace_item_id: string | null;
                  marketplace_variant_id: string | null;
                  image_url: string;
                }>()
            ).results ?? [];
          for (const row of orderCandidates) {
            const url = catalogImageUrl(row.image_url);
            if (url) {
              resolvedImages.set(row.master_sku, {
                url,
                source: {
                  kind: 'ORDER_ITEM',
                  channel: row.channel,
                  shopId: row.shop_id,
                  orderId: row.order_id,
                  itemId: row.marketplace_item_id ?? null,
                  variantId: row.marketplace_variant_id ?? null,
                },
              });
            }
          }
        } catch (err) {
          if (!isMissingTableError(err)) throw err;
        }
        if (thumbMap) {
          for (const sku of unresolvedForOrders) {
            if (thumbMap.size >= 500) {
              const firstKey = thumbMap.keys().next().value;
              if (firstKey !== undefined) thumbMap.delete(firstKey);
            }
            thumbMap.set(sku, {
              resolved: resolvedImages.get(sku) ?? null,
              cachedAt: cacheNowMs,
              revision: dbRevision,
            });
          }
        }
      }
    }

    let activePools: ActivePoolOption[] = [];
    const poolBalancesBySku = new Map<string, ProductPoolBalanceItem[]>();
    try {
      const poolRes = await db
        .prepare('SELECT id, name FROM inventory_pools WHERE archived_at IS NULL ORDER BY created_at ASC, id ASC LIMIT 20')
        .all<{ id: string; name: string }>();
      activePools = (poolRes.results ?? [])
        .filter((p) => p && typeof p.id === 'string' && typeof p.name === 'string')
        .map((p) => ({ id: p.id, name: p.name }));
      if (rawPageRows.length > 0 && activePools.length > 0) {
        const skuKeys = JSON.stringify(rawPageRows.map((r) => r.sku));
        const balRes = await db
          .prepare(
            `SELECT b.master_sku, b.pool_id, p.name AS pool_name, b.quantity
             FROM json_each(?) k
             JOIN inventory_pool_draft_balances b ON b.master_sku = k.value
             JOIN inventory_pools p ON p.id = b.pool_id
             WHERE p.archived_at IS NULL
             ORDER BY p.created_at ASC, p.id ASC`
          )
          .bind(skuKeys)
          .all<{ master_sku: string; pool_id: string; pool_name: string; quantity: number }>();
        for (const b of balRes.results ?? []) {
          const arr = poolBalancesBySku.get(b.master_sku) ?? [];
          arr.push({ poolId: b.pool_id, poolName: b.pool_name, quantity: Number(b.quantity || 0) });
          poolBalancesBySku.set(b.master_sku, arr);
        }
      }
    } catch (err: unknown) {
      if (!isMissingTableError(err) && !/no such column:\s*archived_at/i.test(getErrorMessage(err))) {
        throw err;
      }
    }

    const items: ProductViewItem[] = rawPageRows.map((r) => ({
      id: r.id,
      sku: r.sku,
      owner_image_url: ownerOverrides.get(r.sku) ?? null,
      image_url: resolvedImages.get(r.sku)?.url ?? null,
      image_source: resolvedImages.get(r.sku)?.source ?? null,
      pool_balances: poolBalancesBySku.get(r.sku) ?? [],
      barcode: r.barcode ?? null,
      product_name: r.product_name,
      shelf_location: r.shelf_location || defaultPolicy.marketplaceUnassignedShelfLocation,
      stock_quantity: Number(r.stock_quantity || 0),
      reserved_quantity: Number(r.reserved_quantity || 0),
      available_stock: Number(r.available_stock || 0),
      min_stock_alert: Number(r.min_stock_alert ?? defaultPolicy.minStockAlert),
      cost_price: Number(r.cost_price || 0),
      selling_price: Number(r.selling_price || 0),
      daily_sales_velocity: Number(r.daily_sales_velocity || 0),
      updated_at: Number(r.updated_at || 0),
      parent_sku: r.parent_sku ?? null,
      variant_name: r.variant_name ?? null,
      category_tag: r.category_tag ?? null,
      status: (r.status as 'ACTIVE' | 'HIDDEN') || 'ACTIVE',
      unit_price: Number(r.unit_price || 0),
      weight_g: Number(r.weight_g || 0),
      lead_time_days: Number(r.lead_time_days || defaultPolicy.leadTimeDays),
      safety_buffer: Number(r.safety_buffer || defaultPolicy.safetyBuffer),
    }));

    return {
      items,
      activePools,
      total: Number(countRes?.total || 0),
      tabCounts: {
        all: Number(tabCountsRes?.count_all || 0),
        active: Number(tabCountsRes?.count_active || 0),
        lowStock: Number(tabCountsRes?.count_low || 0),
        warning: Number(tabCountsRes?.count_low || 0),
        outOfStock: Number(tabCountsRes?.count_oos || 0),
        out: Number(tabCountsRes?.count_oos || 0),
        hidden: Number(tabCountsRes?.count_hidden || 0),
      },
    };
  }

  /**
   * Owner product thumbnail override (Spec §5): validates HTTPS or relative assets/* URL (or null to clear)
   * and returns the resolved product thumbnail according to the 4-tier priority chain.
   */
  async setProductOwnerImage(
    db: D1Database,
    params: {
      readonly sku: string;
      readonly imageUrl: unknown;
      readonly operatorId: string;
    }
  ): Promise<{
    readonly sku: string;
    readonly owner_image_url: string | null;
    readonly image_url: string | null;
    readonly image_source: ProductImageSource | null;
  }> {
    const cleanSku = typeof params?.sku === 'string' ? params.sku.trim() : '';
    if (!cleanSku) {
      throw new InventoryLedgerError('INVALID_SKU', 400, 'SKU is required.');
    }
    const normalizedUrl = validateOwnerProductImageUrl(params?.imageUrl);
    await this.assertMigration0009Ready(db);

    const hasOwnerImageCol = await hasTableColumnCached(
      db,
      'inventory_products',
      'owner_image_url',
      productOwnerImageColumnCache
    );
    if (!hasOwnerImageCol) {
      throw new InventoryLedgerError(
        'MIGRATION_0016_REQUIRED',
        503,
        'Migration 0016 (inventory_products.owner_image_url) is required before setting product image overrides.'
      );
    }

    const current = await db
      .prepare('SELECT sku, selling_price, cost_price FROM inventory WHERE sku = ? LIMIT 1')
      .bind(cleanSku)
      .first<{ sku: string; selling_price?: number; cost_price?: number }>();
    if (!current) {
      throw new InventoryLedgerError('SKU_NOT_FOUND', 404, `SKU "${cleanSku}" not found in inventory.`);
    }

    const now = Date.now();
    const operatorId = typeof params?.operatorId === 'string' && params.operatorId.trim() ? params.operatorId.trim() : 'system';
    const upsertStmt = db
      .prepare(
        `INSERT INTO inventory_products (
           id, sku, status, unit_price, cost_price, owner_image_url, updated_at
         ) VALUES (?, ?, 'ACTIVE', ?, ?, ?, ?)
         ON CONFLICT(sku) DO UPDATE SET
           owner_image_url = excluded.owner_image_url,
           updated_at = excluded.updated_at;`
      )
      .bind(
        `prod_${cleanSku}`,
        cleanSku,
        Number(current.selling_price ?? 0),
        Number(current.cost_price ?? 0),
        normalizedUrl,
        now
      );

    const auditStmt = db
      .prepare(
        `INSERT INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
         VALUES (?, ?, 'PRODUCT_IMAGE_OVERRIDE', 'INVENTORY_PRODUCT', ?, ?, ?);`
      )
      .bind(
        `audit_img_${now}_${Math.random().toString(36).slice(2, 8)}`,
        operatorId,
        cleanSku,
        normalizedUrl ? `Set owner image override for ${cleanSku}` : `Cleared owner image override for ${cleanSku}`,
        now
      );

    await db.batch([upsertStmt, auditStmt]);
    invalidateInventoryProductReadCaches(db, cleanSku);

    const refreshed = await this.listProducts(db, { search: cleanSku, limit: 50 });
    const match = refreshed.items.find((item) => item.sku === cleanSku);
    return {
      sku: cleanSku,
      owner_image_url: normalizedUrl,
      image_url: match?.image_url ?? normalizedUrl,
      image_source: match?.image_source ?? (normalizedUrl ? { kind: 'OWNER_OVERRIDE' } : null),
    };
  }

  /**
   * Alias for listProducts matching ShipXanh/ERP conventions.
   */
  async getProductsList(db: D1Database, params: ListProductsParams = {}): Promise<ListProductsResult> {
    return this.listProducts(db, params);
  }

  /**
   * Creates a new physical SKU and its catalog metadata; edits use dedicated ledger-safe writers.
   */
  async upsertProduct(db: D1Database, input: UpsertProductInput): Promise<{ success: boolean; sku: string }> {
    const cleanSku = typeof input?.sku === 'string' ? input.sku.trim() : '';
    if (!cleanSku) {
      throw new InventoryLedgerError('INVALID_INPUT', 400, 'SKU is required.');
    }
    if (input.minStockAlert !== undefined && (!Number.isSafeInteger(input.minStockAlert) || input.minStockAlert < 0)) {
      throw new InventoryLedgerError('INVALID_STOCK_ALERT_THRESHOLD',400,'Threshold must be a nonnegative integer.');
    }
    const openingStock = input.stockQuantity ?? 0;
    if (!Number.isSafeInteger(openingStock) || openingStock < 0) {
      throw new InventoryLedgerError('INVALID_INPUT', 400, 'stockQuantity must be a nonnegative integer.');
    }
    const cleanName = String(input?.productName ?? (input as any)?.variantName ?? '').trim();
    if (!cleanName) {
      throw new InventoryLedgerError('INVALID_INPUT', 400, 'productName is required.');
    }

    await this.assertMigration0009Ready(db);
    const { policy: defaultPolicy } = await loadInventoryDefaultsPolicy(db);

    const now = Date.now();
    const invId = `inv_${cleanSku}`;
    const prodId = `prod_${cleanSku}`;
    const hasSettings = await hasSystemAuthSettingsTable(db);
    const upsertCostStatus: 'VERIFIED_ZERO' | 'CONFIGURED' | 'UNKNOWN' =
      input.costPrice !== undefined ? (input.costPrice === 0 ? 'VERIFIED_ZERO' : 'CONFIGURED') : 'UNKNOWN';

    const createInvStmt = db.prepare(`
      INSERT INTO inventory (
          id, sku, barcode, product_name, shelf_location,
          stock_quantity, reserved_quantity, min_stock_alert,
          cost_price, selling_price, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)
    `).bind(
      invId,
      cleanSku,
      input.barcode ?? null,
      cleanName,
      input.shelfLocation?.trim() || defaultPolicy.manualProductShelfLocation,
      input.stockQuantity ?? 0,
      input.minStockAlert ?? defaultPolicy.minStockAlert,
      input.costPrice ?? 0,
      input.sellingPrice ?? 0,
      now
    );

    const createProdStmt = db.prepare(`
      INSERT INTO inventory_products (
          id, sku, parent_sku, variant_name, category_tag,
          status, unit_price, cost_price, weight_g,
        lead_time_days, safety_buffer, updated_at
      )
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      WHERE EXISTS (
        SELECT 1 FROM inventory i
        WHERE i.sku = ? AND i.id = ? AND i.cost_price = ? AND i.updated_at = ?
      )
    `).bind(
      prodId,
      cleanSku,
      input.parentSku ?? null,
        input.variantName ?? null,
        input.categoryTag ?? null,
        input.status || 'ACTIVE',
        input.sellingPrice ?? 0,
        input.costPrice ?? 0,
      input.weightG ?? 0,
      input.leadTimeDays ?? defaultPolicy.leadTimeDays,
      input.safetyBuffer ?? defaultPolicy.safetyBuffer,
      now,
      cleanSku,
      invId,
      input.costPrice ?? 0,
      now
    );

    const createStmts: D1PreparedStatement[] = [createInvStmt, createProdStmt];
    if (openingStock > 0) {
      createStmts.push(db.prepare(`
        INSERT INTO stock_movements_ledger (
          id, idempotency_key, sku, movement_type, delta_physical, delta_reserved,
          physical_after, reserved_after, operator_id, note, created_at
        ) VALUES (?, ?, ?, 'MANUAL_EDIT', ?, 0, ?, 0, ?, ?, ?)
      `).bind(
        `mov_open_${cleanSku}_${now}`,
        `sku_opening:${cleanSku}:${now}`,
        cleanSku,
        openingStock,
        openingStock,
        input.operatorId || 'system',
        'Opening balance recorded during SKU creation',
        now
      ));
    }
    if (hasSettings) {
      const provStmt = buildConditionalCostProvenanceUpsertStatement(
        db,
        cleanSku,
        upsertCostStatus,
        now,
        invId,
        now,
        input.costPrice ?? 0
      );
      if (provStmt) createStmts.push(provStmt);
    }

    try {
      const results = await db.batch(createStmts);
      const insertedInv = Number((results[0] as any)?.meta?.changes ?? 0);
      if (insertedInv === 0) {
        throw new InventoryLedgerError('SKU_ALREADY_EXISTS', 409, `SKU ${cleanSku} already exists in physical inventory.`);
      }
    } catch (err: unknown) {
      if (err instanceof InventoryLedgerError) throw err;
      const errMsg = `${(err as any)?.message ?? ''} ${(err as any)?.cause?.message ?? ''}`;
      if (/UNIQUE constraint failed|SQLITE_CONSTRAINT/i.test(errMsg)) {
        throw new InventoryLedgerError('SKU_ALREADY_EXISTS', 409, `SKU ${cleanSku} already exists in physical inventory.`);
      }
      if (isMissingTableError(err)) {
        throw new InventoryLedgerError(
          'MIGRATION_0009_REQUIRED',
          503,
          'Migration 0009 (stock_movements_ledger & inventory_products) is required before any inventory write operation.'
        );
      }
      throw err;
    }

    invalidateInventoryProductReadCaches(db, cleanSku);
    return { success: true, sku: cleanSku };
  }

  private validateNewSkuFormat(raw: unknown): string {
    if (typeof raw !== 'string') {
      throw new InventoryLedgerError('INVALID_INPUT', 400, 'newSku must be a string.');
    }
    const clean = raw.trim();
    if (!clean || clean.length > 128 || /[\u0000-\u001f\u007f]/.test(clean)) {
      throw new InventoryLedgerError('INVALID_INPUT', 400, 'newSku must be 1-128 valid characters.');
    }
    return clean;
  }

  private async validateSkuRenamePreconditions(
    db: D1Database,
    oldSku: string,
    newSku: string,
    reservedQty: number
  ): Promise<void> {
    if (reservedQty > 0) {
      throw new InventoryLedgerError('SKU_HAS_ACTIVE_RESERVATION', 409, `Cannot rename SKU ${oldSku} while reserved stock (${reservedQty}) exists.`);
    }
    try {
      const resRow = await db
        .prepare(
          `SELECT 1 AS hit FROM inventory_order_reservation_components c
           JOIN inventory_order_reservations r ON r.id = c.reservation_id
           WHERE c.master_sku = ? AND r.state IN ('RESERVED', 'FULFILLED') LIMIT 1`
        )
        .bind(oldSku)
        .first<{ hit?: number }>();
      if (resRow) {
        throw new InventoryLedgerError('SKU_HAS_ACTIVE_RESERVATION', 409, `Cannot rename SKU ${oldSku} referenced by active or fulfilled order reservations.`);
      }
    } catch (err: unknown) {
      if (err instanceof InventoryLedgerError) throw err;
      if (!isMissingTableError(err)) throw err;
    }
    const [dupInv, dupProd] = await Promise.all([
      db.prepare('SELECT 1 AS hit FROM inventory WHERE sku = ? LIMIT 1').bind(newSku).first<{ hit?: number }>(),
      db.prepare('SELECT 1 AS hit FROM inventory_products WHERE sku = ? LIMIT 1').bind(newSku).first<{ hit?: number }>(),
    ]);
    if (dupInv || dupProd) {
      throw new InventoryLedgerError('SKU_ALREADY_EXISTS', 409, `SKU ${newSku} already exists.`);
    }
  }

  private async buildRenameDependentStatements(db: D1Database, oldSku: string, newSku: string, now: number): Promise<D1PreparedStatement[]> {
    const tblRes = await db
      .prepare(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (
          'sku_channel_mappings', 'inventory_pool_draft_balances',
          'inventory_pool_draft_transfers', 'inventory_variant_recipe_components',
          'purchase_order_items'
        )`
      )
      .all<{ name: string }>();
    const existingTables = new Set((tblRes.results ?? []).map((r) => r.name));
    const stmts: D1PreparedStatement[] = [
      db.prepare('UPDATE inventory_products SET parent_sku = ?, updated_at = ? WHERE parent_sku = ?').bind(newSku, now, oldSku),
    ];
    if (existingTables.has('sku_channel_mappings')) {
      stmts.push(db.prepare('UPDATE sku_channel_mappings SET master_sku = ? WHERE master_sku = ?').bind(newSku, oldSku));
    }
    if (existingTables.has('inventory_pool_draft_balances')) {
      stmts.push(db.prepare('UPDATE inventory_pool_draft_balances SET master_sku = ? WHERE master_sku = ?').bind(newSku, oldSku));
    }
    if (existingTables.has('inventory_pool_draft_transfers')) {
      stmts.push(db.prepare('UPDATE inventory_pool_draft_transfers SET master_sku = ? WHERE master_sku = ?').bind(newSku, oldSku));
    }
    if (existingTables.has('inventory_variant_recipe_components')) {
      stmts.push(db.prepare('UPDATE inventory_variant_recipe_components SET master_sku = ? WHERE master_sku = ?').bind(newSku, oldSku));
    }
    if (existingTables.has('purchase_order_items')) {
      stmts.push(db.prepare('UPDATE purchase_order_items SET sku = ? WHERE sku = ?').bind(newSku, oldSku));
    }
    return stmts;
  }

  private mapPoolEditError(err: unknown): never {
    if (err instanceof InventoryLedgerError) throw err;
    if (isMissingTableError(err)) {
      throw new InventoryLedgerError('POOL_SCHEMA_UNAVAILABLE', 503, 'Pool draft tables (Migration 0015) are required.');
    }
    const msg = getErrorMessage(err);
    if (/\bPOOL_NOT_FOUND\b/.test(msg)) {
      throw new InventoryLedgerError('POOL_NOT_FOUND', 404, msg);
    }
    const match = msg.match(/\b(POOL_INSUFFICIENT_SOURCE|POOL_ALLOCATION_STALE|POOL_ALLOCATION_LIMIT|POOL_ARCHIVED|POOL_INVALID_CANONICAL_BALANCE)\b/);
    if (match) {
      throw new InventoryLedgerError(match[1], 409, msg);
    }
    throw err;
  }

  private async validateMultiPoolBalances(
    db: D1Database,
    poolBalances: ReadonlyArray<{ readonly poolId: string; readonly quantity: number }>
  ): Promise<Array<{ poolId: string; quantity: number }>> {
    try {
      await db.prepare('SELECT 1 FROM inventory_pool_draft_balances LIMIT 1').first();
    } catch (err: unknown) {
      this.mapPoolEditError(err);
    }
    const seenPools = new Set<string>();
    const cleanEntries: Array<{ poolId: string; quantity: number }> = [];
    for (const entry of poolBalances) {
      const pid = normalizeTargetPoolId(entry?.poolId);
      if (typeof pid !== 'string' || seenPools.has(pid)) {
        throw new InventoryLedgerError('INVALID_POOL_INPUT', 400, 'Each poolBalances entry must specify a unique poolId.');
      }
      const qty = parseFiniteInteger(entry?.quantity);
      if (qty === null || qty < 0) {
        throw new InventoryLedgerError('INVALID_POOL_INPUT', 400, 'Pool stock quantity must be a non-negative integer.');
      }
      seenPools.add(pid);
      await this.assertPoolWritable(db, pid);
      cleanEntries.push({ poolId: pid, quantity: qty });
    }
    return cleanEntries;
  }

  private async applyMultiPoolStockEdit(
    db: D1Database,
    opts: {
      readonly sku: string;
      readonly currentPhysical: number;
      readonly currentReserved: number;
      readonly cleanEntries: ReadonlyArray<{ readonly poolId: string; readonly quantity: number }>;
      readonly sharedQuantity: number;
      readonly operatorId: string;
      readonly note?: string;
    }
  ): Promise<void> {
    const seenPools = new Set(opts.cleanEntries.map((e) => e.poolId));
    let existingRows: Array<{ pool_id: string; quantity: number }> = [];
    try {
      existingRows =
        (
          await db
            .prepare('SELECT pool_id, quantity FROM inventory_pool_draft_balances WHERE master_sku = ?')
            .bind(opts.sku)
            .all<{ pool_id: string; quantity: number }>()
        ).results ?? [];
    } catch (err: unknown) {
      this.mapPoolEditError(err);
    }
    const oldMap = new Map<string, number>();
    let untouchedSum = 0;
    for (const r of existingRows) {
      const q = Math.max(0, Number(r.quantity || 0));
      oldMap.set(r.pool_id, q);
      if (!seenPools.has(r.pool_id)) untouchedSum += q;
    }
    const suppliedSum = opts.cleanEntries.reduce((s, e) => s + e.quantity, 0);
    const targetPhysical = suppliedSum + untouchedSum + opts.sharedQuantity + opts.currentReserved;
    const deltaPhysical = targetPhysical - opts.currentPhysical;
    const releases: Array<{ poolId: string; qty: number }> = [];
    const allocations: Array<{ poolId: string; qty: number }> = [];
    for (const e of opts.cleanEntries) {
      const oldQty = oldMap.get(e.poolId) ?? 0;
      if (oldQty > e.quantity) releases.push({ poolId: e.poolId, qty: oldQty - e.quantity });
      else if (e.quantity > oldQty) allocations.push({ poolId: e.poolId, qty: e.quantity - oldQty });
    }
    const now = Date.now();
    const stamp = now.toString(36);
    const buildTransferStmt = (fromPoolId: string | null, toPoolId: string | null, qty: number, idx: number) => {
      const opId = `qe_${stamp}_${idx}_${Math.random().toString(36).slice(2, 8)}`;
      return db
        .prepare(
          'INSERT INTO inventory_pool_draft_transfers(operation_id, master_sku, from_pool_id, to_pool_id, quantity, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
        )
        .bind(opId, opts.sku, fromPoolId, toPoolId, qty, opts.operatorId, now);
    };
    let seq = 0;
    const releaseStmts = releases.map((rel) => buildTransferStmt(rel.poolId, null, rel.qty, ++seq));
    const allocStmts = allocations.map((alloc) => buildTransferStmt(null, alloc.poolId, alloc.qty, ++seq));
    if (deltaPhysical === 0) {
      const combined = [...releaseStmts, ...allocStmts];
      if (combined.length > 0) {
        try {
          await db.batch(combined);
        } catch (err: unknown) {
          this.mapPoolEditError(err);
        }
      }
      return;
    }
    if (deltaPhysical > 0) {
      await this.adjustStockAtomic(db, {
        idempotencyKey: `manual:${opts.sku}:${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        sku: opts.sku,
        deltaPhysical,
        deltaReserved: 0,
        movementType: 'MANUAL_EDIT',
        poolId: null,
        writeScopeOperation: 'ADJUST',
        operatorId: opts.operatorId,
        note: opts.note || `Quick multi-pool stock edit +${deltaPhysical}`,
      });
    }
    if (releaseStmts.length > 0) {
      try {
        await db.batch(releaseStmts);
      } catch (err: unknown) {
        this.mapPoolEditError(err);
      }
    }
    if (deltaPhysical < 0) {
      await this.adjustStockAtomic(db, {
        idempotencyKey: `manual:${opts.sku}:${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        sku: opts.sku,
        deltaPhysical,
        deltaReserved: 0,
        movementType: 'MANUAL_EDIT',
        poolId: null,
        writeScopeOperation: 'ADJUST',
        operatorId: opts.operatorId,
        note: opts.note || `Quick multi-pool stock edit ${deltaPhysical}`,
      });
    }
    if (allocStmts.length > 0) {
      try {
        await db.batch(allocStmts);
      } catch (err: unknown) {
        this.mapPoolEditError(err);
      }
    }
  }

  /**
   * Quick in-place editor for SKU name, code rename, shelf/alert, multi-pool stock, and selling/cost prices.
   */
  async quickEditSku(
    db: D1Database,
    params: {
      readonly sku: string;
      readonly newSku?: string;
      readonly productName?: string;
      readonly shelfLocation?: string;
      readonly minStockAlert?: number;
      readonly poolBalances?: ReadonlyArray<{ readonly poolId: string; readonly quantity: number }>;
      readonly sharedQuantity?: number;
      readonly stockQuantity?: number;
      readonly deltaPhysical?: number;
      readonly deltaStock?: number;
      readonly poolId?: string | null;
      readonly sellingPrice?: number;
      readonly costPrice?: number;
      readonly operatorId: string;
      readonly note?: string;
    }
  ): Promise<{ success: boolean; sku: string; previousSku?: string; renamed?: boolean; poolId?: string | null }> {
    const cleanSku = typeof params?.sku === 'string' ? params.sku.trim() : '';
    if (!cleanSku) {
      throw new InventoryLedgerError('INVALID_INPUT', 400, 'SKU is required.');
    }

    await this.assertMigration0009Ready(db);

    if (params.productName !== undefined) {
      if (typeof params.productName !== 'string' || !params.productName.trim() || params.productName.trim().length > 255) {
        throw new InventoryLedgerError('INVALID_INPUT', 400, 'productName must be 1-255 characters.');
      }
    }
    if (params.shelfLocation !== undefined) {
      if (typeof params.shelfLocation !== 'string' || params.shelfLocation.trim().length > 64) {
        throw new InventoryLedgerError('INVALID_INPUT', 400, 'shelfLocation must be at most 64 characters.');
      }
    }
    if (params.minStockAlert !== undefined) {
      const parsedAlert = parseFiniteInteger(params.minStockAlert);
      if (parsedAlert === null || parsedAlert < 0) {
        throw new InventoryLedgerError('INVALID_STOCK_ALERT_THRESHOLD', 400, 'Threshold must be a nonnegative integer.');
      }
    }

    const cleanNewSku = params.newSku !== undefined ? this.validateNewSkuFormat(params.newSku) : undefined;
    const isRename = Boolean(cleanNewSku && cleanNewSku !== cleanSku);

    const targetPoolId = normalizeTargetPoolId(params.poolId);
    const current = await db
      .prepare('SELECT * FROM inventory WHERE sku = ? LIMIT 1')
      .bind(cleanSku)
      .first<InventoryEntity>();

    if (!current) {
      throw new InventoryLedgerError('SKU_NOT_FOUND', 404, `SKU ${cleanSku} not found.`);
    }

    if (isRename && cleanNewSku) {
      await this.validateSkuRenamePreconditions(db, cleanSku, cleanNewSku, Number(current.reserved_quantity ?? 0));
    }

    const isMultiPool = Array.isArray(params.poolBalances);
    let sharedQuantityValue = 0;
    let cleanPoolBalances: Array<{ poolId: string; quantity: number }> | undefined;
    let parsedDelta: number | null = null;
    let parsedStock: number | null = null;

    if (isMultiPool) {
      if (targetPoolId !== undefined) {
        throw new InventoryLedgerError('INVALID_POOL_INPUT', 400, 'Cannot combine poolId with multi-pool poolBalances.');
      }
      const rawShared = params.sharedQuantity === undefined ? 0 : parseFiniteInteger(params.sharedQuantity);
      if (rawShared === null || rawShared < 0) {
        throw new InventoryLedgerError('INVALID_INPUT', 400, 'sharedQuantity must be a non-negative integer.');
      }
      sharedQuantityValue = rawShared;
      cleanPoolBalances = await this.validateMultiPoolBalances(db, params.poolBalances!);
    } else {
      const rawDelta = params.deltaPhysical !== undefined ? params.deltaPhysical : params.deltaStock;
      if (rawDelta !== undefined) {
        parsedDelta = parseFiniteInteger(rawDelta);
        if (parsedDelta === null) {
          throw new InventoryLedgerError('INVALID_INPUT', 400, 'deltaPhysical must be a finite integer.');
        }
      } else if (params.stockQuantity !== undefined) {
        parsedStock = parseFiniteInteger(params.stockQuantity);
        if (parsedStock === null || parsedStock < 0) {
          throw new InventoryLedgerError('INVALID_INPUT', 400, 'stockQuantity must be a non-negative integer.');
        }
      }
    }

    const newSelling = params.sellingPrice !== undefined ? parseFiniteNumber(params.sellingPrice) : current.selling_price;
    const newCost = params.costPrice !== undefined ? parseFiniteNumber(params.costPrice) : current.cost_price;
    if (newSelling === null || newSelling < 0 || newCost === null || newCost < 0) {
      throw new InventoryLedgerError('INVALID_INPUT', 400, 'sellingPrice and costPrice must be non-negative numbers.');
    }

    const targetSku = isRename && cleanNewSku ? cleanNewSku : cleanSku;

    if (cleanPoolBalances) {
      await this.applyMultiPoolStockEdit(db, {
        sku: cleanSku,
        currentPhysical: Number(current.stock_quantity ?? 0),
        currentReserved: Number(current.reserved_quantity ?? 0),
        cleanEntries: cleanPoolBalances,
        sharedQuantity: sharedQuantityValue,
        operatorId: params.operatorId,
        note: params.note,
      });
    } else if (parsedDelta !== null && parsedDelta !== 0) {
      const idempotencyKey = `manual:${cleanSku}:${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      await this.adjustStockAtomic(db, {
        idempotencyKey,
        sku: cleanSku,
        deltaPhysical: parsedDelta,
        deltaReserved: 0,
        movementType: 'MANUAL_EDIT',
        poolId: targetPoolId,
        writeScopeOperation: 'ADJUST',
        operatorId: params.operatorId,
        note: params.note || `Quick stock delta ${parsedDelta > 0 ? `+${parsedDelta}` : parsedDelta}`,
      });
    } else if (parsedStock !== null && parsedStock !== current.stock_quantity) {
      const deltaPhysical = parsedStock - current.stock_quantity;
      const idempotencyKey = `manual:${cleanSku}:${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      await this.adjustStockAtomic(db, {
        idempotencyKey,
        sku: cleanSku,
        deltaPhysical,
        deltaReserved: 0,
        movementType: 'MANUAL_EDIT',
        poolId: targetPoolId,
        writeScopeOperation: 'ADJUST',
        operatorId: params.operatorId,
        note: params.note || `Quick stock edit to ${parsedStock}`,
      });
    }

    const { policy: editPolicy } = await loadInventoryDefaultsPolicy(db);
    const newName = params.productName !== undefined ? params.productName.trim() : current.product_name;
    const newShelf =
      params.shelfLocation !== undefined
        ? params.shelfLocation.trim() || editPolicy.manualProductShelfLocation
        : current.shelf_location;
    const newAlert = params.minStockAlert !== undefined ? (parseFiniteInteger(params.minStockAlert) ?? current.min_stock_alert) : current.min_stock_alert;

    const metaStamp = Date.now();
    const hasSettings = await hasSystemAuthSettingsTable(db);
    const renameNormChanged = isRename && targetSku.toUpperCase() !== cleanSku.toUpperCase();
    let carriedStatus: 'VERIFIED_ZERO' | 'CONFIGURED' | 'UNKNOWN' | null = null;
    if (hasSettings && params.costPrice === undefined && renameNormChanged) {
      const verifiedZeroSkus = await loadVerifiedZeroCostSkus(db);
      carriedStatus = resolveSkuCostStatus(Number(current.cost_price ?? 0), cleanSku, verifiedZeroSkus);
    }

    const batchStmts: D1PreparedStatement[] = [
      db
        .prepare('UPDATE inventory SET sku = ?, product_name = ?, shelf_location = ?, min_stock_alert = ?, selling_price = ?, cost_price = ?, updated_at = ? WHERE sku = ?')
        .bind(targetSku, newName, newShelf, newAlert, newSelling, newCost, metaStamp, cleanSku),
      db
        .prepare('UPDATE inventory_products SET sku = ?, unit_price = ?, cost_price = ?, updated_at = ? WHERE sku = ?')
        .bind(targetSku, newSelling, newCost, metaStamp, cleanSku),
    ];
    if (isRename && cleanNewSku) {
      const depStmts = await this.buildRenameDependentStatements(db, cleanSku, cleanNewSku, metaStamp);
      batchStmts.push(...depStmts);
    }
    if (hasSettings) {
      const nextStatus: 'VERIFIED_ZERO' | 'CONFIGURED' | 'UNKNOWN' | null =
        params.costPrice !== undefined
          ? newCost === 0
            ? 'VERIFIED_ZERO'
            : 'CONFIGURED'
          : carriedStatus;
      if (nextStatus !== null) {
        const targetProv = buildCostProvenanceUpsertStatement(db, targetSku, nextStatus, metaStamp);
        if (targetProv) batchStmts.push(targetProv);
      }
      if (renameNormChanged) {
        const clearOldProv = buildCostProvenanceUpsertStatement(db, cleanSku, 'UNKNOWN', metaStamp);
        if (clearOldProv) batchStmts.push(clearOldProv);
      }
    }

    try {
      await db.batch(batchStmts);
    } catch (err: unknown) {
      if (isMissingTableError(err)) {
        throw new InventoryLedgerError(
          'MIGRATION_0009_REQUIRED',
          503,
          'Migration 0009 (stock_movements_ledger & inventory_products) is required before any inventory write operation.'
        );
      }
      throw err;
    }

    invalidateInventoryProductReadCaches(db, cleanSku);
    if (targetSku !== cleanSku) invalidateInventoryProductReadCaches(db, targetSku);

    return {
      success: true,
      sku: targetSku,
      ...(isRename ? { previousSku: cleanSku, renamed: true } : {}),
      ...(targetPoolId !== undefined ? { poolId: targetPoolId } : {}),
    };
  }

  /**
   * Safe hide or delete product. Refuses hard delete if physical or reserved stock exists.
   */
  async hideOrDeleteProduct(
    db: D1Database,
    sku: string,
    action: 'HIDE' | 'DELETE'
  ): Promise<{ success: boolean; action: string }> {
    const cleanSku = typeof sku === 'string' ? sku.trim() : '';
    if (!cleanSku) {
      throw new InventoryLedgerError('INVALID_INPUT', 400, 'SKU is required.');
    }

    await this.assertMigration0009Ready(db);

    const current = await db
      .prepare('SELECT * FROM inventory WHERE sku = ? LIMIT 1')
      .bind(cleanSku)
      .first<InventoryEntity>();

    if (!current) {
      throw new InventoryLedgerError('SKU_NOT_FOUND', 404, `SKU ${cleanSku} not found.`);
    }

    const now = Date.now();

    if (action === 'DELETE') {
      if (current.stock_quantity > 0 || current.reserved_quantity > 0) {
        throw new InventoryLedgerError(
          'CANNOT_DELETE_ACTIVE_STOCK',
          400,
          `Cannot delete SKU ${cleanSku} with positive stock (${current.stock_quantity}) or reservations (${current.reserved_quantity}). Hide product instead.`
        );
      }
      try {
        const deleteStmts: D1PreparedStatement[] = [
          db.prepare('DELETE FROM inventory WHERE sku = ?').bind(cleanSku),
          db.prepare('DELETE FROM inventory_products WHERE sku = ?').bind(cleanSku),
        ];
        if (await hasSystemAuthSettingsTable(db)) {
          const provClear = buildCostProvenanceUpsertStatement(db, cleanSku, 'UNKNOWN', now);
          if (provClear) deleteStmts.push(provClear);
        }
        await db.batch(deleteStmts);
      } catch (err: unknown) {
        if (isMissingTableError(err)) {
          throw new InventoryLedgerError(
            'MIGRATION_0009_REQUIRED',
            503,
            'Migration 0009 (stock_movements_ledger & inventory_products) is required before any inventory write operation.'
          );
        }
        throw err;
      }
      invalidateInventoryProductReadCaches(db, cleanSku);
      return { success: true, action: 'DELETED' };
    }

    // HIDE action
    try {
      await db
        .prepare("UPDATE inventory_products SET status = 'HIDDEN', updated_at = ? WHERE sku = ?")
        .bind(now, cleanSku)
        .run();
    } catch (err: unknown) {
      if (isMissingTableError(err)) {
        throw new InventoryLedgerError(
          'MIGRATION_0009_REQUIRED',
          503,
          'Migration 0009 (stock_movements_ledger & inventory_products) is required before any inventory write operation.'
        );
      }
      throw err;
    }

    invalidateInventoryProductReadCaches(db, cleanSku);
    return { success: true, action: 'HIDDEN' };
  }

  // ==============================================================================
  // Bulk Adjust & Idempotent Rollback
  // ==============================================================================

  /**
   * Previews mathematical bulk adjustments on stock or prices and emits an immutable SHA-256 previewToken.
   */
  async previewBulkAdjust(db: D1Database, params: any): Promise<any> {
    const isArrayInput = Array.isArray(params);
    const shopId = !isArrayInput && typeof params?.shopId === 'string' ? params.shopId.trim() || null : null;
    const scopeShopIds = !isArrayInput ? normalizeScopeShopIds(params?.scopeShopIds) : null;
    const targetPoolId = !isArrayInput ? normalizeTargetPoolId(params?.poolId) : undefined;
    const effectivePoolId: string | null = typeof targetPoolId === 'string' ? targetPoolId : null;
    const runtimeEnabled = await isPoolRuntimeEnabled(db);
    const hasPoolCol = await hasTableColumnCached(db, 'stock_movements_ledger', 'pool_id', ledgerPoolColumnCache);

    if (effectivePoolId !== null) {
      if (!hasPoolCol) {
        throw new InventoryLedgerError(
          'MIGRATION_0016_REQUIRED',
          503,
          'Migration 0016 (stock_movements_ledger.pool_id & pool runtime) is required to target a stock pool.'
        );
      }
      await this.assertPoolWritable(db, effectivePoolId);
    }

    const validateStockPoolDelta = async (
      sku: string,
      currentPhysical: number,
      currentReserved: number,
      delta: number,
      errors: Array<{ sku?: string; code: string; message: string }>
    ): Promise<void> => {
      if (!runtimeEnabled && effectivePoolId === null) return;
      const alloc = await this.readSkuPoolAllocationState(db, sku, effectivePoolId);
      const currentAvailable = currentPhysical - currentReserved;
      if (alloc.totalAllocated > currentAvailable) {
        errors.push({
          sku,
          code: 'POOL_ALLOCATION_STALE',
          message: `Allocated pool balances (${alloc.totalAllocated}) exceed available stock (${currentAvailable}) for "${sku}".`,
        });
        return;
      }
      if (effectivePoolId !== null) {
        if (delta < 0 && alloc.poolQty + delta < 0) {
          errors.push({
            sku,
            code: 'INSUFFICIENT_STOCK',
            message: `POOL_INSUFFICIENT_SOURCE: Pool "${effectivePoolId}" has ${alloc.poolQty} available for "${sku}", cannot apply delta ${delta}.`,
          });
        }
      } else if (runtimeEnabled && delta < 0) {
        const unallocated = currentAvailable - alloc.totalAllocated;
        if (unallocated + delta < 0) {
          errors.push({
            sku,
            code: 'INSUFFICIENT_STOCK',
            message: `POOL_INSUFFICIENT_SOURCE: Unallocated stock (${unallocated}) for "${sku}" is insufficient for delta ${delta}; cannot borrow from allocated pools.`,
          });
        }
      }
    };

    if (isArrayInput || (params && typeof params === 'object' && params.items !== undefined)) {
      const rawItems = isArrayInput ? params : params.items;
      const errors: Array<{ sku?: string; code: string; message: string }> = [];
      const rows: any[] = [];

      if (!Array.isArray(rawItems) || rawItems.length === 0) {
        errors.push({ code: 'INVALID_INPUT', message: 'items must be a non-empty array.' });
        return { valid: false, errors, itemCount: 0, items: [], rows: [], previewToken: null, poolId: effectivePoolId };
      }
      if (rawItems.length > 100) {
        errors.push({ code: 'INVALID_INPUT', message: 'Bulk adjustment is limited to at most 100 items.' });
        return { valid: false, errors, itemCount: 0, items: [], rows: [], previewToken: null, poolId: effectivePoolId };
      }

      const seenSkus = new Set<string>();
      const validSkusForScope: string[] = [];

      for (const item of rawItems) {
        const sku = typeof item?.sku === 'string' ? item.sku.trim() : '';
        if (!sku) {
          errors.push({ code: 'INVALID_INPUT', message: 'Each bulk item requires a non-empty string sku.' });
          continue;
        }
        if (seenSkus.has(sku)) {
          errors.push({ sku, code: 'INVALID_INPUT', message: `Duplicate SKU "${sku}" in bulk preview.` });
          continue;
        }
        seenSkus.add(sku);
        validSkusForScope.push(sku);

        const rawDelta = item?.deltaStock !== undefined ? item.deltaStock : item?.deltaPhysical;
        const delta = parseFiniteInteger(rawDelta);
        if (delta === null || item?.deltaReserved !== undefined) {
          errors.push({
            sku,
            code: 'INVALID_INPUT',
            message: `SKU "${sku}" requires a finite integer deltaStock/deltaPhysical.`,
          });
          continue;
        }

        const current = await db
          .prepare('SELECT * FROM inventory WHERE sku = ? LIMIT 1')
          .bind(sku)
          .first<InventoryEntity>();

        if (!current) {
          errors.push({ sku, code: 'SKU_NOT_FOUND', message: `SKU "${sku}" not found in inventory.` });
          continue;
        }

        const currentPhysical = Number(current.stock_quantity || 0);
        const currentReserved = Number(current.reserved_quantity || 0);
        const newPhysical = currentPhysical + delta;
        const availableAfter = newPhysical - currentReserved;
        let warning: string | undefined;

        if (newPhysical < 0) {
          errors.push({
            sku,
            code: 'INSUFFICIENT_STOCK',
            message: `Resulting physical stock for "${sku}" would be negative (${newPhysical}).`,
          });
        } else if (availableAfter < 0) {
          warning = `Cảnh báo: Tồn khả dụng sẽ âm (${availableAfter}) do đang có ${currentReserved} đơn giữ hàng.`;
          errors.push({
            sku,
            code: 'INSUFFICIENT_STOCK',
            message: `Resulting available stock for "${sku}" would be negative (${availableAfter}).`,
          });
        } else {
          await validateStockPoolDelta(sku, currentPhysical, currentReserved, delta, errors);
        }

        rows.push({
          sku,
          productName: current.product_name,
          currentValue: currentPhysical,
          newValue: newPhysical,
          delta,
          reservedQuantity: currentReserved,
          availableAfter,
          ...(warning ? { warning } : {}),
        });
      }

      if (validSkusForScope.length > 0 && (shopId || scopeShopIds !== null)) {
        await this.assertShopAndSkuOwnership(db, validSkusForScope, shopId, scopeShopIds);
      }

      const valid = errors.length === 0 && rows.length === rawItems.length && rows.length > 0;
      const previewToken = valid ? computeBulkPreviewToken({ shopId, poolId: effectivePoolId, attribute: 'stock', rows }) : null;
      return { valid, errors, itemCount: rows.length, items: rows, rows, previewToken, poolId: effectivePoolId };
    }

    if (!params || typeof params !== 'object' || !Array.isArray(params.skus) || params.skus.length === 0) {
      const emptyErrors = [{ code: 'INVALID_INPUT', message: 'Either non-empty items or skus is required.' }];
      return Object.assign([], {
        valid: false,
        itemCount: 0,
        previewToken: null,
        poolId: effectivePoolId,
        errors: emptyErrors,
        items: [],
        rows: [],
      });
    }

    const errors: Array<{ sku?: string; code: string; message: string }> = [];
    const rows: BulkAdjustPreviewRow[] = [];
    const validAttrs = new Set(['stock', 'selling_price', 'cost_price']);
    const validOps = new Set(['SET', 'ADD', 'SUBTRACT', 'PERCENT']);
    const attribute = params.attribute as 'stock' | 'selling_price' | 'cost_price';
    const operator = params.operator as 'SET' | 'ADD' | 'SUBTRACT' | 'PERCENT';
    const parsedVal = parseFiniteNumber(params.value);

    if (!validAttrs.has(attribute)) {
      errors.push({ code: 'INVALID_INPUT', message: 'attribute must be stock, selling_price, or cost_price.' });
    }
    if (!validOps.has(operator)) {
      errors.push({ code: 'INVALID_INPUT', message: 'operator must be SET, ADD, SUBTRACT, or PERCENT.' });
    }
    if (parsedVal === null) {
      errors.push({ code: 'INVALID_INPUT', message: 'value must be a finite number.' });
    } else if (attribute === 'stock' && operator !== 'PERCENT' && !Number.isInteger(parsedVal)) {
      errors.push({ code: 'INVALID_INPUT', message: 'Stock adjustment value must be an integer.' });
    }
    if (params.skus.length > 100) {
      errors.push({ code: 'INVALID_INPUT', message: 'Bulk adjustment is limited to at most 100 SKUs.' });
    }

    if (errors.length > 0) {
      return Object.assign(rows, { valid: false, itemCount: 0, previewToken: null, poolId: effectivePoolId, errors, items: rows, rows });
    }

    const seenSkus = new Set<string>();
    const validSkusForScope: string[] = [];

    for (const rawSku of params.skus) {
      const sku = typeof rawSku === 'string' ? rawSku.trim() : '';
      if (!sku) {
        errors.push({ code: 'INVALID_INPUT', message: 'Each SKU must be a non-empty string.' });
        continue;
      }
      if (seenSkus.has(sku)) {
        errors.push({ sku, code: 'INVALID_INPUT', message: `Duplicate SKU "${sku}" in bulk preview.` });
        continue;
      }
      seenSkus.add(sku);
      validSkusForScope.push(sku);

      const current = await db
        .prepare('SELECT * FROM inventory WHERE sku = ? LIMIT 1')
        .bind(sku)
        .first<InventoryEntity>();

      if (!current) {
        errors.push({ sku, code: 'SKU_NOT_FOUND', message: `SKU "${sku}" not found in inventory.` });
        continue;
      }

      let currentVal = 0;
      if (attribute === 'stock') currentVal = Number(current.stock_quantity || 0);
      else if (attribute === 'selling_price') currentVal = Number(current.selling_price || 0);
      else if (attribute === 'cost_price') currentVal = Number(current.cost_price || 0);

      let newVal = currentVal;
      switch (operator) {
        case 'SET':
          newVal = parsedVal!;
          break;
        case 'ADD':
          newVal = currentVal + parsedVal!;
          break;
        case 'SUBTRACT':
          newVal = currentVal - parsedVal!;
          break;
        case 'PERCENT':
          newVal = Math.round(currentVal * (1 + parsedVal! / 100));
          break;
      }

      const delta = newVal - currentVal;
      let warning: string | undefined;

      if (attribute === 'stock') {
        if (!Number.isInteger(newVal) || !Number.isInteger(delta)) {
          errors.push({ sku, code: 'INVALID_INPUT', message: `Stock delta for "${sku}" must be an integer.` });
        } else if (newVal < 0) {
          errors.push({
            sku,
            code: 'INSUFFICIENT_STOCK',
            message: `Resulting physical stock for "${sku}" would be negative (${newVal}).`,
          });
        } else {
          const availableAfter = newVal - Number(current.reserved_quantity || 0);
          if (availableAfter < 0) {
            warning = `Cảnh báo: Tồn khả dụng sẽ âm (${availableAfter}) do đang có ${current.reserved_quantity} đơn giữ hàng.`;
            errors.push({
              sku,
              code: 'INSUFFICIENT_STOCK',
              message: `Resulting available stock for "${sku}" would be negative (${availableAfter}).`,
            });
          } else {
            await validateStockPoolDelta(sku, Number(current.stock_quantity || 0), Number(current.reserved_quantity || 0), delta, errors);
          }
        }
      } else if (newVal < 0) {
        errors.push({ sku, code: 'INVALID_INPUT', message: `Resulting price for "${sku}" cannot be negative (${newVal}).` });
      }

      rows.push({
        sku,
        productName: current.product_name,
        currentValue: currentVal,
        newValue: newVal,
        delta,
        warning,
      });
    }

    if (validSkusForScope.length > 0 && (shopId || scopeShopIds !== null)) {
      await this.assertShopAndSkuOwnership(db, validSkusForScope, shopId, scopeShopIds);
    }

    const valid = errors.length === 0 && rows.length === params.skus.length && rows.length > 0;
    const previewToken = valid ? computeBulkPreviewToken({ shopId, poolId: effectivePoolId, attribute, rows }) : null;

    return Object.assign(rows, { valid, itemCount: rows.length, previewToken, poolId: effectivePoolId, errors, items: rows, rows });
  }

  /**
   * Applies bulk adjustment. Requires strict `confirmed: true`, valid schema, shop/SKU scope,
   * mandatory live-preview-bound `previewToken` for ALL callers (HTTP and direct service),
   * and single-batch all-or-nothing atomicity.
   */
  async applyBulkAdjust(
    db: D1Database,
    params: any
  ): Promise<{ batchId: string; updatedCount: number; affectedSkus?: ReadonlyArray<string>; replayed?: boolean }> {
    // FIRST CHECK: fail-closed confirmation gate BEFORE all branches and BEFORE any DB read/write
    if (params?.confirmed !== true) {
      throw new InventoryLedgerError(
        'CONFIRMATION_REQUIRED',
        400,
        'Bulk adjustment requires explicit confirmation (confirmed: true).'
      );
    }

    await this.assertMigration0009Ready(db);

    if (!params || typeof params !== 'object' || Array.isArray(params)) {
      throw new InventoryLedgerError('INVALID_INPUT', 400, 'Bulk adjustment payload must be an object.');
    }

    const hasItems = params.items !== undefined;
    const hasSkus = params.skus !== undefined;
    if (hasItems && hasSkus) {
      throw new InventoryLedgerError('INVALID_INPUT', 400, 'Cannot specify both items and skus in one bulk adjustment.');
    }
    if (!hasItems && !hasSkus) {
      throw new InventoryLedgerError('INVALID_INPUT', 400, 'Either items or skus is required for bulk adjustment.');
    }

    let mode: 'items' | 'skus' = 'items';
    let attribute: 'stock' | 'selling_price' | 'cost_price' = 'stock';
    let operator: 'SET' | 'ADD' | 'SUBTRACT' | 'PERCENT' = 'ADD';
    let valueNum = 0;
    const normalizedItems: Array<{ sku: string; delta: number }> = [];
    const normalizedSkus: string[] = [];

    if (hasItems) {
      mode = 'items';
      if (!Array.isArray(params.items) || params.items.length === 0 || params.items.length > 100) {
        throw new InventoryLedgerError('INVALID_INPUT', 400, 'items must be a non-empty array of at most 100 items.');
      }
      const seen = new Set<string>();
      for (const item of params.items) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          throw new InventoryLedgerError('INVALID_INPUT', 400, 'Each bulk item must be an object.');
        }
        if (item.deltaReserved !== undefined) {
          throw new InventoryLedgerError('INVALID_INPUT', 400, 'Bulk stock adjustments cannot mutate reserved_quantity.');
        }
        const sku = typeof item.sku === 'string' ? item.sku.trim() : '';
        if (!sku) {
          throw new InventoryLedgerError('INVALID_INPUT', 400, 'Each bulk item requires a non-empty string sku.');
        }
        if (seen.has(sku)) {
          throw new InventoryLedgerError('INVALID_INPUT', 400, `Duplicate SKU "${sku}" in bulk adjustment.`);
        }
        seen.add(sku);
        const rawDelta = item.deltaStock !== undefined ? item.deltaStock : item.deltaPhysical;
        const delta = parseFiniteInteger(rawDelta);
        if (delta === null) {
          throw new InventoryLedgerError(
            'INVALID_INPUT',
            400,
            `Bulk item "${sku}" requires a finite integer deltaStock or deltaPhysical.`
          );
        }
        normalizedItems.push({ sku, delta });
      }
    } else {
      mode = 'skus';
      if (!Array.isArray(params.skus) || params.skus.length === 0 || params.skus.length > 100) {
        throw new InventoryLedgerError('INVALID_INPUT', 400, 'skus must be a non-empty array of at most 100 SKUs.');
      }
      if (params.attribute !== 'stock' && params.attribute !== 'selling_price' && params.attribute !== 'cost_price') {
        throw new InventoryLedgerError('INVALID_INPUT', 400, 'attribute must be stock, selling_price, or cost_price.');
      }
      if (
        params.operator !== 'SET' &&
        params.operator !== 'ADD' &&
        params.operator !== 'SUBTRACT' &&
        params.operator !== 'PERCENT'
      ) {
        throw new InventoryLedgerError('INVALID_INPUT', 400, 'operator must be SET, ADD, SUBTRACT, or PERCENT.');
      }
      const parsedVal = parseFiniteNumber(params.value);
      if (parsedVal === null) {
        throw new InventoryLedgerError('INVALID_INPUT', 400, 'value must be a finite number.');
      }
      if (params.attribute === 'stock' && params.operator !== 'PERCENT' && !Number.isInteger(parsedVal)) {
        throw new InventoryLedgerError('INVALID_INPUT', 400, 'Stock bulk adjustment value must be an integer.');
      }
      attribute = params.attribute;
      operator = params.operator;
      valueNum = parsedVal;

      const seen = new Set<string>();
      for (const rawSku of params.skus) {
        const sku = typeof rawSku === 'string' ? rawSku.trim() : '';
        if (!sku) {
          throw new InventoryLedgerError('INVALID_INPUT', 400, 'All SKUs must be non-empty strings.');
        }
        if (seen.has(sku)) {
          throw new InventoryLedgerError('INVALID_INPUT', 400, `Duplicate SKU "${sku}" in bulk adjustment.`);
        }
        seen.add(sku);
        normalizedSkus.push(sku);
      }
    }

    if (typeof params.previewToken !== 'string' || !params.previewToken.trim()) {
      throw new InventoryLedgerError(
        'PREVIEW_TOKEN_REQUIRED',
        400,
        'A non-empty previewToken from bulk preview is required.'
      );
    }
    const suppliedPreviewToken = params.previewToken.trim();

    let batchId: string;
    if (params.batchId !== undefined && params.batchId !== null) {
      if (typeof params.batchId !== 'string' || !params.batchId.trim() || params.batchId.trim().length > 128) {
        throw new InventoryLedgerError('INVALID_INPUT', 400, 'batchId must be a non-empty string up to 128 characters.');
      }
      batchId = params.batchId.trim();
    } else {
      batchId = `bulk_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    }

    const shopId = typeof params.shopId === 'string' ? params.shopId.trim() || null : null;
    const scopeShopIds = normalizeScopeShopIds(params.scopeShopIds);
    const targetPoolId = normalizeTargetPoolId(params.poolId);
    const effectivePoolId: string | null = typeof targetPoolId === 'string' ? targetPoolId : null;
    const runtimeEnabled = await isPoolRuntimeEnabled(db);
    const hasPoolCol = await hasTableColumnCached(db, 'stock_movements_ledger', 'pool_id', ledgerPoolColumnCache);
    const applyPoolLogic = attribute === 'stock' && (runtimeEnabled || effectivePoolId !== null);
    if (attribute === 'stock' && effectivePoolId !== null) {
      if (!hasPoolCol) {
        throw new InventoryLedgerError(
          'MIGRATION_0016_REQUIRED',
          503,
          'Migration 0016 (stock_movements_ledger.pool_id & pool runtime) is required to target a stock pool.'
        );
      }
      await this.assertPoolWritable(db, effectivePoolId);
    }

    const operatorId = typeof params.operatorId === 'string' && params.operatorId.trim() ? params.operatorId.trim() : 'system';
    const targetSkuList = mode === 'items' ? normalizedItems.map((i) => i.sku) : normalizedSkus;

    await this.assertShopAndSkuOwnership(db, targetSkuList, shopId, scopeShopIds);

    // Check idempotent replay if batchId already exists in stock_movements_ledger
    const existingBatchRes = await db
      .prepare("SELECT * FROM stock_movements_ledger WHERE batch_id = ? AND movement_type = 'BULK_ADJUST'")
      .bind(batchId)
      .all<StockMovementLedgerEntity>();
    const existingBatchRows = existingBatchRes.results || [];
    if (existingBatchRows.length > 0) {
      const rollbackCheck = await db
        .prepare("SELECT COUNT(*) as count FROM stock_movements_ledger WHERE batch_id = ? AND movement_type = 'BULK_ROLLBACK'")
        .bind(batchId)
        .first<{ count: number }>();
      if (Number(rollbackCheck?.count || 0) > 0) {
        throw new InventoryLedgerError(
          'ALREADY_ROLLED_BACK',
          409,
          `Batch ${batchId} has already been rolled back.`
        );
      }
      if (attribute !== 'stock') {
        throw new InventoryLedgerError('BATCH_ID_CONFLICT', 409, `Batch ${batchId} already exists.`);
      }
      const existingBySku = new Map(existingBatchRows.map((r) => [r.sku, r]));
      const orderedExisting: StockMovementLedgerEntity[] = [];
      let matches = existingBatchRows.length === targetSkuList.length;
      if (matches) {
        for (let i = 0; i < targetSkuList.length; i++) {
          const sku = targetSkuList[i];
          const prev = existingBySku.get(sku);
          if (!prev) {
            matches = false;
            break;
          }
          if (hasPoolCol && (prev.pool_id ?? null) !== effectivePoolId) {
            matches = false;
            break;
          }
          if (mode === 'items') {
            if (prev.delta_physical !== normalizedItems[i].delta) {
              matches = false;
              break;
            }
          } else {
            const orig = prev.physical_after - prev.delta_physical;
            const expectedNew =
              operator === 'SET'
                ? valueNum
                : operator === 'ADD'
                  ? orig + valueNum
                  : operator === 'SUBTRACT'
                    ? orig - valueNum
                    : Math.round(orig * (1 + valueNum / 100));
            if (prev.physical_after !== expectedNew) {
              matches = false;
              break;
            }
          }
          orderedExisting.push(prev);
        }
      }
      if (!matches) {
        throw new InventoryLedgerError(
          'BATCH_ID_CONFLICT',
          409,
          `Batch ${batchId} already exists with different adjustment items.`
        );
      }
      const expectedExistingToken = computeBulkPreviewToken({
        shopId,
        poolId: effectivePoolId,
        attribute: 'stock',
        rows: orderedExisting.map((r) => ({
          sku: r.sku,
          currentValue: r.physical_after - r.delta_physical,
          newValue: r.physical_after,
          delta: r.delta_physical,
        })),
      });
      if (suppliedPreviewToken !== expectedExistingToken) {
        throw new InventoryLedgerError(
          'PREVIEW_TOKEN_MISMATCH',
          409,
          'Bulk preview token does not match the existing batch.'
        );
      }
      return {
        batchId,
        updatedCount: orderedExisting.length,
        affectedSkus: orderedExisting.map((r) => r.sku),
        replayed: true,
      };
    }

    // Recompute canonical preview against live inventory rows BEFORE any write
    const computedRows: Array<{
      sku: string;
      currentValue: number;
      newValue: number;
      delta: number;
      current: InventoryEntity;
    }> = [];

    for (let i = 0; i < targetSkuList.length; i++) {
      const sku = targetSkuList[i];
      const current = await db
        .prepare('SELECT * FROM inventory WHERE sku = ? LIMIT 1')
        .bind(sku)
        .first<InventoryEntity>();

      if (!current) {
        throw new InventoryLedgerError('SKU_NOT_FOUND', 404, `SKU "${sku}" not found in inventory.`);
      }

      if (mode === 'items') {
        const currentPhysical = Number(current.stock_quantity || 0);
        const currentReserved = Number(current.reserved_quantity || 0);
        const delta = normalizedItems[i].delta;
        const newPhysical = currentPhysical + delta;
        const availableAfter = newPhysical - currentReserved;
        if (newPhysical < 0 || availableAfter < 0) {
          throw new InventoryLedgerError(
            'INSUFFICIENT_STOCK',
            400,
            `Bulk adjustment rejected for ${sku}: physical=${newPhysical}, available=${availableAfter}.`
          );
        }
        if (applyPoolLogic) {
          const alloc = await this.readSkuPoolAllocationState(db, sku, effectivePoolId);
          const currentAvailable = currentPhysical - currentReserved;
          if (alloc.totalAllocated > currentAvailable) {
            throw new InventoryLedgerError(
              'POOL_ALLOCATION_STALE',
              409,
              `Allocated pool balances (${alloc.totalAllocated}) exceed canonical available stock (${currentAvailable}) for ${sku}.`
            );
          }
          if (effectivePoolId !== null) {
            if (delta < 0 && alloc.poolQty + delta < 0) {
              throw new InventoryLedgerError(
                'INSUFFICIENT_STOCK',
                409,
                `POOL_INSUFFICIENT_SOURCE: Pool "${effectivePoolId}" has ${alloc.poolQty} available for ${sku}, cannot apply delta ${delta}.`
              );
            }
            if (delta > 0 && alloc.poolQty === 0 && alloc.poolCount >= 100) {
              throw new InventoryLedgerError('POOL_ALLOCATION_LIMIT', 409, `SKU "${sku}" already has the maximum number of allocated pools.`);
            }
          } else if (runtimeEnabled && delta < 0) {
            const unallocated = currentAvailable - alloc.totalAllocated;
            if (unallocated + delta < 0) {
              throw new InventoryLedgerError(
                'INSUFFICIENT_STOCK',
                409,
                `POOL_INSUFFICIENT_SOURCE: Unallocated stock (${unallocated}) for ${sku} is insufficient for delta ${delta}; cannot borrow from allocated pools.`
              );
            }
          }
        }
        computedRows.push({ sku, currentValue: currentPhysical, newValue: newPhysical, delta, current });
      } else {
        const currentVal =
          attribute === 'stock'
            ? Number(current.stock_quantity || 0)
            : attribute === 'selling_price'
              ? Number(current.selling_price || 0)
              : Number(current.cost_price || 0);
        let newVal = currentVal;
        switch (operator) {
          case 'SET':
            newVal = valueNum;
            break;
          case 'ADD':
            newVal = currentVal + valueNum;
            break;
          case 'SUBTRACT':
            newVal = currentVal - valueNum;
            break;
          case 'PERCENT':
            newVal = Math.round(currentVal * (1 + valueNum / 100));
            break;
        }
        const delta = newVal - currentVal;
        if (attribute === 'stock') {
          const currentPhysical = Number(current.stock_quantity || 0);
          const currentReserved = Number(current.reserved_quantity || 0);
          if (!Number.isInteger(newVal) || !Number.isInteger(delta)) {
            throw new InventoryLedgerError('INVALID_INPUT', 400, `Stock delta for ${sku} must be an integer.`);
          }
          if (newVal < 0 || newVal - currentReserved < 0) {
            throw new InventoryLedgerError(
              'INSUFFICIENT_STOCK',
              400,
              `Bulk adjustment rejected for ${sku}: physical=${newVal}, available=${newVal - currentReserved}.`
            );
          }
          if (applyPoolLogic) {
            const alloc = await this.readSkuPoolAllocationState(db, sku, effectivePoolId);
            const currentAvailable = currentPhysical - currentReserved;
            if (alloc.totalAllocated > currentAvailable) {
              throw new InventoryLedgerError(
                'POOL_ALLOCATION_STALE',
                409,
                `Allocated pool balances (${alloc.totalAllocated}) exceed canonical available stock (${currentAvailable}) for ${sku}.`
              );
            }
            if (effectivePoolId !== null) {
              if (delta < 0 && alloc.poolQty + delta < 0) {
                throw new InventoryLedgerError(
                  'INSUFFICIENT_STOCK',
                  409,
                  `POOL_INSUFFICIENT_SOURCE: Pool "${effectivePoolId}" has ${alloc.poolQty} available for ${sku}, cannot apply delta ${delta}.`
                );
              }
              if (delta > 0 && alloc.poolQty === 0 && alloc.poolCount >= 100) {
                throw new InventoryLedgerError('POOL_ALLOCATION_LIMIT', 409, `SKU "${sku}" already has the maximum number of allocated pools.`);
              }
            } else if (runtimeEnabled && delta < 0) {
              const unallocated = currentAvailable - alloc.totalAllocated;
              if (unallocated + delta < 0) {
                throw new InventoryLedgerError(
                  'INSUFFICIENT_STOCK',
                  409,
                  `POOL_INSUFFICIENT_SOURCE: Unallocated stock (${unallocated}) for ${sku} is insufficient for delta ${delta}; cannot borrow from allocated pools.`
                );
              }
            }
          }
        } else if (newVal < 0) {
          throw new InventoryLedgerError('INVALID_INPUT', 400, `Price for ${sku} cannot be negative.`);
        }
        computedRows.push({ sku, currentValue: currentVal, newValue: newVal, delta, current });
      }
    }

    const expectedPreviewToken = computeBulkPreviewToken({
      shopId,
      poolId: effectivePoolId,
      attribute,
      rows: computedRows,
    });

    if (suppliedPreviewToken !== expectedPreviewToken) {
      throw new InventoryLedgerError(
        'PREVIEW_TOKEN_MISMATCH',
        409,
        'Bulk preview token is stale or does not match current stock/payload. Please re-run preview.'
      );
    }

    const stmts: D1PreparedStatement[] = [];
    const stockCheckIndices: Array<{ sku: string; updateIdx: number; ledgerIdx: number }> = [];
    const priceUpdateIndices: number[] = [];
    const batchStamp = nextCasTimestamp(0);
    const noteText =
      typeof params.note === 'string' && params.note.trim()
        ? params.note.trim()
        : mode === 'items'
          ? 'Bulk stock adjustment'
          : `Bulk adjust ${operator} ${valueNum}`;

    if (attribute === 'stock') {
      if (runtimeEnabled) {
        stmts.push(
          db.prepare("INSERT INTO inventory_pool_write_scope(singleton, operation) VALUES (1, 'BULK');")
        );
      }
      for (let idx = 0; idx < computedRows.length; idx++) {
        const row = computedRows[idx];
        const currentPhysical = Number(row.current.stock_quantity || 0);
        const currentReserved = Number(row.current.reserved_quantity || 0);
        const currentUpdatedAt = Number(row.current.updated_at || 0);
        const casUpdatedAt = nextCasTimestamp(currentUpdatedAt);
        const idempotencyKey = `bulk:${batchId}:${row.sku}`;
        const ledgerId = `mov_${casUpdatedAt}_${idx}_${Math.random().toString(36).slice(2, 8)}`;

        const updateIdx = stmts.length;
        if (applyPoolLogic) {
          if (effectivePoolId !== null) {
            stmts.push(
              db
                .prepare(
                  `UPDATE inventory SET stock_quantity = stock_quantity + ?, reserved_quantity = reserved_quantity + 0, updated_at = ?
                   WHERE sku = ? AND stock_quantity = ? AND reserved_quantity = ? AND updated_at = ?
                     AND (stock_quantity + ?) >= 0 AND ((stock_quantity + ?) - reserved_quantity) >= 0
                     AND NOT EXISTS (SELECT 1 FROM stock_movements_ledger WHERE idempotency_key = ?)
                     AND EXISTS (SELECT 1 FROM inventory_pools WHERE id = ? AND archived_at IS NULL)
                     AND COALESCE((SELECT SUM(quantity) FROM inventory_pool_draft_balances WHERE master_sku = inventory.sku), 0) <= (stock_quantity - reserved_quantity)
                     AND (? >= 0 OR COALESCE((SELECT quantity FROM inventory_pool_draft_balances WHERE pool_id = ? AND master_sku = inventory.sku), 0) + ? >= 0);`
                )
                .bind(
                  row.delta,
                  casUpdatedAt,
                  row.sku,
                  currentPhysical,
                  currentReserved,
                  currentUpdatedAt,
                  row.delta,
                  row.delta,
                  idempotencyKey,
                  effectivePoolId,
                  row.delta,
                  effectivePoolId,
                  row.delta
                )
            );
          } else {
            stmts.push(
              db
                .prepare(
                  `UPDATE inventory SET stock_quantity = stock_quantity + ?, reserved_quantity = reserved_quantity + 0, updated_at = ?
                   WHERE sku = ? AND stock_quantity = ? AND reserved_quantity = ? AND updated_at = ?
                     AND (stock_quantity + ?) >= 0 AND ((stock_quantity + ?) - reserved_quantity) >= 0
                     AND NOT EXISTS (SELECT 1 FROM stock_movements_ledger WHERE idempotency_key = ?)
                     AND COALESCE((SELECT SUM(quantity) FROM inventory_pool_draft_balances WHERE master_sku = inventory.sku), 0) <= (stock_quantity - reserved_quantity)
                     AND ((stock_quantity + ?) - reserved_quantity - COALESCE((SELECT SUM(quantity) FROM inventory_pool_draft_balances WHERE master_sku = inventory.sku), 0)) >= 0;`
                )
                .bind(
                  row.delta,
                  casUpdatedAt,
                  row.sku,
                  currentPhysical,
                  currentReserved,
                  currentUpdatedAt,
                  row.delta,
                  row.delta,
                  idempotencyKey,
                  row.delta
                )
            );
          }
        } else {
          stmts.push(
            db
              .prepare(
                `UPDATE inventory SET stock_quantity = stock_quantity + ?, reserved_quantity = reserved_quantity + 0, updated_at = ? WHERE sku = ? AND stock_quantity = ? AND reserved_quantity = ? AND updated_at = ? AND (stock_quantity + ?) >= 0 AND ((stock_quantity + ?) - reserved_quantity) >= 0 AND NOT EXISTS (SELECT 1 FROM stock_movements_ledger WHERE idempotency_key = ?);`
              )
              .bind(
                row.delta,
                casUpdatedAt,
                row.sku,
                currentPhysical,
                currentReserved,
                currentUpdatedAt,
                row.delta,
                row.delta,
                idempotencyKey
              )
          );
        }

        const ledgerIdx = stmts.length;
        if (applyPoolLogic && hasPoolCol) {
          stmts.push(
            db
              .prepare(
                `INSERT INTO stock_movements_ledger (id, idempotency_key, sku, shop_id, order_sn, batch_id, movement_type, delta_physical, delta_reserved, physical_after, reserved_after, operator_id, note, created_at, pool_id) VALUES (?, ?, CASE WHEN changes() = 1 THEN ? ELSE NULL END, ?, NULL, ?, 'BULK_ADJUST', ?, 0, ?, ?, ?, ?, ?, ?);`
              )
              .bind(
                ledgerId,
                idempotencyKey,
                row.sku,
                shopId,
                batchId,
                row.delta,
                row.newValue,
                currentReserved,
                operatorId,
                noteText,
                casUpdatedAt,
                effectivePoolId
              )
          );
        } else {
          stmts.push(
            db
              .prepare(
                `INSERT INTO stock_movements_ledger (id, idempotency_key, sku, shop_id, order_sn, batch_id, movement_type, delta_physical, delta_reserved, physical_after, reserved_after, operator_id, note, created_at) VALUES (?, ?, CASE WHEN changes() = 1 THEN ? ELSE NULL END, ?, NULL, ?, 'BULK_ADJUST', ?, 0, ?, ?, ?, ?, ?);`
              )
              .bind(
                ledgerId,
                idempotencyKey,
                row.sku,
                shopId,
                batchId,
                row.delta,
                row.newValue,
                currentReserved,
                operatorId,
                noteText,
                casUpdatedAt
              )
          );
        }
        stockCheckIndices.push({ sku: row.sku, updateIdx, ledgerIdx });

        if (applyPoolLogic && effectivePoolId !== null && row.delta !== 0) {
          this.appendPoolBalanceStatements(db, stmts, effectivePoolId, row.sku, row.delta);
        }
      }

      stmts.push(
        db
          .prepare(
            `INSERT INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at) VALUES (?, ?, 'BULK_ADJUST', 'INVENTORY', ?, ?, ?);`
          )
          .bind(
            `audit_${batchId}_${batchStamp}`,
            operatorId,
            batchId,
            `Bulk adjust ${attribute} on ${computedRows.length} SKUs`,
            batchStamp
          )
      );
      if (runtimeEnabled) {
        stmts.push(db.prepare('DELETE FROM inventory_pool_write_scope WHERE singleton = 1;'));
      }
    } else {
      const col = attribute === 'selling_price' ? 'selling_price' : 'cost_price';
      const prodCol = attribute === 'selling_price' ? 'unit_price' : 'cost_price';
      const trackCostProv = attribute === 'cost_price' && (await hasSystemAuthSettingsTable(db));

      for (let idx = 0; idx < computedRows.length; idx++) {
        const row = computedRows[idx];
        const currentUpdatedAt = Number(row.current.updated_at || 0);
        const casUpdatedAt = nextCasTimestamp(currentUpdatedAt);

        priceUpdateIndices.push(stmts.length);
        stmts.push(
          db
            .prepare(`UPDATE inventory SET ${col} = ?, updated_at = ? WHERE sku = ? AND ${col} = ? AND updated_at = ?;`)
            .bind(row.newValue, casUpdatedAt, row.sku, row.currentValue, currentUpdatedAt)
        );
        stmts.push(
          db
            .prepare(
              `INSERT INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at) VALUES (?, ?, 'BULK_ADJUST', 'INVENTORY', CASE WHEN changes() = 1 THEN ? ELSE NULL END, ?, ?);`
            )
            .bind(
              `audit_${batchId}_${idx}_${casUpdatedAt}`,
              operatorId,
              batchId,
              `Bulk adjust ${attribute} on ${row.sku}: ${row.currentValue} -> ${row.newValue}`,
              casUpdatedAt
            )
        );
        stmts.push(
          db
            .prepare(`UPDATE inventory_products SET ${prodCol} = ?, updated_at = ? WHERE sku = ?;`)
            .bind(row.newValue, casUpdatedAt, row.sku)
        );
        if (trackCostProv) {
          const provStmt = buildCostProvenanceUpsertStatement(
            db,
            row.sku,
            row.newValue === 0 ? 'VERIFIED_ZERO' : 'CONFIGURED',
            casUpdatedAt
          );
          if (provStmt) stmts.push(provStmt);
        }
      }
    }

    try {
      const results = await db.batch(stmts);
      if (attribute === 'stock') {
        for (const chk of stockCheckIndices) {
          const updChanges = Number((results?.[chk.updateIdx] as any)?.meta?.changes ?? 0);
          const ledChanges = Number((results?.[chk.ledgerIdx] as any)?.meta?.changes ?? 0);
          if (updChanges !== 1 || ledChanges !== 1) {
            throw new InventoryLedgerError(
              'INSUFFICIENT_STOCK',
              409,
              `Bulk CAS conflict on SKU ${chk.sku}; batch ${batchId} aborted.`
            );
          }
        }
      } else {
        for (let idx = 0; idx < computedRows.length; idx++) {
          const updChanges = Number((results?.[priceUpdateIndices[idx]] as any)?.meta?.changes ?? 0);
          if (updChanges !== 1) {
            throw new InventoryLedgerError(
              'CAS_CONFLICT',
              409,
              `Bulk price CAS conflict on SKU ${computedRows[idx].sku}; batch ${batchId} aborted.`
            );
          }
        }
      }
      invalidateInventoryProductReadCaches(db);
    } catch (err: unknown) {
      if (err instanceof InventoryLedgerError) throw err;
      if (isMissingTableError(err)) {
        throw new InventoryLedgerError(
          'MIGRATION_0009_REQUIRED',
          503,
          'Migration 0009 (stock_movements_ledger & inventory_products) is required before any inventory write operation.'
        );
      }
      if (isCasSkuNotNullError(err) || isAuditTargetNotNullError(err)) {
        throw new InventoryLedgerError(
          'INSUFFICIENT_STOCK',
          409,
          `Bulk batch ${batchId} rolled back because stock/price changed concurrently or constraint failed.`
        );
      }
      if (isLedgerIdempotencyUniqueError(err)) {
        throw new InventoryLedgerError(
          'BATCH_ID_CONFLICT',
          409,
          `Batch ${batchId} conflicted with a concurrent bulk adjustment.`
        );
      }
      throw err;
    }

    return {
      batchId,
      updatedCount: computedRows.length,
      affectedSkus: computedRows.map((r) => r.sku),
    };
  }

  /**
   * Idempotent atomic rollback of a bulk adjustment batch. Prevents double-rollback and partial rollback.
   */
  async rollbackBulkAdjust(
    db: D1Database,
    batchId: string,
    operatorId: string = 'system',
    options?: { readonly shopId?: string | null; readonly scopeShopIds?: ReadonlyArray<string> | null }
  ): Promise<{ batchId: string; rolledBackCount: number }> {
    const cleanBatchId = typeof batchId === 'string' ? batchId.trim() : '';
    if (!cleanBatchId) {
      throw new InventoryLedgerError('INVALID_INPUT', 400, 'batchId is required.');
    }

    await this.assertMigration0009Ready(db);

    const rollbackCheck = await db
      .prepare("SELECT COUNT(*) as count FROM stock_movements_ledger WHERE batch_id = ? AND movement_type = 'BULK_ROLLBACK'")
      .bind(cleanBatchId)
      .first<{ count: number }>();

    if (Number(rollbackCheck?.count || 0) > 0) {
      throw new InventoryLedgerError(
        'ALREADY_ROLLED_BACK',
        409,
        `Batch ${cleanBatchId} has already been rolled back.`
      );
    }

    const originalRows = await db
      .prepare("SELECT * FROM stock_movements_ledger WHERE batch_id = ? AND movement_type = 'BULK_ADJUST'")
      .bind(cleanBatchId)
      .all<StockMovementLedgerEntity>();

    const rows = originalRows.results || [];
    if (rows.length === 0) {
      throw new InventoryLedgerError('BATCH_NOT_FOUND', 404, `No stock adjustments found for batch ${cleanBatchId}`);
    }

    const shopId = typeof options?.shopId === 'string' ? options.shopId.trim() || null : null;
    const scopeShopIds = normalizeScopeShopIds(options?.scopeShopIds);
    if (shopId || scopeShopIds !== null) {
      await this.assertShopAndSkuOwnership(
        db,
        Array.from(new Set(rows.map((r) => r.sku))),
        shopId,
        scopeShopIds
      );
    }

    const runtimeEnabled = await isPoolRuntimeEnabled(db);
    const hasPoolCol = await hasTableColumnCached(db, 'stock_movements_ledger', 'pool_id', ledgerPoolColumnCache);

    const MAX_CAS_ATTEMPTS = 5;
    for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
      const stmts: D1PreparedStatement[] = [];
      const checkIndices: Array<{ sku: string; updateIdx: number; ledgerIdx: number }> = [];
      if (runtimeEnabled) {
        stmts.push(
          db.prepare("INSERT INTO inventory_pool_write_scope(singleton, operation) VALUES (1, 'BULK');")
        );
      }

      for (let idx = 0; idx < rows.length; idx++) {
        const r = rows[idx];
        const rowPoolId: string | null =
          hasPoolCol && typeof r.pool_id === 'string' && r.pool_id.trim() ? r.pool_id.trim() : null;
        const applyPoolLogic = runtimeEnabled || rowPoolId !== null;
        if (rowPoolId !== null) {
          await this.assertPoolWritable(db, rowPoolId);
        }

        const current = await db
          .prepare('SELECT * FROM inventory WHERE sku = ? LIMIT 1')
          .bind(r.sku)
          .first<InventoryEntity>();
        if (!current) {
          throw new InventoryLedgerError('SKU_NOT_FOUND', 404, `SKU "${r.sku}" not found for rollback.`);
        }
        const currentPhysical = Number(current.stock_quantity || 0);
        const currentReserved = Number(current.reserved_quantity || 0);
        const currentUpdatedAt = Number(current.updated_at || 0);
        const deltaPhysical = -r.delta_physical;
        const deltaReserved = -r.delta_reserved;
        const targetPhysical = currentPhysical + deltaPhysical;
        const targetReserved = currentReserved + deltaReserved;
        const targetAvailable = targetPhysical - targetReserved;
        const poolFreeDelta = deltaPhysical - deltaReserved;

        if (targetPhysical < 0 || targetReserved < 0 || targetAvailable < 0) {
          throw new InventoryLedgerError(
            'INSUFFICIENT_STOCK',
            400,
            `Cannot rollback batch ${cleanBatchId}: insufficient available stock for SKU ${r.sku}.`
          );
        }

        if (applyPoolLogic) {
          const alloc = await this.readSkuPoolAllocationState(db, r.sku, rowPoolId);
          const currentAvailable = currentPhysical - currentReserved;
          if (alloc.totalAllocated > currentAvailable) {
            throw new InventoryLedgerError(
              'POOL_ALLOCATION_STALE',
              409,
              `Cannot rollback batch ${cleanBatchId}: allocated balances exceed available stock for SKU ${r.sku}.`
            );
          }
          if (rowPoolId !== null) {
            if (poolFreeDelta < 0 && alloc.poolQty + poolFreeDelta < 0) {
              throw new InventoryLedgerError(
                'INSUFFICIENT_STOCK',
                409,
                `POOL_INSUFFICIENT_SOURCE: Pool "${rowPoolId}" has ${alloc.poolQty} available for ${r.sku}, cannot rollback delta ${poolFreeDelta}.`
              );
            }
          } else if (runtimeEnabled && poolFreeDelta < 0) {
            const unallocated = currentAvailable - alloc.totalAllocated;
            if (unallocated + poolFreeDelta < 0) {
              throw new InventoryLedgerError(
                'INSUFFICIENT_STOCK',
                409,
                `POOL_INSUFFICIENT_SOURCE: Unallocated stock (${unallocated}) for ${r.sku} is insufficient to rollback batch ${cleanBatchId}.`
              );
            }
          }
        }

        const casUpdatedAt = nextCasTimestamp(currentUpdatedAt);
        const rollbackKey = `rollback:${r.id}`;
        const ledgerId = `mov_${casUpdatedAt}_rb_${attempt}_${idx}_${Math.random().toString(36).slice(2, 8)}`;

        const updateIdx = stmts.length;
        if (applyPoolLogic) {
          if (rowPoolId !== null) {
            stmts.push(
              db
                .prepare(
                  `UPDATE inventory SET stock_quantity = stock_quantity + ?, reserved_quantity = reserved_quantity + ?, updated_at = ?
                   WHERE sku = ? AND stock_quantity = ? AND reserved_quantity = ? AND updated_at = ?
                     AND (stock_quantity + ?) >= 0 AND (reserved_quantity + ?) >= 0
                     AND ((stock_quantity + ?) - (reserved_quantity + ?)) >= 0
                     AND NOT EXISTS (SELECT 1 FROM stock_movements_ledger WHERE idempotency_key = ?)
                     AND EXISTS (SELECT 1 FROM inventory_pools WHERE id = ? AND archived_at IS NULL)
                     AND COALESCE((SELECT SUM(quantity) FROM inventory_pool_draft_balances WHERE master_sku = inventory.sku), 0) <= (stock_quantity - reserved_quantity)
                     AND (? >= 0 OR COALESCE((SELECT quantity FROM inventory_pool_draft_balances WHERE pool_id = ? AND master_sku = inventory.sku), 0) + ? >= 0);`
                )
                .bind(
                  deltaPhysical,
                  deltaReserved,
                  casUpdatedAt,
                  r.sku,
                  currentPhysical,
                  currentReserved,
                  currentUpdatedAt,
                  deltaPhysical,
                  deltaReserved,
                  deltaPhysical,
                  deltaReserved,
                  rollbackKey,
                  rowPoolId,
                  poolFreeDelta,
                  rowPoolId,
                  poolFreeDelta
                )
            );
          } else {
            stmts.push(
              db
                .prepare(
                  `UPDATE inventory SET stock_quantity = stock_quantity + ?, reserved_quantity = reserved_quantity + ?, updated_at = ?
                   WHERE sku = ? AND stock_quantity = ? AND reserved_quantity = ? AND updated_at = ?
                     AND (stock_quantity + ?) >= 0 AND (reserved_quantity + ?) >= 0
                     AND ((stock_quantity + ?) - (reserved_quantity + ?)) >= 0
                     AND NOT EXISTS (SELECT 1 FROM stock_movements_ledger WHERE idempotency_key = ?)
                     AND COALESCE((SELECT SUM(quantity) FROM inventory_pool_draft_balances WHERE master_sku = inventory.sku), 0) <= (stock_quantity - reserved_quantity)
                     AND ((stock_quantity + ?) - (reserved_quantity + ?) - COALESCE((SELECT SUM(quantity) FROM inventory_pool_draft_balances WHERE master_sku = inventory.sku), 0)) >= 0;`
                )
                .bind(
                  deltaPhysical,
                  deltaReserved,
                  casUpdatedAt,
                  r.sku,
                  currentPhysical,
                  currentReserved,
                  currentUpdatedAt,
                  deltaPhysical,
                  deltaReserved,
                  deltaPhysical,
                  deltaReserved,
                  rollbackKey,
                  deltaPhysical,
                  deltaReserved
                )
            );
          }
        } else {
          stmts.push(
            db
              .prepare(
                `UPDATE inventory SET stock_quantity = stock_quantity + ?, reserved_quantity = reserved_quantity + ?, updated_at = ? WHERE sku = ? AND stock_quantity = ? AND reserved_quantity = ? AND updated_at = ? AND (stock_quantity + ?) >= 0 AND (reserved_quantity + ?) >= 0 AND ((stock_quantity + ?) - (reserved_quantity + ?)) >= 0 AND NOT EXISTS (SELECT 1 FROM stock_movements_ledger WHERE idempotency_key = ?);`
              )
              .bind(
                deltaPhysical,
                deltaReserved,
                casUpdatedAt,
                r.sku,
                currentPhysical,
                currentReserved,
                currentUpdatedAt,
                deltaPhysical,
                deltaReserved,
                deltaPhysical,
                deltaReserved,
                rollbackKey
              )
          );
        }

        const ledgerIdx = stmts.length;
        if (applyPoolLogic && hasPoolCol) {
          stmts.push(
            db
              .prepare(
                `INSERT INTO stock_movements_ledger (id, idempotency_key, sku, shop_id, order_sn, batch_id, movement_type, delta_physical, delta_reserved, physical_after, reserved_after, operator_id, note, created_at, pool_id) VALUES (?, ?, CASE WHEN changes() = 1 THEN ? ELSE NULL END, ?, NULL, ?, 'BULK_ROLLBACK', ?, ?, ?, ?, ?, ?, ?, ?);`
              )
              .bind(
                ledgerId,
                rollbackKey,
                r.sku,
                r.shop_id ?? shopId,
                cleanBatchId,
                deltaPhysical,
                deltaReserved,
                targetPhysical,
                targetReserved,
                operatorId || 'system',
                `Rollback of bulk adjustment ${cleanBatchId}`,
                casUpdatedAt,
                rowPoolId
              )
          );
        } else {
          stmts.push(
            db
              .prepare(
                `INSERT INTO stock_movements_ledger (id, idempotency_key, sku, shop_id, order_sn, batch_id, movement_type, delta_physical, delta_reserved, physical_after, reserved_after, operator_id, note, created_at) VALUES (?, ?, CASE WHEN changes() = 1 THEN ? ELSE NULL END, ?, NULL, ?, 'BULK_ROLLBACK', ?, ?, ?, ?, ?, ?, ?);`
              )
              .bind(
                ledgerId,
                rollbackKey,
                r.sku,
                r.shop_id ?? shopId,
                cleanBatchId,
                deltaPhysical,
                deltaReserved,
                targetPhysical,
                targetReserved,
                operatorId || 'system',
                `Rollback of bulk adjustment ${cleanBatchId}`,
                casUpdatedAt
              )
          );
        }
        checkIndices.push({ sku: r.sku, updateIdx, ledgerIdx });

        if (applyPoolLogic && rowPoolId !== null && poolFreeDelta !== 0) {
          this.appendPoolBalanceStatements(db, stmts, rowPoolId, r.sku, poolFreeDelta);
        }
      }

      if (runtimeEnabled) {
        stmts.push(db.prepare('DELETE FROM inventory_pool_write_scope WHERE singleton = 1;'));
      }

      try {
        const results = await db.batch(stmts);
        for (const chk of checkIndices) {
          const updChanges = Number((results?.[chk.updateIdx] as any)?.meta?.changes ?? 0);
          const ledChanges = Number((results?.[chk.ledgerIdx] as any)?.meta?.changes ?? 0);
          if (updChanges !== 1 || ledChanges !== 1) {
            throw new InventoryLedgerError('INSUFFICIENT_STOCK', 409, `CAS rollback conflict on SKU ${chk.sku}.`);
          }
        }
        invalidateInventoryProductReadCaches(db);
        return { batchId: cleanBatchId, rolledBackCount: rows.length };
      } catch (err: unknown) {
        if (err instanceof InventoryLedgerError) throw err;
        if (isMissingTableError(err)) {
          throw new InventoryLedgerError(
            'MIGRATION_0009_REQUIRED',
            503,
            'Migration 0009 (stock_movements_ledger & inventory_products) is required before any inventory write operation.'
          );
        }
        if (isCasSkuNotNullError(err) || isLedgerIdempotencyUniqueError(err)) {
          const recheck = await db
            .prepare("SELECT COUNT(*) as count FROM stock_movements_ledger WHERE batch_id = ? AND movement_type = 'BULK_ROLLBACK'")
            .bind(cleanBatchId)
            .first<{ count: number }>();
          if (Number(recheck?.count || 0) > 0) {
            throw new InventoryLedgerError(
              'ALREADY_ROLLED_BACK',
              409,
              `Batch ${cleanBatchId} has already been rolled back.`
            );
          }
          continue;
        }
        throw err;
      }
    }

    throw new InventoryLedgerError(
      'INSUFFICIENT_STOCK',
      409,
      `Rollback CAS failed for batch ${cleanBatchId} after ${MAX_CAS_ATTEMPTS} attempts.`
    );
  }

  // ==============================================================================
  // ROP Warnings & PO Receipt & Locations
  // ==============================================================================

  /**
   * Reorder Point (ROP) Alerts: (daily_sales_velocity * lead_time_days) + safety_buffer.
   */
  /** Owner threshold uses the canonical physical SKU field, not a second settings table. */
  async updateStockAlertThreshold(db:D1Database,input:unknown) {
    const raw=input as Record<string,unknown>|null;
    if(!raw||typeof raw!=='object'||Array.isArray(raw)||typeof raw.masterSku!=='string'||
       !raw.masterSku||raw.masterSku!==raw.masterSku.trim()||raw.masterSku.length>256||
       typeof raw.threshold!=='number'||!Number.isSafeInteger(raw.threshold)||raw.threshold<0||
       typeof raw.expectedThreshold!=='number'||!Number.isSafeInteger(raw.expectedThreshold)||raw.expectedThreshold<0) {
      throw new InventoryLedgerError('INVALID_STOCK_ALERT_THRESHOLD',400,'Provide an exact SKU and nonnegative integer threshold and expectedThreshold.');
    }
    const row=await db.prepare(`
      UPDATE inventory SET min_stock_alert=?,updated_at=MAX(updated_at+1,?)
      WHERE sku=? AND min_stock_alert=? RETURNING sku,min_stock_alert,stock_quantity,reserved_quantity
    `).bind(raw.threshold,Date.now(),raw.masterSku,raw.expectedThreshold).first<{
      sku:string;min_stock_alert:number;stock_quantity:number;reserved_quantity:number;
    }>();
    const current=row??await db.prepare('SELECT sku,min_stock_alert,stock_quantity,reserved_quantity FROM inventory WHERE sku=?')
      .bind(raw.masterSku).first<{sku:string;min_stock_alert:number;stock_quantity:number;reserved_quantity:number}>();
    if(!current) throw new InventoryLedgerError('SKU_NOT_FOUND',404,'Physical SKU not found.');
    if(current.min_stock_alert!==raw.threshold)
      throw new InventoryLedgerError('STOCK_ALERT_THRESHOLD_CONFLICT',409,'Threshold changed; reload before saving.');
    if(row) invalidateInventoryProductReadCaches(db, raw.masterSku);
    return {masterSku:current.sku,threshold:current.min_stock_alert,replayed:!row,
      available:current.stock_quantity-current.reserved_quantity};
  }

  /** Bounded keyset scan: at most 101 canonical SKU rows per request, no polling or COUNT. */
  async listStockAlerts(db:D1Database,input:{after?:string;limit?:number}={}) {
    const after=input.after??'',limit=input.limit??50;
    if(typeof after!=='string'||after.length>256||!Number.isSafeInteger(limit)||limit<1||limit>100)
      throw new InventoryLedgerError('INVALID_STOCK_ALERT_PAGE',400,'Invalid cursor or page size.');
    const rows=(await db.prepare(`
      SELECT i.sku,i.product_name,i.stock_quantity,i.reserved_quantity,i.min_stock_alert,p.status
      FROM inventory i LEFT JOIN inventory_products p ON p.sku=i.sku
      WHERE i.sku>? ORDER BY i.sku LIMIT ?
    `).bind(after,limit+1).all<{
      sku:string;product_name:string;stock_quantity:number;reserved_quantity:number;min_stock_alert:number;status:string|null;
    }>()).results??[];
    const page=rows.slice(0,limit);
    const items=page.filter(r=>r.status!=='HIDDEN').flatMap(r=>{
      const physical=r.stock_quantity,reserved=r.reserved_quantity,threshold=r.min_stock_alert;
      const valid=Number.isSafeInteger(physical)&&Number.isSafeInteger(reserved)&&Number.isSafeInteger(threshold)&&
        physical>=0&&reserved>=0&&reserved<=physical&&threshold>=0;
      const available=valid?physical-reserved:null;
      const state=!valid?'RECONCILIATION_REQUIRED':available===0?'OUT_OF_STOCK':
        threshold>0&&available!<=threshold?'LOW_STOCK':null;
      return state?[{masterSku:r.sku,productName:r.product_name,physical,reserved,available,threshold,state}]:[];
    });
    return {scope:'TOTAL',items,scanned:page.length,nextCursor:rows.length>limit?page[page.length-1].sku:null};
  }


  async getRopWarnings(db: D1Database): Promise<ReadonlyArray<RopWarningItem>> {
    const { policy: defaultPolicy } = await loadInventoryDefaultsPolicy(db);
    const query = `
      SELECT
        i.sku,
        i.product_name,
        (i.stock_quantity - i.reserved_quantity) as available_stock,
        i.min_stock_alert,
        COALESCE(i.daily_sales_velocity, 0) as daily_sales_velocity,
        COALESCE(p.lead_time_days, ?) as lead_time_days,
        COALESCE(p.safety_buffer, ?) as safety_buffer
      FROM inventory i
      LEFT JOIN inventory_products p ON p.sku = i.sku
      WHERE (i.stock_quantity - i.reserved_quantity) <= i.min_stock_alert
         OR (i.stock_quantity - i.reserved_quantity) <= (COALESCE(i.daily_sales_velocity, 0) * COALESCE(p.lead_time_days, ?) + COALESCE(p.safety_buffer, ?))
      ORDER BY available_stock ASC;
    `;

    const rows =
      (
        await db
          .prepare(query)
          .bind(
            defaultPolicy.leadTimeDays,
            defaultPolicy.safetyBuffer,
            defaultPolicy.leadTimeDays,
            defaultPolicy.safetyBuffer
          )
          .all<any>()
      )?.results || [];

    return rows.map((r) => {
      const available = Number(r.available_stock || 0);
      const velocity = Number(r.daily_sales_velocity || 0);
      const leadTime = Number(r.lead_time_days || defaultPolicy.leadTimeDays);
      const safety = Number(r.safety_buffer ?? defaultPolicy.safetyBuffer);
      const ropThreshold = Math.round(velocity * leadTime + safety);
      const minAlertVal = Number(r.min_stock_alert ?? defaultPolicy.minStockAlert);
      const targetBuffer = Math.max(30 * velocity, minAlertVal * 2);
      const suggestedPoQuantity = Math.max(0, Math.round(targetBuffer - available));

      return {
        sku: r.sku,
        productName: r.product_name,
        availableStock: available,
        minStockAlert: minAlertVal,
        ropThreshold,
        dailySalesVelocity: velocity,
        leadTimeDays: leadTime,
        safetyBuffer: safety,
        suggestedPoQuantity,
      };
    });
  }

  /**
   * Lists Purchase Orders.
   */
  async listPurchaseOrders(db: D1Database, params: { status?: string; limit?: number; offset?: number } = {}): Promise<any[]> {
    const whereClauses: string[] = [];
    const binds: any[] = [];
    if (params.status) {
      whereClauses.push('status = ?');
      binds.push(params.status);
    }
    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const limit = Math.max(1, Math.min(params.limit || 50, 100));
    const offset = Math.max(0, params.offset || 0);

    const query = `SELECT * FROM purchase_orders ${whereSql} ORDER BY created_at DESC LIMIT ? OFFSET ?;`;
    return (await db.prepare(query).bind(...binds, limit, offset).all<any>())?.results || [];
  }

  /**
   * Creates a new Purchase Order with items.
   */
  async createPurchaseOrder(
    db: D1Database,
    input: CreatePurchaseOrderInput
  ): Promise<{ id: string; poCode: string }> {
    const cleanSupplier = typeof input?.supplierName === 'string' ? input.supplierName.trim() : '';
    if (!cleanSupplier) {
      throw new InventoryLedgerError('INVALID_INPUT', 400, 'supplierName is required.');
    }
    if (!Array.isArray(input?.items) || input.items.length === 0) {
      throw new InventoryLedgerError('INVALID_INPUT', 400, 'At least one purchase order item is required.');
    }

    await this.assertMigration0009Ready(db);

    for (const item of input.items) {
      const sku = typeof item?.sku === 'string' ? item.sku.trim() : '';
      const qty = parseFiniteInteger(item?.quantity);
      const unitCost = parseFiniteNumber(item?.unitCost);
      if (!sku || qty === null || qty <= 0 || unitCost === null || unitCost < 0) {
        throw new InventoryLedgerError('INVALID_INPUT', 400, 'Each PO item requires a valid sku, positive integer quantity, and non-negative unitCost.');
      }
    }

    const now = Date.now();
    const poCode = `PO${now.toString().slice(-6)}`;
    const poId = `po_${now}_${Math.random().toString(36).slice(2, 6)}`;
    const totalCost = input.items.reduce((sum, item) => sum + item.quantity * item.unitCost, 0);

    const poStmt = db
      .prepare(`
        INSERT INTO purchase_orders (id, po_code, supplier_name, total_cost, status, expected_delivery_at, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'ORDERED', ?, ?, ?);
      `)
      .bind(poId, poCode, cleanSupplier, totalCost, input.expectedDeliveryAt ?? null, now, now);

    const itemStmts = input.items.map((item, idx) => {
      const itemId = `poi_${now}_${idx}`;
      return db
        .prepare(`
          INSERT INTO purchase_order_items (id, po_id, sku, quantity, unit_cost, received_quantity, created_at)
          VALUES (?, ?, ?, ?, ?, 0, ?);
        `)
        .bind(itemId, poId, item.sku.trim(), item.quantity, item.unitCost, now);
    });

    try {
      await db.batch([poStmt, ...itemStmts]);
    } catch (err: unknown) {
      if (isMissingTableError(err)) {
        throw new InventoryLedgerError(
          'MIGRATION_0009_REQUIRED',
          503,
          'Migration 0009 (stock_movements_ledger & inventory_products & purchase_order_items) is required before any inventory write operation.'
        );
      }
      throw err;
    }

    return { id: poId, poCode };
  }

  /**
   * Receives goods from a Purchase Order: atomically increases stock via IMPORT_RECEIPT.
   */
  async receivePurchaseOrder(
    db: D1Database,
    params: {
      poId: string;
      operatorId: string;
      poolId?: string | null;
      receiptId?: string;
      items?: ReadonlyArray<{ sku: string; receivedQuantity: number }>;
    }
  ): Promise<{ success: boolean; poId: string; poolId?: string | null; receivedItemsCount: number }> {
    const cleanPoId = typeof params?.poId === 'string' ? params.poId.trim() : '';
    if (!cleanPoId) throw new InventoryLedgerError('INVALID_INPUT', 400, 'poId is required.');

    await this.assertMigration0009Ready(db);
    const hasReceiptColumns = await hasTableColumnCached(db, 'stock_movements_ledger', 'po_receipt_id', ledgerReceiptColumnCache);
    if (!hasReceiptColumns) {
      throw new InventoryLedgerError('MIGRATION_0022_REQUIRED', 503, 'Migration 0022 (atomic PO receipt events) is required before receiving purchase orders.');
    }
    const targetPoolId = normalizeTargetPoolId(params.poolId);
    const suppliedReceiptId = typeof params.receiptId === 'string' ? params.receiptId.trim() : '';
    if (suppliedReceiptId.length > 128 || /[\u0000-\u001f\u007f]/.test(suppliedReceiptId)) {
      throw new InventoryLedgerError('INVALID_RECEIPT_ID', 400, 'receiptId must be a valid identifier up to 128 characters.');
    }
    const po = await db.prepare('SELECT * FROM purchase_orders WHERE id = ? LIMIT 1').bind(cleanPoId).first<any>();
    if (!po) throw new InventoryLedgerError('PO_NOT_FOUND', 404, 'Purchase Order ' + cleanPoId + ' not found.');
    if (String(po.status || '').toUpperCase() === 'CANCELLED') {
      throw new InventoryLedgerError('PO_CANCELLED', 409, 'Cancelled purchase orders cannot receive goods.');
    }

    const poItemsResult = await db.prepare(
      'SELECT id, sku, quantity, received_quantity FROM purchase_order_items WHERE po_id = ? ORDER BY created_at ASC, id ASC'
    ).bind(cleanPoId).all<any>();
    const poItems = Array.isArray(poItemsResult.results) ? poItemsResult.results : [];
    if (!poItems.length) throw new InventoryLedgerError('PO_ITEMS_NOT_FOUND', 409, 'Purchase order has no receipt lines.');

    const remainingByLine = new Map<string, number>();
    for (const line of poItems) {
      const ordered = Number(line.quantity);
      const received = Number(line.received_quantity || 0);
      if (!Number.isInteger(ordered) || ordered <= 0 || !Number.isInteger(received) || received < 0 || received > ordered) {
        throw new InventoryLedgerError('PO_LINE_INVALID', 409, 'Purchase order line ' + line.id + ' has invalid quantities.');
      }
      remainingByLine.set(String(line.id), ordered - received);
    }

    const requests = params.items && params.items.length
      ? params.items
      : poItems
          .map((line: any) => ({ sku: String(line.sku), receivedQuantity: remainingByLine.get(String(line.id)) || 0 }))
          .filter((item) => item.receivedQuantity > 0);
    if (!requests.length) {
      return { success: true, poId: cleanPoId, ...(targetPoolId !== undefined ? { poolId: targetPoolId } : {}), receivedItemsCount: 0 };
    }
    const effectiveRequests: typeof requests[number][] = [];
    for (const request of requests) {
      const requestSku = typeof request?.sku === 'string' ? request.sku.trim() : '';
      if (suppliedReceiptId) {
        const matchingLineIds = poItems
          .filter((line: any) => String(line.sku) === requestSku)
          .map((line: any) => String(line.id));
        if (matchingLineIds.length) {
          const receiptReplay = await db.prepare(
            'SELECT COALESCE(SUM(delta_physical), 0) AS quantity FROM stock_movements_ledger WHERE po_receipt_id = ? AND po_receipt_item_id IN (' + matchingLineIds.map(() => '?').join(', ') + ')'
          ).bind(suppliedReceiptId, ...matchingLineIds).first<{ quantity: number }>();
          const replayQuantity = Number(receiptReplay?.quantity || 0);
          if (replayQuantity > 0) {
            if (replayQuantity !== Number(request.receivedQuantity)) {
              throw new InventoryLedgerError('RECEIPT_ID_REUSED', 409, 'receiptId was already used with a different quantity for SKU ' + requestSku + '.');
            }
            continue;
          }
        }
      } else {
        const legacyKey = 'po_recv:' + cleanPoId + ':' + requestSku;
        if (await this.findLedgerByIdempotencyKey(db, legacyKey)) continue;
      }
      effectiveRequests.push(request);
    }
    if (!effectiveRequests.length) {
      return { success: true, poId: cleanPoId, ...(targetPoolId !== undefined ? { poolId: targetPoolId } : {}), receivedItemsCount: 0 };
    }

    const allocations: Array<{ line: any; quantity: number }> = [];
    for (const request of effectiveRequests) {
      const sku = typeof request?.sku === 'string' ? request.sku.trim() : '';
      const quantity = parseFiniteInteger(request?.receivedQuantity);
      if (!sku || quantity === null || quantity <= 0) {
        throw new InventoryLedgerError('INVALID_INPUT', 400, 'Each receipt line requires a SKU and positive integer receivedQuantity.');
      }
      let unallocated = quantity;
      for (const line of poItems.filter((candidate: any) => String(candidate.sku) === sku)) {
        const lineId = String(line.id);
        const remaining = remainingByLine.get(lineId) || 0;
        if (remaining <= 0) continue;
        const take = Math.min(remaining, unallocated);
        if (take > 0) {
          allocations.push({ line, quantity: take });
          remainingByLine.set(lineId, remaining - take);
          unallocated -= take;
        }
        if (unallocated === 0) break;
      }
      if (unallocated > 0) {
        throw new InventoryLedgerError('PO_RECEIPT_CONFLICT', 409, 'Receipt for SKU ' + sku + ' exceeds the remaining ordered quantity.');
      }
    }

    const receiptEventId = suppliedReceiptId || 'legacy:' + cleanPoId;
    for (const allocation of allocations) {
      const lineId = String(allocation.line.id);
      const sku = String(allocation.line.sku);
      const idempotencyKey = suppliedReceiptId
        ? 'po_recv:' + cleanPoId + ':' + suppliedReceiptId + ':' + lineId
        : 'po_recv:' + cleanPoId + ':' + sku;
      await this.adjustStockAtomic(db, {
        idempotencyKey,
        sku,
        deltaPhysical: allocation.quantity,
        deltaReserved: 0,
        movementType: 'IMPORT_RECEIPT',
        poolId: targetPoolId,
        writeScopeOperation: 'IMPORT',
        operatorId: params.operatorId,
        note: 'PO ' + po.po_code + ' receipt',
        purchaseOrderReceipt: { receiptId: receiptEventId, itemId: lineId },
      });
    }

    invalidateInventoryProductReadCaches(db);
    return {
      success: true,
      poId: cleanPoId,
      ...(targetPoolId !== undefined ? { poolId: targetPoolId } : {}),
      receivedItemsCount: allocations.length,
    };
  }
  /**
   * Direct/Quick PO receipt endpoint helper used by UI PO receipt modal (/po/receipt).
   * Ensures target SKUs exist, creates missing PO header/lines idempotently, and delegates
   * to receivePurchaseOrder() so poolId + IMPORT_RECEIPT write scope remain atomic.
   */
  async receiveQuickPoReceipt(
    db: D1Database,
    params: {
      poId: string;
      supplierName?: string;
      operatorId: string;
      poolId?: string | null;
      receiptId?: string;
      items: ReadonlyArray<{ sku: string; receivedQuantity?: number; quantity?: number; unitCost?: number }>;
    }
  ): Promise<{ success: boolean; poId: string; poolId?: string | null; receivedItemsCount: number }> {
    const cleanPoId = typeof params?.poId === 'string' ? params.poId.trim() : '';
    if (!cleanPoId) {
      throw new InventoryLedgerError('INVALID_INPUT', 400, 'poId is required.');
    }
    if (!Array.isArray(params?.items) || params.items.length === 0) {
      throw new InventoryLedgerError('INVALID_INPUT', 400, 'At least one purchase order item is required.');
    }

    const targetPoolId = normalizeTargetPoolId(params.poolId);
    await this.assertMigration0009Ready(db);

    const normalizedItems: Array<{ sku: string; receivedQuantity: number; unitCost: number }> = [];
    for (const item of params.items) {
      const sku = typeof item?.sku === 'string' ? item.sku.trim() : '';
      const qty = parseFiniteInteger(item?.receivedQuantity ?? item?.quantity);
      const unitCost = item?.unitCost === undefined ? 0 : parseFiniteNumber(item.unitCost);
      if (!sku || qty === null || qty <= 0 || unitCost === null || unitCost < 0) {
        throw new InventoryLedgerError(
          'INVALID_INPUT',
          400,
          'Each PO receipt item requires a valid sku, positive integer receivedQuantity, and non-negative unitCost.'
        );
      }
      const exists = await db.prepare('SELECT sku FROM inventory WHERE sku = ? LIMIT 1').bind(sku).first<{ sku: string }>();
      if (!exists) {
        throw new InventoryLedgerError('SKU_NOT_FOUND', 404, `SKU ${sku} not found.`);
      }
      normalizedItems.push({ sku, receivedQuantity: qty, unitCost });
    }

    let resolvedPo = await db
      .prepare('SELECT id FROM purchase_orders WHERE id = ? OR po_code = ? LIMIT 1')
      .bind(cleanPoId, cleanPoId)
      .first<{ id: string }>();

    if (!resolvedPo) {
      const now = Date.now();
      const supplierName =
        typeof params.supplierName === 'string' && params.supplierName.trim()
          ? params.supplierName.trim()
          : 'Quick PO Receipt';
      const totalCost = normalizedItems.reduce((sum, item) => sum + item.receivedQuantity * item.unitCost, 0);
      const poStmt = db
        .prepare(`
          INSERT OR IGNORE INTO purchase_orders (id, po_code, supplier_name, total_cost, status, expected_delivery_at, created_at, updated_at)
          VALUES (?, ?, ?, ?, 'ORDERED', NULL, ?, ?);
        `)
        .bind(cleanPoId, cleanPoId, supplierName, totalCost, now, now);
      const itemStmts = normalizedItems.map((item, idx) =>
        db
          .prepare(`
            INSERT OR IGNORE INTO purchase_order_items (id, po_id, sku, quantity, unit_cost, received_quantity, created_at)
            VALUES (?, ?, ?, ?, ?, 0, ?);
          `)
          .bind(`poi_${cleanPoId}_${idx}_${item.sku}`, cleanPoId, item.sku, item.receivedQuantity, item.unitCost, now)
      );
      await db.batch([poStmt, ...itemStmts]);
      resolvedPo = { id: cleanPoId };
    }

    return this.receivePurchaseOrder(db, {
      poId: resolvedPo.id,
      operatorId: params.operatorId,
      poolId: targetPoolId,
      receiptId: params.receiptId,
      items: normalizedItems.map(({ sku, receivedQuantity }) => ({ sku, receivedQuantity })),
    });
  }

  /**
   * Warehouse Locations CRUD.
   */
  async listLocations(db: D1Database): Promise<any[]> {
    try {
      const res = await db.prepare('SELECT * FROM warehouse_locations ORDER BY zone, code').all<any>();
      return res.results || [];
    } catch {
      return [];
    }
  }

  async upsertLocation(
    db: D1Database,
    location: { code: string; zone: string; description?: string; capacity?: number }
  ): Promise<{ success: boolean; code: string }> {
    await this.assertMigration0009Ready(db);
    const now = Date.now();
    const query = `
      INSERT INTO warehouse_locations (code, zone, description, capacity, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(code) DO UPDATE SET
        zone = excluded.zone,
        description = excluded.description,
        capacity = excluded.capacity,
        updated_at = excluded.updated_at;
    `;
    try {
      await db.prepare(query).bind(location.code, location.zone, location.description ?? null, location.capacity ?? 0, now).run();
    } catch (err: unknown) {
      if (isMissingTableError(err)) {
        throw new InventoryLedgerError(
          'MIGRATION_0009_REQUIRED',
          503,
          'Migration 0009 (warehouse_locations) is required before managing warehouse locations.'
        );
      }
      throw err;
    }
    return { success: true, code: location.code };
  }

  private getWriterSupport() {
    return {
      createError: (code: string, httpStatus: 400 | 403 | 404 | 409 | 500 | 503, message: string) =>
        new InventoryLedgerError(code, httpStatus, message),
      invalidateCaches: (db: D1Database, sku?: string) => invalidateInventoryProductReadCaches(db, sku),
      isMissingTable: (err: unknown) => isMissingTableError(err),
    };
  }

  /**
   * Canonical reconciliation write path for Marketplace Catalog -> Physical Inventory baseline sync.
   * Refuses execution if `inventory_pool_runtime.enabled = 1`.
   */
  async applyMarketplaceReconciliationBatch(
    db: D1Database,
    params: {
      readonly batchId: string;
      readonly operatorId: string;
      readonly updates: ReadonlyArray<ReconciliationUpdateItem>;
      readonly creates: ReadonlyArray<ReconciliationCreateItem>;
      readonly policy?: InventoryDefaultsPolicy;
      readonly note?: string;
    }
  ): Promise<MarketplaceReconciliationWriteResult> {
    await this.assertMigration0009Ready(db);
    if (await isPoolRuntimeEnabled(db)) {
      throw new InventoryLedgerError(
        'POOL_RUNTIME_ACTIVE',
        409,
        'Kho OmiHub đang bật làm nguồn chuẩn đẩy tồn lên sàn; không thể kéo tồn ngược từ Sàn.'
      );
    }
    const policy = params.policy ?? (await loadInventoryDefaultsPolicy(db)).policy;
    return executeMarketplaceReconciliationBatch(
      db,
      {
        batchId: params.batchId,
        operatorId: params.operatorId,
        updates: params.updates,
        creates: params.creates,
        policy,
        note: params.note,
      },
      this.getWriterSupport()
    );
  }

  /** Canonical Warehouse Core owner for batch-updating `inventory.cost_price` and `inventory_products.cost_price`. */
  async batchUpdateSkuCostPrices(
    db: D1Database,
    rawItems: unknown,
    actorId: string
  ): Promise<CanonicalSkuCostUpdateResult> {
    return executeBatchSkuCostUpdate(db, rawItems, actorId, this.getWriterSupport());
  }

  /**
   * Bounded company-wide observed movement totals for one exact master SKU.
   * Ledger coverage before/within the period is not certified by this read.
   * Never derive opening/closing or per-pool balances from global after-values.
   */
  async summarizeObservedPeriod(
    db: D1Database,
    params: { sku: string; fromEpochMs: number; toEpochMs: number }
  ) {
    return executeSummarizeObservedPeriod(
      db,
      params,
      this.getWriterSupport().createError
    );
  }

  /**
   * Lists stock movements ledger for audit trail (supports optional poolId filter using partial index idx_stock_ledger_pool_time).
   */
  async listStockLedger(
    db: D1Database,
    params: { sku?: string; movementType?: string; batchId?: string; poolId?: string; limit?: number; offset?: number; shopId?: string; scopeShopIds?: ReadonlyArray<string> | null; includeNextPage?: boolean } = {}
  ): Promise<any[]> {
    const limit = params.limit ?? 50;
    const offset = params.offset ?? 0;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200 ||
        !Number.isSafeInteger(offset) || offset < 0 || offset > 10000) {
      throw new InventoryLedgerError('INVALID_LEDGER_PAGINATION', 400, 'Ledger limit must be 1-200 and offset 0-10000.');
    }
    const whereClauses: string[] = [];
    const binds: any[] = [];
    const scoped = params.scopeShopIds !== undefined && params.scopeShopIds !== null;
    if (scoped) {
      const allowed = [...new Set(params.scopeShopIds!)];
      if (allowed.length > 80 || allowed.some(id => typeof id !== 'string' || !id || id !== id.trim() || id === '*')) {
        throw new InventoryLedgerError('LEDGER_SCOPE_UNAVAILABLE', 403, 'Ledger shop scope could not be verified.');
      }
      if (params.shopId && !allowed.includes(params.shopId)) {
        throw new InventoryLedgerError('LEDGER_SHOP_FORBIDDEN', 403, 'This shop is outside your ledger scope.');
      }
      if (allowed.length === 0) return [];
      // Legacy ledger shop IDs lack a channel namespace. Exclude ambiguous or unknown IDs.
      whereClauses.push(`shop_id IN (SELECT shop_id FROM shops WHERE shop_id IN (${allowed.map(() => '?').join(', ')}) GROUP BY shop_id HAVING COUNT(*) = 1)`);
      binds.push(...allowed);
    }
    if (params.shopId) {
      whereClauses.push('shop_id = ?');
      binds.push(params.shopId);
    }
    if (params.sku) {
      whereClauses.push('sku = ?');
      binds.push(params.sku);
    }
    if (params.movementType) {
      whereClauses.push('movement_type = ?');
      binds.push(params.movementType);
    }
    if (params.batchId) {
      whereClauses.push('batch_id = ?');
      binds.push(params.batchId);
    }
    if (params.poolId) {
      const cleanPool = params.poolId.trim();
      if (cleanPool) {
        const hasPoolCol = await hasTableColumnCached(db, 'stock_movements_ledger', 'pool_id', ledgerPoolColumnCache, true);
        if (!hasPoolCol) {
          throw new InventoryLedgerError('LEDGER_POOL_SCHEMA_UNAVAILABLE', 503, 'Stock movement pool history is unavailable.');
        }
        if (cleanPool === '__UNALLOCATED__' || cleanPool === 'UNALLOCATED') {
          whereClauses.push('pool_id IS NULL');
        } else {
          whereClauses.push('pool_id = ? AND pool_id IS NOT NULL');
          binds.push(cleanPool);
        }
      }
    }
    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const query = `SELECT * FROM stock_movements_ledger ${whereSql} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?;`;
    try {
      const res = await db.prepare(query).bind(...binds, limit + (params.includeNextPage ? 1 : 0), offset).all<any>();
      if (res?.success === false || !Array.isArray(res?.results)) {
        throw new Error('Stock movement query returned an invalid result.');
      }
      if (!scoped) return res.results;
      // The after-balances are GLOBAL SKU balances, not shop balances.
      // Free text and idempotency keys may contain unrelated shop references.
      return res.results.map(row => ({
        id: row.id, sku: row.sku, shop_id: row.shop_id, order_sn: row.order_sn,
        pool_id: row.pool_id ?? null, batch_id: row.batch_id, movement_type: row.movement_type,
        delta_physical: row.delta_physical, delta_reserved: row.delta_reserved,
        physical_after: null, reserved_after: null, operator_id: row.operator_id,
        note: null, idempotency_key: null, created_at: row.created_at,
      }));
    } catch {
      throw new InventoryLedgerError('LEDGER_READ_UNAVAILABLE', 503, 'Stock movement history could not be read. Retry later.');
    }
  }
}
