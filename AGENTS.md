# ShopHuyVan — Hướng Dẫn Cho Codex / Agent

> Quy chuẩn chung: `D:\rule\AGENT_START_HERE.md`. Luật toàn dự án: `E:\ShopHuyVan\AGENTS.md`. Các luật nghiệp vụ bên dưới tiếp tục có hiệu lực.

> **NEW CHAT / MANDATORY:** Trước bất kỳ chỉnh sửa nào, đọc `E:\ShopHuyVan\docs\governance\PROJECT_RULES.md`, `E:\ShopHuyVan\state\CURRENT_HANDOFF.md`, chính file này, và chạy `E:\ShopHuyVan\tools\START_CHAT_GATE.ps1` với `-Scope analytics` + SessionId mới. Ghi bằng chứng Graphify/ECC, bảo vệ branch và quyết định giữ nguyên production Cloudflare hiện tại. Không dựa prompt cũ.

> File UTF-8. PowerShell: chạy `chcp 65001` trước khi xử lý tiếng Việt.

## 1. Vai trò của AGENTS.md

`AGENTS.md` chỉ giữ luật nền móng, routing Skill, ranh giới project, quy tắc an toàn, deploy và điều kiện hoàn thành.

- Workflow nhiều bước hoặc checklist chi tiết → Skill.
- Trạng thái, kiến trúc, mapping, endpoint progress → `docs/`.
- Kiểm tra lặp lại → script/test.
- Không đưa secret, token, cookie, session hoặc trạng thái đăng nhập vào AGENTS/Skill/docs.
- File này phải dưới `100KB`; từ `70KB` trở lên phải ưu tiên rút gọn/tách tài liệu trước khi bổ sung nội dung lớn.

Thứ tự ưu tiên khi có xung đột:

1. Yêu cầu trực tiếp hiện tại của user.
2. `AGENTS.md`.
3. Skill đúng domain.
4. `docs/PROJECT-CURRENT-STATE.md`.
5. Tài liệu lịch sử.

## 2. Luật nền móng — Warehouse/Core First

**Thiếu gì thì nhập vào Nhà Kho trước. Màn hình chỉ lấy từ Nhà Kho. Không vá màn hình, không tạo nguồn dữ liệu thứ hai.**

```text
Sàn / API / import / browser helper / nhập tay
→ Warehouse Core / Nhà Kho Chuẩn
→ Chat / OMS / Product / Dashboard / Profit / Export / CRM chỉ đọc read-model
```

Ownership bắt buộc:

- Product/SKU/combo/giá/tồn/vốn/nội dung → Product/Warehouse Core.
- Order/status/bucket/date → Order/Status Core.
- Finance/phí/doanh thu/settlement → Finance Core.
- Tem/PDF/chứng từ → Label Core.
- Tracking/mã vận đơn/timeline → Tracking Core.
- Chat/conversation/message/send state → Chat Core.
- ADS/campaign/bid/budget → ADS Core.
- Python runner/profile/browser helper → Automation Guard.

UI chỉ render read-model. UI không tự tính business status, finance, cost, combo, capability hoặc marketplace mapping.

`0` là dữ liệu thật. `null` là thiếu dữ liệu. Không dùng `value || 0` hoặc copy field khác để che dữ liệu thiếu.

## 3. Project Current State Rule

## 3A. Đọc bắt buộc trước khi sửa

1. `D:\rule\AGENT_START_HERE.md` và `D:\rule\ruleset.manifest.json` — nguồn rule dùng chung hiện hành. Dùng `RULE_GATE.ps1` và `PROJECT_BOOTSTRAP_GATE.ps1` để xác minh phiên bản/adoption; **không phụ thuộc file rule cá nhân trong Downloads hoặc bản sao cũ**.
2. `AGENTS.md`.
3. Skill đúng domain trong bảng routing.
4. `docs/README.md` nếu file tồn tại.
5. `docs/PROJECT-CURRENT-STATE.md`.
6. `docs/SHOPHUYVAN-PROJECT-SNAPSHOT.md`.
7. `docs/features/core-warehouse.md` khi chạm Core/Warehouse.
8. Tài liệu feature/endpoint đúng phạm vi.

