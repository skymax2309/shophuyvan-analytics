/**
 * Dual-Loop Inventory Synchronization & Hash Diffing Engine (Rule 28 & Rule 21.9)
 * Protects D1 free-tier quota by skipping redundant stock writes and manages cross-channel fan-out.
 */

import { createHash } from 'node:crypto';
import type { ConnectorRegistry } from '../../core/connector-registry.ts';
import type { ChannelAuthContext, SkuStockUpdate } from '../../../../../packages/contracts/channel-connector.contract.ts';
import { SkuMappingService } from './sku-mapping.service.ts';

export interface InventoryEntity {
  readonly id: string;
  readonly sku: string;
  readonly barcode?: string | null;
  readonly product_name: string;
  readonly shelf_location: string;
  readonly stock_quantity: number;
  readonly reserved_quantity: number;
  readonly min_stock_alert: number;
  readonly cost_price: number;
  readonly selling_price: number;
  readonly daily_sales_velocity: number;
  readonly updated_at: number;
}

export interface StockUpdateResult {
  readonly success: boolean;
  readonly sku: string;
  readonly previousStock: number;
  readonly newStock: number;
  readonly availableStock: number;
  readonly skippedDueToNoDiff: boolean;
}

export interface CrossChannelSyncResult {
  readonly masterSku: string;
  readonly totalMappings: number;
  readonly pushedChannelsCount: number;
  readonly errors: ReadonlyArray<{ readonly shopId: string; readonly error: string }>;
}

export interface StockAlertAnalysis {
  readonly isLowStock: boolean;
  readonly daysRemaining: number;
  readonly suggestedPoQuantity: number;
}

export interface ChannelSyncStatus {
  readonly channel: string;
  readonly shopId: string;
  readonly status: 'SUCCESS' | 'FAILED' | 'UNSUPPORTED' | 'SKIPPED';
  readonly reason?: string;
  readonly pushedCount?: number;
  readonly error?: string;
}

export interface SyncChannelsResult {
  readonly masterSku?: string;
  readonly poolId?: string | null;
  readonly dryRun?: boolean;
  readonly plan?: PoolOutboundSyncPlan;
  readonly results: ReadonlyArray<ChannelSyncStatus>;
}

export interface PoolOutboundSyncTarget {
  readonly channel: string;
  readonly shopId: string;
  readonly poolId: string | null;
  readonly externalItemId: string;
  readonly externalVariantId: string;
  readonly externalSku: string;
  readonly recipeVersionId: string;
  readonly recipeVersion: number;
  readonly availableQty: number;
  readonly safetyBufferApplied: number;
  readonly payloadHash: string;
  readonly hashUnchanged: boolean;
  readonly supported: boolean;
  readonly skipReason?: string;
  readonly components: ReadonlyArray<{
    readonly masterSku: string;
    readonly ratio: number;
    readonly poolAvailable: number;
    readonly effectiveAvailable: number;
  }>;
  readonly update: SkuStockUpdate;
}

export interface BuildPoolOutboundSyncPlanParams {
  readonly poolId: string | null;
  readonly changedMasterSkus?: ReadonlyArray<string>;
  readonly channel?: string;
  readonly shopId?: string;
  readonly safetyBufferBySku?: Readonly<Record<string, number>>;
  readonly useProductSafetyBuffer?: boolean;
  readonly previousPayloadHashes?: Readonly<Record<string, string>>;
}

export interface PoolOutboundSyncPlan {
  readonly poolId: string | null;
  readonly shopsScoped: ReadonlyArray<{ readonly channel: string; readonly shopId: string }>;
  readonly targets: ReadonlyArray<PoolOutboundSyncTarget>;
  readonly pushableByShop: Readonly<Record<string, ReadonlyArray<SkuStockUpdate>>>;
  readonly skippedUnchangedCount: number;
  readonly unsupportedCount: number;
}

export interface ExecutePoolOutboundSyncParams extends BuildPoolOutboundSyncPlanParams {
  readonly authContextMap?: Record<string, ChannelAuthContext>;
  readonly allowMarketplaceWrite?: boolean;
}

