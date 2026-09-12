import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

const root = new URL('../', import.meta.url)
const read = relativePath => readFile(new URL(relativePath, root), 'utf8')
const flush = () => new Promise(resolve => setImmediate(resolve))
const apiTabsSource = await read('apps/fe/js/modules/oms-api-tabs.js')
const notificationsSource = await read('apps/fe/js/modules/oms-notifications.js')
const reportBotSource = await read('apps/fe/js/reports/report-bot.js')
const jobsSource = await read('apps/worker-api/src/routes/jobs/index.js')
const capabilitySource = await read('apps/worker-api/src/core/marketplace/shop-capability-core.js')
const shopCoreSource = await read('apps/worker-api/src/core/shared-data/shop-core-data.js')
const coreDataRouteSource = await read('apps/worker-api/src/routes/core-data/index.js')
const shopRouteSource = await read('apps/worker-api/src/routes/shops/index.js')
const botSettingsSource = await read('apps/fe/js/modules/oms-bot-settings.js')
const appMigration = await read('apps/worker-api/migrations/20260902_d1_rows_read_oms_jobs.sql')
const docsMigration = await read('docs/migrations/022_d1_rows_read_oms_jobs.sql')

assert.equal(appMigration, docsMigration, 'app and docs D1 migrations must stay identical')
assert.match(appMigration, /idx_orders_v2_oms_updated_order_id/)
assert.match(appMigration, /idx_jobs_created_at/)
assert.match(apiTabsSource, /const ORDER_POLL_MS = 30000/)
assert.match(apiTabsSource, /const MODULE_POLL_MS = 60000/)
assert.match(apiTabsSource, /document\.visibilityState !== 'visible' \|\| state\.isPollingOrders/)
assert.match(apiTabsSource, /payload\.mode === 'delta'/)
assert.match(notificationsSource, /const POLL_MS = 30000/)
assert.match(notificationsSource, /document\.visibilityState !== 'visible' \|\| checking/)
assert.match(notificationsSource, /payload\.mode === 'delta'/)
assert.match(reportBotSource, /if \(document\.visibilityState !== "visible"\) return/)
assert.match(jobsSource, /ORDER BY created_at DESC LIMIT \?/)
assert.match(capabilitySource, /const includeDiagnostics = options\.includeDiagnostics === true/)
assert.match(capabilitySource, /const orderSourceSummary = includeDiagnostics/)
assert.match(capabilitySource, /const operationDiagnosticSummary = includeDiagnostics/)
assert.match(shopCoreSource, /options\.includeCounts === true/)
assert.match(shopCoreSource, /includeDiagnostics: options\.includeDiagnostics === true/)
assert.match(shopRouteSource, /url\.searchParams\.get\('diagnostics'\)/)
assert.match(shopRouteSource, /listMarketplaceShopCapabilities\(env, \{ limit: 300, includeDiagnostics \}\)/)
assert.match(botSettingsSource, /api\/shops\/api-configs\?diagnostics=1/)

const originalWindow = globalThis.window
const originalDocument = globalThis.document
const originalFetch = globalThis.fetch
const originalSetInterval = globalThis.setInterval
const originalClearInterval = globalThis.clearInterval

const listeners = {}
const intervals = []
const calls = []
globalThis.window = {}
globalThis.document = {
  visibilityState: 'hidden',
  addEventListener(name, handler) {
    listeners[name] = handler
  },
  getElementById() {
    return null
  },
  querySelector() {
    return null
  }
}
globalThis.setInterval = (handler, delay) => {
  const timer = { handler, delay }
  intervals.push(timer)
  return timer
}
globalThis.clearInterval = () => {}
globalThis.fetch = async url => {
  const target = String(url)
  calls.push(target)
  if (target.includes('/api/orders/changes')) {
    return { ok: true, json: async () => ({
      data: [{ order_id: 'ORD-1', oms_updated_at: '2026-09-02 01:00:00', oms_status: 'SHIPPING' }],
      cursor: 'cursor-1',
      mode: 'snapshot'
    }) }
  }
  return { ok: true, json: async () => ({ workspaces: [], counters: {} }) }
}

