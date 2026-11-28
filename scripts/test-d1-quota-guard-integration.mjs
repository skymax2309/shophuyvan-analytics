import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import worker, { app } from '../services/app/src/index.ts'
import {
  IG_SIGNED_CONTRACT_KEY_ID,
  IG_SIGNED_CONTRACT_OBJECT_KEY,
  resetQuotaStateForTest,
} from '../services/app/src/core/d1-quota-guard.ts'
import { ConnectorRegistry } from '../services/app/src/core/connector-registry.ts'
import { CronReconcilerService } from '../services/app/src/modules/ops/cron-reconciler.service.ts'

console.log('=== RUNNING OMIHUB CORE D1 QUOTA GUARD INTEGRATION SUITE (10 TESTS) ===')

function stableSerialize(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(stableSerialize).join(',') + ']'
  return (
    '{' +
    Object.keys(value)
      .sort()
      .map((k) => JSON.stringify(k) + ':' + stableSerialize(value[k]))
      .join(',') +
    '}'
  )
}

function buildSignedContract({
  hmacKey,
  accountId = '0123456789abcdef0123456789abcdef',
  rowsRead = 110891,
  rowsWritten = 118,
  readLimit = 5_000_000,
  writeLimit = 100_000,
  status = 'NORMAL',
  observedAt = new Date().toISOString(),
  ttlSeconds = 1800,
}) {
  const percent = (val, lim) => {
    const b = (BigInt(val) * 10000n + BigInt(lim) / 2n) / BigInt(lim)
    return `${b / 100n}.${String(b % 100n).padStart(2, '0')}`
  }
  const readPct = percent(rowsRead, readLimit)
  const writePct = percent(rowsWritten, writeLimit)
  const maxPct = Math.max(Number(readPct), Number(writePct)).toFixed(2)
  const unsigned = {
    schema_version: 1,
    kind: 'infraguard-d1-quota-status',
    projectId: 'shophuyvan-analytics',
    accountId,
    plan: 'paid',
    metricsKind: 'account-wide-observed',
    dayUTC: new Date().toISOString().slice(0, 10),
    observed_at: observedAt,
    rowsRead,
    rowsWritten,
    limits: { rowsRead: readLimit, rowsWritten: writeLimit },
    percentages: { rowsRead: readPct, rowsWritten: writePct, max: maxPct },
    status,
    freshness: { ttlSeconds, isFresh: true },
    coverage: { complete: true },
  }
  return {
    ...unsigned,
    signature: {
      alg: 'HMAC-SHA256',
      keyId: IG_SIGNED_CONTRACT_KEY_ID,
      value: createHmac('sha256', hmacKey).update(stableSerialize(unsigned)).digest('hex'),
    },
  }
}

const baseAuthEnv = {
  ENVIRONMENT: 'production',
  OMIHUB_ENFORCE_AUTH: 'true',
}

// Test 1: UNKNOWN fail-safe allows health and reaches auth boundary without shedding
{
  resetQuotaStateForTest()
  try {
    const healthRes = await app.request('http://localhost/health', { method: 'GET' }, baseAuthEnv)
    assert.equal(healthRes.status, 200)
    assert.equal(healthRes.headers.get('X-D1-Quota-Level'), 'UNKNOWN')
    const healthBody = await healthRes.json()
    assert.equal(healthBody.data.status, 'ONLINE')
    assert.equal(healthBody.data.d1Quota.level, 'UNKNOWN')

    const ordersRes = await app.request('http://localhost/api/v1/orders', { method: 'GET' }, baseAuthEnv)
    assert.equal(ordersRes.status, 401)
    assert.equal(ordersRes.headers.get('X-D1-Quota-Level'), 'UNKNOWN')
  } finally {
    resetQuotaStateForTest()
  }
}
console.log('Test 1 (UNKNOWN fail-safe keeps health 200 and does not shed): PASS')

