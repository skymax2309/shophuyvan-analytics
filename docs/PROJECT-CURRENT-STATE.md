# PROJECT CURRENT STATE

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

Cap nhat: `2026-10-22` — CP-A05 local, Cloudflare production vẫn chưa phát hành

File nay chi giu trang thai dang song. Lich su chi tiet nam trong
`docs/changelog.md` va `docs/handoff/`.

---

## 2026-10-22 — CP-A05 Dashboard fee scope D1 SQL optimization (local only)

- Query Insights 2026-10-21 sampled fee bucket `COUNT(DISTINCT ... fee_scope_orders)`: approximately 2,094,784 sampled rowsRead/64 grouped calls, NOT billed total. Owner is `apps/worker-api/src/routes/dashboard/index.js` `dashboard()`. Original `order_fee_details` GROUP BY over all historical platforms/orders occurred before applying date/shop filter.
- CP-A05 local patch adds `scoped_fee_orders` CTE using existing normal/date/platform/shop filters, joins only selected order IDs/platform to `order_fee_details` before aggregating and binds same filter params twice. All fee SUM/COUNT/fallback/zero/NULL formulas and Dashboard fields unchanged, no schema/data mutations.
- Frozen golden SQL `scripts/d1-dashboard-fee-bucket-baseline.sql.txt` is Git-trackable (bare `*.sql` ignored). Actual source-vs-golden SQL parity `scripts/test-d1-dashboard-fee-scope-parity.mjs` **7/7 PASS** for no filters, shop/date/platform, 3,000 historical orders, multi-line fee, missing fee, zero fee. SQLite EXPLAIN uses index `idx_fee_order` for scoped fee lookup; does NOT prove Cloudflare provider cost reduction.
- Finance Core CP-A04 test, finance taxonomy, CP-A03 items parity and CP002 regressions PASS. Node syntax and scoped Git diff --check PASS; ECC strict source/standard fixture and Graphify refreshed. Source hash `668398EB9161D1F4F219BDBC6C4D1BCF52CE78258F4823534FB90201C0F4C6AC`.
- Production Cloudflare Worker/D1 not deployed or changed. InfraGuard `omsD1Performance` still DISABLED. Provider staging rowsRead/rowsWritten for this exact SQL, authenticated Dashboard E2E, full OMS refresh and cross-isolate cache remain BLOCKED. Evidence: `E:\ShopHuyVan\output\evidence\d1-option-a-20261022\cp-a05\RESULT.md`.

---

## 2026-10-21 — CP-A04 Finance Core D1 read-scope optimization (local only)

- Cloudflare Query Insights read-only sample on 2026-10-21 found the `item_revenue` full-table Finance Core health aggregation fingerprint at 14,969,636 sampled rowsRead / 308 group calls, not the D1 account billing total. Source owner is `apps/worker-api/src/core/orders/finance-core.js`, called by Finance Core on Dashboard reads.
- Local source updated: `readFinanceSnapshotHealth` scopes normal orders by existing from/to/platform/shop in one CTE, then joins `order_items` and `order_fee_details` only within that scope before aggregation. No formula/status/field/JSON rule/schema/index changes, and no production deployment.
- Actual Finance Core module synthetic D1/SQLite regression `scripts/test-d1-finance-snapshot-scope.mjs` PASS for 4 filter scenarios, 3,000 historical orders, missing analytics record and fee presence/absence. SQLite query plan uses indexed order-date/item/fee lookups. Finance taxonomy, CP-A03 item parity and CP002 regressions PASS.
- Provider production D1 index metadata only: `orders_v2` date/shop indexes, `order_items(order_id)` index, `order_fee_details(order_id)` auto-index confirmed, metadata responses rowsRead=0 rowsWritten=0; **provider staging rowsRead/rowsWritten of modified finance query NOT MEASURED**.
- InfraGuard `omsD1Performance` release still disabled. CP009–11 cache distributed coherency, Dashboard fee-scope scan, filtered shop DISTINCT, remote authenticated E2E and release attestation remain open. Evidence `E:\ShopHuyVan\output\evidence\d1-option-a-20261021\cp-a04\RESULT.md`.

---

## 2026-10-21 — CP-A03 OMS/D1 scoped read optimization (local only)

- `getOrdersUnsafe` now reuses the already-read Order Core `order_id/platform/shop` for each `order_items` row and no longer joins `orders_v2` again solely for platform/shop. No data import, D1 schema, status, cost, product mapping or UI behavior changed.
- Local isolated SQL/source parity test `scripts/test-d1-item-order-context-parity.mjs` PASS for multi-shop shared SKU, image/cost, missing SKU, indexed item read; existing D1 CP002, order-items parity, isolation and full functional regression suites PASS.
- Full 20k-order fixture enrichment benchmark still **NOT performance accepted** (~1.34ms optimized vs 0.53ms baseline) and there is no actual Cloudflare provider `meta.rows_read` evidence for CP-A03. CP009–11 multi-isolate cache still unresolved; keep existing 30s OMS refresh behavior.
- Release through InfraGuard `omsD1Performance` scope remains disabled and without approved artifact/rollback. Never deploy or delete D1 from this local checkpoint.
- Evidence: `E:\ShopHuyVan\output\evidence\d1-option-a-20261021\cp-a03\RESULT.md`. No unrelated Core/source changed or legacy files removed.

---

## 2026-10-16 - Endpoint-first diagnostic contract (CP024)

- Open Platform remains the first authority for marketplace API calls. A missing field does not prove that an endpoint is unavailable.
- If an official endpoint exists but the account/application permission is missing, report api_permission_missing.
- If an official endpoint exists but the selected shop token lacks the required scope, report token_scope_missing; do not substitute another account, profile or token.
- Use endpoint_not_available only when official documentation shows the endpoint does not exist. Record which documentation was checked and why.
- These terms define diagnostics only; this checkpoint does not assert that any real shop has an actual permission or token-scope error.
- Không làm lại phần đã chốt: continue from latest checked checkpoint, keep existing source/worktree and avoid repeating PASS stages.
- TikTok được auto theo lịch nếu an toàn: scheduling is conditional on authorized browser profile, owner, safety gates and successful readback; this is not approval for an unsupervised production action.
- Canonical check: scripts/test-endpoint-first-guard.mjs verifies this state, AGENTS.md and skills/shophuyvan-warehouse-core-guard/SKILL.md.
- Existing order data, Cloudflare settings, Worker bindings and unrelated in-progress Shopee source are not altered by this documentation change.

## 2026-09-08 07:42 +07:00 — REVIEW D1 hotpath production fix deployed; daily quota pressure reduced

- Current D1 daily usage after the 00:00 UTC reset: account total `198,720 rowsRead / 5,000,000` (~3.97%). MAIN `103,919`, REVIEW `93,255`, ADS `1,546`, LOG `0` rowsRead. The warning seen earlier was not current-day near-full usage.
- 2026-09-07 full-day sample was `3,555,344 rowsRead` (~71.1% of free daily limit): REVIEW `1,938,602`, MAIN `1,586,007`, ADS `21,421`, LOG `9,314`. REVIEW was the largest contributor.
- REVIEW root cause confirmed by production D1 EXPLAIN: predicates using `LOWER(COALESCE(platform,'')) = ?` caused `SCAN marketplace_product_reviews`; direct normalized `platform = ?` immediately uses existing indexes such as `idx_marketplace_product_reviews_item_public (platform, platform_item_id, reviewed_at)` and shop indexes. Production platform values are normalized lowercase (`shopee`, `lazada`).
- Minimal source patch only changes REVIEW read predicates/grouping in `public-site-catalog-core.js` and `reviews/core.js`; no write path, retention semantics, ADS, Finance, or marketplace live-write behavior changed. Added regression guard `scripts/test-review-d1-hotpath.mjs`.
- Local verification PASS `FAILED=0`: syntax + REVIEW hotpath/routing/aggregate/public-catalog + MAIN Phase 2 + ADS Phase 3 guards. ECC before/after-edit PASS; targeted `git diff --check` PASS.
- Managed-profile dry-run bundle diff vs prior production baseline contained only the intended REVIEW predicate hunks. Production deploy PASS: Worker `dd17a7c6-7e8e-44c8-8b26-c1ce0a5d1631`, startup `24ms`, bindings and cron schedules preserved.
- Post-deploy production smokes PASS: `/api/core/health`, `/api/core/shops?limit=1`, `/api/core/products/search?q=K241&limit=1`, `/api/core/products/public-catalog?limit=20&compact=1` all HTTP 200.
- Production proof with 20 real Shopee item IDs: new REVIEW aggregate consumed `1,602 rowsRead / 0 writes`, versus prior rolling hotpath averages around `20k-25k rowsRead/query`. Planner uses indexed platform/item lookup instead of full-table scan.
- ADS safety rechecked immediately pre-deploy: `auto_enabled=1`, `emergency_stop=0`, `dry_run_mode=1`, 1 row read / 0 writes. No ADS live-write was enabled.
- Storage is not account-near-full: six D1 files total roughly `904MB`; current MAIN ~`260MB`, REVIEW ~`59.5MB`, ADS ~`131.8MB`, LOG ~`23.9MB`. The old rollback DB `huyvan-analytics-db` is ~`389MB` and remains on rollback hold; do not delete without operator confirmation.
- Separate open lane remains: scheduled daily retention event previously hit Worker `exceededResources` and dedicated retention Worker cannot yet claim an extra cron because the Free account already has 5 cron triggers. This is not the same issue as today's REVIEW rows-read hotpath.

## 2026-09-06 14:42 +07:00 — MAIN push-queue query-level production PASS; passive observation only remains

- Continued from `deployed_verify_infraguard` without re-running migration, retention cleanup, or Worker deploy. Current production smoke at `14:42:47 +07:00` PASS: `/api/core/health` 200, `/api/core/shops?limit=1` 200, `/api/core/products/search?q=K241&limit=1` 200. Evidence: `E:\\ShopHuyVan\\runtime\\push-final-smoke-20260906-1442.json`.
- Fresh managed-profile production readback already confirms Worker `17fabf81-57bb-42f9-909c-cc0bd697a4f5` is the latest deployment at `100%` traffic; no newer Worker is present in the accepted deployment evidence. Required profile remains `DuAn_shophuyvan-analytics` on account `efe50…838ae`; OAuth fallback was not used.
- Fresh ADS safety readback PASS: `auto_enabled=1`, `emergency_stop=0`, `dry_run_mode=1`, `max_data_age_hours=6`; query cost `1 row_read / 0 rows_written`. ADS live-write remains disabled for this scope.
- Fresh MAIN retention selector readback PASS on production: `INDEXED BY idx_marketplace_push_sync_queue_terminal_retention`, same bounded result shape, `127 rows_read / 0 rows_written`, `0.6113ms`. Fresh EXPLAIN is `SEARCH marketplace_push_sync_queue USING INDEX idx_marketplace_push_sync_queue_terminal_retention (<expr><?)`. Versus exact pre-index measured `3,728 rows_read`, reduction is ~`96.6%`; versus prior InfraGuard hotspot `4,707 avg`, ~`97.3%` lower.
- Cloudflare `d1 insights 1d` still contains the historical pre-deploy selector signature at `61,199 total rows_read / 13 calls = 4,707 avg` because those calls occurred before Worker `17fabf81...` was deployed. This rolling mixed-window record is **not** treated as current regression evidence. No retention job was forced just to manufacture post-deploy traffic.
- Graphify checkpoint remains `12,450 nodes / 32,423 edges / 597 communities`; no new source edit was made in this continuation.
- Audit checkpoint: `E:\\ShopHuyVan\\runtime\\main-push-retention-final-checkpoint-20260906-1442.json`.
- Lane state is now `query_level_production_pass_passive_scheduled_observation_pending`. The optimization itself is production-proven and safe. The only remaining evidence item is a naturally scheduled retention execution under Worker `17fabf81...` so the rolling InfraGuard/D1-insights window records the hinted selector organically. Do not invoke destructive retention solely for this observation.

