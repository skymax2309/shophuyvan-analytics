import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const omsUrl = 'https://shophuyvan-analytics.nghiemchihuy.workers.dev/pages/oms-dashboard.html?d1-quota-smoke=20260902'
const profilePath = 'E:/codex-chrome-profiles/shophuyvan-test'
const browser = await chromium.launchPersistentContext(profilePath, {
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  viewport: { width: 1366, height: 900 },
  args: ['--start-maximized', '--no-first-run', '--no-default-browser-check']
})

const page = browser.pages()[0] || await browser.newPage()
const orderRequests = []
page.on('request', request => {
  if (request.url().includes('/api/orders/changes')) orderRequests.push(request.url())
})

try {
  await page.goto(omsUrl, { waitUntil: 'domcontentloaded', timeout: 45000 })
  await page.waitForTimeout(5000)
  assert.match(await page.title(), /OMS|ShopHuyVan/i, 'production OMS page did not load')

  const liveBundle = await page.evaluate(async () => {
    const response = await fetch(`/js/modules/oms-api-tabs.js?live-smoke=${Date.now()}`, { cache: 'no-store' })
    return { status: response.status, source: await response.text() }
  })
  assert.equal(liveBundle.status, 200)
  assert.match(liveBundle.source, /const ORDER_POLL_MS = 30000/)
  assert.match(liveBundle.source, /payload\.mode === 'delta'/)
  assert.match(liveBundle.source, /document\.visibilityState !== 'visible'/)

  const initialRequestCount = orderRequests.length
  assert.ok(initialRequestCount >= 1, 'production OMS did not call the order changes endpoint')

  const checkButton = page.locator('button.api-dashboard-action').filter({ hasText: 'Kiểm tra ngay' }).first()
  await checkButton.waitFor({ state: 'visible', timeout: 15000 })
  const responsePromise = page.waitForResponse(response => (
    response.url().includes('/api/orders/changes') && response.ok()
  ), { timeout: 15000 })
  await checkButton.click()
  await responsePromise

  const visibilityState = await page.evaluate(() => document.visibilityState)
  process.stdout.write(JSON.stringify({
    ok: true,
    title: await page.title(),
    visibility_state: visibilityState,
    initial_order_change_requests: initialRequestCount,
    live_bundle_bytes: Buffer.byteLength(liveBundle.source),
    manual_check: 'passed',
    headless: false,
    profile: profilePath
  }) + '\n')
} catch (error) {
  const bodyText = await page.locator('body').innerText().catch(() => '')
  process.stderr.write(JSON.stringify({
    ok: false,
    error: error.message,
    url: page.url(),
    title: await page.title().catch(() => ''),
    body: bodyText.slice(0, 1200),
    order_requests: orderRequests
  }) + '\n')
  throw error
} finally {
  await browser.close()
}