export interface ExecutePoolOutboundSyncResult {
  readonly poolId: string | null;
  readonly dryRun: boolean;
  readonly plan: PoolOutboundSyncPlan;
  readonly results: ReadonlyArray<ChannelSyncStatus>;
}

function hashOutboundTargetPayload(payload: {
  channel: string;
  shopId: string;
  poolId: string | null;
  externalItemId: string;
  externalVariantId: string;
  externalSku: string;
  availableQty: number;
}): string {
  return createHash('sha256').update(JSON.stringify(payload), 'utf8').digest('hex');
}

export class InventoryService {
  private readonly skuMappingService: SkuMappingService;

  constructor(skuMappingService?: SkuMappingService) {
    this.skuMappingService = skuMappingService ?? new SkuMappingService();
  }

  /**
   * Calculates days of remaining stock based on daily sales velocity
   */
  getDaysOfStockRemaining(stockQuantity: number, velocity: number): number {
    if (velocity <= 0) return 999;
    return Math.max(0, Math.round(stockQuantity / velocity));
  }

  /**
   * Analyzes stock safety and suggests replenishment quantities
   */
  analyzeStockAlert(item: { stockQuantity: number; minStockAlert: number; dailySalesVelocity: number }): StockAlertAnalysis {
    const daysRemaining = this.getDaysOfStockRemaining(item.stockQuantity, item.dailySalesVelocity);
    const isLowStock = item.stockQuantity <= item.minStockAlert || daysRemaining <= 7;
    
    // Target 30-day buffer for replenishment
    const targetBuffer = Math.max(30 * item.dailySalesVelocity, item.minStockAlert * 2);
    const suggestedPoQuantity = isLowStock ? Math.max(0, Math.round(targetBuffer - item.stockQuantity)) : 0;

    return {
      isLowStock,
      daysRemaining,
      suggestedPoQuantity,
    };
  }

  /**
   * Updates Master SKU stock with Hash Diffing protection (Rule 28)
   * Skips D1 write if available stock remains unchanged.
   */
  async updateMasterStockWithDiffCheck(
    db: D1Database,
    params: {
      readonly sku: string;
      readonly newStockQuantity: number;
      readonly reservedDelta?: number;
      readonly productName?: string;
    }
  ): Promise<StockUpdateResult> {
    const current = await db
      .prepare('SELECT * FROM inventory WHERE sku = ? LIMIT 1')
      .bind(params.sku)
      .first<InventoryEntity>();

    const now = Date.now();
    const prevStock = current?.stock_quantity ?? 0;
    const prevReserved = current?.reserved_quantity ?? 0;
    const newReserved = Math.max(0, prevReserved + (params.reservedDelta ?? 0));

    // Rule 28 Hash Diffing: If stock and reserved did not change, skip D1 write completely
    if (current && current.stock_quantity === params.newStockQuantity && current.reserved_quantity === newReserved) {
      return {
        success: true,
        sku: params.sku,
        previousStock: prevStock,
        newStock: params.newStockQuantity,
        availableStock: Math.max(0, params.newStockQuantity - newReserved),
        skippedDueToNoDiff: true,
      };
    }

    const query = `
      INSERT INTO inventory (
        id, sku, product_name, stock_quantity, reserved_quantity, min_stock_alert, updated_at
      ) VALUES (?, ?, ?, ?, ?, 10, ?)
      ON CONFLICT(sku) DO UPDATE SET
        stock_quantity = excluded.stock_quantity,
        reserved_quantity = excluded.reserved_quantity,
        updated_at = excluded.updated_at;
    `;

    const inventoryId = current?.id || `inv_${params.sku}`;
    const productName = params.productName || current?.product_name || `Product ${params.sku}`;

    await db.prepare(query).bind(
      inventoryId,
      params.sku,
      productName,
      params.newStockQuantity,
      newReserved,
      now
    ).run();

    return {
      success: true,
      sku: params.sku,
      previousStock: prevStock,
      newStock: params.newStockQuantity,
      availableStock: Math.max(0, params.newStockQuantity - newReserved),
      skippedDueToNoDiff: false,
    };
  }

