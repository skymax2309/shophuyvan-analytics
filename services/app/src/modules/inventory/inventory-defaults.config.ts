/**
 * Canonical Inventory Policy & Configuration Defaults (Rule 21 & CORE_ANTI_HARDCODE_RULES)
 *
 * Centralizes validated warehouse defaults (shelf assignment for unassigned marketplace SKUs,
 * ROP parameters, observation freshness windows) in `system_auth_settings` so business logic
 * and SQL writers never embed unvalidated magic literals (`A-01`, `5`, `7`, `0`).
 *
 * Missing financial/weight values (`cost_price`, `selling_price`, `weight_g`) must be tracked
 * explicitly with `UNKNOWN` provenance rather than masquerading as verified `0`.
 */

function isMissingSettingsTableError(err: unknown): boolean {
  const msg =
    err && typeof err === 'object'
      ? `${(err as any).message ?? ''} ${(err as any).cause?.message ?? ''}`
      : String(err ?? '');
  return /no such table/i.test(msg);
}

export const INVENTORY_DEFAULTS_POLICY_SETTINGS_KEY = 'inventory_defaults_policy_json';
export const INVENTORY_VERIFIED_ZERO_COST_SKUS_KEY = 'inventory_verified_zero_cost_skus_json';
export const INVENTORY_COST_PROVENANCE_PREFIX = 'inventory_cost_provenance::';

export const VALID_MARKETPLACE_STOCK_SOURCES = new Set([
  'SHOPEE_AVAILABLE',
  'LAZADA_REPORTED',
  'TIKTOK_SELLER_CENTER_REPORTED',
] as const);

export type MarketplaceStockSource =
  | 'SHOPEE_AVAILABLE'
  | 'LAZADA_REPORTED'
  | 'TIKTOK_SELLER_CENTER_REPORTED';

export type MarketplaceStockSemantic = 'NET_AVAILABLE' | 'GROSS_REPORTED' | 'UNKNOWN';

export const MARKETPLACE_STOCK_SOURCE_SEMANTICS: Readonly<Record<MarketplaceStockSource, 'NET_AVAILABLE' | 'GROSS_REPORTED'>> =
  Object.freeze({
    SHOPEE_AVAILABLE: 'NET_AVAILABLE',
    LAZADA_REPORTED: 'GROSS_REPORTED',
    TIKTOK_SELLER_CENTER_REPORTED: 'GROSS_REPORTED',
  });

export function resolveMarketplaceStockSemantic(
  stockSource: MarketplaceStockSource,
  explicitSemantic?: unknown
): 'NET_AVAILABLE' | 'GROSS_REPORTED' {
  if (stockSource === 'SHOPEE_AVAILABLE') {
    return 'NET_AVAILABLE';
  }
  if (explicitSemantic === 'NET_AVAILABLE' || explicitSemantic === 'GROSS_REPORTED') {
    return explicitSemantic;
  }
  return MARKETPLACE_STOCK_SOURCE_SEMANTICS[stockSource];
}

let inventoryCostMutationEpoch = 0;

export function bumpInventoryCostMutationEpoch(): number {
  return ++inventoryCostMutationEpoch;
}

export function getInventoryCostMutationEpoch(): number {
  return inventoryCostMutationEpoch;
}

const systemAuthSettingsTableCache = new WeakSet<object>();

export async function hasSystemAuthSettingsTable(db: D1Database): Promise<boolean> {
  if (!db || typeof db !== 'object' || typeof db.prepare !== 'function') return false;
  if (systemAuthSettingsTableCache.has(db as unknown as object)) return true;
  try {
    const stmt = db.prepare('PRAGMA table_info(system_auth_settings)') as any;
    if (!stmt || typeof stmt.all !== 'function') return false;
    const res = await stmt.all();
    const rows = Array.isArray(res?.results) ? res.results : [];
    const found = rows.some((r: any) => String(r?.name ?? '').trim() === 'key');
    if (found) systemAuthSettingsTableCache.add(db as unknown as object);
    return found;
  } catch {
    return false;
  }
}

export function costProvenanceKey(sku: string): string {
  const norm = String(sku || '').trim().toUpperCase();
  return norm ? `${INVENTORY_COST_PROVENANCE_PREFIX}${norm}` : '';
}

