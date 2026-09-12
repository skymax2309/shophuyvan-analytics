import fs from 'node:fs'

const read = path => fs.readFileSync(path, 'utf8')
const assert = (condition, message) => {
  if (!condition) throw new Error(message)
}

const cron = read('apps/worker-api/src/cron/ads-automation.js')
const loadCampaignStart = cron.indexOf('async function loadCampaignRows')
const loadDecisionStart = cron.indexOf('async function loadDecisionReadModel')
const runCronStart = cron.indexOf('export async function runAdsAutomationCron')
assert(loadCampaignStart >= 0 && loadDecisionStart > loadCampaignStart, 'ADS campaign loader missing')
assert(runCronStart >= 0, 'ADS cron entrypoint missing')

const campaignLoader = cron.slice(loadCampaignStart, loadDecisionStart)
assert(campaignLoader.includes('6 * 86400 * 1000'), 'ADS evaluation must use the latest 7 calendar days')
assert(campaignLoader.includes("const conds = ['snapshot_date >= ?']"), 'ADS campaign query must always be date bounded')
assert(campaignLoader.includes('INDEXED BY idx_ads_campaign_snapshots_retention'), 'ADS campaign query must force the production date-range index')
assert(campaignLoader.includes('COUNT(DISTINCT snapshot_date) AS metric_days'), 'ADS metric-day contract changed unexpectedly')

const decisionLoader = cron.slice(loadDecisionStart, cron.indexOf('async function loadProductCoreReadModel', loadDecisionStart))
assert(!decisionLoader.includes('snapshot_date'), 'ADS decision read-model must not inherit campaign snapshot predicates')

const cronEntry = cron.slice(runCronStart, cron.indexOf('export const ADS_AUTOMATION_CRON_TEST_ONLY', runCronStart))
assert(!cronEntry.includes('await ensureAdsAutomationSchema(env)'), 'ADS cron must not run schema ensure twice per cycle')
assert(cronEntry.includes('loadEnabledAdsAutomationSettings(env)'), 'ADS cron settings load missing')

const metrics = read('apps/worker-api/src/routes/ads/dashboard-metrics.js')
assert(metrics.includes('CREATE INDEX IF NOT EXISTS idx_ads_campaign_snapshots_retention'), 'ADS retention index ensure missing')
assert(metrics.includes('ON marketplace_ads_campaign_snapshots(snapshot_date, id)'), 'ADS retention index definition changed')

console.log('ADS D1 hotpath phase3 regression passed')