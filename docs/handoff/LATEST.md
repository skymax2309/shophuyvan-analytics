# MAIN Phase 2 D1 hotpath production rollout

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

- Status: review_d1_hotpath_production_pass_retention_cron_open
- Updated: 2026-09-08 07:42 +07:00
- Repo: E:\ShopHuyVan\analytics

## Summary

- `2026-09-08 07:42 +07:00` REVIEW D1 hotpath production fix PASS. Current-day account usage after reset is `198,720 / 5,000,000 rowsRead` (~3.97%), so today's D1 is not currently near quota. Previous day `2026-09-07` used `3,555,344` (~71.1%); REVIEW was the largest contributor at `1,938,602`, MAIN `1,586,007`.
- Root cause: REVIEW read queries wrapped normalized `platform` in `LOWER(COALESCE(...))`, forcing full scans. Production EXPLAIN changed from `SCAN marketplace_product_reviews` to indexed `SEARCH` immediately when using direct `platform = ?`. Existing production values are normalized lowercase.
- Minimal REVIEW-only patch deployed as Worker `dd17a7c6-7e8e-44c8-8b26-c1ce0a5d1631`; startup `24ms`, bindings/crons preserved. Local regression `FAILED=0`, ECC before/after PASS, bundle diff contained only intended REVIEW predicate hunks.
- Post-deploy smokes `health/shops/K241/public-catalog = 200/200/200/200`. Production proof on 20 real Shopee item IDs: new review aggregate `1,602 rowsRead / 0 writes`, versus historical `~20k-25k rowsRead/query` full-scan shape.
- ADS safety remains `auto_enabled=1`, `emergency_stop=0`, `dry_run_mode=1`; no live ADS write enabled.
- D1 file storage is not account-near-full (~904MB total across six DBs). Active MAIN ~260MB, REVIEW ~59.5MB, ADS ~131.8MB, LOG ~23.9MB. Old rollback `huyvan-analytics-db` ~389MB remains on hold and must not be deleted without operator confirmation.
- Separate blocker remains open: daily scheduled retention event can hit `exceededResources`; dedicated retention Worker exists but cannot add another cron while Free account already uses 5 cron triggers. Do not conflate this with the REVIEW quota hotpath.

