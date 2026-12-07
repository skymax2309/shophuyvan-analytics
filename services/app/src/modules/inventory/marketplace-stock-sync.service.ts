/**
 * Marketplace Catalog -> Core Physical Stock Reconciliation Service (Rule 21, Rule 28)
 *
 * Reads marketplace catalog observations (`inventory_catalog_variants`: `SHOPEE_AVAILABLE`,
 * `LAZADA_REPORTED`, `TIKTOK_SELLER_CENTER_REPORTED`) alongside completed catalog scan
 * checkpoints and shop pool assignments, computes an explicit reconciliation preview, and
 * delegates ALL physical stock / ledger / SKU mutations strictly to the canonical Core writer
 * `InventoryLedgerService.applyMarketplaceReconciliationBatch`.
 *
 * Invariants:
 * 1. Observations are NEVER confused with physical stock; cron NEVER auto-overwrites physical stock.
 * 2. NEVER sums stock across multiple shops; consolidates within a single pool using freshest-window
 *    `MIN(stockQuantity)` by `observedAt` (scan completion), NEVER by relative content `changedAt`.
 * 3. Rejects incomplete snapshots (`completed = 0`), retired/missing scan items (`last_seen_revision`),
 *    unknown `stockSource`, unknown `stockQuantity` (`null` != `0`), and expired snapshots (`now - observedAt > maxObservationAgeMs`).
 * 4. Fails closed on multi-pool conflicts (`>= 2` independent pools for the same SKU) instead of guessing min/sum.
 * 5. Fail-closed `409 POOL_RUNTIME_ACTIVE` once OmiHub Pool Runtime is activated to push stock outbound.
 */

import { createHash } from 'node:crypto';
import {
  InventoryLedgerError,
  InventoryLedgerService,
  isMissingTableError,
} from './inventory-ledger.service.ts';
import {
  loadInventoryDefaultsPolicy,
  loadVerifiedZeroCostSkus,
  resolveMarketplaceStockSemantic,
  resolveSkuCostStatus,
  VALID_MARKETPLACE_STOCK_SOURCES,
  type InventoryDefaultsPolicy,
  type MarketplaceStockSource,
  type ValueProvenance,
} from './inventory-defaults.config.ts';
import {
  SkuMappingService,
  type CatalogScanWindow,
} from './sku-mapping.service.ts';

const MAX_FUTURE_CLOCK_SKEW_MS = 5 * 60 * 1000;
const BATCH_ID_RE = /^[A-Za-z0-9._:-]{1,96}$/;

const STALE_MARKETPLACE_STATUSES = new Set([
  'DELETED',
  'REMOVED',
  'BANNED',
  'SELLER_DELETE',
  'SHOPEE_DELETE',
  'STOPPED',
  'SUSPENDED',
  'INACTIVE',
  'DEACTIVATED',
  'UNLISTED',
  'ARCHIVED',
  'RETIRED',
  'STALE',
]);

export interface MarketplaceStockSourceRef {
  readonly channel: string;
  readonly shopId: string;
  readonly poolId: string | null;
  readonly poolName: string | null;
  readonly itemId: string;
  readonly variantId: string;
  readonly externalSku: string;
  readonly stockQuantity: number;
  readonly stockSource: MarketplaceStockSource;
  readonly stockSemantic: 'NET_AVAILABLE' | 'GROSS_REPORTED';
  readonly stockField?: string;
  readonly price: number | null;
  readonly observedAt: number;
  readonly changedAt: number;
  readonly lastSeenRevision: number | null;
  readonly matchedVia: 'ACTIVE_RECIPE' | 'EXACT_SKU' | 'CASE_INSENSITIVE_SKU' | 'NEW_SKU';
}

export type ObservationBasis =
  | 'MARKETPLACE_AVAILABLE_OBSERVATION'
  | 'MARKETPLACE_REPORTED_OBSERVATION'
  | 'MARKETPLACE_MIXED_OBSERVATION';

export interface MarketplaceStockUpdateCandidate {
  readonly sku: string;
  readonly productName: string;
  readonly poolId: string | null;
  readonly currentStock: number;
  readonly reservedQuantity: number;
  readonly currentAvailable: number;
  readonly observedAvailable: number;
  readonly targetAvailable: number;
  readonly targetStock: number;
  readonly targetPhysical: number;
  readonly delta: number;
  readonly expectedUpdatedAt: number;
  readonly costPrice: number;
  readonly costStatus: ValueProvenance;
  readonly observedMin: number;
  readonly observedMax: number;
  readonly observationBasis: ObservationBasis;
  readonly stockSources: ReadonlyArray<MarketplaceStockSource>;
  readonly hasCrossShopDivergence: boolean;
  readonly sources: ReadonlyArray<MarketplaceStockSourceRef>;
}

export interface MarketplaceStockCreateCandidate {
  readonly sku: string;
  readonly productName: string;
  readonly poolId: string | null;
  readonly targetStock: number;
  readonly costPrice: null;
  readonly costStatus: 'UNKNOWN';
  readonly sellingPrice: number | null;
  readonly sellingPriceStatus: 'MARKETPLACE_OBSERVED' | 'UNKNOWN';
  readonly weightG: null;
  readonly shelfLocation: string;
  readonly observedMin: number;
  readonly observedMax: number;
  readonly observationBasis: ObservationBasis;
  readonly stockSources: ReadonlyArray<MarketplaceStockSource>;
  readonly hasCrossShopDivergence: boolean;
  readonly sources: ReadonlyArray<MarketplaceStockSourceRef>;
}

