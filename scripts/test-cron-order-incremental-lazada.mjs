import assert from 'node:assert/strict'
import { installApiSyncLazadaOrdersSync } from '../apps/worker-api/src/routes/api-sync/lazada/orders/sync.js'

let itemFetches = 0
let importedPayload = null
const normalizeDate = value => String(value || '').trim()
const core = {
  ORDER_SOURCE_MODES: { API_SYNC: 'api_sync' },
  buildLazadaOrderWindow: () => ({ update_after: '2026-09-02T00:00:00+07:00', update_before: '2026-09-03T23:59:59+07:00' }),
  callLazadaWithShop: async (_env, _shop, path) => {
    if (path === '/orders/get') return { data: { orders: [
      { order_id: 'UNCHANGED', updated_at: '2026-09-03 07:00:00', created_at: '2026-09-03 06:00:00', statuses: ['pending'] },
      { order_id: 'CHANGED', updated_at: '2026-09-03 07:10:00', created_at: '2026-09-03 06:10:00', statuses: ['pending'] }
    ] } }
    if (path === '/order/items/get') {
      itemFetches += 1
      return { data: [] }
    }
    return { data: {} }
  },
  cleanCarrier: value => String(value || ''),
  cleanText: value => String(value ?? '').trim(),
  compactFeeDetail: value => value,
  feeDetailToPayload: () => ({}),
  firstText: (...values) => values.map(value => String(value ?? '').trim()).find(Boolean) || '',
  importOrdersV2: async request => {
    importedPayload = await request.json()
    return Response.json({ imported_orders: importedPayload.orders.length, imported_items: importedPayload.items.length, order_push: { sent: 0, total: 0, notified: 0 } })
  },
  mapLazadaTraceStatus: () => null,
  mapPlatformStatus: () => ({ oms: 'PENDING', type: 'normal', reason: '', shipping: 'pending' }),
  normalizeLazadaDate: normalizeDate,
  marketplaceContactFromLazadaOrder: () => ({}),
  nowBangkokText: () => '2026-09-03 07:20:00',
  pickFee: () => 0,
  preferOrderOrItems: () => 0,
  saveOrderFeeDetails: async () => 0,
  saveOrderTrackingCore: async () => ({}),
  upsertMarketplaceCustomerContact: async () => ({ status: 'ok' }),
  toMoney: value => Number(value || 0),
  trackingSummary: () => ({ events: [] }),
  uniqueTexts: values => [...new Set((values || []).map(value => String(value || '').trim()).filter(Boolean))]
}
installApiSyncLazadaOrdersSync(core)

const env = {
  DB: {
    prepare(sql) {
      assert.match(sql, /FROM orders_v2/)
      assert.match(sql, /order_id IN \(\?,\?\)/)
      return {
        bind(...ids) {
          assert.deepEqual(ids, ['UNCHANGED', 'CHANGED'])
          return {
            async all() {
              return { results: [
                { order_id: 'UNCHANGED', source_mode: 'api_sync', source_updated_at: '2026-09-03 07:00:00' },
                { order_id: 'CHANGED', source_mode: 'api_sync', source_updated_at: '2026-09-03 07:05:00' }
              ] }
            }
          }
        }
      }
    }
  }
}

const result = await core.importLazadaShop(env, {}, { api_shop_id: '1', shop_name: 'test-lazada' }, { fetch_trace: false, limit: 2 })
assert.equal(result.fetched, 1)
assert.equal(result.skipped_unchanged, 1)
assert.equal(result.imported_orders, 1)
assert.equal(itemFetches, 1, 'unchanged Lazada order must not call /order/items/get')
assert.deepEqual(importedPayload.orders.map(row => row.order_id), ['CHANGED'])
assert.equal(importedPayload.orders[0].source_updated_at, '2026-09-03 07:10:00')
console.log('Lazada cron incremental regression passed')