// Local-only CORS proof: simulated deployed FE origin, real index.js workerd and D1 LOCAL.
// Chromium's EVERY page request is intercepted/fulfilled from repo/127.0.0.1.
// No request may continue, fall through, or reach a production server.
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import { fileURLToPath } from 'node:url'
import { spawn, spawnSync } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const repo = fileURLToPath(new URL('..', import.meta.url))
const project = path.resolve(repo, '..')
const feRoot = path.join(repo, 'apps', 'fe')
const runId = 'SHV-FINANCE-UI-CORS-20261116'
const scratch = path.join(project, 'output', 'test-tmp', runId)
const lifecycle = path.join(project, 'tools', 'SHV_TEST_ARTIFACT_LIFECYCLE.ps1')
const evidencePath = path.join(project, 'output', 'evidence', 'engineering-governance', 'SHV_FINANCE_LEGACY_UI_CORS_WORKER_20261116.json')
const FE_ORIGIN = 'https://shophuyvan-analytics.nghiemchihuy.workers.dev'
const API_ORIGIN = 'https://huyvan-worker-api.nghiemchihuy.workers.dev'
const DISALLOWED_ORIGIN = 'https://untrusted.invalid'
const checks = []
const browserRoutes = []
const pageErrors = []
let worker = null
let browser = null
let context = null
let logs = ''

