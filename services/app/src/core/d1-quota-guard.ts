/**
 * OmiHub Core D1 Quota Guard & Traffic Controller (CP116 Consumer Contract)
 *
 * Account-wide quota authority: InfraGuard (single Cloudflare D1 monitor owner).
 * This module NEVER calls Cloudflare GraphQL, NEVER executes D1 queries, NEVER
 * reads client-supplied simulation headers (x-d1-simulated-*), and NEVER treats
 * per-isolate RAM estimates as account quota usage.
 *
 * Trusted telemetry priority order:
 * 0. InfraGuard CP116 HMAC-SHA256 signed contract in R2 (D1_QUOTA_CONTRACT_R2
 *    or EVIDENCE_BUCKET / EVIDENCE_R2 + secret D1_QUOTA_HMAC_KEY). When
 *    configured, it is authoritative and fails closed to UNKNOWN on defects.
 * 1. InfraGuard snapshot JSON binding (D1_QUOTA_IG_SNAPSHOT_JSON / D1_QUOTA_IG_SNAPSHOT).
 * 2. Operator/test server env simulation (D1_QUOTA_SIMULATED_LEVEL or READ/WRITE percent).
 * 3. In-process test injection via setSimulatedQuotaLevel().
 * 4. Honest UNKNOWN when no trusted telemetry is present (never sheds live user/auth traffic).
 */

export const D1_LIMITS = {
  DAILY_READ_LIMIT: 5_000_000,
  DAILY_WRITE_LIMIT: 100_000,
  WARN_PERCENT: 60,
  THROTTLE_PERCENT: 80,
  SHED_PERCENT: 90,
  EXCEEDED_PERCENT: 100,
} as const;

export const ACCOUNT_METRICS_STATUS = 'BLOCKED_ACCOUNT_METRICS';
export const ACCOUNT_METRICS_VERIFIED = 'VERIFIED_IG_SNAPSHOT';
export const ACCOUNT_METRICS_SIGNED = 'VERIFIED_IG_SIGNED_CONTRACT';
export const IG_SNAPSHOT_MAX_AGE_MS = 30 * 60 * 1000;
export const IG_SIGNED_CONTRACT_OBJECT_KEY = 'd1-quota/shophuyvan-analytics/latest.json';
export const IG_SIGNED_CONTRACT_KEY_ID = 'shv-d1-quota-2026-10';

const SIGNED_CONTRACT_REFRESH_MS = 60 * 1000;
const IG_STATUS_THRESHOLDS = {
  warning: 80,
  throttle: 90,
  critical: 95,
  exhausted: 100,
} as const;

export const NONESSENTIAL_CRON_GROUPS = [
  'monthly_archive',
  'analytics_rebuild',
] as const;

export type D1QuotaLevel = 'NORMAL' | 'WARNING' | 'THROTTLE' | 'SHED' | 'EXCEEDED' | 'UNKNOWN';
export type D1RequestPriority = 'essential' | 'standard' | 'non_critical';
export type D1WriteBudgetClass =
  | 'P0_NEW_ORDER_CORE'
  | 'P0_PACKING_LABELS'
  | 'P0_INBOUND_RETURNS'
  | 'P0_ACTUAL_STOCK'
  | 'P1_OPERATIONAL_SYNC'
  | 'P2_BACKGROUND_ENRICHMENT';

export const D1_WRITE_BUDGET_POLICY = {
  P2_MAX_PERCENT_THRESHOLD: 60,
  TIKTOK_AUTO_ORDERS_COOLDOWN_MS: 5 * 60 * 1000,
  TIKTOK_AUTO_BACKFILL_COOLDOWN_MS: 10 * 60 * 1000,
  TIKTOK_AUTO_BACKFILL_MAX_PAGES: 1,
  TIKTOK_AUTO_BACKFILL_LIMIT: 40,
  TIKTOK_AUTO_FINANCE_TARGETED_COOLDOWN_MS: 15 * 60 * 1000,
  TIKTOK_AUTO_FINANCE_HEAD_COOLDOWN_MS: 15 * 60 * 1000,
} as const;

export function canExecuteWriteClass(
  quotaStatus: Pick<D1QuotaStatus, 'level' | 'maxPercent' | 'provenance' | 'canExecute'> | null | undefined,
  writeClass: D1WriteBudgetClass
): boolean {
  if (!quotaStatus || quotaStatus.level === 'EXCEEDED') return false;
  if (
    writeClass === 'P0_NEW_ORDER_CORE' ||
    writeClass === 'P0_PACKING_LABELS' ||
    writeClass === 'P0_INBOUND_RETURNS' ||
    writeClass === 'P0_ACTUAL_STOCK'
  ) {
    return quotaStatus.canExecute('essential');
  }
  if (writeClass === 'P1_OPERATIONAL_SYNC') {
    return (
      quotaStatus.level === 'NORMAL' ||
      quotaStatus.level === 'WARNING' ||
      (quotaStatus.level === 'UNKNOWN' && quotaStatus.provenance !== 'BLOCKED')
    );
  }
  if (!quotaStatus.canExecute('standard')) return false;
  if (quotaStatus.level === 'NORMAL') {
    return quotaStatus.maxPercent === null || quotaStatus.maxPercent < D1_WRITE_BUDGET_POLICY.P2_MAX_PERCENT_THRESHOLD;
  }
  return quotaStatus.level === 'UNKNOWN' && quotaStatus.provenance === 'UNKNOWN';
}