export interface MultiPoolConflictCandidate {
  readonly sku: string;
  readonly pools: ReadonlyArray<{
    readonly poolId: string | null;
    readonly poolName: string | null;
    readonly minStock: number;
    readonly maxStock: number;
    readonly sources: ReadonlyArray<MarketplaceStockSourceRef>;
  }>;
}

export interface MarketplaceStockPreviewResult {
  readonly poolRuntimeEnabled: boolean;
  readonly createMissingSkus: boolean;
  readonly freshWindowMs: number;
  readonly maxObservationAgeMs: number;
  readonly defaultsPolicy: InventoryDefaultsPolicy;
  readonly defaultsPolicyProvenance: 'SYSTEM_SETTINGS' | 'POLICY_FALLBACK' | 'INVALID_PERSISTED_POLICY';
  readonly defaultsPolicyInvalid: boolean;
  readonly defaultsPolicyWarning: string | null;
  readonly totalMasterSkusBefore: number;
  readonly totalPhysicalBefore: number;
  readonly totalPhysicalAfter: number;
  readonly updatedCount: number;
  readonly createdCount: number;
  readonly unchangedCount: number;
  readonly skippedComboVariantsCount: number;
  readonly skippedStaleVariantsCount: number;
  readonly skippedIncompleteSnapshotVariantsCount: number;
  readonly skippedStaleSnapshotVariantsCount: number;
  readonly skippedFutureTimestampVariantsCount: number;
  readonly skippedUnknownStockCount: number;
  readonly skippedUnknownStockSourceCount: number;
  readonly skippedCaseCollisionVariantsCount: number;
  readonly skippedMultiPoolConflictsCount: number;
  readonly multiPoolConflicts: ReadonlyArray<MultiPoolConflictCandidate>;
  readonly unmatchedMasterSkusCount: number;
  readonly unmatchedMasterSkusSample: ReadonlyArray<{ readonly sku: string; readonly stock: number }>;
  readonly updates: ReadonlyArray<MarketplaceStockUpdateCandidate>;
  readonly creates: ReadonlyArray<MarketplaceStockCreateCandidate>;
  readonly previewToken: string;
}

export interface RecipeActivationFailure {
  readonly channel: string;
  readonly shopId: string;
  readonly code: string;
  readonly message: string;
}

export interface ApplyMarketplaceStockSyncParams {
  readonly confirmed: boolean;
  readonly previewToken: string;
  readonly createMissingSkus?: boolean;
  readonly freshWindowMs?: number;
  readonly maxObservationAgeMs?: number;
  readonly nowMs?: number;
  readonly operatorId: string;
  readonly batchId?: string;
  readonly skuMappingService?: SkuMappingService;
}

export interface ApplyMarketplaceStockSyncResult {
  readonly batchId: string;
  readonly updatedCount: number;
  readonly createdCount: number;
  readonly replayedCount: number;
  readonly recipesActivatedCount: number;
  readonly partialFailure: boolean;
  readonly partialStatus: 'COMPLETE' | 'COMMITTED_RECIPE_ACTIVATION_PARTIAL_FAILURE';
  readonly recipeActivationFailures: ReadonlyArray<RecipeActivationFailure>;
  readonly unchangedCount: number;
  readonly skippedComboVariantsCount: number;
  readonly skippedCaseCollisionVariantsCount: number;
  readonly skippedMultiPoolConflictsCount: number;
  readonly unmatchedMasterSkusCount: number;
  readonly totalPhysicalBefore: number;
  readonly totalPhysicalAfter: number;
  readonly noChanges: boolean;
}

interface InventoryMasterRow {
  readonly sku: string;
  readonly product_name: string;
  readonly stock_quantity: number;
  readonly reserved_quantity: number;
  readonly cost_price: number;
  readonly selling_price: number;
  readonly updated_at: number;
}

interface JoinedCatalogRow {
  readonly channel: string;
  readonly shop_id: string;
  readonly item_id: string;
  readonly variant_id: string;
  readonly content_json: string;
  readonly changed_at: number;
  readonly last_seen_revision: number | null;
  readonly recipe_version_id: string | null;
  readonly comp_master_sku: string | null;
  readonly comp_qty: number | null;
}

interface ParsedObservation {
  readonly channel: string;
  readonly shopId: string;
  readonly poolId: string | null;
  readonly poolName: string | null;
  readonly itemId: string;
  readonly variantId: string;
  readonly externalSku: string;
  readonly title: string;
  readonly variantName: string | null;
  readonly stockQuantity: number;
  readonly stockSource: MarketplaceStockSource;
  readonly stockSemantic: 'NET_AVAILABLE' | 'GROSS_REPORTED';
  readonly stockField?: string;
  readonly price: number | null;
  readonly observedAt: number;
  readonly changedAt: number;
  readonly lastSeenRevision: number | null;
  readonly matchedVia: 'ACTIVE_RECIPE' | 'EXACT_SKU' | 'CASE_INSENSITIVE_SKU' | 'NEW_SKU';
}

