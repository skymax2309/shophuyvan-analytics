/**
 * D1 Quota Guard & Background Traffic Controller
 *
 * Account-wide quota authority: InfraGuard (the single Cloudflare D1 monitor
 * owner). This module NEVER polls Cloudflare, never reads client-supplied
 * quota simulation headers and never treats per-isolate RAM counters as
 * account usage.
 *
 * Trusted input sources, in priority order:
 * 0. InfraGuard signed contract (CP116, user-chosen Phuong an B): an
 *    HMAC-SHA256-signed object in R2 (binding env.D1_QUOTA_CONTRACT_R2,
 *    secret env.D1_QUOTA_HMAC_KEY). The signature is verified before any
 *    field is trusted; percentages and status are re-derived from
 *    rows/limits. When this channel is configured it is authoritative and
 *    fails closed to UNKNOWN on any defect (no silent fallthrough).
 * 1. InfraGuard snapshot delivered through a server-side Worker binding
 *    (env.D1_QUOTA_IG_SNAPSHOT_JSON string or env.D1_QUOTA_IG_SNAPSHOT object).
 *    The snapshot is validated before use: account id shape (and match with
 *    env.D1_QUOTA_ACCOUNT_ID / env.CLOUDFLARE_ACCOUNT_ID when the operator
 *    pins it), observed-at timestamp inside its TTL, UTC day match, and
 *    non-negative integer row counters. Anything missing, stale, malformed,
 *    or for a different account degrades to an explicit UNKNOWN/STALE state.
 * 2. Operator/test configuration in env (D1_QUOTA_SIMULATED_LEVEL or
 *    D1_QUOTA_SIMULATED_READ_PERCENT / D1_QUOTA_SIMULATED_WRITE_PERCENT).
 *    Env bindings are set by the operator, never by an HTTP client.
 * 3. In-process test injection via setSimulatedQuotaLevel(), callable only by
 *    server code that imports this module (unit-test harness).
 *
 * When no trusted telemetry exists the status is UNKNOWN (never a fabricated
 * NORMAL backed by isolate guesses). UNKNOWN does not block any priority:
 * without real evidence the guard must not shed essential order traffic.
 * Real provider D1 errors are surfaced by callers as 429/507, not hidden.
 *
 * Degradation tiers (percent of the daily account limit, reset 00:00 UTC):
 * - 60% WARNING, 80% THROTTLE (non-critical deferred),
 * - 90% SHED (only essential), 100% EXCEEDED (explicit HTTP 507 + Retry-After).
 *
 * ZERO D1 WRITES: this module performs no database access at all.
 */

export const D1_LIMITS = {
  DAILY_READ_LIMIT: 5_000_000,
  DAILY_WRITE_LIMIT: 100_000,
  WARN_PERCENT: 60,
  THROTTLE_PERCENT: 80,
  SHED_PERCENT: 90,
  EXCEEDED_PERCENT: 100
}

export const ACCOUNT_METRICS_STATUS = 'BLOCKED_ACCOUNT_METRICS'
export const ACCOUNT_METRICS_VERIFIED = 'VERIFIED_IG_SNAPSHOT'
export const IG_SNAPSHOT_MAX_AGE_MS = 30 * 60 * 1000

// In-process state holds ONLY operator/test-injected simulation and the
// test-only UTC day override. It never accumulates query-cost estimates.
let trustedState = {
  simulatedReadPercent: null,
  simulatedWritePercent: null,
  testUtcDayOverride: ''
}

export function resetQuotaStateForTest(utcDay = '') {
  trustedState = {
    simulatedReadPercent: null,
    simulatedWritePercent: null,
    testUtcDayOverride: utcDay || ''
  }
  signedContractState = null
}

export function setSimulatedQuotaLevel(readPercent, writePercent = 0) {
  const clamp = (value) => {
    const n = Number(value)
    if (!Number.isFinite(n)) return null
    return Math.max(0, Math.min(100, n))
  }
  trustedState.simulatedReadPercent = clamp(readPercent)
  trustedState.simulatedWritePercent = clamp(writePercent)
}

export function getCurrentUtcDay() {
  if (trustedState.testUtcDayOverride) return trustedState.testUtcDayOverride
  return new Date().toISOString().slice(0, 10)
}

