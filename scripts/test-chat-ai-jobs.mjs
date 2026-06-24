import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  claimChatAiJob,
  completeChatAiJob,
  createChatAiJob,
  getChatAiJob,
  heartbeatChatAiJob
} from '../apps/chat-worker-api/src/core/chat-ai-job-core.js'
import { writeLine } from './test-output.mjs'

const root = resolve(import.meta.dirname, '..')
const read = relativePath => readFileSync(resolve(root, relativePath), 'utf8')

const migration = read('apps/chat-worker-api/migrations/20260613_chat_ai_jobs.sql')
const docsMigration = read('docs/migrations/015_chat_ai_jobs.sql')
const route = read('apps/chat-worker-api/src/routes/ai-jobs.js')
const index = read('apps/chat-worker-api/src/index.js')
const policy = read('apps/chat-worker-api/src/core/ai-policy-core.js')
const frontend = read('apps/fe/js/dashboard/chat/ai-suggest.js')

assert.equal(docsMigration, migration, 'docs Chat AI migration must mirror app migration')
for (const token of [
  'chat_ai_jobs',
  'idempotency_key',
  'lease_token',
  'lease_expires_at',
  'suggestion_id',
  'idx_chat_ai_jobs_claim'
]) {
  assert(migration.includes(token), `Chat AI migration missing ${token}`)
}
assert(route.includes('CHAT_AI_JOBS_TOKEN'), 'runner route must support dedicated token')
assert(route.includes('BROWSER_HELPER_SECRET'), 'runner route must support existing local helper secret')
assert(route.includes('materializeQueuedChatAiSuggestion'), 'complete route must materialize through Chat Core')
assert(route.includes('job: uiJob(job)'), 'public job status route must return a sanitized job')
assert.match(route, /params\.list[\s\S]+requireRunnerAuth/, 'job list route must require runner auth')
assert(index.includes('/api/chat/ai-jobs/claim'), 'Chat Worker router missing claim route')
assert(index.includes('/api/chat/ai-jobs/'), 'Chat Worker router missing job status route')
assert(policy.includes('CHAT_AI_DELIVERY'), 'Chat AI policy missing delivery feature flag')
assert(policy.includes('pool_scheduler'), 'Chat AI policy missing pool scheduler mode')
assert(!policy.includes('127.0.0.1:7096'), 'Cloudflare Worker must not call localhost')
assert(frontend.includes('/api/chat/ai-jobs/'), 'Chat frontend must poll queued jobs')
assert(frontend.includes('POLL_ATTEMPTS'), 'Chat frontend must bound polling')
assert(frontend.includes("data.status === 'done'"), 'Chat frontend must reuse completed idempotent jobs without another pending state')

const env = {}
const created = await createChatAiJob(env, {
  conversation_id: 'conv-1',
  message_id: 'msg-1',
  channel: 'shopee',
  shop_id: 'shop-1',
  payload: {
    prompt_messages: [{ role: 'user', content: 'Tra loi ngan gon' }],
    provider_order: ['chatgpt', 'claude']
  }
}, { id: 'test' })
assert.equal(created.ok, true)
assert.equal(created.action, 'created')

const duplicate = await createChatAiJob(env, {
  conversation_id: 'conv-1',
  message_id: 'msg-1'
}, { id: 'test' })
assert.equal(duplicate.action, 'idempotent')
assert.equal(duplicate.job.id, created.job.id)

const claimed = await claimChatAiJob(env, { runner_id: 'runner-1', lease_seconds: 120 })
assert.equal(claimed.ok, true)
assert.equal(claimed.job.status, 'running')
assert.ok(claimed.job.lease_token)

const heartbeat = await heartbeatChatAiJob(env, claimed.job.id, {
  runner_id: 'runner-1',
  lease_token: claimed.job.lease_token,
  lease_seconds: 180
})
assert.equal(heartbeat.ok, true)

let materializeCount = 0
env.__CHAT_CORE_MEMORY.ai_suggestions.push({
  id: 'ai-1',
  conversation_id: 'conv-1',
  message_id: 'msg-1',
  suggested_text: 'Dạ shop sẽ kiểm tra và phản hồi mình ngay ạ.',
  prompt_context: '{}',
  policy_status: 'needs_review',
  final_state: 'draft',
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString()
})
const completed = await completeChatAiJob(env, claimed.job.id, {
  runner_id: 'runner-1',
  lease_token: claimed.job.lease_token,
  status: 'done',
  provider: 'chatgpt',
  result: { text: 'Dạ shop sẽ kiểm tra và phản hồi mình ngay ạ.' }
}, {
  materialize: async () => {
    materializeCount += 1
    return { ok: true, suggestion: env.__CHAT_CORE_MEMORY.ai_suggestions[0] }
  }
})
assert.equal(completed.ok, true)
assert.equal(completed.status, 'done')
assert.equal(materializeCount, 1)

const repeated = await completeChatAiJob(env, claimed.job.id, {
  runner_id: 'runner-1',
  lease_token: claimed.job.lease_token,
  status: 'done',
  result: { text: 'No duplicate' }
}, {
  materialize: async () => {
    materializeCount += 1
    return { ok: true, suggestion: env.__CHAT_CORE_MEMORY.ai_suggestions[0] }
  }
})
assert.equal(repeated.ok, false)
assert.equal(repeated.error, 'job_lease_conflict')
assert.equal(materializeCount, 1)

const stored = await getChatAiJob(env, claimed.job.id)
assert.equal(stored.status, 'done')
assert.equal(stored.suggestion.id, 'ai-1')

writeLine('Chat AI job queue checks passed')