export type ValueProvenance =
  | 'UNKNOWN'
  | 'VERIFIED_ZERO'
  | 'CONFIGURED'
  | 'MARKETPLACE_OBSERVED'
  | 'PURCHASE_ORDER';

export interface InventoryDefaultsPolicy {
  readonly manualProductShelfLocation: string;
  readonly marketplaceUnassignedShelfLocation: string;
  readonly minStockAlert: number;
  readonly leadTimeDays: number;
  readonly safetyBuffer: number;
  readonly maxObservationAgeMs: number;
  readonly freshWindowMs: number;
  readonly catalogStaleMs: number;
}

export interface LoadedInventoryDefaultsPolicy {
  readonly policy: InventoryDefaultsPolicy;
  readonly provenance: 'SYSTEM_SETTINGS' | 'POLICY_FALLBACK' | 'INVALID_PERSISTED_POLICY';
  readonly policyInvalid: boolean;
  readonly configWarning: string | null;
}

export const DEFAULT_INVENTORY_POLICY: InventoryDefaultsPolicy = Object.freeze({
  manualProductShelfLocation: 'A-01',
  marketplaceUnassignedShelfLocation: 'UNASSIGNED',
  minStockAlert: 10,
  leadTimeDays: 7,
  safetyBuffer: 5,
  maxObservationAgeMs: 6 * 60 * 60 * 1000,
  freshWindowMs: 60 * 60 * 1000,
  catalogStaleMs: 6 * 60 * 60 * 1000,
});

function cleanShelfText(raw: unknown, fallback: string, fieldName: string): { ok: true; value: string } | { ok: false; message: string } {
  if (raw === undefined) return { ok: true, value: fallback };
  if (typeof raw !== 'string') return { ok: false, message: `${fieldName} must be a non-empty string.` };
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 64 || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    return { ok: false, message: `${fieldName} must be 1-64 valid characters.` };
  }
  return { ok: true, value: trimmed };
}

function cleanSafeInt(
  raw: unknown,
  fallback: number,
  min: number,
  max: number,
  fieldName: string
): { ok: true; value: number } | { ok: false; message: string } {
  if (raw === undefined) return { ok: true, value: fallback };
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < min || raw > max) {
    return { ok: false, message: `${fieldName} must be a safe integer between ${min} and ${max}.` };
  }
  return { ok: true, value: raw };
}

export function validateInventoryDefaultsPolicy(
  rawInput: unknown
): { readonly ok: true; readonly policy: InventoryDefaultsPolicy } | { readonly ok: false; readonly code: string; readonly message: string } {
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
    return { ok: false, code: 'INVALID_INVENTORY_POLICY', message: 'Inventory defaults policy must be a JSON object.' };
  }
  const raw = rawInput as Record<string, unknown>;

  const manualShelf = cleanShelfText(
    raw.manualProductShelfLocation,
    DEFAULT_INVENTORY_POLICY.manualProductShelfLocation,
    'manualProductShelfLocation'
  );
  if (!manualShelf.ok) return { ok: false, code: 'INVALID_INVENTORY_POLICY', message: manualShelf.message };

  const mktShelf = cleanShelfText(
    raw.marketplaceUnassignedShelfLocation,
    DEFAULT_INVENTORY_POLICY.marketplaceUnassignedShelfLocation,
    'marketplaceUnassignedShelfLocation'
  );
  if (!mktShelf.ok) return { ok: false, code: 'INVALID_INVENTORY_POLICY', message: mktShelf.message };

  const minAlert = cleanSafeInt(raw.minStockAlert, DEFAULT_INVENTORY_POLICY.minStockAlert, 0, 1_000_000, 'minStockAlert');
  if (!minAlert.ok) return { ok: false, code: 'INVALID_INVENTORY_POLICY', message: minAlert.message };

  const leadTime = cleanSafeInt(raw.leadTimeDays, DEFAULT_INVENTORY_POLICY.leadTimeDays, 1, 365, 'leadTimeDays');
  if (!leadTime.ok) return { ok: false, code: 'INVALID_INVENTORY_POLICY', message: leadTime.message };

  const safety = cleanSafeInt(raw.safetyBuffer, DEFAULT_INVENTORY_POLICY.safetyBuffer, 0, 1_000_000, 'safetyBuffer');
  if (!safety.ok) return { ok: false, code: 'INVALID_INVENTORY_POLICY', message: safety.message };

  const maxAge = cleanSafeInt(
    raw.maxObservationAgeMs,
    DEFAULT_INVENTORY_POLICY.maxObservationAgeMs,
    60_000,
    7 * 24 * 60 * 60 * 1000,
    'maxObservationAgeMs'
  );
  if (!maxAge.ok) return { ok: false, code: 'INVALID_INVENTORY_POLICY', message: maxAge.message };

  const freshWin = cleanSafeInt(
    raw.freshWindowMs,
    DEFAULT_INVENTORY_POLICY.freshWindowMs,
    0,
    24 * 60 * 60 * 1000,
    'freshWindowMs'
  );
  if (!freshWin.ok) return { ok: false, code: 'INVALID_INVENTORY_POLICY', message: freshWin.message };

  const staleCat = cleanSafeInt(
    raw.catalogStaleMs,
    DEFAULT_INVENTORY_POLICY.catalogStaleMs,
    60_000,
    7 * 24 * 60 * 60 * 1000,
    'catalogStaleMs'
  );
  if (!staleCat.ok) return { ok: false, code: 'INVALID_INVENTORY_POLICY', message: staleCat.message };

  return {
    ok: true,
    policy: {
      manualProductShelfLocation: manualShelf.value,
      marketplaceUnassignedShelfLocation: mktShelf.value,
      minStockAlert: minAlert.value,
      leadTimeDays: leadTime.value,
      safetyBuffer: safety.value,
      maxObservationAgeMs: maxAge.value,
      freshWindowMs: freshWin.value,
      catalogStaleMs: staleCat.value,
    },
  };
}

