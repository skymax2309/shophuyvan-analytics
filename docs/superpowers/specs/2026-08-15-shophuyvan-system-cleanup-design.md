# Thiết kế dọn dẹp và chuẩn hóa cấu trúc ShopHuyVan

Ngày chốt phạm vi: `2026-08-15`

## 1. Mục tiêu

Chuẩn hóa bốn thư mục ShopHuyVan để người không biết code vẫn tìm được đúng nơi, giảm file trùng/rác, ngăn file mới bị đặt sai chỗ và có lịch dọn định kỳ an toàn.

Phạm vi:

- `E:\ShopHuyVan\analytics`
- `E:\ShopHuyVan\website`
- `E:\ShopHuyVan\python-automation`
- `E:\ShopHuyVan\runtime`

Ngoài phạm vi:

- `E:\FBSHV-CRM`
- Chrome profile tại `E:\codex-chrome-profiles`
- Xóa tài nguyên Cloudflare production
- Xóa order, payment, refund, queue đang chạy hoặc dữ liệu nghiệp vụ thật

## 2. Nguyên tắc thiết kế

1. Không đổi tên vật lý bốn thư mục gốc trong đợt đầu vì code, deploy, Scheduled Task và profile đang dùng đường dẫn tuyệt đối.
2. Mỗi file có đúng một nơi sở hữu; UI, Core, automation, docs và runtime không giữ bản sao nghiệp vụ của nhau.
3. Audit trước, phân loại sau, quarantine trước khi xóa.
4. Chỉ xóa source khi đủ tám điều kiện của `shophuyvan-cleanup-guard`.
5. File bẩn có sẵn ngoài phạm vi lượt dọn được giữ nguyên, không stage, stash, revert hoặc xóa.
6. Dữ liệu production chỉ được cleanup sau dry-run, backup, xem mẫu và phê duyệt riêng.
7. Tự động dọn chỉ áp dụng cho runtime artifact có retention rõ; source code và dữ liệu nghiệp vụ không được auto-delete.

## 3. Bản đồ dễ hiểu cho người non-code

Giữ đường dẫn kỹ thuật ổn định và tạo file chỉ đường `E:\ShopHuyVan\HUONG-DAN-THU-MUC.md` với bảng sau:

| Thư mục | Tên dễ hiểu | Nội dung |
|---|---|---|
| `analytics` | Phần mềm vận hành | OMS, giao diện quản trị, Worker API, Core, tài liệu và test |
| `website` | Website bán hàng | Website public, trang quản trị nội dung và Content API |
| `python-automation` | Tự động hóa sàn | Runner, parser, browser helper và Chrome profile automation |
| `runtime` | Dữ liệu chạy tạm | Log, backup, screenshot, cache, trạng thái job và bằng chứng deploy |

Mỗi repo có `README.md` ở root. README chỉ giải thích:

- Đây là phần nào của hệ thống.
- Người vận hành thường mở thư mục nào.
- File nào không được sửa/xóa.
- Tài liệu trạng thái hiện tại nằm ở đâu.

## 4. Cấu trúc chuẩn

### 4.1 Analytics

```text
analytics/
├── apps/
│   ├── fe/                  # Giao diện vận hành
│   ├── worker-api/          # Warehouse/Core và API chính
│   ├── chat-worker-api/     # Chat/CSKH
│   └── ads-archive-worker/  # Archive ADS
├── docs/
│   ├── features/            # Một domain, một tài liệu chuẩn
│   ├── audits/              # Báo cáo audit có thể chạy lại
│   ├── contracts/           # OpenAPI và hợp đồng dữ liệu
│   ├── migrations/          # Migration lịch sử
│   ├── handoff/             # Chỉ handoff đang dùng và LATEST
│   └── superpowers/         # Spec và plan được duyệt
├── scripts/
│   ├── checks/              # Guard và kiểm tra cấu trúc
│   ├── maintenance/         # Inventory và cleanup runtime
│   ├── deploy/              # Script deploy
│   └── tests/               # Test theo domain khi được migrate an toàn
├── skills/                  # Workflow dùng lại
├── AGENTS.md
├── README.md
└── package.json
```

Không di chuyển đồng loạt `scripts/` trong một lượt. Mỗi script chỉ chuyển sau caller audit, cập nhật `package.json`, Scheduled Task và docs tương ứng.

### 4.2 Website

```text
website/
├── site/                    # Website khách hàng
├── admin/                   # Trang quản trị nội dung
├── services/content-api/    # Content API
├── tests/                   # Contract và regression test
├── scripts/                 # Kiểm tra/deploy riêng của website
├── docs/                    # Trạng thái và kiến trúc website
├── README.md
└── package.json
```

Website không tạo Product/Order/Inventory database riêng. Website tiếp tục đọc Product/Warehouse Core và chỉ giữ lớp content override được duyệt.

### 4.3 Python automation

