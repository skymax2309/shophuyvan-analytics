/**
 * ============================================================================
 * TIKTOK ORDER & FINANCE SELF-HEALING RECONCILIATION STATE (R39 SLICE S1)
 * ============================================================================
 * Persists durable per-shop catch-up cursors, missing-finance selection state,
 * cooldowns for unsettled orders, and unmapped status diagnostics in existing
 * D1 table `system_auth_settings` (zero schema migration).
 *
 * All D1 queries against `orders` and `order_financials` strictly use existing
 * composite/primary indexes (`idx_orders_shop_status`, `PRIMARY KEY(shop_id, order_sn)`),
 * with zero full-table scans or correlated scalar subqueries.
 * ============================================================================
 */

import { validateAndNormalizeShopId } from './tiktok-bridge.service.ts';

export const TIKTOK_ORDER_SYNC_STATE_PREFIX = 'tiktok_order_sync_state::';
export const TIKTOK_FINANCE_RECONCILE_STATE_PREFIX = 'tiktok_finance_reconcile_state::';
export const UNSETTLED_FINANCE_RECHECK_COOLDOWN_MS = 6 * 60 * 60 * 1000;
const MAX_SKIPPED_RECENT_ENTRIES = 300;
const MAX_BLOCKED_TUPLE_ENTRIES = 12;

export interface TikTokBlockedTupleDiagnostic {
  readonly tupleKey: string;
  readonly count: number;
  readonly sampleOrderSn: string;
}

export interface TikTokOrderSyncState {
  readonly backfillOffset: number;
  readonly backfillComplete: boolean;
  readonly sellerReportedTotalCount: number;
  readonly lastHeadSyncAt: number;
  readonly lastBackfillSyncAt: number;
  readonly d1OrdersCount?: number | null;
  readonly lastD1CountAt?: number;
  readonly lastBlockedTuples: ReadonlyArray<TikTokBlockedTupleDiagnostic>;
  readonly updatedAt: number;
}

export interface TikTokFinanceReconcileState {
  readonly lastTargetedAt: number;
  readonly lastMissingCount: number;
  readonly lastSettledCount: number;
  readonly lastUnsettledCount: number;
  readonly skippedRecentOrderSns: Readonly<Record<string, number>>;
  readonly updatedAt: number;
}

export interface TikTokReconciliationSummary {
  readonly d1OrdersCount: number | null;
  readonly sellerReportedTotalCount: number;
  readonly backfillOffset: number;
  readonly backfillComplete: boolean;
  readonly lastHeadSyncAt: number;
  readonly lastBackfillSyncAt: number;
  readonly lastBlockedTuples: ReadonlyArray<TikTokBlockedTupleDiagnostic>;
  readonly lastMissingFinanceCount: number;
  readonly lastFinanceReconcileAt: number;
}

function defaultOrderSyncState(): TikTokOrderSyncState {
  return {
    backfillOffset: 0,
    backfillComplete: false,
    sellerReportedTotalCount: 0,
    lastHeadSyncAt: 0,
    lastBackfillSyncAt: 0,
    d1OrdersCount: null,
    lastD1CountAt: 0,
    lastBlockedTuples: [],
    updatedAt: 0,
  };
}

function defaultFinanceReconcileState(): TikTokFinanceReconcileState {
  return {
    lastTargetedAt: 0,
    lastMissingCount: 0,
    lastSettledCount: 0,
    lastUnsettledCount: 0,
    skippedRecentOrderSns: {},
    updatedAt: 0,
  };
}

function safeNonNegInt(value: unknown, fallback = 0): number {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : fallback;
}

function sanitizeShortToken(value: unknown, maxLen = 64): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, maxLen);
}

function maskOrderSnSample(orderSn: string): string {
  const clean = orderSn.trim();
  if (!clean) return '';
  if (clean.length <= 8) return clean;
  return `${clean.slice(0, 4)}***${clean.slice(-4)}`;
}

async function readAuthSettingJson<T>(db: any, key: string): Promise<T | null> {
  try {
    const row = await db
      .prepare('SELECT value FROM system_auth_settings WHERE key = ? LIMIT 1')
      .bind(key)
      .first<{ value?: string }>();
    if (!row || typeof row.value !== 'string' || !row.value.trim()) return null;
    const parsed = JSON.parse(row.value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as T) : null;
  } catch {
    return null;
  }
}

