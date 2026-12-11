# Repository Operations

## 1. Worktree Audit

Truoc khi sua:

- `git status --short`
- `git diff --stat`

Phan loai:

- `KEEP-CORE`: file active, dung owner
- `KEEP-WRAPPER`: path public con caller, giu wrapper
- `DEPRECATE`: nghi ngo con caller, chua du xoa
- `DELETE`: da du caller audit

Khong duoc stage/stash/revert file ngoai scope neu user chua yeu cau.

## 2. Hook Bridge

Moi task sua code phai chay:

1. `before-edit`
2. `after-edit`
3. `before-final`

Lenh chuan:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File C:\Users\Admin\.codex\scripts\ecc-hook-bridge\run-ecc-mode.ps1 -Mode before-edit -RepoPath E:\ShopHuyVan\analytics -Profile standard
```

## 2A. Full-Stack Production Release — Owner Policy (2026-12-11)

- Production deployment is **one coordinated full-stack release** from the main repository and one commit. Do not publish frontend, main API, retention, chat, or ads/archive as independent production releases.
- The canonical deployment control plane is InfraGuard project `shophuyvan-analytics`, using `.deploy/deploy.project.json` and `DEPLOYMENT_RUNBOOK.md`. Direct `wrangler deploy`, Pages deploy, and the retired local FE-only deploy command are not release paths.
- The configured release set is all five registered Cloudflare lanes:
  - `frontend`: `shophuyvan-analytics`
  - `main-api`: `huyvan-worker-api`
  - `push-retention`: `huyvan-push-retention-worker`
  - `chat-api`: `shophuyvan-chat-api`
  - `ads-archive`: `shv-ads-archive-api`
- Canonical InfraGuard sequence on the authorized Admin machine:
  1. `project-update.mjs plan shophuyvan-analytics`
  2. `project-update.mjs backup shophuyvan-analytics --confirm`
  3. `project-update.mjs update shophuyvan-analytics --confirm`
- Before the single update: route and all five targets must be enabled/read back; D1 release quota must be below 80% for both reads and writes; complete tests and all-lane preflight must pass; D1 and Worker rollback checkpoints must be verified; required scoped permissions must be present.
- If any lane, migration, backup, quota, permission, or compatibility check fails, **hold the entire release**. Do not fall back to a partial frontend-only or worker-only deploy.
- After release, verify version/SHA and health/readback for every configured lane, then run real desktop and iPhone E2E against the same release. Revoke temporary scoped permissions after successful verification.
- Current route status is `mapped_disabled`; production release remains HOLD until InfraGuard enables the project and every precondition passes. A passing read-only D1 gate alone is not deployment authorization.
- Historical handoff notes may mention earlier one-lane deployments; they are retained as audit history and do not override this current policy.
## 2B. Source Size Policy

- First-party source size limits and warning thresholds have one canonical definition in `governance/source-file-size-policy.json`; checks must import that policy rather than duplicate numeric limits.

## 3. Delete Rules

Chi xoa file khi da kiem caller/import/reference bang `rg` hoac `git grep`.

Dac biet voi docs:

- Xoa doc history chi khi khong con doc canonical nao tro den no.
- Khong xoa `generated/`, `audits/`, `contracts/`, `migrations/` neu script/tool con doc truc tiep.
- File `tmp-*`, debug script, archive log khong con caller co the xoa ngay sau caller audit.

## 4. Docs Routing

- `docs/PROJECT-CURRENT-STATE.md` chi giu current state.
- `docs/SHOPHUYVAN-PROJECT-SNAPSHOT.md` chi giu snapshot kien truc.
- Feature docs chi giu owner, route, guard, open item.
- Khong append lich su dai tro lai `docs/features/*.md`.

## 5. Current Cleanup Notes

- Da xoa old archive history docs va mot temp verify script sau caller audit.
- Giu lai:
  - `docs/generated/shopee-live-api-audit.md` vi `scripts/shopee-live-api-audit.mjs` con sinh file nay
  - `docs/audits/d1_data_duplicate_audit.sql` vi van la SQL audit co the chay lai

## 6. Lane Audit Matrix

Da bi xoa khoi repo sau caller audit:
- `apps/fe/pages/{admin-shopee-diagnostics,promotions-list,flash-auto,chat-zalo,reviews,shopee-review}.html`
- JS/CSS tuong ung cua cac page tren

Con trong repo (co caller runtime, chua du dieu kien xoa):
- `apps/fe/pages/admin-purchase.html`
- `apps/fe/pages/admin-users.html`
- `apps/fe/pages/customer-database.html`
- `apps/fe/pages/dashboard_video.html` (da migrate shared shell)
- `apps/fe/pages/import-orders.html`
- `apps/fe/pages/product-detail.html`
- `apps/fe/pages/scan-qr.html`
- `apps/fe/pages/cost-settings.html`
- `apps/fe/pages/cctv_packing.html`, `video_dong_goi.html` (chua migrate shared shell)

De xoa them: dung `rg` kiem caller truoc, doi caller sang shell moi hoac xoa caller truoc.