// Test 2: WARNING (65%) sets X-D1-Quota-Warning header and passes traffic
{
  resetQuotaStateForTest()
  try {
    const env = { ...baseAuthEnv, D1_QUOTA_SIMULATED_READ_PERCENT: '65' }
    const res = await app.request('http://localhost/api/v1/orders', { method: 'GET' }, env)
    assert.equal(res.status, 401)
    assert.equal(res.headers.get('X-D1-Quota-Level'), 'WARNING')
    assert.equal(res.headers.get('X-D1-Quota-Warning'), 'WARNING_60_PERCENT_REACHED')
  } finally {
    resetQuotaStateForTest()
  }
}
console.log('Test 2 (WARNING 65% sets warning header and allows traffic): PASS')

// Test 3: THROTTLE (82%) rejects non_critical with 429 while allowing standard & essential
{
  resetQuotaStateForTest()
  try {
    const env = { ...baseAuthEnv, D1_QUOTA_SIMULATED_READ_PERCENT: '82' }
    const analyticsRes = await app.request('http://localhost/api/v1/analytics/overview', { method: 'GET' }, env)
    assert.equal(analyticsRes.status, 429)
    assert.equal(analyticsRes.headers.get('Retry-After'), '300')
    const analyticsBody = await analyticsRes.json()
    assert.equal(analyticsBody.error, 'D1_QUOTA_THROTTLED')

    const ordersRes = await app.request('http://localhost/api/v1/orders', { method: 'GET' }, env)
    assert.equal(ordersRes.status, 401)

    const webhookRes = await app.request('http://localhost/api/webhooks/shopee', { method: 'POST' }, env)
    assert.notEqual(webhookRes.status, 429)
    assert.notEqual(webhookRes.status, 507)
  } finally {
    resetQuotaStateForTest()
  }
}
console.log('Test 3 (THROTTLE 82% blocks non_critical 429, keeps standard & essential): PASS')

// Test 4: SHED (92%) rejects standard & non_critical with 429, preserves essential webhooks & auth
{
  resetQuotaStateForTest()
  try {
    const env = { ...baseAuthEnv, D1_QUOTA_SIMULATED_READ_PERCENT: '92' }
    const ordersRes = await app.request('http://localhost/api/v1/orders', { method: 'GET' }, env)
    assert.equal(ordersRes.status, 429)
    const ordersBody = await ordersRes.json()
    assert.equal(ordersBody.error, 'D1_QUOTA_SHED')

    const loginRes = await app.request('http://localhost/api/v1/auth/login', { method: 'POST' }, env)
    assert.notEqual(loginRes.status, 429)
    assert.notEqual(loginRes.status, 507)

    const webhookRes = await app.request('http://localhost/api/webhooks/tiktok', { method: 'POST' }, env)
    assert.notEqual(webhookRes.status, 429)
    assert.notEqual(webhookRes.status, 507)
  } finally {
    resetQuotaStateForTest()
  }
}
console.log('Test 4 (SHED 92% blocks standard 429, preserves essential auth & webhooks): PASS')

// Test 5: EXCEEDED (100%) returns 507 with Retry-After on non-exempt routes, keeps /health & /auth exempt
{
  resetQuotaStateForTest()
  try {
    const env = { ...baseAuthEnv, D1_QUOTA_SIMULATED_LEVEL: 'EXCEEDED' }
    const ordersRes = await app.request('http://localhost/api/v1/orders', { method: 'GET' }, env)
    assert.equal(ordersRes.status, 507)
    assert.equal(ordersRes.headers.get('X-D1-Quota-Status'), 'EXCEEDED')
    assert.ok(Number(ordersRes.headers.get('Retry-After')) >= 1)

    const webhookRes = await app.request('http://localhost/api/webhooks/lazada', { method: 'POST' }, env)
    assert.equal(webhookRes.status, 507)

    const healthRes = await app.request('http://localhost/health', { method: 'GET' }, env)
    assert.equal(healthRes.status, 200)
    const loginRes = await app.request('http://localhost/api/v1/auth/login', { method: 'POST' }, env)
    assert.notEqual(loginRes.status, 507)
  } finally {
    resetQuotaStateForTest()
  }
}
console.log('Test 5 (EXCEEDED 100% returns 507 + Retry-After, keeps /health & auth exempt): PASS')

