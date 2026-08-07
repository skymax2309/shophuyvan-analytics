# Marketplace API

## 1. Endpoint-First Rule

- Shop co API phai di Open Platform/API truoc.
- Chi duoc ghi `endpoint_not_available` sau khi da kiem official docs.
- Khong duoc tu fallback Seller Center/browser cho shop API khi chua chung minh endpoint khong ton tai.
- Read/write that phai qua: preview -> approval -> live-write -> readback -> action log -> Core writeback.

## 2. Current Shop Map

| Shop | Platform | Mode |
|---|---|---|
| `chihuy1984` | Shopee | official API |
| `chihuy2309` | Shopee | official API |
| `phambich2312` | Shopee | official API |
| `kinhdoanhonlinegiasoc@gmail.com` | Lazada | official API |
| `khogiadungcona` | Shopee | Seller Center fallback |
| `0909128999` | TikTok | browser-helper/manual |

## 3. Canonical Route Owners

| Domain | Owner |
|---|---|
| Shopee/Lazada sync | `apps/worker-api/src/routes/api-sync/*` |
| Promotions / vouchers / flash sale | `apps/worker-api/src/routes/discounts/*` |
| ADS | `apps/worker-api/src/routes/ads/*`, `apps/worker-api/src/core/ads/*` |
| Labels / logistics | `apps/worker-api/src/routes/labels/*`, `apps/worker-api/src/routes/logistics/*` |
| Reports | `apps/worker-api/src/routes/reports/index.js` + python runner |
| Reviews | `apps/worker-api/src/routes/reviews/*` |
| Product publish preview/write | `apps/worker-api/src/routes/products/*`, `apps/worker-api/src/core/products/shopee-write-*` |

## 4. Current Runtime Notes

- Shopee Finance report import repair (2026-08-07):
  - Shopee API shop ownership is unchanged. This lane imports the existing Seller Center income document into Finance Core; it does not call a marketplace write endpoint or use another shop as fallback.
  - Direct XLSX and outer ZIP bundles are parsed from the inner `Income.*.xlsx` `Summary` sheet. Stored `gross_revenue` is Shopee net revenue plus refund, while `refund_amount`, `fee_total`, `tax_total`, and `total_payout` remain separate normalized fields.
  - `/api/upload-report` now rejects an unmatched Shopee income workbook with `422 income_parser_not_matched`. Production `/api/reports` readback confirms the repaired July rows for `chihuy1984`, `chihuy2309`, and `phambich2312`.
  - Endpoint checked/used: internal report upload and report readback only. Marketplace endpoint permission/token: unchanged. Marketplace fallback/live-write: none.

- Shopee Product/Warehouse price pull (2026-07-27):
  - The official Product API read path `POST /api/products/sync-api-products` now completes its existing listing/model pull before writing the selected price only into Product/Warehouse Core. It never calls a Shopee price-write endpoint.
  - Eligible source is strictly `product_variations` with `platform=shopee`, `map_status=MAPPED`, and a shop currently reported `api_active` with Product sync support. `khogiadungcona` remains a distinct no-API/Seller Center reference and is excluded from price selection.
  - Endpoints used: `/api/v2/product/get_item_list`, `/api/v2/product/get_item_base_info`, and `/api/v2/product/get_model_list`; current price is the active promotion price when positive, otherwise the original price. Price source metadata is saved in `products` for audit/readback.
  - Live pull completed for `chihuy1984`, `chihuy2309`, and `phambich2312` across all returned pages. Endpoint permission/token status: no remaining error on final per-shop pages. Fallback: none.
- Product Content Editor internal-draft lane (2026-07-26):
  - Source read is Product/Warehouse Core: `marketplace_product_knowledge`
    first, then synchronized `product_variations`; UI does not derive its
    own listing content.
  - Operator edits use the internal routes
    `/api/products/marketplace-content*` and R2 prefix
    `product-content-drafts/v1/`. This phase does **not** call a Shopee,
    Lazada, or TikTok write endpoint and does not use a Seller Center
    fallback.
  - Endpoint checked/used: internal draft read/save/image reader. Marketplace
    write endpoint: intentionally not invoked; an explicit preview,
    confirmation, endpoint permission check, live-write readback, and action
    log are required before any later publish phase.
  - Product Update UI correction keeps this lane at marketplace listing level:
    the editor only drafts listing title, images, and description. SKU,
    variation, price, and stock changes remain owned by their separate Product
    Core workflows. No new marketplace endpoint, seller-center fallback, or
    live-write capability was introduced by the UI correction.
- Website publication source lane 2026-07-11:
  - `chihuy1984` Shopee official-API Product Knowledge/listing snapshots are the canonical content source for website Product Roots; Product/Warehouse Core remains owner before any website read.
  - Production source-link state after one controlled K185 merge is `69 linked / 24 ambiguous / 118 pending`. Ambiguous/pending links are fail-closed and require operator preview/confirmation.
  - No Shopee listing update/publish endpoint was called. Website title/description/media/category/status overrides never write back to Shopee, Lazada, or TikTok.
  - Endpoint checked/used: existing Shopee API-synced Product Knowledge snapshots plus internal `/api/site-admin/website-products/*`. Missing permission: none. Seller Center fallback: none.
- Promotions owner da tach khoi ADS:
  - `ads.html` la lane ADS quyet dinh
  - `promotions.html` la lane khuyen mai san
- Reports lane van co owner rieng:
  - UI/page trong repo
  - download that bang python/browser automation
  - Worker route `/api/reports/backfill-run` is restored as of 2026-07-09 under `apps/worker-api/src/routes/reports/index.js`; default backfill scans completed months only and detects existing report jobs.
  - Local automation treats missing monthly report files as `completed_no_change`/no-op when the seller center has no report file for that month, so the dashboard must not count that case as a failed report sync.
