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

## 2A. Project-Owned Operations — R39 Option C (2026-12-14)

- Owner decision: InfraGuard owns centralized account/connection lifecycle and secure provisioning of authorized project-scoped connections. ShopHuyVan owns execution, CI/CD, backup, rollback and scoped release approval. A valid provisioned connection must not require a new Agent login or per-deploy InfraGuard permission. Current provisioning is not yet verified. See the project-root `SHV_PROJECT_OWNED_OPERATIONS` governance rules.
- The project-owned inventory contract is `.project/operations.json`; validate it locally with `node scripts/check-project-operations.mjs`. InfraGuard may consume the contract read-only but must not act as executor.
- Local recovery preflight: `node scripts/check-project-operations.mjs --local-checkpoints SHV-OMIHUB-FULL-SOURCE-REPLACEMENT-20261119`. This explicit mode reads the canonical ACTIVE WorkId and verifies both retained directories, their exact payload sets and SHA-256 digests, linked backup/restore/build receipts, scope, and byte-for-byte reproduction of both Git source archives from committed trees. The command is read-only and does not require provider credentials or network access. It returns `LOCAL_CHECKPOINT_INTEGRITY_PASS_RELEASE_HOLD` and `releaseReady:false` on success. It does not verify the live binary, a remote immutable backup, actual rollback, current remote Git head, current provider identity or fresh quota. Do not treat this command as a replacement for the production release gate. The normal metadata check and existing CI remain unchanged; local checkpoint regression fixtures run in the existing operations-contract unit suite.
- This R39 pilot is limited to `main-api` (`huyvan-worker-api`, `services/app/wrangler.toml`) in the mapped ShopHuyVan account. All other lanes are outside this cutover.
- Build validation is project-owned: `scripts/build-main-api-dry-run.mjs --source-sha <full-commit>` (run through Node with a project lifecycle-created `SHV_TEST_RUN_ROOT`). It checks ancestry of the local origin/main ref, extracts the exact committed tree, verifies config and source blob hashes, installs locked dependencies, uses Wrangler 4.71.0 dry-run only, hashes outputs and cleans scratch. GitHub workflow `.github/workflows/main-api-build-verify.yml` is manual, read-only, and does not upload or deploy. A real release must separately verify remote source, retention, approval and rollback.
- Current contract state: CI metadata enabled; deploy, backup, restore and rollback disabled. A valid metadata contract is not production approval. Do not use the historical InfraGuard executor or direct Wrangler as a fallback.
- Before enabling the project-owned release executor, verify provider-authorized project-scoped connection provisioning and actual capabilities (not a separate Agent login), repository and Worker identity, exact approved source and reproducible artifact, fresh D1 quota below 80% for reads and writes, tests, verified backup/rollback checkpoint, scoped owner approval, and production version/health readback.
- D1 migrations (including D1-010/0007/0022) are out of scope. No unrelated lane, account, trigger, binding or production data mutation.
- Preserve the old generated contract and handoff as historical evidence during cutover. Do not overwrite project-owned configuration by running legacy contract synchronization.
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
