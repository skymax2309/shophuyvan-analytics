# DEPLOYMENT RUNBOOK - ShopHuyVan Analytics

> File này do InfraGuard sinh từ registry chuẩn. Không đặt token, cookie, mật khẩu hoặc secret vào file này. Customer chỉ đọc phần `route` trong `.deploy/deploy.project.json`; phần `adminExecutor` chỉ dành cho máy Admin.

## Route portable

- Project ID: `shophuyvan-analytics`
- Trạng thái source: `ready`
- Repo rollback/backup: `skymax2309/ShopHuyVan-Analytics-Backup`, branch `main`.
- Không có bước GitHub production riêng; GitHub rollback là kênh checkpoint/khôi phục.
- Local production: không áp dụng.
- Cloudflare: `mapped_disabled`, accounts `efe50fab1dd644088d681fb14a4838ae`, `39cf0fe9b3eda88bda53e369770cabeb`, `0af62f8ed73f84c95453102139345d6f`.

### Cloudflare lanes
- frontend: worker `shophuyvan-analytics` trên account `efe50fab1dd644088d681fb14a4838ae` (config `apps/fe/wrangler.jsonc`)
- main-api: worker `huyvan-worker-api` trên account `efe50fab1dd644088d681fb14a4838ae` (config `apps/worker-api/wrangler.toml`)
- push-retention: worker `huyvan-push-retention-worker` trên account `efe50fab1dd644088d681fb14a4838ae` (config `apps/worker-api/wrangler.push-retention.toml`)
- chat-api: worker `shophuyvan-chat-api` trên account `39cf0fe9b3eda88bda53e369770cabeb` (config `apps/chat-worker-api/wrangler.toml`)
- ads-archive: worker `shv-ads-archive-api` trên account `0af62f8ed73f84c95453102139345d6f` (config `apps/ads-archive-worker/wrangler.toml`)

## Quy trình cập nhật bắt buộc trên máy Admin

1. Xem plan: `"D:\InfraGuard\runtime\node.exe" "D:\InfraGuard\scripts\project-update.mjs" plan shophuyvan-analytics`
2. Tạo checkpoint + push GitHub + R2 rollback: `"D:\InfraGuard\runtime\node.exe" "D:\InfraGuard\scripts\project-update.mjs" backup shophuyvan-analytics --confirm`
3. Route production đã map chính xác nhưng release đang khóa theo policy. Chỉ plan/backup cho tới khi gate được bật.
4. Luồng gộp backup trước rồi release: `"D:\InfraGuard\runtime\node.exe" "D:\InfraGuard\scripts\project-update.mjs" update shophuyvan-analytics --confirm`

Luồng `update` luôn tạo checkpoint trước. Release chỉ chạy khi route đúng, live verification PASS, quyền project được allowlist và readback production xác minh thành công. Nếu một gate fail thì dừng; không fallback sang account/repo/target khác.

## Luật cho chat/agent sau

- Bắt buộc đọc file này và `.deploy/deploy.project.json` trước khi push/deploy.
- Customer/CorePilot Customer chỉ được dùng `route`; không phụ thuộc `adminExecutor` hoặc đường dẫn `D:\InfraGuard`.
- Không tự đổi Git remote, Cloudflare account, Pages/Worker target, runtime hoặc local artifact path.
- Không đọc/chép secret từ browser profile, env hoặc vault vào source. Credential chỉ lấy qua vault được quản lý.
- Sau release phải có readback version/SHA/health. Không gọi DONE chỉ vì command trả exit 0.

## Đồng bộ contract

Sau khi InfraGuard registry thay đổi, chạy trên máy Admin:

`"D:\InfraGuard\runtime\node.exe" "D:\InfraGuard\scripts\sync-deployment-contracts.mjs" --write`
