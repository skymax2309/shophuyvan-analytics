import assert from 'node:assert/strict'
import { createReportBackfillRun } from '../apps/worker-api/src/routes/reports/index.js'
import { handleIncome } from '../apps/worker-api/src/routes/finance/income.js'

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

// ── Test 2: /api/income/shopee/generate-report -> HTTP 410, 0 DB writes
async function testShopeeIncomeGenerateReport() {
  const reqGet = {
    method: 'GET',
    url: 'https://worker.dev/api/income/shopee/generate-report?shop=Shop1&date_from=2026-10-01&date_to=2026-10-15'
  }
  const resGet = await handleIncome(reqGet, env, cors)
  const bodyGet = await resGet.json()
  assert.equal(resGet.status, 410, 'GET /api/income/shopee/generate-report must return HTTP 410')
  assert.equal(bodyGet.status, 'error')
  assert.equal(bodyGet.code, 'report_download_retired_to_s2a')
  console.log('GET /api/income/shopee/generate-report: PASS (HTTP 410, 0 DB writes)')

  const reqPost = {
    method: 'POST',
    url: 'https://worker.dev/api/income/shopee/generate-report',
    json: async () => ({ shop: 'Shop1', date_from: '2026-10-01', date_to: '2026-10-15' })
  }
  const resPost = await handleIncome(reqPost, env, cors)
  const bodyPost = await resPost.json()
  assert.equal(resPost.status, 410, 'POST /api/income/shopee/generate-report must return HTTP 410')
  assert.equal(bodyPost.status, 'error')
  assert.equal(bodyPost.code, 'report_download_retired_to_s2a')
  console.log('POST /api/income/shopee/generate-report: PASS (HTTP 410, 0 DB writes)')

  // Alias /api/income/shopee/income-report/generate
  const reqAlias = {
    method: 'POST',
    url: 'https://worker.dev/api/income/shopee/income-report/generate',
    json: async () => ({ shop: 'Shop1' })
  }
  const resAlias = await handleIncome(reqAlias, env, cors)
  assert.equal(resAlias.status, 410, 'POST alias must return HTTP 410')
  console.log('POST /api/income/shopee/income-report/generate: PASS (HTTP 410)')
}

// ── Test 3: /api/income/shopee/generate-statement -> HTTP 410, 0 DB writes
async function testShopeeIncomeGenerateStatement() {
  const reqGet = {
    method: 'GET',
    url: 'https://worker.dev/api/income/shopee/generate-statement?shop=Shop1&date_from=2026-10-01&date_to=2026-10-15'
  }
  const resGet = await handleIncome(reqGet, env, cors)
  const bodyGet = await resGet.json()
  assert.equal(resGet.status, 410, 'GET /api/income/shopee/generate-statement must return HTTP 410')
  assert.equal(bodyGet.status, 'error')
  assert.equal(bodyGet.code, 'report_download_retired_to_s2a')
  console.log('GET /api/income/shopee/generate-statement: PASS (HTTP 410, 0 DB writes)')

  const reqPost = {
    method: 'POST',
    url: 'https://worker.dev/api/income/shopee/generate-statement',
    json: async () => ({ shop: 'Shop1', date_from: '2026-10-01', date_to: '2026-10-15' })
  }
  const resPost = await handleIncome(reqPost, env, cors)
  const bodyPost = await resPost.json()
  assert.equal(resPost.status, 410, 'POST /api/income/shopee/generate-statement must return HTTP 410')
  assert.equal(bodyPost.status, 'error')
  assert.equal(bodyPost.code, 'report_download_retired_to_s2a')
  console.log('POST /api/income/shopee/generate-statement: PASS (HTTP 410, 0 DB writes)')

  // Alias /api/income/shopee/income-statement/generate
  const reqAliasGet = {
    method: 'GET',
    url: 'https://worker.dev/api/income/shopee/income-statement/generate?shop=Shop1'
  }
  const resAliasGet = await handleIncome(reqAliasGet, env, cors)
  assert.equal(resAliasGet.status, 410, 'GET statement alias must return HTTP 410')
  console.log('GET /api/income/shopee/income-statement/generate: PASS (HTTP 410)')

  const reqAliasPost = {
    method: 'POST',
    url: 'https://worker.dev/api/income/shopee/income-statement/generate',
    json: async () => ({ shop: 'Shop1' })
  }
  const resAliasPost = await handleIncome(reqAliasPost, env, cors)
  assert.equal(resAliasPost.status, 410, 'POST statement alias must return HTTP 410')
  console.log('POST /api/income/shopee/income-statement/generate: PASS (HTTP 410)')
}

async function run() {
  await testBackfillRun()
  await testShopeeIncomeGenerateReport()
  await testShopeeIncomeGenerateStatement()
  console.log('\n========================================')
  console.log('ALL RETIRED REPORT ENDPOINT TESTS PASSED!')
  console.log('========================================')
}

run().catch(err => {
  console.error(err)
  process.exit(1)
})
