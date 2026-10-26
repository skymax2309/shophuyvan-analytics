import assert from 'node:assert/strict'
import { listMessagesByConversation } from '../apps/chat-worker-api/src/core/conversation-core.js'

const rows = Array.from({ length: 120 }, (_, index) => {
  const order = index + 1
  const createdAt = new Date(Date.UTC(2026, 5, 1, 0, 0, order)).toISOString()
  return {
    id: `msg_${String(order).padStart(3, '0')}`,
    channel: 'shopee',
    shop_id: 'shop-1',
    conversation_id: 'conv-1',
    customer_id: 'cust-1',
    sender_type: order % 2 === 0 ? 'shop' : 'customer',
    sender_name: order % 2 === 0 ? 'shop' : 'customer',
    text: `message ${order}`,
    attachments: '[]',
    status: 'synced',
    platform_message_id: '',
    client_temp_id: '',
    reply_to_message_id: '',
    order_id: '',
    product_ids: '[]',
    created_at: createdAt,
    updated_at: createdAt,
    source: 'test',
    raw_payload_ref: '',
    error_code: '',
    error_message: ''
  }
})

let capturedSql = ''
const env = {
  __CHAT_CORE_TABLES_READY: true,
  DB: {
    prepare(sql) {
      capturedSql = sql
      return {
        bind(conversationId, queryLimit) {
          assert.equal(conversationId, 'conv-1')
          return {
            async all() {
              return {
                results: [...rows]
                  .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || String(b.id).localeCompare(String(a.id)))
                  .slice(0, queryLimit)
              }
            }
          }
        }
      }
    }
  }
}

const messages = await listMessagesByConversation(env, 'conv-1', { limit: 20 })
assert.match(capturedSql, /ORDER BY (?:unixepoch\(created_at\)\s+DESC,\s+)?created_at DESC, id DESC/)
assert.equal(messages.length, 20)
assert.equal(messages[0].id, 'msg_101')
assert.equal(messages[messages.length - 1].id, 'msg_120')
assert.equal(messages[messages.length - 1].sender_type, 'shop')