function getRealUtcDay() {
  return new Date().toISOString().slice(0, 10)
}

export function getSecondsUntilUtcMidnight() {
  const now = new Date()
  const nextMidnight = new Date(Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() + 1,
    0, 0, 0, 0
  ))
  return Math.max(1, Math.round((nextMidnight.getTime() - now.getTime()) / 1000))
}

/**
 * Classify request priority for D1 Quota Shedding
 * - 'essential': live order ingestion, webhooks, shipping labels, auth
 * - 'standard': normal OMS UI requests (order list, badges, filters, shops)
 * - 'non_critical': background syncs, analytics rebuild, reports
 */
export function getRequestPriority(pathname = '', method = 'GET', headers = null) {
  void headers
  const path = String(pathname || '').toLowerCase()
  const m = String(method || 'GET').toUpperCase()

  if (
    path.startsWith('/api/marketplace/webhook') ||
    path.includes('/webhook') ||
    path.startsWith('/api/label') ||
    path.startsWith('/api/labels') ||
    path === '/api/import-orders-v2' ||
    path === '/api/orders/import-v2' ||
    path === '/api/orders/sync' ||
    path === '/api/orders/status' ||
    path.startsWith('/api/admin') ||
    path.startsWith('/api/auth/')
  ) {
    return 'essential'
  }

  if (
    (path === '/api/jobs' && m === 'POST') ||
    path.startsWith('/api/reports') ||
    path.startsWith('/api/order-analytics') ||
    path.startsWith('/api/ads') ||
    path.startsWith('/api/video') ||
    path.startsWith('/api/reviews') ||
    path.startsWith('/api/top-picks') ||
    path.startsWith('/api/purchase')
  ) {
    return 'non_critical'
  }

  return 'standard'
}

/**
 * Classify job queue task priority
 */
export function getJobPriority(taskType = '') {
  const task = String(taskType || '').toLowerCase().trim()
  if (
    task === 'print_label' ||
    task === 'retry_label' ||
    task === 'refresh_label' ||
    task === 'refresh_status' ||
    task === 'refresh_tracking'
  ) {
    return 'essential'
  }

  if (
    task === 'pull_orders' ||
    task === 'push_inventory' ||
    task === 'don_hang'
  ) {
    return 'standard'
  }

  // sync_finance, promotion_prices, shopee_seller_detail, tiktok_seller_detail_finance, etc.
  return 'non_critical'
}

// Option B (user-approved 2026-10-24): when quota telemetry is UNKNOWN,
// background planes defer NONESSENTIAL work only. Orders, labels and
// finance always run; the request plane (canExecute) is unchanged, so
// nothing user-facing is ever shed on a guess. Bounded retry is natural:
// deferred cron groups run at their next scheduled tick once telemetry
// resolves, and a deferred job creation answers with the standard
// throttled response so the caller can retry later.
// Graduated throttle (2026-10-26, cron plane only): the same cron
// deferral also applies at THROTTLE (>=80%) and SHED (>=90%) on measured
// quota. Job-task deferral (shouldDeferJobTask) is unchanged.
// Video upload added 2026-10-27: scheduled Shopee video uploads are
// persisted as 'queued' rows; skipping a tick leaves the row queued
// with attempts unchanged (claim is an atomic status='queued' transition
// in upload-queue-core.js), so deferral delays, never loses or duplicates
// a job. Promotion deep cache is mapped to the existing 'discounts'
// group (voucher/bundle/add-on/flash/free-shipping/flexicombo cache).
export const NONESSENTIAL_CRON_GROUPS = ['ads_automation', 'ads_snapshot', 'review_coverage', 'top_picks', 'discounts', 'analytics_rebuild', 'video_upload']

export function resolveCronDeferral(quotaStatus) {
  if (quotaStatus?.level === 'EXCEEDED') return { skipAll: true, deferred: [] }
  if (quotaStatus?.level === 'UNKNOWN' || quotaStatus?.level === 'THROTTLE' || quotaStatus?.level === 'SHED') return { skipAll: false, deferred: [...NONESSENTIAL_CRON_GROUPS] }
  return { skipAll: false, deferred: [] }
}

// Background job types whose delay costs nothing operationally. Finance
// enrichment (sync_finance, sync_detail, seller-detail finance), orders
// and labels are deliberately NOT deferrable.
const DEFERRABLE_JOB_TASKS = new Set(['promotion_prices'])

