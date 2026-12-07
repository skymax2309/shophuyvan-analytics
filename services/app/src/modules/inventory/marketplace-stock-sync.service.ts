/**
 * Marketplace Catalog -> Core Physical Stock Baseline Sync Service (Rule 21.9 & Rule 28)
 *
 * Syncs authoritative 1:1 marketplace stock quantities stored in `inventory_catalog_variants`
 * (from Shopee/Lazada Open API & TikTok Seller Center Bridge) into OmiHub Core `inventory` +
 * `stock_movements_ledger` when `inventory_pool_runtime.enabled = 0`.
 *
 * Invariants:
 * 1. NEVER sums stock across multiple shops selling the same Master SKU; consolidates within the
 *    freshest sync window using conservative `MIN(stockQuantity)`.
 * 2. NEVER overwrites physical Master SKU stock from combo/multi-component/ratio>1 variants.
 * 3. Fail-closed `409 POOL_RUNTIME_ACTIVE` once OmiHub Pool Runtime is activated to push stock out.
 * 4. Fails closed on case-colliding unmapped SKUs and stale/retired marketplace statuses.
 * 5. Preserves existing `cost_price`, `reserved_quantity`, `shelf_location`, and OmiHub-only SKUs,
 *    recording `BULK_ADJUST` ledger rows compatible with `rollbackBulkAdjust`.
 */

import { createHash } from 'node:crypto';
import { InventoryLedgerError, isMissingTableError } from './inventory-ledger.service.ts';
import { bumpInventoryReadRevision, type SkuMappingService } from './sku-mapping.service.ts';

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

const DEFAULT_FRESH_WINDOW_MS = 60 * 60 * 1000; // 1 hour fresh sync window
const MAX_D1_CHUNK_SKUS = 20;

export interface MarketplaceStockSourceRef {
  readonly channel: string;
  readonly shopId: string;
  readonly itemId: string;
  readonly variantId: string;
  readonly externalSku: string;
  readonly stockQuantity: number;
  readonly price: number | null;
  readonly changedAt: number;
  readonly matchedVia: 'ACTIVE_RECIPE' | 'EXACT_SKU' | 'CASE_INSENSITIVE_SKU' | 'NEW_SKU';
}

export interface MarketplaceStockUpdateCandidate {
  readonly sku: string;
  readonly productName: string;
  readonly currentStock: number;
  readonly targetStock: number;
  readonly delta: number;
  readonly costPrice: number;
  readonly reservedQuantity: number;
  readonly hasCrossShopDivergence: boolean;
  readonly sources: ReadonlyArray<MarketplaceStockSourceRef>;
}

export interface MarketplaceStockCreateCandidate {
  readonly sku: string;
  readonly productName: string;
  readonly targetStock: number;
  readonly sellingPrice: number;
  readonly hasCrossShopDivergence: boolean;
  readonly sources: ReadonlyArray<MarketplaceStockSourceRef>;
}

export interface MarketplaceStockPreviewResult {
  readonly poolRuntimeEnabled: boolean;
  readonly createMissingSkus: boolean;
  readonly freshWindowMs: number;
  readonly totalMasterSkusBefore: number;
  readonly totalPhysicalBefore: number;
  readonly totalPhysicalAfter: number;
  readonly updatedCount: number;
  readonly createdCount: number;
  readonly unchangedCount: number;
  readonly skippedComboVariantsCount: number;
  readonly skippedStaleVariantsCount: number;
  readonly skippedCaseCollisionVariantsCount: number;
  readonly unmappedMasterSkusCount: number;
  readonly unmatchedMasterSkusSample: ReadonlyArray<{ readonly sku: string; readonly stock: number }>;
  readonly updates: ReadonlyArray<MarketplaceStockUpdateCandidate>;
  readonly creates: ReadonlyArray<MarketplaceStockCreateCandidate>;
  readonly previewToken: string;
}

export interface ApplyMarketplaceStockSyncParams {
  readonly confirmed: boolean;
  readonly previewToken: string;
  readonly createMissingSkus?: boolean;
  readonly freshWindowMs?: number;
  readonly operatorId: string;
  readonly batchId?: string;
  readonly skuMappingService?: SkuMappingService;
}