- Final verification checkpoint `2026-09-06 14:42 +07:00`: no migration, deploy, retention cleanup, ADS live-write, or business-data compaction was re-run. Production smoke is clean (`health/shops/K241 search = 200/200/200`). Audit evidence: `E:\\ShopHuyVan\\runtime\\main-push-retention-final-checkpoint-20260906-1442.json`.
- Accepted production deployment remains Worker `17fabf81-57bb-42f9-909c-cc0bd697a4f5` at `100%` traffic under managed profile `DuAn_shophuyvan-analytics`; OAuth fallback not used. ADS production safety remains `auto_enabled=1`, `emergency_stop=0`, `dry_run_mode=1`, `max_data_age_hours=6`.
- Fresh production selector + EXPLAIN reconfirm the current Worker query contract: `idx_marketplace_push_sync_queue_terminal_retention`, `127 rows_read`, `0 writes`, `0.6113ms`, plan `SEARCH ... terminal_retention (<expr><?)`. This is ~96.6% below the exact `3,728` pre-index selector and ~97.3% below the historical InfraGuard `4,707 avg` hotspot.
- `d1 insights 1d` still lists the old unhinted selector at `61,199 rowsRead / 13 calls = 4,707 avg`; those calls are historical mixed-window traffic from before the `09:34` Worker deploy. No destructive retention run was forced merely to create a new sample. Lane is therefore **query-level production PASS**, with only passive observation of the next naturally scheduled retention run remaining before closing the rolling-window evidence item.
- Graphify remains `12,450 nodes / 32,423 edges / 597 communities`; no new source edit in this continuation.
- Continuation checkpoint at `2026-09-06 13:54 +07:00`: re-read state/handoff, checked dirty-tree scope, re-ran Graphify affected review, and reconciled this handoff against the newer lifetime state. The MAIN push-queue lane had already completed production Actions 62-66 before this continuation; do not re-apply the additive index or redeploy from the older prompt checkpoint.
- Re-read production evidence from `E:\ShopHuyVan\runtime`: baseline selector `3,728 rows_read`; migration-only auto-plan still `3,728`; forced/current selector shape with `INDEXED BY idx_marketplace_push_sync_queue_terminal_retention` returned the same bounded IDs at `127 rows_read`, `0 writes`, `0.3479ms` (~96.6% lower), and EXPLAIN uses `terminal_retention (<expr><?)`. Index SQL is additive and exact; 14-day retention, terminal statuses, batch 100 and archive-before-delete are unchanged.
- Historical `13:54` blocker note: the first current-time refresh attempts were blocked by stale connector/process surfaces. This was later superseded by the accepted managed-profile production evidence recorded in the `14:42` checkpoint above; no OAuth fallback was used.
- Historical `13:54` status was `deployed_verify_infraguard`; superseded at `14:42` by `query_level_pass_passive_observe` after fresh Worker/traffic, ADS safety, production selector/EXPLAIN, D1 insights, Graphify and smoke evidence.
- Post-reset verification resumed at `2026-09-06 07:56 +07:00` under explicit operator instruction to record progress after every meaningful action. Root/project AGENTS and the progress/Core/ADS guards were re-read. Scope is minimal MAIN smokes + ADS read-path/index verification + InfraGuard; no GitHub/OAuth, marketplace live-write, destructive D1 change, or billing action.
- Action 1 READBACK PASS: managed profile `DuAn_shophuyvan-analytics`, auth mode `managed-profile`, account `efe50fab1dd644088d681fb14a4838ae`; deployment listing confirms `d30aa489-40c2-4636-89b4-be8b5cd37bdf` is latest at 100% traffic.
- Action 2 attempt 1 stopped before production due a local PowerShell parser error (`empty pipe element`); no HTTP request/D1 read occurred. Retry used a different collection pattern.
- Action 2 READBACK after reset: health/shops/search/public-catalog all HTTP 200, so the D1 daily-quota 500 blocker has cleared. `/api/core/products/by-sku/K241` returned 404 because K241 is a search/root key; exact stored SKU `HV999K241300S` returned HTTP 200 from Product Master Core. MAIN post-reset read smoke is PASS.
- Action 3 READBACK ADS: cron summary at `2026-09-06 07:24:16 +07:00` processed 1 shop and evaluated 104 campaigns. Several generated `pause` actions immediately before the summary are `sàn_chưa_xác_nhận`, therefore ADS Phase 3 remains not-PASS and automation safety/settings must be checked before the next cron. Remote EXPLAIN confirms the bounded aggregation uses `idx_ads_campaign_snapshots_retention (snapshot_date>?)`.
- Action 4 READBACK settings: `ads_automation_settings/default` had `auto_enabled=1`, `emergency_stop=0`, `dry_run_mode=0`; this explains the live-write branch.
- Action 5 safety mutation PASS at `2026-09-06 08:00 +07:00`: after managed-profile re-gate, only `dry_run_mode` was changed `0 -> 1`; D1 `changes=1`, `rows_written=1`. Immediate readback confirms `auto_enabled=1`, `emergency_stop=0`, `dry_run_mode=1`, updated `2026-09-06 07:59:59`. This keeps cron evaluation available for performance observation while preventing further marketplace ADS writes during this verification scope.
- Action 6 InfraGuard refresh PASS (`2026-09-06T01:01:14.522Z`), snapshot `E:\ShopHuyVan\runtime\infraguard-main-ads-postreset-20260906-080217.json`. MAIN today `108,306 rowsRead / 2,641 reads`; status-sync hot query now `4,979 avg rowsRead` vs prior `14,739`. ADS today only `486 rowsRead / 129 reads`; the old full-table campaign aggregate is absent from current top queries. Reviews are still a separate high-read source (`83,941 rowsRead`) but outside this MAIN/ADS action.
- Action 7 local snapshot inspection: ADS InfraGuard retains 12 top queries; the real bounded campaign aggregation no longer appears among them, so it is materially lighter but lacks an exact rows-read figure.
- Action 8 exact bounded-query readback PASS: the 7-day ADS aggregation used the retention index and completed at `8.0807ms`, `rows_read=372`, `rows_written=0`, about 99.6% lower than the old `98,953 avg rowsRead` baseline. The returned campaign data is only fresh through about `2026-09-03` while automation ran `2026-09-06`; stale-data safety must be fixed before live-write is re-enabled.
- Action 9 source inspection: campaign SQL already returns `last_synced_at`, but Evaluation Engine drops it and has no freshness gate; low-stock/ROAS/ACOS branches can propose actions before the later `metric_days < 3` guard. Executor is safe while `dry_run_mode=1`, but with dry-run off it can call real Shopee edit APIs before readback mismatch becomes `sàn_chưa_xác_nhận`. Missing stale-data fail-closed logic is the safety root cause; the D1 optimization itself is behaving correctly.
- Action 10 technical-review lane: required Claude gateway `127.0.0.1:7096` is unreachable (`Unable to connect to the remote server`), recorded as `claude_runtime_blocked`. Do not substitute Gemini for this code review. Continue with targeted local regression while production ADS remains `dry_run_mode=1`.
- Action 11 regression discovery: `scripts/test-ads-automation-engine.mjs` is the canonical engine test and currently lacks any `last_synced_at`/stale-data case. Minimal patch plan: configurable `max_data_age_hours` default 6h, propagate campaign freshness, fail closed on missing/stale data before stock/ROAS/ACOS actions, and enforce `<3 metric days` before action branches.
- Action 12 ECC `before-edit` gate confirmed PASS via explicit process exit code `0` (`preflight`, profile `standard`, repo `E:\ShopHuyVan\analytics`).
- Action 13 stale-data safety patch applied, verification pending: only Evaluation Engine + its canonical test changed. Engine now treats missing/stale ADS freshness as `no_action`, uses configurable `max_data_age_hours` default 6h, exposes `last_synced_at`/`data_age_hours`, and checks `<3 metric days` before stock/ROAS/ACOS actions. Executor/API live-write code is untouched.
- Action 14 test attempt 1 was a harness failure only: CorePilot PowerShell could not resolve `node` from PATH, so none of the five Node cases actually started. Retry with an absolute `node.exe` path; do not classify this as code regression.
- Action 15 Node-path probe via CorePilot restricted PowerShell was policy-blocked before execution (multi-statement/pipeline); no test/filesystem action occurred. Use AKI fallback only for the test runner step.
- Action 16 AKI test-runner fallback returned HTTP 502 before script execution; no Node test started and no project file changed. Locate `node.exe` via CorePilot filesystem and resume testing on the primary runner.
- Action 17 CorePilot filesystem found a usable absolute Node runtime at `C:\Users\Admin\AppData\Local\AKI-SUPPORT\app\0.8.16-native\runtime\node.exe`; it was used for deterministic testing without PATH dependency.
- Action 18 targeted verification PASS (`FAILED=0`): Evaluation Engine syntax, automation engine regression, ADS Phase 3 hotpath, MAIN Phase 2 guard, and ADS UI contract all exit 0. New tests prove stale/missing ADS data fail closed and `<3 metric days` prevents low-stock action while fresh low-stock behavior remains unchanged.
- Action 19 ECC `after-edit` gate PASS with explicit exit code `0` (`postedit`, profile `standard`).
- Action 20 canonical ADS guard updated: `max_data_age_hours` default 6h, missing/stale freshness fail-closed, `<3 metric days` ordered before action branches, and live-write/checklist rules now match the patched engine.
- Action 21 managed-profile dry-run PASS: safety bundle `E:\ShopHuyVan\runtime\ads-stale-safety-dryrun-20260906-081339\index.js`, SHA-256 `893D74343E58BC59C22572C9C8BFA25F0E3BFF148529C98EE1D99EC80F4EAB99`. Diff vs deployed Phase 3 baseline `66FF2B3CF7E08104D7C62C014547EC62D6FF2067BEDBAAAECF5BD31028A7ED3F` contains only the intended Evaluation Engine freshness/metric-days hunks; no unrelated Worker changes entered the bundle.
- Action 22 pre-deploy local guards PASS: all changed first-party/skill files are <100KB; targeted local `git diff --check` exit 0 with only LF→CRLF warnings.
- Action 23 immediate pre-deploy production safety gate PASS: managed profile/account exact; ADS setting remains `auto_enabled=1`, `emergency_stop=0`, `dry_run_mode=1` (updated `2026-09-06 07:59:59`). Safe to deploy without enabling marketplace writes.
- Action 24 production deploy PASS: fail-closed ADS safety bundle is Worker `1f37820f-9f72-4ace-99d4-5634d74a46fe`, latest at 100% traffic; startup 27ms, bindings/crons unchanged, `/api/core/health` HTTP 200 at `2026-09-06 08:16:31 +07:00`. Immediate rollback is `d30aa489-40c2-4636-89b4-be8b5cd37bdf`; keep `dry_run_mode=1` for runtime verification.
- Action 25 runtime verification route discovery: `POST /api/ads/automation/run-now` exists, but it calls `saveAdsAutomationSettings()` before evaluation. Route not invoked until save semantics prove it preserves `dry_run_mode=1` and other safety fields.
- Action 26 save inspection confirms partial/empty `run-now` can reset persisted automation settings because `saveAdsAutomationSettings()` merges request onto defaults and upserts every column. Endpoint remains untouched. Fix must merge current saved settings first, then explicit request overrides, preserving `dry_run_mode=1` unless explicitly changed.
- Action 27 caller inspection: frontend normally sends full `settings: state.settings` to run-now, but backend remains unsafe for partial callers; fix stays required. No production run-now call was made.
- Action 28 settings-contract inspection: canonical defaults expose `dry_run_mode=1` but not `max_data_age_hours`. Route fix will add `max_data_age_hours: '6'` and merge saved settings before explicit run-now overrides so settings readback and engine safety stay aligned.
- Action 29 ECC `before-edit` gate for run-now safety fix PASS with explicit exit code `0` (`preflight`, profile `standard`).
- Action 30 run-now settings safety patch applied: backend defaults now expose `max_data_age_hours='6'`; run-now loads persisted settings and merges current → explicit overrides while preserving shop when omitted. ADS UI/route contract test now locks these markers. Executor/marketplace adapters untouched.
- Action 31 targeted verification PASS (`FAILED=0`): route + Evaluation Engine syntax, automation-engine regression, ADS UI/route contract, ADS Phase 3 hotpath and MAIN Phase 2 guard all pass. Route merge and stale-data fail-closed behavior are covered before deploy.
- Action 32 ECC `after-edit` attempt 1 was blocked before the hook started by the execution safety layer; no script/project/production mutation occurred. Retry used the same hook directly without `Start-Process` wrapping.
- Action 33 ECC `after-edit` direct retry PASS: phase `postedit`, profile `standard`, explicit exit code `0`.
- Action 34 managed-profile dry-run bundle build PASS: `E:\ShopHuyVan\runtime\ads-run-now-safety-dryrun-20260906-083957\index.js`, SHA-256 `ECE784F2678DF4FB566683FCB2CF77FDBD891BCAC7D15F1ADB01BFC6E2C9CD6F`, size `4,639,050` bytes vs active freshness baseline `893D74343E58BC59C22572C9C8BFA25F0E3BFF148529C98EE1D99EC80F4EAB99`, size `4,638,725`. Bundle generation passed with managed profile; diff step did not run only because `git` was absent from this PowerShell PATH. No deploy occurred.
- Action 35 absolute Git found at `C:\Program Files\Git\cmd\git.exe`, but diff attempt 1 still did not execute because PowerShell rejected direct executable invocation in the middle of a pipeline (`CantActivateDocumentInPipeline`). No mutation occurred.
- Action 36 absolute-Git retry without a direct pipeline also returned no Git stdout/stderr/exit code through the PowerShell wrapper, so it is not accepted as evidence. Next use CorePilot local Git operator for read-only `git diff` only; no GitHub network/auth/OAuth.
- Action 37 bundle diff verification PASS: local `git diff --no-index` shows exactly two intended Worker hunks only — expose `max_data_age_hours='6'` and merge run-now from current settings before explicit overrides while preserving shop. Wrapper surfaces the normal no-index diff exit as `is_error`; diff content itself is clean. No GitHub network/auth/OAuth.
- Action 38 targeted source `git diff --check` PASS; only LF->CRLF working-copy warnings, no whitespace errors. Local/read-only Git only, no GitHub network/auth.
- Action 39 immediate pre-deploy production gate PASS: managed profile/account exact; active Worker still `1f37820f-9f72-4ace-99d4-5634d74a46fe`, ADS settings still `auto_enabled=1`, `emergency_stop=0`, `dry_run_mode=1`, query read 1/write 0. Safe to deploy without enabling marketplace writes.
- Action 40 production deploy PASS: run-now settings-preservation bundle is Worker `5dca223e-39af-48da-aaf5-8e20114d6e97`, latest at 100% traffic; upload `4530.32 KiB` / gzip `866.72 KiB`, startup 21ms, bindings/crons unchanged, health HTTP 200 at `2026-09-06 08:44:50 +07:00`. Immediate rollback is `1f37820f-9f72-4ace-99d4-5634d74a46fe`.
- Action 41 production empty-body run-now PASS for safety semantics: HTTP 200 at `08:45:27 +07`, 160 campaigns, 0 executed, 160 skipped, 0 errors, `live_write_sent=false`. Settings remain `auto_enabled=1`, `emergency_stop=0`, `dry_run_mode=1`, and now persist `max_data_age_hours='6'`. Latest summary action `18935` is `dry_run`. Ten pause proposals were logged as dry-run only; inspect their freshness by action_id next. Avoid repeating the broad recent-log query that read 18,948 rows.
- Action 42 first freshness-detail SQL was rejected before D1 execution because one tool argument exceeded 512 characters; no rows read/written. Retry used shorter action-id-bounded queries.
- Action 43 freshness readback PASS: dry-run pause actions `18925..18934` all use fresh snapshots around `08:20`, `data_age_hours=0.42`, `metric_days=7`; reason is low stock, no blocked marker. Both action-id-bounded reads consumed only 11 rows each, wrote 0. Freshness safety is not falsely blocking fresh candidates, and marketplace writes remain disabled by dry-run.
- Action 44 InfraGuard refresh completed; full snapshot saved `E:\ShopHuyVan\runtime\infraguard-main-ads-final-20260906-084811.json`, updated `2026-09-06T01:48:10.051Z`. First summary parser used the wrong JSON path and rendered empty sections; snapshot is intact. The saved file was parsed locally instead of refreshing again.
- Action 45 final InfraGuard readback PASS: MAIN today `418,072 rowsRead / 4,149 reads`; status-sync remains `4,979 avg rowsRead` vs prior `14,739`. ADS today `457,066 rowsRead / 3,753 reads`; bounded Evaluation Engine query is `372 rowsRead` vs prior `98,953 avg`; production run-now had 0 executed/live writes under dry-run. **MAIN Phase 2 = PASS; ADS Phase 3 = PASS** for scoped hotpath/safety goals. New next bottleneck is outside Phase 3: ADS retention/archive scan consumed `2,832,660 rowsRead / 60 calls = 47,211 avg`; optimize it next without changing retention/destructive policy. Snapshot `E:\ShopHuyVan\runtime\infraguard-main-ads-final-20260906-084811.json`.
- Action 46 ADS retention hotpath inspection: source is `src/core/operations/d1-retention-ads-core.js::compactHistoricalAdsRawData()`. Keep 30-day retention, batch 100 and verified archive-before-compact unchanged. Hypothesis: the general `(snapshot_date,id)` index still walks many already-compacted `raw_data='{}'` rows because payload eligibility is a residual `COALESCE(raw_data,'') NOT IN ('','{}')` filter. Candidate fix is a partial date/id index for rows with real raw payload plus equivalent direct predicates; verify callers/tests/remote plan before any production mutation. Automation guard/rules re-read; no dedicated retention skill exists.
- Action 47 caller/test/remote-plan verification: campaign compaction is only called through `runD1RetentionMaintenance()` and canonical retention tests already lock 30-day semantics, archive-before-mutation, dry-run no-write, batching and idempotency. Production campaign indexes are all non-partial; EXPLAIN uses `idx_ads_campaign_snapshots_retention (snapshot_date<?)` with raw payload still residual. Hourly has the same plan shape but is not currently a top offender, so campaign lane is the evidence-driven first target. PRAGMA/EXPLAIN probes cost 0 rows read/write.
- Action 48 local SQLite proof PASS: synthetic compacted-heavy data reproduced the general-index plan; a partial `(snapshot_date,id)` index `WHERE raw_data <> '' AND raw_data <> '{}'` plus equivalent direct predicates moved the plan to the partial index, with identical selected ids including NULL exclusion. Proceed campaign-only; keep 30-day retention, batch size, archive ordering and hourly lane unchanged.
- Action 49 targeted dirty-tree inspection PASS: the only already-modified files in the exact patch surface are `d1-retention-ads-core.js` and `dashboard-metrics.js`, containing the known prior Phase 3 direct-date/order/general-index changes. No unrelated user work is in the lines being touched; preserve them, no reset/stash/cleanup.
- Action 50 ECC `before-edit` retention gate PASS: phase `preflight`, profile `standard`, explicit exit code `0`.
- Action 51 campaign retention hotpath patch applied, verification pending: campaign compaction now uses direct raw-payload predicates; partial index `idx_ads_campaign_snapshots_raw_retention(snapshot_date,id) WHERE raw_data <> '' AND raw_data <> '{}'` is ensured for future schema and added as ADS_DB migration `scripts/d1-maintenance/sql/20260906_ads_retention_raw_payload_index.sql`; retention test locks these markers. No retention/batch/archive/hourly/delete/live-write semantics changed.
- Action 52 verification attempt 1: retention source/dashboard/test syntax, full retention core, ADS Phase 3 guard and MAIN Phase 2 guard pass. Only isolated `test-d1-retention-ads-core.mjs` failed because its stale mock lacked production's pre-existing `DB.batch()` API; mock batch + `meta.changes` semantics were added.
- Action 53 verification attempt 2: all other checks remain PASS; isolated ADS retention test then reached verified R2 archive and exposed another stale mock gap: `STORAGE.put()` exists but required `STORAGE.get()` readback is missing. Product code did not fail. Mock get() was added.
- Action 54 targeted verification PASS (`FAILED=0`): retention source/dashboard/test syntax, isolated ADS retention suite, full retention core, ADS Phase 3 hotpath and MAIN Phase 2 guard all pass. Test harness fixes only align mocks with existing production `DB.batch()` and verified R2 readback contracts.
- Action 55 pre-production local gates PASS: ECC `after-edit` exit 0; all changed retention files <100KB; targeted `git diff --check` clean except LF->CRLF warnings. No production mutation yet.
- Action 56 managed-profile Worker dry-run PASS: bundle `E:\ShopHuyVan\runtime\ads-retention-hotpath-dryrun-20260906-085910\index.js`, SHA-256 `4931CF683A52134BACBFB3D6E0D94BC1CC0A38799AD58236A910629E82ADB1E0`; diff vs current run-now bundle has exactly two intended hunks: partial raw-retention index ensure + direct raw-payload predicates. No unrelated Worker delta; no production mutation yet.
- Action 57 immediate pre-migration production gate PASS: managed profile/account exact; partial raw-retention index absent as expected; ADS remains `auto_enabled=1`, `emergency_stop=0`, `dry_run_mode=1`. Gate wrote 0 rows. Next mutation is additive index creation only, no compaction/delete.
- Action 58 production ADS_DB partial-index migration PASS: 1 query, `187.60ms`, `57,414 rows read / 4,958 rows written`; no business compaction/delete. Index readback exact; EXPLAIN now uses `idx_ads_campaign_snapshots_raw_retention (snapshot_date<?)`. One actual 30-day selector read only `1` row in `0.2554ms`, wrote 0, versus prior hotpath `47,211 avg rowsRead/query`. Keep additive index on rollback.
- Action 59 production Worker deploy PASS: retention-hotpath bundle is Worker `aff9717c-a45b-4ab8-9815-431bc94ef0c7`, latest at 100% traffic; upload `4530.54 KiB` / gzip `866.76 KiB`, startup 22ms, bindings/crons unchanged, health HTTP 200 at `2026-09-06 09:02:42 +07:00`. ADS remains `dry_run_mode=1`. Immediate Worker rollback is `5dca223e-39af-48da-aaf5-8e20114d6e97`; keep additive index if rollback is needed. Next only ADS-retention dry-run if a safe route exists; no live compaction.
- Action 60 safety decision: do not create a new maintenance credential solely to invoke retention dry-run. ADS retention is already query-level verified; move to measured MAIN push-queue retention hotspot `61,199 rowsRead / 13 calls = 4,707 avg`.
- Action 61 MAIN push-queue local optimization PASS: preserve 14-day retention, batch 100, terminal statuses and archive-before-delete; add only `idx_marketplace_push_sync_queue_terminal_retention` as a partial expression index in schema owner + additive migration. Focused guard, canonical retention suite, MAIN Phase 2 guard, syntax, ECC before/after-edit, `git diff --check`, and Graphify affected review PASS. Unrelated dirty work untouched.
- Action 62 production baseline PASS through exact managed profile/account only, no OAuth: pre-index EXPLAIN uses `idx_marketplace_push_sync_queue_due(status=?)` plus temp B-tree; one actual bounded selector reads `3,728` rows and writes 0, reproducing InfraGuard magnitude.
- Action 63 production additive migration PASS at `09:28 +07`: one CREATE INDEX, `16,351 rows read / 3,661 rows written`, `276.4513ms`, DB `255.78MB`; no business row mutation/deletion or retention run. Keep this additive index on any Worker rollback.
- Action 64 migration-only verification correctly failed the performance gate: remote index SQL is exact, but auto-planner still chose `idx_marketplace_push_sync_queue_due(status=?)` + temp B-tree and selector stayed at `3,728 rows_read`. Forced production read-only `INDEXED BY idx_marketplace_push_sync_queue_terminal_retention` returned the same bounded rows at `127 rows_read`, `0 writes`, `0.3479ms` (~96.6% lower), so the selector itself needed a safe index hint.
- Action 65 selector fix PASS locally: add only `INDEXED BY` to the existing retention SELECT; 14-day retention, terminal statuses, batch 100, id order and archive-before-delete unchanged. Focused/canonical/Phase2 tests + ECC + Graphify PASS. Dry-run bundle diff against the exact active `aff9717c...` baseline has only the schema ensure and selector hint hunks.
- Action 66 production deploy PASS at `09:34 +07`: new Worker `17fabf81-57bb-42f9-909c-cc0bd697a4f5`, upload `4530.98 KiB` / gzip `866.90 KiB`, startup 29ms, bindings/crons unchanged. Immediate health/shops/K241 search smokes all HTTP 200. Rollback only if a clear code regression appears: Worker `aff9717c-a45b-4ab8-9815-431bc94ef0c7`; keep the additive index. Next: refresh InfraGuard/current metrics without forcing destructive retention.
- Operator explicitly directed ADS Phase 3 to proceed tonight so MAIN + ADS can be checked together after the next D1 reset. This overrides the earlier sequencing hold, but does not authorize marketplace live-write, destructive cleanup, or billing changes.
- ADS Phase 3 first evidence: InfraGuard's dominant ADS query aggregates all `marketplace_ads_campaign_snapshots` history and consumed `1,781,154 rowsRead / 18 calls / 98,953 avg rowsRead` in the rolling 24h window. The source is `src/cron/ads-automation.js::loadCampaignRows()`, while the ADS Evaluation Engine contract is only the 7 most recent days.
- Canonical ADS guard exists at `skills/shophuyvan-ads-core-guard/SKILL.md`; CorePilot registry does not currently expose that skill id, so the repo canonical skill is being followed directly rather than duplicated.
- Remote EXPLAIN confirmed the fix path without data scanning: unbounded aggregation scans the snapshot table; `INDEXED BY idx_ads_campaign_snapshots_retention` plus `snapshot_date >= ?` performs a date-range `SEARCH (snapshot_date>?)`. The index already exists in production, so Phase 3 needs no new D1 migration tonight.
- Phase 3 patch is limited to ADS Worker code: 7-day campaign window + existing retention index + duplicate schema-ensure removal; fresh environments also ensure the retention index. ADS skill/test cadence was updated to the current hourly minute-23 automation contract with snapshot staggering at :20/:50.
- Targeted PASS: Worker syntax x2, `test-ads-d1-hotpath-phase3.mjs`, `test-d1-hotpath-phase2.mjs`, `test-ads-operations-ui.mjs`. Two broad guards remain pre-existing/out-of-scope failures (OMS Finance UI text assertion; external Codex UI skill marker).
- Managed-profile dry-run SHA-256 `66FF2B3CF7E08104D7C62C014547EC62D6FF2067BEDBAAAECF5BD31028A7ED3F`. Bundle diff vs Phase 2 baseline is only the four intended ADS hunks; no unrelated dirty Worker changes entered the bundle.
- ADS Phase 3 deploy PASS with managed profile `DuAn_shophuyvan-analytics`: active Worker `d30aa489-40c2-4636-89b4-be8b5cd37bdf`, startup `22 ms`, schedules/bindings unchanged. Phase 3 rollback point: `e79aad53-d1f4-4d78-b6da-057441688843`.
- Final evening audit at `2026-09-05 21:29 +07:00` re-confirmed from the managed-profile Cloudflare deployment listing that `d30aa489-40c2-4636-89b4-be8b5cd37bdf` is the latest deployment at 100% traffic. Stale Phase 2-only rollback/next-action wording in this handoff was corrected; no GitHub/OAuth connector was used.
- No ADS D1 migration was needed because `idx_ads_campaign_snapshots_retention` already exists remotely. No marketplace ADS live-write/destructive cleanup/billing action was performed.
- User approved deploying the clean Phase 2 bundle immediately and evaluating production behavior after the D1 daily reset.
- Final pre-deploy dry-run SHA-256 re-verified: `725BF2924411561C503FACABBA37747068FEF80623EAEFA6201FFA4DD13FB46E`.
- Clean production deploy PASS with managed profile only: new active Worker `e79aad53-d1f4-4d78-b6da-057441688843`, upload `4527.97 KiB` / gzip `866.07 KiB`, startup `25 ms`; bindings and three cron triggers unchanged.
- Exact effective Worker code delta from rollback baseline `44cf3c0c-38d1-4155-a1c3-e17a7f2df6f4` is one bundled line: `LOWER(platform) = ?` -> `platform = ?` in scoped variation lookup. Five additive MAIN indexes remain active.
- Immediate post-deploy non-D1 smoke PASS: `GET /api/core/health` = HTTP 200 at `2026-09-05 20:25:22 +07:00`, `ok=true`.
- Tonight's D1-backed requests remain an invalid pass/fail signal because the account is already over the enforced daily row-read limit. Evaluate after the next daily window with smoke + InfraGuard before marking Phase 2 PASS. Phase 3 ADS is still not started.
- GitHub reconnect issue is closed operationally: `AGENTS.md` now requires existing repo credential/token/profile first, `git remote -v` + read-only `git ls-remote origin` before any re-auth request, and forbids automatic browser OAuth/`gh auth login` just because stale GitHub CLI auth is invalid. Current analytics origin remains reachable without reconnecting.
- CorePilot Admin live MCP runtime `cloudflare-local` v1.2.0 exposes explicit `profile`; the current ChatGPT connector surface is stale, so all MAIN Cloudflare operations in this rollout are routed through the live Admin MCP hub with explicit managed profile.
- Credential gate PASS: `profile=DuAn_shophuyvan-analytics`, `authMode=managed-profile`, account `efe50fab1dd644088d681fb14a4838ae`. OAuth was not used.
- InfraGuard baseline before production mutation: MAIN today `rowsRead=3,656,636`, `rowsWritten=31,005`, `readQueries=59,702`, `writeQueries=9,928` at state timestamp `2026-09-05T12:13:56.620Z`. Snapshot: `E:\ShopHuyVan\runtime\infraguard-main-phase2-baseline-20260905-1913.json`.
- Additive migration `apps/worker-api/migrations/20260905_main_hotpath_phase2.sql` PASS on remote MAIN D1: 5 queries, 104.50ms; remote verification confirmed all five intended indexes.
- Worker deploy PASS from `apps/worker-api` using the same managed profile.
- Previous Worker / rollback point: `44cf3c0c-38d1-4155-a1c3-e17a7f2df6f4`.
- New Worker: `4b61719e-22f4-4257-928f-c0480ba34879`.
- Deploy reported 4527.98 KiB upload (866.07 KiB gzip), 23ms startup and successfully deployed the configured D1/R2 bindings and cron triggers.
- Production smoke then found a data-read blocker: static `/api/core/health` = HTTP 200, while `/api/core/shops`, `/api/core/products/by-sku/K241`, `/api/core/products/search`, and `/api/core/products/public-catalog` = HTTP 500.
- Worker was rolled back to `44cf3c0c-38d1-4155-a1c3-e17a7f2df6f4` at 100% traffic. The same data-backed routes still return HTTP 500 after rollback, so the blocker is not attributable solely to the Phase 2 Worker bundle.
- Remote MAIN D1 `SELECT 1` still PASSes with `DuAn_shophuyvan-analytics` managed profile; the five additive indexes remain deployed.
- Root cause is now confirmed from the Worker error body: `D1_ERROR: Your account has exceeded D1's free tier daily row read limit...` on `/api/core/products/by-sku/K241` (request id `worker-1788611864958`).
- InfraGuard account-total snapshot at 19:19 shows `5,203,696 rowsRead` and `86,019 rowsWritten` across the MAIN Cloudflare account. Contributors today: MAIN `3,748,024`, Reviews `761,054`, ADS `692,762`, Logs `1,856` rowsRead.
- Exact active `44cf...` Worker content was downloaded and hashed. Its extracted `index.js` SHA-256 is `7BB926C05D96EE0DDDD044DEF8BFEB30295AD1723109B6E1A738B98E0B174130`.
- Before the final micro-optimization, a fresh managed-profile dry-run bundled to the exact same SHA-256 as `44cf...`, proving the rollback Worker already contains all five Phase 2 code refactors.
- One additional safe optimization is prepared: in `cost-resolution.js`, scoped variation lookup now uses `platform = ?` instead of `LOWER(platform) = ?`. Remote data probe confirmed only lowercase normalized values (`lazada`, `shopee`, `tiktok`). Remote EXPLAIN showed this lets the index constrain `map_status + platform + shop`, rather than only `map_status`.
- The final dry-run Worker differs from exact production `44cf...` by one bundled source line only. New dry-run SHA-256: `725BF2924411561C503FACABBA37747068FEF80623EAEFA6201FFA4DD13FB46E`.