export function isDeferrableJobTask(taskType = '') {
  return DEFERRABLE_JOB_TASKS.has(String(taskType || '').toLowerCase().trim())
}

export function shouldDeferJobTask(quotaStatus, taskType = '') {
  return quotaStatus?.level === 'UNKNOWN' && isDeferrableJobTask(taskType)
}

function toNonNegativeInt(value) {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 0 ? value : null
  }
  if (typeof value === 'string' && /^(0|[1-9]\d*)$/.test(value.trim())) {
    const n = Number(value.trim())
    return Number.isSafeInteger(n) ? n : null
  }
  return null
}

function toPositiveInt(value) {
  const n = toNonNegativeInt(value)
  return n !== null && n > 0 ? n : null
}

function levelFromPercent(maxPercent) {
  if (maxPercent === null || maxPercent === undefined) return 'UNKNOWN'
  if (maxPercent >= D1_LIMITS.EXCEEDED_PERCENT) return 'EXCEEDED'
  if (maxPercent >= D1_LIMITS.SHED_PERCENT) return 'SHED'
  if (maxPercent >= D1_LIMITS.THROTTLE_PERCENT) return 'THROTTLE'
  if (maxPercent >= D1_LIMITS.WARN_PERCENT) return 'WARNING'
  return 'NORMAL'
}

function parseLevelToken(token) {
  const upper = String(token || '').toUpperCase().trim()
  if (upper === 'EXCEEDED') return 100
  if (upper === 'SHED') return 90
  if (upper === 'THROTTLE') return 80
  if (upper === 'WARNING') return 60
  if (upper === 'NORMAL') return 20
  const n = Number(upper)
  if (upper !== '' && Number.isFinite(n)) return Math.max(0, Math.min(100, n))
  return null
}

/**
 * Validate an InfraGuard snapshot delivered via server-side env bindings.
 * Supports the live InfraGuard snapshot shape (status/checkedAt/reportDateUTC/
 * totals/quotas) and the consumer contract shape (schema_version/observed_at/
 * dayUTC/rowsRead/rowsWritten/limits). Returns { snapshot } or { error }.
 * Only validated scalar fields are copied out; the raw payload is never
 * echoed into responses or headers.
 */
