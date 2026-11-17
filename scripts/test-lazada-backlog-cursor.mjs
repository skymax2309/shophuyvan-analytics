// SHV-LAZADA-BACKLOG-CURSOR-20261117: actual-source + SQLite/D1-shim
// Bounded 2-order pages, durable cursor, no premature orders watermark.
// Synthetic-only: no network, no Chrome, no production D1 or credentials.
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { advanceSyncWatermark, bangkokIsoFromEpoch } from '../apps/worker-api/src/core/marketplace/sync-watermark-core.js'
import { installApiSyncLazadaOrdersSync } from '../apps/worker-api/src/routes/api-sync/lazada/orders/sync.js'

const sqlite = new DatabaseSync(':memory:')
sqlite.exec("CREATE TABLE orders_v2 (order_id TEXT PRIMARY KEY, platform TEXT, shop TEXT, source_mode TEXT, source_updated_at TEXT, revenue REAL)")
const stmt = (sql, args = []) => ({
  bind(...values) { return stmt(sql, values) },
  async run() {
    const r = sqlite.prepare(sql).run(...args)
    return { success: true, meta: { changes: Number(r.changes) } }
  },
  async first() { return sqlite.prepare(sql).get(...args) ?? null },
  async all() { return { results: sqlite.prepare(sql).all(...args), success: true } }
})
const env = { DB: { prepare: sql => stmt(sql) } }
const shop = { shop_name: 'shop-gamma', api_shop_id: '2001' }
const otherShop = { shop_name: 'shop-delta', api_shop_id: '2002' }
const now = Math.floor(Date.now() / 1000) - 120
const timestamp = epoch => bangkokIsoFromEpoch(epoch).slice(0, 19).replace('T', ' ')
const remote = Array.from({ length: 5 }, (_, i) => ({
  order_id: 'LZ-B' + (i + 1), shop: 'shop-gamma',
  updated_at: timestamp(now - 25 - i * 20),
  created_at: timestamp(now - 4000),
  statuses: ['pending'], price: 10000 + i
}))
let brokenOffset = -1
let brokenItems = ''
let partialImport = false
const requestedPages = []
const firstText = (...values) => values.map(x => String(x ?? '').trim()).find(Boolean) || ''
const core = {
  ORDER_SOURCE_MODES: { API_SYNC: 'api_sync' },
  buildLazadaOrderWindow: () => ({
    update_after: bangkokIsoFromEpoch(now - 3600),
    update_before: bangkokIsoFromEpoch(now + 300)
  }),
  callLazadaWithShop: async (_env, targetShop, endpoint, q = {}) => {
    if (endpoint === '/orders/get') {
      requestedPages.push({ shop: targetShop.api_shop_id, ...q })
      if (Number(q.offset) === brokenOffset) throw new Error('synthetic vendor failure')
      const after = Date.parse(q.update_after || q.created_after || '') / 1000
      const before = Date.parse(q.update_before || q.created_before || '') / 1000
      const isCreated = Boolean(q.created_after)
      const matched = remote
        .filter(row => row.shop === targetShop.shop_name)
        .filter(row => {
          const epoch = Date.parse((isCreated ? row.created_at : row.updated_at).replace(' ', 'T') + '+07:00') / 1000
          return epoch >= after && epoch <= before
        })
        .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
      return { data: { orders: matched.slice(Number(q.offset), Number(q.offset) + Number(q.limit)), ...(targetShop.api_shop_id === '2002' ? {} : { countTotal: matched.length }) } }
    }
    if (endpoint === '/order/items/get') {
      if (q.order_id === brokenItems) throw new Error('synthetic items timeout')
      return { data: [{ order_id: q.order_id, sku: 'SKU', quantity: 1, item_price: 1000, name: 'Synthetic item' }] }
    }
    return { data: [] }
  },
  cleanCarrier: x => String(x ?? ''),
  cleanText: x => String(x ?? '').trim(),
  compactFeeDetail: x => x,
  feeDetailToPayload: () => ({}),
  firstText,
  mapLazadaTraceStatus: () => null,
  mapPlatformStatus: () => ({ oms: 'PENDING', type: 'normal', reason: '', shipping: 'pending' }),
  normalizeLazadaDate: x => String(x ?? '').slice(0, 19).replace('T', ' '),
  marketplaceContactFromLazadaOrder: () => ({}),
  nowBangkokText: () => timestamp(now),
  pickFee: () => 0,
  preferOrderOrItems: () => 0,
  saveOrderFeeDetails: async () => 0,
  saveOrderTrackingCore: async () => ({}),
  upsertMarketplaceCustomerContact: async () => ({ status: 'ok' }),
  toMoney: x => Number(x || 0),
  trackingSummary: () => ({ events: [] }),
  uniqueTexts: list => [...new Set(list.filter(Boolean))],
  importOrdersV2: async request => {
    const payload = await request.json()
    const orders = partialImport ? [] : payload.orders
    for (const o of orders) sqlite.prepare(
      'INSERT INTO orders_v2 (order_id, platform, shop, source_mode, source_updated_at, revenue) VALUES (?, ?, ?, ?, ?, ?) ' +
      'ON CONFLICT(order_id) DO UPDATE SET source_updated_at=excluded.source_updated_at, revenue=excluded.revenue'
    ).run(o.order_id, 'lazada', o.shop, 'api_sync', o.source_updated_at, o.revenue)
    return Response.json({
      imported_orders: orders.length, imported_items: orders.length,
      order_push: { sent: 0, total: 0, notified: 0 }
    })
  }
}
installApiSyncLazadaOrdersSync(core)
const row = (flow, seller = '2001') => sqlite.prepare(
  'SELECT watermark_epoch, last_fetched, last_error FROM marketplace_sync_watermarks WHERE platform=? AND shop_key=? AND flow=?'
).get('lazada', seller, flow)
const total = () => sqlite.prepare('SELECT count(*) n FROM orders_v2').get().n
const opts = { days: 3, limit: 2, use_watermark: true, fetch_trace: false, trace_budget: 0 }
await advanceSyncWatermark(env, { platform: 'lazada', shop, flow: 'orders', epoch: now - 1800 })
const initialEpoch = row('orders').watermark_epoch

