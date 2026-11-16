# TikTok Shop Partner API — Readiness

Workstream B — SHV-TIKTOK-API-BRIDGE-20261116. LOCAL_ONLY mock round.
Status: **NOT READY for production**. The adapter's `official_partner_api`
mode is an interface only: it throws `TIKTOK_PARTNER_API_NOT_ACTIVATED`
and `health()` reports `activated: false`. No production token was requested,
no live TikTok call was made, and no step in this document is authorized
until the Owner approves it. Anything marked **VERIFY AT ACTIVATION** must
be confirmed against TikTok Shop Partner Center at that time, because
TikTok changes versioning, scopes, and limits on a published schedule.

## 1. What exists today (verified in this round)

| Piece | State |
|---|---|
| Adapter `tiktok-order-source.js` | `mock_fixture` + `file_import` working LOCAL_ONLY; `official_partner_api` throws/not-activated |
| Mock HTTP API `scripts/tiktok-mock-api-server.mjs` | Real loopback server (default 127.0.0.1:18990), synthetic data only |
| Mock client `tiktok-mock-client.js` | Loopback-only fetch, timeout/retry/backoff, bounded |
| File bridge `tiktok-file-bridge.js` | CSV parse/map/dedupe/stale-guard, R04 revenue mapping |
| Resolver routing | TikTok routes to the adapter only when a `tiktok_source_mode` is explicitly configured; default stays Seller Center/manual |
| `shop-capability-core.js` | **Untouched**: still reports `order_api_available: 0` for TikTok. Mock must never flip this. |

Mock divergence from the real API (deliberate, documented): the mock
serves order search over **GET** for test simplicity; the real Partner API
uses **POST /order/202309/orders/search**. The future official client must
implement POST + HMAC signing + `x-tts-access-token`, not reuse the mock
client's GET calls.

## 2. Partner Center authorization (to do, Owner approval required)

1. Create the app in TikTok Shop Partner Center (**My Apps**) and record
   the **App Key** and **App Secret**. Store them in the approved secret
   store only — never in source, never in a fixture, never in chat.
2. Register the redirect URL for the app (Partner Center → App & Service →
   Redirect URL) before any authorization attempt.
3. Send the shop owner through the authorization URL
   (`https://auth.tiktok-shops.com/oauth/authorize?app_key=<APP_KEY>&state=<...>`)
   with a per-request `state` value that is verified on return (CSRF
   protection — the same class of failure the SHV Security P0 RED proved
   when OAuth state was missing).
4. Exchange the returned `code` once for an access token + refresh token.
   Tokens are per-shop: one authorization covers one shop only.
5. Confirm the authorized shop via `GET /authorization/202309/shops`
   and record the returned `shop_id` / `shop_cipher` against the OMS shop
   (see §7 identity mapping). Do not guess the cipher from a shop name.

**VERIFY AT ACTIVATION:** exact authorization URL host for the shop's
region (US/EU/SEA hosts differ), the token endpoint, and access-token
lifetime. Secondary sources report refresh tokens lasting ~365 days and
short-lived access tokens — confirm both in Partner Center before coding
the refresh schedule.

## 3. Required scopes (minimum for OMS order sync)

Request read scopes only for the first activation. Write scopes (ship,
cancel, fulfilment) are a separate Owner decision.

- Order read: order list/search + order detail (needed for
  `listOrders` / `getOrder` / `listOrderUpdates`).
- Return/refund read: return + refund search (needed for the
  return/refund order type the adapter already maps).
- Finance read (later, separate round): statements/transactions for
  settlement reconciliation — do not bundle it into the first activation.
- Webhook event subscription for order-status changes (see §5).

**VERIFY AT ACTIVATION:** the exact scope strings in Partner Center for
the shop's region; scope names are versioned and region-dependent. If a
scope is missing, the adapter must fail closed with a named error
(`TIKTOK_PARTNER_SCOPE_MISSING`), never silently import partial orders.

## 4. Official Order API endpoints (v202309)

Base: the Partner API host for the shop's region
(**VERIFY AT ACTIVATION** — do not hardcode a host from a blog post).

| Operation | Method + path | Adapter method |
|---|---|---|
| Search orders (cursor pagination, `update_time` window) | `POST /order/202309/orders/search` | `listOrders(cursor)` / `listOrderUpdates(watermark)` |
| Get order detail | `GET /order/202309/orders/detail/query` (or POST per current docs) | `getOrder(orderId)` |
| Get order status | via order search/detail `status` field | `getOrderStatus(orderId)` |
| Webhook events (order status change, return, refund) | Partner Center webhook subscription | `subscribeEvents` / `ingestEvents` |

Request signing: HMAC-SHA256 over path + sorted query params + body,
keyed by App Secret; `x-tts-access-token` header carries the seller
access token; `shop_cipher` identifies the shop per request.
**VERIFY AT ACTIVATION:** the current signing canonicalization and
whether detail/query is GET or POST in the live 202309 spec.

