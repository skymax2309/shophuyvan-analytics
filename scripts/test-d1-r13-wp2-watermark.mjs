import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { advanceSyncWatermark, bangkokIsoFromEpoch, loadSyncWatermark, syncWindowStartEpoch } from '../apps/worker-api/src/core/marketplace/sync-watermark-core.js'
import { installApiSyncShopeeProductsBase } from '../apps/worker-api/src/routes/api-sync/shopee/products/base.js'
import { installApiSyncShopeeOrdersSync } from '../apps/worker-api/src/routes/api-sync/shopee/orders/sync.js'
import { installApiSyncLazadaOrdersSync } from '../apps/worker-api/src/routes/api-sync/lazada/orders/sync.js'
import { installApiSyncAdsCommonDatesMetrics } from '../apps/worker-api/src/routes/api-sync/ads/common/dates-metrics.js'

// R13 WP2 — watermark safety: partial-import advance (G1), same-second ties (G2),
// clock skew (G3), stale-watermark cap (G4), multi-shop isolation (G5),
// timezone / day boundary (G7). Manual-path gap (G6) is owned by WP3, not tested here.
// The vendor stubs are window-faithful: the Shopee list stub only returns rows
// inside [time_from, time_to] and the detail stub only returns the requested sns;
// the Lazada stub only returns rows with updated_at >= update_after. A stub that
// returned every row regardless of the window would hide cap/window defects.

