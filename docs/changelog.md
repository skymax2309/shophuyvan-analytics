# ShopHuyVan Changelog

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