Không làm lại phần đã chốt trong `PROJECT-CURRENT-STATE.md`.

## 4. Routing Skill

| Phạm vi | Skill bắt buộc |
|---|---|
| Warehouse / bất kỳ Core nào | `shophuyvan-warehouse-core-guard` |
| OMS / Core-first / read-model | `shophuyvan-core-first-guard` |
| Product/SKU/combo/giá/tồn/nội dung/listing | `shophuyvan-product-core-guard` |
| Order/status/bucket/date scan | `shophuyvan-order-core-guard` |
| Finance/phí/settlement/profit | `shophuyvan-finance-core-guard` |
| Label/PDF/tracking/timeline | `shophuyvan-label-tracking-core-guard` |
| Chat/CSKH/conversation/AI/send-sync | `shophuyvan-chat-core-guard` |
| ADS/campaign/adgroup/bid/budget | `shophuyvan-ads-core-guard` |
| Python/Radar/runner/browser helper/repo hygiene | `shophuyvan-automation-guard` |
| Xoá file/cleanup/legacy/dirty data | `shophuyvan-cleanup-guard` |
| Sửa UI/CSS/layout/copy/responsive | `docs/features/ui-ux.md` + các skill hiện có `shophuyvan-ui-end-user-guard`, `shophuyvan-ui-ux-master-skill`; cổng kiểm tra độc lập `scripts/test-ui-design-system-guard.mjs` |
| UI vận hành/mobile-first | `shophuyvan-ui-end-user-guard` + `shophuyvan-ui-ux-master-skill` |
| Tiếp tục việc dở/handoff | `shophuyvan-progress-handoff` |

Nguyên tắc UI bổ sung: cứ đụng đến giao diện hoặc review code kỹ thuật có screenshot/file thật thì phải đưa brief, đường dẫn code chuẩn và ảnh lỗi mới nhất cho Claude qua MCP Aki tư vấn trước. Không được đổi lane này sang Gemini; nếu một account Claude lỗi thì xoay sang account Claude khác, hết toàn bộ account usable thì báo `claude_runtime_blocked`.

