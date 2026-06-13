# UI và UX

Tài liệu hợp nhất cho master prompt, design system, checklist production và responsive audit.

> Tài liệu này được hợp nhất ngày 2026-06-12. Nội dung nguồn được giữ nguyên theo từng mục để không mất lịch sử.

## Danh sách nguồn cũ

- `docs/shophuyvan-ui-master-prompt .md`
- `docs/ui-design-system.md`
- `docs/ui-production-checklist.md`
- `docs/archive/ui-responsive-audit.md`

---

## 1. Nguồn đã gộp: `shophuyvan-ui-master-prompt .md`

---
name: shophuyvan-ui-master-prompt
version: 2.0
applies-to: MỌI trang trong hệ thống ShopHuyVan
updated: 2026-05-26
---

### 🏛️ ShopHuyVan UI Master Prompt — Bộ Luật Giao Diện Tổng

> Prompt này áp dụng cho **toàn bộ hệ thống**: ADS, Khuyến mãi sàn, OMS, Product Master, Nhập hàng, Chat/CSKH, Báo cáo, Phân quyền, Import, Dashboard và mọi trang mới phát sinh.  
> **Đọc toàn bộ trước khi bắt đầu bất kỳ thao tác UI nào. Không được bỏ qua bất kỳ mục nào.**

---

#### 0. TRƯỚC KHI CODE — BẮT BUỘC TRẢ LỜI 4 CÂU HỎI

Trước khi viết một dòng code, phải trả lời rõ:

1. **Người dùng cần làm gì trên trang này?** (mục tiêu nghiệp vụ)
2. **Vấn đề/dữ liệu quan trọng nhất cần nhìn thấy ngay là gì?**
3. **Action chính của trang là gì?** (chỉ 1 primary action)
4. **Có action nào ghi thật lên sàn/hệ thống không?** (nếu có → phải có confirm)

Nếu không trả lời được → dừng lại, hỏi người dùng trước khi code.

---

#### 1. THÔNG TIN TUYỆT ĐỐI KHÔNG ĐƯỢC HIỂN THỊ TRÊN UI

Không bao giờ render các từ/dữ liệu sau ra giao diện người dùng cuối:

- `payload`, `endpoint`, `route`, `request_id`, `cache`, `guard`
- `read-model`, `Core`, `raw response`, `JSON`, raw log
- Token xác thực, permission key, schema database, table name
- Nút "Chi tiết kỹ thuật", debug panel, console output

Nếu cần hiển thị mã định danh: dùng nhãn ngắn gọn → `Mã thao tác: #1234`

---

#### 2. MÀU SẮC & DARK THEME — TOKEN BẮT BUỘC

```
Nền trang chính:     #06111f   (xanh đen sâu)
Nền card/panel:      #0a192b   hoặc   #071321
Border:              1px solid rgba(148, 163, 184, 0.10)
Border hover:        1px solid rgba(148, 163, 184, 0.20)

Text chính:          #ffffff   font-weight: 700–800
Text phụ/label:      #cbd5e1   font-weight: 400
Text mờ/ghi chú:     #94a3b8   font-size nhỏ hơn 1–2px

Badge Tốt/Chạy:      chữ #22c55e   nền rgba(34,197,94,0.15)
Badge Cảnh báo:      chữ #eab308   nền rgba(234,179,8,0.15)
Badge Lỗi/Nguy:      chữ #ef4444   nền rgba(239,68,68,0.15)
Badge Trung tính:    chữ #94a3b8   nền rgba(148,163,184,0.10)
```

**TUYỆT ĐỐI CẤM:**
- Card trắng trong vùng dark theme
- Badge màu đặc chói (solid green, solid red)
- Viền trắng dày > 1px
- Màu nền #000 thuần

---

#### 3. TYPOGRAPHY SCALE — CỐ ĐỊNH, KHÔNG TỰ Ý THAY ĐỔI

```
Số KPI chính:        28–32px   font-weight: 700   color: #ffffff
Tiêu đề trang (h1):  22–24px   font-weight: 700   color: #ffffff
Tiêu đề section:     16–18px   font-weight: 600   color: #ffffff
Label/header bảng:   13px      font-weight: 500   color: #94a3b8
Text thường (body):  14px      font-weight: 400   color: #cbd5e1
Text phụ/ghi chú:    12px      font-weight: 400   color: #94a3b8
Badge/chip:          11–12px   font-weight: 500
```

**TUYỆT ĐỐI CẤM:**
- Giảm font-size để né lỗi layout
- Số KPI cùng size với label mô tả
- Đoạn text dài > 1 dòng trong card KPI

---

#### 4. SPACING — KHÔNG ĐƯỢC TỰ Ý THAY ĐỔI

```
Padding trang:       24px (desktop)  16px (tablet)  12px (mobile)
Padding card:        16px
Gap giữa card:       12–16px
Border radius card:  12–16px
Border radius nút:   6–8px
Border radius input: 6–8px
Chiều cao nút:       36–44px
Chiều cao input:     40–44px
Chiều cao row bảng:  max 52px kể cả padding (xem mục 9)
```

**TUYỆT ĐỐI CẤM:**
- `float` hoặc chuỗi `<br>` để căn layout
- Height cố định cho nội dung động
- Phần tử dính sát nhau (gap: 0)
- `position: absolute/fixed` cho panel thông tin đè lên main content

---

#### 5. CẤU TRÚC MỌI TRANG — THỨ TỰ BẮT BUỘC

```
1. HEADER
   - Breadcrumb (nếu là sub-page)
   - Tiêu đề trang  +  mô tả ngắn 1 dòng
   - Timestamp cập nhật (góc phải)
   - Action chính (góc phải, xem mục 7)

2. FILTER BAR
   - Chỉ hiện bộ lọc chính (ngày, sàn, shop, trạng thái, tìm kiếm)
   - Bộ lọc nâng cao gom vào "Lọc thêm ▾"
   - Custom dropdown có count (không dùng native <select>)

3. SUMMARY CARDS (tối đa 6 card)
   - Mỗi card: 1 số chính + 1 label + 1 dòng phụ ngắn
   - Card có vấn đề → viền/nền nhẹ màu warning/danger
   - Không hiển thị card KPI khi giá trị = 0 và không actionable

4. TAB NAVIGATION (nếu có)
   - Tối đa 6 tab hiển thị cùng lúc
   - Nếu > 6 module: dùng tab cấp 1 (theo sàn/nhóm) + chip cấp 2
   - "Dọn cũ" / action quản lý → button riêng, không phải tab

5. MAIN CONTENT
   - Desktop: table đầy đủ
   - Tablet: compact table hoặc scroll ngang trong khung
   - Mobile: card list

6. DETAIL DRAWER / MODAL
   - Chỉ mở khi người dùng chủ động click xem sâu
   - Desktop: drawer bên phải
   - Mobile: fullscreen panel

7. LOADING / EMPTY / ERROR STATE
   - Bắt buộc có đủ 4 state: loading, empty, error, success
```

---

#### 6. SIDEBAR NAVIGATION

```
Width mở rộng:    200–220px
Width thu gọn:    56–64px (icon only)
Menu item:        1 dòng, truncate với ellipsis nếu dài, tooltip đầy đủ khi hover
Active state:     background rgba(99,102,241,0.15), border-left 3px màu primary
Border phân cách: 1px solid rgba(148,163,184,0.10) — không dùng viền trắng
```

---

#### 7. BUTTON — PHÂN CẤP BẮT BUỘC

**Mỗi trang chỉ có 1 PRIMARY button (action chính nhất).**