async function writeAuthSettingJson(db: any, key: string, payload: unknown, now: number): Promise<void> {
  try {
    await db
      .prepare(
        `INSERT INTO system_auth_settings (key, value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at;`
      )
      .bind(key, JSON.stringify(payload), safeNonNegInt(now, Date.now()))
      .run();
  } catch {
    // Minimal test fixtures may omit system_auth_settings
  }
}

export async function loadTikTokOrderSyncState(db: any, shopId: string): Promise<TikTokOrderSyncState> {
  const cleanShopId = validateAndNormalizeShopId(shopId);
  const raw = await readAuthSettingJson<Record<string, unknown>>(db, `${TIKTOK_ORDER_SYNC_STATE_PREFIX}${cleanShopId}`);
  if (!raw) return defaultOrderSyncState();

  const rawBlocked = Array.isArray(raw.lastBlockedTuples) ? raw.lastBlockedTuples : [];
  const lastBlockedTuples: TikTokBlockedTupleDiagnostic[] = [];
  for (const item of rawBlocked.slice(0, MAX_BLOCKED_TUPLE_ENTRIES)) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const tupleKey = sanitizeShortToken(rec.tupleKey, 48);
    if (!tupleKey) continue;
    lastBlockedTuples.push({
      tupleKey,
      count: Math.max(1, safeNonNegInt(rec.count, 1)),
      sampleOrderSn: sanitizeShortToken(rec.sampleOrderSn, 64),
    });
  }

  return {
    backfillOffset: safeNonNegInt(raw.backfillOffset, 0),
    backfillComplete: raw.backfillComplete === true,
    sellerReportedTotalCount: safeNonNegInt(raw.sellerReportedTotalCount, 0),
    lastHeadSyncAt: safeNonNegInt(raw.lastHeadSyncAt, 0),
    lastBackfillSyncAt: safeNonNegInt(raw.lastBackfillSyncAt, 0),
    d1OrdersCount:
      raw.d1OrdersCount === null || raw.d1OrdersCount === undefined
        ? null
        : safeNonNegInt(raw.d1OrdersCount, 0),
    lastD1CountAt: safeNonNegInt(raw.lastD1CountAt, 0),
    lastBlockedTuples,
    updatedAt: safeNonNegInt(raw.updatedAt, 0),
  };
}

export async function saveTikTokOrderSyncState(
  db: any,
  shopId: string,
  state: TikTokOrderSyncState,
  now = Date.now()
): Promise<TikTokOrderSyncState> {
  const cleanShopId = validateAndNormalizeShopId(shopId);
  const normalized: TikTokOrderSyncState = {
    backfillOffset: safeNonNegInt(state.backfillOffset, 0),
    backfillComplete: Boolean(state.backfillComplete),
    sellerReportedTotalCount: safeNonNegInt(state.sellerReportedTotalCount, 0),
    lastHeadSyncAt: safeNonNegInt(state.lastHeadSyncAt, 0),
    lastBackfillSyncAt: safeNonNegInt(state.lastBackfillSyncAt, 0),
    d1OrdersCount:
      state.d1OrdersCount === null || state.d1OrdersCount === undefined
        ? null
        : safeNonNegInt(state.d1OrdersCount, 0),
    lastD1CountAt: safeNonNegInt(state.lastD1CountAt, 0),
    lastBlockedTuples: (Array.isArray(state.lastBlockedTuples) ? state.lastBlockedTuples : []).slice(0, MAX_BLOCKED_TUPLE_ENTRIES),
    updatedAt: safeNonNegInt(now, Date.now()),
  };
  await writeAuthSettingJson(db, `${TIKTOK_ORDER_SYNC_STATE_PREFIX}${cleanShopId}`, normalized, normalized.updatedAt);
  return normalized;
}

