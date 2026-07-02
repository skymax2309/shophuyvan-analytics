import assert from 'node:assert/strict'

import { saveChatSettings } from '../src/core/conversation-core.js'
import { saveKnowledgeEntry } from '../src/core/ai-knowledge-core.js'
import { saveConversation } from '../src/core/conversation-core.js'
import { mergeMessageIntoStore } from '../src/core/message-merge.js'
import { normalizeChatMessage } from '../src/core/message-normalize.js'
import { shouldPreferDirectKnowledgeReply, suggestChatReply } from '../src/core/ai-policy-core.js'

const env = {
  CHAT_AI_MODE: 'suggest_only',
  SHOPEE_CHAT_BRIDGE_URL: 'https://example.invalid/bridge/shopee',
  SHOPEE_CHAT_BRIDGE_SECRET: 'test-secret'
}

await saveKnowledgeEntry(env, {
  question: 'Shop oi mau nay con hang khong',
  answer: 'Da con hang anh chi nhe, shop co the len don ngay hom nay.',
  channel: 'shopee',
  shop_id: 'chihuy2309',
  source: 'manual',
  approved_by: 'operator'
})

const disabledSettings = await saveChatSettings(env, {
  allow_auto_send: false
})
assert.equal(disabledSettings.allow_auto_send, false)
assert.equal(disabledSettings.ai_mode, 'suggest_only')

const disabledProbe = await suggestChatReply(env, {
  question: 'Mau nay con hang khong shop',
  text: 'Mau nay con hang khong shop',
  channel: 'shopee',
  shop_id: 'chihuy2309',
  __probe_only: true,
  __probe_pretend_latest_customer: true
})
assert.equal(disabledProbe.policy?.auto_reply_gate, 'auto_send_disabled')
assert.equal(shouldPreferDirectKnowledgeReply(
  { matched: true, answer: 'Da con hang nhe' },
  { answer_mode: 'handoff' }
), true)
assert.equal(shouldPreferDirectKnowledgeReply(
  { matched: true, answer: 'Da con hang nhe' },
  { answer_mode: 'approved_verbatim' }
), false)

const enabledSettings = await saveChatSettings(env, {
  allow_auto_send: true
})
assert.equal(enabledSettings.allow_auto_send, true)
assert.equal(enabledSettings.ai_mode, 'auto_send_guarded')
assert.equal(enabledSettings.chat_ai_agent_config?.mode, 'auto_send_guarded')

const conversation = await saveConversation(env, {
  id: 'conv_test_auto_reply',
  channel: 'shopee',
  shop_id: 'chihuy2309',
  platform_conversation_id: 'platform_conv_test_auto_reply',
  customer_id: 'buyer_test_auto_reply',
  customer_name: 'Khach test'
})

await mergeMessageIntoStore(env, normalizeChatMessage({
  id: 'msg_customer_test_auto_reply',
  channel: 'shopee',
  shop_id: 'chihuy2309',
  conversation_id: conversation.id,
  customer_id: conversation.customer_id,
  sender_type: 'customer',
  sender_name: 'Khach test',
  text: 'Mau nay con hang khong shop',
  status: 'synced',
  source: 'test'
}))

const enabledProbe = await suggestChatReply(env, {
  conversation_id: conversation.id,
  __probe_only: true
})

assert.equal(enabledProbe.ok, true)
assert.equal(enabledProbe.policy?.allowed_to_send, true)
assert.equal(enabledProbe.policy?.policy_status, 'approved')
assert.equal(enabledProbe.policy?.auto_reply_gate, 'matched_trained_answer')

console.log(JSON.stringify({
  ok: true,
  disabled_gate: disabledProbe.policy?.auto_reply_gate,
  enabled_gate: enabledProbe.policy?.auto_reply_gate,
  enabled_mode: enabledSettings.ai_mode
}, null, 2))