```
PRIMARY:    Màu solid primary (#2563eb hoặc theo token)
            Dùng cho: Tạo mới, Lưu, Xác nhận
            Vị trí: góc phải header

SECONDARY:  Viền mỏng, background trong suốt
            Dùng cho: Đồng bộ, Làm mới, Xuất file
            Icon + text ngắn

GHOST:      Không viền, không nền
            Dùng cho: Xem, Quay lại, action phụ trong bảng

DANGER:     Màu đỏ (outline hoặc solid tùy mức độ)
            Dùng cho: Xóa, Tạm dừng, Hủy — BẮT BUỘC có confirm modal
            
WARNING:    Màu vàng/cam outline
            Dùng cho: Áp dụng thay đổi lên sàn, Ghi đè dữ liệu thật
            BẮT BUỘC có preview trước + confirm modal

DISABLED:   Nhìn rõ không bấm được, có tooltip giải thích lý do ngắn
```

**Action ghi thật lên sàn/hệ thống (áp giá, tạm dừng campaign, đồng bộ ghi):**
→ KHÔNG ĐƯỢC dùng style PRIMARY xanh bình thường
→ Phải dùng WARNING hoặc DANGER
→ Phải có modal xác nhận hiển thị: "Sẽ thay đổi X trên sàn Y. Xác nhận?"

**Sau khi click bất kỳ action nào gọi API:**
→ Ngay lập tức: `disabled = true` + đổi text thành "Đang xử lý..."
→ Chỉ mở lại sau khi API trả về thành công hoặc thất bại

---

#### 8. BADGE — QUY TẮC NỘI DUNG

Badge phải nói **vấn đề thật** bằng ngôn ngữ nghiệp vụ:

```
✅ ĐÚNG:   "Lãi âm"  "ROAS thấp"  "Hết hàng"  "Sắp hết hạn"
            "Thiếu giá vốn"  "Chờ xử lý"  "Cần kiểm"  "Đang chạy"

❌ SAI:    "Giảm 30%"  "ID_ERR_402"  "status: 0"  "null"
            Badge kỹ thuật đứng một mình không giải thích gì
```

Badge cảnh báo tự động theo ngưỡng dữ liệu:
- Tồn kho = 0, đang chạy KM/ADS → badge đỏ "Hết hàng" + nền row nhẹ
- Tồn kho ≤ 5 → badge vàng "Sắp hết"
- Ngày kết thúc ≤ 7 ngày → badge vàng "Còn N ngày"
- Ngày đã qua → badge đỏ "Hết hạn"
- ROAS < ngưỡng → badge đỏ "ROAS thấp"

---

#### 9. BẢNG DỮ LIỆU — QUY TẮC BẮT BUỘC

**Căn lề:**
- Cột text (tên, SKU, shop, trạng thái): căn trái
- Cột số (tiền, %, số lượng, ROAS, ACOS): căn phải + `font-variant-numeric: tabular-nums`
- Header cột số: căn phải khớp với data

**Row height:**
- Tối đa 52px kể cả padding
- Nếu có > 2 action trong 1 row → gom từ action thứ 3 vào dropdown `⋯`
- KHÔNG để action button xếp 2 hàng trong cùng 1 row

**Cột action:**
- Tối đa 2 button inline (thường là "Xem" + "⋯")
- Action nguy hiểm (áp giá, tạm dừng, xóa) nằm trong dropdown `⋯`, không phải button nổi

**Cột tên sản phẩm dài:**
- `max-width` + `overflow: hidden` + `text-overflow: ellipsis` + `white-space: nowrap`
- Tooltip đầy đủ khi hover
- Phần variant/phân loại → badge nhỏ inline hoặc cột riêng, không lặp lại trong tên

**Hover row:** `background: rgba(255, 255, 255, 0.02)`

**Sort:** Click header cột số để sort. Hiển thị icon ↑↓.

**Desktop:** table đầy đủ
**Tablet:** table scroll ngang trong khung có `overflow-x: auto`
**Mobile:** chuyển thành card list

---

#### 10. SUMMARY CARD — QUY TẮC

- Tối đa **6 card** mỗi trang
- Mỗi card: số chính (28–32px/700) + label (12px/mờ) + dòng phụ (12px/mờ hơn)
- Card có số = 0 và không actionable → ẩn, không hiển thị
- Card có vấn đề (số > 0 cần xử lý) → nền/viền nhẹ màu warning hoặc danger
- Không đặt mô tả dài > 1 dòng trong card KPI
- Không scrollbar nội bộ trong summary card

---

#### 11. DRAWER / MODAL

**Drawer:**
- Mở từ bên phải (desktop), fullscreen (mobile)
- Chỉ mở khi người dùng click chủ động
- Có nút đóng rõ ràng (X góc phải)
- Không che action chính của trang

**Modal:**
- Dùng cho: xác nhận action nguy hiểm, preview trước khi ghi, form ngắn
- Không nhồi toàn bộ dữ liệu vào modal
- Modal nguy hiểm (xóa, áp thay đổi): hiển thị rõ hậu quả + button xác nhận màu danger
- Mobile: full width hoặc full screen

**TUYỆT ĐỐI CẤM:**
- `position: fixed` panel thông tin đè lên main content
- Panel float đè lên biểu đồ hoặc bảng

---

#### 12. LOADING / EMPTY / ERROR STATE — BẮT BUỘC CÓ ĐỦ

```
LOADING:  Skeleton animation HOẶC spinner + text mờ "Đang tải..."
          Không để màn hình trắng trơn

EMPTY:    Icon trống + text giải thích ngắn + action gợi ý
          Ví dụ: "Không có đơn hàng nào phù hợp bộ lọc" + nút "Xóa bộ lọc"

ERROR:    Icon cảnh báo + mô tả vấn đề ngắn (không lộ raw error)
          + nút "Thử lại" hoặc hướng dẫn tiếp theo

SUCCESS:  Toast notification ngắn (3–5 giây) hoặc badge success inline
          Không hiện modal to chỉ để thông báo thành công
```

---

#### 13. FORM & CÀI ĐẶT ĐIỀU KIỆN

Các form thiết lập luật tự động (nếu–thì) phải dùng **Conversational UI**:

```
✅ ĐÚNG:
  "Nếu ROAS thấp hơn [ 3.5 ] thì tự động giảm [ 10% ] ngân sách."

❌ SAI:
  Hàng 1: Ngưỡng ROAS: [___]
  Hàng 2: Mức giảm:    [___]
```

Gom nhóm tính năng bằng tiêu đề emoji:
- `📈 Tăng ngân sách (Campaign tốt)`
- `📉 Cắt lỗ (Campaign kém)`
- `⚠️ Cảnh báo & Thông báo`

---

#### 14. RESPONSIVE — KIỂM BẮT BUỘC TRÊN 3 MÀN HÌNH

```
Desktop  1366×900:  Table đầy đủ, filter 1 hàng ngang, drawer bên phải
Tablet    820×1180:  Filter compact, table scroll ngang trong khung, không tràn
Mobile    390×844:   Table → card list, action bấm được bằng ngón cái, drawer fullscreen
```

**PASS khi:**
- Không tràn ngang ở bất kỳ breakpoint nào
- Không có text/icon đè lên nhau
- Card không bị cắt nội dung
- Filter dùng được
- Action chính bấm được
- Loading/empty/error không vỡ layout

**FAIL ngay nếu:**
- Còn tràn ngang
- Tab/button wrap xuống hàng 2 ngoài ý muốn
- Action bị che hoặc overflow
- Chữ đè chữ

---

#### 15. AN TOÀN KỸ THUẬT

```
XSS:          Bọc tất cả biến động hiển thị ra HTML bằng esc()
              ${esc(row.product_name)}  —  không dùng ${row.product_name}

CSS:          Không dùng float, không chuỗi <br>
              Dùng display:flex hoặc display:grid với gap

Scrollbar:    Custom scrollbar mỏng, tối màu — không dùng native browser scrollbar thô

Select:       Không dùng native <select> cho danh sách > 10 items
              Dùng custom dropdown có search + count
```

---