```text
python-automation/
├── oms_python/
│   ├── core/                # Code dùng chung
│   ├── platforms/           # Shopee, Lazada, TikTok
│   ├── features/            # Tính năng dùng chung
│   └── ui/                  # Desktop UI
├── profiles/browser/        # Chrome profile automation
├── docs/                    # Hướng dẫn vận hành automation
└── main.py                  # Entry point duy nhất nếu còn caller
```

Không tạo lại `engines/`, `parsers/`, `ui/` ở root. Không để `__pycache__`, log, screenshot hoặc payload trong cây source.

### 4.4 Runtime

Runtime được gom dần về các nhóm ổn định:

```text
runtime/
├── backups/                # Backup có manifest và retention
├── logs/                   # Log đã rotate
├── screenshots/            # Ảnh lỗi/verify
├── deploy-evidence/        # Bằng chứng deploy và production verify
├── database-maintenance/   # D1 audit, backup, cleanup, recovery
├── automation/             # Job, queue, lock, heartbeat, runner control
├── browser-profiles/       # Snapshot/profile runtime được phép
├── archives/               # Hồ sơ cần giữ dài hạn
├── quarantine/             # Chờ 30 ngày trước xóa
└── temporary/              # Cache/temp có thể tái tạo
```

Tên thư mục runtime cũ chỉ được hợp nhất khi đã kiểm script, Scheduled Task, lock/status file và caller tuyệt đối.

## 5. Quy tắc đặt tên

### 5.1 Source code

- Dùng `lower-kebab-case` cho JavaScript/HTML/CSS và `lower_snake_case` cho Python.
- Tên mô tả chức năng: `product-stock-sync.js`, `cleanup-runtime.ps1`.
- Không dùng hậu tố `new`, `fix`, `final`, `copy`, `clean`, `v2` nếu không có migration plan.
- Có từ hai file cùng feature/prefix thì đặt vào folder feature.
- File source do agent tạo/sửa phải dưới `30KB`, trừ generated/minified có ghi chú rõ.

### 5.2 Artifact và tài liệu

- Backup: `backup-YYYYMMDD-HHMMSS-mo-ta.ext`.
- Audit: `audit-YYYYMMDD-mo-ta.md`.
- Screenshot: `YYYYMMDD-device-flow-ket-qua.png`.
- Deploy evidence: `YYYYMMDD-service-version/`.
- Một domain có một tài liệu canonical; file compatibility shim chỉ trỏ về tài liệu đó.

### 5.3 Root allowlist

Không tạo file mới ở root ngoài danh sách được duyệt. File tạm, log, screenshot, JSON dump, PDF/XLSX export và browser artifact phải vào runtime.

## 6. Phân loại và điều kiện xóa

Mọi candidate được ghi vào inventory với một trạng thái:

| Trạng thái | Ý nghĩa | Hành động |
|---|---|---|
| `KEEP-CORE` | Source chuẩn đang chạy | Giữ nguyên |
| `KEEP-WRAPPER` | Path cũ còn caller | Giữ wrapper mỏng, không giữ business logic |
| `DEPRECATE` | Chưa đủ bằng chứng xóa | Ghi owner, caller và điều kiện gỡ |
| `QUARANTINE` | Artifact có thể xóa nhưng cần thời gian khôi phục | Chuyển vào quarantine 30 ngày |
| `DELETE` | Đủ điều kiện xóa | Xóa, kiểm caller lại và ghi manifest |

Source chỉ được `DELETE` khi không còn import, route, HTML/fetch, binding, scheduler, test, production request và caller trong analytics + website + python-automation.

## 7. Dedupe theo loại dữ liệu

### 7.1 File và runtime artifact

1. Tính SHA-256.
2. Giữ file tại canonical path hoặc file được manifest tham chiếu.
3. Chuyển bản trùng vào quarantine với lý do và hash.
4. Sau 30 ngày, chỉ xóa nếu không có restore request và caller vẫn bằng `0`.

### 7.2 Source code và docs

Không coi hai file là trùng chỉ vì tên gần giống. Phải so sánh trách nhiệm, caller, route, export và test. Nội dung duy nhất được chuyển vào owner chuẩn trước khi deprecate/xóa file cũ.

### 7.3 Database

Mỗi đợt database cleanup là một phase riêng:

1. Snapshot schema, index và row count.
2. Chạy SELECT dry-run, đếm candidate và xem mẫu 10 dòng.
3. Xác định canonical row theo Core owner và source hợp lệ.
4. Backup trước khi ghi production.
5. Xóa hoặc merge tối đa `500` dòng/lần.
6. Đối chiếu before/after count, Core readback và UI liên quan.

Không tự động xóa rollback D1, order, settlement, payment, refund, conversation hoặc product source row.

## 8. Retention và lịch dọn

