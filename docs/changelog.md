# ShopHuyVan Changelog

## 2026-07-02 - Chat AI playground recent real-order lane

- Updated `apps/worker-api/src/core/shared-data/core-data-core.js` and `apps/worker-api/src/routes/core-data/index.js` so `GET /api/core/orders/search` has a separate `mode=recent` lane. This returns the newest real orders from Order Core when the train screen needs quick real context instead of forcing the operator to remember an old order code first.
- Updated `apps/fe/js/features/chat-ai-playground/chat-ai-playground.js` so the `Chon nhanh don mau` input auto-loads recent real orders on focus or very short input, and shows the order date directly in the picker rows.
- Deployed Main Worker version `317876c5-14a3-4e21-83b3-c2e6fd77fc84` and static Worker version `ee378ebd-aee5-467d-bff2-6b47159cf8d8`.
- Verified production API readback: `GET /api/core/orders/search?platform=shopee&limit=3&mode=recent` returned real recent orders with `match_state=recent_order_core`; exact search `260702KJ6RCDGS` still returned the correct single order; shop-scoped recent mode for `chihuy1984` also returned the correct filtered set.
- Verified the real production page with authenticated profile `E:\codex-chrome-profiles\shophuyvan-test`: desktop `1440x1000`, tablet `1024x1366`, and mobile `390x844` all opened the recent-order list immediately when the order input was focused, with 8 real orders visible. Evidence lives at `E:\shophuyvan-runtime\ui-verification\20260702-chat-ai-playground-order-lane-ee378ebd\{desktop.png,tablet.png,mobile.png,summary.json}`.

## 2026-07-02 - Chat AI playground quick train/test flow and order quick picker

- Updated `apps/fe/pages/chat-ai-playground.html`, `apps/fe/js/features/chat-ai-playground/chat-ai-playground.js`, and `apps/fe/css/features/chat-ai-playground/chat-ai-playground.css` to match the Claude-reviewed operator flow: question first, quick product picker, quick sample-order picker, auto-generated `Dang day cho`, hidden-advanced shop lock, `Test lai`, 3 short explanation rows, and `Cac cau da day gan day`.
- Added Main Worker read-only endpoint `GET /api/core/orders/search` in `apps/worker-api/src/core/shared-data/core-data-core.js` and `apps/worker-api/src/routes/core-data/index.js` so the playground can search real orders by order code, customer, or tracking number without forcing manual order-code typing.
- Deployed Main Worker version `13980b31-011a-4ad7-a2f1-10cc23e01ae4` and static Worker version `38378388-f090-4234-b965-d1f24fa15468`.
- Verified live production readback for the new pickers: `GET /api/core/products/search?q=K256&platform=shopee&limit=5` returned real Product Core matches, and `GET /api/core/orders/search?search=2507&platform=shopee&limit=5` returned real Order Core matches.
- Verified the real production page on desktop `1366x900`, tablet `820x1180`, and mobile `390x844` with an authenticated copied browser profile: no old top strip, no horizontal overflow, product/order quick pickers worked, recent taught entries loaded, and `Hoi AI ngay` returned a draft answer from the selected order context. Evidence lives at `E:\shophuyvan-runtime\ui-verification\20260702-chat-ai-playground-phase12-38378388\summary.json`.

## 2026-07-02 - Chat AI playground global-first scope and product/order context

- Updated `apps/fe/pages/chat-ai-playground.html`, `apps/fe/js/features/chat-ai-playground/chat-ai-playground.js`, and `apps/fe/css/features/chat-ai-playground/chat-ai-playground.css` so the operator flow is global-first: default `Dung chung toan he thong`, shop scope only when explicitly chosen, plus new inputs for `SKU / ma san pham`, `Ten mau / ten san pham`, and `Ma don mau`.
- Updated `apps/chat-worker-api/src/core/{ai-policy-core.js,ai-knowledge-match-core.js}` so knowledge matches can honor `product_sku`, preventing a product-scoped trained answer from leaking sang SKU khac while still keeping global fallback when khong co SKU.
- Deployed Chat Worker version `91d6fe5d-b1b8-4728-909e-461528574143` and static Worker version `6040ce6f-90d3-4948-bb41-bfb122446581` from scoped staging copies to avoid mang theo worktree dirty ngoai scope.
- Verified production backend with a safe smoke: temporary KB `SKU: CODEX-SKU-VERIFY-01` matched `exact` only when the same `product_sku` was sent, and did not match when a different SKU was used; all smoke rows were deleted after readback.
- Verified production UI desktop `1366x900`, tablet `820x1180`, and mobile `390x844`; the page now shows the global/shop scope switch, product/order context fields, hidden-by-default shop field, and correct readback meta. Evidence is stored at `E:\shophuyvan-runtime\ui-verification\20260702-chat-ai-playground-global-context-6040ce6f\summary.json`.

