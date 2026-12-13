# R39 Post-deployment recheck â€” 2026-12-13 20:10 +07

WorkId: SHV-OMIHUB-FULL-SOURCE-REPLACEMENT-20261119
Round: R39 ACTIVE (do not open R40)
Repository: E:\ShopHuyVan\analytics
Base commit: 20a4b5cbeb1a3ed9d2664910cb4787d3253295c7
Scope: read-only verification after the three-lane A production release; no source or production mutation.

## Local test execution

All commands were executed on the project workspace and returned exit code 0:

- `npm test`: 814/814 passed, 139 suites, 0 failed, 0 skipped.
- `npm test --prefix apps/worker-api`: source syntax checks and 5/5 push-retention tests passed.
- `npm run gate:d1:source`: authority integration 7/7 and quota integration 10/10 passed.
- `npm run gate:d1:release`: read-only gate PASS. Snapshot at 2026-12-13T13:03:37.803Z: 2,114,031 rowsRead / 5,000,000 (42.28%); 70,913 rowsWritten / 100,000 (70.91%); contract NORMAL. This is not D1-010 authorization.
- `npm run test:ui-guard`: PASS.
- `node scripts/check-code-size.mjs`: PASS; no first-party source exceeds 200KB. Six files at/above the 140KB review threshold were reported as warnings, not failures.
- `git diff --check`: PASS.

## Live HTTP smoke tests

- Frontend `/`: 200.
- Frontend `/login.html`: 200.
- Frontend `/wrangler.jsonc`: 404 (expected; config is not publicly served).
- Main API `/health`: 200.
- Push-retention `/health`: 200; response confirms DB, LOG_DB and LOG_R2 bindings are present.

A second Wrangler deployment-list attempt without vault injection was intentionally read-only and failed because Wrangler requires CLOUDFLARE_API_TOKEN in non-interactive mode. No token was printed or added to the environment. This does not invalidate the prior signed/pre-post deployment evidence, but this recheck does not claim a new deployment inventory readback.

## Legacy Push-retention source database â€” read-only D1 query

Using the existing `monitor-read` vault scope only, queried legacy D1 `43063e62-f7f6-441a-80f9-c9d154ce75c2`; no SQL writes were issued.

- `marketplace_push_sync_queue` exists with the expected queue columns.
- Retention index `idx_marketplace_push_sync_queue_terminal_retention` exists.
- Current grouped status counts:
  - `done`: 5,120 rows; all 5,120 older than 14 days.
  - `log_only`: 224 rows; all 224 older than 14 days.
  - `processing`: 1,272 rows; all 1,272 older than 14 days.
  - `quarantined`: 3,590 rows; all 3,590 older than 14 days.
- The worker's allowed delete statuses are only `done`, `log_only`, and `skipped`; therefore `processing` and `quarantined` are not selected or deleted. Current read-only snapshot contains no `skipped` group.
- Current HEAD source search did not find an active producer/inserter for `marketplace_push_sync_queue`; producer references are present only in historical commits/docs and the retention implementation. The table is explicitly the legacy DB, not OmiHub Core D1. Treat this as a legacy backlog cleanup lane, not evidence that the current Main API is still enqueueing this table.
- Eligible terminal backlog at this snapshot is 5,344 rows. The worker is bounded to 100 rows/batch and 1,000 rows/run. No scheduled job was manually invoked and no rows were changed.

The first natural scheduled run remains pending for 2026-12-14 08:12 +07. Its post-run readback must confirm only eligible terminal rows were archived to R2, verified, indexed in LOG_DB, then deleted; the 1,272 processing and 3,590 quarantined rows must remain intact.

## Official InfraGuard route status

Ran `node scripts/project-update.mjs plan shophuyvan-analytics` in `D:\InfraGuard` (read-only). The plan returned `ok: true` for contract/backup planning, but `release: null` because the Cloudflare route remains `mapped_disabled`. This is not an executable official production release plan.

The InfraGuard repository currently has unrelated dirty and untracked changes across multiple projects. No InfraGuard files were edited, staged, cleaned, committed or deployed in this recheck. Do not reset or overwrite that work. The R39 three-lane deployment was already performed under the separately authorized one-time break-glass release; the official route fix remains open for the next release.

## Production and data safety

- No deploy, migration, D1 write, archive run, delete, cron change or secret mutation was performed in this recheck.
- D1-010 remains unapproved; migrations 0007 and 0022 remain unapplied.
- PO receipt remains fail-closed with `MIGRATION_0022_REQUIRED`.
- Duplicate `huyvan-worker-api-production`, Chat API and ADS Archive remain untouched.
- The ShopHuyVan repository remains on `main`, HEAD equals `origin/main`, and worktree is clean.
- Existing cleanup evidence remains 282 ignored cache/temp files removed and 2,866,491 bytes reclaimed. No new project temp artifact was retained; the temporary read-only query script was removed.

## Status

Source, CI and three-lane production deployment remain verified by the preceding release evidence. This recheck adds fresh local test and read-only smoke evidence. R39 remains ACTIVE until:
1. the first natural retention run on 2026-12-14 08:12 +07 is inspected and verified;
2. the official InfraGuard scoped-release route is repaired and tested without disturbing unrelated InfraGuard work;
3. D1-010 is separately approved before migrations 0007/0022 are considered.

No R40 opened.

Test evidence JSON: output/evidence/engineering-governance/r39-postdeploy-recheck-20261213.json (SHA-256 E3E863AF54F582387C6BC342B404648945C974E934E033B50DE7042D3F1B95D2).
