import assert from 'node:assert/strict'

import {
  findActiveDuplicateJob,
  isDuplicateJobPayload,
  jobPayloadOrderIds
} from '../apps/worker-api/src/core/orders/job-queue-core.js'
import { writeLine } from './test-output.mjs'

assert.deepEqual(jobPayloadOrderIds({
  order_ids: ['B', 'A', 'A'],
  selected_order_ids: ['C'],
  order_id: 'D'
}), ['A', 'B', 'C', 'D'])

assert.equal(isDuplicateJobPayload({
  platform: 'TikTok',
  shop: 'Shop Huy Van',
  taskType: 'TIKTOK_SELLER_CENTER_DETAIL_JOB',
  actionType: 'refresh_status',
  payload: {
    action_type: 'refresh_status',
    order_ids: ['584929295749187263', '584928817088792367']
  }
}, {
  platform: 'tiktok',
  shop_name: 'shop huy van',
  task_type: 'TIKTOK_SELLER_CENTER_DETAIL_JOB',
  payload: JSON.stringify({
    action_type: 'refresh_status',
    order_ids: ['584928817088792367', '584929295749187263']
  })
}), true)

assert.equal(isDuplicateJobPayload({
  platform: 'tiktok',
  shop: 'shop huy van',
  taskType: 'TIKTOK_SELLER_CENTER_DETAIL_JOB',
  actionType: 'refresh_status',
  payload: {
    action_type: 'refresh_status',
    order_ids: ['584929295749187263']
  }
}, {
  platform: 'tiktok',
  shop_name: 'shop huy van',
  task_type: 'TIKTOK_SELLER_CENTER_DETAIL_JOB',
  payload: JSON.stringify({
    action_type: 'refresh_status',
    order_ids: ['584928817088792367']
  })
}), false)

assert.equal(isDuplicateJobPayload({
  platform: 'shopee',
  shop: 'khogiadungcona',
  taskType: 'SHOPEE_PULL_ORDERS',
  actionType: 'pull_orders',
  fromDate: '2026-07-09',
  toDate: '2026-07-09',
  payload: {
    action_type: 'pull_orders',
    date_field: 'create_time',
    from: '2026-07-09',
    to: '2026-07-09'
  }
}, {
  platform: 'shopee',
  shop_name: 'khogiadungcona',
  task_type: 'SHOPEE_PULL_ORDERS',
  from_date: '2026-07-09',
  to_date: '2026-07-09',
  payload: JSON.stringify({
    action_type: 'pull_orders',
    date_field: 'create_time'
  })
}), true)

function createEnvWithActiveJobs(rows) {
  const capture = {}
  return {
    capture,
    DB: {
      prepare(sql) {
        capture.sql = sql
        return {
          bind(...values) {
            capture.values = values
            return {
              async all() {
                return { results: rows }
              }
            }
          }
        }
      }
    }
  }
}

const activeEnv = createEnvWithActiveJobs([
  {
    id: 24831,
    status: 'running',
    platform: 'tiktok',
    shop_name: 'shop huy van',
    task_type: 'TIKTOK_SELLER_CENTER_DETAIL_JOB',
    payload: JSON.stringify({
      action_type: 'pull_orders',
      from: '2026-07-09',
      to: '2026-07-09',
      date_field: 'create_time'
    })
  }
])

const duplicate = await findActiveDuplicateJob(activeEnv, {
  platform: 'TikTok',
  shop: 'SHOP HUY VAN',
  taskType: 'TIKTOK_SELLER_CENTER_DETAIL_JOB',
  actionType: 'pull_orders',
  payload: {
    action_type: 'pull_orders',
    from: '2026-07-09',
    to: '2026-07-09',
    date_field: 'create_time'
  }
})

assert.equal(duplicate.id, 24831)
assert.deepEqual(activeEnv.capture.values.slice(0, 3), [
  'tiktok',
  'shop huy van',
  'TIKTOK_SELLER_CENTER_DETAIL_JOB'
])

writeLine('order job queue dedupe tests passed')
