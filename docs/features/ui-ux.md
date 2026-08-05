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
- `settings.html`
- `dashboard_video.html`

### 2A. Website Publication isolation

- UI owner: `apps/fe/js/admin/website-publication/*` and `apps/fe/css/sku/website-publication/*`. These resources are deliberately not loaded by `apps/fe/pages/sku.html`: their generic click handler conflicted with the Product Master edit action. Do not re-add them to this page; move the website-only workflow to a dedicated route before enabling it again.
- The former three-step website-only flow is retained as source code only and is not an active Product Master action. It needs a dedicated route and a fresh verification pass before it may be exposed again.
- Ambiguous roots show a conflict/merge preview instead of being silently grouped. Confirm merge must state that operational SKU, stock, cost, and marketplace links are not rewritten and the result remains draft unless the operator later publishes it.
- Production K185 flow was confirmed on 2026-07-11. Exact viewport verification of the deployed drawer at `1366x900`, `820x1180`, and `390x844` passed with no horizontal overflow, no panel/footer clipping, and no control overflow. Evidence: `E:\shophuyvan-runtime\verification\website-publication-20260710\14-responsive-*.png`.
- Claude final review used visible/headful `/api/open-provider-runtime`, `account_6`, CDP `9506`, and returned `DEPLOY` with no Blocker/High finding.

### 2B. SKU List Card Editor and Price/Stock Panel

- UI owner: `apps/fe/js/admin/sku-list/{sku-list-editor,sku-list-editor-view}.js`, backed by the Product/Warehouse card-editor route; styling is isolated in `apps/fe/css/sku-list/sku-list-editor-{base,desktop,tablet,mobile}.css`.
- Card **Sửa** must open the right-side editor in place. Card **Giá / Tồn** must open a centered panel in place. Do not restore `product-detail.html` or `inventory-control.html` redirects for these two actions.
- Desktop uses a 920px drawer and a 1180px centered price/stock panel, including a 356px full product-name column and a 220px editable SKU control. Tablet uses a separately bounded wide panel; mobile uses full-viewport panels and card-like SKU rows. The list stays dimmed behind the active editor, action buttons remain reachable, and the page must not gain horizontal overflow.
- Product/Warehouse Core owns all data and preview/confirm validation. The UI uploads product images from the operator computer through the controlled internal media route; it must not restore a URL-paste field. SKU rename is shown in preview before confirm. The UI must not fake a successful stock change or call a marketplace.
- Production evidence after final deployment is `E:\shophuyvan-runtime\ui-verification\sku-deep-parity-20260727`; checks passed at `1366x900`, `820x1180`, and `390x844` without console errors. It includes controlled PC-image selection (discarded before write), price/SKU preview (discarded before confirmation), and a detailed Combo preview (closed without confirmation).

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

Chat/AI Settings owner:

- Shared: `apps/fe/css/dashboard/chat-settings/core.css`
- Desktop/tablet: `apps/fe/css/dashboard/chat-settings/desktop.css`
- Mobile: `apps/fe/css/dashboard/chat-settings/mobile.css`
- Khong tao lai `apps/fe/css/dashboard/chat-settings.css`; `settings.html` load CSS tach theo media de de tuy bien rieng PC va mobile.
- Production verify CSS split: static FE `d57f7bf8-f937-4382-9523-104945360394`, artifact `E:\shophuyvan-runtime\verification\20260704-chat-settings-css-split-d57f7bf8\summary.json`.
- Production update 2026-07-04: static FE `e549f52a-4ef4-41bd-b9a9-42db31fcf5af` them `apps/fe/js/dashboard/chat/settings-status.js` de render status kenh tu Chat Core capability/sync stats thay vi hardcode. AI tab da bo card tom tat thua, dua `learningNotes` vao card huan luyen, thu gon bo nho/lich su hoc AI mac dinh, va an ngon ngu ky thuat trong audit. Production verify desktop `1366x900`, tablet `820x1180`, mobile `390x844`: khong overflow ngang, khong console/page error, artifact `E:\shophuyvan-runtime\verification\20260704-settings-chat-ai-status-production-e549f52a\verification-summary.json`.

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

