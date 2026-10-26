import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { refreshLazadaTokenForShop } from '../apps/worker-api/src/routes/shops/index.js'

const source = readFileSync(fileURLToPath(new URL('../apps/worker-api/src/routes/shops/index.js', import.meta.url)), 'utf8')
assert.match('const LAZADA_SECRET = "synthetic"', /const\s+LAZADA_SECRET\s*=/, 'Negative probe must detect a hardcoded secret declaration')
assert.doesNotMatch(source, /const\s+LAZADA_SECRET\s*=/, 'Do not embed a Lazada secret in the Worker source')
assert.match(source, /env\.LAZADA_APP_SECRET\s*\|\|\s*env\.LAZADA_SECRET/, 'Use canonical Cloudflare env bindings')
assert.match(source, /lazada_secret_unavailable/, 'The missing binding must fail closed')

const originalFetch = globalThis.fetch
let networkCalls = 0
globalThis.fetch = async url => {
  networkCalls++
  assert.ok(String(url).startsWith('https://auth.lazada.com/rest/auth/token/refresh?'), 'Known Lazada refresh endpoint only')
  return {ok:false, status:401, json:async()=>({message:'mock_lazada_denial'})}
}
try {
  await assert.rejects(refreshLazadaTokenForShop({}, { refresh_token:'synthetic-refresh-token' }), /lazada_secret_unavailable/)
  assert.equal(networkCalls,0,'No outbound call when secret is unconfigured')
  await assert.rejects(refreshLazadaTokenForShop({LAZADA_APP_SECRET:'synthetic-secret-never-live'}, {refresh_token:'synthetic-refresh-token'}), /mock_lazada_denial/)
  assert.equal(networkCalls,1,'Canonical Lazada secret binding reaches mocked signer and fetch')
  await assert.rejects(refreshLazadaTokenForShop({LAZADA_SECRET:'synthetic-alias-never-live'}, {refresh_token:'synthetic-refresh-token'}), /mock_lazada_denial/)
  assert.equal(networkCalls,2,'Legacy supported env name remains accepted, not a hardcoded literal')
} finally {
  globalThis.fetch=originalFetch
}
process.stdout.write('LAZADA_SECRET_SOURCE_GUARD=PASS; MISSING_BINDING_FAIL_CLOSED=PASS; MOCK_SIGNER=PASS; NO_REAL_NETWORK=PASS\\n')