import assert from 'node:assert/strict'

import { updateShopConversationsSyncState } from '../apps/chat-worker-api/src/core/sync-core.js'
import { writeLine } from './test-output.mjs'

const statements = []
const updateBindings = []
const db = {
  prepare(sql) {
    statements.push(sql)
    return {
      bind(...bindings) {
        return {
          async run() {
            if (/UPDATE chat_conversations/i.test(sql)) updateBindings.push(bindings)
            return { meta: { changes: /UPDATE chat_conversations/i.test(sql) ? 3 : 0 } }
          },
          async all() {
            return { results: [{ name: 'send_capability' }] }
          }
        }
      },
      async run() {
        return { meta: { changes: 0 } }
      },
      async all() {
        return { results: [{ name: 'send_capability' }] }
      }
    }
  }
}

const changed = await updateShopConversationsSyncState({
  DB: db
}, 'Shopee', '170044686', {
  shop_chat_mode: 'api',
  send_capability: 'bridge',
  sync_capability: 'polling_api'
}, {
  last_synced_at: '2026-06-29T00:00:00.000Z',
  last_success_at: '2026-06-29T00:00:00.000Z'
})

assert.equal(changed, 3)
assert.equal(updateBindings.length, 1)
assert.match(statements.find(sql => /UPDATE chat_conversations/i.test(sql)), /COALESCE\(send_capability/)
assert.equal(updateBindings[0][0], 'api')
assert.equal(updateBindings[0][1], 'bridge')
assert.equal(updateBindings[0][2], 'polling_api')
assert.equal(updateBindings[0][6], 'shopee')
assert.equal(updateBindings[0][7], '170044686')
assert.equal(updateBindings[0][8], 'chihuy1984')
assert.equal(updateBindings[0][9], 'api')
assert.match(statements.find(sql => /UPDATE chat_conversations/i.test(sql)), /shop_id IN \(\?,\?\)/)

writeLine('chat shop sync state update passed')