## 2026-07-02 - Product DNA backlog gemini-first recovery

- Updated `apps/worker-api/src/core/products/product-ai-job-core.js` so failed Product DNA knowledge jobs are requeued with refreshed `provider_order=gemini,chatgpt,claude` and cleared stale `result_json`, instead of retrying with old provider state.
- Updated local ImageFlow runner `D:\ImageFlow\pipeline_helpers\core\prompt_core\product_knowledge_job_runner.py` so the active configured provider order overrides stale payload order; old failed jobs now follow the current gemini-first lane automatically.
- Added idle auto-backfill to the same ImageFlow runner: when `claim_job()` finds no queued Product Knowledge job, the runner now calls `POST /api/product-core/visual-dna/backfill-knowledge` with a small confirmed batch and then resumes claiming, so historical failed/missing DNA knowledge rows self-heal over time.
- Added regression coverage in `scripts/test-product-ai-jobs.mjs` for gemini-first retry order and failed-job result reset; `node scripts/test-product-ai-jobs.mjs` and `node scripts/test-product-core-workflow.mjs` passed after the hotfix.
- Deployed Main Worker hotfix version `adbb9d76-3190-4616-9563-b246af30a47a`, restarted only the ImageFlow UI server on `7096`, and confirmed local provider status with `gemini` online while `chatgpt` and `claude` remained offline.
- Verified canary recovery end-to-end on SKU `K256_BANCHAILONGMEM`: backfill retried 5 missing types, then production readback showed 5 draft rows (`knowledge_id=84..88`) with `source_dna_version=dna-v1`, `source_visual_dna_id=78`, and `created_by=ai_pool:gemini`.
- Started historical backlog drain with `POST /api/product-core/visual-dna/backfill-knowledge` `limit=5`; the batch retried 18 failed jobs and the production backlog preview immediately moved on to the next candidate set, showing the previous top group was no longer stuck on the same failed provider-order state.
- Restarted `7096` after the auto-backfill patch and verified real runner logs: `Backfill queued processed=5 created=0 retried=14`, then completed Product Knowledge jobs via gemini, then another `Backfill queued processed=5 created=0 retried=25`, confirming the queue self-heals without manual API calls.

## 2026-07-02 - Chat AI settings wording production cleanup

- Updated `settings.html`, `chat-settings.js`, and `chat-settings-agent.js` so the Chat/AI settings screen now speaks in operator language: `Tự trả lời khi đủ điều kiện`, `Chỉ soạn nháp để nhân viên xem lại`, and clearer memory/training guidance instead of old suggest-only wording.
- Kept the backend rule unchanged: production still runs with `allow_auto_send=true`, `ai_mode=auto_send_guarded`, and the same 4-gate safety flow; this lane only fixed operator-facing wording and status text.
- Deployed the static Worker lane from the scoped staging snapshot, uploading only `/settings.html`, `/js/dashboard/chat-settings.js`, and `/js/dashboard/chat-settings-agent.js`, finalizing on version `7a6b3bff-4626-4df6-933f-dea4c7d6858e`.
- Verified the real production `settings` page on desktop `1366x900`, tablet `820x1180`, and mobile `390x844` with no horizontal overflow, no login prompt, the new mode labels visible, the old suggest-only copy removed, and the WhatsApp hidden-channel card updated; evidence is stored at `E:\shophuyvan-runtime\ui-verification\20260702-settings-ai-copy-7a6b3bff\summary.json`.

## 2026-07-02 - Product Knowledge lineage UI production follow-up