## Files / migration

- `docs/PROJECT-CURRENT-STATE.md` updated after credential verification, migration, and deploy.
- `docs/handoff/LATEST.md` updated at each production checkpoint.
- Historical checkpoint: `docs/handoff/2026-09-05-1916-main-phase2-d1.md`.
- Migration executed: `apps/worker-api/migrations/20260905_main_hotpath_phase2.sql`.
- Source refactors were prepared before this rollout in the five Phase 2 MAIN files recorded in project state.

## Remote index verification

- `idx_orders_v2_status_sync_oms`
- `idx_orders_v2_status_sync_order_date`
- `idx_product_variations_resolution_sku`
- `idx_product_variations_resolution_variation_name`
- `idx_product_variations_resolution_product_name`

## Tests / guards

- Final rerun: `scripts/benchmark-main-phase2.mjs`: exit 0.
- Final rerun: `scripts/test-d1-hotpath-phase2.mjs`: exit 0.
- Final rerun: `scripts/test-main-order-import-hotpath.mjs`: exit 0.
- Final rerun: `scripts/test-cron-order-incremental.mjs`: exit 0.
- Regression guards were updated to match the safe exact-identity allowlist implementation and to forbid `LOWER(platform)` in the scoped variation hotpath.
- Latest benchmark medians: status `13.161ms -> 10.636ms`; customer `2.179ms -> 0.019ms`; variation map `153.085ms -> 13.076ms`; catalog `860.288ms -> 1.005ms`.
- Remote EXPLAIN: status query uses `idx_orders_v2_status_sync_oms`; catalog uses `idx_product_variations_platform_shop_item` plus snapshot unique index; direct variation scope uses the platform/shop index prefix.
- Targeted Phase 2 `git diff --check`: PASS.
- Whole-repo unrelated dirty changes remain untouched.