function check(name, condition, details) {
  assert.ok(condition, name + ' ' + JSON.stringify(details ?? {}).slice(0,650))
  checks.push({name,pass:true})
  process.stdout.write('PASS ' + name + '\n')
}
function lifecycleAction(action) {
  const args = ['-NoProfile','-ExecutionPolicy','Bypass','-File',lifecycle,'-Action',action]
  if(action !== 'VerifyAll') args.push('-RunId',runId)
  const r=spawnSync('powershell.exe',args,{cwd:project,encoding:'utf8',timeout:30000})
  if(r.error||r.status!==0||(action==='VerifyAll'&&!r.stdout.includes('RESIDUE_COUNT=0')))
    throw Error('LIFECYCLE_'+action+': '+String(r.stderr||r.stdout||r.error))
  process.stdout.write(r.stdout)
}
async function freePort(){
  const s=net.createServer()
  await new Promise((resolve,reject)=>{s.once('error',reject);s.listen(0,'127.0.0.1',resolve)})
  const p=s.address().port
  await new Promise(resolve=>s.close(resolve))
  return p
}
async function startWorker(){
  const port=await freePort()
  const wrapper=path.join(repo,'scripts','test-finance-legacy-ui-auth-worker.mjs').replace(/\\/g,'/')
  const config=path.join(scratch,'wrangler.toml')
  fs.writeFileSync(config,[
    'name = "shv-finance-ui-cors-local"',
    'main = "'+wrapper+'"',
    'compatibility_date = "2026-11-01"',
    'compatibility_flags = ["nodejs_compat"]',
    'send_metrics = false',
    '[[d1_databases]]',
    'binding = "DB"',
    'database_name = "shv-finance-ui-cors-local"',
    'database_id = "00000000-0000-0000-0000-000000000008"'
  ].join('\n')+'\n')
  const cli=path.join(process.env.APPDATA||path.join(os.homedir(),'AppData','Roaming'),'npm','node_modules','wrangler','bin','wrangler.js')
  assert.ok(fs.existsSync(cli),'Missing local Wrangler CLI')
  worker=spawn(process.execPath,[cli,'dev','--local','--config',config,'--port',String(port),
    '--persist-to',path.join(scratch,'state'),'--log-level','warn'],{
    cwd:scratch,windowsHide:true,stdio:['ignore','pipe','pipe'],
    env:{...process.env,WRANGLER_SEND_METRICS:'false',CI:'true'}
  })
  worker.stdout.on('data',b=>{logs=(logs+b.toString()).slice(-12000)})
  worker.stderr.on('data',b=>{logs=(logs+b.toString()).slice(-12000)})
  const origin='http://127.0.0.1:'+port
  for(let i=0;i<150;i++){
    if(worker.exitCode!==null)break
    try{
      const r=await fetch(origin+'/init',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})
      if(r.status===200&&(await r.json()).initialized)return origin
    }catch{}
    await sleep(200)
  }
  throw Error('WORKER_NOT_READY: '+logs.slice(-2000))
}
async function workerRequest(origin,route,{method='GET',body,headers={}}={}){
  const r=await fetch(origin+route,{
    method,body,headers:{'Accept-Encoding':'identity',...headers},redirect:'manual'
  })
  const buf=Buffer.from(await r.arrayBuffer())
  const safeHeaders=Object.fromEntries(r.headers)
  for(const name of ['content-encoding','content-length','transfer-encoding','connection'])
    delete safeHeaders[name]
  return {status:r.status,headers:safeHeaders,body:buf,text:buf.toString('utf8')}
}
function pageContentType(file){
  const ext=path.extname(file).toLowerCase()
  return {'.html':'text/html; charset=utf-8','.js':'application/javascript; charset=utf-8','.css':'text/css; charset=utf-8',
    '.svg':'image/svg+xml','.webmanifest':'application/manifest+json','.json':'application/json; charset=utf-8',
    '.png':'image/png','.woff2':'font/woff2'}[ext]||'application/octet-stream'
}
async function test(){
  lifecycleAction('Create')
  const workerLocal=await startWorker()
  check('real_product_index_local_D1_ready',workerLocal.startsWith('http://127.0.0.1:'))
  const seed=await workerRequest(workerLocal,'/legacy-seed',{method:'POST',
    body:JSON.stringify({rows:[{id:'CORS-E1'},{id:'CORS-E2'}]}),
    headers:{'Content-Type':'application/json'}})
  check('local_D1_synthetic_fee_fixture_seeded',seed.status===200&&JSON.parse(seed.text).seeded===2)

  const preflight=await workerRequest(workerLocal,'/api/finance/legacy-fee-backfill/preview',{
    method:'OPTIONS',headers:{Origin:FE_ORIGIN,'Access-Control-Request-Method':'GET',
      'Access-Control-Request-Headers':'authorization'}})
  check('approved_origin_preflight_allows_authorization_GET',preflight.status===200 &&
    preflight.headers['access-control-allow-origin']===FE_ORIGIN &&
    preflight.headers['access-control-allow-credentials']==='true' &&
    preflight.headers['access-control-allow-headers']?.toLowerCase().includes('authorization') &&
    preflight.headers['access-control-allow-methods']?.includes('GET'),
    {status:preflight.status,headers:preflight.headers})
  const denied=await workerRequest(workerLocal,'/api/finance/legacy-fee-backfill/preview',{
    method:'OPTIONS',headers:{Origin:DISALLOWED_ORIGIN,'Access-Control-Request-Method':'GET',
      'Access-Control-Request-Headers':'authorization'}})
  check('untrusted_origin_preflight_never_reflected',!denied.headers['access-control-allow-origin'])
  const deniedActual=await workerRequest(workerLocal,'/api/finance/legacy-fee-backfill/preview?limit=10',{
    headers:{Origin:DISALLOWED_ORIGIN,Authorization:'Bearer fixture-admin-session'}})
  check('untrusted_origin_actual_response_has_no_ACAO',!deniedActual.headers['access-control-allow-origin'])

  const adminResult=await workerRequest(workerLocal,'/api/admin/auth/me',{
    headers:{Origin:FE_ORIGIN,Authorization:'Bearer fixture-admin-session'}})
  const adminBody=JSON.parse(adminResult.text)
  check('approved_origin_real_admin_auth_me_from_D1',adminResult.status===200 &&
    adminResult.headers['access-control-allow-origin']===FE_ORIGIN&&adminBody.user?.role==='admin')

  browser=await chromium.launch({headless:false,channel:process.env.SHV_BROWSER_CHANNEL||'chrome',
    args:['--disable-background-networking','--no-first-run','--disable-extensions']})
  context=await browser.newContext({viewport:{width:1366,height:900},locale:'vi-VN',serviceWorkers:'block'})
  // Absolute catch-all interception. Never continue any browser request over the network.
  await context.route('**/*',async route=>{
    const request=route.request()
    const url=new URL(request.url())
    browserRoutes.push({origin:url.origin,pathname:url.pathname,method:request.method()})
    if(url.origin===FE_ORIGIN){
      const decoded=decodeURIComponent(url.pathname)
      const filename=path.resolve(feRoot,'.'+decoded)
      if(!filename.startsWith(feRoot+path.sep)||!fs.existsSync(filename)||!fs.statSync(filename).isFile()){
        await route.fulfill({status:404,body:'LOCAL_ASSET_NOT_FOUND'})
        return
      }
      await route.fulfill({status:200,contentType:pageContentType(filename),
        headers:{'Cache-Control':'no-store'},body:fs.readFileSync(filename)})
      return
    }
    if(url.origin===API_ORIGIN&&url.pathname.startsWith('/api/')){
      // Only local Wrangler receives intercepted browser traffic, never the public Worker.
      const headers=request.headers()
      delete headers['host']
      delete headers['content-length']
      delete headers['accept-encoding']
      const output=await workerRequest(workerLocal,url.pathname+url.search,{
        method:request.method(),
        body:['GET','HEAD'].includes(request.method())?undefined:request.postDataBuffer()??undefined,
        headers
      })
      await route.fulfill({status:output.status,headers:output.headers,body:output.body})
      return
    }
    await route.abort('blockedbyclient')
  })
  await context.addInitScript(token=>localStorage.setItem('shv_admin_token',token),'fixture-admin-session')
  const page=await context.newPage()
  page.on('pageerror',e=>pageErrors.push(String(e?.message||e)))
  const pageRequestLog=[]
  page.on('response',r=>{
    if(r.url().startsWith(API_ORIGIN+'/api/'))pageRequestLog.push({
      url:new URL(r.url()).pathname,status:r.status(),
      acaOrigin:r.headers()['access-control-allow-origin']||''
    })
  })
  await page.goto(FE_ORIGIN+'/pages/finance-legacy-backfill.html',{waitUntil:'load',timeout:20000})
  await page.locator('#financeLegacyPreviewButton:not([disabled])').waitFor({timeout:12000})
  check('browser_approved_cross_origin_real_D1_admin_auth',
    await page.locator('#financeLegacyPreviewButton').isEnabled(),pageRequestLog)
  const routeCountBefore=browserRoutes.filter(r=>r.origin===API_ORIGIN &&
    r.pathname.includes('legacy-fee-backfill')).length
  check('no_implicit_fee_backfill_request_on_load',routeCountBefore===0,{routeCountBefore})
  await page.locator('#financeLegacyPreviewButton').click()
  await page.locator('#financeLegacyResults:not([hidden])').waitFor({timeout:12000})
  const scanned=(await page.locator('#financeLegacyScanned').textContent()).trim()
  const planned=(await page.locator('#financeLegacyPlanned').textContent()).trim()
  check('real_cross_origin_GET_preview_returns_local_fee_counts',scanned==='2'&&planned==='2',{scanned,planned})
  const records=await workerRequest(workerLocal,'/state',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})
  check('cross_origin_preview_keeps_fake_D1_read_only',JSON.parse(records.text).pending.length===0)
  const previewNetwork=pageRequestLog.find(x=>x.url==='/api/finance/legacy-fee-backfill/preview')
  check('browser_cross_origin_preview_receives_real_CORS_header',
    previewNetwork?.status===200&&previewNetwork.acaOrigin===FE_ORIGIN,previewNetwork)
  await page.locator('#financeLegacyConfirm').check()
  page.once('dialog',dialog=>dialog.accept())
  await page.locator('#financeLegacyApplyButton').click()
  await page.locator('#financeLegacyMessage[data-state="warning"]').waitFor({timeout:12000})
  const warning=await page.locator('#financeLegacyMessage').textContent()
  check('cross_origin_POST_confirmed_apply_still_denied_when_server_flag_OFF',
    warning.includes('chưa bật quyền ghi') &&
    JSON.parse((await workerRequest(workerLocal,'/state',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})).text).pending.length===0,
    {warning})
  const enable=await workerRequest(workerLocal,'/local/apply-flag',{
    method:'POST',body:JSON.stringify({enabled:true}),
    headers:{'Content-Type':'application/json'}
  })
  check('test_server_local_only_opt_in_enabled',enable.status===200 &&
    JSON.parse(enable.text).applyEnabled===true)
  await page.locator('#financeLegacyPreviewButton').click()
  await page.locator('#financeLegacyResults:not([hidden])').waitFor({timeout:12000})
  await page.locator('#financeLegacyConfirm').check()
  page.once('dialog',dialog=>dialog.accept())
  await page.locator('#financeLegacyApplyButton').click()
  await page.locator('#financeLegacyMessage[data-state="success"]').waitFor({timeout:12000})
  const applied=JSON.parse((await workerRequest(workerLocal,'/state',{
    method:'POST',body:'{}',headers:{'Content-Type':'application/json'}
  })).text).pending
  check('approved_cross_origin_POST_writes_two_unresolved_receipts_only_in_D1_local',
    applied.length===2&&
    applied.some(r=>r.scope_key==='fee_unresolved:CORS-E1')&&
    applied.some(r=>r.scope_key==='fee_unresolved:CORS-E2'),applied)
  const applyResponse=pageRequestLog.filter(r=>r.url==='/api/finance/legacy-fee-backfill').at(-1)
  check('browser_approved_origin_receives_CORS_header_on_actual_POST_apply',
    applyResponse?.status===200&&applyResponse.acaOrigin===FE_ORIGIN,applyResponse)
  await page.locator('#financeLegacyPreviewButton').click()
  await page.locator('#financeLegacyResults:not([hidden])').waitFor({timeout:12000})
  check('repeated_cross_origin_preview_no_duplicate_dirty_generation',
    (await page.locator('#financeLegacyPlanned').textContent()).trim()==='0' &&
    JSON.parse((await workerRequest(workerLocal,'/state',{
      method:'POST',body:'{}',headers:{'Content-Type':'application/json'}
    })).text).pending.every(r=>r.generation===1))
  check('browser_interception_allows_ONLY_preapproved_local_fulfillment',
    browserRoutes.every(r=>[FE_ORIGIN,API_ORIGIN].includes(r.origin)),browserRoutes.filter(r=>![FE_ORIGIN,API_ORIGIN].includes(r.origin)))
  check('cross_origin_browser_no_unhandled_JS_exception',pageErrors.length===0,pageErrors)

  const ev={
    schema:'shv-local-cors-browser/v1',status:'PASS',workId:'SHV-FINANCE-LEGACY-UI-CORS-20261116',
    scope:'LOCAL_ONLY',counts:{total:checks.length,passed:checks.length,failed:0},checks,
    testOrigins:{frontend:FE_ORIGIN,api:API_ORIGIN,untrusted:DISALLOWED_ORIGIN},
    interception:{allPageRequestsIntercepted:true,neverContinued:true,onlyLocalFulfill:true,
      total:browserRoutes.length,apiRequests:browserRoutes.filter(r=>r.origin===API_ORIGIN).length},
    browser:{headful:true,channelSelectedByConfig:true,syntheticAdmin:true},
    server:'actual full product index.js via scoped local Worker workerd, persisted fake D1',
    caution:'Browser was given real-looking FE/Worker URLs but all requests were fulfilled locally or aborted. No remote network call, real cookies, secrets or production D1 used. This does not prove remote deployment availability.'
  }
  fs.mkdirSync(path.dirname(evidencePath),{recursive:true})
  fs.writeFileSync(evidencePath,JSON.stringify(ev,null,2)+'\n')
  process.stdout.write('FINANCE_LOCAL_CORS_BROWSER_PASS='+checks.length+'/'+checks.length+'\n')
}
let error=null
try{await test()}catch(e){error=e;process.stderr.write('FINANCE_LOCAL_CORS_BROWSER_FAIL '+String(e?.stack||e)+'\n')}
finally{
  try{if(context)await context.close()}catch{}
  try{if(browser)await browser.close()}catch{}
  try{
    if(worker?.exitCode===null){
      worker.kill()
      for(let i=0;i<25&&worker.exitCode===null;i++)await sleep(150)
    }
  }catch{}
  try{lifecycleAction('Cleanup');lifecycleAction('VerifyAll')}catch(e){error=error||e}
}
if(error)process.exitCode=1