export interface ApplyMarketplaceStockSyncResult {
  readonly batchId: string;
  readonly updatedCount: number;
  readonly createdCount: number;
  readonly recipesActivatedCount: number;
  readonly unchangedCount: number;
  readonly skippedComboVariantsCount: number;
  readonly skippedCaseCollisionVariantsCount: number;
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
}

interface JoinedCatalogRow {
  readonly channel: string;
  readonly shop_id: string;
  readonly item_id: string;
  readonly variant_id: string;
  readonly content_json: string;
  readonly changed_at: number;
  readonly recipe_version_id: string | null;
  readonly comp_master_sku: string | null;
  readonly comp_qty: number | null;
}

interface ParsedObservation {
  readonly channel: string;
  readonly shopId: string;
  readonly itemId: string;
  readonly variantId: string;
  readonly externalSku: string;
  readonly title: string;
  readonly variantName: string | null;
  readonly stockQuantity: number;
  readonly price: number | null;
  readonly changedAt: number;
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
      .map((u) => [u.sku, u.currentStock, u.targetStock]),
    creates: [...payload.creates]
      .sort((a, b) => (a.sku < b.sku ? -1 : a.sku > b.sku ? 1 : 0))
      .map((c) => [c.sku, c.targetStock]),
  };
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

function consolidateFreshObservations(
  observations: ReadonlyArray<ParsedObservation>,
  freshWindowMs: number
): {
  readonly targetStock: number;
  readonly hasCrossShopDivergence: boolean;
  readonly freshSources: ReadonlyArray<ParsedObservation>;
} {
  const sorted = [...observations].sort((a, b) => b.changedAt - a.changedAt);
  const maxChangedAt = sorted[0].changedAt;
  const freshSources = sorted.filter((o) => maxChangedAt - o.changedAt <= freshWindowMs);
  let minStock = freshSources[0].stockQuantity;
  let maxStock = freshSources[0].stockQuantity;
  for (const s of freshSources) {
    if (s.stockQuantity < minStock) minStock = s.stockQuantity;
    if (s.stockQuantity > maxStock) maxStock = s.stockQuantity;
  }
  return {
    targetStock: minStock,
    hasCrossShopDivergence: minStock !== maxStock,
    freshSources,
  };
}

function toSourceRef(obs: ParsedObservation): MarketplaceStockSourceRef {
  return {
    channel: obs.channel,
    shopId: obs.shopId,
    itemId: obs.itemId,
    variantId: obs.variantId,
    externalSku: obs.externalSku,
    stockQuantity: obs.stockQuantity,
    price: obs.price,
    changedAt: obs.changedAt,
    matchedVia: obs.matchedVia,
  };
}

export class MarketplaceStockSyncService {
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

