# ShopHuyVan Changelog

## 2026-08-09 - Annual Finance desktop overflow contained

- Fixed the operator UI width leak without changing Finance Core or annual data: desktop chart grids now use zero-minimum fractional tracks and chart canvases cannot exceed their cards. The wide annual detail table keeps its intended internal horizontal scroll.
- Claude reviewed the actual production screenshot and source bundle through visible account `account_1` / CDP `9501` and returned `PASS TO IMPLEMENT`. Evidence is under `E:\shophuyvan-runtime\claude-review\20260809-profit-dashboard-overflow\`; the exact runtime was closed afterward.
- Deployed static Worker version `6ee7e314-b1e0-4b92-8262-245ac43afa0f`. Production asset readback confirmed the new cache keys and CSS rules. Focused TDD, UI guard, root tests, syntax, encoding, size and ECC hooks passed.
- Authenticated mobile/tablet/desktop visual verification is still open because the controllable browser redirects to login and the user's signed-in Chrome connector has no native host. No marketplace endpoint, permission, token, fallback or live-write changed.

## 2026-08-09 - Annual Finance duplicate income rows fixed

- Fixed the Finance Core read-model so one normalized shop/month scope contributes only one annual income row. The official Shopee monthly PDF is canonical over the secondary XLSX; all source files remain stored in D1/R2.
- Production proof found 45 raw 2026 income rows but only 42 unique shop/month scopes. The three July XLSX duplicates had inflated Shopee July revenue by 84,536,977 VND. The live annual screen now renders 42 rows, exactly six July shops, and no repeated Shopee shop.
- Deployed `huyvan-worker-api` version `46c42ac0-927a-46fc-8ec3-a140ac7d8b59`. Focused annual tests, the full Worker suite, UI guard, deploy dry-run, D1 readback and authenticated browser readback passed. Tablet/mobile had no document-level overflow; the existing desktop chart-width overflow remains a separate UI follow-up.
- Claude review was blocked because every account currently marked usable by ImageFlow redirected to login/logout after live restore. All exact runtimes were closed and no fallback provider was substituted.

## 2026-08-07 - Annual Finance totals restored

- Added a Shopee income-workbook parser for direct XLSX and Seller Center ZIP bundles. Report upload now validates normalized income fields and refuses to save a new empty Finance row.
- Re-imported and read back the three July Shopee income reports that had files in R2 but null finance columns. Annual production source totals now cover 37 loaded reports with zero missing revenue, payout, fee, or refund values.
- Changed the yearly Finance reducer to show the observed subtotal with explicit loaded-report coverage while keeping net profit fail-closed. Monthly charts retain missing values as gaps instead of displaying them as zero.
- Deployed final API Worker `0f5ff2a2-0f66-4758-b1d5-08a47355d98c` and final static Worker `6b666c7a-e799-46e6-9f7a-714a74b10055`. Canonical static assets have propagated; authenticated three-breakpoint browser verification remains open because the Chrome control connector failed to initialize in this task.

## 2026-08-06 - Review and append-only log D1 cutover

- Routed Review Core to `huyvan-reviews-db` and routed `marketplace_webhook_events`, `api_integration_logs`, and `webhook_delivery_logs` to `huyvan-logs-db`, with strict production bindings and no fallback to main D1.
- Exported every legacy table to R2 and verified downloaded SHA-256 before deletion. Natural cron/probe writes and production reads proved the new databases before and again after the old tables were dropped.
- Worker `4225d2c8-e216-4980-ad99-2ce4d29ad447` is live. Main D1 is now `206,524,416` bytes, down `58,712,064` bytes from the start of this checkpoint. Product catalog and Review public APIs still pass.
- Kept `jobs` and `marketplace_push_sync_queue` in main D1 because they are stateful and currently active. Future movement requires drain/reconciliation or dual-write; payload retention continues archive-first to R2.

## 2026-08-05 - Audit/Logs split and R2 payload compaction

- Routed all new `order_workflow_mutation_audit` writes and retention through dedicated `huyvan-logs-db` / `huyvan-logs`; the Worker refuses to fall back to main D1 when `LOG_DB` is missing. Production Worker version is `a0856d36-b77f-4770-a47b-cf35d037e59c`.
- Exported all 197,941 legacy audit rows to a 182,345,621-byte R2 SQL backup, downloaded it and verified SHA-256. Seeded 4,128 meaningful `applied/blocked` rows into LOG_DB in batches of at most 500. Natural post-deploy writes appeared only in LOG_DB; another write succeeded after the frozen main-D1 audit table was dropped. LOG_DB now has 4,134 audit rows through ID 365426.
- Archived and SHA-readback-verified all 11,452 eligible `order_analytics.source_json` payloads through 23 R2 objects before compacting their duplicate detail. Finance taxonomy/source/refund/actual-income markers and all normalized Order/Finance data remain in main D1; Order and Finance Core were not split.
- Main D1 physical size fell from 371,007,488 to 258,359,296 bytes after the legacy audit drop. `PRAGMA quick_check` returned `ok`, `/api/core/health` returned HTTP 200, and the full Worker test suite passed.

## 2026-08-05 - ADS D1 legacy copy removed and cron isolation deployed

- Re-verified two scheduled ADS cycles against dedicated D1 `huyvan-ads-core-db`, then exported all 13 legacy ADS tables from the main D1 to R2. All 13 downloaded readbacks matched SHA-256 before deletion; the SQL set totals `81,999,435` bytes.
- Dropped the 13 legacy ADS tables from main D1 one at a time after caller, schema, row-count and sample audits. Main D1 fell from `475,906,048` to `368,795,648` bytes during deletion; final post-cron size is `369,061,888` bytes. The dedicated ADS D1 remains intact at `93,290,496` bytes.
- Isolated Shopee token-refresh failures so they cannot prevent the independent `*/15` ADS cron. Worker `5b2c5db6-3a62-40d4-9a78-e08806fb039f` is live; the first post-deploy cron wrote only to ADS D1 at `14:31:05`, evaluated 200 campaigns, executed zero marketplace actions and returned zero errors. Main D1 still had zero ADS tables afterward.

## 2026-07-27 - Product Master deep-parity correction (deployed)

- Added a dark Product Master surface across the product list, edit drawer, price/stock panel, and Combo creation. The desktop editor is now wider, the desktop price/stock panel is wide enough for full SKU names, and tablet/mobile continue to use independent responsive CSS lanes.
- Replaced Product Master image-link fields with controlled JPEG/PNG/WebP upload from the operator computer. Uploads land only in the existing internal storage binding; preview/confirm still owns the Product/Warehouse write and no marketplace action is called.
- Made SKU editable with an `original_sku` guard and preview. Confirm updates active Product Master, parent-child, mapping alias, and current Combo references while preserving historical ledger/order evidence.
- Combo now exposes each component's price, cost, stock, and image in preview. Its list-card price is Core-derived from components when no manual Combo price exists.
- Production is live on API Worker `393b51f8-105a-4135-92fd-e2c75153841b` and final static Worker `c3d87c96-7ed7-49f6-afbd-d44b42012f35`. Real Chrome verification passed at `1366x900`, `820x1180`, and `390x844` with dark surfaces, no horizontal overflow, and no console errors. A PC-image selection, price/SKU preview, and detailed Combo preview were exercised then discarded; no test product, Combo, marketplace price, stock, or listing was written.

## 2026-07-27 - In-list SKU edit and price/stock actions

- Replaced the SKU-card redirects with ShipXanh-style in-page actions: **Sửa** opens a sectioned right-side product editor, while **Giá / Tồn** opens a centered SKU price/stock panel. The page remains on the product list and the feature has independent desktop, tablet, and mobile CSS lanes.
- Added Product/Warehouse preview then explicit confirmation for metadata, internal SKU sale price, warning threshold, visibility, and gated internal stock. The stock replacement path preserves main/sub stock separately and writes the internal adjustment ledger; it does not call a marketplace endpoint or browser fallback.
- Production uses API Worker `2ab12066-60c9-4bf5-bfb2-f1f23ca37cc1` and static Worker `a0cf6620-6389-4544-9327-e1172eb3fd23`. A real product preview returned `marketplace_action: none`; confirmation was not clicked. Desktop `1366x900`, tablet `820x1180`, and mobile `390x844` all passed with no horizontal overflow or console error.

## 2026-07-26 - ShipXanh-style Product List and Combo Create

- Replaced the legacy SKU table UI with a separate Product/Warehouse read-model and a light card-grid surface matching the ShipXanh interaction model: status tabs, search, filter, select-many, creation menu, labels, per-card actions, and pagination. Desktop, tablet, and mobile use separate CSS lanes.
- Added explicit Combo creation with preview then confirmation. It validates component SKU identity in Product Master, refuses self-referencing and nested Combo input, stores `combo_items` internally, and leaves live marketplace price, stock, listing, mapping, and browser actions untouched.
- Removed the page-only legacy SKU renderer/bulk/modal/inline scripts and its deprecated SKU CSS cascade after caller audit. `sku-core.js` and `sku-form.js` remain only for the existing product-detail editor.
- Claude reviewed the supplied ShipXanh/current screenshots and actual source bundle through the visible ImageFlow Claude lane before implementation. API Worker `6e4a3967-c49e-49b8-84c8-6ec774d90f76` and final static Worker `93758876-5e2b-40db-b9bd-d739cddd78e5` are deployed. Production `GET /api/products/list` returned 193 cards; the Combo preview confirmed only the internal warehouse action. Browser checks passed at `1366x900`, `820x1180`, and `390x844` with no horizontal overflow or console error; no test Combo was confirmed or written.

## 2026-07-26 - Manual Product Create Core

- Added the internal-only Product/Warehouse creation flow with explicit preview and confirmation. It validates every SKU, rejects duplicate/existing SKU input, preserves optional numeric fields as `null`, and writes the complete parent/SKU set in one D1 batch to avoid partial creation.
- Added `product-create.html` with ShipXanh-derived functionality: product labels, image gallery, package weight/dimensions, up to two variant groups, individual image/SKU/sale price/cost/main stock/sub stock/low-stock threshold, bulk-fill, a sticky confirmation action, and distinct desktop/tablet/mobile CSS lanes.
- The existing product detail URL remains for edit compatibility; its empty create entry redirects to the dedicated new page. No marketplace endpoint, browser fallback, product mapping, price push, stock push, or listing publication is invoked.
- Deployed API Worker `b63d6952-53e5-4879-8b84-f031e0231bf0` and final static Worker `b6649512-c87d-4e9b-b27f-18a02792793a`. Production preview passed with one sample SKU and `marketplace_action=none`; confirm was deliberately not pressed, so D1 was not changed for testing. Desktop `1366x900`, tablet `820x1180`, and mobile `390x844` passed with no page overflow or console error. The live mobile check found and corrected one sticky-action overlay before the final static deployment.

## 2026-07-26 - Inventory parity correction from ShipXanh live audit

- Corrected the low-stock read path so the operator UI fetches fresh data and uses paged Product/Warehouse Core rows. Production now reports `94` low-stock SKUs, displays `25` per page, and supports product/SKU search; desktop/tablet use an operational table while mobile uses separate cards.
- Corrected history to read the existing `inventory_movements` order ledger alongside the append-only manual ledger. Production shows `50` real order movements with order code and Vietnamese business reasons. Unknown post-movement stock remains visibly missing rather than being fabricated as zero.
- Fixed the product sidebar so only the current inventory view is active. Deployed Worker `b3654f0f-f1fa-44b6-9a10-420d58dbdce8` and static Worker `3eba68d3-b334-4a94-a6bc-c112b99785ed`; verified desktop `1366x900`, tablet `820x1180`, and mobile `390x844` without horizontal overflow. No stock or marketplace write was performed.

## 2026-07-26 - Inventory control foundation

- Added Warehouse Core preview/confirm flow for internal bulk stock adjustment, append-only adjustment history, low-stock list, and canonical `min_stock` updates.
- Added the inventory-control operator page with distinct desktop, tablet, and mobile layouts; no marketplace stock write is included.
- Deployed API Worker `8f9fc575-0591-4aa3-8fad-43c971ca79c8` and static Worker `699c8c21-52e5-489f-943b-26d717752fad`. Production readback passed for low-stock, history, and bulk preview; visual verification passed at `1366x900`, `820x1180`, and `390x844` with no horizontal overflow. The confirm action remains Core-gated and was not used to mutate stock during verification.

## 2026-07-26 - Product Update corrected to listing-level content editing

- Corrected the Product Update workspace so one row represents one marketplace
  listing, not a SKU variation. The screen now offers only image, product
  title, optional variation count, description scope, and the labelled
  content-editor action. SKU code/name, price, stock, timestamps, row
  selection, preview, and batch-save controls were removed from this route.
- Listing grouping has one stable key order: `platform_item_id`, `item_id`,
  then `product_id`; rows without a stable key are never merged. The existing
  Bulk Price route and the separate admin-variation screen retain their own
  price/stock and variation capabilities.
- Increased the Shop Management workspace to use available desktop width up
  to 1600px and added the narrow-screen card/listing treatment. The Product
  Content Editor drawer remains title/image/description-only and becomes
  full-screen on mobile. A tablet action-clipping regression was found during
  live verification and fixed before release by excluding this listing table
  from the generic workflow minimum width.
- Static Worker `c8893d1c-cf41-44c7-aac9-a408784e3dff` is live. The logged-in
  production check passed at `1366x900`, `820x1180`, and `390x844`: no page
  overflow, visible actions, correct mobile cards/drawer, no Product Update
  SKU controls, and no browser console error. The real content drawer opened
  and closed without saving or sending a marketplace write.

## 2026-07-26 - Product Content Editor internal-draft drawer

- Added an independent right-side editor to Product Update. Each synchronized
  listing can now open an image gallery, product-title field, and description
  editor; price/stock/variation drafting remains its existing separate flow.
- Product/Warehouse Core reads the synchronized Product Knowledge record first
  and variation data only as fallback. Operator changes are internal R2 drafts
  under `product-content-drafts/v1/`, never an automatic marketplace write.
  Images only upload after `Lưu nháp nội bộ`; JPEG/PNG/WEBP are limited to
  5 MB each and nine images per product.
- Deployed API Worker `8c6dcbc9-e057-4d84-b3e0-c05b95d37686` and static
  Worker `c47d181f-03f2-41a2-aa11-55ddcc447f16`. Source and regression
  checks passed; production page/assets and the read-only Product Core route
  returned HTTP 200. Visual Profile 4 verification is recorded as pending
  because the browser-control connection was unavailable.

## 2026-07-26 - Full safe D1 history retention

- Per user approval, completed the full retention pass for every eligible
  historical raw/log lane. Each archive object was written to the separate
  `huyvan-logs` R2 bucket, downloaded and byte-compared before its D1 source
  mutation, then recorded and read back from `huyvan-logs-db`.
- Deleted `3,528` historical `marketplace_webhook_events` and `2,500`
  terminal `marketplace_push_sync_queue` records after archive verification.
  Compacted, rather than deleted, raw payloads on `7,352`
  `marketplace_ads_campaign_snapshots` rows and payload/log fields on `2,921`
  terminal `jobs` rows, preserving their normalized operational history.
- Retention metadata now records 38 R2 objects, 16,301 source rows, and
  `44,652,081` archived bytes. The main D1 size moved from `499,998,720` to
  `478,429,184` bytes. Final production readback returned zero remaining
  eligible webhook rows, terminal push rows, ADS raw payloads, and terminal
  job payload/logs. No active shops, Core orders, accounts, warehouse records,
  or sync configuration were changed.

## 2026-07-26 - Shop sync columns and configuration surface

- Replaced the ambiguous single `Đồng bộ` cell in Shop Management with
  separate API, order-sync, inventory-sync, and configuration columns. API
  shops now show inherited five-minute order sync honestly, while inventory is
  clearly `Chưa bật` until an operator explicitly enables it. Manual/reference
  shops display `Không áp dụng` and never expose a fake toggle.
- Added the protected `POST /api/shops/sync-settings` route and one
  confirmation-first configuration drawer. It uses Shop Capability Core,
  requires the matching `orders.sync` or `products.write` permission, and the
  scheduler reads the same Shop Core contract. No marketplace write was made.
- Initial schema creation was rejected by D1 at its capacity limit and caused
  Shop Core to fail. The replacement stores the small settings document in the
  existing `app_config` Core store and no longer creates a table on the read
  path. Worker `8187a0d8-b83f-4282-8b16-1c19b8e9cb86` and static
  `aeb465b3-82be-4211-abfa-5b338774bfaa` are live; all six shops and both sync
  states read back successfully.
- The screen was checked in the logged-in Profile 4 session at desktop,
  tablet, and mobile sizes. The drawer was opened and cancelled without a
  write; no UI console or failed-network error appeared. The capacity
  checkpoint above subsequently reclaimed storage; an actual save still awaits
  a deliberately chosen operator schedule.

## 2026-07-18 - OMS desktop table-cell regression hotfix

- Repaired the OMS layout regression where desktop rows became abnormally tall
  and body content no longer aligned beneath the seven table headers. The
  cause was `display: grid` on outer `<td>` elements; that display type is now
  limited to named inner stack divs, while desktop/tablet cells are explicitly
  preserved as `table-cell`.
- Renamed the outer time-cell hook to `oms-time-table-cell`, added
  `oms-shipping-stack`, `oms-finance-stack`, and `oms-action-stack`, and kept
  the existing mobile-card switch isolated at `<=767px`. Order/Core data,
  financial values, status mapping, inventory, and marketplace actions were
  not changed.
- Extended `scripts/test-oms-order-list-layout.mjs` to prevent grid display
  from returning to outer table cells. Focused contract, JS syntax, UI guard,
  and computed-style regression checks pass. Static FE deployment is
  `46a6c6c9-718f-4baf-8a9f-aaede5595aa5`; live static assets return `200`.
- Claude reviewed the live screenshot and real code through the visible
  runtime. The authenticated production browser check remains pending because
  both available browser sessions redirect to internal login; no login state
  was changed.

## 2026-07-18 - OMS compact workspace and order-detail drawer

- Reduced OMS-only nested workspace padding from two 24px layers to a single
  16px desktop/12px mobile inset. This leaves the shared application shell
  unchanged while increasing usable order-list width.
- Consolidated the list to seven operator columns. Platform is now shown with
  the order, and revenue/profit/cost/fee are one financial summary rather than
  separate narrow columns.
- Added a keyboard-accessible detail drawer that reads the current OMS
  `window.__omsOrdersById` entry. It preserves existing logistics, label,
  packing-video, customer-chat, and fee-detail controls without adding an API
  call or duplicating Order/Finance Core logic.
- Added `scripts/test-oms-order-list-layout.mjs`; syntax, focused contract,
  and UI design-system tests pass. Static FE Cloudflare deployment version is
  `b4799751-3ea6-48e8-9d7b-199eb077bbd2`; protected click-flow verification
  remains pending an authenticated internal-admin browser session.

## 2026-07-18 - Order Core persists normalized valid-order type

- Fixed the Core write-suppression defect where a stored blank
  `orders_v2.order_type` was treated as `normal` for comparison, then skipped
  instead of being persisted. This caused the valid-order KPI and Finance
  Analytics to disagree for TikTok `PENDING` orders.
- The repair is status-aware: cancellation and return signals derive
  `cancel`/`return` before the normal fallback. It does not change dashboard
  calculations, marketplace status, inventory, revenue, or Finance formulas.
- Added `scripts/test-order-workflow-type-normalization.mjs` to the Worker test
  suite. Focused regression and the full `npm test` suite pass. Main Worker
  `e98a00a9-75de-4d33-9461-f74467aaec61` is deployed; the two affected TikTok
  orders were repaired through the Core route and the `2026-07-18` Finance
  Analytics rebuild now returns `20` valid orders consistently in both
  Dashboard and Profit-by-day read-models.

## 2026-07-18 - Annual Finance ADS and operation-cost correction

- Finance Core now marks annual ADS by coverage: a complete daily campaign
  snapshot uses actual spend, including real zero; missing or partial coverage
  uses the approved `10% x reconciled revenue` fallback and sends
  `adsSource`/`adsCoverage` to the UI. The annual table and mobile cards show
  `Thực tế` or `Ước 10%`; the browser does not calculate the value.
- Corrected Cost Setting allocation: fixed salary/rent/utilities are divided by
  all six configured shops every calendar month, not only shops with orders;
  a full 31-day month counts as one month, not `31/30`. Packaging remains
  `1,000 VND` per normal order. January production readback yields corrected
  operation cost `20,383,508 VND`.
- Updated remote `cost_settings.lazada_ads` from `15` to `10`; Shopee and
  TikTok were already `10`. No other D1 data was changed.
- Deployed Main Worker `ab290cd1-7be2-4067-a898-c5f2da11c570` and static
  Worker `f9a24e2c-1e7a-4693-b178-abcf417bae17`. Focused Finance/UI tests,
  full Worker suite, guards, deployment, D1 readback, and static asset
  readback passed. Protected API/browser interaction remains pending an
  active ShopHuyVan admin session; no login state was changed.

## 2026-07-17 - Annual Finance source correction deployed

- Corrected annual Profit Dashboard sources: operation cost now includes
  `custom_%` Cost Settings (salary, rent, utilities, packaging by order) and
  ADS is derived only from canonical campaign snapshots by shop/month.
- Missing ADS coverage remains missing and is labeled `Chưa đồng bộ ADS`; the
  old 10-15% Cost Setting fallback is not used for annual profitability.
- Deployed Main Worker `huyvan-worker-api` version
  `1e788bab-0e28-4296-aac7-599333606a7b` and static frontend version
  `bccdd6fb-090b-4609-a235-3c3a184aff1c`. Read-only production D1 verification
  confirmed the Cost Setting inputs and real February ADS snapshot coverage.

## 2026-07-17 - Annual tax default aligned with approved 1.5% policy

- Changed the Profit Dashboard annual filter default to `Thuế 1,5% doanh thu`.
  `monthly.js` sends the selected policy to Finance Core and continues to
  render the returned tax field; no browser-side finance formula was added.
- ADS remains the canonical `order_analytics.ads_cost_allocated` total. The
  independently shown operating cost remains only observed PiShip, packaging,
  operation, and labor amounts that are not already present in
  `order_fee_details` settlement data, so the report does not deduct either
  category twice.

## 2026-07-17 - Profit Dashboard annual Finance and shop picker repair

- Redeployed Main Worker `huyvan-worker-api` version
  `c1174913-6b98-4044-9805-48e978918867`, bringing the already-correct annual
  Finance Core expense projection into production. The source remains
  `annual-summary-core.js`: reconciled marketplace reports provide revenue,
  `order_analytics` provides COGS/allocated ADS, and `orders_v2` provides only
  independent operating cost.
- Updated Profit Dashboard annual UI: a fixed-width, bounded-scroll desktop
  table keeps the header aligned with values; `Giá vốn` now renders the
  Finance `row.cogs` field directly; mobile/tablet renders the same rows as
  cards instead of forcing a clipped wide table.
- Updated `ShopTreePicker.js` to portal the open selector to the document body
  with fixed positioning, retaining staged selection and the existing
  `filterPlatform/filterShop` contract. This removes clipping from the filter
  panel without adding a second shop-data source.
- Deployed static Worker `shophuyvan-analytics` version
  `c5db4639-f7f7-48e3-b613-80216c5114c8`. Live asset readback confirmed the
  new page markup, picker logic, annual row renderer, and CSS assets.
- Verification passed: `node scripts/test-profit-dashboard-annual-ui.mjs`,
  `node scripts/test-annual-finance-expense-core.mjs`, UI guard, JS syntax,
  scoped mojibake scan, diff check, Worker dry-run, Worker deploy, static
  deploy, and read-only production D1 expense readback.
- Authenticated desktop/tablet/mobile interaction remains pending because the
  available browser sessions redirect to the internal login page. No login,
  credentials, marketplace action, automation, D1 cleanup, or resource
  deletion was performed.

## 2026-07-09 - Public storefront PDP media dedupe

- Fixed Product/Warehouse Core public catalog media grouping in `apps/worker-api/src/core/products/public-site-catalog-core.js`.
- Public catalog now separates product gallery images from marketplace variation thumbnails. When the same customer-facing variant is merged from multiple shops, Core keeps one representative variant image instead of appending every shop thumbnail into the PDP gallery/description media.
- Added `description_images`/`detail_images` from the original Product Core gallery so the website PDP description uses real product detail images and does not fall back to near-duplicate watermark thumbnails from other shops.
- Added regression test `scripts/test-public-site-catalog-media.mjs`.
- Claude runtime review used `/api/open-provider-runtime`, account `account_1`, CDP `9501`, bundle `E:\shophuyvan-runtime\claude-briefs\pdp-image-dedupe-20260709\brief.txt`, and response `E:\shophuyvan-runtime\claude-briefs\pdp-image-dedupe-20260709\claude-response.txt`.
- Deployed Main Worker `huyvan-worker-api` version `e5f756ae-d1bf-4b68-a543-dda80270f90a`.
- Production readback for K148 returned `imageCount=10`, `descriptionCount=8`, `detailCount=8`, `variantCount=1`, `rating=4.9`, `reviews=1408`, `sold=11453`, and both duplicated watermark URLs were absent from gallery and description media.
- Production browser verification on `https://shophuyvan.vn/product?id=K148` passed mobile `390x844`, tablet `820x1180`, and desktop `1366x900`: `descImageCount=8`, `thumbCount=11` including video, no duplicated watermark image, and `horizontalOverflow=0`.
- Verification passed: `node --check`, `node scripts/test-public-site-catalog-media.mjs`, `node scripts/test-public-product-reviews.mjs`, `npm --prefix apps/worker-api test`, scoped `git diff --check`, Worker dry-run/deploy, production API readback, and production browser verification.
- No website Pages deploy, D1 write/delete/cleanup, marketplace live-write, Seller Center fallback, or Cloudflare resource deletion was performed.