- Order/status API lane 2026-07-09:
  - Shopee API shops use Worker/Open Platform status sync via `/api/orders/sync-api-status`; status sync writes `last_status_sync_at/status/error`, preserves raw marketplace logistics status, and may fetch tracking number without full timeline.
  - Shop API lanes must not use Seller Center fallback. TikTok and Shopee no-API lanes remain separate visible/headful browser-helper paths.
- TikTok OMS/order lane hien la manual/helper; khong duoc viet docs nhu official API lane.
- Public storefront sold/review metrics:
  - Shopee official docs checked: `/api/v2/product/get_item_extra_info` for `sale_count/comment_count/rating_star` style product metrics and `/api/v2/product/get_comment` for review/comment sync.
  - Lazada official docs checked: `/review/seller/list/v2` for seller/product review list.
  - Active implementation uses existing API-synced Core data in `marketplace_product_catalog_snapshots` and `marketplace_product_reviews`; public website only reads normalized fields from `GET /api/core/products/public-catalog`.
  - No Seller Center fallback and no marketplace live-write were used for this storefront metrics phase.
- Public storefront review text/image endpoint status checked 2026-07-09:
  - Shopee: official `product/get_comment` exists and can be used for review/comment sync on API shops if token scope permits. Implementation must verify response fields for media/image payload before exposing customer images on website.
  - Lazada: official `/review/seller/list/v2` exists and docs expose `review_images`, seller reply, and create time fields; review image sync is feasible for the Lazada API shop if token scope permits.
  - TikTok: official doc found is Research API `Query TikTok Shop Reviews` with text/rating fields and EU/research-scope constraints. No connected TikTok seller review-image endpoint was confirmed in this check.
  - Required implementation path: marketplace API/import -> Product/Warehouse Review Core -> sanitized/deduped public review read-model -> storefront. Do not parse storefront UI or expose raw marketplace payload directly.
- Public storefront customer review/media projection implemented 2026-07-09:
  - Public endpoint: `GET /api/core/products/public-catalog/:id/reviews` owned by `apps/worker-api/src/core/products/public-site-review-core.js` and routed from `apps/worker-api/src/routes/core-data/index.js`.
  - Source table: `marketplace_product_reviews` populated by Review Core. The public endpoint masks buyer names, filters hidden/private/spam statuses, removes phone/link patterns from review text, limits media to safe http/https URLs, and excludes `raw_data`, `order_id`, full `buyer_name`, and internal seller fields.
  - Website owner: `E:\WEB\website shop huy van\shophuyvan\apps\fe\src\lib\pdp-reviews-summary.js`; PDP only renders public projection data and shows a marketplace aggregation note.
  - Production readback: K059 returned 1 Shopee review with 2 images and 1 video; K148 returned no public detailed review yet, so the website shows an honest waiting state.
  - Review Core coverage hardening completed 2026-07-10: `/api/reviews/*` is permission-gated, Shopee/Lazada sync is bounded and rate-limit aware, and `review_sync_coverage_cursor` rotates stale catalog items so the same top products are not requested forever. Worker cron runs one bounded review batch before the other realtime jobs and writes only normalized review rows plus cursor metadata.
  - Production status: Lazada cron coverage is active and has saved review rows; Shopee cron coverage is active with no API errors in the first observed batches, but those batches returned no detail rows. K148 still has aggregate metrics but no detailed public row, so the website correctly keeps the empty state until a later cursor batch returns real text/media.
  - Remaining: TikTok seller review-image endpoint is still not confirmed, and shops without official API remain manual/import-only. Do not scrape storefront UI or use Seller Center fallback for API shops without endpoint proof.
- Public review sync readback updated 2026-07-10:
  - Shopee official parser now reads the current `product/get_comment` response field `response.item_comment_list`, including nested `media.image_url_list` and `media.video_url_list`, before writing normalized rows into Review Core.
  - Current D1 normalized coverage: `chihuy1984` 403 rows / 87 with media, `chihuy2309` 1112 / 305, `phambich2312` 299 / 55, and Lazada `kinhdoanhonlinegiasoc@gmail.com` 6 / 1. Coverage is bounded and cursor-based; it is not a claim that every catalog item has been fetched yet.
  - Public product identity now canonicalizes H/K model aliases to one `model:K<number>` group. Review lookup uses that canonical product and does not duplicate reviews for H and K aliases.
  - Production Worker version for this read-model fix: `01d5edbf-ed99-4579-baf5-e73d8d7465b5`. D1 cleanup remains a separate read-only audit and approval phase.

## 5. Live-Write Guards

- Shopee live write phai ton tai global guard nhu `SHOPEE_LIVE_WRITE_ENABLED`.
- ADS phai ghi `ads_action_logs` va readback sau action.
- Promotions phai giu preview/apply queue, khong bo qua phe duyet.
- Khong mo delete/archive destructive cho campaign/promotion neu chua co sample an toan va readback rieng.

## 6. Compatibility Shims

Nhung path cu sau day da doi sang doc nay:

- `docs/marketplace-endpoint-master-checklist.md`
- `docs/marketplace-endpoint-progress.md`

Khong ghi trang thai moi vao 2 file shim.

## 7. Open Items

- Tiep tuc giu doc nay o muc "state + owner + guard", khong append lich su API dai.
- Neu them live-write module moi, cap nhat bang owner route va guard, khong dua rollout log cu vao day.