export function parseInfraGuardSnapshot(env = {}) {
  const raw = env?.D1_QUOTA_IG_SNAPSHOT_JSON ?? env?.D1_QUOTA_IG_SNAPSHOT ?? null
  if (raw === null || raw === undefined || raw === '') return { error: 'MISSING' }

  let snap = raw
  if (typeof raw === 'string') {
    try { snap = JSON.parse(raw) } catch { return { error: 'MALFORMED' } }
  }
  if (!snap || typeof snap !== 'object' || Array.isArray(snap)) return { error: 'MALFORMED' }

  // Anti-spoofing, mirroring the InfraGuard consumer contract: a payload that
  // carries credential-like fields is not a quota contract and is rejected.
  for (const key of Object.keys(snap)) {
    if (/token|secret|authorization|cookie|password|api[-_]?key/i.test(key)) {
      return { error: 'FORBIDDEN_FIELD' }
    }
  }
  // A contract that itself reports unavailable metrics is not evidence.
  if (snap.error_reason || snap.metricsKind === 'unavailable' || snap.status === 'UNKNOWN') {
    return { error: 'UNAVAILABLE' }
  }

  const accountId = String(snap.accountId ?? snap.account_id ?? '').trim().toLowerCase()
  if (!/^[a-f0-9]{32}$/.test(accountId)) return { error: 'ACCOUNT_UNVERIFIED' }

  const expected = String(env?.D1_QUOTA_ACCOUNT_ID ?? env?.CLOUDFLARE_ACCOUNT_ID ?? '').trim().toLowerCase()
  if (expected && accountId !== expected) return { error: 'WRONG_ACCOUNT', accountId }

  const observedRaw = snap.observedAt ?? snap.observed_at ?? snap.checkedAt ?? snap.checked_at ?? null
  const observedMs = observedRaw ? Date.parse(observedRaw) : NaN
  if (!Number.isFinite(observedMs)) return { error: 'NO_OBSERVED_AT', accountId }

  const ttlRaw = Number(env?.D1_QUOTA_SNAPSHOT_TTL_MS)
  const ttlMs = Number.isFinite(ttlRaw) && ttlRaw > 0 ? ttlRaw : IG_SNAPSHOT_MAX_AGE_MS
  const ageMs = Date.now() - observedMs
  if (ageMs < -60_000 || ageMs > ttlMs) {
    return { error: 'STALE', accountId, observedAt: String(observedRaw), ageMs }
  }

  const day = String(snap.reportDateUTC ?? snap.dayUTC ?? snap.day ?? '').slice(0, 10) ||
    new Date(observedMs).toISOString().slice(0, 10)
  if (day !== getRealUtcDay()) {
    return { error: 'DAY_MISMATCH', accountId, observedAt: String(observedRaw) }
  }

  const totals = (snap.totals && typeof snap.totals === 'object') ? snap.totals : snap
  const rowsRead = toNonNegativeInt(totals.rowsRead ?? snap.rowsRead)
  const rowsWritten = toNonNegativeInt(totals.rowsWritten ?? snap.rowsWritten)
  if (rowsRead === null || rowsWritten === null) return { error: 'MALFORMED', accountId }

  const limitSource = (snap.quotas && typeof snap.quotas === 'object') ? snap.quotas
    : (snap.limits && typeof snap.limits === 'object') ? snap.limits : {}
  const readLimit = toPositiveInt(limitSource.rowsRead) ?? D1_LIMITS.DAILY_READ_LIMIT
  const writeLimit = toPositiveInt(limitSource.rowsWritten) ?? D1_LIMITS.DAILY_WRITE_LIMIT

  const readPercent = Math.round((rowsRead / readLimit) * 1000) / 10
  const writePercent = Math.round((rowsWritten / writeLimit) * 1000) / 10

  return {
    snapshot: {
      schemaVersion: snap.schema_version ?? snap.schemaVersion ?? null,
      accountId,
      plan: snap.plan ?? null,
      source: typeof snap.source === 'string' ? snap.source : 'INFRA_GUARD',
      day,
      observedAt: String(observedRaw),
      rowsRead,
      rowsWritten,
      readLimit,
      writeLimit,
      readPercent,
      writePercent,
      coverageComplete: snap.coverage?.complete ?? null
    }
  }
}


// --- InfraGuard signed contract verification (CP116 channel) -----------------
export const IG_SIGNED_CONTRACT_OBJECT_KEY = 'd1-quota/shophuyvan-analytics/latest.json'
export const IG_SIGNED_CONTRACT_KEY_ID = 'shv-d1-quota-2026-10'
export const ACCOUNT_METRICS_SIGNED = 'VERIFIED_IG_SIGNED_CONTRACT'
const SIGNED_CONTRACT_REFRESH_MS = 60 * 1000
const IG_STATUS_THRESHOLDS = { warning: 80, throttle: 90, critical: 95, exhausted: 100 }

let signedContractState = null // { bindingRef, fetchedAtMs, snapshot?, error? }

function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']'
  return '{' + Object.keys(value).sort().map((k) => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}'
}

function canonicalizeSignedContract(contract) {
  const { signature, ...unsigned } = contract
  return stableStringify(unsigned)
}

function timingSafeEqualString(a, b) {
  const sa = String(a)
  const sb = String(b)
  if (sa.length !== sb.length) return false
  let diff = 0
  for (let i = 0; i < sa.length; i++) diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i)
  return diff === 0
}

async function hmacSha256Hex(keyText, text) {
  const keyBytes = new TextEncoder().encode(String(keyText))
  if (keyBytes.length < 16) return null
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(text))
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

function percentUsed2dp(value, limit) {
  const v = BigInt(value)
  const l = BigInt(limit)
  const basis = (v * 10000n + l / 2n) / l
  return (basis / 100n).toString() + '.' + (basis % 100n).toString().padStart(2, '0')
}

function classifyIgStatus(percentMax) {
  const p = Number(percentMax)
  if (!Number.isFinite(p)) return 'UNKNOWN'
  if (p >= IG_STATUS_THRESHOLDS.exhausted) return 'EXHAUSTED'
  if (p >= IG_STATUS_THRESHOLDS.critical) return 'CRITICAL'
  if (p >= IG_STATUS_THRESHOLDS.throttle) return 'THROTTLE'
  if (p >= IG_STATUS_THRESHOLDS.warning) return 'WARNING'
  return 'NORMAL'
}

