// Fail-closed, token-free ADS Archive predeploy boundary check.
// This tool never changes Cloudflare resources or calls marketplace APIs.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const THIS_FILE = fileURLToPath(import.meta.url)
const REPO = path.resolve(path.dirname(THIS_FILE), '..')
const SHOP = path.resolve(REPO, '..')
const INFRA_URL = 'http://127.0.0.1:17845/api/state'
const HEX32 = /^[a-f0-9]{32}$/i
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i

export function parseWorkerBindings(text) {
  const raw = String(text ?? '')
  const parsed = { accountId: '', d1: [], r2: [] }
  let section = ''
  for (const line of raw.split(/\r?\n/)) {
    const row = line.trim()
    if (row === '[[d1_databases]]') { section = 'd1'; parsed.d1.push({}); continue }
    if (row === '[[r2_buckets]]') { section = 'r2'; parsed.r2.push({}); continue }
    if (row.startsWith('[')) { section = ''; continue }
    const match = /^([a-z_]+)\s*=\s*"([^"]*)"/.exec(row)
    if (!match) continue
    const key = match[1]
    const value = match[2]
    if (key === 'account_id' && !section) parsed.accountId = value
    if (section && parsed[section].length) parsed[section].at(-1)[key] = value
  }
  return parsed
}

export function assessAdsArchiveBoundary(input, now = Date.now()) {
  const reasons = new Set()
  const ads = parseWorkerBindings(input?.adsWrangler)
  const main = parseWorkerBindings(input?.mainWrangler)
  const s2a = input?.s2aBinding
  const deploy = input?.shopDeployment
  const inventory = input?.infraState
  const cf = deploy?.route?.cloudflare
  const id = ads.accountId
  const s2aId = s2a?.cloudflare?.accountId

  if (!HEX32.test(id)) reasons.add('ADS_ACCOUNT_ID_INVALID')
  if (!HEX32.test(main.accountId)) reasons.add('CORE_ACCOUNT_ID_INVALID')
  if (!HEX32.test(s2aId ?? '') || String(s2a?.projectId ?? '').toLowerCase() !== 's2a-hkd')
    reasons.add('S2A_PROJECT_BINDING_UNVERIFIED')
  if (HEX32.test(id) && id === s2aId) reasons.add('BLOCKED_SHARED_S2A_ACCOUNT')
  if (HEX32.test(id) && id === main.accountId) reasons.add('BLOCKED_SHARED_CORE_QUOTA')
  if (deploy?.projectId !== 'shophuyvan-analytics' || !Array.isArray(cf?.accountIds)
      || !cf.accountIds.includes(id)) reasons.add('ADS_ACCOUNT_NOT_PROJECT_AUTHORIZED')
  if (cf?.status !== 'ready') reasons.add('SHOPHUYVAN_CLOUDFLARE_RELEASE_DISABLED')

  const timestamp = Date.parse(inventory?.updatedAt ?? '')
  if (!Number.isFinite(timestamp) || timestamp > now + 60000
      || now - timestamp > 6 * 60 * 60 * 1000)
    reasons.add('INFRAGUARD_INVENTORY_STALE_OR_INVALID')
  const accounts = inventory?.cloudflare?.accounts
  if (!Array.isArray(accounts) || accounts.length < 1 || accounts.length > 100)
    reasons.add('INFRAGUARD_ACCOUNTS_NOT_VERIFIED')
  const matches = Array.isArray(accounts) ? accounts.filter(a => a?.id === id) : []
  if (matches.length !== 1 || matches[0]?.status !== 'ok')
    reasons.add('ADS_TARGET_ACCOUNT_NOT_HEALTHY_OR_UNIQUE')

  const d1 = ads.d1.filter(x => x.binding === 'ADS_INDEX_DB')
  const r2 = ads.r2.filter(x => x.binding === 'ADS_ARCHIVE_R2')
  if (d1.length !== 1 || !d1[0].database_name || !UUID.test(d1[0].database_id ?? ''))
    reasons.add('ADS_D1_BINDING_INVALID')
  if (r2.length !== 1 || !r2[0].bucket_name) reasons.add('ADS_R2_BINDING_INVALID')

  const account = matches.length === 1 ? matches[0] : null
  const liveD1 = Array.isArray(account?.d1) ? account.d1 : []
  const liveR2 = Array.isArray(account?.r2) ? account.r2 : []
  const d1Match = d1.length === 1 && liveD1.some(x =>
    x.name === d1[0].database_name && x.uuid === d1[0].database_id)
  const r2Match = r2.length === 1 && liveR2.some(x => x.name === r2[0].bucket_name)
  if (!d1Match) reasons.add('ADS_D1_TARGET_NOT_PRESENT_AND_UUID_VERIFIED')
  if (!r2Match) reasons.add('ADS_R2_TARGET_NOT_PRESENT')
  const deployed = Array.isArray(account?.workers)
    && account.workers.some(x => x.name === 'shv-ads-archive-api')

  // READY means only that local resource/account scope is safe for an operator
  // to consider the separately gated deploy; it never claims production E2E.
  const ready = reasons.size === 0
  return {
    status: ready ? 'READY_FOR_SEPARATE_RELEASE_APPROVAL' : 'BLOCKED',
    codes: [...reasons].sort(),
    checks: { exactD1Matched: d1Match, exactR2Matched: r2Match,
      adsWorkerCurrentlyDeployed: Boolean(deployed),
      destinationDifferentFromS2A: id !== s2aId,
      destinationDifferentFromCore: id !== main.accountId },
    providerMutation: false
  }
}

async function main() {
  try {
    const read = file => fs.readFileSync(file, 'utf8')
    const response = await fetch(INFRA_URL, { method: 'GET',
      signal: AbortSignal.timeout(7500) })
    if (!response.ok) throw Error('infra_inventory_http_unavailable')
    const infraState = await response.json()
    const result = assessAdsArchiveBoundary({
      adsWrangler: read(path.join(REPO, 'apps/ads-archive-worker/wrangler.toml')),
      mainWrangler: read(path.join(REPO, 'apps/worker-api/wrangler.toml')),
      s2aBinding: JSON.parse(read(process.env.S2A_BINDING_PATH
        || 'D:\\S2A-HKD\\.deploy\\project-binding.json')),
      shopDeployment: JSON.parse(read(path.join(REPO, '.deploy/deploy.project.json'))),
      infraState
    })
    process.stdout.write(JSON.stringify(result) + '\n')
    if (result.status !== 'READY_FOR_SEPARATE_RELEASE_APPROVAL') process.exitCode = 2
  } catch {
    process.stdout.write(JSON.stringify({ status: 'BLOCKED',
      codes: ['AUDIT_SOURCES_UNAVAILABLE'], providerMutation: false }) + '\n')
    process.exitCode = 2
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === THIS_FILE) await main()
