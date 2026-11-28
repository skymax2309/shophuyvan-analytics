import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import {
  D1_LIMITS,
  IG_SIGNED_CONTRACT_KEY_ID,
  IG_SIGNED_CONTRACT_OBJECT_KEY,
  getQuotaStatus,
  getRequestPriority,
  isQuotaExemptPath,
  parseInfraGuardSnapshot,
  verifySignedContract,
  resolveQuotaStatus,
  resolveCronDeferral,
  resetQuotaStateForTest,
  setSimulatedQuotaLevel,
  setTestNowMsForTest,
  createQuotaExceededResponse,
  createQuotaThrottledResponse,
  getSecondsUntilUtcMidnight
} from '../services/app/src/core/d1-quota-guard.ts'

console.log('=== RUNNING D1 QUOTA GUARD & SHEDDING TEST SUITE ===')

// Test 1: No trusted telemetry -> honest UNKNOWN (never a fabricated NORMAL
// backed by per-isolate estimates). UNKNOWN must not block any priority:
// without real evidence the guard may not shed essential order traffic.
resetQuotaStateForTest()
let status = getQuotaStatus()
assert.equal(status.level, 'UNKNOWN')
assert.equal(status.readPercent, null)
assert.equal(status.writePercent, null)
assert.equal(status.provenance, 'UNKNOWN')
assert.equal(status.accountMetricsStatus, 'BLOCKED_ACCOUNT_METRICS')
assert.equal(status.canExecute('essential'), true)
assert.equal(status.canExecute('standard'), true)
assert.equal(status.canExecute('non_critical'), true)
console.log('Test 1 (No telemetry -> UNKNOWN, fail-safe allows all priorities): PASS')

// Test 2: Warning level (65%)
setSimulatedQuotaLevel(65, 10)
status = getQuotaStatus()
assert.equal(status.level, 'WARNING')
assert.equal(status.canExecute('essential'), true)
assert.equal(status.canExecute('standard'), true)
assert.equal(status.canExecute('non_critical'), true)
console.log('Test 2 (65% WARNING allows all priorities): PASS')

// Test 3: Throttle level (82%)
setSimulatedQuotaLevel(82, 30)
status = getQuotaStatus()
assert.equal(status.level, 'THROTTLE')
assert.equal(status.canExecute('essential'), true)
assert.equal(status.canExecute('standard'), true)
assert.equal(status.canExecute('non_critical'), false) // non_critical blocked!
console.log('Test 3 (82% THROTTLE blocks non_critical jobs): PASS')

// Test 4: Shed level (92%)
setSimulatedQuotaLevel(92, 50)
status = getQuotaStatus()
assert.equal(status.level, 'SHED')
assert.equal(status.canExecute('essential'), true) // essential still allowed!
assert.equal(status.canExecute('standard'), false)  // standard blocked!
assert.equal(status.canExecute('non_critical'), false)
console.log('Test 4 (92% SHED preserves essential live orders only): PASS')

// Test 5: Exceeded level (100%)
setSimulatedQuotaLevel(100, 100)
status = getQuotaStatus()
assert.equal(status.level, 'EXCEEDED')
assert.equal(status.canExecute('essential'), false) // all blocked
assert.equal(status.canExecute('standard'), false)
assert.equal(status.canExecute('non_critical'), false)
console.log('Test 5 (100% EXCEEDED blocks all writes/reads): PASS')

// Test 6: HTTP 507 Response on Exceeded
const resp507 = createQuotaExceededResponse({ 'Access-Control-Allow-Origin': '*' }, 'D1 read cap reached')
assert.equal(resp507.status, 507)
assert.ok(resp507.headers.get('Retry-After') !== null)
assert.equal(resp507.headers.get('X-D1-Quota-Status'), 'EXCEEDED')
const body507 = await resp507.json()
assert.equal(body507.error, 'D1_QUOTA_EXCEEDED')
assert.ok(body507.quota.seconds_until_reset > 0)
console.log('Test 6 (Explicit HTTP 507 with Retry-After header): PASS')