function hasForbiddenKeyDeep(value, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 6) return false
  for (const key of Object.keys(value)) {
    if (/token|secret|authorization|cookie|password|api[-_]?key/i.test(key)) return true
    if (hasForbiddenKeyDeep(value[key], depth + 1)) return true
  }
  return false
}

/**
 * Verify an InfraGuard signed quota contract (schema_version 1) exactly per
 * the CP116 consumer spec: HMAC-SHA256 over the canonical serialization
 * (recursively sorted keys, signature block removed), keyId pinned,
 * percentages and status re-derived from rows/limits and required to match
 * the payload, freshness inside TTL, UTC day match. Returns { snapshot }
 * normalized like parseInfraGuardSnapshot, or { error }.
 */
export async function verifySignedContract(contract, env = {}) {
  if (!contract || typeof contract !== 'object' || Array.isArray(contract)) return { error: 'MALFORMED' }
  if (contract.schema_version !== 1 || contract.kind !== 'infraguard-d1-quota-status') return { error: 'MALFORMED' }
  if (contract.projectId !== 'shophuyvan-analytics') return { error: 'WRONG_PROJECT' }
  if (hasForbiddenKeyDeep(contract)) return { error: 'FORBIDDEN_FIELD' }
  if (contract.error_reason || contract.metricsKind !== 'account-wide-observed' || contract.status === 'UNKNOWN') {
    return { error: 'UNAVAILABLE' }
  }

  const accountId = String(contract.accountId ?? '').trim().toLowerCase()
  if (!/^[a-f0-9]{32}$/.test(accountId)) return { error: 'ACCOUNT_UNVERIFIED' }
  const expected = String(env?.D1_QUOTA_ACCOUNT_ID ?? env?.CLOUDFLARE_ACCOUNT_ID ?? '').trim().toLowerCase()
  if (expected && accountId !== expected) return { error: 'WRONG_ACCOUNT', accountId }

  const sig = contract.signature
  if (!sig || typeof sig !== 'object') return { error: 'SIGNATURE_MISSING', accountId }
  if (sig.alg !== 'HMAC-SHA256') return { error: 'SIGNATURE_ALG', accountId }
  const expectedKeyId = String(env?.D1_QUOTA_HMAC_KEY_ID || IG_SIGNED_CONTRACT_KEY_ID)
  if (sig.keyId !== expectedKeyId) return { error: 'SIGNATURE_KEY_ID', accountId }
  if (typeof sig.value !== 'string' || !/^[a-f0-9]{64}$/.test(sig.value)) return { error: 'SIGNATURE_INVALID', accountId }
  const keyText = env?.D1_QUOTA_HMAC_KEY
  if (typeof keyText !== 'string' || new TextEncoder().encode(keyText).length < 16) {
    return { error: 'SIGNING_KEY_MISSING', accountId }
  }
  const expectedSig = await hmacSha256Hex(keyText, canonicalizeSignedContract(contract))
  if (!expectedSig || !timingSafeEqualString(expectedSig, sig.value)) {
    return { error: 'SIGNATURE_INVALID', accountId }
  }

  const rowsRead = toNonNegativeInt(contract.rowsRead)
  const rowsWritten = toNonNegativeInt(contract.rowsWritten)
  const readLimit = toPositiveInt(contract.limits?.rowsRead)
  const writeLimit = toPositiveInt(contract.limits?.rowsWritten)
  if (rowsRead === null || rowsWritten === null || readLimit === null || writeLimit === null) {
    return { error: 'MALFORMED', accountId }
  }
  const readPct = percentUsed2dp(rowsRead, readLimit)
  const writePct = percentUsed2dp(rowsWritten, writeLimit)
  const maxPct = Number(readPct) >= Number(writePct) ? readPct : writePct
  if (String(contract.percentages?.rowsRead) !== readPct ||
      String(contract.percentages?.rowsWritten) !== writePct ||
      String(contract.percentages?.max) !== maxPct) {
    return { error: 'PERCENT_MISMATCH', accountId }
  }
  if (classifyIgStatus(maxPct) !== contract.status) return { error: 'STATUS_MISMATCH', accountId }

  const observedRaw = contract.observed_at ?? contract.checked_at ?? null
  const observedMs = observedRaw ? Date.parse(observedRaw) : NaN
  if (!Number.isFinite(observedMs)) return { error: 'NO_OBSERVED_AT', accountId }
  const ttlSecRaw = Number(contract.freshness?.ttlSeconds)
  const ttlMs = (Number.isFinite(ttlSecRaw) && ttlSecRaw > 0 ? ttlSecRaw : 1800) * 1000
  const ageMs = Date.now() - observedMs
  if (ageMs < -60_000 || ageMs > ttlMs || contract.freshness?.isFresh === false) {
    return { error: 'STALE', accountId, observedAt: String(observedRaw), ageMs }
  }
  const day = String(contract.dayUTC ?? '').slice(0, 10)
  if (day !== getRealUtcDay()) return { error: 'DAY_MISMATCH', accountId, observedAt: String(observedRaw) }

  return {
    snapshot: {
      schemaVersion: 1,
      accountId,
      plan: contract.plan ?? null,
      source: 'INFRA_GUARD_SIGNED_CONTRACT',
      day,
      observedAt: String(observedRaw),
      rowsRead,
      rowsWritten,
      readLimit,
      writeLimit,
      readPercent: Number(readPct),
      writePercent: Number(writePct),
      coverageComplete: contract.coverage?.complete ?? null
    }
  }
}

