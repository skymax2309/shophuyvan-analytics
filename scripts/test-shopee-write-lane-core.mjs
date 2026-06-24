import assert from 'node:assert/strict'
import { buildShopeeCatalogWriteLane } from '../apps/worker-api/src/core/products/shopee-write-lane-core.js'
import { writeLine } from './test-output.mjs'

const groupedLane = buildShopeeCatalogWriteLane({
  actionType: 'update_stock',
  rows: [
    { platform_item_id: '1001', model_id: '2001', platform_sku: 'SKU-A' },
    { platform_item_id: '1001', model_id: '2002', platform_sku: 'SKU-B' },
    { platform_item_id: '1002', model_id: '3001', platform_sku: 'SKU-C' }
  ]
})
assert.equal(groupedLane.direct_endpoint, 'v2.product.update_stock')
assert.equal(groupedLane.route_mode, 'grouped_direct_calls_required')
assert.equal(groupedLane.distinct_item_count, 2)
assert.equal(groupedLane.grouped_writes_required, 1)

const outletLane = buildShopeeCatalogWriteLane({
  actionType: 'publish_outlet_item',
  outletItemId: '99887766',
  rows: [{ platform_item_id: '445566', platform_sku: 'SKU-OUTLET-1' }]
})
assert.equal(outletLane.route_mode, 'outlet_batch_task_required')
assert.equal(outletLane.official_outlet_contract.mart_mapping_endpoint, 'v2.product.get_mart_item_by_outlet_item_id')
assert.equal(outletLane.official_outlet_contract.batch_task_result_endpoint, 'v2.product.get_batch_task_result')

writeLine('shopee write lane core passed')