Order status values the adapter already maps:
`UNPAID`, `AWAITING_SHIPMENT`, `AWAITING_COLLECTION`, `IN_TRANSIT`,
`DELIVERED`, `COMPLETED`, `CANCELLED`, plus return/refund via
`return_status` / `refund_status`. Newer platform states must be added
explicitly — an unknown status maps to `PENDING` /
`LOGISTICS_PENDING_ARRANGE` and must be logged, never silently dropped.
TikTok added `is_on_hold_order` in v202309 and auto-activates On-Hold
handling for apps that have not opted in: the official client must read
that field and hold such orders out of the shippable bucket until the
Owner decides the On-Hold policy.

## 5. Token management

- Access tokens are short-lived: refresh proactively before expiry,
  rotate the refresh token when the API returns a new one, and store
  tokens encrypted, per shop, with the shop cipher alongside.
- A lapsed token during order processing blocks fulfilment: the adapter
  must surface `TIKTOK_PARTNER_TOKEN_EXPIRED` to diagnostics and keep
  the last good watermark so the next successful sync resumes from it
  (no full re-pull, no watermark rewind).
- Never log tokens, ciphers, app secrets, or authorization codes.
  Redact them in every request/response record (the E2E evidence in this
  round contains only synthetic values for exactly this reason).
- Token storage, rotation, and per-shop scoping are Owner decisions;
  the bridge round deliberately implements none of them.

## 6. Webhook validation

- TikTok signs order webhooks; the receiver must verify the signature
  with the App Secret **before** any processing, fail closed on
  missing/invalid signatures, and quarantine unverified events —
  the same fail-closed rule already applied to the Lazada push path
  (quarantine, never silent accept). **VERIFY AT ACTIVATION:** the exact
  signature header name, algorithm, and timestamp tolerance.
- Webhook handling is event notification only: on a verified event the
  worker re-fetches the order via the Order API (source of truth) and
  applies the same idempotency + identity guard as the import path.
  Never trust webhook payload fields as the order record.
- Duplicate delivery is expected: dedupe by event id (the adapter
  already dedupes within an instance) and by order id + `update_time`
  at import; a replay must never double-write (proven in the mock E2E,
  criterion 8).

## 7. API limits

**VERIFY AT ACTIVATION:** per-app/per-shop rate limits, the order-search
`update_time` window (secondary sources report 7 days), page-size caps,
and the retry/backoff policy TikTok requires. Until verified, the
official client must keep the mock client's posture: bounded retries
only on 429/5xx/timeout, exponential backoff with jitter, a hard cap on
attempts, and a circuit-breaker that stops the sync and reports
`TIKTOK_PARTNER_RATE_LIMITED` instead of hammering the API. D1 read
budget for the OMS side follows the existing quota guard; raising sync
frequency needs the same budget check as the Lazada cron work.

## 8. Shop identity mapping

| OMS shop (example) | TikTok shop identity | Rule |
|---|---|---|
| `0909128999` (current manual shop) | `shop_id` + `shop_cipher` from `/authorization/202309/shops` | Map once at activation; store the cipher, never derive it from the shop name |
| Any new shop | Same | A shop without a recorded cipher is not API-eligible; the resolver keeps returning the manual path |

The import identity guard (`ORDER_ID_OWNER_CONFLICT`, 409) applies
unchanged: an `order_id` arriving with a different platform+shop than
the D1 row is rejected before any financial write. The mock E2E proves
this for the mock shop and proves shop scope is preserved
(criterion 10).

## 9. Reconciliation

- Daily: compare the adapter's `listOrderUpdates` watermark stream
  against `orders_v2` for the shop — every order the API reports
  updated must exist in D1 with the same status and `source_updated_at`;
  every D1 TikTok order newer than the watermark is a candidate for
  manual review, not an auto-overwrite.
- Revenue parity: `revenue == raw_revenue == total_price` (R04 rule)
  is checked per order; a mismatch is a reconciliation error, not a
  rounding tolerance.
- Finance reconciliation (settlement/fees) is out of scope for the
  first activation; the existing Seller Center finance backfill stays
  the source for settlement until a finance-scope round lands.
- The mock E2E's D1 read/write counts and per-case evidence are the
  template for the official activation report: same 15 criteria, real
  Partner API sandbox instead of the mock server.

## 10. Rollback

1. Flip the shop's `tiktok_source_mode` back to unset (or
   `file_import`): the resolver immediately returns the manual path;
   no code deploy is needed for the routing change.
2. Stop the sync job; the adapter's watermark is preserved so a later
   re-activation resumes instead of re-pulling.
3. Orders already imported keep their `tiktok_source_mode` and
   `source_detail` provenance; nothing is deleted or rewritten.