// Test 7: HTTP 429 Response on Throttled
const resp429 = createQuotaThrottledResponse({}, 'heavy_backfill_job')
assert.equal(resp429.status, 429)
assert.equal(resp429.headers.get('Retry-After'), '300')
const body429 = await resp429.json()
assert.equal(body429.error, 'D1_QUOTA_THROTTLED')
console.log('Test 7 (Explicit HTTP 429 for throttled job): PASS')

// Test 8: UTC day rollover for trusted InfraGuard snapshots.
// A snapshot whose UTC day is not today is stale evidence -> UNKNOWN.
// A fresh snapshot for today drives the level from real account rows.
const today = new Date().toISOString().slice(0, 10)
const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)
const snapBase = {
  status: 'LIVE_PARTIAL_DAY',
  accountId: 'efe50fab1dd644088d681fb14a4838ae',
  totals: { rowsRead: '2500000', rowsWritten: '10000' },
  quotas: { rowsRead: '5000000', rowsWritten: '100000' },
  coverage: { complete: false, analyticsDataLagPossible: true, atLimit: false }
}
resetQuotaStateForTest()
status = getQuotaStatus({ D1_QUOTA_IG_SNAPSHOT_JSON: JSON.stringify({ ...snapBase, checkedAt: new Date().toISOString(), reportDateUTC: yesterday }) })
assert.equal(status.level, 'UNKNOWN')
assert.equal(status.snapshotError, 'DAY_MISMATCH')
status = getQuotaStatus({ D1_QUOTA_IG_SNAPSHOT_JSON: JSON.stringify({ ...snapBase, checkedAt: new Date().toISOString(), reportDateUTC: today }) })
assert.equal(status.level, 'NORMAL')
assert.equal(status.readPercent, 50)
assert.equal(status.writePercent, 10)
assert.equal(status.provenance, 'INFRA_GUARD_SNAPSHOT')
assert.equal(status.accountMetricsStatus, 'VERIFIED_IG_SNAPSHOT')
console.log('Test 8 (UTC rollover: stale-day snapshot -> UNKNOWN; fresh snapshot -> real level): PASS')

// 9. OmiHub route exemptions
assert.equal(isQuotaExemptPath('/', 'GET'), true)
assert.equal(isQuotaExemptPath('/health', 'GET'), true)
assert.equal(isQuotaExemptPath('/favicon.ico', 'GET'), true)
assert.equal(isQuotaExemptPath('/api/v1/auth/login', 'POST'), true)
assert.equal(isQuotaExemptPath('/channels/shopee/callback', 'GET'), true)
assert.equal(isQuotaExemptPath('/api/v1/orders', 'OPTIONS'), true)
assert.equal(isQuotaExemptPath('/api/v1/orders', 'GET'), false)
assert.equal(isQuotaExemptPath('/api/v1/analytics/overview', 'GET'), false)
console.log('Test 9 (OmiHub route exemptions): PASS')

// 10. OmiHub route priorities
assert.equal(getRequestPriority('/api/v1/auth/login', 'POST'), 'essential')
assert.equal(getRequestPriority('/api/webhooks/shopee', 'POST'), 'essential')
assert.equal(getRequestPriority('/api/v1/orders/ord-123/label', 'POST'), 'essential')
assert.equal(getRequestPriority('/api/v1/analytics/overview', 'GET'), 'non_critical')
assert.equal(getRequestPriority('/api/v1/ops/reconcile-now', 'POST'), 'non_critical')
assert.equal(getRequestPriority('/api/v1/orders', 'GET'), 'standard')
console.log('Test 10 (OmiHub route priorities): PASS')

