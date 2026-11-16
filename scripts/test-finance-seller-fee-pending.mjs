// Scoped LOCAL_ONLY acceptance: real Wrangler workerd + persisted LOCAL D1.
// The durable source harness is test-finance-seller-fee-pending-worker.mjs.
// Scratch config, D1 and build artifacts are removed in a lifecycle finally block.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

const repo = fileURLToPath(new URL('..', import.meta.url))
const root = path.resolve(repo, '..')
const runId = 'SHV-FINANCE-SELLER-20261116-B'
const scratch = path.join(root, 'output', 'test-tmp', runId)
const lifecycle = path.join(root, 'tools', 'SHV_TEST_ARTIFACT_LIFECYCLE.ps1')
const resultFile = path.join(root, 'output', 'evidence', 'engineering-governance',
  'SHV_FINANCE_SELLER_FEE_PENDING_WORKER_20261116.json')
const workId = 'SHV-FINANCE-SELLER-FEE-PENDING-20261116'
const checks = []
let worker = null
let logs = ''
function lifecyclePhase(action) {
  const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', lifecycle, '-Action', action]
  if (action !== 'VerifyAll') args.push('-RunId', runId)
  const result = spawnSync('powershell.exe', args, { cwd: root, encoding: 'utf8', timeout: 25000 })
  if (result.status !== 0 || result.error)
    throw new Error('LIFECYCLE_' + action + ': ' + String(result.stderr || result.error || '').slice(-1200))
  if (action === 'VerifyAll' &&
    (!result.stdout.includes('RESIDUE_COUNT=0') || !result.stdout.includes('TEST_ARTIFACT_GATE=PASS')))
    throw new Error('TEST_RESIDUE_NOT_ZERO: ' + result.stdout)
  process.stdout.write(result.stdout)
}
async function freePort() {
  const listener = net.createServer()
  await new Promise((resolve, reject) => {
    listener.once('error', reject)
    listener.listen(0, '127.0.0.1', resolve)
  })
  const port = listener.address().port
  await new Promise(resolve => listener.close(resolve))
  return port
}
function check(name, predicate, details = {}) {
  assert.ok(predicate, name + ': ' + JSON.stringify(details).slice(0, 700))
  checks.push({ name, pass: true, details })
  process.stdout.write('PASS ' + name + '\n')
}
async function main() {
  lifecyclePhase('Create')
  const port = await freePort()
  const mainFile = path.join(repo, 'scripts', 'test-finance-seller-fee-pending-worker.mjs')
    .replace(/\\/g, '/')
  const config = path.join(scratch, 'wrangler.toml')
  fs.writeFileSync(config, [
    'name = "shv-finance-seller-local-e2e"',
    'main = "' + mainFile + '"',
    'compatibility_date = "2026-11-01"',
    'send_metrics = false',
    '[[d1_databases]]',
    'binding = "DB"',
    'database_name = "shv-finance-seller-test"',
    'database_id = "00000000-0000-0000-0000-000000000001"'
  ].join('\n') + '\n', 'utf8')
  const wrangler = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
    'npm', 'node_modules', 'wrangler', 'bin', 'wrangler.js')
  assert.ok(fs.existsSync(wrangler), 'wrangler global CLI missing')
  worker = spawn(process.execPath,
    [wrangler, 'dev', '--local', '--config', config, '--port', String(port),
      '--persist-to', path.join(scratch, 'state'), '--log-level', 'warn'],
    { cwd: scratch, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: 'true' } })
  worker.stdout.on('data', chunk => { logs = (logs + chunk.toString()).slice(-15000) })
  worker.stderr.on('data', chunk => { logs = (logs + chunk.toString()).slice(-15000) })
  const base = 'http://127.0.0.1:' + port
  async function post(endpoint, body = {}) {
    const response = await fetch(base + endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })
    const parsed = await response.json()
    return { http: response.status, data: parsed }
  }
  let ready = false
  for (let i = 0; i < 160; i += 1) {
    if (worker.exitCode !== null) break
    try {
      const res = await post('/init')
      if (res.http === 200 && res.data.ready) { ready = true; break }
      logs = (logs + '\nINIT_ERROR: ' + JSON.stringify(res).slice(0, 800)).slice(-15000)
    } catch {}
    await delay(200)
  }
  check('real_workerd_LOCAL_D1_ready', ready, { log: ready ? '' : logs.slice(-1400) })
  const state = async () => (await post('/state')).data
  const pending = (s, platform) => s.pending.find(row =>
    row.scope_key === 'fee_pending:2026-11-15|' + platform + '|' +
      (platform === 'shopee' ? 'khogiadungcona' : 'shop-tiktok'))
  const fee = (s, orderId) => s.fees.find(row => row.order_id === orderId)
  let s = await state()
  check('seeded_no_fee_no_marker', s.fees.length === 0 && s.pending.length === 0)

  let r = await post('/shopee')
  s = await state()
  check('shopee_first_fee_and_marker_atomic', r.http === 200 &&
    fee(s, 'SHV-SC-SHP-1')?.fee_commission === 5000 && pending(s, 'shopee')?.generation === 1, r)
  r = await post('/shopee')
  s = await state()
  check('shopee_exact_replay_no_dirty_writes', r.http === 200 && pending(s, 'shopee')?.generation === 1)
  r = await post('/shopee', { fee: 6500, actual: 88000 })
  s = await state()
  check('shopee_changed_fee_generation_two', r.http === 200 &&
    fee(s, 'SHV-SC-SHP-1')?.fee_commission === 6500 && pending(s, 'shopee')?.generation === 2, r)
  r = await post('/shopee', { fee: 50, confidence: 'estimated' })
  s = await state()
  check('shopee_preserves_confirmed_source', r.data.finance_status === 'preserved_confirmed' &&
    fee(s, 'SHV-SC-SHP-1')?.fee_commission === 6500 && pending(s, 'shopee')?.generation === 2, r)
  r = await post('/shopee', { missing: true })
  s = await state()
  check('shopee_finance_detail_missing_skips_write', r.data.finance_detail_missing === true &&
    pending(s, 'shopee')?.generation === 2, r)
  r = await post('/shopee', { shop: 'unowned-shop' })
  s = await state()
  check('shopee_wrong_shop_fail_closed', r.data.error === 'order_shop_mismatch' &&
    pending(s, 'shopee')?.generation === 2, r)
  r = await post('/shopee', { orderId: 'SHV-SC-SHP-NODATE' })
  s = await state()
  check('shopee_no_date_cannot_claim_fresh', r.http === 500 &&
    !fee(s, 'SHV-SC-SHP-NODATE') && pending(s, 'shopee')?.generation === 2, r)

  r = await post('/tiktok')
  s = await state()
  check('tiktok_actual_upsert_first_mark', r.http === 200 && r.data.status === 'ok' &&
    fee(s, 'SHV-SC-TTK-1')?.fee_commission === 1200 && pending(s, 'tiktok')?.generation === 1, r)
  r = await post('/tiktok')
  s = await state()
  check('tiktok_same_fee_no_new_dirty', r.http === 200 && pending(s, 'tiktok')?.generation === 1, r)
  r = await post('/tiktok', { fee: 1400, actual: 42000 })
  s = await state()
  check('tiktok_changed_fee_generation_two', r.http === 200 &&
    fee(s, 'SHV-SC-TTK-1')?.fee_commission === 1400 && pending(s, 'tiktok')?.generation === 2, r)
  r = await post('/tiktok', { shop: 'wrong-shop' })
  s = await state()
  check('tiktok_wrong_shop_fail_closed', r.data.error === 'order_shop_mismatch' &&
    pending(s, 'tiktok')?.generation === 2, r)
  r = await post('/tiktok', { orderId: 'SHV-SC-TTK-NODATE' })
  check('tiktok_existing_no_date_blocked', r.data.error === 'finance_fee_scope_unresolved', r)
  r = await post('/tiktok', { orderId: 'SHV-SC-TTK-NOORDER', date: '' })
  check('tiktok_no_order_missing_date_blocked', r.data.error === 'finance_fee_scope_unresolved', r)
  r = await post('/tiktok', { orderId: 'SHV-SC-TTK-NOORDER', date: '2026-11-15', shop: '' })
  check('tiktok_no_order_missing_shop_blocked', r.data.error === 'finance_fee_scope_unresolved', r)

  r = await post('/snapshot')
  s = await state()
  check('snapshot_only_cannot_ack_seller_fee_pending', r.http === 200 &&
    pending(s, 'shopee')?.generation === 2 && pending(s, 'tiktok')?.generation === 2, r)
  const observedResult = await post('/observe')
  const observed = observedResult.data.observed
  check('captured_fee_pending_generation_CAS', observedResult.http === 200 &&
    observed.length === 2, observedResult)
  r = await post('/tiktok', { fee: 1600, actual: 40000 })
  s = await state()
  check('tiktok_race_new_generation_preserved_before_ack', r.http === 200 &&
    pending(s, 'tiktok')?.generation === 3, r)
  r = await post('/ack', { observed })
  s = await state()
  check('CAS_ACK_clears_only_observed_generation', r.http === 200 &&
    pending(s, 'shopee') === undefined && pending(s, 'tiktok')?.generation === 3, r)
  r = await post('/failure', { enable: true })
  check('failure_trigger_enabled_in_D1_LOCAL', r.http === 200 && r.data.enabled, r)
  const beforeFailure = await state()
  r = await post('/tiktok', { fee: 1900, actual: 38000 })
  s = await state()
  check('D1_transaction_failure_rolls_back_fee_and_marker', r.http === 500 &&
    String(r.data.error).includes('TEST_FEE_WRITE_FAILED') &&
    fee(s, 'SHV-SC-TTK-1')?.fee_commission === fee(beforeFailure, 'SHV-SC-TTK-1')?.fee_commission &&
    pending(s, 'tiktok')?.generation === pending(beforeFailure, 'tiktok')?.generation, r)
  r = await post('/failure', { enable: false })
  check('failure_trigger_removed', r.http === 200 && !r.data.enabled, r)
  r = await post('/tiktok', { orderId: 'SHV-SC-TTK-NEW-1',
    shop: 'shop-tiktok', date: '2026-11-15 09:00:00' })
  s = await state()
  check('tiktok_fee_arrives_before_order_with_explicit_scope', r.http === 200 &&
    r.data.status === 'ok' &&
    fee(s, 'SHV-SC-TTK-NEW-1')?.fee_commission === 1200 &&
    s.orders.find(row => row.order_id === 'SHV-SC-TTK-NEW-1')?.order_date.startsWith('2026-11-15') &&
    pending(s, 'tiktok')?.generation === 4, r)
  r = await post('/collision')
  check('cross_shop_fee_owner_collision_fixture', r.http === 200 && r.data.collisionSeeded, r)
  r = await post('/tiktok', { orderId: 'SHV-SC-TTK-OTHER',
    shop: 'other-shop', date: '2026-11-15 09:00:00' })
  s = await state()
  check('tiktok_existing_fee_owner_collision_fail_closed', r.http === 500 &&
    String(r.data.error).includes('ORDER_ID_OWNER_CONFLICT') &&
    !s.pending.some(row => row.scope_key === 'fee_pending:2026-11-15|tiktok|other-shop'), r)
  const evidence = {
    status: 'PASS', scope: 'LOCAL_ONLY', workId, runtime: 'real Cloudflare workerd Wrangler local + persisted D1',
    counts: { total: checks.length, passed: checks.length, failed: 0 },
    checks, noVendorApi: true, noProduction: true,
    scratchRun: runId
  }
  fs.mkdirSync(path.dirname(resultFile), { recursive: true })
  fs.writeFileSync(resultFile, JSON.stringify(evidence, null, 2) + '\n')
  process.stdout.write('WORKER_D1_E2E_PASS=' + checks.length + '/' + checks.length + '\n')
}
let failed = false
try {
  await main()
} catch (err) {
  failed = true
  process.stderr.write('WORKER_D1_E2E_FAILED ' + String(err.stack || err).slice(0, 6000) + '\n')
  process.stderr.write('WORKER_LOG_TAIL ' + logs.slice(-3000) + '\n')
} finally {
  if (worker && worker.pid) {
    const result = spawnSync('taskkill', ['/PID', String(worker.pid), '/T', '/F'],
      { windowsHide: true, encoding: 'utf8', timeout: 12000 })
    if (result.error) {
      process.stderr.write('WORKER_CLEANUP_ERROR ' + String(result.error) + '\n')
      failed = true
    }
  }
  try { lifecyclePhase('Cleanup'); lifecyclePhase('VerifyAll') }
  catch (err) { failed = true; process.stderr.write('TEST_RESIDUE_FAIL ' + String(err) + '\n') }
}
if (failed) process.exitCode = 1
