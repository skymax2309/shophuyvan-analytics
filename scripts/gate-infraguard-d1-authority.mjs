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
const API=path.join(ROOT,'services','app','src')
const files={
 guard:'core/d1-quota-guard.ts',
 worker:'index.ts',
 job:'modules/ops/cron-reconciler.service.ts',
 cron:'index.ts'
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
  if(!fs.existsSync(directory)) return ''
  let content=''
  for(const entry of fs.readdirSync(directory,{withFileTypes:true})) {
    const full=path.join(directory,entry.name)
    if(entry.isDirectory()) content+=findProductionAccountQuotaMonitor(full)
    else if(entry.isFile() && /\.(?:m?js|ts)$/.test(entry.name)) {
      const source=fs.readFileSync(full,'utf8')
      if(/d1AnalyticsAdaptiveGroups|api\.cloudflare\.com\/client\/v4\/graphql/.test(source)) content+=source
    }
  }
  return content
}
export function checkProjectSource(root=ROOT) {
  const parts={}
  const coreDir=path.join(root,'services','app','src')
  for(const [key,rel] of Object.entries(files)) {
    try {parts[key]=fs.readFileSync(path.join(coreDir,rel),'utf8')}
    catch {parts[key]=''}
  }
  try {
    let extra=findProductionAccountQuotaMonitor(coreDir)
    const legacyDir=path.join(root,'apps','worker-api','src')
    if(fs.existsSync(legacyDir)) extra+=findProductionAccountQuotaMonitor(legacyDir)
    parts.extra=extra
  }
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