#### 16. CHECKLIST NGHIỆM THU — PHẢI PASS 100% TRƯỚC KHI BÀN GIAO

##### A. Nội dung
- [ ] Không có text kỹ thuật trên UI
- [ ] Badge nói vấn đề thật bằng tiếng Việt
- [ ] Số KPI phân cấp rõ so với label

##### B. Layout & Spacing
- [ ] Không tràn ngang ở 3 breakpoint
- [ ] Không overlap, không cắt nội dung
- [ ] Row bảng ≤ 52px, không có double-row action
- [ ] Panel thông tin không float đè lên content
- [ ] Sidebar truncate đúng, không cắt chữ

##### C. Action & Safety
- [ ] Chỉ 1 primary button mỗi trang
- [ ] Action ghi thật = WARNING/DANGER style + có confirm modal
- [ ] Button disabled ngay sau click, mở lại sau API response
- [ ] Action nguy hiểm trong dropdown ⋯, không phải button nổi

##### D. Data & Badge
- [ ] Cột số căn phải + tabular-nums
- [ ] Tồn kho = 0 đang chạy → badge đỏ "Hết hàng"
- [ ] Ngày sắp hết hạn → badge vàng tự động
- [ ] Card KPI = 0 không actionable → ẩn

##### E. State
- [ ] Loading state có
- [ ] Empty state có + hướng dẫn
- [ ] Error state có + nút thử lại
- [ ] Tất cả custom dropdown có search

##### F. Responsive
- [ ] Desktop 1366×900: PASS
- [ ] Tablet 820×1180: PASS
- [ ] Mobile 390×844: PASS

---

#### 17. BÁO CÁO BẮT BUỘC SAU MỖI LẦN SỬA UI

Cuối mỗi lượt chỉnh sửa, xuất báo cáo theo cấu trúc:

```
✅ Đã áp dụng:
   - [liệt kê các rule đã tuân thủ]

🔧 Đã sửa:
   - [liệt kê vấn đề đã fix trong lượt này]

📱 Responsive:
   - Desktop 1366×900: PASS / FAIL
   - Tablet  820×1180: PASS / FAIL
   - Mobile  390×844:  PASS / FAIL

⚠️ UI Debt còn lại (nếu có):
   - [liệt kê vấn đề chưa xử lý và lý do]
```

---

*ShopHuyVan UI Master Prompt v2.0 — áp dụng cho toàn hệ thống*

#### 18. SETTINGS PANEL — QUY TẮC CHUNG CHO MỌI LOẠI CÀI ĐẶT

Áp dụng cho: ADS, Chat/CSKH, Nhập hàng, Phân quyền, Product, Shop, Import, 
và mọi panel/drawer cài đặt phát sinh sau này.
##### A. GIẢI PHẪU PANEL — THỨ TỰ BẮT BUỘC

TAB NGỮ CẢNH (nếu panel phục vụ nhiều đối tượng)
Ví dụ: Đơn | Sản phẩm | Voucher  /  Shopee | Lazada | TikTok
→ Tối đa 5 tab, không wrap xuống hàng 2
→ Tab này trả lời: "Đang xem cài đặt cho CÁI GÌ?"
TAB NHÓM CHỨC NĂNG
Ví dụ: Cài đặt | Lịch sử | Chẩn đoán  /  Cơ bản | Nâng cao | Phân quyền
→ Tối đa 4 tab
→ Tab này trả lời: "Đang chỉnh phần NÀO của cài đặt?"
→ Nếu chỉ có 1 nhóm chức năng: bỏ lớp tab này, dùng section label thay thế
PANEL BODY (scroll độc lập, không kéo cả trang)
→ Chia thành các SECTION, mỗi section có label rõ ràng (xem mục C)
→ Padding 12px, gap giữa section 16px
→ Custom scrollbar mỏng tối màu
FOOTER SAVE (cố định dưới cùng, không scroll cùng body)
→ Luôn hiển thị, không ẩn khi scroll
→ Chỉ có: [Hủy thay đổi] + [Lưu cài đặt] — không thêm button khác
→ Khi chưa có thay đổi: nút Lưu disabled + mờ
→ Khi có thay đổi chưa lưu: hiện dấu ● hoặc badge "Chưa lưu" cạnh nút


---

##### B. KÍCH THƯỚC & VỊ TRÍ
Panel cố định bên phải:   width 260–320px, không co nhỏ hơn 260px
Drawer tạm thời:          width 360–480px, có overlay mờ phía sau, nút X đóng
Panel nổi (popover):      width 280–340px, shadow nhẹ, đóng khi click ra ngoài
TUYỆT ĐỐI CẤM:

Panel đè lên action chính của trang
Panel không có cách đóng/thu gọn rõ ràng
Width thay đổi theo nội dung (phải cố định)
Body panel không scroll độc lập (phải overflow-y: auto riêng)


---

##### C. SECTION LABEL — CÁCH GOM NHÓM TRONG PANEL

Mỗi nhóm cài đặt phải có label phân cách rõ ràng:
✅ ĐÚNG:
[icon] TÊN NHÓM                    ← 11px, uppercase, #94a3b8, icon Tabler
────────────────────────────────    ← divider 1px rgba(148,163,184,0.10)
[nội dung cài đặt của nhóm]
Ví dụ thực tế:
🔗 KẾT NỐI & XÁC THỰC
⚙️ CẤU HÌNH CHUNG
🛡️ QUYỀN HẠN & GIỚI HẠN
📋 LUẬT & ĐIỀU KIỆN
🚫 DANH SÁCH CHẶN / TỪ KHÓA
📊 NGƯỠNG & CẢNH BÁO
🔔 THÔNG BÁO
❌ SAI:

Đổ tất cả cài đặt thành 1 khối dài không có section
Dùng màu nền đậm để phân nhóm thay vì label
Section label > 4 từ


---

##### D. CÁC PATTERN FORM TRONG PANEL

**Toggle (bật/tắt tính năng):**
[Tên tính năng ngắn gọn]          [toggle]
[Mô tả 1 dòng nếu cần — 12px mờ]

Label tối đa 5 từ
Mô tả phụ chỉ khi tính năng không tự giải thích được
Toggle ON = màu primary, OFF = xám
Khi toggle ảnh hưởng đến sàn thật → sau khi bật hiện confirm nhỏ inline


**Select / Dropdown trong panel:**

Dùng native <select> được nếu ≤ 8 lựa chọn
Từ 9 lựa chọn trở lên → custom dropdown có search
Label ngắn đặt trên hoặc inline trái, không dùng placeholder làm label
Hiển thị giá trị hiện tại rõ ràng, không để trống


**Input số / ngưỡng:**

Luôn kèm đơn vị (%, VNĐ, ngày, lần...) ngay cạnh ô input
Có min/max validation, báo lỗi inline ngay dưới ô — không dùng alert()
Conversational style cho luật nếu–thì (xem §13)


**Trạng thái kết nối dịch vụ ngoài (API key, OAuth, Webhook...):**
┌─────────────────────────────────────┐
│ [Logo/Icon]  Tên dịch vụ            │
│              ••••••••••abc123        │  ← key che bớt
│                         [Cập nhật]  │
│ Badge: Đang hoạt động / Chưa xác thực / Lỗi kết nối │
└─────────────────────────────────────┘

Badge dùng màu theo §2: xanh/vàng/đỏ
Không hiện raw key, không hiện endpoint URL
Nút test kết nối → "Kiểm tra" (secondary), không phải "Test"
Sau khi test: hiện kết quả inline (không dùng alert)


---

##### E. PATTERN QUẢN LÝ DANH SÁCH (List Manager)