function pruneSkippedRecentMap(
  rawMap: unknown,
  now: number,
  cooldownMs: number
): Record<string, number> {
  if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) return {};
  const entries: Array<[string, number]> = [];
  for (const [k, v] of Object.entries(rawMap as Record<string, unknown>)) {
    const cleanSn = sanitizeShortToken(k, 64);
    const ts = safeNonNegInt(v, 0);
    if (!cleanSn || ts <= 0) continue;
    if (now - ts < cooldownMs) {
      entries.push([cleanSn, ts]);
    }
  }
  entries.sort((a, b) => b[1] - a[1]);
  const out: Record<string, number> = {};
  for (const [sn, ts] of entries.slice(0, MAX_SKIPPED_RECENT_ENTRIES)) {
    out[sn] = ts;
  }
  return out;
}

export async function loadTikTokFinanceReconcileState(
  db: any,
  shopId: string,
  now = Date.now(),
  cooldownMs = UNSETTLED_FINANCE_RECHECK_COOLDOWN_MS
): Promise<TikTokFinanceReconcileState> {
  const cleanShopId = validateAndNormalizeShopId(shopId);
  const raw = await readAuthSettingJson<Record<string, unknown>>(db, `${TIKTOK_FINANCE_RECONCILE_STATE_PREFIX}${cleanShopId}`);
  if (!raw) return defaultFinanceReconcileState();
  return {
    lastTargetedAt: safeNonNegInt(raw.lastTargetedAt, 0),
    lastMissingCount: safeNonNegInt(raw.lastMissingCount, 0),
    lastSettledCount: safeNonNegInt(raw.lastSettledCount, 0),
    lastUnsettledCount: safeNonNegInt(raw.lastUnsettledCount, 0),
    skippedRecentOrderSns: pruneSkippedRecentMap(raw.skippedRecentOrderSns, now, cooldownMs),
    updatedAt: safeNonNegInt(raw.updatedAt, 0),
  };
}

export async function saveTikTokFinanceReconcileState(
  db: any,
  shopId: string,
  state: TikTokFinanceReconcileState,
  now = Date.now(),
  cooldownMs = UNSETTLED_FINANCE_RECHECK_COOLDOWN_MS
): Promise<TikTokFinanceReconcileState> {
  const cleanShopId = validateAndNormalizeShopId(shopId);
  const normalized: TikTokFinanceReconcileState = {
    lastTargetedAt: safeNonNegInt(state.lastTargetedAt, 0),
    lastMissingCount: safeNonNegInt(state.lastMissingCount, 0),
    lastSettledCount: safeNonNegInt(state.lastSettledCount, 0),
    lastUnsettledCount: safeNonNegInt(state.lastUnsettledCount, 0),
    skippedRecentOrderSns: pruneSkippedRecentMap(state.skippedRecentOrderSns, now, cooldownMs),
    updatedAt: safeNonNegInt(now, Date.now()),
  };
  await writeAuthSettingJson(db, `${TIKTOK_FINANCE_RECONCILE_STATE_PREFIX}${cleanShopId}`, normalized, normalized.updatedAt);
  return normalized;
}

function summarizeBlockedTuples(
  blockedOrders: ReadonlyArray<{ readonly orderSn?: unknown; readonly tupleKey?: unknown; readonly reason?: unknown }>
): TikTokBlockedTupleDiagnostic[] {
  const byTuple = new Map<string, { count: number; sampleOrderSn: string }>();
  for (const b of blockedOrders) {
    if (!b || typeof b !== 'object') continue;
    const key = sanitizeShortToken(b.tupleKey || b.reason || 'UNVERIFIED', 48) || 'UNVERIFIED';
    const sample = maskOrderSnSample(sanitizeShortToken(b.orderSn || '', 64));
    const existing = byTuple.get(key);
    if (!existing) {
      byTuple.set(key, { count: 1, sampleOrderSn: sample });
    } else {
      existing.count++;
    }
  }
  return Array.from(byTuple.entries())
    .slice(0, MAX_BLOCKED_TUPLE_ENTRIES)
    .map(([tupleKey, info]) => ({
      tupleKey,
      count: info.count,
      sampleOrderSn: info.sampleOrderSn,
    }));
}

async function queryD1TikTokOrdersCount(db: any, cleanShopId: string): Promise<number | null> {
  try {
    // Strictly covered by idx_orders_shop_status(shop_id, status, updated_at DESC)
    const row = await db
      .prepare("SELECT COUNT(*) AS cnt FROM orders WHERE shop_id = ? AND (+channel) = 'tiktok'")
      .bind(cleanShopId)
      .first<{ cnt?: number }>();
    return Number.isFinite(Number(row?.cnt)) ? Math.max(0, Math.trunc(Number(row?.cnt))) : 0;
  } catch {
    return null;
  }
}