export interface D1QuotaContractBucketLike {
  get(key: string): Promise<{ json<T = unknown>(): Promise<T> } | null>;
}

export interface D1QuotaEnvLike {
  readonly D1_QUOTA_CONTRACT_R2?: D1QuotaContractBucketLike | unknown;
  readonly EVIDENCE_BUCKET?: D1QuotaContractBucketLike | unknown;
  readonly EVIDENCE_R2?: D1QuotaContractBucketLike | unknown;
  readonly D1_QUOTA_HMAC_KEY?: string;
  readonly D1_QUOTA_HMAC_KEY_ID?: string;
  readonly D1_QUOTA_CONTRACT_KEY?: string;
  readonly D1_QUOTA_ACCOUNT_ID?: string;
  readonly CLOUDFLARE_ACCOUNT_ID?: string;
  readonly D1_QUOTA_IG_SNAPSHOT_JSON?: string;
  readonly D1_QUOTA_IG_SNAPSHOT?: Record<string, unknown>;
  readonly D1_QUOTA_SNAPSHOT_TTL_MS?: string | number;
  readonly D1_QUOTA_SIMULATED_LEVEL?: string;
  readonly D1_QUOTA_SIMULATED_READ_PERCENT?: string | number;
  readonly D1_QUOTA_SIMULATED_WRITE_PERCENT?: string | number;
}

export interface D1QuotaStatus {
  readonly utcDay: string;
  readonly secondsUntilReset: number;
  readonly readPercent: number | null;
  readonly writePercent: number | null;
  readonly maxPercent: number | null;
  readonly level: D1QuotaLevel;
  readonly provenance: string;
  readonly telemetryStatus: string;
  readonly accountMetricsStatus: string;
  readonly accountId: string | null;
  readonly observedAt: string | null;
  readonly rowsRead: number | null;
  readonly rowsWritten: number | null;
  readonly plan: string | null;
  readonly snapshotError: string | null;
  readonly deferNonessential: boolean;
  readonly canExecute: (priority?: D1RequestPriority) => boolean;
}

interface VerifiedSnapshot {
  readonly schemaVersion: number | string | null;
  readonly accountId: string;
  readonly plan: string | null;
  readonly source: string;
  readonly day: string;
  readonly observedAt: string;
  readonly observedMs: number;
  readonly ttlMs: number;
  readonly rowsRead: number;
  readonly rowsWritten: number;
  readonly readLimit: number;
  readonly writeLimit: number;
  readonly readPercent: number;
  readonly writePercent: number;
  readonly coverageComplete: boolean | null;
}

interface CachedSignedContract {
  readonly cacheKey: string;
  readonly bindingRef: D1QuotaContractBucketLike;
  readonly fetchedAtMs: number;
  readonly snapshot?: VerifiedSnapshot;
  readonly error?: string;
  readonly accountId?: string;
  readonly observedAt?: string;
}

interface TrustedSimulationState {
  simulatedReadPercent: number | null;
  simulatedWritePercent: number | null;
  testUtcDayOverride: string;
  testNowMsOverride: number | null;
}

let trustedState: TrustedSimulationState = {
  simulatedReadPercent: null,
  simulatedWritePercent: null,
  testUtcDayOverride: '',
  testNowMsOverride: null,
};

let signedContractState: CachedSignedContract | null = null;
let inflightContractFetch: {
  readonly bindingRef: D1QuotaContractBucketLike;
  readonly cacheKey: string;
  readonly promise: Promise<void>;
} | null = null;

function nowMs(): number {
  return trustedState.testNowMsOverride ?? Date.now();
}

export function setTestNowMsForTest(timestampMs: number | null): void {
  if (timestampMs === null || timestampMs === undefined) {
    trustedState.testNowMsOverride = null;
    return;
  }
  const n = Number(timestampMs);
  trustedState.testNowMsOverride = Number.isFinite(n) ? Math.trunc(n) : null;
}

export function resetQuotaStateForTest(utcDay = ''): void {
  trustedState = {
    simulatedReadPercent: null,
    simulatedWritePercent: null,
    testUtcDayOverride: utcDay || '',
    testNowMsOverride: null,
  };
  signedContractState = null;
  inflightContractFetch = null;
}

export function setSimulatedQuotaLevel(readPercent: number | null, writePercent: number | null = 0): void {
  const clamp = (value: number | null): number | null => {
    if (value === null || value === undefined) return null;
    const n = Number(value);
    if (!Number.isFinite(n)) return null;
    return Math.max(0, Math.min(100, n));
  };
  trustedState.simulatedReadPercent = clamp(readPercent);
  trustedState.simulatedWritePercent = clamp(writePercent);
}

export function getCurrentUtcDay(): string {
  if (trustedState.testUtcDayOverride) return trustedState.testUtcDayOverride;
  return new Date(nowMs()).toISOString().slice(0, 10);
}

function getRealUtcDay(): string {
  return new Date(nowMs()).toISOString().slice(0, 10);
}

export function getSecondsUntilUtcMidnight(): number {
  const now = new Date(nowMs());
  const nextMidnight = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0, 0)
  );
  return Math.max(1, Math.round((nextMidnight.getTime() - now.getTime()) / 1000));
}

export function isQuotaExemptPath(pathname = '', method = 'GET'): boolean {
  const m = String(method || 'GET').toUpperCase();
  if (m === 'OPTIONS') return true;
  const path = String(pathname || '/').replace(/\/+/g, '/').toLowerCase();
  if (path === '/' || path === '/health' || path === '/favicon.ico') return true;
  if (path === '/api/v1/auth' || path.startsWith('/api/v1/auth/')) return true;
  if (/^\/channels\/[^/]+\/callback$/.test(path)) return true;
  return false;
}

