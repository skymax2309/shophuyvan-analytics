import assert from 'node:assert/strict'
import { listBrowserHelperSendQueue } from '../apps/chat-worker-api/src/core/browser-helper-core.js'
import { writeLine } from './test-output.mjs'

const env = {
  DB: {
    prepare(sql) {
      assert.match(sql, /COALESCE\(NULLIF\(c\.customer_name, ''\), NULLIF\(m\.customer_id, ''\), c\.customer_id\) AS customer_name/)
      return {
        bind(...binds) {
          assert.deepEqual(binds, ['tiktok', '0909128999', 20])
          return {
            async all() {
              return {
                results: [
                  {
                    message_id: 'msg-1',
                    channel: 'tiktok',
                    shop_id: '0909128999',
                    conversation_id: 'conv-1',
                    message_customer_id: '',
                    customer_id: '',
                    platform_conversation_id: 'automation-tiktok-abc',
                    customer_name: 'thietbidiencoban.123',
                    text: 'ok',
                    client_temp_id: 'tmp-1',
                    created_at: '2026-06-28T00:00:00.000Z',
                    updated_at: '2026-06-28T00:00:00.000Z',
                    status: 'queued_for_browser_helper'
                  }
                ]
              }
            }
          }
        }
      }
    }
  }
}

const queue = await listBrowserHelperSendQueue(env, { channel: 'tiktok', shop_id: '0909128999' })

assert.equal(queue.length, 1)
assert.equal(queue[0].customer_name, 'thietbidiencoban.123')
assert.equal(queue[0].buyer_name, 'thietbidiencoban.123')

writeLine('PASS test-chat-browser-helper-send-queue-target')
