# Runbook: Quay video đóng gói đơn hàng (Packing Proof Recorder)

> **Mã quy trình:** `RB-SHV-RECORDER-03` · **Loại:** Operational runbook (Diátaxis runbook layer) · **Cập nhật:** R28 (khớp mã nguồn, không mô tả tính năng chưa có)
> **Nguồn sự thật (canonical):** `analytics/services/app/src/modules/packing/` (contract, service, routes) và `analytics/apps/fe/js/packing-recorder/packing-recorder.js`.
> Khi tài liệu này mâu thuẫn với mã chạy thật hoặc kết quả test, **mã + test thắng** (`Runtime Evidence > Code > Test > Docs`).

## 1. Mục đích

Quay video có watermark thời gian thực khi đóng gói để làm bằng chứng khiếu nại sàn. Thao tác bằng máy quét mã vạch kiểu bàn phím (keyboard wedge, gửi `Enter` sau mã). Video chỉ được tính là **đã lưu** khi máy chủ đã đọc lại và xác nhận.

## 2. Quy trình tại bàn đóng gói

1. Đăng nhập tài khoản nhân viên có quyền ghi hình (xem §4.1). Mở trang chứa `[data-shv-packing-recorder]`.
2. **Chọn gian hàng** trong ô "Chọn gian hàng đóng gói". Danh sách lấy từ `GET /api/v1/packing/shops` (chỉ shop tài khoản được phép). Nếu tài khoản có nhiều shop, hệ thống **không tự chọn**; quét mã khi chưa chọn sẽ bị từ chối. Nếu chỉ có đúng một shop thì được chọn sẵn.
3. Bấm **Bật camera**, cấp quyền camera (cần HTTPS hoặc localhost).
4. Quét **mã vận đơn hoặc mã đơn** trên phiếu:
   - Máy chủ tra đơn thật trong D1 (trong phạm vi shop đã chọn). Không có đơn → báo lỗi, **không quay**.
   - Đơn đã có video → từ chối, trừ khi quản lý kho tick "Quay lại đơn đã có video".
   - Hợp lệ → bắt đầu `MediaRecorder`, hiện **danh sách hàng cần đóng** (SKU, số lượng, tên, ảnh nếu có – lấy từ `order_items`) và watermark chạy theo thời gian thực.
5. Đóng hàng trước ống kính. Giữ tab trình duyệt hiển thị khi đang quay.
6. Kết thúc bằng một trong hai cách:
   - Quét mã của **đơn kế tiếp**: đơn cũ được chốt và tải lên nền, đơn mới bắt đầu ngay.
   - Quét mã lệnh dừng `SHV_STOP_PACKING` (cấu hình bằng `stopCode`) hoặc bấm **Kết thúc & lưu**.
7. Chờ thông báo xanh "máy chủ đã xác nhận". Video lỗi hiện trong "Video đang chờ lưu" với nút **Thử lại** / **Tải về máy**; không đóng tab khi còn mục chờ.

Phản hồi âm thanh (WebAudio, tùy chọn): bíp cao = bắt đầu quay; bíp trung = kết thúc/đã lưu; bíp trầm = lỗi/từ chối.

## 3. Tra cứu và xem lại (khiếu nại)

- Ô "Tra cứu video đóng gói" tìm theo **tiền tố** mã đơn hoặc mã vận đơn (`GET /api/v1/packing/videos`), phân trang.
- **Xem video** tải bằng request có Bearer token rồi phát từ `blob:` URL. **Không có link công khai**; chưa có nút tải về, chưa có signed URL 7 ngày, chưa có lệnh `REDO_VIDEO` (không dùng các mô tả cũ).

## 4. Tham chiếu kỹ thuật

### 4.1 Endpoint (gắn tại `/api/v1/packing`, sau middleware JWT `/api/v1/*`)

| Method & path | Mục đích | Vai trò được phép |
|---|---|---|
| `GET /shops` | Shop trong phạm vi tài khoản (`shopId`, `shopName`, `channel`; không có credential) | ADMIN, WAREHOUSE_LEAD, PACKER, OPERATOR, CSKH |
| `GET /orders/resolve?code=&shop_id=` | Tra đơn từ mã quét; trả `shopName`, `hasVideo`, `items[]` | như trên |
| `POST /videos?code=&shop_id=&duration_ms=&sha256=&replace=` | Tải video (body nhị phân, tối đa 48 MiB) | ADMIN, WAREHOUSE_LEAD, PACKER, OPERATOR; `replace=true` chỉ ADMIN, WAREHOUSE_LEAD |
| `GET /videos?search=&shop_id=&page=&limit=` | Danh sách đơn có video (limit ≤ 100) | ADMIN, WAREHOUSE_LEAD, PACKER, OPERATOR, CSKH |
| `GET /videos/stream?code=&shop_id=` | Phát video, hỗ trợ `Range` (206) | như `GET /videos` |

Mọi route yêu cầu phiên nhân viên (thiếu token → 401), kiểm tra role (403) và giới hạn theo `allowedShopIds` (đơn ngoài phạm vi → 404). Phản hồi dùng envelope chuẩn; lỗi nghiệp vụ có `error.details.packingCode`.

### 4.2 Lưu trữ

