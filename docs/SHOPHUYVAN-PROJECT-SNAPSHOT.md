# ShopHuyVan Project Snapshot

Cap nhat: `2026-07-02`

## 1. Muc dich

File nay la snapshot kien truc va ownership hien tai. Khong dung nhu changelog.

## 2. Repo Map

| Area | Path | Role |
|---|---|---|
| Static frontend | `apps/fe` | Operator UI, page shell, feature render |
| Main Worker API | `apps/worker-api` | Core read-write, marketplace adapter, external API |
| Chat Worker | `apps/chat-worker-api` | Chat/CSKH, AI, browser-helper ingress |
| Python automation | `E:\shophuyvan-python-automation\oms_python` | Browser helper, report download, no-API lanes |
| Runtime artifacts | `E:\shophuyvan-runtime` | screenshots, backups, debug, verification |

## 3. Core Rule

```text
Marketplace / import / browser helper / manual input
-> Warehouse/Core
-> OMS / Product / Chat / Dashboard / Export / CRM chi doc read-model
```

- UI khong tu tinh business logic.
- `0` la du lieu that, `null` la thieu du lieu.
- Shop co API phai di API truoc.

## 4. Main Runtime Owners

| Domain | Owner files |
|---|---|
| Order / OMS | `apps/worker-api/src/routes/orders/*`, `apps/worker-api/src/core/orders/*` |
| Product Core | `apps/worker-api/src/routes/product-core/index.js`, `apps/worker-api/src/core/products/*` |
| Purchase / Warehouse | `apps/worker-api/src/routes/purchase/index.js`, `apps/worker-api/src/core/purchase/*` |
| Core read endpoints | `apps/worker-api/src/routes/core-data/index.js` |
| Marketplace promotions | `apps/worker-api/src/routes/discounts/*` |
| ADS | `apps/worker-api/src/routes/ads/*`, `apps/worker-api/src/core/ads/*` |
| Reports | `apps/worker-api/src/routes/reports/index.js`, python report runners |
| Packing/order evidence | Main D1 `packing_videos` metadata + `apps/worker-api/src/core/operations/evidence-storage-bindings.js` + R2 `huyvan-evidence` |
| Chat | `apps/chat-worker-api/src/index.js`, `apps/chat-worker-api/src/routes/*`, `apps/chat-worker-api/src/core/*` |
| Facebook CRM bridge | `apps/worker-api/src/routes/external/index.js`, `apps/worker-api/src/core/external/*` |

### Product Core DNA autoflow snapshot

- Approved `Visual DNA` insert la trigger canonical de Product Core fan-out AI jobs cho `usage`, `compatibility`, `safety_warning`, `faq`, `troubleshooting`.
- `installation` va `wiring_diagram` van di lane `syncApprovedVisualDnaBundle()` approved-verbatim, khong chuyen sang AI paraphrase.
- Product Knowledge lineage canonical hien tai:
  - `source_visual_dna_id`
  - `source_dna_version`
  - `is_stale`
  - `stale_reason`
- Bang tracking canonical cho lane nay la `product_dna_knowledge_sync_state`; UI/worker khac chi doc lai Product Core, khong tu tao DNA sync state rieng.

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
  - Latest production verify for video tree: `E:\shophuyvan-runtime\ui-verification\20260701-sidebar-cctv-tree-055340a8\summary.json`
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

- Gan production:
  - Profit Dashboard UI deploy + verify
  - Report Upload UI deploy + verify
- Can audit tiep:
  - Shopee report profiles can login lai
- Can giu on dinh:
  - docs canonical moi khong quay lai append lich su dai
  - non-shell utility pages con caller runtime chua du dieu kien xoa (`dashboard_video`, `cctv_packing`, `video_dong_goi`, `import-orders`, `product-detail`, `scan-qr`, `cost-settings`)
