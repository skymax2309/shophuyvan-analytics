// LOCAL static UI/API contract checks. Not an authenticated browser E2E.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const root = fileURLToPath(new URL('../', import.meta.url))
const read = (p) => readFileSync(path.join(root, p), 'utf8')
const page = read('apps/fe/pages/finance-legacy-backfill.html')
const nav = read('apps/fe/layout/sidebar.html')
const css = read('apps/fe/css/system/finance-legacy-backfill.css')
const js = read('apps/fe/js/admin/finance-legacy-backfill.js')
const backend = read('apps/worker-api/src/routes/finance/legacy-fee-backfill.js')
const router = read('apps/worker-api/src/worker-router/primary-routes.js')
const verify = (file) => {
  const result = spawnSync('node', ['--check', path.join(root, file)], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr || file)
}

test('canonical page exists in the existing FE workspace shell and uses existing design CSS tokens', () => {
  assert.match(page, /lang="vi"/)
  assert.match(page, /data-shell-sidebar/)
  assert.match(page, /data-shell-page="finance-legacy-backfill"/)
  assert.match(page, /shv-system-workspace-page/)
  assert.match(page, /shophuyvan-design-tokens\.css/)
  assert.match(page, /shv-workspace-shell\.css/)
  assert.match(page, /system-core\.css/)
  assert.match(page, /finance-legacy-backfill\.css/)
  assert.match(page, /shell-loader\.js/)
})
test('system navigation exposes exactly one in-project Finance legacy page link', () => {
  assert.equal((nav.match(/data-shell-page="finance-legacy-backfill"/g) || []).length, 1)
  assert.match(nav, /href="\/pages\/finance-legacy-backfill\.html"/)
  const idx = nav.indexOf('data-shell-page="finance-legacy-backfill"')
  assert.ok(idx > nav.indexOf('data-shell-section="system"'))
  assert.ok(idx > nav.indexOf('id="shv-shell-subnav-system"'))
  assert.ok(idx < nav.indexOf('data-shell-page="settings"', idx))
})
test('page has preview and explicit separated write confirmation, no implicit submit', () => {
  for (const key of ['financeLegacyPreviewForm','financeLegacyApplyButton','financeLegacyConfirm','financeLegacyResults','financeLegacyConflict','financeLegacyNext']) {
    assert.ok(page.includes('id="' + key + '"'), key)
  }
  assert.match(page, /id="financeLegacyConfirm"[^>]*disabled/)
  assert.match(page, /id="financeLegacyApplyButton"[^>]*disabled/)
  assert.match(page, /id="financeLegacyPreviewButton"[^>]*disabled/)
  assert.match(page, /data-account-widget-host/)
  assert.match(page, /financeLegacyLoginLink/)
})
test('page does not auto-scan or write; setup only binds controls and authorizes actual session', () => {
  assert.match(js, /getCurrentUser\(\)/)
  assert.match(js, /user\.role !== 'admin'/)
  assert.match(js, /addEventListener\('submit'/)
  assert.match(js, /addEventListener\('click', applyConfirmedPage\)/)
  assert.doesNotMatch(js, /(?:DOMContentLoaded|initialize)\([\s\S]{0,120}loadPreview\(/)
})
test('remote caller derives API origin from existing SHV_AUTH config, never pins provider or domain', () => {
  assert.match(js, /window\.SHV_AUTH\?\.API/)
  assert.match(js, /window\.SHV_AUTH\?\.getToken/)
  assert.match(js, /Authorization: 'Bearer '/)
  assert.match(js, /cache: 'no-store'/)
  assert.match(js, /credentials: 'omit'/)
  assert.doesNotMatch(js, /workers\.dev|\.nghiemchihuy|localhost:\d+|Claude|Gemini|Aki|provider_session_unusable/i)
})
test('GET preview and POST apply use actual Finance Core route contracts', () => {
  assert.match(js, /preview: '\/api\/finance\/legacy-fee-backfill\/preview'/)
  assert.match(js, /apply: '\/api\/finance\/legacy-fee-backfill'/)
  assert.match(js, /action === 'preview' \? 'GET' : 'POST'/)
  assert.match(js, /mode: 'apply'/)
  assert.match(js, /confirmation: \{/)
  for (const f of ['cursor','nextCursor','scanned','planned']) assert.ok(js.includes('preview.' + f) || js.includes('preview.counts.' + f), f)
  assert.match(backend, /backfillHistoricalFinanceFeeReceipts/)
  assert.match(backend, /FINANCE_LEGACY_FEE_BACKFILL_APPLY_ENABLED/)
  assert.match(router, /\/api\/finance\/legacy-fee-backfill\/preview/)
})
test('server flag remains server-only and UI cannot silently enable it', () => {
  assert.match(backend, /APPLY_ENABLED_FLAG = '1'/)
  assert.doesNotMatch(js, /FINANCE_LEGACY_FEE_BACKFILL_APPLY_ENABLED/)
  assert.match(js, /window\.confirm\(/)
  assert.match(js, /state\.preview\?\.status === 'PASS'/)
  assert.match(js, /ui\.confirm\?\.checked === true/)
})
test('page cap of 50 and approved limit values match bounded backend', () => {
  for (const n of [10,25,50]) assert.match(page, new RegExp('value="' + n + '"'))
  assert.match(js, /\[10, 25, 50\]/)
  assert.match(js, /counts\.scanned > limit/)
})
test('owner conflicts, invalid count, failure and stale preview block write', () => {
  assert.match(js, /preview\.status === 'BLOCKED'/)
  assert.match(js, /state\.preview = null/)
  assert.match(js, /PREVIEW_COUNT_OVERFLOW/)
  assert.match(js, /messages\.blocked/)
  assert.match(js, /messages\.stale/)
  assert.match(js, /messages\.quota/)
  assert.match(js, /status === 429 \|\| error\?\.status === 507/)
})
test('UI copy is operator-facing Vietnamese and uses textContent rather than API JSON insertion', () => {
  assert.match(page, /Đối soát phí lịch sử/)
  assert.match(page, /Không tự động/)
  assert.match(js, /textContent/)
  assert.doesNotMatch(js, /innerHTML\s*=/)
  assert.doesNotMatch(page, /<pre[ >]/)
})
test('responsive layout stays mobile first with no sidebar or font replacements', () => {
  assert.match(css, /@media \(max-width: 1100px\)/)
  assert.match(css, /@media \(max-width: 600px\)/)
  assert.match(css, /grid-template-columns: minmax\(0, 1fr\)/)
  assert.match(css, /font-variant-numeric: tabular-nums/)
  assert.doesNotMatch(css, /@import|font-family\s*:/)
})
test('new script and existing shared layout JS syntax pass', () => {
  verify('apps/fe/js/admin/finance-legacy-backfill.js')
  verify('apps/fe/layout/shell-loader.js')
  assert.ok(existsSync(path.join(root,'apps/fe/pages/admin-users.html')))
})
