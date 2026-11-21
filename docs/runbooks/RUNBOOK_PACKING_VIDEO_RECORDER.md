# Runbook Nghiệp Vụ & Kỹ Thuật: Quay Video Đóng Gói Đơn Hàng (Packing Video Recording)

> **Mã quy trình:** `RB-SHV-RECORDER-02`  
> **Hệ thống áp dụng:** OmiHub ERP — Shop Huy Vân (`apps/fe/dashboard.html` & Cloudflare R2)  
> **Tiêu chuẩn đối chiếu:** Khảo sát thực tế hệ thống ShipXanh ERP (`/dashboard/recorder` & `/dashboard/recorder/list`)  
> **Trạng thái:** BAN HÀNH CHÍNH THỨC • DIÁTAXIS RUNBOOK LAYER  

---

## 1. Mục Đích & Giá Trị Vận Hành (Purpose & Business Value)

Tính năng **Quay Video Đóng Gói Đơn Hàng** được thiết kế nhằm giải quyết bài toán nhức nhối nhất trong bán hàng TMĐT:
1. **Chống thất thoát & Đóng nhầm hàng**: Khi nhân viên quét mã vận đơn, màn hình lập tức hiển thị ảnh và danh sách chi tiết các mặt hàng trong đơn để kiểm đếm trước khi đóng hộp.
2. **Kháng cáo khiếu nại sàn thành công 100%**: Khi người mua yêu cầu hoàn tiền với lý do *"giao thiếu hàng"*, *"giao sai mẫu"* hoặc *"bên trong hộp rỗng/tráo hàng"*, video ghi lại toàn bộ quá trình đóng gói có gắn Watermark mã đơn hàng, mã vận đơn và mốc thời gian thời gian thực chính là bằng chứng pháp lý duy nhất được Shopee, TikTok Shop và Lazada chấp thuận bồi hoàn.
3. **Thao tác rảnh tay (Hands-Free Operation)**: Nhân viên đóng gói không cần chạm tay vào chuột hay bàn phím, toàn bộ lệnh bắt đầu - kết thúc - lưu trữ đều được điều khiển qua **Máy quét mã vạch (Barcode Scanner)**.

---

## 2. Thiết Lập Phần Cứng Tại Bàn Đóng Gói (Hardware Setup)

Mỗi bàn đóng gói cần trang bị đồng bộ các thiết bị sau:
- **01 Camera quay góc rộng**: Webcam Full HD 1080p (Logitech C920, C922 hoặc tương đương) gắn trên tay đỡ cố định cao 60 - 80cm, hướng vuông góc xuống mặt bàn đóng gói.
- **01 Máy quét mã vạch (Barcode Scanner)**: Máy quét 1D/2D cổng USB hoặc Bluetooth hỗ trợ đọc mã vạch Code 128 / QR Code trên phiếu gửi bưu chính (tự động đính kèm ký tự `Enter` sau khi quét).
- **01 Màn hình hiển thị**: Màn hình đặt đối diện tầm mắt nhân viên để quan sát live preview camera và danh sách mặt hàng cần đóng gói.
- **Ánh sáng**: Đèn chiếu sáng trực tiếp mặt bàn, đảm bảo nhìn rõ nhãn hàng hóa và phiếu gửi A6.

---

## 3. Quy Trình Vận Hành 3 Bước Tại Bàn Đóng Gói (Packer SOP)

```mermaid
sequenceDiagram
    autonumber
    actor NV as Nhân Viên Đóng Gói
    participant Scanner as Máy Quét Barcode
    participant FE as Màn Hình Ghi Hình (OmiHub)
    participant Camera as Webcam WebRTC
    participant Backend as Cloudflare Worker & R2

    NV->>Scanner: Quét mã vận đơn / mã đơn trên phiếu A6
    Scanner->>FE: Gửi chuỗi barcode (e.g. SPXVN06605250812B)
    FE->>Camera: Bắt đầu MediaRecorder (Ghi hình)
    FE->>Backend: Lấy thông tin đơn hàng & sản phẩm
    Backend-->>FE: Trả về thumbnail, tên hàng, SKU, số lượng
    FE-->>NV: Hiển thị sản phẩm đối chiếu + Watermark trên video
    NV->>NV: Kiểm đếm hàng, giơ trước camera & đóng hộp dán băng keo
    NV->>Scanner: Quét mã kết thúc (hoặc quét mã đơn kế tiếp)
    Scanner->>FE: Dừng ghi hình (MediaRecorder.stop)
    FE->>Backend: Tải file WebM lên R2 & cập nhật D1
    Backend-->>FE: Xác nhận đã lưu video & đổi trạng thái "Đã đóng gói"
```

### Bước 1: Quét Mã Bắt Đầu & Đối Soát Sản Phẩm
1. Cầm phiếu gửi hàng A6 (đã in từ bước fulfillment).
2. Dùng máy quét mã vạch quét vào **Mã Vận Đơn** hoặc **Mã Đơn Hàng** trên phiếu gửi.
3. **Phản hồi tức thì từ OmiHub**:
   - Âm thanh: Phát tiếng *"Bíp"* báo nhận diện thành công.
   - Camera: Tự động kích hoạt ghi hình (`MediaRecorder.start()`), đèn đỏ trạng thái `● REC` nhấp nháy.
   - Màn hình đối chiếu: Hiển thị nổi bật danh sách sản phẩm cần đóng gói:
     - Ảnh thumbnail sắc nét.
     - Tên phân loại sản phẩm in đậm.
     - Số lượng nổi bật màu cam (ví dụ: `x 5`, `x 2`).
   - Watermark nhúng trực tiếp lên video:
     - `Mã đơn: 261121TUFJT5XJ`
     - `MVĐ: SPXVN06605250812B`
     - `Thời gian: 08:14:22 21/11/2026`
     - `Shop: GIA DỤNG HUY VÂN`

