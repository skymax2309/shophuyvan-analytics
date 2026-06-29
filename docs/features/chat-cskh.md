# Chat và CSKH

Tài liệu hợp nhất cho Chat Core, schema, AI support, deploy, refactor và transport.

> Tài liệu này được hợp nhất ngày 2026-06-12. Nội dung nguồn được giữ nguyên theo từng mục để không mất lịch sử.

## Update 2026-06-29 - Auto-reply pilot status and stale-message guard

- Chat Worker now exposes read-only route `GET /api/chat/ai/auto-reply-status`.
- This route is for operator/runtime readback only. It does not send messages and does not expose customer text.
- Backend auto-reply pilot remains Gemini-powered for customer replies.
- Pilot allowlist is now shop-based for Shopee `shopee:170044686`.
- Cron candidate safety now has a max-age guard:
  - default `auto_reply_max_age_hours=24`
  - customer conversations older than this are not queued for auto-reply, even if the shop is allowlisted
- Production readback after Chat Worker version `04ba0244-14ef-464f-a745-ab65030ae106`:
  - backend auto-reply enabled in pilot mode
  - cron finished with `failed_groups=0`
  - `ready_to_queue=0`
  - `pending_auto_send=0`
  - current status is `waiting_for_fresh_customer_message`
- Meaning:
  - auto-reply is enabled but waiting for a fresh safe customer message.
  - no old conversation should be force-sent.

## Update 2026-06-28 - Approved product_fact can create Product Core bundle_contents draft

- Scope:
  - Chat learning-candidate review lane in `apps/chat-worker-api/src/core/ai-learning-candidate-core.js`
  - Product Core draft creation through `POST /api/product-core/knowledge`
- Root behavior:
  - `product_fact` candidates now support review action `apply_product_core`.
  - Chat does not become a second Product fact store. It only forwards the approved fact into Product Core, and Product Core creates the draft.
  - Parser now handles the common Vietnamese pattern `không kèm ... / gồm ...` without leaking the excluded item into `included_items`.
  - Legacy browser-helper conversations no longer stay stuck on stale `manual/disabled` capability rows:
    - TikTok legacy rows auto-upgrade back to `browser_helper`.
    - Shopee no-API shop `khogiadungcona` legacy rows auto-upgrade back to `browser_helper`.
- UI result:
  - Knowledge queue rows of type `product_fact` now show action `Đưa sang Product`.
  - Review success returns the created Product Core draft id.
- Production verify:
  - Chat Worker deploy: `45520d8b-2e21-4428-ac1c-e78e6f799857`
  - Controlled candidate `codex_verify_bundle_k84_20260628` for SKU `1_DUI_DEN_DK_K84` reviewed successfully on production.
  - Chat candidate moved to `status=applied_product_core`, `applied_ref=70`.
  - Product Core D1 readback for `product_knowledge.id=70` confirmed:
    - `knowledge_type=bundle_contents`
    - `approval_status=draft`
    - `included_items=["1 đui đèn","1 remote","1 pin CR2032"]`
    - `excluded_items=["bóng đèn"]`
  - First failed verify draft `id=69` was deleted before rerun, so production only keeps the corrected draft.
  - Additional send-lane readback on production:
    - controlled legacy Shopee no-API conversation returned `queued_for_browser_helper` instead of `manual_pending`
    - controlled legacy TikTok conversation returned `queued_for_browser_helper` instead of `manual/disabled`
    - controlled verification rows were deleted after readback

## Update 2026-06-24 - Chat product-card gate now reads Product Core outlet eligibility before click

- Scope:
  - Shopee product-card send/preview in `pages/chat-cskh.html`.
  - Product Core remains the single owner of mart/outlet eligibility.
- Root behavior:
  - When a Shopee conversation opens, Chat now calls `POST /api/products/shopee-outlet-eligibility` immediately.
  - Chat sends canonical shop identity first: `shop`, `shop_id`, `shop_display_name`, `api_shop_id`.
  - Product Core resolver now accepts `shop_display_name` and maps it through `shop_core_profiles` before resolving the capability row.
  - UI reads the returned Product Core fact and shows the blocker before the operator tries preview/send.
- UI result:
  - Blocked/unknown product-card rows render `product-card-blocked`.
  - Product-card action wrapper renders `product-actions is-disabled`.
  - Product-card preview/send buttons render `disabled=true` when `eligible != true`.
  - Action handlers also reject when `eligible != true`, so UI state and send behavior stay aligned.
- Production readback:
  - Real thread `shopee_170044686_730346498541464166` now resolves the live shop `170044686` instead of the display label `GIA DỤNG HUY VÂN`.
  - Product Core response on production is no longer `shop_not_found`; it returns the real blocker:
    - `block_code=shop_not_mart_or_outlet`
    - `block_message=Shopee Shop API xac nhan shop nay khong phai Instant Mart mart/outlet.`
  - Chrome profile `E:\codex-chrome-profiles\shophuyvan-test` verified desktop/tablet/mobile:
    - no horizontal overflow,
    - blocked card present,
    - disabled action wrapper present.

## Update 2026-06-24 - Shopee bridge no longer asks for SKU again after product match

- Root fix lives in `apps/chat-worker-api/src/core/product-context-core.js`.
- Before this pass, a Shopee thread could already match the exact Product Core row from `product_ids`, but if approved knowledge was empty the same turn still fell into `ask_clarification`.
- That produced a mechanical reply asking for `SKU/model` again even though Product Core had already matched the product at high confidence.
- This pass changes the core classification:
  - bundle / included-accessory questions such as `có bán kèm`, `có kèm bóng đèn`, `phụ kiện` now classify as matched-product follow-up facts,
  - `ask_clarification` is kept only for true product-identity ambiguity,
  - the controlled reply stays grounded to the exact matched variation instead of asking for `SKU/model` again.
- Regression coverage:
  - `scripts/test-chat-product-context.mjs` now includes a Shopee product-card case with `product_ids=['2907252325']`,
  - expected result: `answer_mode=product_core_fact`, no `approved_knowledge_missing`, and controlled reply does not contain `sku|model|ảnh rõ`.
- Production readback after deploy `c8136f77-76eb-4c3a-bf8e-591a8b184727`:
  - `POST /api/chat/ai/suggest` for `shopee_170044686_730346498541464166` returned `matched_product.sku=1_DUI_DEN_DK_K84`, `matched_product.confidence=0.995`, `answer_mode=product_core_fact`, `context_risk_flags=[]`, and `agent_handoff_required=false`.
  - suggestion text no longer asks the customer for `SKU/model`.
  - `auto_send_readiness.eligible=false` remains only because the latest message in that production thread is already from `shop`, which is still the intended final send gate.

## Update 2026-06-23 - Guarded auto-send production unlock

- Production settings had already been switched to `ai_mode=auto_send_guarded`, but Chat Worker code still hard-forced every suggestion into `suggest_only`.
- This phase removed that hard lock in `apps/chat-worker-api/src/core/ai-policy-core.js` and `apps/chat-worker-api/src/core/ai-agent-evidence-core.js`.
- Guardrails kept in place:
  - only channels with real send capability (`official_api` or `bridge`) can be considered,
  - latest message must still be from customer,
  - missing evidence, low-confidence product match, image-only ambiguity, complaints, and other handoff risks still keep `auto_send=false`.
- UI countdown path is now live again through `apps/fe/js/dashboard/chat/auto-send.js`:
  - readiness can be read from the immediate suggest response or the stored suggestion `prompt_context`,
  - cancel posts to `POST /api/chat/ai/cancel-auto-send`,
  - send audit carries `suggestion_id`, `delay_seconds`, and `auto_send_started_at`.
- Root-cause fix kept in Chat Core:
  - `listMessagesByConversation()` now reads the newest message window first, then sorts back to ascending for render/policy,
  - this prevents guarded auto-send from inspecting the wrong "latest message" on long threads that have more than the UI fetch limit.
- Backend cron/pool auto-reply remains intentionally locked in `sync-core.js`; this rollout only re-enabled the visible guarded UI send path.
- Production deploy/readback:
  - Chat Worker `shophuyvan-chat-api`: `72cc718f-bf04-4e54-8334-817309a1822e`
  - Static `shophuyvan-analytics`: `2813ec85-d2b9-4c31-8364-fe1366e1e5a2`
  - `POST /api/chat/ai/suggest` now returns `mode=auto_send_guarded` instead of forced `suggest_only`
  - real Shopee bridge conversations inspected in this pass still stayed blocked with explicit reasons when the latest message was already from shop or when product evidence was below threshold
  - production asset readback for `/js/dashboard/chat/auto-send.js` confirms the shipped bundle contains `requires_visible_countdown`, `ai_auto_countdown`, and `POST /api/chat/ai/cancel-auto-send`
- Remaining verification gap:
  - production browser-level open/snapshot for `chat-cskh.html` could not be completed in this turn because the Playwright browser tool timed out while opening the page

## Update 2026-06-14 - Pool Scheduler account boundary cleanup

- Chat AI `normal_draft` still uses Chat D1 jobs and the ImageFlow outbound runner; no Worker-to-localhost call was introduced.
- ImageFlow gateway account/session listing now consumes a sanitized Pool Scheduler snapshot instead of reading the account pool file directly.
- Active lease hashes and runtime locks are not exposed to gateway consumers.
- A regression test blocks direct pool-file reads in the Chat/Product gateway and runner modules.
- No Chat Worker/static deploy was needed; production Worker contracts and suggest-only behavior are unchanged.

## Danh sách nguồn cũ

- `docs/ai-support-policy.md`
- `docs/chat-core-schema.md`
- `docs/chat-ai-agent-core-integration-plan.md`
- `docs/chat-cskh-deploy-strategy.md`
- `docs/chat-refactor-map.md`
- `docs/chat-social-transport-audit-20260609.md`
- `docs/archive/chat-legacy-cleanup.md`

---

## Update 2026-06-13 - Chat AI Pool Scheduler production lane

- Normal Chat AI drafts no longer depend on a direct Worker-to-provider gateway. Chat Core writes `chat_ai_jobs` to Chat D1; ImageFlow local polls outbound and uses the existing Pool Scheduler account lease.
- Queue ownership and boundaries:
  - Chat Core owns job/idempotency/lease state, conversation snapshot, final policy, evidence, and `ai_suggestions`.
  - Product/Warehouse Core owns product facts, price, stock, Visual DNA, and approved Knowledge.
  - ImageFlow local owns provider execution only; it does not become a second Chat database or business Core.
- Controlled Product Core answers remain synchronous:
  - `approved_verbatim` must remain exact.
  - `ask_clarification` and `handoff` do not spend a pool account.
  - Only `normal_draft` enters provider order `chatgpt`, then `claude`.
- Routes:
  - UI status: `GET /api/chat/ai-jobs/:id` returns sanitized status and suggestion only.
  - Runner: `POST /api/chat/ai-jobs/claim`, `POST /api/chat/ai-jobs/:id/heartbeat`, `POST /api/chat/ai-jobs/:id/complete` require `CHAT_AI_JOBS_TOKEN` or the existing browser-helper service secret.
  - Job list requires runner auth. Prompt payload, settings snapshot, lease token, and internal result details are not returned to the public UI.
- Safety invariants:
  - Dedupe key is `chat-ai:<conversation_id>:<message_id>`.
  - Completion moves `running -> completing -> done` before materialization; duplicate completion cannot create a second suggestion.
  - A newer customer message causes `conversation_changed` instead of inserting a stale draft.
  - All pool output remains `needs_review`, `draft`, `auto_send=false`; UI never sends automatically from this lane.
- Production proof:
  - Job `caij_e0faa573e99247ca94541a965622a051` completed through ChatGPT account `4` and materialized one suggestion/evidence row from Product Core K242 data.
  - Repeated suggest reused the same job. No outbound `chat_messages` row was created.
  - Isolated test rows were deleted after readback; Chat D1 returned to the pre-test row counts.
  - Production UI `Gợi ý AI` inserted the completed draft into the composer with Send disabled for `send_capability=none`.
  - Desktop `1366x900`, tablet `820x1180`, mobile `390x844`: no horizontal overflow and no console errors.

## Update 2026-06-12 - SHV-7 K242 production answer audit

- Chat Worker production remains a separate runtime at `https://shophuyvan-chat-api.zacha030596.workers.dev`; source code remains in `apps/chat-worker-api` inside this monorepo. Do not move Chat code to a second repo/domain just for runtime alignment.
- K242 production test uses Product Core data:
  - SKU `MẠCH QUẠT K242`
  - model `1 Bộ Mạch + Remote`
  - Visual DNA `product_visual_dna.id=4`
  - approved Knowledge `product_knowledge.id=2`, type `wiring_diagram`, `approved_verbatim=true`
- Chat AI production result for `K242 đấu dây thế nào?`:
  - `answer_mode=approved_verbatim`
  - `provider=product_core`
  - `auto_send=false`
  - `policy_status=needs_review`
  - answer text exactly equals the approved Knowledge block.
- Audit row retained in Chat D1:
  - `ai_answer_evidence.evidence_id=evidence_82dd6700-74eb-49f2-b760-e2b00732709f`
  - `suggestion_id=ai_67a62d89-4d7d-4a64-96f6-fb1f05f8aa5b`
  - `answer_mode=approved_verbatim`
  - `visual_dna_id=4`
  - `product_knowledge_ids_json=["2"]`
  - `generated_by=product_core_controlled_reply`
- Blurry/no-model technical question returns `handoff` and writes Main D1 `unmatched_product_candidates.candidate_id=unmatched_037148d8-4c1b-4518-b983-1693ef68f114`.
- Regression fixed: `đấu dây` now maps to a technical wiring intent; the test is in `scripts/test-chat-product-context.mjs`.
- Deployed Chat Worker version `83b697da-1d05-4220-9067-77f6354d65da`.

## Update 2026-06-12 - SHV-4/5 Product Context and suggest-only lock

- `POST /api/chat/product-context/resolve` accepts customer text, optional image metadata, `shop/channel`, and `conversation_id`.
- Resolution flow is Core-first:
  - exact/search match through Main Worker `/api/core/products/*`;
  - approved DNA and Knowledge through protected `/api/product-core/products/:sku/*`;
  - below-threshold cases written through `/api/product-core/unmatched-candidates`.
- Response includes matched SKU/model and confidence, approved Visual DNA, approved Knowledge, approved diagram metadata, risk flags, and one of:
  - `normal_draft`
  - `approved_verbatim`
  - `ask_clarification`
  - `handoff`
- Electrical, wiring, and installation questions do not call Gemini when controlled content is required. The draft is built from the exact approved-verbatim text; approved diagram metadata stays attached to the context/evidence snapshot.
- Every suggestion persists `ai_answer_evidence` before the answer is returned successfully. Stored evidence includes matched product keys, Knowledge IDs, unmatched candidate IDs, Visual DNA snapshot, approved-verbatim blocks, approved diagrams, policy, warnings, risks, and answer hash.
- `suggest_only` is now a backend invariant:
  - `policy.allowed_to_send=false`
  - `auto_send=false`
  - backend auto-reply guard returns `suggest_only_locked`
  - prior UI/settings values cannot re-enable backend sending.
- Direct Product Context API calls require an Authorization or Product Core service-token header. Internal Chat AI calls use `CHAT_PRODUCT_CORE_API_TOKEN` or the shared Product Core token.

## Update 2026-06-12 - AI answer evidence snapshot

- Chat D1 `shophuyvan-chat-db` now has `ai_answer_evidence` for immutable snapshots of the data used when Chat AI creates an answer.
- Ownership remains split:
  - Product facts, visual DNA, product instructions, warnings and FAQ live in Product/Warehouse Core on Main D1.
  - Chat stores only evidence snapshots linked by `conversation_id`, `message_id`, `suggestion_id`, `product_keys_json`, `product_knowledge_ids_json` and `unmatched_candidate_ids_json`.
- This does not replace `ai_suggestions.prompt_context` yet. The new table is the audit target for the next phase that wires AI suggestion generation to durable evidence.
- Migration path: `apps/chat-worker-api/migrations/20260612_ai_answer_evidence.sql`, mirrored at `docs/migrations/012_chat_ai_answer_evidence.sql`.

## Update 2026-06-12 - Product Knowledge source for Chat AI

