/**
 * Canonical Inventory Reconciliation & Cost Batch Writers (Internal to InventoryLedgerService)
 *
 * All D1 mutations to `inventory`, `inventory_products`, and `stock_movements_ledger` MUST flow
 * through `InventoryLedgerService`. This helper module keeps `inventory-ledger.service.ts` modular
 * and enforces atomic CAS, partial-batch idempotent retry, and policy-driven defaults.
 */

import {
  buildConditionalCostProvenanceUpsertStatement,
  buildCostProvenanceUpsertStatement,
  hasSystemAuthSettingsTable,
  type InventoryDefaultsPolicy,
} from './inventory-defaults.config.ts';

const inventoryProductsTableCache = new WeakSet<object>();

async function hasInventoryProductsTable(db: D1Database): Promise<boolean> {
  if (!db || typeof db !== 'object' || typeof db.prepare !== 'function') return false;
  if (inventoryProductsTableCache.has(db as unknown as object)) return true;
  try {
    const stmt = db.prepare('PRAGMA table_info(inventory_products)') as any;
    if (!stmt || typeof stmt.all !== 'function') return false;
    const res = await stmt.all();
    const rows = Array.isArray(res?.results) ? res.results : [];
    const found = rows.some((r: any) => String(r?.name ?? '').trim() === 'sku');
    if (found) inventoryProductsTableCache.add(db as unknown as object);
    return found;
  } catch {
    return false;
  }
}

const MAX_D1_CHUNK_SKUS = 20;
const BATCH_ID_RE = /^[A-Za-z0-9._:-]{1,96}$/;
export const MAX_SKU_COST_VND = 1_000_000_000;

export interface ReconciliationUpdateItem {
  readonly sku: string;
  readonly currentStock: number;
  readonly reservedQuantity: number;
  readonly targetStock: number;
  readonly delta: number;
  readonly expectedUpdatedAt?: number;
}

export interface ReconciliationCreateItem {
  readonly sku: string;
  readonly productName: string;
  readonly targetStock: number;
  readonly sellingPrice: number | null;
}

export interface MarketplaceReconciliationWriteResult {
  readonly batchId: string;
  readonly updatedAppliedCount: number;
  readonly createdAppliedCount: number;
  readonly replayedCount: number;
  readonly committedNowMs: number;
}

export interface CanonicalSkuCostUpdateResult {
  readonly updatedCount: number;
  readonly skippedNotInInventory: ReadonlyArray<string>;
  readonly items: ReadonlyArray<{
    readonly sku: string;
    readonly previousCostPrice: number;
    readonly costPrice: number;
    readonly updatedAt: number;
  }>;
}

export interface LedgerWriterSupport {
  readonly createError: (
    code: string,
    httpStatus: 400 | 403 | 404 | 409 | 500 | 503,
    message: string
  ) => Error;
  readonly invalidateCaches: (db: D1Database, sku?: string) => void;
  readonly isMissingTable: (err: unknown) => boolean;
}

async function loadExistingIdempotencyKeys(
  db: D1Database,
  keys: ReadonlyArray<string>
): Promise<Set<string>> {
  const existing = new Set<string>();
  if (keys.length === 0) return existing;
  const placeholders = keys.map(() => '?').join(',');
  const res = await db
    .prepare(`SELECT idempotency_key FROM stock_movements_ledger WHERE idempotency_key IN (${placeholders})`)
    .bind(...keys)
    .all<{ idempotency_key: string }>();
  for (const r of res?.results ?? []) {
    if (r?.idempotency_key) existing.add(String(r.idempotency_key));
  }
  return existing;
}

/**
 * Applies marketplace-reconciled 1:1 stock updates and missing SKU creations in bounded chunks
 * with atomic CAS (`updated_at` / `stock_quantity` / `reserved_quantity`), idempotent chunk replay
 * for partial-batch retries, and policy-backed defaults (never hardcoding rack `'A-01'`).
 */
