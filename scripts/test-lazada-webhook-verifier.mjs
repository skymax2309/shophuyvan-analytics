// Unit tests for the Lazada webhook verifier (SHV-LAZADA-REALTIME-20261116, A2).
// Run: node scripts/test-lazada-webhook-verifier.mjs
// Pure: no Worker, no D1, no network. Expected signatures are computed with
// node:crypto (independent of the module's WebCrypto implementation).
// The fixture contract is TEST_ONLY: a fixture signature must never verify as
// a production Lazada signature, and production acceptance stays gated behind
// LAZADA_WEBHOOK_VENDOR_CONTRACT_CONFIRMED=1 (HOLD_VENDOR_CONTRACT).
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import {
  verifyLazadaWebhook,
  computeLazadaPushSignature,
  computeLazadaFixtureSignature,
  isFreshLazadaPushTimestamp,
  extractLazadaSellerIds,
  LAZADA_WEBHOOK_CONTRACT
} from '../apps/worker-api/src/core/marketplace/lazada-webhook-verifier.js'

const APP_KEY = '135731'
const APP_SECRET = 'UNIT_TEST_APP_SECRET_DO_NOT_USE_IN_PROD'
const FIXTURE_KEY = 'UNIT_TEST_FIXTURE_KEY_DO_NOT_USE_IN_PROD'
const SHOP = { shop_name: 'shop-gamma', user_name: 'shop-gamma', api_shop_id: '2001', api_partner_id: '111111' }

function bodyTextFor(timestamp) {
  return JSON.stringify({
    seller_id: '2001',
    message_type: 0,
    data: {
      order_status: 'pending',
      status_update_time: 1603698638,
      trade_order_id: '260422900198363',
      trade_order_line_id: '260422900298363'
    },
    timestamp,
    site: 'lazada_vn'
  })
}

function requestWith(authorization) {
  return {
    headers: {
      get(name) {
        return String(name).toLowerCase() === 'authorization' ? authorization : null
      }
    }
  }
}

function hmacHex(secret, text) {
  return crypto.createHmac('sha256', secret).update(text, 'utf8').digest('hex')
}

const now = Date.now()
const bodyText = bodyTextFor(now)
const body = JSON.parse(bodyText)
const productionSig = hmacHex(APP_SECRET, APP_KEY + bodyText)
const fixtureSig = hmacHex(FIXTURE_KEY, `LAZADA-FIXTURE-V1:${APP_KEY}:${bodyText}`)

// 1. Module's own production construction matches an independent HMAC.
assert.equal(await computeLazadaPushSignature({ appKey: APP_KEY, appSecret: APP_SECRET, bodyText }), productionSig)
assert.equal(await computeLazadaFixtureSignature({ fixtureKey: FIXTURE_KEY, appKey: APP_KEY, bodyText }), fixtureSig)
assert.notEqual(productionSig, fixtureSig, 'fixture and production signatures must differ')

// 2. Contract status is HOLD until the Owner confirms the live portal.
assert.equal(LAZADA_WEBHOOK_CONTRACT.vendorContractStatus, 'HOLD_VENDOR_CONTRACT')

// 3. Production gate OFF (default): a cryptographically valid production
// signature is STILL quarantined — fail-closed is preserved.
{
  const result = await verifyLazadaWebhook(
    requestWith(productionSig),
    { LAZADA_APP_KEY: APP_KEY, LAZADA_APP_SECRET: APP_SECRET },
    bodyText, body, SHOP
  )
  assert.equal(result.verified, false)
  assert.equal(result.reason, 'lazada_vendor_contract_unconfirmed')
}

// 4. Production gate ON + valid signature -> verified, production contract.
{
  const result = await verifyLazadaWebhook(
    requestWith(productionSig),
    { LAZADA_APP_KEY: APP_KEY, LAZADA_APP_SECRET: APP_SECRET, LAZADA_WEBHOOK_VENDOR_CONTRACT_CONFIRMED: '1' },
    bodyText, body, SHOP
  )
  assert.equal(result.verified, true)
  assert.equal(result.reason, 'verified')
  assert.equal(result.contract, 'lazada_push_hmac_v1')
  assert.equal(result.order_id, '260422900198363')
}

// 5. Production gate ON + wrong secret -> signature_mismatch.
{
  const wrongSig = hmacHex('WRONG_SECRET', APP_KEY + bodyText)
  const result = await verifyLazadaWebhook(
    requestWith(wrongSig),
    { LAZADA_APP_KEY: APP_KEY, LAZADA_APP_SECRET: APP_SECRET, LAZADA_WEBHOOK_VENDOR_CONTRACT_CONFIRMED: '1' },
    bodyText, body, SHOP
  )
  assert.equal(result.verified, false)
  assert.equal(result.reason, 'signature_mismatch')
}

// 6. Tampered body -> signature_mismatch (raw bytes matter).
{
  const tampered = bodyText.replace('260422900198363', '260422900198364')
  const result = await verifyLazadaWebhook(
    requestWith(productionSig),
    { LAZADA_APP_KEY: APP_KEY, LAZADA_APP_SECRET: APP_SECRET, LAZADA_WEBHOOK_VENDOR_CONTRACT_CONFIRMED: '1' },
    tampered, JSON.parse(tampered), SHOP
  )
  assert.equal(result.verified, false)
  assert.equal(result.reason, 'signature_mismatch')
}

// 7. Missing Authorization -> missing_authorization (never fails open).
{
  const result = await verifyLazadaWebhook(requestWith(''), { LAZADA_APP_SECRET: APP_SECRET }, bodyText, body, SHOP)
  assert.equal(result.verified, false)
  assert.equal(result.reason, 'missing_authorization')
}