// ---------- D1 shim over node:sqlite (with statement counters for WP2 metrics) ----------
const db = new DatabaseSync(':memory:')
let writeCount = 0
let selectCount = 0
function stmt(sql, args) {
  return {
    bind(...a) { return stmt(sql, a) },
    async first() { selectCount += 1; return db.prepare(sql).get(...args) ?? null },
    async all() { selectCount += 1; return { results: db.prepare(sql).all(...args), success: true, meta: {} } },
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
const nowS = Math.floor(Date.now() / 1000)
const metrics = []

// ---------- 1. Shopee: G1 throw + partial, G2 tie, G7 skew handled below ----------
{
  const calls = []
  let importMode = 'ok' // 'ok' | 'throw' | 'partial'
  let detailRows = [
    { order_sn: 'S-A', update_time: nowS - 600 },
    { order_sn: 'S-B', update_time: nowS - 300 }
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
        const from = Number(params.time_from || 0)
        const to = Number(params.time_to || 0)
        const list = detailRows
          .filter((d) => Number(d.update_time || 0) >= from && (!to || Number(d.update_time || 0) <= to))
          .map((d) => ({ order_sn: d.order_sn }))
        return { response: { order_list: list, more: false, next_cursor: '' } }
      }
      if (path.includes('get_order_detail')) {
        const wanted = new Set(String(params.order_sn_list || '').split(',').map((s) => s.trim()).filter(Boolean))
        return { response: { order_list: detailRows.filter((d) => wanted.has(d.order_sn)) } }
      }
      return {}
    },
    fetchShopeeOrderFeeDetail: async () => null,
    getShopeeTrackingNumber: async () => '',
    handleVariations: async () => Response.json({}),
    buildShopeeImportPayload: (shop, details) => ({ orders: details.map((d) => ({ order_id: d.order_sn })), items: [] }),
    importPayload: async (envArg, corsArg, payload) => {
      const n = Array.isArray(payload?.orders) ? payload.orders.length : 0
      if (importMode === 'throw') throw new Error('import 500: LOI DB D1 (Orders): boom')
      if (importMode === 'partial') return { imported_orders: Math.max(0, n - 1), imported_items: 0, order_push: { sent: 0, total: 0, notified: 0 } }
      return { imported_orders: n, imported_items: 0, order_push: { sent: 0, total: 0, notified: 0 } }
    },
    saveOrderFeeDetails: async () => 0,
    shouldFetchShopeeFee: () => false,
    parseBooleanOption: (v, d) => (v === undefined ? d : Boolean(v))
  }
  installApiSyncShopeeOrdersSync(core)
  installApiSyncShopeeProductsBase(core)
  core.buildShopeeImportPayload = (shopArg, details) => ({ orders: details.map((d) => ({ order_id: d.order_sn })), items: [] })
  const shop = { api_shop_id: 'WM-S', shop_name: 'WM Shopee' }
  const runOpts = { days: 7, limit: 20, use_watermark: true, fetch_tracking: false, fetch_fees: false }

  // S1 baseline: no watermark -> full 7d window; watermark advances to max update_time.
  const sel0 = selectCount; const wr0 = writeCount
  let res = await core.importShopeeShop(env, {}, shop, runOpts)
  const listFroms1 = calls.filter((c) => c.path.includes('get_order_list')).map((c) => c.params.time_from)
  assert.ok(Math.abs(Math.min(...listFroms1) - (nowS - 7 * 86400)) <= 5, `S1 full window, got min from=${Math.min(...listFroms1)}`)
  assert.equal(res.watermark_advanced, true)
  assert.equal((await loadSyncWatermark(env, { platform: 'shopee', shop, flow: 'orders' })).epoch, nowS - 300)
  metrics.push({ run: 'S1 shopee first full-window', fetched: res.fetched, skipped_unchanged: res.skipped_unchanged, watermark_advanced: res.watermark_advanced, selects: selectCount - sel0, writes: writeCount - wr0 })

  // S2: seed the imported rows (the stub import does not write orders_v2), then a
  // watermark run re-lists inside the 900s overlap but dedupes both rows.
  db.prepare('INSERT INTO orders_v2 (order_id, source_mode, source_updated_at) VALUES (?, ?, ?)').run('S-A', 'api_sync', fmt(nowS - 600))
  db.prepare('INSERT INTO orders_v2 (order_id, source_mode, source_updated_at) VALUES (?, ?, ?)').run('S-B', 'api_sync', fmt(nowS - 300))
  calls.length = 0
  const sel1 = selectCount; const wr1 = writeCount
  res = await core.importShopeeShop(env, {}, shop, runOpts)
  const listFroms2 = calls.filter((c) => c.path.includes('get_order_list')).map((c) => c.params.time_from)
  assert.ok(Math.abs(Math.min(...listFroms2) - (nowS - 300 - 900)) <= 5, `S2 watermark window, got min from=${Math.min(...listFroms2)}`)
  assert.equal(res.skipped_unchanged, 2, 'S2 overlap re-reads are deduped')
  assert.equal(res.watermark_advanced, false, 'S2 no newer update_time -> no advance')
  metrics.push({ run: 'S2 shopee watermark overlap (0 new)', fetched: res.fetched, skipped_unchanged: res.skipped_unchanged, watermark_advanced: res.watermark_advanced, selects: selectCount - sel1, writes: writeCount - wr1 })

  // S3 (G1 partial): 2 changed details, import reports only 1 imported -> the
  // watermark MUST NOT advance past the un-imported order.
  detailRows = [
    { order_sn: 'S-C', update_time: nowS - 120 },
    { order_sn: 'S-D', update_time: nowS - 60 }
  ]
  importMode = 'partial'
  res = await core.importShopeeShop(env, {}, shop, runOpts)
  assert.equal(res.imported_orders, 1, 'S3 stub reports a partial import')
  assert.equal((await loadSyncWatermark(env, { platform: 'shopee', shop, flow: 'orders' })).epoch, nowS - 300, 'S3 partial import must not advance the watermark')
  assert.equal(res.watermark_advanced, false, 'S3 watermark_advanced must be false on partial import')
  importMode = 'ok'

  // S4 (G1 throw): import throws (importOrdersV2 500) -> importer rejects, watermark stays.
  detailRows = [{ order_sn: 'S-E', update_time: nowS - 30 }]
  importMode = 'throw'
  let threw = false
  try { await core.importShopeeShop(env, {}, shop, runOpts) } catch (e) { threw = true; assert.match(e.message, /LOI DB D1/) }
  assert.equal(threw, true, 'S4 import failure must propagate')
  assert.equal((await loadSyncWatermark(env, { platform: 'shopee', shop, flow: 'orders' })).epoch, nowS - 300, 'S4 failed import must not advance the watermark')
  importMode = 'ok'

  // S5 (G2 tie): B re-listed with the SAME second-precision update_time it was
  // imported with is invisible to the change filter (stored >= remote -> skip).
  // That is the documented boundary of the second-precision filter: a content
  // change inside the same second is NOT detected here; status changes are
  // covered by the DB-driven status-sync backstop, not by this filter.
  detailRows = [{ order_sn: 'S-B', update_time: nowS - 300 }]
  res = await core.importShopeeShop(env, {}, shop, runOpts)
  assert.equal(res.skipped_unchanged, 1, 'S5 same-second re-list is skipped by the filter')
  assert.equal((await loadSyncWatermark(env, { platform: 'shopee', shop, flow: 'orders' })).epoch, nowS - 300, 'S5 no newer update_time -> no advance')
  // Same order, update_time MOVED inside the overlap -> imported, watermark advances.
  detailRows = [{ order_sn: 'S-B', update_time: nowS - 30 }]
  res = await core.importShopeeShop(env, {}, shop, runOpts)
  assert.equal(res.skipped_unchanged, 0, 'S5 moved update_time passes the filter')
  assert.equal((await loadSyncWatermark(env, { platform: 'shopee', shop, flow: 'orders' })).epoch, nowS - 30, 'S5 watermark advances to the moved update')
  process.stdout.write('1. shopee G1/G2 PASS' + '\n')
}