## Cloudflare identity

- D1: `huyvan-analytics-db-cleanrepack-20260705`
- D1 id: `43063e62-f7f6-441a-80f9-c9d154ce75c2`
- Profile: `DuAn_shophuyvan-analytics`
- Account: `efe50fab1dd644088d681fb14a4838ae`
- Auth mode: `managed-profile`
- OAuth fallback: not used

## InfraGuard / Graphify

- Pre-production baseline captured as above.
- Immediate post-deploy refresh at `2026-09-05T12:19:48.219Z`: MAIN D1 `rowsRead=3,748,024`, `rowsWritten=65,961`, `readQueries=59,969`, `writeQueries=9,963`.
- Delta vs baseline: `+91,388 rowsRead`, `+34,956 rowsWritten`, `+267 readQueries`, `+35 writeQueries`. Migration itself accounted for `34,819 rows written`, so this is not yet a clean runtime delta.
- `huyvan-worker-api` rolling 24h metrics: `2,152 requests`, `53 errors`, errorRate `~2.46%`, `7,780 subrequests`; account collection status `ok`.
- Current 24h top-query aggregate still contains pre-deploy status-sync history (`2,726,823 rowsRead / 185 calls / 14,739 avg rowsRead`), so a second sample is required before Phase 2 PASS.
- Post-deploy snapshot: `E:\ShopHuyVan\runtime\infraguard-main-phase2-postdeploy-20260905-1919.json`.
- Graphify is current: `12,407 nodes / 32,378 edges / 604 communities`. Affected call surface includes `loadSkuResolutionMaps()` callers `importOrdersV2()` and `recalcCost()`; the predicate-only change does not alter an exported signature or public route contract.

