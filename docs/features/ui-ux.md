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

## 4. UI/Code Review: Provider-Neutral, Capability-First

- Quyết định Owner: **không hardcode bất kỳ AI provider, connector, tên tài khoản, profile, gateway, hostname hoặc port nào** cho UI hay review. Rule gốc: `D:\rule\domains\CORE_ANTI_HARDCODE_RULES.md` và `D:\rule\domains\AI_AGENT_RULES.md`; chọn adapter từ registry/cấu hình đã xác thực.
- Trách nhiệm gắn với **vai trò** (UI implementer, reviewer độc lập, executor, Owner); provider nào thực hiện là chi tiết triển khai có thể thay đổi. Chọn theo capability: đọc file workspace đúng quyền, đọc DOM/screenshot mới nhất, review UI/CSS/responsive, technical review, independent review.
- Luồng chuẩn: xác định owner/WIP → Graphify/ECC BeforeEdit → thiết kế mockup và feature → code source đúng scope → test + E2E LOCAL (mobile/tablet/desktop) → reviewer độc lập qua provider/adapter **được cấp quyền hiện có** → commit đúng scope → dọn test → báo cáo DONE. Không tái dựng project/clone hoặc triển khai production.
- Nếu provider ưu tiên unavailable/quota/session lỗi: thử adapter có capability tương đương trong registry và được cấp quyền; không phụ thuộc tên cố định hoặc tự tạo gateway trái phép. Nếu chưa có reviewer độc lập phù hợp: ghi `REVIEW_PENDING_CAPABILITY` cho **gate review**, vẫn được triển khai UI và test LOCAL trong scope đã duyệt. Không ghi `UI_IMPLEMENTATION_BLOCKED` chỉ vì một provider hỏng; không được giả vờ independent review PASS.
- Brief review gồm mục tiêu, constraint, canonical paths, dữ liệu DOM hiện tại, ảnh UI/reference mới nhất (nếu có), tiêu chí 390x844, 820x1180, 1366x900 và kết quả cần trả. Luôn readback file/ảnh hiện thời; loại secret/PII trước khi chuyển qua adapter.
- Browser phục vụ người dùng phải visible/headful khi user yêu cầu; không chiếm chuột/bàn phím hoặc profile đang thuộc agent khác. Proof gồm `review_role`, `provider_id` được resolve từ registry, `capability`, `canonical_file_paths`, `screenshot_paths` nếu có, `review_response_artifact` và tình trạng thực. Đóng runtime/file test theo lifecycle sau QA.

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