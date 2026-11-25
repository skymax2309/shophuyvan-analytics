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
  readonly httpStatus: 400 | 404 | 409 | 503;
  constructor(code: string, message: string, httpStatus: 400 | 404 | 409 | 503 = 400) {
    super(message);
    this.code = code;
    this.httpStatus = httpStatus;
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

export interface VariantRecipeKey {
  readonly channel: string;
  readonly shopId: string;
  readonly itemId: string;
  readonly variantId: string;
}

export interface VariantRecipeDraft extends VariantRecipeKey {
  readonly id: string;
  readonly version: number;
  readonly activationState: 'DRAFT';
  readonly components: ReadonlyArray<RecipeComponent>;
  readonly createdAt: number;
}

interface RecipeDraftRow {
  id: string;
  channel: string;
  shop_id: string;
  item_id: string;
  variant_id: string;
  version: number;
  created_at: number;
  master_sku: string | null;
  quantity: number | null;
}

function exactIdentifier(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.length || value !== value.trim() || value.length > 256 ||
      /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new RecipeValidationError('INVALID_RECIPE_IDENTITY', field + ' must be a nonempty exact identifier.');
  }
  return value;
}

function recipeKey(input: unknown): VariantRecipeKey {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new RecipeValidationError('INVALID_RECIPE_IDENTITY', 'A variant identity is required.');
  }
  const raw = input as Record<string, unknown>;
  return {
    channel: exactIdentifier(raw.channel, 'channel'),
    shopId: exactIdentifier(raw.shopId, 'shopId'),
    itemId: exactIdentifier(raw.itemId, 'itemId'),
    variantId: exactIdentifier(raw.variantId, 'variantId'),
  };
}

function recipeKeyValues(key: VariantRecipeKey): string[] {
  return [key.channel, key.shopId, key.itemId, key.variantId];
}

function recipeStorageError(err: unknown): never {
  if (/no such table:\s*(?:main\.)?inventory_variant_recipe_(?:versions|components)\b/i.test(String(err))) {
    throw new RecipeValidationError('MIGRATION_0014_REQUIRED', 'Recipe storage is not ready.', 503);
  }
  throw err;
}


export class SkuMappingService {
  /** Read immutable versions of a variant draft; never falls back to seller SKU or another shop. */
  private async readDraft(db: D1Database, key: VariantRecipeKey,
    selector: { version?: number; operationId?: string } = {}): Promise<VariantRecipeDraft | null> {
    const clause = selector.operationId !== undefined ? ' AND operation_id = ?'
      : selector.version !== undefined ? ' AND version = ?' : '';
    const values: (string | number)[] = recipeKeyValues(key);
    if (selector.operationId !== undefined) values.push(selector.operationId);
    else if (selector.version !== undefined) values.push(selector.version);
    let rows: RecipeDraftRow[];
    try {
      const result = await db.prepare(`
        SELECT r.id, r.channel, r.shop_id, r.item_id, r.variant_id, r.version, r.created_at,
               c.master_sku, c.quantity
        FROM (
          SELECT id, channel, shop_id, item_id, variant_id, version, created_at
          FROM inventory_variant_recipe_versions
          WHERE channel = ? AND shop_id = ? AND item_id = ? AND variant_id = ?${clause}
          ORDER BY version DESC LIMIT 1
        ) r
        LEFT JOIN inventory_variant_recipe_components c ON c.recipe_version_id = r.id
        ORDER BY c.master_sku
      `).bind(...values).all<RecipeDraftRow>();
      rows = result.results ?? [];
    } catch (err) { return recipeStorageError(err); }
    if (!rows.length) return null;
    if (rows.some(row => row.master_sku === null || row.quantity === null)) {
      throw new RecipeValidationError('RECIPE_STORAGE_INCOMPLETE', 'Stored recipe is incomplete.', 503);
    }
    const components = [...this.normalizeRecipe(rows.map(row => ({masterSku: row.master_sku, quantity: row.quantity})))].sort((a,b) =>
      a.masterSku < b.masterSku ? -1 : a.masterSku > b.masterSku ? 1 : 0);
    return { ...key, id: rows[0].id, version: rows[0].version, createdAt: rows[0].created_at,
      activationState: 'DRAFT', components };
  }

  async getVariantRecipe(db: D1Database, identity: unknown, version?: number): Promise<VariantRecipeDraft | null> {
    const key = recipeKey(identity);
    if (version !== undefined) positiveInteger(version, 'version');
    return this.readDraft(db, key, {version});
  }

