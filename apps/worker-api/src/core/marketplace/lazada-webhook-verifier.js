// Lazada Push Mechanism (Message Service) webhook verifier — SHV-LAZADA-REALTIME-20261116 (A2).
//
// CONTRACT STATUS: HOLD_VENDOR_CONTRACT.
// The official Lazada portal (open.lazada.com, docId 121327) renders client-side
// and could not be read directly in this session (fetch timed out 2026-11-16);
// the HMAC construction below is corroborated by TWO independent secondary
// sources that both claim to reproduce the official Push Mechanism guide:
//   1. docs.intelligent.page/connectors/lazada (mirror of the official portal
//      via lazykern/ecommerce-api-docs): "The Authorization header holds a
//      lowercase hex HMAC-SHA256. The base string is the app key concatenated
//      with the raw request body exactly as received, and the key is the app
//      secret. Compare in constant time, and capture the raw bytes before any
//      JSON parse or re-serialisation."
//   2. laraditz/lazada SDK: Lazada::verifyPushSignature(rawBody, authorization)
//      compares the push Authorization header with the expected signature of
//      the raw body using a timing-safe comparison.
// Because the live portal was NOT read, production HMAC acceptance is gated
// behind an explicit Owner-controlled flag (env LAZADA_WEBHOOK_VENDOR_CONTRACT_CONFIRMED
// === '1'). Until the Owner confirms the contract against the live portal /
// a first real Lazada push, production webhooks stay fail-closed exactly as
// before (verified:false -> quarantined). NEVER remove that gate to make
// webhooks run.
//
// What this module DOES verify (in order, first failure wins, fail-closed):
//   1. non-empty raw body, 2. Authorization header present,
//   3. shop resolved (unknown shop -> quarantine, no routing),
//   4. seller identifiers in the body bind to the resolved shop
//      (a body naming another shop -> shop_mismatch; this is what stops an
//      attacker using one shop's order_id to spend another shop's token),
//   5. envelope timestamp present and inside the replay window,
//   6. HMAC signature over the RAW body (never a re-serialised body).
// Duplicate/replay defence beyond the timestamp window lives downstream:
// the push queue's queue_key ON CONFLICT preserves done/quarantined rows, so
// a redelivered event can never double-execute. HTTP 200 is the transport
// acknowledgement only and is NEVER proof of processing.
//
// TEST_ONLY fixture contract: when env LAZADA_WEBHOOK_TEST_FIXTURE_KEY is set
// (LOCAL E2E ONLY — never set in production), a second HMAC construction with
// a distinct domain separator is accepted and labelled contract:
// 'fixture_test_only'. A fixture signature can never collide with a production
// signature (different key AND different base string), and a fixture-verified
// event must never be reported as a Lazada production signature.

const DEFAULT_LAZADA_APP_KEY = '135731'
// Same value as core.LAZADA_APP_KEY (foundation-constants.js) and the app key
// used by signLazada (shop-auth.js). The app key is public, not a secret;
// the secret is env LAZADA_APP_SECRET / LAZADA_SECRET and is never logged.
const LAZADA_PUSH_TIMESTAMP_WINDOW_MS = 24 * 60 * 60 * 1000
// Lazada retries a failed push after 30 minutes, up to 12 attempts (6h span),
// so the window must cover legitimate retries. Exact-duplicate defence is
// the queue_key, not this window.
const FIXTURE_DOMAIN = 'LAZADA-FIXTURE-V1'

export const LAZADA_WEBHOOK_CONTRACT = Object.freeze({
  production: 'lazada_push_hmac_v1',
  fixture: 'fixture_test_only',
  vendorContractStatus: 'HOLD_VENDOR_CONTRACT',
  vendorContractNote: 'HMAC construction corroborated by mirror + SDK (see header); NOT confirmed against the live open.lazada.com portal. Production acceptance requires LAZADA_WEBHOOK_VENDOR_CONTRACT_CONFIRMED=1.',
  timestampWindowMs: LAZADA_PUSH_TIMESTAMP_WINDOW_MS
})

