import assert from 'node:assert/strict'
import {
  buildShopeeBatchTaskLookup,
  buildShopeeOutletPublishBatchRequest,
  summarizeShopeeBatchTaskResult
} from '../apps/worker-api/src/core/products/shopee-outlet-write-core.js'
import { writeLine } from './test-output.mjs'

const preview = buildShopeeOutletPublishBatchRequest({
  item_list: [
    {
      mart_item_id: '123456',
      outlet_shop_id: '654321',
      publish_item: {
        model: [
          {
            relate_mart_model_id: 0,
            original_price: 99000,
            seller_stock: [{ location_id: 'LOC1', stock: 20 }],
            pre_order: { is_pre_order: false }
          }
        ],
        logistic_info: [{ logistic_id: 1, enabled: true }]
      }
    }
  ]
})

assert.equal(preview.item_count, 1)
assert.equal(preview.removed_stock_fields, 1)
assert.ok(Array.isArray(preview.request_body.item_list))
assert.equal(preview.request_body.item_list[0].publish_item.model[0].seller_stock, undefined)
assert.equal(preview.request_body.item_list[0].publish_item.model[0].original_price, 99000)

const lookup = buildShopeeBatchTaskLookup({
  publish_task_id: '987654321',
  task_type: 3
})
assert.equal(lookup.task_type, 3)
assert.equal(String(lookup.task_id), '987654321')
assert.equal(String(lookup.request_params.task_id), '987654321')

const summary = summarizeShopeeBatchTaskResult({
  publish_status: 2,
  success_list: [{ mart_item_id: 1 }],
  failed_list: [{ mart_item_id: 2 }]
})
assert.equal(summary.finished, true)
assert.equal(summary.success_count, 1)
assert.equal(summary.failed_count, 1)

writeLine('shopee outlet write core passed')
