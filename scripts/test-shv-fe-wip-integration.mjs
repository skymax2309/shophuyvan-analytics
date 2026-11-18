// Permanent regression for integrating formerly uncommitted ShopHuyVan frontend changes.
// All network and browser fixtures are localhost-only. No live D1, vendor or Worker mutations.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const frontend = path.join(root, 'apps/fe')
const read = file => fs.readFileSync(path.join(root, file), 'utf8')
const results = []
async function check(name, fn) {
  try {
    const detail = await fn()
    results.push({ name, pass: true })
    process.stdout.write('PASS ' + name + (detail ? ' ' + String(detail).slice(0, 90) : '') + '\n')
  } catch (error) {
    results.push({ name, pass: false, error: String(error.message || error).slice(0, 250) })
    process.stderr.write('FAIL ' + name + ': ' + String(error.stack || error) + '\n')
  }
}
function mockContext(initial) {
  const c = vm.createContext(initial)
  return c
}
function mockResponse(status, data) {
  return {
    ok: status >= 200 && status < 300, status,
    headers: { get: () => null },
    json: async () => data
  }
}

const timers = new Map()
let timerNumber = 0
let dailyCalls = 0
const filters = mockContext({
  window: { loadDaily: () => { dailyCalls++; return Promise.resolve('daily_result') } },
  document: {
    readyState: 'loading', addEventListener() {},
    querySelector: () => ({ id: 'tab-daily' }),
    querySelectorAll: () => [],
    getElementById: () => ({ value: '' })
  },
  setTimeout: fn => { const id = ++timerNumber; timers.set(id, fn); return id },
  clearTimeout: id => timers.delete(id)
})
vm.runInContext(read('apps/fe/js/dashboard/filters.js'), filters)

await check('rapid filter clicks coalesce into one active-tab read', async () => {
  const a = vm.runInContext('applyFilter()', filters)
  const b = vm.runInContext('applyFilter()', filters)
  assert.equal(timers.size, 1)
  timers.values().next().value()
  timers.clear()
  const out = await Promise.all([a, b])
  assert.equal(dailyCalls, 1)
  assert.equal(JSON.stringify(out), '[["daily_result"],["daily_result"]]')
})
await check('filter failures settle every waiter and later clicks recover', async () => {
  filters.window.loadDaily = () => { dailyCalls++; throw new Error('synthetic-failure') }
  const a = vm.runInContext('applyFilter()', filters)
  const b = vm.runInContext('applyFilter()', filters)
  timers.values().next().value()
  timers.clear()
  const settled = await Promise.allSettled([a, b])
  assert.equal(settled.filter(x => x.status === 'rejected').length, 2)
  filters.window.loadDaily = () => { dailyCalls++; return Promise.resolve('recovered') }
  const c = vm.runInContext('applyFilter()', filters)
  timers.values().next().value()
  timers.clear()
  assert.equal(JSON.stringify(await c), '["recovered"]')
  assert.equal(dailyCalls, 3)
})

const shops = [
  { id: 101, shop_name: 'Shared display name', platform: 'shopee', connected: true },
  { id: 102, shop_name: 'Shared display name', platform: 'shopee', connected: true }
]
const shopCalls = []
const shopNotices = []
const shopContext = mockContext({
  window: { __shopApiRows: shops },
  API: 'http://local.invalid',
  fetch: async (url, init) => {
    shopCalls.push({ url, init })
    if (String(url).endsWith('/sync-api-orders')) return mockResponse(200, { imported_orders: 1 })
    return mockResponse(200, { updated: 1, checked: 1 })
  },
  getShopApiState: shop => ({ platform: 'shopee', connected: true, refreshExpired: false }),
  notifyShopApi: (text, error) => shopNotices.push({ text, error }),
  loadShopWarehouses: () => {}
})
vm.runInContext(read('apps/fe/js/admin/shops/shop-api-actions.js'), shopContext)
await check('duplicate shop synchronization never starts a second job', async () => {
  const p1 = shopContext.window.syncApiOrdersForShop(101)
  const p2 = shopContext.window.syncApiOrdersForShop(101)
  await Promise.all([p1, p2])
  assert.equal(shopCalls.filter(c => c.url.endsWith('/sync-api-orders')).length, 1)
  assert.ok(shopNotices.some(x => x.error && /đang|dang/i.test(x.text)))
  assert.equal(shopContext.window.orderSyncInFlight.size, 0)
})
await check('distinct shop IDs with the same display name remain independent', async () => {
  const before = shopCalls.length
  const p1 = shopContext.window.syncApiOrdersForShop(101)
  const p2 = shopContext.window.syncApiOrdersForShop(102)
  await Promise.all([p1, p2])
  const recent = shopCalls.slice(before)
  assert.equal(recent.filter(c => c.url.endsWith('/sync-api-orders')).length, 2)
  assert.equal(recent.filter(c => c.url.endsWith('/sync-api-status')).length, 2)
  for (const call of recent.filter(c => c.url.endsWith('/sync-api-orders'))) {
    assert.equal(JSON.parse(call.init.body).use_watermark, true)
    assert.equal(call.init.method, 'POST')
  }
  assert.equal(shopContext.window.orderSyncInFlight.size, 0)
})

