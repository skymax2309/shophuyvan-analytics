import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { lazadaHistoryStartTime } from '../apps/worker-api/src/routes/marketplace-chat/lazada-bridge-paging.js'
import { createReportBackfillRun } from '../apps/worker-api/src/routes/reports/index.js'

const removed = [
  ['apps/worker-api/src/core/orders/read-core.js', ['hasTrackingSignal']],
  ['apps/worker-api/src/handlers/report-parsers.js', ['extractExcelText']],
  ['apps/worker-api/src/routes/ads/dashboard.js', ['lightweightAdsDecisionRows']],
  ['apps/worker-api/src/routes/marketplace-chat/lazada-bridge-paging.js', ['forceHistory']],
  ['apps/worker-api/src/routes/marketplace-chat/lazada-bridge.js',
    ['collectActionText', 'lazadaContentText', 'messageMedia']],
  ['apps/worker-api/src/routes/reports/index.js',
    ['reportBool', 'reportInt', 'reportMonthToken', 'currentBangkokYearMonth',
      'buildReportBackfillMonths', 'reportTypesForTask', 'hasStoredMonthlyReport',
      'hasExistingMonthlyReportJob', 'insertReportBackfillJob',
      'reportBackfillCandidatesFromCapabilities']]
]

for (const [file, names] of removed) {
  test('private helpers retired without dangling direct calls: ' + file, () => {
    const source = readFileSync(file, 'utf8')
    for (const name of names) {
      assert.equal(source.includes('function ' + name + '('), false, name + ' declared')
      assert.equal(source.includes(name + '('), false, name + ' still called')
    }
  })
}

test('Lazada history start precedence preserved after unused helper removal', () => {
  assert.equal(lazadaHistoryStartTime({ start_time: 1700 }), '1700')
  assert.equal(lazadaHistoryStartTime({ before_time: 1800 }), '1800')
  assert.equal(lazadaHistoryStartTime({ message_start_time: 1900 }), '1900')
  const fallback = lazadaHistoryStartTime({})
  assert.equal(fallback.length, 13)
  assert.equal(Number.isInteger(Number(fallback)), true)
})

test('retired report endpoint rejects backfill without D1 reads or writes', async () => {
  let d1Calls = 0
  const env = { DB: { prepare: () => { d1Calls++; throw Error('Unexpected D1 call') } } }
  const cors = { 'Access-Control-Allow-Origin': '*' }
  const post = await createReportBackfillRun({
    method: 'POST', url: 'https://worker.example/api/reports/backfill-run',
    json: async () => ({ max_jobs: 10, force: true })
  }, env, cors)
  assert.equal(post.status, 410)
  assert.equal((await post.json()).code, 'report_download_retired_to_s2a')
  const get = await createReportBackfillRun({
    method: 'GET', url: 'https://worker.example/api/reports/backfill-run'
  }, env, cors)
  assert.equal(get.status, 405)
  assert.equal(d1Calls, 0)
})

test('public runtime entrypoints preserved in all touched route owners', () => {
  const required = [
    ['apps/worker-api/src/routes/reports/index.js', 'createReportBackfillRun'],
    ['apps/worker-api/src/routes/marketplace-chat/lazada-bridge.js',
      'export async function handleLazadaChatBridge('],
    ['apps/worker-api/src/routes/marketplace-chat/lazada-bridge-paging.js',
      'export async function collectLazadaSessionRows('],
    ['apps/worker-api/src/routes/ads/dashboard.js', 'export async function '],
    ['apps/worker-api/src/core/orders/read-core.js', 'export function ']
  ]
  for (const [file, token] of required) {
    assert.equal(readFileSync(file, 'utf8').includes(token), true, file + ': ' + token)
  }
})
