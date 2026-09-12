import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const syncSource = await readFile(new URL('../src/core/sync-core.js', import.meta.url), 'utf8')
const migrationSource = await readFile(new URL('../migrations/20260904_d1_chat_auto_reply_hotfix.sql', import.meta.url), 'utf8')

const start = syncSource.indexOf('async function listAutoReplyCandidates(env, settings = {}) {')
const end = syncSource.indexOf('export function backendAutoReplyGuardState', start)
assert.ok(start >= 0 && end > start, 'auto-reply candidate function must exist')
const autoReplyBlock = syncSource.slice(start, end)

assert.match(autoReplyBlock, /WITH eligible AS/)
assert.match(autoReplyBlock, /c\.last_message_at/)
assert.match(autoReplyBlock, /m\.created_at = c\.last_message_at/)
assert.match(autoReplyBlock, /JOIN chat_messages latest/)
assert.equal((autoReplyBlock.match(/FROM chat_messages m/g) || []).length, 1, 'latest visible message lookup must scan chat_messages once')
assert.doesNotMatch(autoReplyBlock, /SELECT m\.sender_type/)
assert.doesNotMatch(autoReplyBlock, /SELECT m\.created_at/)
assert.doesNotMatch(autoReplyBlock, /strftime\(/, 'auto-reply hot predicates must keep timestamp comparisons sargable')

const knownStart = syncSource.indexOf('async function knownConversationTimestamps')
const knownEnd = syncSource.indexOf('async function updateShopConversationCapability', knownStart)
assert.ok(knownStart >= 0 && knownEnd > knownStart)
const knownBlock = syncSource.slice(knownStart, knownEnd)
assert.doesNotMatch(knownBlock, /JOIN chat_messages/)
assert.doesNotMatch(knownBlock, /COUNT\(m\.id\)/)
assert.match(knownBlock, /row\.pulled_messages/)
assert.match(knownBlock, /row\.saved_messages/)

assert.match(migrationSource, /idx_ai_suggestions_conversation_state_created/)
assert.match(migrationSource, /idx_ai_suggestions_message_state_created/)

console.log(JSON.stringify({ ok: true, guard: 'd1_chat_auto_reply_hotfix' }, null, 2))