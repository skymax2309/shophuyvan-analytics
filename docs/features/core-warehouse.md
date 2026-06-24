# Core và Warehouse

## Update 2026-06-24 - Product Core bundle_contents fact for combo included/excluded items

- Product Knowledge now supports `knowledge_type=bundle_contents` for approved facts such as `included_items`, `excluded_items`, and a short operator note.
- Canonical storage lives in `product_knowledge.structured_facts_json`; Product Knowledge UI writes the normalized structure and Chat only reads the approved fact back from Product Core.

## Update 2026-06-23 - Lightweight backup now uses a true lite snapshot

- The lightweight `backups/` lane is now owned by Warehouse/Core maintenance and no longer dumps the full `jobs` table blindly.
- Root cause from live production:
  - Old path tried to read `SELECT * FROM jobs`.
  - Production returned `D1_ERROR: Memory limit exceeded before EOF`.
  - `jobs` currently carries heavy history:
    - `18,224` rows
    - about `10.5 MB` in `payload`
    - about `130.7 MB` in `log_text`
- Core fix:
  - `apps/worker-api/src/core/operations/lightweight-backup-core.js`
  - `apps/worker-api/src/cron/worker-scheduled-jobs.js`
  - `apps/worker-api/src/routes/maintenance/index.js`
  - `apps/worker-api/src/worker-router/primary-routes.js`
- New guarded maintenance route:
  - `POST /api/maintenance/lightweight-backup`
- New backup contract:
  - full `users`
  - full `shops`
  - `jobs.summary`
  - `jobs.status_counts`
  - `jobs.task_type_counts`
  - `jobs.active_jobs` with payload kept only for active rows
  - `jobs.recent_job_meta` without heavy `log_text`
  - marker `snapshot_type=lightweight_ops_backup_v2`
- Production result on 2026-06-23:
  - Created `backups/db-backup-2026-06-23.json`
  - bytes `259,925`
  - row counts:
    - users `5`
    - shops `6`
    - jobs_total `18,224`
    - jobs_active `76`
    - jobs_recent_meta `500`
  - Follow-up retention deleted `backups/db-backup-2026-05-08.json`
  - `backups/` now advances again with newest day `2026-06-23` while still staying at `14` kept objects.
  - Final Worker deploy version: `5c09f5b2-c1a5-4adb-a332-474318623fb5`

## Update 2026-06-23 - D1 retention belongs to Warehouse/Core maintenance

- D1 capacity is now handled at the maintenance/Core layer, not by patching UI screens.
- New files:
  - `apps/worker-api/src/core/operations/d1-retention-core.js`
  - `apps/worker-api/src/cron/worker-scheduled-jobs.js`
  - `apps/worker-api/src/routes/maintenance/index.js`
- Daily Worker cron now:
  - Archives `marketplace_webhook_events` older than `21` days to R2, then deletes those rows from D1.
  - Archives `marketplace_ads_campaign_snapshots.raw_data` older than `45` days to R2, then compacts `raw_data` in D1 to `{}`.
  - Keeps ADS metric columns in D1 so dashboards can still read historical campaign performance without loading heavy raw payloads.
  - Records archive objects in `d1_retention_archive_objects` only after the matching D1 mutation succeeds.
- Production-safe SQL bind limit:
  - Batch size was reduced to `100` rows per D1 mutation after preview runtime exposed `too many SQL variables` with the earlier `500`-row bind list.
- Failure semantics:
  - If a retention attempt uploads a cold archive payload to R2 but the D1 delete/compact mutation fails, the payload can remain in R2 for manual audit, but Warehouse/Core will not write misleading success metadata into `d1_retention_archive_objects`.
- Manual runtime lane:
  - Guarded maintenance route exists for controlled runtime execution:
    - `POST /api/maintenance/d1-retention`
    - `GET /api/maintenance/d1-retention-status`
  - This route is intended for admin/service maintenance and was used through preview runtime because the available account token lacked direct D1 CLI permission.
- Current production sizing before deploy/run:
  - D1 approx size: `492,167,168` bytes.
  - ADS snapshot raw payload total: about `67,427,275` bytes.
  - ADS snapshot raw payload older than `45` days: about `32,323,452` bytes.
- R2 is used only as cold archive for historical payloads. Live modules continue to read normalized Core/read-model data from D1/Warehouse.
- Verified result after cleanup:
  - `marketplace_ads_campaign_snapshots.total_rows = 30,597`
  - `raw_bytes_total = 35,133,727`
  - `old_rows = 0`
  - `old_raw_bytes = 0`
  - `marketplace_webhook_events old_rows = 0`
  - Main Worker deploy version: `171589be-1e3d-4e54-a52c-c08b1a8b5f68`
  - Public unauthenticated calls to the guarded maintenance routes now return `maintenance_auth_required`, confirming the route remains protected after the redeploy.
- Follow-up audit on 2026-06-23:
  - `ads_action_logs.payload_bytes_total = 13,264,961`, `old_rows (>90 days) = 0`
  - `order_fee_details.raw_bytes_total = 12,046,441`, `old_rows (>90 days) = 0`
  - Result: no additional retention action was taken in this pass; `order_fee_details` remains protected finance evidence.

## Update 2026-06-24 - Retention lanes added for ads_action_logs and order_analytics

- Warehouse/Core maintenance now owns 2 thêm lane archive-before-compact:
  - `ads_action_logs`
  - `order_analytics.source_json`
- Core rule remains unchanged:
  - archive full historical payload to R2 first
  - compact only the heavy evidence fields in D1
  - keep the read-model fields that downstream routes still read
- `ads_action_logs` compact policy:
  - move full payload history to R2 archive
  - compact D1 payload columns `before_payload`, `proposed_payload`, `write_payload`, `response_payload`, `readback_payload`
  - keep `status`, `error_code`, `error_message`, `user_facing_result`, `created_at`, `applied_at`, `readback_at`
- `order_analytics` compact policy:
  - move full `source_json` to R2 archive
  - keep `taxonomy`, `source_marker`, `calc_version`, selected top-level finance facts, and archive markers in D1
  - remove heavy duplicated evidence such as `items`, `ads_cpo_components`, formula strings, and partial `payment_detail`
- Maintenance route contract now accepts and reports:
  - `ads_action_logs_retention_days`
  - `ads_action_logs_max_batches`
  - `ads_action_logs_batch_size`
  - `ads_action_logs_dry_run`
  - `order_analytics_retention_days`
  - `order_analytics_max_batches`
  - `order_analytics_batch_size`
  - `order_analytics_dry_run`
- Production deploy:
  - Main Worker version `d109d9e2-68dd-4233-b6eb-17de68d37f3e`
- Production readback on 2026-06-24:
  - public `GET /api/maintenance/d1-retention-status` -> `401 maintenance_auth_required`
  - public `POST /api/maintenance/d1-retention` -> `401 maintenance_auth_required`
  - remote D1 audit:
    - `ads_action_logs`: `5,884` rows, about `14,003,319` bytes, `old_rows (>90 days)=0`
    - `order_analytics`: `5,256` rows, about `18,570,299` bytes, `old_rows (>90 days)=0`
- Current meaning:
  - the new lanes are deployed and ready
  - production does not yet have >90-day rows in these 2 groups, so there was no live compaction to execute in this pass

## Update 2026-06-23 - Packing video evidence retention is 30 days

- `packing_videos` evidence is not kept indefinitely anymore.
- New Core operation:
  - `apps/worker-api/src/core/operations/packing-video-retention-core.js`
- Daily Worker cron now also:
  - Finds `packing_videos` rows older than `30` days.
  - Deletes the matching R2 object under `packing_videos/...`.
  - Deletes the matching `packing_videos` row from D1 after the storage delete step.
- Current defaults:
  - retention window: `30` days
  - batch size: `50`
  - max batches per run: `20`
- Scope note:
  - This retention only applies to CCTV/video đóng gói evidence in `packing_videos`.
  - It does not change product video libraries, video upload queue storage, or other R2 feature buckets.
- Main Worker deploy version:
  - `7a88154a-d35f-47e2-b598-d27811eb39d0`

## Update 2026-06-23 - API order item repair stays in Order Core write-path

- Root rule enforced: missing OMS items were repaired by writing back to Order Core, not by patching `/api/orders` to fetch or fake item rows at read time.
- Write path now used in production:
  - `POST /api/orders/backfill-missing-items`
  - Shopee: `/api/v2/order/get_order_detail` -> normalize -> `importOrdersV2()` -> `orders_v2/order_items`
  - Lazada: `/order/items/get` + existing order snapshot -> normalize -> `importOrdersV2()` -> `orders_v2/order_items`
- Route file: `apps/worker-api/src/routes/api-sync/shopee/orders/backfill-missing-items.js`
  - Supports `platform=shopee|lazada`
  - Supports focused `order_id` repair for low-risk production backfill
  - Keeps `preserve_finance=true`, `skip_inventory=true`, `suppress_push=true`, `suppress_post_import_jobs=true`
- Production result on 2026-06-23:
  - Shopee API shops `chihuy1984`, `chihuy2309`, `phambich2312` and Lazada API shop `kinhdoanhonlinegiasoc@gmail.com` all returned final `missing_before=0` / `missing_after=0`.
  - OMS read-model samples now return `item_data_status=ok` with real `items[]` rows again, including Lazada order `526583218744227`.
- D1 capacity note:
  - Production backfill was initially blocked by D1 max-size.
  - Safe non-Core cleanup deleted only historical `marketplace_webhook_events` rows older than `21` days after backup at `E:\shophuyvan-runtime\backups\d1\20260623-081445-webhook-retention-21d`.
  - No `orders_v2`, `order_items`, `order_fee_details`, finance rows, or chat rows were deleted in this repair.

## Update 2026-06-15 - Duoke browser-helper context enters Order/Product Core

- Duoke browser-helper is not a second data source for Chat UI. It is a fallback input path for TikTok no-API shop `0909128999`.
- Write path:
  - Duoke selected conversation/order panel -> `POST /api/import-orders-v2` -> `orders_v2` / `order_items` / Order Core read-model.
  - Duoke visible product cards -> `POST /api/sync-variations` -> `product_variations` / Product Core search.
  - Chat stores attachment evidence only after the Core writes.
- Read path:
  - Chat `Đơn` -> `/api/core/orders/by-conversation/*`.
  - Chat `Sản phẩm` -> `/api/core/products/search` and Product Master/Product variation matches.
- Guard fields:
  - `preserve_finance=true` prevents detail/browser-helper imports from overwriting existing Finance Core values.
  - `suppress_post_import_jobs=true` prevents context-only imports from queuing finance/detail/label jobs.
  - Product variation sync normalizes missing image fields to empty strings before D1 bind.
- Production proof: order `584488509231957303` and SKU `remoteK242K102` read back from Core after Duoke import; Main Worker version `fb650764-17a0-4be4-a3fb-0a2863b624da`.

## Update 2026-06-13 - Product Core AI jobs with ImageFlow Pool Scheduler

- Product/Warehouse Core now owns the Product Knowledge AI job queue in `product_ai_jobs`.
- Job write path:
  - Admin/service creates a draft job through `POST /api/product-core/ai-jobs`.
  - Product Core builds the source context from approved Product Core data only.
  - ImageFlow local polls `POST /api/product-core/ai-jobs/claim`, runs Claude/ChatGPT through the existing Pool Scheduler account lease, heartbeats, then completes the job.
  - Completion writes `product_knowledge` with `approval_status=draft` and `approved_verbatim=false`.
- Runner endpoints `claim`, `heartbeat`, and `complete` require service-token auth and never expose `lease_token` through normal GET/list responses.
- Duplicate prevention:
  - Job create is idempotent by `idempotency_key`.
  - Job completion uses `running -> completing -> done` so repeated callbacks cannot create duplicate Product Knowledge drafts.
- Boundary:
  - Cloudflare Worker does not call localhost.
  - ImageFlow local does not write Main D1 directly.
  - No Chat/CSKH auto-send path changed in this phase.

Nguồn chuẩn cho ownership dữ liệu, write path, read-model và kế hoạch Shop/Order/Product/Finance Core.

> Tài liệu này được hợp nhất ngày 2026-06-12. Nội dung nguồn được giữ nguyên theo từng mục để không mất lịch sử.

## Danh sách nguồn cũ

- `docs/warehouse-core-map.md`
- `docs/core-data-map.md`
- `docs/shop-order-product-core-plan.md`

---

## Update 2026-06-12 - DNA bundle with installation and wiring sources

- Product Knowledge UI now has an `Ảnh hướng dẫn` editor for source images and diagrams tied to the selected Knowledge row.
- Source writes use Product Core APIs:
  - `GET /api/product-core/knowledge/:id/sources`
  - `POST /api/product-core/knowledge/:id/sources`
- Supported source types are `original_wiring_image`, `original_installation_image`, `ai_reference_diagram`, and `source_document`.
- The original wiring/installation image stays as evidence. AI-redrawn diagrams are separate derived references and should remain under review until approved.
- This phase stores URL/file-key metadata, extracted/OCR text, and notes. Binary upload to R2 remains open.
- Production deployed versions: Main Worker `957d0bb4-f3c3-4c78-8bbe-18726f06ebf4`; Static Worker `e8a0528a-6818-490c-8263-70b55c72e6da`.

- Product Core supports a bundle-style `POST /api/product-core/visual-dna/sync` payload with optional `knowledge_items`, `installation_items`, or `wiring_diagram_items`.
- This is only a write convenience. Storage remains normalized:
  - `product_visual_dna` stores the approved visual identity.
  - `product_knowledge` stores approved `installation` and `wiring_diagram` content.
  - `product_knowledge_sources` stores original images, OCR/extracted text, files, links, and derived diagrams.
- Original guide images should be stored as evidence, for example `source_type=original_wiring_image`.
- AI-redrawn diagrams are allowed as cleaner reference assets, for example `source_type=ai_reference_diagram`, but they must not replace the original evidence image and should remain `pending_review` until an operator approves them.
- Bundled approved Knowledge still uses the state machine `draft -> pending_review -> approved`; Product Core does not bypass review state.
- Production smoke on `huyvan-worker-api` version `549002b6-315d-4907-a145-e6311b108a28` inserted and then cleaned a bundle with Visual DNA, `wiring_diagram`, `installation`, original image source, and AI reference diagram source.

## Update 2026-06-12 - SHV-7 K242 Product Core production verification

- Product/Warehouse Core now has production-approved K242 data for Chat grounding:
  - `product_visual_dna.id=4`, SKU `MẠCH QUẠT K242`, model `1 Bộ Mạch + Remote`, `dna_version=dna-v242`.
  - `product_knowledge.id=2`, type `wiring_diagram`, `approval_status=approved`, `approved_verbatim=true`, linked to Visual DNA `#4`.
- Knowledge was created through the required state machine: `draft -> pending_review -> approved`.
- Chat production reads this data through protected Product Core APIs and stores only answer evidence snapshots in Chat D1.
- The final SHV-7 unmatched/no-model case is retained for ImageFlow/operator review:
  - `unmatched_product_candidates.candidate_id=unmatched_037148d8-4c1b-4518-b983-1693ef68f114`
  - `match_status=new`
  - confidence `0.57`
  - image URL `https://example.invalid/shv7-blurry-k242.jpg`
- Intermediate failed probe rows were deleted by exact IDs; the final pass rows remain for audit.
- No marketplace endpoint or Seller Center fallback participates in this flow.

## Update 2026-06-12 - Chat Product Context read/write boundary

- Product/Warehouse Core remains the canonical source for Chat product answers.
- Chat reads product candidates from `/api/core/products/by-sku/:sku` and `/api/core/products/search`.
- Chat reads approved Visual DNA and approved Product Knowledge from protected `/api/product-core/products/:sku/visual-dna` and `/api/product-core/products/:sku/knowledge`.
- Main Worker now exposes protected `POST/GET /api/product-core/unmatched-candidates` so Chat can persist below-threshold SKU/model cases and ImageFlow can read the operator review queue without writing Main D1 directly.
- `unmatched_product_candidates` writes are deduplicated by candidate hash while `match_status='new'`.
- Chat stores only immutable evidence snapshots in Chat D1 `ai_answer_evidence`; Product facts remain owned by Product/Warehouse Core.
- No marketplace endpoint or Seller Center fallback participates in this flow.

## Update 2026-06-12 - Product Core Visual DNA sync hotfix

- Product Core now treats ImageFlow `dna_version` as text in the `dna-vN` format. Old numeric D1 values are still read as aliases to avoid duplicate sync rows after the hotfix.
- Product Core Visual DNA sync accepts IF-0 approved payloads using `approved_by` and `approved_at`; an additional `approval_status` field is no longer required from ImageFlow.
- IF-0 top-level fields are stored in Product Core: `shape_anchor`, `color_anchor`, `material_anchor`, `size_anchor`, `visible_text`, `must_preserve_parts`, `do_not_list`, and `reference_images`.
- `/api/product-core/*` is no longer public. Requests need an admin session token or a service token configured as `PRODUCT_CORE_VISUAL_DNA_SYNC_TOKEN`, `IMAGEFLOW_PRODUCT_CORE_SYNC_TOKEN`, or `PRODUCT_CORE_API_TOKEN`.
- Deployed Main Worker version `f9a4a3ed-aed1-403e-80ae-824463e7b04a`. Production no-auth read/write checks now return `401`; bad service token returns `403`; the shared ImageFlow service token is configured. ImageFlow client smoke sync was inserted and then cleaned from D1.

## Update 2026-06-12 - SHV-0 Product Core AI schema

- Product/Warehouse Core now has canonical schema for approved visual/product knowledge:
  - `product_visual_dna`: approved ImageFlow visual DNA by `product_key` and version.
  - `product_knowledge`: approved uses, compatibility, instructions, diagrams, warnings and FAQ by `product_key`, locale and version.
  - `product_knowledge_sources`: source documents, images, diagrams, files, links and notes with unique source hash/URI guards.
  - `product_knowledge_events`: append-only audit events for Product Knowledge entities.
  - `unmatched_product_candidates`: Chat/product-matching cases that could not map to SKU/model.
- `marketplace_product_knowledge` remains the marketplace listing/API snapshot. It should be referenced as a source, not treated as the same table as approved Product Knowledge.
- Chat answer snapshots are Chat-owned in `shophuyvan-chat-db.ai_answer_evidence`; Chat still reads Product Core through `/api/core/products/*` and stores only immutable evidence snapshots.
- Production D1 migrations:
  - Main D1: `apps/worker-api/migrations/20260612_product_core_ai_schema.sql`, mirrored in `docs/migrations/011_product_core_ai_schema.sql`.
  - Chat D1: `apps/chat-worker-api/migrations/20260612_ai_answer_evidence.sql`, mirrored in `docs/migrations/012_chat_ai_answer_evidence.sql`.

## Update 2026-06-12 - SHV-1/2 Product Core workflow APIs

- Product Core now exposes internal workflow APIs for ImageFlow and operator Knowledge review:
  - Visual DNA: `POST /api/product-core/visual-dna/sync`, `GET /api/product-core/products/:sku/visual-dna`, `GET /api/product-core/visual-dna/:id/events`.
  - Knowledge: `POST /api/product-core/knowledge`, `PATCH /api/product-core/knowledge/:id`, `POST /api/product-core/knowledge/:id/submit-review`, `POST /api/product-core/knowledge/:id/approve`, `POST /api/product-core/knowledge/:id/reject`, `GET /api/product-core/products/:sku/knowledge`.
- ImageFlow DNA sync is idempotent by `sku + model_key + dna_version` and only accepts approved DNA. Same version with another model returns `sku_model_conflict`; same key with changed content returns `dna_version_content_conflict`.
- Important visual changes set `product_visual_dna.knowledge_review_required=true` so operators know Product Knowledge needs review after visual DNA changes.
- Product Knowledge is keyed by `sku + model`, not by `dna_version`. Supported types are `usage`, `compatibility`, `installation`, `wiring_diagram`, `safety_warning`, `faq`, `troubleshooting`, and `bundle_contents`.
- Knowledge workflow is `draft -> pending_review -> approved`, with `pending_review -> rejected` and superseding of older approved rows. `approved_verbatim` is allowed only for `installation` and `wiring_diagram`.
- Operator UI lives at `apps/fe/pages/product-knowledge.html` and reads/writes only these Product Core APIs.

---

## 1. Nguồn đã gộp: `warehouse-core-map.md`

### Warehouse Core Map

#### Product Core search tên dài cho Chat AI 2026-05-28

- Luồng chuẩn giữ nguyên: Chat Worker AI -> Worker chính `/api/core/products/search` -> Product Master/Warehouse snapshot -> Gemini context. Chat Worker không vá prompt/UI để che lỗi Product Core.
- `searchCoreProducts()` đã tách sang `apps/worker-api/src/core/products/core-product-read-core.js`; Shop summary dùng `apps/worker-api/src/core/shared-data/shop-core-data.js`; `core-data-core.js` chỉ còn Order/shared read và dưới 30KB.
- Search tên dài không còn dùng một pattern LIKE lớn; Core tách token an toàn và nếu có mã/SKU như `K75` thì ưu tiên token đó. Production query Lazada dài trả `matched_product_core`, SKU K75 và không còn `worker_unhandled_error`.
- Chat AI dry-run hội thoại Lazada đã hết `core_context_warnings`; auto-send vẫn giữ guard theo intent/policy, không gửi khi câu hỏi chưa rõ.

#### Chat AI phase 2/3/4 2026-05-28

- Luồng chuẩn sau phase 2/3/4: Chat Core conversation/message -> AI Context Builder -> Worker Core read endpoints -> Gemini prompt sạch -> auto-simple policy -> gửi tự động hoặc chuyển duyệt.
- `CHAT_AI_MODE=auto_simple` không có nghĩa là gửi mọi câu: chỉ câu hỏi đơn hàng/sản phẩm đơn giản, có dữ liệu Core đủ, không warning/risk, policy approved và capability live-send mới được gửi.
- Evidence dùng cho audit nằm ở `ai_suggestions.prompt_context`, gồm count đơn/sản phẩm, mã đơn, truy vấn sản phẩm, cảnh báo thiếu dữ liệu và risk flags. UI chỉ render tóm tắt nghiệp vụ, không render raw/debug.
- Learning flow đi qua Chat Core: nhân viên duyệt/gửi câu AI -> `ai_knowledge_base`; hủy học -> `ai_suggestions.final_state=rejected`.
- Production: Chat Worker `62809e20-a2d0-4f1f-a407-2c4212eb6ca9`, static `a5848a8b-1b3e-45da-b8dc-c6af772695ac`; UI desktop/tablet/mobile pass.

#### Chat AI Context Builder 2026-05-28

- Luồng chuẩn: Chat Core conversation/message -> AI Context Builder -> Worker Core read endpoints -> Gemini prompt sạch -> policy guard -> draft/suggest-only.
- Chat Worker không đọc raw Order/Product DB và không tự map trạng thái/giá/tồn; chỉ gọi `GET /api/core/orders/:orderId`, `GET /api/core/orders/by-conversation/:conversationId`, `GET /api/core/products/by-sku/:sku`, `GET /api/core/products/search`.
- Context đưa vào prompt chỉ gồm dữ liệu vận hành an toàn: mã đơn, trạng thái, vận chuyển, thanh toán, item/SKU, tên sản phẩm, giá, tồn và cảnh báo thiếu dữ liệu. Không đưa cost/raw payload/technical response.
- `CHAT_AI_MODE=suggest_only` đang khóa phase này: kể cả shop có `send_capability=bridge`, auto-reply cron chỉ tạo draft/needs_review, không tự gửi.
- Production readback Chat Worker `6021d457-6ab8-431a-9497-a057192f6fcc`: hội thoại Lazada thật có `order_count=1`, `product_count=3`, `auto_send=false`.
- Đã xử lý tiếp: Product Core search tên dài đã hết `worker_unhandled_error` sau Worker chính `204213c9-6b18-4b49-8c73-50712e17ec4c`; SKU lookup vẫn pass và Chat AI không còn warning context cho case Lazada K75.

#### Chat read-state lock 2026-05-27

- Luồng chuẩn: Shopee SellerChat bridge -> Chat Core merge/dedupe -> `chat_conversations.unread_count`/preview -> Chat UI render.
- Tin khách trùng từ polling không được tạo lại badge chưa đọc; tin lịch sử cũ không được ghi đè message cuối mới hơn.
- Production cleanup đã đặt lại `unread_count=0` cho `13` conversation có message cuối là shop; readback sau Sync lặp lại còn `0` answered conversation bị báo chưa đọc.

#### Chat no-API scheduler + context 2026-05-27

- Chat no-API đi đúng luồng: Seller Center/browser helper/import -> Chat Core + Order/Product/Tracking Core -> Chat/CSKH chỉ render read-model.
- TikTok `0909128999` và Shopee no-API `khogiadungcona` chạy `sync_chat` theo scheduler local helper, headful/visible, đúng profile automation; shop API không dùng browser helper.
- Chat Core bổ sung repair `customer_name` từ message customer đã lưu và server search theo message text, `order_id`, attachment order-card để không kẹt ở 200 hội thoại local.
- Chat/CSKH tab `Đơn` đọc `/api/core/orders/by-conversation/*` và `/api/logistics-watch/detail`; tab `Sản phẩm` đọc dữ liệu item/Product Core từ order context. UI không tự suy luận order/product/tracking.
- Production verify order `584128214410102531`: customer `nguyn.xun.ha.63574`, sản phẩm `Kẹp Cố Định...`, SKU `10 KẸP SIZE 16MM TRẮNG K114`, ĐVVC `BEST Express`, mã vận đơn `TTVN1088367610`; desktop/tablet/mobile không tràn ngang.

#### Chat sender và OMS order context 2026-05-27

- TikTok no-API đi `browser helper -> Chat Core`; phân loại người gửi được sửa ở Core trước khi UI hiển thị, không vá tên/loại câu ở từng màn hình.
- Order Shopee API `260527G4WW0496` đi `Order Core -> Chat context -> Product/Tracking Core`; production Chat panel hiện đúng item, SKU, vận chuyển và timeline từ Core.
- Nút `Nhắn khách` giữ đúng `customer_id`/`order_id` khi conversation chưa tồn tại; bản nháp xác nhận là UI state đọc từ Core template và chưa tự gửi.
- Product TikTok no-API không có card endpoint: UI chỉ chèn thông tin sản phẩm đã xác minh từ Product Core vào bản nháp gửi tay, không tạo nguồn dữ liệu hoặc trạng thái gửi giả.

#### TikTok Finance Lock 2026-05-27

- TikTok Seller Center là nguồn chuẩn cho `product_revenue_after_shop_discount`, `estimated_income`, `actual_income`, `marketplace_fee_total`, `tax_total`, `sfr_service_fee/tiktok_sfr_fee` và `settlement_status`.
- `ADS ngoài ví` và `PiShip` lấy từ Cost Setting khi Seller Center không trả dòng ngoài ví, nhưng chỉ nằm ở nhóm `Phí vận hành / Cost setting` và tab `Lợi nhuận`.
- Không cộng `ADS ngoài ví` hoặc `PiShip` Cost Setting vào `platform_deduction_total`, `total_deductions`, `marketplace_fee_total`, `tax_total` hoặc `Tổng khấu trừ` của TikTok.
- Regression khóa ở `scripts/test-finance-taxonomy.mjs`, `scripts/test-tiktok-seller-center-finance.mjs`, `scripts/check-oms-core-regression-lock.mjs`.
- Production lock đã kiểm trên Worker `huyvan-worker-api` version `25ae3ebb-f598-4637-8b22-d692aa6b5b39`: đơn `584211305752462759` có `ads_fee_total=5500`, `piship_fee=2008`, `internal=7508`, `total_deductions=0`, `profit_real=11467`; OMS desktop/tablet/mobile hiển thị đúng và không tràn ngang.

#### OMS order detail evidence 2026-05-27

- Sàn/API -> Worker API sync -> `orders_v2` và `order_tracking_core` -> OMS chỉ đọc read-model.
- `orders_v2.payment_method/payment_method_source` lưu phương thức thanh toán per-order từ Shopee `/api/v2/order/get_order_detail` hoặc Lazada `/orders/get`.
- `orders_v2.customer_note/customer_note_source` lưu ghi chú khách từ Shopee `message_to_seller` hoặc Lazada `buyer_note/remarks`.
- `order_tracking_core` lưu timeline vận chuyển từ Shopee `/api/v2/logistics/get_tracking_info` và Lazada `/logistic/order/trace`.
- Shop API không chuyển sang Seller Center/browser fallback khi chưa ghi rõ thiếu quyền/token; shop không API vẫn theo luồng manual/import/helper riêng.

#### Tách ADS và Promotion Core 2026-05-24

- ADS quảng cáo không quản lý chương trình khuyến mãi. ADS chỉ đọc Promotion Core để tham chiếu hiệu quả: SKU đang khuyến mãi có ADS, lãi thấp, tồn thấp hoặc tồn cao nên đẩy ADS.
- Khuyến mãi sàn tách sang `apps/fe/pages/promotions.html`; UI đọc `/api/discounts/core` và `/api/discounts/promotion-module-read-model`.
- Promotion module read-model đọc các bảng chuẩn hiện có: `marketplace_discounts`, `marketplace_discount_items`, `marketplace_vouchers`, `marketplace_promotion_programs`, `marketplace_promotion_items`. Raw payload vẫn ở backend, UI chỉ render program/item/capability người dùng.
- 8 module vận hành bắt buộc trên UI: Shopee Discount, Shopee Voucher, Shopee Bundle, Shopee Add-On, Shopee Flash Sale, Lazada Voucher, Lazada Freeship, Lazada Flexicombo.
- Production đã deploy Worker `huyvan-worker-api` version `a637c316-4d53-4198-b20d-ae4f97fc9bf1` và static `shophuyvan-analytics` version `8d8cd111-f332-41f8-ba3e-2753f16963e5`; Chrome profile `E:\codex-chrome-profiles\shophuyvan-test` đã kiểm ADS/Khuyến mãi sàn desktop/tablet/mobile không tràn ngang.
- Live-write mới không được mở rộng nếu chưa có preview, admin confirm, quyền app, API response, readback từ sàn và action log. Module chưa đủ điều kiện phải hiển thị `Chỉ xem dữ liệu` hoặc `Cần kiểm quyền trước khi ghi`.

#### ADS Core 2026-05-24

- ADS dữ liệu chuẩn đi theo luồng: Shopee/Lazada Ads API -> ADS Core -> UI ADS/OMS/Product/Dashboard chỉ đọc read model.
- ADS dùng `sku_current_cost_read_model.current_cost` từ Warehouse Core; `0` là dữ liệu thật, `null` là thiếu giá vốn.
- UI ADS không tự tính lãi sau ADS; lãi sau ADS đọc từ Finance Core/read model backend.
- Live-write ADS phải ghi `ads_action_logs`, cập nhật `ads_write_capabilities` và chỉ báo thành công khi readback từ sàn khớp.

Ngày cập nhật: 2026-05-20

#### Cập nhật Purchase/Warehouse Core giá vốn theo lô 2026-05-24

