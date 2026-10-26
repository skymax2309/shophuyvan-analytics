import assert from 'node:assert/strict'
import {evaluateSourceContract,checkProjectSource} from './gate-infraguard-d1-authority.mjs'
const stub={guard:'export function getQuotaStatus() { return {level:"NORMAL"} }',
  worker:'getQuotaStatus(env,request)',job:'getQuotaStatus(env,request)',cron:'getQuotaStatus(env)'}
assert.equal(evaluateSourceContract(stub).ok,true)
assert(evaluateSourceContract({...stub,guard:"request.headers.get('x-d1-simulated-level')"}).reasons.includes('D1_UNTRUSTED_QUOTA_HEADER_OVERRIDE'))
assert(evaluateSourceContract({...stub,guard:"provenance = 'ISOLATE_ESTIMATED'"}).reasons.includes('D1_ISOLATE_ESTIMATE_USED_AS_AUTHORITY'))
assert(evaluateSourceContract({...stub,job:'no guard'}).reasons.includes('D1_QUOTA_ROUTE_NOT_WIRED_JOB'))
assert(evaluateSourceContract({...stub,guard:'d1AnalyticsAdaptiveGroups'}).reasons.includes('D1_DUPLICATE_ACCOUNT_METRICS_OWNER'))
assert(evaluateSourceContract({...stub,extra:'d1AnalyticsAdaptiveGroups'}).reasons.includes('D1_DUPLICATE_ACCOUNT_METRICS_OWNER'))
const live=checkProjectSource()
assert.equal(live.ok,true,'Repaired current source must pass the gate (fixtures above still prove unsafe patterns are BLOCKED)')
assert.equal(live.reasons.length,0)
process.stdout.write('SHV D1 authority gate: 7/7 negative + integration checks PASS (repaired current code PASS, unsafe fixtures BLOCKED)\n')