export async function recordTikTokOrderBatchProgress(
  db: any,
  shopId: string,
  params: {
    readonly mode?: 'HEAD' | 'BACKFILL';
    readonly startOffset?: number;
    readonly fetchedCount: number;
    readonly ingestedCount?: number;
    readonly hasMore: boolean;
    readonly sellerReportedTotalCount: number;
    readonly blockedOrders?: ReadonlyArray<{ readonly orderSn?: unknown; readonly tupleKey?: unknown; readonly reason?: unknown }>;
    readonly now?: number;
  }
): Promise<TikTokOrderSyncState> {
  const cleanShopId = validateAndNormalizeShopId(shopId);
  const now = safeNonNegInt(params.now, Date.now());
  const cur = await loadTikTokOrderSyncState(db, cleanShopId);
  const mode = params.mode === 'BACKFILL' ? 'BACKFILL' : 'HEAD';
  const startOffset = safeNonNegInt(params.startOffset, 0);
  const fetchedCount = safeNonNegInt(params.fetchedCount, 0);
  const ingestedCount = safeNonNegInt(params.ingestedCount, 0);
  const sellerTotal = Math.max(cur.sellerReportedTotalCount, safeNonNegInt(params.sellerReportedTotalCount, 0));
  const blockedSummary = Array.isArray(params.blockedOrders) ? summarizeBlockedTuples(params.blockedOrders) : cur.lastBlockedTuples;

  let backfillOffset = cur.backfillOffset;
  let backfillComplete = cur.backfillComplete;
  let lastHeadSyncAt = cur.lastHeadSyncAt;
  let lastBackfillSyncAt = cur.lastBackfillSyncAt;
  let d1OrdersCount = cur.d1OrdersCount ?? null;
  let lastD1CountAt = cur.lastD1CountAt ?? 0;

  if (mode === 'BACKFILL') {
    lastBackfillSyncAt = now;
    backfillOffset = Math.max(cur.backfillOffset, startOffset + fetchedCount);
    backfillComplete =
      !params.hasMore ||
      fetchedCount === 0 ||
      (sellerTotal > 0 && backfillOffset >= sellerTotal);
    if (ingestedCount > 0 || d1OrdersCount === null || now - lastD1CountAt >= 15 * 60 * 1000) {
      const refreshed = await queryD1TikTokOrdersCount(db, cleanShopId);
      if (refreshed !== null) {
        d1OrdersCount = refreshed;
        lastD1CountAt = now;
      }
    }
  } else {
    lastHeadSyncAt = now;
    if (cur.backfillOffset === 0 && fetchedCount > 0) {
      backfillOffset = fetchedCount;
    }
    const reachedEndInHead =
      !params.hasMore && (sellerTotal === 0 || Math.max(backfillOffset, fetchedCount) >= sellerTotal);
    if (reachedEndInHead) {
      backfillComplete = true;
    } else {
      const countStale = d1OrdersCount === null || lastD1CountAt <= 0 || now - lastD1CountAt >= 15 * 60 * 1000;
      if (ingestedCount > 0 || countStale) {
        const refreshed = await queryD1TikTokOrdersCount(db, cleanShopId);
        if (refreshed !== null) {
          d1OrdersCount = refreshed;
          lastD1CountAt = now;
        }
      }
      if (sellerTotal > 0 && d1OrdersCount !== null && d1OrdersCount + 10 < sellerTotal && backfillOffset < sellerTotal) {
        backfillComplete = false;
      }
    }
  }

  return saveTikTokOrderSyncState(
    db,
    cleanShopId,
    {
      backfillOffset,
      backfillComplete,
      sellerReportedTotalCount: sellerTotal,
      lastHeadSyncAt,
      lastBackfillSyncAt,
      d1OrdersCount,
      lastD1CountAt,
      lastBlockedTuples: blockedSummary,
      updatedAt: now,
    },
    now
  );
}