function cleanText(value) {
  return String(value ?? '').replace(/ /g, ' ').trim()
}

function lowerText(value) {
  return cleanText(value).toLowerCase()
}

async function hmacSha256Hex(secret, text) {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  )
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(text))
  return [...new Uint8Array(signature)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

function constantTimeEqual(left, right) {
  const a = cleanText(left)
  const b = cleanText(right)
  let diff = a.length === b.length ? 0 : 1
  const max = Math.max(a.length, b.length)
  for (let index = 0; index < max; index += 1) {
    diff |= (a.charCodeAt(index) || 0) ^ (b.charCodeAt(index) || 0)
  }
  return diff === 0
}

// Pure helper (unit-tested): the documented production construction.
// expected = lowercase hex HMAC-SHA256(appSecret, appKey + rawBody).
export async function computeLazadaPushSignature({ appKey, appSecret, bodyText }) {
  return hmacSha256Hex(cleanText(appSecret), `${cleanText(appKey)}${String(bodyText ?? '')}`)
}

// Pure helper (unit-tested): the TEST_ONLY fixture construction. Distinct key
// AND distinct base string, so it can never validate as a production signature.
export async function computeLazadaFixtureSignature({ fixtureKey, appKey, bodyText }) {
  return hmacSha256Hex(
    cleanText(fixtureKey),
    `${FIXTURE_DOMAIN}:${cleanText(appKey)}:${String(bodyText ?? '')}`
  )
}

export function isFreshLazadaPushTimestamp(timestamp, nowMs = Date.now()) {
  const ms = Number(timestamp)
  if (!Number.isFinite(ms) || ms <= 0) return false
  return Math.abs(Number(nowMs) - ms) <= LAZADA_PUSH_TIMESTAMP_WINDOW_MS
}

export function extractLazadaSellerIds(body = {}) {
  const data = body?.data && typeof body.data === 'object' ? body.data : {}
  const list = data.sellerIdList
  const values = [
    body.seller_id,
    body.sellerId,
    body.shop_id,
    body.user_id,
    data.seller_id,
    data.sellerId,
    data.shop_id,
    data.user_id,
    ...(Array.isArray(list) ? list : [])
  ]
  return [...new Set(values.map(lowerText).filter(Boolean))]
}

function shopIdentitySet(shop = {}) {
  // api_partner_id is an application identity, NOT a seller/shop owner.
  // It can be shared by multiple shops and must never authorize a push.
  // Prefer the canonical Lazada shop id; legacy rows lacking that id may
  // still resolve against their configured shop/user aliases.
  const canonical = lowerText(shop.api_shop_id)
  if (canonical) return new Set([canonical])
  return new Set([shop.shop_name, shop.user_name].map(lowerText).filter(Boolean))
}

function normalizeAuthorization(header) {
  return lowerText(header).replace(/^sha256\s*=\s*/i, '')
}

function fail(reason, message, extra = {}) {
  return { verified: false, reason, message, contract: null, ...extra }
}

// verify(event, context) -> { verified, reason, contract, message, ... }.
// Signature matches the processLazadaWebhook call site:
//   verifyLazadaWebhook(request, env, bodyText, body, shop)
// `request` supplies only the Authorization header. `shop` is the row found
// by findApiShop (or null). No DB access, no fetch, no side effects.
export async function verifyLazadaWebhook(request, env = {}, bodyText = '', body = {}, shop = null) {
  const appKey = cleanText(env?.LAZADA_APP_KEY) || DEFAULT_LAZADA_APP_KEY
  const authorization = normalizeAuthorization(
    request?.headers?.get ? (request.headers.get('authorization') || request.headers.get('Authorization')) : ''
  )

  if (!cleanText(bodyText)) {
    return fail('missing_body', 'Lazada webhook không có body.')
  }
  if (!authorization) {
    return fail('missing_authorization', 'Không có header Authorization trên webhook Lazada.')
  }
  if (!shop) {
    return fail('unknown_shop', 'Không xác định được shop Lazada cho webhook (không khớp seller/shop id).')
  }

  const sellerIds = extractLazadaSellerIds(body)
  if (!sellerIds.length) {
    return fail('missing_seller_id', 'Webhook Lazada không có seller_id/shop_id để ràng buộc shop.')
  }
  const knownIds = shopIdentitySet(shop)
  // A push containing both a valid seller id and a foreign seller id is
  // NOT safe to route to one shop. Reject the whole event (fail-closed).
  if (!sellerIds.every(id => knownIds.has(id))) {
    return fail(
      'shop_mismatch',
      'Một hoặc nhiều seller_id trong webhook không khớp shop đã xác định; từ chối để tránh dùng token shop khác.',
      { seller_ids: sellerIds }
    )
  }

  const timestamp = body?.timestamp ?? body?.data?.timestamp ?? ''
  if (timestamp === '' || timestamp === null || timestamp === undefined) {
    return fail('missing_timestamp', 'Webhook Lazada không có timestamp để chống replay.')
  }
  if (!isFreshLazadaPushTimestamp(timestamp)) {
    return fail('stale_timestamp', 'Timestamp webhook Lazada nằm ngoài cửa sổ chống replay 24h.')
  }

  // TEST_ONLY fixture contract. Only reachable when the operator explicitly
  // sets LAZADA_WEBHOOK_TEST_FIXTURE_KEY (local E2E). Never set in production.
  const fixtureKey = cleanText(env?.LAZADA_WEBHOOK_TEST_FIXTURE_KEY)
  if (fixtureKey) {
    const expectedFixture = await computeLazadaFixtureSignature({ fixtureKey, appKey, bodyText })
    if (constantTimeEqual(expectedFixture, authorization)) {
      return {
        verified: true,
        reason: 'fixture_verified',
        contract: LAZADA_WEBHOOK_CONTRACT.fixture,
        message: 'TEST_ONLY fixture signature accepted (local E2E). NOT a Lazada production signature.',
        shop: cleanText(shop.shop_name || shop.user_name || shop.api_shop_id),
        order_id: cleanText(body?.data?.trade_order_id || body?.data?.order_id || body?.trade_order_id || body?.order_id || '')
      }
    }
  }

  // Production contract: gated until the Owner confirms the vendor contract
  // against the live portal. Without the flag, fail closed with the same
  // reason the handler used before this module existed.
  if (cleanText(env?.LAZADA_WEBHOOK_VENDOR_CONTRACT_CONFIRMED) !== '1') {
    return fail(
      'lazada_vendor_contract_unconfirmed',
      'Lazada chưa xác nhận contract chữ ký push với portal chính thức (HOLD_VENDOR_CONTRACT); webhook được cách ly.',
      { contract_status: LAZADA_WEBHOOK_CONTRACT.vendorContractStatus }
    )
  }
  const appSecret = cleanText(env?.LAZADA_APP_SECRET || env?.LAZADA_SECRET)
  if (!appSecret) {
    return fail('missing_app_secret', 'Không có LAZADA_APP_SECRET để kiểm chữ ký push Lazada.')
  }
  const expected = await computeLazadaPushSignature({ appKey, appSecret, bodyText })
  if (!constantTimeEqual(expected, authorization)) {
    return fail('signature_mismatch', 'Sai chữ ký push Lazada.')
  }
  return {
    verified: true,
    reason: 'verified',
    contract: LAZADA_WEBHOOK_CONTRACT.production,
    message: 'Đã xác thực chữ ký push Lazada.',
    shop: cleanText(shop.shop_name || shop.user_name || shop.api_shop_id),
    order_id: cleanText(body?.data?.trade_order_id || body?.data?.order_id || body?.trade_order_id || body?.order_id || '')
  }
}

export default verifyLazadaWebhook