## Rollback

- Current active Worker is the Phase 2 + ADS Phase 3 deployment `d30aa489-40c2-4636-89b4-be8b5cd37bdf` at production traffic.
- Immediate Phase 3 rollback point is `e79aad53-d1f4-4d78-b6da-057441688843` (clean Phase 2 Worker).
- Earlier Phase 2 rollback baseline remains `44cf3c0c-38d1-4155-a1c3-e17a7f2df6f4` if the MAIN code delta itself must be reverted.
- The five additive MAIN D1 indexes remain in place; Phase 3 added no D1 migration. Do not DROP/delete production data as part of Worker rollback.

## Blockers / caveats

- Production D1 reads through the Worker are currently blocked by the Workers Free daily row-read limit. Cloudflare enforces `5,000,000 rows read/day` and resets the daily limit at `00:00 UTC`; do not misclassify these HTTP 500s as Phase 2 code regression.
- A direct managed-token D1 REST probe may still return a small result, but the production Worker response explicitly reports the D1 daily row-read limit and is the authoritative runtime blocker evidence.
- `C:\Users\Admin\Downloads\CODEX_AGENT_RULES.md` referenced by analytics AGENTS is absent. Root project rules and explicit current handoff are available.
- Repo contains unrelated pre-existing dirty changes; do not reset/stash/overwrite them.

