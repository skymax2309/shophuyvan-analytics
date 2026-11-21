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

export class SkuMappingService {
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