export async function executeMarketplaceReconciliationBatch(
  db: D1Database,
  params: {
    readonly batchId: string;
    readonly operatorId: string;
    readonly updates: ReadonlyArray<ReconciliationUpdateItem>;
    readonly creates: ReadonlyArray<ReconciliationCreateItem>;
    readonly policy: InventoryDefaultsPolicy;
    readonly note?: string;
  },
  support: LedgerWriterSupport
): Promise<MarketplaceReconciliationWriteResult> {
  if (!BATCH_ID_RE.test(String(params.batchId || ''))) {
    throw support.createError('INVALID_BATCH_ID', 400, 'batchId must be 1..96 valid characters.');
  }
  const now = Date.now();
  const operatorId = (params.operatorId || 'system').trim() || 'system';
  const note = params.note?.trim() || `Đồng bộ tồn chuẩn từ API Sàn (${params.batchId})`;

  const runSyncChunkWithConflictGuard = async (stmts: D1PreparedStatement[], appliedBeforeCount: number) => {
    if (stmts.length === 0) return;
    try {
      await db.batch(stmts);
    } catch (err) {
      const msg = String(err instanceof Error ? err.message : err);
      if (/NOT NULL constraint failed:\s*stock_movements_ledger\.sku|UNIQUE constraint failed/i.test(msg)) {
        const partialNote =
          appliedBeforeCount > 0
            ? ` (batchId=${params.batchId} đã ghi ${appliedBeforeCount} SKU trước đó; vui lòng tải lại xem trước hoặc hoàn tác lô)`
            : '';
        throw support.createError(
          'INVENTORY_CONFLICT',
          409,
          `Dữ liệu tồn kho đã thay đổi đồng thời trong lúc áp dụng. Vui lòng xem trước lại.${partialNote}`
        );
      }
      throw err;
    }
  };

  let committedBeforeCount = 0;
  let updatedAppliedCount = 0;
  let createdAppliedCount = 0;
  let replayedCount = 0;

  // 1. Update existing Master SKUs in bounded batches
  for (let i = 0; i < params.updates.length; i += MAX_D1_CHUNK_SKUS) {
    const chunk = params.updates.slice(i, i + MAX_D1_CHUNK_SKUS);
    const chunkKeys = chunk.map((u) => `mkt_sync:${params.batchId}:upd:${u.sku}`);
    const existingKeys = await loadExistingIdempotencyKeys(db, chunkKeys);

    const stmts: D1PreparedStatement[] = [];
    let chunkPendingSkus = 0;
    for (let j = 0; j < chunk.length; j++) {
      const u = chunk[j];
      const idemKey = chunkKeys[j];
      if (existingKeys.has(idemKey)) {
        replayedCount++;
        committedBeforeCount++;
        continue;
      }
      chunkPendingSkus++;
      const movId = `mov_${now}_u_${i + j}_${crypto.randomUUID().slice(0, 6)}`;
      const hasUpdatedAtCas = typeof u.expectedUpdatedAt === 'number' && Number.isFinite(u.expectedUpdatedAt);
      const nextUpdatedAt = hasUpdatedAtCas ? Math.max(now, Math.trunc(u.expectedUpdatedAt!) + 1) : now;
      const casWhere = hasUpdatedAtCas
        ? 'sku = ? AND stock_quantity = ? AND reserved_quantity = ? AND updated_at = ?'
        : 'sku = ? AND stock_quantity = ? AND reserved_quantity = ?';
      const casBinds: unknown[] = hasUpdatedAtCas
        ? [u.sku, u.currentStock, u.reservedQuantity, u.expectedUpdatedAt]
        : [u.sku, u.currentStock, u.reservedQuantity];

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
                WHERE ${casWhere} AND ? >= reserved_quantity
              ) THEN ? ELSE NULL END,
              NULL, NULL, ?, 'BULK_ADJUST', ?, 0, ?, ?, ?, ?, ?
            )`
          )
          .bind(
            movId,
            idemKey,
            ...casBinds,
            u.targetStock,
            u.sku,
            params.batchId,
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
             WHERE ${casWhere}`
          )
          .bind(u.targetStock, nextUpdatedAt, ...casBinds)
      );
    }
    await runSyncChunkWithConflictGuard(stmts, committedBeforeCount);
    updatedAppliedCount += chunkPendingSkus;
    committedBeforeCount += chunkPendingSkus;
  }

  // 2. Create missing 1:1 SKUs in bounded batches with atomic CAS against concurrent creation
  for (let i = 0; i < params.creates.length; i += MAX_D1_CHUNK_SKUS) {
    const chunk = params.creates.slice(i, i + MAX_D1_CHUNK_SKUS);
    const chunkKeys = chunk.map((c) => `mkt_sync:${params.batchId}:crt:${c.sku}`);
    const existingKeys = await loadExistingIdempotencyKeys(db, chunkKeys);

    const stmts: D1PreparedStatement[] = [];
    let chunkPendingSkus = 0;
    for (let j = 0; j < chunk.length; j++) {
      const c = chunk[j];
      const idemKey = chunkKeys[j];
      if (existingKeys.has(idemKey)) {
        replayedCount++;
        committedBeforeCount++;
        continue;
      }
      chunkPendingSkus++;
      const invId = `inv-${crypto.randomUUID().slice(0, 12)}`;
      const prodId = `prod-${crypto.randomUUID().slice(0, 12)}`;
      const movId = `mov_${now}_c_${i + j}_${crypto.randomUUID().slice(0, 6)}`;
      // inventory & inventory_products declare cost_price / selling_price / unit_price NOT NULL;
      // bind 0 only at persistence layer while weight_g stays NULL (explicitly unknown).
      const persistedSellingPrice = c.sellingPrice ?? 0;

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
          .bind(movId, idemKey, c.sku, c.sku, params.batchId, c.targetStock, c.targetStock, operatorId, note, now)
      );
      stmts.push(
        db
          .prepare(
            `INSERT INTO inventory (
              id, sku, barcode, product_name, shelf_location,
              stock_quantity, reserved_quantity, min_stock_alert,
              cost_price, selling_price, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, 0, ?, ?)`
          )
          .bind(
            invId,
            c.sku,
            c.sku,
            c.productName,
            params.policy.marketplaceUnassignedShelfLocation,
            c.targetStock,
            params.policy.minStockAlert,
            persistedSellingPrice,
            now
          )
      );
      stmts.push(
        db
          .prepare(
            `INSERT OR IGNORE INTO inventory_products (
              id, sku, parent_sku, variant_name, category_tag, status,
              unit_price, cost_price, weight_g, lead_time_days, safety_buffer, updated_at
            ) VALUES (?, ?, NULL, NULL, NULL, 'ACTIVE', ?, 0, NULL, ?, ?, ?)`
          )
          .bind(
            prodId,
            c.sku,
            persistedSellingPrice,
            params.policy.leadTimeDays,
            params.policy.safetyBuffer,
            now
          )
      );
      if (await hasSystemAuthSettingsTable(db)) {
        const provStmt = buildCostProvenanceUpsertStatement(db, c.sku, 'UNKNOWN', now);
        if (provStmt) stmts.push(provStmt);
      }
    }
    await runSyncChunkWithConflictGuard(stmts, committedBeforeCount);
    createdAppliedCount += chunkPendingSkus;
    committedBeforeCount += chunkPendingSkus;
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
        params.batchId,
        `Marketplace sync batch ${params.batchId}: updated=${updatedAppliedCount}, created=${createdAppliedCount}, replayed=${replayedCount}`,
        now
      )
      .run();
  } catch {
    // Non-fatal in minimal fixtures without audit_logs
  }

  support.invalidateCaches(db);

  return {
    batchId: params.batchId,
    updatedAppliedCount,
    createdAppliedCount,
    replayedCount,
    committedNowMs: now,
  };
}