- `admin-products.html` / `Quan ly san pham`: page-specific owner split is `apps/fe/css/admin-products/product-workspace-common.css`, `product-workspace-mobile.css` (`<=1023px`) and `product-workspace-desktop.css` (`>=1024px`). Publish flow owner `apps/fe/js/features/admin-products/publish-step-nav.js` chi dieu huong 3 buoc `San pham -> Shop dang -> Noi dung`; khong duoc dua business validation/API live-write vao file nay. Khong them responsive block moi vao `apps/fe/css/admin-products/workspace.css`. Claude review artifact: `E:\shophuyvan-runtime\claude-review\20260704-admin-products-full-ui\claude-response-account1-complete.md`.
- `sku.html` / `Sản phẩm kho`: the canonical list UI is `apps/fe/js/admin/sku-list/*` with `apps/fe/css/sku-list/sku-list-base.css`, `sku-list-desktop.css` (`>=1100px`), `sku-list-tablet.css` (`601–1099px`), and `sku-list-mobile.css` (`<=600px`). The page reads only `GET /api/products/list`, whose Product/Warehouse read-model owns status, price ranges, stock, and combo calculation. `sku-core.js` and `sku-form.js` remain edit-page compatibility dependencies only for `product-detail.html`; the former SKU list files and CSS have been removed after caller audit. The new list keeps a compact ShipXanh-style tab/tool/card structure and must be verified at `1366x900`, `820x1180`, and `390x844` before release.
- `settings.html` Chat/AI: final non-tech layout da deploy `82ce6197-1a11-4273-b51b-8c95c2cb158f`. Default focus la `Kenh chat`; desktop/tablet/mobile duoc phep tach layout de de tuy bien; moi channel phai co nut `+ Them tai khoan`; cac cau hinh it dung phai nam trong block thu gon; khong hien WebSocket, payload, endpoint, raw JSON, request id, Core/read-model, hoac ngon ngu ky thuat cho operator. Zalo controls quan trong (`Bat/Tat nhan tin`, `Tu mo khi bat may`, bat/tat tung account) phai nam tren man hinh chinh va khong bi overlap.
- `profit-dashboard.html`: da tach lane canonical `structure/core/desktop/mobile`; khong duoc quay lai bundle dashboard cu. Mobile Profit Dashboard phai uu tien KPI trong first viewport: title mot dong, action gop vao `Tac vu`, quick-date buttons luon thay, filter nang cao nam sau `Loc`, tab row khong wrap, khong de date/shop/month/action day KPI xuong duoi fold. Desktop giu filter/action dang mot hang dense. API/fetch loi chi hien fallback tieng Viet cho operator, khong render `Failed to fetch`, endpoint, `auth-guard`, `CORS`, route/path hay raw error trong DOM. Production version `b8d8b079-0ea0-4057-8e1e-f5f8021de8d9`; artifact `E:\shophuyvan-runtime\verification\20260704-profit-dashboard-production-b8d8b079\summary.json`; local screenshot `E:\shophuyvan-runtime\claude-review\20260704-181308-profit-dashboard-compact-mobile-desktop\local-mobile-390x844-after-v2.png`.
- `ads.html`: da cat caller `dashboard.css`; CSS tach lane ro `apps/fe/css/ads/{ads-core.css,ads-desktop.css,ads-mobile.css,ads-help.css}`.
- `promotions.html`: da cat caller `dashboard.css`; CSS da doi owner sang `apps/fe/css/features/promotions/{promotions-core.css,promotions-desktop.css,promotions-mobile.css,promotions-flash-auto.css}`.
- Shared sidebar: page video duoc dang ky tai owner shell chung; neu menu mat `dashboard_video.html`, `cctv_packing.html`, `video_dong_goi.html` hoac `scan-qr.html` thi sua o `apps/fe/layout/{sidebar.html,shell-loader.js}`, khong patch rieng tung page feature. Lane nay phai giu owner map `Trung tam video` rieng va tree toggle `CCTV -> Ghi hinh / Video dong goi / Quet ma QR`.
- `dashboard_video.html`: da migrate vao shared workspace shell `data-shell-page="dashboard-video"` / lane `growth` trong static deploy `49f0d925-3ece-4eae-9db1-32f1ae52182f`. Page nay phai giu sidebar chung, account widget trong header, nut mobile co chu `Menu`, 3 tab chinh cho viec hay dung, va nhom tac vu nang cao trong `Cong cu khac`. Khong dua lai link header trung lap `Trang chu / Ve OMS / Ve san pham`.
- Video runtime pages `dashboard_video.html` va `video_dong_goi.html` phai load owner CSS `apps/fe/css/video/video-dark-owner.css`; khong duoc de 2 page nay quay lai light bundle cu ma khong co dark owner di kem.
- Video dashboard status copy phai noi theo ngon ngu van hanh cho nguoi non-tech: khong hien `cache`, `capability`, raw API, endpoint, route, payload. Sau khi shop da hien `Video da san sang`, status khong duoc treo o `Dang tai kha nang video theo shop`.
- Artifact verify gan nhat cho tree nay: `E:\shophuyvan-runtime\ui-verification\20260701-sidebar-cctv-tree-055340a8\summary.json`
- Artifact verify gan nhat cho `dashboard_video.html`: production pass `E:\shophuyvan-runtime\ui-verification\20260705-video-dashboard-production-49f0d925\summary.json`; local pass `E:\shophuyvan-runtime\ui-verification\20260705-video-dashboard-local-round4`; Claude PASS artifact `E:\shophuyvan-runtime\claude-review\20260705-video-dashboard-nontech-ui-round4\claude-response-account10.md`.
- `report-upload.html`: da verify production, khong con native white control trong dark shell.
