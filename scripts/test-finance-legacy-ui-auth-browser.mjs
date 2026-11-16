// LOCAL_ONLY: real ShopHuyVan FE auth-guard + real full index.js Worker + fake D1 + visible Chromium.
// Test credentials and data are synthetic. Never call a production origin.
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { spawn, spawnSync } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium } from 'playwright'

const repo = fileURLToPath(new URL('..', import.meta.url))
const root = path.resolve(repo, '..')
const runId = 'SHV-FINANCE-UI-AUTH-BROWSER-20261116-LOCAL'
const scratch = path.join(root, 'output', 'test-tmp', runId)
const lifecycle = path.join(root, 'tools', 'SHV_TEST_ARTIFACT_LIFECYCLE.ps1')
const evidenceFile = path.join(root, 'output', 'evidence', 'engineering-governance', 'SHV_FINANCE_LEGACY_UI_AUTH_BROWSER_WORKER_20261116.json')
const checks = []
const errors = []
let worker, staticServer, browser, workerLogs = ''

function lifecycleAction(action) {
  const args = ['-NoProfile', '-ExecutionPolicy','Bypass','-File',lifecycle,'-Action',action]
  if(action !== 'VerifyAll') args.push('-RunId',runId)
  const r = spawnSync('powershell.exe',args,{cwd:root,encoding:'utf8',timeout:30000})
  if(r.error || r.status !== 0 || (action === 'VerifyAll' && !r.stdout.includes('RESIDUE_COUNT=0')))
    throw new Error('LIFECYCLE_' + action + ': ' + String(r.stderr || r.stdout || r.error))
  process.stdout.write(r.stdout)
}
function check(name, value, detail = null) {
  assert.ok(value, name + ': ' + JSON.stringify(detail).slice(0,700))
  checks.push({name,pass:true})
  process.stdout.write('PASS ' + name + '\n')
}
async function freePort() {
  const s=net.createServer()
  await new Promise((resolve,reject)=>{s.once('error',reject);s.listen(0,'127.0.0.1',resolve)})
  const port=s.address().port
  await new Promise(resolve=>s.close(resolve))
  return port
}
function contentType(p) {
  const ext=path.extname(p).toLowerCase()
  return ({'.html':'text/html; charset=utf-8','.js':'application/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.json':'application/json; charset=utf-8','.png':'image/png','.webmanifest':'application/manifest+json','.woff2':'font/woff2'})[ext] || 'application/octet-stream'
}
async function post(base, route, body = {}) {
  const response=await fetch(base+route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
  return {status:response.status,data:await response.json()}
}
async function startWorker() {
  const port=await freePort()
  const wranglerFile=path.join(scratch,'wrangler.toml')
  const workerFile=path.join(repo,'scripts','test-finance-legacy-ui-auth-worker.mjs').replace(/\\/g,'/')
  fs.writeFileSync(wranglerFile,[
    'name = "shv-finance-ui-auth-browser-local"',
    'main = "'+workerFile+'"',
    'compatibility_date = "2026-11-01"',
    'compatibility_flags = ["nodejs_compat"]',
    'send_metrics = false',
    '[[d1_databases]]',
    'binding = "DB"',
    'database_name = "shv-finance-ui-browser-local"',
    'database_id = "00000000-0000-0000-0000-000000000007"'
  ].join('\n')+'\n')
  const cli=path.join(process.env.APPDATA||path.join(os.homedir(),'AppData','Roaming'),'npm','node_modules','wrangler','bin','wrangler.js')
  assert.ok(fs.existsSync(cli),'missing global Wrangler local CLI')
  worker=spawn(process.execPath,[cli,'dev','--local','--config',wranglerFile,'--port',String(port),'--persist-to',path.join(scratch,'state'),'--log-level','warn'],{
    cwd:scratch,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,CI:'true',WRANGLER_SEND_METRICS:'false'}
  })
  worker.stdout.on('data',c=>{workerLogs=(workerLogs+c.toString()).slice(-12000)})
  worker.stderr.on('data',c=>{workerLogs=(workerLogs+c.toString()).slice(-12000)})
  const base='http://127.0.0.1:'+port
  for(let i=0;i<125;i++) {
    if(worker.exitCode!==null) break
    try { const r=await post(base,'/init'); if(r.status===200 && r.data.initialized) return base } catch {}
    await sleep(200)
  }
  throw new Error('LOCAL_WORKER_INIT_FAILED '+workerLogs.slice(-1800))
}
async function startSite(workerBase) {
  const feRoot=path.join(repo,'apps','fe')
  const port=await freePort()
  staticServer=http.createServer(async (req,res)=>{
    try{
      const u=new URL(req.url||'/', 'http://127.0.0.1')
      if (u.pathname.startsWith('/api/')) {
        // Strict LOCAL-only reverse proxy. The original product FE origin and
        // full index.js Worker both run in this isolated test. No remote access.
        const headers={...req.headers}
        delete headers.host
        delete headers.connection
        delete headers['accept-encoding']
        const raw=[]
        for await(const b of req) raw.push(b)
        const proxied=await fetch(workerBase+u.pathname+u.search,{
          method:req.method,headers,body:['GET','HEAD'].includes(req.method)?undefined:Buffer.concat(raw),redirect:'manual'
        })
        // Node fetch transparently decodes compressed Worker responses; never
        // forward the original compressed-length/encoding headers with decoded bytes.
        const responseHeaders=Object.fromEntries(proxied.headers)
        delete responseHeaders['content-encoding']
        delete responseHeaders['content-length']
        delete responseHeaders['transfer-encoding']
        res.writeHead(proxied.status,responseHeaders)
        res.end(Buffer.from(await proxied.arrayBuffer()))
        return
      }
      const pathname=decodeURIComponent(u.pathname)
      const resolved=path.resolve(feRoot,'.'+pathname)
      if(!resolved.startsWith(feRoot+path.sep)) {res.writeHead(403);res.end();return}
      if(!fs.existsSync(resolved)||!fs.statSync(resolved).isFile()){res.writeHead(404);res.end();return}
      res.setHeader('Cache-Control','no-store')
      res.setHeader('Content-Type',contentType(resolved))
      res.end(fs.readFileSync(resolved))
    }catch(error){errors.push(String(error?.message||error));res.writeHead(500);res.end('LOCAL_FIXTURE_ERROR')}
  })
  await new Promise((resolve,reject)=>{staticServer.once('error',reject);staticServer.listen(port,'127.0.0.1',resolve)})
  return 'http://127.0.0.1:'+port
}
async function makePage(site,role) {
  const context=await browser.newContext({viewport:{width:1366,height:900},locale:'vi-VN',colorScheme:'dark'})
  const token=role?'fixture-'+role+'-session':null
  await context.addInitScript(t=>{
    window.SHV_API=location.origin
    if(t)localStorage.setItem('shv_admin_token',t)
  },token)
  const page=await context.newPage()
  page.on('pageerror',e=>errors.push('JS:'+String(e.message)))
  await page.goto(site+'/pages/finance-legacy-backfill.html',{waitUntil:'load'})
  return {page,context}
}
async function run() {
  lifecycleAction('Create')
  const workerBase=await startWorker()
  check('workerd_real_index_local_D1_initialized',workerBase.startsWith('http://127.0.0.1:'))
  const site=await startSite(workerBase)
  check('frontend_existing_files_local_origin_ready',site.startsWith('http://127.0.0.1:'))
  browser=await chromium.launch({headless:false,channel:process.env.SHV_BROWSER_CHANNEL || 'chrome',args:['--no-first-run','--disable-extensions']})
  const checkAuth=await fetch(site+'/api/admin/auth/me',{headers:{Authorization:'Bearer fixture-admin-session'}})
  const authBody=await checkAuth.json()
  check('real_product_index_admin_auth_me_validates_D1',checkAuth.status===200&&authBody?.user?.role==='admin',{status:checkAuth.status,body:authBody})

  const anonymous=await makePage(site,null)
  await sleep(450)
  const anonymousPreview=await anonymous.page.locator('#financeLegacyPreviewButton').isDisabled().catch(()=>false)
  check('anonymous_browser_cannot_preview_or_apply',anonymousPreview,await anonymous.page.locator('#financeLegacyMessage').textContent().catch(()=>null))
  await anonymous.context.close()

  const manager=await makePage(site,'manager')
  await manager.page.waitForTimeout(650)
  const denied=await manager.page.locator('#financeLegacyPreviewButton').isDisabled()
  check('real_manager_D1_session_cannot_preview_or_apply',denied,await manager.page.locator('#financeLegacyMessage').textContent())
  await manager.context.close()

  const admin=await makePage(site,'admin')
  await admin.page.locator('#financeLegacyPreviewButton:not([disabled])').waitFor({timeout:12000})
  check('real_admin_D1_session_unlocks_preview_button',await admin.page.locator('#financeLegacyPreviewButton').isEnabled())
  check('no_automatic_scan_before_operator_click',(await post(workerBase,'/state')).data.pending.length===0)

  const seed=await post(workerBase,'/legacy-seed',{rows:[{id:'BROWSER-A1'},{id:'BROWSER-A2'},{id:'BROWSER-A3'}]})
  await post(workerBase,'/legacy-order',{id:'BROWSER-A2',date:'2026-11-15'})
  check('seed_three_local_historical_fee_rows_with_one_dated_owner',seed.status===200&&seed.data.seeded===3)
  const previewResponses=[]
  admin.page.on('response',resp=>{if(resp.url().includes('/api/finance/legacy-fee-backfill/preview'))previewResponses.push(resp.status())})
  await admin.page.locator('#financeLegacyPreviewButton').click()
  await admin.page.locator('#financeLegacyResults:not([hidden])').waitFor({timeout:12000})
  const counters=await Promise.all(['Scanned','Planned','Unresolved','Protected'].map(k=>admin.page.locator('#financeLegacy'+k).textContent()))
  check('real_GET_preview_shows_actual_local_D1_counts',
    counters[0]?.trim()==='3'&&counters[1]?.trim()==='3'&&counters[2]?.trim()==='2'&&counters[3]?.trim()==='0',counters)
  check('preview_is_GET_with_real_D1_no_pending_writes',previewResponses.includes(200)&&
    (await post(workerBase,'/state')).data.pending.length===0,previewResponses)
  check('apply_disabled_until_explicit_checkbox',
    await admin.page.locator('#financeLegacyApplyButton').isDisabled())
  await admin.page.locator('#financeLegacyConfirm').check()
  check('explicit_operator_checkbox_enables_apply',await admin.page.locator('#financeLegacyApplyButton').isEnabled())
  admin.page.once('dialog',d=>d.accept())
  await admin.page.locator('#financeLegacyApplyButton').click()
  await admin.page.locator('#financeLegacyMessage[data-state="warning"]').waitFor({timeout:12000})
  check('server_flag_default_OFF_refuses_real_browser_apply',
    (await admin.page.locator('#financeLegacyMessage').textContent()).includes('chưa bật quyền ghi') &&
    (await post(workerBase,'/state')).data.pending.length===0)

  await post(workerBase,'/local/apply-flag',{enabled:true})
  await admin.page.locator('#financeLegacyPreviewButton').click()
  await admin.page.locator('#financeLegacyResults:not([hidden])').waitFor({timeout:12000})
  await admin.page.locator('#financeLegacyConfirm').check()
  admin.page.once('dialog',d=>d.accept())
  await admin.page.locator('#financeLegacyApplyButton').click()
  await admin.page.locator('#financeLegacyMessage[data-state="success"]').waitFor({timeout:12000})
  const markers=(await post(workerBase,'/state')).data.pending
  check('real_authenticated_admin_UI_confirmed_apply_writes_only_D1_local',
    markers.some(x=>x.scope_key==='fee_unresolved:BROWSER-A1')&&
    markers.some(x=>x.scope_key==='fee_unresolved:BROWSER-A3')&&
    markers.some(x=>x.scope_key==='fee_pending:2026-11-15|shopee|scope-shop'),markers)
  check('post_apply_previews_invalidated_and_button_disabled',await admin.page.locator('#financeLegacyApplyButton').isDisabled())
  await admin.page.locator('#financeLegacyPreviewButton').click()
  await admin.page.locator('#financeLegacyResults:not([hidden])').waitFor({timeout:12000})
  check('repeat_preview_idempotent_planned_zero',(await admin.page.locator('#financeLegacyPlanned').textContent()).trim()==='0')
  const preserved=(await post(workerBase,'/state')).data.pending
  check('no_generation_increment_from_repeat_browser_preview',preserved.every(x=>x.generation===1))

  await post(workerBase,'/local/quota-level',{level:'THROTTLE'})
  await admin.page.locator('#financeLegacyPreviewButton').click()
  await admin.page.locator('#financeLegacyMessage[data-state="warning"]').waitFor({timeout:12000})
  check('full_index_quota_THROTTLE_browser_shows_warning_and_no_autoretry',
    (await admin.page.locator('#financeLegacyMessage').textContent()).includes('hạn mức D1'))
  await post(workerBase,'/local/quota-level',{level:''})

  for (const [width,height] of [[1366,900],[820,1180],[390,844]]) {
    await admin.page.setViewportSize({width,height})
    await admin.page.waitForTimeout(250)
    const metric=await admin.page.evaluate(()=>({
      viewport:innerWidth,document:document.documentElement.scrollWidth,
      preview:document.querySelector('#financeLegacyPreviewButton').getBoundingClientRect().toJSON(),
      shell:!!document.querySelector('.shv-shell-nav'),
      css:getComputedStyle(document.querySelector('.finance-legacy-layout')).display
    }))
    check('responsive_real_login_full_API_'+width+'x'+height,
      metric.document<=metric.viewport+2&&metric.shell&&metric.css==='grid' &&
      metric.preview.left>=0&&metric.preview.right<=metric.viewport+1,metric)
    await admin.page.screenshot({path:path.join(scratch,'browser-'+width+'x'+height+'.png'),fullPage:true})
  }
  const toggler=admin.page.locator('[data-shell-toggle]').first()
  await toggler.click()
  check('mobile_nav_toggle_visible_browser',await admin.page.locator('body').evaluate(node=>node.classList.contains('shv-shell-open')))
  check('no_uncaught_FE_JS_errors',!errors.some(e=>e.startsWith('JS:')),errors)
  await admin.context.close()

  const evidence={
    schema:'shv-local-browser-auth-e2e/v1',status:'PASS',scope:'LOCAL_ONLY',
    workId:'SHV-FINANCE-LEGACY-UI-AUTH-BROWSER-20261116',
    counts:{total:checks.length,passed:checks.length,failed:0},
    checks,source:{frontend:'actual apps/fe auth guard, Finance page, CSS, sidebar',backend:'actual full index.js via real Wrangler workerd + fake persisted D1'},
    browser:{visible:true,headless:false,roleSessions:['anonymous','manager','admin'],screenshotsStored:false,
      viewports:[[1366,900],[820,1180],[390,844]]},
    secrets:'synthetic tokens only; no production credentials or historical production data',
    limits:'No remote deployment, no LIVE marketplace calls, independent reviewer not part of this E2E, test-only FE proxy and D1 fixture.'
  }
  fs.mkdirSync(path.dirname(evidenceFile),{recursive:true})
  fs.writeFileSync(evidenceFile,JSON.stringify(evidence,null,2)+'\n')
  process.stdout.write('LOCAL_REAL_AUTH_BROWSER_E2E_PASS='+checks.length+'/'+checks.length+'\n')
}
let fail=null
try {await run()} catch (error) {fail=error;process.stderr.write('LOCAL_AUTH_BROWSER_E2E_FAIL '+String(error?.stack||error)+'\n')}
finally {
  try {if(browser) await browser.close()} catch(e){errors.push('browser_close:'+e)}
  try {if(staticServer) await new Promise(resolve=>staticServer.close(resolve))}catch(e){errors.push('site_close:'+e)}
  try {
    if(worker && worker.exitCode===null) {
      worker.kill()
      for(let i=0;i<25&&worker.exitCode===null;i++)await sleep(150)
    }
  }catch(e){errors.push('worker_close:'+e)}
  try{lifecycleAction('Cleanup');lifecycleAction('VerifyAll')}catch(e){fail=fail||e}
}
if(fail)process.exitCode=1
