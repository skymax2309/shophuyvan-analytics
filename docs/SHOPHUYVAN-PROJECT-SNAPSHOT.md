# ShopHuyVan Project Snapshot

Cap nhat: `2026-08-11`

## 1. Muc dich

File nay la snapshot kien truc va ownership hien tai. Khong dung nhu changelog.

## 2. Repo Map

| Area | Path | Role |
|---|---|---|
| Static frontend | `apps/fe` | Operator UI, page shell, feature render |
| Main Worker API | `apps/worker-api` | Core read-write, marketplace adapter, external API |
| Chat Worker | `apps/chat-worker-api` | Chat/CSKH, AI, browser-helper ingress |
| Public storefront | `E:\ShopHuyVan\website\apps\fe` | Customer catalog read from Product Core, cart local, order contact through Zalo |
| Python automation | `E:\ShopHuyVan\python-automation\oms_python` | Browser helper, report download, no-API lanes |
| Runtime artifacts | `E:\ShopHuyVan\runtime` | screenshots, backups, debug, verification |

## 3. Core Rule

```text
Marketplace / import / browser helper / manual input
-> Warehouse/Core
-> OMS / Product / Chat / Dashboard / Export / CRM chi doc read-model
```

- UI khong tu tinh business logic.
- `0` la du lieu that, `null` la thieu du lieu.
- Shop co API phai di API truoc.

## 3A. SKU Card Editor Snapshot

- `GET /api/products/card-editor?sku=` and its `preview`/`confirm` writes are Product/Warehouse Core owned. The edit model includes root content plus its SKU rows, preserves real `0` and missing `null`, and uses a content version plus confirmation token to avoid stale saves.
- The SKU list is the sole operator surface for the new card actions: a dark 920px in-place right drawer for product content and a dark 1180px centered panel for price/stock. Separate desktop/tablet/mobile CSS lanes own the responsive layouts. Controlled image upload uses the internal media route and never accepts an operator URL-paste field. The price/stock panel keeps a full product-name column and editable SKU control.
- SKU rename follows the Product/Warehouse preview-confirm flow and updates active Product Master relationships, live mappings, aliases, and current Combo references; historical ledgers are preserved. Internal stock replacement updates main and sub stock together only when the Warehouse setting permits it and records the internal ledger. Marketplace price/stock/listing writes are outside this capability.

## 3B. Main D1 Audit Growth Note

- Current production Main D1 binding remains `huyvan-analytics-db-cleanrepack-20260705`.
- Order workflow audit rows are not a business source of truth for UI; they are diagnostic/audit evidence.
- As of 2026-07-09, no-change status reconciliation must not write `order_workflow_mutation_audit` unless a caller explicitly opts in with `auditNoChange: true`.
- Existing old `skipped_no_change` rows are not deleted by the fix. Any shrink phase must use snapshot/backup, dry-run, max-500-row batches, readback, and explicit operator confirmation.

## 3B1. Production D1 ownership after domain split

- Main `DB`: Product/Warehouse, Order, Finance, active `jobs`, and `marketplace_push_sync_queue`.
- `ADS_DB`: ADS snapshots, action logs, guard/capability/config data.
- `REVIEW_DB`: marketplace reviews, reply action logs, and review sync coverage cursors.
- `LOG_DB`: order workflow audit, retention manifests/checksums, marketplace webhook events, External API logs, and webhook delivery logs.
- Heavy operational payloads are archived to `LOG_R2` with download/readback SHA-256 verification before source compaction or deletion.

## 3C. Finance Annual Report Snapshot

- Annual Finance owner is `apps/worker-api/src/core/finance/annual-summary-core.js`;
  dashboard path is `GET /api/finance/annual-summary` then
  `apps/fe/js/dashboard/monthly.js`. The UI must not recompute COGS, ADS,
  operating cost, tax, or profit.