Dùng cho mọi loại danh sách trong panel: từ khóa chặn, email nhận báo cáo, 
số điện thoại, IP cho phép, tag sản phẩm, tài khoản phụ, v.v.
┌─────────────────────────────────────┐
│ 🔍 [Tìm trong danh sách...]  [N mục]│  ← search + count badge
├─────────────────────────────────────┤
│ item 1               [nguồn] [✕]    │
│ item 2               [nguồn] [✕]    │
│ item 3               [nguồn] [✕]    │  ← max-height, scroll độc lập
├─────────────────────────────────────┤
│ [+ Nhập mục mới...        ] [Thêm]  │  ← add row cố định dưới
└─────────────────────────────────────┘
QUY TẮC:

Count badge luôn hiện số thực tế sau filter
[✕] xóa từng mục: không cần confirm nếu có thể undo, cần confirm nếu không
Thêm mới: validate trùng lặp ngay lập tức, báo lỗi inline
Empty state: icon + "Chưa có mục nào" + gợi ý thêm đầu tiên
Nếu danh sách > 50 mục: phân trang hoặc lazy load, không render hết 1 lúc
[nguồn] là badge nhỏ cho biết mục được tạo từ đâu (thủ công / import / hệ thống)
→ Mục do hệ thống tạo: không có nút [✕], tooltip "Không thể xóa mục hệ thống"


---

##### F. TRẠNG THÁI CHƯA LƯU (UNSAVED STATE)
Khi người dùng thay đổi bất kỳ field nào mà chưa lưu:

Nút [Lưu] chuyển từ disabled → enabled
Hiện dấu ● (màu vàng) cạnh tên tab hoặc tiêu đề panel
Nếu người dùng cố đóng panel / chuyển tab: hiện confirm
"Bạn có thay đổi chưa lưu. Lưu trước khi rời?"
[Bỏ thay đổi]  [Quay lại chỉnh]  [Lưu ngay]

TUYỆT ĐỐI CẤM:

Tự động lưu ngầm mà không thông báo (trừ khi có toggle "Tự động lưu" được bật)
Mất thay đổi không cảnh báo khi đóng panel
Nút Lưu luôn enabled kể cả khi không có gì thay đổi


---

##### G. BỔ SUNG VÀO CHECKLIST §16
G. Settings Panel

 Panel có đủ 2 lớp tab (ngữ cảnh + chức năng) hoặc đã bỏ lớp không cần
 Mỗi section trong panel có label rõ ràng (icon + tên nhóm)
 Footer Save cố định, disabled khi không có thay đổi
 Unsaved state: hiện dấu ●, có confirm khi thoát
 List manager có search + count + empty state + validate trùng
 Trạng thái kết nối dịch vụ ngoài không lộ raw key / endpoint
 Panel body scroll độc lập, không kéo cả trang
 Width panel cố định, không co giãn theo nội dung
---

## 2. Nguồn đã gộp: `ui-design-system.md`

### ShopHuyVan UI Design System

Ngày cập nhật: 2026-05-25

Tài liệu này là chuẩn giao diện bắt buộc cho toàn bộ ShopHuyVan. Khi sửa hoặc tạo UI, phải đọc thêm Skill `shophuyvan-ui-design-system-guard` và `docs/features/ui-ux.md`.

#### Nguyên Tắc Thiết Kế

- Người vận hành nhìn vào phải biết ngay trạng thái, vấn đề và hành động tiếp theo.
- UI chỉ hiển thị số liệu, trạng thái, khuyến nghị và hành động; không hiển thị endpoint, payload, route, request id, JSON, Core, guard, cache hoặc raw log.
- Mọi màn hình theo cấu trúc header, filter, summary, main content, detail drawer/modal và loading/empty/error state.
- Mobile first: mobile ưu tiên card/list; tablet dùng compact layout; desktop có thể dùng table đầy đủ.
- Không báo pass nếu giao diện còn tràn ngang, chữ đè chữ, icon đè chữ, nền trắng lệch dark theme, card cắt nội dung hoặc người dùng không biết cần bấm gì.
- Không lạm dụng tooltip hoặc icon chú thích. Nếu icon làm rối bảng/card thì bỏ khỏi màn chính và chỉ giải thích trong drawer/detail khi người dùng bấm xem sâu.

#### Màu Sắc

Token chuẩn nằm ở `apps/fe/css/theme/shophuyvan-design-tokens.css`.

| Token | Mục đích |
|---|---|
| `--shv-bg-page` | Nền trang xanh đen đậm |
| `--shv-bg-panel` | Nền panel/sidebar/filter |
| `--shv-bg-card` | Nền card sáng hơn nền |
| `--shv-border` | Border mảnh, vừa tương phản |
| `--shv-text-main` | Text chính sáng, dễ đọc |
| `--shv-text-muted` | Text phụ xám xanh |
| `--shv-primary` | Action chính |
| `--shv-success` | Thành công/đủ dữ liệu |
| `--shv-warning` | Cần kiểm/chờ xử lý |
| `--shv-danger` | Lỗi/nguy hiểm/lãi âm |
| `--shv-info` | Thông tin/phụ trợ |

Không dùng card trắng trong vùng dark theme, trừ khi có thiết kế riêng được chốt.

#### Spacing

- Page padding desktop: `24px`.
- Page padding tablet: `16px`.
- Page padding mobile: `12px`.
- Card padding: `16px`.
- Gap giữa card: `12-16px`.
- Border radius: `12-16px`.
- Button height: `36-44px`.
- Input height: `40-44px`.

Không để phần tử dính nhau hoặc quá xa nhau. Không dùng height cố định cho nội dung động.

#### Typography

- Page title: lớn, rõ, không quá dài.
- Section title: vừa, rõ.
- Label: nhỏ hơn title nhưng vẫn đọc được.
- Text phụ: xám xanh, không mờ quá.
- Không giảm font-size để né lỗi layout.
- Không đặt đoạn mô tả dài trong card KPI hoặc table cell.

#### Card

- Card chỉ chứa một nhóm thông tin rõ ràng.
- Summary card tối đa 4-6 card chính mỗi trang.
- Mỗi summary card có một số chính, một nhãn và một dòng phụ.
- Không nested card nếu không thật cần.
- Không `height` cố định khi nội dung đến từ dữ liệu thật.
- Không để scrollbar nội bộ trong summary card.

#### Button

- Primary: hành động chính của trang.
- Secondary: hành động phụ.
- Danger: thao tác nguy hiểm hoặc ghi thật cần cẩn trọng.
- Disabled: nhìn rõ không bấm được, có lý do ngắn nếu cần.
- Button cùng nhóm phải thẳng hàng và cao `36-44px`.

#### Badge

- Success: `Đang chạy`, `Thành công`, `Đủ dữ liệu`.
- Warning: `Cần kiểm`, `Sắp hết hàng`, `Chờ xử lý`.
- Danger: `Lỗi`, `Lãi âm`, `Cần dừng`.
- Neutral: `Chưa có dữ liệu`, `Chỉ xem`.

Badge chỉ ghi nhãn nghiệp vụ, không ghi mã kỹ thuật dài.

Badge trong bảng quyết định phải nói vấn đề thật, ví dụ `Không hiệu quả`, `ROAS thấp`, `Lãi âm`, `Thiếu giá vốn`, `Thiếu doanh thu ADS`, `Sắp hết hàng`. Không dùng badge kiểu `Giảm 30%` đứng một mình vì người dùng không biết đó là vấn đề hay hành động. Hành động phải là nút riêng như `Tạm dừng`, `Giảm ngân sách`, `Giữ ADS`, `Bật lại`, `Kiểm giá vốn`.

#### Table

- Desktop dùng table đầy đủ.
- Tablet dùng compact table hoặc table có scroll rõ ràng trong khung.
- Mobile chuyển thành card list nếu table làm page tràn ngang.
- Cột hành động phải dễ thấy, không bị che bởi popup/dropdown.
- Không nhồi quá nhiều cột; thông tin sâu đưa vào drawer/modal.
- Cột số tiền, số lượng, tồn kho, ROAS và ACOS phải căn phải, dùng `font-variant-numeric: tabular-nums`.
- Header cột số và cell dữ liệu phải cùng trục; không chen badge hoặc action vào cột số.
- Cột `Vấn đề` và `Hành động` phải tách riêng để row không bị kéo cao bất thường.

