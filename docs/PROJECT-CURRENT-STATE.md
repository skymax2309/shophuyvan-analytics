# PROJECT CURRENT STATE

Cap nhat: `2026-08-09`

File nay chi giu trang thai dang song. Lich su chi tiet nam trong
`docs/changelog.md` va `docs/handoff/`.

## 1. Current Checkpoint

### 2026-08-09 - Annual Finance desktop overflow contained at the chart grid

- Owner: operator UI only. Finance Core rows, annual totals, canonical report selection, marketplace endpoint ownership and D1/R2 data were not changed.
- Claude reviewed the actual production screenshot and source bundle through the canonical visible ImageFlow runtime. It confirmed that desktop `.col2` / `.col3` tracks used intrinsic `1fr` minimums and the chart canvases lacked a hard width boundary, allowing chart min-content to widen the whole document. Verdict: `PASS TO IMPLEMENT`.
- The desktop chart grids now use `minmax(0, 1fr)` and dashboard canvases use `display: block; max-width: 100%`. The `1480px` annual detail table remains unchanged inside its existing `overflow-x: auto` wrapper, so only that table owns horizontal scrolling.
- Static Worker version `6ee7e314-b1e0-4b92-8262-245ac43afa0f` is live. Production readback returned HTTP 200 for the page and both cache-busted CSS assets; the served CSS contains the new grid and canvas containment rules.
- Gates passed: focused TDD regression, root UI design-system guard, root `npm test`, syntax, diff whitespace, UTF-8/mojibake scope, file-size limits and ECC `before-edit` / `after-edit` / `before-final` hooks.
- Authenticated visual verification at `390x844`, `820x1180`, and `1366x900` remains open in this Codex task: the controllable browser has no ShopHuyVan login session and redirects to `/pages/login`, while the user's signed-in Chrome connector is unavailable because its native host is not installed. Source tests and production asset readback are not recorded as a visual breakpoint pass.
- Claude evidence: route `POST http://127.0.0.1:7096/api/open-provider-runtime`, account `account_1`, CDP `9501`, bundle `E:\shophuyvan-runtime\claude-review\20260809-profit-dashboard-overflow\profit-dashboard-annual-overflow-review.txt`, production screenshot `E:\shophuyvan-runtime\claude-review\20260809-profit-dashboard-overflow\production-overflow-reference.png`, response `E:\shophuyvan-runtime\claude-review\20260809-profit-dashboard-overflow\claude-response-account1.md`. The exact runtime was closed after capture.
- Endpoint status: no marketplace endpoint was checked or invoked, no API permission/token scope changed, and no Seller Center fallback or live-write action was used.

### 2026-08-09 - Annual Finance de-duplicates Shopee income sources per shop/month

- Owner: Finance Core read-model. Root cause was confirmed in production D1: July contained the old normalized XLSX rows `1035-1037` plus the official Shopee PDF rows `1082`, `1080`, and `1081` for the same three shop/month scopes. The annual reducer treated all six files as independent revenue rows, so Shopee July was inflated by `84,536,977` VND and the UI showed duplicate shop rows.
- `selectCanonicalAnnualReportRows` now selects exactly one income source for each normalized `report_month + platform + shop` before loading expense scopes or calculating totals. For Shopee, the official monthly PDF outranks the secondary workbook; completeness and row ID are deterministic tie-breakers. The XLSX and PDF files remain intact in D1/R2 as evidence, so this fix does not delete, rewrite, or hide report storage.
- Production D1 currently has `45` raw 2026 income rows but `42` canonical shop/month scopes. Authenticated production UI readback now has `42` annual rows and exactly six July rows. July Shopee shows one row each: `chihuy1984` revenue `37,513,343`, `chihuy2309` `29,470,320`, `khogiadungcona` `3,060,864`, and `phambich2312` `19,344,620` VND.
- Production Worker `huyvan-worker-api` version `46c42ac0-927a-46fc-8ec3-a140ac7d8b59` is live. The 2026 marketplace summary rendered revenue `1,161,589,659`, payout `852,872,831`, marketplace deductions `246,980,614`, refund `30,796,600`, ADS `105,295,207`, and net profit `240,269,307` VND with no browser console errors.
- Gates passed: TDD regression for canonical report selection and exact non-duplicated total, annual Finance expense/coverage/UI contracts, full Worker test suite, root UI guard, Worker deploy dry-run, syntax, diff whitespace and production D1/UI readbacks.
- Responsive readback: tablet `820x1180` and mobile `390x844` retained six July rows with no document-level horizontal overflow. Desktop `1366x900` retained correct rows and no console error, but an existing chart/page width lane still reports document width `1943px`; this layout follow-up is open and was not patched in this Finance-only release.
- Claude review status: `claude_runtime_blocked`. Every ImageFlow account currently marked usable (`account_33` through `account_40`) was restored and inspected live but redirected to `/login` or `/logout`; each exact runtime was closed. No Gemini fallback was used and no Claude response was claimed.
- Endpoint status: no marketplace endpoint, permission, token scope, browser fallback or live-write action changed. API shops and non-API shops keep their existing import ownership; only the shared Finance Core read-model changed.

### 2026-08-07 - Shopee July income PDFs restored to local archive and R2

- Owner: read-only Shopee report automation feeding Finance Core. The July income workbooks remain valid numeric inputs, but they are not substitutes for the original Shopee income PDFs.
- Root cause: Shopee exports the selected monthly income statement as `Báo cáo cho 20260701 - 20260731.zip`. The old browser runner saved those ZIP bytes under a `.pdf` name and the history selector could choose unrelated same-month entries. The selector now accepts only the exact target date range, treats identical ready ZIP rows as equivalent, and prefers the canonical `monthly_report_YYYYMM01.pdf` member over the Shopee XI variant.
- ZIP materialization is fail-closed: bounded archive/PDF sizes, exact canonical member name, no path extraction, PDF magic validation, atomic write, exact embedded period validation, and cleanup of the temporary download. Direct PDFs remain supported only when their bytes begin with `%PDF`.
- Real visible/headful Seller Center runs restored all three July files to the local archive: `chihuy1984` 52,716 bytes (`254B35EACD1C6A2C30E26763A9E281E67C9361AD49FB4CDB781E4832ABC71EBD`), `chihuy2309` 51,733 bytes (`F1937A5330961611F967CD40D07F046568BBEF652E11414ACF686841DB429267`), and `phambich2312` 50,622 bytes (`4023C55D2FCED5E4FC1708C8EF67CBC70CD9DE44507871135ABAEBAE78B34410`). Every file has PDF magic, four readable A4 pages, and reports `2026-07-01` through `2026-07-31`.
- Production readback is ready in R2/Finance reports: row `1082` for `chihuy1984`, row `1080` for `chihuy2309`, and row `1081` for `phambich2312`, all `report_type=income`, `content_type=application/pdf`, exact local byte size, and storage keys under `2026-07/Doanh Thu/Shopee/`. The initial `chihuy1984` Python upload timed out; the same verified local bytes were retried through the Worker-issued upload URL, returned HTTP 200, re-imported, and read back as row `1082`.
- Gates passed: 15 focused selector/archive unit tests, Python compile for all changed automation modules/tests, changed Python files below 30KB, real Seller Center period validation, PDF page rendering/visual inspection, local SHA-256, R2 upload/import and production API readback. Analytics Worker/static source did not change and no deploy was required.
- Endpoint status: no marketplace write endpoint, permission or token scope changed. The existing user-approved read-only Seller Center report lane was used for original financial documents; no order/fulfilment/ADS action ran. Claude code review evidence: canonical visible runtime, account `account_38`, CDP `9538`, bundle and response at `E:\shophuyvan-runtime\ai-review\`; all runtimes opened for the review were closed after capture.

### 2026-08-07 - Annual Finance summary restored from Shopee income workbooks

- Owner: Finance Core and the read-only report-import lane. Three July Shopee income files already existed in R2, but report rows `1035-1037` had `gross_revenue`, `refund_amount`, `fee_total`, and `total_payout` stored as `NULL`; the old annual reducer then blanked every yearly KPI when any loaded row was null.
- `ShopeeIncomeParser` now opens both direct workbooks and Shopee ZIP bundles, reads the inner `Income.*.xlsx` `Summary` sheet, and maps Shopee net revenue plus refund to stored gross revenue so Finance Core subtracts the refund exactly once. `/api/upload-report` validates the normalized payload and returns `422 income_parser_not_matched` instead of accepting another empty income row.
- The three original production reports were re-imported through `/api/upload-report` and read back through `/api/reports` without creating duplicate report IDs. July values restored: `chihuy1984` gross `37,432,619`, refund `670,000`, fee `9,704,827`, payout `26,506,352`; `chihuy2309` gross `29,554,841`, refund `817,000`, fee `7,994,454`, payout `20,312,317`; `phambich2312` gross `19,181,517`, refund `145,000`, fee `5,245,070`, payout `13,505,899`.
- Annual Finance aggregation now exposes observed subtotals plus `coverage` for every metric. A partial loaded set is labelled `Đã cộng X/Y báo cáo đã tải`; charts preserve missing months as gaps instead of coercing `null` to zero. Net profit remains fail-closed until payout, ADS, cost, operation cost, and selected tax all have full coverage.
- Production D1 readback for 2026 has `37` loaded income reports and zero null revenue/payout/fee/refund rows. Current subtotal sources are revenue `1,079,249,112`, payout `795,512,847`, fee `230,349,344`, and refund `26,047,900`.
- Live deploys: final API Worker `huyvan-worker-api` version `0f5ff2a2-0f66-4758-b1d5-08a47355d98c`; final static Worker version `6b666c7a-e799-46e6-9f7a-714a74b10055`. The canonical hostname serves the new annual-summary cache key and Shopee report parser.
- Gates passed: focused TDD for Finance coverage, Shopee report normalization, UI null/gap contracts, actual parsing of all three R2 source files, report UTF-8 scope, full Worker tests, root UI guard, JavaScript syntax, file-size and ECC hooks.
- Authenticated production UI verification at desktop/tablet/mobile remains open because the Chrome connector in this Codex task cannot initialize its control assets, and policy blocked opening the dedicated profile by another automation route. Do not record a visual breakpoint pass from the source/API checks alone.
- Endpoint status: no marketplace live-write endpoint was invoked and no permission/token scope changed. Shopee API shops keep their official API ownership; this repair only imports existing seller report documents into Finance Core and reads them back.
- Claude review evidence: canonical visible ImageFlow route `POST http://127.0.0.1:7096/api/open-provider-runtime`; account `account_16`; CDP `9516`; bundle `E:\shophuyvan-runtime\finance-annual-summary-20260807\claude-review-brief.txt`; response `E:\shophuyvan-runtime\finance-annual-summary-20260807\claude-response.txt`; screenshot `E:\shophuyvan-runtime\finance-annual-summary-20260807\claude-response.png`. The exact runtime was closed after capture.

### 2026-08-07 - Report files May-July reconciled; browser false-missing paths fixed

- Owner: local report automation and Finance/Order Core import only. No marketplace write, Worker/static source, schema, UI, D1 binding, ADS campaign action, order fulfilment action or production resource changed.
- Lazada invoice runner now captures and validates the signed `window.open` PDF URL, downloads through the authenticated browser context, stores month/page screenshots, and reports `download_failed` or `verification_failed` instead of falsely reporting `missing_report_file`. Jobs `28083`, `28090`, and `28064` completed May, June, and July: all matching weekly PDFs were downloaded, uploaded to R2, SHA-distinct/readable and imported.
- Shopee invoice runner now supports the current `window.open` invoice endpoint and English `Itemised Billing`, captures the exact shop/month invoice screen before any missing result, and gives duplicate same-class invoice rows stable `_1`/`_2` filenames. May jobs `28093-28096`, June jobs `28101-28102`, and July jobs `28066/28068/28070/28072` completed. True no-invoice readbacks are only `chihuy1984` May and `khogiadungcona` July; their screenshots show the selected month, shop and `Không có hóa đơn`.
- Shopee July order jobs `28069`, `28071`, and `28073` completed for `chihuy2309`, `khogiadungcona`, and `phambich2312`, including R2 upload, all import chunks and OMS order readback. Partial chunk HTTP failures are no longer reported as completed.
- TikTok July invoice job `28075` downloaded/uploaded/imported `tiktok_0909128999_hoadonVanChuyen_202607_1.pdf`. Income job `28074` initially timed out because the current TikTok panel title is `Báo cáo đã xuất`; the old recognizer clicked the history toggle twice and closed it. After a TDD fix, the rerun downloaded/uploaded/imported `tiktok_0909128999_doanhthu_202607.xlsx` with 292 parsed orders.
- Final production `/api/reports` readback shows income and orders for every scoped shop/month, normal expense files wherever the source exposes them, and the new TikTok July income/expense rows. R2 readback fields are `storage_status=ready` for the new report rows.
- Missing-file evidence is stored outside the repos in `E:\shophuyvan-runtime\report-evidence`. Shopee exact-month evidence covers every claimed absent ADS/invoice row. Lazada evidence covers every scanned invoice page and every downloaded PDF was classified from PDF text. TikTok Ads Manager `All Invoices (340)` is newest-first and its latest invoice is `2026-04-01`, proving there is no TikTok ADS invoice for May, June or July; evidence is `E:\shophuyvan-runtime\report-evidence\tiktok\0909128999\tiktok_0909128999_ads-invoices.png`.
- Gates passed: 17 focused unit tests, Python compile for all changed modules/tests, changed Python files below 30KB, visible/headful production browser execution, R2 upload/import and Core/API readback. No analytics deploy was needed. UI source did not change, so mobile/tablet/desktop verification is not applicable.
- Endpoint status: official marketplace API ownership remains unchanged. Original Seller Center invoice/order exports used the existing user-approved read-only browser lane because these are source documents, not a marketplace write fallback. No endpoint or token permission was newly found missing; TikTok ADS absence was verified in the signed-in Ads Manager invoice source.

### 2026-08-06 - Review Core and append-only operational logs isolated from main D1

- Ownership: Review Core now uses dedicated APAC D1 `huyvan-reviews-db`; append-only webhook/API delivery logs use `huyvan-logs-db`. Order Core, Finance Core, `jobs`, and the stateful `marketplace_push_sync_queue` remain on main D1. Production requires both `REVIEW_DB` and `LOG_DB`; there is no silent production fallback to main D1.
- Review migration copied `14,822` review rows and `568` coverage cursors. A natural cron then added 150 rows only to Review D1, while the main Review tables stayed frozen. Public catalog and K138 review read-models passed before and after the three legacy Review tables were dropped.
- Review backups were uploaded to `huyvan-logs/archives/d1/migrations/reviews/2026-08-06/` and downloaded for SHA-256 verification. Main files: `marketplace_product_reviews.sql` (`38,172,768` bytes, `1D3AA7AEB5F0CB6A58441E9A22DD01F509F02AB2F30444FB858027D4B573378B`), `review_sync_coverage_cursor.sql` (`204,275` bytes, `F3C1B2DF796BE8625EC5CB2F77B02A20650A94E06A7E80275FF95DA21FE82762`), and the empty action-log schema backup (`1862F7CA35C57B6D2C048DB56DC567DD1C14D54AA87E705714F47DFAC26B0552`).
- Operational-log migration copied `3,916 marketplace_webhook_events`, `2,607 api_integration_logs`, and `16 webhook_delivery_logs` to LOG_DB. Each schema-inclusive SQL export was uploaded to `huyvan-logs/archives/d1/migrations/logs/2026-08-06/`, downloaded, and hash-matched: webhook events `D12C805B82FB1D5A51D6675323410F91554C0A64902CCB8C6F786C114DD49BFE`, API logs `72F47FB7C158FDF0D75D8C4168FCACCE6576D7EC2FDDC531DE2CADB064E75F1A`, delivery logs `DF1087FBE519EC28F6154367D4D99D60E260DFF0E9DFC39B364397F8709EB4BF`.
- Production routing proof after Worker version `4225d2c8-e216-4980-ad99-2ce4d29ad447`: a Shopee GET challenge created webhook ID `1039678` only in LOG_DB; an unauthorized External API probe created API-log ID `1002610` only in LOG_DB. After dropping all three legacy main tables, the same probes created IDs `1039679` and `1002611`, and `/api/webhooks/events` still returned the new LOG_DB rows.
- Main D1 fell from `265,236,480` bytes before the Review drop to `217,976,832` after Review cleanup, then to `206,524,416` after the append-only log cleanup. Total reclaimed in this checkpoint is `58,712,064` bytes; current main headroom below 500 MB is about `293.48 MB`. LOG_DB is `12,836,864` bytes after migration.
- Stateful lanes were deliberately not moved: `marketplace_push_sync_queue` currently has `6,601 queued` and `980 processing`; `jobs` has one `running` row. They must be drained/reconciled or dual-written before any future database cutover. Terminal payload retention remains archive-first with R2 SHA readback and small explicit-ID batches.
- Canonical code: `review-database-core.js`, `operations-database-core.js`, Review/operations retention modules, and local schema files under `migrations/reviews-core` and `migrations/logs-core`. All direct Review and migrated-log callers were rerouted explicitly; queue/business callers still use main `DB`.
- Gates passed: dedicated routing tests, full Worker `npm test`, syntax, diff check, ECC hooks, deploy dry-run, production read/write/readback, source-table absence, public Product/Review API readback. UI and marketplace actions were unchanged, so mobile/tablet/desktop and marketplace endpoint checks are not applicable. Interactive credential login was not re-tested because the Chrome control connection failed before browser execution.
- Claude architecture review evidence: route `POST http://127.0.0.1:7096/api/open-provider-runtime`, account `account_16`, CDP `9516`, bundle `E:\shophuyvan-runtime\imageflow-review\20260806-d1-domain-split\claude-d1-domain-split-bundle.md`, response `E:\shophuyvan-runtime\imageflow-review\20260806-d1-domain-split\claude-response-d1-domain-split.json`; exact runtime closed after capture.

### 2026-08-05 - Audit/Logs moved to LOG_DB; heavy order-analytics payloads archived to R2

- Owner: operational Audit/Logs retention only. Order Core and Finance Core remain on main D1 `huyvan-analytics-db-cleanrepack-20260705`; no Order/Finance table, field ownership, calculation, endpoint, marketplace action or UI was split in this phase.
- Worker `huyvan-worker-api` version `a0856d36-b77f-4770-a47b-cf35d037e59c` now resolves `order_workflow_mutation_audit` strictly through `LOG_DB` (`huyvan-logs-db`). Missing `LOG_DB` fails the audit write without silently falling back to main D1. Audit retention also reads/deletes only through `LOG_DB` and archives only through `LOG_R2` (`huyvan-logs`).
- Before cutover, all `197,941` main-D1 audit rows were exported to `huyvan-logs/backups/order-audit-log-db/2026-08-05/pre-cutover/`, downloaded again and SHA-256 verified. The SQL backup is `182,345,621` bytes with SHA-256 `8D3675F4A16832E259EB874DE87B231692DD3636E9D6756D36BD1A48B0925AC1`. Its manifest was also uploaded/downloaded and hash-verified.
- To control D1 writes, only the meaningful historical audit states were seeded into LOG_DB: `2,601 applied` plus `1,527 blocked` (`4,128` rows) in nine batches of at most 500. The `193,813 skipped_no_change` rows remain recoverable from the full R2 SQL backup rather than being duplicated into another D1.
- Production cutover proof: after deploy, LOG_DB advanced beyond ID `365420` while main D1 remained frozen at ID `365420`. After this proof and backup re-verification, the legacy main-D1 audit table was dropped. A further natural write after the drop advanced LOG_DB to ID `365426`; current LOG_DB readback has `4,134` audit rows and main D1 has no `order_workflow_mutation_audit` table.
- `order_analytics.source_json` was the only active Order/Finance-adjacent payload lane compacted. All `11,452` eligible rows older than one day were processed in 23 batches of at most 500. Each original batch was uploaded to R2, downloaded, SHA-256 checked, recorded in `d1_retention_archive_checksums`, then compacted with compare-and-set/readback. LOG_DB reports 23 verified objects / 11,452 rows / `60,698,481` archived NDJSON bytes. The main rows retain Finance taxonomy, actual-income/refund/source markers and normalized Order/Finance columns; only duplicated formulas, item/payment detail and ADS calculation components were removed from `source_json`.
- Logical `source_json` bytes fell from `52,133,879` to `43,503,246` (`8,630,633` bytes removed). Dropping the much larger legacy audit table then reclaimed physical D1 pages: final main D1 is `258,359,296` bytes versus `371,007,488` immediately before the drop, a `112,648,192`-byte reduction. `PRAGMA optimize` ran and `PRAGMA quick_check` returned `ok`. LOG_DB is `2,400,256` bytes.
- Canonical implementation: `order-audit-database-core.js`, `verified-r2-archive-core.js`, `d1-retention-order-audit.js`, `d1-retention-core.js`, LOG_DB migration `migrations/logs-core/0001-order-audit-schema.sql`, and the guarded maintenance scripts under `scripts/d1-maintenance/`. Generic retention now requires R2 `get` plus SHA-256 readback before any source mutation.
- Gates passed: focused LOG_DB/audit/retention/order-workflow tests, full Worker `npm test`, syntax, changed-file size/encoding scan, deploy dry-run, production `/api/core/health` HTTP 200, LOG_DB natural-write readback, main-table absence readback and D1 integrity check. UI was not changed, so mobile/tablet/desktop verification is not applicable. Real credential login was not part of this phase.
- Marketplace endpoints: none checked or changed; no permission/token scope was needed and no Seller Center fallback was used.
- Claude architecture review evidence: canonical visible ImageFlow route `POST http://127.0.0.1:7096/api/open-provider-runtime`; account `account_16`; CDP `9516`; bundle `E:\shophuyvan-runtime\log-audit-split\20260805\claude-audit-log-r2-bundle.md`; response `E:\shophuyvan-runtime\log-audit-split\20260805\claude-response-audit-log-r2.md`. The exact runtime was closed after capture.

### 2026-08-05 - ADS Core isolated; legacy main-D1 ADS copy removed after verified backup

- Owner: ADS Core and operational-log retention. Production Worker `huyvan-worker-api` version `5b2c5db6-3a62-40d4-9a78-e08806fb039f` routes the 13 canonical ADS tables through dedicated APAC D1 `huyvan-ads-core-db` (`50c77c4f-2be5-4164-9d74-15b2a2c784cf`). Product, shop, order and finance remain on main D1 `huyvan-analytics-db-cleanrepack-20260705` (`43063e62-f7f6-441a-80f9-c9d154ce75c2`).
- Initial seed was archive-first. Source/target readback matched 59,152 rows before cutover: 12,533 action logs, 45,899 campaign snapshots, 659 hourly snapshots, 33 guard logs, 27 write capabilities, one automation setting and seven empty tables. Two natural pre-drop cycles at `13:16` and `13:46` wrote only to the ADS D1; main D1 remained at action ID `12533` while ADS D1 advanced to `12537`.
- Immediately before deletion, all 13 main-D1 ADS tables were exported again to `E:\shophuyvan-runtime\ads-core-split\20260805\pre-main-drop-final` and `huyvan-storage/backups/ads-core-split/20260805/pre-main-drop-final/`. Every R2 object was downloaded and SHA-256 matched its source. The 13 SQL files total `81,999,435` bytes; `ads_action_logs.sql` is `34,896,648` bytes with SHA-256 `466C761CB66D9467072D683FC4CE68D35775A796E0FC5AE95C823FDEB47FA044`, and `marketplace_ads_campaign_snapshots.sql` is `46,851,011` bytes with SHA-256 `00D0CBEAA7C84CE6403CD1137BE3F483B0626D65BB3E086E3CB6AA4525B20A35`.
- Caller audit used `rg` across Worker source and `E:\shophuyvan-python-automation\oms_python`. Every production ADS table access resolves through `resolveAdsDatabase`/`withAdsDatabaseRouting`; Python automation has no direct ADS-table caller. The main schema had no cross-table view or trigger reference. All 13 old ADS tables were then dropped one at a time, with absence and `size_after` checked after each table.
- Main D1 fell from `475,906,048` to `368,795,648` bytes during the table drops, releasing `107,110,400` bytes. Final post-cron measurement is `369,061,888` bytes (73.81%, `130,938,112` bytes below the 500 MB limit) with 133 non-ADS tables. Main D1 has zero canonical ADS tables; ADS D1 has all 13 tables, 12,539 action logs, 45,899 campaign snapshots and size `93,290,496` bytes.
- Cron audit found that an exception from `autoRefreshShopeeTokens()` could starve the independent ADS cron because both shared one outer `try`. `scheduled-step-core.js` now isolates that refresh failure while preserving refresh-before-ADS order. The first natural post-deploy cron completed at `14:31:05`, wrote action IDs `12538-12539` only to ADS D1, evaluated 200 campaigns, executed zero marketplace actions, skipped 200 and reported zero errors. Main D1 still had zero ADS tables after the run.
- The earlier operational cleanup remains active: 22,000 old `skipped_no_change` rows were removed only after full R2/SHA backup, and daily retention now handles at most ten 500-row batches older than 14 days with archive/readback/SHA verification before deletion. No order, customer, inventory, finance, active queue, account or ADS business row was lost.
- Gates passed: full Worker `npm test`, dedicated-ADS routing, scheduled-step isolation, retention-first scheduling and ADS-retention focused tests; syntax, file size, diff and ECC hooks. `/api/core/health` and `/api/ads/automation/last-run-summary` pass in production. A real credential login is still pending because no operator credential/session was available.
- No Shopee/Lazada/TikTok endpoint, permission, token scope or Seller Center fallback changed. UI was not changed, so mobile/tablet/desktop verification is not applicable.
- Claude architecture review evidence: canonical visible ImageFlow route `POST http://127.0.0.1:7096/api/open-provider-runtime`; account `account_16`; CDP `9516`; bundle `E:\shophuyvan-runtime\ads-core-split\20260805\claude-ads-core-split-bundle.md`; response `E:\shophuyvan-runtime\ads-core-split\20260805\claude-response-ads-core-split.md`. The runtime was closed after capture.

### 2026-08-04 - D1 Free-capacity recovery for login (production data cleanup; no deploy)

- Owner: operational log retention only. No Product/Warehouse, order, finance, customer, marketplace write, ADS campaign action, or UI source was changed.
- Production D1 `huyvan-analytics-db-cleanrepack-20260705` was `500,555,776` bytes (over the Free 500 MB limit) and the capacity monitor reported `blocked`. The worker health endpoint and login CORS preflight were reachable, but a successful login needs a D1 session write.
- Each source batch was backed up to `huyvan-logs` R2, downloaded again, and SHA-256 compared before its source mutation. Recovery scope: delete 1,500 historical `order_workflow_mutation_audit` `skipped_no_change` rows; delete 1,500 processed webhook rows older than 21 days; delete 2,500 terminal push-queue rows older than 14 days; and compact (not delete) payload/log fields for 1,000 terminal jobs older than 14 days. `huyvan-logs-db.d1_retention_archive_objects` readback has 13 recovery objects, 6,500 rows and 14,733,646 archived source bytes.
- Final D1 readback is `488,591,360` bytes (97.72%, 11,408,640 bytes remaining): monitor state is `critical`, no longer `blocked`. `GET /api/core/health` and the login `OPTIONS` request both returned `200`. Actual credential login must be verified manually in the operator browser.
- Remaining eligible historical log work: 214,762 `skipped_no_change`, 2,573 webhooks, 963 terminal push-queue rows, and 659 job payload/log rows. Do not run more than the Free daily D1 write allowance; continue only as archive-then-mutate batches.
- ADS audit only: `marketplace_ads_campaign_snapshots` still has 45,881 operational snapshot rows. 3,942 snapshot raw payloads (about 8.62 MB) are older than the 30-day raw-payload policy and are eligible for archive-then-compaction; their normalized snapshot rows should remain for dashboard history. `ads_action_logs` has 12,465 rows / about 25.7 MB payload, but no action log is yet eligible for its 90-day compaction policy. No ADS cleanup or marketplace ADS action was run in this recovery.
- Root-cause risk: `runD1RetentionMaintenance` is called only after several daily sync/rebuild tasks in `runDailyWarehouseJobs`; an earlier thrown task skips retention for that run. Retention archive records stopped after 2026-07-26, so this ordering is the leading recurrence risk; exact upstream exception was not retained. Preventive code change needs a separate tested/deployed scope.

### 2026-07-28 - Storefront keeps public URLs while selecting responsive layout (Pages deployed; production browser verified)

- Owner: website storefront static layer at `E:\WEB\website shop huy van\shophuyvan\apps\fe`. Product, category, price, stock and sales ranking still come only from the public Product/Warehouse Core catalog; no website D1 or marketplace write occurred.
- The customer entry router now loads the desktop/tablet/mobile document for the current viewport without replacing the customer URL. Direct legacy technical paths under `/new-ui/` redirect to their canonical public route. New live-named modules avoid stale static module cache after Pages deploy.
- Branding owner: `apps/fe/assets/brand/`. The generated banner visual is based on top-selling catalog product groups, and the runtime updates banner copy from the actual catalog. Placeholder brands and the brand filter are removed; category ranking uses actual `sold_count` totals.
- Pages deployment `https://fb9c6979.shophuyvan1.pages.dev` is live on `https://shophuyvan.vn`. Chrome verified the final production domain at `1366x900`, `820x1180`, and `390x844`: correct responsive mode, no horizontal overflow, canonical public URL, 41 clear customer-facing categories from 54 Core category IDs, and 110 catalog products. Generic `Khác` category groups and non-data-backed brand/other filters are hidden. Clicking category `101256` loaded 6 correct product cards; the two price inputs remain available and no brand filter is rendered.

### 2026-07-28 - Public website categories use stable Product Core IDs (deployed; three breakpoint verification passed)

- Owner: Product/Warehouse Core public catalog. Compact public product cards now expose `category_id` alongside the existing category name and stable `category_slug`; a website filter must compare the exact ID and never infer a category from a product title.
- Storefront readback has 110 published products and 54 resolved category IDs. The website runtime only renders IDs that have a real category name, links to `/category.html?c=<category_id>`, and removes all placeholder brand labels/filters rather than hiding them.
- Worker `huyvan-worker-api` version `0304192d-6134-4143-ba7b-ee58df6e9429` is live. Storefront Pages latest preview is `https://3e7870fe.shophuyvan1.pages.dev`; the custom domain `https://shophuyvan.vn` read back runtime `20260728.12`.
- Real production interaction: at desktop `1366x900`, tablet `820x1180`, and mobile `390x844`, selecting category `100438` returned only product `K256`; no card brand or brand filter remains and document widths were `1351/1366`, `820/820`, and `390/390`.
- Marketplace endpoint status: the official Shopee `Product.get_category` dictionary path was added in explicit `categories_only` mode and is safe from listing, price, stock, or publication writes. The live request did not select an API shop because the currently bound Worker D1 lacks the Shop Capability table; no Seller Center fallback was used. This does not block the published website category read-model already present in Product Core.

### 2026-07-27 - SKU editor adds invoice cost and real cost (deployed; visual production check pending sign-in)

- Owner: Product/Warehouse Core. The SKU editor now carries three distinct monetary fields per SKU: `sale_price` (Giá bán), `cost_invoice` (Giá hóa đơn), and `cost_real` (Giá vốn thực). Missing values remain `null`; a real `0` is preserved and no cost is inferred from a selling price.
- `GET /api/products/card-editor?sku=` now reads both cost fields from Product Master. Versioned `preview` and explicit `confirm` validate and persist each field independently; preview reports separate `price_changes`, `invoice_cost_changes`, and `real_cost_changes` so one edit cannot overwrite or masquerade as another.
- The dark price/stock editor table is now ordered `Sản phẩm | Tồn chính | Tồn phụ | Giá bán | Giá hóa đơn | Giá vốn thực | Cảnh báo tồn | SKU`. Both cost fields are editable. The desktop dialog is widened to 1440px and the table to 1300px; tablet keeps deliberate horizontal table scrolling and mobile continues to use labelled SKU cards.
- Production readback for real SKU `1_BO_NHONG_DIEN_K269` returns `sale_price=50000`, `cost_invoice=20000`, and `cost_real=25000`, matching the Product Master list source. A production preview that changed only `cost_invoice` reported only `invoice_cost_changes`; confirm was deliberately not invoked, so no test write occurred.
- Gates passed: focused Product Core and UI-contract TDD scripts, full Worker `npm test`, root UI guard test, JavaScript syntax, UTF-8 scope scan, whitespace and changed-file-size checks, and ECC before/after-edit hooks. Worker `huyvan-worker-api` version `5eff8306-3fdc-4ac7-b412-87ba11c07e50` and static Worker version `9866f71f-fe62-4cac-a8d8-1c792f1cbac1` are live.
- Endpoint: no Shopee or other marketplace price/stock endpoint was called. This is an internal Product/Warehouse editor capability only; `marketplace_action` returned `none`.
- Claude UI/code review evidence: canonical visible ImageFlow route `POST http://127.0.0.1:7096/api/open-provider-runtime`; account `account_21`; CDP `9521`; bundle `E:\shophuyvan-runtime\shipxanh-reference\20260727-sku-cost-columns\claude-sku-cost-columns-bundle.txt`; supplied screenshot `codex-clipboard-a0504532-c635-4d1c-a81a-c58658777c61.png`; response `E:\shophuyvan-runtime\shipxanh-reference\20260727-sku-cost-columns\claude-response.md`. The exact Claude runtime was closed after capture.
- Real visual verification of the newly deployed fields at desktop/tablet/mobile remains open: the existing authenticated ShopHuyVan page lost its session after the cache-refresh reload. The page was retained at the sign-in screen for the operator; no claim of three-breakpoint visual pass is made until a manual sign-in is available.

### 2026-07-27 - Shopee API price pull into Product/Warehouse Core (Worker deployed; UI login check pending)

- Owner: Product/Warehouse Core. `apps/worker-api/src/core/products/shopee-price-sync-core.js` receives only `product_variations` that are `MAPPED`, Shopee, and belong to a fresh `api_active` shop capability. It does not create SKUs, use `khogiadungcona` as fallback, or send any price/stock/listing write to Shopee.
- During the existing `POST /api/products/sync-api-products` pull, each synced Shopee page now backwrites selected current price to `products.sale_price` and records `sale_price_source_platform`, `sale_price_source_shop`, `sale_price_source_updated_at`, and `sale_price_synced_at`. Promotion price is used only when it is positive; `null` remains missing and a source zero is not coerced to missing.
- Live Open Platform pull completed for every page of `chihuy1984` (211 listings), `chihuy2309` (196), and `phambich2312` (175), with `includeOutOfStock=true`. Production D1 readback: 201 Product Master SKU rows carry `sale_price_source_platform=shopee` (186 positive values); `1 BỊCH DIỆT GIÁN K154` now reads `15,000` from Shopee and the list API returns `price_min=price_max=15000`.
- Product list readback is now 158/193 cards with a stored price (157 positive and one real zero). The remaining 35 cards are deliberately still missing rather than fabricated: 33 have no API-Shop mapped variation and two Combos have incomplete component pricing. The nine remaining mapped-but-unpriced Warehouse rows belong only to `khogiadungcona` and stay excluded by the API-source guard.
- Endpoint checked/used: Shopee Open Platform product pull already owned by `apps/worker-api/src/routes/api-sync/shopee/products/sync.js` (`/api/v2/product/get_item_list`, `/api/v2/product/get_item_base_info`, `/api/v2/product/get_model_list`; plus catalog metadata endpoints). No permission or token error remained in the last per-shop page pull. Fallback: none for the three API shops; no price is inferred from the non-API shop.
- Claude review used the canonical visible ImageFlow lane: `POST http://127.0.0.1:7096/api/open-provider-runtime`, account `account_16`, CDP `9516`, bundle `E:\shophuyvan-runtime\shipxanh-reference\20260727-shopee-price-core\claude-shopee-price-core-bundle.txt`, screenshot `codex-clipboard-3a5a4da8-fb64-4eb0-b060-29a34b832560.png`, response artifact `E:\shophuyvan-runtime\shipxanh-reference\20260727-shopee-price-core\claude-response-account16.md`. The exact Claude tab was closed after capture.
- Gates: focused price-Core test and the complete Worker `npm test` suite passed before deploy. Worker `huyvan-worker-api` version `ef3a4345-0177-4da2-8d8c-29644b549f17` is live. UI source was unchanged; production list API readback passed. Real dark-product-list checks at desktop/tablet/mobile remain pending because the required `shophuyvan-test` Chrome session is currently at the login page and needs a manual sign-in.

### 2026-07-27 - Product Master deep-parity correction (deployed and production-verified)

- Owner: Product/Warehouse Core. This correction expands the in-list editor and the price/stock panel; no marketplace endpoint, Seller Center fallback, listing publish, price push, or stock push is included.
- New internal media capability: `POST /api/products/card-editor/media` accepts up to eight JPEG/PNG/WebP files from the operator computer (5MB each) into the existing `STORAGE` binding. Upload/delete require a logged-in non-reviewer admin; `GET` serves only the controlled `product-master/v1/media/` prefix; `DELETE` removes an unconfirmed temporary upload. Product forms no longer render image URL paste inputs.
- SKU rows now carry `original_sku` plus an editable SKU. Preview reports each rename. Confirm updates the current Product Master row, parent-child links, live `product_variations.internal_sku`, `sku_alias`, and current Combo components in the same D1 batch. Historical stock/order records are intentionally preserved as historical evidence.
- Combo read/create now returns detailed component data from Product/Warehouse Core (price, invoice cost, real cost, available stock, and image). When no manual Combo price is stored, the list derives price from component SKU prices; cost and stock remain Core-derived and preserve `null` when incomplete.
- Product list, drawer, inventory panel, and Combo creation use dark `#06111f` / `#0a192b` surfaces. Desktop drawer is 920px; desktop inventory panel is 1180px with a 356px product-name column and a 220px editable SKU field. Tablet and mobile retain dedicated CSS lanes; mobile uses full-height panels and SKU cards.
- Claude review evidence: canonical visible route `POST http://127.0.0.1:7096/api/open-provider-runtime`; account `account_18`; CDP `9518`; bundle `E:\shophuyvan-runtime\shipxanh-reference\20260727-sku-deep-parity\claude-sku-deep-parity-bundle.txt`; supplied screenshots are the four 2026-07-27 Product Master captures; response artifact `E:\shophuyvan-runtime\shipxanh-reference\20260727-sku-deep-parity\claude-response-account18.png`. The exact Claude runtime was closed after capture.
- Production: Worker `huyvan-worker-api` version `393b51f8-105a-4135-92fd-e2c75153841b`; final static Worker `c3d87c96-7ed7-49f6-afbd-d44b42012f35`. `manual_internal_stock_edit_enabled` is enabled for internal Product/Warehouse editing; no marketplace price/stock/listing write was invoked.
- Real Chrome verification passed at desktop `1366x900`, tablet `820x1180`, and mobile `390x844`: all three have dark surfaces and no page overflow. Desktop confirmed the 920px product drawer, controlled PC-image picker, 1180px price/stock dialog, editable 220px SKU control, and full product-name column. A preview changed price from missing to `30,000` and renamed one SKU, then was discarded; no product write occurred. Combo preview exposed one component's price/cost/stock, then was closed without confirmation. No console error was recorded. Evidence: `E:\shophuyvan-runtime\ui-verification\sku-deep-parity-20260727`.
- Legacy conflict cleanup: `sku.html` no longer loads the six Website Publication CSS/JS resources or its competing generic product click handler. The Website Publication source files remain untouched for a later dedicated-route decision; no file was deleted.
- Local gates passed: full `npm test`, focused Core/UI contracts, syntax, UTF-8 scope scan, whitespace check, changed-file size check, and ECC pre/post edit hooks. No marketplace endpoint was checked or called because this internal Product/Warehouse capability has no marketplace action.

### 2026-07-27 - In-list product editor and price/stock panel (deployed)

- Owner: Product/Warehouse Core. `GET /api/products/card-editor?sku=` returns one Product Master root and its current SKU rows; `POST /api/products/card-editor/preview` then `POST /api/products/card-editor/confirm` validate a versioned preview token and require `confirmed: true`. Confirm writes only internal Product/Warehouse fields. It never publishes, maps, or pushes price/stock to a marketplace.
- This earlier card-action checkpoint is superseded by the deep-parity correction above. The active editor uses PC image upload rather than gallery URLs, an editable SKU field, and the widened dark panels.
- Internal stock replacement is owned by `apps/worker-api/src/core/inventory/stock-adjustment-core.js`. It preserves both `stock_main` and `stock_sub`, records the internal ledger, respects `manual_internal_stock_edit_enabled`, and never turns missing values into zero. The current production setting enables internal stock editing; no marketplace write is included.
- Claude UI/code review evidence: runtime route `POST http://127.0.0.1:7096/api/open-provider-runtime`; account `account_16`; CDP `9516`; bundle `E:\shophuyvan-runtime\shipxanh-reference\20260727-sku-card-actions\claude-card-actions-code-bundle.txt`; supplied screenshots `codex-clipboard-781d8891-d4f0-4caf-b492-1269b2134c2e.png`, `codex-clipboard-d103fe95-63d7-4d4b-bb21-86d6d0035703.png`, and `codex-clipboard-7e70e0b1-54d5-444f-96b7-b783fd488d68.png`; response artifact `E:\shophuyvan-runtime\shipxanh-reference\20260727-sku-card-actions\claude-card-actions-response-account16.png`. The exact visible runtime was closed after capture.
- Source gates passed: new card-editor and stock-replacement TDD scripts, manual-product and list read-model regression scripts, full Worker suite, UI design-system smoke test, JavaScript syntax checks, changed-file UTF-8 scan, whitespace check, size check, and ECC hooks. Production preview readback succeeded for real SKU `1 BỊCH DIỆT GIÁN K154` and returned one metadata change, a confirmation token, and `marketplace_action: none`; confirmation was deliberately not invoked.
- Production: API Worker `2ab12066-60c9-4bf5-bfb2-f1f23ca37cc1`; final static Worker `a0cf6620-6389-4544-9327-e1172eb3fd23`. Real Chrome checks after the final cache refresh passed at desktop `1366x900` (548px right drawer), tablet `820x1180` (738px centered panel), and mobile `390x844` (full-height drawer/panel). Both actions stayed on the list route, no horizontal overflow or console errors appeared, and evidence is in `E:\shophuyvan-runtime\ui-verification\sku-card-actions-20260727`.

### 2026-07-26 - ShipXanh-style Product List and Combo Create (deployed)

- Owner: Product/Warehouse Core. The replacement list route is `GET /api/products/list`; it is read-only, returns grouped product cards, counts, pagination, normalized `status`, sale-price range, and combo cost/stock. It preserves numeric `0` and keeps missing values as `null`.
- The new operator list is `/pages/sku.html`, owned by `apps/fe/js/admin/sku-list/*` and split CSS lanes `apps/fe/css/sku-list/{sku-list-base,sku-list-desktop,sku-list-tablet,sku-list-mobile}.css`. Its create menu matches the three ShipXanh choices: manual, Combo, and import from a connected marketplace shop.
- New Combo create routes are `POST /api/products/manual-combo/preview` then `POST /api/products/manual-combo/confirm`. Confirm requires `confirmed: true`, checks every component in Product Master, prohibits self-reference/nested Combos, and writes only the internal Combo record with `combo_items`; no marketplace write, listing publish, price push, stock push, mapping, or browser fallback is included.
- Legacy list-only UI files removed after `rg` caller audit: `sku-bulk.js`, `sku-modals.js`, `sku-main.js`, `sku-inline-1.js`, and the old `apps/fe/css/sku/{sku,sku-desktop,sku-mobile,stock-list-final,mobile-final,product-actions,workspace-compact}.css`. `sku-core.js` and `sku-form.js` remain because `product-detail.html` still loads them.
- Claude UI/code review evidence: canonical visible ImageFlow Claude route `POST http://127.0.0.1:7096/api/open-provider-runtime`; account `account_25`; CDP `9525`; bundle `E:\shophuyvan-runtime\shipxanh-reference\20260726-sku-rebuild\claude-sku-rebuild-brief.txt`; screenshots and response artifact in `E:\shophuyvan-runtime\shipxanh-reference\20260726-sku-rebuild`.
- Source gates passed: full Worker suite, new SKU read-model test, manual Combo validation test, SKU UI contract, Website Publication contract, UI design-system guard, UTF-8 changed-file scan, diff whitespace, size check, and ECC post-edit/final scans.
- Production: API Worker `6e4a3967-c49e-49b8-84c8-6ec774d90f76`; final static Worker `93758876-5e2b-40db-b9bd-d739cddd78e5`. `GET /api/products/list` read back `193` product cards (`130` active, `6` low stock, `57` out of stock, `0` hidden). A `manual-combo/preview` call with two real component SKUs returned `warehouse_action=create_internal_combo` and `marketplace_action=none`; the confirm route was intentionally not called.
- Real logged-in Chrome verification passed after final deploy. At desktop `1366x900` the list loaded 20 cards in four columns with no page overflow; at tablet `820x1180` it used two columns; at mobile `390x844` it used one card column without horizontal scroll. The creation menu exposed manual/Combo/marketplace-import, search narrowed live cards, the out-of-stock tab read a true `is-out_of_stock` card, select-many enabled the bulk dialog without executing a write, and the manual/Combo create pages both had their separate responsive layout. Combo creation passed desktop and mobile checks; its mobile confirmation action is visible, fixed to the bottom, and does not cover the form.

### 2026-07-26 - Manual Product Create Core (deployed)

- Owner: Product/Warehouse Core. The new internal-only creation path is `POST /api/products/manual-create/preview` followed by `POST /api/products/manual-create/confirm`; the latter requires an explicit `confirmed: true` and writes the parent plus every SKU in one D1 batch.
- New Product Master fields are `tags_json`, `weight_g`, `length_cm`, `width_cm`, `height_cm`, `sale_price`, and `variant_groups_json`. Optional fields preserve `null`; no missing numeric value is converted to `0`. Existing `min_stock` is now supplied per SKU rather than duplicated in a separate source.
- New UI is `/pages/product-create.html`. The SKU list’s create action uses it, while `product-detail.html` remains an edit-only compatibility route and redirects no-SKU creation attempts. CSS has independently loaded base/desktop/tablet/mobile lanes.
- No marketplace route, listing draft, price/stock push, `product_variations` mapping, or `sku_alias` write is used. This phase creates internal Product Master rows only.
- Source validation passed: focused TDD core test, root UI design guard, full Worker test suite, JavaScript syntax checks, diff whitespace, UTF-8 markers, and new-file size checks.
- Production: API Worker `b63d6952-53e5-4879-8b84-f031e0231bf0`; static Worker final version `b6649512-c87d-4e9b-b27f-18a02792793a`. The production preview endpoint returned `status=ok`, one SKU, `warehouse_action=create_internal_product`, and `marketplace_action=none`; the confirm endpoint was intentionally not pressed, so no test product was written to D1.
- Browser verification passed on the real logged-in page at desktop `1366x900`, tablet `820x1180`, and mobile `390x844`. Body width remained within the viewport at all three sizes, the preview dialog correctly stated that no marketplace action is included, and the page had no console errors. A mobile sticky-action overlay was found during the first production pass, corrected with `top:auto`, redeployed, and rechecked: the final mobile action is `59px` high at the bottom instead of covering the form. Screenshots are in `E:\shophuyvan-runtime\ui-verification\product-create-20260726`.
- Claude UI/code review was completed through the canonical visible ImageFlow lane: `POST http://127.0.0.1:7096/api/open-provider-runtime`, account `account_21`, CDP `9521`, source/brief bundle and live ShipXanh/current screenshots in `E:\shophuyvan-runtime\shipxanh-reference\20260726-product-create`, response artifact `claude-product-create-analysis.md`.

### 2026-07-26 - ShipXanh inventory-control port deployed

- Owner: Warehouse/Product Core. New internal adjustment ledger is `stock_adjustments`; it is append-only and separate from order-centric `inventory_movements`.
- New API routes: preview/confirm bulk internal stock, adjustment history, low-stock read model, and per-SKU `min_stock` update. Marketplace stock write remains disabled and is not part of this feature.
- New UI: `/pages/inventory-control.html?view=bulk|history|warning`; the sidebar also routes `Tất cả sản phẩm` to the existing SKU page. Desktop, tablet, and mobile CSS/template lanes are separate.
- Validation passed: stock adjustment unit script, JavaScript syntax checks, Worker test suite, UI design-system smoke test, diff whitespace check, and changed-file mojibake scan.
- Production: Worker `huyvan-worker-api` version `8f9fc575-0591-4aa3-8fad-43c971ca79c8`; static UI version `699c8c21-52e5-489f-943b-26d717752fad`. Production APIs read back low-stock and empty adjustment history; bulk preview returns 87 matching SKUs and renders before/after stock without applying it.
- Browser verification: desktop `1366x900`, tablet `820x1180`, and mobile `390x844` all use their respective layout/template lane with no horizontal overflow. History keeps `Tất cả` and `Đồng bộ chưa thành công` filters visible when empty; the low-stock screen reads live rows and renders its mobile card layout. Confirm/live adjustment was intentionally not pressed: `manual_internal_stock_edit_enabled` remains the Core gate, so this release does not change stock without an explicit operator confirmation.
- Follow-up parity correction deployed after live ShipXanh comparison: Worker `b3654f0f-f1fa-44b6-9a10-420d58dbdce8`; static Worker `3eba68d3-b334-4a94-a6bc-c112b99785ed`. `GET /api/inventory/low-stock` now returns fresh paged/read-only rows (`94` warning SKUs; UI uses `25` per page with search), and the page uses fresh-request parameters plus API `Cache-Control: no-store` so an old one-row response cannot remain visible.
- `GET /api/inventory/adjustments` now reads the two existing Warehouse ledgers only: manual `stock_adjustments` plus order-owned `inventory_movements`. It returned `50` real order movements in production, with order code and the business label `Trừ tồn theo đơn hàng`; unknown post-movement stock remains `null` and is shown honestly as `—`, never converted to `0`. No marketplace endpoint, Seller Center fallback, or stock write was used.
- Production browser pass: warning screen shows `94 SKU cần chú ý` and `1–25 / 94`; history shows `50` movements. Desktop `1366x900`, tablet `820x1180`, and mobile `390x844` have no page overflow; warning uses table/tablet-scroll/mobile-card lanes, and bulk keeps separate desktop/tablet/mobile templates. Sidebar activation now marks exactly one of `Sửa hàng loạt`, `Lịch sử trừ tồn`, or `Cảnh báo hết hàng` according to `view`.
- Claude UI/code audit used canonical visible ImageFlow lane `POST http://127.0.0.1:7096/api/open-provider-runtime`, account `account_20`, CDP `9520`, bundle `E:\shophuyvan-runtime\shipxanh-reference\20260726-inventory\parallel-audit\claude-parallel-audit-brief.txt`, six live comparison screenshots, and response `E:\shophuyvan-runtime\shipxanh-reference\20260726-inventory\parallel-audit\claude-response-account20-parallel-audit.md`. Runtime was closed after capture. Production screenshots are in `E:\shophuyvan-runtime\ui-verification\inventory-parity-20260726`.

- Product Update listing-level corrective pass on `2026-07-26` is ready for
  static deployment. This corrects the mistaken SKU-oriented workspace shown
  in the operator screenshot: Product/Warehouse Core remains the source
  owner, while this screen now groups synchronized variation rows by
  `platform_item_id`, then `item_id`, then `product_id`. A row with no stable
  listing identifier is deliberately kept separate rather than being grouped
  with an unrelated product.
  - The workspace is now a compact listing table: image, product title,
    optional variation count, the fixed scope `Ảnh · Tên sản phẩm · Mô tả`,
    and one labelled `Sửa nội dung` action. It no longer renders or edits SKU
    code, variation name, price, stock, timestamps, selection checkboxes,
    preview, or batch-save controls. The content drawer continues to edit
    only title, images, and description, and labels a multi-variation listing
    honestly without exposing an internal source label.
  - Removed the obsolete `updateVariation()` helper and its stale Product
    Update state/actions from Shop Management. The shared
    `/api/sync-variations/edit` endpoint remains intentionally because the
    separate admin-variation screen still owns and calls it; Bulk Price also
    retains its independent price/stock controls.
  - The shared Shop Management workspace now uses up to `1600px` of the
    available desktop width instead of the narrow `1040px`/`1180px` caps.
    The content drawer is full-width on mobile and Product Update becomes a
    labelled card list with a full-width primary action below `600px`.
  - Claude UI review was completed through the canonical visible ImageFlow
    lane: `POST http://127.0.0.1:7096/api/open-provider-runtime`, account
    `account_25`, CDP `9525`, bundle
    `E:\shophuyvan-runtime\claude-review\20260726-product-content-listing-correction\product-content-listing-correction-review-bundle.txt`, supplied
    screenshots `codex-clipboard-33f6141e-08aa-4aa5-9352-f7713cf11d58.png`
    and `codex-clipboard-01f2a2b2-50c4-48cc-a96b-00984323d201.png`, and
    response artifact
    `E:\shophuyvan-runtime\claude-review\20260726-product-content-listing-correction\claude-response-product-content-listing-correction.md`.
    Claude approved conditionally on one listing key, no hidden SKU controls,
    usable desktop width, and mobile card/drawer behavior; those conditions
    are implemented. The exact review runtime was closed after capture.
  - Source gates pass: `node --check` for changed Shop Management modules,
    `scripts/test-shop-management-ui.mjs`,
    `scripts/test-shop-product-content-editor.mjs`, and the UI design-system
    smoke test. UTF-8, changed-file size, legacy caller, and diff checks pass.
  - Static FE is deployed as Worker version
    `c8893d1c-cf41-44c7-aac9-a408784e3dff`. Production page and revised assets
    read back successfully. The initial `820px` tablet check caught a real
    clipped action column caused by the generic workflow table minimum width;
    the generic rule now excludes `.sm-listing-table`, and the final tablet
    readback reports a `721px` table, visible action, no page overflow, and a
    deliberately hidden scope column.
  - Real logged-in Chrome verification passed after the final deploy:
    desktop `1366x900` has a `1047px` workspace, three listing-only headers,
    no Product Update SKU controls, and no page overflow; tablet `820x1180`
    keeps every `Sửa nội dung` action visible; mobile `390x844` renders card
    rows, a visible full-card action, no horizontal page overflow, and a
    title/image/description drawer. The drawer opened for the real Shopee
    item `8560918853`, showed nine source images, one product-title field and
    one description field, then was closed without saving. The final tab had
    no console errors. No marketplace or draft write is part of this check.

- Product Content Editor drawer implementation on `2026-07-26` is deployed:
  Worker version `8c6dcbc9-e057-4d84-b3e0-c05b95d37686` and static Worker
  version `c47d181f-03f2-41a2-aa11-55ddcc447f16`. Product/Warehouse Core remains the
  source owner: the drawer reads `marketplace_product_knowledge` first and
  falls back to the synchronized variation record only when knowledge is not
  available. Operator edits are stored as an internal R2 draft under
  `product-content-drafts/v1/`; no D1 metadata row and no marketplace
  write is made in this phase.
  - Routes: `GET /api/products/marketplace-content`, `POST
    /api/products/marketplace-content/draft`, and the constrained R2 image
    reader `GET /api/products/marketplace-content/image`.
  - The Product Update workspace now opens a separate right-side editor from
    each product row: image gallery (JPEG/PNG/WEBP, max 5 MB each, max 9),
    title, and plain-text description. New files are previewed locally and
    only uploaded to R2 after the operator selects `Lưu nháp nội bộ`.
    Closing with unsaved changes requires a clear choice.
  - Claude UI review used the canonical visible ImageFlow lane:
    `POST http://127.0.0.1:7096/api/open-provider-runtime`, account
    `account_17`, CDP `9517`, bundle
    `E:\shophuyvan-runtime\claude-review\20260726-product-content-editor\product-content-editor-review-bundle.txt`,
    screenshot
    `C:\Users\Admin\AppData\Local\Temp\codex-clipboard-ee02fc89-20b6-4eca-a6a6-a20bfa9296a3.png`,
    and response artifact
    `E:\shophuyvan-runtime\claude-review\20260726-product-content-editor\claude-response-product-content-editor.md`.
    The exact review runtime was closed after the response was captured.
  - Source gates pass: `node --check`,
    `scripts/test-shop-product-content-editor.mjs`,
    `scripts/test-shop-management-ui.mjs`, and the UI design-system smoke
    test. Production readback returned HTTP 200 for the page, editor
    JavaScript, editor CSS, and a real API-backed Shopee item
    `8560918853` from `chihuy2309`: source title and nine images loaded
    from Product Core with no draft overlay. The safe empty-title POST was
    rejected with HTTP 400 and made no R2 write.
  - Browser visual verification remains open: the user-confirmed Profile 4
    session is active but the currently connected browser control channel did
    not respond; the separate project verification profile redirected to
    login and was closed without attempting credentials. Do not mark the UI
    responsive check complete until Profile 4 is reconnectable and the drawer
    has been opened at desktop, tablet, and mobile widths.

- Shop Management separation corrective pass on `2026-07-26` is prepared for
  static deployment. Core ownership remains unchanged: Shop Capability Core
  supplies the read model, Product/Warehouse Core owns SKU and product writes,
  and the UI only selects a route or renders the Core response.
  - The four sidebar routes are now independently rendered: `#shop-list` is
    the only monitor/configuration screen; `#shop-link-sku` is a Link SKU shop
    picker; `#shop-update-products` is a Product Update shop picker; and
    `#shop-bulk-price` still mounts its own bulk-price workspace directly.
    Link and update picker actions navigate to their own deep workspace using
    the selected platform and Shop Core identity.
  - Removed the runtime `legacyRow()` fallback and its non-list
    `configurationCell()` path. This eliminates the former bug where both
    picker routes showed `Cấu hình`. Picker screens keep a read-only inventory
    sync state to match the ShipXanh reference, but do not expose sync setup;
    configuration/OAuth remains exclusively in the shop list.
  - CSS ownership was split from the former 38,379-byte monolith into
    `shop-management.css` (21,038 bytes: shared detail, drawer and bulk
    primitives) and `shop-management-workflows.css` (23,280 bytes: dark
    ShopXanh-style listing/picker, colour tokens and responsive rules). Both
    are below the 30KB limit. The new picker actions are blue for SKU linking
    and green for product updates; inactive/loading states remain text-labelled
    and distinct from real values.
  - Legacy caller audit found no runtime reference to `legacyRow`,
    `shop-api-template.js`, `shop-list-view.js`, or `shop-list.css` in
    `apps`, `scripts`, `docs`, `AGENTS.md`, or the executable Python
    automation paths (`oms_python`, `docs`, `main.py`). The deleted
    `shop-api-template.js` has no loaded-page caller. The broad profile/cache
    scan is intentionally excluded because it contains browser artefacts, not
    production source.
  - Claude review evidence: canonical route
    `POST http://127.0.0.1:7096/api/open-provider-runtime`, account
    `account_17`, CDP `9517`, bundle
    `E:\shophuyvan-runtime\claude-review\20260726-shop-management-separate-workflows\shop-management-separate-workflows-review-bundle.txt`,
    three supplied ShipXanh/ShopHuyVan screenshots, and response artifact
    `E:\shophuyvan-runtime\claude-review\20260726-shop-management-separate-workflows\claude-response-shop-management-separate-workflows.md`.
    The exact Claude runtime was closed after response capture.
  - Source gates pass: `node --check` for listing; Shop Management UI,
    sync-settings Core/route and design-system tests; UTF-8, file-size and
    `git diff --check` scans pass for this scope.
  - Static FE release is Worker version
    `a42231f7-4c3d-4326-8a0e-4d4785b6ddfe`. Production asset readback returned
    HTTP 200 for the page, listing script, base stylesheet and workflow
    stylesheet, including their new cache versions/ownership markers.
  - Real browser verification used the user-confirmed Chrome Profile 4 tab.
    `#shop-link-sku` rendered six `Liên kết SKU` actions and no configuration
    action; opening the `shophuyvan.vn` row reached its deep SKU workspace.
    `#shop-update-products` rendered six `Cập nhật sản phẩm` actions and its
    same-row action reached the independent update workspace. `#shop-list`
    retained API status, order/inventory sync and configuration controls;
    `#shop-bulk-price` mounted its independent selection/preview workspace.
    No write or marketplace action was invoked.
  - Responsive production check passed at desktop `1366x900` (table, no page
    overflow), tablet `820x1180` (STT hidden in picker, table-only horizontal
    scroll) and mobile `390x844` (card list, full-width labelled action, no
    page overflow). The reloaded Profile 4 tab reported no browser console
    errors and was returned to `#shop-link-sku` at its normal viewport.

- Shop sync configuration corrective pass on `2026-07-26` is deployed and
  verified for read/render behavior; no real configuration save has been made
  because choosing a shop schedule remains an operator decision. Core owner:
  `apps/worker-api/src/core/marketplace/shop-sync-settings-core.js`.
  - Operator intent and layout: the primary action is `Cấu hình` on an
    API-active shop. Desktop now separates `API`, `Đồng bộ đơn hàng`,
    `Đồng bộ tồn kho`, and `Cấu hình`; mobile uses an ordered card with the
    same two sync states and one full-width configuration action. The drawer
    only enables saving when an actual setting changed, then requires its own
    confirmation before the write request.
  - Truthful read-model: order sync for API-active Shopee/Lazada defaults to
    `enabled_inherited` because the existing five-minute Worker job already
    pulls orders and refreshes order status. Inventory defaults to
    `disabled_default`; it is not displayed as active and is not scheduled
    until a permitted operator explicitly saves it as enabled. Manual or
    browser-reference shops are `not_applicable` in both the Core response and
    the UI.
  - Write route: `POST /api/shops/sync-settings` resolves the target through
    Shop Capability Core, requires `orders.sync` for order changes and
    `products.write` for inventory changes, validates boolean input, and saves
    the per-shop state in the existing `app_config` Core store under
    `shop_sync_settings_v1`. It never creates a D1 table from the list/read
    path. The frontend never builds an OAuth URL or infers an API capability.
    The scheduler reads the same Core
    settings and invokes the existing API order/status handlers per enabled
    shop; it invokes `syncApiProducts` only for an explicitly enabled,
    API-capable inventory shop. No Seller Center/browser fallback or
    marketplace live-write was added.
  - Endpoint status: Shopee/Lazada use existing API handlers; TikTok and the
    manual Shopee reference remain non-API. There is no new marketplace
    endpoint requirement. No configuration was saved during implementation,
    so no current shop schedule was changed.
  - Claude review evidence: canonical route
    `POST http://127.0.0.1:7096/api/open-provider-runtime`, account
    `account_5`, CDP `9505`, bundle
    `E:\shophuyvan-runtime\claude-review\20260726-shop-sync-settings\shop-sync-settings-review-bundle.txt`,
    screenshot
    `C:\Users\Admin\AppData\Local\Temp\codex-clipboard-b25a9cad-9906-47ec-8748-417d3365726d.png`,
    response artifact
    `E:\shophuyvan-runtime\claude-review\20260726-shop-sync-settings\claude-response-shop-sync-settings.md`.
    The exact runtime was closed after response capture.
  - Production correction: initial Worker release
    `b78c6876-b928-4d97-822b-4addd191c120` exposed an actual D1 capacity issue:
    its new-table migration made `GET /api/core/shops` return `D1_ERROR:
    Exceeded maximum DB size`. No user data was deleted. The replacement no
    longer creates `shop_sync_settings`; its read path safely uses the existing
    configuration store and a first write returns a clear no-change error if
    D1 capacity still prevents saving. No shop schedule was changed.
  - Replacement releases are Worker `8187a0d8-b83f-4282-8b16-1c19b8e9cb86` and
    static FE `aeb465b3-82be-4211-abfa-5b338774bfaa`. Production readback across
    `/api/core/shops?platform=shopee|tiktok|lazada` returns all six shops with
    both sync states: four API shops are order `enabled_inherited` / inventory
    `disabled_default`, and the TikTok/manual Shopee rows are
    `not_applicable`. The protected write route responds `403` without an
    authenticated permission; it did not fall through to a D1 error.
  - Desktop `1366x900`, tablet `820x1180`, and mobile `390x844` were checked
    in the user-confirmed Profile 4 ShopHuyVan session. Desktop exposes the
    six distinct columns and four `Cấu hình` buttons; opening then closing a
    drawer made no write. Tablet keeps horizontal scrolling inside the table,
    and mobile shows six cards with labelled order/inventory rows and no page
    overflow. Reloaded-page console/error monitoring reported no runtime or
    failed-network error for this UI flow.
  - Capacity checkpoint after full user-approved safe retention: D1 was
    `499,998,720` bytes before the pass and is `478,429,184` bytes after it.
    Every eligible historical raw/log lane was archived to the separate
    `huyvan-logs` R2 bucket and byte-compared by readback before any source
    mutation. This deleted `3,528` historical
    `marketplace_webhook_events` and `2,500` terminal
    `marketplace_push_sync_queue` rows. It compacted, without deleting their
    normalized operational rows, `7,352` ADS snapshot raw payloads and `2,921`
    terminal job payload/log fields. The separate `huyvan-logs-db`
    `d1_retention_archive_objects` readback contains 38 archive objects,
    16,301 rows, and `44,652,081` archived bytes. Final D1 readback returned
    zero remaining eligible webhook rows, terminal push rows, ADS raw payloads,
    and terminal job payload/logs. No active shop, Core order, account,
    warehouse, or sync configuration record was deleted or changed. A real
    schedule write is still not attempted because it needs an explicit
    operator setting choice; the capacity gate was reclaimed rather than
    bypassed.
  - Tests before replacement deployment: `test-shop-sync-settings-core`,
    `test-shop-sync-settings-route`, `test-shop-management-ui`, all changed
    JavaScript syntax checks, and the existing `apps/worker-api` test suite
    pass. All read/render gates are complete. Remaining gate: after an
    operator explicitly chooses a schedule change, make that configuration
    write and read it back through Shop Core before describing saves as
    fully available.

- Shop Management detail parity pass on `2026-07-26` is ready for static
  deployment and authenticated browser verification. Layout plan: the operator
  sees marketplace/region filtering and the single compact shop table first;
  deeper SKU mapping, internal product edits, and price work open only from a
  selected shop. The rendered data stays on the existing Shop/Product/Warehouse
  read paths; no new browser-side business calculation or marketplace adapter
  was introduced.
  - The list now collapses the two persisted synchronization states into one
    readable `Đồng bộ` column (order and inventory), keeps actual unset and
    unavailable states visible, and removes the old pretend connection action.
    `Liên kết shop` is shown only when Shop Core supplies a real approved
    connection URL.
  - Link SKU now distinguishes `Liên kết SKU`, `Đổi liên kết`, and the
    destructive `Hủy liên kết`. Unmap uses the existing normalized
    `PATCH /api/sync-variations` `UNMAPPED` contract, requires an in-page
    confirmation explaining the automatic-recognition effect, locks while
    saving, then refetches the Product/Warehouse snapshot. No unmap was
    invoked against production data during verification.
  - Product update copy now truthfully identifies the scope as internal
    variation/price/stock data only; it does not claim ShipXanh-style
    dimension/weight marketplace writes that the current Core contract does
    not own. Bulk price routing preserves the selected platform and shop when
    opened from a list action or retried.
  - Required visible Claude review was completed before these changes through
    `POST http://127.0.0.1:7096/api/open-provider-runtime`, account
    `account_16`, CDP `9516`, bundle
    `E:\shophuyvan-runtime\claude-review\20260725-shop-management-parity\shop-management-review-bundle.txt`,
    screenshots in the same folder, and response artifact
    `E:\shophuyvan-runtime\claude-review\20260725-shop-management-parity\claude-response-shop-management-parity.md`.
    The visible runtime was closed after the response was saved.
  - Files in this pass: `shop-management-core.js`, `shop-management-listing.js`,
    `shop-management-details.js`, `shop-management-bulk-price.js`,
    `shop-management-router.js`, `shop-management.css`,
    `admin-products.html`, and the focused UI source check. Cache versions are
    now `shop-management-20260726a`. Focused syntax/source/design checks pass.
    Static FE was deployed as `6fc1d14d-20b2-466a-b81a-03586cb49ccc` after
    Cloudflare account verification for `efe50fab1dd644088d681fb14a4838ae`.
    Production asset readback returns `200` with the expected cache marker for
    the page, stylesheet, and all five Shop Management modules. The remaining
    gate is safe authenticated desktop/tablet/mobile verification. On
    `2026-07-26`, the Chrome session exposed to Codex redirected the deployed
    admin route to the ShopHuyVan login page, so no authenticated row/action
    was clicked and no internal or marketplace write was made. The handoff tab
    was left open for the user to establish the app session; resume only after
    the route opens past login.
  - Authenticated verification was subsequently completed on the user-confirmed
    Chrome User Data `C:\\Users\\Admin\\AppData\\Local\\Google\\Chrome\\User Data`,
    `Profile 4` session (the `KHO GIA DỤNG HUY VÂN` profile), not the earlier
    unrelated Chrome session. The Profile 4 Shop Management page rendered all
    six live Shop Core rows and the four scoped routes opened from a real shop:
    list, SKU link, internal product update, and bulk-price work.
  - UI refinements after that authenticated pass: the SKU-link table has a
    dedicated product-name column width instead of inheriting the serial-number
    width; disabled primary actions use an unmistakably muted state; and the
    mobile synchronization summary stacks on two readable lines rather than
    clipping its inventory state. No endpoint, Core ownership, or write
    behavior changed in these refinements.
  - Final static releases for this pass are `97119458-4cf0-48da-ab13-8bd438822526`
    (SKU table), `f2305e9c-b4f1-4c43-9c27-acb0ca790c4b` (disabled-action
    contrast), and `3658a1fa-b91e-47cd-9f79-6b73e9f470e5` (mobile sync layout).
    The current cache markers are stylesheet `shop-management-20260726d`,
    details module `shop-management-20260726b`, and `20260726a` for the
    unchanged Shop Management modules.
  - Safe production verification passed without writing data: desktop
    `1366x900` list and SKU-link table; tablet `820x1180` compact table with
    contained horizontal scrolling; mobile `390x844` list, SKU-link cards,
    internal-update cards, and bulk-price cards. There is no page-level
    horizontal overflow. The real first-shop action menu opened and each of
    the four routes preserved the selected Shopee shop. On mobile, the unmap
    confirmation was opened then cancelled; no map/unmap, preview, save, send,
    or marketplace action was submitted.

- Shop Management direct-connection corrective pass on `2026-07-26` is
  complete. The list no longer exposes its prior overflow menu for SKU link,
  product update, or bulk-price work. Those remain in the Shop Management
  sidebar routes; the list action is now only the real per-shop connection
  state supplied by Shop Core.
  - Core owner: `apps/worker-api/src/core/shared-data/shop-core-data.js` now
    builds the connection action and `GET /api/core/shops` supplies the trusted
    request origin. The frontend only renders `connect_url` from the Core
    read-model; it does not compose OAuth URLs. A shop with active API is
    static `Da ket noi`; manual/browser-reference shops are static `Chua ho
    tro API`; an API-ready Lazada shop receives the real `/api/auth/lazada/url`
    anchor. The same guarded Shopee route is available only when Core exposes
    the required partner configuration.
  - Endpoints checked and used: existing Worker OAuth entry routes
    `/api/auth/shopee/url?shop=...` and `/api/auth/lazada/url`; production
    readback confirmed the Lazada Core row has `api_capability=await_api_auth`,
    the correct `connect_url`, and the static HTML loads listing marker
    `shop-management-20260726b` with stylesheet `shop-management-20260726f`.
    The OAuth link was deliberately not opened, so no token, marketplace
    connection, product, SKU, or price data was written.
  - Required visible Claude review was completed before implementation via
    `POST http://127.0.0.1:7096/api/open-provider-runtime`; evidence bundle:
    `E:\shophuyvan-runtime\claude-review\20260726-shop-connect-action\shop-connect-action-review-bundle.txt`;
    screenshot reference: `C:\Users\Admin\AppData\Local\Temp\codex-clipboard-057b294b-7291-4814-8b23-61331ecad673.png`;
    response artifact:
    `E:\shophuyvan-runtime\claude-review\20260726-shop-connect-action\claude-response-shop-connect-action.md`.
  - Worker release `7b2d1183-d85a-4e01-97a3-b869f63f50e3` and static release
    `7652bbdf-c57e-4e0e-98f6-5830de6479f9` are live after the expected
    Cloudflare account check. Focused Shop Core and UI tests, syntax checks,
    diff check, UI design smoke test, and deployment readback passed.
  - Verified live in Chrome User Data Profile 4 at `1366x900`, `820x1180`, and
    `390x844`: desktop has no legacy action menu; tablet keeps horizontal
    scrolling inside the table only; mobile uses cards, its connection action
    fits its card, and there is no page-level horizontal overflow. The first
    mobile verification revealed a card overflow; CSS was corrected, deployed,
    and rechecked before this checkpoint was recorded. Browser console had no
    error-level entries for the final page.

- Admin authentication production recovery on `2026-07-25`: the CORS message
  was a symptom of an unhandled login exception. The direct root cause was D1
  at its Free-plan size ceiling: a new `app_sessions` write failed with
  `Exceeded maximum DB size`. The `admin` account remains present and an
  intentionally wrong password returns `401` with the correct CORS header.
  `handleAdminAuth` now catches unexpected failures, and `createSession` clears
  expired sessions before inserting a new one. Worker deployment
  `5fcc9a44-d3e9-4a27-929e-b1116f121bfa` is live.
  - Removed only 15 expired `app_sessions` rows. To regain enough D1 capacity,
    archived then deleted exactly 500 processed `marketplace_webhook_events`
    from `2026-06-17` through `2026-06-28`; no orders, shops, finance data, or
    accounts were deleted. R2 archive readback passed at
    `archives/d1/marketplace_webhook_events/2026-07-25/emergency-login-capacity-before-20260704-part-001.json`.
    The archive is recorded in `huyvan-logs-db` as
    `emergency_login_capacity_delete_rows`.
  - Main D1 decreased from `500,015,104` to `499,630,080` bytes. A direct
    fresh-session write probe then passed and was deleted; readback confirms
    no probe residue. A successful interactive login using Profile 4 remains
    the last user-facing verification, because the password is not read or
    entered by the agent.

- Production regression identified from the live Shop Management page on
  `2026-07-25`; it is not considered complete. The Shop Core response contains
  six shops whose profile regions are `VN` or missing, while the new page
  defaulted to the `domestic` filter, hiding every row. The list now defaults
  to `all` and displays an explicit all-shops filter so an absent Core region
  value is never misrepresented as zero shops. Shop Core now normalizes known
  marketplace country codes to the UI contract `domestic` or `international`,
  preserves the source in `shop_region_raw`, and leaves unknown values empty
  rather than guessing.
  - The browser also reported an uncaught session-validation fetch failure.
    Production CORS checks against `/api/admin/auth/me` currently return the
    required allow-origin header for both OPTIONS and unauthenticated GET.
    `auth-guard.js` now catches transport/CORS failures without clearing the
    saved session, preventing an uncaught browser error.
  - Static FE was redeployed as `1a15b655-1b2a-4f38-996d-685cee8a4bbd`; the
    page now serves `shop-management-listing.js?v=shop-management-20260725e`
    and the updated auth guard. Shop Core was deployed as
    `ad5ae850-fcf5-471b-95f4-ee499a878d92`. Production readback confirms
    Shopee `4`, TikTok `1`, Lazada `1`; three `VN` profile values normalize to
    `domestic`, and three missing source values remain empty. Syntax, focused
    UI checks, region-normalizer checks, production asset checks, and CORS
    OPTIONS/GET checks pass. Real desktop/tablet/mobile viewport verification
    on the active logged-in Chrome profile remains required before completion.

- Shop Management ShipXanh rebuild phase on `2026-07-25` is in static
  deployment verification. The list shell now removes the old large
  `sm-page-head`/kicker/description/refresh treatment and starts directly
  with marketplace tabs, region filters, then the compact operator table.
  `shop-management-listing.js` renders the ShipXanh-aligned columns:
  identity/search, status, order-sync state, inventory-sync state, and a
  labelled action menu. `shop-management.css` adds the local dark
  `--shv-shop-*` token family and eliminates light-token/white-row leakage.
  Status recognition is green (active), amber (needs connection), blue
  (action), neutral (manual/unavailable), and red (destructive in deep
  views). Mobile keeps labelled actions and sync state as cards.
  - The UI will only render an order/inventory toggle as on/off when Shop Core
    returns a persisted sync setting. Rows without that new Core contract
    deliberately show `Chưa cấu hình`; no current capability field is treated
    as a fake enabled toggle.
  - Required Claude visible review completed through
    `POST http://127.0.0.1:7096/api/open-provider-runtime`, account
    `account_22`, CDP `9522`, bundle
    `E:\shophuyvan-runtime\claude-review-bundles\20260725-shipxanh-full-rebuild-brief.txt`,
    the ShipXanh and current-ShopHuyVan screenshots, and response artifact
    `E:\shophuyvan-runtime\claude-review\20260725-shop-management-full-rebuild-response-account22.md`.
    The exact Claude runtime was closed after saving the response.
  - Focused checks passed before static deployment: `node --check` for the
    four Shop Management modules, `scripts/test-shop-management-ui.mjs`,
    `scripts/test-ui-design-system-guard.mjs`, the dark-token/no-bare-white
    source check, and `git diff --check`.
  - Static FE deployed as `f39bff49-6905-4f0f-8df1-77c8a7d7be1e`.
    Production asset readback returned `200` for the page, listing module and
    stylesheet. The page serves cache version `shop-management-20260725d`;
    the listing no longer contains `sm-page-head`; the stylesheet serves the
    dark Shop Management tokens and the first-row dark-surface guard.
  - Remaining Core work: add the Shop-Core-owned persisted sync permission
    contract with safe runner/cron readback before exposing live on/off
    controls. It must preserve existing scheduling for unset rows and must not
    introduce any Seller Center fallback or fulfillment action.

- Shop Management operator-safety pass is in deployment verification on
  `2026-07-25`. The Product/Warehouse-owned routes and APIs remain unchanged:
  `/api/core/shops`, `/api/core/shops/:shopId/summary`,
  `/api/sync-variations`, and the existing price preview/save routes.
  - `shop-management-listing.js` now has a real loading skeleton, a visible
    refresh action, update time, and closes the shop action menu when the
    operator clicks outside it.
  - `shop-management-details.js` now makes an operator select a candidate SKU
    before the explicit `Xác nhận liên kết` step. Product edits retain draft
    values, offer a per-row undo, show an in-page review, and lock all write
    controls while the save is running. Native browser confirmation dialogs
    are no longer used.
  - `shop-management-bulk-price.js` now clears selection explicitly, snapshots
    the reviewed price set, separates rows ready to send from rows needing
    attention, and locks both internal-save and marketplace-send actions while
    the existing request is running. Marketplace send is still the existing,
    explicit, confirmed action and remains limited to rows already marked
    eligible by the server; no Seller Center fallback or new live-write path
    is introduced.
  - `shop-management.css` adds dark-token skeletons, fixed drawer confirmation
    footer, contrast-safe warning treatment, standard overlay layers, and
    responsive card states. Focused source checks and the UI design-system
    guard pass. Static FE version
    `7c1f9679-9976-4060-a174-a61fd1392b1a` is deployed after Cloudflare
    account verification (`efe50fab1dd644088d681fb14a4838ae`). Public asset
    readback returns `200` for the page, stylesheet, details module, and bulk
    module; the page carries cache version `20260725c`, the stylesheet includes
    the skeleton state, and both write modules contain no native browser
    confirmation dialog. The user-authorized Chrome lane was opened directly
    on the deployed `#shop-list` route but redirected to the internal login
    page. Desktop `1366x900`, tablet `820x1180`, mobile `390x844`, and the
    authenticated action checks therefore remain pending; no internal save or
    marketplace send was invoked for proof.
  - Required visible Claude review was completed through
    `POST http://127.0.0.1:7096/api/open-provider-runtime`, account
    `account_10`, CDP `9510`, bundle
    `E:\shophuyvan-runtime\claude-review-bundles\20260725-shop-management-operator-depth-brief.txt`,
    ShipXanh reference screenshots, and response artifact
    `E:\shophuyvan-runtime\claude-review\20260725-shop-management-operator-depth-response-account10.md`.

- Shop Management is being rebuilt on `2026-07-25` into the four ShipXanh-style
  operator routes: `#shop-list`, `#shop-link-sku/{platform}/{shopId}`,
  `#shop-update-products/{platform}/{shopId}`, and `#shop-bulk-price`.
  - Owner remains Product/Warehouse Core. Shop list and summaries read
    `/api/core/shops` and `/api/core/shops/:shopId/summary`; shop product/SKU
    rows read the existing Product/Warehouse snapshot `/api/sync-variations`.
    Link-SKU writes only the normalized internal mapping. Product edits write
    only the existing internal synced snapshot. Bulk price uses preview first;
    its marketplace push is a separate confirmed action with Core readback.
    No Seller Center fallback is added for API shops.
  - The visible navigation is now a standalone `Quản lý shop` group with the
    four requested entries. The old list runtime is removed from the page
    bundle. Its former files are deleted only after caller proof; deeper legacy
    product/price/runner modules remain inactive and await a separate
    caller-and-feature audit before deletion.
  - New UI modules are `apps/fe/js/admin/shops/shop-management-{core,listing,
    details,bulk-price,router}.js` and
    `apps/fe/css/admin/shops/shop-management.css`; focused source coverage is
    `scripts/test-shop-management-ui.mjs`.
  - Contrast repair on `2026-07-25`: the Shop Management surface, table,
    inputs, drawer, preview, platform labels, status badges, and mobile cards
    now consume the existing dark Product workspace tokens instead of the
    incompatible light `--shv-op-*` token set. It also adds keyboard focus
    visibility. No route, API, Core owner, or marketplace write behavior
    changes. Claude's required visible review used account `account_20`, CDP
    `9520`, bundle
    `E:\shophuyvan-runtime\claude-review-bundles\20260725-shop-management-contrast-brief.txt`,
    the ShipXanh reference screenshot, and response artifact
    `E:\shophuyvan-runtime\claude-review\20260725-shop-management-contrast-response-account20.md`.
    Static FE version `1061905d-2a4c-4a87-8ff1-2bdb2736205f` is deployed after
    Cloudflare account verification. Public asset readback returns `200` for
    the updated page and stylesheet, carries cache version `20260725b`, uses
    the Product dark background token, contains no `--shv-op-*` reference,
    and includes the focus-visible treatment.
  - Claude review used the required visible ImageFlow route
    `/api/open-provider-runtime`, account `account_16`, CDP `9516`, the real
    four-view bundle
    `E:\shophuyvan-runtime\claude-review-bundles\20260725-shop-management-four-views-brief.txt`,
    the ShipXanh reference screenshots, and response artifact
    `E:\shophuyvan-runtime\claude-review\20260725-shop-management-four-views-response-account16.md`.
    The Claude runtime was closed after saving its response.
  - Static FE deploy completed to `shophuyvan-analytics` version
    `bce43f21-1e3c-4983-918e-45ba0c8a62ca` after Cloudflare account verification
    (`efe50fab1dd644088d681fb14a4838ae`). `node --check`, the focused Shop
    Management source test, and the UI design-system guard pass.
  - The real production page opens, but the currently connected Chrome session
    redirects to `/pages/login` for ShopHuyVan. Desktop `1366x900`, tablet
    `820x1180`, mobile `390x844`, and authenticated action verification are
    still blocked until an authenticated ShopHuyVan tab is available. No
    Core write, bulk internal save, or marketplace push was invoked for proof.

- Marketplace review/media PDP repair deployed on `2026-07-20`, Main Worker
  version `50b0fb42-7cc4-4f55-97e4-b4bfb58284f6`.
  - Owner is Product/Warehouse Core:
    `apps/worker-api/src/core/products/public-site-review-core.js`; the
    storefront only reads its public catalog API and does not duplicate review
    or media data into the website-content D1.
  - Root cause: public lookup and normalizer excluded valid rows with a score
    but no review text and no media. The Core now returns every non-hidden,
    non-deleted eligible marketplace review with a positive score.
  - Regression coverage is
    `scripts/test-public-product-reviews.mjs`; the Worker suite and public
    readback pass. For `model:K269`, the API now returns 12 synchronized
    detailed reviews (previously 2), including one image and one video. The
    aggregate rating count is 33 and remains explicitly separate from the 12
    synchronized detailed rows.
  - Marketplace endpoint checked: Shopee official `Product.get_comment`, used
    by `src/routes/reviews/index.js` and the existing scheduled sync. No Seller
    Center fallback was used. A forced sync was not invoked because the
    protected `reviews.sync` route requires analytics-admin permission.
  - Storefront deployment was verified through real Chrome on desktop, tablet,
    and mobile. A high-volume product (`model:K48`) fetched the next review
    page successfully: 12 to 24 detailed cards, no console error or overflow.

- D1 review/media audit and safe schema cleanup completed on `2026-07-20`.
  - Website content D1 `shophuyvan-website-content-db` is about 143 KB and has
    no marketplace review/media owner. Main Product/Warehouse D1 is about
    487 MB; review data is about 6.37 MB and must be retained.
  - Seven legacy backup tables were proven empty and unreferenced, their schema
    backup was saved outside the repo, then they were dropped remotely from
    `huyvan-analytics-db-cleanrepack-20260705`. Readback: 152 tables to 145,
    no remaining legacy backup table, 4,985 review rows and 1,186 rows with
    media preserved.
  - The current large data owners are operational history: order analytics,
    ads snapshots, order fee details, webhook events, and jobs. Existing daily
    retention must archive these to R2 before deletion; do not perform a direct
    manual purge. The D1 physical size will not materially shrink from the
    empty-schema drop alone.

- OMS desktop table hotfix deployed on `2026-07-18`, Cloudflare static
  version `46a6c6c9-718f-4baf-8a9f-aaede5595aa5`.
  - A production screenshot exposed a regression in the previous OMS compact
    layout: the table headers stayed horizontal but several body cells stacked
    into a very tall row. The owner is UI layout only; no Order Core,
    Finance Core, read-model field, API, status, inventory, or marketplace
    action changed.
  - Root cause: `.oms-time-cell`, `.oms-shipping-cell`,
    `.oms-finance-cell`, and `.oms-action-cell` caused `display:grid` to be
    applied to outer `<td>` elements at desktop widths, removing their table
    semantics. The hotfix renames the outer time hook to
    `oms-time-table-cell`, keeps all outer cells as `table-cell` at `>=768px`,
    and moves vertical grids to `oms-shipping-stack`, `oms-finance-stack`, and
    `oms-action-stack` inner divs. The existing `<=767px` card layout remains
    the only breakpoint that changes table-cell display.
  - Claude UI review used visible ImageFlow route
    `/api/open-provider-runtime`, account `account_21`, CDP `9521`, real code
    bundle `E:\shophuyvan-runtime\claude-review-bundles\20260718-oms-table-cell-regression-brief.txt`,
    screenshot `C:\Users\Admin\AppData\Local\Temp\codex-clipboard-c9680d20-1c98-453c-8abb-4da061e4c34f.png`,
    and response artifact
    `E:\shophuyvan-runtime\claude-review\20260718-oms-table-cell-regression-response.md`.
    Claude confirmed the display-type conflict and the wrapper-only repair.
    The exact runtime was closed after its response was saved.
  - Focused contract test, JS syntax checks, UI design-system smoke test, and
    a computed-style regression check pass: at desktop the four affected outer
    cells are `table-cell` while their inner stacks are `grid`; at mobile they
    are `block` card sections. Production static readback returns `200` for
    the OMS page, layout CSS, and renderer module and contains the new table
    guard and wrapper selectors.
  - Authenticated visual verification remains pending: both the in-app browser
    and the required Chrome profile redirect this internal page to login. No
    login state was changed. The current user-reported desktop screenshot is
    the regression evidence; a logged-in production reload at desktop,
    tablet, and mobile is still required before marking the UI fully passed.

- OMS workspace compaction and order-detail drawer were deployed to static FE
  on `2026-07-18`, Cloudflare version
  `b4799751-3ea6-48e8-9d7b-199eb077bbd2`.
  - The OMS page now removes only its own nested shell padding (global shell
    remains unchanged), leaving a 16px desktop workspace inset and 12px on
    mobile. The order table has seven operator columns: selection, item,
    order, time, shipping, financial summary, and actions.
  - Marketplace, shipping, label, packing-video, customer chat, fee-popup,
    and Order Core behaviour remain the existing read-model/actions. The new
    detail drawer resolves the selected order exclusively from
    `window.__omsOrdersById`; it does not call an API or calculate status,
    finance, inventory, or marketplace state.
  - Claude UI review used visible ImageFlow route
    `/api/open-provider-runtime`, account `account_17`, CDP `9517`, real code
    bundle `E:\shophuyvan-runtime\claude-review-bundles\20260718-oms-order-list-layout-brief.txt`, screenshots
    `codex-clipboard-b002b495-52a1-4b66-8911-2d76afabc10e.png`,
    `codex-clipboard-ea59ddaa-fa09-49cd-9b76-5c1548770486.png`, and
    `codex-clipboard-3cd92e58-b02b-43f0-8b8a-de08d30bf830.png`; response
    artifact is `E:\shophuyvan-runtime\claude-review\oms-order-list-implementation-spec.md`.
  - Syntax checks, focused `scripts/test-oms-order-list-layout.mjs`, and the
    UI design-system smoke test pass. Production static readback returned 200
    for the page, compact-layout CSS, and drawer module, and confirms the
    seven-column colgroup, drawer markup, page-scoped padding override,
    mobile-card breakpoint, and `window.__omsOrdersById` read path.
  - Existing tablet table mode remains; mobile uses compact cards and a
    full-width drawer. Protected desktop/tablet/mobile click-flow verification
    is blocked because both the in-app browser and the project Chrome session
    reach the internal login page. No login state was changed. The temporary
    browser tabs and the two exact Claude review runtimes (`9517`, `9520`)
    were closed after verification.

- Order Core repair deployed on `2026-07-18` for an OMS/Finance count mismatch:
  - Owner is `apps/worker-api/src/core/orders/status-mutation-core.js` and the
    historical repair route is `POST /api/orders/normalize-workflow-status`.
    A valid TikTok `PENDING` row with an empty stored `orders_v2.order_type`
    was read as `normal` but not written back, so Finance Analytics (which
    correctly filters stored `order_type = 'normal'`) omitted it.
  - The Core now compares the raw stored type separately from the calculated
    business type. It derives `cancel`/`return` from the workflow first and
    only persists `normal` for non-cancel/non-return statuses. No Dashboard or
    Profit UI calculation changed. Regression coverage is
    `scripts/test-order-workflow-type-normalization.mjs`.
  - Focused test and full Worker suite pass. Main Worker deployment is
    `e98a00a9-75de-4d33-9461-f74467aaec61`. Before deployment, the scoped
    Core dry-run reproduced the defect (`would_update=0` for TikTok order
    `585075858168383256`). After deployment, both affected valid TikTok rows
    (`585075858168383256`, `585078441005647310`) returned `would_update=1`;
    the cancelled row remained unchanged. The two repair writes and the
    day-scoped Finance Analytics rebuild completed through Core routes only
    (`20` analytics rows saved; `sync_payment=false`). A second dry-run is
    idempotent (`would_update=0`).
  - Live `dashboard` and `profit-by-day` readback for `2026-07-18` now agree
    on `20` valid orders; current same-day source data has grown from the
    screenshot-time `3` valid / `1` cancelled to `20` valid / `4` cancelled.
    No UI calculation, marketplace action, payment synchronization, inventory
    movement, or resource deletion was performed.
  - Required Claude Core review used visible ImageFlow route
    `/api/open-provider-runtime`, account `account_16`, CDP `9516`, bundle
    `E:\shophuyvan-runtime\claude-review-bundles\20260718-order-type-normalization-brief.txt`,
    no screenshot (backend-only scope), and response artifact
    `E:\shophuyvan-runtime\claude-review\20260718-order-type-normalization-response.md`.
    A fresh Chrome verification tab reaches the internal login screen, so
    protected desktop/tablet/mobile click-flow verification remains blocked
    without an active admin session; no login state was changed.

- Annual Finance ADS and operation-cost correction deployed on `2026-07-18`
  (supersedes the 2026-07-17 annual ADS fallback note):
  - Finance owner remains
    `apps/worker-api/src/core/finance/annual-summary-core.js`; the Profit
    Dashboard only renders returned fields. Annual ADS now has the explicit
    read-model contract `ads`, `adsSource`, and `adsCoverage`.
  - A full daily campaign-snapshot coverage for a shop/month uses actual ADS,
    including a true zero. Missing or partial daily coverage uses the approved
    Cost Setting fallback of `10% x reconciled revenue`, labeled `Uoc 10%` in
    the UI. It is not presented as actual ADS. Remote D1 readback confirms
    `lazada_ads`, `shopee_ads`, and `tiktok_ads` are all `10`; this turn changed
    only `lazada_ads` from `15` to `10`.
  - Fixed operation costs no longer use active shops or `days / 30`. A complete
    calendar month is exactly one monthly allocation, and the configured six
    shops are always the allocation denominator: `(10m salary + 2m utilities +
    6m rent) / 6 = 3m VND per configured shop/month`. Packaging remains
    `1,000 VND x normal orders`; settlement-safe observed operation charges are
    added only when they are not already in settlement fees.
  - Production D1 January readback: six configured shops, `2,214` normal
    orders, `169,508 VND` observed independent operation cost, so the corrected
    operation total is `18,000,000 + 2,214,000 + 169,508 = 20,383,508 VND`
    (the removed `31 / 30` behavior overstated this by `600,000 VND`). January
    reconciled marketplace revenue is `243,997,221 VND`; no January daily ADS
    snapshot exists, so fallback ADS is `24,399,722 VND`; the selected tax is
    `1.5% = 3,659,958 VND`. Shopee revenue remains `gross - refund`.
  - Main Worker deployed as `ab290cd1-7be2-4067-a898-c5f2da11c570`; static
    Worker deployed as `f9a24e2c-1e7a-4693-b178-abcf417bae17`. Live static
    readback confirms `row.adsSource`, the actual/estimate badge, and the
    widened ADS column are served as UTF-8 assets.
  - Claude UI/code review used the required visible runtime route
    `/api/open-provider-runtime`, account `account_10`, CDP `9510`, bundle
    `E:\shophuyvan-runtime\claude-briefs\finance-ads-cost-correction-20260718\finance-ads-review-bundle.txt`,
    screenshot `C:\Users\Admin\AppData\Local\Temp\codex-clipboard-7ed8dd02-96a7-4e15-a80a-a538a7264a03.png`,
    and response artifact
    `E:\shophuyvan-runtime\claude-briefs\finance-ads-cost-correction-20260718\claude-response-account_10.txt`.
  - Verification passed: annual Finance regression, annual dashboard UI
    regression, full Worker test suite, ADS/UI guard, UI design guard, JS
    syntax, scoped UTF-8 marker scan, diff check, Cloudflare account check, D1
    write/readback, Worker deploy, and static-asset readback. The unrelated OMS
    lock remains red because it expects a removed literal `Phí SFR`; it is not
    part of this Finance change.
  - Authenticated production interaction remains open: both available Chrome
    profiles redirect to internal login, so no desktop/tablet/mobile click-flow
    or protected API readback was claimed. No credential, session, marketplace
    write, automation, resource deletion, or cleanup was performed.

- Annual Finance source correction deployed on `2026-07-17`:
  - `annual-summary-core.js` now takes COGS, operating cost, and ADS from
    separate read-models. COGS remains the existing Finance value. Operating
    cost now combines settlement-safe PiShip/operation/labor with the canonical
    `custom_%` Cost Setting allocation: fixed monthly rent, salary, utilities
    are allocated by active shop and packaging is allocated by normal orders.
    `orders_v2.fee_packaging` is deliberately not added a second time because
    the configured packaging Cost Setting owns that category.
  - Annual ADS no longer reads `order_analytics.ads_cost_allocated`, because
    that historical field can contain the 10-15% Cost Setting fallback. It now
    uses deduplicated canonical campaign snapshots per platform/shop/day. A
    shop-month with no ADS snapshot stays `null`, and the operator sees
    `Chưa đồng bộ ADS`; an observed zero-spend snapshot stays `0`.
  - Shared ADS snapshot de-duplication moved to
    `core/ads/campaign-snapshot-core.js` so the annual Finance and ADS
    dashboard use the same shop-level snapshot rule. No marketplace write,
    automation, or D1 data mutation was added.
  - Main Worker deployed as `1e788bab-0e28-4296-aac7-599333606a7b`; static
    frontend deployed as `bccdd6fb-090b-4609-a235-3c3a184aff1c`. Read-only D1
    verification confirms January has 2,214 normal orders, 169,508 VND of
    settlement-safe observed operation cost, and the configured 18,000,000 VND
    monthly plus 1,000 VND/order Cost Setting inputs. February real ADS
    snapshots are present only for Shopee `chihuy1984`, `chihuy2309`, and
    `phambich2312`.
  - Direct API and browser interaction verification remain blocked by the
    required administrator session; no cookie, credential, or account state was
    changed. Static asset readback passed and authenticated desktop/tablet/mobile
    verification must be repeated after an admin session is available.

- Annual Profit Dashboard tax policy default corrected on `2026-07-17`:
  - The annual Finance Core continues to own the tax calculation; the browser
    sends `tax_policy=revenue_1_5` and only renders the returned `row.tax`.
    The default filter now matches the approved business rule: `1.5%` of each
    reconciled revenue row. The operator can still explicitly select `Thuế:
    chưa áp dụng` when a report must exclude tax.
  - ADS is unchanged and remains the observed per-order allocation from
    `order_analytics.ads_cost_allocated`: a direct finance ADS value when
    available, otherwise the canonical campaign allocation. Independent
    operating cost is unchanged: it is the observed `fee_piship`, packaging,
    operation, and labor amounts in `orders_v2` only when the order has no
    settlement-fee record in `order_fee_details`, avoiding a second deduction.
  - No finance source, D1 data, marketplace endpoint, automation, or external
    cost estimate was added or changed. Production verification is pending the
    static deploy and authenticated desktop/tablet/mobile interaction check.

- Profit Dashboard annual Finance display and shop filter deployed on `2026-07-17`:
  - Finance owner remains `apps/worker-api/src/core/finance/annual-summary-core.js`.
    The dashboard continues to render its annual rows from
    `GET /api/finance/annual-summary`; it does not calculate or substitute
    COGS, ADS, operating cost, or profit in the browser. Shopee revenue remains
    `gross - refund`; the optional 1.5% tax is only applied when the operator
    selects it.
  - The Worker was redeployed as `c1174913-6b98-4044-9805-48e978918867`, fixing
    the production-version skew that left the existing Finance COGS/ADS rows
    invisible in the annual view. Read-only remote D1 verification for 2026-06
    confirms actual COGS and allocated ADS for Lazada, all listed Shopee shops,
    and TikTok `0909128999`; no cost was fabricated in the UI.
  - `ShopTreePicker.js` now moves the open picker to a fixed portal, retains
    staged selections, positions it beside its trigger on desktop, and uses a
    bottom sheet on small screens. This prevents the parent filter panel from
    clipping the header, search, list, and Apply action.
  - The annual report table now owns fixed column widths and a bounded scroll
    container, so headers and amount cells stay in the same column. On mobile
    and tablet it renders the same Finance rows as operator cards, including
    the direct `row.cogs` value under `Giá vốn`.
  - Static deployment is `c5db4639-f7f7-48e3-b613-80216c5114c8`. Production
    static readback confirms the new page markup, portal picker, annual mobile
    renderer, COGS field, and CSS assets are all live. Local checks pass:
    `test-profit-dashboard-annual-ui`,
    `test-annual-finance-expense-core`, `test-ui-design-system-guard`, JS
    syntax, mojibake scan, and diff check.
  - Authenticated interaction verification remains open: both available
    browser sessions redirect to the internal login page, so no browser
    credential/session was altered. Desktop `1366x900`, tablet `820x1180`,
    and mobile `390x844` interaction checks must be repeated after a valid
    ShopHuyVan admin login is available.
  - Marketplace endpoint/permission/fallback: none changed; no marketplace
    write, automation, D1 cleanup, or fallback source was used.

- Finance annual expense visibility corrected and deployed on `2026-07-16`:
  - `annual-summary-core.js` remains the only annual Finance read-model owner.
    Reconciled marketplace revenue still comes from `platform_reports` (Shopee
    is `gross - refund`); COGS and allocated ADS come from `order_analytics`;
    independent operating cost comes from `orders_v2`.
  - PiShip/handling rows present in `order_fee_details` are already included in
    marketplace settlement and are excluded from independent operating cost,
    preventing a second deduction. A reconciliation month with all-zero
    revenue, payout, refund and fee is an observed zero-cost month, not a
    missing-data month.
  - Remote D1 readback for 2026-01 through 2026-06: COGS `317,120,588 VND`,
    allocated ADS `101,216,437 VND`, independent operating cost `4,639,624
    VND`; all COGS and ADS source rows are present. Tax remains an explicit
    operator selection (`1.5% of revenue`), not an automatic deduction.
  - Worker version `fce72550-e4cb-4b22-9414-6a623dbfd218`; static version
    `54edb588-18eb-4aa6-8b22-07ca1e94940b`. Worker/unit/UI-guard checks and
    public static-asset readback passed. Authenticated browser verification on
    desktop/tablet/mobile is pending because both available browser sessions
    redirect to the internal login page; no credential or session was changed.

- Website content-admin product workspace re-routed to the real website catalog
  on 2026-07-16 (supersedes the earlier empty product-post editor):
  - Claude reviewed the actual operator screenshot in a visible session and
    confirmed the correct flow: select an existing Product/Warehouse Core
    catalog item, then edit only its website presentation. The review artifact
    is `E:\shophuyvan-runtime\ui-verification\website-product-workspace-20260716\claude-product-override-review.md`.
  - The active `Sản phẩm website` screen now reads the public Core catalog
    through the dedicated website-content Worker. It has search, content status
    filters, real product thumbnail/title/price cards, and an editor for
    website-only title, category, display price, cover/gallery assets,
    classification, HTTPS MP4/WebM video, short description and detail.
    Internal `model:...` keys are never displayed or entered manually.
  - Dedicated D1 table `product_content_overrides` is one row per Core group,
    with draft/published/hidden state and audit fields. The PDP merges only
    published overrides field-by-field; Core price and stock remain canonical
    for cart/checkout and inventory. No Product/Warehouse, SKU, marketplace,
    Analytics or stock write was introduced.
  - Phase-0 remote D1 readback found one legacy `storefront_posts` row without
    any linked product and zero overrides. It was preserved; no migration or
    deletion was run. Migration `0004_product_content_overrides.sql` is live.
  - Deployed Worker version `8a985bf8-9c4c-4af6-947b-06c5413f75a9`; Admin
    Pages deployment `https://21ecd5e2.adminshophuyvan.pages.dev`; storefront
    Pages deployment `https://a738df01.shophuyvan1.pages.dev`. A custom-domain
    stale module was caught in real Chrome and fixed by moving all new admin
    asset URLs to `product-content-v2`.
  - Production Chrome verified `shophuyvan.vn/product.html?id=model:K269`
    renders title, media, price, stock, review media and description with no
    console error after the PDP change. The custom-domain admin login shell
    loads the new v2 assets. Authenticated catalog/editor save/publish/hide and
    desktop/tablet/mobile checks are still pending because the available
    content-admin session is signed out; do not reset the operator password.
    Current handoff: `E:\WEB\website shop huy van\shophuyvan\docs\handoff\LATEST.md`.

- Website content-admin banner workspace redesigned and deployed 2026-07-16:
  - Claude reviewed the live Banner screen and identified the prior repeated
    technical form as unsuitable for an operator: it exposed internal product
    keys, repeated fields for every slide, had no visual asset choice, and
    offered no desktop/mobile preview. The review evidence is stored under
    `E:\shophuyvan-runtime\ui-verification\banner-admin-20260716`.
  - `apps/site-admin/src/banner-admin.js` now owns a list-and-detail banner
    workspace. Desktop/tablet shows compact slide cards beside one selected
    editor; mobile shows the list first, then a full editor with a return
    action. Each editor has side-by-side desktop/mobile preview, visual image
    library/upload picker, enable/disable state, reordering, safe deletion,
    and a human-readable destination selector for one product, one category,
    or one external link. Internal `model:...` keys are never displayed to the
    operator.
  - The only catalog integration is the pre-existing authenticated,
    read-only `/admin/products` endpoint in the dedicated website-content
    Worker. It cannot change Product/Warehouse, SKU, stock, marketplace, or
    Analytics data. Anonymous production reads of both `/admin/config` and
    `/admin/products` returned `401`.
  - Pages production deploy: `https://21be4117.adminshophuyvan.pages.dev`.
    Custom-domain readback confirmed `admin.shophuyvan.vn` serves the
    `clean-v5` entry, `clean-v3` stylesheet, versioned banner/API/helper
    imports, the new Banner module, and responsive mobile-workspace CSS. The
    Pages static-asset cache is four hours, so all changed module imports now
    use immutable version URLs; the root remains `no-cache`.
  - Local checks passed: banner visual/workspace test, clean content-admin
    structure, bootstrap, content contract, media policy, product-post tests,
    JavaScript syntax, UTF-8/mojibake scan, file-size check, and after-edit
    hook. Real Chrome production verification confirmed the current login
    shell. Authenticated Banner click-through and desktop/tablet/mobile visual
    checks remain pending because the available Chrome session has no valid
    content-admin login; no password was reset or changed.

- Website content-admin product workspace corrected and deployed 2026-07-16:
  - The prior `Bài viết` operator label was incorrect. The workspace now presents
    `Sản phẩm website`: create and edit product name, main image, additional
    images, short and detailed descriptions, category, classification, direct
    HTTPS MP4/WebM video, product link key, and website display price.
  - The display-price field is intentionally website-content-only. It never
    updates marketplace price, Product/Warehouse, SKU, inventory, or Analytics
    data. Images stay in the dedicated website media library; video is a
    validated direct HTTPS URL rather than an unbounded upload type.
  - Public product-content response and `post.html` now render the category,
    display price, classification and direct video safely when a product is
    published. The legacy storage/API names remain implementation details only;
    no retired route or compatibility module was restored.
  - Deployed Worker version: `d35200a8-09a1-4714-bc66-37745cc2096d`.
    Admin Pages deployment: `https://52b81653.adminshophuyvan.pages.dev`.
    Storefront Pages deployment: `https://54c8c882.shophuyvan1.pages.dev`.
  - Local checks passed: product-content contract, content-admin auth,
    bootstrap, content contract, media policy, banner visuals, JavaScript
    syntax, scoped diff, file-size and after-edit hook checks.
  - Production readback confirmed admin root `no-cache`, its new `clean-v3`
    bundle, the product section / price / video fields, storefront product
    detail bundle `v=2`, and the public content endpoint. The login shell
    passed at mobile `390x844`, tablet `820x1180` and desktop `1366x900`
    without horizontal overflow. Authenticated product-editor click-through
    remains pending: the temporary password issued in the earlier handoff now
    returns `401`, likely because the operator changed it; no password reset
    was performed.

- Website content-admin clean rebuild completed 2026-07-16 (supersedes the
  2026-07-15 cache-compatibility implementation below):
  - Rebuilt only `E:\WEB\website shop huy van\shophuyvan\apps\site-admin`
    from a clean baseline. The deployed app has one direct sign-in screen and
    one content workspace: overview/publish, brand, banners, product posts,
    desktop menu and price filters, media library, and password change. The
    old dated compatibility frontend modules, setup/login pages and the
    `legacy` browser route are not present in the new app.
  - The same-origin proxy is now only `/_cms` to the dedicated website-content
    Worker. It reads/writes only dedicated website-content data and media;
    no Analytics, Product/Warehouse, SKU, stock, price, order, marketplace or
    Core data was changed.
  - Added a cache-safe production delivery: the root document is served with
    `no-cache, must-revalidate`, and it references the immutable clean-v2
    admin CSS/JS entry URLs. This prevents a normal fresh opening from
    retaining the earlier dated admin bundle.
  - Dedicated content sign-in was reset for the existing `content_editor`
    account, its old sessions and login attempts were revoked, and a new
    password was issued to the operator directly in the current chat. No
    credential is stored in this document or handoff.
  - Final custom-domain Pages deployment:
    `https://71ec7b96.adminshophuyvan.pages.dev`.
  - Real Chrome production verification completed: direct sign-out -> direct
    sign-in -> overview -> each of Brand, Banner, Product posts, Menu & price
    filters and Media library -> Password change screen. The post list safely
    renders its honest empty state. Browser console warnings/errors: none.
    Mobile `390x844`, tablet `820x1180` and desktop `1366x900` all rendered
    without horizontal overflow. The password screen was left ready for the
    operator to set a private password.
  - Local checks passed: clean content-admin structure, product-post UI,
    bootstrap, configuration contract, media policy and banner visuals;
    JavaScript syntax, scoped diff and file-size checks also pass. The Claude
    local UI-review runtime was unavailable; the mandatory real Chrome checks
    above were completed instead.

- Website content-admin clean rebuild authorized 2026-07-16: the previous
  cache-compatibility approach leaves a visible `legacy` URL and duplicated
  dated frontend modules, so it is no longer acceptable. Rebuild only
  `E:\WEB\website shop huy van\shophuyvan\apps\site-admin` from a clean
  baseline: one direct login screen and one authenticated content workspace
  for brand, banners, articles, menu/price filters, media, preview and
  publish. Preserve the existing dedicated content database and media data;
  do not modify Analytics, Product/Warehouse, marketplace, order, stock or
  price data. Remove the old frontend files and compatibility routes only
  after scoped caller proof, then deploy the custom-domain production build
  and verify the real login and content flow at desktop `1366x900`, tablet
  `820x1180`, and mobile `390x844`.

- Website content-admin production recovery completed 2026-07-15: `admin.shophuyvan.vn`
  now serves the dedicated content editor from the custom-domain production
  Pages deploy, not a preview branch. Its login is isolated in
  `shophuyvan-website-content-api`; the same-origin admin proxy uses `/_shv`
  and the dedicated session applies across the admin site. No Analytics user,
  Product/SKU, stock, price, order, marketplace, or Warehouse data was
  changed.
  - Removed the temporary static debug/probe pages and their routes after
    scoped caller proof. The retained immutable route aliases are only for
    safely loading the current admin modules through long-lived browser caches.
  - Real Chrome verification completed with the existing dedicated content
    account: the content dashboard and the three-field password workspace load
    correctly; a separate fresh tab reports no browser console warning or
    error. The password workspace was opened but not submitted, leaving the
    operator free to set their own password.
  - The six-item mobile navigation now scrolls inside its own bounded area, so
    it cannot widen the password form or page. Production checks pass at
    desktop `1366x900`, tablet `820x1180`, and mobile `390x844` with no page
    horizontal overflow. Final Pages deploy:
    `https://86ee0938.adminshophuyvan.pages.dev`.
  - Local Claude UI review runtime was unavailable at the final CSS repair;
    live Chrome production verification and the focused auth/bootstrap,
    contract, and media-policy checks passed. See the latest
    `docs/handoff/` record for the exact handoff.

- Website storefront/content-admin cutover completed 2026-07-13 in the separate website repo `E:\WEB\website shop huy van\shophuyvan`:
  - Public storefront `https://shophuyvan.vn` now has a desktop-specific header/category navigation, desktop price filters on the category page, trust/contact hero information, and three auto-rotating Product Core banner images. Mobile/tablet retain a touch-first header.
  - `admin.shophuyvan.vn` now deploys only `apps/site-admin` (brand/contact, banners, menu, price filters, assets and preview/publish). The retired `apps/admin` full admin UI was removed from the website repo and is no longer deployed; the old `/products` path now resolves to the new content-admin entry instead of legacy product management.
  - Login cache repair on 2026-07-13: old cached `/login_admin` HTML still referenced the retired admin JavaScript and reported a connection error. `apps/site-admin/_worker.js` now intercepts retired admin paths before static assets, redirects `/login_admin` and `/products` to the new login entry with `no-store`, and production Chrome readback has no console errors. A real authenticated login/save/publish remains pending user confirmation.
  - Content state is isolated in Worker `shophuyvan-website-content-api`, D1 `shophuyvan-website-content-db`, and R2 `shophuyvan-website-content`. It reads the public Product/Warehouse catalog only; it does not write Product/SKU/stock/price or any Analytics Core data.
  - Production checks passed at desktop `1366x900`, tablet `820x1180`, and mobile `390x844`: banner/contact/menu/filter render correctly with no horizontal overflow. Initial published content version `1` uses `model:K148`, `model:K243`, and `model:K55` images. Authenticated admin save/upload/publish remains to be checked manually; see `docs/handoff/20260713-101745-storefront-content-admin-cutover.md`.
  - PDP review-media visibility repair on 2026-07-13: the Marketplace Review Core public read for `K059` still returned one safe review with two image URLs and one video URL, but the desktop/mobile PDP sections remained `hidden` after rendering. `apps/fe/src/lib/pdp-reviews-summary.js` now clears `hidden` whenever a valid review summary/card exists and restores it only for a genuine empty state; this does not alter Product/Warehouse data, price, stock, checkout, or marketplace review data.
  - Deploy/verification: Pages deployment `https://235f032c.shophuyvan1.pages.dev`; production `https://shophuyvan.vn/product?id=K059` passed desktop `1366x900`, tablet `820x1180`, and mobile `390x844` with the review summary, one public review card, three media controls, mobile image-lightbox open/close, no horizontal overflow, and no browser console errors. Regression test `node scripts/test-pdp-desktop-mobile-split.mjs`, syntax check, Vite build, and scoped diff/mojibake checks passed. Existing unrelated `apps/fe/src/checkout.js` remains 44,019 bytes and out of scope; do not modify without its checkout owner.
  - Website product-post content editor deployed 2026-07-13: `admin.shophuyvan.vn` now has a separate `Bài viết` workspace for draft/save/publish/hide article content, cover/gallery media, and a read-only Product Core link. Content is stored only in `shophuyvan-website-content-api` / D1 `shophuyvan-website-content-db`; it cannot write SKU, price, stock, marketplace, or Analytics Core data. Worker version `8d15f40d-e4f5-43a9-a02f-dd8b8bcabc67` applied D1 migration `0002_storefront_posts.sql`; public Pages deployment is `e1d26ef4-ac27-4abd-817b-6e3e31319a1d`, admin deployment is `6fdcf348.adminshophuyvan.pages.dev`.
  - Product-post production readback: `GET /api/website-content/public/posts?limit=6` returned HTTP 200 with an honest empty list; unauthenticated admin posts returns `401`; `https://shophuyvan.vn/post?slug=khong-ton-tai` loaded the deployed article bundle and its safe empty state with no browser console errors. Earlier build omission of `post.html` was fixed by adding it to `apps/fe/vite.config.js`. Browser control could not apply the requested 1366/820/390 viewports (it stayed at its small extension viewport), and no authenticated admin session was available, so real create/save/publish and desktop/tablet/mobile admin verification remain pending manual login. See `docs/handoff/` latest record.
  - Content-admin login compatibility repair on 2026-07-13: production Analytics auth is healthy (admin CORS preflight `200`, unauthenticated `me` `401`), but its valid usernames are `admin` / `huyvan_admin`, not the old browser-autofilled email `admin@shophuyvan.com`. `apps/site-admin/src/auth.js` now maps only that exact legacy email to `admin` before the existing password check; no password, token, role, D1 user, or Analytics auth logic was changed. Admin Pages deployment `https://fdbb054a.adminshophuyvan.pages.dev` was verified by production source readback, `/login_admin` redirect readback, login DOM and zero browser-console errors. A real successful login using the user's password remains pending user confirmation.
  - Follow-up cache correction on 2026-07-14: static JavaScript is cached for up to four hours, while URL query parameters on `/src/*` are redirected by the content-admin worker and cannot be used for cache busting. The login page now calls new immutable modules `login-20260714-login-compat.js` and `auth-20260714-login-compat.js`; the former is a new entry module and the latter maps only the exact legacy email to `admin`. Production readback passed for `/login?legacy=1` and both modules on deployment `https://44bff912.adminshophuyvan.pages.dev`. No Analytics user, password, token, role, D1 data, Product/SKU/stock/price, or marketplace data was changed. A real login is still pending user confirmation. Separating content-admin authentication completely from Analytics remains an approved-direction decision awaiting the user's explicit confirmation because it requires a new account bootstrap/password flow.
  - Independent content-admin authentication cutover 2026-07-14: the above Analytics-login compatibility path is retired and must not be restored. `admin.shophuyvan.vn` now authenticates only against Worker `shophuyvan-website-content-api` and its dedicated D1 tables `website_content_users`, `website_content_sessions`, and `website_content_login_attempts` (migration `0003_content_admin_auth.sql`). The initial account is created through `/api/website-content/auth/setup`; later sessions use only `/auth/login`, `/auth/me`, and `/auth/logout`. Worker deployment `e6c2d437-27c3-4e8b-b042-5efa88ebb14b` and Admin Pages deployment `https://5f276986.adminshophuyvan.pages.dev` are live. Production readback passed for direct and same-origin proxy `/auth/status` (`setupRequired: true`), protected admin config (`401` before login), and an invalid setup-code rejection. The new setup screen passed desktop `1366x900`, tablet `820x1180`, and mobile `390x844` with no horizontal overflow or console errors. No content account has been created yet; user setup and one real authenticated save/publish remain pending. `ANALYTICS_API_BASE` remains solely as a read-only public Product Core catalog/image source for banners and product links, never for auth and never for any SKU, stock, price, marketplace, or Analytics Core write.
  - Simpler setup-link follow-up 2026-07-14 (local preparation only): `apps/site-admin/setup.html` now hides the one-time code, defaults the content-admin username to `admin@shophuyvan.com`, and reads the code only from a URL fragment before removing that fragment from the visible address. The immutable module is `setup-20260714-setup-link.js`; the old module was removed after full-repo caller proof. Local auth/bootstrap tests, syntax, UTF-8 and caller checks pass. Do not deploy yet: the Website Cloudflare profile correctly resolves to account `7f99645b54f99e54fbdc5189dc6309d1`, but the live Worker secret command resolves to account `efe50fab1dd644088d681fb14a4838ae`; confirm the intended Worker ownership/profile before rotating the setup credential and publishing the new Admin Pages file. No user password, account row, marketplace, Product/SKU/stock/price, or Analytics Core data was changed in this follow-up.
  - Content-admin account activation and password-change follow-up 2026-07-14 (supersedes the pending setup note above): the dedicated `content_editor` account `admin@shophuyvan.com` now exists only in `shophuyvan-website-content-db`. Bootstrap configuration was removed after activation. Worker `website-auth.js` uses PBKDF2 SHA-256 at `100000` iterations because the Workerd runtime rejects higher counts. Authenticated `POST /auth/password` validates the current password and confirmation, rate-limits attempts, replaces the password hash/salt, revokes previous sessions, and issues one replacement session. The new admin header action opens a compact three-field password workspace without adding a seventh navigation item. Worker deployment `b1f27124-a37c-46e8-b88e-d50eb5fbf548` and Admin Pages deployment `https://7d41fda5.adminshophuyvan.pages.dev` are live. Production same-origin verification passed: login -> password change -> previous password rejected -> new login -> `/auth/me` -> protected `/admin/config`; the session response also passed `HttpOnly`, `Secure`, `SameSite=Strict`, and `/api/website-content` path checks. The Chrome-control extension blocks direct navigation to raw `/api/website-content/*` endpoints, so the authenticated visual password workspace still needs a normal-browser readback after the user signs in. No Product/SKU/stock/price, marketplace, Analytics Core, or Warehouse write was introduced.

- OMS TikTok pull/status queue and missing-item recovery completed 2026-07-12:
  - Scope/Core owner: Order/Status Core + Order Item/Warehouse Core and approved local Python automation. No ship/arrange/confirm/cancel/refund/handover action, no marketplace live-write, no D1 delete, and no Cloudflare resource cleanup.
  - Root causes: TikTok automation profile had expired login; after login recovery, Radar still treated an already-running report worker as if the new job had been accepted, causing `report_run_not_started`. The `status_only` import also inserted previously unseen orders while intentionally dropping items, which created TikTok rows with no product.
  - Automation fix: `E:\shophuyvan-python-automation\oms_python\ui\tabs\oms_radar\report_worker_queue.py` now retries an exact queued job after the current worker becomes free; `jobs.py` no longer counts `report_worker_running=true` as acceptance of the new job and leaves the job queued on busy timeout. Regression tests are in `test_jobs_worker_busy.py`.
  - Warehouse fix: `apps/worker-api/src/routes/orders/status-only-import.js` partitions existing and missing orders. `import-orders-v2.js` updates status/tracking only for existing Warehouse orders and returns missing IDs instead of inserting empty orders. `oms_importer.py` carries `full_sync_required_order_ids`; TikTok `capnhattrangthai.py` reads full Seller Center detail with required items for those IDs before they can become complete OMS rows.
  - Deploy: Main Worker `huyvan-worker-api` version `2321131c-6774-4d9e-975d-6e4bb2a3ecc7`, account `efe50fab1dd644088d681fb14a4838ae`, D1 binding `huyvan-analytics-db-cleanrepack-20260705`. Radar restarted with the new Python modules and was restored after the controlled backfill; scheduler loop, `auto_order_enabled`, and `auto_status_enabled` are on.
  - Live queue proof: status job `25407` completed, pull job `25408` remained queued while the first worker was busy, then automatically moved through `login_checking` -> `running` -> `completed_no_change`; it was not marked `report_run_not_started`. TikTok profile readback was `verified_logged_in`, visible/headful, with `core_readback_ok=true`.
  - Live sync proof: TikTok status job `25378` scanned `198`, updated `8` statuses and `2` tracking numbers with `error_count=0`. Post-fix status jobs `25407`/`25411` scanned `197`, created `0`, returned `missing_orders=0`, and completed with Core readback. Pull jobs `25375`/`25408` completed safely with no new order present in the current `Can gui` tab.
  - Dirty-data repair: read-only audit found `11` TikTok rows without items in the current 500-order window. Detail jobs `25409` and `25412` read 11 exact order IDs; both completed with `parsed_status=true`, `parsed_tracking=true`, `parsed_items=true`, `error_count=0`, and touched `10 + 1` rows. Production readback now has product/SKU/qty for every non-cancelled affected row; one terminal cancelled order `584940954598803215` remains item-empty because TikTok's cancelled detail exposes no item payload, not because status sync deleted data.
  - Production UI: authenticated Chrome opened `/pages/oms-dashboard`; repaired rows `584977998343472265` and `584972185169528616` rendered product title, variation/SKU, quantity, TikTok source, current shipping status, and fresh update time. Browser console error list was empty.
  - Tests passed: `node scripts/test-status-only-order-import-guard.mjs`, scoped Worker `node --check`, Python `py_compile`, 7 Radar unittests, Hook Bridge before/after edit, Wrangler account verification, production deploy, job lifecycle readback, Order Core API readback, and authenticated OMS browser readback.
  - Endpoint status: API shops remained on existing Worker/Open Platform paths; Shopee and Lazada bounded pull/status calls returned HTTP 200 with no errors earlier in the same recovery. TikTok `0909128999` and no-API Shopee use only approved visible/headful local profiles. Missing endpoint = none; permission issue = none; Seller Center fallback was used only for mapped non-API shops.

- Product Root -> website publication Core production checkpoint completed 2026-07-11:
  - Architecture: Shopee shop `chihuy1984` listing content enters Product/Warehouse Core first; Warehouse remains owner of exact operational SKU, stock, cost, and combo data; `website_product_profiles` only stores website-specific content/status. Website edits never write back to marketplaces. Public catalog remains `catalog_mode=shadow`.
  - Canonical owner: `apps/worker-api/src/core/products/website-publication/*` and `apps/worker-api/src/routes/site/website-publication.js`. Admin routes cover list/detail, bootstrap, conflicts, category snapshot, source search/link, public preview, catalog mode, merge preview, and guarded merge confirm under `/api/site-admin/website-products/*`.
  - Exact identity fix: operational SKU membership is case-sensitive and deterministic. Parent/child rows that differ only by case remain separate Warehouse SKUs; same-number `K/H` model aliases may share one commercial root only through the explicit root mapping/merge flow. NBSP/edge-space comparison parity is handled without uppercasing the stored SKU. Remote readback: `262/262` product rows have one exact active membership, with `0` missing and `0` duplicate exact memberships.
  - Safe merge: merge preview/confirm uses version/profile/source/member snapshots, conditional locks, audit event, and fail-closed conflict handling. It moves only the confirmed source link, archives absorbed website profiles, keeps SKU/stock/cost/marketplace records unchanged, and never auto-publishes.
  - Production proof: source `src_shopee_chihuy1984_18314797680` (K185) was previewed and explicitly confirmed through the real UI. Event `merge_171ad98c-ee05-4be9-9895-ab5285cce155` merged 6 exact variants into survivor `root_abf48b43fd364658a5bfc098`, total available stock `406`, publication state `draft`, `5` absorbed roots archived, and `0` locks left behind.
  - Current remote state after the controlled merge: `190` active roots, `5` merged roots, `262` active memberships, chihuy1984 links `69 linked / 24 ambiguous / 118 pending`, profiles `124 draft / 66 published / 5 archived`, `147` active roots in stock, and `57` active roots both in stock and linked to chihuy1984. Ambiguous/pending groups still require operator review; no batch auto-confirm is allowed.
  - Deploy: Main Worker `c731893c-3d8b-4fe6-9723-e915538fcbd0`; Static FE `c4c7ef93-07d0-4d6d-bb77-cc77f63314bf`; D1 `huyvan-analytics-db-cleanrepack-20260705`. Exact-SKU index migration added about `12KB`; no D1 row cleanup/delete was performed. Later total D1 growth is shared production activity and is not attributed to this migration.
  - Claude deploy gate: visible/headful canonical route `/api/open-provider-runtime`; final round used `account_6`, CDP `9506`, bundle `E:\shophuyvan-runtime\claude-briefs\warehouse-website-integration-20260710\round9-final-deploy-gate-bundle.txt`, response `E:\shophuyvan-runtime\claude-briefs\warehouse-website-integration-20260710\claude-round9-final-deploy-gate.txt`; verdict `DEPLOY` with no Blocker/High finding.
  - UI verification: real production UI completed the K185 preview/confirm flow with empty console errors. The deployed drawer DOM/CSS passed exact viewport checks at desktop `1366x900`, tablet `820x1180`, and mobile `390x844`: no horizontal overflow, panel/footer inside viewport, and no control overflow. Evidence is under `E:\shophuyvan-runtime\verification\website-publication-20260710\`.
  - Endpoint status: used existing Shopee official-API Product Knowledge snapshots and internal Product/Warehouse website-admin routes. No marketplace live-write, no missing permission, and no Seller Center fallback in this phase.

- Public catalog H/K identity and exact lookup fix completed 2026-07-10:
  - Core owner: `apps/worker-api/src/core/products/public-site-catalog-grouping.js` normalizes both `H<number>` and `K<number>` to one canonical model key `model:K<number>`. `apps/worker-api/src/core/products/public-site-catalog-core.js` now canonicalizes exact detail IDs and model search queries before reading the public Product/Warehouse Core catalog.
  - User invariant: `H269 = K269` and `H54 = K54`; the same rule applies to other single model codes such as H84/K84, H148/K148, H243/K243, and H059/K059. Exact H/K detail URLs return the same root, title, variants, and marketplace item instead of 404 or a first unrelated product.
  - Review linkage: public review reads resolve through the canonical product group and therefore do not create a separate review set for an H alias.
  - Regression guard: `scripts/test-public-site-catalog-grouping.mjs` covers H/K normalization, canonical lookup IDs, H269/K269 grouping, and H54/K54 grouping.
  - Deploy: Main Worker `huyvan-worker-api` version `01d5edbf-ed99-4579-baf5-e73d8d7465b5` on account `efe50fab1dd644088d681fb14a4838ae`, bound to D1 `huyvan-analytics-db-cleanrepack-20260705`. Deployment used isolated staging `E:\shophuyvan-runtime\deploy-staging\review-media-coverage-20260710`.
  - Production readback: K84/H84, K148/H148, K243/H243, K269/H269, K54/H54, and K059/H059 returned HTTP 200 with the same canonical model groups. Search H269 returns K269; search H54 returns the canonical model group among the existing listing groups. K84/H84 review reads both returned `matched_public_reviews`, total `2`, and media `2`.
  - Review coverage remains partial by design: current normalized rows are Shopee chihuy1984 `403/87 media`, chihuy2309 `1112/305 media`, phambich2312 `299/55 media`, and Lazada `6/1 media`; products not yet reached by the bounded cursor remain an honest empty state. No Seller Center fallback or D1 cleanup was used.
  - Verification: Worker syntax, `npm test --prefix apps/worker-api`, public catalog grouping/media/override tests, review sync/public review tests, Hook Bridge, Wrangler dry-run/deploy, and production API readback passed.

- Marketplace Review Core sync coverage hardening completed 2026-07-10:
  - Scope: official API review ingestion for Shopee/Lazada, public review read-model, D1 coverage cursor, and scheduled bounded sync. No customer-facing UI source was duplicated, no reply/live-write was enabled, and no Seller Center/TikTok fallback was added.
  - Core owner: `apps/worker-api/src/core/reviews/core.js` now loads candidates through `apps/worker-api/src/core/reviews/sync-coverage-cursor.js`. The cursor table is metadata only: `review_sync_coverage_cursor` stores last check/status/counts/error, not raw review text or media blobs.
  - Security: `/api/reviews/*` now requires `reviews.read`, `reviews.sync`, or `reviews.write`; advanced review sync actions require `reviews.sync`. Public storefront review reads remain under `/api/core/products/public-catalog/:id/reviews` and are unchanged.
  - Safety bounds: maximum 5 shops, 30 items, 3 Shopee pages, 8 Lazada windows, 100 page size, and 45 external requests per Lazada batch. Worker cron uses 1 shop, 8 items, 1 page/window, and 18 Lazada subrequests. Review sync runs before order/status/label jobs so another realtime job cannot prevent coverage.
  - Backoff: HTTP 429/rate-limit signals use one bounded 750ms pause and do not retry indefinitely. Shopee/Lazada review rows remain idempotent in `marketplace_product_reviews`; aggregate sold/rating/comment metrics remain separate.
  - Claude review evidence: visible/headful `/api/open-provider-runtime`, account `account_1`, CDP `9501`, bundle `E:\shophuyvan-runtime\claude-briefs\review-sync-coverage-20260710\review-sync-coverage-bundle.txt`, response `E:\shophuyvan-runtime\claude-briefs\review-sync-coverage-20260710\claude-response-account1.txt`; verdict `PASS WITH CHANGES` with auth, bounds, cursor, schedule, and rate-limit requirements addressed.
  - Deploy: final Main Worker `huyvan-worker-api` version `79322c05-926c-4d21-b1ce-3ba429703fda` on account `efe50fab1dd644088d681fb14a4838ae`, D1 `huyvan-analytics-db-cleanrepack-20260705`.
  - Production readback: unauthenticated sync route and advanced sync action return `401`; K059 returns `1` public review with media; K148 returns `200` with honest `empty_public_reviews`; cron wrote Shopee coverage rows at `14:40` and `14:50` with `0` errors, and Lazada wrote `24` cursor rows with `16` saved review rows and `0` errors. The first Shopee batches did not yet return detail rows; cursor rotation will continue across later runs.
  - Endpoint status: Shopee official `product/get_comment` is used for API shops; Lazada official review history/list endpoints are used for the API shop. TikTok review-image endpoint remains unconfirmed; no Seller Center fallback was used. No D1 cleanup was performed; current D1 metadata readback was about `408.36MB` and the new cursor rows are small metadata.
  - Verification: review auth/bounds/cursor/aggregate tests, `node --check`, `npm --prefix apps/worker-api test`, scoped diff check, Hook Bridge, Wrangler dry-run/deploy, production `401` readback, public K059/K148 readback, and remote D1 cursor readback passed.

- OMS Order Core badge/list parity and badge CPU fix completed 2026-07-10:
  - Scope: Main Worker `/api/orders/badges` and `/api/orders` shipping-status filter contract. Static FE filter propagation from `apps/fe/js/oms-dashboard/oms-main.js` was already deployed in the same recovery lane. No D1 mutation, marketplace live-write, Seller Center fallback, local browser action, or Cloudflare resource cleanup was performed.
  - Root causes: the badge route resolved label/tracking subqueries for the full 13k+ order history and intermittently exceeded Worker CPU with Cloudflare `1102`; OMS then retained stale browser-cached badge counts. In addition, the list matched `confirmed` case-sensitively while Order Core stored `CONFIRMED`.
  - Order Core fix: `apps/worker-api/src/worker-router/order-routes.js` now keeps the full-history status scan lightweight, collects the exact active PENDING order IDs, and resolves label/tracking detail only for those IDs in batches of 75. The 30-day operational window uses the same SQLite `date(...)` rule as the list. The read-model also exposes the lowercase `confirmed` alias used by the current OMS tab contract.
  - List fix: `apps/worker-api/src/routes/orders/read-update-webhook.js` now preserves exact marketplace status aliases and adds ASCII case-insensitive matching, so `confirmed` includes Core status `CONFIRMED` without breaking Vietnamese aliases.
  - Regression guard: `scripts/test-oms-auto-settings.mjs` asserts badge filters mirror list filters, the full-history badge query does not resolve `order_labels`/`order_tracking_core`, pending detail is loaded separately, and list aliases are case-insensitive.
  - Deploy: Static FE `shophuyvan-analytics` version `8ba834df-24f0-4906-9cc0-8ad5e2b510f8`; final Main Worker `huyvan-worker-api` version `60c9e51f-c7eb-48a7-b1ae-eb9c14e7efa2` on account `efe50fab1dd644088d681fb14a4838ae`, bound to `huyvan-analytics-db-cleanrepack-20260705`. Worker deploy used isolated staging `E:\shophuyvan-runtime\deploy-staging\oms-badge-core-20260710124729` with only scoped OMS Worker files overlaid.
  - Production readback: repeated uncached badge requests completed without `1102` in about 0.5-1.2 seconds. At final verification, parent PENDING badge/list were `18/18`; child badge/list pairs were unprocessed `4/4`, waiting label `9/9`, processed `3/3`, packaged `2/2`, cancel request `0/0`, advance fulfilment `0/0`; child sum was `18`.
  - Production UI: Chrome opened OMS, clicked `Chờ Xử Lý`, and showed parent `18`, active child `Chưa Xử Lý 4`, summary `Tổng 4 đơn | Trang này: 4`; browser console errors were empty. The live OMS notification also reported one order/status update during verification, and the badge/list partition changed consistently with that update.
  - Verification passed: scoped `node --check`, red-to-green `node scripts/test-oms-auto-settings.mjs`, `npm --prefix apps/worker-api test`, scoped `git diff --check`, Hook Bridge `before-edit`/`after-edit`, `wrangler whoami`, isolated `wrangler deploy --dry-run`, production deploy, repeated API readback, and production Chrome interaction.
  - Endpoint status: checked/used existing Worker Order Core read endpoints only. Marketplace endpoint checked/used/permission/not-available/fallback = none; no marketplace write or Seller Center fallback was added.

- OMS TikTok combo Product/Warehouse cost read-model fix completed 2026-07-10:
  - Scope: Main Worker `/api/orders` OMS read-model only. No D1 mutation, no marketplace live-write, no Seller Center/browser fallback, no static FE deploy, and no Cloudflare resource cleanup was performed.
  - User issue: TikTok OMS rows showed product/cost inconsistently, including `584949483492705911` appearing product-empty in the UI screenshot and `584944140264179440` showing `Cập nhật Vốn` even though costs had been entered.
  - Root cause: TikTok rows were mapped to Product Core, but combo parent SKUs such as `BOMACHPROK242+PIN` and `COMBO_5_CHOT_BAC` store `cost_real=0` on the parent and the real cost in `combo_items` child SKUs. The OMS list read-model only read direct parent/mapped product cost, so combo orders resolved to `0` and exposed `show_update_cost_button=true`.
  - Core fix: `apps/worker-api/src/routes/orders/orders-list-route-helpers.js` now owns `productCoreUnitCostSql()`, which resolves direct Product Core cost and combo child cost via `json_each(combo_items)`. `apps/worker-api/src/routes/orders/read-update-webhook.js` now uses that helper for `product_core_unit_cost`, so `withItemCostReadModel()` suppresses the update-cost button when combo child costs exist.
  - Regression guard: `scripts/test-combo-map-persistence.mjs` now locks that OMS list route must use combo-aware Product Core unit cost and that the helper reads `combo_items`.
  - Deploy: Main Worker `huyvan-worker-api` version `033529e0-cdfb-4642-aef8-be89ab70682a` on account `efe50fab1dd644088d681fb14a4838ae`; `env.DB` stayed bound to `huyvan-analytics-db-cleanrepack-20260705`. Deploy was built from an isolated clean staging copy under `E:\shophuyvan-runtime\deploy-staging\oms-combo-cost-20260710090725` with only the scoped OMS files overlaid, to avoid deploying unrelated dirty worktree files.
  - Production API readback pass: `584949483492705911` returned product `BOMACHPROK242+PIN`, `item_data_status=ok`, `show_update_cost_button=false`, `cost_real=34000`, `profit_real=28442`; `584944140264179440` returned product `combo_5_chot_bac`, `item_data_status=ok`, `show_update_cost_button=false`, `cost_real=11000`, `profit_real=15492`.
  - Production UI readback pass: Chrome opened `https://shophuyvan-analytics.nghiemchihuy.workers.dev/pages/oms-dashboard`; both TikTok order rows were visible with product/SKU, neither row had `Cập nhật Vốn`, row `584949483492705911` showed `Vốn: 34.000đ`, row `584944140264179440` showed `Vốn: 11.000đ`, and console errors were empty.
  - Verification commands passed: `node --check` for changed files, `node scripts/test-combo-map-persistence.mjs`, `node scripts/test-oms-auto-settings.mjs`, `node scripts/test-order-core-guard.mjs`, `node scripts/test-order-workflow-guard.mjs`, `npm --prefix apps/worker-api test`, staged Worker `wrangler deploy --dry-run`, `wrangler whoami`, Worker deploy, production API readback, and production Chrome UI readback.
  - Endpoint status: checked/used existing Product/Warehouse Core tables and OMS read route only. Marketplace endpoint checked/used/permission/fallback = none; no Seller Center fallback.

- Public storefront product override admin UI completed 2026-07-10:
  - Scope: static admin page `/pages/site-content.html` now has a fourth `Sản phẩm website` tab. It searches `/api/core/products/public-catalog?q=...&limit=10&compact=1`, shows the Core group title/image/variant count/sold/rating/review metrics, and saves only per-group `public_title`, `public_slug`, `status`, and `admin_note` through `/api/site-admin/product-overrides`. The form intentionally does not expose `root_key` or cross-group merge.
  - UI owner: `apps/fe/pages/site-content.html`, `apps/fe/js/site-content/site-content.js`, and `apps/fe/css/site-content/site-content-core.css`. The search result `[hidden]` rule was fixed after production browser verification exposed that the results grid stayed visible after selection on tablet/mobile.
  - Claude runtime evidence: canonical `/api/open-provider-runtime`, `account_17`, CDP `9517`, bundle `E:\shophuyvan-runtime\claude-briefs\site-product-overrides-ui-20260710\site-product-overrides-ui-bundle.txt`, screenshots `current-desktop.png` and `current-mobile.png`, response `E:\shophuyvan-runtime\claude-briefs\site-product-overrides-ui-20260710\claude-response-account17.txt`; verdict PASS with conditions.
  - Deploy: Main Worker `huyvan-worker-api` version `ad42eac2-6da9-4403-9088-288f2f51838b` on account `efe50fab1dd644088d681fb14a4838ae`; Static FE `shophuyvan-analytics` CSS-only deploy version `4fc95de1-316a-469d-bd9c-8abd6b1a7866`.
  - Production readback: unauthenticated `/api/site-admin/summary` and `/api/site-admin/product-overrides` return `401`; public K243 catalog search returns HTTP 200. Authenticated Chrome profile `E:\codex-chrome-profiles\shophuyvan-test` completed search/select on desktop `1365x900`, tablet `834x1112`, and mobile `390x844`. All three had `horizontalOverflow=0`, selected `model:K243`, title `Tắc Kê K243`, enabled save, hidden search results after selection, no `root_key`, and no console warnings/errors. Screenshots: `E:\shophuyvan-runtime\verify\site-product-overrides-ui-20260710\desktop.png`, `tablet.png`, `mobile.png`.
  - No save was clicked in production, so no test override row was created; production list remained empty. This validates the edit flow without mutating D1.
  - Tests/guards pass: UI design-system guard, backend syntax/unit suites, `npm --prefix apps/worker-api test`, scoped UTF-8/mojibake scan, Hook Bridge `before-edit`, `after-edit`, and final production verification.
  - Still open: marketplace review/image ingestion from Shopee/Lazada/TikTok is not implemented by this UI phase; cross-group merge remains blocked until pagination-aware root merge is designed; D1 bloat cleanup remains a separate dry-run/approval phase.

- Public storefront admin root-product override backend completed 2026-07-10:
  - Scope: Main Worker Product/Warehouse Core public catalog read-model and authenticated Website Admin API only. No storefront UI patch, no marketplace live-write, no Seller Center fallback, no D1 cleanup/delete, and no product/source marketplace row mutation was performed.
  - Reason: after automatic public catalog grouping, some ambiguous products still need operator-curated marketing titles or root-product mapping. This backend phase adds the canonical place to store those overrides before building the admin UI.
  - Core owner: new `apps/worker-api/src/core/products/public-site-catalog-overrides.js`. It stores public catalog overrides in `public_catalog_overrides` and applies active overrides after Product/Warehouse Core groups public products.
  - D1 schema: applied `apps/worker-api/migrations/20260710_public_catalog_overrides.sql` to remote `huyvan-analytics-db-cleanrepack-20260705`; table/indexes added are `public_catalog_overrides`, `idx_public_catalog_overrides_status`, and `idx_public_catalog_overrides_root`. Migration ran 3 queries and reported D1 size about `396.91MB`. Rows are small metadata only; no images, raw marketplace payloads, or duplicate product blobs.
  - Behavior: each override maps current detected `group_key` (`model:*`, `sku:*`, `listing:*`, `name:*`) to an optional `public_title`, optional `public_slug`, and status. Public catalog reads preserve price, stock, image, variant, sold, rating, and review metrics from Core.
  - Claude follow-up patch 2026-07-10: user correctly noted Claude still had usable accounts. Rechecked ImageFlow provider status (`claude` 32 sessions / 31 ready at the time of check), opened canonical runtime `/api/open-provider-runtime` with `account_18`, CDP `9518`, and sent bundle `E:\shophuyvan-runtime\claude-briefs\public-catalog-overrides-20260710\implemented-review-bundle.txt`. Claude verdict was `PASS WITH CHANGES`: do not expose arbitrary cross-group root merge until pagination-aware merge is built; make generic/default variant keys collision-safe; reduce D1 override lookup round trips on large product windows.
  - Admin API: `apps/worker-api/src/routes/site/index.js` exposes `GET /api/site-admin/product-overrides` and `POST /api/site-admin/product-overrides`, protected by existing `site_content.read` and `site_content.write` permissions. V1 `POST` now rejects cross-group merge (`PUBLIC_CATALOG_CROSS_ROOT_NOT_READY`) and only allows editing title/slug/status inside the detected group. The route calls Product Core override logic; UI does not own business data.
  - Public API integration: `apps/worker-api/src/core/products/public-site-catalog-core.js` applies overrides in list/detail fallback paths. Compact public cards keep override metadata through `apps/worker-api/src/core/products/public-site-catalog-helpers.js`.
  - Regression guard: `scripts/test-public-site-catalog-overrides.mjs` covers title override without changing price/stock/metrics, two detected groups merging into one `root_key`, and no-op behavior when no overrides exist. Existing `scripts/test-public-site-catalog-grouping.mjs` still passes.
  - Deploy: Main Worker `huyvan-worker-api` version `6c9af0f9-3d49-47ea-adf4-9fc6ab3b200d` on account `efe50fab1dd644088d681fb14a4838ae`; `env.DB` stayed bound to `huyvan-analytics-db-cleanrepack-20260705`.
  - Production readback pass: D1 has table `public_catalog_overrides` with count `0`; latest D1 metadata size after readback `397307904` bytes; unauthenticated `/api/site-admin/product-overrides` returned `401`; public catalog detail `K243` returns root `model:K243`, 12 variants, sold `9901`, rating `4.9`, reviews `1335`; detail `REMOTEK242K102` returns `sku:remotek242k102`, title `Remote`, sold `146`, rating `5`, reviews `29`.
  - Verification commands passed: `node --check` for changed Worker files, `node scripts/test-public-site-catalog-overrides.mjs`, `node scripts/test-public-site-catalog-grouping.mjs`, `npm --prefix apps/worker-api test`, scoped `git diff --check`, scoped mojibake scan on changed files, Hook Bridge `before-edit`, `wrangler whoami`, Worker deploy, D1 readback, route auth readback, and public API readback. MCP browser verification attempted earlier but timed out opening `shophuyvan.vn`; this backend patch used API/read-model readback only.
  - Endpoint status: checked/used existing Product/Warehouse Core public catalog read endpoint and Website Admin route only. Marketplace endpoint checked/used/permission/fallback = none; no Seller Center fallback.
  - The operator UI is now recorded in the completion entry above. Cross-group merge/root combining is intentionally held for a later pagination-aware phase.

- Public storefront catalog root-title/grouping fix completed 2026-07-10:
  - Scope: Main Worker public catalog read-model only. Website frontend was not patched; storefront cards/detail continue to read Product/Warehouse Core. No D1 delete/cleanup, marketplace live-write, checkout/order write, or Seller Center fallback was performed.
  - User issue: some storefront cards still appeared as SKU/variant posts, for example `1 MUI KHOAN 10MM K265`, `1 Remote`, `20 Bo KT 5mm X 30mm`, and `50Bo 8mmx60mm+ Vit`.
  - Claude runtime review evidence: canonical route `/api/open-provider-runtime`; account `account_5`; CDP `9505`; bundle `E:\shophuyvan-runtime\claude-briefs\public-catalog-title-grouping-20260709\brief.txt`; user screenshot `C:\Users\Admin\AppData\Local\Temp\codex-clipboard-2eb667a8-e076-4b71-8358-ad5563aa4c33.png`; response artifact `E:\shophuyvan-runtime\claude-briefs\public-catalog-title-grouping-20260709\claude_response.txt`.
  - Root fix: `apps/worker-api/src/core/products/public-site-catalog-grouping.js` now owns customer-facing grouping/title normalization for public catalog. It extracts compact model codes such as `20BOTACKE5X30MMK243`, normalizes same-number `K/H` codes to one root model, keeps ambiguous multi-code SKUs such as `REMOTEK242K102` as SKU groups, strips leading quantity/variant dimensions from model group titles, and picks deterministic customer-facing titles from title/name/variant candidates instead of rendering the first SKU title.
  - Detail fix: `apps/worker-api/src/core/products/public-site-catalog-core.js` now resolves synthetic public IDs such as `SKU-remotek242k102` and `SKU-233418-combo-50-bo-tac-ke-vit-8mmx-60mm`, preserves exact `sku:` groups, and searches SKU-like strings as a whole token instead of broad numeric fragments.
  - Regression guard: `scripts/test-public-site-catalog-grouping.mjs` covers K265 grouping, K243 compact `K/H` extraction, Remote multi-code SKU safety, and duplicate combo SKU grouping.
  - Deploy: Main Worker `huyvan-worker-api` final version `99dde43a-dd42-4400-8ae8-f84bb2ee848e` on account `efe50fab1dd644088d681fb14a4838ae`; `env.DB` stayed bound to `huyvan-analytics-db-cleanrepack-20260705`.
  - Production API readback pass: `K265` returns title `MUI KHOAN K265`, group `model:K265`, `variant_count=5`; `K243` returns title `Tac Ke K243`, group `model:K243`, `variant_count=12`; `REMOTEK242K102` and `SKU-remotek242k102` return title `Remote`, group `sku:remotek242k102`, `ambiguous_model_code=true`; `SKU-233418-combo-50-bo-tac-ke-vit-8mmx-60mm` and raw SKU `233418_COMBO_50_BO_TAC_KE_VIT_8MMX_60MM` return the same public SKU group with title `Bo 8mmx60mm+ Vit`, sold `387`, rating `4.9`, reviews `83`.
  - Production browser verification pass: `https://shophuyvan.vn` at mobile `390x844`, tablet `820x1180`, and desktop `1366x900` showed cards `Tac Ke K243`, `MUI KHOAN K265`, `Remote`, and `Bo 8mmx60mm+ Vit`, no old card-title hits, and no horizontal overflow. `https://shophuyvan.vn/product.html?id=K243` showed H1/document title `Tac Ke K243` on all three sizes, no horizontal overflow. Variant labels may still contain SKU-like text as classification labels; the product/card/root title is no longer a SKU title. Screenshots saved under `E:\shophuyvan-runtime\verify\public-catalog-title-grouping-20260710\`.
  - Verification commands passed: `node --check` for changed catalog modules, `node scripts/test-public-site-catalog-grouping.mjs`, `node scripts/test-public-site-catalog-media.mjs`, `node scripts/test-public-product-reviews.mjs`, `npm --prefix apps/worker-api test`, scoped `git diff --check`, scoped mojibake scan on changed files, `wrangler whoami`, Worker deploy, production API readback, and production browser verification.
  - Endpoint status: checked/used existing Product/Warehouse Core public catalog read endpoints only. Marketplace endpoint checked/used/permission/fallback = none; no Seller Center fallback.
  - Still open: ambiguous products without a clean single model code should get an admin override/root-product mapping later so marketing titles can be curated instead of inferred from SKU/listing data.

- Website public storefront site content hookup completed 2026-07-09:
  - Scope: `E:\WEB\website shop huy van\shophuyvan` static public storefront only. This connects the public website to the Main System read-only Website Content/Promotion routes. It does not create/update admin posts, does not mutate D1, does not touch marketplace vouchers, does not add checkout/login/member auth, and does not use Seller Center/browser fallback.
  - Claude runtime review evidence: canonical route `/api/open-provider-runtime`; account `account_5`; CDP `9505`; bundle `E:\shophuyvan-runtime\claude-briefs\storefront-site-content-20260709\brief.txt`; screenshots `before-desktop.png` and `before-mobile.png`; response artifact `E:\shophuyvan-runtime\claude-briefs\storefront-site-content-20260709\claude_response.txt`; conversation `https://claude.ai/chat/9bcec3af-dc40-4aae-bc2e-7114877ec1b2`.
  - Website files added/changed: `apps/fe/index.html`, `apps/fe/src/site-content-home.js`, `apps/fe/src/lib/voucher-card.js`, `apps/fe/src/lib/post-card.js`, `apps/fe/post.html`, `apps/fe/src/site-post-detail.js`, and `scripts/test-public-storefront-detach.mjs`.
  - Runtime behavior: homepage loads `/api/core/site/vouchers?limit=6` and `/api/core/site/posts?limit=6&compact=1` through the public Core API helper. If both arrays are empty or either optional request fails, the whole `#site-content` band stays hidden so production has no blank panel. When data exists, desktop renders a blue/white voucher + guide split layout; mobile renders compact horizontal rails. Post cards link to `/post.html?slug=...`, which reads `/api/core/site/posts/:slug`.
  - Public API readback: `GET https://huyvan-worker-api.nghiemchihuy.workers.dev/api/core/site/posts?limit=6&compact=1` and `/api/core/site/vouchers?limit=6` returned HTTP 200 with empty arrays at verification time, which is expected until admin publishes posts/active vouchers.
  - Deploy: Cloudflare Pages project `shophuyvan` on account `7f99645b54f99e54fbdc5189dc6309d1`; deploy preview `https://85e9f637.shophuyvan1.pages.dev`; custom domain `https://shophuyvan.vn` verified to include `/src/site-content-home.js` and `id="site-content"`.
  - Verification passed: `node --check` for new modules, `node scripts/test-public-storefront-detach.mjs`, scoped mojibake scan on new/touched files, Hook Bridge `before-edit`/`after-edit`, `wrangler whoami`, Pages deploy, production HTML readback, production public API readback, and production browser verification.
  - Browser verification: local empty-state and mocked-content checks passed on desktop/mobile; production `https://shophuyvan.vn` passed desktop `1440x900`, tablet `820x1180`, and mobile `390x844` with no console errors, no failed requests, `#site-content` hidden because arrays are empty, and no horizontal overflow. Production `/post.html` passed desktop/mobile missing-slug state with no console errors and no overflow. Screenshots saved under `E:\shophuyvan-runtime\claude-briefs\storefront-site-content-20260709\`.
  - Endpoint status: checked/used website public Core routes only. Marketplace endpoint checked/used/permission/fallback = none; no marketplace live-write and no Seller Center fallback.

- Website admin content/voucher/loyalty Phase 1 completed 2026-07-09:
  - Scope: Main Worker + static admin for website-only post management, website-only vouchers, and member points. This does not touch marketplace promotion live-write, Shopee/Lazada/TikTok vouchers, marketplace checkout, Customer Core mutation, product image cleanup, or Cloudflare resource deletion.
  - Claude runtime review evidence: canonical route `/api/open-provider-runtime`; `account_1` and `account_19` were quota-limited; successful review used `account_5`, CDP `9505`, bundle `E:\shophuyvan-runtime\claude-briefs\website-admin-core-20260709\brief-concise.txt`, response artifact `E:\shophuyvan-runtime\claude-briefs\website-admin-core-20260709\claude-response-account5.txt`.
  - Backend owner: new Website Content/Promotion/Loyalty module `apps/worker-api/src/core/site/site-content-core.js` with route `apps/worker-api/src/routes/site/index.js`. Admin routes are under `/api/site-admin/*`; public read-only routes are `/api/core/site/posts`, `/api/core/site/posts/:slug`, and `/api/core/site/vouchers`.
  - D1 schema: applied `apps/worker-api/migrations/20260709_site_content_loyalty.sql` to remote `huyvan-analytics-db-cleanrepack-20260705`; tables/indexes added are `site_posts`, `site_vouchers`, `site_voucher_redemptions`, `loyalty_ledger`, `loyalty_balances`. Migration ran 9 queries, wrote 21 rows, and reported DB size about `395.23MB`. Rows store URLs/metadata only; no base64 image blobs or raw marketplace payloads.
  - Admin UI: new page `/pages/site-content.html` plus `apps/fe/js/site-content/site-content.js` and split CSS under `apps/fe/css/site-content/`. Sidebar now shows `Website bán hàng` under `Tăng trưởng`; `site-content.html` is limited to `admin` and `manager`.
  - Deploy: Main Worker `huyvan-worker-api` version `05d59b61-1928-4014-8972-1ee31e3afab6`; Static FE `shophuyvan-analytics` version `e03cf1e4-56f3-44ce-9598-f65f5c516b3f`.
  - Production API readback pass: public posts/vouchers returned HTTP 200 with empty arrays; `/api/site-admin/summary` returned HTTP 401 without auth; authenticated Chrome profile returned HTTP 200 for `/api/site-admin/summary`, `/api/site-admin/posts?limit=3`, and `/api/site-admin/vouchers?limit=3` with all counts currently `0`.
  - Production UI verification pass: Chrome profile `E:\codex-chrome-profiles\shophuyvan-test` opened `https://shophuyvan-analytics.nghiemchihuy.workers.dev/pages/site-content.html`; desktop `1366x900`, tablet `820x1180`, and mobile `390x844` all showed title/tabs/summary, did not redirect to login, and had `horizontalOverflow=0`. Tab clicks for `Bài viết`, `Voucher website`, and `Điểm thành viên` all activated the correct panel. Screenshots: `E:\shophuyvan-runtime\verify\site-content-20260709\desktop.png`, `tablet.png`, `mobile.png`, `mobile-after-tabs.png`.
  - Verification commands passed: `node --check` for new Worker/UI files and touched routers, `node scripts/test-site-content-core.mjs`, `node scripts/test-ui-design-system-guard.mjs`, `npm --prefix apps/worker-api test`, scoped `git diff --check`, Hook Bridge `before-edit`/`after-edit`, `wrangler whoami`, Worker dry-run/deploy, static FE preflight/deploy, production API readback, and production browser verification.
  - Endpoint status: checked/used website admin/public Worker routes only. Marketplace endpoint checked/used/permission/fallback = none; no Seller Center fallback and no marketplace live-write. Public loyalty lookup is intentionally not exposed in Phase 1. Website public storefront still needs a later hookup to render posts/vouchers.

- Public storefront PDP media dedupe completed 2026-07-09:
  - Scope: Main Worker public catalog read-model and customer-facing PDP media projection only. Product/Warehouse Core remains the source for gallery images, variant images, video, sold count, review count, rating, and stock. No website Pages deploy, D1 write/delete/cleanup, marketplace live-write, Seller Center fallback, checkout/order write, or Cloudflare resource deletion was performed.
  - Claude runtime review evidence: route `/api/open-provider-runtime`; account `account_1`; CDP `9501`; bundle `E:\shophuyvan-runtime\claude-briefs\pdp-image-dedupe-20260709\brief.txt`; screenshots/user evidence `C:\Users\Admin\AppData\Local\Temp\codex-clipboard-49d007d6-68c8-4b46-b866-2d1a20179a14.png`, `E:\shophuyvan-runtime\pdp-dedupe-20260709\11.jpg`, `E:\shophuyvan-runtime\pdp-dedupe-20260709\12.jpg`; response artifact `E:\shophuyvan-runtime\claude-briefs\pdp-image-dedupe-20260709\claude-response.txt`.
  - Root fix: `apps/worker-api/src/core/products/public-site-catalog-core.js` now separates original Product Core gallery (`product_images`, `description_images`, `detail_images`) from marketplace variation thumbnails. When multiple shops map to the same public variant, `mergeVariant()` keeps one representative variant image instead of appending all shop thumbnails. This prevents near-duplicate watermark images from leaking into PDP description media.
  - Regression guard: `scripts/test-public-site-catalog-media.mjs` covers K148-style data with 9 product gallery images and 3 marketplace variation thumbnails, asserting public description media comes only from the product gallery and duplicate shop thumbnails are not returned.
  - Deploy: Main Worker `huyvan-worker-api` version `e5f756ae-d1bf-4b68-a543-dda80270f90a` on account `efe50fab1dd644088d681fb14a4838ae`; `env.DB` remained bound to `huyvan-analytics-db-cleanrepack-20260705`.
  - Production API readback pass: `GET /api/core/products/public-catalog/K148` returned `imageCount=10`, `descriptionCount=8`, `detailCount=8`, `variantCount=1`, `rating=4.9`, `rating_count=1408`, and `sold=11453`; the two duplicated watermark URLs `vn-11134207-7ra0g-m7n0www8bycxb1` and `vn-11134207-820l4-mfdltiw13jt61a` were absent from `images` and `description_images`.
  - Production browser verification pass: Chrome profile `E:\codex-chrome-profiles\shophuyvan-test` opened `https://shophuyvan.vn/product?id=K148` at mobile `390x844`, tablet `820x1180`, and desktop `1366x900`; all showed `descImageCount=8`, `thumbCount=11` including video, rating `4.9★ (1.408)`, sold `11.453`, no duplicated watermark image, and `horizontalOverflow=0`. Screenshots: `E:\shophuyvan-runtime\pdp-dedupe-20260709\mobile-390x844.png`, `tablet-820x1180.png`, `desktop-1366x900.png`.
  - Verification commands passed: `node --check apps/worker-api/src/core/products/public-site-catalog-core.js`, `node --check scripts/test-public-site-catalog-media.mjs`, `node scripts/test-public-site-catalog-media.mjs`, `node scripts/test-public-product-reviews.mjs`, `npm --prefix apps/worker-api test`, scoped `git diff --check`, Hook Bridge `before-edit`/`after-edit`, `wrangler whoami`, `wrangler deploy --dry-run`, Worker deploy, production API readback, and production browser verification.
  - Endpoint status: checked/used existing Product/Warehouse Core public catalog read endpoint only. Marketplace endpoint checked/used/permission/fallback = none; no Seller Center fallback and no marketplace live-write.
  - Open architecture note for later: website post management, website vouchers, and member points should be separate Core domains (`Content/Marketing Core`, `Website Promotion Core`, `Customer/Loyalty Core`) with admin preview/approval and read-models. Do not bolt them onto the public website or Product Core without a confirmation-gated design phase.

- Public storefront customer review/media read-model completed 2026-07-09:
  - Scope: customer-facing product detail review section and Main Worker public review read-model only. Product/Warehouse Review Core is the source; website reads the public projection and does not read raw marketplace payloads. No checkout/order write, marketplace live-write, D1 DELETE/cleanup, or Cloudflare resource deletion was performed.
  - Claude runtime review evidence: route `/api/open-provider-runtime`; account `account_1`; CDP `9501`; bundle `E:\shophuyvan-runtime\claude-briefs\public-review-pdp-20260709-213952.txt`; response artifact `E:\shophuyvan-runtime\claude-briefs\public-review-pdp-20260709-213952-response.txt`.
  - Worker fix: new `apps/worker-api/src/core/products/public-site-review-core.js` exposes `getPublicSiteProductReviews()` for public-safe customer reviews. It resolves product/group identifiers through public catalog, reads `marketplace_product_reviews`, filters hidden/private/spam statuses, masks buyer names, strips phone/link patterns from review text, limits media URLs to safe http/https, and never returns `raw_data`, `order_id`, full `buyer_name`, or internal seller-reply fields.
  - Route fix: `apps/worker-api/src/routes/core-data/index.js` now exposes `GET /api/core/products/public-catalog/:id/reviews` with short public cache. `apps/worker-api/src/core/reviews/core.js` now creates public lookup indexes on `platform_item_id` and `item_sku` when Review Core table ensure runs; no standalone D1 migration/delete was run in this phase.
  - Website fix: `E:\WEB\website shop huy van\shophuyvan\apps\fe\src\lib\pdp-reviews-summary.js` now fetches/render customer review cards, masked buyer names, Shopee/Lazada/TikTok source labels, image/video thumbnails, mobile-friendly horizontal media rail, and image/video lightbox. `apps\fe\src\ui-pdp.js` calls the new review endpoint after product load. `apps\fe\product.html` adds PDP review/list/lightbox styles.
  - Deploy: Main Worker `huyvan-worker-api` version `cade336b-df7e-4d0a-8650-888702b59649` on account `efe50fab1dd644088d681fb14a4838ae`; Website Pages project `shophuyvan` preview `https://c4b88802.shophuyvan1.pages.dev`, production `https://shophuyvan.vn`.
  - Production API readback pass: `GET /api/core/products/public-catalog/K059/reviews?limit=5` returned `match_state=matched_public_reviews`, `total=1`, `with_media=1`, masked buyer `th***e`, 2 image URLs, 1 video URL, and no raw/internal fields. Direct platform item id `4848363969` returned the same public review. `GET /api/core/products/public-catalog/K148/reviews?limit=5` returned `empty_public_reviews`, so website shows an honest waiting state instead of fake review content.
  - Production browser verification pass: Chrome profile `E:\codex-chrome-profiles\shophuyvan-test` opened `https://shophuyvan.vn/product?id=K059` at desktop `1365x900`, tablet `768x900`, and mobile `400x848`; all showed 1 real review card, 3 media buttons, source note `Cap nhat tong tu cac san TMDT`, masked buyer, and `horizontalOverflow=false`. Mobile lightbox click opened the review image successfully. K148 mobile showed aggregate `4.9`, `1.408` reviews, no review card, and the public waiting copy.
  - Screenshots: `E:\shophuyvan-runtime\screenshots\pdp-review-desktop-1783609226598.png`, `pdp-review-tablet-1783609237215.png`, `pdp-review-mobile-1783609247848.png`, `pdp-review-lightbox-1783609296022.png`, `pdp-review-empty-k148-1783609325297.png`.
  - Verification commands passed: `node --check` for changed Worker/website modules, `node scripts/test-public-product-reviews.mjs`, `npm --prefix apps/worker-api test`, scoped `git diff --check`, Vite build from website `apps/fe`, Cloudflare `whoami` for analytics and website accounts, Worker deploy, Pages deploy, production API readback, and production browser verification.
  - Endpoint status: used existing Review Core data already synced from marketplace APIs. Shopee review source is `product/get_comment` data already in Core; Lazada review endpoint remains feasible when synced; TikTok connected seller review-image endpoint is still not confirmed. No Seller Center fallback and no marketplace live-write were used.
  - Still open: add/trigger scheduled review-detail sync coverage for products with aggregate metrics but no public detailed reviews/media yet, such as K148. Do this through Review Core/API/import lane first; website must continue to read only the public review projection.

- OMS API status + local automation recovery completed 2026-07-09:
  - Scope: Order/Status Core sync metadata, Shopee API status/tracking pull, report backfill route, and local automation result classification for report/customer/detail/finance checks. No UI layout, marketplace live-write, ship/arrange/confirm/cancel/refund/handover action, D1 cleanup, or Cloudflare resource deletion was performed.
  - Root fix 1: Shopee/Lazada API status sync now writes `last_status_sync_at`, `last_status_sync_status`, `last_status_sync_error`, `status_source=api_open_platform_sync`, retry clearing, and status-change metadata in `apps/worker-api/src/routes/api-sync/common/foundation-orders.js`. Status candidates in `shop-auth.js` prioritize never/oldest synced orders, and scheduled Shopee status sync requests tracking number only without full timeline to avoid Worker subrequest pressure.
  - Root fix 2: missing Worker route `/api/reports/backfill-run` was restored in `apps/worker-api/src/routes/reports/index.js` and routed through `apps/worker-api/src/worker-router/file-routes.js` / `apps/worker-api/src/index.js`. The route schedules only completed report months by default, detects existing report jobs, and avoids current-month backfill unless explicitly requested.
  - Local automation fix: `E:\shophuyvan-python-automation\oms_python\features\reports\report_job_result_helpers.py` and `features\reports\job_business_log.py` now classify missing monthly report files as `completed_no_change` with `failed_count=0` instead of a false failure. TikTok cancelled orders without tracking/items are now treated as terminal no-logistics no-op in `platforms\tiktok\orders\dongbochitiet.py`. Radar wake handling in `ui\tabs\oms_radar\base.py` now forces the requested cycle, not only report/never-run cycles.
  - Deploy: Main Worker `huyvan-worker-api` final version `76fb6ebb-4a7c-4da4-8bab-4802cb9787c5` on account `efe50fab1dd644088d681fb14a4838ae`. Radar/local helper was restarted from PID `12188` to PID `37924` to load the Python fixes.
  - Production/API readback: broad Shopee API status sync returned HTTP 200 with `checked=30`, `updated=14`, no subrequest errors. Exact order `2607098CQ89XET` on Shopee API shop `chihuy2309` later synced with `checked=1`, `errors=[]`, tracking fetch enabled, and no Seller Center fallback. The order read-model retained `LOGISTICS_PACKAGED`, tracking `GYXXERXL`, bucket/nav `Chờ Tem In`, and fresh `last_status_sync_status=ok`.
  - Local automation readback: finance jobs `24853` TikTok and `24854` Shopee no-API completed with `error_count=0` and `core_readback_ok=true`; report job `24856` completed as `completed_no_change` for missing June report file with `failed_count=0`; TikTok cancelled-order detail jobs `24864` and `24867` completed with `skip_reason=terminal_cancelled_no_tracking_items`; Shopee detail follow-up `24868` completed cleanly.
  - Final local helper status at `2026-07-09 20:20:52 ICT`: `last_error=""`, order/status/detail/finance/label/customer/chat all `ok`, report `no_report_job`, `report_worker_running=false`, TikTok runner `not_running`, and active Worker job readback returned no queued/running jobs.
  - Tests passed: `node --check` for changed Worker route/router/index files, `node scripts/test-oms-auto-settings.mjs`, `node scripts/test-order-workflow-guard.mjs`, `node scripts/test-order-core-guard.mjs`, `node scripts/test-order-job-queue-dedupe.mjs`, Python `py_compile` for changed automation modules, and Python unittest suite for report result helpers, report business log, TikTok terminal detail handling, and Radar wake handling.
  - Endpoint status: checked/used `/api/orders/sync-api-status`, `/api/reports/backfill-run`, `/api/orders/manual-sync/backfill`, `/api/jobs`, and local helper `/report-status`/`/wake`. Shopee API shops stayed on Worker/Open Platform path; no Seller Center fallback was used for API shops. TikTok and Shopee no-API lanes used their approved visible/headful browser-helper profiles only. Missing endpoint = none for this recovery; permission issue = none observed.

- Worker Product Knowledge query + Order sync guard follow-up completed 2026-07-09:
  - Scope: Main Worker Product Core query/read-model and Order Core sync completeness guard only. No public website/UI, marketplace live-write, D1 schema migration, D1 DELETE/cleanup, or Cloudflare resource deletion was performed.
  - Root fix 1: `apps/worker-api/src/core/products/product-knowledge-query-core.js` now owns Product Knowledge list/summary queries with `canonical`, `view`, `q/search`, `source`, `quality`, `attention`, `stale`, `status`, and `limit` filters. `apps/worker-api/src/routes/product-core/index.js` passes those filters through instead of dropping canonical view/search params, and `product-core-workflow.js` is back under 30KB.
  - Root fix 2: `apps/worker-api/src/core/orders/read-core.js` now prioritizes TikTok `pending_settlement` before generic missing-detail status, while keeping cost-setting fallback as `missing_finance` and no-API Shopee missing Seller Center detail as `seller_center_detail_missing`.
  - Guard/doc fix: `docs/PROJECT-CURRENT-STATE.md` keeps the exact Project State guard phrases `Không làm lại phần đã chốt` and `TikTok được auto theo lịch nếu an toàn` required by the endpoint-first guard.
  - Tests passed: `npm test --prefix apps/worker-api`, `node scripts/test-product-core-workflow.mjs`, `node scripts/test-order-sync-completeness.mjs`, `node scripts/test-order-workflow-guard.mjs`, `node scripts/test-endpoint-first-guard.mjs`, scoped `git diff --check` (line-ending warnings only), and scoped mojibake scan on changed files.
  - Deploy: Main Worker `huyvan-worker-api` version `40869097-c2db-46e6-aebb-6c4468357a11` on account `efe50fab1dd644088d681fb14a4838ae`; `env.DB` remained bound to `huyvan-analytics-db-cleanrepack-20260705`.
  - Production verification: `/api/core/health` HTTP 200. `/api/product-core/knowledge?...` returned HTTP 401 without Product Core service token, confirming the route remains auth-protected; local profile did not contain a Product Core service token for authenticated readback in this turn. D1 read-only audit at `2026-07-09 19:41 ICT` returned `total_rows=217795`, `skipped_total=216262`, `skipped_last_15m=0`, `latest_created_at=2026-07-09 19:41:24`, and `size_after=394432512`; latest rows were `applied`/`blocked`, not new `skipped_no_change`.
  - Endpoint status: checked/used Worker Product Core route contract, Order Core read-model, and D1 read-only audit only. Marketplace endpoint checked/used/permission/fallback = none; no Seller Center fallback was added.

- Order workflow audit no-op growth fix completed 2026-07-09:
  - Scope: Main Worker Order/Status Core write path only. No Product/Public website/UI/Chat code, marketplace live-write, D1 schema migration, D1 DELETE/cleanup, or Cloudflare resource deletion was performed.
  - Root cause: clean Main D1 `huyvan-analytics-db-cleanrepack-20260705` grew from the Phase 11 `209289216` byte checkpoint to about `393MB` because `order_workflow_mutation_audit` was recording every no-change status reconciliation. Read-only audit found `217217` rows in this table before the fix, with `215872` rows at `mutation_status=skipped_no_change`; most came from `import_orders_v2/order_import_reconcile`, `import_orders_v2/status_only_import_reconcile`, and `apiSync.updateSyncedOrder/marketplace_status_sync`.
  - Dry-run cleanup candidate only: `164842` `skipped_no_change` rows older than 24 hours were identified as removable candidates, but no DELETE was run. Any cleanup of existing rows still requires snapshot/backup, max-500-row batches, readback, and explicit operator confirmation.
  - Code fix: `apps/worker-api/src/core/orders/status-mutation-core.js` now appends `skipped_no_change` audit rows only when callers explicitly pass `auditNoChange: true`. Normal no-change reconciliation still returns `status=skipped_no_change`, `changed=false`, and now includes `audit_recorded=false`; applied/blocked audit rows remain unchanged.
  - Regression guard: `scripts/test-order-workflow-guard.mjs` now asserts default no-op mutations do not write audit rows and an explicit `auditNoChange: true` still writes one `skipped_no_change` audit row.
  - Deploy: Main Worker `huyvan-worker-api` version `af47497c-0a95-409f-88ac-f237e27fd608` on account `efe50fab1dd644088d681fb14a4838ae`; `env.DB` remained bound to `huyvan-analytics-db-cleanrepack-20260705`.
  - Production readback pass: `/api/core/health` HTTP 200 and `/api/orders?limit=1` returned live Order Core data. D1 read-only query at `2026-07-09 19:03 ICT` returned `total_rows=217760`, `skipped_total=216262`, `skipped_last_5m=0`, `latest_created_at=2026-07-09 19:02:24`, and `size_after=393539584`. After deploy, minutes `19:00`, `19:01`, and `19:02` added only `applied` audit rows; `skipped_total` stayed unchanged at `216262`.
  - Verification passed: `node --check apps/worker-api/src/core/orders/status-mutation-core.js`, `node --check scripts/test-order-workflow-guard.mjs`, `node scripts/test-order-workflow-guard.mjs`, scoped `git diff --check`, `wrangler whoami`, `wrangler deploy --dry-run`, production deploy, production API readback, and D1 read-only audit. The later Worker follow-up above resolved the pre-existing Product Core workflow assertion and package-wide `npm test --prefix apps/worker-api` now passes.
  - Endpoint status: checked/used Worker/Core read path and D1 read-only audit only. Marketplace endpoint checked/used/permission/fallback = none; no Seller Center fallback.

- Public storefront PDP gallery/video + landing description media completed 2026-07-09:
  - Scope: customer-facing PDP `shophuyvan.vn/product?id=K148` and Main Worker public catalog read-model. Product/Warehouse Core remains the source for gallery images, video, rating/review count, sold count, price, stock, and variants. No order write, checkout, marketplace live-write, D1 schema change, D1 cleanup, or Cloudflare resource deletion was performed.
  - Claude runtime review evidence: route `/api/open-provider-runtime`; account `account_16`; CDP `9516`; bundle `E:\shophuyvan-runtime\claude-review\20260709-pdp-redesign\claude-pdp-landing-gallery-brief-v2.txt`; screenshots `user-feedback-pdp-one-image-no-desc-images.png`, `local-pdp-desktop-1365.png`, `local-pdp-mobile-390.png`, `ref-shopee-desktop-pdp-top.png`, `ref-shopee-description.png`, `ref-shopee-reviews.png`; response artifact `E:\shophuyvan-runtime\claude-review\20260709-pdp-redesign\claude-pdp-landing-gallery-response-v2.txt`.
  - Root fix: `apps/worker-api/src/core/products/public-site-catalog-core.js` now preserves the full product gallery from `products.images`, product image, and variation image instead of returning only `[first image]`. It also exposes real `video_url/videos` when the Product Core row has a video. Shared image normalization lives in `apps/worker-api/src/core/products/public-site-catalog-helpers.js`.
  - D1 readback before deploy: K148 source row in `huyvan-analytics-db-cleanrepack-20260705` had `images_len=550` with 9 product gallery images and a real Shopee `video_url`; product variations added marketplace-specific images across Shopee/TikTok/Lazada. D1 size reported by read-only query metadata was about `392MB`; no D1 write/cleanup was performed in this phase.
  - Website fix: `E:\WEB\website shop huy van\shophuyvan\apps\fe\product.html`, `src/ui-pdp.js`, `src/lib/pdp-media.js`, and new `src/lib/pdp-description-media.js` now render 1 video + all gallery images in the top media rail and show `Anh chi tiet san pham` at the start of the description section using real Core images (`description_images/detail_images` if present, otherwise remaining gallery images). Default/phan-loai placeholder detection in PDP media was normalized without mojibake strings.
  - Deploy: Main Worker `huyvan-worker-api` version `bcfcd9f6-ebb5-46ad-bf10-a86659f5c21b`; Website Pages project `shophuyvan` final preview `https://7247d5a0.shophuyvan1.pages.dev`, production `https://shophuyvan.vn`.
  - Production API readback pass: `GET https://huyvan-worker-api.nghiemchihuy.workers.dev/api/core/products/public-catalog/K148` returned `imageCount=12`, `video_url` present, `variant_count=1`, `rating_avg=4.9`, `rating_count=1408`, and `sold=11453`.
  - Production browser verification pass: Chrome/Playwright against `https://shophuyvan.vn/product?id=K148` at desktop `1365x900`, tablet `768x980`, and mobile `390x844` showed `thumbCount=13` (1 video + 12 images), `descImageCount=11`, rating note `Cap nhat tong tu cac san TMDT`, sold `11.453`, price `209.000d`, and `horizontalOverflow=0`. Desktop/tablet saw the video as the first media with controls; mobile retained the same 13 media items and may auto-advance to the first image by carousel timing. Screenshots: `E:\shophuyvan-runtime\pdp-verify-20260709\desktop-1365-top-v2.png`, `desktop-1365-desc-media-v2.png`, `tablet-768-top-v2.png`, `tablet-768-desc-media-v2.png`, `mobile-390-top-v2.png`, `mobile-390-desc-media-v2.png`.
  - Verification commands passed: `node --check` for changed Worker and website modules, UTF-8/mojibake marker checks for changed PDP files, Vite build, Cloudflare `whoami` for analytics account `efe50fab1dd644088d681fb14a4838ae`, Cloudflare `whoami` for website account `7f99645b54f99e54fbdc5189dc6309d1`, production API readback, and production browser verification. Package-wide `npm test` in `apps/worker-api` still fails on an unrelated pre-existing Product Core workflow assertion: `knowledge routes must pass canonical view filter through to Product Core`.
  - Endpoint status: checked/used existing Product/Warehouse Core public catalog read endpoint only; marketplace endpoint checked/used/permission/fallback = none in this phase; no Seller Center fallback and no marketplace live-write.

- OMS manual sync backfill / finance drain completed 2026-07-09:
  - Scope: Order Core manual sync backfill and Finance Core job routing only. No marketplace live-write, no Payment live batch, no ship/arrange/confirm/cancel/refund/handover action, and no Cloudflare resource deletion.
  - Root cause fixed: `apps/worker-api/src/routes/orders/manual-sync-backfill.js` called `sourceCoreForAction(options.action_type)` without importing an exported helper, so scheduled finance/label backfill could fail with Worker unhandled error `sourceCoreForAction is not defined`.
  - Worker patch: `apps/worker-api/src/routes/orders/manual-sync-evaluator.js` now exports `sourceCoreForAction`; `manual-sync-backfill.js` imports it from the evaluator instead of duplicating Core ownership logic. Duplicate active job handling from the queue guard remains intact.
  - Deploy: Main Worker `huyvan-worker-api` version `5daa7ae6-c919-4c50-960e-92df1aec6b7a`.
  - Verification: `node --check` passed for `manual-sync-backfill.js` and `manual-sync-evaluator.js`; `node scripts/test-order-job-queue-dedupe.mjs` passed; scoped mojibake scan on changed Worker files passed; ECC `after-edit` passed; `wrangler whoami` matched account `efe50fab1dd644088d681fb14a4838ae`; `wrangler deploy --dry-run` passed; production deploy completed.
  - Route readback after deploy: posting the same TikTok and Shopee `sync_finance` selected payloads to `/api/orders/manual-sync/backfill` returned `status=ok` and `result_status=already_queued`, referencing existing jobs instead of throwing `sourceCoreForAction` error.
  - Finance job drain: TikTok job `24841` (`sync_finance`, shop `0909128999`) completed through visible/headful Chrome profile `E:\shophuyvan-python-automation\profiles\browser\shophuyvan-runner-tiktok`, action `platforms/tiktok/orders/capnhattaichinh.py`, scanned `2`, parsed `2`, updated `2`, `error_count=0`, `core_readback_ok=true`. Shopee job `24842` first failed with explicit `browser_launch_failed` while opening `HuyVan_Bot_Data_khogiadungcona`; replacement job `24843` completed through visible/headful profile `E:\shophuyvan-python-automation\profiles\browser\HuyVan_Bot_Data_khogiadungcona`, action `platforms/shopee/orders/capnhattaichinh.py`, scanned `1`, parsed `1`, updated `1`, `error_count=0`, `core_readback_ok=true`.
  - Production Core readback: TikTok orders `584936981741929556` and `584935492252501474` now have `finance_sync_status=complete`, `finance_health=complete`, `finance_needs_resync=false`, source `tiktok_seller_center_finance_transaction`, settlement `confirmed`, and last finance sync `2026-07-09 18:18:33/18:18:34`. Shopee order `2607097W238KJM` has `finance_sync_status=complete`, `finance_health=complete`, `finance_needs_resync=false`, source `order_fee_details.raw_data` / `shopee_seller_center_detail`, settlement `confirmed`, actual income `50550`, and last finance sync `2026-07-09 18:23:30`.
  - Queue/readback status: `/api/jobs?limit=20` returned `[]`; local helper status returned `report_worker_running=false`, TikTok runner `not_running`, `queue_pending=0`, `queue_processing=0`. Scheduler label follow-up job `24844` ran after the finance fix and ended `completed_no_change` because TikTok label PDF was not ready; it used visible/headful TikTok profile, scanned `2`, skipped `2`, `failed_count=0`, `core_readback_ok=true`, skip reason `label_pdf_not_ready`.
  - Endpoint/fallback status: TikTok shop `0909128999` and Shopee no-API shop `khogiadungcona` used their local browser-helper paths only. Shopee API shops remain Open Platform/Core path; no Seller Center fallback was used for API shops. Endpoint checked/used/permission/not-available for this patch = existing Worker read route/backfill route only; no new marketplace endpoint was added.
  - Still open: scheduler `last_finance_result` may show the pre-deploy 18:07 error until the next scheduled finance cycle writes a fresh scheduler status, but the Worker route and manual finance drain were verified live after deploy.

- Purchase invoice buyer-name parser/backfill completed 2026-07-09:
  - Scope: purchase invoice parser/list data under `/pages/admin-products#invoice` only. Finance/Invoice Core owner remains `apps/worker-api/src/routes/finance/invoices.js`; UI still renders `/api/invoices` fields and does not synthesize buyer names client-side.
  - Claude runtime review evidence: route `/api/open-provider-runtime`, account `account_18`, CDP `9518`, bundle `E:\shophuyvan-runtime\claude-review\20260709-invoice-buyer-name-parser\invoice-buyer-name-parser-brief.txt`, screenshot `user-buyer-name-missing.png`, PDF text fixtures `invoice-440-extracted-text.txt` and `invoice-439-extracted-text.txt`, response artifact `claude-response-account18-buyer-name.txt`.
  - Root fix: buyer-name parser now reuses a shared buyer/company label extractor for the current line and the next 1-2 header lines, then strips leaked leading labels such as `Ten don vi/Company's name`. Regression added at `scripts/test-purchase-invoice-buyer-name-parser.mjs`; existing duplicate-save guard remains covered by `scripts/test-purchase-invoice-duplicate-guard.mjs`.
  - Production data cleanup: before backfill `purchase_invoices` had `46/46` rows with empty `buyer_name`. Snapshot files were saved under `E:\shophuyvan-runtime\verify\invoice-buyer-name-20260709\purchase-invoices-before-buyer-name-backfill.json` and `purchase-invoices-after-buyer-name-backfill.json`. Backfill only updated `purchase_invoices.buyer_name` for verified buyer MSTs: `079084002835 -> NGHIEM CHI HUY` and `079079009657 -> LUU THE HAI`; row diff confirmed `changedOtherColumns=0`.
  - Deploy: Main Worker `huyvan-worker-api` version `0f8991f5-92ad-4f7a-a68d-9a8ab6aea40f`.
  - Production readback pass: D1 `huyvan-analytics-db-cleanrepack-20260705` returned `total=46`, `with_buyer_name=46`, `missing_buyer_name=0`; `/api/invoices?all=1` returned 46 rows with buyer names present.
  - Production browser verification pass: opened `https://shophuyvan-analytics.nghiemchihuy.workers.dev/pages/admin-products#invoice` with profile `E:\codex-chrome-profiles\shophuyvan-test`. Desktop `1920x1080`, tablet `768x1024`, and mobile `390x844` showed real buyer names (`NGHIEM CHI HUY`, `LUU THE HAI`), no `Chua doc duoc ten`, and no horizontal overflow. Buyer filter passed: `LUU THE HAI` and `079079009657` each returned `1/46`; `NGHIEM CHI HUY` returned `45/46`.
  - Artifacts: `E:\shophuyvan-runtime\verify\invoice-buyer-name-20260709\production-invoice-desktop-after-buyer-name.png`, `production-invoice-tablet-after-buyer-name.png`, `production-invoice-mobile-after-buyer-name.png`, PDF samples `invoice-1-440.pdf`, `invoice-57-439.pdf`, and extracted parser text files.
  - Endpoint status: checked/used existing `/api/invoices`, D1 `purchase_invoices`, and R2 stored invoice PDFs only; marketplace endpoint checked/used/permission/fallback = none; no Seller Center fallback, no marketplace live-write, and no Cloudflare resource deletion.

- Purchase invoice saved-list compact UI polish completed 2026-07-09:
  - Scope: saved purchase invoice UI under `/pages/admin-products#invoice` only. Invoice data/save/list remains owned by Worker route `apps/worker-api/src/routes/finance/invoices.js`; UI only renders `/api/invoices` read fields. No marketplace live-write, D1 cleanup, or Cloudflare resource deletion was performed.
  - Claude runtime review evidence: route `/api/open-provider-runtime`, account `account_19`, CDP `9519`, bundle `E:\shophuyvan-runtime\claude-review\20260709-invoice-compact-polish\invoice-ui-compact-polish-brief.txt`, screenshots `current-desktop.png`, `current-tablet.png`, `current-mobile.png`, response artifact `E:\shophuyvan-runtime\claude-review\20260709-invoice-compact-polish\claude-response-account19-compact-polish.txt`.
  - UI fix: saved invoice cards now clamp long product descriptions to 2 lines, show a responsive number of default product rows (`2` mobile, `3` tablet, `4` desktop), keep remaining rows behind `Xem them/Thu gon san pham`, and force hidden extra rows to `display:none` so card height no longer expands invisibly. Mobile MST chips now wrap instead of creating a nested horizontal scrollbar.
  - Files changed in this polish: `apps/fe/js/admin/invoice/invoice-list.js`, `apps/fe/css/admin-products/product-workspace-common.css`, `apps/fe/css/admin-products/product-workspace-desktop.css`, `apps/fe/css/admin-products/product-workspace-mobile.css`, `apps/fe/pages/admin-products.html`.
  - Deploy: Static FE `shophuyvan-analytics` version `8e5f9b01-acd5-4e97-88e2-e22307d44eb1`, cache-buster `invoice-ui-20260709m`.
  - Production readback pass: `/pages/admin-products` returned `invoice-ui-20260709m`; production `invoice-list.js` contains `invoiceVisibleItemCount`; production mobile CSS contains `flex-wrap: wrap` and `overflow-x: visible` for `.invoice-chip-row`.
  - Production browser verification pass: opened `https://shophuyvan-analytics.nghiemchihuy.workers.dev/pages/admin-products#invoice` with profile `E:\codex-chrome-profiles\shophuyvan-test`. Desktop `1366x900`, tablet `820x1180`, and mobile `390x844` all showed `46` invoice cards, no old saved-list table/grid selectors, no white card blocks, no page horizontal overflow, and line-clamp `2` on sampled item names. Toggle buttons opened/closed hidden product rows correctly. Mobile filter chip row passed with `scrollWidth=clientWidth=325`, `flexWrap=wrap`, `overflowX=visible`.
  - Artifacts: `E:\shophuyvan-runtime\verify\invoice-ui-compact-20260709\responsive-results.json`, `desktop-viewport.png`, `tablet-viewport.png`, `mobile-viewport.png`, `mobile-filter-chips.png`, `mobile-filter-chip-result.json`, and `mobile-card-inspection.json`.
  - Endpoint status: checked/used existing `/api/invoices` read path only; marketplace endpoint checked/used/permission/fallback = none; no Seller Center fallback.

- Public storefront desktop layout + rating endpoint follow-up completed 2026-07-09:
  - Scope: customer-facing website `shophuyvan.vn` home/PDP plus Main Worker public catalog endpoint. Product/Warehouse Core remains the source for product, sold, rating, review count, price, stock, image, and variants. No checkout/order write, marketplace live-write, D1 cleanup, or Cloudflare resource deletion was performed.
  - Claude runtime review evidence: route `/api/open-provider-runtime`, account `account_19`, CDP `9519`, bundle `E:\shophuyvan-runtime\claude-review\website-desktop-rating-review-20260709-165620\website-desktop-rating-review-bundle.txt`, screenshots `user-desktop-home-blank-right.png` and `user-k148-rating-49.png`, response artifact `E:\shophuyvan-runtime\claude-review\website-desktop-rating-review-20260709-165620\claude-response-artifact.txt`. Account `account_1` was checked first and was quota-limited.
  - Website fix: desktop homepage sections now switch from mobile rail to full-width grid from `1024px` up, the main grid supports `xl:grid-cols-6` and `2xl:grid-cols-7`, header/sidebar fixed positioning no longer reserves blank right-side layout space, and card/PDP rating rendering uses a shared safe rating formatter. PDP now shows the note `Cap nhat tong tu cac san TMDT` beside the rating.
  - Worker fix/deploy: production Worker previously did not expose `/api/core/products/public-catalog`; deployed Main Worker `huyvan-worker-api` version `6999ee46-4c8c-4f92-b459-af29e150be5d` so `/api/core/health`, public catalog list, and public catalog detail are live on production.
  - Website deploy: Pages project `shophuyvan`, preview `https://c5308a10.shophuyvan1.pages.dev`, production `https://shophuyvan.vn`.
  - Production API readback pass: `/api/core/health` includes `/api/core/products/public-catalog` and `/api/core/products/public-catalog/:id`; `GET /api/core/products/public-catalog?limit=6&compact=1&view=home` returned `6` items from `Product/Warehouse Core public catalog`; K148 detail returned `rating=4.9`, `rating_avg=4.9`, `rating_count=1408`, `review_count=1408`, `sold=11453`, `variant_count=1`.
  - Production browser verification pass: home desktop `1536x900` had no horizontal overflow, `bodyScrollWidth=1521`, desktop sections `cheap-products`, `best-products`, and `cat-thiet-bi-dien-nuoc` rendered as grid with width `1489px`; tablet `768x1024` and mobile `390x844` remained horizontal rails with no page overflow. PDP K148 desktop `1366x900` and mobile `390x844` showed `4.9★ (1.408)`, note `Cap nhat tong tu cac san TMDT`, `11.453 Da ban`, and no horizontal overflow.
  - Artifacts: `E:\shophuyvan-runtime\screenshots\storefront-desktop-1536-20260709.png`, `storefront-tablet-768-20260709.png`, `storefront-mobile-390-20260709.png`, `storefront-desktop-product-1366-20260709.png`, `storefront-mobile-product-390-20260709.png`.
  - Endpoint status: checked official Shopee Product `get_comment`, Lazada Review `review/seller/list/v2`, and TikTok Research `Query TikTok Shop Reviews` docs. Shopee/Lazada review sync is feasible for API shops if token scopes allow it; Lazada docs expose review image URLs, Shopee docs expose comments but image fields need implementation-time field verification; TikTok official doc found is Research API text/rating, not a connected seller review-image endpoint. No Seller Center fallback was used.

- Public storefront marketplace metrics + compact catalog completed 2026-07-09:
  - Scope: customer-facing website `shophuyvan.vn` and Product/Warehouse Core public catalog. UI only renders Core read-model fields; no marketplace live-write, checkout/order write, D1 cleanup, or Cloudflare resource deletion was performed.
  - Claude runtime review evidence: route `/api/open-provider-runtime`, account `account_1`, CDP `9501`, bundle `E:\shophuyvan-runtime\claude-review\website-sold-review-ui-20260709-155605\website-sold-review-ui-bundle.txt`, screenshot `production-home-error.png`, response artifact `claude-response.txt`.
  - Root fix: `apps/worker-api/src/core/products/public-site-catalog-core.js` now joins public catalog rows to `marketplace_product_catalog_snapshots` and `marketplace_product_reviews`, exposes `sold/sold_count/total_sold`, `rating/rating_avg`, and `rating_count/review_count`, and avoids duplicate metric counting when multiple variants belong to the same marketplace listing.
  - Payload/performance fix: public catalog supports `compact=1` / `view=home|list|metrics` and omits heavy description/variant payloads for card lists. Production readback for `limit=96&compact=1&view=home` returned `96` items, about `305KB`, cache `public, max-age=60, stale-while-revalidate=300`, and sample `K269 sold=128 rating=4.9 reviews=32`. Previous `limit=120` list was about `15MB` and could take about `27s`.
  - Website fix: `top-products-home.js`, `category.html`, `ui-home.js`, `ui-pdp.js`, `lib/api.js`, `lib/product-card.js`, and new `home-metrics-hydrate.js` now request compact catalog lists, stop showing fake `5.0 (0)` ratings, and hydrate legacy homepage cards with real Core metrics.
  - Deploy: Main Worker `huyvan-worker-api` version `4e380e0d-ac06-48fc-9388-5cdbc8575d3b`; Website Pages project `shophuyvan` final preview `https://a8bb281f.shophuyvan1.pages.dev`, production `https://shophuyvan.vn`.
  - Production verification pass: desktop `1366x768`, tablet `820x1180`, and mobile `390x844` loaded `81` cards, no `Chưa tải được sản phẩm` state, no horizontal overflow, and best-seller/cheap cards showed real sold/rating. PDP K059 read from `GET /api/core/products/public-catalog/K059`, showed `Đã bán 4.032`, `4.6★ (642)`, no `Mặc định`, and no error state.
  - Artifacts: `E:\shophuyvan-runtime\claude-review\website-sold-review-ui-20260709-155605\verify-desktop-final-newasset.png`, `verify-tablet.png`, `verify-mobile.png`, `verify-product-k059-final.png`.
  - Endpoint status: checked official Shopee Product `get_item_extra_info` and `get_comment` docs and Lazada Review `review/seller/list/v2` docs; used existing API-synced Product Catalog Snapshot and Review Core data already in Warehouse/Core; no missing permission observed in this phase; no Seller Center fallback.

- OMS order status / TikTok pull-orders fix completed 2026-07-09:
  - Scope: Order/Status Core, OMS read-model, and local TikTok automation dispatcher only. Product, Finance, Invoice, UI layout, marketplace live-write, D1 cleanup, and Cloudflare resource deletion were not touched.
  - Root cause: TikTok `pull_orders` with a date range still routed to the old export-file flow, causing timeout while waiting for Seller Center export history. `refresh_status` is status-only by design and created/updated TikTok rows without item data; the Worker read-model also treated any status/detail timestamp as `detail_sync_status=complete` even when `item_count=0`.
  - Worker patch: date-scan evaluator now defines action/date/date-field normalizers; API pull response now has pull-orders action metadata; Shopee API packaged orders keep raw `LOGISTICS_PACKAGED`/`ADVANCE_FULFILMENT` instead of being remapped to virtual `PROCESSED`; status-only imports write `last_status_sync_at/status/error`; Order read-model now requires known item count > 0 before marking detail sync complete.
  - Python automation patch: `E:\shophuyvan-python-automation\oms_python\features\reports\report_job_dispatch.py` now routes TikTok `pull_orders` to `platforms/tiktok/orders/keodonmoi.py` even when `from_date/to_date` is supplied, instead of using the old export-file daily flow.
  - Files changed in analytics Worker: `apps/worker-api/src/core/orders/read-core.js`, `apps/worker-api/src/routes/orders/manual-sync-evaluator.js`, `apps/worker-api/src/routes/orders/manual-sync-api-pull.js`, `apps/worker-api/src/routes/orders/read-update-webhook.js`, `apps/worker-api/src/worker-router/order-routes.js`, `apps/worker-api/src/routes/orders/import-orders-v2.js`.
  - Production repair: queued and ran TikTok job `24823` (`sync_detail`) for orders `584929295749187263` and `584928817088792367`; runner used visible/headful Chrome profile `E:\shophuyvan-python-automation\profiles\browser\shophuyvan-runner-tiktok`, parsed `2`, updated `2`, `parsed_items=true`, `parsed_tracking=true`, `error_count=0`.
  - Production readback: order `584929295749187263` now has revenue `105000`, tracking `862076372533`, carrier `J&T Express`, SKU `162114_combo_2_lo_yuhao_268g`, `detail_sync_status=complete`, `tracking_sync_status=complete`; order `584928817088792367` now has revenue `55000`, tracking `862002302563`, carrier `J&T Express`, SKU `combo_5_chot_bac`, `detail_sync_status=complete`, `tracking_sync_status=complete`.
  - Pull-orders verification: queued and ran TikTok job `24826` (`pull_orders`); runner used `platforms/tiktok/orders/keodonmoi.py`, not the export-file path; result `completed_no_change` because TikTok tab `Can gui` had no new orders, with `core_readback_ok=true` and `error_count=0`.
  - Refresh-status verification: queued and ran TikTok job `24828` (`refresh_status`) for the same 2 orders; runner used visible/headful Chrome, `platforms/tiktok/orders/capnhattrangthai.py`, parsed `2`, updated `2`, `parsed_items=true`, `parsed_tracking=true`, `error_count=0`; post-run readback kept both orders at `item_count=1`, tracking present, and `last_status_sync_status=ok` at `2026-07-09 17:02`.
  - Queue cleanup: stale pre-fix queued jobs `24808`, `24809`, `24811`, `24812`, `24815`, `24816`, `24819`, `24820`, `24824`, plus late duplicate retry-label jobs `24829`, `24830`, were moved to `runner_timeout` with log `stale_queued_cancelled`; no label/finance live action was executed. Job `24827` remains `failed` as recovered interrupted run; job `24828` is the successful replacement. Final runner/API readback: `queue_pending=0`, `queue_processing=0`, active job list `[]`.
  - Python diagnostic patch: `E:\shophuyvan-python-automation\oms_python\core\automation_safety\tiktok_runner_queue_recovery.py` now counts both `pending` and `queued` as `queue_pending`, preventing the runner UI from showing `0` while Worker still has queued jobs. Regression added at `E:\shophuyvan-python-automation\oms_python\core\automation_safety\test_tiktok_runner_queue_recovery.py`.
  - Follow-up queue verification 2026-07-09: TikTok job `24831` (`pull_orders`) completed through `platforms/tiktok/orders/keodonmoi.py` with `completed_no_change`, `orders_scanned=0`, `error_count=0`, and `core_readback_ok=true`. Shopee no-API job `24832` (`pull_orders`, shop `khogiadungcona`) completed through `platforms/shopee/orders/keodonmoi.py` with `completed_no_change`, `orders_scanned=0`, `error_count=0`, and `core_readback_ok=true`. Final active job readback returned `[]`; TikTok runner status `not_running`, `queue_pending=0`, `queue_processing=0`, `queue_failed=2`.
  - Follow-up Worker queue guard: added active duplicate job detection for manual order sync/date-scan, retry-label queue, Shopee Seller Center detail queue, TikTok Seller Center finance/detail queue, and generic `/api/jobs`. Duplicate active payloads now return the existing job reference instead of inserting another queued/running job. New files/paths: `apps/worker-api/src/core/orders/job-queue-core.js`, `apps/worker-api/src/routes/jobs/index.js`, `apps/worker-api/src/routes/orders/manual-sync-backfill.js`, `apps/worker-api/src/routes/labels/index.js`, `apps/worker-api/src/core/orders/shopee-seller-center-detail-core.js`, `apps/worker-api/src/core/orders/tiktok-seller-center-finance-core.js`, and regression `scripts/test-order-job-queue-dedupe.mjs`.
  - Deploy: Main Worker `huyvan-worker-api` initial OMS fix version `2aec0c03-22e5-4224-a928-f895d8c5f7a2`; follow-up duplicate job guard deployed 2026-07-09 as version `7a9241a0-c223-4f0e-b3ba-8f0eada1da0b`.
  - Verification passed: Python `py_compile` for dispatcher, TikTok order modules, and queue diagnostic; unittest `test_tiktok_runner_queue_recovery`, `test_tiktok_pull_orders_dispatch`, `test_pull_orders_new_only`, `test_job_business_log`; Worker `node --check` for all changed Worker files; scoped `git diff --check`; scoped new-diff mojibake scan; new regression `node scripts/test-order-job-queue-dedupe.mjs`; ECC `before-edit`/`after-edit`; `wrangler whoami` account `efe50fab1dd644088d681fb14a4838ae`; `wrangler deploy --dry-run`; production API/DB readback after deploy; production OMS desktop browser verification.
  - Production verification 2026-07-09 after version `7a9241a0-c223-4f0e-b3ba-8f0eada1da0b`: `/api/core/health` HTTP 200; `/api/jobs?limit=20` returned `[]`; D1 active statuses `pending/queued/picked/browser_launch_requested/browser_launched/login_checking/running/processing` returned no rows; jobs `24831` and `24832` are `completed`, `completed_no_change`, `core_readback_ok`, and used `keodonmoi.py`; OMS browser opened with profile `E:\codex-chrome-profiles\shophuyvan-test`, clicked `Lam moi`, searched order `584929295749187263`, and rendered SKU `162114_combo_2_lo_yuhao_268g`, tracking `862076372533`, carrier `J&T Express`, status `Dang giao`, revenue `105000`, and TikTok Seller Center fee source. Artifacts: `E:\shophuyvan-runtime\verification\oms-order-queue-20260709\oms-desktop-after-refresh-search-final.json` and `oms-desktop-after-refresh-search-final.png`.
  - Endpoint status: Shopee API shop `chihuy2309` remains Open Platform/Core path; no Seller Center fallback was used for API shops. TikTok shop `0909128999` is browser-helper/manual path; used TikTok Seller Center detail and card-scrape reads via local visible runner; no official TikTok order API endpoint is connected in Core for this shop.

- Public storefront full UI cleanup/redesign foundation completed 2026-07-09:
  - Scope: customer-facing website `shophuyvan.vn` home, category, and PDP UI only. Product/Warehouse Core remains the owner for product, SKU, price, stock, image, and variants. No order write, marketplace live-write, D1 schema, D1 cleanup, or Cloudflare resource deletion was performed.
  - Website files changed in `E:\WEB\website shop huy van\shophuyvan`: `apps/fe/index.html`, `apps/fe/category.html`, `apps/fe/product.html`, and `apps/fe/src/ui-pdp.js`.
  - Homepage/category cleanup: removed malformed/dead legacy card CSS and the old inline rail override, kept the shared storefront card renderer, standardized home/category product cards to square media, removed the old cheap-product scroll buttons, and removed the broken default category hero image. Category hero now uses a CSS fallback background and only applies an admin banner image when one exists.
  - Category UX fix: category title/breadcrumb now maps known slugs such as `thiet-bi-dien-nuoc` to the proper customer-facing label instead of showing raw slug text.
  - PDP cleanup: product detail bottom action bar now has a clear hierarchy: chat icon, secondary add-cart, primary Zalo order CTA. Variant modal state is owned by `body.variant-modal-open`; the bottom bar hides while the variant modal is open, and `ui-pdp.js` no longer mutates the bottom bar style inline. Dead floating-cart injection and leftover console logs were removed.
  - Deploy: Website Pages project `shophuyvan` final preview `https://f01ba531.shophuyvan1.pages.dev`, production `https://shophuyvan.vn`.
  - Production verification pass: desktop `1366x900`, tablet `820x1180`, and mobile `390x844` passed on home, `thiet-bi-dien-nuoc` category, PDP K059, and PDP K059 with variant modal open. Home loaded `94` square cards, category loaded `14` square cards, PDP K059 had `3` variant cards, no horizontal overflow, no broken images, and variant modal correctly hid the bottom bar with z-index `120`.
  - Artifacts: `E:\shophuyvan-runtime\website-full-redesign-20260709-production-f01ba531-final\summary.json` and screenshots in the same folder.
  - Claude runtime review evidence: route `/api/open-provider-runtime`, account `account_1`, CDP `9501`, bundle `E:\shophuyvan-runtime\claude-review\website-full-redesign-20260709\website-full-redesign-bundle.txt`, screenshots `home-desktop-before.png`, `home-mobile-before.png`, `category-mobile-before.png`, `product-k059-desktop-before.png`, `product-k059-mobile-before.png`, response artifact `E:\shophuyvan-runtime\claude-review\website-full-redesign-20260709\claude-response-artifact.txt`. Runtime was already closed when checked after the final deploy.
  - Verification commands passed: ECC `before-edit`/`after-edit`, JS syntax checks for PDP/card/Zalo/home modules, Vite build, Cloudflare account readback for website account `7f99645b54f99e54fbdc5189dc6309d1`, and production browser verification.
  - Still open by design: marketplace sold-count/review sync was not implemented in this UI phase. If needed, it must be a Product/Warehouse Core + marketplace API phase with endpoint proof and readback, not a UI-only patch. Existing large website files `frontend.js` and `checkout.js` remain legacy/out-of-scope until they enter a focused split phase.
  - Endpoint status: checked/used existing public catalog reads only; marketplace endpoint checked/used/permission/fallback = none; no Seller Center fallback and no marketplace live-write.

- Public storefront shared product-card + variant cleanup Turn 2 completed 2026-07-09:
  - Scope: customer-facing website `shophuyvan.vn` home/category/PDP display only. Product/Warehouse Core remains the owner for product, SKU, price, stock, image, and variants. No order write, marketplace live-write, D1 schema, D1 cleanup, or Cloudflare resource deletion was performed.
  - Core root fix: `apps/worker-api/src/core/products/public-site-catalog-core.js` now strips `Mac dinh/default` suffixes from public product titles and removes default/empty placeholder variants from a grouped product when real variants exist, even if the dirty placeholder row has a price. This fixed K059 and the K263 dirty price/variant leak at the Core catalog level.
  - Public catalog readback: `GET /api/core/products/public-catalog/K059` returns `variant_count=2`, variants `K059_THANHTRUOTTRANG` and `K059_THANHTRUOTXAM`, price `15000`, stock total `282`, and no default placeholder. `K263` now returns `variant_count=1`, price `50000`, and no dirty `MOCNHUA_TREOQUANAOK78` placeholder variant.
  - Website render changed: added shared storefront card renderer `E:\WEB\website shop huy van\shophuyvan\apps\fe\src\lib\product-card.js`; homepage `top-products-home.js`, fallback `ui-home.js`, and `category.html` now use the same grouped-card UI with variant badges, price range, image fallback, skeleton, empty, and error states.
  - Reliability/UI fixes: homepage rail images now load eagerly with `referrerpolicy=no-referrer` and fallback image; category now calls the shared API helper with timeout/retry instead of raw fetch; PDP disabled the extra runtime floating cart button so it no longer overlaps mobile variants.
  - Deploy: Main Worker `huyvan-worker-api` final version `90e6e6e0-14ee-4bc0-a799-c0e9c42eb39d`; Website Pages project `shophuyvan` final preview `https://ca91c6a6.shophuyvan1.pages.dev`, production `https://shophuyvan.vn`.
  - Production verification pass: home desktop `1366x900`, tablet `820x1180`, mobile `390x844` loaded 84-94 product cards, `#grid=24`, image samples loaded `12/12`, no skeleton/error state, no `Mac dinh/default`, and no horizontal overflow. Category `boc may giat` loaded 8 grouped cards on desktop/tablet/mobile, image samples `8/8`, no empty/error state, no overflow. PDP K059 mobile has `floatCart=false`, bottom bar present, no default placeholder text, no overflow, and Zalo button present.
  - Artifacts: `E:\shophuyvan-runtime\website-redesign-turn2-20260709-production-final\summary.json`, screenshots in the same folder, and `product-k059-mobile-after-floating-cart.png`.
  - Claude redesign guidance reused from prior root review: route `/api/open-provider-runtime`, account `account_19`, CDP `9519`, bundle `E:\shophuyvan-runtime\claude-review\website-redesign-root-20260709\website-redesign-root-bundle.txt`, response `E:\shophuyvan-runtime\claude-review\website-redesign-root-20260709\claude-response.md`.
  - Still open by design: this is structural storefront cleanup/redesign foundation, not the final full visual redesign. Next phase should redesign the desktop/mobile shells more deeply, replace oversized legacy sections, and split remaining large website files `frontend.js` and `checkout.js` when they enter scope.
  - Endpoint status: checked/used `GET /api/core/products/public-catalog` and `GET /api/core/products/public-catalog/:id`; marketplace endpoint checked/used/permission/fallback = none; no Seller Center fallback.

- Purchase invoice UI filter/readability + duplicate upload guard completed 2026-07-09:
  - Scope: Product/Purchase invoice screen under `/pages/admin-products.html#invoice`. Purchase invoice save/list remains owned by Worker/Core route `apps/worker-api/src/routes/finance/invoices.js`; UI only renders invoice fields returned by `/api/invoices`.
  - UI changed: invoice upload/list area now uses the ShopHuyVan dark design tokens, high-contrast panel/card styling, no native `alert()`/`confirm()`, and cache-buster `invoice-ui-20260709i`.
  - Filter changed: saved invoice list now has separate filters for general keyword, `Tên người mua hoặc MST`, month, duplicate invoice status, and MST quick chips. Production test filtered `079079009657` to `1/46` invoice and every visible row matched that tax code.
  - Duplicate guard: `/api/save-invoice` now normalizes invoice number, checks existing `purchase_invoices.invoice_no` before R2 upload, returns HTTP `409` with `error=duplicate_invoice`, and no longer silently overwrites old rows. New save payload persists `buyer_name`; migration files added `purchase_invoices.buyer_name`.
  - Existing data note: historical invoices did not store buyer name, so existing rows show `Chưa đọc được tên`; new uploads store buyer name when parser can read it. MST filter works for old and new rows.
  - Deploy: Main Worker `huyvan-worker-api` version `ba25ebd2-c2df-4cee-ace0-40aa1ab4c614`; Static FE `shophuyvan-analytics` current version `b2cc5267-ceac-4511-9079-3fdada8475dd`.
  - Final layout fix after repeated production screenshots: old invoice `table/tr/td` and intermediate grid row implementations were removed from the saved-list surface. The saved invoice list now renders semantic `invoice-card` items with card header, buyer/MST/invoice/date meta grid, product mini-cards, and separate actions. `invoice-confirm-table` remains a normal table only for the upload confirmation preview.
  - Verification pass: syntax checks for invoice JS and Worker route, `node scripts/test-purchase-invoice-duplicate-guard.mjs`, `node scripts/test-ui-design-system-guard.mjs`, scoped mojibake scan, scoped `git diff --check`, ECC `before-edit`, `after-edit`, static deploy, production asset readback, and production browser verification. Current production HTML references cache-buster `invoice-ui-20260709i`; production `invoice-list.js` contains `invoice-card` and no legacy saved-list selectors `invoice-list-grid`, `invoice-list-row`, `invoice-list-cell`, `invoice-list-head-row`, or `invoice-list-table`.
  - Production UI verification: opened `https://shophuyvan-analytics.nghiemchihuy.workers.dev/pages/admin-products#invoice` with profile `E:\codex-chrome-profiles\shophuyvan-test`. Desktop `1366x900`, tablet `820x1180`, and mobile `390x844` all showed `46` invoice cards, no white native table blocks, no horizontal page overflow, and no old grid/table saved-list layout.
  - Artifacts: final card-layout verification `E:\shophuyvan-runtime\verify\invoice-ui-card-20260709\responsive-results.json`, `desktop-viewport.png`, `tablet-viewport.png`, `mobile-viewport.png`, and production asset `invoice-list-i.prod.js`; earlier repro/hotfix artifacts remain under `E:\shophuyvan-runtime\verify\invoice-ui-20260709`, `E:\shophuyvan-runtime\verify\invoice-ui-hotfix-20260709`, and `E:\shophuyvan-runtime\verify\invoice-ui-claude-fix2-20260709`.
  - Claude runtime review evidence: initial duplicate/filter review used route `/api/open-provider-runtime`, account `account_1`, CDP `9501`, bundle `E:\shophuyvan-runtime\claude-review\20260709-invoice-ui-duplicate\invoice-ui-duplicate-bundle.txt`, screenshot `C:\Users\Admin\AppData\Local\Temp\codex-clipboard-f1ac4eb8-b6ee-40ba-8699-9eca1282d2d8.png`, response artifact `E:\shophuyvan-runtime\claude-review\20260709-invoice-ui-duplicate\claude-response-artifact.txt`; final UI repair review used account `account_19`, CDP `9519`, bundle `E:\shophuyvan-runtime\claude-review\20260709-invoice-layout-claude-fix4\invoice-layout-claude-fix4-bundle.txt`, screenshots `original-user-white-cell-bug.png`, `after-divgrid-desktop-still-ugly.png`, `after-divgrid-tablet-still-ugly.png`, `after-divgrid-mobile.png`, and response artifact `E:\shophuyvan-runtime\claude-review\20260709-invoice-layout-claude-fix4\claude-response-account19-newchat-artifact.txt`.
  - Endpoint status: checked/used `/api/invoices`, `/api/save-invoice`, `/api/parse-invoice`, `/api/invoice-file`, `/api/invoices/download-all`; marketplace endpoint checked/used/permission/fallback = none; no Seller Center fallback and no marketplace live-write.

- Public storefront default-variant cleanup and PDP root Turn 1 completed 2026-07-09:
  - Scope: customer-facing website `shophuyvan.vn` product detail/catalog only. Product/Warehouse Core remains the owner for product, SKU, price, stock, image, and variants. No order write, marketplace live-write, D1 schema, D1 cleanup, or Cloudflare resource deletion was performed.
  - Root data fix: `apps/worker-api/src/core/products/public-site-catalog-core.js` now removes default placeholder variants such as `Mac dinh/default` only when they are zero-price and zero-stock and the product group has real variants. This is filtered in Core public catalog, not hidden by CSS.
  - K059 production API readback: `GET /api/core/products/public-catalog/K059` returns `variant_count=2`, variants `MAU TRANG K059` and `MAU XAM K059`, `default_variant_hits=[]`, price range `15000..15000`, stock total `282`.
  - PDP root cleanup: website product detail now has one bottom bar owner only. The duplicate runtime-injected `#shv-sticky-cta` and its `/checkout.html` branch were removed from `apps/fe/src/ui-pdp.js`.
  - Zalo order owner: `apps/fe/src/lib/zalo-order.js` builds the product Zalo message and binds `#btn-buy-now`; `product.html` no longer carries the old inline Zalo order script or `#shv-cta-buy` binding.
  - PDP module split: `ui-pdp.js` was reduced below 30KB by extracting pricing/customer helper, media helper, cart/toast helper into `apps/fe/src/lib/pdp-pricing.js`, `apps/fe/src/lib/pdp-media.js`, and `apps/fe/src/lib/pdp-cart.js`. Existing unrelated large files `checkout.js` and `frontend.js` remain outside this PDP scope.
  - Deploy: Main Worker `huyvan-worker-api` version `742f6e38-956d-4c1a-869e-5d9e242726e1`; Website Pages project `shophuyvan` preview `https://b216ef78.shophuyvan1.pages.dev`, production `https://shophuyvan.vn`.
  - Production browser verification: desktop `1366x900`, tablet `820x1180`, and mobile `390x844` pass. Real PDP network hits `https://huyvan-worker-api.nghiemchihuy.workers.dev/api/core/products/public-catalog/K059`, not legacy `/public/products`; `variant_count=2`; no `Mac dinh/default` in product variants or inline choices; exactly one `.shv-bottom-bar`; `#shv-sticky-cta=0`; no `/checkout.html` text; click `Nha^n Zalo dat hang` opens a `zalo.me` URL; no horizontal overflow.
  - Artifacts: `E:\shophuyvan-runtime\website-core-production-verify-20260709-product-grouping\api-readback-k059-default-filter.json`, `product-k059-default-filter-browser-final.json`, `product-k059-root-turn1-production-final.json`, and screenshots `product-k059-root-turn1-final-*.png`.
  - Claude redesign review evidence: route `/api/open-provider-runtime`, account `account_19`, CDP `9519`, bundle `E:\shophuyvan-runtime\claude-review\website-redesign-root-20260709\website-redesign-root-bundle.txt`, response `E:\shophuyvan-runtime\claude-review\website-redesign-root-20260709\claude-response.md`, runtime closed after use. Claude recommendation: finish Turn 1 data/CTA cleanup first, then structural shared component extraction, then full visual redesign.
  - Still open by design: full visual redesign is not complete yet. Next phase should fix homepage spinner/error state, shared product-card/variant-picker, desktop thumbnail rail/sticky buy box, mobile bottom-sheet polish, and category empty/error retry states.
  - Endpoint status: checked/used `GET /api/core/products/public-catalog` and `GET /api/core/products/public-catalog/:id`; marketplace endpoint checked/used/permission/fallback = none; no Seller Center fallback.

- Public storefront product grouping completed 2026-07-09:
  - Scope: customer-facing product catalog only. Product/Warehouse Core remains the owner for product, SKU, price, stock, image, and variants. No order write, marketplace live-write, D1 schema, D1 cleanup, or Cloudflare resource deletion was performed.
  - Root fix: `GET /api/core/products/public-catalog` now returns grouped public products instead of one card per SKU row. Group key priority is model code such as `K142`, then platform listing id, then normalized product name. Legacy SKU/detail ids still resolve to the parent group and preselect the requested variant.
  - Main Worker route owner: `apps/worker-api/src/core/products/public-site-catalog-core.js` and `apps/worker-api/src/routes/core-data/index.js`.
  - Website render changed: homepage/category cards show grouped product links, `price_range`, and variant badges such as `10 phan loai`; product detail shows inline variant choices and opens the existing variant modal from the grouped Core payload.
  - Website files touched: `apps/fe/src/top-products-home.js`, `apps/fe/category.html`, `apps/fe/product.html`, `apps/fe/src/product-variants-inline.js`.
  - Deploy: Main Worker `huyvan-worker-api` version `6acb9ac0-7256-4de2-a5c8-bfd1ea696343`; Website Pages project `shophuyvan` preview `https://6b3399d5.shophuyvan1.pages.dev`, production `https://shophuyvan.vn`.
  - Production API readback: query `boc may giat` returns grouped product `K142` with `variant_count=10`, price range `70000..90000`, and sample variant SKUs including `CUATREN5KGMEO`; detail `CUATREN5KGMEO` returns parent `K142`, `requested_variant_sku=CUATREN5KGMEO`, and `variant_count=10`.
  - Production browser verification: desktop `1366x900`, tablet `820x1180`, and mobile `390x844` have no horizontal overflow. Category `boc may giat` shows 8 grouped products, only one `K142` card, and badge `10 phan loai`. Product page old SKU `CUATREN5KGMEO` shows inline variant choices and modal with 10 variant buttons. Core/browser CORS readback is clean; only external pixel aborts were observed on mobile home/product.
  - Artifacts: `E:\shophuyvan-runtime\website-core-production-verify-20260709-product-grouping\api-readback-product-grouping.json`, `browser-verify-product-grouping-final.json`, `mobile-category-recheck-final.json`, `mobile-home-recheck-final.json`, `mobile-product-detail-recheck-final.json`, `product-variant-ui-final.json`, and screenshots in the same folder.
  - Claude review evidence: route `/api/open-provider-runtime`, account `account_17`, CDP `9517`, bundle `E:\shophuyvan-runtime\claude-review\website-product-group-ui-20260709\website-product-group-ui-bundle.txt`, screenshot from user, response `claude-response.md`. Claude advised fixing grouping correctness before the larger desktop/mobile redesign.
  - Still open by design: full public website redesign must be a separate root UI phase with explicit desktop and mobile layouts/components. Do not present this checkpoint as the final visual redesign.
  - Endpoint status: checked/used `GET /api/core/products/public-catalog` and `GET /api/core/products/public-catalog/:id`; no marketplace endpoint, permission, Seller Center fallback, checkout/order write, or D1 mutation.

- Public storefront legacy auth/API detach completed 2026-07-09:
  - Scope: customer-facing storefront only. Product/Warehouse Core remains the sole product/price/stock owner; no order write, marketplace write, D1 schema, D1 cleanup, or Cloudflare resource deletion was performed.
  - Homepage account/login/register/member entry points and the quick-register banner/modal were removed. The header and mobile sidebar now expose Zalo `0933190000` instead.
  - Product add-to-cart no longer loads or calls quick-register. Legacy customer tokens/profile data are cleared when the public API gateway initializes, and public pricing ignores wholesale/member state left in browser storage.
  - `apps/fe/src/lib/api.js` now defaults to Main Core and never attaches legacy customer authorization headers. `apps/fe/src/lib/flashPricing.js` no longer calls the old flash-pricing API; it reads the public price fields already supplied by Product Core.
  - Website Pages final deploy: project `shophuyvan`, preview `https://529922c8.shophuyvan1.pages.dev`, production `https://shophuyvan.vn`.
  - Production verification pass: desktop `1366x900`, tablet `820x1180`, mobile `390x844`; no horizontal overflow, no login/register/member copy, no quick-register popup, stale customer tokens are removed, product add-to-cart stores one local cart row, and Zalo redirect is valid.
  - Network verification after injecting legacy customer tokens: `oldApiRequests=[]`; Product Core public catalog list/detail responses returned HTTP `200`; browser console errors `0`. Category/cart/checkout also loaded without old API requests or legacy auth copy.
  - Verification artifact: `E:\shophuyvan-runtime\website-core-production-verify-20260709\legacy-auth-detach-final.json` with final screenshots in the same folder.
  - Claude review evidence: route `/api/open-provider-runtime`, account `account_17`, CDP `9517`, bundle and screenshots under `E:\shophuyvan-runtime\claude-review\website-legacy-auth-detach-20260709`, response `claude-response.md`. Claude selected incremental caller detach over deleting the entire legacy Worker.
  - Legacy retained for later caller audit: direct customer/flash fallback code still exists in dormant old pages and `workers/shv-api`; it is not reachable from the active public storefront flow. Existing unrelated deletion `workers/shv-api/src/modules/orders/order-notify.js` remains untouched.
  - D1 impact: zero new table/write and no cleanup mutation. Last recorded Main D1 size remains `209289216` bytes; old D1 resources remain rollback hold.
  - Endpoint status: checked/used `GET /api/core/products/public-catalog` and detail route; both returned `200`. Marketplace endpoints, permissions, Seller Center fallback, checkout/order write = none.

- Public website storefront -> Product/Warehouse Core bridge completed 2026-07-08:
  - Architecture decision after Claude review: keep `E:\WEB\website shop huy van\shophuyvan` as a separate public storefront repo/deploy, while Product/Warehouse Core in `E:\shophuyvan-analytics` remains the only product data owner. Do not move storefront files into the analytics repo merely to share data.
  - Main Worker added customer-safe read routes `GET /api/core/products/public-catalog` and `GET /api/core/products/public-catalog/:id`. Responses omit purchase cost and internal Product Core fields.
  - Website homepage, category, product detail, related products, and cheap-product fallback now read the public Core catalog. Production browser readback across home/product/category recorded `oldApiRequests=[]`; Core catalog responses were HTTP 200.
  - Old website banner/flash-sale data is not copied into Main D1. Banner is hidden and flash sale is disabled until those features have a real Core owner. Categories use the storefront static `assets/categories.json`.
  - Checkout/order creation was removed from the storefront flow. Product/cart/checkout actions now prepare an order summary and open Zalo `0933190000`; the old `checkout.js` is not loaded.
  - Product tour no longer auto-starts and cannot cover the purchase action unless explicitly enabled with `tour=1` or `shv_tour_enabled=1`.
  - Security cleanup in the active storefront bundle: removed the legacy client-side shipping token and removed `/public/settings` fetch. No token value is logged or copied to the main system.
  - Main Worker deploy: `huyvan-worker-api` version `46ebdf4a-89c5-48d6-8a9a-4f45467f55fa`.
  - Website Pages deploy: project `shophuyvan`, latest preview `https://1f52aa49.shophuyvan1.pages.dev`, production `https://shophuyvan.vn`.
  - Production verification pass: desktop `1366x900`, tablet `820x1180`, mobile `390x844`; no horizontal overflow, product title/price/stock render, no tour overlay, category has product cards, cart/checkout show Zalo actions, Zalo redirect is valid, console errors `0`.
  - Artifacts: `E:\shophuyvan-runtime\website-core-production-verify-20260708\verify-results-final.json`, `legacy-api-detach-final.json`, and screenshots in the same folder.
  - Claude review artifacts: `E:\shophuyvan-runtime\claude-review\website-bridge-20260708\brief.txt` and `claude-page-text.txt`. Recommendation was hybrid deployment separation with zero independent website data ownership, no duplicate web product/order tables, and explicit D1 retention.
  - D1 impact: no schema/table/write was added for the website. Main D1 remains `huyvan-analytics-db-cleanrepack-20260705`; last recorded size remains `209289216` bytes. Old D1 resources remain rollback hold and were not deleted.
  - Legacy still isolated, not deleted: `workers/shv-api` admin/cron/social/Shopee code remains in the website repo and was not redeployed in this pass. The active storefront sales flow no longer calls it. Before any future old-Worker deploy, rotate/move hardcoded Worker credentials to Cloudflare secrets, disable cron triggers, then 410/redirect old admin routes. Existing unrelated deletion `workers/shv-api/src/modules/orders/order-notify.js` was not touched.
  - Endpoint status: checked/used `GET /api/core/products/public-catalog` and `GET /api/core/products/public-catalog/:id`; both production readbacks HTTP 200. Marketplace endpoint/permission/fallback = none; no marketplace live-write, Seller Center fallback, order write, or D1 cleanup.

- Product invoice menu entry restored 2026-07-08:
  - Scope: Product Master navigation/UI only. Product/Invoice save logic, `/api/parse-invoice`, `/api/save-invoice`, `/api/invoices`, D1 schema, and marketplace endpoints were not changed.
  - User issue: operator could not find the purchase invoice save area. Production check confirmed `#tab-invoice` existed and `/pages/admin-products.html#invoice` opened it, but Product sidebar had no visible invoice link.
  - UI changed: `apps/fe/layout/sidebar.html` now adds `Hóa đơn nhập hàng` under Product, linking to `/pages/admin-products.html#invoice`; `apps/fe/layout/shell-loader.js` now supports hash-specific active state with `data-shell-hash="#invoice"` and refreshes sidebar active state on `hashchange`.
  - Deploy: Static FE `shophuyvan-analytics` final version `92eb9c0a-e591-4e14-84ac-c03070c51c06`. Main Worker and Chat Worker were not deployed.
  - Verification: asset readback confirms sidebar has `admin-products.html#invoice` and shell-loader uses `workspace-shell-20260708-invoice-menu`; production browser with `E:\codex-chrome-profiles\shophuyvan-test` verified desktop `1366x900`, tablet `820x1180`, and mobile `390x844`. Desktop clicks the link directly; tablet/mobile open the shell menu first, then click `Hóa đơn nhập hàng`; all land on `#invoice`, show `tab-invoice`, mark invoice link active, unmark base Product link, and have no horizontal overflow.
  - Artifacts: `E:\shophuyvan-runtime\production-verify\20260708-invoice-entry-check\invoice-entry-check.json`, `E:\shophuyvan-runtime\production-verify\20260708-invoice-menu-92eb9c0a\invoice-menu-verify.json`, `E:\shophuyvan-runtime\production-verify\20260708-invoice-menu-92eb9c0a\invoice-menu-real-click-mobile-tablet.json`, screenshots in the same folder.
  - Claude runtime review evidence: `runtime_route_used=/api/open-provider-runtime`, `account_id=account_1`, `cdp_port=9501`, bundle `E:\shophuyvan-runtime\claude-review\20260708-invoice-entry-menu\invoice-entry-menu-bundle.txt`, screenshots `default.png` and `invoice_hash.png`, response artifact `E:\shophuyvan-runtime\claude-review\20260708-invoice-entry-menu\claude-response.json`.
  - Endpoint status: marketplace endpoint checked/used/permission/fallback = none; no shop API, Seller Center, live-write, or D1 cleanup. Existing dirty Worker/Core files `apps/worker-api/src/core/products/core-product-read-core.js` and `apps/worker-api/src/routes/core-data/index.js` were not touched.

- Import SKU Shopee legacy page cleanup completed 2026-07-08:
  - Scope: Product/SKU UI cleanup only. Product/Warehouse Core remains the owner for product/SKU/import data; no Worker route, schema, marketplace endpoint, or live-write changed.
  - User request: remove the `Import SKU Shopee -> Analytics` screen if it is not important.
  - Caller audit: tracked repo references were limited to the page itself, its CSS/JS, auth role map, shell lane map, and sidebar link. `E:\shophuyvan-python-automation\oms_python` had no caller for `import-sku-tool`, `sales_info`, or `media_info`.
  - Reason deleted: the page was a legacy standalone light UI that asked for a manual API URL, parsed Shopee Excel in the browser, used `alert()`/`confirm()`, and posted directly to `/api/products`, bypassing the Product/Warehouse Core import discipline.
  - Deleted files: `apps/fe/pages/import-sku-tool.html`, `apps/fe/js/features/import-sku-tool/import-sku-tool-inline-1.js`, `apps/fe/css/features/import-sku-tool/import-sku-tool-inline-1.css`.
  - Updated callers: removed `import-sku-tool` from `apps/fe/layout/sidebar.html`, `apps/fe/layout/shell-loader.js`, and `apps/fe/js/auth/auth-guard.js`.
  - Endpoint status: marketplace endpoint checked/used/permission/fallback = none; no Shopee/Lazada/TikTok endpoint change and no Seller Center fallback.
  - Local verification pass: ECC `before-edit` and `after-edit`, syntax checks for `shell-loader.js` and `auth-guard.js`, `node scripts/test-ui-design-system-guard.mjs`, scoped caller scans across `apps`, `docs`, `scripts`, and `E:\shophuyvan-python-automation\oms_python`, scoped mojibake diff scan, and scoped `git diff --check` with only existing LF/CRLF warnings.
  - Static FE deployed: `shophuyvan-analytics` version `1a4420fd-8d8c-4f94-b08c-7f42e73a1657`. Main Worker and Chat Worker were not deployed because this pass only removed a static legacy UI page and nav wiring.
  - Production readback: cache-busted `sidebar.html`, `shell-loader.js`, and `auth-guard.js` no longer contain `import-sku-tool`; old `/pages/import-sku-tool.html` returns HTTP 404.
  - Production UI verification: authenticated Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`; `/pages/sku` opened on desktop `1366x900`, tablet `820x1180`, and mobile `390x844`; menu/body had no `Import SKU` text, no `[data-shell-page="import-sku-tool"]`, no login redirect, and no horizontal overflow. Artifacts: `E:\shophuyvan-runtime\production-verify\20260708-import-sku-cleanup-1a4420fd\browser-verify.json`, `desktop.png`, `tablet.png`, `mobile.png`.
  - Claude runtime review evidence: `runtime_route_used=/api/open-provider-runtime`, `account_id=account_1`, `cdp_port=9501`, bundle `E:\shophuyvan-runtime\claude-review\20260708-import-sku-tool-cleanup\import-sku-tool-cleanup-bundle.txt`, screenshot `C:\Users\Admin\AppData\Local\Temp\codex-clipboard-5ce981bb-316d-49a3-8457-b5cfd9272e4c.png`, response artifact `E:\shophuyvan-runtime\claude-review\20260708-import-sku-tool-cleanup\claude-response.json`.

- Report owner filter and historical import completed 2026-07-08:
  - Scope: Finance/report Core + Report Upload UI. Core owner is `apps/worker-api/src/routes/reports/index.js` / `platform_reports`; UI only renders fields returned by Worker.
  - User request: import historical files from `D:\Doanh Thu 2023 -2024` and `D:\thuế 2025`, and filter reports by account owner name.
  - Changed: `platform_reports` dynamic columns `account_owner_name` and `account_owner_source`; upload reads owner from PDF text or safe shop mapping for Excel; owner names are normalized uppercase/no-accent for filtering; `/api/reports` and `/api/report-summary` accept `account_owner`/`owner`; Report Upload adds the owner select and shows owner under each row shop.
  - Data rule: PDF owner from account owner / `Client Name` wins. Excel without owner uses explicit mapping only for known stable shops. `khogiadungcona` is not force-mapped because real files show owner changes by period.
  - Import result: manifest `E:\shophuyvan-runtime\report-import\manifest-20260708-115408.json`; processed 195 operations, all `ok` (194 income reports + 1 TikTok expense invoice). Also updated legacy blank Lazada owner metadata by shop mapping in D1, then removed duplicate import row `id=927` for Shopee `chihuy1984` 2025-08 after dry-run/readback confirmed the same amount already existed under the standard file name.
  - Local source file organization: source reports from `D:\Doanh Thu 2023 -2024` and `D:\thuế 2025` were moved into `D:\Bao cao doanh thu - da sap xep` using `year\owner\month`; canonical files `196`, duplicates/source packages/temp files `20`, needs-review files `38`. Original source roots now have `0` files. Move logs: `E:\shophuyvan-runtime\report-file-sort\move-results-20260708-125125.json` and `E:\shophuyvan-runtime\report-file-sort\leftover-finish-20260708-125305.json`.
  - Skipped source files: Tiki not supported yet 31, image 1, zip source packages 4, Office temp 1, duplicate hash 1, unreadable/broken PDFs 6, local duplicate income groups 13, already-existing income groups 2.
  - Production readback 2023-01..2025-12: 198 rows total; by type `income=195`, `expense=2`, `phi-dau-thau=1`; by platform `shopee=132`, `lazada=38`, `tiktok=28`; owner buckets `NGHIEM CHI HUY=176`, `LUU LE VAN=11`, `LUU THE HAI=11`, blank owner `0`.
  - Owner filter readback: `NGHIEM CHI HUY` returns 176 rows, gross `11,626,290,040`, payout `9,952,804,268`; `LUU LE VAN` returns 11 rows, gross `88,182,000`, payout `70,943,336`; `LUU THE HAI` returns 11 rows, gross `298,896,900`, payout `246,229,721`.
  - Deploy versions: Worker API `huyvan-worker-api` final version `eafd8d50-01cc-42f1-b7f6-69560680576c`; Static FE `shophuyvan-analytics` version `ca731c5a-6016-480b-9c47-ca8698bac96d`.
  - Production UI verification: authenticated Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`; Report Upload opened on desktop/tablet/mobile and owner select was visible with options `LUU LE VAN`, `LUU THE HAI`, `NGHIEM CHI HUY`. Selecting `LUU LE VAN` on desktop returned 11 visible rows and each row showed `Nguoi dung ten: LUU LE VAN`. Artifacts: `E:\shophuyvan-runtime\ui-verification\report-owner-filter-20260708-chrome`.
  - Tests pass: Worker syntax checks, FE history syntax check, `node scripts/test-tiktok-report-parser.mjs`, `node scripts/test-report-storage-core.mjs`, `node scripts/test-ui-design-system-guard.mjs`, upload route fake-env SQL placeholder check, scoped mojibake scan, `git diff --check`, ECC `before-edit` and `after-edit`. Full `npm --prefix apps/worker-api test` still has an unrelated Product Core assertion about canonical view filter.
  - Endpoint status: no marketplace endpoint change, no marketplace live-write, no Seller Center fallback. This pass imported local files into report storage only.

- Static FE canonical path restore 2026-07-08:
  - Scope: frontend route/script cleanup only. Product Knowledge and Train AI already had the new UI content in canonical files under `apps/fe`; this pass moved callers back from dated temporary assets to canonical `apps/fe` routes.
  - UI changed: `apps/fe/pages/product-knowledge.html` now loads `product-knowledge.js`; `apps/fe/pages/chat-ai-playground.html` now loads `chat-ai-playground.js`; sidebar/home/settings/core-page detection now point to `/pages/product-knowledge.html`. Product Knowledge CSS cache versions were bumped and badge/sidebar contrast was hardened after production detector found low-contrast states.
  - Compatibility note: dated duplicate files were not deleted in this pass because the repo still has broad dirty completed deploy groups; cleanup/delete should be handled with a separate caller audit and `shophuyvan-cleanup-guard`.
  - Endpoint status: marketplace endpoint checked/used/permission/fallback = none; no shop API permission change and no live-write.
  - Local verification pass in this pass: node syntax checks for touched FE/test JS, `node scripts/test-ui-design-system-guard.mjs`, `node scripts/test-product-core-workflow.mjs`, scoped `git diff --check`, scoped mojibake scan, and caller scan for dated Product Knowledge/Train AI routes.
  - Static FE deployed: `shophuyvan-analytics` final version `b1b19620-9385-41ce-8fdf-0e9f87d8f73c`. Main Worker/Chat Worker were not deployed because this pass only changed FE/static UI assets.
  - Production readback: Product Knowledge and Train AI pages return HTTP 200 and load canonical `product-knowledge.js` / `chat-ai-playground.js`; Product Knowledge CSS assets contain the new contrast and cache-buster markers.
  - Production UI verification: authenticated Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`; desktop `1366x900`, tablet `820x1180`, and mobile `390x844` opened `/pages/product-knowledge.html`, `overflowX=false`, no forbidden technical text, no bad controls, and detector `failed=0`.
  - Verification artifacts: `E:\shophuyvan-runtime\ui-verification\ui-core-detector\20260708-product-knowledge-final-b1b19620\summary.json`, plus desktop/tablet/mobile screenshots in the same folder.

- OMS order time column + toolbar cache fix deployed/verified 2026-07-07:
  - Core owner: Order Core/read-model. UI only renders fields returned by `/api/orders`; it does not invent marketplace deadlines. Current production list response has `order_date` and `source_updated_at`, but no `ship_by_date`/deadline field, so the row shows `Dat luc` plus `Cap nhat`; `Han xu ly` will appear only when Core/API provides a real deadline field.
  - User issues fixed: OMS order list now has a `Thoi gian` column like the ShipXanh reference, showing order time/date on every row; toolbar module cache was bumped so buttons in the marked action strip no longer load stale handlers.
  - UI changed: `apps/fe/js/modules/oms-order-time.js`, `apps/fe/js/modules/oms-render.js`, `apps/fe/css/oms-dashboard/oms-order-time.css`, `apps/fe/css/oms-dashboard/order-card-v2.css`, `apps/fe/css/oms-dashboard/oms-dashboard.css`, `apps/fe/js/modules/oms-notifications.js`, `apps/fe/js/oms-dashboard/oms-main.js`, `apps/fe/js/features/oms-dashboard/oms-dashboard-inline-1.js`, `apps/fe/pages/oms-dashboard.html`.
  - Notification guard changed: browsers without `window.Notification` no longer crash OMS init; orders still load and toolbar handlers still attach.
  - Tests pass: node syntax checks for scoped OMS JS files, `node scripts/test-ui-design-system-guard.mjs`, scoped `git diff --check`, direct `renderOrderTimeCell` smoke test, static FE deploy preflight with Cloudflare account `efe50fab1dd644088d681fb14a4838ae`.
  - Static FE deployed: `shophuyvan-analytics` version `6f2d38de-beb4-4133-b1e6-cad8a0bd59ea`. Main Worker/Chat Worker were not deployed because this pass only changed FE/static OMS UI.
  - Production API readback: `/api/orders?page=1&limit=1&oms_status=PENDING` returned `order_date=2026-07-07 21:56:37`, `source_updated_at=2026-07-07 21:57:00`, and no deadline field in the list payload.
  - Production UI verification: authenticated Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`; desktop `1366x900`, tablet `820x1180`, and mobile `390x844` opened `/pages/oms-dashboard` with version query, rendered 200 rows and 200 `.oms-time-cell` entries, first row time text matched `HH:mm DD/MM/YYYY`, and body had no horizontal overflow. Desktop toolbar verification: after selecting one order, `btnPrepare`, `btnPacked`, `btnHandedOver`, `btnPickList`, and `btnLabelSettings` were enabled; safe click test produced confirm prompts for the three state-changing buttons without executing them; `Kho tem in` opened the label modal; `Bang soan hang` opened the pick-list modal with content.
  - Verification artifacts: `E:\shophuyvan-runtime\production-verify\20260707-oms-time-toolbar-6f2d38de\summary.json`, `desktop.png`, `tablet.png`, `mobile.png`.
  - Endpoint status: marketplace endpoint checked/used/permission/fallback = none; no shop API permission change and no marketplace live-write. Claude runtime review was not completed in this pass because the local ImageFlow Claude provider route timed out earlier; no Gemini fallback was used for UI/code review.

- Product Knowledge needs-resync filter correction deployed/verified 2026-07-07:
  - Core owner: ImageFlow DNA -> Product Knowledge -> Chat AI. Product Knowledge remains read/sync only; product truth still belongs in ImageFlow/DNA, not in a second manual knowledge store.
  - User issue fixed: clean historical rows with `is_stale=1` were incorrectly grouped into the operator filter `Cần đồng bộ lại`, making the screen look like 27+ product facts were broken. Backend now treats `attention=needs_resync` as actual source text quality failure only: `text_quality_status=needs_resync`.
  - Backend changed: `apps/worker-api/src/core/products/product-knowledge-query-core.js` now separates old/superseded rows from source-corrupt rows. `quality=usable` excludes only real `needs_resync` rows; `attention=needs_resync` returns only rows needing ImageFlow source resync.
  - UI changed: `apps/fe/js/product-knowledge/product-knowledge-status.js` labels clean stale rows as `Bản cũ đã được thay thế.`; rows with `knowledge_review_required` show `ImageFlow vừa cập nhật, cần xem lại.`; only source-corrupt rows show `Cần đồng bộ lại từ ImageFlow.` Cache versions updated for Product Knowledge status, lineage, and visuals scripts in both Product Knowledge HTML files.
  - Regression test updated: `scripts/test-product-core-workflow.mjs` now includes a clean stale fixture and asserts the needs-resync filter does not include it.
  - Tests pass: `node scripts/test-product-core-workflow.mjs`, `node scripts/test-chat-product-context.mjs`, `node scripts/test-ui-design-system-guard.mjs`, node syntax checks for touched Product Knowledge Worker/FE/test files, scoped `git diff --check`, scoped mojibake scan, ECC `before-edit` and `after-edit`. Hook still reports legacy `console_log` in `scripts/test-order-workflow-guard.mjs`.
  - Deploy versions: Main Worker `huyvan-worker-api` `862638e1-d14b-41fe-bad1-17fe519d308b`; Static FE `shophuyvan-analytics` `c82c36f0-63f6-48b6-a35a-e92fe1437190`. Chat Worker was not deployed in this pass because chat logic was not changed.
  - Production API readback: `attention=needs_resync` now returns exactly 1 row, `id=277`, `sku=BOMACHQUATK242_PIN3A`, `text_quality_status=needs_resync`, `text_quality_reason=source_text_corrupt`, `is_stale=false`. `quality=needs_resync` returns the same 1 row. Current usable ImageFlow readback returns clean current rows with `text_quality_status=ok`.
  - Production UI verification: `/pages/product-knowledge-20260707.html` in Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`; choosing `Cần đồng bộ lại` and pressing `Lọc` fetched `attention=needs_resync` and rendered exactly 1 row, no broken `C?ng/d?ng/m?ch/qu?t` markers. Desktop `1366x900`, tablet `820x1180`, and mobile `390x844` all had no horizontal overflow.
  - Production label helper probe: `is_stale=true` returns `Bản cũ đã được thay thế.`, `text_quality_status=needs_resync` returns `Cần đồng bộ lại từ ImageFlow.`, and `knowledge_review_required=true` returns `ImageFlow vừa cập nhật, cần xem lại.`
  - Verification artifacts: `E:\shophuyvan-runtime\production-verify\20260707-product-knowledge-needs-resync-filter-c82c36f0\summary.json`, `ui-filter-summary.json`, and desktop/tablet/mobile screenshots in the same folder.
  - Claude runtime review: blocked for this pass because `http://127.0.0.1:7096/api/local-ai-gateway/providers` timed out. No Gemini fallback was used for ShopHuyVan UI/code review. Endpoint status: marketplace endpoint checked/used/permission/fallback = none; no shop API permission change and no marketplace live-write.

- QR scan camera hardening deployed/verified 2026-07-07:
  - Core owner unchanged: Order Core scan lookup + Order Status Core. This follow-up only strengthens the phone camera reader in `apps/fe/pages/scan-qr.html`; no ship/arrange/cancel/refund/handover/live-write was performed.
  - UI changed: phone scanner now runs native `BarcodeDetector` and ZXing `BrowserMultiFormatReader` together, enables ZXing `TRY_HARDER`, requests high-resolution rear camera (`1920x1080` ideal), applies continuous focus/exposure and light zoom when supported, and tries a cropped/upscaled reticle frame for small QR labels.
  - Operator copy changed: camera permission/open failures now show Vietnamese business guidance instead of raw codes such as `insecure_context` or `camera_not_found`; after long scanning the phone tells the operator to use light, move closer, or enter the printed code.
  - Tests pass: inline script parse for `scan-qr.html`, `node scripts/test-oms-tracking-home-links.mjs`, `node scripts/test-ui-design-system-guard.mjs`, `node scripts/test-order-workflow-guard.mjs`, `node scripts/test-order-core-guard.mjs`, scoped `git diff --check`, ECC `before-edit`, `after-edit`, and `before-final`. Hook still reports legacy `console_log` in `scripts/test-order-workflow-guard.mjs`.
  - Static FE deployed: `shophuyvan-analytics` version `872362dd-a4e6-4949-bc43-0bba77c1594e`; production HTML readback confirms `TRY_HARDER`, `getReticleCropCanvas`, `detectNativeCode`, `startNativeBarcodeScanner`, `cameraErrorMessage`, and `/api/cctv/scan-order`, with no `cameraErrorCode`, `insecure_context`, or `camera_not_found`.
  - Production API readback after deploy: `GYXQCKUF` returns order `260622R4DP8P2P` with `status_label=Đơn hủy`, `status_group=cancelled`; `billCode=JNTMP0040947701VNA` returns order `529203951737119` with `status_label=Đơn hoàn/trả`, `status_group=return`; `854149934061` remains `found=false` and requires OMS sync/import.
  - Production UI verification pass after CDP attach to the already-open `E:\codex-chrome-profiles\shophuyvan-test` profile on port `9231`: desktop `1366x900`, tablet `820x1180`, and mobile `390x844` opened `/pages/scan-qr.html` authenticated, had no horizontal overflow, loaded the new camera markers (`TRY_HARDER`, `getReticleCropCanvas`, `detectNativeCode`, `startNativeBarcodeScanner`, `cameraErrorMessage`, `/api/cctv/scan-order`), and did not contain stale raw error copy such as `insecure_context`, `camera_not_found`, or `cameraErrorCode`. Mobile `role=phone` manual submit with `GYXQCKUF` clicked `Gửi mã` and displayed `Đơn hủy`, order `260622R4DP8P2P`, shop `khogiadungcona`, tracking `GYXQCKUF`; console errors and failed requests were `0`. Artifacts: `E:\shophuyvan-runtime\production-verify\20260707-qr-camera-hardening-872362dd-cdp-final\summary.json`, `phone-manual.json`, and screenshots in the same folder. Physical iPhone camera scan remains an on-device field check because automation did not accept browser camera permission.
  - Endpoint status: marketplace endpoint checked/used/permission/fallback = none; shop API/non-API flow unchanged. The original label screenshot still may fail if the physical QR is too small, wrinkled, or missing from OMS.

- QR scan order status deployed/verified 2026-07-07:
  - Core owner: Order Core scan lookup + Order Status Core. UI only opens camera/reads code and renders fields returned by Core; no ship/arrange/cancel/refund/live-write was performed.
  - User issue fixed: phone scanner could decode/open camera but did not show the matched order status; direct phone mode only displayed raw code; PC showed raw `oms_status`; some tracking numbers such as `GYXQCKUF` were rejected because scan-token extraction required a digit.
  - Claude runtime review evidence: route `/api/open-provider-runtime`, account `account_5`, CDP `9505`; bundle folder `E:\shophuyvan-runtime\claude-review\20260707-qr-scan-order-status`; response artifact `claude-response-after-wait.txt`. Claude confirmed missing phone lookup, raw status display, and Core-owned status mapping direction.
  - Files changed in this scope: `apps/worker-api/src/core/orders/scan-code-core.js`, `apps/worker-api/src/core/orders/status-core.js`, `apps/worker-api/src/index.js`, `apps/fe/pages/scan-qr.html`, `apps/fe/css/scan-qr.css`, `scripts/test-order-workflow-guard.mjs`, `scripts/test-oms-tracking-home-links.mjs`.
  - Backend changed: `collectOrderScanCodes()` now accepts J&T/waybill keys such as `billCode`, `mailNo`, `awb`, barcode/code fields, and valid all-letter uppercase tracking numbers; field-name noise such as `billCode` is filtered from final candidates. `/api/cctv/scan-order` now returns `status_label`, `status_group`, `status_tone`, `status_hint`, `display_status_vi`, `order_status_core`, and `fulfillment_status_core` from Order Status Core.
  - UI changed: `scan-qr.html` keeps ZXing fallback for Safari/iPhone, calls `/api/cctv/scan-order` even when there is no PC bridge session, renders the bridge lookup result on phone and PC, and shows operator labels such as `Đơn hủy`, `Đơn hoàn/trả`, `Đang đóng gói`, `Đang giao`.
  - Tests pass: `node scripts/test-order-workflow-guard.mjs`, `node scripts/test-oms-tracking-home-links.mjs`, `node scripts/test-order-core-guard.mjs`, `npm --prefix apps/worker-api test`, and node syntax checks for touched Worker Core files. ECC `before-edit` and `after-edit` pass; hook still reports legacy `console_log` in `scripts/test-order-workflow-guard.mjs`.
  - Deploy versions: Main Worker `huyvan-worker-api` final version `4324cf93-54fb-4d6a-8c84-437f6f941a7d`; Static Worker `shophuyvan-analytics` version `4674a9da-0a67-41a0-871e-ee792c4a4c04`.
  - Production API readback: `GYXQCKUF` returns order `260622R4DP8P2P` with `status_label=Đơn hủy`, `status_group=cancelled`; `https://jtexpress.vn/track?billCode=JNTMP0040947701VNA` returns order `529203951737119` with `status_label=Đơn hoàn/trả`, `status_group=return`; `854149934061` returns `found=false` with clear OMS import/sync advice.
  - Production UI verification: authenticated copied-profile Chrome verification opened `/pages/scan-qr.html` on desktop `1366x900`, tablet `820x1180`, mobile `390x844`; all had no horizontal overflow. Mobile manual submit `GYXQCKUF` displayed `Đơn hủy` and order `260622R4DP8P2P`. Artifacts in `E:\shophuyvan-runtime\production-verify\20260707-qr-scan-status-4324cf93`; temporary copied profile was deleted after verification.
  - Endpoint status: marketplace endpoint checked/used/permission/fallback = none; shop API/non-API flow unchanged. Physical iPhone camera scan of the real wrinkled label is still a field check; OpenCV detected the QR region in the user screenshot but could not decode the image, and DB production does not contain `854149934061`.

- OMS label vault/template production fix deployed/verified 2026-07-07:
  - Core owner: Label Core + UI template. UI only reads saved labels from Label Core and saved/template settings; no shipment creation, no arrange/handover/cancel/refund live-write was performed.
  - User issues fixed: `Kho tem in` button did not open because `oms-label-settings-render.js` had a stray syntax-breaking marker; TikTok template preview now uses a real saved TikTok PDF label (`583927560935409144`) instead of seller-center UI; content/camera/footer drag layers are clamped inside the real label frame; dragging `Mau noi dung tem` writes `contentX/contentY`, not camera fields; content font-size control is exposed (`labelContentFontSize`, range 6-16).
  - Static FE deployed: `shophuyvan-analytics` version `639ca5b9-34fa-4a9c-a423-f3c7492a459f`; cache-buster moved to `label-preview-drag-20260707d`.
  - Files changed in this scope: `apps/fe/js/modules/oms-label-settings.js`, `oms-label-storage.js`, `oms-label-settings-render.js`, `oms-label-settings-events.js`, `oms-label-preview-controller.js`, `oms-label-preview-overlays.js`, `oms-pdf.js`, `apps/fe/css/oms-dashboard/label-printing.css`, `oms-dashboard.css`, `apps/fe/js/oms-dashboard/oms-main.js`, `apps/fe/js/features/oms-dashboard/oms-dashboard-inline-1.js`, `apps/fe/pages/oms-dashboard.html`.
  - Size cleanup: `oms-label-settings.js` split local storage helpers into `oms-label-storage.js`; scoped file size is now below 30KB. Existing >30KB legacy files outside the OMS label scope were not touched.
  - Worker status: Main Worker was not redeployed in this pass because no Worker change was required for the verified label/template fix, and current Worker worktree contains unrelated dirty changes. Production Worker API readback passed for `/api/orders`, `/api/orders/filter-options`, `/api/orders/changes`, `/api/labels/status?limit=1`, `/api/labels/status?platform=tiktok&status=ok&limit=5`, and `/api/label/583927560935409144.pdf` (`application/pdf`, `68926` bytes).
  - Follow-up Worker label-template readback 2026-07-07: production `huyvan-worker-api` already serves `/api/label-templates` for `shopee`, `tiktok`, and `lazada` with HTTP 200 and `source=default`; CORS preflight from `https://shophuyvan-analytics.nghiemchihuy.workers.dev` for `PUT` returns HTTP 200. Static origin itself still returns 404 for this route, which is expected because FE calls `https://huyvan-worker-api.nghiemchihuy.workers.dev`.
  - Verification pass: node syntax checks for scoped OMS label JS, scoped `git diff --check`, ECC before/after edit, static deploy preflight with Cloudflare account `efe50fab1dd644088d681fb14a4838ae`, production asset readback for version `20260707d` with zero `20260707c` resources, production browser DOM verification using Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`.
  - Production UI verification: desktop `1366x900`, tablet `820x1180`, mobile `390x844` all opened `Kho tem & mau in` -> `Mau tem` -> `TikTok`, no horizontal overflow, no stale fetch error in the template tab, and the preview shows real TikTok label `583927560935409144` inside the dark modal frame.
  - Verification artifacts: `E:\shophuyvan-runtime\production-verify\20260707-oms-label-window\15-desktop-tiktok-template-d.png`, `16-desktop-tiktok-template-d.png`, `16-tablet-tiktok-template-d.png`, `16-mobile-tiktok-template-d.png`.
  - Endpoint status: marketplace endpoint checked/used/permission/fallback = none; shop API/non-API label download path unchanged. Claude runtime review remains blocked because ImageFlow provider status on `127.0.0.1:7096` timed out.

- Product Knowledge text quality guard deployed/verified 2026-07-07:
  - Core owner: ImageFlow DNA -> Product Knowledge -> Chat AI. Kho tri thức vẫn chỉ đọc dữ liệu đã đồng bộ từ ImageFlow/DNA; không tạo nguồn tri thức thứ hai.
  - User-reported issue: Product Knowledge row for K242/K238 can show unreadable source text such as `C?ng d?ng b? m?ch qu?t K242`, and Chat AI must not use that broken text as valid product knowledge.
  - Backend changed: `apps/worker-api/src/core/products/product-knowledge-text-quality-core.js` repairs common UTF-8 mojibake when recoverable and marks unrecoverable `?`-damaged source text as `text_quality_status=needs_resync`; `product-knowledge-query-core.js` and `product-core-workflow.js` now return safe fallback text instead of broken source strings.
  - Chat changed: `apps/chat-worker-api/src/core/product-knowledge-quality-core.js` filters `needs_resync` or visibly broken Product Knowledge rows before answer-mode selection, so technical questions fall back to handoff instead of answering from corrupted content.
  - UI changed: `apps/fe/js/product-knowledge/product-knowledge-status.js` shows `Cần đồng bộ lại từ ImageFlow` when Core marks the row as needing resync; cache version updated in both Product Knowledge HTML files.
  - Tests pass local: `node scripts/test-product-core-workflow.mjs`, `node scripts/test-chat-product-context.mjs`, `node scripts/test-ui-design-system-guard.mjs`, `npm test --prefix apps/chat-worker-api`, node syntax checks for changed Product Knowledge/Chat files, scoped `git diff --check`, Product Knowledge UI file-size check (`product-knowledge.js=30660`, `product-knowledge-20260707.js=30660`), and ECC `after-edit`.
  - Deploy versions: Main Worker `huyvan-worker-api` `a3a77d34-fba1-4025-bcf3-f9e2c1efa7e2`; Chat Worker `shophuyvan-chat-api` `abf63471-9b22-47a2-88e6-abd15b669bb2`; Static FE `shophuyvan-analytics` `6d49bbab-69a8-4699-9fb9-b34d3e96ba3e`.
  - Production Product Knowledge readback: default ImageFlow list returned 50 rows, no `C?ng/d?ng/m?ch/qu?t` broken strings; row `id=277` is returned as safe title `Cong dung - BOMACHQUATK242_PIN3A - BOMACHQUATK242_PIN3A`, summary asks to sync again from ImageFlow, and `text_quality_status=needs_resync`.
  - Production SKU readback for `BOMACHQUATK242_PIN3A`: 5 rows returned, all `text_quality_status=ok`, no broken strings; approved row `id=278` has clean title `Cong dung bo mach quat K242`.
  - Production Chat AI probe: `POST /api/chat/ai/eligibility-probe` with SKU `BOMACHQUATK242_PIN3A` returned `answer_mode=approved_product_knowledge`; approved knowledge used 5 clean rows, `usedNeedsResync=false`, `usedBrokenText=false`, and no marketplace send/live-write was performed.
  - Production default-list cleanup: Product Knowledge UI now sends `quality=usable` for the default ImageFlow list and `attention=needs_resync` for the cleanup filter. Production readback after static `6d49bbab`: default usable list returned 49 rows, no `C?ng/d?ng/m?ch/qu?t` broken text; cleanup filter returned 27 rows that need ImageFlow resync without broken text.
  - Production UI verification: `/pages/product-knowledge-20260707.html` via Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`; desktop `1366x900`, tablet `820x1180`, mobile `390x844` all logged in, no horizontal overflow, no broken K242 text, and default list fetched `quality=usable`. The `Can dong bo lai` filter fetched `attention=needs_resync`.
  - Verification artifacts: `E:\shophuyvan-runtime\production-verify\20260707-product-knowledge-text-quality\product-knowledge-readback.json`, `worker-api-readback-default-summary.json`, `worker-api-readback-k242-summary.json`, `chat-ai-probe-k242-summary.json`, `quality-filter-readback.json`, `quality-filter-needs-resync-ui.json`, `responsive-quality-filter.json`, plus `static-6d49bbab\responsive-static-6d49bbab.json`, `static-6d49bbab\needs-resync-static-6d49bbab.json`, and screenshots in the same folder.
  - Endpoint status: no marketplace endpoint checked/used, no shop API permission change, no live-write/fallback change. Source cleanup remains in ImageFlow for rows marked `needs_resync`; do not manually rewrite product truth in Product Knowledge.

- Product Knowledge ImageFlow-only + Chat AI grounding v5 deployed/verified 2026-07-07:
  - Core owner: ImageFlow DNA -> Product Knowledge -> Chat AI. Product Knowledge is a read/sync screen for product facts from ImageFlow/DNA, not a second place to create or approve product truth.
  - Final deploy versions: Main Worker `huyvan-worker-api` `fd394c73-6847-4a89-ad5c-1dad261ef7d7`; Chat Worker `shophuyvan-chat-api` `1dd1006f-2401-4e3f-8af2-ccba74fe2812`; Static FE `shophuyvan-analytics` `48f69140-0758-4833-ab8d-8c9bbec3059f`.
  - Canonical UI route: `/pages/product-knowledge-20260707.html`. Sidebar/dashboard point to this route. Legacy `/pages/product-knowledge` may still serve older cached asset and must not be used as the canonical verification route.
  - Product API readback in logged-in Chrome profile: `GET /api/product-core/knowledge?status=all&canonical=1&stale=0&source=imageflow&sku=HV999K241300S` returned HTTP 200, one current canonical ImageFlow-backed row (`id=285`). This confirms the default current list no longer mixes old draft/review rows.
  - Product Knowledge production UI pass on canonical route: status filter shows `Dang dung tu ImageFlow`, list shows one HV999 row, old review words `Chua dung/Phe duyet/Tu choi` are absent from the main list, and desktop/tablet/mobile have no horizontal overflow.
  - Train AI production UI pass: page has 5 channel checkboxes and separates `FAQ chung`, `Theo san pham`, and `Theo don / van chuyen`. FAQ/general shipping can be saved to multiple channels without requiring SKU/order; product/order lanes keep their own context fields.
  - Chat AI production probe pass: `POST /api/chat/ai/eligibility-probe` for SKU `HV999K241300S` returned HTTP 200 with `answer_mode=approved_product_knowledge` and a suggestion preview based on synced product documentation. No marketplace send/live-write was performed.
  - Verification artifacts: `E:\shophuyvan-runtime\production-verify\20260707-product-knowledge-chat-ai-imageflow-v5\verification-product-20260707-v5e.json`, `verification-summary-v5d.json`, and screenshots in the same folder.
  - Tests pass from clean deploy tree: `node scripts/test-product-core-workflow.mjs`, `node scripts/test-chat-product-context.mjs`, node syntax checks for Product Knowledge Worker/FE/Chat files, scoped mojibake scan on changed Product Knowledge/Chat files.
  - Endpoint status: marketplace endpoint checked/used/permission/fallback = none; no shop API permission change, no auto-send/live-write change.
  - Remaining data cleanup: some historical source titles still contain mojibake such as `H??ng d?n` inside existing Product Knowledge rows. This is source-row content cleanup, not a routing/filter bug; fix in ImageFlow/source sync before mutating product truth rows.

- OMS label preview drag/drop deployed 2026-07-07:
  - Core owner: Label Core + UI template. UI doc tem da luu tu Label Core; khong tao van don, khong sap xep van chuyen, khong live-write len san.
  - Static FE deployed: `shophuyvan-analytics` version `3e1a6afb-e964-470e-b292-6cbbfb698bff`; published 15 scoped OMS label assets only.
  - User issues addressed: TikTok preview now scans saved label candidates beyond latest seller-page captures and rejects TikTok seller UI HTML/PDF text; preview iframe uses A6-like frame with `view=Fit`, hidden scrollbars, and direct drag handles for logo/content/camera/footer; text layers support font-size settings and PDF overlay respects dragged coordinates.
  - Files changed: `apps/fe/js/modules/oms-label-settings.js`, `oms-label-settings-render.js`, `oms-label-settings-events.js`, `oms-label-preview-source.js`, `oms-label-preview-controller.js`, `oms-label-preview-overlays.js`, `oms-label-content-lines.js`, `oms-label-template-store.js`, `oms-pdf.js`, `apps/fe/css/oms-dashboard/label-printing.css`, `label-template-workspace.css`, `oms-dashboard.css`, `apps/fe/js/oms-dashboard/oms-main.js`, `apps/fe/js/features/oms-dashboard/oms-dashboard-inline-1.js`, `apps/fe/pages/oms-dashboard.html`.
  - Worker status: not deployed in this pass because Worker router currently has label-template changes mixed with unrelated report/video/product changes in the same dirty worktree. FE save falls back to per-browser local cache when `/api/label-templates` is unavailable.
  - Verification pass: node syntax checks for scoped JS, scoped `git diff --check`, size gate for touched JS modules under 30KB, TikTok production label probe selected real PDF `583927560935409144` (`size_bytes=68926`, text contains sender/receiver/order id), production asset readback HTTP 200 for the new JS/CSS.
  - Verification blocked: authenticated desktop/tablet/mobile production UI click-through still pending because Chrome production tab redirects to login. Claude runtime review also blocked because ImageFlow provider status timed out on `127.0.0.1:7096`.
  - Endpoint status: marketplace endpoint checked/used/permission/fallback = none; shop API/non-API label download path unchanged. Static FE only.

- Product Knowledge + Chat AI grounding deployed 2026-07-07:
  - Core owner: ImageFlow DNA -> Product Knowledge -> Chat AI. Product Knowledge is now a read/sync surface for product knowledge from ImageFlow/DNA; it does not create a competing product truth source.
  - Fixed production symptoms: K102/Product Knowledge filtering no longer falls back to an unrelated full list; Product Knowledge uses canonical/current rows by default; Train AI/Chat AI can treat approved technical Product Knowledge as usable grounding through `approved_product_knowledge`.
  - Backend changed: Product Knowledge list/query ownership moved to `apps/worker-api/src/core/products/product-knowledge-query-core.js`; route `apps/worker-api/src/routes/product-core/index.js` passes `canonical/view` and free-text `q/search/query` to Product Core; loose SKU/model/search filtering covers SKU, internal SKU, model, title, summary, content, search text, and knowledge group.
  - UI changed/deployed: static FE now serves `/pages/product-knowledge-20260707.html`, versioned Product Knowledge JS, versioned Train AI JS, sidebar/home/settings links to the new Product Knowledge page, and auth role mapping for the new page. Old cached HTML is bypassed by the new URL.
  - Deploy versions: Static FE `shophuyvan-analytics` version `2539281d-ba3e-4128-93fe-751993d027ae`; Main Worker `huyvan-worker-api` version `d10f703f-31cc-40dd-b18b-6220e6a9bf55`; Chat Worker grounding version already deployed in this lane as `d726335f-6154-4e52-b92d-4929b0b2ebd6`.
  - Production readback: `/pages/product-knowledge-20260707.html` loads `product-knowledge-20260707.js` and `product-knowledge-sources.js`; `/pages/chat-ai-playground.html` loads `chat-ai-playground-20260707.js`; no old bundle URL on these pages.
  - Production API verification with real browser session: `status=approved&sku=K102&canonical=1` returns 4 rows; `status=all&sku=K102&canonical=1` returns 14 rows; `q=K102` no longer returns the unrelated unfiltered list; `sku=HV999` returns HV999 rows.
  - Production UI verification: Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`, desktop/tablet/mobile screenshots in `E:\shophuyvan-runtime\production-verify\20260707-product-knowledge-chat-ai-static-final-v3-after-worker`; Product Knowledge K102 filter shows Remote K102 rows, Train AI loads versioned bundle and 5 channel checkboxes, old script count is 0 on all checked viewports.
  - Tests pass: `node scripts/test-product-core-workflow.mjs`, `node scripts/test-chat-product-context.mjs`, `npm test --prefix apps/chat-worker-api`, `node scripts/test-ui-design-system-guard.mjs`, node syntax checks for changed FE/Worker files, scoped `git diff --check`.
  - Endpoint status: no marketplace endpoint checked/used, no shop API permission change, no live-write and no fallback change. Data issue remaining: some existing approved titles still contain historical `H??ng d?n` mojibake from source data; this deploy did not mutate existing product content rows.

- OMS label preview/dark modal hotfix deployed 2026-07-07:
  - Core owner: Label Core + UI preview. UI chi doc tem da luu tu Label Core; khong tao van don, khong sap xep van chuyen, khong live-write len san.
  - User issue fixed: preview Shopee bi lo thanh cuon doc trong khung tem; tab `KHO TEM`/`IN THEO MA` con nen trang; preview co the ket `Dang lay tem that...`; TikTok local Chrome file co nguy co hien trang seller nhung bi goi la tem that.
  - Files changed in this hotfix: `apps/fe/js/modules/oms-label-settings.js`, `apps/fe/js/modules/oms-label-settings-render.js`, `apps/fe/css/oms-dashboard/label-template-workspace.css`.
  - UI/logic changed: iframe preview tem that dung `scrolling=no` va khung cha `overflow:hidden`; dark override them cho action bar/filter/summary/table/action-grid; preview khong auto retry vo han sau khi da co loi; ham chon mau chap nhan PDF/HTML hop le nhung chan null; TikTok `local_chrome` preview bi khoa vi production file hien dang render seller page thay vi phieu van chuyen.
  - Static FE deploy final version: `e5f121aa-cf5b-4814-8f2a-13d8ca42c3ab` on `shophuyvan-analytics.nghiemchihuy.workers.dev`. Main Worker khong deploy trong hotfix nay.
  - Verification pass production: artifact `E:\shophuyvan-runtime\production-verify\20260707-label-preview-dark-fix\production-ui-report.json`; desktop/tablet/mobile all `allDark=true`, `noShopeeScrollBar=true`, `noInfiniteLoading=true`. Final screenshot confirms TikTok now shows operator message `Chua co tem that de xem truoc` instead of seller page.
  - Tests/guards pass: `node --check` for changed JS, `git diff --check` scoped, ECC before/after edit pass. Note: ECC still reports legacy `console_log` in `scripts/test-order-workflow-guard.mjs` outside this scope. `oms-label-settings.js` is now `30658` bytes, below 30KB but close; next label-settings expansion should split module before adding logic.
  - Endpoint status: marketplace endpoint checked/used/permission/fallback = none; only static FE label preview changed. Shop API/non-API label download path khong doi.

- CCTV QR scan + packing video upload hotfix deployed/verified 2026-07-07:
  - Core owner: Order/Evidence Core for scan lookup and packing video evidence; UI only opens camera, decodes code, and posts to existing Worker routes. No marketplace live-write, no shop API endpoint change.
  - User-reported symptoms: phone QR scanner opened camera but stopped at "device not supported"; packing video flow recorded video but Worker returned HTTP 415 on upload.
  - Claude runtime review evidence: `/api/open-provider-runtime`, `account_6`, CDP `9506`; bundle `E:\shophuyvan-runtime\claude-review\20260707-qr-video-scan-plan\qr-video-scan-review-bundle.txt`, screenshots `01-video-upload-415.png` / `02-phone-scan-no-autodetect.png`, response `claude-account_6-qr-video-scan-response.txt`.
  - Files changed in this scope: `apps/fe/pages/scan-qr.html`, `apps/worker-api/src/core/operations/video-upload-validation-core.js`, `apps/worker-api/src/worker-router/file-routes.js`, `scripts/test-order-workflow-guard.mjs`, `scripts/test-oms-tracking-home-links.mjs`.
  - Local fix: `scan-qr.html` now loads ZXing and uses `BrowserMultiFormatReader` as fallback when native `BarcodeDetector` is unavailable on iPhone/Safari; final fallback copy is now "Khong doc duoc ma tu dong..." instead of stopping at device unsupported. Worker upload now normalizes `video/webm; codecs=vp8` / `video/mp4; codecs=...` to explicit allowlist `video/webm` / `video/mp4`, preventing false 415 from MediaRecorder codec parameters.
  - Tests pass local/current source: `node scripts/test-order-workflow-guard.mjs`, `node scripts/test-oms-tracking-home-links.mjs`, `node scripts/test-product-core-workflow.mjs`, `node scripts/test-endpoint-first-guard.mjs`, `node scripts/test-ui-design-system-guard.mjs`, `node --check` on changed Worker/test JS, inline script check for `scan-qr.html`, scoped `git diff --check`, and scoped mojibake scan on changed files.
  - Static FE deploy: canonical `npm run deploy:fe:static` from the real repo after temporary publish-scope narrowing. Initial static version `338bcb74-eea6-4012-a7a5-04301a973857` was later overwritten by another static deploy; republished QR scope as final Static Worker version `a12b2199-83b6-40c6-a716-7f8f932e5c27`. Scope artifacts: `E:\shophuyvan-runtime\deploy-scope\20260707-static-qr-only\predeploy-compare.json`, `postdeploy-compare.json`, and republish scope `E:\shophuyvan-runtime\deploy-scope\20260707-static-qr-only-republish-a69be012-v2\summary.json`; local worktree was restored after deploy.
  - Static production readback after final republish: `/pages/scan-qr.html?cachebust=a12b2199-qr` HTTP 200 has `@zxing/library=true` and `BrowserMultiFormatReader=true`; old unsupported-device copy is absent. Playwright no-auth mobile/tablet/desktop redirected to login, so authenticated camera scan on a physical phone remains the only field verification not fully proven by automation.
  - Worker deploy final: Main Worker `huyvan-worker-api` version `a69be012-c625-4581-a8e0-436d0bea256e`. Note: an earlier deployed version `0bf657eb-7b30-441b-a862-7a314fab596f` was overwritten by `a6290419-456c-4011-a9fb-4e3f4e72e250`, which temporarily brought back the old 415 behavior; redeploy `a69be012` restored the MIME-normalize route.
  - Worker production readback after final deploy: `GET /api/label-templates?platform=shopee&shop_id=all-shops` HTTP 200; `POST /api/reports/backfill-run` dry-run HTTP 200 `status=no_report_job`; `GET /api/cctv/videos?search=251215DMU9DV32` HTTP 200 `[]`; unauthenticated `POST /api/cctv/upload` returns HTTP 401 as expected.
  - Authenticated upload smoke pass: created a short-lived admin session in D1, uploaded a tiny WebM with part content type `video/webm; codecs=vp8`, got HTTP 200 `status=ok`, stored object under `EVIDENCE_R2`, verified D1 `packing_videos` row and R2 object readback, then deleted the D1 row, R2 object, and session. Artifact: `E:\shophuyvan-runtime\production-verify\20260707-cctv-upload-codecs-vp8-a69be012\summary.json`.
  - Safety readback for smoke order `251215DMU9DV32`: before and after stayed `oms_status=RETURN`, `shipping_status=FAILED_DELIVERY`; auto-pack transition was blocked with `return_workflow_cannot_auto_pack`. Cleanup readback: `d1_video_count_after=0`, `session_count_after=0`, R2 delete exit code `0`.
  - Endpoint status: marketplace endpoint checked/used/permission/fallback = none; this scope only changed internal QR scan UI and internal CCTV evidence upload handling.
  - Follow-up: verify the phone camera QR decode on a real logged-in iPhone/Safari session, because automation without the admin browser session only proved static asset/readback and login-page responsiveness.

- Product Knowledge + Chat AI grounding fix ready for clean deploy 2026-07-07:
  - Core owner: ImageFlow DNA -> Product Knowledge -> Chat AI. Product Knowledge only reads/syncs product knowledge from ImageFlow/DNA; UI does not create a second truth source.
  - Issue fixed: Product Knowledge SKU filter such as `K102` was too exact; current Product Knowledge list showed duplicate draft/stale sync rows by default; Chat AI technical product questions only trusted `approved_verbatim`, so approved non-verbatim install/FAQ/troubleshooting knowledge could still fall back to "chua co tai lieu da duyet".
  - Worker/Product changed: `apps/worker-api/src/core/products/product-knowledge-query-core.js` now owns loose SKU/model filtering and canonical current-row selection. `product-core-workflow.js` no longer owns list/summary query and is back under 30KB. Routes pass `canonical/view` through to Product Core.
  - Chat changed: `apps/chat-worker-api/src/core/product-knowledge-answer-core.js` chooses approved technical Product Knowledge for installation/wiring/troubleshooting/FAQ/usage and returns short customer-safe snippets. `product-context-core.js` now returns `approved_product_knowledge` for approved non-verbatim technical knowledge. `ai-send-policy-core.js` treats this as controlled Product Knowledge and restores price-policy exports required by Chat send safety.
  - UI changed: Product Knowledge list sends `canonical=1` unless operator chooses `all`, and row cards show the knowledge type chip. Train AI reason copy treats `approved_product_knowledge` as enough approved product knowledge.
  - Tests pass local: `node scripts/test-product-core-workflow.mjs`, `node scripts/test-chat-product-context.mjs`, `npm test --prefix apps/chat-worker-api`, `node scripts/test-ui-design-system-guard.mjs`, and scoped `git diff --check`.
  - Claude runtime review evidence: `/api/open-provider-runtime`, `account_10`, CDP `9510`; bundles/responses in `E:\shophuyvan-runtime\verification\product-knowledge-chat-ai-grounding-review-bundle-v4.txt`, `claude-product-knowledge-chat-ai-grounding-response-v4-full.txt`, and v5 clarification. Claude accepted K102/canonical direction; final "no deploy" reason was based on duplicated snippet artifact, while actual source passed `node --check` and tests.
  - Deploy pending in this checkpoint: deploy Main Worker, Chat Worker, and Static FE from a clean scoped deploy tree; verify production API/UI after deploy. Marketplace endpoint status: no marketplace live-write, no shop API change, no fallback change.

- ImageFlow product Visual DNA source batch completed 2026-07-07:
  - Source of truth owner: `D:\ImageFlow\work\products\<workspace>\meta\dna_card.json`. ShopHuyVan/Product Knowledge/AI Chat must read or sync from ImageFlow DNA, not maintain a second visual truth source.
  - Requested product set covered: `K116`, `K72`, `K259`, `YUHAO`, `K152`, `K55`, `K23`, `K237`, and `COMBO 10MIENG 5X5CM`.
  - Newly completed DNA cards in ImageFlow: `526675_COMBO_12_KEP_TRANGK72`, `162116_COMBO_4_LO_YUHAO_268G`, `CHOT7MAUK23`, `CHOTBACK23`, `305410_5_MIENG_HINH_VUONG`, `167477_COMBO_10MIENG_5X5CM`.
  - Existing valid DNA retained in ImageFlow: `1MIENGDANKEO_2MATK116`, K72 single/black-combo variants, `K259_PHICHCAM90DO`, YuHao single/combo 2/combo 3, K152 size/listing variants including `SP_29338816641`, K55 black/white/listing variants including `MOCQUANAO_9LOK137`, `MIENGTHEPK237`.
  - Corrections: `K259_PHICHCAM90DO` stale missing reference paths were removed; `COMBO 10MIENG 5X5CM` keeps its combo source image first and uses K116 same-product 5cm x 5cm hook-and-loop pad references only as supporting source locks.
  - Validation: ImageFlow `DNAValidator` passed for all 23 requested/matching workspaces and reference image readback returned `missing_refs=0`.
  - Deploy status: no ShopHuyVan deploy in this checkpoint; data lives in local ImageFlow DNA files and can be synced by the existing ImageFlow -> Product Knowledge process when needed.

- OMS label template workspace server-backed implementation da deploy/verify 2026-07-07:
  - Core owner: Label Core/template config noi bo. UI chi doc tem da luu tu Label Core va luu cau hinh hien thi mau tem theo `(platform, shop_id)`; khong tao van don, khong sap xep van chuyen, khong live-write len san.
  - Claude runtime review hop le theo yeu cau user:
    - Round 1: `/api/open-provider-runtime`, `account_17`, CDP `9517`, bundle `E:\shophuyvan-runtime\claude-review\20260707-label-template-dragdrop-redesign\label-template-redesign-brief-and-code.txt`, response `claude-round1-account_17-response.txt`.
    - Round 2 adversarial: `/api/open-provider-runtime`, `account_19`, CDP `9519`, response `claude-round2-account_19-adversarial-response.txt`.
    - Ket luan da chon: tach luong kho tem va mau tem, luu mau theo shop/san tren server, khoa vung QR/barcode/ma van don, desktop 3 vung, mobile dung safe anchors truoc khi full drag/resize.
  - Files touched current scope:
    - FE: `apps/fe/js/modules/oms-label-settings.js`, `oms-label-settings-render.js`, `oms-label-settings-events.js`, `oms-label-template-store.js`, `oms-pdf.js`.
    - CSS: `apps/fe/css/oms-dashboard/label-printing.css`, `label-template-workspace.css`.
    - Worker: `apps/worker-api/src/routes/label-templates/index.js`, `apps/worker-api/src/worker-router/file-routes.js`, migration `apps/worker-api/migrations/20260707_label_templates.sql`.
  - UI changed:
    - Modal doi thanh `Kho tem & mau in`, tab rut gon `KHO TEM / IN THEO MA / MAU TEM`; an nut `Luu mau in` khi khong o tab mau.
    - Thanh thao tac kho tem bo nut `Tuy chinh mau` trung lap; list mau tem doi sang `Khoi noi dung / Trang thai`.
    - Hien scope dang chinh `San / shop`, trang thai `da luu server / local cache / mau mac dinh`, va canh bao khoa vung barcode/QR/ma van don.
    - Logo, nhac quay video, hotline dung safe anchors; mobile khong free-drag de tranh che tem goc.
  - Worker/API changed:
    - Them noi bo `GET/PUT /api/label-templates` va `POST /api/label-assets`.
    - Lazy ensure table + migration cho `label_templates`, `label_template_assets`.
    - Optimistic version conflict tra `label_template_version_conflict`.
  - Test/guard pass local:
    - `node --check` pass cho cac file FE/Worker changed trong scope.
    - `node scripts/test-ui-design-system-guard.mjs` pass.
    - `git diff --check` pass.
    - ECC `before-edit` va `after-edit` pass; after-edit cuoi cung console_log/debugger/secrets/task_marker = 0.
    - File changed trong scope deu <= 30KB; cac file >30KB con lai la legacy/vendor co san ngoai scope.
    - Local component verification bang Playwright tren server tinh tam thoi: desktop `1366x900`, tablet `820x1180`, mobile `390x844` mo modal `Mau tem`, dark bg `rgb(11, 20, 36)`, tabs `KHO TEM / IN THEO MA / MAU TEM`, save button an ngoai tab mau, no horizontal overflow, block video tren mobile hien `Vi tri nhac quay video` va `Vi tri hotline`.
  - Deploy/scope cleanup:
    - Da classify scope deploy vao `E:\shophuyvan-runtime\deploy-scope\20260707-oms-label-template`: giu OMS label/Worker/doc scope, tam stash file Chat/Home/Product ngoai scope bang pathspec no-BOM, preflight static con 16 dirty FE file OMS va 7 dirty Worker/doc file dung scope.
    - D1 migration production da apply tren `huyvan-analytics-db-cleanrepack-20260705`: `20260707_label_templates.sql` status `OK`.
    - Main Worker deploy version moi nhat: `b976e5c4-369d-49a7-ba80-6e0a3a887cae` on `huyvan-worker-api` (initial label-template deploy `ab697102-b633-443d-b66d-4f873c85be5e`).
    - Static FE deploy version moi nhat: `fcd56acf-1bd3-4d3a-b72a-4f7751fcd45f` on `shophuyvan-analytics.nghiemchihuy.workers.dev` (initial label-template deploy `047ca749-8c13-4130-9286-2b49ee71a003`, copy cleanup deploy `4d23aea3-aeb7-468d-b15e-568c16c491d5`). Static deploy publish toan bo `apps/fe`; preflight dirty scope da duoc thu hep ve OMS label.
    - Sau verify da restore lai cac file ngoai scope tu stash; khong co conflict. Stash no-BOM da drop sau khi restore day du, stash BOM loi ban dau con giu nhu backup an toan.
  - Production API/readback:
    - Smoke `PUT/GET /api/label-templates` voi `platform=shopee`, `shop_id=codex-smoke-test` pass, readback `version=1`, `source=oms_template_editor`. Smoke nay chi ghi row cau hinh noi bo, khong cham don hang/tem san.
    - Follow-up readback sau deploy Worker `b976e5c4-369d-49a7-ba80-6e0a3a887cae`: `GET /api/label-templates?platform=shopee&shop_id=all-shops` tra `status=ok`, `source=default`; `GET /api/label-templates?shop_id=all-shops` tra `status=ok`, `templates=[]`. Loi production `api_route_not_found` cho label-template da het.
  - Production UI verification pass with Chrome profile `E:\codex-chrome-profiles\shophuyvan-test` visible/headful:
    - Artifact: `E:\shophuyvan-runtime\production-verify\20260707-oms-label-template-pass-final\production-ui-report.json`.
    - Desktop `1366x900`, tablet `820x1180`, mobile `390x844` deu pass: modal `Kho tem & mau in`, tab keys `warehouse/actions/template`, dark bg `rgb(11, 20, 36)`, `Luu mau in` an o kho tem va hien o mau tem, preview hien, layout khong tran ngang, console error `0`.
    - Khong free-drag tren mobile; row layout co `strong.locked` de khoa an toan QR/barcode/ma van don; row camera mo du `labelCameraPosition` va `labelFooterPosition` voi safe-anchor options.
    - Follow-up copy/z-index verification sau static `fcd56acf-1bd3-4d3a-b72a-4f7751fcd45f`: artifact `E:\shophuyvan-runtime\production-verify\20260707-oms-label-copy-cleanup\production-ui-report.json`; desktop/tablet/mobile pass, overlay `#labelSettingsModal` z-index `3600`, tab `Mau tem` click duoc, khong con chu ky thuat `read-only/capability/R2/storage_key/content_type/payload/endpoint/JSON/read-model/Core` trong modal, no horizontal overflow, console/http error `0`.
  - Endpoint status: endpoint checked/used/permission/fallback = none cho marketplace; chi them endpoint noi bo OMS Label Template. Shop API/non-API order/label download path khong doi.

- OMS order badge count hotfix da deploy 2026-07-07:
  - Core owner: Order/OMS read-model badge endpoint trong Main Worker, khong doi UI static, khong doi marketplace endpoint, khong live-write len san.
  - Root cause: `/api/orders` da gioi han tab thao tac PENDING theo cua so van hanh 30 ngay, nhung `/api/orders/badges` van de raw shipping count cu ghi de sub-tab count, lam `Chua Xu Ly` hien 97-107 trong khi danh sach chi co 34-44 don dang thao tac.
  - Changed: `apps/worker-api/src/worker-router/order-routes.js` them dieu kien SQL loai pending operational stale khoi `statusRows` va ep sub badge PENDING doc tu scoped/Core count.
  - Main Worker deploy version: `c91813f4-cdbf-447d-b720-0684680a0d1d` on `huyvan-worker-api`.
  - Test/guard pass: `node --check src/worker-router/order-routes.js`; `node --check src/index.js`; `node ../../scripts/test-order-core-guard.mjs`; Wrangler dry-run pass.
  - Production API readback pass: `/api/orders?oms_status=PENDING&shipping_status=<Chua Xu Ly aliases>` tra `total=34`, `/api/orders/badges?fresh=1` tra alias sum `34`, `PENDING=50`, `READY_TO_SHIP=22`, `LOGISTICS_PENDING_ARRANGE=12`, `WAITING_LABEL=14`, `LOGISTICS_REQUEST_CREATED=2`.
  - Production UI verification pass with Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`: desktop `1366x900`, tablet `820x1180`, mobile `390x844` deu hien `Cho Xu Ly 50`, sub-tab `Chua Xu Ly 34`, summary `Tong 34 don | Trang nay: 34`, table `34` rows, no horizontal overflow, console error `0`. Artifact: `E:\shophuyvan-runtime\verification\20260707-oms-badge-count-hotfix`.
  - Endpoint status: endpoint checked/used/permission/fallback = none, vi chi sua read endpoint OMS noi bo; shop API/non-API write path khong doi.

- OMS UI ShipXanh-reference cleanup da deploy trong phase 2026-07-07:
  - Core owner: UI static FE only, render lai read-model hien co; khong doi Worker/Core, khong doi endpoint marketplace, khong them business logic FE.
  - Claude runtime review hop le theo yeu cau user:
    - Round 1: `/api/open-provider-runtime`, `account_10`, CDP `9510`, bundle `E:\shophuyvan-runtime\claude-review\20260707-oms-shipxanh-layout-redesign\round1-oms-ui-redesign-brief-and-code.txt`, screenshots `01-shipxanh-reference.png` den `06-current-print-slip-customization.png`, response `claude-round1-account_10-response.txt`.
    - Round 2 adversarial: `/api/open-provider-runtime`, `account_19`, CDP `9519`, brief `round2-adversarial-brief.txt`, response `claude-round2-account_19-adversarial-response.txt`; ket luan bat buoc gom cong cu OMS ra sheet rieng, hamburger la control dau tien tren mobile, chi dung breakpoint hanh vi 900px, modal tem phai type-aware va loi fetch/CORS la ticket BE rieng.
  - Files touched current OMS scope: `apps/fe/pages/oms-dashboard.html`, `apps/fe/js/features/oms-dashboard/oms-dashboard-inline-1.js`, `apps/fe/js/modules/oms-tools-sheet.js`, `apps/fe/js/modules/oms-render.js`, `apps/fe/js/modules/oms-label-settings-render.js`, `apps/fe/css/theme/shv-workspace-shell.css`, `apps/fe/css/oms-dashboard/oms-dashboard.css`, `apps/fe/css/oms-dashboard/oms-tools-sheet.css`, `apps/fe/css/oms-dashboard/oms-mobile-filters.css`, `apps/fe/css/oms-dashboard/order-card-v2.css`, `apps/fe/css/oms-dashboard/label-template-workspace.css`.
  - UI changed:
    - Header OMS chi con hamburger/Lam moi/Cong cu; `Tram quet ma`, `Ghi hinh`, `Ket noi san`, `Tu dong`, tai khoan va am thanh vao tools sheet co focus trap va ESC close.
    - Hamburger shared shell co `order:-100`, dong bo vi tri dau cum action tren mobile/tablet.
    - Mobile/tablet an mo ta dai trong header, an sidebar ops settings khoi hang tab, bo loc thu vao nut `Bo loc`, card don an chi tiet doanh thu/lai mac dinh tren man nho.
    - Modal `Tuy chinh phieu giao hang` chuyen dark theme, bo tab san lap trong editor, tach list mau/editor/preview; giu 4 loai mau san co: kho in, noi dung tem, logo shop, nhac quay video.
  - Static FE deploy version: `281036e3-aa4c-4512-9d0a-4e0a7fb3decd` on `shophuyvan-analytics.nghiemchihuy.workers.dev`. Deploy scope la `apps/fe`; wrangler uploaded 11 changed OMS/shared assets, total gzip `4.66 KiB`.
  - Test/guard pass:
    - `node --check` for `oms-tools-sheet.js`, `oms-dashboard-inline-1.js`, `oms-render.js`, `oms-label-settings-render.js`.
    - `node scripts/test-ui-design-system-guard.mjs` pass.
    - Mojibake scan changed OMS files pass; `git diff --check` pass.
    - ECC hook `before-edit` va `after-edit` pass.
  - Local verification pass:
    - Artifact `E:\shophuyvan-runtime\verification\20260707-oms-layout-local\summary.json` va `order-card-summary.json`.
    - Mobile `390x844` va tablet `820x1180`: no horizontal overflow, tools sheet open/ESC close, filter collapsed/open works, card sample hides revenue/profit detail on small screens.
    - Desktop `1366x900`: label template modal dark, 1 platform tab group only, editor no duplicate platform tabs.
  - Production verification pass with Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`:
    - Mobile `390x844`: opened real production OMS, not login, header text `☰ / Lam moi / Cong cu`, tools sheet open/close, mobile filter collapsed/open; artifact `E:\shophuyvan-runtime\verification\20260707-oms-layout-production-281036e3\profile-verification.json`.
    - Tablet `820x1180`: no horizontal overflow, description hidden, tools sheet open; artifact `tablet-verification.json`.
    - Desktop `1366x900`: label template modal open, dark background `rgb(11, 20, 36)`, `templateTabsTotal=1`, `templateTabsInEditor=0`; artifact `desktop-label-verification.json`.
  - Open issue carried as BE/Auth ticket, not fixed in UI scope: production console still shows CORS/fetch failures for `/api/orders/badges` and `/api/orders/changes?limit=120` through `auth-guard.js` -> `oms-render.js`/`oms-notifications.js`. Claude round 2 flagged this as P1 separate owner; do not hide it as acceptable UI noise.
  - Endpoint status: endpoint checked/used/permission/fallback = none, vi scope UI-only; shop API/non-API data path khong doi.

- Report auto-backfill route fix 2026-07-07:
  - Scope: Main Worker API report route + local Radar report scheduler. Root cause: Radar dang goi `POST /api/reports/backfill-run` de tao job bao cao thang con thieu, nhung Worker chi co `/api/reports`, `/api/reports/capabilities`, DELETE `/api/reports/:id`, nen production tra `api_route_not_found`.
  - Changed: `apps/worker-api/src/routes/reports/index.js` them `createReportBackfillRun`; `apps/worker-api/src/worker-router/file-routes.js` route `POST /api/reports/backfill-run`; `apps/worker-api/src/index.js` wire dependency. Endpoint chi tao job `legacy_report` trong bang `jobs`, khong mo Chrome va khong live-write len san. Co `dry_run` de verify route khong tao job.
  - Verification 2026-07-07: deployed Main Worker `huyvan-worker-api` version `ce521070-e197-47e5-87e5-17ff1f4a7f5e`. Production `POST /api/reports/backfill-run` dry-run HTTP 200, `status=no_report_job`, `evaluated_count=54`, `has_report=48`, `existing_job=6`, `created_job_ids=[]`. Live limited call `dry_run=false,max_jobs=1,force=false` also HTTP 200 and created no new job because there was no candidate. Local scheduler final readback `last_report_status=no_report_job`, `last_report_error=null`, `last_report_run_at=2026-07-07T12:42:36+07:00`; report worker stopped. Runtime proof: TikTok job `24478` completed, then Shopee `khogiadungcona` job `24479` completed with `orders_scanned=66`, `orders_updated=3`, `core_readback_ok=true`, `headless=false`, profile `E:\shophuyvan-python-automation\profiles\browser\HuyVan_Bot_Data_khogiadungcona`.
- Chat/CSKH TikTok browser-helper identity hardening dang trong phase 2026-07-06:
  - Core owner: Chat Core ingest + Python automation browser-helper TikTok. Muc tieu: khong de preview/thread DOM cua TikTok ghi nham hoi thoai, nham sender, nham order/product.
  - Claude runtime review hop le theo yeu cau user:
    - Round 1: `/api/open-provider-runtime`, `account_1`, CDP `9501`, bundle `E:\shophuyvan-runtime\claude-review\20260706-tiktok-chat-identity-dedupe\review-bundle.txt`, screenshot `C:\Users\Admin\AppData\Local\Temp\codex-clipboard-0a5a0e4e-0e04-449f-b362-0a0921a0236b.png`, response `claude-response-account1-round1.txt`.
    - Round 2 adversarial: `/api/open-provider-runtime`, `account_10`, CDP `9510`, brief `round2-adversarial-brief.txt`, response `claude-response-account10-round2.txt`; ket luan Round 1 FAIL co dieu kien, bat buoc dong 4 gap: schema preview/message mutual exclusive, two-read post-click identity stability, backend contamination tripwire, minimal patch by new modules.
  - Python automation changed:
    - Them `automation_browser_tiktok_identity.py`: doc active thread identity 2 lan, native/stable conversation id bat buoc; neu chi co display-name thi fail-closed.
    - Them `automation_browser_tiktok_evidence.py`: sender chi tu bubble alignment/dom class; order chi nhan `message_scoped_card`; message key them native id + sender evidence + dom sequence.
    - `automation_browser_tiktok_threads.py`: sau click preview row phai verify identity truoc khi scrape; conversation_id TikTok doi sang hash shop + native conversation id; khong dung thread-wide order fallback; khong dung text semantics de doan shop/customer.
    - `automation_browser_tiktok_ui.py`: preview row khong con tao message; discovery-only/fail-closed.
    - `automation_browser_actions.py`: TikTok summary mac dinh chay verified thread detail bang flag `SHV_TIKTOK_VERIFIED_INGEST_V2=1`; neu khong verify duoc thi khong nhap tin thay vi quay ve preview.
  - Chat Worker changed:
    - Them `apps/chat-worker-api/src/core/browser-helper-tiktok-guard-core.js`: reject TikTok payload shape conflict, preview row message, legacy thread payload thieu evidence v2, sender thieu structural evidence, order_id thieu `message_scoped_card`.
    - `apps/chat-worker-api/src/core/browser-helper-core.js`: bo semantic sender override TikTok; TikTok order_id chi lay tu evidence hop le; them contamination_suspect read-only tripwire cho tuple `(shop_id, text, order_id, created_at)` xuat hien o nhieu conversation.
    - `apps/chat-worker-api/src/routes/browser-helper.js`: push response tra `contamination_suspects` de log/monitor, khong auto-delete va khong auto-block legitimate duplicate; dry-run return ngay, khong kich hoat auto-reply queue.
  - Tests pass local:
    - Python `py_compile` cho cac file TikTok changed/new.
    - `python E:\shophuyvan-python-automation\oms_python\features\chat\test_automation_browser_tiktok_common.py` pass 11 tests.
    - `node --check` cho `browser-helper-tiktok-guard-core.js`, `browser-helper-core.js`, `routes/browser-helper.js`; `node apps/chat-worker-api/scripts/test-tiktok-browser-helper-guard.mjs` pass.
    - `npm test --prefix apps/chat-worker-api` pass va da noi regression TikTok guard vao test chung.
  - Chat Worker deploy version: `520e93a6-385f-4820-9119-94754feaae2e` on `shophuyvan-chat-api`.
  - Production verification pass:
    - Reject preview/message conflict safe payload: HTTP `422`, `error_code=tiktok_payload_shape_conflict`.
    - Reject legacy thread payload thieu v2 evidence: HTTP `422`, `error_code=tiktok_legacy_thread_payload_rejected`.
    - Accept verified v2 payload o `dry_run=true`: HTTP `200`, `accepted_conversations=1`, `accepted_messages=1`, `saved_messages=0`, `auto_reply.skipped=true`.
    - Production readback `/api/chat/conversations?channel=tiktok&shop_id=0909128999&limit=80` khong chua `codex_probe`/`automation-tiktok-codex-valid-v2`, xac nhan dry-run khong ghi du lieu.
    - Cleanup target screenshot pass: 3 message va 3 synthetic conversation TikTok dung group `dạ bên vận chuyển nhập trễ ạ` da chuyen `status=retired_duplicate`, `error_code=tiktok_legacy_contamination_20260706`; API active list khong con `vtqptmh`, `user2920459756013`, `shinshon88`, va khong con text sai nay.
    - UI production verify desktop pass bang Chrome he thong: `https://shophuyvan-analytics.nghiemchihuy.workers.dev/pages/chat-cskh`, DOM khong con 3 customer/text loi, page error `0`; screenshot `E:\shophuyvan-runtime\verification\20260706-tiktok-chat-contamination-guard\chat-cskh-desktop-after-tiktok-cleanup.png`.
    - TikTok automation dry-run pass: `automation_browser.py --platform tiktok --shop 0909128999 --max-shops 1 --limit 1 --dry-run`, profile dang nhap con song, mo `https://seller-vn.tiktok.com/chat/inbox/current`, `processed_send_queue=0`, `accepted_messages=0`, `saved_messages=0`, status `no_messages` theo fail-closed verified ingest v2.
    - Follow-up cleanup 2026-07-07 pass: retired reversible them `194` active legacy TikTok messages (`preview-*` hoac duplicate numeric timestamp), `4` empty synthetic conversations, `21` duplicate ISO legacy messages thieu v2 identity evidence, va `2` empty placeholder conversations khong co `platform_conversation_id`; update `6` active conversations co `sync_cursor=preview-*` sang latest active non-preview cursor. Readback: `active_preview=0`, `active_duplicate_groups=0`, `active_preview_sync_cursor=0`, `active_blank_empty_conversations=0`; API `/api/chat/conversations?channel=tiktok&shop_id=0909128999&limit=200` tra `conversation_count=19`, `repeated_last_text_time_groups=0`, `contains_preview_id=false`, `contains_retired_error=false`, `blank_platform_conversation_id_count=0`. UI desktop verify pass, screenshot `E:\shophuyvan-runtime\verification\20260707-tiktok-chat-cleanup\chat-cskh-desktop-after-legacy-cleanup.png`.
  - Runtime cleanup: Claude review port `9501` da dong bang CDP `Browser.close`; port `9510` khong con song; readback ca hai `alive=false`.
  - Data cleanup: du lieu TikTok sai cu da cleanup reversible theo nhom co bang chung ro, khong DELETE. Backup readback nam tai `E:\shophuyvan-runtime\cleanup-dryrun\20260706-tiktok-chat-contamination-guard` va `E:\shophuyvan-runtime\cleanup-dryrun\20260707-tiktok-chat-legacy-preview-numeric`. Sau cleanup ngay 2026-07-07, D1 khong con active preview message, khong con active duplicate group theo tuple `(text, order_id, created_at)` tren shop TikTok `0909128999`, khong con active conversation cursor `preview-*`, va khong con active empty placeholder conversation thieu `platform_conversation_id`.
  - Endpoint status: TikTok chat shop hien tai di `browser_helper`/manual, khong co official TikTok Chat API wired trong project; fallback browser helper hop le cho shop khong co API nhung phai qua verified ingest v2.
- UI Home + Nhan vien/phan quyen non-tech responsive da deploy trong phase 2026-07-06:
  - Core owner: UI static FE only. Khong doi Worker/Core, khong doi business logic, khong doi endpoint marketplace.
  - Runtime review hop le bang Claude visible/headful: `runtime_route_used=/api/open-provider-runtime`, `account_id=account_16`, `cdp_port=9516`; bundle `E:\shophuyvan-runtime\claude-review\20260706-210906-admin-home-admin-users-nontech-ui\ui-review-bundle.txt`; screenshots `home-before.png`, `admin-users-before.png`; response `claude-response-account_16.txt`.
  - Home hub changed: bo nen trang cu, chuyen sang nen toi dong bo token ShopHuyVan, tach CSS desktop/mobile tai `apps/fe/css/home/dashboard-home-core.css`, `dashboard-home-desktop.css`, `dashboard-home-mobile.css`; xoa footer CSKH gia `036.797.6660 - 032.880.3015`; text module doi sang ngon ngu van hanh de hieu hon.
  - Admin users changed: doi copy thanh `Nhan vien & quyen truy cap`, bo ngon ngu ky thuat nhu shared shell/workspace/Username; bo hien UUID; quyen hien bang chip tieng Viet thay cho key `dashboard.read`, `orders.read`, ...; thay prompt/confirm trinh duyet bang modal cung theme.
  - Files touched in current UI scope: `apps/fe/index.html`, `apps/fe/js/dashboard-home.js`, `apps/fe/pages/admin-users.html`, `apps/fe/js/admin/admin-users.js`, `apps/fe/layout/sidebar.html`, `apps/fe/layout/shell-loader.js`, `apps/fe/css/system/system-core.css`, `apps/fe/css/system/system-mobile.css`, `apps/fe/css/home/*`; removed legacy `apps/fe/css/dashboard-home.css`.
  - Static FE deploy version: `60f72cc4-34d8-4914-84ba-6c7f5fe3d14f` on `shophuyvan-analytics.nghiemchihuy.workers.dev`. Deploy scope la `apps/fe` nen cung publish cac file FE da dirty tu truoc; luot nay khong sua Chat Worker/Worker API va khong deploy Worker.
  - Test/guard pass: `node --check apps/fe/js/dashboard-home.js`; `node --check apps/fe/js/admin/admin-users.js`; `node --check apps/fe/layout/shell-loader.js`; `node scripts/test-ui-design-system-guard.mjs`; mojibake scan changed files; `git diff --check`; ECC hook `before-edit`, `after-edit`, `before-final`.
  - Production verification pass mobile/tablet/desktop: artifact `E:\shophuyvan-runtime\verification\20260706-admin-home-nontech-production-60f72cc4\summary.json`; screenshots `home-mobile.png`, `admin-users-mobile.png`, `home-tablet.png`, `admin-users-tablet.png`, `home-desktop.png`, `admin-users-desktop.png`. Readback khong con fake CSKH phone, khong con raw permission key/UUID/technical copy tren hai man da sua, khong horizontal overflow, admin list load `Da tai 5 nhan vien`.
  - Runtime cleanup: Claude review ports `9505`, `9510`, `9516` da dong va readback `alive=false`.
  - Endpoint status: endpoint checked/used/permission/fallback = none, vi scope UI-only.
- Chat/CSKH Shopee browser-helper preview ingest guard dang trong phase 2026-07-06:
  - Scope: kenh Shopee no-API shop `khogiadungcona`, automation profile `E:\shophuyvan-python-automation\profiles\browser\HuyVan_Bot_Data_khogiadungcona`.
  - Root cause da xac nhan bang production readback + Claude runtime review: preview list row bi luu nhu message that, tao `platform_conversation_id=automation-shopee-*` va `platform_message_id=preview-*`; khi detail numeric id ve sau thi cung khach bi tach sang hoi thoai khac.
  - Claude runtime review hop le: `/api/open-provider-runtime`, round 1 account `6` CDP `9506`, round 2 account `7` CDP `9507`; bundle/anh/response artifact tai `E:\shophuyvan-runtime\claude-review\20260706-shopee-chat-preview-ingest-guard`.
  - Contract moi: preview row Shopee chi dung discovery/click, khong bao gio dua vao `messages`; message Shopee duoc nhap Chat Core phai den tu detail API, conversation id numeric, message id khong bat dau `preview-`, `net-`, `automation-`.
  - Python automation changed: `automation_browser_shopee_nav.py` tra preview discovery rows; `automation_browser_actions.py` luon thu detail fetch theo context, click row chi de kich hoat detail, khong DOM fallback cho Shopee; `automation_browser_shopee_scan.py` quarantine sender unresolved thay vi doan; `automation_browser_post.py` chan outbound message Shopee synthetic truoc khi POST.
  - Chat Worker changed: `apps/chat-worker-api/src/core/browser-helper-core.js` reject Shopee nonnumeric conversation id va synthetic/source preview message truoc khi save; `apps/chat-worker-api/src/routes/browser-helper.js` tra `rejected_conversations/rejected_messages` de log van hanh thay payload bi chan; `apps/chat-worker-api/scripts/test-browser-helper-shopee-guard.mjs` them regression guard va duoc chen vao `npm test`.
  - Test pass local: Python `py_compile` + `python -m unittest oms_python.features.chat.test_automation_browser_shopee_guard oms_python.features.chat.test_automation_browser_post`; Chat Worker `npm run check` va `npm test`.
  - Chat Worker deploy version: `e5bb2517-17e6-4b32-85e0-360d0c2a9ce1`.
  - Production verification pass:
    - Synthetic push `automation-shopee-codexguard-20260706c` tra `rejected_conversations=1`, `rejected_messages=1`, `conversations_touched=0`, `saved_messages=0`; readback khong co conversation synthetic nay.
    - Shopee automation visible/headful shop `khogiadungcona` pass: `preview_rows_discovered=2`, `known_conversations=48`, `authoritative_messages_added=5`, ingest `skipped_duplicates=5`, `saved_messages=0`, `rejected_messages=0`, khong xu ly send queue.
    - Production readback sau automation: numeric conversation `948993730663073737` cua `duongthanhhung0707619999` duoc cap nhat voi `sync_cursor=2422548006467617137`; khong co synthetic codexguard. Dirty data cu van con `8` conversation `automation-shopee-*` va `22` message `preview-*`.
  - Cleanup du lieu ban da thuc thi theo huong reversible retire, khong DELETE:
    - Backup truoc cleanup: `E:\shophuyvan-runtime\cleanup-dryrun\20260706-shopee-chat-preview-guard\d1-before-backup-target-synthetic-rows.json` va `d1-before-backup-active-preview-numeric-conversation.json`.
    - SQL/result artifacts: `d1-retire-target-synthetic-shopee-preview-result-v2.json`, `d1-retire-active-preview-numeric-message-result.json`.
    - D1 rows affected: `21` preview messages trong `8` synthetic conversations -> `status=retired_duplicate`; them `1` preview duplicate trong numeric conversation `948993730928716016` -> `status=retired_duplicate`.
    - Production D1 readback sau cleanup: active `automation-shopee-*` conversations = `0`; active `preview-*` messages = `0`; retired synthetic conversations = `8`; retired preview messages = `22`.
    - Production API readback sau cleanup: `khogiadungcona` Shopee list con `7` active conversations, tat ca numeric; khach `duongthanhhung0707619999` chi con numeric conversation `948993730663073737`, `sync_cursor=2422548006467617137`.
    - Post-cleanup automation retry doc duoc `5` authoritative messages nhung Worker ingest response timeout; D1/API readback ngay sau do van sach: active synthetic = `0`, active preview = `0`, API active synthetic = `0`.
- Chat/CSKH AI price-content hard block dang trong phase 2026-07-06:
  - Core owner: Chat Worker AI send/policy trong `apps/chat-worker-api/src/core/ai-send-policy-core.js`, `apps/chat-worker-api/src/core/ai-policy-core.js`, va `apps/chat-worker-api/src/core/send-core.js`.
  - Rule moi: AI khong duoc soan, goi y tu gui, hoac auto-send noi dung lien quan den gia, so tien, giam gia, khuyen mai, voucher hoac uu dai.
  - Neu khach hoi gia hoac draft AI chua noi dung gia, Chat Worker tra `ai_price_content_blocked`, `suggested_text=""`, `auto_send=false`, `auto_send_readiness.eligible=false`.
  - `sendChatMessage` chan stale AI auto-countdown/source AI truoc khi luu/gui; tin nhan nhan vien tu nhap khong bi gate nay.
  - Prompt/context AI khong dua `price` vao phan don/san pham; Product Context fallback bo cum `gia`; default AI note chot rule khong tra gia.
  - History learning luon bo Q&A lien quan gia/so tien, ke ca flag legacy `include_price_specific=true`.
  - Regression test pass: `npm test --prefix apps/chat-worker-api`; `node scripts/test-chat-history-learning.mjs`; `node scripts/test-chat-product-context.mjs`; `node scripts/test-chat-ai-policy.mjs`; `node scripts/test-chat-order-context-guard.mjs`.
  - Chat Worker deploy version: `0cd041c6-ac80-45c0-ab64-3dd15f66789d`.
  - Production verification pass:
    - `POST /api/chat/ai/eligibility-probe` voi `Mau nay bao nhieu tien vay shop` tra `policy_status=blocked`, `auto_reply_gate=ai_price_content_blocked`, `suggested_text=""`, `auto_send=false`, `eligible=false`.
    - `POST /api/chat/messages/send` voi `source=ai_auto_countdown` va noi dung co `99.000d` tra `ok=false`, `error_code=ai_price_content_blocked`, khong luu/gui.
    - Probe `alo shop oi` van tra `policy_status=approved`, `auto_send=true`, `eligible=true`, khong bi price gate chan.
- Chat/CSKH AI product clarification hardening da deploy trong phase 2026-07-06:
  - Core owner: Chat Worker Product Context trong `apps/chat-worker-api/src/core/product-context-core.js`.
  - File moi tach de giu size rule: `apps/chat-worker-api/src/core/product-context-reply-core.js`.
  - AI policy owner tach them `apps/chat-worker-api/src/core/ai-policy-response-core.js`; `ai-policy-core.js` xuong duoi 30KB.
  - Rule moi: loi chao/FAQ chung nhu `alo` khong duoc ep vao Product Context va khong hoi nguoc `SKU/model`.
  - Neu khach mo ta bang ngon ngu tu nhien nhu `dui den cam bien`, `dui den dieu khien`, AI phai hoi tiep bang ten/dac diem khach hieu hoac xin anh san pham; khong bat khach doc ma ky thuat noi bo.
  - Playground/no-conversation request khong di Pool Scheduler; tranh loi `customer_message_required` tren man Train AI noi bo.
  - Regression test: `npm run check` trong `apps/chat-worker-api` pass; `node scripts/test-chat-product-context.mjs` pass; smoke `suggestChatReply` voi `alo` va `dui den cam bien loai dieu khien` khong con hoi SKU/model.
  - Chat Worker deploy version hien tai: `e07bb0a9-e290-4182-a1e5-6461fa625d5e`.
  - Production readback pass:
    - `alo` tra `safe_generic_reply`, `allowed=true`, `eligible=true`, `auto_send=true`, khong hoi SKU/model.
    - Cau da day `shop oi` tra `matched_trained_answer`, `allowed=true`, `eligible=true`, `auto_send=true`, `agent_handoff_required=false`.
    - `dui den cam bien loai dieu khien` tra `ask_clarification`: hoi dac diem cam bien/dieu khien/remote hoac anh san pham, `has_forbidden_ask=false`.
    - Case san pham mo ho van giu an toan: `knowledge_missing`, `answer_mode=ask_clarification`, `auto_send=false`, `risk=product_match_below_threshold`.
  - Cleanup sau verify: da xoa 2 `chat_ai_jobs` probe `codex_production_probe_*`; readback `probe_jobs=0`, `probe_suggestions=0`, `probe_unmatched=0`.
- Chat/CSKH auto-reply gate fix da deploy trong phase 2026-07-06:
  - Core owner: `apps/chat-worker-api/src/core/ai-policy-core.js`.
  - Rule moi: cau da day/FAQ an toan va safe generic reply duoc tin cay thi khong bi warning chung `shop chua co API/manual/import` day ve handoff. Chi warning loi that nhu timeout, khong doc duoc Core, token/permission moi chan trusted reply.
  - Regression test: `apps/chat-worker-api/scripts/test-auto-reply-settings.mjs` assert `agent_handoff_required=false` va `auto_send_readiness.eligible=true` cho `matched_trained_answer`.
  - Chat Worker deploy version: `e07bb0a9-e290-4182-a1e5-6461fa625d5e`.
  - UI `Goi y AI` tren Chat/CSKH gui `chat_ai_delivery=direct_gemini` de khong bi cho Pool Scheduler khi khong co runner; van giu fallback poll neu server tra pending. Production readback static FE da co marker `direct_gemini`.
- Chat/CSKH AI history learning da deploy trong phase 2026-07-06:
  - Core owner: `apps/chat-worker-api/src/core/ai-history-learning-core.js`.
  - API moi: `POST /api/chat/ai/learn-from-history`.
  - Rule moi: chi quet Chat Core de tao ung vien Q&A tu cap `customer -> shop`; khong tu ghi vao `ai_knowledge_base`, khong auto-approve, khong hoc thang raw chat.
  - Bo loc an toan: bo qua loi chao don gian, du lieu rieng tu da redacted, ma don/van don/trang thai giao hang, gia co so tien, va candidate trung lap.
  - Neu bat `save_to_suggestions=true` thi chi ghi nhap vao `ai_suggestions` voi `source=historical_chat_learning`; operator van phai duyet/sua truoc khi luu knowledge chinh thuc.
  - Regression test: `npm run check` trong `apps/chat-worker-api` pass; `node scripts/test-chat-history-learning.mjs` pass; `node scripts/test-chat-product-context.mjs` pass.
  - Chat Worker deploy version hien tai: `e07bb0a9-e290-4182-a1e5-6461fa625d5e`.
  - Production readback pass: `POST /api/chat/ai/learn-from-history` voi `channel=shopee`, `limit_conversations=20`, `limit=5` tra `mode=preview`, `candidates=5`, `auto_approved=false`, `knowledge_written=false`, `operator_review_required=true`.
- Product Knowledge / Train AI static FE cleanup da deploy trong phase 2026-07-06:
  - File tach de giu size rule: `apps/fe/js/product-knowledge/product-knowledge-visuals.js`, `apps/fe/js/product-knowledge/product-knowledge-status.js`, `apps/fe/js/features/chat-ai-playground/chat-ai-playground-utils.js`, `apps/fe/js/features/chat-ai-playground/chat-ai-playground-training.js`, `apps/fe/js/features/chat-ai-playground/chat-ai-playground-recent-knowledge.js`, `apps/fe/js/features/chat-ai-playground/chat-ai-playground-history-learning.js`.
  - File chinh sau tach: `product-knowledge.js=30028 bytes`, `chat-ai-playground.js=28108 bytes`, deu duoi nguong `find ... -size +30k`.
  - Product Knowledge la man xem du lieu san pham tu ImageFlow/DNA; action tao/sua/duyet an, chi hien trang thai gon `Dang khop voi ImageFlow` hoac `ImageFlow vua cap nhat, nen xem lai noi dung`.
  - Train AI luu nhieu kenh bang cach tao row theo tung kenh nhu hien tai, them metadata an trong `source_tags` (`training_group`, `training_channels`, `training_hash`) de biet cac row duoc day chung; UI hien ket qua luu theo tung kenh.
  - Train AI co them khoi `Goi y tu hoi thoai cu`: goi `POST /api/chat/ai/learn-from-history`, hien candidate tu Chat Core va cho operator bam nap vao form. Candidate san pham dung ten thuong nhu `dui den cam bien`; khong yeu cau SKU/model.
  - UI khong gui `save_to_suggestions`; endpoint chay `mode=preview`. Candidate chi nap vao form va chi thanh tri thuc khi operator bam `Luu vao Train AI`.
  - Static FE deploy version hien tai: `ac309418-65e8-42b7-944c-a6e00d04ae1f`.
  - Production readback that: endpoint tra HTTP `200`, `candidates=12`, bo qua `12` cap tin khong an toan, `auto_approved=false`, `knowledge_written=false`, `operator_review_required=true`.
  - Browser verify production bang profile `shophuyvan-test`: bam `Quet hoi thoai cu`, nap candidate san pham vao form, cau hoi/cau tra loi/ten goi san pham deu co du lieu, khong co field bat buoc SKU; desktop `1366x900`, tablet `820x1180`, mobile `390x844` deu khong tran ngang.
  - Artifact production: `E:\shophuyvan-runtime\ui-verification\chat-ai-history-20260706\production-verification.json` va bo anh cung thu muc.
  - Claude runtime review dung lane visible/headful `/api/open-provider-runtime`, account `account_1`, CDP `9501`; ket luan khong co blocker/high issue. Bundle va response artifact nam tai `E:\shophuyvan-runtime\ui-verification\chat-ai-history-20260706`.
  - Chat Worker khong deploy lai trong dot UI nay; version backend giu `e07bb0a9-e290-4182-a1e5-6461fa625d5e`.
- Chat/CSKH TikTok order panel hardening da deploy trong phase 2026-07-06:
  - Core owner: Order Core read endpoint `/api/core/orders/by-conversation/:conversationId`.
  - File chinh: `apps/worker-api/src/core/shared-data/core-data-core.js`.
  - Rule moi: neu hoi thoai co ma don ro rang thi chi match theo `order_id`; khong OR them `customer_id`.
  - TikTok `customer_id` dang o dang so/shop id/identity yeu thi tra `tiktok_order_id_required`, khong tu keo don gan day cua shop vao panel.
  - Guard test: `scripts/test-chat-order-context-guard.mjs`.
  - Main Worker deploy version: `fdfca2c7-2bd0-4324-85ec-42082340bd0e`.
  - Production API readback pass:
    - Case co `order_ids=584870077897868408` tra dung 1 don, `match_key=order_id`.
    - Case TikTok chi co `customer_id=0909128999` tra rong, `match_state=tiktok_order_id_required`.
    - Hoi thoai that `conv_tiktok_0909128999_automation_tiktok_713ad373a4524344` voi 2 ma don trong message chi tra dung 2 don do.
  - Browser MCP mo trang production bi timeout, nen chua ghi UI-click pass; khong co code frontend phai deploy.
- Endpoint-first taxonomy dang song:
  - Shop API phai di Open Platform truoc.
  - Endpoint co nhung thieu quyen ghi `api_permission_missing`.
  - Token thieu scope ghi `token_scope_missing`.
  - Sau khi kiem official docs ma khong co endpoint moi ghi `endpoint_not_available`.
- Project state guard: Không làm lại phần đã chốt trong file này; nếu docs cũ không đúng hiện trạng thì sửa/xóa để không bị rollback về hướng cũ.
- TikTok được auto theo lịch nếu an toàn; không loop liên tục và phải qua local helper có lock/heartbeat/pause/stop.
- Phase 11 repository cleanup da hoan tat cho cac nhom code Chat, Product,
  Order/Finance/Report, Video UI, ADS archive, D1 retention va R2/evidence.
- Cac commit code da chot:
  - `a8f14f3` - Chat Core sync/channel settings va retire WhatsApp runtime.
  - `ca9a902` - Product AI knowledge grouping/fan-out va Product/SKU workspace.
  - `f80c71a` - Order/Finance/Report, TikTok PII lock va tach Order read-model.
  - `639dd07` - Video dashboard dung shared workspace shell.
  - `a5097c5` - ADS archive Worker, D1 retention/capacity va R2/evidence.
- `apps/worker-api/src/core/orders/read-core.js` da duoc tach khoi label state:
  - `read-core.js`: `26477` bytes.
  - `read-label-core.js`: `12257` bytes.
  - Khong co file JS/TS/Python/Worker da sua vuot `30KB`.
- Cleanup classification:
  - KEEP-CORE: tat ca Core/read-model/runtime dang song trong cac commit tren.
  - KEEP-WRAPPER: khong them wrapper moi.
  - DEPRECATE: khong them lane deprecated moi.
  - DELETE: WhatsApp Worker adapter, WhatsApp Settings JS va owner CSS Settings
    don file cu. Caller audit repo + Python automation khong con runtime caller.
- Khong xoa Cloudflare resource, Chrome profile, queue dang cho, hay du lieu that.

## 2. Production Surfaces

| Surface | Owner | Runtime |
|---|---|---|
| Static FE | `apps/fe` | `https://shophuyvan-analytics.nghiemchihuy.workers.dev` |
| Main Worker API | `apps/worker-api` | `https://huyvan-worker-api.nghiemchihuy.workers.dev` |
| Chat Worker | `apps/chat-worker-api` | Worker `shophuyvan-chat-api` |
| ADS Archive Worker | `apps/ads-archive-worker` | Worker `shv-ads-archive-api` |
| Python automation | `E:\shophuyvan-python-automation\oms_python` | local visible/headful runtime |
| Runtime artifacts | `E:\shophuyvan-runtime` | backups, logs, screenshots, verification |

## 3. Main D1 Current State

- Main Worker production binding `env.DB`:
  - Name: `huyvan-analytics-db-cleanrepack-20260705`
  - UUID: `43063e62-f7f6-441a-80f9-c9d154ce75c2`
- Main Worker production version after switchover:
  `b001f924-a1fa-4a38-8c67-7bf41496f55d`.
- Live measurement at `2026-07-06 00:27 ICT`:
  - Size: `209289216` bytes.
  - Usage: `41.86%` of configured 500 MB Free per-database limit.
  - Remaining: `290710784` bytes.
  - Status: `ok`, below the requested `300 MB` safety target.
- Follow-up measurement at `2026-07-09 19:03 ICT` after the Order workflow audit no-op fix:
  - Size metadata from read-only D1 query: `393539584` bytes.
  - Usage: `78.71%` of configured 500 MB Free per-database limit.
  - Remaining: `106460416` bytes.
  - Main growth source since Phase 11: `order_workflow_mutation_audit` no-change rows.
  - Root fix deployed in Worker version `af47497c-0a95-409f-88ac-f237e27fd608`; after deploy, no new `skipped_no_change` rows were observed in the first post-deploy windows and `skipped_last_5m=0`.
  - Existing old `skipped_no_change` rows were not deleted; cleanup/compaction remains a separate confirmation-gated phase.
- Production readback:
  - `/api/orders?limit=1`: `200`, source `orders_v2_core_runtime`.
  - `/api/core/shops`: `200`.
  - `/api/core/health`: `200`.
  - `/api/orders/badges?fresh=1`: `200`, source `orders_v2_badge_queries`.
  - `/api/orders/debug-status`: `200`.
  - `/api/maintenance/d1-capacity-status` without token: expected `401`.
- Rollback hold:
  - Old D1 `huyvan-analytics-db`,
    UUID `60d0148f-9133-44a8-ad2f-da4d750995f6`, remains intact.
  - Partial target `huyvan-analytics-db-repack-20260705`,
    UUID `d6dcd3d8-e0cc-4dfd-8037-af3a2228a4d2`, remains intact.
  - Khong xoa hai resource nay neu chua co operator confirmation ro rang.
- Rollback action: doi `apps/worker-api/wrangler.toml` `env.DB` ve old UUID,
  dry-run, deploy Main Worker, roi verify Core/order endpoints.

## 4. Storage Ownership

| Data | Canonical owner |
|---|---|
| Warehouse/Order/Finance active truth | Main D1 `env.DB` |
| Chat conversation/message | Chat D1 `shophuyvan-chat-db` |
| Chat attachment | Chat R2 `shophuyvan-chat-files` |
| Main logs/archive metadata | `LOG_DB` = `huyvan-logs-db` |
| Main logs/raw archive objects | `LOG_R2` = `huyvan-logs` |
| Packing/order evidence | `EVIDENCE_R2` = `huyvan-evidence` |
| Legacy primary objects | `STORAGE` = `huyvan-storage` |
| ADS long-term index | ADS D1 `huyvan-ads-index-db` |
| ADS long-term objects | ADS R2 `huyvan-ads-archive` |

Storage rules:

- Main D1 chi giu active Core/read-model/pointer can cho van hanh.
- ADS raw/history du tuoi phai archive truoc khi compact Main D1.
- Packing video object moi di `evidence/packing_videos/*` vao `EVIDENCE_R2`.
- Runtime artifact khong duoc dua vao repo.
- Khong co direct cross-account D1 binding; cross-account ADS dung signed HMAC API,
  idempotency va readback.

## 5. Retention Current State

- Daily/default D1 retention dang gom ADS raw cu, terminal push queue,
  webhook/history payload va cac lane log da co archive-before-delete/compact.
- ADS campaign raw default retention: `30` ngay.
- ADS hourly raw default retention: `30` ngay.
- Khong ha ADS retention xuong `14` ngay neu chua co phase/risk approval rieng.
- Packing video retention: object + metadata theo owner bucket, co binding guard.
- Dry-run khong duoc ghi R2, sua D1, hay tao audit schema.
- Cleanup production phai backup/readback, batch toi da `500` row va doi chieu count.

## 6. Core Ownership

| Domain | Canonical owner |
|---|---|
| Product/SKU/Knowledge/Visual DNA | `apps/worker-api/src/core/products/*`, `src/routes/product-core/*` |
| Order/OMS/status/read-model | `apps/worker-api/src/core/orders/*`, `src/routes/orders/*` |
| Finance/order analytics/report | `src/core/orders/*`, `src/routes/order-analytics/*`, `src/routes/reports/*` |
| D1/R2/ADS archive/evidence | `apps/worker-api/src/core/operations/*`, `apps/ads-archive-worker/*` |
| Chat/CSKH | `apps/chat-worker-api/src/*` |
| UI shell | `apps/fe/layout/*`, `apps/fe/css/theme/*` |
| Automation/report runner | `E:\shophuyvan-python-automation\oms_python` |

Core rule:

```text
Marketplace / import / browser helper / manual input
-> Warehouse/Core
-> UI/Chat/OMS/Dashboard/Export/CRM doc read-model
```

## 7. Shop Capability Map

| Shop | Platform | Mode |
|---|---|---|
| `chihuy1984` | Shopee | official API |
| `chihuy2309` | Shopee | official API |
| `phambich2312` | Shopee | official API |
| `kinhdoanhonlinegiasoc@gmail.com` | Lazada | official API |
| `khogiadungcona` | Shopee | Seller Center fallback |
| `0909128999` | TikTok | browser-helper/manual |

- API shop phai di Open Platform truoc.
- Khong dung du lieu shop khac lam fallback.
- TikTok customer name/phone/address bi platform lock; read-model tra rong va
  `customer_pii_status=platform_locked`, khong xem day la retry error.

## 8. Chat Current State

- Canonical Worker: `apps/chat-worker-api`.
- UI operator: `apps/fe/pages/chat-cskh.html`.
- Settings owner:
  - `apps/fe/settings.html`
  - `apps/fe/css/dashboard/chat-settings/{core,desktop,mobile}.css`
  - `apps/fe/js/dashboard/chat-settings*.js`
  - `apps/fe/js/dashboard/chat/*`
- Zalo canonical lane: local helper/ZCA sidecar -> Chat Worker.
- WhatsApp runtime/UI/adapter da retire; legacy channel value chi duoc read-compat
  voi capability `disabled/none/none`.
- AI mode dang song: `auto_send_guarded`; chi send khi capability va safety gate pass.
- Chat UI chi render capability/read-model; khong goi Product Outlet gate thay cho
  Chat send capability.

## 9. Product Current State

- Product AI knowledge grouping migration:
  `apps/worker-api/migrations/20260703_product_ai_knowledge_grouping.sql`.
- Approved Visual DNA fan-out cac lane:
  `usage`, `compatibility`, `safety_warning`, `faq`, `troubleshooting`.
- `installation` va `wiring_diagram` giu approved-verbatim lane.
- Product/SKU UI owner da tach desktop/mobile; khong dua responsive fix quay lai
  monolith cu.
- Publish UI giu 3 buoc: `San pham -> Shop dang -> Noi dung`.

## 10. Order / Finance / Report Current State

- Order read-model label state owner:
  `apps/worker-api/src/core/orders/read-label-core.js`.
- TikTok monthly report parser chap nhan `.xlsx` va UTF-8 BOM `.csv`.
- TikTok monthly import chia chunk va recursive split khi Worker/Cloudflare tra
  limit/timeout retryable.
- Lazada/Shopee/TikTok report runner phai tra business summary that; khong silent
  success khi file rong, parse rong, upload/import loi.
- Report Upload bulk delete chi xoa danh sach job dang hien thi, confirm mot lan,
  dung existing `DELETE /api/jobs/:id`.
- Profit/Income/Net Profit chi doc Finance Core taxonomy; khong tru phi/voucher
  hai lan va khong dua `shop_discount` vao `marketplace_fee_total`.

## 11. UI Current State

- Shared shell owner:
  - `apps/fe/layout/sidebar.html`
  - `apps/fe/layout/shell-loader.js`
  - `apps/fe/css/theme/shv-workspace-shell.css`
- `dashboard_video.html` da dung shared shell, account widget trong header,
  mobile `Menu`, 3 tab chinh va `Cong cu khac`.
- ADS UI da tach monolith thanh state/runtime/settings/overview/help modules.
- Product, SKU, Settings, Profit, Report Upload va Video da co desktop/mobile owner.
- Moi UI phase moi van phai verify mobile `390x844`, tablet `820x1180`,
  desktop `1366x900`.

## 12. Verification At Phase 11

- `node --check`: pass cho `123` changed/new JS files.
- Chat Core local regression: pass.
- Product AI jobs/schema/workflow: pass.
- Order/Label/manual sync/TikTok finance/parser: pass.
- ADS UI/archive, D1 retention/capacity, R2/evidence, packing video: pass.
- UI design system guard: pass.
- Python TikTok parser compile/test: pass.
- Main Worker Wrangler dry-run: pass, `env.DB` tro dung clean D1.
- ADS Archive Worker Wrangler dry-run: pass.
- `git diff --check`: pass.
- Mojibake marker scan trong changed docs: khong co match.

## 13. Open Items

### Website content admin — 2026-07-28

- `admin.shophuyvan.vn` đã được deploy lại từ `E:\WEB\website shop huy van\shophuyvan\apps\site-admin` với shell giao diện mới, không dùng dashboard mẫu tĩnh và không nối lại bất kỳ module OMS/SKU/tồn kho/đơn hàng cũ nào.
- Production Pages: `adminshophuyvan`, branch `main`, release `03780817`; custom-domain readback nạp `content-admin.js?v=admin-ui-release-2`. Kiểm login UI thật pass ở `1366×900`, `820×1180`, `390×844`, không tràn ngang.
- Cần làm tiếp khi có phiên admin hợp lệ: kiểm luồng đã đăng nhập cho banner, editor sản phẩm, menu/bộ lọc và thư viện ảnh ở đủ 3 breakpoint; không lưu nháp hoặc xuất bản dữ liệu chỉ để test UI.


### Storefront customer navigation correction — 2026-07-28

- Website repo `E:\WEB\website shop huy van\shophuyvan` deployed customer navigation and PDP corrections to Pages project `shophuyvan`; latest preview `https://083a9c89.shophuyvan1.pages.dev`, custom domain `https://shophuyvan.vn`.
- Fixed direct search, PDP thumbnail swap, variant selection, and public menu routes for promotion, guide, and contact. Promotion page never invents discounts: when the public catalog has no published promotion record it clearly states that updates are pending and shows available products instead of an empty grid.
- Current data contract is display-only: `GET /api/core/products/public-catalog` and `GET /api/core/products/public-catalog/:productId`; no marketplace endpoint, Seller Center fallback, or Core/D1 write.
- Production browser evidence passed at desktop `1366x900`, tablet `820x1180`, and mobile `390x844`: all three menu links route correctly, cards/content render, and no page-level horizontal overflow. Detailed handoff: `E:\WEB\website shop huy van\shophuyvan\docs\handoff\LATEST.md`.

### Storefront featured category imagery — 2026-07-28

- User-facing home-category cards now use the real image of the highest-selling product within each catalog category; no static placeholder icon is shown when a representative image is available. The first catalog image is retained on equal sales counts to keep the display stable.
- The website reads only the public Product/Warehouse catalog. No marketplace endpoint, Seller Center fallback, Product/Warehouse Core or D1 write, price/stock/SKU mutation, or Cloudflare resource deletion occurred.
- Pages project `shophuyvan` deployed preview `https://092d131b.shophuyvan1.pages.dev` and verified on `https://shophuyvan.vn`: desktop `1366x900` displayed six loaded images and category navigation to `/category?c=101256` returned six matching products; tablet `820x1180` and mobile `390x844` also displayed six images with no page overflow. Review evidence: `E:\WEB\website shop huy van\shophuyvan\docs\handoff\20260728-featured-category-visual-review.txt`.
1. Theo doi clean D1 size delta moi ngay va normal order/import flow trong it nhat
   mot chu ky van hanh; sau 2026-07-09 can theo doi rieng `order_workflow_mutation_audit`
   de dam bao `skipped_no_change` khong tang lai.
2. Neu can thu gon D1, chi cleanup old `skipped_no_change` rows sau snapshot/backup,
   dry-run, batch toi da `500`, readback va explicit operator confirmation.
3. Giu old D1 trong rollback hold; chi xoa sau explicit operator confirmation.
4. Partial repack target chi duoc xoa sau khi list/readback va user xac nhan.
5. Tiep tuc verify report thang moi; phan loai dung login, OTP/password verify,
   date selection, wrong-period file, parser hay import error.
6. Khong dua history dai quay lai file nay; cap nhat `changelog`/handoff thay the.
