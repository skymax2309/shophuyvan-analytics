import assert from 'node:assert/strict'

import { handleLazadaChatBridge } from '../apps/worker-api/src/routes/marketplace-chat/lazada-bridge.js'
import { writeLine } from './test-output.mjs'

const shopRow = {
  id: '1',
  platform: 'lazada',
  shop_name: 'kinhdoanhonlinegiasoc@gmail.com',
  user_name: 'kinhdoanhonlinegiasoc@gmail.com',
  api_shop_id: '200166591213',
  access_token: 'token',
  refresh_token: 'refresh',
  chat_access_token: 'chat-token',
  chat_refresh_token: 'chat-refresh',
  token_expire_at: '',
  chat_token_expire_at: '',
  api_partner_id: 'app-key',
  api_partner_key: 'app-secret',
  api_redirect_url: '',
  chat_api_redirect_url: ''
}

const env = {
  CHAT_BRIDGE_INTERNAL_SECRET: 'secret',
  DB: {
    prepare() {
      return {
        bind() {
          return {
            async all() {
              return { results: [shopRow] }
            }
          }
        }
      }
    }
  }
}

const calls = []
const originalFetch = globalThis.fetch

globalThis.fetch = async (url, init = {}) => {
  const parsedUrl = String(url)
  const body = init.body ? JSON.parse(init.body) : null
  calls.push({ url: parsedUrl, method: init.method || 'GET', body })
  if (parsedUrl.endsWith('/im/session/open')) {
    return new Response(JSON.stringify({
      code: '0',
      data: {
        conversation_id: '200166591213_2_210183816401_1_103'
      }
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }
  if (parsedUrl.endsWith('/im/message/send')) {
    return new Response(JSON.stringify({
      code: '0',
      data: {
        message_id: 'lazada_live_msg_1'
      }
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }
  throw new Error(`unexpected_fetch_${parsedUrl}`)
}

try {
  const request = new Request('https://worker.test/api/internal/chat-bridge/lazada/messages/send', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Chat-Bridge-Secret': 'secret'
    },
    body: JSON.stringify({
      text: 'Xin chào',
      conversation: {
        shop_id: '200166591213'
      },
      raw_input: {
        order_id: '525472804102182'
      }
    })
  })

  const response = await handleLazadaChatBridge(request, env, {})
  assert.equal(response.status, 200)
  const data = await response.json()

  assert.equal(data.ok, true)
  assert.equal(data.platform_message_id, 'lazada_live_msg_1')
  assert.equal(data.session_id, '200166591213_2_210183816401_1_103')
  assert.equal(data.platform_conversation_id, '200166591213_2_210183816401_1_103')
  assert.equal(calls.length, 2)
  assert.ok(calls[0].url.endsWith('/im/session/open'))
  assert.equal(calls[0].body.order_id, '525472804102182')
  assert.ok(calls[1].url.endsWith('/im/message/send'))
  assert.equal(calls[1].body.session_id, '200166591213_2_210183816401_1_103')

  writeLine('lazada bridge session open passed')
} finally {
  globalThis.fetch = originalFetch
}
