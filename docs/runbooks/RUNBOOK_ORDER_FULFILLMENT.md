# Runbook Nghiệp Vụ & Kỹ Thuật: Quản Lý Đơn Bán TMĐT (Order Fulfillment)

> **Mã quy trình:** `RB-SHV-FULFILLMENT-01`  
> **Hệ thống áp dụng:** OmiHub ERP — Shop Huy Vân (`apps/fe/dashboard.html` & `apps/worker-api`)  
> **Tiêu chuẩn đối chiếu:** Khảo sát thực tế hệ thống ShipXanh ERP (`app.shipxanh.com`)  
> **Trạng thái:** BAN HÀNH CHÍNH THỨC • DIÁTAXIS RUNBOOK LAYER  

---

## 1. Mục Đích & Phạm Vi Áp Dụng (Overview & Scope)

Runbook này quy định toàn bộ chu trình xử lý đơn hàng bán từ các sàn thương mại điện tử (Shopee, TikTok Shop, Lazada) và bán lẻ tại quầy (POS) tập trung tại một đầu mối duy nhất:
- Chuẩn hóa luồng trạng thái 2 lớp (Trạng thái sàn TMĐT vs Trạng thái kho vận hành).
- Hướng dẫn chi tiết 5 bước tác nghiệp từ lúc phát sinh đơn mới đến khi bàn giao bưu tá.
- Đặc tả kỹ thuật các API endpoint, D1 schema, cơ chế in nhãn A6 và cơ chế chống thất thoát, trễ hạn SLA.

---

## 2. Mô Hình Phân Tầng Trạng Thái 2 Lớp (Dual-Layer State Model)

Hệ thống vận hành song song 2 lớp trạng thái để đảm bảo dữ liệu sàn đồng bộ nhưng kho vẫn quản lý được tiến độ vật lý:

### Lớp 1: Trạng Thái Sàn TMĐT (`order_status`)
- `UNPAID`: Đơn chưa thanh toán (chờ người mua chuyển khoản/xác nhận).
- `READY_TO_SHIP`: Đơn đã thanh toán/COD hợp lệ, sàn yêu cầu người bán giao hàng.
- `PROCESSED`: Đơn đã được xác nhận và cấp mã vận đơn trên sàn.
- `SHIPPED` / `TO_CONFIRM_RECEIVE`: Đơn đã bàn giao bưu tá và đang luân chuyển.
- `DELIVERED`: Đơn đã giao thành công tới người mua.
- `COMPLETED`: Đơn hoàn tất, sàn đã quyết toán tiền về ví shop.
- `CANCELLED` / `IN_CANCEL`: Đơn bị người mua/sàn huỷ hoặc đang yêu cầu huỷ.

### Lớp 2: Trạng Thái Kho Vận Hành (`warehouse_status`)
- `CHO_XAC_NHAN`: Đơn mới về kho, chưa tạo mã vận đơn với hãng vận chuyển.
- `CHO_IN_DON`: Đã gọi API sàn lấy mã vận đơn (Tracking Number), chờ in phiếu gửi.
- `DA_IN_DON`: Đã in phiếu gửi hàng A6, đơn chuyển sang trạng thái nhặt hàng.
- `CHO_DONG_GOI`: Hàng đã nhặt về bàn đóng gói.
- `DA_DONG_GOI`: Đã đóng hộp, dán nhãn niêm phong (đã quay video đóng gói).
- `CHO_GIAO_HANG`: Kiện hàng đã gom vào bao/sọt chờ shipper lấy.
- `DA_BAN_GIAO`: Shipper đã ký nhận biên bản bàn giao (Handover Manifest).

```mermaid
flowchart LR
    A["Đơn mới sàn (READY_TO_SHIP)"] --> B["Tab: Chưa Xử Lý (CHO_XAC_NHAN)"]
    B -- "Chuẩn bị hàng (Lấy MVĐ)" --> C["Tab: Đã Xử Lý (CHO_IN_DON)"]
    C -- "In phiếu gửi A6" --> D["Đã In (DA_IN_DON)"]
    D -- "Nhặt hàng & Đóng hộp" --> E["Tab: Đã Đóng Gói (DA_DONG_GOI)"]
    E -- "Xuất biên bản bàn giao" --> F["Bàn giao bưu tá (SHIPPED)"]
```

---

## 3. Quy Trình Thao Tác Nghiệp Vụ 5 Bước (Standard Operating Procedure)

