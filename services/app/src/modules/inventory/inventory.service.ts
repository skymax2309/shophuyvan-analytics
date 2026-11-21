/**
 * Dual-Loop Inventory Synchronization & Hash Diffing Engine (Rule 28 & Rule 21.9)
 * Protects D1 free-tier quota by skipping redundant stock writes and manages cross-channel fan-out.
 */

import type { ConnectorRegistry } from '../../core/connector-registry.ts';
import type { ChannelAuthContext } from '../../../../packages/contracts/channel-connector.contract.ts';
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
  readonly results: ReadonlyArray<ChannelSyncStatus>;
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
      readonly authContextMap?: Record<string, ChannelAuthContext>;
    }
  ): Promise<SyncChannelsResult> {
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