/** Loads canonical inventory defaults policy from `system_auth_settings`, surfacing invalid persisted configs explicitly. */
export async function loadInventoryDefaultsPolicy(db: D1Database): Promise<LoadedInventoryDefaultsPolicy> {
  if (!db || typeof db.prepare !== 'function') {
    return { policy: DEFAULT_INVENTORY_POLICY, provenance: 'POLICY_FALLBACK', policyInvalid: false, configWarning: null };
  }
  try {
    const stmt = db.prepare('SELECT value FROM system_auth_settings WHERE key = ? LIMIT 1') as any;
    if (!stmt || typeof stmt.bind !== 'function') {
      return { policy: DEFAULT_INVENTORY_POLICY, provenance: 'POLICY_FALLBACK', policyInvalid: false, configWarning: null };
    }
    const row = await stmt.bind(INVENTORY_DEFAULTS_POLICY_SETTINGS_KEY).first<{ value?: string }>();
    if (!row || typeof row.value !== 'string' || !row.value.trim()) {
      return { policy: DEFAULT_INVENTORY_POLICY, provenance: 'POLICY_FALLBACK', policyInvalid: false, configWarning: null };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(row.value);
    } catch {
      return {
        policy: DEFAULT_INVENTORY_POLICY,
        provenance: 'INVALID_PERSISTED_POLICY',
        policyInvalid: true,
        configWarning: 'Malformed inventory_defaults_policy_json; unsafe reconciliation apply blocked until repaired.',
      };
    }
    const validated = validateInventoryDefaultsPolicy(parsed);
    if (!validated.ok) {
      return {
        policy: DEFAULT_INVENTORY_POLICY,
        provenance: 'INVALID_PERSISTED_POLICY',
        policyInvalid: true,
        configWarning: `Invalid inventory_defaults_policy_json (${validated.message}); unsafe reconciliation apply blocked until repaired.`,
      };
    }
    return {
      policy: validated.policy,
      provenance: 'SYSTEM_SETTINGS',
      policyInvalid: false,
      configWarning: null,
    };
  } catch (err) {
    if (isMissingSettingsTableError(err)) {
      return { policy: DEFAULT_INVENTORY_POLICY, provenance: 'POLICY_FALLBACK', policyInvalid: false, configWarning: null };
    }
    throw err;
  }
}