## 2026-09-06 13:54 +07:00 — MAIN push-queue final verification continuation

- Continuation re-read `PROJECT-CURRENT-STATE.md` + `docs/handoff/LATEST.md`, then checked the live dirty tree before any mutation. Worktree still contains many unrelated lane changes; no reset/stash/overwrite was performed. The pre-existing `push-subscriptions-core.js` change `COALESCE(run_after,'') <= ...` -> direct `run_after <= ...` remains present and untouched.
- Graphify current graph is `12,450 nodes / 32,423 edges / 597 communities`; affected review again ties `archiveMarketplacePushSyncQueue()` to `runD1RetentionMaintenance()` and schema ownership `ensureMarketplacePushCoreTables()`. No ADS live-write, Finance Core or Product Core semantic dependency was introduced by the retention selector/index hint.
- Reconciled the operator handoff against newer local lifetime state: this lane had already advanced through production Actions 62-66 before this continuation. Do **not** re-apply the index or redeploy solely from the older handoff checkpoint.
- Production evidence files re-read from `E:\ShopHuyVan\runtime`: pre-index selector `3,728 rows_read`, `0 rows_written`, `240.63ms`; additive index migration `16,351 rows_read / 3,661 rows_written`, `276.4513ms`; migration SQL readback exact; auto-planner after migration still chose `idx_marketplace_push_sync_queue_due(status=?)` and remained `3,728 rows_read`; forced production selector using `idx_marketplace_push_sync_queue_terminal_retention` returned the same bounded IDs at `127 rows_read`, `0 rows_written`, `0.3479ms`, with EXPLAIN `SEARCH ... terminal_retention (<expr><?)`. This is ~96.6% lower rows-read versus the measured pre-index selector.
- Worker deploy evidence at `2026-09-06 09:34 +07:00` remains `17fabf81-57bb-42f9-909c-cc0bd697a4f5`; deploy output preserved MAIN/LOG/ADS/REVIEW bindings and cron schedules. ADS safety was recorded as `dry_run_mode=1` immediately before/after that deploy in the prior checkpoint.
- Final current-time InfraGuard/deployment refresh is **not yet accepted**: CorePilot's profile-less Cloudflare connector surface cannot be used because it could fall back to OAuth; direct PowerShell execution of the managed helper is blocked by the CorePilot full-mode allowlist; CorePilot AGY/Codex read-only runners returned upstream `502`. A fallback profile-scoped Aki Cloudflare call also failed internally (`key is not defined`), and its shell runner could not execute the Node helper reliably. No Cloudflare mutation, OAuth login, retention job, ADS live-write, or token exposure occurred during these retries.
- Therefore this lane remains `deployed_verify_infraguard`, not final PASS, until a fresh managed-profile readback confirms current Worker/traffic, ADS `dry_run_mode=1`, and post-deploy InfraGuard metrics. Existing production index/Worker evidence is valid and must not be repeated destructively just to generate metrics.

## 2026-09-06 07:56 +07:00 — Post-reset production verification resumed

