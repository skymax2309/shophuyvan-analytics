import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {signLazada, callLazadaWithShop} from '../apps/worker-api/src/routes/api/index.js'
import {fetchLazadaSignedMedia} from '../apps/worker-api/src/routes/video/lazada-media.js'

const source = relative => readFileSync(fileURLToPath(new URL('../' + relative, import.meta.url)), 'utf8')
const foundation = source('apps/worker-api/src/routes/api-sync/common/foundation-constants.js')
const auth = source('apps/worker-api/src/routes/api-sync/common/shop-auth.js')
const products = source('apps/worker-api/src/routes/api-sync/lazada/products/sync.js')
const media = source('apps/worker-api/src/routes/video/lazada-media.js')
assert.doesNotMatch(foundation, /(?:const\s+LAZADA_SECRET\s*=|core\.LAZADA_SECRET\s*=)/)
assert.doesNotMatch(auth, /const\s+LAZADA_SECRET\s*=\s*core\.LAZADA_SECRET/)
assert.match(auth, /env\?\.LAZADA_APP_SECRET\s*\|\|\s*env\?\.LAZADA_SECRET/)
assert.match(auth, /lazada_secret_unavailable/)
assert.match(products, /signLazada\('\/product\/price_quantity\/update', shop\.access_token, \{ payload \}, env\)/)
assert.match(products, /postLazadaPriceQuantityForm\(env, shop, requestPayload\)/)
assert.match(products, /getLazadaSellerId\(shop\.access_token, env\)/)
assert.match(products, /listLazadaProducts\(shop\.access_token, \{ \.\.\.options, warnings, env \}\)/)
assert.match(media, /signLazada\(path, shop\.access_token, lazadaParams\(params\), env\)/)

const originalFetch = globalThis.fetch
let networkCalls = 0
globalThis.fetch = async (url) => {
  networkCalls++
  assert.ok(String(url).startsWith('https://api.lazada.vn/rest'), 'Only a mocked Lazada API target may be called')
  return {
    ok: true, status: 200,
    text: async () => JSON.stringify({code:'0', data:{ok:true}}),
    json: async () => ({code:'0', data:{ok:true}})
  }
}
try {
  const syntheticShop = {id:1,access_token:'fake-shop-token',shop_name:'synthetic'}
  const fakeEnv = {LAZADA_APP_SECRET:'synthetic-secret-never-real'}
  await assert.rejects(signLazada('/seller/get',syntheticShop.access_token,{},{}),/lazada_secret_unavailable/)
  assert.equal(networkCalls,0)
  const signed = await signLazada('/seller/get',syntheticShop.access_token,{},fakeEnv)
  assert.match(signed.sign,/^[A-F0-9]{64}$/)
  await assert.rejects(signLazada('/seller/get',syntheticShop.access_token,{},{}),/lazada_secret_unavailable/,
    'Request-local bindings must not leak into another request')
  assert.equal(networkCalls,0)
  const result = await callLazadaWithShop(fakeEnv, syntheticShop, '/seller/get')
  assert.deepEqual(result.data,{ok:true})
  assert.equal(networkCalls,1)
  await assert.rejects(callLazadaWithShop({}, syntheticShop, '/seller/get'),/lazada_secret_unavailable/)
  assert.equal(networkCalls,1)
  await assert.rejects(fetchLazadaSignedMedia({},syntheticShop,'/media/test'),/lazada_secret_unavailable/)
  assert.equal(networkCalls,1)
  const response = await fetchLazadaSignedMedia(fakeEnv,syntheticShop,'/media/test')
  assert.equal(response.code,'0')
  assert.equal(networkCalls,2)
} finally {
  globalThis.fetch = originalFetch
}
process.stdout.write('LAZADA_API_SYNC_SECRET_BINDING=PASS; request-isolation=PASS; missing-secret-no-network=PASS; product-and-media-env-propagation=PASS\n')
