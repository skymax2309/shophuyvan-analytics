# ShopHuyVan — Hướng Dẫn Cho Codex / Agent

> Quy chuẩn chung: `D:\rule\AGENT_START_HERE.md`. Luật toàn dự án: `E:\ShopHuyVan\AGENTS.md`. Các luật nghiệp vụ bên dưới tiếp tục có hiệu lực.

> **NEW CHAT / MANDATORY:** Trước bất kỳ chỉnh sửa nào, đọc `E:\ShopHuyVan\docs\governance\PROJECT_RULES.md`, `E:\ShopHuyVan\state\CURRENT_HANDOFF.md`, chính file này, và chạy `E:\ShopHuyVan\tools\START_CHAT_GATE.ps1` với `-Scope analytics` + SessionId mới. Ghi bằng chứng Graphify/ECC, bảo vệ branch và quyết định giữ nguyên production Cloudflare hiện tại. Không dựa prompt cũ.

> File UTF-8. PowerShell: chạy `chcp 65001` trước khi xử lý tiếng Việt.

## 0A. SHV_TEST_ARTIFACT_RETENTION_ZERO — test sạch sau mỗi lượt

- Test Worker/FE/D1/Playwright/CLI phải tạo run-scoped temp ở `E:\ShopHuyVan\output\test-tmp\<RunId>`, dùng `E:\ShopHuyVan\tools\SHV_TEST_ARTIFACT_LIFECYCLE.ps1 -Action Create -RunId <RunId>`. Mọi bản copy source, `.wrangler/tmp`, fake DB, node_modules cài tạm phải nằm trong scope này thay vì tạo clone rải rác.
- BẮT BUỘC cleanup trong `finally` dù PASS, FAIL, thrown error, timeout; gọi `-Action Cleanup -RunId <RunId>`, sau đó `-Action VerifyAll`. Chỉ lưu summary/manifest evidence gọn, không lưu bundle dựng lại. Cancel/kill thì lần chạy tiếp theo phải dọn residue của run cũ trước.
- `E:\ShopHuyVan\tools\VERIFY_EDIT_GATE.ps1` đã được nối hard gate BeforeFinal: còn bất kỳ `output\test-tmp` nào thì BLOCKED. Muse phải trả `TEST_ARTIFACT_GATE=PASS` trong report. Không xóa actual regression test source, Git WIP, state D1/R2, browser profiles, backups, GateGuard-protected paths hay production.
- Áp dụng từ 13/11/2026 cho các harness/test mới; mọi runner cũ khi sửa phải chuyển vào lifecycle này. Quyền xóa chỉ trong run-scoped root, không phải bypass hệ thống.

## 0B. SHV_SAFE_D1_DIAGNOSTIC_GUARD — Cấm chạy ad-hoc SQL trực tiếp lên D1 production

- Mọi chẩn đoán hiệu năng/lỗi D1 phải **ưu tiên đọc Cloudflare GraphQL Analytics (`d1QueriesAdaptiveGroups` — `0` D1 rowsRead)** trước khi chạm vào D1 HTTP query API.
- **CẤM** agent chạy script inline (`fetch(.../d1/database/.../query)`) chứa correlated scalar subquery (`(SELECT ...)`), `CROSS JOIN`, `SELECT` không có `LIMIT <= 100`, hoặc quét toàn bảng trên các bảng lớn (`orders`, `order_items`, `order_event_ledger`, `order_logistics_timelines`, `order_financials`, `finance_order_observations`, `audit_logs`, `inventory_ledger`).
- Mọi truy vấn đọc chẩn đoán lên D1 live bắt buộc đi qua `node scripts/safe-d1-inspect.mjs --sql "..."` — công cụ tự kiểm tra cú pháp, kiểm `EXPLAIN QUERY PLAN` chống full-table scan trước khi thực thi, và từ chối khi `D1_USAGE_LIVE.json` vượt ngưỡng `50%` `rowsRead`.

## 1. Vai trò của AGENTS.md

`AGENTS.md` chỉ giữ luật nền móng, routing Skill, ranh giới project, quy tắc an toàn, deploy và điều kiện hoàn thành.

- Workflow nhiều bước hoặc checklist chi tiết → Skill.
- Trạng thái, kiến trúc, mapping, endpoint progress → `docs/`.
- Kiểm tra lặp lại → script/test.
- Không đưa secret, token, cookie, session hoặc trạng thái đăng nhập vào AGENTS/Skill/docs.
- Giới hạn kích thước của file hướng dẫn này và mọi source/canonical được đọc từ `governance/source-file-size-policy.json` (một nguồn sự thật duy nhất); không đặt ngưỡng riêng trong AGENTS.md.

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

