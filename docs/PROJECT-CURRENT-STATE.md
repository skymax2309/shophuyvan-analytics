# PROJECT CURRENT STATE

Cap nhat: `2026-07-06`

File nay chi giu trang thai dang song. Lich su chi tiet nam trong
`docs/changelog.md` va `docs/handoff/`.

## 1. Current Checkpoint

- Phase 11 repository cleanup da hoan tat cho cac nhom code Chat, Product,
  Order/Finance/Report, Video UI, ADS archive, D1 retention va R2/evidence.
- Cac commit code da chot:
  - `a8f14f3` - Chat Core sync/channel settings va retire WhatsApp runtime.
  - `ca9a902` - Product AI knowledge grouping/fan-out va Product/SKU workspace.
  - `f80c71a` - Order/Finance/Report, TikTok PII lock va tach Order read-model.
  - `639dd07` - Video dashboard dung shared workspace shell.
  - `a5097c5` - ADS archive Worker, D1 retention/capacity va R2/evidence.
- `apps/worker-api/src/core/orders/read-core.js` da duoc tach khoi label state:
  - `read-core.js`: `26477` bytes.
  - `read-label-core.js`: `12257` bytes.
  - Khong co file JS/TS/Python/Worker da sua vuot `30KB`.
- Cleanup classification:
  - KEEP-CORE: tat ca Core/read-model/runtime dang song trong cac commit tren.
  - KEEP-WRAPPER: khong them wrapper moi.
  - DEPRECATE: khong them lane deprecated moi.
  - DELETE: WhatsApp Worker adapter, WhatsApp Settings JS va owner CSS Settings
    don file cu. Caller audit repo + Python automation khong con runtime caller.
- Khong xoa Cloudflare resource, Chrome profile, queue dang cho, hay du lieu that.

## 2. Production Surfaces

| Surface | Owner | Runtime |
|---|---|---|
| Static FE | `apps/fe` | `https://shophuyvan-analytics.nghiemchihuy.workers.dev` |
| Main Worker API | `apps/worker-api` | `https://huyvan-worker-api.nghiemchihuy.workers.dev` |
| Chat Worker | `apps/chat-worker-api` | Worker `shophuyvan-chat-api` |
| ADS Archive Worker | `apps/ads-archive-worker` | Worker `shv-ads-archive-api` |
| Python automation | `E:\shophuyvan-python-automation\oms_python` | local visible/headful runtime |
| Runtime artifacts | `E:\shophuyvan-runtime` | backups, logs, screenshots, verification |

## 3. Main D1 Current State

- Main Worker production binding `env.DB`:
  - Name: `huyvan-analytics-db-cleanrepack-20260705`
  - UUID: `43063e62-f7f6-441a-80f9-c9d154ce75c2`
- Main Worker production version after switchover:
  `b001f924-a1fa-4a38-8c67-7bf41496f55d`.
- Live measurement at `2026-07-06 00:27 ICT`:
  - Size: `209289216` bytes.
  - Usage: `41.86%` of configured 500 MB Free per-database limit.
  - Remaining: `290710784` bytes.
  - Status: `ok`, below the requested `300 MB` safety target.
- Production readback:
  - `/api/orders?limit=1`: `200`, source `orders_v2_core_runtime`.
  - `/api/core/shops`: `200`.
  - `/api/core/health`: `200`.
  - `/api/orders/badges?fresh=1`: `200`, source `orders_v2_badge_queries`.
  - `/api/orders/debug-status`: `200`.
  - `/api/maintenance/d1-capacity-status` without token: expected `401`.
- Rollback hold:
  - Old D1 `huyvan-analytics-db`,
    UUID `60d0148f-9133-44a8-ad2f-da4d750995f6`, remains intact.
  - Partial target `huyvan-analytics-db-repack-20260705`,
    UUID `d6dcd3d8-e0cc-4dfd-8037-af3a2228a4d2`, remains intact.
  - Khong xoa hai resource nay neu chua co operator confirmation ro rang.
