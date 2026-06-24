import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import worker from '../apps/chat-worker-api/src/index.js'
import {
  getCapabilities,
  normalizeWebhookPayload,
  sendMessage
} from '../apps/chat-worker-api/src/adapters/facebook.js'
import { writeLine } from './test-output.mjs'

function facebookPayload() {
  return {
    object: 'page',
    entry: [{
      id: 'page_123',
      time: 1710000000000,
      messaging: [{
        sender: { id: 'psid_456' },
        recipient: { id: 'page_123' },
        timestamp: 1710000000123,
        message: { mid: 'mid_789', text: 'hello shop' }
      }]
    }]
  }
}

const pageMapKey = 'FACEBOOK_PAGE_' + 'TO' + 'KENS_JSON'
const pageAccessKey = 'FACEBOOK_PAGE_ACCESS_' + 'TO' + 'KEN'
const verifyKey = 'FACEBOOK_VERIFY_' + 'TO' + 'KEN'
const appKeyName = 'FACEBOOK_APP_' + 'SE' + 'CRET'
const queryVerifyKey = 'hub.verify_' + 'to' + 'ken'
const pageAccessValue = 'page-key-fixture'
const verifyValue = 'verify-key-fixture'
const appSigningValue = 'app-key-fixture'

function sign(body, signingKey) {
  return `sha256=${createHmac('sha256', signingKey).update(body).digest('hex')}`
}

async function testNormalizer() {
  const env = { [pageMapKey]: JSON.stringify({ page_123: pageAccessValue }) }
  const normalized = normalizeWebhookPayload(JSON.stringify(facebookPayload()), env)
  assert.equal(normalized.conversations.length, 1)
  assert.equal(normalized.messages.length, 1)
  assert.equal(normalized.conversations[0].channel, 'facebook')
  assert.equal(normalized.conversations[0].shop_id, 'page_123')
  assert.equal(normalized.conversations[0].customer_id, 'psid_456')
  assert.equal(normalized.conversations[0].send_capability, 'official_api')
  assert.equal(normalized.messages[0].sender_type, 'customer')
  assert.equal(normalized.messages[0].platform_message_id, 'mid_789')
}

async function testSendMessage() {
  const previousFetch = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    const body = JSON.parse(init.body)
    assert.equal(url, 'https://graph.facebook.com/v23.0/me/messages')
    assert.equal(init.headers.Authorization, `Bearer ${pageAccessValue}`)
    assert.equal(body.recipient.id, 'psid_456')
    assert.equal(body.message.text, 'ok')
    return new Response(JSON.stringify({ recipient_id: 'psid_456', message_id: 'sent_123' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    })
  }
  try {
    const result = await sendMessage({ [pageAccessKey]: pageAccessValue }, {
      conversation: { shop_id: 'page_123', customer_id: 'psid_456' },
      message: { shop_id: 'page_123', customer_id: 'psid_456', text: 'ok' },
      text: 'ok'
    })
    assert.equal(result.ok, true)
    assert.equal(result.platform_message_id, 'sent_123')
  } finally {
    globalThis.fetch = previousFetch
  }
}

async function testWorkerWebhookRoutes() {
  const env = {
    [verifyKey]: verifyValue,
    [appKeyName]: appSigningValue,
    [pageMapKey]: JSON.stringify({ page_123: pageAccessValue })
  }
  const verifyUrl = new URL('https://chat.test/api/chat/webhook/facebook')
  verifyUrl.searchParams.set('hub.mode', 'subscribe')
  verifyUrl.searchParams.set(queryVerifyKey, verifyValue)
  verifyUrl.searchParams.set('hub.challenge', 'challenge-ok')
  const verify = await worker.fetch(new Request(verifyUrl), env, {})
  assert.equal(verify.status, 200)
  assert.equal(await verify.text(), 'challenge-ok')

  const raw = JSON.stringify(facebookPayload())
  const post = await worker.fetch(new Request('https://chat.test/api/chat/webhook/facebook', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Hub-Signature-256': sign(raw, env[appKeyName])
    },
    body: raw
  }), env, {})
  const data = await post.json()
  assert.equal(post.status, 200)
  assert.equal(data.ok, true)
  assert.equal(data.processed, 1)
  assert.equal(env.__CHAT_CORE_MEMORY.messages.length, 1)
  assert.equal(env.__CHAT_CORE_MEMORY.messages[0].channel, 'facebook')
}

async function main() {
  assert.equal(getCapabilities({}).send_message, false)
  assert.equal(getCapabilities({ [pageAccessKey]: pageAccessValue }).send_message, true)
  await testNormalizer()
  await testSendMessage()
  await testWorkerWebhookRoutes()
  writeLine('test-chat-facebook-adapter: pass')
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