Lane AI review sau khi ngừng phụ thuộc ImageFlow:
- Kiểm tra provider qua connector hiện được cấp quyền; không dùng gateway ImageFlow hoặc cổng 7096 làm phụ thuộc.
- Lane mặc định cho UI/code review là Claude có connector MCP Aki tại `D:\ALEX_LAB`; Codex chỉ dùng tuyến Claude/Aki được cấp quyền độc lập với ImageFlow để đọc file/ảnh theo đường dẫn tuyệt đối.
- Gửi review qua connector Claude hợp lệ hiện có với một brief lớn và đường dẫn tuyệt đối; không gọi API ImageFlow. Nếu connector không khả dụng, ghi nhận blocker thay vì tạo gateway thay thế.
- Runtime visible/headful chỉ mở qua owner/connector được cấp quyền riêng và khi người dùng yêu cầu; không sử dụng đường dẫn mở runtime của ImageFlow.
- Không mở browser tạm, profile tạm, hay runtime khác rồi tự coi là tương đương lane Claude + Aki hoặc runtime fallback chuẩn.
- Nếu Claude báo `provider_session_unusable`, session lỗi, quota lỗi, hoặc không gửi được prompt thì phải xoay sang account Claude khác trước; không tự fallback Gemini cho task UI/code khi user đã chốt bắt buộc dùng Claude.
- Mỗi request phải gửi kèm: mục tiêu sửa, ràng buộc, đường dẫn tuyệt đối của file code chuẩn, DOM/state hiện tại, ảnh lỗi/reference mới nhất, vấn đề user phản ánh và output format mong muốn.
- Aki phải đọc lại file theo đường dẫn tại thời điểm review; không dùng nội dung copy cũ hoặc screenshot cũ sau khi trạng thái UI đã thay đổi.
- Chỉ upload bundle/file/ảnh thật khi Aki trả `path_not_allowed`, `file_not_found`, nội dung stale hoặc connector không khả dụng. Trước khi upload phải loại secret/PII.
- Với task UI/UX hoặc tác vụ cần user quan sát AI runtime: mở runtime fallback visible/headful. Không dùng hidden/headless/minimized cho phần user cần quan sát; gateway/API ẩn vẫn được dùng cho lane Aki không chiếm chuột/phím.
- Nếu buộc phải mở runtime CDP/browser cho lane này thì chỉ dùng chế độ visible/headful; không hidden, không minimized, không để user hiểu nhầm là agent đang chạy ẩn.
- Bằng chứng bắt buộc cho mọi UI/code review hợp lệ: `review_lane_used`, `account_id`, `canonical_file_paths`, `screenshot_paths`, `claude_response_artifact`; thêm `runtime_route_used` và `cdp_port` chỉ khi dùng runtime fallback.
- Nguồn quy định hiện hành cho lane này: `AGENTS.md`, `docs/features/ui-ux.md`, các design token/CSS chuẩn và kiểm tra tự động `scripts/test-ui-design-system-guard.mjs`. Các skill giao diện cũ phụ thuộc thư mục `.codex` đã ngừng dùng; không tạo skill thay thế trong checkpoint này.
- Với Claude free quota: mặc định coi mỗi profile/account chỉ dùng cho **một prompt lớn**. Không spam follow-up nhiều lần trên cùng profile; nếu cần hỏi tiếp thì xoay sang profile Claude khác trước. Nếu hết toàn bộ account Claude usable thì báo `claude_runtime_blocked`.
- Khi dùng Claude để review UI/UX, phải bám đúng screenshot reference/wireframe: mở ảnh, click/soi các vùng layout chính của reference rồi mới kết luận patch plan. Không chỉ nhìn tổng quan rồi trả lời chung chung.
- Prompt gửi qua gateway phải là UTF-8. Nếu dùng runtime web fallback và composer lỗi font/mojibake, đính kèm brief UTF-8 đã loại secret/PII và dùng prompt ngắn để hướng dẫn Claude đọc file.

Nguyên tắc UI cho người vận hành: được phép thiết kế giao diện PC và mobile khác nhau nếu giúp thao tác rõ hơn. Mọi nút chính phải dễ thấy, dễ bấm với người không rành máy tính; trạng thái thành công/cảnh báo/lỗi phải có màu xanh/vàng/đỏ rõ ràng; bố cục phải phân nhóm, ít rối, không dồn quá nhiều chức năng vào một vùng.

Nguyên tắc AI runtime bổ sung: ShopHuyVan không còn phụ thuộc ImageFlow; nếu cần review UI/UX hay code thì ưu tiên Claude qua tuyến độc lập có quyền hợp lệ, không dùng runtime ImageFlow hoặc fallback tự tạo. Dữ liệu đầu vào phải lấy từ Product/Chat/Warehouse Core, output AI chỉ là nháp/chờ duyệt cho tới khi operator xác nhận.

Runtime cleanup bắt buộc: sau khi dùng xong Claude/Gemini/ChatGPT runtime hoặc Chrome profile phụ để hỏi/verify, phải đóng đúng tab/profile/runtime do lượt đó mở; không để profile chạy nền gây nặng RAM.

