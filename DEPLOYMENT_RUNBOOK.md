# DEPLOYMENT RUNBOOK - ShopHuyVan Analytics

> **R39 / Option C (14/12/2026):** ShopHuyVan sở hữu quyền thực thi. InfraGuard quản lý tập trung tài khoản, vòng đời xác thực và provision kết nối đúng phạm vi, không điều phối hoặc phê duyệt từng lần triển khai. Contract hiện hành: `.project/operations.json`; kiểm tra bằng `node scripts/check-project-operations.mjs`. Release vẫn HOLD; chưa có executor, backup/rollback và kết nối thực thi đã provision được nghiệm thu. Không yêu cầu Agent đăng nhập riêng nếu đã có kết nối hợp lệ. Không đặt secret vào tài liệu. Mapping và các lệnh InfraGuard cũ bên dưới chỉ là lịch sử, không được thực thi hoặc đồng bộ lại trong cutover này.

## Route portable — mapping lịch sử, không phải quyền thực thi

- Project ID: `shophuyvan-analytics`
- Trạng thái source: `ready`
- Repo rollback/backup: `skymax2309/ShopHuyVan-Analytics-Backup`, branch `main`.
- Không có bước GitHub production riêng; GitHub rollback là kênh checkpoint/khôi phục.
- Local production: không áp dụng.
- Cloudflare: `mapped_disabled`, accounts `efe50fab1dd644088d681fb14a4838ae`, `39cf0fe9b3eda88bda53e369770cabeb`, `0af62f8ed73f84c95453102139345d6f`.

### Cloudflare lanes
- frontend: worker `shophuyvan-analytics` trên account `efe50fab1dd644088d681fb14a4838ae` (config `apps/fe/wrangler.jsonc`)
- main-api: worker `huyvan-worker-api` trên account `efe50fab1dd644088d681fb14a4838ae` (config `services/app/wrangler.toml`)
- push-retention: worker `huyvan-push-retention-worker` trên account `efe50fab1dd644088d681fb14a4838ae` (config `apps/worker-api/wrangler.push-retention.toml`)
- chat-api: worker `shophuyvan-chat-api` trên account `39cf0fe9b3eda88bda53e369770cabeb` (config `apps/chat-worker-api/wrangler.toml`)
- ads-archive: worker `shv-ads-archive-api` trên account `0af62f8ed73f84c95453102139345d6f` (config `apps/ads-archive-worker/wrangler.toml`)

## Quy trình Admin cũ — RETIRED FOR R39 PILOT (KHÔNG CHẠY)

1. Xem plan: `"D:\InfraGuard\runtime\node.exe" "D:\InfraGuard\scripts\project-update.mjs" plan shophuyvan-analytics`
2. Tạo checkpoint + push GitHub + R2 rollback: `"D:\InfraGuard\runtime\node.exe" "D:\InfraGuard\scripts\project-update.mjs" backup shophuyvan-analytics --confirm`
3. Route production đã map chính xác nhưng release đang khóa theo policy. Chỉ plan/backup cho tới khi gate được bật.
4. Luồng gộp backup trước rồi release: `"D:\InfraGuard\runtime\node.exe" "D:\InfraGuard\scripts\project-update.mjs" update shophuyvan-analytics --confirm`

Luồng `update` luôn tạo checkpoint trước. Release chỉ chạy khi route đúng, live verification PASS, quyền project được allowlist và readback production xác minh thành công. Nếu một gate fail thì dừng; không fallback sang account/repo/target khác.

## Luật cho chat/agent sau

- Đọc `.project/operations.json`, `docs/features/repository-operations.md` và WorkId R39 trước mọi release. Không dùng legacy adminExecutor làm đường thay thế. Chỉ main-api thuộc pilot; không chạy migration hoặc tác động lane khác.
- Customer/CorePilot Customer chỉ được dùng `route`; không phụ thuộc `adminExecutor` hoặc đường dẫn `D:\InfraGuard`.
- Không tự đổi Git remote, Cloudflare account, Pages/Worker target, runtime hoặc local artifact path.
- Không đọc/chép secret từ browser profile, env hoặc vault vào source. Credential chỉ lấy qua vault được quản lý.
- Sau release phải có readback version/SHA/health. Không gọi DONE chỉ vì command trả exit 0.

