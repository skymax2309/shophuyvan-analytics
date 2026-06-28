import assert from 'node:assert/strict'

import { getConversationById } from '../apps/chat-worker-api/src/core/conversation-core.js'
import { sendChatMessage } from '../apps/chat-worker-api/src/core/send-core.js'
import { writeLine } from './test-output.mjs'

const env = {
  SHOPEE_CHAT_BRIDGE_URL: 'https://bridge.example.test/internal/chat-bridge/shopee',
  SHOPEE_CHAT_BRIDGE_SECRET: 'secret'
}

const requests = []
const originalFetch = globalThis.fetch

globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === 'string'
    ? input
    : String(input?.url || input?.href || input || '')
  requests.push({
    url,
    method: init.method || 'GET',
    body: init.body ? JSON.parse(init.body) : null
  })
  return new Response(JSON.stringify({
    ok: true,
    success: true,
    status: 'sent',
    platform_message_id: 'shopee_test_msg_1'
  }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' }
  })
}

try {
  const result = await sendChatMessage(env, {
    channel: 'shopee',
    shop_id: '166563639',
    shop_display_name: 'Shopee test',
    conversation_id: 'order-context-260527GANU1XNM',
    customer_id: '123456789',
    customer_name: 'Khach test',
    order_id: '260527GANU1XNM',
    text: 'Test gửi mở chat theo đơn',
    client_temp_id: 'tmp_order_context_1'
  })

  assert.equal(result.ok, true)
  assert.equal(requests.length, 1)

  const bridgeCall = requests[0]
  assert.ok(bridgeCall.url.endsWith('/messages/send'))
  assert.equal(bridgeCall.body.conversation.id, 'order-context-260527GANU1XNM')
  assert.equal(bridgeCall.body.conversation.platform_conversation_id, '')
  assert.equal(bridgeCall.body.conversation.customer_name, 'Khach test')
  assert.equal(bridgeCall.body.raw_input.order_id, '260527GANU1XNM')

  const savedConversation = await getConversationById(env, 'order-context-260527GANU1XNM')
  assert.ok(savedConversation)
  assert.equal(savedConversation.platform_conversation_id, '')
  assert.equal(savedConversation.customer_name, 'Khach test')
  assert.equal(savedConversation.shop_display_name, 'Shopee test')

  writeLine('chat order-context send passed')
} finally {
  globalThis.fetch = originalFetch
}