Rule vận hành AI runtime — bắt buộc, không được vi phạm:
- Không dùng profile/account đang có job khác chạy dở hoặc đang online ở lane khác.
- Trước khi mở Claude/Gemini/ChatGPT runtime phải kiểm tra account/profile active; nếu đang bận thì xoay sang account/profile khác.
- Không dùng lane UIA/desktop automation nếu nó chiếm chuột hoặc bàn phím của máy user.
- Với tác vụ hỏi AI để review UI/code, phải ưu tiên lane CDP/DOM/file-input không chiếm input của user; browser vẫn phải visible/headful nếu user yêu cầu thấy trình duyệt.
- Browser AI runtime visible vẫn không được chiếm chuột/bàn phím; cấm UIA click/type nếu làm mất quyền điều khiển máy của user.
- Khi mở Claude/Gemini/ChatGPT visible, phải chờ trang load xong và xác định rõ trạng thái cuối (`ready`, `login_required`, `quota_limited`, hoặc `session_unusable`) trước khi đóng/chuyển profile. Không được vừa mở chưa load xong đã tắt.
- Nếu chưa chắc tab đã load xong, giữ nguyên trình duyệt visible và báo trạng thái cho user; chỉ đóng sau khi đã lưu kết quả hoặc user cho phép đóng.
- Nếu chỉ còn cách chiếm chuột/phím mới làm được thì phải dừng và xin user xác nhận trước, không tự ý chạy.

Routing AI bắt buộc:
- Vấn đề cần giải pháp code hoặc hướng kỹ thuật: hỏi Claude.
- Vấn đề giao diện UI/UX: hỏi Claude.
- Nội dung đăng bài/listing: hỏi Gemini, bắt buộc kiểm chuẩn chính sách sàn và tự khóa website, số điện thoại, Zalo, Facebook hoặc thông tin kéo khách ra ngoài sàn.
- Render/chỉnh ảnh sản phẩm: hỏi ChatGPT.
- Chat AI/CSKH: hỏi ChatGPT và Gemini, nhưng prompt/context bắt buộc lấy từ Product Core/Chat Core/Warehouse Core; chỉ trả lời theo hình ảnh, nội dung, thông số, tồn/giá và chính sách thật đang có, không nói quá, không bịa đặt, không tự hứa ngoài dữ liệu.

Nếu task thuộc nhiều domain, dùng tất cả guard liên quan nhưng chỉ đọc phần cần thiết.

## 5. Marketplace Endpoint First

Shop có API phải đi Open Platform chính thức:

- Shopee: `chihuy1984`, `chihuy2309`, `phambich2312`.
- Lazada: `kinhdoanhonlinegiasoc@gmail.com`.

Quy tắc:

1. Thiếu endpoint → tra official Open Platform trước khi kết luận.
2. Endpoint tồn tại → adapter → preview → approval → live-write → readback → action log → Core writeback.
3. Có endpoint nhưng thiếu quyền → `api_permission_missing`.
4. Token thiếu scope → `token_scope_missing`.
5. Chỉ ghi `endpoint_not_available` sau khi đã kiểm official docs.
6. Không dùng Seller Center/browser fallback cho shop API khi chưa chứng minh endpoint không tồn tại.
7. Không dùng dữ liệu shop khác làm fallback.

Shop không API phải có luồng riêng: import/browser helper/manual. Không gắn nhãn “API sync”.

Profile kiểm Open Platform thủ công: `E:\codex-chrome-profiles\shophuyvan-test`.

Sau mỗi phase marketplace, cập nhật `docs/features/marketplace-api.md`.

## 6. Ranh giới project và thư mục

| Thành phần | Vị trí chuẩn |
|---|---|
| Frontend | `apps/fe/` |
| Worker API chính | `apps/worker-api/` |
| Chat Worker | `apps/chat-worker-api/` |
| Python automation | `E:\ShopHuyVan\python-automation\oms_python` |
| Chrome automation profiles | `E:\ShopHuyVan\python-automation\profiles\browser` |
| Runtime/log/debug/screenshot | `E:\ShopHuyVan\runtime` |
| Docs điều phối | `docs/` |

Không tạo Python automation trong repo analytics. Không để runtime artifact trong repo.

Facebook CRM là project riêng tại `E:\FBSHV-CRM`. CRM chỉ đọc ShopHuyVan qua:

`https://huyvan-worker-api.nghiemchihuy.workers.dev/api/external/*`

