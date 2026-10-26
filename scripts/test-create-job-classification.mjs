import assert from 'node:assert/strict'
import {
  createJob,
  classifyJobTask,
  OPERATIONAL_TASK_TYPES,
  RETIRED_REPORT_TYPES
} from '../apps/worker-api/src/routes/jobs/index.js'

function makeMockDb(existingJobs = []) {
  let prepareCount = 0
  let bindCount = 0
  let runCount = 0
  let allCount = 0
  const preparedSqls = []
  const boundParams = []

  return {
    getStats() {
      return { prepareCount, bindCount, runCount, allCount, preparedSqls, boundParams }
    },
    resetStats() {
      prepareCount = 0
      bindCount = 0
      runCount = 0
      allCount = 0
      preparedSqls.length = 0
      boundParams.length = 0
    },
    prepare(sql) {
      prepareCount++
      preparedSqls.push(sql)
      return {
        bind(...args) {
          bindCount++
          boundParams.push(args)
          return {
            async run() {
              runCount++
              return { meta: { last_row_id: 9999 } }
            },
            async all() {
              allCount++
              // Check if query is looking for duplicate jobs
              if (sql.includes('SELECT id, status, platform, shop_name, task_type')) {
                const [platform, shop, taskType] = args
                const matched = existingJobs.filter(j =>
                  String(j.platform || '').toLowerCase() === String(platform || '').toLowerCase() &&
                  String(j.shop_name || j.shop || '').toLowerCase() === String(shop || '').toLowerCase() &&
                  String(j.task_type || '').toLowerCase() === String(taskType || '').toLowerCase()
                )
                return { results: matched }
              }
              return { results: existingJobs }
            }
          }
        }
      }
    }
  }
}

const cors = { 'Access-Control-Allow-Origin': '*' }

// ── 1. Unit Tests for classifyJobTask ─────────────────────────────
console.log('Testing classifyJobTask...')

// Explicit retired reports
for (const task of RETIRED_REPORT_TYPES) {
  assert.equal(classifyJobTask({ task_type: task }, {}).kind, 'retired_report', `Failed for task_type: ${task}`)
  assert.equal(classifyJobTask({}, { action_type: task }).kind, 'retired_report', `Failed for action_type: ${task}`)
}

// Operational tasks
for (const task of OPERATIONAL_TASK_TYPES) {
  assert.equal(classifyJobTask({ task_type: task }, {}).kind, 'operational', `Failed for task_type: ${task}`)
  assert.equal(classifyJobTask({}, { action_type: task }).kind, 'operational', `Failed for action_type: ${task}`)
}

// Case C: Ambiguous 'all'
assert.equal(classifyJobTask({ task_type: 'all' }, {}).kind, 'ambiguous')
assert.equal(classifyJobTask({ task_type: 'all' }, { month: 10 }).kind, 'retired_report')

// P0-B-01: Alias shadowing & hidden report checks
assert.equal(classifyJobTask({ task_type: 'pull_orders', taskType: 'legacy_report' }, {}).kind, 'retired_report', 'taskType legacy_report must not be shadowed')
assert.equal(classifyJobTask({}, { task_type: 'sync_finance', taskType: 'report' }).kind, 'retired_report', 'payload taskType report must not be shadowed')
assert.equal(classifyJobTask({ action_type: 'pull_orders', actionType: 'legacy_report' }, {}).kind, 'retired_report', 'actionType legacy_report must not be shadowed')
assert.equal(classifyJobTask({ report_type: 'other' }, { report_type: 'legacy_report' }).kind, 'retired_report', 'report_type in payload must not be shadowed')
assert.equal(classifyJobTask({ task_type: 'pull_orders', taskType: 'sync_finance' }, {}).kind, 'ambiguous', 'Conflicting task aliases must be ambiguous')

// P0-B-03 / CP-M: Report Metadata Guard (dedicated report keys / types / dates)
assert.equal(classifyJobTask({ task_type: 'pull_orders', report_type: 'financial_monthly' }, {}).kind, 'retired_report', 'report_type financial_monthly must trigger retired_report')
assert.equal(classifyJobTask({ task_type: 'pull_orders', reportType: 'financial_monthly' }, {}).kind, 'retired_report', 'reportType financial_monthly must trigger retired_report')
assert.equal(classifyJobTask({ task_type: 'pull_orders' }, { report_type: 'financial_monthly' }).kind, 'retired_report', 'payload report_type must trigger retired_report')
assert.equal(classifyJobTask({ task_type: 'pull_orders' }, { reportType: 'financial_monthly' }).kind, 'retired_report', 'payload reportType must trigger retired_report')
assert.equal(classifyJobTask({ task_type: 'pull_orders', payload: JSON.stringify({ report_type: 'financial_monthly' }) }, {}).kind, 'retired_report', 'stringified payload report_type must trigger retired_report')