  /**
   * Dual-Loop Outbound Fan-Out: Syncs available Master SKU stock to all linked marketplace channels
   */
  async syncMasterStockToChannels(
    db: D1Database,
    registry: ConnectorRegistry,
    params: {
      readonly masterSku: string;
      readonly availableStock: number;
      readonly authContextMap: Record<string, ChannelAuthContext>; // key: `${channel}:${shop_id}`
    }
  ): Promise<CrossChannelSyncResult> {
    const mappings = await this.skuMappingService.getMappingsByMasterSku(db, params.masterSku, true);
    if (mappings.length === 0) {
      return {
        masterSku: params.masterSku,
        totalMappings: 0,
        pushedChannelsCount: 0,
        errors: [],
      };
    }

    let pushedCount = 0;
    const errors: Array<{ shopId: string; error: string }> = [];

    // Group mappings by shop
    const shopMappings = new Map<string, Array<typeof mappings[0]>>();
    for (const m of mappings) {
      const key = `${m.channel}:${m.shop_id}`;
      const list = shopMappings.get(key) || [];
      list.push(m);
      shopMappings.set(key, list);
    }

    for (const [key, mapList] of shopMappings.entries()) {
      const firstMap = mapList[0];
      const auth = params.authContextMap[key];
      if (!auth) {
        errors.push({ shopId: firstMap.shop_id, error: `Missing auth context for ${key}` });
        continue;
      }

      // R35 Phase B2 & C: TikTok unofficial mode explicitly unsupported for outbound stock push
      if (firstMap.channel === 'tiktok') {
        const isOfficial = (auth as any)?.appCategory === 'official_partner' || (auth as any)?.isOfficialPartner === true;
        if (!isOfficial) {
          errors.push({
            shopId: firstMap.shop_id,
            error: 'UNSUPPORTED: TikTok unofficial mode does not support automated stock push; use Seller Center or CSV import.',
          });
          continue;
        }
      }

      try {
        const connector = registry.resolve(firstMap.channel);
        const updates = mapList.map((m) => ({
          externalSku: m.external_sku,
          externalItemId: m.external_item_id,
          availableQty: this.skuMappingService.calculateChannelStock(params.availableStock, m.ratio),
        }));

        const pushRes = await connector.pushInventory(auth, updates);
        if (pushRes.successCount > 0) {
          pushedCount += pushRes.successCount;
        }
      } catch (err: any) {
        errors.push({ shopId: firstMap.shop_id, error: err.message || 'Push sync failed' });
      }
    }

    return {
      masterSku: params.masterSku,
      totalMappings: mappings.length,
      pushedChannelsCount: pushedCount,
      errors,
    };
  }

  /**
   * Inbound Loop: Deducts inventory when an order arrives and triggers outbound sync
   */
  async processInboundOrderDeduction(
    db: D1Database,
    registry: ConnectorRegistry,
    params: {
      readonly items: ReadonlyArray<{ readonly sku: string; readonly quantity: number }>;
      readonly authContextMap: Record<string, ChannelAuthContext>;
    }
  ): Promise<void> {
    for (const item of params.items) {
      const current = await db
        .prepare('SELECT * FROM inventory WHERE sku = ? LIMIT 1')
        .bind(item.sku)
        .first<InventoryEntity>();

      if (!current) continue;

      const newStock = Math.max(0, current.stock_quantity - item.quantity);
      const updateRes = await this.updateMasterStockWithDiffCheck(db, {
        sku: item.sku,
        newStockQuantity: newStock,
      });

      if (!updateRes.skippedDueToNoDiff) {
        // Trigger Outbound Sync to other channels
        await this.syncMasterStockToChannels(db, registry, {
          masterSku: item.sku,
          availableStock: updateRes.availableStock,
          authContextMap: params.authContextMap,
        });
      }
    }
  }

