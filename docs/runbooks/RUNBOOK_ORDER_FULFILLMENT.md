# Runbook Nghiệp Vụ & Kỹ Thuật: Quản Lý Đơn Bán TMĐT (Order Fulfillment)

> **Mã quy trình:** `RB-SHV-FULFILLMENT-01`
> **Hệ thống áp dụng:** OmiHub ERP — Shop Huy Vân (`apps/fe/dashboard.html` & `services/app`)
> **Phân loại tài liệu:** Runbook Vận Hành (Diátaxis Operational Layer)
> **Cập nhật gần nhất:** 2026-12-06 (Slice C1–C3 Core-First & tách biệt Desktop / Mobile WebApp)

---

## 1. Mục Đích & Phạm Vi Áp Dụng

Runbook này quy định chu trình vận hành tập trung và cấu trúc kỹ thuật cho phân hệ **Đơn hàng TMĐT** trên 3 sàn Shopee, TikTok Shop, Lazada:
- **Core-First Read-Model:** Hệ thống sử dụng duy nhất 1 nguồn dữ liệu tại `services/app` (`order-read-model.service.ts`, `order.service.ts`, `order-returns.service.ts`, `shipping-label.service.ts`, `manifest.service.ts`). Trạng thái tab, bộ đếm (`GET /api/v1/orders/bucket-counts`), phân trang server (`50 / 100 / 200` đơn/trang) và tài chính 3 tầng đều được tính trên server.
- **Tách biệt giao diện Desktop và Mobile WebApp (Rule 0F):** `OmiHubOrderRouter` gắn DOM hoàn toàn tách biệt giữa máy tính (`#orders-desktop-workbench-host`, 7 cột chuẩn ShipXanh) và điện thoại (`#orders-mobile-webapp-host` với thanh điều hướng `#shv-mob-subnav-bar`, 0 thẻ `<table>` trên toàn bộ 5 màn hình và các cửa sổ chi tiết).

---

## 2. Cấu Trúc 5 Màn Hình Con (`Đơn hàng TMĐT`)

Thanh điều hướng bên trái (Desktop) và thanh trượt ngang trên đầu (Mobile) chia phân hệ **Đơn hàng TMĐT** thành đúng 5 đường dẫn chuẩn:
1. `#orders` — **Quản lý đơn bán**: Xử lý đơn hàng đa sàn, lọc trạng thái 2 lớp, chuẩn bị hàng, in phiếu A6, in QR, xem hàng gộp SKU, ghi chú nội bộ, cài đặt hiển thị và xem bóc tách phí 3 tầng.
2. `#order-returns` — **Quản lý trả hàng**: Theo dõi giao không thành công, trả hàng hoàn tiền và đơn thất lạc; hỗ trợ đồng bộ đa sàn, xem tổng hợp sản phẩm hoàn (`Xem hàng`) và xác nhận nhận hoàn đơn lẻ hoặc hàng loạt (`POST /api/v1/returns/batch-confirm-receipt`) kèm cộng kho idempotent.
3. `#print-history` — **Lịch sử in đơn**: Tra cứu theo mã lô `IN-...`, xuất CSV công thức an toàn (`Xuất Excel`), mở ngăn kéo chi tiết lô in (`GET /api/v1/orders/print-jobs/:jobCode`) để xem từng đơn, SKU và in lại từng đơn hoặc cả lô PDF gộp A6.
4. `#pick-lists` — **Nhặt hàng**: Gom SKU từ nhiều đơn để chia lượt nhặt (`Tất cả phiếu` / `Của tôi`), xem chi tiết SKU theo đơn, xuất danh sách nhặt dạng A4 PDF (`GET /api/v1/orders/pick-lists/:batchCode/pdf`) và cập nhật trạng thái (`PICKING` / `COMPLETED` / `CANCELLED`).
5. `#handover-bills` — **Phiếu giao / nhận**: Quản lý biên bản bàn giao (`Phiếu giao đi` — `DELIVERY`, `Phiếu nhận hoàn` — `RETURN_RECEIPT`), hỗ trợ lưu `Bản nháp` (`DRAFT`), xoá phiếu nháp an toàn (`DELETE /api/v1/orders/handover-manifests/:manifestCode`, khoá xoá với phiếu đã xác nhận) và xuất PDF ký nhận với bưu tá.

---

## 3. Tài Chính 3 Tầng Trên Đơn Hàng

Mỗi đơn hàng hiển thị thống nhất 3 dòng tiền chuẩn:
1. **Tiền người mua trả (`buyer_paid_vnd`):** Tổng thanh toán thực tế từ khách hàng (COD / ShopeePay / ví điện tử).
2. **Doanh thu dự kiến / Thực nhận (`net_income_vnd`):** Khoản tiền thực nhận về ví shop sau khi trừ các loại phí sàn.
3. **Tổng phí sàn thuần (`pure_platform_fees_vnd` + `fee_rate_pct`):** Chỉ tính phí dịch vụ / hoa hồng / thanh toán thực trả cho sàn, không cộng gộp hoàn tiền hàng. Người vận hành có thể bấm vào dòng doanh thu/phí để mở bảng chi tiết bóc tách từng khoản phí (Popover trên Desktop, Bottom Sheet trên Mobile).

---

## 4. Quy Trình Thao Tác Vận Hành Chuẩn (SOP)