#### Drawer

- Desktop: drawer bên phải.
- Mobile: panel full screen.
- Drawer chỉ mở khi người dùng cần xem sâu.
- Có nút đóng rõ và không che action chính của trang khi chưa cần.

#### Modal

- Dùng cho xác nhận, preview ghi thật hoặc form ngắn.
- Không nhồi toàn bộ dữ liệu vào modal.
- Mobile modal phải full width hoặc full screen để không tràn ngang.
- Danger modal phải ghi rõ hậu quả và action xác nhận.

#### Tooltip

- Không đặt icon tooltip trên mọi số liệu. Help icon không phải bắt buộc cho mọi field.
- Nếu tooltip làm rối UI, gây overlap hoặc làm người dùng khó đọc số liệu thì bỏ tooltip khỏi màn chính.
- Icon tooltip nếu còn dùng phải nằm cạnh label, không đè label.
- Desktop/tablet dùng popover cạnh icon.
- Mobile dùng bottom sheet hoặc popup full width.
- Tooltip giải thích nghiệp vụ bằng tiếng Việt ngắn gọn, không ghi endpoint/payload/raw log.

#### Responsive

Breakpoint bắt buộc cần kiểm:

- Desktop `1366x900`.
- Tablet `820x1180`.
- Mobile `390x844`.

Pass khi không tràn ngang, không overlap, card không bị cắt, filter dùng được, action chính bấm được, drawer/modal dùng được, loading/empty/error state không vỡ layout.

#### Checklist Nghiệm Thu

- Đã đọc `AGENTS.md`, `shophuyvan-ui-end-user-guard`, `shophuyvan-ui-design-system-guard`.
- Đã có layout text trước khi code.
- Dùng token chung, không tự tạo màu lẻ.
- Không có text kỹ thuật trên UI người dùng cuối.
- Có loading, empty, error, success state.
- Chỉ dùng tooltip khi thật cần; không có icon chú thích rải khắp màn chính.
- Bảng số liệu chính căn phải/tabular, badge nói vấn đề thật và action tách riêng.
- Desktop/tablet/mobile đã kiểm production thật.
- Nếu còn UI debt, ghi vào `docs/PROJECT-CURRENT-STATE.md`.

#### Ví Dụ Layout Chuẩn

##### ADS

- Header: `ADS quảng cáo`, mô tả ngắn, `Làm mới`, `Kéo ADS`, thời gian cập nhật.
- Filter: ngày, sàn, shop, trạng thái, tìm kiếm.
- Summary: Tổng chi ADS, doanh thu ADS, ROAS, SKU cần xử lý, cảnh báo lãi âm.
- Main: tab Tổng quan có `Việc cần làm hôm nay` không scrollbar nội bộ; `Top SKU ưu tiên` và `Sản phẩm cần xử lý` có cột số căn phải, cột `Vấn đề` và `Hành động` riêng.
- Action ADS: `Xem`, `Tạm dừng`, `Giảm ngân sách`, `Giữ ADS`, `Bật lại`; không dùng badge `Giảm 30%` thay cho vấn đề.
- Main tabs: Tổng quan, Sản phẩm cần xử lý, Điều chỉnh ADS, Đồng bộ dữ liệu, Nhật ký thao tác.
- Detail: drawer chiến dịch/SKU, modal preview trước khi áp dụng.
- Empty/error: không có campaign, thiếu quyền API, không tải được dữ liệu.

##### Khuyến mãi sàn

- Header: `Khuyến mãi sàn`, mô tả ngắn, `Đồng bộ khuyến mãi`.
- Filter: ngày, sàn, shop, module, trạng thái.
- Summary: chương trình đang chạy, SKU đang giảm giá, sắp hết hàng, chương trình cần kiểm.
- Main: module Shopee/Lazada theo card hoặc table.
- Detail: drawer chương trình, modal preview đổi giá/tạm dừng.
- Empty/error: module chưa có dữ liệu, chỉ xem dữ liệu, thiếu quyền ghi.

##### OMS

- Header: `Đơn hàng`, mô tả ngắn, action đồng bộ an toàn.
- Filter: ngày, sàn, shop, trạng thái, loại lỗi vận hành.
- Summary: đơn mới, cần xử lý, thiếu tem, thiếu tài chính, lỗi tracking.
- Main: desktop table, mobile card order.
- Detail: drawer đơn hàng có tab Thông tin, Vận chuyển, Tài chính, Sản phẩm, Chat.
- Empty/error: không có đơn theo bộ lọc, API thiếu quyền, runner cần đăng nhập.

##### Product Master

- Header: `Sản phẩm`, mô tả ngắn, action đồng bộ/nhập SKU.
- Filter: sàn, shop, nhóm sản phẩm, trạng thái mapping, tồn kho.
- Summary: tổng SKU, thiếu giá vốn, sắp hết hàng, chưa map.
- Main: table SKU desktop, card SKU mobile.
- Detail: drawer SKU, modal mapping/combo/chỉnh giá.
- Empty/error: chưa có sản phẩm, thiếu dữ liệu Product Core, đồng bộ thất bại.

##### Nhập hàng

- Header: `Nhập hàng`, mô tả ngắn, action tạo lô nhập.
- Filter: ngày nhập, nhà cung cấp, trạng thái lô.
- Summary: tổng lô, tổng vốn, SKU chưa khớp, lô cần kiểm.
- Main: danh sách lô nhập và SKU trong lô.
- Detail: drawer lô nhập, modal preview/confirm ghi Purchase Core.
- Empty/error: chưa có lô, SKU không tồn tại trong Product Core, công thức thiếu dữ liệu.

##### Chat/CSKH

- Header: `Chat/CSKH`, mô tả ngắn, trạng thái sync/gửi.
- Filter: kênh, shop, chưa đọc, trạng thái xử lý, capability gửi.
- Summary: hội thoại chưa đọc, cần trả lời, gửi lỗi, shop thiếu quyền.
- Main: danh sách hội thoại, khung chat, panel khách/đơn.
- Detail: drawer đơn hàng/ghi chú/tag nếu màn hẹp.
- Empty/error: chưa chọn hội thoại, shop chưa có quyền gửi, sync lỗi, gửi lỗi có nút gửi lại.
##### Customer Database Page

- Dùng layout vận hành: header + bộ lọc + 4 chỉ số + danh sách/table responsive.
- Mobile hiển thị card dọc; desktop hiển thị 4 cột: khách hàng, liên hệ, nguồn, trạng thái.
- Số điện thoại có thể mask ở UI; trạng thái Facebook/Zalo chỉ là readiness, không phải live action.
---

## 3. Nguồn đã gộp: `ui-production-checklist.md`

### ShopHuyVan UI Production Checklist

Ngày cập nhật: 2026-05-28

Checklist này bắt buộc cho mọi giao diện user-facing của ShopHuyVan: ADS, Khuyến mãi sàn, OMS Dashboard, Product Master, Nhập hàng, Chat/CSKH, Báo cáo, Phân quyền, Mobile scanner và settings.

#### Pass 2026-05-28 - Chat AI phase 2/3/4 evidence và learning controls

- Production URL: `/pages/chat-cskh.html`.
- Deploy: Chat Worker `62809e20-a2d0-4f1f-a407-2c4212eb6ca9`; static `59c78837-7637-4bda-8130-afa431ea3d59`.
- Desktop `1366x900`, tablet `820x1180`, mobile `390x844`: `overflowX=false`.
- UI có khối `AI đã soạn từ dữ liệu đã kiểm`, nút `Duyệt học` và `Hủy học`; bấm `Hủy học` trên production làm khối evidence biến mất sau reject.
- Không lộ từ kỹ thuật thô, không mojibake trong vùng UI kiểm; artifact `E:\shophuyvan-runtime\verification\chat-ai-phase234-20260528\summary-accepted.json`.

