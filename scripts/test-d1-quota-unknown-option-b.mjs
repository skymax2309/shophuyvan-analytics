// Option B test (MUSE-SHV-D1-CONDITIONAL-CANARY-E2E-20261024): when D1
// quota telemetry is UNKNOWN, background planes defer NONESSENTIAL work
// only; orders, labels and finance are never deferred, and the request
// plane (canExecute) keeps its never-shed-on-a-guess semantics.
import assert from 'node:assert/strict'
import {
  NONESSENTIAL_CRON_GROUPS,
  getQuotaStatus,
  isDeferrableJobTask,
  resolveCronDeferral,
  shouldDeferJobTask
} from '../apps/worker-api/src/core/operations/d1-quota-guard.js'

// 1. Real status object with no telemetry configured -> UNKNOWN + defer flag.
{
  const status = getQuotaStatus({})
  assert.equal(status.level, 'UNKNOWN', 'no telemetry must resolve UNKNOWN')
  assert.equal(status.deferNonessential, true, 'UNKNOWN sets the Option B defer flag')
  assert.equal(status.canExecute('essential'), true, 'request plane unchanged: essential runs')
  assert.equal(status.canExecute('standard'), true, 'request plane unchanged: standard runs')
  assert.equal(status.canExecute('non_critical'), true, 'request plane unchanged: canExecute still allows (deferral lives in background planes)')
  console.log('1. UNKNOWN status + defer flag + request plane preserved PASS')
}
// 2. Cron deferral mapping per level.
{
  assert.deepEqual(resolveCronDeferral({ level: 'EXCEEDED' }), { skipAll: true, deferred: [] }, 'EXCEEDED keeps the existing skip-all')
  const unknown = resolveCronDeferral({ level: 'UNKNOWN' })
  assert.equal(unknown.skipAll, false, 'UNKNOWN must NOT skip orders/token/returns')
  assert.deepEqual([...unknown.deferred].sort(), [...NONESSENTIAL_CRON_GROUPS].sort(), 'UNKNOWN defers exactly the nonessential groups')
  for (const level of ['NORMAL', 'WARNING', 'THROTTLE', 'SHED']) {
    assert.deepEqual(resolveCronDeferral({ level }), { skipAll: false, deferred: [] }, `${level} defers nothing (Option B is UNKNOWN-only)`)
  }
  for (const group of ['ads_automation', 'ads_snapshot', 'review_coverage', 'top_picks', 'discounts', 'analytics_rebuild']) {
    assert.ok(NONESSENTIAL_CRON_GROUPS.includes(group), `group ${group} is deferrable`)
  }
  console.log('2. cron deferral mapping PASS')
}
// 3. Background job deferral: only promotion_prices, only under UNKNOWN.
{
  assert.equal(isDeferrableJobTask('promotion_prices'), true)
  assert.equal(isDeferrableJobTask('sync_finance'), false, 'finance is never deferrable')
  assert.equal(isDeferrableJobTask('print_label'), false, 'labels are never deferrable')
  assert.equal(isDeferrableJobTask('pull_orders'), false, 'orders are never deferrable')
  assert.equal(shouldDeferJobTask({ level: 'UNKNOWN' }, 'promotion_prices'), true)
  assert.equal(shouldDeferJobTask({ level: 'UNKNOWN' }, 'sync_finance'), false)
  assert.equal(shouldDeferJobTask({ level: 'NORMAL' }, 'promotion_prices'), false, 'no deferral when telemetry is healthy')
  assert.equal(shouldDeferJobTask({ level: 'EXCEEDED' }, 'promotion_prices'), false, 'EXCEEDED is handled by the existing reject path, not Option B')
  console.log('3. job task deferral PASS')
}
console.log('D1 QUOTA UNKNOWN OPTION B TESTS PASSED')