/**
 * Classify OmiHub Core route priority for graduated D1 quota shedding:
 * - 'essential': live order ingestion/webhooks, auth/callbacks, packing labels/POS checkout
 * - 'non_critical': heavy analytics reports, reconciliation triggers, bulk ad/sync operations
 * - 'standard': normal operational endpoints (orders list, shops, inventory, staff)
 */
export function getRequestPriority(pathname = '', method = 'GET', headers: unknown = null): D1RequestPriority {
  void headers;
  const path = String(pathname || '').replace(/\/+/g, '/').toLowerCase();
  const m = String(method || 'GET').toUpperCase();

  if (
    path === '/api/webhooks' ||
    path.startsWith('/api/webhooks/') ||
    path.includes('/webhook') ||
    path === '/api/v1/auth' ||
    path.startsWith('/api/v1/auth/') ||
    /^\/channels\/[^/]+\/callback$/.test(path) ||
    /^\/api\/v1\/orders\/[^/]+\/label$/.test(path) ||
    path === '/api/v1/orders/arrange-shipment' ||
    path === '/api/v1/orders/print-labels' ||
    path === '/api/v1/orders/batch-pack' ||
    path === '/api/v1/pos/checkout' ||
    path.startsWith('/api/v1/packing') ||
    path === '/api/internal/tiktok-bridge/orders-batch' ||
    path === '/api/internal/tiktok-bridge/labels-batch' ||
    path === '/api/internal/tiktok-bridge/returns-batch' ||
    path === '/api/v1/returns/batch-confirm-receipt' ||
    /^\/api\/v1\/returns\/[^/]+\/(confirm-receipt|restock)$/.test(path) ||
    path === '/api/v1/inventory/products/quick-update' ||
    path === '/api/v1/inventory/bulk-adjust/apply' ||
    path === '/api/v1/inventory/bulk-update/apply' ||
    path === '/api/v1/inventory/pool-transfers' ||
    path === '/api/v1/inventory/marketplace-stock/apply' ||
    path.startsWith('/api/v1/inventory/po/') ||
    path.startsWith('/api/v1/inventory/import-orders') ||
    /^\/api\/v1\/shops\/[^/]+\/refresh-token$/.test(path)
  ) {
    return 'essential';
  }

  if (
    path === '/api/v1/analytics' ||
    path.startsWith('/api/v1/analytics/') ||
    path === '/api/v1/ads' ||
    path.startsWith('/api/v1/ads/') ||
    path === '/api/v1/ops' ||
    path.startsWith('/api/v1/ops/') ||
    path.startsWith('/api/v1/orders/reconcile-') ||
    /^\/api\/v1\/shops\/[^/]+\/sync-orders$/.test(path)
  ) {
    return 'non_critical';
  }

  return 'standard';
}

export function resolveCronDeferral(quotaStatus: Pick<D1QuotaStatus, 'level'> | null | undefined): {
  readonly skipAll: boolean;
  readonly deferred: ReadonlyArray<string>;
} {
  if (quotaStatus?.level === 'EXCEEDED') return { skipAll: true, deferred: [] };
  if (quotaStatus?.level === 'THROTTLE' || quotaStatus?.level === 'SHED') {
    return { skipAll: false, deferred: [...NONESSENTIAL_CRON_GROUPS] };
  }
  return { skipAll: false, deferred: [] };
}

function toNonNegativeInt(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
  }
  if (typeof value === 'string' && /^(0|[1-9]\d*)$/.test(value.trim())) {
    const n = Number(value.trim());
    return Number.isSafeInteger(n) ? n : null;
  }
  return null;
}

function toPositiveInt(value: unknown): number | null {
  const n = toNonNegativeInt(value);
  return n !== null && n > 0 ? n : null;
}

function levelFromPercent(maxPercent: number | null | undefined): D1QuotaLevel {
  if (maxPercent === null || maxPercent === undefined) return 'UNKNOWN';
  if (maxPercent >= D1_LIMITS.EXCEEDED_PERCENT) return 'EXCEEDED';
  if (maxPercent >= D1_LIMITS.SHED_PERCENT) return 'SHED';
  if (maxPercent >= D1_LIMITS.THROTTLE_PERCENT) return 'THROTTLE';
  if (maxPercent >= D1_LIMITS.WARN_PERCENT) return 'WARNING';
  return 'NORMAL';
}

function parseLevelToken(token: unknown): number | null {
  const upper = String(token ?? '').toUpperCase().trim();
  if (!upper || upper === 'UNKNOWN') return null;
  if (upper === 'EXCEEDED') return 100;
  if (upper === 'SHED') return 90;
  if (upper === 'THROTTLE') return 80;
  if (upper === 'WARNING') return 60;
  if (upper === 'NORMAL') return 20;
  const n = Number(upper);
  if (Number.isFinite(n)) return Math.max(0, Math.min(100, n));
  return null;
}

function hasForbiddenKeyDeep(value: unknown, depth = 0): boolean {
  if (!value || typeof value !== 'object' || depth > 6) return false;
  for (const key of Object.keys(value as Record<string, unknown>)) {
    if (/token|secret|authorization|cookie|password|api[-_]?key/i.test(key)) return true;
    if (hasForbiddenKeyDeep((value as Record<string, unknown>)[key], depth + 1)) return true;
  }
  return false;
}