- Bổ sung kho chung không tách shop cho trang nhập hàng: Product list dedupe theo `internal_sku/warehouse_sku`; UI không có filter/cột shop; `seller_sku/platform` chỉ là tham chiếu.
- Product Logistics Profile theo SKU nằm ở `product_logistics_profiles`, lưu một lần thông số đóng kiện mặc định: D/R/C, kg/kiện, khối/kiện, số SP/kiện mặc định, cách tính ship (`by_weight`, `by_volume`, `greater_of_weight_or_volume`, `fixed_per_package`, `manual`).
- Import shipment/purchase batch theo đợt nhập nằm ở `purchase_batches`; từng dòng SKU nằm ở `purchase_batch_items`; cost layer vẫn nằm ở `inventory_cost_layers` và nối về dòng bằng `purchase_batch_item_id`.
- Route đọc/ghi mới của Purchase Core: `GET/PATCH /api/purchase/logistics-profile`, `GET /api/purchase/import-batches`, `GET /api/purchase/import-batch`, `PATCH /api/purchase/batch-item-edit`, `GET /api/purchase/revisions`.
- Sửa dữ liệu nhập sai phải đi `PATCH /api/purchase/batch-item-edit`, bắt buộc `edit_reason`, lưu `purchase_batch_revisions`, tính lại `purchase_batches` totals, `inventory_cost_layers` và `sku_current_cost_read_model`.
- Trang “Quản lý nhập hàng chính ngạch” là nguồn nhập Purchase Core cho giá vốn theo từng lô; OMS/Product Master/Promotion chỉ đọc `current_cost` từ Warehouse Core, không tự tính lại ở UI.
- Bảng chuẩn mới: `purchase_batches` giữ thông tin lô, `purchase_batch_items` giữ từng SKU trong lô, `inventory_cost_layers` giữ tồn còn lại theo lô, `sku_current_cost_read_model` giữ giá vốn hiện tại của SKU.
- `landed_cost_per_unit` là giá vốn lô và không bị ghi đè bởi lô sau. `current_cost` là giá vốn hiện tại, tính bằng `weighted_average_remaining_stock` theo các cost layer còn tồn. `reference_cost` chỉ dùng đối chiếu/cảnh báo.
- Import Excel/Manual đều đi `preview -> confirm`; preview chỉ đọc Product Core và tính thử công thức, confirm mới ghi Purchase Core + Inventory Cost Layer + tính lại `sku_current_cost_read_model`.
- Production Worker version `4dc21f7f-e738-4fd4-b003-0ae1f39c120a`; static UI version `fd5f6bd6-6cbd-4e10-aa21-3578641ceb45`. Readback/preview/export/responsive pass; confirm ghi thật đang chờ dữ liệu lô nhập an toàn để tránh tạo giá vốn giả.

#### Cập nhật Final Core module sync 2026-05-21

- `apps/worker-api/src/core/orders/read-core.js` tách health theo module cho OMS: `operation_sync_status`, `detail_sync_status`, `tracking_sync_status`, `finance_sync_status`, `label_sync_status`, `chat_sync_status` và các field finance health/source/error đi kèm. Một đơn đủ vận hành nhưng thiếu settlement không được rơi vào nhãn `Đủ dữ liệu`.
- Finance TikTok đã quét từ transaction drawer phải giữ source thật `tiktok_seller_center_finance_transaction`; fee popup/taxonomy coi fee bucket đã parse là khấu trừ TikTok đã quét, không trộn lại badge/fee cost setting. `cost_setting_fallback` vẫn là estimate, `finance_needs_resync=true`.
- Core chat target Lazada vẫn đọc session IM đã đồng bộ qua `GET /api/core/orders/:orderId/chat-target`; resolver phải chịu được trường hợp chưa có conversation row và trả reason/missing fields thay vì nổ route.

#### Cập nhật profile map automation 2026-05-21

- Chrome automation tiếp tục ghi dữ liệu vào Order/Status/Finance/Label Core qua runner action riêng, không tạo nguồn dữ liệu thứ hai.
- Profile map chuẩn: `E:\shophuyvan-python-automation\oms_python\core\automation_profiles.py`; mỗi job phải lấy profile từ map này và log `platform`, `shop`, `action_type`, `chrome_profile_path`, lock nếu có.
- TikTok `0909128999` và Shopee no-API `khogiadungcona` là hai profile `automation_allowed=true`; Shopee/Lazada API shops là `automation_allowed=false`, `source=api`.
- Lazada API có profile manual mới `HuyVan_Bot_Data_lazada_kinhdoanhonlinegiasoc` để user đăng nhập/kiểm thủ công, không dùng thay Open Platform production.
- Profile Shopee API đã audit: Shop1 -> `phambich2312`, Shop2 -> `chihuy2309`, Shop3 -> probable `chihuy1984` nhưng cần login. Chưa rename khi Chrome còn đang giữ profile.

#### Hotfix vận hành auto kéo đơn/trạng thái 2026-05-20

- Shop API tự đồng bộ nền bằng Worker/Cron/Webhook: Shopee `chihuy1984`, `chihuy2309`, `phambich2312` và Lazada `kinhdoanhonlinegiasoc@gmail.com` không cần user bấm `Kéo đơn`, không phụ thuộc Radar Python và không chạy Chrome.
- RADAR/local helper chỉ dành cho shop no-API/local fallback: Shopee `khogiadungcona`; TikTok `0909128999` được chạy auto theo scheduler nếu user bật và runner không paused, bằng batch nhỏ và profile automation riêng. Không dùng profile user cho automation.
- Modal `Tự động kéo đơn` hiển thị diagnostic thật: Radar process/PID/heartbeat, scheduler running, `auto_order_enabled`, `auto_status_enabled`, active window, `last_order_run_at`, `next_order_run_at`, `last_order_result`, `last_status_run_at`, `next_status_run_at`, `last_status_result`, `last_error`, `skipped_reason` và danh sách shop sẽ chạy.
- `Đánh thức ngay` ghi wake request vào runtime local `E:\shophuyvan-runtime\auto-order-scheduler\wake.json`, đánh thức Radar process nếu cần, buộc scheduler check cấu hình ngay và trả `woke`, `scheduler_running`, `immediate_check_result`, last/next/error thay vì chỉ ping `/health`.
- Cấu hình auto được lưu ở backend `/api/bot/settings` và snapshot local helper `E:\shophuyvan-runtime\auto-order-scheduler\config.json`; trạng thái scheduler ghi ở `status.json`. Khung giờ 06:00-20:00 hoặc giá trị user lưu được áp dụng theo giờ local máy chạy Radar.
- Worker cron API chạy batch nhỏ từ `apps/worker-api/src/index.js` theo `*/5 * * * *`, ghi diagnostic vào `shops.last_order_sync_*` và `shops.last_order_status_sync_*`; UI tính/hiển thị `next_sync_at` từ cron 5 phút. Cron lượt này không sync Payment live, không gửi push live và không tự queue Chrome fallback cho shop no-API.
- Lazada cron order/status dùng batch nhỏ hơn, tắt trace sâu trong lượt nền để không vượt giới hạn subrequest Cloudflare; nếu API trả lỗi thật thì diagnostic giữ nguyên `last_api_sync_error` để OMS thấy nguyên nhân thay vì chỉ báo Radar running.

#### Hotfix production OMS theo hình 1-9 2026-05-20

- Lazada API shop `kinhdoanhonlinegiasoc@gmail.com`: chỉ `fee_source=lazada.finance.transaction.details.get` mới được coi là `actual_income`/settlement confirmed và được ghi `Lãi thực`. Nếu chỉ có Order API hoặc estimate từ cost setting thì read model/OMS phải ghi `Thiếu dữ liệu Finance API` hoặc `Lãi tạm tính`.
- Tracking Core là fallback đọc chung cho row và drawer: nếu `order_tracking_core.tracking_number` hoặc `tracking_events` đã có thì OMS không được hiện `Thiếu tracking`/`Chưa có tracking`. Timeline OMS tự dựng phải ghi `Timeline vận hành nội bộ`; timeline API phải ghi source Shopee/Lazada.
- Shop API có lỗi cũ `seller_center_detail_url_not_found`, `Seller Center URL detail` hoặc `api_shop_routed_to_seller_center` chỉ được xem là stale diagnostic, không làm `order_sync_completeness` thành `error` hoặc `Cần đồng bộ Seller Center`.
- Panel `Đồng bộ & tải lại` lấy shop từ `/api/core/shops` theo từng sàn, dùng dropdown và gửi `platform`, `shop_id`, `shop_key`; không gửi display text và không còn input gõ tay.

#### Cụm vận hành OMS Đồng bộ & tải lại 2026-05-20

- Màn OMS mới nằm ở `apps/fe/js/modules/oms-resync-panel.js`, mở bằng nút `Đồng bộ & tải lại` trên `apps/fe/pages/oms-dashboard.html`. Panel có 3 tab: `Tải lại tem lỗi`, `Đồng bộ lại đơn`, `Trạng thái runner`.
- Tải lại tem lỗi dùng route `POST /api/label/retry-failed` (alias an toàn của `backfillEligibleLabels()`): bắt buộc chọn ngày/shop/sàn/trạng thái, hỗ trợ `dry_run`, `force`, batch `10/20/50`, nhưng vẫn giữ `max_subrequests_per_run=32` để không vượt budget Cloudflare.
- Candidate tem retry chỉ lấy đơn có `label_status=error`, `pending_retry`, `pending_document_generation`, `eligible/missing`, `label_eligible=true`, chưa có file tem hợp lệ, không cancel/return và shop/sàn có capability tải tem. `downloaded` chỉ retry khi bật `force`; `manual_required`, `not_supported`, `not_ready` bị bỏ qua rõ reason.
- Đồng bộ lại đơn không API dùng route `POST /api/orders/manual-sync/backfill`. TikTok mặc định shop `0909128999`, Shopee no-API mặc định `khogiadungcona`; payload có `from/to`, `platform`, `shop_id`, `sync_scope`, `missing_only`, `retry_failed`, `pending_settlement_only`, `missing_detail_url_only`, `dry_run`, `limit`.
- Route manual-sync bắt buộc có khoảng ngày hoặc mã đơn cụ thể để tránh quét toàn bộ. Shopee API shops `chihuy1984`, `chihuy2309`, `phambich2312`, `kinhdoanhonlinegiasoc@gmail.com` bị chặn Seller Center fallback bằng resolver và trả message `Shop API dùng Open Platform`.
- TikTok runner không còn bị khóa cứng manual-only bởi `codex_hotfix_final_pause`. Khi user bật auto và runner không paused, Radar được queue batch nhỏ an toàn qua local helper, dùng profile automation `E:\shophuyvan-python-automation\profiles\browser\shophuyvan-runner-tiktok`; nếu thiếu login/session phải trả `runner_requires_login` hoặc lỗi thật.
- Panel runner chỉ đọc/control local helper `GET /tiktok-runner/status`, `POST /pause|resume|stop`. `resume` trong tab trạng thái dùng `allow_run=false`; chỉ nút chạy thật mới gửi `allow_run=true`. Nếu profile chưa login thì hiện `Cần đăng nhập TikTok Seller Center cho profile automation`.
- Không gọi live message, Payment live, `ship_order`, `arrange`, `confirm`, `cancel`, RTS hoặc thao tác đổi trạng thái sàn. Lỗi dài giữ trong tooltip/diagnostic; dòng chính chỉ hiện message ngắn như `Sàn chưa trả file tem`, `Batch tải tem quá lớn`, `Chưa tìm được link chi tiết Seller Center`.

#### Hotfix OMS source/label API 2026-05-20

- Nguồn quyết định theo Core mới nằm ở `apps/worker-api/src/core/orders/order-data-source-resolver.js`: Shopee API shops `chihuy1984`, `chihuy2309`, `phambich2312`, `kinhdoanhonlinegiasoc@gmail.com` luôn ưu tiên Open Platform API; Lazada API shop `kinhdoanhonlinegiasoc@gmail.com` luôn ưu tiên Lazada API; Shopee no-API `khogiadungcona` mới được dùng Seller Center fallback; TikTok `0909128999` là manual/local helper fallback.
- Với shop API, `seller_center_allowed=false` mặc định. Nếu API thiếu field/endpoint thì phải có `docs_checked=true` và `api_missing_reason` trước khi fallback; không được queue `seller_center_detail_url_not_found` hoặc ghi `Nguồn: Seller Center` cho `chihuy2309/chihuy1984/phambich2312`.
- Shopee shipping document flow đã đối chiếu Open Platform: `get_shipping_document_parameter` -> `create_shipping_document` -> `get_shipping_document_result` đến khi `READY` -> `download_shipping_document`. `create_shipping_document` được phân loại là `document_generation` để tạo chứng từ in/waybill, không phải fulfillment action.
- Fulfillment action vẫn bị cấm trong hotfix này: không gọi `ship_order`, arrange shipment, confirm, cancel, RTS hoặc bất kỳ endpoint đổi trạng thái đơn. Guard label chỉ bật `allowDocumentGenerate=true` trong flow tải tem Shopee API và luôn giữ `allowFulfillmentAction=false`.
- Lazada PrintAWB/package document dùng `/order/package/document/get` theo batch nhỏ, mặc định `8` đơn/lượt, tối đa `20`, `max_subrequests_per_run=32`. Khi gần giới hạn Cloudflare, runner ghi `pending_retry/lazada_batch_requeued`, đặt `next_retry_at` và lượt sau chạy tiếp.
- OMS row chỉ hiển thị lỗi ngắn: Shopee PDF chưa sẵn -> `Chưa có file tem, sẽ thử lại`; Lazada subrequest -> `Batch quá lớn, sẽ tự chia nhỏ`; lỗi kỹ thuật dài giữ trong title/diagnostic, không phơi trực tiếp ở dòng đơn.

#### Hotfix TikTok runner và automation browser safety 2026-05-20