- Added Product Knowledge UI lineage helpers so the queue, editor inline help, and Visual DNA panel surface `source_dna_version`, stale/current state, and a human-readable stale reason instead of raw backend tokens.
- Added the new queue filter `Đang khớp DNA` / `Cần soạn lại`, backed by production requests `stale=0` and `stale=1`.
- Split Product Knowledge FE ownership into `product-knowledge.js` plus dedicated `product-knowledge-meta.js` and `product-knowledge-lineage.js` so the main file returns below the 30KB rule.
- Deployed static Worker `shophuyvan-analytics` twice for this lane, finalizing on version `55e3a28f-e2b0-4ded-b6e2-0bc16c64235a`.
- Verified production with an authenticated copied browser profile on desktop `1366x900`, tablet `820x1180`, and mobile `390x844`; all viewports had `overflow=false`, and screenshots were saved under `E:\shophuyvan-runtime\browser-verify\product-knowledge-lineage-20260702`.
- Created two temporary draft smoke rows (`SMOKE_UI_DNA_LINEAGE_20260702A CURRENT/STALE`) to verify real lineage rendering against approved Visual DNA, then deleted the 2 knowledge rows and 2 audit events immediately after verification.

## 2026-07-02 - Chat AI playground production deploy and operator copy cleanup

- Deployed static FE lane for `chat-ai-playground.html` and the shared entry points (`sidebar`, `shell-loader`, `auth-guard`, `dashboard-home`, `chat-cskh`) to production, finalized on static Worker version `d3f16a00-7630-4e52-85ee-b73a94f320d3`.
- Removed operator-facing technical copy from the chat detail panels so the UI no longer shows `Order Core`, `Product Core`, or `read-model` in the production Chat/CSKH flow.
- Verified the real operator flow `Chat/CSKH -> Train AI nội bộ` with a natural-language teach/test round-trip: save one approved answer, ask again, receive `trained_answer_exact`, then delete the test knowledge rows.
- Verified production on desktop `1366x900`, tablet `820x1180`, and mobile `390x844` with no horizontal overflow and no visible technical strings; evidence lives at `E:\shophuyvan-runtime\ui-verification\20260702-chat-ai-playground-d3f16a00\summary.json`.

## 2026-07-02 - Product DNA to Knowledge autoflow completed

- Added Product Core lineage/stale fields for AI-owned Product Knowledge: `product_ai_jobs.source_visual_dna_id`, `product_ai_jobs.dna_version`, `product_knowledge.source_dna_version`, `product_knowledge.is_stale`, `product_knowledge.stale_reason`, plus the new D1 table `product_dna_knowledge_sync_state`.
- Split Product Core helper ownership so Visual DNA normalization and event writes no longer bloat the main workflow file.
- When a new approved Visual DNA version is inserted, Product Core now auto-fans out AI jobs for `usage`, `compatibility`, `safety_warning`, `faq`, and `troubleshooting`; `installation` and `wiring_diagram` remain on the approved-verbatim bundle lane.
- Added DNA-version idempotency, stale handling for old queued/running jobs, and stale marking for old draft/pending-review knowledge from previous DNA versions.
- Updated Product Core API/read-model so Product Knowledge list/read routes expose `source_dna_version`, `is_stale`, `stale_reason`, and support `stale=1|0` filtering.
- Applied remote D1 migration `20260701_product_dna_knowledge_autoflow.sql`, deployed Main Worker version `eae14a24-cea6-41c9-acbb-382de1dfee82`, and verified production by D1 readback plus authenticated API readback.
- Verified a controlled smoke on SKU `1_DUI_DEN_DK_K84`: `dna-v4` materialized 5 draft knowledge rows and correctly stale/canceled older `dna-v2` / `dna-v3` work; then cleaned all smoke rows back out of production so no test drafts/events remain.

## 2026-06-30 - Canonical docs cleanup and stale history removal