#### Pass 2026-05-28 - Chat/AI Gemini key append fix

- Trang kiểm: `https://shophuyvan-analytics.nghiemchihuy.workers.dev/settings.html?verify=gemini-append-20260528d`, tab `AI`.
- Layout: card `Kết nối Gemini` đổi label thành `Thêm API Gemini xoay vòng`, placeholder nói rõ `Key cũ vẫn được giữ`, nút `Thêm/Lưu API Gemini`.
- Readback: Chat Worker `/api/chat/ai/status` production trả `gemini_key_count=2`, `ai_status=active`.
- Responsive: desktop `1366x900`, tablet `820x1180`, mobile `390x844` đều `overflowX=false`, không mojibake, không `undefined`, key status hiển thị `Đã lưu 2/5 key Gemini`.
- Deploy: Chat Worker `fde42ef4-81ce-4c38-afdc-696a6563d956`; static `shophuyvan-analytics` version `399e0247-08e2-4cf6-89e0-ad2b9e9bbdfa`.
- Screenshot lưu ngoài repo: `E:\shophuyvan-runtime\verification\gemini-key-append-20260528\desktop.png`, `tablet.png`, `mobile.png`.

#### Pass 2026-05-28 - Chat/AI key count và auto-reply settings

- Trang kiểm: `https://shophuyvan-analytics.nghiemchihuy.workers.dev/settings.html?verify=chat-ai-fix-20260528g`, tab `AI`.
- Deploy: Chat Worker `c99b6b56-2f04-442a-8c51-61cf2cb2c8f8`; static UI `0c59ad14-b97f-4998-9cf2-28ceb2ac2784`.
- API readback production: `/api/chat/ai/status` trả `key_count=1`, `settings_key_count=1`, `auto_send=true`, `auto_reply_minutes=5`, `knowledge_entries=0`.
- UI desktop 1366x900: pass, không tràn ngang, hiện `Đã lưu 1/5 key Gemini`, hiện `Đã học 0 câu trả lời tốt. Tự trả lời sau 5 phút khi đủ an toàn.`
- UI tablet 820x1180: pass, không tràn ngang, text không chồng nhau, tab AI và form Gemini/học AI đọc được.
- UI mobile 390x844: pass, không tràn ngang, nút và form đủ vùng bấm, text key count/học AI không bị cắt.
- Screenshot lưu ngoài repo: `E:\shophuyvan-runtime\verification\chat-ai-settings-20260528\desktop.png`, `tablet.png`, `mobile.png`.
- Ghi chú kiểm thật: profile `E:\codex-chrome-profiles\shophuyvan-test` đang khóa CDP nên automated viewport dùng profile runtime tạm ngoài repo; nội dung production DOM đã xác nhận không có mojibake/undefined.

#### Pass 2026-05-28 - Trang chủ có lối tắt Cài đặt Chat

- Production URL: `https://shophuyvan-analytics.nghiemchihuy.workers.dev/?verify=chat-settings-home-20260528b`.
- Layout: lưới `Truy cập nhanh` có card `Cài đặt Chat` với mô tả `AI, thông báo`, đặt cạnh nhóm Chat/CSKH và link tới `/settings`.
- Luồng thật: bấm card từ trang chủ mở `https://shophuyvan-analytics.nghiemchihuy.workers.dev/settings`, trang hiển thị `Cài đặt Chat/AI` và cấu hình Gemini.
- Responsive: desktop `1440x900`, tablet `820x1180`, mobile `390x844` đều `overflowX=false`, không lỗi font/mojibake.
- Deploy: static `shophuyvan-analytics` version `355b02f9-ee19-470e-a7cc-7e78af8a5e61`; artifact `artifacts/home-chat-settings-20260528a/summary.json`.
- Guard: `node --check apps/fe/js/dashboard-home.js`, `node scripts/test-ui-design-system-guard.mjs --files apps/fe/index.html apps/fe/js/dashboard-home.js apps/fe/css/dashboard-home.css` pass.

#### Pass 2026-05-28 - ADS Cài đặt tự động ROAS/resume

- Production URL: `https://shophuyvan-analytics.nghiemchihuy.workers.dev/pages/ads.html?verify=ads-auto-settings-final-20260528`.
- Layout: tab `Cài đặt` không còn panel `Điều chỉnh chiến dịch thủ công`; có `ROAS mục tiêu áp dụng toàn bộ chiến dịch`, block `Bật lại sau khi tạm dừng` và toggle `Cho phép tự bật lại campaign đã tạm dừng`.
- Readback: Worker `/api/ads/automation/settings` trả `roas_target=20`, `good_roas=20`, `auto_resume_enabled=true`, `resume_roas_multiplier=1.3`, `resume_stock_multiplier=2`, `max_resume_per_day=2`.
- Responsive: desktop `1440x900`, tablet `820x1180`, mobile `390x844` đều `overflowX=false`, không có panel thủ công.
- Deploy: Worker `huyvan-worker-api` version `661da300-3a63-4ff0-91c8-ea7ae1055c4c`; static `shophuyvan-analytics` version `9ddf1c73-03b7-44f1-8a72-de13bd7ec7c8`; artifact `E:\shophuyvan-runtime\verification\ads-redesign-20260528h\`.
- Guard: `node scripts/test-ads-automation-engine.mjs`, `node scripts/test-ui-design-system-guard.mjs --files ...`, `node --check` các JS đã sửa pass. `scripts/test-ads-operations-ui.mjs` còn fail ở Promotion UI ngoài scope.

#### Pass 2026-05-28 - ADS redesign Cài đặt/Cần xử lý/Lịch sử

- Production URL: `https://shophuyvan-analytics.nghiemchihuy.workers.dev/pages/ads.html?verify=ads-redesign-20260528g`.
- Layout: tab đúng `Tổng quan`, `Cần xử lý`, `Cài đặt`, `Lịch sử`; tab Cài đặt có 8 step/status, 3 nút hành động chỉ ở hero, không lặp ở trạng thái.
- Tổng quan: chart `Xu hướng 7 ngày` hiển thị đủ 7 ngày thật `05-22` -> `05-28`, không còn `Chưa có`; Top SKU ưu tiên không đè nút/huy hiệu, `cardOverlapCount=0`.
- Cần xử lý: table desktop có cột `Trạng thái`, row danger/watch có màu nền; mobile card có tooltip ROAS/ACOS.
- Responsive: desktop `1440x900`, tablet `820x1180`, mobile `390x844` đều `overflowX=false`, tooltip mở được, không overlap chart/Top SKU.
- Deploy: Static `shophuyvan-analytics` version `ba350301-eb6e-4003-bc95-d328c1668942`; artifact `E:\shophuyvan-runtime\verification\ads-redesign-20260528g\`.
- Guard: `node scripts/test-ui-design-system-guard.mjs`, `node --check apps/fe/js/dashboard/ads/ads-end-user-ui.js`, `node --check apps/fe/js/dashboard/ads.js` pass.

#### Pass 2026-05-28 - Chat/CSKH Cài đặt AI redesign

- Production URL: `https://shophuyvan-analytics.nghiemchihuy.workers.dev/pages/chat-cskh.html?verify=ai-panel-20260528f`.
- Layout: panel `Cài đặt AI` lấy lại cấu trúc từ HTML redesign, có khối `Kết nối AI`, nút riêng `Lưu API Gemini`, model Gemini, API key xoay vòng, quyền hạn AI, từ khóa không được gửi và bộ nhớ kiến thức AI.
- Responsive: desktop `1920x1080`, tablet `820x1180`, mobile `390x844` đều `overflowX=false` ở document/detail, không mojibake, nút lưu API Gemini hiện ngay dưới ô nhập key.
- Luồng thật: desktop bấm `Lưu API Gemini` khi ô key trống để không ghi key giả; Chat Worker trả `POST /api/chat/settings=204` và `GET /api/chat/settings=200`; UI hiện `Đã lưu API Gemini.`.
- Deploy: Static `shophuyvan-analytics` version `05177fc1-9210-4536-b8bf-8a49b4b8ce72`; artifact ảnh/JSON `artifacts/chat-core/ai-panel-20260528f/`.
- Guard: `node scripts/test-ui-design-system-guard.mjs` pass; `node --check` các module Chat đã sửa pass.