// Test 6: Untrusted client x-d1-simulated-* headers are strictly ignored
{
  resetQuotaStateForTest()
  try {
    const res = await app.request(
      'http://localhost/api/v1/orders',
      {
        method: 'GET',
        headers: {
          'x-d1-simulated-level': 'EXCEEDED',
          'x-d1-simulated-read-percent': '100',
        },
      },
      baseAuthEnv
    )
    assert.equal(res.status, 401)
    assert.equal(res.headers.get('X-D1-Quota-Level'), 'UNKNOWN')
  } finally {
    resetQuotaStateForTest()
  }
}
console.log('Test 6 (Untrusted x-d1-simulated-* request headers ignored): PASS')

// Test 7: Valid HMAC-SHA256 CP116 signed contract in EVIDENCE_BUCKET resolves signed telemetry headers
{
  resetQuotaStateForTest()
  try {
    const hmacKey = 'integration-script-key-32-bytes!'
    const accountId = '0123456789abcdef0123456789abcdef'
    const contract = buildSignedContract({ hmacKey, accountId })
    const env = {
      ...baseAuthEnv,
      D1_QUOTA_HMAC_KEY: hmacKey,
      D1_QUOTA_ACCOUNT_ID: accountId,
      EVIDENCE_BUCKET: {
        async get(key) {
          if (key !== IG_SIGNED_CONTRACT_OBJECT_KEY) return null
          return { async json() { return contract } }
        },
      },
    }
    const res = await app.request('http://localhost/health', { method: 'GET' }, env)
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('X-D1-Quota-Level'), 'NORMAL')
    assert.equal(res.headers.get('X-D1-Quota-Provenance'), 'INFRA_GUARD_SIGNED_CONTRACT')
    assert.equal(res.headers.get('X-D1-Quota-Metrics-Status'), 'VERIFIED_IG_SIGNED_CONTRACT')
    assert.equal(res.headers.get('X-D1-Quota-Read-Percent'), '2.22')
    assert.equal(res.headers.get('X-D1-Quota-Write-Percent'), '0.12')
  } finally {
    resetQuotaStateForTest()
  }
}
console.log('Test 7 (Verified CP116 signed contract in EVIDENCE_BUCKET): PASS')

// Test 8: Tampered or stale signed contract fails closed to UNKNOWN without shedding
{
  resetQuotaStateForTest()
  try {
    const hmacKey = 'integration-script-key-32-bytes!'
    const accountId = '0123456789abcdef0123456789abcdef'
    const valid = buildSignedContract({ hmacKey, accountId })
    const tampered = { ...valid, rowsRead: 4_900_000 }
    const envTampered = {
      ...baseAuthEnv,
      D1_QUOTA_HMAC_KEY: hmacKey,
      D1_QUOTA_ACCOUNT_ID: accountId,
      EVIDENCE_BUCKET: {
        async get() {
          return { async json() { return tampered } }
        },
      },
    }
    const tamperedHealth = await app.request('http://localhost/health', { method: 'GET' }, envTampered)
    assert.equal(tamperedHealth.status, 200)
    assert.equal(tamperedHealth.headers.get('X-D1-Quota-Level'), 'UNKNOWN')
    assert.equal(tamperedHealth.headers.get('X-D1-Quota-Provenance'), 'INFRA_GUARD_SIGNED_CONTRACT_INVALID')
    const ordersAfterTamper = await app.request('http://localhost/api/v1/orders', { method: 'GET' }, envTampered)
    assert.equal(ordersAfterTamper.status, 401)

    resetQuotaStateForTest()
    const stale = buildSignedContract({
      hmacKey,
      accountId,
      observedAt: new Date(Date.now() - 3600_000).toISOString(),
      ttlSeconds: 60,
    })
    const envStale = {
      ...baseAuthEnv,
      D1_QUOTA_HMAC_KEY: hmacKey,
      D1_QUOTA_ACCOUNT_ID: accountId,
      EVIDENCE_BUCKET: {
        async get() {
          return { async json() { return stale } }
        },
      },
    }
    const staleHealth = await app.request('http://localhost/health', { method: 'GET' }, envStale)
    const staleBody = await staleHealth.json()
    assert.equal(staleBody.data.d1Quota.level, 'UNKNOWN')
    assert.equal(staleBody.data.d1Quota.telemetryStatus, 'STALE')
  } finally {
    resetQuotaStateForTest()
  }
}
console.log('Test 8 (Tampered & stale signed contracts fail closed to UNKNOWN): PASS')