function quotaContractBinding(env) {
  if (env && env.D1_QUOTA_CONTRACT_R2 && typeof env.D1_QUOTA_CONTRACT_R2.get === 'function') {
    return env.D1_QUOTA_CONTRACT_R2
  }
  // The production config already binds the evidence bucket as EVIDENCE_R2;
  // accept it so the channel works without waiting for a config redeploy.
  if (env && env.EVIDENCE_R2 && typeof env.EVIDENCE_R2.get === 'function') return env.EVIDENCE_R2
  return null
}

function signedContractConfigured(env) {
  return Boolean(quotaContractBinding(env) &&
    typeof env?.D1_QUOTA_HMAC_KEY === 'string' && env.D1_QUOTA_HMAC_KEY)
}

/**
 * Async resolver used by request/job/cron entry points. When the signed
 * contract channel is configured it fetches (at most once per minute per
 * isolate) and verifies the R2 object, then defers to getQuotaStatus().
 * Without the channel it is exactly getQuotaStatus().
 */
export async function resolveQuotaStatus(env = {}) {
  if (signedContractConfigured(env)) {
    const binding = quotaContractBinding(env)
    const fresh = signedContractState && signedContractState.bindingRef === binding &&
      (Date.now() - signedContractState.fetchedAtMs) < SIGNED_CONTRACT_REFRESH_MS
    if (!fresh) {
      let next = { bindingRef: binding, fetchedAtMs: Date.now(), error: 'UNAVAILABLE' }
      try {
        const objectKey = String(env.D1_QUOTA_CONTRACT_KEY || IG_SIGNED_CONTRACT_OBJECT_KEY)
        const obj = await binding.get(objectKey)
        if (!obj) {
          next = { bindingRef: binding, fetchedAtMs: Date.now(), error: 'MISSING_OBJECT' }
        } else {
          const contract = await obj.json()
          const verified = await verifySignedContract(contract, env)
          next = { bindingRef: binding, fetchedAtMs: Date.now(), ...verified }
        }
      } catch {
        next = { bindingRef: binding, fetchedAtMs: Date.now(), error: 'FETCH_FAILED' }
      }
      signedContractState = next
    }
  }
  return getQuotaStatus(env)
}

function buildStatus(fields) {
  const level = fields.level ?? levelFromPercent(fields.maxPercent ?? null)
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
    // Option B observability: true exactly when background planes defer
    // nonessential work because telemetry is UNKNOWN.
    deferNonessential: level === 'UNKNOWN',
    canExecute: (priority = 'essential') => {
      // No trusted telemetry: never shed traffic on a guess.
      if (level === 'UNKNOWN') return true
      if (level === 'EXCEEDED') return false
      if (level === 'SHED' && priority !== 'essential') return false
      if (level === 'THROTTLE' && priority === 'non_critical') return false
      return true
    }
  }
}