// 11. Cryptographic signed contract verification (valid, tampered, stale)
const stableSerialize = (val) => {
  if (val === null || typeof val !== 'object') return JSON.stringify(val)
  if (Array.isArray(val)) return '[' + val.map(stableSerialize).join(',') + ']'
  return '{' + Object.keys(val).sort().map((k) => JSON.stringify(k) + ':' + stableSerialize(val[k])).join(',') + '}'
}
const signContract = (unsigned, key) => ({
  ...unsigned,
  signature: {
    alg: 'HMAC-SHA256',
    keyId: IG_SIGNED_CONTRACT_KEY_ID,
    value: createHmac('sha256', key).update(stableSerialize(unsigned)).digest('hex'),
  },
})
const hmacKey = 'test-signing-key-32-bytes-minimum'
const accountId = '0123456789abcdef0123456789abcdef'
const baseUnsigned = {
  schema_version: 1,
  kind: 'infraguard-d1-quota-status',
  projectId: 'shophuyvan-analytics',
  accountId,
  plan: 'paid',
  metricsKind: 'account-wide-observed',
  dayUTC: today,
  observed_at: new Date().toISOString(),
  rowsRead: 100_000,
  rowsWritten: 500,
  limits: { rowsRead: 5_000_000, rowsWritten: 50_000 },
  percentages: { rowsRead: '2.00', rowsWritten: '1.00', max: '2.00' },
  status: 'NORMAL',
  freshness: { ttlSeconds: 1800, isFresh: true },
  coverage: { complete: true },
}
const validRes = await verifySignedContract(signContract(baseUnsigned, hmacKey), {
  D1_QUOTA_HMAC_KEY: hmacKey,
  D1_QUOTA_ACCOUNT_ID: accountId,
})
assert.ok(validRes.snapshot)
assert.equal(validRes.snapshot.readPercent, 2)
assert.equal(validRes.snapshot.writePercent, 1)

const tamperedContract = signContract(baseUnsigned, hmacKey)
tamperedContract.rowsRead = 999_999
const tamperedRes = await verifySignedContract(tamperedContract, {
  D1_QUOTA_HMAC_KEY: hmacKey,
  D1_QUOTA_ACCOUNT_ID: accountId,
})
assert.equal(tamperedRes.error, 'SIGNATURE_INVALID')

const staleUnsigned = {
  ...baseUnsigned,
  observed_at: new Date(Date.now() - 3600_000).toISOString(),
  freshness: { ttlSeconds: 60, isFresh: true },
}
const staleRes = await verifySignedContract(signContract(staleUnsigned, hmacKey), {
  D1_QUOTA_HMAC_KEY: hmacKey,
  D1_QUOTA_ACCOUNT_ID: accountId,
})
assert.equal(staleRes.error, 'STALE')
console.log('Test 11 (Signed contract HMAC-SHA256 valid/tampered/stale): PASS')

// 12. Negative CP116 signed contract rejection codes + deep snapshot forbidden key
{
  const wrongKeyId = signContract(baseUnsigned, hmacKey)
  wrongKeyId.signature.keyId = 'stale-key-id'
  assert.equal((await verifySignedContract(wrongKeyId, { D1_QUOTA_HMAC_KEY: hmacKey })).error, 'SIGNATURE_KEY_ID')

  assert.equal((await verifySignedContract({ ...baseUnsigned, projectId: 'other-project' }, { D1_QUOTA_HMAC_KEY: hmacKey })).error, 'WRONG_PROJECT')
  assert.equal((await verifySignedContract(signContract(baseUnsigned, hmacKey), { D1_QUOTA_HMAC_KEY: hmacKey, D1_QUOTA_ACCOUNT_ID: 'ffffffffffffffffffffffffffffffff' })).error, 'WRONG_ACCOUNT')
  assert.equal((await verifySignedContract({ ...baseUnsigned, meta: { nestedApiKey: 'x' } }, { D1_QUOTA_HMAC_KEY: hmacKey })).error, 'FORBIDDEN_FIELD')

  const badPercent = signContract({ ...baseUnsigned, percentages: { rowsRead: '99.00', rowsWritten: '1.00', max: '99.00' } }, hmacKey)
  assert.equal((await verifySignedContract(badPercent, { D1_QUOTA_HMAC_KEY: hmacKey, D1_QUOTA_ACCOUNT_ID: accountId })).error, 'PERCENT_MISMATCH')

  const badStatus = signContract({ ...baseUnsigned, status: 'CRITICAL' }, hmacKey)
  assert.equal((await verifySignedContract(badStatus, { D1_QUOTA_HMAC_KEY: hmacKey, D1_QUOTA_ACCOUNT_ID: accountId })).error, 'STATUS_MISMATCH')

  const badDay = signContract({ ...baseUnsigned, dayUTC: yesterday }, hmacKey)
  assert.equal((await verifySignedContract(badDay, { D1_QUOTA_HMAC_KEY: hmacKey, D1_QUOTA_ACCOUNT_ID: accountId })).error, 'DAY_MISMATCH')

  const deepSnap = { ...snapBase, checkedAt: new Date().toISOString(), reportDateUTC: today, debug: { secretToken: 'redacted' } }
  assert.equal(parseInfraGuardSnapshot({ D1_QUOTA_IG_SNAPSHOT_JSON: JSON.stringify(deepSnap) }).error, 'FORBIDDEN_FIELD')
}
console.log('Test 12 (Signed contract negative codes & deep snapshot FORBIDDEN_FIELD): PASS')

