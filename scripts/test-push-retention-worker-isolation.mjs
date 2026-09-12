import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, '..')
const entryPath = path.join(repo, 'apps/worker-api/src/maintenance/push-retention-worker.js')
const configPath = path.join(repo, 'apps/worker-api/wrangler.push-retention.toml')
const retentionPath = path.join(repo, 'apps/worker-api/src/core/operations/d1-retention-push-queue.js')

const entry = fs.readFileSync(entryPath, 'utf8')
const config = fs.readFileSync(configPath, 'utf8')
const retention = fs.readFileSync(retentionPath, 'utf8')

assert.match(entry, /archiveMarketplacePushSyncQueue/)
assert.doesNotMatch(entry, /worker-scheduled-jobs|routes\/api|routes\/ads|syncApiOrders|runAdsAutomationCron/)
assert.match(entry, /archiveMarketplacePushSyncQueue\(env, now\)/)
assert.doesNotMatch(entry, /DELETE FROM|UPDATE marketplace_push_sync_queue/)

assert.match(config, /name = "huyvan-push-retention-worker"/)
assert.match(config, /binding = "DB"[\s\S]*database_name = "huyvan-analytics-db-cleanrepack-20260705"/)
assert.match(config, /binding = "LOG_DB"[\s\S]*database_name = "huyvan-logs-db"/)
assert.match(config, /binding = "LOG_R2"[\s\S]*bucket_name = "huyvan-logs"/)
assert.match(config, /crons = \["12 1 \* \* \*"\]/)
assert.doesNotMatch(config, /ADS_DB|REVIEW_DB|STORAGE|EVIDENCE_R2/)

assert.match(retention, /const PUSH_QUEUE_RETENTION_DAYS = 14/)
assert.match(retention, /const PUSH_QUEUE_BATCH_SIZE = 100/)
assert.match(retention, /const TERMINAL_STATUSES = \['done', 'log_only', 'skipped'\]/)
assert.match(retention, /INDEXED BY idx_marketplace_push_sync_queue_terminal_retention/)
assert.ok(retention.indexOf('await putArchiveObject') < retention.indexOf('await deletePushQueueRows'))

console.log('Push retention dedicated-worker isolation contract passed')