/**
 * Canonical owner writer for batch-updating `inventory.cost_price` and `inventory_products.cost_price`.
 * Never creates phantom SKUs or mutates stock quantities.
 */
export async function executeBatchSkuCostUpdate(
  db: D1Database,
  rawItems: unknown,
  actorId: string,
  support: LedgerWriterSupport
): Promise<CanonicalSkuCostUpdateResult> {
  if (!Array.isArray(rawItems) || rawItems.length === 0 || rawItems.length > 50) {
    throw support.createError('INVALID_SKU_COST_PAYLOAD', 400, 'items must contain between 1 and 50 SKU entries.');
  }
  const seen = new Set<string>();
  const normalized: Array<{ normSku: string; rawSku: string; costPrice: number }> = [];
  for (const entry of rawItems) {
    if (!entry || typeof entry !== 'object') {
      throw support.createError('INVALID_SKU_COST_PAYLOAD', 400, 'Each SKU cost item must be an object.');
    }
    const rawSku = typeof (entry as any).sku === 'string' ? (entry as any).sku.trim() : '';
    if (!rawSku || rawSku.length > 128 || /[\x00-\x1f]/.test(rawSku)) {
      throw support.createError('INVALID_SKU_COST_PAYLOAD', 400, 'Invalid SKU string.');
    }
    const normSku = rawSku.toUpperCase();
    if (seen.has(normSku)) {
      throw support.createError('INVALID_SKU_COST_PAYLOAD', 400, `Duplicate SKU in request: ${rawSku}`);
    }
    const cp = Number((entry as any).costPrice);
    if (!Number.isSafeInteger(cp) || cp < 0 || cp > MAX_SKU_COST_VND) {
      throw support.createError(
        'INVALID_SKU_COST_PAYLOAD',
        400,
        `costPrice for ${rawSku} must be an integer between 0 and ${MAX_SKU_COST_VND}.`
      );
    }
    seen.add(normSku);
    normalized.push({ normSku, rawSku, costPrice: cp });
  }

  const hasInvProds = await hasInventoryProductsTable(db);
  const hasSettings = await hasSystemAuthSettingsTable(db);
  const actor = typeof actorId === 'string' && actorId.trim() ? actorId.trim().slice(0, 128) : 'admin';
  const skippedNotInInventory: string[] = [];
  const committedByNorm = new Map<
    string,
    { id: string; sku: string; previousCostPrice: number; costPrice: number; updatedAt: number }
  >();
  let pendingItems = [...normalized];
  let firstPass = true;
  const MAX_CAS_ATTEMPTS = 8;
  let lastCasStamp = 0;
  const nextCasStamp = (prevUpdatedAt: number): number => {
    const next = Math.max(Date.now(), prevUpdatedAt + 1, lastCasStamp + 1);
    lastCasStamp = next;
    return next;
  };

  for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS && pendingItems.length > 0; attempt++) {
    const existingRows =
      (
        await db
          .prepare(
            'SELECT id, sku, cost_price, updated_at FROM inventory WHERE UPPER(TRIM(sku)) IN (SELECT value FROM json_each(?))'
          )
          .bind(JSON.stringify(pendingItems.map((n) => n.normSku)))
          .all<{ id?: string; sku?: string; cost_price?: number; updated_at?: number }>()
      )?.results ?? [];
    const byNorm = new Map<string, { id: string; sku: string; previousCostPrice: number; previousUpdatedAt: number }>();
    for (const r of existingRows) {
      const sku = String(r?.sku || '').trim();
      const norm = sku.toUpperCase();
      if (norm && r?.id) {
        byNorm.set(norm, {
          id: String(r.id),
          sku,
          previousCostPrice: Math.max(0, Math.round(Number(r?.cost_price ?? 0))),
          previousUpdatedAt: Number(r?.updated_at ?? 0) || 0,
        });
      }
    }

    const baseNow = Date.now();
    const attemptUpdates: Array<{
      normSku: string;
      id: string;
      sku: string;
      previousCostPrice: number;
      previousUpdatedAt: number;
      costPrice: number;
      updatedAt: number;
    }> = [];
    for (const item of pendingItems) {
      const match = byNorm.get(item.normSku);
      if (!match) {
        if (firstPass) skippedNotInInventory.push(item.rawSku);
        continue;
      }
      const nextUpdatedAt = nextCasStamp(match.previousUpdatedAt);
      attemptUpdates.push({
        normSku: item.normSku,
        id: match.id,
        sku: match.sku,
        previousCostPrice: match.previousCostPrice,
        previousUpdatedAt: match.previousUpdatedAt,
        costPrice: item.costPrice,
        updatedAt: nextUpdatedAt,
      });
    }
    firstPass = false;

    if (attemptUpdates.length === 0) {
      pendingItems = [];
      break;
    }

    const stmts: D1PreparedStatement[] = [];
    const trackedUpdates: Array<{ normSku: string; updateIdx: number; entry: (typeof attemptUpdates)[number] }> = [];
    for (const u of attemptUpdates) {
      const updateIdx = stmts.length;
      stmts.push(
        db
          .prepare('UPDATE inventory SET cost_price = ?, updated_at = ? WHERE id = ? AND cost_price = ? AND updated_at = ?')
          .bind(u.costPrice, u.updatedAt, u.id, u.previousCostPrice, u.previousUpdatedAt)
      );
      trackedUpdates.push({ normSku: u.normSku, updateIdx, entry: u });

      if (hasInvProds) {
        stmts.push(
          db
            .prepare(
              `UPDATE inventory_products SET cost_price = ?, updated_at = ?
               WHERE UPPER(TRIM(sku)) = ?
                 AND EXISTS (SELECT 1 FROM inventory i WHERE i.id = ? AND i.cost_price = ? AND i.updated_at = ?)`
            )
            .bind(u.costPrice, u.updatedAt, u.sku.toUpperCase(), u.id, u.costPrice, u.updatedAt)
        );
      }
      if (hasSettings) {
        const provStmt = buildConditionalCostProvenanceUpsertStatement(
          db,
          u.sku,
          u.costPrice === 0 ? 'VERIFIED_ZERO' : 'CONFIGURED',
          u.updatedAt,
          u.id,
          u.updatedAt,
          u.costPrice
        );
        if (provStmt) stmts.push(provStmt);
      }
    }

    const results =
      typeof db.batch === 'function'
        ? await db.batch(stmts)
        : await (async () => {
            const out: any[] = [];
            for (const s of stmts) out.push(await s.run());
            return out;
          })();

    const retryNorms = new Set<string>();
    for (const tracked of trackedUpdates) {
      const ch = Number((results?.[tracked.updateIdx] as any)?.meta?.changes ?? 0);
      if (ch === 1) {
        committedByNorm.set(tracked.normSku, {
          id: tracked.entry.id,
          sku: tracked.entry.sku,
          previousCostPrice: tracked.entry.previousCostPrice,
          costPrice: tracked.entry.costPrice,
          updatedAt: tracked.entry.updatedAt,
        });
      } else {
        retryNorms.add(tracked.normSku);
      }
    }
    pendingItems = pendingItems.filter((p) => retryNorms.has(p.normSku));
  }

  if (pendingItems.length > 0) {
    throw support.createError(
      'SKU_COST_CAS_CONFLICT',
      409,
      `Concurrent cost update conflict on SKU(s): ${pendingItems.map((p) => p.rawSku).join(', ')}`
    );
  }

  const updates = normalized
    .map((n) => committedByNorm.get(n.normSku))
    .filter((u): u is NonNullable<typeof u> => Boolean(u));

  if (updates.length > 0) {
    const auditStamp = updates[0].updatedAt;
    try {
      await db
        .prepare(
          `INSERT INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
           VALUES (?, ?, 'FINANCE_SKU_COST_UPDATED', 'INVENTORY', ?, ?, ?)`
        )
        .bind(
          `fin_cogs_${auditStamp}_${Math.random().toString(36).slice(2, 8)}`,
          actor,
          updates.map((u) => u.sku).slice(0, 5).join(','),
          JSON.stringify(updates.map((u) => ({ sku: u.sku, costPrice: u.costPrice }))),
          auditStamp
        )
        .run();
    } catch {
      // Audit table may be absent in minimal fixtures
    }
    support.invalidateCaches(db);
  }

  return {
    updatedCount: updates.length,
    skippedNotInInventory,
    items: updates.map((u) => ({
      sku: u.sku,
      previousCostPrice: u.previousCostPrice,
      costPrice: u.costPrice,
      updatedAt: u.updatedAt,
    })),
  };
}

