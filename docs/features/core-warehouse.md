# Core / Warehouse

## 1. Core Rule

```text
Thieu gi thi dua vao Warehouse/Core truoc.
Man hinh chi doc read-model.
Khong va UI, khong tao source du lieu thu hai.
```

## 2. Canonical Write Paths

| Domain | Write owner |
|---|---|
| Product / Product Knowledge / Visual DNA | `apps/worker-api/src/routes/product-core/index.js`, `apps/worker-api/src/core/products/*` |
| Purchase / landed cost / logistics profile | `apps/worker-api/src/routes/purchase/index.js`, `apps/worker-api/src/core/purchase/purchase-core.js` |
| OMS / order / status / finance source | `apps/worker-api/src/routes/orders/*`, `apps/worker-api/src/core/orders/*` |
| Core read endpoints | `apps/worker-api/src/routes/core-data/index.js` |
| External CRM read/write through core | `apps/worker-api/src/routes/external/index.js`, `apps/worker-api/src/core/external/*` |

Operational storage boundaries: business Warehouse/Order/Finance state remains in main `DB`; ADS history uses `ADS_DB`; Review Core uses `REVIEW_DB`; append-only audit/webhook/API delivery evidence uses `LOG_DB` and heavy archived payloads use `LOG_R2`. Stateful `jobs` and `marketplace_push_sync_queue` remain in main DB until an explicit drain/reconciliation cutover is complete.

### 2A. Website Product Root

- Owner: `apps/worker-api/src/core/products/website-publication/*`.
- Route owner: `apps/worker-api/src/routes/site/website-publication.js` under `/api/site-admin/website-products/*`.
- Flow: marketplace listing/source snapshot -> exact Warehouse SKU membership -> commercial Product Root -> website profile/read-model -> `shophuyvan.vn`.
- Warehouse fields (`sku`, stock, cost, combo, marketplace mapping) remain immutable from website editing. Website profile owns title/description/media/category/slug/publication state only.
- Operational SKU identity is exact case-sensitive. Do not uppercase the stored/membership key. Same-number `K/H` aliases are a commercial-root rule, not permission to collapse distinct Warehouse rows.
- Cross-root grouping is preview + explicit confirm only. The merge Core must keep version/source/member guards, audit snapshot, conditional lock, and no-auto-publish behavior.
- `catalog_mode=shadow` remains the production gate until ambiguous/pending source links and stock/content quality gates are reviewed.

## 3. Canonical Read Paths

- OMS and Chat order context:
  - `/api/core/orders/:orderId`
  - `/api/core/orders/:orderId/chat-target`
  - `/api/core/orders/by-conversation/:conversationId`
- Product search/read:
  - `/api/core/products/search`
  - `/api/core/products/by-sku/:sku`
- Shop summary:
  - `/api/core/shops`
  - `/api/core/shops/:shopId/summary`

## 4. Shop Source Resolver

`apps/worker-api/src/core/orders/order-data-source-resolver.js` la source of truth cho mode:

- Shopee API: `chihuy1984`, `chihuy2309`, `phambich2312`
- Lazada API: `kinhdoanhonlinegiasoc@gmail.com`
- Shopee Seller Center fallback: `khogiadungcona`
- TikTok manual/helper: `0909128999`

Neu doc/UI nao hien sai nhan `API` / `Seller Center` / `Manual`, sua tu resolver hoac read-model, khong sua label rieng trong page.

## 5. Purchase Core Notes

- Purchase owner: `apps/worker-api/src/routes/purchase/index.js`
- Cac lane dang song:
  - settings
  - read-model
  - import preview/confirm
  - manual preview/confirm
  - batch item edit
  - logistics profile
  - revisions
  - export

## 6. Compatibility Shims

Nhung path cu duoi day khong con la canonical doc, nhung van duoc giu lam shim vi guard/skill cu:

- `docs/warehouse-core-map.md`
- `docs/core-data-map.md`
- `docs/shop-order-product-core-plan.md`

## 7. Open Items

- Giu current-state ngan; neu co them log verify dai thi dua vao changelog, khong dua tro lai doc core.
- Tiep tuc xu ly thu cong `24` source link ambiguous va `118` pending cua `chihuy1984`; khong batch merge theo SKU/model suy doan.
- Chi xem xet chuyen public catalog khoi `shadow` sau khi read-model loc ton kho > 0, source link, noi dung/media, va conflict deu pass.