/**
 * Resolve the current account quota status from trusted sources only.
 * The `request` argument is accepted for call-site compatibility with older
 * wiring and is deliberately never read: quota state must not be influenced
 * by anything an HTTP client sends.
 */
export function getQuotaStatus(env = {}, request = null) {
  void request

  // 0. InfraGuard signed contract (CP116 R2 channel) when configured:
  // authoritative and fail-closed, no fallthrough to weaker sources.
  if (signedContractConfigured(env)) {
    if (signedContractState?.snapshot) {
      const s = signedContractState.snapshot
      const maxPercent = Math.max(s.readPercent, s.writePercent)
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
        plan: s.plan
      })
    }
    const err = signedContractState?.error || 'NOT_RESOLVED'
    const stale = err === 'STALE' || err === 'DAY_MISMATCH'
    return buildStatus({
      level: 'UNKNOWN',
      provenance: 'INFRA_GUARD_SIGNED_CONTRACT_INVALID',
      telemetryStatus: stale ? 'STALE' : 'UNVERIFIED',
      accountMetricsStatus: stale ? 'STALE' : ACCOUNT_METRICS_STATUS,
      accountId: signedContractState?.accountId ?? null,
      observedAt: signedContractState?.observedAt ?? null,
      snapshotError: err
    })
  }

  // 1. InfraGuard snapshot (account-wide authority), when delivered.
  const ig = parseInfraGuardSnapshot(env || {})
  if (ig.snapshot) {
    const s = ig.snapshot
    const maxPercent = Math.max(s.readPercent, s.writePercent)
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
      plan: s.plan
    })
  }
  if (ig.error && ig.error !== 'MISSING') {
    const stale = ig.error === 'STALE' || ig.error === 'DAY_MISMATCH'
    return buildStatus({
      level: 'UNKNOWN',
      provenance: 'INFRA_GUARD_SNAPSHOT_INVALID',
      telemetryStatus: stale ? 'STALE' : 'UNVERIFIED',
      accountMetricsStatus: stale ? 'STALE' : ACCOUNT_METRICS_STATUS,
      accountId: ig.accountId ?? null,
      observedAt: ig.observedAt ?? null,
      snapshotError: ig.error
    })
  }

  // 2. Operator/test env simulation (server-controlled bindings only).
  if (env && (env.D1_QUOTA_SIMULATED_LEVEL || env.D1_QUOTA_SIMULATED_READ_PERCENT || env.D1_QUOTA_SIMULATED_WRITE_PERCENT)) {
    let readPercent = parseLevelToken(env.D1_QUOTA_SIMULATED_LEVEL)
    let writePercent = null
    if (env.D1_QUOTA_SIMULATED_READ_PERCENT !== undefined) {
      const n = Number(env.D1_QUOTA_SIMULATED_READ_PERCENT)
      if (Number.isFinite(n)) readPercent = Math.max(0, Math.min(100, n))
    }
    if (env.D1_QUOTA_SIMULATED_WRITE_PERCENT !== undefined) {
      const n = Number(env.D1_QUOTA_SIMULATED_WRITE_PERCENT)
      if (Number.isFinite(n)) writePercent = Math.max(0, Math.min(100, n))
    }
    if (readPercent !== null || writePercent !== null) {
      readPercent = readPercent ?? 0
      writePercent = writePercent ?? 0
      return buildStatus({
        readPercent,
        writePercent,
        maxPercent: Math.max(readPercent, writePercent),
        provenance: 'ENV_SIMULATED',
        telemetryStatus: 'SIMULATED',
        accountMetricsStatus: ACCOUNT_METRICS_STATUS
      })
    }
  }

  // 3. In-process test injection (server code / unit harness only).
  if (trustedState.simulatedReadPercent !== null || trustedState.simulatedWritePercent !== null) {
    const readPercent = trustedState.simulatedReadPercent ?? 0
    const writePercent = trustedState.simulatedWritePercent ?? 0
    return buildStatus({
      readPercent,
      writePercent,
      maxPercent: Math.max(readPercent, writePercent),
      provenance: 'IN_MEMORY_SIMULATED',
      telemetryStatus: 'SIMULATED',
      accountMetricsStatus: ACCOUNT_METRICS_STATUS
    })
  }

  // 4. No trusted telemetry: report UNKNOWN honestly, block nothing.
  return buildStatus({
    level: 'UNKNOWN',
    provenance: 'UNKNOWN',
    telemetryStatus: 'UNKNOWN',
    accountMetricsStatus: ACCOUNT_METRICS_STATUS
  })
}

