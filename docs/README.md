# ShopHuyVan Docs

Đây là điểm vào duy nhất cho tài liệu dự án. File trong `docs/` không bị ép giới hạn `30KB`; tài liệu được gom theo tính năng để tránh nhiều nguồn cạnh tranh.

## Tài liệu điều phối

- `PROJECT-CURRENT-STATE.md`: trạng thái triển khai, test, deploy và phần còn mở.
- `SHOPHUYVAN-PROJECT-SNAPSHOT.md`: snapshot kiến trúc và roadmap tổng thể.
- `changelog.md`: thay đổi sản phẩm theo ngày.
- `handoff/LATEST.md`: handoff gần nhất cần tiếp tục.

## Tài liệu theo tính năng

- `features/core-warehouse.md`: Warehouse/Core, ownership dữ liệu, write path, read-model và migration.
- `features/marketplace-api.md`: endpoint marketplace, quyền API, progress, checklist và audit hành động.
- `features/chat-cskh.md`: Chat Core, AI CSKH, schema, transport, deploy và cleanup legacy.
- `features/ui-ux.md`: UI master prompt, design system, checklist production và responsive.
- `features/automation.md`: Python automation, runner, profile và browser helper.
- `features/facebook-crm.md`: External API và webhook cho Facebook CRM.
- `features/repository-operations.md`: Git workflow và cleanup worktree.

## Contract, generated và lịch sử

- `contracts/chat/`: policy machine-readable cho Chat AI.
- `contracts/facebook-crm/`: OpenAPI và Postman collection.
- `generated/`: báo cáo do script tạo; không nhập tay vào file generated.
- `migrations/`: SQL migration.
- `audits/`: SQL audit có thể chạy lại.
- `archive/cleanup-history.md`: lịch sử cleanup/refactor đã đóng.
- `archive/handoff-history.md`: handoff cũ đã đóng.

## Quy tắc cập nhật

1. Trạng thái mới ghi đầu `PROJECT-CURRENT-STATE.md`.
2. Nội dung feature cập nhật đúng một file trong `features/`.
3. Endpoint marketplace chỉ cập nhật `features/marketplace-api.md`.
4. Không tạo thêm file `current-state`, `snapshot`, `progress`, `checklist` hoặc `*-final` cạnh tranh.
5. File generated và contract giữ riêng vì có script/tool đọc trực tiếp.

## Mapping đường dẫn cũ

| Nhóm cũ | Nguồn mới |
|---|---|
| `warehouse-core-map.md`, `core-data-map.md`, `shop-order-product-core-plan.md` | `features/core-warehouse.md` |
| `marketplace-endpoint-progress.md`, `marketplace-endpoint-master-checklist.md`, Shopee audit/permission | `features/marketplace-api.md` |
| `chat-*.md`, `ai-support-policy.md` | `features/chat-cskh.md` |
| `ui-design-system.md`, `ui-production-checklist.md`, UI master prompt | `features/ui-ux.md` |
| `python-automation.md` | `features/automation.md` |
| `facebook-crm-api.md`, prompt webhook TMĐT | `features/facebook-crm.md` |
| `GIT-WORKFLOW.md`, `CODEX-CLEANUP-WORKTREE.md` | `features/repository-operations.md` |