- Rollback action: doi `apps/worker-api/wrangler.toml` `env.DB` ve old UUID,
  dry-run, deploy Main Worker, roi verify Core/order endpoints.

## 4. Storage Ownership

| Data | Canonical owner |
|---|---|
| Warehouse/Order/Finance active truth | Main D1 `env.DB` |
| Chat conversation/message | Chat D1 `shophuyvan-chat-db` |
| Chat attachment | Chat R2 `shophuyvan-chat-files` |
| Main logs/archive metadata | `LOG_DB` = `huyvan-logs-db` |
| Main logs/raw archive objects | `LOG_R2` = `huyvan-logs` |
| Packing/order evidence | `EVIDENCE_R2` = `huyvan-evidence` |
| Legacy primary objects | `STORAGE` = `huyvan-storage` |
| ADS long-term index | ADS D1 `huyvan-ads-index-db` |
| ADS long-term objects | ADS R2 `huyvan-ads-archive` |

Storage rules:

- Main D1 chi giu active Core/read-model/pointer can cho van hanh.
- ADS raw/history du tuoi phai archive truoc khi compact Main D1.
- Packing video object moi di `evidence/packing_videos/*` vao `EVIDENCE_R2`.
- Runtime artifact khong duoc dua vao repo.
- Khong co direct cross-account D1 binding; cross-account ADS dung signed HMAC API,
  idempotency va readback.

## 5. Retention Current State

- Daily/default D1 retention dang gom ADS raw cu, terminal push queue,
  webhook/history payload va cac lane log da co archive-before-delete/compact.
- ADS campaign raw default retention: `30` ngay.
- ADS hourly raw default retention: `30` ngay.
- Khong ha ADS retention xuong `14` ngay neu chua co phase/risk approval rieng.
- Packing video retention: object + metadata theo owner bucket, co binding guard.
- Dry-run khong duoc ghi R2, sua D1, hay tao audit schema.
- Cleanup production phai backup/readback, batch toi da `500` row va doi chieu count.

## 6. Core Ownership

| Domain | Canonical owner |
|---|---|
| Product/SKU/Knowledge/Visual DNA | `apps/worker-api/src/core/products/*`, `src/routes/product-core/*` |
| Order/OMS/status/read-model | `apps/worker-api/src/core/orders/*`, `src/routes/orders/*` |
| Finance/order analytics/report | `src/core/orders/*`, `src/routes/order-analytics/*`, `src/routes/reports/*` |
| D1/R2/ADS archive/evidence | `apps/worker-api/src/core/operations/*`, `apps/ads-archive-worker/*` |
| Chat/CSKH | `apps/chat-worker-api/src/*` |
| UI shell | `apps/fe/layout/*`, `apps/fe/css/theme/*` |
| Automation/report runner | `E:\shophuyvan-python-automation\oms_python` |

Core rule:

```text
Marketplace / import / browser helper / manual input
-> Warehouse/Core
-> UI/Chat/OMS/Dashboard/Export/CRM doc read-model
```

## 7. Shop Capability Map

| Shop | Platform | Mode |
|---|---|---|
| `chihuy1984` | Shopee | official API |
| `chihuy2309` | Shopee | official API |
| `phambich2312` | Shopee | official API |
| `kinhdoanhonlinegiasoc@gmail.com` | Lazada | official API |
| `khogiadungcona` | Shopee | Seller Center fallback |
| `0909128999` | TikTok | browser-helper/manual |

- API shop phai di Open Platform truoc.
- Khong dung du lieu shop khac lam fallback.
- TikTok customer name/phone/address bi platform lock; read-model tra rong va
  `customer_pii_status=platform_locked`, khong xem day la retry error.

## 8. Chat Current State