- TikTok local runner không được dùng profile user `E:\codex-chrome-profiles\shophuyvan-test`; profile automation chuẩn là `E:\shophuyvan-python-automation\profiles\browser\shophuyvan-runner-tiktok`, remote debug port riêng `9331`.
- Shopee no-API Seller Center detail runner dùng profile automation riêng `E:\shophuyvan-python-automation\profiles\browser\HuyVan_Bot_Data_khogiadungcona`, remote debug port `9332`; profile user chỉ dùng kiểm UI/admin thủ công.
- Control TikTok runner nằm trong local helper `http://127.0.0.1:8765/tiktok-runner/status|pause|resume|stop`; trạng thái runtime lưu ngoài repo tại `E:\shophuyvan-runtime\runner-control\tiktok\`.
- File runtime gồm `runner.lock.json`, `heartbeat.json`, `status.json`, `pause.json`, `stop.json`, `retries.json`; stop chỉ đóng PID Chrome đã nằm trong lock và có command line đúng profile automation.
- Status trả đủ alias vận hành `runner_state`, `chrome_profile`, `heartbeat`; `resume` mặc định chỉ kiểm API control và chỉ gỡ pause khi gọi kèm cờ cho phép chạy thật.
- Runner TikTok có cooldown `90s`, retry limit `3` lần/order, backoff từ `10 phút` tới tối đa `3 giờ`, ghi `next_retry_at`, không mở Chrome khi queue rỗng, đang pause, đang backoff hoặc có instance khác đang chạy.
- Admin shop diagnostic chỉ đọc local helper health, không tự bật `report_worker`, để hiển thị `TikTok automation`: đang chạy/tạm dừng/lỗi/không chạy, PID, Chrome profile, heartbeat, current order, queue pending/processing/failed, last error, next retry và pause reason.
- Cấm khôi phục `taskkill chrome.exe`, `Stop-Process` theo tên/profile chung, dùng profile user cho runner nền, hoặc dùng lại profile TikTok bot cũ không kiểm soát. Nếu profile automation chưa login TikTok Seller Center thì trạng thái phải là `runner_requires_login` hoặc `paused_requires_login`.

#### Cleanup khóa vận hành status/detail/label 2026-05-20

- Runtime chuẩn vẫn là Order Warehouse/Core: status sync đi qua `autoSyncOrderStatuses()` và read model; Seller Center detail đi qua route `/api/orders/shopee-seller-detail/*`; auto label đi qua `backfillEligibleLabels()` và `POST /api/label/backfill-eligible`.
- Legacy `POST /api/labels/refresh/*` chỉ còn wrapper `410 legacy_label_refresh_route_disabled`; frontend không còn caller route này. Route chuẩn một đơn vẫn là `POST /api/label/:orderId/refresh`.
- Shopee label Worker đã cắt hẳn nhánh runtime tạo chứng từ: không còn endpoint `create_shipping_document`, không còn poll `get_shipping_document_result`, không còn cờ `allowCreate`. Shopee API chỉ gọi `logistics.download_shipping_document` cho document đã sẵn sàng.
- Local Shopee helper legacy bị khóa ở phần nhạy cảm: không còn gọi `create_shipping_document`, `get_shipping_document_result`, `ship_order`; selector `Chuẩn bị hàng / Sắp xếp / Xác nhận` bị làm rỗng. Job `refresh_label` cũ bị đánh fail với `legacy_refresh_label_disabled` để không chạy logic cũ.
- OMS hiển thị thêm diagnostic từ Core: `last_status_sync_at/status/error`, `detail_url_verified_at`, `detail_url_source`, `next_retry_at`, `label_status`, `last_label_download_at`, `last_label_error`. Admin shop status hiển thị thêm `Detail parser`, `Tem vận chuyển`, số `manual_required`, lỗi runner và retry.
- Guard mới: `scripts/test-legacy-flow-locks.mjs` chặn frontend gọi route cũ, chặn khôi phục endpoint create/ship trong label/status flow, chặn tự dựng URL Seller Center sai và bắt local helper từ chối job `refresh_label` legacy.
- Deploy cleanup: Worker chính `huyvan-worker-api` version `0a39c64b-1dcc-424f-a22d-e6748670493f`; static UI `shophuyvan-analytics` version `fcda023f-42df-4ed1-a0be-072f2e62033e`.

#### Cập nhật realtime status, Seller Center detail và auto label 2026-05-19

- Trạng thái đơn realtime đi theo Order Warehouse/Core: marketplace/import raw status -> `mapMarketplaceOrderStatus()` -> `orders_v2.oms_status/shipping_status/order_type` -> `normalizeOrderReadModel()`. OMS/Dashboard/Export/Chat chỉ đọc `display_status_vi`, `fulfillment_status_core`, `terminal_status`, `label_eligible`, `label_status` từ read model, không tự map raw status.
- Runner tổng `autoSyncOrderStatuses` được triển khai bằng route `POST /api/orders/status/sync`, cron `scheduled()` và hook sau `importOrdersV2()`: Shopee API shops `chihuy1984`, `chihuy2309`, `phambich2312` dùng Shopee Open Platform; Lazada `kinhdoanhonlinegiasoc@gmail.com` dùng Lazada API; Shopee no-API `khogiadungcona` queue Seller Center detail fallback; TikTok `0909128999` queue Seller Center/local helper khi chưa có API order/token.
- Diagnostic status lưu trên `orders_v2`: `last_status_sync_at`, `last_status_sync_status`, `last_status_sync_error`, `status_source`, `status_changed_at`, `status_touched_24h`, `status_changed_count`, `next_retry_at`. OMS hiển thị nguồn `API / Seller Center / manual`, lần sync cuối, lỗi gần nhất và cảnh báo stale.
- Shopee Seller Center detail fallback nằm ở Worker route `/api/orders/shopee-seller-detail/eligible|queue|backfill|diagnostic` và local helper `E:\shophuyvan-python-automation\oms_python\platforms\shopee\orders\dongbochitiet.py` / `capnhattaichinh.py`. Parser chỉ đọc DOM/text bằng profile automation map `E:\shophuyvan-python-automation\profiles\browser\HuyVan_Bot_Data_khogiadungcona`, không bấm `Hủy`, `Xác nhận đơn`, `Sắp xếp vận chuyển`, `Giao hàng` hoặc `Thao tác khác`.
- Khi chỉ có `order_sn`, hệ thống không tự dựng `/portal/sale/order/<order_sn>`. Thứ tự resolve: đọc Warehouse field `seller_center_detail_id`, `seller_center_detail_url`, `seller_order_detail_id`, `source_url`, `raw_detail_url`; nếu chưa có thì mở Seller Center order list, tìm mã đơn, click đúng dòng, lấy URL `/portal/sale/order/<seller_center_internal_id>` và xác nhận mã đơn trên trang khớp trước khi ghi.
- Seller Center detail lưu `seller_center_detail_id`, `seller_center_detail_url`, `seller_order_detail_id`, `detail_url_source`, `detail_url_verified_at`, `source_detail=shopee_seller_center_detail`, trạng thái/tracking/ĐVVC vào `orders_v2`, item vào `order_items`, payment/finance nếu có vào `order_fee_details.raw_data.shopee_seller_center_detail`. Nếu thiếu thanh toán thì ghi `finance_detail_missing`/`needs_payment_section`, không fake `actual_income`.
- Auto tải tem thật chạy qua `backfillEligibleLabels()` và route `POST /api/label/backfill-eligible`/`retry-failed`, được gọi theo batch nhỏ. Shopee/Lazada API dùng Worker/Open Platform document route có guard; Shopee no-API/TikTok queue `retry_label` local runner; legacy `/api/labels/refresh/*` tiếp tục trả `410`.
- Shopee no-API `khogiadungcona` và TikTok/manual chỉ chuyển `label_status=manual_required` khi chưa có đường tải tem read-only đã xác nhận. Không gọi create/ship/arrange, không đổi trạng thái đơn trên sàn, không gửi tin live và không sync Payment live.
- Deploy/verify của lượt này: Worker chính `7a30c29b-acff-4299-90f0-5c474e849859`, static UI `2d08050e-f8c8-409e-a5fc-89f459d41119`. Production đã kiểm Shopee API, Lazada API, Shopee no-API Seller Center detail, TikTok fallback queue, label runner batch nhỏ, duplicate orders/items = `0`, và OMS desktop/tablet/mobile không tràn ngang.
- URL Seller Center mẫu `232855966247234` hiển thị mã đơn thật `260519RW5S0TA2` (không phải `260519RWS50TA2`), tracking `SPXVN067508201855`, ĐVVC `SPX Express`, status `Đã giao cho ĐVVC`; parser chặn mismatch với mã yêu cầu sai rồi backfill thành công khi dùng mã khớp trang.

#### Cập nhật Order Status Core phase 2 và tải tem 2026-05-19

- Core chính giữ lại và mở rộng tại `apps/worker-api/src/core/orders/status-core.js`: `normalizeOrderStatusCore()` là read-model status chuẩn, `mapMarketplaceOrderStatus()` là entrypoint mapper Shopee/TikTok/Lazada/manual. Không tạo hệ mapper thứ hai.
- Read model chính tại `apps/worker-api/src/core/orders/read-core.js` trả đủ field chuẩn: `raw_platform_status`, `order_status_core`, `fulfillment_status_core`, `display_status_vi`, `order_type`, `terminal_status`, `label_eligible`, `label_status`, `label_reason`, `shipping_label_url`, `label_file_path`, `last_label_download_at`, `last_label_error`, `label_download_mode`, `label_download_supported`, `label_download_source`, `label_download_reason`, `label_download_read_only`, `label_download_requires_manual`.
- `/api/orders`, `/api/orders/changes`, `/api/core/orders/*`, Dashboard summary, Export và Chat order-link đọc status qua read model/Core. OMS frontend chỉ còn helper `apps/fe/js/dashboard/order-status-core.js` để format màu/icon từ Core, không tự dịch raw platform status.
- Mapper/helper cũ đã cắt hoặc hạ xuống wrapper: `mapShopeeStatus()` và `mapPlatformStatus()` chỉ gọi `mapMarketplaceOrderStatus()`; OMS `oms-render.js` và `oms-logistics-watch.js` không còn suy luận nghĩa từ raw `oms_status/shipping_status`; Chat order-link không fallback raw status để hiển thị.
- 45 đơn lệch `order_type=return` nhưng `oms_status/shipping_status=COMPLETED` được xử lý ở read model: Core trả `order_status_core=RETURN`, `display_status_vi=Hoàn / trả`, `terminal_status=true`. Lượt này không mutate/backfill dữ liệu thật, touched `0`, nên Finance `actual_income` confirmed không bị đụng.
- Label rule chuẩn: `downloaded` khi đã có `shipping_label_url` hoặc `label_file_path`; `eligible` khi capability read-only đủ và trạng thái đủ điều kiện; `not_ready` khi trạng thái chưa đủ hoặc đã terminal/unknown; `not_supported` khi platform chưa hỗ trợ; `manual_required` khi profile/capability chưa map; `error` khi có `last_label_error`.
- Capability tải tem đi qua `marketplace_shop_capability_core`: Shopee API shop bật `api_document_generation_then_download`; Shopee no-API `khogiadungcona` và TikTok `0909128999` bật `local_chrome_retry_label`; Lazada API shop bật `api_print_awb_read_only`; profile chưa map là `manual_required`; platform khác `not_supported`.
- Route label chuẩn: đọc `GET /api/labels/status`, dry-run/capability check hoặc tải thủ công một đơn bằng `POST /api/label/:orderId/refresh`. Legacy `POST /api/labels/refresh/*` trả `410 legacy_label_refresh_route_disabled`; caller frontend sai đã chuyển sang route chuẩn.
- `POST /api/label/:orderId/refresh` chỉ chạy khi `label_status=eligible`, `label_download_supported=true`, `label_download_read_only=true` và `label_download_requires_manual=false`. Shopee route không gọi `create_shipping_document`, `ship_order`, `mass_ship_order` hoặc arrange shipment; Lazada route chỉ đọc AWB/document. Nếu không đủ capability/trạng thái thì trả 409 và ghi reason.
- Auto tải tem thật/hàng loạt đã bật có kiểm soát qua `backfillEligibleLabels()` và `POST /api/label/backfill-eligible`; `bulk-oms-status`, import/status sync và cron chỉ gọi route chuẩn read-only theo batch nhỏ, không tạo job legacy `refresh_label`, không xác nhận/hủy/sắp xếp vận chuyển và không quét toàn bộ đơn mỗi cron.
- Deploy/verify capability tải tem: Worker chính `e0d7328f-cd5a-4708-b0cf-39a00503aee8`, static UI `5a3232bc-bd8d-456b-839a-22061d173ef4`; dry-run chỉ cho Shopee API order `label_status=eligible`, còn manual/TikTok/return/cancel bị chặn 409 đúng reason. Browser production bằng profile `E:\codex-chrome-profiles\shophuyvan-test` pass desktop/tablet/mobile, không còn nút bulk legacy.
- Deploy/verify production phase 2: Worker chính `badcbe4b-700f-4348-8af3-a6eed8babe8a`, static UI `fd77a0a3-e5b2-4bdb-a9ed-b691bf6563bd`; Chrome profile `E:\codex-chrome-profiles\shophuyvan-test` pass desktop `1366x900`, tablet `820x1180`, mobile `390x844`, các sample Shopee/TikTok/Lazada/manual/return đều đọc Core status đúng và không tràn ngang.
- Không gửi tin live, không sync Payment live, không gọi marketplace write/action nguy hiểm, không xác nhận/hủy/sắp xếp vận chuyển và không quét toàn bộ đơn mỗi cron trong lượt này.

#### Cập nhật TikTok Seller Center detail finance 2026-05-19

- TikTok chưa có API order/token chính thức trong hệ thống, nên doanh thu/lãi đơn TikTok đi qua fallback read-only Seller Center detail/import/manual trước khi vào Warehouse/Core.
- Parser detail dùng URL `https://seller-vn.tiktok.com/order/detail?order_no=<ORDER_NO>&shop_region=VN`; `order_no` trên URL phải khớp mã đơn hiển thị trên trang, mismatch thì không import.
- Mapping nguồn: `Tổng cộng` -> `gross_revenue` / Tổng doanh thu báo cáo / Người mua thanh toán; `Tổng các mặt hàng sau khi giảm giá` hoặc `Tổng (các) mặt hàng sau khi giảm giá` -> `product_revenue_after_shop_discount` / Tiền sản phẩm sau KM shop; `Phí vận chuyển sau khi giảm giá` -> `buyer_shipping_paid`; `Số tiền bạn kiếm được` -> `actual_income_settlement` nếu có.
- Khi Seller Center thu gọn phần thanh toán, parser chỉ bấm `Hiển thị chi tiết` trong khối khách thanh toán để mở dòng tiền; không bấm `Hủy`, `In biên nhận`, `Thao tác khác` hoặc action marketplace.
- Khi chưa có `Số tiền bạn kiếm được`, Core đặt `actual_income=NULL`, `settlement_status=pending_settlement`, `finance_confidence=estimated`, `profit_status=estimated_pending_settlement`; lãi tạm tính dùng `profit_basis=product_revenue_after_shop_discount`, số tạm tính lưu ở `estimated_income` / `source_json`, không dùng `gross_revenue` và không cộng phí vận chuyển người mua trả.
- Dữ liệu detail lưu vào `order_fee_details.raw_data.tiktok_seller_center_detail` với source `tiktok_seller_center_detail`; `order_analytics.source_json.taxonomy` giữ mapping kỹ thuật -> tiếng Việt -> ý nghĩa nghiệp vụ.
- Runner/backfill an toàn: `/api/orders/tiktok-seller-detail/eligible`, `/queue`, `/backfill`, `/diagnostic` chỉ chọn batch nhỏ tối đa 20 đơn; không quét toàn bộ TikTok mỗi cron.
- Runner được queue sau `importOrdersV2()` khi kéo/import đơn TikTok mới và khi import trạng thái để đọc lại đơn pending settlement/chưa có Thực nhận ví. Local `report_worker` nhận `sync_detail`/`sync_finance`; manual CLI nằm ở `E:\shophuyvan-python-automation\oms_python\platforms\tiktok\orders\dongbochitiet.py` và `capnhattaichinh.py`.
- Không chỉ sửa parser: runner/backfill phải chạy để populate Warehouse, sau đó rebuild `order_analytics` với `sync_payment=false`.
- Guard 2026-05-19: nếu một đơn TikTok đã có `actual_income` confirmed từ `Số tiền bạn kiếm được`, lần runner sau không được hạ ngược về `NULL` khi trang tạm chưa hiện income; nếu detail vẫn pending thì chỉ giữ `estimated_income` và label `Lãi tạm tính`.

#### Cập nhật Finance Taxonomy Guard 2026-05-19

- Taxonomy phí/doanh thu/lãi dùng chung cho OMS, Profit, Dashboard và Export: `Giá niêm yết`, `Giảm giá của shop`, `Người mua thanh toán`, `Sàn tài trợ / Voucher sàn`, `Phí sàn`, `Thuế / Khấu trừ`, `Phí ngoài sàn / Vận hành / Ads`, `Giá vốn`, `Thực nhận ví / Settlement`, `Lãi thực`.
- `shop_discount`/voucher shop là điều chỉnh doanh thu, không thuộc `Phí sàn` và không được nằm trong `marketplace_fee_total`.
- Công thức buyer-paid: `buyer_paid - cost - marketplace_fees - taxes - ops_ads_fees_not_in_settlement`; không trừ lại `shop_discount`.
- Công thức settlement: `actual_income - cost - ops_ads_fees_not_in_settlement`; không trừ lại phí/voucher đã nằm trong settlement.
- `finance_fee_core` trả `components` chỉ gồm phí/thuế/khấu trừ; voucher shop/voucher sàn nằm ở `discount_components`.
- OMS fee popup đổi sang click-to-open/pinned theo `order_id`, giữ khi re-render còn order và đóng khi order biến mất.
- Export thêm cột taxonomy rõ: giá niêm yết, giảm giá shop, buyer paid, voucher sàn, phí sàn, thuế/khấu trừ, ADS/vận hành, tổng khấu trừ, settlement và lãi thực.
- Lượt này không gọi marketplace action nguy hiểm, không gửi tin live và không sync Payment live.
- Deploy production: Worker chính `cc96348c-ebcb-441a-852e-03be377435eb`, static UI `1e47c9f4-14ab-48bc-9c16-406d42296b02`.
- Rebuild Finance Core production range `2026-05-18..2026-05-19` đã chạy `sync_payment=false`: `orders=88`, `saved=88`, snapshot `saved=10`.

#### Cập nhật OMS mở Chat mới từ đơn hàng 2026-05-19

- OMS `Nhắn khách` đọc qua Warehouse/Core: order row -> `GET /api/core/orders/:orderId/chat-target` -> `Order Core + Shop Core`.
- Handler frontend mới nằm ở `apps/fe/js/modules/oms-chat-actions.js`, dùng hook `data-open-customer-chat`; không dùng `data-chat-order-open` hoặc `openOrderChatResolver()` legacy.
- Chat mới nhận deep-link tại `chat-cskh.html?source=oms&order_id=...`, resolve conversation qua Chat Worker mới nếu có, rồi tab `Đơn`/`Sản phẩm` đọc tiếp `/api/core/orders/by-conversation/*` và Product Core.
- Nếu không có conversation, Chat mới hiển thị order/product context và reason `Chưa có hội thoại`; nếu platform/shop không hỗ trợ thì OMS hiển thị reason như `Shop chưa bật Chat API`, `Lazada Chat API thiếu token/quyền IM`, hoặc `TikTok cần mở chat thủ công/local helper`.
- Worker chính `/api/chat/*` vẫn là 410 legacy guard; không restore `fe-chat-marketplace`, `chat-marketplace.html` hoặc `worker-chat-marketplace`.

#### Cập nhật hotfix Sản phẩm trong Chat mới 2026-05-19

Phạm vi lượt này là khôi phục Product tab/card cho `chat-cskh.html` bằng Chat mới và Product Core, không hồi sinh Chat legacy.

- Frontend mới thêm tab `Sản phẩm` trong `apps/fe/pages/chat-cskh.html`; logic nằm ở `apps/fe/js/dashboard/chat/products.js`, dùng chung state/event với `apps/fe/js/dashboard/chat/order-link.js` và `events.js`.
- Tab `Sản phẩm` đọc tìm kiếm từ Product Master/Core qua `GET /api/core/products/search` và kiểm SKU qua `GET /api/core/products/by-sku/:sku`; không đọc `fe-chat-marketplace` và không đọc bảng Chat legacy.
- Sản phẩm liên quan trong hội thoại lấy từ Order context mới: `chat-cskh.html` -> `GET /api/core/orders/by-conversation/:conversationId` -> `orders_v2/order_items` enrich Product Master `products/product_variations`.
- Product Knowledge/Core vẫn là nguồn bổ sung cho item sàn: `marketplace_product_knowledge` chỉ được đọc qua Core search, không trở thành source riêng của Chat UI.
- Hành động `Gửi thẻ sản phẩm` đi qua Chat Worker mới: UI -> `POST /api/chat/product-cards/send` -> kiểm conversation trong Chat Core -> kiểm sản phẩm trong Product Core -> Shopee adapter -> Worker chính bridge `POST /api/internal/chat-bridge/shopee/messages/product-card`.
- Shopee chỉ bật nút khi conversation có capability `official_api` hoặc `bridge`, Shopee bridge đã cấu hình, và sản phẩm có `item_id/platform_item_id`; route hỗ trợ `dry_run` để kiểm không gửi live.
- Lazada, TikTok, Facebook/Zalo và shop manual/import không fake product card. UI/API trả reason rõ như `TikTok chưa có Chat/Product Card API trong hệ thống` hoặc `Shop manual/import không hỗ trợ gửi thẻ tự động`.
- Các file catalog/advisory legacy đã xóa (`fe-chat-product-catalog-modal.js`, `fe-chat-product-advisory-editor.js`, `fe-chat-order-product-context-panels.js`, `fe-chat-context-tab-product-advisory-status.js`, `fe-chat-order-product-actions.js`) chỉ được tham khảo từ git history; không restore vào runtime.
- Runtime vẫn giữ `apps/fe/js/dashboard/fe-chat-marketplace/*`, `chat-marketplace.html`, `worker-chat-marketplace/*` ở trạng thái xóa; Worker chính `/api/chat/*` legacy tiếp tục trả 410.
- Deploy/verify hotfix: Worker chính `huyvan-worker-api` version `3a8ad03b-a557-4d0c-a149-d60445665e2f`, Chat Worker `shophuyvan-chat-api` version `76fc53b2-e0df-4c8d-9f2b-d1e974a8c42b`, static UI `shophuyvan-analytics` version `54d8476a-bf9e-4a45-8a6e-49520110f49e`.
- Production API pass: Worker chính `/api/chat/context` và `/api/chat/conversations` vẫn `410 legacy_chat_route_disabled`; Chat Worker `/api/chat/health` `200`; `/api/core/products/by-sku/HV999K241300S` `200`; `/api/core/products/search` `200`; product-card Shopee dry-run pass `sent_to_platform=false`.
- Browser production bằng Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`: desktop `1366x900`, tablet `820x1180`, mobile `390x844` thấy tab `Sản phẩm`, tìm `HV999K241300S`, nút gửi card Shopee đúng capability, manual shop disabled với reason, không tràn ngang, không load `fe-chat-marketplace`, không gửi live.

#### Cập nhật xóa/cắt Chat legacy 2026-05-19

Phạm vi lượt này chỉ cắt hệ thống Chat cũ. Không làm lại Shop/Product/Order/Finance, không gửi tin live, không gọi marketplace action nguy hiểm và không xóa dữ liệu thật.

- Frontend legacy `apps/fe/pages/chat-marketplace.html`, `apps/fe/js/dashboard/chat-marketplace-page.js`, `apps/fe/js/dashboard/fe-chat-marketplace-loader.js` và toàn bộ `apps/fe/js/dashboard/fe-chat-marketplace/*` đã bị xóa khỏi repo/runtime. Các link điều hướng chuyển về `apps/fe/pages/chat-cskh.html`.
- OMS đã bỏ caller legacy `Nhắn khách` mở `/api/chat/resolve-order-conversation`; Chat mới tiếp tục đọc đơn bằng `/api/core/orders/by-conversation/*`.
- Service worker frontend không còn gọi `/api/chat/notifications/latest`; notification click mở trang Chat mới.
- Worker chính giữ `apps/worker-api/src/routes/marketplace-chat/index.js` chỉ để trả `410 legacy_chat_route_disabled` cho `/api/chat/*` cũ và nhận bridge nội bộ Chat mới.
- Bridge nội bộ còn giữ: `POST /api/internal/chat-bridge/shopee/sync` và `POST /api/internal/chat-bridge/shopee/messages/send` trong `apps/worker-api/src/routes/marketplace-chat/shopee-bridge.js`. Đây là bridge Chat mới, gọi SellerChat API chính thức, không ghi bảng Chat legacy và không map Shop/Product/Order/Finance đi vòng Core.
- Bridge đọc cũ `GET /api/internal/chat-bridge/shopee/conversations*` trả `410 legacy_bridge_read_disabled` để Chat Worker không đọc lại route list/messages legacy của Worker chính.
- Auth/disconnect Lazada Chat cũ trả 410 rõ ràng: `/api/auth/lazada/chat/url` và `/channels/lazada/chat/callback` trả `legacy_chat_auth_disabled`, `/api/shops/disconnect-chat-api` trả `legacy_chat_disconnect_disabled`.
- Product knowledge sync được tách khỏi Chat legacy sang `apps/worker-api/src/core/products/product-knowledge-core.js`; API sync Product không import `worker-chat-marketplace` nữa.
- Backend legacy đã xóa khỏi repo: `apps/worker-api/src/routes/worker-chat-marketplace/*` và `apps/worker-api/src/core/chat/*`.
- Trạng thái hiện tại: không còn runtime `fe-chat-marketplace`, không còn `/api/chat/*` legacy trên Worker chính ngoài 410, và Chat mới đọc Shop/Product/Order/Finance qua Core API.

Các mục lịch sử bên dưới có thể nhắc trạng thái "chưa xóa" của các lượt trước 2026-05-19; trạng thái hiện hành được chốt ở mục này.

Deploy/verify production của lượt Chat legacy cleanup:

- Worker chính `huyvan-worker-api`: `04e42159-a24d-49e9-9e6e-eaea13b7c59b`.
- Static UI `shophuyvan-analytics`: `8c3807de-197a-4daa-81e1-3eb1ac697990`.
- Chat Worker không deploy trong lượt này; `npm test` Chat Worker pass.
- Production `/api/chat/context`, `/api/chat/conversations` trên Worker chính trả `410 legacy_chat_route_disabled`; `/api/internal/chat-bridge/shopee/conversations` trả `410 legacy_bridge_read_disabled`.
- Chat mới `chat-cskh.html` pass Chrome profile `E:\codex-chrome-profiles\shophuyvan-test` ở desktop `1366x900`, tablet `820x1180`, mobile `390x844`; Network không load `fe-chat-marketplace`, không gọi `/api/chat/*` legacy Worker chính, không tràn ngang.
- Finance Core ngày `2026-05-18` vẫn `status=ok`, `orders=68`, `gross_revenue=7.624.224đ`; duplicate exact `order_items=0`.

#### Cập nhật tổng vệ sinh runtime đọc dữ liệu 2026-05-19

Phạm vi lượt này chỉ là runtime đọc dữ liệu. Không làm lại Shop/Product/Order/Finance, không gửi tin live, không gọi marketplace action nguy hiểm và không xóa dữ liệu thật.

Deploy/verify lượt runtime cleanup:

- Worker chính `huyvan-worker-api`: `5758ca3f-b27d-4c73-bfc1-bbd1885e21f0`.
- Static UI `shophuyvan-analytics`: `697c6142-e9c4-465f-8beb-12b5923616d9`.
- Rebuild Finance Core ngày `2026-05-18` đã chạy `sync_payment=false`: `orders=68`, `saved=68`, daily snapshot `saved=6`.
- Production sau rebuild: Finance Core `status=ok`, `gross_revenue=7.624.224đ`; Dashboard `dashboard_finance_source=order_finance_core`.
- D1 guard sau deploy: duplicate exact `order_items=0`, duplicate `orders_v2=0`, missing `order_analytics=0`, orphan `order_analytics=0`.
- Browser production bằng profile `E:\codex-chrome-profiles\shophuyvan-test`: desktop `1366x900`, tablet `820x1180`, mobile `390x844` không tràn ngang; `profit-dashboard.html` không còn `tab-chat` và không nạp `fe-chat-marketplace-loader.js`.

| Luồng | Nguồn đọc sau cleanup | Legacy đã cắt | Legacy còn giữ và lý do |
|---|---|---|---|
| Chat/CSKH mới | Chat Worker đọc hội thoại; đơn/sản phẩm/shop đọc Worker chính qua `/api/core/orders/by-conversation/*`, `/api/core/products/by-sku/*`, `/api/core/shops`. | Xóa trang/loader/module Chat marketplace cũ khỏi frontend runtime. | Chỉ giữ bridge nội bộ Shopee mới trong `routes/marketplace-chat/shopee-bridge.js`; không giữ `fe-chat-marketplace` hoặc router legacy. |
| Chat legacy Worker chính | Không còn đọc dữ liệu vận hành qua `/api/chat/*` Worker chính. | Xóa `worker-chat-marketplace/*` và `core/chat/*`; `/api/chat/*` trả 410. | Product knowledge sync đã tách sang `core/products/product-knowledge-core.js`. |
| OMS | `/api/orders` là wrapper runtime chính, đọc `orders_v2/order_items/order_fee_details` rồi normalize bằng Order Core read model/status/fee core. | Không thêm formatter status/customer/payment/shipping riêng. | Không đổi sang `/api/core/orders/*` ngay vì `/api/orders` còn là contract public cho OMS list/detail/filter. |
| Dashboard/Profit | Doanh thu/lãi/phí đọc `loadOrderFinanceCore()` và `order_analytics`; KPI tổng và shop breakdown phải cùng nguồn khi Finance Core `status=ok`. | Không dùng lại helper tự tính fee/profit legacy cho KPI. | Khi Finance Core stale, route chỉ được fallback có marker stale rõ; không trộn tổng Core với breakdown legacy. |
| Export | Header/item đọc `orders_v2/order_items`; finance đọc `order_analytics` và xuất `finance_source`, `finance_confidence`. | Không tự phân bổ fee/profit từ cột legacy nếu `order_analytics` có dữ liệu. | Fallback `orders_v2_legacy_fallback` còn giữ khi thiếu analytics để export không giả confirmed. |
| Product | Product page và item enrich đọc Product Master `products/product_variations`; không tạo nguồn product riêng cho Chat/OMS. | Không dùng raw SKU/name/price/stock làm nguồn chính nếu Product Master có dữ liệu. | Same-SKU khác biến thể/tên/tiền/số lượng vẫn giữ, không merge khi chưa có rule chắc. |
| Auto scan diagnostic | Capability/mode đọc `marketplace_shop_capability_core`, `orders_v2.source_mode`, `shops.last_order_sync_*`. | Không gắn API cho shop không có token/order API. | TikTok `0909128999` vẫn là manual/reference label vận hành, không coi là Shopee/Lazada raw technical id. |

Route legacy giữ `410`:

- `POST /api/orders/archive-old`: giữ 410 để caller cũ thấy route đã bị khóa, không âm thầm mutate `orders_v2`.
- `GET /api/fix-shop-names`: giữ 410 để caller cũ thấy shop-name hard-code đã bị khóa; tên shop phải qua Shop Warehouse/Core.

Rule bắt buộc sau cleanup:

- Không dùng raw numeric `shop_id/api_shop_id` hoặc `Shopee <id>` làm display chính cho Shopee/Lazada.
- Không merge/xóa same-SKU nếu khác biến thể, tên, tiền hoặc số lượng.
- KPI tổng và breakdown Dashboard/Profit phải cùng Finance Core source; nếu stale thì báo stale/guard, không silently fallback số bẩn.

Deploy production của lượt Shop Warehouse guard:

- Worker chính `huyvan-worker-api`: `d8e7ae88-a31e-4e2c-8b71-3a95bb4872b3`.
- Chat Worker `shophuyvan-chat-api`: `ff2d5b00-9bdb-4f6e-be0f-9825a95875af`.
- Static UI `shophuyvan-analytics`: `06d47676-37f9-4a24-a704-646f67e683ae`.

#### Luật gốc

Thiếu gì thì nhập vào Nhà Kho trước. Màn hình chỉ lấy từ Nhà Kho. Không vá màn hình, không tạo nguồn dữ liệu thứ hai.

#### Scope audit lượt này

Shop Warehouse đã pass và Product Warehouse đã có Product Master. Lượt này không làm lại Shop/Product, không refactor Order ngoài phần Finance đang phụ thuộc. Trọng tâm là Finance Warehouse/Core cho Profit, Income, Dashboard và Export: route chuyên biệt được giữ chỉ khi là wrapper đọc Core, không tự dựng lại doanh thu/phí/lãi bằng công thức legacy.

#### Shop Warehouse

Luồng chuẩn đã áp dụng:

Shopee Shop API chính thức
→ `normalizeShopProfile()`
→ `shop_core_profiles`
→ `/api/core/shops` và `/api/core/shops/:shopId/summary`
→ Chat/OMS/Product/Dashboard chỉ đọc `shop_display_name` từ Core API.

Endpoint chính thức đã xác minh:

- `GET /api/v2/shop/get_shop_info`: request query dùng `partner_id`, `timestamp`, `access_token`, `shop_id`, `sign`; response dùng `shop_name`, `region`, `status`.
- `GET /api/v2/shop/get_profile`: request query dùng `partner_id`, `timestamp`, `access_token`, `shop_id`, `sign`; response bổ sung `response.shop_name`, `response.shop_logo`, `response.description`.

Rule hiển thị:

- Nếu Shopee API trả tên hợp lệ: dùng `shop_display_name` từ `shop_core_profiles`, `shop_name_source=shopee_shop_api`.
- Nếu có manual alias hợp lệ và không phải raw id: dùng alias theo rule Warehouse.
- Nếu thiếu tên: dùng `Shop chưa đồng bộ tên`, `shop_name_missing=true`, UI hiện badge `Thiếu tên shop`.
- Raw numeric `shop_id` chỉ là technical id, không làm tên chính.

#### Bản đồ luồng dữ liệu

| Luồng | Đã qua Warehouse chưa | File/helper/API đang dùng | Còn đi vòng ở đâu | Cần xoá/cắt | Ưu tiên |
|---|---|---|---|---|---|
| Chat/CSKH shop display | Có | `apps/chat-worker-api/src/core/shop-display-core.js`, `apps/worker-api/src/core/shared-data/core-data-core.js`, `/api/core/shops`, `apps/fe/js/dashboard/chat/render.js` | Không còn runtime `fe-chat-marketplace` | Xóa legacy page/loader/module | P0 pass |
| Chat/CSKH order/product/fee | Có | `apps/fe/js/dashboard/chat/order-link.js`, `/api/core/orders/by-conversation/*`, `/api/core/products/by-sku/*`, Finance Core/`order_analytics` khi cần tiền | `/api/chat/*` Worker chính trả 410, không còn context legacy | OMS caller legacy đã xóa; bridge mới không tự map order/product/finance | P0 pass |
| OMS shop/order/fee | Có qua Order Warehouse tables và fee/status core | `/api/orders`, `orders_v2`, `order_items`, `order_fee_details`, `status-workflow`, `fee-phase1-core` | OMS chưa chuyển toàn bộ sang `/api/core/*`, nhưng backend đang đọc Warehouse/Core tables | Không xoá route `/api/orders` vì còn runtime chính | P1 |
| Product page | Có qua Product Master | `/api/products`, `products`, `product_variations`, catalog/stock core | Product page đọc Product Master route trực tiếp, không phải bảng Chat riêng | Không làm lại Product; chỉ refactor nếu phát hiện duplicate source | P1 khóa Product |
| Dashboard | Có cho chỉ số doanh thu/lãi/phí chính | `/api/dashboard`, `order_finance_core`, `dashboard_finance_fee_core`, `order_analytics`, `order_fee_details`, ADS snapshots | Hủy/hoàn/status vẫn dùng route dashboard public trên `orders_v2` + status core | Không xoá `/api/dashboard` vì là runtime public; route chỉ enrich/format từ Core | P1 pass Finance |
| Profit/Finance | Có | `/api/order-analytics/finance-core`, `loadOrderFinanceCore()`, `order_analytics`, `marketplace_order_finance_daily_snapshots`, `/api/profit-by-day`, `/api/revenue-by-day` | Income realtime vẫn là source-acquisition/readback Payment/Finance, không phải báo cáo lịch sử thay Core | Đã cắt công thức Profit by day cũ; giữ Income route vì đọc API/snapshot nguồn | P1 pass Finance wrapper |
| Export | Có cho dữ liệu tài chính export | `orders/export-cost-stock.js`, `order_analytics`, `order_items`, `orders_v2` metadata, `finance_source`, `finance_confidence` | Nếu `order_analytics` chưa có row thì export gắn rõ `orders_v2_legacy_fallback`, không coi là confirmed | Đã cắt phân bổ fee/profit legacy trong export; chưa xoá `recalcCost` vì là write-path | P1 pass Finance wrapper |

#### Order Warehouse/Core cleanup 2026-05-19

Shop Warehouse đã pass, Product Warehouse đã có Product Master, Finance Warehouse/Core đã pass cleanup và có guard `calc_version`. Lượt này chỉ xử lý Order Warehouse/Core; không làm lại Shop/Product/Finance, không gọi sync payment live và không gửi marketplace action.

Nguồn chuẩn Order hiện có:

- `orders_v2`: order header, shop/platform, trạng thái vận hành, buyer/customer, doanh thu import, tracking, source metadata.
- `order_items`: dòng sản phẩm của đơn; dùng cho OMS detail, export và Order Core item list.
- `order_fee_details`: chi tiết phí/settlement liên quan order; Order Core chỉ đọc lại, không tự tính phí mới.
- `order_analytics`: chỉ dùng khi luồng cần số Finance Core đã chuẩn hóa, không dùng để quyết định trạng thái đơn.
- `/api/core/orders/:orderId` và `/api/core/orders/by-conversation/:conversationId`: read API chuẩn cho Chat mới và các consumer cần Order Core contract.
- `apps/worker-api/src/core/orders/read-core.js`: helper chung mới cho display id, source marker, status label/kind/parent và `order_type` theo `order_status_core`.

#### Order items duplicate legacy 2026-05-19

- Khóa canonical cho `order_items` khi chặn duplicate là `platform` từ `orders_v2` + `order_id` + `sku` + `variation_name` + `product_name` + `image_url` + `qty` + `revenue_line` + `cost_real` + `cost_invoice` + `original_price` + `sale_price` + `current_price` + `price_source` + `reservation_id`.
- Guard chống tái phát nằm ở `apps/worker-api/src/routes/orders/order-items-dedupe.js`, được gọi trong `importOrdersV2()` sau khi insert item và trước inventory movement. Guard chỉ xóa dòng trùng tuyệt đối trong cùng đơn, giữ row mới nhất theo `id DESC`, không xóa nhiều dòng cùng SKU nếu khác biến thể/tên/tiền/số lượng.
- Cleanup production đã backup vào `order_items_dedupe_backup_20260519` rồi xóa `18` dòng duplicate exact thuộc `14` nhóm trên `13` đơn Shopee, range `2026-05-02..2026-05-13`, shop `chihuy1984`, `chihuy2309`, `phambich2312`.
- Một nhóm cùng SKU nhưng khác dòng hàng thật (`2605102FQYD1TW`, sku `DAYVOISENTOTK231`) không xóa vì khác `variation_name`, `product_name`, `qty` và `revenue_line`.
- Ảnh hưởng trước cleanup: Product/Top SKU/Export/Profit theo sản phẩm bị nhân đôi vì `order_analytics` lấy item sum làm một phần revenue basis. Sau cleanup đã rebuild `order_analytics` cho range liên quan với `sync_payment=false`; Finance Core `status=ok`, exact duplicate count còn `0`.

Audit trước/sau:

| Luồng | Trước khi sửa | Sau khi sửa | Còn đi vòng | Legacy đã cắt | Ưu tiên |
|---|---|---|---|---|---|
| OMS order list | `/api/orders` đọc `orders_v2` + `order_items` + `order_fee_details`, tự trả status/source rải trong route | `/api/orders` vẫn giữ contract runtime nhưng enrich qua `normalizeOrderListRowForCore()` từ `read-core`, trả `platform_order_id`, `status_label_vi`, `status_kind`, `status_parent`, `order_status_core`, `source`, `confidence`, `badge`, `raw_source` | Không đổi sang `/api/core/*` để tránh phá runtime OMS; route hiện là wrapper Warehouse/Core | `/api/orders/archive-old` bị chặn 410, không còn update lịch sử cũ | P0 done |
| OMS order detail | Cùng payload `/api/orders`, item lấy từ `order_items`, phí qua `fee-phase1-core` | Cùng nguồn nhưng mỗi row có metadata Order Core chung | UI OMS còn render label riêng cho layout vận hành, không tự quyết định `order_type` | Không xoá `/api/orders` vì còn runtime chính | P1 |
| Chat order-link mới | `apps/fe/js/dashboard/chat/order-link.js` gọi `/api/core/orders/by-conversation/*` | Giữ nguyên hướng mới | Không còn `worker-chat-marketplace`; bridge Shopee mới nằm ở `marketplace-chat/shopee-bridge.js` | Xóa legacy Chat frontend/backend | P0 pass |
| Chat enrichment từ OMS | OMS không còn nút/caller `/api/chat/resolve-order-conversation` | Cắt caller cũ thay vì giữ bridge legacy | Không còn trang `chat-marketplace.html` | Route `/api/chat/resolve-order-conversation` trên Worker chính trả 410 chung | P0 pass |
| Dashboard order/status | `/api/dashboard` và `/api/cancel-stats` đọc `orders_v2` nhưng gom bằng `order_status_core`; Finance đọc `order_finance_core` | Không đổi code vì đã đúng Warehouse/Core: trạng thái từ `orders_v2` + core status, doanh thu/lãi từ Finance Core | Không có route dashboard tự tạo nguồn order thứ hai | Không đụng Finance guard | P1 pass |
| Export order | `/api/export-orders` đọc `orders_v2` metadata + `order_items`, số tài chính từ `order_analytics` khi có | Không đổi code vì đang là wrapper Warehouse/Finance Core và đã gắn `finance_source/confidence` | Fallback `orders_v2_legacy_fallback` còn tồn tại khi thiếu `order_analytics`, có marker rõ | Không xoá `recalcCost` vì là write-path bảo trì | P1 pass |

Legacy Order đã cắt khỏi runtime:

- `POST /api/orders/archive-old`: trước đây cập nhật hàng loạt `orders_v2`, thậm chí ép đơn `PENDING` cũ thành `COMPLETED`; hiện trả `410 legacy_order_archive_old_disabled`.
- `GET /api/fix-shop-names`: trước đây update shop bằng mapping hard-code; hiện trả `410 legacy_fix_shop_names_disabled`, Shop display phải qua Shop Warehouse/Core.

Legacy chưa xoá vì chưa chắc:

- `POST /api/orders/bulk-delete`: vẫn là tool bảo trì xoá đơn lỗi có chủ đích, chưa có replacement Core tương đương.
- `GET /api/orders/debug-status`: read-only để audit trạng thái trong DB.
- `recalcCost()` trong `orders/export-cost-stock.js`: write-path bảo trì cost/profit cũ, không phải read-path Order Core.
- Legacy Chat marketplace: user xác nhận Chat đang dùng hướng mới; không refactor/xoá trong lượt Order cleanup này vì docs vẫn đánh dấu còn bridge/readback/media dependency.

#### Order auto scan và Finance reconcile 2026-05-19

Mục tiêu hẹp: không làm lại Shop/Product/Order/Finance, chỉ chốt lại luồng quét đơn đúng theo capability và xử lý mismatch Finance ngày `2026-05-18`.

- Cron Worker chính nằm ở `apps/worker-api/src/index.js`; trigger deploy trong `apps/worker-api/wrangler.toml` là `*/5 * * * *` và `0 0 * * *`.
- Cron realtime chỉ polling API cho `shopee` và `lazada`, mỗi tick chọn một sàn để giảm subrequest; TikTok không có order API/token chính thức trong hệ thống nên không đưa vào polling API.
- Shopee endpoint đơn chính thức đang dùng: `/api/v2/order/get_order_list` và `/api/v2/order/get_order_detail`; token theo shop đi qua `fetchShopeeShopJson()`.
- Shop có API order: Lazada `kinhdoanhonlinegiasoc@gmail.com`, Shopee `chihuy1984`, `chihuy2309`, `phambich2312`. Các shop này quét đơn/trạng thái qua API và upsert `orders_v2`, `order_items`, `order_fee_details` nếu có.
- Shop không API order: Shopee `khogiadungcona`; không polling API giả, chỉ nhận dữ liệu `manual_reference`, `import_file_sync` hoặc `browser_sync` đã có log vào Order Warehouse.
- TikTok `0909128999`: hiện không có API order chính thức trong hệ thống; đơn đang vào Order Warehouse bằng fallback local helper/import/manual, source hiện tại `manual_reference`.
- `importOrdersV2()` giờ ghi `shops.last_order_sync_at/status/error` cho luồng fallback sau khi upsert `orders_v2/order_items`, để UI không im lặng khi shop không API có đơn mới.
- `marketplace_shop_capability_core` giờ expose `order_sync_mode`, `order_sync_mode_label`, `last_order_source_at`, `last_order_source_orders_7d`, `last_order_source_touched_24h` từ `orders_v2`, để UI hiển thị rõ `API / Browser / Import / Manual`.
- `marketplace_shop_capability_core` còn expose `order_runner_type/name/schedule/running_source/status_label`: Shopee/Lazada API là Worker cron `*/5 * * * *`; TikTok/manual/import/browser phải đọc local helper health, không tự gắn API.
- Admin Shop diagnostic ghép local helper `/health?ensure_report_worker=1`; nếu `run_report_jobs.py --watch` không chạy hoặc helper không gọi được thì UI phải hiện đúng `Chưa có runner tự động`.
- `report_worker` chỉ canh `/api/jobs` để tải/import report đọc-only khi có job pending; không gửi tin, không sync Payment live và không gọi marketplace write action.
- Cron Shopee status sync chạy nền giảm `limit` về `10` và truyền `fetch_fees=0`, `fetch_tracking=0`; sync nền không gọi Payment live/escrow và tránh lỗi `Too many subrequests`.
- Mismatch Finance ngày `2026-05-18`: `orders_v2` có `68` đơn `normal`, `order_analytics` chỉ có `67`; đơn thiếu là TikTok `584090485281163170`, shop `0909128999`, revenue import `110.000đ`, source `manual_reference`. Rebuild Finance phải dùng logic hiện tại và không sync Payment live.
- Deploy/verify lượt này: Worker chính `28cb2c4f-02e5-4db4-b4af-dc01769bf0d7`, static UI `ff505d8d-ea7d-49a4-953b-e4066b5f57d2`; Finance Core ngày `2026-05-18` sau rebuild `status=ok`, `orders=68`, `gross_revenue=7.624.224đ`.

#### Finance Warehouse/Core cleanup 2026-05-18

Nguồn chuẩn hiện có:

- `order_fee_details`: chi tiết phí/settlement/raw Payment hoặc Finance API.
- `orders_v2` và `order_items`: snapshot đơn, item, cost và metadata vận hành.
- `order_analytics`: Finance Warehouse/Core theo đơn, gồm `revenue`, `actual_income`, `platform_fees`, `cost_of_goods`, `ads_cost_allocated`, `refund_deduction`, `net_profit`, `margin_pct`, `actual_income_source`, `computed_at`.
- `marketplace_order_finance_daily_snapshots`: snapshot ngày/tháng đọc lại nhanh từ `order_analytics`.
- Core đọc chính: `apps/worker-api/src/core/orders/finance-core.js` qua `loadOrderFinanceCore()`.

Guard chống snapshot cũ/bẩn:

- Công thức Finance Core hiện tại có version `finance-core-revenue-basis-max-v20260518`, ghi trong `order_analytics.source_json.calc_version` khi chạy `rebuildOrderAnalytics()`.
- `source_json.source_marker` của row đầy đủ là `order_analytics.finance_core`; row chỉ do payment-sync ghi một phần dùng marker `order_analytics.payment_sync_partial` và bắt buộc rebuild trước khi coi là báo cáo hợp lệ.
- `marketplace_order_finance_daily_snapshots.source_json` cũng ghi `calc_version`; snapshot ngày thiếu version hoặc khác version phải coi là stale.
- `loadOrderFinanceCore()` kiểm `calc_version`, row thiếu/partial/orphan, row thiếu so với `orders_v2` normal và công thức revenue hiện tại: `max(orders_v2.revenue, sum(order_items.revenue_line), marketplace finance revenue basis)`.
- `rebuildOrderAnalytics()` dọn row `order_analytics` cũ không còn khớp `orders_v2.order_type='normal'` trong đúng phạm vi rebuild, để đơn đã chuyển hủy/hoàn không còn nằm trong Finance snapshot.
- Nếu guard phát hiện stale, API trả `status: stale`, `stale_snapshot: true`, `snapshot_health.stale_reasons` và `action: rebuild_order_analytics_without_live_payment_sync`; Dashboard không được âm thầm dùng số `order_analytics` bẩn.
- KPI tổng Doanh thu và breakdown theo shop phải cùng đọc `order_finance_core.by_shop` khi Finance Core `status=ok`; nếu Finance Core stale thì cả tổng và shop breakdown rơi về fallback có marker stale rõ, không trộn tổng Core với chi tiết `orders_v2`.
- Deploy guard production: Worker chính `huyvan-worker-api` version `a5dcbf28-189f-4bf4-8c38-ddfe7477dbe6`. Rebuild ngày `2026-05-18` không gọi sync Payment live: `saved=67`, `deleted_stale=1`, daily snapshot `saved=6`; D1 có `67/67` row `order_analytics` và `6/6` daily snapshot cùng `calc_version`.

Trước khi sửa:

- Profit chart ngày `/api/profit-by-day` tự gom `orders_v2`, return ledger và phí cũ.
- Revenue chart ngày `/api/revenue-by-day` đọc trực tiếp `orders_v2.revenue`.
- Dashboard top shop/platform/SKU/product đọc `orders_v2.profit_real` và tự phân bổ lãi theo `order_items.revenue_line`.
- Export `/api/export-orders` tự phân bổ phí/lãi từ `orders_v2.fee_*` và `orders_v2.profit_real`.
- Income `/api/income/*` là route chuyên biệt đọc Shopee Payment/Lazada Finance/report để đối soát nguồn, chưa phải route báo cáo lịch sử thống nhất.

Sau khi sửa:

- `/api/profit-by-day` và `/api/revenue-by-day` chỉ là wrapper đọc `loadOrderFinanceCore().by_day`.
- `/api/dashboard` trả thêm metadata `order_finance_core` và lấy doanh thu/lãi chính từ `order_finance_core.summary`; fee components vẫn qua `dashboard_finance_fee_core`.
- Chi tiết doanh thu theo shop trong thẻ KPI đọc `order_finance_core.by_shop` cùng version công thức với tổng; dòng nhập đơn từ `orders_v2` chỉ hiển thị như tham chiếu để tránh tổng và chi tiết khác nguồn.
- `/api/top-sku`, `/api/top-product`, `/api/top-shop`, `/api/top-platform`, `/api/top-sku-full` đọc `order_analytics` và chỉ phân bổ theo tỷ lệ item để render chart.
- `/api/export-orders` lấy số tài chính từ `order_analytics`, phân bổ về item row, xuất `finance_source` và `finance_confidence`.
- Frontend export chỉ đọc `result.data` từ API và ghi nguồn Finance vào CSV; frontend không tự tính lại phí/lãi.

Deploy/verify lượt Finance:

- Worker chính `huyvan-worker-api`: `3605a561-cb25-41eb-be05-25234e1a961b`.
- Static UI `shophuyvan-analytics`: `c5da67a2-c3f4-4e9b-8fed-93515743d3a0`.
- Rebuild Finance Warehouse nội bộ `POST /api/order-analytics/rebuild` cho `2026-05-01..2026-05-18`: `orders=1168`, `saved=1168`, snapshot ngày `saved=103`, không gọi sync Payment live.
- Production `GET /api/order-analytics/finance-core`: `orders=1212`, `gross_revenue=146523319`, `net_profit=58578096.75`, `source=order_analytics + order_fee_details + marketplace_return_reverse_ledger + marketplace_ads_*`.
- Production `/api/profit-by-day`, `/api/revenue-by-day`, `/api/dashboard`, `/api/top-sku`, `/api/top-shop`, `/api/top-platform`, `/api/export-orders`: HTTP 200.
- Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`: desktop/tablet/mobile pass, bảng Profit có 104 dòng, 7 chart canvas, overflow ngang `0`.
- Export CSV tải thật tại `artifacts/finance-export-downloads/shophuyvan_export.csv`: 15 cột, có `Nguồn Finance` và `Độ tin cậy`.

Legacy Finance đã cắt khỏi runtime:

- Công thức SQL cũ của `/api/profit-by-day` dựa trên `orders_v2.profit_real` và return ledger.
- `/api/revenue-by-day` đọc trực tiếp `orders_v2.revenue`.
- Top chart Dashboard dùng `orders_v2.profit_real * revenue_line / revenue`.
- Export tự phân bổ `fee_platform/fee_payment/fee_affiliate/fee_ads/fee_piship/fee_service/fee_packaging` từ `orders_v2`.

Chưa xoá vì chưa chắc:

- `calcProfit()` wrapper trong `apps/worker-api/src/utils/db.js`: tên legacy nhưng bên trong đã gọi `fee-phase1-core`; còn dùng cho import/recalc/price-calc write-path.
- `recalcCost()` trong `orders/export-cost-stock.js`: còn là route bảo trì ghi lại cost/profit cho đơn cũ, không phải read-path báo cáo.
- `/api/income/*`: còn cần cho Payment/Finance source-acquisition, payout/report readback và đối soát quyền API.
- `dashboard-aux.js` `priceCalc`: là mô phỏng giá bán từ Product Master + fee core, không phải báo cáo Finance lịch sử.

#### Legacy shop-name đã cắt trong runtime mới

- UI Chat/CSKH mới không còn render trạng thái sync bằng `target.shop_id` làm tên chính; trạng thái sync dùng `shopDisplayLabel()` từ `shop_display_name`.
- Shop Core bỏ qua mọi `shop_display_name` dạng raw numeric, `Shopee <id>` hoặc trùng `api_shop_id`.
- Chat Worker bỏ qua mọi tên shop nhận từ Core nếu tên đó vẫn là raw numeric hoặc `Shopee <id>`, rồi chuyển về `Shop chưa đồng bộ tên`.
- Legacy `fe-chat-marketplace` đã bị xóa; `shop/shop_id/api_shop_id` chỉ còn là technical id trong Chat mới/Core hoặc tài liệu lịch sử.
- Chat Core tab `Đơn` dùng `shopDisplayLabel()` khi render Shop Core, không fallback trực tiếp về `shop_name` nếu đó là raw id.

#### Chưa xoá và lý do

- `apps/fe/js/dashboard/fe-chat-marketplace/*`: đã xóa khỏi repo/runtime trong lượt Chat legacy cleanup 2026-05-19.
- Các helper lấy order/product/fee trong OMS, Dashboard, Profit, Export: còn runtime public nên chưa xoá; hiện chỉ map để refactor theo thứ tự sau.
- Migration/schema và dữ liệu thật: không xoá vì có nguy cơ mất lịch sử vận hành.

#### Việc nối tiếp

1. Giữ Shop và Product đã qua Warehouse, không quay lại fallback raw id/product riêng.
2. Tiếp theo chỉ refactor Order runtime nếu phát hiện màn còn tự map order ngoài `orders_v2/order_items/order_fee_details`.
3. Tiếp theo đối chiếu payout/statement theo kỳ, rồi mới cắt các route Income source-acquisition nếu đã có route Core thay thế đầy đủ.

#### Finance Taxonomy Hotfix 2026-05-19

- Core mới: `apps/worker-api/src/core/orders/finance-taxonomy-core.js` chuẩn hóa `gross_revenue`, `buyer_total_paid`, platform voucher, seller cofunded voucher, actual income, phí sàn, thuế, ADS, PiShip và profit basis.
- `gross_revenue` là giá sau KM shop cộng phí vận chuyển người mua trả; không dùng `buyer_total_paid` làm doanh thu đối soát khi có Shopee Voucher.
- `Tổng khấu trừ từ sàn` chỉ gồm seller cofunded voucher có raw field, phí sàn, thuế và adjustment settlement rõ nguồn. Shop discount, platform funded voucher, ADS, PiShip và cost setting không nằm trong bucket này.
- PiShip ưu tiên API/raw `order_income.shipping_seller_protection_fee_amount` hoặc `order_fee_details.fee_piship`; Cost Setting chỉ dùng fallback khi API không có field.
- `order_analytics.source_json.taxonomy` là trace chính cho Dashboard/Profit/Export; OMS render qua `fee-phase1-core`, không tự tính lại ở frontend.
#### OMS/Core Hotfix 2026-05-20

- Panel `Đồng bộ & tải lại` nằm trong OMS, nút `Đồng bộ & tải lại`, đọc/ghi qua Warehouse/Core. Tab `Tải lại tem lỗi` gọi `POST /api/label/retry-failed`; payload bắt buộc có ngày/shop/sàn/trạng thái/limit/dry_run. Bảng chính chỉ hiển thị dòng đủ điều kiện hoặc đúng bộ lọc; `downloaded` khi `force=false` chuyển sang `skipped_details`, không trộn vào bảng chính.
- Tab `Đồng bộ lại đơn` gọi `POST /api/orders/manual-sync/backfill`, chỉ cho TikTok `0909128999` và Shopee no-API `khogiadungcona`. Shop API không được đưa sang Seller Center fallback.
- Order Core thêm `order_sync_completeness`: `synced`, `missing_tracking`, `missing_label`, `missing_finance`, `pending_settlement`, `seller_center_detail_missing`, `manual_required`, `api_permission_missing`, `error`. OMS render `Đã đồng bộ`, `Thiếu dữ liệu tài chính`, `Chờ ví TikTok`, `Cần đồng bộ Seller Center` từ Core, không tự đoán hàng loạt `Cần đồng bộ`.
- Tracking Core mới lưu `order_tracking_core`: tracking number, ĐVVC, source, events JSON, last sync/error. OMS nút `Theo dõi` gọi `GET /api/logistics-watch/detail?order_id=...` và hiển thị timeline thật hoặc lý do ngắn.
- Shopee API tracking dùng Open Platform `/api/v2/logistics/get_tracking_info`; Lazada API tracking dùng `/logistic/order/trace`. Nếu thiếu token/quyền thì ghi `api_permission_missing`, không fallback Seller Center cho shop API.
- Lazada shop API `kinhdoanhonlinegiasoc@gmail.com` dùng Order API cho doanh thu và Finance API `/finance/transaction/details/get`, `/finance/transaction/accountTransactions/query`, `/finance/payout/status/get` cho phí/settlement khi có quyền. Khi Finance API chưa có dữ liệu/quyền, OMS hiển thị `Thiếu dữ liệu Finance API`; không lấy cost setting làm nguồn phí chính/confirmed.
- Source routing: `chihuy1984`, `chihuy2309`, `phambich2312` -> Shopee API; `kinhdoanhonlinegiasoc@gmail.com` -> Lazada API; `khogiadungcona` -> Shopee Seller Center fallback; `0909128999` -> TikTok Seller Center/local helper fallback.
- Trang chủ: `Quét mã` mở `pages/scan-qr.html` cho QR đóng gói/hủy/hoàn; `Ghi hình` mở `pages/cctv_packing.html` cho CCTV/quay video đóng gói.

#### OMS/Core follow-up 2026-05-20

- TikTok finance pending settlement chỉ ghi `estimated_income` và `Thực nhận tạm tính`; `actual_income` vẫn `null` cho tới khi Seller Center/API có `Số tiền bạn kiếm được` confirmed.
- Tracking route `GET /api/logistics-watch/detail` trả cached Tracking Core events khi Open Platform thiếu quyền/lỗi tạm thời; không hiện `Chưa có lịch trình` nếu `tracking_events` đã có.
- OMS `Nhắn khách` cho Lazada API shop đi qua Chat Worker + Lazada IM bridge (`/im/session/list`, `/im/message/list`, `/im/message/send`). TikTok vẫn manual/local helper rõ, không fake success.
- Lazada Finance Core dùng source `lazada.finance.transaction.details.get`; source singular cũ bị chặn bằng test.

#### D1 rows-read cleanup 2026-05-20

- OMS list vẫn đọc route public `/api/orders`, nhưng response list đã cắt payload raw nặng (`fee_raw_data`, raw fee/tracking/source JSON) và thêm proxy metric query.
- `/api/orders/badges` dùng cache TTL ngắn để giảm count sidebar lặp lại; header `X-OMS-Cache` cho biết `miss/hit`.
- Shop capability diagnostics dùng cache TTL khi không đọc secret để tránh quét Core lặp lại trong cùng burst UI.
- D1 index migration `docs/migrations/009_d1_rows_read_oms_indexes.sql` bổ sung index cho list/filter OMS, label retry, job diagnostic, webhook và chat-message lookup.
- Dirty data cleanup mới ở dry-run; không xoá đơn thật. Stale Seller Center diagnostics trên shop API còn `20` dòng cần batch riêng.

#### OMS/Data cleanup stabilization 2026-05-20

- Dirty order-item markers are not product data. `Mã yêu cầu trả hàng` is stored as return/refund marker state, not as `order_items.product_name`; `Thiếu chi tiết sản phẩm` is stored as `item_data_status=item_missing`, not as a fake item.
- OMS list reads normalized summary from Core and exposes `item_data_status`, `item_missing_reason`, `return_refund_marker`, and `dirty_item_markers` for UI decisions. SKU mapping must ignore dirty markers.
- `SP_` auto/temp products are hidden from Map SKU by default with `hidden_from_mapping=1`, `sku_type=placeholder`, `user_confirmed=0`. They are visible only when the operator explicitly enables `include_temp=1`.
- Finance Core owns terminal order treatment. Canceled orders use `canceled_excluded`; return/refund pending orders use `return_pending`; UI must not show green profit for either state unless settlement data later confirms a real remaining profit.
- TikTok estimate uses Finance Core fee rows/cost setting consistently. If estimated fees exist, `estimated_income` must be `gross_revenue - estimated fees`; do not set actual/net income equal to gross.
- TikTok runtime pause reason `codex_hotfix_final_pause` is legacy and auto-cleared by `tiktok_runner_control.py`. Radar queues only small safe batches when unpaused, uses profile `E:\shophuyvan-python-automation\profiles\browser\shophuyvan-runner-tiktok`, and must report `runner_requires_login` or a real error if login/session is missing.

#### OMS/Runner/Tracking follow-up 2026-05-20

- OMS Chat from order must read Warehouse/Core target data first, then Chat Worker. Lazada session/conversation comes from synced IM rows in `marketplace_chat_conversations`; do not fall back to a blank conversation or a UI-only toast.
- Runner diagnostics are part of Core observability. Auto jobs are PASS only after `queued -> running -> completed` or a classified failure such as `runner_requires_login`; `queued` alone is not PASS.
- Tracking endpoint data must be written/read through Tracking Core. If Shopee/Lazada API returns tracking/timeline data, OMS row must prefer that Core summary and keep stale retry/batch errors only as diagnostics.
- Dirty read model cleanup remains scoped: dry-run first, no order/payment/refund/return deletion, and placeholder `SP_` or dirty item labels stay hidden from default Map SKU/order item views.
- Shopee operations write actions are backend-disabled until explicitly reopened. `ship_order`/`mass_ship_order` must return `write_action_disabled` and `sent_to_shopee=false`; TikTok helper must not click `Sắp xếp vận chuyển`.
#### Cập nhật 2026-05-21 - Automation action đi qua Core/Warehouse

- Python automation production đã tách theo action: `pull_orders`, `refresh_status`, `sync_detail`, `sync_finance`, `retry_label`.
- TikTok `0909128999` và Shopee no-API `khogiadungcona` mới được dùng Chrome automation; profile lấy từ `oms_python/core/automation_profiles.py` dưới `E:\shophuyvan-python-automation\profiles\browser`.
- Shop API Shopee/Lazada không dùng Seller Center fallback; thiếu field/endpoint phải kiểm Open Platform/Worker API trước.
- Kết quả action phải ghi vào Order Core, Status Core, Tracking Core, Finance Core hoặc Label Core rồi OMS đọc lại từ read model; không tự map ở UI.
- `retry_label` chỉ tải PDF tem và cập nhật Label Core; không gọi ship/arrange/confirm/cancel/hủy/giao hàng/sắp xếp vận chuyển.

#### Cập nhật 2026-05-21 - Readback Final Core Seller Center/API

- TikTok finance transaction đã quy về Finance Core: `source=tiktok_seller_center_finance_transaction`, `settlement_status=pending_settlement`, `finance_confidence=estimated`, `estimated_income/settlement_total=67.755`, `actual_income=null`.
- TikTok logistics drawer đã quy về Tracking Core: sample `584128214410102531` có tracking `TTVN1088367610`, carrier `BEST Express`, source `tiktok_seller_center_logistics_drawer`, 3 events. Customer/Contact Core giữ masked khi Seller Center không reveal plaintext; không ghi masked như dữ liệu thật.
- TikTok/Shopee chat từ đơn chỉ được ghi/open theo Chat Core/manual route; lượt này chỉ mở conversation đúng khách/order, không gửi tin live và không fake `sent`.
- Shopee no-API finance detail đã quy về Finance Core: sample `260520VPM23704` có `product_revenue_after_shop_discount=99.000`, `buyer_shipping_paid=8.000`, `platform_voucher_total=21.780`, `seller_cofunded_voucher_amount=6.534`, `actual_income=70.030`, `settlement_status=confirmed`.
- Shopee no-API tracking đã quy về Tracking Core source `shopee_seller_center_tracking_expanded`; sample hiện có 1 event từ DOM sau khi bấm `Mở rộng`.
- Lazada API path giữ API-first: order/status/trace/label đi Worker/Open Platform; finance actual thiếu settlement confirmed thì Core giữ `actual_income_available=false` và `profit_label=Lãi tạm tính`.

#### 2026-05-22 - OMS retry queues từ Warehouse/Core

- Label retry queue lấy từ Order Core + Label Core + Tracking Core; điều kiện chính gồm label retry status, document generating, not ready, failed, thiếu file label khi tracking thật đã có.
- Finance resync queue lấy từ Finance Core; cost setting fallback, pending settlement, pending return settlement, failed và terminal finance stale vẫn vào `sync_finance`.
- Tracking resync queue lấy từ Tracking Core; tracking missing/stale/failed, thiếu tracking cho đơn cần vận chuyển, events rỗng khi tracking thật đã có đều vào `refresh_tracking`.
- UI chỉ gửi payload job/date scan; Warehouse/Core quyết định eligible, skip reason, action path và queue payload.
##### 2026-05-27 - Customer Core từ TikTok/Lazada

- Bảng chuẩn mới: `marketplace_customer_contacts` trong Worker API Customer Core.
- Bảng phụ mới 2026-05-28: `marketplace_customer_contact_orders` lưu `contact_key + source_order_id` để rebuild append/merge dữ liệu mới mà không xóa contact cũ và không cộng trùng đơn đã quét.
- Nguồn vào: TikTok Seller Center runner `sync_detail` -> `orders_v2`/`order_tracking_core`; Lazada Open Platform `/orders/get` -> Customer Core direct upsert.
- Màn hình đọc: `apps/fe/pages/customer-database.html` chỉ đọc `/api/customers/marketplace*`.
- Không dùng UI làm nguồn dữ liệu thứ hai; Facebook/Zalo chỉ là trạng thái readiness, chưa có live-write/export tự động.
- 2026-06-03 mở rộng nguồn vào từ Chat Core: Shopee/Lazada/TikTok/Zalo/Facebook message inbound của khách có SĐT/địa chỉ sẽ đi `Chat Worker -> /api/customers/marketplace/chat-ingest -> Customer Core`, không tạo CRM/chat-contact table riêng.
- Backfill lịch sử chat dùng `POST /api/chat/customer-contacts/backfill`; route này chỉ quét message có tín hiệu liên hệ và dùng secret nội bộ để ghi sang Worker chính.
- Remarketing guard: dữ liệu chat chỉ là contact lead với `consent_status=unknown`, `contact_status=not_contacted`; không tự suy ra khách đã đồng ý nhận marketing.
- 2026-05-27 Chat/OMS order context: màn hình Chat/CSKH vẫn chỉ đọc đơn từ Order/Warehouse Core; khi gửi tin Shopee chủ động, frontend lấy `order_id` đang hiển thị trong panel Đơn nếu conversation chưa có sẵn, backend mới quyết định payload SellerChat. Không tạo nguồn dữ liệu đơn thứ hai ở UI.
---

## 2. Nguồn đã gộp: `core-data-map.md`

### Bản đồ core dữ liệu Shop / Order / Product / Finance

Ngày cập nhật: 2026-05-28

#### Product Core search tên dài cho Chat AI 2026-05-28

- Route chuẩn giữ nguyên: `GET /api/core/products/search`, `GET /api/core/products/by-sku/:sku`.
- File chuẩn mới: `apps/worker-api/src/core/products/core-product-read-core.js` sở hữu `getCoreProductBySku()` và `searchCoreProducts()`; `apps/worker-api/src/core/shared-data/shop-core-data.js` sở hữu Shop Core summary dùng chung cho Product/Order context.
- Query tên sản phẩm dài được tách thành token an toàn, tránh D1 `LIKE or GLOB pattern too complex`. Khi query có token dạng mã/SKU như `K75`, Core ưu tiên token đó để trả đúng nhóm sản phẩm thay vì match từ phổ thông.
- Production readback sau Worker `204213c9-6b18-4b49-8c73-50712e17ec4c`: tên dài Lazada K75 trả `matched_product_core`, `search_needles=["K75"]`, không warning; Chat AI prompt context cho hội thoại Lazada có `product_context_count=5`, `core_context_warnings=[]`.

#### Chat AI Context Builder 2026-05-28

- Chat Worker AI dùng `buildAiReplyContext()` để đọc Chat Core trước, sau đó đọc Worker Core qua route công khai an toàn: `/api/core/orders/:orderId`, `/api/core/orders/by-conversation/:conversationId`, `/api/core/products/by-sku/:sku`, `/api/core/products/search`.
- `by-conversation` được gọi khi có `conversation_id` kể cả khách chưa gõ mã đơn, để dùng liên kết đơn đã gắn với hội thoại. Nếu khách gõ SKU rõ ràng, Product Core thử `by-sku` trước rồi mới search.
- Context trả về `orders`, `products`, `order_codes`, `product_queries`, `warnings`, `risk_flags`; prompt chỉ được trả lời theo context này và phải xin thêm mã đơn/SKU nếu thiếu dữ liệu.
- `0` được giữ là dữ liệu thật trong context (`0đ`, `0 tồn`); `null`/missing mới thành cảnh báo thiếu dữ liệu.
- Policy đọc `CHAT_AI_MODE=suggest_only`; production dry-run đã xác nhận `policy_status=needs_review`, `auto_send=false` dù capability là `bridge`.
- Đã xử lý tiếp: Product Core search theo tên dài Lazada K75 trả `matched_product_core`, `search_needles=["K75"]`; route SKU vẫn trả sản phẩm và Chat AI không còn warning context cho case này.

#### Chat AI auto-simple + learning 2026-05-28

- `ai_suggestions.prompt_context` là log chuẩn cho dữ liệu AI đã dùng: `delivery_mode`, `simple_intent`, `order_context_count`, `product_context_count`, `order_codes`, `product_queries`, `core_context_warnings`, `context_risk_flags`.
- `CHAT_AI_MODE=auto_simple` cho phép auto-send chỉ khi `simple_intent.simple=true`, intent thuộc `order_status_simple/product_info_simple`, có dữ liệu Order/Product tương ứng, không có warning/risk và policy text approved.
- `ai_knowledge_base` chỉ nhận dữ liệu khi nhân viên duyệt hoặc gửi câu trả lời đã dùng gợi ý AI. Hội thoại sống không tự học thẳng vào knowledge nếu chưa duyệt.
- `POST /api/chat/ai/reject` đặt `ai_suggestions.final_state=rejected` để hủy học/gợi ý sai; không xóa lịch sử audit.
- UI Chat/CSKH đọc `prompt_context` từ suggestion response để hiện tóm tắt `AI đã soạn từ dữ liệu đã kiểm`, không tự tính nghiệp vụ và không render raw/debug.

#### Chat read-state lock 2026-05-27

- `chat_conversations.unread_count` thuộc Chat Core: chỉ message khách mới ghi vào `chat_messages` được tăng số chưa đọc; merge message lịch sử trùng không tăng lại sau khi nhân viên đã mở đọc.
- `chat_conversations.last_message_text/last_message_at` chỉ nhận message mới hơn hoặc cùng thời điểm; lịch sử Shopee polling không được đẩy preview danh sách lùi về tin cũ.
- UI chỉ gọi sync và render read-model; `syncChannel()` phải chờ Chat Core/bridge hoàn tất rồi mới reload trạng thái.

#### Chat no-API scheduler + order/product context 2026-05-27

- Chat Core là nguồn conversation/message; Order/Product/Tracking context vẫn đọc Worker Core qua `/api/core/orders/by-conversation/*`, `/api/core/products/*`, `/api/logistics-watch/detail`.
- `chat_conversations.customer_name` có repair Core từ `chat_messages.sender_name` khi dữ liệu cũ thiếu tên khách; UI không vá tên riêng.
- `GET /api/chat/conversations?q=...` tìm được cả message text, `order_id`, attachment order-card để mở lại hội thoại cũ theo mã đơn.
- Scheduler local helper có nhánh `sync_chat` cho shop no-API: TikTok `0909128999`, Shopee `khogiadungcona`; shop API vẫn dùng SellerChat/Lazada IM Open Platform trước.
- Production verified order `584128214410102531`: `/api/core/orders/by-conversation/*` trả order/item, `/api/logistics-watch/detail` trả tracking `TTVN1088367610` và `BEST Express`; Chat UI render customer/order/product/tracking trên desktop/tablet/mobile.

#### Chat sender + OMS deep-link 2026-05-27

- TikTok browser helper chỉ là nguồn ingest; Chat Core là nơi chuẩn hóa `chat_messages.sender_type` thành `customer`, `shop`, `system`. UI chỉ render nhãn `Khách/Shop/Hệ thống` từ read-model.
- Dữ liệu preview TikTok cũ đã repair production theo bằng chứng nội dung: `5` system và `4` shop rows; message khách thật trong đơn mẫu vẫn giữ `customer`.
- TikTok không có Product Card API: nút gửi sản phẩm chỉ dùng sản phẩm đã đọc từ Product Core để tạo bản nháp thủ công, không ghi trạng thái sent/card thành công.
- OMS mở Chat theo đơn dùng Order Core `chat-target` và `chat-confirmation-template`; nếu khách chưa có conversation lưu sẵn, frontend giữ một context theo đơn nhưng panel vẫn đọc Order/Product/Tracking Core, không tự ghép nghiệp vụ.
- Bản nháp xác nhận lưu trong state giao diện để context reload không làm mất nội dung; chế độ production là `draft_only`, chưa ghi nhận gửi live.

#### TikTok Finance Lock 2026-05-27

- Finance Core đọc TikTok Seller Center cho doanh thu, phí sàn, thuế, SFR và settlement; `actual_income` vẫn `null` khi settlement pending.
- `ADS ngoài ví` và `PiShip` là chi phí ngoài ví/Cost Setting, chỉ trừ trong lợi nhuận và nằm ở `ads_fee_total`, `piship_fee`, `ops_cost_setting_total`.
- Không đưa `ADS ngoài ví`/`PiShip` Cost Setting vào `platform_deduction_total`, `total_deductions`, `marketplace_fee_total` hoặc `tax_total`; UI OMS chỉ render các field Core này.
- Skill `shophuyvan-finance-core-guard` có mục `TikTok Finance Lock` và regression khóa bằng `scripts/test-finance-taxonomy.mjs`, `scripts/test-tiktok-seller-center-finance.mjs`, `scripts/check-oms-core-regression-lock.mjs`.
- Production readback sau deploy Worker `25ae3ebb-f598-4637-8b22-d692aa6b5b39`: đơn `584211305752462759` trả `estimated_income=37975`, `actual_income=null`, `ads_fee_total=5500`, `piship_fee=2008`, `ops_cost_setting_total=2008`, nhóm internal `7508`, `total_deductions=0`, `profit_real=11467`. OMS chỉ render read-model này trên desktop/tablet/mobile.

#### Cập nhật OMS order detail evidence 2026-05-27

- `orders_v2.payment_method`: phương thức thanh toán theo Open Platform order detail/list. Shopee source chính là `/api/v2/order/get_order_detail.payment_method`; Lazada source chính là `/orders/get.payment_method`.
- `orders_v2.payment_method_source`: chỉ ghi khi `payment_method` có dữ liệu thật; không dùng `/api/v2/payment/get_payment_method_list` làm per-order evidence.
- `orders_v2.customer_note`: ghi chú khách/buyer note từ Open Platform. Shopee ưu tiên `message_to_seller`; Lazada ưu tiên `buyer_note`/`remarks`.
- `orders_v2.customer_note_source`: source field cụ thể để UI biết đây là dữ liệu API hay còn thiếu.
- `order_tracking_core.tracking_events`: timeline vận chuyển chuẩn hóa. Shopee source `/api/v2/logistics/get_tracking_info`; Lazada source `/logistic/order/trace`.
- UI OMS chỉ đọc các field này qua `/api/logistics-watch/detail`; mọi endpoint call và chuẩn hóa nằm ở Worker/Core.

#### Cập nhật tách ADS và Promotion Core 2026-05-24

- ADS quảng cáo chỉ còn màn quyết định quảng cáo; tab quản lý khuyến mãi đã tách khỏi `apps/fe/pages/ads.html`.
- Màn mới `apps/fe/pages/promotions.html` quản lý 8 module khuyến mãi: Shopee Discount, Shopee Voucher, Shopee Bundle, Shopee Add-On, Shopee Flash Sale, Lazada Voucher, Lazada Freeship, Lazada Flexicombo.
- Read-model module mới: `GET /api/discounts/promotion-module-read-model?platform=&module=&shop=&status=&limit=`. Route trả `programs`, `items`, `capabilities` người dùng từ Promotion Core hiện có.
- Promotion Core hiện vẫn dùng bảng production đã có: `marketplace_discounts`, `marketplace_discount_items`, `marketplace_vouchers`, `marketplace_promotion_programs`, `marketplace_promotion_items`, `marketplace_promotion_apply_queue`, `marketplace_discount_actions`. Khi cần rename sang schema `promotion_programs/promotion_items/promotion_capabilities/promotion_action_logs`, phải làm migration/compat layer riêng, không đổi đột ngột làm vỡ production.
- UI Khuyến mãi sàn chỉ hiển thị trạng thái nghiệp vụ. Endpoint, payload, request id dài và raw response giữ trong backend/action log.
- Production đã deploy Worker `huyvan-worker-api` version `a637c316-4d53-4198-b20d-ae4f97fc9bf1`, static `shophuyvan-analytics` version `8d8cd111-f332-41f8-ba3e-2753f16963e5`; đã kiểm bằng profile `E:\codex-chrome-profiles\shophuyvan-test` trên mobile/tablet/desktop.

#### Cập nhật ADS Core và UI người vận hành 2026-05-24

- ADS Core là nguồn chuẩn cho quảng cáo; UI không tự tính ROAS/ACOS/lãi sau ADS/khuyến nghị.
- Bảng campaign chuẩn: `ads_campaigns(platform, shop_key, campaign_id, campaign_name, campaign_type, status, budget, daily_budget, roas_target, start_time, end_time, source, last_synced_at, raw_payload)`.
- Bảng adgroup chuẩn: `ads_adgroups(platform, shop_key, campaign_id, adgroup_id, adgroup_name, status, budget, bid_price, roas_target, source, last_synced_at, raw_payload)`.
- Bảng liên kết sản phẩm quảng cáo: `ads_product_links(platform, shop_key, campaign_id, adgroup_id, item_id, model_id, sku_id, seller_sku, internal_sku, product_name, source, match_status)`.
- Bảng metric ngày: `ads_daily_metrics(date, platform, shop_key, campaign_id, adgroup_id, sku_id, spend, impressions, clicks, orders, ads_revenue, ctr, cpc, roas, acos, source, last_synced_at)`.
- Read model quyết định: `ads_decision_read_model(sku_id, product_name, image_url, current_stock, current_cost, spend, ads_revenue, profit_after_ads, roas, acos, recommendation, recommendation_reason, data_status, action_status)`.
- Capability ghi thật: `ads_write_capabilities(platform, shop_key, action, endpoint, allowed, requires_admin_confirm, requires_preview, requires_readback, capability_status, last_verified_at)`.
- Log thao tác: `ads_action_logs(action_id, platform, shop_key, action_type, target_type, campaign_id, adgroup_id, sku_id, before_payload, proposed_payload, write_payload, response_payload, readback_payload, user_facing_result, status, error_code, error_message, created_by, created_at, applied_at, readback_at)`.
- UI `ADS quảng cáo` đọc read model/capability/log người vận hành; nội dung kỹ thuật giữ backend, không render ra màn hình.

#### Cập nhật Purchase/Warehouse Core giá vốn theo lô 2026-05-24

- Kho nhập hàng là kho chung: không có dimension shop trong tính tồn/giá vốn; khóa kho là `internal_sku/warehouse_sku`. `seller_sku`, `platform` chỉ phục vụ tham chiếu Product Core.
- Product Logistics Profile fields: `sku_id`, `internal_sku`, `package_length_cm`, `package_width_cm`, `package_height_cm`, `package_weight_kg`, `package_volume_m3`, `default_quantity_per_package`, `shipping_calculation_method`, `logistics_profile_source`, `logistics_profile_status`, `last_logistics_profile_updated_at`.
- Import Shipment/Purchase Batch fields: `import_batch_id`, `batch_code`, `import_date`, `supplier_name`, `forwarder_name`, `purchase_tracking_number`, `container_or_waybill_no`, `shipment_status`, `customs_declaration_no`, `customs_declaration_date`, `invoice_no`, `currency`, `exchange_rate`, `total_package_count`, `total_quantity`, `total_weight_kg`, `total_volume_m3`, `total_purchase_value`, `total_declared_value`, `total_shipping_fee`, `total_tax`, `total_landed_cost`, `note`, `source`, `raw_payload`.
- Công thức vận chuyển Core: `package_volume_m3 = length*width*height/1000000`; `total_weight_kg = package_count*package_weight_kg`; `total_volume_m3 = package_count*package_volume_m3`; `greater_of_weight_or_volume` dùng `max(total_weight_kg, total_volume_m3*volumetric_factor)`.
- Revision fields: `revision_id`, `purchase_batch_id`, `purchase_batch_item_id`, `sku_id`, `before_payload`, `after_payload`, `changed_fields`, `edited_by`, `edited_at`, `edit_reason`.
- Product Core cung cấp danh sách SKU cho trang nhập hàng qua `product_variations/products`; SKU không tồn tại trong Product Core bị block `sku_not_found_in_product_core`, không tạo SKU rời trong luồng nhập hàng.
- Purchase Core fields chính: `purchase_batch_id`, `import_date`, `sku_id`, `internal_sku`, `seller_sku`, `product_id`, `product_name`, `shop_key`, `supplier_name`, `purchase_tracking_number`, `quantity_imported`, `package_count`, `quantity_per_package`, `quantity_remaining`, `currency`, `exchange_rate`, `unit_purchase_price_foreign`, `unit_purchase_price_vnd`, `declared_tax_price`, `domestic_shipping_cost`, `international_shipping_cost`, `shipping_allocation_rule`, `vat_percent`, `vat_amount`, `import_tax_amount`, `other_fee`, `total_batch_cost`, `landed_cost_per_unit`, `formula_snapshot`, `raw_payload`.
- Inventory Cost Layer fields chính: `sku_id`, `purchase_batch_id`, `import_date`, `quantity_imported`, `quantity_consumed`, `quantity_remaining`, `landed_cost_per_unit`, `layer_status`.
- `sku_current_cost_read_model` là contract đọc giá vốn hiện tại: `sku_id`, `internal_sku`, `current_cost`, `current_cost_method=weighted_average_remaining_stock`, `total_remaining_stock`, `batch_count`, `latest_import_date`, `latest_landed_cost_per_unit`, `reference_cost`, `cost_status`, `source=warehouse_purchase_core`.
- Số `0` là dữ liệu thật; `null` là thiếu dữ liệu. Nếu hết cost layer còn tồn thì `current_cost=null`, không ép về `0`.

#### Cập nhật Final Core module sync 2026-05-21

- OMS read model trả trạng thái sync riêng theo operation/detail/tracking/finance/label/chat từ `read-core`; `finance_needs_resync`, `finance_source`, `finance_badge_source`, `finance_missing_reason`, `last_finance_error` là contract đọc row để đơn terminal hoặc cost-setting fallback vẫn vào luồng cập nhật tài chính.
- TikTok transaction panel đi vào Finance Core bằng source `tiktok_seller_center_finance_transaction`. Fee taxonomy phải render fee/tax parsed của TikTok Seller Center như nguồn marketplace đã quét; `actual_income` vẫn `null` khi settlement còn pending.
- Lazada order chat target là route Core đọc Order Core + Shop Core + session IM đã sync. Khi chưa có conversation row, route phải trả target thiếu session rõ ràng sau null guard, không tạo nguồn chat mới và không fake open/send success.

#### Cập nhật profile map automation 2026-05-21

- Profile map chung nằm ở `E:\shophuyvan-python-automation\oms_python\core\automation_profiles.py`, mỗi row có `platform`, `shop_key`, `shop_name`, `automation_allowed`, `chrome_profile_path`, `profile_status`, `last_verified_at`, `source`, `reason`.
- `source=api` cho Shopee API `chihuy1984/chihuy2309/phambich2312` và Lazada API `kinhdoanhonlinegiasoc@gmail.com`; các shop này không được chạy Chrome automation dù có profile manual để kiểm/login.
- `source=local_browser` chỉ cho TikTok `0909128999` và Shopee no-API `khogiadungcona`, chạy qua profile chuẩn trong `E:\shophuyvan-python-automation\profiles\browser`.
- Lazada profile manual đã tạo: `E:\shophuyvan-python-automation\profiles\browser\HuyVan_Bot_Data_lazada_kinhdoanhonlinegiasoc`; production Lazada vẫn đi Open Platform/Worker API.
- Audit CDP hiện tại: `HuyVan_Bot_Data_Shop1` thấy `phambich2312`, `HuyVan_Bot_Data_Shop2` thấy `chihuy2309`, `HuyVan_Bot_Data_Shop3` chỉ xác định probable `chihuy1984` và đang cần login. Chưa rename vì các Chrome profile đang mở.

#### Hotfix vận hành auto kéo đơn/trạng thái 2026-05-20

- Core không tạo nguồn dữ liệu thứ hai: shop API ghi đơn/trạng thái vào `orders_v2/order_items/order_fee_details` qua Worker Cron/API; shop no-API ghi qua import/browser/local helper rồi vẫn đi vào Order Warehouse.
- Shop API tự sync nền: Shopee `chihuy1984`, `chihuy2309`, `phambich2312` và Lazada `kinhdoanhonlinegiasoc@gmail.com` đọc `last_order_sync_at`, `last_order_status_sync_at`, `next_sync_at`, `last_api_sync_result/error` từ capability `/api/shops/api-configs`.
- Worker cron chỉ xử lý shop API bằng batch nhỏ và không tự queue Chrome fallback cho `khogiadungcona`/TikTok; no-API phải đi qua Radar/local scheduler đã lưu `last/next/result/error`.
- Lazada cron nền tắt trace sâu và suppress push live để giảm subrequest; lỗi API thật được ghi vào diagnostic thay vì che bằng trạng thái process Radar.
- RADAR chỉ chịu trách nhiệm no-API/local fallback. Cấu hình auto đọc từ `/api/bot/settings`, snapshot local ở `E:\shophuyvan-runtime\auto-order-scheduler\config.json`, trạng thái chạy ở `status.json`.
- `Đánh thức ngay` là wake scheduler check: local helper ghi `wake.json`, Radar consume wake, nếu auto đang bật và trong active window thì check/run theo interval; nếu chưa chạy hoặc ngoài giờ thì diagnostic trả reason rõ `Chưa từng chạy từ khi bật auto`, `Ngoài khung giờ chạy`, `Auto đang tắt` hoặc `Scheduler chưa chạy`.
- TikTok auto nền được phép chạy theo scheduler nếu user bật và runner không paused; trạng thái phải đọc từ runtime hiện tại. Reason cũ `codex_hotfix_final_pause` là legacy và phải auto-clear, không được làm TikTok manual-only vĩnh viễn.

#### Hotfix production OMS 2026-05-20

- Finance Core phân biệt Lazada confirmed/estimate: `lazada.finance.transaction.details.get` là nguồn confirmed; `lazada.orders.get+order.items.get` và cost setting chỉ là estimate/fallback, không được nâng thành `actual_income_available=true`.
- `/api/orders` đọc thêm `order_tracking_core` để đồng bộ tracking number/events giữa Order Core, Tracking Core và OMS row. Drawer dùng tracking từ API response nếu Order Core chưa kịp có mã vận đơn.
- `order_sync_completeness` bỏ qua stale Seller Center diagnostic trên shop API và chỉ cho `khogiadungcona` rơi vào nhánh Seller Center fallback.
- `oms-resync-panel.js` dùng danh sách shop từ Core, lọc dropdown theo sàn và gửi giá trị kỹ thuật `shop_id/shop_key`; bảng kết quả tách `downloaded` và `skipped` khỏi bảng chính khi bộ lọc không chọn.

#### Cụm vận hành OMS Đồng bộ & tải lại 2026-05-20

- Core data không tạo schema mới; cụm vận hành mới chỉ đọc/ghi qua `orders_v2`, `order_items`, `order_fee_details`, `order_analytics`, `order_labels` và resolver nguồn `order-data-source-resolver.js`.
- Route tải lại tem lỗi: `POST /api/label/retry-failed`. Bộ lọc bắt buộc gồm `from/to`, `platform`, `shop_id`, `label_status`, `dry_run`, `force`, `limit`. Response chuẩn có `scanned`, `eligible`, `downloaded`, `pending_retry`, `manual_required`, `skipped`, `errors`, `next_cursor`, `next_retry_at`, `details`.
- Route đồng bộ lại đơn không API: `POST /api/orders/manual-sync/backfill`. Route chỉ queue job Seller Center/local helper read-only; dữ liệu thực đi về Warehouse/Core qua `/api/orders/tiktok-seller-detail/backfill` hoặc `/api/orders/shopee-seller-detail/backfill`.
- Source routing cố định: `chihuy1984/chihuy2309/phambich2312/kinhdoanhonlinegiasoc@gmail.com -> API`, `khogiadungcona -> Shopee Seller Center fallback`, `0909128999 -> TikTok Seller Center/local helper fallback`, Lazada API shop tiếp tục đi Lazada API.
- Shopee no-API không được tự dựng URL từ `order_sn`. Nếu thiếu detail URL thì job phải search Seller Center, verify mã đơn trên trang rồi mới lưu `seller_center_detail_id/detail_url`; không tìm được thì ghi `seller_center_detail_url_not_found` cho no-API/manual, không ghi cho API shop.
- TikTok runner policy: profile automation riêng `E:\shophuyvan-python-automation\profiles\browser\shophuyvan-runner-tiktok`, batch nhỏ, retry/backoff theo runner control, không dùng profile user. Nếu thiếu login/session thì trả `runner_requires_login` hoặc lỗi thật; profile `E:\codex-chrome-profiles\shophuyvan-test` chỉ dùng kiểm production UI.
- Lỗi kỹ thuật dài không render trực tiếp ở row OMS; read model/UI chỉ đưa message ngắn, technical detail nằm trong tooltip/result diagnostic.

#### Hotfix OMS source/label API 2026-05-20

- Order read model bổ sung source resolver chuẩn: `official_api_first` cho Shopee API shops `chihuy1984`, `chihuy2309`, `phambich2312`, `kinhdoanhonlinegiasoc@gmail.com`; `seller_center_fallback` chỉ cho `khogiadungcona`; `tiktok_seller_center_or_manual` cho TikTok `0909128999`.
- Field nguồn trả về OMS phải đúng capability: `source_label=API` và `status_source=shopee_open_platform/lazada_open_platform` cho shop có API, dù dữ liệu cũ trong `orders_v2` từng bị ghi `browser_sync` hoặc `seller_center_detail_url_not_found`.
- Seller Center detail route chỉ được ghi/upsert/queue khi resolver trả `seller_center_allowed=true`; API shop bị chặn bằng diagnostic `source_mismatch_api_shop_not_seller_center` thay vì ghi lỗi Seller Center lên đơn.
- `marketplace_shop_capability_core` cho Shopee API chuyển từ `api_read_only_existing_document` sang `api_document_generation_then_download`: đây là flow chứng từ in chính thức `create_shipping_document` -> `get_shipping_document_result` -> `download_shipping_document`, có guard `label_fulfillment_action_allowed=false`.
- `order_labels.error` chỉ lưu mã ngắn như `pending_document_generation`, `shopee_pdf_not_ready`, `pending_retry`, `lazada_batch_requeued`; lỗi kỹ thuật dài không còn là text đỏ trên row OMS.
- Lazada label backfill dùng batch nhỏ và budget subrequest: default limit `8`, max limit `20`, max subrequest estimate `32`; khi vượt budget thì đặt `orders_v2.next_retry_at` và giữ queue, không hard fail toàn batch.

#### Hotfix automation runner 2026-05-20

- Không đổi schema Warehouse/Core. Runner TikTok dùng control file ngoài repo tại `E:\shophuyvan-runtime\runner-control\tiktok\` để ghi lock/PID/heartbeat/status/pause/stop/retry.
- Profile automation TikTok: `E:\shophuyvan-python-automation\profiles\browser\shophuyvan-runner-tiktok`; profile automation Shopee no-API detail: `E:\shophuyvan-python-automation\profiles\browser\HuyVan_Bot_Data_khogiadungcona`. Không dùng profile user `shophuyvan-test` cho runner nền.
- Local helper expose control thật: `GET /tiktok-runner/status`, `POST /tiktok-runner/pause`, `POST /tiktok-runner/resume`, `POST /tiktok-runner/stop`. Admin merge các field này vào shop TikTok.
- Retry/cooldown: tối đa `3` lần/order, backoff `10 phút -> 20 phút -> 40 phút` và tối đa `3 giờ`, cooldown batch `90s`, ghi `next_retry_at`.
- Status/detail/label vẫn đi qua Order Core như mục dưới: API shop dùng API chính thức; shop không API dùng Seller Center fallback; auto label chỉ tải read-only hoặc `manual_required`.

#### Cleanup khóa vận hành status/detail/label 2026-05-20

- Core data không đổi schema mới; chỉ dùng các field diagnostic hiện có trong `orders_v2`, `order_labels` và capability shop để hiển thị rõ trạng thái vận hành.
- `orders_v2` tiếp tục giữ `last_status_sync_at`, `last_status_sync_status`, `last_status_sync_error`, `status_source`, `detail_url_source`, `detail_url_verified_at`, `next_retry_at`; `order_labels` giữ `refreshed_at`, `error`, `storage_key` cho label runner.
- `/api/core/shops`/Admin shop capability gom thêm summary vận hành theo shop: status runner, detail parser, label runner, `manual_required`, lỗi gần nhất và số đơn chờ retry. OMS hiển thị diagnostic theo từng đơn.
- Route legacy `/api/labels/refresh/*` chỉ trả `410`; không còn frontend caller. Route chuẩn vẫn là `/api/label/:orderId/refresh` và `/api/label/backfill-eligible`.
- Guard `test-legacy-flow-locks` khóa lại các lỗi cũ: Python/local helper không gọi `create_shipping_document`, `get_shipping_document_result`, `ship_order`; Worker label route chỉ được tạo/tải chứng từ in có guard `allowFulfillmentAction=false`; local helper phải từ chối `refresh_label`/`print_label` legacy.

#### Cập nhật realtime status, Seller Center detail và auto label 2026-05-19

- Order Core hiện nhận trạng thái mới từ ba điểm: cron `scheduled()`, sau `importOrdersV2()` và route backfill/manual `POST /api/orders/status/sync`. Mọi raw status đều phải qua `mapMarketplaceOrderStatus()` trước khi ra `fulfillment_status_core`, `display_status_vi`, `label_eligible`, `label_status`, `terminal_status`.
- Shopee API shops `chihuy1984`, `chihuy2309`, `phambich2312` polling bằng Shopee Open Platform; Lazada `kinhdoanhonlinegiasoc@gmail.com` polling bằng Lazada API. Shopee no-API `khogiadungcona` và TikTok/manual dùng Seller Center/local helper fallback, không được gắn nhãn API.
- Trạng thái realtime ghi diagnostic ở `orders_v2`: `last_status_sync_at`, `last_status_sync_status`, `last_status_sync_error`, `status_source`, `status_changed_at`, `status_touched_24h`, `status_changed_count`, `next_retry_at`; read model trả lại các field này trong `order_status_detail.automation`.
- Shopee Seller Center detail fallback dùng route `/api/orders/shopee-seller-detail/eligible|queue|backfill|diagnostic` và local parser `parser_chitiet.py` qua action `sync_detail`/`sync_finance`. Chỉ có `order_sn` thì phải resolve URL bằng Warehouse field hoặc Seller Center search; không tự dựng `/portal/sale/order/<order_sn>`.
- Field detail Shopee lưu ở `orders_v2`: `seller_center_detail_id`, `seller_center_detail_url`, `seller_order_detail_id`, `source_url`, `raw_detail_url`, `detail_url_source`, `detail_url_verified_at`. Nguồn browser fallback luôn là `shopee_seller_center_detail`, không phải Shopee API.
- Payment/finance từ Seller Center detail chỉ ghi khi parser thấy phần thanh toán. Nếu thiếu phần này thì `actual_income` giữ `NULL` hoặc confirmed cũ, route ghi diagnostic `finance_detail_missing`/`needs_payment_section` và không tạo doanh thu giả.
- Auto label dùng `POST /api/label/backfill-eligible` / `POST /api/label/retry-failed` và `backfillEligibleLabels()`. Shopee/Lazada API dùng Worker/Open Platform document route; Shopee no-API `khogiadungcona` và TikTok `0909128999` queue `retry_label` để local Chrome runner gọi `taitem.py` bằng profile map chuẩn.
- Legacy `POST /api/labels/refresh/*` vẫn trả `410`; route chuẩn lưu tem là `POST /api/label/:orderId/refresh` cho một đơn và `/api/label/backfill-eligible` cho batch eligible. Không gọi create/ship/arrange, không đổi trạng thái đơn trên sàn và không sync Payment live.

#### Cập nhật Order Status Core phase 2 2026-05-19

- Order status đi theo luồng chuẩn: marketplace/import raw status -> `mapMarketplaceOrderStatus()` hoặc `normalizeImportedWorkflowStatus()` -> `orders_v2.oms_status/shipping_status/order_type` -> `normalizeOrderReadModel()` -> OMS/Dashboard/Export/Chat.
- Core chính: `apps/worker-api/src/core/orders/status-core.js` với `normalizeOrderStatusCore()` và `mapMarketplaceOrderStatus()`; read model chính: `apps/worker-api/src/core/orders/read-core.js` với `normalizeOrderReadModel()` và `buildOrderLabelState()`.
- `/api/orders`, `/api/orders/changes`, `/api/core/orders/:orderId`, `/api/core/orders/by-conversation/:conversationId`, Dashboard summary và Export đều trả/đọc `raw_platform_status`, `order_status_core`, `fulfillment_status_core`, `display_status_vi`, `terminal_status`, `label_eligible`, `label_status`, `label_reason`, `label_download_mode`, `label_download_supported`, `label_download_source`, `label_download_reason`, `label_download_read_only`, `label_download_requires_manual`.
- Display status chuẩn: `Chờ xử lý`, `Đã xử lý / sẵn sàng giao`, `Chờ lấy hàng`, `Đang giao`, `Đã giao`, `Đã hủy`, `Hoàn / trả`, `Giao thất bại`, `Lỗi / cần kiểm tra`. Unknown raw status không đoán, trả `Lỗi / cần kiểm tra` và `label_eligible=false`.
- 45 đơn `order_type=return` nhưng `COMPLETED/COMPLETED` được xử lý runtime bằng read model: `order_status_core=RETURN`, `display_status_vi=Hoàn / trả`. Không backfill thật trong phase này, touched `0`.
- OMS frontend, Dashboard order analytics và Chat order-link không còn tự map raw status. Frontend chỉ format từ `display_status_vi/order_status_core/fulfillment_status_core`; `status_raw` chỉ giữ làm dữ liệu gốc nếu backend cần trace.
- `marketplace_shop_capability_core` là nguồn chuẩn capability tải tem: Shopee API đủ token live/shop id -> `api_document_generation_then_download`; Shopee no-API `khogiadungcona` và TikTok `0909128999` -> `local_chrome_retry_label`; Lazada API đủ token live/shop id -> `api_print_awb_read_only`; profile chưa map -> `manual_required`; sàn khác -> `not_supported`.
- Route label thống nhất: `GET /api/labels/status` để đọc, `POST /api/label/:orderId/refresh` để dry-run hoặc tải thủ công một đơn khi `label_status=eligible` và capability read-only cho phép. `POST /api/labels/refresh/*` là legacy 410 và không chạy logic cũ.
- Auto tải tem thật/hàng loạt đã bật có kiểm soát qua `backfillEligibleLabels()` và `POST /api/label/backfill-eligible`; `bulk-oms-status`, webhook marketplace, import/status sync và cron chỉ gọi route chuẩn read-only theo eligibility/batch nhỏ, không tạo job legacy `refresh_label` và không quét toàn bộ đơn mỗi cron.
- Production version: Worker chính `badcbe4b-700f-4348-8af3-a6eed8babe8a`, static UI `fd77a0a3-e5b2-4bdb-a9ed-b691bf6563bd`; OMS production đã kiểm bằng Chrome profile ShopHuyVan ở desktop/tablet/mobile, sample Shopee/TikTok/Lazada/manual/return đọc đúng Core status.

#### Cập nhật TikTok Seller Center detail finance 2026-05-19

- TikTok trong hệ thống hiện là fallback Seller Center detail/import/manual, chưa gắn nhãn API order chính thức.
- URL detail chuẩn: `https://seller-vn.tiktok.com/order/detail?order_no=<ORDER_NO>&shop_region=VN`; parser phải kiểm `order_no` trên URL khớp mã đơn trên trang trước khi ghi Warehouse.
- `Tổng cộng` là `gross_revenue` / Tổng doanh thu báo cáo / Người mua thanh toán; `Tổng các mặt hàng sau khi giảm giá` hoặc `Tổng (các) mặt hàng sau khi giảm giá` là `product_revenue_after_shop_discount` / Tiền sản phẩm sau KM shop; `Phí vận chuyển sau khi giảm giá` là `buyer_shipping_paid`; `Số tiền bạn kiếm được` nếu có là Thực nhận ví.
- Nếu trang detail đang thu gọn, parser được bấm `Hiển thị chi tiết` trong khối thanh toán để mở các dòng tiền; đây là thao tác đọc dữ liệu, không phải marketplace write/action.
- Nếu chưa có Thực nhận ví, `actual_income=NULL`, `profit_basis` của TikTok là Tiền sản phẩm sau KM shop, `estimated_income` giữ số dùng tính lãi tạm, `profit_status=estimated_pending_settlement`; phí vận chuyển người mua trả chỉ đối soát doanh thu, không đưa vào lãi tạm tính nếu chưa có settlement/shipping_net.
- Read path Core: Seller Center detail -> `order_fee_details.raw_data.tiktok_seller_center_detail` -> `finance-taxonomy-core` -> `order_analytics` -> OMS/Profit/Dashboard/Export. UI/Export chỉ đổi label tiếng Việt, không đổi tên field Warehouse.
- Backfill path: local parser/runner lấy detail read-only, POST `/api/orders/tiktok-seller-detail/backfill`, route upsert `order_fee_details`, cập nhật metadata `orders_v2.source_detail=tiktok_seller_center_detail`, rebuild analytics không sync Payment live.
- Eligibility batch tối đa 20 đơn: đơn TikTok mới import, thiếu finance detail/revenue components, thiếu actual_income, pending settlement, status mới chuyển giao/hoàn tất, confidence estimated hoặc source manual/import chưa đủ. Không đọc lại đơn đã confirmed và còn mới.
- Guard 2026-05-19: `finance-taxonomy-core` bỏ qua escrow/settlement ước tính cũ nếu `tiktok_seller_center_detail.actual_income_available=false`; `backfill` giữ lại actual confirmed cũ thay vì ghi `NULL` ngược.

#### Cập nhật taxonomy phí/doanh thu/lãi 2026-05-19

- Core Finance dùng chung tên gọi cho OMS/Profit/Dashboard/Export: giá niêm yết, giảm giá shop, người mua thanh toán, voucher sàn, phí sàn, thuế/khấu trừ, phí ngoài sàn/ADS, giá vốn, settlement, lãi thực.
- `marketplace_fee_total` chỉ là khoản sàn thu; không nhận `shop_discount`, voucher shop hoặc seller discount.
- `finance_fee_core.components` chỉ chứa phí/thuế/khấu trừ; `discount_components` chứa `Giảm giá của shop`, `Sàn tài trợ / Voucher sàn`, `Combo / khuyến mại khác`.
- Nếu nguồn lãi là `buyer_paid`, công thức không trừ `shop_discount` lần nữa. Nếu nguồn lãi là `actual_income`, công thức không trừ lại phí/voucher đã net trong settlement.
- Các UI/export gom nhiều nhóm dùng nhãn `Tổng khấu trừ`, không dùng `Tổng Phí Sàn`.
- OMS popup phí có state pinned theo order, click outside/ESC đóng, re-render giữ popup nếu order còn và tự đóng khi order biến mất.
- `%` phí/khấu trừ mặc định tính trên `Người mua thanh toán`; không đủ basis thì hiển thị `—`.
- Lượt này không rebuild Payment live và không gọi sync Payment live.
- Production deploy: Worker chính `cc96348c-ebcb-441a-852e-03be377435eb`, static UI `1e47c9f4-14ab-48bc-9c16-406d42296b02`; Finance Core rebuild với `sync_payment=false`.

#### Cập nhật Core route mở Chat từ OMS 2026-05-19

- Route đọc mới của Worker chính: `GET /api/core/orders/:orderId/chat-target`.
- Core nằm ở `apps/worker-api/src/core/shared-data/order-chat-target-core.js`, đọc `getCoreOrder()` và `getCoreShopSummary()` để trả một `chat_target` thống nhất cho OMS.
- `chat_target` gồm `order_id`, `platform/channel`, `shop_id`, `shop_display_name`, `customer_id`, `shop_chat_mode`, `send_capability`, `sync_capability`, `open_chat_allowed`, `conversation_resolution` và `reason`.
- OMS chỉ dùng route này để mở `chat-cskh.html` bằng context đơn hàng; không gọi `/api/chat/resolve-order-conversation` và không dùng bảng Chat legacy.
- Conversation thật vẫn thuộc Chat Worker `/api/chat/conversations`; Chat UI mới tự tìm bằng `shop_id + customer_id`, nếu không thấy thì vẫn đọc Order/Product Core theo `order_id`.
- Shopee có Chat API/bridge được mở Chat mới; Shopee chưa bật Chat API, Lazada, TikTok và manual/import trả reason rõ để UI không ẩn nút im lặng.

#### Cập nhật Product Core cho Chat mới 2026-05-19

Hotfix này bổ sung lại tab `Sản phẩm` cho Chat/CSKH mới nhưng vẫn giữ nguyên ranh giới Core: Chat Worker quản hội thoại/tin nhắn, Worker chính quản Shop/Product/Order/Finance Core.

- Route đọc mới của Worker chính: `GET /api/core/products/search` trong `apps/worker-api/src/routes/core-data/index.js`, đọc `searchCoreProducts()` tại `apps/worker-api/src/core/shared-data/core-data-core.js`.
- Search gom ba nguồn theo thứ tự Core: Product Master `products`, mapping shop/sàn `product_variations`, rồi Product Knowledge `marketplace_product_knowledge`; kết quả chuẩn hóa thành `sku`, `name`, `image_url`, `price`, `stock`, `platform_product_id`, `platform_variation_id`, `source`, `confidence`, `badge`, `updated_at`.
- `GET /api/core/products/by-sku/:sku` vẫn là route kiểm SKU chính trước khi gửi card; Chat Worker không tin dữ liệu frontend nếu Product Core không xác nhận.
- Order context -> product context đi qua `GET /api/core/orders/by-conversation/:conversationId`; `normalizeOrderItem()` trả thêm `platform_product_id`, `platform_variation_id`, `platform`, `shop`, `shop_id` từ Product Master/variation để tab `Sản phẩm` ưu tiên sản phẩm trong đơn.
- Product card không đi qua Worker chính `/api/chat/*`. Route gửi nằm ở Chat Worker `POST /api/chat/product-cards/send`, sau đó bridge nội bộ mới gọi `POST /api/internal/chat-bridge/shopee/messages/product-card`.
- Shopee bridge product card dùng SellerChat `send_message` với thử `message_type=item` rồi `message_type=product`; `dry_run=true` chỉ trả payload/attempts và không gửi live.
- Lazada/TikTok/manual chưa có Chat/Product Card API trong hệ thống thì Core vẫn cho xem sản phẩm, nhưng action gửi card disabled/unsupported với reason rõ. Không fallback gửi text nếu người dùng chọn product card.
- Các module legacy `fe-chat-marketplace` và `worker-chat-marketplace` không được restore; mọi ghi chú cũ về product catalog/advisory legacy chỉ còn giá trị tham khảo lịch sử.
- Deploy/verify hotfix: Worker chính `3a8ad03b-a557-4d0c-a149-d60445665e2f`, Chat Worker `76fc53b2-e0df-4c8d-9f2b-d1e974a8c42b`, static UI `54d8476a-bf9e-4a45-8a6e-49520110f49e`.
- Production checks pass: `/api/core/products/search?q=HV999K241300S&platform=shopee` trả sản phẩm có `platform_product_id=24066761868`; `POST /api/chat/product-cards/send` với `dry_run=true` trả `sent_to_platform=false`; manual shop trả `manual_send_required`.
- Browser production pass desktop/tablet/mobile bằng profile `E:\codex-chrome-profiles\shophuyvan-test`; Network không có `fe-chat-marketplace` và không gọi Worker chính `/api/chat/context` hoặc `/api/chat/conversations`.

#### Cập nhật xóa/cắt Chat legacy 2026-05-19

Lượt này chỉ cắt Chat legacy; các Core Shop/Product/Order/Finance giữ nguyên vai trò nguồn chuẩn.

- Frontend cũ `chat-marketplace.html`, `chat-marketplace-page.js`, `fe-chat-marketplace-loader.js` và toàn bộ `fe-chat-marketplace/*` đã xóa khỏi runtime. Không còn trang production nào được phép load `fe-chat-marketplace`.
- Link dashboard/profit/reviews/Zalo/landing và service worker đã chuyển sang `chat-cskh.html`; OMS đã bỏ nút/caller legacy mở `/api/chat/resolve-order-conversation`.
- Chat mới vẫn dùng Chat Worker riêng cho conversation/message qua `/api/chat/*` trên domain `shophuyvan-chat-api`; đây không phải `/api/chat/*` legacy của Worker chính.
- Worker chính giữ `/api/chat/*` cũ ở trạng thái 410 `legacy_chat_route_disabled`, không mutate dữ liệu và không fallback logic cũ.
- Worker chính chỉ giữ bridge nội bộ Chat mới ở `/api/internal/chat-bridge/shopee/sync` và `/api/internal/chat-bridge/shopee/messages/send`; bridge này không ghi bảng Chat legacy và không enrich order/product/finance riêng.
- `/api/internal/chat-bridge/shopee/conversations*` trả 410 `legacy_bridge_read_disabled` vì list/messages phải đi qua Chat Worker/Core mới.
- Product knowledge sync đã chuyển sang `core/products/product-knowledge-core.js`; API sync Product không còn import `routes/worker-chat-marketplace`.
- Đã xóa backend legacy `routes/worker-chat-marketplace/*` và `core/chat/*`; helper đi vòng Core không còn runtime.
- Auth/disconnect Lazada Chat legacy đã bị disable 410: `legacy_chat_auth_disabled` và `legacy_chat_disconnect_disabled`.

Các ghi chú lịch sử phía dưới về việc "giữ legacy vì còn caller" chỉ còn giá trị tham khảo trước cleanup này.

Deploy/verify production của lượt này:

- Worker chính `huyvan-worker-api`: `04e42159-a24d-49e9-9e6e-eaea13b7c59b`.
- Static UI `shophuyvan-analytics`: `8c3807de-197a-4daa-81e1-3eb1ac697990`.
- `/api/core/shops` pass cho Shopee API/manual, Lazada API và TikTok manual/reference; TikTok `0909128999` vẫn `manual_reference/manual_import`, không bị gắn API giả.
- `/api/core/products/by-sku/HV999K241300S` pass HTTP 200; Chat order-link gọi `/api/core/orders/by-conversation/*` từ production UI và trả dữ liệu đơn Core khi hội thoại có order id.
- Finance Core `2026-05-18` pass `status=ok`; duplicate exact `order_items` production bằng truy vấn D1 read-only còn `0`.

#### Cập nhật tổng vệ sinh runtime đọc dữ liệu 2026-05-19

Lượt này khóa lại các runtime đọc dữ liệu, không tạo source mới và không làm lại các Core đã pass.

Deploy/verify production:

- Worker chính: `5758ca3f-b27d-4c73-bfc1-bbd1885e21f0`; static UI: `697c6142-e9c4-465f-8beb-12b5923616d9`.
- Finance Core ngày `2026-05-18` rebuild với `sync_payment=false`, kết quả `status=ok`, `orders=68`, `gross_revenue=7.624.224đ`.
- Dashboard cùng ngày đọc `order_finance_core`, không quay lại số legacy `13.994.100đ`.
- Export sample ngày `2026-05-18` có `finance_source/finance_confidence`; TikTok order `584090485281163170` đọc `order_analytics` với confidence `estimated`.
- Auto scan diagnostic: Shopee/Lazada API shop hiện `API`; `khogiadungcona` và TikTok `0909128999` hiện `Manual/manual_reference`.
- Browser profile `E:\codex-chrome-profiles\shophuyvan-test` pass desktop/tablet/mobile cho Profit Dashboard sau khi cắt loader Chat legacy.

- Chat mới: `chat-cskh.html` đọc conversation từ Chat Worker, còn Shop/Product/Order/Finance đọc Worker chính qua `/api/core/*`. `order-link.js` tiếp tục gọi `/api/core/orders/by-conversation/*`.
- Chat legacy Worker chính: `/api/chat/context`, display-card enrich và resolver không còn runtime; `/api/chat/*` trả 410 `legacy_chat_route_disabled`.
- OMS: `/api/orders` vẫn là public wrapper cho list/detail nhưng row trả ra phải qua Order Core read model, `order_status_core` và fee core. UI OMS không được tự quyết định loại/trạng thái đơn từ raw text nếu response đã có core fields.
- Dashboard/Profit: tổng KPI, shop breakdown, profit/revenue by day và top chart đọc Finance Core/`order_analytics`. Không trộn tổng Finance Core với breakdown `orders_v2`; khi Core stale phải trả marker stale.
- Export: order/item metadata đọc `orders_v2/order_items`, số tài chính đọc `order_analytics` và bắt buộc có `finance_source`, `finance_confidence`. Fallback legacy chỉ được xuất với marker rõ.
- Product: Product Master vẫn là `products/product_variations`; Chat/OMS chỉ được enrich product từ nguồn này hoặc từ item snapshot của đơn, không tạo mapping product riêng.
- Auto scan diagnostic: mode/capability đọc `marketplace_shop_capability_core` và source metadata; shop không API không được hiện API, TikTok `0909128999` giữ manual/reference nếu chưa có API order/token.

Legacy đã cắt khỏi runtime lượt này:

- `profit-dashboard.html` không còn nạp `fe-chat-marketplace-loader.js`; Chat legacy chỉ còn ở trang Chat riêng và các route có caller thực tế.
- Shop public display helper chặn raw Shopee/Lazada ID và `Shopee <id>` khi có hoặc chưa có tên Core hợp lệ; TikTok manual label không bị xóa nhầm.

Legacy còn giữ:

- `chat-marketplace.html`, `fe-chat-marketplace/*`, `worker-chat-marketplace/*`, `core/chat/*`: đã xóa. `/api/chat/*` Worker chính trả 410; `/api/chat/*` Chat Worker riêng là hệ mới.
- `recalcCost()` và Income routes: còn write-path/source-acquisition/readback, không phải runtime báo cáo thay Finance Core.
- Route 410 `/api/orders/archive-old` và `/api/fix-shop-names`: giữ để caller cũ nhận lỗi explicit thay vì mutate dữ liệu legacy.

#### Cập nhật Shop Profile Core 2026-05-18

- Endpoint Shopee Open Platform đã xác minh bằng Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`: `GET /api/v2/shop/get_shop_info` trong module `Shop`, API name `v2.shop.get_shop_info`. Endpoint bổ sung để lấy logo/mô tả: `GET /api/v2/shop/get_profile`, API name `v2.shop.get_profile`.
- Field dùng làm tên hiển thị chuẩn: `shop_name`. `get_shop_info` trả `shop_name`, `region`, `status`; `get_profile` trả `response.shop_name`, `response.shop_logo`, `response.description`.
- Snapshot Shop Core mới: `shop_core_profiles`, khóa `(platform, shop_id)`, lưu `shop_display_name`, `shop_name_source`, `shop_profile_source`, `source`, `confidence`, `shop_logo`, `region`, `status`, `raw_profile`, `updated_at`.
- Route sync đọc an toàn: `GET /api/shops/shopee-profile-sync?shop_id=<api_shop_id>` hoặc `?shop=<alias>`. Route này chỉ gọi endpoint Shop đọc, không gọi endpoint ghi và không gửi tin live.
- `/api/core/shops` và `/api/core/shops/:shopId/summary` enrich từ `shop_core_profiles`. UI phải dùng `shop_display_name`; nếu thiếu tên thật thì hiện `Shop chưa đồng bộ tên`, không dùng raw numeric shop id làm tên chính.
- Guard runtime mới bỏ qua mọi tên dạng raw numeric, `Shopee <id>` hoặc trùng `api_shop_id`; những giá trị này chỉ còn là technical id để query/sync, không làm display name.
- Bản đồ Warehouse chi tiết của lượt này: `docs/features/core-warehouse.md`.
- Nguyên nhân cũ của `Shopee · 170044686` và `Shopee · 166563639`: Chat Worker chỉ có `chat_conversations.shop_id`, còn Shop Core chưa trả `shop_display_name`; route snapshot cũ cũng hiểu query `shop_id` là khóa nội bộ `shops.id` nên không sync được theo `api_shop_id`.
- Production 2026-05-18 đã sync Shop API chính thức:
  - `170044686`: `shop_display_name=GIA DỤNG HUY VÂN`, `shop_name_source=shopee_shop_api`, `source=API`, `confidence=confirmed`, `status=NORMAL`, `region=VN`.
  - `166563639`: `shop_display_name=shophuyvan.vn`, `shop_name_source=shopee_shop_api`, `source=API`, `confidence=confirmed`, `status=NORMAL`, `region=VN`.
- Deploy liên quan lượt Shop Profile: Worker chính `huyvan-worker-api` version `d8e7ae88-a31e-4e2c-8b71-3a95bb4872b3`, Chat Worker `shophuyvan-chat-api` version `ff2d5b00-9bdb-4f6e-be0f-9825a95875af`, static UI `shophuyvan-analytics` version `06d47676-37f9-4a24-a704-646f67e683ae`.

#### Cập nhật Finance Warehouse/Core 2026-05-18

- Shop Warehouse giữ nguyên trạng thái pass; Product Warehouse đã có Product Master và không refactor trong lượt này.
- Finance Core nguồn chuẩn hiện nằm ở `order_analytics` + `order_fee_details` + `marketplace_order_finance_daily_snapshots`, đọc qua `loadOrderFinanceCore()` trong `apps/worker-api/src/core/orders/finance-core.js`.
- Finance snapshot ghi marker công thức trong `source_json`: `calc_version=finance-core-revenue-basis-max-v20260518`, row đầy đủ có `source_marker=order_analytics.finance_core`.
- `loadOrderFinanceCore()` phải kiểm stale trước khi coi snapshot hợp lệ: thiếu `calc_version`, version cũ, row do payment-sync partial, orphan row, thiếu row so với `orders_v2` normal hoặc `order_analytics.revenue` lệch công thức `max(orders_v2.revenue, sum(order_items.revenue_line), marketplace finance revenue basis)` đều trả `status=stale`.
- `rebuildOrderAnalytics()` phải dọn row `order_analytics` cũ không còn khớp `orders_v2.order_type='normal'` trong phạm vi rebuild, tránh đơn đã chuyển hủy/hoàn tiếp tục nằm trong snapshot tài chính.
- Khi Finance Core stale, API phải trả `snapshot_health.stale_reasons` và `action=rebuild_order_analytics_without_live_payment_sync`; không được silently dùng số bẩn cho KPI.
- `/api/profit-by-day` trước đây tự gom `orders_v2` + return ledger; sau sửa chỉ đọc `loadOrderFinanceCore().by_day`.
- `/api/revenue-by-day` trước đây đọc `orders_v2.revenue`; sau sửa đọc `gross_revenue` từ `order_analytics` qua Finance Core.
- `/api/dashboard` trước đây trả tổng doanh thu/lãi từ SQL riêng trên `orders_v2`; sau sửa trả thêm `order_finance_core` và lấy doanh thu/lãi chính từ `order_finance_core.summary`, còn fee bucket đọc `dashboard_finance_fee_core`.
- `/api/dashboard.shop_breakdown` phải dùng cùng `order_finance_core.by_shop` cho doanh thu theo shop khi `status=ok`; `orders_v2` chỉ còn là dòng tham chiếu `shop_import_revenue` và đếm trạng thái. Nếu Finance Core stale, Dashboard không được trộn tổng Core với breakdown `orders_v2`.
- `/api/top-sku`, `/api/top-product`, `/api/top-shop`, `/api/top-platform`, `/api/top-sku-full` trước đây dùng `orders_v2.profit_real`; sau sửa đọc `order_analytics.net_profit` và phân bổ item theo tỷ lệ doanh thu dòng.
- `/api/export-orders` trước đây tự phân bổ fee/profit từ các cột legacy `orders_v2.fee_*`; sau sửa đọc `order_analytics`, xuất thêm `finance_source`, `finance_confidence`, `finance_income_source`.
- `/api/income/*` giữ lại vì là đường lấy/đối soát nguồn Payment/Finance/payout/report, không phải báo cáo lịch sử thay Finance Core.
- Deploy/verify: Worker chính `3605a561-cb25-41eb-be05-25234e1a961b`, static UI `c5da67a2-c3f4-4e9b-8fed-93515743d3a0`; production API Finance/Profit/Dashboard/Export HTTP 200; Chrome profile `E:\codex-chrome-profiles\shophuyvan-test` pass desktop/tablet/mobile.
- Deploy guard chống stale snapshot: Worker chính `a5dcbf28-189f-4bf4-8c38-ddfe7477dbe6`; rebuild production ngày `2026-05-18` không sync Payment live, kết quả `67` đơn hợp lệ, `4` đơn hủy, `deleted_stale=1`, Finance Core và Dashboard cùng trả `7.514.224đ`.

#### Cập nhật Order Warehouse/Core 2026-05-19

- Shop Warehouse giữ trạng thái pass; Product Warehouse đã có Product Master; Finance Warehouse/Core đã có `calc_version` snapshot guard. Lượt này chỉ cleanup Order runtime.
- Order Warehouse/Core nguồn chuẩn hiện có: `orders_v2`, `order_items`, `order_fee_details`; khi cần số tài chính chuẩn thì đọc `order_analytics` qua Finance Core.
- Read helper mới: `apps/worker-api/src/core/orders/read-core.js`, gom `platform_order_id`, `shop_id`, `buyer_name`, `buyer_user_id`, `status_raw`, `status_label_vi`, `status_kind`, `status_parent`, `order_status_core`, `order_type`, `source`, `confidence`, `badge`, `updated_at`, `raw_source`.
- `/api/core/orders/:orderId` và `/api/core/orders/by-conversation/:conversationId` dùng lại helper Order read-core trong `core-data-core`, nên Chat mới và các consumer core không tự map status/source riêng.
- `/api/orders` vẫn là runtime chính của OMS order list/detail, nhưng sau cleanup mỗi row được normalize qua `normalizeOrderListRowForCore()` rồi mới trả về UI. Route này vẫn đọc Warehouse tables, không tạo nguồn order thứ hai.
- `/api/orders/changes` cũng trả row có metadata Order Core để tab notification/API không tự hiểu trạng thái từ raw text.
- Dashboard order/status không đổi code vì đã đọc `orders_v2` + `order_status_core`; Finance guard vẫn giữ nguyên cho doanh thu/lãi.
- Export order không đổi code vì metadata order lấy từ `orders_v2/order_items`, còn số tài chính đọc `order_analytics` và có `finance_source/confidence`.
- Chat dùng hướng mới: `apps/fe/js/dashboard/chat/order-link.js` đọc `/api/core/orders/by-conversation/*`; không refactor legacy `worker-chat-marketplace` trong lượt này.
- Legacy Order đã cắt khỏi runtime: `POST /api/orders/archive-old` và `GET /api/fix-shop-names` nay trả `410`, không còn mutate `orders_v2`.
- Legacy còn lại chưa xoá: `POST /api/orders/bulk-delete` vì là tool bảo trì xoá đơn lỗi có chủ đích; `GET /api/orders/debug-status` vì read-only audit; `recalcCost()` vì còn write-path bảo trì cost/profit.

#### Cập nhật duplicate order_items legacy 2026-05-19

- `order_items` không có unique constraint legacy nên cleanup không tạo migration khóa cứng khi dữ liệu cũ chưa được rule hóa toàn bộ.
- Canonical key vận hành: `platform` từ `orders_v2` + `order_id` + `sku` + `variation_name` + `product_name` + `image_url` + `qty` + `revenue_line` + `cost_real` + `cost_invoice` + `original_price` + `sale_price` + `current_price` + `price_source` + `reservation_id`.
- Guard chống tái phát: `cleanupDuplicateOrderItemsForOrders()` trong `apps/worker-api/src/routes/orders/order-items-dedupe.js`, gọi bởi `importOrdersV2()` sau khi ghi item. Nếu dedupe lỗi thì import trả lỗi, không báo thành công giả.
- Cleanup legacy production: backup `18` row vào `order_items_dedupe_backup_20260519`, xóa `18` row duplicate exact, exact duplicate count sau cleanup là `0`.
- Các nhóm cùng SKU nhưng khác identity/amount còn giữ lại; không merge nếu chưa có rule chứng minh là duplicate thật. Nhóm mẫu giữ lại: `2605102FQYD1TW` / `DAYVOISENTOTK231`.
- Sau cleanup đã rebuild Finance/Core range `2026-05-02..2026-05-13` với `sync_payment=false`. Product/Top SKU/Export đọc lại từ `order_items` và `order_analytics`, không vá UI riêng.

#### Cập nhật Order auto scan 2026-05-19

- Cron/scheduled handler của Worker chính ở `apps/worker-api/src/index.js`; `wrangler.toml` deploy cron `*/5 * * * *` và `0 0 * * *`.
- Auto scan order theo capability:
  - Shopee/Lazada có API: `/api/orders/sync-api-orders` và `/api/orders/sync-api-statuses` gọi API chính thức theo batch nhẹ, rồi upsert `orders_v2`, `order_items`, `order_fee_details` nếu có.
  - Shopee không API: không gọi API giả; chỉ nhận browser/import/manual có log qua `importOrdersV2()` và ghi source `browser_sync`, `import_file_sync` hoặc `manual_reference`.
  - TikTok: chưa có order API/token chính thức trong hệ thống; dữ liệu hiện là fallback local helper/import/manual vào Order Warehouse, không được gắn nhãn `đồng bộ API`.
- `marketplace_shop_capability_core` trả thêm `order_sync_mode`, `order_sync_mode_label`, `order_sync_source_label`, `last_order_source_at`, `last_order_source_orders_7d`, `last_order_source_touched_24h`. UI phải đọc các field này, không tự đoán từ tên sàn.
- Runner diagnostic đi cùng capability: `order_runner_type`, `order_runner_name`, `order_runner_schedule`, `order_runner_running_source`, `order_runner_status_label`. Shopee/Lazada API dùng Worker cron; TikTok/manual/import/browser dùng local helper health và phải hiện `Chưa có runner tự động` nếu helper/report_worker không chạy.
- Local `report_worker` là `run_report_jobs.py --watch`, chỉ nhận job report pending từ `/api/jobs` rồi import vào Order Warehouse; không phải TikTok API giả và không tự sync Payment.
- `modules/api-sync/sync-diagnostics.js` có `recordImportedOrderSyncDiagnostics()` để luồng import/fallback cập nhật `shops.last_order_sync_*`, tránh trạng thái shop không API bị im lặng dù có đơn mới.
- Cron status Shopee nền tắt `fetch_fees` và `fetch_tracking`; không sync Payment live trong lượt nền, không làm yếu Finance snapshot guard.
- Finance stale guard vẫn dựa vào chênh giữa `orders_v2` normal và `order_analytics`; ngày `2026-05-18` thiếu row TikTok `584090485281163170` nên phải rebuild `order_analytics` bằng core hiện tại, không fake số.

#### Phạm vi lượt này

- Ưu tiên Shopee.
- Không tạo hệ sản phẩm hoặc đơn hàng riêng cho Chat.
- Không fake API data: shop có API đọc API/snapshot; shop chưa API đọc import/manual/cost setting và phải hiện badge rõ.
- Mục tiêu bước đầu là endpoint đọc chung để Chat/OMS/Product/Profit có cùng nguồn tra cứu.

#### Hiện trạng sau audit Warehouse 2026-05-18

| Nhóm dữ liệu | Nguồn D1 hiện có | Core/helper hiện có | Endpoint đang đọc | Rủi ro lệch |
|---|---|---|---|---|
| Shop/store/platform | `shops`, `shop_core_profiles` | `shop-capability-core`, `shopee-profile-core`, Chat Worker `shop-display-core` | `/api/core/shops`, `/api/core/shops/:shopId/summary`, `/api/chat/conversations` trên Chat Worker | Shop display đã qua Warehouse; frontend Chat legacy đã xóa. |
| Order sync/status/detail | `orders_v2`, `order_items`, `order_fee_details` | `order_status_core`, `order_transport_core`, `fee-phase1-core`, `read-core`, `core-data-core` | `/api/orders`, `/api/core/orders/:orderId`, `/api/core/orders/by-conversation/:conversationId` | Order Core có; OMS vẫn dùng route public `/api/orders` nhưng row đã qua `normalizeOrderListRowForCore()`, route chỉ đọc Warehouse tables và core status/fee. |
| Product/SKU/stock/price | `products`, `product_variations`, `marketplace_product_catalog_snapshots`, `marketplace_product_shop_catalog_state` | `product_catalog_core`, `sku_identity_core`, `inventory_stock_core` | `/api/products`, `/api/core/products/by-sku/:sku`, `/api/products/catalog-overview` | Product Master là Warehouse nguồn chính; Product page đọc route Product Master trực tiếp, không làm lại trong lượt này. |
| Finance/fee | `order_fee_details`, `orders_v2`, `order_analytics`, `marketplace_order_finance_daily_snapshots`, cost settings | `fee-phase1-core`, `order_finance_core`, `dashboard_finance_fee_core`, `calcProfit` wrapper gọi core | `/api/orders`, `/api/order-analytics/finance-core`, `/api/dashboard`, `/api/profit-by-day`, `/api/revenue-by-day`, `/api/export-orders`, `/api/income` | Profit/Dashboard/Export read-path đã chuyển về Finance Core; Income còn giữ source-acquisition/readback. |
| Chat order card/shop panel | `chat_conversations`, `chat_messages` trong Chat Worker; Worker chính đọc Order/Product Core | Chat Worker capability/display core; UI mới `order-link.js` | `/api/chat/conversations`, `/api/chat/conversations/:id/messages` trên Chat Worker, `/api/core/orders/by-conversation/*` trên Worker chính | UI mới đọc Order/Product/Shop Core; legacy frontend/backend đã xóa hoặc 410. |
| OMS order detail | `orders_v2`, `order_items`, `order_fee_details` | `status-workflow`, `fee-phase1-core`, `order_transport_core` | `/api/orders` | Đã đọc core phí/status; chưa đổi sang `/api/core/*` vì `/api/orders` là runtime chính. |
| Dashboard/Profit/Product | `orders_v2`, `order_items`, `products`, `product_variations`, `order_fee_details`, snapshots | dashboard routes, Product Master route, order analytics finance core | `/api/dashboard`, `/api/products`, `/api/order-analytics/*` | Có core nguồn, còn formatter UI và route chuyên biệt cần gom dần. |

#### Endpoint đọc chung đã thêm

Worker chính `huyvan-worker-api` có route đọc an toàn. Deploy mới nhất đã ghi trong phần Shop Profile ở đầu file; không deploy Worker trong lượt audit/cleanup display legacy này.

| Endpoint | Nguồn đọc | Mục đích |
|---|---|---|
| `GET /api/core/health` | route core | Kiểm route đọc chung đang bật. |
| `GET /api/core/shops?platform=shopee` | `shops` + count từ `orders_v2`, `product_variations`, `marketplace_product_catalog_snapshots`, `order_fee_details` | Trả Shop Core gồm capability API/chat/order/product/finance. |
| `GET /api/core/shops/:shopId/summary` | Shop Core | Trả một shop để Chat/OMS dùng cùng capability. |
| `GET /api/core/orders/:orderId` | `orders_v2`, `order_items`, `order_fee_details`, `products`, `product_variations` | Trả Order Core có `status_label_vi`, items, amounts, finance field có metadata nguồn. |
| `GET /api/core/orders/by-conversation/:conversationId` | Order Core + Shop Core | Nối Chat conversation với đơn thật bằng mã đơn hoặc buyer identity, không gọi API sàn trực tiếp. |
| `GET /api/core/products/by-sku/:sku` | `products`, `product_variations` | Trả Product Master Core theo SKU, ưu tiên `products` và enrich snapshot sàn. |

#### Contract badge nguồn dữ liệu

Mọi response core trả `badge` ở một trong các giá trị:

- `API`: dữ liệu đến từ API/snapshot đã xác nhận.
- `Snapshot`: dữ liệu đọc từ D1 snapshot/core.
- `Fallback`: dữ liệu import/manual/cost setting.
- `Estimated`: dữ liệu ước tính có kiểm soát.
- `Missing`: thiếu dữ liệu, UI không tự đoán.

Shop chưa API phải hiển thị `Shop chưa có API`, `Dữ liệu tham chiếu`, `Manual import` hoặc `Cost setting`.

#### Chỗ frontend còn tự format/tự map riêng

- Chat UI mới vẫn format tiền và badge ở frontend, nhưng không tự tính fee/profit/status; status/amount/source lấy từ `/api/core/*`.
- OMS frontend vẫn render nhiều trạng thái từ `/api/orders`; backend `/api/orders` đã dùng `order_status_core` và `fee-phase1-core`.
- Product page đọc `/api/products`, đây là route Product Master trên bảng `products/product_variations`; không coi là đi vòng Warehouse nếu không tự tạo nguồn sản phẩm riêng.
- Dashboard/Profit frontend vẫn format tiền/chart, nhưng các route revenue/profit/top chart đã đọc `order_analytics` qua Finance Core; frontend không tự suy luận phí/lãi.
- Export frontend chỉ xuất CSV từ `data` API và nguồn Finance, không tự tính phí/lãi.
- Legacy Chat `fe-chat-marketplace` đã xóa khỏi repo/runtime; các field `shop/shop_id/api_shop_id` còn lại chỉ là tham số kỹ thuật trong Chat mới/Core hoặc docs lịch sử.

#### Quy tắc nối tiếp

1. Không tạo bảng Chat product/order riêng.
2. Nếu cùng đơn/SKU lệch giữa Chat và OMS/Product, sửa `core-data-core` hoặc core gốc trước.
3. Các route ghi/sync vẫn dùng route hiện có (`/api/orders/sync-api-orders`, `/api/products/sync-api-products`); `/api/core/*` chỉ đọc.
4. Lazada/TikTok/Facebook/Zalo không nằm trong scope lượt này.

#### Finance Taxonomy 2026-05-19

- Finance/Fee Core thêm contract chuẩn: `gross_revenue`, `product_revenue_after_shop_discount`, `buyer_shipping_paid`, `buyer_total_paid`, `platform_voucher_total`, `seller_cofunded_voucher_amount`, `platform_funded_voucher_amount`, `actual_income`, `marketplace_fee_total`, `tax_total`, `ads_fee_total`, `piship_fee`, `ops_cost_setting_total`, `cost`, `profit`, `finance_source`, `finance_confidence`.
- `seller_cofunded_voucher_amount` chỉ confirmed khi có raw/API/report field, ví dụ `order_income.voucher_from_seller`; `platform_funded_voucher_amount` không được trừ vào shop.
- PiShip là phí vận hành ngoài ví. Nếu Payment API có `shipping_seller_protection_fee_amount`, UI/export hiển thị PiShip từ API và không lấy lại Cost Setting.
- Profit dùng `actual_income` thì không trừ lại seller cofunded voucher, phí sàn hoặc thuế; chỉ trừ vốn, ADS, PiShip và cost setting ngoài ví.

#### Kiểm production 2026-05-18

- Shop API kiểm: `chihuy1984`.
- Shop chưa API kiểm: `khogiadungcona`.
- Sync order Shopee hẹp: pass `fetched=2`, `imported_orders=2`, `saved_fee_details=2`.
- Sync product Shopee hẹp: pass `fetched_products=1`, `synced_products=1`, `synced_variations=4`.
- Order đối chiếu: `260518QJM5HP6U` có `LOGISTICS_PENDING_ARRANGE` ở OMS API và Order Core, label core `chờ lấy hàng`.
- SKU đối chiếu: `HV999K241300S` khớp tên và tồn `34` giữa Product Master API và Product Core.
- Chat UI production pass desktop/tablet/mobile bằng Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`.
#### OMS/Core Hotfix 2026-05-20

- OMS operational panel `Đồng bộ & tải lại` uses Warehouse/Core routes only: `POST /api/label/retry-failed` for label retry and `POST /api/orders/manual-sync/backfill` for TikTok/Shopee no-API detail backfill. Operators must dry-run by date/shop/platform before a real small batch.
- `order_sync_completeness` is the canonical row result for OMS: API rows with enough status/tracking/label/finance show `Đã đồng bộ`; label failures show `Lỗi tải tem`; finance gaps show `Thiếu dữ liệu tài chính`; TikTok pending settlement shows `Chờ ví TikTok`; Shopee no-API missing detail URL shows `Cần đồng bộ Seller Center`.
- Tracking Core persists `order_tracking_core` and is read through `GET /api/logistics-watch/detail`. Shopee API source is `/api/v2/logistics/get_tracking_info`; Lazada API source is `/logistic/order/trace`; missing permission is surfaced as `api_permission_missing`.
- Lazada API finance source is `/finance/transaction/details/get` with account/payout support from `/finance/transaction/accountTransactions/query` and `/finance/payout/status/get`. Cost setting can remain only as fallback/operating cost, not confirmed API fee for `kinhdoanhonlinegiasoc@gmail.com`.
- Home routing: `Quét mã` -> `scan-qr.html` for packed/cancel/return QR; `Ghi hình` -> `cctv_packing.html` for packing CCTV/video.

#### OMS/Core follow-up 2026-05-20

- TikTok pending settlement contract: `actual_income=null`, `actual_income_available=false`, `actual_income_confidence=none`, `settlement_status=pending_settlement`, `estimated_income_source=tiktok_estimated_fee` hoặc `cost_setting_estimate`. OMS hiển thị `Thực nhận tạm tính` và `Lãi tạm tính`, không gọi là `Thực nhận ví` cho tới khi có settlement confirmed.
- Tracking Core response giữ cached `tracking_events` nếu API lỗi/thiếu quyền, nên drawer không còn vừa có events vừa hiện `Chưa có lịch trình vận chuyển`.
- Lazada Chat từ OMS đi Chat Worker/bridge khi shop có capability API. Endpoint IM được dùng: `/im/session/list`, `/im/message/list`, `/im/message/send`; thiếu token/quyền ghi `token_scope_missing` hoặc `api_permission_missing`.
- Lazada Finance source chuẩn là `lazada.finance.transaction.details.get`; UI/Analytics không dùng source singular cũ.

#### OMS read/cache contract 2026-05-20

- `/api/orders` là read path production của OMS nhưng phải giữ list nhẹ: chỉ summary order/item/customer/status/finance/label/tracking, không trả raw payload nặng.
- Chi tiết phí/tracking/chat tiếp tục mở theo tương tác riêng; popup phí render từ Finance Core summary/breakdown đã chuẩn hóa.
- Header observability bắt buộc cho OMS list: `X-OMS-Query-Ms`, `X-OMS-Query-Count`, `X-OMS-Data-Source`, `X-OMS-Cache`.
- Sidebar count dùng cache/read nhẹ; không được count toàn DB liên tục khi đổi tab/filter.
- Nếu cleanup dirty data chưa chắc chắn, chỉ dry-run và ghi vào `docs/PROJECT-CURRENT-STATE.md`; không xoá dữ liệu đơn hàng thật.

#### Dirty data and chat-target contract 2026-05-20

- `order_items` chỉ chứa sản phẩm thật. Return/refund labels như `Mã yêu cầu trả hàng` phải đi vào marker/return state; missing detail labels như `Thiếu chi tiết sản phẩm` phải đi vào `item_data_status=item_missing`.
- `/api/orders` summary được phép trả marker/status để UI báo lỗi dữ liệu, nhưng không được trả marker như product name, SKU, hoặc SKU mapping candidate.
- Product/SKU temporary codes `SP_` are not default mapping suggestions unless `include_temp=1`. Placeholder rows must carry hidden/type metadata instead of being treated as confirmed Product Master.
- `/api/core/orders/:orderId/chat-target` is the lightweight order-to-chat source. It must return only platform/shop/order/buyer/conversation target plus `source`, `confidence`, and `missing_fields`; it must not scan the full orders table or pull raw payload.
- Chat send result must come from Chat Worker/Core bridge. Frontend toast is not evidence of success; UI should display `sent`, `failed`, `manual_pending`, `message_id`, and the real error code from the bridge.
- Terminal finance status belongs in Finance Core: canceled orders are `canceled_excluded`, return/refund pending orders are `return_pending`, and TikTok estimate net must reconcile with fee rows.

#### 2026-05-20 follow-up: Chat target, runner, tracking read model

- `/api/core/orders/:orderId/chat-target` is the OMS source of truth for opening Chat from an order. Lazada resolves official session/conversation from `marketplace_chat_conversations` synced IM data; it must not create a second chat target cache or scan all `orders_v2`.
- Lazada sample PASS: order `527394116390561`, shop `200166591213` / `lazada:200166591213`, conversation `200013190561_1_200166591213_2_103`, source `marketplace_chat_conversations:api:order_message_card`.
- TikTok chat sample `584104642942568017` remains manual/adapter-not-configured until TikTok Chat adapter/token scope is added; do not label it API pass.
- Auto runner state is execution-based: queued is not enough. TikTok job `1102` reached running then failed `runner_requires_login`; Shopee no-API job `1103` reached running then completed with 0 update due missing `seller_center_detail_url`.
- Tracking summary in `/api/orders` reads API timeline summary from Tracking Core only; full events stay lazy-loaded through `/api/logistics-watch/detail`.
- If a Tracking Core row has API events, old batch/retry error text must stay diagnostic and must not override `tracking_data_status=ok` / OMS row status.

#### Cập nhật 2026-05-21 - Profile/action automation chuẩn

- Profile automation hiện hành: TikTok `0909128999` dùng `E:\shophuyvan-python-automation\profiles\browser\shophuyvan-runner-tiktok`; Shopee no-API `khogiadungcona` dùng `E:\shophuyvan-python-automation\profiles\browser\HuyVan_Bot_Data_khogiadungcona`.
- Các profile `HuyVan_Bot_Data_Shop1/Shop2/Shop3` chưa map shop thật, `automation_allowed=false`, không dùng runtime.
- Action map hiện hành: `pull_orders -> keodonmoi.py`, `refresh_status -> capnhattrangthai.py`, `sync_detail -> dongbochitiet.py`, `sync_finance -> capnhattaichinh.py`, `retry_label -> taitem.py`.
- Shop API không chạy Chrome/Seller Center fallback; source resolver giữ API-first cho `chihuy1984`, `chihuy2309`, `phambich2312`, `kinhdoanhonlinegiasoc@gmail.com`.
- Label Core: Shopee/Lazada API dùng Worker/Open Platform document route; Shopee no-API/TikTok queue `retry_label` local runner khi đủ điều kiện.

#### Cập nhật 2026-05-21 - Final Core marketplace readback

- Order/Finance Core không còn cho TikTok dùng field riêng ngoài Core cho settlement pending. Sample `584123080227784403` dùng `estimated_income=67.755`, `actual_income=null`, `finance_source=tiktok_seller_center_finance_transaction`, `finance_confidence=estimated`.
- Tracking Core nhận timeline từ TikTok logistics drawer và Shopee Seller Center expanded DOM. OMS drawer phải đọc `tracking_events_json`/Tracking Core, không tự render timeline text rời.
- Customer/Contact Core chỉ lưu dữ liệu customer đã reveal thật; nếu Seller Center vẫn mask thì giữ trạng thái masked/permission-limited, không coi chuỗi có `*` là plaintext.
- Label Core sample TikTok `584123080227784403` đã `downloaded`, `label_download_mode=local_chrome_retry_label`, PDF server `labels/584123080227784403.pdf`.
- Shopee no-API finance sample `260520VPM23704` là fixture thực cho taxonomy: buyer paid `85.220` không được dùng làm doanh thu sản phẩm; voucher sàn `21.780` tách phần seller cofund `6.534`, actual settlement `70.030`.
- Lazada API finance khi chưa có settlement thật phải giữ lãi tạm tính; cost setting không được nâng thành `actual_income`.

#### 2026-05-22 - OMS manual date scan Core map

- `retry_label` date scan: Order Core chọn đơn theo `created_at`, `updated_at`, `status_updated_at`, `last_synced_at`; Label Core và Tracking Core quyết định eligibility; live chỉ queue selected order ids.
- `sync_finance` date scan: Finance Core quyết định `missing`, `fallback_only`, `estimated_from_cost_setting`, `pending_settlement`, `pending_return_settlement`, `failed`, `cost_setting_fallback`, terminal finance stale; không bỏ terminal status khỏi queue.
- `refresh_tracking` date scan: Tracking Core quyết định `missing`, `stale`, `failed`, thiếu tracking cho đơn cần vận chuyển, tracking có thật nhưng events rỗng, last sync cũ hơn status update.
- TikTok Seller Center detail giữ `payment_method`, product breakdown, buyer shipping zero, SFR fee line và pending settlement trong Finance Core. Transaction pending không được phủ mất detail breakdown đã quét.
##### Customer Core - Marketplace Contacts (2026-05-27)

- `marketplace_customer_contacts`: contact_key, platform, shop, customer/recipient name, buyer username/id, phone, address, payment method, last order, consent/contact/Facebook/Zalo readiness.
- `marketplace_customer_contact_orders`: dấu vết từng `source_order_id` đã nhập theo `contact_key`, dùng để rebuild append/merge contact mới mà không xóa dữ liệu cũ và không cộng trùng doanh thu/số đơn khi quét lặp.
- API đọc: `GET /api/customers/marketplace`, `GET /api/customers/marketplace/summary`.
- API ghi/rebuild: `POST /api/customers/marketplace/upsert`, `POST /api/customers/marketplace/rebuild`.
- Nguồn chính: Lazada Open Platform `/orders/get` address_shipping; TikTok local visible runner detail page sau khi operator profile đăng nhập.
- 2026-06-03 thêm nguồn Chat Core: Chat Worker nhận message khách từ Shopee/Lazada/TikTok/Zalo/Facebook, phát hiện SĐT/địa chỉ đã reveal thật, forward nội bộ sang Worker chính `POST /api/customers/marketplace/chat-ingest`, rồi Customer Core upsert vào `marketplace_customer_contacts`.
- Backfill tin cũ đi qua Chat Worker `POST /api/chat/customer-contacts/backfill`; UI `customer-database.html` chỉ đọc lại `GET /api/customers/marketplace*`, không parse hội thoại ở frontend.
- Contact đến từ chat mặc định `consent_status=unknown` và `contact_status=not_contacted`; dữ liệu masked/permission-limited không được coi là plaintext để remarketing.
- 2026-05-27 Chat Core send readback: outbound Shopee từ OMS/order context phải mang `order_id/order_sn` từ Core sang Chat Worker. Chat Worker lưu message `sending` trước, bridge gửi Shopee SellerChat với `content.order_sn`, rồi cập nhật `sent` chỉ khi sàn trả `platform_message_id`. Production sample `order-context-260527GANU1XNM` đã sent với `platform_message_id=2415648592711041393`.
---

## 3. Nguồn đã gộp: `shop-order-product-core-plan.md`

### Kế hoạch Shop / Order / Product Master Core

Ngày cập nhật: 2026-05-20

#### Cập nhật kế hoạch Purchase/Warehouse Core giá vốn theo lô 2026-05-24

- Kho nhập hàng là kho chung, không tách theo shop. Product Core có thể có nhiều seller SKU/shop SKU cho cùng `internal_sku`, nhưng tồn kho và `current_cost` chỉ tính theo SKU kho.
- Thông số đóng kiện mặc định lưu một lần trong `product_logistics_profiles`; khi thêm/import lô mới, Core dùng profile mặc định cho field thiếu. Chỉ ghi đè profile khi người dùng chọn cập nhật mặc định mới.
- Luồng nhập hàng theo đợt: tạo `purchase_batches` trước, sau đó các dòng `purchase_batch_items`; từ đó sinh `inventory_cost_layers`, `sku_current_cost_read_model`, packing list, tờ khai và tổng hợp chi phí.
- Chỉnh sửa dữ liệu nhập sai không sửa âm thầm: `PATCH /api/purchase/batch-item-edit` bắt buộc lý do sửa, tạo `purchase_batch_revisions`, tính lại batch totals, cost layer và `current_cost`.
- Giá vốn không còn là số cố định theo SKU. Mỗi lần nhập hàng tạo một purchase/import batch riêng; batch cũ không bị ghi đè.
- Product Master/OMS/Promotion guard phải đọc `current_cost` từ `sku_current_cost_read_model`, source `warehouse_purchase_core`; không lấy `landed_cost_per_unit` của lô mới nhất làm giá vốn hiện tại nếu còn nhiều lô tồn.
- Công thức mặc định: `current_cost = sum(quantity_remaining * landed_cost_per_unit) / sum(quantity_remaining)`, method `weighted_average_remaining_stock`.
- Luồng nhập hàng chuẩn: Product Core SKU list -> import/manual preview -> confirm -> `purchase_batches` + `purchase_batch_items` -> `inventory_cost_layers` -> `sku_current_cost_read_model` -> UI/read-model.
- Ghi thật production đang chờ dữ liệu lô nhập an toàn; không dùng số giả để confirm vì sẽ làm lệch lãi OMS/Product Master.

#### Cập nhật Final Core module sync 2026-05-21

- Order/OMS không dùng một cờ completeness chung để bỏ qua finance nữa. Read model phải giữ trạng thái riêng cho operation/detail/tracking/finance/label/chat và row finance health để terminal order hoặc cost-setting fallback vẫn queue `sync_finance` khi chưa có settlement hợp lệ.
- TikTok Finance transaction drawer là nguồn phí đã quét: source `tiktok_seller_center_finance_transaction`, settlement pending giữ estimate, không hiển thị lại badge `Khấu trừ cost setting` cho fee line đã parse từ TikTok.
- Lazada Chat từ OMS vẫn đi route Core `GET /api/core/orders/:orderId/chat-target`; nếu chưa resolve session IM thì trả reason rõ, không fail route và không gửi tin live.

#### Cập nhật profile/action automation 2026-05-21

- Action center giữ tách chức năng: `pull_orders`, `refresh_status`, `sync_detail`, `sync_finance`, `retry_label`; runner Python route lần lượt vào `keodonmoi.py`, `capnhattrangthai.py`, `dongbochitiet.py`, `capnhattaichinh.py`, `taitem.py`.
- Profile map chung đã bổ sung `source`: API shop đọc API/Open Platform, no-API/TikTok mới dùng `local_browser`.
- Lazada profile manual đã tạo ở `E:\shophuyvan-python-automation\profiles\browser\HuyVan_Bot_Data_lazada_kinhdoanhonlinegiasoc`; Lazada production không dùng Chrome automation.
- `tiktok_don_hang.py` và `shopee_don_hang.py` còn giữ cho historical report/Excel; nút kéo nhanh/auto hằng ngày không gọi trực tiếp hai file này.

#### Hotfix vận hành auto kéo đơn/trạng thái 2026-05-20

- Luồng tự động được chốt theo capability: shop API đi Worker Cron/API/Webhook; shop no-API đi Radar/local helper; TikTok nền không loop, manual one-shot vẫn chạy khi user bấm.
- API shop cố định: Shopee `chihuy1984`, `chihuy2309`, `phambich2312`; Lazada `kinhdoanhonlinegiasoc@gmail.com`. Các shop này không được Radar Chrome quét lại, kể cả khi người vận hành bật auto trong modal.
- No-API/local fallback: Shopee `khogiadungcona` dùng Radar theo `auto_order_enabled`, `auto_status_enabled`, interval và active window; TikTok `0909128999` hiển thị paused/reason hoặc one-shot-only để tránh loop nền.
- Modal `Tự động kéo đơn` phải chứng minh scheduler bằng `last_run/next_run/result/error`, không chỉ báo Radar process. Nếu chưa từng chạy thì hiện `Chưa từng chạy từ khi bật auto`; ngoài giờ hiện `Ngoài khung giờ chạy`.
- `Đánh thức ngay` không còn là ping health. Helper ghi wake request, Radar check scheduler ngay, trả `woke=true`, `scheduler_running`, `next_order_run_at`, `next_status_run_at`, `last_error`, `immediate_check_result`.
- Worker cron API giữ batch nhỏ, ghi diagnostic shop và không sync Payment live trong lượt auto order/status. Worker cron không tự queue Chrome fallback cho shop no-API; Radar/local scheduler mới là nơi đọc interval/active window cho `khogiadungcona` và TikTok one-shot.
- Lazada cron nền dùng batch nhỏ hơn, tắt trace sâu và suppress push live để tránh `Too many subrequests`; nếu vẫn lỗi thì UI phải hiện `last_api_sync_error`.

#### Hotfix production OMS 2026-05-20

- Order read model là nguồn duy nhất cho trạng thái row OMS: tracking lấy từ `orders_v2` hoặc `order_tracking_core`, label pending có `next_retry_at`, và finance Lazada thiếu settlement confirmed phải hiện `Lãi tạm tính`/`Thiếu dữ liệu tài chính`.
- Lazada item image lấy từ Order/Item API trước, fallback Product Core qua `order_items.image_url`/`products.image_url`; khi thiếu ảnh thật, frontend chỉ dùng placeholder nhỏ để không làm row cao/trống lớn.
- Manual sync Seller Center chỉ dành cho `khogiadungcona`; API shops `chihuy1984`, `chihuy2309`, `phambich2312`, Lazada `kinhdoanhonlinegiasoc@gmail.com` phải skip rõ bằng API source routing.
- Panel vận hành không cho nhập shop tay. Dropdown shop đọc `/api/core/shops`, lọc theo Shopee/Lazada/TikTok và payload giữ `platform/shop_id/shop_key`.

#### Cụm vận hành OMS Đồng bộ & tải lại 2026-05-20

- Scope chỉ thuộc Order/OMS vận hành, không làm lại Product Master, Finance rộng hoặc Chat. UI mới: nút `Đồng bộ & tải lại` trong OMS, module `apps/fe/js/modules/oms-resync-panel.js`.
- Tải lại tem lỗi chạy theo thứ tự vận hành: `Kiểm tra trước` gọi dry-run `POST /api/label/retry-failed`; `Chạy tải lại` mới gọi thật. Batch chọn `10/20/50`, nhưng route vẫn tự requeue khi vượt budget subrequest và ghi `pending_retry/lazada_batch_requeued`.
- Đồng bộ lại đơn TikTok/Shopee no-API chạy theo thứ tự: chọn ngày/shop/sàn/scope -> dry-run `POST /api/orders/manual-sync/backfill` -> nếu có job mới gọi local helper `/report-run` one-shot. Không có ngày hoặc mã đơn thì route trả `date_range_required`.
- TikTok không resume loop: UI chỉ gửi `allow_run=true` khi user bấm chạy thật; local report worker chạy `watch=false` và tự pause sau batch bằng `one_shot_batch_completed`. Tab runner `Kiểm resume` dùng `allow_run=false` để không bật chạy thật.
- Shop API không được Seller Center fallback. Nếu chọn `chihuy1984`, `chihuy2309`, `phambich2312` hoặc `kinhdoanhonlinegiasoc@gmail.com` cho Shopee manual-sync, route trả `skipped=1`, `eligible=0`, `queued=0`, message dùng Open Platform API.
- Các nút/route này không gọi create fulfillment, ship, arrange, confirm, cancel, RTS, gửi tin live hoặc sync Payment live. Seller Center parser chỉ đọc status/tracking/items/payment nếu trang có, rồi ghi Warehouse/Core.
- Sau status/detail sync nếu đơn đã đủ điều kiện label, flow chuẩn queue/tải lại bằng label route; tem lỗi về `pending_retry/error` để lọc lại trong tab `Tải lại tem lỗi`.

#### Hotfix OMS source/label API 2026-05-20

- Tạo ranh giới quyết định nguồn tại `order-data-source-resolver.js`. Mọi route detail/label/read model phải gọi resolver trước khi ghi `status_source`, queue Seller Center, hoặc hiển thị nguồn trên OMS.
- Shop có API (`chihuy1984`, `chihuy2309`, `phambich2312`, `kinhdoanhonlinegiasoc@gmail.com`) đi API trước; `khogiadungcona` mới đi Seller Center fallback; TikTok `0909128999` là manual/local helper. Không tự chuyển API shop sang Seller Center vì một endpoint chưa implement.
- Shopee Open Platform docs xác nhận tải tem cần flow nhiều bước: lấy tham số chứng từ nếu cần, gọi `create_shipping_document`, poll `get_shipping_document_result` tới `READY`, rồi `download_shipping_document`. Đây là tạo chứng từ in/waybill, không phải `ship/arrange/confirm/cancel`.
- Guard bắt buộc: `allowDocumentGenerate=true` chỉ ở `POST /api/label/:orderId/refresh` cho Shopee API; `allowFulfillmentAction=false` luôn. Status sync, Seller Center detail và Python helper không được gọi document-generation hoặc fulfillment endpoint.
- Lazada PrintAWB/package document phải chạy theo batch nhỏ có budget subrequest. `POST /api/label/backfill-eligible` mặc định `limit=8`, tối đa `20`, `max_subrequests_per_run=32`; vượt budget thì requeue bằng `pending_retry/lazada_batch_requeued`.
- OMS chỉ hiện lỗi ngắn trên dòng đơn và giữ raw technical trong tooltip/diagnostic. Source của `chihuy2309` phải là `API`; `seller_center_detail_url_not_found` chỉ được hiện cho no-API/manual.

#### Cleanup khóa vận hành status/detail/label 2026-05-20

- Lượt cleanup không thêm tính năng mới và không đổi schema Warehouse. Phạm vi chỉ cắt legacy route/helper/caller và làm rõ diagnostic vận hành.
- Đã xóa helper frontend Shopee không còn caller vốn tự dựng URL Seller Center từ `id/order_sn`. Rule hiện hành: chỉ dùng `seller_center_detail_id/url` đã verify hoặc Seller Center search.
- Legacy label route `/api/labels/refresh/*` giữ wrapper 410 để caller cũ fail rõ. Frontend chỉ gọi `/api/label/:orderId/refresh` hoặc `/api/label/backfill-eligible`.
- Shopee API label dùng flow chứng từ in chính thức có guard `allowDocumentGenerate=true` và `allowFulfillmentAction=false`; không có `allowCreate` cũ. Local helper Shopee legacy bị khóa create/ship/prepare/confirm; `refresh_label` và `print_label` legacy bị từ chối bằng `legacy_*_disabled`.
- OMS/Admin diagnostic đã rõ hơn: status sync, Seller Center detail parser, label runner, `manual_required`, lỗi gần nhất và `next_retry_at` đều hiện từ Core/read model.
- Guard test mới `test-legacy-flow-locks` được đưa vào `npm test` để chặn khôi phục route/caller/endpoint legacy.

#### Cập nhật kế hoạch realtime status, Seller Center detail và auto label 2026-05-19

- Mục tiêu hiện hành: shop có API tự polling/check status bằng API chính thức; shop không API/manual tự cập nhật bằng Seller Center/local helper fallback; trạng thái đổi phải ghi Order Warehouse/Core rồi mới hiện ra OMS/Dashboard/Export/Chat.
- Entry points đã chốt: cron `scheduled()`, hook sau `importOrdersV2()` và route `POST /api/orders/status/sync`. Backfill cũ chỉ chạy theo eligibility, shop/date/order/status filter và batch nhỏ; không quét toàn bộ mỗi cron.
- Shopee API shops `chihuy1984`, `chihuy2309`, `phambich2312` dùng Shopee Open Platform; Lazada `kinhdoanhonlinegiasoc@gmail.com` dùng Lazada API. TikTok `0909128999` chưa có API order/token thì dùng Seller Center/local helper, không gọi API giả.
- Shopee no-API `khogiadungcona` dùng Seller Center detail fallback: route `/api/orders/shopee-seller-detail/eligible|queue|backfill|diagnostic`, local helper `E:\shophuyvan-python-automation\oms_python\platforms\shopee\orders\dongbochitiet.py` và `capnhattaichinh.py`. Parser chỉ đọc DOM/text và chỉ bấm các nút mở rộng nội dung read-only.
- Không được tự dựng Seller Center URL từ mã đơn. Nếu chỉ có `order_sn`, resolve theo Warehouse field `seller_center_detail_id/url` trước, sau đó search order list bằng Chrome profile thật, click đúng dòng, lấy `/portal/sale/order/<seller_center_internal_id>`, xác nhận mã đơn trên trang khớp rồi mới ghi `seller_center_detail_id`, `seller_center_detail_url`, `detail_url_source`, `detail_url_verified_at`.
- Finance từ Seller Center detail là nguồn `shopee_seller_center_detail`; ghi `order_fee_details.raw_data.shopee_seller_center_detail` khi có phần thanh toán. Nếu parser chưa thấy payment section thì ghi thiếu dữ liệu rõ ràng, không fake `actual_income` và không hạ confirmed settlement cũ.
- Auto label đã chuyển từ nút tay sang runner: `backfillEligibleLabels()` và `POST /api/label/backfill-eligible`/`retry-failed`. Shopee API dùng document flow guard; Lazada tải AWB/document read-only; Shopee no-API/TikTok queue `retry_label` vào `taitem.py` bằng profile map chuẩn.
- Route chuẩn giữ nguyên `POST /api/label/:orderId/refresh`; legacy `/api/labels/refresh/*` là `410`. Python/helper không gọi `create_shipping_document`; mọi luồng không gọi `ship_order`, `arrange`, `confirm`, `cancel`, không gửi tin live và không sync Payment live.

#### Cập nhật kế hoạch Order Status Core và label eligibility 2026-05-19

- Phase 2 giữ Core hiện có và làm gọn thay vì tạo file Core mới: `core/orders/status-core.js` là nơi duy nhất map status Shopee/TikTok/Lazada/manual; `core/orders/read-core.js` là nơi duy nhất dựng read model status/label cho UI/API.
- Các field phase 2 đã có trên read model: `raw_platform_status`, `order_status_core`, `fulfillment_status_core`, `display_status_vi`, `order_type`, `terminal_status`, `label_eligible`, `label_status`, `label_reason`, `shipping_label_url`, `label_file_path`, `last_label_download_at`, `last_label_error`, `label_download_mode`, `label_download_supported`, `label_download_source`, `label_download_reason`, `label_download_read_only`, `label_download_requires_manual`.
- Caller đã chuyển: `/api/orders`, `/api/orders/changes`, `/api/core/orders/*`, Dashboard summary, Order Analytics, Export, OMS render/logistics watch và Chat order-link. Mapper raw ở frontend được cắt, chỉ còn format màu/icon theo Core.
- Code cũ đã cắt/thay: `mapShopeeStatus()` và `mapPlatformStatus()` là wrapper về `mapMarketplaceOrderStatus()`; legacy `POST /api/labels/refresh/*` trả 410; auto refresh label khi đổi trạng thái đóng gói/webhook/Kho tem in bị hạ xuống summary read-only, không tải tem thật và không tạo job `refresh_label`.
- 45 đơn `order_type=return + COMPLETED` không cần backfill ngay vì read model đã hiển thị đúng `Hoàn / trả`; phase này không mutate dữ liệu thật, touched `0`. Nếu sau này vẫn cần backfill thì bắt buộc chạy `dry_run`, `limit`, shop/platform/date/status filter trước.
- Label rule phase 2: `downloaded`, `eligible`, `not_ready`, `not_supported`, `manual_required`, `error`. OMS hiển thị thêm capability: `Có thể tải tem`, `Đã tải tem`, `Chưa đủ điều kiện`, `Cần làm thủ công`, `Chưa hỗ trợ sàn/shop này`, `Lỗi tải tem`.
- Capability tải tem theo shop/platform: Shopee API dùng `api_document_generation_then_download`; Shopee no-API `khogiadungcona` và TikTok `0909128999` dùng `local_chrome_retry_label`; Lazada API dùng PrintAWB/package document read-only; profile chưa map là `manual_required`; không gọi API giả.
- Route label chuẩn: đọc `GET /api/labels/status`, tải/dry-run một đơn bằng `POST /api/label/:orderId/refresh`, batch eligible bằng `POST /api/label/backfill-eligible`/`retry-failed`. Route chuẩn chặn đơn không `label_status=eligible` hoặc capability không read-only; auto/bulk chỉ chạy qua eligibility batch nhỏ.

#### Cập nhật kế hoạch TikTok Seller Center detail finance 2026-05-19

- Phạm vi chỉ là dữ liệu doanh thu/lãi tạm tính TikTok vào Order/Finance Core; không làm lại Shop/Product/Order rộng, không sync Payment live và không gọi action ghi sàn.
- TikTok chưa có API order/token chính thức trong hệ thống nên dùng Seller Center detail read-only/import/manual. Parser bắt buộc kiểm `order_no` URL và mã đơn trên trang khớp nhau.
- Mapping nghiệp vụ: `Tổng cộng` -> Tổng doanh thu báo cáo / Người mua thanh toán; `Tổng các mặt hàng sau khi giảm giá` hoặc `Tổng (các) mặt hàng sau khi giảm giá` -> Tiền sản phẩm sau KM shop và là basis lãi tạm tính; `Phí vận chuyển sau khi giảm giá` -> phí vận chuyển người mua trả, chỉ đối soát doanh thu; `Số tiền bạn kiếm được` -> Thực nhận ví nếu có.
- Runner/parser phải mở `Hiển thị chi tiết` trong khối thanh toán nếu Seller Center đang thu gọn, rồi mới parse/upsert; không dùng DOM thu gọn để kết luận thiếu `product_revenue_after_shop_discount`.
- Nếu chưa có Thực nhận ví, Core phải ghi `Lãi tạm tính`, `actual_income=NULL`, `estimated_income` là số tạm tính trước vốn/ADS/PiShip, `profit_basis=Tiền sản phẩm sau KM shop`, `settlement_status=pending_settlement`, không dùng `Tổng cộng` và không cộng phí vận chuyển người mua trả vào lãi.
- Runner mới: Worker route `/api/orders/tiktok-seller-detail/*` quản eligibility/queue/backfill/diagnostic; local helper `parser_chitiet.py`, `dongbochitiet.py` và `capnhattaichinh.py` mở Seller Center bằng Chrome profile automation map, chỉ đọc trang detail.
- Runner được queue sau kéo/import đơn mới qua `importOrdersV2()` và sau luồng kiểm trạng thái `status_only` cho đơn pending settlement/chưa có actual income; batch nhỏ tối đa 20, không quét toàn bộ TikTok mỗi cron.
- Export/OMS/Profit/Dashboard phải đọc lại `order_analytics` và taxonomy; không tự dựng công thức TikTok riêng ở UI.
- Guard mới 2026-05-19: số estimate cũ không được ghi thành `actual_income`; `actual_income` confirmed chỉ chuyển từ pending khi parser thấy `Số tiền bạn kiếm được`, và không bị runner sau ghi `NULL` ngược lại.

#### Cập nhật Finance taxonomy cho Order/OMS 2026-05-19

- Không làm lại Shop/Product/Order rộng. Scope chỉ khóa taxonomy phí/doanh thu/lãi cho OMS/Profit/Dashboard/Export.
- Order/Finance Core phân tách `shop_discount` khỏi `marketplace_fee_total`; voucher shop không còn nằm trong `Phí sàn`.
- Profit theo `buyer_paid` dùng `buyer_paid - cost - marketplace_fees - taxes - ops_ads_fees_not_in_settlement`, nên không trừ voucher shop lần hai.
- Profit theo settlement dùng `actual_income - cost - ops_ads_fees_not_in_settlement`, nên không trừ lại khoản đã nằm trong ví/settlement.
- OMS popup phí chuyển từ hover-only sang click-to-open/pinned; state theo `order_id` và được đồng bộ sau mỗi lần list re-render.
- Export finance thêm cột taxonomy để downstream đọc đúng `Phí sàn`, `Thuế / Khấu trừ`, `Phí ngoài sàn / Ads`, `Tổng khấu trừ`, không phải suy từ cột `fee` legacy.
- Lượt này không gửi tin live, không gọi marketplace action nguy hiểm và không sync Payment live.
- Production deploy: Worker chính `cc96348c-ebcb-441a-852e-03be377435eb`, static UI `1e47c9f4-14ab-48bc-9c16-406d42296b02`.

#### Cập nhật hotfix OMS -> Chat mới 2026-05-19

- Mục tiêu hotfix: khôi phục `Nhắn khách` trong OMS bằng Chat mới, không hồi sinh Chat legacy.
- Route Core mới: `GET /api/core/orders/:orderId/chat-target` trả `chat_target` từ Order Core và Shop Core để OMS biết có thể mở Chat mới hay cần hiện reason.
- Frontend OMS dùng `apps/fe/js/modules/oms-chat-actions.js` và `data-open-customer-chat`; không dùng `openOrderChatResolver`, `data-chat-order-open`, hoặc `/api/chat/resolve-order-conversation`.
- Chat mới nhận `order_id/shop_id/customer_id` qua URL, tìm conversation trong Chat Worker mới nếu có; nếu không có conversation thì vẫn render tab `Đơn` và `Sản phẩm` từ Core theo mã đơn.
- Shopee API/bridge là nền tảng mở Chat mới; Shopee chưa bật Chat API, Lazada, TikTok và manual/import phải trả reason rõ, không ẩn nút và không gửi tin live.

#### Cập nhật hotfix Product tab Chat mới 2026-05-19

Lượt này khôi phục thao tác sản phẩm trong Chat/CSKH mới bằng Product Master/Core, không khôi phục Chat legacy.

- UI `chat-cskh.html` có lại tab `Sản phẩm` cạnh `Khách`, `Đơn`, `Trạng thái`; file xử lý chính là `apps/fe/js/dashboard/chat/products.js`.
- Khi hội thoại đã có order context, tab ưu tiên `Sản phẩm liên quan` từ `/api/core/orders/by-conversation/:conversationId`. Nếu chưa có context, nhân viên tìm bằng tên/SKU qua `/api/core/products/search`.
- Product Master/Core là nguồn đọc bắt buộc: `products`, `product_variations`, `marketplace_product_knowledge` chỉ đi qua `searchCoreProducts()` và `/api/core/products/by-sku/:sku`; không tạo product store riêng cho Chat.
- Dòng sản phẩm hiển thị ảnh, tên, SKU, item id sàn, giá, tồn, badge nguồn và trạng thái capability gửi card.
- `Gửi thẻ sản phẩm` không gọi route cũ. Flow đúng: UI -> Chat Worker `POST /api/chat/product-cards/send` -> Product Core verify -> Shopee adapter -> Worker chính Shopee bridge `/api/internal/chat-bridge/shopee/messages/product-card`.
- Shopee chỉ enable khi shop có `send_capability=official_api|bridge`, adapter/bridge cấu hình đủ và sản phẩm có item id Shopee. Route hỗ trợ dry-run để test capability không gửi live.
- Lazada/TikTok/manual/import disable action và hiện reason rõ; không fake success, không tự gửi text thay product card.
- Legacy product catalog/advisory files đã xóa và không restore: `fe-chat-product-catalog-modal.js`, `fe-chat-product-advisory-editor.js`, `fe-chat-order-product-context-panels.js`, `fe-chat-context-tab-product-advisory-status.js`, `fe-chat-order-product-actions.js`.
- Deploy/verify hotfix: Worker chính `3a8ad03b-a557-4d0c-a149-d60445665e2f`, Chat Worker `76fc53b2-e0df-4c8d-9f2b-d1e974a8c42b`, static UI `54d8476a-bf9e-4a45-8a6e-49520110f49e`.
- Production UI pass bằng Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`: `1366x900`, `820x1180`, `390x844` đều có tab `Sản phẩm`, search Product Core pass, không tràn ngang, không gửi tin live.
- Production API pass: Product Core `by-sku/search` `200`, Chat Worker health `200`, product-card route dry-run pass, Worker chính `/api/chat/*` legacy vẫn `410`.

#### Cập nhật xóa/cắt Chat legacy 2026-05-19

Mục tiêu duy nhất của lượt này là cắt Chat cũ khỏi frontend/backend mà không làm lại Shop/Product/Order/Finance.

- `apps/fe/pages/chat-marketplace.html`, `apps/fe/js/dashboard/chat-marketplace-page.js`, `apps/fe/js/dashboard/fe-chat-marketplace-loader.js` và toàn bộ `apps/fe/js/dashboard/fe-chat-marketplace/*` đã xóa.
- Các caller frontend còn sống được xử lý: link điều hướng chuyển sang `chat-cskh.html`, service worker mở Chat mới, OMS bỏ caller `openOrderChatResolver()`/`data-chat-order-open` và không gọi `/api/chat/resolve-order-conversation` nữa.
- `apps/worker-api/src/routes/worker-chat-marketplace/*` và `apps/worker-api/src/core/chat/*` đã xóa. API sync Product dùng `core/products/product-knowledge-core.js` thay vì helper Chat legacy.
- Worker chính không còn phục vụ runtime `/api/chat/*` legacy; mọi `/api/chat/*` trên Worker chính trả `410 legacy_chat_route_disabled`.
- Các route public cũ cần chặn an toàn: `/api/auth/lazada/chat/url`, `/channels/lazada/chat/callback`, `/api/shops/disconnect-chat-api` trả 410 rõ ràng, không ghi token/trạng thái và không fallback legacy.
- Chat mới đọc đơn/sản phẩm/shop/finance qua Core: `/api/core/orders/by-conversation/*`, `/api/core/products/by-sku/*`, `/api/core/shops` và Finance Core/`order_analytics` khi cần số tiền.
- Bridge giữ lại là bridge Chat mới: `apps/worker-api/src/routes/marketplace-chat/shopee-bridge.js` cho `/api/internal/chat-bridge/shopee/sync` và `/messages/send`; route GET bridge read cũ trả 410.

Các phần lịch sử bên dưới có thể nhắc trạng thái "chưa xóa" trước 2026-05-19; trạng thái hiện hành là legacy đã bị xóa hoặc 410 như trên.

Verify production sau cleanup:

- Worker chính deploy `04e42159-a24d-49e9-9e6e-eaea13b7c59b`; static UI deploy `8c3807de-197a-4daa-81e1-3eb1ac697990`.
- `chat-cskh.html` mở thật bằng profile `E:\codex-chrome-profiles\shophuyvan-test`, click hội thoại và tab `Đơn` ở `1366x900`, `820x1180`, `390x844`; không tràn ngang, không có link/tab/script Chat legacy.
- Network production không có request tới `fe-chat-marketplace` hoặc Worker chính `/api/chat/*`; Chat Worker mới và Core API vẫn chạy.
- Finance Core ngày `2026-05-18` còn `status=ok`; exact duplicate `order_items=0`.

#### Cập nhật tổng vệ sinh runtime đọc dữ liệu 2026-05-19

Không làm lại Shop/Product/Order/Finance. Kết quả cleanup runtime:

- Deploy Worker chính `5758ca3f-b27d-4c73-bfc1-bbd1885e21f0`, static UI `697c6142-e9c4-465f-8beb-12b5923616d9`.
- Finance Core ngày `2026-05-18` rebuild `sync_payment=false`: `orders=68`, `saved=68`, `status=ok`, `gross_revenue=7.624.224đ`.
- Production D1 guard: duplicate exact `order_items=0`, duplicate `orders_v2=0`, missing/orphan `order_analytics=0`.
- Browser profile ShopHuyVan pass `1366x900`, `820x1180`, `390x844`; Profit Dashboard không còn loader Chat legacy.

- Chat mới giữ hướng chuẩn: Chat Worker chỉ quản conversation/message; Shop/Product/Order/Finance đọc Worker chính qua Core API. Không gửi tin live trong lượt này.
- Chat legacy không còn giữ cho OMS `Nhắn khách`; caller này đã xóa. Bridge/readback mới đi qua `marketplace-chat/shopee-bridge.js`, không dùng router legacy.
- OMS giữ `/api/orders` để không phá contract vận hành, nhưng endpoint này là wrapper đọc Warehouse/Core tables và status/fee core, không tạo source order riêng.
- Dashboard/Profit đọc Finance Core/`order_analytics`; rule mới là KPI tổng và breakdown phải cùng source, không dùng fallback bẩn khi snapshot guard báo stale.
- Export đọc item từ `order_items` đã có duplicate exact guard; finance từ `order_analytics` và luôn xuất marker nguồn. Không merge same-SKU khác biến thể/tên/tiền/số lượng.
- Product page tiếp tục đọc Product Master route; legacy Chat item enrich fallback sang `products` khi `order_items` thiếu tên/ảnh.
- Auto scan diagnostic đọc capability thật: Shopee/Lazada API khi có token, Shopee non-API manual/import/browser, TikTok `0909128999` manual/reference nếu chưa có API order.

Việc đã cắt:

- `profit-dashboard.html` bỏ loader `fe-chat-marketplace-loader.js`.
- `display-core.js` chặn raw Shopee/Lazada shop id khỏi public shop display.

Việc chưa xóa:

- Không còn giữ `chat-marketplace.html` hoặc `/api/chat/*` legacy. Worker chính trả 410 cho `/api/chat/*`; Chat Worker riêng vẫn phục vụ `/api/chat/*` của hệ mới.
- Income/readback và `recalcCost()` vì còn là đường lấy nguồn hoặc bảo trì write-path.
- Route 410 giữ để caller cũ không mutate dữ liệu.

#### Cập nhật bước Shop Core tên shop Shopee 2026-05-18

- Bổ sung Shop Profile Sync chính thức cho Shopee: `Shopee Shop API -> normalizeShopProfile() -> shop_core_profiles -> /api/core/shops -> Chat conversation enrich`.
- Endpoint chính thức dùng để lấy tên shop: `GET /api/v2/shop/get_shop_info`; field tên là `shop_name`. Endpoint bổ sung: `GET /api/v2/shop/get_profile`; field tên là `response.shop_name`, logo là `response.shop_logo`.
- Fallback hiển thị: API profile đã sync -> snapshot `shop_core_profiles` -> alias nội bộ/manual -> `Shop chưa đồng bộ tên`. Raw numeric `shop_id` chỉ dùng trong chi tiết kỹ thuật, không làm display name chính.
- Runtime guard ở Worker chính, Chat Worker và UI mới đều chặn tên dạng raw numeric hoặc `Shopee <id>`; nếu Core chưa có tên hợp lệ thì UI phải hiện `Shop chưa đồng bộ tên` kèm badge `Thiếu tên shop`.
- Chat Worker không giữ bảng tên shop riêng; endpoint conversation enrich từ `/api/core/shops` và trả `shop_display_name`, `shop_name_source`, `shop_name_missing`.
- Product/Order/Finance chỉ audit/map trong lượt này, chưa refactor runtime ngoài Shop Warehouse.
- Scope vẫn chỉ Shopee Shop Core. Không đổi order/product/finance sync và không đụng Lazada/TikTok/Facebook/Zalo/AI.
- Production verify: `GET /api/shops/shopee-profile-sync?shop_id=170044686` trả `GIA DỤNG HUY VÂN`; `?shop_id=166563639` trả `shophuyvan.vn`. `/api/core/shops` và summary tương ứng trả `shop_name_missing=false`.
- Chat conversation API đã enrich các conversation Shopee bằng `shop_display_name`; kiểm thread `177616` và `175956` không có duplicate `platform_message_id` trong 200 message gần nhất.
- Deploy Shop Warehouse guard mới: Worker chính `d8e7ae88-a31e-4e2c-8b71-3a95bb4872b3`, Chat Worker `ff2d5b00-9bdb-4f6e-be0f-9825a95875af`, static UI `06d47676-37f9-4a24-a704-646f67e683ae`.

#### Cập nhật Finance Warehouse/Core 2026-05-18

- Không làm lại Shop/Product. Shop đã pass Warehouse, Product Master vẫn là nguồn chuẩn `products/product_variations`.
- Không refactor Order runtime ngoài phần Finance cần đọc `orders_v2/order_items/order_fee_details`.
- Finance nguồn chuẩn: `order_analytics` cho số theo đơn, `order_fee_details` cho phí/settlement raw, `marketplace_order_finance_daily_snapshots` cho snapshot ngày/tháng.
- Profit trước sửa: `/api/profit-by-day` tự tính từ `orders_v2.profit_real`, fee và return ledger; sau sửa: wrapper đọc `loadOrderFinanceCore().by_day`.
- Income trước/sau: `/api/income/*` giữ vai trò lấy nguồn Shopee Payment/Lazada Finance/payout/report, không dùng làm báo cáo lịch sử nếu `order_finance_core` đã có.
- Export trước sửa: `/api/export-orders` tự phân bổ các cột phí legacy từ `orders_v2`; sau sửa: phân bổ số đã chuẩn hóa từ `order_analytics`, trả nguồn/confidence.
- Dashboard trước sửa: daily/top chart và tổng doanh thu/lãi còn đọc `orders_v2`; sau sửa: revenue/profit/top chart đọc `order_analytics`, `/api/dashboard` trả metadata và summary từ `order_finance_core`.
- Legacy chưa xoá: `calcProfit()` tên legacy nhưng đã gọi `fee-phase1-core`, `recalcCost()` write-path bảo trì, `priceCalc()` mô phỏng giá bán, và `/api/income/*` source-acquisition.
- Deploy/verify: Worker chính `3605a561-cb25-41eb-be05-25234e1a961b`, static UI `c5da67a2-c3f4-4e9b-8fed-93515743d3a0`; Chrome profile `E:\codex-chrome-profiles\shophuyvan-test` pass desktop/tablet/mobile cho Profit Dashboard và export CSV.

#### Cập nhật Order Warehouse/Core 2026-05-19

- Không làm lại Shop/Product/Finance. Shop đã pass Warehouse, Product Master giữ nguồn chuẩn `products/product_variations`, Finance Core giữ `order_analytics` và snapshot guard `calc_version`.
- Order Core nguồn chuẩn vẫn là `orders_v2`, `order_items`, `order_fee_details`; không tạo schema mới vì các field cần cho cleanup đã có.
- Thêm `apps/worker-api/src/core/orders/read-core.js` để gom status/source/display id cho Order Core và OMS wrapper. Helper này dùng `order_status_core`, không để UI tự suy luận `order_type` từ raw text.
- `/api/core/orders/:orderId` và `/api/core/orders/by-conversation/:conversationId` tiếp tục là API đọc chuẩn cho Chat mới.
- OMS trước sửa: `/api/orders` đọc `orders_v2/order_items/order_fee_details` và trả row tự map trong route. OMS sau sửa: vẫn giữ endpoint để không phá runtime, nhưng row được normalize qua `normalizeOrderListRowForCore()` rồi mới trả ra UI.
- Dashboard order/status tiếp tục đọc `orders_v2` + `order_status_core`; doanh thu/lãi vẫn qua Finance Core, không phá snapshot guard.
- Export order giữ `orders_v2/order_items` cho metadata và `order_analytics` cho số Finance; không quay lại helper fee/profit legacy.
- Chat dùng hướng mới theo xác nhận vận hành: UI mới `apps/fe/js/dashboard/chat/order-link.js` đọc `/api/core/orders/by-conversation/*`; legacy Chat marketplace không refactor trong lượt này.
- Đã cắt runtime hai route legacy: `POST /api/orders/archive-old` và `GET /api/fix-shop-names` trả `410`, không còn ghi thẳng dữ liệu cũ vào `orders_v2`.
- Chưa xoá `bulk-delete`, `debug-status`, `recalcCost()` vì lần lượt là tool bảo trì có chủ đích, audit read-only, và write-path cost/profit cũ chưa có replacement đầy đủ.

#### Cập nhật duplicate order_items legacy 2026-05-19

- Mục tiêu lượt này chỉ là khóa và dọn duplicate `order_items` legacy; không làm lại Shop/Product/Finance/Auto Scan và không sửa UI.
- `order_items` canonical key khi chống duplicate: `platform` + `order_id` + `sku` + `variation_name` + `product_name` + `image_url` + `qty` + `revenue_line` + `cost_real` + `cost_invoice` + `original_price` + `sale_price` + `current_price` + `price_source` + `reservation_id`.
- Đã thêm guard `apps/worker-api/src/routes/orders/order-items-dedupe.js` vào `importOrdersV2()`. Guard chỉ xử lý duplicate exact sau insert, không gom các dòng cùng SKU nếu khác biến thể/tên/tiền/số lượng.
- Cleanup production đã backup rồi xóa `18` dòng duplicate exact trong `14` nhóm Shopee, range `2026-05-02..2026-05-13`. Dòng canonical giữ theo `id` mới nhất.
- Không xóa nhóm cùng SKU hợp lệ hoặc chưa chắc: ví dụ `2605102FQYD1TW` có hai dòng SKU `DAYVOISENTOTK231` khác biến thể, tên hàng, số lượng và doanh thu dòng.
- Do duplicate đã ảnh hưởng Top SKU/Product/Export/Profit theo sản phẩm, đã rebuild `order_analytics` cho range liên quan với `sync_payment=false`; Finance snapshot guard vẫn bật và Finance Core trả `status=ok`.

#### Cập nhật Order auto scan / Finance reconcile 2026-05-19

- Không thêm feature mới; chỉ khóa lại đường tự động quét đơn theo capability và không làm lại Shop/Product/Finance.
- Shop có API order hiện tại: Lazada `kinhdoanhonlinegiasoc@gmail.com`, Shopee `chihuy1984`, `chihuy2309`, `phambich2312`. Cron nền kéo đơn bằng API chính thức rồi upsert Order Warehouse.
- Shop Shopee không API: `khogiadungcona`; không polling API giả, chỉ dùng browser/import/manual có log vào `orders_v2/order_items`.
- TikTok `0909128999`: chưa có API order chính thức/token hợp lệ trong hệ thống; hiện dùng fallback local helper/import/manual, source `manual_reference`.
- `importOrdersV2()` ghi diagnostic quét đơn cho cả fallback để admin thấy `last_order_sync_at/status/error`, không chỉ shop API.
- Shop capability API trả `order_sync_mode` từ Order Warehouse (`API`, `Browser`, `Import`, `Manual`); UI admin chỉ render field này, không tự gắn nhãn API cho TikTok hoặc shop chưa API.
- Shop capability API trả thêm runner diagnostic để người vận hành biết runner nào đang chịu trách nhiệm: Worker cron API cho Shopee/Lazada, local `report_worker` cho TikTok/import/manual, local Radar cho browser helper. Nếu health local không thấy process thì UI phải ghi `Chưa có runner tự động`.
- `report_worker` hiện là `E:\shophuyvan-python-automation\oms_python\features\reports\run_report_jobs.py`; chỉ canh job report đọc/import, không gửi tin, không sync Payment và không gọi action ghi sàn.
- Cron status Shopee giảm batch và không gọi escrow/payment khi chạy nền; Finance Core stale guard vẫn phát hiện thiếu `order_analytics` so với `orders_v2` normal.
- Mismatch ngày `2026-05-18`: thiếu analytics cho đơn TikTok `584090485281163170`; rebuild Finance ngày này phải chạy `sync_payment=false`.

#### Mục tiêu

Đưa Chat/CSKH, OMS, Dashboard, Product Master và Profit về cùng nguồn đọc tối thiểu cho Shopee trước. Bước đầu không đổi UI lớn, không đổi route sync hiện có và không fake API data.

#### Audit Warehouse lượt này

- Shop Core: đã pass, nguồn hiển thị shop là `shop_core_profiles` qua `/api/core/shops`; raw `shop_id/api_shop_id` chỉ là technical id.
- Product Master Core: đã có nguồn chuẩn `products` và `product_variations`; Product page đọc `/api/products` là route Product Master, không tạo Product riêng cho Chat.
- Order Core: đã có endpoint đọc `/api/core/orders/:orderId` và `/api/core/orders/by-conversation/:conversationId`; Chat UI mới đọc Order Core, OMS runtime `/api/orders` vẫn đọc `orders_v2/order_items/order_fee_details` nhưng row trả ra đã qua `read-core` + `status-workflow` + `fee-phase1-core`.
- Finance/Fee Core: đã có `fee-phase1-core`, `dashboard_finance_fee_core`, `order_finance_core`, `order_analytics`, `marketplace_order_finance_daily_snapshots`; Profit/Dashboard/Export read-path đã chuyển thành wrapper đọc Core, Income giữ lại cho source-acquisition/readback.
- Phần chọn làm trong lượt Finance: không làm lại Product/Order, chỉ cắt đường read-path tính tài chính đi vòng Core.

#### Thiết kế tối thiểu đã triển khai

##### Shop Core

Nguồn chính: `shops` qua `marketplace/shop-capability-core.js`.

Field chuẩn trả về:

- `shop_id`
- `platform`
- `shop_name`
- `api_status`
- `api_capability`
- `shop_chat_mode`
- `send_capability`
- `sync_capability`
- `product_sync_capability`
- `order_sync_capability`
- `finance_sync_capability`
- `last_sync_at`
- `last_error_code`
- `last_error_message`

Shop API Shopee trả `badge=API`. Shop chưa API trả `badge=Fallback` và capability manual/import/cost setting.

##### Order Core

Nguồn chính: `orders_v2`, `order_items`, `order_fee_details`.

Field chuẩn trả về:

- `platform_order_id`
- `shop_id`
- `platform`
- `buyer_name`
- `buyer_user_id`
- `status_raw`
- `status_label_vi`
- `payment_status`
- `shipping_status`
- `tracking_number`
- `items`
- `amounts`
- `source`
- `confidence`
- `updated_at`

Status tiếng Việt dùng `order_status_core`, không map lại trong Chat UI.

##### Product Master Core

Nguồn chính: `products`, enrich bằng `product_variations`.

Field chuẩn trả về:

- `platform_product_id`
- `platform_variation_id`
- `sku`
- `name`
- `variation_name`
- `image_url`
- `price`
- `stock`
- `cost`
- `source`
- `confidence`
- `updated_at`

Không tạo bảng sản phẩm riêng cho Chat. Nếu SKU chỉ có snapshot sàn thì badge là `Snapshot`; nếu có Product Master thì ưu tiên `Product Master`.

##### Finance/Fee Core

Nguồn bước đầu: `order_fee_details` + các field đã chuẩn hóa trên `orders_v2`.

Các field trả theo format `{ value, source, confidence, updated_at, badge }`:

- `product_original_amount`
- `product_selling_amount`
- `shop_discount_amount`
- `platform_voucher_amount`
- `shop_voucher_amount`
- `shipping_fee_buyer_paid`
- `shipping_fee_actual`
- `platform_shipping_subsidy`
- `commission_fee`
- `service_fee`
- `transaction_fee`
- `affiliate_fee`
- `tax_amount`
- `gross_profit`
- `net_profit`
- `net_received_amount`

Field thiếu trả `badge=Missing`, không để UI tự cộng trừ.

#### Endpoint đọc chung

- `GET /api/core/shops`
- `GET /api/core/shops/:shopId/summary`
- `GET /api/core/orders/:orderId`
- `GET /api/core/orders/by-conversation/:conversationId`
- `GET /api/core/products/by-sku/:sku`

#### Giai đoạn tiếp theo

1. Sau khi deploy Worker chính, chạy sync Shopee hẹp cho 1 shop API bằng route hiện có:
   - `POST /api/orders/sync-api-orders?platform=shopee&shop=<shop>&limit=...`
   - `POST /api/products/sync-api-products?platform=shopee&shop=<shop>&limit=...`
2. Đọc lại cùng đơn/SKU qua `/api/core/*`.
3. So Chat order card với OMS order detail.
4. So SKU trong Chat/order card với Product Master.
5. Mới sau đó chuyển thêm OMS/Product/Dashboard sang đọc các endpoint core nếu cần.

#### Kết quả bước đầu 2026-05-18

- Worker chính đã deploy version `c6fc36ec-52e1-4714-8474-f4167598020a`.
- Static UI đã deploy version `6fb0babd-e581-47dd-a6d4-2009c9a45fe3`.
- Chat order card đã đọc Order Core qua `/api/core/orders/by-conversation/:conversationId`.
- Product Master vẫn là nguồn đọc chung; Product Core chỉ adapter đọc `products` và `product_variations`, không tạo bảng mới.
- Shop API `chihuy1984` và shop chưa API `khogiadungcona` đã được kiểm capability qua `/api/core/shops`.
- Cleanup Chat legacy 2026-05-19 đã xóa `fe-chat-marketplace`; các request còn dùng `shop/shop_id/api_shop_id` chỉ ở Chat mới/Core như technical id.

#### Rủi ro còn lại

- Chat Worker mới và Worker chính dùng D1 khác nhau, nên Chat UI gọi thêm Worker chính để đọc Order/Product Core.
- Nếu conversation không có mã đơn hoặc buyer identity thì `/api/core/orders/by-conversation/:conversationId` không tự đoán đơn gần nhất.
- Profit/Dashboard route public vẫn giữ để frontend không đổi contract, nhưng số doanh thu/lãi chính đã đọc `order_finance_core`; các route này không còn tự dựng lại Profit by day từ `orders_v2`.
- Legacy Chat marketplace chưa xoá vì còn bridge/readback/media/notification; chỉ cắt khỏi runtime những điểm display shop an toàn.

#### Order Finance Contract 2026-05-19

- Order Core/OMS phải đọc Finance taxonomy qua `fee-phase1-core` và `order_analytics.source_json.taxonomy`.
- `orders_v2.revenue` legacy không còn đủ để phân biệt `gross_revenue` với `buyer_total_paid`; khi có raw Payment thì phải lấy product after shop discount, buyer shipping, voucher sàn và buyer paid từ `order_fee_details.raw_data`.
- Hai đơn guard bắt buộc: `260519S5GSW0AV` gross `72.000`, actual `53.745`, profit `19.925`; `260519S77FX1U9` gross `260.900`, platform voucher `41.744`, seller cofund `12.524`, platform funded `29.220`, actual `194.458`.
- PiShip từ API/raw được hiển thị như phí vận hành ngoài ví; Cost Setting chỉ bù khi API không trả field.
### Hotfix vận hành tự động 2026-05-20

- TikTok runner nền phải đi qua local helper control `/tiktok-runner/status|pause|resume|stop`, dùng profile `E:\shophuyvan-python-automation\profiles\browser\shophuyvan-runner-tiktok`, có lock/PID/heartbeat/status, retry/backoff và diagnostic Admin.
- Không dùng profile user `E:\codex-chrome-profiles\shophuyvan-test` cho automation nền; profile này chỉ dùng kiểm UI/production thủ công.
- Không dùng lại profile TikTok bot cũ; `resume` chỉ kiểm API control nếu chưa có cờ cho phép chạy thật.
- Shopee no-API detail runner dùng profile `E:\shophuyvan-python-automation\profiles\browser\HuyVan_Bot_Data_khogiadungcona`; khi chỉ có `order_sn` vẫn phải resolve URL bằng Warehouse hoặc search Seller Center, không tự dựng detail id.
- Status sync tiếp tục chạy ở cron/scheduled, sau import và route `/api/orders/status/sync`; detail runner chạy sau import/status sync; label runner chạy sau import/status sync/backfill theo eligibility.
- Auto label chỉ dùng đường read-only đã xác nhận. Shopee/TikTok manual chưa có đường an toàn thì ghi `manual_required`, không gọi create/ship/arrange/confirm/cancel.
#### OMS/Core Hotfix 2026-05-20

- Order Core now owns OMS sync completeness through `order_sync_completeness`; frontend rows must render that field instead of reclassifying every stale/missing timestamp as `Cần đồng bộ`.
- Label retry is operator-driven by date/shop/platform/status via `POST /api/label/retry-failed`. `downloaded` rows are not in the main eligible table unless `force=true`; skipped rows are reported separately.
- TikTok `0909128999` and Shopee no-API `khogiadungcona` manual backfill runs through `POST /api/orders/manual-sync/backfill`, one-shot/small batch only. API shops stay on Open Platform and are not queued to Seller Center fallback.
- Tracking Core is in scope for Order: Shopee uses `/api/v2/logistics/get_tracking_info`, Lazada uses `/logistic/order/trace`, and OMS `Theo dõi` opens the timeline or a short reason (`api_permission_missing`, `seller_center_detail_required`, `tracking_package_missing`).
- Lazada API shop `kinhdoanhonlinegiasoc@gmail.com` keeps revenue from order API and finance/settlement from official Finance endpoints when permission/data exists. If missing, Core marks missing finance instead of upgrading cost setting to confirmed API fee.
- Navigation split is fixed: `Quét mã` is QR packed/cancel/return; `Ghi hình` is CCTV/video packing.

#### OMS/Core follow-up 2026-05-20

- TikTok pending settlement now has explicit `Thực nhận tạm tính` in Finance/Core + OMS popup. `actual_income` is not populated from estimates.
- Lazada chat target is no longer treated as unsupported by default; when Shop Core capability is API/bridge, OMS opens Chat Worker and the Lazada bridge uses IM endpoints `/im/session/list`, `/im/message/list`, `/im/message/send`.
- Tracking fallback keeps real cached `tracking_events` visible and labels source as Tracking Core when Open Platform cannot be called.
- Lazada Finance source/endpoint is normalized to `/finance/transaction/details/get` and `lazada.finance.transaction.details.get`.

#### Cập nhật 2026-05-21 - Trung tâm tự động theo tính năng

- Trung tâm tự động không còn coi kéo đơn/trạng thái/detail/finance/label là một job mơ hồ. UI/route dùng action riêng: `pull_orders`, `refresh_status`, `sync_detail`, `sync_finance`, `retry_label`.
- `run_report_jobs.py`, local helper `/report-run`, OMS resync panel và Radar legacy guard đã chuyển sang action map mới; `print_label` legacy bị từ chối bằng `legacy_print_label_disabled` và route mới queue `retry_label`.
- `*_don_hang.py` chỉ giữ historical Excel; không dùng cho nút kéo đơn nhanh/auto hằng ngày.
- Mỗi job Chrome phải có profile lock, action lock và order lock; không chạy đồng thời nhiều job đạp cùng profile.
- PASS thật vẫn cần browser lifecycle, import/backfill API call và OMS/Warehouse readback; queued/completed rỗng không được tính pass.

#### Cập nhật 2026-05-21 - Sample chuẩn cho Order/Finance/Tracking/Label Core

- TikTok finance `584123080227784403`: automation bắt buộc bấm `Xem chi tiết` trên Finance Transactions, parse panel `Chi tiết quyết toán`, rồi ghi Finance Core `settlement_total/estimated_income=67.755`, `actual_income=null`, `settlement_status=pending_settlement`.
- TikTok detail `584128214410102531`: automation bấm `Thông tin kho vận`, lưu Tracking Core events; bấm reveal customer nhưng nếu vẫn masked thì ghi masked/permission-limited; bấm chat chỉ mở conversation, không gửi live.
- Shopee no-API `260520VPM23704`: Finance Core fixture bắt buộc `product_after_discount=99.000`, `buyer_shipping_paid=8.000`, `platform_voucher=21.780`, `seller_cofunded_voucher=6.534`, `buyer_paid=85.220`, `actual_income=70.030`. Không lấy `85.220` làm doanh thu sản phẩm.
- Retry label sample TikTok `584123080227784403`: đường đúng là `retry_label -> taitem.py -> Label Core`; kết quả pass khi dry-run eligible, job live completed, PDF hợp lệ và readback `label_status=downloaded`.
- Lazada API tiếp tục dùng Worker/Open Platform order/status/trace/label; finance chưa có settlement confirmed thì giữ `Lãi tạm tính`, không gọi Chrome fallback.
## Update 2026-06-23 - R2 storage maintenance belongs to Warehouse/Core

- Cold archive/report storage is now handled by Warehouse/Core maintenance, not by operator screens.
- New Core operation:
  - `apps/worker-api/src/core/operations/r2-storage-maintenance-core.js`
- Guarded maintenance runtime:
  - `GET /api/maintenance/r2-usage-status`
  - `POST /api/maintenance/r2-retention`
- Daily Worker cron now also:
  - removes old `archives/d1/full-db/` backups using a retention rule
  - removes old `archives/d1/...` archive payloads
  - deletes matching `d1_retention_archive_objects.archive_key` rows after old archive objects are removed
  - logs grouped R2 usage so operators can see which prefix is growing
- Current retention defaults:
  - `archives/d1/full-db/`: keep newest `3`, and only delete backups older than `14` days
  - `archives/d1/...` except `full-db`: delete when older than `45` days
- Current grouped usage prefixes:
  - `archives/d1/full-db/`
  - `archives/d1/marketplace_webhook_events/`
  - `archives/d1/marketplace_ads_campaign_snapshots/`
  - `backups/`
  - `packing_videos/`
  - `labels/`
  - `product-knowledge/`
  - `video-upload-queue/`
  - `video-upload-campaign/`
  - and `untracked_other`
- Root rule:
  - D1 archive metadata must stay aligned with storage reality. Old archive objects are not cleaned from R2 without also cleaning the matching metadata rows in Core.
- Validation/deploy:
  - `node scripts/test-r2-storage-maintenance-core.mjs` pass
  - Main Worker deploy version: `38c06912-41db-4e65-a003-15c231eb448f`
  - Production guarded routes now return `maintenance_auth_required` on:
    - `GET /api/maintenance/r2-usage-status`
    - `POST /api/maintenance/r2-retention`
  - Production live cleanup proof:
    - `packing_videos` had `25` D1 rows and `25` matching R2 objects older than `30` days.
    - A production probe executed the same retention logic against real `DB` + `STORAGE` bindings and deleted all `25` rows plus `25` R2 objects in one batch.
    - Post-readback confirmed `packing_videos.total_rows = 0` and `packing_videos/` R2 object count = `0`.