const kpiWindow = {
  shvSafeFetchJson: async (url) => ({ url }),
  shvIsFetchFallback: x => Boolean(x && x.__shvFetchFailed)
}
const kpi = mockContext({
  window: kpiWindow,
  document: { addEventListener() {}, getElementById: () => null }
})
vm.runInContext(read('apps/fe/js/dashboard/kpi.js'), kpi)
await check('Dashboard fetch runner observes maximum four requests in flight', async () => {
  const runner = vm.runInContext('shvFetchAllBounded', kpi)
  let active = 0, peak = 0, completed = 0
  const calls = Array.from({ length: 11 }, (_, i) => async () => {
    active++
    peak = Math.max(peak, active)
    await new Promise(resolve => setTimeout(resolve, 3))
    active--
    completed++
    return i
  })
  const result = await runner(calls, 4)
  assert.equal(result.length, 11)
  assert.equal(peak, 4)
  assert.equal(active, 0)
  assert.equal(completed, 11)
})
await check('Dashboard operation-cost failures remain distinguishable from valid zero data', async () => {
  const map = vm.runInContext('shvMapOperationCosts', kpi)
  assert.equal(map({ costs: [] }).__shvFetchFailed, undefined)
  assert.equal(map({}).__shvFetchFailed, true)
  assert.equal(map(null).__shvFetchFailed, true)
})
await check('Dashboard same-URL requests share an in-flight promise', async () => {
  const fetcher = vm.runInContext('shvBoundedFetchJson', kpi)
  const a = fetcher('/api/dashboard?from=test', {}, {})
  const b = fetcher('/api/dashboard?from=test', {}, {})
  assert.strictEqual(a, b)
  assert.deepEqual(await a, { url: '/api/dashboard?from=test' })
})

const analyticRequests = []
let analyticStatus = {}
let forbidPost = false
const analyticWindow = {}
const analytic = mockContext({
  window: analyticWindow,
  document: { getElementById: () => null },
  API: 'http://local.invalid',
  URLSearchParams,
  getFilterParams: () => '?from=2026-11-01&to=2026-11-18&platform=shopee&shop=ShopA&shop=ShopB',
  fetch: async (url, init = {}) => {
    analyticRequests.push({ url, method: init.method || 'GET', body: init.body })
    if (init.method === 'POST' && forbidPost)
      return mockResponse(403, { error: 'forbidden', code: 'FORBIDDEN' })
    return mockResponse(200, init.method === 'POST' ? { status: 'done' } : { rows: [], summary: { total_orders: 0 } })
  }
})
vm.runInContext(read('apps/fe/js/dashboard/order-analytics.js'), analytic)
// Browser window properties are global names; Node VM fixtures must bridge them.
analytic.loadOrderAnalytics = analyticWindow.loadOrderAnalytics
analytic.statusHook = (message, tone) => { analyticStatus = { message, tone } }
vm.runInContext('renderOrderAnalytics = function() {}; oaSetStatus = function(msg, tone) { statusHook(msg, tone) }', analytic)
await check('net-profit read loads with GET and does not mutate', async () => {
  analyticRequests.length = 0
  await analyticWindow.loadOrderAnalytics({})
  assert.equal(analyticRequests.length, 1)
  assert.equal(analyticRequests[0].method, 'GET')
  assert.ok(!analyticRequests[0].url.includes('rebuild='))
})
await check('net-profit rebuild makes one authorized POST followed by read-only GET', async () => {
  analyticRequests.length = 0
  await analyticWindow.rebuildOrderAnalytics()
  assert.deepEqual(analyticRequests.map(x => x.method), ['POST', 'GET'])
  assert.ok(analyticRequests[0].url.endsWith('/api/order-analytics/rebuild'))
  const b = JSON.parse(analyticRequests[0].body)
  assert.equal(b.from, '2026-11-01')
  assert.equal(b.sync_payment, false)
  assert.deepEqual([...b.shops], ['ShopA', 'ShopB'])
  assert.ok(!analyticRequests[1].url.includes('rebuild='))
})
await check('net-profit payment sync uses POST contract and explicit flag', async () => {
  analyticRequests.length = 0
  await analyticWindow.syncPaymentAndRebuildAnalytics()
  assert.deepEqual(analyticRequests.map(x => x.method), ['POST', 'GET'])
  assert.equal(JSON.parse(analyticRequests[0].body).sync_payment, true)
})
await check('server 403 blocks profit mutation and displays permission warning', async () => {
  analyticRequests.length = 0
  forbidPost = true
  await analyticWindow.rebuildOrderAnalytics()
  assert.equal(analyticRequests.length, 1)
  assert.equal(analyticRequests[0].method, 'POST')
  assert.equal(analyticStatus.tone, 'error')
  assert.ok(/quyền|quyen/i.test(analyticStatus.message))
})