- Operator requested continuation with progress recorded after every meaningful action.
- Resumed from `docs/handoff/LATEST.md`; re-read root/project `AGENTS.md`, `shophuyvan-progress-handoff`, `shophuyvan-core-first-guard`, and `shophuyvan-ads-core-guard` before production verification.
- Verification scope: active Worker identity, five minimal MAIN read smokes, ADS 7-day/index behavior, then InfraGuard comparison. No GitHub/OAuth, marketplace live-write, destructive D1 operation, or billing change is authorized.
- Action 1 READBACK PASS at `2026-09-06 07:56 +07:00`: managed profile `DuAn_shophuyvan-analytics`, auth mode `managed-profile`, exact Cloudflare account `efe50fab1dd644088d681fb14a4838ae`; OAuth not used. Deployment listing confirms latest deployment is Worker `d30aa489-40c2-4636-89b4-be8b5cd37bdf` at 100% traffic.
- Action 2 attempt 1 did not reach production: PowerShell parser stopped on `empty pipe element` before any HTTP request was issued. No D1 read was consumed by this failed attempt; retry used a different result-collection pattern.
- Action 2 READBACK after D1 reset: `/api/core/health` 200, `/api/core/shops?limit=1` 200, `/api/core/products/search?q=K241&limit=1` 200, `/api/core/products/public-catalog?limit=1` 200. The previous D1 quota HTTP 500 blocker is no longer present. `/api/core/products/by-sku/K241` returned 404 because K241 is a search/root key, not the exact stored SKU; follow-up `/api/core/products/by-sku/HV999K241300S` returned HTTP 200 from Product Master Core. MAIN post-reset read smoke is PASS.
- Action 3 READBACK ADS: latest automation cron rows at `2026-09-06 07:24:16 +07:00` show `automation_cron_summary status=ok`, one shop processed, and `automation_run_summary` evaluated `104` campaigns. Multiple generated `pause` actions immediately before the summary have status `sàn_chưa_xác_nhận`, so ADS Phase 3 is NOT PASS and live automation safety must be checked before further cron runs. Remote EXPLAIN for the 7-day aggregation PASS: `SEARCH marketplace_ads_campaign_snapshots USING INDEX idx_ads_campaign_snapshots_retention (snapshot_date>?)`; explain itself read 0 rows.
- Action 4 READBACK settings: `ads_automation_settings/default` had `auto_enabled=1`, `emergency_stop=0`, `dry_run_mode=0`, `max_campaigns_per_run=10`, increase cap 5%, decrease cap 20%, admin-confirm threshold 50%. This explains why the 07:24 cron entered live-write.
- Action 5 safety mutation PASS at `2026-09-06 08:00 +07:00`: managed-profile gate re-verified the exact account, then only `ads_automation_settings/default.dry_run_mode` was changed `0 -> 1`. D1 reported `changes=1`, `rows_written=1`; immediate readback confirms `auto_enabled=1`, `emergency_stop=0`, `dry_run_mode=1`, `updated_at=2026-09-06 07:59:59`. No marketplace API call was made by this action; subsequent cron evaluations remain active for measurement but are fail-closed from ADS live-write.
- Action 6 InfraGuard refresh PASS at state `2026-09-06T01:01:14.522Z`; full snapshot saved `E:\ShopHuyVan\runtime\infraguard-main-ads-postreset-20260906-080217.json`. MAIN today: `108,306 rowsRead / 2,641 readQueries / 2,414 rowsWritten`; current status-sync hot query `24,895 rowsRead / 5 calls = 4,979 avg rowsRead`, materially below the prior rolling baseline `14,739 avg`. ADS today: only `486 rowsRead / 129 readQueries / 25 rowsWritten`; the historical full-table campaign aggregation is absent from the current top-query list. Reviews remain a separate high-read contributor at `83,941 rowsRead` today and are not part of MAIN/ADS Phase 2/3 pass criteria in this action. Worker rolling metrics remain mixed-window (`1,971 requests`, `54 errors`, ~2.74% error rate), so they are not used alone to attribute current version health.
- Action 7 local snapshot inspection: ADS InfraGuard stores 12 top queries; the actual 7-day campaign aggregation is no longer heavy enough to appear in those 12. Only the EXPLAIN and retention-index ensure entries match the campaign snapshot table. This supports improvement but does not provide the aggregation's exact rows-read, so one direct read-only execution of the same bounded SELECT will be used to capture D1 `meta.rows_read`.
- Action 8 exact ADS bounded-query readback PASS: one direct read-only 7-day aggregation over `marketplace_ads_campaign_snapshots` using `idx_ads_campaign_snapshots_retention` completed in `8.0807ms`, `rows_read=372`, `rows_written=0`. Versus the pre-fix dominant query baseline `98,953 avg rowsRead`, this is ~99.6% lower rows-read. Result rows also reveal campaign snapshot freshness only through roughly `2026-09-03`, while today's automation ran on `2026-09-06`; stale-data safety must be addressed before live-write can ever be re-enabled.
- Action 9 source inspection: `loadCampaignRows()` already returns `MAX(updated_at) AS last_synced_at`, but `evaluation-engine.js` does not copy `last_synced_at` into metrics and has no freshness gate. More importantly, low-stock/ROAS/ACOS action branches run before the existing `metric_days < 3` check, so stale campaign data can still propose `pause`/budget actions. `automation-executor.js` correctly skips marketplace calls when `dry_run_mode=1`, but when dry-run is off it can call real Shopee edit APIs before a failed readback becomes `sàn_chưa_xác_nhận`. Root cause for the 07:24 unsafe behavior is therefore missing freshness fail-closed logic, not the new D1 index/query optimization.
- Action 10 technical-review lane: required Claude local gateway probe `GET http://127.0.0.1:7096/api/local-ai-gateway/providers` failed with `Unable to connect to the remote server`. Recorded as `claude_runtime_blocked`; per project rule no Gemini substitution is allowed for code review. Continue from production evidence with targeted regression tests while keeping ADS `dry_run_mode=1`.
- Action 11 regression discovery: canonical automation test exists at `scripts/test-ads-automation-engine.mjs`. It already covers good/bad campaigns, `metric_days < 3`, resume, missing cost, run limits and budget confirmation, but campaign fixtures have no freshness timestamp and there is no stale-data assertion. Planned minimal fix: add configurable `max_data_age_hours` (default 6h, matching an hourly snapshot system with several-cycle tolerance), propagate `last_synced_at` into evaluation metrics, reject missing/stale ADS timestamps before any stock/ROAS/ACOS action, and move the existing `<3 metric days` guard ahead of action branches.
- Action 12 ECC `before-edit` gate confirmed PASS via `Start-Process -Wait -PassThru`: exit code `0`, phase `preflight`, profile `standard`, repo `E:\ShopHuyVan\analytics`; hook reported no changed files in its tracked scope. Code editing may proceed.
- Action 13 stale-data safety patch APPLIED, verification pending: only `apps/worker-api/src/ads/evaluation-engine.js` and `scripts/test-ads-automation-engine.mjs` were changed. Engine now parses ADS timestamps as UTC+7 when stored as `YYYY-MM-DD HH:mm:ss`, has configurable `max_data_age_hours` with 6h default, propagates `last_synced_at`/`data_age_hours`, blocks missing/stale data as `no_action`, and checks `metric_days < 3` before stock/ROAS/ACOS branches. Tests now cover stale timestamp, missing timestamp, low-stock with insufficient days, and fresh low-stock behavior. No executor/API/live-write code changed.
- Action 14 test attempt 1 did not execute Node: CorePilot PowerShell could not resolve `node` from PATH, so `Start-Process` received an empty FilePath for all five cases. The reported `FAILED=5` is a harness/path failure, not five test failures; no test script started. Retry will resolve/use an absolute `node.exe` path rather than repeating this command.
- Action 15 Node-path probe through CorePilot restricted PowerShell was policy-blocked before execution because the command contained multiple statements/pipelines; no filesystem/test action occurred. Per project fallback rule, use AKI only for the test runner step rather than weakening CorePilot policy.
- Action 16 AKI test-runner fallback failed at connector level with HTTP 502 before its PowerShell script executed; no Node test started and no project file changed. Do not retry the same AKI call blindly; locate `node.exe` directly through CorePilot filesystem and return testing to the primary runner.
- Action 17 CorePilot filesystem lookup found usable local Node runtimes, including `C:\Users\Admin\AppData\Local\AKI-SUPPORT\app\0.8.16-native\runtime\node.exe`. Testing used this absolute executable path so PATH/connector state cannot affect the result.
- Action 18 targeted verification PASS, `FAILED=0`: `node --check apps/worker-api/src/ads/evaluation-engine.js`, `scripts/test-ads-automation-engine.mjs`, `scripts/test-ads-d1-hotpath-phase3.mjs`, `scripts/test-d1-hotpath-phase2.mjs`, and `scripts/test-ads-operations-ui.mjs` all exit `0`. The automation-engine test now proves stale/missing campaign data fail closed, insufficient metric days beat low-stock actions, and fresh low-stock behavior still proposes pause as before.
- Action 19 ECC `after-edit` gate PASS: explicit process exit code `0`, phase `postedit`, profile `standard`, repo `E:\ShopHuyVan\analytics`. Safety patch is eligible for documentation sync and managed-profile dry-run.
- Action 20 canonical ADS guard UPDATED: `skills/shophuyvan-ads-core-guard/SKILL.md` now documents `max_data_age_hours` (default 6h), stale/missing `last_synced_at` fail-closed behavior, `<3 metric days` ordering before action branches, and explicit live-write blocking/checklist rules. This prevents future sessions from reverting to the unsafe pre-freshness contract.
- Action 21 managed-profile dry-run gate PASS: exact profile/account re-verified; dry-run bundle `E:\ShopHuyVan\runtime\ads-stale-safety-dryrun-20260906-081339\index.js`, SHA-256 `893D74343E58BC59C22572C9C8BFA25F0E3BFF148529C98EE1D99EC80F4EAB99`, size `4,638,725` bytes. Baseline Phase 3 SHA is `66FF2B3CF7E08104D7C62C014547EC62D6FF2067BEDBAAAECF5BD31028A7ED3F`; `git diff --no-index` shows only the intended Evaluation Engine freshness helper, configurable 6h threshold, freshness metrics/gate, and moved `<3 metric days` check. No unrelated Worker changes entered the bundle.
- Action 22 pre-deploy local guards PASS: file sizes `evaluation-engine.js=13,776`, `test-ads-automation-engine.mjs=6,624`, ADS guard skill `14,491` bytes (all <100KB); targeted local `git diff --check` exit `0`. Only LF→CRLF working-copy warnings were emitted; no whitespace error.
- Action 23 immediate pre-deploy production safety gate PASS: managed profile `DuAn_shophuyvan-analytics`, auth mode `managed-profile`, exact account `efe50fab1dd644088d681fb14a4838ae`; ADS setting readback is `auto_enabled=1`, `emergency_stop=0`, `dry_run_mode=1`, updated `2026-09-06 07:59:59`. Readback consumed 1 row and wrote 0. Safe to deploy the fail-closed engine without enabling marketplace writes.
- Action 24 production deploy PASS: fail-closed ADS safety bundle deployed via managed profile as Worker `1f37820f-9f72-4ace-99d4-5634d74a46fe`, now latest at 100% traffic. Upload `4530.00 KiB` / gzip `866.64 KiB`, startup `27ms`; bindings and cron schedules `17 1 * * *`, `*/5 * * * *`, `23 * * * *` preserved. Immediate `/api/core/health` = HTTP 200 at `2026-09-06 08:16:31 +07:00`. Immediate rollback point is previous Phase 3 Worker `d30aa489-40c2-4636-89b4-be8b5cd37bdf`. Production ADS setting was not changed by deploy and remains intended to stay `dry_run_mode=1` during runtime verification.
- Action 25 runtime verification route discovery: Worker exposes `POST /api/ads/automation/run-now`, but `runAdsAutomationNow()` first calls `saveAdsAutomationSettings()` before evaluation. The route was NOT invoked yet because an empty/minimal request could mutate production settings if save merges incorrectly.
- Action 26 `saveAdsAutomationSettings()` inspection confirms the risk: it builds `next = { ...defaultAdsAutomationSettings(), ...requestSettings }` and upserts every automation column, so `run-now` with a partial/empty body can reset persisted settings instead of preserving them. The endpoint remains NOT invoked. Required fix: load current saved settings first and merge current → explicit request overrides → optional shop, then save; production `dry_run_mode=1` must remain authoritative when the request does not explicitly change it.
- Action 27 caller inspection: frontend `runAdsAutomationCheck()` normally POSTs a full `settings: state.settings` object plus date/platform/shop filters, which reduces the risk in normal UI usage but does not make the backend API safe for partial callers. Backend must still preserve persisted settings by itself; no production endpoint call was made in this action.
- Action 28 settings-contract inspection: `defaultAdsAutomationSettings()` currently defaults `dry_run_mode=1` and other automation limits but does not expose the new `max_data_age_hours`; Evaluation Engine would still fall back to 6h internally, but settings readback/UI would not surface that safety threshold. The route fix will therefore add `max_data_age_hours: '6'` to the canonical defaults and make `run-now` merge saved settings before explicit request overrides.
- Action 29 ECC `before-edit` gate for run-now safety fix PASS: explicit exit code `0`, phase `preflight`, profile `standard`, repo `E:\ShopHuyVan\analytics`.
- Action 30 run-now settings safety patch APPLIED: `apps/worker-api/src/routes/ads/index.js` now adds `max_data_age_hours: '6'` to canonical defaults and `runAdsAutomationNow()` loads persisted settings, merges current settings first, then explicit request settings, and preserves the current shop when no shop override is supplied. `scripts/test-ads-operations-ui.mjs` now locks these backend merge/default markers. No executor or marketplace adapter changed.
- Action 31 targeted verification PASS, `FAILED=0`: syntax checks for `routes/ads/index.js` and `ads/evaluation-engine.js`, plus `test-ads-automation-engine.mjs`, `test-ads-operations-ui.mjs`, `test-ads-d1-hotpath-phase3.mjs`, and `test-d1-hotpath-phase2.mjs` all exit `0`. The route merge contract and freshness fail-closed logic are both covered before deploy.
- Action 32 ECC `after-edit` attempt 1 was blocked by the execution safety layer before the hook process started; no script ran and no project/production state changed. Retry invoked the same mandatory hook directly without `Start-Process`.
- Action 33 ECC `after-edit` direct retry PASS: phase `postedit`, profile `standard`, repo `E:\ShopHuyVan\analytics`, explicit hook exit code `0`; hook reported no changed files in its tracked scope.
- Action 34 managed-profile dry-run bundle build PASS: output `E:\ShopHuyVan\runtime\ads-run-now-safety-dryrun-20260906-083957\index.js`, SHA-256 `ECE784F2678DF4FB566683FCB2CF77FDBD891BCAC7D15F1ADB01BFC6E2C9CD6F`, size `4,639,050` bytes versus active freshness baseline SHA `893D74343E58BC59C22572C9C8BFA25F0E3BFF148529C98EE1D99EC80F4EAB99`, size `4,638,725` bytes. Bundle generation used managed profile/account successfully. The intended bundle diff did NOT execute because this PowerShell session could not resolve `git` from PATH; no deploy occurred.
- Action 35 absolute Git discovery PASS at `C:\Program Files\Git\cmd\git.exe`, but bundle/source diff attempt 1 still did not execute because PowerShell rejected invoking that executable directly in the middle of a pipeline (`CantActivateDocumentInPipeline`). No project or production mutation occurred.
- Action 36 absolute-Git retry without a direct pipeline also produced no Git stdout/stderr/exit code through the PowerShell wrapper, so it is NOT accepted as a diff result. No mutation occurred. Next action uses CorePilot's local Git operator for read-only `git diff` only; no GitHub network/auth/OAuth action is involved.
- Action 37 bundle diff verification PASS: CorePilot local `git diff --no-index` returned the expected diff-status exit semantics (surfaced by the wrapper as `is_error`) but produced a complete two-hunk diff only: (1) add `max_data_age_hours: "6"` in ADS defaults; (2) replace request-only run-now saving with `current settings -> explicit overrides -> preserved shop`. No unrelated Worker hunk is present. LF->CRLF warnings are working-copy warnings only. No GitHub network/login/token/OAuth was used.
- Action 38 targeted source `git diff --check` PASS through CorePilot local Git: no whitespace error; only LF->CRLF working-copy warnings on the touched source/test/skill/state/handoff files. Git operation was local/read-only (`mutating=false`) and used no GitHub network/auth.
- Action 39 immediate pre-deploy production gate PASS: managed profile `DuAn_shophuyvan-analytics`, auth mode `managed-profile`, exact account `efe50fab1dd644088d681fb14a4838ae`; active Worker remains `1f37820f-9f72-4ace-99d4-5634d74a46fe` at 100% traffic. ADS settings readback remains `auto_enabled=1`, `emergency_stop=0`, `dry_run_mode=1`, updated `2026-09-06 07:59:59`; query read 1 row, wrote 0. Safe to deploy the run-now settings-preservation patch without enabling marketplace ADS writes.
- Action 40 production deploy PASS: run-now settings-preservation bundle deployed via the required managed profile as Worker `5dca223e-39af-48da-aaf5-8e20114d6e97`, now latest at 100% traffic. Upload `4530.32 KiB` / gzip `866.72 KiB`, startup `21ms`; D1/R2 bindings and cron schedules `17 1 * * *`, `*/5 * * * *`, `23 * * * *` are unchanged. Immediate `/api/core/health` = HTTP 200 at `2026-09-06 08:44:50 +07:00`. Immediate rollback point is the previous freshness Worker `1f37820f-9f72-4ace-99d4-5634d74a46fe`.
- Action 41 production empty-body run-now verification PASS for safety semantics at `2026-09-06 08:45:27 +07:00`: `POST /api/ads/automation/run-now` with `{}` returned HTTP 200, evaluated `160` campaigns, `actions_executed=0`, `actions_skipped=160`, `errors=0`, `live_write_sent=false`. Settings readback stayed `auto_enabled=1`, `emergency_stop=0`, `dry_run_mode=1`, `shop_key=''`, and persisted `max_data_age_hours='6'` at `08:45:28`; partial request no longer resets safety settings. Latest summary action `18935` is `status=dry_run`, `created_by=automation_cron`, 160 evaluated / 0 executed / 160 skipped / 0 errors. Ten `pause` proposals were logged as `dry_run` only, so no marketplace call occurred; their freshness evidence must be read by action_id next. One broad recent-log diagnostic query read `18,948` rows; do not repeat that time-range scan—use action_id-bounded readback instead.
- Action 42 first action-id freshness detail query was rejected by CorePilot argument validation because the SQL string exceeded the 512-character per-argument limit; the Cloudflare/D1 tool did not execute, so no D1 rows were read/written. Retry split the readback into shorter action-id-bounded queries.
- Action 43 action-id-bounded freshness readback PASS: actions `18925..18934` are all `status=dry_run`, each has `last_synced_at` around `2026-09-06 08:20:00..08:20:09`, `data_age_hours=0.42`, and `metric_days=7`; each reason is `Tồn kho thấp`, with no blocked marker. Both short D1 queries read only 11 rows each and wrote 0. Therefore the 10 pause proposals are based on fresh 7-day data, while production safety still prevents marketplace writes. The stale-data guard is not falsely blocking fresh candidates.
- Action 44 InfraGuard refresh completed and full snapshot was saved at `E:\ShopHuyVan\runtime\infraguard-main-ads-final-20260906-084811.json` with `updatedAt=2026-09-06T01:48:10.051Z`. The first summary parser assumed the wrong JSON object path, so its database/worker summary rendered empty; the snapshot itself is intact. The saved snapshot was parsed locally without another refresh.
- Action 45 final InfraGuard readback PASS on account `efe50fab1dd644088d681fb14a4838ae` (`status=ok`, no account errors). MAIN today: `418,072 rowsRead / 4,149 readQueries / 5,645 rowsWritten`; status-sync hot query remains `24,895 rowsRead / 5 calls = 4,979 avg`, materially below the prior `14,739 avg`, with production Core smokes already HTTP 200 and no quota blocker. ADS today: `457,066 rowsRead / 3,753 readQueries`; the Evaluation Engine 7-day query is `372 rowsRead / 1 call`, versus prior `98,953 avg`, and production run-now verified `0` executed/live writes under dry-run. Therefore **MAIN Phase 2 = PASS** and **ADS Phase 3 = PASS** for their scoped hotpath/safety goals. Worker 24h metrics remain mixed-window (`2,016 requests`, `54 errors`, ~2.68% error rate) and are not used to reverse those scoped PASS results. New highest-priority follow-up discovered outside Phase 3: ADS retention/archive scan `SELECT ... marketplace_ads_campaign_snapshots WHERE snapshot_date <> '' AND snapshot_date < ? ... ORDER BY snapshot_date,id LIMIT ?` consumed `2,832,660 rowsRead / 60 calls = 47,211 avg`; optimize this next without changing retention semantics or destructive policy. Snapshot: `E:\ShopHuyVan\runtime\infraguard-main-ads-final-20260906-084811.json`.
- Action 46 ADS retention hotpath source/guard inspection: bottleneck is `src/core/operations/d1-retention-ads-core.js::compactHistoricalAdsRawData()`. Retention remains exactly `30` days, batch size `100`, archive-before-compact via verified external/R2 storage; no delete/retention reduction is allowed. Current selector filters old rows with `COALESCE(raw_data,'') NOT IN ('','{}')` but orders on `(snapshot_date,id)` using the general retention index. Root-cause hypothesis: repeated batches traverse an increasing number of already-compacted `raw_data='{}'` rows to find the next 100 payload rows. Safe optimization candidate is a partial `(snapshot_date,id)` index containing only non-empty/non-`{}` raw payload rows, paired with logically equivalent direct predicates; prove with callers/tests/remote EXPLAIN before any mutation. Automation guard + reference rules were re-read; no separate retention skill exists.
- Action 47 caller/test/remote-plan verification: `compactHistoricalAdsRawData()` is called only through `runD1RetentionMaintenance()`, with canonical tests `test-d1-retention-ads-core.mjs` and `test-d1-retention-core.mjs` already covering 30-day retention, archive-before-mutation, dry-run no-write, batching and idempotency. Production campaign indexes include `idx_ads_campaign_snapshots_retention` but all are non-partial; current EXPLAIN is `SEARCH ... USING INDEX idx_ads_campaign_snapshots_retention (snapshot_date<?)`, leaving raw-payload eligibility as a residual filter. Hourly has the same general-plan shape via `idx_ads_hourly_snapshots_retention`, but it is not currently an InfraGuard top offender, so campaign lane remains the evidence-driven first target. All PRAGMA/EXPLAIN probes read/write 0 D1 rows.
- Action 48 local SQLite proof PASS: a synthetic table dominated by already-compacted `raw_data='{}'` rows reproduced the production planner shape with the general date/id index. Adding a partial `(snapshot_date,id)` index `WHERE raw_data <> '' AND raw_data <> '{}'` and changing the selector to those direct predicates moved EXPLAIN to the partial index. Result ids matched the current `COALESCE(raw_data,'') NOT IN ('','{}')` selector, including NULL semantics (NULL remains excluded). Proceed with a campaign-only additive index + equivalent query predicate; do not change 30-day retention, batch size, archive ordering or hourly lane yet.
- Action 49 targeted dirty-tree inspection PASS: only `d1-retention-ads-core.js` and `dashboard-metrics.js` are already modified in this patch surface. Their existing diff is the previously known Phase 3 work only: direct `snapshot_date < ?`, deterministic date/id ordering, and the general `idx_ads_campaign_snapshots_retention` ensure. No unrelated user work is present in the exact lines to be touched. Preserve those changes and add the new partial-index optimization on top; no reset/stash/cleanup.
- Action 50 ECC `before-edit` retention gate PASS: phase `preflight`, profile `standard`, repo `E:\ShopHuyVan\analytics`, explicit exit code `0`.
- Action 51 campaign retention hotpath patch APPLIED, verification pending: `compactHistoricalAdsRawData()` now uses semantically equivalent direct `raw_data <> '' AND raw_data <> '{}'` predicates; `ensureRealAdsTables()` adds partial index `idx_ads_campaign_snapshots_raw_retention(snapshot_date,id) WHERE raw_data <> '' AND raw_data <> '{}'`; additive ADS_DB migration created at `scripts/d1-maintenance/sql/20260906_ads_retention_raw_payload_index.sql`; canonical ADS retention test now locks query/index/migration markers. No retention days, batch sizes, archive-before-compact flow, hourly lane, delete behavior, or marketplace ADS write path changed.
- Action 52 targeted verification attempt 1: syntax for retention core/dashboard/test PASS; `test-d1-retention-core.mjs`, ADS Phase 3 hotpath guard and MAIN Phase 2 guard PASS. Only `test-d1-retention-ads-core.mjs` failed because its older isolated mock DB has no `batch()` method while `compactAdsSnapshotRawData()` already uses `adsDb.batch()` in pre-existing production code; the changed query/index lines were not the failure site. The mock was updated with production-like batch + `meta.changes` semantics.
- Action 53 targeted verification attempt 2: the same source/dashboard/main retention/Phase2/Phase3 checks remain PASS; isolated `test-d1-retention-ads-core.mjs` progressed past D1 batch and then failed at pre-existing verified archive behavior because its mock `STORAGE` implements `put()` but not required `get()` readback. Product code did not fail. Test-only `STORAGE.get()` was added to exercise verified archive readback.
- Action 54 targeted verification PASS, `FAILED=0`: retention core/dashboard/test syntax all exit 0; `test-d1-retention-ads-core.mjs` PASS including 30-day retention + external archive case; `test-d1-retention-core.mjs` PASS including archive-before-mutation/idempotency/dry-run; ADS Phase 3 hotpath and MAIN Phase 2 guards also PASS. The two mock fixes only align the isolated test with existing production `DB.batch()` and verified R2 `get()` contracts.
- Action 55 pre-production local gates PASS: ECC `after-edit` phase `postedit` exit `0`; file sizes `d1-retention-ads-core.js=17,436`, `dashboard-metrics.js=26,619`, retention test `10,831`, migration `365` bytes (all <100KB); targeted local `git diff --check` PASS with only LF->CRLF warnings. No production mutation yet.
- Action 56 managed-profile Worker dry-run PASS: bundle `E:\ShopHuyVan\runtime\ads-retention-hotpath-dryrun-20260906-085910\index.js`, SHA-256 `4931CF683A52134BACBFB3D6E0D94BC1CC0A38799AD58236A910629E82ADB1E0`, size `4,639,268` bytes. Diff vs current deployed/run-now bundle `ECE784F2678DF4FB566683FCB2CF77FDBD891BCAC7D15F1ADB01BFC6E2C9CD6F` contains exactly two intended Worker hunks: add partial raw-retention index ensure, and replace campaign `COALESCE(raw_data...)` filter with direct non-empty/non-`{}` predicates. `git diff --no-index` wrapper reports normal diff exit as `is_error`; content is clean. No production mutation yet.
- Action 57 immediate pre-migration production gate PASS: managed profile `DuAn_shophuyvan-analytics`, auth mode `managed-profile`, exact account `efe50fab1dd644088d681fb14a4838ae`; production lookup confirms `idx_ads_campaign_snapshots_raw_retention` does not yet exist; ADS safety remains `auto_enabled=1`, `emergency_stop=0`, `dry_run_mode=1`. Gate queries wrote 0 rows. Safe to apply the additive index migration only; no compaction/delete operation is authorized in this step.
- Action 58 production ADS_DB partial-index migration PASS: `20260906_ads_retention_raw_payload_index.sql` executed exactly 1 query in `187.60ms`, `57,414 rows read / 4,958 rows written`, DB size `131.76MB`; no business-row compaction/delete occurred. Readback confirms exact partial index SQL. Remote EXPLAIN for the new selector is `SEARCH marketplace_ads_campaign_snapshots USING INDEX idx_ads_campaign_snapshots_raw_retention (snapshot_date<?)`. One actual read-only selector with 30-day cutoff completed in `0.2554ms`, `rows_read=1`, `rows_written=0`, returning no currently-eligible historical raw payload rows. This validates the index eliminates the residual scan pattern that previously averaged `47,211 rowsRead/query`. Keep index on rollback because it is additive and harmless to older Worker code.
- Action 59 production Worker deploy PASS: retention-hotpath bundle deployed via required managed profile as Worker `aff9717c-a45b-4ab8-9815-431bc94ef0c7`, latest at 100% traffic. Upload `4530.54 KiB` / gzip `866.76 KiB`, startup `22ms`; bindings and cron schedules unchanged. Immediate `/api/core/health` HTTP 200 at `2026-09-06 09:02:42 +07:00`. ADS settings remain `auto_enabled=1`, `emergency_stop=0`, `dry_run_mode=1` (read 1/write 0). Immediate Worker rollback is `5dca223e-39af-48da-aaf5-8e20114d6e97`; additive partial index should remain if Worker rollback is needed.
- Action 60 retention E2E route safety decision: `/api/maintenance/d1-retention` supports explicit `ads_dry_run=true` and isolates explicit D1 lanes, but the route requires an existing admin session or `D1_RETENTION_RUN_TOKEN`. No existing credential was exposed in the current execution context, and project policy forbids unnecessary reconnect/token creation. Do not create/authenticate a new maintenance credential merely for this check. Retention hotpath is considered deployed and query-level verified by canonical suites + production index readback/EXPLAIN + actual selector (`rows_read=1`); scheduled daily observation remains passive. Move immediately to next measured bottleneck from InfraGuard: MAIN `marketplace_push_sync_queue` retention selector at `61,199 rowsRead / 13 calls = 4,707 avg`.
- Action 61 MAIN push-queue retention discovery/local patch PASS: Graphify traced `archiveMarketplacePushSyncQueue()` -> `runD1RetentionMaintenance()` and schema ownership to `ensureMarketplacePushCoreTables()`. Retention contract remains `14` days, batch `100`, terminal statuses `done/log_only/skipped`, verified archive-before-delete, and dry-run no-write behavior. Added additive partial expression index `idx_marketplace_push_sync_queue_terminal_retention` in schema owner + migration `apps/worker-api/migrations/20260906_main_push_queue_terminal_retention_index.sql`; no DROP/DELETE/UPDATE and no retention semantics changed. Focused hotpath guard, canonical retention suite, MAIN Phase 2 guard, syntax checks, ECC before/after-edit and targeted `git diff --check` all PASS. Pre-existing unrelated worktree edits were preserved.
- Action 62 exact production baseline PASS via managed profile only: CorePilot profile-aware module verified `DuAn_shophuyvan-analytics` against exact account `efe50fab1dd644088d681fb14a4838ae`; OAuth was not used. Before migration, remote EXPLAIN selected `idx_marketplace_push_sync_queue_due(status=?)` plus `USE TEMP B-TREE FOR ORDER BY`. One actual read-only 14-day terminal selector returned a bounded batch and consumed `3,728 rows_read`, `0 rows_written`, which independently reproduces the InfraGuard hotspot magnitude (~`4,707 avg`).
- Action 63 production MAIN additive-index migration PASS at `2026-09-06 09:28 +07:00`: `20260906_main_push_queue_terminal_retention_index.sql` executed exactly one CREATE INDEX through managed profile/account. D1 build cost was `16,351 rows read / 3,661 rows written`, duration `276.4513ms`, database size `255.78MB`. No business row was deleted/updated and no retention job was run. This index is additive and must remain even if a later Worker rollback is required.
- Action 64 post-migration planner verification found the additive index present with exact expected SQL, but SQLite still auto-selected `idx_marketplace_push_sync_queue_due(status=?)` plus `USE TEMP B-TREE FOR ORDER BY`; the actual selector remained `3,728 rows_read`. The migration alone therefore was NOT accepted as the hotpath fix. A production read-only forced-index proof using `INDEXED BY idx_marketplace_push_sync_queue_terminal_retention` returned the identical bounded result set while reducing the selector to `127 rows_read`, `0 rows_written`, duration `0.3479ms` (~96.6% fewer rows than the 3,728-row baseline). Planner became `SEARCH ... terminal_retention (<expr><?)`.
- Action 65 selector correction/local verification PASS: retention query now explicitly uses the production-proven partial expression index; 14-day retention, batch 100, terminal statuses, id ordering and archive-before-delete remain unchanged. Focused hotpath guard now locks `INDEXED BY`; syntax, canonical retention suite, MAIN Phase 2 guard, ECC after-edit and Graphify affected review all PASS. Managed-profile dry-run bundle `E:\ShopHuyVan\runtime\main-push-retention-dryrun-20260906-0932\index.js` differs from the exact prior active bundle by only two intended hunks: schema-owner index ensure + selector index hint.
- Action 66 production Worker deploy PASS at `2026-09-06 09:34 +07:00`: managed profile/account exact, OAuth not used. New Worker `17fabf81-57bb-42f9-909c-cc0bd697a4f5` is deployed with upload `4530.98 KiB` / gzip `866.90 KiB`, startup `29ms`; D1/R2 bindings and schedules `17 1 * * *`, `*/5 * * * *`, `23 * * * *` unchanged. Immediate rollback Worker is `aff9717c-a45b-4ab8-9815-431bc94ef0c7`; keep the additive D1 index on rollback. Immediate production smoke PASS: `/api/core/health` 200, `/api/core/shops?limit=1` 200, `/api/core/products/search?q=K241&limit=1` 200. No rollback trigger observed. Next: refresh InfraGuard/read current query metrics and capture a final production checkpoint; do not run destructive retention merely to generate traffic.