// 8. Unknown shop -> unknown_shop.
{
  const result = await verifyLazadaWebhook(requestWith(productionSig), { LAZADA_APP_SECRET: APP_SECRET }, bodyText, body, null)
  assert.equal(result.verified, false)
  assert.equal(result.reason, 'unknown_shop')
}

// 9. Shop spoof: body names seller 9999, resolved shop is 2001 -> shop_mismatch.
{
  const spoofBody = JSON.parse(bodyText)
  spoofBody.seller_id = '9999'
  const spoofText = JSON.stringify(spoofBody)
  const spoofSig = hmacHex(APP_SECRET, APP_KEY + spoofText)
  const result = await verifyLazadaWebhook(
    requestWith(spoofSig),
    { LAZADA_APP_KEY: APP_KEY, LAZADA_APP_SECRET: APP_SECRET, LAZADA_WEBHOOK_VENDOR_CONTRACT_CONFIRMED: '1' },
    spoofText, spoofBody, SHOP
  )
  assert.equal(result.verified, false)
  assert.equal(result.reason, 'shop_mismatch')
}

// 10. Missing seller_id -> missing_seller_id.
{
  const noSeller = JSON.parse(bodyText)
  delete noSeller.seller_id
  const result = await verifyLazadaWebhook(requestWith(productionSig), { LAZADA_APP_SECRET: APP_SECRET }, JSON.stringify(noSeller), noSeller, SHOP)
  assert.equal(result.verified, false)
  assert.equal(result.reason, 'missing_seller_id')
}

// 11. Stale / missing timestamp -> replay guard.
{
  assert.equal(isFreshLazadaPushTimestamp(now), true)
  assert.equal(isFreshLazadaPushTimestamp(now - 25 * 60 * 60 * 1000), false)
  assert.equal(isFreshLazadaPushTimestamp(''), false)
  const staleText = bodyTextFor(now - 25 * 60 * 60 * 1000)
  const staleSig = hmacHex(APP_SECRET, APP_KEY + staleText)
  const result = await verifyLazadaWebhook(
    requestWith(staleSig),
    { LAZADA_APP_KEY: APP_KEY, LAZADA_APP_SECRET: APP_SECRET, LAZADA_WEBHOOK_VENDOR_CONTRACT_CONFIRMED: '1' },
    staleText, JSON.parse(staleText), SHOP
  )
  assert.equal(result.verified, false)
  assert.equal(result.reason, 'stale_timestamp')
  const noTs = JSON.parse(bodyText)
  delete noTs.timestamp
  const noTsText = JSON.stringify(noTs)
  const noTsResult = await verifyLazadaWebhook(requestWith('x'), {}, noTsText, noTs, SHOP)
  assert.equal(noTsResult.verified, false)
  assert.equal(noTsResult.reason, 'missing_timestamp')
}

// 12. Empty body -> missing_body.
{
  const result = await verifyLazadaWebhook(requestWith(productionSig), {}, '', {}, SHOP)
  assert.equal(result.verified, false)
  assert.equal(result.reason, 'missing_body')
}

// 13. TEST_ONLY fixture: valid fixture signature verifies ONLY as fixture_test_only.
{
  const result = await verifyLazadaWebhook(
    requestWith(fixtureSig),
    { LAZADA_APP_KEY: APP_KEY, LAZADA_WEBHOOK_TEST_FIXTURE_KEY: FIXTURE_KEY },
    bodyText, body, SHOP
  )
  assert.equal(result.verified, true)
  assert.equal(result.reason, 'fixture_verified')
  assert.equal(result.contract, 'fixture_test_only')
}

// 14. Fixture signature with the fixture key ABSENT -> not verified (no bypass).
{
  const result = await verifyLazadaWebhook(
    requestWith(fixtureSig),
    { LAZADA_APP_KEY: APP_KEY, LAZADA_APP_SECRET: APP_SECRET },
    bodyText, body, SHOP
  )
  assert.equal(result.verified, false)
  assert.equal(result.reason, 'lazada_vendor_contract_unconfirmed')
}

// 15. Wrong fixture key -> not verified.
{
  const result = await verifyLazadaWebhook(
    requestWith(fixtureSig),
    { LAZADA_APP_KEY: APP_KEY, LAZADA_WEBHOOK_TEST_FIXTURE_KEY: 'SOME_OTHER_KEY' },
    bodyText, body, SHOP
  )
  assert.equal(result.verified, false)
}

// 16. Verifier is stateless: the same valid event verifies twice; duplicate
// defence belongs to the queue_key, not the verifier.
{
  const env = { LAZADA_APP_KEY: APP_KEY, LAZADA_APP_SECRET: APP_SECRET, LAZADA_WEBHOOK_VENDOR_CONTRACT_CONFIRMED: '1' }
  const first = await verifyLazadaWebhook(requestWith(productionSig), env, bodyText, body, SHOP)
  const second = await verifyLazadaWebhook(requestWith(productionSig), env, bodyText, body, SHOP)
  assert.equal(first.verified, true)
  assert.equal(second.verified, true)
}

// 17. Seller-id extraction covers the documented envelope shapes.
assert.deepEqual(extractLazadaSellerIds(body), ['2001'])
assert.deepEqual(extractLazadaSellerIds({ data: { sellerIdList: ['2001'] } }), ['2001'])
assert.deepEqual(extractLazadaSellerIds({}), [])