## Đồng bộ contract cũ — chỉ lưu vết, KHÔNG CHẠY

Lệnh lịch sử trên máy Admin (đã ngừng áp dụng cho cutover R39; tránh ghi đè contract và tài liệu thuộc dự án):

`"D:\InfraGuard\runtime\node.exe" "D:\InfraGuard\scripts\sync-deployment-contracts.mjs" --write`


<!-- Manual verified-state appendix 2026-12-13; InfraGuard sync may overwrite this file, re-append from docs/PROJECT-CURRENT-STATE.md. -->

## 2026-12-13 — R39 takeover: production verified, push-retention restored (source)

Verified live (read-only, InfraGuard vault monitor-read) 2026-12-13 11:24–11:27 UTC,
account `efe50fab1dd644088d681fb14a4838ae`, cron total **5/5** (Free limit):

- Frontend `shophuyvan-analytics`: deployment `525cf1ae…`, version `5399df5b…`
  (2026-12-13, wrangler). Orphan crons `0 0 * * *` + `*/5 * * * *` have no
  scheduled handler in FE source and consume 2/5 slots. `wrangler.jsonc` was
  publicly served; fixed via `apps/fe/.assetsignore` + pinned `account_id`.
- Main API `huyvan-worker-api`: deployment `227559f5…`, version `3cf22899…`
  (2026-12-08; source HEAD is ahead). Bindings match `services/app/wrangler.toml`
  exactly: D1 `shophuyvan-omihub-core-v1` (`e5a38920…`, 77.7 MB), 4 R2 buckets,
  crons `*/10 * * * *` + `0 3 1 * *`, required secrets present (names only).
  The old "staging / unassigned DB" header comment was stale and is replaced.
  Applied migrations 0001–0006, 0008–0021; **0007 + 0022 pending**, gated by
  D1-010 owner approval + backup/rollback. PO receipt fail-closes with
  `MIGRATION_0022_REQUIRED` until 0022 is applied; other paths unaffected.
- Push-retention `huyvan-push-retention-worker`: live version `c0671d4a…`
  (2026-09-07), bindings DB legacy `43063e62…` + LOG_DB `c5c7c930…` +
  LOG_R2 `huyvan-logs`, schedules `[]`. Source/config had been deleted in
  `44b53d0e` while the Worker kept running. Restored under `apps/worker-api/`
  (config, source, legacy migrations as historical record — do not apply,
  tests 5/5). Hardening: archive verified → index recorded → delete;
  100/batch, 10 batches, 1000 rows/run ceiling; candidate re-check.
  Restoring cron `12 1 * * *` needs a free slot (account at 5/5).
- Duplicate `huyvan-worker-api-production` (2026-11-20 code, same core D1,
  cron `*/10`) is not a listed lane; recorded, not touched.
- Chat API live on `39cf0fe9…` (source removed, out of scope, untouched).
  `shv-ads-archive-api` not found on mapped account `0af62f8e…`; contract
  lanes for chat/ads point at nonexistent configs — InfraGuard registry
  correction needed, not a silent repo edit.
- D1 quota gate PASS 2026-12-13: rowsRead 2,036,456/5,000,000,
  rowsWritten 69,462/100,000 (69.46%, threshold 80%).
- Tests: baseline `npm test` 814/814 PASS; retention 5/5; `gate:d1:source`,
  `gate:d1:release`, `test:ui-guard`, code-size PASS. Cleanup freed
  2,866,491 bytes / 282 ignored cache+temp files.
- Deploy route: InfraGuard scoped-release plan currently BLOCKED
  (`SCOPED_RELEASE_PRECHECK_FAILED`, also for the 2026-12-08 scope);
  no deploy performed in this checkpoint. Rollback versions above.

---

## 2026-12-13 — R39 break-glass release DEPLOYED (owner decision, 3 lanes A)

Owner authorized a one-time managed break-glass release via AKIONE + Wrangler
for exactly the three A lanes on account `efe50fab…`, vault `deploy-write`
credential injected via env only (never printed). InfraGuard scoped-release
remains BLOCKED (`SCOPED_RELEASE_PRECHECK_FAILED`, also for the 2026-12-08
scope) — finding: fix the official route before the next release; registry
chat/ads lanes still point at nonexistent configs.