---

## 2026-09-05 20:50 +07:00 — ADS Phase 3 started by explicit operator direction

- Operator explicitly directed Phase 3 ADS to proceed tonight so MAIN + ADS can be verified together after the next D1 reset; this supersedes the earlier sequencing hold that required MAIN production verification before starting ADS analysis.
- Scope is safety-limited to ADS D1/read-path/index optimization and dry-run-safe behavior. No marketplace ADS live-write, budget/bid/pause/resume mutation, destructive D1 cleanup, or billing change is authorized in this phase.
- InfraGuard identifies the dominant ADS read query: aggregation over `marketplace_ads_campaign_snapshots` with `COUNT(DISTINCT snapshot_date)`, `SUM`, `AVG`, grouped across the whole table. Rolling 24h evidence: `1,781,154 rowsRead / 18 calls / 98,953 avg rowsRead`; ADS today total at the 19:19 snapshot was `692,762 rowsRead / 570 readQueries`.
- Root-cause code located in `apps/worker-api/src/cron/ads-automation.js::loadCampaignRows()`: the Evaluation Engine contract is 7 recent days, but the SQL currently has no date predicate when `shop_key` is empty, so cron can aggregate all historical campaign snapshots.
- Canonical ADS guard file already exists at `skills/shophuyvan-ads-core-guard/SKILL.md`; CorePilot's registered skill catalog currently does not expose that skill id, so the canonical repo skill is being followed directly rather than creating a duplicate skill.
- Managed-profile remote EXPLAIN: current unbounded aggregation = `SCAN marketplace_ads_campaign_snapshots`; a 7-day query forced through existing `idx_ads_campaign_snapshots_retention(snapshot_date,id)` = `SEARCH ... (snapshot_date>?)`. No new production index/migration is needed tonight.
- Phase 3 source patch: `src/cron/ads-automation.js` now always bounds Evaluation Engine campaign metrics to the latest 7 calendar days, uses the existing date-range index, and removes a duplicate `ensureAdsAutomationSchema()` call from the cron entrypoint. `dashboard-metrics.js` now ensures the already-production-existing retention index so fresh/local environments satisfy the hard index dependency.
- ADS canonical skill/test cadence was reconciled with production: automation runs hourly at minute `23`; Shopee/Lazada snapshot pulls remain staggered at `:20/:50` inside the 5-minute scheduler. The stale 15-minute assertion was not restored.
- Tests PASS: syntax checks for both touched Worker files; `test-ads-d1-hotpath-phase3.mjs`; `test-d1-hotpath-phase2.mjs`; `test-ads-operations-ui.mjs`. Broad OMS regression remains blocked by a pre-existing unrelated Finance UI text assertion; UI design-system guard remains blocked by an external `C:\Users\Admin\.codex\skills\...` marker mismatch, neither is in the Worker ADS bundle delta.
- Managed-profile dry-run PASS. Phase 3 bundle SHA-256 `66FF2B3CF7E08104D7C62C014547EC62D6FF2067BEDBAAAECF5BD31028A7ED3F`, size `4,636,961` bytes. Diff against the exact deployed Phase 2 dry-run baseline contains only four intended ADS hunks: retention-index ensure, 7-day cutoff, forced date index, and duplicate schema-ensure removal.
- Production deploy PASS via managed profile only: active Worker `d30aa489-40c2-4636-89b4-be8b5cd37bdf`, upload `4528.28 KiB` (`866.16 KiB` gzip), startup `22 ms`; D1/R2 bindings and cron schedules `17 1 * * *`, `*/5 * * * *`, `23 * * * *` preserved.
- Phase 3 rollback point is the immediately previous Phase 2 Worker `e79aad53-d1f4-4d78-b6da-057441688843`. No D1 migration, destructive operation, marketplace ADS write, or billing change occurred in Phase 3.
- Phase 3 is now `deployed_observe_after_d1_reset`; final production rows-read/error verification remains for the next D1 window, together with MAIN Phase 2.
- Final evening audit at `2026-09-05 21:29 +07:00`: managed-profile Cloudflare deployment listing confirms `d30aa489-40c2-4636-89b4-be8b5cd37bdf` is the latest deployment at 100% traffic. `docs/handoff/LATEST.md` rollback/next-action sections were corrected to remove stale Phase 2-only wording. No GitHub/OAuth connector was used for this verification.