## 2026-07-09 - Public storefront customer review/media read-model

- Added public-safe review projection `apps/worker-api/src/core/products/public-site-review-core.js` and route `GET /api/core/products/public-catalog/:id/reviews`.
- Public review output masks buyer names, filters hidden/private/spam statuses, strips phone/link patterns from review text, returns only safe image/video URLs, and does not expose raw marketplace payload, order IDs, or full buyer names.
- Added Review Core public lookup indexes in `apps/worker-api/src/core/reviews/core.js` for future table ensure runs.
- Updated website PDP review UI in `E:\WEB\website shop huy van\shophuyvan\apps\fe\src\lib\pdp-reviews-summary.js`, `src\ui-pdp.js`, and `product.html` to render customer review cards, marketplace source note, image/video thumbnails, mobile media rail, and lightbox.
- Deployed Main Worker `huyvan-worker-api` version `cade336b-df7e-4d0a-8650-888702b59649`; deployed Cloudflare Pages project `shophuyvan`, preview `https://c4b88802.shophuyvan1.pages.dev`, production `https://shophuyvan.vn`.
- Production API readback passed: K059 returned 1 public Shopee review with 2 images and 1 video; K148 returned no public detailed reviews and the PDP shows a waiting state instead of fake review content.
- Production browser verification passed on desktop/tablet/mobile for K059 review cards/media and mobile lightbox, with no horizontal overflow. K148 mobile empty-state verification also passed.
- Verification passed: `node --check`, `node scripts/test-public-product-reviews.mjs`, `npm --prefix apps/worker-api test`, Vite build, Cloudflare `whoami`, Worker deploy, Pages deploy, production API readback, and production browser checks.
- No marketplace live-write, Seller Center fallback, D1 cleanup/delete, or Cloudflare resource deletion was performed. Open item: schedule/extend Review Core sync coverage for products that have aggregate rating counts but no detailed public reviews yet.