- Rewrote `docs/README.md`, `docs/PROJECT-CURRENT-STATE.md`, and `docs/SHOPHUYVAN-PROJECT-SNAPSHOT.md` so they describe the current owner paths, active runtime lanes, and open work instead of carrying long rollout history.
- Replaced oversized feature docs with short canonical docs for Core/Warehouse, Marketplace API, Chat/CSKH, Automation, UI/UX, Facebook CRM, and repository operations.
- Added compatibility shim files for legacy doc paths still referenced by older guards and skills: `warehouse-core-map.md`, `core-data-map.md`, `shop-order-product-core-plan.md`, `marketplace-endpoint-master-checklist.md`, and `marketplace-endpoint-progress.md`.
- Removed old archive history docs after repo caller scan showed no remaining references in active docs or scripts.
- Removed one temp verification script that no longer had repo callers.
- Retired the old standalone Zalo page into a redirect wrapper to `/settings.html#zalo-local` and removed its private CSS/JS files because settings now owns the Zalo local workflow.
- Retired `promotions-list.html` and `flash-auto.html` into redirect wrappers to `promotions.html`, while keeping `reviews.html` as the last active legacy review lane until a shell replacement exists.
- Deleted the old FE-only legacy pages and assets that no longer matched the current shell: `promotions-list.html`, `flash-auto.html`, `chat-zalo.html`, `reviews.html`, `shopee-review.html`, and their page-private review assets.
- Deleted `admin-shopee-diagnostics.html` plus its page-private JS/CSS after `apps/fe` caller scan confirmed no remaining runtime callers.

## 2026-06-14 - Removed direct account-pool reads from Chat/Product AI gateway

- Added a Pool Scheduler account snapshot API that strips runtime locks and lease hashes.
- Moved ImageFlow gateway account/session listing into `local_ai_gateway_account_catalog.py`.
- Removed direct pool-file reads from the gateway rotation and provider-session paths used by Chat AI and Product Knowledge.
- Removed a shadowed legacy chat handler that bypassed the scheduled provider wrapper.
- Added a regression test that blocks direct `accounts_pool.json` access in the Chat/Product gateway and runner modules.
- Split the gateway account catalog so every touched Python file remains below 30KB.
- Restarted only the ImageFlow UI server and verified provider status, provider sessions, runner polling, and an acquire/heartbeat/release smoke with zero residual leases.

## 2026-06-13 - Chat AI normal drafts moved to ImageFlow Pool Scheduler

- Added Chat D1 `chat_ai_jobs` with idempotency, lease, heartbeat, retry/backoff, and exactly-once suggestion materialization.
- Routed only `normal_draft` requests through ImageFlow Pool Scheduler (`ChatGPT -> Claude`); Product Core controlled replies remain synchronous.
- Added token-protected claim/heartbeat/complete routes and sanitized UI job-status responses; unauthenticated job listing now returns `401`.
- Added frontend job polling and immediate reuse of already-completed idempotent jobs without exposing prompt payloads.
- Kept every generated answer as `needs_review`, `draft`, `auto_send=false` and preserved Product/Chat Core evidence.
- Verified production queue job `caij_e0faa573e99247ca94541a965622a051` through ChatGPT account `4`, then removed all isolated E2E rows.
- Deployed Chat Worker version `90108a53-9973-434d-8c6b-773e106947f3` and static Worker version `d9c69cd6-9d21-4aa8-b86b-2347fc1a6658`.
- Verified the real `Gợi ý AI` button and responsive layouts at desktop, tablet, and mobile with no horizontal overflow or console errors.

## 2026-06-13 - D1 webhook cleanup and Product AI production verification

- Backed up production D1 schema and `marketplace_webhook_events` before cleanup under `E:\shophuyvan-runtime\backups\d1\20260613-173551-webhook-cleanup`.
- Deleted only 9,902 old `marketplace_webhook_events` rows older than `2026-05-14 10:36:57`; immediate post-cleanup retained count was 9,893 recent webhook rows.
- Latest readback after new webhook arrivals: 9,906 webhook rows, 0 rows older than the cutoff, D1 size about 418.01 MB.
- Applied/reconciled Product AI job migrations and deployed Main Worker version `71d6d039-494c-45aa-8b20-64e77c0c3869`.
- Patched ImageFlow local Product AI runner to avoid live-preflight account storms, rotate failed accounts, and hard-timeout provider calls.
- Verified production Product AI Pool Scheduler with job `paij_bf701e4f3bc94772a8ed2fcda613806d`; D1 readback created `product_knowledge.id=10` as `approval_status=draft`, `approved_verbatim=0`.
- Closed queue-owned ImageFlow Chrome runtimes opened during verification without global Chrome kill.

## 2026-06-13 - Product Core AI jobs through ImageFlow Pool Scheduler