export function parseInfraGuardSnapshot(env: D1QuotaEnvLike = {}): {
  readonly snapshot?: VerifiedSnapshot;
  readonly error?: string;
  readonly accountId?: string;
  readonly observedAt?: string;
} {
  const raw = env?.D1_QUOTA_IG_SNAPSHOT_JSON ?? env?.D1_QUOTA_IG_SNAPSHOT ?? null;
  if (raw === null || raw === undefined || raw === '') return { error: 'MISSING' };

  let snap: unknown = raw;
  if (typeof raw === 'string') {
    try {
      snap = JSON.parse(raw);
    } catch {
      return { error: 'MALFORMED' };
    }
  }
  if (!snap || typeof snap !== 'object' || Array.isArray(snap)) return { error: 'MALFORMED' };

  const obj = snap as Record<string, any>;
  if (hasForbiddenKeyDeep(obj)) {
    return { error: 'FORBIDDEN_FIELD' };
  }
  if (obj.error_reason || obj.metricsKind === 'unavailable' || obj.status === 'UNKNOWN') {
    return { error: 'UNAVAILABLE' };
  }

  const accountId = String(obj.accountId ?? obj.account_id ?? '').trim().toLowerCase();
  if (!/^[a-f0-9]{32}$/.test(accountId)) return { error: 'ACCOUNT_UNVERIFIED' };

  const expected = String(env?.D1_QUOTA_ACCOUNT_ID ?? env?.CLOUDFLARE_ACCOUNT_ID ?? '').trim().toLowerCase();
  if (expected && accountId !== expected) return { error: 'WRONG_ACCOUNT', accountId };

  const observedRaw = obj.observedAt ?? obj.observed_at ?? obj.checkedAt ?? obj.checked_at ?? null;
  const observedMs = observedRaw ? Date.parse(String(observedRaw)) : NaN;
  if (!Number.isFinite(observedMs)) return { error: 'NO_OBSERVED_AT', accountId };

  const ttlRaw = Number(env?.D1_QUOTA_SNAPSHOT_TTL_MS);
  const ttlMs = Number.isFinite(ttlRaw) && ttlRaw > 0 ? ttlRaw : IG_SNAPSHOT_MAX_AGE_MS;
  const ageMs = nowMs() - observedMs;
  if (ageMs < -60_000 || ageMs > ttlMs) {
    return { error: 'STALE', accountId, observedAt: String(observedRaw) };
  }

  const day =
    String(obj.reportDateUTC ?? obj.dayUTC ?? obj.day ?? '').slice(0, 10) ||
    new Date(observedMs).toISOString().slice(0, 10);
  if (day !== getRealUtcDay()) {
    return { error: 'DAY_MISMATCH', accountId, observedAt: String(observedRaw) };
  }

  const totals = obj.totals && typeof obj.totals === 'object' ? obj.totals : obj;
  const rowsRead = toNonNegativeInt(totals.rowsRead ?? obj.rowsRead);
  const rowsWritten = toNonNegativeInt(totals.rowsWritten ?? obj.rowsWritten);
  if (rowsRead === null || rowsWritten === null) return { error: 'MALFORMED', accountId };

  const limitSource =
    obj.quotas && typeof obj.quotas === 'object'
      ? obj.quotas
      : obj.limits && typeof obj.limits === 'object'
        ? obj.limits
        : {};
  const readLimit = toPositiveInt(limitSource.rowsRead) ?? D1_LIMITS.DAILY_READ_LIMIT;
  const writeLimit = toPositiveInt(limitSource.rowsWritten) ?? D1_LIMITS.DAILY_WRITE_LIMIT;

  const readPercent = Math.round((rowsRead / readLimit) * 1000) / 10;
  const writePercent = Math.round((rowsWritten / writeLimit) * 1000) / 10;

  return {
    snapshot: {
      schemaVersion: obj.schema_version ?? obj.schemaVersion ?? null,
      accountId,
      plan: typeof obj.plan === 'string' ? obj.plan : null,
      source: typeof obj.source === 'string' ? obj.source : 'INFRA_GUARD',
      day,
      observedAt: String(observedRaw),
      observedMs,
      ttlMs,
      rowsRead,
      rowsWritten,
      readLimit,
      writeLimit,
      readPercent,
      writePercent,
      coverageComplete: typeof obj.coverage?.complete === 'boolean' ? obj.coverage.complete : null,
    },
  };
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  const rec = value as Record<string, unknown>;
  return (
    '{' +
    Object.keys(rec)
      .sort()
      .map((k) => JSON.stringify(k) + ':' + stableStringify(rec[k]))
      .join(',') +
    '}'
  );
}

function canonicalizeSignedContract(contract: Record<string, unknown>): string {
  const unsigned: Record<string, unknown> = {};
  for (const key of Object.keys(contract)) {
    if (key !== 'signature') unsigned[key] = contract[key];
  }
  return stableStringify(unsigned);
}

function timingSafeEqualString(a: string, b: string): boolean {
  const sa = String(a);
  const sb = String(b);
  if (sa.length !== sb.length) return false;
  let diff = 0;
  for (let i = 0; i < sa.length; i++) diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  return diff === 0;
}

async function hmacSha256Hex(keyText: string, text: string): Promise<string | null> {
  const keyBytes = new TextEncoder().encode(String(keyText));
  if (keyBytes.length < 16) return null;
  const key = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(text));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function percentUsed2dp(value: number, limit: number): string {
  const v = BigInt(value);
  const l = BigInt(limit);
  const basis = (v * 10000n + l / 2n) / l;
  return (basis / 100n).toString() + '.' + (basis % 100n).toString().padStart(2, '0');
}