### Bước 1: Tiếp Nhận & Lọc Đơn Hàng Mới (Tab `Chưa Xử Lý`)
1. **Kiểm tra bộ đếm tab**:
   - Truy cập phân hệ **Đơn Hàng TMĐT** -> **Quản lý đơn bán** (`#order-list`).
   - Nhìn tab `CHỜ LẤY HÀNG [Tổng] [Hỏa tốc]` và subtab `Chưa Xử Lý (X)`.
2. **Ưu tiên đơn Hỏa tốc**:
   - Nhận diện huy hiệu đỏ **`🔥 Hỏa tốc`** trên đầu mã đơn hàng (các đơn vị vận chuyển: *SPX Instant*, *SPX Express - Trong Ngày*, *Ahamove*, *GrabExpress*).
   - Bấm nút **`⚡ In đơn hoả tốc`** trên thanh công cụ để lọc riêng và xử lý ngay lập tức (SLA cam kết giao trong 1 - 2 giờ).
3. **Lọc theo tiêu chí vận hành**:
   - Lọc theo từng Shop (Gia Dụng Huy Vân, chihuy2309, phambich2312...).
   - Lọc theo Sàn (Shopee, TikTok, Lazada).
   - Kiểm tra cảnh báo hết hàng hoặc cảnh báo yêu cầu huỷ đơn (`IN_CANCEL`).

### Bước 2: Chuẩn Bị Hàng & Lấy Mã Vận Đơn (Shipment Arrangement)
1. **Thao tác đơn lẻ**:
   - Tại cột *Mã Vận Đơn & Vận Hành Kho*, bấm nút xanh **`📦 Chuẩn bị hàng`**.
2. **Thao tác hàng loạt**:
   - Tích chọn checkbox ở cột đầu tiên (hoặc tích ô chọn tất cả ở đầu bảng).
   - Bấm nút cam nổi bật **`📦 Chuẩn bị hàng loạt`** trên thanh công cụ.
3. **Luồng xử lý hệ thống**:
   - Hệ thống gửi request đến `POST /api/v1/orders/arrange-shipment`.
   - Worker ký số HMAC gọi API chính thức của sàn:
     - Shopee: `v2.logistics.init` (chọn hình thức `dropoff` gửi tại bưu cục hoặc `pickup` bưu tá đến lấy).
     - TikTok Shop: `POST /api/fulfillment/rct/package/ship`.
     - Lazada: `POST /order/pack` & `POST /order/package/rts`.
   - Sàn phản hồi cấp **Mã Vận Đơn (Tracking Number)** và URL file in phiếu gửi.
   - Đơn tự động nhảy từ subtab `Chưa Xử Lý` sang subtab **`Đã Xử Lý`**.

### Bước 3: Xuất Danh Sách Nhặt Hàng (Picking / Pick List)
1. **Mục đích**: Tránh việc nhân viên kho phải cầm từng đơn lẻ đi tìm hàng, hệ thống gom tổng số lượng cần lấy theo từng SKU.
2. **Thao tác**:
   - Tại subtab `Đã Xử Lý`, bấm nút **`🧺 Nhặt hàng`** trên thanh công cụ.
   - Chọn *Mẫu phiếu nhặt hàng*:
     - **Mẫu tổng hợp (Summary Pick List)**: Gom nhóm theo SKU, Tên phân loại, Vị trí kệ kho (Bin/Rack), Tổng số lượng cần nhặt (ví dụ: SKU `K259_PHICHCAM90DO` cần nhặt 15 cái).
     - **Mẫu chi tiết từng đơn (Order-by-Order Pick List)**: Liệt kê kèm mã đơn hàng.
3. **Tác nghiệp kho**:
   - Nhân viên cầm phiếu nhặt hàng (hoặc xem trên điện thoại) đi qua các kệ kho gom đủ sản phẩm về khu vực bàn đóng gói.

### Bước 4: In Phiếu Gửi Hàng Hàng Loạt (Thermal Label A6 Printing)
1. **Quy cách nhãn**: Nhãn in nhiệt khổ **A6 (100 x 150 mm)** hoặc nhãn cuộn A7.
2. **Thao tác in**:
   - Tích chọn các đơn hàng cần in trong subtab `Đã Xử Lý`.
   - Bấm nút xanh **`🖨 In phiếu sàn`** (hoặc **`In hàng loạt (A6)`**).
