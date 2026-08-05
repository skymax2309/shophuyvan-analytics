import assert from 'node:assert/strict'
import { handleExternalApi } from '../apps/worker-api/src/routes/external/index.js'
import { writeJson } from './test-output.mjs'

function makeReadOnlyEnv() {
  const writes = []
  const productRow = {
    sku: 'K243',
    product_name: '20 Bộ KT 5mm X 30mm',
    description: '',
    images: '[]',
    image_url: 'https://example.test/k243.jpg',
    cost_invoice: 0,
    cost_real: 0,
    stock: 7,
    stock_main: 7,
    stock_sub: 0,
    platform: 'shopee',
    shop: 'chihuy1984',
    original_price: 45000,
    sale_price: 0,
    price_updated_at: '',
    updated_at: '',
    reserved_stock: 0,
    status: 'active',
    category: ''
  }
  const DB = {
    prepare(sql) {
      const normalized = String(sql || '').trim().toUpperCase()
      return {
        bind() {
          return {
            async first() {
              if (normalized.includes('COUNT(*) AS TOTAL')) return { total: 1 }
              if (normalized.includes('SELECT SKU') && normalized.includes('FROM PRODUCTS')) return { sku: 'K243' }
              if (normalized.includes('WITH VARIATION_SUMMARY')) return productRow
              return null
            },
            async all() {
              if (normalized.includes('WHERE PARENT_SKU = ?')) return { results: [] }
              return normalized.includes('FROM PRODUCTS P') ? { results: [productRow] } : { results: [] }
            },
            async run() {
              writes.push(normalized)
              throw new Error('read-only degraded mode must not write to D1')
            }
          }
        }
      }
    }
  }
  return {
    env: { DB, API_KEY_FOR_FACEBOOK_CRM: 'test-key' },
    writes
  }
}

const { env, writes } = makeReadOnlyEnv()
const request = new Request('https://worker.test/api/external/products?search=20%20B%E1%BB%99%20KT&limit=5', {
  headers: { Authorization: 'Bearer test-key' }
})
const response = await handleExternalApi(request, env, {}, null)
const payload = await response.json()

assert.equal(response.status, 200)
assert.equal(payload.success, true)
assert.equal(payload.data.length, 1)
assert.equal(payload.data[0].sku, 'K243')
assert.equal(payload.data[0].name, '20 Bộ KT 5mm X 30mm')
assert.deepEqual(writes, [])

const detailResponse = await handleExternalApi(
  new Request('https://worker.test/api/external/products/K243', {
    headers: { Authorization: 'Bearer test-key' }
  }),
  env,
  {},
  null
)
const detailPayload = await detailResponse.json()

assert.equal(detailResponse.status, 200)
assert.equal(detailPayload.success, true)
assert.equal(detailPayload.data.sku, 'K243')
assert.equal(detailPayload.data.variants.length, 1)
assert.deepEqual(writes, [])

writeJson({
  ok: true,
  cases: [
    'external_product_list_stays_read_only_when_d1_is_full',
    'external_product_detail_stays_read_only_when_d1_is_full'
  ]
})
