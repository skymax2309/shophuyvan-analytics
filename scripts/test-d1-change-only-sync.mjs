import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { advanceSyncWatermark, bangkokIsoFromEpoch, loadSyncWatermark, resolveWatermarkMaxCatchupSeconds, syncWindowStartEpoch } from '../apps/worker-api/src/core/marketplace/sync-watermark-core.js'
import { installApiSyncShopeeProductsBase } from '../apps/worker-api/src/routes/api-sync/shopee/products/base.js'
import { installApiSyncShopeeOrdersSync } from '../apps/worker-api/src/routes/api-sync/shopee/orders/sync.js'
import { installApiSyncLazadaOrdersSync } from '../apps/worker-api/src/routes/api-sync/lazada/orders/sync.js'
import { installApiSyncAdsCommonDatesMetrics } from '../apps/worker-api/src/routes/api-sync/ads/common/dates-metrics.js'

// ---------- D1 shim over node:sqlite ----------
const db = new DatabaseSync(':memory:')
let writeCount = 0
function stmt(sql, args) {
  return {
    bind(...a) { return stmt(sql, a) },
    async first() { return db.prepare(sql).get(...args) ?? null },
    async all() { return { results: db.prepare(sql).all(...args), success: true, meta: {} } },
    async run() { const r = db.prepare(sql).run(...args); writeCount += Number(r.changes) > 0 ? 1 : 0; return { success: true, meta: { changes: Number(r.changes) } } },
    _sql: sql, _args: args
  }
}
const DB = {
  prepare: (sql) => stmt(sql, []),
  batch: async (stmts) => { const out = []; for (const s of stmts) out.push(await s.run()); return out },
  exec: async (sql) => { db.exec(sql); return { count: 1 } }
}
db.exec(`CREATE TABLE orders_v2 (order_id TEXT PRIMARY KEY, platform TEXT DEFAULT '', shop TEXT DEFAULT '', source_mode TEXT DEFAULT '', source_updated_at TEXT DEFAULT '', revenue REAL);
CREATE TABLE shops (id INTEGER PRIMARY KEY, platform TEXT, shop_name TEXT, user_name TEXT, api_shop_id TEXT);`)
const env = { DB }
const fmt = (seconds) => {
  const date = new Date((Number(seconds) + 7 * 3600) * 1000)
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`
}

// ---------- 1. Pure window math ----------
{
  const now = 1_800_000_000
  assert.equal(syncWindowStartEpoch({ nowEpoch: now, lookbackSeconds: 7 * 86400, watermarkEpoch: 0 }), now - 7 * 86400, 'no watermark -> full lookback')
  assert.equal(syncWindowStartEpoch({ nowEpoch: now, lookbackSeconds: 7 * 86400, watermarkEpoch: now - 3600, overlapSeconds: 900 }), now - 3600 - 900, 'watermark minus overlap')
  // Catch-up (canary fix): a watermark older than the lookback must widen
  // the window back to watermark-overlap, not clamp to the lookback floor
  // (the old assertion here encoded exactly that skipping defect).
  assert.equal(syncWindowStartEpoch({ nowEpoch: now, lookbackSeconds: 7 * 86400, watermarkEpoch: now - 10 * 86400, overlapSeconds: 900 }), now - 10 * 86400 - 900, 'stale watermark 10d catches up in full')
  assert.equal(syncWindowStartEpoch({ nowEpoch: now, lookbackSeconds: 7 * 86400, watermarkEpoch: now - 30 * 86400, overlapSeconds: 900 }), now - 30 * 86400, 'stale watermark 30d reaches the default catch-up cap')
  assert.equal(syncWindowStartEpoch({ nowEpoch: now, lookbackSeconds: 7 * 86400, watermarkEpoch: now - 45 * 86400, overlapSeconds: 900 }), now - 30 * 86400, 'stale watermark 45d is bounded by the catch-up cap')
  assert.equal(syncWindowStartEpoch({ nowEpoch: now, lookbackSeconds: 7 * 86400, watermarkEpoch: now - 10 * 86400, overlapSeconds: 900, maxCatchupSeconds: 3 * 86400 }), now - 7 * 86400, 'catch-up cap below lookback never shrinks the normal window')
  assert.equal(resolveWatermarkMaxCatchupSeconds({}, {}), 30 * 86400, 'default catch-up cap is 30d')
  assert.equal(resolveWatermarkMaxCatchupSeconds({ SYNC_WATERMARK_MAX_CATCHUP_SECONDS: '172800' }, {}), 2 * 86400, 'env catch-up override honored')
  assert.equal(resolveWatermarkMaxCatchupSeconds({ SYNC_WATERMARK_MAX_CATCHUP_SECONDS: '99999999' }, {}), 90 * 86400, 'catch-up cap clamped at 90d')
  assert.equal(syncWindowStartEpoch({ nowEpoch: now, lookbackSeconds: 7 * 86400, watermarkEpoch: now - 3600, overlapSeconds: 0 }), now - 3600, 'zero overlap honored')
  process.stdout.write('1. window math PASS' + '\n')
}

// ---------- 2. Watermark store: advance-only + isolation ----------
{
  const shopA = { api_shop_id: 'A1', shop_name: 'Shop A' }
  const shopB = { api_shop_id: 'B2', shop_name: 'Shop B' }
  let r = await advanceSyncWatermark(env, { platform: 'shopee', shop: shopA, flow: 'orders', epoch: 1000, fetched: 3 })
  assert.equal(r.advanced, true)
  assert.equal((await loadSyncWatermark(env, { platform: 'shopee', shop: shopA, flow: 'orders' })).epoch, 1000)
  const writesBefore = writeCount
  r = await advanceSyncWatermark(env, { platform: 'shopee', shop: shopA, flow: 'orders', epoch: 900 })
  assert.equal(r.advanced, false, 'older epoch must not advance')
  assert.equal(writeCount, writesBefore, 'non-advancing call must not write')
  r = await advanceSyncWatermark(env, { platform: 'shopee', shop: shopA, flow: 'orders', epoch: 1000 })
  assert.equal(r.advanced, false, 'equal epoch is a no-op')
  assert.equal(await loadSyncWatermark(env, { platform: 'shopee', shop: shopB, flow: 'orders' }), null, 'shop isolation')
  assert.equal(await loadSyncWatermark(env, { platform: 'lazada', shop: shopA, flow: 'orders' }), null, 'platform isolation')
  process.stdout.write('2. watermark store PASS' + '\n')
}

// ---------- 3. Shopee: window narrows, advance on clean run only ----------
{
  const nowS = Math.floor(Date.now() / 1000)
  const calls = []
  let listShouldFail = false
  let detailRows = [
    { order_sn: 'S-NEW-1', update_time: nowS - 600 },
    { order_sn: 'S-NEW-2', update_time: nowS - 300 }
  ]
  const core = {
    ORDER_SOURCE_MODES: { API_SYNC: 'api_sync' },
    cleanText: (v) => String(v ?? '').trim(),
    firstText: (...vals) => vals.map((v) => String(v ?? '').trim()).find(Boolean) || '',
    firstPackage: () => ({}),
    fromUnixSeconds: fmt,
    nowBangkokText: () => fmt(nowS),
    fetchShopeeJson: async () => ({}),
    fetchShopeeShopJson: async (envArg, shop, path, params) => {
      calls.push({ path, params })
      if (path.includes('get_order_list')) {
        if (listShouldFail) throw new Error('shopee list boom')
        return { response: { order_list: detailRows.map((d) => ({ order_sn: d.order_sn })), more: false, next_cursor: '' } }
      }
      if (path.includes('get_order_detail')) return { response: { order_list: detailRows } }
      return {}
    },
    fetchShopeeOrderFeeDetail: async () => null,
    getShopeeTrackingNumber: async () => '',
    handleVariations: async () => Response.json({}),
    buildShopeeImportPayload: (shop, details) => ({ orders: details.map((d) => ({ order_id: d.order_sn })), items: [] }),
    importPayload: async (envArg, corsArg, payload) => ({ imported_orders: Array.isArray(payload?.orders) ? payload.orders.length : 0, imported_items: 0, order_push: { sent: 0, total: 0, notified: 0 } }),
    saveOrderFeeDetails: async () => 0,
    shouldFetchShopeeFee: () => false,
    parseBooleanOption: (v, d) => (v === undefined ? d : Boolean(v))
  }
  installApiSyncShopeeOrdersSync(core)
  installApiSyncShopeeProductsBase(core)
  // Keep the payload builder a stub: this suite tests windowing/dedupe,
  // not payload mapping (covered by the import suites).
  core.buildShopeeImportPayload = (shopArg, details) => ({ orders: details.map((d) => ({ order_id: d.order_sn })), items: [] })
  const shop = { api_shop_id: 'WM-S', shop_name: 'WM Shopee' }

  // Run 1: no watermark -> full 7d window; watermark advances to max update_time.
  let res = await core.importShopeeShop(env, {}, shop, { days: 7, limit: 20, use_watermark: true, fetch_tracking: false, fetch_fees: false })
  const listCall1 = calls.find((c) => c.path.includes('get_order_list'))
  assert.ok(Math.abs(listCall1.params.time_from - (nowS - 7 * 86400)) <= 5, `run1 full window, got from=${listCall1.params.time_from}`)
  assert.equal(res.watermark_advanced, true)
  let wm = await loadSyncWatermark(env, { platform: 'shopee', shop, flow: 'orders' })
  assert.equal(wm.epoch, nowS - 300, 'watermark = max update_time')

  // Run 2: window starts at watermark - 900s overlap; unchanged orders are
  // re-listed inside the overlap but deduped by the real change filter.
  db.prepare('INSERT INTO orders_v2 (order_id, source_mode, source_updated_at) VALUES (?, ?, ?)').run('S-NEW-1', 'api_sync', fmt(nowS - 600))
  db.prepare('INSERT INTO orders_v2 (order_id, source_mode, source_updated_at) VALUES (?, ?, ?)').run('S-NEW-2', 'api_sync', fmt(nowS - 300))
  calls.length = 0
  res = await core.importShopeeShop(env, {}, shop, { days: 7, limit: 20, use_watermark: true, fetch_tracking: false, fetch_fees: false })
  const listCall2 = calls.find((c) => c.path.includes('get_order_list'))
  assert.ok(Math.abs(listCall2.params.time_from - (nowS - 300 - 900)) <= 5, `run2 watermark window, got from=${listCall2.params.time_from}`)
  assert.equal(res.skipped_unchanged, 2, 'overlap re-reads are deduped, not re-imported')
  assert.equal(res.watermark_advanced, false, 'no newer update_time -> no advance')

  // Run 3: a late update inside the overlap is picked up (update_time moved).
  detailRows = [{ order_sn: 'S-NEW-2', update_time: nowS - 120 }, { order_sn: 'S-NEW-1', update_time: nowS - 600 }]
  res = await core.importShopeeShop(env, {}, shop, { days: 7, limit: 20, use_watermark: true, fetch_tracking: false, fetch_fees: false })
  assert.equal(res.skipped_unchanged, 1, 'only the late-changed order passes the filter')
  wm = await loadSyncWatermark(env, { platform: 'shopee', shop, flow: 'orders' })
  assert.equal(wm.epoch, nowS - 120, 'watermark advanced to the late update')

  // Run 4: list failure -> watermark must NOT advance.
  listShouldFail = true
  detailRows = [{ order_sn: 'S-NEW-9', update_time: nowS - 60 }]
  res = await core.importShopeeShop(env, {}, shop, { days: 7, limit: 20, use_watermark: true, fetch_tracking: false, fetch_fees: false }).catch((e) => ({ error: e.message }))
  wm = await loadSyncWatermark(env, { platform: 'shopee', shop, flow: 'orders' })
  assert.equal(wm.epoch, nowS - 120, 'failed list must not advance the watermark')

  // Run 5 (canary catch-up): a shop whose watermark is 10 days old must
  // list back to watermark-overlap even though the cron lookback is 7d,
  // and an order updated inside the previously skipped gap is imported.
  listShouldFail = false
  const staleShop = { api_shop_id: 'WM-S2', shop_name: 'WM Shopee Stale' }
  await advanceSyncWatermark(env, { platform: 'shopee', shop: staleShop, flow: 'orders', epoch: nowS - 10 * 86400, fetched: 1 })
  detailRows = [{ order_sn: 'S-OLD-1', update_time: nowS - 9 * 86400 }]
  calls.length = 0
  res = await core.importShopeeShop(env, {}, staleShop, { days: 7, limit: 20, use_watermark: true, fetch_tracking: false, fetch_fees: false })
  const listFroms = calls.filter((c) => c.path.includes('get_order_list')).map((c) => c.params.time_from)
  assert.ok(listFroms.length > 0, 'catch-up run listed orders')
  assert.ok(Math.abs(Math.min(...listFroms) - (nowS - 10 * 86400 - 900)) <= 5, `catch-up window reaches watermark-overlap, got min from=${Math.min(...listFroms)}`)
  assert.equal(res.watermark_advanced, true, 'gap order imported and watermark advanced')
  wm = await loadSyncWatermark(env, { platform: 'shopee', shop: staleShop, flow: 'orders' })
  assert.equal(wm.epoch, nowS - 9 * 86400, 'watermark advanced to the caught-up order')
  process.stdout.write('3. shopee watermark flow PASS' + '\n')
}

// ---------- 4. Lazada: update_after clamped; fallback blocks advance ----------
{
  const calls = []
  let failUpdateWindow = false
  const nowBkk = fmt(Math.floor(Date.now() / 1000))
  const rows = [
    { order_id: 'L-1', updated_at: nowBkk, created_at: nowBkk },
    { order_id: 'L-2', updated_at: nowBkk, created_at: nowBkk }
  ]
  const core = {
    ORDER_SOURCE_MODES: { API_SYNC: 'api_sync' },
    cleanText: (v) => String(v ?? '').trim(),
    firstText: (...vals) => vals.map((v) => String(v ?? '').trim()).find(Boolean) || '',
    nowBangkokText: () => nowBkk,
    callLazadaWithShop: async (envArg, shop, path, params) => {
      calls.push({ path, params })
      if (params?.update_after && failUpdateWindow) throw new Error('update_after rejected')
      return { data: { orders: rows.slice(Number(params?.offset || 0), Number(params?.offset || 0) + Number(params?.limit || 100)), countTotal: rows.length } }
    },
    importOrdersV2: async () => Response.json({ imported_orders: 2, imported_items: 0 }),
    marketplaceContactFromLazadaOrder: () => ({}),
    upsertMarketplaceCustomerContact: async () => ({ status: 'skip' }),
    saveOrderFeeDetails: async () => 0,
    saveOrderTrackingCore: async () => ({}),
    trackingSummary: () => ({ events: [] }),
    compactFeeDetail: (x) => x,
    feeDetailToPayload: () => ({}),
    pickFee: () => undefined,
    preferOrderOrItems: () => ({}),
    mapPlatformStatus: () => ({}),
    mapLazadaTraceStatus: () => null,
    cleanCarrier: (v) => String(v ?? '').trim(),
    cleanYmd: (v) => String(v ?? '').trim().slice(0, 10),
    ymdToBangkokEpoch: (v, endOfDay = false) => { const ms = Date.parse(`${String(v).slice(0, 10)}T${endOfDay ? '23:59:59' : '00:00:00'}+07:00`); return Number.isFinite(ms) ? Math.floor(ms / 1000) : 0 },
    toMoney: (v) => Number(v || 0),
    uniqueTexts: (arr) => [...new Set(arr)]
  }
  installApiSyncAdsCommonDatesMetrics(core)
  installApiSyncLazadaOrdersSync(core)
  const shop = { api_shop_id: 'WM-L', shop_name: 'WM Lazada' }
  const wmEpoch = Math.floor(Date.now() / 1000) - 3600
  await advanceSyncWatermark(env, { platform: 'lazada', shop, flow: 'orders', epoch: wmEpoch, fetched: 1 })

  let res = await core.importLazadaShop(env, {}, shop, { days: 7, limit: 2, use_watermark: true, fetch_trace: '0' })
  const listCall = calls.find((c) => c.path === '/orders/get')
  assert.equal(listCall.params.update_after, bangkokIsoFromEpoch(wmEpoch - 900), `update_after clamped to watermark-overlap, got ${listCall.params.update_after}`)
  assert.equal(res.watermark_advanced, true, 'clean updated-window run advances')

  // Fallback to created_at window: watermark must stay.
  const before = await loadSyncWatermark(env, { platform: 'lazada', shop, flow: 'orders' })
  failUpdateWindow = true
  calls.length = 0
  res = await core.importLazadaShop(env, {}, shop, { days: 7, limit: 2, use_watermark: true, fetch_trace: '0' })
  const wmAfter = await loadSyncWatermark(env, { platform: 'lazada', shop, flow: 'orders' })
  assert.equal(wmAfter.epoch, before.epoch, 'created_at fallback must not advance the update watermark')
  process.stdout.write('4. lazada watermark flow PASS' + '\n')
}

process.stdout.write('D1 CHANGE-ONLY SYNC (CP2) TESTS PASSED' + '\n')