Nguyên tắc UI/code review — **ROLE & CAPABILITY ROUTING, KHÔNG HARDCODE PROVIDER**:
- Owner đã chốt: không cố định nhà cung cấp/model, connector, account, profile, hostname, cổng, gateway hoặc máy chủ cho review UI/code. Tuân thủ `D:\rule\domains\CORE_ANTI_HARDCODE_RULES.md` và `AI_AGENT_RULES.md`; không lấy sự cố một provider làm nguyên nhân khóa toàn bộ lane UI.
- Vai trò quyết định trách nhiệm: UI implementer/điều phối, engineering executor, reviewer độc lập, Owner duyệt. Provider/connector được chọn động qua registry cấu hình đã xác thực theo capability (`read_project_files`, `inspect_dom`, `inspect_screenshot`, `ui_design_review`, `technical_review`, `independent_review`); không đặt tên provider trong điều kiện bắt buộc hoặc source UI.
- Trước review, xác minh quyền đọc nguồn thật, capability, account/profile không đang bị agent khác sử dụng, scope workspace, confidentiality và mức độc lập reviewer. Nếu provider ưu tiên không khả dụng, thử adapter/provider khác **đã được cấu hình và được cấp quyền** có cùng capability; không tự chế gateway hoặc giả định reviewer đã nhận việc.
- Nếu không tìm được reviewer độc lập hợp lệ, ghi trạng thái `REVIEW_PENDING_CAPABILITY` cho **bước nghiệm thu review**, không đồng nhất với `UI_IMPLEMENTATION_BLOCKED`. Có thể tiếp tục mockup, CSS, code thuộc scope sạch và E2E LOCAL theo các gate. Không tuyên bố UI DONE/independent review PASS khi thiếu bằng chứng.
- Brief review phải chỉ rõ mục tiêu, constraints, canonical source paths, DOM/current state, ảnh mới nhất nếu có, expected output và quyền/đơn vị sở hữu. File/ảnh cần được readback hiện thời; nếu đường dẫn không truy cập được thì dùng adapter file được cấp quyền hoặc bundle đã loại secret/PII; không tự dùng bản copy stale.
- Với tác vụ browser/UI mà user muốn quan sát, mở giao diện **visible/headful**, không chạy ẩn, không chiếm chuột/bàn phím của user; chỉ dùng profile/connector đã được cấp quyền. Bằng chứng review: `review_role`, `capability`, `provider_id` được resolve từ registry, `canonical_file_paths`, `screenshot_paths` nếu có, `review_response_artifact`, `status`; chứng cứ browser gồm `runtime_route_used` và `cdp_port` khi thật sự dùng.
- Tránh phụ thuộc gateway/port/profile cũ. Quy tắc thiết kế và E2E UI tại `docs/features/ui-ux.md`, design tokens/CSS chuẩn và `scripts/test-ui-design-system-guard.mjs`; không thay gate kiểm tra bằng một tên thương mại. Sau test/QA phải dọn run-scoped artifacts đúng lifecycle.

Nguyên tắc UI cho người vận hành: được phép thiết kế giao diện PC và mobile khác nhau nếu giúp thao tác rõ hơn. Mọi nút chính phải dễ thấy, dễ bấm với người không rành máy tính; trạng thái thành công/cảnh báo/lỗi phải có màu xanh/vàng/đỏ rõ ràng; bố cục phải phân nhóm, ít rối, không dồn quá nhiều chức năng vào một vùng.

Nguyên tắc AI runtime bổ sung: các capability review, listing/policy, image generation và chat-CSKH phải định tuyến qua **provider registry + adapter hợp lệ** theo scope và policy; không hardcode một thương hiệu trong nghiệp vụ hoặc UI. Dữ liệu đầu vào AI chỉ lấy từ Product/Chat/Warehouse Core; output vẫn là nháp/chờ operator xác nhận.

Runtime cleanup bắt buộc: đóng đúng tab/profile/runtime được mở cho WorkId sau khi lưu chứng cứ, không đóng session WIP của agent khác. Trước khi mở profile/browser, xác minh quyền sở hữu và trạng thái; profile đang bận thì chọn instance khác được cấp quyền. Browser cần quan sát phải visible/headful; ưu tiên DOM/CDP không chiếm chuột/phím của user; nếu tương tác độc quyền cần Owner xác nhận. Không khởi tạo runtime không được cấp quyền để thay thế adapter lỗi.

Routing năng lực bắt buộc: vấn đề UI/UX dùng `ui_design_review`; vấn đề code/kiến trúc dùng `technical_review`; nội dung listing dùng `marketplace_policy_review`; ảnh sản phẩm dùng `image_generation` kèm product reference; chat/CSKH dùng `chat_grounded_response` qua Product/Chat/Warehouse Core. Nhà cung cấp/model và chiến lược fallback do registry cấu hình, không sửa logic UI/kinh doanh khi đổi nhà cung cấp. Mọi thiếu capability hoặc quyền ghi phải fail-closed tại thao tác đó, không mở quyền vượt scope.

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

Mọi file source/canonical do agent tạo hoặc sửa phải tuân theo `governance/source-file-size-policy.json`; ngưỡng tối đa và cảnh báo được xác định tại đó, không lặp số cố định ở các rule khác.

- File vượt ngưỡng tối đa do policy hiện hành quy định và thuộc scope sửa → tách theo core logic / route / adapter / UI / helper.
- File ở vùng cảnh báo của policy → ưu tiên tách khi thêm tính năng lớn, tránh monolith.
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