function classifyIgStatus(percentMax: string): string {
  const p = Number(percentMax);
  if (!Number.isFinite(p)) return 'UNKNOWN';
  if (p >= IG_STATUS_THRESHOLDS.exhausted) return 'EXHAUSTED';
  if (p >= IG_STATUS_THRESHOLDS.critical) return 'CRITICAL';
  if (p >= IG_STATUS_THRESHOLDS.throttle) return 'THROTTLE';
  if (p >= IG_STATUS_THRESHOLDS.warning) return 'WARNING';
  return 'NORMAL';
}

export async function verifySignedContract(
  contract: unknown,
  env: D1QuotaEnvLike = {}
): Promise<{
  readonly snapshot?: VerifiedSnapshot;
  readonly error?: string;
  readonly accountId?: string;
  readonly observedAt?: string;
}> {
  if (!contract || typeof contract !== 'object' || Array.isArray(contract)) return { error: 'MALFORMED' };
  const c = contract as Record<string, any>;
  if (c.schema_version !== 1 || c.kind !== 'infraguard-d1-quota-status') return { error: 'MALFORMED' };
  if (c.projectId !== 'shophuyvan-analytics') return { error: 'WRONG_PROJECT' };
  if (hasForbiddenKeyDeep(c)) return { error: 'FORBIDDEN_FIELD' };
  if (c.error_reason || c.metricsKind !== 'account-wide-observed' || c.status === 'UNKNOWN') {
    return { error: 'UNAVAILABLE' };
  }

  const accountId = String(c.accountId ?? '').trim().toLowerCase();
  if (!/^[a-f0-9]{32}$/.test(accountId)) return { error: 'ACCOUNT_UNVERIFIED' };
  const expected = String(env?.D1_QUOTA_ACCOUNT_ID ?? env?.CLOUDFLARE_ACCOUNT_ID ?? '').trim().toLowerCase();
  if (expected && accountId !== expected) return { error: 'WRONG_ACCOUNT', accountId };

  const sig = c.signature;
  if (!sig || typeof sig !== 'object') return { error: 'SIGNATURE_MISSING', accountId };
  if (sig.alg !== 'HMAC-SHA256') return { error: 'SIGNATURE_ALG', accountId };
  const expectedKeyId = String(env?.D1_QUOTA_HMAC_KEY_ID || IG_SIGNED_CONTRACT_KEY_ID);
  if (sig.keyId !== expectedKeyId) return { error: 'SIGNATURE_KEY_ID', accountId };
  if (typeof sig.value !== 'string' || !/^[a-f0-9]{64}$/.test(sig.value)) {
    return { error: 'SIGNATURE_INVALID', accountId };
  }
  const keyText = env?.D1_QUOTA_HMAC_KEY;
  if (typeof keyText !== 'string' || new TextEncoder().encode(keyText).length < 16) {
    return { error: 'SIGNING_KEY_MISSING', accountId };
  }
  const expectedSig = await hmacSha256Hex(keyText, canonicalizeSignedContract(c));
  if (!expectedSig || !timingSafeEqualString(expectedSig, sig.value)) {
    return { error: 'SIGNATURE_INVALID', accountId };
  }

  const rowsRead = toNonNegativeInt(c.rowsRead);
  const rowsWritten = toNonNegativeInt(c.rowsWritten);
  const readLimit = toPositiveInt(c.limits?.rowsRead);
  const writeLimit = toPositiveInt(c.limits?.rowsWritten);
  if (rowsRead === null || rowsWritten === null || readLimit === null || writeLimit === null) {
    return { error: 'MALFORMED', accountId };
  }
  const readPct = percentUsed2dp(rowsRead, readLimit);
  const writePct = percentUsed2dp(rowsWritten, writeLimit);
  const maxPct = Math.max(Number(readPct), Number(writePct)).toFixed(2);
  if (
    String(c.percentages?.rowsRead) !== readPct ||
    String(c.percentages?.rowsWritten) !== writePct ||
    String(c.percentages?.max) !== maxPct
  ) {
    return { error: 'PERCENT_MISMATCH', accountId };
  }
  if (classifyIgStatus(maxPct) !== c.status) return { error: 'STATUS_MISMATCH', accountId };

  const observedRaw = c.observed_at ?? c.checked_at ?? null;
  const observedMs = observedRaw ? Date.parse(String(observedRaw)) : NaN;
  if (!Number.isFinite(observedMs)) return { error: 'NO_OBSERVED_AT', accountId };
  const ttlSecRaw = Number(c.freshness?.ttlSeconds);
  const ttlMs = (Number.isFinite(ttlSecRaw) && ttlSecRaw > 0 ? ttlSecRaw : 1800) * 1000;
  const ageMs = nowMs() - observedMs;
  if (ageMs < -60_000 || ageMs > ttlMs || c.freshness?.isFresh === false) {
    return { error: 'STALE', accountId, observedAt: String(observedRaw) };
  }
  const day = String(c.dayUTC ?? '').slice(0, 10);
  if (day !== getRealUtcDay()) {
    return { error: 'DAY_MISMATCH', accountId, observedAt: String(observedRaw) };
  }

  return {
    snapshot: {
      schemaVersion: 1,
      accountId,
      plan: typeof c.plan === 'string' ? c.plan : null,
      source: 'INFRA_GUARD_SIGNED_CONTRACT',
      day,
      observedAt: String(observedRaw),
      observedMs,
      ttlMs,
      rowsRead,
      rowsWritten,
      readLimit,
      writeLimit,
      readPercent: Number(readPct),
      writePercent: Number(writePct),
      coverageComplete: typeof c.coverage?.complete === 'boolean' ? c.coverage.complete : null,
    },
  };
}