export function createQuotaExceededResponse(cors = {}, reason = 'D1 daily quota limit reached', quotaStatus = null) {
  const secondsUntilReset = quotaStatus?.secondsUntilReset ?? getSecondsUntilUtcMidnight()
  const resetIso = new Date(Date.now() + secondsUntilReset * 1000).toISOString()
  const provenance = quotaStatus?.provenance || 'UNKNOWN'

  return new Response(JSON.stringify({
    ok: false,
    error: 'D1_QUOTA_EXCEEDED',
    status: 507,
    message: `${reason}. Non-essential requests suspended until 00:00 UTC.`,
    quota: {
      limit_read: D1_LIMITS.DAILY_READ_LIMIT,
      limit_write: D1_LIMITS.DAILY_WRITE_LIMIT,
      reset_at_utc: resetIso,
      seconds_until_reset: secondsUntilReset,
      provenance,
      telemetry_status: quotaStatus?.telemetryStatus || 'UNKNOWN',
      account_metrics_status: quotaStatus?.accountMetricsStatus || ACCOUNT_METRICS_STATUS
    }
  }), {
    status: 507,
    headers: {
      ...cors,
      'Content-Type': 'application/json',
      'Retry-After': String(secondsUntilReset),
      'X-D1-Quota-Status': 'EXCEEDED',
      'X-D1-Quota-Level': 'EXCEEDED',
      'X-D1-Quota-Reset-UTC': resetIso,
      'X-D1-Quota-Provenance': provenance
    }
  })
}

export function createQuotaThrottledResponse(cors = {}, target = 'background_task', options = {}) {
  const level = options.level || 'THROTTLE'
  const isShed = level === 'SHED'
  const status = 429
  const message = options.message || (isShed
    ? `D1 quota in shedding mode (>90%). Non-essential task '${target}' suspended to protect core OMS traffic.`
    : `D1 quota at degraded threshold (>80%). Task '${target}' deferred to protect core OMS traffic.`)
  const provenance = options.quotaStatus?.provenance || 'UNKNOWN'

  return new Response(JSON.stringify({
    ok: false,
    error: isShed ? 'D1_QUOTA_SHED' : 'D1_QUOTA_THROTTLED',
    status,
    level,
    message,
    retry_after_seconds: 300,
    provenance,
    telemetry_status: options.quotaStatus?.telemetryStatus || 'UNKNOWN',
    account_metrics_status: options.quotaStatus?.accountMetricsStatus || ACCOUNT_METRICS_STATUS
  }), {
    status,
    headers: {
      ...cors,
      'Content-Type': 'application/json',
      'Retry-After': '300',
      'X-D1-Quota-Status': isShed ? 'SHED' : 'THROTTLED',
      'X-D1-Quota-Level': level,
      'X-D1-Quota-Provenance': provenance
    }
  })
}

export function applyQuotaHeaders(response, quotaStatus) {
  if (!response || !quotaStatus || !response.headers) return response
  try {
    response.headers.set('X-D1-Quota-Level', quotaStatus.level)
    response.headers.set('X-D1-Quota-Provenance', quotaStatus.provenance)
    response.headers.set('X-D1-Quota-Metrics-Status', quotaStatus.accountMetricsStatus)
    if (quotaStatus.readPercent !== null && quotaStatus.readPercent !== undefined) {
      response.headers.set('X-D1-Quota-Read-Percent', String(quotaStatus.readPercent))
    }
    if (quotaStatus.writePercent !== null && quotaStatus.writePercent !== undefined) {
      response.headers.set('X-D1-Quota-Write-Percent', String(quotaStatus.writePercent))
    }
    if (quotaStatus.level === 'WARNING') {
      response.headers.set('X-D1-Quota-Warning', 'WARNING_60_PERCENT_REACHED')
    }
  } catch {
    // Response may be immutable in some Worker runtime mocks
  }
  return response
}