## 2026-07-09 - Worker Product Knowledge query and Order sync guard follow-up

- Split Product Knowledge read/query logic into `apps/worker-api/src/core/products/product-knowledge-query-core.js`, keeping `product-core-workflow.js` under 30KB and restoring canonical/search/source/quality/attention filter pass-through from Product Core routes.
- Updated Product Core route imports and Product AI job context to read Product Knowledge through the new query Core owner.
- Fixed Order Core sync completeness priority so TikTok orders waiting for settlement report `pending_settlement` before generic missing-detail status, while cost-setting fallback and no-API Shopee Seller Center cases keep their existing statuses.
- Restored the exact project-state guard phrases in `docs/PROJECT-CURRENT-STATE.md` required by endpoint-first guard tests.
- Verification passed: `npm test --prefix apps/worker-api`, focused Product/Order/endpoint guard tests, scoped `git diff --check`, Cloudflare `wrangler whoami`, Worker dry-run, production deploy, `/api/core/health` readback, and read-only D1 audit query.
- Deployed Main Worker `huyvan-worker-api` version `40869097-c2db-46e6-aebb-6c4468357a11`. Product Core knowledge route correctly returned `401` without service token; no Product Core token was present locally for authenticated readback in this turn.
- D1 audit monitor after deploy still showed `skipped_no_change` flat at `216262` with `skipped_last_15m=0` at `2026-07-09 19:41 ICT`. No D1 DELETE/cleanup, marketplace live-write, Seller Center fallback, or Cloudflare resource deletion was performed.

## 2026-07-09 - Order workflow audit no-op growth fix

- Audited clean Main D1 growth with read-only D1 queries. `order_workflow_mutation_audit` had become the largest growth source, mostly from `skipped_no_change` status reconciliation rows.
- Changed Order/Status Core so no-change mutations no longer append an audit row by default. Callers can still opt in with `auditNoChange: true`; applied and blocked audit evidence is unchanged.
- Updated `scripts/test-order-workflow-guard.mjs` to lock both behaviors: default no-op does not write audit, explicit opt-in still writes `skipped_no_change`.
- Deployed Main Worker `huyvan-worker-api` version `af47497c-0a95-409f-88ac-f237e27fd608` with `env.DB` still bound to `huyvan-analytics-db-cleanrepack-20260705`.
- Production readback passed: `/api/core/health` and `/api/orders?limit=1` returned live data; D1 read-only query at `2026-07-09 19:03 ICT` showed `skipped_total=216262`, `skipped_last_5m=0`, and the first post-deploy audit rows were `applied` only.
- No D1 DELETE/cleanup, schema migration, marketplace endpoint, Seller Center fallback, UI change, Chat deploy, or Cloudflare resource deletion was performed. Old no-op rows remain for a separate confirmation-gated cleanup/compaction phase.

## 2026-07-09 - Public storefront marketplace metrics and compact catalog

- Sent a real code/screenshot bundle to Claude via ImageFlow Claude runtime (`/api/open-provider-runtime`, `account_1`, CDP `9501`) for storefront UI, sold/review metrics, and slow homepage analysis. Response artifact is under `E:\shophuyvan-runtime\claude-review\website-sold-review-ui-20260709-155605`.
- Added public catalog metric mapping from Product/Warehouse Core data: `marketplace_product_catalog_snapshots.sale_count/comment_count/rating_star` and `marketplace_product_reviews.rating_overall` now feed storefront `sold`, `sold_count`, `rating_avg`, `rating_count`, and `review_count`.
- Added compact public catalog mode for card lists (`compact=1`, `view=home|list|metrics`) and short public cache headers. Homepage/category/PDP related product calls now avoid pulling heavy description/detail payloads.
- Updated the public website to stop showing fake `5.0 (0)` ratings. Homepage/category cards and legacy cheap-product cards now hydrate from Core metrics; PDP K059 displays `4.6★ (642)` and `Đã bán 4.032`.
- Deployed Main Worker `huyvan-worker-api` version `4e380e0d-ac06-48fc-9388-5cdbc8575d3b`; deployed Cloudflare Pages project `shophuyvan`, final preview `https://a8bb281f.shophuyvan1.pages.dev`, production `https://shophuyvan.vn`.
- Production verification passed on desktop/tablet/mobile: home loaded `81` cards with no error state or horizontal overflow; compact catalog readback for `limit=96&compact=1&view=home` was about `305KB` and returned sample real metrics. PDP K059 had no `Mặc định` text and no error state.
- Endpoint status: checked official Shopee Product extra info/comment and Lazada seller review docs; used existing API-synced Product Catalog Snapshot and Review Core data; no Seller Center fallback and no marketplace live-write.

## 2026-07-09 - Public storefront full UI cleanup/redesign foundation

- Cleaned the active public website home/category/PDP UI foundation after Claude review. The website repo stays separate at `E:\WEB\website shop huy van\shophuyvan`, while Product/Warehouse Core remains the only product/price/stock/variant owner.
- Removed malformed nested style markup, dead legacy card CSS, the old final rail override, old cheap-product scroll controls, and the broken default category hero image from the active storefront UI.
- Standardized homepage and category product cards to the shared square card baseline from `apps/fe/src/lib/product-card.js`; category now uses a CSS hero fallback and applies an admin banner only when one exists.
- Fixed category label rendering so known slugs such as `thiet-bi-dien-nuoc` render as customer-facing category names instead of raw slug text.
- Reworked PDP bottom actions into a clearer hierarchy: chat icon, secondary add-cart, and primary Zalo order CTA. Variant modal state now uses `body.variant-modal-open`; the bottom bar hides while the modal is open. Removed dead floating-cart injection and leftover console logs from `ui-pdp.js`.
- Deployed Cloudflare Pages project `shophuyvan`, final preview `https://f01ba531.shophuyvan1.pages.dev`, production `https://shophuyvan.vn`.
- Production verification passed on desktop/tablet/mobile for home, category `thiet-bi-dien-nuoc`, PDP K059, and PDP K059 with variant modal open. Evidence is under `E:\shophuyvan-runtime\website-full-redesign-20260709-production-f01ba531-final`.
- No D1 schema/write/cleanup, marketplace endpoint, Seller Center fallback, checkout/order write, or Cloudflare resource deletion was performed. Marketplace sold-count/review sync remains a future Product/Core + API phase.

## 2026-07-09 - Public storefront shared card and variant cleanup Turn 2

- Added shared public storefront product-card renderer for home/category grouped products with variant badges, price ranges, image fallback, skeletons, empty states, and retry error states.
- Updated homepage and category to read Product/Warehouse Core public catalog through the shared public API helper; category search `boc may giat` now loads 8 grouped cards on desktop/tablet/mobile.
- Hardened Core public catalog default placeholder cleanup: K059 now has exactly 2 variants, and dirty placeholder variants are removed from grouped products when real variants exist. K263 no longer leaks the wrong 3.000d placeholder price.
- Fixed homepage blank image cards by making rail images load eagerly with no-referrer and a safe fallback image.
- Disabled the extra PDP floating cart button because it overlapped the mobile variant section; product page keeps the header cart and bottom action bar.
- Deployed Main Worker `huyvan-worker-api` version `90e6e6e0-14ee-4bc0-a799-c0e9c42eb39d`; deployed Cloudflare Pages project `shophuyvan`, final preview `https://ca91c6a6.shophuyvan1.pages.dev`, production `https://shophuyvan.vn`.
- Production verification passed on desktop/tablet/mobile for home, category, and PDP K059. Evidence is under `E:\shophuyvan-runtime\website-redesign-turn2-20260709-production-final`.
- No D1 schema/write/cleanup, marketplace endpoint, Seller Center fallback, checkout/order write, or Cloudflare resource deletion was performed.

## 2026-07-09 - Public storefront default variant cleanup and PDP root Turn 1

- Removed zero-price/zero-stock default placeholder variants such as `Mac dinh/default` from the Product/Warehouse Core public catalog when a grouped product has real variants. Production K059 now returns only `MAU TRANG K059` and `MAU XAM K059`, with `default_variant_hits=[]`.
- Removed the duplicate runtime-injected PDP CTA bar from `ui-pdp.js` and eliminated the stale `/checkout.html` buy branch from the active product detail flow. The PDP now has one bottom bar owner in `product.html`.
- Added `apps/fe/src/lib/zalo-order.js` as the product Zalo order owner and replaced the old inline Zalo order script in `product.html`.
- Split `ui-pdp.js` helpers into `pdp-pricing.js`, `pdp-media.js`, and `pdp-cart.js`; `ui-pdp.js` is now below 30KB. Existing unrelated large files `checkout.js` and `frontend.js` were not touched in this scope.
- Deployed Main Worker `huyvan-worker-api` version `742f6e38-956d-4c1a-869e-5d9e242726e1`; deployed Cloudflare Pages project `shophuyvan`, preview `https://b216ef78.shophuyvan1.pages.dev`, production `https://shophuyvan.vn`.
- Production verification passed on desktop/tablet/mobile: real PDP network uses Core public-catalog, K059 has 2 real variants, no placeholder default variant, exactly one bottom bar, no checkout route text, Zalo click opens `zalo.me`, and no horizontal overflow.
- Claude runtime review for the broader redesign used `/api/open-provider-runtime`, account `account_19`, CDP `9519`, bundle and screenshots under `E:\shophuyvan-runtime\claude-review\website-redesign-root-20260709`. Full visual redesign remains the next phase.

