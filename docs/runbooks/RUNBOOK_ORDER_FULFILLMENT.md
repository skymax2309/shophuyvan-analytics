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
   - Hệ thống mở modal **Phân công nhặt hàng**:
     - Cho phép chọn nhân viên kho phụ trách (*Nhân viên kho 1*, *Nhân viên kho 2*...).
     - Nhập ghi chú dặn dò (ưu tiên gom đơn hỏa tốc trước, chú ý sản phẩm dễ vỡ...).
     - Bấm **`Lưu & Xuất phiếu nhặt`** để chuyển sang giao diện danh sách nhặt hàng gom đơn.
3. **Mẫu phiếu nhặt hàng**:
   - **Mẫu tổng hợp (Summary Pick List)**: Gom nhóm theo SKU, Tên phân loại, Vị trí kệ kho (Bin/Rack), Tổng số lượng cần nhặt (ví dụ: SKU `K259_PHICHCAM90DO` cần nhặt 15 cái).
   - **Mẫu chi tiết từng đơn (Order-by-Order Pick List)**: Liệt kê kèm mã đơn hàng.
4. **Tác nghiệp kho**:
   - Nhân viên cầm phiếu nhặt hàng (hoặc xem trên điện thoại) đi qua các kệ kho gom đủ sản phẩm về khu vực bàn đóng gói.

### Bước 4: In Phiếu Gửi Hàng Hàng Loạt (Thermal Label A6 Printing)
1. **Quy cách nhãn**: Nhãn in nhiệt khổ **A6 (100 x 150 mm)** hoặc nhãn cuộn A7.
2. **Thao tác in**:
   - Tích chọn các đơn hàng cần in trong subtab `Đã Xử Lý`.
   - Bấm nút cam nổi bật **`🖨 In phiếu sàn`**.
   - Cửa sổ in mở ra với 3 tab: `Chưa in`, `Đã in`, `Tất cả` kèm số lượng đơn được tính toán tự động.
   - Bấm **`Bắt đầu IN`** (hoặc **`In lại`** nếu muốn in lại các đơn đã in trước đó).
   - Bấm liên kết **`🎨 Tuỳ chỉnh phiếu giao hàng`** để mở Drawer Watermark chỉnh sửa nội dung đóng dấu trên tem.
3. **Hệ thống tự động**:
   - Tải file PDF nhãn in từ CDN sàn hoặc render nhãn chuẩn bưu chính có đóng dấu Watermark & Hotline.
   - Gửi lệnh in trực tiếp đến máy in nhiệt.
   - Cập nhật trường `printed_at = CURRENT_TIMESTAMP` và `warehouse_status = 'DA_IN_DON'`.
   - Dưới mã đơn hàng hiển thị nhãn xanh lá: **`Đã in • Đã chia nhặt`** kèm thời gian in (ví dụ: `09:29 21/11/2026`).

### Bước 5: Đóng Hộp, Dán Nhãn & Bàn Giao Vận Chuyển
1. **Đóng hộp & Dán nhãn**:
   - Bấm nút **`👀 Xem hàng`** để đối chiếu nhanh hình ảnh, variant, SKU và số lượng của các đơn đã chọn (hỗ trợ bật/tắt checkbox **Gộp SKU**).
   - Đối chiếu sản phẩm thực tế với hình ảnh & SKU trên nhãn in A6.
   - Bỏ hàng vào hộp xốp/túi niêm phong, dán kín băng dính.
   - Chuyển qua máy quay video đóng gói (xem chi tiết tại Runbook Quay Video Đóng Gói).
2. **Xác nhận đã đóng gói**:
   - Bấm nút **`Xác nhận đã đóng`** trên từng dòng đơn, hoặc bấm nút **`📦 Đóng gói hàng loạt`** trên thanh công cụ để mở ngăn kéo xử lý hàng loạt:
     - Ngăn kéo hỗ trợ 4 tab nghiệp vụ: `Đóng gói`, `Hoàn hàng`, `Tạo phiếu giao`, `Tạo phiếu hoàn`.
     - Tự động nạp toàn bộ danh sách mã vận đơn của các đơn đang tick chọn.
     - Bấm nút **`🚀 Xử lý`**: Hệ thống chuyển toàn bộ đơn sang trạng thái `CHO_GIAO_HANG` (subtab `Đã Đóng Gói`) và kích hoạt camera quay video đóng gói tự động.