  /**
   * Builds a deterministic, pool-aware outbound stock sync payload plan.
   * Strictly scopes to shops assigned to `params.poolId` (or unallocated residual when `null`),
   * resolves active variant recipes (exact item_id, variant_id, component ratios) excluding retired catalog items,
   * applies optional safety buffers, and skips hash-unchanged targets. Never performs marketplace writes.
   */
  async buildPoolOutboundSyncPlan(
    db: D1Database,
    params: BuildPoolOutboundSyncPlanParams
  ): Promise<PoolOutboundSyncPlan> {
    const poolId = params.poolId === null ? null : typeof params.poolId === 'string' ? params.poolId.trim() || null : null;
    const channelFilter = typeof params.channel === 'string' && params.channel.trim() ? params.channel.trim() : null;
    const shopFilter = typeof params.shopId === 'string' && params.shopId.trim() ? params.shopId.trim() : null;
    const changedSkuSet =
      Array.isArray(params.changedMasterSkus) && params.changedMasterSkus.length > 0
        ? new Set(params.changedMasterSkus.map((s) => String(s).trim()).filter(Boolean))
        : null;

    // 1. Scope strictly to shops assigned to this pool (or unassigned when poolId === null)
    const shopWhere: string[] = [];
    const shopBinds: unknown[] = [];
    if (poolId !== null) {
      shopWhere.push('a.pool_id = ?');
      shopBinds.push(poolId);
    } else {
      shopWhere.push('a.pool_id IS NULL');
    }
    if (channelFilter) {
      shopWhere.push('s.channel = ?');
      shopBinds.push(channelFilter);
    }
    if (shopFilter) {
      shopWhere.push('s.shop_id = ?');
      shopBinds.push(shopFilter);
    }

    const shopsRes = await db
      .prepare(
        `SELECT s.channel, s.shop_id
         FROM shops s
         LEFT JOIN inventory_shop_pool_drafts a ON a.channel = s.channel AND a.shop_id = s.shop_id
         WHERE ${shopWhere.join(' AND ')}
         ORDER BY s.channel, s.shop_id`
      )
      .bind(...shopBinds)
      .all<{ channel: string; shop_id: string }>();

    const shopsScoped = (shopsRes.results ?? []).map((r) => ({ channel: r.channel, shopId: r.shop_id }));
    if (shopsScoped.length === 0) {
      return {
        poolId,
        shopsScoped: [],
        targets: [],
        pushableByShop: {},
        skippedUnchangedCount: 0,
        unsupportedCount: 0,
      };
    }

    // 2. Load active recipes + components + non-retired catalog metadata for scoped shops ONLY
    const recipeRows: Array<{
      channel: string;
      shop_id: string;
      item_id: string;
      variant_id: string;
      recipe_version_id: string;
      recipe_version: number;
      external_sku: string | null;
      master_sku: string;
      ratio: number;
      stock_quantity: number;
      reserved_quantity: number;
      product_safety_buffer: number;
    }> = [];

    for (const shop of shopsScoped) {
      const rows =
        (
          await db
            .prepare(
              `SELECT
                a.channel, a.shop_id, a.item_id, a.variant_id,
                r.id AS recipe_version_id, r.version AS recipe_version,
                json_extract(c.content_json, '$.externalSku') AS external_sku,
                rc.master_sku, rc.quantity AS ratio,
                i.stock_quantity, i.reserved_quantity,
                COALESCE(p.safety_buffer, 0) AS product_safety_buffer
               FROM inventory_active_recipe_versions a
               JOIN inventory_variant_recipe_versions r ON r.id = a.recipe_version_id
               JOIN inventory_variant_recipe_components rc ON rc.recipe_version_id = r.id
               JOIN inventory_catalog_variants c
                 ON c.channel = a.channel AND c.shop_id = a.shop_id
                AND c.item_id = a.item_id AND c.variant_id = a.variant_id
               JOIN inventory i ON i.sku = rc.master_sku
               LEFT JOIN inventory_products p ON p.sku = i.sku
               WHERE a.channel = ? AND a.shop_id = ? AND c.retired_at IS NULL
               ORDER BY a.item_id, a.variant_id, rc.master_sku`
            )
            .bind(shop.channel, shop.shopId)
            .all<any>()
        ).results ?? [];
      recipeRows.push(...rows);
    }

    if (recipeRows.length === 0) {
      return {
        poolId,
        shopsScoped,
        targets: [],
        pushableByShop: {},
        skippedUnchangedCount: 0,
        unsupportedCount: 0,
      };
    }

    // Group rows by exact marketplace variant key
    type VariantGroup = {
      channel: string;
      shopId: string;
      itemId: string;
      variantId: string;
      recipeVersionId: string;
      recipeVersion: number;
      externalSku: string;
      components: Array<{
        masterSku: string;
        ratio: number;
        stockQuantity: number;
        reservedQuantity: number;
        productSafetyBuffer: number;
      }>;
    };

    const groups = new Map<string, VariantGroup>();
    for (const row of recipeRows) {
      const key = `${row.channel}:${row.shop_id}:${row.item_id}:${row.variant_id}`;
      let group = groups.get(key);
      if (!group) {
        const extSku =
          typeof row.external_sku === 'string' && row.external_sku.trim() ? row.external_sku.trim() : row.variant_id;
        group = {
          channel: row.channel,
          shopId: row.shop_id,
          itemId: row.item_id,
          variantId: row.variant_id,
          recipeVersionId: row.recipe_version_id,
          recipeVersion: Number(row.recipe_version),
          externalSku: extSku,
          components: [],
        };
        groups.set(key, group);
      }
      group.components.push({
        masterSku: row.master_sku,
        ratio: Math.max(1, Number(row.ratio || 1)),
        stockQuantity: Number(row.stock_quantity || 0),
        reservedQuantity: Number(row.reserved_quantity || 0),
        productSafetyBuffer: Number(row.product_safety_buffer || 0),
      });
    }

    // Filter to variants touching changedMasterSkus if supplied (preserving ALL components for combo math)
    const relevantGroups = Array.from(groups.values()).filter(
      (g) => !changedSkuSet || g.components.some((c) => changedSkuSet.has(c.masterSku))
    );

    if (relevantGroups.length === 0) {
      return {
        poolId,
        shopsScoped,
        targets: [],
        pushableByShop: {},
        skippedUnchangedCount: 0,
        unsupportedCount: 0,
      };
    }

    // 3. Read pool balances for all involved master SKUs in one bounded query
    const involvedSkus = Array.from(
      new Set(relevantGroups.flatMap((g) => g.components.map((c) => c.masterSku)))
    );
    const allocBySku = new Map<string, { totalAllocated: number; poolQty: number }>();
    if (involvedSkus.length > 0) {
      const allocRows =
        (
          await db
            .prepare(
              `SELECT
                k.value AS master_sku,
                COALESCE(SUM(b.quantity), 0) AS total_allocated,
                COALESCE(SUM(CASE WHEN b.pool_id = ? THEN b.quantity ELSE 0 END), 0) AS pool_qty
               FROM json_each(?) k
               LEFT JOIN inventory_pool_draft_balances b ON b.master_sku = k.value
               GROUP BY k.value`
            )
            .bind(poolId ?? '', JSON.stringify(involvedSkus))
            .all<{ master_sku: string; total_allocated: number; pool_qty: number }>()
        ).results ?? [];
      for (const r of allocRows) {
        allocBySku.set(r.master_sku, {
          totalAllocated: Number(r.total_allocated || 0),
          poolQty: poolId === null ? 0 : Number(r.pool_qty || 0),
        });
      }
    }

    // 4. Compute availableQty per variant with ratio + safety buffer + hash diffing
    const targets: PoolOutboundSyncTarget[] = [];
    const pushableByShop: Record<string, SkuStockUpdate[]> = {};
    let skippedUnchangedCount = 0;
    let unsupportedCount = 0;

    for (const g of relevantGroups) {
      let stale = false;
      let minSets = Number.POSITIVE_INFINITY;
      let maxBufferApplied = 0;
      const compDetails: Array<{
        masterSku: string;
        ratio: number;
        poolAvailable: number;
        effectiveAvailable: number;
      }> = [];

      for (const comp of g.components) {
        const canonicalAvail = comp.stockQuantity - comp.reservedQuantity;
        const alloc = allocBySku.get(comp.masterSku) ?? { totalAllocated: 0, poolQty: 0 };
        if (canonicalAvail < 0 || alloc.totalAllocated > canonicalAvail) {
          stale = true;
        }
        const poolAvailable =
          poolId !== null ? alloc.poolQty : Math.max(0, canonicalAvail - alloc.totalAllocated);
        const explicitBuf = params.safetyBufferBySku?.[comp.masterSku];
        const rawBuf =
          explicitBuf !== undefined
            ? explicitBuf
            : params.useProductSafetyBuffer === true
              ? comp.productSafetyBuffer
              : 0;
        const buffer = Number.isFinite(rawBuf) && rawBuf > 0 ? Math.trunc(rawBuf) : 0;
        if (buffer > maxBufferApplied) maxBufferApplied = buffer;
        const effectiveAvailable = Math.max(0, poolAvailable - buffer);
        const sets = Math.floor(effectiveAvailable / comp.ratio);
        if (sets < minSets) minSets = sets;
        compDetails.push({
          masterSku: comp.masterSku,
          ratio: comp.ratio,
          poolAvailable,
          effectiveAvailable,
        });
      }

      const availableQty = stale || !Number.isFinite(minSets) ? 0 : Math.max(0, minSets);
      const payloadHash = hashOutboundTargetPayload({
        channel: g.channel,
        shopId: g.shopId,
        poolId,
        externalItemId: g.itemId,
        externalVariantId: g.variantId,
        externalSku: g.externalSku,
        availableQty,
      });

      const targetKey = `${g.channel}:${g.shopId}:${g.itemId}:${g.variantId}`;
      const hashUnchanged = Boolean(
        params.previousPayloadHashes && params.previousPayloadHashes[targetKey] === payloadHash
      );

      let supported = true;
      let skipReason: string | undefined;
      if (g.channel === 'tiktok') {
        supported = false;
        skipReason = 'TIKTOK_UNOFFICIAL_NO_OUTBOUND_STOCK_PUSH';
        unsupportedCount++;
      } else if (stale) {
        supported = false;
        skipReason = 'POOL_ALLOCATION_STALE';
        unsupportedCount++;
      } else if (hashUnchanged) {
        skipReason = 'HASH_UNCHANGED';
        skippedUnchangedCount++;
      }

      const update: SkuStockUpdate = {
        externalSku: g.externalSku,
        externalItemId: g.itemId,
        externalVariantId: g.variantId,
        availableQty,
      };

      if (supported && !hashUnchanged) {
        const shopKey = `${g.channel}:${g.shopId}`;
        if (!pushableByShop[shopKey]) pushableByShop[shopKey] = [];
        pushableByShop[shopKey].push(update);
      }

      targets.push({
        channel: g.channel,
        shopId: g.shopId,
        poolId,
        externalItemId: g.itemId,
        externalVariantId: g.variantId,
        externalSku: g.externalSku,
        recipeVersionId: g.recipeVersionId,
        recipeVersion: g.recipeVersion,
        availableQty,
        safetyBufferApplied: maxBufferApplied,
        payloadHash,
        hashUnchanged,
        supported,
        ...(skipReason ? { skipReason } : {}),
        components: compDetails,
        update,
      });
    }

    return {
      poolId,
      shopsScoped,
      targets,
      pushableByShop,
      skippedUnchangedCount,
      unsupportedCount,
    };
  }