### Bước 2: Thao Tác Đóng Hàng Trước Ống Kính
1. Cầm từng sản phẩm giơ trước ống kính camera trong 2 - 3 giây để ghi hình rõ ràng bao bì, tem nhãn và số lượng.
2. Xếp hàng hóa cẩn thận vào thùng carton / túi niêm phong kèm mút xốp chống sốc.
3. Dán băng keo niêm phong kín các mép hộp.
4. Dán phiếu gửi hàng A6 lên mặt trên của hộp và miết phẳng.

### Bước 3: Quét Mã Hoàn Tất & Tự Động Lưu Trữ
1. Nhân viên thực hiện một trong hai cách:
   - **Cách 1 (Tự động liên tục)**: Cầm phiếu gửi của **đơn hàng tiếp theo** và quét. Hệ thống sẽ tự động đóng gói file video của đơn cũ, tải lên lưu trữ, đồng thời mở phiên quay cho đơn mới ngay lập tức.
   - **Cách 2**: Quét mã vạch lệnh chuyên dụng `[STOP_PACKING]` dán sẵn ở góc bàn kho (hoặc nhấn phím `Space`).
2. **Hệ thống xử lý ngầm trong 1.5 giây**:
   - Đóng gói luồng video thành file `video/webm` (chuẩn nén VP9/VP8 bitrate tối ưu dung lượng).
   - Tải file lên **Cloudflare R2 Storage**:
     - Đường dẫn: `videos/packing/2026-11-21/{shop_id}/{order_sn}_{tracking_number}.webm`.
   - Ghi bản ghi vào bảng D1 `packing_videos`.
   - Tự động cập nhật `orders.warehouse_status = 'DA_DONG_GOI'` (chuyển sang subtab *Đã Đóng Gói*).

---

## 4. Quy Trình Tra Cứu & Kháng Cáo Khiếu Nại Sàn (Dispute Resolution)

Khi nhận được thông báo khiếu nại từ sàn (*Yêu cầu Trả hàng / Hoàn tiền*):
1. Nhân viên CSKH vào phân hệ **Quay Video** -> **Danh sách video** (`#recorder-list`) hoặc vào **Quản lý trả hàng** (`#order-return`).
2. Nhập Mã Đơn Hàng hoặc Mã Vận Đơn vào ô tìm kiếm.
3. Kết quả hiển thị:
   - Xem video trực tiếp trên trình duyệt (tốc độ cao nhờ Cloudflare R2 CDN toàn cầu).
   - Nút **`⬇ Tải video về máy`**.
   - Nút **`🔗 Tạo link video bằng chứng`** (Sinh link Signed URL có hạn dùng 7 ngày của R2).
4. Sao chép đường link bằng chứng dán vào ô *Bằng chứng người bán* trên trang Khiếu nại Shopee / TikTok Shop / Lazada kèm nội dung mẫu:
   > *"Kính gửi Bộ phận Khiếu nại, Shop Huy Vân xin gửi video ghi hình quá trình đóng gói đơn hàng [Mã Đơn], mã vận đơn [Mã Vận Đơn]. Trong video thể hiện rõ kiện hàng được đóng đủ [Số lượng] sản phẩm [Tên sản phẩm], dán tem niêm phong nguyên vẹn lúc [Thời gian]. Kính đề nghị sàn từ chối yêu cầu hoàn tiền vô lý của người mua và bồi hoàn tiền hàng cho shop. Trân trọng cảm ơn!"*

---

## 5. Kiến Trúc Kỹ Thuật & Tối Ưu Chi Phí Đám Mây (Cloudflare R2 & D1)

### Mô Hình Lưu Trữ R2 Không Tốn Phí Băng Thông (Zero Egress Fee)
- **Chuẩn định dạng**: Video được ghi bằng HTML5 `MediaRecorder API` với định dạng `video/webm;codecs=vp9,opus`.
- **Thông số nén**: Độ phân giải HD 720p (1280x720) @ 24fps, bitrate 900 kbps. Một video đóng gói tiêu chuẩn dài 30 - 45 giây chỉ chiếm dung lượng khoảng **3.5 MB - 5 MB**.
- **Không tốn phí tải ra (Zero Egress)**: Cloudflare R2 miễn phí 100% băng thông tải video ra ngoài (khác biệt hoàn toàn so với AWS S3 hay Google Cloud Storage tính phí đắt đỏ khi xem video).
- **Chính sách tự động dọn vòng đời (R2 Lifecycle Rule)**: Video được cấu hình tự động xóa sau **45 ngày** (thời điểm tất cả các sàn TMĐT đã hoàn tất thời hạn khiếu nại), giúp chi phí lưu trữ duy trì ở mức tối thiểu.

### Bảng D1 `packing_videos`
```sql
CREATE TABLE IF NOT EXISTS packing_videos (
  video_id TEXT PRIMARY KEY,
  order_sn TEXT NOT NULL,
  tracking_number TEXT,
  shop_id TEXT NOT NULL,
  r2_object_key TEXT NOT NULL,
  duration_seconds INTEGER DEFAULT 0,
  file_size_bytes INTEGER DEFAULT 0,
  recorded_by TEXT,
  recorded_at INTEGER NOT NULL,
  created_at INTEGER DEFAULT (strftime('%s', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_packing_videos_order_sn ON packing_videos(order_sn);
CREATE INDEX IF NOT EXISTS idx_packing_videos_tracking ON packing_videos(tracking_number);
```