Không copy Product Master sang CRM, không tự quyết giá cuối, không tự trừ tồn.

## 7. Code và worktree hygiene

Trước khi sửa:

```powershell
git status --short
git diff --stat
```

- Phân biệt file bẩn có sẵn và file thuộc scope hiện tại.
- Không stage, stash, commit, revert hoặc xoá thay đổi ngoài scope nếu user chưa yêu cầu.
- Không sửa “tiện tay” lỗi không liên quan.
- Không tạo implementation cũ và Core mới chạy song song.
- Caller đang đi sai Core → chuyển caller trước, xoá legacy sau.
- Không xoá file chưa rõ owner/caller.

Chỉ xoá sau khi `shophuyvan-cleanup-guard` xác nhận không còn:

- import/require/from
- route registration
- HTML/script/fetch/import động
- binding/config
- cron/queue/local helper
- test/assert
- production request/read path
- reference trong cả analytics và Python automation

Tài liệu trùng/legacy: chuyển nội dung duy nhất sang nguồn chuẩn trước khi xoá. Sổ audit Product: `docs/PRODUCT-CONTENT-DOC-AUDIT.md`.

## 8. Cấu trúc và kích thước file

Mọi file source/canonical do agent tạo hoặc sửa phải không vượt `100KB`. Từ `70KB` trở lên là ngưỡng cảnh báo và phải ưu tiên tách trước khi thêm chức năng lớn.

- File đang vượt `100KB` và nằm trong scope sửa → tách theo core logic / route / adapter / UI / helper.
- File 70–100KB → không bắt buộc tách ngay nếu scope nhỏ, nhưng không được tiếp tục biến thành monolith.
- Ngoại lệ: generated/minified/vendor/lockfile/dump sinh tự động; phải được nhận diện rõ và không chỉnh tay chỉ để đạt giới hạn.
- Có từ hai file cùng prefix/feature → đặt trong folder feature.
- Không tạo wrapper mỏng chỉ để re-export.
- Không tạo file `*_new`, `*_fix`, `*_final`, `*_clean` nếu không có migration plan và xoá file cũ trong cùng lượt.

## 9. Automation Browser Safety

- Chrome automation phải visible/headful, không headless, không minimized; log `headless=false`.
- Không dùng profile `E:\codex-chrome-profiles\shophuyvan-test` cho automation.
- Không `taskkill chrome.exe`; chỉ đóng PID do runner tạo và có trong lock/status.
- Runner phải có lock, PID, heartbeat, pause, stop, cooldown, retry limit, backoff, `next_retry_at`.
- TikTok không loop liên tục.
- Tách action: `pull_orders`, `refresh_status`, `sync_detail`, `sync_finance`, `retry_label`.
- `queued` hoặc `running` không được tính là pass.
- Không gọi ship/arrange/confirm/cancel/refund/handover nếu user chưa cho phép rõ và chưa có guard.

Profile automation:

- TikTok: `E:\ShopHuyVan\python-automation\profiles\browser\shophuyvan-runner-tiktok`.
- Shopee no-API: `E:\ShopHuyVan\python-automation\profiles\browser\HuyVan_Bot_Data_khogiadungcona`.
- Lazada manual: `E:\ShopHuyVan\python-automation\profiles\browser\HuyVan_Bot_Data_lazada_kinhdoanhonlinegiasoc`.

## 10. Auth profile và deploy

Secret local nằm trong `profiles.local.json`; không commit hoặc log.

GitHub credential rule — bắt buộc:

- Ưu tiên credential/token/profile GitHub đã được cấu hình sẵn cho đúng repo; không tự mở browser login, OAuth hoặc `gh auth login` chỉ vì GitHub CLI báo token mặc định cũ hết hạn.
- Trước khi yêu cầu đăng nhập lại, phải kiểm tra `git remote -v` và chạy read-only `git ls-remote origin`. Nếu remote vẫn truy cập được thì tiếp tục dùng credential hiện tại của repo và **không** khởi tạo kết nối GitHub mới.
- Không thay đổi remote, SSH alias, credential helper hoặc account GitHub đang hoạt động chỉ để sửa trạng thái `gh auth`.
- Chỉ yêu cầu kết nối/đăng nhập GitHub lại khi thao tác thực sự cần GitHub API (`gh`/PR/release...) và không còn managed PAT/token usable cho đúng project. Không tự tạo token mới và không đọc/log giá trị token.
- Với `E:\ShopHuyVan\analytics`, remote chuẩn phải tiếp tục trỏ tới `skymax2309/shophuyvan-analytics`; Git operations thông thường ưu tiên đường credential hiện tại của repo thay vì OAuth tương tác.

| Profile | Project path | GitHub repo | Cloudflare account |
|---|---|---|---|
| `DuAn_shophuyvan-analytics` | `E:\ShopHuyVan\analytics` | `skymax2309/shophuyvan-analytics` | `efe50fab1dd644088d681fb14a4838ae` |
| `DuAn_FBSHV_CRM` | `E:\FBSHV-CRM` | `FacebookSHV/FBSHV-CRM` | `3d1e8c3bd1f4f9ace7388e60dd11fbed` |
| `DuAn_shophuyvan.vn` | `E:\ShopHuyVan\website` | `shophuyvan/shophuyvan` | `7f99645b54f99e54fbdc5189dc6309d1` |
| `shophuyvan-chat-api` | `E:\ShopHuyVan\analytics\apps` | `skymax2309/shophuyvan-analytics` | `39cf0fe9b3eda88bda53e369770cabeb` |

Trước push/deploy:

```powershell
git remote -v
git branch --show-current
git config user.name
git config user.email
npx wrangler whoami
```

- CWD, remote và profile phải khớp.
- Account Cloudflare không khớp hoặc auth lỗi → dừng deploy.
- Chat deploy riêng bằng profile `shophuyvan-chat-api`.
- Không deploy Worker chính khi chỉ sửa Chat.
- Không deploy Chat Worker khi chỉ sửa Worker chính.

## 11. Tài nguyên production không được tự xoá

- D1: `huyvan-analytics-db`
- Worker API: `huyvan-worker-api`
- Static Worker: `shophuyvan-analytics`
- Chat Worker: `shophuyvan-chat-api`
- R2: `huyvan-storage`

Chỉ xoá khi user xác nhận rõ. Sau xoá phải list lại tài nguyên, xoá reference trong repo và cập nhật `PROJECT-CURRENT-STATE.md`.

## 12. Encoding

- Mọi file UTF-8.
- Không commit chuỗi mojibake mới.
- Sau khi sửa tiếng Việt, kiểm scope thay đổi bằng marker mojibake phổ biến theo Skill UI/encoding. Không để literal marker xuất hiện trong tài liệu hướng dẫn nếu không phải fixture test.

```powershell
rg "<mojibake-marker-pattern>" <changed-files>
```

Kết quả toàn repo có thể chứa fixture hoặc lỗi legacy; phải phân biệt lỗi mới với dữ liệu test/historical.

## 13. Điều kiện hoàn thành

Không báo “xong” nếu chưa kiểm thật.

| Loại việc | Điều kiện hoàn thành |
|---|---|
| Backend/Core | Test/syntax pass, deploy đúng Worker, API/Core readback thật |
| UI | Deploy static, mở màn hình thật, thao tác đúng flow, mobile → tablet → desktop pass |
| Fix lỗi user báo | Tái hiện đúng lỗi, sửa, chạy lại đúng nút/flow, lỗi không còn |
| Automation | Job chạy thật, business log đủ, Core readback, OMS production đúng |
| Marketplace live-write | Preview, admin approval, API response, readback sàn, action log, Core writeback |
| ADS live-write | Readback sàn khớp và có `ads_action_logs` |
| Deploy | Profile/account đúng và production verification pass |

Không gọi hành động marketplace nguy hiểm chỉ để “test”. Dùng SKU/order/campaign an toàn và phạm vi nhỏ.