function isR2BucketLike(value: unknown): value is D1QuotaContractBucketLike {
  return Boolean(value && typeof value === 'object' && typeof (value as D1QuotaContractBucketLike).get === 'function');
}

function quotaContractBinding(env: D1QuotaEnvLike): D1QuotaContractBucketLike | null {
  if (env && isR2BucketLike(env.D1_QUOTA_CONTRACT_R2)) return env.D1_QUOTA_CONTRACT_R2;
  if (env && isR2BucketLike(env.EVIDENCE_BUCKET)) return env.EVIDENCE_BUCKET;
  if (env && isR2BucketLike(env.EVIDENCE_R2)) return env.EVIDENCE_R2;
  return null;
}

function signedContractConfigured(env: D1QuotaEnvLike): boolean {
  return Boolean(
    quotaContractBinding(env) &&
      typeof env?.D1_QUOTA_HMAC_KEY === 'string' &&
      env.D1_QUOTA_HMAC_KEY.length > 0
  );
}

function validateCachedSnapshotFreshness(
  snapshot: VerifiedSnapshot
): { readonly ok: true } | { readonly ok: false; readonly error: 'DAY_MISMATCH' | 'STALE' } {
  if (snapshot.day !== getRealUtcDay()) {
    return { ok: false, error: 'DAY_MISMATCH' };
  }
  const ageMs = nowMs() - snapshot.observedMs;
  if (ageMs < -60_000 || ageMs > snapshot.ttlMs) {
    return { ok: false, error: 'STALE' };
  }
  return { ok: true };
}

export async function resolveQuotaStatus(env: D1QuotaEnvLike = {}): Promise<D1QuotaStatus> {
  if (signedContractConfigured(env)) {
    const binding = quotaContractBinding(env)!;
    const objectKey = String(env.D1_QUOTA_CONTRACT_KEY || IG_SIGNED_CONTRACT_OBJECT_KEY);
    const cacheKey = `${objectKey}|${String(env.D1_QUOTA_HMAC_KEY_ID || IG_SIGNED_CONTRACT_KEY_ID)}|${String(env.D1_QUOTA_HMAC_KEY?.length || 0)}`;
    const cachedSnapshotFresh =
      !signedContractState?.snapshot ||
      validateCachedSnapshotFreshness(signedContractState.snapshot).ok;
    const fresh =
      signedContractState &&
      signedContractState.bindingRef === binding &&
      signedContractState.cacheKey === cacheKey &&
      cachedSnapshotFresh &&
      nowMs() - signedContractState.fetchedAtMs < SIGNED_CONTRACT_REFRESH_MS;

    if (!fresh) {
      if (
        inflightContractFetch &&
        inflightContractFetch.bindingRef === binding &&
        inflightContractFetch.cacheKey === cacheKey
      ) {
        await inflightContractFetch.promise;
      } else {
        const fetchTask = (async () => {
          const fetchedAtMs = nowMs();
          let next: CachedSignedContract = {
            cacheKey,
            bindingRef: binding,
            fetchedAtMs,
            error: 'UNAVAILABLE',
          };
          try {
            const obj = await binding.get(objectKey);
            if (!obj) {
              next = {
                cacheKey,
                bindingRef: binding,
                fetchedAtMs,
                error: 'MISSING_OBJECT',
              };
            } else {
              const contract = await obj.json();
              const verified = await verifySignedContract(contract, env);
              next = {
                cacheKey,
                bindingRef: binding,
                fetchedAtMs,
                ...verified,
              };
            }
          } catch {
            next = {
              cacheKey,
              bindingRef: binding,
              fetchedAtMs,
              error: 'FETCH_FAILED',
            };
          }
          signedContractState = next;
        })();

        inflightContractFetch = { bindingRef: binding, cacheKey, promise: fetchTask };
        try {
          await fetchTask;
        } finally {
          if (inflightContractFetch?.promise === fetchTask) {
            inflightContractFetch = null;
          }
        }
      }
    }
  }
  return getQuotaStatus(env);
}

function buildStatus(fields: {
  readonly readPercent?: number | null;
  readonly writePercent?: number | null;
  readonly maxPercent?: number | null;
  readonly level?: D1QuotaLevel;
  readonly provenance: string;
  readonly telemetryStatus: string;
  readonly accountMetricsStatus: string;
  readonly accountId?: string | null;
  readonly observedAt?: string | null;
  readonly rowsRead?: number | null;
  readonly rowsWritten?: number | null;
  readonly plan?: string | null;
  readonly snapshotError?: string | null;
}): D1QuotaStatus {
  const level = fields.level ?? levelFromPercent(fields.maxPercent ?? null);
  return {
    utcDay: getCurrentUtcDay(),
    secondsUntilReset: getSecondsUntilUtcMidnight(),
    readPercent: fields.readPercent ?? null,
    writePercent: fields.writePercent ?? null,
    maxPercent: fields.maxPercent ?? null,
    level,
    provenance: fields.provenance,
    telemetryStatus: fields.telemetryStatus,
    accountMetricsStatus: fields.accountMetricsStatus,
    accountId: fields.accountId ?? null,
    observedAt: fields.observedAt ?? null,
    rowsRead: fields.rowsRead ?? null,
    rowsWritten: fields.rowsWritten ?? null,
    plan: fields.plan ?? null,
    snapshotError: fields.snapshotError ?? null,
    deferNonessential: level === 'UNKNOWN',
    canExecute: (priority: D1RequestPriority = 'essential') => {
      if (level === 'UNKNOWN') return true;
      if (level === 'EXCEEDED') return false;
      if (level === 'SHED' && priority !== 'essential') return false;
      if (level === 'THROTTLE' && priority === 'non_critical') return false;
      return true;
    },
  };
}