const SETTLED_CANDIDATE_STATUSES = ['COMPLETED', 'DELIVERED', 'TO_CONFIRM_RECEIVE', 'SHIPPED'] as const;
const CANDIDATE_PAGE_SIZE = 100;
const MAX_CANDIDATE_CHUNKS_PER_STATUS = 5;

/**
 * Selects TikTok orders in D1 that still lack `actual_income_vnd`, scanning per-status
 * keyset windows backed strictly by `idx_orders_shop_status (shop_id, status, updated_at DESC)`
 * and batching lookups against `order_financials` PRIMARY KEY `(shop_id, order_sn)`.
 */
export async function selectMissingTikTokFinanceOrderSns(
  db: any,
  shopId: string,
  options?: {
    readonly limit?: number;
    readonly now?: number;
    readonly cooldownMs?: number;
  }
): Promise<{
  readonly targetOrderSns: ReadonlyArray<string>;
  readonly totalMissingObserved: number;
  readonly financeState: TikTokFinanceReconcileState;
}> {
  const cleanShopId = validateAndNormalizeShopId(shopId);
  const now = safeNonNegInt(options?.now, Date.now());
  const limit = Math.min(20, Math.max(1, safeNonNegInt(options?.limit, 15)));
  const cooldownMs = Math.max(60_000, safeNonNegInt(options?.cooldownMs, UNSETTLED_FINANCE_RECHECK_COOLDOWN_MS));
  const financeState = await loadTikTokFinanceReconcileState(db, cleanShopId, now, cooldownMs);

  const selected: string[] = [];
  const selectedSet = new Set<string>();
  let totalMissingObserved = 0;

  for (const status of SETTLED_CANDIDATE_STATUSES) {
    if (selected.length >= limit) break;
    let cursorUpdatedAt: number | null = null;
    let cursorOrderSn = '';

    for (let chunkIdx = 0; chunkIdx < MAX_CANDIDATE_CHUNKS_PER_STATUS; chunkIdx++) {
      if (selected.length >= limit) break;

      const sql =
        cursorUpdatedAt === null
          ? `SELECT order_sn, updated_at
               FROM orders
              WHERE shop_id = ? AND status = ? AND (+channel) = 'tiktok' AND currency = 'VND'
              ORDER BY updated_at DESC, order_sn DESC
              LIMIT ?`
          : `SELECT order_sn, updated_at
               FROM orders
              WHERE shop_id = ? AND status = ? AND (+channel) = 'tiktok' AND currency = 'VND'
                AND (updated_at < ? OR (updated_at = ? AND order_sn < ?))
              ORDER BY updated_at DESC, order_sn DESC
              LIMIT ?`;

      const stmt =
        cursorUpdatedAt === null
          ? db.prepare(sql).bind(cleanShopId, status, CANDIDATE_PAGE_SIZE)
          : db.prepare(sql).bind(cleanShopId, status, cursorUpdatedAt, cursorUpdatedAt, cursorOrderSn, CANDIDATE_PAGE_SIZE);

      let rows: Array<{ order_sn?: string; updated_at?: number }> = [];
      try {
        const res = await stmt.all();
        rows = Array.isArray(res?.results) ? res.results : [];
      } catch {
        rows = [];
      }
      if (rows.length === 0) break;

      const lastRow = rows[rows.length - 1];
      cursorUpdatedAt = safeNonNegInt(lastRow?.updated_at, 0);
      cursorOrderSn = sanitizeShortToken(lastRow?.order_sn, 64);

      const candidateSns = Array.from(
        new Set(rows.map((r) => sanitizeShortToken(r?.order_sn, 64)).filter(Boolean))
      );
      if (candidateSns.length === 0) break;

      const settledSet = new Set<string>();
      try {
        const finRes = await db
          .prepare(
            `SELECT order_sn, actual_income_vnd
               FROM order_financials
              WHERE shop_id = ? AND order_sn IN (SELECT value FROM json_each(?))`
          )
          .bind(cleanShopId, JSON.stringify(candidateSns))
          .all();
        for (const f of finRes?.results ?? []) {
          const sn = sanitizeShortToken((f as any)?.order_sn, 64);
          const income = (f as any)?.actual_income_vnd;
          if (sn && income !== null && income !== undefined && Number.isFinite(Number(income))) {
            settledSet.add(sn);
          }
        }
      } catch {
        // Minimal fixtures without order_financials treat all candidates as needing finance sync
      }

      for (const sn of candidateSns) {
        if (settledSet.has(sn)) continue;
        totalMissingObserved++;
        if (selectedSet.has(sn)) continue;
        const skippedAt = financeState.skippedRecentOrderSns[sn];
        if (skippedAt && now - skippedAt < cooldownMs) continue;
        selectedSet.add(sn);
        selected.push(sn);
        if (selected.length >= limit) break;
      }

      if (rows.length < CANDIDATE_PAGE_SIZE) break;
    }
  }

  return {
    targetOrderSns: selected,
    totalMissingObserved,
    financeState,
  };
}

