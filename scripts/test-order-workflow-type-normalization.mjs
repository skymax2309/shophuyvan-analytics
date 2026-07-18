import assert from 'node:assert/strict'
import { orderTypeFromStatus } from '../apps/worker-api/src/core/orders/status-core.js'
import { shouldPersistNormalizedOrderType } from '../apps/worker-api/src/core/orders/status-mutation-core.js'

function derivedType(row) {
  return orderTypeFromStatus(row, 'normal')
}

const cancelledWithBlankType = {
  order_type: '',
  oms_status: 'CANCELLED',
  shipping_status: 'CANCELLED'
}
assert.equal(derivedType(cancelledWithBlankType), 'cancel')
assert.equal(shouldPersistNormalizedOrderType(cancelledWithBlankType, derivedType(cancelledWithBlankType)), true)

const returnedWithBlankType = {
  order_type: '',
  oms_status: 'RETURN',
  shipping_status: 'RETURN_REFUND'
}
assert.equal(derivedType(returnedWithBlankType), 'return')
assert.equal(shouldPersistNormalizedOrderType(returnedWithBlankType, derivedType(returnedWithBlankType)), true)

const pendingTiktokWithBlankType = {
  order_type: '',
  oms_status: 'PENDING',
  shipping_status: 'LOGISTICS_REQUEST_CREATED'
}
assert.equal(derivedType(pendingTiktokWithBlankType), 'normal')
assert.equal(shouldPersistNormalizedOrderType(pendingTiktokWithBlankType, derivedType(pendingTiktokWithBlankType)), true)

const correctedCancelledOrder = { ...cancelledWithBlankType, order_type: 'cancel' }
assert.equal(shouldPersistNormalizedOrderType(correctedCancelledOrder, derivedType(correctedCancelledOrder)), false)

const normalShopeeOrder = {
  order_type: 'normal',
  oms_status: 'PENDING',
  shipping_status: 'LOGISTICS_REQUEST_CREATED'
}
assert.equal(shouldPersistNormalizedOrderType(normalShopeeOrder, derivedType(normalShopeeOrder)), false)

console.log('order workflow type normalization: OK')