export function getQuotaStatus(env: D1QuotaEnvLike = {}, _request: unknown = null): D1QuotaStatus {
  void _request;

  if (signedContractConfigured(env)) {
    const binding = quotaContractBinding(env);
    if (signedContractState && signedContractState.bindingRef === binding && signedContractState.snapshot) {
      const s = signedContractState.snapshot;
      const freshness = validateCachedSnapshotFreshness(s);
      if (!freshness.ok) {
        return buildStatus({
          level: 'UNKNOWN',
          provenance: 'INFRA_GUARD_SIGNED_CONTRACT_INVALID',
          telemetryStatus: 'STALE',
          accountMetricsStatus: 'STALE',
          accountId: s.accountId,
          observedAt: s.observedAt,
          snapshotError: freshness.error,
        });
      }
      const maxPercent = Math.max(s.readPercent, s.writePercent);
      return buildStatus({
        readPercent: s.readPercent,
        writePercent: s.writePercent,
        maxPercent,
        provenance: 'INFRA_GUARD_SIGNED_CONTRACT',
        telemetryStatus: 'VERIFIED',
        accountMetricsStatus: ACCOUNT_METRICS_SIGNED,
        accountId: s.accountId,
        observedAt: s.observedAt,
        rowsRead: s.rowsRead,
        rowsWritten: s.rowsWritten,
        plan: s.plan,
      });
    }
    const err = signedContractState?.error || 'NOT_RESOLVED';
    const stale = err === 'STALE' || err === 'DAY_MISMATCH';
    return buildStatus({
      level: 'UNKNOWN',
      provenance: 'INFRA_GUARD_SIGNED_CONTRACT_INVALID',
      telemetryStatus: stale ? 'STALE' : 'UNVERIFIED',
      accountMetricsStatus: stale ? 'STALE' : ACCOUNT_METRICS_STATUS,
      accountId: signedContractState?.accountId ?? null,
      observedAt: signedContractState?.observedAt ?? null,
      snapshotError: err,
    });
  }

  const ig = parseInfraGuardSnapshot(env || {});
  if (ig.snapshot) {
    const s = ig.snapshot;
    const maxPercent = Math.max(s.readPercent, s.writePercent);
    return buildStatus({
      readPercent: s.readPercent,
      writePercent: s.writePercent,
      maxPercent,
      provenance: 'INFRA_GUARD_SNAPSHOT',
      telemetryStatus: 'VERIFIED',
      accountMetricsStatus: ACCOUNT_METRICS_VERIFIED,
      accountId: s.accountId,
      observedAt: s.observedAt,
      rowsRead: s.rowsRead,
      rowsWritten: s.rowsWritten,
      plan: s.plan,
    });
  }
  if (ig.error && ig.error !== 'MISSING') {
    const stale = ig.error === 'STALE' || ig.error === 'DAY_MISMATCH';
    return buildStatus({
      level: 'UNKNOWN',
      provenance: 'INFRA_GUARD_SNAPSHOT_INVALID',
      telemetryStatus: stale ? 'STALE' : 'UNVERIFIED',
      accountMetricsStatus: stale ? 'STALE' : ACCOUNT_METRICS_STATUS,
      accountId: ig.accountId ?? null,
      observedAt: ig.observedAt ?? null,
      snapshotError: ig.error,
    });
  }

  const parseOptionalPercent = (raw: string | number | undefined): number | null => {
    if (raw === undefined || raw === null) return null;
    if (typeof raw === 'string' && raw.trim() === '') return null;
    const n = Number(raw);
    return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : null;
  };

  if (env) {
    let readPercent = parseLevelToken(env.D1_QUOTA_SIMULATED_LEVEL);
    let writePercent: number | null = null;
    const parsedRead = parseOptionalPercent(env.D1_QUOTA_SIMULATED_READ_PERCENT);
    const parsedWrite = parseOptionalPercent(env.D1_QUOTA_SIMULATED_WRITE_PERCENT);
    if (parsedRead !== null) readPercent = parsedRead;
    if (parsedWrite !== null) writePercent = parsedWrite;
    if (readPercent !== null || writePercent !== null) {
      const rp = readPercent ?? 0;
      const wp = writePercent ?? 0;
      return buildStatus({
        readPercent: rp,
        writePercent: wp,
        maxPercent: Math.max(rp, wp),
        provenance: 'ENV_SIMULATED',
        telemetryStatus: 'SIMULATED',
        accountMetricsStatus: ACCOUNT_METRICS_STATUS,
      });
    }
  }

  if (trustedState.simulatedReadPercent !== null || trustedState.simulatedWritePercent !== null) {
    const readPercent = trustedState.simulatedReadPercent ?? 0;
    const writePercent = trustedState.simulatedWritePercent ?? 0;
    return buildStatus({
      readPercent,
      writePercent,
      maxPercent: Math.max(readPercent, writePercent),
      provenance: 'IN_MEMORY_SIMULATED',
      telemetryStatus: 'SIMULATED',
      accountMetricsStatus: ACCOUNT_METRICS_STATUS,
    });
  }

  return buildStatus({
    level: 'UNKNOWN',
    provenance: 'UNKNOWN',
    telemetryStatus: 'UNKNOWN',
    accountMetricsStatus: ACCOUNT_METRICS_STATUS,
  });
}