  /** Build deterministic, read-only preview of marketplace 1:1 stock changes vs current `inventory`. */
  async previewMarketplaceStockSync(
    db: D1Database,
    options: { readonly createMissingSkus?: boolean; readonly freshWindowMs?: number } = {}
  ): Promise<MarketplaceStockPreviewResult> {
    await this.assertMarketplacePullAllowed(db);

    const createMissingSkus = options.createMissingSkus !== false;
    const rawFreshMs = Number(options.freshWindowMs ?? DEFAULT_FRESH_WINDOW_MS);
    const freshWindowMs = Number.isFinite(rawFreshMs) && rawFreshMs >= 0 ? rawFreshMs : DEFAULT_FRESH_WINDOW_MS;

    const invRows =
      (
        await db
          .prepare(
            'SELECT sku, product_name, stock_quantity, reserved_quantity, cost_price, selling_price FROM inventory;'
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
      };
      exactMap.set(sku, normalizedRow);
      const lower = sku.toLowerCase();
      const arr = lowerGroups.get(lower) ?? [];
      arr.push(normalizedRow);
      lowerGroups.set(lower, arr);
    }

    let catalogRows: JoinedCatalogRow[] = [];
    try {
      catalogRows =
        (
          await db
            .prepare(`
              SELECT c.channel, c.shop_id, c.item_id, c.variant_id, c.content_json, c.changed_at,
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

    // Group joined recipe components per exact marketplace variant
    const variantsByKey = new Map<
      string,
      {
        channel: string;
        shopId: string;
        itemId: string;
        variantId: string;
        contentJson: string;
        changedAt: number;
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

      const stockQty = parsed.stockQuantity;
      if (typeof stockQty !== 'number' || !Number.isInteger(stockQty) || stockQty < 0) {
        continue;
      }

      const rawPrice = Number(parsed.price);
      const price = Number.isFinite(rawPrice) && rawPrice > 0 ? Math.round(rawPrice) : null;
      const extSku = typeof parsed.externalSku === 'string' ? parsed.externalSku.trim() : '';
      const title = typeof parsed.title === 'string' ? parsed.title.trim() : '';
      const variantName = typeof parsed.variantName === 'string' && parsed.variantName.trim() ? parsed.variantName.trim() : null;

      if (v.recipeVersionId) {
        // Active recipe present: ONLY treat strict 1:1 recipes (1 component with quantity 1) as stock source
        if (v.components.length !== 1 || v.components[0].quantity !== 1) {
          skippedComboVariantsCount++;
          continue;
        }
        const targetSku = v.components[0].masterSku;
        if (!exactMap.has(targetSku)) continue;
        const obs: ParsedObservation = {
          channel: v.channel,
          shopId: v.shopId,
          itemId: v.itemId,
          variantId: v.variantId,
          externalSku: extSku || targetSku,
          title,
          variantName,
          stockQuantity: stockQty,
          price,
          changedAt: v.changedAt,
          matchedVia: 'ACTIVE_RECIPE',
        };
        const arr = existingObservations.get(targetSku) ?? [];
        arr.push(obs);
        existingObservations.set(targetSku, arr);
        continue;
      }

      // No active recipe: respect manual unlink and skip auto-matching until re-linked
      if (parsed.manualUnlinkAt != null) continue;
      if (!extSku) continue;

      const exactTarget = exactMap.get(extSku);
      if (exactTarget) {
        const obs: ParsedObservation = {
          channel: v.channel,
          shopId: v.shopId,
          itemId: v.itemId,
          variantId: v.variantId,
          externalSku: extSku,
          title,
          variantName,
          stockQuantity: stockQty,
          price,
          changedAt: v.changedAt,
          matchedVia: 'EXACT_SKU',
        };
        const arr = existingObservations.get(exactTarget.sku) ?? [];
        arr.push(obs);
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
        const obs: ParsedObservation = {
          channel: v.channel,
          shopId: v.shopId,
          itemId: v.itemId,
          variantId: v.variantId,
          externalSku: extSku,
          title,
          variantName,
          stockQuantity: stockQty,
          price,
          changedAt: v.changedAt,
          matchedVia: 'CASE_INSENSITIVE_SKU',
        };
        const arr = existingObservations.get(masterRow.sku) ?? [];
        arr.push(obs);
        existingObservations.set(masterRow.sku, arr);
        continue;
      }

      if (createMissingSkus) {
        const lowerKey = extSku.toLowerCase();
        const obs: ParsedObservation = {
          channel: v.channel,
          shopId: v.shopId,
          itemId: v.itemId,
          variantId: v.variantId,
          externalSku: extSku,
          title,
          variantName,
          stockQuantity: stockQty,
          price,
          changedAt: v.changedAt,
          matchedVia: 'NEW_SKU',
        };
        const arr = createObservationsByLower.get(lowerKey) ?? [];
        arr.push(obs);
        createObservationsByLower.set(lowerKey, arr);
      }
    }

    const updates: MarketplaceStockUpdateCandidate[] = [];
    const unmatchedMasterSkus: Array<{ sku: string; stock: number }> = [];
    let unchangedCount = 0;
    let totalPhysicalBefore = 0;
    let totalPhysicalAfter = 0;

    for (const row of exactMap.values()) {
      totalPhysicalBefore += row.stock_quantity;
      const obs = existingObservations.get(row.sku);
      if (!obs || obs.length === 0) {
        unmatchedMasterSkus.push({ sku: row.sku, stock: row.stock_quantity });
        totalPhysicalAfter += row.stock_quantity;
        continue;
      }
      const { targetStock: rawTargetStock, hasCrossShopDivergence, freshSources } = consolidateFreshObservations(obs, freshWindowMs);
      // Preserve reserved stock invariant (physical stock must never drop below active reservations)
      const targetStock = Math.max(rawTargetStock, row.reserved_quantity);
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
        currentStock: row.stock_quantity,
        targetStock,
        delta: targetStock - row.stock_quantity,
        costPrice: row.cost_price,
        reservedQuantity: row.reserved_quantity,
        hasCrossShopDivergence,
        sources: freshSources.map(toSourceRef),
      });
    }

    const creates: MarketplaceStockCreateCandidate[] = [];
    if (createMissingSkus) {
      for (const obsList of createObservationsByLower.values()) {
        const { targetStock, hasCrossShopDivergence, freshSources } = consolidateFreshObservations(obsList, freshWindowMs);
        const canonical = freshSources[0];
        const productName = canonical.variantName
          ? `${canonical.title} (${canonical.variantName})`.slice(0, 200)
          : (canonical.title || canonical.externalSku).slice(0, 200);
        const sellingPrice = canonical.price ?? 0;
        totalPhysicalAfter += targetStock;
        creates.push({
          sku: canonical.externalSku,
          productName,
          targetStock,
          sellingPrice,
          hasCrossShopDivergence,
          sources: freshSources.map(toSourceRef),
        });
      }
    }

    updates.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta) || (a.sku < b.sku ? -1 : 1));
    creates.sort((a, b) => b.targetStock - a.targetStock || (a.sku < b.sku ? -1 : 1));
    unmatchedMasterSkus.sort((a, b) => b.stock - a.stock || (a.sku < b.sku ? -1 : 1));

    const previewToken = computePreviewToken({ createMissingSkus, updates, creates });

    return {
      poolRuntimeEnabled: false,
      createMissingSkus,
      freshWindowMs,
      totalMasterSkusBefore: exactMap.size,
      totalPhysicalBefore,
      totalPhysicalAfter,
      updatedCount: updates.length,
      createdCount: creates.length,
      unchangedCount,
      skippedComboVariantsCount,
      skippedStaleVariantsCount,
      skippedCaseCollisionVariantsCount,
      unmatchedMasterSkusCount: unmatchedMasterSkus.length,
      unmatchedMasterSkusSample: unmatchedMasterSkus.slice(0, 20),
      updates,
      creates,
      previewToken,
    };
  }

  /** Apply a previewed marketplace stock baseline atomically in bounded batches with rollbackable BULK_ADJUST ledger rows. */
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
    });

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

    if (preview.updates.length === 0 && preview.creates.length === 0) {
      return {
        batchId,
        updatedCount: 0,
        createdCount: 0,
        recipesActivatedCount: 0,
        unchangedCount: preview.unchangedCount,
        skippedComboVariantsCount: preview.skippedComboVariantsCount,
        skippedCaseCollisionVariantsCount: preview.skippedCaseCollisionVariantsCount,
        unmatchedMasterSkusCount: preview.unmatchedMasterSkusCount,
        totalPhysicalBefore: preview.totalPhysicalBefore,
        totalPhysicalAfter: preview.totalPhysicalAfter,
        noChanges: true,
      };
    }

    const runSyncChunkWithConflictGuard = async (stmts: D1PreparedStatement[], appliedBeforeCount: number) => {
      try {
        await db.batch(stmts);
      } catch (err) {
        const msg = String(err instanceof Error ? err.message : err);
        if (/NOT NULL constraint failed:\s*stock_movements_ledger\.sku|UNIQUE constraint failed/i.test(msg)) {
          const partialNote =
            appliedBeforeCount > 0
              ? ` (batchId=${batchId} đã ghi ${appliedBeforeCount} SKU trước đó; vui lòng tải lại xem trước hoặc hoàn tác lô)`
              : '';
          throw new InventoryLedgerError(
            'INVENTORY_CONFLICT',
            409,
            `Dữ liệu tồn kho đã thay đổi đồng thời trong lúc áp dụng. Vui lòng xem trước lại.${partialNote}`
          );
        }
        throw err;
      }
    };

    const now = Date.now();
    const operatorId = (params.operatorId || 'system').trim() || 'system';
    const note = `Đồng bộ tồn chuẩn từ API Sàn (${batchId})`;
    let committedChunksSkus = 0;

    // 1. Update existing Master SKUs in bounded batches
    for (let i = 0; i < preview.updates.length; i += MAX_D1_CHUNK_SKUS) {
      const chunk = preview.updates.slice(i, i + MAX_D1_CHUNK_SKUS);
      const stmts: D1PreparedStatement[] = [];
      for (let j = 0; j < chunk.length; j++) {
        const u = chunk[j];
        const movId = `mov_${now}_u_${i + j}_${crypto.randomUUID().slice(0, 6)}`;
        const idemKey = `mkt_sync:${batchId}:upd:${u.sku}`;
        stmts.push(
          db
            .prepare(
              `INSERT INTO stock_movements_ledger (
                id, idempotency_key, sku, shop_id, order_sn, batch_id,
                movement_type, delta_physical, delta_reserved,
                physical_after, reserved_after, operator_id, note, created_at
              ) VALUES (
                ?, ?,
                CASE WHEN EXISTS(
                  SELECT 1 FROM inventory
                  WHERE sku = ? AND stock_quantity = ? AND reserved_quantity = ? AND ? >= reserved_quantity
                ) THEN ? ELSE NULL END,
                NULL, NULL, ?, 'BULK_ADJUST', ?, 0, ?, ?, ?, ?, ?
              )`
            )
            .bind(
              movId,
              idemKey,
              u.sku,
              u.currentStock,
              u.reservedQuantity,
              u.targetStock,
              u.sku,
              batchId,
              u.delta,
              u.targetStock,
              u.reservedQuantity,
              operatorId,
              note,
              now
            )
        );
        stmts.push(
          db
            .prepare(
              `UPDATE inventory
               SET stock_quantity = ?, updated_at = ?
               WHERE sku = ? AND stock_quantity = ? AND reserved_quantity = ?`
            )
            .bind(u.targetStock, now, u.sku, u.currentStock, u.reservedQuantity)
        );
      }
      await runSyncChunkWithConflictGuard(stmts, committedChunksSkus);
      committedChunksSkus += chunk.length;
    }

    // 2. Create missing 1:1 SKUs cleanly in bounded batches with atomic CAS against concurrent SKU creation
    const affectedShops = new Map<string, { channel: string; shopId: string }>();
    for (let i = 0; i < preview.creates.length; i += MAX_D1_CHUNK_SKUS) {
      const chunk = preview.creates.slice(i, i + MAX_D1_CHUNK_SKUS);
      const stmts: D1PreparedStatement[] = [];
      for (let j = 0; j < chunk.length; j++) {
        const c = chunk[j];
        for (const s of c.sources) {
          affectedShops.set(`${s.channel}\u0000${s.shopId}`, { channel: s.channel, shopId: s.shopId });
        }
        const invId = `inv-${crypto.randomUUID().slice(0, 12)}`;
        const prodId = `prod-${crypto.randomUUID().slice(0, 12)}`;
        const movId = `mov_${now}_c_${i + j}_${crypto.randomUUID().slice(0, 6)}`;
        const idemKey = `mkt_sync:${batchId}:crt:${c.sku}`;

        stmts.push(
          db
            .prepare(
              `INSERT INTO stock_movements_ledger (
                id, idempotency_key, sku, shop_id, order_sn, batch_id,
                movement_type, delta_physical, delta_reserved,
                physical_after, reserved_after, operator_id, note, created_at
              ) VALUES (
                ?, ?,
                CASE WHEN NOT EXISTS(SELECT 1 FROM inventory WHERE sku = ?) THEN ? ELSE NULL END,
                NULL, NULL, ?, 'BULK_ADJUST', ?, 0, ?, 0, ?, ?, ?
              )`
            )
            .bind(movId, idemKey, c.sku, c.sku, batchId, c.targetStock, c.targetStock, operatorId, note, now)
        );
        stmts.push(
          db
            .prepare(
              `INSERT INTO inventory (
                id, sku, barcode, product_name, shelf_location,
                stock_quantity, reserved_quantity, min_stock_alert,
                cost_price, selling_price, updated_at
              ) VALUES (?, ?, ?, ?, 'A-01', ?, 0, 5, 0, ?, ?)`
            )
            .bind(invId, c.sku, c.sku, c.productName, c.targetStock, c.sellingPrice, now)
        );
        stmts.push(
          db
            .prepare(
              `INSERT OR IGNORE INTO inventory_products (
                id, sku, parent_sku, variant_name, category_tag, status,
                unit_price, cost_price, weight_g, lead_time_days, safety_buffer, updated_at
              ) VALUES (?, ?, NULL, NULL, NULL, 'ACTIVE', ?, 0, 0, 7, 5, ?)`
            )
            .bind(prodId, c.sku, c.sellingPrice, now)
        );
      }
      await runSyncChunkWithConflictGuard(stmts, committedChunksSkus);
      committedChunksSkus += chunk.length;
    }

    // 3. Auto-activate exact 1:1 recipes for affected shops when new SKUs were created
    let recipesActivatedCount = 0;
    if (params.skuMappingService && preview.creates.length > 0) {
      for (const shop of affectedShops.values()) {
        try {
          const res = await params.skuMappingService.autoActivateExactCatalogMappings(db, shop, operatorId);
          recipesActivatedCount += Number(res?.activatedCount || 0);
        } catch {
          // Non-fatal: new inventory & ledger rows are already committed
        }
      }
    }

    try {
      await db
        .prepare(
          `INSERT INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
           VALUES (?, ?, 'MARKETPLACE_STOCK_SYNC_APPLY', 'INVENTORY', ?, ?, ?)`
        )
        .bind(
          `aud_mktsync_${now}_${crypto.randomUUID().slice(0, 6)}`,
          operatorId,
          batchId,
          `Marketplace sync batch ${batchId}: updated=${preview.updates.length}, created=${preview.creates.length}, recipesActivated=${recipesActivatedCount}`,
          now
        )
        .run();
    } catch {
      // Non-fatal in minimal fixtures without audit_logs
    }

    bumpInventoryReadRevision(db);

    return {
      batchId,
      updatedCount: preview.updates.length,
      createdCount: preview.creates.length,
      recipesActivatedCount,
      unchangedCount: preview.unchangedCount,
      skippedComboVariantsCount: preview.skippedComboVariantsCount,
      skippedCaseCollisionVariantsCount: preview.skippedCaseCollisionVariantsCount,
      unmatchedMasterSkusCount: preview.unmatchedMasterSkusCount,
      totalPhysicalBefore: preview.totalPhysicalBefore,
      totalPhysicalAfter: preview.totalPhysicalAfter,
      noChanges: false,
    };
  }

  /** Used by CronReconcilerService after fresh catalog updates while poolRuntimeEnabled === 0. */
  async syncExistingMatchedSkusQuietly(
    db: D1Database,
    operatorId: string = 'cron-reconciler'
  ): Promise<ApplyMarketplaceStockSyncResult | null> {
    if (await this.isPoolRuntimeEnabledSafe(db)) return null;
    const preview = await this.previewMarketplaceStockSync(db, { createMissingSkus: false });
    if (preview.updates.length === 0) return null;
    return this.applyMarketplaceStockSync(db, {
      confirmed: true,
      previewToken: preview.previewToken,
      createMissingSkus: false,
      operatorId,
    });
  }
}
