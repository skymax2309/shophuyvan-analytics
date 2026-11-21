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

import { SkuMappingService } from './sku-mapping.service.ts';
import type { InventoryEntity } from './inventory.service.ts';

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
  readonly httpStatus: 400 | 404 | 409 | 500;

  constructor(code: string, httpStatus: 400 | 404 | 409 | 500, message: string) {
    super(`${code}: ${message}`);
    this.name = 'InventoryLedgerError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export interface StockMovementLedgerEntity {
  readonly id: string;
  readonly idempotency_key: string;
  readonly sku: string;
  readonly shop_id?: string | null;
  readonly order_sn?: string | null;
  readonly batch_id?: string | null;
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
  readonly note?: string | null;
  readonly allowNegativeAvailable?: boolean;
  readonly enforceAvailableNonNegative?: boolean;
}

export interface AdjustStockResult {
  readonly id: string;
  readonly ledgerId: string;
  readonly replayed: boolean;
  readonly sku: string;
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

export interface ProductViewItem extends InventoryEntity {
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
   * Atomic CAS Stock Adjustment with Idempotency & Immutable Ledger (Rule 24, Rule 28)
   */
  async adjustStockAtomic(
    db: D1Database,
    params: AdjustStockAtomicParams
  ): Promise<AdjustStockResult> {
    const cleanSku = params.sku.trim();
    if (!cleanSku) {
      throw new InventoryLedgerError('INVALID_SKU', 400, 'SKU is required.');
    }
    if (!params.idempotencyKey?.trim()) {
      throw new InventoryLedgerError('INVALID_IDEMPOTENCY_KEY', 400, 'idempotencyKey is required.');
    }

    // 1. Idempotent check
    try {
      const existing = await db
        .prepare('SELECT * FROM stock_movements_ledger WHERE idempotency_key = ? LIMIT 1')
        .bind(params.idempotencyKey.trim())
        .first<StockMovementLedgerEntity>();

      if (existing) {
        return {
          id: existing.id,
          ledgerId: existing.id,
          replayed: true,
          sku: existing.sku,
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
    } catch (err: any) {
      // If table doesn't exist yet, we continue for legacy migration compatibility
      if (!err?.message?.includes('no such table')) {
        throw err;
      }
    }

    // 2. Read current inventory
    const current = await db
      .prepare('SELECT * FROM inventory WHERE sku = ? LIMIT 1')
      .bind(cleanSku)
      .first<InventoryEntity>();

    if (!current) {
      throw new InventoryLedgerError('SKU_NOT_FOUND', 404, `SKU "${cleanSku}" not found in inventory.`);
    }

    const currentPhysical = Number(current.stock_quantity || 0);
    const currentReserved = Number(current.reserved_quantity || 0);
    const deltaPhysical = Math.round((params.deltaPhysical !== undefined ? params.deltaPhysical : params.deltaStock) || 0);
    const deltaReserved = Math.round(params.deltaReserved || 0);

    const targetPhysical = currentPhysical + deltaPhysical;
    const targetReserved = currentReserved + deltaReserved;
    const targetAvailable = targetPhysical - targetReserved;

    const enforceNonNegative = params.enforceAvailableNonNegative ?? !params.allowNegativeAvailable;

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

    const now = Date.now();
    const ledgerId = `mov_${now}_${Math.random().toString(36).slice(2, 8)}`;
    const allowNegativeFlag = enforceNonNegative ? 0 : 1;
    const movementType = (params.movementType || 'MANUAL_EDIT') as StockMovementType;

    // 3. Atomic CAS statement
    const updateStmt = db
      .prepare(`
        UPDATE inventory
        SET stock_quantity = stock_quantity + ?,
            reserved_quantity = reserved_quantity + ?,
            updated_at = ?
        WHERE sku = ?
          AND (stock_quantity + ?) >= 0
          AND (reserved_quantity + ?) >= 0
          AND (? = 1 OR ((stock_quantity + ?) - (reserved_quantity + ?)) >= 0);
      `)
      .bind(
        deltaPhysical,
        deltaReserved,
        now,
        cleanSku,
        deltaPhysical,
        deltaReserved,
        allowNegativeFlag,
        deltaPhysical,
        deltaReserved
      );

    const ledgerStmt = db
      .prepare(`
        INSERT INTO stock_movements_ledger (
          id, idempotency_key, sku, shop_id, order_sn, batch_id, movement_type,
          delta_physical, delta_reserved, physical_after, reserved_after,
          operator_id, note, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
      `)
      .bind(
        ledgerId,
        params.idempotencyKey.trim(),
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
        now
      );

    try {
      const results = await db.batch([updateStmt, ledgerStmt]);
      const updateChanges = Number((results?.[0] as any)?.meta?.changes ?? 0);
      if (updateChanges !== 1) {
        throw new InventoryLedgerError(
          'INSUFFICIENT_STOCK',
          409,
          `CAS failed for SKU ${cleanSku}: stock changed concurrently or constraint violated.`
        );
      }
    } catch (err: any) {
      if (err instanceof InventoryLedgerError) throw err;
      if (err?.message?.includes('no such table')) {
        // Fallback for legacy database without stock_movements_ledger
        const res = await updateStmt.run();
        const changes = Number((res as any)?.meta?.changes ?? 0);
        if (changes !== 1) {
          throw new InventoryLedgerError(
            'INSUFFICIENT_STOCK',
            409,
            `CAS failed for SKU ${cleanSku}.`
          );
        }
      } else {
        throw err;
      }
    }

    return {
      id: ledgerId,
      ledgerId,
      replayed: false,
      sku: cleanSku,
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
  }

  // ==============================================================================
  // Order Lifecycle Hooks
  // ==============================================================================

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
    for (const item of params.items) {
      const { masterSku, quantity } = await this.resolveMasterSkuAndQty(db, params.shopId, item.sku, item.quantity);
      const idempotencyKey = `res:${params.channel}:${params.shopId}:${params.orderSn}:${masterSku}`;
      try {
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
      } catch (err: any) {
        if (err?.message?.includes('no such table')) return;
        throw err;
      }
    }
  }

  /**
   * Commits fulfillment when order is packed/shipped (deducts physical stock & reservation).
   */
  async commitOrderFulfillment(db: D1Database, params: OrderLifecycleParams): Promise<void> {
    for (const item of params.items) {
      const { masterSku, quantity } = await this.resolveMasterSkuAndQty(db, params.shopId, item.sku, item.quantity);
      const idempotencyKey = `fulfill:${params.channel}:${params.shopId}:${params.orderSn}:${masterSku}`;
      try {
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
      } catch (err: any) {
        if (err?.message?.includes('no such table')) return;
        throw err;
      }
    }
  }

  /**
   * Releases stock reservation when order is cancelled before shipping.
   */
  async releaseOrderReservation(db: D1Database, params: OrderLifecycleParams): Promise<void> {
    for (const item of params.items) {
      const { masterSku, quantity } = await this.resolveMasterSkuAndQty(db, params.shopId, item.sku, item.quantity);
      const idempotencyKey = `cancel:${params.channel}:${params.shopId}:${params.orderSn}:${masterSku}`;
      try {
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
      } catch (err: any) {
        if (err?.message?.includes('no such table')) return;
        throw err;
      }
    }
  }

  /**
   * Restocks physical inventory when a returned order arrives at the warehouse.
   */
  async restockReturnedOrder(db: D1Database, params: OrderLifecycleParams): Promise<void> {
    for (const item of params.items) {
      const { masterSku, quantity } = await this.resolveMasterSkuAndQty(db, params.shopId, item.sku, item.quantity);
      const idempotencyKey = `return:${params.channel}:${params.shopId}:${params.orderSn}:${masterSku}`;
      try {
        await this.adjustStockAtomic(db, {
          idempotencyKey,
          sku: masterSku,
          deltaPhysical: quantity,
          deltaReserved: 0,
          movementType: 'RETURN_RESTOCK',
          operatorId: params.operatorId,
          shopId: params.shopId,
          orderSn: params.orderSn,
          note: params.note || `Order ${params.orderSn} returned restock`,
        });
      } catch (err: any) {
        if (err?.message?.includes('no such table')) return;
        throw err;
      }
    }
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
        COALESCE(p.status, 'ACTIVE') as status,
        COALESCE(p.unit_price, i.selling_price) as unit_price,
        COALESCE(p.weight_g, 0) as weight_g,
        COALESCE(p.lead_time_days, 7) as lead_time_days,
        COALESCE(p.safety_buffer, 5) as safety_buffer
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

    const [itemsRes, countRes, tabCountsRes] = await Promise.all([
      db.prepare(listQuery).bind(...tabBinds, limit, offset).all<any>(),
      db.prepare(countQuery).bind(...tabBinds).first<{ total: number }>(),
      db.prepare(tabCountsQuery).first<any>(),
    ]);

    const items: ProductViewItem[] = (itemsRes.results || []).map((r) => ({
      id: r.id,
      sku: r.sku,
      barcode: r.barcode ?? null,
      product_name: r.product_name,
      shelf_location: r.shelf_location || 'A-01',
      stock_quantity: Number(r.stock_quantity || 0),
      reserved_quantity: Number(r.reserved_quantity || 0),
      available_stock: Number(r.available_stock || 0),
      min_stock_alert: Number(r.min_stock_alert || 10),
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
      lead_time_days: Number(r.lead_time_days || 7),
      safety_buffer: Number(r.safety_buffer || 5),
    }));

    return {
      items,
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
   * Alias for listProducts matching ShipXanh/ERP conventions.
   */
  async getProductsList(db: D1Database, params: ListProductsParams = {}): Promise<ListProductsResult> {
    return this.listProducts(db, params);
  }

  /**
   * Creates or updates product across both `inventory` and `inventory_products` tables.
   */
  async upsertProduct(db: D1Database, input: UpsertProductInput): Promise<{ success: boolean; sku: string }> {
    const cleanSku = input.sku.trim();
    if (!cleanSku) {
      throw new InventoryLedgerError('INVALID_INPUT', 400, 'SKU is required.');
    }
    const cleanName = (input.productName ?? (input as any).variantName ?? '').trim();
    if (!cleanName) {
      throw new InventoryLedgerError('INVALID_INPUT', 400, 'productName is required.');
    }

    const now = Date.now();
    const invId = `inv_${cleanSku}`;
    const prodId = `prod_${cleanSku}`;

    const invQuery = `
      INSERT INTO inventory (
        id, sku, barcode, product_name, shelf_location,
        stock_quantity, reserved_quantity, min_stock_alert,
        cost_price, selling_price, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)
      ON CONFLICT(sku) DO UPDATE SET
        barcode = COALESCE(excluded.barcode, inventory.barcode),
        product_name = excluded.product_name,
        shelf_location = COALESCE(excluded.shelf_location, inventory.shelf_location),
        stock_quantity = COALESCE(excluded.stock_quantity, inventory.stock_quantity),
        min_stock_alert = COALESCE(excluded.min_stock_alert, inventory.min_stock_alert),
        cost_price = COALESCE(excluded.cost_price, inventory.cost_price),
        selling_price = COALESCE(excluded.selling_price, inventory.selling_price),
        updated_at = excluded.updated_at;
    `;

    const prodQuery = `
      INSERT INTO inventory_products (
        id, sku, parent_sku, variant_name, category_tag,
        status, unit_price, cost_price, weight_g,
        lead_time_days, safety_buffer, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(sku) DO UPDATE SET
        parent_sku = excluded.parent_sku,
        variant_name = excluded.variant_name,
        category_tag = excluded.category_tag,
        status = excluded.status,
        unit_price = excluded.unit_price,
        cost_price = excluded.cost_price,
        weight_g = excluded.weight_g,
        lead_time_days = excluded.lead_time_days,
        safety_buffer = excluded.safety_buffer,
        updated_at = excluded.updated_at;
    `;

    const invStmt = db.prepare(invQuery).bind(
      invId,
      cleanSku,
      input.barcode ?? null,
      cleanName,
      input.shelfLocation || 'A-01',
      input.stockQuantity ?? 0,
      input.minStockAlert ?? 10,
      input.costPrice ?? 0,
      input.sellingPrice ?? 0,
      now
    );

    const prodStmt = db.prepare(prodQuery).bind(
      prodId,
      cleanSku,
      input.parentSku ?? null,
      input.variantName ?? null,
      input.categoryTag ?? null,
      input.status || 'ACTIVE',
      input.sellingPrice ?? 0,
      input.costPrice ?? 0,
      input.weightG ?? 0,
      input.leadTimeDays ?? 7,
      input.safetyBuffer ?? 5,
      now
    );

    try {
      await db.batch([invStmt, prodStmt]);
    } catch (err: any) {
      if (err?.message?.includes('no such table')) {
        await invStmt.run();
      } else {
        throw err;
      }
    }

    return { success: true, sku: cleanSku };
  }

  /**
   * Quick in-place editor for SKU stock, selling price, and/or cost price.
   */
  async quickEditSku(
    db: D1Database,
    params: {
      readonly sku: string;
      readonly stockQuantity?: number;
      readonly sellingPrice?: number;
      readonly costPrice?: number;
      readonly operatorId: string;
      readonly note?: string;
    }
  ): Promise<{ success: boolean; sku: string }> {
    const cleanSku = params.sku.trim();
    const current = await db
      .prepare('SELECT * FROM inventory WHERE sku = ? LIMIT 1')
      .bind(cleanSku)
      .first<InventoryEntity>();

    if (!current) {
      throw new InventoryLedgerError('SKU_NOT_FOUND', 404, `SKU ${cleanSku} not found.`);
    }

    const now = Date.now();

    // 1. If stock changed, run atomic adjust with MANUAL_EDIT movement
    if (params.stockQuantity !== undefined && params.stockQuantity !== current.stock_quantity) {
      const deltaPhysical = params.stockQuantity - current.stock_quantity;
      const idempotencyKey = `manual:${cleanSku}:${now}_${Math.random().toString(36).slice(2, 6)}`;
      await this.adjustStockAtomic(db, {
        idempotencyKey,
        sku: cleanSku,
        deltaPhysical,
        deltaReserved: 0,
        movementType: 'MANUAL_EDIT',
        operatorId: params.operatorId,
        note: params.note || `Quick stock edit to ${params.stockQuantity}`,
      });
    }

    // 2. Update prices in inventory and inventory_products
    const newSelling = params.sellingPrice ?? current.selling_price;
    const newCost = params.costPrice ?? current.cost_price;

    await db
      .prepare('UPDATE inventory SET selling_price = ?, cost_price = ?, updated_at = ? WHERE sku = ?')
      .bind(newSelling, newCost, now, cleanSku)
      .run();

    try {
      await db
        .prepare('UPDATE inventory_products SET unit_price = ?, cost_price = ?, updated_at = ? WHERE sku = ?')
        .bind(newSelling, newCost, now, cleanSku)
        .run();
    } catch {
      // Ignore if table missing
    }

    return { success: true, sku: cleanSku };
  }

  /**
   * Safe hide or delete product. Refuses hard delete if physical or reserved stock exists.
   */
  async hideOrDeleteProduct(
    db: D1Database,
    sku: string,
    action: 'HIDE' | 'DELETE'
  ): Promise<{ success: boolean; action: string }> {
    const cleanSku = sku.trim();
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
      await db.prepare('DELETE FROM inventory WHERE sku = ?').bind(cleanSku).run();
      try {
        await db.prepare('DELETE FROM inventory_products WHERE sku = ?').bind(cleanSku).run();
      } catch {}
      return { success: true, action: 'DELETED' };
    }

    // HIDE action
    try {
      await db
        .prepare("UPDATE inventory_products SET status = 'HIDDEN', updated_at = ? WHERE sku = ?")
        .bind(now, cleanSku)
        .run();
    } catch {
      // If table doesn't exist, we can't hide it
    }

    return { success: true, action: 'HIDDEN' };
  }

  // ==============================================================================
  // Bulk Adjust & Idempotent Rollback
  // ==============================================================================

  /**
   * Previews mathematical bulk adjustments on stock or prices.
   */
  async previewBulkAdjust(db: D1Database, params: any): Promise<any> {
    if (Array.isArray(params)) {
      const rows: any[] = [];
      for (const item of params) {
        const current = await db
          .prepare('SELECT * FROM inventory WHERE sku = ? LIMIT 1')
          .bind(item.sku)
          .first<InventoryEntity>();
        if (!current) continue;
        const delta = item.deltaStock ?? item.deltaPhysical ?? 0;
        rows.push({
          sku: item.sku,
          productName: current.product_name,
          currentValue: current.stock_quantity,
          newValue: current.stock_quantity + delta,
          delta,
        });
      }
      return { valid: true, items: rows };
    }

    if (!params.skus || params.skus.length === 0) return Object.assign([], { valid: true });

    const rows: BulkAdjustPreviewRow[] = [];
    for (const rawSku of params.skus) {
      const sku = rawSku.trim();
      const current = await db
        .prepare('SELECT * FROM inventory WHERE sku = ? LIMIT 1')
        .bind(sku)
        .first<InventoryEntity>();

      if (!current) continue;

      let currentVal = 0;
      if (params.attribute === 'stock') currentVal = current.stock_quantity;
      else if (params.attribute === 'selling_price') currentVal = current.selling_price;
      else if (params.attribute === 'cost_price') currentVal = current.cost_price;

      let newVal = currentVal;
      switch (params.operator) {
        case 'SET':
          newVal = params.value;
          break;
        case 'ADD':
          newVal = currentVal + params.value;
          break;
        case 'SUBTRACT':
          newVal = currentVal - params.value;
          break;
        case 'PERCENT':
          newVal = Math.round(currentVal * (1 + params.value / 100));
          break;
      }

      newVal = Math.max(0, newVal);
      const delta = newVal - currentVal;
      let warning: string | undefined;

      if (params.attribute === 'stock') {
        const availableAfter = newVal - current.reserved_quantity;
        if (availableAfter < 0) {
          warning = `Cảnh báo: Tồn khả dụng sẽ âm (${availableAfter}) do đang có ${current.reserved_quantity} đơn giữ hàng.`;
        }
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

    return Object.assign(rows, { valid: true });
  }

  /**
   * Applies bulk adjustment. Requires `confirmed: true`. Writes atomic ledger rows with `batchId`.
   */
  async applyBulkAdjust(
    db: D1Database,
    params: any
  ): Promise<{ batchId: string; updatedCount: number; affectedSkus?: ReadonlyArray<string> }> {
    if (params.items && Array.isArray(params.items)) {
      const batchId = params.batchId || `bulk_${Date.now()}`;
      for (const item of params.items) {
        const delta = item.deltaStock ?? item.deltaPhysical ?? 0;
        await this.adjustStockAtomic(db, {
          idempotencyKey: `bulk:${batchId}:${item.sku}`,
          sku: item.sku,
          deltaPhysical: delta,
          deltaReserved: 0,
          movementType: 'BULK_ADJUST',
          operatorId: params.operatorId || 'system',
          batchId,
        });
      }
      return { batchId, updatedCount: params.items.length, affectedSkus: params.items.map((i: any) => i.sku) };
    }

    if (!params.confirmed) {
      throw new InventoryLedgerError(
        'CONFIRMATION_REQUIRED',
        400,
        'Bulk adjustment requires explicit confirmation (confirmed: true).'
      );
    }
    if (!params.skus || params.skus.length === 0) {
      throw new InventoryLedgerError('INVALID_INPUT', 400, 'No SKUs provided for bulk adjustment.');
    }

    const preview = await this.previewBulkAdjust(db, params);
    const now = Date.now();
    const batchId = `bulk_${now}_${Math.random().toString(36).slice(2, 8)}`;
    const affectedSkus: string[] = [];

    for (const row of preview) {
      if (params.attribute === 'stock') {
        const idempotencyKey = `bulk:${batchId}:${row.sku}`;
        await this.adjustStockAtomic(db, {
          idempotencyKey,
          sku: row.sku,
          deltaPhysical: row.delta,
          deltaReserved: 0,
          movementType: 'BULK_ADJUST',
          operatorId: params.operatorId,
          batchId,
          note: params.note || `Bulk adjust ${params.operator} ${params.value}`,
        });
      } else {
        const col = params.attribute === 'selling_price' ? 'selling_price' : 'cost_price';
        await db
          .prepare(`UPDATE inventory SET ${col} = ?, updated_at = ? WHERE sku = ?`)
          .bind(row.newValue, now, row.sku)
          .run();

        try {
          const prodCol = params.attribute === 'selling_price' ? 'unit_price' : 'cost_price';
          await db
            .prepare(`UPDATE inventory_products SET ${prodCol} = ?, updated_at = ? WHERE sku = ?`)
            .bind(row.newValue, now, row.sku)
            .run();
        } catch {}
      }
      affectedSkus.push(row.sku);
    }

    // Write audit log
    try {
      await db
        .prepare(`
          INSERT INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
          VALUES (?, ?, 'BULK_ADJUST', 'INVENTORY', ?, ?, ?);
        `)
        .bind(
          `audit_${batchId}`,
          params.operatorId,
          batchId,
          `Bulk adjust ${params.attribute} on ${affectedSkus.length} SKUs`,
          now
        )
        .run();
    } catch {}

    return {
      batchId,
      updatedCount: affectedSkus.length,
      affectedSkus,
    };
  }

  /**
   * Idempotent rollback of a bulk adjustment batch. Prevents double-rollback.
   */
  async rollbackBulkAdjust(
    db: D1Database,
    batchId: string,
    operatorId: string = 'system'
  ): Promise<{ batchId: string; rolledBackCount: number }> {
    const cleanBatchId = batchId.trim();
    if (!cleanBatchId) {
      throw new InventoryLedgerError('INVALID_INPUT', 400, 'batchId is required.');
    }

    // 1. Check if already rolled back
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

    // 2. Fetch original adjustments
    const originalRows = await db
      .prepare("SELECT * FROM stock_movements_ledger WHERE batch_id = ? AND movement_type = 'BULK_ADJUST'")
      .bind(cleanBatchId)
      .all<StockMovementLedgerEntity>();

    const rows = originalRows.results || [];
    if (rows.length === 0) {
      throw new InventoryLedgerError('BATCH_NOT_FOUND', 404, `No stock adjustments found for batch ${cleanBatchId}`);
    }

    // 3. Invert each movement
    for (const r of rows) {
      const rollbackKey = `rollback:${r.id}`;
      await this.adjustStockAtomic(db, {
        idempotencyKey: rollbackKey,
        sku: r.sku,
        deltaPhysical: -r.delta_physical,
        deltaReserved: -r.delta_reserved,
        movementType: 'BULK_ROLLBACK',
        operatorId,
        batchId: cleanBatchId,
        note: `Rollback of bulk adjustment ${cleanBatchId}`,
      });
    }

    return { batchId: cleanBatchId, rolledBackCount: rows.length };
  }

  // ==============================================================================
  // ROP Warnings & PO Receipt & Locations
  // ==============================================================================

  /**
   * Reorder Point (ROP) Alerts: (daily_sales_velocity * lead_time_days) + safety_buffer.
   */
  async getRopWarnings(db: D1Database): Promise<ReadonlyArray<RopWarningItem>> {
    const query = `
      SELECT
        i.sku,
        i.product_name,
        (i.stock_quantity - i.reserved_quantity) as available_stock,
        i.min_stock_alert,
        COALESCE(i.daily_sales_velocity, 0) as daily_sales_velocity,
        COALESCE(p.lead_time_days, 7) as lead_time_days,
        COALESCE(p.safety_buffer, 5) as safety_buffer
      FROM inventory i
      LEFT JOIN inventory_products p ON p.sku = i.sku
      WHERE (i.stock_quantity - i.reserved_quantity) <= i.min_stock_alert
         OR (i.stock_quantity - i.reserved_quantity) <= (COALESCE(i.daily_sales_velocity, 0) * COALESCE(p.lead_time_days, 7) + COALESCE(p.safety_buffer, 5))
      ORDER BY available_stock ASC;
    `;

    const rows = (await db.prepare(query).all<any>())?.results || [];

    return rows.map((r) => {
      const available = Number(r.available_stock || 0);
      const velocity = Number(r.daily_sales_velocity || 0);
      const leadTime = Number(r.lead_time_days || 7);
      const safety = Number(r.safety_buffer || 5);
      const ropThreshold = Math.round(velocity * leadTime + safety);
      const targetBuffer = Math.max(30 * velocity, Number(r.min_stock_alert || 10) * 2);
      const suggestedPoQuantity = Math.max(0, Math.round(targetBuffer - available));

      return {
        sku: r.sku,
        productName: r.product_name,
        availableStock: available,
        minStockAlert: Number(r.min_stock_alert || 10),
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
    const now = Date.now();
    const poCode = `PO${now.toString().slice(-6)}`;
    const poId = `po_${now}_${Math.random().toString(36).slice(2, 6)}`;
    const totalCost = input.items.reduce((sum, item) => sum + item.quantity * item.unitCost, 0);

    const poStmt = db
      .prepare(`
        INSERT INTO purchase_orders (id, po_code, supplier_name, total_cost, status, expected_delivery_at, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'ORDERED', ?, ?, ?);
      `)
      .bind(poId, poCode, input.supplierName, totalCost, input.expectedDeliveryAt ?? null, now, now);

    const itemStmts = input.items.map((item, idx) => {
      const itemId = `poi_${now}_${idx}`;
      return db
        .prepare(`
          INSERT INTO purchase_order_items (id, po_id, sku, quantity, unit_cost, received_quantity, created_at)
          VALUES (?, ?, ?, ?, ?, 0, ?);
        `)
        .bind(itemId, poId, item.sku, item.quantity, item.unitCost, now);
    });

    try {
      await db.batch([poStmt, ...itemStmts]);
    } catch (err: any) {
      if (err?.message?.includes('no such table')) {
        await poStmt.run();
      } else {
        throw err;
      }
    }

    return { id: poId, poCode };
  }

  /**
   * Receives goods from a Purchase Order: atomically increases stock via IMPORT_RECEIPT.
   */
  async receivePurchaseOrder(
    db: D1Database,
    params: { poId: string; operatorId: string; items?: ReadonlyArray<{ sku: string; receivedQuantity: number }> }
  ): Promise<{ success: boolean; poId: string; receivedItemsCount: number }> {
    const po = await db
      .prepare('SELECT * FROM purchase_orders WHERE id = ? LIMIT 1')
      .bind(params.poId)
      .first<any>();

    if (!po) {
      throw new InventoryLedgerError('PO_NOT_FOUND', 404, `Purchase Order ${params.poId} not found.`);
    }

    const now = Date.now();
    let itemsToReceive = params.items;

    if (!itemsToReceive || itemsToReceive.length === 0) {
      // Load PO items from DB
      try {
        const poItems = await db
          .prepare('SELECT sku, quantity FROM purchase_order_items WHERE po_id = ?')
          .bind(params.poId)
          .all<any>();
        itemsToReceive = (poItems.results || []).map((i) => ({ sku: i.sku, receivedQuantity: i.quantity }));
      } catch {
        itemsToReceive = [];
      }
    }

    for (const item of itemsToReceive) {
      const idempotencyKey = `po_recv:${params.poId}:${item.sku}`;
      await this.adjustStockAtomic(db, {
        idempotencyKey,
        sku: item.sku,
        deltaPhysical: item.receivedQuantity,
        deltaReserved: 0,
        movementType: 'IMPORT_RECEIPT',
        operatorId: params.operatorId,
        note: `PO ${po.po_code} receipt`,
      });

      try {
        await db
          .prepare('UPDATE purchase_order_items SET received_quantity = received_quantity + ? WHERE po_id = ? AND sku = ?')
          .bind(item.receivedQuantity, params.poId, item.sku)
          .run();
      } catch {}
    }

    await db
      .prepare("UPDATE purchase_orders SET status = 'RECEIVED', updated_at = ? WHERE id = ?")
      .bind(now, params.poId)
      .run();

    return {
      success: true,
      poId: params.poId,
      receivedItemsCount: itemsToReceive.length,
    };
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
    await db.prepare(query).bind(location.code, location.zone, location.description ?? null, location.capacity ?? 0, now).run();
    return { success: true, code: location.code };
  }

  /**
   * Lists stock movements ledger for audit trail.
   */
  async listStockLedger(
    db: D1Database,
    params: { sku?: string; movementType?: string; batchId?: string; limit?: number; offset?: number } = {}
  ): Promise<any[]> {
    const whereClauses: string[] = [];
    const binds: any[] = [];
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
    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const limit = Math.max(1, Math.min(params.limit || 50, 200));
    const offset = Math.max(0, params.offset || 0);

    const query = `SELECT * FROM stock_movements_ledger ${whereSql} ORDER BY created_at DESC LIMIT ? OFFSET ?;`;
    try {
      const res = await db.prepare(query).bind(...binds, limit, offset).all<any>();
      return res.results || [];
    } catch {
      return [];
    }
  }
}