const r1 = await core.importLazadaShop(env, {}, shop, opts)
assert.equal(r1.catch_up_pending, true)
assert.equal(r1.backlog_next_offset, 2)
assert.equal(r1.watermark_advanced, false)
assert.equal(total(), 2)
assert.equal(row('orders').watermark_epoch, initialEpoch)
assert.equal(row('orders_backlog_cursor').last_fetched, 2)
const initialWindow = JSON.parse(row('orders_backlog_cursor').last_error)

brokenOffset = 2
const failPage = await core.importLazadaShop(env, {}, shop, opts)
assert.equal(failPage.catch_up_pending, true)
assert.equal(failPage.watermark_advanced, false)
assert.equal(total(), 2)
assert.equal(row('orders_backlog_cursor').last_fetched, 2)
brokenOffset = -1

brokenItems = 'LZ-B3'
const failItems = await core.importLazadaShop(env, {}, shop, opts)
assert.equal(failItems.catch_up_pending, true)
assert.equal(failItems.watermark_advanced, false)
assert.equal(row('orders_backlog_cursor').last_fetched, 2)
assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM orders_v2 WHERE order_id='LZ-B3'").get().n, 0)
brokenItems = ''

partialImport = true
const partial = await core.importLazadaShop(env, {}, shop, opts)
assert.equal(partial.catch_up_pending, true)
assert.equal(partial.watermark_advanced, false)
assert.equal(row('orders_backlog_cursor').last_fetched, 2)
partialImport = false

const r2 = await core.importLazadaShop(env, {}, shop, opts)
assert.equal(r2.catch_up_pending, true)
assert.equal(r2.backlog_next_offset, 4)
assert.equal(total(), 4)
assert.equal(row('orders').watermark_epoch, initialEpoch)
assert.deepEqual(JSON.parse(row('orders_backlog_cursor').last_error), initialWindow)

const other = await core.importLazadaShop(env, {}, otherShop, opts)
assert.equal(other.catch_up_pending, false)
assert.equal(row('orders_backlog_cursor', '2002'), undefined)
assert.equal(row('orders_backlog_cursor', '2001').last_fetched, 4)

const r3 = await core.importLazadaShop(env, {}, shop, opts)
assert.equal(r3.catch_up_pending, false)
assert.equal(r3.backlog_next_offset, 0)
assert.equal(r3.watermark_advanced, true)
assert.equal(total(), 5)
assert.equal(row('orders_backlog_cursor'), undefined)
assert.equal(row('orders').watermark_epoch, Date.parse(remote[0].updated_at.replace(' ', 'T') + '+07:00') / 1000)
assert.deepEqual(requestedPages.filter(p => p.shop === '2001').filter(p => p.update_after).slice(-1).map(p => Number(p.offset)), [4])
assert.equal(new Set(sqlite.prepare('SELECT order_id FROM orders_v2').all().map(x => x.order_id)).size, 5)
// Vendor without countTotal: an exactly full page is NOT proven complete.
// The next run must probe offset=2 and only then advance the watermark.
for (let i = 1; i <= 2; i++) remote.push({
  order_id: 'LZ-D' + i, shop: 'shop-delta',
  updated_at: timestamp(now - 40 - i), created_at: timestamp(now - 5000),
  statuses: ['pending'], price: 9000
})
const d1 = await core.importLazadaShop(env, {}, otherShop, opts)
assert.equal(d1.catch_up_pending, true)
assert.equal(d1.watermark_advanced, false)
assert.equal(row('orders_backlog_cursor', '2002').last_fetched, 2)
const d2 = await core.importLazadaShop(env, {}, otherShop, opts)
assert.equal(d2.catch_up_pending, false)
assert.equal(d2.watermark_advanced, true)
assert.equal(row('orders_backlog_cursor', '2002'), undefined)
assert.equal(total(), 7)
// A single short page with an item timeout must advertise catch-up pending.
const epsilon = { shop_name: 'shop-epsilon', api_shop_id: '2003' }
remote.push({
  order_id: 'LZ-E1', shop: 'shop-epsilon', updated_at: timestamp(now - 35),
  created_at: timestamp(now - 3000), statuses: ['pending'], price: 9000
})
brokenItems = 'LZ-E1'
const eFail = await core.importLazadaShop(env, {}, epsilon, opts)
assert.equal(eFail.catch_up_pending, true)
assert.equal(eFail.watermark_advanced, false)
assert.equal(row('orders_backlog_cursor', '2003'), undefined)
brokenItems = ''
const eOk = await core.importLazadaShop(env, {}, epsilon, opts)
assert.equal(eOk.catch_up_pending, false)
assert.equal(eOk.watermark_advanced, true)
assert.equal(total(), 8)
process.stdout.write('PASS Lazada backlog cursor: 3 gamma batches + 2 delta batches + epsilon retry, 8 orders, D1 watermark committed last\\n')
sqlite.close()