#### Pass 2026-05-27 - Chat/CSKH AI settings + notification switch

- Production URL: `https://shophuyvan-analytics.nghiemchihuy.workers.dev/pages/chat-cskh.html?verify=ai-settings-20260527e`.
- Layout: topbar có công tắc `Thông báo`; tab `Cài đặt AI` mở rộng thành workspace gồm Gemini keys xoay vòng, từ khóa hạn chế, bộ nhớ kiến thức và thanh lưu cài đặt.
- Responsive: desktop `1366x900`, tablet `820x1180`, mobile `390x844` đều `overflowX=false`, không chồng chữ, không mojibake, các textarea/nút lưu dùng được.
- Guard: `node scripts/test-ui-design-system-guard.mjs` pass; final console desktop không còn `consoleErrors`/`httpErrors`.
- Deploy: Static `shophuyvan-analytics` version `5007da05-5d13-4f35-82f5-f19b652bf45e`; Chat Worker `d415164a-a7ab-4d6b-ab9a-a5fa5e15ead8`.

#### Pass 2026-05-27 - Chat/CSKH read-state sau Sync

- Trang kiểm: `/pages/chat-cskh.html`, module `index.js?v=chat-read-state-20260527a`.
- Luồng thật: tìm `tien2612` -> xác nhận `Đã đọc` -> bấm `Sync ngay` nhiều lượt -> reload trang -> xác nhận vẫn `Đã đọc`, snippet không lùi.
- Kết quả responsive: desktop `1366x900`, tablet `820x1180`, mobile `390x844` đều không có badge chưa đọc sai và `overflowX=false`.
- Deploy kiểm: Chat Worker `565616af-7f81-4235-a97f-b11b101c97b4`; static `da275551-9137-4f5f-9dd3-691e58ef0df2`.

#### Pass 2026-05-27 - TikTok sender label + OMS Nhắn khách

- Production Chat TikTok: hội thoại `thietbidiencoban.123` hiện nhãn `Shop / 0909128999` và `Hệ thống / Hệ thống TikTok`; hội thoại đơn `584128214410102531` hiện `Khách` và `Shop` đúng phía.
- Desktop `1536x900`, tablet `820x1180`, mobile `390x844`: `overflowX=false`, label không đè nội dung. Screenshots: `tmp-verification/chat-tiktok-sender-20260527/tiktok-sender-{desktop-final-f,tablet-final-f,mobile-final-f}.png`.
- Tab `Sản phẩm`: tìm `k243`, bấm `Gửi` SKU `20BOTACKE5X30MMK243` chèn tóm tắt sản phẩm vào bản nháp gửi tay, không gửi giả; screenshot `tmp-verification/chat-tiktok-sender-20260527/tiktok-k243-manual-draft-final-f.png`.
- OMS production profile `E:\codex-chrome-profiles\shophuyvan-test`: bấm `Nhắn khách` đơn `260527G4WW0496` mở đúng `dungnguyen_12111989`, giữ bản nháp xác nhận, hiện đơn/sản phẩm/tracking và modal timeline. Screenshots: `tmp-verification/order-chat-deeplink-20260527/oms-static-13385-final.png`, `oms-static-13385-timeline-verified.png`.

#### Pass 2026-05-27 - Chat/CSKH no-API context

- Production URL: `https://shophuyvan-analytics.nghiemchihuy.workers.dev/pages/chat-cskh.html`.
- Flow đã thao tác thật bằng Codex Browser: tìm mã đơn `584128214410102531`, mở hội thoại TikTok no-API, kiểm tab `Đơn` và `Sản phẩm`.
- Desktop `1366x900`, tablet `820x1180`, mobile `390x844`: `overflowX=false`, thấy customer `nguyn.xun.ha.63574`, order `Đã giao · 33.000đ`, product/SKU và tracking `BEST Express / TTVN1088367610`.
- Screenshots: `tmp-verification/chat-automation-20260527/desktop.png`, `tablet.png`, `mobile.png`.

#### A. Trước Khi Code

- Đã đọc `AGENTS.md`.
- Đã đọc `shophuyvan-ui-end-user-guard`.
- Đã đọc `shophuyvan-ui-design-system-guard`.
- Đã đọc `docs/features/ui-ux.md`.
- Đã xác định người dùng cần làm gì trên trang.
- Đã xác định dữ liệu nguồn và Core/Warehouse read-model liên quan.
- Đã có layout text: header, filter, summary, main table/card, drawer/modal, empty/error state.
- Đã xác định action chính và blocker an toàn nếu action không được phép.

#### B. Sau Khi Code

- Không có text kỹ thuật trên UI người dùng cuối: endpoint, payload, route, request_id, JSON, raw log, cache, guard, Core, read-model.
- Không có nút `Chi tiết kỹ thuật` trên giao diện người dùng cuối.
- Không có card trắng lệch dark theme.
- Không có text overlap.
- Không có icon overlap.
- Không lạm dụng tooltip hoặc icon chú thích; không có icon `?` rải khắp KPI, bảng, badge và nút hành động.
- Không có height cố định làm cắt chữ với nội dung động.
- Không có scrollbar nội bộ vô lý trong summary card.
- Không dùng native select cho danh sách dài campaign/product.
- Cột số tiền, số lượng, tồn kho, ROAS, ACOS căn phải và dùng tabular numbers.
- Header và cell số liệu cùng trục; badge/action không chen vào cột số.
- Badge nói vấn đề thật như `Không hiệu quả`, `ROAS thấp`, `Lãi âm`, `Thiếu giá vốn`; không dùng badge `Giảm 30%` đứng một mình.
- Cột `Vấn đề` và `Hành động` tách riêng; action chính là nút rõ như `Tạm dừng`, `Giảm ngân sách`, `Giữ ADS`, `Bật lại`.
- Loading state có đủ.
- Empty state có đủ.
- Error state có đủ.
- Success state hoặc trạng thái hoàn tất có đủ.
- Tooltip/chú thích chỉ dùng khi thật cần và không làm rối màn chính.
- Action chính rõ và dễ bấm.

#### C. Responsive

- Desktop `1366x900` pass: không tràn ngang, table/action/filter dùng được.
- Tablet `820x1180` pass: không overlap, filter không chiếm quá cao, drawer/modal dùng được.
- Mobile `390x844` pass: không tràn ngang, table chuyển card list nếu cần, action chính bấm được.

#### D. Production

- Đã mở production thật bằng profile đúng.
- Đã thao tác action chính ở mức an toàn.
- Đã reload lại trang.
- Không lỗi console nghiêm trọng.
- Không có `Failed to fetch`.
- Không tràn ngang.
- Nếu còn trang vi phạm rule, đã ghi vào `docs/PROJECT-CURRENT-STATE.md` mục UI debt.
##### Customer Database UI