const types = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript',
  '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json',
  '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2' }
const server = http.createServer((req, res) => {
  const uri = new URL(req.url, 'http://127.0.0.1')
  const pathName = decodeURIComponent(uri.pathname)
  if (pathName === '/api/admin/auth/me') {
    const token = String(req.headers.authorization || '').replace(/^Bearer /, '')
    const admin = token === 'fixture-admin'
    const cskh = token === 'fixture-cskh'
    const user = { id: 'synthetic', role: admin ? 'admin' : 'cskh',
      username: 'synthetic', permissions: admin ? ['*'] : ['orders.read'] }
    res.writeHead(admin || cskh ? 200 : 401, { 'content-type': 'application/json' })
    res.end(JSON.stringify(admin || cskh ? { user } : { error: 'invalid-session' }))
    return
  }
  if (pathName.startsWith('/api/')) {
    res.writeHead(req.method === 'GET' ? 200 : 403, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ status: 'ok', rows: [], summary: {}, total: 0 }))
    return
  }
  const requested = pathName === '/' ? '/index.html' : pathName
  const file = path.resolve(frontend, '.' + requested)
  if (!file.startsWith(frontend + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404); res.end('Not found'); return
  }
  res.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream' })
  res.end(fs.readFileSync(file))
})
let browser
try {
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const base = 'http://127.0.0.1:' + server.address().port
  browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true })
  async function profile(role) {
    const context = await browser.newContext({ viewport: { width: 1366, height: 900 }, serviceWorkers: 'block' })
    await context.addInitScript(r => {
      window.SHV_API = location.origin
      localStorage.setItem('shv_admin_token', 'fixture-' + r)
      localStorage.setItem('shv_admin_user', JSON.stringify({ id: 'synthetic', username: 'synthetic', role: r }))
    }, role)
    await context.route('**/*', route => {
      if (route.request().url().startsWith(base + '/')) return route.continue()
      return route.abort('blockedbyclient')
    })
    return context
  }
  const readonlyContext = await profile('cskh')
  const readonly = await readonlyContext.newPage()
  await readonly.goto(base + '/pages/profit-dashboard.html', { waitUntil: 'domcontentloaded', timeout: 20000 })
  await readonly.waitForFunction(() => document.documentElement.dataset.userRole === 'cskh', { timeout: 10000 })
  await check('CSKH cannot use net-profit rebuild buttons in real Chrome', async () => {
    await readonly.waitForFunction(() => document.querySelectorAll('[data-requires-permission="orders.sync"]').length === 2)
    await readonly.waitForFunction(() => [...document.querySelectorAll('[data-requires-permission="orders.sync"]')].every(x => x.disabled))
    const state = await readonly.locator('[data-requires-permission="orders.sync"]').evaluateAll(nodes => nodes.map(n => [n.disabled, n.getAttribute('aria-disabled')]))
    assert.equal(state.length, 2)
    assert.ok(state.every(x => x[0] && x[1] === 'true'))
  })
  await check('CSKH dynamically inserted late write control is disabled', async () => {
    await readonly.evaluate(() => {
      const button = document.createElement('button')
      button.id = 'shv-synthetic-late-write'
      button.dataset.requiresPermission = 'orders.sync'
      button.textContent = 'Tính lại'
      document.body.append(button)
    })
    await readonly.waitForFunction(() => document.getElementById('shv-synthetic-late-write')?.disabled, { timeout: 3000 })
  })
  await check('CSKH retains harmless read and export controls', async () => {
    const readButton = readonly.locator('button[onclick="loadOrderAnalytics()"]')
    const exportButton = readonly.locator('button[onclick="exportOrderAnalyticsCsv()"]')
    assert.equal(await readButton.isDisabled(), false)
    assert.equal(await exportButton.isDisabled(), false)
  })
  await readonlyContext.close()

  const adminContext = await profile('admin')
  const admin = await adminContext.newPage()
  await admin.goto(base + '/pages/profit-dashboard.html', { waitUntil: 'domcontentloaded', timeout: 20000 })
  await admin.waitForFunction(() => document.documentElement.dataset.userRole === 'admin', { timeout: 10000 })
  await check('admin retains net-profit action buttons', async () => {
    const values = await admin.locator('[data-requires-permission="orders.sync"]').evaluateAll(nodes => nodes.map(x => x.disabled))
    assert.deepEqual(values, [false, false])
  })
  await check('net-profit recalculation status component loads on actual page', async () => {
    await admin.waitForFunction(() => Boolean(window.ShvRecalcStatus))
    assert.equal(await admin.evaluate(() => typeof window.ShvRecalcStatus), 'object')
  })
  await admin.goto(base + '/pages/oms-dashboard.html', { waitUntil: 'domcontentloaded', timeout: 20000 })
  await admin.waitForFunction(() => Boolean(window.ShvRecalcStatus), { timeout: 7000 })
  await check('OMS cost saving distinguishes persisted product from failed recalculation', async () => {
    const v = await admin.evaluate(async () => {
      const mod = await import('/js/modules/oms-modals.js')
      const required = ['costTargetSku', 'costInvoiceInput', 'costRealInput', 'costPriceModal']
      for (const id of required) if (!document.getElementById(id)) throw Error('Missing real OMS field ' + id)
      mod.openCostModal('SYNTH-SKU')
      document.getElementById('costRealInput').value = '120000'
      const prev = window.fetch
      const calls = []
      window.fetch = async (url, opt) => {
        calls.push({ url: String(url), method: opt?.method || 'GET' })
        if (String(url).endsWith('/api/products')) return { ok: true, status: 200, json: async () => ({ ok: true }) }
        return { ok: false, status: 503, json: async () => ({ status: 'error' }) }
      }
      try {
        await mod.saveCostPrice()
        const btn = document.querySelector('#costPriceModal .btn-primary')
        return { calls, state: document.querySelector('#shv-recalc-status-oms')?.dataset.recalcState, restored: !btn.disabled }
      } finally { window.fetch = prev }
    })
    assert.deepEqual(v.calls.map(c => c.method), ['POST', 'POST'])
    assert.equal(v.state, 'partial')
    assert.equal(v.restored, true)
  })
  await check('OMS product-save denial never triggers recalculation', async () => {
    const v = await admin.evaluate(async () => {
      const mod = await import('/js/modules/oms-modals.js')
      mod.openCostModal('SYNTH-DENIED')
      document.getElementById('costRealInput').value = '21000'
      const prev = window.fetch
      const calls = []
      window.fetch = async (url, opt) => {
        calls.push({ url: String(url), method: opt?.method || 'GET' })
        return { ok: false, status: 403, json: async () => ({ error: 'forbidden' }) }
      }
      try {
        await mod.saveCostPrice()
        return { calls, state: document.querySelector('#shv-recalc-status-oms')?.dataset.recalcState }
      } finally { window.fetch = prev }
    })
    assert.equal(v.calls.length, 1)
    assert.ok(v.calls[0].url.endsWith('/api/products'))
    assert.equal(v.state, 'error')
  })
  await check('OMS SKU mapping persists without false recalc completion', async () => {
    const v = await admin.evaluate(async () => {
      const mod = await import('/js/modules/oms-modals.js')
      for (const id of ['mapTargetName', 'mapTargetRawSku', 'mapTargetOrderId', 'mapSearchInput', 'mapSkuResults', 'mapSkuModal']) {
        if (!document.getElementById(id)) throw Error('Missing real OMS map-SKU field ' + id)
      }
      mod.openMapModal({ platform_sku: 'SYNTH-RAW', order_id: 'SYNTH-ORDER' })
      const prev = window.fetch
      const calls = []
      window.fetch = async (url, opt) => {
        calls.push({ url: String(url), method: opt?.method || 'GET' })
        if (String(url).endsWith('/api/sync-variations'))
          return { ok: true, status: 200, json: async () => ({ ok: true }) }
        return { ok: false, status: 503, json: async () => ({ status: 'error' }) }
      }
      try {
        await mod.saveMapSku('SYNTH-INTERNAL')
        return { calls, state: document.querySelector('#shv-recalc-status-oms')?.dataset.recalcState }
      } finally { window.fetch = prev }
    })
    assert.deepEqual(v.calls.map(x => x.method), ['PATCH', 'POST'])
    assert.equal(v.state, 'partial')
  })
  await adminContext.close()
} catch (error) {
  results.push({ name: 'Chrome fixture setup and execution', pass: false, error: String(error.stack || error).slice(0, 450) })
  process.stderr.write(String(error.stack || error) + '\n')
} finally {
  if (browser) await browser.close()
  if (server.listening) await new Promise(resolve => server.close(resolve))
}
const pass = results.filter(x => x.pass).length
const report = { schema: 'shv-fe-wip-integration-test/v1', sourceRoot: root, isolatedLocalBrowser: true,
  liveProviderCalls: 0, passed: pass, failed: results.length - pass, total: results.length, results }
process.stdout.write('SHV_FE_WIP_INTEGRATION_TESTS=' + JSON.stringify({ total: report.total, passed: report.passed, failed: report.failed }) + '\n')
if (report.failed) process.exitCode = 2