/** Reads canonical set of SKUs explicitly verified with cost_price = 0 (merging legacy array + authoritative per-SKU rows). */
export async function loadVerifiedZeroCostSkus(db: D1Database): Promise<Set<string>> {
  const out = new Set<string>();
  if (!db || typeof db.prepare !== 'function') return out;
  try {
    const stmt = db.prepare('SELECT key, value FROM system_auth_settings WHERE key = ? OR key LIKE ?') as any;
    let rows: Array<{ key?: string; value?: string }> = [];
    if (stmt && typeof stmt.bind === 'function') {
      const bound = stmt.bind(INVENTORY_VERIFIED_ZERO_COST_SKUS_KEY, `${INVENTORY_COST_PROVENANCE_PREFIX}%`);
      if (typeof bound?.all === 'function') {
        const res = await bound.all();
        rows = Array.isArray(res?.results) ? res.results : [];
      } else if (typeof bound?.first === 'function') {
        const legacyStmt = (db.prepare('SELECT value FROM system_auth_settings WHERE key = ? LIMIT 1') as any).bind(
          INVENTORY_VERIFIED_ZERO_COST_SKUS_KEY
        );
        const row = await legacyStmt.first();
        if (row) rows = [{ key: INVENTORY_VERIFIED_ZERO_COST_SKUS_KEY, value: row.value }];
      }
    }
    const perSkuRows: Array<{ norm: string; status: string }> = [];
    for (const row of rows) {
      const key = typeof row?.key === 'string' ? row.key : '';
      const rawVal = typeof row?.value === 'string' ? row.value.trim() : '';
      if (!rawVal) continue;
      if (key === INVENTORY_VERIFIED_ZERO_COST_SKUS_KEY) {
        try {
          const parsed = JSON.parse(rawVal);
          if (Array.isArray(parsed)) {
            for (const entry of parsed) {
              if (typeof entry === 'string' && entry.trim()) {
                out.add(entry.trim().toUpperCase());
              }
            }
          }
        } catch {
          // Ignore malformed legacy array
        }
      } else if (key.startsWith(INVENTORY_COST_PROVENANCE_PREFIX)) {
        const norm = key.slice(INVENTORY_COST_PROVENANCE_PREFIX.length).trim().toUpperCase();
        if (!norm) continue;
        try {
          const parsed = JSON.parse(rawVal);
          const status = typeof parsed?.status === 'string' ? parsed.status : '';
          perSkuRows.push({ norm, status });
        } catch {
          // Malformed per-SKU entry does not verify 0 cost
          perSkuRows.push({ norm, status: 'UNKNOWN' });
        }
      }
    }
    for (const entry of perSkuRows) {
      if (entry.status === 'VERIFIED_ZERO') out.add(entry.norm);
      else out.delete(entry.norm);
    }
    return out;
  } catch (err) {
    if (isMissingSettingsTableError(err)) return out;
    if (err instanceof SyntaxError) return out;
    throw err;
  }
}

export function resolveSkuCostStatus(
  costPrice: number | null,
  sku: string,
  verifiedZeroSkus: ReadonlySet<string>
): 'CONFIGURED' | 'VERIFIED_ZERO' | 'UNKNOWN' {
  if (typeof costPrice === 'number' && Number.isFinite(costPrice) && costPrice > 0) {
    return 'CONFIGURED';
  }
  const norm = String(sku || '').trim().toUpperCase();
  if (norm && costPrice === 0 && verifiedZeroSkus.has(norm)) {
    return 'VERIFIED_ZERO';
  }
  return 'UNKNOWN';
}

export function buildCostProvenanceUpsertStatement(
  db: D1Database,
  sku: string,
  costStatus: 'VERIFIED_ZERO' | 'CONFIGURED' | 'UNKNOWN',
  nowMs: number
): D1PreparedStatement | null {
  const key = costProvenanceKey(sku);
  if (!key || !db || typeof db.prepare !== 'function') return null;
  const stamp = Math.max(0, Math.round(nowMs));
  return db
    .prepare(
      `INSERT INTO system_auth_settings (key, value, updated_at)
       VALUES (?, json_object('status', ?, 'revision', 1, 'updatedAt', ?), ?)
       ON CONFLICT(key) DO UPDATE SET
         value = json_object(
           'status', ?,
           'revision', COALESCE(
             CASE WHEN json_valid(system_auth_settings.value)
               THEN CAST(json_extract(system_auth_settings.value, '$.revision') AS INTEGER)
               ELSE 0
             END,
             0
           ) + 1,
           'updatedAt', excluded.updated_at
         ),
         updated_at = excluded.updated_at`
    )
    .bind(key, costStatus, stamp, stamp, costStatus);
}

