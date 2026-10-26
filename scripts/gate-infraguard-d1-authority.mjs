/**
 * ShopHuyVan D1 fail-closed machine gate.
 * Source-mode: offline CI check for one trusted quota authority and safe runtime boundary.
 * Release-mode: source check + delegation to the canonical InfraGuard read-only release gate.
 * Neither mode deploys, changes data, restarts apps, nor grants D1-010 release approval.
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..')
const API=path.join(ROOT,'apps','worker-api','src')
const files={
 guard:'core/operations/d1-quota-guard.js',
 worker:'index.js',
 job:'routes/jobs/index.js',
 cron:'cron/worker-scheduled-jobs.js'
}
const mode = process.argv.includes('--release') ? 'release' : 'source'
export function evaluateSourceContract(parts) {
  const reasons=[]
  if(!parts.guard || !parts.worker || !parts.job || !parts.cron) return {ok:false,reasons:['D1_SOURCE_CONTRACT_MISSING']}
  // No externally controlled quota simulation. Test-only dependency injection is allowed outside Worker.
  if(/(?:request|req)\.headers\s*(?:\?\.)?\.get\s*\(\s*['"]x-d1-simulated-/i.test(parts.guard) ||
     /headers\s*\.\s*get\s*\(\s*['"]x-d1-simulated-/i.test(parts.guard))
    reasons.push('D1_UNTRUSTED_QUOTA_HEADER_OVERRIDE')
  // In-isolate RAM cannot serve as the account-wide quota authority.
  if(/(?:estimatedReads|estimatedWrites)\s*\/\s*D1_LIMITS\./.test(parts.guard) ||
     /provenance\s*=\s*['"]ISOLATE_ESTIMATED['"]/.test(parts.guard))
    reasons.push('D1_ISOLATE_ESTIMATE_USED_AS_AUTHORITY')
  for(const [key,regex] of [
    ['worker',/\b(?:getQuotaStatus|resolveQuotaStatus)\s*\(/],
    ['job',/\b(?:getQuotaStatus|resolveQuotaStatus)\s*\(/],
    ['cron',/\b(?:getQuotaStatus|resolveQuotaStatus)\s*\(/]
  ]) if(!regex.test(parts[key])) reasons.push('D1_QUOTA_ROUTE_NOT_WIRED_'+key.toUpperCase())
  if(/d1AnalyticsAdaptiveGroups|api\.cloudflare\.com\/client\/v4\/graphql/.test(parts.guard+parts.worker+parts.job+parts.cron+(parts.extra||'')))
    reasons.push('D1_DUPLICATE_ACCOUNT_METRICS_OWNER')
  return {ok:reasons.length===0,reasons}
}
function findProductionAccountQuotaMonitor(directory) {
  let content=''
  for(const entry of fs.readdirSync(directory,{withFileTypes:true})) {
    const full=path.join(directory,entry.name)
    if(entry.isDirectory()) content+=findProductionAccountQuotaMonitor(full)
    else if(entry.isFile() && /\.(?:m?js)$/.test(entry.name)) {
      const source=fs.readFileSync(full,'utf8')
      if(/d1AnalyticsAdaptiveGroups|api\.cloudflare\.com\/client\/v4\/graphql/.test(source)) content+=source
    }
  }
  return content
}
export function checkProjectSource(root=ROOT) {
  const parts={}
  for(const [key,rel] of Object.entries(files)) {
    try {parts[key]=fs.readFileSync(path.join(root,'apps','worker-api','src',rel),'utf8')}
    catch {parts[key]=''}
  }
  try {parts.extra=findProductionAccountQuotaMonitor(path.join(root,'apps','worker-api','src'))}
  catch {return {ok:false,reasons:['D1_SOURCE_MONITOR_SCAN_FAILED']}}
  return evaluateSourceContract(parts)
}
if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const src=checkProjectSource()
  let infra={ok:true,reasons:[]}
  if(mode==='release') {
    const infraRoot=process.env.INFRAGUARD_ROOT || 'D:\\InfraGuard'
    const checker=path.join(infraRoot,'scripts','gate-d1-release-authority.mjs')
    if(!fs.existsSync(checker)) infra={ok:false,reasons:['D1_INFRA_AUTHORITY_UNAVAILABLE']}
    else {
      const outcome=spawnSync(process.execPath,[checker],{encoding:'utf8',timeout:12000,windowsHide:true,shell:false})
      try { infra=JSON.parse((outcome.stdout||'').trim()) }
      catch {infra={ok:false,reasons:['D1_INFRA_GATE_OUTPUT_INVALID']} }
      if(outcome.error||outcome.status!==0||infra.ok!==true)infra.ok=false
    }
  }
  const result={gate:'SHV_INFRA_D1_BOUNDARY',mode,ok:src.ok&&infra.ok,
    reasons:[...src.reasons,...(infra.reasons||[])],source:src,releaseAuthority:mode==='release'?infra:'NOT_RUN_SOURCE_ONLY',
    reminder:'Production D1-010 release remains blocked separately.'}
  process.stdout.write(JSON.stringify(result)+'\n')
  if(!result.ok)process.exitCode=2
}