## 14. UI và domain invariants

- UI phải mobile-first và không tràn ngang.
- Mobile ưu tiên card/list; tablet co giãn/scroll rõ; desktop hiển thị đầy đủ.
- không báo UI pass nếu chưa kiểm đủ desktop/tablet/mobile.
- Số liệu căn phải/tabular; action là nút rõ ràng.
- Không render payload, endpoint, route, request ID, raw JSON hoặc tên module kỹ thuật cho operator.
- ADS UI phải giúp quyết định tăng/giảm/dừng, không phải màn debug.
- Finance: `shop_discount` không thuộc `marketplace_fee_total`; không trừ phí/voucher hai lần.
- Product: combo price/cost/stock tính tại Product Core; không vá trong UI.
- Chat: lưu message `sending` trước, chỉ `sent` khi adapter trả thành công thật; không fake success.

Chi tiết domain nằm trong Skill tương ứng, không lặp lại ở đây.

## 15. Project state và docs

Sau mỗi lượt sửa code phải cập nhật đầu `docs/PROJECT-CURRENT-STATE.md`:

- scope và Core owner
- file/route/field chuẩn
- phần đã xong và còn mở
- endpoint đã kiểm/đã dùng/thiếu quyền/không có
- test pass/fail
- deploy version
- production verification
- tài nguyên/file đã xoá
- legacy còn audit

Nguồn docs:

- Điểm vào: `docs/README.md`.
- Trạng thái: `docs/PROJECT-CURRENT-STATE.md`.
- Snapshot: `docs/SHOPHUYVAN-PROJECT-SNAPSHOT.md`.
- Core/Warehouse: `docs/features/core-warehouse.md`.
- Endpoint marketplace: `docs/features/marketplace-api.md`.
- Chat/CSKH: `docs/features/chat-cskh.md`.
- UI/UX: `docs/features/ui-ux.md`.
- Automation: `docs/features/automation.md`.

Không tạo thêm file “current state”, “snapshot” hoặc “progress” cạnh tranh.

## 16. Hook Bridge bắt buộc khi sửa code

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File C:\Users\Admin\.codex\scripts\ecc-hook-bridge\run-ecc-mode.ps1 -Mode before-edit -RepoPath E:\ShopHuyVan\analytics -Profile standard
powershell -NoProfile -ExecutionPolicy Bypass -File C:\Users\Admin\.codex\scripts\ecc-hook-bridge\run-ecc-mode.ps1 -Mode after-edit -RepoPath E:\ShopHuyVan\analytics -Profile standard
powershell -NoProfile -ExecutionPolicy Bypass -File C:\Users\Admin\.codex\scripts\ecc-hook-bridge\run-ecc-mode.ps1 -Mode before-final -RepoPath E:\ShopHuyVan\analytics -Profile standard
```

`before-edit` hoặc `before-final` non-zero → dừng và báo finding.

## 17. Thay đổi phạm vi rộng

Finance, Chat auto-send, AI auto-reply, automation, live-write marketplace hoặc kiến trúc rộng phải:

1. Nêu phương án và trade-off.
2. Chốt nguồn chuẩn/Core owner.
3. Chốt risk, rollback và verification.
4. Được user xác nhận trước khi mở live-write hoặc refactor diện rộng.

Mặc định triển khai an toàn: schema/read-model/preview/dry-run trước, live-write sau.

## 18. Báo cáo cuối

Báo cáo phải nêu ngắn gọn:

1. Đã làm gì và Core nào sở hữu.
2. Route/file/field thay đổi.
3. Shop API và shop không API đi theo đường nào.
4. Endpoint đã kiểm | đã dùng | thiếu quyền | không có | fallback.
5. Test, deploy, readback và production verification.
6. Mobile/tablet/desktop nếu có UI.
7. File legacy đã xoá/deprecate và bằng chứng caller audit.
8. Phần còn mở và bước tiếp theo.