- Product Core now exposes approved Knowledge through `GET /api/product-core/products/:sku/knowledge`. Chat AI must treat this as the canonical source for usage, compatibility, installation, wiring diagrams, safety warnings, FAQ, and troubleshooting.
- Chat must not infer or rewrite `approved_verbatim` Knowledge. For `installation` and `wiring_diagram`, approved-verbatim content is shown/sent exactly as approved, or the answer must ask for human review.
- Product Knowledge is attached to `sku + model`, not to a specific visual DNA version. Visual DNA changes can mark `knowledge_review_required=true`; Chat should prefer approved Knowledge and surface review-needed state instead of guessing.
- Next implementation phase should persist `product_knowledge_ids_json`, `product_keys_json`, and any unmatched SKU/model candidates into `ai_answer_evidence` when an AI answer is generated.

---

## 1. Nguồn đã gộp: `ai-support-policy.md`

### AI Support Chat - Bộ Quy Tắc Huấn Luyện

Ngày chốt: 2026-05-10  
Phạm vi: AI Support trong chat ShopHuyVan, ưu tiên giai đoạn đầu cho Shopee nhưng câu trả lời gửi khách chỉ gọi chung là `sàn`.

#### Mục tiêu vận hành

- AI hướng tới tự xử lý toàn bộ hội thoại trong phạm vi an toàn: tư vấn sản phẩm, đơn hàng, vận chuyển, hủy/hoàn, khiếu nại, đổi trả và khách không hài lòng.
- AI được tự gửi tin bình thường khi nội dung chắc chắn an toàn theo rule đã cài.
- Nếu nội dung có khả năng vi phạm chính sách sàn thì chặn trước khi gửi, xóa bản nháp gửi khách và ghi log nội bộ.
- Nếu một hội thoại bị chặn vì rủi ro chính sách dù chỉ một lần, hội thoại đó phải khóa AI tự động và chờ nhân viên xử lý.

#### Luật chính sách sàn

- Không viết đúng tên `Shopee`, `TikTok`, `Lazada` trong câu trả lời gửi khách; hệ thống tự thay bằng `sàn`.
- Không nhắc số điện thoại, Zalo, Facebook, website riêng, địa chỉ shop, kênh thanh toán ngoài sàn hoặc hướng khách qua lấy trực tiếp.
- Nếu khách tự gửi thông tin ngoài sàn, AI không nhắc lại; chỉ nói shop hỗ trợ trực tiếp trên `sàn`.
- Nếu khách hỏi chuyển khoản, đặt cọc, thanh toán ngoài sàn hoặc giảm giá riêng ngoài sàn, AI chỉ được trả lời: shop hỗ trợ giao dịch và thanh toán trực tiếp trên `sàn`.
- Nếu khách hỏi giá, khuyến mãi, voucher hoặc phí ship, AI không tự trả lời số liệu; chỉ hướng khách xem trực tiếp trên `sàn`.

#### Hoàn tiền, đổi trả, bảo hành

- AI không được hứa chắc hoàn tiền, đổi trả hoặc bảo hành trong mọi trường hợp.
- Dù có video đóng gói, bằng chứng khách gửi hoặc dữ liệu nội bộ, AI chỉ nói shop sẽ kiểm tra theo chính sách của `sàn` và tình trạng đơn.
- AI không hướng dẫn khách lách chính sách hoàn/hủy/đổi trả hoặc ghi lý do sao cho dễ được duyệt.

#### Đánh giá và khách khó chịu

- Nếu khách xúc phạm, nói nặng lời hoặc đe dọa đánh giá xấu, AI trả lời mềm, bình tĩnh, không tranh luận và không nhắc lại chuyện đánh giá.
- Nếu khách dùng đánh giá xấu để ép giảm giá, hoàn tiền, tặng thêm hoặc xử lý ngoài chính sách, AI trả lời một câu an toàn rồi chuyển nhân viên.
- AI không xin khách sửa, xóa, đổi hoặc để lại đánh giá. AI chỉ được nói trung tính như shop ghi nhận phản hồi và kiểm tra vấn đề khách báo.

#### Dữ liệu nhạy cảm

- Nếu khách gửi số điện thoại, địa chỉ, OTP, tài khoản ngân hàng hoặc giấy tờ cá nhân, AI không nhắc lại và không dùng trực tiếp để tự động xử lý.
- Hệ thống nội bộ được lưu nguyên văn theo quyết định vận hành hiện tại để nhân viên chat xử lý, nhưng cần log truy cập hội thoại.
- AI chỉ hỗ trợ đúng tài khoản/hội thoại đang hỏi, không cung cấp thông tin cá nhân hoặc thông tin đơn của người khác.

#### Tư vấn sản phẩm và kỹ thuật

- AI tư vấn như nhân viên bán hàng: hỏi thêm nhu cầu khi thiếu dữ liệu, so sánh biến thể và gợi ý lựa chọn phù hợp, không ép chốt đơn.
- AI không dùng câu tuyệt đối như `cam kết 100%`, `chắc chắn dùng được`, `không bao giờ lỗi`, `bảo hành đổi mới ngay`.
- Với sản phẩm điện, cảm biến, công tắc, mạch điều khiển hoặc thiết bị cần lắp đặt, AI không hướng dẫn đấu nối chi tiết.
- AI chỉ nhắc khách đọc và làm theo hướng dẫn sử dụng gửi kèm; nếu không chắc hoặc liên quan đến điện, cần gặp kỹ thuật viên để được hướng dẫn lắp đặt an toàn.
- Nếu có tài liệu/hình sơ đồ chính thức, AI được gửi tài liệu và giải thích nguyên tắc an toàn, không tự diễn giải thành thao tác điện nguy hiểm.

#### Log và UI vận hành

- Log câu bị chặn phải lưu: nội dung bị chặn, lý do, hội thoại, shop, thời gian, mức rủi ro và nguồn rule.
- UI cần hiển thị câu bị chặn, lý do, mức rủi ro, nguồn rule, nút xem hội thoại và nút admin để gỡ rule/chỉnh danh sách cấm nếu có quyền.
- Danh sách từ/cụm từ cấm là danh sách chung cho toàn bộ AI Support.
- Chỉ admin được sửa danh sách chính thức. AI được tự học và tự thêm từ/cụm rủi ro vào lớp chặn ngay; admin có thể gỡ sau nếu chặn nhầm.

#### Prompt hệ thống rút gọn

```text
Bạn là AI Support cho shop bán hàng trên sàn. Trả lời bằng tiếng Việt có dấu, xưng hô trung tính kiểu "Dạ shop hỗ trợ mình...".
Chỉ được tự gửi khi câu trả lời chắc chắn an toàn theo rule chính sách sàn.
Không dùng emoji, không đoán giới tính khách, không viết đúng tên sàn cụ thể, chỉ gọi chung là "sàn".
Không dẫn khách ra ngoài sàn, không cung cấp địa chỉ shop, không nhắc thanh toán ngoài sàn.
Không tự trả lời giá, khuyến mãi, voucher, phí ship.
Không hứa chắc hoàn tiền, đổi trả, bảo hành.
Nếu thiếu dữ liệu hoặc có rủi ro chính sách, trả về needs_review=true hoặc reply rỗng để hệ thống chặn trước gửi.
```
---

## 2. Nguồn đã gộp: `chat-core-schema.md`

### Chat Core Schema

Ngày lập: 2026-05-18

#### Read-state invariant 2026-05-27

- `unread_count` là trạng thái vận hành của Chat Core. Message khách chỉ tăng unread khi được tạo mới trong Core; polling/webhook/browser readback trùng không được cộng lại.
- Khi nhân viên mở hội thoại, `POST /api/chat/conversations/:id/read` đặt `unread_count=0`. Sync sau đó phải giữ `0` cho đến khi có message khách mới thật sự.
- `last_message_text` và `last_message_at` chỉ được cập nhật bởi message có thời điểm bằng hoặc mới hơn tin cuối hiện lưu; lịch sử đồng bộ lại không được làm lùi danh sách hội thoại.

#### Nguyên tắc

Chat/CSKH dùng một schema chung cho Shopee, Lazada, TikTok, Facebook, Zalo và internal. Frontend không tự cộng/trộn message riêng theo từng sàn; mọi route đọc/ghi qua Chat Core.

#### Message chuẩn

```json
{
  "id": "",
  "channel": "shopee",
  "shop_id": "",
  "conversation_id": "",
  "customer_id": "",
  "sender_type": "customer",
  "sender_name": "",
  "text": "",
  "attachments": [],
  "status": "synced",
  "platform_message_id": "",
  "client_temp_id": "",
  "reply_to_message_id": "",
  "order_id": "",
  "product_ids": [],
  "created_at": "",
  "updated_at": "",
  "source": "",
  "raw_payload_ref": ""
}
```

##### Field bắt buộc

| Field | Quy tắc |
|---|---|
| `id` | ID nội bộ của Chat Core, không phụ thuộc ID sàn |
| `channel` | `shopee`, `lazada`, `tiktok`, `facebook`, `zalo`, `internal` |
| `shop_id` | Khóa shop trong hệ thống ShopHuyVan, không mượn shop khác |
| `conversation_id` | ID hội thoại chuẩn trong Chat Core |
| `customer_id` | ID khách chuẩn hóa, có thể là platform buyer/user id |
| `sender_type` | `customer`, `shop`, `ai`, `system` |
| `sender_name` | Tên hiển thị đã lọc an toàn |
| `text` | Nội dung text sau normalize, không lưu payload lớn |
| `attachments` | Mảng metadata/link R2, không lưu file trực tiếp trong D1 |
| `status` | `sending`, `sent`, `failed`, `synced`, `deleted`, `manual_pending`, `queued_for_browser_helper` |
| `platform_message_id` | ID message từ sàn/API, dùng chống trùng chính |
| `client_temp_id` | ID frontend tạo trước khi gửi, dùng merge optimistic |
| `reply_to_message_id` | ID message được trả lời nếu có |
| `order_id` | ID đơn liên quan nếu đã link |
| `product_ids` | Danh sách sản phẩm liên quan |
| `created_at` | ISO datetime |
| `updated_at` | ISO datetime |
| `source` | `api`, `webhook`, `manual`, `automation`, `ai_suggestion`, `internal` |
| `raw_payload_ref` | Key R2 hoặc raw log id nếu payload lớn |

#### Conversation chuẩn

```json
{
  "id": "",
  "channel": "shopee",
  "shop_id": "",
  "customer_id": "",
  "platform_conversation_id": "",
  "last_message_text": "",
  "last_message_at": "",
  "unread_count": 0,
  "assigned_to": "",
  "tags": [],
  "status": "open",
  "shop_chat_mode": "api",
  "send_capability": "bridge",
  "sync_capability": "polling_api",
  "updated_at": ""
}
```

##### Capability theo shop/kênh

Chat Core vẫn là một hệ thống chung, nhưng mỗi conversation phải mang capability theo `channel + shop_id`:

| Field | Giá trị hợp lệ | Nghĩa vận hành |
|---|---|---|
| `shop_chat_mode` | `api`, `browser_helper`, `manual`, `disabled` | Shop/kênh đang chạy bằng API, trình duyệt hỗ trợ, gửi tay hay chưa bật |
| `send_capability` | `official_api`, `bridge`, `manual_only`, `none` | Cách backend được phép gửi outbound |
| `sync_capability` | `webhook`, `polling_api`, `browser_helper`, `manual_import`, `none` | Cách backend được phép lấy inbound/sync |

Quy tắc mặc định:

- Shop có API: ưu tiên `shop_chat_mode=api`, `send_capability=official_api` hoặc `bridge`, `sync_capability=webhook` hoặc `polling_api`.
- Shop không API: chỉ dùng `browser_helper`, `manual` hoặc `disabled`; không được gắn nhãn API.
- Nếu chưa gửi được lên sàn, outbound message phải chuyển `failed`, `manual_pending` hoặc `queued_for_browser_helper`, không ghi `sent`.
- UI phải render badge từ capability backend trả về: `API chính thức`, `Bridge`, `Browser helper`, `Gửi tay`, `Chưa cấu hình`.

#### Dedupe và merge

1. Nếu có `platform_message_id`, merge theo `channel + shop_id + platform_message_id`.
2. Nếu chưa có `platform_message_id`, merge theo `channel + shop_id + client_temp_id`.
3. Nếu message optimistic đã có `client_temp_id`, khi sync trả về `platform_message_id` thì cập nhật chính message đó, không tạo message mới.
4. Nếu message thiếu cả 2 khóa trên, Chat Core mới được dùng `id` nội bộ làm fallback.
5. Khi message mới cập nhật conversation, `last_message_text`, `last_message_at`, `updated_at` phải được tính ở core.

#### Attachment

```json
{
  "id": "",
  "type": "image",
  "name": "",
  "mime_type": "",
  "size": 0,
  "r2_key": "",
  "url": "",
  "thumbnail_url": "",
  "source": ""
}
```

- D1 chỉ lưu metadata attachment.
- File ảnh/video/audio/file lưu R2 `shophuyvan-chat-files`.
- Payload raw lớn lưu R2 hoặc bảng raw log, message chỉ giữ `raw_payload_ref`.

#### AI suggestion

```json
{
  "id": "",
  "conversation_id": "",
  "message_id": "",
  "suggested_text": "",
  "prompt_context": {},
  "policy_status": "needs_review",
  "user_feedback": "",
  "final_state": "draft",
  "final_message_sent": "",
  "created_at": "",
  "updated_at": ""
}
```

Giai đoạn đầu AI chỉ gợi ý. Không tự gửi lên sàn nếu chưa có rule an toàn bật live theo shop/kênh. Auto-send chỉ được phép xét khi `send_capability` là `official_api` hoặc `bridge`.

#### Trạng thái kênh phase đầu

| Kênh | Trạng thái |
|---|---|
| Shopee | Có adapter mới, chỉ gửi live khi cấu hình endpoint cầu nối chính thức rõ ràng; nếu thiếu trả `adapter_not_configured` và message thành `failed` |
| Lazada | Skeleton `adapter_not_implemented` |
| TikTok | Skeleton `adapter_not_implemented` |
| Facebook | Skeleton `adapter_not_implemented` |
| Zalo | Skeleton `adapter_not_implemented` |
| Internal | Dùng cho test local và ghi chú nội bộ, không giả lập gửi ra sàn |
---

## 3. Nguồn đã gộp: `chat-ai-agent-core-integration-plan.md`

### Chat AI Agent CSKH - Integration Plan

Date: 2026-06-02

#### Goal

Build a ShopHuyVan customer-support AI agent that can draft useful replies for marketplace chat, Zalo, and Facebook without mixing conversations, inventing product/order facts, or sending unsafe replies automatically.

The first production rule remains: AI drafts first, staff sends. Zalo auto-send stays locked until review, cancel countdown, source evidence, and approved knowledge gates are verified.

#### Reference Repos Reviewed

These repositories are references only. Do not copy their stack directly into production.

| Repo | Useful Pattern | Fit |
|---|---|---|
| `tgoai/tgo` | Agent workflow and tool orchestration ideas | Good reference for multi-step agent routing |
| `haoyiyin/basjoo` | Customer-support memory and helpdesk patterns | Useful for support-agent UX and knowledge handling |
| `huabeitech/agent-desk` | Operator desk + agent handoff concept | Useful for human review and escalation |
| `Bytedesk` ecosystem | Full customer-service platform shape | Reference only; too heavy to import directly |
| Zalo community scripts | Browser/local automation examples | Not production-safe as the core AI layer |

#### ShopHuyVan Target Architecture

```
Chat/Zalo/Facebook conversation
-> Chat settings and approved knowledge
-> Product/order/policy data already verified by the system
-> AI draft with source/risk evidence
-> Staff review/send
-> Approved reply can be saved back to AI memory
```

#### Phase 1 - Settings And Training Contract

Implemented in `/settings`:

- Central `chat_ai_agent_config` stored through `/api/chat/settings`.
- Zalo reply config still stored as `zalo_reply_config`.
- AI learning notes are rebuilt with two managed sections:
  - `AI CSKH - luật vận hành`
  - `Zalo - cách trả lời riêng`
- Raw conversation learning is disabled. AI only learns from manual notes and approved replies.
- Zalo local helper mirror keeps `autoWelcomeOnNewFriend=false` and `autoGreetOnFirstInbound=false`.

#### Phase 2 - Suggestion Evidence

Implemented on 2026-06-03:

- AI suggestion route reads `chat_ai_agent_config` as structured settings, not only through `ai_learning_notes`.
- Each saved draft includes `prompt_context` evidence:
  - enabled source labels
  - evidence lines for order/product/policy/approved replies/Zalo notes
  - missing context
  - risk labels and handoff reason
  - whether staff review is required
- Chat composer shows the evidence block before the send button.
- AI draft text is cleaned so internal source/risk lines are not inserted into the customer reply.
- Auto-send stays off unless a later phase verifies source evidence, countdown/cancel, send bridge, and audit logs.