const tabs = await import(`${new URL('apps/fe/js/modules/oms-api-tabs.js', root).href}?d1-hotfix-test=${Date.now()}`)
tabs.initApiDashboardTabs()
await Promise.resolve()
assert.equal(calls.length, 0, 'hidden OMS tab must not start network polling')
assert.equal(intervals.find(item => item.delay === 30000)?.delay, 30000)
assert.equal(typeof listeners.visibilitychange, 'function')

document.visibilityState = 'visible'
listeners.visibilitychange()
await flush()
await flush()
assert.equal(calls.filter(url => url.includes('/api/orders/changes')).length, 1)

const orderTimer = intervals.find(item => item.delay === 30000)
assert.ok(orderTimer)
orderTimer.handler()
await flush()
await flush()
const orderCalls = calls.filter(url => url.includes('/api/orders/changes'))
assert.equal(orderCalls.length, 2)
assert.match(orderCalls[1], /cursor=cursor-1/)

let releasePending
let pending = false
globalThis.fetch = async url => {
  const target = String(url)
  if (target.includes('/api/orders/changes')) {
    calls.push(target)
    if (pending) {
      return new Promise(resolve => {
        releasePending = () => resolve({ ok: true, json: async () => ({ data: [], cursor: 'cursor-2', mode: 'delta' }) })
      })
    }
    return { ok: true, json: async () => ({ data: [], cursor: 'cursor-2', mode: 'delta' }) }
  }
  calls.push(target)
  return { ok: true, json: async () => ({ workspaces: [], counters: {} }) }
}
pending = true
const firstPoll = tabs.pollApiDashboardOrders()
const secondPoll = tabs.pollApiDashboardOrders()
await Promise.resolve()
assert.equal(calls.filter(url => url.includes('/api/orders/changes')).length, 3, 'overlapping OMS requests must be coalesced')
releasePending()
await Promise.all([firstPoll, secondPoll])

globalThis.window = originalWindow
globalThis.document = originalDocument
globalThis.fetch = originalFetch
globalThis.setInterval = originalSetInterval
globalThis.clearInterval = originalClearInterval

const { getOrderChanges } = await import(new URL('apps/worker-api/src/routes/orders/read-update-webhook-support.js', root).href)
const dbCalls = []
const row = {
  order_id: 'ORD-1',
  platform: 'shopee',
  shop: 'chihuy1984',
  order_date: '2026-09-02 01:00:00',
  oms_status: 'SHIPPING',
  shipping_status: 'SHIPPED',
  oms_updated_at: '2026-09-02 01:00:00'
}
const db = {
  prepare(sql) {
    const call = { sql, params: [] }
    dbCalls.push(call)
    return {
      bind(...params) {
        call.params = params
        return {
          async all() {
            return { results: [row] }
          }
        }
      }
    }
  }
}
const env = { DB: db }
const initial = await getOrderChanges(new Request('https://test.local/api/orders/changes?limit=120'), env, {})
const initialBody = await initial.json()
assert.equal(initial.status, 200)
assert.equal(initialBody.mode, 'snapshot')
assert.ok(initialBody.cursor)
assert.match(dbCalls[0].sql, /ORDER BY o\.oms_updated_at DESC, o\.order_id DESC/)
assert.doesNotMatch(dbCalls[0].sql, /PRAGMA|ALTER TABLE/i)

const delta = await getOrderChanges(new Request(`https://test.local/api/orders/changes?limit=120&cursor=${encodeURIComponent(initialBody.cursor)}`), env, {})
const deltaBody = await delta.json()
assert.equal(deltaBody.mode, 'delta')
assert.equal(deltaBody.cursor_invalid, false)
assert.match(dbCalls[1].sql, /WHERE o\.oms_updated_at > \? OR \(o\.oms_updated_at = \? AND o\.order_id > \?\)/)
assert.match(dbCalls[1].sql, /ORDER BY o\.oms_updated_at ASC, o\.order_id ASC/)
assert.equal(dbCalls[1].params.length, 4)

const invalid = await getOrderChanges(new Request('https://test.local/api/orders/changes?limit=120&cursor=not-valid'), env, {})
const invalidBody = await invalid.json()
assert.equal(invalidBody.mode, 'snapshot')
assert.equal(invalidBody.cursor_invalid, true)

process.stdout.write('D1 rows-read hotfix tests passed\n')