// 13. R2 MISSING_OBJECT and FETCH_FAILED fail closed to UNKNOWN without shedding
{
  resetQuotaStateForTest()
  try {
    const missingEnv = {
      D1_QUOTA_HMAC_KEY: hmacKey,
      EVIDENCE_BUCKET: { async get() { return null } },
    }
    const missingStatus = await resolveQuotaStatus(missingEnv)
    assert.equal(missingStatus.level, 'UNKNOWN')
    assert.equal(missingStatus.provenance, 'INFRA_GUARD_SIGNED_CONTRACT_INVALID')
    assert.equal(missingStatus.snapshotError, 'MISSING_OBJECT')
    assert.equal(missingStatus.canExecute('standard'), true)

    resetQuotaStateForTest()
    const failedEnv = {
      D1_QUOTA_HMAC_KEY: hmacKey,
      EVIDENCE_BUCKET: { async get() { throw new Error('R2 timeout') } },
    }
    const failedStatus = await resolveQuotaStatus(failedEnv)
    assert.equal(failedStatus.level, 'UNKNOWN')
    assert.equal(failedStatus.snapshotError, 'FETCH_FAILED')
    assert.equal(failedStatus.canExecute('standard'), true)
  } finally {
    resetQuotaStateForTest()
  }
}
console.log('Test 13 (R2 MISSING_OBJECT & FETCH_FAILED fail closed to UNKNOWN): PASS')