3. **Hệ thống tự động**:
   - Tải file PDF nhãn in từ CDN sàn hoặc tự render nhãn chuẩn bưu chính.
   - Gửi lệnh in trực tiếp đến máy in nhiệt (qua dịch vụ WebPrint / QZ Tray hoặc mở PDF xem trước).
   - Cập nhật trường `printed_at = CURRENT_TIMESTAMP` và `warehouse_status = 'DA_IN_DON'`.
   - Dưới mã đơn hàng hiển thị nhãn xanh lá: **`Đã in • Đã chia nhặt`** kèm thời gian in (ví dụ: `09:29 21/11/2026`).

### Bước 5: Đóng Hộp, Dán Nhãn & Bàn Giao Vận Chuyển
1. **Đóng hộp & Dán nhãn**:
   - Đối chiếu sản phẩm thực tế với hình ảnh & SKU trên nhãn in A6.
   - Bỏ hàng vào hộp xốp/túi niêm phong, dán kín băng dính.
   - Chuyển qua máy quay video đóng gói (xem chi tiết tại Runbook Quay Video Đóng Gói).
2. **Xác nhận đã đóng gói**:
   - Bấm nút **`Xác nhận đã đóng`** trên dòng đơn (hoặc bấm **`📦 Đóng gói hàng loạt`**).
   - Đơn chuyển sang subtab **`Đã Đóng Gói`**.
3. **Xuất biên bản bàn giao (Handover Manifest)**:
   - Khi bưu tá (SPX, J&T, Viettel Post...) đến lấy hàng:
   - Vào mục **Phiếu giao / nhận** (`#delivery-bills`).
   - Lọc theo đơn vị vận chuyển tương ứng -> Bấm **`Tạo biên bản bàn giao`**.
   - In 02 bản biên bản tổng hợp: Liệt kê danh sách các mã vận đơn kèm chữ ký xác nhận của shipper và nhân viên kho (01 bản shop giữ, 01 bản shipper giữ để phòng thất lạc).

---

## 4. Đặc Tả Dữ Liệu & API Endpoints

### Bảng D1 `orders` (Trường cốt lõi phục vụ fulfillment)
| Tên cột | Kiểu dữ liệu | Ý nghĩa |
|---|---|---|
| `order_sn` | TEXT (PK) | Mã đơn hàng trên sàn (e.g. `261121TUFJT5XJ`) |
| `channel` | TEXT | Sàn TMĐT (`shopee`, `tiktok`, `lazada`) |
| `shop_id` | TEXT | ID gian hàng sở hữu đơn |
| `order_status` | TEXT | Trạng thái sàn (`READY_TO_SHIP`, `SHIPPED`...) |
| `warehouse_status`| TEXT | Trạng thái kho (`CHO_XAC_NHAN`, `DA_IN_DON`, `DA_DONG_GOI`...) |
| `shipping_carrier`| TEXT | Đơn vị vận chuyển (`SPX Express`, `SPX Instant`...) |
| `tracking_number` | TEXT | Mã vận đơn chính thức (e.g. `SPXVN06605250812B`) |
| `printed_at` | INTEGER | Timestamp thời điểm in phiếu A6 lần đầu |
| `packed_at` | INTEGER | Timestamp thời điểm đóng hộp hoàn tất |
| `dispatched_at` | INTEGER | Timestamp thời điểm bàn giao cho shipper |

### API Endpoints
- `GET /api/v1/orders`: Danh sách đơn hàng hỗ trợ phân trang, lọc theo trạng thái sàn và trạng thái kho.
- `POST /api/v1/orders/arrange-shipment`: Gửi lệnh chuẩn bị hàng lên sàn TMĐT để lấy Mã Vận Đơn.
- `POST /api/v1/orders/batch-print`: Sinh PDF gộp nhãn in nhiệt A6 và đánh dấu cờ `printed_at`.
- `POST /api/v1/orders/pack`: Xác nhận đóng gói kiện hàng.
- `POST /api/v1/orders/handover-manifest`: Tạo biên bản bàn giao theo từng hãng vận chuyển.

---

## 5. Danh Sách Phím Tắt & Thao Tác Tiện Ích Kho
- `Click icon 📋`: Tự động sao chép tức thì Mã Đơn, Mã SKU, Mã Vận Đơn hoặc Tên Khách Hàng.
- `Nút 📝 Ghi chú`: Mở nhanh cửa sổ thêm ghi chú nội bộ cho đơn hàng (ví dụ: *"khách dặn giao buổi chiều"*, *"tặng kèm quà tri ân"*).
- `Nút 💬 Chat`: Mở hộp thoại chat đa kênh với người mua trên sàn tương ứng.
- `Nút 🔗 Link sàn`: Mở trực tiếp trang chi tiết đơn hàng trên Seller Center của sàn.