## 2026-07-09 - Public storefront product grouping

- Changed the public Product/Warehouse Core catalog from flat SKU rows to grouped customer-facing products with variants. Model codes such as `K142` are the first grouping key; platform listing id and normalized product name are fallback keys.
- Kept old SKU/detail links compatible: opening `CUATREN5KGMEO` now returns parent product `K142`, selects that variant, and keeps all 10 variants available.
- Updated the public website homepage/category cards to show grouped product links, variant badges, and `Từ` pricing from Core `price_range`. Product detail now shows inline variant choices and the existing variant modal reads the grouped Core payload.
- Deployed Main Worker `huyvan-worker-api` version `6acb9ac0-7256-4de2-a5c8-bfd1ea696343`; deployed Cloudflare Pages project `shophuyvan`, preview `https://6b3399d5.shophuyvan1.pages.dev`, production `https://shophuyvan.vn`.
- Production verification passed for API grouping and browser desktop/tablet/mobile. Category `boc may giat` shows one `K142` card with `10 phan loai`; detail `CUATREN5KGMEO` shows the grouped product and 10 variant options.
- No D1 schema/write/cleanup, marketplace endpoint, Seller Center fallback, checkout/order write, or Cloudflare resource deletion was performed. Full desktop/mobile visual redesign remains a separate root UI phase.

## 2026-07-09 - Public storefront legacy auth/API detach

- Removed public homepage login/register/member entry points, quick-register banner/modal, and product add-to-cart registration gate. Replaced the customer account action with Zalo `0933190000`.
- Public storefront initialization now clears stale customer auth/profile storage and uses guest/public pricing only. API requests default to Main Product/Warehouse Core without legacy authorization headers.
- Disabled the old flash-pricing network client in the public frontend; product/variant price display now uses normalized public price fields already returned by Product Core.
- Deployed Cloudflare Pages project `shophuyvan`; final preview `https://529922c8.shophuyvan1.pages.dev`, production `https://shophuyvan.vn`.
- Production browser verification passed on desktop/tablet/mobile. Injected legacy tokens were removed, add-to-cart worked without registration, Zalo redirected correctly, Core catalog list/detail returned `200`, console errors were zero, and `oldApiRequests=[]`.
- No D1 schema/write/cleanup, marketplace endpoint, Seller Center fallback, order write, or Cloudflare resource deletion was performed. Legacy Worker/pages remain isolated for a later caller audit.

## 2026-07-06 - Worktree cleanup and clean D1 monitoring checkpoint

- Classified the broad dirty worktree by completed production phase and committed five validated code groups: Chat `a8f14f3`, Product `ca9a902`, Order/Finance/Report `f80c71a`, Video/shared shell `639dd07`, and ADS/D1/R2 storage `a5097c5`.
- Split `apps/worker-api/src/core/orders/read-core.js` into an active label-state module so every changed JS/TS/Python Worker file is below `30KB`; Order/Label/TikTok regression tests remained green.
- Re-ran syntax and focused regression coverage across `123` changed/new JS files, Chat Core, Product AI, reports, ADS archive, D1 retention/capacity, R2/evidence, packing video retention, UI guard, and TikTok parser. Main Worker and ADS Archive Worker Wrangler dry-runs passed.
- Live D1 monitor readback at `2026-07-06 00:27 ICT`: clean production D1 is `209289216` bytes (`41.86%`), still below the requested `300 MB` target. Core/order production endpoints returned `200`; the auth-locked maintenance endpoint returned `401` without a token.
- No Cloudflare resource was deleted. Old production D1 and the abandoned partial repack target remain available for rollback/audit until explicit operator confirmation.

## 2026-07-05 - D1 / Cloudflare capacity plan checkpoint

- Phase 10D production switchover completed. Main Worker `huyvan-worker-api` now runs version `b001f924-a1fa-4a38-8c67-7bf41496f55d` with `env.DB` bound to clean D1 `huyvan-analytics-db-cleanrepack-20260705` UUID `43063e62-f7f6-441a-80f9-c9d154ce75c2`. Final delta matched source before deploy, production read endpoints returned `200`, maintenance without token stayed `401`, and the clean D1 received new `order_workflow_mutation_audit` rows after deploy, proving production writes now land on the clean DB. Latest clean D1 size is `208855040` bytes, below the requested `300MB`; old D1 `60d0148f-9133-44a8-ad2f-da4d750995f6` remains intact for rollback.
- Phase 9 ADS scheduled retention tuning deployed to Main Worker `huyvan-worker-api` version `323a91df-7086-4728-ad9c-c76a23e4b9aa`: hourly ADS raw older than 30 days now joins the daily/default D1 retention cron, and campaign raw default retention is reduced from 45 days to 30 days. This remains an archive-before-compact path through the ADS archive client; it does not call ADS live-write endpoints, change UI, or reduce retention to 14 days. Production readback passed: maintenance routes without token return `401`, ADS Archive Worker health is ok, ADS archive D1 still has only the two probe rows, and Main D1 read-only query has `0` campaign/hourly raw rows past 30 days. Latest Main D1 is `401813504` bytes (`80.36%`, `98186496` bytes remaining), still `warning`.
- Phase 10A under-300MB feasibility audit completed read-only. Latest Main D1 is `402354176` bytes (`80.47%`, `97645824` bytes remaining). To go below `300MB`, Main D1 must physically shrink by at least `102354176` bytes. Safe remaining candidates are much smaller: optional ADS 14-day campaign raw is `12399913` chars, Product AI old terminal payload is `4980225` chars, and webhook/jobs/audit old residuals are now small; `order_analytics` and `order_fee_details` are active read-model/Finance raw truth and are not safe casual cleanup targets. Next decision is either small safe compaction first, or a controlled D1 clone/export-import repack plan with explicit confirmation and rollback.
- Phase 10B/10C clean-repack staging completed without switching production. Clean D1 `huyvan-analytics-db-cleanrepack-20260705` UUID `43063e62-f7f6-441a-80f9-c9d154ce75c2` now measures `208662528` bytes versus source `389169152` bytes. At the final reconciliation checkpoint, critical business counts matched, including `orders_v2=12883`, `order_items=15171/15171` with zero missing/extra IDs, fees `3305/3305`, ADS action logs `7198/7198`, campaign snapshots `37342/37342`, hourly snapshots `659/659`, and active push queue `5456/5456`. Old technical audit/session rows and terminal AI/push history were intentionally omitted from clean Main D1 but remain in backup/archive. Production binding and Worker deploy are unchanged; the next phase is maintenance freeze, last delta, binding switch, production readback, and rollback hold.
- ADS archive Cloudflare lane completed through production probe: account `0af62f8ed73f84c95453102139345d6f`, R2 `huyvan-ads-archive`, D1 `huyvan-ads-index-db` UUID `052ceef1-9456-4359-8b30-eedb7d80dc8d`, Worker `shv-ads-archive-api`. Token now includes `Workers Scripts:Edit`; code deploy version is `5b4da13d-0088-4788-8814-d1c16710aded` and active version after HMAC signing value upload is `17cb778b-e098-4a31-acd0-53c1c02fe272`. Production health passed; unsigned request returned `401`; signed setup probe wrote and read back the same D1 index/R2 object, idempotent replay did not duplicate, and R2 SHA-256 matched D1. Main Worker external archive flag was kept disabled through this Phase 7 check, so no real ADS raw/history movement was run.
- Main Worker cross-account ADS archive integration deployed and enabled from isolated snapshot `E:\shophuyvan-runtime\deploy-staging\20260705-182007-ads-archive-main-worker-disabled`. Code version `bf901a5e-cfec-4f9f-a3c9-651230f8eb46`; active version after configuration and enable is `8dd0db15-f8e0-4e7d-9d09-95b8fdab1a28`. Canary through the real Main Worker client module wrote archive `ee3fbc8d-5cc9-4783-94ea-4079e8c7e2d6`; remote D1/R2 readback and SHA-256 matched. Live read-only query found no ADS rows currently past the 30/45/90-day thresholds, so enable moved zero business rows; archive D1 contains only the two setup/canary probes. Full Worker tests and final archive tests passed; latest Main D1 is `401072128` bytes (`80.21%`, `98927872` bytes remaining), still `warning`.
- Saved the agreed Hybrid D1/R2 capacity plan in `docs/PROJECT-CURRENT-STATE.md`: Main D1 keeps Core/read-model truth, Chat D1/R2 keeps Chat only, Logs/Raw payloads move to `LOG_DB`/`LOG_R2`, and media/order evidence goes to a separate Media/Evidence R2 lane.
- Recorded Claude review artifacts for the long-term resource split and multi-Cloudflare-account plan. Decision: do safe cleanup first, then fix retention safety, then split logs/raw payloads before considering more Cloudflare accounts.
- Phase 1 cleanup completed: backed up and deleted `8466` old `marketplace_push_dedupe` rows older than 30 days; final readback row count is `0`. Main D1 size dropped from `499998720` to `497770496` immediately after delete.
- Phase 2 safety fix deployed to Main Worker `huyvan-worker-api` version `8157452d-38ba-48cf-b8c7-0b1534e632e1`: D1 retention dry-run lanes no longer write R2, mutate D1, or create audit schema; maintenance capacity route remains auth-locked in production. Latest measured D1 after deploy is `498237440` bytes (`99.65%`), so Phase 3 log/raw cleanup is still required.
- Phase 3 cleanup completed: backed up and removed `18068` old terminal `marketplace_push_sync_queue` rows, backed up and removed `4997` old processed webhook rows, and backed up/compacted `4652` old ADS snapshot `raw_data` rows. Final measured D1 size is `430276608` bytes (`86.06%`, about `69.72 MB` remaining), down from blocked to warning. Next phase is durable `LOG_DB`/`LOG_R2` split so D1 does not fill again.
- Phase 4A/4B resource split completed: created APAC D1 `huyvan-logs-db` and R2 `huyvan-logs`, initialized archive metadata schema, and added Worker bindings `LOG_DB`/`LOG_R2`. Retention archives now route to the log resources with safe fallback to the original bindings.
- Deployed final Main Worker version `6d5dea6b-817c-4fa1-8b09-45e5e9e69737` from clean staging after D1/R2 retention regression tests and Wrangler dry-run passed. Archive routing now switches only as a complete DB/R2 pair and keeps cleanup compatibility for 185 legacy archive metadata rows on the primary DB. Production maintenance routes remain auth-locked. Latest canonical D1 measurement is `430960640` bytes (`86.19%`, `69.04 MB` remaining).
- Phase 4C remains open: packing video/order evidence needs a dedicated Media/Evidence lane, and any cross-account Cloudflare split must use a signed internal API with retry, idempotency, readback, and health monitoring rather than direct D1 sharing.
- Phase 4C1 completed: created R2 `huyvan-evidence`, added `EVIDENCE_R2`, kept `packing_videos` metadata in Main D1/Order Core, and routed new `evidence/packing_videos/*` objects to the dedicated bucket. Legacy `packing_videos/*` objects remain readable and retainable from `STORAGE`.
- Deployed final Main Worker version `f5dee3cf-950d-4180-a6f6-febfe77bfd61`. A remote probe returned `X-SHV-Storage-Binding=EVIDENCE_R2` with `Cache-Control=private, no-store`; the exact probe object was deleted and readback returned `404`. Production had zero `packing_videos` rows, so no existing evidence migration or deletion was needed.
- Phase 4C2 cross-account Media/Evidence account/R2 setup completed: created local profile `shophuyvan-media-evidence-video` for Cloudflare account `69240220d0abd0159d94b468e9f5f5d1` without exposing the token, verified `wrangler whoami`, and read back R2 bucket `huyvan-media-evidence` created at `2026-07-05T08:51:07.483Z`. Implementation is still pending: cross-account media upload must use signed internal API/HMAC, retry, idempotency, readback, and health monitoring; Main D1 still needs separate cleanup/archive/compact to shrink.
- Phase 5 ADS retention hardening deployed to Main Worker `huyvan-worker-api` version `333742f0-23b1-424b-b2f8-fb8c521ced0a`: ADS cleanup logic now lives in `d1-retention-ads-core.js`, campaign raw supports explicit `ads_retention_days`, and hourly ADS raw can be compacted only when `ads_hourly_snapshots` is explicitly requested. No production ADS compact mutation was run; read-only estimate shows campaign+hourly raw >30 days is about `20779955` bytes.
- Phase 5E production compact completed after exact backup to local runtime plus `huyvan-logs` R2 and LOG_DB metadata. Compacted campaign raw `6225` rows and hourly raw `659` rows, leaving `0` old raw rows in both targets. Main D1 measured `423313408` bytes (`84.66%`), down `9273344` bytes from the post-deploy measurement.
- Phase 5F production compact completed for `ads_action_logs` payload older than `2026-06-05`: exact backup `1378` rows to local runtime plus R2 key `archives/d1/ads_action_logs/2026-07-05/manual-compact-payload-before-30d-20260705-phase5f.json`, LOG_DB metadata readback inserted, then compacted in `14` batches without deleting log rows. Readback: old target `0` rows, `1378/1378` rows marked `payload_compacted`, payload in that id range now `457834` chars, total `ads_action_logs` still `7154`. Main D1 measurement stayed `423981056` bytes (`84.80%`), so the table payload is smaller but Cloudflare `database_size` did not shrink further immediately.
- Phase 6 read-only cross-table payload audit completed. D1 measured `424042496` bytes (`84.81%`). Biggest cleanup candidates are `order_workflow_mutation_audit` no-change logs (`106698` rows / `27272279` chars before `2026-07-05`), terminal `jobs` logs (`12432` rows / `19407359` chars before `2026-07-01`), and processed webhook payloads (`6776` rows / `11898376` chars before `2026-06-28`). No Phase 6 mutation was run; cleanup plan is waiting for confirmation.
- Phase 6A production compact completed for `order_workflow_mutation_audit.metadata_json` no-change rows before `2026-07-05`: exact backup `106698` rows to local runtime plus remote R2 key `archives/d1/order_workflow_mutation_audit/2026-07-05/manual-compact-metadata-skipped-no-change-before-20260705-phase6a.jsonl.gz`, remote hash verified, LOG_DB metadata readback inserted as `id=4`, then compacted exact backed-up rows in max-500-row statements. Readback: target rows remain `106698`, `metadata_json` dropped from `25285698` chars to `1707168` chars, marker `{"archive_id":4}` is valid JSON. Main D1 measurement after compact is `428728320` bytes (`85.75%`), so logical payload is smaller but Cloudflare `database_size` still has not physically shrunk.
- Phase 6B production compact completed for terminal `jobs.payload/log_text` before `2026-07-01`: exact backup `10849` rows to local runtime plus remote R2 key `archives/d1/jobs/2026-07-05/manual-compact-history-payload-log-before-20260701-phase6b.jsonl.gz`, remote hash verified, LOG_DB metadata readback inserted as `id=5`, then compacted exact backed-up rows. Readback: remaining target `0` rows, compacted rows `10849`, payload/log chars dropped from `19043523` to `683487`, marker `{"archive_id":5,"payload_compacted":true}` is valid JSON. Main D1 measurement after compact is `415993856` bytes (`83.20%`), about `12.73 MB` lower than after Phase 6A.
- Phase 6C production cleanup completed for processed `marketplace_webhook_events` `ok/signature_watch` before `2026-06-28`: exact backup `6768` rows to local runtime plus remote R2 key `archives/d1/marketplace_webhook_events/2026-07-05/manual-delete-ok-signature-watch-before-20260628-phase6c.jsonl.gz`, remote hash verified, LOG_DB metadata readback inserted as `id=6`, then deleted exact backed-up rows in max-500-id statements. Readback: remaining target `0`, old `sync_error` rows intentionally kept (`427` before/equal `2026-06-27`). Main D1 measurement after cleanup is `398528512` bytes (`79.71%`), with `101471488` bytes remaining.
- Phase 6D read-only post-cleanup audit completed. Final D1 measurement is `398581760` bytes (`79.72%`), with `101418240` bytes remaining. Remaining large payload areas are ADS campaign raw (`23554650` chars), Order Analytics read-model JSON (`21127845` chars), Finance fee raw (`14194829` chars), and Product AI job payload/result (`12399272` chars). No further mutation was run because ADS 14-day retention and Product AI job compaction require separate confirmation/proof.

