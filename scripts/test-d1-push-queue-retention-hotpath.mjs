import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const retention = readFileSync(new URL('../apps/worker-api/src/core/operations/d1-retention-push-queue.js', import.meta.url), 'utf8')
const schema = readFileSync(new URL('../apps/worker-api/src/core/marketplace/push-subscriptions-core.js', import.meta.url), 'utf8')
const migration = readFileSync(new URL('../apps/worker-api/migrations/20260906_main_push_queue_terminal_retention_index.sql', import.meta.url), 'utf8')

const effectiveTimestamp = "date(COALESCE(NULLIF(processed_at, ''), NULLIF(updated_at, ''), created_at))"
const terminalStatuses = "status IN ('done', 'log_only', 'skipped')"
const indexName = 'idx_marketplace_push_sync_queue_terminal_retention'

assert.match(retention, /const PUSH_QUEUE_RETENTION_DAYS = 14/)
assert.match(retention, /const PUSH_QUEUE_BATCH_SIZE = 100/)
assert.match(retention, /const TERMINAL_STATUSES = \['done', 'log_only', 'skipped'\]/)
assert.ok(retention.includes(effectiveTimestamp), 'retention selector must keep the canonical effective terminal timestamp')
assert.ok(retention.includes(`INDEXED BY ${indexName}`), 'retention selector must force the production-proven terminal-retention index')
assert.match(retention, /await putArchiveObject[\s\S]*await deletePushQueueRows/, 'archive must stay before queue deletion')

for (const source of [schema, migration]) {
  assert.ok(source.includes(indexName), 'additive terminal-retention index must exist')
  assert.ok(source.includes(effectiveTimestamp), 'index expression must match the retention selector expression exactly')
  assert.ok(source.includes(terminalStatuses), 'partial index must contain only terminal queue statuses')
}

assert.doesNotMatch(migration, /\b(?:DROP|DELETE|UPDATE)\b/i, 'migration must remain additive-only')

console.log('PASS push queue retention hotpath contract')
