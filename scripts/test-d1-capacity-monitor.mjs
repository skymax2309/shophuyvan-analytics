import assert from 'node:assert/strict'
import {
  buildD1CapacityReport,
  D1_CAPACITY_LIMITS,
  D1_LIMITS_SOURCE
} from '../apps/worker-api/src/core/operations/d1-capacity-monitor.js'
import { handleMaintenance } from '../apps/worker-api/src/routes/maintenance/index.js'
import { writeJson } from './test-output.mjs'

{
  const report = buildD1CapacityReport({
    now: new Date('2026-07-04T06:00:00.000Z'),
    plan: 'free',
    size_bytes: '100mb'
  })

  assert.equal(report.status, 'ok')
  assert.equal(report.alert_level, 'ok')
  assert.equal(report.limit_bytes, D1_CAPACITY_LIMITS.free.database_size_bytes)
  assert.equal(report.usage_percent, 20)
  assert.equal(report.cloudflare_limits_source, D1_LIMITS_SOURCE)
}

{
  const report = buildD1CapacityReport({
    plan: 'free',
    size_bytes: '400mb'
  })

  assert.equal(report.alert_level, 'warning')
  assert.equal(report.actions.includes('run_d1_retention_dry_run'), true)
}

{
  const report = buildD1CapacityReport({
    plan: 'free',
    size_bytes: '455mb'
  })

  assert.equal(report.alert_level, 'critical')
  assert.equal(report.actions.includes('run_d1_retention_now'), true)
}

{
  const report = buildD1CapacityReport({
    plan: 'free',
    size_bytes: '492mb'
  })

  assert.equal(report.alert_level, 'blocked')
  assert.equal(report.actions.includes('pause_non_critical_bulk_writes'), true)
}

{
  const report = buildD1CapacityReport({
    plan: 'paid',
    size_bytes: '2gb'
  })

  assert.equal(report.alert_level, 'ok')
  assert.equal(report.limit_bytes, D1_CAPACITY_LIMITS.paid.database_size_bytes)
  assert.equal(report.usage_percent, 20)
}

{
  const report = buildD1CapacityReport({
    size_bytes: '700mb',
    limit_bytes: '1gb'
  })

  assert.equal(report.plan, 'free')
  assert.equal(report.plan_source, 'default_free')
  assert.equal(report.limit_bytes, 1000 * 1000 * 1000)
  assert.equal(report.alert_level, 'ok')
}

{
  const report = buildD1CapacityReport({})

  assert.equal(report.status, 'unknown')
  assert.equal(report.size_bytes, null)
  assert.equal(report.actions.includes('measure_d1_size'), true)
}

{
  const request = new Request('https://worker.local/api/maintenance/d1-capacity-status?size_mb=455&plan=free', {
    headers: { 'X-Maintenance-Token': 'secret' }
  })
  const response = await handleMaintenance(request, { D1_RETENTION_RUN_TOKEN: 'secret' }, {}, null)
  const body = await response.json()

  assert.equal(response.status, 200)
  assert.equal(body.ok, true)
  assert.equal(body.source, 'query')
  assert.equal(body.alert_level, 'critical')
}

{
  const request = new Request('https://worker.local/api/maintenance/d1-capacity-status', {
    headers: { 'X-Maintenance-Token': 'secret' }
  })
  const response = await handleMaintenance(request, {
    D1_RETENTION_RUN_TOKEN: 'secret',
    D1_DATABASE_SIZE_BYTES: '492mb',
    D1_CAPACITY_PLAN: 'free'
  }, {}, null)
  const body = await response.json()

  assert.equal(response.status, 200)
  assert.equal(body.source, 'env')
  assert.equal(body.alert_level, 'blocked')
}

writeJson({
  ok: true,
  cases: [
    'reports_ok_warning_critical_blocked_for_free_plan',
    'uses_paid_limit_when_configured',
    'supports_custom_limit_override',
    'returns_unknown_when_size_missing',
    'maintenance_route_accepts_query_and_env_size'
  ]
})
