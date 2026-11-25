/**
 * Master SKU to Channel Mapping Service (Rule 24, Rule 28)
 * Links internal Master SKUs to external shop listings with combo ratio support.
 */

export interface SkuChannelMappingEntity {
  readonly id: string;
  readonly tenant_id: string;
  readonly master_sku: string;
  readonly shop_id: string;
  readonly channel: string;
  readonly external_item_id: string;
  readonly external_sku: string;
  readonly auto_sync_stock: number;
  readonly ratio: number;
  readonly updated_at: number;
}

export interface SkuChannelMappingInput {
  readonly id?: string;
  readonly tenantId: string;
  readonly masterSku: string;
  readonly shopId: string;
  readonly channel: string;
  readonly externalItemId: string;
  readonly externalSku: string;
  readonly autoSyncStock?: boolean;
  readonly ratio?: number;
}

export interface ListMappingsParams {
  readonly tenantId?: string;
  readonly shopId?: string;
  readonly channel?: string;
  readonly masterSku?: string;
  readonly limit?: number;
  readonly offset?: number;
}

/** One sellable variant is a recipe of physical master SKUs; no virtual stock row. */
export interface RecipeComponent {
  readonly masterSku: string;
  readonly quantity: number;
}

export type RecipePreviewState = 'READY' | 'PENDING_MAPPING' | 'INVALID_BALANCE';

export interface RecipePreviewComponent extends RecipeComponent {
  readonly requiredQuantity: number;
  readonly productName: string | null;
  readonly physical: number | null;
  readonly reserved: number | null;
  readonly available: number | null;
  readonly sellableSets: number | null;
  readonly state: RecipePreviewState;
}

export interface RecipePreview {
  readonly scope: 'TOTAL';
  readonly poolAware: false;
  readonly requestedSets: number;
  readonly state: RecipePreviewState;
  readonly components: ReadonlyArray<RecipePreviewComponent>;
  readonly sellableSets: number | null;
  readonly canFulfillFromTotal: boolean;
}

export class RecipeValidationError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = 'RecipeValidationError';
  }
}

// Bound one D1 IN query below the platform's parameter ceiling.
const MAX_RECIPE_COMPONENTS = 50;

function positiveInteger(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new RecipeValidationError('INVALID_RECIPE_QUANTITY', field + ' must be a positive safe integer.');
  }
  return value;
}

function validBalance(physical: unknown, reserved: unknown): boolean {
  return typeof physical === 'number' && typeof reserved === 'number' &&
    Number.isSafeInteger(physical) && Number.isSafeInteger(reserved) &&
    physical >= 0 && reserved >= 0 && reserved <= physical;
}