### Bước 1: Lọc Đơn Mới & Kiểm Tra SLA Giao Hàng
1. Vào `#orders`, chọn tab chính (`Tất cả`, `Chờ thanh toán`, `Chờ lấy hàng`, `Đang giao`, `Đã giao`, `Hoàn thành`, `Đã huỷ`) theo số đếm server từ `/bucket-counts`.
2. Trong tab `Chờ lấy hàng`, kiểm tra sub-tab `Chưa xử lý` để gom đơn chưa tạo mã vận đơn. Ưu tiên lọc `Hỏa tốc` (`SPX Instant`, `GrabExpress`, `Ahamove`, `Trong ngày`) để tránh quá hạn SLA.
3. Dùng thanh tìm kiếm đa năng (mã đơn, mã vận đơn, SKU) hoặc hộp thoại `Lọc` (loại vận chuyển, trạng thái in, ngày phát sinh, số dòng/sản phẩm, mẫu bộ lọc).

### Bước 2: Chuẩn Bị Hàng & Lấy Mã Vận Đơn
1. Chọn một hoặc nhiều đơn ở `Chưa xử lý`, bấm **Chuẩn bị hàng loạt**.
2. Hệ thống gom nhóm theo từng `(shopId, channel)` và gọi `POST /api/v1/orders/arrange-shipment` với kích thước lô an toàn (`<= 25`).
3. Sau khi sàn cấp mã vận đơn, đơn chuyển sang `Đã xử lý`.

### Bước 3: Nhặt Hàng Theo Lô SKU (`#pick-lists`)
1. Chọn các đơn ở `Đã xử lý`, bấm **Nhặt hàng** để phân công nhân sự phụ trách (`#modal-assign-picking`).
2. Nhân viên kho mở `#pick-lists`, lọc `Của tôi` để xem phiếu được giao, bấm **Chi tiết SKU** hoặc **In PDF** (`/api/v1/orders/pick-lists/:batchCode/pdf`) để đi gom hàng tại kệ, sau đó xác nhận **Hoàn tất nhặt**.

### Bước 4: In Phiếu Gửi A6 & Kiểm Tra Lịch Sử In (`#print-history`)
1. Chọn đơn cần in, bấm **In phiếu sàn** (`#modal-print-shipping-label`).
2. Hệ thống phân loại sẵn `Chưa in` / `Đã in`, gọi bridge địa phương (đối với TikTok Seller Center chính thống) hoặc API sàn Shopee/Lazada để lấy nhãn A6 gốc (hoặc fallback mã vạch Code 128), lưu bản sao in lại trong kho lưu trữ hệ thống và hợp nhất nhiều trang vào 1 file PDF.
3. Vào `#print-history` để theo dõi kết quả lô in; bấm **Chi tiết lô** để mở Drawer/Sheet xem danh sách mã đơn, SKU và in lại từng nhãn nếu tem hỏng.

### Bước 5: Đóng Gói, Bàn Giao & Xử Lý Hàng Hoàn
1. Dùng drawer **Đóng gói hàng loạt** (`POST /api/v1/orders/batch-pack`) khi đóng xong kiện hàng và quay video bằng chứng.
2. Vào `#handover-bills` tạo biên bản theo đơn vị vận chuyển (`Lập & Xuất PDF Bàn Giao` hoặc `Lưu nháp` khi còn chờ gom tiếp), in 2 bản ký xác nhận với bưu tá; khi bưu tá nhận đủ, bấm **Xác nhận bàn giao**.
3. Đơn giao thất bại hoặc hoàn tiền được theo dõi tập trung tại `#order-returns`; kiểm tra tình trạng hàng thực tế (`Còn nguyên vẹn` để cộng tồn kho idempotent hoặc `Hàng hỏng`), hỗ trợ **Xác nhận hoàn hàng loạt**.

---

## 5. Danh Mục API Cốt Lõi (Reference Summary)

| Endpoint | Mục đích | RBAC / Ghi chú bảo mật |
|---|---|---|
| `GET /api/v1/orders` | Danh sách đơn phân trang & tài chính 3 tầng | Lọc bắt buộc theo `allowedShopIds` |
| `GET /api/v1/orders/bucket-counts` | Bộ đếm tab/subtab & số đơn hỏa tốc server | Tính từ Core, fail-closed `403` |
| `POST /api/v1/orders/arrange-shipment` | Xác nhận chuẩn bị hàng, lấy mã vận đơn | Chặn đơn sai trạng thái/shop |
| `POST /api/v1/orders/print-labels` | Tạo lô in A6 hợp nhất & lưu lịch sử | Ghi nhận `label_print_jobs` |
| `GET /api/v1/orders/print-jobs` & `/:jobCode` | Danh sách lô in & chi tiết đơn/SKU | Cô lập `order_items` theo `order_id` |
| `POST /api/v1/orders/batch-pack` | Đóng gói hàng loạt theo mã đơn / MVĐ | CAS + kiểm tra trạng thái hợp lệ |
| `GET /api/v1/orders/pick-lists` & `/:batchCode/pdf` | Danh sách phiếu nhặt (`ownerScope`) & PDF A4 | `application/pdf`, `pdf-lib` |
| `GET/POST/DELETE /api/v1/orders/handover-manifests` | Danh sách (`manifestType`), tạo (`DRAFT`/`CONFIRMED`) & xoá nháp | `DELETE` chỉ cho phép khi `DRAFT` (`409` nếu đã xác nhận) |
| `GET/POST /api/v1/returns` & `/batch-confirm-receipt` | Quản lý hàng hoàn & xác nhận nhập kho hàng loạt | Giới hạn `<= 50` đơn/lần, idempotent |