| Nhóm | Thời gian giữ mặc định | Tự động |
|---|---:|---|
| Cache/temp có thể tái tạo | 7 ngày | Có |
| Screenshot kiểm thử thường | 14 ngày | Có, trừ file có manifest evidence |
| Log thường | 30 ngày | Có sau rotate |
| Quarantine | 30 ngày | Chỉ xóa khi manifest xác nhận |
| Production evidence | 90 ngày | Có thể archive trước xóa |
| Deploy/audit evidence | 180 ngày | Có thể archive trước xóa |
| Backup daily | 7 bản gần nhất | Có theo manifest |
| Backup weekly | 4 bản gần nhất | Có theo manifest |
| Backup monthly | 12 bản gần nhất | Có theo manifest |
| Chrome profile, queue running, current lock/status | Không tự xóa | Không |

Lịch đề xuất:

- Hàng ngày: dry-run và dọn cache/temp/log quá hạn.
- Chủ nhật: report quarantine, duplicate hash và runtime tăng bất thường.
- Ngày đầu tháng: caller audit file deprecated và database duplicate dry-run.
- Mỗi quý: review cấu trúc, root allowlist, file vượt `30KB` và tài liệu canonical.

## 9. Công cụ và guard cần triển khai

1. `scripts/maintenance/inventory-system.ps1`: xuất inventory bốn root, hash duplicate, tuổi file, size, owner group và candidate status; không ghi/xóa ngoài report.
2. `scripts/maintenance/cleanup-runtime.ps1`: mặc định `-DryRun`; chỉ xử lý allowlist runtime, có `-Apply`, manifest và quarantine.
3. `scripts/checks/check-project-structure.mjs`: fail khi source/runtime sai boundary, tên cấm, root file ngoài allowlist hoặc file source mới vượt `30KB`.
4. `docs/audits/system-cleanup-inventory.md`: báo cáo người đọc được, không chứa secret/PII.
5. `E:\ShopHuyVan\HUONG-DAN-THU-MUC.md`: bản đồ cho người non-code.
6. Scheduled Task chỉ được tạo sau khi dry-run report đã được duyệt; task chạy cleanup runtime, không chạy source/database deletion.

## 10. Các phase triển khai độc lập

### Phase A — Inventory và guard không phá hủy

Tạo bản đồ thư mục, inventory script, structure guard và báo cáo candidate. Không xóa hoặc di chuyển source.

### Phase B — Runtime cleanup

Chuẩn hóa retention, tạo quarantine, chạy dry-run, duyệt manifest rồi mới apply với artifact chắc chắn có thể tái tạo.

### Phase C — Repo/docs/source cleanup

Audit từng feature. Chỉ xóa hoặc di chuyển file sau caller audit và targeted tests. Không làm mass rename.

### Phase D — Database duplicate audit

Chỉ chạy read-only SQL trước. Mỗi domain Product, Order, Finance, Chat, ADS/Review/Log có manifest và approval riêng trước production write.

### Phase E — Lịch tự động và vận hành dài hạn

Sau hai chu kỳ dry-run đạt yêu cầu, tạo Scheduled Task runtime cleanup và báo cáo hàng tuần. Source/database audit vẫn là manual gate.

## 11. Điều kiện nghiệm thu

- Có inventory đầy đủ cho bốn root và không lộ secret/PII.
- Mỗi candidate có owner, caller result, trạng thái và lý do.
- Không file bẩn ngoài scope bị stage, stash, revert hoặc xóa.
- Runtime cleanup dry-run và apply cho cùng một manifest cho kết quả khớp.
- Mọi file source bị xóa đủ tám điều kiện và caller recheck bằng `rg`.
- Python thay đổi được `py_compile`; JavaScript được `node --check`; guard/test liên quan pass.
- `git diff --check` pass trong repo có thay đổi.
- Không tạo Chrome profile mới, không xóa queue đang chạy hoặc dữ liệu thật.
- `docs/PROJECT-CURRENT-STATE.md` ghi phần đã dọn, còn audit và đường dẫn report.
- Nếu có thay đổi route/Core/UI, deploy và production verification phải đi theo guard domain tương ứng; cleanup artifact thuần túy không tự động kéo theo deploy.

## 12. Phát hiện ban đầu cần giữ trong inventory

- `E:\shophuyvan-analytics` là thư mục ảnh ngoài bốn root chuẩn; có ít nhất bốn nhóm ảnh trùng SHA-256. Thư mục này không nằm trong scope xóa hiện tại và chỉ được xử lý bằng một approval riêng.
- Analytics có các file phiên bản gần giống `product-knowledge-20260707.*` và `product-knowledge.*`; chưa được coi là duplicate cho tới khi caller audit hoàn tất.
- `docs/changelog.md` vượt `30KB`; cần tách/archive theo policy docs nhưng không xóa lịch sử chưa có nơi lưu chuẩn.
- Nhiều source file không generated đang vượt `30KB`; được ghi debt để tách theo feature, không được xóa vì kích thước.
- Các compatibility shim trong `docs/` đang được giữ có chủ đích; chỉ xóa sau khi skill/script/guard không còn tham chiếu.
- Analytics và website đều đang có worktree bẩn từ trước; toàn bộ thay đổi đó là ngoài scope của cleanup foundation cho tới khi owner xác nhận.