3. **Xuất biên bản bàn giao (Handover Manifest)**:
   - Khi bưu tá (SPX, J&T, Viettel Post...) đến lấy hàng:
   - Vào mục **Phiếu giao / nhận** (`#delivery-bills`) hoặc bấm nút `⋮` -> `📄 In phiếu giao nhận vận chuyển`.
   - Lọc theo đơn vị vận chuyển tương ứng -> Bấm **`Tạo biên bản bàn giao`**.
   - In 02 bản biên bản tổng hợp: Liệt kê danh sách các mã vận đơn kèm chữ ký xác nhận của shipper và nhân viên kho (01 bản shop giữ, 01 bản shipper giữ để phòng thất lạc).

---

## 4. Đặc Tả Chi Tiết 7 Công Cụ Vận Hành (Toolbar Action Suite & Modals)

Dưới đây là đặc tả chi tiết giao diện và thao tác của từng công cụ trong thanh thao tác quản lý đơn hàng:

```mermaid
flowchart TD
    subgraph Toolbar["Thanh Công Cụ Fulfillment"]
        B1["🖨️ In phiếu sàn"]
        B2["📋 Nhặt hàng"]
        B3["👁️ Xem hàng"]
        B4["📦 Đóng gói hàng loạt"]
        B5["📱 In QR"]
        B6["⚙️ Cài đặt"]
        B7["⋮ Thao tác khác"]
    end

    B1 --> M1["Modal In Phiếu Sàn A6"]
    M1 -- "Tuỳ chỉnh phiếu giao hàng" --> D1["Drawer Chỉnh Sửa Watermark"]
    B2 --> M2["Modal Phân Công Nhặt Hàng"]
    B3 --> M3["Modal Xem Hàng & Gộp SKU"]
    B4 --> D2["Drawer Đóng Gói Hàng Loạt"]
    B5 --> M4["Modal Cấu Hình In Tem Mini 35x22mm"]
    B6 --> M4
    B7 --> Dropdown["Menu Dropdown: Đồng bộ sàn, Xuất Excel, Phiếu giao, Video R2"]
```

### 4.1. Công Cụ 1: `🖨️ In phiếu sàn` & `Drawer Chỉnh Sửa Watermark`
- **Modal In phiếu sàn (`#modal-print-shipping-label`)**:
  - Tiêu đề: *In Phiếu Giao Hàng Chuẩn Sàn (A6)*.
  - Hộp thông báo hỗ trợ: `📞 Hỗ trợ: 038.797.6660 - 032.880.3015 | 💡 Để có thể in lại đơn hàng trong 45 ngày, hãy in đơn sàn bằng OmiHub Cloud`.
  - Bộ lọc tab: `Chưa in` (mặc định), `Đã in`, `Tất cả`.
  - Dòng tóm tắt tự động: *Bạn đang chọn X đơn trong đó Y đơn đã in. Bạn có thể in lại nếu muốn.*
  - Bộ đếm: *Số đơn sẽ in: [N]*.
  - Các nút hành động: `In lại`, `Bắt đầu IN`, `Đóng`.
  - Liên kết tiện ích: `📜 Lịch sử in`, `⚡ In tự động`, `🎨 Tuỳ chỉnh phiếu giao hàng`.
