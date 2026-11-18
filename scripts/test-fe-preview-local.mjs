import assert from 'node:assert/strict'
import { before, after, test } from 'node:test'
import http from 'node:http'
import { chromium } from 'playwright'
import { createFePreviewServer } from './serve-fe-preview.mjs'

let server
let base
before(async () => {
  server = createFePreviewServer()
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const addr = server.address()
  assert.equal(addr.address, '127.0.0.1')
  base = 'http://127.0.0.1:' + addr.port
})
after(async () => {
  if (server?.listening) await new Promise(resolve => server.close(resolve))
})

test('OMS and dashboard render real local frontend HTML with visible preview warning', async () => {
  for (const p of ['/pages/oms-dashboard.html', '/', '/pages/profit-dashboard.html']) {
    const r = await fetch(base + p)
    assert.equal(r.status, 200, p)
    assert.equal(r.headers.get('x-shv-preview'), 'localhost-no-auth-no-api')
    assert.match(r.headers.get('content-security-policy'), /connect-src 'self'/)
    assert.match(r.headers.get('content-security-policy'), /form-action 'self'/)
    assert.match(r.headers.get('cache-control'), /no-store/)
    assert.match(await r.text(), /id="shv-local-preview-banner"/)
  }
})

test('login URL only redirects to local OMS, ignoring external next= URLs', async () => {
  const r = await fetch(base + '/pages/login.html?next=https://example.com/admin',
    { redirect: 'manual' })
  assert.equal(r.status, 302)
  assert.equal(r.headers.get('location'), '/pages/oms-dashboard.html')
})

test('local auth guard is preview-only with no privileged token or credential storage', async () => {
  const r = await fetch(base + '/js/auth/auth-guard.js?v=production-cache')
  assert.equal(r.status, 200)
  const js = await r.text()
  assert.match(js, /local-preview/)
  assert.match(js, /requireAuth: async/)
  assert.doesNotMatch(js, /shv_admin_token|localStorage\.setItem|admin\/auth\/me/)
})

test('real API and unsafe file paths are denied, with all write methods blocked', async () => {
  const read = await fetch(base + '/api/admin/auth/me')
  assert.equal(read.status, 403)
  const write = await fetch(base + '/api/admin/auth/login', { method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{"username":"admin","password":"should-not-be-used"}' })
  assert.equal(write.status, 405)
  const hidden = await fetch(base + '/.env')
  assert.equal(hidden.status, 403)
  const traversal = await fetch(base + '/%2e%2e%5c%2e%2e%5cstate%5cCURRENT_HANDOFF.md')
  assert.notEqual(traversal.status, 200)
})

test('HTTP Host header cannot access localhost preview through DNS rebinding', async () => {
  const status = await new Promise((resolve, reject) => {
    const req = http.get(base + '/pages/oms-dashboard.html', { headers: { Host: 'attacker.example:8791' } },
      res => { res.resume(); res.on('end', () => resolve(res.statusCode)) })
    req.on('error', reject)
  })
  assert.equal(status, 403)
})

test('HEAD returns headers without file content or preview state', async () => {
  const r = await fetch(base + '/pages/oms-dashboard.html', { method: 'HEAD' })
  assert.equal(r.status, 200)
  assert.equal(await r.text(), '')
})

test('real Chrome loads OMS without login and blocks production API writes', async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    const page = await browser.newPage()
    await page.goto(base + '/pages/oms-dashboard.html', { waitUntil: 'domcontentloaded' })
    await page.locator('#shv-local-preview-banner').waitFor({ timeout: 15000 })
    assert.match(page.url(), /\/pages\/oms-dashboard\.html/)
    assert.equal(await page.evaluate(() => document.documentElement.dataset.userRole), 'admin')
    const auth = await page.evaluate(async () => ({
      token: window.SHV_AUTH.getToken(),
      previewUser: (await window.SHV_AUTH.getCurrentUser()).username
    }))
    assert.deepEqual(auth, { token: '', previewUser: 'local-preview' })
    const localApi = await page.evaluate(async () =>
      (await fetch('/api/admin/auth/me')).status)
    assert.equal(localApi, 403)
    const remoteWriteBlocked = await page.evaluate(async () => {
      try {
        await fetch('https://huyvan-worker-api.nghiemchihuy.workers.dev/api/admin/auth/login', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: '{"unsafe":true}'
        })
        return false
      } catch { return true }
    })
    assert.equal(remoteWriteBlocked, true)
    await page.goto(base + '/pages/login.html?next=https://example.com', {
      waitUntil: 'domcontentloaded'
    })
    assert.match(page.url(), /\/pages\/oms-dashboard\.html$/)
    assert.equal(await page.locator('#loginForm').count(), 0)
  } finally {
    await browser.close()
  }
})