- Marketplace annual revenue uses reconciliation reports; Shopee is
  `gross - refund`. COGS uses `order_analytics`; ADS uses only canonical
  campaign snapshots; operating cost combines settlement-safe observed
  PiShip/operation/labor with the canonical `custom_%` Cost Setting allocation
  for salary, rent, utilities, and per-order packaging. `0` remains observed
  zero; a shop-month without an ADS snapshot remains `null`.
- The approved annual tax default is `1.5% of reconciled revenue`. The filter
  sends `tax_policy=revenue_1_5` to Finance Core; the browser never calculates
  the tax. The operator may explicitly choose no tax for an exception report.
- Profit Dashboard annual table owner is
  `apps/fe/pages/profit-dashboard.html` plus the scoped Profit CSS files. The
  shop selector is `apps/fe/js/components/ShopTreePicker.js`: open state is a
  fixed portal so it cannot be clipped by the filter container.
- Default KPI channel is reconciled marketplace revenue. `Bán Ngoài Sàn` is a
  separate channel; it joins the KPI only when the operator selects `Tất cả
  kênh`.

## 4. Main Runtime Owners

| Domain | Owner files |
|---|---|
| Order / OMS | `apps/worker-api/src/routes/orders/*`, `apps/worker-api/src/core/orders/*` |
| Product Core | `apps/worker-api/src/routes/product-core/index.js`, `apps/worker-api/src/core/products/*` |
| Website Product Root | `apps/worker-api/src/core/products/website-publication/*`, `/api/site-admin/website-products/*` |
| Purchase / Warehouse | `apps/worker-api/src/routes/purchase/index.js`, `apps/worker-api/src/core/purchase/*` |
| Core read endpoints | `apps/worker-api/src/routes/core-data/index.js` |
| Marketplace promotions | `apps/worker-api/src/routes/discounts/*` |
| ADS | `apps/worker-api/src/routes/ads/*`, `apps/worker-api/src/core/ads/*` |
| Reports | `apps/worker-api/src/routes/reports/index.js`, python report runners |
| Packing/order evidence | Main D1 `packing_videos` metadata + `apps/worker-api/src/core/operations/evidence-storage-bindings.js` + R2 `huyvan-evidence` |
| Chat | `apps/chat-worker-api/src/index.js`, `apps/chat-worker-api/src/routes/*`, `apps/chat-worker-api/src/core/*` |
| Facebook CRM bridge | `apps/worker-api/src/routes/external/index.js`, `apps/worker-api/src/core/external/*` |
| Public website catalog | `GET /api/core/products/public-catalog`, `GET /api/core/products/public-catalog/:id` |
| Public website catalog overrides | `apps/worker-api/src/core/products/public-site-catalog-overrides.js`, `/api/site-admin/product-overrides` |
| Public website reviews | `GET /api/core/products/public-catalog/:id/reviews`, `apps/worker-api/src/core/products/public-site-review-core.js` |

Public storefront ownership:

- Website repo/deploy stays separate from analytics, but owns no product/order/inventory database.
- Product, price, stock, image, and status read from Product/Warehouse Core public catalog.
- Public catalog groups SKU rows into customer-facing products before website render. Group key priority is model code such as `K142`, then duplicate normalized SKU, then duplicate normalized product name, then platform listing id. Compact same-number `K/H` codes resolve to one root model; ambiguous multi-code SKUs stay as `sku:` groups unless an active `public_catalog_overrides` row maps the detected group to a curated `root_key`/title. Legacy SKU/detail ids still resolve to the parent public group and preselect the requested variant when possible.
- Public catalog overrides are Product/Warehouse Core metadata, not UI-only patches. Admin API `/api/site-admin/product-overrides` may list/upsert per-group title/slug/status overrides using `site_content.read/write`; v1 intentionally rejects cross-group root merge with `PUBLIC_CATALOG_CROSS_ROOT_NOT_READY` until pagination-aware merge is built. Storefront/UI must continue reading the normalized public catalog projection and must not mutate marketplace rows directly.
- Website Admin now exposes the per-group override flow in the `Sản phẩm website` tab on `/pages/site-content.html`: search the public catalog by title/SKU/model code, select a detected group, review image/variant/sold/rating/review metrics, then edit title/slug/status. The UI sends `group_key` only and never invents `root_key`; it is a metadata editor over Product/Warehouse Core, not a second product source.
- Public catalog filters default/empty placeholder variants such as `Mac dinh/default` when a product group has real variants; storefront UI must not re-add or hide those placeholders locally. Product titles also strip default suffixes in Core before public render.
- Shared storefront card UI owner is `E:\ShopHuyVan\website\apps\fe\src\lib\product-card.js`; homepage and category must use this renderer for image fallback, price range, variant badges, skeleton, empty, and error states.
- Homepage/category storefront cards use the shared square media baseline. Category hero must use a CSS fallback and only apply an admin banner image when one exists; do not point the public page to a fake/default cover image that can break.
- Product detail has one bottom action bar owner in `product.html`; Zalo order message binding is owned by `apps/fe/src/lib/zalo-order.js`. Runtime-injected duplicate CTA bars and checkout redirects are not part of the active PDP flow.
- PDP variant modal visibility is owned by `body.variant-modal-open`; while the modal is open the bottom action bar is hidden by CSS. Do not mutate the bottom bar inline from PDP JS.
- PDP must not inject an extra floating cart button because header cart and bottom actions already cover that flow and the floating button overlaps mobile variants.
- Cart is browser-local. Website checkout/order write is disabled; customer submits the prepared request through Zalo.
- Old website auth/admin/flash-pricing Worker paths are not part of the active storefront runtime.
- Marketplace sold-count and review/rating are part of the public catalog read-model contract. They must enter Product/Warehouse Core through official marketplace/API sync or approved fallback first; the website only renders normalized fields such as `sold`, `sold_count`, `rating_avg`, `rating_count`, and `review_count`.
- Customer review text, review images, and review videos for the public website must enter `marketplace_product_reviews` through Review Core first, then be exposed only through the public review projection `GET /api/core/products/public-catalog/:id/reviews`. This projection masks buyer names, filters hidden/private/spam statuses, strips phone/link patterns, returns only safe media URLs, and must not expose `raw_data`, `order_id`, full buyer names, or internal seller fields.
- Homepage/category list calls should use public catalog compact mode (`compact=1`, `view=home|list|metrics`) so card grids do not pull heavy description/detail payloads. Detail pages may call `public-catalog/:id` for the full product payload.
- PDP detail pages must preserve the real Core gallery and real `video_url/videos`; do not collapse detail media to one image. Public catalog separates original product gallery images from marketplace variation thumbnails, keeps one representative image per merged public variant, and exposes `description_images/detail_images` from the original product gallery for landing-style description media. Storefront UI must not re-add all shop thumbnails into the description fallback. Do not fake review images or video.
- PDP review UI in the website repo is owned by `apps/fe/src/lib/pdp-reviews-summary.js` and `apps/fe/product.html`. It may show an aggregate rating even when detailed public reviews are missing, but detailed review cards/media must come only from the public review endpoint and must show the source note that data is aggregated from marketplaces.

### Product Core DNA autoflow snapshot

- Approved `Visual DNA` insert la trigger canonical de Product Core fan-out AI jobs cho `usage`, `compatibility`, `safety_warning`, `faq`, `troubleshooting`.
- `installation` va `wiring_diagram` van di lane `syncApprovedVisualDnaBundle()` approved-verbatim, khong chuyen sang AI paraphrase.
- Product Knowledge lineage canonical hien tai:
  - `source_visual_dna_id`
  - `source_dna_version`
  - `is_stale`
  - `stale_reason`
