import assert from 'node:assert/strict'
import { createReportBackfillRun } from '../apps/worker-api/src/routes/reports/index.js'

console.log('Testing retired report generation endpoints...')

const cors = { 'Access-Control-Allow-Origin': '*' }
const fakeDb = {
  prepare() {
    throw new Error('UNEXPECTED_DB_CALL: Retired routes must make 0 DB writes!')
  }
}
const env = { DB: fakeDb }

// ── Test 1: POST /api/reports/backfill-run -> HTTP 410, 0 DB writes
async function testBackfillRun() {
  const reqPost = {
    method: 'POST',
    url: 'https://worker.dev/api/reports/backfill-run',
    json: async () => ({ max_jobs: 5, force: true, platform: 'shopee' })
  }
  const res = await createReportBackfillRun(reqPost, env, cors)
  const body = await res.json()
  assert.equal(res.status, 410, 'POST /api/reports/backfill-run must return HTTP 410')
  assert.equal(body.status, 'error')
  assert.equal(body.code, 'report_download_retired_to_s2a')
  console.log('POST /api/reports/backfill-run: PASS (HTTP 410, 0 DB writes)')

  // Method not allowed check
  const reqGet = { method: 'GET', url: 'https://worker.dev/api/reports/backfill-run' }
  const resGet = await createReportBackfillRun(reqGet, env, cors)
  assert.equal(resGet.status, 405, 'GET /api/reports/backfill-run must return 405')
  console.log('GET /api/reports/backfill-run: PASS (HTTP 405)')
}

async function run() {
  await testBackfillRun()
  console.log('\n========================================')
  console.log('ALL RETIRED REPORT ENDPOINT TESTS PASSED!')
  console.log('========================================')
}

run().catch(err => {
  console.error(err)
  process.exit(1)
})
