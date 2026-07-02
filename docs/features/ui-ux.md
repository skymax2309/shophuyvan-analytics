# UI / UX

## 1. Canonical Shell Owners

- Shared workspace shell:
  - `apps/fe/css/theme/shv-workspace-shell.css`
  - `apps/fe/layout/sidebar.html`
  - `apps/fe/layout/shell-loader.js`
  - Growth nav canonical keys: `ads`, `promotions`, `dashboard-video`, `cctv-packing`, `cctv-ghi-hinh`, `video-packing`, `scan-qr`
  - Canonical sidebar tree cho lane video: top-level `Trung tam video` (`dashboard-video`); tree `CCTV` la menu cha toggle owner key `cctv-packing`, submenu gom `Ghi hinh` (`cctv-ghi-hinh`), `Video dong goi` (`video-packing`), `Quet ma QR` (`scan-qr`)
- Product shell:
  - `apps/fe/css/product-ui/product-shell.css`
  - `apps/fe/css/product-ui/product-hardening.css`

Frontend page CSS/JS chi duoc lo visual/behavior cua feature, khong duoc tai tao shell rieng.

## 2. Current Shared Shell Pages

- `ads.html`
- `promotions.html`
- `profit-dashboard.html`
- `report-upload.html`
- `admin-products.html`
- `sku.html`
- `product-knowledge.html`
- `chat-cskh.html`

## 3. Legacy Shell Audit State

Trong cac lane da audit, page UI cu khong dung shell moi da bi xoa khoi repo:

- `apps/fe/pages/admin-shopee-diagnostics.html`
- `apps/fe/pages/promotions-list.html`
- `apps/fe/pages/flash-auto.html`
- `apps/fe/pages/chat-zalo.html`
- `apps/fe/pages/reviews.html`
- `apps/fe/pages/shopee-review.html`

Khong dung page cu lam reference de sua UI moi.

Nhung page ngoai shell moi nhung van con caller runtime thi chua duoc xoa; muon cleanup tiep phai doi caller sang shell moi hoac xoa caller truoc.

Bundle CSS dashboard cu da bi xoa sau caller audit:

- `apps/fe/css/dashboard/dashboard.css`
- `apps/fe/css/dashboard/base-income.css`
- `apps/fe/css/dashboard/ads-controls.css`
- `apps/fe/css/dashboard/shared-controls.css`
- `apps/fe/css/dashboard/marketplace-mobile.css`
- `apps/fe/css/dashboard/chat-shell.css`
- `apps/fe/css/dashboard/chat-thread.css`
- `apps/fe/css/dashboard/chat-standalone-page.css`

Khong tao lai bundle nay; `ads.html`, `promotions.html` va `profit-dashboard.html` chi duoc di bang shell toi + CSS feature rieng.

## 4. Runtime Rule For UI Review

- UI/code review cua ShopHuyVan phai uu tien Claude runtime ImageFlow visible/headful.
- Canonical route de mo runtime nay la `POST http://127.0.0.1:7096/api/open-provider-runtime` voi `account_id` + `target=claude`.
- Khong dung `POST /api/local-ai-gateway/chat` lam lane mac dinh cho screenshot/code review.
- `POST /api/local-ai-gateway/chat` chi la lane text-only phu, khong duoc coi la lane tuong duong, va khong thay the duoc upload bundle/screenshot that.
- Phai upload bundle UTF-8 `.txt` va screenshot `.png` that qua Claude runtime visible/headful; khong chi dua duong dan local.
- Neu Claude account loi, xoay account Claude khac truoc.
- Khong tu fallback Gemini cho task UI/code khi chua het account Claude kha dung.
- Chi bao `claude_runtime_blocked` sau khi da xoay het tat ca account Claude kha dung cho lane nay.
- Bang chung bat buoc cho moi review hop le: `runtime_route_used`, `account_id`, `cdp_port`, `bundle_path`, `screenshot_paths`, `claude_response_artifact`.

## 5. Verification Rule

- UI pass chi khi kiem tra that:
  - mobile
  - tablet
  - desktop
- Khong chi dua vao asset readback.
- Responsive fail o mot viewport thi chua duoc dong lane.

## 5A. Core Visual Contract

- Product/Operator UI standard chi doc token tu shell owner; feature khong tu khai bao font, nen trang hoac sidebar rieng.
- Mobile first; Desktop/tablet/mobile deu phai dung duoc, khong tran ngang va khong che action chinh.
- Moi page phai co loading/empty/error state bang tieng Viet va success feedback ro rang.
- Cot so tien, so luong va phan tram dung `font-variant-numeric: tabular-nums` va can phai.
- UI van hanh khong hien endpoint, payload, route, request ID, raw JSON hoac loi ky thuat.
- Dark workspace khong duoc tron card trang; mau chu chinh/phu phai doc tu token shell.

## 6. Current UI Guard Notes

- `profit-dashboard.html`: da tach lane canonical `structure/core/desktop/mobile`; khong duoc quay lai bundle dashboard cu.
- `ads.html`: da cat caller `dashboard.css`; CSS tach lane ro `apps/fe/css/ads/{ads-core.css,ads-desktop.css,ads-mobile.css,ads-help.css}`.
- `promotions.html`: da cat caller `dashboard.css`; CSS da doi owner sang `apps/fe/css/features/promotions/{promotions-core.css,promotions-desktop.css,promotions-mobile.css,promotions-flash-auto.css}`.
- Shared sidebar: page video duoc dang ky tai owner shell chung; neu menu mat `dashboard_video.html`, `cctv_packing.html`, `video_dong_goi.html` hoac `scan-qr.html` thi sua o `apps/fe/layout/{sidebar.html,shell-loader.js}`, khong patch rieng tung page feature. Lane nay phai giu owner map `Trung tam video` rieng va tree toggle `CCTV -> Ghi hinh / Video dong goi / Quet ma QR`.
- Video runtime pages `dashboard_video.html` va `video_dong_goi.html` phai load owner CSS `apps/fe/css/video/video-dark-owner.css`; khong duoc de 2 page nay quay lai light bundle cu ma khong co dark owner di kem.
- Artifact verify gan nhat cho tree nay: `E:\shophuyvan-runtime\ui-verification\20260701-sidebar-cctv-tree-055340a8\summary.json`
- `report-upload.html`: da verify production, khong con native white control trong dark shell.