// ---------- 2. Shopee: G3 skew, G4 stale cap, G5 multi-shop ----------
{
  // G3 pure window math: a +/-15 min vendor/worker clock skew is absorbed by
  // the 900 s overlap in both directions.
  const now = 1_800_000_000
  const wm = now - 3600
  assert.equal(syncWindowStartEpoch({ nowEpoch: now + 900, lookbackSeconds: 7 * 86400, watermarkEpoch: wm, overlapSeconds: 900 }), wm - 900, 'G3 worker 15m behind vendor: window still starts at wm-overlap')
  assert.equal(syncWindowStartEpoch({ nowEpoch: now - 900, lookbackSeconds: 7 * 86400, watermarkEpoch: wm, overlapSeconds: 900 }), wm - 900, 'G3 worker 15m ahead of vendor: window still starts at wm-overlap')

  const calls = []
  let importMode = 'ok'
  let detailRows = [{ order_sn: 'S-F', update_time: nowS + 600 }]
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
        const from = Number(params.time_from || 0)
        const to = Number(params.time_to || 0)
        const list = detailRows
          .filter((d) => Number(d.update_time || 0) >= from && (!to || Number(d.update_time || 0) <= to))
          .map((d) => ({ order_sn: d.order_sn }))
        return { response: { order_list: list, more: false, next_cursor: '' } }
      }
      if (path.includes('get_order_detail')) {
        const wanted = new Set(String(params.order_sn_list || '').split(',').map((s) => s.trim()).filter(Boolean))
        return { response: { order_list: detailRows.filter((d) => wanted.has(d.order_sn)) } }
      }
      return {}
    },
    fetchShopeeOrderFeeDetail: async () => null,
    getShopeeTrackingNumber: async () => '',
    handleVariations: async () => Response.json({}),
    buildShopeeImportPayload: (shop, details) => ({ orders: details.map((d) => ({ order_id: d.order_sn })), items: [] }),
    importPayload: async (envArg, corsArg, payload) => {
      const n = Array.isArray(payload?.orders) ? payload.orders.length : 0
      if (importMode === 'throw') throw new Error('import 500: boom')
      if (importMode === 'partial') return { imported_orders: Math.max(0, n - 1), imported_items: 0, order_push: { sent: 0, total: 0, notified: 0 } }
      return { imported_orders: n, imported_items: 0, order_push: { sent: 0, total: 0, notified: 0 } }
    },
    saveOrderFeeDetails: async () => 0,
    shouldFetchShopeeFee: () => false,
    parseBooleanOption: (v, d) => (v === undefined ? d : Boolean(v))
  }
  installApiSyncShopeeOrdersSync(core)
  installApiSyncShopeeProductsBase(core)
  core.buildShopeeImportPayload = (shopArg, details) => ({ orders: details.map((d) => ({ order_id: d.order_sn })), items: [] })
  const shop = { api_shop_id: 'WM-S3', shop_name: 'WM Shopee Skew' }
  const runOpts = { days: 7, limit: 20, use_watermark: true, fetch_tracking: false, fetch_fees: false }

  // G3 importer: an order dated 600 s in the FUTURE (vendor clock ahead of the
  // worker) is outside the list window (time_to = worker now), so it is NOT
  // listed and the watermark does NOT advance past it -- safe direction: the
  // order is picked up by a later tick once the worker clock catches up.
  let res = await core.importShopeeShop(env, {}, shop, runOpts)
  assert.equal(res.fetched, 0, 'G3 future-dated order is outside this tick window')
  assert.equal(await loadSyncWatermark(env, { platform: 'shopee', shop, flow: 'orders' }), null, 'G3 no advance when nothing was listed')
  detailRows = [{ order_sn: 'S-F', update_time: nowS - 60 }]
  res = await core.importShopeeShop(env, {}, shop, runOpts)
  assert.equal(res.fetched, 1, 'G3 the same order is listed once it is in-window')
  assert.equal((await loadSyncWatermark(env, { platform: 'shopee', shop, flow: 'orders' })).epoch, nowS - 60, 'G3 watermark advances to the in-window update')

  // G4 stale cap: watermark 40 d old -> window is capped at 30 d; the 35 d old
  // order is outside every list window, is NOT imported, and the watermark
  // advances only to the in-window order. The 30 d+ gap is NOT silently
  // claimed synced: it needs a manual full sync / status backstop.
  const staleShop = { api_shop_id: 'WM-S4', shop_name: 'WM Shopee Stale40' }
  await advanceSyncWatermark(env, { platform: 'shopee', shop: staleShop, flow: 'orders', epoch: nowS - 40 * 86400, fetched: 1 })
  detailRows = [
    { order_sn: 'S-OLD', update_time: nowS - 35 * 86400 },
    { order_sn: 'S-NEW', update_time: nowS - 3600 }
  ]
  calls.length = 0
  res = await core.importShopeeShop(env, {}, staleShop, runOpts)
  const listFroms = calls.filter((c) => c.path.includes('get_order_list')).map((c) => c.params.time_from)
  assert.ok(Math.min(...listFroms) >= nowS - 30 * 86400 - 5, `G4 window respects the 30d cap, got min from=${Math.min(...listFroms)}`)
  assert.equal(res.fetched, 1, 'G4 only the in-window order is listed')
  assert.equal((await loadSyncWatermark(env, { platform: 'shopee', shop: staleShop, flow: 'orders' })).epoch, nowS - 3600, 'G4 watermark advances only to the in-window order')
  process.stdout.write('2. shopee G3/G4 PASS' + '\n')

  // G5 multi-shop: advancing one shop never touches another shop's watermark.
  const shopB = { api_shop_id: 'WM-S5', shop_name: 'WM Shopee Second' }
  detailRows = [{ order_sn: 'S-G', update_time: nowS - 120 }]
  res = await core.importShopeeShop(env, {}, shopB, runOpts)
  assert.equal(res.watermark_advanced, true)
  assert.equal((await loadSyncWatermark(env, { platform: 'shopee', shop: shopB, flow: 'orders' })).epoch, nowS - 120)
  assert.equal((await loadSyncWatermark(env, { platform: 'shopee', shop, flow: 'orders' })).epoch, nowS - 60, 'G5 first shop watermark untouched by the second shop run')
  assert.equal(await loadSyncWatermark(env, { platform: 'lazada', shop, flow: 'orders' }), null, 'G5 platform isolation holds at the importer level')
  process.stdout.write('3. shopee G5 PASS' + '\n')
}

