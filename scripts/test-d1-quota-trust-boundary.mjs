import assert from 'node:assert/strict'
import * as guard from '../apps/worker-api/src/core/operations/d1-quota-guard.js'

const {
  getQuotaStatus,
  resetQuotaStateForTest,
  setSimulatedQuotaLevel,
  createQuotaExceededResponse,
  ACCOUNT_METRICS_STATUS
} = guard

console.log('=== D1 QUOTA TRUST BOUNDARY NEGATIVE TESTS ===')
let passed = 0
const ok = (name) => { console.log(`  PASS: ${name}`); passed++ }

const ACCOUNT = 'efe50fab1dd644088d681fb14a4838ae'
const today = new Date().toISOString().slice(0, 10)
const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)

function fakeRequest(headers) {
  return { headers: { get: (name) => headers[name.toLowerCase()] ?? null } }
}
function snapshot(overrides = {}) {
  return JSON.stringify({
    status: 'LIVE_PARTIAL_DAY',
    checkedAt: new Date().toISOString(),
    reportDateUTC: today,
    accountId: ACCOUNT,
    totals: { rowsRead: '0', rowsWritten: '0' },
    quotas: { rowsRead: '5000000', rowsWritten: '100000' },
    coverage: { complete: false, analyticsDataLagPossible: true, atLimit: false },
    ...overrides
  })
}

// 1. Client header cannot LOWER a server EXCEEDED state (original P1 exploit)
resetQuotaStateForTest()
{
  const env = { D1_QUOTA_SIMULATED_LEVEL: 'EXCEEDED' }
  const status = getQuotaStatus(env, fakeRequest({ 'x-d1-simulated-level': 'NORMAL', 'x-d1-simulated-read-percent': '0' }))
  assert.equal(status.level, 'EXCEEDED')
  assert.equal(status.provenance, 'ENV_SIMULATED')
  ok('header NORMAL cannot lower server EXCEEDED')
}

// 2. Client header cannot RAISE a server NORMAL state
resetQuotaStateForTest()
{
  const env = { D1_QUOTA_SIMULATED_LEVEL: 'NORMAL' }
  const status = getQuotaStatus(env, fakeRequest({ 'x-d1-simulated-level': 'EXCEEDED', 'x-d1-simulated-read-percent': '100' }))
  assert.equal(status.level, 'NORMAL')
  ok('header EXCEEDED cannot raise server NORMAL')
}

// 3. Client header alone fabricates nothing: no telemetry -> UNKNOWN
resetQuotaStateForTest()
{
  const status = getQuotaStatus({}, fakeRequest({ 'x-d1-simulated-level': 'EXCEEDED' }))
  assert.equal(status.level, 'UNKNOWN')
  assert.equal(status.readPercent, null)
  assert.equal(status.canExecute('essential'), true)
  assert.equal(status.accountMetricsStatus, ACCOUNT_METRICS_STATUS)
  ok('header-only request -> UNKNOWN (not EXCEEDED, not NORMAL)')
}

// 4. Isolate estimate API is gone: no per-isolate counter can become authority
{
  assert.equal(typeof guard.recordEstimatedQueryCost, 'undefined')
  ok('recordEstimatedQueryCost removed (no isolate counter authority)')
}

// 5. InfraGuard snapshot thresholds 60/80/90/100 from real row counters
resetQuotaStateForTest()
{
  const cases = [
    { rowsRead: '3000000', rowsWritten: '0', level: 'WARNING' },
    { rowsRead: '4000000', rowsWritten: '0', level: 'THROTTLE' },
    { rowsRead: '4500000', rowsWritten: '0', level: 'SHED' },
    { rowsRead: '0', rowsWritten: '100000', level: 'EXCEEDED' }
  ]
  for (const c of cases) {
    const status = getQuotaStatus({ D1_QUOTA_IG_SNAPSHOT_JSON: snapshot({ totals: { rowsRead: c.rowsRead, rowsWritten: c.rowsWritten } }) })
    assert.equal(status.level, c.level, `${c.rowsRead}/${c.rowsWritten} -> ${c.level}`)
    assert.equal(status.provenance, 'INFRA_GUARD_SNAPSHOT')
    assert.equal(status.accountId, ACCOUNT)
  }
  const shed = getQuotaStatus({ D1_QUOTA_IG_SNAPSHOT_JSON: snapshot({ totals: { rowsRead: '4500000', rowsWritten: '0' } }) })
  assert.equal(shed.canExecute('essential'), true)
  assert.equal(shed.canExecute('standard'), false)
  const throttle = getQuotaStatus({ D1_QUOTA_IG_SNAPSHOT_JSON: snapshot({ totals: { rowsRead: '4000000', rowsWritten: '0' } }) })
  assert.equal(throttle.canExecute('non_critical'), false)
  assert.equal(throttle.canExecute('standard'), true)
  ok('IG snapshot thresholds 60/80/90/100 + priority matrix')
}