- Added Product Core-owned `product_ai_jobs` D1 queue for Product Knowledge draft generation.
- Added authenticated Product Core job routes for create/list/get/claim/heartbeat/complete.
- Added service-runner guards so claim/heartbeat/complete cannot be called by a normal browser user.
- Completion writes only `approval_status=draft` Product Knowledge and uses an atomic `running -> completing -> done` lock to avoid duplicate drafts.
- Added ImageFlow local Product Knowledge job runner that polls Product Core outbound and uses the existing Pool Scheduler-backed Claude/ChatGPT text runner.
- Kept Cloudflare Worker out of localhost calls; ImageFlow local is the only side that touches provider browser accounts.
- Targeted tests, syntax checks, Worker dry-run, and local Worker smoke passed.
- Production migration/deploy is blocked because `huyvan-analytics-db` is at the Cloudflare D1 500 MB limit; no Worker production deploy was run after the remote migration failed.

## 2026-06-12 - Product UI shared shell and product-name font hotfix

- Added shared Product UI shell CSS for `admin-products.html`, `sku.html`, and `product-knowledge.html`.
- Added reusable operator UI token/contract CSS: `shophuyvan-design-tokens.css` operator variables and `shv-operator-standard.css`.
- Documented the mandatory font/color/sidebar rule in `docs/features/ui-ux.md` so future operator pages use one standard instead of page-local styles.
- Brought Product Knowledge into the same light Product sidebar shell as the Product Master/SKU pages.
- Reduced product-name typography to Arial/Helvetica 10px, weight 500, line-height 12px after production verification showed the previous font weight still looked too large.
- Deployed static Worker `shophuyvan-analytics`: Product font UI version `662bd060-5c88-4099-aec3-d19d5a75c715`, final shared token/contract asset version `d31dabca-39c7-49d5-8074-89aa05849bb0`.
- Verified production desktop/tablet/mobile: no horizontal overflow, shared sidebar/light palette, and computed product-name font styles match the compact rule.

## 2026-06-12 - Product pages unified sidebar and compact fonts

- Sent the current Product page issue, Dashboard reference screenshot, two user screenshots, and real Product page source files to Gemini visible/headful runtime.
- Unified `admin-products.html` and `sku.html` sidebar groups into `Kho hàng` and `Vận hành` so Product navigation has the same structure on both pages.
- Reduced Product row typography and density for variation mapping rows and stock rows.
- Removed visible ShipXanh reference UI and unused `sku-reference-strip` styles from the SKU page.
- Cache-busted SKU CSS so production can load the new compact Product workspace styles.
- Deployed static Worker `shophuyvan-analytics` final version `4c24221a-ccdc-48dc-9875-da3310173618` and verified production desktop/tablet/mobile plus navigation between `Sản phẩm kho` and `Kết nối SKU đa sàn`.

## 2026-06-12 - Product Master compact UI rebuild

- Sent the real Product Master code bundle and two user screenshots to Gemini visible/headful runtime after Claude hit free quota.
- Removed the Product Master ShipXanh reference banner/button/function/style and the Product page `Đơn âm tiền` menu/tab/table UI.
- Added a compact Product Master workspace stylesheet with smaller typography, denser filters, smaller variation rows, and responsive desktop/tablet/mobile behavior.
- Kept shared Order Analytics/Finance negative-profit backend code untouched; only the Product Master screen entry was removed.
- Deployed static Worker `shophuyvan-analytics` version `50deedf2-8ae0-4c94-bb1f-c3f83ee5c713`.
- Verified production desktop/tablet/mobile, status-tab filtering, and the `Đăng đa sàn` modal.

## 2026-06-12 - Product Knowledge compact one-screen UI

- Reworked `product-knowledge.html` from the previous multi-step review layout into a compact one-screen PC workspace.
- Kept queue, editor, source image upload, Visual DNA lookup, and unmatched cases visible in one 1366x900 viewport without page-level horizontal or vertical overflow.
- Fixed the source image upload flow so the file picker is usable before saving a draft; upload now auto-saves a draft when SKU/model are present, then uploads the selected image.
- Sent the user screenshot plus real HTML/CSS/JS to Claude web visible runtime for review, then adapted the output to remove wizard/tab navigation per the latest operator requirement.
- Deployed static Worker `shophuyvan-analytics` version `a66e9546-4156-4f9a-8a07-5460992b7d57`.
- Verified production desktop/tablet/mobile and a real source-image upload smoke; cleaned the smoke R2 object plus D1 knowledge/source/event rows back to zero.