export function buildConditionalCostProvenanceUpsertStatement(
  db: D1Database,
  sku: string,
  costStatus: 'VERIFIED_ZERO' | 'CONFIGURED' | 'UNKNOWN',
  nowMs: number,
  invId: string,
  invUpdatedAt: number,
  expectedCostPrice: number
): D1PreparedStatement | null {
  const key = costProvenanceKey(sku);
  const cleanSku = String(sku || '').trim();
  if (!key || !cleanSku || !db || typeof db.prepare !== 'function') return null;
  const stamp = Math.max(0, Math.round(nowMs));
  const cleanCost = Math.max(0, Math.round(expectedCostPrice));
  return db
    .prepare(
      `INSERT INTO system_auth_settings (key, value, updated_at)
       SELECT ?, json_object('status', ?, 'revision', 1, 'updatedAt', ?), ?
       FROM (SELECT 1)
       WHERE EXISTS (
         SELECT 1 FROM inventory i
         WHERE i.sku = ? AND i.id = ? AND i.cost_price = ? AND i.updated_at = ?
       )
       ON CONFLICT(key) DO UPDATE SET
         value = json_object(
           'status', ?,
           'revision', COALESCE(
             CASE WHEN json_valid(system_auth_settings.value)
               THEN CAST(json_extract(system_auth_settings.value, '$.revision') AS INTEGER)
               ELSE 0
             END,
             0
           ) + 1,
           'updatedAt', excluded.updated_at
         ),
         updated_at = excluded.updated_at`
    )
    .bind(key, costStatus, stamp, stamp, cleanSku, invId, cleanCost, invUpdatedAt, costStatus);
}

/** Persists canonical per-SKU cost provenance with bounded CAS retries so concurrent updates never clobber sibling SKUs. */
export async function updateVerifiedZeroCostSkus(
  db: D1Database,
  changes: ReadonlyArray<{ readonly sku: string; readonly costStatus: 'VERIFIED_ZERO' | 'CONFIGURED' | 'UNKNOWN' }>,
  nowMs: number
): Promise<void> {
  if (!db || typeof db.prepare !== 'function' || changes.length === 0) return;
  const deduped = new Map<string, 'VERIFIED_ZERO' | 'CONFIGURED' | 'UNKNOWN'>();
  for (const ch of changes) {
    const key = costProvenanceKey(ch.sku);
    if (key) deduped.set(key, ch.costStatus);
  }
  if (deduped.size === 0) return;

  const MAX_CAS_ATTEMPTS = 8;
  try {
    for (const [key, costStatus] of deduped.entries()) {
      let committed = false;
      for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
        const existing = await db
          .prepare('SELECT value FROM system_auth_settings WHERE key = ? LIMIT 1')
          .bind(key)
          .first<{ value?: string }>();
        if (!existing || typeof existing.value !== 'string') {
          const initialPayload = JSON.stringify({ status: costStatus, revision: 1, updatedAt: Math.max(0, Math.round(nowMs)) });
          const ins = await db
            .prepare('INSERT OR IGNORE INTO system_auth_settings (key, value, updated_at) VALUES (?, ?, ?)')
            .bind(key, initialPayload, Math.max(0, Math.round(nowMs)))
            .run();
          if (Number((ins as any)?.meta?.changes ?? 0) === 1) {
            committed = true;
            break;
          }
          continue;
        }
        let prevRevision = 0;
        try {
          const parsed = JSON.parse(existing.value);
          if (typeof parsed?.revision === 'number' && Number.isSafeInteger(parsed.revision) && parsed.revision >= 0) {
            prevRevision = parsed.revision;
          }
        } catch {
          prevRevision = 0;
        }
        const nextPayload = JSON.stringify({
          status: costStatus,
          revision: prevRevision + 1,
          updatedAt: Math.max(0, Math.round(nowMs)),
        });
        const upd = await db
          .prepare('UPDATE system_auth_settings SET value = ?, updated_at = ? WHERE key = ? AND value = ?')
          .bind(nextPayload, Math.max(0, Math.round(nowMs)), key, existing.value)
          .run();
        if (Number((upd as any)?.meta?.changes ?? 0) === 1) {
          committed = true;
          break;
        }
      }
      if (!committed) {
        throw new Error(`COST_PROVENANCE_CAS_CONFLICT:${key}`);
      }
    }
  } catch (err) {
    if (isMissingSettingsTableError(err)) return;
    throw err;
  }
}