- Canonical Worker: `apps/chat-worker-api`.
- UI operator: `apps/fe/pages/chat-cskh.html`.
- Settings owner:
  - `apps/fe/settings.html`
  - `apps/fe/css/dashboard/chat-settings/{core,desktop,mobile}.css`
  - `apps/fe/js/dashboard/chat-settings*.js`
  - `apps/fe/js/dashboard/chat/*`
- Zalo canonical lane: local helper/ZCA sidecar -> Chat Worker.
- WhatsApp runtime/UI/adapter da retire; legacy channel value chi duoc read-compat
  voi capability `disabled/none/none`.
- AI mode dang song: `auto_send_guarded`; chi send khi capability va safety gate pass.
- Chat UI chi render capability/read-model; khong goi Product Outlet gate thay cho
  Chat send capability.

## 9. Product Current State

- Product AI knowledge grouping migration:
  `apps/worker-api/migrations/20260703_product_ai_knowledge_grouping.sql`.
- Approved Visual DNA fan-out cac lane:
  `usage`, `compatibility`, `safety_warning`, `faq`, `troubleshooting`.
- `installation` va `wiring_diagram` giu approved-verbatim lane.
- Product/SKU UI owner da tach desktop/mobile; khong dua responsive fix quay lai
  monolith cu.
- Publish UI giu 3 buoc: `San pham -> Shop dang -> Noi dung`.

## 10. Order / Finance / Report Current State

- Order read-model label state owner:
  `apps/worker-api/src/core/orders/read-label-core.js`.
- TikTok monthly report parser chap nhan `.xlsx` va UTF-8 BOM `.csv`.
- TikTok monthly import chia chunk va recursive split khi Worker/Cloudflare tra
  limit/timeout retryable.
- Lazada/Shopee/TikTok report runner phai tra business summary that; khong silent
  success khi file rong, parse rong, upload/import loi.
- Report Upload bulk delete chi xoa danh sach job dang hien thi, confirm mot lan,
  dung existing `DELETE /api/jobs/:id`.
- Profit/Income/Net Profit chi doc Finance Core taxonomy; khong tru phi/voucher
  hai lan va khong dua `shop_discount` vao `marketplace_fee_total`.

## 11. UI Current State

- Shared shell owner:
  - `apps/fe/layout/sidebar.html`
  - `apps/fe/layout/shell-loader.js`
  - `apps/fe/css/theme/shv-workspace-shell.css`
- `dashboard_video.html` da dung shared shell, account widget trong header,
  mobile `Menu`, 3 tab chinh va `Cong cu khac`.
- ADS UI da tach monolith thanh state/runtime/settings/overview/help modules.
- Product, SKU, Settings, Profit, Report Upload va Video da co desktop/mobile owner.
- Moi UI phase moi van phai verify mobile `390x844`, tablet `820x1180`,
  desktop `1366x900`.

## 12. Verification At Phase 11

- `node --check`: pass cho `123` changed/new JS files.
- Chat Core local regression: pass.
- Product AI jobs/schema/workflow: pass.
- Order/Label/manual sync/TikTok finance/parser: pass.
- ADS UI/archive, D1 retention/capacity, R2/evidence, packing video: pass.
- UI design system guard: pass.
- Python TikTok parser compile/test: pass.
- Main Worker Wrangler dry-run: pass, `env.DB` tro dung clean D1.
- ADS Archive Worker Wrangler dry-run: pass.
- `git diff --check`: pass.
- Mojibake marker scan trong changed docs: khong co match.

## 13. Open Items

1. Theo doi clean D1 size delta moi ngay va normal order/import flow trong it nhat
   mot chu ky van hanh.
2. Giu old D1 trong rollback hold; chi xoa sau explicit operator confirmation.
3. Partial repack target chi duoc xoa sau khi list/readback va user xac nhan.
4. Tiep tuc verify report thang moi; phan loai dung login, OTP/password verify,
   date selection, wrong-period file, parser hay import error.
5. Khong dua history dai quay lai file nay; cap nhat `changelog`/handoff thay the.