// 6. Stale snapshot (> TTL) -> UNKNOWN/STALE, never silently trusted
resetQuotaStateForTest()
{
  const stale = snapshot({ checkedAt: new Date(Date.now() - 31 * 60 * 1000).toISOString(), totals: { rowsRead: '4999999', rowsWritten: '99999' } })
  const status = getQuotaStatus({ D1_QUOTA_IG_SNAPSHOT_JSON: stale })
  assert.equal(status.level, 'UNKNOWN')
  assert.equal(status.snapshotError, 'STALE')
  assert.equal(status.telemetryStatus, 'STALE')
  ok('stale snapshot -> UNKNOWN/STALE')
}

// 7. Wrong account snapshot is rejected even when the operator pin is set
resetQuotaStateForTest()
{
  const status = getQuotaStatus({
    D1_QUOTA_ACCOUNT_ID: ACCOUNT,
    D1_QUOTA_IG_SNAPSHOT_JSON: snapshot({ accountId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', totals: { rowsRead: '4999999', rowsWritten: '0' } })
  })
  assert.equal(status.level, 'UNKNOWN')
  assert.equal(status.snapshotError, 'WRONG_ACCOUNT')
  ok('wrong-account snapshot -> UNKNOWN/WRONG_ACCOUNT')
}

// 8. Forged / malformed payloads are rejected
resetQuotaStateForTest()
{
  for (const payload of ['{not json', '{"accountId":123}', '[]', '{"status":"LIVE_PARTIAL_DAY"}']) {
    const status = getQuotaStatus({ D1_QUOTA_IG_SNAPSHOT_JSON: payload })
    assert.equal(status.level, 'UNKNOWN', payload)
  }
  ok('malformed/forged payloads -> UNKNOWN')
}

// 9. UTC day mismatch (rollover) -> UNKNOWN
resetQuotaStateForTest()
{
  const status = getQuotaStatus({ D1_QUOTA_IG_SNAPSHOT_JSON: snapshot({ reportDateUTC: yesterday, totals: { rowsRead: '4999999', rowsWritten: '0' } }) })
  assert.equal(status.level, 'UNKNOWN')
  assert.equal(status.snapshotError, 'DAY_MISMATCH')
  ok('UTC day mismatch -> UNKNOWN/DAY_MISMATCH')
}

// 10. Cold-isolate determinism: a fresh isolate with the same trusted snapshot
// computes the identical status (no isolate-local accumulation involved)
{
  const env = { D1_QUOTA_IG_SNAPSHOT_JSON: snapshot({ totals: { rowsRead: '4166818', rowsWritten: '102780' } }) }
  resetQuotaStateForTest()
  const a = getQuotaStatus(env)
  resetQuotaStateForTest() // simulate a brand-new isolate
  const b = getQuotaStatus(env)
  assert.equal(a.level, 'EXCEEDED') // writes 102.78% of the Free-model limit
  assert.equal(b.level, a.level)
  assert.equal(b.readPercent, a.readPercent)
  assert.equal(b.writePercent, 102.8)
  ok('cold isolate + same IG snapshot -> identical status')
}

// 11. In-memory simulation is server-code only and resets cleanly
{
  resetQuotaStateForTest()
  setSimulatedQuotaLevel(95, 0)
  assert.equal(getQuotaStatus({}).level, 'SHED')
  resetQuotaStateForTest()
  assert.equal(getQuotaStatus({}).level, 'UNKNOWN')
  ok('in-process simulation works for unit tests and resets to UNKNOWN')
}

// 12. No raw snapshot / secret leakage in quota responses
resetQuotaStateForTest()
{
  const marker = 'DO_NOT_LEAK_MARKER_7f3a'
  const forged = getQuotaStatus({ D1_QUOTA_IG_SNAPSHOT_JSON: snapshot({ totals: { rowsRead: '5000000', rowsWritten: '100000' }, token: marker }) })
  assert.equal(forged.level, 'UNKNOWN')
  assert.equal(forged.snapshotError, 'FORBIDDEN_FIELD')
  const env = { D1_QUOTA_IG_SNAPSHOT_JSON: snapshot({ totals: { rowsRead: '5000000', rowsWritten: '100000' }, note: marker }) }
  const status = getQuotaStatus(env)
  assert.equal(status.level, 'EXCEEDED')
  const resp = createQuotaExceededResponse({}, 'test', status)
  const body = await resp.json()
  const raw = JSON.stringify(body)
  assert.ok(!raw.includes(marker), 'response body must not echo snapshot payload')
  assert.ok(!String(resp.headers.get('X-D1-Quota-Provenance')).includes(marker))
  ok('quota responses never echo raw snapshot fields')
}

// 13. Canonical InfraGuard consumer contract shape (schema_version 1,
// emit-d1-quota-contract) is accepted; status is re-derived from rows/limits,
// never trusted from the payload claim alone.
resetQuotaStateForTest()
{
  const contract = {
    schema_version: 1,
    kind: 'infraguard-d1-quota-status',
    projectId: 'shophuyvan-analytics',
    accountId: ACCOUNT,
    plan: 'free',
    planVerifiedAt: new Date().toISOString(),
    dayUTC: today,
    observed_at: new Date().toISOString(),
    checked_at: new Date().toISOString(),
    source: 'infraguard-d1-monitor',
    metricsKind: 'account-wide-observed',
    rowsRead: '4166971',
    rowsWritten: '102780',
    limits: { rowsRead: '5000000', rowsWritten: '100000' },
    percentages: { rowsRead: '83.34', rowsWritten: '102.78', max: '102.78' },
    status: 'EXHAUSTED',
    freshness: { ageSeconds: 2, ttlSeconds: 1800, isFresh: true },
    coverage: { complete: false, partialDay: true, databaseInventory: 7, databasesObserved: 4, groupCount: 48, analyticsDataLagPossible: true },
    confidence: 'observed-partial-day',
    resetAtUtc: new Date(Date.now() + 3600_000).toISOString(),
    error_reason: null
  }
  const status = getQuotaStatus({ D1_QUOTA_ACCOUNT_ID: ACCOUNT, D1_QUOTA_IG_SNAPSHOT_JSON: JSON.stringify(contract) })
  assert.equal(status.level, 'EXCEEDED')
  assert.equal(status.plan, 'free')
  assert.equal(status.rowsRead, 4166971)
  assert.equal(status.rowsWritten, 102780)
  assert.equal(status.writePercent, 102.8)
  // A payload claiming a calmer status than its numbers prove is re-derived:
  const lying = getQuotaStatus({ D1_QUOTA_IG_SNAPSHOT_JSON: JSON.stringify({ ...contract, status: 'NORMAL', percentages: { rowsRead: '1', rowsWritten: '1', max: '1' } }) })
  assert.equal(lying.level, 'EXCEEDED')
  // An unavailable contract degrades honestly:
  const unavailable = getQuotaStatus({ D1_QUOTA_IG_SNAPSHOT_JSON: JSON.stringify({ ...contract, metricsKind: 'unavailable', error_reason: 'D1_METRICS_UNAVAILABLE' }) })
  assert.equal(unavailable.level, 'UNKNOWN')
  assert.equal(unavailable.snapshotError, 'UNAVAILABLE')
  ok('canonical IG contract shape accepted; status re-derived; unavailable -> UNKNOWN')
}


// 14. InfraGuard SIGNED contract channel (CP116, Phuong an B): HMAC-verified,
// fail-closed. Signer below mirrors InfraGuard's canonicalization exactly.
{
  const { createHmac } = await import('node:crypto')
  const { resolveQuotaStatus } = guard
  const TEST_KEY = 'e2e-test-hmac-key-0123456789abcdef'
  const stableT = (v) => {
    if (v === null || typeof v !== 'object') return JSON.stringify(v)
    if (Array.isArray(v)) return '[' + v.map(stableT).join(',') + ']'
    return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + stableT(v[k])).join(',') + '}'
  }
  const sign = (unsigned, key = TEST_KEY, keyId = 'shv-d1-quota-2026-10') => ({
    ...unsigned,
    signature: { alg: 'HMAC-SHA256', keyId, value: createHmac('sha256', Buffer.from(key, 'utf8')).update(stableT(unsigned), 'utf8').digest('hex') }
  })
  const base = (overrides = {}) => {
    const nowIso = new Date().toISOString()
    return {
      schema_version: 1, kind: 'infraguard-d1-quota-status', projectId: 'shophuyvan-analytics',
      accountId: ACCOUNT, plan: 'free', planVerifiedAt: nowIso, dayUTC: today,
      observed_at: nowIso, checked_at: nowIso, source: 'infraguard-d1-monitor',
      metricsKind: 'account-wide-observed',
      rowsRead: '4256797', rowsWritten: '102780',
      limits: { rowsRead: '5000000', rowsWritten: '100000' },
      percentages: { rowsRead: '85.14', rowsWritten: '102.78', max: '102.78' },
      status: 'EXHAUSTED',
      freshness: { ageSeconds: 3, ttlSeconds: 1800, isFresh: true },
      coverage: { complete: false, partialDay: true },
      error_reason: null,
      ...overrides
    }
  }
  const r2 = (contract) => ({ get: async () => (contract ? { json: async () => contract } : null) })
  const envFor = (contract, extra = {}) => ({ D1_QUOTA_CONTRACT_R2: r2(contract), D1_QUOTA_HMAC_KEY: TEST_KEY, D1_QUOTA_ACCOUNT_ID: ACCOUNT, ...extra })

  resetQuotaStateForTest()
  const good = await resolveQuotaStatus(envFor(sign(base())))
  assert.equal(good.level, 'EXCEEDED')
  assert.equal(good.provenance, 'INFRA_GUARD_SIGNED_CONTRACT')
  assert.equal(good.writePercent, 102.78)
  assert.equal(good.rowsWritten, 102780)
  assert.equal(good.canExecute('essential'), false)
  ok('signed contract with real exhausted rows -> EXCEEDED (HMAC verified)')

  resetQuotaStateForTest()
  const tampered = sign(base())
  tampered.rowsWritten = '0'
  const tStatus = await resolveQuotaStatus(envFor(tampered))
  assert.equal(tStatus.level, 'UNKNOWN')
  assert.equal(tStatus.snapshotError, 'SIGNATURE_INVALID')
  ok('tampered signed contract -> UNKNOWN (signature invalid, fail closed)')

  resetQuotaStateForTest()
  const wrongKey = await resolveQuotaStatus(envFor(sign(base(), 'another-key-0123456789abcdef!!')))
  assert.equal(wrongKey.level, 'UNKNOWN')
  assert.equal(wrongKey.snapshotError, 'SIGNATURE_INVALID')
  const wrongKeyId = await resolveQuotaStatus(envFor(sign(base(), TEST_KEY, 'shv-d1-quota-1999-01')))
  assert.equal(wrongKeyId.level, 'UNKNOWN')
  assert.equal(wrongKeyId.snapshotError, 'SIGNATURE_KEY_ID')
  ok('wrong signing key / wrong keyId -> UNKNOWN')

  resetQuotaStateForTest()
  const missing = await resolveQuotaStatus(envFor(null))
  assert.equal(missing.level, 'UNKNOWN')
  assert.equal(missing.snapshotError, 'MISSING_OBJECT')
  ok('missing R2 contract object -> UNKNOWN (no fallthrough)')

  resetQuotaStateForTest()
  const twoHoursAgo = new Date(Date.now() - 2 * 3600_000).toISOString()
  const staleC = sign(base({ observed_at: twoHoursAgo, checked_at: twoHoursAgo, freshness: { ageSeconds: 7200, ttlSeconds: 1800, isFresh: true } }))
  const staleStatus = await resolveQuotaStatus(envFor(staleC))
  assert.equal(staleStatus.level, 'UNKNOWN')
  assert.equal(staleStatus.snapshotError, 'STALE')
  assert.equal(staleStatus.canExecute('standard'), true)
  ok('stale signed contract -> UNKNOWN/STALE, blocks nothing')

  resetQuotaStateForTest()
  const lying = sign(base({ status: 'NORMAL' }))
  const lyingStatus = await resolveQuotaStatus(envFor(lying))
  assert.equal(lyingStatus.level, 'UNKNOWN')
  assert.equal(lyingStatus.snapshotError, 'STATUS_MISMATCH')
  ok('valid signature but status contradicts rows -> UNKNOWN (re-derived)')

  resetQuotaStateForTest()
  const calm = sign(base({
    rowsRead: '2500000', rowsWritten: '10000',
    percentages: { rowsRead: '50.00', rowsWritten: '10.00', max: '50.00' },
    status: 'NORMAL'
  }))
  const calmStatus = await resolveQuotaStatus(envFor(calm))
  assert.equal(calmStatus.level, 'NORMAL')
  assert.equal(calmStatus.readPercent, 50)
  ok('signed contract at 50% -> NORMAL with verified percents')

  resetQuotaStateForTest()
  const unresolved = getQuotaStatus(envFor(sign(base()), { D1_QUOTA_SIMULATED_LEVEL: 'NORMAL' }))
  assert.equal(unresolved.level, 'UNKNOWN')
  assert.equal(unresolved.snapshotError, 'NOT_RESOLVED')
  ok('signed channel configured but unresolved -> UNKNOWN (env sim cannot bypass)')
}

console.log(`\nALL ${passed} TRUST-BOUNDARY TEST GROUPS PASSED`)