## 2026-06-12 - Product Knowledge UI redesign

- Sent the real Product Knowledge code bundle and production screenshots to Claude web/CDP for UI review.
- Rebuilt `product-knowledge.html` into three operator modes: `Cần duyệt`, `Soạn nội dung`, and `Tra DNA & ca chưa khớp`.
- Split the Knowledge editor into a three-step wizard and kept installation/wiring source images in a dedicated step.
- Added a dashboard shortcut to `Kho tri thức` and renamed the Product Master entry to `Kho tri thức sản phẩm`.
- Deployed static Worker `shophuyvan-analytics` version `dafcadfe-d3a2-474a-a210-9e3f79b72a54`.
- Verified production desktop, tablet, mobile, dashboard shortcut click, and Product Master link with the ShopHuyVan Chrome profile.

## 2026-06-12 - Product Knowledge source image editor

- Added Product Core source APIs for `GET/POST /api/product-core/knowledge/:id/sources`.
- Added the `Ảnh hướng dẫn` editor to the Product Knowledge operation page for original wiring images, original installation images, AI reference diagrams, and source documents.
- Deployed Main Worker version `957d0bb4-f3c3-4c78-8bbe-18726f06ebf4` and static Worker version `e8a0528a-6818-490c-8263-70b55c72e6da`.
- Verified source API write/read/cleanup on production and checked the production UI on desktop, tablet, and mobile.

## 2026-06-12 - Product Core DNA bundle for installation/wiring

- Added bundle-aware Visual DNA sync so ImageFlow/input files can include approved `installation` and `wiring_diagram` Knowledge in the same request.
- Added `product_knowledge_sources` writes for original guide images and AI-redrawn reference diagrams.
- Kept storage normalized: Visual DNA, Product Knowledge, and source assets remain separate tables even when synced together.
- Enforced review workflow for bundled approved Knowledge through `draft -> pending_review -> approved`.
- Deployed Main Worker version `549002b6-315d-4907-a145-e6311b108a28` and smoke-tested/cleaned a K102-style bundle.

## 2026-06-12 - SHV-7 K242 production E2E

- Synced approved K242 Visual DNA into Product Core (`product_visual_dna.id=4`, `dna-v242`).
- Added approved-verbatim K242 wiring Knowledge through the review workflow (`product_knowledge.id=2`).
- Fixed Chat technical intent detection for the common phrase `đấu dây`.
- Verified production Chat returns exactly the approved-verbatim K242 wiring block with `provider=product_core`, `auto_send=false`, and evidence snapshot `evidence_82dd6700-74eb-49f2-b760-e2b00732709f`.
- Verified blurry/no-model technical input writes unmatched candidate `unmatched_037148d8-4c1b-4518-b983-1693ef68f114` and returns `handoff`.
- Deployed Chat Worker version `83b697da-1d05-4220-9067-77f6354d65da`.

## 2026-06-12 - SHV-4/5 Chat Product Context and suggest-only

- Added authenticated `POST /api/chat/product-context/resolve` with SKU/model confidence matching, approved Visual DNA/Knowledge, risk flags, and controlled answer modes.
- Added Product Core unmatched-candidate writer with open-case dedupe.
- Technical and electrical questions now use approved-verbatim Knowledge and approved diagram metadata without Gemini paraphrasing.
- Every successful AI draft now writes immutable `ai_answer_evidence` before returning the suggestion.
- Hard-locked Chat AI and backend auto-reply to suggest-only, regardless of stale auto-send settings.
- Added Product Context/evidence regression tests and included the new modules in Worker syntax checks.

## 2026-06-12 - Product Core Visual DNA sync hotfix