---

## 2026-09-05 20:24 +07:00 — MAIN Phase 2 clean bundle DEPLOYED; overnight observation starts

- User explicitly approved deploying now and evaluating real runtime behavior after the D1 daily window resets.
- Pre-deploy credential gate PASS through the live CorePilot Admin MCP hub: `profile=DuAn_shophuyvan-analytics`, `authMode=managed-profile`, account `efe50fab1dd644088d681fb14a4838ae`; OAuth was not used.
- Immediately before deploy, Wrangler dry-run bundle SHA-256 re-verified as `725BF2924411561C503FACABBA37747068FEF80623EAEFA6201FFA4DD13FB46E`, exactly matching the previously approved one-line Phase 2 bundle.
- Production deploy PASS: Worker `huyvan-worker-api` version `e79aad53-d1f4-4d78-b6da-057441688843`, upload `4527.97 KiB` (`866.07 KiB` gzip), startup `25 ms`.
- Bindings preserved: MAIN/LOG/ADS/REVIEW D1 plus configured R2 bindings. Cron triggers preserved: `17 1 * * *`, `*/5 * * * *`, `23 * * * *`.
- Effective code delta from exact baseline Worker `44cf3c0c-38d1-4155-a1c3-e17a7f2df6f4` remains exactly one bundled source line: scoped variation lookup `LOWER(platform) = ?` -> `platform = ?`. Five additive Phase 2 D1 indexes remain active.
- Rollback point remains `44cf3c0c-38d1-4155-a1c3-e17a7f2df6f4`. Trial version `4b61719e-22f4-4257-928f-c0480ba34879` remains superseded.
- Immediate non-D1 smoke after deploy PASS: `GET /api/core/health` returned HTTP 200 at `2026-09-05 20:25:22 +07:00` with `ok=true`, `mode=shop_order_product_core_read`.
- Production D1-backed smoke is intentionally not used as a deployment-failure gate tonight because the account is already hard-blocked by the daily D1 row-read limit; overnight/next-window evidence will determine runtime effectiveness. Phase 3 ADS remains NOT started.
- GitHub auth rule was hardened in `AGENTS.md`: use the repo's existing credential/token/profile first; verify `git remote -v` + read-only `git ls-remote origin`; do not launch browser OAuth/`gh auth login` merely because a stale GitHub CLI token is invalid. Current analytics remote remains reachable at `skymax2309/shophuyvan-analytics` without reconnecting GitHub.

---

## 2026-09-05 19:55 +07:00 — MAIN Phase 2 clean bundle ready; deploy deferred only by D1 quota

- Exact active rollback Worker artifact `44cf3c0c-38d1-4155-a1c3-e17a7f2df6f4` was downloaded from Cloudflare outside the source repo: `E:\ShopHuyVan\runtime\worker-baseline-44cf3c0c-content-v2.bin`; extracted bundled `index.js` SHA-256 `7BB926C05D96EE0DDDD044DEF8BFEB30295AD1723109B6E1A738B98E0B174130`.
- A managed-profile dry-run of the current source before the final micro-optimization produced a byte-identical Worker bundle to `44cf...`. This proves the rollback Worker already contains the five Phase 2 code-path optimizations; today's production delta was primarily the additive D1 indexes.
- Remote schema/data probe confirmed `product_variations.platform` currently contains only normalized lowercase values `lazada`, `shopee`, `tiktok` (4 rows read for the probe).
- Remote EXPLAIN showed the existing scoped SKU query with `LOWER(platform)=?` could only use `idx_product_variations_resolution_product_name` on `map_status=?`; replacing it with direct `platform=?` allows the same index to constrain `map_status + platform + shop`.
- One production-source micro-optimization is now prepared in `apps/worker-api/src/routes/orders/cost-resolution.js`: `AND LOWER(platform) = ?` -> `AND platform = ?`. No public/exported function signature changed.
- Dry-run bundle after this change differs from exact `44cf...` by exactly one bundled source line (line 15416) and nothing else. New dry-run bundle SHA-256: `725BF2924411561C503FACABBA37747068FEF80623EAEFA6201FFA4DD13FB46E`.
- Regression guards were corrected to reflect the already-safe exact-identity allowlist implementation and the direct indexed platform predicate. Final results: `benchmark-main-phase2.mjs` PASS, `test-d1-hotpath-phase2.mjs` PASS, `test-main-order-import-hotpath.mjs` PASS, `test-cron-order-incremental.mjs` PASS.
- Latest local benchmark: status median `13.161ms -> 10.636ms`; customer `2.179ms -> 0.019ms`; variation map `153.085ms -> 13.076ms`; catalog `860.288ms -> 1.005ms`.
- Remote EXPLAIN evidence: status lookup uses `idx_orders_v2_status_sync_oms`; catalog lookup uses `idx_product_variations_platform_shop_item` plus the snapshot unique index; direct scoped variation lookup uses the intended platform/shop index prefix.
- Targeted `git diff --check` PASS for Phase 2 source/tests/state/handoff. Unrelated dirty work remains untouched.
- Graphify current graph: `12,407 nodes / 32,378 edges / 604 communities`; affected call surface includes `loadSkuResolutionMaps()` callers `importOrdersV2()` and `recalcCost()`; the one-line predicate change does not alter API/architecture.
- Production Worker remains `44cf3c0c-38d1-4155-a1c3-e17a7f2df6f4`; five Phase 2 D1 indexes remain active. The one-line Worker update is intentionally NOT deployed while production D1 reads are quota-blocked, because clean post-deploy smoke evidence is impossible until the daily read window becomes available.
- Phase 2 status: code/schema/test readiness PASS, production verification BLOCKED only by D1 daily row-read limit. Phase 3 ADS has NOT started.