export function createQuotaExceededResponse(
  cors: Record<string, string> = {},
  reason = 'D1 daily quota limit reached',
  quotaStatus: D1QuotaStatus | null = null
): Response {
  const secondsUntilReset = quotaStatus?.secondsUntilReset ?? getSecondsUntilUtcMidnight();
  const resetIso = new Date(nowMs() + secondsUntilReset * 1000).toISOString();
  const provenance = quotaStatus?.provenance || 'UNKNOWN';
  const msg = `${reason}. Non-essential requests suspended until 00:00 UTC.`;

  return new Response(
    JSON.stringify({
      ok: false,
      success: false,
      error: 'D1_QUOTA_EXCEEDED',
      status: 507,
      message: msg,
      quota: {
        limit_read: D1_LIMITS.DAILY_READ_LIMIT,
        limit_write: D1_LIMITS.DAILY_WRITE_LIMIT,
        reset_at_utc: resetIso,
        seconds_until_reset: secondsUntilReset,
        provenance,
        telemetry_status: quotaStatus?.telemetryStatus || 'UNKNOWN',
        account_metrics_status: quotaStatus?.accountMetricsStatus || ACCOUNT_METRICS_STATUS,
      },
    }),
    {
      status: 507,
      headers: {
        ...cors,
        'Content-Type': 'application/json',
        'Retry-After': String(secondsUntilReset),
        'X-D1-Quota-Status': 'EXCEEDED',
        'X-D1-Quota-Level': 'EXCEEDED',
        'X-D1-Quota-Reset-UTC': resetIso,
        'X-D1-Quota-Provenance': provenance,
      },
    }
  );
}

export function createQuotaThrottledResponse(
  cors: Record<string, string> = {},
  target = 'background_task',
  options: { readonly level?: string; readonly message?: string; readonly quotaStatus?: D1QuotaStatus | null } = {}
): Response {
  const level = options.level || 'THROTTLE';
  const isShed = level === 'SHED';
  const status = 429;
  const message =
    options.message ||
    (isShed
      ? `D1 quota in shedding mode (>90%). Non-essential task '${target}' suspended to protect core OMS traffic.`
      : `D1 quota at degraded threshold (>80%). Task '${target}' deferred to protect core OMS traffic.`);
  const provenance = options.quotaStatus?.provenance || 'UNKNOWN';

  return new Response(
    JSON.stringify({
      ok: false,
      success: false,
      error: isShed ? 'D1_QUOTA_SHED' : 'D1_QUOTA_THROTTLED',
      status,
      level,
      message,
      retry_after_seconds: 300,
      provenance,
      telemetry_status: options.quotaStatus?.telemetryStatus || 'UNKNOWN',
      account_metrics_status: options.quotaStatus?.accountMetricsStatus || ACCOUNT_METRICS_STATUS,
    }),
    {
      status,
      headers: {
        ...cors,
        'Content-Type': 'application/json',
        'Retry-After': '300',
        'X-D1-Quota-Status': isShed ? 'SHED' : 'THROTTLED',
        'X-D1-Quota-Level': level,
        'X-D1-Quota-Provenance': provenance,
      },
    }
  );
}

export function applyQuotaHeaders(
  response: Response | null | undefined,
  quotaStatus: D1QuotaStatus | null | undefined
): Response | null | undefined {
  if (!response || !quotaStatus || !response.headers) return response;
  try {
    response.headers.set('X-D1-Quota-Level', quotaStatus.level);
    response.headers.set('X-D1-Quota-Provenance', quotaStatus.provenance);
    response.headers.set('X-D1-Quota-Metrics-Status', quotaStatus.accountMetricsStatus);
    if (quotaStatus.readPercent !== null && quotaStatus.readPercent !== undefined) {
      response.headers.set('X-D1-Quota-Read-Percent', String(quotaStatus.readPercent));
    }
    if (quotaStatus.writePercent !== null && quotaStatus.writePercent !== undefined) {
      response.headers.set('X-D1-Quota-Write-Percent', String(quotaStatus.writePercent));
    }
    if (quotaStatus.level === 'WARNING') {
      response.headers.set('X-D1-Quota-Warning', 'WARNING_60_PERCENT_REACHED');
    }
  } catch {
    // Response may be immutable in edge/mock contexts
  }
  return response;
}

export function formatQuotaHealthSummary(quotaStatus: D1QuotaStatus): {
  readonly level: D1QuotaLevel;
  readonly provenance: string;
  readonly telemetryStatus: string;
  readonly accountMetricsStatus: string;
  readonly readPercent: number | null;
  readonly writePercent: number | null;
  readonly observedAt: string | null;
  readonly utcDay: string;
  readonly secondsUntilReset: number;
} {
  return {
    level: quotaStatus.level,
    provenance: quotaStatus.provenance,
    telemetryStatus: quotaStatus.telemetryStatus,
    accountMetricsStatus: quotaStatus.accountMetricsStatus,
    readPercent: quotaStatus.readPercent,
    writePercent: quotaStatus.writePercent,
    observedAt: quotaStatus.observedAt,
    utcDay: quotaStatus.utcDay,
    secondsUntilReset: quotaStatus.secondsUntilReset,
  };
}
