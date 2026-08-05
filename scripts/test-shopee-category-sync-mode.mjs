import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const source = await readFile(new URL('../apps/worker-api/src/routes/api-sync/shopee/products/sync.js', import.meta.url), 'utf8')
const handler = await readFile(new URL('../apps/worker-api/src/routes/api-sync/common/handlers.js', import.meta.url), 'utf8')

const categoryFetch = source.indexOf('saveShopeeCategorySnapshot')
const categoryOnlyReturn = source.indexOf('category_sync_only: true')
const catalogState = source.indexOf('const catalogStateCounts = await fetchShopeeSearchCounts')
const itemList = source.indexOf('const itemPage = await listShopeeItemIds')

assert.ok(categoryFetch >= 0, 'Shopee category dictionary must use the official Product API snapshot writer.')
assert.ok(categoryOnlyReturn > categoryFetch && categoryOnlyReturn < catalogState, 'categories_only must return before catalog-state writes begin.')
assert.ok(categoryOnlyReturn < itemList, 'categories_only must return before item, stock, or price sync begins.')
assert.match(handler, /categories_only/, 'The sync handler must pass the explicit categories_only option through.')

console.log('shopee category sync mode: ok')