// 14. Cached signed-contract UTC midnight rollover and TTL expiry within 60s cache window
{
  resetQuotaStateForTest()
  try {
    const t0 = Date.UTC(2026, 10, 28, 23, 59, 50)
    const tAfterMidnight = Date.UTC(2026, 10, 29, 0, 0, 10) // +20s (<60s cache window)
    setTestNowMsForTest(t0)

    const cDay1 = signContract({
      ...baseUnsigned,
      dayUTC: '2026-11-28',
      observed_at: new Date(t0).toISOString(),
      rowsRead: 4_600_000,
      rowsWritten: 500,
      limits: { rowsRead: 5_000_000, rowsWritten: 100_000 },
      percentages: { rowsRead: '92.00', rowsWritten: '0.50', max: '92.00' },
      status: 'THROTTLE',
      freshness: { ttlSeconds: 1800, isFresh: true },
    }, hmacKey)
    const cDay2 = signContract({
      ...baseUnsigned,
      dayUTC: '2026-11-29',
      observed_at: new Date(tAfterMidnight).toISOString(),
      rowsRead: 50_000,
      rowsWritten: 100,
      limits: { rowsRead: 5_000_000, rowsWritten: 100_000 },
      percentages: { rowsRead: '1.00', rowsWritten: '0.10', max: '1.00' },
      status: 'NORMAL',
      freshness: { ttlSeconds: 1800, isFresh: true },
    }, hmacKey)

    let getCalls = 0
    let activeContract = cDay1
    const bucket = {
      async get(key) {
        assert.equal(key, IG_SIGNED_CONTRACT_OBJECT_KEY)
        getCalls += 1
        return { async json() { return activeContract } }
      },
    }
    const env = { D1_QUOTA_HMAC_KEY: hmacKey, D1_QUOTA_ACCOUNT_ID: accountId, EVIDENCE_BUCKET: bucket }

    const s0 = await resolveQuotaStatus(env)
    assert.equal(s0.level, 'SHED')
    assert.equal(getCalls, 1)

    setTestNowMsForTest(tAfterMidnight)
    const cachedExpiredStatus = getQuotaStatus(env)
    assert.equal(cachedExpiredStatus.level, 'UNKNOWN')
    assert.equal(cachedExpiredStatus.telemetryStatus, 'STALE')
    assert.equal(cachedExpiredStatus.snapshotError, 'DAY_MISMATCH')

    activeContract = cDay2
    const s1 = await resolveQuotaStatus(env)
    assert.equal(getCalls, 2)
    assert.equal(s1.level, 'NORMAL')

    // TTL expiry within same UTC day inside 60s cache window
    resetQuotaStateForTest()
    const tMidday = Date.UTC(2026, 10, 29, 12, 0, 0)
    setTestNowMsForTest(tMidday)
    const shortTtlContract = signContract({
      ...baseUnsigned,
      dayUTC: '2026-11-29',
      observed_at: new Date(tMidday).toISOString(),
      freshness: { ttlSeconds: 15, isFresh: true },
    }, hmacKey)
    const ttlEnv = {
      D1_QUOTA_HMAC_KEY: hmacKey,
      D1_QUOTA_ACCOUNT_ID: accountId,
      EVIDENCE_BUCKET: { async get() { return { async json() { return shortTtlContract } } } },
    }
    assert.equal((await resolveQuotaStatus(ttlEnv)).level, 'NORMAL')
    setTestNowMsForTest(tMidday + 20_000)
    const expiredCached = getQuotaStatus(ttlEnv)
    assert.equal(expiredCached.level, 'UNKNOWN')
    assert.equal(expiredCached.snapshotError, 'STALE')
  } finally {
    resetQuotaStateForTest()
  }
}
console.log('Test 14 (Cached signed-contract UTC midnight rollover & TTL expiry): PASS')

// 15. Empty / whitespace simulation env values stay UNKNOWN
{
  resetQuotaStateForTest()
  const emptyRead = getQuotaStatus({ D1_QUOTA_SIMULATED_READ_PERCENT: '' })
  assert.equal(emptyRead.level, 'UNKNOWN')
  assert.equal(emptyRead.provenance, 'UNKNOWN')

  const blankWrite = getQuotaStatus({ D1_QUOTA_SIMULATED_WRITE_PERCENT: '   ' })
  assert.equal(blankWrite.level, 'UNKNOWN')
}
console.log('Test 15 (Empty/whitespace env simulation stays UNKNOWN): PASS')

// 16. resolveCronDeferral semantics across all quota levels
{
  assert.deepEqual(resolveCronDeferral({ level: 'UNKNOWN' }), { skipAll: false, deferred: [] })
  assert.deepEqual(resolveCronDeferral({ level: 'NORMAL' }), { skipAll: false, deferred: [] })
  assert.deepEqual(resolveCronDeferral({ level: 'WARNING' }), { skipAll: false, deferred: [] })
  assert.equal(resolveCronDeferral({ level: 'THROTTLE' }).deferred.includes('monthly_archive'), true)
  assert.equal(resolveCronDeferral({ level: 'SHED' }).deferred.includes('monthly_archive'), true)
  assert.deepEqual(resolveCronDeferral({ level: 'EXCEEDED' }), { skipAll: true, deferred: [] })
}
console.log('Test 16 (resolveCronDeferral UTC/level contract): PASS')

console.log('\n========================================')
console.log('ALL D1 QUOTA GUARD TESTS PASSED!')
console.log('========================================')