- Bang tracking canonical cho lane nay la `product_dna_knowledge_sync_state`; UI/worker khac chi doc lai Product Core, khong tu tao DNA sync state rieng.
- Product Knowledge query/read owner is `apps/worker-api/src/core/products/product-knowledge-query-core.js`; routes must pass canonical/search/source/quality/attention filters into this Core module and must not reimplement Product Knowledge filtering in route/UI code.

## 5. Shop Capability Map

| Shop | Platform | Mode |
|---|---|---|
| `chihuy1984` | Shopee | official API |
| `chihuy2309` | Shopee | official API |
| `phambich2312` | Shopee | official API |
| `kinhdoanhonlinegiasoc@gmail.com` | Lazada | official API |
| `khogiadungcona` | Shopee | Seller Center fallback |
| `0909128999` | TikTok | browser-helper/manual |

Chat va OMS phai ton trong mode nay; khong duoc doi nhan sai lane.

## 6. UI Shell Snapshot

- Shared workspace shell:
  - `apps/fe/css/theme/shv-workspace-shell.css`
  - `apps/fe/layout/sidebar.html`
  - `apps/fe/layout/shell-loader.js`
  - Growth nav canonical keys: `ads`, `promotions`, `dashboard-video`, `cctv-packing`, `cctv-ghi-hinh`, `video-packing`, `scan-qr`
  - Sidebar video structure: top-level `Trung tam video` mo `dashboard_video.html`; tree `CCTV` la menu cha toggle owner key `cctv-packing`, submenu gom `Ghi hinh` (`cctv_packing.html`), `Video dong goi` (`video_dong_goi.html`), `Quet ma QR` (`scan-qr.html`)
  - Standalone video pages `dashboard_video.html` va `video_dong_goi.html` dung chung dark owner `apps/fe/css/video/video-dark-owner.css`; khong de light bundle video cu chay don le.
  - Latest production verify for video tree: `E:\ShopHuyVan\runtime\ui-verification\20260701-sidebar-cctv-tree-055340a8\summary.json`
- Product shell:
  - `apps/fe/css/product-ui/product-shell.css`
  - `apps/fe/css/product-ui/product-hardening.css`
- Shared shell pages dang song:
  - `ads.html`, `promotions.html`, `profit-dashboard.html`, `report-upload.html`
  - `admin-products.html`, `sku.html`, `product-knowledge.html`
  - `chat-cskh.html`, `dashboard_video.html`
  - Shared shell sidebar da dang ky duong vao `dashboard_video.html`, `cctv_packing.html`, `video_dong_goi.html` va `scan-qr.html`; `dashboard_video.html` da migrate full shared shell trong static deploy `49f0d925-3ece-4eae-9db1-32f1ae52182f`, cac page CCTV con lai van la runtime page rieng cho toi khi duoc migrate rieng.
- Deleted legacy dashboard CSS bundle after caller audit:
  - `apps/fe/css/dashboard/dashboard.css`
  - `apps/fe/css/dashboard/base-income.css`
  - `apps/fe/css/dashboard/ads-controls.css`
  - `apps/fe/css/dashboard/shared-controls.css`
  - `apps/fe/css/dashboard/marketplace-mobile.css`
  - `apps/fe/css/dashboard/chat-shell.css`
  - `apps/fe/css/dashboard/chat-thread.css`
  - `apps/fe/css/dashboard/chat-standalone-page.css`
- Deleted old UI lanes after caller audit:
  - `promotions-list.html`
  - `flash-auto.html`
  - `chat-zalo.html`
  - `reviews.html`
  - `shopee-review.html`
  - `admin-shopee-diagnostics.html`
- Deleted old CSS monoliths after caller audit:
  - `apps/fe/css/ads/ads-page.css`
  - `apps/fe/css/dashboard/promotions-page.css`
  - `apps/fe/css/flash-auto.css`
