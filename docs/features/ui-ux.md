# UI / UX

Cap nhat: `2026-08-11`

## 1. Canonical Shell Owners

- Shared workspace shell:
  - `apps/fe/css/theme/shv-workspace-shell.css`
  - `apps/fe/layout/sidebar.html`
  - `apps/fe/layout/shell-loader.js`
  - Growth nav canonical keys: `ads`, `promotions`, `dashboard-video`, `cctv-packing`, `cctv-ghi-hinh`, `video-packing`, `scan-qr`
  - Sidebar video tree: top-level `Trung tam video` (`dashboard-video`); tree `CCTV` la menu cha toggle `cctv-packing`, submenu: `Ghi hinh` (`cctv-ghi-hinh`), `Video dong goi` (`video-packing`), `Quet ma QR` (`scan-qr`).
- Product shell:
  - `apps/fe/css/product-ui/product-shell.css`
  - `apps/fe/css/product-ui/product-hardening.css`

Frontend page CSS/JS chi duoc lo visual/behavior cua feature; khong tai tao shell rieng.

## 2. Current Shared Shell Pages

- `ads.html`, `promotions.html`, `profit-dashboard.html`, `report-upload.html`
- `admin-products.html`, `sku.html`, `product-knowledge.html`
- `chat-cskh.html`, `settings.html`, `dashboard_video.html`

CCTV pages (`cctv_packing.html`, `video_dong_goi.html`, `scan-qr.html`) van la runtime page rieng chua migrate vao shared shell.

### 2A. Website Publication isolation

- UI owner: `apps/fe/js/admin/website-publication/*` va `apps/fe/css/sku/website-publication/*`.
- Khong load tu `apps/fe/pages/sku.html`: generic click handler conflict voi Product Master edit. Can dedicated route + fresh verify pass truoc khi expose lai.
- Ambiguous roots hien conflict/merge preview, khong silent group. Confirm merge phai neu ro operational SKU/stock/cost/marketplace links khong bi ghi lai; ket qua van la draft cho toi khi operator publish.

### 2B. SKU List Card Editor va Price/Stock Panel

- UI owner: `apps/fe/js/admin/sku-list/{sku-list-editor,sku-list-editor-view}.js`; styling: `apps/fe/css/sku-list/sku-list-editor-{base,desktop,tablet,mobile}.css`.
- Card **Sua** mo right-side editor in place (920px drawer). Card **Gia / Ton** mo centered panel in place (1180px, 356px full product-name column, 220px editable SKU control).
- Tablet: separately bounded wide panel. Mobile: full-viewport panels + card-like SKU rows. Khong restore `product-detail.html` / `inventory-control.html` redirects.
- Product/Warehouse Core owns all data va preview/confirm. Image upload qua controlled internal media route; khong restore URL-paste field. SKU rename hien preview truoc confirm.
- Pending: visual verify 3 breakpoint (`1366x900`, `820x1180`, `390x844`) can Chrome session co dang nhap (session expired sau last deploy).

## 3. Legacy Shell Audit State

Da bi xoa khoi repo sau caller audit:

- `apps/fe/pages/admin-shopee-diagnostics.html`
- `apps/fe/pages/promotions-list.html`
- `apps/fe/pages/flash-auto.html`
- `apps/fe/pages/chat-zalo.html`
- `apps/fe/pages/reviews.html`
- `apps/fe/pages/shopee-review.html`
- `apps/fe/css/dashboard/dashboard.css` + cac bundle dashboard cu

Pages ngoai shell moi nhung van con caller runtime thi chua duoc xoa; muon cleanup phai doi caller sang shell moi hoac xoa caller truoc.

## 4. Claude + MCP Aki Rule For UI Review

- Claude co connector MCP Aki tai `D:\ALEX_LAB` la lane mac dinh cho UI/code review.
- Gui mot prompt UTF-8 qua `POST http://127.0.0.1:7096/api/local-ai-gateway/chat`; prompt phai yeu cau Claude doc file code va screenshot moi nhat bang duong dan tuyet doi qua Aki.
- Duong dan la source of truth. Chi upload file/anh khi Aki bao path khong truy cap duoc, khong ton tai, stale hoac connector loi; loai secret/PII truoc khi upload.
- Runtime ImageFlow visible/headful qua `POST /api/open-provider-runtime` voi `account_id + target=claude` chi la fallback khi Aki khong kha dung hoac user can quan sat truc tiep.
- Neu account loi, xoay account khac truoc khi bao `claude_runtime_blocked`.
- Khong tu fallback Gemini cho UI/code review khi chua het account Claude kha dung.
- Bang chung hop le: `review_lane_used`, `account_id`, `canonical_file_paths`, `screenshot_paths`, `claude_response_artifact`; them `runtime_route_used`, `cdp_port` neu dung fallback.

