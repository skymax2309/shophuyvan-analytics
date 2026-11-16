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
const runId = 'SHV-FINANCE-LEGACY-20261116-HTTP'
const scratch = path.join(root, 'output', 'test-tmp', runId)
const lifecycle = path.join(root, 'tools', 'SHV_TEST_ARTIFACT_LIFECYCLE.ps1')
const evidencePath = path.join(root, 'output', 'evidence', 'engineering-governance',
  'SHV_FINANCE_LEGACY_FEE_BACKFILL_WORKER_20261116.json')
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
  const workerFile = path.join(repo, 'scripts', 'test-finance-legacy-fee-backfill-worker.mjs').replace(/\\/g, '/')
  const config = path.join(scratch, 'wrangler.toml')
  fs.writeFileSync(config, [
    'name = "shv-finance-legacy-backfill-local"',
    'main = "' + workerFile + '"',
    'compatibility_date = "2026-11-01"',
    'send_metrics = false',
    '[[d1_databases]]',
    'binding = "DB"',
    'database_name = "shv-finance-legacy-backfill-test"',
    'database_id = "00000000-0000-0000-0000-000000000003"'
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

  const historical = (state, key) => state.pending.find(x => x.scope_key === key)
  let r = await post('/legacy-seed', { rows: [
    { id: 'HIST-A1' }, { id: 'HIST-A2' }, { id: 'HIST-A3' }
  ] })
  check('seed_three_historical_fee_rows_without_pending_receipts',
    r.status === 200 && r.data.seeded === 3, r)
  const a2 = await post('/legacy-order', { id: 'HIST-A2', date:'2026-11-15' })
  const a3 = await post('/legacy-order', { id: 'HIST-A3', date:'2026-11-15' })
  check('seed_two_dated_owner_verified_order_records',
    a2.status === 200 && a3.status === 200 && a2.data.orderSeeded && a3.data.orderSeeded)

  r = await post('/legacy-backfill', { limit:2 })
  check('preview_default_bounded_cursor_no_mutation', r.status === 200 &&
    r.data.mode === 'preview' && r.data.counts.planned === 2 &&
    r.data.counts.unresolved === 1 && r.data.counts.dated === 1 &&
    r.data.hasMore === true && r.data.nextCursor === 'HIST-A2', r)
  let s = await state()
  check('preview_has_zero_dirty_writes', s.pending.length === 0, s)

  r = await post('/legacy-plan')
  check('real_D1_query_plan_uses_indexed_keyset_order_ids', r.status === 200 &&
    r.data.queryPlan.some(entry => /SEARCH\s+f\b/i.test(entry.detail) &&
      /INDEX/i.test(entry.detail)), r)

  r = await post('/legacy-backfill', { mode: 'apply', limit: 2 })
  s = await state()
  check('actual_D1_transaction_marks_undated_and_dated_history', r.status === 200 &&
    r.data.status === 'PASS' && r.data.marked === 2 &&
    historical(s, 'fee_unresolved:HIST-A1')?.generation === 1 &&
    historical(s, 'fee_unresolved:HIST-A1')?.snapshot_date === '' &&
    historical(s, 'fee_pending:2026-11-15|shopee|scope-shop')?.generation === 1, r)

  r = await post('/legacy-backfill', { mode: 'apply', limit: 2 })
  s = await state()
  check('replay_idempotent_zero_dirty_increment', r.status === 200 &&
    r.data.marked === 0 && r.data.counts.alreadyProtected === 2 &&
    historical(s, 'fee_unresolved:HIST-A1')?.generation === 1, r)

  r = await post('/legacy-backfill', { mode: 'apply', afterOrderId: 'HIST-A2', limit: 2 })
  s = await state()
  check('cursor_preserves_shared_scope_existing_marker_no_duplicate_write', r.status === 200 &&
    r.data.marked === 0 && r.data.hasMore === false &&
    r.data.nextCursor === 'HIST-A3' && s.pending.length === 2, r)

  r = await post('/health', { from:'2025-01-01', to:'2025-01-01' })
  check('legacy_orphan_marks_finance_health_stale_any_date', r.status === 200 &&
    r.data.status === 'stale' &&
    r.data.snapshot_health.stale_reasons.includes('finance_snapshot_dirty_since_rebuild'), r)

  r = await post('/snapshot')
  s = await state()
  check('snapshot_only_does_not_clear_historical_receipts', r.status === 200 &&
    s.pending.length === 2, r)

  const invalidLimit = await post('/legacy-backfill', { mode: 'apply', limit: 51 })
  const invalidMode = await post('/legacy-backfill', { mode: 'auto' })
  check('invalid_limit_and_mode_fail_closed', invalidLimit.status === 500 &&
    invalidMode.status === 500 &&
    String(invalidLimit.data.error).includes('PAGE_LIMIT_INVALID') &&
    String(invalidMode.data.error).includes('MODE_INVALID'))

  await post('/legacy-seed', { rows: [{id:'HIST-A4'}] })
  await post('/legacy-order', {id:'HIST-A4',shop:'wrong-shop',date:'2026-11-15'})
  r = await post('/legacy-backfill', { mode:'apply', afterOrderId:'HIST-A3', limit:1 })
  s = await state()
  check('historical_owner_conflict_blocks_entire_page_without_writes', r.status === 200 &&
    r.data.status === 'BLOCKED' && r.data.counts.ownerConflicts === 1 &&
    r.data.nextCursor === 'HIST-A3' && s.pending.length === 2, r)

  await post('/legacy-seed', { rows: [{id:'HIST-A5',shop:''}] })
  r = await post('/legacy-backfill', { mode:'apply',afterOrderId:'HIST-A4',limit:1 })
  s = await state()
  check('missing_legacy_shop_blocks_without_fake_scope', r.status === 200 &&
    r.data.status === 'BLOCKED' && r.data.counts.invalidIdentity === 1 &&
    s.pending.length === 2, r)

  r = await post('/legacy-seed', { rows: [{id:'HIST-B1'}, {id:'HIST-B2'}] })
  check('seed_two_atomic_rollback_candidates', r.status === 200 && r.data.seeded === 2, r)
  r = await post('/legacy-trigger', { enabled:true })
  check('D1_local_trigger_fails_second_insert', r.status === 200 && r.data.enabled, r)
  r = await post('/legacy-backfill', { mode:'apply',afterOrderId:'HIST-A5',limit:2 })
  s = await state()
  check('second_D1_insert_failure_rolls_back_first_receipt_in_batch', r.status === 500 &&
    String(r.data.error).includes('LOCAL_BACKFILL_BATCH_FAIL') &&
    !historical(s,'fee_unresolved:HIST-B1') &&
    !historical(s,'fee_unresolved:HIST-B2') &&
    s.pending.length === 2, r)
  await post('/legacy-trigger', { enabled:false })
  r = await post('/legacy-backfill', { mode:'apply',afterOrderId:'HIST-A5',limit:2 })
  s = await state()
  check('bounded_retry_after_rollback_marks_both_receipts', r.status === 200 &&
    r.data.status === 'PASS' && r.data.marked === 2 &&
    historical(s,'fee_unresolved:HIST-B1')?.generation === 1 &&
    historical(s,'fee_unresolved:HIST-B2')?.generation === 1, r)

  r = await post('/observe')
  const observed = r.data.observed
  check('historic_dated_pending_eligible_for_analytics_CAS', r.status === 200 &&
    observed.length === 1 &&
    observed[0].key === 'fee_pending:2026-11-15|shopee|scope-shop' &&
    observed[0].generation === 1, r)
  r = await post('/write', { order_id:'HIST-A2',commission:1700 })
  s = await state()
  check('modern_fee_writer_retains_new_generation_after_backfill', r.status === 200 &&
    historical(s,'fee_pending:2026-11-15|shopee|scope-shop')?.generation === 2, r)
  r = await post('/ack', { observed })
  s = await state()
  check('stale_analytics_CAS_cannot_ack_newer_historical_fee', r.status === 200 &&
    r.data.cleared === 0 &&
    historical(s,'fee_pending:2026-11-15|shopee|scope-shop')?.generation === 2, r)

  const evidence = {
    status: 'PASS', scope: 'LOCAL_ONLY', workId: 'SHV-FINANCE-LEGACY-FEE-BACKFILL-20261116',
    runtime: 'real Wrangler workerd and persisted local D1 using actual Finance Core bounded historical receipt backfill',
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
