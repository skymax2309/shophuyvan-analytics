// Real Chromium E2E of the immutable AGY frontend using explicitly synthetic LOCAL auth.
// No production requests, credentials, remote D1, vendor writes or persistent test servers.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';

const repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const root=path.resolve(process.argv[2]||path.join(repo,'apps','fe'));
const evidence=process.argv[3]||'';
const browserPath='C:/Program Files/Google/Chrome/Application/chrome.exe';
const checks=[],badStatic=[],external=[],runtimeErrors=[],rejectedWrites=[],fixtureReads=[];
function check(name,value,detail=''){
 const pass=Boolean(value);checks.push({name,pass,detail:String(detail).slice(0,300)});
 process.stdout.write((pass?'PASS ':'FAIL ')+name+(detail?' :: '+String(detail).slice(0,130):'')+'\n');
}
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript; charset=utf-8','.css':'text/css; charset=utf-8',
 '.json':'application/json','.webmanifest':'application/manifest+json','.svg':'image/svg+xml',
 '.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.woff2':'font/woff2'};
const json=(res,status,payload)=>{res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});res.end(JSON.stringify(payload))};
function auditLinkedResources(){
 const list=(dir,result=[])=>{for(const e of fs.readdirSync(dir,{withFileTypes:true})){const f=path.join(dir,e.name);if(e.isDirectory())list(f,result);else if(e.isFile())result.push(f)}return result};
 const files=list(root),html=files.filter(f=>f.endsWith('.html')),css=files.filter(f=>f.endsWith('.css')),missing=[];
 let references=0;
 const ignore=s=>!s||s.startsWith('#')||/^(?:data:|mailto:|tel:|javascript:|\/\/|https?:\/\/)/i.test(s)||s.includes('$'+'{')||s.includes('{{');
 function inspect(f,s){
  s=s.replace(/[?#].*$/,'').trim();if(ignore(s)||s.endsWith('/'))return;
  const target=s.startsWith('/')?path.resolve(root,'.'+s):path.resolve(path.dirname(f),s);
  if(!target.startsWith(root+path.sep))return;
  references++;
  if(!fs.existsSync(target))missing.push(path.relative(root,f).replaceAll('\\','/')+' -> '+s);
 }
 for(const f of html){
  const contents=fs.readFileSync(f,'utf8');
  for(const [tagName,tag] of [...contents.matchAll(/<(script|link|img|source)\b[^>]*>/gi)].map(m=>[m[1].toLowerCase(),m[0]])){
   const rel=(tag.match(/\brel\s*=\s*["']([^"']+)["']/i)||[])[1]||'';
   if(tagName==='link'&&!/(?:stylesheet|icon|manifest|preload|modulepreload|apple-touch-icon)/i.test(rel))continue;
   const src=(tag.match(/\b(?:src|href)\s*=\s*["']([^"']+)["']/i)||[])[1];if(src)inspect(f,src);
  }
 }
 for(const f of css)for(const m of fs.readFileSync(f,'utf8').matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/gi))inspect(f,m[1]);
 return {htmlPages:html.length,cssFiles:css.length,references,missing};
}
const sourceAudit=auditLinkedResources();
const server=http.createServer((req,res)=>{
 const requestUrl=new URL(req.url,'http://127.0.0.1');
 let rel;try{rel=decodeURIComponent(requestUrl.pathname)}catch{res.writeHead(400).end();return}
 if(rel.startsWith('/api/')){
  if(req.method!=='GET'&&req.method!=='HEAD'&&req.method!=='OPTIONS'){
   rejectedWrites.push({method:req.method,path:rel});
   json(res,403,{ok:false,error:'LOCAL_E2E_WRITE_FORBIDDEN'});return;
  }
  fixtureReads.push(rel);
  if(rel==='/api/admin/auth/me'){
   if(req.headers.authorization==='Bearer fixture-admin-session')
     json(res,200,{ok:true,user:{id:'fixture-only',username:'agy_e2e',role:'admin',role_label:'Admin'}});
   else json(res,401,{ok:false,error:'LOCAL_E2E_UNAUTHENTICATED'});
   return;
  }
  json(res,200,{ok:true,data:[],orders:[],items:[],total:0,stats:{},summary:{},shops:[],badges:{}});
  return;
 }
 if(rel==='/'||rel.endsWith('/'))rel=rel.replace(/\/+$/,'')+'/index.html';
 const f=path.resolve(root,'.'+rel);
 if(!f.startsWith(root+path.sep)||!fs.existsSync(f)||!fs.statSync(f).isFile()){
  badStatic.push({path:rel,status:404});res.writeHead(404).end('Not found');return;
 }
 res.writeHead(200,{'content-type':types[path.extname(f).toLowerCase()]||'application/octet-stream',
   'cache-control':'no-store','x-content-type-options':'nosniff'});
 res.end(fs.readFileSync(f));
});
let browser=null;
async function setRoute(context,base){
 await context.route('**/*',route=>{
  const u=route.request().url();
  if(u.startsWith(base+'/'))return route.continue();
  external.push({method:route.request().method(),url:u.slice(0,150)});
  return route.abort('blockedbyclient');
 });
}
try{
 if(!fs.existsSync(browserPath))throw Error('CHROME_NOT_INSTALLED');
 if(!fs.statSync(root).isDirectory())throw Error('SOURCE_ROOT_MISSING');
 await new Promise((resolve,reject)=>server.listen(0,'127.0.0.1',e=>e?reject(e):resolve()));
 const base='http://127.0.0.1:'+server.address().port;
 browser=await chromium.launch({executablePath:browserPath,headless:process.env.SHV_E2E_HEADED!=='1',
   args:['--no-first-run','--disable-extensions','--disable-background-networking']});
 const unauth=await browser.newContext({viewport:{width:1365,height:900},serviceWorkers:'block'});
 await setRoute(unauth,base);
 const noToken=await unauth.newPage();
 await noToken.goto(base+'/pages/oms-dashboard.html',{waitUntil:'domcontentloaded',timeout:12000});
 await noToken.waitForTimeout(850);
 check('real auth guard redirects missing session to login',new URL(noToken.url()).pathname==='/pages/login.html',new URL(noToken.url()).pathname);
 check('login form actually present',await noToken.locator('#loginForm').count()>0);
 const loginIcon=noToken.locator('link[rel="icon"]');
 const iconHref=await loginIcon.getAttribute('href',{timeout:1500}).catch(()=>null);
 check('login uses canonical SVG favicon',iconHref==='/icons/shophuyvan-icon.svg');
 const iconResponse=iconHref&&iconHref.startsWith('/')&&!iconHref.startsWith('//')?await noToken.request.get(base+iconHref):null;
 check('login favicon HTTP 200 SVG',iconResponse?.status()===200&&/image\/svg\+xml/i.test(iconResponse.headers()['content-type']||''));
 await unauth.close();
 const context=await browser.newContext({viewport:{width:1365,height:900},locale:'vi-VN',serviceWorkers:'block'});
 await context.addInitScript(()=>{
  window.SHV_API=location.origin;
  localStorage.setItem('shv_admin_token','fixture-admin-session');
  localStorage.setItem('shv_admin_user',JSON.stringify({id:'fixture-only',username:'agy_e2e',role:'admin',role_label:'Admin'}));
 });
 await setRoute(context,base);
 const pages=[
  {label:'home',uri:'/',selector:'#homeModuleGrid'},
  {label:'OMS',uri:'/pages/oms-dashboard.html',selector:'.shv-tabs-row'},
  {label:'import',uri:'/pages/import-orders.html',selector:'#btnImport'}
 ];
 for(const item of pages){
  const p=await context.newPage();
  p.on('pageerror',err=>runtimeErrors.push({page:item.label,message:err.message.slice(0,350)}));
  const response=await p.goto(base+item.uri,{waitUntil:'domcontentloaded',timeout:15000});
  await p.waitForTimeout(950);
  check(item.label+' entry HTTP 200',response?.status()===200,String(response?.status()));
  check(item.label+' retains its own page after LOCAL fixture auth',new URL(p.url()).pathname===item.uri,item.uri+' -> '+new URL(p.url()).pathname);
  check(item.label+' primary DOM',await p.locator(item.selector).count()>0,item.selector);
  if(item.label==='home'){
   const state=await p.evaluate(()=>({modules:document.querySelectorAll('#homeModuleGrid a').length,title:document.title}));
   check('home module links rendered',state.modules>=5,JSON.stringify(state));
  }
  if(item.label==='OMS'){
   const state=await p.evaluate(()=>({recalc:typeof window.ShvRecalcStatus,component:document.querySelector('#shv-recalc-status-oms')?.dataset.recalcState||null,tabCount:document.querySelectorAll('.shv-tabs-row button').length,sidebar:document.querySelector('[data-shell-sidebar]')?.childElementCount||0}));
   check('OMS recalculation component loaded',state.recalc==='object'&&state.component==='idle',JSON.stringify(state));
   check('OMS order tabs present',state.tabCount>=3,JSON.stringify(state));
   check('OMS sidebar loads',state.sidebar>0,JSON.stringify(state));
   const toggler=p.locator('#omsToolsToggle');
   if(await toggler.count()){
    await toggler.click({timeout:3000}).catch(e=>runtimeErrors.push({page:'OMS tools',message:e.message.slice(0,190)}));
    const expanded=await toggler.getAttribute('aria-expanded',{timeout:2000}).catch(()=>null);
    check('OMS tools interaction',expanded==='true',String(expanded));
   }else check('OMS tools interaction',false,'toggle missing');
  }
  if(item.label==='import'){
   const file=p.locator('#file');
   check('Import input accepts xlsx',await file.count()>0&&(await file.getAttribute('accept',{timeout:1500})||'').includes('xlsx'));
  }
  await p.close();
 }
 const mobile=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:'block'});
 await mobile.addInitScript(()=>{
  window.SHV_API=location.origin;
  localStorage.setItem('shv_admin_token','fixture-admin-session');
  localStorage.setItem('shv_admin_user',JSON.stringify({id:'fixture-only',username:'agy_e2e',role:'admin'}));
 });
 await setRoute(mobile,base);
 const page=await mobile.newPage();
 const response=await page.goto(base+'/pages/oms-dashboard.html',{waitUntil:'domcontentloaded',timeout:15000});
 await page.waitForTimeout(900);
 check('mobile OMS HTTP 200',response?.status()===200);
 check('mobile OMS menu control exists',await page.locator('.shv-shell-mobile-toggle').count()>0);
 await mobile.close();
 const uniques=[...new Set(badStatic.map(x=>x.path))];
 check('all internal HTML/CSS asset references resolve',sourceAudit.missing.length===0,JSON.stringify(sourceAudit).slice(0,250));
 check('zero missing static assets in browser',uniques.length===0,JSON.stringify(uniques.slice(0,20)));
 check('no production or vendor writes',external.every(x=>x.method==='GET')&&rejectedWrites.every(x=>x.method!=='GET'),JSON.stringify({blockedExternal:external.length,rejectedLocalWrites:rejectedWrites.length}));
 const report={schema:'shv-agy-frontend-browser-e2e/v1',sourceRoot:root,
  checkedAtUtc:new Date().toISOString(),testMode:'LOCAL_SYNTHETIC_ADMIN_AUTH_AND_API',
  noProductionWrites:true,checks,assetReferenceAudit:sourceAudit,missingAssets:uniques,
  blockedExternalRequests:external.length,blockedExternalSample:external.slice(0,8),
  fixtureReadRequests:fixtureReads.length,rejectedLocalWrites:rejectedWrites.length,
  runtimeErrors:runtimeErrors.slice(0,30),pass:checks.every(c=>c.pass)};
 if(evidence){fs.mkdirSync(path.dirname(evidence),{recursive:true});fs.writeFileSync(evidence,JSON.stringify(report,null,2)+'\n')}
 process.stdout.write('BROWSER_E2E='+JSON.stringify({passed:checks.filter(x=>x.pass).length,total:checks.length,errors:runtimeErrors.length,missingAssets:uniques.length})+'\n');
 if(!report.pass)process.exitCode=2;
}catch(err){
 process.stderr.write('BROWSER_E2E_ERROR='+String(err.stack||err)+'\n');
 process.exitCode=2;
}finally{
 if(browser)await browser.close();
 if(server.listening)await new Promise(resolve=>server.close(resolve));
}