function isStaleStatus(status: unknown): boolean {
  if (typeof status !== 'string') return false;
  return STALE_MARKETPLACE_STATUSES.has(status.trim().toUpperCase());
}

function computePreviewToken(payload: {
  readonly createMissingSkus: boolean;
  readonly updates: ReadonlyArray<MarketplaceStockUpdateCandidate>;
  readonly creates: ReadonlyArray<MarketplaceStockCreateCandidate>;
}): string {
  const canonical = {
    createMissingSkus: payload.createMissingSkus,
    updates: [...payload.updates]
      .sort((a, b) => (a.sku < b.sku ? -1 : a.sku > b.sku ? 1 : 0))
      .map((u) => [u.sku, u.currentStock, u.targetStock, u.expectedUpdatedAt]),
    creates: [...payload.creates]
      .sort((a, b) => (a.sku < b.sku ? -1 : a.sku > b.sku ? 1 : 0))
      .map((c) => [c.sku, c.targetStock]),
  };
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

function consolidateFreshObservations(
  observations: ReadonlyArray<ParsedObservation>,
  freshWindowMs: number,
  reservedQuantity = 0
): {
  readonly targetStock: number;
  readonly observedMin: number;
  readonly observedMax: number;
  readonly hasCrossShopDivergence: boolean;
  readonly observationBasis: ObservationBasis;
  readonly stockSources: ReadonlyArray<MarketplaceStockSource>;
  readonly freshSources: ReadonlyArray<ParsedObservation>;
} {
  const sorted = [...observations].sort(
    (a, b) => b.observedAt - a.observedAt || b.changedAt - a.changedAt
  );
  const maxObservedAt = sorted[0].observedAt;
  const freshSources = sorted.filter((o) => maxObservedAt - o.observedAt <= freshWindowMs);
  const computeImpliedPhysical = (o: ParsedObservation): number =>
    o.stockSemantic === 'NET_AVAILABLE'
      ? o.stockQuantity + reservedQuantity
      : Math.max(o.stockQuantity, reservedQuantity);

  let minPhysical = computeImpliedPhysical(freshSources[0]);
  let minStock = freshSources[0].stockQuantity;
  let maxStock = freshSources[0].stockQuantity;
  let hasNetAvailable = false;
  let hasGrossReported = false;
  const sourceSet = new Set<MarketplaceStockSource>();
  for (const s of freshSources) {
    const impliedPhysical = computeImpliedPhysical(s);
    if (impliedPhysical < minPhysical) minPhysical = impliedPhysical;
    if (s.stockQuantity < minStock) minStock = s.stockQuantity;
    if (s.stockQuantity > maxStock) maxStock = s.stockQuantity;
    if (s.stockSemantic === 'NET_AVAILABLE') hasNetAvailable = true;
    else hasGrossReported = true;
    sourceSet.add(s.stockSource);
  }
  const observationBasis: ObservationBasis =
    hasNetAvailable && hasGrossReported
      ? 'MARKETPLACE_MIXED_OBSERVATION'
      : hasNetAvailable
        ? 'MARKETPLACE_AVAILABLE_OBSERVATION'
        : 'MARKETPLACE_REPORTED_OBSERVATION';
  return {
    targetStock: minPhysical,
    observedMin: minStock,
    observedMax: maxStock,
    hasCrossShopDivergence: minStock !== maxStock,
    observationBasis,
    stockSources: Array.from(sourceSet).sort(),
    freshSources,
  };
}

function groupObservationsByPool(observations: ReadonlyArray<ParsedObservation>): Map<string, ParsedObservation[]> {
  const byPool = new Map<string, ParsedObservation[]>();
  for (const obs of observations) {
    const poolKey = obs.poolId ?? '__SHARED_UNALLOCATED__';
    const arr = byPool.get(poolKey) ?? [];
    arr.push(obs);
    byPool.set(poolKey, arr);
  }
  return byPool;
}

function toSourceRef(obs: ParsedObservation): MarketplaceStockSourceRef {
  return {
    channel: obs.channel,
    shopId: obs.shopId,
    poolId: obs.poolId,
    poolName: obs.poolName,
    itemId: obs.itemId,
    variantId: obs.variantId,
    externalSku: obs.externalSku,
    stockQuantity: obs.stockQuantity,
    stockSource: obs.stockSource,
    stockSemantic: obs.stockSemantic,
    ...(obs.stockField ? { stockField: obs.stockField } : {}),
    price: obs.price,
    observedAt: obs.observedAt,
    changedAt: obs.changedAt,
    lastSeenRevision: obs.lastSeenRevision,
    matchedVia: obs.matchedVia,
  };
}

export class MarketplaceStockSyncService {
  private readonly ledgerService: InventoryLedgerService;
  private readonly skuMappingService: SkuMappingService;

  constructor(deps?: {
    readonly ledgerService?: InventoryLedgerService;
    readonly skuMappingService?: SkuMappingService;
  }) {
    this.skuMappingService = deps?.skuMappingService ?? new SkuMappingService();
    this.ledgerService = deps?.ledgerService ?? new InventoryLedgerService(this.skuMappingService);
  }

  /** Safe read of inventory_pool_runtime.enabled (returns false when migration 0016 is absent in minimal fixtures). */
  async isPoolRuntimeEnabledSafe(db: D1Database): Promise<boolean> {
    try {
      const row = await db
        .prepare('SELECT enabled FROM inventory_pool_runtime WHERE singleton = 1 LIMIT 1;')
        .first<{ enabled?: number }>();
      return Number(row?.enabled ?? 0) === 1;
    } catch (err) {
      if (isMissingTableError(err)) return false;
      throw err;
    }
  }

  /** Fail-closed guard: once OmiHub Pool Runtime is authoritative outbound, disallow pulling stock back from marketplaces. */
  async assertMarketplacePullAllowed(db: D1Database): Promise<void> {
    const enabled = await this.isPoolRuntimeEnabledSafe(db);
    if (enabled) {
      throw new InventoryLedgerError(
        'POOL_RUNTIME_ACTIVE',
        409,
        'Kho OmiHub đang bật làm nguồn chuẩn đẩy tồn lên sàn; không thể kéo tồn ngược từ Sàn.'
      );
    }
  }

  private async loadShopPoolAssignmentsSafe(
    db: D1Database
  ): Promise<Map<string, { readonly poolId: string | null; readonly poolName: string | null }>> {
    const map = new Map<string, { readonly poolId: string | null; readonly poolName: string | null }>();
    try {
      const rows = (
        await db
          .prepare(
            `SELECT a.channel, a.shop_id, a.pool_id, p.name AS pool_name
             FROM inventory_shop_pool_drafts a
             LEFT JOIN inventory_pools p ON p.id = a.pool_id AND p.archived_at IS NULL`
          )
          .all<{ channel: string; shop_id: string; pool_id: string | null; pool_name: string | null }>()
      ).results ?? [];
      for (const r of rows) {
        if (!r?.channel || !r?.shop_id) continue;
        const activePoolId = r.pool_id && r.pool_name ? String(r.pool_id) : null;
        map.set(`${r.channel}\u0000${r.shop_id}`, {
          poolId: activePoolId,
          poolName: activePoolId ? String(r.pool_name) : null,
        });
      }
    } catch (err) {
      if (!isMissingTableError(err) && !/no such column:\s*archived_at/i.test(String(err))) {
        throw err;
      }
    }
    return map;
  }

  /** Build deterministic, read-only reconciliation preview of marketplace 1:1 observations vs physical `inventory`. */
  async previewMarketplaceStockSync(
    db: D1Database,
    options: {
      readonly createMissingSkus?: boolean;
      readonly freshWindowMs?: number;
      readonly maxObservationAgeMs?: number;
      readonly nowMs?: number;
    } = {}
  ): Promise<MarketplaceStockPreviewResult> {
    await this.assertMarketplacePullAllowed(db);

    const loadedPolicy = await loadInventoryDefaultsPolicy(db);
    const policy = loadedPolicy.policy;
    const nowMs =
      typeof options.nowMs === 'number' && Number.isFinite(options.nowMs) ? Math.trunc(options.nowMs) : Date.now();
    const createMissingSkus = options.createMissingSkus !== false;

    let maxObservationAgeMs = policy.maxObservationAgeMs;
    if (options.maxObservationAgeMs !== undefined) {
      if (
        typeof options.maxObservationAgeMs !== 'number' ||
        !Number.isSafeInteger(options.maxObservationAgeMs) ||
        options.maxObservationAgeMs < 1 ||
        options.maxObservationAgeMs > policy.maxObservationAgeMs
      ) {
        throw new InventoryLedgerError(
          'INVALID_FRESHNESS_OVERRIDE',
          400,
          `maxObservationAgeMs must be an integer between 1 and policy upper bound (${policy.maxObservationAgeMs}).`
        );
      }
      maxObservationAgeMs = options.maxObservationAgeMs;
    }

    const freshUpperBound = Math.min(policy.freshWindowMs, maxObservationAgeMs);
    let freshWindowMs = freshUpperBound;
    if (options.freshWindowMs !== undefined) {
      if (
        typeof options.freshWindowMs !== 'number' ||
        !Number.isSafeInteger(options.freshWindowMs) ||
        options.freshWindowMs < 0 ||
        options.freshWindowMs > freshUpperBound
      ) {
        throw new InventoryLedgerError(
          'INVALID_FRESHNESS_OVERRIDE',
          400,
          `freshWindowMs must be an integer between 0 and policy upper bound (${freshUpperBound}).`
        );
      }
      freshWindowMs = options.freshWindowMs;
    }

    const invRows =
      (
        await db
          .prepare(
            'SELECT sku, product_name, stock_quantity, reserved_quantity, cost_price, selling_price, updated_at FROM inventory;'
          )
          .all<InventoryMasterRow>()
      ).results ?? [];

    const exactMap = new Map<string, InventoryMasterRow>();
    const lowerGroups = new Map<string, InventoryMasterRow[]>();
    for (const row of invRows) {
      const sku = String(row.sku || '').trim();
      if (!sku) continue;
      const normalizedRow: InventoryMasterRow = {
        sku,
        product_name: String(row.product_name || ''),
        stock_quantity: Number(row.stock_quantity || 0),
        reserved_quantity: Number(row.reserved_quantity || 0),
        cost_price: Number(row.cost_price || 0),
        selling_price: Number(row.selling_price || 0),
        updated_at: Number(row.updated_at || 0),
      };
      exactMap.set(sku, normalizedRow);
      const lower = sku.toLowerCase();
      const arr = lowerGroups.get(lower) ?? [];
      arr.push(normalizedRow);
      lowerGroups.set(lower, arr);
    }

    const [scanWindows, shopPools, verifiedZeroSkus] = await Promise.all([
      this.skuMappingService.getLatestCompletedCatalogScanWindows(db),
      this.loadShopPoolAssignmentsSafe(db),
      loadVerifiedZeroCostSkus(db),
    ]);

    let catalogRows: JoinedCatalogRow[] = [];
    try {
      catalogRows =
        (
          await db
            .prepare(`
              SELECT c.channel, c.shop_id, c.item_id, c.variant_id, c.content_json,
                     c.changed_at, c.last_seen_revision,
                     a.recipe_version_id, rc.master_sku AS comp_master_sku, rc.quantity AS comp_qty
              FROM inventory_catalog_variants c
              INNER JOIN shops s
                ON s.channel = c.channel AND s.shop_id = c.shop_id
              LEFT JOIN inventory_active_recipe_versions a
                ON a.channel = c.channel AND a.shop_id = c.shop_id AND a.item_id = c.item_id AND a.variant_id = c.variant_id
              LEFT JOIN inventory_variant_recipe_components rc
                ON rc.recipe_version_id = a.recipe_version_id
              WHERE c.retired_at IS NULL
                AND COALESCE(s.auth_status, 'ACTIVE') = 'ACTIVE'
                AND LOWER(COALESCE(s.environment, 'live')) <> 'test'
            `)
            .all<JoinedCatalogRow>()
        ).results ?? [];
    } catch (err) {
      if (!isMissingTableError(err)) throw err;
      catalogRows = [];
    }

    const variantsByKey = new Map<
      string,
      {
        channel: string;
        shopId: string;
        itemId: string;
        variantId: string;
        contentJson: string;
        changedAt: number;
        lastSeenRevision: number | null;
        recipeVersionId: string | null;
        components: Array<{ masterSku: string; quantity: number }>;
      }
    >();

    for (const r of catalogRows) {
      const key = `${r.channel}\u0000${r.shop_id}\u0000${r.item_id}\u0000${r.variant_id}`;
      let entry = variantsByKey.get(key);
      if (!entry) {
        entry = {
          channel: String(r.channel),
          shopId: String(r.shop_id),
          itemId: String(r.item_id),
          variantId: String(r.variant_id),
          contentJson: r.content_json,
          changedAt: Number(r.changed_at || 0),
          lastSeenRevision:
            r.last_seen_revision !== null && r.last_seen_revision !== undefined
              ? Number(r.last_seen_revision)
              : null,
          recipeVersionId: r.recipe_version_id ? String(r.recipe_version_id) : null,
          components: [],
        };
        variantsByKey.set(key, entry);
      }
      if (r.comp_master_sku !== null && r.comp_qty !== null) {
        entry.components.push({
          masterSku: String(r.comp_master_sku).trim(),
          quantity: Number(r.comp_qty),
        });
      }
    }

    let skippedComboVariantsCount = 0;
    let skippedStaleVariantsCount = 0;
    let skippedIncompleteSnapshotVariantsCount = 0;
    let skippedStaleSnapshotVariantsCount = 0;
    let skippedFutureTimestampVariantsCount = 0;
    let skippedUnknownStockCount = 0;
    let skippedUnknownStockSourceCount = 0;
    let skippedCaseCollisionVariantsCount = 0;

    const existingObservations = new Map<string, ParsedObservation[]>();
    const createObservationsByLower = new Map<string, ParsedObservation[]>();

    for (const v of variantsByKey.values()) {
      let parsed: any = null;
      try {
        parsed = JSON.parse(v.contentJson);
      } catch {
        continue;
      }
      if (!parsed || typeof parsed !== 'object') continue;

      if (isStaleStatus(parsed.status)) {
        skippedStaleVariantsCount++;
        continue;
      }

      const rawStockSource = typeof parsed.stockSource === 'string' ? parsed.stockSource.trim() : '';
      if (!VALID_MARKETPLACE_STOCK_SOURCES.has(rawStockSource as MarketplaceStockSource)) {
        skippedUnknownStockSourceCount++;
        continue;
      }
      const stockSource = rawStockSource as MarketplaceStockSource;
      const stockSemantic = resolveMarketplaceStockSemantic(stockSource, parsed.stockSemantic);
      const stockField = typeof parsed.stockField === 'string' && parsed.stockField.trim() ? parsed.stockField.trim() : undefined;

      const stockQty = parsed.stockQuantity;
      if (typeof stockQty !== 'number' || !Number.isInteger(stockQty) || stockQty < 0) {
        skippedUnknownStockCount++;
        continue;
      }

      const shopKey = `${v.channel}\u0000${v.shopId}`;
      const scanWin: CatalogScanWindow | undefined = scanWindows.get(shopKey);
      if (
        !scanWin ||
        !scanWin.completed ||
        scanWin.revision <= 0 ||
        scanWin.scanStartRevision === null ||
        scanWin.updatedAt === null
      ) {
        skippedIncompleteSnapshotVariantsCount++;
        continue;
      }
      if (v.lastSeenRevision === null || v.lastSeenRevision < scanWin.scanStartRevision) {
        skippedStaleVariantsCount++;
        continue;
      }
      const observedAt = scanWin.updatedAt;
      if (!Number.isFinite(observedAt) || observedAt <= 0 || observedAt > nowMs + MAX_FUTURE_CLOCK_SKEW_MS) {
        skippedStaleSnapshotVariantsCount++;
        skippedFutureTimestampVariantsCount++;
        continue;
      }
      if (nowMs - observedAt > maxObservationAgeMs) {
        skippedStaleSnapshotVariantsCount++;
        continue;
      }

      const poolAssignment = shopPools.get(shopKey);
      const poolId = poolAssignment?.poolId ?? null;
      const poolName = poolAssignment?.poolName ?? null;
      const rawPrice = parsed.price === null || parsed.price === undefined ? NaN : Number(parsed.price);
      const price = Number.isFinite(rawPrice) && rawPrice > 0 ? Math.round(rawPrice) : null;
      const extSku = typeof parsed.externalSku === 'string' ? parsed.externalSku.trim() : '';
      const title = typeof parsed.title === 'string' ? parsed.title.trim() : '';
      const variantName =
        typeof parsed.variantName === 'string' && parsed.variantName.trim() ? parsed.variantName.trim() : null;

      const makeObs = (
        resolvedSku: string,
        matchedVia: ParsedObservation['matchedVia']
      ): ParsedObservation => ({
        channel: v.channel,
        shopId: v.shopId,
        poolId,
        poolName,
        itemId: v.itemId,
        variantId: v.variantId,
        externalSku: resolvedSku,
        title,
        variantName,
        stockQuantity: stockQty,
        stockSource,
        stockSemantic,
        ...(stockField ? { stockField } : {}),
        price,
        observedAt,
        changedAt: v.changedAt,
        lastSeenRevision: v.lastSeenRevision,
        matchedVia,
      });

      if (v.recipeVersionId) {
        if (v.components.length !== 1 || v.components[0].quantity !== 1) {
          skippedComboVariantsCount++;
          continue;
        }
        const targetSku = v.components[0].masterSku;
        if (!exactMap.has(targetSku)) continue;
        const arr = existingObservations.get(targetSku) ?? [];
        arr.push(makeObs(extSku || targetSku, 'ACTIVE_RECIPE'));
        existingObservations.set(targetSku, arr);
        continue;
      }

      if (parsed.manualUnlinkAt != null) continue;
      if (!extSku) continue;

      const exactTarget = exactMap.get(extSku);
      if (exactTarget) {
        const arr = existingObservations.get(exactTarget.sku) ?? [];
        arr.push(makeObs(extSku, 'EXACT_SKU'));
        existingObservations.set(exactTarget.sku, arr);
        continue;
      }

      const ciGroup = lowerGroups.get(extSku.toLowerCase());
      if (ciGroup && ciGroup.length >= 2) {
        skippedCaseCollisionVariantsCount++;
        continue;
      }
      if (ciGroup && ciGroup.length === 1) {
        const masterRow = ciGroup[0];
        const arr = existingObservations.get(masterRow.sku) ?? [];
        arr.push(makeObs(extSku, 'CASE_INSENSITIVE_SKU'));
        existingObservations.set(masterRow.sku, arr);
        continue;
      }

      if (createMissingSkus) {
        const lowerKey = extSku.toLowerCase();
        const arr = createObservationsByLower.get(lowerKey) ?? [];
        arr.push(makeObs(extSku, 'NEW_SKU'));
        createObservationsByLower.set(lowerKey, arr);
      }
    }

    const updates: MarketplaceStockUpdateCandidate[] = [];
    const unmatchedMasterSkus: Array<{ sku: string; stock: number }> = [];
    const multiPoolConflicts: MultiPoolConflictCandidate[] = [];
    let unchangedCount = 0;
    let totalPhysicalBefore = 0;
    let totalPhysicalAfter = 0;

    const toPoolConflict = (sku: string, byPool: Map<string, ParsedObservation[]>): MultiPoolConflictCandidate => ({
      sku,
      pools: Array.from(byPool.values()).map((poolObs) => {
        const cons = consolidateFreshObservations(poolObs, freshWindowMs);
        return {
          poolId: poolObs[0].poolId,
          poolName: poolObs[0].poolName,
          minStock: cons.observedMin,
          maxStock: cons.observedMax,
          sources: cons.freshSources.map(toSourceRef),
        };
      }),
    });

    for (const row of exactMap.values()) {
      totalPhysicalBefore += row.stock_quantity;
      const obs = existingObservations.get(row.sku);
      if (!obs || obs.length === 0) {
        unmatchedMasterSkus.push({ sku: row.sku, stock: row.stock_quantity });
        totalPhysicalAfter += row.stock_quantity;
        continue;
      }
      const byPool = groupObservationsByPool(obs);
      if (byPool.size >= 2) {
        multiPoolConflicts.push(toPoolConflict(row.sku, byPool));
        totalPhysicalAfter += row.stock_quantity;
        continue;
      }
      const singlePoolObs = Array.from(byPool.values())[0];
      const {
        targetStock,
        observedMin,
        observedMax,
        hasCrossShopDivergence,
        observationBasis,
        stockSources,
        freshSources,
      } = consolidateFreshObservations(singlePoolObs, freshWindowMs, row.reserved_quantity);
      const targetAvailable = Math.max(0, targetStock - row.reserved_quantity);
      totalPhysicalAfter += targetStock;
      if (targetStock === row.stock_quantity) {
        unchangedCount++;
        continue;
      }
      const latestObs = freshSources[0];
      const displayName =
        row.product_name && row.product_name.trim()
          ? row.product_name
          : latestObs.variantName
            ? `${latestObs.title} (${latestObs.variantName})`
            : latestObs.title || row.sku;
      updates.push({
        sku: row.sku,
        productName: displayName,
        poolId: latestObs.poolId,
        currentStock: row.stock_quantity,
        reservedQuantity: row.reserved_quantity,
        currentAvailable: row.stock_quantity - row.reserved_quantity,
        observedAvailable: observedMin,
        targetAvailable,
        targetStock,
        targetPhysical: targetStock,
        delta: targetStock - row.stock_quantity,
        expectedUpdatedAt: row.updated_at,
        costPrice: row.cost_price,
        costStatus: resolveSkuCostStatus(row.cost_price, row.sku, verifiedZeroSkus),
        observedMin,
        observedMax,
        observationBasis,
        stockSources,
        hasCrossShopDivergence,
        sources: freshSources.map(toSourceRef),
      });
    }

    const creates: MarketplaceStockCreateCandidate[] = [];
    if (createMissingSkus) {
      for (const obsList of createObservationsByLower.values()) {
        const byPool = groupObservationsByPool(obsList);
        if (byPool.size >= 2) {
          multiPoolConflicts.push(toPoolConflict(obsList[0].externalSku, byPool));
          continue;
        }
        const singlePoolObs = Array.from(byPool.values())[0];
        const {
          targetStock,
          observedMin,
          observedMax,
          hasCrossShopDivergence,
          observationBasis,
          stockSources,
          freshSources,
        } = consolidateFreshObservations(singlePoolObs, freshWindowMs, 0);
        const canonical = freshSources[0];
        const productName = canonical.variantName
          ? `${canonical.title} (${canonical.variantName})`.slice(0, 200)
          : (canonical.title || canonical.externalSku).slice(0, 200);
        const sellingPrice = canonical.price;
        totalPhysicalAfter += targetStock;
        creates.push({
          sku: canonical.externalSku,
          productName,
          poolId: canonical.poolId,
          targetStock,
          costPrice: null,
          costStatus: 'UNKNOWN',
          sellingPrice,
          sellingPriceStatus: sellingPrice !== null ? 'MARKETPLACE_OBSERVED' : 'UNKNOWN',
          weightG: null,
          shelfLocation: policy.marketplaceUnassignedShelfLocation,
          observedMin,
          observedMax,
          observationBasis,
          stockSources,
          hasCrossShopDivergence,
          sources: freshSources.map(toSourceRef),
        });
      }
    }

    updates.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta) || (a.sku < b.sku ? -1 : 1));
    creates.sort((a, b) => b.targetStock - a.targetStock || (a.sku < b.sku ? -1 : 1));
    unmatchedMasterSkus.sort((a, b) => b.stock - a.stock || (a.sku < b.sku ? -1 : 1));
    multiPoolConflicts.sort((a, b) => (a.sku < b.sku ? -1 : a.sku > b.sku ? 1 : 0));

    const previewToken = computePreviewToken({ createMissingSkus, updates, creates });

    return {
      poolRuntimeEnabled: false,
      createMissingSkus,
      freshWindowMs,
      maxObservationAgeMs,
      defaultsPolicy: policy,
      defaultsPolicyProvenance: loadedPolicy.provenance,
      defaultsPolicyInvalid: loadedPolicy.policyInvalid,
      defaultsPolicyWarning: loadedPolicy.configWarning,
      totalMasterSkusBefore: exactMap.size,
      totalPhysicalBefore,
      totalPhysicalAfter,
      updatedCount: updates.length,
      createdCount: creates.length,
      unchangedCount,
      skippedComboVariantsCount,
      skippedStaleVariantsCount,
      skippedIncompleteSnapshotVariantsCount,
      skippedStaleSnapshotVariantsCount,
      skippedFutureTimestampVariantsCount,
      skippedUnknownStockCount,
      skippedUnknownStockSourceCount,
      skippedCaseCollisionVariantsCount,
      skippedMultiPoolConflictsCount: multiPoolConflicts.length,
      multiPoolConflicts,
      unmatchedMasterSkusCount: unmatchedMasterSkus.length,
      unmatchedMasterSkusSample: unmatchedMasterSkus.slice(0, 20),
      updates,
      creates,
      previewToken,
    };
  }

  /**
   * Applies a confirmed preview via canonical `InventoryLedgerService.applyMarketplaceReconciliationBatch`.
   * Zero direct SQL writes to `inventory` or `stock_movements_ledger` occur outside `InventoryLedgerService`.
   */
  async applyMarketplaceStockSync(
    db: D1Database,
    params: ApplyMarketplaceStockSyncParams
  ): Promise<ApplyMarketplaceStockSyncResult> {
    if (params?.confirmed !== true) {
      throw new InventoryLedgerError(
        'CONFIRMATION_REQUIRED',
        400,
        'Đồng bộ tồn kho từ Sàn yêu cầu xác nhận rõ ràng (confirmed: true).'
      );
    }
    const token = typeof params.previewToken === 'string' ? params.previewToken.trim() : '';
    if (!token) {
      throw new InventoryLedgerError('PREVIEW_TOKEN_REQUIRED', 400, 'Cần có previewToken hợp lệ trước khi áp dụng.');
    }

    const createMissingSkus = params.createMissingSkus !== false;
    const preview = await this.previewMarketplaceStockSync(db, {
      createMissingSkus,
      freshWindowMs: params.freshWindowMs,
      maxObservationAgeMs: params.maxObservationAgeMs,
      nowMs: params.nowMs,
    });

    if (preview.defaultsPolicyInvalid) {
      throw new InventoryLedgerError(
        'INVALID_INVENTORY_POLICY',
        409,
        preview.defaultsPolicyWarning || 'Cấu hình inventory_defaults_policy_json không hợp lệ; từ chối ghi tồn kho.'
      );
    }

    if (preview.previewToken !== token) {
      throw new InventoryLedgerError(
        'PREVIEW_STALE',
        409,
        'Dữ liệu tồn kho trên Sàn vừa thay đổi; vui lòng tải lại bản xem trước trước khi áp dụng.'
      );
    }

    const batchId =
      typeof params.batchId === 'string' && params.batchId.trim()
        ? params.batchId.trim()
        : `mkt_sync_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`;
    if (!BATCH_ID_RE.test(batchId)) {
      throw new InventoryLedgerError('INVALID_BATCH_ID', 400, 'batchId phải có 1..96 ký tự hợp lệ.');
    }

    if (preview.updates.length === 0 && preview.creates.length === 0) {
      return {
        batchId,
        updatedCount: 0,
        createdCount: 0,
        replayedCount: 0,
        recipesActivatedCount: 0,
        partialFailure: false,
        partialStatus: 'COMPLETE',
        recipeActivationFailures: [],
        unchangedCount: preview.unchangedCount,
        skippedComboVariantsCount: preview.skippedComboVariantsCount,
        skippedCaseCollisionVariantsCount: preview.skippedCaseCollisionVariantsCount,
        skippedMultiPoolConflictsCount: preview.skippedMultiPoolConflictsCount,
        unmatchedMasterSkusCount: preview.unmatchedMasterSkusCount,
        totalPhysicalBefore: preview.totalPhysicalBefore,
        totalPhysicalAfter: preview.totalPhysicalAfter,
        noChanges: true,
      };
    }

    const operatorId = (params.operatorId || 'system').trim() || 'system';
    const writeRes = await this.ledgerService.applyMarketplaceReconciliationBatch(db, {
      batchId,
      operatorId,
      policy: preview.defaultsPolicy,
      updates: preview.updates.map((u) => ({
        sku: u.sku,
        currentStock: u.currentStock,
        reservedQuantity: u.reservedQuantity,
        targetStock: u.targetStock,
        delta: u.delta,
        expectedUpdatedAt: u.expectedUpdatedAt,
      })),
      creates: preview.creates.map((c) => ({
        sku: c.sku,
        productName: c.productName,
        targetStock: c.targetStock,
        sellingPrice: c.sellingPrice,
      })),
    });

    let recipesActivatedCount = 0;
    const recipeActivationFailures: RecipeActivationFailure[] = [];
    const mappingSvc = params.skuMappingService ?? this.skuMappingService;
    if (preview.creates.length > 0) {
      const affectedShops = new Map<string, { channel: string; shopId: string }>();
      for (const c of preview.creates) {
        for (const s of c.sources) {
          affectedShops.set(`${s.channel}\u0000${s.shopId}`, { channel: s.channel, shopId: s.shopId });
        }
      }
      for (const shop of affectedShops.values()) {
        try {
          const res = await mappingSvc.autoActivateExactCatalogMappings(db, shop, operatorId);
          recipesActivatedCount += Number(res?.activatedCount || 0);
        } catch (err) {
          recipeActivationFailures.push({
            channel: shop.channel,
            shopId: shop.shopId,
            code: typeof (err as any)?.code === 'string' ? (err as any).code : 'RECIPE_ACTIVATION_FAILED',
            message: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }

    return {
      batchId,
      updatedCount: writeRes.updatedAppliedCount,
      createdCount: writeRes.createdAppliedCount,
      replayedCount: writeRes.replayedCount,
      recipesActivatedCount,
      partialFailure: recipeActivationFailures.length > 0,
      partialStatus:
        recipeActivationFailures.length > 0 ? 'COMMITTED_RECIPE_ACTIVATION_PARTIAL_FAILURE' : 'COMPLETE',
      recipeActivationFailures,
      unchangedCount: preview.unchangedCount,
      skippedComboVariantsCount: preview.skippedComboVariantsCount,
      skippedCaseCollisionVariantsCount: preview.skippedCaseCollisionVariantsCount,
      skippedMultiPoolConflictsCount: preview.skippedMultiPoolConflictsCount,
      unmatchedMasterSkusCount: preview.unmatchedMasterSkusCount,
      totalPhysicalBefore: preview.totalPhysicalBefore,
      totalPhysicalAfter: preview.totalPhysicalAfter,
      noChanges: false,
    };
  }
}