export class SkuMappingService {
  /** Validate, combine identical physical SKUs, and keep exact case. */
  normalizeRecipe(input: unknown): ReadonlyArray<RecipeComponent> {
    if (!Array.isArray(input) || input.length === 0 || input.length > MAX_RECIPE_COMPONENTS) {
      throw new RecipeValidationError('INVALID_RECIPE_COMPONENTS', 'Provide between 1 and ' + MAX_RECIPE_COMPONENTS + ' recipe components.');
    }
    const grouped = new Map<string, number>();
    for (const raw of input) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw) ||
          typeof raw.masterSku !== 'string' || !raw.masterSku.trim() ||
          raw.masterSku !== raw.masterSku.trim() || raw.masterSku.length > 256) {
        throw new RecipeValidationError('INVALID_MASTER_SKU', 'Each component requires an exact physical master SKU.');
      }
      const quantity = positiveInteger(raw.quantity, 'quantity');
      grouped.set(raw.masterSku, positiveInteger((grouped.get(raw.masterSku) ?? 0) + quantity, 'combined quantity'));
    }
    return Array.from(grouped, ([masterSku, quantity]) => ({ masterSku, quantity }));
  }

  /**
   * Read-only preview from the canonical physical inventory.
   * TOTAL is not a pool allocation or reservation guarantee. Missing rows remain unknown.
   */
  async previewRecipe(db: D1Database, input: unknown, requestedSets: unknown = 1): Promise<RecipePreview> {
    const sets = positiveInteger(requestedSets, 'requestedSets');
    const normalized = this.normalizeRecipe(input);
    const expanded = normalized.map(component => ({
      ...component,
      requiredQuantity: positiveInteger(component.quantity * sets, 'required quantity'),
    }));
    const placeholders = expanded.map(() => '?').join(',');
    const result = await db.prepare(
      'SELECT sku, product_name, stock_quantity, reserved_quantity FROM inventory WHERE sku IN (' + placeholders + ')'
    ).bind(...expanded.map(component => component.masterSku)).all<{
      sku: string; product_name: string; stock_quantity: number; reserved_quantity: number;
    }>();
    const bySku = new Map((result.results ?? []).map(row => [row.sku, row]));
    const components: RecipePreviewComponent[] = expanded.map(component => {
      const row = bySku.get(component.masterSku);
      if (!row || !validBalance(row.stock_quantity, row.reserved_quantity)) {
        return {
          ...component,
          productName: row?.product_name ?? null,
          physical: row?.stock_quantity ?? null,
          reserved: row?.reserved_quantity ?? null,
          available: null,
          sellableSets: null,
          state: row ? 'INVALID_BALANCE' : 'PENDING_MAPPING',
        };
      }
      const available = row.stock_quantity - row.reserved_quantity;
      return {
        ...component,
        productName: row.product_name,
        physical: row.stock_quantity,
        reserved: row.reserved_quantity,
        available,
        sellableSets: Math.floor(available / component.quantity),
        state: 'READY',
      };
    });
    const state: RecipePreviewState = components.some(c => c.state === 'INVALID_BALANCE')
      ? 'INVALID_BALANCE' : components.some(c => c.state === 'PENDING_MAPPING') ? 'PENDING_MAPPING' : 'READY';
    const sellableSets = state === 'READY' ? Math.min(...components.map(c => c.sellableSets!)) : null;
    return { scope: 'TOTAL', poolAware: false, requestedSets: sets, state, components, sellableSets,
      canFulfillFromTotal: sellableSets !== null && sellableSets >= sets };
  }

  /**
   * Calculates channel available stock based on Master SKU stock and combo conversion ratio
   * e.g. 50 units in warehouse with ratio 24 = 2 cartons available on marketplace
   */
  calculateChannelStock(masterStockAvailable: number, ratio: number = 1): number {
    const safeRatio = Math.max(1, Math.floor(ratio));
    const safeStock = Math.max(0, Math.floor(masterStockAvailable));
    return Math.floor(safeStock / safeRatio);
  }

  /**
   * Upserts a channel SKU mapping linked to a Master SKU
   */
  async upsertMapping(db: D1Database, input: SkuChannelMappingInput): Promise<void> {
    const now = Date.now();
    const mappingId = input.id || `map_${input.shopId}_${input.externalSku}`;
    const autoSync = input.autoSyncStock === false ? 0 : 1;
    const ratio = Math.max(1, input.ratio ?? 1);

    const query = `
      INSERT INTO sku_channel_mappings (
        id, tenant_id, master_sku, shop_id, channel, external_item_id, external_sku, auto_sync_stock, ratio, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(shop_id, external_sku) DO UPDATE SET
        master_sku = excluded.master_sku,
        channel = excluded.channel,
        external_item_id = excluded.external_item_id,
        auto_sync_stock = excluded.auto_sync_stock,
        ratio = excluded.ratio,
        updated_at = excluded.updated_at;
    `;

    await db.prepare(query).bind(
      mappingId,
      input.tenantId,
      input.masterSku,
      input.shopId,
      input.channel,
      input.externalItemId,
      input.externalSku,
      autoSync,
      ratio,
      now
    ).run();
  }

  /**
   * Retrieves all active channel mappings for a Master SKU using Composite Index
   */
  async getMappingsByMasterSku(
    db: D1Database,
    masterSku: string,
    onlyAutoSync = true
  ): Promise<ReadonlyArray<SkuChannelMappingEntity>> {
    let query = 'SELECT * FROM sku_channel_mappings WHERE master_sku = ?';
    const bindArgs: any[] = [masterSku];

    if (onlyAutoSync) {
      query += ' AND auto_sync_stock = 1';
    }

    const res = await db.prepare(query).bind(...bindArgs).all<SkuChannelMappingEntity>();
    return res.results ?? [];
  }

  /**
   * Looks up internal Master SKU from an external marketplace SKU
   */
  async findByExternalSku(
    db: D1Database,
    shopId: string,
    externalSku: string
  ): Promise<SkuChannelMappingEntity | null> {
    const res = await db
      .prepare('SELECT * FROM sku_channel_mappings WHERE shop_id = ? AND external_sku = ? LIMIT 1')
      .bind(shopId, externalSku)
      .first<SkuChannelMappingEntity>();

    return res || null;
  }

  /**
   * Lists SKU channel mappings with optional filters and pagination
   */
  async listMappings(
    db: D1Database,
    params: ListMappingsParams = {}
  ): Promise<{ mappings: ReadonlyArray<SkuChannelMappingEntity>; total: number }> {
    const whereClauses: string[] = [];
    const binds: any[] = [];

    if (params.tenantId) {
      whereClauses.push('tenant_id = ?');
      binds.push(params.tenantId);
    }
    if (params.shopId) {
      whereClauses.push('shop_id = ?');
      binds.push(params.shopId);
    }
    if (params.channel) {
      whereClauses.push('channel = ?');
      binds.push(params.channel);
    }
    if (params.masterSku) {
      whereClauses.push('master_sku = ?');
      binds.push(params.masterSku);
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const countRes = await db
      .prepare(`SELECT COUNT(*) as total FROM sku_channel_mappings ${whereSql}`)
      .bind(...binds)
      .first<{ total: number }>();
    const total = Number(countRes?.total || 0);

    const limit = Math.max(1, Math.min(params.limit || 50, 200));
    const offset = Math.max(0, params.offset || 0);

    const query = `SELECT * FROM sku_channel_mappings ${whereSql} ORDER BY updated_at DESC LIMIT ? OFFSET ?`;
    const res = await db.prepare(query).bind(...binds, limit, offset).all<SkuChannelMappingEntity>();

    return {
      mappings: res.results ?? [],
      total,
    };
  }

  /**
   * Deletes a channel SKU mapping by id
   */
  async deleteMapping(
    db: D1Database,
    id: string,
    tenantId?: string
  ): Promise<{ success: boolean; deleted: boolean }> {
    let query = 'DELETE FROM sku_channel_mappings WHERE id = ?';
    const binds: any[] = [id];
    if (tenantId) {
      query += ' AND tenant_id = ?';
      binds.push(tenantId);
    }
    const res = await db.prepare(query).bind(...binds).run();
    const changes = Number((res as any)?.meta?.changes ?? 0);
    return { success: true, deleted: changes > 0 };
  }
}