## 2026-07-04 - TikTok/Cona order sync automation readback

- Fixed local Python automation for marketplace order sync: dated TikTok `pull_orders` now uses Seller Center date export flow instead of card-scrape, and export data is guarded/filtered by requested date range before Order Core import.
- Added CDP safety around TikTok operational runner: 15s CDP attach timeout and profile-scoped PID cleanup only for `E:\shophuyvan-python-automation\profiles\browser\shophuyvan-runner-tiktok`; no global Chrome kill.
- Added regression coverage for TikTok date-export dispatch, export date filtering, new-only pull mode, importer created/updated/unchanged stats, CDP cleanup, and business-log readback.
- Production TikTok proof: job `23911` for `0909128999` on `2026-07-04` ran visible/headful, Seller Center filter showed `3` orders, Excel parsed/imported `3 orders / 3 items`, and Order Core readback returned `core_readback_ok=true`. Dashboard API now reads `total_all_orders=3`, `total_orders=2`, `cancel_orders=1`, raw GMV sum `500.600d`, operating revenue `210.600d`.
- Follow-up finance proof: job `23912` ran one-shot for the 3 TikTok July 4 orders and completed with `orders_scanned=3`, `orders_updated=3`, `core_readback_ok=true`. Worker `huyvan-worker-api` version `cf046864-6081-4972-9cd1-e9db7e19a7b1` fixes Order Analytics so confirmed TikTok Seller Center finance taxonomy overrides stale Shopee fee source; production `/api/order-analytics` now returns `finance_source=tiktok_seller_center_finance_transaction`, `finance_sync_status=complete`, `missing_payment_rows=0`, actual income `144.984d`.
- TikTok customer PII follow-up: disabled the Seller Center buyer name/phone/address reveal path because TikTok locks these fields. TikTok `sync_detail` now logs `customer_pii_skipped/platform_locked`, keeps item/status/tracking/finance sync active, and Worker ignores any incoming TikTok customer PII instead of writing `customer_name/customer_phone/shipping_address`. Main Worker final version `6f602cb7-e248-473a-8aca-37ae2ebd1928` also blanks old TikTok buyer/customer PII in `/api/orders` read-model while preserving dashboard/finance readback.
- Cona proof: Shopee `khogiadungcona` job `23863` had `orders_scanned=5`, `orders_created=5`, `orders_updated=5`, `core_readback_ok=true`; exact date `2026-07-04` has no Cona orders, while range `2026-06-01..2026-07-04` returns `total_all_orders=53`. No Worker/static deploy was required.

## 2026-07-04 - D1 monitor production deploy and ImageFlow outbox UI

- Deployed `GET /api/maintenance/d1-capacity-status` to Main Worker `huyvan-worker-api` from clean overlay `E:\shophuyvan-runtime\deploy-staging\20260704-141536-d1-monitor-worker\repo`. Production version: `74cb2547-1090-423b-9637-8dc18880e295`.
- Production verification passed: unauthenticated monitor probe returned `401 maintenance_auth_required`; admin-session probe with measured size `488378368` bytes returned `ok=true`, `alert_level=critical`, `usage_percent=97.68`, and `bytes_remaining=11621632`.
- Product Core readback stayed read-only: `GET /api/product-core/knowledge?status=all&limit=5` returned 5 sample rows and summary `approved=64`, `draft=196`, `superseded=3`, `stale=8`.
- ImageFlow Prompt Pipeline now has the local outbox panel wired in `D:\ImageFlow\gui_assets\js\core\product-sync.js` and `D:\ImageFlow\gui_assets\css\main.css`; desktop `1366x900` and mobile `390x844` verification passed on local server with no horizontal overflow.
- No marketplace endpoint, Seller Center fallback, migration, D1 cleanup, or production DNA approval/write was run in this checkpoint. D1 remains critical at `97.68%` of the Free limit and needs the separate long-term capacity phase.

## 2026-07-04 - D1 capacity measurement ops job

- Added `scripts/measure-d1-capacity.mjs` as the manual/ops job for real D1 size measurement. It reads the analytics Cloudflare profile from `profiles.local.json`, verifies `wrangler whoami`, runs `wrangler d1 info huyvan-analytics-db --json`, feeds the measured bytes through the D1 capacity monitor logic, and writes artifacts outside the repo under `E:\shophuyvan-runtime\monitoring\d1-capacity\`.
- Added `scripts/test-d1-capacity-measure.mjs` for parser/offline-report coverage.
- Live measurement on 2026-07-04 13:57 ICT: `database_size=488378368` bytes, `97.68%` of the Free 500 MB limit, alert level `critical`, `11621632` bytes remaining. Artifact: `E:\shophuyvan-runtime\monitoring\d1-capacity\d1-capacity-2026-07-04T06-57-36-817Z.json`.
- No deploy was run. Monitor endpoint push was skipped because no deployed monitor URL was supplied in this scope.

## 2026-07-04 - ImageFlow Phase 3 outbox API and D1 capacity monitor

- Added ImageFlow local outbox status routes for UI wiring: `/api/prompt-core/outbox/summary`, `/api/prompt-core/outbox/items`, and `/api/prompt-core/outbox/item`.
- Added ShopHuyVan D1 capacity monitor core/route: `apps/worker-api/src/core/operations/d1-capacity-monitor.js` and `GET /api/maintenance/d1-capacity-status`.
- The monitor returns `ok`, `warning`, `critical`, `blocked`, or `unknown` using measured D1 size from query/env; Worker runtime does not automatically expose current D1 database size.
- Cloudflare D1 limit source recorded: `https://developers.cloudflare.com/d1/platform/limits/` (Free DB 500 MB, Workers Paid DB 10 GB).
- Local verification passed: `node scripts/test-d1-capacity-monitor.mjs`, `node scripts/test-d1-retention-core.mjs`, `node scripts/test-r2-storage-maintenance-core.mjs`, scoped `node --check`, plus ImageFlow outbox route/unit tests. No deploy, migration, production D1 cleanup, marketplace endpoint change, or Seller Center fallback was run in this checkpoint.

## 2026-07-04 - ImageFlow Phase 3 SQLite outbox local checkpoint

- ImageFlow now has a local SQLite outbox for approved Visual DNA / Knowledge sync packages at `D:\ImageFlow\work\runtime\knowledge_sync_outbox\outbox.db`.
- ImageFlow approval enqueues the stored payload before sending Product Core; retryable capacity/request failures stay in `retry_wait`, and Product Core receipt/readback mismatch becomes `readback_mismatch` instead of marking the card synced.
- `D:\ImageFlow\pipeline_config.json` and example config now expose `outbox_enabled=true` and `readback_enabled=true` under `product_core_visual_dna_sync`.
- Local ImageFlow verification passed: `python -m unittest pipeline_helpers.core.prompt_core.tests.test_visual_dna_sync`, `python -m unittest pipeline_helpers.core.prompt_core.tests.test_product_knowledge_job_runner`, and scoped `py_compile`. No ShopHuyVan deploy or production D1 cleanup was run in this checkpoint.

## 2026-07-04 - ImageFlow Phase 3 Product Core D1 guard local checkpoint

- Added Product Core fail-closed mapping for ImageFlow Visual DNA sync: D1 full/max-size write failures now return `503 d1_capacity_blocked` with `retryable=true`, so ImageFlow outbox can back off instead of treating the sync as successful.
- Added `marketplace_push_sync_queue` D1 retention lane: archive old terminal rows to R2 before deletion, delete only `done`, `log_only`, and `skipped`, and keep `failed`, `queued`, and `processing` rows for retry/recovery.
- Exposed the lane through maintenance status/run output as `push_queue`.
- Local verification passed: `node scripts/test-product-core-workflow.mjs`, `node scripts/test-d1-retention-core.mjs`, and scoped `node --check`. No deploy or production D1 cleanup was run because the repo has broad unrelated dirty worktree changes outside this scope.