- Trang khách hàng sàn phải đọc Customer Core, không đọc DOM đơn hàng trong frontend.
- Bắt buộc kiểm mobile `390x844`, tablet `820x1180`, desktop `1366x900`.
- Không thêm nút xuất Facebook/Zalo hoặc tự động kết bạn nếu chưa có consent/contact guard riêng.
- Bảng phải có cột riêng `Tên khách hàng`, `SĐT`, `Địa chỉ`, `ID khách hàng`; danh sách hiển thị phải lọc trùng trước khi render.
- Nút tải dữ liệu chỉ xuất file nội bộ từ Customer Core, không tự đẩy sang Facebook/Zalo.
- 2026-05-27 Chat/CSKH font hotfix: production `https://shophuyvan-analytics.nghiemchihuy.workers.dev/pages/chat-cskh.html?verify=fontfix-20260527d` đã kiểm desktop/tablet/mobile bằng profile `E:\codex-chrome-profiles\shophuyvan-test`; không còn marker mojibake `�/Ä/Ã/Â/áº`, UI tiếng Việt có dấu hiển thị đúng, không tràn ngang. Static version `546c73cf-b9c5-48b9-8dda-287734ba23e8`.
#### 2026-05-28 - Chat/CSKH settings, realtime, keyword guard

- Production URL: `https://shophuyvan-analytics.nghiemchihuy.workers.dev/pages/chat-cskh.html?verify=chat-ai-realtime-20260528g` và `https://shophuyvan-analytics.nghiemchihuy.workers.dev/settings.html?verify=chat-ai-settings-20260528g`.
- Deploy: Chat Worker `shophuyvan-chat-api` version `7af1b583-f3ca-4204-af47-95e55c23dd00`; static `shophuyvan-analytics` version `39d860d1-3103-47de-a699-94e2d2047870`.
- Desktop/tablet/mobile pass: không tràn ngang, không mojibake, không console/http error. Chat composer gõ `zalo` hiện cảnh báo từ khóa cấm; Settings có đủ 6 tab và nút `Lưu API Gemini`.
- Giới hạn còn lại: push iPhone cần Safari Home Screen + quyền notification; Chrome profile kiểm thử đang bị chặn notification nên không xác nhận OS notification thật trên profile đó.
---

## 4. Nguồn đã gộp: `archive/ui-responsive-audit.md`

### UI Responsive Audit

- Ngày kiểm: 2026-05-15
- Màn hình: `apps/fe/pages/ads.html`
- Phạm vi: ADS, Guard ADS, TopPicks, Discount, Khuyến mãi sàn, modal xác nhận, error/result panel, toggle ADS.
- Cách chạy: static server local `http://127.0.0.1:4173/pages/ads.html`, Chrome headless CDP, chặn riêng `/api/admin/auth/me` bằng user admin kiểm thử để mở UI local. Không dùng kết quả này để xác nhận mutation Shopee live.

#### Kết quả viewport

| Viewport | Subpage đã mở | Overflow ngang | Lỗi font tiếng Việt | Component kiểm tra | Screenshot |
| --- | --- | --- | --- | --- | --- |
| 360px | overview, guard, top-picks, discount, promotion | Không | Không | `ConfirmActionModal`, `ApiErrorPanel`, toggle switch | `tmp-ads-responsive/ads-360.png` |
| 390px | overview, guard, top-picks, discount, promotion | Không | Không | `ConfirmActionModal`, `ApiErrorPanel`, toggle switch | `tmp-ads-responsive/ads-390.png` |
| 768px | overview, guard, top-picks, discount, promotion | Không | Không | `ConfirmActionModal`, `ApiErrorPanel`, toggle switch | `tmp-ads-responsive/ads-768.png` |
| 1024px | overview, guard, top-picks, discount, promotion | Không | Không | `ConfirmActionModal`, `ApiErrorPanel`, toggle switch | `tmp-ads-responsive/ads-1024.png` |
| 1440px | overview, guard, top-picks, discount, promotion | Không | Không | `ConfirmActionModal`, `ApiErrorPanel`, toggle switch | `tmp-ads-responsive/ads-1440.png` |

#### Lỗi đã sửa

- Thanh `ads-datebar` trước đó ép 3 cột từ 760px, gây overflow ở 768px và 1024px. Đã đổi tablet/laptop hẹp sang 2 cột co giãn, chỉ mở lại 3 cột từ 1200px.
- Các hộp thoại `window.alert()` và `window.confirm()` trong cụm ADS/promotion đã thay bằng toast + modal xác nhận trong UI.
- Kết quả Shopee mutation dùng `ApiErrorPanel`/`VerifyResultPanel` thống nhất, có endpoint, action, shop, object_id, request_id, payload/response đã che secret.
- ADS status đổi sang switch/toggle xanh/xám; UI chỉ reload trạng thái sau khi backend trả kết quả đã verify.

#### Kiểm tra kỹ thuật

- `node scripts/check-code-size.mjs`: pass, không có code file vượt 30KB.
- `node scripts/check-fe-separation.mjs`: pass; còn cảnh báo inline style nhỏ ở nhiều page legacy, không phải lỗi phát sinh riêng từ phase này.
- `rg "alert\\(|window\\.alert|confirm\\(" apps/fe/js/dashboard/ads apps/fe/js/dashboard/ads.js apps/fe/pages/ads.html`: không còn kết quả.
- Quét các marker mojibake phổ biến trong file ADS/worker/report đã chỉnh: không còn kết quả.

#### Ghi chú còn lại

- `apps/fe/js/dashboard/ads/ads-promotion-browser-detail.js` còn 29.4KB, dưới ngưỡng 30KB nhưng nằm trong nhóm cần theo dõi trước lần mở rộng tiếp theo.
- Kiểm responsive trên production cần chạy lại sau deploy. Lần local này xác nhận layout và font của code mới, chưa thay thế live UI verification sau deploy.
## 0. Product/Operator UI standard - bat buoc tu 2026-06-12

Rule nay duoc chot sau khi hoi Gemini ve bo chuan font, kich thuoc chu, tong mau, nut, sidebar va table/list cho man hinh van hanh ShopHuyVan. Bang chung phan hoi luu ngoai repo tai `E:\shophuyvan-runtime\verification\ui-standard-20260612\gemini-ui-standard-response.txt`.

Tat ca man hinh van hanh moi hoac dang redesign phai dung chung rule font/mau/layout sau, khong duoc tu tao thang font va bang mau rieng theo tung trang:

- CSS token nguon chuan: `apps/fe/css/theme/shophuyvan-design-tokens.css`.
- CSS contract dung lai: `apps/fe/css/theme/shv-operator-standard.css`.
- Trang van hanh nen khai bao `body` theo contract `.shv-operator-page` hoac dung feature shell da map ve cung token, vi du Product pages dang dung `apps/fe/css/product-ui/product-shell.css`.
- Font family chuan cho operator dense UI: `Arial, "Helvetica Neue", sans-serif`.
- Nen sang chuan cho Product/Warehouse/operator workspace: page `#f1f5f9`, surface `#ffffff`, surface soft `#f8fafc`, border `#cbd5e1`, border strong `#94a3b8`.
- Semantic color chuan: primary `#2563eb`, primary hover `#1d4ed8`, success `#16a34a`, warning `#ca8a04`, danger `#dc2626`.
- Font scale chuan: page title `14px`; section/card title `12px`; body/nav/button/input `11px`; label/meta/badge `10px`; ten san pham `10px`, weight `500`, line-height compact `1.2`.
- Control density chuan: input/select height `28px`, button height `28px`, compact row `32px`, row co anh toi da `40px`, thumbnail `32px`.
- Sidebar van hanh chuan: rong `200px`, nen trang, group ro bang label nho uppercase, active nav nen xanh nhat + left bar xanh.
- Button hierarchy bat buoc: primary, secondary, success, danger, ghost. Khong tao mau nut rieng neu token da co.
- Page khong duoc tron dark/light trong cung mot domain van hanh.
- Khong sua font bang inline style cho ten san pham; tao class/selector trong shell feature va map lai ve token tren.
- Khi sua UI phai verify desktop/tablet/mobile va do computed style cho page title, nav active, product row name, body background, overflowX.