#### Phase 3 - Approved Learning Loop

Implemented on 2026-06-03:

- Staff-approved learning now writes through Chat Worker `ai_knowledge_base`, with `status`, `intent`, `source_tags`, source message metadata, dedupe key, and sanitization metadata.
- Settings page `/settings` has a central `Bộ nhớ trả lời` manager for add, edit, disable, enable, delete, search, status filter, and recent learning audit.
- Chat UI only learns from a staff reply after the message is actually sent successfully. The old "learn before send" path is blocked.
- Approved learning requires a source customer message and a sent shop message before saving reusable memory.
- Phone, email, links, order/tracking-like codes, address fragments, and known private values are redacted before a reply can become reusable AI memory.
- Every create, edit, disable, enable, delete, approved-save, and dedupe event writes `ai_learning_audit_logs`.
- Zalo auto-send remains locked; this phase improves the memory gate, not automatic sending.

#### Phase 4 - Guarded Auto-Send Readiness

Status on 2026-06-03:

- Production settings are locked back to `ai_mode=suggest_only`, `allow_auto_send=false`, `chat_ai_agent_config.mode=suggest_only`, and `zalo_reply_config.mode=suggest_only`.
- Gemini key health is active after `/api/chat/ai/test`; status card must reload after test.
- Backend guard is deployed on Chat Worker `shophuyvan-chat-api` version `f6a05400-969d-4048-aeb0-2b776a2650c9` using Cloudflare account `zacha030596@gmail.com` / `39cf0fe9b3eda88bda53e369770cabeb`.
- Production readback after deploy: `/api/chat/settings` stays `allow_auto_send=false`, `/api/chat/ai/suggest` stays `policy_status=needs_review` and `auto_send=false`, and `/settings?v=chat-ai-backend-f6a05400` shows AI active with saved `2/5` Gemini keys.
- Guarded readiness is deployed on Chat Worker version `681fc9c6-a396-4f7f-a427-1a690b353d72`: AI suggestions now include `auto_send_readiness` with suggestion id, delay seconds, visible countdown requirement, and cancel-on-customer-message requirement.
- Backend scheduled auto-send is blocked by default. It only runs if production explicitly sets `CHAT_AI_BACKEND_AUTO_SEND` or `CHAT_AI_BACKEND_AUTO_REPLY` and settings are `allow_auto_send=true` + `chat_ai_agent_config.mode=auto_send_guarded`.
- Chat UI version `chat-auto-send-20260603a` includes a visible countdown/cancel shell, cancels on operator edit, conversation switch, or new customer message, and uses the existing send path only after countdown completes.
- Production browser verification on `/pages/chat-cskh?v=chat-auto-send-20260603a&verify=708784cb`: clicking `Gợi ý AI` produced a draft and evidence in the composer, did not add a shop message, did not show countdown in `suggest_only`, and had no console warnings/errors or responsive overflow on desktop/tablet/mobile.

Only consider auto-send when all are true:

- The channel has a real send bridge.
- The draft has high confidence and source evidence.
- No complaint, refund, warranty, price dispute, address, phone, or sensitive data risk.
- A visible countdown and cancel action were tested in production.
- Audit log records draft, evidence, countdown, and send result.

Until this phase is verified, Zalo remains staff-send or staff-approved only.
---

## 4. Nguồn đã gộp: `chat-cskh-deploy-strategy.md`

### Chiến lược deploy Chat/CSKH

Ngày cập nhật: 2026-05-18

#### Cập nhật cleanup Chat legacy 2026-05-19

Lượt 2026-05-19 đã xóa runtime Chat legacy thay vì tiếp tục giữ fallback: frontend `chat-marketplace.html`/`fe-chat-marketplace/*` đã xóa, Worker chính `/api/chat/*` trả 410 `legacy_chat_route_disabled`, backend `worker-chat-marketplace/*` và `core/chat/*` đã xóa. Chat mới vẫn là `chat-cskh.html` + `apps/chat-worker-api`; bridge Shopee còn giữ trong Worker chính là `routes/marketplace-chat/shopee-bridge.js`, không còn phụ thuộc router Chat legacy.

#### Cập nhật Shop Core display name Shopee 2026-05-18

- Chat/CSKH không render `Shopee · <raw numeric shop_id>` làm tên shop chính nữa. List, header thread và panel khách dùng `conversation.shop_display_name`.
- Conversation API của Chat Worker enrich Shopee conversation từ Worker chính `/api/core/shops`; response trả thêm `shop_display_name`, `shop_name_source`, `shop_profile_source`, `shop_name_missing`.
- Nếu Shop Core chưa có tên chính thức, UI hiện `Shopee · Shop chưa đồng bộ tên` và badge `Thiếu tên shop`; badge API/Bridge/Polling API giữ nguyên.
- Sync tên shop dùng endpoint đọc chính thức `GET /api/v2/shop/get_shop_info` và `GET /api/v2/shop/get_profile`, route nội bộ vận hành là `GET /api/shops/shopee-profile-sync`.
- Không gửi tin live trong lượt kiểm này; chỉ đọc docs, gọi endpoint profile/snapshot và mở UI production.
- Deploy lượt này:
  - Worker chính `huyvan-worker-api` version `308d7646-7a70-416e-8b1d-c4c462cbae56`.
  - Chat Worker `shophuyvan-chat-api` version `71e0271c-690a-4c29-abea-d281ae929739`.
  - Static UI `shophuyvan-analytics` version `9b659fbe-160a-460a-aca0-729a30420db4`.