- **Drawer Chỉnh sửa Watermark (`#drawer-edit-watermark`)**:
  - Trượt từ cạnh phải màn hình với công tắc bật/tắt: `Đang bật` (Toggle switch xanh).
  - Tab 3 sàn TMĐT: `🟠 Shopee`, `🎵 Tiktok`, `💜 Lazada`.
  - Nút `+ Tạo watermark`.
  - Danh mục mẫu:
    - `Mẫu 7` [icon bút chì] — Tag `Hình ảnh` — [icon thùng rác xóa]
    - `Mẫu 6` [icon bút chì] — Tag `Thông tin đơn hàng` — [icon thùng rác xóa]
    - `Mẫu 3` [icon bút chì] — Tag `Hình ảnh` — [icon thùng rác xóa]
    - `Mẫu 2` [icon bút chì] — Tag `Thông tin đơn hàng` — [icon thùng rác xóa]
  - Form chỉnh sửa nội dung:
    - *Lời nhắn mẫu trên tem:* `Lời nhắn mẫu: Vui lòng quay video mở kiện hàng để được hỗ trợ khiếu nại!`
    - *Hotline khiếu nại & đổi trả:* `0909 128 999`
  - Bản xem trước A6 (100×150mm) tương tác thời gian thực: Hiển thị logo hãng vận chuyển, mã phân loại `17-HY-101-C2`, mã vạch Code 128, mã QR, thông tin người gửi/nhận, danh sách sản phẩm, ô watermark dập nổi và banner đáy đen chữ trắng `Hotline khiếu nại và đổi trả sản phẩm | 0909 128 999`.

### 4.2. Công Cụ 2: `📋 Phân công nhặt hàng`
- **Modal Phân công nhặt hàng (`#modal-assign-picking`)**:
  - Tiêu đề: *Phân công nhặt hàng*.
  - Phụ đề: *Gom hàng của tất cả đơn chưa phân công rồi phân công cho người đi lấy trong kho*.
  - Trường `Người đi nhặt *`: Danh sách thả xuống gồm các nhân sự kho (*Nhân viên kho 1*, *Nhân viên kho 2*, *Quản lý kho*).
  - Trường `Ghi chú thêm`: Ô nhập văn bản lưu ý cho người lấy hàng.
  - Liên kết: `📜 Lịch sử nhặt hàng`.
  - Nút thao tác: `Hủy`, `Lưu & Xuất phiếu nhặt`.

### 4.3. Công Cụ 3: `👁️ Xem hàng`
- **Modal Xem hàng (`#modal-view-items`)**:
  - Tiêu đề: *Xem hàng*.
  - Thanh thao tác phía trên:
    - Nút `🖨️ In phiếu sàn`: Cho phép chuyển nhanh sang in phiếu ngay từ màn hình xem hàng.
    - Checkbox `Gộp SKU`: Tự động gom các mặt hàng trùng mã SKU từ nhiều đơn khác nhau lại thành 1 dòng duy nhất, cộng dồn tổng số lượng.
    - Ô tìm kiếm: `Tìm kiếm trong X mặt hàng, Y sản phẩm, Z đơn hàng`.
  - Danh sách mặt hàng trực quan:
    - Số thứ tự.
    - Ảnh thumbnail sản phẩm (nạp từ CDN Shopee/TikTok/Lazada).
    - Tên sản phẩm & phân loại (model name).
    - Mã SKU in đậm với màu nhận diện.
    - Huy hiệu số đơn chứa mặt hàng (ví dụ: `1 đơn`, `3 đơn`).
    - Số lượng tổng màu cam nổi bật (ví dụ: `x 2`, `x 4`).
  - Nút chân trang: `Đóng`, `📋 Xuất Phiếu Nhặt Hàng`.

### 4.4. Công Cụ 4: `📦 Đóng gói hàng loạt`
- **Drawer Đóng gói hàng loạt (`#drawer-batch-packing`)**:
  - Tiêu đề: *Đóng gói hàng loạt & Xử lý đơn*.
  - 4 tab nghiệp vụ kho:
    - `📦 Đóng gói`: Đổi trạng thái sang đã đóng gói.
    - `↩️ Hoàn hàng`: Xử lý đơn hoàn trả về kho.
    - `🚚 Tạo phiếu giao`: Gom đơn xuất biên bản bàn giao bưu tá.
    - `📦 Tạo phiếu hoàn`: Tạo danh sách hàng hoàn trả nhà cung cấp.
  - 4 chế độ nhập dữ liệu:
    - `Tìm kiếm đơn hàng`: Tìm theo mã hoặc khách hàng.
    - `Nhập nhanh`: Quét mã bằng súng barcode.
    - `Serial`: Quét số IMEI/Serial từng sản phẩm.
    - `Nhập danh sách`: Dán danh sách mã đơn hàng hoặc mã vận đơn (mỗi mã 1 dòng).
  - Vùng văn bản (Textarea): Tự động nạp sẵn mã vận đơn của các đơn hàng đang tick chọn ngoài bảng.
  - Thông báo hướng dẫn: *Sau khi bấm Xử lý, các đơn hàng sẽ được chuyển trạng thái sang ĐÃ ĐÓNG GÓI và kích hoạt Camera quay video bằng chứng R2 tự động.*
  - Nút hành động: `Đóng`, `🚀 Xử lý`.