Sequential deploy with pre/post readback (evidence in session dir
`r39-takeover-20261213-46851a38`, pre SHA `5CB12CFE…`, post SHA `93A1EB54…`):

- Frontend `shophuyvan-analytics`: `triggers.crons=[]` in config, deployed
  version `443d2a8b-e425-418b-9176-b305c919f2de` (deployment `5c09f25e…`).
  Orphan crons `0 0 * * *` + `*/5 * * * *` removed, live cron list empty,
  `/`, `/login.html`, `/dashboard.html` 200, `/wrangler.jsonc` now 404.
  Rollback version `89d21349…`.
- Main API `huyvan-worker-api`: compatibility gate PASS without migrations —
  0007 is additive indexes only, no `INDEXED BY` in code, analytics fallback
  for no-0007 schema present; 0022 PO receipt stays fail-closed
  `MIGRATION_0022_REQUIRED`. Deployed version
  `4aa6e27d-c816-4f14-9a03-9ec26eb1aea0` (deployment `0976ddb1…`), crons
  `*/10 * * * *` + `0 3 1 * *` preserved, secrets preserved, plain
  `OMIHUB_ARCHIVE_PASSPHRASE` var removed, `/health` 200 ONLINE,
  unauth orders/auth-me 401. Rollback version `3cf22899…`.
  **No migration 0007/0022 applied; D1-010 still not approved.**
- Push-retention `huyvan-push-retention-worker`: deployed version
  `ac35ba2b-d701-4bbc-8568-0e16a9a736ec` (deployment `05229a88…`), cron
  `12 1 * * *` (08:12 Asia/Ho_Chi_Minh), bindings DB legacy + LOG_DB +
  LOG_R2, `/health` 200, `/` 404. Rollback version `c0671d4a…`.
  Retention was NOT force-run; first natural scheduled run is
  2026-12-14 08:12 +07 — observe idempotency/batch cap/record-before-delete.
- Account cron total **4/5**. Duplicate `huyvan-worker-api-production`
  unchanged (deployment `649a0570…`, cron `*/10`), Chat API / ADS Archive
  untouched, no production data changed, no destructive cleanup.

---

## 2026-12-13 20:10 +07 — R39 post-deployment real recheck

- Re-ran on the actual workspace: `npm test` 814/814 PASS (139 suites); `npm test --prefix apps/worker-api` syntax + retention 5/5 PASS; `gate:d1:source` 7/7 + 10/10 PASS; `gate:d1:release` read-only PASS; UI Guard PASS; code-size PASS; `git diff --check` PASS.
- Fresh read-only D1 snapshot: 2,114,031 rowsRead (42.28%), 70,913 rowsWritten (70.91%), contract NORMAL. This does not authorize D1-010.
- Live HTTP: FE `/` 200, `/login.html` 200, `/wrangler.jsonc` 404; Main API `/health` 200; Push-retention `/health` 200.
- Read-only `monitor-read` query of legacy retention D1 confirms `marketplace_push_sync_queue` and retention index exist. Counts: done 5,120; log_only 224; processing 1,272; quarantined 3,590; all rows in these groups are older than 14 days. Worker selects only done/log_only/skipped; processing/quarantined remain excluded. Eligible terminal backlog snapshot: 5,344 rows, capped at 1,000 per run. No retention job was manually invoked and no rows changed.
- Current HEAD source search finds no active producer for the legacy queue; treat this as a legacy backlog retention lane, not evidence of a current Main API producer.
- InfraGuard `project-update plan shophuyvan-analytics` was run read-only: backup plan ready, but `release=null` because Cloudflare route remains `mapped_disabled`. InfraGuard repo has unrelated dirty/untracked work; it was not modified or cleaned.
- ShopHuyVan main worktree remains clean and synced. Existing cleanup: 282 ignored cache/temp files removed, 2,866,491 bytes reclaimed. Temporary read-only query script removed.
- Evidence: `docs/handoff/R39_POSTDEPLOY_RECHECK_20261213.md`.
- Open: observe natural Push-retention run 2026-12-14 08:12 +07; fix InfraGuard scoped-release route before next release; D1-010 still required for migrations 0007/0022. R39 ACTIVE; no R40.