  /**
   * Save an immutable draft only. Order lifecycle must not consume it until catalog
   * attestation, pool migration and atomic reservation cutover are implemented.
   */
  async saveVariantRecipe(db: D1Database, input: unknown, operatorId: string):
      Promise<{ recipe: VariantRecipeDraft; replayed: boolean }> {
    const key = recipeKey(input);
    const raw = input as Record<string, unknown>;
    const expected = raw.expectedVersion;
    if (typeof expected !== 'number' || !Number.isSafeInteger(expected) ||
        expected < 0 || expected >= Number.MAX_SAFE_INTEGER) {
      throw new RecipeValidationError('INVALID_RECIPE_VERSION', 'expectedVersion must be a nonnegative safe integer below the maximum.');
    }
    const operationId = exactIdentifier(raw.operationId, 'operationId');
    const actor = exactIdentifier(operatorId, 'operatorId');
    const components = [...this.normalizeRecipe(raw.components)].sort((a,b) =>
      a.masterSku < b.masterSku ? -1 : a.masterSku > b.masterSku ? 1 : 0);
    const componentJson = JSON.stringify(components);
    const verifyReplay = (draft: VariantRecipeDraft) => {
      if (draft.version !== expected + 1 || JSON.stringify(draft.components) !== componentJson) {
        throw new RecipeValidationError('RECIPE_OPERATION_CONFLICT', 'Operation ID already used with a different recipe.', 409);
      }
      return { recipe: draft, replayed: true };
    };
    const replay = await this.readDraft(db, key, {operationId});
    if (replay) return verifyReplay(replay);
    const current = await this.readDraft(db, key);
    if ((current?.version ?? 0) !== expected) {
      throw new RecipeValidationError('RECIPE_VERSION_CONFLICT', 'Recipe changed; reload before saving.', 409);
    }
    const shop = await db.prepare('SELECT id FROM shops WHERE channel = ? AND shop_id = ?')
      .bind(key.channel, key.shopId).first<{id: string}>();
    if (!shop) throw new RecipeValidationError('RECIPE_SHOP_NOT_FOUND', 'Canonical shop identity not found.', 404);
    const preview = await this.previewRecipe(db, components);
    if (preview.components.some(component => component.state === 'PENDING_MAPPING')) {
      throw new RecipeValidationError('RECIPE_COMPONENT_NOT_FOUND', 'A physical master SKU is missing.');
    }
    const id = crypto.randomUUID();
    const now = Date.now();
    try {
      // Both statements are one D1 transaction. NOT NULL constraints reject a stale
      // version/shop or a deleted component rather than leaving a partial recipe.
      await db.batch([
        db.prepare(`
          INSERT INTO inventory_variant_recipe_versions
            (id, channel, shop_id, item_id, variant_id, version, operation_id, created_by, created_at)
          VALUES (?, ?, ?, ?, ?, (
            SELECT CASE WHEN EXISTS (SELECT 1 FROM shops WHERE channel = ? AND shop_id = ?)
              AND COALESCE((SELECT MAX(version) FROM inventory_variant_recipe_versions
                WHERE channel = ? AND shop_id = ? AND item_id = ? AND variant_id = ?), 0) = ?
              THEN ? ELSE NULL END
          ), ?, ?, ?)
        `).bind(id, ...recipeKeyValues(key), key.channel, key.shopId, ...recipeKeyValues(key),
          expected, expected + 1, operationId, actor, now),
        db.prepare(`
          INSERT INTO inventory_variant_recipe_components (recipe_version_id, master_sku, quantity)
          SELECT ?, CASE WHEN EXISTS (
            SELECT 1 FROM inventory i WHERE i.sku = json_extract(c.value, '$.masterSku')
          ) THEN json_extract(c.value, '$.masterSku') ELSE NULL END,
            json_extract(c.value, '$.quantity') FROM json_each(?) c
        `).bind(id, componentJson),
      ]);
    } catch (err) {
      // An ambiguous transport timeout can occur after commit: verify the exact
      // operation and payload before allowing a replay or reporting failure.
      const recovered = await this.readDraft(db, key, {operationId});
      if (recovered) return verifyReplay(recovered);
      const latest = await this.readDraft(db, key);
      if ((latest?.version ?? 0) !== expected) {
        throw new RecipeValidationError('RECIPE_VERSION_CONFLICT', 'Recipe changed; reload before saving.', 409);
      }
      return recipeStorageError(err);
    }
    const saved = await this.readDraft(db, key, {operationId});
    if (!saved) throw new RecipeValidationError('RECIPE_READBACK_FAILED', 'Recipe save could not be verified.', 503);
    const verified = verifyReplay(saved);
    return { recipe: verified.recipe, replayed: false };
  }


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