- Production verify bằng Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`: desktop `1366x900`, tablet `820x1180`, mobile `390x844` đều không còn `Shopee · 170044686` hoặc `Shopee · 166563639`; vẫn thấy `API chính thức`, `Bridge`, `Polling API`, không tràn ngang.

#### Cập nhật nối Order/Product Core 2026-05-18

- Dừng vá riêng panel đơn Chat; Chat UI mới đọc Order/Product Core từ Worker chính qua `window.SHOPHUYVAN_CORE_API_BASE`.
- Endpoint đọc chung mới: `GET /api/core/orders/by-conversation/:conversationId`, `GET /api/core/orders/:orderId`, `GET /api/core/products/by-sku/:sku`, `GET /api/core/shops`.
- Tab `Đơn` trong `chat-cskh.html` chỉ hiển thị dữ liệu thật trả từ `/api/core/*`; nếu thiếu mã đơn/buyer identity thì hiện trạng thái `need_order_or_buyer_identity` hoặc `no_order_match`, không tự xác nhận đơn/tồn/fee.
- Shop chưa API phải hiện `Shop chưa có API`, `Dữ liệu tham chiếu`, `Manual import` hoặc `Cost setting` theo Shop Core, không gắn nhãn API.
- Static UI cache version chuyển sang `chat-core-data-20260518a`; Worker chính cần deploy vì route `/api/core/*` nằm trong `apps/worker-api`.
- Deploy đã thực hiện:
  - Worker chính `huyvan-worker-api` version `c6fc36ec-52e1-4714-8474-f4167598020a`, account `efe50fab1dd644088d681fb14a4838ae`.
  - Static UI `shophuyvan-analytics` version `6fb0babd-e581-47dd-a6d4-2009c9a45fe3`.
- Production verify bằng Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`: desktop `1366x900`, tablet `820x1180`, mobile `390x844` đều pass; tab `Đơn` đọc được Order/Product Core, không tràn ngang.

#### Cập nhật UI theo Duoke 2026-05-18

- Đã mở Duoke bằng Chrome profile `E:\codex-chrome-profiles\shophuyvan-test` và tham khảo workflow vận hành: rail kênh, danh sách hội thoại có avatar/preview/unread, thread giữa màn, composer dưới cùng, panel khách/đơn/trạng thái bên phải.
- UI ShopHuyVan giữ khác Duoke ở phạm vi nghiệp vụ: chỉ bật Shopee trong lượt này, không thêm logic Lazada/TikTok/Facebook/Zalo/AI; shop chưa API hiển thị manual/import rõ và composer không gửi lên sàn.
- Static UI production deploy từ `apps/fe` lên `shophuyvan-analytics.nghiemchihuy.workers.dev`, version mới nhất `7c25b8d8-8c92-4ed3-885e-824631500c8f`; không deploy Worker chính hoặc Chat Worker trong lượt UI này.
- Asset cache version UI hiện tại: `chat-duoke-20260518a`.
- UI gọi `POST /api/chat/sync` với `shop_id` của shop Shopee có `sync_capability=polling_api`; nếu đang chọn shop manual thì UI tự chọn shop API đầu tiên trong inbox, không gọi SellerChat API cho shop manual.
- Kiểm production bằng Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`:
  - Desktop `1366x768`: pass, có 3 vùng danh sách/thread/panel phải, không tràn ngang.
  - Tablet `768x1024`: pass, list + thread 2 cột, panel khách/trạng thái nằm dưới thread, không tràn ngang.
  - Mobile `390x844`: pass, vào list trước, bấm hội thoại vào thread, có nút `Quay lại`, composer dễ bấm, không tràn ngang.
- Sync Shopee shop API `chihuy1984` sau UI: pass `pulled_conversations=20`, `pulled_messages=0`, `saved_messages=0`, `skipped_duplicates=0`.
- Thread `conv_33eb86de-a954-42ae-b993-737b7dcab632` vẫn đúng `1` message theo `platform_message_id=2414019124426817905`, status `sent`.
- Shop chưa API `khogiadungcona` hiển thị `Chưa có API`, `Gửi tay`, `Manual import`; composer bị khóa và không fake gửi thành công.
- Attachment vẫn chưa bật live; UI hiển thị `Attachment chưa bật` và nút `Tệp` trả trạng thái `attachment_bridge_not_ready`.
- Legacy cleanup 2026-05-19 đã xóa `chat-marketplace.html` và nhóm `fe-chat-marketplace`; Worker chính `/api/chat/*` cũ trả 410, Chat Worker riêng tiếp tục phục vụ hệ mới.

#### Quyết định hiện tại

Giai đoạn sau Phase 1-5 giữ Chat/CSKH trong mono-repo `shophuyvan-analytics`, nhưng deploy bằng Cloudflare riêng cho Chat.

- Code Worker: `apps/chat-worker-api`.
- UI mới: `apps/fe/pages/chat-cskh.html`, `apps/fe/js/dashboard/chat`, `apps/fe/css/dashboard/chat.css`.
- GitHub repo được phép hiện tại: `skymax2309/shophuyvan-analytics`.
- Cloudflare profile bắt buộc: `shophuyvan-chat-api`.
- Worker: `shophuyvan-chat-api`.
- D1: `shophuyvan-chat-db`.
- R2: `shophuyvan-chat-files`.
- GitHub repo riêng `zacha030596-dev/shophuyvan-chat` là hướng tương lai, không chặn deploy mono-repo hiện tại.

#### Luật chọn profile

Chọn Cloudflare profile `shophuyvan-chat-api` khi path hoặc thay đổi nằm trong:

- `apps/chat-worker-api`
- `apps/fe/js/dashboard/chat`
- `apps/fe/css/dashboard/chat.css`
- `apps/fe/pages/chat-cskh.html`
- route `/api/chat/*` của Worker Chat riêng

Không deploy Worker chính `DuAn_shophuyvan-analytics` nếu chỉ thay Chat/CSKH. Không deploy OMS, Finance, Product Master, ADS, Report hoặc Video trong cùng lệnh deploy Chat.

#### Gate bắt buộc trước production

1. Repo/path đang là mono-repo `shophuyvan-analytics`.
2. `profiles.local.json` có profile `shophuyvan-chat-api`.
3. `CLOUDFLARE_ACCOUNT_ID` trong process là `39cf0fe9b3eda88bda53e369770cabeb`.
4. `npx wrangler whoami` pass với token profile Chat.
5. `wrangler.toml` trỏ Worker `shophuyvan-chat-api`, D1 `shophuyvan-chat-db`, R2 `shophuyvan-chat-files`.
6. `npm test --prefix apps/chat-worker-api` pass.
7. `node --check` pass cho toàn bộ JS mới trong `apps/chat-worker-api` và `apps/fe/js/dashboard/chat`.
8. Quét mojibake/token không có hit thật trong `AGENTS.md`, `README.md`, `docs`, `apps`.

#### Production verify sau deploy

- `GET /api/chat/health` trả `ok: true`.
- `GET /api/chat/conversations` trả response thật từ Worker Chat riêng.
- Conversation phải có capability rõ: `shop_chat_mode`, `send_capability`, `sync_capability`.
- UI phải hiện badge theo capability: `API chính thức`, `Bridge`, `Browser helper`, `Gửi tay`, `Chưa cấu hình`.
- UI production mở bằng Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`.
- Kiểm mobile, tablet, PC.
- Gửi safe message: message shop hiện ngay `sending`; nếu Shopee bridge chưa cấu hình thì chuyển `failed` với `adapter_not_configured` và có nút gửi lại.
- Shop không API không được fake success; nếu chưa gửi lên sàn thì status phải là `failed`, `manual_pending` hoặc `queued_for_browser_helper`.
- Sync không tạo duplicate theo `platform_message_id` hoặc `client_temp_id`.
- Shopee shop có API sync bằng inbox polling: `get_conversation_list` -> chỉ gọi `get_message` cho conversation mới/changed -> merge vào D1 Chat Worker. Sync lặp lại không được insert thêm nếu không có tin mới.

#### Capability shop có API và không API

Một Chat Core chung xử lý cả shop có API và shop không API. Khác biệt nằm ở adapter/capability theo `channel + shop_id`, không nằm ở hệ thống chat riêng.

| Nhóm shop | Capability đúng | Quy tắc |
|---|---|---|
| Shop có API chính thức | `shop_chat_mode=api`, `send_capability=official_api`, `sync_capability=webhook` hoặc `polling_api` | Ưu tiên API/webhook, không dùng browser helper nếu quyền API đã đủ |
| Shop dùng cầu nối an toàn | `shop_chat_mode=api`, `send_capability=bridge`, `sync_capability=polling_api` | Chỉ coi gửi thành công khi bridge trả success thật |
| Shop không API có helper | `shop_chat_mode=browser_helper`, `send_capability=none`, `sync_capability=browser_helper` | Tin gửi chuyển `queued_for_browser_helper`, chưa ghi `sent` |
| Shop gửi tay | `shop_chat_mode=manual`, `send_capability=manual_only`, `sync_capability=manual_import` | Tin gửi chuyển `manual_pending`, nhân viên tự gửi trên sàn |
| Chưa cấu hình | `shop_chat_mode=disabled`, `send_capability=none`, `sync_capability=none` | Tin gửi chuyển `failed` với `adapter_not_configured` |

AI CSKH chỉ ở `suggest_only` cho đến khi shop có `send_capability=official_api` hoặc `bridge` và rule an toàn đã bật.

#### Kết quả deploy Worker 2026-05-18

- Cloudflare profile: `shophuyvan-chat-api`.
- Cloudflare account id: `39cf0fe9b3eda88bda53e369770cabeb`.
- Worker production: `https://shophuyvan-chat-api.zacha030596.workers.dev`.
- Version ID mới nhất: `8c89a438-2875-4f68-97ed-cbf3404a0165`.
- Binding dry-run/deploy chỉ gồm D1 `shophuyvan-chat-db`, R2 `shophuyvan-chat-files`, và biến môi trường Chat; không có binding Worker chính.
- `GET /api/chat/health`: pass, mode `d1`.
- `GET /api/chat/conversations`: pass, trả danh sách thật từ D1.
- Safe send Shopee khi chưa có `SHOPEE_CHAT_BRIDGE_URL`: message lưu `sending`, kết quả cuối `failed`, `error_code=adapter_not_configured`.
- Sync Shopee khi chưa có bridge: trả HTTP `501` với `adapter_not_configured`, không tạo duplicate trong conversation test.
- Lượt deploy capability 2026-05-18 đã kiểm đủ mode production:
  - `official_api` thiếu bridge: `failed`, `adapter_not_configured`.
  - `bridge` thiếu cấu hình: `failed`, `adapter_not_configured`.
  - `manual`: `manual_pending`, `manual_send_required`.
  - `browser_helper`: `queued_for_browser_helper`, `browser_helper_required`.
  - `disabled`: `failed`, `adapter_not_configured`.

#### Kết quả deploy UI 2026-05-18

- Frontend/static deploy từ `apps/fe` bằng profile `DuAn_shophuyvan-analytics`, account `efe50fab1dd644088d681fb14a4838ae`.
- Không chạy deploy trong `apps/worker-api`, không deploy Worker API chính.
- Static version ID mới nhất: `1d776058-82ed-4d25-ab55-17ddc9fe8d41`.
- UI production: `https://shophuyvan-analytics.nghiemchihuy.workers.dev/pages/chat-cskh.html`.
- `chat-cskh.html` mặc định dùng `window.SHOPHUYVAN_CHAT_API_BASE = "https://shophuyvan-chat-api.zacha030596.workers.dev"`; localhost mới override về cùng origin; asset cache version hiện tại `chat-core-20260518c`.
- Kiểm bằng Chrome profile `E:\codex-chrome-profiles\shophuyvan-test` qua CDP port `9333`.
- Mobile `390x844`: pass, API base đúng, đủ badge `API chính thức`, `Bridge`, `Browser helper`, `Gửi tay`, `Chưa cấu hình`; mở thread được, gửi safe message hiện `sending`, sau đó `failed`, có `Gửi lại`, sync không tăng số message, không tràn ngang.
- Tablet `820x1180`: pass cùng các tiêu chí trên, không tràn ngang.
- Desktop `1366x900`: pass cùng các tiêu chí trên, không tràn ngang.
- Sau kiểm đã dọn test data prefix `codex_cap_`; production D1 còn `0` conversation và `0` message test theo prefix này.
- Shopee bridge đã nối text live qua Worker chính vì helper và token shop Shopee đang nằm ở legacy Worker:
  - Bridge endpoint: `POST https://huyvan-worker-api.nghiemchihuy.workers.dev/api/internal/chat-bridge/shopee/messages/send`.
  - Auth nội bộ: header `X-Chat-Bridge-Secret`; Worker chính dùng secret `CHAT_BRIDGE_INTERNAL_SECRET`, Chat Worker dùng secret `SHOPEE_CHAT_BRIDGE_SECRET`.
  - Chat Worker var công khai: `SHOPEE_CHAT_BRIDGE_URL=https://huyvan-worker-api.nghiemchihuy.workers.dev/api/internal/chat-bridge/shopee`.
  - Worker chính deploy version mới nhất `233760a9-2469-4792-8b0d-284457d8f81c`; chỉ deploy để mở bridge/readback/polling Shopee, không đổi OMS/Finance/Product.
  - Live send qua Chat Worker mới pass: Shopee trả `platform_message_id=2414019124426817905`, message chuyển `sending` -> `sent`.
  - Readback qua route sync legacy đã pass: `/api/chat/api-sync` gọi `GET /api/v2/sellerchat/get_conversation_list` rồi `GET /api/v2/sellerchat/get_message`, kéo lại `platform_message_id=2414019124426817905` từ SellerChat và không tạo duplicate.
  - Timestamp Shopee đã xác nhận: conversation list trả `last_message_timestamp` dạng Unix nanoseconds; message history trả `created_timestamp` dạng Unix seconds. Worker chính normalize bằng `normalizeShopeeTimestamp()` để nhận seconds/milliseconds/microseconds/nanoseconds/ISO string và không throw `Invalid time value`.
  - Chat Worker deploy version mới nhất `15b7d0bb-5d48-4897-9dea-ec35a69a556b`; dedupe readback theo `platform_message_id` qua alias shop name/api shop id, nên message cũ vẫn giữ status `sent`.
  - Full inbox polling mới dùng bridge `POST /api/internal/chat-bridge/shopee/sync`: Worker chính gọi `GET /api/v2/sellerchat/get_conversation_list`, so `last_message_timestamp`, rồi gọi `GET /api/v2/sellerchat/get_message` cho conversation mới hoặc changed. Chat Worker lưu sync state gồm `last_synced_at`, `last_success_at`, `last_error_code`, `last_error_message`, `pulled_conversations`, `pulled_messages`, `saved_messages`, `skipped_duplicates`, `sync_cursor`.
  - Production verify full inbox shop API `chihuy1984`: lượt 1 kéo `20` conversation, `53` message và lưu `53`; lượt lặp kéo `20` conversation nhưng `0` message mới, `saved_messages=0`; `platform_message_id=2414019124426817905` vẫn đúng `1` row, status `sent`.
  - Shop Shopee chưa có API không gọi SellerChat API; capability đúng là `shop_chat_mode=manual` hoặc `browser_helper`, `send_capability=manual_only` hoặc `none`, `sync_capability=manual_import`, `browser_helper` hoặc `none`.
  - Bridge hiện bật text live; attachment trả `attachment_bridge_not_ready` để không fake success.

#### Trạng thái kênh

| Kênh | Trạng thái hiện tại | Điều kiện gửi live |
|---|---|---|
| Shopee | Text live qua `bridge`; sync readback pass bằng SellerChat API | Readback dùng `get_conversation_list` + `get_message`; attachment chưa bật live và vẫn trả `attachment_bridge_not_ready` |
| Lazada | Skeleton `adapter_not_implemented` | Cần adapter IM/API chính thức hoặc fallback được chốt |
| TikTok | Skeleton `adapter_not_implemented` | Cần adapter/API chính thức hoặc helper được chốt |
| Facebook | Skeleton `adapter_not_implemented` | Cần adapter Meta/CRM riêng |
| Zalo | Skeleton `adapter_not_implemented` | Cần adapter Zalo/local tool riêng |
---

## 5. Nguồn đã gộp: `chat-refactor-map.md`

### Bản đồ refactor Chat/CSKH

Ngày lập: 2026-05-19

#### Cập nhật profile automation 2026-05-21

- Chat/CSKH không dùng Chrome automation profile để gửi/đọc tin. Profile audit lượt này chỉ phục vụ OMS/local runner và Seller Center manual check.
- Lazada profile mới `E:\shophuyvan-python-automation\profiles\browser\HuyVan_Bot_Data_lazada_kinhdoanhonlinegiasoc` chỉ dùng user đăng nhập/kiểm thủ công; Chat Lazada production vẫn phải đi Chat Worker/Lazada IM bridge nếu có quyền.
- Shopee/Lazada API shop trong profile map là `automation_allowed=false`, `source=api`; Chat không được suy diễn Seller Center fallback cho các shop này.

#### Hotfix vận hành auto kéo đơn/trạng thái 2026-05-20

- Chat/CSKH không điều khiển scheduler auto. Nếu cần hiển thị trạng thái đơn, Chat chỉ đọc Order/Warehouse Core sau khi Worker Cron hoặc Radar/local helper ghi dữ liệu.
- Shop API (`chihuy1984`, `chihuy2309`, `phambich2312`, Lazada `kinhdoanhonlinegiasoc@gmail.com`) tự sync nền bằng Worker/Cron/Webhook; Chat không gắn nguồn Seller Center/Radar cho các shop này.
- Worker cron API không tự queue Chrome fallback cho shop no-API và không gửi push live trong lượt auto order/status; Chat chỉ đọc kết quả Core sau khi Worker/Radar ghi xong.
- RADAR chỉ dành cho no-API/local fallback. Diagnostic auto nằm ở OMS modal và local helper, gồm last/next/result/error; Chat không gọi `Đánh thức ngay`, không sync Payment live, không gửi tin live và không gọi marketplace action.
- TikTok auto nền hiển thị runtime hiện tại từ OMS/local helper; nếu user bật và runner không paused thì Radar có thể queue batch nhỏ an toàn. Chat chỉ đọc kết quả Core, không tự điều khiển runner.

#### Hotfix production OMS/Core 2026-05-20

- Chat nếu đọc order card từ Core phải dùng cùng `order_sync_completeness`, `profit_label`, `tracking_number` và source resolver như OMS. Không tự hiển thị `Lãi thực` cho Lazada khi Finance API chưa confirmed.
- Lỗi Seller Center cũ trên API shop chỉ là stale diagnostic; Chat/CSKH không được dùng lỗi đó để gắn `Cần đồng bộ Seller Center` hoặc nguồn Seller Center cho `chihuy1984/chihuy2309/phambich2312/kinhdoanhonlinegiasoc@gmail.com`.
- Chat không dùng panel đồng bộ, không gọi label retry, không gửi tin live và không sync Payment live; mọi thông tin vận hành lấy lại từ Warehouse/Core sau khi OMS/Worker cập nhật.

#### Cụm vận hành OMS Đồng bộ & tải lại 2026-05-20

- Chat/CSKH không chạy cụm này. Panel `Đồng bộ & tải lại` thuộc OMS/Admin và chỉ thao tác Order/Label Core qua Worker chính.
- Chat nếu hiển thị đơn chỉ đọc kết quả đã chuẩn hóa từ Warehouse/Core: `label_status`, `last_label_error`, `seller_center_detail_url`, `status_source`, `source_label`, `last_status_sync_error`. Không gọi `POST /api/label/retry-failed` hoặc `POST /api/orders/manual-sync/backfill`.
- Source hiển thị trong Chat phải theo resolver giống OMS: API shop là `API`, `khogiadungcona` là Seller Center fallback, TikTok là manual/local helper fallback. Không được hiển thị `Seller Center` cho shop API chỉ vì dữ liệu cũ có lỗi Seller Center.
- Không gửi tin live, không sync Payment live, không parse Seller Center và không gọi fulfillment action từ Chat. Nếu Chat cần giải thích lỗi tem/status thì dùng message ngắn từ Core, technical detail giữ trong diagnostic.

#### Hotfix OMS source/label API 2026-05-20

- Chat/CSKH không chạy hotfix này nhưng phải đọc trạng thái mới từ Order Core nếu hiển thị đơn: `source_label`, `source_priority`, `seller_center_allowed`, `docs_checked`, `api_missing_reason`, `source_mismatch`, `label_status`, `label_reason`, `last_label_error`.
- Shop có API phải hiện nguồn `API` khi Chat đọc order card từ Core; không được hiển thị `Seller Center` cho `chihuy2309/chihuy1984/phambich2312` chỉ vì dữ liệu cũ có `seller_center_detail_url_not_found`.
- Shopee API label có thể ở trạng thái `pending_document_generation` khi Worker đã gọi flow chứng từ in chính thức và đang chờ PDF; Chat chỉ hiển thị, không gọi refresh/backfill.
- Lazada label có thể ở trạng thái `pending_retry/lazada_batch_requeued` khi Worker chia batch vì giới hạn subrequest; Chat chỉ đọc reason ngắn, không gọi API Lazada.
- Chat vẫn không gửi tin live, không sync Payment live, không gọi Seller Center detail parser, không gọi label refresh/backfill và không gọi fulfillment action.

#### Cleanup ranh giới Chat với status/detail/label 2026-05-20

- Chat vẫn chỉ đọc Order/Finance Core; không gọi status sync, Seller Center parser, label refresh/backfill hoặc route legacy.
- Legacy `/api/labels/refresh/*` vẫn là 410 ở Worker chính; Chat không có caller route này. Label/status diagnostic nếu cần hiển thị phải đọc từ read model Core (`label_status`, `last_label_error`, `last_status_sync_error`, `seller_center_detail_url`).
- Guard `test-legacy-flow-locks` bổ sung để chặn frontend khôi phục caller route cũ hoặc gọi marketplace action trong workflow status/detail/label.

#### Cập nhật ranh giới Chat với realtime status, Seller Center detail và auto label 2026-05-19

- Chat/CSKH không chạy status sync, không parse Seller Center và không tải tem. Chat chỉ đọc read model Order/Finance Core đã chuẩn hóa từ Worker chính để hiển thị `display_status_vi`, `status_source`, `last_status_sync_at`, `last_status_sync_error`, `label_status`, `label_reason`, `seller_center_detail_url` nếu backend trả.
- Status realtime thuộc Order Core: cron `scheduled()`, sau `importOrdersV2()` và route `POST /api/orders/status/sync` cập nhật `orders_v2`, sau đó Chat đọc lại qua `/api/core/orders/by-conversation/*` hoặc các route Order Core tương ứng.
- Shopee no-API `khogiadungcona` detail fallback thuộc Order Worker/local helper: `/api/orders/shopee-seller-detail/eligible|queue|backfill|diagnostic` và action `sync_detail` qua `dongbochitiet.py`. Nguồn `shopee_seller_center_detail` không được gọi là API trong Chat UI hoặc reply AI.
- Seller Center URL chỉ được dùng khi backend đã resolve/verify từ Warehouse hoặc Seller Center search. Chat không tự dựng `/portal/sale/order/<order_sn>` và không tự sửa `seller_center_detail_id/url`.
- Auto label thuộc Order/Label runner `backfillEligibleLabels()` và `POST /api/label/backfill-eligible`, được gọi sau import/status sync/cron. Chat chỉ hiển thị `Đang chờ tải tem`, `Đã tải tem`, `Lỗi tải tem`, `Cần tải thủ công`, `Chưa hỗ trợ tải tem` nếu dữ liệu này đi qua Order Core.
- Chat vẫn không gửi tin live trong workflow status/detail/label; không gọi Payment sync, không gọi marketplace create/ship/arrange/cancel/confirm và không dùng route legacy `/api/labels/refresh/*`.

#### Cập nhật ranh giới Chat với Order Status Core 2026-05-19

- Chat không tự map trạng thái đơn. Order-link trong Chat đọc `/api/core/orders/by-conversation/*` và hiển thị `display_status_vi/status_label_vi` từ Order Core; không fallback raw `status_raw` để dịch trạng thái.
- Nếu Chat cần hiển thị trạng thái vận chuyển hoặc label, dữ liệu phải đi qua `normalizeOrderReadModel()` trước. Field sẵn có: `raw_platform_status`, `order_status_core`, `fulfillment_status_core`, `display_status_vi`, `terminal_status`, `label_eligible`, `label_status`, `label_reason`, `shipping_label_url`, `label_file_path`, `last_label_download_at`, `last_label_error`, `label_download_mode`, `label_download_supported`, `label_download_source`, `label_download_reason`, `label_download_read_only`, `label_download_requires_manual`.
- `order_type=return` nhưng raw status `COMPLETED` được xử lý ở read model thành `Hoàn / trả`; Chat không cần backfill riêng và không mutate dữ liệu đơn.
- Auto tải tem không thuộc Chat runtime. Chat chỉ đọc reason/trạng thái/capability từ Order Core; không gọi trực tiếp `POST /api/label/:orderId/refresh` hoặc `POST /api/label/backfill-eligible`, không gọi legacy `/api/labels/refresh/*`, không gửi tin live và không gọi marketplace action.
- Capability hiện hành: Shopee API và Lazada API chỉ có thể tải tem khi Core xác nhận read-only; Shopee no-API/manual và TikTok trả `manual_required`; sàn/shop chưa chứng minh helper an toàn trả `not_supported` hoặc reason rõ để Chat chỉ hiển thị, không thao tác.

#### Cập nhật ranh giới TikTok Finance/Chat 2026-05-19

- Lượt TikTok Seller Center detail không sửa Chat/CSKH và không gửi tin live.
- Nếu Chat cần số tiền/lãi TikTok, Chat phải đọc Order/Finance Core đã chuẩn hóa; không tự lấy `Tổng cộng` làm lãi và không tự cộng phí vận chuyển người mua trả vào lãi tạm tính.
- Mapping dùng chung: `Tổng cộng` là Tổng doanh thu báo cáo / Người mua thanh toán; `Tổng các mặt hàng sau khi giảm giá` hoặc `Tổng (các) mặt hàng sau khi giảm giá` là Tiền sản phẩm sau KM shop và là basis `Lãi tạm tính`; `Phí vận chuyển sau khi giảm giá` chỉ đối soát doanh thu; `Số tiền bạn kiếm được` nếu có là Thực nhận ví.
- Nếu Chat sau này cần giải thích số TikTok, chỉ đọc kết quả đã được parser/runner mở `Hiển thị chi tiết` và ghi vào Order/Finance Core; Chat không tự parse Seller Center.
- TikTok chưa có API order/token chính thức trong hệ thống; dữ liệu detail vào `order_fee_details.raw_data.tiktok_seller_center_detail` qua local parser/backfill read-only rồi Finance Core rebuild `order_analytics`.
- Runner/backfill chạy theo eligibility/batch nhỏ sau import đơn mới và sau status check pending settlement; không quét toàn bộ TikTok mỗi cron.
- Guard 2026-05-19: Chat nếu đọc lãi TikTok từ Core sẽ thấy `Lãi tạm tính` khi `actual_income_available=false`; khi Core đã có actual confirmed, runner sau không được hạ số này về `NULL`.

#### Cập nhật ranh giới Finance/Chat 2026-05-19

- Lượt taxonomy này không làm lại Chat/CSKH và không gửi tin live.
- Nếu Chat cần hiển thị phí/lãi đơn, Chat vẫn phải đọc Finance Core/Order Core đã chuẩn hóa; không tự tính voucher shop, phí sàn hoặc lãi trong frontend Chat.
- `shop_discount`/voucher shop không thuộc `Phí sàn`; mọi card đơn hàng dùng chung nhãn với OMS/Profit/Dashboard/Export.
- Popup phí thuộc OMS, không thuộc Chat runtime. Trạng thái mới là click-to-open/pinned theo `order_id`, không hover-only.
- Không gọi marketplace send/sync nguy hiểm và không sync Payment live trong lượt này.
- Production deploy liên quan chỉ là Worker chính `cc96348c-ebcb-441a-852e-03be377435eb` và static UI `1e47c9f4-14ab-48bc-9c16-406d42296b02`; không deploy Chat Worker.

#### Cập nhật hotfix OMS `Nhắn khách` bằng Chat mới 2026-05-19

Hotfix này khôi phục hành động `Nhắn khách` trong OMS order list/detail theo Chat/CSKH mới, không restore Chat legacy.

- OMS:
  - `apps/fe/js/modules/oms-render.js` render lại nút `Nhắn khách` bằng hook mới `data-open-customer-chat`.
  - `apps/fe/js/modules/oms-chat-actions.js` là handler mới: chỉ gọi Core read route, không gọi `/api/chat/resolve-order-conversation`, không dùng `openOrderChatResolver()`, không gửi tin live.
  - `apps/fe/js/features/oms-dashboard/oms-dashboard-inline-1.js` khởi tạo handler mới; `apps/fe/css/oms-dashboard/orders-table.css` giữ nút compact trên desktop/mobile.
- Resolve order -> chat:
  - Worker chính thêm `GET /api/core/orders/:orderId/chat-target`, đọc `Order Core + Shop Core` trong `apps/worker-api/src/core/shared-data/order-chat-target-core.js`.
  - Route trả `platform/channel`, `shop_id`, `customer_id`, capability chat và reason; không đọc/ghi bảng Chat legacy.
  - OMS chỉ redirect sang `chat-cskh.html?source=oms&order_id=...&context_tab=orders...` khi shop/platform có thể mở Chat mới.
- Chat mới:
  - `apps/fe/js/dashboard/chat/deep-link.js`, `sync.js`, `order-link.js`, `render.js`, `products.js` xử lý URL từ OMS.
  - Nếu tìm được conversation trong Chat Worker `/api/chat/conversations`, Chat mới mở đúng thread rồi tab `Đơn` ưu tiên mã đơn từ OMS.
  - Nếu chưa có conversation, Chat mới vẫn hiển thị order context từ `/api/core/orders/by-conversation/*` và tab `Sản phẩm` đọc Product Core; composer vẫn disabled, không gửi tin.
- Platform behavior:
  - Shopee shop có Chat API/bridge: mở Chat mới và resolve conversation theo `shop_id + customer_id` nếu có.
  - Shopee shop chưa bật Chat API: hiện `Shop chưa bật Chat API`.
  - Lazada shop có Chat API/bridge: mở Chat mới và resolve conversation qua Lazada IM (`/im/session/list`, `/im/message/list`, `/im/message/send`); nếu thiếu token/quyền thì hiện `Lazada Chat API thiếu token/quyền IM`.
  - TikTok/manual/import: không fake gửi thành công; hiện manual/local helper rõ như `TikTok cần mở chat thủ công/local helper` hoặc `Shop manual/import không hỗ trợ chat tự động`.
- Legacy guard:
  - Không restore `chat-marketplace.html`, `fe-chat-marketplace/*`, `worker-chat-marketplace/*`.
  - Worker chính `/api/chat/*` vẫn chỉ trả 410 `legacy_chat_route_disabled`; Chat mới vẫn dùng Chat Worker riêng.

#### Cập nhật hotfix tab Sản phẩm 2026-05-19

Hotfix này khôi phục phần `Sản phẩm` và hành động `Gửi thẻ sản phẩm` cho Chat/CSKH mới sau khi xóa legacy, nhưng không restore bất kỳ runtime Chat legacy nào.

#### Cập nhật Lazada order chat 2026-05-20

- OMS `Nhắn khách` cho Lazada API shop được mở lại theo capability thật từ Shop Core, không còn reason chung `chưa hỗ trợ`.
- Chat Worker Lazada adapter gọi bridge chính thức của Worker chính; bridge dùng Lazada IM `/im/session/list`, `/im/message/list`, `/im/message/send`.
- Nếu thiếu chat token/quyền IM, route trả `token_scope_missing` hoặc lỗi Lazada Chat API rõ; không fake `sent`.
- TikTok vẫn manual/local helper cho tới khi có API chat chính thức hoặc helper an toàn.

- Frontend:
  - `apps/fe/pages/chat-cskh.html` thêm tab `Sản phẩm`.
  - `apps/fe/js/dashboard/chat/products.js` render Product tab, search, related products và capability reason.
  - `apps/fe/js/dashboard/chat/order-link.js` cho phép context tab `products`; `events.js` bắt search/click gửi product card.
- Product context:
  - Sản phẩm liên quan lấy từ Order Core mới qua `/api/core/orders/by-conversation/:conversationId`.
  - Tìm kiếm lấy từ Product Core mới qua `/api/core/products/search`; kiểm trước khi gửi bằng `/api/core/products/by-sku/:sku`.
  - Product Knowledge chỉ được đọc qua Worker chính Core search, không đọc bảng/route Chat legacy.
- Send product card:
  - Chat Worker thêm `POST /api/chat/product-cards/send` trong `apps/chat-worker-api/src/routes/product-cards.js`.
  - Core gửi nằm ở `apps/chat-worker-api/src/core/product-card-core.js`: kiểm conversation, kiểm Product Core, kiểm capability, hỗ trợ `dry_run`, không fallback text.
  - Shopee adapter gọi Worker chính bridge mới `POST /api/internal/chat-bridge/shopee/messages/product-card`; bridge thử SellerChat `message_type=item` rồi `product`.
- Platform behavior:
  - Shopee enable khi `send_capability` là `official_api` hoặc `bridge`, bridge đã cấu hình, và product có item id.
  - Lazada/TikTok/manual/import disable với reason rõ; không fake product card và không gửi live trong test.
- Legacy guard:
  - Không restore `apps/fe/js/dashboard/fe-chat-marketplace/*`, `chat-marketplace.html`, `worker-chat-marketplace/*`.
  - Worker chính `/api/chat/*` legacy vẫn phải trả 410; Chat Worker riêng `/api/chat/*` là hệ mới.
  - Production network của `chat-cskh.html` không được load `fe-chat-marketplace`.
- Deploy/verify:
  - Worker chính `huyvan-worker-api`: `3a8ad03b-a557-4d0c-a149-d60445665e2f`.
  - Chat Worker `shophuyvan-chat-api`: `76fc53b2-e0df-4c8d-9f2b-d1e974a8c42b`.
  - Static UI `shophuyvan-analytics`: `54d8476a-bf9e-4a45-8a6e-49520110f49e`.
  - Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`: desktop `1366x900`, tablet `820x1180`, mobile `390x844` pass tab `Sản phẩm`, search `HV999K241300S`, manual reason, no overflow, no legacy network, no product card send click.
  - API pass: Worker chính `/api/chat/context` và `/api/chat/conversations` 410; Chat Worker `/api/chat/health` 200; Product Core `by-sku/search` 200; product-card dry-run 200 và `sent_to_platform=false`.

#### Cập nhật xóa/cắt hẳn Chat legacy 2026-05-19

Lượt này thay đổi trạng thái cleanup: không giữ legacy chỉ vì còn caller. Caller mới chuyển sang Chat mới/Core, caller cũ bị xóa, route cũ public bị 410 rõ ràng.

##### Frontend đã xóa khỏi runtime

- Xóa `apps/fe/pages/chat-marketplace.html`.
- Xóa `apps/fe/js/dashboard/chat-marketplace-page.js`.
- Xóa `apps/fe/js/dashboard/fe-chat-marketplace-loader.js`.
- Xóa toàn bộ `apps/fe/js/dashboard/fe-chat-marketplace/*`.
- Cắt link `chat-marketplace.html` khỏi landing, dashboard, Profit, Reviews, Zalo chat và service worker; các link còn lại trỏ `chat-cskh.html`.
- Xóa caller OMS `openOrderChatResolver()`/`data-chat-order-open` nên không còn nhánh mở `/api/chat/resolve-order-conversation`.
- Service worker không còn fallback fetch `/api/chat/notifications/latest`.
- Các action Lazada Chat cũ trong Shop Admin đã bị bỏ khỏi UI; route backend tương ứng trả 410.

##### Backend đã xóa hoặc disable

- Xóa `apps/worker-api/src/routes/worker-chat-marketplace/*`.
- Xóa `apps/worker-api/src/core/chat/*`.
- `/api/chat/*` trên Worker chính chỉ còn route 410 `legacy_chat_route_disabled` trong `apps/worker-api/src/routes/marketplace-chat/index.js`.
- `/api/auth/lazada/chat/url` và `/channels/lazada/chat/callback` trả 410 `legacy_chat_auth_disabled`.
- `/api/shops/disconnect-chat-api` trả 410 `legacy_chat_disconnect_disabled`.
- `recordChatWebhook()`, `runChatAiAutoReplyBatch()`, `notifyChatSubscribers()` và `notifyOrderSubscribers()` còn là export tương thích nhưng bị disable, không gửi notification/AI auto reply và không mutate Chat legacy.
- Product knowledge sync chuyển sang `apps/worker-api/src/core/products/product-knowledge-core.js`, không import Chat legacy.

##### Route giữ lại vì thuộc Chat mới

- `apps/chat-worker-api/src/index.js` tiếp tục phục vụ `/api/chat/health`, `/api/chat/settings`, `/api/chat/conversations`, `/api/chat/messages`, `/api/chat/messages/send`, `/api/chat/sync`, `/api/chat/ai/suggest`, `/api/chat/attachments` trên Worker Chat riêng. Đây là Chat mới.
- `apps/worker-api/src/routes/marketplace-chat/shopee-bridge.js` giữ `/api/internal/chat-bridge/shopee/sync` và `/api/internal/chat-bridge/shopee/messages/send` để Chat Worker mới gọi SellerChat API chính thức. Bridge không ghi bảng Chat legacy, không dùng `worker-chat-marketplace`, không tự enrich Shop/Product/Order/Finance.
- `GET /api/internal/chat-bridge/shopee/conversations*` trả 410 `legacy_bridge_read_disabled`; list/messages phải qua Chat Worker mới.
- Chat mới lấy Shop/Product/Order/Finance từ Core: `/api/core/shops`, `/api/core/products/by-sku/*`, `/api/core/orders/by-conversation/*` và Finance Core/`order_analytics` khi cần số tiền.

##### Deploy và kiểm production

- Worker chính `huyvan-worker-api`: `04e42159-a24d-49e9-9e6e-eaea13b7c59b`.
- Static UI `shophuyvan-analytics`: `8c3807de-197a-4daa-81e1-3eb1ac697990`.
- Chat Worker `shophuyvan-chat-api`: không deploy trong lượt này, chỉ chạy test vì không sửa service mới.
- Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`: desktop `1366x900`, tablet `820x1180`, mobile `390x844` đều mở `chat-cskh.html`, load `46/46` hội thoại, click hội thoại và tab `Đơn` thành công.
- Network production: không request `fe-chat-marketplace`, không request `/api/chat/*` của Worker chính, có request Chat Worker `/api/chat/*` và Core `/api/core/orders/by-conversation/*`.
- API production: `/api/chat/context` và `/api/chat/conversations` trên Worker chính trả `410 legacy_chat_route_disabled`; bridge read cũ trả `410 legacy_bridge_read_disabled`; Finance Core ngày `2026-05-18` còn `status=ok`.

Các mục lịch sử bên dưới còn ghi "legacy giữ lại" là trạng thái trước cleanup này, không còn là trạng thái hiện hành.

#### Cập nhật tổng vệ sinh runtime đọc dữ liệu 2026-05-19

Phạm vi lượt này không gửi tin live và không deploy/sửa Chat Worker mới. Cleanup chỉ khóa runtime đọc dữ liệu trong Worker chính và cắt legacy bị nạp sai.

Deploy/verify liên quan:

- Worker chính `huyvan-worker-api`: `5758ca3f-b27d-4c73-bfc1-bbd1885e21f0`; static UI: `697c6142-e9c4-465f-8beb-12b5923616d9`.
- Không deploy Chat Worker vì không sửa service Chat mới; vẫn chạy `npm test` Chat Worker để kiểm syntax.
- Probe cũ `/api/chat/context` đã bị thay bằng 410 trên Worker chính; Chat mới đọc order context qua `/api/core/orders/by-conversation/*`.
- Profit Dashboard production bằng profile `E:\codex-chrome-profiles\shophuyvan-test` không còn `tab-chat`, không nạp `fe-chat-marketplace-loader.js`, không sinh global Chat marketplace.

- Chat mới: `apps/fe/pages/chat-cskh.html` đọc conversation/message từ `apps/chat-worker-api`, còn order/product/shop/finance lấy từ Worker chính qua `/api/core/orders/by-conversation/*`, `/api/core/products/by-sku/*`, `/api/core/shops`.
- `apps/fe/js/dashboard/chat/order-link.js` giữ vai trò link Order Core; không tự map status/fee/product trong frontend.
- Chat legacy `/api/chat/context`, display-card enrich và resolver không còn runtime; Worker chính trả 410 cho `/api/chat/*`.
- Item/order/product context của Chat mới đọc qua Core API, không fallback vào context legacy.
- `profit-dashboard.html` chỉ còn link sang trang Chat riêng, không nạp runtime Chat marketplace trong nền.
- Đã xóa `chat-marketplace.html`, `fe-chat-marketplace/*` và caller `apps/fe/js/modules/oms-actions.js` mở trang legacy.
- Rule giữ nguyên: không dùng raw numeric Shopee/Lazada ID làm tên shop chính; không merge same-SKU khác biến thể/tên/tiền/số lượng; nếu cần phí/lãi cho Chat phải đọc Finance Core/`order_analytics`, không dùng Profit/Income legacy.

#### Cập nhật Shop Display Core 2026-05-18

- Thêm `apps/chat-worker-api/src/core/shop-display-core.js`: Chat Worker chỉ đọc Shop Core từ Worker chính, không tạo bảng tên shop riêng.
- `apps/chat-worker-api/src/routes/conversations.js` enrich response conversation bằng `shop_display_name`, `shop_name_source`, `shop_profile_source`, `shop_name_missing`.
- `apps/fe/js/dashboard/chat/render.js` và `order-link.js` render tên shop bằng `shop_display_name`; raw numeric `shop_id` không còn là label chính cho Shopee.
- `apps/fe/js/dashboard/chat/sync.js` cũng dùng `shopDisplayLabel()` cho trạng thái đồng bộ; `shop_id` chỉ còn dùng trong payload kỹ thuật gửi tới Chat Worker.
- Worker chính lưu snapshot profile tại `shop_core_profiles`; helper chuẩn hóa nằm trong `apps/worker-api/src/core/shops/shopee-profile-core.js`.
- Nếu Shop Core trả thiếu tên hoặc trả tên dạng raw/synthetic, Chat Worker chuyển về `Shop chưa đồng bộ tên` và giữ badge `Thiếu tên shop`.
- Legacy `worker-chat-marketplace` đã xóa; bridge/readback Shopee mới nằm ở `routes/marketplace-chat/shopee-bridge.js` và tên shop cho Chat/CSKH mới đi qua Shop Core.
- `apps/fe/js/dashboard/fe-chat-marketplace/*` đã xóa khỏi runtime thay vì tiếp tục vá label legacy.
- Các field `conversation.shop`, `conversation.shop_id`, `shop.api_shop_id` vẫn được giữ trong payload kỹ thuật để gọi API đúng shop, không dùng làm display name chính.
- Production 2026-05-18: conversation API trả `shop_display_name=GIA DỤNG HUY VÂN` cho `shop_id=170044686` và `shop_display_name=shophuyvan.vn` cho `shop_id=166563639`; `shop_name_source=shopee_shop_api`, `shop_name_missing=false`.
- Deploy Shop Warehouse guard mới: Worker chính `d8e7ae88-a31e-4e2c-8b71-3a95bb4872b3`, Chat Worker `ff2d5b00-9bdb-4f6e-be0f-9825a95875af`, static UI `06d47676-37f9-4a24-a704-646f67e683ae`.
- UI production đã kiểm bằng Chrome profile ShopHuyVan ở `1366x900`, `820x1180`, `390x844`; badge capability không mất và không phát sinh duplicate message trong thread kiểm.

#### Cập nhật Core Data 2026-05-18

- Thêm Worker chính `apps/worker-api/src/routes/core-data/index.js` và `apps/worker-api/src/core/shared-data/core-data-core.js` để tạo nguồn đọc chung Shop/Order/Product/Finance cho Chat/OMS.
- Chat UI mới không còn câu `Chưa nối Order/Product Core`; tab `Đơn` gọi `GET /api/core/orders/by-conversation/:conversationId` rồi render Order Core, item/SKU và badge nguồn dữ liệu.
- `apps/fe/js/dashboard/chat/api.js` tách `chatApi()` cho Chat Worker và `coreApi()` cho Worker chính; production mặc định `SHOPHUYVAN_CORE_API_BASE=https://huyvan-worker-api.nghiemchihuy.workers.dev`.
- Legacy `worker-chat-marketplace` đã xóa; bridge Shopee hiện là module mới không phụ thuộc context legacy.
- File mapping chi tiết mới: `docs/features/core-warehouse.md`, kế hoạch nối tiếp: `docs/features/core-warehouse.md`.
- Deploy verify: Worker chính `c6fc36ec-52e1-4714-8474-f4167598020a`, static UI `6fb0babd-e581-47dd-a6d4-2009c9a45fe3`; Chrome profile `E:\codex-chrome-profiles\shophuyvan-test` pass desktop/tablet/mobile cho tab `Đơn`.

#### Cập nhật Finance Warehouse/Core 2026-05-18

- Lượt Finance không sửa Chat Worker và không gửi tin live.
- Chat order card tiếp tục đọc Order/Product/Finance qua `/api/core/orders/by-conversation/*`; nếu cần số phí/lãi thì nguồn chuẩn là `order_fee_details` và `order_analytics`, không lấy lại helper Profit/Income legacy.
- Profit/Dashboard/Export đã chuyển read-path tài chính sang `order_finance_core`/`order_analytics`; vì vậy Chat không được tạo công thức phí/lãi riêng khi reuse số liệu cho hội thoại.
- `/api/income/*` giữ vai trò lấy nguồn Payment/Finance/readback, không gọi từ Chat UI như nguồn hiển thị lãi lịch sử.
- Lượt này chỉ deploy Worker chính `3605a561-cb25-41eb-be05-25234e1a961b` và static UI `c5da67a2-c3f4-4e9b-8fed-93515743d3a0`; không deploy Chat Worker, không gửi tin live.

#### Cập nhật Order Warehouse/Core 2026-05-19

- Chat đang dùng hướng mới theo xác nhận vận hành; lượt Chat legacy cleanup đã xóa `worker-chat-marketplace` và không gửi tin live.
- Chat UI mới vẫn đọc order qua `apps/fe/js/dashboard/chat/order-link.js` -> `GET /api/core/orders/by-conversation/:conversationId`.
- Worker chính đã gom Order read model vào `apps/worker-api/src/core/orders/read-core.js`; `/api/core/orders/*` nhận `status_label_vi`, `order_status_core`, `source`, `confidence`, `badge` từ cùng helper với OMS wrapper.
- OMS nút legacy `Nhắn khách` không còn gọi `/api/chat/resolve-order-conversation`; caller cũ đã xóa thay vì giữ bridge legacy.
- `chat-marketplace.html` đã xóa; điều kiện hiện tại là production phải tiếp tục pass trên `chat-cskh.html` và Worker chính phải trả 410 cho `/api/chat/*` cũ.

#### Cập nhật duplicate order_items legacy 2026-05-19

- Chat không đổi luồng gửi/đọc tin, không gửi tin live và không sửa UI trong lượt duplicate `order_items`.
- Order card của Chat vẫn đọc Order Core qua `/api/core/orders/by-conversation/*`; nguồn item chuẩn là `orders_v2/order_items`, số tài chính chuẩn đọc từ `order_analytics` khi cần.
- Duplicate exact trong `order_items` được chặn ở Worker chính qua `apps/worker-api/src/routes/orders/order-items-dedupe.js` gọi từ `importOrdersV2()`. Chat không được tự dedupe item trên UI.
- Cleanup production đã xóa `18` dòng duplicate exact sau khi backup, rebuild Finance/Core với `sync_payment=false`; các dòng cùng SKU nhưng khác biến thể/tên/tiền vẫn giữ để Chat hiển thị đúng hàng thật trong đơn.

#### Cập nhật Order auto scan 2026-05-19

- Chat không đổi luồng gửi/đọc tin trong lượt này và không gửi tin live.
- Order card/chat order-link vẫn đọc Order Core qua `/api/core/orders/by-conversation/*`; dữ liệu đơn sau scan phải đi vào `orders_v2/order_items/order_fee_details` trước.
- Shop có API order tự quét qua Open Platform API; shop không API và TikTok chưa có API order chỉ có `browser_sync`, `import_file_sync` hoặc `manual_reference` có log, không ghi nhãn API.
- `marketplace_shop_capability_core` expose `order_sync_mode` và diagnostic quét đơn để UI/admin thấy nguồn đơn của từng shop; Chat nếu cần hiển thị trạng thái shop phải dùng field này thay vì tự đoán từ platform.
- Runner diagnostic nằm ở Shop capability, gồm runner name/schedule/running source/status. Chat hoặc OMS chỉ được đọc field này; TikTok/manual shop nếu local helper/report_worker không chạy phải hiện `Chưa có runner tự động`, không im lặng và không suy luận API.

#### Cập nhật UI Duoke 2026-05-18

- `apps/fe/pages/chat-cskh.html`, `apps/fe/css/dashboard/chat.css`, `apps/fe/js/dashboard/chat/render.js`, `events.js`, `sync.js`, `state.js`, `order-link.js` đã được sửa theo workflow Duoke: rail kênh, inbox có search/unread, thread chat, composer dưới cùng, panel khách/đơn/trạng thái.
- Khác Duoke có chủ đích: UI chỉ bật Shopee trong lượt này; các kênh ngoài phạm vi không được gọi backend. AI không còn được đặt làm tab vận hành trong UI mới của lượt này.
- `sync.js` chỉ gọi `POST /api/chat/sync` khi tìm được conversation Shopee có `sync_capability=polling_api` và truyền `shop_id`; shop manual như `khogiadungcona` chỉ hiển thị manual/import, không bị gọi SellerChat API.
- Attachment live chưa bật: UI gắn badge `Attachment chưa bật`, nút `Tệp` chỉ báo `attachment_bridge_not_ready`, không tạo success giả.
- Static UI production version mới nhất: `06d47676-37f9-4a24-a704-646f67e683ae`; Worker Chat và Worker chính không deploy trong lượt cleanup display legacy này.
- Production verification: desktop `1366x768`, tablet `768x1024`, mobile `390x844` pass bằng Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`.
- Legacy không còn giữ: `chat-marketplace.html`, `fe-chat-marketplace/*`, route legacy Worker chính đã bị xóa hoặc 410. `rg` runtime chỉ được phép còn Chat Worker mới và docs lịch sử.

#### Mục tiêu

Tách Chat/CSKH thành service riêng `apps/chat-worker-api` và UI mới `apps/fe/js/dashboard/chat`, giữ hệ thống cũ ở trạng thái legacy/fallback cho đến khi route mới, UI mới, gửi tin, sync và production verification đều pass.

#### Chiến lược deploy hiện tại

- Code Chat/CSKH vẫn ở mono-repo `shophuyvan-analytics`.
- GitHub repo hiện tại được phép là `skymax2309/shophuyvan-analytics`; repo riêng `zacha030596-dev/shophuyvan-chat` là hướng tương lai, chưa dùng làm blocker.
- Cloudflare deploy bắt buộc dùng profile riêng `shophuyvan-chat-api`, Worker `shophuyvan-chat-api`, D1 `shophuyvan-chat-db`, R2 `shophuyvan-chat-files`.
- Khi deploy Chat chỉ chạy từ `apps/chat-worker-api`, không deploy Worker chính OMS/Dashboard/Finance/Product.
- UI production đã expose ở `https://shophuyvan-analytics.nghiemchihuy.workers.dev/pages/chat-cskh.html`; deploy static từ `apps/fe` không chạy `apps/worker-api`.
- UI production mặc định gọi Chat Worker riêng `https://shophuyvan-chat-api.zacha030596.workers.dev`, không gọi nhầm Worker chính.
- Chat Core là một hệ thống chung; shop có API và shop không API chỉ tách bằng capability `shop_chat_mode`, `send_capability`, `sync_capability` theo `channel + shop_id`.
- Production 2026-05-18 đã deploy lại Worker Chat version `15b7d0bb-5d48-4897-9dea-ec35a69a556b` và static UI version `1d776058-82ed-4d25-ab55-17ddc9fe8d41`.
- Shopee bridge text live đã nối qua Worker chính version `233760a9-2469-4792-8b0d-284457d8f81c`, endpoint nội bộ `POST /api/internal/chat-bridge/shopee/messages/send`, auth bằng secret. Lý do deploy Worker chính: helper `sendShopeeChatOfficial`, token shop Shopee và readback legacy vẫn nằm ở Worker chính.
- Live send qua Chat Worker mới pass và Shopee trả `platform_message_id=2414019124426817905`. Readback legacy đã pass bằng SellerChat API `get_conversation_list` + `get_message`, timestamp Shopee được normalize an toàn và Chat Worker không tạo duplicate theo platform id này.
- Full inbox polling Shopee đi qua `POST /api/chat/sync` của Chat Worker -> `POST /api/internal/chat-bridge/shopee/sync` của Worker chính -> `GET /api/v2/sellerchat/get_conversation_list` -> `GET /api/v2/sellerchat/get_message` cho conversation mới hoặc changed. Chat Worker merge theo `platform_message_id`, cập nhật sync state và không fake success khi Shopee trả lỗi quyền/rate limit.

#### Kết luận audit nhanh

- Trạng thái trước cleanup: Chat cũ từng chia giữa frontend `fe-chat-marketplace`, page Zalo, route `marketplace-chat`, route global `worker-chat-marketplace`, core `apps/worker-api/src/core/chat`, Shopee chat client và tài liệu AI policy.
- Luồng gửi cũ `POST /api/chat/send` chỉ lưu message sau khi gọi adapter gửi thành công hoặc fallback local, frontend sau đó reload hội thoại. Vì vậy tin shop không được append ngay khi CSKH bấm gửi.
- Một số file chat cũ có từ khóa nhạy cảm về token/session/authorization. Không in giá trị ra log; chỉ audit theo tên file và loại rủi ro.
- `apps/chat-worker-api` chưa tồn tại trước refactor này, nên phase đầu tạo service mới song song thay vì sửa sâu Worker chính.

#### File cũ và hướng xử lý

| File cũ | Chức năng hiện tại | Trạng thái | Module mới tương ứng |
|---|---|---|---|
| `apps/fe/pages/chat-marketplace.html` | Trang chat sàn cũ, load split module legacy | legacy/fallback | `apps/fe/pages/chat-cskh.html` |
| `apps/fe/pages/chat-zalo.html` | Trang chat Zalo riêng | migrate sau | `apps/fe/js/dashboard/chat/index.js`, `adapters/zalo.js` |
| `apps/fe/js/dashboard/chat-marketplace-page.js` | Shell trang chat sàn cũ | legacy/fallback | `apps/fe/js/dashboard/chat/index.js` |
| `apps/fe/js/dashboard/chat-zalo.js` | Logic chat Zalo cũ | migrate sau | `apps/fe/js/dashboard/chat/api.js`, `adapters/zalo.js` |
| `apps/fe/js/features/chat-zalo/chat-zalo-inline-1.js` | Mảnh UI/logic Zalo inline | migrate sau | `apps/fe/js/dashboard/chat/render.js`, `events.js` |
| `apps/fe/css/features/chat-zalo/chat-zalo-inline-1.css` | CSS Zalo inline | migrate sau | `apps/fe/css/dashboard/chat.css` |
| `apps/fe/js/dashboard/fe-chat-marketplace-loader.js` | Loader nối các module chat cũ | legacy/fallback | `apps/fe/js/dashboard/chat/index.js` |
| `apps/fe/js/dashboard/fe-chat-marketplace/fe-chat-foundation-state-utils.js` | State, helper, fetch cũ | migrate | `state.js`, `api.js` |
| `apps/fe/js/dashboard/fe-chat-marketplace/fe-chat-conversation-thread-render.js` | Render danh sách hội thoại và thread | migrate | `render.js` |
| `apps/fe/js/dashboard/fe-chat-marketplace/fe-chat-conversations-sync-actions.js` | Load/sync hội thoại, mở thread | migrate | `sync.js`, `state.js` |
| `apps/fe/js/dashboard/fe-chat-marketplace/fe-chat-context-media-guard-send.js` | Guard, media, gửi tin cũ | migrate | `events.js`, `media.js`, `api.js` |
| `apps/fe/js/dashboard/fe-chat-marketplace/fe-chat-message-media-fetch-automation-send.js` | Media, automation fallback | migrate sau | `media.js`, `attachment-core.js` |
| `apps/fe/js/dashboard/fe-chat-marketplace/fe-chat-settings-quick-replies.js` | Cài đặt trả lời nhanh | migrate | `settings.js`, `ai.js` |
| `apps/fe/js/dashboard/fe-chat-marketplace/fe-chat-ai-shop-controls.js` | Điều khiển AI theo shop | migrate | `settings.js`, `ai-policy-core.js` |
| `apps/fe/js/dashboard/fe-chat-marketplace/fe-chat-settings-api-knowledge-panels.js` | Panel knowledge/API | migrate sau | `ai.js`, `customer-core.js` |
| `apps/fe/js/dashboard/fe-chat-marketplace/fe-chat-product-advisory-editor.js` | Tư vấn sản phẩm | migrate sau | `order-link.js`, `ai-policy-core.js` |
| `apps/fe/js/dashboard/fe-chat-marketplace/fe-chat-product-catalog-modal.js` | Modal sản phẩm | migrate sau | `order-link.js` |
| `apps/fe/js/dashboard/fe-chat-marketplace/fe-chat-order-product-actions.js` | Action đơn/sản phẩm trong chat | migrate sau | `order-link.js` |
| `apps/fe/js/dashboard/fe-chat-marketplace/fe-chat-order-product-context-panels.js` | Panel đơn/sản phẩm | migrate sau | `order-link.js` |
| `apps/fe/js/dashboard/fe-chat-marketplace/fe-chat-knowledge-order-sync-base.js` | Knowledge và đồng bộ đơn | migrate sau | `order-link.js`, `ai.js` |
| `apps/fe/js/dashboard/fe-chat-marketplace/fe-chat-context-tab-product-advisory-status.js` | Tab trạng thái tư vấn | migrate sau | `order-link.js` |
| `apps/fe/js/dashboard/fe-chat-marketplace/fe-chat-filters-automation-settings.js` | Bộ lọc và modal automation | migrate | `render.js`, `settings.js` |
| `apps/fe/js/dashboard/fe-chat-marketplace/fe-chat-shop-capability-settings.js` | Trạng thái shop/API | migrate | `settings.js`, route `settings.js` |
| `apps/fe/js/dashboard/fe-chat-marketplace/fe-chat-notification-settings-data.js` | Notification/web push | legacy tới phase riêng | route `settings.js` |
| `apps/fe/js/dashboard/fe-chat-marketplace/fe-chat-realtime-bootstrap.js` | Poll/realtime cũ | migrate | `sync.js` |
| `apps/fe/js/dashboard/fe-chat-marketplace/fe-chat-voucher-rule-setup-panels.js` | Rule/voucher | migrate sau | `ai-policy-core.js` |
| `apps/worker-api/src/routes/marketplace-chat/index.js` | Wrapper export global route chat cũ | legacy/fallback | `apps/chat-worker-api/src/index.js` |
| `apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-index.js` | Loader backend chat cũ | legacy/fallback | route modules mới |
| `apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-notifications-router.js` | Router `/api/chat/*` cũ | migrate | `routes/conversations.js`, `messages.js`, `send.js`, `sync.js`, `ai.js`, `settings.js` |
| `apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-tables-settings.js` | D1 schema/settings cũ | migrate | `conversation-core.js`, `settings.js` |
| `apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-identity-save-message.js` | Lưu conversation/message cũ | migrate | `message-merge.js`, `conversation-core.js` |
| `apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-identity-api-conversation.js` | Chuẩn hóa identity/API conversation | migrate | `identity-core.js`, `conversation-core.js` |
| `apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-message-automation-normalize.js` | Normalize tin automation | migrate | `message-normalize.js` |
| `apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-shopee-timestamp.js` | Normalize timestamp SellerChat seconds/milliseconds/microseconds/nanoseconds/ISO string | active readback | `sync-core.js`, `adapters/shopee.js` |
| `apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-message-media-normalize.js` | Normalize media | migrate | `attachment-core.js` |
| `apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-send-reply-dispatch.js` | Gửi tin qua API/fallback, lưu sau khi gửi | migrate | `send-core.js`, `adapters/shopee.js`, `adapters/lazada.js` |
| `apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-send-parse-media-store.js` | Parse/upload media | migrate | `attachment-core.js`, `routes/attachments.js` |
| `apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-shopee-api-client.js` | Client Shopee chat cũ | migrate | `adapters/shopee.js` |
| `apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-shopee-send-official.js` | Gửi Shopee chính thức | migrate | `adapters/shopee.js` |
| `apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-shopee-bridge.js` | Bridge nội bộ từ Chat Worker mới sang helper SellerChat cũ | active bridge | `adapters/shopee.js` |
| `apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-shopee-sync-canonical.js` | Sync Shopee canonical, hiện phục vụ bridge polling/readback | bridge dependency | `sync-core.js`, `adapters/shopee.js` |
| `apps/worker-api/src/features/shopee/api/chatClient.js` | Client Shopee `chat_client` dùng endpoint chính thức | migrate/giữ tham khảo | `adapters/shopee.js` |
| `apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-lazada-im-sync-send.js` | Lazada IM sync/send | skeleton trước | `adapters/lazada.js` |
| `apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-lazada-automation-api.js` | Lazada automation fallback | legacy/fallback | `adapters/lazada.js` |
| `apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-ai-draft.js` | AI draft cũ | migrate | `ai-policy-core.js`, `routes/ai.js` |
| `apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-ai-auto-reply.js` | Auto reply cũ | legacy khóa live | `ai-policy-core.js` chỉ gợi ý |
| `apps/worker-api/src/core/chat/ai-support-policy-core.js` | Rule chính sách AI | migrate/giữ tham khảo | `ai-policy-core.js` |
| `docs/features/chat-cskh.md` | Chính sách AI support | giữ | `docs/features/chat-cskh.md`, `ai-policy-core.js` |
| `docs/contracts/chat/ai-support-policy-rules.json` | Rule AI dạng JSON | giữ | `ai-policy-core.js` |
| `scripts/check-tiktok-chat-dedupe-cdp.mjs` | Test dedupe TikTok cũ | migrate sau | test sync/dedupe mới |
| `scripts/check-order-chat-resolver-cdp.mjs` | Test link OMS -> chat cũ | giữ để chống regress OMS | `order-link.js` |

#### File có rủi ro secret/session theo tên file

Không in giá trị ra log. Các file dưới đây chỉ được đánh dấu vì có từ khóa token/session/authorization trong code hoặc tên biến:

- `apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-shopee-api-client.js`: token/API auth.
- `apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-shopee-send-official.js`: token/API auth.
- `apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-lazada-im-sync-send.js`: token/API auth.
- `apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-lazada-automation-api.js`: token/session/API auth.
- `apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-send-reply-dispatch.js`: authorization và platform response.
- `apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-api-sync-webpush.js`: push subscription/session.
- `apps/worker-api/src/features/shopee/api/chatClient.js`: Shopee chat auth qua `chat_client`.
- `apps/worker-api/src/core/chat/transport-core.js`: transport/token state.
- `apps/worker-api/src/core/chat/identity-core.js`: identity/session-adjacent keys.

#### Module mới tạo ở phase 1-5

| Module mới | Vai trò |
|---|---|
| `apps/chat-worker-api/src/core/message-normalize.js` | Chuẩn hóa message từ mọi kênh về schema chung |
| `apps/chat-worker-api/src/core/capability-core.js` | Chuẩn hóa capability shop/kênh: API, bridge, browser helper, gửi tay, chưa cấu hình |
| `apps/chat-worker-api/src/core/message-merge.js` | Chống trùng theo `platform_message_id` rồi `client_temp_id` |
| `apps/chat-worker-api/src/core/conversation-core.js` | D1/memory store, conversation, message, settings |
| `apps/chat-worker-api/src/core/send-core.js` | Lưu outbound ngay, gọi adapter khi capability cho phép, cập nhật `sent/failed/manual_pending/queued_for_browser_helper` |
| `apps/chat-worker-api/src/core/sync-core.js` | Shopee inbox polling, sync state, merge inbound/outbound qua adapter khi có `webhook` hoặc `polling_api`, không fake success nếu chỉ browser/manual |
| `apps/chat-worker-api/src/core/ai-policy-core.js` | AI chỉ gợi ý; auto-send tương lai chỉ được xét khi `send_capability` là `official_api` hoặc `bridge` |
| `apps/chat-worker-api/src/core/attachment-core.js` | Metadata attachment/R2, không nhét file trực tiếp vào D1 |
| `apps/chat-worker-api/src/adapters/shopee.js` | Adapter Shopee, chỉ live khi có endpoint cấu hình rõ |
| `apps/chat-worker-api/src/adapters/lazada.js` | Skeleton trả `adapter_not_implemented` |
| `apps/chat-worker-api/src/adapters/tiktok.js` | Skeleton trả `adapter_not_implemented` |
| `apps/chat-worker-api/src/adapters/facebook.js` | Skeleton trả `adapter_not_implemented` |
| `apps/chat-worker-api/src/adapters/zalo.js` | Skeleton trả `adapter_not_implemented` |
| `apps/fe/js/dashboard/chat/*` | UI mới có optimistic send, merge bằng `client_temp_id`, badge capability theo shop/kênh |

#### Điều kiện chuyển legacy sang xóa

Chỉ xóa từng phần legacy khi:

1. Route mới thay thế hoàn toàn route cũ cùng chức năng.
2. UI mới chạy ổn trên mobile/tablet/PC.
3. Gửi tin shop hiển thị ngay, sync không tạo duplicate.
4. `rg` không còn import hoặc gọi runtime tới file legacy đó.
5. Production đã deploy đúng profile `shophuyvan-chat-api` cho Worker, đúng static frontend cho UI, và kiểm thật bằng Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`.

Trạng thái 2026-05-19: `chat-marketplace.html`, `fe-chat-marketplace/*`, `worker-chat-marketplace/*` và `core/chat/*` đã xóa; Worker chính `/api/chat/*` trả 410, Chat Worker riêng tiếp tục phục vụ `/api/chat/*` của hệ mới.

#### Finance/Order Read Contract For Chat Cards 2026-05-19

- Chat order card không tự tính doanh thu, phí hoặc lãi; nếu cần hiển thị số đơn thì đọc Order/Finance Core đã chuẩn hóa.
- Finance taxonomy hiện tách `gross_revenue`, `buyer_total_paid`, Shopee Voucher, seller cofunded voucher, platform funded voucher, actual income, ADS, PiShip và cost setting.
- Không lấy `buyer_total_paid` làm `gross_revenue` khi có platform voucher; không trừ platform funded voucher hoặc shop discount vào lãi của shop.
- PiShip có thể đến từ Payment API (`shipping_seller_protection_fee_amount`) hoặc fallback Cost Setting; UI phải hiển thị nguồn thay vì tự đoán.

#### Shopee Full Inbox Polling 2026-05-18

- Endpoint chính thức dùng cho polling: `GET /api/v2/sellerchat/get_conversation_list` và `GET /api/v2/sellerchat/get_message`.
- Endpoint tham chiếu conversation đơn: `GET /api/v2/sellerchat/get_one_conversation`.
- Timestamp chính thức đã verify runtime: `last_message_timestamp` là Unix nanoseconds; `created_timestamp` là Unix seconds.
- Worker chính normalize bằng `normalizeShopeeTimestamp()` để nhận seconds, milliseconds, microseconds, nanoseconds, numeric string hoặc ISO string; parse lỗi trả rỗng/null có kiểm soát, không throw `Invalid time value`.
- Chat Worker lưu state ở `chat_sync_state` và snapshot theo conversation: `last_synced_at`, `last_success_at`, `last_error_code`, `last_error_message`, `pulled_conversations`, `pulled_messages`, `saved_messages`, `skipped_duplicates`, `sync_cursor`, `last_message_timestamp`.
- Duplicate prevention: `platform_message_id` là khóa ưu tiên; nếu outbound đã `sent` được SellerChat readback lại thì merge vào row cũ, không insert thêm và không hạ status xuống `synced`.
- Production verify shop API `chihuy1984`: lượt 1 `pulled_conversations=20`, `pulled_messages=53`, `saved_messages=53`; lượt lặp `pulled_messages=0`, `saved_messages=0`. `platform_message_id=2414019124426817905` vẫn đúng `1` row, status `sent`.
- Shop chưa API `khogiadungcona`: `shop_chat_mode=manual`, `send_capability=manual_only`, `sync_capability=manual_import`, `error_code=shop_api_not_configured`; không gọi SellerChat API.
- Attachment bridge vẫn chưa bật live; request có attachment trả `attachment_bridge_not_ready`.
### Hotfix automation runner 2026-05-20

- Chat không điều khiển trực tiếp status/detail/label runner; chỉ đọc diagnostic đã đi qua Order Core/Admin.
- TikTok runner control nằm ở local helper `http://127.0.0.1:8765/tiktok-runner/status|pause|resume|stop`, dùng profile automation riêng `E:\shophuyvan-python-automation\profiles\browser\shophuyvan-runner-tiktok`, không dùng profile user `shophuyvan-test`.
- Khi Chat/OMS hiển thị trạng thái đơn TikTok/Shopee manual, nguồn phải là `Order Core`/Seller Center fallback, không gọi API giả và không gửi tin live.
- Label status trong Chat/OMS phải đọc `label_status`, `last_label_error`, `manual_required` từ Core; không gọi legacy `/api/labels/refresh/*` và không tự tạo job Chrome label cũ.
#### OMS/Core Hotfix 2026-05-20

- Chat/CSKH must continue to read order status, label state, finance state and tracking state from Order/Warehouse Core. It must not create a second sync status model or trigger label/order runners directly.
- OMS `order_sync_completeness` is now the shared operator result: `Đã đồng bộ`, `Thiếu dữ liệu tài chính`, `Lỗi tải tem`, `Chờ ví TikTok`, `Cần đồng bộ Seller Center`, `Cần thao tác thủ công`.
- TikTok runner may be queued by Radar in small safe batches when user-enabled and unpaused, profile `E:\shophuyvan-python-automation\profiles\browser\shophuyvan-runner-tiktok`; user profile `E:\codex-chrome-profiles\shophuyvan-test` is UI verification only.
- Shopee API shops (`chihuy1984`, `chihuy2309`, `phambich2312`) and Lazada API shop (`kinhdoanhonlinegiasoc@gmail.com`) must not fall back to Seller Center. `khogiadungcona` is the Shopee Seller Center fallback shop; `0909128999` is TikTok fallback/manual.
- Tracking timeline for order cards should use Core data from `/api/logistics-watch/detail`, not raw browser helper data. Long technical errors stay in diagnostics, not row text.

#### OMS order chat verification 2026-05-20

- OMS opens chat through the Core order chat-target route and Chat Worker bridge. Worker main legacy `/api/chat/context` and `/api/chat/conversations` stay `410`; OMS must not call legacy chat scans.
- Shopee live send from order passed for all API shops with text `ok`:
  - `chihuy1984`, order `260520VCWW63EE`, Chat Worker message `msg_c994adeb-d53e-4270-abec-a9700556d5a5`, Shopee message `2414388038268797297`.
  - `chihuy2309`, order `260520VDAFN735`, Chat Worker message `msg_11199a2e-e15c-47c4-a826-a0bc77e20ddd`, Shopee message `2414388042335093105`.
  - `phambich2312`, order `260520UVFANRBD`, Chat Worker message `msg_180031fe-ed44-4f96-8408-4525d4e14887`, Shopee message `2414388045514441075`.
- Lazada `kinhdoanhonlinegiasoc@gmail.com`, order `525472804102182`, failed safely with `missing_session_id` after read-only sync `/im/session/list` and `/im/message/list` returned no matching session. Do not mark Lazada order-chat send as pass until order/customer maps to an official `session_id`.
- TikTok `0909128999`, order `584104642942568017`, is classified `manual_send_required` / `manual_pending`. It is not live API send and must not show a fake success toast.
- Production browser with Chrome profile `E:\codex-chrome-profiles\shophuyvan-test` opened OMS order `260520VDAFN735`, clicked `Nhắn khách`, landed on `chat-cskh` with order context, and displayed sent `ok` as `Đã gửi`.
- TikTok runner note supersedes the previous one-shot-only wording: `codex_hotfix_final_pause` is legacy and now auto-cleared; Radar may queue small safe TikTok batches when unpaused, still using automation profile `E:\shophuyvan-python-automation\profiles\browser\shophuyvan-runner-tiktok`.

#### OMS order chat stabilization follow-up 2026-05-20

- Lazada order chat now resolves from synced IM data in `marketplace_chat_conversations`, not from a blank/manual conversation fallback and not from a broad `orders_v2` scan.
- Lazada mapping fields returned by `/api/core/orders/:orderId/chat-target`: `order_id`, `shop_id=200166591213`, `shop_key=lazada:200166591213`, buyer/customer id, `session_id`, `conversation_id`, `source`, `confidence`, `missing_fields`.
- Production PASS: order `527394116390561`, session/conversation `200013190561_1_200166591213_2_103`, source `marketplace_chat_conversations:api:order_message_card`, confidence `order_session_confirmed`, sent text `ok`, Chat Worker message `msg_81ec3ec8-f027-46c9-85af-e6de46d3849e`, Lazada platform message `9fbd4NrxXBS0BPAmD68895`.
- Chat Worker Lazada send must reject missing official session/platform conversation id with `buyer_session_mapping_missing`; do not create another blank Lazada conversation as a fake success path.
- Shopee regression PASS from OMS/order context:
  - `chihuy1984` `260520VCWW63EE` -> Shopee message `2414401834649469297`.
  - `chihuy2309` `260520VDAFN735` -> Shopee message `2414401836182552946`.
  - `phambich2312` `260520UVFANRBD` -> Shopee message `2414401837572981105`.
- TikTok order `584104642942568017` remains not pass for live send: official Customer Service API family exists, but this project has no TikTok Chat adapter/token scope configured yet, so production must show `adapter_not_configured` / manual path and never toast `Đã gửi` as success.
- Worker main legacy routes `/api/chat/context` and `/api/chat/conversations` remain `410`.

#### Cập nhật 2026-05-21 - Ranh giới chat với automation order

- Chat/CSKH chỉ đọc Order/Shop/Status/Finance/Label Core; không gọi trực tiếp Python automation hoặc Seller Center để vá màn hình chat.
- Khi Chat cần dữ liệu đơn/tracking/finance/label còn thiếu, dữ liệu phải được đưa vào Warehouse/Core trước qua action automation đúng (`sync_detail`, `sync_finance`, `refresh_status`, `retry_label`) hoặc API Open Platform của shop API.
- Không gửi tin live trong các lượt kiểm automation order/label nếu user không yêu cầu rõ.
---

## 6. Nguồn đã gộp: `chat-social-transport-audit-20260609.md`

### Chat Social Transport Audit - 2026-06-09

#### Scope

- Chatwoot Facebook channel docs: https://developers.chatwoot.com/self-hosted/configuration/features/integrations/facebook-channel-setup/
- Chatwoot GitHub: https://github.com/chatwoot/chatwoot
- zca-bridge GitHub: https://github.com/diendh/zca-bridge
- zca-js GitHub: https://github.com/RFS-ADRENO/zca-js
- Local audited clone: `E:\shophuyvan-runtime\security-audit\zca-bridge-20260609-6209049`
- Audited zca-bridge commit: `6209049fff18273749ed73e2d1d4645bde516dab`

#### Decision

Use Chatwoot as a reference, not as ShopHuyVan's operator UI or source of truth.

ShopHuyVan Chat Core remains the only conversation/message store:

`Facebook/Zalo transport -> shophuyvan-chat-api -> chat_conversations/chat_messages -> existing Chat UI`

Do not deploy a second Chatwoot UI/database for production CSKH unless the user explicitly accepts a separate helpdesk stack and data-ownership change.

#### Facebook

Recommended path: official Meta Messenger API directly in `shophuyvan-chat-api`.

Implemented first pass:

- `apps/chat-worker-api/src/adapters/facebook.js`
- `apps/chat-worker-api/src/routes/webhook-ingest.js`
- `apps/chat-worker-api/src/core/capability-core.js`
- `scripts/test-chat-facebook-adapter.mjs`

Required Cloudflare secrets before real production use:

- `FACEBOOK_VERIFY_TOKEN`
- `FACEBOOK_APP_SECRET`
- `FACEBOOK_PAGE_ACCESS_TOKEN` or `FACEBOOK_PAGE_TOKENS_JSON`

Meta setup notes:

- Webhook callback: `/api/chat/webhook/facebook`
- GET verification uses `hub.verify_token`.
- POST event verification uses `X-Hub-Signature-256` with app secret.
- Subscribe Page to `messages` and related fields after Meta app permission approval.

#### zca-bridge

Audit result: do not integrate wholesale.

Reasons:

- It is designed as `Zalo -> zca-bridge Postgres -> Chatwoot -> Chatwoot DB/UI`.
- That creates a second chat source, against ShopHuyVan Core-first rules.
- It is very new: created 2026-06-04, audited on 2026-06-09.
- It has open owner-created production/security issues:
  - https://github.com/diendh/zca-bridge/issues/1
  - https://github.com/diendh/zca-bridge/issues/2
  - https://github.com/diendh/zca-bridge/issues/3
  - https://github.com/diendh/zca-bridge/issues/4
  - https://github.com/diendh/zca-bridge/issues/5

Useful ideas to borrow:

- Durable outbound queue.
- Dead-letter/retry model.
- OA webhook signature verifier.
- Per-account reconnect/backoff for personal Zalo.
- Media token and archive pattern, but with finite TTL.

Security findings:

- No known malware found by Microsoft Defender scan on the cloned source.
- `npm audit` returned 0 known vulnerabilities for current lockfile.
- Source scan found no `.exe`, `.dll`, `.bat`, `.cmd`, `.ps1`, `.vbs`, `.node`, or `.wasm` files.
- `docker-compose.full.yml` uses `ghcr.io/diendh/zca-bridge:latest`; do not use mutable `latest`.
- Admin cookie is not Secure by default in source.
- Admin setup/login lacks CSRF and rate-limit hardening.
- Chatwoot webhook secret is path-based; prefer HMAC when adapting.
- Default media token TTL is indefinite; ShopHuyVan should set a finite TTL.

#### zca-js

`zca-js` can remove Chrome automation for Zalo personal, but it is not official Zalo API.

Risk:

- Account/session risk: personal accounts may be restricted or banned.
- Stability risk: open issues report duplicate listener messages and WebSocket close code `1006`.
- Data risk: exact duplicate/order bugs can reappear unless Chat Core keeps semantic dedupe.

Relevant open issues:

- https://github.com/RFS-ADRENO/zca-js/issues/348
- https://github.com/RFS-ADRENO/zca-js/issues/347
- https://github.com/RFS-ADRENO/zca-js/issues/333
- https://github.com/RFS-ADRENO/zca-js/issues/351
- https://github.com/RFS-ADRENO/zca-js/issues/215

Recommended next step:

- Build a separate `zalo-zca-sidecar` pilot for one secondary account.
- Keep current browser-helper as rollback.
- Push inbound/outbound only through `/api/chat/browser-helper/push` or a new signed sidecar route.
- Add semantic dedupe in Chat Core before allowing production auto-send.
- Keep AI auto-send off until a real readback loop proves no duplicate, no wrong thread, and no lost session.
---

## 7. Nguồn đã gộp: `archive/chat-legacy-cleanup.md`

### Kế hoạch cleanup legacy Chat/CSKH

Ngày lập: 2026-05-18

#### Cập nhật chốt cleanup 2026-05-19

Quyết định vận hành mới đã thay đổi trạng thái: Chat legacy không còn được giữ chỉ vì còn caller. Lượt cleanup 2026-05-19 đã xóa `chat-marketplace.html`, `fe-chat-marketplace-loader.js`, toàn bộ `fe-chat-marketplace/*`, `routes/worker-chat-marketplace/*`, `core/chat/*` và các script CDP chỉ phục vụ trang legacy. `/api/chat/*` trên Worker chính trả `410 legacy_chat_route_disabled`; route Lazada Chat auth/disconnect cũ trả 410 riêng; bridge giữ lại nằm trong `routes/marketplace-chat/shopee-bridge.js` và thuộc Chat mới. Các mục dưới đây là lịch sử trước khi cleanup này được thực hiện.

#### Nguyên tắc

Không xóa trắng hệ thống chat cũ. Mọi file legacy chỉ được dọn khi route mới, UI mới, gửi tin, sync, mobile/tablet/PC và production verification đều pass.

Chat/CSKH hiện vẫn nằm trong mono-repo `shophuyvan-analytics`; repo riêng cho chat là hướng tương lai. Deploy production phase hiện tại chỉ tách Cloudflare Worker/D1/R2 bằng profile `shophuyvan-chat-api`, không coi remote repo riêng là blocker.

UI mới đã được expose ở `https://shophuyvan-analytics.nghiemchihuy.workers.dev/pages/chat-cskh.html` và gọi Chat Worker riêng `https://shophuyvan-chat-api.zacha030596.workers.dev`. Vẫn giữ legacy cho tới khi đủ parity nghiệp vụ.

#### Cập nhật cleanup sau UI Duoke 2026-05-18

- UI mới `chat-cskh.html` đã được deploy lại và kiểm production desktop/tablet/mobile. Lượt này không xóa file legacy vì chưa có parity đầy đủ cho đơn hàng/sản phẩm/media/notification.
- File đã thay UI mới nhưng vẫn giữ legacy:
  - `apps/fe/pages/chat-marketplace.html`
  - `apps/fe/js/dashboard/fe-chat-marketplace-loader.js`
  - `apps/fe/js/dashboard/fe-chat-marketplace/*.js`
  - `apps/worker-api/src/routes/worker-chat-marketplace/*.js`
- File đề xuất xóa ở lượt sau, sau khi có parity và test pass:
  - `apps/fe/pages/chat-marketplace.html`
  - `apps/fe/js/dashboard/fe-chat-marketplace/fe-chat-conversation-thread-render.js`
  - `apps/fe/js/dashboard/fe-chat-marketplace/fe-chat-conversations-sync-actions.js`
  - `apps/fe/js/dashboard/fe-chat-marketplace/fe-chat-context-media-guard-send.js`
- Không xóa `worker-chat-shopee-send-official.js`, `worker-chat-shopee-sync-canonical.js`, `worker-chat-shopee-bridge.js`, `worker-chat-shopee-api-client.js` vì Shopee bridge/readback production vẫn phụ thuộc.
- Attachment bridge vẫn chưa bật live; mọi cleanup liên quan media phải giữ guard `attachment_bridge_not_ready`.

#### Legacy còn đang được gọi

| Nhóm file | Còn được gọi từ đâu | Điều kiện giữ |
|---|---|---|
| `apps/fe/pages/chat-marketplace.html` | Sidebar/dashboard hiện tại | Giữ đến khi `chat-cskh.html` được deploy production và user chốt thay trang chính |
| `apps/fe/js/dashboard/fe-chat-marketplace-loader.js` | `chat-marketplace.html` | Giữ để không mất luồng CSKH hiện tại |
| `apps/fe/js/dashboard/fe-chat-marketplace/*.js` | Loader legacy | Giữ đến khi UI mới đủ parity các tab hội thoại, đơn hàng, sản phẩm, AI, media |
| `apps/worker-api/src/routes/marketplace-chat/index.js` | Worker chính `apps/worker-api/src/index.js` | Giữ để OMS/dashboard hiện tại không mất `/api/chat/*` |
| `apps/worker-api/src/routes/worker-chat-marketplace/*.js` | Wrapper route legacy | Giữ đến khi chat worker riêng thay production endpoint |
| `apps/worker-api/src/core/chat/*.js` | Worker chính và script kiểm cũ | Giữ đến khi core mới có test tương đương |
| `scripts/check-order-chat-resolver-cdp.mjs` | Kiểm OMS mở chat | Giữ để chống regression link OMS -> chat |
| `scripts/check-tiktok-chat-dedupe-cdp.mjs` | Kiểm dedupe TikTok cũ | Giữ đến khi sync-core mới có test TikTok |

#### Phân loại audit Shopee Chat/CSKH 2026-05-18

Chỉ phân loại trong phạm vi Shopee Chat/CSKH. Chưa xóa destructive vì bridge/readback production vẫn cần một phần helper legacy ở Worker chính.

##### A. Đang còn dùng

| File/nhóm file | Lý do còn dùng |
|---|---|
| `apps/chat-worker-api/src/core/message-normalize.js` | Chuẩn hóa message/conversation mới và sync state. |
| `apps/chat-worker-api/src/core/conversation-core.js` | D1 Chat Worker cho conversation/message/sync state. |
| `apps/chat-worker-api/src/core/message-merge.js` | Chống trùng theo `platform_message_id`, giữ outbound đã `sent`. |
| `apps/chat-worker-api/src/core/sync-core.js` | Điều phối Shopee polling inbox qua adapter bridge. |
| `apps/chat-worker-api/src/adapters/shopee.js` | Adapter Shopee gọi bridge Worker chính. |
| `apps/chat-worker-api/src/routes/sync.js` | Route `POST /api/chat/sync` của Chat Worker. |
| `apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-shopee-bridge.js` | Bridge nội bộ Shopee, gồm gửi text và polling sync. |
| `apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-shopee-timestamp.js` | Normalize timestamp SellerChat an toàn. |

##### B. Legacy nhưng bridge/readback Shopee còn phụ thuộc

| File | Phụ thuộc hiện tại |
|---|---|
| `apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-shopee-sync-canonical.js` | Bridge sync gọi `syncShopeeChatShop()` để chạy `get_conversation_list` và `get_message`. |
| `apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-shopee-send-official.js` | Bridge gửi text live gọi `sendShopeeChatOfficial()`. |
| `apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-shopee-api-client.js` | Ký request và chọn token shop Shopee cho SellerChat. |
| `apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-identity-api-conversation.js` | Normalize conversation/message từ SellerChat API. |
| `apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-identity-save-message.js` | Lưu readback vào bảng legacy Worker chính trước khi trả về Chat Worker. |
| `apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-message-automation-normalize.js` | Helper timestamp/media cũ vẫn được normalize Shopee dùng gián tiếp. |
| `apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-api-sync-webpush.js` | Route `/api/chat/api-sync` legacy còn dùng để kiểm hẹp/readback cũ. |
| `apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-notifications-router.js` | Router legacy vẫn expose bridge nội bộ và `/api/chat/api-sync`. |
| `apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-context-messages-panel.js` | Legacy list message còn giữ cho fallback đọc thread cũ. |
| `apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-webhook-record-list.js` | Webhook/readback legacy còn dùng chung normalize/lưu message. |

Các file trên đã được gắn comment `Deprecated` hoặc là bridge active. Không thêm logic mới vào file deprecated nếu không phục vụ bridge/readback Shopee.

##### C. Đã có module thay thế nhưng chưa xóa

| Legacy | Module thay thế |
|---|---|
| `apps/fe/pages/chat-marketplace.html` | `apps/fe/pages/chat-cskh.html` sau khi UI mới đủ parity. |
| `apps/fe/js/dashboard/fe-chat-marketplace-loader.js` | `apps/fe/js/dashboard/chat/index.js`. |
| `apps/fe/js/dashboard/fe-chat-marketplace/fe-chat-conversation-thread-render.js` | `apps/fe/js/dashboard/chat/render.js`. |
| `apps/fe/js/dashboard/fe-chat-marketplace/fe-chat-conversations-sync-actions.js` | `apps/fe/js/dashboard/chat/sync.js` và `POST /api/chat/sync`. |
| `apps/fe/js/dashboard/fe-chat-marketplace/fe-chat-context-media-guard-send.js` | `apps/fe/js/dashboard/chat/events.js`, `media.js`, `api.js`. |
| `apps/worker-api/src/routes/marketplace-chat/index.js` | `apps/chat-worker-api/src/index.js` khi route Chat mới thay thế hoàn toàn. |
| `apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-send-reply-dispatch.js` | `apps/chat-worker-api/src/core/send-core.js` và `routes/send.js` cho Chat Worker mới. |

##### D. Rác/test/mock/fake-success cần xử lý ở lượt sau

Chưa xóa trong lượt này. Các candidate chỉ được xử lý sau khi đã có mapping thay thế và test production pass:

- Script kiểm tạm theo prefix `check-chat-core-*` chỉ giữ nếu còn phục vụ regression Chat Worker mới.
- Các seed/test data cũ trong D1 phải xóa theo prefix rõ, không xóa bằng wildcard rộng.
- Route hoặc script nào tạo `manual_pending`, `queued_for_browser_helper`, mock send hay fake success phải được rà riêng trước khi xóa; lượt này không phát hiện fake success mới trong Shopee bridge vì attachment vẫn trả `attachment_bridge_not_ready` và API lỗi được trả thật.

#### File đã có module thay thế phase 1-5

| Legacy | Thay bằng |
|---|---|
| `worker-chat-send-reply-dispatch.js` | `apps/chat-worker-api/src/core/send-core.js`, `routes/send.js` |
| `worker-chat-message-automation-normalize.js` | `apps/chat-worker-api/src/core/message-normalize.js` |
| `worker-chat-identity-save-message.js` | `apps/chat-worker-api/src/core/message-merge.js`, `conversation-core.js` |
| `worker-chat-notifications-router.js` route tối thiểu | `apps/chat-worker-api/src/routes/*.js` |
| `fe-chat-context-media-guard-send.js` phần send | `apps/fe/js/dashboard/chat/events.js` |
| `fe-chat-conversation-thread-render.js` | `apps/fe/js/dashboard/chat/render.js` |
| `fe-chat-conversations-sync-actions.js` | `apps/fe/js/dashboard/chat/sync.js` |

#### Chờ xóa sau

Không xóa trong phase này. Danh sách chờ xóa chỉ được chuyển thành PR cleanup khi:

1. `rg "fe-chat-marketplace|worker-chat-marketplace|marketplace-chat"` không còn hit runtime trong trang mới và worker chat mới.
2. Route mới thay thế đủ:
   - `GET /api/chat/conversations`
   - `GET /api/chat/conversations/:id/messages`
   - `POST /api/chat/messages/send`
   - `POST /api/chat/sync`
   - `POST /api/chat/ai/suggest`
   - `GET/POST /api/chat/settings`
3. Gửi Shopee có phản hồi thật từ endpoint chính thức hoặc bị chặn rõ bởi quyền/API, không có fake success.
4. Sync inbound và outbound không tạo trùng message.
5. Mobile/tablet/PC pass trên production.
6. OMS/dashboard cũ mở được bình thường sau deploy.

#### Test bắt buộc trước khi cleanup

- `node --check` toàn bộ JS chat mới và file legacy bị chạm.
- `npm test` nếu package có script test.
- Chạy lệnh kiểm mojibake theo mẫu trong `AGENTS.md` và phân loại hit thật, hit false-positive do tiếng Việt hợp lệ.
- Test gửi tin local: message shop xuất hiện ngay bằng `client_temp_id`.
- Test adapter lỗi: message chuyển `failed`, có nút gửi lại.
- Test sync message có `platform_message_id`: merge vào message cũ, không duplicate.
- Kiểm mobile/tablet/PC.
- Nếu deploy: xác nhận profile `shophuyvan-chat-api`, Cloudflare account `39cf0fe9b3eda88bda53e369770cabeb`, Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`.
- GitHub mono-repo `skymax2309/shophuyvan-analytics` được phép ở phase hiện tại; vẫn phải chặn nếu deploy nhầm Worker chính `DuAn_shophuyvan-analytics`.

Kết quả 2026-05-18: production UI mới pass 390/820/1366px với đủ badge capability, safe send `sending -> failed`, retry button và sync không duplicate. Production đã kiểm thêm `manual_pending` và `queued_for_browser_helper`; test data prefix `codex_cap_` đã dọn khỏi D1. Chưa xóa legacy vì chưa nối live Shopee bridge và chưa đủ parity tất cả tab cũ.
## Update 2026-06-24 - Chat reads Product Core bundle_contents facts directly

- Product Core now treats combo/included-accessory facts as approved Product Knowledge with `knowledge_type=bundle_contents` and normalized `structured_facts_json`.
- Chat Product Context reads that fact after product match and answers direct yes/no for included/excluded accessory questions such as `có kèm bóng đèn không`.
- If Product Core has not been populated for that SKU/model yet, Chat keeps the existing safe matched-product reply and does not invent combo contents.