---

## 2026-09-05 19:38 +07:00 — MAIN blocker root cause confirmed: D1 daily row-read quota

- Exact Worker 500 body captured on rollback Worker `44cf3c0c-38d1-4155-a1c3-e17a7f2df6f4` for `/api/core/products/by-sku/K241`: `worker_unhandled_error` with detail `D1_ERROR: Your account has exceeded D1's free tier daily row read limit. Upgrade to a paid plan or wait until tomorrow (midnight UTC) to continue.` Request id: `worker-1788611864958`.
- This confirms the HTTP 500 data-read blocker is account-level D1 quota enforcement, not a Phase 2 Worker regression and not a broken D1 binding. `/api/core/health` remains HTTP 200 because it is a static route that does not read D1.
- InfraGuard snapshot `2026-09-05T12:19:48.219Z` totals for Cloudflare account `efe50fab1dd644088d681fb14a4838ae`: `5,203,696 rowsRead`, `86,019 rowsWritten`, `69,088 readQueries`, `14,673 writeQueries` across 6 D1 databases. Main contributors today: MAIN `3,748,024`, Reviews `761,054`, ADS `692,762`, Logs `1,856` rowsRead.
- Cloudflare Workers Free D1 included limit is `5,000,000 rows read/day` and `100,000 rows written/day`; beginning 2026-09-01 Cloudflare hard-enforces the daily limit until reset at `00:00 UTC`. Current observed account total is above the read limit while below the write limit.
- Managed-profile identity remains correct: `profile=DuAn_shophuyvan-analytics`, `authMode=managed-profile`, account `efe50fab1dd644088d681fb14a4838ae`. A direct D1 REST probe using the managed token can still return a small result, but production Worker binding error above is authoritative evidence for runtime availability.
- Worker stays rolled back to `44cf3c0c-38d1-4155-a1c3-e17a7f2df6f4` at 100% traffic. The five Phase 2 additive indexes remain deployed; no destructive DB action was taken.
- Phase 2 remains `production_verification_blocked`; Phase 3 ADS has NOT started. Next work is reducing read pressure in the prepared MAIN hot paths and other dominant account D1 queries, testing locally/offline, and only marking PASS after a production read window is available and InfraGuard + Graphify evidence is clean.

---

## 2026-09-05 19:27 +07:00 — MAIN rollback + data-read blocker confirmed

- Production smoke after Worker `4b61719e-22f4-4257-928f-c0480ba34879`: `/api/core/health` returned HTTP 200, while data-backed reads `/api/core/shops`, `/api/core/products/by-sku/K241`, `/api/core/products/search`, and `/api/core/products/public-catalog` returned HTTP 500.
- MAIN D1 itself remains reachable through the required managed profile: remote `SELECT 1` PASS in ~0.14ms on `huyvan-analytics-db-cleanrepack-20260705` using `profile=DuAn_shophuyvan-analytics`, `authMode=managed-profile`, account `efe50fab1dd644088d681fb14a4838ae`.
- Worker was rolled back to the pre-rollout version `44cf3c0c-38d1-4155-a1c3-e17a7f2df6f4` at 100% traffic. Cloudflare rollback does not roll back D1; the five Phase 2 additive indexes remain in place.
- Smoke immediately after rollback produced the same result: `/api/core/health` HTTP 200 and all tested data-backed Core routes HTTP 500. Therefore the 500 blocker is not attributable solely to the Phase 2 Worker bundle and Phase 2 must remain `production_verification`, not PASS.
- Safety: Phase 3 ADS has NOT started. No destructive D1 rollback/drop/delete was performed. Unrelated dirty working-tree changes remain untouched.
- InfraGuard refresh attempted after the 500 smoke timed out and therefore its previous `2026-09-05T12:19:48.219Z` snapshot must not be used as evidence for the new 500 requests.
- Next: capture the exact runtime/data exception or binding/quota failure behind Worker data reads, verify the cause against account-wide D1 quota/bindings, repair without overwriting unrelated work, re-deploy only after a clean smoke, then refresh InfraGuard + Graphify before Phase 2 PASS.

---

## 2026-09-05 19:19 +07:00 — MAIN immediate post-deploy InfraGuard sample

- InfraGuard refreshed successfully; MAIN Cloudflare account status is `ok` with no account-level collection errors.
- MAIN D1 today at `2026-09-05T12:19:48.219Z`: `rowsRead=3,748,024`, `rowsWritten=65,961`, `readQueries=59,969`, `writeQueries=9,963`.
- Delta from pre-migration baseline: `+91,388 rowsRead`, `+34,956 rowsWritten`, `+267 readQueries`, `+35 writeQueries`. The migration itself reported `34,819 rows written`, so this first delta is dominated by index construction and is not yet a clean runtime efficiency sample.
- 24h Worker metrics for `huyvan-worker-api`: `requests=2,152`, `errors=53`, `errorRate=0.0246283` (~2.46%), `subrequests=7,780`. These are rolling/cumulative and cannot by themselves attribute errors to the new Worker version.
- The 24h top MAIN query is still the historical status-sync query at `2,726,823 rowsRead / 185 calls / 14,739 avg rowsRead`; this aggregate spans pre-deploy traffic and must not be treated as post-deploy regression evidence.
- Snapshot saved outside source repo: `E:\ShopHuyVan\runtime\infraguard-main-phase2-postdeploy-20260905-1919.json`.
- Worker remains version `4b61719e-22f4-4257-928f-c0480ba34879`; rollback remains `44cf3c0c-38d1-4155-a1c3-e17a7f2df6f4`.
- Remaining Phase 2 verification: produce/read safe post-deploy traffic or allow a cron/request interval, refresh InfraGuard again, compare new delta/rate, run Graphify refresh/affected-node inspection, then mark PASS only with clean evidence.

---

## 2026-09-05 19:18 +07:00 — MAIN Worker deploy PASS

- Worker: `huyvan-worker-api` deployed from `E:\ShopHuyVan\analytics\apps\worker-api`.
- Credential gate immediately before deploy: `profile=DuAn_shophuyvan-analytics`, `authMode=managed-profile`, account `efe50fab1dd644088d681fb14a4838ae`; no OAuth fallback.
- Previous production Worker version / rollback point: `44cf3c0c-38d1-4155-a1c3-e17a7f2df6f4`.
- New production Worker version: `4b61719e-22f4-4257-928f-c0480ba34879`.
- Deploy output: upload `4527.98 KiB` (`866.07 KiB` gzip), Worker startup `23 ms`; D1/R2 bindings resolved and all three configured cron triggers were deployed.
- Migration state: Phase 2 additive index migration already PASS and remotely verified before this deploy.
- Tests/guards before deploy: three focused regression scripts exit 0; targeted Phase 2 `git diff --check` PASS. Whole-repo unrelated dirty issue remains untouched.
- InfraGuard: pre-migration baseline was MAIN today `rowsRead=3,656,636`, `rowsWritten=31,005`, `readQueries=59,702`, `writeQueries=9,928`; post-deploy refresh/comparison is the next action and has not yet been sampled in this checkpoint.
- Graphify: pending post-deploy refresh/affected-node inspection.
- Rollback: redeploy Worker version `44cf3c0c-38d1-4155-a1c3-e17a7f2df6f4` if production evidence regresses; D1 migration is additive indexes and does not require destructive rollback.
- Remaining: refresh InfraGuard now, compare deltas/errors/rows-query, obtain a later sample after traffic/cron interval, refresh Graphify, then decide Phase 2 PASS and continue ADS.

---

## 2026-09-05 19:16 +07:00 — MAIN Phase 2 migration PASS

- Production D1: `huyvan-analytics-db-cleanrepack-20260705` (`43063e62-f7f6-441a-80f9-c9d154ce75c2`).
- Credential: `profile=DuAn_shophuyvan-analytics`, `authMode=managed-profile`, account `efe50fab1dd644088d681fb14a4838ae`; no OAuth fallback.
- Migration: `apps/worker-api/migrations/20260905_main_hotpath_phase2.sql`, additive only; no DROP/delete/data rewrite.
- Remote execution: PASS, 5 queries processed in `104.50ms`; migration execution reported `70,737 rows read / 34,819 rows written` while building indexes.
- Remote verification: PASS; all five indexes are present: `idx_orders_v2_status_sync_oms`, `idx_orders_v2_status_sync_order_date`, `idx_product_variations_resolution_sku`, `idx_product_variations_resolution_variation_name`, `idx_product_variations_resolution_product_name`.
- Pre-migration InfraGuard baseline (state refreshed 2026-09-05T12:13:56.620Z): MAIN today `rowsRead=3,656,636`, `rowsWritten=31,005`, `readQueries=59,702`, `writeQueries=9,928`. Snapshot saved outside source repo at `E:\ShopHuyVan\runtime\infraguard-main-phase2-baseline-20260905-1913.json`.
- Tests/guards: `test-main-order-import-hotpath.mjs`, `test-cron-order-incremental.mjs`, `test-d1-rows-read-hotfix.mjs` returned exit 0; Phase 2 targeted `git diff --check` PASS. Whole-repo `git diff --check` remains blocked only by a pre-existing unrelated EOF blank line in `docs/changelog.md`; it was intentionally not modified.
- Worker deployment: not performed yet. Current rollback Worker candidate from latest deployment listing: `44cf3c0c-38d1-4155-a1c3-e17a7f2df6f4` (2026-09-03T06:39:53Z); exact rollback point will be re-confirmed at deploy.
- Graphify: pending after Worker deploy; no new source architecture change in this migration step.
- Remaining: deploy `huyvan-worker-api` with the same managed profile, record new/old Worker version immediately, refresh InfraGuard and compare deltas, obtain a later sample, refresh Graphify, then decide Phase 2 PASS and proceed to ADS.

---

## 2026-09-05 19:12 +07:00 — CorePilot Cloudflare managed-profile gate PASS

- Scope: Phase 2 MAIN D1 hotpath production continuation; no production mutation in this checkpoint.
- CorePilot Admin live MCP hub `cloudflare-local` reports version `1.2.0`; live `cloudflare_operator_run` schema includes explicit optional `profile` and fail-closed managed-profile semantics. The ChatGPT connector surface for this session remains stale and omits that field, so profile-scoped Cloudflare commands are routed through the live Admin MCP hub rather than falling back to OAuth.
- Read-only `whoami` executed from `E:\ShopHuyVan\analytics\apps\worker-api` with `profile=DuAn_shophuyvan-analytics`: PASS.
- Credential evidence: `authMode=managed-profile`, `profile=DuAn_shophuyvan-analytics`, `accountId=efe50fab1dd644088d681fb14a4838ae`, standing authorization enabled.
- OAuth was not used for this MAIN verification and must not be used for subsequent MAIN migration/deploy.
- Migration run: none yet. Worker version before/after: not changed yet.
- Tests: credential identity gate PASS; production mutation not started.
- InfraGuard: baseline pending next step.
- Graphify: no source architecture change in this checkpoint.
- Rollback point: unchanged production Worker; no mutation performed.
- Remaining: capture InfraGuard baseline, verify additive migration file and worktree checks, run MAIN migration with the same managed profile, note result immediately, deploy Worker, verify InfraGuard/Graphify, then continue ADS if Phase 2 passes.
- Blocker: `C:\Users\Admin\Downloads\CODEX_AGENT_RULES.md` referenced by `analytics\AGENTS.md` is absent on disk; direct user continuation instructions and higher-priority root rules remain available. This does not change credential/deploy safety gates.

