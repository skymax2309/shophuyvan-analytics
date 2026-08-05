import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const source = await readFile(new URL('../apps/worker-api/src/cron/worker-scheduled-jobs.js', import.meta.url), 'utf8')

const scheduledStart = source.indexOf('export async function runWorkerScheduledJobs')
const scheduledSource = source.slice(scheduledStart)
const retentionCall = scheduledSource.indexOf('await runD1RetentionMaintenance')
const backupCall = scheduledSource.indexOf('await runLightweightBackup')
const tokenRefreshCall = scheduledSource.indexOf('await autoRefreshShopeeTokens')

assert.ok(scheduledStart >= 0, 'scheduled handler must exist')
assert.ok(retentionCall >= 0, 'scheduled handler must run D1 retention')
assert.ok(retentionCall < backupCall, 'D1 retention must run before the daily backup workflow')
assert.ok(retentionCall < tokenRefreshCall, 'D1 retention must run before marketplace sync work')
assert.equal(
  (source.match(/await runD1RetentionMaintenance/g) || []).length,
  1,
  'scheduled retention must have one canonical invocation'
)

console.log('D1 scheduled retention-first contract passed')