- **R2:** bucket `EVIDENCE_BUCKET` (dự phòng `BUCKET`). Key: `videos/{shopId}/{YYYY-MM-DD}/{orderSn}_{tracking}_{epochMs}.{webm|mp4}`. `Cache-Control: private, no-store`. Metadata đối tượng có `sha256`, `orderId`, `operatorId`.
- **D1:** liên kết duy nhất là cột `orders.pack_proof_video_key`. **Không có bảng `packing_videos`**. Nhật ký ở `audit_logs` (`PACKING_VIDEO_UPLOADED`, `PACKING_VIDEO_ROLLED_BACK`).
- Recorder **không đổi** `orders.status` / `orders.warehouse_status` (thuộc Order/Status Core). Không có trạng thái `DA_DONG_GOI`.
- Migration `0006_packing_proof_index.sql` tạo index riêng cho tra cứu. **Chỉ mới được viết**; áp dụng lên D1 thật cần chủ dự án phê duyệt (production đang fail-closed).

### 4.3 Toàn vẹn và phục hồi lỗi (upload)

1. Kiểm tra byte thật (WebM EBML `1A45DFA3` hoặc MP4 `ftyp`), 1 KiB ≤ kích thước ≤ 48 MiB; so SHA-256 client với server (`PACK_VIDEO_HASH_MISMATCH`).
2. Tra đơn trong phạm vi → ghi R2 → `UPDATE` D1 dạng CAS (`WHERE pack_proof_video_key` = giá trị cũ) cùng dòng audit trong một `batch`.
3. **Đọc lại**: D1 phải giữ đúng key và R2 `head` phải đúng kích thước. Thất bại → **rollback CAS** về key cũ, ghi audit rollback, xóa đối tượng mới; video cũ giữ nguyên (chỉ xóa sau khi bản mới đã xác nhận).
4. Kết quả `batch` không rõ (timeout sau commit): đọc lại D1; nếu đã liên kết thì tiếp tục xác minh; nếu không đọc được D1 thì **giữ** đối tượng (không để con trỏ treo).
5. **Gửi lại là an toàn:** cùng byte + cùng SHA-256 với video đã commit → trả `idempotentReplay: true`, không ghi trùng.

| `packingCode` | HTTP | Ý nghĩa |
|---|---|---|
| `PACK_CODE_REQUIRED` | 400 | Thiếu mã quét |
| `PACK_ORDER_NOT_FOUND` | 404 | Không có đơn trong phạm vi |
| `PACK_ORDER_AMBIGUOUS` | 409 | Mã trùng nhiều shop → cần `shop_id` |
| `PACK_VIDEO_EMPTY` / `_TOO_SMALL` / `_INVALID_FORMAT` | 400 | Dữ liệu không hợp lệ |
| `PACK_VIDEO_HASH_MISMATCH` | 400 | Byte nhận khác SHA-256 client |
| `PACK_VIDEO_TOO_LARGE` | 413 | > 48 MiB |
| `PACK_VIDEO_EXISTS` | 409 | Đã có video khác / xung đột đồng thời |
| `PACK_VIDEO_NOT_FOUND` | 404 | Đơn chưa có video hoặc đối tượng R2 mất |
| `PACK_STORAGE_FAILED` / `PACK_PERSIST_FAILED` | 500 | Lỗi R2 / D1 (gửi lại an toàn) |
| `PACK_READBACK_MISMATCH` | 500 | Đọc lại không khớp; đã rollback |
| `PACK_ROLLBACK_FAILED` | 500 | Rollback không hoàn tất; đối tượng được giữ, gửi lại sẽ hội tụ |

### 4.4 Trình ghi hình (client)

- Camera → `<video>` ẩn → vẽ lên `<canvas>` (≤ 960 px rộng, 15 fps) → `canvas.captureStream()` → `MediaRecorder` (VP9/VP8 WebM, dự phòng MP4), 800 kbps. Tự dừng khi đủ 7 phút hoặc 44 MB.
- **Watermark vẽ mỗi khung hình:** mã đơn, mã vận đơn, tên shop + nhân viên, dòng hàng đầu tiên (SKU × SL, kèm số dòng còn lại và tổng SL), thời lượng, đồng hồ `HH:mm:ss dd/MM/yyyy`, chấm `REC`.
- Tải lên tối đa 3 lần (chờ 2 s, 5 s); chỉ báo thành công khi phản hồi có `verified: true`, đúng kích thước và đúng SHA-256.
- Vòng lặp vẽ dùng `setInterval`; tab bị ẩn có thể giảm tốc độ khung hình (giao diện có cảnh báo).
- R2 lifecycle 45 ngày **chưa được cấu hình bởi mã này**; nếu cần phải cấu hình riêng trong Cloudflare qua InfraGuard.

## 5. Kiểm chứng sau thay đổi

```powershell
cd E:\ShopHuyVan\analytics
node --test tests/integration/packing-recorder.test.ts tests/integration/r28-f02-packing-recovery.test.ts
node tests/browser/packing-recorder.browser.mjs   # Chrome hiển thị, camera giả, tự dọn test-tmp
```

Bằng chứng browser E2E: `E:\ShopHuyVan\output\evidence\packing-recorder-browser-e2e\` (`report.json`, ảnh khung hình phát lại có watermark).
