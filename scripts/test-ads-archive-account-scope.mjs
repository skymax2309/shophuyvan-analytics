import assert from 'node:assert/strict'
import { parseWorkerBindings, assessAdsArchiveBoundary } from './check-ads-archive-account-scope.mjs'

const CORE = 'a'.repeat(32)
const S2A = 'b'.repeat(32)
const TARGET = 'c'.repeat(32)
const D1_UUID = '11111111-1111-4111-8111-111111111111'
const TARGET_D1 = 'huyvan-ads-index-db'
const TARGET_R2 = 'huyvan-ads-archive'
const T = Date.parse('2026-11-19T01:00:00Z')

function wrangler(account, { d1Name = TARGET_D1, d1Uuid = D1_UUID,
  r2Name = TARGET_R2 } = {}) {
  return [
    'name = "shv-ads-archive-api"',
    'account_id = "' + account + '"',
    '[[d1_databases]]',
    'binding = "ADS_INDEX_DB"',
    'database_name = "' + d1Name + '"',
    'database_id = "' + d1Uuid + '"',
    '[[r2_buckets]]',
    'binding = "ADS_ARCHIVE_R2"',
    'bucket_name = "' + r2Name + '"'
  ].join('\n')
}
function fixture() {
  return {
    adsWrangler: wrangler(TARGET),
    mainWrangler: 'name = "huyvan-worker-api"\naccount_id = "' + CORE + '"',
    s2aBinding: { projectId: 'S2A-HKD', cloudflare: { accountId: S2A } },
    shopDeployment: { projectId: 'shophuyvan-analytics', route: {
      cloudflare: { status: 'ready', accountIds: [CORE, TARGET] } } },
    infraState: { updatedAt: new Date(T).toISOString(),
      cloudflare: { accounts: [{ id: TARGET, status: 'ok',
        d1: [{ name: TARGET_D1, uuid: D1_UUID }],
        r2: [{ name: TARGET_R2 }], workers: [] }] } }
  }
}
let passed = 0
function check(name, fn) { fn(); passed++; }
function denied(data, reason) {
  const result = assessAdsArchiveBoundary(data, T)
  assert.equal(result.status, 'BLOCKED')
  assert.ok(result.codes.includes(reason), nameFor(reason, result.codes))
  assert.equal(result.providerMutation, false)
  // Never leak Cloudflare account identifiers in diagnostics.
  assert.ok(!JSON.stringify(result).includes(CORE))
  assert.ok(!JSON.stringify(result).includes(S2A))
  assert.ok(!JSON.stringify(result).includes(TARGET))
}
function nameFor(reason, actual) { return reason + ' missing in ' + actual.join(',') }

check('healthy-dedicated-target-is-a-preflight-only-ready', () => {
  const result = assessAdsArchiveBoundary(fixture(), T)
  assert.equal(result.status, 'READY_FOR_SEPARATE_RELEASE_APPROVAL')
  assert.equal(result.checks.adsWorkerCurrentlyDeployed, false)
  assert.equal(result.providerMutation, false)
})
check('shared-S2A-account-blocked', () => {
  const p = fixture()
  p.adsWrangler = wrangler(S2A)
  p.shopDeployment.route.cloudflare.accountIds.push(S2A)
  p.infraState.cloudflare.accounts[0].id = S2A
  denied(p, 'BLOCKED_SHARED_S2A_ACCOUNT')
})
check('shared-ShopHuyVan-core-account-blocked', () => {
  const p = fixture()
  p.adsWrangler = wrangler(CORE)
  p.infraState.cloudflare.accounts[0].id = CORE
  denied(p, 'BLOCKED_SHARED_CORE_QUOTA')
})
check('account-not-authorized-blocked', () => {
  const p = fixture();p.shopDeployment.route.cloudflare.accountIds = [CORE]
  denied(p, 'ADS_ACCOUNT_NOT_PROJECT_AUTHORIZED')
})
check('absent-D1-blocked', () => {
  const p = fixture();p.infraState.cloudflare.accounts[0].d1 = []
  denied(p, 'ADS_D1_TARGET_NOT_PRESENT_AND_UUID_VERIFIED')
})
check('wrong-D1-uuid-blocked', () => {
  const p = fixture();p.infraState.cloudflare.accounts[0].d1[0].uuid = '22222222-2222-4222-8222-222222222222'
  denied(p, 'ADS_D1_TARGET_NOT_PRESENT_AND_UUID_VERIFIED')
})
check('absent-R2-blocked', () => {
  const p = fixture();p.infraState.cloudflare.accounts[0].r2 = []
  denied(p, 'ADS_R2_TARGET_NOT_PRESENT')
})
check('release-disabled-blocked', () => {
  const p = fixture();p.shopDeployment.route.cloudflare.status = 'mapped_disabled'
  denied(p, 'SHOPHUYVAN_CLOUDFLARE_RELEASE_DISABLED')
})
check('stale-inventory-blocked', () => {
  const p = fixture();p.infraState.updatedAt = '2026-11-18T04:00:00Z'
  denied(p, 'INFRAGUARD_INVENTORY_STALE_OR_INVALID')
})
check('lowercase-authoritative-S2A-binding-accepted', () => {
  const p = fixture();p.s2aBinding.projectId = 's2a-hkd'
  assert.equal(assessAdsArchiveBoundary(p, T).status, 'READY_FOR_SEPARATE_RELEASE_APPROVAL')
})
check('bad-project-binding-blocked', () => {
  const p = fixture();p.s2aBinding.projectId = 'other-project'
  denied(p, 'S2A_PROJECT_BINDING_UNVERIFIED')
})
check('bad-Wrangler-binding-blocked', () => {
  const p = fixture();p.adsWrangler = wrangler(TARGET, { d1Uuid: 'broken' })
  denied(p, 'ADS_D1_BINDING_INVALID')
})
check('parser-reads-specific-bindings', () => {
  const parsed = parseWorkerBindings(wrangler(TARGET))
  assert.equal(parsed.accountId, TARGET)
  assert.equal(parsed.d1[0].binding, 'ADS_INDEX_DB')
  assert.equal(parsed.r2[0].binding, 'ADS_ARCHIVE_R2')
})
process.stdout.write('ADS_ARCHIVE_ACCOUNT_SCOPE_TESTS_PASS=' + passed + '\n')
