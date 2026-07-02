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

- Promotions owner da tach khoi ADS:
  - `ads.html` la lane ADS quyet dinh
  - `promotions.html` la lane khuyen mai san
- Reports lane van co owner rieng:
  - UI/page trong repo
  - download that bang python/browser automation
- TikTok OMS/order lane hien la manual/helper; khong duoc viet docs nhu official API lane.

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
