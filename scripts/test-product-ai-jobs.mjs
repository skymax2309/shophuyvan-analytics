import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { writeLine } from './test-output.mjs'

const root = resolve(import.meta.dirname, '..')
const read = relativePath => readFileSync(resolve(root, relativePath), 'utf8')

const appMigration = read('apps/worker-api/migrations/20260613_product_core_ai_jobs.sql')
const docsMigration = read('docs/migrations/014_product_core_ai_jobs.sql')
assert.equal(docsMigration, appMigration, 'docs migration must mirror app migration')

const lowerSql = appMigration.toLowerCase()
assert.match(lowerSql, /create table if not exists product_ai_jobs/, 'migration must create Product Core AI jobs')
assert.match(lowerSql, /idempotency_key text not null unique/, 'jobs must be idempotent')
assert.match(lowerSql, /lease_token text/, 'runner claims must use a lease token')
assert.match(lowerSql, /lease_expires_at text/, 'runner claims must expire')
assert.match(lowerSql, /max_attempts integer not null default 3/, 'jobs must have a retry ceiling')
assert.match(lowerSql, /idx_product_ai_jobs_claim/, 'claim query needs an index')
assert.doesNotMatch(lowerSql, /\bdrop\s+(table|index|column)\b|\bdelete\s+from\b|\btruncate\b/, 'migration must be additive')

const route = read('apps/worker-api/src/routes/product-core/index.js')
for (const endpoint of [
  '/api/product-core/ai-jobs',
  '/api/product-core/ai-jobs/claim'
]) {
  assert(route.includes(endpoint), `route missing ${endpoint}`)
}
assert.match(route, /\(heartbeat\|complete\)/, 'route missing heartbeat/complete actions')
assert.match(route, /runner_service_auth_required/, 'claim/heartbeat/complete must reject browser users')

const core = read('apps/worker-api/src/core/products/product-ai-job-core.js')
for (const token of [
  'product_knowledge_draft',
  'idempotency_key',
  'lease_expires_at',
  'lease_owner',
  'next_retry_at',
  'createProductKnowledge',
  "approval_status: 'draft'"
]) {
  assert(core.includes(token), `Product AI job core missing ${token}`)
}
assert.match(core, /status = 'queued'/, 'claim must only lease queued work')
assert.match(core, /status = 'running'/, 'claim must mark work running')
assert.match(core, /status = 'completing'/, 'completion must acquire an atomic materialization lock')
assert.match(core, /lease_token = \?/, 'runner writes must verify lease ownership')
assert.match(core, /result_invalid/, 'invalid AI output must not create Product Knowledge')
assert.match(core, /knowledge_materialization_failed/, 'materialization failures must close the lease')

writeLine('Product Core AI job contract checks passed')
