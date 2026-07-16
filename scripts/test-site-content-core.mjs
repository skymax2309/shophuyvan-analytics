import assert from 'node:assert/strict'
import {
  isSafeAssetUrl,
  normalizeCustomerKey,
  normalizeSlug,
  sanitizeSiteHtml
} from '../apps/worker-api/src/core/site/site-content-core.js'

assert.equal(normalizeCustomerKey('0933 190 000'), '0933190000')
assert.equal(normalizeCustomerKey('+84 933 190 000'), '0933190000')
assert.equal(normalizeCustomerKey('840933190000'), '0933190000')
assert.equal(normalizeCustomerKey('abc'), '')

assert.equal(normalizeSlug('Máy Hút Chân Không Nhỏ Gọn K148'), 'may-hut-chan-khong-nho-gon-k148')
assert.equal(normalizeSlug('  Zalo ưu đãi 10%  '), 'zalo-uu-dai-10')

const dirtyHtml = `
  <h2 onclick="alert(1)">Ưu đãi</h2>
  <script>alert('bad')</script>
  <img src="javascript:alert(1)" onerror=alert(2)>
  <iframe src="https://example.com"></iframe>
`
const cleaned = sanitizeSiteHtml(dirtyHtml)
assert(!cleaned.includes('<script'))
assert(!cleaned.includes('onclick'))
assert(!cleaned.includes('onerror'))
assert(!cleaned.toLowerCase().includes('javascript:'))
assert(!cleaned.includes('<iframe'))

assert.equal(isSafeAssetUrl('https://cdn.example.com/a.jpg'), true)
assert.equal(isSafeAssetUrl('/assets/a.jpg'), true)
assert.equal(isSafeAssetUrl('/uploads/a.jpg'), true)
assert.equal(isSafeAssetUrl('data:image/png;base64,abc'), false)
assert.equal(isSafeAssetUrl('javascript:alert(1)'), false)

console.log('site-content-core tests passed')