---

## 0. Current Hotfix — D1 daily row-read limit (2026-09-02)

- **Nguyên nhân:** main D1 `huyvan-analytics-db-cleanrepack-20260705` đã vượt quota free-tier theo `rows_read` trong ngày; snapshot đo được trước hotfix khoảng `753.6M rows_read/1d`, không phải lỗi dung lượng. Hot path nổi bật là OMS `/api/orders/changes` và job monitor `SELECT * FROM jobs ORDER BY created_at DESC`.
- **Core/read-model:** Order Core vẫn là owner; không tạo nguồn dữ liệu thứ hai, không xóa đơn/job, không đổi marketplace adapter. Endpoint marketplace không thuộc scope lượt này: không kiểm/không dùng endpoint mới, không phát hiện `api_permission_missing` hoặc `endpoint_not_available`.
- **Đã sửa:** `apps/worker-api/src/routes/orders/read-update-webhook-support.js` bỏ schema ensure khỏi hot read, thêm opaque cursor theo `(oms_updated_at, order_id)` với fallback snapshot khi cursor hỏng; `apps/fe/js/modules/oms-api-tabs.js` và `oms-notifications.js` poll `30s`, dừng mạng khi tab ẩn, refresh một lần khi hiện lại và đọc delta; `apps/worker-api/src/routes/jobs/index.js` giới hạn monitor bằng bind parameter; `apps/fe/js/reports/report-bot.js` không poll khi ẩn.
- **Index production:** đã áp dụng `docs/migrations/022_d1_rows_read_oms_jobs.sql` (mirrored tại `apps/worker-api/migrations/20260902_d1_rows_read_oms_jobs.sql`). EXPLAIN sau migration dùng `idx_orders_v2_oms_updated_order_id` cho snapshot/delta và `idx_jobs_created_at` cho monitor; `order_labels` đã có primary-key lookup, không thêm index thừa.
- **Deploy:** Main Worker `huyvan-worker-api` version `ba028c66-3feb-4e4f-9bb9-2c6f333fc79d`; static Worker `shophuyvan-analytics` version `47e81579-8585-46a6-96f7-b3cf4c542998`; account profile đã kiểm đúng `efe50fab1dd644088d681fb14a4838ae`.
- **Kiểm thử:** `scripts/test-d1-rows-read-hotfix.mjs` pass; syntax JS pass; Graphify analytics đã refresh canonical `11,155 nodes / 31,216 edges`. Full `apps/worker-api npm test` dừng ở test cũ `test-product-ai-jobs.mjs` do mismatch marker trong Python ImageFlow runner ngoài scope, không phải lỗi hotfix.
- **Production verification:** live static assets trả HTTP 200 và chứa poll `30s`/cursor/hidden guard. API smoke vẫn trả đúng D1 quota error vì ngày quota chưa qua `00:00 UTC`; Chrome visible đúng profile đã mở nhưng chuyển tới trang login, chưa đăng nhập nên chưa bấm được flow OMS. Cần đăng nhập thủ công rồi kiểm lại sau quota reset.
- **Runtime/rollback:** scheduler và watchdog vẫn healthy; không restart/kill process, không xóa Chrome profile/queue/runtime data. Rollback an toàn là redeploy phiên bản Worker/static trước hotfix nếu cần; migration additive `IF NOT EXISTS`, giữ nguyên dữ liệu.
- **Còn mở:** sau `00:00 UTC`, đăng nhập profile `E:\codex-chrome-profiles\shophuyvan-test`, bấm `Kiểm tra ngay`, kiểm network không lặp request khi tab ẩn và lấy lại `wrangler d1 insights` 1d để so sánh rows_read trước/sau. Tiếp tục audit các diagnostic aggregate còn đứng đầu insights nếu quota vẫn cao.

---

## 1. Current Checkpoint

### 2026-08-13 — Dong bo ton 0 va website-visible availability (production verified)

- Core owner: Product/Warehouse Core. Shopee/Lazada official API va Python fallback phai ghi day du snapshot, ke ca ton `0`/am, de ghi de gia tri duong cu; khong loc het hang tai ingestion.
- Canonical Worker files: `apps/worker-api/src/routes/api-sync/shopee/products/base.js`, `shopee/products/sync.js`, `lazada/products/sync.js`, `api-modules/actions-router.js`. Payload vao `/api/sync-variations` gan `include_out_of_stock=true`.
- Python fallback owner: `E:\ShopHuyVan\python-automation\oms_python\core\products\product_core_hub.py`; payload local helper cung gan `include_out_of_stock=true`, giu `null` la thieu va `0` la snapshot that.
- Website presentation chi tinh `website-visible stock` tu cac variant Core con hien; khong ghi nguoc vao Warehouse. SKU/stock trong admin website la read-only; chi gia hien thi va an variant duoc sua.
- Regression pass: `test-product-stock-sync.mjs`, `test-public-site-catalog-grouping.mjs`, website `npm test/check/test:core-read`, Python unit + `py_compile`. Full Worker suite dung o `test-endpoint-first-guard.mjs` do guard file hien tai thieu marker `api_permission_missing`, khong phai regression cua stock scope.
- Production Worker `huyvan-worker-api` version `bb680160-f651-4b66-afd7-b19f5cbf0927` da deploy. Resync read-only hoan tat: Shopee `chihuy1984` offsets `0..210` (211 bai), `chihuy2309` offsets `0..193` (203 bai), `phambich2312` offsets `0..170` (175 bai); Lazada `kinhdoanhonlinegiasoc@gmail.com` 50 bai, khong warning, `skipped_zero_stock_variations=0`.
- Production K195 readback: Core stock `308`, variant -42/-10/360; website override theo `source_sku` giu dung variant da chon, detail hien `Tạm hết hàng` va gia website 30.000đ. Content API K195 `json_valid=1`, HTTP 200.
- Claude + MCP Aki review lane da goi nhung gateway `127.0.0.1:7096` khong ket noi; ghi `claude_runtime_blocked`, khong gia lap response. Public Catalog `limit=110` gay Worker `1102`, storefront da ha an toan xuong `limit=80` (55 san pham list readback, khong loi).

### 2026-08-12 — Hop nhat thu muc ShopHuyVan tren may local

- Canonical roots: `E:\ShopHuyVan\analytics`, `E:\ShopHuyVan\website`, `E:\ShopHuyVan\python-automation`, `E:\ShopHuyVan\runtime`.
- Da chuyen vat ly website, analytics, Python automation va runtime; runtime copy `20.447 GB`, `53,950` file trong luot chuyen cuoi, `0` file failed.
- Da cap nhat active path trong code, docs, skill, `profiles.local.json` va Scheduled Task `HuyVan OMS Radar Watchdog`; khong con active caller dung root cu.
- Da xoa script `services/content-api/reset-admin-password.ps1` chua mat khau cung sau caller audit. Duplicate migration/docs duoc giu vi co owner khac nhau; duplicate UI versioned con auth caller duoc deprecate, chua xoa.
- Verify: website `npm test` pass; Product catalog grouping pass; Python `compileall` pass; Radar/local helper health pass tren port `8765`.
- TikTok runner khoi dong lai o trang thai `paused`, khong tu chay live action sau migration. Zalo watchdog da khoi dong tu runtime root moi nhung hai account bao chua co session dang nhap.
- Root cu `E:\shophuyvan-analytics` chi con vo rong bi task Codex hien tai giu handle; da an va dat `RunOnce` xoa an toan o lan dang nhap Windows tiep theo.

### 2026-08-12 — Claude review dùng MCP Aki path-first

- Nguồn luật UI hiện hành: `AGENTS.md`, `docs/features/ui-ux.md` và `scripts/test-ui-design-system-guard.mjs`; skill master prompt bên ngoài đã nghỉ sử dụng kể từ checkpoint 016. Bản ghi gốc là lịch sử.
- Lane mặc định: gửi Claude mục tiêu + canonical absolute file paths + screenshot lỗi/reference mới nhất để Claude đọc trực tiếp qua MCP Aki tại `D:\ALEX_LAB`; chỉ upload khi Aki báo path inaccessible/missing/stale.
- Runtime visible/headful `/api/open-provider-runtime` chỉ là fallback. Evidence chuẩn: `review_lane_used`, `account_id`, `canonical_file_paths`, `screenshot_paths`, `claude_response_artifact`; thêm route/CDP chỉ khi dùng fallback.

### 2026-08-11 — Storefront chi hien hang con ton va gop SKU theo phan loai (production)

- Core owner: Product/Warehouse Core public catalog. Khong loc hoac group bang CSS/UI.
- `public-site-catalog-grouping.js` bo sung family key cho row mat listing ID khi co >= 2 anh mo ta chung va cung ten goc sau khi bo tien to so luong/combo.
- `public-site-catalog-core.js` chi tra nhom co `stock_total > 0` tren list; detail van doc du group. Variant family chuan hoa thanh nhan khach nhu `1 lo`, `Combo 2 lo` thay vi SKU ky thuat.
- Production readback: list `79` nhom, `0` nhom ton khong duong; YUHAO `SP-yuhao-268g-rcrara` co `variant_count=4`, `stock_total=1543`.
- Worker `huyvan-worker-api` version `8bbc85f5-745c-4f0a-8c65-3d1ade4c835c` da deploy va readback pass.
- Tests pass: grouping, overrides, media, reviews, syntax, file-size `<30KB`, `git diff --check`.

### 2026-08-09 — Annual Finance desktop overflow

- `.col2`/`.col3` dung `minmax(0, 1fr)`; canvas dung `display:block; max-width:100%`.
- Static Worker version `6ee7e314-b1e0-4b92-8262-245ac43afa0f` live.
- Authenticated visual verify tai 3 breakpoint van open (Chrome connector chua co session).

### 2026-08-09 — Annual Finance de-duplicate Shopee income per shop/month

- `selectCanonicalAnnualReportRows` chon dung mot income source cho moi `report_month + platform + shop`.
- Production D1: `45` raw 2026 income rows → `42` canonical shop/month scopes.
- Worker `huyvan-worker-api` version `46c42ac0-927a-46fc-8ec3-a140ac7d8b59` live.

### 2026-08-07 — Shopee July income PDFs restored

- Ba file PDF July (`chihuy1984`, `chihuy2309`, `phambich2312`) da duoc restore vao local archive va R2 qua visible/headful Seller Center.
- R2 rows: `1082` (`chihuy1984`), `1080` (`chihuy2309`), `1081` (`phambich2312`); tat ca `report_type=income`, `content_type=application/pdf`.

### 2026-08-07 — Shopee income parser + annual Finance restore

- `ShopeeIncomeParser` doc direct workbook va ZIP bundle, map Shopee net + refund.
- `/api/upload-report` tra `422 income_parser_not_matched` khi workbook khong khop.
- Production D1 readback: `37` income reports, zero null revenue row.

### 2026-08-06 — Review Core va append-only logs tach D1 rieng

- Review Core: `huyvan-reviews-db` (`REVIEW_DB`). `14,822` review rows + `568` cursors migrated.
- Append-only logs: `huyvan-logs-db` (`LOG_DB`). `3,916` webhook events + `2,607` API logs + `16` delivery logs migrated.
- Main D1 sau cleanup: `206,524,416` bytes. LOG_DB: `12,836,864` bytes.
- Worker version `4225d2c8-e216-4980-ad99-2ce4d29ad447` live. Ba legacy main tables da bi drop.

### 2026-08-05 — Audit/Logs moved to LOG_DB; order-analytics heavy payloads archived to R2

