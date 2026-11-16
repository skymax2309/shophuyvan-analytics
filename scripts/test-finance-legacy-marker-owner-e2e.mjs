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
const runId = 'SHV-FINANCE-MARKER-OWNER-20261116-HTTP'
const scratch = path.join(root, 'output', 'test-tmp', runId)
const lifecycle = path.join(root, 'tools', 'SHV_TEST_ARTIFACT_LIFECYCLE.ps1')
const evidencePath = path.join(root, 'output', 'evidence', 'engineering-governance',
  'SHV_FINANCE_LEGACY_MARKER_OWNER_WORKER_20261116.json')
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
  const workerFile = path.join(repo, 'scripts', 'test-finance-legacy-marker-owner-worker.mjs').replace(/\\/g, '/')
  const config = path.join(scratch, 'wrangler.toml')
  fs.writeFileSync(config, [
    'name = "shv-finance-marker-owner-local"',
    'main = "' + workerFile + '"',
    'compatibility_date = "2026-11-01"',
    'send_metrics = false',
    '[[d1_databases]]',
    'binding = "DB"',
    'database_name = "shv-finance-marker-owner-test"',
    'database_id = "00000000-0000-0000-0000-000000000006"'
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


  const marker = (s,key) => s.pending.find(x=>x.scope_key===key)
  const unresolved=id=>'fee_unresolved:'+id
  const dated=(day)=>'fee_pending:'+day+'|shopee|scope-shop'
  const seed=async id=>post('/legacy-seed',{rows:[{id}]})
  const apply=async (afterOrderId='',limit=1,mode='apply')=>
    post('/legacy-backfill',{afterOrderId,limit,mode})

  let r=await post('/legacy-seed',{rows:[{id:'OWN-A1'},{id:'OWN-A2'}]})
  check('seed_two_actual_D1_legacy_rows',r.status===200&&r.data.seeded===2,r)
  r=await post('/marker-inject',{key:unresolved('OWN-A2'),shop:'wrong-shop'})
  check('seed_wrong_shop_unresolved_marker_actual_D1',r.status===200&&r.data.injected===1,r)
  r=await apply('',2,'preview')
  check('preview_blocks_any_owner_conflict_and_rewinds_cursor',r.status===200&&
    r.data.status==='BLOCKED'&&r.data.counts.markerConflicts===1&&
    r.data.nextCursor===''&&r.data.blocked[0].reason==='DIRTY_MARKER_OWNER_CONFLICT',r)
  r=await apply('',2)
  let s=await state()
  check('apply_blocks_whole_page_without_writing_good_sibling',r.status===200&&
    r.data.status==='BLOCKED'&&r.data.marked===0&&
    !marker(s,unresolved('OWN-A1'))&&marker(s,unresolved('OWN-A2'))?.shop==='wrong-shop',r)

  await seed('OWN-B1')
  await post('/marker-inject',{key:unresolved('OWN-B1'),platform:'tiktok'})
  r=await apply('OWN-A2')
  check('unresolved_wrong_platform_fails_closed',r.data.status==='BLOCKED'&&
    r.data.counts.markerConflicts===1&&r.data.counts.alreadyProtected===0,r)
  await seed('OWN-C1')
  await post('/marker-inject',{key:unresolved('OWN-C1'),date:'2026-11-15'})
  r=await apply('OWN-B1')
  check('unresolved_fake_snapshot_date_fails_closed',r.data.status==='BLOCKED'&&r.data.marked===0,r)
  await seed('OWN-D1')
  await post('/marker-inject',{key:unresolved('OWN-D1'),generation:0})
  r=await apply('OWN-C1')
  check('unresolved_invalid_generation_fails_closed',r.data.status==='BLOCKED'&&r.data.counts.markerConflicts===1,r)

  await seed('OWN-E1')
  await post('/legacy-order',{id:'OWN-E1',date:'2026-11-15'})
  await post('/marker-inject',{key:dated('2026-11-15'),shop:'wrong-shop',date:'2026-11-15'})
  r=await apply('OWN-D1')
  check('dated_scope_marker_wrong_shop_fails_closed',r.data.status==='BLOCKED'&&r.data.counts.markerConflicts===1,r)

  await seed('OWN-F1')
  await post('/legacy-order',{id:'OWN-F1',date:'2026-11-16'})
  await post('/marker-inject',{key:dated('2026-11-16'),date:'2026-11-15'})
  r=await apply('OWN-E1')
  check('dated_scope_marker_wrong_snapshot_day_fails_closed',r.data.status==='BLOCKED'&&r.data.counts.markerConflicts===1,r)

  await seed('OWN-G1')
  await post('/legacy-order',{id:'OWN-G1',date:'2026-11-17'})
  await post('/marker-inject',{key:unresolved('OWN-G1')})
  await post('/marker-inject',{key:dated('2026-11-17'),date:'2026-11-17',shop:'wrong-shop'})
  r=await apply('OWN-F1')
  check('valid_unresolved_does_not_hide_invalid_dated_marker',r.data.status==='BLOCKED'&&r.data.counts.markerConflicts===1,r)

  await seed('OWN-H1')
  await post('/marker-inject',{key:unresolved('OWN-H1'),generation:4})
  await seed('OWN-I1')
  await post('/legacy-order',{id:'OWN-I1',date:'2026-11-18'})
  await post('/marker-inject',{key:dated('2026-11-18'),date:'2026-11-18',generation:7})
  r=await apply('OWN-G1',2)
  s=await state()
  check('owner_verified_existing_markers_still_idempotent',r.status===200&&
    r.data.status==='PASS'&&r.data.counts.alreadyProtected===2&&r.data.marked===0&&
    marker(s,unresolved('OWN-H1'))?.generation===4&&marker(s,dated('2026-11-18'))?.generation===7,r)

  await seed('OWN-RACE')
  r=await post('/marker-owner-race',{enabled:true})
  check('actual_local_D1_after_insert_race_trigger_ready',r.status===200&&r.data.enabled,r)
  r=await apply('OWN-I1')
  s=await state()
  check('actual_D1_trigger_owner_mutation_fails_closed_batch_guard',r.status===500&&
    String(r.data.error).includes('FINANCE_LEGACY_BACKFILL_BATCH_INVALID')&&
    marker(s,unresolved('OWN-RACE'))?.shop==='race-corrupt-owner',r)
  await post('/marker-owner-race',{enabled:false})
  r=await apply('OWN-I1')
  check('replay_rejects_corrupt_legacy_marker_without_rewriting',r.data.status==='BLOCKED'&&
    r.data.marked===0&&r.data.counts.markerConflicts===1,r)
  s=await state()
  check('no_unexpected_marker_for_sibling_or_live_paths',!marker(s,unresolved('OWN-A1'))&&
    marker(s,unresolved('OWN-H1'))?.generation===4&&marker(s,dated('2026-11-18'))?.generation===7,s)
  const evidence = {
    status: 'PASS', scope: 'LOCAL_ONLY', workId: 'SHV-FINANCE-LEGACY-MARKER-OWNER-20261116',
    runtime: 'real Wrangler workerd and persisted local D1 using actual Finance Core owner-provenance checks and bounded historical local D1 backfill',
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