- Current canonical UI lanes:
  - `apps/fe/css/ads/{ads-core.css,ads-desktop.css,ads-mobile.css,ads-help.css}`
  - `apps/fe/css/features/profit-dashboard/{profit-dashboard-structure.css,profit-dashboard-core.css,profit-dashboard-desktop.css,profit-dashboard-mobile.css}`
  - `apps/fe/css/features/promotions/{promotions-core.css,promotions-desktop.css,promotions-mobile.css,promotions-flash-auto.css}`
  - `apps/fe/css/system/{system-core.css,system-desktop.css,system-mobile.css}`
- Zalo local canonical owner la `apps/fe/settings.html` + `chat-settings*.js`.
- `apps/fe/pages/admin-storage.html` la owner duy nhat cho export bo nho AI, cleanup va reset; khong dua 3 thao tac nay quay lai `settings.html`.

## 7. Chat Snapshot

- Chat worker route root: `/api/chat/*`
- Main chat routes dang song:
  - conversations
  - messages/send
  - sync
  - ai/suggest
  - ai-jobs
  - settings
  - browser-helper push/poll
  - product-context resolve
- AI mode dang song: `auto_send_guarded`
- `allow_auto_send=true` dang la cong tac production that; backend khong con hidden gate khoa lai sau khi da day AI.
- Update 2026-07-02: lane `Train AI noi bo` mac dinh `dung chung toan he thong`, chi mo khoa shop khi can; FE production da co them `SKU / ma san pham`, `Ten mau / ten san pham`, `Ma don mau`, va matcher se uu tien KB giong SKU truoc khi fallback ve cau dung chung.
- Màn `Train AI nội bộ` (`chat-ai-playground.html`) da la lane production de operator hoi AI, sua cau tra loi va luu day truc tiep khong can doi tin khach.
- `settings.html` da doi sang wording van hanh that cho auto-reply: option va ghi chu hien ro `Tự trả lời khi đủ điều kiện`, `Chỉ soạn nháp để nhân viên xem lại`, va bo nho AI khong con huong "chi goi y".
- Zalo canonical lane: `local helper / ZCA sidecar -> Chat Worker`; khong dung official adapter cua Chat Worker.
- Zalo local canonical owner van la `apps/fe/settings.html` + `apps/fe/js/dashboard/chat-settings*.js`.
- `settings.html` chi con owner cho Chat/AI/kênh chat/thông báo; `admin-users.html`, `admin-storage.html`, `customer-database.html` va `admin-purchase.html` da chuyen vao shared shell toi.

## 8. External Facebook CRM Snapshot

- External API root: `/api/external/*`
- Current groups:
  - product list/detail/price/full Shopee product
  - inventory check/reserve/cancel/commit
  - create Facebook order + order lookup
  - webhook test + delivery logs
- Nguon du lieu van la Product/Warehouse/Order Core; CRM khong duoc tao source data rieng.

## 9. Current Priority Map

- Da deploy va verify:
  - Profit Dashboard UI
  - Report Upload UI
  - Storefront stock filter + SKU grouping
  - Annual Finance de-duplicate + income parser
  - D1 domain split (ADS_DB, REVIEW_DB, LOG_DB)
- Can verify con:
  - Annual Finance desktop overflow — visual verify 3 breakpoint can Chrome session co dang nhap
  - SKU editor 3-field — visual verify 3 breakpoint, khong confirm de tranh ghi data that
  - Website content admin — can kiem luong da dang nhap
- Can audit tiep:
  - Shopee report profile `khogiadungcona` can operator xac minh mat khau report
- Can giu on dinh:
  - docs canonical khong append lich su dai; dua history vao changelog/handoff
  - non-shell utility pages con caller runtime chua du dieu kien xoa: `dashboard_video`, `cctv_packing`, `video_dong_goi`, `import-orders`, `product-detail`, `scan-qr`, `cost-settings`
  - old D1 rollback hold; chi xoa sau explicit operator confirmation