- `order_workflow_mutation_audit` route strictly qua `LOG_DB`; main D1 khong con table nay.
- `11,452` eligible `order_analytics.source_json` rows da compact (`60,698,481` bytes archived to R2).
- Main D1 sau drop + PRAGMA optimize: `258,359,296` bytes.

### 2026-08-05 — ADS Core isolated to ADS D1

- 13 canonical ADS tables route qua `huyvan-ads-core-db` (`ADS_DB`).
- Main D1 sau drop: `369,061,888` bytes (73.81%).
- Worker version `5b2c5db6-3a62-40d4-9a78-e08806fb039f` live.

---

## 2. D1 / Storage Ownership

| Binding | D1 name | Chua |
|---|---|---|
| `DB` (main) | `huyvan-analytics-db-cleanrepack-20260705` | Product/Warehouse/Order/Finance/jobs/push-sync-queue |
| `ADS_DB` | `huyvan-ads-core-db` | 13 ADS tables |
| `REVIEW_DB` | `huyvan-reviews-db` | reviews, review coverage cursors |
| `LOG_DB` | `huyvan-logs-db` | order audit, webhook events, API logs, delivery logs |
| `LOG_R2` | `huyvan-logs` | heavy archived payloads (SHA-256 verified) |
| `EVIDENCE_R2` | `huyvan-evidence` | packing/order evidence |
| `STORAGE` | `huyvan-storage` | legacy primary objects |
| Chat D1 | `shophuyvan-chat-db` | Chat conversation/message |
| Chat R2 | `shophuyvan-chat-files` | Chat attachment |
| ADS R2 | `huyvan-ads-archive` | ADS long-term objects |

Rollback hold:
- Old D1 `huyvan-analytics-db` UUID `60d0148f-9133-44a8-ad2f-da4d750995f6` — khong xoa chua co operator confirmation.
- Partial target `huyvan-analytics-db-repack-20260705` UUID `d6dcd3d8-e0cc-4dfd-8037-af3a2228a4d2` — khong xoa chua xac nhan.

---

## 3. Core Ownership

| Domain | Canonical owner |
|---|---|
| Product/SKU/Knowledge/Visual DNA | `apps/worker-api/src/core/products/*`, `src/routes/product-core/*` |
| Order/OMS/status/read-model | `apps/worker-api/src/core/orders/*`, `src/routes/orders/*` |
| Finance/report | `src/core/orders/*`, `src/routes/order-analytics/*`, `src/routes/reports/*` |
| D1/R2/ADS archive/evidence | `apps/worker-api/src/core/operations/*`, `apps/ads-archive-worker/*` |
| Chat/CSKH | `apps/chat-worker-api/src/*` |
| UI shell | `apps/fe/layout/*`, `apps/fe/css/theme/*` |
| Automation/report runner | `E:\ShopHuyVan\python-automation\oms_python` |

Core rule:
```
Marketplace / import / browser helper / manual input
-> Warehouse/Core
-> UI/Chat/OMS/Dashboard/Export/CRM doc read-model
```

---

## 4. Shop Capability Map

| Shop | Platform | Mode |
|---|---|---|
| `chihuy1984` | Shopee | official API |
| `chihuy2309` | Shopee | official API |
| `phambich2312` | Shopee | official API |
| `kinhdoanhonlinegiasoc@gmail.com` | Lazada | official API |
| `khogiadungcona` | Shopee | Seller Center fallback |
| `0909128999` | TikTok | browser-helper/manual |

- API shop phai di Open Platform truoc.
- TikTok customer PII bi platform lock; read-model tra rong va `customer_pii_status=platform_locked`.

---

## 5. Chat Current State

- Canonical Worker: `apps/chat-worker-api`.
- UI: `apps/fe/pages/chat-cskh.html`.
- AI mode song: `auto_send_guarded` — chi send khi capability va safety gate pass.
- Zalo local helper / ZCA sidecar da duoc retire khoi local runtime theo yeu cau ngay 2026-09-11. Khong khoi dong lai, khong tao lai autostart/runtime `E:\tool zalo` hay `E:\ShopHuyVan\runtime\automation\zalo-local-helper` neu khong co yeu cau moi ro rang. Source-level Zalo compatibility trong app chua bi xoa trong lan cleanup nay.
- WhatsApp da retire; chi co read-compat voi `disabled/none/none`.

---

## 6. Product Current State

- Visual DNA fan-out lanes: `usage`, `compatibility`, `safety_warning`, `faq`, `troubleshooting`.
- `installation` va `wiring_diagram` giu approved-verbatim lane.
- SKU Card Editor: 3 fields doc lap — Gia ban, Gia hoa don, Gia von thuc.
- Product/Warehouse `catalog_mode=shadow` van la production gate.
- `public-site-catalog-core.js` chi tra nhom `stock_total > 0` cho storefront list.

---

## 7. UI Current State

- Shared shell owner: `apps/fe/layout/sidebar.html`, `apps/fe/layout/shell-loader.js`, `apps/fe/css/theme/shv-workspace-shell.css`.
- Shell pages dang song: `ads.html`, `promotions.html`, `profit-dashboard.html`, `report-upload.html`, `admin-products.html`, `sku.html`, `product-knowledge.html`, `chat-cskh.html`, `settings.html`, `dashboard_video.html`.
- Desktop/tablet/mobile verify van can 3 breakpoint: `390x844`, `820x1180`, `1366x900`.
- Annual Finance desktop overflow: fix deployed, authenticated visual verify con open.

---

## 8. Retention Policy

- ADS campaign/hourly raw default retention: `30` ngay.
- Daily retention: ADS raw cu, terminal push queue, webhook/history payload co archive-before-delete.
- Cleanup production phai backup/readback, batch toi da `500` row, doi chieu count.
- Khong ha ADS retention xuong `14` ngay chua co phase/risk approval rieng.
- Dry-run khong duoc ghi R2, sua D1, hay tao audit schema.

---

### 2026-08-14 - Category rule correction and storefront grouping

- The electrical classifier is strict: it uses product identity/title/SKU signals, not long descriptions. Wall clips, wall strips, door seals, gaskets, covers and appliance protectors stay out of `Điện gia dụng`; real switch, motor, remote, plug and control-board products do enter it.
- Storefront categories with fewer than 3 products are rendered under one `Khác` link. Those products remain available through the `Khác` filter.
- Worker deploy: `497c32c6-b1cb-4163-b718-f78de5dcab1b`. Pages deploy: `https://dcaf8e96.shophuyvan1.pages.dev`, domain `https://shophuyvan.vn`, cache revision `20260814.4`.
- Production readback: 79 storefront products; K263 and K269 return `Điện gia dụng`; K185, K72, K109, K143, K142 and K150 do not. Browser verification passed for the `Khác` filter (31 products) and mobile/tablet/desktop widths without horizontal overflow.

## 9. Open Items

- **Authenticated visual verify** Annual Finance desktop/tablet/mobile — can Chrome session co dang nhap.
- **SKU editor 3-field verify** — can sign-in tren ShopHuyVan tab, kiem visible columns tai `1366x900`, `820x1180`, `390x844`; khong confirm de tranh ghi data that.
- **Website content admin** (`admin.shophuyvan.vn`) — can kiem luong da dang nhap: banner, editor san pham, menu/bo loc, thu vien anh du 3 breakpoint.
- **Storefront customer navigation** — deployed va verified; theo doi production.
- **Shopee report profiles** — `khogiadungcona` can operator xac minh mat khau report roi rerun.
- **D1 size monitoring** — theo doi clean D1 size delta hang ngay; `order_workflow_mutation_audit` khong duoc tang lai sau fix 2026-07-09.
- Giu old D1 rollback hold; chi xoa sau explicit operator confirmation.

### 2026-08-13 — Public catalog K64/K84 read-model recovery

- **Da xong:** Public catalog Worker now recovers variation rows whose Product Master root has a blank/missing `product_name`; recovered rows are placed before the raw pagination window so they cannot be truncated from the storefront list.
- **Root cause:** `product_variations` contained K64/K84 data, but K64 had a blank `products.product_name`; the public list also paginated raw variation rows before grouping, hiding recovered products from the first page.
- **Files:** `apps/worker-api/src/core/products/public-site-catalog-orphans.js`, `public-site-catalog-core.js`, `public-site-catalog-ids.js`, regression test `scripts/test-public-site-catalog-orphans.mjs`.
- **Deploy:** Worker `huyvan-worker-api`, version `9460a5b4-a49e-4cef-a490-be8da416f55a`, production URL `https://huyvan-worker-api.nghiemchihuy.workers.dev`.
- **Verification:** `test-public-site-catalog-orphans`, `test-public-site-catalog-grouping`, syntax check pass; production catalog search/list and storefront pages `/san-pham/K64`, `/san-pham/K84` both render.
- **Open:** Website SEO content pilot remains separate; K145 description was saved, title and remaining approved products still need continuation.

### 2026-08-14 — Public catalog category coverage and Điện gia dụng

- **Đã xong:** Product/Warehouse Core gán nhóm chuẩn `Điện gia dụng` từ category marketplace điện và tín hiệu tên/mô tả sản phẩm; nhóm root publication cũng dùng chung rule, không vá riêng storefront. Các từ màu như `đen` trong SKU không còn làm phân loại nhầm.
- **Đã xong:** Storefront giữ mọi danh mục trả về từ Core, không còn gom danh mục ít sản phẩm vào `Khác`; sản phẩm thiếu tên danh mục hiển thị `Chưa phân loại`.
- **Files:** `apps/worker-api/src/core/products/public-site-catalog-category-fields.js`, `public-site-catalog-core.js`, `website-publication/public-read-model.js`; tests `scripts/test-public-site-catalog-category-fields.mjs`, `scripts/test-website-publication-core.mjs`.
- **Deploy:** Worker `huyvan-worker-api`, version `41fe2590-4b88-496b-848a-d82ef61eebe3`, production `https://huyvan-worker-api.nghiemchihuy.workers.dev`; storefront Pages `https://a180b387.shophuyvan1.pages.dev`, domain `https://shophuyvan.vn`, cache revision `20260814.2`.
- **Verification:** Production API trả 80 dòng, 34 sản phẩm `Điện gia dụng`; browser production hiển thị 79 sản phẩm còn hàng, link lọc `Điện gia dụng 34`, `Chưa phân loại 13`, lọc thực tế trả 34 card; mobile `390x844`, tablet `820x1180`, desktop `1366x900` đều không tràn ngang.
- **Endpoint:** Chỉ dùng `GET /api/core/products/public-catalog` và detail/review read endpoints; không có marketplace live-write, không phát hiện thiếu quyền endpoint trong phạm vi này.

### 2026-08-15 — Website content isolation from Product Core synchronization

- **Đã xong ở lớp website read-model:** Admin content overrides now resolve by stable SKU/platform SKU, legacy product IDs and variant SKU. A Product Core marketplace refresh may update synchronized SKU/stock/reviews and regroup marketplace variations, but it no longer replaces the website's edited title, price, description or selected visible variants.
- **Core boundary giữ nguyên:** Product/Warehouse Core vẫn giữ dữ liệu sàn làm nguồn chuẩn cho SKU, tồn và review; không đổi bảng sync, không ghi ngược giá/tên/mô tả website về sàn. Website chỉ đọc Core rồi áp dụng lớp override Content API.
- **Deploy liên quan:** Content API `shophuyvan-content-api` version `0f2a3ce3-3362-4d56-bc3e-c52df6416ca3`; website Pages cache revision `20260814.5`. Worker marketplace không thay đổi trong lượt này.
- **Kiểm tra:** website contract `website-sync-isolation-contract`, `npm run check`, `npm test`, `git diff --check` pass; production Content API trả `200` và `cache-control: no-store`.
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
