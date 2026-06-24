#### 2026-06-24 - Product Core now owns Shopee mart/outlet eligibility fact

- New Product Core endpoint:
  - `POST /api/products/shopee-outlet-eligibility`
- New Core behavior:
  - Shopee `catalog-write-preview` now carries `write_lane.outlet_eligibility` instead of leaving mart/outlet support as an implicit operator assumption.
  - `shopee-outlet-mapping`, `shopee-outlet-publish`, and `shopee-batch-task-result` now attach the same `outlet_eligibility` block in response payloads.
  - Failed official probes are now logged into `marketplace_product_action_logs` with `action_status=error`, so Product Core keeps the permission evidence.
- Production readback:
  - `POST /api/products/shopee-outlet-eligibility` for `chihuy1984` returns:
    - `snapshot_status=confirmed`
    - `shop_structure=standard_shop`
    - `mapping_permission_status=api_permission_missing`
    - `block_code=shop_not_mart_or_outlet`
  - Product Core resolver now also accepts `shop_display_name` from Chat/Product UI by mapping it through `shop_core_profiles` before resolving the live capability row.
  - `POST /api/products/catalog-write-preview` for Shopee now returns:
    - `summary.outlet_eligibility_status`
    - `summary.outlet_eligible`
    - `summary.outlet_block_code`
    - `write_lane.outlet_eligibility`
- Current meaning:
  - Product Core can now say directly:
    - shop nay khong phai mart/outlet
    - app nay chua co quyen mapping mart/outlet
  - This is now data-backed in Core, not only a note in docs or a transient API error.

#### 2026-06-24 - Shopee mart/outlet official lane is now wired in Product Core

- New Product Core routes:
  - `POST /api/products/shopee-outlet-mapping`
  - `POST /api/products/shopee-outlet-publish`
  - `POST /api/products/shopee-batch-task-result`
- Official endpoints wired:
  - `v2.product.get_mart_item_by_outlet_item_id`
  - `v2.product.publish_item_to_outlet_shop`
  - `v2.product.batch_publish_item_to_outlet_shop`
  - `v2.product.get_batch_task_result`
- Core normalization:
  - `dry_run=true` remains the default.
  - Live submit requires `confirm_write=true`.
  - `seller_stock` is stripped from outlet publish payload because Shopee ignores stock on outlet publish.
  - Route writes compact action logs into existing `marketplace_product_action_logs`; no new heavy D1 storage lane was added.
- Production readback on 2026-06-24:
  - `batch_publish_item_to_outlet_shop` dry-run returned normalized payload and confirmed stock stripping.
  - Live probe with fake IDs hit official endpoint and returned `product no found`, proving the worker lane reaches Shopee.
  - `get_batch_task_result` hit official endpoint and returned `task ID invalid` for probe `task_id=1`.
  - `get_mart_item_by_outlet_item_id` hit official endpoint and returned `error_api_permission` for current app/shop probe.
- Current endpoint matrix:
  - `batch_publish_item_to_outlet_shop`: `available_and_wired`
  - `get_batch_task_result`: `available_and_wired`
  - `get_mart_item_by_outlet_item_id`: `wired_but_api_permission_missing`
  - `publish_item_to_outlet_shop`: `wired_in_client_not_opened_as_primary_lane`; Product Core uses batch publish lane to match task-result/readback flow.

#### 2026-06-24 - Shopee Finance support field + Product Core write-lane update

- Shopee Finance Core now treats platform-funded customer support as the combined raw set `voucher_from_shopee + shopee_discount + coins + ads_voucher_discount`.
- New Finance Core fact: `ads_voucher_discount_amount` with source/confidence metadata.
- `POST /api/income/shopee/fee-discounts` now returns:
  - `ads_voucher_discount`
  - `ads_voucher_discount_orders`
  - `shopee_support_total` including `ads_voucher_discount`
- `POST /api/products/catalog-write-preview` for Shopee now returns top-level `write_lane` contract from Product Core so the system can distinguish:
  - `single_item_direct_call`
  - `grouped_direct_calls_required`
  - `mapping_resolution_required`
  - `outlet_batch_task_required`
- Official Shopee outlet contract now documented directly in Product Core preview metadata:
  - `v2.product.get_mart_item_by_outlet_item_id`
  - `v2.product.batch_publish_item_to_outlet_shop`
  - `v2.product.get_batch_task_result`
  - stock rule on outlet publish: request stock is ignored by Shopee during outlet publish.
- Repo hygiene in this phase:
  - extracted promo-price route logic to `apps/worker-api/src/routes/products/promo-price-routes.js`
  - `apps/worker-api/src/routes/products/products-handler.js` is back under `30KB`
# Marketplace API và Endpoint

Tài liệu hợp nhất cho endpoint progress, checklist, quyền Shopee và audit hành động thật.

> Tài liệu này được hợp nhất ngày 2026-06-12. Nội dung nguồn được giữ nguyên theo từng mục để không mất lịch sử.

## Danh sách nguồn cũ

- `docs/marketplace-endpoint-progress.md`
- `docs/marketplace-endpoint-master-checklist.md`
- `docs/api-endpoint-notes.txt`
- `docs/shopee-real-action-audit.md`
- `docs/shopee-required-permissions.md`

---

## 1. Nguồn đã gộp: `marketplace-endpoint-progress.md`

#### 2026-05-31 - Progress update: Flash Sale đã có sản phẩm + dọn sạch record lỗi 0 item

- Shop: `chihuy1984` (Shopee API).
- Deploy Worker: `e99fe8bb-d975-4a8e-92f5-e1404ff846fa`.
- Live-write verify:
  - `POST /api/discounts/flash-auto/run` với `force_submit=true` trả `live_write_sent=true`.
  - Run gần nhất submit thành công `items_submitted=2` và `items_submitted=3`; không còn lỗi `exceed the max number of item limit per promotion`.
- Readback verify:
  - 5 chương trình upcoming hiện có item thật (readback theo slot: `2`, `2`, `6`, `7`, `8`).
- Cleanup lỗi 0 item:
  - Từ local read-model có `28` upcoming `item_count=0`.
  - Xóa thật trên sàn được `2`; còn lại `26` trả `shop_flash_sale_not_exist` (đã không còn trên sàn).
  - Đã xóa cache stale bằng `POST /api/discounts/promotion-cache/delete` (`confirm=DELETE_CACHE_ONLY`) cho toàn bộ stale IDs.
  - Sau cleanup local: upcoming `5`, zero-item `0`.
- Sync chéo Shopee API:
  - `POST /api/discounts/shopee/promotions/sync` trả `status=ok`.
  - Snapshot live từ Shopee: upcoming `5`, zero-item `0`.
- Endpoint matrix:
  - Shopee Flash Sale family: `available` + đang dùng live-write/readback.
  - Lazada Flash Sale family: `endpoint_not_available` (không đổi).
- Quyền/token:
  - Không phát sinh `api_permission_missing` hoặc `token_scope_missing` trong lượt này.
#### 2026-05-31 - Progress update: deleted faulty flash sales (0 items)

- Shop: `chihuy1984` (Shopee API).
- Action: remove faulty flash sale programs with `enabled_item_count=0` on type=1 list.
- Result: `24` targets, `24` deleted, `0` failed.
- Remaining type=1 list: 1 program with `enabled_item_count=1`.
#### 2026-05-31 - Progress update: prevent false-success when 0 item accepted

- Added runtime guard `no_items_added` for Shopee Flash Sale add-items response.
- `items_submitted` now tracks accepted units from Shopee, not raw attempted units.
- Deploy version: `9bf6f3a5-9705-405a-96ea-20e1e6b2f8e5`.
#### 2026-05-31 - Flash Sale progress: fixed timeslot call + flash_sale_id contract

- Status: `in_progress_verified_api`.
- Done in this phase:
  - Fixed `flash-deal-endpoints.js` to resolve `timeslot_id -> flash_sale_id` before read/update/delete item routes.
  - Added admin guard for `POST /api/discounts/flash-deal/items/add`.
  - Added `empty_item_payload` guard before Shopee mutation calls.
  - Fixed `/api/discounts/flash-deal/timeslots` default params (`start_time/end_time`) to satisfy Shopee validation.
- Production evidence:
  - Before fix: `/api/discounts/flash-deal/timeslots?shop=chihuy1984` -> `400 shop_flash_sale_param_error`.
  - After fix/deploy: same endpoint -> `200` with `timeslots[]`.
  - `/api/discounts/flash-auto/logs?shop=chihuy1984&limit=3` still shows live-write records (`live_write_sent=1`).
- Endpoint matrix:
  - Shopee Flash Sale family: `available` and used.
  - Lazada Flash Sale family: `endpoint_not_available` (public docs không có họ endpoint tương ứng).
- Deploy version:
  - Worker: `e10ec7c9-1b21-4f04-8510-7473f1ec5af4`.
- Remaining:
  - Production UI verify mobile/tablet/desktop cho nút `Chạy ngay` chưa hoàn tất do môi trường hiện tại thiếu Playwright Chrome Extension.
  - Cần chạy verify trực tiếp bằng profile `E:\codex-chrome-profiles\shophuyvan-test` khi browser control khả dụng.
#### 2026-05-30 - Flash Sale auto endpoint progress update

- Task: fix lỗi FlashSale run-now gọi sàn thất bại (`error_not_found`).
- Checked endpoint: Shopee Open Platform `shop_flash_sale/*`.
- Code status: `deployed_partial_verified` (adapter đã đổi sang `shop_flash_sale` và đã deploy).
- API shops impacted: `chihuy1984`, `chihuy2309`, `phambich2312`.
- Non-API shop handling: `kinhdoanhonlinegiasoc` vẫn giữ trạng thái không chạy Flash Sale API.
- Permission status: `partial_verified` (không thấy `api_permission_missing/token_scope_missing` trong lần chạy sample, nhưng cần verify thêm UI thực tế).
- Fallback status: chưa fallback Seller Center.
- Production readback: `POST /api/discounts/flash-auto/run/batch` shop `chihuy1984` trả `prepared`, `timeslot_id=274064455839744`, `items_submitted=40`; logs mới ghi nhận không còn `error_not_found`.
- Deploy versions: Worker `b70fe800-7b2d-420b-a96e-b5e52a1ea5e3`; static `61a5c7c1-00b8-4575-9fe8-b09a58701e95`.
- Next step: verify UI production 3 viewport + thao tác run-now trên trang thật bằng profile `shophuyvan-test`, sau đó chốt trạng thái `done`.
##### 2026-05-28 - Zalo/Facebook social policy và Zalo local bridge

- `Phạm vi`: Chat/CSKH social channels; không thêm endpoint marketplace chính thức mới.
- `Đã dùng`: Zalo local browser helper `http://127.0.0.1:8794/api/shophuyvan-chat/send` và Chat Worker `/api/chat/browser-helper/push`; policy check `/api/chat/policy/check` có `channel=zalo/facebook` để skip restricted keywords của sàn.
- `Shop có API`: Shopee/Lazada/TikTok vẫn giữ policy marketplace và capability gửi hiện có; không đổi endpoint official.
- `Shop không API/social`: Zalo dùng browser-helper bridge local, không gắn nhãn official API. Facebook hiện đánh dấu `social riêng`, chưa có live-send bridge trong lượt này.
- `Thiếu quyền/không có endpoint`: không phát sinh `api_permission_missing`, `token_scope_missing`, `endpoint_not_available`; Zalo official chat endpoint chưa dùng, fallback là local browser helper đã được operator đăng nhập.
- `Deploy/verify`: Chat Worker `e2d8803c-b534-4581-bdd9-7fe7378365b4`, static `46b0e809-2c05-4c54-a615-03612feafce9`; production policy readback Zalo allowed, Shopee blocked đúng.

##### 2026-05-28 - Chat AI phase 2/3/4 auto-simple và duyệt học

- `Xong`: phase 2 gắn context Chat + Order/Product Core vào Gemini prompt và lưu bằng chứng trong `prompt_context`.
- `Xong`: phase 3 bật `CHAT_AI_MODE=auto_simple`; auto-send chỉ xảy ra với intent `order_status_simple/product_info_simple`, context đủ, không warning/risk và capability là `official_api/bridge`.
- `Xong`: phase 4 thêm UI evidence `AI đã soạn từ dữ liệu đã kiểm`, nút `Duyệt học` lưu knowledge và `Hủy học` gọi `/api/chat/ai/reject`.
- `Endpoint`: không thêm endpoint marketplace mới; endpoint dùng là Chat Worker AI/internal + Worker Core read-only đã có.
- `Readback`: `/api/chat/ai/status` active `gemini_key_count=2`; dry-run 3 hội thoại thật mode `auto_simple` nhưng `auto_send=false` vì không đủ điều kiện simple hoặc còn warning/risk; `/api/chat/ai/reject` trả `final_state=rejected`.
- `Deploy/verify`: Chat Worker `62809e20-a2d0-4f1f-a407-2c4212eb6ca9`; static `59c78837-7637-4bda-8130-afa431ea3d59`; UI `/pages/chat-cskh.html` pass desktop/tablet/mobile, `overflowX=false`, không lộ raw/debug/mojibake.
- `Đã xử lý tiếp`: Product Core search theo tên dài K75 đã hết warning đọc dữ liệu sau Worker chính `204213c9-6b18-4b49-8c73-50712e17ec4c`; auto-simple vẫn chỉ tự gửi khi intent đủ rõ.

##### 2026-05-28 - Chat AI Context Builder đọc Core cho Gemini

- `Xong`: thêm `buildAiReplyContext()` để Gemini nhận context sạch từ Chat Core + Order/Product Core, không tự đọc raw DB và không tự bịa giá/tồn/trạng thái.
- `Xong`: bắt mã đơn/SKU/tên sản phẩm từ hội thoại; gọi `GET /api/core/orders/:orderId`, `GET /api/core/orders/by-conversation/:conversationId`, `GET /api/core/products/by-sku/:sku`, `GET /api/core/products/search`.
- `Xong`: prompt_context lưu bằng chứng AI đã dùng dữ liệu nào: `order_context_count`, `product_context_count`, `order_codes`, `product_queries`, `core_context_warnings`, `context_risk_flags`.
- `Xong`: khóa phase này bằng `CHAT_AI_MODE=suggest_only`; production trả `auto_send=false`, `policy_status=needs_review` dù conversation Lazada có `send_capability=bridge`.
- `Endpoint`: không thêm endpoint marketplace mới; chỉ dùng endpoint Core read-only đã có. Shopee/Lazada API shop đọc Core/snapshot; no-API shop đọc dữ liệu đã nhập Warehouse/Core.
- `Readback`: `/api/chat/ai/status` active, `gemini_key_count=2`; dry-run hội thoại Lazada `lazada_200166591213_200001352163_1_200166591213_2_103` trả `order_count=1`, `product_count=3`, `order_codes=["529065767452163"]`, `auto_send=false`.
- `Deploy/verify`: Chat Worker `6021d457-6ab8-431a-9497-a057192f6fcc`; test pass `npm run check`, `node scripts/test-chat-ai-context.mjs`, `node scripts/test-chat-ai-policy.mjs`.
- `Đã xử lý tiếp`: Product Core search theo tên dài K75 trả `matched_product_core`; SKU lookup vẫn có dữ liệu và Chat prompt không còn warning search tên dài.

##### 2026-05-28 - Chat/AI Gemini key append fix

- `Xong`: sửa Chat Worker để thêm Gemini key mới không xóa danh sách key đã lưu; `gemini_api_keys_input` append + dedupe + giới hạn 5 key.
- `Xong`: Settings UI đổi label/placeholder/toast thành thao tác thêm key mới, hiển thị rõ `Key cũ vẫn được giữ`.
- `Endpoint`: không thêm endpoint marketplace mới; dùng Chat Worker `GET /api/chat/ai/status` và `POST /api/chat/settings`.
- `Readback`: production `/api/chat/ai/status` active, `gemini_key_count=2`; không thêm key giả vào production.
- `Shop có API`: Shopee/Lazada bridge/capability giữ nguyên; AI chỉ dùng key pool Gemini đã lưu. `Shop không API`: không gắn nhãn gửi API.
- `Deploy/verify`: Chat Worker `fde42ef4-81ce-4c38-afdc-696a6563d956`, static `399e0247-08e2-4cf6-89e0-ad2b9e9bbdfa`; production Settings desktop/tablet/mobile `overflowX=false`, không mojibake/undefined.

##### 2026-05-28 - Chat/AI key count, học AI và auto-reply

- `Xong`: Settings tab AI hiển thị số key Gemini đã lưu ngay trong card Gemini; production đang đọc `Đã lưu 1/5 key Gemini`.
- `Xong`: lưu API Gemini với textarea trống không còn xóa key cũ; test Gemini dùng key đã lưu nếu không nhập key mới.
- `Xong`: khi nhân viên gửi thành công câu trả lời dựa trên gợi ý AI, Chat UI gọi `/api/chat/ai/approve` để lưu vào `ai_knowledge_base`.
- `Xong`: cron Chat Worker thêm auto-reply guard, chỉ gửi khi quá `auto_reply_minutes`, policy approved, không có từ khóa/pattern cấm, và capability live-send là `official_api` hoặc `bridge`.
- `Endpoint`: không thêm endpoint marketplace mới; endpoint dùng là Chat Worker settings/AI/knowledge/approve nội bộ. Shopee/Lazada/TikTok bridge giữ nguyên.
- `Readback`: `/api/chat/ai/status` active, key count `1`; `/api/chat/settings` `allow_auto_send=true`, `auto_reply_minutes=5`; D1 read-only có 47 candidate tại thời điểm kiểm.
- `Deploy/verify`: Chat Worker `c99b6b56-2f04-442a-8c51-61cf2cb2c8f8`, static `0c59ad14-b97f-4998-9cf2-28ceb2ac2784`; production Settings desktop/tablet/mobile `overflowX=false`, không mojibake, không `[object Object]`.

##### 2026-05-28 - Chat policy chặn SĐT/website

- `Xong`: Chat Worker có pattern hệ thống chặn định dạng số điện thoại Việt Nam và định dạng website/domain, không phụ thuộc chỉ vào keyword `sdt`, `web`, `website`.
- `Xong`: Settings preview và Chat composer đều gọi `/api/chat/policy/check`; khi nhập `0909128999 shophuyvan.vn`, UI báo bị chặn và không append/gửi tin.
- `Endpoint`: không thêm endpoint marketplace mới; route mới là internal Chat Worker policy check. Shopee/Lazada/TikTok capability và bridge giữ nguyên.
- `Shop có API`: policy chạy trước khi gọi official API/bridge. `Shop không API`: policy chạy trước draft/helper/manual flow.
- `Deploy/verify`: Chat Worker `d5d674e4-7d2b-46e4-9cd8-b0beab88a969`, static `95b003c3-efc4-4acb-adbf-cce91f8c6696`; API readback pass; production `/settings` và `/pages/chat-cskh` pass desktop `1366x900`, tablet `820x1180`, mobile `390x844`, `overflowX=false`.

##### 2026-05-28 - Trang chủ thêm lối tắt Cài đặt Chat

- `Phạm vi`: static UI trang chủ `/`; không thêm endpoint marketplace mới và không đổi backend Chat Worker.
- `Xong`: lưới `Truy cập nhanh` có card `Cài đặt Chat` trỏ tới `/settings` để chỉnh AI/Gemini, thông báo, từ khóa và cấu hình Chat nhanh hơn.
- `Endpoint`: không phát sinh Shopee/Lazada/TikTok endpoint mới; vẫn dùng Chat Worker settings hiện có khi người dùng vào trang `/settings`.
- `Shop có API`: Shopee/Lazada giữ capability/bridge hiện tại; không dùng Seller Center fallback.
- `Shop không API`: TikTok/manual/browser-helper giữ fallback hiện tại; không gắn nhãn API mới.
- `Deploy/verify`: static `shophuyvan-analytics` version `355b02f9-ee19-470e-a7cc-7e78af8a5e61`; production `/` desktop/tablet/mobile pass `overflowX=false`, bấm card mở `/settings`.

##### 2026-05-28 - Khuyến mãi sàn tab con cho Flash Sale tự động

- `Xong`: `pages/promotions.html` quay lại đúng vai trò trang cha `Khuyến mãi sàn`; Flash Sale tự động là tab con trong cùng trang, không còn thay toàn bộ menu bằng một màn hình Flash riêng.
- `Xong`: tab con gồm `Flash Sale tự động`, `Tổng quan`, `Shopee giảm giá`, `Voucher`, `Combo`, `Mua kèm`, `Lazada`; bấm module khuyến mãi mở lại danh sách chương trình, bấm Flash Auto quay về panel cài đặt tự động.
- `Endpoint`: không thêm endpoint marketplace mới trong lượt UI này; vẫn dùng các route Flash Auto đã nối trước đó `/api/discounts/flash-auto/*` và Shopee Flashdeal `/api/v2/flashdeal/*`.
- `Shop có API`: Shopee `chihuy1984`, `chihuy2309`, `phambich2312` tiếp tục đi Worker API/Shopee Flashdeal; Lazada `kinhdoanhonlinegiasoc` vẫn disabled cho Flash Auto, không gắn nhãn API Flash Sale giả.
- `Deploy/verify`: static `shophuyvan-analytics` version `1103b251-13c0-4179-ada6-f98b54dacd3d`; production desktop `1440x900`, tablet `820x1180`, mobile `390x844` pass `overflowX=false`, có tab con, không còn layout `.flash-auto-shell`, bấm `Chạy ngay` hiện toast `Lần thử 1/6 - đang gọi sàn...`.
- `Còn mở`: Shopee Flashdeal timeslot/live-write vẫn đang bị `error_not_found` từ production endpoint nên chưa có `verified=true`.

##### 2026-05-28 - ADS automation ROAS toàn chiến dịch và bật lại campaign

- `Xong`: tab `Cài đặt` không còn panel thao tác thủ công; ROAS mục tiêu là setting tự động áp dụng toàn bộ chiến dịch (`roas_target`) và readback production giữ đúng giá trị cũ `20`.
- `Xong`: bật lại campaign đã tạm dừng được điều khiển bởi `auto_resume_enabled`, `resume_roas_multiplier`, `resume_stock_multiplier`, `max_resume_per_day`; Evaluation Engine đã chặn resume khi toggle tắt hoặc quá giới hạn bật lại.
- `Endpoint`: không thêm endpoint marketplace mới; dùng Worker route hiện có `/api/ads/automation/settings` và cron/evaluation engine. Không live-write ADS trong lượt này.
- `Shop có API`: Shopee/Lazada giữ luồng Open Platform/Worker/Core hiện có. `Shop không API`: fallback giữ nguyên, không gắn nhãn API mới.
- `Deploy/verify`: Worker `661da300-3a63-4ff0-91c8-ea7ae1055c4c`, static `9ddf1c73-03b7-44f1-8a72-de13bd7ec7c8`; production desktop/tablet/mobile pass, không còn panel thủ công, có ROAS target và auto resume toggle.
- `Còn mở`: nợ file lớn ADS cần tách module riêng; test tổng `scripts/test-ads-operations-ui.mjs` còn fail ở Promotion UI ngoài scope.

##### 2026-05-28 - ADS redesign Cài đặt/Cần xử lý/Lịch sử

- `Xong`: tab ADS đổi tên theo UI vận hành, tab Cài đặt chia 4 bước, tab Cần xử lý gộp trạng thái/hành động dễ scan, tooltip ROAS/ACOS bật trên desktop/tablet/mobile.
- `Xong`: chart `Xu hướng 7 ngày` dùng riêng dữ liệu 7 ngày gần nhất từ `/api/ads/dashboard`; production hiển thị đủ 05-22 -> 05-28, không còn làm mờ do chỉ lấy filter hôm nay.
- `Endpoint`: không thêm endpoint marketplace mới; không live-write; không đổi quyền/token. Route đã dùng là route Worker API hiện có `/api/ads/dashboard`, `/api/ads/campaign-guard/overview`, `/api/ads/automation/*`.
- `Shop có API`: Shopee/Lazada giữ luồng Open Platform/Worker/Core hiện có. `Shop không API`: fallback giữ nguyên, không gắn nhãn API mới.
- `Deploy/verify`: static `shophuyvan-analytics` version `ba350301-eb6e-4003-bc95-d328c1668942`; production desktop `1440x900`, tablet `820x1180`, mobile `390x844` pass `overflowX=false`, chart đủ 7 ngày, Top SKU không overlap, Cài đặt có 8 step/status, tooltip mở được.
- `Còn mở`: nợ tách file lớn ADS (`ads-end-user-ui.js`, `ads-page.css`) cần lượt refactor riêng sau khi chốt UI.

##### 2026-05-28 - Chat/CSKH AI settings UI save button

- `Phạm vi`: chỉ sửa static UI panel `Cài đặt AI`; không thêm endpoint marketplace mới và không đổi adapter gửi/sync sàn.
- `Đã dùng`: Chat Worker `/api/chat/settings` để lưu Gemini/API settings, từ khóa và bộ nhớ AI. Desktop production bấm `Lưu API Gemini` trả `POST=204`, sau đó `GET=200`.
- `Shop có API`: Shopee/Lazada giữ capability/bridge hiện tại; AI settings chỉ cấu hình gợi ý/tự gửi theo guard, không bypass capability.
- `Shop không API`: TikTok/manual/browser-helper giữ draft/helper, không gắn nhãn API và không tự gửi.
- `Deploy/verify`: static `shophuyvan-analytics` version `05177fc1-9210-4536-b8bf-8a49b4b8ce72`; Chat/CSKH production desktop/tablet/mobile pass layout, không mojibake, có nút `Lưu API Gemini`.

##### 2026-05-27 - ADS rule settings UI cleanup

- `Xong`: giao diện cài đặt `Luật tự động ADS` đã gọn lại, label/input/đơn vị căn theo grid, input nền tối đồng bộ design system, mobile đặt nhãn phía trên và input + đơn vị cùng hàng.
- `Deploy`: static `shophuyvan-analytics` version `75e2e11a-4b10-4372-9262-2ca4d1c37ff2`; Worker API không deploy trong lượt này.
- `Verify production`: mở `/pages/ads` bằng Chrome visible profile `E:\codex-chrome-profiles\shophuyvan-test`, vào `Luật tự động ADS`, kiểm `Điều kiện đánh giá` và `Giới hạn an toàn` trên desktop `1366x900`, tablet `820x1180`, mobile `390x844`; tất cả pass, `overflowX=0`, CSS `ads-rules-layout-20260527b`, không console issue.
- `Endpoint`: không có endpoint marketplace mới; ADS endpoint/permission/fallback giữ nguyên. Không có `api_permission_missing`, `token_scope_missing` hoặc `endpoint_not_available` mới.
- `Artifact`: `tmp-verification/ads-rules-ui-20260527-final/result.json` và ảnh PNG từng viewport.
- `Còn mở`: `apps/fe/js/dashboard/ads/ads-end-user-ui.js` vượt 30KB từ trước; cần tách module trong lượt riêng nếu chỉnh logic ADS.

##### 2026-05-27 - Shopee Chat read-state ổn định sau Sync

- `Xong`: Chat Core không còn cộng lại `unread_count` khi Shopee `/api/v2/sellerchat/get_message` trả lại message khách đã lưu; chỉ tin khách mới thật sự tạo badge `Chưa đọc`.
- `Xong`: UI `Sync ngay` chờ bridge trả kết quả trước khi tải lại danh sách; Core không cho tin lịch sử cũ ghi đè tin cuối mới hơn.
- `Dữ liệu bẩn đã xử lý`: D1 Chat cập nhật `13` hội thoại có message cuối là shop nhưng còn unread về `0`; sau Sync lặp lại, `answered_unread_after_repeated_sync=0`.
- `Endpoint đã dùng`: Shopee SellerChat `/api/v2/sellerchat/get_conversation_list`, `/api/v2/sellerchat/get_one_conversation`, `/api/v2/sellerchat/get_message`; read-state nội bộ ghi tại Chat Core. `/api/v2/sellerchat/read_conversation` đã nối nhưng production trước đây trả `param_error`, không giả báo platform read pass.
- `Deploy/verify`: Chat Worker `565616af-7f81-4235-a97f-b11b101c97b4`, Static `da275551-9137-4f5f-9dd3-691e58ef0df2`; production browser mở `tien2612`, Sync và reload nhiều lượt vẫn `Đã đọc` trên desktop/tablet/mobile.

##### 2026-05-27 - TikTok Chat sender / OMS order confirmation draft

- `Xong`: TikTok no-API `0909128999` ghi Chat Core qua browser helper; Core phân loại lại tin shop/hệ thống, D1 production repair `9` rows sai `sender_type`, UI hiển thị rõ `Khách/Shop/Hệ thống`.
- `Xong`: Tab Sản phẩm TikTok production nhập `k243`, bấm `Gửi` với SKU `20BOTACKE5X30MMK243` chèn sản phẩm vào bản nháp để gửi tay; không phát sinh gửi tin/card thật.
- `Xong`: OMS đơn Shopee API `260527G4WW0496` bấm `Nhắn khách` mở đúng khách `dungnguyen_12111989`, panel đọc đúng sản phẩm/tracking/timeline và giữ bản nháp xác nhận sau reload.
- `Đang khóa an toàn`: setting xác nhận đơn đang `draft_only`; chưa tự gửi tin cho khách cho tới khi có chốt go-live và kiểm readback gửi thật.
- `Deploy/verify`: Main Worker `fa5432dd-dbf3-43f1-85ed-b66d5b5299e4`, Chat Worker `6674fe30-c103-491c-b25e-4db4cb4b5048`, Static `13385bb2-98cb-4d91-bbcc-80036d722130`; Chat UI desktop/tablet/mobile và OMS click/timeline production pass.

##### 2026-05-27 - Chat no-API scheduled sync + context readback

- `Xong`: Worker bot settings/local scheduler có `auto_chat_enabled`; Radar chạy `sync_chat` theo lịch cho TikTok `0909128999` và Shopee no-API `khogiadungcona`.
- `Xong`: Chrome helper Chat dùng profile automation cố định, CDP port theo profile, không kill Chrome chung; Chat Worker token đọc từ local config/secret, không dùng env stale.
- `Xong`: Chat Core bù tên khách cũ từ message customer và search server-side theo mã đơn/nội dung/attachment. UI search gọi lại API thay vì chỉ lọc 200 row local.
- `Production readback`: scheduler heartbeat `2026-05-27T10:27:57+07:00`, last chat `ok`, TikTok accepted `20`, Shopee `no_messages`, errors `0`.
- `Production UI`: tìm `584128214410102531` thấy `nguyn.xun.ha.63574`, order `Đã giao · 33.000đ`, product `Kẹp Cố Định...`, tracking `BEST Express / TTVN1088367610`; desktop/tablet/mobile overflow ngang `0`.
- `Deploy`: Chat Worker `3e97ebc5-82e2-461b-afc7-ef15908c047f`; static `shophuyvan-analytics` `0cbec3a7-f90e-4891-8dce-242288ff74bc`; Worker chính giữ version `a65c18f8-a191-45bb-b8ae-fac1824f0877`.

##### 2026-05-27 - TikTok Finance Lock ADS ngoài ví/PiShip

- `Đã dùng`: TikTok Seller Center finance/detail đã quét trong Finance Core cho doanh thu, phí sàn, thuế, SFR và settlement pending/confirmed; không phát sinh endpoint marketplace mới trong lượt này.
- `Cost Setting`: `tiktok_ads` và `tiktok_sfr` chỉ dùng cho `ADS ngoài ví`/`PiShip` ở tab `Lợi nhuận`, không cộng vào `Tổng khấu trừ`, `marketplace_fee_total` hoặc `tax_total`.
- `Shop có API`: Shopee/Lazada API không đổi; vẫn đi Open Platform/Finance API trước, không dùng Cost Setting làm phí confirmed nếu API có dữ liệu.
- `Shop không API`: TikTok `0909128999` vẫn là Seller Center/local helper + Warehouse/Core; Cost Setting là fallback ngoài ví cho lợi nhuận, không phải nguồn settlement.
- `Verify production`: Worker chính `huyvan-worker-api` version `25ae3ebb-f598-4637-8b22-d692aa6b5b39`; static UI không đổi vì chỉ sửa Core/read-model. Readback đơn `584211305752462759` trả `ads_fee_total=5500`, `piship_fee=2008`, `internal=7508`, `total_deductions=0`, `profit_real=11467`.
- `UI production`: OMS popup `Lợi nhuận` đúng đơn hiển thị `ADS ngoài ví -5.500đ`, `PiShip -2.008đ`, `Lãi tạm tính 11.467đ`; desktop `1366x900`, tablet `820x1180`, mobile `390x844` pass, không tràn ngang.

##### 2026-05-27 - Chat/CSKH order detail dùng lại Order/Tracking Core

- `Đã dùng`: Chat/CSKH tab `Đơn` đọc `/api/core/orders/by-conversation/*`; nút `Chi tiết` đọc `/api/logistics-watch/detail?order_id=...` để mở timeline vận chuyển. UI không gọi Open Platform trực tiếp.
- `Shopee đã dùng`: `/api/v2/order/get_order_detail.payment_method`, `/api/v2/order/get_order_detail.pay_time`, `/api/v2/order/get_order_detail.message_to_seller`; `/api/v2/logistics/get_tracking_info` cho timeline.
- `Lazada đã dùng`: `/orders/get.payment_method`, `/orders/get.buyer_note/remarks`, các field thời gian thanh toán nếu Open Platform trả; `/logistic/order/trace` cho timeline.
- `Shop có API`: Shopee `chihuy1984`, `chihuy2309`, `phambich2312` và Lazada `kinhdoanhonlinegiasoc@gmail.com` tiếp tục đi API/Core trước. Không dùng Seller Center/browser fallback cho các shop API.
- `Shop không API`: giữ manual/import/browser helper riêng; nếu thiếu dữ liệu thì UI hiển thị thiếu từ Core, không gắn nhãn API và không tự bịa thanh toán/timeline.
- `Verify production`: Worker chính `9885bf85-0104-4ee3-a22e-57dd05fb88bd`, static `847f09bd-2b41-4ed4-81d0-c1643657e1ba`. Đơn `260525BY4BCTM7` readback có `Cash on Delivery`, `Giao Hàng Nhanh`, `GYTHYDFX`, timeline `3` event. Chat/CSKH desktop/tablet/mobile bấm `Chi tiết` mở timeline, overflow ngang `0`.
- `Giới hạn dữ liệu`: Shopee không trả `pay_time` cho sample COD `260525BY4BCTM7`; Core giữ `payment_time` rỗng và UI hiển thị `Chưa có`, không tự suy luận từ thời gian tạo/hoàn thành.

##### 2026-05-27 - Lazada Chat sync không bỏ tin gần đây

- `Xong`: Worker bridge Lazada tách `lazada-bridge-paging.js`, dùng mốc kéo lùi hiện tại cho `/im/session/list` và `/im/message/list`, thêm target backfill và retry `ApiCallLimit`.
- `Xong`: Chat Worker Lazada adapter forward `target_conversation_id`, `platform_conversation_id`, `page_count/session_page_count`, `message_page_count`, `force_history` xuống bridge.
- `Production`: Worker chính `6c2ddd52-bf39-4080-bebe-4e598bff4c7d`; Chat Worker `814232b6-5150-405f-a94a-86e235a2ab11`.
- `Verify`: API readback thấy Lazada shop `200166591213` có các hội thoại mới ngày `26/05`, `25/05`, `24/05`, `22/05`; UI production desktop/tablet/mobile có Lazada `S***y`, composer, không raw JSON và không tràn ngang.
- `Còn mở`: cleanup row legacy `conv_*` không có `platform_conversation_id` ở lượt dữ liệu bẩn riêng.

##### 2026-05-27 - OMS shipping timeline + payment method + customer note

- Đã nối nhánh code Core-first: Shopee/Lazada API sync ghi phương thức thanh toán, ghi chú khách và timeline vận chuyển vào Core/read-model; OMS drawer đọc lại qua `/api/logistics-watch/detail`.
- Endpoint Shopee đã kiểm/dùng: `/api/v2/order/get_order_detail` cho `payment_method/message_to_seller`, `/api/v2/logistics/get_tracking_info` cho timeline, `/api/v2/logistics/get_tracking_number` cho mã vận đơn thiếu; `/api/v2/payment/get_payment_method_list` và `/api/v2/payment/get_escrow_detail` đã phân loại là reference/payment-finance, không dùng thay per-order payment method.
- Endpoint Lazada đã kiểm/dùng: `/orders/get` cho `payment_method/buyer_note/remarks`, `/order/items/get` cho package/tracking evidence, `/logistic/order/trace` với `ofcPackageIdList` cho timeline; `/finance/transaction/details/get` giữ cho Finance Core.
- Skill/reference đã cập nhật: `shophuyvan-ui-ux-master-skill` bản chuẩn đã đặt trong repo/local skill store; `shopee-open-platform-docs` có note mới `references/order-logistics-payment-endpoints.md`.
- Đã kiểm production: Worker chính `443ee7b7-cc4b-450b-abec-7af12bdc973c`, static UI `392fb66d-7022-489d-995a-b3517b3bf62d`; Shopee `260526E7Q5NGSJ` sync/readback timeline `GYTXXH7K` + payment `Cash on Delivery`; Lazada `528922543424254` readback trace `6` event + payment `MIXEDCARD`.
- OMS production UI bằng profile `E:\codex-chrome-profiles\shophuyvan-test`: desktop `1366x900`, tablet `820x1180`, mobile `390x844` pass; drawer hiện `Thanh toán`, `Ghi chú khách`, nguồn `Shopee Open Platform`, không tràn ngang, không lộ raw endpoint.

##### 2026-05-27 - Lazada Chat IM + Product/Order card production

- Đã sửa Lazada Chat theo endpoint chính thức, không còn lưu raw JSON trong message: `txt.vi/en`, `imgUrl`, `itemId`, `orderId` được chuẩn hóa ở bridge rồi ghi Chat Core.
- Đã thêm `/im/session/get` vào sync để bổ sung tên khách; production target `200006334685` từ `Khách chưa rõ` thành `S***y`.
- Đã backfill item message Lazada vào Product Knowledge Core; `/api/core/products/search?platform=lazada&q=3071608306` trả 1 sản phẩm, ảnh `vn-live.slatic.net`, SKU `14763096976`, giá `219.000đ`.
- Đã nối route gửi card: `POST /api/chat/product-cards/send` cho Lazada dry-run trả `template_id=10006,item_id=3071608306`; `POST /api/chat/order-cards/send` dry-run trả `template_id=10007,order_id=527394116390561`.
- Deploy: Worker chính `70330a62-5b90-495a-b61d-643ca28853c2`; Chat Worker `6705efbb-9021-4dc7-a65f-1cd76fda59cb`; Static `d29155bb-59b7-4d00-bc39-cee47dfa6fe4`.
- Production UI: tìm `S***y` trên Chat/CSKH, không còn `{"txt":...}`, ảnh hiện thật, tab Sản phẩm có card Lazada và nút `Gửi`; desktop/tablet/mobile overflow `0`.

##### 2026-05-26 - Chat Core Duoke-style order/product/read UI follow-up

- Đã sửa tiếp giao diện Chat/CSKH theo bằng chứng Duoke: bỏ tab `Khách`, AI suggestion chèn thẳng vào composer, panel chi tiết có close/back trên mobile, Đơn/Sản phẩm hiển thị ảnh và thông tin vận hành từ Core, không còn `[object Object]` trong list/panel sau deploy.
- Đã thêm read/unread UI + Core writeback: mở hội thoại gọi `POST /api/chat/conversations/:id/read`, set `unread_count=0`, list phân biệt `Chưa đọc N` và `Đã đọc`.
- Đã nối Shopee read endpoint: Chat Worker adapter -> Worker bridge -> `/api/v2/sellerchat/read_conversation`. Đã tra wrapper endpoint thấy request cần `conversation_id` và `last_read_message_id`; production vẫn trả `param_error`, nên trạng thái là `endpoint_reachable_param_error`, chưa pass platform read.
- Deploy: Worker chính `8c12d518-333c-472a-b1f7-42155e72a73e`; Chat Worker `65f00fed-af16-47fe-b493-817d2132a6f7`; FE static `e970471c-91a8-41d7-a873-7b1c3bf73d3b`.
- Production verify Chrome/CDP: desktop `1440x900`, tablet `820x1180`, mobile `390x844`; order card/image pass, product card/image pass, AI composer length `107`, mobile detail close pass, no horizontal overflow, no `[object Object]`. Test pass: `node --check`, `node scripts/test-ui-design-system-guard.mjs`, `node scripts/check-oms-core-regression-lock.mjs`.

##### 2026-05-26 - Chat Core Shopee order/image/composer production truth

- Đã kiểm trực tiếp Shopee Open Platform: FAQ Customer Service App Type xác nhận SellerChat `get_conversation_list`, `get_message`, `get_one_conversation`, `send_message`, `read_conversation`, `upload_image`, `webchat_push`; Push doc xác nhận message có `image`, `item`, `source_content/order_sn`. FAQ cũng xác nhận có Product API và Order API chính thức để đồng bộ dữ liệu nguồn.
- Đã nối Chat UI theo Core-first: Shopee SellerChat message -> Chat Core lưu `order_id/order_sn/product_ids/attachments` -> UI gọi `/api/core/orders/by-conversation` và `/api/core/products/search` để hiển thị đơn/sản phẩm/ảnh, không tự dựng nghiệp vụ ở frontend.
- Đã sửa production bug user báo: message `[Đơn hàng] 260526EBHR5T4A` trước đó chỉ là text, sau sync đã có `order_id`; UI hiển thị card `260526EBHR5T4A / Đã giao · 47.500đ`; message `[Hình ảnh]` render thành ảnh thật; hội thoại dài vẫn thấy ô chat.
- Readback production: `POST /api/chat/sync` shop `170044686` trả `pulled_conversations=45`, `pulled_messages=138`; Core order readback có tracking `VN2696441018001` và item data. Product message riêng chưa xuất hiện trong thread `kalot4991`, nhưng product endpoint đã được nối cho message item/product.
- Deploy production: Worker chính `huyvan-worker-api` `624584d2-ae6e-470b-9cc7-b781b94f98f7`; static `shophuyvan-analytics` `85104fd5-2abf-45d2-9c74-b76ef6a33cd2`.
- Verification production bằng Chrome/CDP: mobile `390x844`, tablet `820x1180`, desktop `1366x900` pass; không HTTP error, không console error, không tràn ngang, `chatInput` nằm trong viewport.
- Còn mở: order cũ `250404CP6PP12C` không có readback trong Order Core nên hiển thị `Chưa tìm thấy đơn`; đây là thiếu dữ liệu Core, không được fake thông tin đơn ở UI.

##### 2026-05-26 - Chat Core Shopee current-list production truth

- Đã kiểm trực tiếp Shopee Open Platform website/API doc endpoint. Public FAQ Customer Service App Type liệt kê nhóm SellerChat/Webchat endpoint; chi tiết `/doc/api` cho sellerchat đang khóa bởi đăng nhập/quyền nên trạng thái là `endpoint_used_but_doc_detail_auth_locked`, không phải thiếu endpoint.
- Đã thêm diagnostic đọc-only `probe_list_variants` vào Worker bridge và gọi production qua Chat Worker. Kết quả: `page_size_only` lỗi `param_error`; `direction=latest&type=all` trả list cũ năm 2024; `direction=older&type=all` trả đúng list mới trong Seller Center và match `kalot4991`, `tdminh82`, `phamdathao273`, `anhvunhi1995`, `tiendatfarm`, `quochuy190195`, `tien193200`, `shop24_7`, `thuthai984`, `ri.decor`.
- Đã đổi sync Shopee API shop sang `direction=older&type=all`, vẫn qua Chat Core: Open Platform/Worker bridge -> Chat Worker adapter -> Chat Core D1 -> UI render read-model. Không dùng automation/browser fallback cho shop API.
- Đã sửa ghi Core: shop-level sync state không ghi đè `pulled_messages/saved_messages` của từng hội thoại; tin nhắn khách thiếu `sender_name` được điền từ `conversation.customer_name`; browser-helper/no-API cũng lưu `customer_name` nếu có.
- Production readback sau deploy: `POST /api/chat/sync` shop `170044686` trả `pulled_conversations=45`, `pulled_messages=138`, `sync_health=ok`. API search thấy đầy đủ tên khách mới và message counts: `kalot4991=11`, `phamdathao273=9`, `anhvunhi1995=8`, `tiendatfarm=3`, `ri.decor=18`.
- Production UI verification bằng Chrome/CDP: `chat-cskh.html?verify=shopee-current-chat-20260526`, mobile/tablet/desktop pass, không tràn ngang, không HTTP/console error; danh sách hiển thị `kalot4991 | GIA DỤNG HUY VÂN`, `tdminh82`, `phamdathao273`, `anhvunhi1995`; thread `kalot4991` hiển thị tin ngày `26/05/2026`.
- Deploy: Worker chính `huyvan-worker-api` version `77fa391a-2613-4130-b918-730382eb4fc7`; Chat Worker `shophuyvan-chat-api` version `0caf8953-945d-4f56-bc23-7e55fb64d8b8`.

##### 2026-05-26 - Chat Core Shopee lost-push/paging production truth

- Đã nối và deploy read-only `/api/v2/push/get_lost_push_message` cho Shopee Chat diagnostic/history sync; endpoint trả HTTP 200 nhưng `webchat_rows=0`, `target_webchat_rows=0` với conversation `296431470344582725`.
- Đã thêm paging/dedupe cho `/api/v2/sellerchat/get_message`; Shopee trả lại page trùng nên bridge dừng sau khi dedupe, target vẫn chỉ có 8 tin unique.
- Đã sửa webhook events route production: `/api/webhooks/events` không còn lỗi `ensureColumn is not defined`; `/api/webhooks/events?core=1&subscriptions=1&probe=1` cho thấy `webchat_push` từng nhận 141 event, lần gần nhất `2026-05-06 14:05:21`.
- Readback đúng khách/shop: `tdminh82`, `GIA DỤNG HUY VÂN`, `sync_health=ok`, không HTTP 501/503 trên UI production.
- Trạng thái còn mở: tin `2026-05-22..2026-05-25` chưa xuất hiện trong Open Platform `get_message`, lost-push hoặc webhook log. Không được báo đã đồng bộ đủ lịch sử gần đây cho đến khi đối chiếu được Seller Center/Duoke hoặc một endpoint Shopee khác trả các tin đó.

##### 2026-05-26 - Chat Core Shopee tên khách thật + kiểm message 22-26/05

- Đã nối thêm `/api/v2/sellerchat/get_one_conversation` cho sync target Shopee và mở diagnostic an toàn qua Chat Worker để xem key/field response production, không log token/cookie.
- Production diagnostic của conversation `296431470344582725`: `conversation_row_keys` có `to_id`, `to_name`, `buyer_id`, `buyer_name`, `latest_message_content`; `target_one_conversation_status=200`; tên khách thật `tdminh82`.
- Chat Core readback sau sync: `customer_name=tdminh82`, `shop_display_name=GIA DỤNG HUY VÂN`, `last_message_text=DẠ`, `sync_health=ok`, `last_error_code=""`.
- Message readback của đúng conversation này: 8 tin, ngày `2026-05-16`, `2026-05-18`, `2026-05-26`; không có tin `2026-05-22..2026-05-25` trong response SellerChat `get_message` hiện tại.
- Production UI verification: tìm `69018330` hiện `tdminh82`; bấm topbar `Sync ngay` trả toast `Đã quét 4 shop, 181 hội thoại, đọc 398 tin, lưu 0 tin mới`; desktop/tablet/mobile không tràn ngang, không HTTP/console error.
- Deploy: Worker chính `huyvan-worker-api` version `9f3997fc-48a0-4d96-b98e-df0dcfee59a0`; Chat Worker `shophuyvan-chat-api` version `95ce6a84-dca8-4a61-8fc9-219dddc085e3`; static UI không đổi.

##### 2026-05-26 - Chat Core Shopee sync target + multi-shop production fix

- Đã sửa bridge Shopee để `POST /api/chat/sync` có `platform_conversation_id` sẽ bắt buộc kéo đúng hội thoại đó bằng `/api/v2/sellerchat/get_message`, kể cả khi hội thoại không nằm trong batch `get_conversation_list` mới nhất.
- Đã sửa guard ID: chỉ dùng `platform_conversation_id` hoặc Shopee conversation id dạng số dài làm target; không dùng local `conversation.id` dạng `conv_*` để tránh tạo conversation rỗng.
- Đã sửa UI topbar `Sync ngay`: quét từng shop API của kênh đang mở thay vì chỉ sync active conversation. Toast hiển thị `shop / hội thoại / tin đọc / tin mới lưu`.
- Đã dọn dữ liệu bẩn do bản vá trung gian tạo ra: xoá 2 row Shopee rỗng có `platform_conversation_id LIKE 'conv_%'`; readback sau cleanup không còn row lỗi.
- Endpoint chính thức đã dùng: Shopee `/api/v2/sellerchat/get_conversation_list`, `/api/v2/sellerchat/get_message`; không mở Seller Center fallback cho shop API.
- Deploy production: Worker `huyvan-worker-api` version `00f9cb9d-3275-4590-b13b-32395ab2a63a`; Chat Worker `shophuyvan-chat-api` version `397b332d-83c8-492f-8aed-d12ffc10ab06`; Static `shophuyvan-analytics` version `63bb113c-aa79-4508-8c4d-94aa439f243f`.
- Production readback: conversation `69018330 / 296431470344582725` sync target `200`, target pulled `8` messages, saved `4`, error cleared. SellerChat/Core hiện chỉ có dates `2026-05-16`, `2026-05-18`, `2026-05-26` cho conversation này; chưa thấy `2026-05-22` đến `2026-05-25` trong response `get_message`.
- Production UI Chrome/CDP port `9333`: bấm topbar `Sync ngay` thật, không còn `HTTP 501`/`HTTP 503`; desktop `1366x900`, tablet `820x1180`, mobile `390x844` không tràn ngang.
- Còn mở: cần kiểm sâu schema/cursor hoặc webhook `webchat_push` cho các conversation Shopee có timestamp mới nhưng `last_message_text=""`/`get_message` trả 0 message.

##### 2026-05-26 - Chat Core Shopee sync/realtime UI hotfix

- Follow-up production: fixed stale per-conversation error clearing. Conversation `172077` giữ `Shopee bridge sync HTTP 503` dù shop sync trả `200`; Chat Core now clears shop-level bridge errors across conversations of the same `channel + shop_id` after successful polling sync.
- Deploy follow-up: Chat Worker `shophuyvan-chat-api` version `1ef3e6a2-b94e-4cc3-b583-8f21659e7e14`.
- Verified production row `172077`: before `sync_health=critical`, `last_error_code=shopee_bridge_sync_error`; after sync shop `170044686`, `sync_health=ok`, `last_error_code=""`, `last_error_message=""`.
- Verified production UI: active thread `69018330 / 296431470344582725` no longer shows `Shopee bridge sync HTTP 503`; header shows `Đồng bộ ổn`.

- Đã sửa `POST /api/chat/sync` để trạng thái vận hành hợp lệ không còn trả `HTTP 501`; Shopee no-API `khogiadungcona` trả `200/manual_required`, còn shop API tiếp tục đi SellerChat bridge.
- Đã thêm lưu/read `customer_name` và `shop_display_name` trong Chat Core; UI Chat render tên shop từ read-model. Production hiện thấy `Shopee · GIA DỤNG HUY VÂN`, `shophuyvan.vn`, `phambich2312`; tên khách thật sẽ hiển thị khi SellerChat/bridge trả field này, hiện fallback đúng là `customer_id`.
- Nút sync thủ công dùng `force_history=true`, `page_size=50`, timeout 90 giây; cron nền vẫn dùng `known_conversation_timestamps` để skip unchanged khi đã có lịch sử message.
- Deploy production: Chat Worker `shophuyvan-chat-api` version `5443eb15-ed1e-4876-a07e-00326b7c65be`; static `shophuyvan-analytics` version `1dc584e3-12e0-4861-8a1f-01c09b725095`; không deploy Worker chính.
- Production API pass: `166563639` force sync `200`, 50 hội thoại, 147 tin đọc, 4 tin mới lưu ở lần kiểm; `khogiadungcona` `200/manual_required`.
- Production UI pass: Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`, click `Shopee -> Sync` có `POST /api/chat/sync` `200` trong khoảng 14 giây, toast `Đã đồng bộ 50 hội thoại, lưu 0 tin mới`, không console error, không CORS, không abort, không 501. Desktop/tablet/mobile không tràn ngang.

##### 2026-05-26 - Khuyến mãi sàn UI mới theo Promotion Core

- Đã xoá runtime UI cũ `promotions.js` khỏi `promotions.html`; trang production hiện chỉ load 6 file mới `promotions-core/api/render/flash/cleanup/actions` với cache `promotions-20260526c`.
- Đã kiểm production đúng profile `E:\codex-chrome-profiles\shophuyvan-test`: 8 module đều mở được, không còn label cũ `Shopee Bundle`, `Shopee Add-On`, `Bundle Deal`, `Add-On`, không render raw `payload/endpoint/request_id/JSON`.
- Shopee Flash Sale: thêm khung giờ, mở product picker dưới khung giờ, lấy 120 SKU ứng viên từ Promotion Core, chọn SKU, nhập giá/số lượng inline, lưu luật, reload readback đúng, sau đó restore settings ban đầu. `run-now` không báo success sàn khi automation đang tắt/chưa verified.
- Dọn chương trình cũ: click thật mở panel, filter `Đã kết thúc`, 498 dòng production, live-write button chỉ theo capability, có `Ẩn khỏi danh sách hoạt động`, không xoá local giả và không xoá lịch sử Core.
- Endpoint dùng trong lượt này: read-model/settings/run-now/cleanup/detail route hiện có của `/api/discounts/*`; không thêm endpoint Shopee/Lazada mới, không mở live-write destructive mới.
- Deploy: static `shophuyvan-analytics` version `30de78d2-d9cc-4949-8dd0-11f453465446`; Worker không đổi trong lượt UI này.
- Test pass: `node scripts/test-promotions-ui.mjs`, `node scripts/test-ui-design-system-guard.mjs`, `npm --prefix apps/fe run lint --if-present`, `npm --prefix apps/fe run build --if-present`, `git diff --check`; responsive pass desktop `1366x900`, tablet `820x1180`, mobile `390x844`.

##### 2026-05-26 - Chỉnh Flash Sale/Cleanup theo phản hồi vận hành

- Khuyến mãi sàn không còn chip/tab riêng `Shopee Flash Sale tự động`; luật tự động được gộp vào đúng module `Shopee Flash Sale` hiện có để tránh trùng luồng và tránh code/caller thừa.
- Switch ADS/Flash Sale đổi sang công tắc 96x40 có chữ Bật/Tắt rõ, trạng thái bật màu xanh, tắt màu xám, disabled nhìn rõ.
- Dọn chương trình cũ đã nối route `POST /api/discounts/cleanup/action`: Shopee Discount/Voucher/Bundle/Add-On/Shop Flash Sale dùng endpoint delete/end chính thức qua Core action hiện có; Lazada Voucher/Freeshipping/Flexicombo dùng endpoint deactivate chính thức. Backend luôn trả `local_delete=false` và chỉ coi thành công khi readback từ sàn khớp.
- Endpoint đã đối chiếu từ Open Platform/local raw docs: Shopee `delete_shop_flash_sale`, `delete_shop_flash_sale_items`, `delete_bundle_deal`, `delete_bundle_deal_item`, `delete_add_on_deal`, `delete_add_on_deal_main_item`, `delete_add_on_deal_sub_item`, `delete_voucher`, `end_voucher`, Discount delete/end; Lazada `/promotion/voucher/deactivate`, `/promotion/voucher/product/sku/remove`, `/promotion/freeshipping/deactivate`, `/promotion/freeshipping/product/sku/remove`, `/promotion/flexicombo/deactivate`, `/promotion/flexicombo/products/delete`.
- Test local đã pass: `node --check` cho Promotions UI/Discount route/Promotion Core, `node scripts/test-ads-operations-ui.mjs`, `node scripts/test-ui-design-system-guard.mjs`, `npm --prefix apps/fe run lint --if-present`, `npm --prefix apps/fe run build --if-present`, `npm --prefix apps/worker-api test --if-present`, `git diff --check` chỉ còn cảnh báo CRLF sẵn.
- Đã deploy production: Worker `huyvan-worker-api` version `0e5d80af-67b7-4142-bb8c-b456cc03a9f5`; Static `shophuyvan-analytics` version `d428d217-7656-4842-b012-881d2f0e73cf`; Cloudflare account `efe50fab1dd644088d681fb14a4838ae`.
- Kiểm production bằng Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`: ADS chỉ còn 4 tab, không còn `Đồng bộ dữ liệu`/`Cài đặt`; mở `Luật tự động ADS`, thêm khung giờ, switch mới hiển thị Bật/Tắt rõ; Khuyến mãi chỉ còn 1 chip `Shopee Flash Sale`, trong module có `Luật tự động Flash Sale`, không còn chip `Shopee Flash Sale tự động`; Dọn chương trình cũ hiện nút `Kết thúc trên sàn`/`Xóa trên sàn` theo endpoint, route dry-run trả endpoint `/api/v2/shop_flash_sale/delete_shop_flash_sale`, `local_delete=false`. Live-write sample với Flash Sale đã kết thúc `144639596756993` trả Shopee `shop_flash_sale_param_error`; đối chiếu raw doc `delete_shop_flash_sale` thấy rule chính thức `cannot delete ongoing and expired shop flash sale`, nên backend/UI đã chặn bằng `endpoint_not_supported_for_expired_flash_sale` và chỉ cho ẩn khỏi danh sách đang hoạt động, không xoá local giả.
- Responsive production đã kiểm desktop `1366x900`, tablet `820x1180`, mobile `390x844`, không tràn ngang. Evidence: `tmp-verification/ads-promo-final-check.json`, `tmp-verification/ads-promo-final-focused-check.json`, screenshots `ads-final-*.png`, `promo-final-*.png`.

#### 2026-05-26 - ADS automation cron/evaluation/executor

- Đã thêm cron Worker `*/15 * * * *` để tự chạy ADS automation theo `ads_automation_settings` và khung giờ UTC+7.
- Đã thêm Evaluation Engine phân loại hiệu quả/kém/trung bình/thiếu dữ liệu từ settings, metrics, read-model, Warehouse stock/cost và profit_after_ads; không hard-code threshold.
- Đã thêm Executor Shopee-first: `pause/resume/change_budget` đi qua `edit_manual_product_ads` hoặc `edit_auto_product_ads`, sau đó readback `get_product_level_campaign_setting_info`; không báo success nếu sàn chưa xác nhận.
- Đã thêm route vận hành: pending confirms, confirm/reject, last-run-summary, automation logs; response UI đã strip raw payload/endpoint/JSON.
- Đã cập nhật UI ADS người dùng cuối theo 4 tab hiện có: dashboard KPI/phân loại, bảng sản phẩm có `Tự động đề xuất`, luật tự động có switch rõ/chế độ thử nghiệm/khung giờ theo ngày/ngưỡng an toàn, nhật ký có duyệt/từ chối.
- Test local pass: `node scripts/test-ads-automation-engine.mjs`, `node scripts/test-ads-operations-ui.mjs`, `node scripts/test-ui-design-system-guard.mjs`, `node scripts/check-oms-core-regression-lock.mjs`, `npm --prefix apps/worker-api test --if-present`.
- Deploy production: Worker `huyvan-worker-api` version `4f83f996-9f03-4946-81cc-787469fa7e94`; Static `shophuyvan-analytics` version `507de5c3-7bab-4b71-abc0-b5716bc41e5e`; Cloudflare account `efe50fab1dd644088d681fb14a4838ae`.
- Production dry-run pass: `POST /api/ads/automation/run-now` với `dry_run_mode=1` đánh giá 200 campaign, `live_write_sent=false`, log summary `created_by=automation_cron`, không trả raw evaluations/action_results ra API public.
- Production live-write sample pass: Shopee `chihuy1984 / campaign_id=164107991` automation `pause` qua `/api/v2/ads/edit_manual_product_ads`, readback `get_product_level_campaign_setting_info` success; revert bằng `resume` cũng readback success về `ongoing`.
- Production responsive pass: Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`, desktop `1366x900`, tablet `820x1180`, mobile `390x844`, không tràn ngang, không Console exception, không `Failed to fetch`.

﻿# Nhật Ký Tiến Độ Checklist Endpoint Marketplace

### 2026-05-25 - ADS bỏ icon chú thích đại trà và rà endpoint dọn ADS/khuyến mãi

- ADS UI main list đang được sửa theo rule mới: không còn icon `?` rải khắp màn, `Việc cần làm hôm nay` không dùng scrollbar nội bộ, Top SKU và Sản phẩm cần xử lý tách cột `Vấn đề` và `Hành động`.
- Nhãn quyết định ADS đổi từ hành động mơ hồ như `Giảm 30%` sang vấn đề rõ: `Không hiệu quả`, `ROAS thấp`, `Lãi âm`, `Thiếu giá vốn`, `Thiếu doanh thu ADS`, `Sắp hết hàng`, `Đang tốt`; action là nút riêng `Tạm dừng`, `Giảm ngân sách`, `Giữ ADS`, `Bật lại`, `Kiểm giá vốn`.
- Đã rà reference Open Platform local cho endpoint xoá/dọn: Shopee ADS ghi qua `/api/v2/ads/edit_manual_product_ads` và các edit product ads/keyword; Lazada ADS có `deleteCampaign`, `deleteAdgroupBatch`; Shopee Discount/Voucher/Bundle/Add-On có delete/end; Shopee Shop Flash Sale có delete program/item; Lazada Voucher/Freeshipping/Flexicombo có activate/deactivate/update và product remove/delete tuỳ module.
- Chưa mở live destructive delete/archive trong UI nếu chưa có sample an toàn, admin confirm, action log và readback production. Không xoá local để giả vờ xoá trên sàn; chương trình/campaign kết thúc phải chuyển tab/filter `Đã kết thúc` hoặc ẩn local bằng filter.
- Deploy static production `shophuyvan-analytics` version `e5f81812-6888-44f0-a687-3b1c379d8be0`; Worker không đổi trong lượt UI này.
- Production check bằng Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`: desktop `1366x900`, tablet `820x1180`, mobile `390x844`, tab Tổng quan, Sản phẩm cần xử lý và Điều chỉnh ADS đều không tràn ngang, không icon `?`, không `Giảm 30%`, không network fail. Điều chỉnh ADS đã đổi nhãn campaign cũ sang `Đang tốt`, `Không hiệu quả`, `Tồn nhiều`, `Sắp hết hàng`, `Thiếu giá vốn`.

### 2026-05-25 - ADS/Khuyến mãi sàn bổ sung chú thích người dùng

- Mục này là lịch sử lượt trước. Rule UI mới không còn cho ADS main list giữ icon chú thích đại trà nếu làm rối bảng/card.
- Đã bổ sung hệ thống icon `?` cho ADS và Khuyến mãi sàn. Khi bấm icon, desktop/tablet mở popover cạnh dòng; mobile mở bottom sheet; click ngoài hoặc ESC đóng được; có nút `Tôi hiểu`.
- ADS có chú thích cho KPI tổng quan, nhóm cần xử lý, bảng sản phẩm, badge đề xuất và tab `Điều chỉnh ADS`: ROAS, ACOS, chi ADS, doanh thu ADS, lãi sau ADS, giá vốn, tồn kho, thiếu giá vốn, sắp hết hàng, cần dừng/giảm/tăng ADS, ngân sách ngày, trạng thái chiến dịch, tạm dừng, bật lại, tắt ADS, đổi ngân sách, đổi ROAS, xem trước, áp dụng.
- Khuyến mãi sàn có chú thích cho giá gốc, giá khuyến mãi, phần trăm giảm, tồn kho, doanh thu từ khuyến mãi, sắp hết hàng, chỉnh giá, tạm dừng chương trình, đồng bộ khuyến mãi và trạng thái.
- Nội dung chú thích dùng tiếng Việt vận hành: giải thích số liệu là gì, khi nào tốt/cần chú ý/xấu và việc nên làm tiếp theo. Popover không render `endpoint`, `payload`, `request_id`, `Core`, `cache`, `guard`, `JSON`.
- Không phát sinh endpoint Shopee/Lazada mới; đây là thay đổi UI trên dữ liệu/read-model hiện có.
- Deploy production static `shophuyvan-analytics` version `4296015e-1102-4bc1-b39e-87e94ab44053`; Worker không đổi.
- Production check bằng Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`: ADS bấm ROAS, ACOS, Thiếu giá vốn, Đề xuất, Ngân sách ngày, Tạm dừng chiến dịch pass; Khuyến mãi sàn bấm Đồng bộ khuyến mãi, Giá khuyến mãi, Tồn kho pass; desktop `1366x900`, tablet `820x1180`, mobile `390x844` không tràn ngang, không request failed, không Console error.
- Test pass: `node --check apps/fe/js/dashboard/ads.js`, `node --check apps/fe/js/dashboard/ads/ads-end-user-ui.js`, `node --check apps/fe/js/dashboard/promotions.js`, `node scripts/test-ads-operations-ui.mjs`, `npm --prefix apps/fe run lint --if-present`, `npm --prefix apps/fe run build --if-present`.

### 2026-05-25 - ADS Điều chỉnh ADS hiển thị đủ tên sản phẩm và số liệu

- Đã sửa tab `Điều chỉnh ADS`, bước `Chọn chiến dịch`: card campaign không còn chỉ hiện `0đ/ROAS` hoặc thiếu tên sản phẩm trong khung hẹp.
- Frontend `apps/fe/js/dashboard/ads/ads-end-user-ui.js` merge dữ liệu `/api/ads/campaign-guard/campaigns` với ADS dashboard Product Core read-model để giữ đủ `product_name`, `product_sku`, chi ADS, doanh thu, ROAS, giá vốn, tồn kho.
- CSS `apps/fe/css/ads/ads-page.css` đổi campaign card sang layout có ảnh, tên sản phẩm 3 dòng, dòng SKU/shop/Mã ADS và các ô số liệu riêng; phục vụ vận hành nhận diện sản phẩm trước khi chỉnh ADS.
- Không phát sinh endpoint Shopee/Lazada mới; route kiểm production vẫn là `/api/ads/dashboard`, `/api/ads/campaign-guard/campaigns`, `/api/ads/campaign-guard/overview`.
- Deploy production static `shophuyvan-analytics` version `26b2fae5-1e33-4438-aaa5-b1bfd9fb18e1`; Worker giữ version `7d33375e-705b-4d0b-a12d-fe968ea95cdf`.
- Production Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`: desktop `1366x900`, tablet `820x1180`, mobile `390x844` tải 247 campaign, card đầu hiển thị SKU `K54HOAANHDAO24CM`, chi ADS `30.383đ`, doanh thu `265.252đ`, ROAS `8,73`, giá vốn `14.145đ`, tồn `131`; không request failed, không Console fetch error, không tràn ngang.
- Test pass: `node --check apps/fe/js/dashboard/ads/ads-end-user-ui.js`, `node scripts/test-ads-operations-ui.mjs`.

### 2026-05-25 - ADS Product Core giá vốn và bảng dark UI

- Đã sửa lỗi production tab `Sản phẩm cần xử lý` bị row nền trắng khi hover: CSS global `tr:hover td` từ layout khác đè dark theme; `apps/fe/css/ads/ads-page.css` khóa hover riêng cho `.ads-user-table`.
- Đã sửa nguyên nhân ADS báo thiếu giá vốn: snapshot ADS production không có `product_sku`, chỉ có `campaign_id` và `raw_data.setting_summary.item_id_list`; route trước đó dùng campaign id như SKU nên không map được Product Core.
- Backend `apps/worker-api/src/routes/ads/dashboard.js` đã đọc nhẹ Product/Warehouse Core qua `item_id_list -> product_variations.platform_item_id -> products.cost_real/cost_invoice` và `sku_current_cost_read_model.current_cost` nếu có. UI không tự tính giá vốn.
- Production API readback: `/api/ads/dashboard?from=2026-05-25&to=2026-05-25` trả `missing_cost=0`, `need_reduce=15`, `keep_ads=7`, `low_stock=3`. Sample `K54HOAANHDAO24CM` có `current_cost=14145.04`, `stock=131`; `HV999K241300S` có `current_cost=24000`; `1_DUI_DEN_428A_K64` có source `warehouse_purchase_core`.
- Deploy production: Worker `huyvan-worker-api` version `7d33375e-705b-4d0b-a12d-fe968ea95cdf`; Static `shophuyvan-analytics` version `4ccb0121-e711-4fe7-93e6-6b3492741019`.
- Production browser verification bằng Chrome profile thật: dòng đầu trong tab sản phẩm hiển thị SKU `K54HOAANHDAO24CM`, tồn `131`, giá vốn `14.145đ`, vấn đề `Đang hiệu quả`, đề xuất `Giữ ADS`; hover row nền `rgb(16,39,70)`, chữ sáng, không row trắng.
- Responsive production: desktop `1366x900`, tablet `820x1180`, mobile `390x844` không tràn ngang, không `Failed to fetch`, giá vốn hiển thị trên cả table và mobile card.
- Test pass: `node --check apps/worker-api/src/routes/ads/dashboard.js`, `node --check apps/fe/js/dashboard/ads/ads-end-user-ui.js`, `node scripts/test-ads-operations-ui.mjs`, `node scripts/check-oms-core-regression-lock.mjs`, `npm --prefix apps/worker-api test --if-present`.

### 2026-05-25 - ADS production Failed to fetch / Worker 1102 hotfix

- Đã tái hiện lỗi thật trên production bằng Chrome visible profile `E:\codex-chrome-profiles\shophuyvan-test`: `GET /api/ads/dashboard?from=2026-05-25&to=2026-05-25` bị `net::ERR_FAILED`, status extra info `503`, CORS `MissingAllowOriginHeader`.
- Direct fetch cùng URL đọc được Cloudflare HTML `Worker exceeded resource limits`, error code `1102`; auth `/api/admin/auth/me` trả `200`, static assets OK, không phải 404 hoặc mixed deploy.
- Backend `apps/worker-api/src/routes/ads/dashboard.js` chuyển route mở màn hình sang tải nhẹ: không gọi live account status Shopee và không chạy enrichment Product/Warehouse/Finance Core nặng mặc định; field thiếu giữ `null/missing`, không vá dữ liệu ở UI.
- Frontend `apps/fe/js/dashboard/ads/ads-end-user-ui.js` đổi lỗi network thành câu người dùng hiểu được, không hiển thị raw `Failed to fetch`.
- Không phát sinh endpoint Shopee/Lazada mới: lỗi nằm ở resource limit route tổng hợp ADS, không phải thiếu Open Platform endpoint. Các route kiểm production: `GET /api/ads/dashboard`, `GET /api/ads/campaign-guard/overview`, `GET /api/ads/campaign-guard/campaigns`, `POST /api/ads/sync-campaigns`.
- Deploy production: Worker `huyvan-worker-api` version `d35931bf-b87d-4d72-813d-8fc1042b1005`; Static `shophuyvan-analytics` version `3ea2c63d-c14f-4141-b40f-d80ddecdc832`; Cloudflare account `efe50fab1dd644088d681fb14a4838ae`.
- API probe sau deploy: `/api/ads/dashboard` gọi 10 lần liên tiếp đều `200 application/json`, có CORS đúng, không còn 503/1102.
- Production UI sau khi đăng nhập lại profile thật: reload ADS, mở `Tổng quan`, `Sản phẩm cần xử lý`, `Điều chỉnh ADS`, `Nhật ký thao tác`, `Cài đặt`, bấm `Kéo ADS`, reload lại đều không còn `Failed to fetch`; `POST /api/ads/sync-campaigns` trả `200`, UI hiện `Đã quét 432`, `Đã cập nhật 432`, `Không đổi 0`, `Lỗi 0`, và dashboard reload sau sync trả `200`.
- Responsive production: desktop `1366x900`, tablet `820x1180`, mobile `390x844` đều không login wall, không tràn ngang, không lỗi ADS load.
- Test pass: `node --check apps/worker-api/src/routes/ads/dashboard.js`, `node --check apps/fe/js/dashboard/ads/ads-end-user-ui.js`, `node scripts/test-ads-operations-ui.mjs`, `node scripts/check-oms-core-regression-lock.mjs`, `npm --prefix apps/worker-api test --if-present`.

### 2026-05-25 - ADS current-day UI/Core readback hotfix

- Đã đọc lại guard/docs bắt buộc trước khi sửa: `AGENTS.md`, Core/Warehouse/Automation/Label/Finance/Order/Product/ADS/UI guard, `PROJECT-CURRENT-STATE`, `warehouse-core-map`, `core-data-map`, `marketplace-endpoint-master-checklist`, `marketplace-endpoint-progress`, `python-automation`.
- Đã sửa ADS/Khuyến mãi sàn thiếu nút back: `ads.html` và `promotions.html` có link về trang chính `/`.
- ADS mặc định đọc ngày hiện tại 2026-05-25; Worker cron kéo ADS Shopee/Lazada ngày hiện tại mỗi 5 phút để dữ liệu mới tự về nền, không chỉ bắt đầu kéo khi người dùng click.
- Dashboard ADS đã enrich ảnh/tên/SKU/tồn/giá vốn từ Product/Warehouse Core. `current_cost` ưu tiên Warehouse `sku_current_cost_read_model`, fallback Product Core `cost_real/cost_invoice` có source rõ; còn 4 dòng thiếu giá vốn là thiếu dữ liệu/mapping Core thật.
- Tab `Điều chỉnh ADS` đã đổi chọn campaign sang card có ảnh và ưu tiên campaign đang chạy/có chi tiêu trong ngày; nhãn ngân sách là `Ngân sách ngày`; cài đặt bật/tắt dùng switch.
- Đã sửa lỗi CORS/cache production gây `Failed to fetch`: Worker trả no-store/Vary Origin, frontend bỏ auth header cho GET public ADS/Discount, ADS request thêm cache-bust, dashboard không trả raw payload lớn.
- Deploy production: Worker `huyvan-worker-api` version `41acdcea-d938-43b9-bcc6-87b140e626a6`; Static `shophuyvan-analytics` version `9e85ba51-f13b-4c8a-9e40-f9063e7d5f22`; Cloudflare account `efe50fab1dd644088d681fb14a4838ae`.
- Production API readback: `POST /api/ads/sync-campaigns` ngày 2026-05-25 pass `job_id=ads_sync_1779678069398`, `scanned_count=432`, `updated_count=432`, `empty_count=1`, `failed_count=0`, `core_readback_ok=true`; `empty_count=1` là Lazada Ads API trả 0 campaign hợp lệ. Dashboard current-day có ảnh/giá vốn cho các SKU top và trả `sku_action_count=20`.
- Production UI kiểm bằng Chrome visible profile `E:\codex-chrome-profiles\shophuyvan-test`: ADS không còn `Failed to fetch`; date input là 2026-05-25; overview và sản phẩm cần xử lý có ảnh; `Điều chỉnh ADS` có 16 campaign card/16 ảnh và switch; tab `Đồng bộ dữ liệu` bấm `Kéo ADS` pass với `Đã quét 432`, `Đã cập nhật 432`, `Lỗi 0`; desktop/tablet/mobile không tràn ngang. Khuyến mãi sàn mobile có back và không tràn ngang.
- Test pass: `node --check` file ADS/auth/worker, `node scripts/test-ads-operations-ui.mjs`, `node scripts/check-oms-core-regression-lock.mjs`, `npm test --if-present` trong `apps/worker-api`, `npm run lint --if-present` và `npm run build --if-present` trong `apps/fe`.
- Còn mở ngoài phạm vi hotfix UI: 4 dòng ADS còn `missing_cost` do thiếu mapping/giá Core thật; cần bổ sung Product/Warehouse mapping hoặc lô nhập, không vá số ở frontend.

### 2026-05-25 - Khuyến mãi sàn sửa load fail/action fail, Shopee Flash Sale live-write pass

- Đã đọc lại guard/docs bắt buộc trước khi sửa: `AGENTS.md`, Core/Warehouse/Automation/Label/Finance/Order/Product/ADS/UI guard, `PROJECT-CURRENT-STATE`, `warehouse-core-map`, `core-data-map`, `marketplace-endpoint-master-checklist`, `marketplace-endpoint-progress`, `python-automation`.
- Production tái hiện lỗi bằng Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`: 8 module read-model đều HTTP 200 nhưng 7 module ngoài Shopee Discount chỉ hiện toast `chờ kiểm quyền/chỉ xem dữ liệu`, chip row có scrollbar trắng và action bị coi là fail vận hành.
- UI Khuyến mãi sàn đã sửa: module chips wrap mobile-first, không còn scrollbar trắng; toast giới hạn tối đa 2 dòng; danh sách chương trình tách tên/shop/trạng thái rõ; Shopee Voucher/Bundle/Add-On/Flash Sale có nút `Xem trước sửa` và `Kiểm tra ghi thật` gọi route backend thật.
- Backend Shopee promotion action nhận `use_cached_payload=true`, tự lấy payload hiện trạng từ `marketplace_vouchers` hoặc `marketplace_promotion_programs` để thực hiện live-write no-change an toàn; Worker bật `SHOPEE_LIVE_WRITE_ENABLED=true`.
- Nhật ký thao tác khuyến mãi đã đọc từ `marketplace_discount_actions` qua `/api/discounts/core` và render trong tab `Nhật ký thao tác khuyến mãi`; UI chỉ hiện kết quả người dùng, không render raw payload/endpoint/request id.
- Live-write sample production: Shopee Flash Sale pass với shop `chihuy1984`, `flash_sale_id=144307500154880`, action `update_shop_flash_sale`, readback `/api/v2/shop_flash_sale/get_shop_flash_sale` verified `true`; no-change nên không cần revert.
- Blocker production đã có bằng chứng: Shopee Voucher trả `no edit permission for the voucher, shopee backend created voucher`; Shopee Bundle/Add-On sample đều `expired` nên Shopee không cho sửa; Lazada Voucher/Freeship/Flexicombo vẫn read-only vì chưa có adapter payload ghi chương trình Lazada an toàn.
- Deploy production: Worker `huyvan-worker-api` version `0c01104b-ca57-4b15-ac28-933464d9fdd7`; Static `shophuyvan-analytics` version `54422a1e-b3f3-48b6-a763-cf47623c35ba`; Cloudflare account `efe50fab1dd644088d681fb14a4838ae`.
- Production UI kiểm bằng Chrome visible profile: tổng quan đủ 12 chip; 8 module mở được, không tràn ngang; desktop/tablet/mobile `1366x900`, `820x1180`, `390x844` không render `payload/endpoint/route/request_id/Core/cache/guard/JSON`.
- Test pass: `node --check` các file sửa, `node scripts/test-ads-operations-ui.mjs`, `node scripts/check-oms-core-regression-lock.mjs`, `npm run lint --if-present` ở `apps/fe`, `npm test --if-present` ở `apps/worker-api`, `git diff --check` trong phạm vi file sửa.

### 2026-05-24 - Tách ADS và Khuyến mãi sàn production pass

- ADS đã bỏ tab quản lý khuyến mãi `Khuyến mãi & ADS`; chỉ còn `Tổng quan`, `Sản phẩm cần xử lý`, `Điều chỉnh ADS`, `Đồng bộ dữ liệu`, `Nhật ký thao tác`, `Cài đặt`. ADS chỉ đọc ảnh hưởng khuyến mãi để ra quyết định quảng cáo, không quản lý chương trình khuyến mãi.
- Khuyến mãi sàn có page riêng `apps/fe/pages/promotions.html`, đủ 8 module: Shopee Discount, Shopee Voucher, Shopee Bundle, Shopee Add-On, Shopee Flash Sale, Lazada Voucher, Lazada Freeship, Lazada Flexicombo; mỗi module có summary, list chương trình, list SKU/sản phẩm, trạng thái và empty state riêng.
- Promotion module read-model mới: `GET /api/discounts/promotion-module-read-model` đọc Promotion Core hiện có (`marketplace_discounts`, `marketplace_discount_items`, `marketplace_vouchers`, `marketplace_promotion_programs`, `marketplace_promotion_items`) và chỉ trả dữ liệu người dùng.
- UI production không render `endpoint`, `payload`, `request_id`, `Core`, `cache`, `guard`, `JSON`, `route`; tab `Điều chỉnh ADS` đã bỏ native select dài cho campaign, thay bằng search + card/list.
- Deploy production: Worker `huyvan-worker-api` version `a637c316-4d53-4198-b20d-ae4f97fc9bf1`; static `shophuyvan-analytics` version cuối `8d8cd111-f332-41f8-ba3e-2753f16963e5`; Cloudflare account `efe50fab1dd644088d681fb14a4838ae`.
- Production Chrome profile `E:\codex-chrome-profiles\shophuyvan-test` pass: ADS từng tab, Khuyến mãi sàn tổng quan, 8 module, đồng bộ/log/cài đặt; desktop/tablet/mobile `1366x900`, `820x1180`, `390x844` không tràn ngang và không vùng trắng lớn.
- Live-write chưa mở rộng kết luận cho 8 module trong lượt này: Shopee Discount giữ baseline live-write đã pass trước đó; Shopee Voucher/Bundle/Add-On/Flash Sale và Lazada Voucher/Freeship/Flexicombo cần kiểm quyền app, sample an toàn, API write, readback và revert trước khi ghi pass.

### 2026-05-24 - ADS Core/UI cleanup và readback live-write

- Đã tạo skill guard mới `shophuyvan-ads-core-guard` và `shophuyvan-ui-end-user-guard`; `AGENTS.md` bắt buộc dùng khi sửa ADS/quảng cáo hoặc UI người vận hành.
- Trang `ADS quảng cáo` đã chuyển sang UI end-user 7 tab, không còn page con kỹ thuật Guard/TopPicks/Discount/Promotion trong runtime. Loader chỉ nạp `ads-end-user-ui.js`; các module frontend ADS cũ đã xoá khỏi `apps/fe/js/dashboard/ads`.
- ADS Core schema đã thêm/chuẩn hóa: `ads_campaigns`, `ads_adgroups`, `ads_product_links`, `ads_daily_metrics`, `ads_decision_read_model`, `ads_write_capabilities`, `ads_action_logs`.
- Capability ADS được ghi vào `ads_write_capabilities`; thao tác preview/apply ghi vào `ads_action_logs` với kết quả người dùng, lỗi dễ hiểu và readback payload backend.
- Shopee Open Platform ADS endpoints đã đối chiếu từ reference chính thức local: read `get_total_balance`, `get_shop_toggle_info`, performance daily/hourly, campaign id/settings; write `create_manual_product_ads`, `edit_manual_product_ads`, `edit_manual_product_ad_keywords`, `create_auto_product_ads`, `edit_auto_product_ads`.
- Lazada Ads API endpoints đã đối chiếu từ reference chính thức local: `searchCampaignList`, `getCampaign`, `updateCampaign`, `searchAdgroupList`, `addAdgroupBatch`, `updateAdgroupBatch`, wallet/report/keyword/product endpoints.
- Lazada `updateCampaign` và `updateAdgroupBatch` nay bắt buộc readback sau ghi; nếu API ok nhưng campaign/adgroup không khớp ngân sách/trạng thái thì UI nhận trạng thái sàn chưa xác nhận, không báo thành công.
- Production đã deploy Worker `huyvan-worker-api` version `61f2a180-5415-4ff1-8506-6ddc1a2f90c0` và Static `shophuyvan-analytics` version `39011766-de16-4607-820e-c2255b2d6ca4`.
- Production Chrome profile `E:\codex-chrome-profiles\shophuyvan-test` đã kiểm từng tab ADS và bấm `Kéo ADS`; sync log mới nhất quét/cập nhật `10.368` dòng, lỗi `0`, Core readback ok.
- Live-write Shopee sample pass: shop `chihuy1984`, campaign `164859807`, action `pause` gửi thật qua `/api/v2/ads/edit_manual_product_ads`, readback `/api/v2/ads/get_product_level_campaign_setting_info` xác nhận đổi; revert `resume` gửi thật và readback xác nhận chạy lại.
- Readback sau revert xác nhận campaign `164859807` đang `ongoing`, `campaign_budget=0`, `roas_target=15`; UI bản `ads-end-user-core-20260524g` đã khóa không gửi `budget/roas` thừa cho action trạng thái.
- Còn mở: tablet/mobile production profile thật chưa được nghiệm thu trong lượt này do công cụ resize profile Chrome không thao tác được và Chrome viewport tách profile bị login wall; desktop không tràn ngang.

### 2026-05-24 - ADS UI vận hành theo decision read-model

- Đã nối màn “ADS quảng cáo” sang decision read-model từ ADS Core, Product Core, Warehouse Core, Finance Core và Promotion Core; UI chỉ render `profit_after_ads`, `roas`, `acos`, `current_cost`, `available_stock`, `promotion_status` từ Core, không tự tính nghiệp vụ.
- Worker ADS dashboard bổ sung `decision_cards`, `decision_summary`, `sku_action_count` và badge thiếu dữ liệu như `Thiếu giá vốn`, `Thiếu tồn kho`, `Thiếu doanh thu ADS`, `Chưa kéo ADS`, `Dữ liệu lỗi`.
- `POST /api/ads/sync-campaigns` trả log vận hành `job_id`, `scanned_count`, `created_count`, `updated_count`, `unchanged_count`, `empty_count`, `failed_count`, `last_error`, `core_readback_ok` để nút Kéo ADS hiển thị tiến trình thật; empty campaign range không bị tính là lỗi API.
- Không thêm live-write giảm/tắt ADS trong lượt này; các nút hành động chỉ mở Guard/chi tiết cho tới khi có Core allowlist và admin confirm.
- Đã sửa lỗi production `normalizeShopeeProductCampaignDailySnapshots is not defined` trong Shopee ADS sync probe; contract test khóa binding normalizer.
- Deploy production cuối: Worker `huyvan-worker-api` version `cc96a278-de20-4f91-9079-231de1f07191`; static `shophuyvan-analytics` version `ce43a2ba-1b1a-4a98-8c9c-3251d45c81f0`.
- Production Chrome profile `E:\codex-chrome-profiles\shophuyvan-test` pass desktop `1366x900`, tablet `820x1180`, mobile `390x844`: không tràn ngang, mobile dùng SKU card list, drawer mobile fullscreen.
- Kéo ADS production pass: `job_id=ads_sync_1779611291216`, quét `3024`, cập nhật `3024`, không đổi `0`, `empty_count=1`, lỗi `0`, `core_readback_ok=true`. Lọc `Cần dừng ADS` và mở drawer SKU pass.

### 2026-05-24 - Purchase/Warehouse Core giá vốn theo lô

- Đã deploy Worker `huyvan-worker-api` version `4dc21f7f-e738-4fd4-b003-0ae1f39c120a` và static `shophuyvan-analytics` version `fd5f6bd6-6cbd-4e10-aa21-3578641ceb45` cho trang “Quản lý nhập hàng chính ngạch”.
- Không thêm endpoint Shopee/Lazada trong lượt này; dữ liệu đi Product Core -> Purchase/Warehouse Core -> Inventory Cost Layer -> `sku_current_cost_read_model`. Rule Open Platform-first vẫn giữ nguyên nếu thiếu dữ liệu marketplace trong lượt sau.
- Production API readback pass: `/api/purchase/read-model?limit=20` trả `warehouse_purchase_core`, sample `400348_100_DAY_DAI_200MM` có `no_purchase_history` và `current_cost_status=missing`.
- Preview import production pass: row hợp lệ `ready`, row thiếu ngày `missing_import_date`, SKU không match Product Core `sku_not_found_in_product_core`. Manual preview pass và export Excel/PDF pass.
- Chưa chạy confirm ghi thật vì chưa có lô nhập/số giá vốn thật được duyệt; không tự bịa giá vốn production.

### 2026-05-24 - TikTok upload giá KM Seller Center đã pass

- TikTok no-API `0909128999` đã có luồng upload giá KM e2e qua Product Master/Promotion Core và local runner visible. Link chương trình lấy từ Product Catalog settings `tiktok_promotion_urls`, UI Product Master có ô `Link chương trình TikTok` để đổi link mới khi TikTok đổi campaign.
- Runner `oms_python/platforms/tiktok/promotion/upload.py` thao tác thật trên Seller Center discount edit: `Chọn sản phẩm` -> `Tải lên hàng loạt` -> tải mẫu/ID sản phẩm -> điền `Product Discount.xlsx` -> upload lại -> `Nhập` -> `Đồng ý và đăng`.
- Job full-shop `2827` pass production: `ready_rows=131`, `uploaded=73`, `skipped=58` do `Sku_id bị trùng lặp`, `failed=0`; Chrome profile `E:\shophuyvan-python-automation\profiles\browser\shophuyvan-runner-tiktok`, `headless=false`.
- Core readback `/api/sync-variations?platform=tiktok&shop=0909128999&include_out_of_stock=1`: `uploaded=73`, `skipped=58`, chưa có trạng thái `103`. UI Product Master render badge cạnh từng dòng.
- Sample `40TACKE6X32MMK243` đã kiểm ID: Product Core row dùng `product_id=1730655569230465831`; file ID TikTok resolve `sku_id=1733420946916607783`; Core/UI sau job `2827` hiển thị `Bỏ qua` vì TikTok báo `Sku_id bị trùng lặp`, giá upload `50.000đ`.
- Guard ID mới: seller SKU xuất hiện ở nhiều `product_id/sku_id` bị skip `ambiguous_tiktok_sku_id`, không fallback đoán ID. Job chọn một phần từ UI không xóa trạng thái các SKU khác; chỉ full-shop mới reset trạng thái cũ.
- Deploy: Worker `a39d79f7-9980-4d78-b3fb-d0d702a97870`, static UI `24e6c980-8ac2-4c6f-a795-5a1cc9d09b34`. Production UI kiểm desktop/tablet/mobile không tràn ngang.

### 2026-05-23 - Promotion Core, R2 upload và TikTok giá khuyến mại

- Shopee API rule đã kiểm theo Open Platform trước khi kết luận: phambich2312 sync read-only `POST /api/discounts/shopee/sync`, dùng `/api/v2/discount/get_discount_list` và `/api/v2/discount/get_discount`, kết quả `total_discounts=1`, `saved_items=138`.
- Product Master preview Shopee API nay trả Promotion Core fields: `discount_id`, `item_id`, `model_id`, `endpoint`, `current_promotion_price`, `target_promotion_price`, `readback_required`; live-write vẫn bị khóa nếu thiếu Discount mapping hoặc nếu SKU đang thuộc module khác như `bundle_deal`.
- R2 upload cho local bot đã kiểm thật: Worker secret `SHV_LOCAL_RUNNER_TOKEN` đã được đặt; Python fallback `/api/upload-url` upload thành công file test `debug/codex_r2_promo_upload_test_20260523.xlsx`.
- TikTok chưa có API write-live, nên dùng local visible browser profile `E:\shophuyvan-python-automation\profiles\browser\shophuyvan-runner-tiktok` để đọc cột `Giá ưu đãi` trên Seller Center. Script mới `oms_python/platforms/tiktok/promotion/tiktok_promo_scrape.py` ghi giá vào Product/Warehouse Core qua `/api/products/update-promo-prices`.
- Kiểm thật TikTok URL discount `7614469433056216853`: scrape 158 dòng, ghi 4 lô, `updated=106`, `readback_count=106`; Product Master production đọc lại `0909128999` thấy 148 SKU còn tồn, 129 SKU có `discount_price`.
- Product Master UI kiểm thật bằng Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`: chọn tất cả 148 SKU TikTok, áp dụng +5% tạo draft cho 141 SKU có base hợp lệ; không bấm lưu live trong bước kiểm UI.
- Worker production: `33b19741-e098-4e6c-9b11-39160249cc8c`; static UI production: `ff0fd41c-b7c1-40d9-b40f-ef9a57e7d517`.
- Còn mở: mapping Product Core của một số SKU phambich2312 chưa khớp item/model trong Shopee Discount cache, nên preview sẽ chặn live-write thay vì tự đoán endpoint.

### 2026-05-21 - Audit profile Chrome automation và profile map chung

- Đã tạo profile Lazada đúng thư mục chuẩn: `E:\shophuyvan-python-automation\profiles\browser\HuyVan_Bot_Data_lazada_kinhdoanhonlinegiasoc`; profile này đang ở Lazada Seller Center Sign Up/Login và chỉ dùng manual verification. Lazada production vẫn dùng Open Platform/Worker API.
- Đã cập nhật `E:\shophuyvan-python-automation\oms_python\core\automation_profiles.py` để mỗi row có `source` và chặn API shop bằng `api_shop_chrome_blocked`.
- Profile audit evidence: `E:\shophuyvan-runtime\debug-payloads\profile-audit-20260521T053551\profile-audit.json`.
- Kết quả audit: TikTok `0909128999` và Shopee no-API `khogiadungcona` đang login/session hợp lệ; `HuyVan_Bot_Data_Shop1` thấy `phambich2312`, `HuyVan_Bot_Data_Shop2` thấy `chihuy2309`, `HuyVan_Bot_Data_Shop3` probable `chihuy1984` nhưng đang cần login. Chưa rename vì các profile đang có Chrome process mở.
- Test guard đã chạy: `python -m py_compile` các file action/profile, `node scripts/test-tiktok-runner-control.mjs`, `node scripts/test-oms-resync-panel.mjs`.
- Local helper đã restart theo đúng PID helper; `/health` hiện trả TikTok `profile_dir=E:\shophuyvan-python-automation\profiles\browser\shophuyvan-runner-tiktok`, không còn stale profile trong `E:\codex-chrome-profiles`.
- API production đã chạy an toàn: Shopee API `chihuy1984`, `chihuy2309`, `phambich2312` gọi order/status sync `limit=1`, `fetch_fees=0`, `suppress_push=1`, đều HTTP 200; Lazada `kinhdoanhonlinegiasoc@gmail.com` order sync HTTP 200 và status/trace `checked=1`, `updated=1`.
- OMS readback production xác nhận API shops không hiển thị Seller Center source trong mẫu 20 dòng/shop; Lazada thiếu Finance API vẫn là `Lãi tạm tính`/`missing:lazada_finance_api`, không fake actual income.
- Shopee no-API Chrome check: `sync_detail` job `658` pass với `parsed=3`, `updated=3`, readback `status/tracking/items`; `pull_orders` job `1168` pass với `parsed=3`, `updated=3`, readback Core đầy đủ. Đã sửa `oms_importer.py` để retry readback khi Worker trả 503 tạm thời.
- TikTok Chrome check: job `1171` phát hiện `orders_scanned=0`; debug evidence `E:\shophuyvan-runtime\debug-payloads\tiktok-zero-orders-20260521T060600` chứng minh body có mã đơn nhưng TikTok đổi sang table layout. Đã sửa `platforms/tiktok/orders/danhsach_donhang.py` thêm fallback table layout; job `1172` pass với `parsed=28`, `updated=28`, readback Core đủ.
- Chặn production chưa pass: `/api/orders/manual-sync/backfill` live vẫn là bản cũ, còn trả runner profile trong `E:\codex-chrome-profiles` và chưa nhận `sync_detail`, `sync_finance`, `retry_label`. Chưa deploy bản local vì worktree bẩn rộng ngoài phạm vi.
- Safety: không gửi live, không sync Payment live, không gọi ship/arrange/confirm/cancel, không taskkill Chrome toàn cục.

### 2026-05-20 - Auto kéo đơn/trạng thái có proof scheduler

- Shop API tự chạy nền bằng Worker/Cron/Webhook: Shopee `chihuy1984`, `chihuy2309`, `phambich2312` và Lazada `kinhdoanhonlinegiasoc@gmail.com`. Radar local log/diagnostic phải bỏ qua các shop này và hiển thị last/next sync từ `/api/shops/api-configs`.
- Shop no-API/local fallback: Shopee `khogiadungcona` dùng Radar scheduler theo `auto_order_enabled`, `auto_status_enabled`, interval và active window; TikTok `0909128999` cũng được Radar queue batch nhỏ khi user bật auto và runner không paused.
- Modal `Tự động kéo đơn` đã chuyển từ trạng thái process-only sang proof scheduler: Radar process/PID/heartbeat, scheduler running, `last_order_run_at`, `next_order_run_at`, `last_order_result`, `last_status_run_at`, `next_status_run_at`, `last_status_result`, `last_error`, `skipped_reason`.
- Local helper thêm `/scheduler/status`, `/scheduler/config` và wake file `E:\shophuyvan-runtime\auto-order-scheduler\wake.json`; `/wake` trả `woke`, `scheduler_running`, `immediate_check_result` thay vì chỉ ping health.
- Safety: không dùng profile user cho automation nền, không taskkill Chrome, không gọi fulfillment/cancel/confirm/arrange, không gửi live và không sync Payment live trong lượt auto order/status.

### 2026-05-20 - Cụm OMS Đồng bộ & tải lại

#### Phạm vi

- Thêm màn vận hành OMS để retry tem lỗi và chủ động backfill detail cho TikTok/Shopee no-API theo ngày/shop/sàn. Không gửi tin live, không sync Payment live, không gọi hành động đổi trạng thái đơn trên sàn.

#### Sửa code

- Worker label thêm alias `POST /api/label/retry-failed`, parse `from/to`, `shop_id`, `label_status`, `dry_run`, `force`, `limit`, retry được các trạng thái lỗi cũ bằng cách đánh giá lại eligibility từ Core.
- Worker order thêm `POST /api/orders/manual-sync/backfill`, queue job `tiktok_seller_detail_finance` hoặc `shopee_seller_detail` theo date range/scope, chặn API shop khỏi Seller Center fallback.
- Eligibility TikTok/Shopee Seller Center hỗ trợ filter `from/to`, `shop`, `missing_only`, `retry_failed`, `pending_settlement_only`, `missing_detail_url_only`.
- OMS thêm panel `Đồng bộ & tải lại` với tab `Tải lại tem lỗi`, `Đồng bộ lại đơn`, `Trạng thái runner`; lỗi kỹ thuật dài chỉ nằm trong tooltip/diagnostic, dòng chính là message ngắn.
- Local TikTok runner phải đọc pause/runtime hiện tại; reason cũ `codex_hotfix_final_pause` không còn được dùng để hard-skip. Sau batch, runner vẫn phải có lock/heartbeat/retry/backoff và trạng thái rõ.

#### Kiểm soát an toàn

- TikTok runner dùng profile `E:\shophuyvan-python-automation\profiles\browser\shophuyvan-runner-tiktok`, batch nhỏ qua local helper, không dùng profile `shophuyvan-test`; nếu thiếu login/session thì trả `runner_requires_login` hoặc lỗi thật.
- Shopee no-API `khogiadungcona` mới được Seller Center fallback; Shopee API shops dùng API-first.
- Không thêm endpoint marketplace mutation, không xoá dữ liệu thật và không quét toàn bộ đơn nếu thiếu ngày/mã đơn.

### 2026-05-20 - Hotfix OMS source/label API theo Open Platform

#### Phạm vi

- Chỉ sửa nguồn OMS, Shopee/Lazada label và hiển thị lỗi ngắn; không gửi tin live, không sync Payment live, không gọi Hủy/Xác nhận/Giao hàng/Sắp xếp vận chuyển/Thao tác khác.

#### Tài liệu Open Platform đã đọc

- Shopee `v2.logistics.get_shipping_document_parameter`, `v2.logistics.create_shipping_document`, `v2.logistics.get_shipping_document_result`, `v2.logistics.download_shipping_document`, `v2.logistics.ship_order`, `v2.logistics.batch_ship_order`.
- Lazada `PrintAWB` `/order/package/document/get`.

#### Kết luận endpoint

- Shopee `create_shipping_document` là bước tạo task chứng từ in/waybill trước khi tải PDF; không phải action giao hàng. Worker chỉ gọi endpoint này trong label flow với `allowDocumentGenerate=true` và `allowFulfillmentAction=false`.
- Shopee `ship_order`/batch ship/arrange/confirm/cancel vẫn bị cấm vì là fulfillment action hoặc làm đổi trạng thái đơn.
- Lazada PrintAWB/package document là endpoint đọc/in AWB; lỗi Cloudflare `Too many subrequests` phải xử lý bằng batch/cursor/retry, không đổ lỗi thiếu endpoint.

#### Sửa code

- Thêm `order-data-source-resolver.js` để khóa API-first cho `chihuy1984`, `chihuy2309`, `phambich2312`, `kinhdoanhonlinegiasoc@gmail.com`; Seller Center fallback chỉ cho `khogiadungcona`; TikTok `0909128999` là manual/local helper.
- Chặn route Shopee Seller Center detail ghi/queue `seller_center_detail_url_not_found` cho API shop; API shop trả `source_mismatch_api_shop_not_seller_center`.
- Shopee label chạy flow `create_shipping_document -> get_shipping_document_result -> download_shipping_document`, nếu PDF chưa sẵn thì lưu `pending_document_generation/shopee_pdf_not_ready` và đặt retry.
- Lazada label backfill default `limit=8`, max `20`, `max_subrequests_per_run=32`; vượt budget thì lưu `lazada_batch_requeued/pending_retry`, `next_retry_at`, không hard fail cả batch.
- OMS row rút gọn lỗi: `Chưa có file tem, sẽ thử lại` và `Batch quá lớn, sẽ tự chia nhỏ`; raw technical chỉ trong title/diagnostic.

### 2026-05-20 - Cleanup khóa vận hành sau realtime status/detail/auto label

#### Phạm vi

- Chỉ cleanup/guard/diagnostic sau khi status realtime, Shopee Seller Center detail và auto label đã chạy.
- Không thêm tính năng marketplace mới, không gửi tin live, không sync Payment live, không đổi trạng thái đơn trên sàn.

#### Sửa code

- Cắt helper frontend Shopee không còn caller `apps/fe/js/modules/handler-shopee.js` để không còn đường tự dựng Seller Center URL từ `id/order_sn`.
- Worker label route `apps/worker-api/src/routes/labels/index.js` chỉ còn download document có sẵn qua `download_shipping_document`; không còn endpoint `create_shipping_document`, `get_shipping_document_result` hoặc cờ `allowCreate`.
- Local Shopee helper `shopee_process.py` bị khóa nhánh nguy hiểm trong workflow này: không tạo shipping document, không poll document tạo mới, không `ship_order`, selector Chuẩn bị/Sắp xếp/Xác nhận bị rỗng.
- Radar/Sync tab local từ chối job `refresh_label` legacy bằng `legacy_refresh_label_disabled`; route public cũ `/api/labels/refresh/*` tiếp tục 410.
- OMS hiển thị thêm `Kết quả`, `Detail verified/not found`, `Retry`, thời điểm/lỗi label runner. Admin shop status hiển thị `Detail parser`, `Tem vận chuyển`, `manual_required`, lỗi runner và retry.
- Thêm guard `scripts/test-legacy-flow-locks.mjs` và đưa vào `apps/worker-api/package.json`.
- Deploy cleanup: Worker chính `huyvan-worker-api` version `0a39c64b-1dcc-424f-a22d-e6748670493f`; static UI `shophuyvan-analytics` version `fcda023f-42df-4ed1-a0be-072f2e62033e`.

#### Kiểm soát an toàn

- Guard chặn frontend gọi `/api/labels/refresh/*`.
- Guard chặn `create_shipping_document`, `get_shipping_document_result`, `ship_order`, `allowCreate` quay lại Worker/Python label/status flow.
- Guard giữ rule Seller Center detail: chỉ resolve URL từ Warehouse/search, không dựng `/portal/sale/order/<order_sn>`.

### 2026-05-19 - Realtime order status, Seller Center fallback và auto label runner

#### Phạm vi

- Gộp 3 luồng tự động: status sync gần realtime, Shopee Seller Center detail cho shop no-API/manual, và auto tải tem cho đơn đủ điều kiện.
- Không gửi tin live, không sync Payment live, không gọi marketplace write/action nguy hiểm, không xác nhận/hủy/sắp xếp vận chuyển/giao hàng và không xóa dữ liệu thật.

#### Sửa code

- Thêm Order status automation columns/metadata vào `orders_v2` qua `status-automation-core.js`: `last_status_sync_at`, `last_status_sync_status`, `last_status_sync_error`, `status_source`, `status_changed_at`, `status_touched_24h`, `status_changed_count`, `next_retry_at`, `seller_center_detail_id`, `seller_center_detail_url`, `detail_url_source`, `detail_url_verified_at`.
- Thêm route tổng `POST /api/orders/status/sync` để chạy Shopee/Lazada API status sync, queue Shopee Seller Center detail, queue TikTok Seller Center fallback và chạy label backfill.
- Cron `scheduled()` gọi status sync API theo shop có API, queue Shopee no-API detail cho `khogiadungcona`, queue TikTok pending settlement và chạy auto label batch nhỏ sau status sync.
- `importOrdersV2()` sau khi kéo/import đơn mới tự queue Shopee Seller Center detail cho shop no-API/manual và gọi `backfillEligibleLabels()` cho đơn vừa import.
- Thêm `shopee-seller-center-detail-core.js` và route `/api/orders/shopee-seller-detail/eligible|queue|backfill|diagnostic`; source luôn là `shopee_seller_center_detail`, không phải Shopee API.
- Thêm local helper Shopee `seller_detail_parser.py` và `seller_detail_backfill.py`; parser mở Chrome profile thật, chỉ đọc DOM/text, resolve URL bằng Warehouse/search, không tự dựng `/portal/sale/order/<order_sn>`.
- Thêm `backfillEligibleLabels()` và route `POST /api/label/backfill-eligible`; runner dùng lại `POST /api/label/:orderId/refresh` với capability read-only. Legacy `/api/labels/refresh/*` vẫn 410.
- OMS read model/UI hiện lần sync cuối, nguồn status, lỗi gần nhất, stale warning, Seller Center detail link và trạng thái tem `Đang chờ tải tem / Đã tải tem / Lỗi / Cần thủ công / Chưa hỗ trợ`.

#### Trạng thái shop/sàn

- Shopee API shops `chihuy1984`, `chihuy2309`, `phambich2312`: status sync bằng Shopee Open Platform; label dùng `logistics.download_shipping_document` read-only với `allowCreate=false`.
- Lazada `kinhdoanhonlinegiasoc@gmail.com`: status sync bằng Lazada API; label dùng AWB/document read-only.
- Shopee no-API `khogiadungcona`: status/detail qua Seller Center detail fallback; label hiện `manual_required` nếu chưa có đường tải tem read-only xác nhận.
- TikTok `0909128999`: status/finance fallback qua Seller Center/local helper khi chưa có API order/token; label `manual_required`.

#### Test

- `npm test` Worker chính pass, gồm finance snapshot, order core, duplicate items, shop display, finance taxonomy, label capability, Shopee Seller detail core, TikTok Seller Center finance và runner diagnostic.
- Python pass: `test_tiktok_seller_detail_parser.py`, `test_shopee_seller_detail_parser.py`, `py_compile` các helper Shopee.

#### Deploy và kiểm production

- Worker chính `huyvan-worker-api` deploy version `7a30c29b-acff-4299-90f0-5c474e849859`; static UI `shophuyvan-analytics` deploy version `2d08050e-f8c8-409e-a5fc-89f459d41119`.
- `POST /api/orders/status/sync` chạy thật: Shopee API `chihuy1984` checked `2`, Lazada `kinhdoanhonlinegiasoc@gmail.com` checked `1`, Shopee no-API `khogiadungcona` queue detail job `647`, TikTok queue detail job `648`.
- Auto label runner chạy thật: Lazada order `528702304756616` chuyển từ eligible sang downloaded, lưu `labels/528702304756616.pdf`; Shopee API batch kiểm thấy các đơn mẫu đã downloaded nên không tải lại.
- Seller Center URL `https://banhang.shopee.vn/portal/sale/order/232855966247234` được đọc bằng Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`; trang hiển thị mã thật `260519RW5S0TA2`, tracking `SPXVN067508201855`, ĐVVC `SPX Express`, 2 item, payment có `actual_income=94.785`. Parser chặn mismatch với mã `260519RWS50TA2` vì không khớp trang.
- Backfill thật cho `260519RW5S0TA2` ghi `status=ok`, `status_source=shopee_seller_center_detail`, `seller_center_detail_id=232855966247234`, `seller_center_detail_url` đã verify, `oms_status=SHIPPING`, `shipping_status=SHIPPED`, finance source `shopee_seller_center_detail`.
- Local runner batch 1 chạy thật cho đơn kế tiếp `260518QQ5KH2CM`; Seller Center search không ra URL nên ghi diagnostic `last_status_sync_status=error`, `last_status_sync_error=seller_center_detail_url_not_found`, `detail_url_source=seller_center_detail_url_not_found`, `next_retry_at=2026-05-19 23:29:30`.
- OMS production bằng profile ShopHuyVan pass desktop `1366x900`, tablet `820x1180`, mobile `390x844`: order mẫu hiện `Nguồn: Seller Center`, `Cập nhật`, `Detail`, tracking, `Đang giao`, `Đã tải tem`, không tràn ngang.
- D1 remote read-only guard: duplicate `orders_v2=0`, duplicate exact `order_items=0`. Không gọi create/ship/arrange/cancel/confirm, không gửi tin live, không sync Payment live.

### 2026-05-19 - Chuẩn hóa capability tải tem vận chuyển

#### Phạm vi

- Chỉ audit và chuẩn hóa capability tải tem theo Shopee API, Shopee no-API/manual, TikTok và Lazada.
- Không gửi tin live, không sync Payment live, không gọi marketplace write/action nguy hiểm, không xác nhận/hủy/sắp xếp vận chuyển và không quét toàn bộ đơn mỗi cron.

#### Sửa code

- `marketplace_shop_capability_core` trả thêm `label_download_mode`, `label_download_supported`, `label_download_source`, `label_download_reason`, `label_download_read_only`, `label_download_requires_manual`.
- `read-core.js` và `GET /api/labels/status` đưa các field capability vào read model label để OMS/Chat/API không tự đoán theo platform.
- `POST /api/label/:orderId/refresh` có guard capability, trạng thái đơn và `dry_run`; route chỉ cho một đơn Shopee/Lazada khi `label_status=eligible`, `supported=true`, `read_only=true`, `requires_manual=false`.
- Shopee chỉ dùng `download_shipping_document` cho document đã sẵn sàng; nhánh `create_shipping_document` bị chặn mặc định bằng `allowCreate:false`.
- Lazada giữ đường read-only PrintAWB/package document; TikTok và Shopee no-API/manual trả `manual_required`, không tạo job helper.
- Webhook marketplace, OMS Kho tem in, drawer Logistics và luồng đánh dấu đóng gói gọi auto label qua `backfillEligibleLabels()`/`POST /api/label/backfill-eligible` theo eligibility/batch nhỏ; không tạo job legacy `refresh_label`. Legacy `/api/labels/refresh/*` vẫn 410.

#### Trạng thái capability

- Shopee API shop: `api_read_only_existing_document`, nguồn `shopee_open_platform:logistics.download_shipping_document`, supported/read-only khi token live + shop id đủ.
- Shopee no-API/manual: `manual_required`, cần xử lý thủ công/helper có guard riêng sau này.
- Lazada API shop: `api_print_awb_read_only`, nguồn `lazada_fulfillment:order.package.document.get`.
- TikTok: `manual_required`, chưa bật API/helper tải tem trong Core.

#### Deploy và kiểm production

- Worker chính deploy `e0d7328f-cd5a-4708-b0cf-39a00503aee8`; static UI deploy `5a3232bc-bd8d-456b-839a-22061d173ef4`.
- Production API pass: `/api/core/shops` trả đúng capability cho Shopee API/manual, Lazada API và TikTok manual; legacy `/api/labels/refresh/*` trả 410.
- Dry-run route chuẩn pass: Shopee API eligible `260517KPTQB410` trả 200 `ok`; Shopee manual `260518QQ5KH2CM`, TikTok `584104642942568017`, Shopee failed-delivery `260513B8AY3JU4` và TikTok cancel `584092999521895880` đều trả 409 `blocked` đúng reason.
- Browser production bằng Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`: OMS/Kho tem in pass desktop `1366x900`, tablet `820x1180`, mobile `390x844`; không tràn ngang, không còn nút bulk legacy `Tải lại từ sàn`/`Tải lại tem lỗi trang này`, chỉ còn `Tải 1 tem read-only`.
- Không gọi live download thật trong lượt kiểm này; chỉ gọi dry-run và GET read-only.

### 2026-05-19 - Xóa/cắt hẳn Chat legacy khỏi frontend/backend

#### Phạm vi

- Chỉ cắt Chat legacy; không thêm tính năng, không gửi tin live, không gọi marketplace action nguy hiểm, không sync Payment live và không xóa dữ liệu thật.
- Áp dụng Warehouse/Core guard: Chat mới đọc Shop/Product/Order/Finance từ Core API, không để route cũ tự map vòng ngoài Core.

#### Sửa code

- Xóa frontend legacy: `apps/fe/pages/chat-marketplace.html`, `apps/fe/js/dashboard/chat-marketplace-page.js`, `apps/fe/js/dashboard/fe-chat-marketplace-loader.js`, toàn bộ `apps/fe/js/dashboard/fe-chat-marketplace/*`.
- Chuyển các link còn sống sang `chat-cskh.html`; bỏ caller OMS `openOrderChatResolver()`/`data-chat-order-open`; service worker không còn gọi `/api/chat/notifications/latest`.
- Xóa backend legacy: `apps/worker-api/src/routes/worker-chat-marketplace/*`, `apps/worker-api/src/core/chat/*`.
- Worker chính `/api/chat/*` trả `410 legacy_chat_route_disabled`; Lazada Chat auth/disconnect cũ trả 410 riêng.
- Bridge giữ lại cho Chat mới: `apps/worker-api/src/routes/marketplace-chat/shopee-bridge.js` với `POST /api/internal/chat-bridge/shopee/sync` và `/messages/send`; `GET /api/internal/chat-bridge/shopee/conversations*` trả `410 legacy_bridge_read_disabled`.
- Product knowledge sync chuyển sang `apps/worker-api/src/core/products/product-knowledge-core.js`, không import Chat legacy.

#### Kiểm production

- Worker chính `huyvan-worker-api` deploy `04e42159-a24d-49e9-9e6e-eaea13b7c59b`; static UI `shophuyvan-analytics` deploy `8c3807de-197a-4daa-81e1-3eb1ac697990`.
- Chat Worker không deploy trong lượt này; `npm test` Chat Worker pass.
- API legacy: `/api/chat/context` và `/api/chat/conversations` trên Worker chính trả `410 legacy_chat_route_disabled`; bridge read cũ trả `410 legacy_bridge_read_disabled`.
- Chat mới production mở bằng Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`: desktop `1366x900`, tablet `820x1180`, mobile `390x844` đều load `46/46` hội thoại, click hội thoại và tab `Đơn` thành công, không tràn ngang.
- Network production không còn request tới `fe-chat-marketplace`, `chat-marketplace` hoặc Worker chính `/api/chat/*`; chỉ còn Chat Worker `/api/chat/*` và Core `/api/core/orders/by-conversation/*`.
- Core guard: `/api/core/shops` pass cho Shopee API/manual, Lazada API và TikTok manual/reference; Finance Core `2026-05-18` `status=ok`, `orders=68`, `gross_revenue=7.624.224đ`; duplicate exact `order_items=0`.
- Runner diagnostic 2026-05-19: `/api/shops/api-configs` phải trả `order_runner_type/name/schedule/running_source/status_label`; admin UI ghép local helper `/health?ensure_report_worker=1` để biết `radar_running` và `report_worker_running`. TikTok/manual nếu helper/report_worker không chạy phải hiện `Chưa có runner tự động`, không gắn API giả.
- Deploy runner diagnostic: Worker chính `d7ef7c28-59c6-4d0c-92ee-8d687c0fe272`, static UI `77ef91bf-c66a-4733-87a9-191d80bf9f83`. Local helper health job đã bật `report_worker` PID `20920`; Chrome production hiện timeout khi fetch `127.0.0.1:8765`, nên UI ghi `chưa xác minh runner local` thay vì báo nhầm chưa có runner.

### 2026-05-18 - Shopee Shop Profile Core cho tên shop Chat/CSKH

#### Endpoint Shopee xác minh

- Mở Open Platform bằng Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`.
- Endpoint chính thức: `GET /api/v2/shop/get_shop_info`, module `Shop`, API name `v2.shop.get_shop_info`, dùng field `shop_name` làm tên shop; field phụ: `region`, `status`.
- Endpoint bổ sung: `GET /api/v2/shop/get_profile`, module `Shop`, API name `v2.shop.get_profile`, dùng field `response.shop_name`, `response.shop_logo`, `response.description`.

#### Sửa code

- `apps/worker-api/src/routes/shops/index.js`: `shop_id` query giờ match `shops.api_shop_id` ngoài `shops.id`; thêm route đọc an toàn `GET /api/shops/shopee-profile-sync`.
- `apps/worker-api/src/core/shops/shopee-profile-core.js`: thêm `normalizeShopProfile()`, `shop_core_profiles`, upsert snapshot API chính thức; chặn tên dạng raw numeric hoặc `Shopee <id>` làm `shop_display_name`.
- `apps/worker-api/src/core/shared-data/core-data-core.js`: `/api/core/shops` và `/api/core/shops/:shopId/summary` trả `shop_display_name`, `shop_name_source`, `shop_profile_source`, `shop_name_missing`; nếu snapshot còn raw thì chuyển về alias hợp lệ hoặc `Shop chưa đồng bộ tên`.
- `apps/chat-worker-api/src/core/shop-display-core.js`: Chat Worker enrich conversation từ Shop Core, không tự đoán tên shop và không nhận raw numeric làm display name.
- `apps/fe/js/dashboard/chat/sync.js`: trạng thái đồng bộ UI dùng `shopDisplayLabel()`, `shop_id` chỉ còn dùng trong payload kỹ thuật.
- `apps/fe/js/dashboard/chat/render.js`, `order-link.js`: render `shop_display_name`; thiếu tên thì hiện `Shop chưa đồng bộ tên` và badge `Thiếu tên shop`.

#### Trạng thái

- Shop có API Shopee sẽ sync tên bằng Shop API chính thức rồi cache vào `shop_core_profiles`.
- Shop chưa API không gọi Shopee API; dùng alias/manual/fallback và không gắn nhãn API chính thức.
- Không đụng Lazada/TikTok/Facebook/Zalo/AI; không gửi tin live.

#### Kiểm production

- Deploy:
  - Worker chính `huyvan-worker-api` version `d8e7ae88-a31e-4e2c-8b71-3a95bb4872b3`.
  - Chat Worker `shophuyvan-chat-api` version `ff2d5b00-9bdb-4f6e-be0f-9825a95875af`.
  - Static UI `shophuyvan-analytics` version `16ebeba1-47cb-4b11-bd4a-47ede90e02f2`.
- Probe Shop API official:
  - `shop=chihuy1984` và `shop_id=170044686`: `get_shop_info.shop_name=GIA DỤNG HUY VÂN`, `region=VN`, `status=NORMAL`; `get_profile.response.shop_name=GIA DỤNG HUY VÂN`, có `shop_logo`.
  - `shop_id=166563639`: `get_shop_info.shop_name=shophuyvan.vn`, `region=VN`, `status=NORMAL`; `get_profile.response.shop_name=shophuyvan.vn`, có `shop_logo`.
- `/api/core/shops` và `/api/core/shops/:shopId/summary` đã trả `shop_display_name`, `shop_name_source=shopee_shop_api`, `shop_profile_source=api`, `shop_name_missing=false` cho `170044686` và `166563639`.
- Chat Worker `/api/chat/conversations?channel=shopee` đã trả display name từ Shop Core; không còn conversation có `shop_display_name` là raw numeric `170044686` hoặc `166563639`.
- Kiểm duplicate read-only: `POST /api/chat/sync` shop `170044686` pass `pulled_conversations=20`, `pulled_messages=0`, `saved_messages=0`, `skipped_duplicates=0`; D1 `platform_message_id=2414019124426817905` vẫn đúng `1` row, status `sent`.
- Kiểm attachment read-only trên UI: nút `Tệp` vẫn báo `attachment_bridge_not_ready`, không fake success và không gửi tin live.
- Kiểm UI production bằng Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`: desktop `1366x900`, tablet `820x1180`, mobile `390x844` đều pass; không tràn ngang, không hiện raw numeric shop id làm tên chính, không gửi tin live.

### 2026-05-18 - Shop/Order/Product Core đọc chung cho Chat/OMS

#### Phạm vi

- Ưu tiên Shopee.
- Không đụng Lazada/TikTok/Facebook/Zalo/AI trong lượt core này.
- Không tạo bảng đơn/sản phẩm riêng cho Chat; Worker chính giữ nguồn `orders_v2`, `order_items`, `order_fee_details`, `products`, `product_variations`.

#### Sửa code

- Thêm `apps/worker-api/src/core/shared-data/core-data-core.js`.
- Thêm route `apps/worker-api/src/routes/core-data/index.js`.
- Mở các endpoint đọc an toàn:
  - `GET /api/core/shops`
  - `GET /api/core/shops/:shopId/summary`
  - `GET /api/core/orders/:orderId`
  - `GET /api/core/orders/by-conversation/:conversationId`
  - `GET /api/core/products/by-sku/:sku`
- Chat UI `chat-cskh.html` nối thêm Worker chính qua `SHOPHUYVAN_CORE_API_BASE`; tab `Đơn` đọc Order/Product Core và hiển thị badge `API`, `Snapshot`, `Fallback`, `Estimated`, `Missing`.

#### Trạng thái

- Shop có API: đọc capability từ `shops` và snapshot D1; sync thật vẫn dùng route hiện có `/api/orders/sync-api-orders` và `/api/products/sync-api-products`.
- Shop chưa API: không gọi API, hiển thị fallback/manual/import/cost setting.
- Worker chính đã deploy version `c6fc36ec-52e1-4714-8474-f4167598020a`, static UI đã deploy version `6fb0babd-e581-47dd-a6d4-2009c9a45fe3`.
- Sync Shopee hẹp shop API `chihuy1984`: `/api/orders/sync-api-orders` pass `fetched=2`, `imported_orders=2`, `imported_items=2`, `saved_fee_details=2`; `/api/products/sync-api-products` pass `fetched_products=1`, `synced_products=1`, `saved_product_catalog_snapshots=1`, `synced_variations=4`.
- Order Core verify: OMS và `/api/core/orders/260518QJM5HP6U` cùng trạng thái raw `LOGISTICS_PENDING_ARRANGE`, label `chờ lấy hàng`, badge `API`.
- Product Master verify: SKU `HV999K241300S` có tên và tồn `34` khớp giữa `/api/products?search=HV999K241300S` và `/api/core/products/by-sku/HV999K241300S`, badge tồn `Snapshot`.
- Chat UI production bằng Chrome profile `E:\codex-chrome-profiles\shophuyvan-test` pass desktop `1366x900`, tablet `820x1180`, mobile `390x844`: tab `Đơn` đọc `/api/core/*`, không còn dòng `Chưa nối Order/Product Core`, không tràn ngang.

### 2026-05-18 - UI Chat/CSKH theo Duoke cho Shopee backend đã pass

#### Phạm vi

- Chỉ sửa UI Chat/CSKH Shopee mới: `apps/fe/pages/chat-cskh.html`, `apps/fe/css/dashboard/chat.css`, `apps/fe/js/dashboard/chat/*`.
- Không sửa backend Lazada/TikTok/Facebook/Zalo/AI; không gửi thêm tin live để tránh spam khách.
- Duoke đã mở bằng Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`; ghi nhận layout rail kênh, inbox, thread, composer và panel khách/đơn/trạng thái.

#### UI đã deploy

- Static UI deploy từ `apps/fe` lên `shophuyvan-analytics`, version mới nhất `7c25b8d8-8c92-4ed3-885e-824631500c8f`.
- Worker chính `huyvan-worker-api`: không deploy trong lượt UI này.
- Chat Worker `shophuyvan-chat-api`: không deploy trong lượt UI này.
- UI production: `https://shophuyvan-analytics.nghiemchihuy.workers.dev/pages/chat-cskh.html`.

#### Kiểm production

- Desktop `1366x768`: pass, list/thread/panel phải rõ, không tràn ngang.
- Tablet `768x1024`: pass, list + thread 2 cột, panel khách/trạng thái dưới thread, không tràn ngang.
- Mobile `390x844`: pass, mặc định vào list, bấm hội thoại vào thread, có `Quay lại`, composer dễ bấm, không tràn ngang.
- Sync Shopee shop API `chihuy1984` sau sửa UI: pass `pulled_conversations=20`, `pulled_messages=0`, `saved_messages=0`, `skipped_duplicates=0`.
- D1 Chat Worker: `platform_message_id=2414019124426817905` có `1` row, status `sent`; refresh UI thread chỉ có `1` bubble cho message này.
- Shop chưa API `khogiadungcona`: UI hiển thị `Chưa có API`, `Gửi tay`, `Manual import`; composer bị khóa, không gọi SellerChat API cho shop manual.
- Attachment: UI hiển thị `Attachment chưa bật`; nút `Tệp` trả `attachment_bridge_not_ready`, không fake success.
- Legacy cleanup: chưa xóa destructive; `chat-marketplace.html`, `fe-chat-marketplace/*`, bridge/readback Shopee legacy vẫn giữ.

#### Ghi chú nối tiếp

- UI mới đã đủ luồng vận hành inbox/thread/capability cơ bản, nhưng chưa thay toàn bộ legacy đơn hàng/sản phẩm/media/notification.
- Lượt sau có thể cleanup sau khi map parity từng tab legacy và bổ sung kiểm regression OMS mở chat.

### 2026-05-18 - Shopee SellerChat full inbox polling cho Chat Worker

#### Endpoint Shopee dùng chính thức

- Conversation list: `GET /api/v2/sellerchat/get_conversation_list`.
  - Params runtime: signed query có `shop_id`, `direction=latest`, `type=all`, `page_size`.
  - Field runtime: `conversation_id`, `to_id`, `to_name`, `latest_message_id`, `latest_message_type`, `latest_message_content.text`, `latest_message_from_id`, `last_message_timestamp`.
  - Timestamp: `last_message_timestamp` là Unix nanoseconds.
- Message history/readback: `GET /api/v2/sellerchat/get_message`.
  - Params runtime: signed query có `shop_id`, `conversation_id`, `page_size`, `offset`.
  - Field runtime: `message_id`, `from_id`, `to_id`, `from_shop_id`, `to_shop_id`, `message_type`, `content.text`, `conversation_id`, `created_timestamp`, `region`, `status`, `source`.
  - Timestamp: `created_timestamp` là Unix seconds.
- Conversation detail tham chiếu: `GET /api/v2/sellerchat/get_one_conversation`.

#### Sửa code

- Thêm bridge sync nội bộ: `POST /api/internal/chat-bridge/shopee/sync`.
- Chat Worker `POST /api/chat/sync` gọi bridge Shopee, lấy inbox theo luồng `get_conversation_list` -> `get_message`.
- Worker chính dùng `last_message_timestamp` để bỏ qua conversation không đổi, tránh kéo sâu toàn bộ lịch sử trong một request.
- Chat Worker merge theo `platform_message_id`, outbound đã `sent` không bị tạo row mới và không bị hạ status.
- Thêm sync state trong Chat Worker D1: `last_synced_at`, `last_success_at`, `last_error_code`, `last_error_message`, `pulled_conversations`, `pulled_messages`, `saved_messages`, `skipped_duplicates`, `sync_cursor`, `last_message_timestamp`.
- Shop Shopee chưa có API không gọi SellerChat API và trả capability đúng: `manual`, `browser_helper` hoặc `disabled`.
- Attachment bridge vẫn chưa bật live; request có attachment trả `attachment_bridge_not_ready`.

#### Kiểm production

- Worker chính `huyvan-worker-api`: deploy version `233760a9-2469-4792-8b0d-284457d8f81c`, account `efe50fab1dd644088d681fb14a4838ae`.
- Chat Worker `shophuyvan-chat-api`: deploy version `15b7d0bb-5d48-4897-9dea-ec35a69a556b`, account `39cf0fe9b3eda88bda53e369770cabeb`.
- `GET /api/chat/health`: pass `ok=true`, mode `d1`.
- Sync full inbox shop API `chihuy1984`:
  - Lượt 1: `pulled_conversations=20`, `pulled_messages=53`, `saved_messages=53`, `skipped_duplicates=0`.
  - Lượt lặp: `pulled_conversations=20`, `pulled_messages=0`, `saved_messages=0`, `skipped_duplicates=0`.
  - D1 Chat Worker vẫn đúng `1` row theo `platform_message_id=2414019124426817905`, status `sent`.
- Shop chưa API `khogiadungcona`: không gọi SellerChat API; response `status=manual_required`, `error_code=shop_api_not_configured`, capability `shop_chat_mode=manual`, `send_capability=manual_only`, `sync_capability=manual_import`.
- UI/refresh API kiểm thread cũ `conv_33eb86de-a954-42ae-b993-737b7dcab632`: vẫn đúng `1` message theo `platform_message_id=2414019124426817905`, status `sent`.
- Chrome profile đã mở để kiểm production UI: `E:\codex-chrome-profiles\shophuyvan-test`.
- Attachment bridge vẫn chưa bật live; request có attachment trả `attachment_bridge_not_ready`.

### 2026-05-18 - Sửa readback Shopee SellerChat không trùng message

#### Endpoint Shopee xác nhận

- Conversation list: `GET /api/v2/sellerchat/get_conversation_list`.
  - Params runtime đã dùng: signed query có `shop_id`, `direction=latest|older`, `type=all`, `page_size`.
  - Field trả về đã thấy: `conversation_id`, `to_id`, `to_name`, `latest_message_id`, `latest_message_type`, `latest_message_content.text`, `latest_message_from_id`, `last_message_timestamp`.
  - Timestamp conversation: `last_message_timestamp` là Unix nanoseconds.
- Message history/readback: `GET /api/v2/sellerchat/get_message`.
  - Params runtime đã dùng: signed query có `shop_id`, `conversation_id`, `page_size`.
  - Field trả về đã thấy: `message_id`, `from_id`, `to_id`, `from_shop_id`, `to_shop_id`, `message_type`, `content.text`, `conversation_id`, `created_timestamp`, `region`, `status`, `source`.
  - Timestamp message: `created_timestamp` là Unix seconds.
- Single conversation endpoint đã được permission probe trước đó xác nhận reachable: `GET /api/v2/sellerchat/get_one_conversation`.
- Nhóm quyền cần app SellerChat/Customer Service App đã bật để gọi các endpoint `v2.sellerchat.*`; detail schema trong Open Platform vẫn có phần bị khóa `error_auth`, nên runtime field ở trên được xác nhận bằng API production thật.

#### Sửa code

- Lỗi gốc nằm ở `apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-message-automation-normalize.js`: `normalizeApiChatTimestamp()` gọi `new Date(number).toISOString()` với timestamp Shopee dạng nanoseconds nên có thể throw `Invalid time value`.
- Thêm `apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-shopee-timestamp.js` với `normalizeShopeeTimestamp()`:
  - nhận `null`, `undefined`, chuỗi rỗng, number, numeric string, ISO string;
  - tự phân biệt Unix seconds, milliseconds, microseconds, nanoseconds;
  - parse fail thì trả chuỗi rỗng để caller fallback có kiểm soát, không throw.
- Mapping readback Shopee hiện dùng `normalizeShopeeTimestamp()` cho `sent_at/created_at` và `last_message_at`.
- `/api/chat/api-sync` nhận thêm `buyer_id/customer_id` để khi conversation id cũ bị Shopee từ chối, sync tìm canonical conversation qua `get_conversation_list` rồi đọc message bằng `get_message`.
- Chat Worker dedupe readback theo `platform_message_id` xuyên qua alias shop name/api shop id; message outbound đã `sent` không bị hạ xuống `synced`.

#### Deploy và kiểm production

- Worker chính `huyvan-worker-api`: deploy version `0ecd4873-a5da-484b-bbce-412d9af06dd1`, account `efe50fab1dd644088d681fb14a4838ae`.
- Chat Worker `shophuyvan-chat-api`: deploy version `1458e82e-f7d9-4a44-ac4e-2a77036cd135`, account `39cf0fe9b3eda88bda53e369770cabeb`.
- Sync production cho shop `chihuy1984`, buyer `60516476`:
  - `POST /api/chat/api-sync` không còn `Invalid time value`.
  - `working_message_path=/api/v2/sellerchat/get_message`.
  - Canonical conversation đọc message: `259916285459215941`.
  - Lượt kiểm lặp lại: `pulled_messages=11`, `saved_messages=0`, D1 Worker chính vẫn chỉ có `1` row theo `message_id=2414019124426817905`.
- Chat Worker `/api/chat/sync` sau cleanup duplicate test:
  - `platform_message_id=2414019124426817905` còn đúng `1` row trong D1 Chat Worker.
  - Status vẫn là `sent`.
  - `/api/chat/messages?conversation_id=conv_33eb86de-a954-42ae-b993-737b7dcab632` trả đúng `1` message theo platform id này.
- Live send Shopee text vẫn là trạng thái pass từ lượt bridge: message đã gửi có `platform_message_id=2414019124426817905`, không gửi thêm tin live mới trong lượt readback để tránh spam khách.
- Attachment bridge vẫn chưa bật live; có attachment thì trả `attachment_bridge_not_ready`, không fake success.
- Không đụng Lazada/TikTok/Facebook/Zalo/AI trong lượt sửa readback này.

### 2026-05-18 - Nối Shopee live bridge cho Chat Worker mới

#### Việc đã làm

- Audit helper cũ:
  - `apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-shopee-send-official.js` có `sendShopeeChatOfficial(env, conversation, options)`.
  - Helper gọi Shopee `POST /api/v2/sellerchat/send_message`, cần shop token/API shop id và `buyer_id/to_id` chính thức.
  - `apps/worker-api/src/features/shopee/api/chatClient.js` có client `chat_client` và `sendShopeeChatText`, cùng endpoint `sellerchat/send_message`.
  - Route legacy `/api/chat/send` vẫn dùng `sendShopeeChatOfficial` qua `worker-chat-send-reply-dispatch.js`.
- Thêm bridge nội bộ trong Worker chính:
  - `POST /api/internal/chat-bridge/shopee/messages/send`.
  - `GET /api/internal/chat-bridge/shopee/conversations`.
  - `GET /api/internal/chat-bridge/shopee/conversations/:id/messages`.
  - Auth bằng header `X-Chat-Bridge-Secret`, secret Worker chính là `CHAT_BRIDGE_INTERNAL_SECRET`.
- Nối Chat Worker mới:
  - `SHOPEE_CHAT_BRIDGE_URL` trỏ tới `https://huyvan-worker-api.nghiemchihuy.workers.dev/api/internal/chat-bridge/shopee`.
  - `SHOPEE_CHAT_BRIDGE_SECRET` set bằng `wrangler secret put`, không ghi secret vào repo.
  - Adapter Shopee chỉ bật bridge khi có cả URL và secret; dry-run không được ghi `sent`.
  - Attachment chưa bật live, trả `attachment_bridge_not_ready`.

#### Deploy và kiểm live

- Worker chính `huyvan-worker-api`: deploy version `9fa6006b-6281-43d5-962f-6e28312548cd` bằng account `efe50fab1dd644088d681fb14a4838ae`.
- Chat Worker `shophuyvan-chat-api`: deploy version `8c89a438-2875-4f68-97ed-cbf3404a0165` bằng account `39cf0fe9b3eda88bda53e369770cabeb`.
- `GET /api/chat/health` Chat Worker: pass `ok=true`, `mode=d1`.
- Bridge không có secret: trả HTTP `401`, không public mở.
- Live send qua full path Chat Worker -> bridge -> Shopee SellerChat:
  - Shop test: `chihuy1984`, buyer test `tester`.
  - Message chuyển `sending` -> `sent`.
  - Shopee trả `platform_message_id=2414019124426817905`.
- Lỗi phát hiện và đã sửa trong lượt này: adapter ban đầu ghép URL bridge sai thành `/messages/send`, gây `Shopee bridge HTTP 404`; đã sửa helper ghép URL và deploy lại Chat Worker.
- Đã dọn bản ghi failed do lỗi URL khỏi D1 Chat Worker.
- Readback hẹp qua `/api/chat/api-sync` legacy đang fail `Invalid time value`, `pulled_messages=0`. Đây là blocker verify/sync đọc lại, không phải lỗi gửi live.

#### Trạng thái

- Shopee text: live qua bridge.
- Shopee attachment: chưa live, không fake success.
- Lazada/TikTok/Facebook/Zalo: không đụng trong lượt này.
- AI: không đụng trong lượt này, vẫn theo cấu hình Chat Worker hiện tại.

### 2026-05-18 - Deploy production Chat/CSKH capability và kiểm thật 3 mode

#### Việc đã làm

- Deploy lại Chat Worker riêng `shophuyvan-chat-api`, không deploy Worker chính `apps/worker-api`.
- Deploy lại static UI từ `apps/fe`; chỉ upload `chat-cskh.html`, `js/dashboard/chat/render.js`, `css/dashboard/chat.css`.
- Bump cache version UI lên `chat-core-20260518c`.
- Kiểm production endpoints: `/api/chat/health`, `/api/chat/settings`, `/api/chat/conversations`, `/api/chat/conversations/:id/messages`, `/api/chat/messages/send`, `/api/chat/sync`.
- Seed dữ liệu test prefix `codex_cap_` để kiểm đủ badge và trạng thái, sau kiểm đã xóa sạch khỏi D1 production.
- Rà Shopee bridge: helper SellerChat cũ có `sendShopeeChatOfficial`, `chatClient.js` và route legacy `/api/chat/send`, nhưng chưa có bridge endpoint riêng đúng shape Chat Worker mới, nên chưa set `SHOPEE_CHAT_BRIDGE_URL`.

#### Deploy

- Chat Worker version: `48b6741d-70b3-48ae-9332-9561ee0ab39d`.
- Static UI version: `1d776058-82ed-4d25-ab55-17ddc9fe8d41`.
- UI production: `https://shophuyvan-analytics.nghiemchihuy.workers.dev/pages/chat-cskh.html`.
- Chat Worker production: `https://shophuyvan-chat-api.zacha030596.workers.dev`.

#### Kiểm production

- API/bridge chưa config:
  - `send_capability=official_api`: `failed`, `adapter_not_configured`.
  - `send_capability=bridge`: `failed`, `adapter_not_configured`.
- `manual`: `manual_pending`, `manual_send_required`.
- `browser_helper`: `queued_for_browser_helper`, `browser_helper_required`.
- `disabled`: `failed`, `adapter_not_configured`.
- `/api/chat/sync` Shopee bridge thiếu cấu hình trả HTTP `501`, `adapter_not_configured`, không tạo duplicate.
- UI mobile `390x844`, tablet `820x1180`, desktop `1366x900`: pass, đủ badge `API chính thức`, `Bridge`, `Browser helper`, `Gửi tay`, `Chưa cấu hình`, không tràn ngang.
- Gửi từ UI production: message shop hiện `Đang gửi` ngay, sau đó `Gửi lỗi`, có nút `Gửi lại`, không cần refresh.
- Test data cleanup: D1 còn `0` conversation và `0` message theo prefix `codex_cap_`.

#### Trạng thái kênh

- Shopee: `adapter_not_configured`, chưa nối live bridge vì chưa có endpoint bridge riêng an toàn đúng shape cho Chat Worker mới.
- Lazada/TikTok/Facebook/Zalo: skeleton `adapter_not_implemented`.
- AI: `suggest_only`, không auto-send.

### 2026-05-18 - Chuẩn hóa capability Chat/CSKH theo shop có API và không API

#### Việc đã làm

- Bổ sung quy tắc vào `AGENTS.md`: Chat/CSKH dùng một Chat Core chung, nhưng capability tách theo `channel + shop_id`.
- Cập nhật schema/docs cho 3 field bắt buộc: `shop_chat_mode`, `send_capability`, `sync_capability`.
- Thêm `apps/chat-worker-api/src/core/capability-core.js` để normalize capability và quyết định trạng thái khi chưa gửi/sync được lên sàn.
- Cập nhật `conversation-core` để lưu capability vào `chat_conversations` và tự migrate thêm cột D1 nếu bảng cũ chưa có.
- Cập nhật `send-core`: frontend vẫn append `sending`; backend lưu outbound trước; nếu không có official API/bridge thì chuyển `failed`, `manual_pending` hoặc `queued_for_browser_helper`, không fake `sent`.
- Cập nhật `sync-core`: chỉ sync qua adapter khi có `webhook` hoặc `polling_api`; browser/manual không trả success giả.
- Cập nhật UI Chat/CSKH để hiện badge `API chính thức`, `Bridge`, `Browser helper`, `Gửi tay`, `Chưa cấu hình`.
- AI vẫn `suggest_only`; policy trả thêm capability và chỉ cho phép xét auto-send khi `send_capability` là `official_api` hoặc `bridge`.

#### Trạng thái vận hành

- Shop có API: dùng Chat Core chung, ưu tiên official API hoặc bridge an toàn; chỉ ghi `sent` sau khi adapter trả success thật.
- Shop không API: dùng `browser_helper`, `manual` hoặc `disabled`; UI không gắn nhãn API và backend không báo đã gửi lên sàn nếu chỉ lưu nội bộ.
- Shopee hiện vẫn `adapter_not_configured` nếu thiếu `SHOPEE_CHAT_BRIDGE_URL`.
- Lazada/TikTok/Facebook/Zalo trong Chat Worker mới vẫn là skeleton `adapter_not_implemented` cho tới khi có adapter/capability riêng được chốt.

### 2026-05-18 - Expose production UI Chat/CSKH mới

#### Việc đã làm

- Chỉnh `apps/fe/pages/chat-cskh.html` để production mặc định gọi `https://shophuyvan-chat-api.zacha030596.workers.dev` qua `window.SHOPHUYVAN_CHAT_API_BASE`.
- Localhost vẫn override về cùng origin để phục vụ kiểm local.
- Deploy static frontend từ `apps/fe` bằng profile `DuAn_shophuyvan-analytics`; không chạy deploy trong `apps/worker-api`.
- Static frontend version: `ca359d12-690f-46df-a5af-dba2758b3100`.
- Production UI: `https://shophuyvan-analytics.nghiemchihuy.workers.dev/pages/chat-cskh.html`.
- Rà Shopee bridge: repo có helper SellerChat cũ trong Worker chính (`worker-chat-shopee-send-official.js`, `features/shopee/api/chatClient.js`), nhưng chưa có bridge endpoint riêng an toàn đúng shape `SHOPEE_CHAT_BRIDGE_URL`, nên không nối live và giữ `adapter_not_configured`.

#### Kiểm tra

- `node --check` pass cho 32 JS trong `apps/chat-worker-api/src` và `apps/fe/js/dashboard/chat`.
- `npm test` trong `apps/chat-worker-api`: pass.
- `git diff --check`: pass, chỉ có cảnh báo CRLF sẵn.
- Token-prefix scan theo yêu cầu trong `AGENTS.md`, `docs`, `apps`: no match.
- Mojibake scan theo AGENTS có false-positive ở chính dòng regex và chữ Việt hợp lệ như `đã`, `sẵn`; không phát hiện hit token.
- HTTP GET `chat-cskh.html`: `200`, có Chat Worker API base và cache version `chat-core-20260518b`.
- Chat Worker `/api/chat/health`: pass `mode=d1`.
- Chat Worker `/api/chat/conversations`: pass.
- Chat Worker `/api/chat/messages/send`: safe Shopee trả `failed`, `error_code=adapter_not_configured`, `saved_status=sending`, không gửi ra sàn.
- Chrome profile `E:\codex-chrome-profiles\shophuyvan-test` không lock trước khi mở; kiểm production qua CDP port `9333`.
- Mobile `390x844`: pass, API base đúng, danh sách hội thoại load được bằng test data tạm, mở thread được, gửi safe message hiện `sending` ngay, sau đó `failed`, có nút `Gửi lại`, sync không tăng số message, không tràn ngang.
- Tablet `820x1180`: pass cùng tiêu chí trên, không tràn ngang.
- Desktop `1366x900`: pass cùng tiêu chí trên, không tràn ngang.
- Sau kiểm đã dọn test data `codex_safe_shop` khỏi D1: còn `0` conversation và `0` message test.

#### Trạng thái kênh

- Shopee: `adapter_not_configured`, chưa live vì chưa có bridge endpoint riêng an toàn và chưa xác minh quyền gửi trong Chat Worker mới.
- Lazada/TikTok/Facebook/Zalo: skeleton `adapter_not_implemented`.
- AI: `suggest_only`, không auto-send.

### 2026-05-18 - Tạo Chat/CSKH Core riêng phase 1-5 và chốt deploy Worker riêng

#### Việc đã làm

- Audit file chat cũ và lập bản đồ ở `docs/features/chat-cskh.md`.
- Tạo schema chuẩn ở `docs/features/chat-cskh.md`: message có `platform_message_id` và `client_temp_id`, conversation có `platform_conversation_id`, attachment chỉ lưu metadata/R2 key.
- Tạo kế hoạch dọn legacy có điều kiện ở `docs/features/chat-cskh.md`.
- Tạo service riêng `apps/chat-worker-api` cho Worker `shophuyvan-chat-api`, D1 `shophuyvan-chat-db`, R2 `shophuyvan-chat-files`.
- Tạo core mới: normalize, merge chống trùng, conversation store, send, sync, AI suggest-only, attachment metadata, identity/customer skeleton.
- Tạo route tối thiểu mới:
  - `GET /api/chat/conversations`
  - `GET /api/chat/conversations/:id/messages`
  - `POST /api/chat/messages/send`
  - `POST /api/chat/sync`
  - `POST /api/chat/ai/suggest`
  - `GET/POST /api/chat/settings`
- Tạo UI mới `apps/fe/pages/chat-cskh.html` và module `apps/fe/js/dashboard/chat/*`, có optimistic append khi bấm gửi, merge response theo `client_temp_id`, trạng thái `sending/sent/failed`, nút gửi lại và tab AI/Đơn-SP/Lịch sử.
- Cập nhật `AGENTS.md`, `apps/chat-worker-api/README.md`, `docs/features/chat-cskh.md`, `docs/features/chat-cskh.md`, `docs/features/chat-cskh.md` để chốt hướng hiện tại: mono-repo `shophuyvan-analytics`, Cloudflare Worker/D1/R2 riêng cho Chat, repo riêng chat là hướng tương lai chưa dùng làm blocker.
- Deploy production Worker riêng `shophuyvan-chat-api`, không deploy Worker chính OMS/Dashboard/Finance/Product.

#### Trạng thái vận hành

- Shopee: adapter mới chỉ gửi live khi có endpoint cầu nối chính thức `SHOPEE_CHAT_BRIDGE_URL`; nếu thiếu cấu hình thì lưu message và trả `failed` với `adapter_not_configured`, không fake success.
- Lazada/TikTok/Facebook/Zalo: đã có skeleton adapter trả `adapter_not_implemented`.
- Internal: dùng cho kiểm local và ghi chú nội bộ, không đại diện gửi ra sàn.
- AI: chỉ `suggest_only`, chưa tự gửi lên sàn.
- Legacy `chat-marketplace.html`, `fe-chat-marketplace/*`, `worker-chat-marketplace/*` vẫn giữ nguyên để không làm mất OMS/dashboard hiện tại.

#### Kiểm tra

- `node --check` pass cho 32 JS mới trong `apps/chat-worker-api/src` và `apps/fe/js/dashboard/chat`.
- `npm run check` và `npm test` trong `apps/chat-worker-api`: pass.
- `node scripts/check-chat-core-local.mjs`: pass, xác nhận internal gửi `sent`, Shopee thiếu adapter chuyển `failed`, message sync có `platform_message_id` merge vào `client_temp_id` cũ không tạo duplicate.
- Local server `scripts/serve-chat-core-local.mjs` đã chạy ở `http://127.0.0.1:8789/pages/chat-cskh.html`.
- In-app browser kiểm mobile `390x844`, tablet `820x1180`, desktop `1366x900`: tin shop hiện ngay trạng thái `Đang gửi`, sau adapter lỗi chuyển `Gửi lỗi` và có nút `Gửi lại`, không tràn ngang.
- Lệnh quét token prefix trong `AGENTS.md`, `docs`, `apps`: không có match.
- Lệnh quét mojibake theo mẫu AGENTS có false-positive ở chính dòng hướng dẫn regex và chữ Việt hợp lệ như `đã`, `sẵn`; không phát hiện token thật trong phạm vi quét.
- `wrangler whoami` dùng profile `shophuyvan-chat-api`: pass, account `39cf0fe9b3eda88bda53e369770cabeb`.
- `npx wrangler deploy --dry-run` trong `apps/chat-worker-api`: pass, binding chỉ gồm D1 `shophuyvan-chat-db`, R2 `shophuyvan-chat-files`, biến môi trường Chat.
- `npx wrangler deploy` trong `apps/chat-worker-api`: pass, Worker `shophuyvan-chat-api`, URL `https://shophuyvan-chat-api.zacha030596.workers.dev`, version `7b3b1302-9d54-413a-a890-5b72f66dbb89`.
- Production API: `/api/chat/health` pass mode `d1`, `/api/chat/conversations` pass.
- Production safe send Shopee: message lưu trạng thái đầu `sending`, kết quả cuối `failed`, `error_code=adapter_not_configured` vì chưa có `SHOPEE_CHAT_BRIDGE_URL`.
- Production sync Shopee khi chưa có bridge: HTTP `501`, `adapter_not_configured`, số message test không tăng sau sync nên không tạo duplicate.
- UI production `https://shophuyvan-analytics.nghiemchihuy.workers.dev/pages/chat-cskh.html` trả `404`; chưa kiểm mobile/tablet/PC trên production vì chưa deploy/route frontend trong lần này để tránh deploy nhầm Worker chính.

### 2026-05-15 - Audit Shopee real action, tách Ads/Marketplace client và khóa ghi giả

#### Việc đã làm

- Tạo `docs/features/marketplace-api.md` để chỉ rõ module nào đang gọi Shopee API thật, module nào chỉ cache/preview/queue nội bộ.
- Tạo `docs/features/marketplace-api.md` để tách app `Ads Service` khỏi app Marketplace/Seller/Marketing cho Discount/Voucher/Bundle/Add-On/Flash Sale.
- Thêm Shopee client chuẩn trong `apps/worker-api/src/features/shopee/`: ký request v2, tách `ads_client` và `marketplace_client`, refresh token, map lỗi, mask secret và guard `SHOPEE_LIVE_WRITE_ENABLED`.
- Thêm diagnostics admin `POST /api/admin/shopee/diagnostics` và page `pages/admin-shopee-diagnostics.html` để test Ads balance/toggle/performance, shop/item/model, Discount, Voucher, Bundle, Add-On và Flash Sale bằng endpoint đọc thật.
- Thêm live-write guard cho Shopee Discount/promotion actions và ADS campaign actions. Khi `SHOPEE_LIVE_WRITE_ENABLED=false`, backend trả `live_write_disabled`, `sent_to_shopee=false`, không fake success.
- Mở rộng queue promotion: `client_type`, `shopee_endpoint`, `send_status`, `verify_status`, `error_code`, `error_message`, `raw_response_masked`, `sent_at`, `verified_at`.
- Hạ copy UI `Khuyến mãi sàn`: Voucher/Bundle/Add-On/Flash Sale chuyển thành `Cần kiểm tra API`/`Ghi thật: khóa`; Lazada promotion ghi rõ chưa kết nối API ghi thật.

#### Trạng thái vận hành

- Shop Shopee có API: trước khi ghi thật phải chạy diagnostics, xác nhận app đúng client, token còn hạn, seller đã authorize và endpoint trả PASS. Discount là luồng duy nhất đang có execute queue thật, vẫn bị live-write guard chặn nếu chưa bật.
- Shop Shopee chỉ có app Ads Service: chỉ dùng cho ADS. Không dùng app Ads để gọi Discount/Voucher/Bundle/Add-On/Flash Sale.
- Shop không API: tiếp tục cache/import/browser có log, không gắn nhãn đồng bộ API hoặc gửi sàn.
- Lazada: các card promotion write bị khóa rõ nếu chưa có Lazada API write live.

#### Kiểm tra còn phải chạy sau deploy

- Mở production `pages/admin-shopee-diagnostics.html` bằng profile `ProductionAdminTest`, chạy diagnostics và đối chiếu `request_id` trong Shopee Console > API Access Log.
- Chỉ bật `SHOPEE_LIVE_WRITE_ENABLED=true` sau khi diagnostics pass và có một sản phẩm/chương trình test nhỏ được người vận hành xác nhận.
- Không chạy live write hàng loạt cho tới khi endpoint tương ứng đã có response Shopee + refetch verify.

### 2026-05-15 - Shopee promotion/ADS/TopPicks verify-first và UI mobile-first

#### Việc đã làm

- Thêm core kết quả Shopee action thống nhất cho các thao tác ghi: `ok`, `endpoint`, `action`, `shop_id`, `object_id`, `request_id`, `payload_preview`, `raw_error`, `raw_response`, `verified`, `verify_result`.
- Shopee Discount `update/end/delete` không còn báo thành công nếu `error_list`, lỗi top-level hoặc refetch không xác nhận đúng item/model/trạng thái.
- Shopee Voucher, Bundle, Add-On, Flash Sale chuyển sang preview/confirm/apply/refetch; Flash Sale create bắt buộc có `timeslot_id` thật từ Open Platform.
- ADS Manual Product Ads edit bắt buộc refetch campaign setting sau POST để verify status/budget/ROAS target. UI đổi dropdown bật/tắt thành toggle xanh/xám và rollback theo kết quả backend.
- TopPicks thêm route action có preview/confirm/refetch list verify; UI ghi rõ API không trả attribution đơn hàng trực tiếp.
- Frontend ADS thêm toast, API error/result panel, modal xác nhận riêng thay `alert()`/`confirm()`, và chỉnh responsive mobile/tablet/desktop.
- Tạo báo cáo `docs/generated/shopee-live-api-audit.md` và `docs/features/ui-ux.md`.

#### Trạng thái vận hành

- Shop Shopee có API: route đã sẵn sàng gọi Open Platform thật và chỉ báo thành công khi Shopee refetch xác nhận. Nếu token/quyền/object/status transition lỗi, response trả đủ endpoint, action, shop, object_id, request_id, message và payload đã che secret.
- Shop Shopee thiếu quyền/token: không được hiện success; UI phải ghi thiếu quyền endpoint/module hoặc read-only.
- Shop không API: không gọi Open Platform; tiếp tục dùng cache/import/browser helper có log, không gắn nhãn đã đồng bộ API.
- Live mutation chưa chạy trong phase này vì chưa có `SHOPEE_AUDIT_SHOP` và allowlist object an toàn. Không có object nào được xóa/tạo/sửa thật trong lần kiểm này.

#### Kiểm tra

- `npm run shopee:test:dry` trong `apps/worker-api`: pass ở chế độ an toàn, các live call được đánh dấu `skipped` khi thiếu shop/allowlist.
- `npm test` trong `apps/worker-api`: pass.
- `node --check` pass cho các file Worker/FE đã chỉnh.
- `node scripts/check-code-size.mjs`: pass, không có code file vượt 30KB; còn danh sách warning >28KB để theo dõi.
- `node scripts/check-fe-separation.mjs`: pass; còn warning inline style nhỏ ở các page legacy.
- Chrome/CDP local kiểm ADS page ở 360, 390, 768, 1024, 1440px: không overflow ngang, không lỗi font tiếng Việt, có confirm modal/API panel/toggle.

#### Việc còn chặn

- Cần cung cấp `SHOPEE_AUDIT_SHOP` và allowlist object đã kết thúc/được phép thao tác để chạy `npm run shopee:test:live`.
- Sau deploy cần mở production `ads.html` bằng profile `ProductionAdminTest` và thao tác lại luồng thật. Nếu profile hết phiên đăng nhập, cần người dùng đăng nhập thủ công.

### 2026-05-14 - Repair order_items thiếu và gom route Worker theo feature

#### Việc đã làm

- Thêm endpoint `GET/POST /api/orders/backfill-missing-items` cho Shopee: đọc `orders_v2` đang thiếu `order_items`, gọi Shopee `/api/v2/order/get_order_detail` theo danh sách `order_id`, chỉ import detail có `item_list`.
- Endpoint repair dùng lại `fetchShopeeOrderDetails()`, `buildShopeeImportPayload()` và luồng `importOrdersV2`; đặt `suppress_push=true`, `skip_inventory=true` để không đẩy realtime hoặc trừ kho cho đơn lịch sử.
- Gom route Worker root vào folder theo feature và giữ wrapper mỏng để public API/import cũ không đổi; bản đồ nằm ở `docs/refactor-file-map.md`.
- Ghi báo cáo cleanup dữ liệu tại `docs/data-cleanup-report.md`.

#### Trạng thái vận hành

- Shop có API: Shopee có thể backfill item thiếu bằng endpoint repair riêng, không phụ thuộc `get_order_list` theo `update_time`.
- Shop không API: không đổi luồng; không insert placeholder và không gắn nhãn đồng bộ API.
- An toàn dữ liệu: không xóa `orders_v2`, không xóa `order_items` hợp lệ, không xóa đơn có revenue.

#### Đã deploy và kiểm production thật

- Worker production đã deploy version `8fa2cd50-0ccc-4ee7-ab06-734fee038596`.
- Production `GET /api/orders/backfill-missing-items?platform=shopee&shop=chihuy1984&limit=50` trả `status=ok`, `missing_before=47`, `fetched_details=47`, `details_with_items=47`, `imported_orders=47`, `imported_items=61`, `missing_after=0`.
- Gọi lại endpoint repair cùng tham số trả `missing_before=0`, `selected_orders=0`, `missing_after=0`.
- D1 remote sau backfill chỉ còn nhóm thiếu item của `chihuy1984` có `revenue=0`: `CANCELLED/CANCELLED` 13 đơn và `COMPLETED/COMPLETED` 3 đơn.
- Route cũ `/api/orders/sync-api-orders` vẫn hoạt động khi smoke test giới hạn `platform=shopee&shop=chihuy1984&limit=1&fetch_fees=0&fetch_tracking=0`, trả `status=ok`, `fetched=1`, `imported_orders=1`, `imported_items=1`.

### 2026-05-14 - Sửa doanh thu báo cáo, đơn hoàn âm tiền, SKU và quét đóng gói

#### Việc đã làm

- Thêm core `order-return-inference-core` cho đơn Shopee doanh thu import bằng `0` nhưng có giá trị gốc/đã hoàn toàn phần: chỉ giữ phí hoàn/trả `1.620đ`, không giữ vốn và không phân bổ ADS khi chưa có Payment/Escrow thật.
- Rebuild production Shopee tháng 04 cho `order_analytics`, sửa top SKU/đơn âm tiền để không nhân toàn bộ lỗ vào từng SKU khi thiếu tỷ lệ doanh thu dòng.
- Sửa `/api/report-summary` và KPI Dashboard: tab `Theo Báo Cáo Sàn` dùng doanh thu ròng sau hoàn/hủy, hiện doanh thu gốc, hoàn/hủy đã trừ, chênh lệch import và chi tiết theo shop.
- Lọc shop sinh tự động dạng `Shopee <id>` khi đã có shop canonical như `phambich2312`; callback Shopee ưu tiên shop tên thật.
- Cron API sync đổi sang quét tất cả shop API theo batch nhẹ cho đơn/trạng thái thay vì xoay vòng một shop duy nhất.
- Trang SKU thêm nút `Tạo sản phẩm`; lưu SKU/product metadata không gửi stock khi kho bị khóa bởi ShipXanh; `Copy NB` tìm SKU nội bộ exact trước khi tạo mới.
- Preview shop/API đổi nhãn bị chặn/preview rõ bằng tiếng Việt; trạm quét đóng gói không phát âm mã đơn/mã vận đơn, chỉ dùng mã để tra cứu và log.
- Thêm guard `scripts/check-code-size.mjs`, workflow `.github/workflows/code-size-guard.yml`, và xuất tree KB tại `artifacts/project-tree-kb-2026-05-14.txt`.

#### Trạng thái vận hành

- Shop có API: Shopee API shops được cron quét đơn/trạng thái theo batch nhẹ; doanh thu báo cáo đọc dữ liệu report net và order analytics đọc core tài chính đã chuẩn hóa.
- Shop không API: không đổi luồng, vẫn import/browser có kiểm soát; UI không gắn nhãn đồng bộ API cho shop chưa có API.
- Shopee tháng 04: các đơn suy luận hoàn/trả toàn phần đang tính theo phí còn lại, không dùng fallback giá vốn/ADS.

#### Kiểm tra

- `node --check` pass cho `19` file JS/MJS đã chạm.
- Import smoke pass: `buildZeroRevenueReturnFinance()` trả `amount=-1620`; `buildPublicShopRows()` chỉ giữ `phambich2312`, không giữ `Shopee 166563639`.
- Worker production đã deploy version `6e3e7a8b-0c88-4d4d-8622-ba0fc8783e30`; frontend/static production đã deploy version `c752d883-65d3-46ee-a8ee-29b71ee198f2`.
- Production `/api/shops` hiện chỉ còn `6` shop thật, không còn shop `Shopee 166563639`.
- Production `/api/report-summary?from=2026-04-01&to=2026-04-30` trả `gross=190.788.888đ`, `net=185.135.857đ`, `refund=5.509.000đ`, `6` shop.
- Production D1 `order_analytics` đã kiểm `260411HCTWXDA7`: `actual_income=-1620`, `platform_fees=1620`, `cost_of_goods=0`, `ads_cost_allocated=0`, `net_profit=-1620`, `actual_income_source=orders_v2_zero_revenue_return_fee`.
- Chrome profile `ProductionAdminTest` đã mở Dashboard thật tháng 04: tab báo cáo hiện `DT báo cáo ròng`, `Hoàn/hủy đã trừ` và chi tiết theo shop gồm `phambich2312`; SKU page có `Tạo sản phẩm`; product-detail tạo mới mở được; admin-products đã load `copy-internal-sku.js`; CCTV packing không đọc mã trong câu phát âm.
- Guard 30KB đã chạy và đang chặn đúng các file legacy còn quá ngưỡng; cần split tiếp trước khi CI xanh toàn bộ.

### 2026-05-13 - Sửa lãi ròng Shopee Payment/Escrow và làm rõ UI Khuyến mãi sàn

#### Việc đã làm

- Tách cụm `order-analytics` theo core tự trị để giữ file dưới 30KB:
  - `apps/worker-api/src/routes/order-analytics.js` chỉ còn wrapper route.
  - `apps/worker-api/src/routes/order-analytics/order-analytics-rebuild-core.js` giữ luồng rebuild/sync.
  - `apps/worker-api/src/core/order-analytics-shared-core.js` và `apps/worker-api/src/core/order-analytics-finance-core.js` gom helper dùng chung.
- Sửa adapter Shopee Payment/Escrow để giữ đúng dấu âm/dương của `escrow_amount` khi lưu `order_fee_details.settlement`; đơn trả hàng/hoàn tiền không còn bị đổi thành số dương.
- Mở sync escrow detail ngay trong rebuild `Lãi ròng API`: khi bấm `Đồng bộ Payment + tính lại`, Worker kéo thêm `get_escrow_detail` cho Shopee và lưu lại `order_fee_details`.
- Sửa core tài chính đơn:
  - nếu Shopee Payment/Escrow đã trừ hoàn tiền thì không trừ hoàn lần hai;
  - nếu là hoàn toàn bộ thì nhả `cost_of_goods=0`, không trừ vốn lần hai;
  - nếu ledger return còn thiếu nhưng raw Payment đã có hoàn tiền thì gắn `return_status=RETURN_REFUND`.
- Sửa UI `Lãi ròng API`:
  - nhãn trạng thái `RETURN_REFUND` hiển thị `Trả hàng / hoàn tiền`;
  - đơn âm có chip giải thích `Payment API đã trừ hoàn tiền` và `Không trừ vốn lần hai`;
  - trạng thái bảng và CSV ưu tiên `return_status` trước `shipping_status/oms_status`.
- Làm rõ UI `Khuyến mãi sàn`:
  - tên module và action hàng đợi đổi sang tiếng Việt đúng nghiệp vụ;
  - tab `Danh sách` có `Xóa cache` và nút trạng thái sàn theo từng dòng;
  - tab `Chi tiết / giá` có empty state rõ ràng, không còn panel trắng;
  - các module khóa ghi thật dùng nút `Xem trạng thái endpoint` thay vì nút mơ hồ.
- Sửa core ADS overlap trong `promotion_tool_core`: campaign có SKU rỗng không còn bị join vào mọi SKU khuyến mãi; phần spend chưa map SKU được tách riêng thành `unmatched_campaigns/unmatched_spend`.
- Thêm route xóa cache read-only:
  - `POST /api/discounts/promotion-cache/delete`
  - chỉ xóa D1 nội bộ, không gửi lệnh xóa lên sàn.

#### Trạng thái vận hành

- Shop Shopee có Payment API:
  - `actual_income` ưu tiên `get_income_detail`, thiếu thì lấy `get_escrow_detail`;
  - đơn hoàn toàn bộ đọc đúng `escrow_amount` âm, không trừ vốn lần hai, không nhân đôi hoàn tiền.
- Shop không có API: không đổi luồng; vẫn chỉ dùng dữ liệu tham chiếu/import/browser có kiểm soát và không gắn nhãn Payment API.
- `Khuyến mãi sàn` vẫn là read-only cho Voucher/Bundle/Add-On/Flash/Freeship/Flexicombo/Early Bird; Shopee Discount tiếp tục là module duy nhất có guard ghi thật.

#### Kiểm tra

- `node --check` pass cho toàn bộ file đã đụng ở Worker/API/FE của `order-analytics`, Shopee escrow, `promotion_tool_core` và ADS promotion UI.
- Worker production đã deploy version `be93c0f5-92ef-46b8-b57f-75e3ca921021`.
- Frontend/static production đã deploy version `4f1bbcfe-06d3-4032-8fdc-f5e4f7d71e54`.
- Production API `GET /api/order-analytics?from=2026-05-12&to=2026-05-13&platform=shopee&shop=chihuy1984&limit=120&rebuild=1&sync_payment=1` trả:
  - `2605127JX9N4N6`: `actual_income=-1620`, `platform_fees=1620`, `cost_of_goods=0`, `refund_deduction=450000`, `return_status=RETURN_REFUND`, `net_profit=-1620`.
  - `260513A4HT5Q1Y`: `actual_income=62175`, `actual_income_source=shopee.payment.get_escrow_detail`, `platform_fees=16825`, `cost_of_goods=28500`, `net_profit=33675`.
- Production D1 `order_fee_details` đã lưu đúng dấu settlement:
  - `2605127JX9N4N6`: `settlement=-1620`, `total_fees=1620`.
  - `260513A4HT5Q1Y`: `settlement=62175`, `total_fees=16825`.
- Chrome profile `ProductionAdminTest` trên production:
  - tab `Lãi ròng API` hiển thị trực tiếp dòng `260513A4HT5Q1Y` với `Escrow API`, `62.175đ` thực nhận và `33.675đ` lãi ròng;
  - tab `Khuyến mãi sàn > Tính năng` hiện đủ `9` card;
  - tab `Khuyến mãi sàn > Danh sách` hiện các dòng chương trình với nút `Mở chi tiết`, nút trạng thái và `Xóa cache`;
  - tab `Khuyến mãi sàn > Chi tiết / giá` hiển thị empty state tiếng Việt, không còn trắng;
  - tab `Khuyến mãi sàn > Hàng đợi duyệt` hiển thị `Mua kèm deal · Quy tắc giá theo tồn kho`, không còn raw `bundle_deal` / `stock_price_rule`;
  - tab `Khuyến mãi sàn > Tổng quan core` hiển thị note `campaign ADS chưa map được SKU` và các dòng rủi ro đầu tiên đều `ADS 0đ`, không còn bị dàn một số spend lớn giống nhau cho mọi SKU.
- Mobile production 390px tại `ads.html`:
  - `viewport=390`, `bodyWidth=390`, `overflow=false`;
  - khu `Khuyến mãi sàn > Tính năng` vẫn hiện đủ `9` card, không tràn ngang.

### 2026-05-13 - Tách core tự trị ADS, promotion và api-sync dưới 30KB

#### Việc đã làm

- Tách `apps/worker-api/src/routes/api-sync.js` thành wrapper nhỏ và các module theo nhóm `common`, `shopee`, `lazada`, `ads`, `finance`, `orders`, `products`, `returns`.
- Tách `apps/worker-api/src/routes/discounts.js` thành wrapper nhỏ và các module theo nhóm `common`, `shopee/discounts`, `shopee/vouchers`, `shopee/promotions`, `lazada/vouchers`, `lazada/promotions`.
- Tách `apps/fe/js/dashboard/ads.js` thành loader nhỏ và các file con trong `apps/fe/js/dashboard/ads/`; trang ADS vẫn nạp theo đúng thứ tự để giữ hành vi cũ.
- Tách CSS/script inline của `apps/fe/pages/ads.html` ra `apps/fe/css/ads/ads-page.css` và `apps/fe/js/dashboard/ads/ads-page-controls.js`; `ads.html` đã dưới 30KB.
- Xuất cấu trúc file và dung lượng tại `artifacts/ads-api-sync-core-file-structure-20260513.txt`.

#### Trạng thái vận hành

- Shopee/Lazada/TikTok không đổi endpoint và không tạo dữ liệu giả; các route hiện tại vẫn đi qua wrapper cũ để giữ contract import.
- Shop có API: ADS/promotion/read-only sync tiếp tục đọc Open Platform qua core đã tách; Shopee Discount ghi thật vẫn chỉ qua guard/admin như trước.
- Shop không API: vẫn chỉ dùng dữ liệu tham chiếu/import/browser có kiểm soát; không gắn nhãn đồng bộ API cho shop chưa có API.
- Các file mới trong cụm đã xử lý đều dưới 30KB; một số file legacy ngoài cụm ADS/promotion/api-sync vẫn cần tách ở các đợt riêng để đạt chuẩn toàn hệ thống.

#### Kiểm tra

- `node --check` pass cho wrapper và toàn bộ module mới của `api-sync`, `discounts`, ADS frontend.
- Import ESM trực tiếp pass: `api-sync.js` xuất 67 symbol, `discounts.js` xuất 20 symbol.
- Worker dry-run pass, deploy production version `819744c3-0b4a-47fa-8758-baf7bcccf2e1`.
- Frontend/static dry-run pass, deploy production version `d84c66ad-5db2-4b01-9ce4-97450a6bc025`.
- Production API đọc an toàn `GET /api/discounts/promotion-tool-core?limit=1` trên Worker trả `status=ok`, `mode=promotion_tool_core`, endpoint summary `done=8`, `locked=8`.
- Production API đọc an toàn `GET /api/ads?from=2026-05-01&to=2026-05-13&limit=1` trả `status=ok`.
- Production `ads.html` trả HTTP 200, đã nạp `ads-page.css?v=ads-core-split-20260513` và `ads.js?v=ads-core-split-20260513`, không còn `<style>` inline trong HTML.
- Chrome profile `ProductionAdminTest` qua CDP mở production ADS thật: trang không bị chuyển login, loader nạp 12 chunk ADS, tab `Khuyến mãi sàn` và tab con `Tính năng/Cập nhật cache` thao tác được, không có `.ads-error`.
- Mobile CDP 390px trên ADS production: `bodyWidth=390`, `viewportWidth=390`, tab `Khuyến mãi sàn/Tính năng` hiển thị 18 feature card DOM và không tràn ngang.

### 2026-05-13 - Tách core import đơn và chặn Shopee hoàn giả từ trạng thái phụ

#### Việc đã làm

- Tách parser import đơn frontend thành các core nhỏ theo sàn: `apps/fe/js/parser/shared.js`, `shopee.js`, `tiktok.js`, `lazada.js`, `orders-v2.js`; `apps/fe/js/parser/index.js` chỉ còn điều phối.
- Tách HTML/CSS/JavaScript của trang import: `apps/fe/index.html`, `apps/fe/css/orders/import-orders.css`, `apps/fe/js/orders/import-orders.js`.
- Thêm core backend `apps/worker-api/src/core/orders/shopee-status-core.js` để gom phân loại trạng thái Shopee từ Open Platform, không để route `api-sync.js` tự giữ logic phân loại riêng.
- Chặn lỗi Shopee `COMPLETED` bị ghi thành `return`: core mới không trộn `return_status` phụ vào logistics chung và ưu tiên trạng thái hoàn tất trước chữ `RETURN/REFUND` nằm trong trường phụ.
- Parser Shopee import file chỉ tính `Trả hàng/Hoàn tiền` khi có trạng thái xử lý thật; nhãn generic/rỗng/`Không có` không còn bị tính thành đơn hoàn.

#### Trạng thái vận hành

- Shop Shopee có API: đồng bộ trạng thái tiếp tục đi qua Open Platform, nhưng `COMPLETED` không bị return-text phụ ghi đè thành Hoàn; Returns API/ledger vẫn là nguồn cần dùng để xác nhận hoàn thật.
- Shop Shopee không API: import file dùng parser mới, phân loại Hủy/Hoàn từ cột file và cost setting như cũ, nhưng đã chặn nhãn generic gây sai KPI.
- Lazada/TikTok: parser được tách file nhỏ, giữ nguyên logic đang chạy; chưa mở thêm endpoint mới trong phase này.

#### Kiểm tra

- `node --check` pass cho các module import mới, parser theo sàn, core Shopee status mới và `api-sync.js`.
- Test core Shopee status: `COMPLETED` kèm `RETURN_REFUND` ở trường phụ trả về `normal`; `TO_RETURN` thật vẫn trả về `return`.
- Worker production đã deploy bản `b7ead65c-bccc-4e5e-ab1d-a500358c82ff`.
- Frontend/static assets production đã deploy bản `3c3b8947-48a1-4215-a7d6-ad13d7a1fdad`.
- Chrome profile `ProductionAdminTest` đã mở Dashboard production thật, phiên đăng nhập còn sống; Dashboard tải dữ liệu ngày hiện tại thành công.
- Chrome profile `ProductionAdminTest` đã mở `index.html` production thật; trang import hiển thị tiếng Việt có dấu, `js/orders/import-orders.js` và `css/orders/import-orders.css` đã load.
- In-app browser đã mở `index.html` production và kiểm viewport mobile 390x844, các nhãn chính không bị tràn ngang trong DOM.
- Đã tải file report đơn `shopee_phambich2312_donhang_202604.xlsx` từ R2 và kiểm tra file local cùng tên; cả hai hiện chỉ còn 1 ô header `Mã đơn hàng`, không đủ dòng để khôi phục chính xác từng mã đơn Hủy/Hoàn của tháng 04.
- Dữ liệu production hiện tại của `phambich2312` tháng 04 đang là `Tổng 271 / bán 169 / hủy 24 / hoàn 78`; ảnh ShipXanh người dùng cung cấp là `Tổng 271 / bán 232 / hủy 38 / trả 1`. Chưa chạy sửa tay từng mã đơn vì thiếu file gốc đầy đủ để đối chiếu chính xác.

### 2026-05-12 - Sửa Dashboard phí đóng gói và parser báo cáo sàn

#### Việc đã làm

- Tách core Dashboard: `dashboard-summary-core` chuẩn hóa tổng đơn/hủy/hoàn, `operation-cost-core` tính cost setting dùng chung, route phụ Dashboard chuyển sang `dashboard-aux`.
- Frontend Profit Dashboard tách KPI thành `kpi-cost-core`, `kpi-card-render`, `kpi-daily-render`; các file đã đụng đều dưới 20KB.
- KPI chính đổi về `Đơn bán hợp lệ`: tổng đơn bán hợp lệ = tổng đơn - hủy - hoàn, không lấy riêng `completed_orders`.
- Phí đóng gói trong cost setting được chuyển sang `Tổng Phí Sàn`, còn `Chi Phí Vận Hành` chỉ dùng phần vận hành còn lại khi tính lãi để tránh trừ hai lần.
- Parser báo cáo PDF chuyển về server parse theo `pdf_text`, không dùng parser PDF client cũ; sửa Shopee phí sàn/ADS, Shopee phí rút tiền VAT nhỏ, TikTok phí sàn và TikTok phí vận chuyển.
- Làm sạch production bằng cách re-upload lại 8 file báo cáo 2026-04 bị sai hoặc trống số liệu.

#### Trạng thái vận hành

- Shop có API: Dashboard vẫn ưu tiên dữ liệu đơn/phí thật đã lưu từ API/Payment/Finance/ADS snapshot; cost setting chỉ bổ sung phí đóng gói và vận hành nội bộ.
- Shop không API: Dashboard dùng dữ liệu import/file đã lưu; cost setting là fallback vận hành, UI đã hiển thị rõ phần đóng gói từ cost setting.
- Shopee: phí sàn không còn bị gán bằng thuế; ADS đọc đúng fee_ads/tax riêng.
- TikTok: hai hóa đơn chi phí/vận chuyển PDF đã có số liệu thay vì raw_data trống.
- Lazada: không đổi endpoint trong phase này; parser Lazada hiện tại không bị ảnh hưởng bởi lỗi đã khoanh.

#### Kiểm tra

- `node --check` pass cho Dashboard route/core, report parser, report upload JS và các module KPI mới.
- Parser local pass với 8 file lỗi: Shopee phí sàn/phí rút tiền/ADS và TikTok phí sàn/vận chuyển.
- Worker production đã deploy bản `57ac9df6-0b20-4fa0-b8f6-e7a55ae45e24`.
- Frontend production đã deploy bản `49e1d120-ec24-4a57-9f38-a768c8c3324f`.
- Production API 2026-05-12 trả `success_orders=64`, `total_all_orders=71`, `cancel_orders=6`, `return_orders=1`, cost setting có `Phí Đóng Gói=64.000đ`.
- Chrome profile `ProductionAdminTest` đã mở Dashboard thật: card `Đơn bán hợp lệ` hiển thị `64`, phụ đề `Tổng 71 đơn · Hủy 6 · Hoàn 1`; `Tổng Phí Sàn` có dòng `Đóng gói từ cost setting 64.000đ`; `Chi Phí Vận Hành` ghi đã chuyển đóng gói sang Tổng phí.
- Chrome profile `ProductionAdminTest` đã mở trang báo cáo thật tháng 2026-04: Shopee ADS hiện `8.600.000đ / 2.600.000đ / 1.800.000đ`; TikTok chi phí hiện `6.300.500đ`; TikTok vận chuyển hiện `1.887.773đ`.
- Viewport mobile 390x844 trên Dashboard production: `scrollWidth=390`, không tràn ngang, card đầu hiển thị đúng `Đơn bán hợp lệ 64`.


### 2026-05-11 - Shopee tự tải lại tem khi đơn đã xử lý thiếu PDF

#### Việc đã làm

- Tối ưu bot Shopee `refresh_label`: khi đơn ở Seller Center vẫn hiện `Chuẩn bị hàng` thay vì `In phiếu giao`, bot bấm tạo lại tem trước rồi mới bắt PDF, upload R2; chế độ `download_only=true` không tự đổi trạng thái OMS sang `Đã đóng gói`.
- Thêm cơ chế phát hiện giao diện sàn đổi: nếu selector tìm đơn, nút chuẩn bị hàng hoặc nút in tem không còn đúng, bot lưu screenshot, HTML và metadata vào `runtime_jobs/ui-change-alerts`, đồng thời tạo ticket trong inbox Telegram/Codex để báo lỗi có bằng chứng.
- Tách tab theo tác vụ trong cùng một Chrome profile: chat, video, đơn hàng và tải tem có `task_key` riêng để giảm lỗi profile bị khóa hoặc tác vụ cùng shop chen nhau trên một tab.
- OMS khi bấm `Đã đóng gói` cho Shopee/TikTok sẽ kiểm tra tem trước; nếu thiếu tem thì tự tạo job `refresh_label` và dừng chuyển trạng thái để tránh đóng gói khi chưa lưu PDF.
- Radar local tự quét mỗi 60 giây: đơn Shopee đã xử lý quá 1 phút mà chưa có tem sẽ được gom thành job `refresh_label` nguồn `auto_processed_missing_label`.

#### Trạng thái vận hành

- Shop Shopee có API: tiếp tục ưu tiên endpoint/API nếu có quyền tải tem chính thức; luồng này không bị đổi.
- Shop Shopee chưa API: dùng Chrome helper có kiểm soát, tải lại tem qua Seller Center, lưu log/job và không tự đổi trạng thái đơn khi chỉ lấy tem.
- Lazada: không đổi trong phase này, vẫn dùng endpoint Fulfillment `PrintAWB` đã nối trước đó.
- TikTok: giữ luồng `refresh_label` đã vá ngày 2026-05-09; phần OMS chặn đóng gói thiếu tem áp dụng thêm cho TikTok.

#### Kiểm tra

- `python -m py_compile` pass cho các module browser/tab/task và Shopee process đã sửa.
- `node --check apps/fe/js/modules/oms-actions.js` pass.
- Frontend production đã deploy bản `f159beb2-6cb3-48b5-a232-430da33759ee`, fetch live xác nhận `oms-actions.js` có guard Shopee/TikTok kiểm tem trước khi đóng gói.
- Radar local đã restart, health trả `radar_running=true`, PID `21988`.
- Kiểm thật profile Shopee `phambich2312`: ô tìm đơn, nút `Chuẩn bị hàng` và nút `In phiếu giao` đều nhận diện được, không rơi vào trạng thái cần đăng nhập.
- Kiểm thật tải tem an toàn cho đơn `2605114SM3EN9P`: bot tải PDF về `Phieu_In_PDF`, upload R2 thành công, không đổi trạng thái OMS.
- Kiểm thật auto retry: job `463` trước patch lỗi vì Shopee chỉ hiện `Chuẩn bị hàng`; sau patch Radar tự tạo job `464`, hoàn tất cho `2605103NWWV4R4` và `2605103GCHMR0T`. `/api/labels/status` sau đó trả `has_label=true` cho `2605114SM3EN9P`, `2605103NWWV4R4`, `2605103GCHMR0T`.

### 2026-05-10 - Mở bảng tính năng khuyến mãi và kiểm một lượt các module

#### Việc đã làm

- Thêm tab `Tính năng` trong `Khuyến mãi sàn`, hiển thị rõ 9 nhóm: Shopee Discount, Shopee Voucher, Shopee Bundle, Shopee Add-On, Shopee Flash Sale, Lazada Voucher, Lazada Freeship, Lazada Flexicombo, Lazada Early Bird.
- Mỗi thẻ tính năng có trạng thái đọc cache, trạng thái ghi thật và nút thao tác đúng luồng: cập nhật cache, xem danh sách, chọn SKU/preview hoặc mở Discount & đẩy giá.
- Tab `Cập nhật cache` đổi sang dựng nút nhanh từ cùng một catalogue tính năng, hiện 11 thẻ: 9 tính năng + `Toàn bộ read-only` + `Kiểm tra dữ liệu`.
- Sửa hiển thị danh sách chương trình để tách rõ `cache item/SKU` và `sàn báo`, tránh nhầm Flash Sale có item trong list là đã có đủ item chi tiết trong cache.
- Cập nhật `promotion_tool_core`: Shopee Discount ghi thật được đánh dấu `write_live_guarded`; các module còn lại vẫn `write_locked` hoặc `preview_only_locked`.
- Bump cache script ADS sang `ads.js?v=promotion-feature-hub-20260510b`.

#### Trạng thái vận hành

- Shop có API: tất cả module đã nối có nút cập nhật/xem danh sách rõ ràng; Shopee Discount là module duy nhất mở ghi giá thật sau xác nhận OK.
- Shop không API: không đổi, chỉ dùng dữ liệu tham chiếu/import/browser có log; UI không gắn nhãn ghi Open Platform cho shop chưa có API.
- Flash Sale/Bundle/Add-On/Voucher/Freeship/Flexicombo/Early Bird: mở phần nhìn, cập nhật, danh sách, chi tiết và preview/hàng đợi nếu có dữ liệu; chưa mở nút gửi thật lên sàn.

#### Kiểm tra

- `node --check apps/fe/js/dashboard/ads.js` pass.
- `node --check apps/worker-api/src/core/promotion-tool-core.js` pass.
- `git diff --check -- apps/fe/pages/ads.html apps/fe/js/dashboard/ads.js apps/worker-api/src/core/promotion-tool-core.js` pass.
- Worker API production đã deploy bản `43a2ab75-9710-444b-b773-46961ddcfbb9`.
- Frontend production đã deploy bản cuối `8f93a46c-4b89-4903-b5fe-633675714081`.
- Fetch live xác nhận `ads.html` tải `ads.js?v=promotion-feature-hub-20260510b`.
- Mở production bằng Chrome profile kiểm thử: tab `Tính năng` có đủ `9` thẻ, gồm `Shopee Flash Sale`; tab `Cập nhật cache` có `11` thẻ thao tác.
- Bấm chạy `Cập nhật toàn bộ read-only` trên production: `6/6` lượt OK, gồm Shopee Voucher `721`, Shopee Bundle `54/34`, Shopee Add-On `155/237`, Shopee Flash Sale `100/57`, Lazada Voucher `42/5`, Lazada promotion `2/0`.
- Mở nhanh `Shopee Flash Sale`: danh sách tải `80` dòng; dòng đầu hiển thị đúng `cache 0 item/SKU · sàn báo 9`, không còn gây hiểu nhầm là chi tiết đã có đủ item.
- Viewport mobile `390x844`: `featureCards=9`, `scrollWidth=390`, không tràn ngang; thẻ tính năng rộng `356px`.

### 2026-05-10 - Mở đẩy giá Shopee Discount có xác nhận OK

#### Việc đã làm

- Mở nút `Đẩy giá Shopee Discount` trong tab `Cập nhật cache` để đi thẳng tới danh sách Discount & tồn kho.
- Đổi nút thao tác từng dòng Discount thành `Tùy chỉnh / đẩy giá`, trong modal có nút `Đẩy giá lên Shopee`.
- Thêm hộp xác nhận OK/Cancel trước khi gửi giá thật qua Shopee Discount API `update_discount_item`; bấm hủy thì không gọi API.
- Backend mở route `POST /api/discounts/promotions/apply-queue/execute` cho hàng đợi đã duyệt, chỉ hỗ trợ Shopee Discount và vẫn yêu cầu quyền admin + chuỗi xác nhận nội bộ `APPLY_PROMOTION_QUEUE`.
- Backend chặn thao tác `execute=true` ở `/api/discounts/shopee/action` nếu không có quyền admin.
- Bump cache script ADS sang `ads.js?v=promotion-live-price-20260510a`.

#### Trạng thái vận hành

- Shop có API: Shopee Discount có thể đẩy giá thật qua `update_discount_item` sau khi người vận hành bấm OK; dòng đang gộp nhiều phân loại vẫn bị chặn để tránh sai giá.
- Shop không API: không đổi, vẫn chỉ dùng dữ liệu tham chiếu/import/browser có log; không gắn nhãn đẩy giá bằng Open Platform.
- Bundle/Add-On/Flash Sale/Voucher/Freeship/Flexicombo/Early Bird vẫn khóa ghi thật cho tới khi có adapter payload riêng và rule duyệt/rollback đầy đủ.

#### Kiểm tra

- `node --check apps/fe/js/dashboard/ads.js` pass.
- `node --check apps/worker-api/src/routes/discounts.js` pass.
- `git diff --check -- apps/fe/pages/ads.html apps/fe/js/dashboard/ads.js apps/worker-api/src/routes/discounts.js` pass.
- Worker API production đã deploy bản `76b17523-92ec-4360-b9a2-5088fba287b8`.
- Frontend production đã deploy bản `ab2883f7-05da-4d84-94c7-b861b4ce2d9c`.
- Fetch live xác nhận `ads.html` tải `ads.js?v=promotion-live-price-20260510a` và JS live có `executePromotionQueueApply`, `PROMOTION_QUEUE_EXECUTE_CONFIRM`, `openShopeeDiscountApplyPanel`.
- API production không đăng nhập bị chặn an toàn: `/api/discounts/shopee/action` với `execute=true` trả `403`, `/api/discounts/promotions/apply-queue/execute` không có queue hợp lệ không gửi lệnh thật.
- Mở production bằng Chrome profile kiểm thử: danh sách Discount tải `202` dòng, nút `Tùy chỉnh / đẩy giá` hiển thị trên từng dòng.
- Kiểm tra luồng thật trên dòng đủ điều kiện của shop `chihuy2309`: bấm `Đẩy giá lên Shopee` hiện hộp xác nhận; nhánh hủy trả `Đã hủy đẩy giá lên Shopee. Chưa có thay đổi nào được gửi.`
- Viewport mobile `390x844`: tab `Cập nhật cache` có `11` thẻ thao tác, không tràn ngang, thẻ `Đẩy giá Shopee Discount` hiển thị đúng.

### 2026-05-10 - Hiển thị nút cập nhật nhanh cho core khuyến mãi

#### Việc đã làm

- Bổ sung lưới nút nhanh trong tab `Cập nhật cache` của `Khuyến mãi sàn`: Shopee Voucher, Shopee Bundle, Shopee Add-On, Shopee Flash Sale, Lazada Voucher, Lazada Freeship, Lazada Flexicombo, Toàn bộ read-only, Kiểm tra dữ liệu và Lazada Early Bird khóa ghi thật.
- Thêm hàm `syncPromotionQuickFeature` để mỗi nút tự đặt đúng bộ lọc nguồn/sàn/module/trạng thái rồi chạy lại luồng cập nhật cache read-only hiện có.
- Giữ nút `Lazada Early Bird` ở trạng thái disabled vì đây là nhóm endpoint có thể ghi giá thật; UI chỉ hiển thị để người vận hành biết tính năng đang có nhưng chưa mở apply.
- Bump cache script ADS sang `ads.js?v=promotion-core-quick-actions-20260510a`.

#### Trạng thái vận hành

- Shop có API: các nút nhanh chỉ gọi endpoint read-only đã nối, lưu cache D1 và đọc lại qua `promotion_tool_core`; không gửi lệnh tạo/sửa/tắt/kích hoạt khuyến mãi thật lên sàn.
- Shop không API: không đổi, vẫn dùng dữ liệu tham chiếu/import/browser có log; không được gắn nhãn cập nhật Open Platform nếu shop chưa có API.
- Tính năng ghi thật vẫn khóa: hàng đợi duyệt/preview chỉ lưu payload nội bộ, chưa có adapter gửi thật lên từng endpoint promotion.

#### Kiểm tra

- `node --check apps/fe/js/dashboard/ads.js` pass.
- `git diff --check -- apps\fe\pages\ads.html apps\fe\js\dashboard\ads.js` pass.
- Frontend production đã deploy bản `3a0bcd4e-32a1-4989-a302-27ae272bd1dc`.
- Fetch live xác nhận `ads.html` tải `ads.js?v=promotion-core-quick-actions-20260510a` và JS live có `syncPromotionQuickFeature`.
- Mở production bằng Chrome profile kiểm thử, tab `Cập nhật cache` hiển thị `10` thẻ nút nhanh, `12` nút thao tác và `1` nút khóa `Lazada Early Bird`.
- Bấm thật nút nhanh `Shopee Bundle` trên production: bộ lọc tự chuyển sang `Chương trình / Shopee / Shopee Bundle / Tất cả`, kết quả `Shopee Shopee Bundle: OK · chương trình/voucher 54 · item/detail 65`.
- Viewport mobile `390x844`: `bodyWidth=390`, `viewportWidth=390`, không tràn ngang; các thẻ nút nhanh vẫn hiển thị đủ.

### 2026-05-10 - Sắp xếp lại UI core khuyến mãi và thêm cập nhật theo bộ lọc

#### Việc đã làm

- Tách panel `Khuyến mãi sàn` trong ADS thành các tab con: `Tổng quan core`, `Cập nhật cache`, `Danh sách`, `Chi tiết / giá`, `Hàng đợi duyệt`.
- Chuyển các nút cập nhật ra tab riêng để không dồn chung với danh sách/chi tiết SKU.
- Thêm nút `Cập nhật theo bộ lọc`: dùng chung bộ lọc nguồn/sàn/module/trạng thái để chạy đúng endpoint read-only cần cập nhật, thay vì luôn chạy toàn bộ module.
- Bump cache script ADS sang `ads.js?v=promotion-core-tabs-20260510a`.

#### Trạng thái vận hành

- Shop có API: cập nhật cache vẫn chỉ gọi endpoint read-only cho Shopee Discount/Voucher/Bundle/Add-On/Flash Sale và Lazada Voucher/Free Shipping/Flexicombo, lưu về D1 rồi đọc lại qua `promotion_tool_core`.
- Shop không API: không đổi, chỉ dùng dữ liệu tham chiếu/import/browser có log; không gắn nhãn tạo/sửa promotion bằng Open Platform.
- Thao tác ghi thật tạo/sửa/tắt/kích hoạt khuyến mãi vẫn khóa ở tầng gửi sàn; UI mới chỉ giúp cập nhật cache, xem danh sách, xem chi tiết SKU, dựng preview giá theo tồn và đưa vào hàng đợi duyệt.

#### Kiểm tra

- `node --check apps/fe/js/dashboard/ads.js` pass.
- `git diff --check -- apps\fe\js\dashboard\ads.js apps\fe\pages\ads.html` pass.
- API production `/api/discounts/promotion-tool-core?limit=3` trả `mode=promotion_tool_core`, `done=8/9`, `locked=8`, có `3` dòng ADS overlap.
- Frontend production đã deploy bản `b1cdde0b-c0e5-4559-9501-1d366183fe5e`.
- Fetch live xác nhận `ads.html` tải `ads.js?v=promotion-core-tabs-20260510a`.
- Mở production `ads.html#promotionCorePanel`: tab `Tổng quan core` hiện `8/9 module đã nối · 8 module khóa ghi thật`; tab con hiển thị đúng `Tổng quan core | Cập nhật cache | Danh sách | Chi tiết / giá | Hàng đợi duyệt`.
- Trên production, chạy `Cập nhật theo bộ lọc` với `Chương trình / Shopee / Shopee Bundle / Tất cả`: kết quả `Shopee Shopee Bundle: OK · chương trình/voucher 54 · item/detail 65`.
- Tab `Danh sách` lọc Shopee Bundle tải được `54` dòng chương trình; viewport mobile `390x844` không tràn ngang.

### 2026-05-10 - Làm rõ UI gửi ảnh/video API trong Chat sàn

#### Việc đã làm

- Sửa giao diện khung soạn chat để người vận hành nhìn thấy ngay trạng thái `Ảnh/video API`, thay vì chỉ hiện thông báo sau khi chọn file.
- Desktop đổi nút `Ảnh/video` thành `Ảnh/video API` và thêm dòng trạng thái ngắn: hệ thống sẽ thử gửi qua API, nếu sàn từ chối vẫn lưu OMS để đối chiếu.
- Mobile đổi nút thao tác nhanh thành `Ảnh/video API`, đổi menu đính kèm thành `Album API`/`Chụp API`, và giữ dòng trạng thái media hiển thị trong thread mobile.
- Bump cache asset sang `chat-media-ui-status-20260510a` cho cả CSS và JS.

#### Trạng thái vận hành

- Shop API: UI cho thấy rõ media sẽ đi luồng API nếu shop hỗ trợ; phần gửi thật vẫn dùng backend guard đã mở ở mục trước.
- Shop không API: không đổi luồng, vẫn fallback helper/local theo trạng thái shop; UI chỉ báo thử API khi hội thoại/shop hỗ trợ ở backend.

#### Kiểm tra

- `node --check apps/fe/js/dashboard/chat.js` pass.
- `git diff --check` cho `chat.js`, `dashboard.css`, `chat-marketplace.html`, `profit-dashboard.html` pass.
- Frontend production đã deploy bản `a444965f-e38f-4a2c-be68-dbdf0233525f`.
- Fetch live xác nhận `chat-marketplace.html` tải `chat.js?v=chat-media-ui-status-20260510a`, `dashboard.css?v=chat-media-ui-status-20260510a`, và JS live có `updateChatMediaApiStatus`.
- Mở production bằng Chrome profile kiểm thử: desktop hiện `Ảnh/video API: thử gửi qua API, lỗi vẫn lưu OMS.`, nút `Ảnh/video API` không bị disabled khi đã chọn hội thoại.
- Viewport mobile `390x844`: bấm hội thoại mở thread full màn hình, dòng `Ảnh/video API` hiện trong khung soạn; chọn file test đổi sang `Đã chọn 1 file, bấm Gửi để thử đưa lên sàn.`, preview hiện và `overflowX=false`.

### 2026-05-10 - Mở gửi ảnh/video Shopee Chat qua API có fallback URL OMS

#### Việc đã làm

- Mở luồng gửi media trong `/api/chat/send` cho Shopee API shop: ảnh/video không còn bị khóa ở mức chỉ lưu OMS.
- Backend vẫn ưu tiên đúng flow Shopee trước: `v2.sellerchat.upload_image` cho ảnh, `v2.sellerchat.upload_video` -> `v2.sellerchat.get_video_upload_result` cho video, sau đó mới gọi `v2.sellerchat.send_message`.
- Nếu endpoint upload chính thức còn trả `param_error` do thiếu schema chi tiết, backend thử nhánh fallback có kiểm soát: gửi `message_type=image` bằng URL media OMS hoặc `message_type=video` bằng `video_url`/`thumb_url` media OMS.
- Frontend đổi trạng thái chọn media sang đúng thực tế vận hành: hệ thống sẽ thử gửi ảnh/video lên sàn qua API và vẫn lưu OMS để đối chiếu nếu sàn từ chối.

#### Trạng thái vận hành

- Shop API `chihuy2309`: text từ đơn đã gửi thật; ảnh/video đã mở tới bước sinh payload production có URL tuyệt đối để gửi qua SellerChat API.
- Official Shopee upload media chưa chốt schema: sample probe `upload_image` vẫn gọi tới endpoint được nhưng mọi biến thể `image/file/image_file/images/upload_image/base64/data_url` trả `param_error`; video upload/result cũng chỉ xác nhận endpoint tới được.
- Shop không API: không đổi, vẫn fallback helper local/browser có log; không gắn nhãn đồng bộ API cho shop chưa có API.

#### Kiểm tra

- `node --check apps/worker-api/src/routes/chat.js` pass.
- `git diff --check -- apps\worker-api\src\routes\chat.js` pass.
- Worker API production đã deploy bản `7aad56bd-dcea-43e5-8310-9faf64c4b83b`.
- Frontend production đã deploy bản `c266b67e-a4cb-4b55-91c7-ca126b066b61`.
- Dry-run production ảnh cho hội thoại `automation-shopee-seed-nhe6qz` trả payload `message_type=image` với URL media OMS tuyệt đối.
- Dry-run production video cho hội thoại `automation-shopee-seed-nhe6qz` trả payload `message_type=video` với `video_url` media OMS tuyệt đối.
- Probe production `POST /api/chat/shopee-permission-probe` cho `chihuy2309` xác nhận `sellerchat_upload_image_sample` vẫn là `param_error`, nên chưa báo upload chính thức đã xong.
- Mở production `chat-marketplace.html?verify=chat-media-direct-fallback-20260510a`, asset mới đã load và thao tác chọn file hiển thị guard: `Đã chọn 1 ảnh/video, hệ thống sẽ thử gửi lên sàn qua API.`

### 2026-05-10 - Gửi tin nhắn Shopee từ đơn hàng có ngữ cảnh order

#### Việc đã làm

- Sửa Worker chat Shopee để khi `/api/v2/sellerchat/send_message` trả `first_chat_without_order_info`, hệ thống tự lấy đơn liên kết từ hội thoại seed OMS và gửi lại text kèm `source_type=order` + `source_content.order_sn`.
- Giữ luồng chuẩn cho shop Shopee có API: dùng `buyer_user_id` từ Order API làm `to_id`, không ép sang helper Chrome nếu API có đủ dữ liệu.
- Nếu Shopee vẫn yêu cầu thẻ đơn trước tin text, backend có nhánh bootstrap thẻ đơn với `message_type=order`, rồi mới gửi lại nội dung text; nhánh này chỉ chạy sau lỗi order context, không gửi đại trà.

#### Trạng thái vận hành

- Shop API `chihuy2309`: nút `Nhắn khách` từ đơn OMS hiện gửi được text thật qua Shopee SellerChat API cho hội thoại seed từ đơn.
- Shop không API: không đổi, vẫn fallback helper local/browser có kiểm soát và log riêng.
- Shopee vẫn chưa có endpoint public riêng để mở thread từ `order_sn`, nhưng lỗi text đầu tiên từ đơn đã xử lý bằng `send_message` kèm order context.

#### Kiểm tra

- `node --check apps/worker-api/src/routes/chat.js` pass.
- Worker API production đã deploy bản `34bb0212-e7e5-4682-98d9-8a9294b4bb78`.
- Gửi thật production nội dung `ok` cho shop `chihuy2309`, đơn `260508T7H2B2A8`, hội thoại `automation-shopee-seed-nhe6qz`: Shopee trả HTTP 200, `message_id=2412547899391328626`, `request_id=e3e3e7f351723c62239d455a48341400`.
- D1 remote đã lưu message `ok` với `delivery_status=sent_to_platform`, payload có `to_id=243511413`, `source_type=order`, `source_content.order_sn=260508T7H2B2A8`.
- Mở production OMS bằng Chrome CDP, bấm luồng `Nhắn khách` cho đơn `260508T7H2B2A8`: vào đúng hội thoại `phuongto.rt`, ô trả lời không khóa và vùng tin nhắn hiển thị `ok sent_to_platform`.

### 2026-05-10 - Sửa responsive giao diện Chat sàn trên mobile, tablet và desktop

#### Việc đã làm

- Trang riêng `chat-marketplace.html` chuyển sang app shell cao đúng `100dvh`, khóa cuộn ngoài trang và để từng vùng chat tự cuộn trong panel.
- Mobile/tablet ẩn quick nav, danh sách hội thoại chiếm đúng phần còn lại của màn hình, mở hội thoại thành thread full màn hình, header gọn còn 55px và không còn đẩy ô gửi xuống dưới viewport.
- Desktop giữ bố cục 3 cột nhưng nén cụm soạn trả lời, bỏ `min-height` cứng của vùng tin nhắn để khung gửi luôn nằm trong panel.
- Bump cache asset sang `chat-responsive-shell-20260510c` để trình duyệt vận hành lấy CSS/JS mới ngay.

#### Trạng thái vận hành

- Không thay đổi endpoint chat, quyền API, canary AI auto-reply hoặc logic gửi tin.
- Shop có API và shop không API giữ nguyên luồng hiện tại; thay đổi này chỉ sửa giao diện đọc/soạn chat trên web.

#### Kiểm tra

- `node --check apps/fe/js/dashboard/chat.js` pass.
- Frontend production đã deploy bản `e5e2ecdb-293a-4fb0-936b-36774970d436`.
- Production profile `ProductionAdminTest` đã mở `chat-marketplace.html?verify=chat-responsive-shell-20260510c`, đợi danh sách 60 hội thoại tải xong và bấm hội thoại `phamvanthao010`.
- Viewport `390x844`, `430x932`, `768x1024`, `1366x768` đều không tràn ngang/dọc (`overflowX=false`, `overflowY=false`).
- Mobile/tablet thread full màn hình: header `55px`, ô gửi nằm đúng đáy viewport; desktop `1366x768` panel thread cao `493px`, ô gửi cao `167px`, đáy ô gửi `747/768`, không bị cắt.

### 2026-05-09 - OMS popup phí hiển thị giảm giá, TTLK và ADS từ API

#### Việc đã làm

- OMS `/api/orders` bóc thêm dữ liệu giảm giá từ raw Shopee escrow trong `order_fee_details.raw_data`: `voucher_from_seller`, `seller_discount`, `voucher_from_shopee`, `shopee_discount`, `coins`.
- Core `order-fee-phase1-core` thêm nhóm đối soát riêng `Giảm giá / TTLK / ADS`, không cộng trùng vào tổng phí đã chốt.
- Popup phí trong OMS hiển thị rõ `Voucher/giảm giá shop`, `Sàn hỗ trợ khách`, `Phí TTLK từ API`, `Phí ADS từ API`; nếu API chưa có bucket thì ghi `Chưa có` và nêu phần đang ước tính bằng cost setting.

#### Trạng thái vận hành

- Shopee có Payment API: giảm giá/voucher đọc từ `shopee.payment.get_escrow_detail` đã lưu ở `order_fee_details.raw_data`; TTLK/ADS đọc từ cột `fee_affiliate`/`fee_ads` khi API có trả.
- Lazada có Finance API: TTLK/ADS vẫn đọc từ `order_fee_details` nếu transaction finance đã phân bucket; giảm giá chi tiết chỉ hiện khi đơn/import hoặc finance đã có dữ liệu tương ứng, không tạo số giả.
- Shop không có API: popup chỉ hiện phần đối soát là `Chưa có API` hoặc dữ liệu từ `orders_v2`, cost setting vẫn được ghi rõ là ước tính.

#### Kiểm tra

- `node --check apps/worker-api/src/routes/orders.js` pass.
- `node --check apps/worker-api/src/core/order-fee-phase1-core.js` pass.
- `node --check apps/fe/js/modules/oms-render.js` pass.
- `node --check apps/fe/js/oms-dashboard/oms-main.js` pass.
- Worker API production: `2b929796-caa3-460d-8dd4-335c6abb60e1`.
- Frontend production: `ac0c21c8-16a5-4cf4-bc73-1746dc2e4269`.
- API production `/api/orders?search=2605090WM2FCFB` trả `Voucher/giảm giá shop 10.000đ`, `Sàn hỗ trợ khách 11.250đ`, `Phí TTLK từ API 0đ`, `Phí ADS từ API: Chưa có`.
- Production UI mở `oms-dashboard.html?v=fee-api-compare-20260509`, bấm chip `Phí API + ước tính: 15.600đ` của đơn `2605090WM2FCFB`; tooltip có nhóm `Đối soát giảm giá / TTLK / ADS` và đủ các dòng trên.

### 2026-05-09 - Profit Dashboard đọc bucket phí thật từ order_fee_details

#### Việc đã làm

- Sửa `/api/dashboard` để card `Tổng Phí Sàn` không chỉ đọc các cột bucket đang rỗng trong `orders_v2`.
- Backend ưu tiên gom phí chi tiết từ `order_fee_details`: hoa hồng/cố định, thanh toán, dịch vụ, TTLK, PiShip, xử lý/fulfillment, logistics, VAT/PIT sàn khấu trừ.
- Chi ADS lấy thêm từ `marketplace_ads_campaign_snapshots` theo đúng khoảng ngày/shop/sàn đang lọc; nếu `order_fee_details.fee_ads` rỗng thì vẫn hiện được spend ADS thật đã sync.
- Frontend hiển thị rõ số đơn đã có dòng phí chi tiết, số dòng ADS snapshot và phần `Tổng phí còn thiếu bucket` chỉ còn là phần chưa có Payment/Finance detail.

#### Trạng thái vận hành

- Shop có API/payment/finance: bucket phí thật đọc từ `order_fee_details`, không còn bị 0 giả do `orders_v2` chưa backfill bucket.
- Shop có ADS snapshot: `Phí ADS` hiện theo spend thật trong `marketplace_ads_campaign_snapshots`.
- Shop chưa có Payment/Finance detail: vẫn giữ tổng phí từ `orders_v2.fee` trong phần chưa tách để không làm sai lợi nhuận.

#### Kiểm tra

- `node --check apps/worker-api/src/routes/dashboard.js` pass.
- `node --check apps/fe/js/dashboard/kpi.js` pass.
- Worker API production: `f254df2d-02dd-48bc-8220-19ad8bdbd6c3`.
- Frontend production: `f3d53749-a21c-49de-8db9-665000c65fd6`.
- API production `/api/dashboard?from=2026-05-09&to=2026-05-09` trả bucket chi tiết: hoa hồng `273.783đ`, dịch vụ `99.000đ`, thanh toán `145.162đ`, ADS snapshot `25.303đ`, PiShip `34.020đ`, VAT/PIT sàn `34.619đ`, `33/50` đơn có chi tiết phí.
- Production UI mở thật `profit-dashboard.html?v=fee-buckets-20260509`, bung card `Tổng Phí Sàn`: thấy `Đã tách 612k · còn thiếu 740k`, `Phí ADS 25.303đ`, `Dòng đã có chi tiết phí 33/50 đơn`, `Dòng ADS snapshot 16 dòng`, không còn các bucket chi tiết bị 0 giả.

### 2026-05-09 - Chat thêm theo dõi vận chuyển và làm mới hội thoại đang mở

#### Việc đã làm

- Tab `Đơn hàng` trong chat thêm nút `Theo dõi vận chuyển` ngay trên từng thẻ đơn để CSKH kiểm tra hành trình trước khi trả lời khách.
- Shopee có API sẽ gọi endpoint đọc logistics `get_tracking_info` qua route vận hành đọc-only; nếu API lỗi hoặc shop không có API thì UI hiển thị hành trình fallback từ dữ liệu OMS đã đồng bộ.
- Có nút `Chèn hành trình` để đưa câu trả lời vận chuyển vào ô chat, kèm mã vận đơn, đơn vị vận chuyển và thời gian cập nhật nếu API trả về.
- Polling chat đổi sang luôn reload lại hội thoại đang mở; không còn phụ thuộc hoàn toàn vào số `pulled_messages/saved_messages` backend trả về.
- Nút `Làm mới tin nhắn` khi gặp hội thoại Shopee/TikTok fallback sẽ gọi helper Chrome có kiểm soát, thay vì chỉ chạy API rồi bỏ qua shop không API.
- Bump cache `chat.js` trên `profit-dashboard.html` và `chat-marketplace.html` sang `chat-logistics-realtime-20260509`.

#### Trạng thái vận hành

- Shop có API: ưu tiên API chat để kéo tin nhắn; riêng nút vận chuyển của Shopee đọc logistics thật từ endpoint sàn nếu token còn sống.
- Shop không có API: tin nhắn đi qua helper Chrome theo `chat_transport_core`; hành trình đơn hàng chỉ hiện từ OMS/manual reference, không gắn nhãn realtime API.
- Lazada/TikTok logistics trong chat hiện đọc dữ liệu OMS đã đồng bộ trước; chưa tự gọi live logistics nếu chưa có endpoint route đọc riêng đã kiểm.

#### Kiểm tra

- `node --check apps/fe/js/dashboard/chat.js` pass.
- `node --check apps/worker-api/src/routes/chat.js` pass.
- Quét mojibake trong `chat.js` và `dashboard.css` không thấy mẫu lỗi tiếng Việt bị mã hóa sai.
- Frontend Pages đã deploy bản `ade7404b-6b97-4b54-b26e-28f5e30823f4`; Worker API đã deploy bản `ab4da959-9d18-4408-8686-ea5b9923d97b`.
- Production `chat-marketplace.html?verify=chat-logistics-realtime-20260509` đã mở hội thoại `vinhto498`, thấy nút `Theo dõi vận chuyển`, gọi được Shopee logistics API và hiển thị timeline `PICKED_UP / ORDER_CREATED`.
- Đã chèn nháp hành trình vào ô trả lời, guard không còn chặn nhầm `SPXVN...` hoặc chữ `vận chuyển`. API `/api/chat/guard` trả `allowed: true` cho nội dung có mã vận đơn.

### 2026-05-09 - Profit Dashboard tách phí sàn, lý do hủy tiếng Việt và doanh thu năm

#### Việc đã làm

- Card `Tổng Phí Sàn` bổ sung bucket `Đóng gói/vận hành/labor` và đổi phần chưa tách được thành nhãn nghiệp vụ rõ hơn, không còn chỉ ghi `orders_v2.fee`.
- API `/api/cancel-stats` chuẩn hóa thêm `cancel_reason_vi` để frontend hiển thị lý do hủy bằng tiếng Việt; đồng thời hỗ trợ lọc nhiều shop trong cùng request.
- Tab `Doanh thu Năm` đổi sang báo cáo năm theo `report_month`, ép range về nguyên năm, thêm KPI doanh thu chốt, tiền sàn trả, phí sàn, ADS, hoàn/refund, vốn, vận hành, thuế và lãi bỏ túi.
- Bảng doanh thu năm bỏ cột ngày, chỉ còn tháng + sàn/shop + các khoản tổng hợp tháng/năm.
- Bộ chọn shop trên dashboard gom nhiều lựa chọn thành nhãn `Đã chọn N shop` để không chiếm giao diện trên mobile.

#### Trạng thái vận hành

- Shop có API/payment/report: đọc dữ liệu thật đã lưu trong `orders_v2`, `order_fee_details`, `platform_reports` và report ADS đã import/sync.
- Shop không có API: phần phí chưa có bucket vẫn giữ nguồn fallback rõ ràng từ `orders_v2.fee` hoặc cost setting, không ghi nhầm là phí API chính thức.
- Shopee/Lazada/TikTok cùng dùng UI lọc nhiều shop; lý do hủy chỉ dịch các mã phổ biến, mã chưa biết vẫn giữ raw để không làm mất dữ liệu gốc.

#### Kiểm tra

- `node --check` pass cho `monthly.js`, `kpi.js`, `cancel.js`, `ShopTreePicker.js`, `dashboard.js`.
- Quét mojibake các file vừa sửa không thấy mẫu lỗi tiếng Việt bị mã hóa sai.
- `git diff --check` cho cụm file vừa sửa không có lỗi whitespace thật.
- Worker API production: `a3be1a48-7616-43da-b52e-01b8e988eff7`.
- Frontend production: `2e716fdc-8317-4658-babe-30a93b762679`.
- Production UI mở thật `profit-dashboard.html#monthly`: thấy `Doanh thu Năm`, KPI `Chi phí ADS`, bảng `Bảng tổng kết doanh thu năm theo tháng`, không còn cột ngày trong bảng năm và số tiền đã làm tròn theo đồng.
- Production UI mở card `Tổng Phí Sàn`: thấy đủ `Phí Tiếp Thị Liên Kết`, `Phí ADS`, `Phí PiShip`, `Đóng gói/vận hành/labor` và nhãn `Chưa tách được từ dữ liệu sàn`.
- Production UI mở tab `Hủy / Hoàn`: lý do hủy hiển thị tiếng Việt như `Khách muốn chỉnh sửa đơn`, `Khác / khách đổi ý`, `Khách tìm được giá rẻ hơn`; không còn các mã tiếng Anh kiểu `Modify existing order`.
- Production UI chọn thử 2 shop trong bộ lọc: ô shop chuyển thành `Đã chọn 2 shop`; đã bấm `Reset` lại sau khi kiểm.

### 2026-05-09 - Trung tâm video hiển thị tiến trình tải thư viện và xác nhận xóa bằng modal

#### Việc đã làm

- UI `Video đã đăng` thêm tiến trình khi bấm `Tải lại toàn bộ Shopee`: hiện trang đang quét, số video đã quét/tổng Shopee trả về, số dòng đã lưu/cập nhật và cảnh báo nếu API trả warning.
- Nút tải thư viện và nút xóa bị khóa trong lúc đang chạy để tránh bấm lặp gây trùng request.
- Xóa video Shopee không còn bắt nhập `XOA VIDEO`; hệ thống mở modal xác nhận có bảng video sẽ xóa, mã video/post, trạng thái và số video tiêu đề cần xử lý.
- Nếu chọn hơn 100 video, frontend tự chia lô tối đa 100 video/lần, mỗi lô backend vẫn xóa theo chuẩn Shopee tối đa 5 id/lệnh. UI hiển thị tiến trình lô đang xóa, số đã xóa và số lỗi.
- Backend `/api/video/delete` vẫn giữ guard xác nhận, nhưng nhận `confirmed=true` từ modal và hỗ trợ `refresh_after_delete=0` để xóa nhiều lô mà chỉ refresh thư viện ở lô cuối.

#### Trạng thái vận hành

- Shop Shopee có Video API: tải thư viện và xóa video vẫn gọi Shopee Video API thật, có log backend.
- Shop Shopee chưa đủ Video API: vẫn bị khóa theo capability, không giả lập xóa hoặc tải.
- Lazada/TikTok không bị ảnh hưởng trong phase này; Lazada video vẫn đi luồng Media Center riêng.

#### Kiểm tra

- `node --check apps/fe/js/video/video-dashboard.js` pass.
- `node --check apps/worker-api/src/routes/video.js` pass.
- `git diff --check` cho `video-dashboard.js`, `video-dashboard.css`, `dashboard_video.html`, `video.js` không có lỗi whitespace thật.
- Worker API production: `c05e0d0c-15ca-497c-b34e-8ede4bdcd93b`.
- Frontend production: `448fe55d-f19e-495c-b0f3-6cb4c70a412b`.
- Production UI mở thật `dashboard_video.html?view=library&shop=chihuy1984`, bấm `Tải lại toàn bộ Shopee`: tiến trình hiển thị từng cụm trang, giữa luồng thấy `Đã quét khoảng 200/308 video đã đăng`, kết thúc báo `Đã quét 308/308 video đã đăng, lưu/cập nhật 315 dòng` và không còn cảnh báo sai.
- Production UI bấm `Xóa` từng dòng và `Xóa đã chọn`: đều mở modal `Xác nhận xóa video`, có nút `Hủy`/`Xác nhận xóa`, không còn yêu cầu nhập `XOA VIDEO`. Chỉ kiểm modal và hủy, không bấm xóa thật.

### 2026-05-09 - Đăng đa sàn lấy đủ media/ngành/thuộc tính từ bài nguồn

#### Việc đã làm

- Backend `publish-draft-preview` và `publish-draft` đã lấy thêm dữ liệu chuẩn từ `marketplace_product_knowledge` thay vì chỉ dùng dòng SKU local.
- Payload bản nháp bài đăng hiện gom đủ: tên, mô tả, ảnh, video, ngành hàng nguồn, thương hiệu, thuộc tính ngành hàng, cân nặng, kích thước nếu sàn có trả, logistics và trạng thái đủ/thiếu dữ liệu.
- UI modal `Đăng sản phẩm đa sàn` thêm ô `Thuộc tính ngành hàng`, tự điền video/ảnh/ngành/thuộc tính/cân nặng từ bài nguồn sau khi chọn shop nguồn và bài đăng nguồn.
- Khung preview bên phải hiển thị trạng thái rõ: dữ liệu API đầy đủ hay chỉ local, số ảnh, video, ngành hàng, số thuộc tính, cân nặng/kích thước và cảnh báo phần còn thiếu trước khi tạo nháp.
- Khi đổi shop nguồn hoặc bài nguồn, form tự xóa dữ liệu cũ rồi nạp lại từ preview mới để tránh đăng nhầm media/thuộc tính của bài trước.

#### Trạng thái vận hành

- Shop có API và đã đồng bộ catalog sâu: lấy dữ liệu từ `marketplace_product_knowledge`, dùng làm nguồn chính cho nháp đăng bài.
- Shop chưa có API hoặc chưa có knowledge snapshot: UI vẫn cho xem dữ liệu local nhưng cảnh báo thiếu media/thuộc tính để người vận hành đồng bộ hoặc nhập bổ sung.
- Shopee/Lazada/TikTok dùng chung core nháp; phần gửi thật lên sàn vẫn giữ ở trạng thái `draft_only`, chưa tự đăng thật nếu chưa qua guard riêng của từng sàn.

#### Kiểm tra

- `node --check apps/worker-api/src/routes/products.js` pass.
- `node --check apps/fe/js/admin/var-actions.js` pass.
- `git diff --check` cho các file `products.js`, `var-actions.js`, `admin-products.html`, `admin.css` không có lỗi whitespace thật.
- Worker API production đang dùng bản đã deploy `9002de81-7c12-46b6-b2a1-d3dc721a3cb6`.
- Frontend production: `d443281a-81a3-4e72-9a8a-31591ec282a7`.
- API production `POST /api/products/publish-draft-preview` với Shopee `chihuy1984` trả `12` ảnh, `has_video=true`, ngành `101154`, `6` thuộc tính, `0.2kg`; chỉ còn cảnh báo thiếu kích thước vì nguồn trả `0x0x0`.
- Production UI mở thật `admin-products.html#variations`, tick SKU, mở `Đăng đa sàn`, chọn nguồn Shopee `chihuy1984`: form tự điền mô tả, ngành `101795`, thương hiệu, thuộc tính, `0.15kg`, URL video và danh sách ảnh; preview hiện `Dữ liệu API đầy đủ`, `Video đã lấy`.
- Đã bấm `Tạo bản nháp` trên production và kiểm D1 remote: bản nháp `#1` lưu `8` ảnh, có video, ngành `101795`, `3` thuộc tính, cân nặng `0.15`.

### 2026-05-09 - Tách lọc phí TTLK và giảm giá Shopee trong Số dư doanh thu

#### Việc đã làm

- Backend thêm endpoint `GET /api/income/shopee/fee-discounts` để đọc dữ liệu thật đã lưu trong `order_fee_details`.
- Phí TTLK lấy trực tiếp từ cột `fee_affiliate`; giảm từ Shopee lấy trong raw escrow các field `voucher_from_shopee`, `shopee_discount`, `coins`.
- UI `Số dư doanh thu Shopee` thêm tab ngang `TTLK / giảm Shopee` với bộ lọc: có TTLK, có voucher Shopee, có Shopee discount, có coins, có giảm từ Shopee, hoặc tất cả escrow đã lưu.
- Bảng theo từng đơn hiển thị mã đơn, shop/khách, ngày đơn, doanh thu, phí TTLK, voucher shop, voucher Shopee, Shopee discount, coins và thực nhận.
- UI ghi rõ nguồn dữ liệu là API escrow thật đã lưu trong D1, không dùng `cost setting`.

#### Trạng thái vận hành

- Shop Shopee có Payment API: lọc trực tiếp từ escrow detail đã đồng bộ bằng `shopee.payment.get_escrow_detail`.
- Shop Shopee chưa có Payment API hoặc chưa từng đồng bộ escrow detail: không tự tạo số fallback; cần đồng bộ Payment API hoặc import dữ liệu chính thức trước khi phân tích.
- Lazada/TikTok: chưa nhập chung vào tab này vì field TTLK/voucher Shopee là dữ liệu đặc thù Shopee Payment; finance của sàn khác vẫn đi theo tab riêng.

#### Kiểm tra

- `node --check apps/worker-api/src/routes/income.js` pass.
- `node --check apps/fe/js/dashboard/income.js` pass.
- Worker API production: `3dfe4df6-20f6-4f35-855d-d1ad1ced79f9`.
- Frontend production: `78dbb67c-3774-4ebc-b57d-97e19a5b826e`.
- API production `filter=has_affiliate` trả `11` đơn có `fee_affiliate > 0`, tổng TTLK `41.920đ`.
- API production `filter=has_shopee_support` trả `187` đơn có hỗ trợ/giảm từ Shopee, tổng hỗ trợ Shopee `2.409.433đ`.
- Production UI mở thật `profit-dashboard.html#income`, bấm tab `TTLK / giảm Shopee` thấy bảng hiển thị `195 đơn · TTLK 41.920đ · Giảm Shopee 2.409.433đ · Trang 1/4`, các cột Voucher Shopee/Coins/Thực nhận lên đúng dữ liệu.

### 2026-05-09 - Chặn đơn pending quá cũ khỏi tab Chưa xử lý OMS

#### Việc đã làm

- Thêm cửa sổ vận hành 30 ngày cho nhóm đơn `PENDING`/`LOGISTICS_PENDING_ARRANGE` trong API danh sách OMS để đơn cũ không bị kéo lại vào tab `Chưa xử lý`.
- Badge OMS dùng cùng logic này nên số lượng tab con không còn lệch với danh sách đang hiển thị.
- Không sửa hàng loạt trạng thái đơn cũ thành hoàn thành/hủy; đơn cũ vẫn tìm được bằng mã đơn, tracking hoặc khi lọc khoảng ngày rõ ràng.

#### Trạng thái vận hành

- Shop có API: đơn pending mới vẫn hiện bình thường; dữ liệu cũ do API hoặc cleanup chạm lại sẽ không chiếm tab thao tác hiện tại nếu ngày đơn đã quá 30 ngày.
- Shop không có API/manual_reference: đơn tham chiếu cũ không còn bị tính là việc cần xử lý, nhưng vẫn giữ để đối soát và tìm kiếm.
- Cần tiếp tục kiểm tra riêng endpoint trạng thái Lazada nếu sàn vẫn trả trạng thái pending cho đơn lịch sử quá xa.

#### Kiểm tra

- `node --check apps/worker-api/src/core/order-status-core.js` pass.
- `node --check apps/worker-api/src/routes/orders.js` pass.
- `node --check apps/worker-api/src/index.js` pass.
- Worker API production: `7765b4c1-1763-4481-8ca3-8fc5a6d97684`.
- API production `/api/orders?oms_status=PENDING&shipping_status=LOGISTICS_PENDING_ARRANGE` còn `3` đơn mới, không còn các mã cũ `504485805276701`, `250302J22HEYTE`, `250129RBG9287P`, `476104466469077`.
- API production cùng filter khi thêm `include_stale=1` vẫn trả `9` đơn và thấy đủ các mã cũ để đối soát.
- API production khi tìm `search=504485805276701` vẫn trả đúng đơn cũ.
- Production UI `oms-dashboard.html?v=pending-window-20260509` đã mở thật, bấm `Chờ Xử Lý`: badge con `Chưa Xử Lý` còn `3`, dòng tổng hiển thị `Tổng 3 đơn | Trang này: 3`, không còn các mã cũ trong ảnh.

### 2026-05-09 - Nối Shopee Media và MediaSpace vào Trung tâm video

#### Việc đã làm

- Nối rõ nhóm endpoint Shopee `Media` đang dùng cho Shopee Video: `init_video_upload`, `upload_video_part`, `complete_video_upload`, `get_video_upload_result`, `cancel_video_upload`, `upload_image`.
- Nối thêm nhóm endpoint Shopee `MediaSpace` dùng shop token cho ảnh/video sản phẩm: `upload_image`, `init_video_upload`, `upload_video_part`, `complete_video_upload`, `get_video_upload_result`, `cancel_video_upload`.
- Backend có route kiểm capability `GET /api/video/shopee/media-endpoints` để xem shop nào đủ `Media` và `MediaSpace`.
- Backend có route upload MediaSpace tách riêng:
  - `POST /api/video/shopee/media-space/image-upload`
  - `POST /api/video/shopee/media-space/upload`
- Lệnh upload thật bị khóa bằng `confirm_upload = XAC_NHAN_UPLOAD_MEDIA_SHOPEE`; kiểm thử mặc định dùng `dry_run=1` để không tạo media thật trên Shopee.
- UI tab `Shop / API` trong Trung tâm video hiển thị KPI `Shopee Media`, `Shopee MediaSpace` và trạng thái từng shop `Media video: Đã nối`, `MediaSpace sản phẩm: Đã nối`.
- Trung tâm API nâng cao có module/permission matrix `Shopee Media và MediaSpace` để không bị hiểu nhầm là chỉ mới ghi chú tài liệu.

#### Trạng thái vận hành

- Shop Shopee có API Video: upload/đăng Shopee Video tiếp tục đi qua endpoint `Media` public trước khi gọi `Video API`.
- Shop Shopee có API chính còn token: `MediaSpace` đã sẵn sàng cho module tạo/sửa sản phẩm cần ảnh/video sản phẩm; hiện vẫn phải qua route guard và preview payload riêng trước khi gửi thật.
- Shop Shopee không có API: không gọi `MediaSpace`; vẫn dùng luồng tham chiếu tay hoặc browser helper có log, không gắn nhãn đồng bộ API.
- Lazada/TikTok: không dùng endpoint Shopee, không bị ảnh hưởng bởi thay đổi này.

#### Kiểm tra

- `node --check apps/worker-api/src/routes/video.js` pass.
- `node --check apps/fe/js/video/video-dashboard.js` pass.
- `node --check apps/worker-api/src/routes/api-features.js` pass.
- `node --check apps/worker-api/src/routes/api-modules.js` pass.
- Kiểm tra whitespace bằng `git diff --check` không báo lỗi trong workspace hiện tại.
- Quét mojibake cho cụm file vừa sửa không thấy mẫu lỗi tiếng Việt bị mã hóa sai.
- Worker API production: `a9a3a38a-7528-4f94-87f6-1fd520a4ea3d`.
- Frontend production: `ba77cb00-a577-4e64-8f37-3bba55f8760f`.
- API production `GET /api/video/shopee/media-endpoints?shop=chihuy1984` trả `status=ok`, `media_video_ready=1`, `media_space_ready=1`, `media=connected`, `media_space=connected_with_guard`.
- API production `POST /api/video/shopee/media-space/upload` với `dry_run=1` trả đúng flow MediaSpace và không gửi file lên Shopee.
- API production `POST /api/video/shopee/media-space/image-upload` với `dry_run=1` trả đúng endpoint `/api/v2/media_space/upload_image` và không gửi file lên Shopee.
- API production `/api/advanced/features` và `/api/advanced/modules` đều có mục `shopee_media_endpoints`, trạng thái `module_ready_write_guard`.
- Production UI `dashboard_video.html?view=shop&v=shopee-media-20260509` đã mở bằng browser thật: tab `Shop / API` hiển thị `Shopee Media`, `Shopee MediaSpace`, `Media video: Đã nối`, `MediaSpace sản phẩm: Đã nối`; không bị chuyển về login.

### 2026-05-09 - TikTok tải lại tem sau khi nút In đổi hành vi

#### Việc đã làm

- Sửa luồng TikTok tải lại tem để bấm nút `In giấy tờ` bằng click chuột thật thay vì chỉ dispatch event trong DOM; TikTok đổi component nên một số đơn có nút nhưng popup không mở ổn định.
- Chọn `Nhãn vận chuyển (A6)` chắc hơn bằng cả input thật, custom checkbox và bước chọn lại nếu nút `In` vẫn bị khóa.
- Khi một đơn bị lỗi popup, helper tự đóng popup trước khi xử lý đơn tiếp theo để không đọc nhầm các nút `Hủy`/`In` của modal cũ.
- Thêm fallback cho TikTok khi nút in không nằm trong dòng đơn: chọn dòng, mở trang `Nhãn vận chuyển`, tìm tem đã tạo và bấm `In` trong kho nhãn.
- Thêm lớp bắt PDF từ popup, iframe, response network hoặc download trực tiếp, vì TikTok có đơn mở popup chọn chứng từ nhưng có đơn lại chạy kiểu in trực tiếp.
- Restart Radar local sau khi sửa để process nền dùng module TikTok mới, tránh giữ cache Python cũ.

#### Kiểm tra thực tế

- `python -m py_compile auto OMS Python/oms_python/platforms/tiktok/orders/tiktok_process.py` pass.
- Chạy Chrome thật bằng profile TikTok `0909128999`:
  - Đơn `583926465542653699`: đã chọn `Nhãn vận chuyển (A6)`, bấm `Tiếp tục in`, bắt PDF gốc `68.613` bytes, upload R2 thành `labels/583926465542653699.pdf`.
  - Đơn `583927560935409144`: đã chọn `Nhãn vận chuyển (A6)`, bấm `Tiếp tục in`, bắt PDF gốc `68.926` bytes, upload R2 thành `labels/583927560935409144.pdf`.
  - Đơn `583925370138231954`: hiện đã ở trạng thái TikTok `Đang trung chuyển`, không còn nút in trong dòng và không có trong trang `Nhãn vận chuyển` sau khi xóa filter; `/api/labels/status` vẫn `not_found`. Đây là trường hợp tem chưa được lưu trước khi bàn giao vận chuyển nên TikTok không trả lại file qua UI hiện tại.
- API production `/api/labels/status` đã xác nhận:
  - `583926465542653699`: `has_label=true`.
  - `583927560935409144`: `has_label=true`.
  - `583925370138231954`: `has_label=false`, `error=not_found`.

### 2026-05-09 - Nối rõ kho video Lazada vào Trung tâm video

#### Việc đã làm

- Mở rộng tab `Lazada video` trong `dashboard_video.html`: ngoài quota/detail/upload đã có, UI nay có thêm `Kho video Lazada đã lưu`, tìm theo `video_id`/tiêu đề/trạng thái, chọn video, tra lại video đang chọn và xóa video có xác nhận.
- Backend `POST /api/video/lazada/remove` thêm `dry_run` để kiểm tra endpoint/xác thực shop trước khi gửi lệnh thật, đồng thời khi xóa thật sẽ đánh dấu cache D1 bằng `markMarketplaceVideosDeleted` để không làm mất caption cũ nếu video đã có trong kho.
- Ẩn khối điều khiển Shopee khi đang ở tab `Lazada video` hoặc `Shop / API`, tránh hiện trạng thái cache Shopee trên màn Lazada.
- Giữ đúng giới hạn vận hành: Lazada hiện chưa có endpoint list toàn bộ video đồng cấp Shopee trong bộ tài liệu đã rà, nên nút `Tải lại toàn bộ Lazada` chưa mở; kho Lazada đọc từ D1/R2 sau khi OMS upload hoặc tra theo `video_id` thật.

#### Kiểm tra

- `node --check apps/fe/js/video/video-dashboard.js` pass.
- `node --check apps/worker-api/src/routes/video.js` pass.
- Quét nhanh mojibake cho các file vừa sửa không thấy mẫu lỗi tiếng Việt bị mã hóa sai.
- Worker API production: `19099274-e37e-4d58-9ec2-0b6f0747d325`.
- Frontend production cuối: `7a569fed-a750-417e-95a9-7a2a5e5603a5`.
- API production:
  - `/api/video/capabilities` thấy shop Lazada `kinhdoanhonlinegiasoc@gmail.com` ở mode `lazada_media_api`, `video_ready=1`.
  - `/api/video/lazada/quota?shop=kinhdoanhonlinegiasoc%40gmail.com` trả `status=ok`, còn `39.374.989.335` bytes.
  - `/api/video/library?platform=lazada&shop=kinhdoanhonlinegiasoc%40gmail.com&list_type=all&limit=20` trả `0` dòng vì kho Lazada chưa có video được upload/tra bằng `video_id`.
  - `POST /api/video/lazada/remove` với `dry_run=1` trả `target.endpoint=/media/video/remove`; không xóa video thật.
- Production UI `dashboard_video.html?view=lazada&lazadaShop=kinhdoanhonlinegiasoc%40gmail.com&v=video-lazada-library-20260509b`:
  - Tab `Lazada video` hiện đúng shop `kinhdoanhonlinegiasoc@gmail.com - Lazada Media API sẵn sàng`.
  - Bấm `Đọc quota` hiển thị còn `37550.9 MB`, đã dùng `3409.1 MB`, tổng `40960.0 MB`.
  - Bấm `Đọc kho Lazada đã lưu` hiển thị `Đã đọc 0 video Lazada trong kho đã lưu` và thông báo chưa có video trong D1.
  - Không còn hiện khối `Bộ lọc và đồng bộ`/status cache Shopee trong tab Lazada.

### 2026-05-09 - Shopee Video tải lại toàn bộ thư viện và xóa video theo lô

#### Việc đã làm

- Rà lại Shopee Video Open Platform: `/api/v2/video/get_video_list` giới hạn `page_size <= 20`, còn `/api/v2/video/delete_video` giới hạn tối đa `5` video/lần và chỉ được gửi một trong hai nhóm `post_id_list` hoặc `video_upload_id_list`.
- Sửa backend đồng bộ thư viện Shopee Video để có thể kéo theo từng cụm trang, không xóa cache D1 khi request mới chỉ quét được một phần danh sách.
- Thêm chế độ `library_only`, `start_page`, `list_scope` cho `/api/video/sync` để UI tải lại toàn bộ video theo nhiều request nhỏ, tránh lỗi Worker/Fetch khi shop có nhiều video.
- Mở rộng `/api/video/delete` để nhận nhiều video, chia lô đúng chuẩn 5 video/lần, bắt buộc xác nhận `XOA VIDEO`, có `dry_run`, ghi log và chỉ đánh dấu video đã xóa trong D1 khi Shopee trả thành công.
- Giao diện `dashboard_video.html` thêm bộ lọc tiêu đề lỗi “Bấm vào giỏ hàng để mua”, tìm kiếm, chọn danh sách đang lọc, bỏ chọn, xóa đã chọn và nút `Tải lại toàn bộ Shopee`.
- Sửa normalize tiếng Việt trong video dashboard để chữ `đ/Đ` được quy về `d`, nhờ đó bộ lọc tiêu đề có dấu nhận đúng dữ liệu thật.

#### Trạng thái vận hành

- Shop Shopee có API Video: đọc thư viện bằng `/api/v2/video/get_video_list`, xóa thật bằng `/api/v2/video/delete_video` sau khi người vận hành chọn video và nhập xác nhận.
- Shop Shopee không có API Video: không chạy xóa/đồng bộ API, vẫn dùng luồng đăng tay hoặc browser helper có log.
- Lazada/TikTok: chưa có thay đổi trong phase này; không dùng endpoint Shopee cho các sàn khác.

#### Kiểm tra

- Đã chạy `node --check` cho `apps/worker-api/src/routes/video.js`, `apps/worker-api/src/core/video-analytics-core.js`, `apps/fe/js/video/video-dashboard.js`.
- Đã deploy Worker API `8ce63495-be3d-45eb-8db6-af83b4d04fc2` và frontend `d3466b63-6066-4ad0-970e-8f2d83fca27e`.
- Đã mở production `dashboard_video.html?shop=chihuy1984&view=library`, bấm `Tải lại toàn bộ Shopee`: UI chạy theo cụm trang và báo `Đã lưu/cập nhật 315 dòng trên khoảng 308 video đã đăng`.
- Sau đồng bộ, production hiển thị `Video đã đăng (308/315)` và bộ lọc `Tiêu đề cần xóa (203)`; bật bộ lọc còn `203` video, không có lỗi console.
- Đã bấm `Chọn danh sách đang lọc` trước khi sửa tải theo cụm và xác nhận nút `Xóa đã chọn` bật đúng theo số video đã chọn; sau bản cuối đã xác nhận API `dry_run` `/api/video/delete` trả `OMS sẽ xóa 1 video Shopee nếu gửi lệnh thật`, còn request thiếu xác nhận trả HTTP `400` với thông báo cần nhập `XOA VIDEO`, không xóa video thật.

### 2026-05-09 - Lazada sửa endpoint tải tem sang PrintAWB

#### Việc đã làm

- Rà lại luồng tải tem Lazada vì toàn bộ tem Lazada trong kho đang lỗi/not_found hoặc file bị che.
- Xác nhận endpoint cũ `/order/document/get` với `doc_type=shippingLabel` vẫn gọi được nhưng production trả `file` bị che/không hợp lệ, không đủ chuẩn để lưu tem thật.
- Đổi Worker API và helper Lazada local sang ưu tiên Fulfillment API `/order/package/document/get` (`PrintAWB`) với `getDocumentReq.doc_type=PDF` và danh sách `packages.package_id` lấy từ `/order/items/get`.
- Giữ `/order/document/get` làm fallback khi đơn không có `package_id`, đồng thời ghi lỗi rõ cả nhánh `package-document` và `order-document` nếu Lazada vẫn không trả file hợp lệ.
- Sửa kiểm R2 để khi mở/in lại tem không ghi đè `size_bytes=0`; kho tem sẽ giữ đúng dung lượng PDF sau khi check file thật.

#### Kiểm tra

- `POST /api/label/524852422408031/refresh` trên production trước khi sửa trả lỗi `Lazada tra ve file tem dang bi che/khong hop le`.
- Sau deploy Worker `75e41146-48c8-45f0-afb8-dce605ea2a80`, cùng endpoint trả `status=ok`, lưu `labels/524852422408031.pdf`, `content_type=application/pdf`.
- `POST /api/label/524729216304224/refresh` cũng trả `status=ok`, lưu `labels/524729216304224.pdf`.
- `GET /api/label/524852422408031.pdf` trả HTTP 200, `application/pdf`, nội dung bắt đầu bằng `%PDF-`, dung lượng 389.037 bytes.
- `GET /api/labels/status?platform=lazada&status=all` trả Lazada `total=2`, `ok_labels=2`, `error_labels=0`; hai tem Lazada đều là PDF thật trong R2.
- Đã mở OMS production, vào `Kho tem in` -> `TÙY CHỈNH PHIẾU GIAO HÀNG` -> chọn `Lazada`; preview hiển thị iframe tem thật và dòng `Lazada · kinhdoanhonlinegiasoc@gmail.com · 524729216304224`.
- Đã chạy `node --check apps/worker-api/src/routes/labels.js` và `python -m py_compile auto OMS Python/oms_python/platforms/lazada/orders/lazada_process.py`.

### 2026-05-09 - Kho tem in preview bằng tem thật từ R2/D1

#### Việc đã làm

- Đổi preview trong tab `TÙY CHỈNH PHIẾU GIAO HÀNG` từ mẫu vẽ mô phỏng sang dùng tem thật đã lưu trong `order_labels`/R2 theo từng sàn.
- Khi chọn Shopee/Lazada/TikTok, frontend gọi `/api/labels/status?platform=<sàn>&status=ok&limit=1` để lấy một tem hợp lệ gần nhất rồi nhúng trực tiếp `/api/label/{order_id}.pdf` hoặc `.html` vào khung preview.
- Sau khi kiểm thực tế phát hiện có dòng D1 cũ ghi OK nhưng file R2 mở lỗi, preview đã đổi sang lấy tối đa 12 tem gần nhất và thử mở file thật; chỉ tem trả HTTP 200 mới được dùng làm mẫu.
- Logo shop, REC nhắc quay video và hotline chỉ được chồng lên trên tem thật để người vận hành xem vị trí, không còn vẽ lại bố cục giả của sàn.
- Nếu sàn chưa có tem thật đã lưu, preview hiện thông báo rõ thay vì dựng tem giả.

#### Kiểm tra

- API production ban đầu có record Lazada `524852422408031`, nhưng khi mở file thật thì R2 trả `not_found`; hệ thống đã ghi lại record này thành `Tem lỗi` và preview Lazada không dùng record hỏng làm mẫu nữa.
- Đã chạy `node --check` cho `oms-label-settings.js`, `oms-pdf.js`, `oms-main.js`.
- Đã deploy frontend production `3a8ece70-c70f-4777-a9ba-dc3caef1ec9a`, sau đó deploy bản kiểm file thật và cache-bust cuối `20e34476-45a9-4663-8bab-7aa6f76372d9`; bước mở OMS production kiểm UI thật được ghi trong phần xác nhận của lượt này.

### 2026-05-09 - Kho tem in bỏ badge chữ shop/sàn trên tem

#### Việc đã làm

- Bỏ phần nhập `Tên shop/ký hiệu`, `Vị trí dấu chữ` và dòng cấu hình dấu riêng từng sàn trong tab `TÙY CHỈNH PHIẾU GIAO HÀNG`.
- Tắt hẳn `shopMarkEnabled` trong core cấu hình để dữ liệu cũ trong trình duyệt không tự bật lại badge chữ trên tem.
- Khi gộp/in PDF, hệ thống không còn vẽ badge chữ shop/sàn lên tem; vẫn giữ logo shop, dòng nhắc quay video và hotline vì đây là phần phục vụ khiếu nại.
- Đổi nhãn UI từ hướng `watermark/ký hiệu` sang `nội dung tem` để giao diện đỡ gây hiểu nhầm.

#### Kiểm tra

- Đã chạy `node --check` cho `oms-label-settings.js`, `oms-pdf.js`, `oms-main.js`.
- Đã deploy frontend production `71017a1e-2866-4e25-afce-58b498ba4d1d`, sau đó deploy bản dọn code PDF cuối `f76b7921-2cb4-4513-a326-04a66ff93a96`.
- Đã mở OMS production `oms-dashboard.html?v=label-mark-clean-verify-20260509`, bấm `Kho tem in` -> `TÙY CHỈNH PHIẾU GIAO HÀNG`; UI không còn `Tên shop/ký hiệu`, `Vị trí dấu chữ` và dòng cấu hình dấu riêng từng sàn. Preview vẫn còn logo/REC/hotline, console không có lỗi JavaScript.

### 2026-05-09 - TikTok tải lại tem qua Radar không còn đọc sai job

#### Việc đã làm

- Sửa `TikTokOrderProcessor` để đọc đúng job `refresh_label` dạng `{ order_ids, download_only }` từ Kho tem in/Radar, không còn nhầm các khóa `order_ids`, `download_only`, `source` thành mã đơn TikTok.
- Với lệnh `download_only`, TikTok chỉ tải lại và upload file tem vào R2 `labels/{order_id}.pdf`, không tự chuyển trạng thái OMS sang `Đã đóng gói`.
- Nếu đơn TikTok chưa có nút in trực tiếp, lệnh tải lại tem sẽ dừng và báo rõ không tự sắp xếp vận chuyển, tránh biến thao tác “tải lại tem” thành thao tác xử lý đơn thật.
- OMS chặn chuyển đơn TikTok sang `Đã đóng gói` khi chưa có tem R2; người vận hành phải bấm `Tải lại tem` trước, sau đó mới đánh dấu đóng gói.
- Trạm quay đóng gói cũng dùng cùng guard: đơn TikTok chưa có tem sẽ phát cảnh báo và không cho đi tiếp quy trình đóng gói.

#### Trạng thái vận hành

- Shop TikTok không API: tải lại tem đi qua Chrome helper/Radar, đọc profile shop thật, lưu tem vào R2 nếu Seller Center trả PDF.
- Shop Shopee/Lazada có API: không đổi, vẫn ưu tiên endpoint sàn chính thức.
- Shop chưa API hoặc đơn chưa có tem: UI hiện rõ cần tải lại tem; không tạo tem giả và không tự đổi trạng thái.

#### Kiểm tra

- Đã chạy `python -m py_compile` cho `tiktok_process.py`.
- Đã chạy `node --check` cho `oms-actions.js`, `oms-logistics-watch.js` và `worker-api/src/index.js`.
- Đã chạy trực tiếp Chrome thật với profile TikTok `0909128999`: bot bấm đúng dòng đơn `583937967333738299`, bấm `In giấy tờ`, chọn `Nhãn vận chuyển (A6)`, bấm `In`, bấm tiếp `Tiếp tục in`, bắt được PDF gốc `69072` bytes và upload thành công lên R2.
- Đã chạy lại qua Radar job production `refresh_label` cho đơn `583937967333738299`: job `431` hoàn tất, `/api/labels/status` trả `has_label=true`, `storage_key=labels/583937967333738299.pdf`, `refresh_mode=browser`.
- Đã mở OMS production, lọc đúng đơn `583937967333738299`, bấm `Tem` thấy `Tem hợp lệ` và file `labels/583937967333738299.pdf`; sau đó bấm `Đánh dấu đã đóng gói` thành công, drawer báo `Đã chuyển sang Đã đóng gói`, không còn lỗi thiếu tem.

### 2026-05-09 - Kho tem in tải lại tem theo API/browser và sửa lỗi font

#### Việc đã làm

- Sửa modal `Kho tem in` theo hướng vận hành giống ShipXanh hơn: có `Chọn tất cả trang này`, `Chọn tem lỗi`, `Bỏ chọn`, `In lại tem đã chọn`, `Tải lại từ sàn`, `Tải lại tem lỗi trang này`, lọc theo mã đơn/shop/file và bấm Enter để áp filter.
- `/api/labels/status` trả thêm `platform`, `shop`, `api_connected`, `refresh_mode` để UI tách rõ `Tải bằng API sàn`, `Tải bằng Chrome helper`, `Cần nhập tay`.
- `Tải lại từ sàn` giờ tách luồng theo shop: shop Shopee/Lazada có API gọi `/api/label/{order_id}/refresh`; shop chưa API tạo job `refresh_label` cho Radar/Chrome local, không gắn nhãn đồng bộ API.
- Radar local và tab đồng bộ đơn đã bóc đúng response jobs dạng `value/data`, nhận được `refresh_label`, ghi file `temp_print_jobs_<shop>.json` theo shop và chạy `download_only` để chỉ tải lại tem, không tự chuyển trạng thái đơn sang `Đã đóng gói`.
- Luồng Shopee/Lazada `process` đã đọc payload `download_only`: bỏ qua `ship_order/order/pack`, upload lại PDF nếu tải được, giữ nguyên trạng thái đơn cũ.
- Worker `PATCH /api/jobs/:id` đã lưu được `error/message` vào `log_text` để job lỗi hiển thị lý do thay vì chỉ có trạng thái `failed`.
- Thêm timeout cho luồng Chrome no-API khi tải tem để job không treo vĩnh viễn nếu Seller Center không trả tem hoặc đơn quá cũ.
- Đã sửa lỗi font tiếng Việt bị mojibake do thao tác PowerShell trước đó, bump cache-bust `label-vault-shipxanh6-20260509` và ghi note vận hành: sửa file tiếng Việt bằng `apply_patch` hoặc PowerShell có `-Encoding UTF8`.
- Sửa 3 vùng thao tác trong tab `TÙY CHỈNH PHIẾU GIAO HÀNG`: công tắc `Đã bật/Đang tắt` là button thật, `+ Thêm mẫu` tạo dòng mẫu mới, và cả hàng mẫu có thể bấm để mở đúng phần chỉnh.

#### Trạng thái vận hành

- Shop có API: tải lại tem đi qua endpoint sàn chính thức, file PDF lưu vào R2 `labels/{order_id}.pdf`, UI hiện `Tải bằng API sàn`.
- Shop không API: UI hiện `Tải bằng Chrome helper`, tạo job `refresh_label` để máy local mở Chrome profile shop; nếu sàn không trả PDF thì job fail có lý do, không còn treo `processing`.
- TikTok/chưa rõ endpoint: kho tem chỉ dùng tem đã lưu hoặc luồng helper/import; không tự tạo tem giả.

#### Đã deploy và kiểm production thật

- Frontend production: `831522e1-2bbd-4c56-ad95-7417fd91697c`.
- Frontend production bổ sung thao tác mẫu tem: `8b79a8b5-787a-46c7-b98a-721f1dcaa357`.
- Worker API production: `f77c3efe-eee4-4e2e-8afc-fb3ef2e4080e`.
- Production OMS mở `oms-dashboard.html?v=label-vault-shipxanh6-verify-20260509`: các nhãn tiếng Việt trong main và modal `Kho tem in` hiển thị đúng dấu, không còn kiểu nhãn in phiếu bị mã hóa sai.
- Modal production có đủ nút chọn hàng loạt, tải lại tem, tab `LỊCH SỬ IN`/`TÙY CHỈNH PHIẾU GIAO HÀNG`, và badge nguồn tải `Tải bằng API sàn`/`Tải bằng Chrome helper`.
- Lọc chính xác đơn `260401MH05JSEW` trong modal chỉ còn 1 dòng, hiển thị shop `phambich2312`, `refresh_mode=browser`, trạng thái `Tem lỗi`, đúng luồng shop không API.
- Tạo job kiểm thử no-API `refresh_label` cho `260401MH05JSEW`: Radar nhận job, mở Chrome profile shop, job kết thúc `failed` với lý do `Chưa lấy được tem PDF cho đơn: 260401MH05JSEW`; không còn kẹt `processing`.
- API production `GET /api/labels/status?order_id=260401MH05JSEW` xác nhận đơn chưa có tem R2, `api_connected=false`, `refresh_mode=browser`, lỗi hiện tại `missing_api_token`.
- Kiểm UTF-8 bằng Python `requests` xác nhận `log_text` từ API trả đúng tiếng Việt; PowerShell console có thể tự hiển thị mojibake nếu không ép UTF-8 nên không dùng làm nguồn xác nhận font cuối cùng.
- Production OMS mở `oms-dashboard.html?v=label-vault-template-actions-verify-20260509`: bấm công tắc đổi `Đã bật` sang `Đang tắt` rồi bật lại được; bấm `+ Thêm mẫu(watermark)` tạo thêm dòng `Mẫu watermark 2`; bấm hàng `Mẫu logo shop` mở đúng phần chọn logo; console không có lỗi JavaScript.

### 2026-05-09 - OMS cảnh báo khách hay hoàn/không nhận phase 1

#### Việc đã làm

- Thêm core `customer-risk-core` để dựng hồ sơ khách có rủi ro từ lịch sử D1, dùng chung cho API danh sách đơn, bộ lọc OMS và badge cảnh báo trên từng dòng đơn.
- Thêm bảng `customer_risk_profiles` và `customer_risk_events` trong D1; phase 1 chỉ cảnh báo nội bộ, không tự chặn đơn, không tự hủy đơn và không gửi dữ liệu lên sàn.
- Thêm API:
  - `POST /api/customer-risk/rebuild` để dựng lại hồ sơ cảnh báo từ `orders_v2`.
  - `GET /api/customer-risk/profiles` để xem danh sách khách rủi ro.
  - `GET /api/customer-risk/events` để xem các đơn tạo ra cảnh báo.
- OMS thêm bộ lọc ngang `Khách: tất cả`, `Khách rủi ro`, `Rủi ro cao`, `Hay trả hàng`, `Hay không nhận`.
- Dòng đơn OMS hiển thị badge `Khách hay hoàn/không nhận` hoặc `Khách rủi ro cao` ngay trong cột `Shop / KH`, kèm tooltip tóm tắt tổng đơn, số đơn hoàn/trả, giao lỗi/không nhận và hủy.

#### Phạm vi shop/sàn

- Shopee, Lazada, TikTok dùng chung dữ liệu đã lưu trong `orders_v2`; khách được gom theo `platform + shop + customer_name` trong phase 1 vì D1 hiện chưa có buyer id/phone chuẩn cho mọi sàn.
- Shop có API: sau `Quét trạng thái` hoặc đồng bộ API, OMS gọi thêm rebuild hồ sơ rủi ro để cảnh báo dựa trên dữ liệu mới nhất đã lưu.
- Shop không có API: dùng dữ liệu browser/import/manual đã lưu trong D1; UI chỉ ghi cảnh báo nội bộ, không gắn nhãn đồng bộ API cho shop chưa có token.

#### Đã deploy và kiểm production thật

- Worker API production: `e2cd4b97-dd48-4d19-910f-52b770031cb3`.
- Frontend production sau fix render: `3984c816-73a6-4a74-8936-6b484c861298`.
- API production `POST /api/customer-risk/rebuild` trả `status=ok`, dựng `371` hồ sơ, trong đó `3` rủi ro cao, `7` trung bình, `124` theo dõi và `583` đơn có sự kiện rủi ro.
- API production `/api/orders?customer_risk=warning&page=1&limit=5` trả `25` đơn cảnh báo; `/api/orders?customer_risk=high&page=1&limit=3` trả `11` đơn rủi ro cao.
- Browser production mở `oms-dashboard.html?v=customer-risk-phase1-fix-20260509`: chọn `Khách rủi ro` thấy `Tổng 25 đơn | Trang này: 25`, các dòng có badge `Khách hay hoàn/không nhận`; chọn `Rủi ro cao` thấy `Tổng 11 đơn | Trang này: 11`, có `11` badge `Khách rủi ro cao`; console không có lỗi JavaScript.
- Trong lần kiểm đầu, production báo lỗi `renderCustomerRiskBadge is not defined`; đã sửa scope helper render, tăng cache-bust và deploy lại frontend trước khi xác nhận pass.

### 2026-05-09 - OMS đồng bộ trạng thái hoàn/trả hiện tại từ API sàn vào đơn hàng

#### Việc đã làm

- Nối dữ liệu Shopee Returns và Lazada Reverse/Return sau khi sync về `orders_v2`, nên OMS không chỉ dựa vào snapshot cũ mà cập nhật lại trạng thái hoàn/trả hiện tại từ API sàn.
- Nút `Quét trạng thái` trong OMS sau khi cập nhật đơn thường sẽ gọi thêm luồng hoàn/trả: Shopee `/api/returns/shopee/sync`, Lazada `/api/returns/lazada/sync`.
- Mapping trạng thái hoàn/trả về đúng nhóm vận hành:
  - `RETURN_REFUND`: yêu cầu trả hàng/hoàn tiền đang mở hoặc đã có kết quả hoàn tiền.
  - `LOGISTICS_IN_RETURN`: đơn đang hoàn về shop.
  - `LOGISTICS_RETURNED_BY_SHIPPER`: shipper/sàn đã trả hàng về, chờ kho quét xác nhận.
  - `RETURN_COMPLAINT`: đơn đang tranh chấp/khiếu nại trên sàn.
  - `LOGISTICS_LOST` hoặc `FAILED_DELIVERY`: đơn lỗi/thất lạc/giao không thành công.
- Không tự chuyển sang `LOGISTICS_RETURN_PACKAGE_RECEIVED` từ API sàn; trạng thái `Đã nhận đơn hoàn` vẫn phải do kho quét mã nhận hoàn để tránh báo đã nhận khi hàng chưa vào shop.

#### Phạm vi shop/sàn

- Shop có API Shopee/Lazada: cập nhật trạng thái từ endpoint chính thức của sàn và ghi ngược vào dòng đơn OMS.
- Shop không có API: không thể gọi API sàn, vẫn phải dùng quét trình duyệt/import file/manual scan; UI không gắn nhãn đồng bộ API cho shop chưa có token.

#### Đã deploy và kiểm production thật

- Worker API production: `d7d7c160-f460-4a91-9dda-fce006087586`.
- Frontend production: `efa09cb1-8f7c-4639-b4c8-e4aea2599a00`.
- API production đã chạy thật:
  - `/api/returns/shopee/sync?hours=72&page_size=40&max_pages=2&include_detail=true` trả `status=ok`, `shop_count=2`, `orders_updated=0` vì không có return mới trong 72 giờ.
  - `/api/returns/lazada/sync?days=45&page_size=40&max_pages=1&include_detail=true&include_history=true&history_pages=1` trả `status=ok`, `shop_count=1`, `orders_updated=0` vì không có reverse mới trong 45 ngày.
  - `/api/orders/sync-api-orders` đã kéo lại trạng thái Shopee hiện tại: `READY_TO_SHIP 2`, `PROCESSED 16`, `SHIPPED 60`; `/api/orders/sync-api-status?limit=500` đối soát `50` đơn và cập nhật `20` dòng phí API.
- API production `/api/orders/badges?from=2026-04-10` sau đồng bộ trả `Hoàn Hàng = 46`, `Đang Khiếu Nại = 1`; các nhóm `LOGISTICS_IN_RETURN`, `LOGISTICS_RETURNED_BY_SHIPPER`, `LOGISTICS_RETURN_PACKAGE_RECEIVED` hiện `0` theo dữ liệu sàn trong cửa sổ này.
- Chrome production mở `oms-dashboard.html?v=return-status-sync-20260509`: bấm `Hoàn Hàng` và `Làm mới` thật, thấy bộ lọc `Hoàn: 30 ngày`, summary `Tổng 46 đơn | Trang này: 46`, dòng đơn có nhãn `Đang khiếu nại`, các nút `Quét hoàn`, `Nhận hoàn`, `Khiếu nại`; console không có lỗi JavaScript.

### 2026-05-09 - OMS làm gọn tab Hoàn Hàng theo phạm vi thời gian

#### Việc đã làm

- Đổi tab `Hoàn Hàng` sang mặc định `Hoàn: 30 ngày` để màn hình vận hành chỉ hiện các đơn hoàn/trả còn cần kiểm gần đây, không trộn toàn bộ lịch sử D1.
- Thêm bộ chọn nhanh trong filter bar: `Hoàn: 7 ngày`, `Hoàn: 30 ngày`, `Hoàn: 45 ngày`, `Hoàn: tất cả lịch sử`.
- Danh sách đơn và badge tab con dùng chung tham số thời gian `from`, nên `Tất Cả`, `Yêu Cầu Trả Hàng`, `Đang Hoàn Về Shop`, `Shipper Đã Trả Hàng`, `Đã Nhận Đơn Hoàn`, `Đang Khiếu Nại`, `Thất Lạc` không còn lệch với bảng đang xem.
- Dữ liệu cũ không bị xóa; người vận hành vẫn chọn `Hoàn: tất cả lịch sử` khi cần đối soát lại các đơn hoàn cũ.

#### Phạm vi shop/sàn

- Shop có API: đọc dữ liệu hoàn/trả đã đồng bộ trong `orders_v2`, badge và bảng dùng cùng bộ lọc thời gian.
- Shop không có API: vẫn dùng dữ liệu browser/import đã lưu trong D1; bộ lọc thời gian chỉ làm gọn màn hình, không gắn nhãn đồng bộ API.

#### Đã deploy và kiểm production thật

- Worker API production: `1eef65ba-3e5b-4f37-ac29-dff2d6df4e23`.
- Frontend production: `b6bdda2e-e115-417c-8fe1-04dc9d4ac73e`.
- API production `/api/orders?oms_status=RETURN&from=2026-04-10` trả `47` đơn; không lọc `from` vẫn trả `254` đơn lịch sử.
- API production `/api/orders/badges?from=2026-04-10` trả badge `Hoàn Hàng = 47`.
- Chrome production mở `oms-dashboard.html?v=return-scope-20260509`: bấm `Hoàn Hàng` thấy bộ chọn `Hoàn: 30 ngày`, summary `Tổng 47 đơn | Trang này: 47`, pagination `Trang 1 / 1 — 47 đơn`, badge cha `Hoàn Hàng 47`.
- Tab con production trong phạm vi 30 ngày: `Tất Cả 47`, `Yêu Cầu Trả Hàng 17`, `Đang Hoàn Về Shop 6`, `Shipper Đã Trả Hàng 13`, `Đã Nhận Đơn Hoàn 11`, `Đang Khiếu Nại 1`, `Thất Lạc 0`.
- Đổi thử `Hoàn: tất cả lịch sử` trên production: summary về `Tổng 254 đơn`, pagination `Trang 1 / 2 — 254 đơn`; đổi lại `Hoàn: 30 ngày` trở về `47` đơn.

### 2026-05-09 - OMS gom đúng vòng đời đơn hoàn về shop

#### Việc đã làm

- Sửa `/api/orders` khi lọc `oms_status=RETURN` để gom đúng theo vòng đời hoàn: `order_type=return`, `oms_status=RETURN` và các trạng thái phụ `RETURN_REFUND`, `RETURN`, `FAILED_DELIVERY`, `FAILED_DELIVERY_ATTEMPT`, `COMPLETED`, `LOGISTICS_IN_RETURN`, `LOGISTICS_RETURNED_BY_SHIPPER`, `LOGISTICS_RETURN_PACKAGE_RECEIVED`, `LOGISTICS_LOST`.
- Bổ sung `FAILED_DELIVERY_ATTEMPT` vào core trạng thái chung để đơn giao không thành công cũng được xếp vào nhóm hoàn/trả thay vì rơi khỏi tab.
- Đổi tab con `Hoàn Hàng` theo cách vận hành giống ShipXanh hơn: `Tất Cả`, `Yêu Cầu Trả Hàng`, `Đang Hoàn Về Shop`, `Shipper Đã Trả Hàng`, `Đã Nhận Đơn Hoàn`, `Đang Khiếu Nại`, `Thất Lạc`.
- Badge tab `Tất Cả` trong nhóm hoàn giờ hiện tổng của tab cha, không còn nhìn như `0`.

#### Đã deploy và kiểm production thật

- Worker API production: `54b816a6-ae75-4902-9fcf-041059b05357`.
- Frontend production: `bc105921-5758-4ca5-8f4d-3a19181f2d46`.
- API production `/api/orders?oms_status=RETURN` trả `254` đơn, khớp badge `Hoàn Hàng`.
- API production các nhóm con trả đúng dữ liệu: `Yêu Cầu Trả Hàng 59`, `Đang Hoàn Về Shop 58`, `Shipper Đã Trả Hàng 70`, `Đã Nhận Đơn Hoàn 67`.
- Mở production `oms-dashboard.html?v=return-tabs2-20260509`: sidebar `Hoàn Hàng` hiện `254`; tab con hiển thị `Tất Cả 254`, `Yêu Cầu Trả Hàng 59`, `Đang Hoàn Về Shop 58`, `Shipper Đã Trả Hàng 70`, `Đã Nhận Đơn Hoàn 67`, `Đang Khiếu Nại 1`, `Thất Lạc 0`; console không có lỗi JavaScript.

### 2026-05-09 - OMS nút xử lý yêu cầu hủy ngay trên từng dòng đơn

#### Việc đã làm

- Thêm nút `Đồng ý hủy` và `Từ chối hủy` trực tiếp trong dòng đơn có `shipping_status = IN_CANCEL`, đặt cạnh `Theo dõi`, `Tem`, `Video` để vận hành không phải nhớ tích checkbox rồi nhìn toolbar.
- Hai nút dòng dùng lại guard `/api/orders/buyer-cancellation/decide`: chỉ Shopee/Lazada được gửi lệnh thật, vẫn bắt confirm trước khi gọi API sàn.
- Chặn browser autofill ô tìm kiếm OMS thành tên tài khoản như `shopee_reviewer` sau refresh bằng `autocomplete=off`, tên input riêng, `readonly` đến khi người dùng bấm vào và clear giá trị trước lần tải đầu.

#### Đã deploy và kiểm production thật

- Frontend production: `9d59f1df-2ebd-4c9f-9c08-9a340e2074ea`.
- Trước khi đơn `IN_CANCEL` biến mất do dữ liệu trạng thái mới, production đã mở được tab `Khách Yêu Cầu Hủy`, bảng có `1` dòng và dòng đó có đủ `Đồng ý hủy`, `Từ chối hủy`, `Theo dõi`, `Tem`, `Video`; không bấm gửi lệnh thật lên sàn.
- Sau deploy chặn autofill, refresh production không còn tự điền `shopee_reviewer` vào ô tìm kiếm; DOM chỉ còn placeholder `Tìm mã đơn, tên KH, SKU...` và console không có lỗi JavaScript.
- Tại thời điểm kiểm cuối, API production không còn đơn `IN_CANCEL` đang mở nên tab `Khách Yêu Cầu Hủy` về `0`; không tạo dữ liệu giả trên production.

### 2026-05-09 - OMS sửa lệch số lượng tab con Chờ Xử Lý

#### Việc đã làm

- Sửa `/api/orders/badges` để đếm badge OMS theo cùng logic cha/con với `/api/orders`: một đơn có `shipping_status = LOGISTICS_REQUEST_CREATED` hoặc trạng thái con vẫn được tính đúng vào `PENDING` và tab con `Đã Xử Lý`.
- Frontend OMS đọc bộ đếm chuẩn `oms:<trạng thái>` thay vì tự cộng tay các mã con, tránh lệch giữa badge sidebar và `Tổng đơn` trong bảng.
- Đổi cache-bust module OMS sang `oms-badge-count-20260509` để production không giữ JS cũ.

#### Đã deploy và kiểm production thật

- Worker API production: `6a9846ea-ea74-4ec6-96af-ed7fc6ced18c`.
- Frontend production: `eb7cd990-200e-45b7-8c05-d0eb4ce889ed`.
- Mở production `oms-dashboard.html?v=oms-badge-count-20260509`, reset filter rồi chọn `Chờ Xử Lý`: badge chính hiển thị `34`, các tab con là `Chưa Xử Lý 28`, `Đã Xử Lý 5`, `Đã Đóng Gói 0`, `Khách Yêu Cầu Hủy 1`, `Gói Sẵn Giao Nhanh 0`.
- Bấm tab con `Đã Xử Lý`: summary hiển thị `Tổng 5 đơn | Trang này: 5`, bảng render đủ `5` dòng và console không có lỗi JavaScript.

### 2026-05-09 - OMS đưa hành trình đơn hàng vào từng dòng đơn

#### Việc đã làm

- Bỏ khung lớn `Theo dõi vận chuyển trực tiếp trên đơn hàng` khỏi đầu trang OMS vì hành trình phải nằm đúng ngữ cảnh từng đơn, không chiếm một mảng giao diện riêng.
- Chuyển thao tác logistics vào cột trạng thái của từng dòng: `Theo dõi`, `Tem`, `Video`, `Quét hoàn`, `Nhận hoàn`, `Khiếu nại` theo đúng loại đơn.
- Thêm drawer `Hành trình đơn hàng`: hiển thị sàn/shop, ĐVVC, mã vận đơn, trạng thái, timeline xử lý, nút kiểm tem, tìm video đóng gói và bằng chứng khiếu nại.
- Dọn module frontend `oms-logistics-watch.js`: chỉ còn xử lý drawer từng đơn, overlay quét mã hoàn và các thao tác đọc/ghi an toàn; không còn render bảng logistics tổng ở đầu trang.
- Dọn CSS logistics cũ của panel tổng; giữ lại CSS cần thiết cho badge từng dòng, drawer chi tiết và camera quét hoàn.
- Ghi note memory về quy chuẩn UI mới: chú thích dài ẩn sau biểu tượng, layout mobile-to-PC, nút rõ ngữ cảnh, tham chiếu ShipXanh và đưa phương án cho người dùng duyệt trước khi sửa giao diện lớn.

#### Trạng thái vận hành

- Shop có API: hành trình trong drawer đọc dữ liệu đơn/tracking/status đã đồng bộ từ sàn làm nguồn chuẩn; các nút tem/video/khiếu nại dùng kho tem, kho video và guard returns hiện có.
- Shop không API: drawer chỉ là luồng kiểm tra nội bộ theo dữ liệu browser/import/D1, không gắn nhãn đồng bộ API.
- Quét hoàn: chỉ xác nhận hàng hoàn về shop trong OMS, không gửi thao tác lên sàn.

#### Đã deploy và kiểm production thật

- Frontend production: `74b0e310-7f20-42e3-8dcc-e1e1b2dcdb30`.
- Production `oms-dashboard.html?v=logistics-row-drawer-20260509` đã mở được sau đăng nhập, không còn `#logisticsWatchPanel` và không còn tiêu đề `Theo dõi vận chuyển trực tiếp trên đơn hàng`.
- Bảng đơn production có `200` nút `Theo dõi` trên trang hiện tại; bấm dòng đầu mở drawer `Hành trình đơn hàng` đúng đơn `260509VRCWMQ6Y`, có timeline, ĐVVC, mã vận đơn/tracking và nhóm nút thao tác.
- Bấm `Kiểm tra tem` trong drawer production gọi được API thật và hiển thị kết quả trong drawer: tem chưa hợp lệ, chưa có file tem R2, chưa có video đóng gói, lỗi `not_found`.
- Bấm đóng drawer production xóa được panel khỏi DOM; console browser không có lỗi JavaScript.

### 2026-05-09 - Kho tem in, watermark và preview realtime

#### Điều chỉnh lại giao diện theo tham chiếu ShipXanh

- Tách tab `Mẫu & watermark` thành kiểu `Tùy chỉnh phiếu giao hàng`: danh sách lớp cấu hình bên trái, panel chỉnh lớp đang chọn ở giữa và preview realtime lớn bên phải.
- Thêm các lớp cấu hình rõ ràng: `Khổ in & mã vận đơn`, `Dấu sàn / watermark`, `Logo shop`, `Ký hiệu quay video`.
- Thêm banner nhắc vận hành in qua OMS để lưu tem vào kho, gần giống luồng ShipXanh nhắc lưu/in lại tem theo thời gian.
- Preview tem có mã vận đơn phóng to, logo/dấu shop, watermark theo sàn, ký hiệu `REC`, nội dung nhắc khách quay video khi khui hàng và footer hotline.
- Phần cấu hình chỉ hiện các ô liên quan tới lớp đang chọn để giảm rối, thay vì dàn toàn bộ setting trên một màn hình.
- Cập nhật sau khi thao tác trực tiếp thêm nhiều mẫu ShipXanh: bánh xe là nút mở setting của từng lớp; nút `Lớp` chỉ dùng để nhân bản/làm việc với lớp. OMS đã đổi danh sách mẫu sang bảng giống ShipXanh, có cột bánh xe, tên mẫu, cột loại lớp, nút `Lớp`, sao chép/xóa và thời gian tạo.
- Panel setting lớp watermark đã bổ sung các tuỳ chọn giống mẫu ShipXanh: `Tên mặt hàng`, `Tên sản phẩm`, `SKU`, `Size`, `Hiển thị ghi chú của khách`, `Hiển thị ghi chú của người bán`, `Mã vận đơn`, `ID đơn hàng`. Preview được đổi sang khung phiếu thực tế có logo sàn, barcode, thông tin người gửi/người nhận, mã tuyến, QR, tiền thu hộ, tracking lớn và footer hotline.

#### Đã deploy và kiểm production lại sau chỉnh giao diện ShipXanh

- Frontend production sau khi chỉnh sâu theo bánh xe setting và nhiều mẫu ShipXanh: `2f9ea1e6-35ab-4093-b4d3-77293a1b6f62`.
- Chrome production mở `oms-dashboard.html?v=label-vault-shipxanh3-20260509`: bấm `Kho tem in`, vào tab `TÙY CHỈNH PHIẾU GIAO HÀNG`, thấy modal `In phiếu sàn`, toggle `Đã bật`, nút `＋ Thêm mẫu(watermark)`, bảng mẫu có bánh xe setting và preview phiếu thực tế.
- Đã bấm thử tab Lazada trên production, preview đổi sang `Lazada LEX`, tracking `LMP0353769730VNA`; bấm bánh xe mẫu mở đúng panel chỉnh có các ô `Văn bản 2 / hotline` và không phát sinh lỗi JavaScript trong console.
- Frontend production: `3ebfb23c-f9a8-4eaa-b2bb-933fdc0c8604`.
- Chrome production mở `oms-dashboard.html?v=label-vault-shipxanh-20260509`: thấy nút `Kho tem in`, mở modal được và có banner nhắc in qua OMS để lưu tem.
- Tab `Mẫu & watermark` production có đủ cấu trúc mới: `Tùy chỉnh phiếu giao hàng`, bảng lớp `Khổ in & mã vận đơn`, `Dấu sàn / watermark`, `Logo shop`, `Ký hiệu quay video`.
- Preview realtime production có mã vận đơn lớn `SPXVN058799940701`, ký hiệu `REC`, tab sàn `Shopee/Lazada/TikTok`; chuyển sang Lazada preview hiển thị đúng watermark Lazada.
- Bấm qua lớp `Logo shop` và `Ký hiệu quay video` trên production thấy đúng panel chỉnh tương ứng, có input logo và biến chèn nhanh như `@tracking_number`.

#### Việc đã làm

- Đổi nút `Cấu hình tem A6` trong OMS thành `Kho tem in` để gom phần tem đã lưu, tem lỗi, tải lại tem, in lại tem và mẫu/watermark vào một modal vận hành riêng.
- Thêm tab `Tem đã lưu`, `Tem lỗi`, `Tải lại / In lại`, `Mẫu & watermark`; giao diện dạng bảng gọn, font nhỏ hơn, có lọc theo sàn/shop/mã đơn và có thao tác hàng loạt.
- `/api/labels/status` hỗ trợ trả summary toàn kho, danh sách tem có filter `status`, `platform`, `q`, `limit`, `offset`; dữ liệu lấy từ `order_labels` để tránh đọc R2 hàng loạt.
- Tab mẫu có preview realtime theo từng sàn `Shopee`, `Lazada`, `TikTok`, chỉnh watermark, vị trí dấu, logo shop, kích thước logo, dòng nhắc khách quay video khi khui hàng và footer hotline.
- Luồng in lại trong kho dùng core gộp/in tem để áp lớp phụ: logo shop, watermark theo sàn, ký hiệu `REC` và câu nhắc quay video; mã vạch/QR gốc của sàn vẫn giữ nguyên trên file tem.

#### Trạng thái vận hành

- Shop có API: tem tải từ endpoint sàn vẫn là nguồn gốc, kho tem chỉ lưu bản đã tải và lớp phụ để in lại/khiếu nại nhanh.
- Shop không API: tem chỉ có khi đã được browser/helper tải về hoặc import vào R2, UI hiển thị rõ tem lỗi để tải lại hoặc xử lý tay.
- TikTok hiện vẫn phụ thuộc nguồn tem đã lưu trong `order_labels`; nếu chưa có tem gốc thì kho chỉ báo lỗi/tải lại, không tự giả lập tem sàn.

#### Đã deploy và kiểm production thật

- Worker API production: `7a83a372-27e0-46ad-8cba-95d3acead0b3`.
- Frontend production: `de6196b0-6b96-4f7f-bb65-37696d560e43`.
- Production `GET /api/labels/status?limit=5&status=all` trả summary thật: `141` tem, `86` tem OK, `55` tem lỗi; có đủ Shopee, Lazada, TikTok.
- Production `GET /api/labels/status?status=ok&platform=lazada` lọc được tem Lazada đã lưu dạng HTML: `524852422408031`.
- Chrome production mở `oms-dashboard.html?v=label-vault-20260509`: thấy nút `Kho tem in`, không còn nhãn cũ `Cấu hình tem A6`.
- Bấm `Kho tem in` trên production mở modal có đủ tab `Tem đã lưu`, `Tem lỗi`, `Tải lại / In lại`, `Mẫu & watermark`.
- Tab `Tem lỗi` hiển thị lỗi thật như `not_found` và lỗi giới hạn subrequest cũ để vận hành biết đơn nào cần tải lại.
- Tab `Mẫu & watermark` có preview realtime, mini-tab `Shopee/Lazada/TikTok`, input logo shop, ký hiệu `REC` và câu nhắc `Quay video khi khui hàng`.
- Bấm thử `Mở/In lại` một tem đã lưu trên production: core gộp/in trả toast `Đã gộp xong 1 phiếu PDF.`, không có lỗi tạo PDF.
- Đã xóa sạch tài khoản/session test tạm sau kiểm: `users_left=0`, `sessions_left=0`.

### 2026-05-09 - OMS quét camera xác nhận đơn hoàn về shop

#### Việc đã làm

- Thêm nút `Quét QR code` trong panel `Theo dõi vận chuyển` của OMS để mở camera dạng mobile như màn hình quét mã.
- Camera ưu tiên đọc `QR_CODE`, `CODE_128`, `CODE_39`, `ITF`, `EAN_13`; QR dạng URL/query/JSON được rút về mã đơn, mã vận đơn hoặc mã hoàn sạch trước khi gửi API.
- Khi quét thành công, frontend tự gọi `/api/returns/receive-scan` với mã đã đọc để đánh dấu đơn là `LOGISTICS_RETURN_PACKAGE_RECEIVED`, ghi nhận đơn đã hoàn về shop và tiếp tục sẵn sàng quét mã kế tiếp.
- UI camera có tab ngữ cảnh `Đóng gói, Giao / Xem / Hoàn`, phần `Hoàn` đang active, có trạng thái thành công/lỗi ngay trên màn hình và phát giọng tiếng Việt nếu trình duyệt hỗ trợ.
- Luồng này chỉ xác nhận nhận hàng hoàn nội bộ trong OMS, không gửi thao tác lên sàn; dữ liệu vẫn dùng chung `orders_v2`, `return_receive_scans` và bằng chứng video/tem hiện có.

#### Trạng thái vận hành

- Shop có API: đơn hoàn/trả vẫn được đồng bộ từ endpoint sàn vào OMS, thao tác quét camera chỉ là bước kho xác nhận hàng đã về shop.
- Shop không API: vẫn dùng mã đơn/mã vận đơn trong D1 hoặc dữ liệu import/browser; quét camera chỉ ghi nhận kho nội bộ, không gắn nhãn là API sàn.
- Nếu không mở được camera trên điện thoại, vận hành vẫn nhập mã vào ô quét và bấm `Xác nhận hoàn về kho`.

#### Đã deploy và kiểm production thật

- Frontend production: `36975926-f340-4589-9382-b7b926660a76`.
- Production `POST /api/returns/receive-scan` đã kiểm bằng đơn test tạm `CODEX_RETURN_CAMERA_20260509` và mã vận đơn `CODEXTRACKRETURN20260509`: API trả `status=ok`, cập nhật `shipping_status=LOGISTICS_RETURN_PACKAGE_RECEIVED`, ghi `return_receive_scans` và trả bằng chứng hiện có.
- Chrome production mobile viewport mở `oms-dashboard.html?v=return-scan-camera-20260509`: thấy nút `Quét QR code`, CSS/JS đúng version mới và script ZXing đã tải.
- Bấm `Quét QR code` trên production mở overlay camera dạng mobile, có `video#returnScanVideo`, tab `Hoàn` active, đủ các tab `Đóng gói, Giao / Xem / Hoàn` và dòng hướng dẫn tự đánh dấu đơn đã hoàn về shop; môi trường kiểm không có camera vật lý nên UI chuyển đúng sang cảnh báo `Camera quét mã bị ngắt` thay vì treo.
- Đã xóa sạch dữ liệu test tạm sau kiểm: `orders_left=0`, `scans_left=0`, `sessions_left=0`, `users_left=0`.

### 2026-05-09 - Trạm quay đóng gói tự chốt đơn và ghi overlay mã vận đơn

#### Việc đã làm

- Sửa `cctv_packing.html`: khi quét đơn/mã vận đơn hợp lệ, trạm phát giọng `Sẵn sàng`, báo đã quét thành công và bắt đầu quay.
- Khi đang quay mà quét mã vận đơn khác, trạm chốt video đơn cũ, phát giọng `Đã lưu, tiếp tục đơn mới`, rồi tự bắt đầu phiên quay mới.
- Đổi recorder sang canvas overlay: file video tải lên đã có sẵn `Ngày giờ quay` đủ ngày/tháng/năm giờ/phút/giây và `Mã vận đơn` đầy đủ, kèm mã đơn nếu map được.
- Metadata upload gửi thêm `tracking_number`, `scan_code`, `recorded_at`, `stopped_at` để backend/R2 có đủ dấu vết nếu cần đối soát sau.

#### Đã deploy và kiểm production thật

- `node` parse inline script của `cctv_packing.html` pass.
- `git diff --check` cho `cctv_packing.html` và checklist pass, chỉ còn cảnh báo CRLF Windows.
- Frontend dry-run `npx wrangler deploy --dry-run` pass.
- Frontend production: `763c2b6f-bc47-40be-9011-06a8de7e0471`.
- Production asset `cctv_packing.html` có đủ `recording-canvas`, overlay `Ngày giờ quay`, `Mã vận đơn`, câu phát `Đã lưu, tiếp tục đơn mới`, metadata upload `tracking_number / recorded_at / stopped_at` và queue flow chốt đơn cũ.
- Chrome CDP mở production bằng session kiểm thử tạm quyền `warehouse`: trang thật vào được `Trạm Đóng Gói Thông Minh - OMS`, không bị `Không có quyền`, hiện khu `Cài đặt nhanh`, QR `STOP_PACKING`, canvas ghi hình ẩn và account widget quyền `Thủ kho`.
- Trên production, `formatPackingOverlayDate(new Date(2026, 4, 9, 12, 34, 56))` trả `09/05/2026 12:34:56`; QR URL có `tracking_number=VN2602180531235` rút đúng `scanCode=VN2602180531235`.
- Trên production, overlay rows trả đủ `Ngày giờ quay`, `Mã vận đơn: VN2602180531235`, `Mã đơn: 260508U2RSA9B6`, `Sàn/shop: shopee / chihuy2309`; flow queue có `pendingRecordingMeta` và `stoppedUploadMeta` để không lẫn video cũ/mới.
- Đã xóa session/user kiểm thử tạm khỏi D1 production sau khi kiểm: `sessions=0`, `users=0`.

### 2026-05-09 - Guard ADS chia tab con theo quy trình kiểm tra

#### Việc đã làm

- Sửa `apps/fe/pages/ads.html`: trong page con `Guard ADS`, tách tiếp thành 4 tab con `Quy trình chuẩn`, `Shop / API`, `Preview thao tác`, `Log đối soát`.
- Thêm checklist thao tác chuẩn ngay trong UI: kéo snapshot ADS thật trước, kiểm shop có API hay không, nhập campaign/adgroup ID từ Ads API, preview payload rồi mới nhập xác nhận để đẩy thật.
- Thêm dải tóm tắt nhỏ cho Guard ADS: số shop API thật, shop tham chiếu, shop đang chọn và số log guard gần nhất.
- Sửa `apps/fe/js/dashboard/ads.js`: khi bấm Guard ADS từ dòng SKU/campaign sẽ tự mở tab `Preview thao tác`; sau preview giữ ở tab thao tác, sau apply thành công chuyển sang `Log đối soát`.

#### Đã deploy và kiểm production thật

- Frontend production: `94ea5eda-3665-421c-8ebe-9155fe0f0946`.
- Production `ads.html#ads-guard` nạp đúng `ads.js?v=ads-guard-tabs-20260509`.
- Chrome CDP desktop xác nhận Guard ADS có 4 tab con, tab `Quy trình chuẩn` mở mặc định, tab `Preview thao tác` và `Log đối soát` chuyển panel đúng.
- Dải tóm tắt production trả `3 shop API`, `3 shop tham chiếu`, shop đang chọn `Lazada · API thật`, `14` log guard gần nhất.
- Chrome CDP mobile `390px` xác nhận body không tràn ngang, cụm tab con cuộn ngang riêng (`scrollWidth=550`, `clientWidth=356`) và active panel vẫn là `guide`.

#### Trạng thái vận hành

- `Shop có API`: tiếp tục đi qua guard preview/apply chính thức; UI nói rõ endpoint, route, payload, request_id và điều kiện apply.
- `Shop không API`: vẫn chỉ là tham chiếu để thao tác tay trên Seller Center; không mở nút apply thật nếu backend không báo `supports_ads_guard_apply`.
- `Bị khóa an toàn`: không tự tắt/bật ADS chỉ vì KPI xấu; phải có snapshot ADS mới, đúng shop API, đúng campaign/adgroup ID, preview OK và câu xác nhận đúng.

### 2026-05-09 - Trạm quay đóng gói đọc số lượng sản phẩm

#### Việc đã làm

- Mở rộng `/api/cctv/scan-order`: khi quét mã đơn hoặc mã vận đơn, API trả thêm `item_summary.total_qty`, `sku_count`, danh sách item rút gọn và `speech_text`.
- Sửa `cctv_packing.html`: khi quét mã vận đơn, trạm map về `order_id` thật trước khi lưu video, không lưu video dưới tracking number.
- Thêm phát giọng đọc tiếng Việt tại trạm quay: ví dụ `Đơn này có 3 sản phẩm, 2 mã hàng`.
- Thêm hiển thị và phát giọng đọc tương tự trong tab `Kho video đóng gói` của `dashboard_video.html`.
- Tối ưu luồng quét nhanh: trạm quay ưu tiên `QR_CODE` và barcode vận đơn `CODE_128`, tự rút mã đơn/mã vận đơn từ QR dạng URL, query string hoặc JSON trước khi gọi `/api/cctv/scan-order`.
- Backend `/api/cctv/scan-order` cũng chuẩn hóa QR/barcode thành `scan_code` và `scan_candidates`, nên nếu camera gửi nguyên payload QR dài vẫn tìm được đơn trong D1.
- Thêm khu `Cài đặt nhanh` trong `cctv_packing.html`: hiện luôn QR `STOP_PACKING`, có nút tải QR và nút `Tối màn hình`.
- Thêm chế độ tiết kiệm pin kiểu web: làm tối video/giao diện nhưng vẫn giữ camera chạy, đồng thời dùng Screen Wake Lock nếu trình duyệt hỗ trợ. UI ghi rõ khóa/tắt hẳn màn hình điện thoại sẽ làm trình duyệt dừng camera.

#### Đã deploy và kiểm production thật

- Worker API production: `3b06604f-6ada-4254-b84c-3c4f62f57f37`.
- Frontend production: `a194e8a8-50c4-4a08-bf60-2ff42ad910a9`.
- Production `/api/cctv/scan-order?code=260502BGRMWSXH` trả `found=true`, `total_qty=20`, `sku_count=1`, `speech_text=Đơn này có 20 sản phẩm`.
- Production quét bằng mã vận đơn `VN2602180531235` map về đơn `260508U2RSA9B6`, trả `total_qty=3`, `speech_text=Đơn này có 3 sản phẩm`.
- Production quét QR URL/JSON có `tracking_number=VN2602180531235` đều trả `scan_code=VN2602180531235`, map đúng đơn `260508U2RSA9B6`.
- Chrome production mở `cctv_packing.html` xác nhận chỉ còn 1 handler `onScanSuccess`, có `buildPackingScannerHints`, có `CODE_128` và QR URL được rút về mã vận đơn trước khi gọi API.
- Chrome production mở `cctv_packing.html` xác nhận có `packingQuantitySpeech`, có `speechSynthesis`, câu test trả `Đơn này có 3 sản phẩm, 2 mã hàng.`
- Chrome production mở `cctv_packing.html` xác nhận khu `Cài đặt nhanh` hiển thị QR SVG `STOP_PACKING`, nút `Tải QR`, nút `Tối màn hình` và ghi chú giới hạn khi khóa/tắt hẳn màn hình điện thoại.
- Chrome production gọi `toggleBatterySaver()` xác nhận body có class `power-save`, nút đổi sang `Mở sáng lại`; `normalizePackingScan('STOP_PACKING')` trả đúng `code=STOP_PACKING`.

#### Trạng thái vận hành

- Shop có API và shop không API đều dùng chung dữ liệu D1 `orders_v2 + order_items` để đọc số lượng; không gọi thêm endpoint sàn khi đang quay.
- Nếu OMS chưa có item của đơn, trạm sẽ đọc `Đơn này chưa có dữ liệu sản phẩm` để nhân viên biết cần đồng bộ/import lại trước khi đóng gói.

#### 2026-05-08 - Hoàn hàng, video bằng chứng và khiếu nại hoàn/trả

##### Việc đã làm

- Mở rộng panel `Theo dõi vận chuyển` trên OMS để tách riêng `Đang hoàn về shop`, `Chờ quét nhận hoàn`, `Đã nhận hoàn` và `Đang khiếu nại`.
- Thêm luồng quét nhận hoàn nội bộ: quét mã đơn hoặc mã vận đơn sẽ xác nhận hàng hoàn đã về kho, ghi `return_received_at/by/note` và không tự gửi lệnh lên sàn.
- Thêm API `/api/cctv/scan-order` để kiểm tra đồng thời đơn OMS, tem tải về trong R2 và video đóng gói gần nhất.
- Thêm bộ bằng chứng khiếu nại hoàn/trả: API trả video đóng gói, link tải video, trạng thái tem, mã return/reverse nếu đã đồng bộ từ sàn.
- Thêm hồ sơ khiếu nại `/api/returns/complaints`: lưu trạng thái `needs_evidence / ready_to_send / marketplace_processing / manual_required / marketplace_replied / error`.
- OMS tab Hoàn hàng có tab con `Đang Khiếu Nại`; dòng đơn hoàn/trả có nút `Khiếu nại hoàn/trả` và `Cập nhật`.
- Shopee có API: nút khiếu nại dùng endpoint chính thức `/api/v2/returns/upload_proof` để gửi URL video đóng gói lên phần chứng cứ, sau đó hồ sơ chuyển `Sàn đang xử lý`.
- Lazada/shop không API: tạo hồ sơ khiếu nại nội bộ và link video để vận hành thao tác tay; chưa giả lập là đã gửi API nếu chưa nối endpoint upload chứng cứ chính thức.

##### Đã deploy và kiểm production thật

- Worker API production: `c0546897-4da6-4884-8c2e-5cac40232f7c`.
- Frontend production: `87a8995d-8da1-4685-823b-7047bec2306c`.
- API production đã kiểm bằng đơn test an toàn `CODEXRET20260508A01`: `/api/cctv/scan-order` trả `found=true`, tem PDF hợp lệ, có video đóng gói và `complaint_ready=true`.
- API production `POST /api/returns/receive-scan` đã quét nhận hoàn về kho, cập nhật `LOGISTICS_RETURN_PACKAGE_RECEIVED` và ghi lịch sử scan nhận hoàn.
- API production `POST /api/returns/complaints/start` với `confirm_action=true` đã tạo hồ sơ `manual_required`; do đơn test không có `return_sn` thật nên hệ thống chặn gửi lên Shopee và báo cần đồng bộ Returns trước. Đây là guard đúng để không nộp khiếu nại giả lên sàn.
- API production `/api/logistics-watch?filter=return_complaint` và `/api/orders?order_type=return&shipping_status=RETURN_COMPLAINT` đều trả đúng đơn test trong nhóm `Đang khiếu nại`.
- Chrome production mở `oms-dashboard.html`: tab `Hoàn Hàng` có tab con `Đang Khiếu Nại`, panel logistics có thẻ `Đang khiếu nại`, ô quét mã hoàn và các nút `Xác nhận hoàn về kho`, `Kiểm tra tem`, `Tìm video đóng gói`, `Bằng chứng khiếu nại`, `Gửi khiếu nại`.
- Chrome production mobile `390x844`: tab con và thẻ đơn hiển thị gọn, dòng đơn có nhãn `Đã nhận hoàn`, `Đang khiếu nại`, nút `Khiếu nại hoàn/trả`, `Cập nhật`, không bị buộc kéo qua Trung tâm API.
- Chrome production `dashboard_video.html` tab `Kho video đóng gói`: nhập mã test và bấm `Kiểm tra mã đóng gói` thấy `Tem: hợp lệ`, `Video: đã có`, `Khiếu nại hoàn/trả: có video để tải lên sàn`, có nút `Tải video khiếu nại` và `Mở tem`.
- Ảnh kiểm: `artifacts/return-complaint-oms-desktop.png`, `artifacts/return-complaint-oms-mobile.png`, `artifacts/return-complaint-video-packing.png`.

##### Trạng thái vận hành

- `Shop có API Shopee`: tự gom video đóng gói và gửi chứng cứ qua `upload_proof` khi có `return_sn`, video đã lưu và người vận hành bấm xác nhận.
- `Shop có API Lazada`: hiện mới đọc reverse/return và tạo hồ sơ/link video; bước upload chứng cứ tự động còn bị khóa tới khi nối đúng endpoint/media flow.
- `Shop không có API`: dùng hồ sơ nội bộ, link video/tem và trạng thái thao tác tay; không gắn nhãn đã gửi sàn.
- `Bị khóa an toàn`: chưa tự chọn lý do dispute, chưa tự gọi Shopee `dispute` nếu chưa có email/lý do hợp lệ, chưa tự phản hồi hàng loạt.

#### 2026-05-08 - Logistics trực tiếp trên OMS đơn hàng

##### Việc đã làm

- Rà endpoint Logistics Shopee/Lazada và chốt hướng vận hành: phần theo dõi phải nằm trực tiếp trong trang Đơn hàng, không đặt trong Trung tâm API.
- Thêm core `logistics-watch-core` và API đọc-only `/api/logistics-watch` để gom đơn thiếu tracking, đã đóng gói, chờ lấy hàng, giao lỗi và hoàn/trả.
- Thêm bộ lọc `logistics_watch` cho `/api/orders`; bấm từng thẻ trong panel logistics sẽ lọc thẳng bảng đơn hàng đang xử lý.
- Thêm panel `Theo dõi vận chuyển trực tiếp trên đơn hàng` trong `oms-dashboard.html`, có thẻ số liệu ngang, danh sách shop cần rà và danh sách đơn gần nhất.
- Thêm nhãn nhỏ trên từng dòng đơn: `Thiếu tracking`, `Đã đóng gói`, `Giao lỗi`, `Hoàn/trả` để vận hành nhìn vấn đề ngay trên bảng đơn.
- Giữ tách rõ shop có API và shop không API: shop API ưu tiên đọc tracking/trace/AWB; shop không API chỉ là tham chiếu để quét trình duyệt, import file hoặc thao tác tay.

##### Đã deploy và kiểm production thật

- Worker API production: `cffc3afe-17ab-4163-b190-12b4a604574e`.
- Frontend production: `3def9ce3-e8e9-49f0-9c1a-c4b6d4c81940`.
- API production `/api/logistics-watch?limit=5` trả `6.193` đơn cần rà logistics, gồm `6.089` đơn thiếu tracking, `52` đơn đã đóng gói, `22` đơn chờ lấy hàng, `68` đơn giao lỗi, `157` đơn hoàn/trả; có `4.987` đơn shop API và `1.206` đơn shop không API.
- API production `/api/orders?logistics_watch=missing_tracking` và `/api/logistics-watch?filter=missing_tracking` cùng trả `6.089` đơn; `/api/orders?logistics_watch=packaged` và `/api/logistics-watch?filter=packaged` cùng trả `52` đơn, xác nhận số panel và bảng đơn đã khớp.
- Chrome production mở `oms-dashboard.html`: thấy panel logistics nằm ngay trên bảng đơn, bấm thẻ `Đã đóng gói` lọc bảng còn `52` đơn, thẻ active đúng và dòng đơn có nhãn `Thiếu tracking` / `Đã đóng gói`.
- Kiểm mobile viewport `390x844`: panel hiển thị gọn theo hàng ngang cuộn được, danh sách shop/đơn nằm trực tiếp trên trang OMS, không phải mở Trung tâm API.
- Ảnh kiểm: `artifacts/oms-logistics-watch-desktop.png`, `artifacts/oms-logistics-watch-mobile.png`.
- Đã xóa user/session manager tạm dùng để kiểm production khỏi D1, xác nhận `sessions=0`, `users=0`.

##### Trạng thái vận hành

- `Shop có API`: theo dõi trực tiếp trên OMS, có thể ưu tiên bước tiếp theo là đọc tracking/trace/AWB theo sàn.
- `Shop không có API`: panel chỉ đánh dấu vấn đề để vận hành xử lý bằng quét trình duyệt, import file hoặc thao tác tay; không gắn nhãn đồng bộ API.
- `Bị khóa an toàn`: chưa mở EPIS Lazada consign/RTS/cancel, chưa đổi kênh vận chuyển, chưa pause logistics, chưa ship thật hàng loạt nếu chưa có preview, quyền admin và log riêng.
- `Bước tiếp theo`: tách `shipment_core`, nối Shopee batch tem/job + FirstMile, và mở Lazada trace + AWB/document read-only trước khi xét thao tác ghi.

#### 2026-05-08 - Order API phase 2 thao tác có guard

##### Việc đã làm

- Thêm workspace `Order API phase 2` trong Trung tâm API nâng cao để tách riêng nhóm thao tác sau đồng bộ: đơn có thể dry-run ship, đơn hủy cần chọn hướng, đơn thiếu tracking và shop không API.
- Thêm module `Order API phase 2` với action `Preview dry-run phase 2`.
- Action `preview_order_phase2` chỉ tạo payload dry-run cho Shopee `ship_order` và `mass_ship_order`; response luôn ghi `dry_run=true`, `sent_to_shopee=false` nếu chưa có `execute=true` và chuỗi xác nhận riêng.
- Không preview hàng loạt `ACCEPT/REJECT` cho đơn `IN_CANCEL`: hủy đơn vẫn phải đi qua guard OMS để người vận hành chọn `Đồng ý hủy` hoặc `Từ chối hủy`.
- Lazada và shop không API được tách rõ: phase 2 hiện chỉ đọc/đối soát, chưa gắn lệnh ghi thật nếu chưa có guard/payload chính thức.

##### Đã deploy và kiểm production thật

- Worker API production: `92ef364f-5a9e-4293-91ce-fb500da59ab6`.
- Frontend production: `782dd0fc-5dfa-4141-884c-47d7447da843`.
- API production `GET /api/advanced/modules` đã có workspace/module `order_phase2`, trả `255` đơn cần guard: `13` đơn sẵn sàng dry-run ship, `1` đơn hủy cần chọn hướng, `63` đơn thiếu tracking API và `149` đơn shop không API.
- API production `POST /api/advanced/modules/actions` với `action=preview_order_phase2`, `platform=shopee`, `shop=chihuy2309`, `limit=20` trả `dry_run=true`, `sent_to_shopee=false`, tạo preview cho `ship_order` và `mass_ship_order` nhưng không gửi thao tác ghi thật lên Shopee.
- Chrome CDP mở production `oms-dashboard.html#api-advanced`: thấy workspace `Order API phase 2`, nút `Preview dry-run phase 2`, metric `Sẵn sàng dry-run ship`, `Hủy cần chọn hướng`, `Shop không API`, và nội dung `thao tác có guard`; không có lỗi JS.
- Đã bấm nút preview trên UI production và xác nhận request đi đúng `/api/advanced/modules/actions` với `action=preview_order_phase2`; sau kiểm đã xóa user/session manager tạm khỏi D1 production.

##### Trạng thái vận hành

- `Shop có API`: Shopee có thể preview payload `ship_order/mass_ship_order`; gửi thật vẫn khóa bởi guard `execute=true` và chuỗi xác nhận riêng trong backend.
- `Shop không có API`: chỉ hiển thị để vận hành biết cần xử lý bằng quét trình duyệt, import file hoặc thao tác tay; không chạy API write.
- `Lazada`: đang ở trạng thái đọc/đối soát trong phase 2; chưa mở lệnh ghi thật cho logistics/order nếu chưa có guard riêng và payload chính thức.
- `Bị khóa an toàn`: không tự accept/reject hủy hàng loạt, không tự ship hàng loạt, không tự đổi kho/lịch lấy hàng.

#### 2026-05-08 - Order API phase 1 trong Trung tâm API

##### Việc đã làm

- Thêm workspace `Order API phase 1` trong Trung tâm API nâng cao để gom riêng các đơn Shopee/Lazada cần theo dõi: khách yêu cầu hủy, đã đóng gói, thiếu tracking, hoàn/trả hoặc giao thất bại.
- Workspace tách rõ shop `có API` và `không có API` dựa trên capability core, tránh nhầm lẫn giữa đồng bộ API thật và dữ liệu tham chiếu/manual.
- Thêm nút `Làm mới order phase 1`: chỉ đồng bộ đơn, tracking và trạng thái mới; không gửi lệnh ghi thật như xác nhận hủy hay ship hàng.
- Thêm link `Xem khu order phase 1` để nhảy thẳng tới nhóm dữ liệu order, giảm việc phải kéo dài trong Trung tâm API.

##### Đã deploy và kiểm production thật

- Worker API production: `39367d35-cbb3-40f9-b571-415ba5141a3a`.
- Frontend production: `2e83bdfa-116d-42da-b67c-80a4d67422ad`.
- API production `GET /api/advanced/modules` đã có workspace/module `order_phase1`, trả `245` đơn cần theo dõi sau khi đồng bộ kiểm thử, gồm `1` đơn khách yêu cầu hủy, `52` đơn đã đóng gói và `21` đơn thiếu tracking.
- Action production `POST /api/advanced/modules/actions` với `action=refresh_order_phase1`, `platform=shopee`, `shop=chihuy2309`, `limit=3` đã chạy thành công: kéo `3` đơn, lưu `3` item, cập nhật phí cho `3` đơn; ghi chú trả về đúng rằng phase 1 chỉ đồng bộ dữ liệu và cập nhật trạng thái.
- Chrome CDP mở production `oms-dashboard.html#api-advanced` bằng phiên manager tạm: modal Trung tâm API mở được, có workspace `Order API phase 1`, nút `Làm mới order phase 1`, link `Xem khu order phase 1`, nhãn `Có API/Không API`, metric `Khách yêu cầu hủy` và `Đã đóng gói`; không có lỗi JS.
- Sau kiểm đã xóa user/session manager tạm khỏi D1 production, xác nhận `sessions=0` và `users=0`.

##### Trạng thái vận hành

- `Shop có API`: dùng `refresh_order_phase1` để kéo lại đơn/trạng thái/tracking từ API, sau đó OMS đọc lại cùng core trạng thái đơn hàng.
- `Shop không có API`: workspace vẫn hiển thị dữ liệu tồn trong OMS nhưng gắn nhãn tham chiếu; vận hành dùng quét trình duyệt/import file/thao tác tay, không ghi là đồng bộ API.
- `Bị khóa an toàn`: phase 1 chỉ đọc và đồng bộ dữ liệu. Các lệnh ghi thật như chấp nhận/từ chối hủy, giao hàng, tách đơn vẫn nằm ở guard riêng và cần xác nhận rõ.

#### 2026-05-08 - Xác nhận đơn đã đóng gói khi khách yêu cầu hủy

##### Việc đã làm

- Rà endpoint chính thức cho luồng khách yêu cầu hủy sau khi đơn đã xử lý: Shopee dùng `POST /api/v2/order/handle_buyer_cancellation` với `operation=ACCEPT/REJECT`; Lazada dùng `/order/reverse/cancel/seller/decide` với `reverse_order_id` và `agree_cancel`.
- Tách trạng thái Shopee `IN_CANCEL` khỏi nhóm `CANCELLED`: OMS giữ đơn ở `PENDING / IN_CANCEL`, nhãn tiếng Việt là `Khách yêu cầu hủy`, chưa tính là đơn hủy thật cho tới khi người bán xác nhận.
- Thêm route production `POST /api/orders/buyer-cancellation/decide` để xác nhận `Đồng ý hủy` hoặc `Từ chối hủy`; route luôn dry-run nếu thiếu `confirm_action=true`, và chặn gửi thật nếu OMS không tìm thấy đơn đang ở `IN_CANCEL`.
- OMS thêm tab con `Khách Yêu Cầu Hủy` trong nhóm `Chờ Xử Lý`, thêm hai nút `Đồng ý hủy` và `Từ chối hủy`; nút chỉ bật khi toàn bộ đơn đang chọn có `shipping_status=IN_CANCEL`.
- Nút `Quét trạng thái` và cron API đã kéo thêm trạng thái `IN_CANCEL` để đơn khách yêu cầu hủy tự nhảy vào đúng tab thay vì nằm lẫn trong `Đã đóng gói` hoặc `Đã hủy`.
- Bổ sung guard read-only cho reviewer: hai nút xác nhận hủy và hàm `decideBuyerCancellation` bị khóa, tránh tài khoản kiểm tra gửi lệnh ghi thật lên sàn.

##### Đã deploy và kiểm production thật

- Worker API production: `61effe64-fe5b-495a-aee8-32be12ef105f`.
- Frontend production: `e6b22ba3-f547-44d3-8d2f-e1d4158b0856`.
- API guard production đã kiểm bằng `POST /api/orders/buyer-cancellation/decide`: thiếu `confirm_action` trả `409 blocked` ở chế độ dry-run, `sent_to_shopee=false`; có `confirm_action=true` nhưng OMS không có đơn `IN_CANCEL` cũng bị chặn, `sent_to_shopee=false`.
- Chrome CDP mở production `oms-dashboard.html`, dùng phiên reviewer tạm: trang OMS tải được `204` dòng DOM/bảng, tab con `Khách Yêu Cầu Hủy` xuất hiện dưới `Chờ Xử Lý`, hai nút `Đồng ý hủy` / `Từ chối hủy` hiển thị trên toolbar và bị khóa đúng với reviewer.
- Sau kiểm đã xóa user/session reviewer tạm khỏi D1 production và xóa profile Chrome kiểm thử local.

##### Trạng thái vận hành

- `Shop có API`: Shopee xác nhận bằng endpoint chính thức `handle_buyer_cancellation`; Lazada dùng endpoint seller decide nếu đã có `reverse_order_id` từ ledger reverse/cancel.
- `Shop không có API`: OMS vẫn hiển thị trạng thái để vận hành biết đơn đang chờ xác nhận, nhưng không gắn nhãn đồng bộ API; người vận hành xử lý tay trên Seller Center và ghi lại bằng luồng trạng thái OMS.
- `Bị khóa an toàn`: chưa tự động accept/reject hàng loạt; thao tác ghi thật bắt buộc chọn đơn `IN_CANCEL`, bấm nút rõ ràng và gửi `confirm_action=true`.
- `TikTok`: chưa có endpoint buyer-cancellation chính thức trong phase này, nên OMS chặn và báo xử lý tay thay vì giả lập API.

#### 2026-05-08 - Sửa luồng OMS tồn ở Đã đóng gói

##### Việc đã làm

- Kiểm production D1: còn `53` đơn Shopee ở `PENDING / LOGISTICS_PACKAGED`; trong đó `46` đơn thuộc `phambich2312` và `4` đơn thuộc `khogiadungcona` đang là `manual_reference`, không có API chính thức để tự kéo hành trình.
- Chạy thử sync trạng thái Shopee API cho `phambich2312`: `checked = 0`, vì shop này không nằm trong nhóm shop API; nguyên nhân kẹt không phải endpoint lỗi mà là thiếu bước xác nhận tay sau đóng gói.
- Bổ sung nút `Bàn giao ĐVVC` trên OMS để chuyển các đơn đã giao cho bưu tá từ `Đã đóng gói` sang `Đang giao`.
- Thêm guard frontend: không cho bàn giao nhầm đơn đã hủy, hoàn hoặc đã giao.
- Khôi phục đúng hướng tự động của nút `Quét trạng thái`: khi browser/API đọc được trạng thái `đã giao cho vận chuyển`, `đã vận chuyển`, `đang giao`, `shipped` thì core import tự chuyển sang `SHIPPING / SHIPPED`; nút `Bàn giao ĐVVC` chỉ là fallback tay.
- Cache-bust `oms-main.js`, `oms-actions.js` và `auth-guard.js` để production nhận đúng luồng mới.

##### Trạng thái vận hành

- `Shop có API`: vẫn ưu tiên `sync-api-status` để đối soát lại trạng thái sàn; nếu API trả `SHIPPED/COMPLETED` thì core cập nhật theo dữ liệu sàn.
- `Shop không có API`: bấm `Quét trạng thái` để Radar Chrome đọc lại các tab sàn; nếu sàn đã đưa đơn sang nhóm đang giao thì OMS tự nhảy sang `Đang giao`. Chỉ dùng `Bàn giao ĐVVC` khi cần xác nhận tay vì không quét được trạng thái từ sàn.
- `Không tự sửa dữ liệu cũ hàng loạt`: các đơn đang tồn ở `Đã đóng gói` chưa bị chuyển trạng thái tự động vì cần xác nhận đã bàn giao thật.

#### 2026-05-08 - Sửa chat mobile tự thoát hội thoại và chèn tin từ đơn hàng

##### Việc đã làm

- Sửa polling danh sách chat trên mobile để không render rỗng thread đang mở; khi CSKH đang đọc một hội thoại, lần polling nền chỉ giữ danh sách mới chứ không tự bật về danh sách hội thoại.
- Sửa nút `Chèn trạng thái đơn` trong panel `Đơn hàng`: sau khi chọn tin từ đơn hàng trên điện thoại, UI tự đóng panel đơn hàng, đưa focus về ô trả lời và hiện trạng thái nhắc kiểm tra trước khi bấm `Gửi`.
- Thêm guard frontend khi ô trả lời đang bị khóa để không chèn nội dung đơn hàng vào trạng thái không có hội thoại.
- Cache-bust `chat.js` sang `chat-mobile-order-send-20260508` trên `chat-marketplace.html` và `profit-dashboard.html`.

##### Trạng thái vận hành

- `Shop có API`: vẫn gửi qua Chat API chính thức nếu hội thoại có định danh thật (`buyer_id/session_id`) và app có quyền.
- `Shop không có API`: Shopee/TikTok vẫn fallback automation local theo `chat_transport_core`; không báo đã gửi lên sàn nếu chỉ lưu OMS.
- `Chưa kiểm gửi thật`: không gửi tin thật cho khách trong bước kiểm thử tự động; chỉ kiểm UI/dry-run/khả năng thao tác vì gửi thật cần xác nhận nội dung và hội thoại cụ thể.

#### 2026-05-08 - Tách Top SKU và lọc đơn âm tiền trong lãi ròng

##### Việc đã làm

- Bổ sung API `/api/order-analytics` trả thêm `loss_order_items` để xem chi tiết từng dòng hàng của đơn âm tiền.
- Top SKU trong tab `Lãi ròng` được tách thành 3 mục ngang: `SKU cần xử lý`, `Đơn âm tiền`, `Tổng quan phí/vốn`.
- Danh sách đơn âm tiền hiển thị SKU, tên sản phẩm, ảnh nếu có, doanh thu dòng hàng, giá vốn, CPO phân bổ, hoàn tiền và lãi âm của dòng hàng.
- Top SKU hiển thị thêm ảnh, số đơn âm, doanh thu, giá vốn và CPO để nhìn nhanh vì sao SKU đang làm âm lãi.

##### Trạng thái vận hành

- `Shop có API`: nguồn chuẩn vẫn là `order_analytics`, `order_items`, Payment/Finance API, Ads API và Returns ledger đã lưu; UI chỉ phân tích lại dữ liệu đã đồng bộ.
- `Shop không có API`: dùng dữ liệu đơn/import/browser/manual đã lưu trong `orders_v2/order_items`; không gắn nhãn Payment API và không dùng cost setting làm số phí/lãi chuẩn.
- `Đang làm dở`: nếu đơn thiếu ảnh hoặc thiếu giá vốn thì UI gắn nhãn để vận hành quay lại map SKU/giá vốn trước khi chốt báo cáo.

#### 2026-05-08 - Sửa tổng phí sàn trên dashboard lợi nhuận

##### Việc đã làm

- Sửa frontend dashboard lợi nhuận để `Tổng Phí Sàn` ưu tiên tổng phí thật trong `orders_v2.fee` khi các bucket chi tiết như `fee_platform`, `fee_payment`, `fee_service` chưa tách được.
- Khi có phần phí chưa tách bucket, UI hiển thị ghi chú tiếng Việt trong chi tiết card để vận hành biết số tổng vẫn là số thật, còn breakdown đang thiếu.
- Công thức `Lãi Thực Tế` và `Lãi TT (Thuế LN 17%)` dùng cùng tổng phí đã fallback, tránh trường hợp card phí hiện `0` làm lãi bị cao sai.

##### Trạng thái vận hành

- `Shop có API`: vẫn ưu tiên bucket phí thật khi backend đã tách được; phần chưa tách dùng tổng `orders_v2.fee` để không bỏ sót phí.
- `Shop không có API`: tiếp tục dùng dữ liệu phí đang lưu trong đơn/import/browser, không gắn nhãn Payment API.
- `Chưa làm`: tách sâu toàn bộ bucket còn thiếu cho các dòng chỉ có `orders_v2.fee`.

#### 2026-05-08 - Bổ sung endpoint số dư doanh thu và gom UI theo chức năng

##### Việc đã làm

- Bổ sung backend Shopee Payment đọc thật các endpoint còn thiếu cho đối soát doanh thu: `get_escrow_list`, `get_escrow_detail`, `get_escrow_detail_batch`, `get_payment_method_list`, `get_payout_detail`.
- Sửa đúng Lazada Finance transaction detail sang `/finance/transaction/details/get` và thêm `/finance/transaction/accountTransactions/query` theo đúng method POST của tài liệu Lazada.
- TikTok chưa đưa vào tab số dư doanh thu trong đợt này vì repo chưa có endpoint Finance/payout chính thức đã xác thực; không tạo fallback từ cost setting để tránh làm sai số thuế/tài chính.
- Frontend `Số dư doanh thu` được tách thành các mục ngang: `Tổng quan`, `Thu nhập đơn`, `Escrow & phí`, `Ví Shopee`, `Payout / billing`, `Lazada Finance`, `File báo cáo`, `Nguồn API`.
- Mỗi mục tài chính chỉ tải dữ liệu của mục đang mở, tránh một lần đổi shop gọi đồng loạt wallet, payout, billing, report và làm trang kéo dài.
- Bảng tài chính giảm font xuống `10-11px`, dùng cuộn ngang nội bộ cho bảng dài để mobile không tràn toàn trang.

##### Trạng thái vận hành

- `Shop có API`: Shopee đọc số dư, income detail, escrow, payment method, wallet local, payout/billing/payout detail Cross Border bằng API thật; Lazada đọc Finance nếu app có quyền.
- `Shop không có API`: không gắn nhãn đồng bộ API, chỉ dùng dữ liệu import/browser/manual đã có ở các màn hình khác.
- `Bị chặn bởi quyền/app`: Lazada Finance production có thể vẫn trả lỗi quyền `App does not have permission to access this api`; UI sẽ hiển thị lỗi theo shop, không tạo số fallback.
- `TikTok`: chờ tài liệu/quyền TikTok Shop Finance chính thức trước khi đưa vào số dư doanh thu; không dùng đơn hàng hoặc cost setting để giả lập số dư.
- `Không đưa vào doanh thu seller`: Lazada Wallet Corporate Top-up và LazPay service không được cộng vào số dư seller vì không phải nguồn doanh thu seller chính thức.

#### 2026-05-08 - Bổ sung MST, ngày hóa đơn và lọc trùng số hóa đơn nhập

##### Việc đã làm

- Sửa parser nội bộ `parseInvoiceText` để nhận MST người mua theo nhiều dạng nhãn: `Mã số thuế người mua`, `MST`, `Tax code`, mã nằm cùng dòng hoặc nằm ở dòng kế tiếp; vẫn tránh lấy nhầm MST người bán khi hóa đơn chỉ có thông tin nhà cung cấp.
- Sửa parser ngày hóa đơn để chuẩn hóa về `YYYY-MM-DD`, nhận được `Ngày ... tháng ... năm ...`, `dd/mm/yyyy`, `dd.mm.yy`, `yyyy-mm-dd` và ngày nằm ngay sau nhãn `Invoice date`.
- Dòng kết quả sau khi bấm `Đọc hóa đơn` hiển thị rõ `Số HĐ`, `Ngày`, `MST người mua`, `Người mua`, parser confidence và cảnh báo còn thiếu nếu có.
- Danh sách hóa đơn nhập tải đủ dữ liệu bằng `GET /api/invoices?all=1`, thêm bộ lọc `Chỉ số HĐ trùng`, chuẩn hóa số hóa đơn trước khi đếm để bắt lệch khoảng trắng/chữ hoa chữ thường, và gắn nhãn `Trùng N` trực tiếp trên dòng bị trùng.
- Cache-bust frontend đổi sang `invoice-manager.js?v=invoice-sku-map-tax-dup-20260508`.

##### Đã deploy và kiểm production thật

- Worker API production: `9564522c-fe40-468f-9343-96a68ad53903`.
- Frontend production: `8c3587fd-951a-418c-a49a-89487ad9d153`.
- Chrome CDP mở production `admin-products.html#invoice`, dùng phiên admin tạm đã xóa sau kiểm, chọn đúng file từ `D:\HOÁ ĐƠN ĐIỆN TỬ 2026\LƯU THẾ HẢI\Hóa đơn 0983 Lưu Thế Hải 25.3.26.pdf` và bấm thật `Đọc hóa đơn`.
- Production đọc được `5` sản phẩm, số hóa đơn `00000983`, ngày hóa đơn `2026-03-25`, MST người mua `079079009657`, người mua `Lưu Thế Hải`, parser nội bộ `100%`, mở card xác nhận và tự chọn `5/5` SKU.
- Bộ lọc `Chỉ số HĐ trùng` hiển thị trong danh sách hóa đơn; dữ liệu production hiện có `45` hóa đơn đã lưu và `0` dòng trùng số HĐ sau khi bật bộ lọc.
- Sau kiểm đã xóa session admin tạm khỏi D1, xóa token khỏi localStorage Chrome debug và xóa bản PDF tạm không dấu dùng cho thao tác upload của Chrome CDP.

#### 2026-05-08 - Sửa tự map SKU khi đọc hóa đơn nhập

##### Việc đã làm

- Sửa `invoice-manager.js` để map SKU hóa đơn theo tên đã chuẩn hóa tiếng Việt, SKU nội bộ, tên sản phẩm, mô tả, tồn kho và giá vốn gần với đơn giá trên hóa đơn.
- Map đã học từ `invoice_sku_map` chỉ còn dùng khi tên hóa đơn khớp chuẩn hóa chính xác, tránh lấy nhầm SKU cũ vì các dòng có cùng thông số điện áp/kích thước.
- Thiếu MST người mua không còn hiển thị như lỗi chặn thao tác; UI đổi thành ghi chú và nói rõ vẫn có thể lưu nếu dòng hàng/SKU đã đúng.
- Thêm cache-bust `invoice-manager.js?v=invoice-sku-map-20260508` cho `admin-products.html` để production không giữ script cũ.

##### Đã deploy và kiểm production thật

- Frontend production: `c5243057-f43e-4fb9-bd7f-04c25cdaa6f9`.
- Chrome CDP mở production `admin-products.html#invoice`, dùng phiên admin tạm đã xóa sau kiểm, upload PDF kiểm thử có 5 dòng tương ứng case ảnh lỗi và bấm thật `Đọc hóa đơn`.
- Production đọc được `5` sản phẩm, mở card xác nhận, cả `5/5` dòng đều tự chọn SKU: `1_DUI_DEN_428A_K64`, `K259_PHICHCAM90DO`, `1 MÁY HÚT XANH`, `K54HOAANHDAO24CM`, `K54HOAANHDAO27CM`.
- Sau kiểm đã xóa session admin tạm khỏi D1 và xóa token khỏi localStorage Chrome debug.

#### 2026-05-08 - Tối ưu giao diện cảnh báo dữ liệu sản phẩm

##### Việc đã làm

- Chia tab `Cảnh báo` trong trang quản lý sản phẩm thành các mục chức năng: `Tồn kho`, `Giới hạn API`, `Audit SKU`, `Snapshot ngày`.
- Đổi các card cảnh báo dài sang bảng ngang font nhỏ `11px`, dùng `table-layout: fixed` trên desktop để một hàng nhìn đủ các cột chính trong khung.
- Tách số liệu audit thành ô metric nhỏ và danh sách lỗi thành bảng riêng để người vận hành không phải kéo qua nhiều card.
- Thêm auto-load core catalog khi mở tab `Cảnh báo`, tránh trạng thái vào tab chỉ thấy `Đang tải dữ liệu...`.

##### Đã deploy và kiểm production thật

- Frontend production: `11eb1e5e-44b9-41c3-b8b3-db4caa64b1e0`.
- Chrome CDP mở `admin-products.html`, bấm thật `Kết nối & Đồng bộ` rồi bấm tab `Cảnh báo`: hiện `5` bảng ngang, `8` dòng lệch tồn, `8` dòng gần hết hàng, `2` dòng giới hạn API, `11` metric audit và `2` dòng lịch sử snapshot.
- Kiểm desktop `1440px`: font bảng `11px`, `table-layout=fixed`, bảng đầu `scrollWidth=1021` bằng `clientWidth=1021`, không cần kéo ngang.
- Kiểm mobile `390px`: `bodyWidth=390`, `viewportWidth=390`, bảng giữ cuộn ngang nội bộ `720px` để không làm tràn toàn trang.

#### 2026-05-08 - Bổ sung Shopee Shop snapshot theo endpoint trong hình

##### Việc đã làm

- Thêm core `shopee-shop-profile-core` để gom nhóm endpoint Shopee Shop đọc-only: `get_shop_info`, `get_profile`, `get_warehouse_detail`, `get_shop_notification`, `get_authorised_reseller_brand`, `get_br_shop_onboarding_info`, `get_shop_holiday_mode`.
- Thêm Worker `GET /api/shops/shopee-snapshot` để gọi API Shopee thật theo từng shop, tự refresh token khi access token hết hạn và trả kết quả từng endpoint kèm lỗi quyền nếu có.
- Thêm `GET /api/shops/shopee-write-guards` để ghi rõ `update_profile` và `set_shop_holiday_mode` đang khóa preview/admin/confirm/log, chưa gọi thật.
- Trung tâm API nâng cao có nút `Đọc hồ sơ shop` trên từng shop Shopee API để hiện snapshot hồ sơ, kho, thông báo, brand và chế độ nghỉ ngay trong modal.
- Thêm action `Đọc Open Campaign` cho Shopee AMS `get_open_campaign_added_product`, chỉ đọc sản phẩm đang nằm trong Open Campaign, commission rate, trạng thái campaign và thời gian khuyến mãi.

##### Trạng thái vận hành

- `Shop có API`: Shopee có thể đọc snapshot Shop API trực tiếp từ Trung tâm API.
- `Shop không có API`: vẫn xử lý thủ công/Seller Center, không gắn nhãn đồng bộ API.
- `Bị khóa an toàn`: chưa bật `update_profile` và `set_shop_holiday_mode` vì đây là lệnh ghi thay đổi hồ sơ/trạng thái shop thật.
- `Bị chặn bởi quyền/app`: Shopee AMS Open Campaign có thể báo shop chưa đồng ý AMS T&C hoặc thiếu quyền `Affiliate Marketing Solution Management`; khi lỗi phải xử lý trên Seller Center/Open Platform trước.

##### Đã deploy và kiểm production thật

- Worker API production: `e9b9eca2-ab87-4ba5-ae4a-4758bdabc4ca`.
- Frontend production: `d29651fb-9d22-4d68-8d1c-a29822af98c1`.
- `GET /api/shops/shopee-snapshot?shop=chihuy2309` trả `partial_error`, trong đó 4 endpoint đọc được (`get_shop_info`, `get_profile`, `get_shop_notification`, `get_shop_holiday_mode`) và 3 endpoint Shopee báo thiếu whitelist/vùng/quyền (`get_warehouse_detail`, `get_authorised_reseller_brand`, `get_br_shop_onboarding_info`).
- Chrome CDP mở `oms-dashboard.html#api-advanced`, bấm thật nút `Đọc hồ sơ shop` trong thẻ `chihuy2309`; UI hiện 9 dòng snapshot gồm 7 endpoint đọc và 2 guard ghi.
- Kiểm mobile 390px sau khi mở snapshot: `bodyWidth=390`, `viewportWidth=390`, modal rộng 374px, không tràn ngang.
- `POST /api/advanced/modules/actions` với action `read_open_campaign_products`, shop `chihuy2309`, đã gọi thật endpoint `/api/v2/ams/get_open_campaign_added_product`; Shopee trả `This app type has no permission to this API.`, nên tính năng đã nối nhưng đang bị chặn bởi quyền app/AMS.
- Chrome CDP sau deploy cuối mở mobile 390px, Trung tâm API hiển thị module Marketing có nút `Đọc Open Campaign`; `bodyWidth=390`, `viewportWidth=390`, modal rộng 374px.
- Kiểm lại Lazada video sau deploy cuối: `GET /api/video/lazada/quota?shop=kinhdoanhonlinegiasoc@gmail.com` trả `ok`, quota còn `39374989335`, đã dùng `3574683625`, tổng `42949672960`.

#### 2026-05-08 - Tạo luồng file upload giá khuyến mãi TikTok từ giá Shopee

##### Việc đã làm

- Kiểm file mẫu TikTok `C:/Users/Admin/Downloads/Product Discount.xlsx`: template chỉ có các cột `Product_id`, `SKU_id`, `Deal Price`, giới hạn mua; chưa có dữ liệu ID sản phẩm.
- Sửa Worker `/api/sync-variations` để filter được `platform` và trả thêm `model_id` khi đọc catalog, vì TikTok cần `SKU_id/model_id` để upload giá KM hàng loạt.
- Sửa parser TikTok trong Python để từ lần đồng bộ sau sẽ giữ `sku_id/model_id` thay vì chỉ lưu seller SKU.
- Thêm công cụ `oms_python/platforms/tiktok/promotion/tiktok_discount_template.py` để tạo file upload TikTok từ mẫu TikTok + giá khuyến mãi Shopee trong OMS.
- Công cụ chỉ lấy sản phẩm/phân loại TikTok còn tồn, chỉ dùng giá KM Shopee còn tồn và thấp hơn giá gốc, chọn giá KM Shopee thấp nhất nếu cùng SKU xuất hiện ở nhiều shop.
- Công cụ đã hỗ trợ thêm file `Tải xuống ID sản phẩm` của TikTok qua tham số `--tiktok-id-file`, đọc được cả file `.zip` TikTok và tự sửa lỗi metadata Excel chỉ khai báo vùng dữ liệu đến dòng hướng dẫn.

##### Đã deploy và kiểm thực tế an toàn

- Worker production đã deploy version `cc4eeb5a-11da-4a1c-ad7b-491aec9375d3`.
- `python -m py_compile` pass cho `oms_python/core/utils.py` và `oms_python/platforms/tiktok/promotion/tiktok_discount_template.py`.
- `node --check apps/worker-api/src/routes/products.js` pass.
- Kiểm production `GET /api/sync-variations?platform=tiktok&shop=0909128999&include_out_of_stock=0`: trả `148` dòng tồn `> 0` và response đã có trường `model_id`.
- Chạy tạo file từ mẫu TikTok thật, file ID TikTok `.zip` và giá Shopee `chihuy1984`, `chihuy2309`: đọc được `148` dòng TikTok còn tồn, `295` dòng Shopee, `272` dòng Shopee có giá KM dùng được.
- Kết quả chạy hiện tại `matched_rows=117`, `skipped_rows=31`; file upload đã tạo tại `auto OMS Python/runtime_jobs/tiktok_discount_upload/tiktok_discount_from_shopee_0909128999_20260508_194154.xlsx`, report đi kèm ghi rõ lý do bỏ dòng.

##### Trạng thái phase

- `Đã xong`: core tạo file upload TikTok từ giá Shopee đã có, giữ đúng mẫu TikTok và có report lý do bỏ dòng.
- `Shop có API`: Shopee `chihuy1984`, `chihuy2309` là nguồn giá KM đọc từ cache/API Shopee đã đồng bộ.
- `Shop không API`: TikTok `0909128999` vẫn dùng file TikTok Seller Center; luồng hiện tại đã tạo được file upload giá KM khi có mẫu `Product Discount.xlsx` và file ID sản phẩm TikTok.
- `Bị khóa an toàn`: chưa tự upload file lên TikTok và chưa bấm apply thật; file tạo ra chỉ để người vận hành kiểm rồi upload thủ công.

#### 2026-05-08 - Sửa luồng giá khuyến mãi Shopee/TikTok theo đúng shop API

##### Việc đã làm

- Chốt lại phân nhóm vận hành: `chihuy2309`, `chihuy1984` và Lazada là shop có API; `phambich2312`, `khogiadungcona`, `0909128999` là nhóm chưa có API/đi browser hoặc file.
- Sửa app Python local: nút `Cào Giá KM Shopee -> Web` với shop Shopee có API sẽ gọi Worker `/api/discounts/shopee/sync`, không mở Chrome Seller Center.
- Khóa nhánh `Up Giá KM Web -> Shopee` cho shop Shopee có API trong app local; apply thật phải đi qua preview/queue trên web, không dùng upload Excel tự động để tránh ghi nhầm giá.
- Giữ browser khuyến mãi Shopee làm fallback cho shop chưa API, nhưng parser Excel đã đọc header/cột SKU/giá KM linh hoạt hơn, không phụ thuộc đúng một tên cột.
- Khi tạo file upload giá KM Shopee, bot tạo bản copy `*_oms_gia_km.xlsx` và giữ file gốc để đối chiếu, không ghi đè file Shopee tải về.
- TikTok chưa có bot khuyến mãi riêng trong local app; template TikTok nếu có cột `sale_price/discount_price/special_price/promotion_price` thì core sẽ lưu vào `discount_price`, còn nút up giá TikTok vẫn khóa.

##### Đã kiểm thực tế an toàn

- `python -m py_compile` pass cho `shopee_promo.py`, `sync_product_tab.py` và `core/utils.py`.
- Test parser Excel Shopee bằng file mẫu có dòng hướng dẫn trước header: đọc đúng `2` dòng giá KM và tạo đúng file copy upload.
- Test parser TikTok bằng template mẫu có `sale_price`: chỉ dòng sale thấp hơn giá gốc mới vào `discount_price`.
- Kiểm token thật trên Worker: `chihuy2309=True`, `chihuy1984=True`, `phambich2312=False`, `khogiadungcona=False`.
- Chạy Worker production `POST /api/discounts/shopee/sync`:
  - `chihuy2309`: đồng bộ `1` chương trình, `178` dòng sản phẩm/model khuyến mãi.
  - `chihuy1984`: đồng bộ `1` chương trình, `179` dòng sản phẩm/model khuyến mãi.
- Kiểm tra cache TikTok production shop `0909128999`: đang có `148` dòng variation, `148` dòng đều tồn kho `> 0`, `discount_price` hiện `0` vì template đang lưu giá bán thường, chưa có cột giá sale riêng.
- Có thử luồng browser read-only với `chihuy1984`; profile chưa đăng nhập nên dừng đúng guard, không tự điền mật khẩu/OTP.

##### Trạng thái phase

- `Đã xong`: routing local cho giá KM Shopee đã API-first; shop có API không còn bị mở Chrome ở nút cào giá KM.
- `Shop có API`: `chihuy2309` và `chihuy1984` đọc khuyến mãi qua Shopee Discount API read-only, lưu cache D1 để web phân tích.
- `Shop không API`: Shopee chưa API vẫn dùng browser/Excel có log; TikTok `0909128999` dùng export template sản phẩm, chưa có endpoint/bot khuyến mãi riêng.
- `Bị khóa an toàn`: apply thật giá KM lên Shopee/TikTok chưa tự chạy; Shopee API apply phải đi qua preview/queue và quyền admin.

#### 2026-05-08 - Tối ưu log/export sản phẩm TikTok theo job

##### Việc đã làm

- Sửa luồng `TikTokProducts` để mỗi lượt tải ZIP tạo một `job_id` riêng trong `runtime_jobs/tiktok_product_export`, không dùng lại file tạm cố định theo shop.
- Sau khi giải nén ZIP, bot quét đệ quy toàn bộ file trong thư mục con, tránh bỏ sót template khi TikTok đóng gói Excel trong folder lồng nhau.
- Thêm core gom template TikTok: đọc tất cả `template_*.xlsx/csv`, bỏ template rỗng, merge sản phẩm theo `product_id` và phân loại theo SKU/model rồi mới lọc tồn `> 0`.
- Chỉ sync qua `ProductCoreHub` một lần sau khi gom xong toàn bộ template, thay vì mỗi template lại tạo một lượt log/lọc/sync riêng.
- R2 chỉ upload các template có dữ liệu, template rỗng chỉ được đếm trong tổng kết để log gọn.

##### Đã kiểm thực tế an toàn

- `python -m py_compile` pass cho `oms_python/core/utils.py` và `platforms/tiktok/products/tiktok_products.py`.
- Chạy dry-run bằng export TikTok thật đã lưu trong `desktop_archive`: đọc `15` template, gom thành `77` sản phẩm / `144` phân loại còn tồn, dự kiến sync `2` lô, không ghi lại production vì đây là file cũ.
- Chạy thêm test template rỗng: job đọc `3` template, bỏ đúng `1` template rỗng, gom `11` sản phẩm / `24` phân loại còn tồn.

##### Trạng thái phase

- `Đã xong`: code gom job TikTok, bỏ template rỗng và log tổng gọn hơn.
- `Shop không API`: TikTok `0909128999` tiếp tục dùng browser/export Excel, nhưng log sẽ hiển thị theo job thay vì theo từng template nhỏ.
- `Chờ kiểm live lần tới`: khi bấm `Bot Đồng Bộ SP Excel` cho TikTok trên Seller Center thật, cần xác nhận log mới và kết quả endpoint production sau sync.

#### 2026-05-08 - Rút gọn màn Kết nối & Đồng bộ sản phẩm

##### Việc đã làm

- Tách màn `Kết nối & Đồng bộ` trong `admin-products` thành 5 tab con: `Tổng quan`, `Giá khuyến mãi`, `Bài đăng / model`, `Kết nối API`, `Cảnh báo`.
- Đổi khối sửa giá từ nhập SKU thủ công sang bảng trực quan theo shop: tên sản phẩm, SKU sàn, giá gốc, giá khuyến mãi hiện tại, ô nhập giá KM mới và tồn kho.
- Đổi khối preview sửa/ẩn/xóa bài đăng/model sang bảng bài đăng theo shop, có tên sản phẩm, item ID, số SKU/model, giá đang bán, tồn và ô sửa tên trực tiếp.
- Giữ phần nhập nhanh bằng SKU/item ID ở mục `Nâng cao` để đội kỹ thuật vẫn dùng được khi cần thao tác hàng loạt đặc biệt.
- Đổi phần kết nối API/kho từ bảng kéo dài sang thẻ shop gọn, mỗi thẻ hiển thị sàn, shop, luồng xử lý, trạng thái API, kho lấy hàng và nhóm nút thao tác.

##### Đã deploy và kiểm thực tế

- Frontend production đã deploy version `5e57e420-a20a-46a1-bd35-139cce287588`.
- Mở production `admin-products#shops` qua Chrome profile `ProductionAdminTest`, tạo phiên reviewer tạm trong D1 để kiểm UI read-only rồi xóa session tạm sau khi kiểm.
- Xác nhận production đã tải đúng asset `product-ops-tabs-20260508`, hiển thị đủ 5 tab con và tab mặc định `Tổng quan`.
- Tab `Giá khuyến mãi` tải thật `146` SKU còn tồn của shop `chihuy2309`, render `120` dòng đầu với cột `Sản phẩm`, `Giá gốc`, `Giá KM hiện tại`, `Giá KM mới`, `Tồn`.
- Tab `Bài đăng / model` tải thật `194` bài đăng của shop `chihuy2309`, render `100` dòng đầu với cột `Bài đăng`, `Item ID`, `SKU/model`, `Giá đang bán`, `Tồn`, `Tên mới`.
- Tab `Kết nối API` render `6` thẻ shop, không còn bảng dài khó nhìn.
- Mobile viewport `390px`: `documentElement.scrollWidth=390`, không tràn ngang; ảnh kiểm lưu tại `artifacts/admin-products-price-mobile.png`.

##### Trạng thái phase

- `Đã xong`: rút gọn UI vận hành sản phẩm theo tab con và bảng trực quan theo shop; dữ liệu vẫn đọc từ catalog đồng bộ thật.
- `Shop có API`: hiển thị trong các tab giá/bài đăng/model để preview thao tác API; lệnh đẩy thật vẫn đi qua guard hiện có.
- `Shop không API`: chỉ dùng dữ liệu catalog/import/browser đã đồng bộ để tham chiếu, không gắn nhãn đồng bộ API.
- `Bị khóa an toàn`: chưa mở apply thật hàng loạt `update_price` lên sàn; nút hiện tại chỉ lưu giá KM trong OMS hoặc preview payload trước.

#### 2026-05-08 - Chuẩn hóa profile Chrome local và kiểm thực tế TikTok

##### Việc đã làm

- Thêm core `profile_paths` cho Python local để mọi luồng mở Chrome đều đưa profile về `auto OMS Python/profiles/browser`.
- Sửa các tab/local helper đang mở Chrome như đăng nhập, đồng bộ sản phẩm, đồng bộ đơn, auto run, chat, report và browser Shopee để dùng chung core profile thay vì tự ghép đường dẫn rời rạc.
- Sửa cấu hình shop `khogiadungcona` từ profile ngoài `E:/data login` về profile trong project.
- Dọn hai profile bị tạo nhầm trên Desktop vào backup nội bộ `auto OMS Python/profiles/desktop_misplaced_backup/20260508_173444`, không còn để folder profile trên Desktop.
- Chạy thực tế TikTok shop `0909128999` bằng Chrome profile trong project, tải file export thật, xử lý các template Excel và đồng bộ lên OMS.

##### Đã kiểm thực tế

- Kiểm tiến trình Chrome/Python: profile đang chạy dùng `E:\shophuyvan-analytics\auto OMS Python\profiles\browser\...`, không có Chrome nào dùng profile Desktop hoặc `E:\data login`.
- Kiểm Desktop: không còn thư mục `HuyVan_Bot_Data*`.
- Mở lại profile đã di chuyển của `khogiadungcona` vào Seller Center, phiên đăng nhập vẫn còn sống và không bị chuyển về trang login.
- Chạy `python -m py_compile` cho các file Python đã sửa, không lỗi cú pháp.
- Kiểm TikTok production sau sync: `GET /api/sync-variations?shop=0909128999` trả `148` dòng còn tồn, `min_stock=1`, `zero_or_less=0`.
- Kiểm dữ liệu cũ khi gọi rõ `include_out_of_stock=1`: tổng `234` dòng, trong đó `86` dòng tồn `0` hoặc nhỏ hơn bị ẩn khỏi luồng vận hành mặc định.

##### Trạng thái phase

- `Đã xong`: profile Chrome local đã được gom về `auto OMS Python/profiles/browser`; Desktop không còn profile bot; TikTok `0909128999` đã chạy đồng bộ thực tế và chỉ hiển thị sản phẩm còn tồn.
- `Shop có API`: tiếp tục chạy API, không tự mở Chrome khi đồng bộ sản phẩm.
- `Shop không API`: Shopee/TikTok dùng browser hoặc file export có log, nhưng profile bắt buộc nằm trong thư mục project để dễ quản lý và backup.
- `Cần tối ưu tiếp`: TikTok export hiện tách nhiều file template, bot vẫn xử lý lần lượt từng file nên log dài; hướng tiếp theo là gom thư mục tải tạm theo job, bỏ template rỗng và tổng hợp log theo một lượt sync.

#### 2026-05-08 - Đồng bộ sản phẩm chỉ lấy tồn kho lớn hơn 0

##### Việc đã làm

- Chuẩn hóa bộ lọc tồn kho trong `ProductCoreHub`: mọi payload sản phẩm trước khi gửi lên OMS chỉ giữ phân loại có `stock > 0`, tự bỏ sản phẩm không còn phân loại hợp lệ.
- Sửa parser Excel Shopee/Lazada/TikTok để dùng chung bộ lọc tồn kho, log rõ số sản phẩm/phân loại bị bỏ vì hết tồn.
- Sửa luồng Shopee API và Lazada API để lọc tồn `> 0` trước khi lưu knowledge, snapshot catalog và `product_variations`.
- Sửa Worker `/api/sync-variations`: mặc định không nhận/không trả phân loại tồn `0`; muốn xem dữ liệu cũ phải gọi rõ `include_out_of_stock=1`.
- Sửa nút local `Bot Đồng Bộ SP Excel`: chọn `Tất cả shop` sẽ chạy tuần tự từng shop; Shopee có API đi API và không mở Chrome; shop chưa API mới dùng Chrome/browser.
- Sửa bot browser để nếu profile Chrome đang mở sẵn cho chat/radar thì kết nối lại qua CDP, không mở trùng profile gây lỗi khóa Chrome.
- Cài `python-calamine` cho Python local vì file Excel Shopee thật không đọc ổn bằng `openpyxl` do style Excel không chuẩn.

##### Đã deploy và kiểm thực tế

- Worker production đã deploy version `049d2ae2-15b2-4646-a601-72128e93a0f1`.
- Kiểm endpoint production `GET /api/sync-variations?shop=chihuy2309`: mặc định trả `146` dòng, `zero_or_less=0`; khi bật `include_out_of_stock=1` thấy `238` dòng hết tồn cũ.
- Gửi payload test chỉ có tồn `0` lên `/api/sync-variations`: Worker trả `synced=0`, `skipped_out_of_stock=1`, `skipped_zero_stock_variations=1`.
- Chạy API sync thật cho Shopee `chihuy1984`: lấy `40` sản phẩm, sync `31` sản phẩm còn tồn, bỏ `9` sản phẩm hết tồn và `22` phân loại tồn `0`, ghi `68` phân loại, không warning.
- Kiểm lại `GET /api/sync-variations?shop=chihuy1984`: `149` dòng mặc định, `min_stock=1`, `zero_or_less=0`.
- Chạy Chrome Excel thật cho shop chưa API `phambich2312` qua Chrome đang mở sẵn CDP port `9589`: Shopee gài bộ lọc `Tồn kho >= 1`, tải đủ `basic/sales/media` Excel.
- Ghép 3 file Excel `phambich2312`: giữ `76` sản phẩm / `137` phân loại còn tồn, bỏ `16` phân loại tồn `0`, sync lên OMS `127` phân loại qua 2 lô.
- Kiểm lại `GET /api/sync-variations?shop=phambich2312`: `129` dòng mặc định, `min_stock=2`, `zero_or_less=0`.
- Chạy Chrome Excel thật cho shop chưa API `khogiadungcona`: Shopee gài bộ lọc `Tồn kho >= 1`, tải đủ 3 file Excel, giữ `72` sản phẩm / `127` phân loại còn tồn, bỏ `24` phân loại tồn `0`, sync lên OMS `117` phân loại qua 2 lô.
- Kiểm lại `GET /api/sync-variations?shop=khogiadungcona`: `125` dòng mặc định, `min_stock=1`, `zero_or_less=0`.

##### Trạng thái phase

- `Đã xong`: lọc tồn `> 0` cho API Shopee/Lazada, Excel Shopee/Lazada/TikTok, ProductHub và Worker production.
- `Shop có API`: `chihuy1984` chạy qua API, không mở Chrome; dữ liệu hết tồn bị bỏ trước khi ghi bảng vận hành.
- `Shop không API`: `phambich2312`, `khogiadungcona`, `0909128999` dùng browser/import Excel có log; không gắn nhãn API. Đã kiểm thực tế 2 shop Shopee chưa API là `phambich2312`, `khogiadungcona` và TikTok `0909128999`.
- `Đã kiểm bổ sung`: TikTok `0909128999` đã sync thực tế, endpoint mặc định còn `148` dòng tồn `> 0`, dữ liệu tồn `0` chỉ xem lại khi gọi rõ `include_out_of_stock=1`.

#### 2026-05-08 - Shopee Go Live Review Mode

##### Việc đã làm

- Tạo trang production riêng `apps/fe/pages/shopee-review.html` để Shopee reviewer vào đúng màn chứng minh sản phẩm live, không phải tự mò trong dashboard chung.
- Thêm `apps/fe/js/reviews/shopee-review.js` đọc dữ liệu thật bằng các endpoint GET: capability shop, dashboard video, queue video và webhook/core.
- Thêm `apps/fe/css/reviews/shopee-review.css` mobile-first, bảng gọn, không tràn ngang trên desktop/mobile.
- Cập nhật `auth-guard.js` cho phép role `reviewer` vào `shopee-review.html` và `dashboard_video.html`, nhưng vẫn khóa mọi lệnh ghi.
- Cập nhật `login.js` để tài khoản role `reviewer` mặc định vào trang Shopee Review Mode sau khi đăng nhập.
- Đồng bộ lại tài khoản `shopee_reviewer` về role `reviewer`; không lưu mật khẩu trong repo/tài liệu.

##### Đã deploy và kiểm thực tế

- Frontend production cuối: `fc405663-6027-4c57-bbf7-066c3dfb070f`.
- API login production bằng `shopee_reviewer` trả `role=reviewer`.
- Reviewer gọi GET `/api/video/capabilities`, `/api/video/dashboard`, `/api/video/upload-queue` thành công.
- Reviewer gọi thử POST `/api/video/sync` bị chặn đúng `403`, xác nhận chế độ chỉ đọc hoạt động.
- Chrome production qua CDP mở `shopee-review.html`: hiển thị `8` thẻ trạng thái, `8` dòng bằng chứng, title tiếng Việt đúng.
- Desktop `1365px`: không tràn ngang, `scrollWidth=1350`.
- Mobile `390px`: không tràn ngang, widget tài khoản nổi không còn đè đầu trang, nút đăng xuất nằm trong thẻ reviewer.
- Reviewer mở được `dashboard_video.html` bằng quyền xem, không bị màn `Không có quyền truy cập`; trang tự gắn `readonlyRole=reviewer`.

##### Trạng thái phase

- `Đã xong`: trang review live cho Shopee Go Live, route quyền reviewer, kiểm chứng read-only trên API và UI production.
- `Bị khóa an toàn`: reviewer không thể sync/upload/sửa/xóa/gửi lệnh lên sàn; mọi POST/PUT/PATCH/DELETE tiếp tục bị chặn ở frontend và Worker.
- `Shop có API`: Shopee `chihuy1984` hiển thị Video API đã test quyền OK và cache thư viện video live.
- `Shop không API`: vẫn chỉ hiển thị theo luồng tham chiếu/manual/browser upload có log, không gắn nhãn đồng bộ API.

##### Nên điền lại form Shopee

- `Business Product URL`: `https://shophuyvan-analytics.nghiemchihuy.workers.dev/pages/shopee-review`
- `Live Test Username`: `shopee_reviewer`
- `Remarks`: dùng nội dung gợi ý trong chính trang Review Mode để Shopee biết reviewer chỉ đọc và có thể kiểm Dashboard, OMS, Product/SKU, Shopee Video.

#### 2026-05-08 - Kiểm luồng Chrome local đăng video shop chưa API

##### Việc đã làm

- Kiểm helper local `127.0.0.1:8765` đang chạy và route `/video-upload-preview` hoạt động.
- Tạo job test an toàn cho shop `chihuy2309` bằng chiến dịch đa shop vì shop này có catalog nhưng chưa sẵn sàng Shopee Video API.
- Gọi helper local cho job test `vup_627156f9-2c2b-4aac-a8df-39529240195b`; helper mở Chrome profile shop bằng debug port `9354`.
- Chrome mở tới Shopee Creator Center upload URL nhưng bị chuyển về màn đăng nhập Seller Center, nên job ghi đúng trạng thái `browser_login_required`.
- Sau khi người vận hành đăng nhập Seller Center trong Chrome local, tạo job test mới `vup_4ad4a9b0-bafc-4875-87ec-9014de155605` và gọi lại helper: file được tải từ R2 về máy, đưa lên Shopee Creator Center, tiêu đề được điền và job chuyển `browser_preview_ready`.
- Ô gắn sản phẩm chưa tự điền ở lần test này vì vùng thêm sản phẩm chưa hiện đúng input tìm kiếm khi script chạy; cần bổ sung bước tự mở modal sản phẩm trước khi điền item.
- Hủy job test sau khi kiểm để không lẫn dữ liệu vận hành.
- Sửa UI `dashboard_video`: sau khi tạo chiến dịch đa shop có shop chưa API, web mở sẵn tab helper trong cùng thao tác bấm nút và tự chạy job Chrome đầu tiên khi backend trả `queue_id`.

##### Đã deploy và kiểm thực tế

- Frontend production: `26a860f6-9392-40e6-8637-2090d116d92a`.
- `node --check apps/fe/js/video/video-dashboard.js` pass.
- Production asset `/js/video/video-dashboard.js` đã có `openBrowserVideoUpload`, `isProductionFrontend` và logic mở sẵn tab helper.
- Cửa sổ Chrome thật đã xuất hiện với tiêu đề `Đăng Nhập Ngay Vào Để Quản Lý Cửa Hàng Của Bạn | Kênh Người Bán Shopee Việt Nam`.
- Sau khi đăng nhập, Chrome thật ở URL `https://banhang.shopee.vn/creator-center/video-upload/upload`, body Shopee hiển thị file `vup_4ad4a9b0-bafc-4875-87ec-9014de155605.mp4`, `Tải thành công`, tiêu đề đã điền và các nút `Lưu bản nháp` / `Đăng` / `Xem trước`; không bấm đăng thật.

##### Trạng thái phase

- `Đã xong`: helper local mở được Chrome thật cho job shop chưa API; UI đã auto mở tab helper khi tạo chiến dịch có job Chrome.
- `Đang cần thao tác người vận hành`: profile shop `chihuy2309` cần đăng nhập/xác minh Seller Center trước, sau đó bấm lại `Mở Chrome` hoặc tạo job mới thì helper mới upload file và dừng ở preview.
- `?? ki?m sau ??ng nh?p`: helper chuy?n ???c t? `browser_upload_required` sang `browser_preview_ready`.
- `?? ki?m g?n s?n ph?m`: helper d?ng `product_name` t? catalog snapshot c?a ??ng shop, t? m? popup `Th?m s?n ph?m`, t?m s?n ph?m, tick d?ng kh?p, b?m `X?c nh?n`, tick ?i?u kho?n v? d?ng ? tr?ng th?i n?t `??ng` ?? b?t; job test `vup_90072cfd-0a62-476a-bf1b-35085c56212e` ?? h?y trong backend sau ki?m.
- `Bị khóa an toàn`: helper không bấm nút đăng thật; chỉ upload/điền nội dung và dừng ở preview.

#### 2026-05-07 - Tạo baseline checklist tổng thể

##### Việc đã làm

- Đã rà lại bộ chỉ mục local của `Shopee` và `Lazada` đã quét từ tài liệu gốc.
- Đã gom `805` endpoint thành các nhóm nghiệp vụ thật của OMS:
  - Order / reverse / finance
  - Product / SKU / stock
  - ADS
  - Video
  - Chat
  - Promotion
  - Payment
  - Review
  - Push / webhook
  - Logistics
  - Shop health
- Đã lưu checklist master tại:
  - `docs/features/marketplace-api.md`

##### Trạng thái baseline

- Product / SKU / stock: đã có core nền, đang làm dở
- ADS: đã có page riêng và guard preview, đang làm dở
- Video: Shopee đã có trung tâm video, Lazada media chưa làm
- Chat: đã tách API / không API, Lazada IM full chưa làm
- Order / reverse / finance: đang làm dở, cần ưu tiên hoàn tất
- Promotion / review / shop health / push coverage: chưa làm đủ

##### Việc bắt buộc từ các phase sau

- Mỗi lần hoàn tất một phase phải cập nhật lại file master checklist.
- Đồng thời thêm một mục mới vào file tiến độ này:
  - ngày
  - việc đã làm
  - phần nào đã xong
  - phần nào còn khóa
  - phần nào bị chặn bởi quyền/app

#### 2026-05-07 - chat core: dấu tiếng Việt, resolve sản phẩm đúng sàn/shop, guard AI tên sàn

##### Việc đã làm

- Sửa text lỗi dấu trong `Cài đặt chat`, nút automation, trạng thái guard và các nhãn chat hay nhìn thấy trên production.
- Tab `Sản phẩm` của chat hiện đúng `link sản phẩm` thật của shop đang chat, không chỉ hiện tên sản phẩm.
- `Lưu ý SP` đổi hướng core: không còn tin `related_product_url` như nguồn chuẩn. Khi chèn lưu ý hoặc gửi thẻ SP, frontend sẽ resolve lại sản phẩm theo `platform + shop + related_item_id / SKU / tên` từ catalog sản phẩm đã đồng bộ của đúng hội thoại.
- Nếu link advisory lệch `platform` hoặc lệch `shop`, OMS tự khóa link và không chèn/gửi bừa sang sàn khác.
- AI guard thêm chặn cứng `Shopee / Lazada / TikTok / Shop Huy Van` ở cả:
  - luật runtime `/api/chat/guard`
  - cấu hình `AI & Luật`
  - prompt AI backend

##### Đã deploy và kiểm thực tế

- Worker production: `e2675342-e67d-4878-8df6-8c54d64e1e39`
- Frontend production cuối: `3ab15853-ab3a-4bd6-93ef-c016b9f7b774`
- Reload production `chat-marketplace` bằng Chrome thật qua CDP `127.0.0.1:9333`, xác nhận đang dùng script `chat-fixes-20260507b`.
- Mở `Cài đặt chat > Lưu ý SP` ở hội thoại `Shopee · chihuy1984`, card matched advisory hiện:
  - link thật `shopee.vn/product/170044686/14677195925`
  - tên sản phẩm gửi kèm đúng
- Chạy `insertChatProductAdvisory(0)` trên production:
  - ô trả lời được chèn `Link sản phẩm gửi kèm: https://shopee.vn/product/170044686/14677195925`
  - không còn chỉ hiện tên sản phẩm
- Kiểm resolver production:
  - advisory matched `related_item_id=14677195925`
  - resolver map lại đúng `resolvedProductName=Gioăng Bồn Cầu Ngăn Mùi Hôi, Ngăn Côn Trùng – Linh Kiện Cực Cần Khi Lắp Bồn Cầu K168`
  - nếu giả lập đổi `platform=lazada` hoặc đổi cả `shop + shop_id` sang shop khác thì `chatSafeAdvisoryRelatedUrl` trả rỗng, link bị khóa
- Kiểm AI guard production:
  - content chứa `Shopee / Lazada / TikTok` bị `allowed=false`
  - content chứa `Shop Huy Van` cũng bị block

##### Trạng thái phase này

- `Đã xong`: sửa lỗi dấu phần chat, tách khu cài đặt chat, chèn link sản phẩm đúng sàn/shop, advisory resolve lại từ catalog đồng bộ, chặn cứng tên sàn/tên shop trong AI.
- `Đang làm dở`: `chat_identity_core`, `chat_conversation_aliases`, `AI auto-reply thật`.
- `Bị chặn bởi quyền/app`: Lazada IM vẫn đang chờ quyền app; chỉ khi được cấp quyền mới mở tiếp luồng Lazada IM chính thức.

##### Shop có API đang chạy thế nào

- Shopee có API: ưu tiên SellerChat/Webchat đang có trong hệ thống; gửi text và thẻ sản phẩm qua luồng API có guard.
- Lazada có API nhưng chưa đủ quyền IM: tạm giữ note console pending, chưa mở tiếp luồng IM thật.

##### Shop không có API đang fallback thế nào

- TikTok và các shop Shopee chưa có token chat còn sống: vẫn đi `Chrome fallback / manual reference`, chỉ quét ngoài hoặc mở sâu có kiểm soát; không gắn nhãn realtime API.

##### Vấn đề để mai tiếp tục

- Đưa resolver sản phẩm chat xuống core/backend chung để không chỉ FE dùng, tránh lệch giữa `Lưu ý SP`, `Gửi thẻ SP`, AI và automation.
- Hoàn thiện `chat_identity_core` và `chat_conversation_aliases`.
- Chỉ làm tiếp Lazada IM sau khi app được cấp đủ quyền IM chính thức.
  - shop không API đang fallback thế nào

#### 2026-05-07 - return_reverse_core Shopee/Lazada ledger

##### Việc đã làm

- Mở rộng `apps/worker-api/src/core/return-reverse-core.js` để chuẩn hóa Shopee Returns và Lazada Reverse/Return vào ledger chung `marketplace_return_reverse_ledger`.
- Bổ sung cột tương thích ngược `source_detail` và `source_updated_at`, thêm index lifecycle để dashboard/profit đọc nhanh hơn.
- Bổ sung API đọc ledger `/api/returns/ledger` và `/api/returns/summary`.
- Nâng route sync Shopee/Lazada để trả số dòng ledger, số hoàn đã chốt tài chính, số tiền hoàn và số đơn bị ảnh hưởng.
- Nối Profit Dashboard tab Hủy/Hoàn với ledger hoàn trả: có nút sync Shopee 24h, sync Lazada 30 ngày, tải ledger và ghi chú nguồn dữ liệu API/browser/import/manual.

##### Đã kiểm tra thực tế

- `node --check` đã pass cho core, route sync, route returns và `cancel.js`.
- Worker local `/api/returns/ledger?limit=2` trả `status=ok`.
- Worker production đã deploy version `58c7cfc9-dd70-4ddf-98ac-07c4630eff90`.
- Frontend production đã deploy version `f846807a-5fc9-43a0-9fc3-9c4980f21f25`.
- Production `/api/returns/ledger?limit=3` trả `status=ok`.
- Production Shopee safe sync 1 giờ: `shop_count=2`, `ok_count=2`, `fetched_returns=0`, không có warning.
- Production Lazada safe sync 1 ngày: `shop_count=1`, `ok_count=1`, `fetched_returns=0`, không có warning; route đã sửa để nhận đúng `days=1`.
- Production Chrome profile `ProductionAdminTest` sau khi admin đăng nhập đã mở thẳng `profit-dashboard#cancel`, không bị chuyển về login.
- UI tab Hủy/Hoàn: bấm `Tải ledger` gọi `/api/returns/ledger?from=2026-05-07&to=2026-05-07&limit=12` trả HTTP 200, `mode=return_reverse_ledger_summary`, `ledger_rows=0`.
- UI tab Hủy/Hoàn: bấm `Đồng bộ Shopee 24h` gọi `/api/returns/shopee/sync` trả HTTP 200, `fetched_returns=0`, `ledger_saved=0`, `warnings=0`.
- UI tab Hủy/Hoàn: bấm `Đồng bộ Lazada 30 ngày` gọi `/api/returns/lazada/sync` trả HTTP 200, `fetched_returns=0`, `ledger_saved=0`, `warnings=0`.
- UI tab Lãi ròng: bấm `Tải dữ liệu` gọi `/api/order-analytics?from=2026-05-07&to=2026-05-07&limit=120` trả HTTP 200 và hiển thị nguồn `Core tài chính`.

##### Trạng thái phase

- `Đã xong`: backend/core/API ledger Return/Reverse cho Shopee và Lazada, deploy Worker, deploy frontend, kiểm sync production ở chế độ an toàn, kiểm UI production sau đăng nhập.
- `Đang làm dở`: không còn mục UI mở trong `return_reverse_core`; phần payout/payment thật chuyển sang phase finance mở rộng.
- `Chưa làm`: đối soát payout/thuế đầy đủ theo statement chính thức của sàn.
- `Bị khóa an toàn`: không có lệnh ghi nguy hiểm lên sàn; phase này chỉ đọc/sync dữ liệu hoàn trả.
- `Bị chặn bởi quyền/app`: chưa gặp lỗi quyền trong safe sync; nếu shop mới thiếu quyền Returns/Reverse thì route sẽ ghi warning theo shop.

##### Shop có API

- Shopee có API: đọc Shopee Returns, chuẩn hóa vào ledger chung, chỉ `is_finance_closed=1` mới trừ vào phần hoàn tiền đã chốt.
- Lazada có API: đọc Lazada Reverse/Return, detail/history khi bật, chuẩn hóa vào ledger chung, chỉ trạng thái tài chính đã chốt mới trừ vào profit.

##### Shop không có API

- Không gắn nhãn API sync.
- Fallback theo `browser_sync`, `import_file_sync` hoặc `manual_reference`; dữ liệu phải có nguồn riêng để dashboard biết là tham chiếu, không phải dữ liệu Open Platform.

##### Bước tiếp theo

- Khi có đơn hoàn/trả thật phát sinh, lọc lại ngày có dữ liệu để xác nhận bảng ledger hiển thị dòng chi tiết và số hoàn đã chốt tài chính.
- Tiếp tục phase kế tiếp theo thứ tự: cấp/kiểm quyền Lazada Finance transaction detail; adapter đã nối vào `order_finance_core`.

#### 2026-05-07 - order_finance_core, marketplace_push_core, inventory_stock_core Lazada nâng cao

##### Việc đã làm

- Tạo `apps/worker-api/src/core/order-finance-core.js` để gom `order_analytics`, `order_fee_details`, `marketplace_return_reverse_ledger` và Ads snapshot vào một core tài chính đơn hàng.
- Nối API `/api/order-analytics/finance-core` và thêm snapshot D1 `marketplace_order_finance_daily_snapshots` cho báo cáo ngày/tháng.
- Tạo `apps/worker-api/src/core/marketplace-push-core.js` để phân nhóm push/webhook, coverage event và API đọc `/api/webhooks/events?core=1`.
- Mở rộng `apps/worker-api/src/core/inventory-stock-core.js` cho Lazada advanced stock: `stock_source_json`, `warehouse_stock`, `channel_stock`, `fbl_stock`, `stock_source_detail`.
- Nối API `/api/products/inventory-stock-core` và cho Lazada product sync lưu nguồn tồn nâng cao nếu API trả `multiWarehouseInventories`, `channelInventories` hoặc FBL stock.
- Nối ghi chú `Core tài chính` vào tab Lãi ròng để người vận hành thấy rõ dữ liệu đang đọc từ core.

##### Đã kiểm tra thực tế

- `node --check` đã pass cho các core/routes/frontend JS đã sửa.
- Worker local trả 200 cho:
  - `/api/order-analytics/finance-core`
  - `/api/webhooks/events?core=1`
  - `/api/products/inventory-stock-core`
- Worker production deploy version `3fec923a-2c1a-454a-93ea-7067d8299c66`.
- Frontend production deploy version `00172622-a208-456c-91bb-c82d26ee0ac8`.
- Production `/api/order-analytics/finance-core?limit=3` trả `status=ok`, `mode=order_finance_core`.
- Production rebuild order analytics 30 ngày trả `orders=1925`, `saved=1925`, snapshot tài chính D1 `saved=161`, không warning.
- Sau rebuild, `/api/order-analytics/finance-core?limit=3&days=30` đọc được `orders=1959`, `payment_api_orders=231`, `estimated_orders=1583`, `daily_snapshots=161`.
- Production `/api/webhooks/events?core=1&limit=3` trả `status=ok`, coverage `33` event, `14` đã xong, `11` đang làm dở, `8` chưa làm.
- Production `/api/products/inventory-stock-core?limit=3` trả `status=ok`.
- Production Lazada product sync giới hạn `limit=1` trả `fetched_products=1`, `synced_products=1`, `synced_variations=2`, không warning.
- Sau sync, Lazada inventory core đọc được `268` variation; hiện `advanced_stock_rows=0` vì payload production đang là `seller_quantity`, chưa có multiWarehouse/channel/FBL thực tế.
- Production `profit-dashboard.html` trả HTTP 200 và đã có cache bust `order-finance-core-20260507`.

##### Trạng thái phase

- `Đã xong`: `order_finance_core` route/snapshot, Lazada Finance adapter/route, `marketplace_push_core` route/coverage, `inventory_stock_core` Lazada advanced columns/route, deploy Worker, deploy frontend.
- `Đang làm dở`: push subscription đầy đủ; Lazada stock advanced cần payload thật có multiWarehouse/channel/FBL để xác nhận.
- `Chưa làm`: đăng ký push event đầy đủ trên Open Platform; dashboard UI riêng cho stock advanced nếu cần vận hành sâu; đối soát payout/statement theo kỳ.
- `Bị khóa an toàn`: chưa mở lệnh update stock/update price thật lên sàn; chỉ sync đọc dữ liệu và ghi D1.
- `Bị chặn bởi quyền/app`: Lazada `/finance/transaction/details/get` đã xác nhận bị chặn quyền app; chưa xác nhận subscription event push đầy đủ.

##### Shop có API

- Shop có API chạy được:
  - Shopee/Lazada return ledger đọc bằng API.
  - Order finance đọc từ `order_analytics`, fee/payment đã lưu và return ledger.
  - Push/webhook có core phân nhóm để sync order/product/label/chat theo event.
  - Lazada product API sync ghi tồn seller quantity và sẵn cột advanced nếu API trả thêm warehouse/channel/FBL.

##### Shop không có API

- Không nhận push chính thức và không gắn nhãn API sync.
- Fallback tiếp tục là `browser_sync`, `import_file_sync`, `manual_reference`; các màn hình phải hiện rõ đây là dữ liệu tham chiếu, không phải Open Platform.

##### Vấn đề để mai tiếp tục

- Cấp/kiểm quyền Lazada Finance cho `/finance/transaction/details/get`; adapter đã nối vào `order_finance_core` nhưng production app đang bị chặn quyền.
- Đăng ký/đối chiếu subscription event push còn thiếu cho Shopee và Lazada.
- Kiểm payload Lazada sản phẩm có shop nào trả `multiWarehouseInventories`, `channelInventories`, FBL stock; nếu không có thì ghi rõ bị chặn bởi quyền/app.
- Làm dashboard nhỏ cho stock advanced khi đã có payload thật, tránh chỉ xem qua API JSON.
- Khi có đơn hoàn/trả thật, lọc lại tab Hủy/Hoàn theo ngày có dữ liệu để kiểm hiển thị dòng ledger chi tiết và số hoàn đã trừ.

#### 2026-05-07 - Lazada Finance/LazPay adapter vào order_finance_core

##### Việc đã làm

- Thêm adapter Lazada Finance trong `apps/worker-api/src/routes/api-sync.js` cho:
  - `/finance/transaction/details/get`
  - `/finance/payout/status/get`
- Thêm route vận hành:
  - `GET/POST /api/income/lazada/transactions`
  - `POST /api/income/lazada/transactions/sync`
  - `GET/POST /api/income/lazada/payout-status`
- `transaction detail` khi app có quyền sẽ gom theo `order_no`, lưu vào `order_fee_details` với nguồn `lazada.finance.transaction.details.get`, rồi `rebuild_order_analytics` đọc lại vào `order_finance_core`.
- Cập nhật `order_finance_core` để đếm riêng `lazada_finance_orders`, đồng thời vẫn giữ `payment_api_orders` là tổng nguồn tiền thật từ Shopee Payment + Lazada Finance.
- Cập nhật tab Lãi ròng để ghi rõ nguồn Payment đang gồm Shopee Payment và Lazada Finance.

##### Đã kiểm tra thực tế

- `node --check` pass cho `api-sync.js`, `income.js`, `order-analytics.js`, `order-finance-core.js`, `order-analytics.js` frontend.
- Worker deploy version `643cd939-154b-4ed9-9aea-28ce4bca3ec6`.
- Frontend deploy version `06a252f2-8e06-4fce-9086-8997337d1fb4`.
- Production `GET /api/income/lazada/payout-status?date_from=2026-05-07&date_to=2026-05-07&shop_limit=5` trả HTTP 200, `ok_count=1`, `total_rows=0`, không warning.
- Production `POST /api/income/lazada/transactions/sync` trả HTTP 200 nhưng `ok_count=0`, warning shop `kinhdoanhonlinegiasoc@gmail.com`: `App does not have permission to access this api`.
- Production `POST /api/order-analytics/rebuild` với `platform=lazada`, `sync_payment=true` trả HTTP 200 và ghi warning quyền Lazada Finance thay vì tạo số fallback.
- UI production bằng profile admin `ProductionAdminTest`: tab Lãi ròng dùng script cache `lazada-finance-core-20260507`, bấm `Đồng bộ Payment + tính lại` trả HTTP 200, hiển thị nguồn `Shopee /api/v2/payment/get_income_detail và Lazada /finance/transaction/details/get`.

##### Trạng thái phase

- `Đã xong`: adapter/route Lazada Finance, nối nguồn vào `order_fee_details`, `order_analytics`, `order_finance_core`, deploy Worker/frontend, kiểm UI production.
- `Đang làm dở`: chưa có dòng transaction detail Lazada thật vì app chưa được cấp quyền endpoint finance transaction.
- `Chưa làm`: đối soát payout/statement theo kỳ và báo cáo thuế chính thức.
- `Bị khóa an toàn`: không ghi lệnh tài chính lên sàn; chỉ đọc Finance API và lưu snapshot nội bộ.
- `Bị chặn bởi quyền/app`: `/finance/transaction/details/get` đang bị chặn bởi quyền app; cần cấp quyền Lazada Finance/LazPay cho app đang dùng.

##### Shop có API

- Lazada có API: payout status gọi được bằng API, transaction detail đã có adapter nhưng app hiện chưa có quyền nên chưa ghi được số finance thật vào core.
- Shopee có API: vẫn chạy Shopee Payment như trước, không bị ảnh hưởng.

##### Shop không có API

- Không gắn nhãn Lazada Finance API.
- Fallback tiếp tục là `import_file_sync`, `browser_sync` hoặc `manual_reference`, và phải hiển thị là dữ liệu tham chiếu, không dùng để chốt thuế nếu chưa có statement chính thức.

##### Bước tiếp theo

- Cấp/kiểm quyền Lazada Finance cho endpoint `/finance/transaction/details/get`, sau đó chạy lại `POST /api/income/lazada/transactions/sync` theo ngày có đơn thật.
- Chuyển sang phase kế tiếp trong ưu tiên 1: `marketplace_push_core` đăng ký/đối chiếu subscription event đầy đủ cho Shopee và Lazada.

#### 2026-05-07 - marketplace_push_core subscription/callback probe

##### Việc đã làm

- Mở rộng `apps/worker-api/src/core/marketplace-push-core.js` với API subscription status cho từng event push.
- `GET /api/webhooks/events?core=1&subscriptions=1` đọc coverage + event đã nhận trong 30 ngày.
- `GET /api/webhooks/events?core=1&subscriptions=1&probe=1` gọi read-only Shopee `/api/v2/push/get_app_push_config` để đối chiếu callback, live push status, on/off event list theo từng partner app.
- Route webhook vẫn chỉ ghi nhận callback và phân nhóm event; chưa tự gửi lệnh ghi `set_app_push_config`.
- Lazada được tách rõ là cần verify callback + subscribe message type trong LazOP Message Service/console theo tài liệu Push Mechanism.

##### Đã kiểm tra thực tế

- `node --check` pass cho:
  - `apps/worker-api/src/core/marketplace-push-core.js`
  - `apps/worker-api/src/routes/marketplace-webhooks.js`
- `npx wrangler deploy --dry-run` pass.
- Worker production deploy version `f7a68f3f-3fd3-4bb3-84e5-c5a4066f2f59`.
- Production `/api/webhooks/events?core=1&subscriptions=1&limit=5` trả `status=ok`, `total_events=33`, `observed_recent=12`.
- Production `/api/webhooks/events?core=1&subscriptions=1&probe=1&limit=5` trả:
  - Shopee đọc được `2` app config.
  - Callback Shopee đang là `https://huyvan-worker-api.nghiemchihuy.workers.dev/api/webhooks/shopee`.
  - `live_push_status=Normal`, `api_probe_failed=0`.
  - `12` event đã nhận push thật trong 30 ngày.
  - `6` event Shopee đã bật đủ theo API.
  - `9` event Shopee bật một phần giữa các partner app.
  - `0` event Shopee đang tắt toàn bộ theo API.
  - `6` nhóm Lazada còn cần kiểm/subscription trong LazOP Message Service.
- Production callback test:
  - `GET /api/webhooks/shopee?challenge=codex-push-check` trả HTTP 200 và body challenge.
  - `GET /api/webhooks/lazada?challenge=codex-push-check` trả HTTP 200 và body challenge.
  - `HEAD /api/webhooks/shopee?challenge=codex-push-check-2` trả HTTP 200.
  - `HEAD /api/webhooks/lazada?challenge=codex-push-check-2` trả HTTP 200.

##### Trạng thái phase

- `Đã xong`: API subscription/callback status, Shopee push config probe read-only, deploy Worker, kiểm callback production.
- `Đang làm dở`: Shopee còn `9` event bật một phần vì có partner app bật, partner app khác tắt; cần quyết định shop dưới partner tắt có cần realtime không.
- `Chưa làm`: subscribe đủ Lazada Message Service cho order, reverse, product/stock, video/auth/review/IM; nối sâu hơn push product/return vào incremental sync theo từng payload thật.
- `Bị khóa an toàn`: chưa gọi `set_app_push_config`, chưa đổi cấu hình app push trên sàn.
- `Bị chặn bởi quyền/app`: Lazada subscription hiện phải thao tác trong LazOP Message Service/console; OMS chỉ xác nhận callback nhận 200.

##### Shop có API

- Shopee có API: OMS đã đọc được cấu hình Push chính thức, callback đúng, live push `Normal`; event đã nhận push thật được đánh dấu từ `marketplace_webhook_events`.
- Lazada có API: webhook endpoint sẵn sàng và callback trả 200; còn phải vào LazOP Message Service để verify/subscribe message type theo từng nhóm.

##### Shop không có API

- Không có push chính thức từ sàn.
- Fallback tiếp tục là `browser_sync`, `import_file_sync`, `manual_reference`; UI/route không được gắn nhãn realtime API cho shop này.

##### Vấn đề để mai tiếp tục

- Kiểm partner app Shopee `2032989`: các event order/stock/product/video/auth cũ đang off một phần; nếu shop dưới partner này cần realtime thì bật đồng nhất bằng `set_app_push_config` sau khi có preview payload và log.
- Vào LazOP Message Service/console subscribe các nhóm Lazada còn thiếu cho callback `/api/webhooks/lazada`.
- Sau khi Lazada có push thật, kiểm lại `/api/webhooks/events?core=1&subscriptions=1&probe=1` để số `observed_recent` tăng và nhóm Lazada không còn chỉ là console pending.
- Nối tiếp ưu tiên còn lại: `inventory_stock_core` bản Lazada nâng cao, kiểm payload `multiWarehouseInventories`, `channelInventories`, FBL stock thực tế.

#### 2026-05-07 - inventory_stock_core Lazada FBL/advanced probe

##### Việc đã làm

- Mở rộng `apps/worker-api/src/core/inventory-stock-core.js` để chuẩn hóa thêm nguồn Lazada FBL:
  - `store_stocks[].stocks.sellable.available` từ `/fbl/stocks/getV3`
  - `stocks[].channel_stocks[].quantity` từ `/fbl/channel_stocks/get`
  - merge vào `stock_source_json`, `warehouse_stock`, `channel_stock`, `fbl_stock`, `stock_source_detail`
- Mở rộng `apps/worker-api/src/routes/api-sync.js`:
  - `include_fbl_stock=1` khi sync Lazada product sẽ gọi read-only `/fbl/platform_products/get2`
  - nếu có fulfillment SKU thì gọi tiếp `/fbl/stocks/getV3`
  - channel stock giới hạn bằng `fbl_channel_limit` để tránh gọi quá nhiều request
- Giữ nguyên khóa an toàn: không gọi endpoint update tồn, không đẩy tồn thật lên sàn.

##### Đã kiểm tra thực tế

- `node --check` pass cho:
  - `apps/worker-api/src/core/inventory-stock-core.js`
  - `apps/worker-api/src/routes/api-sync.js`
- `npx wrangler deploy --dry-run` pass.
- Worker production deploy version `c7b31e8d-2338-4b9e-9b8d-af76da536603`.
- Production `POST /api/products/sync-api-products` với `platform=lazada`, `limit=2`, `include_out_of_stock=true`, `include_fbl_stock=true`, `fbl_limit=5`, `fbl_channel_limit=2`, `marketplace=LAZADA_VN` trả HTTP 200:
  - `fetched_products=2`
  - `synced_products=2`
  - `synced_variations=3`
  - `saved_product_knowledge=2`
  - `saved_product_catalog_snapshots=2`
  - FBL probe gọi được và không warning.
  - `seller_id=200166591213`
  - `platform_products=0`, `sku_rows=0`, `stock_rows=0`, `channel_rows=0`, `enriched_variations=0`
- Production `/api/products/inventory-stock-core?limit=5` trả:
  - `lazada_variations=268`
  - `advanced_stock_rows=0`
  - `warehouse_rows=0`
  - `channel_rows=0`
  - `fbl_rows=0`
  - sample vẫn là `stock_source_detail=seller_quantity`

##### Trạng thái phase

- `Đã xong`: core/cột/route tồn Lazada nâng cao, FBL read-only adapter/probe, deploy Worker, kiểm production.
- `Đang làm dở`: chưa có dòng advanced thật vì shop Lazada production không trả FBL/platform product binding và `/products/get` hiện vẫn là seller quantity.
- `Chưa làm`: dashboard riêng cho advanced stock nếu sau này có warehouse/channel/FBL payload thật.
- `Bị khóa an toàn`: mọi lệnh update stock/update price thật vẫn khóa; phase này chỉ đọc API và lưu snapshot.
- `Bị chặn bởi dữ liệu thực tế`: chưa có sản phẩm Lazada đang bind FBL/warehouse/channel để xác nhận dòng advanced khác `seller_quantity`.

##### Shop có API

- Lazada có API: sync sản phẩm vẫn chạy, đã có thêm probe FBL read-only. Nếu sau này shop có fulfillment SKU/FBL binding, dữ liệu sẽ được merge vào `inventory_stock_core`.
- Shopee có API: không bị ảnh hưởng trong phase này.

##### Shop không có API

- Không có nguồn tồn nâng cao từ sàn.
- Fallback là `manual_reference`, `import_file_sync` hoặc browser hỗ trợ có log; không gắn nhãn FBL/API advanced.

##### Vấn đề để mai tiếp tục

- Tạo hoặc tìm shop/sản phẩm Lazada có FBL/warehouse/channel binding thật, sau đó chạy lại `include_fbl_stock=1`.
- Nếu vẫn `platform_products=0`, ghi rõ đây là giới hạn dữ liệu shop hiện tại, không phải lỗi code.
- Mục ưu tiên tiếp theo sau nhóm dữ liệu sống còn: `promotion_tool_core` hoặc xử lý nốt Shopee/Lazada push subscription pending.

#### 2026-05-07 - promotion_tool_core API tổng hợp đa sàn

##### Việc đã làm

- Tạo `apps/worker-api/src/core/promotion-tool-core.js`.
- Nối API:
  - `GET /api/discounts/promotion-tool-core`
  - alias `GET /api/discounts/core`
- Core gom các nguồn hiện có:
  - `marketplace_discounts`
  - `marketplace_discount_items`
  - `marketplace_webhook_events` cho `item_promotion_push`, `promotion_update_push`
  - `marketplace_ads_campaign_snapshots`
  - `order_fee_details` voucher fields nếu có
  - `marketplace_product_knowledge.promotion_summary`
- Core phân tách rõ endpoint coverage:
  - Shopee Discount: đã có sync read-only + action guard.
  - Shopee Voucher, Bundle Deal, Add-On Deal, ShopFlashSale: đã map endpoint docs, chưa mở sync/ghi.
  - Lazada Seller Voucher, Free Shipping, Flexicombo, Early Bird: đã map endpoint docs, chưa mở sync/ghi.
- Giữ khóa an toàn: core mới chỉ đọc/tổng hợp, không tự tạo/sửa/kích hoạt/tắt khuyến mãi thật.

##### Đã kiểm tra thực tế

- `node --check` pass cho:
  - `apps/worker-api/src/core/promotion-tool-core.js`
  - `apps/worker-api/src/routes/discounts.js`
- `npx wrangler deploy --dry-run` pass.
- Worker production deploy version `44515f34-627c-4d02-b832-48cb70a84fd8`.
- Production `GET /api/discounts/promotion-tool-core?limit=5` trả:
  - `status=ok`
  - `mode=promotion_tool_core`
  - `endpointModules=9`
  - `done=1`
  - `pending=8`
  - `locked=8`
  - `apiActive=3`
  - `discounts=2`
  - `discountItems=357`
  - `activePromotions=2`
  - `pushTotal=3`
  - `adsOverlapRows=5`
- Production `GET /api/discounts/shopee/analysis?limit=5` trả:
  - `status=ok`
  - `discount_items=5`
  - `analysis_items=3`
  - `ads_campaigns=176`
  - Có dòng khuyến nghị `reduce_or_end_discount` cho SKU đang discount nhưng tồn thực tế bằng `0`.

##### Trạng thái phase

- `Đã xong`: `promotion_tool_core` API tổng hợp, endpoint coverage đa sàn, kết nối dữ liệu Shopee Discount cache/ADS/tồn, deploy Worker, kiểm production.
- `Đang làm dở`: chưa có UI riêng cho promo chồng ADS/tồn; Shopee Discount action vẫn cần guard như cũ.
- `Chưa làm`: Shopee Voucher/Bundle/Add-On/Flash Sale sync read-only; Lazada Voucher/Free Shipping/Flexicombo sync read-only; preview payload đa sàn trước khi apply thật.
- `Bị khóa an toàn`: toàn bộ thao tác tạo/sửa/kích hoạt/tắt khuyến mãi thật vẫn khóa nếu chưa có preview, quyền admin và log.
- `Bị chặn bởi quyền/app`: chưa probe quyền Lazada Promotion API và Shopee Voucher/Bundle/Add-On theo shop thật.

##### Shop có API

- Shopee có API: đã đọc được Discount cache và phân tích chồng ADS/tồn; các module promotion khác mới ở mức endpoint coverage.
- Lazada có API: mới có endpoint coverage theo docs, chưa gọi API promotion thật.

##### Shop không có API

- Không tạo/sửa khuyến mãi bằng Open Platform.
- Fallback là dữ liệu tham chiếu từ đơn/report/import/browser có log; không gắn nhãn API promotion.

##### Vấn đề để mai tiếp tục

- Nối read-only Shopee Voucher trước vì cùng nhóm Marketing và ít rủi ro hơn write.
- Sau đó nối Lazada Seller Voucher list để kiểm quyền app production.
- Làm UI nhỏ cho `promotion_tool_core`: SKU discount + đang chạy ADS + tồn thấp/cao.
- Chỉ mở thao tác apply thật sau khi có preview payload, kiểm lợi nhuận/tồn và log kết quả.

#### 2026-05-07 - Shopee Voucher read-only vào promotion_tool_core

##### Việc đã làm

- Mở rộng `apps/worker-api/src/routes/discounts.js`:
  - tạo bảng cache `marketplace_vouchers`
  - thêm route `POST /api/discounts/shopee/vouchers/sync`
  - alias `POST /api/discounts/vouchers/sync`
  - gọi read-only Shopee `/api/v2/voucher/get_voucher_list`
  - gọi detail read-only `/api/v2/voucher/get_voucher` theo `detail_limit`
- Mở rộng `apps/worker-api/src/core/promotion-tool-core.js`:
  - thêm summary `summary.shopee_vouchers`
  - đánh dấu module Shopee `Voucher` là `đã xong`
  - giữ `safe_status=write_locked` cho các endpoint tạo/sửa/xóa/kết thúc voucher thật.
- Chỉnh cache voucher: nếu sync `status=all` mà Shopee còn `has_more=true`, không đánh dấu toàn bộ cache cũ là stale vì lượt này mới kéo một phần.
- Chỉnh status voucher: khi Shopee không trả status riêng cho request `all`, OMS suy luận `expired/upcoming/ongoing` từ `start_time/end_time`.

##### Đã kiểm tra thực tế

- `node --check` pass cho:
  - `apps/worker-api/src/routes/discounts.js`
  - `apps/worker-api/src/core/promotion-tool-core.js`
- `npx wrangler deploy --dry-run` pass.
- Worker production deploy version cuối: `6356e995-851d-457b-b48d-7533f26b349c`.
- Production `POST /api/discounts/shopee/vouchers/sync` với `status=ongoing`, `page_limit=1`, `detail_limit=20`, `shop_limit=5` trả:
  - `status=ok`
  - `shop_count=2`
  - `ok_count=2`
  - `total_vouchers=0`
  - `detail_count=0`
  - không lỗi quyền/app.
- Production `POST /api/discounts/shopee/vouchers/sync` với `status=all`, `page_limit=1`, `detail_limit=5`, `shop_limit=5` trả:
  - `status=ok`
  - `shop_count=2`
  - `ok_count=2`
  - `total_vouchers=200`
  - `detail_count=10`
  - `saved_vouchers=210`
  - cả 2 shop đều `has_more=true`, nghĩa là mới cache trang đầu.
- Production `GET /api/discounts/promotion-tool-core?limit=5` trả:
  - `status=ok`
  - `endpointModules=9`
  - `done=2`
  - `pending=7`
  - `locked=8`
  - `shopeeVouchers=200`
  - `activeVouchers=0`
  - `voucherUsage=18319`
  - `itemBoundVouchers=4`
  - `voucherShops=2`
  - `voucherStatusRows=expired:200`
  - `adsOverlapRows=5`

##### Trạng thái phase

- `Đã xong`: Shopee Voucher read-only sync, cache D1, detail probe có giới hạn, summary trong `promotion_tool_core`, deploy Worker, kiểm production.
- `Đang làm dở`: mới cache trang đầu `status=all`; nếu cần đủ lịch sử voucher phải chạy batch nhiều trang theo `page_limit` cao hơn hoặc lịch cron riêng.
- `Chưa làm`: Shopee Bundle/Add-On/Flash Sale read-only; Lazada Seller Voucher/Free Shipping/Flexicombo read-only; UI promotion riêng.
- `Bị khóa an toàn`: tất cả endpoint tạo/sửa/xóa/kết thúc voucher thật vẫn khóa, chưa có route apply.
- `Bị chặn bởi quyền/app`: chưa thấy lỗi quyền với Shopee Voucher; Lazada Promotion API chưa probe production.

##### Shop có API

- Shopee có API: đọc được `Voucher` chính thức bằng Open Platform, lưu cache `marketplace_vouchers`, core tổng hợp được số voucher và usage.
- Lazada có API: chưa gọi Promotion API thật trong phase này.

##### Shop không có API

- Không có sync voucher bằng Open Platform.
- Fallback là dữ liệu tham chiếu từ đơn/report/import/browser có log; không gắn nhãn tạo/sửa voucher API.

##### Vấn đề để mai tiếp tục

- Chạy batch Shopee Voucher đủ trang cho `status=all` nếu cần lịch sử đầy đủ, vì production hiện cả 2 shop đều `has_more=true`.
- Nối Lazada Seller Voucher list để kiểm quyền app production.
- Nối Shopee Bundle/Add-On/Flash Sale ở chế độ read-only trước khi nghĩ tới apply thật.
- Làm UI nhỏ cho `promotion_tool_core`: SKU discount/voucher + đang chạy ADS + tồn thấp/cao.

#### 2026-05-07 - Lazada Seller Voucher read-only vào promotion_tool_core

##### Việc đã làm

- Export helper `callLazadaWithShop` từ `apps/worker-api/src/routes/api-sync.js` để dùng lại luồng ký request, refresh token và thông báo lỗi quyền/token đã có.
- Mở rộng `apps/worker-api/src/routes/discounts.js`:
  - thêm route `POST /api/discounts/lazada/vouchers/sync`
  - gọi read-only Lazada `/promotion/vouchers/get`
  - gọi detail read-only `/promotion/voucher/get`
  - gọi selected product read-only `/promotion/voucher/products/get` theo giới hạn `product_page_limit`
  - lưu chung vào `marketplace_vouchers` với `platform=lazada`
- Mở rộng `apps/worker-api/src/core/promotion-tool-core.js`:
  - thêm summary `summary.lazada_vouchers`
  - tách summary Shopee/Lazada theo `platform`
  - đánh dấu module Lazada `Seller Voucher API` là `đã xong`
  - giữ `safe_status=write_locked` cho endpoint tạo/sửa/kích hoạt/tắt voucher thật.

##### Đã kiểm tra thực tế

- `node --check` pass cho:
  - `apps/worker-api/src/routes/discounts.js`
  - `apps/worker-api/src/core/promotion-tool-core.js`
  - `apps/worker-api/src/routes/api-sync.js`
- `npx wrangler deploy --dry-run` pass.
- Worker production deploy version: `f5971996-afc1-4504-8c92-0ccc189bf16f`.
- Production `POST /api/discounts/lazada/vouchers/sync` với `status=all`, `page_limit=1`, `detail_limit=5`, `product_page_limit=1`, `shop_limit=5` trả:
  - `status=ok`
  - `shop_count=1`
  - `ok_count=1`
  - `total_vouchers=42`
  - `detail_count=5`
  - `product_rows=4`
  - `saved_vouchers=47`
  - shop `kinhdoanhonlinegiasoc@gmail.com` không lỗi quyền/app.
- Production `GET /api/discounts/promotion-tool-core?limit=5` trả:
  - `status=ok`
  - `endpointModules=9`
  - `done=3`
  - `pending=6`
  - `locked=8`
  - `shopeeVouchers=200`
  - `lazadaVouchers=42`
  - `lazadaActiveVouchers=0`
  - `lazadaVoucherUsage=22017`
  - `lazadaItemBoundVouchers=3`
  - `lazadaVoucherShops=1`
  - `lazadaVoucherStatus=expired:42`
- Sau deploy cuối, chạy lại Production `POST /api/discounts/shopee/vouchers/sync` với `status=all`, `page_limit=1`, `detail_limit=2`, `shop_limit=5` trả `status=ok`, `shop_count=2`, `ok_count=2`, `total_vouchers=200`, `detail_count=4`, `saved_vouchers=204`, `has_more_shops=2`.
- Production `GET /api/discounts/promotion-tool-core?limit=5` sau lượt kiểm cuối trả `done=3`, `pending=6`, `locked=8`, `shopeeVouchers=200`, `lazadaVouchers=42`, `adsOverlapRows=5`.

##### Trạng thái phase

- `Đã xong`: Lazada Seller Voucher read-only sync, detail/product probe có giới hạn, cache D1, summary trong `promotion_tool_core`, deploy Worker, kiểm production.
- `Đang làm dở`: chưa có UI promotion riêng; chưa nối Free Shipping/Flexicombo.
- `Chưa làm`: Lazada Free Shipping/Flexicombo read-only; Shopee Bundle/Add-On/Flash Sale read-only; UI promotion chồng ADS/tồn.
- `Bị khóa an toàn`: tất cả thao tác tạo/sửa/kích hoạt/tắt voucher Lazada thật vẫn khóa, chưa có route apply.
- `Bị chặn bởi quyền/app`: chưa thấy lỗi quyền với Lazada Seller Voucher; các module Lazada Promotion khác chưa probe.

##### Shop có API

- Lazada có API: đọc được Seller Voucher chính thức, cache `marketplace_vouchers`, core tổng hợp được số voucher và selected products.
- Shopee có API: vẫn giữ kết quả Discount + Voucher read-only từ phase trước.

##### Shop không có API

- Không có sync Lazada Voucher bằng Open Platform.
- Fallback là dữ liệu tham chiếu từ đơn/report/import/browser có log; không gắn nhãn tạo/sửa voucher API.

##### Vấn đề để mai tiếp tục

- Nối Lazada Free Shipping API read-only để kiểm quyền và vùng/đơn vị vận chuyển.
- Nối Lazada Flexicombo API read-only để chuẩn bị mô phỏng combo theo SKU.
- Nối Shopee Bundle/Add-On/Flash Sale read-only.
- Làm UI nhỏ cho `promotion_tool_core`: SKU discount/voucher + đang chạy ADS + tồn thấp/cao.
- Khi cần đủ lịch sử Shopee Voucher, chạy batch nhiều trang vì 2 shop Shopee đang `has_more=true`.

#### 2026-05-07 - Promotion read-only batch và UI khuyến mãi sàn

##### Việc đã làm

- Mở rộng `apps/worker-api/src/routes/discounts.js`:
  - thêm cache chung `marketplace_promotion_programs`
  - thêm cache item/SKU `marketplace_promotion_items`
  - thêm route `POST /api/discounts/shopee/promotions/sync`
  - thêm route `POST /api/discounts/lazada/promotions/sync`
  - Shopee đọc read-only `Bundle Deal`, `Add-On Deal`, `ShopFlashSale`
  - Lazada đọc read-only `Free Shipping API`, `Flexicombo API`
- Mở rộng `apps/worker-api/src/core/promotion-tool-core.js`:
  - thêm summary `summary.shopee_programs`
  - thêm summary `summary.lazada_programs`
  - đánh dấu 8/9 module endpoint promotion là `đã xong`
  - giữ `safe_status=write_locked` cho toàn bộ thao tác ghi thật.
- Mở rộng ADS page:
  - thêm panel `Khuyến mãi sàn` trong `apps/fe/pages/ads.html`
  - thêm `loadPromotionCore()` và `syncPromotionCoreCache()` trong `apps/fe/js/dashboard/ads.js`
  - UI hiển thị voucher, bundle/add-on/flash, freeship/flexicombo và SKU đang giảm giá + ADS + tồn.
- Batch Shopee Voucher đủ trang cho 2 shop đang có API:
  - `chihuy2309`: `299` voucher, `3` trang, `has_more=false`
  - `chihuy1984`: `422` voucher, `5` trang, `has_more=false`
  - tổng cache Shopee Voucher sau batch: `721`

##### Đã kiểm tra thực tế

- `node --check` pass cho:
  - `apps/worker-api/src/routes/discounts.js`
  - `apps/worker-api/src/core/promotion-tool-core.js`
  - `apps/worker-api/src/routes/api-sync.js`
  - `apps/fe/js/dashboard/ads.js`
- Worker API:
  - `npx wrangler deploy --dry-run` pass
  - deploy production version `0ecdd335-f3b9-4072-972a-ec44554c9f2f`
- Frontend/static:
  - `npx wrangler deploy --dry-run` pass
  - deploy production version `aaccd777-c6be-44e5-86c2-28f37d6c95be`
- Production `POST /api/discounts/shopee/promotions/sync`:
  - chạy batch theo module/shop để tránh giới hạn subrequest của Worker
  - cache cuối sau UI read-only: `309` chương trình Shopee và `328` dòng item/SKU
  - module hiện có:
    - `add_on_deal`: `155` chương trình
    - `bundle_deal`: `54` chương trình
    - `shop_flash_sale`: `100` chương trình
- Production `POST /api/discounts/lazada/promotions/sync`:
  - `free_shipping`: `2` chương trình
  - `flexicombo`: endpoint gọi thành công nhưng hiện `0` chương trình production
- Production `GET /api/discounts/promotion-tool-core?limit=5` sau kiểm cuối trả:
  - `status=ok`
  - `total_modules=9`
  - `done=8`
  - `pending=1`
  - `locked=8`
  - `shopeeVouchers=721`
  - `lazadaVouchers=42`
  - `shopeePrograms=309`
  - `shopeeProgramItems=328`
  - `lazadaPrograms=2`
  - `lazadaProgramItems=0`
  - `adsOverlapRows=5`
- UI production bằng Chrome profile kiểm thử:
  - đăng nhập admin thành công, mở `ADS quảng cáo`
  - panel `Khuyến mãi sàn` hiển thị `8/9 module đã nối · 8 module khóa ghi thật`
  - desktop không tràn ngang, có `4` KPI, `4` card module và `12` dòng SKU rủi ro
  - mobile width `390px` không tràn ngang, vẫn thấy nút `Tải core khuyến mãi` và `Cập nhật cache read-only`
  - bấm luồng thật `Cập nhật cache read-only` trên UI, chạy khoảng `29s`, không có lỗi hiển thị.

##### Trạng thái phase

- `Đã xong`: Shopee Voucher đủ trang, Shopee Bundle/Add-On/Flash Sale read-only, Lazada Free Shipping/Flexicombo read-only, UI khuyến mãi sàn trên ADS, deploy Worker + frontend, kiểm production bằng API và browser.
- `Đang làm dở`: Shopee Add-On/Flash Sale vẫn có khả năng còn nhiều trang lịch sử hơn cache UI; cần batch sâu hoặc cron riêng nếu muốn đủ toàn bộ lịch sử. Lazada Flexicombo endpoint ổn nhưng chưa có dữ liệu thật trong shop production.
- `Chưa làm`: Lazada Early Bird Price API, UI chi tiết theo từng chương trình, preview payload ghi thật đa sàn, cron batch sâu tự động.
- `Bị khóa an toàn`: tạo/sửa/kích hoạt/tắt voucher, bundle, add-on, flash sale, freeshipping, flexicombo thật vẫn khóa.
- `Bị chặn bởi quyền/app`: chưa thấy lỗi quyền với Shopee Voucher/Bundle/Add-On/Flash và Lazada Voucher/Free Shipping/Flexicombo trong lượt production này; Lazada Finance transaction detail ở phase khác vẫn còn lỗi quyền app.

##### Shop có API

- Shopee có API: đồng bộ được Discount, Voucher, Bundle Deal, Add-On Deal, ShopFlashSale bằng Open Platform, lưu cache D1 và đọc lại trong `promotion_tool_core`.
- Lazada có API: đồng bộ được Seller Voucher, Free Shipping, Flexicombo read-only; Flexicombo hiện chưa có chương trình production để hiển thị item.

##### Shop không có API

- Không gọi Open Platform để đồng bộ hoặc tạo/sửa promotion.
- Fallback là dữ liệu tham chiếu từ đơn hàng, report import hoặc browser hỗ trợ có log; UI không gắn nhãn “đồng bộ API” cho shop chưa có API.

##### Vấn đề để mai tiếp tục

- Làm cron/batch sâu cho Shopee Voucher và Promotion Program theo từng shop/module để không phải bấm tay.
- Làm UI chi tiết drilldown từng voucher/program: chương trình, SKU, tồn, ADS, doanh thu và trạng thái.
- Làm preview payload ghi thật cho promotion nhưng vẫn khóa nút apply cho tới khi có quyền admin, rule lợi nhuận/tồn và log rollback.
- Nối hoặc xác nhận Lazada Early Bird Price API; do đây là endpoint ghi giá thật nên hiện vẫn khóa.
- Chuẩn hóa rule giá theo tồn kho thành core đa sàn, không chỉ nằm trong Shopee Discount/OMS.

#### 2026-05-07 - ADS page con, promotion drilldown và preview khóa apply

##### Việc đã làm

- Chia `apps/fe/pages/ads.html` thành các page con `Tổng quan / Guard ADS / TopPicks / Discount / Khuyến mãi sàn` để không phải kéo một trang ADS quá dài.
- Thêm UI `Khuyến mãi sàn`: lọc voucher/program theo sàn, module, trạng thái; mở chi tiết chương trình; xem item/SKU trong cache; dựng preview rule giá theo tồn kho nhưng vẫn khóa apply thật.
- Thêm `apps/worker-api/src/core/promotion-stock-price-rule-core.js` để chuẩn hóa rule giá theo tồn kho dùng chung: tồn dưới 10, tồn dưới 100, tồn từ 100 trở lên.
- Mở rộng `apps/worker-api/src/routes/discounts.js` với các route list/detail/voucher, batch sâu và preview action:
  - `GET/POST /api/discounts/promotion-cache/batch`
  - `GET/POST /api/discounts/promotions/deep-sync`
  - `GET/POST /api/discounts/promotion-programs`
  - `GET/POST /api/discounts/promotion-program-detail`
  - `GET/POST /api/discounts/promotion-vouchers`
  - `POST /api/discounts/promotions/preview-action`
  - `POST /api/discounts/promotion-action/preview`
- Thêm cron lát cắt trong Worker để chạy cache promotion sâu dần theo từng shop/module, tránh chạy một lượt lớn vượt quota subrequest.
- Sửa lỗi nhỏ trong lưu discount: fallback `vouchers?.[0]` được đổi đúng sang `discounts?.[0]`.

##### Đã kiểm tra thực tế

- `node --check` pass cho:
  - `apps/worker-api/src/routes/discounts.js`
  - `apps/worker-api/src/core/promotion-stock-price-rule-core.js`
  - `apps/worker-api/src/index.js`
  - `apps/fe/js/dashboard/ads.js`
- Worker API:
  - `npx wrangler deploy --dry-run` pass
  - deploy production version `2fbc29dd-77b1-4792-8b23-402f717b2aea`
- Frontend/static:
  - `npx wrangler deploy --dry-run` pass
  - deploy production version cuối `971ffae1-ac5d-47a8-95b4-dda0da68bbdf`
- Production API `GET /api/discounts/promotion-tool-core?limit=5` trả:
  - `status=ok`
  - `total_modules=9`
  - `done=8`
  - `pending=1`
  - `locked=8`
  - `shopeePrograms=309`
  - `shopeeProgramItems=328`
  - `lazadaPrograms=2`
  - `shopeeVouchers=721`
  - `lazadaVouchers=42`
- Production API `GET /api/discounts/promotion-programs?platform=shopee&module=bundle_deal&limit=3` trả `3` dòng; dòng đầu shop `chihuy1984`, program `378212903895303`, `cached_items=5`.
- Production API `POST /api/discounts/promotion-cache/batch` với `task=lazada_flexicombo`, `max_jobs=1`, `shop_limit=1` trả `status=ok`, `selected_jobs=1`, `available_jobs=1`.
- Production API `POST /api/discounts/promotions/preview-action`:
  - với Shopee Bundle trả `status=ok`, `apply_locked=true`, `sent_to_platform=false`, payload generic có `target_promotion_price`.
  - với Lazada Early Bird trả preview endpoint `/activity/early/bird/create` và `/activity/early/bird/addSkus`, vẫn `apply_locked=true`.
- UI production bằng Chrome profile thật:
  - trang ADS nạp đúng `ads.js?v=ads-subpages-20260507`;
  - tab con `Khuyến mãi sàn` active;
  - chỉ panel `promotionCorePanel` hiển thị, các panel overview/guard/top-picks/discount bị ẩn;
  - danh sách Shopee Bundle hiển thị `54` dòng;
  - mở chi tiết chương trình đầu có `5` item;
  - preview giá theo tồn trả `Đã khóa apply thật`, `status=ok`, `sent_to_platform=false`;
  - mobile width `390px` có `scrollWidth=390`, không tràn ngang, không có console error.

##### Trạng thái phase

- `Đã xong`: page con ADS, drilldown voucher/program, route list/detail/voucher, batch sâu thủ công, cron lát cắt, core preview giá theo tồn kho, deploy Worker + frontend, kiểm production bằng API và browser.
- `Đang làm dở`: cache sâu toàn bộ lịch sử promotion sẽ tiếp tục đầy dần theo cron; một số item Bundle/Add-On/Flash Sale đang thiếu giá gốc/giá KM từ API/cache nên chưa dùng để tính lợi nhuận chính xác.
- `Chưa làm`: apply thật lên sàn, rollback, quy trình duyệt admin trước khi đẩy giá/promotion thật.
- `Bị khóa an toàn`: tạo/sửa/kích hoạt/tắt voucher, bundle, add-on, flash sale, freeshipping, flexicombo và Early Bird thật.
- `Bị chặn bởi quyền/app`: chưa phát sinh lỗi quyền mới trong phase này; Lazada Early Bird vẫn được coi là endpoint ghi giá nên chỉ preview khóa, chưa apply.

##### Shop có API

- Shopee có API: đọc được Discount, Voucher, Bundle Deal, Add-On Deal, ShopFlashSale; UI đọc cache chương trình/item và dựng payload preview khóa.
- Lazada có API: đọc được Seller Voucher, Free Shipping, Flexicombo; Early Bird mới dựng preview endpoint ghi giá và khóa apply.

##### Shop không có API

- Không gọi Open Platform để đồng bộ hoặc tạo/sửa promotion.
- Fallback là dữ liệu tham chiếu từ đơn hàng, report import hoặc browser hỗ trợ có log; UI không gắn nhãn “đồng bộ API” cho shop chưa có API.

##### Vấn đề để tiếp tục

- Làm hàng đợi duyệt apply thật: preview, kiểm tồn/lãi, quyền admin, log request/response, rollback.
- Làm sạch/mapping giá cho item promotion đang có `promotion_price/original_price=0`.
- Bổ sung màn hình chi tiết theo SKU để so sánh promotion + ADS + tồn + doanh thu trước khi mở apply.
- Xác nhận Lazada Early Bird có nên đưa vào vận hành hay chỉ giữ cảnh báo vì đây là endpoint ghi giá thật.

#### 2026-05-07 - Promotion queue apply, SKU detail và làm sạch giá 0đ

##### Việc đã làm

- Thêm route làm sạch cache promotion:
  - `POST /api/discounts/promotion-items/repair-prices`
  - alias `POST /api/discounts/promotions/repair-price-gaps`
  - chỉ cập nhật D1 nội bộ từ `product_variations`, không gửi giá/tồn lên sàn.
- Thêm route chi tiết SKU:
  - `GET /api/discounts/promotion-sku-detail`
  - trả cùng lúc promotion item, tồn/giá từ `product_variations`, ADS 30 ngày, đơn/doanh thu 30 ngày, giá vốn và kiểm lãi.
- Thêm hàng đợi duyệt apply promotion:
  - `POST /api/discounts/promotions/queue-apply`
  - `GET /api/discounts/promotions/apply-queue`
  - `POST /api/discounts/promotions/apply-queue/decide`
  - yêu cầu tài khoản `admin` khi tạo/duyệt queue.
  - mỗi queue lưu `payload`, `preview_response`, `risk_summary`, `rollback_payload`, `created_by`, `status`, `sent_to_platform=false`.
- Cập nhật UI `Khuyến mãi sàn`:
  - nút `Làm sạch giá 0đ`;
  - nút `Chi tiết SKU`;
  - nút `Đưa vào hàng đợi duyệt`;
  - box `Hàng đợi duyệt`;
  - banner Lazada Early Bird preview-only.
- Chốt Lazada Early Bird Price API là `preview_only_locked`: có dựng preview endpoint `/activity/early/bird/create` và `/activity/early/bird/addSkus`, nhưng không mở vận hành apply thật.

##### Đã kiểm tra thực tế

- `node --check` pass cho:
  - `apps/worker-api/src/routes/discounts.js`
  - `apps/worker-api/src/core/promotion-tool-core.js`
  - `apps/fe/js/dashboard/ads.js`
- Worker API:
  - dry-run pass
  - deploy production version cuối `17238ac8-f0c2-4dfc-a2a0-0f998777a2f7`
- Frontend/static:
  - dry-run pass
  - deploy production version `d8fa365c-7872-429c-8f9c-4f0adb06a149`
- Production `POST /api/discounts/promotion-items/repair-prices` với Shopee Bundle:
  - `scanned=8`
  - `matched=5`
  - `updated=5`
  - `partial=2`
  - `missed=3`
- Production `GET /api/discounts/promotion-sku-detail` cho item `13360862373`:
  - SKU `DAUVOIXITINOXK125`
  - giá gốc `99.000`
  - giá KM `69.000`
  - tồn `77`
  - giá vốn `28.500`
  - đơn 30 ngày `1`
  - doanh thu 30 ngày `69.000`
  - đủ điều kiện queue khi giá mục tiêu `79.000`
- Production UI bằng Chrome profile admin:
  - ADS nạp đúng `ads.js?v=ads-apply-queue-20260507`
  - tab `Khuyến mãi sàn` active
  - Shopee Bundle có `54` dòng
  - mở chương trình có `5` item
  - item thiếu mapping được đưa vào queue trạng thái `needs_data`
  - item `13360862373` được preview giá theo tồn: target `79.000`, `apply_locked=true`, `sent_to_platform=false`
  - đưa vào hàng đợi thành công với `status=queued`, `cost=28.500`, `sent=false`
  - mobile width `390px` không tràn ngang, không có console error
- Production `GET /api/discounts/promotion-tool-core?limit=5` sau chốt Early Bird:
  - `total_modules=9`
  - `done=8`
  - `pending=0`
  - `locked=8`
  - Early Bird: `core_status=bị khóa an toàn`, `safe_status=preview_only_locked`

##### Trạng thái phase

- `Đã xong`: làm sạch cache giá 0đ, chi tiết SKU theo promotion + ADS + tồn + doanh thu + giá vốn, hàng đợi duyệt apply, rollback payload, Early Bird preview-only, deploy và kiểm production.
- `Đang làm dở`: vẫn còn item promotion chưa map được sang `product_variations`; các dòng này đi queue trạng thái `needs_data`.
- `Chưa làm`: adapter gửi thật lên từng endpoint promotion sau khi queue được duyệt; màn hình approve/reject nhiều dòng.
- `Bị khóa an toàn`: mọi queue hiện vẫn `sent_to_platform=false`; chưa có nút gửi thật lên sàn trong UI.
- `Bị chặn bởi quyền/app`: không phát sinh lỗi quyền mới; Early Bird bị khóa do chính sách an toàn, không phải do thiếu quyền app.

##### Shop có API

- Shopee có API: có thể đọc cache promotion, map SKU/tồn/giá, kiểm lãi, đưa payload preview vào hàng đợi admin.
- Lazada có API: Seller Voucher/Free Shipping/Flexicombo vẫn read-only; Early Bird chỉ preview endpoint ghi giá và khóa apply.

##### Shop không có API

- Không gọi Open Platform và không tạo queue “đồng bộ API”.
- Fallback tiếp tục là dữ liệu tham chiếu từ đơn/report/import/browser có log; nếu thiếu mapping thì trạng thái là `needs_data`.

##### Vấn đề để tiếp tục

- Viết adapter gửi thật theo từng module sau khi queue đã được duyệt, bắt đầu từ Shopee Discount vì đã có action guard cũ.
- Làm màn hình quản trị hàng đợi nâng cao: approve/reject/request data, lọc theo trạng thái và shop.
- Bổ sung mapping SKU cho các item còn `missed` khi repair.

#### 2026-05-07 - marketplace_push_core queue sync incremental OMS

##### Việc đã làm

- Thêm bảng core `marketplace_push_sync_queue` để lưu hàng đợi sync incremental từ webhook Shopee/Lazada.
- Mở rộng webhook handler để phân loại event vào các nhóm hành động:
  - `sync_order`
  - `sync_return_order`
  - `sync_order_label`
  - `sync_products`
  - `record_chat_signal`
  - `log_only`
- Thêm API vận hành:
  - `GET /api/webhooks/sync-queue`
  - `POST /api/webhooks/sync-queue`
- Cron 5 phút đã nối chạy lát cắt nhỏ `max_jobs=1` để retry queue mà không làm callback chậm hoặc vượt quota Worker.
- `GET /api/webhooks/events?core=1` đã trả thêm summary `sync_queue`.
- OMS Dashboard / Trung tâm API đã có khu `Hàng đợi push incremental`, metric `Đang chờ / Đã xử lý / Lỗi cần retry / Chỉ ghi log` và nút `Chạy hàng đợi push`.

##### Đã kiểm tra thực tế

- `node --check` pass cho:
  - `apps/worker-api/src/core/marketplace-push-core.js`
  - `apps/worker-api/src/routes/marketplace-webhooks.js`
  - `apps/worker-api/src/routes/api-modules.js`
  - `apps/worker-api/src/index.js`
  - `apps/fe/js/modules/oms-api-advanced.js`
  - `apps/fe/js/oms-dashboard/oms-main.js`
- Worker dry-run pass, deploy production version `cfb6f63e-d293-4a1c-8b7e-d1a2ac8c33e7`.
- Frontend dry-run pass, deploy production version `5e5ab060-33f4-4dfb-a9d3-f82fb7acfa25`.
- Production callback verify:
  - `GET /api/webhooks/shopee?challenge=codex-push-queue-check` trả đúng challenge.
  - `GET /api/webhooks/lazada?challenge=codex-push-queue-check` trả đúng challenge.
- Production queue API:
  - `GET /api/webhooks/sync-queue?limit=5` tạo/đọc queue thành công.
  - Webhook Shopee chat test an toàn tạo queue `webchat_push`, shop `chihuy2309`, action `record_chat_signal`.
  - `POST /api/webhooks/sync-queue` chạy queue thành công: `selected_jobs=1`, `done=1`, `failed=0`.
  - Sau khi chạy, queue summary: `queued=0`, `done=1`, `failed=0`.
- Production API module:
  - `GET /api/advanced/modules?limit=5` có workspace `push_incremental`.
  - `POST /api/advanced/modules/actions` với `action=drain_push_queue` trả `status=ok`.
- Production UI bằng Chrome profile admin:
  - mở `oms-dashboard.html?verify=push-queue-20260507#api-advanced`
  - modal `Trung tâm API` mở được, không bị chuyển login
  - khu `Hàng đợi push incremental` hiển thị `Đang chờ 0`, `Đã xử lý 1`, `Lỗi cần retry 0`
  - bấm nút `Chạy hàng đợi push` trả toast `Đã chạy hàng đợi push incremental.`
  - mobile width `390px` không tràn ngang (`overflowX=0`)

##### Trạng thái phase

- `Đã xong`: queue sync incremental OMS cho push/webhook, route đọc/chạy queue, cron lát cắt nhỏ, UI Trung tâm API, deploy Worker/frontend và kiểm production.
- `Đang làm dở`: subscription event đầy đủ vẫn chưa tự bật; return/product/label push sẽ được xử lý dần theo queue khi sàn đẩy event thật.
- `Chưa làm`: bật đồng nhất Shopee push giữa các partner app và subscribe đủ Lazada Message Service trong console.
- `Bị khóa an toàn`: chưa gọi Shopee `set_app_push_config`, chưa tự subscribe Lazada Message Service, không có lệnh ghi cấu hình push lên sàn.
- `Bị chặn bởi quyền/app`: Lazada push vẫn cần kiểm trong LazOP Message Service/console; Shopee còn event bật một phần theo partner app.

##### Shop có API

- Shopee/Lazada có API: khi nhận push, OMS ghi event và queue sync incremental; queue chỉ gọi API đọc/sync lại đơn, hoàn/trả, label, sản phẩm hoặc chat.
- Queue có retry và trạng thái rõ `queued / processing / done / failed / skipped / log_only`.

##### Shop không có API

- Không có push chính thức từ sàn và không gắn nhãn realtime API.
- Fallback tiếp tục là `browser_sync`, `import_file_sync`, `manual_reference` có log.

##### Vấn đề để tiếp tục

- Đối chiếu/bật đủ Shopee Push event giữa các partner app nếu các shop dưới partner đó cần realtime.
- Vào LazOP Message Service subscribe đủ nhóm order/reverse/product/stock/video/auth/review/IM cho callback `/api/webhooks/lazada`.
- Sau khi có nhiều event thật trong queue, bổ sung bộ lọc UI theo `platform/shop/status/event_group`.

#### 2026-05-07 - review_core đọc-only Shopee/Lazada và UI Trung tâm API

##### Việc đã làm

- Thêm `apps/worker-api/src/core/review-core.js` để chuẩn hóa review Shopee/Lazada vào bảng `marketplace_product_reviews`, tính tổng review, review xấu, review cần trả lời, review có media và rủi ro trùng ADS.
- Thêm bảng log `marketplace_review_action_logs` cho preview phản hồi review; mọi preview hiện lưu `sent_to_platform=false`, `apply_locked=true`.
- Thêm route:
  - `GET /api/reviews`
  - `POST /api/reviews/sync`
  - `POST /api/reviews/shopee/sync`
  - `POST /api/reviews/lazada/sync`
  - `POST /api/reviews/reply-preview`
- Nối Shopee `Product.get_comment` ở chế độ đọc-only; Shopee `Product.reply_comment` chỉ dựng preview/log, chưa gửi thật.
- Nối Lazada `/review/seller/history/list` và `/review/seller/list/v2` ở chế độ đọc-only; Lazada `/review/seller/reply/add` chỉ dựng preview/log, chưa gửi thật.
- Thêm workspace/module `Đánh giá sản phẩm` trong OMS Dashboard / Trung tâm API, có metric tổng review, review xấu, cần trả lời, trùng ADS và nút `Cập nhật đánh giá API`.
- Sửa frontend `fetchJson` của Trung tâm API dùng `cache: no-store` để Chrome không giữ response cũ khi vừa deploy module mới.

##### Đã kiểm tra thực tế

- `node --check` pass cho:
  - `apps/worker-api/src/core/review-core.js`
  - `apps/worker-api/src/routes/reviews.js`
  - `apps/worker-api/src/routes/api-modules.js`
  - `apps/worker-api/src/index.js`
  - `apps/fe/js/modules/oms-api-advanced.js`
  - `apps/fe/js/oms-dashboard/oms-main.js`
- Worker dry-run pass, deploy production version `2cfbc60c-b6f9-46ec-b3ab-e2bc6ec1395d`.
- Frontend dry-run pass, deploy production version `b95d3340-1e43-4d98-a2fb-cceeea1db35f`.
- Production API:
  - `POST /api/reviews/shopee/sync` lượt đầu đọc `20` review shop `chihuy2309`, lưu `20` dòng.
  - `POST /api/reviews/lazada/sync` mẫu `shop_limit=1`, `item_limit=2`, `days=7` chạy `status=ok`, chưa có review trong cửa sổ/item mẫu.
  - `POST /api/reviews/reply-preview` với review đã có phản hồi trả `400` đúng guard, có preview payload endpoint Shopee nhưng không gửi sàn; log test đã được xóa khỏi D1.
- Production UI bằng Chrome profile admin thật:
  - mở `oms-dashboard.html#api-advanced`, module `Đánh giá sản phẩm` hiển thị trong Trung tâm API.
  - bấm nút `Cập nhật đánh giá API` thành công, toast trả `Đã cập nhật đánh giá sản phẩm ở chế độ đọc-only; phản hồi thật lên sàn vẫn khóa preview/log.`
  - sau khi bấm, `GET /api/reviews?limit=1` trả `total_reviews=100`, `negative_reviews=3`, `need_reply_reviews=0`, `with_media_reviews=14`, `ads_risk_reviews=0`, `last_synced_at=2026-05-07 08:41:22`.
  - mobile width `390px` có `reviewButtonCount=2`, `overflowX=0`, không tràn ngang.

##### Trạng thái phase

- `Đã xong`: `review_core`, route API đọc review, Shopee get_comment read-only, Lazada history/list read-only, preview phản hồi bị khóa, UI Trung tâm API, deploy Worker/frontend và kiểm production bằng API + Chrome thật.
- `Đang làm dở`: gắn review vào dashboard sản phẩm/ADS; batch Lazada cần mở rộng theo nhiều item/ngày; dòng review cần bổ sung tên sản phẩm/SKU từ catalog.
- `Chưa làm`: màn hình xử lý review riêng theo SKU/campaign; quy trình duyệt phản hồi thật nếu sau này muốn gửi lên sàn.
- `Bị khóa an toàn`: Shopee `Product.reply_comment` và Lazada `/review/seller/reply/add` chưa gửi thật, chỉ preview/log.
- `Bị chặn bởi quyền/app`: chưa phát sinh lỗi quyền mới; Lazada mẫu không có dữ liệu review trong cửa sổ 7 ngày/item đã kiểm.

##### Shop có API

- Shopee có API: đọc được review thật bằng `Product.get_comment`, lưu core chung và hiển thị trong OMS; phản hồi thật vẫn khóa.
- Lazada có API: adapter đọc review history/list đã chạy được; cần đồng bộ catalog/item rộng hơn để tăng độ phủ.

##### Shop không có API

- Không gọi Open Platform và không gắn nhãn đồng bộ API.
- Fallback là dữ liệu OMS đã lưu, import/report hoặc thao tác tay trên Seller Center có log; nội dung phản hồi nếu có chỉ lấy từ preview rồi người vận hành tự gửi.

##### Vấn đề để tiếp tục

- Gắn `review_core` vào dashboard sản phẩm và ADS để cảnh báo SKU/campaign có review xấu.
- Mở batch Lazada theo nhiều item và nhiều lát 7 ngày để phủ lịch sử review tốt hơn.
- Bổ sung mapping tên sản phẩm/SKU cho review Shopee/Lazada từ `product_catalog_core` và `sku_identity_core`.
- Nếu muốn mở trả lời review thật: làm hàng đợi duyệt admin, preview nội dung, giới hạn ký tự, log request/response và rollback/dừng khi API lỗi.

#### 2026-05-07 - review_core product-risk nối vào Sản phẩm và ADS

##### Việc đã làm

- Thêm API `GET /api/reviews/product-risk` để gom sản phẩm có review xấu theo `platform/shop/item_id/SKU/tên sản phẩm`.
- `review_core` đã map review qua `marketplace_product_catalog_snapshots` bằng `platform_item_id` trước, sau đó dùng SKU/tên để đối chiếu `marketplace_ads_campaign_snapshots`.
- `GET /api/reviews` đã dùng lại product-risk summary nên chỉ số `ads_risk_reviews` không còn phụ thuộc riêng vào SKU/tên trống của review Shopee.
- Trang `admin-products` đã có panel `Review xấu theo sản phẩm`, nút `Làm mới review`, và badge sẵn để gắn lên card variation khi sản phẩm đang nằm trong trang hiện tại.
- Trang `ads` đã có panel `Review xấu trùng ADS` và thêm cột `Review` trong bảng `Sản phẩm/SKU cần tối ưu`.

##### Đã kiểm tra thực tế

- `node --check` pass cho:
  - `apps/worker-api/src/core/review-core.js`
  - `apps/worker-api/src/routes/reviews.js`
  - `apps/fe/js/admin/var-core.js`
  - `apps/fe/js/dashboard/ads.js`
- Worker dry-run pass, deploy production version `6ccc1270-05bb-439b-ae9c-4edddc80adbf`.
- Frontend dry-run pass, deploy production version `ef74779d-9803-4c33-98b8-e0747957b0a4`; sau khi thêm comment tiếng Việt trong `var-core.js` đã deploy lại version `a2471bf9-e5f9-4ac5-93ac-cf2976ec8715`.
- Production API:
  - `GET /api/reviews/product-risk?limit=5&days=14` trả `returned_products=3`, `negative_reviews=3`, `need_reply_reviews=0`, `ads_risk_products=0`.
  - `GET /api/reviews?limit=2` vẫn trả `total_reviews=100`, `negative_reviews=3`, `with_media_reviews=14`, `ads_risk_reviews=0`.
- Production UI bằng Chrome thật qua CDP `127.0.0.1:9333`, viewport mobile `390px`:
  - `admin-products#variations` hiển thị panel `Review xấu theo sản phẩm`, có `3` dòng risk thật và `20` card variation đang render.
  - Sau redeploy frontend cuối, mở lại `admin-products#variations` vẫn có `riskRows=3`, `cards=20`.
  - `ads#ads-overview` hiển thị summary `0 sản phẩm trùng ADS · 3 sản phẩm có review xấu`.
  - Bảng ADS có cột `Review`, `productSummary=23 SKU/campaign`.
  - Không thấy tràn ngang ở panel review khi xem ảnh chụp mobile.

##### Trạng thái phase

- `Đã xong`: API product-risk, map review qua catalog/ADS, UI trang sản phẩm, UI trang ADS, deploy Worker/frontend và kiểm production bằng API + Chrome thật.
- `Đang làm dở`: Lazada review cần batch nhiều item/nhiều lát 7 ngày; một số review Shopee còn thiếu catalog binding nên vẫn hiện `Sản phẩm chưa rõ`.
- `Chưa làm`: màn hình hàng đợi duyệt trả lời review thật; bộ lọc riêng theo shop/SKU/review status trong trang review chuyên dụng.
- `Bị khóa an toàn`: Shopee `Product.reply_comment` và Lazada `/review/seller/reply/add` vẫn chỉ preview/log, chưa gửi thật lên sàn.
- `Bị chặn bởi quyền/app`: chưa phát sinh lỗi quyền mới trong phase này.

##### Shop có API

- Shop có API đọc review thật vào `marketplace_product_reviews`, map qua catalog rồi cảnh báo trên trang sản phẩm/ADS.
- ADS chỉ đọc snapshot đã lưu; không tự tắt/bật campaign khi gặp review xấu.

##### Shop không có API

- Không gọi Open Platform và không gắn nhãn đồng bộ API.
- Fallback là chỉ hiển thị nếu đã có review trong OMS/import/cache; nếu chưa có API và chưa import thì panel sẽ báo chưa có review xấu trong core.

##### Vấn đề để tiếp tục

- Làm batch Lazada review theo nhiều item và nhiều cửa sổ 7 ngày để phủ dữ liệu thật hơn.
- Bổ sung repair/mapping catalog cho review còn `Sản phẩm chưa rõ`, ưu tiên Shopee item_id `14108646386`.
- Thiết kế hàng đợi duyệt reply thật: preview nội dung, quyền admin, log request/response, giới hạn ký tự và trạng thái dừng nếu API lỗi.

#### 2026-05-07 - review_core repair mapping catalog + batch Lazada an toàn

##### Việc đã làm

- Mở rộng `apps/worker-api/src/core/review-core.js` để repair `item_sku` theo `marketplace_product_knowledge.variations` và `model_id` review; chỉ bù field trống/placeholder, không ghi đè dữ liệu review đã đúng.
- Thêm route vận hành:
  - `POST /api/reviews/repair-mapping`
  - `POST /api/reviews/lazada/batch-sync`
- Sửa `apps/worker-api/src/routes/reviews.js` để batch Lazada chạy theo `subrequest_budget`, tự tính `safe_item_limit` và dừng sớm có chủ đích thay vì đụng giới hạn Cloudflare Worker.
- Cập nhật `apps/worker-api/src/routes/api-modules.js` để OMS đổi nút thành `Batch Lazada 28 ngày an toàn` và phản hồi rõ khi cần bấm lại để quét tiếp.
- Đồng bộ full catalog Shopee cho `chihuy2309`, `chihuy1984` và catalog Lazada cho `kinhdoanhonlinegiasoc@gmail.com` để xử lý dứt điểm dữ liệu bẩn review thiếu mapping.

##### Đã kiểm tra thực tế

- `node --check` pass cho:
  - `apps/worker-api/src/core/review-core.js`
  - `apps/worker-api/src/routes/reviews.js`
  - `apps/worker-api/src/routes/api-modules.js`
- Worker production deploy cuối cùng version `ccff0a0b-5d71-4051-bfc1-98fb0691e291`.
- D1 remote kiểm tra trước repair cho thấy các item review đang thiếu map như `14108646386`, `27758197077`, `5923341978`, `7948356795` chưa có trong `marketplace_product_catalog_snapshots`.
- Production sync catalog Shopee:
  - `chihuy2309`: `196` sản phẩm qua 5 lượt (`40 + 40 + 40 + 40 + 36`), không warning.
  - `chihuy1984`: `211` sản phẩm qua 6 lượt (`40 + 40 + 40 + 40 + 40 + 11`), không warning.
- Production sync catalog Lazada:
  - `kinhdoanhonlinegiasoc@gmail.com`: `80` sản phẩm, `158` variations, không warning.
- Production `POST /api/reviews/repair-mapping`:
  - lượt đầu sau sync catalog nhưng trước vá `model_id -> SKU`: `scanned=85`, `matched=85`, `updated=48`, `remaining=79`
  - lượt cuối sau deploy core mới: `scanned=79`, `matched=79`, `updated=79`, `remaining=0`, `knowledge_rows=409`
- D1 production xác nhận review Shopee đã bù SKU đúng:
  - `14108646386 -> GANGTAYCACHNHIET_K09`
  - `27758197077 -> K232-XAM`
  - `5923341978 -> 1_dui_den_428a_k64`
  - `7948356795 -> BO16TRONGDUCH110`
- Production `POST /api/reviews/lazada/batch-sync`:
  - lượt cũ với `item_limit=20` đã lộ lỗi thật `Too many subrequests by single Worker invocation`
  - sau khi thêm `subrequest_budget=32`, route chạy `items_checked=7`, `windows_checked=28`, `subrequests_used=28`, `warnings=0`, `budget_truncated=false`, chưa thấy review trong 28 ngày ở 7 item đang quét
- Production `GET /api/reviews?limit=5` trả:
  - `total_reviews=100`
  - `negative_reviews=3`
  - `catalog_gap_reviews=0`
- Production `GET /api/advanced/modules?limit=5` trả module `review_core` với nút `Batch Lazada 28 ngày an toàn`.
- Production Chrome thật qua CDP `127.0.0.1:9333`:
  - mở `oms-dashboard?verify=review-batch-20260507e#api-advanced`
  - modal `Trung tâm API nâng cao` mở được
  - card review hiển thị:
    - `Tổng review 100`
    - `Review xấu 3`
    - `Cần trả lời 0`
    - `Trùng ADS 0`
    - `Thiếu map catalog 0`
  - hiện đủ nút:
    - `Cập nhật đánh giá API`
    - `Batch Lazada 28 ngày an toàn`
    - `Sửa mapping review`

##### Trạng thái phase

- `Đã xong`: repair mapping review theo catalog + listing knowledge, dọn sạch gap catalog production về `0`, batch Lazada an toàn theo budget, cập nhật module OMS và kiểm production bằng API + Chrome thật.
- `Đang làm dở`: batch Lazada 28 ngày mới quét `7` item/lượt theo budget an toàn; muốn phủ sâu hơn cần chia tiếp nhiều lượt/cursor hoặc job nền.
- `Chưa làm`: hàng đợi duyệt reply thật theo review với preview/admin/log/request-response.
- `Bị khóa an toàn`: Shopee `Product.reply_comment` và Lazada `/review/seller/reply/add` vẫn chỉ preview/log.
- `Bị chặn bởi quyền/app`: không phát sinh lỗi quyền mới; Lazada batch read-only đang chạy được nhưng shop mẫu chưa trả review trong 28 ngày/item đã quét.

##### Shop có API

- Shopee có API: sync review thật, bù `item_sku / product_name / shop_id` từ catalog + listing knowledge, cảnh báo sang OMS/Sản phẩm/ADS.
- Lazada có API: sync catalog thật, batch review read-only theo các cửa sổ 7 ngày và ngân sách subrequest an toàn; nếu cần phủ sâu thì chạy thêm lượt.

##### Shop không có API

- Không gọi Open Platform và không gắn nhãn đồng bộ API.
- Fallback là OMS/import/report/cache thủ công; review chỉ hiện khi đã có dữ liệu lõi, không giả lập đồng bộ sàn.

##### Vấn đề để tiếp tục

- Làm hàng đợi duyệt reply thật theo review: preview, quyền admin, log request/response, giới hạn ký tự, trạng thái dừng.
- Nếu cần Lazada phủ sâu hơn 7 item/lượt, tách batch nhiều lượt/cursor hoặc job nền cron để quét dần mà không đụng subrequest limit.
- Sau khi có review Lazada thật, bổ sung màn hình riêng lọc theo `platform / shop / SKU / review_status`.

#### 2026-05-07 - chat live không còn bị khóa bởi `/api/chat/shops`

##### Việc đã làm

- Sửa `apps/fe/js/dashboard/chat.js` để `loadChatDashboard()` không còn chờ cứng `loadChatShops()` trước khi tải hội thoại.
- Tách `loadChatShopsInBackground()` để capability shop chạy nền, giữ danh sách chat vào được ngay cả khi endpoint setup chậm hoặc gặp cold start.
- Nới timeout lần mở đầu của `loadChatConversations()` lên `25s`; polling nền vẫn giữ timeout ngắn để không giữ request treo.
- Thêm trạng thái UI rõ ràng trong `chatSetupStatus`: nếu setup shop đang chậm sẽ hiện `Đang tải shop chat...` thay vì để người dùng nhìn như treo.
- Bump version `chat.js` tại:
  - `apps/fe/pages/chat-marketplace.html`
  - `apps/fe/pages/profit-dashboard.html`

##### Đã kiểm tra thực tế

- `node --check apps/fe/js/dashboard/chat.js` pass.
- Frontend dry-run pass với `npx wrangler deploy --dry-run`.
- Frontend production deploy version `7443e694-8466-408d-9daa-7e52c513f22b`.
- Production API đo thời gian thực:
  - `GET /api/chat/shops` có lúc chạm khoảng `20648ms` ở lượt đầu rồi về khoảng `408-457ms` ở lượt sau, xác nhận đúng kiểu cold start/chậm đầu phiên.
  - `GET /api/chat/conversations?limit=20` trả nhanh khoảng `201ms`.
- Production UI bằng Chrome thật qua CDP `127.0.0.1:9333`, viewport mobile `390px`:
  - Mở `chat-marketplace.html` bình thường: `60` hội thoại, `2` chưa đọc, `7` lựa chọn shop.
  - Giả lập chậm riêng `/api/chat/shops` thêm `18s`: sau `5s` danh sách vẫn hiện `60` hội thoại, `chatSetupStatus` báo `Đang tải shop chat...`, filter shop tạm còn `1` option.
  - Sau `21s` cùng phiên giả lập: setup shop tự nạp xong, filter shop về `7` option, không cần tải lại trang.
  - Mở `profit-dashboard.html`, chuyển sang tab chat: vẫn hiện `60` hội thoại, `7` lựa chọn shop, không vỡ bản nhúng.

##### Trạng thái phase

- `Đã xong`: chặn lỗi trang chat treo do phụ thuộc cứng vào `/api/chat/shops`; chat page và bản nhúng trong profit dashboard đều tải được khi setup shop chạy nền.
- `Đang làm dở`: chưa xử lý triệt để phần dữ liệu rác/preview hệ thống trong một số hội thoại Shopee/TikTok, và chưa tối ưu sâu endpoint backend `chat/shops`.
- `Chưa làm`: auto-reply AI thật theo rule/guard/log; màn hình tự động hóa chat riêng; rà triệt để pipeline loading của context/messages khi mở sâu hội thoại.
- `Bị khóa an toàn`: AI vẫn mới dừng ở gợi ý/draft; chưa bật gửi tự động hàng loạt.
- `Bị chặn bởi quyền/app`: Shopee chat vẫn còn các thao tác nhạy cảm thiếu docs public đầy đủ; Lazada IM cần app/quyền đủ nếu muốn mở thêm thao tác beyond text/read.

##### Shop có API

- Shop có API vẫn ưu tiên lấy danh sách hội thoại/tin nhắn qua API theo `chat_transport_core`; giờ dù capability shop load chậm thì màn hình chat vẫn vào được và vẫn đọc danh sách hội thoại trước.
- Lazada API shop có quyền IM vẫn theo đường API; Shopee API shop vẫn chạy có guard/log như trước.

##### Shop không có API

- Shop không API vẫn fallback theo `browser_scan_policy_core` và dữ liệu đã lưu trong OMS.
- Nếu setup shop chậm hoặc lỗi, UI chỉ hoãn phần capability/filter shop; không chặn người dùng xem danh sách hội thoại đã lưu.

##### Vấn đề để tiếp tục

- Rà gốc backend `GET /api/chat/shops` để giảm cold start/lượt đầu, tránh phụ thuộc vào cảm giác “vào lần đầu hơi ì”.
- Kiểm tra tiếp luồng mở sâu `messages/context` xem còn điểm nào gây loading lâu khi bấm vào từng hội thoại thật.
- Sau khi chat loading ổn định hơn, chuyển phase 2 sang `AI auto-reply thật`: rule bật/tắt theo shop, guard, log, duyệt ngoại lệ và cơ chế dừng an toàn.

#### 2026-05-07 - chat F5 hết treo ở production và chốt lại trạng thái Lazada IM

##### Việc đã làm

- Sửa `apps/worker-api/src/routes/chat.js` để `ensureChatTables()` dùng marker schema lưu trong D1 (`marketplace_chat_meta`) thay vì lần nào cold start cũng chạy lại toàn bộ nhánh DDL/backfill nặng.
- Giữ `ensureChatTablesFresh()` cho lần nâng schema thật, nhưng route đọc nóng (`settings / conversations / shops`) chỉ cần check version nhẹ sau khi schema đã ổn định.
- Sửa `GET /api/chat/conversations` không còn tự tính `summary` 5000 dòng mặc định vì frontend hiện không dùng trường này ở lần tải đầu.
- Đo lại production và kiểm F5 thật sau deploy để xác nhận chat không còn đứng ở `Đang tải chat...`.
- Chạy lại `POST /api/chat/api-sync` riêng cho Lazada shop `kinhdoanhonlinegiasoc@gmail.com` để xác minh trạng thái IM API hiện tại.

##### Đã kiểm tra thực tế

- `node --check` pass cho:
  - `apps/worker-api/src/routes/chat.js`
- Worker dry-run pass với `npx wrangler deploy --dry-run`.
- Worker production deploy version `c4b66dcf-91f5-4b79-8fac-ccf591850a78`.
- Production API trước khi vá backend:
  - `GET /api/chat/conversations?limit=60&warm=0` lượt đầu có lúc ~`20453ms`.
  - `GET /api/chat/settings` và `GET /api/chat/shops` cũng có thể kéo rất lâu ở lần isolate đầu.
- Production API sau khi vá và ổn định marker schema:
  - `GET /api/chat/conversations?limit=60&warm=0`: `926ms`, rồi `347ms`.
  - `GET /api/chat/settings`: `413ms`, rồi `119ms`.
  - `GET /api/chat/shops`: `537ms`, rồi `237ms`.
- Production UI bằng Chrome thật qua CDP `127.0.0.1:9333`, viewport mobile `390px`:
  - Mở mới `chat-marketplace.html`: hội thoại hiện sau khoảng `520ms`, shop filter đủ `7` option.
  - `Page.reload(ignoreCache=true)` tương đương F5 cứng: hội thoại hiện lại sau khoảng `516ms`.
  - Sau reload vẫn thấy `60` hội thoại, `0` chưa đọc, `chatSetupStatus` về `0 đơn · 0 sản phẩm · 20 từ khóa`.
- Lazada IM API production hiện tại:
  - `POST /api/chat/api-sync` với `platform=lazada`, `shop=kinhdoanhonlinegiasoc@gmail.com`, `diagnostic=true`
  - trả `status=permission_required`
  - `last_error.code=InsufficientPermission`
  - `message=App does not have permission to access this api`
  - nghĩa là shop đã có token API nhưng app Lazada hiện chưa được cấp quyền `In-house IM Chat` cho `/im/session/list` và `/im/message/list`.

##### Trạng thái phase

- `Đã xong`: hết treo khi F5 ở production; route chat nóng không còn bị schema cold start làm kéo dài hàng chục giây; production web đã kiểm bằng Chrome thật.
- `Đang làm dở`: chưa xử lý fallback tự động cho trường hợp Lazada có token nhưng thiếu quyền IM; chưa dọn sâu dữ liệu preview hệ thống/rác ở một số hội thoại.
- `Chưa làm`: phase 2 AI auto-reply thật; khu cài đặt chat riêng cho `AI & Luật / Mẫu AI / Từ khóa / Lưu ý SP`.
- `Bị khóa an toàn`: auto-reply vẫn chưa bật gửi thật hàng loạt; mọi reply vẫn phải đi qua guard từ khóa.
- `Bị chặn bởi quyền/app`: Lazada IM chính thức đang bị `InsufficientPermission`, nên chưa thể coi là đã kéo nội dung chuẩn qua API chat.

##### Shop có API

- Shop Shopee có API: vẫn ưu tiên API chat như trước.
- Shop Lazada có token API nhưng nếu app chưa có quyền IM thì hiện chưa kéo được nội dung chat chính thức; OMS chỉ có thể dựa vào dữ liệu đã lưu sẵn hoặc fallback browser nếu mở luồng đó.

##### Shop không có API

- Vẫn fallback theo `browser_scan_policy_core` hoặc dữ liệu OMS đã lưu.
- Không gắn nhãn đồng bộ API cho shop chưa đủ quyền hoặc chưa có endpoint chat thật.

##### Vấn đề để tiếp tục

- Quyết định rõ cho Lazada: khi `permission_required` thì có tự chuyển sang browser fallback hay chỉ báo lỗi quyền rồi dừng.
- Làm phase 2 `AI auto-reply thật` sau khi chốt luồng fallback/permission cho Lazada.
- Tách 4 mục `Lưu ý SP / AI & Luật / Mẫu AI / Từ khóa` ra khu cài đặt riêng mà không đổi core guard.

#### 2026-05-07 - chat tách khu Cài đặt chat riêng, panel phải chỉ giữ ngữ cảnh

##### Đã làm

- Sửa `apps/fe/js/dashboard/chat.js` để tách rõ 2 nhóm tab:
  - panel phải chỉ còn `Đơn hàng / Sản phẩm / Voucher`
  - modal `Cài đặt chat` riêng có tab `Tự động hóa / AI & Luật / Mẫu AI / Từ khóa / Lưu ý SP`
- Giữ nguyên core guard và luồng gửi:
  - bộ chặn từ khóa vẫn đọc từ `marketplace_chat_settings`
  - AI draft vẫn đi qua `ai-draft -> guard -> send`
  - không đổi core `chat_transport_core`, `chat_identity_core`, `browser_scan_policy_core`
- Đổi nút mở từ `Cài đặt tự động` thành `Cài đặt chat` ở cả:
  - `apps/fe/pages/chat-marketplace.html`
  - `apps/fe/pages/profit-dashboard.html`
- Tách riêng tab cài đặt nhưng vẫn dùng lại cùng state/settings hiện có, để không tạo thêm nguồn dữ liệu thứ hai.
- Bump cache frontend:
  - `dashboard.css?v=chat-settings-tabs-20260507`
  - `chat.js?v=chat-settings-tabs-20260507`

##### Kiểm tra cú pháp

- `node --check apps/fe/js/dashboard/chat.js` pass.

##### Deploy

- Frontend production: `87f7b8f4-8442-4b4e-a45e-bd0285c5f572`

##### Kiểm production thật

- Mở production bằng Chrome thật qua CDP `127.0.0.1:9333`, mobile viewport `390px`.
- `chat-marketplace.html`:
  - vẫn lên `60` hội thoại
  - panel phải chỉ còn `Đơn hàng / Sản phẩm / Voucher`
  - nút đầu trang đổi thành `Cài đặt chat`
  - mở modal `Cài đặt chat sàn` thấy đủ tab:
    - `Tự động hóa`
    - `AI & Luật`
    - `Mẫu AI`
    - `Từ khóa`
    - `Lưu ý SP`
  - tab `Tự động hóa` hiển thị:
    - `3` shop API thật
    - `3` shop Chrome fallback
    - `7` alias Shopee đã loại khỏi Chrome
    - chu kỳ `5 phút`
  - gọi trực tiếp `setChatSettingsTab('rules')` trên production cho kết quả:
    - active tab đổi sang `AI & Luật`
    - hiện toggle `#chatAiEnabled`
- `profit-dashboard.html#chat`:
  - vẫn lên `60` hội thoại
  - panel phải chỉ còn `Đơn hàng / Sản phẩm / Voucher`
  - mở `Cài đặt chat` rồi gọi `setChatSettingsTab('rules')`:
    - active tab đổi sang `AI & Luật`
    - hiện toggle `#chatAiEnabled`

##### Trạng thái phase

- `Đã xong`: tách khu `Cài đặt chat` riêng theo tab con; panel phải gọn lại chỉ giữ ngữ cảnh hội thoại; không làm vỡ loading chat production.
- `Đang làm dở`: phase 2 `AI auto-reply thật`; fallback tự động cho Lazada khi có token nhưng thiếu quyền IM; dọn sâu preview/rác trong một số hội thoại.
- `Chưa làm`: màn hình auto-reply/log riêng theo shop và rule bật/tắt tự động.
- `Bị khóa an toàn`: AI vẫn chưa được bật gửi thật hàng loạt khi chưa có cơ chế dừng/rollback rõ ràng.
- `Bị chặn bởi quyền/app`: Lazada IM vẫn `InsufficientPermission` nên chưa thể coi là API chat chuẩn đang chạy đầy đủ.

##### Shop có API

- Shopee có API: vẫn ưu tiên API chat, không mở Chrome nếu capability shop xác nhận đi `api_chat_worker`.
- Lazada có token API: trạng thái shop đã hiện rõ trong `Cài đặt chat`; nếu app chưa có quyền IM thì chưa coi là nội dung chat chính thức, vẫn phải chốt hướng fallback riêng.

##### Shop không có API

- Vẫn fallback theo `browser_scan_policy_core` và helper local.
- `Cài đặt chat` đã tách riêng để đội vận hành kiểm tra nhanh shop nào đang fallback Chrome và cấu hình Chrome đang dùng là gì.

##### Vấn đề để tiếp tục

- Chốt hướng cho Lazada: `permission_required` thì tự fallback browser hay chỉ báo lỗi quyền rồi dừng.
- Làm phase 2 `AI auto-reply thật`:
  - bật/tắt theo shop
  - điều kiện tự gửi
  - guard trước khi gửi
  - log request/response
  - nút dừng an toàn
- Kiểm tra sâu thêm chuyện bấm trực tiếp trên tab cài đặt trong production theo thao tác tay người dùng, dù route/state production hiện đã render đúng toàn bộ nội dung tab.

#### 2026-05-07 - chat ép câu trả lời khi khách xin thông tin liên hệ shop

##### Việc đã làm

- Sửa `apps/worker-api/src/routes/chat.js` để nhận diện các câu hỏi xin `địa chỉ / Zalo / số điện thoại / thông tin liên hệ shop` và ép trả đúng một câu:
  - `Shop không thể cung cấp thông tin trên này vì sẽ vi phạm chính sách của sàn mong quý khách thông cảm giúp shop ạ .`
- Luật này được gom về một nguồn chuẩn dùng chung cho:
  - `ai-draft`
  - fallback nội bộ `makeLocalChatDraft`
  - dữ liệu `ai_rules` trả ra từ `GET /api/chat/settings`
- Sửa `apps/fe/js/dashboard/chat.js` để tab `AI & Luật` luôn hiện:
  - dòng rule ép câu trả lời liên hệ
  - ghi chú tiếng Việt ngay dưới ô cấu hình để đội vận hành biết đây là luật cứng

##### Kiểm tra cú pháp

- `node --check apps/worker-api/src/routes/chat.js` pass.
- `node --check apps/fe/js/dashboard/chat.js` pass.

##### Deploy

- Worker dry-run pass với `npx wrangler deploy --dry-run`.
- Frontend dry-run pass với `npx wrangler deploy --dry-run`.
- Worker production: `c8aa194f-d18a-47fc-9984-19453347cb1a`
- Frontend production: `3cd7ae85-b5ea-425b-a822-020eb2b04ed0`

##### Kiểm production thật

- Production API:
  - `GET /api/chat/settings` trả `ai_enabled=1` và `ai_rules` có đủ dòng ép câu trả lời liên hệ shop.
  - `POST /api/chat/ai-draft` với payload mẫu `Shop cho mình xin địa chỉ, zalo và số điện thoại nhé.` trả:
    - `provider=policy-contact-block`
    - `reply=Shop không thể cung cấp thông tin trên này vì sẽ vi phạm chính sách của sàn mong quý khách thông cảm giúp shop ạ .`
    - `guard.allowed=true`
- Chrome production thật qua CDP `127.0.0.1:9333`, mobile `390px`:
  - reload `chat-marketplace.html?verify=contact-policy-...` thành công, không rơi về login, vẫn có `60` hội thoại
  - mở `Cài đặt chat > AI & Luật` thấy ghi chú:
    - `Nếu khách xin địa chỉ, Zalo hoặc số điện thoại của shop thì hệ thống sẽ tự ép đúng một câu từ chối theo chính sách sàn.`
  - ô `Nguyên tắc chi tiết cho AI` hiển thị đúng rule ép câu trả lời liên hệ
  - gọi trực tiếp route `ai-draft` từ chính trang chat production với câu hỏi xin liên hệ, ô trả lời được điền đúng câu từ chối
- Ảnh kiểm thực tế:
  - `C:\Users\Admin\AppData\Local\Temp\codex-chat-contact-policy\chat-settings-contact-rule.png`
  - `C:\Users\Admin\AppData\Local\Temp\codex-chat-contact-policy\chat-contact-policy-reply.png`

##### Trạng thái phase

- `Đã xong`: ép câu trả lời cố định khi khách xin thông tin liên hệ của shop; rule và ghi chú đã hiện rõ trong UI cài đặt chat; kiểm production bằng API + Chrome thật.
- `Đang làm dở`: phase 2 `AI auto-reply thật`; fallback tự động cho Lazada khi có token nhưng thiếu quyền IM; dọn sâu preview/rác trong một số hội thoại.
- `Chưa làm`: màn hình auto-reply/log riêng theo shop và rule bật/tắt tự động.
- `Bị khóa an toàn`: AI vẫn chưa được bật gửi tự động hàng loạt khi chưa có cơ chế dừng/rollback rõ ràng.
- `Bị chặn bởi quyền/app`: Lazada IM vẫn `InsufficientPermission` nên chưa thể coi là API chat chuẩn đang chạy đầy đủ.

##### Shop có API

- Shop có API vẫn ưu tiên route chat API như trước.
- Luật ép câu trả lời liên hệ shop chạy ở backend OMS trước khi vào Gemini, nên không phụ thuộc từng sàn API hay browser.

##### Shop không có API

- Shop không API vẫn fallback Chrome/local helper như trước.
- Dù đi fallback, AI draft trong OMS vẫn bị ép đúng câu từ chối liên hệ shop trước khi nhân viên gửi.

##### Vấn đề để tiếp tục

- Chốt hướng Lazada chat app riêng/token riêng rồi mới mở full IM sync.
- Làm phase 2 `AI auto-reply thật` nhưng phải giữ nguyên lớp ép câu trả lời liên hệ shop này ở backend core.
- Rà thêm các câu hỏi nhạy cảm khác nên ép câu trả lời cố định tương tự, ví dụ `chuyển khoản ngoài sàn`, `đặt đơn ngoài sàn`.

#### 2026-05-07 - tách Lazada Chat thành app riêng, callback riêng và token riêng

##### Việc đã làm

- Viết lại `apps/worker-api/src/handlers/auth.js` để tách rõ 2 app Lazada:
  - app chính dùng callback `/channels/lazada/callback`
  - app chat dùng callback `/channels/lazada/chat/callback`
  - route tạo link riêng `/api/auth/lazada/chat/url`
- Thêm bộ cột riêng cho chat app trong `shops`:
  - `chat_access_token`
  - `chat_refresh_token`
  - `chat_token_expire_at`
  - `chat_api_connected_at`
  - `chat_api_refresh_expire_at`
  - `chat_last_api_refresh_at`
  - `chat_api_redirect_url`
- Vá `apps/worker-api/src/core/chat-transport-core.js` để Lazada chỉ coi `chat_access_token` là token chat hợp lệ; không còn lấy `access_token` của app order/product để bật nhầm transport API.
- Vá `apps/worker-api/src/routes/chat.js` để:
  - tự nâng schema `shops` khi cold start
  - các query chat Lazada đọc thêm cột token chat riêng
  - `loadLazadaChatShopForConversation()` chỉ lấy shop có `chat_access_token`
  - `callLazadaChatPath()` chỉ ký bằng `LAZADA_CHAT_APP_KEY/LAZADA_CHAT_SECRET`
  - `syncChatApi` trả đúng `skipped/browser` cho Lazada khi shop mới có app chính mà chưa có token chat

##### Kiểm tra cú pháp

- `node --check apps/worker-api/src/handlers/auth.js` pass.
- `node --check apps/worker-api/src/core/chat-transport-core.js` pass.
- `node --check apps/worker-api/src/routes/chat.js` pass.

##### Deploy

- Worker production lần 1: `cc52e00a-b220-4f1a-96d3-79b37124845c`
- Worker production lần 2 (bump schema version để tạo cột thật trên D1): `e6535cc5-834e-4b67-b69b-8ad0ee4bd2d6`
- Worker production lần 3 (đổi `api-sync` để Lazada thiếu chat token trả `skipped` rõ ràng): `3fe08ce8-f5f5-46ba-b75d-916a3698e7cd`

##### Kiểm production thật

- `GET /api/auth/lazada/url` production trả `302` đúng về:
  - `https://auth.lazada.com/oauth/authorize?...redirect_uri=https://huyvan-worker-api.nghiemchihuy.workers.dev/channels/lazada/callback&client_id=135731`
- `GET /api/auth/lazada/chat/url` production trả `409 missing_lazada_app_config` và báo rõ:
  - thiếu `app_key`, `secret`
  - callback chuẩn cần dùng là `https://huyvan-worker-api.nghiemchihuy.workers.dev/channels/lazada/chat/callback`
- `GET /channels/lazada/chat/callback` production trả cùng lỗi cấu hình rõ ràng, xác nhận callback chat riêng đã đi đúng route mới.
- `GET /api/chat/shops` production đã lên lại bình thường sau migrate schema:
  - shop Lazada `kinhdoanhonlinegiasoc@gmail.com`
  - `has_access_token=1`
  - `has_chat_access_token=0`
  - `transport=browser`
  - `chat_api_status=token_missing`
- `POST /api/chat/api-sync` với `platform=lazada` production hiện trả:
  - `status=ok`
  - `results[0].status=skipped`
  - `results[0].transport=browser`
  - `reason=Shop chưa có token API chat còn sống nên cần Chrome fallback nếu muốn đồng bộ chat.`

##### Trạng thái phase

- `Đã xong`: core backend cho mô hình Lazada `2 app riêng, OMS gom chung`.
- `Đã xong`: callback chat riêng, token chat riêng, transport Lazada không còn đọc nhầm token app chính.
- `Đã xong`: worker production đã có `LAZADA_CHAT_APP_KEY` và `LAZADA_CHAT_SECRET`; route auth chat đã redirect thật.
- `Đang làm dở`: authorize app chat Lazada thật và đồng bộ IM thật để nhận `chat_access_token`.
- `Bị chặn bởi quyền/app`: chưa authorize seller cho app chat nên shop Lazada vẫn chưa có token chat riêng.

##### Shop có API

- Shopee có API: không thay đổi, vẫn ưu tiên `api_chat_worker`.
- Lazada có app chính nhưng chưa có token chat riêng: production giờ hiện đúng là `browser`/`token_missing`, không giả làm API chat ready.
- Lazada có đủ app chat + token chat sau này: core đã sẵn callback/token/transport để nối tiếp authorize và kéo IM API thật.

##### Shop không có API

- Vẫn fallback theo `browser_scan_policy_core` và helper local như cũ.
- Không bị ảnh hưởng bởi thay đổi này.

##### Bổ sung ngày 2026-05-07 15:23 - đã nạp secret app chat Lazada vào worker

- Đã nạp production secret:
  - `LAZADA_CHAT_APP_KEY`
  - `LAZADA_CHAT_SECRET`
- Kiểm production thật:
  - `GET /api/auth/lazada/chat/url` trả `302` về `auth.lazada.com`
  - `client_id=138495`
  - `redirect_uri=https://huyvan-worker-api.nghiemchihuy.workers.dev/channels/lazada/chat/callback`
  - `GET /channels/lazada/chat/callback` khi chưa có `code` trả `400 Thiếu mã code từ Lazada IM Chat`
- `GET /api/chat/shops` sau khi nạp secret vẫn cho thấy Lazada:
  - `has_access_token=1`
  - `has_chat_access_token=0`
  - `transport=browser`
  - nghĩa là hệ thống đã sẵn authorize, nhưng shop chưa cấp token chat riêng.

##### Vấn đề để tiếp tục

- Authorize app chat Lazada thật cho shop `kinhdoanhonlinegiasoc@gmail.com`.
- Sau khi có token chat, kiểm lại:
  - `GET /api/chat/shops` phải chuyển Lazada sang `transport=api`
  - `POST /api/chat/api-sync` phải kéo được `/im/session/list` và `/im/message/list`
  - `mark read` và `send text` phải đi qua IM API thật

##### Bổ sung ngày 2026-05-07 - authorize xong app chat Lazada và đồng bộ IM thật

###### Việc đã làm

- Authorize xong app chat Lazada riêng cho shop `kinhdoanhonlinegiasoc@gmail.com`.
- Vá `apps/worker-api/src/routes/chat.js` để cả:
  - `/im/session/list`
  - `/im/message/list`
  đều truyền `start_time` bắt buộc qua helper `lazadaSessionListStartTime(...)`.
- Giữ comment tiếng Việt có dấu ngay tại đoạn core vì đây là điều kiện bắt buộc của Lazada IM API.

###### Kiểm tra cú pháp

- `node --check apps/worker-api/src/routes/chat.js` pass sau mỗi lần vá.

###### Deploy

- Worker production lần 4: `fdb17cdb-f4fb-4004-9ed3-7ad673da4ada`
  - vá `start_time` cho `/im/session/list`
- Worker production lần 5: `8d281b25-bbb7-4552-a084-4a6bb24a0a5f`
  - vá `start_time` cho `/im/message/list`

###### Kiểm production thật

- `GET /api/chat/shops` production hiện Lazada:
  - `has_chat_access_token=1`
  - `chat_api_connected_at=2026-05-07 08:43:55`
  - `transport=api`
  - `chat_api_status=ready`
- `POST /api/chat/api-sync` với `platform=lazada`, `limit=10`, `diagnostic=true` production trả:
  - `status=ok`
  - `pulled_conversations=10`
  - `pulled_messages=49`
  - `working_message_path=/im/message/list`
  - các attempt `/im/session/list` và `/im/message/list` đều `code=0`
- Kiểm tra web production thật qua Chrome CDP mobile `390px`:
  - mở `chat-marketplace`
  - lọc `platform=lazada`
  - danh sách hiện `17 hội thoại · 0 chưa đọc`
  - DOM thật render đủ `17` dòng Lazada
  - mở thread `Rick` và đọc được nội dung `Khách gửi [weary]`

###### Trạng thái phase

- `Đã xong`: authorize app chat Lazada riêng, nhận `chat_access_token`, kéo session và message thật bằng IM API.
- `Đang làm dở`: gửi text Lazada thật từ OMS, đánh dấu đã đọc thật từ OMS, dọn alias/canonical để giảm phụ thuộc conversation cũ `automation-*`.
- `Bị khóa an toàn`: chưa bật gửi tự động hàng loạt cho Lazada chat.
- `Bị chặn bởi quyền/app`: không còn chặn ở quyền IM cho bước đồng bộ cơ bản; nếu muốn mở thêm ngữ cảnh order/product sâu theo app chat thì vẫn nên hoàn tất `Order Information` và `Product Information`.

###### Shop có API

- Lazada có API chat: dùng app IM riêng + token chat riêng; OMS ưu tiên `api_chat_worker`, không mở Chrome tự động.
- Shopee có API: giữ nguyên luồng `api_chat_worker` như trước.

###### Shop không có API

- Không đổi: vẫn fallback Chrome/local helper theo `browser_scan_policy_core`.
- TikTok và các shop Shopee chưa có token chat vẫn không bị gắn nhãn realtime API.

###### Vấn đề để tiếp tục

- Kiểm thật `send text` Lazada qua IM API từ giao diện OMS.
- Kiểm thật `mark read` Lazada khi mở thread trong OMS.
- Hoàn thiện `chat_identity_core` và `chat_conversation_aliases` để hội thoại Lazada mới ưu tiên session chính thức thay vì còn bám một phần conversation cũ `automation-*`.

#### 2026-05-07 - bỏ hẳn automation local cho Lazada chat và dọn lõi session chính thức

##### Việc đã làm

- Xóa hẳn nhánh automation Lazada trong `scripts/chat_automation_browser.py`; file này chỉ còn chạy Chrome cho Shopee và TikTok.
- Giữ chặn cứng ở `scripts/oms-radar-local-helper.py` để mọi call local tới Lazada chat đều trả `lazada_automation_removed`, tránh ai vô tình mở lại luồng cũ.
- Sửa `apps/worker-api/src/core/chat-transport-core.js` để Lazada chỉ còn 2 trạng thái hợp lệ:
  - `api` khi app IM có token/quyền
  - `off` khi thiếu token/quyền hoặc còn cờ `browser` legacy trong DB
- Sửa `apps/fe/js/dashboard/chat.js` để UI không còn coi Lazada là phạm vi automation:
  - phạm vi chạy đổi thành `Shopee hoặc TikTok chưa có API chat chính thức`
  - nút đổi thành `Mở Chrome Shopee/TikTok` và `Chạy automation Shopee/TikTok`
- Vỡ một lớp dữ liệu cũ ở `apps/worker-api/src/routes/chat.js`: khi nhiều dòng Lazada cùng trỏ về một `canonical_conversation_id` chính thức, danh sách sẽ ưu tiên session IM thật thay vì để alias automation cũ chen lên.

##### Kiểm tra cú pháp

- `node --check apps/worker-api/src/core/chat-transport-core.js` pass.
- `node --check apps/worker-api/src/routes/chat.js` pass.
- `node --check apps/fe/js/dashboard/chat.js` pass.
- `python -m py_compile scripts/chat_automation_browser.py scripts/oms-radar-local-helper.py` pass.

##### Deploy

- Worker production: `d312aa2b-75d0-4ab8-b45f-bbb8dfa2e276`
- Frontend production: `077c3544-2b3a-4f7a-9a6b-d26bc93685fc`

##### Kiểm production thật

- `POST http://127.0.0.1:8765/chat-sync` với `platform=lazada` trả:
  - `ok=false`
  - `error=lazada_automation_removed`
  - `message=Lazada đã bỏ Chrome automation. Chỉ dùng IM API chính thức để tránh lệch session.`
- `GET /api/chat/shops` production sau deploy:
  - Lazada `transport=api`, `chat_transport=api`, `browser_required=0`
  - `transport_guide` đổi đúng thành `Shop không API: chỉ Shopee hoặc TikTok mới dùng Chrome fallback; Lazada không còn fallback local.`
- `POST /api/chat/read` production với hội thoại Lazada `id=103044` trả:
  - `status=ok`
  - `remote_status=ok`
  - `remote_note=Đã đánh dấu đã đọc trên Lazada IM API.`
- `POST /api/chat/send` production ở chế độ `dry_run=true` với hội thoại Lazada `id=103044` trả:
  - `status=ok`
  - `delivery_status=dry_run`
  - `path=/im/message/send`
  - payload có `session_id` chính thức `200006334685_1_200166591213_2_103`
- Chrome thật qua CDP `127.0.0.1:9333`, reload production `chat-marketplace` mobile:
  - modal `Cài đặt chat` hiển thị `Shop có API đi luồng chính thức. Chrome fallback chỉ còn cho Shopee hoặc TikTok; Lazada chỉ dùng IM API chính thức.`
  - `Phạm vi chạy` hiển thị `Shopee hoặc TikTok chưa có API chat chính thức`
  - nút hành động hiển thị đúng:
    - `Mở Chrome Shopee/TikTok`
    - `Chạy automation Shopee/TikTok`
  - card shop Lazada hiển thị `API thật` và liệt kê đúng 3 khả năng đang chạy được:
    - kéo hội thoại/tin nhắn qua IM API
    - gửi text qua IM API
    - đánh dấu đã đọc qua IM API
- `GET /api/chat/conversations?platform=lazada&limit=20` production sau deploy:
  - alias cũ `id=27322` không còn chen lên trước session chính thức
  - session chính thức `id=103065` đã được ưu tiên hiển thị
  - vẫn còn một số thread lịch sử chỉ có `automation-lazada-*` vì IM API chưa trả session chính thức tương ứng, nên chưa xóa bừa dữ liệu gốc

##### Trạng thái phase

- `Đã xong`: bỏ hẳn automation local cho Lazada chat, chặn helper local, ép core transport về `api/off`, kiểm thật `mark read`, kiểm `dry_run` gửi text, dọn lớp ưu tiên session chính thức trong danh sách chat.
- `Đang làm dở`: gửi text live từ OMS với câu test an toàn đã chốt; dọn nốt các thread lịch sử chỉ còn `automation-lazada-*`.
- `Bị khóa an toàn`: chưa gửi live tin nhắn test ra khách thật trong lượt này để tránh tạo tin nhắn ngoài ý muốn; mới dừng ở `dry_run` và `mark read` thật.

##### Shop có API

- Lazada có app IM + token: chỉ đi `api_chat_worker`, không mở Chrome, `mark read` chạy qua `/im/session/read`, `send text` đã kiểm payload `/im/message/send` ở `dry_run`.
- Shopee có API: không đổi, vẫn ưu tiên `api_chat_worker`.

##### Shop không có API

- Chỉ còn Shopee/TikTok đi Chrome fallback/local helper.
- Lazada không còn fallback local; thiếu token/quyền thì khóa sync mới và chỉ giữ dữ liệu đã lưu.

##### Vấn đề để tiếp tục

- Chốt một câu test an toàn để gửi live từ OMS rồi xác nhận `send text` Lazada thật.
- Dọn tiếp dữ liệu cũ `automation-lazada-*` cho các thread mà IM API vẫn chưa trả session chính thức.
- Nếu muốn sạch sâu hơn nữa, cần thêm một lượt repair theo `canonical_conversation_id` + buyer/session metadata trực tiếp trong D1.

#### 2026-05-07 - thêm tìm kiếm và đồng bộ sản phẩm ngay trong tab Sản phẩm của chat

##### Việc đã làm

- Thêm ô tìm trực tiếp trong tab `Sản phẩm` của trang chat, không bắt đội vận hành phải mở modal riêng mới lọc được catalog.
- Ô tìm gọi lại `/api/chat/products` theo đúng `id` hội thoại đang mở để lọc theo `SKU / item_id / tên sản phẩm` trên full catalog API của đúng shop/sàn.
- Thêm nút `Đồng bộ sản phẩm` ngay trong panel phải; nút này gọi `/api/products/sync-api-products` theo đúng `platform + shop` của hội thoại đang chat rồi nạp lại context sau khi đồng bộ xong.
- Vá lỗi poll nền làm mất state tìm kiếm: `openChatConversation(..., { silent: true })` chỉ còn reset panel catalog khi thực sự đổi sang hội thoại khác, không xóa ô tìm khi chỉ refresh cùng thread.

##### Kiểm tra cú pháp

- `node --check apps/fe/js/dashboard/chat.js` pass.

##### Deploy

- Frontend production: `2e9961c9-dc90-4b87-b50e-4f743697392b`

##### Kiểm production thật

- Chrome thật qua CDP `127.0.0.1:9333`, mở production `chat-marketplace` với cache-bust mới.
- Tab `Sản phẩm` của hội thoại `Shopee · chihuy1984` hiện:
  - ô tìm `Tìm tên sản phẩm, SKU, mã item...`
  - nút `Đồng bộ sản phẩm`
- Gọi trực tiếp `filterChatProductPanel('K46_CHAIXITVESINHBEP')` trên production:
  - panel giữ nguyên hội thoại đang mở
  - sau khoảng 2 giây hiện `1/1 sản phẩm khớp · 211 sản phẩm API`
  - không còn bị poll nền xóa ô tìm như trước
- Bấm `Đồng bộ sản phẩm` trên production:
  - panel trả note `Đã đồng bộ 87 sản phẩm · 157 phân loại cho chihuy1984.`
  - catalog sau sync vẫn hiển thị ngay trong tab `Sản phẩm`

##### Trạng thái phase

- `Đã xong`: thêm tìm kiếm và đồng bộ catalog ngay trong tab `Sản phẩm` của chat; giữ ổn định state tìm kiếm khi poll nền reload cùng hội thoại.
- `Đang khóa`: TikTok vẫn không có API sản phẩm nên nút sync chỉ là thông báo trạng thái, không giả lập đồng bộ API.

##### Shop có API

- Shopee/Lazada có token API: nút `Đồng bộ sản phẩm` kéo lại catalog thật theo shop đang chat rồi nạp lại panel.

##### Shop không có API

- TikTok hoặc shop thiếu token: panel vẫn cho xem dữ liệu đã lưu nếu có, nhưng nút sync bị khóa và báo rõ chưa có API sản phẩm hợp lệ.

##### Bước tiếp theo

- Nếu muốn thao tác dày hơn, nên thêm luôn nút `Mở kho đầy đủ` trong panel để mở modal catalog lớn mà vẫn giữ nguyên query đang lọc.

#### 2026-05-07 - ổn định timeout AI draft Gemini trên chat production

##### Việc đã làm

- Sửa `apps/worker-api/src/routes/chat.js` để luồng AI draft:
  - có timeout riêng từng key Gemini bằng `AbortController`
  - xoay key theo vòng tròn thay vì luôn đập từ key đầu tiên
  - chỉ thử tối đa `3` key mỗi lượt để không treo cả request quá lâu
  - rút gọn context prompt: giảm lịch sử chat, knowledge, catalog và advisory trước khi gọi Gemini
- Sửa `apps/fe/js/dashboard/chat.js`:
  - tăng timeout route `/api/chat/ai-draft` lên `40s`
  - ghi rõ trên UI khi hệ thống đang dùng `local-fallback`, không để CSKH hiểu nhầm là Gemini vẫn đang chạy bình thường

##### Kiểm tra cú pháp

- `node --check apps/worker-api/src/routes/chat.js` pass.
- `node --check apps/fe/js/dashboard/chat.js` pass.

##### Deploy

- Worker production cuối: `4bda45ec-84be-4f51-9541-23f28e55cc02`
- Frontend production cuối: `d9f674ca-25d2-4559-8f85-12cc8c4fd9fe`

##### Kiểm production thật

- Dùng Chrome thật qua CDP `127.0.0.1:9333`, mở production `chat-marketplace` với cache-bust mới rồi gọi trực tiếp `generateChatAiReply()` trên hội thoại thật.
- Trước khi siết số lượt thử key:
  - cùng hội thoại Shopee `id=80418` từng ghi nhận `33283 ms` rồi mới rơi về `provider=local-fallback`
  - đây là dấu hiệu request bị kéo dài dây chuyền qua quá nhiều key Gemini
- Sau bản vá cuối:
  - hội thoại Shopee `id=80418` chạy lặp `3` lần liên tiếp: `4745 ms`, `7990 ms`, `6679 ms`
  - cả `3` lượt đều trả `provider=gemini`
- Ca fallback vẫn được giữ an toàn:
  - hội thoại TikTok `id=83995` trả khoảng `20866 ms`
  - `provider=local-fallback`
  - UI production hiện rõ dòng `Gemini chưa phản hồi kịp nên hệ thống đang dùng mẫu an toàn nội bộ`
- Kiểm lại bản frontend cuối:
  - hội thoại Shopee `id=80418` trả draft Gemini khoảng `7302 ms`
  - trạng thái web hiển thị `AI đã tạo bản nháp và qua bộ lọc...`
  - tone trạng thái chuyển `muted` khi rơi về `local-fallback`

##### Trạng thái phase

- `Đã xong`: timeout từng key Gemini, xoay key khi chậm/lỗi, nới timeout web và cắt gọn context AI; UI production đã báo rõ khi đang dùng fallback an toàn.
- `Đang làm dở`: phase 2 `AI auto-reply thật`; chưa mở tự gửi live.
- `Bị khóa an toàn`: nếu cả các key Gemini đều chậm/lỗi thì hệ thống vẫn chặn ở mức draft và rơi về mẫu nội bộ, không tự gửi.

##### Shop có API

- Shopee/Lazada có API chat vẫn đi luồng API chat như cũ; phần AI draft chỉ hỗ trợ soạn nội dung và nay ổn định hơn ở production.

##### Shop không có API

- TikTok hoặc shop thiếu API chat vẫn dùng luồng chat fallback hiện có; nếu Gemini chậm thì vẫn rơi về mẫu an toàn nội bộ và giữ nguyên guard.

##### Bước tiếp theo

- Nếu muốn giảm timeout thêm nữa, cần tách riêng quick-reply intent để các câu hỏi lặp phổ biến không phải gọi full Gemini context.
- Sau đó mới nối sang phase `AI auto-reply thật` có điều kiện kích hoạt, log và nút dừng.

#### 2026-05-07 - tab Đơn hàng trong chat: sync nền theo shop API, nút sync tay và phân nhóm khớp

##### Việc đã làm

- Tách `apps/worker-api/src/core/chat-order-context-core.js` để gom chung capability `shop có API / shop không API`, nhãn nguồn dữ liệu đơn hàng và trạng thái `Đơn khớp chắc / Đơn khớp mềm`.
- Sửa `apps/worker-api/src/routes/chat.js`:
  - context chat trả thêm `order_context` và `soft_orders`
  - khớp cứng trước theo `mã đơn trong chat / thẻ đơn từ API chat`
  - nếu chưa khớp cứng mới khớp mềm theo `customer_name / customer_phone` cùng `platform + shop`
  - lấy mốc `latest_shop_sync_at` và `total_shop_orders` từ `orders_v2` để quyết định có cần sync nền lại không
- Sửa `apps/fe/js/dashboard/chat.js`:
  - tab `Đơn hàng` hiển thị rõ nguồn `Đơn hàng API / Tham chiếu OMS`
  - chỉ shop có API mới có nút `Đồng bộ đơn hàng`
  - chia card `Đơn khớp chắc` và `Đơn khớp mềm, cần kiểm tra`
  - sync tay và sync nền đều chỉ kéo đúng `platform + shop` qua route advanced features
- Sửa `apps/worker-api/src/index.js` giữ thêm alias `/api/features` và `/api/actions` về `handleAdvancedApiFeatures` để frontend/cache cũ không rơi `404 Not found`.

##### Kiểm tra cú pháp

- `node --check apps/worker-api/src/core/chat-order-context-core.js` pass.
- `node --check apps/worker-api/src/routes/chat.js` pass.
- `node --check apps/worker-api/src/index.js` pass.
- `node --check apps/fe/js/dashboard/chat.js` pass.

##### Deploy

- Worker production cuối: `43f06cc8-ef08-4aac-9ac7-241c1827af89`
- Frontend production cuối: `695da0aa-94fa-41f9-9597-c13f7f7069b3`

##### Kiểm production thật

- Dùng Chrome thật qua CDP `127.0.0.1:9333`, mở production `chat-marketplace`.
- Case shop có API:
  - backend tìm được hội thoại Shopee `id=102883`, shop `chihuy1984`
  - `order_context` production trả:
    - `can_sync=true`
    - `source_label=Đơn hàng API`
    - `match_state_label=Đơn khớp chắc`
    - `hard_count=1`
  - tab `Đơn hàng` trên web hiển thị:
    - nguồn dữ liệu `Đơn hàng API. Đơn khớp chắc.`
    - nút `Đồng bộ đơn hàng`
    - card `Đơn khớp chắc`
  - gọi nhánh sync nền `auto=true` và sync tay đều thành công:
    - `fetched=80`
    - `imported_orders=80`
    - `imported_items=82`
    - note trên web hiển thị `Đã đồng bộ 80 đơn, lưu 80 đơn và 82 dòng sản phẩm cho chihuy1984.`
- Case shop không API:
  - backend tìm được hội thoại TikTok `id=83995`, shop `0909128999`
  - `order_context` production trả:
    - `can_sync=false`
    - `source_label=Tham chiếu OMS`
    - `match_state_label=Chưa khớp đơn`
  - tab `Đơn hàng` trên web hiển thị:
    - nguồn dữ liệu `Tham chiếu OMS. Chưa khớp đơn.`
    - nút disabled `Chưa có API đơn hàng`
    - không hiện bừa đơn mới nhất của shop

##### Trạng thái phase

- `Đã xong`: tab `Đơn hàng` trong chat đã tách rõ shop API / không API, có nút sync tay cho shop API, có nhánh sync nền theo `platform + shop`, có phân nhóm `Đơn khớp chắc / Đơn khớp mềm, cần kiểm tra`.
- `Đã xong`: vá lỗi production `Not found` khi bấm sync do frontend gọi `/api/features` chưa có route; nay frontend đi route chuẩn và worker giữ alias tương thích.
- `Đang làm dở`: chưa có nút `Nhắn khách` từ OMS nhảy thẳng sang hội thoại tương ứng; chưa có resolver dùng `buyer_id` vì `orders_v2` hiện chưa có buyer id chuẩn để dùng chung.
- `Bị khóa an toàn`: nếu chưa khớp chắc thì vẫn không tự lôi đơn mới nhất khác khách vào panel.

##### Shop có API

- Shopee/Lazada có API đơn hàng: tab `Đơn hàng` cho phép sync tay và sync nền incremental theo đúng `platform + shop`; context đọc lại từ `orders_v2` và `order_items`.

##### Shop không có API

- TikTok hoặc shop thiếu token/order API: tab `Đơn hàng` chỉ đọc OMS hiện có hoặc fallback riêng, nút sync bị khóa và hiện rõ `Chưa có API đơn hàng`.

##### Bước tiếp theo

- Nối nút `Nhắn khách` từ OMS sang đúng hội thoại chat theo `platform + shop + order resolver`.
- Nếu muốn tăng độ chính xác khớp mềm, cần bổ sung `buyer_id` chuẩn vào luồng import `orders_v2` rồi mới mở rộng thêm rule match.

#### 2026-05-07 - Lazada 2 app riêng: UI quản trị `API chính` và `Chat API`

##### Việc đã làm

- Sửa `apps/worker-api/src/core/marketplace-shop-capability-core.js` để `api-configs` trả thêm:
  - `has_chat_access_token`
  - `has_chat_refresh_token`
  - `chat_token_expire_at`
  - `chat_api_connected_at`
  - `chat_api_refresh_expire_at`
  - `chat_last_api_refresh_at`
- Sửa `apps/worker-api/src/routes/shops.js`:
  - thêm route `POST /api/shops/disconnect-chat-api`
  - chỉ xóa bộ token chat Lazada (`chat_access_token`, `chat_refresh_token`, `chat_token_expire_at`, `chat_api_*`)
  - không đụng vào `access_token` Lazada API chính
- Sửa `apps/fe/js/admin/var-shops.js`:
  - dòng Lazada trong `Kết nối & Đồng bộ` tách thành 2 khối `Lazada API chính` và `Lazada Chat API`
  - hiển thị hạn token từng app
  - thêm nút `Gia hạn Lazada`, `Gia hạn chat`, `Đồng bộ chat`, `Ngắt API chính`, `Ngắt chat`
  - `Đồng bộ chat` gọi thật `/api/chat/api-sync` theo đúng shop Lazada
- Sửa `apps/fe/js/dashboard/chat.js`:
  - `Cài đặt chat` hiển thị riêng khối `Lazada Chat API` trong từng shop Lazada
  - phân biệt `đã kết nối / sắp hết hạn / đã hết hạn`
  - thêm nút `Kết nối lại Chat API`, `Đồng bộ chat`, `Ngắt chat`
  - giữ lại thông báo kết quả sau khi modal refresh, không bị trả về câu nhắc mặc định ngay

##### Kiểm tra cú pháp

- `node --check apps/worker-api/src/core/marketplace-shop-capability-core.js` pass.
- `node --check apps/worker-api/src/routes/shops.js` pass.
- `node --check apps/fe/js/admin/var-shops.js` pass.
- `node --check apps/fe/js/dashboard/chat.js` pass.
- `wrangler deploy --dry-run` pass cho cả worker và frontend trước khi deploy thật.

##### Deploy

- Worker production cuối: `9e47a616-ccf6-4cf8-8463-23db821851e0`
- Frontend production cuối: `15ba4a5a-eb95-4cef-bfcf-49571077b071`

##### Kiểm production thật

- Gọi production `GET /api/shops/api-configs`:
  - shop Lazada `kinhdoanhonlinegiasoc@gmail.com` đã trả đủ:
    - `has_chat_access_token=1`
    - `has_chat_refresh_token=1`
    - `chat_token_expire_at=2026-06-06T08:43:54.476Z`
    - `chat_api_connected_at=2026-05-07 08:43:55`
    - `chat_api_refresh_expire_at=2026-11-03T08:43:54.476Z`
- Gọi production `GET /api/chat/shops`:
  - shop Lazada có `transport=api`
  - `chat_api_status=ready`
  - `conversations=27`
- Kiểm bằng Chrome thật qua CDP `127.0.0.1:9333` trên production `admin-products.html#shops`:
  - dòng Lazada hiện 2 khối riêng `Lazada API chính` và `Lazada Chat API`
  - khối chat hiện đúng:
    - `✅ Chat API đã kết nối`
    - `Token chat còn 29 ngày 19 giờ`
    - `Gia hạn chat còn 179 ngày 19 giờ`
  - nhóm nút hiện đủ:
    - `🔗 Gia hạn Lazada`
    - `💬 Gia hạn chat`
    - `Đồng bộ chat`
    - `Ngắt chat`
- Mở thật route reconnect chat:
  - `https://huyvan-worker-api.nghiemchihuy.workers.dev/api/auth/lazada/chat/url`
  - browser redirect đúng sang:
    - `https://auth.lazada.com/oauth/authorize?...client_id=138495...redirect_uri=.../channels/lazada/chat/callback`
- Kiểm bằng Chrome thật qua CDP trên production `chat-marketplace.html`:
  - `Cài đặt chat` của shop Lazada hiện khối `Lazada Chat API`
  - có đủ nút:
    - `Kết nối lại Chat API`
    - `Đồng bộ chat`
    - `Ngắt chat`
  - chạy thật `syncLazadaChatApiFromSettings(10)`:
    - guard status cuối giữ lại `Đã đồng bộ chat Lazada: 0 hội thoại · 0 tin nhắn.`
    - tone `chat-guard-status ok`

##### Trạng thái phase

- `Đã xong`: UI quản trị Lazada đã tách riêng `API chính` và `Chat API` ở cả `Kết nối & Đồng bộ` và `Cài đặt chat`.
- `Đã xong`: reconnect chat Lazada đã có đường đi vận hành rõ ràng trên production; không còn phải nhớ link ẩn.
- `Đã xong`: sync chat Lazada từ `Cài đặt chat` đã bấm thật và báo kết quả rõ.
- `Đang làm dở`: chưa mở gửi text live Lazada qua IM API cho khách thật.
- `Bị khóa an toàn`: chưa bấm `Ngắt chat` trên production đang chạy để tránh tự xóa token đang dùng; mới kiểm thật bằng route reconnect và sync read-only.

##### Shop có API

- Lazada có 2 app riêng:
  - `API chính`: đơn hàng / sản phẩm / logistics / finance
  - `Chat API`: IM Chat
- UI production hiện đã tách rõ từng app, từng hạn token và từng nút vận hành.

##### Shop không có API

- Không đổi: chỉ đi luồng tham chiếu OMS hoặc fallback riêng, không gắn nhãn `đồng bộ API`.

##### Bước tiếp theo

- Thêm nút `Nhắn khách` từ OMS sang đúng hội thoại theo `platform + shop + order resolver`.
- Chuyển phần phí sàn về `API-first` tuyệt đối cho shop có API; chỉ dùng `cost setting` khi bucket đó không lấy được từ API hoặc là chi phí nội bộ.

#### 2026-05-07 - chat cleanup Shopee: bỏ `Shopee gom...`, FAQ hệ thống và placeholder đa ngôn ngữ

##### Việc đã làm

- Sửa `apps/worker-api/src/routes/chat.js` để chặn ngay từ lõi các row Shopee không phải tin chat thật:
  - `bundle_message` kiểu `Shopee gom ... tin tự động trong phiên chat`
  - cụm FAQ hệ thống `new_faq / faq_liveagent / Chat với Người bán`
  - prompt đánh giá đa ngôn ngữ chứa `{placeholder}` và `Shopee Coins`
- Luồng sync Shopee không còn dùng cách mò mảng con dài nhất cho `message_list`; nay ưu tiên đúng path top-level `response.message_list / response.messages` để khỏi kéo nhầm mảng template con.
- Luồng webhook Shopee gặp `bundle_message` sẽ bỏ row tóm tắt giả và backfill lại hội thoại qua API thay vì ghi đè vào luồng chat.
- Sửa `apps/fe/js/dashboard/chat.js` để preview và thread chỉ hiển thị tin chat thật; nếu còn row hệ thống cũ thì UI cũng tự ẩn, không làm đội CSKH đọc nhầm.
- Dọn dữ liệu bẩn production D1:
  - xóa `41` row rác Shopee gồm `Shopee gom ...`, `new_faq`, `faq_liveagent`, `Chat với Người bán`, `{placeholder}`
  - dựng lại `last_message / last_message_at` cho `166` hội thoại Shopee từ tin còn lại

##### Kiểm tra cú pháp

- `node --check apps/worker-api/src/routes/chat.js` pass.
- `node --check apps/fe/js/dashboard/chat.js` pass.

##### Deploy

- Worker production cuối: `9faebd2a-bf84-4651-8482-5c9cef023799`
- Frontend production cuối: `747742f0-2611-496d-b906-db5543630b3b`

##### Đã kiểm tra thực tế

- Chạy thật production `POST /api/chat/sync` với `limit=120`:
  - `scanned=120`
  - `inserted=0`
  - xác nhận webhook cũ không tái sinh lại row rác
- Kiểm production D1 sau cleanup:
  - `bundle_summary_rows=0`
  - `placeholder_rows=0`
  - `faq_rows=0`
- Dùng Chrome thật qua CDP `127.0.0.1:9333`, mở production `chat-marketplace.html` và kiểm lại đúng 2 hội thoại lỗi:
  - `tangtu1992`
  - `mumcuacun`
- Kết quả trên web thật:
  - không còn `Shopee gom ... tin tự động trong phiên chat`
  - không còn `{placeholder}`
  - không còn `Chat với Người bán`
  - không còn cụm `Shopee Coins`
  - preview hội thoại đã quay về tin khách thật

##### Trạng thái phase

- `Đã xong`: chặn tái sinh dữ liệu rác chat Shopee từ cả sync API lẫn webhook.
- `Đã xong`: dọn sạch row rác cũ trên production để UI không còn báo lỗi giả nữa.
- `Đã xong`: OMS không còn ẩn kiểu “gom tin” làm shop không biết AI/chat đã trao đổi gì; luồng chat hiện lại tin thật còn lưu trong D1.
- `Đang làm dở`: chưa truy nguyên được chính xác khối tiếng Anh trong ảnh `Lịch sử Hỏi - Đáp` từ screenshot 3 ở ngoài sàn; trong OMS đã xác nhận và dọn được lớp dữ liệu cùng nhóm `FAQ/prompt hệ thống`.
- `Bị khóa an toàn`: chưa mở auto-reply gửi live hàng loạt; vẫn ưu tiên để người vận hành nhìn rõ nội dung trước.

##### Shop có API

- Shopee có API/chat token: sync và webhook nay chỉ lưu tin chat thật, bỏ prompt hệ thống.
- Lazada có API chat riêng: giữ nguyên luồng IM API như phase trước, không fallback Chrome.

##### Shop không có API

- TikTok hoặc shop thiếu API chat: vẫn đi fallback/browser riêng như cũ, nhưng lớp UI mới cũng sẵn sàng ẩn bớt tin hệ thống nếu có.

##### Bước tiếp theo

- Truy dấu riêng ảnh `Lịch sử Hỏi - Đáp` screenshot 3 nếu còn xuất hiện ngoài OMS để xác nhận đó là dữ liệu platform-side hay còn một nhánh local helper chưa chặn hết.
- Quay lại phase `phí sàn API-first` và nút `Nhắn khách` từ đơn hàng sau khi chat đã ổn định lại.

#### 2026-05-07 - OMS phí sàn phase 1 API-first trên production

##### Việc đã làm

- Vá `apps/worker-api/src/core/order-fee-phase1-core.js` để nếu đơn đã có `order_fee_details` thật trong D1 thì OMS vẫn ưu tiên coi là `API-first`, kể cả khi bảng capability của shop chưa refresh kịp.
- Giữ rule phase 1 theo đúng hướng đã chốt:
  - shop có API: ưu tiên `Phí sàn từ API` + `Thuế/khấu trừ từ API`, bucket nào thiếu mới lấy `cost setting` và đưa vào `Ước tính còn thiếu`
  - shop không API: toàn bộ đi `cost setting`, gắn nhãn rõ `Phí cost setting`
- Sửa `apps/fe/js/modules/oms-render.js` để popup phí trên OMS không còn đọc nhánh cũ `fee_platform / fee_service` theo kiểu gom tay nữa; nay đọc trực tiếp `fee_breakdown` từ backend và hiển thị 4 nhóm:
  - `Phí sàn từ API`
  - `Thuế/khấu trừ từ API`
  - `Chi phí nội bộ`
  - `Ước tính còn thiếu`
- Bổ sung ghi chú phase 1 ngay trong popup:
  - badge `Phí API thật / Phí API + ước tính / Phí cost setting`
  - note nguồn dữ liệu
  - chênh lệch giữa `orders_v2` cũ và breakdown phase 1 nếu có
- Bump cache frontend qua:
  - `apps/fe/js/oms-dashboard/oms-main.js`
  - `apps/fe/pages/oms-dashboard.html`
- Chạy cleanup production `POST /api/orders/cleanup-fee-phase1` để ghi lại `fee/profit_real/profit_invoice` cho các đơn đang bị lệch.

##### Kiểm tra cú pháp

- `node --check apps/worker-api/src/core/order-fee-phase1-core.js` pass.
- `node --check apps/fe/js/modules/oms-render.js` pass.
- `node --check apps/fe/js/oms-dashboard/oms-main.js` pass.

##### Deploy

- Worker production cuối: `d5be85a7-959f-4906-8722-ccf59a2f961b`
- Frontend production cuối: `634d2438-8317-4890-81d8-d7a919c7a663`

##### Đã kiểm tra thực tế

- Gọi thật production `POST /api/orders/cleanup-fee-phase1`:
  - `scanned=9578`
  - `updated=1404`
  - `mode_stats.api=853`
  - `mode_stats.mixed=5263`
  - `mode_stats.estimate=3462`
- Gọi thật production `GET /api/orders?page=1&limit=3` xác nhận response OMS đã có:
  - `fee_breakdown.groups`
  - `fee_breakdown.totals`
  - `fee_display_total`
  - `fee_display_status`
  - `fee_display_note`
- Dùng Chrome thật qua CDP `127.0.0.1:9333`, mở production `oms-dashboard` và bấm popup phí trên đơn thật:
  - Case shop có API `Shopee / chihuy1984 / order_id=260507S7BGNWY9`
    - badge hiện `Phí API + ước tính`
    - popup hiện đúng:
      - `Phí sàn từ API`
      - `Thuế/khấu trừ từ API`
      - `Ước tính còn thiếu`
    - dữ liệu đơn này hiển thị:
      - `api_fee=12.310đ`
      - `api_tax=735đ`
      - `estimate=4.900đ`
      - `total=17.945đ`
  - Case shop không API `Shopee / phambich2312 / order_id=260507R6SVTSPU`
    - badge hiện `Phí cost setting`
    - popup ghi rõ `Shop chưa có API phí sàn. OMS đang lấy toàn bộ phí từ cost setting.`
    - toàn bộ breakdown nằm trong nhóm `Ước tính còn thiếu`

##### Trạng thái phase

- `Đã xong`: OMS phase 1 `API-first` đã chạy thật trên production, popup phí đọc từ core breakdown thay vì nhánh cũ.
- `Đã xong`: dữ liệu bẩn `orders_v2` lệch giữa nhánh cũ và phase 1 đã được cleanup thật cho `1404` đơn.
- `Đang làm dở`: phase 2 thay `calcProfit()` legacy và các route cũ để các màn khác không tái sinh pha trộn `API + cost setting`.
- `Bị khóa an toàn`: Lazada Finance transaction detail vẫn chưa có dữ liệu production thật vì app production còn thiếu quyền `/finance/transaction/details/get`.

##### Shop có API

- Shopee có Payment API / escrow detail:
  - OMS đã ưu tiên bucket phí thật và thuế thật từ `order_fee_details`
  - phần thiếu như `fee_ads` nếu API chưa trả sẽ đi `cost setting` và bị dán nhãn `Ước tính còn thiếu`
- Lazada có API chính:
  - core đã sẵn cho `order_fee_details`
  - nhưng production còn chờ quyền Finance transaction detail nên hiện tại OMS chỉ có thể `API-first` khi đã có bucket thật trong D1; phần thiếu vẫn rơi về ước tính

##### Shop không có API

- Shop không có API phí sàn vẫn dùng `cost setting`, hiển thị rõ `Phí cost setting`, không giả là `Phí API`.

##### Bước tiếp theo

- Phase 2: thay `calcProfit()` trong `apps/worker-api/src/utils/db.js` và các route legacy để toàn hệ thống dùng chung source of truth phase 1, không còn tái sinh giá trị cũ vào `orders_v2`.
- Sau đó mới quay lại nút `Nhắn khách` từ OMS sang đúng hội thoại hoặc tạo hội thoại mới khi chưa có thread.

#### 2026-05-07 - chat order context: vá khớp mềm theo tên buyer thật trong message

##### Việc đã làm

- Vá `apps/worker-api/src/routes/chat.js` để core khớp đơn của chat không còn chỉ tin `conversation.buyer_name` nữa.
- Nếu row hội thoại API bị lưu lệch thành `buyer_name = buyer_id số`, backend sẽ quét lại `sender_name` của tin buyer trong thread để dựng `buyer lookup` chuẩn trước khi khớp đơn OMS.
- Route `GET /api/chat/context` cũng làm giàu lại `conversation.buyer_name` từ message buyer mới nhất, để UI chat và core khớp đơn cùng đọc một nguồn tên khách.
- Giữ nguyên rule an toàn:
  - khớp cứng theo mã đơn hoặc thẻ đơn nếu có
  - chỉ khi không có khớp cứng mới mở `Đơn khớp mềm, cần kiểm tra`
  - không tự lôi đơn mới nhất khác khách vào panel

##### Kiểm tra cú pháp

- `node --check apps/worker-api/src/routes/chat.js` pass.

##### Deploy

- Worker production cuối: `5685853c-8959-47da-9c08-99832d91f5b4`
- Frontend không cần deploy thêm trong phase này vì UI production đã có sẵn nhánh render `Đơn khớp mềm`; lỗi nằm ở dữ liệu context từ backend.

##### Đã kiểm tra thực tế

- Gọi production `GET /api/chat/context?platform=shopee&shop=chihuy1984&conversation_id=730346497255025858`:
  - `conversation.buyer_name = tangtu1992`
  - `order_context.match_state = soft`
  - `order_context.soft_count = 1`
  - `soft_orders[0].order_id = 260507R23466HH`
- Gọi production `GET /api/orders?platform=shopee&shop=chihuy1984&search=tangtu1992&page=1&page_size=20` để đối chiếu source of truth OMS:
  - có thật đơn `260507R23466HH`
  - `customer_name = tangtu1992`
- Dùng Chrome thật qua CDP `127.0.0.1:9333`, mở production `chat-marketplace` với cache tắt và vào đúng hội thoại `tangtu1992`:
  - tab `Đơn hàng` hiện `Nguồn dữ liệu đơn hàng: Đơn hàng API. Đơn khớp mềm, cần kiểm tra.`
  - hiện đúng card đơn `260507R23466HH`
  - hiện đúng trạng thái `đã hoàn thành`
  - không còn rơi về màn `Chưa khớp đơn` như case người dùng báo

##### Trạng thái phase

- `Đã xong`: vá lỗi shop có API bấm `Đồng bộ đơn hàng` nhưng hội thoại vẫn trống do `buyer_name` conversation bị lệch thành id số.
- `Đã xong`: xác nhận trên web production thật case `tangtu1992` đã nhìn thấy đơn `260507R23466HH` trong tab `Đơn hàng`.
- `Đang làm dở`: vẫn còn cần dọn riêng nhánh Shopee system notification `join`/JSON lọt vào preview hội thoại ở vài case khác.

##### Shop có API

- Shopee/Lazada có API đơn hàng: tab `Đơn hàng` nay khớp lại được cả khi tên khách chỉ còn nằm trong message buyer, không bắt buộc row hội thoại phải giữ đúng `buyer_name` ngay từ đầu.

##### Shop không có API

- Không đổi: TikTok hoặc shop thiếu API đơn hàng vẫn chỉ đọc OMS hiện có hoặc fallback riêng; không gắn nhãn `Đồng bộ API`.

##### Bước tiếp theo

- Làm phase dọn dữ liệu chat Shopee `notification_type=join` và placeholder debug để preview hội thoại không còn lẫn event hệ thống.
- Sau đó mới quay lại cụm `Nhắn khách` từ OMS, gồm cả nhánh tạo hội thoại mới khi chưa có thread.

#### 2026-05-07 - calcProfit legacy dùng chung phase 1 và nút `Nhắn khách` từ OMS seed hội thoại mới

##### Việc đã làm

- Sửa `apps/worker-api/src/core/order-fee-phase1-core.js` để phase 1 không chỉ phục vụ popup OMS nữa mà trở thành nguồn số liệu chung cho:
  - `calcProfit()` legacy
  - route `orders`
  - route `api-sync`
  - `dashboard priceCalc`
- Thêm các helper chung:
  - `buildOrderFeePhase1Context(...)`
  - `applyOrderFeePhase1ToOrderRow(...)`
  - `buildOrderFeePhase1ProfitResult(...)`
- Đổi `apps/worker-api/src/utils/db.js` để `calcProfit(order, cfg)` không còn tự pha bucket phí bằng tay; nay trả thẳng kết quả từ `order-fee-phase1-core`.
- Bỏ nhánh vá cục bộ bị trùng trong `apps/worker-api/src/routes/orders.js`; route OMS cũ nay đọc chung một source of truth phase 1.
- Mở rộng `apps/worker-api/src/routes/chat.js` cho nút `💬 Nhắn khách` từ OMS:
  - nếu đã có hội thoại thì mở đúng thread
  - nếu chưa có hội thoại thì tạo `oms_order_seed` theo `platform + shop + order`
  - trả về cảnh báo rõ theo từng sàn để UI biết khi nào cần fallback local
- Sửa `apps/fe/js/dashboard/chat.js` để nhánh `created` vẫn được coi là mở thành công, prefill câu mở đầu và giữ guard đúng ngữ cảnh.
- Làm sạch script kiểm thử thực tế `scripts/check-order-chat-resolver-cdp.mjs` để kiểm được cả nhánh `hard / soft / created` trên production.
- Thêm script `scripts/check-oms-fee-phase1-cdp.mjs` để kiểm popup phí thật trên OMS bằng Chrome CDP, không chỉ nhìn JSON API.

##### Kiểm tra cú pháp

- `node --check apps/worker-api/src/core/order-fee-phase1-core.js` pass.
- `node --check apps/worker-api/src/utils/db.js` pass.
- `node --check apps/worker-api/src/routes/orders.js` pass.
- `node --check apps/worker-api/src/routes/chat.js` pass.
- `node --check apps/fe/js/dashboard/chat.js` pass.
- `node --check apps/fe/js/modules/oms-actions.js` pass.
- `node --check scripts/check-order-chat-resolver-cdp.mjs` pass.
- `node --check scripts/check-oms-fee-phase1-cdp.mjs` pass.

##### Deploy

- Worker production: `d29c1836-5cf6-419f-a1d1-d37d4f1a4622`
- Frontend production: `69912914-76a3-47d0-bd09-eb89e8c59fe2`

##### Đã kiểm tra thực tế

- Dùng Chrome thật qua CDP `127.0.0.1:9333`, mở production `oms-dashboard` và `chat-marketplace`, thao tác trực tiếp trên web thật.
- Kiểm popup phí OMS cho nhánh shop có API:
  - production render badge `Phí API + ước tính: 26.810đ`
  - dropdown hiện đúng 3 nhóm `Phí sàn từ API 19.140đ`, `Thuế/khấu trừ từ API 1.170đ`, `Ước tính còn thiếu 6.500đ`
  - có ghi chú phase 1 về phần bucket còn thiếu đang lấy từ `cost setting`
- Kiểm popup phí OMS cho nhánh shop không API:
  - đơn `260507R6SVTSPU` của `phambich2312` hiện `Phí cost setting: 33.420đ`
  - dropdown chỉ còn nhóm `Ước tính còn thiếu`, không giả là phí API
- Kiểm nút `💬 Nhắn khách` nhánh đã có hội thoại:
  - đơn `260507R23466HH`
  - resolver trả `match_type=hard`
  - web production mở đúng hội thoại `tangtu1992`
  - ô soạn được prefill `Dạ shop đang liên hệ lại về đơn 260507R23466HH...`
- Kiểm nút `💬 Nhắn khách` nhánh chưa có hội thoại:
  - đơn `260507RDRRDHK4`
  - resolver trả `match_type=created`
  - backend seed hội thoại `automation-shopee-seed-or6a3c`
  - web production mở đúng thread mới, prefill câu mở đầu và hiện guard `nếu Shopee API chưa có buyer_id thật thì hệ thống sẽ fallback automation local khi bấm Gửi`

##### Trạng thái phase

- `Đã xong`: `calcProfit()` legacy và các route cũ đã dùng chung source of truth phase 1; OMS production vẫn render đúng popup phí cho cả shop API và shop không API.
- `Đã xong`: nút `💬 Nhắn khách` từ OMS đã mở đúng hội thoại hoặc seed hội thoại mới khi chưa có thread.
- `Đã xong`: nhánh tạo hội thoại mới đã kiểm thật trên production, không còn dừng ở mức chỉ trả cảnh báo rồi đứng im.
- `Đang làm dở`: chưa gửi live từ hội thoại seed mới trong case Shopee thiếu `buyer_id`; hiện tại mới mở thread + prefill + guard đúng để nhân viên kiểm rồi gửi.
- `Bị khóa an toàn`: Lazada vẫn chỉ được gửi chat chính thức khi IM session/token hợp lệ; seed thread không vượt qua guard này.

##### Shop có API

- Shop có API phí sàn:
  - bucket phí thật và thuế thật lấy từ `order_fee_details`
  - bucket thiếu mới rơi vào `Ước tính còn thiếu`
  - `calcProfit()` cũ không còn tự pha logic riêng nên các route cũ và OMS đọc cùng một lõi
- Shop có API chat:
  - nếu đã có hội thoại thật thì OMS mở thẳng đúng thread
  - nếu chưa có thread thì OMS seed hội thoại mới để đội CSKH bắt đầu xử lý ngay
  - Shopee seed thread vẫn báo rõ khả năng fallback local nếu chưa có `buyer_id`

##### Shop không có API

- Shop không có API phí sàn:
  - vẫn dùng `cost setting`
  - UI ghi rõ `Phí cost setting`, không gắn nhãn API
- Shop không có API chat:
  - OMS vẫn có thể seed hội thoại nội bộ để đội vận hành chuẩn bị câu trả lời
  - việc gửi thật vẫn đi theo fallback/browser riêng của từng sàn, không giả là realtime API

##### Bước tiếp theo

- Dọn phase dữ liệu chat hệ thống Shopee `notification_type=join` và placeholder debug còn sót, để preview/thread không lẫn event hệ thống.
- Sau đó mới quay lại nhánh gửi thật từ hội thoại seed mới, gồm:
  - Shopee seed thread + fallback local khi thiếu `buyer_id`
  - TikTok seed thread + automation local ổn định hơn, có chống quét lặp nội dung.

#### 2026-05-08 - TikTok chat dedupe thread-first và cleanup dữ liệu lặp

##### Việc đã làm

- Sửa `scripts/chat_automation_browser.py` để TikTok chỉ dùng `preview` làm tín hiệu phát hiện hội thoại đổi; khi đã mở sâu thread thì không nhập kép `preview + thread` nữa.
- Đổi fingerprint TikTok ở cả Python và Worker sang khóa theo `conversation_id + sender_type + nội dung/media`, không dùng `sent_at`, vì TikTok fallback thường gán lại thời gian lúc quét chứ không trả timestamp thật của bubble.
- Giữ cleanup theo conversation trong `apps/worker-api/src/routes/chat.js`, nhưng nay cleanup được cả dữ liệu lặp giữa nhiều lượt quét cũ và mới.
- Thêm script kiểm production `scripts/check-tiktok-chat-dedupe-cdp.mjs` để mở đúng hội thoại TikTok lỗi qua Chrome CDP, đọc preview/timeline và kiểm số dòng trùng.

##### Kiểm tra cú pháp

- `python -m py_compile scripts/chat_automation_browser.py` pass.
- `node --check apps/worker-api/src/routes/chat.js` pass.
- `node --check scripts/check-tiktok-chat-dedupe-cdp.mjs` pass.

##### Deploy

- Worker production: `bd9a45b2-1339-484b-b439-2d5dcac39fea`
- Helper local không cần restart service riêng; `/chat-sync` đang chạy `scripts/chat_automation_browser.py` mới theo từng request.

##### Kiểm production thật

- Gọi cleanup production lần 1 qua session admin:
  - `POST /api/chat/admin/cleanup-tiktok-duplicates`
  - `shop=0909128999`
  - `scanned=35`
  - `affected_conversations=8`
  - `deleted_messages=163`
- Sau khi đổi fingerprint bỏ `sent_at`, gọi cleanup production lần 2:
  - `scanned=35`
  - `affected_conversations=5`
  - `deleted_messages=153`
- Chạy lại automation TikTok thật qua helper local:
  - `POST http://127.0.0.1:8765/chat-sync`
  - `platform=tiktok`
  - `shop=0909128999`
  - `scan_mode=browser_thread_detail`
  - `expand_browser_viewport=true`
  - kết quả production:
    - `deep_scan=true`
    - `received_messages=5`
    - `accepted_messages=5`
    - `saved_messages=5`
- Mở lại production `chat-marketplace` bằng Chrome thật qua CDP, lọc `TikTok + t_thzy2`:
  - preview chỉ còn 1 câu cuối: `Mà giờ giao hàng không thành công Shipper hủy r nên là shop hoàn tiền lại giúp em với ạ`
  - timeline còn đúng `5` dòng thật
  - `duplicates=[]`
  - không còn lặp chuỗi `18:14 / 18:15 / 18:19 / 18:20 / 18:25 / 18:26 / 18:30 / 18:31 / 18:37 / 00:31`
  - screenshot kiểm thật lưu tại `E:/shophuyvan-analytics/tmp-tiktok-dedupe-verify-final.png`

##### Trạng thái phase

- `Đã xong`: khóa trùng TikTok ở đầu vào theo `thread-first`, bỏ nhập kép preview/thread, cleanup dữ liệu lặp trong D1, kiểm lại hội thoại lỗi trên production thật.
- `Đã xong`: shop TikTok không API vẫn đi browser fallback nhưng đã bớt import rác và không còn nhân bản cả cụm hội thoại sau mỗi lượt quét.
- `Đang làm dở`: vẫn còn cụm dữ liệu hệ thống/placeholder ở một số hội thoại Shopee, không cùng gốc với TikTok lặp.

##### Shop có API

- Không đổi trong phase này. Shop có API chat vẫn ưu tiên `api_chat_worker`, không đi qua nhánh dedupe TikTok fallback.

##### Shop không có API

- TikTok và các shop Shopee chưa có API chat chính thức vẫn dùng browser fallback.
- Riêng TikTok fallback nay:
  - preview chỉ để phát hiện hội thoại có thay đổi
  - thread là nguồn tin nhắn thật
  - cleanup nội bộ xóa row trùng trước khi CSKH nhìn trên web

##### Bước tiếp theo

- Dọn tiếp dữ liệu hệ thống Shopee `notification_type=join` và placeholder debug đang lọt vào timeline chat.
- Sau đó mới quay lại nhánh gửi thật từ hội thoại seed mới và phần ổn định TikTok/Shopee fallback sâu hơn nếu còn phát sinh thread lặp mới.


#### 2026-05-08 - D?n UI chat ??n h?ng, s?a font n?t Nh?n kh?ch v? ??a sync ra header

##### Vi?c ?? l?m

- S?a `apps/fe/js/modules/oms-render.js` ?? n?t m? chat t? OMS hi?n th? ??ng `Nh?n kh?ch`, kh?ng c?n l?i m? h?a ? c?t `Shop / KH`.
- S?a `apps/fe/js/dashboard/chat.js` ?? tab `??n h?ng` ch? c?n card d? li?u ??n, b? c?m note v?ng d?i v? b? toolbar sync kh?i panel ph?i.
- Th?m action sync ??n h?ng v?o header h?i tho?i b?ng class `chat-thread-sync-btn`; ch? hi?n khi shop c? API ??n h?ng.
- ?p header chat rerender l?i ngay sau khi context ??n h?ng t?i xong, k? c? khi thread seed ho?c thread ?t tin, ?? n?t sync kh?ng b? m?t do race gi?a messages/context.
- S?a `apps/fe/css/dashboard/dashboard.css` ?? header chat c? v?ng `chat-thread-controls` m?i, gi? b? c?c g?n cho desktop v? mobile.
- ??i d?ng meta trong card ??n sang d?u ph?n t?ch `|` ?? tr?nh l?i k? t? `?` ? runtime/CDP.

##### Ki?m tra c? ph?p

- `node --check apps/fe/js/dashboard/chat.js` pass.
- `node --check apps/fe/js/modules/oms-render.js` pass.

##### Deploy

- Frontend production ?? deploy l?i nhi?u l??t trong ng?y ?? ch?t ??ng Unicode v? b? c?c cu?i.
- Frontend version cu?i: `431f68d6-8c5c-4a7b-8a26-561bc907b5b5`

##### Ki?m production th?t

- D?ng Chrome th?t qua CDP `127.0.0.1:9333` m? `oms-dashboard.html` production:
  - n?t ? c?t `Shop / KH` hi?n ??ng `Nh?n kh?ch`.
- M? `chat-marketplace.html` production, v?o h?i tho?i `tangtu1992`:
  - header hi?n n?t `??ng b? ??n h?ng`.
  - panel ph?i kh?ng c?n `chat-context-note` v?ng (`noteCount=0`).
  - kh?ng c?n toolbar sync trong panel (`toolbarInPanel=false`, `syncButtonInPanel=false`).
  - meta card ??n hi?n `07/05 11:21 | shopee | chihuy1984`.

##### Tr?ng th?i phase

- `?? xong`: d?n UI tab `??n h?ng` trong chat, ??a sync l?n header, s?a font n?t `Nh?n kh?ch` trong OMS.
- `?? xong`: shop c? API ??n h?ng nh?n th?y n?t sync ? header h?i tho?i, kh?ng c?n ph?i b?m trong panel h?p.
- `?ang kh?a`: shop kh?ng API ??n h?ng v?n kh?ng hi?n n?t sync, ch? ??c d? li?u OMS/fallback s?n c?.

##### Shop c? API

- OMS: b?m `Nh?n kh?ch` m? ??ng chat nh? phase resolver ?? l?m tr??c ??.
- Chat: ??ng b? ??n h?ng b?m t? header h?i tho?i, context ??n h?ng v?n ??c t? `orders_v2` / `order_items` theo core hi?n t?i.

##### Shop kh?ng c? API

- OMS v?n c? th? m? chat ho?c seed h?i tho?i n?i b? theo phase resolver tr??c ??.
- Chat kh?ng hi?n n?t `??ng b? ??n h?ng`; ch? d?ng d? li?u OMS ?ang c? ho?c fallback ?? l?u.

##### B??c ti?p theo

- D?n ti?p d? li?u h? th?ng Shopee `notification_type=join` v? placeholder debug c?n l?t v?o timeline chat.
- Sau ?? quay l?i nh?nh g?i th?t t? h?i tho?i seed m?i v? r? ti?p c?c case font/k? t? c?n s?t ? nh?ng block ch?a ??ng t?i.


#### 2026-05-08 - Tách Shopee Video API riêng khỏi Shopee API chính

##### Việc đã làm

- Thêm core Shopee Video auth riêng với các cột `video_*` trong `shops`: Partner ID/Key video, access/refresh token video, hạn token, `video_api_shop_id`, `video_api_user_id`, loại chủ thể và trạng thái test quyền.
- Thêm route auth riêng: `/api/auth/shopee/video/url` và `/channels/shopee/video/callback`; callback chỉ ghi vào cột `video_*`, không đụng token Shopee chính đang dùng cho đơn hàng/sản phẩm/ADS.
- Thêm route quản lý video app: `/api/shops/shopee-video-app-config`, `/api/shops/force-refresh-video-token`, `/api/shops/disconnect-video-api`, `/api/video/test-permission`.
- Chuyển toàn bộ route video sang Partner/Token video riêng; sync/upload/sửa/xóa bị khóa nếu chưa `Test quyền video` OK.
- Thêm khối `Shopee Video API` trong màn Kết nối API sàn và cập nhật `dashboard_video.html` để hiển thị rõ trạng thái: chưa cấu hình, cần kết nối, cần test quyền, sẵn sàng.
- Sửa CSS mobile của `dashboard_video` để viewport production 390px không bị kéo rộng bởi bảng/grid.

##### Kiểm tra cú pháp

- `node --check apps/worker-api/src/core/shopee-video-auth-core.js` pass.
- `node --check apps/worker-api/src/core/marketplace-shop-capability-core.js` pass.
- `node --check apps/worker-api/src/routes/shops.js` pass.
- `node --check apps/worker-api/src/handlers/auth.js` pass.
- `node --check apps/worker-api/src/routes/video.js` pass.
- `node --check apps/worker-api/src/index.js` pass.
- `node --check apps/fe/js/admin/var-shops.js` pass.
- `node --check apps/fe/js/video/video-dashboard.js` pass.

##### Deploy

- Worker production: `f8b24490-6db6-4e57-865f-e0b0c4a55b2c`.
- Frontend production: `fc11aa28-190d-4f0b-9c2c-3da1e29d38ce`.

##### Kiểm production thật

- `GET /api/video/capabilities` production trả `video_sync_mode=api_missing_app`, `video_ready=0` cho `chihuy1984` khi chưa lưu Partner ID/Key video.
- `GET /api/auth/shopee/video/url?shop=chihuy1984` production trả HTTP `409` với `missing_shopee_video_app_config`, không redirect nhầm sang Shopee chính.
- `POST /api/shops/shopee-video-app-config` thiếu Partner Key video bị chặn HTTP `400`, tránh lưu mỗi Partner ID rồi báo nhầm là đã có app video.
- `POST /api/video/sync` cho `chihuy1984` khi chưa cấu hình video trả `ok_count=0`, `saved_library=0`, `saved_dashboard=0`, cảnh báo thiếu Partner ID/Key video; không gọi thao tác video thật lên Shopee.
- Mở production bằng Chrome profile `ProductionAdminTest` qua CDP:
  - `oms-dashboard?apiShop=chihuy1984&apiSection=video` tự mở modal, hiện khối `Shopee Video API`, trạng thái `Chưa cấu hình Video API`, đủ nút `Lưu cấu hình video`, `Kết nối/Gia hạn video`, `Test quyền video`, `Làm mới token video`, `Ngắt video`.
  - `dashboard_video` mobile 390px có `innerWidth=390`, `scrollWidth=390`, chọn `chihuy1984` hiện cảnh báo thiếu Partner ID/Key video và panel upload bị khóa.

##### Trạng thái phase

- `Đã xong`: core/backend/UI tách Shopee Video API riêng, không ảnh hưởng Shopee API chính.
- `Đã xong`: dashboard video chỉ cho sync/upload/sửa/xóa khi `video_permission_status=ok`.
- `Đang chờ thao tác thật`: người vận hành nhập Live Partner Key video trong UI, bấm kết nối Shopee, đăng nhập/authorize thủ công, sau đó bấm `Test quyền video`.

##### Shop có API

- Shopee chính `chihuy1984` vẫn giữ token đơn hàng/sản phẩm/ADS cũ.
- Shopee Video phải có Partner ID/Key video riêng, token video riêng và test quyền OK trước khi dashboard video chạy.

##### Shop không có API

- Vẫn hiển thị luồng tham chiếu/kho video đóng gói.
- Không gắn nhãn đồng bộ API video khi chưa có app/token/test quyền video.

##### Bước tiếp theo

- Trên UI production, nhập Live Partner ID/Key video cho `chihuy1984`, bấm `Lưu cấu hình video`, `Kết nối/Gia hạn video`, rồi `Test quyền video`.
- Sau khi test quyền OK, chạy sync video thật một lượt nhỏ và kiểm lại thư viện/dashboard video.


#### 2026-05-08 - Chốt quyền Shopee Video live cho chihuy1984 và khóa UI đúng shop

##### Việc đã làm

- Sửa guard Shopee Video auth: Video API là `User API`, nên backend không còn dùng `shop_id` như `video_api_user_id`.
- Callback `/channels/shopee/video/callback` chỉ lưu `video_api_user_id` khi Shopee trả `user_id/user_id_list`; nếu chỉ có shop token thì trạng thái báo rõ cần user_id video.
- Nút `Test quyền video` cập nhật lỗi dễ hiểu: token sai loại sẽ báo thiếu `user_id video`, không còn alert thô `Invalid access_token`.
- Modal `Kết nối API sàn` đã tách tab `API chính` và `Video API`, có banner `Đang thao tác: <shop>`, các nút chỉ áp dụng cho shop đang chọn.
- Lưu shop/section đang thao tác vào localStorage và URL `apiShop/apiSection`, sau save/test/refresh/disconnect không tự nhảy sang shop khác.
- `dashboard_video` lưu shop video đang chọn vào localStorage và URL `shop=...`, không tự nhảy sang shop khác khi đồng bộ/đọc cache.
- UI cập nhật trạng thái modal trước khi hiện alert, tránh cảnh nền phía sau còn `Cần test quyền video` trong khi alert đã báo OK.

##### Kiểm tra cú pháp

- `node --check apps/worker-api/src/handlers/auth.js` pass.
- `node --check apps/worker-api/src/routes/video.js` pass.
- `node --check apps/worker-api/src/routes/shops.js` pass.
- `node --check apps/fe/js/video/video-dashboard.js` pass.
- Inline classic script trong `apps/fe/pages/oms-dashboard.html` đã kiểm bằng `new Function(...)` pass.

##### Deploy

- Worker production: `f67a54df-e93e-484e-ac30-2c0ac7d90501`.
- Frontend production: `453c5f56-8e23-464c-a3a4-cecdb6c252cf`.

##### Kiểm production thật

- `POST /api/video/test-permission` trước khi user reconnect đã trả lỗi rõ: token hiện tại là shop token, Shopee Video User API không nhận access_token này.
- Sau khi user bấm kết nối lại và test quyền trên production, `GET /api/shops/api-configs` cho `chihuy1984` trả `video_auth_subject_type=user`, có `video_api_user_id`, `video_permission_status=ok`.
- `GET /api/video/capabilities` cho `chihuy1984` trả `video_sync_mode=api_live`, `video_ready=1`.
- Gọi trực tiếp hàm UI `testShopeeVideoSelected()` trên production bằng Chrome profile `ProductionAdminTest`:
  - alert trả `Test quyền Shopee Video OK...`
  - select vẫn là `chihuy1984`
  - tab `Video API` vẫn mở, `API chính` ẩn
  - trạng thái nền đã là `Video đã test OK`
  - mobile 390px có `scrollWidth=390`
- `POST /api/video/sync` cho `chihuy1984`, `Last7d`, `end_date=2026-05-07` trả `ok_count=1`, `saved_library=60`, `saved_dashboard=1`.
- `GET /api/video/dashboard` cho `chihuy1984` trả `library_count=60`, `warnings_count=0`, `synced_at=2026-05-08 08:02:50`.
- Mở `dashboard_video.html?shop=chihuy1984` production:
  - select giữ đúng `chihuy1984`
  - status báo cache đã đồng bộ
  - danh sách thư viện hiển thị `60` video
  - mobile 390px không tràn ngang.

##### Trạng thái phase

- `Đã xong`: Shopee Video API live cho `chihuy1984`, test quyền OK, đồng bộ đọc an toàn OK.
- `Đã xong`: UI kết nối không còn trộn API chính và Video API trong cùng một khối dài; shop đang thao tác được khóa rõ.
- `Đã xong`: dashboard video giữ đúng shop đang chọn khi đọc cache/đồng bộ.
- `Đang khóa an toàn`: upload/sửa/xóa video thật vẫn chỉ mở khi shop `video_ready=1`; nên vận hành theo rule duyệt/role trước khi dùng hàng loạt.

##### Shop có API

- `chihuy1984` chạy Shopee Video bằng app/token video riêng, không đụng token Shopee API chính cho đơn hàng/sản phẩm/ADS.
- Đồng bộ video đọc từ Shopee Video API và lưu snapshot D1/cache để dashboard đọc lại.

##### Shop không có API

- Vẫn đi luồng tham chiếu `Kho video đóng gói` hoặc dữ liệu đã lưu nội bộ.
- Không gắn nhãn đồng bộ API video nếu chưa có app/token/user_id/test quyền OK.

##### Bước tiếp theo

- Nếu cần upload/sửa/xóa video thật hàng loạt, chốt rule duyệt: ai được bấm, preview payload, log kết quả, cách dừng/rollback khi Shopee trả lỗi.
- Mở rộng lịch đồng bộ video theo ngày hoặc theo shop khi cần tối ưu request.


#### 2026-05-08 - Rút gọn UI mobile Shopee Video và chốt hướng auto upload

##### Việc đã làm

- Kiểm UI production mobile 390px trước khi sửa:
  - `dashboard_video` không tràn ngang nhưng body dài hơn 52.000px, nhiều panel/nút lặp nên chưa đạt vận hành mobile-first.
  - Modal kết nối API giữ đúng shop nhưng phần Video API vẫn dồn nhiều thao tác trong một khối.
- Rút `dashboard_video` thành tab con:
  - `Tổng quan`
  - `Thư viện`
  - `Chi tiết`
  - `Upload`
  - `Tự động`
  - `Shop`
- Giữ panel chọn shop/đồng bộ ở đầu trang để tránh thao tác nhầm shop, còn các nhóm dài chỉ hiện theo tab đang chọn.
- Rút modal `Kết nối API sàn`:
  - Tóm tắt shop API đưa vào `details`, không mở mặc định.
  - Shopee Video API có tab con `Cấu hình` và `Kiểm tra`; các nút test/refresh/ngắt nằm riêng trong tab kiểm tra.
- Thêm tab `Tự động` trên trang video để ghi rõ hướng hàng đợi upload theo giờ; chưa bật chạy thật vì cần chốt rule duyệt.

##### Kiểm tra

- `node --check apps/fe/js/video/video-dashboard.js` pass.
- Inline classic script trong `apps/fe/pages/oms-dashboard.html` pass.

##### Deploy

- Frontend production: `3e2b6471-7901-49a3-9f66-9159a93744ec`.

##### Kiểm production thật

- `dashboard_video.html?shop=chihuy1984&view=overview` mobile 390px:
  - `scrollWidth=390`
  - chỉ hiện các subview `overview`
  - body giảm còn khoảng `5918px`
- `dashboard_video.html?shop=chihuy1984&view=upload` mobile 390px:
  - `scrollWidth=390`
  - chỉ hiện subview `upload`
  - body khoảng `1435px`
- `dashboard_video.html?shop=chihuy1984&view=automation` mobile 390px:
  - `scrollWidth=390`
  - chỉ hiện subview `automation`
  - body khoảng `1402px`
- `oms-dashboard.html?apiShop=chihuy1984&apiSection=video` mobile 390px:
  - vẫn giữ đúng shop `chihuy1984`
  - tab `Kiểm tra` chỉ hiện `Test quyền video`, `Làm mới token video`, `Ngắt video`
  - `scrollWidth=390`

##### Trạng thái upload / auto upload

- `Đã có`: upload thủ công qua `/api/video/upload` và UI tab `Upload`, chỉ mở cho shop đã `video_ready=1`.
- `Chưa bật`: upload tự động theo giờ.
- `Phương án nên làm`: tạo bảng hàng đợi/lịch trong D1, mỗi job có shop, file nguồn, caption, item_ids, giờ đăng, trạng thái duyệt, log từng bước; cron chạy theo lát cắt và chỉ đăng job đã bật.

##### Bước tiếp theo

- Chốt phương án auto upload trước khi code sâu:
  1. Lịch đơn giản theo từng video/giờ.
  2. Hàng đợi nhiều video theo chiến dịch.
  3. Tự động lấy video từ thư mục/R2 rồi đăng theo khung giờ.


#### 2026-05-08 - Hàng đợi upload Shopee Video theo giờ

##### Việc đã làm

- Chốt phương án `Lịch đơn giản theo từng video/giờ`.
- Thêm core D1 `marketplace_video_upload_queue` trong `video_analytics_core`:
  - Mỗi job khóa theo `platform + shop`, có `queue_id`, file nguồn R2, caption, sản phẩm gắn kèm, giờ đăng, trạng thái, số lần chạy và lỗi cuối.
  - Trạng thái chính: `queued`, `processing`, `done`, `error`, `cancelled`.
- Thêm route backend:
  - `GET /api/video/upload-queue`
  - `POST /api/video/upload-queue`
  - `POST /api/video/upload-queue/cancel`
  - `POST /api/video/upload-queue/run`
- File video nguồn được lưu vào R2 dưới nhánh `video-upload-queue/...`; D1 chỉ lưu metadata và log.
- Cron Worker 5 phút chạy `runVideoUploadQueueBatch`, mỗi lát cắt tối đa `1` job đã đến giờ để tránh đăng hàng loạt khi có lỗi.
- Tab `Tự động` trên `dashboard_video` đã có:
  - form chọn file, giờ đăng, caption, thời lượng và sản phẩm gắn kèm,
  - preview bắt buộc trước khi tạo lịch,
  - checkbox xác nhận đúng shop/file/caption/giờ,
  - log lịch upload theo shop đang chọn,
  - nút hủy lịch,
  - nút kiểm tra job đến hạn ở chế độ dry-run, không đăng thật.

##### Kiểm tra code

- `node --check apps/worker-api/src/core/video-analytics-core.js` pass.
- `node --check apps/worker-api/src/routes/video.js` pass.
- `node --check apps/worker-api/src/index.js` pass.
- `node --check apps/fe/js/video/video-dashboard.js` pass.

##### Deploy

- Worker API production: `2739d3f1-d336-491d-a98a-568ca62e19c4`.
- Frontend production: `68212f0d-3a15-45bb-98ea-d234f91e5b48`.

##### Kiểm production thật

- Mở `dashboard_video.html?shop=chihuy1984&view=automation` trên production, mobile 390px:
  - tab active: `Tự động`,
  - shop đang chọn: `chihuy1984`,
  - form `Tạo lịch upload`, preview và log queue hiển thị đúng,
  - `scrollWidth=390`, không tràn ngang.
- Bấm `Kiểm tra job đến hạn` ở chế độ dry-run:
  - trả `0 job đã đến hạn`,
  - không đăng thật lên Shopee.
- Tạo job test an toàn bằng file nhỏ `codex-queue-test.mp4`, đặt lịch xa tương lai `2030-01-01 08:00`, sau đó hủy ngay:
  - route tạo lịch trả thành công,
  - log hiện mã `queue_id`,
  - hủy lịch thành công và trạng thái chuyển `Đã hủy`,
  - không có lệnh upload/post thật lên Shopee vì job chưa đến hạn và đã bị hủy.
- Sau kiểm thử đã dọn đúng job test và action log test khỏi production D1; `GET /api/video/upload-queue?shop=chihuy1984` trả `rows=[]`, summary đều `0`.

##### Trạng thái vận hành

- Shop có API: chỉ tạo/chạy lịch khi shop Shopee có Video API riêng, token còn hạn, có `video_api_user_id` và `Test quyền video` OK.
- Shop không API: không có nút đăng API; tiếp tục đi luồng tham chiếu `Kho video đóng gói`.
- Ghi thật lên Shopee: cron chỉ đăng khi job đến hạn. Kiểm thử an toàn dùng dry-run hoặc tạo/hủy job chưa đến hạn, không upload video thật nếu chưa có file test được duyệt.


#### 2026-05-08 - Đổi giao diện quản lý video sang bảng vận hành

##### Việc đã làm

- Đổi màn mặc định của `dashboard_video` sang tab `Video đã đăng`, không mở dashboard card/KPI trước.
- Thư viện video chuyển từ card lớn sang bảng giống Seller Center:
  - `Video`
  - `Thời gian đăng bài`
  - `Sản phẩm liên quan`
  - `Hiệu suất`
  - `Thao tác`
- Mỗi dòng có thumbnail nhỏ, thời lượng, caption, lượt xem/thích/bình luận, số sản phẩm liên quan, hiệu suất và thao tác.
- Thêm phân trang nhẹ ở frontend: mặc định hiện `20/60` video, bấm `Xem thêm 20 video` để mở tiếp.
- Nén giao diện mobile: không tràn ngang, mỗi dòng gọn hơn và không còn render 60 card lớn ngay khi mở.
- Sửa hiển thị thời gian video từ timestamp thô sang giờ/ngày Việt Nam.

##### Kiểm tra code

- `node --check apps/fe/js/video/video-dashboard.js` pass.

##### Deploy

- Frontend production: `d3dfb203-c130-4b7e-a18e-96342fbd0663`.

##### Kiểm production thật

- Mở `dashboard_video.html?shop=chihuy1984` không truyền `view`:
  - tab active mặc định: `Video đã đăng`.
  - bảng có đủ 5 cột: `Video`, `Thời gian đăng bài`, `Sản phẩm liên quan`, `Hiệu suất`, `Thao tác`.
  - hiển thị `20/60` video, bấm `Xem thêm 20 video` tăng lên `40/60`.
- PC 1440px:
  - `scrollWidth=1425`, không tràn ngang.
  - body giảm còn khoảng `2988px` thay vì hơn `13.500px`.
- Mobile 390px:
  - `scrollWidth=390`, không tràn ngang.
  - body giảm còn khoảng `4307px` thay vì hơn `43.000px`.
- Bấm tab `Lịch upload` trên mobile vẫn mở đúng form tạo lịch, log queue hiện `Chưa có lịch upload video cho shop này.`


#### 2026-05-08 - Rút gọn các tab Phân tích, Chi tiết, Upload và Lịch upload

##### Việc đã làm

- Tab `Phân tích` chuyển top video/top sản phẩm sang bảng nhỏ giống `Video đã đăng`, không dùng card ảnh lớn.
- Thêm bộ `Lọc / sắp xếp theo` gồm `Doanh số`, `Đơn đặt`, `Lượt xem` và ô `Ngưỡng tối thiểu` để tìm nhanh video hoặc sản phẩm đang có tín hiệu bán.
- Nếu endpoint top video chưa có dữ liệu hiệu suất, bảng video tự fallback từ thư viện video đã đăng để vẫn lọc/sắp xếp được theo lượt xem.
- Tab `Chi tiết` đổi cụm chỉ số video sang bảng gọn; ảnh cover bị giới hạn nhỏ để không chiếm hết màn hình mobile.
- Tab `Upload` đổi form thành từng hàng nghiệp vụ: file, thời lượng, caption, gắn sản phẩm, kết quả tìm, sản phẩm sẽ gắn và thao tác đăng.
- Tab `Lịch upload` đổi phần quy trình, preview và log sang dạng bảng; log queue hiển thị theo cột `Lịch đăng`, `File / caption`, `Sản phẩm`, `Trạng thái`, `Thao tác` khi có job.

##### Kiểm tra code

- `node --check apps/fe/js/video/video-dashboard.js` pass.

##### Deploy

- Frontend production: `309af28f-478f-4af0-a2b3-a70daff4c3c9`.

##### Kiểm production thật

- `dashboard_video.html?shop=chihuy1984&view=overview` desktop 1440px:
  - asset mới `video-ops-compact-tabs2-20260508` đã load.
  - chọn lọc `Lượt xem`, ngưỡng `1` trả `20` dòng video từ thư viện fallback.
  - `scrollWidth=1425`, `clientWidth=1425`, không tràn ngang.
  - không còn ảnh lớn trong tab phân tích (`largeImages=0`).
- `dashboard_video.html?shop=chihuy1984&view=overview` mobile 390px:
  - `scrollWidth=390`, không tràn ngang.
  - bảng video có `20` dòng, bảng sản phẩm có `8` dòng.
- `dashboard_video.html?shop=chihuy1984&view=detail` mobile 390px:
  - `scrollWidth=390`, có bảng chi tiết.
  - cover cao tối đa `92px`, không còn thumbnail lớn chiếm màn hình.
- `dashboard_video.html?shop=chihuy1984&view=upload` mobile 390px:
  - `scrollWidth=390`, form upload hiển thị dạng bảng gọn.
- `dashboard_video.html?shop=chihuy1984&view=automation` mobile 390px:
  - `scrollWidth=390`, form lịch upload và preview/log hiển thị dạng bảng.
  - queue hiện summary `Chờ: 0`, `Đang chạy: 0`, `Đã đăng: 0`, `Lỗi: 0`.

##### Trạng thái vận hành

- Shop có API: `chihuy1984` tiếp tục dùng Shopee Video API riêng, mọi upload/sửa/xóa/lịch upload vẫn bị khóa bởi `video_ready=1` và quyền test video OK.
- Shop không API: không có upload API; vẫn dùng `Kho video đóng gói` hoặc dữ liệu tham chiếu tay, không gắn nhãn đồng bộ API.


#### 2026-05-08 - Gộp đăng ngay và hẹn giờ vào một tab Đăng video

##### Việc đã làm

- Bỏ tách riêng `Upload` và `Lịch upload`; UI chỉ còn một tab `Đăng video`.
- Trong tab `Đăng video`, thêm chọn chế độ:
  - `Hẹn giờ đăng`: lưu file vào R2, tạo job queue, có preview, checkbox xác nhận và log.
  - `Đăng ngay`: dùng cùng form file/caption/sản phẩm nhưng gửi lệnh upload thật ngay.
- URL cũ `view=automation` được tự chuyển về `view=upload` để không mở tab chết.
- Bảng `Video theo hiệu quả` không còn rỗng khi đang lọc doanh số/đơn nhưng Shopee chưa trả hiệu suất video; hệ thống fallback về thư viện video để vẫn hiện lượt xem và nút `Xem chi tiết`.
- Khối `Gắn video vào phân tích sản phẩm` đã sửa layout:
  - SKU dài không còn chồng chữ.
  - `SKU đang có video` có nút `Xem video`.
  - `Có view nhưng chưa ra đơn` fallback từ thư viện video và có nút `Xem chi tiết`.
  - Các khối trống ghi rõ là chưa có dữ liệu đủ tín hiệu trong snapshot.

##### Kiểm tra code

- `node --check apps/fe/js/video/video-dashboard.js` pass.

##### Deploy

- Frontend production: `7aa0b3a6-9ca0-44b4-b235-74fbd52e475d`.

##### Kiểm production thật

- `dashboard_video.html?shop=chihuy1984&view=overview` desktop 1440px:
  - chỉ còn 5 tab con: `Video đã đăng`, `Phân tích`, `Chi tiết`, `Đăng video`, `Shop / API`.
  - không còn tab `Upload` và `Lịch upload`.
  - lọc `Doanh số >= 1` vẫn hiện `20` dòng video bằng fallback thư viện và có cảnh báo giải thích.
  - bảng sản phẩm có `8` dòng.
  - `scrollWidth=1425`, `clientWidth=1425`, không tràn ngang.
- Mobile 390px:
  - `scrollWidth=390`, không tràn ngang.
  - tab `Đăng video` có select `Hẹn giờ đăng` / `Đăng ngay`.
  - chọn `Đăng ngay` đổi nút thành `Đăng ngay`; chọn `Hẹn giờ đăng` đổi nút thành `Tạo lịch upload`.
  - URL cũ `view=automation` mở đúng tab `Đăng video`.
  - khối `Có view nhưng chưa ra đơn` có dòng video thật và nút `Xem chi tiết`.
  - không có ảnh lớn chiếm chỗ (`largeImages=0`).


#### 2026-05-08 - Sửa KPI tổng và demographics tab Phân tích video

##### Việc đã làm

- `video_analytics_core` không còn chỉ đọc `overview_json` của Shopee. Nếu `overview_json` rỗng nhưng `trend_json` có dữ liệu, core tự cộng KPI tổng từ trend theo ngày.
- KPI tổng hiện được các chỉ số chính: doanh thu đặt, đơn đặt, lượt xem, lượt thích, bình luận, người xem hiệu quả, CTR và người theo dõi mới.
- Trường người theo dõi mới được chặn không cộng số âm từ trend theo ngày để không làm KPI tổng khó hiểu.
- `Audience / demographics` không còn dựng 4 ô trống. Nếu endpoint demographics không có tuổi, giới tính, khu vực hoặc nhóm mua sắm, UI hiển thị một cảnh báo gọn và ghi rõ đang ưu tiên Trend/Sản phẩm bán được.
- Panel `Cảnh báo đồng bộ video` chỉ hiện khi có nội dung cảnh báo thật, không còn chiếm chỗ khi danh sách rỗng.
- Tăng version asset `video-analysis-fallback-20260508c` để trình duyệt lấy đúng JS/CSS mới.

##### Kiểm tra code

- `node --check apps/worker-api/src/core/video-analytics-core.js` pass.
- `node --check apps/fe/js/video/video-dashboard.js` pass.

##### Deploy

- Worker API production: `ea19f655-1e1c-4377-a621-d01ca4fc812f`.
- Frontend production: `010b98aa-2ae3-4b3d-be4a-74b72a7e0b9a`.

##### Kiểm production thật

- API thật `GET /api/video/dashboard?platform=shopee&shop=chihuy1984&period_type=Last30d&end_date=2026-05-07`:
  - `overview_source=trend_fallback`.
  - doanh thu đặt `6.281.888đ`, đơn đặt `48`, lượt xem `3.746`, người xem hiệu quả `1.342`, CTR `7.97%`.
- Chrome production profile mở `dashboard_video.html?shop=chihuy1984&view=overview`, chọn `Last30d`, ngày chốt `2026-05-07` và bấm `Đọc cache hiện có`:
  - chỉ còn 5 tab con: `Video đã đăng`, `Phân tích`, `Chi tiết`, `Đăng video`, `Shop / API`.
  - không còn tab cũ `Upload` và `Lịch upload`.
  - KPI tổng hiện số thật từ trend fallback.
  - `Audience / demographics` hiện cảnh báo gọn: Shopee chưa trả dữ liệu người xem.
  - panel cảnh báo đồng bộ rỗng đã ẩn (`display=none`, `warningItems=0`).
  - trend có `29` dòng, sản phẩm bán được có `12` dòng, video theo hiệu quả có `20` dòng.
- Mobile 390px:
  - `scrollWidth=390`, không tràn ngang.
  - tab active `Phân tích`, KPI tổng và cảnh báo demographics hiển thị gọn.

##### Trạng thái vận hành

- Shop có API: `chihuy1984` dùng Shopee Video API riêng; dashboard đọc snapshot đã lưu, nếu overview Shopee rỗng thì core tự tổng hợp từ trend để không mất số liệu tổng.
- Shop không API: vẫn không gắn nhãn đồng bộ API; dùng `Kho video đóng gói` hoặc dữ liệu tham chiếu tay.


#### 2026-05-08 - Gọn bảng video, AI tiêu đề và kiểm thời lượng file trước upload

##### Việc đã làm

- Bảng `Video theo hiệu quả` đã giới hạn tiêu đề hiển thị tối đa 92 ký tự và 2 dòng; tiêu đề đầy đủ vẫn nằm ở tooltip để không mất nội dung.
- Nhãn `Tín hiệu` đổi về pill nhỏ, không còn phình thành hình tròn lớn làm đội chiều cao dòng.
- Form `Đăng video` thêm bộ đếm tiêu đề `0/118 ký tự`, giữ cùng màn `Đăng ngay / Hẹn giờ`.
- Thêm route production `POST /api/video/title-suggestions` để gọi Gemini viết gợi ý tiêu đề video; backend có fallback nội bộ nếu Gemini lỗi.
- Core AI khóa theo cụm sản phẩm chính trong caption/sản phẩm gắn kèm, loại các gợi ý đổi sai loại sản phẩm và lọc cụm rủi ro như hotline, Zalo, cam kết tuyệt đối.
- Form đọc metadata từ file video đã chọn, tự điền thời lượng thật và chặn gửi nếu ngoài giới hạn Shopee Video đang áp dụng `1-180 giây`.

##### Kiểm tra code

- `node --check apps/fe/js/video/video-dashboard.js` pass.
- `node --check apps/worker-api/src/routes/video.js` pass.

##### Deploy

- Worker API production: `93e7f279-293d-4fce-b6c9-7e551ec73aca`.
- Frontend production: `cdca3b61-83c2-4003-82f7-8feaca3622f8`.

##### Kiểm production thật

- Chrome production profile mở `dashboard_video.html?shop=chihuy1984&view=overview`:
  - asset JS mới `video-upload-ai-duration-20260508a` đã load.
  - bảng `Video theo hiệu quả` có `20` dòng, không tràn ngang desktop.
  - pill tín hiệu còn khoảng `104x36px`, dòng bảng khoảng `87px`, không còn hình tròn lớn.
- Chrome production profile mở `dashboard_video.html?shop=chihuy1984&view=upload`:
  - field tiêu đề có `maxlength=118` và meter `0/118 ký tự`.
  - field thời lượng có `min=1`, `max=180`, ghi rõ giới hạn `1-180 giây`.
  - bấm `Gợi ý AI` với caption `Giăng bồn cầu chống mùi...` trả 5 gợi ý giữ đúng cụm `Giăng bồn cầu`, không đổi sang nắp/bệ/ghế bồn cầu.
  - chọn file thật tải từ thư viện Shopee `sample-shopee-video.mp4`, UI đọc metadata `39 giây` và báo `File hợp lệ`.
- Mobile 390px:
  - `scrollWidth=390`, không tràn ngang.
  - form upload, tiêu đề AI và preview nằm gọn trong viewport.

##### Trạng thái vận hành

- Shop có API: `chihuy1984` dùng Shopee Video API riêng; AI chỉ hỗ trợ viết tiêu đề và không tự gửi lệnh lên Shopee. Upload thật vẫn phải qua preview, kiểm thời lượng và quyền video OK.
- Shop không API: không có upload API; vẫn chỉ dùng kho video đóng gói hoặc tham chiếu tay, không gắn nhãn đồng bộ API.


#### 2026-05-08 - Hashtag tiêu đề và cảnh báo video đã đăng trùng

##### Việc đã làm

- AI tiêu đề video bắt buộc gắn `#shophuyvan` và thêm một hashtag sản phẩm ngắn nếu còn ký tự.
- Backend bỏ hashtag AI tự bịa/lặp rồi tự gắn lại bộ hashtag chuẩn để tránh thiếu `#shophuyvan` hoặc hashtag bị cắt sai.
- Form `Đăng video` có ghi chú hashtag bắt buộc; nếu người vận hành tự nhập thiếu `#shophuyvan`, hệ thống tự thêm trước khi gửi lệnh.
- Thêm khối `So sánh video đã đăng` ngay trong form đăng:
  - so theo tiêu đề, hashtag và sản phẩm gắn kèm,
  - hiện video giống nhất, lượt xem/lượt thích và nút `Xem`,
  - nhãn `Không nên đăng lại` khi điểm giống cao.
- Nếu video giống từ `70%` trở lên, upload bị chặn cho tới khi người vận hành tick xác nhận đã kiểm tra video giống và vẫn muốn đăng lại.

##### Kiểm tra code

- `node --check apps/fe/js/video/video-dashboard.js` pass.
- `node --check apps/worker-api/src/routes/video.js` pass.

##### Deploy

- Worker API production: `4f0de923-0420-44fb-8308-dcd9b73f6282`.
- Frontend production: `c165755a-91bc-4581-9386-abeda1273cc4`.

##### Kiểm production thật

- API thật `POST /api/video/title-suggestions` với sản phẩm `Combo 5 Chốt Cửa Inox` trả `5` gợi ý, tất cả có `#shophuyvan`, dài tối đa `87/118` ký tự.
- Chrome production mở `dashboard_video.html?shop=chihuy1984&view=upload`:
  - asset mới `video-hashtag-duplicate-20260508a` đã load.
  - bấm `Gợi ý AI` trên form trả tiêu đề có `#shophuyvan`.
  - nhập tiêu đề trùng `Bam vao gio hang de mua #shophuyvan`, khối so sánh báo `Không nên đăng lại`, video gần nhất giống `78%`, hiện checkbox xác nhận đăng lại.
- Mobile 390px:
  - `scrollWidth=390`, không tràn ngang.

##### Trạng thái vận hành

- Shop có API: `chihuy1984` vẫn upload qua Shopee Video API riêng; cảnh báo trùng là guard trước khi gửi lệnh thật.
- Shop không API: không upload API; có thể dùng cùng logic so sánh nếu sau này nhập tham chiếu tay vào thư viện video core.
#### 2026-05-08 - AI sửa tiêu đề video và lỗi lưu video rõ nguyên nhân

##### Việc đã làm

- Tab `Chi tiết` thêm nút `Gợi ý AI` ngay trong khối `Sửa / xóa video`, dùng chung core `POST /api/video/title-suggestions` với form đăng video.
- Ô tiêu đề khi sửa có `maxlength=118`, meter ký tự và ghi chú hashtag bắt buộc `#shophuyvan`; khi bấm `Lưu thông tin video`, frontend tự bổ sung hashtag nếu còn thiếu.
- Backend `edit_video_info` cũng chuẩn hóa hashtag bắt buộc để lệnh từ UI cũ/helper không làm mất dấu tìm kiếm của shop.
- Route `POST /api/video/edit` đã bọc lỗi và trả JSON/CORS về UI; lỗi thiếu dữ liệu hoặc Shopee trả lỗi không còn rơi về alert chung `Failed to fetch`.
- Core AI bỏ các từ bị cắt cụt ở cuối tiêu đề trước hashtag, ví dụ không còn trả dạng `Đa #shophuyvan` hoặc `vệ #shophuyvan`.

##### Kiểm tra code

- `node --check apps/fe/js/video/video-dashboard.js` pass.
- `node --check apps/worker-api/src/routes/video.js` pass.

##### Deploy

- Worker API production: `14f3d82a-ffdb-4764-8213-6f7bbb30da31`.
- Frontend production: `2d5b3b02-1f6d-450d-8019-8cb59d7a8f7f`.

##### Kiểm production thật

- Chrome production profile qua cổng debug `9333` mở `dashboard_video?shop=chihuy1984&view=detail&v=video-edit-ai-20260508a`.
- Asset production đã load đúng `video-dashboard.js?v=video-edit-ai-20260508a`.
- Form sửa video có 1 nút `Gợi ý AI`, ô `videoEditCaption` có `maxlength=118`, meter ban đầu `26/118 ký tự`.
- Bấm `Gợi ý AI` trả 4 gợi ý từ Gemini; tất cả có `#shophuyvan`, dài `83-87/118` ký tự và không còn từ cụt trước hashtag.
- Bấm `Dùng` đưa tiêu đề vào ô sửa, meter cập nhật `83/118 ký tự`, ghi chú báo đã có `#shophuyvan`. Chưa bấm `Lưu thông tin video` để tránh sửa video thật khi chỉ kiểm AI.
- Test lỗi an toàn bằng payload thiếu cover cho `/api/video/edit` trả JSON đọc được: HTTP `400`, `status=error`, message `Không sửa được video: Thiếu ảnh cover...`; không còn lỗi mạng `Failed to fetch`.

##### Trạng thái vận hành

- Shop có API: `chihuy1984` có thể dùng AI để viết lại tiêu đề trước, sau đó người vận hành tự bấm `Lưu thông tin video` mới gửi lệnh thật lên Shopee.
- Shop không API: không có quyền sửa video qua API; chỉ dùng kho video/ghi chú tham chiếu, không hiển thị là đồng bộ API thật.

#### 2026-05-08 - Luồng đăng video đa shop

##### Việc đã làm

- Thêm tab `Đa shop` trong `dashboard_video.html` để tạo chiến dịch video riêng, không trộn vào tab đăng một shop.
- Backend thêm `POST /api/video/multi-shop/preview` và `POST /api/video/multi-shop/queue`.
- Mỗi chiến dịch dùng `campaign_video_key`; file video gốc chỉ lưu R2 một lần theo `video-upload-campaign/...`, còn mỗi shop tạo một dòng `marketplace_video_upload_queue` riêng.
- Mỗi shop có cấu hình riêng: bật/tắt shop, tiêu đề, hashtag, sản phẩm gắn kèm, giờ đăng, cho phép đăng lại video gần giống.
- Preview guard trước khi tạo lịch kiểm: Shopee Video API đã test OK, thời lượng video, tiêu đề có `#shophuyvan`, sản phẩm tồn tại trong catalog shop đó, video gần giống đã đăng và job cùng campaign đang chờ.
- Hủy một job trong chiến dịch đa shop không xóa nhầm file R2 nếu còn job khác cùng dùng chung file gốc.

##### Kiểm tra code

- `node --check apps/worker-api/src/routes/video.js` pass.
- `node --check apps/fe/js/video/video-dashboard.js` pass.

##### Deploy

- Worker API production: `41663653-f466-4039-844f-6db72e727868`.
- Frontend production: `73af6430-b65d-450f-8baa-41c4d1b687d5`.

##### Kiểm production thật

- `/api/video/capabilities` production trả `chihuy1984` là shop Shopee duy nhất đang `video_sync_mode=api_live`, `video_ready=1`; các shop Shopee còn lại đang `api_missing_app`.
- `POST /api/video/multi-shop/preview` với `chihuy1984 + chihuy2309` trả `summary.total=2`, `ready=1`, `missing_api=1`; `chihuy1984` đủ điều kiện queue, `chihuy2309` bị khóa vì thiếu app Shopee Video.
- Preview cũng phát hiện video gần giống `93%` cho sản phẩm `15477291455`; khi bật xác nhận đăng lại thì trạng thái chuyển về `Chờ đăng`.
- Chrome production profile qua CDP `127.0.0.1:9333` mở `dashboard_video?shop=chihuy1984&view=multi&v=video-multi-shop-20260508a`: asset mới đã load, tab `Đa shop` hiển thị đủ 4 shop Shopee, row `chihuy1984` có guard riêng.
- Mobile 390px: `scrollWidth=390`, không tràn ngang; layout đa shop hiển thị dạng card theo từng shop.
- Đã tạo thử 1 job lịch xa tương lai bằng API thật và file thật `sample-shopee-video.mp4`: R2 key dùng dạng `video-upload-campaign/20260508/{campaign_video_key}/sample-shopee-video.mp4`, status ban đầu `queued`.
- Đã bấm nút thật `Tạo lịch cho shop đủ điều kiện` trên tab `Đa shop`; frontend tạo được job queue cho `chihuy1984`, sau đó hủy ngay để không đăng video thật lên Shopee.
- Dữ liệu test production đã dọn khỏi `marketplace_video_upload_queue` và `marketplace_video_action_logs`; kiểm lại D1 còn `0` queue/log test theo các `campaign_video_key` của Codex, R2 test key cũng không còn tồn tại.

##### Trạng thái vận hành

- Shop có API: `chihuy1984` có thể dùng tab `Đa shop` để tạo campaign, preview guard trước, rồi tạo lịch upload theo từng shop/job.
- Shop không API: vẫn hiện trong bảng nhưng bị khóa `Thiếu API video`; không tạo job upload API và không gắn nhãn đồng bộ thật.
- Lazada/TikTok: chưa có adapter upload video trong phase này; chỉ giữ ở kho video/tham chiếu, không ảnh hưởng luồng Shopee Video API.

#### 2026-05-08 - Dọn cấu trúc Python local vào `oms_python`

##### Việc đã làm

- Gom Python local vào `auto OMS Python/oms_python`.
- Xóa thật các thư mục Python cũ ở root `auto OMS Python`: `engines`, `parsers`, `ui`.
- Chuyển helper local sang `auto OMS Python/oms_python/features/local_helper/server.py`.
- Chuyển chat automation sang `auto OMS Python/oms_python/features/chat/automation_browser.py`.
- Chuyển runtime Chrome sang `auto OMS Python/oms_python/core/browser_runtime/settings.py`.
- Chuyển script nhập/xuất mua hàng chính ngạch từ root repo sang `auto OMS Python/oms_python/features/purchase`.
- Không gom tool riêng `switch github` vào OMS Python; `switch_env.py` và `profiles.json` đã được trả về đúng thư mục riêng `switch github`.
- Chuyển các Chrome profile automation `HuyVan_Bot_Data*` khỏi Desktop vào `auto OMS Python/profiles/browser` và cập nhật `auto OMS Python/data/shops.json`.
- Cập nhật script TikTok dry-run/read-only để default profile dùng `auto OMS Python/profiles/browser/HuyVan_Bot_Data_TikTok`, không sinh lại folder ngoài Desktop.
- Chuyển các file Desktop cũ liên quan HuyVan/auto/upload/dashboard và automation phụ vào `auto OMS Python/desktop_archive/2026-05-08-desktop-cleanup`; có `MANIFEST.json` để tra lại file gốc.
- Xóa cache Python còn sót trong `scripts/__pycache__` và xóa file cây thư mục cũ `project_tree_full.txt` vì đã lệch cấu trúc thật.
- Chia lại code theo sàn và tính năng:
  - Shopee: `auth`, `orders`, `products`, `finance`, `promotion`, `video`, `chat`.
  - Lazada: `auth`, `orders`, `products`, `finance`, `chat`.
  - TikTok: `auth`, `orders`, `products`, `finance`, `chat`.
- Cập nhật `AGENTS.md` và `auto OMS Python/docs/cau-truc-python.md` để các lần sau không tạo Python rải rác.

##### Kiểm tra thực tế

- `python -m py_compile` pass toàn bộ Python dưới `auto OMS Python`.
- Import thực tế pass cho core, utils, engine Shopee/Lazada/TikTok, chat automation, local helper, report download và UI main window.
- Đã dừng process helper cũ chạy từ `scripts/oms-radar-local-helper.py`.
- Đã khởi động helper mới từ `auto OMS Python/oms_python/features/local_helper/server.py`.
- `GET http://127.0.0.1:8765/health` trả `ok=true`, `helper_port=8765`.
- `POST /chat-warm` với `platform=lazada` trả đúng guard `lazada_automation_removed`, xác nhận helper mới đang xử lý request thật.
- `scripts` không còn file `.py` hoặc `__pycache__`; root repo không còn `import_purchase.py`, `super_export_purchase.py`.
- Tool riêng `switch github` vẫn nằm ngoài cấu trúc OMS và không được tính là source Python vận hành OMS.
- Desktop không còn các thư mục Chrome profile `HuyVan_Bot_Data*`; profile đang nằm trong `auto OMS Python/profiles/browser`.
- Desktop không còn các file/folder cũ đã archive như `huyvan_auto*`, `file up sản phẩm`, `video tự động`, `mass_update*`, `phantich*`, `shop_data.db`, `auto_click_yes.py`, `install_n8n_huy.py`.

##### Trạng thái vận hành

- `scripts` hiện chỉ còn script kiểm thử CDP, PowerShell và công cụ không phải Python.
- Root `auto OMS Python` chỉ giữ launcher mỏng `main.py`, dữ liệu/profile, log/tệp vận hành và package `oms_python`.
- Tính năng video repost/shop chưa API sẽ đặt tiếp vào `oms_python/features/video_repost` và `oms_python/platforms/shopee/video`, không tạo file Python rải rác.

#### 2026-05-08 - Sửa lỗi lưu thông tin video không còn `Failed to fetch`

##### Việc đã làm

- Sửa backend `syncShopeeVideoDetail`: Shopee Video detail chỉ nhận một khóa tra cứu, nên route không còn gửi đồng thời `video_upload_id` và `post_id` vào `/api/v2/video/get_video_detail`.
- Bọc route `GET /api/video/detail` bằng JSON/CORS để nếu Shopee hoặc D1 lỗi thì UI vẫn thấy nguyên nhân cụ thể, không rơi về lỗi mơ hồ `Failed to fetch`.
- Sửa frontend `submitEditVideo`: sau khi `/api/video/edit` thành công, UI vá lại state hiện tại và không gọi refresh detail phụ để lỗi phụ ghi đè trạng thái lưu thành công.
- Thêm core `patchMarketplaceVideoEditedCache` để cache `marketplace_video_library`, link sản phẩm và detail snapshot giữ đúng payload đã được Shopee nhận; mục đích là reload dashboard/detail không quay lại tiêu đề cũ khi Shopee detail còn trả dữ liệu stale trong vài giây đầu.

##### Kiểm tra code

- `node --check apps/worker-api/src/core/video-analytics-core.js` pass.
- `node --check apps/worker-api/src/routes/video.js` pass.
- `node --check apps/fe/js/video/video-dashboard.js` pass.

##### Deploy

- Worker API production cuối: `55a960d1-c886-4eb5-ad05-97abcf4c9238`.
- Frontend production đang dùng: `c5835873-3189-4cf3-bd7f-d628f1177959`.

##### Kiểm production thật

- Gọi trực tiếp `/api/video/detail?platform=shopee&shop=chihuy1984&video_upload_id=vn-11110122-6khw0-m93xy5iu3xqfe4&post_id=WsRXe84-CQBFtiIKAAAAAA%3D%3D&refresh=1` trả HTTP `200`, `content-type=application/json`, CORS `*`; không còn Worker `1101` và không còn lỗi `video_upload_id and post_id can only select one`.
- Chrome production profile qua CDP `127.0.0.1:9333` mở `dashboard_video?shop=chihuy1984&view=detail&v=video-edit-save-20260508a`; asset load đúng `video-dashboard.js?v=video-edit-save-20260508a`.
- Bấm thật `Lưu thông tin video` cho video `vn-11110122-6khw0-m93xy5iu3xqfe4`: `/api/video/edit` trả HTTP `200`, `success_list` có video này, UI hiện `Đã gửi lệnh sửa thông tin video lên Shopee`, body không còn `Failed to fetch` hoặc `Không gọi được API video`.
- Sau lưu, network chỉ còn request `/api/video/edit`; không còn gọi refresh detail phụ từ nút lưu.
- Cache dashboard và detail sau reload đều giữ tiêu đề `Bấm vào giỏ hàng để mua 👆 #shophuyvan #banchailongmem`.
- Mobile 390px: không tràn ngang, nút `Lưu thông tin video` kéo tới được và vẫn bấm được.

##### Trạng thái vận hành

- Shop có API: `chihuy1984` đã lưu/sửa video qua Shopee Video API riêng, có log backend và cache core giữ đúng tiêu đề sau khi lưu.
- Shop không API: vẫn khóa thao tác sửa video API; chỉ dùng kho video/tham chiếu tay, không gắn nhãn đồng bộ API thật.
- Lazada/TikTok: chưa có adapter sửa video trong phase này; không bị ảnh hưởng bởi sửa lỗi Shopee Video.

#### 2026-05-08 - Lazada Media Center video và endpoint trong hình

##### Việc đã làm

- Worker Video thêm Lazada Media Center: `GET /api/video/lazada/quota`, `GET /api/video/lazada/detail`, `POST /api/video/lazada/image-upload`, `POST /api/video/lazada/upload`, `POST /api/video/lazada/remove`.
- Lazada upload video chạy đúng flow tài liệu: `/media/video/block/create` -> `/media/video/block/upload` -> `/media/video/block/commit`, lưu kết quả vào `marketplace_video_library` và `marketplace_video_detail_snapshots`.
- Upload ảnh cover Lazada dùng `/image/upload`; xóa video Lazada yêu cầu `confirm_remove = XOA_VIDEO_LAZADA` để tránh xóa thật nhầm.
- Capability matrix đổi Lazada có API sang `video_sync_mode=lazada_media_api`, `supports_video_library_api=true`, `supports_video_write_api=true`, `supports_video_analytics_api=false`.
- UI `dashboard_video.html` thêm tab `Lazada video`: chọn shop, đọc quota, upload cover, upload video, tra video_id; ghi rõ Lazada chưa có analytics/list đồng cấp Shopee.
- Advanced API center thêm feature/module `Lazada Media Center video` và permission matrix Media Center API.
- Checklist cập nhật thêm nhóm endpoint Shopee Media/MediaSpace và Shopee Shop trong hình; các endpoint ghi hồ sơ/holiday mode vẫn để trạng thái cần guard riêng.

##### Kiểm tra code

- `node --check apps/worker-api/src/routes/video.js` pass.
- `node --check apps/worker-api/src/routes/api-sync.js` pass.
- `node --check apps/worker-api/src/routes/api-features.js` pass.
- `node --check apps/worker-api/src/routes/api-modules.js` pass.
- `node --check apps/worker-api/src/core/marketplace-shop-capability-core.js` pass.
- `node --check apps/fe/js/video/video-dashboard.js` pass.
- `git diff --check` cho cụm file video/API/docs pass, chỉ còn cảnh báo CRLF của `dashboard_video.html`.

##### Deploy

- Worker API production: `7200f7de-4e44-4149-891f-a4ec85b562df`.
- Frontend production: `42c7a483-9e29-41d8-b21b-3e3082250861`.

##### Kiểm production thật

- `/api/video/capabilities` production trả `6` shop; Lazada `kinhdoanhonlinegiasoc@gmail.com` có `video_sync_mode=lazada_media_api`, `video_ready=1`, `supports_video_library_api=true`, `supports_video_write_api=true`, `supports_video_analytics_api=false`.
- `GET /api/video/lazada/quota?shop=kinhdoanhonlinegiasoc%40gmail.com` trả `status=ok`, `capacity_size=42949672960`, `used_size=3574683625`, `remaining_size=39374989335`, request id Lazada `21541e4017782454413085923`.
- `POST /api/video/lazada/remove` không có chuỗi xác nhận trả lỗi tiếng Việt `Lệnh xóa Lazada là thao tác thật... confirm_remove = XOA_VIDEO_LAZADA`.
- Production `dashboard_video.html?view=lazada` tải đúng asset `video-dashboard.js?v=video-lazada-media-20260508a`.
- Chrome CDP mở trang live, bấm thật tab `Lazada video` và nút `Đọc quota`: panel hiện shop Lazada, quota còn lại `37550.9 MB`, đã dùng `3409.1 MB`, tổng `40960.0 MB`, trạng thái `Đã đọc quota Lazada Media Center.`
- Mobile 390px: `bodyWidth=390`, không tràn ngang; tab Lazada vẫn hiển thị đúng shop và ghi chú Media Center.
- Profile kiểm đang là reviewer nên auth-guard khóa nút upload thật bằng `disabled`, đúng chính sách chỉ đọc; chưa upload video thật để tránh tạo media ngoài yêu cầu kiểm thử.

##### Trạng thái vận hành

- Shop Lazada có API: dùng API chính thức để đọc quota, upload cover, upload video theo block và tra trạng thái `video_id`; dữ liệu media lưu vào core video chung.
- Shop Lazada không có API: vẫn là tham chiếu tay/Seller Center, không gắn nhãn upload API.
- Shopee: nhóm endpoint Media/MediaSpace trong hình đã được ghi nhận vào checklist; flow Shopee Video hiện vẫn dùng app/token Video riêng và guard quyền như trước.
- Shopee Shop: endpoint profile/warehouse/notification/brand/holiday mode trong hình đã ghi vào phase shop, nhưng `update_profile` và `set_shop_holiday_mode` chưa bật vì cần preview/log/xác nhận riêng.
- Lazada analytics/list video: chưa có endpoint tương đương Shopee trong bộ tài liệu đã rà, nên dashboard hiệu quả Lazada chưa tính view/đơn/doanh số từ video.

#### 2026-05-08 - Đa shop thêm luồng đăng tay cho shop chưa API

##### Việc đã làm

- Backend `POST /api/video/multi-shop/preview` phân biệt rõ shop API và shop chưa API: shop đủ quyền video trả `ready`, shop thiếu Video API nhưng đủ tiêu đề/sản phẩm/guard trả `manual_upload`.
- Backend `POST /api/video/multi-shop/queue` vẫn tạo queue cho shop có API, nhưng với shop chưa API chỉ lưu action log `manual_upload_multi_shop_campaign`, kèm `campaign_video_key`, caption, item, giờ đăng và link Creator Center; không giả lập là đã đồng bộ API.
- UI tab `Đa shop` thêm tổng quan `Đăng tay`, nút `Copy nội dung đăng`, link `Mở Creator Center`, và nút chính đổi thành `Tạo lịch API / lưu log đăng tay`.
- HTML đổi cache bust sang `video-multishop-manual-20260508b` để trình duyệt đang mở không giữ JS/CSS cũ.

##### Kiểm tra code

- `node --check apps/fe/js/video/video-dashboard.js` pass.
- `node --check apps/worker-api/src/routes/video.js` pass.
- `git diff --check` cho các file video/checklist pass, chỉ có cảnh báo CRLF của file HTML.

##### Deploy

- Worker API production: `98e35eb0-083e-4a20-ba97-7e993ab39ab3`.
- Frontend production lần cuối: `ff413462-bd34-4199-8fdc-b142ecfaaf34`.

##### Kiểm production thật

- `/api/video/capabilities` production trả `6` shop, trong đó Shopee `chihuy1984` đang `video_ready=1`, các shop Shopee còn lại chưa có Video API riêng.
- `POST /api/video/multi-shop/preview` production với `chihuy1984 + chihuy2309` trả `summary.total=2`, `ready=1`, `manual_upload=1`, `missing_api=1`.
- Row `chihuy1984` trả `status_code=ready`, `can_queue=1`.
- Row `chihuy2309` trả `status_code=manual_upload`, `manual_required=1`, `manual_upload_url=https://banhang.shopee.vn/creator-center/video-upload/upload`.
- Frontend production `dashboard_video.html` đã trả đúng asset version `video-multishop-manual-20260508b`; CSS production có class `.video-manual-actions`.
- Chrome production qua CDP mở tab `dashboard_video.html?view=multi&shop=chihuy1984`, thao tác UI thật bằng nút `Kiểm tra chiến dịch`: status hiển thị `1 shop tạo lịch API, 1 shop đăng tay`; row `chihuy2309` có khối đăng tay, row `chihuy1984` không có khối đăng tay, các shop chưa chọn `khogiadungcona/phambich2312` không còn hiện khối đăng tay.
- Kiểm manual-only bằng `POST /api/video/multi-shop/queue` production với riêng `chihuy2309`: route trả `status=ok`, `rows=[]`, `manual_rows=1`, message báo `0 job API` và `1 shop chưa API đã lưu log đăng tay`; không gọi upload Shopee vì không có shop API trong payload.
- Dọn dữ liệu test manual-only: xóa R2 key `video-upload-campaign/20260508/vcmp_codex_manual_only_20260508a/codex-manual-only.mp4`, xóa `2` action log test, kiểm lại D1 còn `log_count=0`, `queue_count=0`, R2 trả `key does not exist`.

##### Trạng thái vận hành

- Shop có API: `chihuy1984` đi queue API như cũ, vẫn có guard token/quyền, tiêu đề, sản phẩm, thời lượng và video trùng.
- Shop không API: hiển thị trong tab `Đa shop` dưới dạng `Đăng tay qua Seller Center`; người vận hành copy nội dung, mở Creator Center và upload tay đúng shop, còn OMS lưu log chiến dịch.
- Lazada/TikTok: chưa có adapter đăng video đa sàn trong phase này; vẫn giữ ở luồng tham chiếu/kho video, không bị gắn nhãn Shopee Video API.

#### 2026-05-08 - Sửa lỗi Shopee Video `cover 0 is illegal`

##### Việc đã làm

- Backend `POST /api/video/edit` không còn tin trực tiếp `cover_image_url` từ UI nếu giá trị là rác như `0`, số thuần, `null` hoặc không phải URL ảnh hợp lệ.
- Khi người vận hành chỉ sửa tiêu đề/sản phẩm, backend tự lấy cover hợp lệ theo thứ tự: payload hợp lệ, cache chi tiết, thư viện video, rồi Shopee `get_cover_list`; sau đó mới gọi API sửa video.
- Frontend tab `Chi tiết` lọc cover không hợp lệ trước khi hiển thị/chọn/lưu; nếu không có cover hợp lệ từ UI thì gửi rỗng để backend fallback, không gửi `0`.
- HTML đổi cache bust sang `video-cover-fallback-20260508a`.

##### Kiểm tra code

- `node --check apps/worker-api/src/routes/video.js` pass.
- `node --check apps/fe/js/video/video-dashboard.js` pass.
- `git diff --check` cho cụm video pass, chỉ còn cảnh báo CRLF của `dashboard_video.html`.

##### Deploy

- Worker API production: `718c50b6-0470-4d79-be88-38738facc751`.
- Frontend production: `188becb8-b1c0-4065-99d7-c976cb788e32`.

##### Kiểm production thật

- `dashboard_video.html` production trả đúng asset `video-dashboard.js?v=video-cover-fallback-20260508a`.
- Refresh detail thật cho video `vn-11110122-6v8go-mfygtcatbqj170` trả HTTP `200` và có `19` cover hợp lệ từ Shopee.
- Gọi lại đúng case lỗi với payload `cover_image_url: "0"` cho video trên: `/api/video/edit` trả HTTP `200`, `success_list` có `vn-11110122-6v8go-mfygtcatbqj170`, không còn lỗi `cover 0 is illegal`.
- Chrome production qua CDP mở tab `dashboard_video.html?view=detail&shop=chihuy1984`, bấm thật `Lưu thông tin video`: UI hiện `Đã gửi lệnh sửa thông tin video lên Shopee`, network `/api/video/edit` HTTP `200`, body gửi lên có `cover_image_url` là URL hợp lệ từ Shopee, không phải `0`.
- Mobile 390px trong tab `Chi tiết`: `bodyScrollWidth=390`, không tràn ngang; nút `Lưu thông tin video` hiện được; danh sách cover có `19` nút và đều là URL hợp lệ.

##### Trạng thái vận hành

- Shop có API: `chihuy1984` sửa video bằng Shopee Video API riêng; backend tự fallback cover hợp lệ để người vận hành không bị lỗi khi chỉ sửa tiêu đề/sản phẩm.
- Shop không API: vẫn khóa sửa video bằng API; chỉ dùng luồng đăng tay/tham chiếu, không gắn nhãn đồng bộ API thật.
- Lazada/TikTok: chưa có adapter sửa video trong phase này; không bị ảnh hưởng.

#### 2026-05-09 - Tách cache video Shopee đã đăng và bản nháp

##### Việc đã làm

- Backend `/api/video/sync` chỉ lưu video Shopee `status=300` vào kho `Đã đăng`; các dòng `status=200` trả lẫn trong list `post` được bỏ qua và dọn khỏi cache sai bucket.
- Luồng xóa video phân biệt lại: video đã đăng dùng `post_id`, bản nháp/non-300 dùng `video_upload_id`, tránh xóa nhầm hoặc gọi sai định danh Shopee.
- Frontend `dashboard_video.html` đổi tiêu đề kho theo bộ lọc `Video đã đăng / Bản nháp / Video đã xóa trong cache` và ghi rõ nơi lấy lại video đã đồng bộ ngay trên bảng.

##### Kiểm tra code

- `node --check apps/worker-api/src/routes/video.js` pass.
- `node --check apps/worker-api/src/core/video-analytics-core.js` pass.
- `node --check apps/fe/js/video/video-dashboard.js` pass.

##### Deploy

- Worker API production: `4f3ebdaa-0ba1-480b-b762-cd806e1ae358`.
- Frontend production: `800fd418-4a3e-4acb-8806-435ef04832d4`.

##### Kiểm production thật

- D1 production shop `chihuy1984` sau dọn cache: `281` video đã đăng thật, `7` bản nháp, `21` dòng đã xóa/cache xóa.
- Còn `176` video đã đăng thật có tiêu đề cũ `Bấm vào giỏ hàng...`; lần xóa trước chỉ xóa đúng `20` video đã chọn, không phải toàn bộ nhóm tiêu đề cũ.
- In-app browser production mở `dashboard_video`, chọn bộ lọc `Bản nháp`: tiêu đề bảng hiện `Bản nháp (7/7)`, dòng hướng dẫn hiển thị đúng số `Đã đăng thật: 281 · Bản nháp: 7 · Đã xóa trong cache: 21 · Tiêu đề cần xử lý: 176`, không có lỗi font tiếng Việt.

##### Trạng thái vận hành

- Shop có API: `chihuy1984` đọc/xóa/sửa video bằng Shopee Video API; chưa tự bấm đăng lại bản nháp từ OMS vì đây là thao tác ghi thật cần thêm màn kiểm lỗi trước khi gọi `post_video`.
- Shop chưa API: vẫn dùng Chrome local/đăng tay, không gắn nhãn đồng bộ API.
- Lazada/TikTok: không bị ảnh hưởng bởi sửa cache Shopee.

#### 2026-05-08 - Shop chưa API có job Chrome local để đăng video

##### Việc đã làm

- Luồng `Đa shop` không còn chỉ lưu log đăng tay cho shop Shopee chưa API; giờ tạo job queue riêng trạng thái `browser_upload_required`.
- Cron API chỉ claim status `queued`, nên job Chrome local không bị cron API đăng nhầm.
- Worker thêm:
  - `GET /api/video/upload-queue/file` để helper local tải file video gốc từ R2 theo `queue_id`.
  - `POST /api/video/upload-queue/browser-status` để helper/local UI ghi trạng thái `browser_opening`, `browser_uploading`, `browser_preview_ready`, `browser_login_required`, `browser_error`, `browser_posted`.
- Local helper thêm route `POST/GET /video-upload-preview`; GET dùng cho trường hợp Chrome chặn fetch localhost từ web production.
- Thêm script `auto OMS Python/oms_python/platforms/shopee/video/browser_upload.py`:
  - mở đúng profile shop từ `data/shops.json`,
  - mở Shopee Creator Center,
  - tải file video từ R2 về máy,
  - nếu shop đã login thì đưa file vào input upload, điền caption nếu tìm thấy ô phù hợp, thử điền ô tìm sản phẩm nếu ô đã hiện,
  - dừng ở màn preview, không bấm đăng.
- UI log upload thêm nút `Mở Chrome preview` cho job Chrome local và nút `Đã đăng tay` để người vận hành xác nhận sau khi tự bấm đăng trên Seller Center.

##### Kiểm tra code

- `node --check apps/worker-api/src/routes/video.js` pass.
- `node --check apps/worker-api/src/core/video-analytics-core.js` pass.
- `node --check apps/fe/js/video/video-dashboard.js` pass.
- `python -m py_compile` pass cho `local_helper/server.py` và `shopee/video/browser_upload.py`.
- `git diff --check` cho cụm video/helper pass, chỉ còn cảnh báo CRLF của `dashboard_video.html`.

##### Deploy

- Worker API production: `192aaaec-dd2d-44bc-b00e-0c49c1de9051`.
- Frontend production cuối: `098b25cd-371f-4da5-a5c4-a0f7ba6f9c9e`.
- Local helper đã restart để nhận route `/video-upload-preview`.

##### Kiểm production thật

- Production `dashboard_video.html` load đúng asset `video-dashboard.js?v=video-browser-upload-20260508a`.
- Tạo thử chiến dịch `vcmp_codex_browser_local_20260508a` cho shop chưa API `chihuy2309`: preview trả `status_code=manual_upload`, khi tạo queue trả `manual_rows[0].status=browser_upload_required`, R2 key dùng chung file campaign.
- Gọi helper local thật cho job test: helper mở Chrome profile `chihuy2309`, mở URL Shopee Creator Center và cập nhật job sang `browser_login_required` vì profile cần đăng nhập/xác minh Seller Center; không upload tiếp và không bấm đăng.
- UI production tab `Đa shop`/log shop `chihuy2309` hiển thị nút `Mở Chrome preview`; link trỏ về `http://127.0.0.1:8765/video-upload-preview?...`.
- Đã dọn dữ liệu test: hủy job, xóa `marketplace_video_upload_queue`, xóa `marketplace_video_action_logs` theo campaign/queue test, xóa file tạm local; kiểm lại `queue_count=0`, `log_count=0`.

##### Trạng thái vận hành

- Shop có API: vẫn đi queue API Shopee Video riêng, cron chỉ chạy status `queued`.
- Shop chưa API: đi job Chrome local, phải mở đúng profile/login Seller Center, hệ thống chỉ tự đưa tới preview; người vận hành tự kiểm và tự bấm đăng, sau đó bấm `Đã đăng tay` để log.
- Lazada/TikTok: chưa nối luồng video browser/upload trong phase này.

#### 2026-05-08 - Sửa lỗi cover khi sửa liên tiếp nhiều video Shopee

##### Việc đã làm

- Backend `POST /api/video/edit` không còn ưu tiên mù `cover_image_url` do UI gửi lên. Cover chỉ được dùng nếu URL thuộc đúng `video_upload_id` hiện tại.
- Nếu UI còn giữ cover của video trước, backend tự bỏ qua và lấy lại cover đúng theo thứ tự: cache chi tiết, Shopee `get_cover_list`, rồi cache thư viện cùng video.
- Frontend tab `Chi tiết` thêm guard `preferredVideoCoverUrl`: khi đổi video, cover đang chọn phải chứa đúng `video_upload_id`; nếu không đúng thì reset về cover của video hiện tại.
- Nút `Kiểm tra hiệu suất video`/`Làm mới chi tiết` cũng reset lại detail, sản phẩm gắn kèm, cover và gợi ý AI theo video mới trước khi load sâu, tránh giữ form của video trước.
- HTML đổi cache bust sang `video-cover-per-video-20260508b`.

##### Kiểm tra code

- `node --check apps/worker-api/src/routes/video.js` pass.
- `node --check apps/fe/js/video/video-dashboard.js` pass.
- `git diff --check` cho cụm video pass, chỉ còn cảnh báo CRLF của `dashboard_video.html`.

##### Deploy

- Worker API production: `b08cec02-b087-4127-9206-70e23c6f202a`.
- Frontend production cuối: `d79fb3a6-c57c-459f-83c5-204173bc6575`.

##### Kiểm production thật

- API production: cố tình gửi cover của video `vn-11110122-6v8go-mfygtcatbqj170` khi sửa video `vn-11110122-6v8gq-mhvjs56fzqip4b`; route vẫn trả `status=ok`, Shopee nhận lệnh thành công và cover phản hồi thuộc đúng video `vn-11110122-6v8gq-mhvjs56fzqip4b`.
- Frontend production trả đúng asset `video-dashboard.js?v=video-cover-per-video-20260508b`.
- Chrome production profile `ProductionAdminTest`: mở `dashboard_video.html?view=detail&shop=chihuy1984`, chuyển liên tiếp từ video `vn-11110122-6v8go-mfygtcatbqj170` sang `vn-11110122-6v8gq-mhvjs56fzqip4b`, cover grid có `22` ảnh và toàn bộ đều thuộc video mới.
- Bấm thật `Lưu thông tin video`: request `/api/video/edit` HTTP `200`, body UI gửi `cover_image_url` thuộc đúng video `vn-11110122-6v8gq-mhvjs56fzqip4b`, UI hiện `Đã gửi lệnh sửa thông tin video lên Shopee.`

##### Trạng thái vận hành

- Shop có API: `chihuy1984` có thể sửa liên tiếp nhiều video trong tab `Chi tiết`; UI và backend đều khóa cover theo đúng video đang chọn.
- Shop chưa API: vẫn đi luồng Chrome local/đăng tay, không gọi sửa video API.
- Lazada/TikTok: chưa có adapter sửa video trong phase này; không bị ảnh hưởng.

#### 2026-05-09 - Đánh giá khách hàng phase 1/2/3

##### Việc đã làm

- Backend review core bổ sung:
  - `GET /api/reviews/actions` và `/api/reviews/action-logs` để đọc hàng đợi/log phản hồi review.
  - `POST /api/reviews/reply-suggest` để tạo gợi ý phản hồi từ review đã lưu, có guard chặn số điện thoại, kéo khách ra ngoài sàn, chuyển khoản và hứa bồi thường ngoài quy trình.
  - `POST /api/reviews/reply-action` để duyệt nháp, hủy, đánh dấu đã gửi tay hoặc ghi `send_locked` khi bấm gửi thật nhưng khóa live chưa mở.
- Frontend thêm page riêng `apps/fe/pages/reviews.html` và `apps/fe/js/reviews/reviews.js`:
  - Phase 1: tổng quan review, review xấu, cần trả lời, có media, thiếu mapping, review xấu trùng ADS.
  - Phase 2: chọn từng review còn quyền trả lời, tạo gợi ý phản hồi và lưu nháp vào hàng đợi.
  - Phase 3: xem hàng đợi/log, duyệt nháp, copy gửi tay, đánh dấu đã gửi tay, hủy hoặc thử gửi thật ở trạng thái khóa an toàn.
- `admin-products.html` thêm nút mở trang đánh giá từ khối `Review xấu theo sản phẩm`.
- `profit-dashboard.html` thêm link `Đánh giá khách hàng` trên sidebar.
- `auth-guard.js` thêm quyền truy cập `reviews.html` cho `admin`, `manager`, `cskh`, `reviewer`; tài khoản reviewer vẫn bị chặn POST theo guard chung.

##### Shop có API

- Shopee/Lazada có API đọc review bằng endpoint chính thức đã nối trước đó và hiển thị trên page mới.
- Người vận hành có thể đồng bộ review đọc-only, repair mapping và tạo nháp phản hồi theo từng review.

##### Shop không có API

- Không gọi Open Platform và không gắn nhãn đồng bộ API.
- Chỉ xem dữ liệu đã lưu/import trong review core; nếu cần phản hồi thì dùng nháp để copy gửi tay trên Seller Center và đánh dấu lại trong hàng đợi.

##### Khóa an toàn

- Chưa tự gửi phản hồi thật lên Shopee/Lazada. Nút `Gửi thật` trên page mới chỉ cập nhật log sang `send_locked` để tránh phản hồi sai khách.
- Bước mở khóa sau phải test quyền `Product.reply_comment` và `/review/seller/reply/add`, có log request/response và chỉ mở cho shop/token hợp lệ.

#### 2026-05-10 - AI auto-reply chat có runner, dry-run production và rà endpoint chat

##### Việc đã làm

- Backend chat thêm cấu hình auto-reply trong `marketplace_chat_settings`:
  - `ai_auto_reply_mode`: `off / dry_run / live`
  - `ai_auto_reply_platforms`
  - `ai_auto_reply_limit`
  - `ai_auto_reply_hold_seconds`
  - `ai_auto_reply_max_age_hours`
  - `ai_auto_reply_handoff_enabled`
- Thêm bảng log `marketplace_chat_ai_auto_reply_logs` để lưu từng lượt tự xử lý theo `platform + shop + conversation_id + source_message_id`.
- Thêm runner `runChatAiAutoReplyBatch`:
  - chỉ chọn hội thoại API có tin cuối là khách nhắn,
  - chỉ lấy tin mới trong khung giờ an toàn, mặc định `2` giờ để tránh xử lý lại hội thoại cũ khi bật live,
  - bỏ hội thoại đã khóa AI tự động,
  - chống gửi lặp theo message nguồn,
  - gọi chung luồng `ai-draft -> guard`,
  - nếu đủ an toàn thì `live` mới gọi `/api/chat/send`,
  - nếu cần duyệt thì gửi/ghi câu giữ nhịp tùy mode và khóa hội thoại ở live.
- Worker cron 5 phút gọi runner nhưng chỉ hoạt động khi mode khác `off`.
- Thêm route `POST /api/chat/auto-reply/run` và `GET /api/chat/auto-reply/logs`.
- Frontend tab `AI & Luật` thêm khối `AI tự trả lời` với mode `Tắt / Chạy thử / Gửi thật`, chọn Shopee API hoặc Lazada IM API, giới hạn mỗi lượt, thời gian chờ, khóa tuổi tin mới tối đa theo giờ, công tắc câu giữ nhịp, nút `Chạy thử ngay` và `Tải log auto`.
- Production đã bật mode `dry_run` cho Shopee API, chưa bật `live`.

##### Rà endpoint chat

- Shopee:
  - Repo đang dùng `sellerchat/get_conversation_list`, `sellerchat/get_message`, `sellerchat/send_message`.
  - Reference public local vẫn chưa có bản xác nhận đầy đủ, nên giữ trạng thái `guarded_internal`.
  - Còn thiếu docs/endpoint chính thức cho mark-read, recall, media chat và mở thread từ `order_sn`.
- Lazada:
  - Reference local có đủ 7 endpoint IM: `/im/session/list`, `/im/session/get`, `/im/message/list`, `/im/message/send`, `/im/session/open`, `/im/session/read`, `/im/message/recall`.
  - Repo đã nối `session/list`, `message/list`, `message/send` text và `session/read`.
  - Chưa nối `session/get`, `session/open`, `message/recall` và các template gửi media/thẻ/voucher/video/follow.

##### Kiểm tra code

- `node --check apps/worker-api/src/routes/chat.js` pass.
- `node --check apps/worker-api/src/index.js` pass.
- `node --check apps/fe/js/dashboard/chat.js` pass.
- `git diff --check` pass cho cụm chat, chỉ có cảnh báo CRLF sẵn của một số file.
- Worker dry-run deploy pass.
- Frontend deploy bằng `wrangler deploy` cho Worker static assets; lệnh `wrangler pages deploy --dry-run` không dùng cho cấu hình hiện tại vì không có Pages project tương ứng.

##### Deploy production

- Worker: `f8017e53-d229-4caf-9c8f-3f658020cfce`.
- Frontend/static assets: `93f93a24-e8bb-4b62-af65-adcfbbc9ea91`.

##### Kiểm production thật

- Gọi `POST /api/chat/auto-reply/run` với `dry_run=true`, `platforms=["shopee","lazada"]`, `limit=2`, `hold_seconds=0`:
  - trả `status=ok`, `mode=dry_run`,
  - xử lý `2` hội thoại,
  - cả 2 đều `would_handoff`,
  - không gửi tin thật.
- Gọi lại `POST /api/chat/auto-reply/run` sau khi thêm khóa tuổi tin với `platforms=["shopee"]`, `limit=3`, `hold_seconds=20`, `max_age_hours=2`:
  - trả `status=ok`, `mode=dry_run`,
  - `candidates=0`, `processed=0`,
  - xác nhận không kéo lại hội thoại cũ khi không có tin khách mới trong 2 giờ.
- Bấm `Chạy thử ngay` trên UI production:
  - trả trạng thái `Chạy thử xong: 0 hội thoại, chế độ dry_run.`,
  - log production vẫn hiển thị các dòng `would_handoff` cũ để rà soát,
  - không gửi tin thật.
- Mở production bằng Chrome profile `ProductionAdminTest`:
  - asset JS/CSS đã load cache-bust `chat-auto-reply-20260510`,
  - modal `Cài đặt chat sàn` tab `AI & Luật` hiển thị khối `AI tự trả lời`,
  - mode hiện tại `dry_run`,
  - Shopee API được chọn, Lazada IM API chưa chọn,
  - ô `Chỉ xử lý tin mới tối đa (giờ)` hiển thị `2`,
  - ảnh kiểm lưu ở `artifacts/chat-auto-reply-production-safety.png`.

##### Trạng thái vận hành

- Shop có API:
  - Shopee API đã bật canary `live` riêng shop `chihuy2309`, limit `1`, chỉ xử lý tin mới tối đa `2` giờ.
  - Lazada IM có đủ nền API text/read nhưng chưa bật trong auto-reply mặc định cho đến khi canary live.
- Shop không API:
  - Không chạy auto-reply từ Worker vì không có Chrome/server browser; vẫn dùng luồng helper/local hoặc thao tác tay có log.
- Bị khóa an toàn:
  - `live` không còn mở đại trà; nếu không có shop canary cụ thể thì Worker trả `disabled` và không xử lý hội thoại nào.
  - Runner chỉ lấy tin khách mới trong `2` giờ mặc định, tránh bật live rồi tự xử lý lại các hội thoại cũ.
  - Các hội thoại cần duyệt hoặc bị guard chặn sẽ không gửi nội dung AI tự do; chỉ có thể dùng câu giữ nhịp an toàn và khóa AI tự động khi live.

#### 2026-05-10 - Bật canary live AI auto-reply cho Shopee shop chihuy2309

##### Việc đã làm

- Backend thêm `ai_auto_reply_shops` vào `marketplace_chat_settings` và runner auto-reply.
- Runner chỉ chọn hội thoại có `platform` đúng cấu hình và `shop/shop_id` nằm trong danh sách canary.
- Khóa an toàn mới: nếu mode `live` nhưng không có shop canary thì route/cron trả `disabled`, không tự gửi cho toàn sàn.
- Frontend tab `AI & Luật` thêm ô `Shop canary được phép live` và truyền danh sách shop này khi lưu/chạy thử.
- Cache-bust FE đổi sang `chat-auto-reply-canary-20260510`.

##### Deploy production

- Worker: `9c9c537a-00a8-439e-b14e-5700ac1246ca`.
- Frontend/static assets: `8c4aeea2-3a30-4601-aafb-8a88da4ae798`.

##### Kiểm production thật

- Gọi `POST /api/chat/auto-reply/run` với `mode=live` nhưng `shops=[]`:
  - trả `status=disabled`,
  - lý do `Auto-reply live cần khai báo shop canary cụ thể.`,
  - `processed=0`.
- Gọi `POST /api/chat/auto-reply/run` ở `dry_run` riêng `shops=["chihuy2309"]`:
  - trả `status=ok`,
  - `shops=["chihuy2309"]`,
  - `candidates=0`, `processed=0`.
- Lưu production settings:
  - `ai_auto_reply_mode=live`,
  - `ai_auto_reply_platforms=["shopee"]`,
  - `ai_auto_reply_shops=["chihuy2309"]`,
  - `ai_auto_reply_limit=1`,
  - `ai_auto_reply_hold_seconds=20`,
  - `ai_auto_reply_max_age_hours=2`,
  - `ai_auto_reply_handoff_enabled=1`.
- Gọi route live theo settings sau khi lưu:
  - trả `mode=live`,
  - `dry_run=false`,
  - `shops=["chihuy2309"]`,
  - `candidates=0`, `processed=0`, không có tin cũ bị gửi.
- Mở UI production bằng Chrome profile `ProductionAdminTest`:
  - mode hiển thị `live`,
  - Shopee bật, Lazada tắt,
  - shop canary hiển thị `chihuy2309`,
  - limit `1`, chờ `20` giây, tuổi tin tối đa `2` giờ,
  - JS/CSS đã load `chat-auto-reply-canary-20260510`,
  - ảnh kiểm lưu ở `artifacts/chat-auto-reply-canary-chihuy2309.png`.

##### Trạng thái vận hành

- Shop `chihuy2309` có thể được cron auto-reply live nếu có tin khách mới đủ điều kiện trong 2 giờ gần nhất.
- Các shop Shopee khác, Lazada, TikTok và shop không API chưa được live auto-reply.
- Bước tiếp theo là theo dõi log `marketplace_chat_ai_auto_reply_logs` vài vòng trước khi tăng limit hoặc thêm shop canary.

#### 2026-05-10 - Sửa nút gửi tay trong chat không chạy

##### Nguyên nhân

- Frontend `sendChatReply()` khai báo nội dung bằng `const text` nhưng sau bước guard lại gán lại `text = ...`.
- Lỗi này làm trình duyệt ném `Assignment to constant variable` trước khi vào khối gửi API, nên người vận hành bấm `Gửi` nhưng không thấy tin đi và UI không báo rõ.
- Hội thoại trong ảnh `phuongto.rt / chihuy2309` là hội thoại seed từ OMS:
  - `conversation_id=automation-shopee-seed-nhe6qz`,
  - `buyer_id` trống,
  - `transport=browser`.
  Vì vậy SellerChat API chính thức không gửi trực tiếp được; cập nhật mới: với shop API như `chihuy2309`, frontend vẫn gọi API trước, nếu đúng lỗi `missing_buyer_id` ở hội thoại seed OMS thì mới fallback helper local có kiểm soát.

##### Việc đã làm

- Đổi biến trong `sendChatReply()` từ `const text` sang `let text`.
- Đổi cache-bust FE sang `chat-send-fix-20260510`.
- Deploy lại frontend/static assets.

##### Deploy production

- Frontend/static assets: `abb37f85-5b50-480d-9895-2a413c285343`.

##### Kiểm production thật

- `node --check apps/fe/js/dashboard/chat.js` pass.
- `git diff --check` pass cho cụm FE, chỉ còn cảnh báo CRLF sẵn có ở `profit-dashboard.html`.
- API production `GET /api/chat/conversations?q=phuongto.rt` xác nhận hội thoại ảnh đang là seed browser, chưa có `buyer_id`.
- API production `POST /api/chat/send` với hội thoại `phuongto.rt`, không dry-run:
  - trả HTTP `502`,
  - `error=missing_buyer_id`,
  - không gửi tin lên sàn.
- UI production bằng Chrome profile `ProductionAdminTest`:
  - JS đã load `chat-send-fix-20260510`,
  - bấm nút `Gửi` trong luồng kiểm có chặn request thật,
  - request `/api/chat/guard` và `/api/chat/send` đều được gọi,
  - không còn lỗi JavaScript,
  - ảnh kiểm lưu ở `artifacts/chat-send-fix-verify.png`.
- Helper local `http://127.0.0.1:8765/health` đang chạy OK.
#### 2026-05-10 - Sửa phân loại shop API khi gửi chat Shopee seed từ OMS

##### Nguyên nhân

- `chihuy2309` là shop Shopee có API: production `/api/chat/shops` trả `transport=api`, `scan_mode=api_direct`, `api_available=1`, `api_token_live=1`.
- Hội thoại `phuongto.rt / chihuy2309` là hội thoại seed từ OMS, chưa phải thread Shopee thật:
  - `conversation_id=automation-shopee-seed-nhe6qz`,
  - `buyer_id` trống,
  - tạo từ đơn `260508T7H2B2A8`.
- Code cũ ép mọi seed Shopee sang `transport=browser`, làm UI hiểu sai rằng shop API có thể fallback helper Chrome khi bấm `Gửi`.

##### Việc đã làm

- Backend `orderSeedTransport()` đã đổi: Shopee có API giữ `transport=api`; chỉ shop Shopee chưa API mới dùng seed browser.
- Backend khi gửi Shopee official nếu thiếu `buyer_id` sẽ thử kéo metadata từ `/api/v2/sellerchat/get_conversation_list` theo tên khách trước khi báo lỗi.
- Backend lưu metadata hội thoại từ danh sách SellerChat để gắn `conversation_id/buyer_id/buyer_name` chính thức khi API trả đủ.
- Identity core không còn cho hội thoại chính thức Shopee/Lazada bị alias ngược vào seed/browser cũ.
- Frontend không còn fallback helper local cho hội thoại Shopee nếu shop resolve được là shop API.
- Cache-bust FE đổi sang `chat-api-shop-send-20260510`.

##### Deploy production

- Worker: `cafb5be7-c8d6-4ce3-82b3-cf4da8a7af76`.
- Frontend/static assets: `f83375a1-3fc3-423d-826f-4fac902f63b2`.

##### Kiểm production thật

- `node --check apps/worker-api/src/routes/chat.js` pass.
- `node --check apps/fe/js/dashboard/chat.js` pass.
- `git diff --check` pass cho cụm sửa, chỉ còn cảnh báo CRLF cũ ở `profit-dashboard.html`.
- Production `/api/chat/shops` xác nhận `chihuy2309` là Shopee API shop: `transport=api`, `scan_mode=api_direct`, token còn sống.
- Production `/api/chat/conversations?q=phuongto.rt` hiện `transport=api`, `scan_mode=api_direct`; không còn hiện là browser.
- Production `POST /api/chat/send` dry-run cho hội thoại seed `phuongto.rt` trả HTTP `502`, `error=missing_buyer_id`, không gửi tin lên sàn. Đây là kết quả đúng vì API chưa tìm được thread chính thức cho khách này.
- Production dry-run với thread Shopee API có sẵn `conversation_id=650712129903368193`, `buyer_id=151505724` trả HTTP `200` và sinh payload `/api/v2/sellerchat/send_message`, xác nhận luồng API vẫn gửi được khi thread có `buyer_id`.
- UI production bằng Chrome profile `ProductionAdminTest`:
  - tải `chat.js?v=chat-api-shop-send-20260510`,
  - thao tác Gửi qua dry-run chỉ gọi `/api/chat/send`,
  - không gọi helper local `/chat-send`,
  - UI báo đúng: shop có API nhưng hội thoại chưa có `buyer_id/to_id` chính thức,
  - ảnh kiểm lưu ở `artifacts/chat-api-shop-send-fix-verify.png`.

##### Trạng thái vận hành

- Shop API `chihuy2309`: gửi Shopee SellerChat được khi hội thoại có `buyer_id/to_id` chính thức từ API.
- Hội thoại seed từ đơn chưa có thread thật: chưa gửi tự động được qua API; cần endpoint Shopee mở thread từ `order_sn` hoặc cần khách/shop có thread chat thật để `get_conversation_list` trả `buyer_id`.
- Shop không API: chỉ Shopee/TikTok mới dùng helper local có kiểm soát; Lazada vẫn không fallback Chrome.

#### 2026-05-10 - Mở fallback có kiểm soát cho nút `Nhắn khách` từ đơn Shopee API

##### Nguyên nhân cập nhật

- Thực tế vận hành cần bấm `Nhắn khách` từ đơn hàng để gửi ngay cho khách, nhưng Shopee API `send_message` bắt buộc có `buyer_id/to_id`.
- Với hội thoại seed OMS như `phuongto.rt / automation-shopee-seed-nhe6qz`, API không có `buyer_id` nên backend trả đúng `missing_buyer_id`.
- Open Platform đã rà nhưng chưa thấy endpoint chính thức mở thread từ `order_sn`; nếu khóa hoàn toàn ở API thì shop có API vẫn không nhắn được khách từ đơn chưa có thread thật.

##### Việc đã làm

- Frontend `chat.js` nhận diện riêng hội thoại Shopee `oms_order_seed` hoặc `automation-shopee-seed-*` chưa có `buyer_id`.
- Luồng vẫn gọi `/api/chat/send` trước. Chỉ khi API trả lỗi fallback như `missing_buyer_id` mới cho helper local `/chat-send` xử lý theo tên khách.
- Không mở fallback đại trà cho mọi hội thoại shop API; hội thoại Shopee API đã có `buyer_id/to_id` vẫn gửi bằng SellerChat API chính thức.
- Helper local Shopee Webchat bỏ điều kiện cứng `y >= 300` khi tìm ô nhập; cửa sổ automation nhỏ vẫn nhận đúng textarea `Nhập nội dung tin nhắn`.
- Cache-bust FE đổi sang `chat-order-seed-api-fallback-20260510a` cho `chat-marketplace.html` và tab chat trong dashboard.

##### Deploy và kiểm production

- `node --check apps/fe/js/dashboard/chat.js` pass.
- `python -m py_compile auto OMS Python/oms_python/features/chat/automation_browser.py` pass.
- Frontend/static deploy production version `078cb14f-9fa1-4c0b-99e8-86fc94a5d0ef`.
- Production chat page đã tải `chat.js?v=chat-order-seed-api-fallback-20260510a`.
- Production UI lọc `phuongto.rt` hiện đúng hội thoại `automation-shopee-seed-nhe6qz` và đơn `260508T7H2B2A8`.
- Production JS kiểm tra tại browser: seed OMS thiếu `buyer_id` trả `seedAllowsAutomation=true`, thread API có `buyer_id` trả `officialAllowsAutomation=false`, hội thoại API thường thiếu `buyer_id` nhưng không phải seed trả `false`.
- API dry-run cho thread chính thức `conversation_id=650712129903368193`, `buyer_id=151505724` vẫn trả payload `/api/v2/sellerchat/send_message` OK.
- API dry-run cho seed `phuongto.rt` vẫn trả `missing_buyer_id` như thiết kế.
- Helper local `/chat-send` dry-run cho `phuongto.rt / chihuy2309` đã mở Shopee Webchat, chọn đúng khách, điền nội dung, bấm `Gửi`, chặn request thật và bắt được `send_request_captured=true`.

##### Trạng thái vận hành

- Shop API: API-first. Nếu hội thoại có `buyer_id/to_id` thì gửi Shopee API; nếu là seed từ đơn OMS thiếu `buyer_id`, hệ thống báo rõ và chuyển sang trình duyệt local có kiểm soát.
- Shop không API: tiếp tục dùng helper local theo cấu hình cũ.
- Phần vẫn thiếu endpoint: Shopee endpoint mở thread từ `order_sn` để bỏ hẳn fallback trình duyệt cho đơn mới chưa có thread chat thật.

#### 2026-05-10 - Sửa đúng chuẩn API cho `Nhắn khách` từ đơn Shopee API

##### Nguyên nhân mới xác định

- Open Platform Order API `/api/v2/order/get_order_detail` có `response_optional_fields=buyer_user_id,buyer_username`.
- Luồng chat từ đơn trước đó chỉ dựa vào `buyer_username/customer_name` và thread SellerChat đã có, nên hội thoại seed OMS không có `buyer_id/to_id`.
- `sellerchat/send_message` cần `to_id`; với shop API, `buyer_user_id` từ Order API chính là dữ liệu chuẩn cần lấy trước khi gửi.

##### Việc đã làm

- Worker `chat.js` khi mở/gửi hội thoại seed từ đơn Shopee sẽ:
  - gọi `/api/v2/order/get_order_detail` để lấy `buyer_user_id/buyer_username`,
  - lưu `buyer_id/buyer_username` vào `orders_v2`,
  - cập nhật `marketplace_chat_conversations.buyer_id`,
  - gửi tiếp bằng `/api/v2/sellerchat/send_message` với `to_id`.
- Worker `api-sync.js` đã thêm `buyer_user_id,buyer_username` vào các lần gọi `get_order_detail` để các lượt đồng bộ sau tự có buyer id.
- Import `orders_v2` đã thêm cột `buyer_id,buyer_username` để dữ liệu core giữ định danh khách chuẩn, không chỉ lưu tên khách.
- Fallback trình duyệt chỉ còn là phương án phụ khi Order API cũng không trả được `buyer_user_id` hoặc shop không API.

##### Deploy và kiểm production

- Worker API deploy version `0cf21575-b269-486f-a4d9-5f1c1ed12302`.
- Production resolve đơn `260508T7H2B2A8 / chihuy2309` đã lấy được `buyer_id=243511413`, `buyer_username=phuongto.rt`.
- D1 `orders_v2` đã có thêm cột `buyer_id,buyer_username` và đã lưu buyer id cho đơn test.
- D1 hội thoại `automation-shopee-seed-nhe6qz` đã cập nhật `buyer_id=243511413`, `identity_key=shopee|id:166563639|buyer:243511413`.
- Dry-run `/api/chat/send` cho hội thoại seed từ đơn trả HTTP `200`, payload Shopee chuẩn:
  - path `/api/v2/sellerchat/send_message`,
  - `to_id=243511413`,
  - `message_type=text`.
- UI production đã thao tác nút `Gửi` bằng route dry-run chặn gửi thật; request đi qua `/api/chat/send` và response trả payload `to_id=243511413`, không còn lỗi `missing_buyer_id`.

#### 2026-05-10 - Rà trực tiếp Open Platform Shopee SellerChat và cập nhật local reference

##### Việc đã kiểm tra trực tiếp

- Mở Shopee Open Platform bằng Chrome profile riêng `ShopeeOpenPlatform`, trang đang ở `https://open.shopee.com/developer-guide/12`.
- Gọi search của chính website Open Platform qua phiên đăng nhập, không dùng cache cũ:
  - `/opservice/api/v1/search/global?key=sellerchat...` trả `14` kết quả `v2.sellerchat.*`.
  - `/opservice/api/v1/portal_faq/detail?faq_id=137&language_code=en` mở được FAQ `API permission list for Customer Service App Type` và liệt kê `18` Chat API.
  - Mở chi tiết API bằng `/opservice/api/v1/doc/api/?api_name=...` cho nhóm SellerChat đang trả `error_auth: You have no permission of this document`, nên chưa lấy được schema request/response chính thức.

##### Endpoint đã ghi vào local reference

- Nhóm đang repo đã nối: `get_message`, `get_conversation_list`, `send_message`.
- Nhóm Open Platform search thấy thêm: `get_one_conversation`, `read_conversation`, `unread_conversation`, `upload_image`, `pin_conversation`, `unpin_conversation`, `delete_conversation`, `get_unread_conversation_count`, `mute_conversation`, `unmute_conversation`, `send_autoreply_message`.
- Nhóm permission list/announcement nhắc thêm nhưng chưa mở được API detail: `get_offer_detail`, `reply_offer`, `get_offer_toggle_status`, `set_offer_toggle_status`, `delete_message`.
- Push `webchat_push` mở được và có dấu hiệu dùng làm webhook tin chat; cần đối chiếu thêm trước khi nối vào core.

##### Kết luận vận hành

- Shop API `chihuy2309` vẫn là shop có API, nhưng endpoint mở thread từ `order_sn` chưa tìm thấy trên Open Platform.
- Các tên đoán như `create_conversation`, `open_conversation`, `open_session`, `get_conversation_by_order_sn`, `get_order_conversation`, `start_conversation` đều trả `error_not_exists`.
- Vì vậy hội thoại seed OMS thiếu `buyer_id/to_id` vẫn chưa gửi được hoàn toàn bằng API; hiện UI đã mở ngoại lệ fallback Chrome có kiểm soát sau lỗi `missing_buyer_id` để xử lý nút `Nhắn khách` từ đơn.

##### File local đã cập nhật

- `C:\Users\Admin\.codex\skills\shopee-open-platform-docs\references\chat-endpoints.md`: thêm mục rà trực tiếp 2026-05-10, danh sách 18 endpoint, trạng thái `error_auth`, `webchat_push`, và kết luận chưa có endpoint mở thread từ `order_sn`.
- `C:\Users\Admin\.codex\skills\shopee-open-platform-docs\references\shopee\sellerchat-live-scan-2026-05-10.json`: lưu bản tra nhanh có `content_id`, path, mô tả ngắn, trạng thái mở detail và kết luận vận hành cho `chihuy2309`.

#### 2026-05-10 - Thêm probe test quyền API thật cho Shopee SellerChat

##### Vì sao cần thêm

- Open Platform website chỉ xác nhận tài liệu `doc/api` đang bị `error_auth`, nhưng chưa trả lời được token shop `chihuy2309` có quyền gọi endpoint nào.
- Cần một luồng probe bằng token shop thật để phân biệt:
  - endpoint gọi OK,
  - endpoint tới được nhưng thiếu/sai tham số,
  - endpoint thiếu quyền,
  - endpoint không tồn tại,
  - token hết hạn/sai token.

##### Việc đã làm

- Backend thêm route `POST /api/chat/shopee-permission-probe`, yêu cầu quyền admin `chat.reply`.
- Probe dùng đúng helper ký Shopee hiện có trong `chat.js`, không tạo bộ ký riêng.
- Endpoint đọc được gọi thật: `shop/get_shop_info`, `sellerchat/get_conversation_list`, `get_unread_conversation_count`, `get_message`, `get_one_conversation`, `get_offer_toggle_status`, `get_offer_detail`.
- Endpoint ghi được probe bằng payload trống/sai tham số để không gửi tin, không upload, không xóa, không đổi trạng thái hội thoại: `send_message`, `send_autoreply_message`, `upload_image`, `read_conversation`, `unread_conversation`, `pin/unpin`, `mute/unmute`, `delete_conversation`, `delete_message`, `reply_offer`, `set_offer_toggle_status`.
- Frontend tab `AI & Luật` / danh sách shop API thêm card `Test quyền Shopee Chat`, có nút `Test quyền Chat` và tóm tắt kết quả theo nhóm.
- Cache-bust frontend đổi sang `chat-shopee-probe-20260510`.

##### Guard an toàn

- Probe không dùng nội dung thật của khách.
- Probe ghi chỉ gửi body rỗng để Shopee trả lỗi quyền hoặc lỗi tham số; không có `to_id`, không có text, không có file, không có conversation_id hợp lệ cho thao tác thay đổi trạng thái.
- Kết quả trả về chỉ gồm phân loại lỗi, request_id, response keys và row count; không trả nội dung tin nhắn khách.

##### Kết quả production đã probe cho `chihuy2309`

- Đã deploy Worker version `be185ca8-62e3-4932-a6ec-a222f88876cb` và frontend Pages deployment `c729e9df-2850-4d6a-98c4-fad724f22357`.
- Đã mở production `chat-marketplace.html?verify=shopee-probe-20260510`, xác nhận script đang chạy `chat.js?v=chat-shopee-probe-20260510` và có hàm `testShopeeChatApiFromSettings`.
- Gọi thật `POST /api/chat/shopee-permission-probe` cho `chihuy2309`, `shop_id=166563639`, kết quả `status=ok`, `discovered_conversation_id=650712129903368193`.
- Tóm tắt quyền: `ok=5`, `permission_blocked=4`, `reachable_param_error=11`.
- Endpoint OK: `shop/get_shop_info`, `sellerchat/get_conversation_list`, `get_unread_conversation_count`, `get_message`, `get_one_conversation`.
- Endpoint ghi tới được nhưng cố tình trả lỗi tham số vì payload rỗng/sai: `send_message`, `send_autoreply_message`, `upload_image`, `read_conversation`, `unread_conversation`, `pin_conversation`, `unpin_conversation`, `mute_conversation`, `unmute_conversation`, `delete_conversation`, `delete_message`.
- Endpoint bị Shopee chặn/offline/path chưa đúng: `get_offer_toggle_status`, `get_offer_detail`, `reply_offer`, `set_offer_toggle_status` đều trả `api_suspended`.
- Kết luận vận hành: `chihuy2309` có quyền SellerChat API lõi. `send_message` tới được nhưng phải có `buyer_id/to_id`; hội thoại seed từ OMS chưa có thread thật sẽ thử API trước, sau lỗi `missing_buyer_id` mới fallback helper local theo tên khách.
- Vẫn chưa tìm thấy endpoint chính thức mở thread từ `order_sn`, nên chưa mở tự động gửi cho đơn chưa có hội thoại chat thật.

#### 2026-05-10 - Rà Open Platform và sửa đọc media/emoji Shopee Chat

##### Open Platform đã kiểm trực tiếp

- Search live trên `open.shopee.com` bằng profile `ShopeeOpenPlatform` với `lang_code=en&page_no=1&page_size=10`.
- Xác nhận `v2.sellerchat.upload_image` tồn tại: muốn gửi tin dạng ảnh thì phải gọi upload ảnh trước để lấy image URL, rồi gọi `v2.sellerchat.send_message` với image URL.
- Xác nhận `v2.sellerchat.send_message` vẫn là endpoint gửi text/image chính; không dùng để gửi hàng loạt và TW không hỗ trợ.
- Rà lại Open Platform theo gợi ý video và mở announcement `Important OpenAPI Updates for Payment, Chat and Ads API` (`content_id=1052`): Shopee ghi rõ luồng video chat là `v2.sellerchat.upload_video` -> `v2.sellerchat.get_video_upload_result` -> `v2.sellerchat.send_message` với `message_type=video`.
- `doc/api` cho `v2.sellerchat.upload_video`, `v2.sellerchat.get_video_upload_result` và `v2.sellerchat.send_message` vẫn trả `error_auth`, nên đã có tên endpoint nhưng chưa mở được schema request/response chi tiết.
- `webchat_push` official doc có ví dụ text chứa emoji trong `content.text`, ví dụ image trong `content.url`, và ví dụ video trong `content.video_url`/`thumb_url`.
- `doc/api` theo `api_id=671/672/683` vẫn trả `error_auth`, nên chưa mở được request schema chi tiết của `upload_image`.

##### Code đã cập nhật

- Core normalize Shopee Chat ưu tiên `message_type=image/video/sticker/emoji` trước `source_content.item_id`, tránh ảnh có item_id bị hiểu nhầm là thẻ sản phẩm.
- Sửa `collectMediaItems`: nếu raw payload là `message_type=image` nhưng URL nằm ở field chung `content.url`, media vẫn được phân loại là `image` thay vì `file`.
- Thêm nhánh gửi ảnh Shopee trong `/api/chat/send`: upload ảnh qua `/api/v2/sellerchat/upload_image`, sau đó gửi `/api/v2/sellerchat/send_message` với `message_type=image`.
- Thêm probe `include_sample_image_upload_probe` vào `/api/chat/shopee-permission-probe`: upload ảnh mẫu 1x1 để test endpoint mà không gửi tin cho khách.
- Với video gửi đi: thêm nhánh API có guard cho `upload_video`, `get_video_upload_result`, sau đó thử `send_message` với `message_type=video`; nếu Shopee vẫn trả lỗi schema thì dừng ở lỗi rõ ràng, không fallback browser.

##### Kiểm production

- Deploy Worker version `f2356ece-b9ee-4801-8c3c-3a6765961de8`.
- Deploy Worker version `98938eaf-f608-45be-aec3-aa50effdf422` sau khi gắn endpoint video chat.
- Probe production `chihuy2309` sau deploy: `/api/v2/sellerchat/upload_video` và `/api/v2/sellerchat/get_video_upload_result` đều trả `param_error` với payload trống, phân loại `reachable_param_error`. Kết luận: app/shop chạm được endpoint video, không bị `permission_blocked`; phần còn thiếu là schema field upload/result.
- Dry-run production `/api/chat/send` với attachment video trả payload đúng flow `upload_video -> get_video_upload_result -> send_message video`, `to_id=14909946`, chưa upload/gửi thật vì đang chạy `dry_run`.
- Probe production `chihuy2309` với `include_sample_image_upload_probe=true`: endpoint `/api/v2/sellerchat/upload_image` tới được nhưng trả `param_error` cho các biến thể đã thử `image`, `file`, `image_file`, base64 và data URL; chưa gửi tin cho khách.
- Dry-run `/api/chat/send` multipart ảnh trên production trả payload dự kiến `upload_image -> send_message image`; không gửi thật vì hội thoại test đang là seed chưa có `buyer_id/to_id`.
- Làm sạch D1 production: 24 tin Shopee `message_type=image` đang bị lưu `media_items.type=file` đã đổi sang `image`, preview đổi về `Đã gửi hình ảnh`.
- Mở production bằng Chrome profile `ProductionAdminTest`, gọi `/api/chat/messages?id=117590` và mở hội thoại thật: API trả media `type=image`, DOM render được `2` ảnh qua `.chat-media-image`.

##### Trạng thái vận hành

- Đã xong: đọc text có emoji không bị strip; đọc sticker/image/video inbound đúng hướng theo schema official push và raw payload đang có.
- Đã xong: ảnh cũ bị phân loại sai đã được dọn trong D1.
- Đang khóa: gửi ảnh thật lên Shopee chưa bật vì `upload_image` vẫn thiếu schema request chính thức, probe thật đang trả `param_error`.
- Đã tìm thấy endpoint video chat trong announcement Open Platform: `v2.sellerchat.upload_video` và `v2.sellerchat.get_video_upload_result`. Phần còn thiếu là schema chi tiết do `doc/api` đang bị `error_auth`; production probe sẽ kiểm quyền runtime bằng payload sai tham số an toàn.

#### 2026-05-10 - Rà lại Trung tâm video Shopee: token, sửa tiêu đề, xóa và đăng video

##### Open Platform đã kiểm trực tiếp

- Mở live `open.shopee.com` bằng profile `ShopeeOpenPlatform` và gọi `doc/api` cho nhóm Shopee Video/Media.
- Xác nhận endpoint đang dùng là đúng:
  - `v2.media.init_video_upload` -> `v2.media.upload_video_part` -> `v2.media.complete_video_upload` -> `v2.media.get_video_upload_result`.
  - `v2.video.get_cover_list`.
  - `v2.video.edit_video_info`.
  - `v2.video.post_video`.
  - `v2.video.delete_video`.
- Ràng buộc quan trọng trong docs live: `edit_video_info` chỉ dùng để set/update thông tin trước khi video được post; sau khi submit video vẫn là draft và phải gọi `post_video`. Vì vậy OMS không được gọi sửa tiêu đề/cover/sản phẩm cho video đã đăng.
- `delete_video` cho phép xóa cả draft và post, nhưng draft phải gửi `video_upload_id_list`, còn video đã đăng phải gửi `post_id_list`; chỉ được chọn một nhóm ID mỗi request.
- `post_video` nhận tối đa `5` `video_upload_id` mỗi lần và trả `success_list/failure_list`.

##### Lỗi/root cause tìm thấy

- Production trước khi xử lý: `chihuy1984` và `chihuy2309` đều có app/quyền Shopee Video nhưng `video_access_token` đã hết hạn từ `2026-05-09`, nên `/api/video/capabilities` trả `video_ready=0`, `video_sync_mode=api_needs_auth`; UI khóa đăng/sửa/xóa dù endpoint và refresh token còn dùng được.
- UI tab `Chi tiết` vẫn mở form sửa cho video `status=300/list_type=post`, trong khi API chỉ cho sửa trước khi đăng. Đây là nguyên nhân hợp lý cho lỗi sửa tiêu đề video đã đăng.
- Backend `edit_video_info` và luồng upload/post chưa kiểm `response.failure_list`; có rủi ro Shopee trả lỗi theo từng video nhưng OMS vẫn báo thành công.
- Hàm gom target xóa cần ưu tiên `post_id` cho video đã đăng ngay cả khi row có cả `post_id` và `video_upload_id`.

##### Code đã cập nhật

- Backend tự refresh Shopee Video token khi token hết hạn hoặc gần hết hạn:
  - trong `/api/video/capabilities`;
  - trong `/api/video/shopee/media-endpoints`;
  - trước khi gọi các endpoint Video API `GET/POST/POST raw`.
- Route `/api/shops/force-refresh-video-token` trả thêm `video_token_expire_at`, `video_last_api_refresh_at`, `video_api_refresh_expire_at` để caller cập nhật row đang chạy.
- `/api/video/edit` có `dry_run=1`, trả payload dự kiến nhưng không gọi sàn.
- `/api/video/edit` chặn video đã đăng theo `status=300`, `list_type=post` hoặc có `post_id` không phải draft; message giải thích chỉ sửa được bản nháp/chưa đăng.
- Frontend tab `Chi tiết` khóa nút `Lưu thông tin video` với video đã đăng, chỉ giữ nút `Xóa video`; bản nháp vẫn hiện form sửa.
- Luồng `edit_video_info` và `post_video` kiểm `success_list/failure_list`; nếu Shopee trả failure theo video thì OMS báo lỗi thật, không báo thành công giả.
- Xóa video đã đăng ưu tiên `post_id_list`; draft mới dùng `video_upload_id_list`.
- Cache-bust frontend đổi sang `video-api-write-guard-20260510a`.

##### Kiểm production

- Đã refresh token video thật bằng route hiện có cho:
  - `chihuy1984`: HTTP `200`, `expire_seconds=14400`.
  - `chihuy2309`: HTTP `200`, `expire_seconds=14400`.
- Sau refresh, `/api/video/capabilities` production trả:
  - `chihuy1984`: `video_ready=1`, `video_sync_mode=api_live`, `supports_shopee_media_api=1`.
  - `chihuy2309`: `video_ready=1`, `video_sync_mode=api_live`, `supports_shopee_media_api=1`.
- Deploy Worker version `257e4b62-731c-4acc-be99-a77d90722e4f`.
- Deploy Frontend version `0de73fdb-3f56-4213-9c54-bfdc1c8fe536`.
- Production dry-run không gửi lệnh thật:
  - `/api/video/delete` với video đã đăng `pMJ5ptRWCABFtiIKAAAAAA==` trả `targets.post_ids=["pMJ5ptRWCABFtiIKAAAAAA=="]`, `video_upload_ids=[]`.
  - `/api/video/edit` dry-run với video đã đăng trả `status=blocked`, `can_edit=false`, không gọi sàn.
  - `/api/video/edit` dry-run với draft `vn-11110122-6v8gp-me4sjuzfx1c659` trả `status=ok`, `can_edit=true`, có `cover_image_url` hợp lệ trong `edit_body`.
  - `/api/video/test-permission` cho `chihuy1984` trả HTTP `200`, message `Test quyền Shopee Video OK`.
  - `/api/video/shopee/media-endpoints?shop=chihuy1984` trả `media_video_ready=1`, `media_space_ready=1`.
  - `/api/video/upload-queue/run` dry-run cho `chihuy1984` trả HTTP `200`, không đăng video thật.
- Mở production `dashboard_video.html?view=detail&shop=chihuy1984&verify=video-api-write-guard-20260510a` bằng Chrome profile `ProductionAdminTest`:
  - trang tải đúng asset `video-dashboard.js?v=video-api-write-guard-20260510a`;
  - chọn video đã đăng: edit panel hiện cảnh báo khóa sửa, không còn `#videoSaveEditBtn`, vẫn có `#videoDeleteBtn`;
  - chọn `Bản nháp`: form sửa vẫn hiện `#videoSaveEditBtn` và `#videoDeleteBtn`;
  - mobile 390px: `body.scrollWidth=390`, không tràn ngang.

##### Trạng thái vận hành

- Shop có API Video: `chihuy1984` và `chihuy2309` hiện lại `api_live`; OMS tự refresh token video trước khi khóa UI/gọi API.
- Sửa tiêu đề/cover/sản phẩm: chỉ bật cho draft/chưa đăng theo giới hạn Open Platform. Video đã đăng phải xóa/đăng lại hoặc xử lý trong Seller Center nếu Shopee cho sửa tay.
- Xóa video: vẫn là lệnh thật, nhưng đã có modal xác nhận và backend dry-run; video đã đăng dùng `post_id`, draft dùng `video_upload_id`.
- Đăng video: endpoint đủ theo docs; OMS vẫn giữ guard xác nhận, kiểm thời lượng, cover, `success_list/failure_list` trước khi báo thành công.

#### 2026-05-11 - Sửa lọc ngày Profit Dashboard và đối chiếu đơn hoàn thành Shopee

##### Lỗi/root cause tìm thấy

- Khi chọn một shop Shopee trong bộ lọc, frontend gửi đồng thời `platform=shopee` và `shop=chihuy1984` vào `/api/dashboard`.
- Route `/api/dashboard` có query join với `marketplace_return_reverse_ledger` nhưng phần WHERE tổng hợp hủy/hoàn dùng điều kiện `platform = ?` chưa gắn alias `o.`, làm D1 lỗi `ambiguous column` và production trả HTTP 500. Vì `loadDashboard()` dùng `Promise.all`, UI giữ lại KPI cũ nên nhìn giống như bấm lọc ngày/shop không đổi.
- KPI cũ ghi `Đơn Thành Công` nhưng đang lấy `order_type='normal'`, tức là đơn hợp lệ chưa hủy/hoàn. ShipXanh thường đối chiếu theo trạng thái đã giao/hoàn thành, nên cần tách rõ `completed_orders` với `total_orders`.

##### Code đã cập nhật

- Backend `/api/dashboard` dùng helper `buildAllOrderWhere(filters, prefix)` để bỏ điều kiện `order_type='normal'` nhưng vẫn giữ alias khi query có join.
- `dashboardStatusAggregate()` trả thêm `completed_orders`, `shipping_orders`, `shop_completed_orders`, `shop_shipping_orders` dựa trên `order_status_core`.
- Frontend `kpi.js` đổi KPI chính thành `Đơn Hoàn Thành`, dòng phụ hiện `Hợp lệ chưa hủy/hoàn` và `Tổng đơn`.
- Bộ lọc ngày tay trong `filters.js` tự bỏ trạng thái chọn nhanh/tháng để tránh hiểu nhầm là vẫn đang lọc cả tháng.
- Cache-bust `profit-dashboard.html` đổi sang `dashboard-filter-platform-20260511`.

##### Kiểm production

- Deploy Worker version `cb003b99-fddf-45c2-a6ea-e04a26978f5f`.
- Deploy Frontend version `754ac277-00a5-4be6-ab21-62014194a85b`.
- API production `/api/dashboard?from=2026-04-01&to=2026-04-30&platform=shopee&shop=chihuy1984` trả HTTP 200:
  - `completed_orders=611`.
  - `total_orders=612`.
  - `shipping_orders=1`.
  - `total_all_orders=1007`.
  - `cancel_orders=176`.
  - `return_orders=219`.
- API production lọc riêng ngày `2026-04-01` cùng shop/sàn trả HTTP 200:
  - `completed_orders=40`.
  - `total_orders=40`.
  - `total_all_orders=46`.
- Mở production bằng Chrome profile `ProductionAdminTest`, thao tác thật:
  - chọn shop `chihuy1984`, chọn `Tháng 4`: UI gửi `/api/dashboard?from=2026-04-01&to=2026-04-30&platform=shopee&shop=chihuy1984`, KPI hiện `Đơn Hoàn Thành 611`, dòng phụ `Hợp lệ chưa hủy/hoàn: 612 · Tổng 1.007 đơn`, bảng ngày có các dòng từ `2026-04-01`.
  - sửa ngày tay thành `01/04/2026 -> 01/04/2026` và bấm `Lọc`: UI gửi `/api/dashboard?from=2026-04-01&to=2026-04-01&platform=shopee&shop=chihuy1984`, KPI hiện `Đơn Hoàn Thành 40`, bảng chỉ còn dòng `2026-04-01` và dòng `Tổng`.
  - Không ghi nhận fetch lỗi hoặc JS error trong luồng kiểm.

##### Trạng thái vận hành

- Shop Shopee có API: Dashboard lọc ngày/shop/sàn đọc trực tiếp từ `orders_v2` đã chuẩn hóa trạng thái; số ShipXanh nên đối chiếu với `Đơn Hoàn Thành`, không lấy dòng `Hợp lệ chưa hủy/hoàn`.
- Shop không API: vẫn lọc theo dữ liệu import/browser đã ghi vào `orders_v2`; nếu trạng thái chưa có `COMPLETED`, KPI hoàn thành sẽ phản ánh đúng phần dữ liệu còn thiếu thay vì tự suy diễn.
- Cần theo dõi tiếp: nếu ShipXanh vẫn lệch so với `completed_orders=611` cho `chihuy1984` tháng 4, bước sau cần đối chiếu danh sách mã đơn thiếu/thừa giữa ShipXanh và `orders_v2`, không chỉ so KPI tổng.

#### 2026-05-11 - Sửa guard thời lượng file trong luồng Shopee Video đa shop

##### Lỗi/root cause tìm thấy

- Frontend `dashboard_video.html` tab `Đa shop` đã đọc được metadata file và hiển thị `File hợp lệ`, nhưng `state.multiShopFileMetaError` lại được dùng để chứa cả thông báo thành công.
- Khi bấm `Tạo lịch API / job Chrome`, guard `validateMultiCampaignMeta(true)` chỉ cần thấy biến này có nội dung là chặn và báo `Chưa đọc được thời lượng thật từ file video gốc`, dù input thời lượng đã có số giây hợp lệ.

##### Code đã cập nhật

- `apps/fe/js/video/video-dashboard.js`: tách rõ thông báo thành công khỏi biến lỗi; biến `multiShopFileMetaError` chỉ còn lưu lỗi/đang đọc metadata thật.
- Guard tạo chiến dịch bắt buộc có `state.multiShopFileMeta.durationSeconds` lớn hơn 0, nên vẫn khóa đúng khi file chưa đọc metadata thật.
- `apps/fe/pages/dashboard_video.html`: cache-bust asset sang `video-dashboard.js?v=video-multi-duration-20260511a`.

##### Kiểm production

- `node --check apps/fe/js/video/video-dashboard.js` pass.
- `git diff --check -- apps/fe/js/video/video-dashboard.js apps/fe/pages/dashboard_video.html` pass; chỉ có cảnh báo CRLF sẵn có của `dashboard_video.html`.
- Deploy frontend version `114e3f82-e2c5-445c-b585-d5f0c9bd09f5`.
- Mở production bằng Chrome profile `ProductionAdminTest`: `dashboard_video.html?shop=chihuy1984&view=multi&verify=video-multi-duration-20260511a`.
- Trang load đúng asset `video-dashboard.js?v=video-multi-duration-20260511a`.
- Chọn file test thật `sample-shopee-video.mp4`: UI báo `File hợp lệ: 39 giây`, input `Thời lượng video` tự điền `39`.
- Điền riêng shop `chihuy1984`, bấm `Kiểm tra chiến dịch`: status trả `Đã kiểm tra chiến dịch: 1 shop tạo lịch API, 0 shop cần Chrome local`.
- Bấm `Tạo lịch API / job Chrome`: trình duyệt hiện confirm `Tạo chiến dịch video cho 1 shop API và 0 shop Chrome local?`; không còn cảnh báo `Chưa đọc được thời lượng thật từ file video gốc`. Đã dismiss confirm, không tạo queue thật bằng file mẫu để tránh dữ liệu vận hành giả.

##### Trạng thái vận hành

- Shop có API: `chihuy1984` đi tiếp được qua guard tạo lịch sau khi file đọc metadata hợp lệ.
- Shop không API: luồng Chrome local không đổi; vẫn chỉ tạo job khi người vận hành xác nhận thật.
- Đang khóa: file chưa đọc được thời lượng thật hoặc thời lượng ngoài `1-180 giây` vẫn bị chặn trước khi gửi lên backend.

#### 2026-05-11 - Tìm SKU để gắn sản phẩm trong Shopee Video đa shop

##### Lỗi/root cause tìm thấy

- UI `Đa shop` đang bắt người vận hành tự nhập `item_id` cho trường `Sản phẩm gắn kèm`, trong khi thao tác thực tế cần tìm theo mã SKU như `K263`, xem đúng sản phẩm của từng shop rồi bấm gắn.
- API catalog video chỉ tìm `product_name / item_sku / item_id`, chưa tìm trong JSON `variations`, nên SKU biến thể/model SKU có thể không hiện dù sản phẩm đã có trong catalog.

##### Code đã cập nhật

- `apps/worker-api/src/core/video-analytics-core.js`: `listVideoCatalogProducts()` tìm thêm trong `marketplace_product_knowledge.variations`, trả `shop_id`, `matched_sku`, `matched_variation_name`, tồn kho, trạng thái có video và `product_url` Shopee.
- `apps/fe/js/video/video-dashboard.js`: trường `Sản phẩm gắn kèm` trong luồng `Đa shop` đổi thành ô `Tìm SKU`, kết quả có ảnh/tên/SKU/item ID/link `Mở sản phẩm` và nút `Gắn`; payload queue/preview vẫn gửi `item_id` chuẩn theo từng shop.
- `apps/fe/css/video/video-dashboard.css`: thêm layout mobile-first cho picker, sản phẩm đã gắn và danh sách kết quả.
- `apps/fe/pages/dashboard_video.html`: cache-bust asset sang `video-product-picker-20260511a`.

##### Kiểm production

- `node --check apps/fe/js/video/video-dashboard.js`, `node --check apps/worker-api/src/core/video-analytics-core.js` và `node --check apps/worker-api/src/routes/video.js` pass.
- `git diff --check` pass; chỉ còn cảnh báo CRLF sẵn có của `dashboard_video.html`.
- Deploy Worker version `18db06d8-f11d-453f-9035-3c7116dc5933`.
- Deploy Frontend version `173ef58d-f76c-40ee-813e-f0db569dd54a`.
- API production `/api/video/catalog-items?platform=shopee&shop=chihuy2309&query=K263&limit=5` trả sản phẩm `item_id=28027443255`, `matched_sku=K263-AS10`, `product_url=https://shopee.vn/product/166563639/28027443255`.
- Mở production bằng Chrome profile `ProductionAdminTest`, tab `Đa shop`, asset đúng `video-product-picker-20260511a`.
- Tìm SKU `K263` tại shop `chihuy2309`: UI hiện sản phẩm, link `Mở sản phẩm` mở đúng Shopee URL, bấm `Gắn` thì sản phẩm đã gắn giữ `item_id=28027443255`.
- Bật riêng shop `chihuy2309`, điền tiêu đề test và bấm `Kiểm tra chiến dịch`: preview trả `1 shop tạo lịch API, 0 shop cần Chrome local`, badge dòng shop chuyển `Chờ đăng`. Không bấm tạo queue thật.
- Kiểm viewport mobile `390x844`: `scrollWidth=375`, không tràn ngang; kết quả tìm SKU hiển thị đủ link và nút `Gắn`.

##### Trạng thái vận hành

- Shop có API Shopee Video: gắn sản phẩm bằng catalog thật theo `platform + shop`; preview/queue vẫn guard sản phẩm tồn tại trong catalog trước khi gửi lệnh.
- Shop không API Shopee Video: picker vẫn giúp lấy đúng sản phẩm và link kiểm tra, nhưng upload thật đi luồng Chrome local/đăng tay có log; không gắn nhãn đồng bộ API.
- Lazada/TikTok: không đổi trong phase này; chưa nối vào luồng đăng video đa shop Shopee.

#### 2026-05-12 - Khóa đúng catalog shop và sửa layout picker sản phẩm video đa shop

##### Lỗi/root cause tìm thấy

- Shop chưa API như `khogiadungcona` và `phambich2312` chưa có catalog riêng trong `marketplace_product_knowledge`, nên không được lấy sản phẩm/link từ shop khác để gắn vào video.
- CSS desktop của form đa shop chia 4 cột, làm ô `Sản phẩm gắn kèm` chỉ còn khoảng 150px; tên sản phẩm bị ép xuống từng chữ và khó bấm `Mở sản phẩm / Gắn`.

##### Code đã cập nhật

- `apps/worker-api/src/core/video-analytics-core.js`: khóa tìm catalog theo đúng `platform + shop`; không fallback sang shop khác.
- `apps/worker-api/src/routes/video.js`: preview đa shop luôn kiểm sản phẩm trong catalog đúng shop, kể cả shop chưa API.
- `apps/fe/js/video/video-dashboard.js`: khi shop chưa có catalog riêng sẽ báo rõ cần đồng bộ/nhập catalog đúng shop; không hiện link shop khác và không cho bấm `Gắn`.
- `apps/fe/css/video/video-dashboard.css`: picker sản phẩm span toàn hàng trong form đa shop, card kết quả/đã gắn đủ rộng trên desktop và vẫn không tràn mobile.
- `apps/fe/pages/dashboard_video.html`: cache-bust asset sang `video-product-picker-20260512b`.
- Các điểm sửa mới có comment `NEO:` bằng tiếng Việt để lần sau tìm nhanh.

##### Kiểm production

- `node --check apps/fe/js/video/video-dashboard.js`, `node --check apps/worker-api/src/core/video-analytics-core.js`, `node --check apps/worker-api/src/routes/video.js` pass.
- Deploy Worker version `2c1cccbf-e613-4416-af07-11f170dd4141` trước đó đã bị thay thế trong đợt khóa lại đúng shop; xem mục kiểm sau của đợt sửa `video-product-picker-20260512b`.
- Deploy Worker version `616fc4dd-9f52-4328-afbc-fc3ee4aea967`.
- Deploy Frontend version `ca10c628-7ff8-4c53-b409-a5e6ba9569d5`.
- API production `catalog-items` cho `khogiadungcona` và `phambich2312` với `query=k263&fallback=1` đều trả `rows=[]`, xác nhận không còn trả link/item của `chihuy2309/chihuy1984`.
- API production cho `chihuy1984` với `query=k263` vẫn trả đúng sản phẩm của `chihuy1984`, gồm `item_id=26277431122`, `matched_sku=K263-AS10`.
- Mở production bằng Chrome profile `ProductionAdminTest`, tab `Đa shop`, asset đúng `video-product-picker-20260512b`.
- Shop `khogiadungcona`: tìm `k263` không hiện sản phẩm/link shop khác, UI báo `Catalog riêng của shop này chưa có sản phẩm khớp SKU/tên...`.
- Shop `chihuy1984`: tìm `k263` hiện `2` kết quả, bấm `Gắn` giữ `item_id=26277431122`, card desktop rộng `800px` và không còn chữ rơi từng chữ.
- Kiểm mobile `390x844`: `scrollWidth=375`, không tràn ngang.

##### Trạng thái vận hành

- Shop có API: vẫn dùng catalog riêng của shop và chỉ queue API khi guard sản phẩm qua đúng shop đó.
- Shop chưa API: phải đồng bộ/nhập catalog riêng đúng shop trước; không dùng catalog tham chiếu của shop khác.
- Đang khóa: nếu shop chưa có catalog riêng, UI báo cần đồng bộ/nhập thêm dữ liệu sản phẩm trước khi tạo job.

#### 2026-05-12 - Phase 1+2 tách video đa shop và nối catalog local helper đúng shop

##### Code đã cập nhật

- Frontend tách picker sản phẩm đa shop ra `apps/fe/js/video/multi-shop/product-picker.js`; `video-dashboard.js` chỉ còn wrapper mỏng để gọi module theo tính năng.
- CSS đa shop tách ra `apps/fe/css/video/multi-shop.css`; `dashboard_video.html` link CSS riêng và cache-bust sang `video-multishop-split-20260512a`.
- Backend tách catalog video sang `apps/worker-api/src/core/video/catalog-core.js`; route video import core mới thay vì giữ logic catalog trong `video-analytics-core.js`.
- Backend thêm `apps/worker-api/src/core/product/product-knowledge-sync-core.js`; `/api/sync-variations` khi nhận `products` từ API hoặc Chrome/local helper sẽ lưu thêm `marketplace_product_knowledge` và `marketplace_product_catalog_snapshots` đúng `platform + shop`.
- Các điểm tách mới có comment `NEO:` tiếng Việt, nhấn mạnh catalog video đa shop chỉ đọc đúng shop và cấm fallback link/item shop khác.

##### Kiểm tra đã chạy

- `node --check apps/fe/js/video/video-dashboard.js` pass.
- `node --check apps/fe/js/video/multi-shop/product-picker.js` pass.
- `node --check apps/worker-api/src/core/video/catalog-core.js` pass.
- `node --check apps/worker-api/src/core/product/product-knowledge-sync-core.js` pass.
- `node --check apps/worker-api/src/routes/products.js` pass.
- `node --check apps/worker-api/src/routes/video.js` pass.
- `python -m py_compile auto OMS Python/oms_python/platforms/shopee/products/shopee_products_browser.py` pass.

##### Deploy và kiểm production

- Deploy Worker version `88f90a06-02f0-4efb-a3bd-1c663d980429`.
- Deploy Frontend version `5067719d-7089-406f-a41b-e98ec72ed8d5`.
- API production `/api/video/catalog-items?platform=shopee&shop=khogiadungcona&query=K263&fallback=1` trả `rows=[]`, xác nhận không fallback link/item shop khác.
- API production `/api/sync-variations` đã nhận payload sản phẩm local helper của `khogiadungcona` và lưu `saved_product_knowledge=1`, `saved_product_catalog_snapshots=1`.
- API production `/api/video/catalog-items?platform=shopee&shop=khogiadungcona&query=K262` trả đúng item `27876648870`, SKU `K262_BO20TACKETHACHCAO`, link `https://banhang.shopee.vn/portal/product/27876648870` của chính shop `khogiadungcona`.
- API production `/api/video/catalog-items?platform=shopee&shop=chihuy1984&query=K263` vẫn trả đúng 2 sản phẩm của `chihuy1984`, gồm item `26277431122`.
- Mở production bằng Chrome profile `ProductionAdminTest`, tab `Đa shop`, asset đang chạy đúng `video-multishop-split-20260512a`.
- UI production shop `khogiadungcona`: tìm `K262` hiện 1 kết quả và bấm `Gắn` được item `27876648870`; tìm `K263` trả 0 kết quả và báo rõ hệ thống không lấy link shop khác.
- UI production shop `chihuy1984`: tìm `K263` hiện 2 kết quả, link `https://shopee.vn/product/170044686/26277431122`, bấm `Gắn` được item `26277431122`.
- Kiểm layout thật: desktop `1365px` có `scrollWidth=1350`, picker/result rộng `800px`; mobile `390x844` có `scrollWidth=375`, không tràn ngang.

##### Trạng thái vận hành

- Shop có API: tiếp tục dùng catalog API/knowledge đúng shop và chỉ hiện link/nút `Gắn` khi có sản phẩm của shop đó.
- Shop không API: Chrome/local helper đồng bộ sản phẩm qua `/api/sync-variations`, Worker sẽ lưu catalog riêng đúng shop để picker video đọc lại; không mượn dữ liệu shop khác.
- Đang tách tiếp: `video-dashboard.js`, `routes/video.js`, `routes/products.js` vẫn còn lớn; Phase này chỉ tách lát đa shop/catalog trước để giảm rủi ro production.

#### 2026-05-12 - Bổ sung Lazada live proof cho Shopee Profile Verification

##### Code đã cập nhật

- `apps/fe/pages/shopee-review.html`: đổi trang reviewer từ Shopee-only sang màn chứng minh `Lazada live + Shopee pending`, thêm khối `Lazada live module cho Profile Verification`.
- `apps/fe/js/reviews/shopee-review.js`: đọc capability Lazada, chọn shop Lazada API live, đọc library Lazada đã lưu và gọi GET quota Lazada để chứng minh tích hợp live; không gọi thao tác ghi lên sàn.
- `apps/fe/css/reviews/shopee-review.css`: thêm layout proof card/table cho Lazada, giữ mobile-first và không tràn ngang.
- Thêm comment `NEO:` trong JS để đánh dấu lệnh GET Lazada dùng cho kiểm duyệt, không tạo/sửa/xóa dữ liệu sàn.

##### Deploy và kiểm production

- `node --check apps/fe/js/reviews/shopee-review.js` pass.
- `git diff --check` cho `shopee-review.html/js/css` pass.
- Deploy Frontend version `52e3c5c8-3038-4793-8f58-c5f85bb65f37`.
- Mở production `https://shophuyvan-analytics.nghiemchihuy.workers.dev/pages/shopee-review.html?verify=shopee-review-lazada-20260512a` bằng Chrome profile kiểm thử production.
- Asset production đúng cache `shopee-review-lazada-20260512a`.
- UI hiển thị `Trang kiểm duyệt tích hợp Lazada và Shopee`.
- Lazada proof production: `1/1 shop có API sống`, shop `kinhdoanhonlinegiasoc@gmail.com`, seller/API id `200166591213`, quota endpoint phản hồi OK.
- Shopee proof vẫn giữ: `2/4 shop có API sống`, `chihuy1984` đã test Shopee Video API OK, thư viện Shopee video `311` video cache, queue Shopee `4` job.
- Layout desktop `1365px`: `scrollWidth=1350`; mobile `390x844`: `scrollWidth=375`, không tràn ngang.

##### Trạng thái vận hành

- Dùng URL review này trong form Go Live để Shopee thấy sản phẩm OMS đã live với Lazada API và đang xin thêm Shopee Open Platform.
- Reviewer vẫn chỉ đọc: trang chỉ gọi GET để hiển thị capability/cache/quota; các thao tác ghi vẫn bị role reviewer và auth guard chặn.

#### 2026-05-13 - Refactor Chat sàn theo tính năng và sửa lỗi gửi/sản phẩm/đơn tham chiếu

##### Lỗi/root cause tìm thấy

- Cấu trúc chat đang bị tách cơ học thành `part-*.js` ở cả frontend và backend, khó grep theo tính năng và dễ nhầm vì frontend/backend đều có tên file chung.
- Route gửi chat production lỗi `assessChatContent is not defined` do module guard chưa đưa hàm kiểm nội dung vào phạm vi global mà module gửi đang dùng.
- Tab `Sản phẩm` có thể báo `Failed to fetch` rồi để panel trắng dù OMS đã có catalog đúng shop; cần fallback đọc catalog đã lưu, không mượn dữ liệu shop khác.
- Tab `Đơn hàng` nếu chưa khớp được đơn theo hội thoại thì không hiện dữ liệu tham chiếu cùng shop, làm CSKH tưởng shop không có đơn/sản phẩm.

##### Code đã cập nhật

- Frontend chat đổi sang `apps/fe/js/dashboard/fe-chat-marketplace-loader.js` và các module `apps/fe/js/dashboard/fe-chat-marketplace/fe-chat-*`.
- Backend chat đổi sang `apps/worker-api/src/routes/worker-chat-marketplace-route.js` và các module `apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-*`.
- Đã cập nhật import từ `apps/worker-api/src/index.js`, `api-sync.js`, `orders.js`, `marketplace-webhooks.js`, `product-catalog-core.js`, `product-knowledge-sync-core.js`, và script production của `chat-marketplace.html`/`profit-dashboard.html`.
- `worker-chat-06-guard-policy.js` export thêm `assessChatContent` và `assessAiPolicy` vào global để `worker-chat-33-send-reply-dispatch.js` dùng khi dry-run/gửi thật.
- `worker-chat-10-context-panel.js` trả thêm `reference_orders` cùng `platform + shop` khi chưa có hard/soft match; UI hiển thị nhóm `Đơn tham chiếu cùng shop`.
- `fe-chat-16-context-media-guard-send.js` khi đồng bộ sản phẩm lỗi sẽ gọi fallback `/api/chat/products` cho đúng hội thoại/shop và báo rõ đang dùng catalog OMS đã lưu.
- Đã tạo skill `shophuyvan-chat-maintenance` để lần sau trước khi sửa chat phải kiểm file quá `30KB`, tên trùng frontend/backend, tên `part-*`, và luồng API/non-API.

##### Trạng thái vận hành

- Shop có API: tiếp tục đồng bộ sản phẩm qua API; nếu API/token lỗi thì UI dùng catalog OMS đã lưu đúng shop và báo lỗi đồng bộ rõ ràng.
- Shop không API: chỉ đọc dữ liệu OMS/import/browser helper đã lưu đúng shop; không gắn nhãn đồng bộ API và không lấy catalog/đơn từ shop khác.
- Đang khóa: không gửi chat live trong kiểm thử nếu chưa có xác nhận câu test; chỉ dùng `dry_run` cho route gửi.

##### Kiểm tra và deploy production

- `node --check` pass cho toàn bộ `apps/fe/js/dashboard/fe-chat-marketplace/*.js`, loader `fe-chat-marketplace-loader.js`, wrapper `worker-chat-marketplace-route.js`, `worker-chat-*` và các import liên quan.
- Kiểm cấu trúc chat: không còn file `part-*.js` trong `apps/fe`/`apps/worker-api/src`, không có tên file trùng giữa frontend/backend chat, và toàn bộ file chat hiện hành dưới `30KB`.
- Deploy Worker version cuối: `24e60b3b-d2b9-4825-b95f-31c0c0c669ca`.
- Deploy Frontend version cuối: `64e6262d-7a4a-4368-9a9b-d44c153043fb`, asset chat chạy cache `fe-chat-marketplace-20260513f`.
- API production `POST /api/chat/send` với `dry_run=true` cho hội thoại `131492` trả 200, không còn lỗi `assessChatContent is not defined`.
- API production `/api/chat/context?id=131492` đã giảm còn khoảng `77KB`, trả `reference_orders=5`, `product_catalog=8`, `product_catalog_index=80`, tránh lỗi Chrome `Failed to fetch` do payload context quá lớn.
- Mở production bằng Chrome profile `ProductionAdminTest`: trang Chat sàn load `60` hội thoại, loader đúng `20260513f`, console/network không có lỗi `/api/chat`, `/api/products` hoặc asset `fe-chat-*`.
- Hội thoại API `hanhmupmup/chihuy1984`: tab `Sản phẩm` hiện catalog đúng shop, bấm `Đồng bộ sản phẩm` thật trả `Đã đồng bộ 87 sản phẩm · 152 phân loại cho chihuy1984`, không còn `Failed to fetch`; tab `Đơn hàng` hiện `5` đơn tham chiếu cùng shop.
- Hội thoại shop không API `chaunguyen261/khogiadungcona`: tab `Đơn hàng` hiện `1` đơn khớp mềm cần kiểm tra; tab `Sản phẩm` hiện dữ liệu OMS đúng shop, nút đồng bộ API bị khóa vì shop chưa có token API sản phẩm hợp lệ.
- UI production không còn render dòng `NEO:` trong thẻ đơn/sản phẩm; backend và frontend đều lọc dữ liệu bẩn kiểu `// NEO:` trước khi hiển thị cho CSKH.

#### 2026-05-13 - Mở ghi thật Shopee Voucher/Bundle/Add-On/Flash Sale, sửa chat và video center

##### Code đã cập nhật

- Shopee promotion thêm route ghi thật `/api/discounts/shopee/promotion-action` cho `voucher`, `bundle_deal`, `add_on_deal`, `shop_flash_sale`; mọi lệnh ghi bắt buộc preview, quyền admin, chuỗi xác nhận `TOI_HIEU_DAY_LA_THAY_DOI_GIA_SHOPEE` và log action.
- ADS Discount thêm lọc theo shop, tồn kho, doanh thu; modal có nút preview/tắt khuyến mãi trên Shopee thay vì chỉ khóa thao tác.
- Tab `Khuyến mãi sàn` thêm tick từng dòng, `Tích all`, preview kết thúc/xóa, xóa hàng loạt trên Shopee, và form tạo Flash Sale theo giờ bật/tắt.
- Chat sàn đổi toàn bộ module frontend/backend từ tên số kiểu `fe-chat-15-*` sang tên ngữ nghĩa; tab sản phẩm đổi nút sang `Chèn thẻ SP`, gửi `message_type=product_card` thay vì chèn link.
- Chat API sync truyền thêm `buyer_id/buyer_name` vào Shopee active sync để tránh mất đồng bộ tin nhắn theo hội thoại đang mở.
- Video center sửa init tab để chunk tải xong sau `DOMContentLoaded` vẫn gắn sự kiện; backend video dashboard bổ sung migration cột snapshot và import `normalizeOverview` để endpoint không còn HTTP 500/CORS.
- Đã xuất file cấu trúc + dung lượng: `docs/file-structure-kb-2026-05-13-promotion-chat-video.txt`.

##### Deploy và kiểm production thật

- Worker deploy cuối: `3f1a244a-8105-4d2e-ba50-80926f7dd631`.
- Frontend deploy cuối: `3648cbb5-12aa-4332-8697-fa2f3d1e9fd6`.
- `node --check` pass cho toàn bộ file ADS/chat/promotion/video liên quan; file trong phạm vi đợt này đều dưới `30KB`.
- Production dry-run `/api/discounts/shopee/promotion-action` trả đúng endpoint Shopee cho Voucher `end_voucher` và Flash Sale `delete_shop_flash_sale`, `dry_run=true`, không gửi lên sàn.
- Production ADS mở bản `ads-promotion-live-20260513b`: Discount có lọc tồn/doanh thu và action tắt KM; Flash Sale hiển thị toolbar tick/xóa, form giờ bật/tắt, payload item và nút tạo trên Shopee.
- Production Chat mở bản `fe-chat-marketplace-20260513g`: không còn asset `fe-chat-xx`/`worker-chat-xx`, tab sản phẩm hiển thị `Item Shopee` và nút `Chèn thẻ SP`, không còn nút `Chèn link`.
- Production Video mở bản `video-tab-init-20260513a`: bấm chuyển tab `Kho video đóng gói` thành công; API `/api/video/dashboard` trả `200 OK` và có CORS.
- Mobile 390px kiểm `ads.html`, `chat-marketplace.html`, `dashboard_video.html`: `scrollWidth=390`, không tràn ngang.

##### Trạng thái vận hành

- Shop Shopee có API: có thể preview/gửi thật Voucher/Bundle/Add-On/Flash Sale qua API với guard admin + xác nhận; Flash Sale theo giờ gửi payload từ UI.
- Shop không API: không gọi Open Platform; chỉ dùng cache/OMS/browser helper có log, không gắn nhãn đồng bộ API.
- Lazada promotion ghi thật vẫn khóa an toàn; hiện chỉ giữ read-only/snapshot cho Voucher/Freeship/Flexicombo.
##### 2026-05-14 - Repo cleanup, runtime split, and 30KB guard

- Tách Python local automation khỏi repo chính sang `E:\shophuyvan-python-automation`; repo chỉ giữ tài liệu liên kết `docs/features/automation.md` và script khởi động đọc `SHOPHUYVAN_PYTHON_AUTOMATION_DIR`.
- Tách runtime/log/cache/PDF/XLSX/video/debug payload sang `E:\shophuyvan-runtime`; repo chính không còn `auto OMS Python`, `Phieu_In_PDF`, file log/PDF/XLSX/cache đơn hàng/debug payload thật.
- Code-size guard đã chuyển sang fail trên `>30KB`, warning trên `>28KB`, bỏ qua runtime/artifact và chỉ scan source `.js/.mjs/.py/.html/.css/.ts`.
- Đã refactor các file web/worker lớn thành module nhỏ hơn 30KB: `index.js`, ADS, Returns, Reviews, Top Picks, Product Catalog, Marketplace Push, OMS label/logistics/render, các HTML lớn và admin variation/invoice.
- Tool `switch github` chưa xác minh là source deploy nên chuyển vào `_cleanup_quarantine/2026-05-14/switch github` thay vì xóa.

##### 2026-05-14 - Bổ sung sau kiểm runtime Python

- Python local profile Chrome đã chặn quay lại repo cũ: `profile_paths.py` remap path `auto OMS Python`/hybrid sang `E:\shophuyvan-python-automation\profiles\browser`; Radar/helper đã restart và không còn process trỏ về repo cũ.
- `temp_print_jobs*.json`, cache đơn hàng, PDF tem, video tạm và debug payload của Python local chuyển sang `E:\shophuyvan-runtime` qua `runtime_paths.py`.

#### 2026-05-14 - Sửa kéo đơn API và fallback polling realtime

##### Lỗi/root cause tìm thấy

- Luồng Shopee/Lazada order sync gọi API bằng access token cũ trực tiếp, không đi qua helper refresh token theo từng shop, nên shop có API nhưng token access hết hạn có thể không kéo được đơn.
- Sau refactor module, `buildShopeeImportPayload()` và `buildLazadaImportPayload()` dùng `feeDetailToPayload()` nhưng chưa bind lại từ `core`, làm production diagnostic báo `feeDetailToPayload is not defined` và order sync lỗi.
- Một số catch trong sync trạng thái chỉ `console.error` rồi trả kết quả rỗng, khiến UI không thấy lỗi thật. Cron realtime cũng quét nhiều sàn trong một lượt, có thể vượt quota subrequest và làm Lazada bị `partial_error`.

##### Code đã cập nhật

- Shopee order sync dùng `fetchShopeeShopJson()` cho `get_order_list`, `get_order_detail`, tracking và escrow detail để refresh token tự động theo shop.
- Lazada order/status sync dùng `callLazadaWithShop()` cho `/orders/get`, `/order/items/get`, `/seller/get`, `/logistic/order/trace`.

#### 2026-05-20 - OMS/Core endpoint-first follow-up

##### Việc đã làm

- Thêm guard cố định vào `AGENTS.md`, Skill `shophuyvan-warehouse-core-guard` local/repo và `docs/PROJECT-CURRENT-STATE.md`.
- TikTok pending settlement: Core giữ `actual_income=null`, thêm `actual_income_confidence=none`, `estimated_income_source=tiktok_estimated_fee`, OMS popup hiển thị `Thực nhận tạm tính` và `Lãi tạm tính`.
- Tracking: Shopee dùng `/api/v2/logistics/get_tracking_info`, Lazada dùng `/logistic/order/trace`; khi API lỗi/thiếu quyền nhưng Tracking Core có events thì drawer vẫn hiển thị timeline đã lưu.
- Chat từ đơn: Shopee giữ bridge SellerChat; Lazada thêm Chat Worker adapter/bridge cho `/im/session/list`, `/im/message/list`, `/im/message/send`; TikTok tiếp tục manual/local helper rõ, không fake success.
- Lazada Finance source chuẩn hóa sang `/finance/transaction/details/get` và `lazada.finance.transaction.details.get`.

##### Test trong lượt

- `npm test` tại `apps/worker-api`: pass.
- `npm run check` tại `apps/chat-worker-api`: pass.
- `git diff --check`: pass, chỉ có cảnh báo CRLF của worktree Windows.
- Mojibake scan hẹp: chỉ hit chính dòng hướng dẫn trong `AGENTS.md`.

##### Production check/deploy 2026-05-20

- Worker chính cuối lượt: `c6e82dcd-53e1-4924-8469-c7fff8692d58`.
- Chat Worker cuối lượt: `ee365521-1fd6-4dc0-a267-96c075a3612c`.
- Static/OMS Worker cuối lượt: `af727200-7f3c-4c94-8118-58b5819e9144`.
- Production API `/api/orders?limit=200`: pass, trả 200 dòng, total 10563, không trả `fee_raw_data`.
- Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`: tab OMS đang chạy thật pass desktop/tablet/mobile, không tràn ngang, không D1 error.
- TikTok order `584104642942568017`: popup hiển thị `Thực nhận tạm tính` / `Lãi tạm tính`, không fake `actual_income`.
- Lazada order `525472804102182`: popup hiển thị `Thiếu dữ liệu Finance API`, `Thực nhận tạm tính`, `Lãi tạm tính`.
- Shopee order `260520UWGXD1S9`: tracking dùng `/api/v2/logistics/get_tracking_info`, có timeline API; `Nhắn khách` mở Chat Worker và gửi `ok` thành công.
- Lazada order `525472804102182`: tracking dùng `/logistic/order/trace` nhưng API trả rỗng; `Nhắn khách` mở Chat Worker đúng context, gửi `ok` fail rõ `missing_session_id`.
- TikTok order `584104642942568017`: tracking/chat ghi manual/local helper, không fake API/success.
- Auto/Radar: `/api/bot/settings` bật auto, shop API có last/next sync; TikTok runner local vẫn `paused`, queue pending 4, dùng profile automation riêng.
- Thêm module `apps/worker-api/src/modules/api-sync/sync-diagnostics.js` để ghi diagnostic an toàn vào `shops` mà không log token đầy đủ.
- FE shop API status hiển thị `Kéo đơn`, `Trạng thái`, `Webhook`, `Realtime`, `last sync error`; nút `Đơn API` báo lỗi thật nếu sync fail.
- OMS `Quét trạng thái` giảm batch và tách Shopee/Lazada để tránh một lượt quá nặng; cron realtime chỉ chạy một sàn mỗi lượt, TikTok chưa có shop API nên không đi polling API.
- Tách inline CSS/JS lớn ra asset riêng và nâng `scripts/check-fe-separation.mjs` để kiểm thêm import JS cục bộ bị gãy.

##### Deploy và kiểm production

- Worker production cuối: `6968a6dc-b246-4d0f-b30a-247080cc810c`.
- Frontend production cuối: `890e5a93-6333-4ec1-acb5-fd30dd4ee9b3`.
- D1 migration `docs/migrations/001_refactor_api_sync_realtime_indexes.sql` đã chạy remote: `47` query, DB sau migrate `212.19MB`, không có drop/copy dữ liệu.
- Production API smoke:
  - Shopee order sync: `status=ok`, `fetched=3`, `imported_orders=3`, không warning/error.
  - Shopee status sync: `status=ok`, `checked=3`, không warning/error.
  - Lazada order sync: `status=ok`, `fetched=1`, `imported_orders=1`, không warning/error.
  - Lazada status sync: `status=ok`, `checked=1`, `updated=1`, không warning/error.
- `/api/shops/api-configs` sau smoke: Shopee API shops và Lazada API shop đều `token_status=valid`, `refresh_token_status=valid`, `last_order_sync_status=ok`, `last_order_status_sync_status=ok`; shop không API vẫn `manual_or_browser`.
- UI production bằng profile `ProductionAdminTest`: tab `Kết nối API` hiển thị `KÉO ĐƠN OK`, `TRẠNG THÁI OK`, `WEBHOOK Chưa thấy`, `REALTIME Fallback polling`. Các trang `admin-products`, `oms-dashboard`, `sku`, `ads`, `reviews`, `profit-dashboard`, `dashboard_video`, `report-upload`, `admin-purchase` đều load không bị login.

##### Trạng thái vận hành

- Shop có API: Shopee/Lazada kéo đơn và đối soát trạng thái bằng API chính thức, token được refresh theo shop, lỗi sync lưu vào diagnostic và hiện trên UI.
- Shop có API còn thiếu realtime push thật khi sàn chưa có webhook event/subscription hoạt động; hiện trạng thái rõ là `Fallback polling`.
- Shop không API: không gọi Open Platform, không gắn nhãn API; vẫn đi import/browser/Radar có kiểm soát.
- Rủi ro còn lại: `admin-purchase` vẫn có layout rộng `980px` trên mobile smoke, cần tách CSS/layout riêng ở phase UI sau.

#### 2026-05-14 - Dọn route/core/asset theo tính năng, sản phẩm, label và ADS/Discount

##### Code đã cập nhật

- Move root route/core/JS/CSS về folder tính năng; public API và URL trang không đổi. Chi tiết nằm ở `docs/refactor-file-map.md`.
- Product create/update đã chặn dữ liệu mặc định/rác, yêu cầu tên sản phẩm và SKU thật, hỗ trợ SKU gốc + nhiều variant, lưu đúng dữ liệu người dùng nhập.
- OMS khi chuyển đơn sang `LOGISTICS_PACKAGED` tự kiểm tem. Shop API thử refresh label ngay; shop không API tạo job `refresh_label` có log để Radar/helper xử lý, không đánh dấu tem giả.
- TopPicks sửa lỗi 500 do thiếu dependency sync/ensure table và sai shape filter/range; cache trống trả empty state thay vì crash.
- ADS Guard tách Shopee/Lazada trong preview, thêm catalog campaign/adgroup từ snapshot ADS của shop, có search/select và chế độ nhập tay nâng cao.
- Discount bổ sung chuẩn nhãn bộ lọc tiếng Việt, lọc shop/tồn/doanh thu/hiệu quả/trạng thái và giữ handler thật cho cache/action.
- Promotion UI mở rõ Shopee Voucher/Bundle/Add-On/Flash Sale theo nền tảng backend đã có; Lazada vẫn read-only khi chưa có adapter ghi chính thức.

##### Trạng thái vận hành

- Shop Shopee/Lazada có API: đọc cache/campaign/discount/TopPicks theo dữ liệu snapshot shop; thao tác ghi ADS/khuyến mãi chỉ đi qua preview/apply guard có log.
- Shop không API: không gọi Open Platform; label thiếu sau đóng gói đi qua job local/helper hiện có, UI hiển thị lý do nếu không thể tự tải.
- Đang khóa an toàn: Lazada promotion write live và các ADS action chưa có endpoint chính thức vẫn chỉ preview/read-only, không gỡ khóa bằng UI giả.

#### 2026-05-18 - OMS fee tab và voucher sàn vào tổng phí

- Sửa core `order-fee-phase1-core` để nhóm `Sàn hỗ trợ khách` / `Voucher từ sàn/Shopee` lấy từ `order_fee_details.raw_data` (`voucher_from_shopee`, `shopee_discount`, `coins`) được cộng vào `fee_display_total`, thay vì chỉ hiện ở dòng đối soát.
- Sửa `/api/dashboard` để bucket `Tổng Phí Sàn` đọc voucher/giảm giá Shopee từ `order_fee_details` trước, fallback về `orders_v2.discount_shopee` nếu chưa có raw API.
- Sửa card KPI frontend để `Tổng Phí Sàn` cộng cả `Voucher từ sàn/Shopee` và `Combo/khuyến mại khác` vào tổng phí trừ.
- OMS popup phí từng đơn đổi sang tab `Khách thanh toán`, `Sàn thanh toán`, `Lợi nhuận`, `Nguồn API` để không kéo một cột dài; mobile dùng panel cố định và tab cuộn ngang.
- Shop có API: ưu tiên số liệu API phase 1; shop không API vẫn fallback cost setting/import và không gắn nhãn API nếu không có raw fee detail.

#### 2026-05-19 - Order auto scan theo shop capability và Finance reconcile

- Audit cron Worker chính: `wrangler.toml` deploy `*/5 * * * *` và `0 0 * * *`; scheduled handler ở `apps/worker-api/src/index.js`.
- Cron realtime chỉ polling API cho Shopee/Lazada. Shopee dùng endpoint chính thức `/api/v2/order/get_order_list` và `/api/v2/order/get_order_detail`; TikTok không có order API/token chính thức trong hệ thống nên không polling API.
- Cập nhật 2026-05-20: Worker cron auto order/status không tự queue Chrome fallback cho shop no-API; `khogiadungcona`/TikTok đi qua Radar/local scheduler có `last/next/result/error`. Lazada cron nền giảm batch, tắt trace sâu và suppress push live để tránh Cloudflare `Too many subrequests`, lỗi thật ghi vào diagnostic.
- Shop API order đang chạy: Lazada `kinhdoanhonlinegiasoc@gmail.com`, Shopee `chihuy1984`, `chihuy2309`, `phambich2312`.
- Shop không API: Shopee `khogiadungcona`, TikTok `0909128999`; dữ liệu đơn phải vào Order Warehouse bằng browser/import/manual có log, không gắn nhãn `đồng bộ API`.
- `importOrdersV2()` cập nhật `last_order_sync_at/status/error` cho fallback sau khi upsert `orders_v2/order_items`, để UI thấy lần quét cuối thay vì im lặng.
- `marketplace_shop_capability_core` trả thêm `order_sync_mode` và thống kê nguồn đơn 7 ngày từ `orders_v2`; admin UI hiển thị `API / Browser / Import / Manual`.
- Cron status Shopee giảm batch nền và không gọi escrow/payment khi chạy nền (`fetch_fees=0`, `fetch_tracking=0`) để tránh lỗi subrequest và không sync Payment live.
- Finance mismatch `2026-05-18`: thiếu `order_analytics` cho đơn TikTok `584090485281163170`, `revenue=110.000đ`; phải rebuild Finance Core ngày này với `sync_payment=false`.
- Deploy production: Worker chính `28cb2c4f-02e5-4db4-b4af-dc01769bf0d7`, frontend/static `ff505d8d-ea7d-49a4-953b-e4066b5f57d2`.
- Production verify: Shopee order sync probe `chihuy1984` chạy `limit=1`, `fetch_fees=false`, `fetch_tracking=false`, `suppress_push=true`, trả `status=ok`, `imported_orders=1`, `saved_fee_details=0`; Shopee status probe all API shops `limit=1`, `fetch_fees=false`, `suppress_push=true`, trả `status=ok`, `checked=3`, `fee_updated=0`, `notified=0`.
- Admin UI production bằng Chrome profile `E:\codex-chrome-profiles\shophuyvan-test` pass desktop/tablet/mobile: có 6 block diagnostic, shop API hiện `KÉO ĐƠN API`, shop fallback hiện `ĐƠN MANUAL` và `Không polling API`, mobile `overflowX=0`.
- 2026-05-19: TikTok pending settlement guard đã kiểm lại. Worker chính deploy `96ed68d8-3b97-4b38-960c-9dcf11ef339d`; Finance Core rebuild `2026-05-18..2026-05-19` với `sync_payment=false`, `orders=118`, `saved=118`. Order `584098737148888997` vẫn `pending_settlement`, `actual_income=NULL`, `estimated_income=45000`, `profit_status=estimated_pending_settlement`; eligibility batch nhỏ `limit=5` có chọn lại đơn pending, duplicate `orders_v2/order_items=0`.

#### 2026-05-20 - D1 rows-read / OMS read optimization

- Không phát sinh kết luận thiếu endpoint mới. Lượt này chỉ đọc production và tối ưu D1/OMS read path; không sync Payment live, không gửi tin live, không gọi ship/arrange/confirm/cancel.
- Cloudflare cleanup: xoá D1 tạo nhầm `fbshv_crm_db` (`fbb7faa5-7dff-4165-ba3c-591adf5334e2`) và Worker tạo nhầm `fbshv-crm`; production resources giữ nguyên.
- D1 production `huyvan-analytics-db` đã backup schema/full export trước khi tạo index. Không drop table, không xoá dữ liệu đơn hàng.
- Migration `docs/migrations/009_d1_rows_read_oms_indexes.sql` đã chạy remote để giảm scan cho OMS list/filter, label retry, webhook diagnostic và chat message lookup.
- Production API read-only:
  - `/api/orders?limit=50` pass, 50 rows, không raw payload nặng.
  - `/api/orders?limit=200` pass, 200 rows, `X-OMS-Query-Count=8`, không raw payload nặng.
  - `/api/orders/changes?limit=50` pass.
  - `/api/orders/badges?platform=shopee` pass, cache hit ở lượt thứ hai.
  - Filter `PENDING`, `UNPAID`, `SHIPPING`, `COMPLETED`, `CANCELLED`, `RETURN`, `platform=shopee`, `shop=chihuy1984`, `data_status=unmapped` pass.
- Browser production profile `E:\codex-chrome-profiles\shophuyvan-test`: OMS desktop/tablet/mobile pass, không `Failed to fetch`, không tràn ngang; popup phí và tracking drawer đọc được.

#### 2026-05-20 - OMS order chat, dirty data cleanup, scanner bridge

- Không chạy lại Cloudflare cleanup `fbshv_crm_db` / `fbshv-crm` vì user xác nhận đã xong. Lượt này chỉ deploy production resources đang dùng.
- Shopee SellerChat send từ OMS/order pass cả 3 shop API:
  - `chihuy1984` order `260520VCWW63EE`, text `ok`, Shopee message `2414388038268797297`.
  - `chihuy2309` order `260520VDAFN735`, text `ok`, Shopee message `2414388042335093105`.
  - `phambich2312` order `260520UVFANRBD`, text `ok`, Shopee message `2414388045514441075`.
- Lazada IM endpoint đã kiểm qua Chat Worker/Core bridge: `/im/session/list`, `/im/message/list`, `/im/message/send`. Order `525472804102182` hiện fail `missing_session_id`; sync read-only pulled `0` matching sessions, nên chưa được ghi pass live.
- TikTok order chat `0909128999` hiện classified `manual_send_required` / `manual_pending` cho order `584104642942568017`; không có fake API success.
- Worker chính legacy `/api/chat/context` và `/api/chat/conversations` trả `410`; OMS dùng Core chat-target + Chat Worker route.
- Dirty data cleanup đã chạy scoped trên D1 production: backup `20` placeholder item rows, delete `20` fake `order_items`, insert `10` return/refund markers, soft-hide `58` `SP_` products. Không xoá đơn, finance, payment, hoặc return/refund records thật.
- TikTok finance estimate checked: order `584104642942568017` gross `35.000`, fee `11.050`, estimated income `23.950`; không để net/gross bằng nhau khi có fee rows.
- Phone scanner bridge added and deployed: `POST /api/scan-bridge/session`, session connect, result post. Test session with code `260520VCWW63EE` returned `found=true`; production QR self-hosted vendor renders on desktop. Mobile viewport shows camera UI and real `camera_not_found` when the test machine has no camera.
- TikTok auto legacy pause `codex_hotfix_final_pause` cleared from runtime; Radar no longer hard-skips TikTok for that reason. Latest scheduler run had TikTok `0909128999` in `ran_shops`, `skipped=[]`, `queued=0`, `eligible=0`.
- Final deploy versions: Worker `8bee9805-310c-4112-aca3-edb233c7a0e2`, static `3dbcf7a5-b912-45c0-845d-a21959fa96fd`.

#### 2026-05-20 - Stabilization follow-up endpoint status

- Shopee Chat/SellerChat regression sent text `ok` successfully for all API shops:
  - `chihuy1984`, order `260520VCWW63EE`, platform message `2414401834649469297`.
  - `chihuy2309`, order `260520VDAFN735`, platform message `2414401836182552946`.
  - `phambich2312`, order `260520UVFANRBD`, platform message `2414401837572981105`.
- Lazada IM is connected from the shop Sync page and OMS now uses synced conversation data. Order `527394116390561` resolved session `200013190561_1_200166591213_2_103` from `marketplace_chat_conversations`; `/im/message/send` PASS, Lazada message `9fbd4NrxXBS0BPAmD68895`.
- TikTok Customer Service API family was checked in official/current API references and includes conversation/message operations, but the local Chat Worker still has no TikTok adapter/token scope. Production classification for order `584104642942568017`: `adapter_not_configured` / manual path, not endpoint missing and not fake success.
- Shopee logistics tracking endpoint `/api/v2/logistics/get_tracking_info` is mapped to Tracking Core and OMS summary. Order `260520UWGXD1S9` tracking `SPXVN067286379715` has 4 API events, latest `PICKED_UP`; old batch diagnostic no longer overrides the row.
- Lazada logistics endpoint `/logistic/order/trace` is used. It currently returns tracking number/status but no timeline events for checked orders such as `525472804102182`; record as `tracking_timeline_unavailable` / empty response, not `endpoint_not_available`.
- TikTok tracking remains local-helper/Seller Center fallback for shop `0909128999`. Order `584104642942568017` returns `seller_center_detail_required`; runner must be logged in before timeline can be populated.
- Shopee operations write endpoints remain disabled at the backend. `/api/operations/shopee/action` with `ship_order`, `execute=true` and confirm text returns `write_action_disabled`, `sent_to_shopee=false`; frontend dry-run panel shows this as an error, not success.
- Deployed versions after this follow-up: Worker `84c4db06-fb0f-4f39-a426-e2fb8a788cc2`, Chat Worker `3b54a3d9-ddaf-42b9-b190-972272e442c7`, static `714dbf57-8b6e-4180-b279-2b2cca3ba941`.

#### 2026-05-20 - Runner browser launch evidence

- Root blocker fixed for local Seller Center runners: Web/Radar queue result is no longer enough; TikTok/Shopee jobs now require browser lifecycle evidence before `running` or `completed`.
- Worker main deployed `5821e5df-edb2-4820-9459-ab010637f6f8`; local helper/Radar restarted in interactive Windows session `1`.
- Manual headful launch evidence:
  - TikTok profile `E:\shophuyvan-python-automation\profiles\browser\shophuyvan-runner-tiktok`, Chrome PID `11996`, first URL `https://seller-vn.tiktok.com/account/login`, CDP `9331`.
  - Shopee profile `E:\shophuyvan-python-automation\profiles\browser\HuyVan_Bot_Data_khogiadungcona`, Chrome PID `4132`, first URL `https://banhang.shopee.vn/`, CDP `9332`.
- Web/Radar evidence:
  - Button click on OMS created Web job `1106`; runner jobs `1107` TikTok and `1108` Shopee both completed with `headless=false`, `login_state=logged_in`, browser PID/CDP proof.
  - Follow-up job `1109` verified final `log_text.lifecycle_events`; TikTok `1110` and Shopee `1111` both include `runner_picked -> browser_launch_requested -> browser_launched -> login_checking -> runner_started -> runner_finished`.
- TikTok final: `job_id=1110`, `run_id=tiktok-1110-1779289512`, first URL `https://seller-vn.tiktok.com/order/detail?order_no=584104642942568017&shop_region=VN`, final `completed`, Warehouse backfill `1` order.
- Shopee final: `job_id=1111`, `run_id=shopee-1111-1779289551`, first URL `https://banhang.shopee.vn/portal/sale/order`, final `completed`, Seller Center ran but updated `0` because order detail URL search returned `seller_center_detail_url_not_found`.
- Safety confirmed: no Chrome user profile for automation, no global Chrome kill, no user Chrome close.

#### 2026-05-20 - Runner action/parser evidence

- Runner/action/parser hiện có được giữ nguyên; bổ sung instrumentation và status propagation quanh luồng Web/Radar -> job queue -> `run_job_for_shop()` -> platform runner -> parser/update.
- TikTok job `1122`: `TikTokEngine.tiktok_backfill_seller_finance_detail` đã gọi `backfill_seller_detail_finance_for_orders` và `parse_seller_detail_page`; parsed `1`, API backfill touched `1`, final `completed`.
- Shopee job `1123`: `ShopeeEngine.shopee_backfill_seller_detail` đã gọi `backfill_shopee_seller_detail_for_orders` và `resolve_detail_url_by_search`; action chạy nhưng failed thật tại selector order row `260519RW5S0TA2` trên `https://banhang.shopee.vn/portal/sale/order`, screenshot `E:\shophuyvan-runtime\debug-payloads\runner-screenshots\20260520-223820-shopee-260519RW5S0TA2-order_row_not_found.png`, final `failed`.
- Shopee rerun job `1124` xác nhận event lỗi là `action_failed_no_change`, final `failed`, không còn event phụ `completed_no_change` trong nhánh parser lỗi.
- Web job `1121` vì vậy là `partial_error`, không còn báo hoàn tất giả khi Shopee parser/update không tạo dữ liệu.

#### 2026-05-21 - Chuẩn hóa Python automation theo Core/Warehouse mới

- Đã chuyển profile runner hiện hành sang root cố định `E:\shophuyvan-python-automation\profiles\browser`; các đường `E:\codex-chrome-profiles\shophuyvan-runner-*` chỉ còn là lịch sử cũ, không dùng runtime automation.
- File production theo action đã chuẩn hóa: TikTok/Shopee `keodonmoi.py`, `capnhattrangthai.py`, `dongbochitiet.py`, `capnhattaichinh.py`, `taitem.py`; parser đổi thành `parser_donhang.py` và `parser_chitiet.py`.
- `shopee_orders_api.py` đã xoá vì không còn caller; shop API đi Worker/Open Platform. `print_label` legacy bị chặn, route tải tem no-API/TikTok queue `retry_label`.
- Profile audit thật: TikTok `0909128999` và Shopee `khogiadungcona` mở đúng profile automation nhưng đều đang ở login page, nên e2e pull/status/detail/finance/label chưa PASS cho tới khi profile automation được đăng nhập lại.
- Tests: Python compile, parser tests, Worker `npm test`, runner/source/label/finance/order/scheduler guards pass.
### 2026-05-21 - Production manual-sync/backfill và OMS resync đã deploy

- Worker chính `huyvan-worker-api` đã deploy version `190ce4a6-1bd2-4928-94dd-227395894665`; Static/OMS `shophuyvan-analytics` đã deploy version `b9b42d5b-545d-4807-b004-906580017619`.
- Production `/api/orders/manual-sync/backfill` hiện nhận đủ `pull_orders`, `refresh_status`, `sync_detail`, `sync_finance`, `retry_label`; route diagnostic không còn trả runner profile trong `E:\codex-chrome-profiles`.
- Local/Chrome shops dùng đúng profile map chuẩn: TikTok `0909128999` -> `E:\shophuyvan-python-automation\profiles\browser\shophuyvan-runner-tiktok`; Shopee no-API `khogiadungcona` -> `E:\shophuyvan-python-automation\profiles\browser\HuyVan_Bot_Data_khogiadungcona`.
- Shop API không chạy Chrome: Shopee `chihuy1984`, `chihuy2309`, `phambich2312` và Lazada `kinhdoanhonlinegiasoc@gmail.com` trả `source=Open Platform / Worker API`, `api_shop_chrome_blocked=true`, `chrome_profile_path=""`.
- OMS production đã kiểm bằng profile user `E:\codex-chrome-profiles\shophuyvan-test`: modal `Đồng bộ & tải lại` có `retry_label`, `pull_orders`, `refresh_status`, `sync_detail`, `sync_finance`; payload dry-run gửi đúng `action_type` và shop/platform value kỹ thuật; desktop/tablet/mobile không tràn ngang.
- Safety lượt này: chỉ dry-run/capability/readback an toàn; không gửi tin live, không sync Payment live, không gọi ship/arrange/confirm/cancel, không `taskkill chrome.exe`.

### 2026-05-21 - OMS Auto thay cho resync panel

- Supersede mục OMS resync: production đã bỏ cụm `Đồng bộ & tải lại` và các nút chạy tay `Kéo đơn` / `Cập nhật trạng thái`; vận hành chuyển vào modal `Tự động vận hành`.
- Worker chính `huyvan-worker-api` version `c751b46c-3a8b-4dc5-a872-058605d49c6b`; Static/OMS `shophuyvan-analytics` version `9fb2b1a8-d638-41a4-a0ef-ddd73f9cd713`.
- Modal production có đủ action tự động `pull_orders`, `refresh_status`, `sync_detail`, `sync_finance`, `retry_label`; `/api/bot/settings` và local helper `/scheduler/config` đang bật cả 5 action.
- Local helper/Radar đã restart đúng PID riêng, scheduler đang running. Auto đã completed `pull_orders`, `refresh_status`, `sync_detail`; `sync_finance` không có eligible; `retry_label` phát hiện lỗi `wrong_action_type_for_order_runner: retry_label`, đã sửa runner và py_compile pass nhưng chưa có lượt retry_label completed sau sửa.
- Đã chặn 371 job Seller Center cũ của shop API bằng trạng thái `failed/api_shop_chrome_blocked`; `/api/jobs` không còn pending API Seller Center fallback.

#### Cập nhật 2026-05-21 - Final Core e2e Shopee/Lazada/TikTok

- TikTok `0909128999` không có Open Platform order/finance/label capability trong Core hiện tại nên dùng Seller Center local helper đúng profile. Finance transaction URL `orderOrSkuId=584123080227784403` đã bấm thật `Xem chi tiết`; Finance Core dùng source `tiktok_seller_center_finance_transaction`, confidence `estimated`, `settlement_total=67.755`, `actual_income=null`.
- TikTok label không có API chính thức trong Core; `retry_label` dùng Chrome local helper read-only `platforms/tiktok/orders/taitem.py`. Sample `584123080227784403` dry-run eligible và live job tải PDF thành công, Label Core `downloaded`, storage `labels/584123080227784403.pdf`.
- TikTok detail sample `584128214410102531` lấy Tracking Core từ drawer `Thông tin kho vận`, source `tiktok_seller_center_logistics_drawer`, `tracking_events_count=3`; chat chỉ mở conversation bằng Seller Center, không gửi tin.
- Shopee no-API `khogiadungcona` dùng Seller Center local helper đúng profile. Sample `260520VPM23704` đã parse Finance Core từ detail page: `product_after_discount=99.000`, `buyer_shipping_paid=8.000`, `platform_voucher=21.780`, `seller_cofunded_voucher=6.534`, `actual_income=70.030`, confidence `confirmed`.
- Shopee no-API tracking sample `260520VPM23704` đã bấm `Mở rộng`; Core source `shopee_seller_center_tracking_expanded`, hiện Seller Center sample trả 1 event. Chat `Chat ngay` mở mini chat đúng khách/order, không gửi tin.
- Lazada `kinhdoanhonlinegiasoc@gmail.com` vẫn đi API-only. Đã dùng `/api/orders/sync-api-orders`, `/api/orders/sync-api-status` với trace; label dry-run dùng `order.package.document.get` read-only và trả `not_ready/pending_retry`. Finance settlement confirmed chưa có nên giữ `missing:lazada_finance_api` / `Lãi tạm tính`, không dùng cost setting làm actual.
- Không gọi Payment live, không gọi fulfillment write (`ship_order`, `arrange`, `confirm`, `cancel`) và không dùng Chrome cho shop API.
- Browser production profile `E:\codex-chrome-profiles\shophuyvan-test` pass desktop/tablet/mobile: không tràn ngang, không còn panel/nút legacy, modal Auto đủ 5 action và không có nút chạy tay.

#### 2026-05-21 - Rerun Final Core audit trên diff chưa tách deploy

- Lazada API-only rerun: `POST /api/orders/sync-api-orders` với `platform=lazada`, shop `kinhdoanhonlinegiasoc@gmail.com`, `limit=1`, `fetch_fees=0`, `fetch_trace=true`, `suppress_push=1` trả `status=ok`, `fetched=1`, `imported_orders=1`, `warnings=0`, `errors=0`.
- Lazada status rerun cùng scope qua `POST /api/orders/sync-api-status` trả `status=ok`, `checked=1`, `updated=0`, `warnings=0`, `errors=0`; OMS readback order `528845557532322` giữ tracking `JNTMP0040749797VNA`, `source_mode=api_sync`, `actual_income=null`, `settlement_status=missing_lazada_finance_api`.
- Lazada label dry-run qua `POST /api/label/backfill-eligible` scan `1`, eligible/queued `0`; route vẫn đi document capability/API, không Chrome fallback.
- Lazada chat target production read `GET /api/core/orders/528845557532322/chat-target` lộ lỗi `500` khi chưa có conversation row IM. Local Core đã thêm null guard cho row `canonical_conversation_id` và test chặn regression; production cần deploy bản vá sau khi tách dirty worktree.
- TikTok rerun đã parse transaction drawer order `584123080227784403` vào Finance Core `settlement_total=67.755` và logistics drawer order `584128214410102531` vào Tracking Core `events=3`; local fee taxonomy patch coi transaction bucket là nguồn TikTok đã quét, không để badge cost setting.
- Shopee no-API rerun sample `260520VPM23704` vẫn readback settlement `70.030`, tracking expanded và `Chat ngay` mở đúng panel không gửi tin.
- Retry label rerun TikTok sample `584123080227784403`: dry-run eligible, live job `1272` đi đúng `retry_label` runner nhưng Seller Center không có label đã tạo để tải trong phiên này, nên chưa có fresh PDF/readback pass cho lượt rerun.

#### 2026-05-21 - OMS blocker hotfix production readback

- Lazada chat-target route đã deploy Worker `511bb164-f846-4941-bc63-03b46dbecdf0`: `GET /api/core/orders/528845557532322/chat-target` trả HTTP 200, `chat_open_status=not_connected`, `manual_required=true`, `reason=lazada_conversation_not_found`; không Chrome fallback và không gửi tin.
- Shopee API processing bucket đã chuyển sang Core gate label + tracking: label `pending_document_generation`/thiếu tracking nằm `Chờ Xử Lý / Chưa Xử Lý`; processed query cho nhóm lỗi trả `total=0`. Không dùng `READY_TO_SHIP/PROCESSED` làm điều kiện đủ.
- TikTok Seller Center finance không còn trộn cost setting khi đã có source Seller Center. Production `584123080227784403` giữ `estimated_income=67.755`, `actual_income=null`; legacy `1.620đ` ở `584117718394898329` và `584116980455670898` chuyển thành `sfr_service_fee/tiktok_sfr_fee`, không còn `Thực nhận ví`.
- Static/OMS deploy `01cde46c-a646-4bb1-af4e-ad8dd7135cd1`: popup finance TikTok không còn warning `Shop chưa có API phí sàn`, không còn badge/row `Khấu trừ cost setting`; cache-bust loaded `oms-dashboard-inline-1.js`, `oms-main.js`, `oms-render.js`, `oms-fee-render.js` bản `20260521c`.
- Retry label production dry-run TikTok dùng route `retry_label -> platforms/tiktok/orders/taitem.py`; scan 5, eligible 0, not_ready 5, sample readback Label Core `label_status=not_ready`, `label_download_source=local_python_chrome:platforms/tiktok/orders/taitem.py`. Không chạy live khi không có eligible safe sample.
- Browser production profile `E:\codex-chrome-profiles\shophuyvan-test` pass desktop `1366x900`, tablet `820x1180`, mobile `390x844`; script evidence `scripts/check-oms-hotfix-production-final.mjs`, screenshots trong `artifacts/oms-hotfix-20260521-final`.

#### 2026-05-21 - OMS Core-first regression lock và production verification

- Guard đã cập nhật: `AGENTS.md`, `shophuyvan-warehouse-core-guard`, `shophuyvan-automation-guard`; đã tạo `shophuyvan-core-first-guard` ở repo và local skill. Domain routing khóa Product/Warehouse, Order/Status, Finance, Label, Tracking, Chat và Automation theo Core.
- Shopee Label Core endpoint official đã kiểm: `get_shipping_document_parameter`, `create_shipping_document`, `get_shipping_document_result`, `download_shipping_document`; không dùng Chrome fallback cho shop API, không gọi `ship_order`, `arrange`, `confirm`, `cancel`.
- Core/read-model đã tách `marketplace_status`, `tracking_sync_status`, `label_sync_status`, `operation_sync_status`, `oms_processing_bucket`: production `WAITING_LABEL` count/list `23/23`, rows có tracking thật và label pending; `Chưa Xử Lý` chỉ còn tracking missing.
- Finance readback: `2605211PH999WY` có `payment_method_display=SPayLater`, `product_original_amount=90.000`, source rõ; `260520VPM23704` giữ `actual_income=70.030`; TikTok `584123080227784403` giữ `finance_source=tiktok_seller_center_finance_transaction`, `estimated_income=67.755`, `actual_income=null`, no cost setting badge.
- Regression lock pass: `node scripts/check-oms-core-regression-lock.mjs`. Production browser pass desktop `1366x900`, tablet `820x1180`, mobile `390x844`; screenshots trong `artifacts/oms-core-lock-20260521-final`. Deploy cuối: Worker `a89f228f-a767-4bd3-87c5-bdbe38dcdd2b`, static `b756f2fa-3ba4-41f0-8041-4a182d5e1907`.

#### 2026-05-22 - OMS date scan và TikTok finance production

- Worker `huyvan-worker-api` deploy version `d2d301c5-d2f3-4216-ae78-2bea4fd95cba`; Static/OMS deploy version `5594b59c-c1f8-41b9-b915-d00c8d2892d9`.
- `/api/orders/manual-sync/backfill` nhận manual date scan theo `platform`, `shop`, `action_type`, `from_date`, `to_date`, `date_field`, `limit`, `dry_run`; live chỉ chạy `selected_order_ids` từ dry-run.
- `scan_all_errors` chỉ chạy dry-run. `retry_label`, `sync_finance`, `refresh_tracking`, `sync_detail` lấy đơn từ Order Core rồi kiểm Core tương ứng, không quét theo tab UI.
- Production dry-run TikTok pass: label retry 2026-05-01..2026-05-22 `eligible_count=10`; finance `eligible_count=10`; tracking ngày 2026-02-27 `eligible_count=10`; scan all errors ngày 2026-05-20 `eligible_count=10`.
- Live selected order `584117718394898329` tạo job `1310`, local runner completed qua `platforms/tiktok/orders/capnhattaichinh.py`, parsed/touched/updated `1/1/1`, Core readback finance pending đúng.
- TikTok `584117718394898329`: `payment_method=Thanh toán khi giao hàng`, `product_original_amount=119.000`, `product_revenue_after_shop_discount=65.000`, `buyer_shipping_paid=0`, `buyer_total_paid=65.000`, `estimated_income=63.380`, `actual_income=null`, `tiktok_sfr_fee=1.620`, `ops_cost_setting_total=0`.
- UI production profile `E:\codex-chrome-profiles\shophuyvan-test` đang cần đăng nhập lại; modal date scan chưa pass browser profile này sau deploy.

#### 2026-05-22 - OMS manual Core shop, all-shop pull button và TikTok finance/tracking verified

- Production OMS đã mở bằng đúng Chrome profile user `E:\codex-chrome-profiles\shophuyvan-test`. Sau bản deploy mới, profile không còn bị login guard; page `OMS.huyvan` load thật và thao tác được.
- Modal `Cài đặt vận hành` tab `Chạy thủ công` đã đổi shop text input thành Core shop select. Production DOM: `#botDateScanPlatform=SELECT`, `#botDateScanShop=SELECT`, shop TikTok `0909128999` render `Shop chưa đồng bộ tên · Tham chiếu tay · 2265 đơn`.
- Dropdown `Tác vụ` thủ công không còn `pull_orders`/`Kéo đơn mới`; hiện chỉ có `refresh_status`, `retry_label`, `sync_finance`, `refresh_tracking`, `sync_detail`, `scan_all_errors`. Nút riêng `#btnPullAllCoreShops` nằm ngoài modal với nhãn `Kéo đơn toàn bộ shop`.
- Responsive production pass trên desktop `1366x900`, tablet `820x1180`, mobile `390x844`: body không tràn ngang; modal `Cài đặt vận hành` không vượt viewport; trên mobile modal rộng `351/390px`, panel dùng scroll dọc, không ép ngang.
- Bấm production `Kéo đơn toàn bộ shop` đã chạy pipeline thật: TikTok `pull_orders` job `1383` completed, Shopee no-API `pull_orders` job `1384` completed, job phát sinh `1385` completed. Local helper `/health` xác nhận Radar PID `18180`, `radar_running=true`, scheduler đang chạy.
- Bằng chứng action suite: `refresh_status` TikTok `1369` completed, Shopee `1372` completed; `retry_label` TikTok `1378` completed, Shopee `1379` completed; `pull_orders` TikTok `1380/1383` completed, Shopee `1382/1384` completed; `sync_finance` selected TikTok `1389` completed; `sync_detail` không có eligible scheduler hoặc job phát sinh `1385` completed.
- No-op guard production: job rỗng `1388` và `1392` không có `selected_order_ids/order_ids`, đã được cập nhật `completed_no_change` với log `Core preview không có selected_order_ids/order_ids; không mở Chrome automation cho job rỗng.` Quy tắc mới: Radar phải preview Core trước và không mở Chrome cho job rỗng.
- TikTok order `584118922740139598` đã chạy `sync_finance` job `1389` bằng profile automation `E:\shophuyvan-python-automation\profiles\browser\shophuyvan-runner-tiktok`, final `completed`.
- Tracking Core/OMS drawer order `584118922740139598`: source `tiktok_seller_center_logistics_drawer`, tracking `TTVN1080793108`, ĐVVC `BEST Express`, 7 event vận chuyển đúng Seller Center; production DOM không còn các dòng nội bộ sai `SKU người bán`, `Giảm giá`, `Phí vận chuyển`, `Tổng cộng`, `Đơn hàng hiện tại`.
- Finance Core/OMS fee popup order `584118922740139598` khớp Seller Center: COD, tiền sản phẩm sau KM shop `75.000`, giá ban đầu `90.000`, shop giảm `-15.000`, buyer shipping `0`, voucher sàn `0`, buyer total `75.000`, doanh thu ước tính `75.000`, commission `-9.750`, payment fee `-4.500`, fulfillment `-3.000`, VAT `-750`, PIT `-375`, tổng phí `-18.375`, thực nhận dự kiến `56.625`, giá vốn `-26.000`, ADS `0`, PiShip `0`, lãi tạm tính `30.625`.
- Test cuối sau cập nhật docs: `node scripts/check-oms-core-regression-lock.mjs` pass; `node --check` pass cho các JS/Core file đã sửa; `python -m py_compile` pass cho runner/parser TikTok và Radar; `git diff --check` pass với cảnh báo CRLF hiện có.
- Safety: không gọi fulfillment write (`ship_order`, `arrange`, `confirm`, `cancel`), không gửi tin live, không chạy Payment live batch, không dùng profile user cho automation, không kill Chrome toàn cục.
- Residual: `/api/jobs?mode=monitor` còn một số job queued có `selected_order_ids/order_ids` thật từ lượt trước; không coi đây là cùng lỗi job rỗng, cần xử lý riêng nếu muốn dọn toàn queue.

#### 2026-05-22 - Shopee affiliate fee và OMS automation readback

- [x] Shopee Payment Open Platform `/api/v2/payment/get_escrow_detail` đã bổ sung mapping `order_ams_commission_fee` -> Finance Core `affiliate_fee` / UI `Phí hoa hồng Tiếp thị liên kết`.
- [x] Production order `260517M6SFEXD5` đã sync lại bằng Worker/Open Platform, readback `affiliate_fee=11.286`, OMS popup hiển thị `Phí hoa hồng Tiếp thị liên kết API -11.286đ`.
- [x] Shopee label PDF official route vẫn dùng `/api/v2/logistics/get_shipping_document_parameter`, `create_shipping_document`, `get_shipping_document_result`, `download_shipping_document`; label HTML cũ trong R2 không được coi là tem hợp lệ cho shop API.
- [x] Hai đơn Shopee `2605211C2HMCTT`, `2605211B36B1W5` đã refresh tem thành PDF thật và không còn treo do `invalid_label_file`; `2605221CUC26SQ` không tìm thấy trong production API/UI khi kiểm.
- [x] TikTok Tracking Core promotion: event ĐVVC thật từ Seller Center logistics drawer được dùng để chuyển đơn packaged/ready sang `SHIPPING`/`Đang giao`; live job `1435` cập nhật `84` đơn, sample `584123080227784403` đã sang `Đang giao`.
- [x] OMS `Kéo đơn toàn bộ shop` có log chi tiết trong modal và chờ trạng thái cuối job: production jobs `1468/1469` completed với số quét/tạo/cập nhật/lỗi rõ ràng.

#### Cập nhật 2026-05-22 - Automation business log và Chat/CSKH bridge

- [x] Automation job result bắt buộc có business summary: `scanned_count`, `created_count`, `updated_count`, `unchanged_count`, `skipped_count`, `failed_count`, `per_order`, `changed_fields`, `skip_reason/error_code`, `core_readback_ok`.
- [x] TikTok table-layout parser không bỏ qua đơn thiếu ngày giờ; job thật `1579` và `1599` đã kéo đơn TikTok bằng Chrome headful, ghi Core và business log đầy đủ.
- [x] TikTok `retry_label` no-PDF-ready không còn bị ghi failed giả; job verify `1641` trả `completed_no_change`, `skipped=1`, `failed=0`, per-order `584145278139860092` có `skip_reason=label_pdf_not_ready`.
- [x] Shopee SellerChat API/bridge đã verified production bằng tin nhắn an toàn `dạ`; readback Chat Worker trả `status=sent` và `platform_message_id=2414740835755540849`.
- [x] Browser production final pass: Chat/CSKH có textarea/nút `Gửi` enabled; OMS modal vận hành mở được trên mobile `390x844`, tablet `820x1180`, desktop `1366x900`, không tràn ngang.
- [x] TikTok no-API chat-target không fake API send; Core trả `browser_helper_queue` và UI mở theo hướng helper/manual.
- [ ] Queue production còn các job có selected/order ids thật từ các lượt trước; không coi là pass toàn queue nếu chưa replay hoặc dọn riêng từng job.

#### Cập nhật 2026-05-23 - Label API retry, TikTok item Core và timeline OMS

- [x] Shopee API label vẫn dùng Open Platform Logistics document flow: `create_shipping_document`, `get_shipping_document_result`, `download_shipping_document`; cron Worker chuyển sang route retry để không bỏ qua `pending_document_generation`/`shopee_pdf_not_ready` đã đến hạn.
- [x] Production live retry Shopee scan `3`, tải thành công PDF cho `2605236301GU3V`, không lỗi, không gọi fulfillment write.
- [x] Lazada API label `528899310088924` không còn hiện như lỗi API hiện hành khi đơn chưa tới bước in tem; Core trả `not_ready` theo Order/Status Core, endpoint read-only giữ `order.package.document.get`.
- [x] TikTok OMS item read-model enrich ảnh/vốn từ Product Core `products/product_variations`; `584153607620625999` hiển thị ảnh thật, vốn `22.000đ`, lãi `42.050đ`, không còn nút `Cập nhật Vốn`; `584152843457823885` không còn placeholder ảnh.
- [x] Timeline OMS drawer lọc event tạo đơn lặp; browser production order `26052361U3W8HR` chỉ còn event vận chuyển thật `PICKED_UP`, không còn các dòng `ORDER_CREATED` bị đánh dấu.
- [x] Browser production profile `E:\codex-chrome-profiles\shophuyvan-test` pass mobile/tablet/desktop, không tràn ngang sau deploy static.
- [ ] Promotion price write/API Shopee/TikTok và bulk chỉnh giá khuyến mãi trong ảnh 7-13 chưa triển khai trong lượt này; phải kiểm endpoint/permission riêng trước khi bật gửi thật lên sàn.
#### 2026-05-23 - Chat API endpoint readback và Product Master giá KM bulk

- Shopee Chat API endpoint dùng trong hệ thống: `/api/v2/sellerchat/get_conversation_list`, `/api/v2/sellerchat/get_message`, `/api/v2/sellerchat/send_message`. Frontend Chat/CSKH giờ luôn gọi sync cho các shop API đã cấu hình thay vì chỉ dựa vào hội thoại cũ.
- Lazada Chat/IM endpoint dùng trong hệ thống: `/im/session/list`, `/im/message/list`, `/im/message/send`. Shop Lazada API `kinhdoanhonlinegiasoc@gmail.com` được đưa vào target polling mặc định.
- Product Master giá khuyến mãi: đã thêm bulk percent edit trên UI và verify production desktop/mobile/tablet. Phần gửi live Shopee Discount vẫn đi qua queue/admin guard hiện có với endpoint `/api/v2/discount/update_discount_item`; chưa gửi live trong lượt này nếu chưa chọn đúng dòng promotion và xác nhận admin.

#### 2026-05-23 - Shopee Discount live-write via Promotion Core

- Endpoint allowlist/live path: `/api/v2/discount/update_discount_item`, module `promotion`, action `update_discount_item`, requires admin confirm, dry-run preview and readback.
- Production sample `chihuy1984` SKU `400348_100_day_dai_100mm` resolved `discount_id=799049801465856`, `item_id=11708283596`, `model_id=258985454594`.
- Live-write sample `10.000đ` succeeded with Shopee response `count=1`, readback verified; reverted by same flow to `9.900đ`.
- Product Master price-promotion preview no longer sends or displays stock proposal.

#### 2026-05-23 - Promotion Core API live-write Shopee/Lazada và UI readback

- Shopee Open Platform endpoint chính thức đã dùng: `/api/v2/discount/update_discount_item`; readback: `/api/v2/discount/get_discount`. Lazada Open Platform endpoint chính thức đã dùng: `/product/price_quantity/update`; readback: `/products/get`.
- Shopee variation guard đã sửa: preview không fallback mù theo `item_id`; ưu tiên exact `platform_sku`, exact `model_id`, hoặc `item_id + variation_name`. Dòng `40TACKE6X32MMK243` preview no-change với `model_id=370230821235`, không còn bắt nhầm model `5x30`.
- Shopee live-write bằng Chrome visible profile `E:\codex-chrome-profiles\shophuyvan-test`: shop `chihuy1984`, SKU `400348_100_day_dai_100mm`, giá `9.900đ`, request `e3e3e7f3527d2e5c33bdcb8dc0da9100`, `verified=true`, `write_status=success`, `promotion_sync_status=synced`.
- Shopee writeback sau live-write cập nhật cả `marketplace_discount_items` và `product_variations.discount_price`; `/api/sync-variations` readback SKU mẫu trả `discount_price=9900`, Product Master UI reload row cũng hiện `Giá KM hiện tại=9.900đ`.
- Lazada live-write production: shop `kinhdoanhonlinegiasoc@gmail.com`, SKU `BANGDINH_K205`, endpoint `/product/price_quantity/update`, payload XML form dùng `SkuId=10096365942` và `SalePrice=14000`, request `21013cf717795464481103268`, `/products/get` readback `special_price=14000`, Core updated.
- Product Master UI nút `Đồng bộ giá KM từ sàn` đã chạy thật:
  - Shopee API `phambich2312`: sync Shopee Discount Core xong, bảng load lại `129` SKU; sau fix read-model, `/api/sync-variations?platform=shopee&shop=phambich2312&include_out_of_stock=0` trả `129/129` dòng có `discount_price` và Product Master production render `120/120` dòng đầu có giá KM.
  - Shopee API `chihuy2309`: sync Shopee Discount Core production trả `status=ok`, `ok_count=1`, `total_items=178`, `errors=0`.
  - Lazada API `kinhdoanhonlinegiasoc@gmail.com`: sync API products xong `159` SKU, bảng load lại `156` SKU còn tồn.
- Browser responsive production đã kiểm bằng Chrome visible profile `E:\codex-chrome-profiles\shophuyvan-test`: tab Giá khuyến mãi không tràn ngang trên desktop `1366x900`, tablet `820x1180`, mobile `390x844`; nút sync visible, bảng load `120` input.
- Deploy production cuối trong lượt này: Worker `huyvan-worker-api` version `006defda-46d1-46c9-883d-55fc8ca6de62`; static version `a0775c22-79f5-4e3d-b14f-8a43747bc341`.
- Tests pass: `npm test` trong `apps/worker-api`, `node --check` các route JS đã sửa, `python -m py_compile E:\shophuyvan-python-automation\oms_python\ui\tabs\auto_run_tab.py E:\shophuyvan-python-automation\oms_python\platforms\shopee\promotion\shopee_promo.py E:\shophuyvan-python-automation\oms_python\features\reports\run_report_jobs.py`.
- Shopee no-API `khogiadungcona`: sync giá KM từ Seller Center về Core/UI đã chạy thật job `2707`, Chrome visible profile `E:\shophuyvan-python-automation\profiles\browser\HuyVan_Bot_Data_khogiadungcona`, parse `119` dòng, Worker readback `114/125` SKU còn tồn có giá KM và Product Master render `120/120` dòng đầu có giá KM. Upload lên Seller Center đã chạy lại job `2715`, Seller Center trả `114/131` và `Chỉ một số sản phẩm thành công`; report `E:\shophuyvan-runtime\downloads\shopee_khogiadungcona_promo_upload_report_20260524_064325.xlsx` parse `uploaded=114`, `out_of_stock=17`, `failed=0`. Runner ghi `completed` vì 17 dòng fail đều là `Hết hàng`, gồm `40TACKE6X32MMK243`.
- Product Master no-API upload readback: Worker route mới `/api/products/promo-upload-results` ghi trạng thái từng SKU/model vào Product/Warehouse Core; `/api/sync-variations?platform=shopee&shop=khogiadungcona&include_out_of_stock=1` trả badge fields. Production UI hiển thị `Đã up sàn` cho `40TACKE5X30MM` và `Hết hàng` cho `40TACKE6X32MMK243`; responsive check desktop `1366x900`, tablet `820x1180`, mobile `390x844` đều không tràn ngang.
- Còn mở: TikTok no-API `0909128999` mới pass scrape/readback giá KM, nhánh upload giá KM chưa nối xong vào Auto-run tab nên chưa được tính hoàn thành.
#### 2026-05-24 - Tách ADS và Khuyến mãi sàn theo UI vận hành

- Đã tách `Khuyến mãi sàn` khỏi `apps/fe/pages/ads.html`; ADS không còn tab `Khuyến mãi & ADS`, chỉ giữ khối tham chiếu `Ảnh hưởng khuyến mãi tới ADS` trong tổng quan.
- Thêm `apps/fe/pages/promotions.html` và `apps/fe/js/dashboard/promotions.js`: dark theme/mobile-first, filter ngày/sàn/shop/trạng thái/tìm kiếm, đủ 8 module Shopee Discount/Voucher/Bundle/Add-On/Flash Sale và Lazada Voucher/Freeship/Flexicombo, có menu tổng quan, đồng bộ, nhật ký, cài đặt.
- Thêm backend read-model `/api/discounts/promotion-module-read-model` trong cụm `routes/discounts/common`: trả danh sách chương trình, SKU/sản phẩm áp dụng và capability user-facing từ các bảng Promotion Core hiện có.
- LazOP chính thức đã đối chiếu Promotion Tools: Seller Voucher, Free Shipping và Flexicombo có endpoint create/update/get/list/activate/deactivate và SKU add/remove cho Voucher/Freeship. Live-write Lazada vẫn khóa vì chưa có adapter payload/readback sample an toàn trong production.
- Shopee endpoint paths đang dùng từ Open Platform reference/code hiện có: Discount, Voucher, Bundle Deal, Add-On Deal, Shop Flash Sale. Chưa mở live-write mới cho Voucher/Bundle/Add-On/Flash nếu chưa có diagnostics quyền Marketplace/Marketing, sample nhỏ, readback và revert.
- Test đã cập nhật `scripts/test-ads-operations-ui.mjs`; pass cùng `node --check` cho các file JS/route mới. Chưa deploy/chưa production browser verification ở thời điểm note này.

#### 2026-05-24 - Khuyến mãi sàn load fail hotfix và Shopee Discount live-write UI

- Fix load fail production: `apps/fe/js/dashboard/promotions.js` export đúng `window.loadPromotionModule/window.syncPromotionModule`, đổi sync UI sang request nhẹ `include_detail=0`, `shop_limit=1`, `incremental=1`; `apps/worker-api/src/routes/discounts/common/route-handler.js` bọc lỗi thành JSON có CORS để UI không còn báo `Failed to fetch` mơ hồ.
- Production click verification bằng Chrome visible profile `E:\codex-chrome-profiles\shophuyvan-test`: 8 module `Shopee Discount`, `Shopee Voucher`, `Shopee Bundle`, `Shopee Add-On`, `Shopee Flash Sale`, `Lazada Voucher`, `Lazada Freeship`, `Lazada Flexicombo` đều gọi `/api/discounts/promotion-module-read-model` status `200`; Lazada Freeship/Flexicombo hiển thị empty state riêng.
- Sync Shopee Discount production từ UI pass: `POST /api/discounts/shopee/sync` status `200`, toast `Đã đồng bộ Shopee Discount.`
- Live-write sample từ UI pass: shop `phambich2312`, chương trình `913787453636608`, item `25068730875`, model `365375191421`, SKU `20 Bộ 5MM X 30MM`, before `39.000đ`, after `39.000đ`, endpoint `/api/v2/discount/update_discount_item`, Shopee response `count=1`, readback `verified=true`, Core `marketplace_discount_items.write_status=success`, `promotion_sync_status=synced`, `last_write_at=2026-05-24 20:32:53`, `last_readback_at=2026-05-24 20:32:53`. No-change sample nên revert không cần chạy.
- Responsive production Khuyến mãi sàn pass: desktop `1366x900`, tablet `820x1180` scrollWidth/clientWidth `805/805`, mobile `390x844` scrollWidth/clientWidth `375/375`; screenshots trong `tmp-verification/`.
- Deploy production: Worker `huyvan-worker-api` version `41353575-aef5-4725-9ba6-8f2595b90c26`; Static `shophuyvan-analytics` version `0af8ccc7-4bf4-46cd-a5e4-9e0048150b8e`.
- Còn mở/live-write chưa pass: Shopee Voucher/Bundle/Add-On/Flash Sale và Lazada Voucher/Freeship/Flexicombo chưa được gọi hoàn thành live-write. LazOP public docs xác nhận Seller Voucher, Free Shipping, Flexicombo có create/update/get/list/activate/deactivate và SKU add/remove; cần adapter payload, quyền app, sample nhỏ, readback và revert riêng trước khi mở nút ghi thật.

#### 2026-05-25 - Chat/CSKH realtime API/no-API và UI production

- Sửa UI Chat/CSKH gọn hơn, mobile-first: đổi nhãn kỹ thuật sang vận hành, giảm chiều cao list/thread, giữ badge capability rõ `Kết nối chính thức`, `Trình duyệt hỗ trợ`, `Gửi tay`, `Tự kéo tin`.
- FE realtime: poll từng shop API mỗi `poll_seconds=12`, target mặc định Shopee `chihuy1984/chihuy2309/phambich2312` và Lazada `kinhdoanhonlinegiasoc@gmail.com`; sync xong reload list và thread đang mở.
- Helper no-API: target exact `khogiadungcona` và `0909128999`; local `automation_browser.py` bỏ qua shop API trước khi chọn profile, validate profile automation, sửa mojibake trong parser.
- Chat Worker normalize mojibake trước khi ghi/đọc Chat Core; FE cũng normalize hiển thị dữ liệu cũ. Node readback production trả `dạ shop cũng ko đc phép thao tác gì trên đơn ạ` đúng dấu.
- Deploy production: static `shophuyvan-analytics` version `2f2119a7-5dde-4583-9885-6a444d6b8096`; Chat Worker `shophuyvan-chat-api` version `378b2d46-ae15-4057-a4ef-f7a38dcf9c63`; không deploy Worker chính.
- Endpoint official đã kiểm/dùng: Shopee `/api/v2/sellerchat/get_conversation_list`, `/api/v2/sellerchat/get_message`, `/api/v2/sellerchat/send_message`; Lazada `/im/session/list`, `/im/message/list`, `/im/message/send`. Không có endpoint thiếu trong lượt này.
- Production helper/readback: Shopee no-API `khogiadungcona` chạy `ok`, đúng profile `HuyVan_Bot_Data_khogiadungcona`, port `9319`; TikTok no-API `0909128999` chạy `ok`, `accepted_messages=1`, `saved_messages=1`, bấm từ UI chạy lại duplicate-safe, readback `last_synced_at=2026-05-25T12:05:07.162Z`, profile `shophuyvan-runner-tiktok`, port `9509`.
- Browser production profile `E:\codex-chrome-profiles\shophuyvan-test`: mobile `390x844`, tablet `820x1180`, desktop `1366x900` đều load `50/50 hội thoại · 4 chưa đọc`, mở thread, bấm `Tin mới`, mở `Cài đặt`, không tràn ngang, không còn mojibake hiển thị; screenshots ở `artifacts/chat-cskh-20260525/`.
- Readback tin: shop API Shopee có hội thoại chứa cả `sender_type=shop` và `sender_type=customer`; no-API Shopee/TikTok nhận tin khách, Shopee no-API cũ có tin phản hồi shop. Không gửi tin live mới trong lượt này để tránh nhắn khách thật ngoài ngữ cảnh.
#### 2026-05-25 - Chat/CSKH realtime hotfix after 22/05 stale view

- UI default filter changed from Shopee-only to all channels, so Chat/CSKH now surfaces TikTok `0909128999` threads dated `25/05` at the top of production.
- `Tin mới` now runs all official API sync targets and then local browser helper targets. Fetch log from production UI confirmed calls to Shopee/Lazada API sync and loopback helper `127.0.0.1:8765/chat-sync`.
- Official API endpoints used/read back: Shopee `/api/v2/sellerchat/get_conversation_list`, `/api/v2/sellerchat/get_message`; Lazada `/im/session/list`, `/im/message/list`.
- Production sync evidence on 2026-05-25: Shopee API shops `chihuy1984`, `chihuy2309`, `phambich2312` each listed `30`, pulled `0`, skipped unchanged `30`; Lazada API shop `kinhdoanhonlinegiasoc@gmail.com` listed `20`, pulled `0`, skipped unchanged `20`.
- TikTok no-API helper via UI used `browser_thread_detail`, saved/readback thread with both `customer` and `shop`.
- Shopee no-API `khogiadungcona` browser profile showed Shopee webchat empty state `Không Tìm Thấy Cuộc Hội Thoại Nào`; helper correctly returned `no_messages`.
### 2026-05-25 - ADS luật tự động và Flash Sale tự động

- Đã mở Shopee Open Platform và Lazada Open Platform bằng Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`, CDP port `9333`, để đối chiếu nhóm endpoint ADS/Promotion trước khi nối UI mới.
- ADS UI đã bỏ hai tab `Đồng bộ dữ liệu` và `Cài đặt`; tab `Điều chỉnh ADS` đổi thành `Luật tự động ADS`. Đồng bộ còn là nút `Kéo ADS` ở header và kết quả nằm trong `Nhật ký thao tác`.
- Luật tự động ADS có bật/tắt, chạy kiểm tra ngay, tắt khẩn cấp, khung giờ không trùng, điều kiện ROAS/chi/tồn/giá vốn/lãi, giới hạn ngân sách và số lần bật lại/ngày. Route mới: `/api/ads/automation/settings`, `/api/ads/automation/run-now`, `/api/ads/automation/emergency-stop`.
- Khuyến mãi sàn thêm `Shopee Flash Sale tự động`: khung giờ, ngày áp dụng, danh sách sản phẩm, giá Flash Sale, số lượng, tồn kho, điều kiện an toàn và nhật ký. Nếu quyền/capability chưa đủ thì lưu luật nhưng không fake ghi thật.
- Khuyến mãi sàn thêm `Dọn chương trình cũ`: filter đã kết thúc, không chạy trong X ngày, không doanh thu, không sản phẩm; action chỉ mở live khi endpoint/capability hỗ trợ và readback đủ, không xoá dữ liệu nội bộ để giả vờ đã xoá.
- Test local pass: `node --check` cho JS sửa, `node scripts/test-ads-operations-ui.mjs`, `node scripts/test-ui-design-system-guard.mjs`.
- Chưa production pass cuối: cần deploy Worker/static rồi kiểm production ADS/Khuyến mãi trên desktop `1366x900`, tablet `820x1180`, mobile `390x844`.

#### 2026-05-26 - Promotion list cleanup UI

- [x] Khuyến mãi sàn không thêm endpoint mới trong lượt này; chỉ dọn UI và đổi read-model mặc định để ẩn chương trình/voucher/Flash Sale đã hết hiệu lực khỏi danh sách vận hành.
- [x] `promotion-module-read-model` mặc định dùng `not_expired`, loại `expired/ended/finish/finished/deleted/end` và `end_time` đã qua.
- [x] Chương trình hết hiệu lực vẫn giữ trong Core lịch sử và chỉ hiển thị khi người vận hành mở `Dọn chương trình cũ`; không xoá local để giả vờ xoá trên sàn.
- [x] Production verified bằng Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`: danh sách chính không còn tab/nút bị đánh dấu, không còn option `Đã kết thúc`, Shopee Flash Sale không hiển thị dòng hết hiệu lực.
- [x] Shopee Voucher/Bundle/Add-On/Flash Sale UI chuyển sang create-only: không còn `Làm mới` và `Đồng bộ từ sàn`; code sync thủ công bị chặn cho 4 module này để không có caller ẩn gọi nhầm.
- [x] Bảng SKU/item cũ của Shopee Voucher/Bundle/Add-On/Flash Sale đã ẩn khỏi UI; backend item read-model join chương trình cha còn hiệu lực để không trả item mồ côi hoặc item thuộc chương trình đã hết hạn.

#### 2026-05-26 - Shopee Flash Sale shop-scope hotfix

- [x] UI Flash Sale không còn nhảy scroll khi nhập dữ liệu trong picker hoặc selected product group.
- [x] Sản phẩm mới đang cấu hình hiển thị trạng thái `Chờ chạy theo luật`, không dùng trạng thái chương trình sàn `Đang chạy`.
- [x] Đã bỏ khối `Danh sách sản phẩm/SKU` dư trong module `Shopee Flash Sale`; picker ngay dưới từng khung giờ là luồng chọn sản phẩm.
- [x] Flash Sale automation bắt buộc chọn shop; `Tất cả shop` chỉ hiển thị cảnh báo và khóa toàn bộ thao tác ghi/chạy/picker. Rule lưu theo `flash_auto:${shop}`.
- [x] Đã nối endpoint Shopee chính thức `/api/v2/shop_flash_sale/get_time_slot_id` qua route `/api/discounts/shopee/flash-sale/time-slots`; production readback `timeslot_id=273882997665795` cho shop `chihuy1984`.
- [x] Production responsive pass desktop `1366x900`, tablet `820x1180`, mobile `390x844`, không tràn ngang. Evidence: `artifacts/promotions-20260526g-shop-flash-final/`.
- [ ] Chưa mở live-write create/update/delete Flash Sale; bước tiếp theo cần adapter payload, capability, action log và readback `verified=true` trước khi bật nút ghi thật.
##### 2026-05-26 - Chat Core production deploy/readback

- `Deploy`: Chat Worker `shophuyvan-chat-api` version cuối `e305fbca-38ca-4e54-b55c-e5872d37a2b3`, account `39cf0fe9b3eda88bda53e369770cabeb`, URL `https://shophuyvan-chat-api.zacha030596.workers.dev`, cron `*/2 * * * *`.
- `Readback pass`: `/api/chat/health` 200 D1 mode; browser-helper unauthorized 401; browser-helper authorized push lưu message; WebSocket realtime nhận broadcast; Shopee webhook HMAC sai 401 và HMAC đúng 200 `processed=1`.
- `Secret`: `BROWSER_HELPER_SECRET`, `SHOPEE_WEBHOOK_SECRET`, `LAZADA_WEBHOOK_SECRET` đã set trên Worker. Shopee/Lazada Open Platform cần cấu hình callback dùng đúng secret tương ứng; nếu chưa cấu hình thì webhook ngoài sàn sẽ bị reject đúng bằng `webhook_auth_failed`.
- `Dữ liệu test`: đã xoá toàn bộ smoke rows có `shop_id LIKE 'codex_%'` khỏi D1 Chat sau kiểm.

##### 2026-05-26 - Chat Core realtime/webhook/browser-helper

- `Shop có API`: Shopee/Lazada Chat Worker có endpoint webhook inbound `/api/chat/webhook/:channel`, bắt buộc HMAC SHA-256, ghi vào Chat Core và phát realtime qua Durable Object. Polling fallback cron `*/2 * * * *` gọi `scheduledSync` cho các hội thoại `polling_api/webhook` stale trên 5 phút.
- `Endpoint đã dùng`: Chat Worker nội bộ dùng `/api/chat/webhook/shopee`, `/api/chat/webhook/lazada`, `/api/chat/realtime/connect`, `/api/chat/sync`. Shopee/Lazada bridge hiện vẫn là endpoint cấu hình sẵn trong Chat Worker để polling/gửi tin; không thêm live-write marketplace endpoint mới trong lượt này.
- `Shop không API`: TikTok/manual dùng `/api/chat/browser-helper/poll` và `/api/chat/browser-helper/push` với `X-Helper-Token`; route cũ `/api/chat/automation-ingest` đã bị xoá sau khi migrate caller thật, không giữ wrapper/410.
- `Thiếu quyền/secret`: production cần secret `BROWSER_HELPER_SECRET`, `SHOPEE_WEBHOOK_SECRET`, `LAZADA_WEBHOOK_SECRET`; nếu thiếu sẽ trả `browser_helper_secret_not_configured` hoặc `webhook_auth_failed`, không ghi dữ liệu giả.
- `Fallback`: webhook miss được cron polling fallback; shop không API dùng browser helper headful ở `E:\shophuyvan-python-automation`, không gắn nhãn API sync.

#### 2026-05-27 - Chat/CSKH AI settings, Gemini rotation và notification switch

- `Đã làm`: mở rộng tab `Cài đặt AI` thành workspace đủ chỗ cho Gemini keys, bộ nhớ kiến thức, từ khóa hạn chế và trạng thái lưu; thêm nút lưu riêng cho từ khóa và lưu toàn bộ AI settings.
- `AI policy`: seed mặc định các chính sách Shopee/Lazada/TikTok vào `ai_learning_notes`; restricted keywords mặc định có `shopee`, `lazada`, `tiktok`, `zalo`, `facebook`, `web`, `sdt` và nhóm chửi thề. Backend chặn outbound text chứa từ khóa trước khi lưu/gửi.
- `Gemini`: Chat Worker nhận tối đa 5 API key, lưu trong settings nội bộ, không trả raw key ra UI, xoay vòng key khi gọi Gemini/test.
- `Thông báo`: topbar đổi sang công tắc; bật Notification theo user gesture, đăng ký service worker và Web Push subscription khi trình duyệt hỗ trợ. Chat Worker có route status/subscribe/unsubscribe/test và VAPID riêng.
- `Đã kiểm production`: desktop `1366x900`, tablet `820x1180`, mobile `390x844` không tràn ngang, không mojibake, AI workspace có đủ Gemini/keyword/memory; công tắc hiển thị `Đang bật` khi permission granted; gửi text chứa `zalo` trả `restricted_keyword_blocked`.
- `Deploy`: Chat Worker `d415164a-a7ab-4d6b-ab9a-a5fa5e15ead8`; static UI `5007da05-5d13-4f35-82f5-f19b652bf45e`.
- `Còn lưu ý`: Chrome desktop CDP không tạo real Push subscription dù Notification bật; subscription API server-side đã test save/unsubscribe. Điện thoại thật cần bật công tắc trên chính thiết bị/PWA để sinh endpoint Push thật.

#### Chat/CSKH Operational Dark UI 2026-05-26

- [x] Frontend Chat/CSKH cũ đã được thay trực tiếp tại `pages/chat-cskh.html` và `js/dashboard/chat/*`; không giữ wrapper mỏng, không giữ hai giao diện song song.
- [x] Shop có API tiếp tục đi Chat Worker realtime/webhook/polling fallback: Shopee/Lazada dùng bridge/webhook/polling theo `sync_capability`, frontend chỉ render read-model và health từ Chat Core.
- [x] Shop không API dùng browser helper/manual: TikTok/manual hiển thị `Helper trình duyệt`, `Lưu bản nháp`, `Cần helper chạy`; không gắn nhãn API sync cho shop không API.
- [x] Production static deploy `shophuyvan-analytics` version `3f82e8e9-8ae3-4a2f-ad44-e8de70bfad93`; production check mobile/tablet/desktop pass, realtime banner ẩn, không console/http error.
- [x] Dữ liệu test UI đã xoá khỏi Chat D1 production; remaining test rows `Kiểm tra UI mới%` bằng `0`.
##### 2026-05-26 - Chat Core Overhaul Shopee sync/UI parity

- Code: tách `shopee-bridge-enrich.js`, `shopee-bridge-order-enrich.js`, `shopee-bridge-target.js`; `shopee-bridge.js` còn dưới 30KB. UI thêm `context.js` để đọc Order/Product/Promotion Core, không tự tính nghiệp vụ.
- Deploy: Worker chính `huyvan-worker-api` `30cc9940-73eb-4fdf-82e5-c696e1810cc6`; static `shophuyvan-analytics` `b5ee14e6-d2a2-4e2f-a960-5d3a0fc7eab0`.
- Test pass: `node --check` cho các module chat/bridge sửa, `node scripts/test-ui-design-system-guard.mjs`, `node scripts/check-oms-core-regression-lock.mjs`, production Chrome mobile/tablet/desktop không tràn ngang và không console/http error.
- Production readback: `POST /api/chat/sync` Shopee `170044686` `limit=10` trả `pulled_conversations=10`, `pulled_messages=14`, `saved_messages=0`; top Shopee UI là `tdminh82 | GIA DỤNG HUY VÂN`, tin ngày `26/05/2026`.
- UI parity đã có: shortcut `Emoji`, `Trả lời nhanh`, `Đơn hàng`, `Sản phẩm`, `Voucher`; tab Đơn có 1 order card; tab Sản phẩm có 6 card từ Product Core; tab Voucher hiện empty thật; quick reply chèn được vào composer; product card dry-run SKU `BOMACHPROK242+PIN` pass.
- Chưa xong/parity còn thiếu: các row trong bằng chứng mobile như `kalot4991`, `phamdatthao273`, `anhvunhi1995`, `tiendatfarm` chưa kéo được từ SellerChat API production. Bước tiếp theo phải làm Shopee browser-helper/Seller Center summary để bù tên khách/preview cho API-missing rows rồi ghi Core.
#### 2026-05-26 - Chat/CSKH Duoke panel + Lazada IM readback

- Sửa UI Chat/CSKH theo Duoke cho tab `Đơn` và `Sản phẩm`: order card có trạng thái, mã đơn, ảnh/item, phân loại, SKU, giá, số lượng, số tiền thanh toán, payment/logistics/time/notes và action; product panel có search/filter, ảnh, tên, SKU, giá, recent inquiries, tồn khi có dữ liệu, nút `Gửi`.
- Sửa chuẩn hóa Chat Core để object payload không còn thành `[object Object]`; các row cũ đọc lại sẽ trả rỗng thay vì literal `[object Object]`, và lần sync mới sẽ lấy text từ object nếu adapter trả field `text/message/content/value/name`.
- Sửa Lazada adapter trả `customer_name`; sửa Worker bridge Lazada `/im/message/list` truyền `start_time`.
- Deploy: static `shophuyvan-analytics` `95942c14-061e-4094-bf21-dac0c08eeaf0`; Chat Worker `942cce27-86aa-428b-86e9-ef0e2aba352d`; Worker chính `88939f12-78bf-4f89-a891-55e6f4483b23`.
- Production readback Lazada: `POST https://shophuyvan-chat-api.zacha030596.workers.dev/api/chat/sync` body `channel=lazada, shop_id=200166591213, limit=5, page_size=5` trả `pulled_conversations=5`, `pulled_messages=12`, `saved_messages=12`; attempts `/im/session/list` và `/im/message/list` HTTP 200/code `0`.
- Production UI readback: Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`, conversation `phuonganh160102`, desktop/tablet/mobile không tràn ngang; tab `Đơn` có 1 order card và ảnh sản phẩm; tab `Sản phẩm` có 3 card/3 ảnh; body không còn `[object Object]`; tab `Khách` đã bỏ.
- Notification: thêm nút `Bật thông báo`; service worker và `showNotification` chạy khi browser cấp quyền. Readback profile test đang `Notification.permission=denied`, nên profile đó không thể hiện thông báo OS cho đến khi user bật lại quyền site.
##### 2026-05-27 - Customer Database từ sàn

- Đã làm: Customer Core/table/API cho TikTok + Lazada; Lazada sync upsert contact từ Open Platform `/orders/get`; TikTok parser/runner tiếp tục lấy chi tiết khách hàng rồi rebuild vào Customer Core.
- Đã nối UI: trang `customer-database.html`, summary/list/filter/rebuild đọc từ Customer Core.
- Đã nối cài đặt vận hành: `auto_customer_enabled` và chu kỳ `customer_*_minutes` cho Radar local.
- Còn cần production readback: chạy runner TikTok order mẫu `584207479537960490` bằng profile automation và kiểm trang production đủ desktop/tablet/mobile sau deploy.
- Production readback đã chạy: TikTok order `584207479537960490` dùng profile automation/visible CDP, click đúng icon mắt trong `Chi tiết khách hàng`, ghi đủ tên/SĐT/địa chỉ; dữ liệu có `*` bị loại ở runner và Customer Core.
- Customer DB UI đã có cột riêng `Tên khách hàng`, `SĐT`, `Địa chỉ`, `ID khách hàng`, `Nguồn`; frontend lọc trùng trước khi hiển thị và nút `Tải CSV` xuất đúng danh sách đang lọc.
- 2026-05-28: `/api/customers/marketplace/rebuild` đã đổi sang append/merge, không `DELETE` dữ liệu cũ trước khi upsert. Bảng `marketplace_customer_contact_orders` khóa từng order đã nhập để rebuild lặp lại không cộng trùng.
#### 2026-05-27 - Dashboard daily Finance Core readback đủ shop

- `Phạm vi`: Không thêm marketplace endpoint mới. Lỗi thiếu dữ liệu nằm ở Core snapshot: `orders_v2` đã có đủ shop trong ngày `2026-05-27`, nhưng `order_analytics` thiếu các shop Shopee/Lazada nên `/api/profit-by-day`, `/api/top-shop`, `/api/top-platform` chỉ trả TikTok.
- `Đã dùng`: route nội bộ `/api/order-analytics/rebuild` để rebuild Finance Core từ Warehouse/Core hiện có; daily/top endpoints đọc `order_analytics` và tự rebuild khi `snapshot_health.stale_reasons` có `missing_order_analytics_rows`.
- `Shop API`: Shopee `chihuy1984`, `chihuy2309`, `phambich2312` có dữ liệu escrow/fee trong Core; Lazada `kinhdoanhonlinegiasoc@gmail.com` có order Warehouse và hiện còn `estimated_orders=1` cho income nếu Finance API chưa có dòng settlement trong Core.
- `Shop không API`: TikTok `0909128999` tiếp tục là dữ liệu estimate/local/import trong Finance Core, không gắn nhãn API sync.
- `Readback production sau deploy`: `top-shop` ngày `2026-05-27` trả đủ 5 shop; `order-analytics/finance-core` `status=ok`, `orders=28`, `gross_revenue=3.029.000`, `stale_snapshot=false`, daily snapshot rows `5`.
- `Deploy`: Worker API `huyvan-worker-api` version `d28e16bc-be66-4484-8aa2-5544cd6d6506`; static UI `shophuyvan-analytics` version `2f25784f-7a87-4723-bb50-528808287d04`.
- `Kiểm UI thật`: `pages/profit-dashboard.html` pass desktop/tablet/mobile; bảng daily có `Sàn / Shop`, đủ Shopee/Lazada/TikTok và không tràn ngang trang.
- `Thiếu quyền/endpoint`: Không phát sinh `api_permission_missing` mới trong lượt này. Các dòng `estimated_orders` còn lại cần sync Finance/settlement riêng nếu muốn đổi từ estimate sang confirmed.
- 2026-05-27 Chat/CSKH Shopee send hotfix:
  - `Đã kiểm`: Shopee SellerChat `POST /api/v2/sellerchat/send_message` với text có `content.order_sn`, fallback `source_content.order_sn`, và thẻ đơn `message_type=order`; Lazada IM endpoints giữ nguyên `/im/session/list`, `/im/message/list`, `/im/message/send`.
  - `Đã dùng`: production gửi lại đơn Shopee `260527GANU1XNM` qua Chat Worker `/api/chat/messages/send` -> Shopee bridge -> `/api/v2/sellerchat/send_message`, trả `status=sent`, `platform_message_id=2415648592711041393`.
  - `Deploy`: Worker `huyvan-worker-api` `9d2eac2b-5336-4fd9-a730-b6b9064b7673`; Chat Worker `shophuyvan-chat-api` `e70a812c-83de-4fae-aae2-8d692edd55ee`; Static `shophuyvan-analytics` `72a8a689-969e-417c-93f6-ef35500030a5`.
  - `Còn mở`: các dòng failed cũ trong Chat Core vẫn là lịch sử lỗi trước deploy; tin mới đã sent. `scripts/test-order-chat-target.mjs` còn fail assertion TikTok cũ ngoài phạm vi Shopee hotfix.

#### 2026-05-28 - Flash Sale tự động build mới

- `Đã làm`: thêm route nội bộ `/api/discounts/flash-deal/timeslots`, `/api/discounts/flash-deal/items/add`, `/api/discounts/flash-deal/items`, settings `/api/discounts/flash-auto/settings*`, logs `/api/discounts/flash-auto/logs` và run-now `/api/discounts/flash-auto/run`.
- `Endpoint đã kiểm/đã dùng`: triển khai theo yêu cầu `/api/v2/flashdeal/get_time_slot_id`, `/api/v2/flashdeal/add_flash_deal_item`, `/api/v2/flashdeal/update_flash_deal_item`, `/api/v2/flashdeal/delete_flash_deal_item`, `/api/v2/flashdeal/get_flash_deal_item` qua Shopee API client/guard live-write.
- `Shop API`: Shopee `chihuy1984`, `chihuy2309`, `phambich2312` được seed enabled và đọc token từ shop auth; production run mẫu `chihuy1984` có token, route chạy được tới Shopee nhưng endpoint trả `error_not_found`.
- `Shop không API/fallback`: Lazada `kinhdoanhonlinegiasoc` được seed disabled; không dùng Seller Center fallback, không gắn nhãn API Flash Sale cho Lazada trong phase này.
- `Readback production`: `POST https://huyvan-worker-api.nghiemchihuy.workers.dev/api/discounts/flash-auto/run` body `{"shop_id":"chihuy1984"}` trả `live_write_sent=false`, `verified=false`, `items_submitted=0`, `message=error_not_found`; `flash_auto_logs` ghi log tương ứng.
- `Deploy`: Worker API `huyvan-worker-api` `b1b99694-33ca-4891-98ef-7d82e950b582`; static UI `shophuyvan-analytics` `7c9d3798-e9ab-4206-ac08-7198e617d47f`; D1 migration `20260528_flash_auto.sql` đã chạy production.
- `UI production`: `pages/flash-auto.html` pass desktop `1440x900`, tablet `820x1180`, mobile `390x844`; 3 tab hoạt động, toggle lưu được, bấm `Chạy ngay` hiện toast `Lần thử 1/6 - đang gọi sàn...`.
- `Còn mở`: cần kiểm lại official path/quyền Flashdeal trên Shopee Open Platform vì path `/api/v2/flashdeal/*` đang trả `error_not_found`; chưa có live-write verified.
- `Hotfix UI routing`: sau phản hồi production vẫn thấy màn cũ, đã đổi `pages/promotions.html` thành Flash Sale tự động và giữ màn danh sách cũ ở `pages/promotions-list.html`; static deploy `f6338d5a-a71f-41fc-9f5b-bec2dfedff44`. Production check `pages/promotions.html` pass desktop/tablet/mobile, heading `Flash Sale tự động`, không còn panel cũ `Shopee Flash Sale`.
#### 2026-05-28 - Chat/CSKH realtime, push, Gemini AI

- Done local: Chat Worker routes/settings/AI/knowledge/push/realtime đã được nối trong `apps/chat-worker-api`; static Chat UI thêm `/settings.html`, PWA manifest/service worker, iPhone banner, WebSocket reconnect + polling fallback, cảnh báo từ khóa cấm realtime.
- Endpoint đã dùng: `/api/chat/settings`, `/api/chat/settings/stats`, `/api/chat/settings/export`, `/api/chat/ai/status`, `/api/chat/ai/test`, `/api/chat/ai/suggest`, `/api/chat/ai/knowledge`, `/api/chat/notifications/*`, `/api/chat/realtime/connect`, `/api/chat/webhook/:channel`, `/api/chat/sync`.
- Shopee/Lazada: Chat sync/gửi vẫn đi qua Chat Worker và bridge hiện có; webhook sẽ immediate sync khi có `shop_id`. Shopee gửi chủ động vẫn cần nội dung có order info khi hội thoại mới theo rule sàn.
- TikTok: chưa có endpoint Chat API chính thức trong hệ thống; tiếp tục `browser_helper` với interval cấu hình được.
- Blocker còn lại: cần deploy và production readback thật trên Cloudflare; push iPhone chỉ pass khi user mở bằng Safari từ Home Screen và quyền notification được cấp.
- Deploy/readback xong: Chat Worker `shophuyvan-chat-api` version `7af1b583-f3ca-4204-af47-95e55c23dd00`; static `shophuyvan-analytics` version `39d860d1-3103-47de-a699-94e2d2047870`; production API `/api/chat/ai/status` trả `active`, `/api/chat/settings/stats` trả đủ count, `/settings.html` và `pages/chat-cskh.html` pass desktop/tablet/mobile, không mojibake, không tràn ngang.
#### 2026-05-28 - Chat policy chặn SĐT/website

- Done local: Chat Core thêm detector bắt định dạng SĐT Việt Nam và website/domain; UI Chat gọi `POST /api/chat/policy/check` trước khi optimistic append; trang `/settings.html` preview dùng cùng route.
- Endpoint đã dùng: route nội bộ Chat Worker `/api/chat/policy/check`; không thêm endpoint Shopee/Lazada/TikTok mới, không đổi bridge marketplace.
- Shop có API: Shopee/Lazada vẫn gửi/sync qua Chat Worker + bridge hiện có, nhưng mọi outbound text bị kiểm policy trước khi gọi adapter.
- Shop không API: TikTok/manual/browser helper vẫn dùng luồng hiện có, bản nháp/gửi tay cũng bị UI policy check trước khi lưu/gửi.
- Test local pass: `npm --prefix apps/chat-worker-api test --if-present`, `node scripts/test-chat-ai-policy.mjs`, `node --check apps/fe/js/dashboard/chat/events.js`, settings inline script syntax check.
- Còn mở: deploy Chat Worker/static và production readback trên desktop/tablet/mobile.
##### 2026-05-28 - Product Core search tên dài cho Chat AI

- `Xong`: `/api/core/products/search` không còn nổ D1 `LIKE or GLOB pattern too complex` khi Chat AI gửi tên sản phẩm dài Lazada.
- `Xong`: Product search tách token an toàn và ưu tiên mã/SKU như `K75`, production trả `matched_product_core`, `search_needles=["K75"]`, kết quả SKU K75.
- `Readback`: Chat AI dry-run hội thoại Lazada `lazada_200166591213_200001352163_1_200166591213_2_103` có `product_context_count=5`, `core_context_warnings=[]`, `context_risk_flags=[]`, `auto_send=false` vì intent chưa rõ.
- `Deploy/verify`: Worker chính `204213c9-6b18-4b49-8c73-50712e17ec4c`; không deploy static UI/Chat Worker.
- `Endpoint`: không thêm endpoint marketplace mới; dùng route Core read-only. Không phát sinh `api_permission_missing`, `token_scope_missing`, `endpoint_not_available`.
##### 2026-05-28 - Zalo Chat local browser-helper vào Chat Core

- `Xong`: mở và rename 2 profile Zalo automation đúng tài khoản trong `E:\shophuyvan-python-automation\profiles\browser`: `Zalo_Shop_Huy_Van_0909128999` port `9241`, `Zalo_Nghiem_Chi_Huy_0848881111` port `9242`.
- `Xong`: `E:\tool zalo` bám profile mới, auto-send bật mặc định nhưng guard bỏ qua group/family/system/stranger/risk-sensitive; background sync tiếp tục chạy headful/CDP.
- `Endpoint`: đã dùng Chat Worker endpoint chuẩn `POST /api/chat/browser-helper/push` với `channel=zalo`, `connector=zalo_local_browser`, token `X-Helper-Token` đọc từ local config ngoài repo. Không thêm endpoint marketplace mới.
- `Shop có API`: Shopee/Lazada/TikTok capability không đổi; Zalo không được gắn nhãn official API trong lượt này.
- `Shop không API/fallback`: Zalo dùng local browser-helper vì chưa nối official Zalo chat API; không fake `sent` qua Chat Worker adapter.
- `Readback`: `http://127.0.0.1:8794/api/automation/slots` pass 2 slot ok, bridge configured; sync thật 2 account pass, `autoReplyCount=0` do chưa có khách đủ điều kiện cần trả lời.
- `Production API readback`: push thật từ Zalo Shop Huy Vân lưu 3 hội thoại / 26 tin vào Chat Core; `GET /api/chat/conversations?channel=zalo&shop_id=zalo_shop_huy_van_0909128999&limit=3` trả tiếng Việt đúng qua Node fetch, capability `browser_helper/manual_only`.
- `Deploy`: static `shophuyvan-analytics` version `21793972-66ab-4465-8d1c-209543a70f91`, chỉ upload `/pages/chat-cskh.html` và `/css/dashboard/chat.css`; không deploy Worker chính/Chat Worker.
- `UI verify`: production Chat/CSKH desktop/tablet/mobile `overflowX=false`, không console/http error; hội thoại Zalo `Kỹ Thuật Hoàng Nhân` hiện trong danh sách chung và badge Zalo có màu `rgb(0, 104, 255)`.
- `Local automation follow-up`: Zalo tool có port fallback (`8794` bận -> `8795`), batch startup chọn port trống (`8787` bận -> `8788`), cài đặt `automation.scanIntervalSeconds=30`, cửa sổ Zalo compact `520x760` ở `0,0` và `540,0`, Chrome ưu tiên trước Edge.
- `AI auto-send`: tích hợp qua local Zalo AI guard; trạng thái kiểm `aiRuntimeReady=true`, account AI enabled, `ZALO_AUTO_SEND_ENABLED=1`; không phát sinh gửi trong lượt kiểm vì không có tin khách mới đủ điều kiện.
##### 2026-05-28 - Zalo scan setting + history sync

- `Phạm vi`: Zalo social chat qua local browser helper; không thêm endpoint marketplace official mới.
- `Đã dùng`: `POST http://127.0.0.1:8794/api/shophuyvan-chat/sync-history`, `POST http://127.0.0.1:8794/api/shophuyvan-chat/send`, Chat Worker `/api/chat/browser-helper/push`.
- `Xong`: Settings tab `Kênh chat` có cấu hình `Quét Zalo tự động` và nút `Đồng bộ lịch sử Zalo`; Chat/CSKH sync bar có dòng Zalo và bấm Sync gọi helper local.
- `Readback`: helper `8794` chạy PID `23452`, 2 profile Zalo `ok=true`, `scanIntervalSeconds=30`, `autoSendEnabled=true`, `aiRuntimeReady=true`.
- `History sync`: hội thoại `Kỹ Thuật Hoàng Nhân / 8195779656939267821` sync 2 tin và push Chat Core ok; sync lặp sau fix dedupe trả `saved_messages=0`, `skipped_duplicates=2`.
- `Send test`: gửi `ok` đã thử thật nhưng Zalo Web trả `zalo_requires_friend` vì khách là người lạ/chưa kết bạn. Đây là blocker quyền hội thoại của Zalo, không phải thiếu route gửi.
- `Deploy/verify`: static `shophuyvan-analytics` version `bfa32e29-cc0c-497a-bcb4-c5a5ee71716c`; Settings và Chat/CSKH pass desktop/tablet/mobile `overflowX=false`, Settings hiện Zalo local helper + scan 30 giây + nút sync lịch sử, Chat composer Zalo bấm gửi `ok` trả lỗi đúng từ Zalo.
- `Shop có API`: Shopee/Lazada/TikTok không đổi endpoint/capability. `Shop social/no-API`: Zalo dùng browser-helper bridge, không gắn nhãn official API.
- `Thiếu quyền/không có endpoint`: không phát sinh token/scope missing; còn thiếu điều kiện gửi với hội thoại người lạ theo chính sách Zalo Web.

#### 2026-05-29 - Flash Auto UI polish

- Trạng thái: done (UI only).
- Shop có API: giữ nguyên luồng endpoint Flash Auto hiện có, không thêm endpoint mới.
- Shop không API: không đổi fallback.
- Tiếp theo: cần verify production desktop/tablet/mobile bằng profile `E:\codex-chrome-profiles\shophuyvan-test` khi môi trường browser automation sẵn sàng.

#### 2026-05-30 - Flash Auto batch: 1 cài đặt cho nhiều shop

- Trạng thái: done (code + deploy).
- Đã thêm endpoint:
  - `POST /api/discounts/flash-auto/settings/batch`: nhận `template + shop_ids[]`, upsert theo từng shop.
  - `POST /api/discounts/flash-auto/run/batch`: chạy song song từng shop, trả `results[] + summary`.
- Giữ tương thích:
  - Route cũ `settings` và `run` không đổi; khi UI chọn 1 shop sẽ fallback single-shop flow.
- UI `Khuyến mãi sàn > Flash Sale tự động`:
  - Thêm chọn nhiều shop (`Chọn áp dụng`, `Chọn tất cả`, `Giữ lại 1 shop đang sửa`).
  - Thêm `Lưu mẫu dùng chung` và `Chạy ngay cho shop đã chọn`.
  - Có bảng tổng hợp kết quả theo từng shop.
- Endpoint report:
  - Shop có API: chạy theo batch route mới.
  - Shop không API/không đủ quyền: phản ánh per-shop và tổng hợp `permission_denied` trong summary.
  - Không phát sinh `endpoint_not_available` mới.
- Verify kỹ thuật:
  - `node --check` pass cho `flash-auto-settings.js`, `flash-auto-run.js`, `flash-auto.js`.
  - Kích thước file vẫn dưới 30KB cho cụm FE đã sửa.
- Deploy:
  - Worker `huyvan-worker-api` version `f70be183-0519-4917-a421-35cb1432c919`.
  - Static `shophuyvan-analytics` version `c2287853-c238-401b-8b29-8031d95cbc3f`.
- Verify production:
  - Endpoint batch save pass sample 2 shop (`summary.total=2`, `summary.success=2`).
  - Endpoint batch run guard pass với payload rỗng (HTTP 400).
  - Static production đã lên cache-bust mới `flash-auto-20260530c`, trang `promotions.html` có nút `run-now` cho multi-shop.
- Còn mở:
  - Chưa verify click-flow thật desktop/tablet/mobile bằng browser automation trong phiên này do thiếu Playwright extension.
##### 2026-05-30 - Python automation tab/RAM guard for no-API TikTok + Shopee

- Scope: local Python automation runtime only (`E:\shophuyvan-python-automation`), no new marketplace endpoint wiring in Worker.
- Runtime change:
  - report runner now reuses one tab per feature key (`platform:shop:action_type`) and closes duplicate tabs for the same key.
  - chat browser helper now reuses existing tagged marketplace tab and closes duplicate tagged tabs.
  - radar auto chat sync now requests compact top window (`620x480`) to avoid covering operator workspace.
  - TikTok compact mode is locked during chat sync, so viewport no longer auto-expands to `1380x860` when running compact windows.
- API shop path unchanged:
  - shop API flows still go Open Platform/Worker API first.
  - no fallback policy change for API shops in this turn.
- Endpoint report:
  - checked: existing local helper `/chat-sync` + report worker runtime path.
  - used: same existing paths, no new endpoint added.
  - permission missing: none in this scope.
  - endpoint not available: none newly discovered.
- Verification in this turn:
  - `python -m py_compile` pass for edited runtime files.
  - live local helper run/readback done:
    - TikTok `0909128999`: `window_bounds=620x480`, `viewport.reason=compact_mode_locked`.
    - Shopee `khogiadungcona`: `window_bounds=620x480`.
  - tab count stayed stable after rerun:
    - TikTok CDP `9331`: `2->2` tabs.
    - Shopee CDP `9332`: `2->2` tabs.
  - note: still pending long-duration loop proof for full scheduler cycle.

##### 2026-05-31 - Zalo local browser-helper duplicate-content hotfix

- `Phạm vi`: Zalo social/no-API browser-helper; không thêm marketplace endpoint mới.
- `Đã dùng`: local `POST http://127.0.0.1:8794/api/shophuyvan-chat/sync-history`, Chat Worker `POST /api/chat/browser-helper/push`, production `GET /api/chat/conversations/:id/messages`.
- `Đã sửa`: local helper canonical hóa ngày, reconcile alias sai hướng/sai ngày theo DOM thật và compact payload; serialize thao tác theo từng Zalo account; scraper abort nếu active thread chưa khớp id/title; Chat Core read-model lọc alias legacy `zalo_local_browser`.
- `Verify profile 1`: `Kỹ Thuật Hoàng Nhân` DOM `2`, local `4 -> 2`, sync lặp `saved_messages=0`, `skipped_duplicates=2`, production read-model `2` Zalo rows + `1` internal draft.
- `Verify profile 2`: `Cậu Hoàng` DOM `15`, local `37 -> 15`, sync lặp `saved_messages=0`, `skipped_duplicates=15`, production read-model `15` rows đúng hướng và giờ.
- `Race verify`: chạy đồng thời 2 request sync-history `Cậu Hoàng`; cả hai đều `messages_synced=15`, `saved_messages=0`, `skipped_duplicates=15`. Helper PID `49548` giữ listener `8794` qua chu kỳ scheduler, 2 slot CDP `ok=true`.
- `Dirty-data cleanup`: snapshot trước xóa tại `E:\shophuyvan-runtime\verification\zalo-dedupe-20260531\d1-race-contamination-before-delete.json`; xóa đúng `2` D1 rows nhiễm chéo thread đã xác minh, SQL readback `remaining=0`. Không cleanup rộng alias legacy.
- `UI verify`: mở production Chat/CSKH thật bằng ShopHuyVan Chrome CDP `9333`; thread `Kỹ Thuật Hoàng Nhân` render `3` rows (`2` Zalo + `1` draft), thread `Cậu Hoàng` render đúng `15` rows. Screenshot `E:\shophuyvan-runtime\verification\zalo-dedupe-20260531\chat-cau-hoang-production-after-race-lock.png`.
- `Deploy`: Chat Worker riêng `shophuyvan-chat-api` version `7d11d783-edd8-4bf1-9ca6-8d58eb80eda6`; account xác nhận `39cf0fe9b3eda88bda53e369770cabeb`. Không deploy Worker chính/static.
- `Endpoint report`: không phát sinh `api_permission_missing`, `token_scope_missing`, `endpoint_not_available`; fallback Zalo tiếp tục là local browser-helper do chưa dùng official Zalo chat API.

##### 2026-05-31 - Zalo explicit-date alias cleanup + Chrome Local Network Access

- `Phạm vi`: Zalo social/no-API browser-helper; không thêm marketplace endpoint official mới.
- `Đã dùng`: local `POST http://127.0.0.1:8794/api/shophuyvan-chat/sync-history`, Chat Worker `POST /api/chat/browser-helper/push`, production Chat/CSKH UI.
- `Đã sửa`: fingerprint attachment ổn định; compact alias không phụ thuộc random id; ưu tiên dòng có ngày explicit và sender direction đúng; profile picker bỏ tab kích hoạt Zalo; frontend local helper có `targetAddressSpace: 'local'`.
- `Verify`: 2 Chrome profile Zalo thật CDP `9241/9242` đúng folder; thread `Đặng Kim Dũng / 1025381407093463190` còn đúng `2` tin theo thứ tự; sync lặp `saved_messages=0`, `skipped_duplicates=2`.
- `Dirty-data cleanup`: snapshot rồi xóa đúng `6` message alias cũ và `1` conversation alias rỗng của thread đã xác minh. Không cleanup rộng legacy alias.
- `Deploy`: Chat Worker riêng version `6e4636bc-a3bb-4763-ac6b-c9ff96041967`; static version `235eb070-6f07-4d40-9673-d691a490d6a9`.
- `Còn mở`: Chrome production cần operator cấp Local Network Access một lần rồi bấm lại Sync để chốt POST từ UI. Không phát sinh `api_permission_missing`, `token_scope_missing`, `endpoint_not_available`.

##### 2026-05-31 - Zalo Cậu Hoàng wrong-thread source fix

- `Phạm vi`: Zalo social/no-API browser-helper; không thêm marketplace endpoint official mới.
- `Đã dùng`: local helper `POST http://127.0.0.1:8794/api/shophuyvan-chat/sync-history`, Chat Worker `POST /api/chat/browser-helper/push`, production `GET /api/chat/conversations/:id/messages`, production Chat/CSKH UI.
- `Đã sửa`: helper chỉ push rows có cả ngày explicit và giờ visible; sync/send xác nhận active conversation id trước khi scrape/type/send; Chat Core dedupe platform id theo `channel + shop_id + platform_message_id`.
- `Verify Zalo thật`: CDP `9242` profile `Zalo_Nghiem_Chi_Huy_0848881111` mở thread `Cậu Hoàng`, DOM thật không có `STORE DETAILING`.
- `Dirty-data cleanup`: snapshot `E:\shophuyvan-runtime\zalo-tool\cau-hoang-d1-dirty-snapshot-20260531-123404.json`; xóa đúng `25` bad aliases, sau local store cleanup xóa thêm reinserted `STORE DETAILING` rows theo bounded passes `4 + 2`.
- `Readback`: exact sync `messages_synced=15`, `saved_messages=0`, `skipped_duplicates=15`; production API sau sync và sau một chu kỳ scheduler giữ `count=15`, `badHits=0`.
- `UI verify`: production Chat/CSKH qua ShopHuyVan Chrome CDP `9333` hiển thị `Cậu Hoàng`, `Đồng bộ ổn`, không còn `STORE DETAILING`, `date_unknown`, `time_unknown`, `_pos_`.
- `Deploy`: Chat Worker riêng `shophuyvan-chat-api` version `2fae05ce-a97e-4557-9547-28b10e86cea4`; không deploy Worker chính/static trong bước cuối này.
- `Endpoint report`: không phát sinh `api_permission_missing`, `token_scope_missing`, `endpoint_not_available`; fallback Zalo tiếp tục là local browser-helper do chưa dùng official Zalo chat API.

##### 2026-05-31 - Zalo local helper origin hardening

- `Phạm vi`: local Zalo browser-helper security hardening; không thêm marketplace endpoint official mới.
- `Đã dùng`: existing local helper routes `/api/shophuyvan-chat/sync-history`, `/api/shophuyvan-chat/send`, `/api/automation/slots`.
- `Đã sửa`: helper chỉ echo CORS cho ShopHuyVan production/pages.dev hoặc loopback; origin lạ bị `403 origin_not_allowed`; JSON body quá lớn bị `413 body_too_large`; server bind mặc định `127.0.0.1`.
- `Verify`: production origin preflight pass `204`; evil origin preflight fail `403` và không có private-network header; body `300KB` fail `413`.
- `Runtime`: helper restart PID `20284`, listen `127.0.0.1:8794`, `autoSendEnabled=true`, `aiRuntimeReady=true`, 2 slots `9241/9242` ok.
- `Readback`: after scheduler completion, `Cậu Hoàng` remains `count=15`, `badHits=0`.
- `Endpoint report`: no official Zalo API endpoint added; no `api_permission_missing`, `token_scope_missing`, `endpoint_not_available`.




##### 2026-05-31 - Video Center responsive split + homepage external link

- `Phạm vi`: UI-only (`library-management.css`, `analysis-upload.css`, `cards-search.css`, `dashboard_video.html`).
- `Endpoint đã kiểm`: không có endpoint mới cần kiểm, giữ nguyên endpoint hiện tại.
- `Endpoint đã dùng`: không đổi.
- `Thiếu quyền`: none (`api_permission_missing`/`token_scope_missing` không phát sinh).
- `Không có endpoint`: none (`endpoint_not_available` không phát sinh).
- `Deploy`: chưa deploy static trong lượt này.
- `Verify`: hook pass (`before-edit`, `after-edit`), production/browser 3 viewport còn mở do thiếu Playwright extension trong môi trường hiện tại.

##### 2026-05-31 - ADS sidebar quick links update

- `Phạm vi`: UI-only, file `apps/fe/pages/ads.html`.
- `Endpoint đã kiểm/đã dùng`: không đổi.
- `Thiếu quyền`: none.
- `Không có endpoint`: none.
- `Deploy`: chưa deploy.
- `Verify`: chưa verify production click-flow trong lượt này.

##### 2026-05-31 - Home quick access video shortcut

- `Phạm vi`: UI-only (`index.html`, `dashboard-home.js`).
- `Endpoint đã kiểm/đã dùng`: không đổi.
- `Thiếu quyền`: none.
- `Không có endpoint`: none.
- `Deploy`: pending static deploy.

##### 2026-05-31 - Video runtime fix deploy note

- `Phạm vi`: UI-only (`apps/fe/js/video/video-dashboard.js`).
- `Endpoint đã kiểm/đã dùng`: không đổi.
- `Thiếu quyền`: none.
- `Không có endpoint`: none.
- `Deploy`: pending static deploy.

##### 2026-05-31 - Video Dashboard redesign responsive

- `Phạm vi`: UI-only (video dashboard css/html + trend render data-label).
- `Endpoint đã kiểm/đã dùng`: không đổi.
- `Thiếu quyền`: none.
- `Không có endpoint`: none.
- `Deploy`: pending static deploy.

##### 2026-05-31 - Video UI cleanup: bỏ Shop/API + thu nhỏ video đóng gói

- `Phạm vi`: UI-only (`dashboard_video.html`, `multi-shop-state.js`, `cards-search.css`).
- `Endpoint đã kiểm`: không thêm endpoint mới.
- `Endpoint đã dùng`: không đổi.
- `Thiếu quyền`: none (`api_permission_missing`/`token_scope_missing` không phát sinh).
- `Không có endpoint`: none (`endpoint_not_available` không phát sinh).
- `Deploy`: pending static deploy.
- `Verify`: pending production click-flow 3 viewport sau deploy.

#### 2026-05-31 - Shopee Video queue run hotfix (subrequest limit)

- Scope xác minh endpoint: `upload/edit/delete/list/detail` Shopee Video.
- Kết luận: không thiếu endpoint trong scope; đã dùng đầy đủ:
  - `/api/v2/media/init_video_upload`
  - `/api/v2/media/upload_video_part`
  - `/api/v2/media/complete_video_upload`
  - `/api/v2/media/get_video_upload_result`
  - `/api/v2/video/edit_video_info`
  - `/api/v2/video/post_video`
  - `/api/v2/video/delete_video`
  - `/api/v2/video/get_video_list`
  - `/api/v2/video/get_video_detail`
- Hotfix production: giảm subrequest ở queue-run (`syncAfterPost=0`, `pollMaxRounds`, budget `maxExternalSubrequests`, chạy 1 job/lượt).
- Endpoint status: `used` (không có endpoint_not_available mới trong scope này).

##### 2026-05-31 19:50 - Non-API automation verification rerun (TikTok/Shopee)

- Checked endpoint behavior in production runtime for non-API shops:
  - GET /api/orders readback shows fresh source_updated_at for both targets.
- Queue recovery action for Shopee non-API runner:
  - Requeued lock-busy jobs via PATCH /api/jobs/{id}.
  - One requeued job (7634) already completed successfully.
- Endpoint status:
  - Used existing endpoints only (/api/jobs, /api/orders, local helper /report-run, /health).
  - No new endpoint introduced.

##### 2026-06-01 - Order push iPhone (Order Core -> Chat Push)

- Scope: order notification bridge only, no new marketplace Open Platform endpoint.
- Checked: existing Chat Worker push endpoint `POST /api/chat/notifications/test` and all Order sync/import callsites that invoke `notifyOrderSubscribers`.
- Used: Worker API now forwards order-change payload (`type=order`) to Chat Worker push endpoint.
- Permission/token missing: none observed in local verification (`api_permission_missing`/`token_scope_missing` not raised).
- Endpoint not available: none for this scope.
- Fallback: no Seller Center fallback used.
- Deploy: pending.
##### 2026-06-02 - Order push iPhone deploy + production readback

- Scope: Order push/OMS/Chat notification only; khong them endpoint marketplace moi.
- Code da deploy:
  - `apps/fe/js/modules/oms-notifications.js`: OMS page tu dang ky PushSubscription qua Chat Worker, co guard iPhone standalone/Home Screen, co targeted push test cho dung thiet bi hien tai.
  - `apps/fe/js/dashboard/chat/notifications.js`: chan iPhone Safari mode va hien ro loi test push khi dang ky nen khong pass.
  - `apps/fe/pages/oms-dashboard.html`: them manifest + apple web-app meta/icon de Home Screen app cua OMS du dieu kien push tren iPhone.
  - `apps/chat-worker-api/src/core/push-notification-core.js`: reject subscription thieu `p256dh/auth`, bo branch APNs header custom, normalize payload order/chat truoc khi gui.
  - `apps/chat-worker-api/src/routes/notifications.js`: route test/subscription dung payload normalize moi.
  - `apps/worker-api/src/routes/marketplace-chat/index.js`: order change bridge sang `POST /api/chat/notifications/test` tren Chat Worker.
- Deploy production:
  - Chat Worker `shophuyvan-chat-api`: `21ac05fa-e55b-4f47-965f-6e180f11958c`.
  - Worker chinh `huyvan-worker-api`: `ff4b0c8a-39dd-4b80-93e1-7ee93d914285`.
  - Static `shophuyvan-analytics`: `6d15c647-e43e-44ab-b2c8-34a598d4fc8c`.
- Production readback pass:
  - `GET https://shophuyvan-chat-api.zacha030596.workers.dev/api/chat/notifications/status` -> HTTP 200, `subscriptions=6`.
  - `POST https://shophuyvan-chat-api.zacha030596.workers.dev/api/chat/notifications/test` voi payload order smoke -> `sent=6`, `failed=0`.
  - `POST /api/chat/notifications/subscribe` voi subscription thieu key -> HTTP 400, `error_code=missing_push_keys`.
  - Static asset production da co marker moi: `CHAT_PUSH_API`, `requiresStandaloneIosPush`, `sendOmsPushTest`, `manifest.webmanifest`, `apple-mobile-web-app-capable`.
  - Route legacy tren Worker chinh van dung 410 cho `/api/chat/*`; push production di qua Chat Worker rieng.
- Browser verification production:
  - Da mo profile `E:\codex-chrome-profiles\shophuyvan-test` qua CDP `9333`.
  - Production OMS redirect ve `pages/login?next=...`; profile nay chua co session dang nhap hop le trong luot verify nen khong the click-flow sau login.
- Con mo / blocker that su:
  - Chua verify lock screen/banner/notification center tren iPhone vat ly trong Home Screen mode.
  - Chua trigger 1 order event that tren production de doc readback end-to-end tu OMS Core -> Worker chinh -> Chat Worker -> thiet bi.
  - Neu user dang test bang Safari tab thuong tren iPhone, push ngoai man hinh van khong hien; can Add to Home Screen va cap quyen Notification trong iOS Settings.
#### 2026-06-03 - Customer contact ingest từ Chat Core vào Customer Database

- Task: lưu tên/SĐT/địa chỉ khách xuất hiện trong hội thoại Shopee/Lazada/TikTok/Zalo/Facebook vào `Khách hàng sàn`.
- Endpoint marketplace chính thức: không thêm endpoint Shopee/Lazada/TikTok/Zalo/Facebook mới trong phase này.
- Internal endpoints đã dùng:
  - Worker chính: `POST /api/customers/marketplace/chat-ingest` để Customer Core upsert contact từ chat.
  - Chat Worker: `POST /api/chat/customer-contacts/backfill` để quét lại message cũ có tín hiệu liên hệ.
- Shop có API: giữ nguyên API/Open Platform hiện có; Chat chỉ gửi dữ liệu đã lưu trong Chat Core sang Customer Core.
- Shop không API/social: Zalo/Facebook/Shopee no-API/TikTok helper nếu message đã vào Chat Core thì có thể lưu contact lead; không gắn nhãn official API.
- Quyền/token: route ingest yêu cầu secret nội bộ; nếu production thiếu secret sẽ báo `customer_contact_bridge_secret_not_configured` hoặc forbidden, không ghi public.
- Fallback: không dùng Seller Center fallback cho task này.
- Trạng thái: deployed + production readback pass. Worker chính `f4c7a8a5-4967-40db-96db-04dcff731ed6`, Chat Worker `cb3687af-78d1-4a0b-a78e-029898baaa42`, FE static `15535d6e-d49f-4997-92ba-b51aaacb81d5`.
- Production backfill: Zalo `matched=4 forwarded=4 failed=0`, Shopee `matched=22 forwarded=22 failed=0`, Lazada `matched=1 forwarded=1 failed=0`, TikTok/Facebook batch kiểm chưa có message match.
- Production summary sau cleanup/backfill: `total=57`, `shopee_total=6`, `tiktok_total=48`, `lazada_total=1`, `zalo_total=2`, `facebook_total=0`, `with_phone=52`, `with_address=55`.
- Zalo scoped cleanup/readback: chỉ còn 2 contact hợp lệ theo conversation (`Thanh`, `Siêu Thị Điện Máy Thắng Hằng`); business broadcast/wrong-conversation helper rows đã bị lọc.

#### 2026-06-03 - Order push text tieng Viet cho OMS/iPhone

- Scope: order push va OMS notification text only; khong them endpoint marketplace moi.
- Endpoint da kiem:
  - Worker chinh callsite notifyOrderSubscribers() trong routes/api-sync/common/shop-auth.js, routes/api-sync/shopee/orders/sync.js, routes/orders/import-orders-v2.js.
  - Chat Worker push endpoint POST /api/chat/notifications/test.
  - Readback endpoint GET /api/orders/changes.
- Da dung:
  - Order Core field display_status_vi va status_label_vi cho text notification.
  - Fallback orderStatusLabel() trong apps/worker-api/src/core/orders/status-core.js khi row push chua mang read-model field.
- Permission/token missing: khong phat sinh api_permission_missing hoac token_scope_missing.
- Endpoint not available: khong phat sinh endpoint_not_available.
- Fallback: khong dung Seller Center fallback.
- Deploy:
  - Worker chinh huyvan-worker-api: fdc383b1-5b2b-4646-9807-b3164e3fe7bb.
  - Static shophuyvan-analytics: da3ed98b-157a-436d-97da-5c0b10a1348c.
- Verify:
  - Mock payload cho LOGISTICS_PACKAGED -> Đã đóng gói · shop phambich2312.
  - Production GET /api/orders/changes?limit=1 tra display_status_vi Unicode that.
  - Production push smoke voi payload co dau -> sent=6, failed=0.
- Con mo:
  - Chua verify iPhone vat ly sau khi trigger order event that.
##### 2026-06-04 - External Shopee full-product API

- Scope: expose prompt-ready Shopee product content/media through authenticated External API.
- Endpoints checked:
  - Shopee `GET /api/v2/product/get_item_list`
  - Shopee `GET /api/v2/product/get_item_base_info`
  - Shopee `GET /api/v2/product/get_model_list`
  - Shopee `GET /api/v2/product/get_item_extra_info`
- Endpoints used in code:
  - `GET /api/external/shopee/products/full`
  - `GET /api/external/shopee/products/full/:itemId`
- Shop API path:
  - Shopee API shops only: `chihuy1984`, `chihuy2309`, `phambich2312`
- Fallback:
  - none; no Seller Center/browser helper path for this endpoint
- Permission/token:
  - external caller uses `API_KEY_FOR_FACEBOOK_CRM`
  - Shopee token path reuses stored API shop credentials
- Status:
  - code_done
  - deploy_pending
---

## 2. Nguồn đã gộp: `marketplace-endpoint-master-checklist.md`

#### 2026-05-31 - Flash Sale cleanup/readback re-verify (Shopee chihuy1984)

- Endpoint đã kiểm trực tiếp: `/api/v2/shop_flash_sale/get_shop_flash_sale_list`, `/api/v2/shop_flash_sale/create_shop_flash_sale`, `/api/v2/shop_flash_sale/add_shop_flash_sale_items`, `/api/v2/shop_flash_sale/delete_shop_flash_sale`, `/api/v2/shop_flash_sale/get_shop_flash_sale_items`.
- Endpoint đã dùng thật trong lượt này:
  - `POST /api/discounts/flash-auto/run` (`force_submit=true`) -> live-write gửi lên Shopee thành công.
  - `POST /api/discounts/shopee/promotion-action` (`module=shop_flash_sale`, `action=delete`) để xóa chương trình lỗi.
  - `GET /api/discounts/flash-deal/items?shop=...&timeslot_id=...` để readback item theo từng slot.
- Kết quả xóa chương trình lỗi:
  - Local read-model ban đầu có `28` record upcoming `item_count=0`.
  - Xóa thật trên sàn thành công `2` ID; `26` ID trả `shop_flash_sale_not_exist` (không còn tồn tại trên sàn).
  - Đã cleanup cache local bằng `/api/discounts/promotion-cache/delete` (`confirm=DELETE_CACHE_ONLY`) cho toàn bộ stale IDs.
  - Sau cleanup local: còn `5` upcoming, `0` upcoming `item_count=0`.
- Readback live sau fix:
  - Sync trực tiếp từ Shopee (`/api/discounts/shopee/promotions/sync`) trả `status=ok`, upcoming live `5`, zero-item `0`.
  - Readback item thật của 5 chương trình upcoming đều >0 (2/2/6/7/8 item theo từng slot).
- Thiếu quyền/token: không phát sinh `api_permission_missing` hoặc `token_scope_missing` trong lượt verify này.
- Endpoint không có: Lazada Flash Sale family vẫn `endpoint_not_available` (không đổi).
#### 2026-05-31 - Cleanup flash sale lỗi 0 sản phẩm (Shopee)

- Evidence check: `get_shop_flash_sale_list` cho shop `chihuy1984` có nhiều record `enabled_item_count=0`.
- Cleanup action: gọi `delete_shop_flash_sale` cho toàn bộ record `type=1` + `enabled_item_count=0`.
- Result: `24/24` deleted, `0` failed.
- Post-check: type=1 còn 1 record, không còn record type=1 bị 0 item.
#### 2026-05-31 - Flash Sale no_items_added guard

- Added strict guard for Shopee add-items response:
  - Parse `response.failed_items` for `/api/v2/shop_flash_sale/add_shop_flash_sale_items`.
  - If accepted units = 0 -> return error `no_items_added` (no false success).
- Worker deploy: `9bf6f3a5-9705-405a-96ea-20e1e6b2f8e5`.
#### 2026-05-31 - Flash Sale endpoint/live-write checklist update

- Scope: Flash Sale auto run-now path (`/api/discounts/flash-auto/*`, `/api/discounts/flash-deal/*`).
- Endpoint checked (official):
  - Shopee: `get_time_slot_id`, `get_shop_flash_sale_list`, `create_shop_flash_sale`, `add_shop_flash_sale_items`, `update_shop_flash_sale_items`, `delete_shop_flash_sale_items`.
  - Lazada: không có public endpoint họ Flash Sale create/list/add/update/delete item -> `endpoint_not_available`.
- Endpoint used in code: Shopee `shop_flash_sale/*` (adapter ở `apps/worker-api/src/routes/discounts/flash-deal-endpoints.js`).
- Permission handling:
  - Route live-write thêm guard admin cho `POST /api/discounts/flash-deal/items/add`.
  - Nếu token/quyền thiếu phải map `api_permission_missing` hoặc `token_scope_missing`.
- Production verify:
  - `GET /api/discounts/flash-deal/timeslots?shop=chihuy1984`: đã từ `400 shop_flash_sale_param_error` -> `200` sau fix default `start_time/end_time`.
  - `POST /api/discounts/flash-auto/run` không auth: `403 admin_required` (đúng guard).
- Deploy Worker mới nhất: `e10ec7c9-1b21-4f04-8510-7473f1ec5af4`.
- Fallback: chưa dùng Seller Center fallback cho shop API.
#### 2026-05-30 - Flash Sale auto endpoint hotfix (deployed, partial-verified)

- Scope: Flash Sale auto run-now path `/api/discounts/flash-auto/*`.
- Endpoint checked: Shopee `shop_flash_sale` family (`get_time_slot_id`, `create_shop_flash_sale`, `add_shop_flash_sale_items`, `get_shop_flash_sale_items`).
- Endpoint used in code after patch: switched adapter in `apps/worker-api/src/routes/discounts/flash-deal-endpoints.js` from `flashdeal/*` to `shop_flash_sale/*`.
- Permission state: `partial_verified` (đã re-run production batch; chưa verify UI 3 viewport).
- Missing permission/token: nếu gặp sẽ map `api_permission_missing` hoặc `token_scope_missing` từ engine message.
- Fallback reason: chưa dùng Seller Center fallback; vẫn đi Open Platform endpoint trước.
- Readback production (`chihuy1984`): đã hết `error_not_found`; batch trả `prepared`, `timeslot_id=274064455839744`, `items_submitted=40`, message cho biết đã chuẩn bị danh sách và chưa tự submit.
- Deploy versions: Worker `b70fe800-7b2d-420b-a96e-b5e52a1ea5e3`; static `61a5c7c1-00b8-4575-9fe8-b09a58701e95`.
- Next: verify UI production desktop/tablet/mobile bằng profile `E:\codex-chrome-profiles\shophuyvan-test` và xác nhận luồng bật/tắt/run-now trên màn hình thật.
##### 2026-05-28 - Zalo/Facebook social policy + Zalo local send bridge

- `Phạm vi`: Social chat trong Chat/CSKH; không thêm endpoint marketplace official mới.
- `Đã dùng`: `POST http://127.0.0.1:8794/api/shophuyvan-chat/send`, Chat Worker `/api/chat/browser-helper/push`, `/api/chat/policy/check`.
- `Đã sửa`: Zalo browser-helper trong UI được gửi qua helper local thay vì lưu bản nháp; Zalo/Facebook không dùng restricted keyword policy của shop sàn.
- `Shop có API`: Shopee/Lazada/TikTok vẫn bị policy marketplace chặn từ khóa kéo khách ra ngoài sàn; gửi live giữ endpoint/capability hiện có.
- `Shop không API/social`: Zalo dùng local browser-helper bridge, source rõ là `browser_helper`; Facebook chỉ trạng thái social riêng, chưa live-write.
- `Thiếu quyền/không có endpoint`: không phát sinh lỗi quyền/token. Zalo official API chat chưa dùng; fallback local browser helper vì đã có profile đăng nhập và bridge token.
- `Deploy/verify`: Chat Worker `e2d8803c-b534-4581-bdd9-7fe7378365b4`; static `46b0e809-2c05-4c54-a615-03612feafce9`; Settings/Chat production pass desktop/tablet/mobile.

##### 2026-05-28 - Chat AI phase 2/3/4 auto-simple + learning controls

- `Phạm vi`: Chat Worker AI/Gemini + Chat/CSKH UI evidence; không thêm endpoint marketplace mới.
- `Đã dùng`: Chat Worker `/api/chat/ai/suggest`, `/api/chat/ai/status`, `/api/chat/ai/approve`, `/api/chat/ai/reject`; Worker Core read-only `GET /api/core/orders/:orderId`, `GET /api/core/orders/by-conversation/:conversationId`, `GET /api/core/products/by-sku/:sku`, `GET /api/core/products/search`.
- `Đã sửa`: `CHAT_AI_MODE=auto_simple`; chỉ auto-send câu hỏi đơn hàng/sản phẩm đơn giản khi context Core đủ và policy/capability pass. UI hiện `AI đã soạn từ dữ liệu đã kiểm`, nút `Duyệt học`/`Hủy học`.
- `Shop có API`: Shopee/Lazada vẫn gửi qua official API/bridge hiện có; auto-simple bị chặn nếu thiếu dữ liệu Core, có warning/risk, policy blocked, hoặc capability không live-send.
- `Shop không API`: dùng dữ liệu đã vào Warehouse/Core; không gắn nhãn API và không live-send nếu capability là manual/browser-helper/none.
- `Thiếu quyền/không có endpoint`: không phát sinh `api_permission_missing`, `token_scope_missing`, `endpoint_not_available`; warning Product Core search tên dài K75 đã xử lý ở Worker chính `204213c9-6b18-4b49-8c73-50712e17ec4c`.
- `Deploy/verify`: Chat Worker `62809e20-a2d0-4f1f-a407-2c4212eb6ca9`, static `59c78837-7637-4bda-8130-afa431ea3d59`; production API dry-run 3 hội thoại không auto-send do guard; UI desktop/tablet/mobile pass.

##### 2026-05-28 - Chat AI Context Builder Order/Product Core suggest-only

- `Phạm vi`: Chat Worker AI/Gemini context; không thêm endpoint marketplace mới và không live-send tự động trong phase này.
- `Đã dùng`: Chat Worker `/api/chat/ai/suggest`, `/api/chat/ai/status`; Worker Core read-only `GET /api/core/orders/:orderId`, `GET /api/core/orders/by-conversation/:conversationId`, `GET /api/core/products/by-sku/:sku`, `GET /api/core/products/search`.
- `Đã sửa`: Gemini prompt có context cấu trúc từ Chat Core + Order/Product Core, có warnings/risk flags, không đưa cost/raw payload. `CHAT_AI_MODE=suggest_only` ép `auto_send=false`, `policy_status=needs_review`.
- `Shop có API`: Shopee/Lazada đọc dữ liệu đã vào Core/snapshot qua Worker chính, gửi live vẫn bị giữ ở draft/suggest nếu policy chưa được duyệt phase sau.
- `Shop không API`: chỉ dùng dữ liệu đã nhập Warehouse/Core từ import/browser helper/manual; không gắn nhãn API và không dùng Seller Center fallback mới.
- `Thiếu quyền/không có endpoint`: không phát sinh `api_permission_missing`, `token_scope_missing`, `endpoint_not_available`; warning Product Core search tên dài K75 đã xử lý ở Worker chính `204213c9-6b18-4b49-8c73-50712e17ec4c`.
- `Deploy/verify`: Chat Worker `6021d457-6ab8-431a-9497-a057192f6fcc`; production dry-run hội thoại Lazada thật `order_count=1`, `product_count=3`, `auto_send=false`.

##### 2026-05-28 - Chat/AI Gemini key append fix

- `Phạm vi`: Chat Worker settings/AI + static Settings UI; không thêm endpoint sàn mới.
- `Đã dùng`: `GET /api/chat/ai/status`, `POST /api/chat/settings`; production readback `gemini_key_count=2`, `ai_status=active`.
- `Đã sửa`: `gemini_api_keys_input` là thao tác thêm key mới vào danh sách hiện có, không replace key cũ; `gemini_api_keys` chỉ dùng cho replace có chủ đích trong hệ thống/reset.
- `Shop có API`: Chat auto-send vẫn chỉ đi qua capability `official_api` hoặc `bridge`; thay đổi này chỉ ảnh hưởng kho key Gemini dùng để soạn/gợi ý AI.
- `Shop không API`: không gắn nhãn gửi API; không dùng Seller Center fallback cho việc lưu Gemini key.
- `Thiếu quyền/không có endpoint`: không phát sinh endpoint marketplace mới và không phát hiện thiếu quyền ở Chat settings/AI status.
- `Deploy/verify`: Chat Worker `fde42ef4-81ce-4c38-afdc-696a6563d956`, static `399e0247-08e2-4cf6-89e0-ad2b9e9bbdfa`; Settings production pass desktop/tablet/mobile.

##### 2026-05-28 - Chat/AI key count, học AI và auto-reply

- `Phạm vi`: Chat Worker riêng `shophuyvan-chat-api` + static Settings/Chat UI; không deploy Worker chính và không thêm endpoint marketplace live-write mới.
- `Đã dùng`: `GET /api/chat/ai/status`, `GET/POST/DELETE /api/chat/ai/knowledge`, `POST /api/chat/ai/approve`, `GET/POST /api/chat/settings`, `GET /api/chat/settings/stats`, cron Chat Worker `*/2 * * * *`.
- `Đã kiểm`: production trả `ai_status=active`, `gemini_key_count=1`, `allow_auto_send=true`, `auto_reply_minutes=5`; Knowledge Base tạo/xóa test entry thành công.
- `Shop có API`: auto-reply chỉ chạy khi conversation có `send_capability=official_api` hoặc `bridge`; Shopee/Lazada vẫn đi Chat Core/bridge hiện có.
- `Shop không API`: TikTok/manual/browser-helper không được gắn nhãn auto-send API; auto-reply bỏ qua nếu capability không live-send.
- `Thiếu quyền/không có endpoint`: không phát sinh endpoint sàn mới; nếu bridge thiếu quyền/token, Chat Core giữ lỗi capability hiện có và auto-reply không gửi.
- `Deploy/verify`: Chat Worker `c99b6b56-2f04-442a-8c51-61cf2cb2c8f8`, static `0c59ad14-b97f-4998-9cf2-28ceb2ac2784`; Settings production pass desktop/tablet/mobile, key count và learning count hiện đúng.

##### 2026-05-28 - Chat outbound policy chặn SĐT/domain

- `Phạm vi`: Chat Worker policy + static Chat/Settings UI; không thêm endpoint marketplace Shopee/Lazada/TikTok mới.
- `Đã dùng`: internal Chat Worker `/api/chat/policy/check` để preview và kiểm trước khi gửi; route gửi tin vẫn qua Chat Core/bridge hiện có sau khi policy cho phép.
- `Đã kiểm`: production API chặn `0909128999 shophuyvan.vn` với `blocked_terms=["định dạng số điện thoại","định dạng website"]`, không trả settings/secret; câu đơn hàng hợp lệ vẫn `allowed=true`.
- `Shop có API`: Shopee/Lazada vẫn gửi/sync qua official API/bridge hiện có, nhưng text bị chặn ở Chat Worker trước khi gọi adapter nếu chứa SĐT/domain.
- `Shop không API`: TikTok/manual/browser-helper vẫn draft/helper, cùng policy chặn trước khi lưu/gửi tay; không gắn nhãn đồng bộ API mới.
- `Thiếu quyền/không có endpoint`: không phát sinh `api_permission_missing`, `token_scope_missing`, `endpoint_not_available`.
- `Deploy/verify`: Chat Worker `d5d674e4-7d2b-46e4-9cd8-b0beab88a969`, static `95b003c3-efc4-4acb-adbf-cce91f8c6696`; `/settings` và `/pages/chat-cskh` production pass desktop/tablet/mobile, không tràn ngang, nhập `0909128999 shophuyvan.vn` không append tin.

##### 2026-05-28 - Trang chủ thêm lối tắt Cài đặt Chat

- `Phạm vi`: chỉ sửa static UI trang chủ, không thêm endpoint sàn mới.
- `Đã dùng`: link `/settings` dẫn tới trang cài đặt Chat/AI hiện có; không đổi Chat Worker route.
- `Đã kiểm`: production trang chủ có card `Cài đặt Chat`; bấm mở `/settings`, không tràn ngang desktop/tablet/mobile.
- `Shop có API`: Shopee/Lazada giữ luồng Chat Core/capability hiện tại, không dùng Seller Center fallback.
- `Shop không API`: TikTok/manual/browser-helper giữ fallback hiện tại, không gắn nhãn API mới.
- `Thiếu quyền/không có endpoint`: không phát sinh `api_permission_missing`, `token_scope_missing`, `endpoint_not_available`.
- `Deploy/verify`: static `shophuyvan-analytics` version `355b02f9-ee19-470e-a7cc-7e78af8a5e61`.

##### 2026-05-28 - Khuyến mãi sàn tab con Flash Sale tự động

- `Phạm vi`: static UI `Khuyến mãi sàn`; không thêm endpoint marketplace mới và không đổi backend Flash Auto.
- `Đã dùng`: trang cha `pages/promotions.html` gọi lại route hiện có `/api/discounts/flash-auto/settings/all`, `/api/discounts/flash-auto/settings`, `/api/discounts/flash-auto/run`, `/api/discounts/flash-auto/logs` và read-model khuyến mãi cũ cho các tab chương trình.
- `Đã kiểm`: production UI có tab con `Flash Sale tự động/Tổng quan/Shopee giảm giá/Voucher/Combo/Mua kèm/Lazada`; không còn layout Flash Auto độc lập trong menu `Khuyến mãi sàn`.
- `Shop có API`: Shopee `chihuy1984`, `chihuy2309`, `phambich2312` giữ Shopee Flashdeal qua Worker API; không dùng Seller Center fallback.
- `Shop không có Flash Auto`: Lazada `kinhdoanhonlinegiasoc` đang disabled cho Flash Auto, UI hiển thị tắt/chưa kết nối thay vì giả đồng bộ Flash Sale.
- `Thiếu quyền/không có endpoint`: không phát sinh mã mới trong lượt UI này; blocker cũ vẫn là Shopee Flashdeal production trả `error_not_found` khi lấy timeslot/run.
- `Deploy/verify`: static `shophuyvan-analytics` version `1103b251-13c0-4179-ada6-f98b54dacd3d`; desktop/tablet/mobile pass `overflowX=false`, tab con bấm được, toast run-now xuất hiện.

##### 2026-05-28 - ADS automation ROAS toàn chiến dịch và bật lại campaign

- `Phạm vi`: sửa Worker ADS automation settings/evaluation engine và static UI tab `Cài đặt`; không thêm endpoint marketplace mới, không gọi live-write thủ công.
- `Đã dùng`: `/api/ads/automation/settings` để readback/lưu setting tự động; Evaluation Engine dùng `roas_target`, `auto_resume_enabled`, `resume_roas_multiplier`, `resume_stock_multiplier`, `max_resume_per_day` khi đề xuất tăng ngân sách hoặc bật lại campaign.
- `Đã kiểm`: production settings trả `roas_target=20` map từ cấu hình cũ `good_roas=20`; UI production không còn panel thủ công, có ROAS mục tiêu toàn chiến dịch và toggle tự bật lại.
- `Shop có API`: Shopee `chihuy1984`, `chihuy2309`, `phambich2312` và Lazada `kinhdoanhonlinegiasoc@gmail.com` giữ luồng Open Platform/Worker API hiện có; không dùng Seller Center fallback.
- `Shop không API`: fallback/manual/browser-helper giữ nguyên; không gắn nhãn API mới.
- `Thiếu quyền/không có endpoint`: không phát sinh `api_permission_missing`, `token_scope_missing`, `endpoint_not_available`.
- `Deploy/verify`: Worker `661da300-3a63-4ff0-91c8-ea7ae1055c4c`, static `9ddf1c73-03b7-44f1-8a72-de13bd7ec7c8`; desktop/tablet/mobile pass `overflowX=false`.

##### 2026-05-28 - ADS redesign UI và xu hướng 7 ngày

- `Phạm vi`: chỉ sửa static UI ADS, không thêm endpoint marketplace mới, không đổi adapter live-write và không deploy Worker API.
- `Đã dùng`: Worker API hiện có `/api/ads/dashboard` cho dữ liệu dashboard và chart 7 ngày, `/api/ads/campaign-guard/overview`, `/api/ads/automation/logs`, `/api/ads/automation/last-run-summary` cho trạng thái/luật/log.
- `Đã kiểm`: production API `/api/ads/dashboard?from=2026-05-22&to=2026-05-28` trả đủ 7 ngày ADS thật; UI đã sửa để chart luôn gọi 7 ngày gần nhất riêng, không bị filter hôm nay làm còn 1 ngày.
- `Shop có API`: Shopee `chihuy1984`, `chihuy2309`, `phambich2312` và Lazada `kinhdoanhonlinegiasoc@gmail.com` giữ luồng ADS/Open Platform/Worker API hiện có; không dùng Seller Center fallback.
- `Shop không API`: không đổi fallback/manual/browser-helper; không gắn nhãn đồng bộ API mới.
- `Thiếu quyền/không có endpoint`: không phát sinh `api_permission_missing`, `token_scope_missing`, `endpoint_not_available`.
- `Deploy/verify`: static `shophuyvan-analytics` version `ba350301-eb6e-4003-bc95-d328c1668942`; production desktop/tablet/mobile pass, chart 7 ngày đủ dữ liệu, Top SKU không overlap.

##### 2026-05-28 - Chat/CSKH AI settings UI

- `Đã dùng`: Chat Worker `/api/chat/settings` cho lưu panel AI/Gemini/từ khóa/bộ nhớ; production readback `POST=204`, `GET=200` khi bấm `Lưu API Gemini`.
- `Không phát sinh endpoint marketplace mới`: không thêm Shopee/Lazada/TikTok endpoint trong lượt UI này.
- `Shop có API`: giữ Shopee/Lazada chat capability/bridge hiện tại, không dùng Seller Center fallback.
- `Shop không API`: giữ TikTok/manual/browser-helper draft/helper, không giả lập gửi API.
- `Thiếu quyền/không có endpoint`: không phát sinh `api_permission_missing`, `token_scope_missing`, `endpoint_not_available` mới.

##### 2026-05-27 - Chat/CSKH AI policy + notification switch

- `Đã xong`: Chat/CSKH có workspace `Cài đặt AI`, bộ nhớ kiến thức sàn, từ khóa hạn chế, lưu Gemini 1-5 key để xoay vòng và response settings không lộ raw key.
- `Đã dùng`: Chat Worker routes `/api/chat/settings`, `/api/chat/ai/test`, `/api/chat/ai/suggest`, `/api/chat/notifications/status|subscribe|unsubscribe|test`; gửi text vẫn qua Chat Worker và marketplace bridge hiện có.
- `Endpoint đã kiểm`: Shopee SellerChat `/api/v2/sellerchat/*`, Lazada IM `/im/*`, TikTok hiện không có official chat send trong hệ thống; policy/rule tham chiếu từ tài liệu chính thức Shopee/Lazada/TikTok, không thêm live-write marketplace endpoint mới.
- `Shop có API`: Shopee/Lazada tiếp tục gửi/sync qua official API/bridge khi capability cho phép; AI chỉ gợi ý/tự gửi khi backend policy không chặn và capability là `official_api` hoặc `bridge`.
- `Shop không API`: TikTok/manual/browser-helper vẫn chỉ draft/helper; không gắn nhãn API và không tự gửi nếu không có capability.
- `Thông báo`: Web Push server-side đã có subscription route + VAPID ở Chat Worker; desktop production bật được công tắc Notification, subscription API đã test save/unsubscribe. Thiết bị mobile thật cần bật switch trên chính trình duyệt/PWA để tạo subscription thật.
- `Deploy/verify`: Chat Worker `d415164a-a7ab-4d6b-ab9a-a5fa5e15ead8`, Static `5007da05-5d13-4f35-82f5-f19b652bf45e`; desktop/tablet/mobile pass, keyword `zalo` bị chặn trước khi gửi.

##### 2026-05-27 - ADS rule settings UI cleanup

- `Phạm vi`: chỉ chỉnh static UI tab `Luật tự động ADS` trong `apps/fe/css/ads/ads-page.css` và cache-bust `apps/fe/pages/ads.html`; Worker/API/Core không đổi.
- `Endpoint đã kiểm`: không phát sinh endpoint mới trong lượt giao diện này. Các route ADS/Open Platform hiện có giữ nguyên; không gọi Seller Center fallback cho shop có API.
- `Đã dùng`: static production `shophuyvan-analytics` version `75e2e11a-4b10-4372-9262-2ca4d1c37ff2`; UI vẫn render từ read-model/Core hiện có.
- `Thiếu quyền`: không phát sinh `api_permission_missing` hoặc `token_scope_missing`.
- `Không có endpoint`: không ghi `endpoint_not_available` vì không có yêu cầu endpoint mới.
- `Shop có API`: Shopee `chihuy1984`, `chihuy2309`, `phambich2312` và Lazada `kinhdoanhonlinegiasoc@gmail.com` không đổi luồng API/Worker/Core.
- `Shop không API`: không đổi fallback; không gắn nhãn đồng bộ API mới.
- `Production UI`: Chrome visible profile `E:\codex-chrome-profiles\shophuyvan-test` pass desktop `1366x900`, tablet `820x1180`, mobile `390x844` cho `Điều kiện đánh giá` và `Giới hạn an toàn`; không tràn ngang, không login wall, không console issue.

##### 2026-05-27 - Shopee Chat unread/read sync lock

- `Đã kiểm và dùng`: Shopee SellerChat `/api/v2/sellerchat/get_conversation_list`, `/api/v2/sellerchat/get_one_conversation`, `/api/v2/sellerchat/get_message` qua bridge API -> Chat Core -> UI.
- `Đã sửa`: message lịch sử bị trả lại khi polling không còn tăng `unread_count` hoặc làm lùi `last_message_text/last_message_at`; UI đợi hoàn tất Sync trước khi reload.
- `Read endpoint`: `/api/v2/sellerchat/read_conversation` đã được nối từ trước nhưng readback production từng trả `param_error`; trạng thái đọc đã xác nhận trong lượt này là Chat Core local read, không tuyên bố Shopee platform đã nhận read.
- `Dữ liệu production`: dọn `13` hội thoại đã có tin trả lời cuối từ shop nhưng badge cũ còn sót; sau Sync lặp lại không còn hội thoại answered nào hiện unread.
- `Deploy/production`: Chat Worker `565616af-7f81-4235-a97f-b11b101c97b4`, static `da275551-9137-4f5f-9dd3-691e58ef0df2`; `tien2612` pass Sync/reload desktop/tablet/mobile.

##### 2026-05-27 - TikTok Chat sender / product-card và OMS deep-link

- `TikTok no-API 0909128999`: dùng browser helper headful -> Chat Core; Chat Core chuẩn hóa sender shop/hệ thống trước khi UI render. Đã repair production `5` system + `4` shop preview rows sai loại.
- `TikTok Chat/Product Card`: chưa có endpoint/adapter gửi card trong hệ thống no-API; UI production dùng fallback an toàn: xác minh sản phẩm từ Product Core rồi chèn vào bản nháp gửi tay, không giả lập gửi thành công.
- `Shopee API chihuy1984`: OMS `Nhắn khách` dùng Order Core `/api/core/orders/:id/chat-target` và template `/chat-confirmation-template`, rồi mở Chat đúng `customer_id`; không dùng Seller Center fallback.
- `Xác nhận đơn`: đã dùng `draft_only`, chưa bật auto-send thật. Muốn live-send phải có trigger gửi được duyệt và readback theo capability `bridge/official_api`.
- `Production`: Worker chính `fa5432dd-dbf3-43f1-85ed-b66d5b5299e4`; Chat Worker `6674fe30-c103-491c-b25e-4db4cb4b5048`; static `13385bb2-98cb-4d91-bbcc-80036d722130`. Browser pass desktop/tablet/mobile và timeline OMS.

##### 2026-05-27 - Chat no-API scheduled sync + context readback

- `Shop có API`: Shopee `chihuy1984/chihuy2309/phambich2312` tiếp tục SellerChat Open Platform; Lazada `kinhdoanhonlinegiasoc@gmail.com` tiếp tục Lazada IM. Không chạy browser helper cho shop API.
- `Shop không API`: TikTok `0909128999` và Shopee `khogiadungcona` dùng browser helper/headful qua local helper `/chat-sync`, ghi Chat Core bằng `POST /api/chat/browser-helper/push`.
- `Endpoint đã dùng`: Chat Worker `/api/chat/browser-helper/push`, `/api/chat/conversations?q=...`; Worker Core `/api/core/orders/by-conversation/*`, `/api/logistics-watch/detail`.
- `Thiếu quyền`: không phát sinh `api_permission_missing` mới; Shopee no-API production trả `status=no_messages` là trạng thái thật của Seller Center, không fake dữ liệu.
- `Production`: Chat Worker `3e97ebc5-82e2-461b-afc7-ef15908c047f`, static `0cbec3a7-f90e-4891-8dce-242288ff74bc`; scheduler last chat `status=ok`, TikTok accepted `20`, Shopee no messages, errors `0`.
- `UI endpoint`: `https://shophuyvan-analytics.nghiemchihuy.workers.dev/pages/chat-cskh.html`; tìm `584128214410102531` hiển thị customer/order/product/tracking, desktop/tablet/mobile pass.

##### 2026-05-27 - TikTok Finance Lock ADS ngoài ví/PiShip

- [x] TikTok Seller Center finance/detail tiếp tục là source chuẩn cho doanh thu, phí sàn, thuế, SFR và settlement.
- [x] `ADS ngoài ví` và `PiShip` lấy từ Cost Setting khi Seller Center không trả dòng ngoài ví.
- [x] `ADS ngoài ví` và `PiShip` Cost Setting không nằm trong `Tổng khấu trừ`, `marketplace_fee_total`, `tax_total` hoặc settlement TikTok.
- [x] Regression lock cập nhật: `scripts/test-finance-taxonomy.mjs`, `scripts/test-tiktok-seller-center-finance.mjs`, `scripts/check-oms-core-regression-lock.mjs`.
- [x] Deploy Worker chính `huyvan-worker-api` version `25ae3ebb-f598-4637-8b22-d692aa6b5b39`; static UI không đổi vì chỉ sửa Core/read-model.
- [x] Kiểm OMS production đúng đơn `584211305752462759`: popup `Lợi nhuận` desktop/tablet/mobile hiển thị `ADS ngoài ví -5.500đ`, `PiShip -2.008đ`, `Lãi tạm tính 11.467đ`, không tràn ngang.

##### 2026-05-27 - Chat/CSKH order detail payment/timeline read-model

- `Hoàn tất code`: Chat/CSKH order panel render payment method, payment time, carrier, buyer note từ Order/Tracking Core; `Chi tiết` mở timeline từ `/api/logistics-watch/detail`.
- `Endpoint đã kiểm/dùng`: Shopee `/api/v2/order/get_order_detail` (`payment_method`, `pay_time`, `message_to_seller`), Shopee `/api/v2/logistics/get_tracking_info`; Lazada `/orders/get` (`payment_method`, `buyer_note/remarks`, payment time nếu có), Lazada `/logistic/order/trace`.
- `Thiếu quyền`: chưa phát sinh mới trong lượt này; nếu production token/tracking bị khóa sẽ trả `api_permission_missing` từ Core route, không ghi `endpoint_not_available`.
- `Fallback`: shop không API chỉ đọc dữ liệu manual/import/browser-helper đã vào Warehouse/Core; UI không dùng Seller Center fallback cho shop API và không tự suy luận payment/timeline.
- `Production pass`: Worker chính `9885bf85-0104-4ee3-a22e-57dd05fb88bd`, static `847f09bd-2b41-4ed4-81d0-c1643657e1ba`; Chat/CSKH production desktop/tablet/mobile pass với order `260525BY4BCTM7`, nút `Chi tiết` mở timeline vận chuyển thật.
- `Giới hạn dữ liệu`: sample COD `260525BY4BCTM7` chưa có `pay_time` từ Shopee, nên `payment_time` vẫn `Chưa có`; không coi là thiếu endpoint và không tự tạo thời gian giả.

##### 2026-05-27 - Lazada Chat IM paging/backfill

- `Đã dùng`: Lazada IM `/im/session/list`, `/im/session/get`, `/im/message/list`, `/im/message/send` qua Worker bridge chính thức; không dùng Seller Center/browser fallback cho shop API `200166591213 / kinhdoanhonlinegiasoc@gmail.com`.
- `Đã sửa`: `start_time` của Lazada IM được dùng như mốc kéo lùi từ hiện tại, không còn đặt mốc quá cũ làm mất tin gần đây. Bridge có session pagination, target conversation backfill, message paging cho hội thoại đang mở, retry `ApiCallLimit`.
- `Readback production`: target `S***y` kéo `9` tin; shop sync `limit=20` kéo `20` hội thoại, `98` tin, lưu `54` tin mới ở lượt đầu; conversation list có ngày `2026-05-26`, `2026-05-25`, `2026-05-24`, `2026-05-22`.
- `Thiếu quyền`: chưa thấy `api_permission_missing`/`token_scope_missing` mới. Tên khách còn mask là dữ liệu Lazada trả về, không tự bịa plaintext.

##### 2026-05-27 - OMS order detail evidence: shipping timeline / payment method / customer note

- `Shopee đã kiểm`: `/api/v2/order/get_order_detail` có `payment_method`, `payment_info`, `message_to_seller` trong response; `/api/v2/logistics/get_tracking_info` có `tracking_info[]`; `/api/v2/logistics/get_tracking_number` dùng khi thiếu mã vận đơn; `/api/v2/payment/get_payment_method_list` chỉ là danh mục phương thức thanh toán theo vùng; `/api/v2/payment/get_escrow_detail` là nguồn phí/settlement.
- `Shopee đã dùng`: order detail -> `orders_v2.payment_method/customer_note`; tracking info -> `order_tracking_core`; không thêm Seller Center fallback cho các shop API `chihuy1984`, `chihuy2309`, `phambich2312`.
- `Lazada đã kiểm`: `/orders/get` có `payment_method`, `buyer_note`, `remarks`; `/order/items/get` có package/tracking/item evidence; `/logistic/order/trace` dùng tham số chính thức `ofcPackageIdList` và trả timeline trong `package_detail_info_list[].logistic_detail_info_list[]`; `/finance/transaction/details/get` là nguồn settlement/fee.
- `Lazada đã dùng`: `/orders/get` -> `orders_v2.payment_method/customer_note`; `/order/items/get` + `/logistic/order/trace` -> `order_tracking_core`; shop API `kinhdoanhonlinegiasoc@gmail.com` không dùng browser fallback.
- `Core/UI`: OMS drawer đọc `/api/logistics-watch/detail` và render `Thanh toán`, `Ghi chú khách`, timeline từ read-model; UI không tự gọi Open Platform và không hiển thị raw endpoint/debug cho người vận hành.
- `Trạng thái`: production pass. Worker chính deploy `443ee7b7-cc4b-450b-abec-7af12bdc973c`; static UI deploy `392fb66d-7022-489d-995a-b3517b3bf62d`. Shopee sample `260526E7Q5NGSJ` readback timeline/payment OK; Lazada sample `528922543424254` readback trace/payment OK. Nếu production token/quyền trả lỗi ở đơn khác sẽ ghi `api_permission_missing` hoặc `token_scope_missing`, không ghi `endpoint_not_available`.

##### 2026-05-27 - Lazada Chat IM order/product endpoint pass

- `Đã kiểm trực tiếp`: Lazada Open Platform IM doc xác nhận `/im/session/list`, `/im/session/get`, `/im/message/list`, `/im/message/send`; `SendMessage` có `template_id=10006` item message, `10007` order message, `10008` voucher message. Lazada Order guide xác nhận dùng `GetOrder/GetOrderItems`; Product guide/API reference xác nhận `/products/get` và `item_id/skus/images`.
- `Đã dùng`: Worker bridge Lazada `/im/session/list`, `/im/session/get`, `/im/message/list`, `/im/message/send`; Chat UI đọc Order Core `/api/core/orders/by-conversation` và Product Core `/api/core/products/search`.
- `Đã sửa`: parse Lazada IM `content` nhiều lớp JSON, không lưu raw `{"txt":...}`; bóc `imgUrl/itemId/orderId`, lưu ảnh attachment, lưu item message vào Product Knowledge Core để panel Sản phẩm có tên/ảnh/SKU/giá.
- `Shop có API`: Lazada `kinhdoanhonlinegiasoc@gmail.com / 200166591213` chạy Open Platform/bridge -> Chat Core + Product Knowledge Core; không dùng browser automation.
- `Shop không API`: vẫn manual/import/browser helper riêng, không gắn nhãn API.
- `Production`: Worker chính `70330a62-5b90-495a-b61d-643ca28853c2`; Chat Worker `6705efbb-9021-4dc7-a65f-1cd76fda59cb`; FE static `d29155bb-59b7-4d00-bc39-cee47dfa6fe4`.
- `Readback`: sync Lazada kéo `20` hội thoại, `65` tin; target `200006334685` có `customer_name=S***y`, text sạch, 2 ảnh, product `3071608306` vào Product Core, dry-run item card dùng `template_id=10006`, order card dùng `template_id=10007`.

##### 2026-05-26 - Chat Core Duoke-style order/product/read UI follow-up

- `Đã dùng`: Chat Worker `POST /api/chat/conversations/:id/read`; Worker bridge `POST /api/internal/chat-bridge/shopee/conversations/read`; Shopee SellerChat `/api/v2/sellerchat/read_conversation`; Order Core `/api/core/orders/by-conversation`; Product Core `/api/core/products/search`.
- `Đã kiểm`: Open Platform/reference và package wrapper xác nhận `read_conversation` cần `conversation_id` + `last_read_message_id`; production thử string id, field variants, raw JSON number64 vẫn trả `param_error`.
- `Shop có API`: tiếp tục đi Open Platform/bridge, cập nhật Chat Core D1; không dùng browser helper/Seller Center fallback cho read-state.
- `Shop không API`: vẫn `manual_import/browser_helper`, không gắn nhãn API.
- `UI/Core`: pass production desktop/tablet/mobile cho order card, product card, AI composer, close detail, read/unread display; còn thiếu platform readback Shopee.

##### 2026-05-26 - Shopee Chat order/product/image context fix

- `Đã tra trực tiếp`: Shopee Open Platform FAQ Customer Service App Type xác nhận SellerChat endpoints `get_conversation_list`, `get_message`, `get_one_conversation`, `send_message`, `read_conversation`, `upload_image`, `webchat_push`; Push doc `webchat_push` xác nhận payload message có `image`, `item`, `source_content/order_sn`. Cùng FAQ liệt kê Product API `get_item_list`, `get_item_base_info`, `get_item_extra_info`, `get_model_list` và Order API `get_order_list`, `get_order_detail`.
- `Đã dùng`: Shopee SellerChat bridge tiếp tục dùng `get_conversation_list`, `get_one_conversation`, `get_message`; Chat UI dùng Core endpoint `/api/core/orders/by-conversation` và `/api/core/products/search` để render đơn/sản phẩm/ảnh từ Warehouse/Core read-model.
- `Đã sửa`: message normalize lưu `order_id/order_sn/product_ids`; UI render card đơn trong từng message và ảnh/video/file thật từ attachment; conversation dài dùng flex layout để `messageThread` cuộn còn ô chat luôn nằm trong viewport.
- `Shop có API`: Shopee `170044686/chihuy1984` chạy Open Platform/bridge -> Chat Core D1 -> Order/Product Core read-model -> UI. Không dùng Seller Center/browser fallback cho shop API.
- `Shop không API`: giữ `manual_import/browser_helper` riêng, không gắn nhãn API nếu chưa có token/quyền.
- `Deploy`: Worker chính `huyvan-worker-api` version `624584d2-ae6e-470b-9cc7-b781b94f98f7`; Static `shophuyvan-analytics` version `85104fd5-2abf-45d2-9c74-b76ef6a33cd2`.
- `Production readback`: sync shop `170044686` đọc `45` hội thoại và `138` tin; message `[Đơn hàng] 260526EBHR5T4A` có `order_id`; Core trả `Đã giao · 47.500đ`; attachment ảnh render thật trên UI.
- `Production UI`: mobile/tablet/desktop pass, không tràn ngang, không HTTP/console error, ô chat hiển thị được ở hội thoại dài.

##### 2026-05-26 - Shopee Chat current conversation list endpoint fix

- `Đã tra trực tiếp`: Shopee Open Platform website/API doc endpoint; FAQ Customer Service App Type xác nhận SellerChat endpoints tồn tại: `get_conversation_list`, `get_message`, `get_one_conversation`, `send_message`, `read_conversation`, `upload_image`, `webchat_push`. Chi tiết `/doc/api` hiện khóa bởi login/quyền `error_auth`, không ghi `endpoint_not_available`.
- `Đã dùng`: `/api/v2/sellerchat/get_conversation_list` với `direction=older&type=all`, `/api/v2/sellerchat/get_message`, `/api/v2/sellerchat/get_one_conversation`, read-only diagnostic `/api/v2/push/get_lost_push_message`.
- `Đã sửa`: bridge trước đó dùng `direction=latest&type=all` nên Shopee trả list cũ năm 2024. Probe production chứng minh `direction=older&type=all` khớp Seller Center hiện tại và thấy các khách `kalot4991`, `tdminh82`, `phamdathao273`, `anhvunhi1995`, `tiendatfarm`, `quochuy190195`, `tien193200`, `shop24_7`, `thuthai984`, `ri.decor`.
- `Shop có API`: Shopee `170044686/chihuy1984` đi Open Platform/bridge, lưu Chat Core D1; không dùng Seller Center/browser fallback.
- `Shop không API`: browser-helper/manual vẫn là luồng riêng; đã bổ sung lưu `customer_name` cho helper để không hiển thị mã nếu helper có tên thật.
- `Deploy`: Worker chính `77fa391a-2613-4130-b918-730382eb4fc7`; Chat Worker `0caf8953-945d-4f56-bc23-7e55fb64d8b8`.
- `Readback`: production sync `170044686` kéo `45` hội thoại, đọc `138` tin; UI production mobile/tablet/desktop hiển thị `kalot4991 | GIA DỤNG HUY VÂN`, `phamdathao273`, `anhvunhi1995`, `tiendatfarm`, không HTTP/console error.

##### 2026-05-26 - Chat Core Shopee lost-push/paging readback

- `Đã dùng`: Shopee SellerChat `/api/v2/sellerchat/get_conversation_list`, `/api/v2/sellerchat/get_one_conversation`, `/api/v2/sellerchat/get_message`.
- `Đã kiểm thêm`: Shopee Push `/api/v2/push/get_lost_push_message` ở chế độ read-only; không gọi `/api/v2/push/confirm_consumed_lost_push_message` để tránh consume queue khi chưa cần.
- `Đã sửa`: Worker bridge thêm paging/dedupe cho `get_message`, thêm lost-push merge, và sửa `/api/webhooks/events` bị crash do thiếu helper `ensureColumn`.
- `Shop có API`: Shopee `170044686` chạy Open Platform/bridge, lưu Chat Core D1; không chuyển sang Seller Center fallback.
- `Readback`: target `296431470344582725 / 69018330` có `customer_name=tdminh82`, `shop_display_name=GIA DỤNG HUY VÂN`, `sync_health=ok`, không còn HTTP 501/503.
- `Còn mở`: target chỉ có 8 tin unique ngày `2026-05-16`, `2026-05-18`, `2026-05-26`; không có `2026-05-22..2026-05-25` trong `get_message`, lost-push, hoặc webhook recent. `webchat_push` gần nhất ghi nhận `2026-05-06 14:05:21`.
- `Deploy`: Worker chính `a01e7e9a-4bc2-4977-8bd8-e1dd1cf3c137`; Chat Worker `c95493cf-8836-42bf-81ac-8ab9b135a335`; static UI không đổi.

##### 2026-05-26 - Chat Core Shopee `get_one_conversation` + tên khách thật

- `Đã dùng`: Shopee SellerChat `/api/v2/sellerchat/get_conversation_list`, `/api/v2/sellerchat/get_one_conversation`, `/api/v2/sellerchat/get_message`.
- `Đã sửa`: bridge ưu tiên tên khách từ field chính thức `to_name/buyer_name`; production conversation `296431470344582725` readback `customer_id=69018330`, `customer_name=tdminh82`, `shop_display_name=GIA DỤNG HUY VÂN`, `last_message_text=DẠ`.
- `Shop có API`: Shopee `170044686` và các shop API tiếp tục đi polling API/bridge, lưu Chat Core D1; không chạy Seller Center fallback.
- `Giới hạn vận hành`: batch sync giới hạn an toàn để không vượt subrequest Cloudflare; topbar production đã quét 4 shop, 181 hội thoại, đọc 398 tin, lưu 0 tin mới, không console/http error.
- `Còn mở`: đúng conversation `296431470344582725` chỉ trả message ngày `2026-05-16`, `2026-05-18`, `2026-05-26`; chưa thấy message `2026-05-22..2026-05-25` trong `get_message`. Cần kiểm tiếp webhook/lost-push/cursor nếu Seller Center chứng minh có tin cùng conversation.
- `Deploy`: Worker chính `9f3997fc-48a0-4d96-b98e-df0dcfee59a0`; Chat Worker `95ce6a84-dca8-4a61-8fc9-219dddc085e3`.

##### 2026-05-26 - Chat Core Shopee sync target + multi-shop

- `Đã dùng`: Shopee SellerChat official bridge `POST /api/chat/sync` -> Worker API bridge -> `/api/v2/sellerchat/get_conversation_list` + `/api/v2/sellerchat/get_message`.
- `Đã sửa`: target sync theo `platform_conversation_id` Shopee thật; không còn bỏ qua active conversation khi hội thoại không nằm trong batch list.
- `Đã sửa UI`: topbar `Sync ngay` quét từng shop API trong kênh đang mở; active thread diagnostic vẫn sync riêng hội thoại.
- `Shop có API`: Shopee `166563639`, `170044686`, `178449745` dùng polling API/bridge, lưu vào Chat Core D1 và UI đọc read-model.
- `Shop không API`: `khogiadungcona` vẫn `manual_import/shop_api_not_configured`, không dùng Seller Center fallback.
- `Production`: Worker `huyvan-worker-api` version `00f9cb9d-3275-4590-b13b-32395ab2a63a`; Chat Worker `shophuyvan-chat-api` version `397b332d-83c8-492f-8aed-d12ffc10ab06`; Static `shophuyvan-analytics` version `63bb113c-aa79-4508-8c4d-94aa439f243f`.
- `Readback`: conversation `69018330 / 296431470344582725` target pulled `8` messages, saved `4`, `sync_health=ok`, không còn `HTTP 501/503`. SellerChat/Core chưa trả messages `2026-05-22` đến `2026-05-25` trong đúng conversation này.
- `Còn mở`: cần bổ sung schema/cursor hoặc webhook `webchat_push` nếu SellerChat list/message tiếp tục trả conversation mới nhưng không trả nội dung message.

##### 2026-05-26 - Chat Core Shopee sync/realtime UI

- `Follow-up production`: sửa stale error badge `Shopee bridge sync HTTP 503` trên conversation `172077`. Sau shop-level sync thành công, Chat Core clear lỗi cũ cho các conversation cùng `channel + shop_id`; production readback row này đã về `sync_health=ok`.
- `Deploy follow-up`: Chat Worker `shophuyvan-chat-api` version `1ef3e6a2-b94e-4cc3-b583-8f21659e7e14`.

- `Đã dùng`: Shopee SellerChat qua bridge chính thức `POST /api/chat/sync` -> Worker API bridge -> `/api/v2/sellerchat/get_conversation_list` và `/api/v2/sellerchat/get_message`; Chat UI production `https://shophuyvan-analytics.nghiemchihuy.workers.dev/pages/chat-cskh.html`.
- `Shop có API`: Shopee API shop id `166563639`, `170044686`, `178449745` sync bằng polling API/bridge, lưu Chat Core D1 và UI chỉ đọc lại read-model. Production probe `166563639` kéo 50 hội thoại, đọc 147 tin, lưu mới 4 tin trong lần kiểm force history.
- `Shop không API`: Shopee `khogiadungcona` giữ `manual_import`; sync trả `200/manual_required` với `shop_api_not_configured`, không dùng Seller Center fallback khi chưa có token/API shop id.
- `Endpoint thiếu quyền`: chưa phát hiện thiếu quyền mới trong lượt này. Nếu bridge/SellerChat trả permission/token lỗi, Chat Core ghi `api_permission_missing` hoặc `token_scope_missing`, không đổi sang helper cho shop có API.
- `Production`: Chat Worker `shophuyvan-chat-api` version `5443eb15-ed1e-4876-a07e-00326b7c65be`; static `shophuyvan-analytics` version `1dc584e3-12e0-4861-8a1f-01c09b725095`.
- `Đã kiểm production`: Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`, click `Shopee -> Sync` trả `POST /api/chat/sync` status `200`, không `HTTP 501`, không abort/CORS; UI hiển thị tên shop `GIA DỤNG HUY VÂN` từ Shop Core/read-model. Responsive desktop/tablet/mobile pass.

##### 2026-05-26 - Khuyến mãi sàn UI mới theo Promotion Core

- `Đã xong`: giao diện Khuyến mãi sàn đã bỏ UI/IIFE cũ và chuyển sang module mới đọc Promotion Core/read-model; không phát sinh nguồn dữ liệu thứ hai và không xoá dữ liệu lịch sử Core.
- `Shop có API`: Shopee `chihuy1984`, `chihuy2309`, `phambich2312` tiếp tục dùng Promotion Core/Open Platform thông qua Worker API; Lazada `kinhdoanhonlinegiasoc@gmail.com` tiếp tục hiển thị module Lazada theo read-model/capability, chưa fake live-write nếu thiếu adapter/readback.
- `Shop không API`: không dùng Seller Center fallback trong lượt UI này; picker Flash Sale chỉ lấy ứng viên SKU từ Promotion Core đã đồng bộ, không tự tạo dữ liệu sàn.
- `Endpoint đã dùng`: `GET /api/discounts/core`, `GET /api/discounts/promotion-module-read-model`, `GET/POST /api/discounts/automation/settings`, `POST /api/discounts/automation/run-now`, `POST /api/discounts/cleanup/action`, `GET /api/discounts/promotion-sku-detail`.
- `Endpoint live-write`: không thêm endpoint mới. Các route write hiện có vẫn yêu cầu `execute:true`, capability, mapping shop/item/model/SKU/promotion_id, action log và readback verified trước khi UI báo thành công.
- `Production`: static `shophuyvan-analytics` version `30de78d2-d9cc-4949-8dd0-11f453465446`; Chrome profile `E:\codex-chrome-profiles\shophuyvan-test` đã kiểm 8 module, Flash Sale picker/lưu/readback, cleanup và responsive desktop/tablet/mobile.
- `Còn mở`: chưa kết luận live-write đủ 8 module; Lazada Voucher/Freeship/Flexicombo vẫn chỉ hiện action khi capability/readback cho phép. Nếu thiếu quyền/token sẽ ghi `token_scope_missing`/`api_permission_missing`, không fallback Seller Center khi shop có API.

##### 2026-05-26 - Chỉnh Flash Sale/Cleanup theo phản hồi vận hành

- Khuyến mãi sàn không còn chip/tab riêng `Shopee Flash Sale tự động`; luật tự động được gộp vào đúng module `Shopee Flash Sale` hiện có để tránh trùng luồng và tránh code/caller thừa.
- Switch ADS/Flash Sale đổi sang công tắc 96x40 có chữ Bật/Tắt rõ, trạng thái bật màu xanh, tắt màu xám, disabled nhìn rõ.
- Dọn chương trình cũ đã nối route `POST /api/discounts/cleanup/action`: Shopee Discount/Voucher/Bundle/Add-On/Shop Flash Sale dùng endpoint delete/end chính thức qua Core action hiện có; Lazada Voucher/Freeshipping/Flexicombo dùng endpoint deactivate chính thức. Backend luôn trả `local_delete=false` và chỉ coi thành công khi readback từ sàn khớp.
- Endpoint đã đối chiếu từ Open Platform/local raw docs: Shopee `delete_shop_flash_sale`, `delete_shop_flash_sale_items`, `delete_bundle_deal`, `delete_bundle_deal_item`, `delete_add_on_deal`, `delete_add_on_deal_main_item`, `delete_add_on_deal_sub_item`, `delete_voucher`, `end_voucher`, Discount delete/end; Lazada `/promotion/voucher/deactivate`, `/promotion/voucher/product/sku/remove`, `/promotion/freeshipping/deactivate`, `/promotion/freeshipping/product/sku/remove`, `/promotion/flexicombo/deactivate`, `/promotion/flexicombo/products/delete`.
- Test local đã pass: `node --check` cho Promotions UI/Discount route/Promotion Core, `node scripts/test-ads-operations-ui.mjs`, `node scripts/test-ui-design-system-guard.mjs`, `npm --prefix apps/fe run lint --if-present`, `npm --prefix apps/fe run build --if-present`, `npm --prefix apps/worker-api test --if-present`, `git diff --check` chỉ còn cảnh báo CRLF sẵn.
- Đã deploy production: Worker `huyvan-worker-api` version `0e5d80af-67b7-4142-bb8c-b456cc03a9f5`; Static `shophuyvan-analytics` version `d428d217-7656-4842-b012-881d2f0e73cf`; Cloudflare account `efe50fab1dd644088d681fb14a4838ae`.
- Kiểm production bằng Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`: ADS chỉ còn 4 tab, không còn `Đồng bộ dữ liệu`/`Cài đặt`; mở `Luật tự động ADS`, thêm khung giờ, switch mới hiển thị Bật/Tắt rõ; Khuyến mãi chỉ còn 1 chip `Shopee Flash Sale`, trong module có `Luật tự động Flash Sale`, không còn chip `Shopee Flash Sale tự động`; Dọn chương trình cũ hiện nút `Kết thúc trên sàn`/`Xóa trên sàn` theo endpoint, route dry-run trả endpoint `/api/v2/shop_flash_sale/delete_shop_flash_sale`, `local_delete=false`. Live-write sample với Flash Sale đã kết thúc `144639596756993` trả Shopee `shop_flash_sale_param_error`; đối chiếu raw doc `delete_shop_flash_sale` thấy rule chính thức `cannot delete ongoing and expired shop flash sale`, nên backend/UI đã chặn bằng `endpoint_not_supported_for_expired_flash_sale` và chỉ cho ẩn khỏi danh sách đang hoạt động, không xoá local giả.
- Responsive production đã kiểm desktop `1366x900`, tablet `820x1180`, mobile `390x844`, không tràn ngang. Evidence: `tmp-verification/ads-promo-final-check.json`, `tmp-verification/ads-promo-final-focused-check.json`, screenshots `ads-final-*.png`, `promo-final-*.png`.

##### 2026-05-26 - ADS automation cron/live-write executor

- `Shopee ADS`: automation executor dùng endpoint chính thức `/api/v2/ads/edit_manual_product_ads` cho manual product ads và `/api/v2/ads/edit_auto_product_ads` cho auto product ads; readback bắt buộc qua `get_product_level_campaign_setting_info`. Trạng thái pass chỉ được ghi khi readback khớp budget/status sau ghi.
- `Shopee ADS capability`: action automation map vào capability `change_budget`, `pause`, `resume`; nếu `ads_write_capabilities.allowed=false` hoặc thiếu mapping campaign/shop thì ghi `capability_blocked`, không gửi API.
- `Lazada ADS`: lượt này chưa mở executor live-write tự động; log automation ghi `platform_not_supported_yet`, không fake thành công. Khi mở phải nối endpoint Sponsored Solutions tương ứng và readback riêng.
- `TikTok ADS`: chỉ đọc, automation ghi `read_only_platform`, không live-write.
- `Safety`: `dry_run_mode` mặc định bật, `max_campaigns_per_run`, cap tăng/giảm budget, `require_admin_confirm_above_pct`, `emergency_stop`, action log và readback là bắt buộc trước khi ghi sàn.
- `Production pass`: Shopee `chihuy1984 / campaign_id=164107991` automation live-write `pause` qua `/api/v2/ads/edit_manual_product_ads` đã readback success bằng `get_product_level_campaign_setting_info`; đã revert `resume` và readback về `campaign_status=ongoing`.

﻿# Checklist Tổng Thể Endpoint Marketplace

#### ADS UI clean decision table và endpoint xoá/kết thúc 2026-05-25

- `Đã kiểm production`: ADS UI chuyển sang bảng/card quyết định gọn: bỏ icon `?` đại trà ở màn chính, cột số căn phải/tabular, badge chỉ nói vấn đề thật, action tách riêng thành nút `Xem`, `Tạm dừng`, `Giảm ngân sách`, `Giữ ADS`, `Bật lại`. Static production version `e5f81812-6888-44f0-a687-3b1c379d8be0`; desktop/tablet/mobile ADS không tràn ngang và không còn `Giảm 30%`.
- `Endpoint rule`: không xoá dữ liệu lịch sử khỏi Core. Campaign/chương trình đã kết thúc chỉ được ẩn bằng filter/tab `Đã kết thúc` nếu chưa có delete/archive chính thức hoặc chưa có preview/confirm/readback.
- `Shopee ADS`: reference Open Platform local có nhóm ADS product campaign write qua `/api/v2/ads/edit_manual_product_ads`, `/api/v2/ads/edit_auto_product_ads`, keyword write qua `/api/v2/ads/edit_manual_product_ad_keywords`; production đã pass pause/resume manual product ads bằng `edit_manual_product_ads` và readback `get_product_level_campaign_setting_info`. Delete/tắt vĩnh viễn chưa mở UI vì cần sample an toàn, confirm phá huỷ và readback riêng; không fake xoá local.
- `Lazada ADS`: reference Lazada Ads có `/sponsor/solutions/campaign/deleteCampaign` và `/sponsor/solutions/adgroup/deleteAdgroupBatch`, ngoài update campaign/adgroup hiện có. OMS chưa có adapter delete + readback + sample an toàn nên chưa được tính live-write pass; phải làm preview/admin confirm/action log/readback trước khi mở nút `Xoá trên sàn`.
- `Shopee Promotion`: reference Open Platform có delete/end cho Discount, Voucher, Bundle, Add-On và delete cho Shop Flash Sale item/program; Shopee Discount update live-write đã pass trước đó, Flash Sale no-change update đã pass. Delete/end chưa mở đại trà nếu thiếu quyền app, sample chưa expired hoặc readback/revert an toàn.
- `Lazada Promotion`: reference Lazada có activate/deactivate/update cho Voucher/Freeshipping/Flexicombo và product add/remove/delete tuỳ module; hiện Khuyến mãi sàn vẫn read-only với Lazada module vì thiếu adapter payload live-write an toàn và readback production.
- `Blocker hiện tại`: có endpoint xoá/kết thúc ở nhiều module nhưng chưa đủ điều kiện live destructive write trong lượt UI này nếu thiếu sample an toàn và admin confirm/readback. Không xoá local để giả vờ đã xoá trên sàn.

#### ADS/Promotion user help annotations 2026-05-25

- `Đã thay đổi bởi rule mới`: mục này là lịch sử lượt trước. ADS main UI hiện không được giữ icon `?` đại trà; chú thích nếu cần phải nằm trong drawer/detail và không làm rối bảng quyết định.
- `Đã xong`: ADS và Khuyến mãi sàn có icon chú thích cạnh KPI, trạng thái, đề xuất, cột bảng và hành động quan trọng; popover/bottom sheet giải thích ý nghĩa, tốt/xấu và việc cần làm.
- `Đã xong`: ADS có chú thích cho ROAS, ACOS, chi ADS, doanh thu ADS, lãi sau ADS, thiếu giá vốn, tồn kho, đề xuất, ngân sách ngày, tạm dừng/bật lại/tắt/đổi ngân sách/đổi ROAS, xem trước và áp dụng.
- `Đã xong`: Khuyến mãi sàn có chú thích cho giá gốc, giá khuyến mãi, phần trăm giảm, tồn kho, doanh thu từ khuyến mãi, sắp hết hàng, chỉnh giá, tạm dừng chương trình và đồng bộ khuyến mãi.
- `Endpoint rule`: không phát sinh endpoint Shopee/Lazada mới. Đây là thay đổi UI giải thích dữ liệu đã có từ read-model hiện tại, không thêm nguồn dữ liệu hay live-write mới.
- `Đã kiểm production`: Chrome profile `E:\codex-chrome-profiles\shophuyvan-test` bấm ROAS, ACOS, Thiếu giá vốn, Đề xuất, Ngân sách ngày, Tạm dừng chiến dịch, Đồng bộ khuyến mãi, Giá khuyến mãi, Tồn kho; tất cả mở đúng chú thích, click ngoài/ESC đóng được.
- `Deploy`: Static `shophuyvan-analytics` version `4296015e-1102-4bc1-b39e-87e94ab44053`; Worker không đổi.
- `Responsive`: desktop `1366x900`, tablet `820x1180`, mobile `390x844` đều không tràn ngang, không request failed, không Console error, không text kỹ thuật trong popover.

#### ADS adjust campaign card read-model 2026-05-25

- `Đã xong`: tab `Điều chỉnh ADS` bước `Chọn chiến dịch` hiển thị lại tên sản phẩm, SKU, shop, Mã ADS và số liệu vận hành thay vì card chỉ còn `0đ/ROAS` khó nhận diện.
- `Đã xong`: frontend merge catalog campaign API với ADS dashboard/Product Core read-model, giữ ảnh nếu API có nhưng không làm mất `product_name/product_sku/spend/revenue/roas/current_cost/available_stock`.
- `Endpoint rule`: không phát sinh endpoint Shopee/Lazada mới. Route production vẫn là `GET /api/ads/dashboard` và `GET /api/ads/campaign-guard/campaigns`; lỗi thuộc merge read-model/UI, không phải thiếu Open Platform endpoint.
- `Đã kiểm production`: `/api/ads/dashboard`, `/api/ads/campaign-guard/campaigns`, `/api/ads/campaign-guard/overview` đều `200`; card đầu có SKU `K54HOAANHDAO24CM`, chi ADS `30.383đ`, doanh thu `265.252đ`, ROAS `8,73`, giá vốn `14.145đ`, tồn `131`.
- `Deploy`: Static `shophuyvan-analytics` version `26b2fae5-1e33-4438-aaa5-b1bfd9fb18e1`; Worker không đổi, giữ `7d33375e-705b-4d0b-a12d-fe968ea95cdf`.
- `Responsive`: desktop `1366x900`, tablet `820x1180`, mobile `390x844` đều không tràn ngang, không `Failed to fetch`, không Console fetch error.

#### ADS Product Core cost readback 2026-05-25

- `Đã xong`: sửa tab `Sản phẩm cần xử lý` bị nền trắng khi hover do CSS bảng global đè dark theme; ADS table có hover riêng nền xanh đậm, chữ sáng.
- `Đã xong`: sửa giá vốn ADS thiếu hàng loạt. ADS snapshot không có `product_sku`, nên backend nối bằng `raw_data.setting_summary.item_id_list` sang `product_variations.platform_item_id`, sau đó đọc `products.cost_real/cost_invoice` và `sku_current_cost_read_model.current_cost` nếu Warehouse Core đã có.
- `Endpoint rule`: không phát sinh endpoint Shopee/Lazada mới. Đây là lỗi mapping Core nội bộ từ ADS snapshot sang Product/Warehouse Core, không phải thiếu Open Platform endpoint.
- `Đã kiểm production`: `/api/ads/dashboard` trả `missing_cost=0`; sample `K54HOAANHDAO24CM` có tồn `131`, giá vốn `14.145đ`; `HV999K241300S` có giá vốn `24.000đ`; `1_DUI_DEN_428A_K64` đọc source `warehouse_purchase_core`.
- `Deploy`: Worker `huyvan-worker-api` version `7d33375e-705b-4d0b-a12d-fe968ea95cdf`; Static `shophuyvan-analytics` version `4ccb0121-e711-4fe7-93e6-6b3492741019`.
- `Responsive`: desktop `1366x900`, tablet `820x1180`, mobile `390x844` đều không tràn ngang, không row trắng, không `Failed to fetch`.

#### ADS Failed to fetch Worker 1102 2026-05-25

- `Đã xong`: xác định lỗi production `Failed to fetch` trên ADS là `GET /api/ads/dashboard` bị Cloudflare Worker `503/1102 Worker exceeded resource limits`; browser báo CORS `MissingAllowOriginHeader` vì response lỗi HTML của Cloudflare không có CORS. Auth `/api/admin/auth/me` `200`, không phải 404, không phải mixed static/worker deploy.
- `Đã xong`: `/api/ads/dashboard` mặc định chỉ tải dữ liệu ADS snapshot nhẹ, không gọi live account status Shopee và không chạy enrichment Product/Warehouse/Finance Core nặng khi mở màn hình. Dữ liệu thiếu giữ `null/missing`, không vá số liệu ở UI.
- `Đã xong`: UI ADS không còn hiện raw `Failed to fetch`; lỗi network được đổi thành hướng dẫn người dùng bấm `Làm mới` hoặc đăng nhập lại, trong khi backend vẫn trả `error_code` khi lỗi nằm trong Worker route.
- `Endpoint rule`: không phát sinh endpoint Shopee/Lazada mới. Các route production đã kiểm là `GET /api/ads/dashboard`, `GET /api/ads/campaign-guard/overview`, `GET /api/ads/campaign-guard/campaigns`, `POST /api/ads/sync-campaigns`. Vấn đề là resource limit của route tổng hợp, không phải thiếu endpoint Open Platform.
- `Đã kiểm production`: Worker `huyvan-worker-api` version `d35931bf-b87d-4d72-813d-8fc1042b1005`; Static `shophuyvan-analytics` version `3ea2c63d-c14f-4141-b40f-d80ddecdc832`; Chrome profile `E:\codex-chrome-profiles\shophuyvan-test` reload ADS, mở từng tab, bấm `Kéo ADS` thấy `Đã quét 432`, `Đã cập nhật 432`, `Lỗi 0`, reload lại đều không còn `Failed to fetch`.
- `Responsive`: desktop `1366x900`, tablet `820x1180`, mobile `390x844` không tràn ngang và không lỗi ADS load.
- `Còn mở`: enrichment giá vốn/tồn/lãi theo SKU nên chuyển sang job/read-model nền hoặc endpoint chi tiết nếu cần dữ liệu đầy đủ mà không làm route mở màn hình quá tải.

#### ADS current-day UI/Core readback 2026-05-25

- `Đã xong`: ADS và Khuyến mãi sàn có nút quay về trang chính `/`; ADS mặc định đọc ngày hiện tại 2026-05-25 và Worker cron kéo ADS ngày hiện tại mỗi 5 phút cho Shopee/Lazada.
- `Đã xong`: Dashboard ADS nối lại Product/Warehouse Core để trả ảnh, tên sản phẩm, SKU, tồn, giá vốn. Giá vốn ưu tiên `sku_current_cost_read_model.current_cost`; nếu Warehouse chưa có lô nhập thì dùng Product Core `products.cost_real/cost_invoice` với nguồn `product_master_reference_cost`.
- `Đã xong`: Tab `Điều chỉnh ADS` hiển thị campaign bằng card có ảnh, ưu tiên campaign đang chạy/có chi tiêu trong ngày; nhãn ngân sách ghi rõ `Ngân sách ngày`; trạng thái bật/tắt dùng switch.
- `Đã xong`: Worker strip raw payload khỏi `/api/ads/dashboard`, thêm no-store/CORS ổn định; frontend bỏ auth header cho GET public read ADS/Discount để tránh preflight cache lỗi.
- `Endpoint rule`: không phát sinh endpoint Shopee/Lazada mới trong hotfix này. Luồng dùng endpoint ADS hiện có đã nối trước đó; vấn đề là read-model/CORS/cache/UI và Core enrichment. Nếu lượt sau thiếu field ghi thật cho Shopee/Lazada ADS thì vẫn phải kiểm Open Platform chính thức trước khi kết luận blocker.
- `Đã kiểm production`: Worker `huyvan-worker-api` version `41acdcea-d938-43b9-bcc6-87b140e626a6`; Static `shophuyvan-analytics` version `9e85ba51-f13b-4c8a-9e40-f9063e7d5f22`; Chrome profile `E:\codex-chrome-profiles\shophuyvan-test` mở ADS/Khuyến mãi sàn, desktop/tablet/mobile không tràn ngang. Tab `Đồng bộ dữ liệu` bấm `Kéo ADS` pass: `Đã quét 432`, `Đã cập nhật 432`, `Lỗi 0`.
- `Còn mở`: 4 dòng ADS còn `missing_cost` là thiếu mapping/giá trong Core thật, không được vá ở UI. Cần bổ sung Product/Warehouse mapping hoặc lô nhập nếu muốn hết trạng thái thiếu giá vốn.

#### ADS và Khuyến mãi sàn tách nghiệp vụ 2026-05-24

- `Hotfix/live-write 2026-05-25`: Khuyến mãi sàn không còn action fail hàng loạt do frontend tự chặn. Shopee Voucher/Bundle/Add-On/Flash Sale đã gọi route `/api/discounts/shopee/promotion-action` với `use_cached_payload=true`; Worker bật `SHOPEE_LIVE_WRITE_ENABLED=true`; UI không render payload/endpoint/request id.
- `Đã live-write pass 2026-05-25`: Shopee Flash Sale sample `chihuy1984 / flash_sale_id=144307500154880` action `update_shop_flash_sale`, readback `get_shop_flash_sale` verified `true`, no-change nên không cần revert.
- `Blocker thật 2026-05-25`: Shopee Voucher sample bị Shopee chặn `no edit permission for the voucher, shopee backend created voucher`; Shopee Bundle/Add-On sample production hiện đều `expired` nên Shopee không cho sửa. Lazada Voucher/Freeship/Flexicombo vẫn read-only vì chưa có adapter payload live-write an toàn dù endpoint LazOP đã có.
- `Đã kiểm production 2026-05-25`: Static `54422a1e-b3f3-48b6-a763-cf47623c35ba`, Worker `0c01104b-ca57-4b15-ac28-933464d9fdd7`; 8 module mở được, desktop/tablet/mobile không tràn ngang, nhật ký thao tác hiển thị dữ liệu từ `marketplace_discount_actions`.

- `Đã xong`: ADS không còn tab quản lý module khuyến mãi. Màn ADS chỉ còn `Tổng quan`, `Sản phẩm cần xử lý`, `Điều chỉnh ADS`, `Đồng bộ dữ liệu`, `Nhật ký thao tác`, `Cài đặt`; khối khuyến mãi trong ADS chỉ là tham chiếu ra quyết định quảng cáo.
- `Đã xong`: Khuyến mãi sàn tách sang `apps/fe/pages/promotions.html`, đủ 8 module bắt buộc: Shopee Discount, Shopee Voucher, Shopee Bundle, Shopee Add-On, Shopee Flash Sale, Lazada Voucher, Lazada Freeship, Lazada Flexicombo.
- `Đã xong`: Promotion module read-model `GET /api/discounts/promotion-module-read-model` trả program/item/capability người dùng từ các bảng Promotion Core hiện có; raw payload/endpoint/request id giữ backend, không render UI.
- `Đã xong`: Tab `Điều chỉnh ADS` không dùng native select dài cho campaign; đã đổi sang search + card/list campaign. UI ADS/Promotion không render `endpoint`, `payload`, `request_id`, `Core`, `cache`, `guard`, `JSON`, `route`.
- `Đã kiểm production`: Worker `huyvan-worker-api` version `a637c316-4d53-4198-b20d-ae4f97fc9bf1`; Static `shophuyvan-analytics` version `8d8cd111-f332-41f8-ba3e-2753f16963e5`; Chrome profile `E:\codex-chrome-profiles\shophuyvan-test` mở ADS/Khuyến mãi sàn, click từng tab/module, pass desktop/tablet/mobile.
- `Còn mở`: chưa được ghi hoàn thành live-write đủ 8 module. Shopee Discount có baseline live-write đã pass; các module còn lại chỉ được nâng trạng thái sau khi có endpoint/quyền app chính thức, preview, admin confirm, live-write sample, readback khớp và revert khi cần.
- `Hotfix production 2026-05-24`: sửa lỗi Khuyến mãi sàn báo load fail khi bấm action; `GET /api/discounts/promotion-module-read-model` pass đủ 8 module, `POST /api/discounts/shopee/sync` pass từ UI và route lỗi trả JSON/CORS.
- `Live-write production 2026-05-24`: Shopee Discount pass trực tiếp từ màn Khuyến mãi sàn với sample no-change an toàn `phambich2312 / discount_id=913787453636608 / item_id=25068730875 / model_id=365375191421 / 39.000đ`; endpoint `/api/v2/discount/update_discount_item`, readback verified, Core writeback `success/synced`.
- `Còn mở`: Shopee Voucher, Bundle, Add-On, Flash Sale và Lazada Voucher/Freeship/Flexicombo đã có path chính thức/allowlist tham chiếu nhưng chưa được tính live-write pass trên màn Khuyến mãi sàn vì chưa có adapter payload + quyền app + sample/readback/revert riêng.

#### ADS Core/UI cleanup và live-write readback 2026-05-24

- `Đã xong`: tạo/cập nhật Skill `shophuyvan-ads-core-guard` và `shophuyvan-ui-end-user-guard`; `AGENTS.md` đã thêm rule dùng hai skill này khi sửa ADS/UI.
- `Đã xong`: trang `ADS quảng cáo` chỉ còn 7 tab người vận hành: `Tổng quan`, `Sản phẩm cần xử lý`, `Khuyến mãi & ADS`, `Điều chỉnh ADS`, `Đồng bộ dữ liệu`, `Nhật ký thao tác`, `Cài đặt`.
- `Đã xong`: xoá các module frontend ADS cũ khỏi `apps/fe/js/dashboard/ads`; loader chỉ nạp `ads-end-user-ui.js`. CSS ADS thay bằng bản mobile-first mới, không còn khối UI kỹ thuật cũ.
- `Đã xong`: ADS Core schema gồm `ads_campaigns`, `ads_adgroups`, `ads_product_links`, `ads_daily_metrics`, `ads_decision_read_model`, `ads_write_capabilities`, `ads_action_logs`.
- `Đã xong`: capability ADS và action log ghi vào bảng Core mới; live-write flow bắt buộc preview, admin confirm, allowlist/capability và readback trước khi UI báo thành công.
- `Đã đối chiếu endpoint`: Shopee ADS read/write từ Open Platform reference gồm balance/toggle/performance/campaign setting, manual/auto product ads create/edit và keyword edit.
- `Đã đối chiếu endpoint`: Lazada Ads API gồm campaign/adgroup search/update, account sign info, wallet/report/keyword/product endpoints; campaign/adgroup write hiện có readback bắt buộc.
- `Đã kiểm production`: Worker `huyvan-worker-api` version `61f2a180-5415-4ff1-8506-6ddc1a2f90c0`, Static `shophuyvan-analytics` version `39011766-de16-4607-820e-c2255b2d6ca4`; Chrome profile `E:\codex-chrome-profiles\shophuyvan-test` mở ADS, kiểm từng tab, bấm `Kéo ADS`, preview và apply live-write Shopee sample.
- `Đã live-write`: Shopee shop `chihuy1984`, campaign `164859807`, action `pause` qua `/api/v2/ads/edit_manual_product_ads`, readback `/api/v2/ads/get_product_level_campaign_setting_info` pass; revert `resume` qua cùng endpoint, readback pass.
- `Đã kiểm lại sau revert`: campaign `164859807` đang `ongoing`, `campaign_budget=0`, `roas_target=15`; preview production mới không còn gửi `budget` thừa khi action là `pause`.
- `Còn mở`: responsive tablet/mobile production bằng đúng profile thật chưa nghiệm thu vì công cụ resize profile Chrome không điều khiển được; không dùng kết quả Chrome tách profile do bị login wall.

#### Purchase/Warehouse Core giá vốn theo lô 2026-05-24

- Lượt này không phát sinh endpoint Shopee/Lazada mới. Nguồn dữ liệu là Product Core nội bộ + Purchase/Warehouse Core; nếu sau này thiếu field marketplace cho SKU/sản phẩm thì vẫn giữ rule kiểm Shopee/Lazada Open Platform trước khi fallback.
- Trang nhập hàng chính ngạch đã nối Product Core và Warehouse Core để phục vụ giá vốn hiện tại cho OMS/Product Master/Promotion guard; không tạo nguồn giá vốn thứ hai ở UI.
- Production đã deploy Worker `4dc21f7f-e738-4fd4-b003-0ae1f39c120a`, static `fd5f6bd6-6cbd-4e10-aa21-3578641ceb45`. Readback/preview/export/responsive pass; confirm ghi thật chờ lô nhập an toàn.

#### Promotion Core và giá khuyến mại 2026-05-24

- `Đã xong`: R2 upload helper cho bot local đã có đường kiểm thật qua `/api/upload-url` và `/api/upload`; Worker secret `SHV_LOCAL_RUNNER_TOKEN` đã đặt trên Cloudflare, không lưu token vào repo.
- `Đã xong`: Product Master bulk giá KM có “Chọn tất cả SKU đang lọc”, áp dụng phần trăm cho toàn bộ SKU đã chọn thay vì chỉ dòng đang render.
- `Đã xong`: TikTok Seller Center promotion scraper đọc cột `Giá ưu đãi` từ tab visible Chrome profile `E:\shophuyvan-python-automation\profiles\browser\shophuyvan-runner-tiktok` và ghi về Product/Warehouse Core.
- `Đã kiểm`: TikTok promotion URL `7614469433056216853` scrape 158 dòng, ghi 4 lô, readback 106 variation; Product Master production hiện 129/148 SKU TikTok có giá KM hiện tại.
- `Đã kiểm`: Shopee phambich2312 sync Discount Open Platform read-only qua `/api/v2/discount/get_discount_list` và `/api/v2/discount/get_discount`, lưu 138 item vào Promotion Core.
- `Đã xong`: Shopee API live-write giá KM qua Promotion Core dùng `/api/v2/discount/update_discount_item`, bắt buộc admin confirm, gọi API thật, refetch `/api/v2/discount/get_discount`, ghi `marketplace_discount_items` và `product_variations.discount_price`.
- `Đã kiểm`: Shop `chihuy1984` SKU `400348_100_day_dai_100mm` đã live-write lại `9.900đ`, Shopee request `e3e3e7f3527d2e5c33bdcb8dc0da9100`, readback verified, Product Master UI đọc lại `Giá KM hiện tại=9.900đ`.
- `Đã xong`: Lazada API live-write giá KM qua Promotion Core dùng `/product/price_quantity/update` với XML form payload `SkuId + SalePrice`, refetch `/products/get`, ghi Product Core.
- `Đã kiểm`: Shop Lazada `kinhdoanhonlinegiasoc@gmail.com` SKU `BANGDINH_K205` đã live-write `14.000đ`, request `21013cf717795464481103268`, readback `special_price=14.000`, Core/UI no-change đúng.
- `Đã xong`: Product Master preview không fallback mù theo `item_id` khi SKU/model rõ; dòng Shopee `40TACKE6X32MMK243` resolve đúng `model_id=370230821235`, tránh lệch sang `40TACKE5X30MM`.
- `Đã xong theo rule hết hàng`: Shopee no-API `khogiadungcona` sync giá KM từ Seller Center về Promotion/Product Core đã chạy thật job `2707`, UI Product Master hiển thị giá KM. Upload giá lên Seller Center đã chạy lại job `2715` bằng profile `HuyVan_Bot_Data_khogiadungcona`, headful; Seller Center trả `114/131` và `Chỉ một số sản phẩm thành công`. Report tải từ Seller Center `E:\shophuyvan-runtime\downloads\shopee_khogiadungcona_promo_upload_report_20260524_064325.xlsx` parse `uploaded=114`, `out_of_stock=17`, `failed=0`, gồm `40TACKE6X32MMK243`; runner ghi `completed` vì toàn bộ lỗi là `Hết hàng`.
- `Đã xong`: Product Master hiển thị trạng thái upload từng dòng từ Product/Warehouse Core qua `/api/products/promo-upload-results` và `/api/sync-variations`: badge `Đã up sàn`, `Hết hàng`, `Lỗi upload`, `Bỏ qua`; production đã kiểm desktop/tablet/mobile không tràn ngang.
- `Đã xong`: TikTok no-API `0909128999` upload giá KM lên Seller Center đã pass e2e qua local runner visible/headful profile `E:\shophuyvan-python-automation\profiles\browser\shophuyvan-runner-tiktok`. Job full-shop `2827` dùng Product/Warehouse Core, tải mẫu/ID sản phẩm TikTok, điền `Product Discount.xlsx`, upload lại, bấm `Nhập` và `Đồng ý và đăng`; kết quả `uploaded=73`, `skipped=58` do `Sku_id bị trùng lặp`, `failed=0`, Core/UI hiển thị badge từng dòng. Link chương trình đổi được từ UI Product Master qua `tiktok_promotion_urls`.
- `Đã kiểm`: TikTok sample `40TACKE6X32MMK243` resolve đúng `product_id=1730655569230465831`, `sku_id=1733420946916607783`, giá upload `50.000đ`; sau job `2827` TikTok báo trùng SKU nên UI hiển thị `Bỏ qua`, không phải lỗi ID. SKU có nhiều cặp TikTok ID bị skip `ambiguous_tiktok_sku_id` để tránh up nhầm.

#### Profile map automation 2026-05-21

- `Đã xong`: tạo profile Lazada manual trong thư mục chuẩn `E:\shophuyvan-python-automation\profiles\browser\HuyVan_Bot_Data_lazada_kinhdoanhonlinegiasoc`.
- `Đã xong`: profile map chung `oms_python/core/automation_profiles.py` có `source`, chặn API shop khỏi Chrome automation, và cho phép chỉ TikTok `0909128999` + Shopee no-API `khogiadungcona` dùng local browser.
- `Đã kiểm`: CDP audit evidence tại `E:\shophuyvan-runtime\debug-payloads\profile-audit-20260521T053551\profile-audit.json`; Shop1 thấy `phambich2312`, Shop2 thấy `chihuy2309`, Shop3 probable `chihuy1984` nhưng cần login.
- `Chưa làm`: rename Shop1/Shop2/Shop3 vì Chrome còn đang mở với các profile này; không rename khi profile đang bị giữ process.
- `Bị khóa an toàn`: Lazada production vẫn Open Platform/Worker API, không Chrome automation; Shopee API shops vẫn Open Platform/Worker API, không Seller Center fallback.

#### Auto kéo đơn/trạng thái 2026-05-20

- `Đã xong`: Shop API (`chihuy1984`, `chihuy2309`, `phambich2312`, Lazada `kinhdoanhonlinegiasoc@gmail.com`) thuộc Worker/Cron/Webhook, không cần Radar Python và không chạy Chrome.
- `Đã xong`: Worker cron API chạy batch nhỏ, không sync Payment live, không gửi push live và không tự queue Chrome fallback cho shop no-API. Lazada cron nền tắt trace sâu để tránh vượt subrequest; lỗi thật vẫn ghi `last_api_sync_error`.
- `Đã xong`: Shop no-API `khogiadungcona` dùng Radar scheduler theo `auto_order_enabled`, `auto_status_enabled`, interval và active window; runtime ghi `last/next/result/error`.
- `Đã xong`: TikTok `0909128999` không loop nền; trạng thái auto phải là paused/reason hoặc one-shot-only, manual one-shot vẫn chạy khi user bấm.
- `Đã xong`: Modal `Tự động kéo đơn` hiển thị scheduler proof thay vì chỉ `Radar đang chạy`, gồm Radar process/PID/heartbeat, last/next order/status, result/error, skipped_reason và shop sẽ chạy.
- `Đã xong`: `Đánh thức ngay` wake scheduler check qua local helper, trả `woke`, `scheduler_running`, `immediate_check_result`; không chỉ ping health.
- `Bị khóa an toàn`: không gửi tin live, không sync Payment live, không dùng profile user cho automation, không taskkill Chrome và không gọi fulfillment/cancel/confirm/arrange.

#### Hotfix production OMS/Core 2026-05-20

- Lazada Finance endpoints đã được khóa rule nguồn: `/finance/transaction/details/get`, `/finance/transaction/accountTransactions/query`, `/finance/payout/status/get` là nhóm cần cho settlement/actual income; nếu chưa có dữ liệu/quyền thì OMS ghi thiếu Finance API và chỉ hiện lãi tạm tính.
- Tracking endpoints đọc an toàn: Shopee `/api/v2/logistics/get_tracking_info`; Lazada `/logistic/order/trace`. Nếu API trả timeline/tracking thì row/header OMS không được ghi thiếu tracking.
- Manual Seller Center fallback chỉ còn cho Shopee no-API `khogiadungcona`; API shops stale diagnostic không được queue fallback lại.
- Panel OMS shop selector dùng Core endpoint `/api/core/shops` theo từng platform, dropdown only, không cho nhập display text.

#### Cập nhật cụm OMS Đồng bộ & tải lại 2026-05-20

- `Đã xong`: thêm route `POST /api/label/retry-failed` để retry tem lỗi theo ngày/shop/sàn/trạng thái, dry-run trước, chạy thật sau, batch `10/20/50`, vẫn giữ budget subrequest và cursor/retry.
- `Đã xong`: thêm route `POST /api/orders/manual-sync/backfill` cho TikTok `0909128999` và Shopee no-API `khogiadungcona`; route bắt buộc date range hoặc mã đơn, không quét toàn bộ vô điều kiện.
- `Đã xong`: source resolver chặn Seller Center fallback cho Shopee API shops `chihuy1984`, `chihuy2309`, `phambich2312`, `kinhdoanhonlinegiasoc@gmail.com`.
- `Đã xong`: TikTok runner chỉ one-shot qua local helper `/report-run` với `watch=false`, profile automation `E:\shophuyvan-python-automation\profiles\browser\shophuyvan-runner-tiktok`, tự pause sau batch; profile user chỉ dùng kiểm UI.
- `Bị khóa an toàn`: không dùng endpoint `ship_order`, batch ship, arrange, confirm, cancel, RTS, gửi tin live hoặc sync Payment live trong cụm này.

#### Cập nhật hotfix OMS source/label 2026-05-20

- Shopee shipping document đã đối chiếu local Open Platform docs:
  - `/api/v2/logistics/get_shipping_document_parameter`: đọc loại chứng từ đề xuất.
  - `/api/v2/logistics/create_shipping_document`: tạo task chứng từ in/waybill, phân loại `document_generation`.
  - `/api/v2/logistics/get_shipping_document_result`: kiểm task `READY/PROCESSING/FAILED`.
  - `/api/v2/logistics/download_shipping_document`: tải file waybill/PDF khi `READY`.
- Endpoint fulfillment/action bị cấm trong OMS label/status hotfix: `ship_order`, batch/mass ship, arrange shipment, confirm, cancel hoặc RTS. Không dùng endpoint đoán mò và không đổi trạng thái đơn trên sàn.
- Lazada shipping label/AWB dùng docs `PrintAWB` `/order/package/document/get`, batch package tối đa theo docs `20`; Worker hotfix đặt budget thấp hơn để không vượt Cloudflare subrequest.
- Source routing: Shopee API shops `chihuy1984/chihuy2309/phambich2312/kinhdoanhonlinegiasoc@gmail.com` phải dùng Open Platform trước; Lazada API shop `kinhdoanhonlinegiasoc@gmail.com` dùng Lazada API; Seller Center fallback chỉ cho `khogiadungcona` hoặc shop manual/no-API sau khi docs/API không thể đáp ứng.

#### Mục đích

File này là checklist sống để hoàn thiện dần toàn bộ tính năng mà bộ endpoint hiện có của `Shopee` và `Lazada` cho phép. Mỗi lần làm xong một phase phải cập nhật lại:

1. Trạng thái từng nhóm tính năng.
2. Shop `có API` đang chạy được gì.
3. Shop `không có API` đang fallback theo cách nào.
4. Endpoint nào còn thiếu quyền hoặc còn thiếu app/category riêng.

#### Nguồn tài liệu đã rà

- Bộ chỉ mục local đã quét từ tài liệu gốc:
  - `Shopee`: `427` endpoint
  - `Lazada`: `378` endpoint
  - `Tổng`: `805` endpoint
- Nguồn local:
  - `C:\Users\Admin\.codex\skills\shopee-open-platform-docs\references\shopee\endpoint-index.json`
  - `C:\Users\Admin\.codex\skills\shopee-open-platform-docs\references\lazada\endpoint-index.json`
  - `C:\Users\Admin\.codex\skills\shopee-open-platform-docs\references\marketplace-endpoint-index.md`

#### Quy ước trạng thái

- `Đã xong`: đã có core, đã deploy, đã kiểm tra thực tế.
- `Đang làm dở`: đã có core nền hoặc đã làm một phần, chưa khép kín hết luồng.
- `Chưa làm`: chưa có core hoặc chưa có UI/backend vận hành.
- `Bị khóa an toàn`: đã có endpoint hoặc đã có preview, nhưng cố tình chưa cho ghi thật.
- `Bị chặn bởi quyền/app`: có endpoint nhưng app hiện tại chưa có quyền hoặc chưa có app/category đúng.

#### Core dùng chung đã chốt

- `marketplace_shop_capability_core`
- `shop_order_product_core_read`
- `order_transport_core`
- `order_time_core`
- `order_status_core`
- `shopee_status_core`
- `return_reverse_core`
- `order_finance_core`
- `product_catalog_core`
- `sku_identity_core`
- `inventory_stock_core`
- `product_write_guard_core`
- `ads_campaign_guard_core`
- `chat_worker_core`
- `chat_shopee_bridge_core`
- `video_library_core`
- `video_analytics_core`
- `marketplace_push_core`
- `promotion_tool_core`
- `review_core`
- `return_complaint_core`
- `customer_risk_core`

#### Cập nhật 2026-05-20 - Cleanup khóa vận hành status/detail/label

- `Đã xong`: route legacy `POST /api/labels/refresh/*` chỉ còn trả `410 legacy_label_refresh_route_disabled`; frontend không còn caller route này.
- `Đã xong`: xóa helper frontend Shopee không còn caller và không cho UI tự dựng Seller Center URL từ `order_sn`.
- `Đã xong`: Shopee API label runtime chỉ còn `download_shipping_document`; đã cắt endpoint `create_shipping_document`, `get_shipping_document_result`, cờ `allowCreate` và local helper Shopee cũng không còn `ship_order` trong flow này.
- `Đã xong`: Radar/Sync tab local từ chối job `refresh_label` legacy bằng `legacy_refresh_label_disabled`; auto label chính thức đi qua `backfillEligibleLabels()` hoặc `POST /api/label/:orderId/refresh`.
- `Đã xong`: OMS/Admin hiển thị diagnostic status/detail/label runner gồm last run/status/error, `manual_required`, lỗi gần nhất và `next_retry_at`.
- `Đã xong`: guard `scripts/test-legacy-flow-locks.mjs` được đưa vào `npm test` để chặn khôi phục route/caller/helper legacy.

#### Cập nhật 2026-05-19 - Realtime order status, Seller Center fallback và auto label runner

- `Đã xong`: route tổng `POST /api/orders/status/sync` điều phối Shopee/Lazada API status sync, Shopee Seller Center detail queue, TikTok Seller Center fallback queue và label backfill theo batch nhỏ. Cron `scheduled()` và `importOrdersV2()` gọi lại cùng runner, không đợi user mở OMS.
- `Đã xong`: Shopee API shops `chihuy1984`, `chihuy2309`, `phambich2312` dùng Shopee Open Platform status polling; Lazada `kinhdoanhonlinegiasoc@gmail.com` dùng Lazada API status polling. Cron nền vẫn không gọi Payment live.
- `Đã xong`: Shopee no-API/manual `khogiadungcona` có fallback Seller Center detail read-only qua `/api/orders/shopee-seller-detail/eligible|queue|backfill|diagnostic` và local helper `dongbochitiet.py`/`capnhattaichinh.py`; nguồn ghi là `shopee_seller_center_detail`, không phải API.
- `Đã xong`: chỉ có `order_sn` thì resolve detail URL từ Warehouse field hoặc Seller Center search; không tự dựng `/portal/sale/order/<order_sn>`. Detail id/url lưu ở `orders_v2.seller_center_detail_id`, `seller_center_detail_url`, `seller_order_detail_id`, `detail_url_source`, `detail_url_verified_at`.
- `Đã xong`: TikTok/manual `0909128999` tiếp tục dùng Seller Center/local helper fallback khi chưa có API order/token; pending settlement được queue đọc lại detail, không gắn API giả.
- `Đã xong`: auto label runner `backfillEligibleLabels()` và `POST /api/label/backfill-eligible`/`retry-failed` chạy theo batch nhỏ. Shopee/Lazada API dùng route document read-only có guard; Shopee no-API/TikTok queue `retry_label` local runner khi đủ điều kiện, profile chưa map mới ghi `manual_required`.
- `Bị khóa an toàn`: không gọi `create_shipping_document`, `ship_order`, `mass_ship_order`, `arrange`, `confirm`, `cancel`, không gửi tin live và không sync Payment live trong workflow này.

#### Cập nhật 2026-05-19 - Capability tải tem vận chuyển theo shop/platform

- `marketplace_shop_capability_core` trả thêm capability chuẩn: `label_download_mode`, `label_download_supported`, `label_download_source`, `label_download_reason`, `label_download_read_only`, `label_download_requires_manual`.
- Shopee API shop: chỉ bật `label_download_supported=true` khi token live + shop id đủ và route chỉ tải shipping document đã sẵn sàng bằng `logistics.download_shipping_document`; không gọi `create_shipping_document`, `ship_order`, `mass_ship_order`, xác nhận đơn hoặc sắp xếp vận chuyển.
- Shopee no-API/manual: `manual_required`, `label_download_supported=false`; không gọi API giả và chưa bật browser/helper tự tải tem trong OMS.
- Lazada API shop: `api_print_awb_read_only`, đọc AWB/tem qua `order.package.document.get`/PrintAWB; không gọi RTS, arrange, cancel hoặc thao tác logistics ghi.
- TikTok: `manual_required`, `label_download_supported=false` vì chưa có API/token tải tem chính thức trong Core; browser/helper cũ chưa được coi là read-only an toàn để bật lại.
- Route chuẩn vẫn là `POST /api/label/:orderId/refresh` cho dry-run hoặc một đơn read-only khi `label_status=eligible` và capability cho phép; legacy `POST /api/labels/refresh/*` tiếp tục trả 410.
- Auto tải tem hàng loạt đã bật có kiểm soát qua `backfillEligibleLabels()` và `POST /api/label/backfill-eligible`; webhook marketplace, OMS/Kho tem in, Logistics drawer, `bulk-oms-status` và cron chỉ gọi route chuẩn read-only theo eligibility/batch nhỏ, không tạo job legacy `refresh_label`, không gọi helper chưa chứng minh an toàn và không quét toàn bộ đơn.

#### Cập nhật 2026-05-19 - Chat legacy đã xóa/cắt khỏi runtime

- `Đã xong`: frontend legacy `chat-marketplace.html`, `chat-marketplace-page.js`, `fe-chat-marketplace-loader.js` và toàn bộ `fe-chat-marketplace/*` đã xóa khỏi repo/runtime.
- `Đã xong`: backend legacy `routes/worker-chat-marketplace/*` và `core/chat/*` đã xóa; Worker chính `/api/chat/*` trả `410 legacy_chat_route_disabled`.
- `Đã xong`: caller frontend cũ đã xử lý, OMS không còn mở `/api/chat/resolve-order-conversation`, service worker không còn fetch `/api/chat/notifications/latest`, link UI trỏ `chat-cskh.html`.
- `Đã xong`: Lazada Chat auth/disconnect cũ trả 410 rõ ràng, không mutate token/trạng thái.
- `Đã xong`: bridge Shopee giữ lại cho Chat mới nằm ở `routes/marketplace-chat/shopee-bridge.js`, chỉ phục vụ `/api/internal/chat-bridge/shopee/sync` và `/messages/send`; bridge read cũ trả `410 legacy_bridge_read_disabled`.
- Shop có API: Shopee/Lazada vẫn đi qua Core capability và Chat Worker mới; shop không API/TikTok vẫn `manual_reference/manual_import`, không gắn nhãn API giả.
- Deploy/verify: Worker chính `04e42159-a24d-49e9-9e6e-eaea13b7c59b`, static UI `8c3807de-197a-4daa-81e1-3eb1ac697990`; Chrome profile ShopHuyVan pass desktop/tablet/mobile, Network không còn request `fe-chat-marketplace` hoặc Worker chính `/api/chat/*`; Finance Core `2026-05-18` status ok và duplicate exact `order_items=0`.

#### Cập nhật 2026-05-18 - Shopee Shop Profile Core cho tên shop

- `Đã xong` trong phạm vi Shop display: Shop Core đã có snapshot `shop_core_profiles` để cache tên shop từ Shopee Open Platform thay vì để Chat/CSKH tự render raw `shop_id`.
- Endpoint chính thức đã xác minh: `GET /api/v2/shop/get_shop_info` (`v2.shop.get_shop_info`) dùng `shop_name`; endpoint bổ sung `GET /api/v2/shop/get_profile` (`v2.shop.get_profile`) dùng `response.shop_name` và `response.shop_logo`.
- Worker chính mở route đọc an toàn `GET /api/shops/shopee-profile-sync`; route này chỉ đọc Shop/Profile API, không gọi endpoint ghi.
- `/api/core/shops` và `/api/core/shops/:shopId/summary` trả thêm `shop_display_name`, `shop_name_source`, `shop_profile_source`, `shop_name_missing`.
- Chat Worker conversation API dùng Shop Core làm nguồn tên shop; UI thiếu tên hiển thị `Shop chưa đồng bộ tên` hoặc badge `Thiếu tên shop`.
- Runtime guard ở Worker chính, Chat Worker và UI mới đều chặn tên dạng raw numeric hoặc `Shopee <id>` làm display name.
- Shop không API không gọi Shopee Shop API và không gắn nhãn `API chính thức`.
- Kiểm production: `170044686` đã resolve `GIA DỤNG HUY VÂN`, `166563639` đã resolve `shophuyvan.vn`; cả hai có `shop_name_source=shopee_shop_api`, `shop_name_missing=false`.
- Deploy liên quan: Worker chính `d8e7ae88-a31e-4e2c-8b71-3a95bb4872b3`, Chat Worker `ff2d5b00-9bdb-4f6e-be0f-9825a95875af`, static UI `16ebeba1-47cb-4b11-bd4a-47ede90e02f2`; production UI pass desktop/tablet/mobile bằng profile ShopHuyVan.

#### Cập nhật 2026-05-18 - Core đọc chung Shop/Order/Product cho Chat/OMS

- `Đang làm dở`: đã thêm endpoint đọc chung `/api/core/*` trong Worker chính để Chat/OMS dùng cùng nguồn Shop Core, Order Core, Product Master Core và Finance/Fee field metadata.
- Shop có API Shopee: đọc `shops`, `orders_v2`, `order_items`, `order_fee_details`, `products`, `product_variations`, snapshot catalog; không fake API data.
- Shop chưa API: trả capability fallback/manual/import/cost setting, UI phải hiện `Shop chưa có API` và không gắn nhãn đồng bộ API.
- Chat UI mới đọc `/api/core/orders/by-conversation/:conversationId`; nếu thiếu mã đơn hoặc buyer identity thì không tự đoán đơn.
- Tài liệu chi tiết: `docs/features/core-warehouse.md`, `docs/features/core-warehouse.md`.
- Production đã deploy Worker chính version `c6fc36ec-52e1-4714-8474-f4167598020a` và static UI version `6fb0babd-e581-47dd-a6d4-2009c9a45fe3`; kiểm `chihuy1984` API, `khogiadungcona` fallback, order `260518QJM5HP6U`, SKU `HV999K241300S`, và Chat UI desktop/tablet/mobile đều pass.

#### Cập nhật 2026-05-19 - Order auto scan theo capability

- `Đang làm dở`: auto scan order đã được audit/khóa theo capability, không thêm nguồn order thứ hai.
- Shopee API order dùng endpoint chính thức `GET /api/v2/order/get_order_list` và `GET /api/v2/order/get_order_detail`; chỉ shop có token/API hợp lệ mới polling API.
- Shop có API order: Lazada `kinhdoanhonlinegiasoc@gmail.com`, Shopee `chihuy1984`, `chihuy2309`, `phambich2312`.
- Shop không API order: Shopee `khogiadungcona`; TikTok `0909128999` hiện chưa có API order/token chính thức trong hệ thống.
- Fallback hợp lệ cho shop không API/TikTok: `browser_sync`, `import_file_sync`, `manual_reference` có log và upsert vào `orders_v2/order_items/order_fee_details` nếu có. Không fake API, không gắn nhãn `đồng bộ API`.
- Worker cron: `*/5 * * * *` polling Shopee/Lazada theo từng sàn; `0 0 * * *` chạy job ngày. Cron nền Shopee status không gọi escrow/payment (`fetch_fees=0`) để tránh Payment live sync.
- `marketplace_shop_capability_core` và UI admin phải hiển thị `order_sync_mode`, lần quét cuối và lỗi gần nhất từ diagnostic; không im lặng bỏ qua lỗi sync.
- Capability/UI admin phải hiển thị thêm runner: Worker cron API `syncApiOrders/syncApiOrderStatuses` cho Shopee/Lazada API; local `report_worker` cho TikTok/import/manual; local Radar cho browser helper. Nếu local helper không thấy process, ghi rõ `Chưa có runner tự động`.
- `report_worker` hợp lệ chỉ là luồng đọc/import report từ `/api/jobs`; không được dùng để gửi tin, sync Payment live hoặc gọi marketplace write action.
- Finance Core stale guard vẫn bật: ngày `2026-05-18` thiếu 1 analytics row so với 68 order normal nên phải rebuild bằng `sync_payment=false`.

---

#### 1. Đơn hàng, hủy, hoàn, reverse, tài chính đơn

##### Module endpoint liên quan

**Shopee**
- `Order`
- `Returns`
- `Logistics`
- `FirstMile`
- `Payment`

**Lazada**
- `Order API`
- `Return and Refund API`
- `Logistics API`
- `Lazada Logistics API`
- `FBL API`
- `Finance API`
- `LazPay API`

##### Tính năng có thể làm

- Đồng bộ đơn thật từ API về `orders_v2`
- 2026-05-14: thêm endpoint repair `GET/POST /api/orders/backfill-missing-items` cho Shopee shop có API; lấy order thiếu `order_items` từ DB rồi gọi `/api/v2/order/get_order_detail` theo đúng `order_id`, không chạy sync tổng và không xóa đơn có revenue. Production Worker `8fa2cd50-0ccc-4ee7-ab06-734fee038596` đã backfill shop `chihuy1984`: `47` đơn, `61` dòng item, `missing_after=0` cho nhóm có revenue.
- Đồng bộ trạng thái chi tiết theo cập nhật mới nhất
- Tách ledger hoàn/hủy/reverse riêng, không chỉ nhìn `order_status`
- Phân tích lý do hủy theo shop, sàn, SKU, người bán hủy hay khách hủy
- Phân tích hoàn theo nguyên nhân, thời gian xử lý, tiến độ reverse
- Cảnh báo `FAILED_DELIVERY`, `TO_RETURN`, đơn pending quá lâu
- Theo dõi SLA vận chuyển, nhãn, package, AWB
- Đối chiếu doanh thu đơn với payout/payment/finance
- Chuẩn hóa doanh thu:
  - đã đặt
  - đã thanh toán
  - giao thành công
  - đã hủy
  - đã hoàn
  - hoàn một phần
  - đang chờ đối soát

##### Luồng shop có API

- Ưu tiên `API sync` + `push/webhook`
- Dùng chung `orders_v2` và ledger `reverse/return`
- Dashboard, Profit, OMS chỉ đọc core đã chuẩn hóa

##### Luồng shop không có API

- `browser_sync`
- `import_file_sync`
- `manual_reference`

##### Trạng thái hiện tại

- `Đã xong`
  - Chuẩn hóa `source_mode/source_detail/source_updated_at`
  - Giảm tải `refresh_returns` để tránh đụng giới hạn subrequest của Worker
  - Chuẩn hóa `Bangkok time` cho một phần luồng báo cáo
  - `return_reverse_core` backend/API đã ghi ledger chung `marketplace_return_reverse_ledger` cho Shopee Returns và Lazada Reverse/Return
  - Shopee Returns và Lazada Reverse/Return đã ghi ngược trạng thái hiện tại vào `orders_v2` để OMS hiển thị đúng nhóm hoàn/trả sau khi bấm `Quét trạng thái`
  - OMS `Làm mới` và `Quét trạng thái` đã gọi thêm sync Returns/Reverse theo shop/sàn đang lọc; production đã kiểm endpoint trả `status=ok`, Shopee/Lazada không có return/reverse mới trong cửa sổ kiểm nên `orders_updated=0`, còn tab Hoàn Hàng hiển thị `46` đơn trong 30 ngày và `1` đơn đang khiếu nại
  - OMS `Hoàn Hàng` đã mặc định 30 ngày gần nhất, có chọn 7/45 ngày hoặc tất cả lịch sử; bảng và badge tab con dùng cùng phạm vi thời gian để tránh màn hình bị ngập đơn hoàn cũ
  - OMS `Chờ Xử Lý` đã có cửa sổ vận hành 30 ngày cho nhóm `PENDING`/`LOGISTICS_PENDING_ARRANGE`; đơn pending cũ vẫn tìm được bằng mã đơn hoặc lọc ngày nhưng không còn chiếm tab `Chưa xử lý`
  - API đọc ledger `/api/returns/ledger` và `/api/returns/summary` đã deploy lên Worker; sync an toàn production đã trả `status=ok`
  - Profit Dashboard đã đọc `total_return_refund` từ ledger để trừ phần hoàn tiền API đã chốt
  - UI production bằng profile admin `ProductionAdminTest` đã bấm `Tải ledger`, `Đồng bộ Shopee 24h`, `Đồng bộ Lazada 30 ngày`; tất cả API trả 200 và hiển thị ghi chú nguồn dữ liệu đúng
  - `order_finance_core` đã gom `order_analytics`, `order_fee_details`, return ledger và Ads snapshot vào API `/api/order-analytics/finance-core`
  - `order_finance_core` đã có snapshot D1 `marketplace_order_finance_daily_snapshots` để báo cáo ngày/tháng đọc lại từ core
  - Lazada Finance/LazPay adapter đã nối route `/api/income/lazada/transactions`, `/api/income/lazada/payout-status` và nguồn `lazada.finance.transaction.details.get` vào `order_finance_core`
  - Dashboard lợi nhuận đã sửa `Tổng Phí Sàn` để không hiện 0 khi bucket chi tiết chưa tách đủ nhưng `orders_v2.fee` đã có tổng phí thật
  - Dashboard lợi nhuận 2026-05-09 đã nối lại bucket `Tổng Phí Sàn` với `order_fee_details` và `marketplace_ads_campaign_snapshots`; phần chưa tách chỉ còn là đơn chưa có Payment/Finance detail, không phải toàn bộ phí sàn
  - Profit Dashboard 2026-05-09 đã tách rõ thêm bucket phí đóng gói/vận hành/labor, chuẩn hóa `cancel_reason_vi` cho lý do hủy tiếng Việt, đổi `Doanh thu Tháng` thành `Doanh thu Năm` theo `report_month`, thêm KPI ADS/hoàn/vốn/vận hành/thuế và gom bộ chọn nhiều shop thành nhãn số lượng shop đã chọn
  - Profit Dashboard 2026-05-11 đã sửa bộ lọc `platform + shop + from/to` cho `/api/dashboard`, tránh lỗi D1 khi query có join; KPI chính đổi sang `Đơn Hoàn Thành`, còn `đơn hợp lệ chưa hủy/hoàn` hiển thị ở dòng phụ để đối chiếu ShipXanh không bị nhầm khái niệm
  - Profit Dashboard 2026-05-12 đã đổi KPI chính về `Đơn bán hợp lệ = tổng đơn - hủy - hoàn`, chuyển `Phí Đóng Gói` từ cost setting sang `Tổng Phí Sàn`, giữ `Chi Phí Vận Hành` không trừ đóng gói lần hai, tách KPI render/core để các file liên quan dưới 20KB, và re-upload 8 file báo cáo 2026-04 bị parser sai. Production Worker `57ac9df6-0b20-4fa0-b8f6-e7a55ae45e24`, Frontend `49e1d120-ec24-4a57-9f38-a768c8c3324f`; Chrome profile `ProductionAdminTest` đã kiểm Dashboard, Report Upload và mobile 390px OK.
  - `Lãi ròng API` 2026-05-13 đã sửa đúng luồng Shopee Payment/Escrow cho đơn hoàn và đơn thiếu Payment API: tách `order-analytics` thành core nhỏ dưới 30KB, giữ đúng dấu âm `escrow_amount`, tự sync thêm `get_escrow_detail` khi bấm `Đồng bộ Payment + tính lại`, và chặn trừ hoàn/vốn lần hai nếu Payment đã net hoàn. Production Worker `be93c0f5-92ef-46b8-b57f-75e3ca921021`, Frontend `4f1bbcfe-06d3-4032-8fdc-f5e4f7d71e54`; kiểm production đã chốt `2605127JX9N4N6 => -1.620đ`, `RETURN_REFUND`, `cost_of_goods=0` và `260513A4HT5Q1Y => thực nhận 62.175đ`, `lãi 33.675đ`.
  - `Lãi ròng API` 2026-05-14 đã thêm core suy luận đơn Shopee doanh thu `0` nhưng hoàn/trả toàn phần: chỉ giữ phí hoàn/trả `1.620đ`, nhả vốn và không phân bổ ADS khi chưa có Payment/Escrow thật. Production D1 đã rebuild Shopee tháng 04 và kiểm `260411HCTWXDA7`, `260413MTSAS0M6`, `260414R8K8K8DF`, `260415U2XXPFNK` đều còn `net_profit=-1.620đ`, `cost_of_goods=0`, `ads_cost_allocated=0`; top SKU/đơn âm tiền không còn nhân toàn bộ lỗ vào từng SKU khi thiếu tỷ lệ doanh thu dòng.
  - Profit Dashboard 2026-05-14 đã sửa tab `Theo Báo Cáo Sàn` dùng doanh thu báo cáo ròng đã trừ hoàn/hủy, đồng thời hiện `DT báo cáo gốc`, `Hoàn/hủy đã trừ`, `DT đơn import`, `Chênh lệch` và chi tiết theo shop giống tab import. Production tháng 04 trả `gross=190.788.888đ`, `net=185.135.857đ`, `refund=5.509.000đ`, `6` shop; Chrome profile `ProductionAdminTest` đã kiểm UI thật không còn shop sinh tự động `Shopee 166563639`.
  - 2026-05-13 đã tách `shopee_status_core` tại `apps/worker-api/src/core/orders/shopee-status-core.js`: Shopee `COMPLETED` không còn bị `return_status` phụ ghi đè thành Hoàn; import file đã tách parser theo sàn và chặn nhãn generic `Trả hàng/Hoàn tiền` làm phình KPI Hoàn. Đã deploy Worker `b7ead65c-bccc-4e5e-ab1d-a500358c82ff` và frontend/static assets `3c3b8947-48a1-4215-a7d6-ad13d7a1fdad`. Dữ liệu tháng 04 shop `phambich2312` còn cần file đơn gốc đầy đủ để sửa chính xác từng mã đơn theo ảnh ShipXanh.
  - Top SKU trong `Lãi ròng` đã tách tab `SKU cần xử lý`, `Đơn âm tiền`, `Tổng quan phí/vốn`; đơn âm tiền đọc chi tiết từ `order_analytics/order_items` để hiện SKU, tên sản phẩm, ảnh, giá vốn, CPO và hoàn tiền
  - `Order API phase 1` đã có workspace riêng trong Trung tâm API nâng cao, gom đơn cần theo dõi theo shop/sàn và tách rõ shop `có API` với shop `không có API`
  - Nút `Làm mới order phase 1` chỉ đồng bộ đơn/trạng thái/tracking, không gửi lệnh ghi thật; link `Xem khu order phase 1` nhảy thẳng tới khu dữ liệu để giảm kéo trang trên mobile; production đã kiểm bằng API action giới hạn `chihuy2309`, `limit=3` và Chrome CDP trên `oms-dashboard.html#api-advanced`
  - `Order API phase 2` đã có workspace/module riêng trong Trung tâm API nâng cao để phân loại thao tác có guard: dry-run Shopee `ship_order/mass_ship_order`, đơn hủy cần chọn hướng, đơn thiếu tracking và shop không API
  - Action `preview_order_phase2` đã deploy production, trả `dry_run=true`, `sent_to_shopee=false`; kiểm bằng API action giới hạn `chihuy2309`, `limit=20` và Chrome CDP trên `oms-dashboard.html#api-advanced`
  - `Số dư doanh thu` đã bổ sung Shopee Payment `get_escrow_list`, `get_escrow_detail`, `get_escrow_detail_batch`, `get_payment_method_list`, `get_payout_detail`
  - `Số dư doanh thu` 2026-05-09 đã tách tab `TTLK / giảm Shopee`: backend đọc `fee_affiliate` và raw escrow `voucher_from_shopee`, `shopee_discount`, `coins` từ `order_fee_details`; UI lọc được `11` đơn có TTLK và `187` đơn có giảm từ Shopee trên production, không dùng cost setting
  - Lazada Finance đã sửa đúng `/finance/transaction/details/get` và thêm `/finance/transaction/accountTransactions/query` theo POST; UI tách mục ngang để không kéo một trang dài
  - TikTok Finance/payout chưa đưa vào số dư doanh thu vì repo chưa có endpoint chính thức đã xác thực; không tạo số fallback từ đơn hàng hoặc cost setting
  - OMS phase 1 `phí sàn API-first` đã deploy: popup phí đọc `fee_breakdown` từ backend, tách rõ `Phí sàn từ API`, `Thuế/khấu trừ từ API`, `Chi phí nội bộ`, `Ước tính còn thiếu`
  - OMS 2026-05-09 đã thêm nhóm đối soát `Giảm giá / TTLK / ADS` ngay trong popup phí từng đơn: Shopee đọc voucher/giảm giá từ raw escrow `order_fee_details.raw_data`, TTLK/ADS đọc từ `fee_affiliate`/`fee_ads`; phần nào API chưa trả thì hiện `Chưa có` và ghi rõ cost setting chỉ là ước tính.
  - Cleanup production `POST /api/orders/cleanup-fee-phase1` đã quét `9578` đơn và cập nhật `1404` đơn bị lệch giữa `orders_v2` cũ với breakdown phase 1
  - `calcProfit()` legacy và các route cũ `orders / api-sync / dashboard priceCalc` đã đổi sang dùng chung source of truth phase 1 từ `order-fee-phase1-core`
  - Refactor 2026-05-13 đã tách `api-sync.js` thành wrapper và module theo `common`, `shopee`, `lazada`, `ads`, `finance`, `orders`, `products`, `returns`; toàn bộ file trong cụm mới dưới 30KB, Worker production version `819744c3-0b4a-47fa-8758-baf7bcccf2e1` đã kiểm API đọc an toàn.
  - Cron API sync 2026-05-14 đã đổi sang quét tất cả shop API theo batch nhẹ cho đơn và trạng thái, không xoay vòng một shop duy nhất; shop không API không bị gắn nhãn đồng bộ API và vẫn đi import/browser có kiểm soát.
  - API order sync/realtime 2026-05-14 đã sửa lỗi shop có API không kéo đơn do order sync gọi token cũ trực tiếp và thiếu binding `feeDetailToPayload` sau khi tách module; Shopee/Lazada order sync/status chuyển sang helper refresh token theo shop, diagnostic ghi `last_order_sync_*`, `last_order_status_sync_*`, webhook và realtime mode. Worker production `6968a6dc-b246-4d0f-b30a-247080cc810c`, Frontend `890e5a93-6333-4ec1-acb5-fd30dd4ee9b3`; production smoke đã kéo Shopee `3/3` shop API, Lazada `1/1` shop API, status sync OK và UI `Kết nối API` hiển thị `KÉO ĐƠN OK`, `TRẠNG THÁI OK`, `REALTIME Fallback polling`.
  - OMS đã tách `IN_CANCEL` thành tab con `Khách Yêu Cầu Hủy`, không tính là `CANCELLED` cho tới khi người bán xác nhận.
  - Route `POST /api/orders/buyer-cancellation/decide` đã nối Shopee `handle_buyer_cancellation` và Lazada `reverse/cancel/seller/decide` ở chế độ có guard: bắt buộc đơn OMS đang `IN_CANCEL`, bắt buộc xác nhận rõ, thiếu dữ liệu thì không gửi lệnh lên sàn.
  - Hoàn/trả đã có hồ sơ khiếu nại nội bộ `return_complaint_cases`: OMS tách tab `Đang Khiếu Nại`, gom video đóng gói/tem/mã return/reverse và lưu trạng thái `needs_evidence / ready_to_send / marketplace_processing / manual_required / marketplace_replied / error`.
  - Shopee có API đã nối bước gửi chứng cứ qua `/api/v2/returns/upload_proof`: chỉ gửi khi có `return_sn`, có video đóng gói và người vận hành bấm xác nhận; trạng thái OMS chuyển `Sàn đang xử lý`.
  - Lazada/shop không API mới tạo hồ sơ + link video để thao tác tay; chưa đánh dấu đã gửi API nếu chưa nối endpoint upload chứng cứ chính thức.
  - Production 2026-05-08 đã deploy Worker `c0546897-4da6-4884-8c2e-5cac40232f7c` và Frontend `87a8995d-8da1-4685-823b-7047bec2306c`; kiểm bằng đơn test `CODEXRET20260508A01`: quét tem/video OK, quét nhận hoàn OK, tab `Đang Khiếu Nại` OK, guard thiếu `return_sn` chặn gửi khiếu nại giả lên Shopee.
  - OMS 2026-05-09 đã đưa nút `Đồng ý hủy` / `Từ chối hủy` vào ngay dòng đơn `IN_CANCEL`, vẫn dùng guard `/api/orders/buyer-cancellation/decide`; đồng thời chặn ô tìm kiếm bị browser autofill thành tài khoản như `shopee_reviewer` sau refresh.
  - OMS 2026-05-09 đã gom đúng vòng đời hoàn/trả vào tab `Hoàn Hàng`: `Tất Cả 254`, `Yêu Cầu Trả Hàng 59`, `Đang Hoàn Về Shop 58`, `Shipper Đã Trả Hàng 70`, `Đã Nhận Đơn Hoàn 67`, `Đang Khiếu Nại 1`, `Thất Lạc 0`; API danh sách và badge cùng đọc logic `order_type=return` + trạng thái hoàn thực tế.
  - OMS 2026-05-09 đã bỏ panel logistics tổng ở đầu trang, đưa `Hành trình đơn hàng`, kiểm tem, tìm video, quét/nhận hoàn và khiếu nại vào drawer theo từng dòng đơn; production Frontend `74b0e310-7f20-42e3-8dcc-e1e1b2dcdb30` đã kiểm mở drawer, kiểm tem thật và không còn `#logisticsWatchPanel`.
  - OMS 2026-05-09 đã sửa lệch số lượng tab con `Chờ Xử Lý`: `/api/orders/badges` đếm cùng logic cha/con với `/api/orders`; production Worker `6a9846ea-ea74-4ec6-96af-ed7fc6ced18c` và Frontend `eb7cd990-200e-45b7-8c05-d0eb4ce889ed` đã kiểm `Đã Xử Lý 5` khớp `Tổng 5 đơn`.
  - OMS 2026-05-09 đã có `customer_risk_core` phase 1: dựng hồ sơ khách hay hoàn/không nhận từ D1, thêm bộ lọc `Khách rủi ro`, `Rủi ro cao`, `Hay trả hàng`, `Hay không nhận` và badge cảnh báo ngay trên dòng đơn; production đã rebuild được `371` hồ sơ, `25` đơn cảnh báo và `11` đơn rủi ro cao.
  - OMS 2026-05-09 đã nâng cấp `Kho tem in`: UI có chọn tất cả trang, chọn tem lỗi, tải lại từ sàn, tải lại tem lỗi trang này, lọc Enter; `/api/labels/status` trả `api_connected/refresh_mode`; shop có API tải lại qua endpoint sàn, shop không API tạo job `refresh_label` cho Radar/Chrome local ở chế độ `download_only`, không tự đổi trạng thái đơn. Production Frontend `831522e1-2bbd-4c56-ad95-7417fd91697c` và Worker `f77c3efe-eee4-4e2e-8afc-fb3ef2e4080e` đã kiểm tiếng Việt không lỗi font, job no-API `260401MH05JSEW` kết thúc `failed` có lý do thay vì treo `processing`.
  - Shopee Kho tem in 2026-05-11 đã vá bot khi Seller Center đổi giao diện/nút in: nếu đơn đã xử lý nhưng chỉ hiện `Chuẩn bị hàng`, job `refresh_label` bấm tạo lại tem rồi bắt PDF, upload R2 và vẫn không tự đổi trạng thái OMS khi `download_only=true`. Radar tự quét mỗi 60 giây, đơn Shopee đã xử lý quá 1 phút mà thiếu PDF sẽ tự tạo job `refresh_label`; job thật `464` đã hoàn tất cho `2605103NWWV4R4` và `2605103GCHMR0T`, `/api/labels/status` trả `has_label=true`. Bot cũng lưu screenshot/HTML/ticket khi phát hiện selector Shopee đổi, để gửi lỗi kèm bằng chứng qua inbox Telegram/Codex.
  - TikTok 2026-05-09 đã sửa luồng `refresh_label` qua Radar: processor đọc đúng payload `{ order_ids, download_only }`, không nhầm khóa payload thành mã đơn, bấm đúng dòng đơn `In giấy tờ` -> `Nhãn vận chuyển (A6)` -> `In` -> `Tiếp tục in`, chỉ tải lại tem và upload R2 khi `download_only=true`, không tự đổi trạng thái sang `Đã đóng gói`; kiểm thật job `431` cho đơn `583937967333738299` đã hoàn tất và `/api/labels/status` trả `has_label=true`; OMS production bấm `Tem` thấy `Tem hợp lệ`, bấm `Đánh dấu đã đóng gói` thành công.
  - TikTok 2026-05-09 đã vá tiếp luồng tải lại tem khi Seller Center đổi hành vi nút in: bấm chuột thật vào `In giấy tờ`, chọn lại `Nhãn vận chuyển (A6)` nếu nút `In` bị khóa, dọn popup lỗi giữa các đơn, bắt PDF qua popup/iframe/network/download và fallback qua trang `Nhãn vận chuyển`. Kiểm thật profile `0909128999` đã lưu R2 cho `583926465542653699` và `583927560935409144`; riêng `583925370138231954` đã `Đang trung chuyển` và TikTok không còn trả tem qua UI/kho nhãn nên vẫn `not_found`.
  - Kho tem in 2026-05-09 đã bỏ phần `Tên shop/ký hiệu`, `Vị trí dấu chữ` và cấu hình dấu chữ theo từng sàn vì làm xấu tem; core gộp PDF không còn vẽ badge chữ shop/sàn, chỉ giữ logo, nhắc quay video và hotline. Frontend production `f76b7921-2cb4-4513-a326-04a66ff93a96`.
  - Kho tem in 2026-05-09 đã đổi preview mẫu in sang dùng tem thật từ `order_labels`/R2 theo từng sàn; frontend lấy danh sách tem OK rồi thử mở file thật, chỉ file trả HTTP 200 mới được dùng làm mẫu, không còn dựng lại tem giả. Kiểm thực tế phát hiện record Lazada `524852422408031.html` bị `not_found` và đã chuyển thành tem lỗi. Frontend production `20e34476-45a9-4663-8bab-7aa6f76372d9`.
  - OMS 2026-05-09 đã sửa 3 vùng thao tác trong `Tùy chỉnh phiếu giao hàng`: công tắc watermark bật/tắt thật, `+ Thêm mẫu` tạo dòng mẫu mới, và bấm cả hàng mẫu để mở setting lớp; production Frontend `8b79a8b5-787a-46c7-b98a-721f1dcaa357` đã kiểm thao tác thật và console không lỗi.
  - Lazada Kho tem in 2026-05-09 đã sửa endpoint tải tem: `/order/document/get` chỉ giữ làm fallback vì production trả file bị che, luồng chuẩn chuyển sang Fulfillment `POST /order/package/document/get` (`PrintAWB`) với `package_id` lấy từ `/order/items/get`; production Worker `75e41146-48c8-45f0-afb8-dce605ea2a80` đã tải lại thành công hai tem Lazada `524852422408031` và `524729216304224` thành PDF thật, `/api/labels/status?platform=lazada` còn `2/2` tem OK, `0` tem lỗi.
- `Đang làm dở`
  - `order_transport_core`
  - `order_time_core`
  - `order_status_core`
  - Lazada Finance transaction detail đã deploy nhưng production app đang bị chặn quyền `App does not have permission to access this api`
  - đối soát payout/statement theo kỳ và dọn sâu thêm bucket Lazada Finance khi app production có đủ quyền transaction detail/accountTransactions
  - rà và nối TikTok Shop Finance/payout khi có tài liệu/quyền chính thức, sau đó đưa vào cùng `order_finance_core`
- `Chưa làm`
  - đối soát payout/thuế đầy đủ theo statement chính thức

##### Checklist phase tiếp theo

- [x] Dọn dữ liệu bẩn `orders_v2` bị lẫn `manual_reference` với `api_sync`
- [x] Tách/giảm tải `refresh_returns`
- [x] Đồng bộ riêng `Shopee returns` vào ledger riêng
- [x] Đồng bộ riêng `Lazada reverse/return` vào ledger riêng
- [x] Nối `return_reverse_core` vào `profit-dashboard` (đã kiểm UI production sau đăng nhập)
- [x] Nối `order_finance_core` vào báo cáo ngày/tháng
- [x] Khóa OMS phí sàn theo phase 1 `API-first` và cleanup dữ liệu lệch trên production
- [x] Thêm ghi chú tiếng Việt trong UI về nguồn dữ liệu API / browser / import / manual
- [x] Sửa dashboard lợi nhuận hiển thị tổng phí sàn từ `orders_v2.fee` khi bucket phí chưa tách đủ
- [x] Tách chi tiết phí sàn, lý do hủy tiếng Việt và doanh thu năm theo tháng trong Profit Dashboard
- [x] Tách Top SKU lãi ròng thành tab con và thêm bộ lọc đơn âm tiền có SKU/sản phẩm/giá vốn/CPO
- [x] Sửa đơn Shopee hoàn/trả doanh thu 0 để chỉ giữ phí hoàn/trả thật/suy luận, không giữ vốn hoặc ADS khi đã hoàn toàn phần
- [x] Sửa tab `Theo Báo Cáo Sàn` dùng doanh thu ròng sau hoàn/hủy và hiển thị chi tiết theo shop
- [x] Bổ sung endpoint Shopee escrow/payout detail/payment method và Lazada account transactions vào `Số dư doanh thu`
- [x] Tách UI `Số dư doanh thu` thành các mục chức năng ngang, tải dữ liệu theo mục đang mở
- [x] Tách bộ lọc `TTLK / giảm Shopee` trong `Số dư doanh thu` từ `fee_affiliate` và raw Shopee escrow thật
- [x] Tách `IN_CANCEL` khỏi đơn hủy thật và thêm luồng xác nhận `Đồng ý hủy` / `Từ chối hủy` cho đơn khách yêu cầu hủy
- [x] Hiển thị `Đồng ý hủy` / `Từ chối hủy` ngay trên dòng đơn `IN_CANCEL`
- [x] Tạo `Order API phase 2` để preview dry-run thao tác có guard, tách rõ Shopee API / Lazada đọc-only / shop không API
- [x] Sửa kéo đơn API và realtime fallback polling: refresh token theo shop, báo lỗi thật lên UI, diagnostic shop API và cron một sàn mỗi lượt để tránh vượt quota subrequest
- [x] Thêm tab `Đang Khiếu Nại` cho đơn hoàn/trả và hồ sơ bằng chứng video đóng gói
- [x] Gom đúng vòng đời hoàn về shop vào tab con `Hoàn Hàng`
- [x] Nối Shopee `returns.upload_proof` ở chế độ bấm xác nhận, lưu trạng thái sàn đang xử lý
- [x] Chuyển hành trình/logistics khỏi panel tổng sang drawer theo từng đơn trong OMS
- [x] Sửa badge OMS để tab con `Đã Xử Lý` khớp `Tổng đơn` của bảng
- [x] Thêm cảnh báo khách hay hoàn/không nhận từ lịch sử D1 vào bộ lọc và dòng đơn OMS
- [x] Nâng cấp `Kho tem in` để tách shop API/browser, có chọn hàng loạt, tải lại tem lỗi và job no-API không treo
- [x] Tự tải lại tem Shopee cho đơn đã xử lý quá 1 phút nhưng thiếu PDF, có cảnh báo đổi giao diện kèm screenshot/HTML
- [x] Sửa TikTok `refresh_label` để tải lại tem qua Chrome helper không đọc sai payload và không tự đóng gói khi chỉ tải tem
- [x] Sửa TikTok `refresh_label` khi nút in đổi hành vi, bổ sung fallback trang `Nhãn vận chuyển` và bắt PDF từ network/download
- [ ] Nối Lazada upload chứng cứ/response flow chính thức cho reverse/return nếu endpoint và quyền app đủ
- [ ] Tự động đọc phản hồi khiếu nại sàn theo lịch, không chỉ bấm tay
- [ ] Rà TikTok Finance/payout chính thức trước khi cộng vào số dư doanh thu

---

#### 2. Sản phẩm, SKU, tồn kho, giá

##### Module endpoint liên quan

**Shopee**
- `Product`
- `Media`
- `MediaSpace`
- `AccountHealth`
- `Discount`
- `Voucher`
- `Bundle Deal`
- `Add-On Deal`
- `ShopFlashSale`
- `TopPicks`

**Lazada**
- `Product API`
- `Choice Customized API`
- `Cross Boarder Product API`
- `FBL API`
- `Seller API`
- `Content API`

##### Tính năng có thể làm

- Đồng bộ catalog thật từ sàn
- Đồng bộ `item / model / SKU / tồn / giá`
- Map `item_id / model_id / platform_sku -> internal_sku`
- So sánh tồn sàn với tồn nội bộ
- Tách rõ:
  - tồn bán được
  - tồn giữ chỗ
  - tồn đã chiếm
  - tồn bị campaign giữ
  - tồn theo từng warehouse
- Cảnh báo lệch tồn
- Cảnh báo gần hết hàng
- Audit bài đăng:
  - thiếu ảnh
  - thiếu cân nặng
  - thiếu thuộc tính
  - sai danh mục
  - có cảnh báo vi phạm
- Kiểm tra SKU đang nằm trong khuyến mãi
- Preview sửa giá / sửa tồn / tắt bài / sửa model trước khi đẩy thật
- Tạo/sửa/xóa bài đăng và model khi cần

##### Luồng shop có API

- Dùng `product_catalog_core`, `sku_identity_core`, `inventory_stock_core`
- Mọi thao tác ghi đi qua `product_write_guard_core`

##### Luồng shop không có API

- Chỉ tham chiếu tồn nội bộ, import file hoặc browser hỗ trợ có log
- Không gắn nhãn “đồng bộ API”

##### Trạng thái hiện tại

- `Đã xong`
  - `product_catalog_core`
  - `inventory_stock_core`
  - `sku_identity_core` bản đầu
  - Preview `listing/model write`
  - Audit cơ bản bài đăng
  - `inventory_stock_core` Lazada nâng cao đã có cột `stock_source_json`, `warehouse_stock`, `channel_stock`, `fbl_stock` và API `/api/products/inventory-stock-core`
  - Nối read-only Lazada FBL stock probe qua `/fbl/platform_products/get2`, `/fbl/stocks/getV3`, `/fbl/channel_stocks/get` khi gọi product sync với `include_fbl_stock=1`
  - Trang sản phẩm đã có panel `Review xấu theo sản phẩm`, đọc `/api/reviews/product-risk` và map review theo `item_id / SKU / tên sản phẩm`
  - ProductHub, parser Excel Shopee/Lazada/TikTok và Worker `/api/sync-variations` đã mặc định chỉ đồng bộ sản phẩm/phân loại có tồn kho `> 0`; dữ liệu hết tồn chỉ xem lại khi gọi rõ `include_out_of_stock=1`
  - Nút local `Bot Đồng Bộ SP Excel` đã tách đúng shop Shopee có API và chưa API: shop có API đi API không mở Chrome; shop chưa API dùng Chrome/browser và tự bám CDP nếu profile đang mở sẵn
  - Production đã kiểm `chihuy1984` qua API: sync `31/40` sản phẩm còn tồn, bỏ `9` sản phẩm hết tồn và `22` phân loại tồn `0`; endpoint mặc định sau sync `zero_or_less=0`
  - Local Chrome đã kiểm `phambich2312` chưa API: tải đủ 3 file Excel Shopee, ghép `76` sản phẩm / `137` phân loại còn tồn, bỏ `16` phân loại tồn `0`, endpoint mặc định sau sync `zero_or_less=0`
  - Local Chrome đã kiểm `khogiadungcona` chưa API: tải đủ 3 file Excel Shopee, ghép `72` sản phẩm / `127` phân loại còn tồn, bỏ `24` phân loại tồn `0`, endpoint mặc định sau sync `zero_or_less=0`
  - Local Chrome đã kiểm TikTok `0909128999`: tải export thật, xử lý nhiều template Excel, endpoint mặc định sau sync còn `148` dòng tồn `> 0`, khi gọi `include_out_of_stock=1` thấy tổng `234` dòng và `86` dòng hết tồn bị ẩn khỏi vận hành mặc định
  - Python local đã có core `profile_paths`: mọi luồng mở Chrome của bot dùng profile trong `E:/shophuyvan-python-automation/profiles/browser`, các profile bị tạo nhầm trên Desktop đã chuyển vào backup nội bộ và không còn chạy từ Desktop
  - TikTok product export đã có core gom theo job: mỗi ZIP tạo `runtime_jobs/tiktok_product_export/<shop>_<job_id>`, quét đệ quy template trong thư mục con, bỏ template rỗng, merge toàn bộ sản phẩm rồi mới sync một lần qua `ProductCoreHub`.
  - Kiểm dry-run bằng export TikTok thật đã lưu: `15` template gom thành `77` sản phẩm / `144` phân loại còn tồn, dự kiến `2` lô; test thêm template rỗng bỏ đúng `1` file.
  - UI `admin-products > Kết nối & Đồng bộ` đã tách 5 tab con `Tổng quan / Giá khuyến mãi / Bài đăng model / Kết nối API / Cảnh báo`, không còn dồn mọi tính năng thành một màn kéo dài.
  - Tab `Giá khuyến mãi` đã đổi sang bảng theo shop: tên sản phẩm, SKU sàn, giá gốc, giá KM hiện tại, ô nhập giá KM mới và tồn kho; phần nhập SKU thủ công chỉ còn trong mục nâng cao.
  - Tab `Bài đăng / model` đã đổi sang bảng bài đăng theo shop: tên sản phẩm, item ID, số SKU/model, giá đang bán, tồn và ô sửa tên mới; preview vẫn đi qua `product_write_guard_core`.
  - Modal `Đăng sản phẩm đa sàn` đã nối `marketplace_product_knowledge` vào preview/nháp để lấy đủ mô tả, ảnh, video, ngành hàng, thương hiệu, thuộc tính, cân nặng/kích thước nếu sàn có trả; UI tự điền form đăng và cảnh báo phần còn thiếu trước khi tạo nháp.
  - Production 2026-05-09 đã kiểm thật: nguồn Shopee `chihuy1984` tạo nháp `#1` lưu đủ `8` ảnh, video, ngành `101795`, `3` thuộc tính và cân nặng `0.15kg`; kích thước vẫn cảnh báo thiếu do nguồn sàn trả `0x0x0`.
  - Tab `Kết nối API` đã đổi sang thẻ shop gọn, mỗi thẻ gom sàn, shop, luồng xử lý, trạng thái API, kho lấy hàng và nhóm nút thao tác.
  - Production đã kiểm `admin-products#shops` version frontend `5e57e420-a20a-46a1-bd35-139cce287588`: tab giá tải `146` SKU `chihuy2309`, tab bài đăng/model tải `194` bài đăng, mobile `390px` không tràn ngang.
  - Sản phẩm/SKU 2026-05-14 đã thêm nút `Tạo sản phẩm` trên trang kho, sửa lưu metadata/giá để không gửi tồn kho khi core ShipXanh đang khóa tồn, và thêm core `Copy NB` tìm SKU nội bộ exact trước khi tạo mới. Production đã kiểm `1BOMACHPROK242` tồn tại trong `/api/products?search=BOMACHPROK242`, page tạo sản phẩm mở được, script `copy-internal-sku.js` đã override luồng cũ; phần preview bị chặn hiển thị rõ lý do bằng tiếng Việt.
  - App Python local đã sửa routing giá khuyến mãi Shopee theo API-first: `chihuy2309` và `chihuy1984` gọi Worker `/api/discounts/shopee/sync`, không mở Chrome; `phambich2312` và `khogiadungcona` mới dùng browser/Excel fallback.
  - Worker production đã kiểm Shopee Discount API read-only: `chihuy2309` đồng bộ `1` chương trình / `178` dòng sản phẩm-model; `chihuy1984` đồng bộ `1` chương trình / `179` dòng sản phẩm-model.
  - Parser Excel giá KM Shopee đã đọc header/cột linh hoạt hơn và tạo file upload copy `*_oms_gia_km.xlsx` thay vì ghi đè file gốc.
  - Parser TikTok đã nhận thêm cột `sale_price / discount_price / special_price / promotion_price` nếu template có giá sale thấp hơn giá gốc; TikTok vẫn chưa bật apply giá thật.
  - Cache TikTok production shop `0909128999` đã kiểm lại sau tối ưu: endpoint mặc định đang trả `148` variation và toàn bộ đều tồn kho `> 0`; `discount_price` đang `0` vì template hiện tại chưa có giá sale riêng.
  - Worker `/api/sync-variations` đã trả thêm `model_id` và filter được `platform` để phục vụ file upload giá KM TikTok.
  - Parser TikTok đã giữ lại `sku_id/model_id` từ template đồng bộ mới để không mất `SKU_id` bắt buộc của TikTok.
  - Python local đã có công cụ `oms_python/platforms/tiktok/promotion/tiktok_discount_template.py`: tạo file `Product Discount` TikTok từ mẫu TikTok + giá KM Shopee, có report dòng bị bỏ và hỗ trợ file `Tải xuống ID sản phẩm` `.xlsx/.csv/.zip` qua `--tiktok-id-file`.
  - Kiểm production luồng tạo file TikTok bằng file ID TikTok thật: `148` dòng TikTok còn tồn, `295` dòng Shopee, `272` dòng Shopee có giá KM dùng được; tạo được file upload `117` dòng, `31` dòng bị bỏ có lý do trong report.
- `Bị khóa an toàn`
  - `update_stock` lên sàn
  - `update_price` apply thật hàng loạt
  - `Up Giá KM` bằng app local cho shop Shopee có API; apply giá KM phải qua preview/queue trên web
  - Upload/apply file giá KM TikTok vẫn làm thủ công trên Seller Center, hệ thống chỉ tạo file và report trước
- `Đang làm dở`
  - map SKU phức tạp
  - đồng bộ promotion/violation sâu hơn cho đủ 2 sàn
  - production Lazada hiện chưa có FBL/platform product binding nên advanced rows vẫn `0`, đang rơi về `seller_quantity`
  - kiểm live lượt TikTok export kế tiếp trên Seller Center thật sau khi đã gom log theo job

##### Checklist phase tiếp theo

- [x] Đồng bộ catalog thật
- [x] Đồng bộ tồn/giá/SKU cơ bản
- [x] Chặn sản phẩm/phân loại tồn kho `0` ở API, Excel/browser và Worker mặc định
- [x] Kiểm thực tế TikTok `0909128999` sau khi chặn tồn `0`
- [x] Gom log/export TikTok theo một job và bỏ template rỗng
- [x] Chuẩn hóa profile Chrome local vào `E:/shophuyvan-python-automation/profiles/browser`
- [x] Sửa routing giá khuyến mãi Shopee: shop có API đọc bằng API, shop chưa API mới dùng browser/Excel
- [x] Audit bài đăng cơ bản
- [x] Preview ghi bài đăng/model
- [x] Đăng đa sàn dùng nguồn bài đăng đầy đủ: ảnh, video, ngành hàng, thuộc tính và logistics từ snapshot API
- [x] Rút gọn UI `Kết nối & Đồng bộ` thành tab con và bảng trực quan theo shop
- [x] Tạo core file upload giá KM TikTok từ giá Shopee, có guard thiếu `SKU_id`
- [x] Thêm tạo sản phẩm mới, sửa lưu SKU/metadata không đụng tồn kho khóa, và sửa `Copy NB` để map SKU nội bộ exact thay vì báo duplicate sai
- [ ] Mở rộng `sku_identity_core` cho combo/multi-mapping khó
- [x] Đồng bộ `Lazada multiWarehouseInventories / channelInventories / FBL stock` (core/cột/route/FBL probe đã deploy; production hiện chưa có dòng advanced vì shop chưa trả warehouse/channel/FBL binding)
- [ ] Dashboard lệch tồn dùng chung cho Shopee + Lazada + TikTok
- [ ] Promotion-aware stock/price impact
- [ ] Mở `apply thật` cho giá theo quyền vai trò
- [ ] Tiếp tục giữ khóa `update_stock` cho tới khi chốt luồng ShipXanh

---

#### 3. ADS và affiliate / campaign marketing

##### Module endpoint liên quan

**Shopee**
- `Ads`
- `AMS`

**Lazada**
- `Sponsored Solutions API`
- `Lazada Wallet Corporate Top-up API`

##### Tính năng có thể làm

- Dashboard campaign / adgroup / shop theo ngày, tháng
- Lịch sử snapshot chi phí, click, impression, doanh thu ADS
- Cảnh báo spend cao nhưng ROAS thấp
- Preview sửa budget / trạng thái / keyword
- Log request id từng lần đẩy lên sàn
- Gợi ý:
  - budget
  - keyword
  - ROI target
  - item nên chạy ads
- Auto top-up ví quảng cáo
- Kiểm tra trạng thái ký tài khoản ADS
- Đọc sản phẩm đang nằm trong Shopee Open Campaign qua `get_open_campaign_added_product`

##### Luồng shop có API

- Dùng `ads_campaign_guard_core`
- Shopee và Lazada có core riêng phía adapter, UI dùng chung

##### Luồng shop không có API

- Chỉ tham chiếu snapshot nội bộ hoặc import
- Không mở nút apply thật

##### Trạng thái hiện tại

- `Đã xong`
  - Trang ADS riêng
  - 2026-05-24: Trang ADS chính đã đổi sang UI vận hành ra quyết định, first viewport chỉ còn tổng chi, hiệu quả, SKU cần xử lý, việc cần làm và bảng/card SKU; module kỹ thuật không còn lộ đầu màn hình.
  - 2026-05-24: `/api/ads/dashboard` trả read-model enrich từ ADS Core, Product Core, Warehouse Core, Finance Core và Promotion Core; UI chỉ render `decision_cards`, `recommendation`, `profit_after_ads`, `current_cost`, `available_stock`, không tự tính nghiệp vụ.
  - 2026-05-24: `POST /api/ads/sync-campaigns` trả log vận hành `job_id/scanned_count/updated_count/unchanged_count/empty_count/failed_count/core_readback_ok` để màn hình Kéo ADS không chỉ báo cache/loading; empty campaign range không tính là lỗi API.
  - 2026-05-24: Production pass bằng Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`; Kéo ADS `job_id=ads_sync_1779611291216`, quét `3024`, cập nhật `3024`, lỗi `0`, `core_readback_ok=true`; desktop/tablet/mobile không tràn ngang và drawer SKU mở được.
  - Trang ADS đã chia thành các page con `Tổng quan / Guard ADS / TopPicks / Discount / Khuyến mãi sàn` để giảm kéo trang dài
  - Guard ADS đã chia thêm tab con `Quy trình chuẩn / Shop / API / Preview thao tác / Log đối soát`, có checklist thao tác đúng thứ tự để người vận hành biết cách check ADS trước khi đẩy thật
  - Guard preview `budget / trạng thái / keyword`
  - Refactor 2026-05-13 đã tách ADS frontend theo core tự trị: `ads.js` chỉ còn loader, logic nằm trong `apps/fe/js/dashboard/ads/`, CSS riêng ở `apps/fe/css/ads/ads-page.css`, `ads.html` dưới 30KB; production version `d84c66ad-5db2-4b01-9ce4-97450a6bc025` đã kiểm desktop/mobile.
  - Log request/preview ADS
  - Trang ADS đã có panel `Review xấu trùng ADS` và cột `Review` trong bảng SKU/campaign, đọc chung `review_core`
  - OMS Dashboard / Trung tâm API đã có action đọc `get_open_campaign_added_product` ở chế độ read-only
- `Đang làm dở`
  - phân tích sâu campaign/adgroup theo từng sàn
- `Bị chặn bởi quyền/app`
  - Shopee AMS Affiliate/Open Campaign có thể trả lỗi nếu shop chưa đồng ý AMS T&C hoặc app thiếu quyền `Affiliate Marketing Solution Management`
- `Bị khóa an toàn`
  - bật/tắt ADS thật trực tiếp nếu chưa đi qua Guard/admin confirm; action giảm/tắt trên UI vận hành hiện chỉ mở Guard/preview.

##### Checklist phase tiếp theo

- [x] Tách ADS thành page riêng
- [x] Chia ADS thành page con để thao tác gọn hơn trên desktop/mobile
- [x] Làm `ads_campaign_guard_core`
- [x] Gom lỗi token và luồng refresh token
- [ ] Mở UI keyword thân thiện cho Shopee
- [ ] Batch adgroup/campaign guard cho Lazada
- [ ] Auto top-up ví Lazada
- [x] Nối read-only Shopee `get_open_campaign_added_product` vào Trung tâm API
- [ ] Mở affiliate/open campaign analysis sâu khi shop đủ quyền và có dữ liệu AMS
- [ ] Chỉ cho `apply thật` khi đủ endpoint ghi + role phù hợp

---

#### 4. Video và media

##### Module endpoint liên quan

**Shopee**
- `Video`
- `Media`
- `MediaSpace`

**Lazada**
- `Media Center API`

##### Tính năng có thể làm

- Quản lý thư viện video
- Đăng video mới
- Sửa tiêu đề/mô tả/video info
- Xóa video
- Chọn ảnh cover
- Dashboard hiệu quả video
- Trend theo ngày
- Top video
- Top sản phẩm kéo đơn từ video
- Audience / demographics
- Gắn video vào phân tích sản phẩm
- Kiểm tra quota video
- Gắn `video_id` vào tạo/sửa sản phẩm

##### Luồng shop có API

- Shopee: `video_library_core` + `video_analytics_core`
- Lazada: `video_library_core`, ưu tiên upload/media trước analytics

##### Luồng shop không có API

- Chỉ tham chiếu `Kho video đóng gói`
- Không giả lập upload API

##### Trạng thái hiện tại

- `Đã xong`
  - `dashboard_video.html`
  - Capability matrix API / không API
  - Shopee video center UI
  - Shopee Video API đã tách app/token riêng khỏi Shopee API chính: `/api/auth/shopee/video/url`, `/channels/shopee/video/callback`, lưu `video_partner_id/key`, `video_access_token`, `video_api_user_id`, trạng thái test quyền
  - Màn Kết nối API sàn có khối `Shopee Video API` riêng, dashboard video khóa sync/upload/sửa/xóa nếu chưa Test quyền video OK
  - Production đã kiểm trạng thái an toàn khi shop `chihuy1984` chưa lưu key video: UI mobile không tràn ngang, route connect trả `missing_shopee_video_app_config`, sync video không gọi API thật và trả cảnh báo thiếu Partner ID/Key video
  - Production 2026-05-08 đã sửa guard `user_id`: không dùng `shop_id/shop token` để gọi Shopee Video User API; nếu token sai loại thì test quyền báo rõ thiếu `user_id video` thay vì alert `Invalid access_token`.
  - Shop `chihuy1984` đã authorize lại bằng app Shopee Video, nhận `video_api_user_id`, bấm `Test quyền video` OK và `/api/video/capabilities` trả `video_sync_mode=api_live`, `video_ready=1`.
  - Đồng bộ đọc an toàn `POST /api/video/sync` cho `chihuy1984` trả `ok_count=1`, lưu `60` video library và `1` dashboard snapshot; `dashboard_video` production chọn đúng shop `chihuy1984`, cache đọc lại `60` video, mobile 390px không tràn ngang.
  - UI mobile 2026-05-08 đã rút gọn thành tab con `Tổng quan / Thư viện / Chi tiết / Upload / Tự động / Shop`; modal kết nối shop cũng tách `Cấu hình` và `Kiểm tra` cho Shopee Video API.
  - Hàng đợi upload video theo giờ đã có core D1 `marketplace_video_upload_queue`, file nguồn lưu R2, route tạo lịch/xem log/hủy/dry-run và cron 5 phút chỉ chạy job đã đến giờ.
  - Production đã kiểm tab `Tự động` mobile 390px cho `chihuy1984`: dry-run trả `0` job đến hạn, tạo job test xa tương lai rồi hủy ngay thành công, không đăng video thật lên Shopee; job test đã được dọn khỏi D1 sau kiểm thử.
  - Giao diện quản lý video production đã đổi sang bảng `Video đã đăng` giống Seller Center, mặc định hiện 20 dòng/lượt, PC/mobile không tràn ngang và body mobile giảm từ hơn `43.000px` xuống khoảng `4.307px`.
  - Các tab `Phân tích`, `Chi tiết`, `Upload`, `Lịch upload` đã chuyển sang layout bảng gọn: ảnh cover nhỏ, form upload theo hàng, preview/log lịch upload dạng bảng; tab `Phân tích` có bộ lọc/sắp xếp theo `Doanh số`, `Đơn đặt`, `Lượt xem` và ngưỡng tối thiểu.
  - UI 2026-05-08 đã gộp `Upload` và `Lịch upload` thành một tab `Đăng video`; trong tab chọn `Đăng ngay` hoặc `Hẹn giờ đăng`, log queue vẫn nằm cùng màn, URL cũ `view=automation` tự chuyển về tab này.
  - Khối phân tích đã có fallback: nếu Shopee chưa trả hiệu suất video theo doanh số/đơn, bảng `Video theo hiệu quả` dùng thư viện video để vẫn hiện lượt xem; insight SKU/video có nút thao tác và không còn chồng chữ.
  - KPI tổng tab `Phân tích` đã fallback từ `trend_json` khi Shopee trả `overview_json` rỗng; demographics rỗng không còn dựng 4 ô trống mà hiển thị cảnh báo nguồn dữ liệu gọn.
  - Bảng `Video theo hiệu quả` đã gọn lại: tiêu đề clamp 2 dòng/tối đa 92 ký tự hiển thị, pill tín hiệu không còn phình lớn.
  - Form `Đăng video` đã có meter tiêu đề `118` ký tự, nút `Gợi ý AI` qua Gemini/fallback OMS, và kiểm metadata file để chặn video ngoài giới hạn `1-180 giây` trước khi gửi upload.
  - AI tiêu đề bắt buộc có `#shophuyvan`, backend tự gắn hashtag chuẩn và form có guard so sánh video đã đăng để cảnh báo/tránh đăng lại video giống.
  - Luồng `Đa shop` đã tách riêng chiến dịch video: một `campaign_video_key`, một file gốc lưu R2 một lần, mỗi shop tạo một queue job riêng với tiêu đề, hashtag, sản phẩm gắn kèm, giờ đăng và trạng thái guard riêng.
  - Preview đa shop kiểm trước token/quyền Shopee Video, thời lượng, `#shophuyvan`, sản phẩm trong catalog từng shop, video giống trong thư viện và job đang chờ để phân nhóm `Chờ đăng / Thiếu API video / Video gần giống / Đã đăng / Đăng lỗi`.
  - Luồng `Đa shop` 2026-05-08 đã tách tiếp shop chưa API: preview trả `manual_upload`, UI có nút copy nội dung đăng tay và link Shopee Creator Center `https://banhang.shopee.vn/creator-center/video-upload/upload`; khi tạo chiến dịch, shop có API tạo queue, shop chưa API chỉ lưu log `manual_upload_multi_shop_campaign`, không gắn nhãn đồng bộ API.
  - Phase 1+2 2026-05-12 đã bắt đầu tách code video đa shop theo thư mục tính năng: picker sản phẩm ra `apps/fe/js/video/multi-shop/product-picker.js`, CSS đa shop ra `apps/fe/css/video/multi-shop.css`, catalog backend ra `apps/worker-api/src/core/video/catalog-core.js`; `/api/sync-variations` đã nối lưu thêm `marketplace_product_knowledge`/snapshot đúng `platform + shop` để shop không API dùng catalog riêng từ Chrome/local helper, không fallback link/item shop khác. Production đã deploy Worker `88f90a06-02f0-4efb-a3bd-1c663d980429` và Frontend `5067719d-7089-406f-a41b-e98ec72ed8d5`; UI thật xác nhận `khogiadungcona` gắn được K262 của chính shop, không hiện link K263 của shop khác, còn `chihuy1984` vẫn gắn được K263 từ catalog riêng.
  - Profile Verification 2026-05-12 đã bổ sung Lazada live proof vào `shopee-review.html`: trang reviewer hiển thị `Lazada live + Shopee pending`, đọc capability/library/quota Lazada bằng GET an toàn, production xác nhận `1/1` shop Lazada API live là `kinhdoanhonlinegiasoc@gmail.com`, quota endpoint OK; deploy Frontend `52e3c5c8-3038-4793-8f58-c5f85bb65f37`.
  - Production 2026-05-08 đã sửa lỗi `Lưu thông tin video` trong tab `Chi tiết`: backend không gửi đồng thời `video_upload_id` và `post_id` vào Shopee detail, route detail luôn trả JSON/CORS, frontend không để lỗi refresh phụ ghi đè trạng thái lưu thành công, cache core vẫn giữ tiêu đề đã sửa nếu Shopee detail trả dữ liệu cũ trong vài giây đầu.
  - Production 2026-05-08 đã sửa lỗi `cover 0 is illegal`: frontend không gửi cover rác, backend tự fallback cover hợp lệ từ cache/thư viện/Shopee `get_cover_list` trước khi gọi API sửa video; đã bấm lưu thật trên `chihuy1984` và HTTP `200`.
  - Production 2026-05-08 đã sửa lỗi sửa liên tiếp nhiều video: frontend reset cover/sản phẩm/form theo video mới, backend chỉ dùng cover thuộc đúng `video_upload_id`; đã test chuyển từ `vn-11110122-6v8go-mfygtcatbqj170` sang `vn-11110122-6v8gq-mhvjs56fzqip4b` rồi bấm lưu thật HTTP `200`.
  - Shop chưa API 2026-05-08 đã có job Chrome local `browser_upload_required`: helper mở đúng profile, tải file từ R2, mở Shopee Creator Center, upload/điền caption nếu đã login và dừng ở preview; nếu chưa login thì ghi `browser_login_required`, không bấm đăng thật.
  - Shopee Go Live 2026-05-08 đã có trang `shopee-review.html` cho tài khoản `shopee_reviewer`: sau login vào thẳng Review Mode, đọc capability/video/webhook live, mở được `dashboard_video`, và role reviewer bị chặn mọi lệnh ghi bằng `403`.
  - Production 2026-05-08 đã kiểm Chrome local cho shop chưa API: job test `chihuy2309` mở Chrome thật tới Seller Center bằng port `9354`, ghi `browser_login_required` khi profile chưa đăng nhập; UI đã sửa để sau khi tạo chiến dịch đa shop có job Chrome thì tự mở tab helper ngay, tránh tạo job xong mà không thấy trình duyệt.
  - Sau khi đăng nhập Seller Center, job test `vup_4ad4a9b0-bafc-4875-87ec-9014de155605` chạy tiếp tới `browser_preview_ready`: Shopee hiển thị file đã tải thành công, tiêu đề đã điền và dừng ở màn có `Đăng` / `Lưu bản nháp`; chưa tự gắn sản phẩm vì cần bổ sung bước mở modal sản phẩm.
  - Helper Chrome local 2026-05-08 ?? d?ng catalog snapshot ??ng shop ?? t?m s?n ph?m: job test `vup_90072cfd-0a62-476a-bf1b-35085c56212e` t? m? popup `Th?m s?n ph?m`, t?m b?ng `product_name`, tick d?ng K256, b?m `X?c nh?n`, tick ?i?u kho?n v? d?ng ? preview v?i n?t `??ng` b?t; job test ?? h?y trong backend, kh?ng b?m ??ng th?t.
  - Lazada Media Center 2026-05-08 đã nối vào `video_analytics_core`: capability Lazada có API trả `video_sync_mode=lazada_media_api`, route đọc quota `/api/video/lazada/quota`, tra video `/api/video/lazada/detail`, upload ảnh cover `/api/video/lazada/image-upload`, upload video block `/api/video/lazada/upload`, xóa video có chuỗi xác nhận `/api/video/lazada/remove`.
  - UI `dashboard_video.html` có tab `Lazada video`: chọn shop Lazada, đọc quota, upload cover, upload video thật vào Media Center, tra trạng thái bằng `video_id`, đọc `Kho video Lazada đã lưu` từ D1/R2 và xóa một video có xác nhận.
  - Advanced API center đã thêm module/permission `Lazada Media Center video` với các endpoint `/media/video/quota/get`, `/media/video/get`, `/media/video/block/create`, `/media/video/block/upload`, `/media/video/block/commit`, `/media/video/remove`, `/image/upload`.
  - Production 2026-05-09 đã bổ sung `Kho video Shopee`: `/api/video/sync` kéo thư viện theo cụm trang bằng `/api/v2/video/get_video_list`, không xóa cache nếu chưa quét đủ; `/api/video/delete` chia lô tối đa `5` video/lần theo chuẩn `/api/v2/video/delete_video`, bắt buộc xác nhận `XOA VIDEO`, có `dry_run`. UI lọc được `203` video có tiêu đề “Bấm vào giỏ hàng để mua” trên shop `chihuy1984`, tải lại toàn bộ lưu/cập nhật `315` dòng và chưa xóa video thật khi kiểm thử.
  - UI `Kho video Shopee` 2026-05-09 đã bổ sung thanh tiến trình tải thư viện theo trang/số video đã quét, báo tổng video Shopee trả về, số dòng đã lưu/cập nhật và warning. Xóa video chuyển từ nhập chữ sang modal xác nhận có bảng video; frontend tự chia lô tối đa `100` video/lần, backend vẫn chia tiếp `5` id/lệnh theo chuẩn Shopee. Đã kiểm production với shop `chihuy1984`: tải được `308/308` video đã đăng, lưu/cập nhật `315` dòng, modal xóa không còn yêu cầu nhập `XOA VIDEO`.
  - Production 2026-05-09 đã tách cache Shopee Video rõ `Đã đăng` và `Bản nháp`: backend bỏ các dòng `status=200` lẫn trong list `post`, chỉ lưu `status=300` là video đã đăng thật; D1 shop `chihuy1984` còn `281` video đã đăng, `7` bản nháp, `21` dòng đã xóa/cache xóa và `176` tiêu đề cũ cần xử lý. UI hiển thị nơi lấy video đã lưu ngay trong tab `Video đã đăng/Bản nháp`.
  - Production 2026-05-09 đã nối rõ Lazada video vào UI vận hành: `GET /api/video/library?platform=lazada` đọc kho đã lưu, `GET /api/video/lazada/quota` hiển thị quota thật, `POST /api/video/lazada/remove` có `dry_run` và chỉ xóa thật khi có `XOA_VIDEO_LAZADA`; UI đã kiểm trên shop `kinhdoanhonlinegiasoc@gmail.com`.
  - Production 2026-05-09 đã nối Shopee `Media` public và `MediaSpace` shop-token vào backend/UI vận hành: `GET /api/video/shopee/media-endpoints` kiểm readiness, `POST /api/video/shopee/media-space/image-upload` và `POST /api/video/shopee/media-space/upload` có `dry_run` + guard `XAC_NHAN_UPLOAD_MEDIA_SHOPEE`; UI `Shop / API` hiển thị `Shopee Media`, `Shopee MediaSpace`, `Media video: Đã nối`, `MediaSpace sản phẩm: Đã nối` cho shop đủ API.
  - Production 2026-05-10 đã rà live Open Platform nhóm Shopee Video/Media: đăng video đi `media init/upload/complete/result` -> `video get_cover_list` -> `edit_video_info` -> `post_video`; `delete_video` phân biệt draft bằng `video_upload_id_list` và video đã đăng bằng `post_id_list`; `edit_video_info` chỉ dùng trước khi video được post.
  - Production 2026-05-10 đã sửa token Shopee Video hết hạn làm UI khóa sai: `/api/video/capabilities`, `/api/video/shopee/media-endpoints` và các call Video API tự refresh khi còn `video_refresh_token`; `chihuy1984` và `chihuy2309` đã refresh live về `video_ready=1`, `video_sync_mode=api_live`.
  - Production 2026-05-10 đã khóa sửa tiêu đề/cover/sản phẩm đối với video Shopee đã đăng: UI không còn nút `Lưu thông tin video` cho `status=300/list_type=post`, backend `/api/video/edit` trả `blocked` ở dry-run hoặc lỗi rõ ở lệnh thật; bản nháp vẫn được sửa.
  - Production 2026-05-10 đã siết kết quả ghi Shopee Video: `edit_video_info` và `post_video` kiểm `success_list/failure_list`; xóa video đã đăng dry-run trả đúng `post_ids`, draft dùng `video_upload_ids`. Đã kiểm live không gửi lệnh thật bằng dry-run và mở UI production/mobile.
- `Đang làm dở`
  - Siết thêm phân quyền duyệt nhiều cấp nếu cần tách riêng người tạo lịch và người duyệt đăng thật.
  - Lazada mới có media/upload/detail/quota/remove và kho cache D1; chưa có endpoint analytics/list/trend/audience như Shopee Video trong tài liệu đã rà.
- `Chưa làm`
  - Nối `video_id` Lazada vào luồng tạo/sửa sản phẩm có preview payload riêng.
- `Bị chặn bởi quyền/app`
  - Shopee cần app/category `Shopee Video Management` và user chính đủ quyền

##### Checklist phase tiếp theo

- [x] Tạo trung tâm video Shopee
- [x] Tách shop có API và không có API
- [x] Tách auth/app Shopee Video riêng và gate `Test quyền video`
- [x] Authorize live Shopee Video cho `chihuy1984`, lưu token video và test quyền OK
- [x] Đồng bộ đọc an toàn video thật cho `chihuy1984` và xác nhận dashboard đọc cache đúng shop
- [x] Rút gọn giao diện mobile bằng tab con theo nhóm thao tác
- [x] Đổi thư viện video sang bảng vận hành giống Seller Center, có phân trang nhẹ
- [x] Tạo hàng đợi upload video theo giờ, có preview/log/role guard
- [x] Rút gọn tab Phân tích/Chi tiết/Upload/Lịch upload sang bảng số liệu, có lọc theo lượt xem/doanh số/đơn đặt
- [x] Gộp đăng ngay và hẹn giờ vào một tab `Đăng video`
- [x] Sửa insight video/SKU có nút thao tác và fallback dữ liệu khi snapshot thiếu hiệu suất
- [x] Sửa KPI tổng tab Phân tích fallback từ Trend và xử lý demographics rỗng
- [x] Gọn bảng `Video theo hiệu quả`, clamp tiêu đề và sửa pill tín hiệu
- [x] Thêm AI gợi ý tiêu đề video có guard giữ đúng loại sản phẩm
- [x] Đọc metadata file để kiểm thời lượng Shopee Video `1-180 giây` trước upload
- [x] Bắt buộc hashtag `#shophuyvan` trong tiêu đề video và cảnh báo video đã đăng trùng trước upload
- [x] Đa shop hỗ trợ shop chưa API bằng luồng đăng tay có copy nội dung, link Creator Center và action log riêng
- [x] Thêm AI sửa tiêu đề trong tab `Chi tiết`, tự giữ `#shophuyvan` và sửa lỗi lưu video trả JSON thay vì `Failed to fetch`
- [x] Vá cache core sau khi sửa video thành công để reload dashboard/detail không quay lại tiêu đề cũ
- [x] Chặn/fallback cover rác khi sửa video để hết lỗi Shopee `cover 0 is illegal`
- [x] Khóa cover theo đúng `video_upload_id` khi sửa liên tiếp nhiều video trong tab `Chi tiết`
- [x] Tạo luồng `Đa shop`: campaign video dùng chung file R2, mỗi shop một queue job và có preview guard trước khi tạo lịch
- [x] Tạo job Chrome local cho shop Shopee chưa API, dừng ở preview và có nút xác nhận `Đã đăng tay`
- [x] Tạo Shopee Review Mode cho Go Live, có URL live riêng và tài khoản reviewer chỉ đọc
- [x] Tự mở tab helper Chrome local ngay sau khi tạo chiến dịch đa shop có shop chưa API
- [x] Vá guard thời lượng file trong luồng `Đa shop`: metadata hợp lệ không còn bị lưu nhầm vào biến lỗi nên nút tạo lịch không chặn sai sau khi UI đã đọc `File hợp lệ`
- [x] Build `Lazada Media Center` upload/library/quota/detail vào core video chung
- [x] Thêm upload ảnh cover Lazada qua `/image/upload` và upload video block qua `/media/video/block/*`
- [x] Khóa xóa video Lazada bằng chuỗi xác nhận riêng, không mở batch xóa trên UI
- [x] Nối tab `Lazada video` với kho D1/R2, tra lại theo `video_id`, đọc quota thật và dry-run xóa an toàn
- [x] Nối Shopee `Media` và `MediaSpace` vào Trung tâm video, có route kiểm endpoint, dry-run upload và guard xác nhận trước lệnh thật
- [x] Hiển thị tiến trình tải lại thư viện Shopee và đổi xóa video sang modal xác nhận không cần nhập chữ
- [x] Tự refresh token Shopee Video khi còn refresh token, tránh khóa nhầm shop đã có API Video
- [x] Khóa sửa thông tin video đã đăng theo giới hạn `edit_video_info`, chỉ cho sửa bản nháp/chưa đăng
- [x] Kiểm `success_list/failure_list` khi sửa/đăng video để không báo thành công giả
- [x] Luồng `Đa shop` gắn sản phẩm bằng tìm SKU/tên trong catalog riêng đúng shop; không lấy link/item của shop khác
- [ ] Hoàn thiện helper Chrome local tự mở modal gắn sản phẩm rồi tìm item trước khi dừng preview
- [ ] Nối video vào tạo/sửa sản phẩm Lazada
- [ ] Tìm endpoint Lazada analytics/list nếu Open Platform bổ sung sau này
- [x] Ghi chú tiếng Việt trong UI cho từng chế độ shop video

---

#### 5. Chat, IM, hội thoại, auto-reply

##### Module endpoint liên quan

**Shopee**
- sellerchat/webchat nội bộ đang dùng trong repo
- chưa có full docs public buyer-seller chat tương đương Lazada

**Lazada**
- `Instant Messaging API`

##### Tính năng có thể làm

- Lấy danh sách hội thoại
- Lấy nội dung tin nhắn
- Gửi text
- Đánh dấu đã đọc
- Mở hội thoại từ đơn
- Thu hồi tin
- Gửi ảnh/video khi endpoint hỗ trợ
- Push tin nhắn mới
- Gộp alias hội thoại cũ/mới về một `canonical_conversation_id`

##### Luồng shop có API

- `chat_transport_core` quyết định đi API trước
- `chat_identity_core` chống trùng hội thoại

##### Luồng shop không có API

- `browser_scan_policy_core`
- quét 2 tầng: ngoài danh sách trước, mở sâu khi cần
- `manual_reference` nếu không đủ dữ liệu

##### Trạng thái hiện tại

- `Đã xong`
  - tách capability matrix API / không API
  - ổn định lại load chat live
  - vào trang chat không còn chờ cứng `/api/chat/shops`; nếu setup shop chậm thì danh sách hội thoại vẫn lên trước và UI báo rõ đang tải nền
  - sửa cold start F5 cho `settings / conversations / shops` bằng marker schema D1; bỏ summary nặng mặc định ở route conversations
  - tách `AI & Luật / Mẫu AI / Từ khóa / Lưu ý SP / Tự động hóa` ra khu `Cài đặt chat` riêng; panel phải chỉ còn `Đơn hàng / Sản phẩm / Voucher`
  - sửa các text lỗi dấu ở `Cài đặt chat`, nút automation và trạng thái guard trên production
  - tab `Sản phẩm` hiện đúng link sản phẩm thật của shop/sàn đang chat và nút `Chèn link`
  - `Lưu ý SP` không còn dùng link lưu chết; khi chèn/gửi sẽ resolve lại sản phẩm theo `platform + shop + item_id/SKU` từ catalog đã đồng bộ
  - AI guard chặn cứng tên sàn/tên shop nội bộ (`Shopee / Lazada / TikTok / Shop Huy Van`) ở cả UI settings lẫn runtime `/api/chat/guard`
  - AI draft ép trả đúng câu từ chối khi khách xin địa chỉ, Zalo, số điện thoại hoặc thông tin liên hệ của shop; rule này hiện rõ trong tab `AI & Luật`
  - backend Lazada chat đã tách riêng callback `/channels/lazada/chat/callback`, route tạo link `/api/auth/lazada/chat/url` và bộ token `chat_access_token` không còn ghi đè token Lazada chính
  - core chat production chỉ coi `chat_access_token` là nguồn chuẩn cho Lazada IM; shop Lazada chỉ có app chính sẽ hiện `browser` thay vì giả như API chat đã sẵn sàng
  - app chat Lazada riêng đã authorize xong; production có `chat_access_token`, `transport=api`, `chat_api_status=ready`
  - `POST /api/chat/api-sync` production đã kéo thật `10` session và `49` message Lazada qua `/im/session/list` + `/im/message/list`
  - đã bỏ hoàn toàn Chrome/local automation cho chat Lazada; helper local `/chat-sync`, `/chat-send`, `/chat-warm` đều trả `lazada_automation_removed`
- script `E:/shophuyvan-python-automation/oms_python/features/chat/automation_browser.py` đã xóa hẳn nhánh DOM collector Lazada; chỉ còn Shopee/TikTok dùng helper Chrome
  - core transport ép Lazada chỉ còn `api` hoặc `off`; nếu DB còn cờ `browser` cũ thì tự khóa về `off`, không cho fallback Chrome
  - `POST /api/chat/read` production đã gọi thật `/im/session/read` thành công cho session Lazada chính thức
  - `POST /api/chat/send` production đã kiểm `dry_run` thành công với payload `/im/message/send`; chưa gửi live cho khách thật để tránh tạo tin nhắn test ngoài ý muốn
- UI production đã đổi rõ phạm vi automation thành `Shopee hoặc TikTok chưa có API chat chính thức`; nút vận hành chỉ còn `Mở Chrome Shopee/TikTok` và `Chạy automation Shopee/TikTok`
- tab `Sản phẩm` trong chat đã có ô tìm trực tiếp theo `SKU / item_id / tên` qua `/api/chat/products` và nút `Đồng bộ sản phẩm` gọi lại `/api/products/sync-api-products` cho đúng `platform + shop` của hội thoại đang mở
- đã vá lỗi poll nền làm mất ô tìm kiếm/tab sản phẩm: refresh cùng hội thoại không còn reset state tìm catalog giữa lúc CSKH đang lọc sản phẩm
  - danh sách hội thoại Lazada đã ưu tiên session IM chính thức khi cùng `canonical_conversation_id`; alias cũ không còn lấn dòng chính thức như trước
  - kiểm trên web production mobile `390px`: filter `Lazada` hiện `17 hội thoại`; mở thread `Rick` đọc được nội dung `[weary]`
- tab `Đơn hàng` trong chat đã có nguồn dữ liệu rõ `Đơn hàng API / Tham chiếu OMS`, nút `Đồng bộ đơn hàng` chỉ mở cho shop có API và chia thẻ `Đơn khớp chắc / Đơn khớp mềm, cần kiểm tra`
- sync đơn hàng trong chat đã đi đúng luồng `platform + shop` qua `/api/advanced/features` (worker vẫn giữ alias `/api/features` để không vỡ frontend/cache cũ); shop không API chỉ đọc OMS hiện có, không gắn nhãn đồng bộ API
- tab `Đơn hàng` trong chat nay tự lấy lại `tên khách thật` từ message buyer khi row hội thoại API bị lưu `buyer_name=b buyer_id số`; production case `tangtu1992` đã hiện đúng `Đơn khớp mềm, cần kiểm tra` với đơn `260507R23466HH`
- AI draft production đã có timeout riêng từng key Gemini, xoay key khi chậm/lỗi, chỉ thử tối đa `3` key mỗi lượt và rút gọn context prompt để không treo dây chuyền quá lâu
- frontend chat đã nâng timeout `/api/chat/ai-draft` lên `40s` và hiển thị rõ khi đang dùng `local-fallback` nội bộ, không để CSKH hiểu nhầm là AI vẫn đang chạy bình thường
- `Kết nối & Đồng bộ` production đã tách riêng `Lazada API chính` và `Lazada Chat API`; cùng một dòng Lazada hiện rõ hạn token từng app và nút `Gia hạn Lazada / Gia hạn chat / Đồng bộ chat / Ngắt chat`
- `/api/shops/api-configs` đã trả thêm `has_chat_access_token`, `has_chat_refresh_token`, `chat_token_expire_at`, `chat_api_connected_at`, `chat_api_refresh_expire_at` để UI vận hành đọc đúng trạng thái app chat Lazada
- `Cài đặt chat` production đã có khối `Lazada Chat API` trong từng shop Lazada, hiển thị rõ `đã kết nối / sắp hết hạn / đã hết hạn` và nút `Kết nối lại Chat API`
- nút `Đồng bộ chat` trong `Cài đặt chat` đã chạy production thật và giữ lại thông báo kết quả sau khi modal refresh, không bị trả về câu nhắc mặc định ngay lập tức
- production đã dọn sạch dữ liệu rác chat Shopee: xóa `Shopee gom ... tin tự động`, cụm FAQ `Chat với Người bán`, `new_faq` và prompt đa ngôn ngữ chứa `{placeholder}` để OMS chỉ còn tin chat thật
- webhook/sync Shopee nay chặn từ lõi các row hệ thống `bundle_message / faq / review prompt`; reprocess `120` webhook gần nhất không tái sinh lại dữ liệu rác
- kiểm production bằng Chrome thật qua CDP ở 2 hội thoại lỗi `tangtu1992` và `mumcuacun`: không còn thấy `Shopee gom ...`, `Chat với Người bán`, `Shopee Coins`, `{placeholder}` trong preview hoặc luồng chat
- nút `💬 Nhắn khách` từ OMS đã đi qua backend resolver chung; nếu đã có thread thì mở đúng hội thoại, nếu chưa có thread thì seed hội thoại mới từ đơn hàng và prefill câu mở đầu để CSKH xử lý ngay
- kiểm production bằng Chrome thật qua CDP ở 2 nhánh `Nhắn khách`:
  - `hard match`: đơn `260507R23466HH` mở đúng hội thoại `tangtu1992`, prefill đúng theo đơn
  - `created`: đơn `260507RDRRDHK4` seed hội thoại `automation-shopee-seed-or6a3c`, guard hiện rõ cảnh báo fallback automation local nếu Shopee chưa có `buyer_id`
- chat mobile đã sửa lỗi polling nền tự bật khỏi hội thoại về danh sách sau vài giây; khi đang mở thread, danh sách được làm mới nhưng thread không bị render rỗng
- trên mobile, nút `Chèn trạng thái đơn` trong tab `Đơn hàng` tự đóng panel đơn hàng, đưa focus về ô trả lời và nhắc kiểm tra trước khi bấm `Gửi`
- tab `Đơn hàng` trong chat đã thêm nút `Theo dõi vận chuyển` ngay trên từng đơn: Shopee có API gọi endpoint đọc `get_tracking_info`, còn Lazada/TikTok/shop không API hiển thị hành trình từ OMS và ghi rõ nguồn dữ liệu
- guard chat đã bỏ qua mã vận đơn có tiền tố sàn/ĐVVC như `SPXVN...`, `LMP...`, `LEX...` khi quét số điện thoại, đồng thời sửa luật chữ ngắn như `huỷ` để không khớp nhầm bên trong chữ `chuyển`
- `Làm mới tin nhắn` và polling nền đã reload lại hội thoại đang mở thay vì chỉ reload khi backend báo có số tin mới; nếu hội thoại thuộc shop Shopee/TikTok fallback thì nút làm mới sẽ gọi helper Chrome có kiểm soát
- OMS đã bổ sung bước `Bàn giao ĐVVC` sau `Đã đóng gói`; shop không API dùng đây là xác nhận tay để chuyển đơn sang `Đang giao`, shop có API vẫn được đối soát lại bằng `sync-api-status`
- `Quét trạng thái` đã khôi phục hướng tự động: nếu API/Radar đọc được đơn đã rời kho (`đã giao cho vận chuyển`, `đã vận chuyển`, `đang giao`, `shipped`) thì core import tự cập nhật `SHIPPING / SHIPPED`; nút `Bàn giao ĐVVC` chỉ là fallback khi không quét được sàn.
- production D1 ngày 2026-05-08 còn `53` đơn Shopee ở `PENDING / LOGISTICS_PACKAGED`; nhóm `manual_reference` không tự sync API, không chuyển hàng loạt nếu chưa xác nhận đã giao cho ĐVVC thật
- AI auto-reply phase 2 đã có runner backend `runChatAiAutoReplyBatch`, cron 5 phút, route `POST /api/chat/auto-reply/run`, log `marketplace_chat_ai_auto_reply_logs`, công tắc `off / dry_run / live`, khóa shop canary và khóa chỉ xử lý tin mới tối đa `2` giờ; production hiện bật `live` riêng Shopee shop `chihuy2309`, limit `1`.
- Tab `AI & Luật` đã có khối `AI tự trả lời`: chọn Shopee/Lazada, nhập shop canary được phép live, giới hạn số hội thoại mỗi lượt, thời gian chờ khách nhắn xong, giới hạn tuổi tin mới theo giờ, câu giữ nhịp khi cần nhân viên duyệt, nút chạy thử và log auto.
- Nút `Gửi` trong chat đã sửa lỗi frontend gán lại `const text`; production đã kiểm JS mới `chat-send-fix-20260510` gọi được `/api/chat/guard` và `/api/chat/send`. Cập nhật mới: `chihuy2309` vẫn là shop API và vẫn gửi API trước; riêng hội thoại seed OMS thiếu `buyer_id` như `phuongto.rt / chihuy2309` được phép fallback helper local sau khi API trả `missing_buyer_id`, để xử lý nút `Nhắn khách` từ đơn hàng không bị kẹt.
- Rà endpoint chat 2026-05-10: Lazada raw docs có đủ 7 endpoint IM; repo đã nối `session/list`, `message/list`, `message/send` text và `session/read`, còn thiếu `session/get`, `session/open`, `message/recall` và template media/thẻ/voucher. Shopee Open Platform khi kiểm trực tiếp bằng profile tài liệu đã thấy 18 endpoint Customer Service App thuộc nhóm `v2.sellerchat.*`, nhưng chi tiết `doc/api` đang bị `error_auth`; local reference đã cập nhật tên endpoint, còn request/response vẫn khóa quyền nên tiếp tục giữ `guarded_internal`.
- UI Chat sàn 2026-05-10 đã sửa responsive shell trên mobile/tablet/desktop: list view và thread view đều khóa trong `100dvh`, từng panel tự cuộn, mobile 390/430 và tablet 768 không tràn ngang/dọc, desktop 1366 không còn cắt ô gửi trong panel. Đây là sửa giao diện, không thay đổi endpoint hoặc quyền API.
- Refactor Chat sàn 2026-05-13 đã đổi cấu trúc code theo tính năng: frontend dùng `apps/fe/js/dashboard/fe-chat-marketplace-loader.js` + `fe-chat-*`, backend dùng `apps/worker-api/src/routes/worker-chat-marketplace-route.js` + `worker-chat-*`; không còn module chat nghiệp vụ tên `part-*.js`, không còn tên file trùng giữa frontend/backend, và tất cả file chat hiện hành dưới `30KB`.
- Chat context 2026-05-13 đã thêm `reference_orders` cùng shop khi chưa khớp được đơn chắc/mềm, để CSKH vẫn thấy dữ liệu OMS/API tham chiếu nhưng không bị gắn nhãn nhầm là đơn của khách.
- Luồng sản phẩm chat 2026-05-13 giữ đúng `platform + shop`: shop có API bấm đồng bộ qua `/api/products/sync-api-products`; nếu API lỗi mạng/token thì UI fallback sang catalog OMS đã lưu của đúng shop qua `/api/chat/products`, không mượn catalog shop khác và không để panel trắng.
- Context chat 2026-05-13 đã giảm payload catalog nhúng để Chrome không còn `Failed to fetch`; dữ liệu chi tiết/tìm sâu đi qua `/api/chat/products`, còn UI/worker lọc dữ liệu bẩn `// NEO:` trước khi hiển thị thẻ đơn cho CSKH.
- Chat/CSKH Core riêng 2026-05-18 đã tạo phase 1-5 song song: `apps/chat-worker-api` cho Worker `shophuyvan-chat-api`, schema chuẩn `docs/features/chat-cskh.md`, map legacy `docs/features/chat-cskh.md`, route tối thiểu `/api/chat/conversations`, `/api/chat/conversations/:id/messages`, `/api/chat/messages/send`, `/api/chat/sync`, `/api/chat/ai/suggest`, `/api/chat/settings`, và UI mới `apps/fe/pages/chat-cskh.html`.
- Luồng gửi mới 2026-05-18 lưu outbound ngay trạng thái `sending`, frontend append message shop bằng `client_temp_id` trước khi gọi API, response merge lại theo `client_temp_id`; nếu Shopee adapter chưa cấu hình endpoint chính thức thì message chuyển `failed` và hiện nút gửi lại, không cần bấm làm mới và không fake success.
- Kiểm 2026-05-18 sau khi chốt deploy mono-repo: `node --check` pass cho 32 JS mới trong `apps/chat-worker-api/src` và `apps/fe/js/dashboard/chat`, `npm test` trong `apps/chat-worker-api` pass, `wrangler whoami` đúng account `39cf0fe9b3eda88bda53e369770cabeb`, dry-run chỉ thấy D1/R2 Chat riêng.
- Production Chat Worker đã deploy riêng: `shophuyvan-chat-api` tại `https://shophuyvan-chat-api.zacha030596.workers.dev`, version mới nhất `48b6741d-70b3-48ae-9332-9561ee0ab39d`; `/api/chat/health` pass mode `d1`, `/api/chat/conversations` pass, safe send Shopee thiếu bridge chuyển `failed` với `adapter_not_configured` và sync không tạo duplicate.
- Production UI đã deploy static từ `apps/fe`, URL `https://shophuyvan-analytics.nghiemchihuy.workers.dev/pages/chat-cskh.html`, version mới nhất `1d776058-82ed-4d25-ab55-17ddc9fe8d41`; kiểm bằng Chrome profile `E:\codex-chrome-profiles\shophuyvan-test` pass mobile `390x844`, tablet `820x1180`, desktop `1366x900`: API base đúng Chat Worker, đủ badge capability, mở thread, gửi safe message `sending -> failed`, có `Gửi lại`, sync không duplicate, không tràn ngang. Đã dọn test data prefix `codex_cap_` khỏi D1.
- 2026-05-25 Chat/CSKH realtime: static UI deploy `2f2119a7-5dde-4583-9885-6a444d6b8096`, Chat Worker `378b2d46-ae15-4057-a4ef-f7a38dcf9c63`. Endpoint chính thức giữ Shopee SellerChat `/api/v2/sellerchat/get_conversation_list`, `/api/v2/sellerchat/get_message`, `/api/v2/sellerchat/send_message`; Lazada IM `/im/session/list`, `/im/message/list`, `/im/message/send`. UI poll shop API theo `poll_seconds=12`, helper no-API chỉ chạy exact `khogiadungcona`/`0909128999`, Chrome visible/headful đúng profile, không mở shop API bằng helper. Production UI mobile/tablet/desktop pass, không tràn ngang, tiếng Việt cũ được normalize.
- Capability Chat/CSKH 2026-05-18 đã chuẩn hóa trong Chat Core chung: mỗi conversation có `shop_chat_mode`, `send_capability`, `sync_capability`; shop có API đi official API/bridge khi đủ quyền, shop không API chỉ được `browser_helper`, `manual` hoặc `disabled`. UI mới render badge `API chính thức`, `Bridge`, `Browser helper`, `Gửi tay`, `Chưa cấu hình`; backend không ghi `sent` nếu chưa gửi lên sàn mà chuyển `failed`, `manual_pending` hoặc `queued_for_browser_helper`. Production đã kiểm đủ mode `official_api/bridge` thiếu cấu hình, `manual`, `browser_helper`, `disabled`.
- `Đang làm dở`
  - gửi text live Lazada qua OMS bằng IM API thật sau khi chốt câu test an toàn
  - nối endpoint cầu Shopee chính thức `SHOPEE_CHAT_BRIDGE_URL` nếu muốn gửi live ra sàn
  - alias/canonical hóa hội thoại sâu hơn cho các thread Lazada chỉ còn dữ liệu `automation-*` mà IM API chưa trả session chính thức
  - làm sạch dứt điểm dữ liệu lịch sử Lazada cũ đang giữ preview/message auto chào dài hoặc buyer_id sai
- `Bị chặn bởi tài liệu/quyền`
  - Shopee chat ghi thật nhiều thao tác nhạy cảm

##### Checklist phase tiếp theo

- [x] Tách luồng shop API / không API
- [x] Ổn định đường nóng chat live
- [x] Tách khu cài đặt chat thành tab con riêng
- [x] Khóa cứng AI không tự nhắc tên sàn / tên shop
- [x] Resolve link sản phẩm theo đúng `platform + shop` trước khi chèn/gửi
- [x] Ép câu trả lời cố định khi khách xin thông tin liên hệ của shop trên sàn
- [x] Tách app chat Lazada riêng: callback riêng, token riêng, transport chỉ đọc token chat riêng
- [x] Authorize app chat Lazada riêng và kéo session/message thật bằng IM API
- [x] Bỏ hoàn toàn automation local cho chat Lazada
- [x] Thêm tìm kiếm + đồng bộ sản phẩm ngay trong tab `Sản phẩm` của chat
- [x] Xóa nhánh helper Chrome Lazada trong script/browser local
- [x] Ép transport Lazada chỉ còn `api/off`, không nhận `browser` legacy
- [x] Kiểm thật `mark read` Lazada qua `/im/session/read`
- [x] Kiểm `dry_run` gửi text Lazada qua `/im/message/send`
- [x] Ưu tiên session IM chính thức của Lazada khi trùng `canonical_conversation_id`
- [x] Ổn định timeout AI draft: timeout từng key Gemini, xoay key, nới timeout web, cắt gọn context
- [x] Thêm tab `Đơn hàng` có nguồn dữ liệu rõ, nút `Đồng bộ đơn hàng` và phân nhóm `Đơn khớp chắc / Đơn khớp mềm`
- [x] Tách UI quản trị `Lazada API chính` và `Lazada Chat API` trong `Kết nối & Đồng bộ` và `Cài đặt chat`
- [x] Dọn dữ liệu rác chat Shopee và chặn tái sinh từ webhook/sync
- [x] Đổi `calcProfit()` legacy và route cũ sang chung source of truth phase 1
- [x] Nút `Nhắn khách` từ OMS mở đúng hội thoại hoặc seed hội thoại mới khi chưa có thread
- [x] Sửa mobile chat không tự thoát hội thoại và chèn tin từ đơn hàng quay về ô gửi
- [x] Thêm `Theo dõi vận chuyển` ngay trong thẻ đơn chat và tự reload hội thoại đang mở theo polling
- [x] Thêm bước `Bàn giao ĐVVC` để xử lý đơn tồn ở `Đã đóng gói`
- [x] Phase 2 `AI auto-reply thật` có runner, guard, log và công tắc `dry_run/live`
- [x] Sửa responsive Chat sàn trên mobile/tablet/desktop, kiểm production bằng profile `ProductionAdminTest`
- [x] Tách file Chat sàn theo tính năng, đổi tên frontend/backend không trùng nhau và giữ từng file dưới `30KB`
- [x] Sửa lỗi gửi chat `assessChatContent is not defined` và bổ sung fallback catalog đúng shop khi đồng bộ sản phẩm lỗi
- [x] Tạo Chat/CSKH Core riêng phase 1-5 và UI optimistic send không cần refresh ở môi trường local
- [x] Deploy Chat Worker riêng `shophuyvan-chat-api` bằng Cloudflare profile Chat, không deploy Worker chính
- [ ] Hoàn thiện `chat_identity_core`
- [x] Deploy/route UI production `chat-cskh.html` và kiểm mobile/tablet/PC
- [ ] Hoàn thiện `chat_conversation_aliases`
- [ ] Gửi text live Lazada từ OMS với câu test an toàn đã chốt
- [x] Canary live đầu tiên: Shopee shop `chihuy2309`, limit `1`, chỉ xử lý tin mới tối đa `2` giờ
- [ ] Theo dõi log canary vài vòng trước khi mở rộng shop hoặc tăng limit
- [ ] Chỉ mở rộng Shopee chat khi đủ docs/quyền
- [ ] Lưu rõ “shop API làm được gì / shop không API chưa làm được gì”

---

#### 6. Khuyến mãi, voucher, freeshipping, combo, flash sale

##### Module endpoint liên quan

**Shopee**
- `Discount`
- `Voucher`
- `Bundle Deal`
- `Add-On Deal`
- `ShopFlashSale`
- `TopPicks`

**Lazada**
- `Seller Voucher API`
- `Free Shipping API`
- `Flexicombo API`
- `Early Bird Price API`

##### Tính năng có thể làm

- Tạo/sửa/kích hoạt/tắt voucher
- Tạo/sửa freeshipping
- Tạo/sửa combo / bundle / add-on
- Quản lý SKU nằm trong rule khuyến mãi
- Phân tích SKU nào đang bị promo chồng với ads / discount
- Đồng bộ rule khuyến mãi vào phân tích lợi nhuận

##### Luồng shop có API

- Dùng `promotion_tool_core` để đọc cache khuyến mãi chung.
- Shopee có API: `Discount`, `Voucher`, `Bundle Deal`, `Add-On Deal`, `ShopFlashSale` đã có sync read-only, lưu vào D1; Discount là luồng duy nhất đang được phép execute thật qua queue khi diagnostics pass và `SHOPEE_LIVE_WRITE_ENABLED=true`. Voucher/Bundle/Add-On/Flash Sale chỉ được xem là có client/endpoint nền, chưa mở UI ghi thật nếu chưa có marketplace_client diagnostics + refetch verify.
- Lazada có API: `Seller Voucher API`, `Free Shipping API`, `Flexicombo API` đã có sync read-only, lưu vào D1; Flexicombo production hiện chưa có chương trình phát sinh.

##### Luồng shop không có API

- Chỉ dùng dữ liệu tham chiếu từ đơn/report/import/browser có log.
- Không gắn nhãn “đồng bộ API” hoặc “tạo voucher bằng Open Platform” cho shop chưa có API.

##### Trạng thái hiện tại

- `Đã xong`
  - 2026-05-24 tách UI Khuyến mãi sàn khỏi ADS: `apps/fe/pages/promotions.html` có đủ 8 module vận hành; ADS chỉ còn tham chiếu ảnh hưởng khuyến mãi tới hiệu quả quảng cáo.
  - 2026-05-24 thêm route read-model người dùng `/api/discounts/promotion-module-read-model`, đọc `marketplace_discounts`, `marketplace_discount_items`, `marketplace_vouchers`, `marketplace_promotion_programs`, `marketplace_promotion_items`; raw payload không render ra UI.
  - 2026-05-24 đã kiểm LazOP chính thức: Seller Voucher có `/promotion/voucher/create`, `/promotion/voucher/update`, `/promotion/voucher/get`, `/promotion/vouchers/get`, `/promotion/voucher/activate`, `/promotion/voucher/deactivate`, `/promotion/voucher/products/get`, `/promotion/voucher/product/sku/add`, `/promotion/voucher/product/sku/remove`; Free Shipping có create/update/get/list/activate/deactivate/products/regions/add/remove SKU; Flexicombo có create/details/update/list. Code hiện vẫn khóa live-write Lazada cho tới khi có adapter payload, quyền app và readback sample.
  - tạo `promotion_tool_core` đọc/tổng hợp tại `/api/discounts/promotion-tool-core`
  - Shopee Discount đã có sync read-only, phân tích ADS/tồn và action guard an toàn ở `/api/discounts/shopee/*`
  - Shopee Discount 2026-05-10 đã mở đẩy giá thật qua `update_discount_item`: UI bắt buộc hộp xác nhận OK/Cancel, backend bắt buộc quyền admin và dòng gộp nhiều phân loại vẫn bị chặn
  - Shopee Voucher đã có sync read-only tại `/api/discounts/shopee/vouchers/sync`, lưu cache `marketplace_vouchers`
  - Lazada Seller Voucher đã có sync read-only tại `/api/discounts/lazada/vouchers/sync`, lưu cache `marketplace_vouchers`
  - Shopee Bundle/Add-On/Flash Sale đã có sync read-only tại `/api/discounts/shopee/promotions/sync`, lưu cache `marketplace_promotion_programs` và `marketplace_promotion_items`
  - Lazada Free Shipping/Flexicombo đã có sync read-only tại `/api/discounts/lazada/promotions/sync`, lưu cache chương trình khuyến mãi chung
  - ADS page đã có panel/page con `Khuyến mãi sàn`: tải core, cập nhật cache read-only, hiển thị voucher/program/SKU đang giảm giá + ADS + tồn
  - UI `Khuyến mãi sàn` 2026-05-10 đã tách thành tab con `Tổng quan core`, `Cập nhật cache`, `Danh sách`, `Chi tiết / giá`, `Hàng đợi duyệt`; thêm nút `Cập nhật theo bộ lọc` để cập nhật read-only đúng nguồn/sàn/module/trạng thái đang chọn
  - UI `Khuyến mãi sàn` 2026-05-10 đã thêm tab `Tính năng`: hiển thị 9 nhóm Shopee/Lazada, nhưng từ 2026-05-15 các badge ghi thật phải được hạ về `Cần kiểm tra API`, `Read-only`, `Thiếu quyền` hoặc `Ghi thật có guard` cho tới khi có diagnostics Shopee thật.
  - UI `Khuyến mãi sàn` 2026-05-10 đã thêm lưới nút nhanh theo từng tính năng có thể cập nhật: Shopee Voucher/Bundle/Add-On/Flash, Lazada Voucher/Freeship/Flexicombo, toàn bộ read-only, batch sâu, làm sạch giá và hàng đợi nội bộ; từ 2026-05-15 các nút cache/preview phải ghi rõ đang đồng bộ API read-only hay chỉ kiểm payload.
  - UI danh sách chương trình đã tách `cache item/SKU` và `sàn báo` để không nhầm Flash Sale/Bundle/Add-On có số lượng từ list là đã có đủ item chi tiết trong cache
  - UI `Khuyến mãi sàn` đã có danh sách voucher/program, mở chi tiết chương trình và preview payload giá theo tồn kho ở chế độ khóa apply thật
  - `Khuyến mãi sàn` 2026-05-13 đã làm rõ tiếng Việt và thao tác vận hành: tab `Danh sách` hiện `Xóa cache` + nút trạng thái theo từng dòng, tab `Chi tiết / giá` có empty state rõ ràng, tab `Hàng đợi duyệt` đổi nhãn raw sang `Mua kèm deal · Quy tắc giá theo tồn kho`, và `promotion_tool_core` không còn dàn cùng một spend ADS vào mọi SKU khi campaign chưa map được SKU; phần chưa map được tách riêng `campaign ADS chưa map được SKU`.
  - Batch sâu thủ công `/api/discounts/promotion-cache/batch` và alias `/api/discounts/promotions/deep-sync` đã deploy; cron Worker chạy lát cắt nhỏ theo shop/module để cache sâu dần mà không vượt quota
  - `promotion-stock-price-rule-core` đã chuẩn hóa rule giá theo tồn kho dùng chung, trả payload preview và log action an toàn, chưa gửi lên sàn
  - Production đã kiểm trang thật: Shopee Bundle có 54 dòng list, mở được chương trình 5 item, preview trả `apply_locked=true`, mobile 390px không tràn ngang
  - route làm sạch cache `promotion-items/repair-prices` đã map giá/tồn từ `product_variations`; production đã cập nhật 5/8 dòng Shopee Bundle trong lượt kiểm
  - route chi tiết SKU `promotion-sku-detail` đã gom promotion + tồn + ADS + doanh thu + giá vốn để kiểm lãi trước khi duyệt
  - Refactor 2026-05-13 đã tách `discounts.js` thành wrapper và module theo `common`, `shopee/discounts`, `shopee/vouchers`, `shopee/promotions`, `lazada/vouchers`, `lazada/promotions`; toàn bộ file trong cụm này dưới 30KB, contract route cũ giữ nguyên.
  - Shopee Voucher/Bundle/Add-On/Flash Sale 2026-05-15 được audit lại: code có endpoint/client nền và preview, nhưng UI không được ghi đã mở ghi thật cho đến khi `marketplace_client` diagnostics pass, có quyền Marketing/Seller, có payload đủ item/model/timeslot và refetch verify sau POST.
  - hàng đợi nội bộ apply `promotions/queue-apply` và `promotions/apply-queue` đã có quyền admin, risk summary, rollback payload, `send_status`, `verify_status`, `client_type`, `shopee_endpoint` và log `sent_to_platform=false`
  - Lazada Early Bird đã chốt `preview_only_locked`: có preview endpoint ghi giá nhưng không mở apply thật
- `Đang làm dở`
  - cache sâu cho toàn bộ lịch sử promotion tiếp tục được lấp bằng cron lát cắt; chưa ép một lượt lớn để tránh quota Worker
  - một số item của Bundle/Add-On/Flash Sale vẫn chưa map được sang `product_variations`, trạng thái hàng đợi sẽ là `needs_data` cho tới khi bổ sung dữ liệu
  - Lazada Flexicombo gọi endpoint thành công nhưng production hiện trả `0` chương trình
- `Chưa làm`
  - màn hình duyệt hàng đợi nâng cao cho approve/reject nhiều dòng
- `Bị khóa an toàn`
  - Lazada freeshipping, flexicombo và Early Bird thật vẫn khóa ở tầng gửi sàn.
  - Shopee Voucher/Bundle/Add-On/Flash Sale bị khóa ghi thật trong UI nếu diagnostics chưa chứng minh app Marketplace/Marketing có quyền tương ứng. App Ads Service chỉ dùng cho ADS, không dùng để kết luận quyền promotion.
  - Shopee Discount có guard ghi thật nhưng vẫn bị `SHOPEE_LIVE_WRITE_ENABLED=false` chặn cho tới khi bật live write và thao tác test nhỏ được xác nhận.
  - UI mới không được ghi `Hoàn thành live-write` cho Voucher/Bundle/Add-On/Flash/Freeship/Flexicombo nếu chưa có live sample, readback match và revert an toàn.

##### Checklist phase tiếp theo

- [x] Tạo `promotion_tool_core`
- [x] Nối Shopee Discount + Voucher read-only
- [x] Nối Lazada Seller Voucher read-only
- [x] Nối Shopee bundle/add-on/flash sale read-only
- [x] Nối Lazada freeshipping/flexicombo
- [x] Dashboard promo chồng chéo với ADS
- [x] Rule giá theo tồn kho dùng chung đa sàn ở mức core/preview khóa
- [x] Batch sâu/cron lát cắt cho voucher/program
- [x] UI drilldown voucher/program và preview payload ghi thật ở chế độ khóa
- [x] Làm sạch/mapping giá 0đ từ `product_variations`
- [x] Chi tiết SKU: promotion + ADS + tồn + doanh thu + giá vốn
- [x] Hàng đợi duyệt apply có quyền admin, risk summary và rollback payload
- [x] Chốt Lazada Early Bird ở chế độ preview-only khóa an toàn
- [x] Mở Shopee Discount `update_discount_item` có xác nhận OK và quyền admin
- [x] Mở bảng tính năng khuyến mãi đầy đủ và kiểm một lượt sync read-only các module
- [ ] Chạy diagnostics thật và mở lại adapter ghi thật Shopee Voucher/Bundle/Add-On/Flash Sale sau khi chứng minh quyền Marketplace/Marketing + refetch verify; hiện chỉ giữ client/endpoint/preview nền, không ghi UI là đã xong.

---

#### 7. Payment, payout, finance, thuế

##### Module endpoint liên quan

**Shopee**
- `Payment`

**Lazada**
- `LazPay API`
- `Finance API`

##### Tính năng có thể làm

- Số dư doanh thu theo trạng thái
- Thu nhập theo đơn
- Billing / payout / statement / report
- Đối soát doanh thu đơn với payment
- Hỗ trợ báo cáo thuế, báo cáo tài chính vận hành

##### Trạng thái hiện tại

- `Đã xong`
  - trang số dư doanh thu Shopee cơ bản
  - `order_finance_core` dùng chung order + payment đã deploy qua `/api/order-analytics/finance-core`
  - Snapshot D1 tài chính đã sẵn sàng cho báo cáo ngày/tháng
  - Adapter Lazada Finance/LazPay đã deploy: transaction detail lưu được vào `order_fee_details` khi app có quyền, payout status đọc được qua `/finance/payout/status/get`
  - OMS phase 1 đã khóa hiển thị `API-first`: shop có API ưu tiên bucket phí thật/tax thật từ `order_fee_details`, phần thiếu mới lấy `cost setting`; shop không API hiển thị `Phí cost setting`
  - `calcProfit()` legacy và route cũ đã đọc chung source of truth phase 1; OMS production kiểm thật còn hiển thị đúng cả `Phí API + ước tính` lẫn `Phí cost setting`
  - Tab `Lãi ròng` có bộ lọc đơn âm tiền theo dòng hàng, giúp xem SKU/sản phẩm/ảnh/giá vốn/CPO trước khi chốt báo cáo tài chính
- `Đang làm dở`
  - phân biệt rõ local / cross border
  - Lazada transaction detail bị chặn bởi quyền app production, nên chưa có dòng Lazada Finance thật ghi vào core
  - tiếp tục phân biệt sâu local / cross border và mở rộng bucket Lazada Finance khi quyền transaction detail production sẵn sàng
- `Chưa làm`
  - đối soát đơn hàng với payout/statement thật theo kỳ

##### Checklist phase tiếp theo

- [x] Chuẩn hóa tiếng Việt và ghi chú Payment Shopee
- [x] Tạo `order_finance_core` dùng chung order + payment
- [x] Nối LazPay / Finance API vào core (adapter đã deploy; dữ liệu transaction detail đang chờ quyền app)
- [x] Khóa OMS `API-first` cho phí sàn và ghi rõ phần ước tính còn thiếu
- [x] Thêm tab con Top SKU và danh sách đơn âm tiền có sản phẩm/giá vốn/CPO
- [ ] Đối soát đơn hàng với payout thật
- [ ] Tạo báo cáo thuế theo kỳ

---

#### 8. Review, đánh giá sản phẩm

##### Module endpoint liên quan

**Shopee**
- `Product.get_comment`
- `Product.reply_comment` (endpoint ghi, đang khóa an toàn)

**Lazada**
- `Product Review API`
- `/review/seller/history/list`
- `/review/seller/list/v2`
- `/review/seller/reply/add` (endpoint ghi, đang khóa an toàn)

##### Tính năng có thể làm

- Lấy danh sách review
- Lọc review chưa trả lời
- Trả lời review
- Cảnh báo SKU bị review xấu nhưng vẫn đang đốt ads

##### Luồng shop có API

- Shopee có API: đọc review bằng `Product.get_comment`, lưu vào `marketplace_product_reviews`, lọc review xấu/chưa trả lời/media và hiển thị ở Trung tâm API.
- Lazada có API: đọc lịch sử review theo cửa sổ tối đa 7 ngày bằng `/review/seller/history/list`, lấy chi tiết theo cụm tối đa 10 id bằng `/review/seller/list/v2`.
- Phản hồi review thật lên sàn chưa mở; hệ thống chỉ tạo preview/log qua `marketplace_review_action_logs`, `sent_to_platform=false`.

##### Luồng shop không có API

- Không gọi Open Platform và không gắn nhãn “đồng bộ API”.
- Fallback là xem dữ liệu đã lưu trong OMS, import/report hoặc thao tác tay trên Seller Center có log; nếu cần phản hồi thì người vận hành copy nội dung từ preview và tự gửi trên sàn.

##### Trạng thái hiện tại

- `Đã xong`
  - `review_core` backend đã có bảng `marketplace_product_reviews` và `marketplace_review_action_logs`.
  - API `/api/reviews`, `/api/reviews/product-risk`, `/api/reviews/actions`, `/api/reviews/sync`, `/api/reviews/shopee/sync`, `/api/reviews/lazada/sync`, `/api/reviews/reply-suggest`, `/api/reviews/reply-preview`, `/api/reviews/reply-action`, `/api/reviews/repair-mapping`, `/api/reviews/lazada/batch-sync` đã deploy.
  - Page riêng `reviews.html` đã tách phase 1/2/3: tổng quan review/rủi ro ADS, AI gợi ý phản hồi có guard, hàng đợi duyệt/log thao tác.
  - Shopee production đã sync đọc-only `100` review, trong đó `3` review xấu, `0` review cần trả lời, `14` review có media.
  - Repair mapping review đã nối thêm `marketplace_product_knowledge.variations` theo `model_id`; production đã đưa `catalog_gap_reviews` về `0`, gồm cả item Shopee `14108646386 -> GANGTAYCACHNHIET_K09`.
  - Lazada adapter đọc history/list đã chạy production ở cửa sổ an toàn 28 ngày với `subrequest_budget`; lượt kiểm mẫu hiện quét `7` item, `28` cửa sổ, `0` warning quota và chưa có review trong 28 ngày/item đã chọn.
  - OMS Dashboard / Trung tâm API đã có module và workspace `Đánh giá sản phẩm`, nút `Cập nhật đánh giá API`, `Batch Lazada 28 ngày an toàn`, `Sửa mapping review`, metric tổng review/review xấu/cần trả lời/trùng ADS/thiếu map catalog.
  - Trang sản phẩm và trang ADS đã đọc `/api/reviews/product-risk`; production Chrome mobile `390px` hiển thị `3` sản phẩm có review xấu, `0` sản phẩm trùng ADS đang chi tiền trong 14 ngày.
- `Đang làm dở`
  - Batch Lazada 28 ngày hiện mới quét `7` item/lượt theo ngân sách subrequest an toàn; nếu muốn phủ sâu hơn phải chạy nhiều lượt/cursor hoặc tách job nền.
- `Đã xong phase 1/2/3`
  - Phase 1: màn tổng quan review, review cần xử lý, review xấu trùng ADS và filter theo sàn/shop/từ khóa.
  - Phase 2: tạo gợi ý phản hồi từ review core, có guard chặn kéo khách ra ngoài sàn/số điện thoại/chuyển khoản.
  - Phase 3: lưu nháp vào `marketplace_review_action_logs`, duyệt/copy/đánh dấu gửi tay/hủy và ghi trạng thái `send_locked` khi bấm gửi thật nhưng khóa live chưa mở.
- `Bị khóa an toàn`
  - Shopee `Product.reply_comment` và Lazada `/review/seller/reply/add` vẫn chưa tự gửi thật lên sàn. Nút gửi thật trên page chỉ ghi `send_locked` để tránh phản hồi sai khách khi chưa bật khóa live.

##### Checklist phase tiếp theo

- [x] Tạo `review_core`
- [x] Nối Lazada review history/list đọc-only và reply preview khóa an toàn
- [x] Tìm/đối chiếu thêm bộ review tương đương của Shopee: `Product.get_comment` và `Product.reply_comment`
- [x] Gắn review vào Trung tâm API / OMS Dashboard
- [x] Gắn review vào dashboard sản phẩm / ads
- [x] Repair mapping review từ `product_catalog_core` + `listing knowledge` theo `model_id`
- [x] Chạy batch Lazada 28 ngày ở chế độ an toàn theo `subrequest_budget`
- [x] Tách page riêng `reviews.html` cho phase 1/2/3
- [x] Thêm hàng đợi duyệt/copy/đánh dấu gửi tay cho phản hồi review
- [ ] Tách batch Lazada nhiều lượt/cursor nếu muốn phủ sâu hơn 7 item/lượt
- [ ] Mở khóa gửi thật lên sàn sau khi test quyền endpoint và điều kiện an toàn

---

#### 9. Webhook / push / notification

##### Module endpoint liên quan

**Shopee**
- `Push`
- `Shop.get_shop_notification`

**Lazada**
- Push / callback theo tài liệu LazOP 2.0

##### Tính năng có thể làm

- Cập nhật gần realtime:
  - order status
  - reverse order
  - low stock
  - product create/edit/delete
  - video status
  - auth expiry
- Giảm polling
- Giảm nguy cơ throttling

##### Trạng thái hiện tại

- `Đã xong`
  - `marketplace_push_core` đã phân nhóm event, coverage và API đọc `/api/webhooks/events?core=1`
  - API đối chiếu subscription/callback: `/api/webhooks/events?core=1&subscriptions=1&probe=1`
  - Shopee đọc được `Push.get_app_push_config` ở production, callback đúng `/api/webhooks/shopee`, live push `Normal`
  - Shopee/Lazada callback verify trả HTTP 200 trên production
  - Hàng đợi sync incremental `marketplace_push_sync_queue` đã deploy; webhook Shopee/Lazada đưa event vào queue theo nhóm `sync_order`, `sync_return_order`, `sync_order_label`, `sync_products`, `record_chat_signal`
  - API vận hành queue `/api/webhooks/sync-queue` đã chạy production: test webhook Shopee chat an toàn tạo queue, bấm/chạy queue trả `done=1`, không ghi cấu hình hoặc gửi lệnh lên sàn
  - OMS Dashboard / Trung tâm API đã có khu `Hàng đợi push incremental`, hiển thị đang chờ/đã xử lý/lỗi cần retry và nút `Chạy hàng đợi push`
- `Đang làm dở`
  - đã có webhook handler nền và queue retry cho nhiều luồng; các event return/product/label sẽ sync theo lát cắt nhỏ để tránh chậm callback
  - Shopee còn 9 event đang bật một phần giữa các partner app; chưa tự gọi lệnh ghi `set_app_push_config`
- `Chưa làm`
  - Lazada Message Service/Push Mechanism chưa được subscribe đủ trong console theo nhóm order/reverse/product/stock/video/auth/review/IM
  - chưa bật đồng nhất Shopee push cho các partner app nếu shop dưới partner đó cũng cần realtime

##### Checklist phase tiếp theo

- [x] Tạo `marketplace_push_core`
- [x] Tạo API đối chiếu subscription/callback và probe Shopee push config read-only
- [x] Xác nhận callback Shopee/Lazada production trả 200
- [x] Gắn push vào sync incremental của OMS bằng queue nội bộ và UI Trung tâm API
- [ ] Đăng ký đầy đủ event Shopee push cần dùng
- [ ] Đăng ký đầy đủ Lazada push theo reverse/order/product/video/auth

---

#### 10. Logistics, labels, đóng gói, fulfillment

##### Module endpoint liên quan

**Shopee**
- `Logistics`
- `FirstMile`

**Lazada**
- `Lazada Logistics API`
- `Logistics API`
- `Fulfillment API`
- `FBL API`
- `Logistics Station API`

##### Tính năng có thể làm

- Lấy shipment list, package detail
- In nhãn / AWB PDF/HTML
- Repack package
- Theo dõi SLA giao nhận
- Cảnh báo giao thất bại nhiều lần

##### Trạng thái hiện tại

- `Đã xong phần theo dõi trực tiếp trên đơn hàng`
  - OMS đã có panel `Theo dõi vận chuyển` ngay trong trang Đơn hàng, đọc từ `/api/logistics-watch`, tách các nhóm `Thiếu tracking`, `Đã đóng gói`, `Chờ lấy hàng`, `Giao lỗi`, `Hoàn/trả`.
  - Bấm từng nhóm trên panel sẽ lọc thẳng bảng đơn bằng `logistics_watch`, không bắt vận hành mở Trung tâm API.
  - Dòng đơn hiển thị nhãn nhỏ như `Thiếu tracking`, `Đã đóng gói`, `Giao lỗi`, `Hoàn/trả` để nhìn vấn đề logistics ngay khi xử lý đơn.
  - Shop có API và shop không API được tách rõ: shop API ưu tiên đọc tracking/trace/AWB; shop không API chỉ là tham chiếu để quét trình duyệt, import file hoặc xử lý tay.
- `Đã xong phần video/tem phục vụ khiếu nại hoàn/trả`
  - OMS đã có nút `Quét QR code` trong panel `Theo dõi vận chuyển`: mở camera mobile, đọc QR/barcode mã đơn hoàn hoặc mã vận đơn rồi gọi `/api/returns/receive-scan` để xác nhận hàng đã hoàn về shop.
  - Shop có API dùng dữ liệu hoàn/trả đã đồng bộ từ sàn, shop không API dùng dữ liệu D1/import/browser; thao tác camera chỉ ghi nhận kho nội bộ, không gửi lệnh lên sàn.
  - `/api/cctv/scan-order` kiểm được mã đơn/mã vận đơn, tem đã tải về trong R2 và video đóng gói gần nhất.
  - `/api/cctv/scan-order` trả thêm `item_summary.total_qty`, `sku_count` và `speech_text`; trạm quay phát giọng đọc tiếng Việt khi quét mã để nhân viên biết đơn có bao nhiêu sản phẩm.
  - Trạm `cctv_packing.html` nếu quét mã vận đơn sẽ map về mã đơn thật trước khi lưu video, tránh lưu video bằng tracking number.
  - Trạm `cctv_packing.html` ưu tiên đọc nhanh QR + barcode vận đơn `CODE_128`, có chống quét trùng trong 1,2 giây và rút mã sạch từ QR dạng URL/query/JSON.
  - Trạm `cctv_packing.html` đã có luồng quay liên tục: quét mã đầu phát `Sẵn sàng`, quét mã vận đơn khác sẽ chốt video đơn cũ, phát `Đã lưu, tiếp tục đơn mới` và tự bắt đầu quay đơn mới.
  - Video đóng gói tải lên đã được ghi overlay trực tiếp trong file: `Ngày giờ quay` đủ ngày/tháng/năm giờ/phút/giây, `Mã vận đơn` đầy đủ và mã đơn nếu map được.
  - Trạm `cctv_packing.html` có khu `Cài đặt nhanh` hiển thị QR `STOP_PACKING`, nút tải QR và chế độ `Tối màn hình` để tiết kiệm pin nhưng vẫn giữ camera chạy khi trang còn mở.
  - UI ghi rõ giới hạn trình duyệt mobile: khóa/tắt hẳn màn hình điện thoại sẽ dừng camera, nên luồng web dùng màn hình tối + Screen Wake Lock thay vì hứa quét nền.
  - `/api/cctv/scan-order` chuẩn hóa payload QR/barcode thành `scan_code` và `scan_candidates`, giữ backend là lớp bảo vệ nếu frontend nhận chuỗi QR thô.
  - Kho video đóng gói hiển thị link tải video để dùng làm chứng cứ khiếu nại nếu đơn bị trả hàng/hoàn tiền.
  - OMS có `Kho tem in` để xem tem đã lưu, tem lỗi, tải lại, in lại và cấu hình mẫu/watermark theo từng sàn.
  - `/api/labels/status` trả summary + filter `status/platform/q` từ `order_labels`; UI không đọc R2 từng file khi mở kho để tránh vượt giới hạn Worker.
  - Mẫu tem có preview realtime, logo shop, watermark theo sàn, ký hiệu `REC` và lời nhắc khách quay video khi khui hàng; lớp này chỉ in chồng lên tem, không sửa mã vạch/QR gốc của sàn.
  - Giao diện `Mẫu & watermark` đã chỉnh lại theo hướng ShipXanh: tab sàn ngang, bảng lớp cấu hình, panel chỉnh từng lớp và preview mã vận đơn lớn để dễ thao tác.
  - Giao diện `Tùy chỉnh phiếu giao hàng` đã tham chiếu thêm nhiều mẫu ShipXanh: bánh xe mở setting từng lớp, nút `Lớp` giữ vai trò lớp/nhân bản, bảng mẫu có thời gian tạo và preview dạng phiếu thực tế với logo sàn, barcode, QR, tracking lớn, tiền thu hộ, lời nhắc quay video và footer hotline.
  - Hồ sơ khiếu nại lưu video, tem, mã return/reverse và trạng thái sàn đang xử lý để OMS không mất dấu sau khi gửi.
- `Đang làm dở / khóa an toàn`
  - Shopee đã có nền tracking, package detail, tem và dry-run `ship_order/mass_ship_order`; batch tem/job, lịch lấy hàng và FirstMile tracking/waybill là nhóm nên làm tiếp.
  - Lazada mới nên mở trước trace + AWB/document read-only; EPIS consign/RTS/cancel và Fulfillment/FBL phải có guard riêng trước khi gửi lệnh thật.

##### Checklist phase tiếp theo

- [x] Thêm theo dõi logistics trực tiếp trên trang Đơn hàng OMS
- [x] Thêm API đọc-only `/api/logistics-watch`
- [x] Thêm bộ lọc `logistics_watch` cho `/api/orders`
- [x] Thêm quét mã hoàn về kho và xác nhận đã nhận hoàn nội bộ
- [x] Thêm quét camera QR/barcode trên OMS để mã đơn hoàn/mã vận đơn tự xác nhận đơn đã hoàn về shop
- [x] Thêm kiểm tra tem tải về + video đóng gói theo mã đơn/mã vận đơn
- [x] Thêm `Kho tem in` có tab tem đã lưu, tem lỗi, tải lại/in lại và mẫu watermark preview realtime
- [x] Sửa công tắc, thêm mẫu và bấm hàng mẫu trong tab tuỳ chỉnh phiếu giao hàng
- [x] Thêm hồ sơ khiếu nại hoàn/trả và tab `Đang Khiếu Nại`
- [x] Nối Shopee `returns.upload_proof` để gửi video chứng cứ khi người vận hành xác nhận
- [ ] Chuẩn hóa `shipment_core`
- [ ] Nối Shopee logistics SLA, batch tem/job và FirstMile
- [ ] Nối Lazada trace + AWB/document read-only thành luồng vận hành riêng
- [ ] Nối Lazada EPIS/Fulfillment/FBL có preview, guard, quyền admin và log trước khi thao tác thật
- [ ] Đồng bộ trạng thái label/fulfillment vào OMS
- [ ] Nối Lazada reverse/return media upload và phản hồi khiếu nại nếu endpoint/quyền app đủ

---

#### 11. Tài khoản shop, hiệu suất shop, sức khỏe tài khoản

##### Module endpoint liên quan

**Shopee**
- `AccountHealth`
- `Shop`

**Lazada**
- `Seller API`

##### Tính năng có thể làm

- Shop performance
- Penalty / late orders / listing issues
- Seller metrics cập nhật mới nhất
- Kiểm tra shop còn active hay không
- Cảnh báo KPI vận hành xấu trước khi đẩy ads/promo mạnh
- Shopee Shop API theo hình đã rà: `get_shop_info`, `get_profile`, `update_profile`, `get_warehouse_detail`, `get_shop_notification`, `get_authorised_reseller_brand`, `get_br_shop_onboarding_info`, `get_shop_holiday_mode`, `set_shop_holiday_mode`

##### Trạng thái hiện tại

- `Đã xong phần đọc / đang khóa phần ghi`
  - Đã nối nhóm endpoint Shopee Shop trong checklist và Advanced API center.
  - Các endpoint đọc như `get_shop_info`, `get_profile`, `get_warehouse_detail`, `get_shop_notification`, `get_authorised_reseller_brand`, `get_br_shop_onboarding_info`, `get_shop_holiday_mode` đã có snapshot read-only trong Trung tâm API.
  - Các endpoint ghi `update_profile` và `set_shop_holiday_mode` phải có preview payload, quyền admin, log và xác nhận riêng vì thay đổi hồ sơ/trạng thái shop thật.

##### Checklist phase tiếp theo

- [ ] Tạo `shop_health_core`
- [x] Nối read-only Shopee Shop profile/warehouse/notification/brand/holiday mode vào core shop chung
- [ ] Thiết kế guard cho `update_profile` và `set_shop_holiday_mode`, chưa bật apply thật khi chưa có màn xác nhận
- [ ] Dashboard penalty / listing issues / late orders
- [ ] Nối seller metrics Lazada
- [ ] Nối account health Shopee

---

#### 12. Livestream, content AI, membership, mở rộng sau

##### Module endpoint liên quan

**Shopee**
- `Livestream`
- `Public`
- `Merchant`

**Lazada**
- `LazLive API`
- `Content API`
- `Membership API`
- `LazLike API`

##### Tính năng có thể làm

- Livestream metrics
- Content enhancement
- Membership / loyalty
- Nội dung AI hỗ trợ seller
- Theo dõi tương tác khách hàng mở rộng

##### Trạng thái hiện tại

- `Chưa làm`

##### Checklist phase tiếp theo

- [ ] Chỉ bắt đầu sau khi xong order/product/ads/chat/video/payment

---

#### Thứ tự ưu tiên hoàn thiện tổng thể

##### Ưu tiên 1: dữ liệu sống còn

- [x] `return_reverse_core` (backend/API/UI đã kiểm production)
- [x] `order_finance_core`
- [ ] `marketplace_push_core` (core/subscription probe + queue incremental OMS đã deploy; còn Shopee partial partner app và Lazada Message Service)
- [x] `inventory_stock_core` bản Lazada nâng cao (core/route/FBL probe đã deploy; production đã xác nhận shop hiện chỉ có `seller_quantity`, chưa có warehouse/channel/FBL binding)

##### Ưu tiên 2: vận hành bán hàng

- [x] `promotion_tool_core` (core/route + Shopee Discount/Voucher/Bundle/Add-On/Flash + Lazada Seller Voucher/Free Shipping/Flexicombo read-only + batch/cron lát cắt + UI page con/drilldown/preview khóa đã deploy và kiểm production; còn Early Bird apply thật và luồng duyệt/rollback)
- [x] `review_core` (core/route + Shopee get_comment read-only + Lazada history/list adapter + repair mapping theo catalog/knowledge + UI Trung tâm API + dashboard sản phẩm/ADS + reply preview khóa đã deploy và kiểm production; catalog gap đã về `0`, còn hàng đợi duyệt reply thật và batch nhiều lượt nếu cần phủ Lazada sâu hơn)
- [x] `video_library_core` Lazada (Media Center upload/detail/quota/remove + kho D1/R2; chưa có analytics/list chính thức)
- [ ] `ads` apply thật có guard theo role

##### Ưu tiên 3: tối ưu tăng trưởng

- [ ] shop health / seller metrics
- [ ] livestream / content / membership

##### Ghi chú phase chat TikTok mới nhất

- TikTok browser fallback đã chuyển sang `thread-first`: preview chỉ để phát hiện hội thoại thay đổi, thread là nguồn tin nhắn thật.
- Worker dedupe TikTok đã bỏ `sent_at` khỏi fingerprint để cleanup được cả dữ liệu lặp giữa nhiều lượt quét cũ và mới.
- Production đã cleanup TikTok shop `0909128999` theo 2 lượt (`163` row + `153` row trùng); hội thoại `t_thzy2` còn `5` dòng thật, preview còn 1 câu cuối, không còn lặp chuỗi `18:14 / 18:15 / 18:19 / ...`.

---

#### Nguyên tắc cập nhật file này

Sau mỗi phase phải cập nhật:

1. Dòng trạng thái của nhóm vừa làm.
2. Checklist đã tick được gì.
3. Phần nào bị khóa an toàn.
4. Phần nào bị chặn bởi quyền/app.
5. Cách shop không API đang fallback.

#### Ghi chú 2026-05-14 - Refactor source và mở luồng vận hành ADS/Discount

- [x] Route Worker đã gom theo feature folder (`routes/admin`, `routes/api`, `routes/ads`, `routes/orders`, `routes/products`, `routes/discounts`, `routes/marketplace-chat`...), public URL không đổi.
- [x] Core Worker đã gom theo domain (`core/orders`, `core/products`, `core/ads`, `core/promotions`, `core/shops`, `core/chat`...), import nội bộ đã cập nhật.
- [x] Frontend JS/CSS root đã gom theo feature, HTML đã trỏ sang đường dẫn mới.
- [x] Product create/update dùng dữ liệu thật người dùng nhập, không dùng tên/SKU mặc định; hỗ trợ variant nhiều SKU.
- [x] Đơn chuyển `Đã đóng gói` tự kiểm và retry tem: shop API gọi refresh label, shop không API tạo job local/helper có log.
- [x] TopPicks đọc/phân tích cache không còn crash do thiếu dependency; dữ liệu trống trả empty state.
- [x] ADS Guard tách Shopee/Lazada và lấy campaign/adgroup từ ADS snapshot theo shop; vẫn có manual advanced khi cần đối soát.
- [x] Discount có bộ lọc shop/tồn/doanh thu/hiệu quả/trạng thái và nhãn tiếng Việt chuẩn.
- [x] Shopee Voucher/Bundle/Add-On/Flash Sale hiển thị là luồng có preview/apply guard khi backend hỗ trợ; Lazada promotion write live giữ read-only nếu chưa có adapter chính thức.
- Shop có API: chạy qua Open Platform/cache D1, có guard preview/apply và log.
- Shop không API: không gắn nhãn API; dùng import/browser/helper hiện có cho label/cache khi có đường fallback, còn thao tác sàn không hỗ trợ thì hiện lý do rõ.

#### Ghi chú 2026-05-15 - Shopee promotion/ADS/TopPicks verify-first

- [x] Shopee Discount, Voucher, Bundle, Add-On, Flash Sale, ADS Manual Product Ads và TopPicks đã chuyển sang kết quả action thống nhất: có endpoint, action, shop, object_id, request_id, payload đã che secret, raw error/response và `verify_result`.
- [x] Mọi mutation Shopee trong các route đã sửa chỉ được coi là thành công khi refetch từ Shopee xác nhận `verified=true`; cache D1 chỉ cập nhật sau dữ liệu refetch, không dùng cache để giả lập thành công.
- [x] Flash Sale create bị khóa nếu thiếu `timeslot_id` thật từ `/api/v2/shop_flash_sale/get_time_slot_id`; UI ghi rõ start/end chỉ để đối chiếu, không thay thế timeslot.
- [x] ADS campaign status/budget/ROAS target đi qua `/api/v2/ads/edit_manual_product_ads`, sau đó refetch `/api/v2/ads/get_product_level_campaign_setting_info` để verify.
- [x] TopPicks UI ghi rõ API Shopee không trả attribution đơn hàng trực tiếp; số mua kèm nếu có phải đến từ tracking/order nội bộ, không tự kết luận từ API.
- [x] Tab `Cập nhật cache` và feature card không còn nhãn "Ghi thật: đã mở" nếu chưa có verify live; card tách read/cache với action ghi thật.
- [ ] Live mutation an toàn chưa chạy trong phase này vì chưa có `SHOPEE_AUDIT_SHOP` và allowlist object đã được phép thao tác. Chưa được ghi là "đã kết nối Shopee thật" nếu thiếu live response + request_id + refetch verify.

##### Trạng thái shop

- Shop có API: khi có token/quyền hợp lệ, route sẽ gọi Open Platform thật, tự refresh token ở luồng đã có helper, refetch verify và trả lỗi chi tiết nếu Shopee từ chối.
- Shop thiếu quyền/token: UI/API phải hiển thị thiếu quyền hoặc lỗi endpoint cụ thể, không hiện nút gây hiểu nhầm là đã ghi thật.
- Shop không API: chỉ được đọc cache/import/browser helper có log; không gắn nhãn đồng bộ API và không dùng cache để báo Shopee đã thay đổi.


##### Ghi ch? phase chat UI ??n h?ng v? n?t nh?n kh?ch

- OMS ?? s?a nh?n n?t `Nh?n kh?ch` v? ti?ng Vi?t c? d?u, b? chu?i l?i font/m? h?a ? c?t `Shop / KH`.
- Tab `??n h?ng` trong chat ?? b? c?c note v?ng d?i v? b? toolbar sync trong panel ph?i; panel ch? c?n card ??n v? n?t `Ch?n tr?ng th?i ??n`.
- N?t `??ng b? ??n h?ng` ?? chuy?n l?n header h?i tho?i cho shop c? API ??n h?ng; shop kh?ng API kh?ng hi?n n?t n?y.
- Header chat ???c ?p rerender l?i ngay sau khi context ??n h?ng t?i xong, k? c? thread seed ho?c thread ?t tin, ?? tr?ng th?i sync kh?ng b? tr? hi?n th?.
#### Ghi chú 2026-05-10 - Chat Shopee API shop `chihuy2309`

- [x] Xác nhận production `chihuy2309` là Shopee shop có API chat: `transport=api`, `scan_mode=api_direct`, token còn sống.
- [x] Sửa seed hội thoại từ OMS để shop Shopee có API không bị ép `transport=browser`.
- [x] Sửa frontend để hội thoại Shopee thuộc shop API không fallback helper local `/chat-send` đại trà khi bấm `Gửi`.
- [x] Cập nhật 2026-05-10: mở ngoại lệ có kiểm soát cho hội thoại `oms_order_seed` Shopee thiếu `buyer_id`; luồng vẫn thử API trước, chỉ fallback helper local sau lỗi `missing_buyer_id`.
- [x] Sửa helper local Shopee Webchat để cửa sổ automation thấp vẫn tìm được ô nhập; dry-run `phuongto.rt / chihuy2309` đã chọn đúng khách, bấm gửi và chặn request thật với `send_request_captured=true`.
- [x] Sửa chuẩn API cho nút `Nhắn khách` từ đơn Shopee API: lấy `buyer_user_id` từ `/api/v2/order/get_order_detail`, lưu `orders_v2.buyer_id`, cập nhật hội thoại seed và dry-run `send_message` đã sinh `to_id=243511413` cho đơn `260508T7H2B2A8`.
- [x] Sửa lỗi Shopee `first_chat_without_order_info` khi gửi tin đầu tiên từ đơn: nếu text thường bị chặn, Worker tự gửi lại qua SellerChat `send_message` với `source_type=order` và `source_content.order_sn`; production đã gửi thật nội dung `ok` cho `phuongto.rt / chihuy2309`, Shopee trả `message_id=2412547899391328626`.
- [x] Backend thử kéo metadata từ `/api/v2/sellerchat/get_conversation_list` trước khi báo thiếu `buyer_id`.
- [x] Dry-run production ban đầu cho `phuongto.rt / automation-shopee-seed-nhe6qz` xác nhận lỗi gốc là thiếu `buyer_id`; cập nhật mới đã lấy `buyer_user_id` từ Order API nên seed này dry-run ra payload `send_message` OK.
- [x] Dry-run production với thread Shopee API có `buyer_id` sinh payload `send_message` đúng, xác nhận luồng API không bị hỏng.
- [x] Kiểm trực tiếp Open Platform bằng profile `ShopeeOpenPlatform` và cập nhật local reference + JSON tra nhanh: ghi 18 endpoint `v2.sellerchat.*`, trạng thái `error_auth`, `webchat_push`, `delete_message` và nhóm media/read/unread/pin/mute.
- [x] Đối chiếu các tên endpoint mở thread từ đơn như `open_conversation`, `open_session`, `get_conversation_by_order_sn`, `get_order_conversation`, `start_conversation`: Open Platform trả `error_not_exists`.
- [x] Thêm route production `POST /api/chat/shopee-permission-probe` để test quyền SellerChat bằng token shop thật; endpoint ghi chỉ probe bằng payload trống/sai tham số, không gửi tin thật.
- [x] Thêm nút `Test quyền Shopee Chat` trong tab `AI & Luật` để sau này kiểm lại quyền API ngay trên web.
- [x] Production probe `chihuy2309` xác nhận SellerChat core có quyền thật: `ok=5`, `reachable_param_error=11`, `permission_blocked=4`; `send_message` tới được nhưng cần `buyer_id/to_id`, offer endpoint trả `api_suspended`.
- [x] Rà Open Platform live cho media chat: thấy `v2.sellerchat.upload_image` + `send_message` cho ảnh, `webchat_push` có ví dụ emoji/image/video inbound; rà thêm announcement `content_id=1052` xác nhận luồng video chat `v2.sellerchat.upload_video` -> `v2.sellerchat.get_video_upload_result` -> `v2.sellerchat.send_message`.
- [x] Production probe `chihuy2309` cho video chat: `upload_video` và `get_video_upload_result` đều `reachable_param_error`, tức endpoint tới được nhưng cần schema đúng; dry-run `/api/chat/send` đã trả payload `send_message` `message_type=video`.
- [x] Sửa core đọc media Shopee: text emoji giữ nguyên, `message_type=image/video/sticker/emoji` không còn bị nhầm sang product/file; đã dọn 24 dòng image cũ trong D1 và kiểm production render ảnh OK.
- [x] Mở luồng gửi ảnh/video Shopee trong backend/UI: ưu tiên upload chính thức, nếu upload còn `param_error` thì thử gửi bằng URL media OMS qua `send_message`; dry-run production đã sinh payload `message_type=image` và `message_type=video` với URL tuyệt đối.
- [x] Sửa UI chat để thấy rõ chức năng media đã mở: nút `Ảnh/video API`, dòng trạng thái `Ảnh/video API` trong khung soạn, mobile có `Album API`/`Chụp API`; production mobile `390x844` đã chọn file test và preview hiện không tràn ngang.
- [ ] Schema upload chính thức vẫn chưa chốt: sample probe `upload_image` đã tới endpoint nhưng mọi biến thể request hiện trả `param_error`; `upload_video`/`get_video_upload_result` cũng mới xác nhận endpoint tới được, còn thiếu schema chi tiết vì `doc/api` vẫn trả `error_auth`.
- [ ] Endpoint Shopee chính thức mở thread từ `order_sn` vẫn chưa thấy trong public docs; text từ đơn đã gửi được bằng `send_message` kèm order context, còn endpoint mở thread riêng chỉ cần nếu sau này muốn tạo/lấy thread trước khi gửi.

- 2026-05-18: OMS/Dashboard fee phase 1 đã chuẩn hóa `Sàn hỗ trợ khách` / `Voucher từ sàn/Shopee` là cùng một dữ liệu API từ `order_fee_details.raw_data` và cộng vào tổng phí trừ. Popup phí đơn hàng chuyển sang tab `Khách thanh toán`, `Sàn thanh toán`, `Lợi nhuận`, `Nguồn API`; shop có API dùng raw fee detail trước, shop không API vẫn fallback cost setting/import và phải hiện rõ nguồn.
- 2026-05-19 TikTok Seller Center finance: đã thêm guard không nâng estimate cũ thành `actual_income`, không hạ actual confirmed về `NULL`, batch eligibility tối đa 20. Production order `584098737148888997` vẫn pending vì chưa có `Số tiền bạn kiếm được`; Finance guard sau rebuild `sync_payment=false` pass và duplicate orders/items = 0.
#### OMS/Core Hotfix 2026-05-20

- Shopee official read endpoints used for OMS tracking/status/detail:
  - `/api/v2/order/get_order_detail`
  - `/api/v2/logistics/get_tracking_number`
  - `/api/v2/logistics/get_tracking_info`
  - Label download flow remains guarded to shipping document parameter/create/result/download only; no `ship_order`, `mass_ship_order`, `arrange`, `confirm`, or `cancel`.
- Lazada official endpoints used or documented for OMS/Core:
  - Order detail/items: `/orders/get`, `/order/items/get`
  - AWB/document: `/order/package/document/get`
  - Tracking timeline: `/logistic/order/trace`
  - Finance/settlement: `/finance/transaction/details/get`, `/finance/transaction/accountTransactions/query`, `/finance/payout/status/get`
- Source routing is fixed:
  - Shopee API: `chihuy1984`, `chihuy2309`, `phambich2312`
  - Lazada API: `kinhdoanhonlinegiasoc@gmail.com`
  - Shopee Seller Center fallback: `khogiadungcona`
  - TikTok Seller Center/local helper fallback: `0909128999`
- OMS panel `Đồng bộ & tải lại` must dry-run by date/shop/platform before real small batch. Label retry uses `POST /api/label/retry-failed`; order backfill uses `POST /api/orders/manual-sync/backfill`.
- Lazada API finance missing permission/data must show `api_permission_missing` or `Thiếu dữ liệu Finance API`; cost setting must not be labeled confirmed API fee.
- Home links: `Quét mã` is QR packed/cancel/return; `Ghi hình` is CCTV/video packing.

#### OMS/Core follow-up 2026-05-20

- [x] Endpoint-first guard added to `AGENTS.md`, repo/local Skill, `PROJECT-CURRENT-STATE.md`, and test `scripts/test-endpoint-first-guard.mjs`.
- [x] TikTok pending settlement guard: no settlement => `actual_income=null`, `actual_income_confidence=none`, `estimated_income_source=tiktok_estimated_fee`, OMS label `Thực nhận tạm tính` / `Lãi tạm tính`.
- [x] Shopee tracking endpoint remains `/api/v2/logistics/get_tracking_info`; Lazada tracking endpoint remains `/logistic/order/trace`; cached Tracking Core events stay visible when API call is blocked.
- [x] Lazada chat bridge added for Chat Worker through `/im/session/list`, `/im/message/list`, `/im/message/send`; missing IM permission/token is explicit.
- [x] Lazada Finance source normalized to `/finance/transaction/details/get` and `lazada.finance.transaction.details.get`.
- [x] D1/fetch guard still covered by `/api/orders limit=200` chunking tests and frontend last-good-data banner tests.
- [x] Production 2026-05-20: `/api/orders?limit=200` pass, Shopee tracking order `260520UWGXD1S9` has API timeline, Lazada tracking order `525472804102182` returns empty reason from `/logistic/order/trace`, TikTok order `584104642942568017` stays manual/local helper.
- [x] Production 2026-05-20: Shopee `Nhắn khách` from order sent safe `ok`; Lazada opened Chat Worker but send failed safely with `missing_session_id`; TikTok did not fake send.
- [x] Production 2026-05-20: OMS static Worker `af727200-7f3c-4c94-8118-58b5819e9144` pass responsive on loaded production tab desktop/tablet/mobile.

#### Runner browser lifecycle 2026-05-20

- [x] Shopee no-API và TikTok Seller Center fallback không được ghi `running/completed` nếu chưa có `browser_launch_requested`.
- [x] Job runner ghi lifecycle rõ trong `log_text.lifecycle_events`: `runner_picked`, `browser_launch_requested`, `browser_launched`, `login_checking`, `runner_started`, `runner_finished`.
- [x] TikTok `0909128999` dùng profile automation `E:\shophuyvan-python-automation\profiles\browser\shophuyvan-runner-tiktok`, headful, Chrome PID `11996`, CDP `9331`, final job `1110` completed.
- [x] Shopee no-API `khogiadungcona` dùng profile automation `E:\shophuyvan-python-automation\profiles\browser\HuyVan_Bot_Data_khogiadungcona`, headful, Chrome PID `4132`, CDP `9332`, final job `1111` completed.
- [x] `one_shot_batch_completed` chỉ lưu history/status, không còn là pause chặn lần chạy mới.
- [x] Safety: không dùng profile user cho automation, không `taskkill chrome.exe`, không đóng Chrome user.

#### Cập nhật 2026-05-21 - Automation và endpoint first

- Shopee API shops `chihuy1984`, `chihuy2309`, `phambich2312`: order/status/tracking/label/finance phải kiểm và dùng Shopee Open Platform/Worker API trước; không Seller Center Chrome fallback.
- Lazada API `kinhdoanhonlinegiasoc@gmail.com`: dùng Lazada Open Platform/Worker API; không Chrome fallback.
- Shopee no-API `khogiadungcona` và TikTok `0909128999`: mới được dùng local Python/Chrome automation bằng profile map chuẩn.
- Label endpoint: API shop dùng document download route đã guard `allowFulfillmentAction=false`; no-API/TikTok dùng `retry_label` runner, không ship/arrange/confirm/cancel.

#### Cập nhật 2026-05-21 - E2E endpoint/readback checklist

- [x] TikTok Finance Transactions: Seller Center fallback đúng profile, đã bấm `Xem chi tiết`, parse settlement panel, Finance Core readback `estimated_income=67.755`, `actual_income=null`.
- [x] TikTok Logistics: Seller Center detail đúng profile, đã bấm `Thông tin kho vận`, Tracking Core có events cho order `584128214410102531`.
- [x] TikTok Label: `retry_label` local Chrome read-only tải PDF sample `584123080227784403`, Label Core `downloaded`, không ship/arrange/confirm/cancel.
- [x] TikTok Chat: mở Seller Center chat từ order đúng khách/order ở mức manual-ready, không gửi tin live.
- [x] Shopee no-API Finance: Seller Center detail đúng profile, sample `260520VPM23704` có settlement `70.030` và voucher taxonomy đúng.
- [x] Shopee no-API Tracking/Chat: đã bấm `Mở rộng` và `Chat ngay`; Tracking Core source `shopee_seller_center_tracking_expanded`, chat mini panel mở đúng khách/order, không gửi tin.
- [x] Lazada API Order/Status/Trace: route Worker/Open Platform chạy lại cho shop `kinhdoanhonlinegiasoc@gmail.com`, không Chrome.
- [x] Lazada Label: document route read-only trả `not_ready/pending_retry` an toàn; không fulfillment write.
- [ ] Lazada Finance actual: chưa có settlement confirmed trong readback, tiếp tục ghi `missing:lazada_finance_api` / `Lãi tạm tính`, không dùng cost setting làm actual.

#### Cập nhật 2026-05-21 - OMS blocker hotfix checklist

- [x] Lazada `chat-target` không còn 500 khi thiếu conversation row; trả `not_connected/manual_required/lazada_conversation_not_found`.
- [x] Shopee API bucket dùng Label Core + Tracking Core làm điều kiện `Đã Xử Lý`; đơn chưa có tem/tracking vẫn ở `Chờ Xử Lý / Chưa Xử Lý`.
- [x] TikTok Seller Center finance override cost setting fallback; `584123080227784403` không còn badge/warning/row cost setting và `estimated_income=67.755`, `actual_income=null`.
- [x] TikTok legacy `1.620đ` không còn là `actual_income`; map về `sfr_service_fee/tiktok_sfr_fee` và giữ `pending_settlement`.
- [x] UI phân biệt observed zero/missing: buyer shipping observed 0 hiển thị `0đ`, missing hiển thị `Chưa có dữ liệu`; `original_product_amount` không copy mù từ `product_after_discount`.
- [x] Row có cost hợp lệ không hiện `Cập nhật Vốn`; combo map persistence/readback được test bằng Core route.
- [x] Retry label route giữ `retry_label -> taitem.py`; dry-run production không có eligible safe sample nên không chạy live.
- [x] Production browser verification pass desktop/tablet/mobile bằng profile `E:\codex-chrome-profiles\shophuyvan-test`; không gọi send/ship/arrange/confirm/cancel/Payment live.

#### Cập nhật 2026-05-21 - OMS Core-first regression lock

- [x] Shopee Label Core API endpoint đã kiểm theo Open Platform Logistics: `/api/v2/logistics/get_shipping_document_parameter`, `/api/v2/logistics/create_shipping_document`, `/api/v2/logistics/get_shipping_document_result`, `/api/v2/logistics/download_shipping_document`.
- [x] Required keys chứng từ in: `order_sn`; `package_number` khi đơn có package/split order; `tracking_number` khi kênh vận chuyển yêu cầu đã có mã vận đơn; `shipping_document_type`; auth/query `shop_id`, `partner_id`, `timestamp`, `access_token`, `sign`; response/result dùng `request_id` và `status=READY|PROCESSING|FAILED`.
- [x] Shopee API OMS bucket dùng Core read-model: tracking thật + label thiếu vào `waiting_label` / `Chờ Tem In`; tracking thiếu mới vào `unprocessed` / `Chưa Xử Lý`; count/list cùng filter `WAITING_LABEL` và tracking-missing.
- [x] Finance Core readback production đã khóa `2605211PH999WY`, `260520VPM23704`, TikTok `584123080227784403`; cost setting không override API/Seller Center, observed zero giữ `0`, missing giữ `null`.
- [x] Regression lock `node scripts/check-oms-core-regression-lock.mjs` pass 11 case Core/OMS/Finance/Label/Chat/Automation. Production deploy cuối: Worker `a89f228f-a767-4bd3-87c5-bdbe38dcdd2b`, static `b756f2fa-3ba4-41f0-8041-4a182d5e1907`.

#### Cập nhật 2026-05-22 - OMS date scan Core-first

- [x] Manual date scan route `/api/orders/manual-sync/backfill` hỗ trợ `retry_label`, `sync_finance`, `refresh_tracking`, `sync_detail`, `scan_all_errors`.
- [x] `date_field` khóa trong `created_at`, `updated_at`, `status_updated_at`, `last_synced_at`; live chạy selected order ids từ dry-run.
- [x] Label/Finance/Tracking queues trả đủ field Core bắt buộc và không dựa frontend filter.
- [x] TikTok Seller Center detail order `584117718394898329` readback pending settlement đúng: estimated `63.380`, actual `null`, SFR `1.620`, no cost setting.
- [x] Regression lock mở rộng pass các case TikTok breakdown, label retry queue, finance resync queue, terminal finance, tracking resync queue, manual date scan, dry-run contract, live selected list, UI payload-only.
- [ ] Production UI bằng profile `E:\codex-chrome-profiles\shophuyvan-test` cần đăng nhập lại để kiểm modal date scan sau deploy.

#### Cập nhật 2026-05-22 - OMS vận hành manual/Core và TikTok finance/tracking

- [x] Production UI bằng profile `E:\codex-chrome-profiles\shophuyvan-test` đã mở lại được sau deploy; không còn blocker login trong lượt kiểm này.
- [x] Manual run shop field chuyển thành Core shop select: `#botDateScanShop=SELECT`, option TikTok `0909128999` hiển thị theo Core shop/read-model, không nhập tay tên shop.
- [x] `pull_orders`/`Kéo đơn mới` không còn trong dropdown tác vụ thủ công; nút riêng `#btnPullAllCoreShops` nằm ngoài modal để kéo đơn toàn bộ shop khi cần.
- [x] Responsive production pass desktop `1366x900`, tablet `820x1180`, mobile `390x844`; OMS và modal `Cài đặt vận hành` không tràn ngang.
- [x] Nút `Kéo đơn toàn bộ shop` đã bấm production và có trạng thái cuối: TikTok job `1383` completed, Shopee no-API job `1384` completed, job phát sinh `1385` completed.
- [x] Radar/local helper có bằng chứng chạy thật: `refresh_status` jobs `1369/1372`, `retry_label` jobs `1378/1379`, `pull_orders` jobs `1380/1382/1383/1384`, `sync_finance` job `1389`, không chỉ mở Chrome rồi tắt.
- [x] Job rỗng `1388/1392` được chuyển `completed_no_change` vì thiếu `selected_order_ids/order_ids`; rule mới là không mở Chrome automation cho job rỗng sau Core preview.
- [x] TikTok Tracking Core order `584118922740139598` lấy đúng `tiktok_seller_center_logistics_drawer`, tracking `TTVN1080793108`, 7 event logistics, không parse nhầm timeline nội bộ.
- [x] TikTok Finance Core order `584118922740139598` khớp Seller Center: COD, `75.000/90.000/-15.000/0/0/75.000`, phí `-9.750/-4.500/-3.000/-750/-375`, total fee `-18.375`, estimated income `56.625`, profit `30.625`.
- [ ] Queue production còn một số job queued có selected/order ids thật từ lượt trước; đây không phải lỗi job rỗng, cần lượt riêng nếu muốn dọn sạch toàn queue.

#### Cập nhật 2026-05-22 - Shopee affiliate, label PDF và automation log

- [x] Shopee Payment endpoint `/api/v2/payment/get_escrow_detail` đã kiểm Open Platform và map `order_ams_commission_fee` vào Finance Core `affiliate_fee`.
- [x] OMS `Sàn thanh toán` hiển thị `Phí hoa hồng Tiếp thị liên kết` từ API, verified production order `260517M6SFEXD5` với giá trị `-11.286đ`.
- [x] Shopee/API label Core reject HTML label cũ; label hợp lệ phải là PDF. Verified refresh PDF cho `2605211C2HMCTT` và `2605211B36B1W5`.
- [x] TikTok parser/status Core không bỏ qua order trong layout mới; live `refresh_tracking` job `1435` completed và chuyển `584123080227784403` sang `Đang giao` khi Tracking Core có event ĐVVC thật.
- [x] `Kéo đơn toàn bộ shop` production không còn chạy mù: modal hiển thị API counts và job rows; jobs `1468/1469` terminal `completed` với số quét/tạo/cập nhật/lỗi.
- [x] Regression/test cuối pass: `node scripts/check-oms-core-regression-lock.mjs`, `node --check`, `python -m py_compile`, `git diff --check`.

#### Cập nhật 2026-05-22 - Business log và Chat bridge

- [x] Automation jobs phải ghi business summary và per-order result trước khi coi là pass: scanned/created/updated/unchanged/skipped/failed, changed fields, skip/error, Core readback.
- [x] TikTok no-API `pull_orders` đã verified live bằng Chrome headful với jobs `1579` và `1599`; parser table layout không bỏ đơn thiếu ngày giờ và có log cảnh báo rõ.
- [x] TikTok `retry_label` no-PDF-ready đã phân loại đúng `completed_no_change`/`skipped`; verify job `1641` có per-order `skip_reason=label_pdf_not_ready`.
- [x] Shopee API Chat/CSKH bridge đã verified production bằng message `dạ`, readback `sent` với `platform_message_id`.
- [x] UI final verified bằng Chrome profile ShopHuyVan: Chat/CSKH và OMS modal không tràn ngang trên mobile/tablet/desktop; composer Chat có nút `Gửi` enabled.
- [x] TikTok no-API chat giữ đúng boundary: không fake API send, đi `browser_helper_queue`/manual helper từ Core chat-target.
- [ ] Queue cũ có selected/order ids thật cần replay/dọn riêng nếu muốn kiểm sạch toàn bộ backlog.

#### Cập nhật 2026-05-23 - Label/Tracking/Product readback

- [x] Shopee API label retry: cron phải gọi `/api/label/retry-failed` để xử lý lại `pending_document_generation`, `shopee_pdf_not_ready`, `pending_retry`, `error`, `missing`, `eligible`; verified live order `2605236301GU3V` tải PDF thành công qua Open Platform document flow.
- [x] Lazada API label: khi Order/Status Core chưa tới trạng thái có thể tải tem, UI/OMS phải hiển thị `not_ready` thay vì giữ lỗi cũ `label_download_error`; không dùng Seller Center fallback cho shop API.
- [x] OMS Product read-model: item TikTok/no-API thiếu ảnh/vốn phải enrich từ Product Core `products/product_variations` trước khi hiện nút `Cập nhật Vốn`; verified `584153607620625999` vốn `22.000đ`, ảnh thật và không còn nút cập nhật vốn.
- [x] OMS tracking drawer: khi Open Platform trả cả `PICKED_UP` và nhiều `ORDER_CREATED`, UI chỉ giữ event vận chuyển có giá trị và dedupe event tạo đơn để timeline gọn.
- [ ] Promotion price apply: Shopee API/TikTok/no-API bulk chỉnh giá khuyến mãi chưa pass checklist write-live. Trước khi bật phải kiểm endpoint chính thức, permission, payload model/item id, readback Seller Center/Open Platform và rollback/preview.

#### Cập nhật 2026-05-23 - Shopee Discount live-write via Promotion Core

- [x] `/api/v2/discount/get_discount_list` dùng sync Discount Core cho shop Shopee API.
- [x] `/api/v2/discount/get_discount` dùng detail/readback Discount Core.
- [x] `/api/v2/discount/update_discount_item` allowlisted cho Promotion Core live-write, yêu cầu admin confirm, dry-run preview và readback.
- [x] Production live-write sample shop `chihuy1984`, SKU `400348_100_day_dai_100mm`: đổi `9.900đ -> 10.000đ` thành công, readback verified, sau đó revert `10.000đ -> 9.900đ` thành công.
- [x] Product Master flow giá KM không gửi/hiển thị stock proposal.
#### 2026-05-25 - Chat/CSKH stale 22/05 hotfix

- [x] UI Chat/CSKH mặc định `Tất cả kênh`, không còn ẩn tin TikTok mới sau filter Shopee.
- [x] Nút `Tin mới` production gọi đầy đủ: Shopee/Lazada API sync và helper no-API Shopee/TikTok.
- [x] TikTok no-API helper từ UI dùng `browser_thread_detail`, Chrome visible/headful, viewport lớn để đọc thread thật.
- [x] Readback production thread TikTok có cả `sender_type=customer` và `sender_type=shop`, `last_synced_at=2026-05-25T15:42:57.326Z`.
- [x] Shopee/Lazada API endpoint chính thức quét thành công nhưng không có message mới: Shopee mỗi shop listed `30` và skipped unchanged `30`; Lazada listed `20` và skipped unchanged `20`.
- [x] Shopee no-API `khogiadungcona` profile webchat thật đang empty; helper trả `no_messages`, không fake dữ liệu.
#### ADS luật tự động, Flash Sale tự động và dọn chương trình cũ 2026-05-25

- `ADS UI`: đã bỏ tab `Đồng bộ dữ liệu` và `Cài đặt`; ADS chỉ còn `Tổng quan`, `Sản phẩm cần xử lý`, `Luật tự động ADS`, `Nhật ký thao tác`. Đồng bộ chuyển thành nút `Kéo ADS` ở header và log trong nhật ký.
- `ADS automation Core`: thêm route lưu/readback/tắt khẩn cấp `/api/ads/automation/settings`, `/api/ads/automation/run-now`, `/api/ads/automation/emergency-stop`; dùng `ads_automation_settings` và `ads_action_logs`.
- `Shopee ADS endpoint đã dùng`: `/api/v2/ads/edit_manual_product_ads`, `/api/v2/ads/edit_auto_product_ads`, `/api/v2/ads/edit_manual_product_ad_keywords`; readback `/api/v2/ads/get_product_level_campaign_setting_info`. Delete/archive campaign/adgroup/product ads chưa mở nút nếu chưa có sample phá huỷ an toàn và readback riêng.
- `Lazada ADS endpoint đã kiểm trong reference`: `/sponsor/solutions/campaign/deleteCampaign`, `/sponsor/solutions/adgroup/deleteAdgroupBatch`, update campaign/adgroup hiện có. UI cleanup chỉ hiện live action khi adapter/readback production đủ.
- `Shopee Flash Sale tự động`: thêm màn trong Khuyến mãi sàn; endpoint tham chiếu chính thức gồm `/api/v2/shop_flash_sale/get_shop_flash_sale_list`, `/api/v2/shop_flash_sale/get_shop_flash_sale`, `/api/v2/shop_flash_sale/get_shop_flash_sale_items`, `/api/v2/shop_flash_sale/create_shop_flash_sale`, `/api/v2/shop_flash_sale/update_shop_flash_sale`, `/api/v2/shop_flash_sale/delete_shop_flash_sale`. UI cho lưu luật, khung giờ, sản phẩm và trạng thái `Chưa thể tự áp dụng` khi quyền/capability chưa đủ.
- `Shopee Discount/Voucher/Bundle/Add-On`: Discount update live đã có baseline; Voucher/Bundle/Add-On/Flash Sale chỉ mở ghi thật khi route có preview, quyền admin, action log và readback. Chương trình cũ không xoá khỏi Core lịch sử.
- `Lazada Promotion`: Voucher/Freeshipping/Flexicombo có activate/deactivate/update/remove theo reference LazOP; hiện vẫn khóa live-write nếu thiếu adapter payload/readback sample.
- `Open Platform check`: đã mở Shopee Open Platform và Lazada Open Platform bằng Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`; không dùng Seller Center fallback cho shop API.

#### 2026-05-26 - Promotion list visibility rule

- [x] Không phát sinh endpoint mới. Quy tắc hiển thị vận hành: danh sách chính của Promotion Core chỉ trả chương trình còn hiệu lực mặc định (`not_expired`).
- [x] Chương trình/voucher/Flash Sale hết hiệu lực giữ trong Core lịch sử; chỉ mở ở `Dọn chương trình cũ` và chỉ live-write xoá/kết thúc khi endpoint/capability hỗ trợ readback.

#### 2026-05-26 - Shopee Flash Sale time slot endpoint

- [x] Endpoint đã kiểm và đã dùng: Shopee `/api/v2/shop_flash_sale/get_time_slot_id`.
- [x] Route nội bộ: `GET /api/discounts/shopee/flash-sale/time-slots?shop=&start_time=&end_time=`.
- [x] Shop API áp dụng: Shopee `chihuy1984`, `chihuy2309`, `phambich2312`; route bắt buộc `shop`, không chạy cho `Tất cả shop`.
- [x] Payload endpoint đọc khung giờ dùng `start_time`, `end_time`; readback trả `timeslot_id`, `start_time`, `end_time`.
- [x] Production readback mẫu: shop `chihuy1984`, khung `2026-05-26 20:00-22:00`, `timeslot_id=273882997665795`, UI hiển thị `Đã khớp khung giờ sàn`.
- [x] Live-write Flash Sale chưa mở trong lượt này; các endpoint create/update/delete Flash Sale vẫn phải đi qua preview, capability, action log và readback verified trước khi hiện nút ghi thật.
#### Chat Core production readback 2026-05-26

- `Worker`: `shophuyvan-chat-api` đã deploy version cuối `e305fbca-38ca-4e54-b55c-e5872d37a2b3`; Durable Object `ChatRealtimeRoom` dùng `new_sqlite_classes`; cron fallback active `*/2 * * * *`.
- `Shopee webhook`: route `/api/chat/webhook/shopee` đã readback production: chữ ký sai trả `401 webhook_auth_failed`, chữ ký đúng trả `200 processed=1`, conversation có `sync_capability=webhook`, `send_capability=bridge`, `sync_health=ok`.
- `Browser helper`: route `/api/chat/browser-helper/push` đã readback production: thiếu token trả 401, token đúng ghi D1; WebSocket room cùng shop nhận message broadcast.
- `Cleanup`: smoke data `codex_*` đã xoá khỏi D1 production sau kiểm; không để dữ liệu test trong UI vận hành.

#### Chat Core realtime/webhook/browser-helper 2026-05-26

- `Shopee Chat webhook`: Đã có route Worker `/api/chat/webhook/shopee`, HMAC header `X-Shopee-Signature`, secret `SHOPEE_WEBHOOK_SECRET`, normalize webhook payload về Chat Core. Trạng thái: code/local smoke pass; production cần cấu hình secret và webhook callback trên Open Platform.
- `Lazada Chat webhook`: Đã có route Worker `/api/chat/webhook/lazada`, HMAC header `X-Lazada-Hmac-Sha256`, secret `LAZADA_WEBHOOK_SECRET`, normalize webhook payload về Chat Core. Trạng thái: code/local smoke pass; production cần cấu hình secret và callback Lazada.
- `Realtime Chat Worker`: Đã thêm Durable Object `ChatRealtimeRoom`, binding `CHAT_REALTIME`, endpoint `/api/chat/realtime/connect?shop_id=...`, heartbeat 30 giây và broadcast message mới. Trạng thái: local import/smoke pass; cần deploy Chat Worker để tạo migration Durable Object.
- `Polling fallback`: Đã thêm cron `*/2 * * * *` và `scheduledSync` cho các conversation `polling_api/webhook` stale trên 5 phút. Trạng thái: code pass; production chạy sau deploy Chat Worker.
- `Browser helper`: Đã chuẩn hóa endpoint `/api/chat/browser-helper/poll` và `/api/chat/browser-helper/push`, token `X-Helper-Token`/`BROWSER_HELPER_SECRET`. Route cũ `/api/chat/automation-ingest` đã xoá sau khi migrate hai caller Python thật; không giữ wrapper mỏng, không 410.

#### Chat/CSKH UI production replacement 2026-05-26

- [x] UI endpoint: `https://shophuyvan-analytics.nghiemchihuy.workers.dev/pages/chat-cskh.html`.
- [x] Static deploy: `shophuyvan-analytics` version `3f82e8e9-8ae3-4a2f-ad44-e8de70bfad93`.
- [x] Verification: Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`, mobile `390x844`, tablet `820x1180`, desktop `1366x900`, no horizontal overflow, `hasOldShell=false`, `consoleErrors=[]`, `httpErrors=[]`, realtime connected.
- [x] API shop flow: UI renders Chat Core `sync_health`, `send_capability`, `sync_capability` as Vietnamese operational labels; actual sync/send remains in Chat Worker/Core.
- [x] No-API flow: UI shows browser-helper/manual status and saves manual draft through Chat Worker; no API label is shown for TikTok/manual shops.
- [x] Cleanup: old `apps/fe/js/dashboard/chat/*` runtime replaced, no thin wrapper/410; production test draft rows removed from D1.
###### 2026-05-26 - Shopee Chat Core Overhaul follow-up

- `Đã dùng`: `/api/v2/sellerchat/get_conversation_list`, `/api/v2/sellerchat/get_message`, `/api/v2/sellerchat/get_one_conversation` qua bridge chính `huyvan-worker-api`; fallback tên khách từ Order Core khi SellerChat thiếu `buyer_name/to_name`.
- `Đã kiểm`: sync production shop `170044686` trả `200`, `pulled_conversations=10`, `pulled_messages=14`, không còn lỗi `Too many subrequests`; UI production hiển thị `tdminh82 | GIA DỤNG HUY VÂN` và tin ngày `26/05/2026`.
- `Thiếu quyền/thiếu dữ liệu`: một số hội thoại mới trong bằng chứng mobile (`kalot4991`, `phamdatthao273`, `anhvunhi1995`, `tiendatfarm`) không trả đủ qua SellerChat API hiện tại hoặc không xuất hiện trong list API production. Chưa tìm thấy endpoint Shopee public khác trả inbox mobile đầy đủ hơn.
- `Fallback bắt buộc`: cần Shopee browser-helper/Seller Center inbox summary cho các row API thiếu tên/preview; dữ liệu helper phải ghi về Chat Core, UI chỉ render lại read-model.
#### 2026-05-26 - Chat/CSKH order/product panels, Lazada IM fix

- [x] Shopee Chat vẫn dùng endpoint chính thức đã nối: `/api/v2/sellerchat/get_conversation_list`, `/api/v2/sellerchat/get_message`, `/api/v2/sellerchat/get_one_conversation`, `/api/v2/sellerchat/send_message`. Lượt này không thêm endpoint Shopee mới.
- [x] Lazada Chat endpoint đã dùng và readback production: `/im/session/list`, `/im/message/list`. Bridge đã bổ sung `start_time` cho `/im/message/list` vì Lazada bắt buộc tham số này.
- [x] Lazada production readback: `POST /api/chat/sync` `channel=lazada`, `shop_id=200166591213`, `limit=5`, `page_size=5` trả `pulled_conversations=5`, `pulled_messages=12`, `saved_messages=12`; attempts `/im/session/list` và `/im/message/list` đều HTTP 200/code `0`.
- [x] Chat UI order/product không gọi endpoint sàn trực tiếp; đọc Order Core `/api/core/orders/by-conversation/*` và Product Core `/api/core/products/search`.
- [x] Shop không API/manual vẫn không gắn nhãn API; dữ liệu browser/helper đi vào Chat Core qua endpoint helper chuẩn, UI render read-model.
- [ ] Web push nền thật cho điện thoại chưa có VAPID subscription server-side trong lượt này; hiện đã có nút xin quyền và service worker notification khi trang/polling nhận tin mới, nhưng cần phase riêng nếu muốn push khi trang không mở.
##### 2026-05-27 - Customer Contact Endpoints

- Lazada: `GetOrders/GetOrder` (`/orders/get` trong Worker Lazada client) có customer details và `address_shipping` gồm tên/phone/address. Trạng thái: đã dùng để ghi Customer Core cho shop API `kinhdoanhonlinegiasoc@gmail.com`.
- TikTok: chưa dùng Open Platform cho customer contact; dùng Seller Center runner visible/headful vì dữ liệu nằm trong trang chi tiết đơn. Trạng thái: runner `sync_detail` ghi về Order/Tracking Core, Customer Core rebuild lại.
- Fallback: không dùng Lazada Seller Center/browser fallback cho shop API; TikTok vẫn là local automation có log/job vì chưa có endpoint Worker API chính thức trong hệ thống hiện tại.
- 2026-05-28: Customer Core rebuild chỉ append/merge vào `marketplace_customer_contacts`; không xóa dữ liệu cũ trước khi quét lại. Không phát sinh endpoint marketplace mới.
#### 2026-05-27 - Dashboard daily Finance Core coverage

- [x] Không thêm endpoint sàn mới cho lỗi dashboard daily; đã xác định root cause là `order_analytics` thiếu row sau khi Warehouse `orders_v2` đã có đủ shop.
- [x] Route nội bộ đã dùng: `/api/order-analytics/rebuild`, `/api/order-analytics/finance-core`, `/api/revenue-by-day`, `/api/profit-by-day`, `/api/top-shop`, `/api/top-platform`.
- [x] Shopee API shops `chihuy1984`, `chihuy2309`, `phambich2312`: dữ liệu ngày `2026-05-27` được rebuild vào Finance Core và hiển thị lại trên dashboard.
- [x] Lazada API shop `kinhdoanhonlinegiasoc@gmail.com`: order ngày `2026-05-27` được rebuild vào Finance Core; income/settlement vẫn đánh dấu estimate nếu Lazada Finance chưa có dòng confirmed trong Core.
- [x] TikTok `0909128999`: giữ luồng non-API/estimate hiện có; không gắn nhãn API.
- [x] Deploy production đã kiểm: Worker API `d28e16bc-be66-4484-8aa2-5544cd6d6506`, static UI `2f25784f-7a87-4723-bb50-528808287d04`; bảng daily pass desktop/tablet/mobile với 5 shop và tổng `28` đơn / `3.029.000 đ`.
- [ ] Việc chuyển các `estimated_orders` còn lại sang confirmed cần phase sync Finance/settlement riêng, không xử lý bằng patch UI.
- 2026-05-27 Chat/CSKH Shopee:
  - [x] `POST /api/v2/sellerchat/send_message` gửi text chủ động có `content.order_sn` khi Chat Worker nhận `order_id`.
  - [x] Bridge giữ fallback `source_type=order` + `source_content.order_sn` và thêm route thẻ đơn Shopee `/api/internal/chat-bridge/shopee/messages/order-card`.
  - [x] Production readback đơn `260527GANU1XNM`: message mới `status=sent`, `platform_message_id=2415648592711041393`, UI desktop hiện `Đã gửi` và không còn lỗi `must contain order information`.
  - [ ] Audit riêng lỗi encoding/mojibake cũ ở một số file/UI copy Chat và assertion TikTok trong `scripts/test-order-chat-target.mjs`.

#### 2026-05-28 - Flashdeal auto endpoint wrapper

- [x] Route nội bộ mới: `GET /api/discounts/flash-deal/timeslots?shop=`, `POST /api/discounts/flash-deal/items/add`, `GET /api/discounts/flash-deal/items?shop=&timeslot_id=`.
- [x] Settings/log route: `/api/discounts/flash-auto/settings`, `/settings/all`, `/logs`, `/run`; D1 tables `flash_auto_settings`, `flash_auto_logs`.
- [x] Endpoint đã triển khai theo yêu cầu: `/api/v2/flashdeal/get_time_slot_id`, `/api/v2/flashdeal/add_flash_deal_item`, `/api/v2/flashdeal/update_flash_deal_item`, `/api/v2/flashdeal/delete_flash_deal_item`, `/api/v2/flashdeal/get_flash_deal_item`.
- [x] Shop API seed: Shopee `chihuy1984`, `chihuy2309`, `phambich2312` enabled; Lazada `kinhdoanhonlinegiasoc` disabled.
- [ ] Production live-write chưa verified: `chihuy1984` trả `error_not_found` khi gọi timeslot `/api/v2/flashdeal/get_time_slot_id`; cần kiểm lại official path/quyền Flashdeal trước khi coi là endpoint đã sẵn sàng.
- [ ] Chưa mở fallback Seller Center cho shop API; fallback chỉ được xét sau khi Open Platform xác nhận endpoint không tồn tại hoặc thiếu quyền.
#### 2026-05-28 - Chat/CSKH realtime, AI, push, settings

- Chat Worker `/api/chat/*`: thêm `GET /api/chat/ai/status`, `GET/POST /api/chat/ai/knowledge`, `DELETE /api/chat/ai/knowledge/:id`, `POST /api/chat/ai/approve`, `GET /api/chat/settings/stats`, `POST /api/chat/settings/reset`, `POST /api/chat/settings/cleanup`, `POST /api/chat/settings/export`.
- Shopee/Lazada Chat webhook: sau persist webhook gọi immediate sync theo `channel + shop_id`; nếu endpoint bridge/token thiếu quyền vẫn ghi capability/error từ adapter, không fake sent.
- Push notification: giữ endpoint `/api/chat/notifications/status|subscribe|unsubscribe|test`, bổ sung APNs headers/retry để không đánh dấu dead sau lỗi đầu.
- AI/Gemini: Gemini là provider mặc định nhưng chỉ hoạt động khi có key; nếu thiếu key trả `ai_status=unconfigured`, không gửi tự động khi chưa đủ capability/rule.
- TikTok/Facebook/Zalo: chưa thêm Chat API chính thức mới; TikTok vẫn browser helper/polling fallback, Facebook/Zalo skeleton chưa triển khai adapter.
- Deploy/readback: Chat Worker `7af1b583-f3ca-4204-af47-95e55c23dd00`, static `39d860d1-3103-47de-a699-94e2d2047870`; production Chat UI và Settings pass desktop/tablet/mobile, không mojibake, không tràn ngang.
#### 2026-05-28 - Chat outbound policy check

- [x] Route nội bộ đã thêm: `POST /api/chat/policy/check` trên Chat Worker.
- [x] Mục đích: kiểm tra nội dung chat trước khi gửi; chặn định dạng số điện thoại Việt Nam và định dạng website/domain bên cạnh danh sách từ khóa cấm.
- [x] Shop API và shop không API dùng chung Chat Core policy; không phát sinh endpoint marketplace mới và không đổi Shopee/Lazada/TikTok bridge.
- [x] Backend send path `POST /api/chat/messages/send` vẫn là chốt chặn cuối cùng trước khi lưu/gửi adapter.
- [ ] Cần deploy/readback production sau lượt code này: gọi `/api/chat/policy/check` với `0909128999 shophuyvan.vn`, kiểm Chat UI không append/gửi, kiểm Settings preview bị chặn.
##### 2026-05-28 - Product Core search tên dài cho Chat AI

- `Phạm vi`: Product Core read-only search dùng bởi Chat AI context; không thêm endpoint marketplace mới.
- `Đã dùng`: Worker chính `GET /api/core/products/search`, `GET /api/core/products/by-sku/:sku`; Chat Worker dry-run `POST /api/chat/ai/suggest` để readback warnings.
- `Đã sửa`: Product search tách token an toàn, ưu tiên token mã/SKU như `K75`, không còn D1 `LIKE or GLOB pattern too complex` khi tên sản phẩm dài.
- `Shop có API`: Lazada `kinhdoanhonlinegiasoc@gmail.com` đọc dữ liệu đã sync vào Product Core/snapshot; không dùng Seller Center fallback.
- `Shop không API`: không đổi fallback; vẫn đọc dữ liệu đã nhập Warehouse/Product Core.
- `Thiếu quyền/không có endpoint`: không phát sinh `api_permission_missing`, `token_scope_missing`, `endpoint_not_available`.
- `Deploy/verify`: Worker chính `204213c9-6b18-4b49-8c73-50712e17ec4c`; production query dài K75 trả `matched_product_core`; Chat AI context `core_context_warnings=[]`.
##### 2026-05-28 - Zalo Chat browser-helper local

- `Phạm vi`: Zalo Web local helper trong `E:\tool zalo`, profile Chrome automation trong `E:\shophuyvan-python-automation\profiles\browser`, Chat Worker browser-helper endpoint; không deploy Worker/static.
- `Đã dùng`: `POST /api/chat/browser-helper/push` của Chat Worker riêng `shophuyvan-chat-api`, `channel=zalo`, `connector=zalo_local_browser`, token `X-Helper-Token` từ `browser_helper.local.json`.
- `Đã kiểm`: 2 profile visible/headful `Zalo_Shop_Huy_Van_0909128999` port `9241`, `Zalo_Nghiem_Chi_Huy_0848881111` port `9242`; local slots ok, bridge configured, auto-send enabled.
- `Readback`: push thật từ Zalo Shop Huy Vân vào Chat Core lưu 3 hội thoại / 26 tin; endpoint readback `GET /api/chat/conversations?channel=zalo&shop_id=zalo_shop_huy_van_0909128999&limit=3` trả `shop_chat_mode=browser_helper`, `send_capability=manual_only`, `sync_capability=browser_helper`.
- `Deploy/verify`: static `shophuyvan-analytics` version `21793972-66ab-4465-8d1c-209543a70f91`, chỉ upload Chat page/CSS; production UI desktop/tablet/mobile thấy hội thoại Zalo trong danh sách chung, badge Zalo màu xanh, không tràn ngang.
- `Local automation`: port fallback đã có cho server/batch; chu kỳ quét tự động có setting `automation.scanIntervalSeconds`; cửa sổ Zalo compact ở góc trên theo setting; launcher ưu tiên Chrome để giữ profile login.
- `Auto-send`: bật local nhưng guard bắt buộc bỏ qua group, family/internal, system/stranger, khiếu nại, hoàn tiền, bảo hành, pháp lý, dữ liệu nhạy cảm và tin không phải nhu cầu bán hàng rõ.
- `Shop có API`: không đổi Shopee/Lazada/TikTok API/bridge hiện có; Zalo chưa gắn official API.
- `Fallback`: Zalo dùng browser-helper local vì chưa nối official Zalo chat API. Không fake trạng thái `sent` trong Chat Worker adapter.
- `Còn mở`: cần production UI readback khi có message Zalo mới được push vào Chat/CSKH.
##### 2026-05-28 - Zalo scan setting + history sync

- `Phạm vi`: Zalo social chat qua local browser helper; không thêm endpoint marketplace official mới.
- `Đã dùng`: `POST http://127.0.0.1:8794/api/shophuyvan-chat/sync-history`, `POST http://127.0.0.1:8794/api/shophuyvan-chat/send`, Chat Worker `/api/chat/browser-helper/push`.
- `Đã sửa`: Settings hiển thị/sửa được `Quét Zalo tự động`; Chat/CSKH có Sync Zalo; helper history sync push tin cũ vào Chat Core và khóa dedupe ổn định để bấm lại không nhân đôi.
- `Shop có API`: Shopee/Lazada/TikTok không đổi endpoint official/capability.
- `Shop không API/social`: Zalo dùng local browser-helper, source `zalo_local_browser`, capability `browser_helper/manual_only`; Facebook vẫn là social riêng, chưa live bridge.
- `Thiếu quyền/không có endpoint`: không phát sinh `api_permission_missing`, `token_scope_missing`, `endpoint_not_available`. Gửi Zalo hội thoại người lạ bị `zalo_requires_friend`, cần kết bạn trước hoặc chọn hội thoại đã kết bạn.
- `Verify`: helper `8794` PID `23452`, 2 slot ok, sync lịch sử hội thoại `8195779656939267821` push ok; test gửi `ok` bị Zalo Web chặn đúng lý do. Static deploy `bfa32e29-cc0c-497a-bcb4-c5a5ee71716c`; Settings/Chat production pass desktop/tablet/mobile `overflowX=false`.

#### 2026-05-29 - Flash Auto UI polish (không đổi endpoint)

- Phạm vi: chỉ chỉnh UI `Khuyến mãi sàn > Flash Sale tự động`.
- Endpoint đã kiểm: giữ nguyên các route hiện có `/api/discounts/flash-auto/settings/all`, `/api/discounts/flash-auto/settings`, `/api/discounts/flash-auto/run`, `/api/discounts/flash-auto/logs`, `/api/discounts/flash-deal/timeslots`.
- Đã dùng: không đổi allowlist/adapter/write path.
- Thiếu quyền: không phát sinh mới.
- Không có endpoint: không phát sinh mới.
- Fallback: không đổi.

#### 2026-05-30 - Flash Auto shared-template multi-shop

- Phạm vi: mở rộng batch cho cài đặt/chạy Flash Sale tự động, vẫn giữ Core contract theo shop.
- Endpoint đã kiểm:
  - `POST /api/discounts/flash-auto/settings/batch`
  - `POST /api/discounts/flash-auto/run/batch`
  - Route cũ giữ nguyên: `/api/discounts/flash-auto/settings`, `/api/discounts/flash-auto/run`.
- Đã dùng:
  - UI `Khuyến mãi sàn > Flash Sale tự động` gọi `settings/batch` để áp 1 template cho nhiều shop.
  - UI gọi `run/batch` để chạy song song nhiều shop, trả `results[] + summary`.
- Deploy:
  - Worker `huyvan-worker-api` version `f70be183-0519-4917-a421-35cb1432c919`.
  - Static `shophuyvan-analytics` version `c2287853-c238-401b-8b29-8031d95cbc3f`.
- Verify:
  - `settings/batch` sample 2 shop pass (`status=ok`, `summary.success=2`).
  - `run/batch` payload rỗng trả `400` đúng guard input.
  - Trang production `promotions.html` đã load asset cache-bust mới `flash-auto-20260530c`.
- Thiếu quyền:
  - Batch run giữ báo cáo theo từng shop; trường hợp thiếu scope vẫn phản ánh `api_permission_missing`/`token_scope_missing` và tổng hợp vào `summary.permission_denied`.
- Không có endpoint:
  - Không phát sinh `endpoint_not_available` mới trong phase này.
- Fallback:
  - Nếu người dùng chỉ chọn 1 shop, UI fallback về flow cũ single-shop để giữ ổn định.
##### 2026-05-30 - Local automation runtime hardening (tab dedupe + compact window)

- [x] No-API browser helper/report runtime now enforces one-tab-per-feature key for TikTok `0909128999` and Shopee no-API `khogiadungcona`.
- [x] Duplicate tabs with same feature key are auto-closed in runtime.
- [x] Auto chat sync requests compact top window `620x480` to reduce operator obstruction.
- [x] Live readback captured from `/chat-sync`: both TikTok and Shopee no-API returned `window_bounds` exactly `620x480`.
- [x] Stable tab count confirmed in rerun snapshot: TikTok `2->2`, Shopee `2->2`.
- [ ] Long-duration scheduler proof pending (>=30 minutes repeated cycle).

##### 2026-05-31 - Zalo local helper dedupe readback

- [x] So sánh trực tiếp Zalo Web thật qua CDP `9241/9242`, không chỉ đọc log.
- [x] Local helper canonical hóa ngày và reconcile alias theo snapshot DOM trước khi push.
- [x] Bridge payload bỏ fallback index DOM, compact dòng cùng nội dung/cùng phút và ưu tiên ngày explicit.
- [x] Chat Core read-model ẩn alias legacy `zalo_local_browser`; không chạy cleanup rộng D1.
- [x] Profile `Shop Huy Vân`: DOM/local `2`, repeated sync `saved_messages=0`, `skipped_duplicates=2`.
- [x] Profile `Nghiem Chi Huy`: DOM/local `15`, repeated sync `saved_messages=0`, `skipped_duplicates=15`.
- [x] Race-lock theo từng Zalo account: 2 request sync-history `Cậu Hoàng` chạy đồng thời đều `messages_synced=15`, `saved_messages=0`, `skipped_duplicates=15`; scraper abort nếu active thread chưa khớp id/title.
- [x] Snapshot rồi xóa đúng `2` D1 rows nhiễm chéo thread đã xác minh; SQL readback `remaining=0`. Không cleanup rộng alias legacy.
- [x] Production Chat/CSKH UI qua ShopHuyVan Chrome CDP `9333`: `Kỹ Thuật Hoàng Nhân` render `3` rows (`2` Zalo + `1` draft), `Cậu Hoàng` render đúng `15` rows. Helper `8794` PID `49548` giữ ổn định qua chu kỳ scheduler.
- [x] Deploy riêng Chat Worker `shophuyvan-chat-api` version `7d11d783-edd8-4bf1-9ca6-8d58eb80eda6`.
- [ ] Physical D1 alias cleanup chỉ làm ở task riêng sau snapshot + dry-run + batch giới hạn.

##### 2026-05-31 - Zalo explicit-date alias cleanup + local-network gate

- [x] Hai profile Chrome Zalo thật dùng đúng folder automation, visible/headful: CDP `9241/9242`.
- [x] Fingerprint attachment và payload compaction không còn phụ thuộc random attachment id hoặc index DOM.
- [x] Thread `Đặng Kim Dũng / 1025381407093463190` cleanup giới hạn sau snapshot: xóa đúng `6` message alias cũ + `1` conversation alias rỗng.
- [x] D1/API/UI readback còn đúng `2` rows theo thứ tự; sync lặp `saved_messages=0`, `skipped_duplicates=2`.
- [x] Chat Worker riêng deploy version `6e4636bc-a3bb-4763-ac6b-c9ff96041967`.
- [x] Static deploy version `235eb070-6f07-4d40-9673-d691a490d6a9` với `targetAddressSpace: 'local'`.
- [ ] Operator cấp quyền Local Network Access cho domain production rồi bấm lại Sync để chốt UI-to-helper POST.
- [ ] Audit alias Zalo legacy khác theo snapshot + dry-run + bounded batch; không cleanup rộng tự động.

##### 2026-05-31 - Zalo Cậu Hoàng wrong-thread source fix

- [x] Kiểm trực tiếp Zalo Web thật bằng profile `Zalo_Nghiem_Chi_Huy_0848881111` CDP `9242`; thread `Cậu Hoàng` không có nội dung `STORE DETAILING`.
- [x] Helper bridge chỉ push row có cả explicit date và visible time; không còn sinh `date_unknown`, `time_unknown`, `_pos_` thành message mới.
- [x] Sync/send xác nhận active conversation id trước khi scrape/type/send để tránh râu ông này cắm cằm bà kia khi scheduler đổi thread.
- [x] Chat Core platform message id dedupe đã scoped theo shop; same id ở 2 shop Zalo không merge chéo.
- [x] Snapshot rồi cleanup giới hạn: xóa đúng `25` bad aliases, sau đó xóa thêm reinserted `STORE DETAILING` rows theo bounded passes `4 + 2` sau khi dọn local store.
- [x] Exact sync `Cậu Hoàng`: `messages_synced=15`, `saved_messages=0`, `skipped_duplicates=15`.
- [x] Production API readback sau sync và sau một chu kỳ scheduler: `count=15`, `badHits=0`.
- [x] Production UI CDP `9333`: thread `Cậu Hoàng` hiện `Đồng bộ ổn`, không còn `STORE DETAILING/date_unknown/time_unknown/_pos_`.
- [x] Deploy riêng Chat Worker `shophuyvan-chat-api` version `2fae05ce-a97e-4557-9547-28b10e86cea4`.
- [ ] Security hardening local helper auth/CORS/auto-send policy tách phase riêng; không cleanup rộng D1 ngoài snapshot + dry-run + bounded batch.

##### 2026-05-31 - Zalo local helper origin hardening

- [x] Added local helper origin allowlist module: `E:\tool zalo\src\services\localHelperSecurity.js`.
- [x] Removed wildcard CORS behavior for browser-origin calls; allowed production/loopback origins are echoed explicitly.
- [x] Evil origin preflight returns `403 origin_not_allowed`, with no `Access-Control-Allow-Origin` and no `Access-Control-Allow-Private-Network`.
- [x] Oversized JSON body returns `413 body_too_large`.
- [x] Helper binds to `127.0.0.1` by default; LAN bind requires explicit env.
- [x] Restarted helper only by node listener PID; current PID `20284`, port `8794`, CDP slots `9241/9242` ok.
- [x] Zalo data regression after scheduler: `Cậu Hoàng` remains `count=15`, `badHits=0`.
- [ ] Full token auth for production-browser calls requires a separate design because frontend-held secrets are not safe.




##### 2026-05-31 - Video Center UI responsive split (UI-only)

- [x] Phạm vi xác nhận: chỉ frontend UI/CSS + 1 external homepage link, không đổi endpoint/backend.
- [x] Endpoint đã dùng: giữ nguyên endpoint hiện hữu, không thêm allowlist mới.
- [x] Endpoint thiếu quyền: không phát sinh `api_permission_missing`/`token_scope_missing` trong scope này.
- [x] Endpoint không có: không phát sinh `endpoint_not_available` mới.
- [x] Fallback: không thay đổi fallback shop không API.
- [ ] Verify production desktop/tablet/mobile: còn mở do blocker môi trường Playwright extension chưa sẵn sàng.

##### 2026-05-31 - ADS sidebar relabel Import -> Trang chủ, add Video shortcut

- [x] UI-only: chỉnh menu sidebar tại `apps/fe/pages/ads.html`.
- [x] Đưa `Trang chủ` lên trên cùng.
- [x] Thêm `Trung tâm video` để thao tác nhanh.
- [x] Không phát sinh endpoint mới.
- [ ] Verify production desktop/tablet/mobile còn mở trong lượt này.

##### 2026-05-31 - Home quick access add Video card

- [x] UI-only: thêm shortcut `Trung tâm video` trên trang chủ nhanh.
- [x] Không đổi backend/endpoint.
- [ ] Verify production desktop/tablet/mobile sẽ thực hiện sau deploy static.

##### 2026-05-31 - Video runtime fix (loader chunk path)

- [x] UI-only: sửa loader chunk path trong `video-dashboard.js`.
- [x] Không đổi backend/endpoint.
- [ ] Verify production click-flow pending deploy.

##### 2026-05-31 - Video Dashboard redesign responsive

- [x] UI-only: chỉnh CSS/HTML/JS render cho Video Dashboard.
- [x] Không đổi endpoint/backend.
- [ ] Verify production desktop/tablet/mobile: pending sau deploy static.

##### 2026-05-31 - Video UI cleanup (remove Shop/API tab + packing video resize)

- [x] Scope xác nhận: UI-only, không thay đổi endpoint/adapter.
- [x] Endpoint đã dùng: giữ nguyên endpoint video hiện có.
- [x] Thiếu quyền: không phát sinh `api_permission_missing`/`token_scope_missing`.
- [x] Endpoint không có: không phát sinh `endpoint_not_available` mới.
- [x] Fallback shop không API: giữ nguyên luồng cũ.
- [ ] Verify production desktop/tablet/mobile: pending sau deploy static.

#### 2026-05-31 - Shopee Video endpoint check (upload/edit/delete/list/detail)

- Endpoint đã kiểm: Shopee Video Media + Video write/read endpoints trong scope upload/edit/delete/list/detail.
- Đã dùng: đầy đủ route theo checklist hiện hành, không phát hiện thiếu endpoint mới cho scope này.
- Thiếu quyền/token: chưa ghi nhận thêm case mới trong lượt này.
- Không có endpoint: chưa phát sinh `endpoint_not_available` mới cho scope này.
- Fallback: không dùng Seller Center fallback cho shop API trong flow xử lý này.

##### 2026-05-31 19:50 - TikTok/Shopee non-API recheck

- Endpoint checked:
  - GET /api/jobs?mode=monitor
  - GET /api/jobs?ids=...
  - PATCH /api/jobs/{id}
  - GET /api/orders?platform=<>&shop=<>
- Endpoint used: yes (existing).
- Permission issue: none observed.
- Endpoint not available: none in this run.
- Fallback reason: none (non-API flow stayed in browser-helper runner pipeline).

##### 2026-06-01 - Order push iPhone follow-up

- [x] Verify order-event callsites still trigger `notifyOrderSubscribers` in sync/import flows.
- [x] Replace disabled notifier path with active bridge to Chat Worker push endpoint.
- [x] Standardize frontend push registration path to `/sw.js` to avoid split service-worker scope.
- [ ] Deploy Worker API + static FE to production.
- [ ] Verify iPhone real device: lock screen, banner, notification center, foreground/background.
- [ ] Confirm iOS permission status is granted on Safari Home Screen install.
##### 2026-06-02 - Order push iPhone deploy + production readback

- Scope: Order push/OMS/Chat notification only; khong them endpoint marketplace moi.
- Code da deploy:
  - `apps/fe/js/modules/oms-notifications.js`: OMS page tu dang ky PushSubscription qua Chat Worker, co guard iPhone standalone/Home Screen, co targeted push test cho dung thiet bi hien tai.
  - `apps/fe/js/dashboard/chat/notifications.js`: chan iPhone Safari mode va hien ro loi test push khi dang ky nen khong pass.
  - `apps/fe/pages/oms-dashboard.html`: them manifest + apple web-app meta/icon de Home Screen app cua OMS du dieu kien push tren iPhone.
  - `apps/chat-worker-api/src/core/push-notification-core.js`: reject subscription thieu `p256dh/auth`, bo branch APNs header custom, normalize payload order/chat truoc khi gui.
  - `apps/chat-worker-api/src/routes/notifications.js`: route test/subscription dung payload normalize moi.
  - `apps/worker-api/src/routes/marketplace-chat/index.js`: order change bridge sang `POST /api/chat/notifications/test` tren Chat Worker.
- Deploy production:
  - Chat Worker `shophuyvan-chat-api`: `21ac05fa-e55b-4f47-965f-6e180f11958c`.
  - Worker chinh `huyvan-worker-api`: `ff4b0c8a-39dd-4b80-93e1-7ee93d914285`.
  - Static `shophuyvan-analytics`: `6d15c647-e43e-44ab-b2c8-34a598d4fc8c`.
- Production readback pass:
  - `GET https://shophuyvan-chat-api.zacha030596.workers.dev/api/chat/notifications/status` -> HTTP 200, `subscriptions=6`.
  - `POST https://shophuyvan-chat-api.zacha030596.workers.dev/api/chat/notifications/test` voi payload order smoke -> `sent=6`, `failed=0`.
  - `POST /api/chat/notifications/subscribe` voi subscription thieu key -> HTTP 400, `error_code=missing_push_keys`.
  - Static asset production da co marker moi: `CHAT_PUSH_API`, `requiresStandaloneIosPush`, `sendOmsPushTest`, `manifest.webmanifest`, `apple-mobile-web-app-capable`.
  - Route legacy tren Worker chinh van dung 410 cho `/api/chat/*`; push production di qua Chat Worker rieng.
- Browser verification production:
  - Da mo profile `E:\codex-chrome-profiles\shophuyvan-test` qua CDP `9333`.
  - Production OMS redirect ve `pages/login?next=...`; profile nay chua co session dang nhap hop le trong luot verify nen khong the click-flow sau login.
- Con mo / blocker that su:
  - Chua verify lock screen/banner/notification center tren iPhone vat ly trong Home Screen mode.
  - Chua trigger 1 order event that tren production de doc readback end-to-end tu OMS Core -> Worker chinh -> Chat Worker -> thiet bi.
  - Neu user dang test bang Safari tab thuong tren iPhone, push ngoai man hinh van khong hien; can Add to Home Screen va cap quyen Notification trong iOS Settings.
#### 2026-06-03 - Chat contact ingest vào Customer Core

- Phạm vi: Customer Database/CRM lead từ hội thoại; không thêm endpoint marketplace official mới.
- Endpoint đã dùng trong code:
  - Worker chính `POST /api/customers/marketplace/chat-ingest` để ghi contact vào Customer Core.
  - Chat Worker `POST /api/chat/customer-contacts/backfill` để quét message cũ đã có trong Chat Core.
- Shopee/Lazada/TikTok/Zalo/Facebook:
  - Shop có API giữ nguyên API/bridge chat hiện có, không chuyển sang Seller Center fallback.
  - Shop không API/social chỉ được lưu contact nếu message đã vào Chat Core và có dữ liệu khách đã reveal thật.
  - Zalo/Facebook vẫn là social/local/bridge riêng, không gắn nhãn official marketplace endpoint.
- Quyền/token:
  - Route ghi yêu cầu secret nội bộ; thiếu secret phải báo `customer_contact_bridge_secret_not_configured` hoặc `customer_contact_bridge_forbidden`.
  - Không phát sinh `api_permission_missing`, `token_scope_missing`, `endpoint_not_available` cho endpoint sàn trong scope này.
- Fallback: không dùng Seller Center fallback; không ghi masked phone/address như plaintext.
- Trạng thái: deployed + production readback pass. Public ingest không có secret trả `403`; backfill production Zalo/Shopee/Lazada đều `failed=0`; Customer Database summary production `total=57`, social `zalo_total=2`, `facebook_total=0`.
- Zalo guard đã kiểm: lọc broadcast doanh nghiệp và address lệch conversation; contact key chat có `buyer:<id>` để không merge chéo khi cùng SĐT xuất hiện trong nhiều hội thoại.

#### 2026-06-03 - Order push text tieng Viet cho OMS/iPhone

- [x] Worker order notifier uu tien display_status_vi va status_label_vi tu Order Core.
- [x] Fallback status text cua Worker doi sang tieng Viet co dau.
- [x] OMS foreground/local notification uu tien display_status_vi va status_label_vi.
- [x] Deploy Worker chinh production (fdc383b1-5b2b-4646-9807-b3164e3fe7bb).
- [x] Deploy static production (da3ed98b-157a-436d-97da-5c0b10a1348c).
- [x] Verify GET /api/orders/changes dang tra display_status_vi tieng Viet.
- [x] Verify push smoke payload co dau qua Chat Worker (sent=6, failed=0).
- [ ] Verify iPhone vat ly: lock screen/banner/notification center sau 1 order event that.
##### 2026-06-04 - External Shopee full-product content/media read API

- [x] Checked official Shopee product read endpoints: `get_item_list`, `get_item_base_info`, `get_model_list`, `get_item_extra_info`
- [x] Wired authenticated external route for operator/integration use: `/api/external/shopee/products/full`
- [x] Added single-item detail route: `/api/external/shopee/products/full/:itemId`
- [x] Response includes content/media fields for prompt pipelines: description, images, video, model images/text
- [x] Shop API only; no Seller Center fallback
- [ ] Production deploy/readback verify
---

## 3. Nguồn đã gộp: `api-endpoint-notes.txt`

📦 NHÓM SẢN PHẨM & PHÂN LOẠI (routes/products.js)

GET /api/products : Lấy danh sách sản phẩm gốc.

POST /api/products : Thêm mới hoặc cập nhật sản phẩm gốc (ON CONFLICT).

PUT /api/products : Cập nhật 1 sản phẩm gốc.

DELETE /api/products/:sku : Xóa sản phẩm gốc.

GET /api/products/cost-settings : Lấy cấu hình giá vốn.

PUT /api/products/cost-settings : Cập nhật giá vốn, trọng lượng hàng loạt.

GET /api/variations : Lấy danh sách phân loại hàng (Variations).

POST /api/variations : Thêm/Cập nhật phân loại hàng (Tool Python đang dùng cái này).

PUT /api/variations/:id : Cập nhật 1 phân loại hàng (Map SKU nội bộ).

DELETE /api/variations/bulk : Xóa hàng loạt phân loại hàng.

🛒 NHÓM ĐƠN HÀNG (routes/orders.js)

GET /api/orders/export : Xuất dữ liệu đơn hàng.

POST /api/orders/recalc-cost : Tính toán lại giá vốn cho đơn hàng.

POST /api/orders/import-v2 : Nhập dữ liệu đơn hàng version 2.

GET /api/orders : Lấy danh sách đơn hàng.

PUT /api/orders/status : Cập nhật trạng thái đơn hàng trên OMS.

📊 NHÓM THỐNG KÊ & DASHBOARD (routes/dashboard.js)

GET /api/dashboard : Tổng quan Dashboard.

GET /api/dashboard/revenue-by-day : Doanh thu theo ngày.

GET /api/dashboard/profit-by-day : Lợi nhuận theo ngày.

GET /api/dashboard/unique-skus : Tổng hợp SKU duy nhất.

GET /api/dashboard/top-sku : Top SKU bán chạy.

GET /api/dashboard/top-sku-full : Top SKU bán chạy chi tiết.

GET /api/dashboard/top-product : Top Sản phẩm bán chạy.

GET /api/dashboard/top-shop : Top Shop bán chạy.

GET /api/dashboard/top-platform : Top Sàn bán chạy.

GET /api/dashboard/cancel-stats : Thống kê đơn hủy.

GET /api/dashboard/price-calc : Công cụ tính giá.

📁 NHÓM FILE & BÁO CÁO (routes/reports.js & R2 Upload)

GET /api/upload-url : Lấy URL để cấp quyền Upload file.

PUT /api/upload : Đẩy file lên Cloud R2 (Tool Python Khuyến Mại đang dùng cái này).

POST /api/reports/upload : Upload báo cáo lên hệ thống.

GET /api/reports/summary : Tóm tắt báo cáo.

GET /api/reports/operation-costs : Báo cáo chi phí vận hành.

GET /api/reports : Danh sách báo cáo.

GET /api/reports/file/:id : Lấy file báo cáo theo ID.

⚙️ NHÓM JOBS (routes/jobs.js)

POST /api/jobs : Tạo tiến trình ngầm.

GET /api/jobs : Danh sách tiến trình.

PUT /api/jobs/:id : Cập nhật tiến trình.

DELETE /api/jobs/:id : Xóa tiến trình.

🧾 NHÓM HÓA ĐƠN & NHẬP HÀNG (routes/invoices.js & routes/purchase.js)

POST /api/invoices/parse-ai : Đọc hóa đơn bằng AI.

POST /api/invoices : Lưu hóa đơn.

GET /api/invoices : Danh sách hóa đơn.

GET /api/invoices/file/:id : Lấy file hóa đơn.

POST /api/invoices/update-costs : Cập nhật giá vốn từ hóa đơn.

GET /api/invoices/sku-map : Map SKU hóa đơn.

GET /api/invoices/sku-groups : Nhóm SKU.

POST /api/invoices/sku-groups : Lưu nhóm SKU.

PUT /api/invoices/sku-groups/:id/price : Cập nhật giá theo nhóm SKU.

DELETE /api/invoices/sku-groups/:id : Xóa nhóm SKU.

DELETE /api/invoices/:id : Xóa hóa đơn.

/api/purchase/* : Các API liên quan nhập hàng chính ngạch/tiểu ngạch.
---

## 4. Nguồn đã gộp: `shopee-real-action-audit.md`

### Shopee real action audit

Cập nhật: 2026-05-15.

Mục tiêu của audit này là tách rõ dữ liệu cache/preview/local với request thật lên Shopee Open Platform. Không được ghi “đã xong”, “ghi có verify”, “đã gửi sàn” nếu chưa có Shopee response và refetch verify.

#### Kết luận nhanh

- Root cause chính: UI khuyến mãi đang mô tả quá mức. Nhiều card ghi “đã xong”, “ghi có verify”, “có endpoint apply” trong khi phần lớn luồng chỉ sync read-only, dựng preview, lưu queue hoặc cache D1.
- Shopee Ads phải dùng `ads_client` và biến `SHOPEE_ADS_*`. App `ADS GIADUNGHUYVAN` có App Category `Ads Service`, không được dùng để mặc định gọi Discount/Voucher/Bundle/Add-On/Flash Sale.
- Product, model, stock, price, Discount, Voucher, Bundle Deal, Add-On Deal và Shop Flash Sale phải dùng `marketplace_client` với `SHOPEE_MARKETPLACE_*` hoặc shop row đã authorize app phù hợp.
- Live write hiện bị khóa bởi `SHOPEE_LIVE_WRITE_ENABLED=false`. Khi false, backend trả `live_write_disabled`, `sent_to_shopee=false`, không fake success.
- Diagnostics mới: `POST /api/admin/shopee/diagnostics`, frontend `apps/fe/pages/admin-shopee-diagnostics.html`. Route này chỉ gọi endpoint đọc để kiểm app/token/quyền/error thật.

#### Bảng audit

| Tính năng | File frontend liên quan | Component/nút liên quan | Backend route/API route | Service/client đang gọi | Có gọi Shopee API thật không? | Nếu không gọi thật thì đang làm gì? | Endpoint thật nếu có | Key/token/app | Seller authorization/refresh token | Shopee response/error | Verify sau thao tác | Root cause | Cách sửa cụ thể |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Shopee Ads reporting | `apps/fe/pages/ads.html`, `apps/fe/js/dashboard/ads.js`, `apps/fe/js/dashboard/ads/*` | Kéo ADS theo khoảng lọc, KPI spend/click/CPC/ROAS | `apps/worker-api/src/routes/api-sync/ads/*` | `ads_client` qua `/api/v2/ads/*` sau refactor config | Có, nếu shop/token ADS sống | Nếu API lỗi thì chỉ còn snapshot/cache, UI phải ghi source | `/api/v2/ads/get_all_cpc_ads_daily_performance`, `/api/v2/ads/get_all_cpc_ads_hourly_performance`, `/api/v2/ads/get_total_balance`, `/api/v2/ads/get_product_level_campaign_id_list` | `SHOPEE_ADS_*`, fallback DB cũ bị cảnh báo trong diagnostics | Diagnostics kiểm `has_access_token`, `has_refresh_token`, token status từ shop row nếu có | Diagnostics trả HTTP status, error code/message, request_id | Read-only không cần verify ghi; sync phải lưu source live/cache/import | Trước đây config Ads/Marketplace chưa tách rõ, dễ dùng nhầm key | Tách `ads_client`, log client type, thêm diagnostics Ads balance/toggle/performance |
| Shopee Ads write guard | `apps/fe/js/dashboard/ads/ads-promotion-queue-guard.js`, ADS guard UI trong `ads.html` | Preview guard, Đẩy thật | `/api/ads/campaign-guard/apply`, route campaign actions | `ads_client` | Có thể gọi thật khi `SHOPEE_LIVE_WRITE_ENABLED=true` và confirm đúng | Khi false trả `live_write_disabled` trước khi gọi Shopee | `/api/v2/ads/create_manual_product_ads`, `/api/v2/ads/edit_manual_product_ads`, `/api/v2/ads/edit_manual_product_ad_keywords`, các endpoint auto legacy | `SHOPEE_ADS_*` | Cần shop đã authorize Ads app và token còn hạn | Chưa ghi kết quả live trong repo; diagnostics/API Access Log dùng để đối chiếu | Có verify campaign với route đã có `verifyShopeeProductAdsEdit` ở một số action | Thiếu live-write global guard cho vài action | Đã thêm `assertShopeeLiveWriteAllowed(env,'ads_client')` cho create/edit auto/manual/keyword |
| Shopee Product/Item/Model | `apps/fe/js/dashboard/ads/ads-promotion-browser-detail.js` | Kéo chi tiết model/SKU, kiểm thiếu model | Diagnostics page | `apps/worker-api/src/features/shopee/api/product.js` | Có trong diagnostics/read-only sync nếu marketplace token pass | Nếu thiếu model thì queue/status `needs_data`, không gửi thật | `/api/v2/product/get_item_list`, `/api/v2/product/get_model_list`, `/api/v2/shop/get_shop_info` | `marketplace_client` | Cần Marketplace/Seller/Product app authorize; refresh token nếu token hết hạn | Diagnostics trả lỗi thật | Không phải write; dùng làm điều kiện trước write | Trước đây modal báo “chưa áp dụng thật” vì thiếu model/variation | Thêm diagnostics model probe và payload validators bắt buộc item/model |
| Shopee Discount sync/read | `apps/fe/js/dashboard/ads/ads-promotion-core.js`, `ads-discount-*` | Đồng bộ Discount từ Shopee API, Phân tích từ cache | `/api/discounts/shopee/sync`, `/api/discounts/shopee/analysis` | `marketplace_client` qua `fetchShopeeShopJsonGet` | Sync có gọi Shopee API thật nếu token/quyền pass; analysis chỉ đọc D1 | Analysis/cache không được gọi là đồng bộ live | `/api/v2/discount/get_discount_list`, `/api/v2/discount/get_discount` | `SHOPEE_MARKETPLACE_*` hoặc DB shop row legacy | Diagnostics kiểm token; route sync cần shop đã authorize | Sync trả request_id/error từ Shopee theo route hiện có | Read-only không verify ghi | UI cũ ghi “Phân tích không gọi Shopee API” nhưng nút cache dễ gây hiểu nhầm | Đổi copy runtime, tài liệu hóa source; diagnostics phân biệt live/cache |
| Shopee Discount write | `apps/fe/js/dashboard/ads/ads-promotion-browser-detail.js`, `ads-promotion-queue-guard.js` | Mở Discount có guard, Gửi thật lên Shopee, queue nội bộ | `/api/discounts/shopee/action`, `/api/discounts/promotions/apply-queue/execute` | `marketplace_client` | Chỉ gọi khi admin confirm, queue ready và `SHOPEE_LIVE_WRITE_ENABLED=true` | Khi false trả `live_write_disabled`, queue không sent | `/api/v2/discount/update_discount_item`, thêm client endpoints add/update/end/delete nhưng chưa mở UI hàng loạt | `SHOPEE_MARKETPLACE_*` | Cần Marketing/Seller app authorize và refresh token | Action response được lưu; error category chuẩn hóa | Có refetch verify trong `executeShopeeDiscountAction`; queue chỉ success khi `verified=true` | Trước đây queue “queued/chưa gửi sàn” dễ bị hiểu là sẵn sàng gửi | Thêm queue schema `send_status`, `verify_status`, `client_type`, `shopee_endpoint`, raw masked response |
| Shopee Voucher | `ads-promotion-core.js`, `ads-promotion-browser-detail.js` | Đồng bộ từ API sàn, Xem danh sách | `/api/discounts/shopee/vouchers/sync`, `/api/discounts/shopee/promotion-action` | `marketplace_client` | Read list/detail có thể gọi thật; write đang bị khóa bởi live guard và UI copy | Preview/queue/local nếu chưa có quyền hoặc chưa bật live write | Read: `/api/v2/voucher/get_voucher_list`, `/api/v2/voucher/get_voucher`; write client liệt kê add/update/end/delete | `SHOPEE_MARKETPLACE_*`, không dùng Ads Service | Cần Marketing/Seller app; Ads Service không đủ kết luận quyền Voucher | Diagnostics mới test voucher list | Chưa mở verify write thật cho UI | UI cũ ghi “đã xong/ghi có verify” quá mức | Đổi badge “Cần kiểm tra API”, write locked cho đến khi diagnostics PASS |
| Shopee Bundle Deal | `ads-promotion-core.js`, `ads-promotion-browser-detail.js` | Đồng bộ từ API sàn, Kiểm tra payload | `/api/discounts/shopee/promotions/sync`, `/api/discounts/shopee/promotion-action` | `marketplace_client` | Read list/detail/items có thể gọi thật; write chưa mở apply UI thật | Preview nội bộ, queue/risk summary | Read: `/api/v2/bundle_deal/get_bundle_deal_list`, `get_bundle_deal`, `get_bundle_deal_item`; write client add/update/end/delete/item | `SHOPEE_MARKETPLACE_*` | Cần Marketing/Seller app; cần đủ item/model | Diagnostics test bundle list | Chưa verify write thật | UI cũ ghi có endpoint là đã sẵn sàng | Đổi write locked, validator bắt `bundle_deal_id`, `item_list` |
| Shopee Add-On Deal | `ads-promotion-core.js`, `ads-promotion-browser-detail.js` | Đồng bộ từ API sàn, Kiểm tra payload | `/api/discounts/shopee/promotions/sync`, `/api/discounts/shopee/promotion-action` | `marketplace_client` | Read có thể gọi thật; write chưa mở apply UI thật | Preview nội bộ, queue/risk summary | Read: `/api/v2/add_on_deal/get_add_on_deal_list`, `get_add_on_deal`, main/sub item; write client add/update/end/delete/item | `SHOPEE_MARKETPLACE_*` | Cần Marketing/Seller app; cần main/sub item/model | Diagnostics test add-on list | Chưa verify write thật | UI cũ ghi “có endpoint Add-On” như đã chạy được | Đổi write locked, validator bắt `add_on_deal_id` và `item_list` |
| Shopee Shop Flash Sale | `ads-promotion-core.js`, `ads-promotion-browser-detail.js` | Đồng bộ từ API sàn, Kiểm tra payload | `/api/discounts/shopee/promotions/sync`, `/api/discounts/shopee/promotion-action` | `marketplace_client` | Read có thể gọi thật; write chưa mở apply UI thật | Preview nội bộ nếu thiếu timeslot/quyền | Read: `/api/v2/shop_flash_sale/get_shop_flash_sale_list`, `get_time_slot_id`, `get_item_criteria`; write client create/update/delete/items | `SHOPEE_MARKETPLACE_*` | Cần Marketing/Seller app; cần timeslot_id thật | Diagnostics test flash sale list | Chưa verify write thật | UI cũ nói create có timeslot như đã sẵn sàng | Đổi write locked, validator bắt `timeslot_id` cho create |
| Promotion queue | `ads-promotion-queue-guard.js` | Tải hàng đợi nội bộ, Gửi thật lên Shopee | `/api/discounts/promotions/queue-apply`, `/api/discounts/promotions/apply-queue/execute` | Chỉ `marketplace_client` cho Shopee Discount hiện tại | Chỉ execute Discount mới gọi thật nếu guard pass | Queue create/approve chỉ local DB | `update_discount_item` với Shopee Discount | `marketplace_client` | Phụ thuộc Discount authorization | Lưu `raw_response_masked`, `error_code`, `error_message` | `verify_success` mới được xem là thành công | Trạng thái cũ `queued/chưa gửi sàn` mơ hồ | Thêm schema send/verify status; UI đổi “Hàng đợi nội bộ” |
| Lazada promotion cards | `ads-promotion-core.js` | Lazada Voucher/Freeship/Flexicombo/Early Bird | `/api/discounts/lazada/*` | Lazada client riêng hiện không nằm trong Shopee client | Không liên quan Shopee | Nếu chưa có Lazada API thì chỉ cache/import/read-only | Lazada endpoints trong docs riêng | Không dùng Shopee key | Cần Lazada auth riêng | Không áp dụng Shopee | Không áp dụng | UI cũ dễ làm người dùng nghĩ mọi sàn đều write thật | Đổi badge “Chưa kết nối API”, khóa write |

#### Diagnostics cần chạy sau deploy

1. Mở `https://shophuyvan-analytics.nghiemchihuy.workers.dev/pages/admin-shopee-diagnostics.html` bằng profile admin production.
2. Chạy diagnostics với shop cần kiểm.
3. Đối chiếu từng `request_id` trong Shopee Console > API Access Log.
4. Nếu Ads pass nhưng Marketplace fail, không dùng app Ads Service để gọi Discount/Voucher/Bundle/Add-On/Flash Sale.
5. Chỉ bật `SHOPEE_LIVE_WRITE_ENABLED=true` sau khi diagnostics pass và người dùng xác nhận thao tác test nhỏ.
---

## 5. Nguồn đã gộp: `shopee-required-permissions.md`

### Shopee required permissions

Cập nhật: 2026-05-15. Tài liệu đối chiếu từ reference Shopee Open Platform trong skill `shopee-open-platform-docs` và code diagnostics hiện tại. Kết quả live cuối cùng phải dựa trên `POST /api/admin/shopee/diagnostics` và Shopee Console > API Access Log.

#### Cấu hình app bắt buộc

| Nhóm | Client dùng trong code | Env | Dùng cho | Không dùng cho |
| --- | --- | --- | --- | --- |
| Shopee Ads API | `ads_client` | `SHOPEE_ADS_PARTNER_ID`, `SHOPEE_ADS_PARTNER_KEY`, `SHOPEE_ADS_SHOP_ID`, `SHOPEE_ADS_ACCESS_TOKEN`, `SHOPEE_ADS_REFRESH_TOKEN`, `SHOPEE_ADS_API_BASE_URL`, `SHOPEE_ADS_REDIRECT_URL` | Campaign, keyword, budget, clicks, impressions, CPC, Ads reporting, recommended item nếu endpoint Ads cho phép | Discount, Voucher, Bundle Deal, Add-On Deal, Shop Flash Sale, product price/stock |
| Shopee Marketplace/Seller/Marketing API | `marketplace_client` | `SHOPEE_MARKETPLACE_PARTNER_ID`, `SHOPEE_MARKETPLACE_PARTNER_KEY`, `SHOPEE_MARKETPLACE_SHOP_ID`, `SHOPEE_MARKETPLACE_ACCESS_TOKEN`, `SHOPEE_MARKETPLACE_REFRESH_TOKEN`, `SHOPEE_MARKETPLACE_API_BASE_URL`, `SHOPEE_MARKETPLACE_REDIRECT_URL` | Item/model/variation, stock/price nếu có quyền, Discount, Voucher, Bundle Deal, Add-On Deal, Shop Flash Sale | Ads campaign/keyword/budget nếu app không có Ads scope |
| Live write guard | Cả hai client | `SHOPEE_LIVE_WRITE_ENABLED=false`, `SHOPEE_ENV=live` | Chặn mọi lệnh ghi thật khi chưa xác nhận | Không chặn endpoint đọc |

#### Product / Item / Model

| Nghiệp vụ | Endpoint | Quyền/app cần | Client |
| --- | --- | --- | --- |
| Đọc thông tin shop | `/api/v2/shop/get_shop_info` | App đã authorize shop | `marketplace_client` |
| Đọc item | `/api/v2/product/get_item_list` | Product/ERP/Seller/Marketing app tùy scope được cấp | `marketplace_client` |
| Đọc model/variation | `/api/v2/product/get_model_list` | Product/ERP/Seller/Marketing app tùy scope được cấp | `marketplace_client` |
| Đọc/cập nhật stock/price | Endpoint product/stock/price tương ứng trong Open Platform | Cần app Marketplace/Seller/Product có quyền write; chưa dùng Ads Service | `marketplace_client` |

Điều kiện vận hành: nếu thiếu `item_id`, `model_id` hoặc `variation/model` thì không gửi Discount/Bundle/Add-On/Flash payload. UI phải có bước kéo model từ Shopee trước.

#### Discount

| Nghiệp vụ | Endpoint | Quyền/app cần | Client |
| --- | --- | --- | --- |
| Đọc danh sách | `/api/v2/discount/get_discount_list` | ERP, Seller In House, Marketing, Customized APP, Swam ERP theo reference | `marketplace_client` |
| Đọc chi tiết | `/api/v2/discount/get_discount` | ERP, Seller In House, Order Management, Accounting and Finance, Marketing, Customized APP, Swam ERP theo reference | `marketplace_client` |
| Tạo discount | `/api/v2/discount/add_discount` | ERP, Seller In House, Marketing, Swam ERP | `marketplace_client` |
| Update discount | `/api/v2/discount/update_discount` | ERP, Seller In House, Marketing, Swam ERP | `marketplace_client` |
| Thêm/update/xóa item | `/api/v2/discount/add_discount_item`, `/api/v2/discount/update_discount_item`, `/api/v2/discount/delete_discount_item` | ERP, Seller In House, Marketing, Swam ERP | `marketplace_client` |
| End/delete | `/api/v2/discount/end_discount`, `/api/v2/discount/delete_discount` | ERP, Seller In House, Marketing, Swam ERP | `marketplace_client` |

Trạng thái code: Shopee Discount là module duy nhất đang có đường execute queue thật, nhưng vẫn bị chặn khi `SHOPEE_LIVE_WRITE_ENABLED=false` và chỉ pass khi refetch verify `verified=true`.

#### Voucher

| Nghiệp vụ | Endpoint | Quyền/app cần | Client |
| --- | --- | --- | --- |
| Đọc danh sách | `/api/v2/voucher/get_voucher_list` | ERP, Seller In House, Marketing, Customer Service, Customized APP, Swam ERP | `marketplace_client` |
| Đọc chi tiết | `/api/v2/voucher/get_voucher` | ERP, Seller In House, Marketing, Customized APP, Swam ERP | `marketplace_client` |
| Tạo/update | `/api/v2/voucher/add_voucher`, `/api/v2/voucher/update_voucher` | ERP, Seller In House, Marketing, Swam ERP | `marketplace_client` |
| End/delete | `/api/v2/voucher/end_voucher`, `/api/v2/voucher/delete_voucher` | ERP, Seller In House, Marketing, Swam ERP | `marketplace_client` |

Kết luận: app `ADS GIADUNGHUYVAN` loại `Ads Service` không được mặc định xem là đủ quyền Voucher. Nếu diagnostics Voucher fail permission, cần app Marketplace/Marketing hoặc Shopee cấp thêm quyền và seller authorize lại.

#### Bundle Deal

| Nghiệp vụ | Endpoint | Quyền/app cần | Client |
| --- | --- | --- | --- |
| Đọc danh sách/chi tiết/item | `/api/v2/bundle_deal/get_bundle_deal_list`, `/api/v2/bundle_deal/get_bundle_deal`, `/api/v2/bundle_deal/get_bundle_deal_item` | ERP, Seller In House, Marketing, Customized APP, Swam ERP | `marketplace_client` |
| Tạo/update | `/api/v2/bundle_deal/add_bundle_deal`, `/api/v2/bundle_deal/update_bundle_deal` | ERP, Seller In House, Marketing, Swam ERP | `marketplace_client` |
| End/delete | `/api/v2/bundle_deal/end_bundle_deal`, `/api/v2/bundle_deal/delete_bundle_deal` | ERP, Seller In House, Marketing, Swam ERP | `marketplace_client` |
| Thêm/update/xóa item | `/api/v2/bundle_deal/add_bundle_deal_item`, `/api/v2/bundle_deal/update_bundle_deal_item`, `/api/v2/bundle_deal/delete_bundle_deal_item` | ERP, Seller In House, Marketing, Swam ERP | `marketplace_client` |

Kết luận: cần payload riêng cho main/sub/item/model theo endpoint. Chưa được ghi “thao tác thật” nếu chưa verify bằng refetch.

#### Add-On Deal

| Nghiệp vụ | Endpoint | Quyền/app cần | Client |
| --- | --- | --- | --- |
| Đọc danh sách/chi tiết/main/sub | `/api/v2/add_on_deal/get_add_on_deal_list`, `/api/v2/add_on_deal/get_add_on_deal`, `/api/v2/add_on_deal/get_add_on_deal_main_item`, `/api/v2/add_on_deal/get_add_on_deal_sub_item` | ERP, Seller In House, Marketing, Customized APP, Swam ERP | `marketplace_client` |
| Tạo/update | `/api/v2/add_on_deal/add_add_on_deal`, `/api/v2/add_on_deal/update_add_on_deal` | ERP, Seller In House, Marketing, Swam ERP | `marketplace_client` |
| End/delete | `/api/v2/add_on_deal/end_add_on_deal`, `/api/v2/add_on_deal/delete_add_on_deal` | ERP, Seller In House, Marketing, Swam ERP | `marketplace_client` |
| Main/sub item write | `/api/v2/add_on_deal/add_add_on_deal_main_item`, `/api/v2/add_on_deal/add_add_on_deal_sub_item`, update/delete main/sub item | ERP, Seller In House, Marketing, Swam ERP | `marketplace_client` |

Kết luận: nếu thiếu main/sub item hoặc model dữ liệu, queue phải `needs_data`; không gửi thật.

#### Shop Flash Sale

| Nghiệp vụ | Endpoint | Quyền/app cần | Client |
| --- | --- | --- | --- |
| Đọc danh sách/chi tiết/item | `/api/v2/shop_flash_sale/get_shop_flash_sale_list`, `/api/v2/shop_flash_sale/get_shop_flash_sale`, `/api/v2/shop_flash_sale/get_shop_flash_sale_items` | ERP, Seller In House, Marketing, Swam ERP | `marketplace_client` |
| Lấy timeslot/criteria | `/api/v2/shop_flash_sale/get_time_slot_id`, `/api/v2/shop_flash_sale/get_item_criteria` | ERP, Seller In House, Marketing, Swam ERP | `marketplace_client` |
| Tạo/update/delete | `/api/v2/shop_flash_sale/create_shop_flash_sale`, `/api/v2/shop_flash_sale/update_shop_flash_sale`, `/api/v2/shop_flash_sale/delete_shop_flash_sale` | ERP, Seller In House, Marketing, Swam ERP | `marketplace_client` |
| Item write | `/api/v2/shop_flash_sale/add_shop_flash_sale_items`, `/api/v2/shop_flash_sale/update_shop_flash_sale_items`, `/api/v2/shop_flash_sale/delete_shop_flash_sale_items` | ERP, Seller In House, Marketing, Swam ERP | `marketplace_client` |

Kết luận: reference có endpoint Shop Flash Sale, nhưng app hiện tại vẫn phải diagnostics live. Nếu Shopee trả thiếu quyền hoặc app không được cấp Marketing/Seller thì UI phải khóa và nói rõ thiếu quyền/endpoint cho app hiện tại.

#### Ads

| Nghiệp vụ | Endpoint | Quyền/app cần | Client |
| --- | --- | --- | --- |
| Balance/toggle | `/api/v2/ads/get_total_balance`, `/api/v2/ads/get_shop_toggle_info` | Ads Service, Ads Service App, Seller In House hoặc Marketing tùy endpoint | `ads_client` |
| Reporting | `/api/v2/ads/get_all_cpc_ads_daily_performance`, `/api/v2/ads/get_all_cpc_ads_hourly_performance`, campaign performance endpoints | Ads Service/Marketing scope tùy endpoint | `ads_client` |
| Campaign/keyword write | `/api/v2/ads/create_manual_product_ads`, `/api/v2/ads/edit_manual_product_ads`, `/api/v2/ads/edit_manual_product_ad_keywords` | Ads Service/Ads Service App/Seller In House/Ads Facil tùy endpoint | `ads_client` |
| Recommended item/keyword | `/api/v2/ads/get_recommended_item_list`, `/api/v2/ads/get_recommended_keyword_list` | Ads Service/Marketing scope tùy endpoint | `ads_client` |

Kết luận: key Ads hiện được tách vào `SHOPEE_ADS_*`. Phần Ads dùng key Ads. Phần Discount/Voucher/Bundle/Add-On/Flash Sale dùng key Marketplace/Marketing, không dùng key Ads Service.

#### Order / Sales / ROAS / Sensitive Data

- Nếu ROAS lấy trực tiếp từ Shopee Ads reporting thì UI có thể ghi nguồn là Shopee Ads API live.
- Nếu ROAS tự tính từ order/payment/cache/import thì UI phải ghi nguồn rõ, không được gọi là Ads live.
- App detail đang hiển thị `Access to Sensitive Data: No access`, vì vậy buyer data, order detail nhạy cảm, finance/payment và báo cáo thuế có thể thiếu quyền. Không được fallback cost setting để báo cáo phí sàn/thuế như số chuẩn.
- Nếu cần doanh thu/finance chuẩn, phải dùng app có Order/Finance/Sensitive Data phù hợp, seller authorize lại và lưu snapshot D1 theo ngày.

#### Câu trả lời bắt buộc cho hướng vận hành

- Key ADS hiện có: chỉ hợp lệ cho `ads_client`; sau refactor backend đã đọc `SHOPEE_ADS_*` trước, fallback DB cũ bị diagnostics cảnh báo.
- Phần ADS phải dùng `SHOPEE_ADS_PARTNER_ID/KEY/TOKEN`.
- Discount/Voucher/Bundle/Add-On/Flash Sale phải dùng `SHOPEE_MARKETPLACE_*` hoặc app row tương đương đã authorize Marketing/Seller scope.
- Có khả năng cần tạo thêm app Marketplace/Seller/Marketing khác nếu app hiện tại chỉ là Ads Service.
- Có khả năng cần seller authorize lại sau khi thêm app/quyền mới.
- Cần refresh token để tự làm mới access token; nếu thiếu refresh token thì diagnostics/action sẽ trả auth error và không retry bừa.
- Live/sandbox phải khóa bằng `SHOPEE_ENV`; hiện mặc định live nhưng write thật vẫn bị `SHOPEE_LIVE_WRITE_ENABLED=false` chặn.
- Endpoint nào diagnostics trả `permission_error` hoặc `unsupported_api` thì phải khóa UI theo endpoint đó, không tạo UI giả.
## Update 2026-06-24 - Product catalog write preview logs are compacted before D1 write

- `POST /api/products/catalog-write-preview` vẫn trả preview rows cho UI như cũ.
- Product Core không còn ghi nguyên mảng `items[]` của preview nhiều SKU vào `marketplace_product_action_logs`.
- Trước khi ghi D1, payload lớn được rút gọn thành `*_count + *_sample`, nên vẫn audit được nhưng không làm D1 phình lên do thao tác preview lặp lại.