// Test 9: CronReconcilerService.runCycle skips with 0 D1 calls under SHED and EXCEEDED
{
  resetQuotaStateForTest()
  try {
    let dbQueries = 0
    const spyDb = {
      prepare() {
        dbQueries += 1
        throw new Error('D1 should not be called under SHED/EXCEEDED')
      },
    }
    const service = new CronReconcilerService()
    const registry = new ConnectorRegistry()

    const shedReport = await service.runCycle({
      db: spyDb,
      bucket: {},
      registry,
      masterEncryptionKey: '0123456789abcdef0123456789abcdef',
      quotaEnv: { D1_QUOTA_SIMULATED_READ_PERCENT: '93' },
    })
    assert.equal(shedReport.skippedByQuotaGuard, true)
    assert.equal(shedReport.quotaLevel, 'SHED')
    assert.equal(shedReport.totalShopsProcessed, 0)

    const exceededReport = await service.runCycle({
      db: spyDb,
      bucket: {},
      registry,
      masterEncryptionKey: '0123456789abcdef0123456789abcdef',
      quotaEnv: { D1_QUOTA_SIMULATED_LEVEL: 'EXCEEDED' },
    })
    assert.equal(exceededReport.skippedByQuotaGuard, true)
    assert.equal(exceededReport.quotaLevel, 'EXCEEDED')
    assert.equal(dbQueries, 0)
  } finally {
    resetQuotaStateForTest()
  }
}
console.log('Test 9 (CronReconcilerService skips safely with 0 D1 calls under SHED/EXCEEDED): PASS')

// Test 10: worker.scheduled defers monthly archive under THROTTLE and skips 10m cron under SHED
{
  resetQuotaStateForTest()
  try {
    let dbQueries = 0
    let evidenceReads = 0
    const waitUntilPromises = []
    const ctx = {
      waitUntil(p) {
        waitUntilPromises.push(p)
      },
    }
    const spyDb = {
      prepare() {
        dbQueries += 1
        throw new Error('Unexpected D1 call during deferred/skipped cron')
      },
    }
    const envBase = {
      DB: spyDb,
      BUCKET: {},
      OMIHUB_MASTER_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      OMIHUB_JWT_SECRET: 'jwt-secret-for-integration-test-check',
    }

    await worker.scheduled(
      { cron: '0 3 1 * *' },
      { ...envBase, OMIHUB_ENABLE_MONTHLY_ARCHIVE: 'true', D1_QUOTA_SIMULATED_READ_PERCENT: '85' },
      ctx
    )
    await worker.scheduled(
      { cron: '*/10 * * * *' },
      { ...envBase, D1_QUOTA_SIMULATED_READ_PERCENT: '92' },
      ctx
    )
    await worker.scheduled(
      { cron: '0 3 1 * *' },
      {
        ...envBase,
        OMIHUB_ENABLE_MONTHLY_ARCHIVE: 'false',
        D1_QUOTA_HMAC_KEY: 'must-not-read-r2-when-disabled',
        EVIDENCE_BUCKET: {
          async get() {
            evidenceReads += 1
            return null
          },
        },
      },
      ctx
    )
    await Promise.all(waitUntilPromises)
    assert.equal(dbQueries, 0)
    assert.equal(evidenceReads, 0)
    assert.equal(waitUntilPromises.length, 0)
  } finally {
    resetQuotaStateForTest()
  }
}
console.log('Test 10 (worker.scheduled cron deferral/skip & zero R2/D1 when archive disabled): PASS')

console.log('\n========================================')
console.log('ALL 10 OMIHUB CORE D1 QUOTA INTEGRATION TESTS PASSED!')
console.log('========================================')