  /**
   * Safely gated pool-aware outbound fanout executor.
   * Defaults to dry-run (`allowMarketplaceWrite !== true`) so live marketplace stock is NEVER mutated
   * unless explicitly opted in.
   */
  async executePoolOutboundSync(
    db: D1Database,
    registry: ConnectorRegistry,
    params: ExecutePoolOutboundSyncParams
  ): Promise<ExecutePoolOutboundSyncResult> {
    const plan = await this.buildPoolOutboundSyncPlan(db, params);
    const allowWrite = params.allowMarketplaceWrite === true;
    const results: ChannelSyncStatus[] = [];

    const byShop = new Map<string, PoolOutboundSyncTarget[]>();
    for (const t of plan.targets) {
      const key = `${t.channel}:${t.shopId}`;
      const list = byShop.get(key) ?? [];
      list.push(t);
      byShop.set(key, list);
    }

    for (const [shopKey, shopTargets] of byShop.entries()) {
      const first = shopTargets[0];
      if (first.channel === 'tiktok') {
        results.push({
          channel: 'tiktok',
          shopId: first.shopId,
          status: 'UNSUPPORTED',
          reason: 'TIKTOK_UNOFFICIAL_NO_OUTBOUND_STOCK_PUSH',
        });
        continue;
      }

      const staleTargets = shopTargets.filter((t) => t.skipReason === 'POOL_ALLOCATION_STALE');
      if (staleTargets.length > 0 && staleTargets.length === shopTargets.length) {
        results.push({
          channel: first.channel,
          shopId: first.shopId,
          status: 'SKIPPED',
          reason: 'POOL_ALLOCATION_STALE',
        });
        continue;
      }

      const pushable = plan.pushableByShop[shopKey] ?? [];
      if (pushable.length === 0) {
        results.push({
          channel: first.channel,
          shopId: first.shopId,
          status: 'SKIPPED',
          reason: 'HASH_UNCHANGED',
          pushedCount: 0,
        });
        continue;
      }

      if (!allowWrite) {
        results.push({
          channel: first.channel,
          shopId: first.shopId,
          status: 'SKIPPED',
          reason: 'OUTBOUND_WRITE_GATED_DRY_RUN',
          pushedCount: 0,
        });
        continue;
      }

      const auth = params.authContextMap?.[shopKey];
      if (!auth) {
        results.push({
          channel: first.channel,
          shopId: first.shopId,
          status: 'FAILED',
          error: `Missing auth context for ${shopKey}`,
        });
        continue;
      }

      try {
        const connector = registry.resolve(first.channel);
        const pushRes = await connector.pushInventory(auth, pushable);
        results.push({
          channel: first.channel,
          shopId: first.shopId,
          status: pushRes.successCount > 0 ? 'SUCCESS' : 'FAILED',
          pushedCount: pushRes.successCount,
        });
      } catch (err: any) {
        results.push({
          channel: first.channel,
          shopId: first.shopId,
          status: 'FAILED',
          error: err?.message || 'Push sync failed',
        });
      }
    }

    return {
      poolId: plan.poolId,
      dryRun: !allowWrite,
      plan,
      results,
    };
  }

