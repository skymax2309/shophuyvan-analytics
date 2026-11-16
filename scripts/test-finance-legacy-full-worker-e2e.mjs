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
const runId = 'SHV-FINANCE-FULL-WORKER-20261116-HTTP'
const scratch = path.join(root, 'output', 'test-tmp', runId)
const lifecycle = path.join(root, 'tools', 'SHV_TEST_ARTIFACT_LIFECYCLE.ps1')
const evidencePath = path.join(root, 'output', 'evidence', 'engineering-governance',
  'SHV_FINANCE_LEGACY_FULL_WORKER_20261116.json')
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
  const workerFile = path.join(repo, 'scripts', 'test-finance-legacy-full-worker-worker.mjs').replace(/\\/g, '/')
  const config = path.join(scratch, 'wrangler.toml')
  fs.writeFileSync(config, [
    'name = "shv-finance-full-worker-local"',
    'main = "' + workerFile + '"',
    'compatibility_date = "2026-11-01"',
    'compatibility_flags = ["nodejs_compat"]',
    'send_metrics = false',
    '[[d1_databases]]',
    'binding = "DB"',
    'database_name = "shv-finance-full-worker-test"',
    'database_id = "00000000-0000-0000-0000-000000000005"'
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

  const endpoint = '/api/finance/legacy-fee-backfill'
  const admin = 'fixture-admin-session'
  const manager = 'fixture-manager-session'
  const reviewer = 'fixture-reviewer-session'
  async function call(body = {}, token, extra = {}) {
    const headers = { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...extra }
    const result = await fetch(base + endpoint, {method:'POST',headers,body:JSON.stringify(body)})
    return {status:result.status,data:await result.json(), headers:result.headers}
  }
  async function previewGet(params = {}, token = null, extra = {}) {
    const url = new URL(base + endpoint + '/preview')
    for (const [key,value] of Object.entries(params)) {
      if (value !== undefined && value !== null) url.searchParams.set(key,String(value))
    }
    const headers = { ...(token ? { Authorization:'Bearer ' + token } : {}), ...extra }
    const response = await fetch(url, { method:'GET', headers })
    return { status:response.status, data:await response.json(), headers:response.headers }
  }
  const key = 'fee_unresolved:ADMIN-H1'
  const dated = 'fee_pending:2026-11-15|shopee|scope-shop'

  let r = await post('/legacy-seed',{rows:[{id:'ADMIN-H1'},{id:'ADMIN-H2'}]})
  check('test_only_legacy_fee_seed_two_rows_without_markers',r.status===200 && r.data.seeded===2,r)
  r = await post('/legacy-order',{id:'ADMIN-H2',date:'2026-11-15'})
  check('test_only_dated_order_seed',r.status===200 && r.data.orderSeeded,r)
  let s = await state()
  check('initial_actual_D1_has_no_fee_markers',s.pending.length===0,s)

  r = await call({})
  check('no_session_forbidden_before_database_backfill',r.status===401 && r.data.error==='authentication_required',r)
  r = await call({},'nonexistent-session',{ 'X-Role':'admin' })
  check('untrusted_role_header_cannot_authenticate',r.status===401,r)
  r = await call({},manager)
  check('manager_session_denied_even_for_preview',r.status===403 && r.data.error==='admin_only',r)
  r = await call({mode:'apply'},reviewer)
  check('reviewer_denied_apply_without_query_or_write',r.status===403,r)

  let response = await fetch(base+endpoint,{method:'GET',headers:{Authorization:'Bearer '+admin}})
  check('admin_GET_method_not_allowed',response.status===405)
  r = await previewGet({},null)
  check('anonymous_safe_get_preview_returns_401',r.status===401,r)
  r = await previewGet({limit:2},manager)
  check('manager_safe_get_preview_returns_403',r.status===403,r)
  r = await previewGet({mode:'apply'},admin)
  check('get_preview_rejects_mode_apply_query',r.status===400 &&
    r.data.error==='invalid_preview_query',r)
  response = await fetch(base+endpoint+'/preview',{method:'POST',headers:{
    Authorization:'Bearer '+admin, 'Content-Type':'application/json'
  },body:'{"mode":"apply"}'})
  check('preview_endpoint_cannot_accept_POST_apply',response.status===405)
  response = await fetch(base+endpoint,{method:'POST',headers:{Authorization:'Bearer '+admin,'Content-Type':'text/plain'},body:'{}'})
  check('admin_non_JSON_content_type_rejected',response.status===415)
  r = await call({mode:'not-an-option'},admin)
  check('invalid_mode_rejected',r.status===400,r)
  r = await call({limit:51},admin)
  check('oversized_page_limit_rejected',r.status===400 && r.data.error==='FINANCE_LEGACY_BACKFILL_PAGE_LIMIT_INVALID',r)
  r = await call({ afterOrderId:'a'.repeat(2400)},admin)
  check('oversized_request_body_rejected',r.status===413 && r.data.error==='request_too_large',r)

  const sessionBefore = await post('/local/session-state')
  const adminSeen = d => d.sessions.find(row => row.user_id==='local-admin')?.last_seen_at
  // Deliberate clock boundary: the full index.js POST reviewer guard may
  // update last_seen_at; GET preview must not even across two seconds.
  await delay(1250)
  r = await previewGet({limit:2},admin)
  const preview = r.data
  check('real_admin_session_can_preview_current_keyset',r.status===200 &&
    preview.mode==='preview' && preview.counts.planned===2 &&
    preview.counts.unresolved===1 && preview.counts.dated===1 &&
    preview.nextCursor==='ADMIN-H2',r)
  s = await state()
  check('preview_never_creates_dirty_marker',s.pending.length===0,s)
  const sessionAfter = await post('/local/session-state')
  check('preview_session_auth_is_read_only',adminSeen(sessionBefore.data)===adminSeen(sessionAfter.data),sessionAfter)
  check('preview_response_prohibits_http_cache',r.headers.get('cache-control')==='no-store')

  const confirm = {
    cursor:preview.cursor,nextCursor:preview.nextCursor,
    scanned:preview.counts.scanned,planned:preview.counts.planned
  }
  r = await call({mode:'apply',limit:2,confirmation:confirm},admin)
  s = await state()
  check('apply_requires_server_opt_in_flag_default_denied',r.status===403 &&
    r.data.error==='apply_disabled' && s.pending.length===0,r)

  r = await post('/local/apply-flag',{enabled:true})
  check('local_fixture_simulates_explicit_server_flag',r.status===200 && r.data.applyEnabled,r)
  r = await call({mode:'apply',limit:2},admin)
  check('apply_without_preview_confirmation_rejected',r.status===409 &&
    r.data.error==='preview_confirmation_mismatch',r)
  r = await call({mode:'apply',limit:2,confirmation:{...confirm,planned:999}},admin)
  check('client_lying_about_preview_count_rejected',r.status===409,r)
  r = await call({mode:'apply',limit:2,confirmation:confirm},manager)
  check('manager_cannot_bypass_flag_or_confirmation',r.status===403,r)
  s = await state()
  check('failed_apply_attempts_left_D1_unchanged',s.pending.length===0,s)

  r = await call({mode:'apply',limit:2,confirmation:confirm},admin)
  s = await state()
  check('admin_confirmed_apply_uses_actual_finance_core_and_D1_batch',r.status===200 &&
    r.data.marked===2 && s.pending.length===2 &&
    s.pending.some(x=>x.scope_key===key && x.generation===1 && x.snapshot_date==='') &&
    s.pending.some(x=>x.scope_key===dated && x.generation===1),r)
  r = await call({limit:2},admin)
  const replay={cursor:r.data.cursor,nextCursor:r.data.nextCursor,
    scanned:r.data.counts.scanned,planned:r.data.counts.planned}
  check('post_apply_preview_shows_existing_protection',r.status===200 && replay.planned===0,r)
  r = await call({mode:'apply',limit:2,confirmation:replay},admin)
  s = await state()
  check('admin_repeat_confirmed_apply_is_idempotent',r.status===200 && r.data.marked===0 &&
    s.pending.every(x=>x.generation===1),r)

  await post('/legacy-seed',{rows:[{id:'ADMIN-H3'}]})
  await post('/legacy-order',{id:'ADMIN-H3',shop:'wrong-shop',date:'2026-11-15'})
  r=await call({afterOrderId:'ADMIN-H2',limit:1},admin)
  check('admin_preview_owner_collision_reports_blocked',r.status===409 &&
    r.data.status==='BLOCKED' && r.data.counts.ownerConflicts===1,r)
  const conflictConfirm={cursor:r.data.cursor,nextCursor:r.data.nextCursor,
    planned:r.data.counts.planned,scanned:r.data.counts.scanned}
  r=await call({mode:'apply',afterOrderId:'ADMIN-H2',limit:1,confirmation:conflictConfirm},admin)
  s=await state()
  check('owner_collision_page_apply_blocked_without_writes',r.status===409 &&
    r.data.error==='preview_confirmation_mismatch' && s.pending.length===2,r)

  await post('/local/apply-flag',{enabled:false})
  r=await call({mode:'apply',limit:2,confirmation:replay},admin)
  check('server_flag_revocation_immediately_disables_apply',r.status===403,r)
  // Critical D1 quota continuation: this maintenance route MUST be paused
  // at 80% without modifying generic quota classifier WIP.
  const baseline = await state()
  await post('/local/quota-level', { level: 'THROTTLE' })
  r = await call({ limit:2 }, admin)
  check('quota_80_percent_backfill_denied_as_noncritical',r.status===429 &&
    r.data.error==='D1_QUOTA_THROTTLED' &&
    r.headers.get('X-D1-Quota-Level')==='THROTTLE' &&
    Number(r.headers.get('Retry-After'))>0,r)
  s = await state()
  check('quota_80_percent_no_new_dirty_rows', JSON.stringify(s.pending)===JSON.stringify(baseline.pending),s)
  r = await previewGet({limit:2},admin)
  check('quota_80_percent_also_blocks_safe_GET_preview',r.status===429 &&
    r.data.error==='D1_QUOTA_THROTTLED',r)

  await post('/local/quota-level', { level: 'SHED' })
  r = await call({ limit:2 }, admin)
  check('quota_90_percent_full_worker_sheds_backfill',r.status===429 &&
    r.data.error==='D1_QUOTA_SHED' &&
    r.headers.get('X-D1-Quota-Level')==='SHED',r)

  await post('/local/quota-level', { level: 'EXCEEDED' })
  r = await call({ limit:2 }, admin)
  check('quota_100_percent_full_worker_blocks_backfill',r.status===507 &&
    r.data.error==='D1_QUOTA_EXCEEDED' &&
    r.headers.get('X-D1-Quota-Level')==='EXCEEDED',r)

  await post('/local/quota-level', { level: 'WARNING' })
  r = await call({ limit:2 }, admin)
  check('quota_warning_allows_admin_preview_with_warning_header',r.status===200 &&
    r.data.mode==='preview' &&
    r.headers.get('X-D1-Quota-Level')==='WARNING',r)

  await post('/local/quota-level', { level: '' })
  r = await call({ limit:2 }, admin, { 'X-D1-Quota-Simulated-Level': 'EXCEEDED' })
  check('caller_cannot_manipulate_server_quota_simulation',r.status===200 &&
    r.data.mode==='preview' && r.headers.get('X-D1-Quota-Level')==='UNKNOWN',r)

  const probe = await post('/local/d1-meta')
  check('persisted_local_D1_reports_rows_read_for_bounded_keyset',
    probe.status===200 && Number.isInteger(probe.data.dbMeta?.rows_read) &&
    probe.data.dbMeta.rows_read>=0 && probe.data.dbMeta.rows_read<=3,probe)

  // Proof of bounded actual full-entry preview under a larger LOCAL D1
  // fixture, not a claim about production Cloudflare billable usage.
  const costIds = Array.from({length:65},(_,i)=>'COST-'+String(i).padStart(3,'0'))
  for (let i=0;i<costIds.length;i+=25) {
    const seeded = await post('/legacy-seed',{rows:costIds.slice(i,i+25).map(id=>({id}))})
    check('local_cost_fixture_page_seed_'+i,seeded.status===200 &&
      seeded.data.seeded===Math.min(25,costIds.length-i),seeded)
  }
  r = await previewGet({afterOrderId:'ADMIN-H3',limit:50},admin)
  check('real_full_worker_preview_caps_first_page_at_50',r.status===200 &&
    r.data.counts.scanned===50 && r.data.hasMore===true &&
    r.data.nextCursor==='COST-049' && r.data.marked===0,r)
  r = await previewGet({afterOrderId:'COST-049',limit:50},admin)
  check('real_full_worker_keyset_second_page_exact_15',r.status===200 &&
    r.data.counts.scanned===15 && r.data.hasMore===false &&
    r.data.nextCursor==='COST-064' && r.data.marked===0,r)
  s = await state()
  check('large_bounded_previews_never_create_dirty_markers',
    JSON.stringify(s.pending)===JSON.stringify(baseline.pending),s)

  const evidence = {
    status: 'PASS', scope: 'LOCAL_ONLY', workId: 'SHV-FINANCE-LEGACY-FULL-WORKER-20261116',
    runtime: 'real Wrangler workerd and persisted local D1 using actual full production index.js fetch including quota / reviewer gate / auth / Finance Core',
    counts: { total: checks.length, passed: checks.length, failed: 0 },
    checks, noProduction: true, noMarketplaceApi: true, scratchRun: runId,
    localD1KeysetProbeMeta: probe.data.dbMeta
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
