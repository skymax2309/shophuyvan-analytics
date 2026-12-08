/**
 * ============================================================================
 * TIKTOK REMOTE COMMAND QUEUE & AUTHORITATIVE STOCK PUSH TARGETS (R39 SLICE 1D)
 * ============================================================================
 * Stores bounded remote commands in existing D1 table `system_auth_settings`
 * using prefix `tiktok_cmd::<shopId>::<commandId>` (zero schema migration).
 *
 * Security invariants:
 * - Commands execute ONLY through the Owner's authorized Local Chrome Bridge
 *   authenticated via TIKTOK_CATALOG_BRIDGE_SECRET (HMAC + replay nonce).
 * - PUSH_STOCK targets and quantities are derived strictly server-side from D1
 *   (`inventory` + `inventory_active_recipe_versions` + `inventory_catalog_variants`).
 *   Client-supplied quantities are NEVER accepted.
 * - Forbidden credential/cookie/token/profile-override fields are rejected.
 * ============================================================================
 */

import {
  containsForbiddenField,
  containsForbiddenProfileOverride,
  validateAndNormalizeShopId,
} from './tiktok-bridge.service.ts';

export type TikTokRemoteCommandType =
  | 'SYNC_CATALOG'
  | 'PUSH_STOCK'
  | 'VERIFY_SESSION'
  | 'SYNC_FINANCE'
  | 'SYNC_ORDERS'
  | 'SYNC_RETURNS'
  | 'FETCH_LABELS';
export type TikTokRemoteCommandStatus =
  | 'QUEUED'
  | 'RUNNING'
  | 'COMPLETED'
  | 'FAILED'
  | 'REAUTH_REQUIRED';

export interface TikTokStockPushTarget {
  readonly masterSku: string;
  readonly productId: string;
  readonly skuId: string;
  readonly externalSku: string | null;
  readonly targetQty: number;
}

export type TikTokRemoteCommandMode = 'HEAD' | 'BACKFILL' | 'TARGETED';

export interface TikTokRemoteCommand {
  readonly id: string;
  readonly shopId: string;
  readonly type: TikTokRemoteCommandType;
  readonly status: TikTokRemoteCommandStatus;
  readonly mode?: TikTokRemoteCommandMode;
  readonly requestedBy: string;
  readonly requestedFrom: string;
  readonly restart?: boolean;
  readonly startOffset?: number;
  readonly maxPages?: number;
  readonly limit?: number;
  readonly orderSns?: ReadonlyArray<string>;
  readonly targetOrderSns?: ReadonlyArray<string>;
  readonly items?: ReadonlyArray<TikTokStockPushTarget>;
  readonly claimedBy?: string | null;
  readonly claimedAt?: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly completedAt?: number | null;
  readonly errorCode?: string | null;
  readonly errorMessage?: string | null;
  readonly result?: Record<string, unknown> | null;
}

export const TIKTOK_CMD_KEY_PREFIX = 'tiktok_cmd::';
export const MAX_STOCK_PUSH_ITEMS = 50;
export const MAX_STOCK_TARGET_QTY = 999_999;
export const RUNNING_COMMAND_TIMEOUT_MS = 180_000;
export const TERMINAL_COMMAND_RETENTION_MS = 24 * 60 * 60 * 1000;
export const MAX_COMMANDS_PER_SHOP = 30;

const COMMAND_ID_RE = /^\d{13,16}_[a-f0-9]{8,16}$/;
const NUMERIC_ID_RE = /^\d{1,64}$/;
const VALID_TYPES = new Set<TikTokRemoteCommandType>([
  'SYNC_CATALOG',
  'PUSH_STOCK',
  'VERIFY_SESSION',
  'SYNC_FINANCE',
  'SYNC_ORDERS',
  'SYNC_RETURNS',
  'FETCH_LABELS',
]);
const VALID_TERMINAL_STATUSES = new Set<TikTokRemoteCommandStatus>(['COMPLETED', 'FAILED', 'REAUTH_REQUIRED']);

export class TikTokRemoteQueueError extends Error {
  readonly code: string;
  readonly httpStatus: 400 | 403 | 404 | 409 | 500;