// ---------- 3. Lazada: G1 throw + partial, G2 tie, G7 midnight boundary ----------
{
  const calls = []
  let importMode = 'ok' // 'ok' | 'throw' | 'partial'
  let failUpdateWindow = false
  let rows = []
  const parseBkk = (text) => { const ms = Date.parse(`${String(text || '').replace(' ', 'T')}+07:00`); return Number.isFinite(ms) ? ms : 0 }
  const core = {
    ORDER_SOURCE_MODES: { API_SYNC: 'api_sync' },
    cleanText: (v) => String(v ?? '').trim(),
    firstText: (...vals) => vals.map((v) => String(v ?? '').trim()).find(Boolean) || '',
    nowBangkokText: () => fmt(nowS),
    callLazadaWithShop: async (envArg, shop, path, params) => {
      calls.push({ path, params })
      if (path === '/orders/get') {
        if (params?.update_after && failUpdateWindow) throw new Error('update_after rejected')
        const bound = params?.update_after || params?.created_after || ''
        const boundMs = bound ? parseBkk(bound) : 0
        const key = params?.update_after ? 'updated_at' : 'created_at'
        const list = rows.filter((r) => !boundMs || parseBkk(r[key]) >= boundMs)
        const offset = Number(params?.offset || 0)
        const limit = Number(params?.limit || 100)
        return { data: { orders: list.slice(offset, offset + limit), countTotal: list.length } }
      }
      if (path === '/order/items/get') return { data: [] }
      return { data: {} }
    },
    importOrdersV2: async (request, envArg, corsArg) => {
      const body = await request.json().catch(() => ({ orders: [] }))
      const n = Array.isArray(body.orders) ? body.orders.length : 0
      if (importMode === 'throw') return Response.json({ error: 'LOI DB D1 (Orders): boom' }, { status: 500 })
      if (importMode === 'partial') return Response.json({ imported_orders: Math.max(0, n - 1), imported_items: 0 })
      return Response.json({ imported_orders: n, imported_items: 0 })
    },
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
  const runOpts = { days: 7, limit: 2, use_watermark: true, fetch_trace: '0' }
  const nowBkk = fmt(nowS)

  // L1 baseline: clean run advances to the newest updated_at.
  const shop = { api_shop_id: 'WM-L', shop_name: 'WM Lazada' }
  rows = [
    { order_id: 'L-1', updated_at: nowBkk, created_at: nowBkk },
    { order_id: 'L-2', updated_at: nowBkk, created_at: nowBkk }
  ]
  const lsel0 = selectCount; const lwr0 = writeCount
  let res = await core.importLazadaShop(env, {}, shop, runOpts)
  const listCall = calls.find((c) => c.path === '/orders/get')
  assert.ok(listCall.params.update_after, 'L1 update_after is set on a watermark run')
  assert.equal(res.watermark_advanced, true)
  assert.equal((await loadSyncWatermark(env, { platform: 'lazada', shop, flow: 'orders' })).epoch, nowS, 'L1 watermark = newest updated_at')
  metrics.push({ run: 'L1 lazada first full-window', fetched: res.fetched, skipped_unchanged: res.skipped_unchanged, watermark_advanced: res.watermark_advanced, selects: selectCount - lsel0, writes: writeCount - lwr0 })

  // L2 (G1 throw): importOrdersV2 answers 500 -> local importPayload throws ->
  // importer rejects, watermark stays null for the fresh shop.
  const throwShop = { api_shop_id: 'WM-L2', shop_name: 'WM Lazada Throw' }
  rows = [{ order_id: 'L-3', updated_at: fmt(nowS - 60), created_at: fmt(nowS - 60) }]
  importMode = 'throw'
  let threw = false
  try { await core.importLazadaShop(env, {}, throwShop, runOpts) } catch (e) { threw = true; assert.match(e.message, /LOI DB D1/) }
  assert.equal(threw, true, 'L2 import failure must propagate')
  assert.equal(await loadSyncWatermark(env, { platform: 'lazada', shop: throwShop, flow: 'orders' }), null, 'L2 failed import must not create a watermark')
  importMode = 'ok'

  // L3 (G1 partial): 2 changed rows, import reports 1 -> no advance; a clean
  // retry afterwards advances (the blocked run is retried, not lost).
  const partShop = { api_shop_id: 'WM-L3', shop_name: 'WM Lazada Partial' }
  rows = [
    { order_id: 'L-4', updated_at: fmt(nowS - 120), created_at: fmt(nowS - 120) },
    { order_id: 'L-5', updated_at: fmt(nowS - 60), created_at: fmt(nowS - 60) }
  ]
  importMode = 'partial'
  res = await core.importLazadaShop(env, {}, partShop, runOpts)
  assert.equal(res.imported_orders, 1, 'L3 stub reports a partial import')
  assert.equal(await loadSyncWatermark(env, { platform: 'lazada', shop: partShop, flow: 'orders' }), null, 'L3 partial import must not advance the watermark')
  assert.equal(res.watermark_advanced, false, 'L3 watermark_advanced must be false on partial import')
  importMode = 'ok'
  res = await core.importLazadaShop(env, {}, partShop, runOpts)
  assert.equal(res.watermark_advanced, true, 'L3 clean retry advances')
  assert.equal((await loadSyncWatermark(env, { platform: 'lazada', shop: partShop, flow: 'orders' })).epoch, nowS - 60, 'L3 watermark advances to the newest update on retry')

  // L4 (G2 tie): same-second re-list is skipped by the filter (documented
  // boundary, same as Shopee S5); a moved update_time inside the overlap is imported.
  const tieShop = { api_shop_id: 'WM-L4', shop_name: 'WM Lazada Tie' }
  rows = [{ order_id: 'L-6', updated_at: fmt(nowS - 300), created_at: fmt(nowS - 300) }]
  res = await core.importLazadaShop(env, {}, tieShop, runOpts)
  assert.equal((await loadSyncWatermark(env, { platform: 'lazada', shop: tieShop, flow: 'orders' })).epoch, nowS - 300)
  db.prepare('INSERT INTO orders_v2 (order_id, source_mode, source_updated_at) VALUES (?, ?, ?)').run('L-6', 'api_sync', fmt(nowS - 300))
  res = await core.importLazadaShop(env, {}, tieShop, runOpts)
  assert.equal(res.skipped_unchanged, 1, 'L4 same-second re-list is skipped by the filter')
  assert.equal((await loadSyncWatermark(env, { platform: 'lazada', shop: tieShop, flow: 'orders' })).epoch, nowS - 300, 'L4 no newer update_time -> no advance')
  rows = [{ order_id: 'L-6', updated_at: fmt(nowS - 30), created_at: fmt(nowS - 300) }]
  res = await core.importLazadaShop(env, {}, tieShop, runOpts)
  assert.equal(res.skipped_unchanged, 0, 'L4 moved update_time passes the filter')
  assert.equal((await loadSyncWatermark(env, { platform: 'lazada', shop: tieShop, flow: 'orders' })).epoch, nowS - 30, 'L4 watermark advances to the moved update')
  process.stdout.write('4. lazada G1/G2 PASS' + '\n')

  // L5 (G7 timezone): two orders straddling midnight Bangkok parse to the exact
  // epochs; the later one sets the watermark (no off-by-one from the +07:00 parse).
  const tzShop = { api_shop_id: 'WM-L5', shop_name: 'WM Lazada TZ' }
  rows = [
    { order_id: 'L-MID1', updated_at: '2026-11-08 23:59:59', created_at: '2026-11-08 23:59:59' },
    { order_id: 'L-MID2', updated_at: '2026-11-09 00:00:01', created_at: '2026-11-09 00:00:01' }
  ]
  const expectedMidEpoch = Math.floor(Date.parse('2026-11-09T00:00:01+07:00') / 1000)
  assert.equal(bangkokIsoFromEpoch(expectedMidEpoch), '2026-11-09T00:00:01+07:00', 'G7 bangkokIsoFromEpoch round-trips midnight')
  assert.equal(bangkokIsoFromEpoch(expectedMidEpoch - 2), '2026-11-08T23:59:59+07:00', 'G7 the second before midnight formats on the previous day')
  res = await core.importLazadaShop(env, {}, tzShop, runOpts)
  assert.equal(res.fetched, 2, 'L5 both midnight-straddling orders are listed')
  assert.equal((await loadSyncWatermark(env, { platform: 'lazada', shop: tzShop, flow: 'orders' })).epoch, expectedMidEpoch, 'L5 watermark = the later midnight order, exact epoch')
  process.stdout.write('5. lazada G7 PASS' + '\n')
}

process.stdout.write('WP2 METRICS (stubbed import; real-import rows in G9 E2E):' + '\n')
for (const m of metrics) process.stdout.write(`  ${m.run}: fetched=${m.fetched} skipped=${m.skipped_unchanged} advanced=${m.watermark_advanced} selects=${m.selects} writes=${m.writes}` + '\n')
process.stdout.write('D1 R13 WP2 WATERMARK TESTS PASSED' + '\n')
