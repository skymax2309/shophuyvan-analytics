import assert from 'node:assert/strict'

import { getConversationById, saveConversation } from '../apps/chat-worker-api/src/core/conversation-core.js'
import { sendChatMessage } from '../apps/chat-worker-api/src/core/send-core.js'
import { writeLine } from './test-output.mjs'

const env = {
  LAZADA_CHAT_BRIDGE_URL: 'https://bridge.example.test/api/internal/chat-bridge/lazada',
  LAZADA_CHAT_BRIDGE_SECRET: 'secret'
}

const requests = []
const originalFetch = globalThis.fetch

globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === 'string'
    ? input
    : String(input?.url || input?.href || input || '')
  const body = init.body ? JSON.parse(init.body) : null
  requests.push({ url, body })
  return new Response(JSON.stringify({
    ok: true,
    success: true,
    status: 'sent',
    platform_message_id: 'lazada_test_msg_1',
    session_id: '200166591213_2_210183816401_1_103',
    platform_conversation_id: '200166591213_2_210183816401_1_103'
  }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' }
  })
}

try {
  await saveConversation(env, {
    id: 'conv_lazada_seed_1',
    channel: 'lazada',
    shop_id: '200166591213',
    shop_display_name: 'kinhdoanhonlinegiasoc@gmail.com',
    customer_id: 'L**g',
    customer_name: 'L**g',
    platform_conversation_id: '',
    shop_chat_mode: 'api',
    send_capability: 'bridge',
    sync_capability: 'polling_api',
    last_message_text: 'Seed',
    last_message_at: new Date().toISOString()
  })

  const result = await sendChatMessage(env, {
    channel: 'lazada',
    shop_id: '200166591213',
    conversation_id: 'conv_lazada_seed_1',
    customer_id: 'L**g',
    customer_name: 'L**g',
    order_id: '525472804102182',
    text: 'ok'
  })

  assert.equal(result.ok, true)
  assert.equal(requests.length, 1)
  assert.ok(requests[0].url.endsWith('/messages/send'))
  assert.equal(requests[0].body.raw_input.order_id, '525472804102182')

  const conversation = await getConversationById(env, 'conv_lazada_seed_1')
  assert.ok(conversation)
  assert.equal(conversation.platform_conversation_id, '200166591213_2_210183816401_1_103')

  writeLine('lazada chat send session persist passed')
} finally {
  globalThis.fetch = originalFetch
}
