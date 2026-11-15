---
name: shophuyvan-work-close-guard
description: Bắt buộc cho thay đổi code ShopHuyVan, đóng hoặc hủy công việc bằng chứng Git, Graphify, E2E và cleanup.
---

# ShopHuyVan Work Close Guard

Mỗi việc một WorkId, một nguồn trạng thái: E:\ShopHuyVan\state\work-items\<WorkId>.json. Handoff chỉ trỏ WorkId; không mở vòng mới khi lane đang ACTIVE hoặc BLOCKED.

1. Tiếp nhận: đọc CURRENT_HANDOFF, work item, Git status, xác nhận owner, lane, paths, baseCommit. Dùng Graphify affected tìm caller và dependency trước khi sửa, đối chiếu với source thật. Không đụng WIP người khác.
2. Trước sửa: START_CHAT_GATE với WorkId, sau đó VERIFY_EDIT_GATE BeforeEdit với WorkId. Gate phải thấy work item ACTIVE, Graphify node có thật và không xung đột lane/paths.
3. Thực thi: sửa source chuẩn trong repo; off-tree, mock, tài liệu hoặc bài kiểm thử riêng chưa phải DONE. Không thay đổi production hay phát hành khi thiếu quyền duyệt.
4. Nghiệm thu: E2E theo phạm vi, Graphify update rồi affected sau sửa, ECC, diff --check, xóa scratch trong finally bằng SHV_TEST_ARTIFACT_LIFECYCLE và VerifyAll residue0. Test JSON dưới output/evidence có counts.total > 0, counts.failed=0, lưu SHA256.
5. Git: cài local `git config --local core.hooksPath .githooks` (chỉ repo analytics), xác nhận `git config --local --get core.hooksPath` là `.githooks`. Để commit dùng biến môi trường `SHV_WORK_ID=<WorkId>`; hook chặn khi thiếu WorkId, staged path ngoài manifest, Graphify stale, test evidence fail hoặc còn scratch. Stage và commit CHỈ paths WorkId sở hữu sau nghiệm thu. Không commit chung các WIP khác. DONE đòi hỏi commit mới trên mỗi path kể từ baseCommit, không dirty path, Graphify không stale, test SHA khớp và sạch scratch.
6. Hủy: CANCELLED phải có lý do và đã hoàn tác/dọn sạch phạm vi, không còn WIP hay commit mới chưa xử lý. Không được hiểu lời chủ dự án "không làm" là bỏ code giữa chừng.
7. BLOCKED: ghi chính xác nguyên nhân, owner và điều kiện tháo; không mở việc trùng lane và không tự nâng lên DONE.

Work item schema: shv-work-item/v1 với id, scope, repo, lane, owner, status, baseCommit (40 hex), paths[], graphTargets[], tests: {evidence,sha256}. Trạng thái ACTIVE, BLOCKED, DONE, CANCELLED.

Machine checks:
node E:\ShopHuyVan\analytics\scripts\shv-work-close-gate.mjs --work-id WORK_ID --phase BeforeEdit
node E:\ShopHuyVan\analytics\scripts\shv-work-close-gate.mjs --work-id WORK_ID --phase PreCommit
node E:\ShopHuyVan\analytics\scripts\shv-work-close-gate.mjs --work-id WORK_ID --phase BeforeFinal

CI checkpoint (analytics): mọi commit MỚI thuộc PR vào main phải có dòng trailer cuối `Work-Id: SHV-...-YYYYMMDD` và scope snapshot ở `governance/work-scopes/<WorkId>.json`. Snapshot chỉ ghi owner/allowed paths/baseCommit để CI đối chiếu từng file thay đổi; KHÔNG tạo nguồn sự thật thứ hai cho trạng thái task. Trạng thái ACTIVE/DONE/BLOCKED/CANCELLED vẫn chỉ ở `E:\ShopHuyVan\state\work-items`. Trước commit phải đảm bảo snapshot nằm trong `paths` của task; sau commit controller phải xác nhận DONE bằng Source Gate. CI chạy `node scripts/ci-work-scope-guard.mjs --base <base-sha> --head <head-sha>` và regression Git thực. Không tạo snapshot giả để lách owner.

Giới hạn: `git -c core.hooksPath=...` hoặc `git commit --no-verify` có thể bypass LOCAL hook. PR workflow chỉ được kiểm thực tế sau khi push; script từ PR branch và snapshot cùng PR vẫn có thể bị sửa. GitHub branch protection/review bắt buộc cùng bảo vệ `.github/workflows`, `scripts/ci-work-scope-guard.mjs`, `governance/work-scopes` cần cấu hình riêng từ phía chủ repository, chưa được xác minh. Root `E:\ShopHuyVan` nằm ngoài Git analytics nên PowerShell Gate không nằm trong commit. Không tự claim khóa tuyệt đối hoặc product DONE.
