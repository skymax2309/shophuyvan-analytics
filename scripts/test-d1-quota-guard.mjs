import assert from 'node:assert/strict'
import {
  D1_LIMITS,
  getQuotaStatus,
  resetQuotaStateForTest,
  setSimulatedQuotaLevel,
  createQuotaExceededResponse,
  createQuotaThrottledResponse,
  getSecondsUntilUtcMidnight
} from '../apps/worker-api/src/core/operations/d1-quota-guard.js'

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

console.log('\n========================================')
console.log('ALL D1 QUOTA GUARD TESTS PASSED!')
console.log('========================================')

