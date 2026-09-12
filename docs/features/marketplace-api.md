# Marketplace API

Cap nhat: `2026-08-13`

## 1. Endpoint-First Rule

- Shop co API phai di Open Platform/API truoc.
- Chi duoc ghi `endpoint_not_available` sau khi da kiem official docs.
- Khong tu fallback Seller Center/browser cho shop API khi chua chung minh endpoint khong ton tai.
- Read/write that phai di qua: preview -> approval -> live-write -> readback -> action log -> Core writeback.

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

## 4. Current State per Domain

### Shopee Finance report import

- `ShopeeIncomeParser` doc direct XLSX va outer ZIP bundle (inner `Income.*.xlsx` Summary sheet).
- Stored `gross_revenue` = Shopee net + refund; `refund_amount`, `fee_total`, `tax_total`, `total_payout` la cac truong rieng.
- `/api/upload-report` tra `422 income_parser_not_matched` khi workbook khong khop.
- July income PDFs (`chihuy1984`, `chihuy2309`, `phambich2312`) da restore vao R2; production readback pass.

### Shopee price pull

- `POST /api/products/sync-api-products` pull listing/model truoc, chi ghi price vao Product/Warehouse Core. Khong goi Shopee price-write endpoint.
- Eligible: `product_variations` co `platform=shopee`, `map_status=MAPPED`, shop `api_active`. `khogiadungcona` bi loai tru.
- Endpoints dung: `get_item_list`, `get_item_base_info`, `get_model_list`. Price = active promotion price khi > 0, otherwise original price.

### Product stock snapshot

- Shopee official API doc qua `product/get_item_list`, `product/get_item_base_info`, `product/get_model_list`; Lazada official API doc qua product listing/SKU quantity adapter hien hanh.
- Ingestion phai giu ca variant ton `0`/am de Product Core ghi de snapshot cu. Loc “chi con hang” chi duoc dat o read-model danh sach, khong dat truoc writeback.
- Payload canonical vao `/api/sync-variations` dung `include_out_of_stock=true`. Python fallback shop khong API cung giu ton `0`; khong duoc gan nhan API sync.
- Endpoint da kiem/da dung: Shopee + Lazada product read endpoints hien hanh. Khong co endpoint moi, khong marketplace live-write, khong thieu quyen trong thay doi code local nay. Production resync/readback dang cho deploy.

### Product content editor

- Source: `marketplace_product_knowledge` -> `product_variations`; UI khong tu tinh.
- Operator edits: `/api/products/marketplace-content*`, R2 prefix `product-content-drafts/v1/`.
- Chua goi Shopee/Lazada/TikTok write endpoint; can preview + confirmation + endpoint permission check + live-write readback + action log truoc khi publish.
- Editor chi draft listing title/images/description. SKU/variation/price/stock la cac workflow rieng.

### Status sync

- Shopee API shops: `/api/orders/sync-api-status` voi Open Platform. Ghi `last_status_sync_at/status/error`, preserve raw marketplace logistics, co the fetch tracking khong can full timeline.
- No-API: TikTok va `khogiadungcona` dung browser-helper path rieng; khong fallback Seller Center cho API shops.

### Reviews

- Public endpoint: `GET /api/core/products/public-catalog/:id/reviews`, owner `public-site-review-core.js`.
- Source: `marketplace_product_reviews` qua Review Core. Endpoint mask buyer name, filter hidden/private/spam, strip phone/link pattern, chi tra safe media URLs.
- Website owner: `pdp-reviews-summary.js`; khong expose `raw_data`, `order_id`, `buyer_name`, internal seller fields.
- Coverage cursor `review_sync_coverage_cursor` rotate stale catalog items; cron chay mot bounded batch truoc cac realtime jobs.
- TikTok seller review-image endpoint: chua confirm; khong scrape storefront hoac Seller Center.
- Normalized D1 review count (last verified 2026-07-10): `chihuy1984` 403 rows / 87 with media, `chihuy2309` 1112 / 305, `phambich2312` 299 / 55, Lazada 6 / 1. Coverage la cursor-based, khong phai full-catalog.

### Reports backfill

- Route `/api/reports/backfill-run` restored; default scan completed months only, detect existing report jobs.
- Missing monthly report la `completed_no_change`/no-op khi Seller Center khong co file do thang; khong count la failed report sync.

### Website publication source

- `chihuy1984` Shopee API-synced Product Knowledge/listing la canonical content source cho website Product Roots.
- Production source-link state (verified 2026-07-11): `69 linked / 24 ambiguous / 118 pending`. Ambiguous/pending fail-closed, can operator preview/confirm.
- No Shopee listing update/publish endpoint duoc goi; website override khong write back ve Shopee/Lazada/TikTok.

### Public catalog / storefront review metrics

- Storefront chi doc normalized fields tu `GET /api/core/products/public-catalog`.
- Sold/review metrics di vao `marketplace_product_catalog_snapshots` va `marketplace_product_reviews` qua API/import truoc; storefront khong scrape.
- Review identity canonical: H/K model aliases gom thanh `model:K<number>` group.

## 5. Live-Write Guards

- Shopee live write phai co global guard `SHOPEE_LIVE_WRITE_ENABLED`.
- ADS phai ghi `ads_action_logs` va readback sau action.
- Promotions phai giu preview/apply queue, khong bo qua phe duyet.
- Khong mo delete/archive destructive cho campaign/promotion neu chua co sample an toan va readback rieng.

## 6. Compatibility Shims

- `docs/marketplace-endpoint-master-checklist.md` → doc nay
- `docs/marketplace-endpoint-progress.md` → doc nay

Khong ghi trang thai moi vao hai file shim.

## 7. Open Items

- TikTok seller review-image endpoint: chua confirm; can doc official docs truoc khi implement.
- `24 ambiguous + 118 pending` source link cua `chihuy1984`: khong batch merge suy doan; xu ly tung link qua operator preview/confirm.
- Giu doc nay o muc state + owner + guard; khong append log rollout dai.