### 4.5. Công Cụ 5: `📱 In QR` & `⚙️ Cài đặt in tem`
- **Modal Cấu hình in tem & Mã QR/Barcode (`#modal-thermal-barcode-config`)**:
  - Tiêu đề: *Cấu hình in tem & Mã QR/Barcode*.
  - Các thông số hình học tem mini:
    - `Rộng (mm)`: Mặc định `35` mm.
    - `Cao (mm)`: Mặc định `22` mm.
    - `Lề trên (mm)`: Mặc định `0` mm.
    - `Lề dưới (mm)`: Mặc định `0` mm.
  - Loại mã in:
    - `Mã QR` (hai chiều).
    - `Mã vạch (Barcode 128)` (một chiều).
  - Kích thước mã: Mặc định `32%`.
  - Cỡ chữ: Mặc định `12px`, Font chữ `Arial`.
  - Tùy chọn: `☑️ In SKU thay cho tên phân loại hàng`.
  - Bản xem trước tem nhiệt mini live (35×22mm): Tự động render mã QR / Barcode kèm mã vận đơn và tên quận/huyện để dán nhãn phụ.
  - Nút thao tác: `Đóng`, `🖨️ Bắt đầu in`.

### 4.6. Công Cụ 6: `⋮ Menu thao tác khác`
- **Menu Dropdown nổi (`#dropdown-more-order-menu`)**:
  - Nằm ở cuối thanh công cụ, mở ra danh sách tác vụ mở rộng:
    1. `🔄 Đồng bộ đơn mới từ sàn`: Kích hoạt job quét API lấy đơn mới tức thì từ Shopee, TikTok Shop, Lazada.
    2. `📊 Xuất file Excel`: Tải file `.xlsx` danh sách đơn hàng đã lọc phục vụ kế toán đối soát.
    3. `📄 In phiếu giao nhận vận chuyển`: Xuất biên bản bàn giao bưu chính.
    4. `🎥 Tra cứu video đóng gói R2`: Chuyển nhanh đến kho video bằng chứng đóng gói trên Cloudflare R2.

### 4.7. Thanh Công Cụ Động Thích Ứng (Dynamic Subtab Toolbar)
Thanh công cụ tự động chuyển đổi hiển thị các nút chức năng phù hợp với từng tiến trình kho:
- **Khi ở subtab `Chưa Xử Lý`**: Hiển thị `📦 Chuẩn bị hàng` (nút chính), `⚡ In đơn hoả tốc`, `👁️ Xem hàng`, `📋 Nhặt hàng`, `⚙️ Cài đặt`, `🌪️ Lọc`, `⚡ Hỏa tốc`.
- **Khi ở subtab `Đã Xử Lý`**: Hiển thị `🖨️ In phiếu sàn` (nút chính), `📋 Nhặt hàng`, `👁️ Xem hàng`, `📦 Đóng gói hàng loạt`, `📱 In QR`, `⚙️ Cài đặt`, `⋮`, `🌪️ Lọc`, `⚡ Hỏa tốc`.
- **Khi ở subtab `Đã Đóng Gói`**: Hiển thị `🚚 Tạo phiếu giao` (nút chính), `🖨️ In lại phiếu`, `👁️ Xem hàng`, `🎥 Xem video đóng gói`, `⚙️ Cài đặt`, `⋮`.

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