## 2026-07-04 - ImageFlow Phase 3 outbox and D1 capacity plan

- Locked the Phase 3 plan after two Claude rounds through ImageFlow visible/headful runtime (`account_1`, CDP `9501`); artifacts live under `D:\ImageFlow\work\staging\phase3_outbox_d1_capacity_claude_20260704\`.
- Final outbox direction: ImageFlow local SQLite package/item outbox, retry through existing Visual DNA sync, receipt plus Product Core readback comparator, no Product Core outbox table and no Chat fallback to ImageFlow files.
- Final D1 capacity direction: Product Core capacity errors fail closed, add `marketplace_push_sync_queue` terminal-row retention first, then D1 size monitor/alert; Workers Paid is a separate user/billing action; `LOG_DB` sharding and R2 payload offload are later staged phases.
- Documentation only. No Worker code, migration, deploy, D1 cleanup, marketplace endpoint, or Seller Center fallback was changed in this checkpoint.

## 2026-07-04 - ImageFlow Knowledge Hub production pilot

- Deployed Product Core Main Worker `04dbc9e1-9d70-4bf7-8b06-26e346e39b11` and Chat Worker `d09918a2-eb31-465a-9f34-30538af415b4` for the Knowledge Hub pilot.
- Cleared the immediate D1 size blocker with a guarded retention batch: backed up and deleted only 500 old `marketplace_webhook_events` rows older than `2026-06-13`; no business order/product/finance data was deleted.
- Piloted SKU `BOMACHQUATK242_PIN3A`: ImageFlow synced approved `usage` and `safety_warning` knowledge into Product Core rows `278` and `279`, linked to Visual DNA `93`, `source_dna_version=dna-v1`, non-stale.
- Fixed Chat Product Context model fallback so Product Master variation labels can still read Product Core knowledge keyed by the ImageFlow SKU/model. Production Chat readback now loads approved ids `279,278` and returns `approved_verbatim` for safety intent.
- Remaining work: persistent ImageFlow outbox retry/readback-mismatch monitor and a fuller D1 retention/capacity pass.

## 2026-07-04 - ImageFlow Knowledge Hub local Product Core/Chat gates

- Updated Product Core Visual DNA bundle sync locally so ImageFlow can send operator-approved `knowledge_items` through the existing `/api/product-core/visual-dna/sync` route without creating a second Knowledge Core.
- Added strict publish gates: seven supported knowledge types, explicit `approved_verbatim=true` only for installation/wiring/safety, exact source evidence required for technical/safety auto-publish, source write-before-approve, duplicate draft/pending promotion, and `source_dna_version`-scoped dedupe.
- Updated stale and Chat behavior locally: approved knowledge is marked stale when important DNA anchors change; Chat reads Product Core with `stale=0`, filters stale rows, handles `safety_warning`, and fails closed instead of falling back to ImageFlow.
- Local verification passed with Product Core, AI job, and Chat context tests. No production deploy, D1 migration, marketplace endpoint, Seller Center fallback, or one-SKU production pilot was run in this checkpoint.

## 2026-07-04 - Zalo-only chat runtime

- Removed the retired social-channel Settings workspace, local helper API calls, frontend send/sync branches, Chat Worker adapter, and Windows startup wiring.
- Kept only read compatibility for archived conversations and marketplace off-platform policy keywords; no retired helper or adapter remains executable.
- Deployed Chat Worker `400760cc-5bc8-4ac6-8965-15db0ff54af4` and static FE `39508901-7568-4e47-a34e-6ae8e859991a`; production desktop/tablet/mobile checks passed without overflow or clipped tabs.

## 2026-07-02 - Chat AI playground recent real-order lane

- Updated `apps/worker-api/src/core/shared-data/core-data-core.js` and `apps/worker-api/src/routes/core-data/index.js` so `GET /api/core/orders/search` has a separate `mode=recent` lane. This returns the newest real orders from Order Core when the train screen needs quick real context instead of forcing the operator to remember an old order code first.
- Updated `apps/fe/js/features/chat-ai-playground/chat-ai-playground.js` so the `Chon nhanh don mau` input auto-loads recent real orders on focus or very short input, and shows the order date directly in the picker rows.
- Deployed Main Worker version `317876c5-14a3-4e21-83b3-c2e6fd77fc84` and static Worker version `ee378ebd-aee5-467d-bff2-6b47159cf8d8`.
- Verified production API readback: `GET /api/core/orders/search?platform=shopee&limit=3&mode=recent` returned real recent orders with `match_state=recent_order_core`; exact search `260702KJ6RCDGS` still returned the correct single order; shop-scoped recent mode for `chihuy1984` also returned the correct filtered set.
- Verified the real production page with authenticated profile `E:\codex-chrome-profiles\shophuyvan-test`: desktop `1440x1000`, tablet `1024x1366`, and mobile `390x844` all opened the recent-order list immediately when the order input was focused, with 8 real orders visible. Evidence lives at `E:\shophuyvan-runtime\ui-verification\20260702-chat-ai-playground-order-lane-ee378ebd\{desktop.png,tablet.png,mobile.png,summary.json}`.

## 2026-07-02 - Chat AI playground quick train/test flow and order quick picker

- Updated `apps/fe/pages/chat-ai-playground.html`, `apps/fe/js/features/chat-ai-playground/chat-ai-playground.js`, and `apps/fe/css/features/chat-ai-playground/chat-ai-playground.css` to match the Claude-reviewed operator flow: question first, quick product picker, quick sample-order picker, auto-generated `Dang day cho`, hidden-advanced shop lock, `Test lai`, 3 short explanation rows, and `Cac cau da day gan day`.
- Added Main Worker read-only endpoint `GET /api/core/orders/search` in `apps/worker-api/src/core/shared-data/core-data-core.js` and `apps/worker-api/src/routes/core-data/index.js` so the playground can search real orders by order code, customer, or tracking number without forcing manual order-code typing.
- Deployed Main Worker version `13980b31-011a-4ad7-a2f1-10cc23e01ae4` and static Worker version `38378388-f090-4234-b965-d1f24fa15468`.
- Verified live production readback for the new pickers: `GET /api/core/products/search?q=K256&platform=shopee&limit=5` returned real Product Core matches, and `GET /api/core/orders/search?search=2507&platform=shopee&limit=5` returned real Order Core matches.
- Verified the real production page on desktop `1366x900`, tablet `820x1180`, and mobile `390x844` with an authenticated copied browser profile: no old top strip, no horizontal overflow, product/order quick pickers worked, recent taught entries loaded, and `Hoi AI ngay` returned a draft answer from the selected order context. Evidence lives at `E:\shophuyvan-runtime\ui-verification\20260702-chat-ai-playground-phase12-38378388\summary.json`.

## 2026-07-02 - Chat AI playground global-first scope and product/order context

- Updated `apps/fe/pages/chat-ai-playground.html`, `apps/fe/js/features/chat-ai-playground/chat-ai-playground.js`, and `apps/fe/css/features/chat-ai-playground/chat-ai-playground.css` so the operator flow is global-first: default `Dung chung toan he thong`, shop scope only when explicitly chosen, plus new inputs for `SKU / ma san pham`, `Ten mau / ten san pham`, and `Ma don mau`.
- Updated `apps/chat-worker-api/src/core/{ai-policy-core.js,ai-knowledge-match-core.js}` so knowledge matches can honor `product_sku`, preventing a product-scoped trained answer from leaking sang SKU khac while still keeping global fallback when khong co SKU.
- Deployed Chat Worker version `91d6fe5d-b1b8-4728-909e-461528574143` and static Worker version `6040ce6f-90d3-4948-bb41-bfb122446581` from scoped staging copies to avoid mang theo worktree dirty ngoai scope.
- Verified production backend with a safe smoke: temporary KB `SKU: CODEX-SKU-VERIFY-01` matched `exact` only when the same `product_sku` was sent, and did not match when a different SKU was used; all smoke rows were deleted after readback.
- Verified production UI desktop `1366x900`, tablet `820x1180`, and mobile `390x844`; the page now shows the global/shop scope switch, product/order context fields, hidden-by-default shop field, and correct readback meta. Evidence is stored at `E:\shophuyvan-runtime\ui-verification\20260702-chat-ai-playground-global-context-6040ce6f\summary.json`.

## 2026-07-02 - Product DNA backlog gemini-first recovery

- Updated `apps/worker-api/src/core/products/product-ai-job-core.js` so failed Product DNA knowledge jobs are requeued with refreshed `provider_order=gemini,chatgpt,claude` and cleared stale `result_json`, instead of retrying with old provider state.
- Updated local ImageFlow runner `D:\ImageFlow\pipeline_helpers\core\prompt_core\product_knowledge_job_runner.py` so the active configured provider order overrides stale payload order; old failed jobs now follow the current gemini-first lane automatically.
- Added idle auto-backfill to the same ImageFlow runner: when `claim_job()` finds no queued Product Knowledge job, the runner now calls `POST /api/product-core/visual-dna/backfill-knowledge` with a small confirmed batch and then resumes claiming, so historical failed/missing DNA knowledge rows self-heal over time.
- Added regression coverage in `scripts/test-product-ai-jobs.mjs` for gemini-first retry order and failed-job result reset; `node scripts/test-product-ai-jobs.mjs` and `node scripts/test-product-core-workflow.mjs` passed after the hotfix.
- Deployed Main Worker hotfix version `adbb9d76-3190-4616-9563-b246af30a47a`, restarted only the ImageFlow UI server on `7096`, and confirmed local provider status with `gemini` online while `chatgpt` and `claude` remained offline.
- Verified canary recovery end-to-end on SKU `K256_BANCHAILONGMEM`: backfill retried 5 missing types, then production readback showed 5 draft rows (`knowledge_id=84..88`) with `source_dna_version=dna-v1`, `source_visual_dna_id=78`, and `created_by=ai_pool:gemini`.
- Started historical backlog drain with `POST /api/product-core/visual-dna/backfill-knowledge` `limit=5`; the batch retried 18 failed jobs and the production backlog preview immediately moved on to the next candidate set, showing the previous top group was no longer stuck on the same failed provider-order state.
- Restarted `7096` after the auto-backfill patch and verified real runner logs: `Backfill queued processed=5 created=0 retried=14`, then completed Product Knowledge jobs via gemini, then another `Backfill queued processed=5 created=0 retried=25`, confirming the queue self-heals without manual API calls.

## 2026-07-02 - Chat AI settings wording production cleanup

- Updated `settings.html`, `chat-settings.js`, and `chat-settings-agent.js` so the Chat/AI settings screen now speaks in operator language: `Tự trả lời khi đủ điều kiện`, `Chỉ soạn nháp để nhân viên xem lại`, and clearer memory/training guidance instead of old suggest-only wording.
- Kept the backend rule unchanged: production still runs with `allow_auto_send=true`, `ai_mode=auto_send_guarded`, and the same 4-gate safety flow; this lane only fixed operator-facing wording and status text.
- Deployed the static Worker lane from the scoped staging snapshot, uploading only `/settings.html`, `/js/dashboard/chat-settings.js`, and `/js/dashboard/chat-settings-agent.js`, finalizing on version `7a6b3bff-4626-4df6-933f-dea4c7d6858e`.
- Verified the real production `settings` page on desktop `1366x900`, tablet `820x1180`, and mobile `390x844` with no horizontal overflow, no login prompt, the new mode labels visible, the old suggest-only copy removed, and the WhatsApp hidden-channel card updated; evidence is stored at `E:\shophuyvan-runtime\ui-verification\20260702-settings-ai-copy-7a6b3bff\summary.json`.

## 2026-07-02 - Product Knowledge lineage UI production follow-up

- Added Product Knowledge UI lineage helpers so the queue, editor inline help, and Visual DNA panel surface `source_dna_version`, stale/current state, and a human-readable stale reason instead of raw backend tokens.
- Added the new queue filter `Đang khớp DNA` / `Cần soạn lại`, backed by production requests `stale=0` and `stale=1`.
- Split Product Knowledge FE ownership into `product-knowledge.js` plus dedicated `product-knowledge-meta.js` and `product-knowledge-lineage.js` so the main file returns below the 30KB rule.
- Deployed static Worker `shophuyvan-analytics` twice for this lane, finalizing on version `55e3a28f-e2b0-4ded-b6e2-0bc16c64235a`.
- Verified production with an authenticated copied browser profile on desktop `1366x900`, tablet `820x1180`, and mobile `390x844`; all viewports had `overflow=false`, and screenshots were saved under `E:\shophuyvan-runtime\browser-verify\product-knowledge-lineage-20260702`.
- Created two temporary draft smoke rows (`SMOKE_UI_DNA_LINEAGE_20260702A CURRENT/STALE`) to verify real lineage rendering against approved Visual DNA, then deleted the 2 knowledge rows and 2 audit events immediately after verification.

## 2026-07-02 - Chat AI playground production deploy and operator copy cleanup

- Deployed static FE lane for `chat-ai-playground.html` and the shared entry points (`sidebar`, `shell-loader`, `auth-guard`, `dashboard-home`, `chat-cskh`) to production, finalized on static Worker version `d3f16a00-7630-4e52-85ee-b73a94f320d3`.
- Removed operator-facing technical copy from the chat detail panels so the UI no longer shows `Order Core`, `Product Core`, or `read-model` in the production Chat/CSKH flow.
- Verified the real operator flow `Chat/CSKH -> Train AI nội bộ` with a natural-language teach/test round-trip: save one approved answer, ask again, receive `trained_answer_exact`, then delete the test knowledge rows.
- Verified production on desktop `1366x900`, tablet `820x1180`, and mobile `390x844` with no horizontal overflow and no visible technical strings; evidence lives at `E:\shophuyvan-runtime\ui-verification\20260702-chat-ai-playground-d3f16a00\summary.json`.

## 2026-07-02 - Product DNA to Knowledge autoflow completed

- Added Product Core lineage/stale fields for AI-owned Product Knowledge: `product_ai_jobs.source_visual_dna_id`, `product_ai_jobs.dna_version`, `product_knowledge.source_dna_version`, `product_knowledge.is_stale`, `product_knowledge.stale_reason`, plus the new D1 table `product_dna_knowledge_sync_state`.
- Split Product Core helper ownership so Visual DNA normalization and event writes no longer bloat the main workflow file.
- When a new approved Visual DNA version is inserted, Product Core now auto-fans out AI jobs for `usage`, `compatibility`, `safety_warning`, `faq`, and `troubleshooting`; `installation` and `wiring_diagram` remain on the approved-verbatim bundle lane.
- Added DNA-version idempotency, stale handling for old queued/running jobs, and stale marking for old draft/pending-review knowledge from previous DNA versions.
- Updated Product Core API/read-model so Product Knowledge list/read routes expose `source_dna_version`, `is_stale`, `stale_reason`, and support `stale=1|0` filtering.
- Applied remote D1 migration `20260701_product_dna_knowledge_autoflow.sql`, deployed Main Worker version `eae14a24-cea6-41c9-acbb-382de1dfee82`, and verified production by D1 readback plus authenticated API readback.
- Verified a controlled smoke on SKU `1_DUI_DEN_DK_K84`: `dna-v4` materialized 5 draft knowledge rows and correctly stale/canceled older `dna-v2` / `dna-v3` work; then cleaned all smoke rows back out of production so no test drafts/events remain.

## 2026-06-30 - Canonical docs cleanup and stale history removal

- Rewrote `docs/README.md`, `docs/PROJECT-CURRENT-STATE.md`, and `docs/SHOPHUYVAN-PROJECT-SNAPSHOT.md` so they describe the current owner paths, active runtime lanes, and open work instead of carrying long rollout history.
- Replaced oversized feature docs with short canonical docs for Core/Warehouse, Marketplace API, Chat/CSKH, Automation, UI/UX, Facebook CRM, and repository operations.
- Added compatibility shim files for legacy doc paths still referenced by older guards and skills: `warehouse-core-map.md`, `core-data-map.md`, `shop-order-product-core-plan.md`, `marketplace-endpoint-master-checklist.md`, and `marketplace-endpoint-progress.md`.
- Removed old archive history docs after repo caller scan showed no remaining references in active docs or scripts.
- Removed one temp verification script that no longer had repo callers.
- Retired the old standalone Zalo page into a redirect wrapper to `/settings.html#zalo-local` and removed its private CSS/JS files because settings now owns the Zalo local workflow.
- Retired `promotions-list.html` and `flash-auto.html` into redirect wrappers to `promotions.html`, while keeping `reviews.html` as the last active legacy review lane until a shell replacement exists.
- Deleted the old FE-only legacy pages and assets that no longer matched the current shell: `promotions-list.html`, `flash-auto.html`, `chat-zalo.html`, `reviews.html`, `shopee-review.html`, and their page-private review assets.
- Deleted `admin-shopee-diagnostics.html` plus its page-private JS/CSS after `apps/fe` caller scan confirmed no remaining runtime callers.