/** Extracted period movement summary helper to keep `inventory-ledger.service.ts` modular (< 200KB). */
export async function executeSummarizeObservedPeriod(
  db: D1Database,
  params: { sku: string; fromEpochMs: number; toEpochMs: number },
  createError: LedgerWriterSupport['createError']
) {
  const { sku, fromEpochMs: from, toEpochMs: to } = params;
  const day = 86_400_000;
  if (
    typeof sku !== 'string' ||
    !sku.trim() ||
    sku !== sku.trim() ||
    sku.length > 256 ||
    /[\u0000-\u001f\u007f]/.test(sku) ||
    !Number.isSafeInteger(from) ||
    !Number.isSafeInteger(to) ||
    from < 0 ||
    to <= from ||
    to - from > 31 * day
  ) {
    throw createError('INVALID_REPORT_PERIOD', 400, 'Exact SKU and a period of at most 31 days are required.');
  }
  const maxRows = 2000;
  let rows: any[];
  try {
    const result = await db
      .prepare(
        'SELECT id, movement_type, delta_physical, delta_reserved, physical_after, reserved_after, created_at FROM stock_movements_ledger WHERE sku = ? AND created_at >= ? AND created_at < ? ORDER BY created_at ASC LIMIT ?'
      )
      .bind(sku, from, to, maxRows + 1)
      .all<any>();
    if (result?.success === false || !Array.isArray(result?.results)) throw new Error('Unconfirmed ledger read');
    rows = result.results;
  } catch {
    throw createError('LEDGER_READ_UNAVAILABLE', 503, 'Period movements could not be read.');
  }
  if (rows.length > maxRows) {
    throw createError('REPORT_PERIOD_TOO_DENSE', 409, 'Reduce the period; no partial totals are returned.');
  }
  const totals = {
    receipts: 0,
    fulfilled: 0,
    returns: 0,
    adjustmentIn: 0,
    adjustmentOut: 0,
    reservedAdded: 0,
    reservedReleased: 0,
    physicalDelta: 0,
    reservedDelta: 0,
  };
  const ids = new Set<string>();
  const invalid = () => createError('REPORT_MOVEMENT_UNRECONCILED', 409, 'Unrecognized or inconsistent stock movement.');
  for (const r of rows) {
    const p = r.delta_physical;
    const q = r.delta_reserved;
    if (typeof r.id !== 'string' || !r.id || ids.has(r.id) || !Number.isSafeInteger(p) || !Number.isSafeInteger(q)) {
      throw invalid();
    }
    ids.add(r.id);
    switch (r.movement_type) {
      case 'IMPORT_RECEIPT':
        if (p <= 0 || q !== 0) throw invalid();
        totals.receipts += p;
        break;
      case 'FULFILL_DEDUCT':
        if (p >= 0 || (q !== p && q !== 0)) throw invalid();
        totals.fulfilled -= p;
        break;
      case 'RETURN_RESTOCK':
        if (p <= 0 || q !== 0) throw invalid();
        totals.returns += p;
        break;
      case 'RESERVE':
        if (p !== 0 || q <= 0) throw invalid();
        break;
      case 'CANCEL_RELEASE':
        if (p !== 0 || q >= 0) throw invalid();
        break;
      case 'MANUAL_EDIT':
      case 'BULK_ADJUST':
      case 'BULK_ROLLBACK':
        if (q !== 0) throw invalid();
        if (p > 0) totals.adjustmentIn += p;
        else totals.adjustmentOut -= p;
        break;
      default:
        throw invalid();
    }
    totals.physicalDelta += p;
    totals.reservedDelta += q;
    if (q > 0) totals.reservedAdded += q;
    else totals.reservedReleased -= q;
    if (Object.values(totals).some((v) => !Number.isSafeInteger(v))) throw invalid();
  }
  const boundary = {
    state: 'NO_MOVEMENTS',
    beforeFirstPhysical: null as number | null,
    beforeFirstReserved: null as number | null,
    afterLastPhysical: null as number | null,
    afterLastReserved: null as number | null,
    discontinuities: 0,
  };
  if (rows.length) {
    let previous: any = null;
    let ambiguous = false;
    for (const row of rows) {
      if (
        !Number.isSafeInteger(row.created_at) ||
        row.created_at < from ||
        row.created_at >= to ||
        !Number.isSafeInteger(row.physical_after) ||
        !Number.isSafeInteger(row.reserved_after) ||
        row.reserved_after < 0 ||
        !Number.isSafeInteger(row.physical_after - row.delta_physical) ||
        !Number.isSafeInteger(row.reserved_after - row.delta_reserved) ||
        row.reserved_after - row.delta_reserved < 0
      ) {
        throw invalid();
      }
      if (previous) {
        if (row.created_at < previous.created_at) throw invalid();
        if (row.created_at === previous.created_at) ambiguous = true;
        else if (
          row.physical_after - row.delta_physical !== previous.physical_after ||
          row.reserved_after - row.delta_reserved !== previous.reserved_after
        ) {
          boundary.discontinuities++;
        }
      }
      previous = row;
    }
    if (ambiguous) {
      boundary.state = 'AMBIGUOUS_EVENT_ORDER';
      boundary.discontinuities = 0;
    } else if (boundary.discontinuities) {
      boundary.state = 'LEDGER_GAP';
    } else {
      boundary.state = 'RECORDED_CHAIN_CONSISTENT';
      const first = rows[0];
      const last = rows[rows.length - 1];
      boundary.beforeFirstPhysical = first.physical_after - first.delta_physical;
      boundary.beforeFirstReserved = first.reserved_after - first.delta_reserved;
      boundary.afterLastPhysical = last.physical_after;
      boundary.afterLastReserved = last.reserved_after;
    }
  }
  return {
    sku,
    fromEpochMs: from,
    toEpochMs: to,
    scope: 'GLOBAL_SKU' as const,
    status: 'OBSERVED_MOVEMENTS_ONLY' as const,
    ledgerRows: rows.length,
    openingPhysical: null,
    closingPhysical: null,
    openingReserved: null,
    closingReserved: null,
    closingAvailable: null,
    coverageVerified: false,
    observedBoundary: boundary,
    totals,
  };
}