- Fixed the ImageFlow sync contract so Product Core accepts `dna-vN` versions instead of requiring numeric `dna_version`.
- Added a backend auth gate for `/api/product-core/*`: admin session token or dedicated Product Core/ImageFlow service token is required.
- Preserved IF-0 top-level Visual DNA fields from ImageFlow into Product Core `visual_dna_json` and `source_assets_json`.
- Added regression assertions to `scripts/test-product-core-workflow.mjs` for `dna-vN`, auth, and ImageFlow payload compatibility.
- Deployed Main Worker version `0c7d49cd-78fb-4595-86a4-7ed17530b10f`, configured `PRODUCT_CORE_VISUAL_DNA_SYNC_TOKEN`, and verified an ImageFlow client smoke sync/cleanup.
- Split unmatched-product candidate handling from the main workflow to keep Product Core Worker modules below 30KB.
- Added protected `GET /api/product-core/unmatched-candidates` for IF-3 ImageFlow candidate review queue.
- Deployed Main Worker version `40ec0901-a8ab-4f7a-a8b5-5680c311d0d9` for IF-3 candidate queue readback.

## 2026-06-12 - SHV-1/2 Product Core visual DNA and Knowledge workflow

- Added internal Product Core APIs for approved ImageFlow visual DNA sync, visual DNA readback/events, and Product Knowledge draft/review/approve/reject workflow.
- Added Main D1 workflow columns/indexes for visual DNA idempotency, conflict detection, important-part review flags, Knowledge type/content/state, and approved-verbatim controls.
- Added the operator page `product-knowledge.html` with queue, editor, approved DNA panel, and mobile/tablet/desktop responsive layout.
- Deployed Main Worker version `43ae5f6c-234a-4dd7-b0b3-abfff91096bc` and static Worker version `bcae6681-b441-45b3-aecb-f66575e2365e`.

## 2026-06-12 - SHV-0 Product Core AI schema

- Added non-destructive Main D1 schema for `product_visual_dna`, `product_knowledge`, `product_knowledge_sources`, `product_knowledge_events`, and `unmatched_product_candidates`.
- Added Chat D1 schema for `ai_answer_evidence` so Chat stores answer evidence snapshots without duplicating Product Core.
- Applied both remote D1 migrations and confirmed table/index readback on production databases.

## 2026-06-12 - WhatsApp local autostart and manual launcher

- Fixed the encoded-space launcher path that prevented the WhatsApp sidecar from starting with Windows.
- Added the per-user `shophuyvan-whatsapp://start` Windows protocol and a manual start button in Chat settings.
- Added a compact profile frame showing the WhatsApp profile root and seven phone-number folders.
- Deployed static Worker version `5a900049-fbde-4d7e-8075-7dd95fadb050` and verified desktop, tablet, and mobile layouts.

## 2026-06-12 - WhatsApp profile folders normalized by phone number

- Replaced the `LocalAuth` folder convention `session-<account>` with direct phone-number profile folders.
- Added startup migration with collision protection and rollback-friendly legacy quarantine.
- Prevented the obsolete `shophuyvan-whatsapp` default profile from being recreated.

## 2026-06-12 - Consolidated project documentation by feature

- Added `docs/README.md` as the single documentation entry point.
- Consolidated Core/Warehouse, Marketplace API, Chat/CSKH, UI/UX, Automation, Facebook CRM, and repository operations into one document per feature.
- Consolidated completed cleanup and handoff history into archive files.
- Moved machine-readable contracts and generated reports into dedicated folders.

## 2026-06-11 - WhatsApp phone-first identity and send action

- The local WhatsApp sidecar now exposes `phone_number` and `display_name` from the real logged-in WhatsApp account, so Chat settings shows the phone number as the primary account label.
- Added `POST /api/send-message` on the local sidecar with validation and a strict success rule: the request is only marked successful when WhatsApp Web returns a real `platform_message_id`.
- Added a direct send form to Chat settings so operators can send a WhatsApp message from the same settings screen after the local account is ready.
- Deployed static Worker version `a0d5776d-0a0a-43aa-b572-08db3fcc80fe` and verified the production settings page on desktop, tablet, and mobile.
- Added non-destructive stop behavior for WhatsApp local sessions: `stop` keeps `LocalAuth` session, `logout` wipes it, and sidecar startup now auto-loads all stored `session-*` profiles.
- Updated production settings UI so operators now see separate actions `Tắt tạm giữ phiên` and `Đăng xuất xoá phiên`.

## 2026-06-11 - WhatsApp settings production deploy

- Cleaned the worktree by stashing unrelated dirty changes before deploy, then restored only WhatsApp/settings scope.
- Deployed Chat Worker version `516b3eda-a067-4f9e-80f7-afcb4b184786` and static Worker version `8f36d6a0-7c3b-4e19-853d-6fb762f12030`.
- Connected the local WhatsApp sidecar with the existing browser-helper secret in local `.env.local`; production settings can read the sidecar after browser Local Network Access permission is granted.