4. If a bad official sync wrote wrong statuses, restore from the last
   good D1 snapshot and re-run reconciliation (§9) — never hand-edit
   `orders_v2` rows to `VERIFIED`.
5. The mock server and mock client are test-only artifacts; they are
   never deployed and never pointed at a production D1.

## 11. External repository evaluation (B5 — evaluate, do NOT import)

### 11.1 tiktok/ttspc-server-sample

- **What it is:** TikTok's official sample Express/TypeScript
  middleware + React frontend for the Shop API, with a TypeScript SDK,
  file-based session/token storage, and self-signed-certificate setup.
  Requires a real Partner Center app + development shop.
- **License:** MIT (repo LICENSE, fetched 2026-11-16).
- **Maintenance:** effectively unmaintained as a sample — created
  2026-01-04, **2 commits, 0 stars, 0 releases** at fetch time.
  No release cadence to track; treat as a frozen architecture
  reference, not a dependency.
- **API contract:** demonstrates the authorization redirect
  (`/tts/authorize`), token storage, and SDK call shape. Useful to
  compare against §2–§4 when the official client is written.
- **Security — read carefully:** an **npm package named
  `ttspc-server-sample` (v99.9.0) is flagged MAL-2026-5707** (malicious
  `postinstall: node index.js` that executes on install). That npm
  package is **not** the GitHub repo and must **never** be installed.
  Only the GitHub repo was evaluated, by reading its pages; nothing
  was cloned or installed.
- **Reusable:** the authorization-redirect flow and the SDK's request
  shape as a reference. **Not reusable as-is:** file-based token
  storage, self-signed certificates, Express session handling, and the
  React frontend do not fit the ShopHuyVan Worker architecture.
- **Verdict:** reference only. Do not add as a dependency.

### 11.2 isaackogan/TikTok-Shop-Api-SDKs

- **What it is:** unofficial, community-generated typed SDKs
  (Python, Rust, and others) plus the OpenAPI 3.1 spec
  (`.openapi/tiktok-shop.openapi.yaml`) they are generated from,
  built from the Partner Center documentation.
- **License:** MIT (repo + PyPI `tiktok-shop-api`).
- **Maintenance:** actively generated from the spec via GitHub
  Actions; the spec is the durable artifact, the generated clients
  follow it.
- **API contract:** the OpenAPI spec is the most useful piece — it
  enumerates the 202309 order/finance/product operations with
  parameters and shapes, and can be diffed against §4 when the
  official client is written.
- **Security / risk:** unofficial, **not affiliated with or endorsed
  by TikTok**. The author states request signing "follows TikTok's
  documentation and **has not been verified against the live API**".
  Generated code is only as correct as the spec snapshot; a stale
  spec silently drifts from the live API.
- **Reusable:** the OpenAPI spec as a **reference document** for
  endpoint/field names; small, reviewed excerpts (e.g. the status
  enum) may inform the adapter. **Not reusable as-is:** do not vendor
  a generated SDK into the Worker, do not depend on its signing code
  without a live verification round.
- **Verdict:** spec reference only. No code imported in this round.

### 11.3 Decision

Prefer a small, hand-written official client inside the existing
adapter (same `MarketplaceOrderSource` contract, POST + HMAC signing +
`x-tts-access-token`, per §4–§5) over adopting either repository.
Both repos stay references; neither is cloned, installed, or vendored
into core. The ShopHuyVan architecture (Worker + D1 + import-orders-v2
identity guard + OMS source vocabulary) is not replaced.

## 12. Activation checklist (Owner)

- [ ] Partner Center app created; App Key/Secret in the secret store
- [ ] Redirect URL registered; authorization flow tested on a
      development shop first
- [ ] Scopes confirmed (§3) for the shop's region
- [ ] `shop_id` / `shop_cipher` recorded per shop (§7)
- [ ] Rate limits + search window confirmed (§6/§7)
- [ ] Webhook signature contract confirmed + receiver fail-closed (§6)
- [ ] On-Hold policy decided (§4)
- [ ] Token refresh + rotation implemented and tested (§5)
- [ ] Rollback drill done (§10) before the first production sync
- [ ] `official_partner_api` activation approved in writing; the
      adapter's not-activated guard is removed only in that round,
      never in the mock round

## 13. Open items for GPT-6 / Owner

- Exact rate limits, search window, and signing canonicalization
  (§4, §7) — unverified vendor docs; Owner must confirm in Partner
  Center at activation.
- Webhook signature header/algorithm (§6) — same.
- Token lifetimes (§2, §5) — secondary sources only.
- Whether the first activation covers one shop or all TikTok shops,
  and whether finance scopes ride along or wait (§3).
- Production issuance of any token/secret — explicitly out of scope
  for the mock round; no token was requested.