assert.equal(classifyJobTask({ task_type: 'pull_orders', report_key: 'income-report-2026' }, {}).kind, 'retired_report', 'body report_key must trigger retired_report')
assert.equal(classifyJobTask({ task_type: 'pull_orders', reportKey: 'income-report-2026' }, {}).kind, 'retired_report', 'body reportKey must trigger retired_report')
assert.equal(classifyJobTask({ task_type: 'pull_orders' }, { report_key: 'income-report-2026' }).kind, 'retired_report', 'payload report_key must trigger retired_report')
assert.equal(classifyJobTask({ task_type: 'pull_orders' }, { reportKey: 'income-report-2026' }).kind, 'retired_report', 'payload reportKey must trigger retired_report')
assert.equal(classifyJobTask({ task_type: 'pull_orders', payload: JSON.stringify({ report_key: 'income-report-2026' }) }, {}).kind, 'retired_report', 'stringified payload report_key must trigger retired_report')

assert.equal(classifyJobTask({ task_type: 'pull_orders', report_month: '2026-10' }, {}).kind, 'retired_report', 'body report_month must trigger retired_report')
assert.equal(classifyJobTask({ task_type: 'pull_orders', reportMonth: '2026-10' }, {}).kind, 'retired_report', 'body reportMonth must trigger retired_report')
assert.equal(classifyJobTask({ task_type: 'pull_orders' }, { report_month: '2026-10' }).kind, 'retired_report', 'payload report_month must trigger retired_report')
assert.equal(classifyJobTask({ task_type: 'pull_orders' }, { reportMonth: '2026-10' }).kind, 'retired_report', 'payload reportMonth must trigger retired_report')

assert.equal(classifyJobTask({ task_type: 'pull_orders', date_field: 'report_date' }, {}).kind, 'retired_report', 'body date_field report_date must trigger retired_report')
assert.equal(classifyJobTask({ task_type: 'pull_orders', dateField: 'report_date' }, {}).kind, 'retired_report', 'body dateField report_date must trigger retired_report')
assert.equal(classifyJobTask({ task_type: 'pull_orders' }, { date_field: 'report_date' }).kind, 'retired_report', 'payload date_field report_date must trigger retired_report')
assert.equal(classifyJobTask({ task_type: 'pull_orders' }, { dateField: 'report_date' }).kind, 'retired_report', 'payload dateField report_date must trigger retired_report')

assert.equal(classifyJobTask({ task_type: 'pull_orders', time_mode: 'month' }, {}).kind, 'retired_report', 'body time_mode month must trigger retired_report')
assert.equal(classifyJobTask({ task_type: 'pull_orders', timeMode: 'month' }, {}).kind, 'retired_report', 'body timeMode month must trigger retired_report')
assert.equal(classifyJobTask({ task_type: 'pull_orders' }, { time_mode: 'month' }).kind, 'retired_report', 'payload time_mode month must trigger retired_report')
assert.equal(classifyJobTask({ task_type: 'pull_orders' }, { timeMode: 'month' }).kind, 'retired_report', 'payload timeMode month must trigger retired_report')

// Falsy/empty report metadata must NOT trigger retired report when operational task is present
assert.equal(classifyJobTask({ task_type: 'pull_orders', report_type: '' }, {}).kind, 'operational', 'empty report_type must be operational')
assert.equal(classifyJobTask({ task_type: 'pull_orders', report_type: null }, {}).kind, 'operational', 'null report_type must be operational')
assert.equal(classifyJobTask({ task_type: 'pull_orders', report_type: false }, {}).kind, 'operational', 'false report_type must be operational')
assert.equal(classifyJobTask({ task_type: 'pull_orders', report_type: 0 }, {}).kind, 'operational', '0 report_type must be operational')
assert.equal(classifyJobTask({ task_type: 'pull_orders', report_type: '0' }, {}).kind, 'operational', '\'0\' string report_type must be operational')
assert.equal(classifyJobTask({ task_type: 'pull_orders', report_type: ' 0 ' }, {}).kind, 'operational', 'whitespace-padded \' 0 \' report_type must be operational')
assert.equal(classifyJobTask({ task_type: 'pull_orders', report_key: '   ' }, {}).kind, 'operational', 'whitespace report_key must be operational')
assert.equal(classifyJobTask({ task_type: 'pull_orders', date_field: 'created_at' }, {}).kind, 'operational', 'date_field created_at must be operational')
assert.equal(classifyJobTask({ task_type: 'pull_orders', date_field: 'create_time' }, {}).kind, 'operational', 'date_field create_time must be operational')
assert.equal(classifyJobTask({ task_type: 'pull_orders', time_mode: 'day' }, {}).kind, 'operational', 'time_mode day must be operational')