## 2026-06-11 - WhatsApp settings in Chat settings page

- Added a WhatsApp connection card to `settings.html` under `Kênh chat` so operators can see local status, add another account, open QR login, refresh state, and open the local manager from Chat settings.
- Added `apps/fe/js/dashboard/chat-settings-whatsapp.js` as a separate module to keep the existing settings controller under the 30KB file limit.
- Added CORS/private-network headers to `E:\tool whatsapp\server.js` so the settings page can call the local WhatsApp sidecar at `127.0.0.1:8796`.

## 2026-06-11 - WhatsApp browser-helper bridge scaffold

- Added Chat Core support for channel `whatsapp` as `shop_chat_mode=browser_helper`, `send_capability=none`, `sync_capability=browser_helper`.
- Added browser-helper send queue polling so local sidecars can send queued messages and push readback with `platform_message_id`.
- Added local sidecar scaffold at `E:\tool whatsapp` using `whatsapp-web.js`; it runs headful, stores session under the automation profile root, and does not use WhatsApp Cloud API.
- Updated `AGENTS.md` to require reading `C:\Users\Admin\Downloads\CODEX_AGENT_RULES.md` before each processing session.
## 2026-07-02 - Product Knowledge auto-backfill safety rollback

- Tat `product_core_ai_jobs.auto_backfill_enabled` trong `D:\ImageFlow\pipeline_config.json` va `pipeline_config.example.json`.
- Doi default `auto_backfill_enabled` cua `D:\ImageFlow\pipeline_helpers\core\prompt_core\product_knowledge_job_runner.py` ve `false`.
- Ly do: idle preflight backfill tu dong tiep tuc requeue backlog, dan den Product Knowledge runner tiep tuc goi provider va lam operator thay ChatGPT/Gemini/Claude chay lien tuc du khong co thao tac moi.
- Ket qua mong doi: runner chi con xu ly khi queue da co job that; backlog drain chi xay ra khi chu dong bat lai co cau hinh hoac goi endpoint backfill thu cong.

## 2026-07-02 - Product Knowledge strict provider and output gate

- Them `force_provider_preflight_scan=true` cho `product_core_ai_jobs` trong ImageFlow config.
- Product Knowledge text lane bo `skip_preflight=true` va ep `force_preflight_scan` truoc khi chon account.
- Source analysis, Product Knowledge image grounding va listing image lane nay loc `candidate_account_ids` tu provider preflight truoc khi lease.
- `normalize_generated_draft()` khong con salvage prose/raw text de dua vao kho tri thuc; provider phai tra dung JSON object co `title`, `content_text`, `content_json`.
- Them gate `generated_result_unsupported_spec`: neu draft co thong so moi khong nam trong `SOURCE_CONTEXT` thi job fail, khong materialize draft sai.
- Updated `apps/fe/pages/chat-ai-playground.html`, `apps/fe/js/features/chat-ai-playground/chat-ai-playground.js`, and `apps/fe/css/features/chat-ai-playground/chat-ai-playground.css` for the final Claude-reviewed cleanup: removed the duplicated `Dang day cho` block, shrank `Chi ap dung rieng cho 1 shop` into a small advanced link, collapsed `Vi sao AI tra loi nhu vay` into a one-line summary with expandable details, and moved the toast to the top edge so it no longer covers the lower explanation/history blocks.
- Deployed the static FE lane to production on version `c6908b1d-834c-4143-b37f-d3273ec7a0a9`.
- Verified the real production page on desktop `1366x900`, tablet `820x1180`, and mobile `390x844`: no horizontal overflow, no `playgroundTeachingTarget`, shop-only scope stayed hidden by default, reason details stayed collapsed until toggled, and the new toast sat at top `y=18/14`. Product search `K256` still returned real Product Core rows. Current sample order queries `2507` and `260630` now return `Khong tim thay don trong Order Core`, so this final-polish verify was closed on layout/product-context only. Evidence lives at `E:\shophuyvan-runtime\ui-verification\20260702-chat-ai-playground-finalpolish-c6908b1d\summary.json`.