## 2026-06-14 - Removed direct account-pool reads from Chat/Product AI gateway

- Added a Pool Scheduler account snapshot API that strips runtime locks and lease hashes.
- Moved ImageFlow gateway account/session listing into `local_ai_gateway_account_catalog.py`.
- Removed direct pool-file reads from the gateway rotation and provider-session paths used by Chat AI and Product Knowledge.
- Removed a shadowed legacy chat handler that bypassed the scheduled provider wrapper.
- Added a regression test that blocks direct `accounts_pool.json` access in the Chat/Product gateway and runner modules.
- Split the gateway account catalog so every touched Python file remains below 30KB.
- Restarted only the ImageFlow UI server and verified provider status, provider sessions, runner polling, and an acquire/heartbeat/release smoke with zero residual leases.

## 2026-06-13 - Chat AI normal drafts moved to ImageFlow Pool Scheduler

- Added Chat D1 `chat_ai_jobs` with idempotency, lease, heartbeat, retry/backoff, and exactly-once suggestion materialization.
- Routed only `normal_draft` requests through ImageFlow Pool Scheduler (`ChatGPT -> Claude`); Product Core controlled replies remain synchronous.
- Added token-protected claim/heartbeat/complete routes and sanitized UI job-status responses; unauthenticated job listing now returns `401`.
- Added frontend job polling and immediate reuse of already-completed idempotent jobs without exposing prompt payloads.
- Kept every generated answer as `needs_review`, `draft`, `auto_send=false` and preserved Product/Chat Core evidence.
- Verified production queue job `caij_e0faa573e99247ca94541a965622a051` through ChatGPT account `4`, then removed all isolated E2E rows.
- Deployed Chat Worker version `90108a53-9973-434d-8c6b-773e106947f3` and static Worker version `d9c69cd6-9d21-4aa8-b86b-2347fc1a6658`.
- Verified the real `Gợi ý AI` button and responsive layouts at desktop, tablet, and mobile with no horizontal overflow or console errors.

## 2026-06-13 - D1 webhook cleanup and Product AI production verification

- Backed up production D1 schema and `marketplace_webhook_events` before cleanup under `E:\shophuyvan-runtime\backups\d1\20260613-173551-webhook-cleanup`.
- Deleted only 9,902 old `marketplace_webhook_events` rows older than `2026-05-14 10:36:57`; immediate post-cleanup retained count was 9,893 recent webhook rows.
- Latest readback after new webhook arrivals: 9,906 webhook rows, 0 rows older than the cutoff, D1 size about 418.01 MB.
- Applied/reconciled Product AI job migrations and deployed Main Worker version `71d6d039-494c-45aa-8b20-64e77c0c3869`.
- Patched ImageFlow local Product AI runner to avoid live-preflight account storms, rotate failed accounts, and hard-timeout provider calls.
- Verified production Product AI Pool Scheduler with job `paij_bf701e4f3bc94772a8ed2fcda613806d`; D1 readback created `product_knowledge.id=10` as `approval_status=draft`, `approved_verbatim=0`.
- Closed queue-owned ImageFlow Chrome runtimes opened during verification without global Chrome kill.

## 2026-06-13 - Product Core AI jobs through ImageFlow Pool Scheduler

- Added Product Core-owned `product_ai_jobs` D1 queue for Product Knowledge draft generation.
- Added authenticated Product Core job routes for create/list/get/claim/heartbeat/complete.
- Added service-runner guards so claim/heartbeat/complete cannot be called by a normal browser user.
- Completion writes only `approval_status=draft` Product Knowledge and uses an atomic `running -> completing -> done` lock to avoid duplicate drafts.
- Added ImageFlow local Product Knowledge job runner that polls Product Core outbound and uses the existing Pool Scheduler-backed Claude/ChatGPT text runner.
- Kept Cloudflare Worker out of localhost calls; ImageFlow local is the only side that touches provider browser accounts.
- Targeted tests, syntax checks, Worker dry-run, and local Worker smoke passed.
- Production migration/deploy is blocked because `huyvan-analytics-db` is at the Cloudflare D1 500 MB limit; no Worker production deploy was run after the remote migration failed.

## 2026-06-12 - Product UI shared shell and product-name font hotfix

- Added shared Product UI shell CSS for `admin-products.html`, `sku.html`, and `product-knowledge.html`.
- Added reusable operator UI token/contract CSS: `shophuyvan-design-tokens.css` operator variables and `shv-operator-standard.css`.
- Documented the mandatory font/color/sidebar rule in `docs/features/ui-ux.md` so future operator pages use one standard instead of page-local styles.
- Brought Product Knowledge into the same light Product sidebar shell as the Product Master/SKU pages.
- Reduced product-name typography to Arial/Helvetica 10px, weight 500, line-height 12px after production verification showed the previous font weight still looked too large.
- Deployed static Worker `shophuyvan-analytics`: Product font UI version `662bd060-5c88-4099-aec3-d19d5a75c715`, final shared token/contract asset version `d31dabca-39c7-49d5-8074-89aa05849bb0`.
- Verified production desktop/tablet/mobile: no horizontal overflow, shared sidebar/light palette, and computed product-name font styles match the compact rule.

## 2026-06-12 - Product pages unified sidebar and compact fonts

- Sent the current Product page issue, Dashboard reference screenshot, two user screenshots, and real Product page source files to Gemini visible/headful runtime.
- Unified `admin-products.html` and `sku.html` sidebar groups into `Kho hàng` and `Vận hành` so Product navigation has the same structure on both pages.
- Reduced Product row typography and density for variation mapping rows and stock rows.
- Removed visible ShipXanh reference UI and unused `sku-reference-strip` styles from the SKU page.
- Cache-busted SKU CSS so production can load the new compact Product workspace styles.
- Deployed static Worker `shophuyvan-analytics` final version `4c24221a-ccdc-48dc-9875-da3310173618` and verified production desktop/tablet/mobile plus navigation between `Sản phẩm kho` and `Kết nối SKU đa sàn`.

## 2026-06-12 - Product Master compact UI rebuild

- Sent the real Product Master code bundle and two user screenshots to Gemini visible/headful runtime after Claude hit free quota.
- Removed the Product Master ShipXanh reference banner/button/function/style and the Product page `Đơn âm tiền` menu/tab/table UI.
- Added a compact Product Master workspace stylesheet with smaller typography, denser filters, smaller variation rows, and responsive desktop/tablet/mobile behavior.
- Kept shared Order Analytics/Finance negative-profit backend code untouched; only the Product Master screen entry was removed.
- Deployed static Worker `shophuyvan-analytics` version `50deedf2-8ae0-4c94-bb1f-c3f83ee5c713`.
- Verified production desktop/tablet/mobile, status-tab filtering, and the `Đăng đa sàn` modal.

## 2026-06-12 - Product Knowledge compact one-screen UI

- Reworked `product-knowledge.html` from the previous multi-step review layout into a compact one-screen PC workspace.
- Kept queue, editor, source image upload, Visual DNA lookup, and unmatched cases visible in one 1366x900 viewport without page-level horizontal or vertical overflow.
- Fixed the source image upload flow so the file picker is usable before saving a draft; upload now auto-saves a draft when SKU/model are present, then uploads the selected image.
- Sent the user screenshot plus real HTML/CSS/JS to Claude web visible runtime for review, then adapted the output to remove wizard/tab navigation per the latest operator requirement.
- Deployed static Worker `shophuyvan-analytics` version `a66e9546-4156-4f9a-8a07-5460992b7d57`.
- Verified production desktop/tablet/mobile and a real source-image upload smoke; cleaned the smoke R2 object plus D1 knowledge/source/event rows back to zero.

## 2026-06-12 - Product Knowledge UI redesign