// P0-B-02: Month/year operational checks
assert.equal(classifyJobTask({ month: 10, year: 2026 }, { task_type: 'sync_finance' }).kind, 'operational', 'month/year with sync_finance in payload must be operational')
assert.equal(classifyJobTask({ month: 10, action_type: 'print_label' }, {}).kind, 'operational', 'month with print_label action must be operational')
assert.equal(classifyJobTask({ year: 2026 }, { action_type: 'pull_orders' }).kind, 'operational', 'year with pull_orders action must be operational')
assert.equal(classifyJobTask({ month: 10 }, {}).kind, 'retired_report', 'month without operational task must be retired_report')

// Unknown task
assert.equal(classifyJobTask({ task_type: 'unknown_foo_bar' }, {}).kind, 'unsupported')

console.log('classifyJobTask unit tests: PASS')

// ── 2. Integration Tests for createJob ────────────────────────────
async function runIntegrationTests() {
  const db = makeMockDb([])
  const env = { DB: db }

  // ── [Test 1] Case A: sync_finance with user_id admin_huyvan, month 10, from_date (Previously 410 WRONG)
  db.resetStats()
  const reqA = {
    json: async () => ({
      task_type: 'sync_finance',
      user_id: 'admin_huyvan',
      month: 10,
      from_date: '2026-10-01',
      platform: 'shopee',
      shop_name: 'Shop Huy Van'
    })
  }
  const resA = await createJob(reqA, env, cors)
  const bodyA = await resA.json()
  assert.equal(resA.status, 200, 'Case A must return HTTP 200')
  assert.equal(bodyA.status, 'ok', 'Case A status must be ok')
  assert.equal(bodyA.id, 9999, 'Case A must return created job id')
  assert.ok(db.getStats().runCount > 0, 'Case A must execute DB insert')
  console.log('Case A (sync_finance): PASS (HTTP 200, DB write executed)')

  // ── [Test 2] Case B: print_label with user_id admin_huyvan, month 10 (Previously 410 WRONG)
  db.resetStats()
  const reqB = {
    json: async () => ({
      task_type: 'print_label',
      user_id: 'admin_huyvan',
      month: 10,
      platform: 'tiktok',
      shop_name: 'Shop Huy Van'
    })
  }
  const resB = await createJob(reqB, env, cors)
  const bodyB = await resB.json()
  assert.equal(resB.status, 200, 'Case B must return HTTP 200')
  assert.equal(bodyB.status, 'ok', 'Case B status must be ok')
  assert.equal(bodyB.id, 9999, 'Case B must return created job id')
  assert.ok(db.getStats().runCount > 0, 'Case B must execute DB insert')
  console.log('Case B (print_label): PASS (HTTP 200, DB write executed)')

  // ── [Test 3] Case C: task_type=all, user_id=admin, payload={} (Previously 200 WRONG)
  db.resetStats()
  const reqC = {
    json: async () => ({
      task_type: 'all',
      user_id: 'admin',
      payload: {}
    })
  }
  const resC = await createJob(reqC, env, cors)
  const bodyC = await resC.json()
  assert.equal(resC.status, 400, 'Case C must return HTTP 400 for ambiguous task_type=all')
  assert.equal(bodyC.status, 'error', 'Case C status must be error')
  assert.equal(bodyC.code, 'ambiguous_task_type', 'Case C code must be ambiguous_task_type')
  assert.equal(db.getStats().runCount, 0, 'Case C must perform 0 DB writes')
  console.log('Case C (ambiguous task_type=all): PASS (HTTP 400, 0 DB writes)')

  // ── [Test 3.1] P0-B Case 1: body.task_type='all' + payload.action_type='sync_finance' -> HTTP 400, 0 DB writes
  db.resetStats()
  const reqP0B1 = {
    json: async () => ({
      task_type: 'all',
      user_id: 'admin',
      platform: 'shopee',
      shop_name: 'Shop Huy Van',
      payload: { action_type: 'sync_finance' }
    })
  }
  const resP0B1 = await createJob(reqP0B1, env, cors)
  const bodyP0B1 = await resP0B1.json()
  assert.equal(resP0B1.status, 400, 'P0-B Case 1 must return HTTP 400 for task_type=all with action_type')
  assert.equal(bodyP0B1.code, 'ambiguous_task_type', 'P0-B Case 1 code must be ambiguous_task_type')
  assert.equal(db.getStats().runCount, 0, 'P0-B Case 1 must perform 0 DB writes')
  console.log('P0-B Case 1 (all + action_type sync_finance): PASS (HTTP 400, 0 DB writes)')

  // ── [Test 3.2] P0-B Case 2: body.task_type='pull_orders' + payload.action_type='sync_finance' -> HTTP 400, 0 DB writes
  db.resetStats()
  const reqP0B2 = {
    json: async () => ({
      task_type: 'pull_orders',
      user_id: 'admin',
      platform: 'shopee',
      shop_name: 'Shop Huy Van',
      payload: { action_type: 'sync_finance' }
    })
  }
  const resP0B2 = await createJob(reqP0B2, env, cors)
  const bodyP0B2 = await resP0B2.json()
  assert.equal(resP0B2.status, 400, 'P0-B Case 2 must return HTTP 400 for conflicting task and action')
  assert.equal(bodyP0B2.code, 'ambiguous_task_type', 'P0-B Case 2 code must be ambiguous_task_type')
  assert.equal(db.getStats().runCount, 0, 'P0-B Case 2 must perform 0 DB writes')
  console.log('P0-B Case 2 (conflicting pull_orders vs sync_finance): PASS (HTTP 400, 0 DB writes)')

  // ── [Test 3.3] P0-B Case 3: body.task_type='pull_orders' + payload.task_type='legacy_report' + payload.action_type='pull_orders' -> HTTP 410, 0 DB writes
  db.resetStats()
  const reqP0B3 = {
    json: async () => ({
      task_type: 'pull_orders',
      user_id: 'admin',
      platform: 'shopee',
      shop_name: 'Shop Huy Van',
      payload: { task_type: 'legacy_report', action_type: 'pull_orders' }
    })
  }
  const resP0B3 = await createJob(reqP0B3, env, cors)
  const bodyP0B3 = await resP0B3.json()
  assert.equal(resP0B3.status, 410, 'P0-B Case 3 must return HTTP 410 for nested legacy_report')
  assert.equal(bodyP0B3.code, 'report_download_retired_to_s2a', 'P0-B Case 3 code must be report_download_retired_to_s2a')
  assert.equal(db.getStats().runCount, 0, 'P0-B Case 3 must perform 0 DB writes')
  console.log('P0-B Case 3 (nested legacy_report intercepted): PASS (HTTP 410, 0 DB writes)')

  // ── [Test 3.4] P0-B-01: body alias shadowing taskType=legacy_report -> HTTP 410, 0 DB writes
  db.resetStats()
  const reqAliasShadow = {
    json: async () => ({
      task_type: 'pull_orders',
      taskType: 'legacy_report',
      user_id: 'admin',
      platform: 'shopee',
      shop_name: 'Shop Huy Van'
    })
  }
  const resAliasShadow = await createJob(reqAliasShadow, env, cors)
  const bodyAliasShadow = await resAliasShadow.json()
  assert.equal(resAliasShadow.status, 410, 'Alias shadowing legacy_report must return HTTP 410')
  assert.equal(bodyAliasShadow.code, 'report_download_retired_to_s2a')
  assert.equal(db.getStats().runCount, 0, 'Alias shadowing legacy_report must perform 0 DB writes')
  console.log('P0-B-01 (alias shadowing legacy_report intercepted): PASS (HTTP 410, 0 DB writes)')

  // ── [Test 3.5] P0-B-01: conflicting task aliases pull_orders vs sync_finance -> HTTP 400, 0 DB writes
  db.resetStats()
  const reqAliasConflict = {
    json: async () => ({
      task_type: 'pull_orders',
      taskType: 'sync_finance',
      user_id: 'admin',
      platform: 'shopee',
      shop_name: 'Shop Huy Van'
    })
  }
  const resAliasConflict = await createJob(reqAliasConflict, env, cors)
  const bodyAliasConflict = await resAliasConflict.json()
  assert.equal(resAliasConflict.status, 400, 'Conflicting task aliases must return HTTP 400')
  assert.equal(bodyAliasConflict.code, 'ambiguous_task_type')
  assert.equal(db.getStats().runCount, 0, 'Conflicting task aliases must perform 0 DB writes')
  console.log('P0-B-01 (conflicting task aliases rejected): PASS (HTTP 400, 0 DB writes)')

  // ── [Test 3.6] P0-B-02: month/year with sync_finance in payload -> HTTP 200, 1 DB insert
  db.resetStats()
  const reqMonthSyncFinance = {
    json: async () => ({
      month: 10,
      year: 2026,
      platform: 'shopee',
      shop_name: 'Shop Huy Van',
      payload: { task_type: 'sync_finance' }
    })
  }
  const resMonthSync = await createJob(reqMonthSyncFinance, env, cors)
  const bodyMonthSync = await resMonthSync.json()
  assert.equal(resMonthSync.status, 200, 'month/year with sync_finance payload must return HTTP 200')
  assert.equal(bodyMonthSync.status, 'ok')
  assert.equal(db.getStats().runCount, 1, 'must perform 1 DB insert')
  const insertSyncIdx = db.getStats().preparedSqls.findIndex(sql => sql.includes('INSERT INTO jobs'))
  assert.equal(db.getStats().boundParams[insertSyncIdx][6], 'sync_finance', 'DB task_type column must be sync_finance')
  console.log('P0-B-02 (month/year with sync_finance payload): PASS (HTTP 200, 1 DB insert, task_type=sync_finance)')

  // ── [Test 3.7] P0-B-02: month with print_label action -> HTTP 200, 1 DB insert
  db.resetStats()
  const reqMonthPrintLabel = {
    json: async () => ({
      month: 10,
      action_type: 'print_label',
      platform: 'tiktok',
      shop_name: 'Shop Huy Van'
    })
  }
  const resMonthPrint = await createJob(reqMonthPrintLabel, env, cors)
  const bodyMonthPrint = await resMonthPrint.json()
  assert.equal(resMonthPrint.status, 200, 'month with print_label action must return HTTP 200')
  assert.equal(bodyMonthPrint.status, 'ok')
  assert.equal(db.getStats().runCount, 1, 'must perform 1 DB insert')
  const insertPrintIdx = db.getStats().preparedSqls.findIndex(sql => sql.includes('INSERT INTO jobs'))
  assert.equal(db.getStats().boundParams[insertPrintIdx][6], 'print_label', 'DB task_type column must be print_label')
  console.log('P0-B-02 (month with print_label action): PASS (HTTP 200, 1 DB insert, task_type=print_label)')

  // ── [Test 3.8] P0-B-02: year with pull_orders action in payload -> HTTP 200, 1 DB insert
  db.resetStats()
  const reqYearPullOrders = {
    json: async () => ({
      year: 2026,
      platform: 'shopee',
      shop_name: 'Shop Huy Van',
      payload: { action_type: 'pull_orders' }
    })
  }
  const resYearPull = await createJob(reqYearPullOrders, env, cors)
  const bodyYearPull = await resYearPull.json()
  assert.equal(resYearPull.status, 200, 'year with pull_orders action must return HTTP 200')
  assert.equal(bodyYearPull.status, 'ok')
  assert.equal(db.getStats().runCount, 1, 'must perform 1 DB insert')
  const insertPullIdx = db.getStats().preparedSqls.findIndex(sql => sql.includes('INSERT INTO jobs'))
  assert.equal(db.getStats().boundParams[insertPullIdx][6], 'pull_orders', 'DB task_type column must be pull_orders')
  console.log('P0-B-02 (year with pull_orders action in payload): PASS (HTTP 200, 1 DB insert, task_type=pull_orders)')

  // ── [Test 3.9] CP-M: body report_type financial_monthly -> HTTP 410, 0 DB writes
  db.resetStats()
  const reqReportType = {
    json: async () => ({
      task_type: 'pull_orders',
      report_type: 'financial_monthly',
      platform: 'shopee',
      shop_name: 'Shop Huy Van'
    })
  }
  const resReportType = await createJob(reqReportType, env, cors)
  const bodyReportType = await resReportType.json()
  assert.equal(resReportType.status, 410, 'report_type financial_monthly must return HTTP 410')
  assert.equal(bodyReportType.code, 'report_download_retired_to_s2a')
  assert.equal(db.getStats().runCount, 0, 'report_type financial_monthly must perform 0 DB writes')
  console.log('CP-M (report_type financial_monthly intercepted): PASS (HTTP 410, 0 DB writes)')

  // ── [Test 3.10] CP-M: body report_key income-report-2026 -> HTTP 410, 0 DB writes
  db.resetStats()
  const reqReportKey = {
    json: async () => ({
      task_type: 'pull_orders',
      report_key: 'income-report-2026',
      platform: 'shopee',
      shop_name: 'Shop Huy Van'
    })
  }
  const resReportKey = await createJob(reqReportKey, env, cors)
  const bodyReportKey = await resReportKey.json()
  assert.equal(resReportKey.status, 410, 'body report_key must return HTTP 410')
  assert.equal(bodyReportKey.code, 'report_download_retired_to_s2a')
  assert.equal(db.getStats().runCount, 0, 'body report_key must perform 0 DB writes')
  console.log('CP-M (body report_key income-report-2026 intercepted): PASS (HTTP 410, 0 DB writes)')

  // ── [Test 3.11] CP-M: stringified payload report_key -> HTTP 410, 0 DB writes
  db.resetStats()
  const reqStrPayload = {
    json: async () => ({
      task_type: 'pull_orders',
      platform: 'shopee',
      shop_name: 'Shop Huy Van',
      payload: JSON.stringify({ report_key: 'income-report-2026' })
    })
  }
  const resStrPayload = await createJob(reqStrPayload, env, cors)
  const bodyStrPayload = await resStrPayload.json()
  assert.equal(resStrPayload.status, 410, 'stringified payload report_key must return HTTP 410')
  assert.equal(bodyStrPayload.code, 'report_download_retired_to_s2a')
  assert.equal(db.getStats().runCount, 0, 'stringified payload report_key must perform 0 DB writes')
  console.log('CP-M (stringified payload report_key intercepted): PASS (HTTP 410, 0 DB writes)')

  // ── [Test 3.12] CP-M: empty/falsy report metadata with valid operational task -> HTTP 200, 1 DB insert
  db.resetStats()
  const reqFalsyReportMeta = {
    json: async () => ({
      task_type: 'pull_orders',
      report_type: '',
      report_key: '   ',
      date_field: 'created_at',
      time_mode: 'day',
      platform: 'shopee',
      shop_name: 'Shop Huy Van'
    })
  }
  const resFalsyReportMeta = await createJob(reqFalsyReportMeta, env, cors)
  const bodyFalsyReportMeta = await resFalsyReportMeta.json()
  assert.equal(resFalsyReportMeta.status, 200, 'empty report metadata must return HTTP 200 for operational task')
  assert.equal(bodyFalsyReportMeta.status, 'ok')
  assert.equal(db.getStats().runCount, 1, 'must perform 1 DB insert')
  console.log('CP-M (falsy report metadata preserved as operational): PASS (HTTP 200, 1 DB insert)')

  // ── [Test 4] Case D: explicit retired report (legacy_report) -> HTTP 410
  db.resetStats()
  const reqD1 = {
    json: async () => ({
      task_type: 'legacy_report',
      platform: 'shopee',
      shop_name: 'Shop Huy Van'
    })
  }
  const resD1 = await createJob(reqD1, env, cors)
  const bodyD1 = await resD1.json()
  assert.equal(resD1.status, 410, 'Case D1 must return HTTP 410')
  assert.equal(bodyD1.code, 'report_download_retired_to_s2a')
  assert.equal(db.getStats().runCount, 0, 'Case D1 must perform 0 DB writes')

  const reqD2 = {
    json: async () => ({
      task_type: 'report',
      payload: { action_type: 'report' }
    })
  }
  const resD2 = await createJob(reqD2, env, cors)
  assert.equal(resD2.status, 410, 'Case D2 must return HTTP 410')
  assert.equal(db.getStats().runCount, 0, 'Case D2 must perform 0 DB writes')
  console.log('Case D (explicit report retired): PASS (HTTP 410, 0 DB writes)')

  // ── [Test 5] Legacy all report with month/year -> HTTP 410
  db.resetStats()
  const reqLegacyReportMonth = {
    json: async () => ({
      task_type: 'all',
      month: 10,
      year: 2026,
      platform: 'shopee',
      shop_name: 'Shop Huy Van'
    })
  }
  const resLegacyReport = await createJob(reqLegacyReportMonth, env, cors)
  assert.equal(resLegacyReport.status, 410, 'Legacy report month must return HTTP 410')
  assert.equal(db.getStats().runCount, 0, 'Legacy report month must perform 0 DB writes')
  console.log('Case Legacy Report Month: PASS (HTTP 410, 0 DB writes)')

  // ── [Test 6] Other legitimate operational jobs
  const operationalJobs = [
    { task_type: 'pull_orders', platform: 'shopee', shop_name: 'Shop 1' },
    { task_type: 'push_inventory', platform: 'tiktok', shop_name: 'Shop 2' },
    { task_type: 'refresh_status', platform: 'shopee', shop_name: 'Shop 1' },
    { task_type: 'refresh_tracking', platform: 'lazada', shop_name: 'Shop 3' },
    { task_type: 'sync_detail', platform: 'shopee', shop_name: 'Shop 1' },
    { task_type: 'retry_label', platform: 'tiktok', shop_name: 'Shop 2' },
    { task_type: 'buyer_cancellation_decide', platform: 'shopee', shop_name: 'Shop 1' },
    { task_type: 'promotion_prices', platform: 'shopee', shop_name: 'Shop 1' }
  ]

  for (const job of operationalJobs) {
    db.resetStats()
    const req = { json: async () => job }
    const res = await createJob(req, env, cors)
    assert.equal(res.status, 200, `Operational job ${job.task_type} must return HTTP 200`)
    assert.equal(db.getStats().runCount, 1, `Operational job ${job.task_type} must insert 1 row`)
    const insertIdx = db.getStats().preparedSqls.findIndex(sql => sql.includes('INSERT INTO jobs'))
    const bound = db.getStats().boundParams[insertIdx]
    assert.equal(bound[6], job.task_type, `Inserted task_type must be ${job.task_type}`)
    assert.notEqual(bound[6], 'all', 'Inserted task_type must never be all')
  }
  console.log('All 8 operational jobs: PASS (HTTP 200, DB write executed)')

  // ── [Test 7] Job deduplication
  const dedupDb = makeMockDb([{
    id: 8888,
    status: 'queued',
    platform: 'shopee',
    shop_name: 'Shop Huy Van',
    task_type: 'pull_orders',
    payload: JSON.stringify({ action_type: 'pull_orders', from: '2026-10-01', to: '2026-10-02' })
  }])
  const dedupEnv = { DB: dedupDb }
  const reqDedup = {
    json: async () => ({
      task_type: 'pull_orders',
      platform: 'shopee',
      shop_name: 'Shop Huy Van',
      payload: { action_type: 'pull_orders', from: '2026-10-01', to: '2026-10-02' }
    })
  }
  const resDedup = await createJob(reqDedup, dedupEnv, cors)
  const bodyDedup = await resDedup.json()
  assert.equal(resDedup.status, 200, 'Deduplicated job must return HTTP 200')
  assert.equal(bodyDedup.deduped, true, 'Response must indicate deduped: true')
  assert.equal(bodyDedup.id, 8888, 'Response must return existing job id')
  assert.equal(dedupDb.getStats().runCount, 0, 'Deduplication must perform 0 INSERT writes')
  console.log('Job deduplication: PASS (deduped: true, 0 INSERT writes)')

  // ── [Test 8] Unknown / unsupported task -> HTTP 400, 0 DB writes
  db.resetStats()
  const reqUnknown = {
    json: async () => ({
      task_type: 'totally_unsupported_task_xyz',
      platform: 'shopee',
      shop_name: 'Shop 1'
    })
  }
  const resUnknown = await createJob(reqUnknown, env, cors)
  assert.equal(resUnknown.status, 400, 'Unknown task must return HTTP 400')
  assert.equal(db.getStats().runCount, 0, 'Unknown task must perform 0 DB writes')
  console.log('Unknown task: PASS (HTTP 400, 0 DB writes)')

  console.log('\n========================================')
  console.log('ALL CREATE_JOB CLASSIFICATION TESTS PASSED!')
  console.log('========================================')
}

runIntegrationTests().catch(err => {
  console.error('Test failed:', err)
  process.exit(1)
})
