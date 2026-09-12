import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

import { listConversations, saveConversation } from '../src/core/conversation-core.js'
import { memoryStore } from '../src/core/conversation-schema-core.js'
import { mergeMessageIntoStore } from '../src/core/message-merge.js'

const schemaSource = await readFile(new URL('../src/core/conversation-schema-core.js', import.meta.url), 'utf8')
const conversationSource = await readFile(new URL('../src/core/conversation-core.js', import.meta.url), 'utf8')
const syncSource = await readFile(new URL('../src/core/sync-core.js', import.meta.url), 'utf8')
const mergeSource = await readFile(new URL('../src/core/message-merge.js', import.meta.url), 'utf8')
const migrationSource = await readFile(new URL('../migrations/20260905_chat_core_schema_contract.sql', import.meta.url), 'utf8')

assert.doesNotMatch(schemaSource, /CREATE\s+(TABLE|INDEX)|ALTER\s+TABLE|PRAGMA\s+/i, 'request runtime schema boundary must not execute DDL/PRAGMA')
assert.match(migrationSource, /CREATE TABLE IF NOT EXISTS chat_conversations/i)
assert.match(migrationSource, /CREATE INDEX IF NOT EXISTS idx_chat_messages_thread/i)

const listStart = conversationSource.indexOf('export async function listConversations')
const listEnd = conversationSource.indexOf('export async function findStoredMessageByDedupe', listStart)
assert.ok(listStart >= 0 && listEnd > listStart)
const listBlock = conversationSource.slice(listStart, listEnd)
assert.doesNotMatch(listBlock, /COUNT\s*\(/i, 'conversation list must not aggregate chat_messages')
assert.doesNotMatch(listBlock, /loadVisibleMessageCounts/)
assert.match(listBlock, /SHOP_SYNC_STATE_JOIN_SQL/)
assert.doesNotMatch(listBlock, /unixepoch\s*\(/i, 'conversation list ordering must stay index-friendly')

const scheduleStart = syncSource.indexOf('async function listScheduledSyncCandidates')
const scheduleEnd = syncSource.indexOf('async function listAutoReplyCandidates', scheduleStart)
assert.ok(scheduleStart >= 0 && scheduleEnd > scheduleStart)
const scheduleBlock = syncSource.slice(scheduleStart, scheduleEnd)
assert.match(scheduleBlock, /LEFT JOIN chat_sync_state/)
assert.match(scheduleBlock, /chat_sync_state\.last_synced_at/)
assert.doesNotMatch(scheduleBlock, /chat_conversations\.last_synced_at/)

const capabilityStart = syncSource.indexOf('async function updateShopConversationCapability')
const capabilityEnd = syncSource.indexOf('function conversationReadModelSignature', capabilityStart)
assert.ok(capabilityStart >= 0 && capabilityEnd > capabilityStart)
const capabilityBlock = syncSource.slice(capabilityStart, capabilityEnd)
assert.match(capabilityBlock, /UPDATE chat_conversations/)
assert.doesNotMatch(capabilityBlock, /last_synced_at\s*=/)
const d1CapabilityBlock = capabilityBlock.slice(capabilityBlock.indexOf('// Shop sync state belongs to chat_sync_state'))
assert.doesNotMatch(d1CapabilityBlock, /listConversations\(env/, 'D1 path must not fan out shop sync state by reading every conversation')

const autoReplyStart = syncSource.indexOf('async function listAutoReplyCandidates')
const autoReplyEnd = syncSource.indexOf('export function backendAutoReplyGuardState', autoReplyStart)
const autoReplyBlock = syncSource.slice(autoReplyStart, autoReplyEnd)
assert.doesNotMatch(autoReplyBlock, /strftime\s*\(/i, 'auto-reply hot predicates must be sargable')
assert.match(autoReplyBlock, /c\.last_message_at <= \?/)

assert.match(mergeSource, /action: 'unchanged'/)
assert.match(mergeSource, /comparableMessageSignature/)
assert.match(mergeSource, /updateStoredMessage\(env, existing\.id, merged, \{ existing \}\)/)

const env = {}
const conversation = await saveConversation(env, {
  id: 'conv_architecture_test',
  channel: 'shopee',
  shop_id: 'shop_test',
  platform_conversation_id: 'platform_conv_architecture_test',
  customer_id: 'customer_test',
  customer_name: 'Khach test',
  last_message_at: '2026-09-05T01:00:00.000Z',
  updated_at: '2026-09-05T01:00:00.000Z'
})

const input = {
  id: 'msg_architecture_test',
  channel: 'shopee',
  shop_id: 'shop_test',
  conversation_id: conversation.id,
  customer_id: 'customer_test',
  sender_type: 'customer',
  sender_name: 'Khach test',
  text: 'Xin chao',
  status: 'synced',
  platform_message_id: 'platform_msg_architecture_test',
  created_at: '2026-09-05T01:01:00.000Z',
  updated_at: '2026-09-05T01:01:00.000Z',
  source: 'test'
}

const first = await mergeMessageIntoStore(env, input)
assert.equal(first.action, 'created')
const snapshotAfterCreate = JSON.stringify(memoryStore(env))
const second = await mergeMessageIntoStore(env, input)
assert.equal(second.action, 'unchanged')
assert.equal(JSON.stringify(memoryStore(env)), snapshotAfterCreate, 'unchanged polling readback must not rewrite memory read-model')

const rows = await listConversations(env, { channel: 'shopee', shop_id: 'shop_test' })
assert.equal(rows.length, 1)
assert.equal(rows[0].unread_count, 1, 'duplicate readback must not increment unread count')
assert.equal(memoryStore(env).messages.length, 1)

console.log(JSON.stringify({ ok: true, guard: 'chat_d1_architecture' }, null, 2))
