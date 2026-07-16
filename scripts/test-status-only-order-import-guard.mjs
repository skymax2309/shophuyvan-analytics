import assert from 'node:assert/strict'

import { partitionStatusOnlyOrders } from '../apps/worker-api/src/routes/orders/status-only-import.js'

const existing = new Map([
  ['EXISTING-1', { order_id: 'EXISTING-1' }]
])
const result = partitionStatusOnlyOrders([
  { order_id: 'EXISTING-1', status: 'SHIPPED' },
  { order_id: 'MISSING-1', status: 'SHIPPED' }
], existing)

assert.deepEqual(result.existingOrders.map(row => row.order_id), ['EXISTING-1'])
assert.deepEqual(result.missingOrderIds, ['MISSING-1'])
assert.equal(existing.has('MISSING-1'), false)

console.log('status-only import guard: PASS')
