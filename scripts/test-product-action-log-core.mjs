import assert from 'node:assert/strict'
import { compactProductActionPayload, saveProductActionLog } from '../apps/worker-api/src/core/products/product-action-log-core.js'
import { writeJson } from './test-output.mjs'

const compacted = compactProductActionPayload({
  platform: 'shopee',
  shop: 'chihuy1984',
  items: Array.from({ length: 8 }, (_, index) => ({
    platform_sku: `SKU-${index + 1}`,
    internal_sku: `INT-${index + 1}`,
    item_id: `${1000 + index}`,
    model_id: `${2000 + index}`,
    price: 15000 + index,
    stock: 10 + index
  }))
}, {
  scope: 'preview',
  action_type: 'update_price'
})

assert.equal(compacted.items_compacted, true)
assert.equal(compacted.items_count, 8)
assert.equal(Array.isArray(compacted.items_sample), true)
assert.equal(compacted.items_sample.length, 5)
assert.equal('items' in compacted, false)

{
  const writes = []
  const env = {
    DB: {
      prepare(sql) {
        let params = []
        return {
          bind(...values) {
            params = values
            return this
          },
          async run() {
            writes.push({ sql: String(sql), params })
            return { success: true }
          }
        }
      }
    }
  }

  await saveProductActionLog(env, {
    platform: 'lazada',
    shop: 'kinhdoanhonlinegiasoc@gmail.com',
    action_type: 'update_price',
    action_scope: 'live_write',
    request_payload: {
      items: Array.from({ length: 6 }, (_, index) => ({ platform_sku: `LZD-${index + 1}`, price: 99000 + index }))
    },
    response_payload: {
      rows: Array.from({ length: 11 }, (_, index) => ({ platform_sku: `LZD-${index + 1}`, price: 99000 + index }))
    },
    note: 'test'
  })

  assert.equal(writes.length >= 3, true)
  const insertWrite = writes.find(entry => entry.sql.includes('INSERT INTO marketplace_product_action_logs'))
  assert.ok(insertWrite)
  const requestPayload = JSON.parse(insertWrite.params[6])
  const resultPayload = JSON.parse(insertWrite.params[8])
  assert.equal(requestPayload.items_compacted, true)
  assert.equal(requestPayload.items_count, 6)
  assert.equal(Array.isArray(requestPayload.items_sample), true)
  assert.equal('items' in requestPayload, false)
  assert.equal(resultPayload.rows_compacted, true)
  assert.equal(resultPayload.rows_count, 11)
  assert.equal(Array.isArray(resultPayload.rows_sample), true)
}

writeJson({
  ok: true,
  cases: [
    'product_action_payload_compacts_large_items',
    'save_product_action_log_accepts_response_payload_alias'
  ]
})
