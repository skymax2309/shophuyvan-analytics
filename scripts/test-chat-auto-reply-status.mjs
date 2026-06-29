import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'

import worker from '../apps/chat-worker-api/src/index.js'
import { getAutoReplyStatus } from '../apps/chat-worker-api/src/core/auto-reply-status-core.js'
import { recordChatCronRun } from '../apps/chat-worker-api/src/core/cron-run-log-core.js'
import { writeLine } from './test-output.mjs'

function createSqliteEnv(extra = {}) {
  const sqlite = new DatabaseSync(':memory:')
  const env = {
    ...extra,
    __sqlite: sqlite,
    DB: {
      prepare(sql) {
        const statement = sqlite.prepare(sql)
        let bindings = []
        return {
          bind(...values) {
            bindings = values
            return this
          },
          async run() {
            return { meta: statement.run(...bindings) }
          },
          async all() {
            return { results: statement.all(...bindings) }
          },
          async first() {
            return statement.get(...bindings) || null
          }
        }
      }
    }
  }
  return env
}

function insertConversation(sqlite, row) {
  sqlite.prepare(`
    INSERT INTO chat_conversations (
      id, channel, shop_id, status, shop_chat_mode, send_capability,
      sync_capability, last_message_at, updated_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    row.id,
    row.channel,
    row.shop_id,
    row.status || 'open',
    row.shop_chat_mode || 'api',
    row.send_capability || 'bridge',
    row.sync_capability || 'polling_api',
    row.last_message_at,
    row.last_message_at,
    row.last_message_at
  )
}

function insertMessage(sqlite, row) {
  sqlite.prepare(`
    INSERT INTO chat_messages (
      id, channel, shop_id, conversation_id, sender_type, text,
      status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    row.id,
    row.channel,
    row.shop_id,
    row.conversation_id,
    row.sender_type,
    row.text || '',
    row.status || 'synced',
    row.created_at,
    row.created_at
  )
}

const now = Date.now()
const oldAt = new Date(now - 10 * 60 * 1000).toISOString()
const newAt = new Date(now - 60 * 1000).toISOString()
const staleAt = new Date(now - 48 * 60 * 60 * 1000).toISOString()

const env = createSqliteEnv({
  CHAT_AI_BACKEND_AUTO_SEND: 'enabled',
  CHAT_AI_BACKEND_AUTO_SEND_SCOPE: 'pilot',
  CHAT_AI_BACKEND_AUTO_SEND_ALLOWLIST: 'shopee:170044686'
})

await getAutoReplyStatus(env)
env.__sqlite.prepare(`
  INSERT OR REPLACE INTO chat_settings (id, settings_json, updated_at, created_at)
  VALUES (1, ?, ?, ?)
`).run(JSON.stringify({
  allow_auto_send: true,
  ai_mode: 'auto_send_guarded',
  auto_reply_minutes: 5,
  auto_reply_max_age_hours: 24
}), oldAt, oldAt)

await recordChatCronRun(env, {
  id: 'cron_status_ready',
  run_status: 'finished',
  trigger: 'test',
  candidate_groups: 4,
  synced_groups: 4,
  failed_groups: 0,
  auto_reply: {
    enabled: true,
    reason: 'backend_auto_reply_enabled_pilot',
    scope: 'pilot',
    allowlist_count: 1,
    candidates: 0,
    queued: 0,
    failed: 0
  },
  ran_at: oldAt
})

insertConversation(env.__sqlite, {
  id: 'conv_ready',
  channel: 'shopee',
  shop_id: '170044686',
  last_message_at: oldAt
})
insertMessage(env.__sqlite, {
  id: 'msg_ready',
  channel: 'shopee',
  shop_id: '170044686',
  conversation_id: 'conv_ready',
  sender_type: 'customer',
  created_at: oldAt
})

insertConversation(env.__sqlite, {
  id: 'conv_shop_latest',
  channel: 'shopee',
  shop_id: '170044686',
  last_message_at: oldAt
})
insertMessage(env.__sqlite, {
  id: 'msg_shop_latest',
  channel: 'shopee',
  shop_id: '170044686',
  conversation_id: 'conv_shop_latest',
  sender_type: 'shop',
  created_at: oldAt
})

insertConversation(env.__sqlite, {
  id: 'conv_too_new',
  channel: 'shopee',
  shop_id: '170044686',
  last_message_at: newAt
})
insertMessage(env.__sqlite, {
  id: 'msg_too_new',
  channel: 'shopee',
  shop_id: '170044686',
  conversation_id: 'conv_too_new',
  sender_type: 'customer',
  created_at: newAt
})

insertConversation(env.__sqlite, {
  id: 'conv_active_suggestion',
  channel: 'shopee',
  shop_id: '170044686',
  last_message_at: oldAt
})
insertMessage(env.__sqlite, {
  id: 'msg_active_suggestion',
  channel: 'shopee',
  shop_id: '170044686',
  conversation_id: 'conv_active_suggestion',
  sender_type: 'customer',
  created_at: oldAt
})
env.__sqlite.prepare(`
  INSERT INTO ai_suggestions (
    id, conversation_id, message_id, suggested_text, final_state, created_at, updated_at
  ) VALUES ('ai_active', 'conv_active_suggestion', 'msg_active_suggestion', 'draft', 'draft', ?, ?)
`).run(oldAt, oldAt)

insertConversation(env.__sqlite, {
  id: 'conv_stale_customer',
  channel: 'shopee',
  shop_id: '170044686',
  last_message_at: staleAt
})
insertMessage(env.__sqlite, {
  id: 'msg_stale_customer',
  channel: 'shopee',
  shop_id: '170044686',
  conversation_id: 'conv_stale_customer',
  sender_type: 'customer',
  created_at: staleAt
})

insertConversation(env.__sqlite, {
  id: 'conv_not_allowed',
  channel: 'lazada',
  shop_id: '200166591213',
  last_message_at: oldAt
})
insertMessage(env.__sqlite, {
  id: 'msg_not_allowed',
  channel: 'lazada',
  shop_id: '200166591213',
  conversation_id: 'conv_not_allowed',
  sender_type: 'customer',
  created_at: oldAt
})

const status = await getAutoReplyStatus(env)
assert.equal(status.ok, true)
assert.equal(status.status_code, 'ready_to_queue')
assert.equal(status.backend_auto_reply.enabled, true)
assert.equal(status.settings.auto_reply_max_age_hours, 24)
assert.equal(status.counts.live_capable_open, 6)
assert.equal(status.counts.scope_allowed, 5)
assert.equal(status.counts.latest_sender_customer, 5)
assert.equal(status.counts.latest_sender_shop, 1)
assert.equal(status.counts.waiting_for_age, 1)
assert.equal(status.counts.blocked_by_old_message, 1)
assert.equal(status.counts.blocked_by_active_suggestion, 1)
assert.equal(status.counts.ready_to_queue, 1)
assert.equal(JSON.stringify(status).includes('customer asks private text'), false)

const response = await worker.fetch(new Request('https://example.test/api/chat/ai/auto-reply-status'), env, {})
assert.equal(response.status, 200)
const routeStatus = await response.json()
assert.equal(routeStatus.status_code, 'ready_to_queue')
assert.equal(routeStatus.counts.ready_to_queue, 1)

const disabledEnv = createSqliteEnv({
  CHAT_AI_BACKEND_AUTO_SEND_SCOPE: 'pilot',
  CHAT_AI_BACKEND_AUTO_SEND_ALLOWLIST: 'shopee:170044686'
})
await getAutoReplyStatus(disabledEnv)
disabledEnv.__sqlite.prepare(`
  INSERT OR REPLACE INTO chat_settings (id, settings_json, updated_at, created_at)
  VALUES (1, ?, ?, ?)
`).run(JSON.stringify({
  allow_auto_send: true,
  ai_mode: 'auto_send_guarded',
  auto_reply_minutes: 5
}), oldAt, oldAt)
const disabledStatus = await getAutoReplyStatus(disabledEnv)
assert.equal(disabledStatus.status_code, 'auto_reply_disabled')
assert.equal(disabledStatus.backend_auto_reply.enabled, false)

env.__sqlite.close()
disabledEnv.__sqlite.close()

writeLine('chat auto reply status passed')
