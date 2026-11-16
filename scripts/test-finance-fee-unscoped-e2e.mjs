// LOCAL-only real workerd and persisted D1 HTTP regression; all scratch is lifecycle-owned.
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

const repo = fileURLToPath(new URL('..', import.meta.url))
const root = path.resolve(repo, '..')
const runId = 'SHV-FINANCE-UNSCOPED-20261116-HTTP'
const scratch = path.join(root, 'output', 'test-tmp', runId)
const lifecycle = path.join(root, 'tools', 'SHV_TEST_ARTIFACT_LIFECYCLE.ps1')
const evidencePath = path.join(root, 'output', 'evidence', 'engineering-governance',
  'SHV_FINANCE_FEE_UNSCOPED_WORKER_20261116.json')
const checks = []
let worker = null
let logs = ''
let failed = false

function manage(action) {
  const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', lifecycle, '-Action', action]
  if (action !== 'VerifyAll') args.push('-RunId', runId)
  const result = spawnSync('powershell.exe', args, { cwd: root, encoding: 'utf8', timeout: 25000 })
  if (result.status !== 0 || result.error ||
    (action === 'VerifyAll' && !result.stdout.includes('RESIDUE_COUNT=0')))
    throw new Error('LIFECYCLE_' + action + ': ' + String(result.stderr || result.stdout || result.error))
  process.stdout.write(result.stdout)
}
async function portAvailable() {
  const server = net.createServer()
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  const port = server.address().port
  await new Promise(resolve => server.close(resolve))
  return port
}
function check(name, condition, evidence = {}) {
  assert.ok(condition, name + ' ' + JSON.stringify(evidence).slice(0, 650))
  checks.push({ name, pass: true })
  process.stdout.write('PASS ' + name + '\n')
}
async function run() {
  manage('Create')
  const port = await portAvailable()
  const workerFile = path.join(repo, 'scripts', 'test-finance-fee-unscoped-worker.mjs').replace(/\\/g, '/')
  const config = path.join(scratch, 'wrangler.toml')
  fs.writeFileSync(config, [
    'name = "shv-finance-unscoped-e2e-local"',
    'main = "' + workerFile + '"',
    'compatibility_date = "2026-11-01"',
    'send_metrics = false',
    '[[d1_databases]]',
    'binding = "DB"',
    'database_name = "shv-finance-unscoped-test"',
    'database_id = "00000000-0000-0000-0000-000000000002"'
  ].join('\n') + '\n')
  const cli = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
    'npm', 'node_modules', 'wrangler', 'bin', 'wrangler.js')
  assert.ok(fs.existsSync(cli), 'Global Wrangler CLI is missing')
  worker = spawn(process.execPath,
    [cli, 'dev', '--local', '--config', config, '--port', String(port),
      '--persist-to', path.join(scratch, 'state'), '--log-level', 'warn'],
    { cwd: scratch, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: 'true' } })
  worker.stdout.on('data', chunk => { logs = (logs + chunk.toString()).slice(-18000) })
  worker.stderr.on('data', chunk => { logs = (logs + chunk.toString()).slice(-18000) })
  const base = 'http://127.0.0.1:' + port
  async function post(endpoint, payload = {}) {
    const response = await fetch(base + endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    })
    return { status: response.status, data: await response.json() }
  }
  let ready = false
  for (let i = 0; i < 150; i++) {
    if (worker.exitCode !== null) break
    try {
      const res = await post('/init')
      if (res.status === 200 && res.data.initialized) { ready = true; break }
      logs = (logs + '\nINITIALIZATION: ' + JSON.stringify(res).slice(0, 800)).slice(-18000)
    } catch {}
    await delay(200)
  }
  check('actual_workerd_persisted_D1_LOCAL_ready', ready, { logs: logs.slice(-1100) })
  const state = async () => (await post('/state')).data
  const marker = (s, key) => s.pending.find(row => row.scope_key === key)
  const unresolved = 'fee_unresolved:FEE-FIRST-HTTP-1'
  const dated = 'fee_pending:2026-11-15|shopee|scope-shop'
  let r = await post('/write')
  let s = await state()
  check('fee_first_no_order_creates_unresolved_receipt', r.status === 200 &&
    r.data.saved === 1 && marker(s, unresolved)?.generation === 1 &&
    marker(s, unresolved)?.snapshot_date === '' && !marker(s, dated), r)
  r = await post('/write')
  s = await state()
  check('identical_replay_no_dirty_increment', r.status === 200 &&
    marker(s, unresolved)?.generation === 1)
  r = await post('/write', { commission: 6500 })
  s = await state()
  check('changed_orphan_fee_increments_generation', r.status === 200 &&
    marker(s, unresolved)?.generation === 2 && s.fees[0].fee_commission === 6500)
  r = await post('/health')
  check('actual_finance_health_detects_unresolved_as_stale', r.status === 200 &&
    r.data.status === 'stale' &&
    r.data.snapshot_health.stale_reasons.includes('finance_snapshot_dirty_since_rebuild'), r)
  r = await post('/health', { shop: 'other-shop' })
  check('unresolved_marker_respects_shop_isolation', r.status === 200 &&
    r.data.snapshot_health.daily_snapshot_dirty_scopes === 0, r)
  r = await post('/snapshot')
  s = await state()
  check('snapshot_only_does_not_clear_unresolved', r.status === 200 &&
    marker(s, unresolved)?.generation === 2, r)
  r = await post('/observe')
  check('no_order_date_not_eligible_for_cas', r.status === 200 &&
    r.data.observed.length === 0, r)
  r = await post('/ack', { observed: [{ key: unresolved, generation: 2 }] })
  s = await state()
  check('blind_cas_ack_cannot_clear_unresolved', r.status === 200 &&
    r.data.cleared === 0 && marker(s, unresolved)?.generation === 2, r)
  r = await post('/failure', { enabled: true })
  check('local_D1_fee_fail_trigger_active', r.status === 200 && r.data.enabled, r)
  r = await post('/write', { commission: 8100 })
  s = await state()
  check('failed_D1_UPSERT_rolls_back_fee_and_unresolved_marker', r.status === 500 &&
    String(r.data.error).includes('TEST_UNSCOPED_ROLLBACK') &&
    s.fees[0].fee_commission === 6500 && marker(s, unresolved)?.generation === 2, r)
  await post('/failure', { enabled: false })
  r = await post('/resolve', { date: '2026-11-15', shop: 'scope-shop' })
  check('matching_dated_owner_inserted', r.status === 200 && r.data.resolved, r)
  r = await post('/observe')
  const oldObservation = r.data.observed
  check('resolved_order_cas_receipt_eligible', r.status === 200 &&
    oldObservation.length === 1 && oldObservation[0].key === unresolved &&
    oldObservation[0].generation === 2, r)
  r = await post('/observe', { shop: 'different-shop' })
  check('resolved_receipt_wrong_shop_not_visible', r.data.observed.length === 0, r)
  await post('/date-clear', { date: '' })
  r = await post('/write', { commission: 7000 })
  s = await state()
  check('concurrent_fee_change_adds_new_unresolved_generation', r.status === 200 &&
    marker(s, unresolved)?.generation === 3, r)
  await post('/date-clear', { date: '2026-11-15' })
  r = await post('/ack', { observed: oldObservation })
  s = await state()
  check('CAS_stale_ack_leaves_latest_unresolved_pending', r.data.cleared === 0 &&
    marker(s, unresolved)?.generation === 3, r)
  r = await post('/write', { commission: 7600 })
  s = await state()
  check('resolved_fee_changes_mark_dated_scope', r.status === 200 &&
    marker(s, dated)?.generation === 1 && marker(s, unresolved)?.generation === 3, r)
  r = await post('/observe')
  check('read_pending_returns_dated_and_resolved_unscoped_keys', r.status === 200 &&
    r.data.observed.length === 2, r)
  const evidence = {
    status: 'PASS', scope: 'LOCAL_ONLY', workId: 'SHV-FINANCE-FEE-UNSCOPED-20261116',
    runtime: 'real Wrangler workerd and persisted local D1 using actual Finance/Core API writers',
    counts: { total: checks.length, passed: checks.length, failed: 0 },
    checks, noProduction: true, noMarketplaceApi: true, scratchRun: runId
  }
  fs.mkdirSync(path.dirname(evidencePath), { recursive: true })
  fs.writeFileSync(evidencePath, JSON.stringify(evidence, null, 2) + '\n')
  process.stdout.write('WORKER_D1_E2E_PASS=' + checks.length + '/' + checks.length + '\n')
}
try {
  await run()
} catch (error) {
  failed = true
  process.stderr.write('WORKER_D1_E2E_FAILED ' + String(error.stack || error).slice(0, 5000) + '\n')
  process.stderr.write('WORKER_LOG_TAIL ' + logs.slice(-3200) + '\n')
} finally {
  if (worker?.pid) {
    const killed = spawnSync('taskkill', ['/PID', String(worker.pid), '/T', '/F'],
      { windowsHide: true, encoding: 'utf8', timeout: 12000 })
    if (killed.error) { failed = true; process.stderr.write('WORKER_STOP_FAILED: ' + killed.error + '\n') }
  }
  try { manage('Cleanup'); manage('VerifyAll') }
  catch (error) { failed = true; process.stderr.write('CLEANUP_FAILED: ' + error + '\n') }
}
if (failed) process.exitCode = 1
