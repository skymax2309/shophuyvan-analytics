import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { installApiSyncShopeeProductsBase } from '../apps/worker-api/src/routes/api-sync/shopee/products/base.js'

const core = {}
installApiSyncShopeeProductsBase(core)

const products = [
  {
    item_id: 'sold-out-listing',
    variations: [
      { sku: 'ZERO', stock: 0 },
      { sku: 'NEGATIVE', stock: -3 }
    ]
  },
  {
    item_id: 'mixed-listing',
    variations: [
      { sku: 'AVAILABLE', stock: 7 },
      { sku: 'BECAME-ZERO', stock: 0 }
    ]
  }
]

const snapshot = structuredClone(products)
const result = core.preserveProductStockSnapshot(products)

assert.deepEqual(result.products, snapshot, 'Product Core ingestion must retain zero and negative stock snapshots')
assert.equal(result.skippedOutOfStock, 0)
assert.equal(result.skippedZeroStockVariations, 0)
assert.deepEqual(products, snapshot, 'stock snapshot normalization must not mutate marketplace payloads')

const [shopeeSyncSource, lazadaSyncSource] = await Promise.all([
  readFile(new URL('../apps/worker-api/src/routes/api-sync/shopee/products/sync.js', import.meta.url), 'utf8'),
  readFile(new URL('../apps/worker-api/src/routes/api-sync/lazada/products/sync.js', import.meta.url), 'utf8')
])
assert.match(shopeeSyncSource, /source: 'api',\s+include_out_of_stock: true,/)
assert.match(lazadaSyncSource, /source: 'api',\s+include_out_of_stock: true,/)

console.log('product stock sync contract passed')