  /**
   * Capability-aware multi-channel stock sync (Rule 24, Rule 28)
   * TikTok in unofficial bridge mode explicitly returns UNSUPPORTED.
   */
  async syncChannels(
    db: D1Database,
    registry: ConnectorRegistry,
    params: {
      readonly masterSku?: string;
      readonly shopId?: string;
      readonly channel?: string;
      readonly poolId?: string | null;
      readonly safetyBufferBySku?: Readonly<Record<string, number>>;
      readonly useProductSafetyBuffer?: boolean;
      readonly previousPayloadHashes?: Readonly<Record<string, string>>;
      readonly allowMarketplaceWrite?: boolean;
      readonly authContextMap?: Record<string, ChannelAuthContext>;
    }
  ): Promise<SyncChannelsResult> {
    if (params.poolId !== undefined) {
      const exec = await this.executePoolOutboundSync(db, registry, {
        poolId: params.poolId,
        changedMasterSkus: params.masterSku ? [params.masterSku] : undefined,
        channel: params.channel,
        shopId: params.shopId,
        safetyBufferBySku: params.safetyBufferBySku,
        useProductSafetyBuffer: params.useProductSafetyBuffer,
        previousPayloadHashes: params.previousPayloadHashes,
        authContextMap: params.authContextMap,
        allowMarketplaceWrite: params.allowMarketplaceWrite === true,
      });
      return {
        masterSku: params.masterSku,
        poolId: exec.poolId,
        dryRun: exec.dryRun,
        plan: exec.plan,
        results: exec.results,
      };
    }

    const results: ChannelSyncStatus[] = [];

    // If channel is explicitly tiktok
    if (params.channel === 'tiktok') {
      results.push({
        channel: 'tiktok',
        shopId: params.shopId || 'all',
        status: 'UNSUPPORTED',
        reason: 'TIKTOK_UNOFFICIAL_NO_OUTBOUND_STOCK_PUSH',
      });
      return { masterSku: params.masterSku, results };
    }

    // If masterSku provided, find mappings and sync
    if (params.masterSku) {
      const current = await db
        .prepare('SELECT * FROM inventory WHERE sku = ? LIMIT 1')
        .bind(params.masterSku)
        .first<InventoryEntity>();

      if (!current) {
        return {
          masterSku: params.masterSku,
          results: [{ channel: params.channel || 'all', shopId: params.shopId || 'all', status: 'FAILED', error: 'SKU_NOT_FOUND' }],
        };
      }

      const availableStock = Math.max(0, current.stock_quantity - current.reserved_quantity);
      const mappings = await this.skuMappingService.getMappingsByMasterSku(db, params.masterSku, true);

      // Group by shop/channel
      const shopGroups = new Map<string, typeof mappings>();
      for (const m of mappings) {
        if (params.channel && m.channel !== params.channel) continue;
        if (params.shopId && m.shop_id !== params.shopId) continue;
        const key = `${m.channel}:${m.shop_id}`;
        const group = shopGroups.get(key) || [];
        group.push(m);
        shopGroups.set(key, group);
      }

      for (const [key, mapList] of shopGroups.entries()) {
        const m = mapList[0];
        if (m.channel === 'tiktok') {
          results.push({
            channel: 'tiktok',
            shopId: m.shop_id,
            status: 'UNSUPPORTED',
            reason: 'TIKTOK_UNOFFICIAL_NO_OUTBOUND_STOCK_PUSH',
          });
          continue;
        }

        const auth = params.authContextMap?.[key];
        if (!auth) {
          results.push({
            channel: m.channel,
            shopId: m.shop_id,
            status: 'FAILED',
            error: `Missing auth context for ${key}`,
          });
          continue;
        }

        try {
          const connector = registry.resolve(m.channel);
          const updates = mapList.map((item) => ({
            externalSku: item.external_sku,
            externalItemId: item.external_item_id,
            availableQty: this.skuMappingService.calculateChannelStock(availableStock, item.ratio),
          }));
          const pushRes = await connector.pushInventory(auth, updates);
          results.push({
            channel: m.channel,
            shopId: m.shop_id,
            status: pushRes.successCount > 0 ? 'SUCCESS' : 'FAILED',
            pushedCount: pushRes.successCount,
          });
        } catch (err: any) {
          results.push({
            channel: m.channel,
            shopId: m.shop_id,
            status: 'FAILED',
            error: err.message || 'Push sync failed',
          });
        }
      }
    } else {
      // General channel sync query
      if (!params.channel || params.channel === 'tiktok') {
        results.push({
          channel: 'tiktok',
          shopId: params.shopId || 'all',
          status: 'UNSUPPORTED',
          reason: 'TIKTOK_UNOFFICIAL_NO_OUTBOUND_STOCK_PUSH',
        });
      }
    }

    return { masterSku: params.masterSku, results };
  }
}
