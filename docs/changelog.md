# ShopHuyVan Changelog

> Lịch sử trước 2026-07-09 đã chuyển sang `docs/archive/changelog-legacy-through-2026-07-06.md` để tài liệu hiện hành gọn và tuân thủ giới hạn 100KB.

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

## 2026-08-07 - Shopee July income PDFs restored to archive and R2

- Fixed Shopee income export handling: ZIP bytes were being saved with a `.pdf` extension and the history selector could pick unrelated same-month entries. The selector now matches only the exact date range and prefers the canonical PDF member.
- Restored all three July income PDFs to local archive and R2 (`chihuy1984`, `chihuy2309`, `phambich2312`), each verified with PDF magic bytes, four readable pages, and the correct `2026-07-01`–`2026-07-31` period. Production readback shows R2/Finance rows `1082`, `1080`, `1081`.
- 15 focused selector/archive tests and Python compile passed; no marketplace write endpoint changed. The existing user-approved read-only Seller Center report lane was used for original financial documents.

## 2026-08-07 - Report files May-July reconciled; browser false-missing paths fixed

- Fixed Lazada/Shopee/TikTok report runners that were falsely reporting `missing_report_file` instead of `download_failed`/`verification_failed`. Completed Lazada invoice jobs for May–July and Shopee invoice/order jobs for May–July across all shops.
- Confirmed only two genuine no-invoice cases (`chihuy1984` May, `khogiadungcona` July) with screenshot evidence. TikTok July invoice and income reports were downloaded/imported; ADS invoice absence for May–July was verified directly in TikTok Ads Manager.
- 17 focused tests and Python compile passed; no analytics deploy needed. Evidence archived under `E:\shophuyvan-runtime\report-evidence`.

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