- Sent the real Product Knowledge code bundle and production screenshots to Claude web/CDP for UI review.
- Rebuilt `product-knowledge.html` into three operator modes: `Cần duyệt`, `Soạn nội dung`, and `Tra DNA & ca chưa khớp`.
- Split the Knowledge editor into a three-step wizard and kept installation/wiring source images in a dedicated step.
- Added a dashboard shortcut to `Kho tri thức` and renamed the Product Master entry to `Kho tri thức sản phẩm`.
- Deployed static Worker `shophuyvan-analytics` version `dafcadfe-d3a2-474a-a210-9e3f79b72a54`.
- Verified production desktop, tablet, mobile, dashboard shortcut click, and Product Master link with the ShopHuyVan Chrome profile.

## 2026-06-12 - Product Knowledge source image editor

- Added Product Core source APIs for `GET/POST /api/product-core/knowledge/:id/sources`.
- Added the `Ảnh hướng dẫn` editor to the Product Knowledge operation page for original wiring images, original installation images, AI reference diagrams, and source documents.
- Deployed Main Worker version `957d0bb4-f3c3-4c78-8bbe-18726f06ebf4` and static Worker version `e8a0528a-6818-490c-8263-70b55c72e6da`.
- Verified source API write/read/cleanup on production and checked the production UI on desktop, tablet, and mobile.

## 2026-06-12 - Product Core DNA bundle for installation/wiring

- Added bundle-aware Visual DNA sync so ImageFlow/input files can include approved `installation` and `wiring_diagram` Knowledge in the same request.
- Added `product_knowledge_sources` writes for original guide images and AI-redrawn reference diagrams.
- Kept storage normalized: Visual DNA, Product Knowledge, and source assets remain separate tables even when synced together.
- Enforced review workflow for bundled approved Knowledge through `draft -> pending_review -> approved`.
- Deployed Main Worker version `549002b6-315d-4907-a145-e6311b108a28` and smoke-tested/cleaned a K102-style bundle.

## 2026-06-12 - SHV-7 K242 production E2E

- Synced approved K242 Visual DNA into Product Core (`product_visual_dna.id=4`, `dna-v242`).
- Added approved-verbatim K242 wiring Knowledge through the review workflow (`product_knowledge.id=2`).
- Fixed Chat technical intent detection for the common phrase `đấu dây`.
- Verified production Chat returns exactly the approved-verbatim K242 wiring block with `provider=product_core`, `auto_send=false`, and evidence snapshot `evidence_82dd6700-74eb-49f2-b760-e2b00732709f`.
- Verified blurry/no-model technical input writes unmatched candidate `unmatched_037148d8-4c1b-4518-b983-1693ef68f114` and returns `handoff`.
- Deployed Chat Worker version `83b697da-1d05-4220-9067-77f6354d65da`.

## 2026-06-12 - SHV-4/5 Chat Product Context and suggest-only

- Added authenticated `POST /api/chat/product-context/resolve` with SKU/model confidence matching, approved Visual DNA/Knowledge, risk flags, and controlled answer modes.
- Added Product Core unmatched-candidate writer with open-case dedupe.
- Technical and electrical questions now use approved-verbatim Knowledge and approved diagram metadata without Gemini paraphrasing.
- Every successful AI draft now writes immutable `ai_answer_evidence` before returning the suggestion.
- Hard-locked Chat AI and backend auto-reply to suggest-only, regardless of stale auto-send settings.
- Added Product Context/evidence regression tests and included the new modules in Worker syntax checks.

## 2026-06-12 - Product Core Visual DNA sync hotfix

- Fixed the ImageFlow sync contract so Product Core accepts `dna-vN` versions instead of requiring numeric `dna_version`.
- Added a backend auth gate for `/api/product-core/*`: admin session token or dedicated Product Core/ImageFlow service token is required.
- Preserved IF-0 top-level Visual DNA fields from ImageFlow into Product Core `visual_dna_json` and `source_assets_json`.
- Added regression assertions to `scripts/test-product-core-workflow.mjs` for `dna-vN`, auth, and ImageFlow payload compatibility.
- Deployed Main Worker version `0c7d49cd-78fb-4595-86a4-7ed17530b10f`, configured `PRODUCT_CORE_VISUAL_DNA_SYNC_TOKEN`, and verified an ImageFlow client smoke sync/cleanup.
- Split unmatched-product candidate handling from the main workflow to keep Product Core Worker modules below 30KB.
- Added protected `GET /api/product-core/unmatched-candidates` for IF-3 ImageFlow candidate review queue.
- Deployed Main Worker version `40ec0901-a8ab-4f7a-a8b5-5680c311d0d9` for IF-3 candidate queue readback.

## 2026-06-12 - SHV-1/2 Product Core visual DNA and Knowledge workflow

- Added internal Product Core APIs for approved ImageFlow visual DNA sync, visual DNA readback/events, and Product Knowledge draft/review/approve/reject workflow.
- Added Main D1 workflow columns/indexes for visual DNA idempotency, conflict detection, important-part review flags, Knowledge type/content/state, and approved-verbatim controls.
- Added the operator page `product-knowledge.html` with queue, editor, approved DNA panel, and mobile/tablet/desktop responsive layout.
- Deployed Main Worker version `43ae5f6c-234a-4dd7-b0b3-abfff91096bc` and static Worker version `bcae6681-b441-45b3-aecb-f66575e2365e`.

## 2026-06-12 - SHV-0 Product Core AI schema

- Added non-destructive Main D1 schema for `product_visual_dna`, `product_knowledge`, `product_knowledge_sources`, `product_knowledge_events`, and `unmatched_product_candidates`.
- Added Chat D1 schema for `ai_answer_evidence` so Chat stores answer evidence snapshots without duplicating Product Core.
- Applied both remote D1 migrations and confirmed table/index readback on production databases.

## 2026-06-12 - WhatsApp local autostart and manual launcher

- Fixed the encoded-space launcher path that prevented the WhatsApp sidecar from starting with Windows.
- Added the per-user `shophuyvan-whatsapp://start` Windows protocol and a manual start button in Chat settings.
- Added a compact profile frame showing the WhatsApp profile root and seven phone-number folders.
- Deployed static Worker version `5a900049-fbde-4d7e-8075-7dd95fadb050` and verified desktop, tablet, and mobile layouts.

## 2026-06-12 - WhatsApp profile folders normalized by phone number

- Replaced the `LocalAuth` folder convention `session-<account>` with direct phone-number profile folders.
- Added startup migration with collision protection and rollback-friendly legacy quarantine.
- Prevented the obsolete `shophuyvan-whatsapp` default profile from being recreated.

## 2026-06-12 - Consolidated project documentation by feature

- Added `docs/README.md` as the single documentation entry point.
- Consolidated Core/Warehouse, Marketplace API, Chat/CSKH, UI/UX, Automation, Facebook CRM, and repository operations into one document per feature.
- Consolidated completed cleanup and handoff history into archive files.
- Moved machine-readable contracts and generated reports into dedicated folders.

## 2026-06-11 - WhatsApp phone-first identity and send action

- The local WhatsApp sidecar now exposes `phone_number` and `display_name` from the real logged-in WhatsApp account, so Chat settings shows the phone number as the primary account label.
- Added `POST /api/send-message` on the local sidecar with validation and a strict success rule: the request is only marked successful when WhatsApp Web returns a real `platform_message_id`.
- Added a direct send form to Chat settings so operators can send a WhatsApp message from the same settings screen after the local account is ready.
- Deployed static Worker version `a0d5776d-0a0a-43aa-b572-08db3fcc80fe` and verified the production settings page on desktop, tablet, and mobile.
- Added non-destructive stop behavior for WhatsApp local sessions: `stop` keeps `LocalAuth` session, `logout` wipes it, and sidecar startup now auto-loads all stored `session-*` profiles.
- Updated production settings UI so operators now see separate actions `Tắt tạm giữ phiên` and `Đăng xuất xoá phiên`.

## 2026-06-11 - WhatsApp settings production deploy

- Cleaned the worktree by stashing unrelated dirty changes before deploy, then restored only WhatsApp/settings scope.
- Deployed Chat Worker version `516b3eda-a067-4f9e-80f7-afcb4b184786` and static Worker version `8f36d6a0-7c3b-4e19-853d-6fb762f12030`.
- Connected the local WhatsApp sidecar with the existing browser-helper secret in local `.env.local`; production settings can read the sidecar after browser Local Network Access permission is granted.

## 2026-06-11 - WhatsApp settings in Chat settings page

- Added a WhatsApp connection card to `settings.html` under `Kênh chat` so operators can see local status, add another account, open QR login, refresh state, and open the local manager from Chat settings.
- Added `apps/fe/js/dashboard/chat-settings-whatsapp.js` as a separate module to keep the existing settings controller under the 30KB file limit.
- Added CORS/private-network headers to `E:\tool whatsapp\server.js` so the settings page can call the local WhatsApp sidecar at `127.0.0.1:8796`.

## 2026-06-11 - WhatsApp browser-helper bridge scaffold

- Added Chat Core support for channel `whatsapp` as `shop_chat_mode=browser_helper`, `send_capability=none`, `sync_capability=browser_helper`.
- Added browser-helper send queue polling so local sidecars can send queued messages and push readback with `platform_message_id`.
- Added local sidecar scaffold at `E:\tool whatsapp` using `whatsapp-web.js`; it runs headful, stores session under the automation profile root, and does not use WhatsApp Cloud API.
- Updated `AGENTS.md` to require reading `C:\Users\Admin\Downloads\CODEX_AGENT_RULES.md` before each processing session.
## 2026-07-02 - Product Knowledge auto-backfill safety rollback

- Tat `product_core_ai_jobs.auto_backfill_enabled` trong `D:\ImageFlow\pipeline_config.json` va `pipeline_config.example.json`.
- Doi default `auto_backfill_enabled` cua `D:\ImageFlow\pipeline_helpers\core\prompt_core\product_knowledge_job_runner.py` ve `false`.
- Ly do: idle preflight backfill tu dong tiep tuc requeue backlog, dan den Product Knowledge runner tiep tuc goi provider va lam operator thay ChatGPT/Gemini/Claude chay lien tuc du khong co thao tac moi.
- Ket qua mong doi: runner chi con xu ly khi queue da co job that; backlog drain chi xay ra khi chu dong bat lai co cau hinh hoac goi endpoint backfill thu cong.

## 2026-07-02 - Product Knowledge strict provider and output gate

- Them `force_provider_preflight_scan=true` cho `product_core_ai_jobs` trong ImageFlow config.
- Product Knowledge text lane bo `skip_preflight=true` va ep `force_preflight_scan` truoc khi chon account.
- Source analysis, Product Knowledge image grounding va listing image lane nay loc `candidate_account_ids` tu provider preflight truoc khi lease.
- `normalize_generated_draft()` khong con salvage prose/raw text de dua vao kho tri thuc; provider phai tra dung JSON object co `title`, `content_text`, `content_json`.
- Them gate `generated_result_unsupported_spec`: neu draft co thong so moi khong nam trong `SOURCE_CONTEXT` thi job fail, khong materialize draft sai.
- Updated `apps/fe/pages/chat-ai-playground.html`, `apps/fe/js/features/chat-ai-playground/chat-ai-playground.js`, and `apps/fe/css/features/chat-ai-playground/chat-ai-playground.css` for the final Claude-reviewed cleanup: removed the duplicated `Dang day cho` block, shrank `Chi ap dung rieng cho 1 shop` into a small advanced link, collapsed `Vi sao AI tra loi nhu vay` into a one-line summary with expandable details, and moved the toast to the top edge so it no longer covers the lower explanation/history blocks.
- Deployed the static FE lane to production on version `c6908b1d-834c-4143-b37f-d3273ec7a0a9`.
- Verified the real production page on desktop `1366x900`, tablet `820x1180`, and mobile `390x844`: no horizontal overflow, no `playgroundTeachingTarget`, shop-only scope stayed hidden by default, reason details stayed collapsed until toggled, and the new toast sat at top `y=18/14`. Product search `K256` still returned real Product Core rows. Current sample order queries `2507` and `260630` now return `Khong tim thay don trong Order Core`, so this final-polish verify was closed on layout/product-context only. Evidence lives at `E:\shophuyvan-runtime\ui-verification\20260702-chat-ai-playground-finalpolish-c6908b1d\summary.json`.
