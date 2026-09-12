import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const migration = await readFile(new URL('../migrations/20260911_chat_platform_lookup_index.sql', import.meta.url), 'utf8')
const conversation = await readFile(new URL('../src/core/conversation-core.js', import.meta.url), 'utf8')

assert.match(migration, /CREATE INDEX IF NOT EXISTS idx_chat_conversations_platform_lookup/i)
assert.match(migration, /ON chat_conversations\s*\(channel,\s*shop_id,\s*platform_conversation_id\)/i)

const start = conversation.indexOf('export async function getConversationByPlatform')
const end = conversation.indexOf('export async function listConversations', start)
assert.ok(start >= 0 && end > start, 'getConversationByPlatform block must exist')
const block = conversation.slice(start, end)
assert.match(block, /chat_conversations\.channel\s*=\s*\?/)
assert.match(block, /chat_conversations\.shop_id\s*=\s*\?/)
assert.match(block, /chat_conversations\.platform_conversation_id\s*=\s*\?/)
assert.match(block, /LIMIT 1/i)

console.log(JSON.stringify({ ok: true, guard: 'chat_platform_lookup_index' }, null, 2))