## 5. Verification Rule

- UI pass chi khi verify that o ca 3 viewport: `390x844` (mobile), `820x1180` (tablet), `1366x900` (desktop).
- Khong chi dua vao asset readback.
- Responsive fail o mot viewport → chua duoc dong lane.

## 5A. Core Visual Contract

- Feature chi doc token tu shell owner; khong tu khai bao font, nen trang hoac sidebar rieng.
- Mobile first; ca 3 breakpoint khong tran ngang, khong che action chinh.
- Moi page phai co loading/empty/error state bang tieng Viet va success feedback ro rang.
- Cot so tien/so luong/phan tram: `font-variant-numeric: tabular-nums`, can phai.
- UI van hanh khong hien endpoint, payload, route, request ID, raw JSON, loi ky thuat.
- Dark workspace khong duoc tron card trang; mau chu phai doc tu token shell.

## 5B. Desktop/tablet/mobile — Product/Operator UI standard

- Mỗi thay đổi UI phải có bằng chứng hiển thị thật ở **desktop 1366×900**, **tablet 820×1180** và **mobile 390×844** trước khi được nghiệm thu phát hành.
- Bảng hoặc danh sách số liệu phải dùng `font-variant-numeric: tabular-nums`; nút chính luôn nhìn thấy, không tràn ngang hoặc che mất thao tác.
- Giữ nguyên loading/empty/error state, trạng thái thành công, tương phản và văn bản tiếng Việt có dấu cho người vận hành.
- Các điều kiện trên được kiểm thử từ tài liệu và source nội bộ, không yêu cầu cài đặt một agent skill riêng ở thư mục người dùng. Việc vượt qua kiểm tra tĩnh vẫn **không thay thế kiểm thử Chrome E2E**.

## 6. Current Per-Page Guard Notes

- **`admin-products.html`**: CSS owner split `apps/fe/css/admin-products/{product-workspace-common,product-workspace-mobile,product-workspace-desktop}.css`. Publish flow owner `publish-step-nav.js` chi dieu huong 3 buoc `San pham → Shop dang → Noi dung`; khong dua business validation/API live-write vao file nay.
- **`sku.html`**: canonical list `apps/fe/js/admin/sku-list/*`; CSS owner `sku-list-{base,desktop,tablet,mobile}.css`. List chi doc `GET /api/products/list`; Product/Warehouse read-model owns status/price/stock/combo. `sku-core.js` + `sku-form.js` chi la edit-page compat cho `product-detail.html`; khong dua lai vao sku-list.
- **`settings.html`**: Chat/AI/kenh chat/thong bao la owner. Default focus `Kenh chat`. CSS: `apps/fe/css/dashboard/chat-settings/{core,desktop,mobile}.css`. Khong hien WebSocket/payload/endpoint/raw JSON cho operator. Zalo controls (`Bat/Tat nhan tin`, `Tu mo khi bat may`, account toggle) phai nam tren man hinh chinh.
- **`profit-dashboard.html`**: CSS lane canonical `structure/core/desktop/mobile`; khong quay lai bundle dashboard cu. Mobile uu tien KPI trong first viewport: title mot dong, action gop vao `Tac vu`, quick-date always visible, filter nang cao sau `Loc`, tab row khong wrap. Desktop giu filter/action mot hang dense. API/fetch loi chi hien fallback tieng Viet, khong render endpoint/route/CORS raw error trong DOM.
- **`ads.html`**: CSS tach lane `apps/fe/css/ads/{ads-core,ads-desktop,ads-mobile,ads-help}.css`. Khong caller dashboard.css cu.
- **`promotions.html`**: CSS owner `apps/fe/css/features/promotions/{promotions-core,promotions-desktop,promotions-mobile,promotions-flash-auto}.css`.
- **`dashboard_video.html`**: da migrate vao shared workspace shell `data-shell-page="dashboard-video"`. Phai giu sidebar chung, account widget header, mobile `Menu`, 3 tab chinh, `Cong cu khac`. Khong dua lai link header trung lap. Video status phai hien tieng Viet van hanh, khong hien `cache`/endpoint/raw API.
- **Video runtime pages** (`dashboard_video.html`, `video_dong_goi.html`): phai load `apps/fe/css/video/video-dark-owner.css`; khong de quay lai light bundle cu.
- **`report-upload.html`**: da verify production, khong con native white control trong dark shell.

## 7. Open Items

- Annual Finance desktop overflow: fix deployed; authenticated visual verify 3 breakpoint con open (can Chrome session).
- SKU editor 3-field: visual verify con open vi session expired.
- CCTV pages (`cctv_packing`, `video_dong_goi`, `scan-qr`): chua migrate vao shared shell; chua du dieu kien xoa.