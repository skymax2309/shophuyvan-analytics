import assert from 'node:assert/strict'
import {
  getExternalShopeeFullProductByItemId,
  listExternalShopeeFullProducts,
  resolveShopeeApiShop
} from '../apps/worker-api/src/core/external/shopee-product-core.js'
import { writeLine } from './test-output.mjs'

function noop() {}

async function run() {
  assert.equal(typeof resolveShopeeApiShop, 'function')
  assert.equal(typeof listExternalShopeeFullProducts, 'function')
  assert.equal(typeof getExternalShopeeFullProductByItemId, 'function')
  writeLine('ok external shopee product core exports')
}

run().catch(error => {
  console.error(error)
  process.exit(1)
})