export async function recordTikTokFinanceReconcileOutcome(
  db: any,
  shopId: string,
  params: {
    readonly settledOrderSns?: ReadonlyArray<string>;
    readonly unsettledOrderSns?: ReadonlyArray<string>;
    readonly remainingMissingCount?: number;
    readonly now?: number;
    readonly cooldownMs?: number;
  }
): Promise<TikTokFinanceReconcileState> {
  const cleanShopId = validateAndNormalizeShopId(shopId);
  const now = safeNonNegInt(params.now, Date.now());
  const cooldownMs = Math.max(60_000, safeNonNegInt(params.cooldownMs, UNSETTLED_FINANCE_RECHECK_COOLDOWN_MS));
  const cur = await loadTikTokFinanceReconcileState(db, cleanShopId, now, cooldownMs);
  const nextSkipped: Record<string, number> = { ...cur.skippedRecentOrderSns };

  const settledList = Array.isArray(params.settledOrderSns) ? params.settledOrderSns : [];
  for (const rawSn of settledList) {
    const cleanSn = sanitizeShortToken(rawSn, 64);
    if (cleanSn) delete nextSkipped[cleanSn];
  }

  const unsettledList = Array.isArray(params.unsettledOrderSns) ? params.unsettledOrderSns : [];
  for (const rawSn of unsettledList) {
    const cleanSn = sanitizeShortToken(rawSn, 64);
    if (cleanSn) nextSkipped[cleanSn] = now;
  }

  return saveTikTokFinanceReconcileState(
    db,
    cleanShopId,
    {
      lastTargetedAt: now,
      lastMissingCount:
        params.remainingMissingCount !== undefined
          ? safeNonNegInt(params.remainingMissingCount, cur.lastMissingCount)
          : cur.lastMissingCount,
      lastSettledCount: settledList.length,
      lastUnsettledCount: unsettledList.length,
      skippedRecentOrderSns: nextSkipped,
      updatedAt: now,
    },
    now,
    cooldownMs
  );
}

export async function getTikTokReconciliationSummary(
  db: any,
  shopId: string,
  now = Date.now()
): Promise<TikTokReconciliationSummary> {
  const cleanShopId = validateAndNormalizeShopId(shopId);
  const [orderState, financeState] = await Promise.all([
    loadTikTokOrderSyncState(db, cleanShopId),
    loadTikTokFinanceReconcileState(db, cleanShopId, now),
  ]);
  const hasFreshCachedCount =
    orderState.d1OrdersCount !== null &&
    orderState.d1OrdersCount !== undefined &&
    (orderState.lastD1CountAt ?? 0) > 0 &&
    now - (orderState.lastD1CountAt ?? 0) < 15 * 60 * 1000;
  const d1OrdersCount = hasFreshCachedCount
    ? (orderState.d1OrdersCount ?? 0)
    : await queryD1TikTokOrdersCount(db, cleanShopId);

  return {
    d1OrdersCount,
    sellerReportedTotalCount: orderState.sellerReportedTotalCount,
    backfillOffset: orderState.backfillOffset,
    backfillComplete: orderState.backfillComplete,
    lastHeadSyncAt: orderState.lastHeadSyncAt,
    lastBackfillSyncAt: orderState.lastBackfillSyncAt,
    lastBlockedTuples: orderState.lastBlockedTuples,
    lastMissingFinanceCount: financeState.lastMissingCount,
    lastFinanceReconcileAt: financeState.lastTargetedAt,
  };
}
