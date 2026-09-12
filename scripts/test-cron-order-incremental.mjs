import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { installApiSyncShopeeProductsBase } from '../apps/worker-api/src/routes/api-sync/shopee/products/base.js'

const fmt = seconds => {
  const date = new Date((Number(seconds) + 7 * 3600) * 1000)
  const pad = n => String(n).padStart(2, '0')
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`
}

let importedDetails = []
let selectCalls = 0
const core = {
  ORDER_SOURCE_MODES: { API_SYNC: 'api_sync' },
  buildShopeeImportPayload(_shop, details) {
    importedDetails = details
    return { orders: details.map(row => ({ order_id: row.order_sn })), items: [] }
  },
  cleanText: value => String(value ?? '').trim(),
  fetchShopeeJson: async () => ({}),
  fetchShopeeShopJson: async () => ({}),
  fetchShopeeOrderDetails: async () => [
    { order_sn: 'UNCHANGED', update_time: 1000 },
    { order_sn: 'CHANGED', update_time: 2000 }
  ],
  fetchShopeeOrderFeeDetail: async () => null,
  firstPackage: () => ({}),
  firstText: (...values) => values.map(value => String(value ?? '').trim()).find(Boolean) || '',
  fromUnixSeconds: fmt,
  getShopeeTrackingNumber: async () => '',
  handleVariations: async () => Response.json({}),
  importPayload: async (_env, _cors, payload) => ({
    imported_orders: payload.orders.length,
    imported_items: 0,
    order_push: { sent: 0, total: 0, notified: 0 }
  }),
  listShopeeOrderSns: async () => ['UNCHANGED', 'CHANGED'],
  saveOrderFeeDetails: async () => 0,
  shouldFetchShopeeFee: () => false
}
installApiSyncShopeeProductsBase(core)

const env = {
  DB: {
    prepare(sql) {
      selectCalls += 1
      assert.match(sql, /FROM orders_v2/)
      assert.match(sql, /order_id IN \(\?,\?\)/)
      return {
        bind(...ids) {
          assert.deepEqual(ids, ['UNCHANGED', 'CHANGED'])
          return {
            async all() {
              return {
                results: [
                  { order_id: 'UNCHANGED', source_mode: 'api_sync', source_updated_at: fmt(1000) },
                  { order_id: 'CHANGED', source_mode: 'api_sync', source_updated_at: fmt(1500) }
                ]
              }
            }
          }
        }
      }
    }
  }
}

const result = await core.importShopeeShop(env, {}, { api_shop_id: '1', shop_name: 'test-shop' }, {
  fetch_tracking: false,
  fetch_fees: false
})
assert.equal(selectCalls, 1)
assert.equal(result.fetched, 2)
assert.equal(result.imported_orders, 1)
assert.equal(result.skipped_unchanged, 1)
assert.deepEqual(importedDetails.map(row => row.order_sn), ['CHANGED'])

const cronSource = await readFile(new URL('../apps/worker-api/src/cron/worker-scheduled-jobs.js', import.meta.url), 'utf8')
const wrangler = await readFile(new URL('../apps/worker-api/wrangler.toml', import.meta.url), 'utf8')
const shopeeSync = await readFile(new URL('../apps/worker-api/src/routes/api-sync/shopee/orders/sync.js', import.meta.url), 'utf8')
assert.equal((cronSource.match(/event\.cron === '17 1 \* \* \*'/g) || []).length, 2)
assert.doesNotMatch(cronSource, /event\.cron === '0 0 \* \* \*'/)
assert.match(wrangler, /crons = \["17 1 \* \* \*", "\*\/5 \* \* \* \*", "23 \* \* \* \*"\]/)
assert.match(shopeeSync, /source_updated_at: fromUnixSeconds\(order\.update_time\) \|\| nowBangkokText\(\)/)

console.log('Cron order incremental regression passed')