  constructor(code: string, httpStatus: 400 | 403 | 404 | 409 | 500, message: string) {
    super(message);
    this.name = 'TikTokRemoteQueueError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

interface StoredRow {
  readonly key: string;
  readonly value: string;
  readonly updated_at: number;
}

function keyForCommand(shopId: string, commandId: string): string {
  return `${TIKTOK_CMD_KEY_PREFIX}${shopId}::${commandId}`;
}

function generateCommandId(now: number): string {
  const ts = String(Math.max(1, Math.trunc(now))).padStart(13, '0');
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${ts}_${hex}`;
}

function sanitizeSafeText(value: unknown, fallback = '', maxLen = 160): string {
  if (typeof value !== 'string') return fallback;
  const cleaned = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, maxLen) : fallback;
}

function validateStockItems(items: ReadonlyArray<TikTokStockPushTarget>): ReadonlyArray<TikTokStockPushTarget> {
  if (!Array.isArray(items) || items.length === 0) {
    throw new TikTokRemoteQueueError('STOCK_PUSH_ITEMS_REQUIRED', 400, 'At least one active SKU target is required.');
  }
  if (items.length > MAX_STOCK_PUSH_ITEMS) {
    throw new TikTokRemoteQueueError(
      'STOCK_PUSH_LIMIT_EXCEEDED',
      400,
      `Stock push batch cannot exceed ${MAX_STOCK_PUSH_ITEMS} SKU targets.`
    );
  }
  const seenSkuIds = new Set<string>();
  return items.map((item) => {
    const productId = typeof item?.productId === 'string' ? item.productId.trim() : '';
    const skuId = typeof item?.skuId === 'string' ? item.skuId.trim() : '';
    const masterSku = typeof item?.masterSku === 'string' ? item.masterSku.trim() : '';
    const externalSku = typeof item?.externalSku === 'string' && item.externalSku.trim() ? item.externalSku.trim().slice(0, 128) : null;
    const qty = Number(item?.targetQty);
    if (!NUMERIC_ID_RE.test(productId) || !NUMERIC_ID_RE.test(skuId)) {
      throw new TikTokRemoteQueueError('INVALID_STOCK_PUSH_ID', 400, 'Stock push productId and skuId must be numeric IDs.');
    }
    if (!masterSku || masterSku.length > 128) {
      throw new TikTokRemoteQueueError('INVALID_STOCK_PUSH_SKU', 400, 'Stock push masterSku is required.');
    }
    if (!Number.isSafeInteger(qty) || qty < 0 || qty > MAX_STOCK_TARGET_QTY) {
      throw new TikTokRemoteQueueError(
        'INVALID_STOCK_PUSH_QTY',
        400,
        `targetQty must be an integer between 0 and ${MAX_STOCK_TARGET_QTY}.`
      );
    }
    if (seenSkuIds.has(skuId)) {
      throw new TikTokRemoteQueueError('DUPLICATE_STOCK_PUSH_SKU', 400, `Duplicate TikTok skuId '${skuId}' in push command.`);
    }
    seenSkuIds.add(skuId);
    return {
      masterSku,
      productId,
      skuId,
      externalSku,
      targetQty: qty,
    };
  });
}

function sanitizeResultSummary(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (containsForbiddenField(raw) !== null || containsForbiddenProfileOverride(raw) !== null) {
    throw new TikTokRemoteQueueError(
      'BRIDGE_FORBIDDEN_SECRET_FIELD',
      400,
      'Command result contains forbidden credential or profile override field.'
    );
  }
  const src = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of [
    'pagesSynced',
    'variantsSynced',
    'changedCount',
    'skippedCount',
    'autoActivatedCount',
    'pushedCount',
    'skippedUnchangedCount',
    'failedCount',
    'targetCount',
    'completed',
    'revision',
    'syncedCount',
    'replayedCount',
    'estimatedSyncedCount',
    'observationCount',
    'settledCount',
    'scannedRecords',
    'unsettledSkippedCount',
    'pendingEstimatesCount',
    'skippedMissingOrderCount',
    'skippedAlreadySettledCount',
    'verifiedOrdersCount',
    'blockedOrdersCount',
    'syncedOrdersCount',
    'timelinesRefreshedCount',
    'timelinesUpdatedCount',
    'nextOffset',
    'sellerReportedTotalCount',
    'hasMore',
    'unsettledLookupCount',
    'syncedReturnsCount',
    'hydratedOrdersCount',
    'totalReportedCount',
  ]) {
    const val = src[key];
    if (typeof val === 'number' && Number.isFinite(val)) {
      out[key] = Math.trunc(val);
    } else if (typeof val === 'boolean') {
      out[key] = val;
    }
  }
  if (typeof src.message === 'string' && src.message.trim()) {
    out.message = sanitizeSafeText(src.message, '', 240);
  }
  if (typeof src.errorCode === 'string' && src.errorCode.trim()) {
    out.errorCode = sanitizeSafeText(src.errorCode, '', 64);
  }
  if (Array.isArray(src.details)) {
    out.details = src.details.slice(0, MAX_STOCK_PUSH_ITEMS).map((d) => {
      const rec = d && typeof d === 'object' ? (d as Record<string, unknown>) : {};
      return {
        skuId: typeof rec.skuId === 'string' ? rec.skuId.slice(0, 64) : null,
        status: typeof rec.status === 'string' ? sanitizeSafeText(rec.status, '', 48) : null,
        previousQty: typeof rec.previousQty === 'number' && Number.isFinite(rec.previousQty) ? Math.trunc(rec.previousQty) : null,
        targetQty: typeof rec.targetQty === 'number' && Number.isFinite(rec.targetQty) ? Math.trunc(rec.targetQty) : null,
        finalQty: typeof rec.finalQty === 'number' && Number.isFinite(rec.finalQty) ? Math.trunc(rec.finalQty) : null,
        deltaApplied: typeof rec.deltaApplied === 'number' && Number.isFinite(rec.deltaApplied) ? Math.trunc(rec.deltaApplied) : null,
        errorCode: typeof rec.errorCode === 'string' ? sanitizeSafeText(rec.errorCode, '', 64) : null,
      };
    });
  }
  return out;
}

function parseStoredCommand(row: StoredRow): { row: StoredRow; command: TikTokRemoteCommand } | null {
  try {
    const parsed = JSON.parse(row.value) as TikTokRemoteCommand;
    if (!parsed || typeof parsed !== 'object' || typeof parsed.id !== 'string' || !VALID_TYPES.has(parsed.type)) {
      return null;
    }
    return { row, command: parsed };
  } catch {
    return null;
  }
}

const VERIFIED_TIKTOK_SHOP_TTL_MS = 5 * 60 * 1000;
const MAX_VERIFIED_TIKTOK_SHOPS_PER_DB = 64;
const verifiedTikTokShopCache = new WeakMap<object, Map<string, { channel: string; expiresAt: number }>>();

async function assertTikTokShopExists(db: D1Database, cleanShopId: string): Promise<void> {
  const now = Date.now();
  const dbKey = db as unknown as object;
  let dbCache = verifiedTikTokShopCache.get(dbKey);
  const cached = dbCache?.get(cleanShopId);
  if (cached && cached.expiresAt > now && cached.channel === 'tiktok') {
    return;
  }

  const shopRow = await (
    db.prepare('SELECT channel FROM shops WHERE shop_id = ? LIMIT 1').bind(cleanShopId) as any
  ).first<{ channel: string } | null>();
  if (!shopRow) {
    throw new TikTokRemoteQueueError('SHOP_NOT_FOUND', 404, `TikTok shop '${cleanShopId}' was not found in shops table.`);
  }
  if (shopRow.channel !== 'tiktok') {
    throw new TikTokRemoteQueueError(
      'WRONG_CHANNEL_SHOP',
      403,
      `Shop '${cleanShopId}' has channel '${shopRow.channel}', expected 'tiktok'.`
    );
  }
  if (!dbCache) {
    dbCache = new Map();
    verifiedTikTokShopCache.set(dbKey, dbCache);
  }
  if (dbCache.size >= MAX_VERIFIED_TIKTOK_SHOPS_PER_DB) {
    const oldestKey = dbCache.keys().next().value;
    if (oldestKey !== undefined) dbCache.delete(oldestKey);
  }
  dbCache.set(cleanShopId, { channel: 'tiktok', expiresAt: now + VERIFIED_TIKTOK_SHOP_TTL_MS });
}

const STALE_MARKETPLACE_STATUSES = [
  'DELETED',
  'REMOVED',
  'SELLER_DELETE',
  'SHOPEE_DELETE',
  'BANNED',
  'STOPPED',
  'SUSPENDED',
  'INACTIVE',
  'DEACTIVATED',
  'UNLISTED',
  'ARCHIVED',
  'RETIRED',
  'STALE',
] as const;

const STALE_MARKETPLACE_STATUS_SQL = STALE_MARKETPLACE_STATUSES.map((s) => `'${s}'`).join(',');

export interface TikTokStockPushCursor {
  readonly afterItemId: string;
  readonly afterVariantId: string;
}

export interface TikTokStockPushBatchResult {
  readonly items: ReadonlyArray<TikTokStockPushTarget>;
  readonly hasMore: boolean;
  readonly nextCursor: TikTokStockPushCursor | null;
}

/**
 * Computes bounded batch of authoritative TikTok outbound stock targets from D1 active recipes
 * (`stock_quantity - reserved_quantity`), excluding retired/stale variants and supporting keyset
 * pagination (`afterItemId`, `afterVariantId`) across >50 mapped SKUs.
 */
export async function buildTikTokStockPushBatch(
  db: D1Database,
  shopId: string,
  opts?: {
    readonly masterSkus?: ReadonlyArray<string>;
    readonly limit?: number;
    readonly afterItemId?: string;
    readonly afterVariantId?: string;
  }
): Promise<TikTokStockPushBatchResult> {
  const cleanShopId = validateAndNormalizeShopId(shopId);
  const rawLimit = opts?.limit !== undefined ? Number(opts.limit) : MAX_STOCK_PUSH_ITEMS;
  if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > MAX_STOCK_PUSH_ITEMS) {
    throw new TikTokRemoteQueueError(
      'INVALID_STOCK_PUSH_LIMIT',
      400,
      `limit must be an integer between 1 and ${MAX_STOCK_PUSH_ITEMS}.`
    );
  }

  const afterItemRaw = typeof opts?.afterItemId === 'string' ? opts.afterItemId.trim() : '';
  const afterVarRaw = typeof opts?.afterVariantId === 'string' ? opts.afterVariantId.trim() : '';
  const hasAnyCursor = Boolean(afterItemRaw || afterVarRaw);
  if (hasAnyCursor && (!NUMERIC_ID_RE.test(afterItemRaw) || !NUMERIC_ID_RE.test(afterVarRaw))) {
    throw new TikTokRemoteQueueError(
      'INVALID_STOCK_PUSH_CURSOR',
      400,
      'afterItemId and afterVariantId must both be numeric identifiers when provided.'
    );
  }

  let skuFilterSet: Set<string> | null = null;
  if (opts?.masterSkus !== undefined) {
    if (!Array.isArray(opts.masterSkus)) {
      throw new TikTokRemoteQueueError('INVALID_MASTER_SKUS', 400, 'masterSkus must be an array of SKU strings.');
    }
    const cleaned = opts.masterSkus.map((s) => (typeof s === 'string' ? s.trim() : '')).filter(Boolean);
    if (cleaned.length === 0) {
      throw new TikTokRemoteQueueError(
        'INVALID_MASTER_SKUS',
        400,
        'masterSkus must contain at least one non-empty SKU when provided.'
      );
    }
    skuFilterSet = new Set(cleaned);
  }

  let rows: Array<{
    item_id: string;
    variant_id: string;
    external_sku: string | null;
    master_sku: string;
    ratio: number;
    stock_quantity: number;
    reserved_quantity: number;
  }> = [];

  try {
    const cursorSql = hasAnyCursor ? ' AND (a.item_id > ? OR (a.item_id = ? AND a.variant_id > ?))' : '';
    const sql = `SELECT
        a.item_id,
        a.variant_id,
        json_extract(c.content_json, '$.externalSku') AS external_sku,
        rc.master_sku,
        rc.quantity AS ratio,
        i.stock_quantity,
        i.reserved_quantity
       FROM inventory_active_recipe_versions a
       JOIN inventory_variant_recipe_versions r ON r.id = a.recipe_version_id
       JOIN inventory_variant_recipe_components rc ON rc.recipe_version_id = r.id
       JOIN inventory_catalog_variants c
         ON c.channel = a.channel AND c.shop_id = a.shop_id
        AND c.item_id = a.item_id AND c.variant_id = a.variant_id
       JOIN inventory i ON i.sku = rc.master_sku
       WHERE a.channel = 'tiktok' AND a.shop_id = ? AND c.retired_at IS NULL
         AND UPPER(TRIM(COALESCE(json_extract(c.content_json, '$.status'), ''))) NOT IN (${STALE_MARKETPLACE_STATUS_SQL})${cursorSql}
       ORDER BY a.item_id ASC, a.variant_id ASC, rc.master_sku ASC`;
    const stmt = hasAnyCursor
      ? db.prepare(sql).bind(cleanShopId, afterItemRaw, afterItemRaw, afterVarRaw)
      : db.prepare(sql).bind(cleanShopId);
    const res = await stmt.all<any>();
    rows = res.results ?? [];
  } catch (err) {
    if (/no such table/i.test(String(err))) {
      return { items: [], hasMore: false, nextCursor: null };
    }
    throw err;
  }

  type Group = {
    productId: string;
    skuId: string;
    externalSku: string | null;
    components: Array<{ masterSku: string; ratio: number; available: number }>;
  };
  const groups = new Map<string, Group>();
  for (const r of rows) {
    const productId = typeof r.item_id === 'string' ? r.item_id.trim() : '';
    const skuId = typeof r.variant_id === 'string' ? r.variant_id.trim() : '';
    if (!NUMERIC_ID_RE.test(productId) || !NUMERIC_ID_RE.test(skuId)) continue;
    const key = `${productId}:${skuId}`;
    let g = groups.get(key);
    if (!g) {
      g = {
        productId,
        skuId,
        externalSku:
          typeof r.external_sku === 'string' && r.external_sku.trim() ? r.external_sku.trim() : null,
        components: [],
      };
      groups.set(key, g);
    }
    const physical = Number(r.stock_quantity ?? 0);
    const reserved = Number(r.reserved_quantity ?? 0);
    const avail = Number.isFinite(physical) && Number.isFinite(reserved) ? Math.max(0, Math.trunc(physical - reserved)) : 0;
    const ratio = Math.max(1, Number.isFinite(Number(r.ratio)) ? Math.trunc(Number(r.ratio)) : 1);
    g.components.push({ masterSku: String(r.master_sku), ratio, available: avail });
  }

  const out: TikTokStockPushTarget[] = [];
  let hasMore = false;
  for (const g of groups.values()) {
    if (g.components.length === 0) continue;
    if (skuFilterSet && !g.components.some((c) => skuFilterSet!.has(c.masterSku))) {
      continue;
    }
    if (out.length >= rawLimit) {
      hasMore = true;
      break;
    }
    let minSets = MAX_STOCK_TARGET_QTY;
    for (const comp of g.components) {
      const sets = Math.floor(comp.available / comp.ratio);
      if (sets < minSets) minSets = sets;
    }
    const targetQty = Math.min(MAX_STOCK_TARGET_QTY, Math.max(0, minSets));
    out.push({
      masterSku: g.components[0].masterSku,
      productId: g.productId,
      skuId: g.skuId,
      externalSku: g.externalSku,
      targetQty,
    });
  }

  const last = out.length > 0 ? out[out.length - 1] : null;
  return {
    items: out,
    hasMore,
    nextCursor: hasMore && last ? { afterItemId: last.productId, afterVariantId: last.skuId } : null,
  };
}

/**
 * Backward-compatible single-batch wrapper returning authoritative TikTok stock push items.
 */
export async function buildTikTokStockPushItems(
  db: D1Database,
  shopId: string,
  opts?: { readonly masterSkus?: ReadonlyArray<string>; readonly limit?: number }
): Promise<ReadonlyArray<TikTokStockPushTarget>> {
  const batch = await buildTikTokStockPushBatch(db, shopId, opts);
  return batch.items;
}

const PRUNE_TERMINAL_COOLDOWN_MS = 5 * 60 * 1000;
const lastPruneAtByDb = new WeakMap<object, Map<string, number>>();

export class TikTokRemoteQueueService {
  private async loadShopEntries(
    db: D1Database,
    cleanShopId: string,
    now: number,
    pruneTerminal: boolean
  ): Promise<Array<{ row: StoredRow; command: TikTokRemoteCommand }>> {
    const prefix = `${TIKTOK_CMD_KEY_PREFIX}${cleanShopId}::`;
    const prefixUpper = `${TIKTOK_CMD_KEY_PREFIX}${cleanShopId}:;`;
    const res = await db
      .prepare(
        `SELECT key, value, updated_at
         FROM system_auth_settings
         WHERE key >= ? AND key < ?
         ORDER BY key ASC
         LIMIT 100`
      )
      .bind(prefix, prefixUpper)
      .all<StoredRow>();

    const rawRows = res.results ?? [];
    const parsed: Array<{ row: StoredRow; command: TikTokRemoteCommand }> = [];
    const corruptKeysToDelete: string[] = [];

    for (const r of rawRows) {
      const item = parseStoredCommand(r);
      if (!item) {
        if (pruneTerminal) {
          corruptKeysToDelete.push(r.key);
        }
        continue;
      }

      // Expire stale RUNNING commands so a crashed PC worker never locks the queue.
      const cmd = item.command;
      if (cmd.status === 'RUNNING') {
        const runningSince = Number(cmd.claimedAt || cmd.updatedAt || cmd.createdAt || 0);
        if (now - runningSince > RUNNING_COMMAND_TIMEOUT_MS) {
          const expired: TikTokRemoteCommand = {
            ...cmd,
            status: 'FAILED',
            updatedAt: now,
            completedAt: now,
            errorCode: 'COMMAND_EXECUTION_TIMEOUT',
            errorMessage: 'PC local bridge did not complete the command within 180s.',
          };
          const casRes = await db
            .prepare('UPDATE system_auth_settings SET value = ?, updated_at = ? WHERE key = ? AND updated_at = ?')
            .bind(JSON.stringify(expired), now, r.key, r.updated_at)
            .run();
          if ((casRes?.meta?.changes ?? 0) === 1) {
            parsed.push({
              row: { key: r.key, value: JSON.stringify(expired), updated_at: now },
              command: expired,
            });
            continue;
          }
        }
      }
      parsed.push(item);
    }

    if (!pruneTerminal) {
      return parsed;
    }

    const dbKey = (db && typeof db === 'object' ? db : {}) as object;
    let dbPruneMap = lastPruneAtByDb.get(dbKey);
    if (!dbPruneMap) {
      dbPruneMap = new Map<string, number>();
      lastPruneAtByDb.set(dbKey, dbPruneMap);
    }
    const lastPruneAt = dbPruneMap.get(cleanShopId) ?? 0;
    const mustPruneForCap = parsed.length > MAX_COMMANDS_PER_SHOP;
    const clockRewound = lastPruneAt > 0 && now < lastPruneAt;
    const shouldPruneNow =
      corruptKeysToDelete.length > 0 ||
      mustPruneForCap ||
      clockRewound ||
      now - lastPruneAt >= PRUNE_TERMINAL_COOLDOWN_MS;
    if (!shouldPruneNow) {
      return parsed;
    }
    dbPruneMap.set(cleanShopId, now);

    // Prune terminal commands older than 24h or exceeding MAX_COMMANDS_PER_SHOP (FIFO) in ONE batched DELETE.
    const kept: Array<{ row: StoredRow; command: TikTokRemoteCommand }> = [];
    const keysToDelete: string[] = [...corruptKeysToDelete];
    const excessTerminalNeeded = Math.max(0, parsed.length - MAX_COMMANDS_PER_SHOP);
    let droppedForCap = 0;

    for (const entry of parsed) {
      const isTerminal = VALID_TERMINAL_STATUSES.has(entry.command.status);
      const ageMs = now - Number(entry.command.completedAt || entry.command.updatedAt || entry.command.createdAt || 0);
      if (isTerminal && (ageMs > TERMINAL_COMMAND_RETENTION_MS || droppedForCap < excessTerminalNeeded)) {
        keysToDelete.push(entry.row.key);
        if (ageMs <= TERMINAL_COMMAND_RETENTION_MS) {
          droppedForCap++;
        }
        continue;
      }
      kept.push(entry);
    }

    if (keysToDelete.length > 0) {
      const ph = keysToDelete.map(() => '?').join(', ');
      await db.prepare(`DELETE FROM system_auth_settings WHERE key IN (${ph})`).bind(...keysToDelete).run();
    }

    return kept;
  }

  async enqueueCommand(
    db: D1Database,
    params: {
      readonly shopId: string;
      readonly type: TikTokRemoteCommandType;
      readonly mode?: TikTokRemoteCommandMode;
      readonly requestedBy: string;
      readonly requestedFrom?: string;
      readonly restart?: boolean;
      readonly startOffset?: number;
      readonly maxPages?: number;
      readonly limit?: number;
      readonly orderSns?: ReadonlyArray<string>;
      readonly targetOrderSns?: ReadonlyArray<string>;
      readonly items?: ReadonlyArray<TikTokStockPushTarget>;
      readonly now?: number;
    }
  ): Promise<{ readonly command: TikTokRemoteCommand; readonly deduplicated: boolean }> {
    const cleanShopId = validateAndNormalizeShopId(params.shopId);
    if (!VALID_TYPES.has(params.type)) {
      throw new TikTokRemoteQueueError('INVALID_COMMAND_TYPE', 400, `Unsupported command type '${String(params.type)}'.`);
    }
    if (containsForbiddenField(params) !== null || containsForbiddenProfileOverride(params) !== null) {
      throw new TikTokRemoteQueueError(
        'BRIDGE_FORBIDDEN_SECRET_FIELD',
        400,
        'Command payload contains forbidden credential or profile override fields.'
      );
    }
    await assertTikTokShopExists(db, cleanShopId);

    const now = params.now ?? Date.now();
    const entries = await this.loadShopEntries(db, cleanShopId, now, true);

    let validatedItems: ReadonlyArray<TikTokStockPushTarget> | undefined;
    if (params.type === 'PUSH_STOCK') {
      validatedItems = validateStockItems(params.items ?? []);
    }

    let cleanMode: TikTokRemoteCommandMode | undefined;
    if (params.mode !== undefined) {
      const m = String(params.mode).trim().toUpperCase();
      if (m !== 'HEAD' && m !== 'BACKFILL' && m !== 'TARGETED') {
        throw new TikTokRemoteQueueError('INVALID_COMMAND_OPTIONS', 400, 'mode must be HEAD, BACKFILL, or TARGETED.');
      }
      if (m === 'BACKFILL' && params.type !== 'SYNC_ORDERS') {
        throw new TikTokRemoteQueueError('INVALID_COMMAND_OPTIONS', 400, 'BACKFILL mode is only supported on SYNC_ORDERS.');
      }
      if (m === 'TARGETED' && params.type !== 'SYNC_FINANCE') {
        throw new TikTokRemoteQueueError('INVALID_COMMAND_OPTIONS', 400, 'TARGETED mode is only supported on SYNC_FINANCE.');
      }
      cleanMode = m as TikTokRemoteCommandMode;
    }

    let cleanStartOffset: number | undefined;
    if (params.startOffset !== undefined) {
      if (params.type !== 'SYNC_ORDERS') {
        throw new TikTokRemoteQueueError('INVALID_COMMAND_OPTIONS', 400, 'startOffset is only supported on SYNC_ORDERS.');
      }
      const off = Number(params.startOffset);
      if (!Number.isInteger(off) || off < 0 || off > 100_000) {
        throw new TikTokRemoteQueueError('INVALID_COMMAND_OPTIONS', 400, 'startOffset must be an integer between 0 and 100000.');
      }
      cleanStartOffset = off;
    }

    let cleanTargetOrderSns: ReadonlyArray<string> | undefined;
    if (params.targetOrderSns !== undefined) {
      if (params.type !== 'SYNC_FINANCE') {
        throw new TikTokRemoteQueueError('INVALID_COMMAND_OPTIONS', 400, 'targetOrderSns is only supported on SYNC_FINANCE.');
      }
      if (!Array.isArray(params.targetOrderSns)) {
        throw new TikTokRemoteQueueError('INVALID_COMMAND_OPTIONS', 400, 'targetOrderSns must be an array of 1 to 20 order IDs.');
      }
      const dedupedTargets: string[] = [];
      const seenTargets = new Set<string>();
      for (const rawSn of params.targetOrderSns) {
        const cleanSn = typeof rawSn === 'string' ? rawSn.trim() : '';
        if (!/^[A-Za-z0-9_-]{6,64}$/.test(cleanSn)) {
          throw new TikTokRemoteQueueError('INVALID_COMMAND_OPTIONS', 400, 'Each targetOrderSns entry must be 6..64 chars [A-Za-z0-9_-].');
        }
        if (!seenTargets.has(cleanSn)) {
          seenTargets.add(cleanSn);
          dedupedTargets.push(cleanSn);
        }
      }
      if (dedupedTargets.length === 0 || dedupedTargets.length > 20) {
        throw new TikTokRemoteQueueError('INVALID_COMMAND_OPTIONS', 400, 'targetOrderSns for SYNC_FINANCE must contain between 1 and 20 order IDs.');
      }
      cleanTargetOrderSns = dedupedTargets;
    }

    let cleanOrderSns: ReadonlyArray<string> | undefined;
    if (params.type === 'FETCH_LABELS') {
      if (!Array.isArray(params.orderSns)) {
        throw new TikTokRemoteQueueError('INVALID_COMMAND_OPTIONS', 400, 'orderSns must be an array of 1 to 20 order IDs.');
      }
      const dedupedOrderSns: string[] = [];
      const seenOrderSns = new Set<string>();
      for (const rawSn of params.orderSns) {
        const cleanSn = typeof rawSn === 'string' ? rawSn.trim() : '';
        if (!/^[A-Za-z0-9_-]{6,64}$/.test(cleanSn)) {
          throw new TikTokRemoteQueueError('INVALID_COMMAND_OPTIONS', 400, 'Each orderSns entry must be 6..64 chars [A-Za-z0-9_-].');
        }
        if (!seenOrderSns.has(cleanSn)) {
          seenOrderSns.add(cleanSn);
          dedupedOrderSns.push(cleanSn);
        }
      }
      if (dedupedOrderSns.length === 0 || dedupedOrderSns.length > 20) {
        throw new TikTokRemoteQueueError('INVALID_COMMAND_OPTIONS', 400, 'orderSns for FETCH_LABELS must contain between 1 and 20 order IDs.');
      }
      cleanOrderSns = dedupedOrderSns;
    } else if (params.orderSns !== undefined) {
      if (params.type !== 'SYNC_ORDERS') {
        throw new TikTokRemoteQueueError('INVALID_COMMAND_OPTIONS', 400, 'orderSns is only supported on SYNC_ORDERS or FETCH_LABELS commands.');
      }
      if (!Array.isArray(params.orderSns)) {
        throw new TikTokRemoteQueueError('INVALID_COMMAND_OPTIONS', 400, 'orderSns must be an array of 1 to 5 order IDs.');
      }
      const dedupedOrderSns: string[] = [];
      const seenOrderSns = new Set<string>();
      for (const rawSn of params.orderSns) {
        const cleanSn = typeof rawSn === 'string' ? rawSn.trim() : '';
        if (!/^[A-Za-z0-9_-]{6,64}$/.test(cleanSn)) {
          throw new TikTokRemoteQueueError('INVALID_COMMAND_OPTIONS', 400, 'Each orderSns entry must be 6..64 chars [A-Za-z0-9_-].');
        }
        if (!seenOrderSns.has(cleanSn)) {
          seenOrderSns.add(cleanSn);
          dedupedOrderSns.push(cleanSn);
        }
      }
      if (dedupedOrderSns.length === 0 || dedupedOrderSns.length > 5) {
        throw new TikTokRemoteQueueError('INVALID_COMMAND_OPTIONS', 400, 'orderSns for SYNC_ORDERS must contain between 1 and 5 order IDs.');
      }
      cleanOrderSns = dedupedOrderSns;
    }

    let cleanMaxPages: number | undefined;
    if (params.type === 'SYNC_CATALOG' && params.maxPages !== undefined) {
      const n = Number(params.maxPages);
      if (!Number.isInteger(n) || n < 1 || n > 10) {
        throw new TikTokRemoteQueueError('INVALID_COMMAND_OPTIONS', 400, 'maxPages must be an integer between 1 and 10.');
      }
      cleanMaxPages = n;
    } else if (params.type === 'SYNC_ORDERS' || params.type === 'SYNC_RETURNS') {
      if (params.maxPages !== undefined) {
        const n = Number(params.maxPages);
        if (!Number.isInteger(n) || n < 1 || n > 5) {
          throw new TikTokRemoteQueueError('INVALID_COMMAND_OPTIONS', 400, `maxPages for ${params.type} must be an integer between 1 and 5.`);
        }
        cleanMaxPages = n;
      } else {
        cleanMaxPages = 2;
      }
    }

    let cleanFinanceLimit: number | undefined;
    if (params.type === 'SYNC_FINANCE') {
      if (params.limit !== undefined) {
        const n = Number(params.limit);
        if (!Number.isInteger(n) || n < 1 || n > 50) {
          throw new TikTokRemoteQueueError('INVALID_COMMAND_OPTIONS', 400, 'limit must be an integer between 1 and 50.');
        }
        cleanFinanceLimit = n;
      } else {
        cleanFinanceLimit = 20;
      }
    } else if (params.type === 'SYNC_ORDERS' || params.type === 'SYNC_RETURNS') {
      const cap = params.type === 'SYNC_RETURNS' ? 50 : 100;
      if (params.limit !== undefined) {
        const n = Number(params.limit);
        if (!Number.isInteger(n) || n < 1 || n > cap) {
          throw new TikTokRemoteQueueError('INVALID_COMMAND_OPTIONS', 400, `limit for ${params.type} must be an integer between 1 and ${cap}.`);
        }
        cleanFinanceLimit = n;
      } else {
        cleanFinanceLimit = params.type === 'SYNC_RETURNS' ? 40 : 20;
      }
    }

    // Deduplicate active commands cleanly
    if (
      params.type === 'SYNC_CATALOG' ||
      params.type === 'VERIFY_SESSION' ||
      params.type === 'SYNC_FINANCE' ||
      params.type === 'SYNC_ORDERS' ||
      params.type === 'SYNC_RETURNS' ||
      params.type === 'FETCH_LABELS'
    ) {
      const existing = entries.find((e) => {
        if (e.command.type !== params.type) return false;
        if (e.command.status !== 'QUEUED' && e.command.status !== 'RUNNING') return false;
        if ((params.type === 'SYNC_ORDERS' || params.type === 'FETCH_LABELS') && cleanOrderSns && cleanOrderSns.length > 0) {
          const existingSns = new Set(Array.isArray(e.command.orderSns) ? e.command.orderSns : []);
          return cleanOrderSns.every((sn) => existingSns.has(sn));
        }
        return true;
      });
      if (existing) {
        return { command: existing.command, deduplicated: true };
      }
    } else if (params.type === 'PUSH_STOCK' && validatedItems) {
      const sig = JSON.stringify(validatedItems);
      const existingSame = entries.find(
        (e) =>
          e.command.type === 'PUSH_STOCK' &&
          e.command.status === 'QUEUED' &&
          JSON.stringify(e.command.items ?? []) === sig
      );
      if (existingSame) {
        return { command: existingSame.command, deduplicated: true };
      }
    }

    const commandId = generateCommandId(now);
    const command: TikTokRemoteCommand = {
      id: commandId,
      shopId: cleanShopId,
      type: params.type,
      status: 'QUEUED',
      ...(cleanMode ? { mode: cleanMode } : {}),
      requestedBy: sanitizeSafeText(params.requestedBy, 'staff', 64),
      requestedFrom: sanitizeSafeText(params.requestedFrom, 'web', 48),
      ...(params.type === 'SYNC_CATALOG' ? { restart: Boolean(params.restart), ...(cleanMaxPages ? { maxPages: cleanMaxPages } : {}) } : {}),
      ...(params.type === 'SYNC_ORDERS' || params.type === 'SYNC_RETURNS'
        ? {
            ...(cleanStartOffset !== undefined ? { startOffset: cleanStartOffset } : {}),
            ...(cleanMaxPages ? { maxPages: cleanMaxPages } : {}),
            ...(cleanFinanceLimit ? { limit: cleanFinanceLimit } : {}),
            ...(cleanOrderSns && cleanOrderSns.length > 0 ? { orderSns: cleanOrderSns } : {}),
          }
        : {}),
      ...(params.type === 'FETCH_LABELS' && cleanOrderSns && cleanOrderSns.length > 0
        ? { orderSns: cleanOrderSns }
        : {}),
      ...(params.type === 'SYNC_FINANCE'
        ? {
            ...(cleanFinanceLimit ? { limit: cleanFinanceLimit } : {}),
            ...(cleanTargetOrderSns && cleanTargetOrderSns.length > 0 ? { targetOrderSns: cleanTargetOrderSns } : {}),
          }
        : {}),
      ...(params.type === 'PUSH_STOCK' && validatedItems ? { items: validatedItems } : {}),
      claimedBy: null,
      claimedAt: null,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
      errorCode: null,
      errorMessage: null,
      result: null,
    };

    const key = keyForCommand(cleanShopId, commandId);
    await db
      .prepare(
        `INSERT INTO system_auth_settings (key, value, updated_at)
         VALUES (?, ?, ?)`
      )
      .bind(key, JSON.stringify(command), now)
      .run();

    return { command, deduplicated: false };
  }

  async enqueueAuthoritativeStockPush(
    db: D1Database,
    params: {
      readonly shopId: string;
      readonly requestedBy: string;
      readonly requestedFrom?: string;
      readonly masterSkus?: ReadonlyArray<string>;
      readonly limit?: number;
      readonly afterItemId?: string;
      readonly afterVariantId?: string;
      readonly now?: number;
    }
  ): Promise<{
    readonly command: TikTokRemoteCommand | null;
    readonly deduplicated: boolean;
    readonly targetCount: number;
    readonly items: ReadonlyArray<TikTokStockPushTarget>;
    readonly hasMore: boolean;
    readonly nextCursor: TikTokStockPushCursor | null;
  }> {
    const cleanShopId = validateAndNormalizeShopId(params.shopId);
    await assertTikTokShopExists(db, cleanShopId);
    const batch = await buildTikTokStockPushBatch(db, cleanShopId, {
      masterSkus: params.masterSkus,
      limit: params.limit,
      afterItemId: params.afterItemId,
      afterVariantId: params.afterVariantId,
    });
    if (batch.items.length === 0) {
      return {
        command: null,
        deduplicated: false,
        targetCount: 0,
        items: [],
        hasMore: false,
        nextCursor: null,
      };
    }
    const enq = await this.enqueueCommand(db, {
      shopId: cleanShopId,
      type: 'PUSH_STOCK',
      requestedBy: params.requestedBy,
      requestedFrom: params.requestedFrom,
      items: batch.items,
      now: params.now,
    });
    return {
      command: enq.command,
      deduplicated: enq.deduplicated,
      targetCount: batch.items.length,
      items: batch.items,
      hasMore: batch.hasMore,
      nextCursor: batch.nextCursor,
    };
  }

  async listCommands(
    db: D1Database,
    shopId: string,
    limit = 10,
    now = Date.now()
  ): Promise<ReadonlyArray<TikTokRemoteCommand>> {
    const cleanShopId = validateAndNormalizeShopId(shopId);
    const cleanLimit = Number.isInteger(limit) && limit >= 1 && limit <= 30 ? limit : 10;
    const entries = await this.loadShopEntries(db, cleanShopId, now, false);
    return entries
      .map((e) => e.command)
      .slice(-cleanLimit)
      .reverse();
  }

  async getCommand(
    db: D1Database,
    shopId: string,
    commandId: string,
    now = Date.now()
  ): Promise<TikTokRemoteCommand | null> {
    const cleanShopId = validateAndNormalizeShopId(shopId);
    const cleanId = typeof commandId === 'string' ? commandId.trim() : '';
    if (!COMMAND_ID_RE.test(cleanId)) {
      throw new TikTokRemoteQueueError('INVALID_COMMAND_ID', 400, 'Invalid remote command identifier.');
    }
    const key = keyForCommand(cleanShopId, cleanId);
    const row = await (
      db.prepare('SELECT key, value, updated_at FROM system_auth_settings WHERE key = ? LIMIT 1').bind(key) as any
    ).first<StoredRow | null>();
    if (!row) return null;
    const parsed = parseStoredCommand(row);
    if (!parsed) return null;
    const cmd = parsed.command;
    if (cmd.status === 'RUNNING') {
      const runningSince = Number(cmd.claimedAt || cmd.updatedAt || cmd.createdAt || 0);
      if (now - runningSince > RUNNING_COMMAND_TIMEOUT_MS) {
        const entries = await this.loadShopEntries(db, cleanShopId, now, false);
        const refreshed = entries.find((e) => e.command.id === cleanId);
        return refreshed ? refreshed.command : cmd;
      }
    }
    return cmd;
  }

  async claimNextCommand(
    db: D1Database,
    shopId: string,
    claimedBy: string,
    now = Date.now()
  ): Promise<TikTokRemoteCommand | null> {
    const cleanShopId = validateAndNormalizeShopId(shopId);
    const entries = await this.loadShopEntries(db, cleanShopId, now, false);
    if (entries.some((e) => e.command.status === 'RUNNING')) {
      // Preserve strict single-flight ordering per shop Chrome profile.
      return null;
    }
    const nextEntry = entries.find((e) => e.command.status === 'QUEUED');
    if (!nextEntry) return null;

    const claimed: TikTokRemoteCommand = {
      ...nextEntry.command,
      status: 'RUNNING',
      claimedBy: sanitizeSafeText(claimedBy, 'OWNER_LOCAL_CHROME_BRIDGE', 80),
      claimedAt: now,
      updatedAt: now,
    };
    const res = await db
      .prepare('UPDATE system_auth_settings SET value = ?, updated_at = ? WHERE key = ? AND updated_at = ?')
      .bind(JSON.stringify(claimed), now, nextEntry.row.key, nextEntry.row.updated_at)
      .run();
    if ((res?.meta?.changes ?? 0) !== 1) {
      return null;
    }
    return claimed;
  }

  async completeCommand(
    db: D1Database,
    params: {
      readonly shopId: string;
      readonly commandId: string;
      readonly status: 'COMPLETED' | 'FAILED' | 'REAUTH_REQUIRED';
      readonly result?: Record<string, unknown> | null;
      readonly errorCode?: string | null;
      readonly errorMessage?: string | null;
      readonly now?: number;
    }
  ): Promise<TikTokRemoteCommand> {
    const cleanShopId = validateAndNormalizeShopId(params.shopId);
    const cleanId = typeof params.commandId === 'string' ? params.commandId.trim() : '';
    if (!COMMAND_ID_RE.test(cleanId)) {
      throw new TikTokRemoteQueueError('INVALID_COMMAND_ID', 400, 'Invalid remote command identifier.');
    }
    if (!VALID_TERMINAL_STATUSES.has(params.status)) {
      throw new TikTokRemoteQueueError('INVALID_COMMAND_STATUS', 400, 'Terminal status must be COMPLETED, FAILED, or REAUTH_REQUIRED.');
    }

    const key = keyForCommand(cleanShopId, cleanId);
    const row = await (
      db.prepare('SELECT key, value, updated_at FROM system_auth_settings WHERE key = ? LIMIT 1').bind(key) as any
    ).first<StoredRow | null>();
    if (!row) {
      throw new TikTokRemoteQueueError('COMMAND_NOT_FOUND', 404, `Command '${cleanId}' was not found for shop '${cleanShopId}'.`);
    }
    const parsed = parseStoredCommand(row);
    if (!parsed) {
      throw new TikTokRemoteQueueError('COMMAND_CORRUPT', 500, `Stored command '${cleanId}' is unreadable.`);
    }

    const cur = parsed.command;
    if (VALID_TERMINAL_STATUSES.has(cur.status)) {
      // Idempotent retry protection
      return cur;
    }
    if (cur.status !== 'RUNNING') {
      throw new TikTokRemoteQueueError(
        'COMMAND_NOT_RUNNING',
        409,
        `Cannot complete command '${cleanId}' in state '${cur.status}'; must be RUNNING.`
      );
    }

    const now = params.now ?? Date.now();
    const sanitizedResult = sanitizeResultSummary(params.result);
    const updated: TikTokRemoteCommand = {
      ...cur,
      status: params.status,
      updatedAt: now,
      completedAt: now,
      errorCode:
        params.status === 'COMPLETED'
          ? null
          : sanitizeSafeText(params.errorCode ?? (sanitizedResult?.errorCode as string), params.status, 64),
      errorMessage:
        params.status === 'COMPLETED'
          ? null
          : sanitizeSafeText(params.errorMessage ?? (sanitizedResult?.message as string), 'Remote command failed.', 240),
      result: sanitizedResult,
    };

    const wr = await db
      .prepare('UPDATE system_auth_settings SET value = ?, updated_at = ? WHERE key = ? AND updated_at = ?')
      .bind(JSON.stringify(updated), now, row.key, row.updated_at)
      .run();
    if ((wr?.meta?.changes ?? 0) !== 1) {
      const reload = await this.getCommand(db, cleanShopId, cleanId, now);
      if (reload && VALID_TERMINAL_STATUSES.has(reload.status)) {
        return reload;
      }
      throw new TikTokRemoteQueueError('COMMAND_STATE_CONFLICT', 409, 'Command state changed concurrently.');
    }
    return updated;
  }
}