## Next actions

1. Keep active Worker `d30aa489-40c2-4636-89b4-be8b5cd37bdf` overnight; keep the five additive MAIN indexes and the existing ADS retention index.
2. After the D1 daily window resets, smoke `/api/core/health`, `/api/core/shops`, `/api/core/products/by-sku/K241`, `/api/core/products/search`, and `/api/core/products/public-catalog` against this active Worker.
3. Verify ADS automation/read-path with no marketplace live-write; confirm the 7-day campaign aggregation uses the date-range index and collect a clean post-reset InfraGuard sample.
4. Compare MAIN status-sync/variation-map and ADS campaign-aggregation rows-read/query/error rates against the captured baselines.
5. Mark MAIN Phase 2 and ADS Phase 3 PASS only from clean production evidence. If a code regression is isolated to Phase 3, roll back first to `e79aad53-d1f4-4d78-b6da-057441688843`; use `44cf3c0c-38d1-4155-a1c3-e17a7f2df6f4` only if the MAIN Phase 2 Worker delta itself must be reverted. Do not remove additive indexes unless separately proven harmful.

## 2026-09-11 - Retire local Zalo helper / ZCA sidecar

- Theo yeu cau nguoi dung, da stop va xoa local Zalo helper subsystem cua ShopHuyVan.
- Da xoa E:\tool zalo, E:\ShopHuyVan\runtime\automation\zalo-local-helper, E:\ShopHuyVan\runtime\zalo-tool.
- Da xoa 2 autostart shortcut: ShopHuyVan Zalo Helper.lnk va ShopHuyVan Zalo ZCA Watchdog.lnk.
- Da stop watchdog/helper process; port 8794 khong con LISTEN sau readback.
- Khong xoa/uninstall Zalo desktop app cua Windows; Zalo.lnk cua app thong thuong duoc giu nguyen.
- Source-level Zalo adapter/UI compatibility trong nalytics chua bi xoa trong cleanup nay de tranh vo tinh pha contract production. Khong duoc tu dong phuc hoi local helper neu khong co yeu cau moi ro rang.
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
