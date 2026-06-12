# Lịch sử Cleanup và Refactor

Kho lịch sử cho audit dữ liệu, database, SQL, legacy và cấu trúc file. Không dùng làm nguồn trạng thái hiện tại.

> Tài liệu này được hợp nhất ngày 2026-06-12. Nội dung nguồn được giữ nguyên theo từng mục để không mất lịch sử.

## Danh sách nguồn cũ

- `docs/archive/d1-data-hygiene-audit.md`
- `docs/archive/database-cleanup-plan.md`
- `docs/archive/data-cleanup-report.md`
- `docs/archive/LEGACY-CLEANUP-AUDIT.md`
- `docs/archive/refactor-file-map.md`
- `docs/archive/sql-optimization-report.md`
- `docs/file-structure-kb-2026-05-13-promotion-chat-video.txt`

---

## 1. Nguồn đã gộp: `archive/d1-data-hygiene-audit.md`

### Báo cáo làm sạch D1 - 2026-05-09

#### Phạm vi đã kiểm tra

- `orders_v2`, `order_items`, `order_analytics`, `order_fee_details`
- `products`, `product_variations`, `sku_mapping`
- `purchase_invoices`, `invoice_sku_map`, `purchase_orders`
- `marketplace_chat_conversations`, `marketplace_chat_messages`
- `marketplace_video_library`, `marketplace_video_item_links`, `packing_videos`
- `marketplace_returns`, `marketplace_return_reverse_ledger`, `return_receive_scans`

#### Dữ liệu đã làm sạch thật

- Bảng `order_items` có 540 dòng lặp theo cùng `order_id + sku + product_name + variation_name + image_url`.
- Đã gộp các dòng lặp này bằng cách cộng `qty`, `revenue_line`, `cost_real`, `cost_invoice`.
- Số dòng giảm từ `11.900` xuống `11.360`.
- Tổng số lượng, doanh thu, giá vốn thực và giá vốn hóa đơn giữ nguyên:
  - `qty`: `16.837`
  - `revenue_line`: `702.300.601`
  - `cost_real`: `286.918.676`
  - `cost_invoice`: `197.002.624,138`
- Sau cleanup, số nhóm trùng cùng khóa item còn `0`.
- Backup trước cleanup đang giữ tại `order_items_backup_20260509_hygiene` để rollback nếu phát hiện lệch UI hoặc báo cáo.

#### Code đã chặn tái phát sinh

- Luồng import `orders_v2 + order_items` đã gộp item sau khi map SKU và tính giá vốn.
- Quy tắc gộp: cùng `đơn + SKU + tên sản phẩm + phân loại + ảnh` thì cộng số lượng, doanh thu và giá vốn.
- Mục tiêu là D1 chỉ lưu một dòng vận hành cho mỗi SKU trong đơn, thay vì nhiều dòng lặp khó đọc.

#### Bảng đã kiểm tra và đang sạch

- `orders_v2`: `9.654` đơn, không trùng `order_id`.
- `products`: `313` SKU, không trùng `sku`.
- `product_variations`: `1.588` dòng, không trùng khóa `platform + shop + item + model + platform_sku`.
- `order_fee_details`: `464` dòng, không trùng `order_id`.
- `purchase_invoices`: `45` hóa đơn, không trùng `invoice_no`.
- `invoice_sku_map`: `133` dòng map, không trùng `invoice_name`.
- `marketplace_chat_conversations`: `295` hội thoại, không trùng khóa hội thoại.
- `marketplace_chat_messages`: `877` tin nhắn, không trùng khóa tin nhắn.
- `marketplace_video_library`: `66` video, không trùng khóa video.
- `marketplace_video_item_links`: `58` liên kết video - sản phẩm, không trùng khóa liên kết.
- `packing_videos`: `2` video đóng gói, không trùng `order_id + video_url`.
- `marketplace_returns`, `marketplace_return_reverse_ledger`, `return_receive_scans`: hiện chưa có dòng dữ liệu.

#### Rủi ro còn lại

- `sku_mapping` vẫn là schema cũ chỉ có `platform_sku` và `internal_sku`, chưa có `platform/shop`. Bảng hiện đang rỗng nên chưa làm sai dữ liệu, nhưng nếu dùng lại sẽ dễ map nhầm giữa shop hoặc giữa sàn.
- `purchase_orders` có nhiều dòng cùng `ma_van_don`; đây là dữ liệu nhiều sản phẩm trong cùng vận đơn, không được xem là trùng nếu `ma_hang/ten_san_pham` khác nhau.
- Có `145` đơn mà tổng `order_items.revenue_line` lớn hơn `orders_v2.revenue` theo ngưỡng cảnh báo. Nhóm này chưa cleanup vì có thể do `orders_v2.revenue` là tiền sau giảm/phí, còn item là giá hàng gốc. Cần audit theo từng nguồn sàn trước khi sửa.

#### Bước tiếp theo

- Nếu muốn sạch tuyệt đối sau khi xác nhận UI ổn, xóa bảng backup `order_items_backup_20260509_hygiene`.
- Nên nâng schema `sku_mapping` hoặc bỏ dùng bảng này, chuyển toàn bộ map SKU qua `product_variations` có đủ `platform + shop`.
- Nên thêm màn hình/endpoint audit D1 dạng dry-run để mỗi lần import lớn có thể tự báo bảng nào đang phát sinh trùng.
---

## 2. Nguồn đã gộp: `archive/database-cleanup-plan.md`

### Database Cleanup Plan

#### Bảng nhiều JSON/raw data

- `marketplace_webhook_events.payload`: giữ ngắn hạn để debug push, nên archive theo tháng sau khi event đã xử lý.
- `marketplace_push_sync_queue.payload/result`: giữ hàng đợi gần nhất, archive job `done` cũ sau 30-60 ngày.
- `marketplace_ads_campaign_snapshots.raw_data` và `marketplace_ads_hourly_snapshots.raw_data`: giữ snapshot gần để đối soát, archive theo tháng/quý.
- `marketplace_product_reviews.raw_data/media_payload`: giữ review gốc, archive review cũ đã phản hồi nếu dung lượng tăng.
- `marketplace_returns.items_json/images_json/buyer_videos_json/raw_data`: cần giữ cho khiếu nại, nhưng nên archive theo trạng thái đã đóng.
- `marketplace_return_reverse_ledger.detail_json/history_json/raw_data`: giữ cho đối soát hoàn tiền, archive theo kỳ đóng sổ.
- `marketplace_video_library.raw_data` và `marketplace_video_upload_queue.result_payload`: archive theo vòng đời video/job.
- `marketplace_discounts`, `marketplace_vouchers`, `marketplace_promotion_programs`, `marketplace_promotion_items`: có `raw_data/detail_raw_data`, nên giữ snapshot active và archive chương trình hết hạn.

#### Cột tiền dạng REAL nên chuyển phase 2

Các bảng đang dùng `REAL` cho tiền gồm `orders_v2`, `order_items`, `order_fee_details`, `marketplace_ads_*`, `marketplace_returns`, `marketplace_return_reverse_ledger`, `product_variations`, `marketplace_discounts`, `marketplace_vouchers`, `marketplace_promotion_*`, `order_analytics`. Phase 2 nên thêm cột INTEGER VND mới, backfill theo batch nhỏ, đối chiếu sai số rồi mới chuyển code đọc nguồn mới.

#### Bảng nghi temp/backup

- `order_items_backup_20260509_hygiene`: backup hygiene, chưa xoá vì cần kiểm chứng không còn dùng để rollback dữ liệu SKU/order item.
- File/schema dump và backup R2 do cron tạo không bị xoá trong phase này.

#### Không làm trong phase này

- Không copy bảng lớn sang bảng mới.
- Không drop bảng backup/temp khi chưa có đối chiếu production.
- Không xóa raw payload khi chưa có chính sách archive và công cụ khôi phục.

#### Phase 2 đề xuất

1. Đếm dung lượng và số dòng theo bảng trên D1 production.
2. Chốt TTL archive theo nhóm: webhook/queue 30-60 ngày, ADS/video theo tháng, returns/finance theo kỳ đóng sổ.
3. Tạo script archive đọc theo cursor, ghi R2 dạng nén, sau đó mới xóa batch nhỏ khỏi D1.
4. Chuẩn hóa tiền sang INTEGER VND bằng cột mới và job backfill kiểm soát.
---

## 3. Nguồn đã gộp: `archive/data-cleanup-report.md`

### Báo cáo chuẩn hóa dữ liệu cũ

Ngày cập nhật: 2026-05-14.

#### Đã dọn

- `order_items` đã dọn exact duplicate theo cùng `order_id + sku + product_name + variation_name + image_url`: 540 dòng lặp được gộp.
- Số dòng `order_items` giảm từ 11.900 xuống 11.360, trong khi tổng `qty`, `revenue_line`, `cost_real`, `cost_invoice` được giữ nguyên theo báo cáo hygiene trước đó.
- Webhook có shop rỗng đã được gom về shop hệ thống `__system__` để không lẫn với shop bán hàng thật.

#### Không nên xóa tiếp

- Không xóa các dòng `order_items` còn trùng theo SKU nếu khác `revenue_line`, `image_url`, tên sản phẩm hoặc phân loại. Nhóm này có thể là nhiều dòng hàng thật hoặc khác nguồn giá/ảnh.
- Không xóa đơn trong `orders_v2` nếu đơn có `revenue > 0`, kể cả khi thiếu `order_items`. Nhóm này phải backfill item từ API sàn hoặc giữ để đối soát doanh thu.

#### Nhóm còn cần repair

- `orders_v2` còn đơn Shopee shop `chihuy1984` đã `COMPLETED`, có revenue, nhưng thiếu `order_items`.
- Endpoint mới: `GET/POST /api/orders/backfill-missing-items`.
- Cách repair: lấy danh sách `order_id` đang thiếu item trực tiếp từ DB, gọi Shopee `/api/v2/order/get_order_detail`, chỉ import detail có `item_list`, rồi ghi qua luồng import `orders_v2/order_items` hiện có.
- Endpoint repair đặt `suppress_push=true` và `skip_inventory=true` để không đẩy realtime lại và không trừ kho cho đơn lịch sử.

#### Nguyên tắc an toàn

- Không xóa `orders_v2`.
- Không xóa `order_items` hợp lệ.
- Không insert placeholder cho shop có API.
- Không chạy sync tổng `/api/orders/sync-api-orders` trong endpoint repair.
- Không dùng fallback phí/vốn để thay thế dữ liệu tài chính thật khi endpoint sàn chưa đủ.

#### Cập nhật kiểm tra 2026-05-14

- Endpoint repair `GET/POST /api/orders/backfill-missing-items` đã được giữ làm luồng riêng cho đơn cũ thiếu item, không gọi sync tổng theo `update_time`.
- Kết quả production gần nhất với shop Shopee `chihuy1984`: `missing_before=47`, `imported_items=61`, `missing_after=0`.
- Nhóm còn trùng theo SKU nhưng khác `revenue_line` hoặc `image_url` vẫn không xóa tiếp vì có thể là dòng hàng thật khác nguồn giá/ảnh.
- Đơn có `revenue > 0` tiếp tục được giữ để đối soát; nếu thiếu item thì backfill bằng detail API theo đúng `order_id`.
---

## 4. Nguồn đã gộp: `archive/LEGACY-CLEANUP-AUDIT.md`

### LEGACY CLEANUP AUDIT

#### 2026-05-20 - D1 rows-read / OMS Core cleanup

##### Cloudflare cleanup

- Đã xoá D1 tạo nhầm trong account ShopHuyVan analytics: `fbshv_crm_db`, UUID `fbb7faa5-7dff-4165-ba3c-591adf5334e2`.
- Đã xoá Worker tạo nhầm trong account ShopHuyVan analytics: `fbshv-crm`, domain `fbshv-crm.nghiemchihuy.workers.dev`.
- Đã list lại sau xoá: `fbshv_crm_db` và `fbshv-crm` không còn trong account. Không đụng `huyvan-analytics-db`, `huyvan-worker-api`, `shophuyvan-analytics`, `shophuyvan-chat-api`, `huyvan-storage`.
- Grep repo sau xoá chỉ còn reference trong `AGENTS.md` cho profile CRM chính thức và trong file trạng thái/audit này; không thấy config runtime rác trỏ sang Worker/D1 tạo nhầm.

##### Snapshot D1 production

- Database production: `huyvan-analytics-db`, UUID `60d0148f-9133-44a8-ad2f-da4d750995f6`.
- Snapshot trước khi đổi schema:
  - Info JSON: `.codex-artifacts/d1-backups/huyvan-analytics-db-info-20260520-165834.json`
  - Schema SQL: `.codex-artifacts/d1-backups/huyvan-analytics-db-schema-20260520-165834.sql`
  - Full export: `.codex-artifacts/d1-backups/huyvan-analytics-db-full-20260520-165834.sql` khoảng `206.3 MB`
- Trước tối ưu: `database_size=229105664`, `num_tables=88`, `rows_read_24h=597257938`, `read_queries_24h=361603`.
- Sau deploy/index/production check: `database_size=231485440`, `rows_read_24h=565178972`, `read_queries_24h=373893`. Đây là rolling 24h nên không thể coi là reset ngay trong ngày.

##### Bảng chính

- `orders_v2`: `10564` dòng khi audit.
- `order_items`: `12542` dòng.
- `order_analytics`: `3741` dòng.
- `order_fee_details`: `1297` dòng.
- `order_labels`: `534` dòng.
- `order_tracking_core`: `18` dòng.
- `marketplace_webhook_events`: `10038` dòng.
- `marketplace_chat_conversations`: `416` dòng.
- `marketplace_chat_messages`: `1309` dòng.

##### Query nặng tìm được

- Nặng nhất không chỉ là `/api/orders`; các query diagnostic/capability lặp lại mới là nguồn rows-read chính.
- 1 ngày gần nhất có các nhóm nặng: source summary trên `orders_v2`, label diagnostic join, badge/count OMS nhiều `COUNT(*)`, status runner diagnostic.
- 7 ngày gần nhất còn có chat conversation legacy dùng correlated subquery trên `marketplace_chat_messages`, promotion/webhook diagnostic và ADS/review workspace queries.

##### Tối ưu đã chạy

- Thêm cache TTL trong `apps/worker-api/src/core/marketplace/shop-capability-core.js` cho capability list không chứa secret.
- Thêm cache TTL `30s` cho `/api/orders/badges` trong `apps/worker-api/src/worker-router/order-routes.js`, có header `X-OMS-Cache`.
- Thêm proxy metric cho `/api/orders` trong `apps/worker-api/src/routes/orders/read-update-webhook.js`: `request_id`, `query_count`, `duration_ms`, `X-OMS-Query-Ms`, `X-OMS-Query-Count`, `X-OMS-Data-Source`, `X-OMS-Cache`.
- Thêm migration index không destructive: `docs/migrations/009_d1_rows_read_oms_indexes.sql`.
- Index đã thêm:
  - `idx_orders_v2_platform_shop_source_updated`
  - `idx_orders_v2_platform_shop_status_sync`
  - `idx_orders_v2_platform_shop_status_source`
  - `idx_order_labels_order_error_refresh`
  - `idx_jobs_status_schedule_created`
  - `idx_marketplace_webhook_events_event_platform_shop_id`
  - `idx_marketplace_webhook_events_platform_shop_event_id`
  - `idx_marketplace_chat_messages_thread_sender_time`

##### Dirty data dry-run

- `orders_v2` duplicate groups: `0`.
- `order_items` exact duplicate groups: `0`.
- Orphan `order_items`: `0`.
- Orphan `order_fee_details`: `0`.
- Orphan `order_labels`: `0`.
- Stale API shop Seller Center diagnostics: `20` dòng cần cleanup riêng sau khi chốt rule update. Lượt này chỉ dry-run, không xoá dữ liệu đơn hàng thật.

##### Legacy/code audit

- Scan `taskkill chrome` trong `apps`/`scripts`: không thấy runtime helper dùng `taskkill chrome.exe`; chỉ có guard test `scripts/test-tiktok-runner-control.mjs`.
- Scan profile user `E:\codex-chrome-profiles\shophuyvan-test` trong code runtime `apps`/`scripts`: không có hit. Profile này chỉ dùng kiểm UI thủ công/CDP, không dùng automation nền.
- Legacy label route `/api/labels/refresh/*` còn ở `apps/worker-api/src/worker-router/file-routes.js` để trả `410`, được giữ làm compat guard.
- Các chuỗi `ship_order`, `mass_ship_order`, `arrange`, `cancel_order` còn xuất hiện trong dry-run/preview/guard test và OMS ops cũ; chưa xoá vì cần audit caller/UI theo từng route trước khi chặn sâu hơn.
- Python/local helper chưa xoá trong lượt này vì worktree đang bẩn rộng và cần audit caller/import/scheduler/lock file trước khi xoá an toàn.

##### Production check

- Worker main deploy: `73838c52-700d-4f1e-adad-43b4ca46e600`.
- `/api/orders?limit=50`: HTTP 200, `50` dòng, không có `fee_raw_data`, `raw_fee_payload`, `raw_tracking_payload`, `raw_order_json`, `source_json`.
- `/api/orders?limit=200`: HTTP 200, `200` dòng, query count `8`, không có raw payload nặng.
- `/api/orders/changes?limit=50`: HTTP 200.
- `/api/orders/badges?platform=shopee`: lượt 1 `miss`, lượt 2 `hit`.
- Filter production đọc an toàn pass: `PENDING`, `UNPAID`, `SHIPPING`, `COMPLETED`, `CANCELLED`, `RETURN`, `platform=shopee`, `shop=chihuy1984`, `data_status=unmapped`.
- Browser production bằng Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`: desktop `1366x900`, tablet `820x1180`, mobile `390x844` đều có đơn, không `Failed to fetch`, không tràn ngang.
- Popup phí mở được và hiển thị Finance Core; tracking drawer mở được read-only cho đơn Shopee.

##### Còn mở

- Cần tách read model/cache bền hơn cho OMS list nếu Cloudflare usage vẫn cao sau khi rolling 24h ổn định.
- Cần cleanup stale API shop Seller Center diagnostics bằng script batch nhỏ sau khi chốt điều kiện update.
- Cần audit riêng các module dry-run Shopee ops/API phase 2 trước khi xoá hoặc chặn thêm route public.
- Cần audit Python/local helper bằng lock/status/scheduler trước khi xoá file.

#### Follow-up audit 2026-05-20

##### Runtime runner thật

- Đã kiểm `E:\shophuyvan-python-automation`, `E:\shophuyvan-runtime`, `E:\codex-chrome-profiles` trong phạm vi runner TikTok/Shopee no-API.
- Local helper/Radar đang chạy qua PID được đọc từ status, không dùng `taskkill chrome.exe` và không kill Chrome theo tên process chung.
- TikTok profile automation đúng: `E:\codex-chrome-profiles\shophuyvan-runner-tiktok`.
- Shopee no-API profile automation đúng: `E:\codex-chrome-profiles\shophuyvan-runner-shopee-khogiadungcona`.
- TikTok job `1102`: queued -> running -> failed `runner_requires_login`; đây là execution thật, không phải chỉ enqueue.
- Shopee no-API job `1103`: queued -> running -> completed, nhưng 0 update vì order thiếu `seller_center_detail_url`.
- `codex_hotfix_final_pause` không còn trong runtime; pause hiện tại là `one_shot_batch_completed`.

##### Dirty cache/read model

- Dry-run lại không thấy `Mã yêu cầu trả hàng` hoặc `Thiếu chi tiết sản phẩm` còn là item trong `order_items`.
- `/api/products?search=SP_` mặc định không trả placeholder; `include_temp=1` mới hiện placeholder đã soft-hide.
- Không xoá đơn thật, không xoá payment/refund/return thật trong lượt follow-up.
- Return/refund read model được guard lại ở Finance Core: API list hiển thị `return_pending` / `Chờ hoàn/trả`, không dùng raw analytics dương để hiện lãi xanh.
- Tracking read model guard: khi `order_tracking_core` có timeline API hợp lệ thì lỗi batch cũ chỉ còn diagnostic/history, không làm status chính của OMS row.

##### File/code cleanup

- Không xoá thêm file legacy vì worktree vẫn đang bẩn rộng và nhiều file legacy còn cần audit caller/import/route trước khi hard delete.
- Disable/guard đã thực hiện: Chat Worker Lazada không tạo blank conversation khi thiếu official session; Worker main legacy `/api/chat/context` và `/api/chat/conversations` vẫn trả `410`.
- Helper nguy hiểm không được mở lại: không gọi ship/arrange/confirm/cancel, không sync Payment live, không dùng profile user cho automation nền.
- Backend `/api/operations/shopee/action` đã khóa `ship_order`/`mass_ship_order` và các write actions bằng `write_action_disabled` kể cả khi truyền `execute=true` + confirm phrase; production probe trả `sent_to_shopee=false`.
- Frontend dry-run Shopee ops kiểm `data.error` trước khi báo OK, nên response `write_action_disabled` không còn hiện toast thành công giả.
- TikTok label/helper đã bỏ nhánh bấm `Sắp xếp vận chuyển`; nếu thấy nút này thì log cảnh báo và bỏ qua để giữ read-only.

#### Stabilization cleanup 2026-05-20

##### Dirty read model/cache cleanup đã chạy

- Backup trước khi xoá item giả: `cleanup_order_items_dirty_placeholder_backup_20260520`, `20` dòng.
- Xoá thật khỏi `order_items`: `10` dòng `Mã yêu cầu trả hàng` và `10` dòng `Thiếu chi tiết sản phẩm`.
- Tạo `order_return_refund_markers` và insert `10` marker để giữ trạng thái hoàn/trả trên OMS.
- Soft-hide Product/SKU tạm: `58` dòng `SP_` được set `hidden_from_mapping=1`, `sku_type=placeholder`; không hard-delete vì có thể còn lịch sử/mapping.
- Không xoá `orders_v2`, không xoá `order_analytics`, không xoá `order_fee_details`, không xoá payment/return/refund records thật.

##### Guard chống tái phát

- `status-workflow.js` và `read-update-webhook.js` phân loại dirty markers trước khi compact/render item summary.
- `/api/products` ẩn `SP_` mặc định; Map SKU chỉ gọi `include_temp=1` khi operator bật `Hiện mã tạm SP_`.
- Finance Core xử lý terminal status để đơn hủy/hoàn không còn lãi xanh: `canceled_excluded`, `return_pending`.
- Worker main legacy chat `/api/chat/context` và `/api/chat/conversations` vẫn `410`; OMS dùng Core chat-target + Chat Worker.

##### Runtime/TikTok cleanup

- Clear đúng runtime path `E:\shophuyvan-runtime\runner-control\tiktok\pause.json` / `status.json` cho reason cũ `codex_hotfix_final_pause`.
- `tiktok_runner_control.py` tự clear legacy pause reason; `oms_radar_tab.py` không còn hard-code skip TikTok vì khóa cũ.
- Restart chỉ đúng Radar PID lấy từ status/commandline; không `taskkill chrome.exe`, không kill Chrome theo tên process chung.

##### Production verification bổ sung

- `/api/orders?limit=50` và `limit=200` pass sau cleanup; dirty markers không còn là product item.
- Map SKU production không trả `SP_` khi không bật temp; bật `include_temp=1` mới thấy `58` mã tạm.
- Scanner bridge API tạo session/connect/result pass; production QR self-host render được.
- Browser production profile `E:\codex-chrome-profiles\shophuyvan-test` pass desktop/tablet/mobile; không `Failed to fetch`, sidebar không reset `0`.
---

## 5. Nguồn đã gộp: `archive/refactor-file-map.md`

### Bản đồ refactor file theo tính năng

Ngày cập nhật: 2026-05-14.

#### Phạm vi

- Dọn 4 thư mục root: `apps/worker-api/src/routes`, `apps/worker-api/src/core`, `apps/fe/js`, `apps/fe/css`.
- Public API route: không đổi. Chỉ đổi vị trí source/import nội bộ.
- Frontend URL/page: không đổi. Chỉ cập nhật `script src` và `link rel=stylesheet` sang thư mục tính năng mới.
- Các file cũ ở root 4 thư mục trên đã được move/xóa khỏi root; root hiện chỉ còn thư mục con, không còn file `.js`/`.css` lộn xộn.

#### Worker routes

| File cũ | File mới | Lý do | Public route |
|---|---|---|---|
| `apps/worker-api/src/routes/admin-auth.js` | `apps/worker-api/src/routes/admin/index.js` | Gom route đăng nhập/admin vào feature `admin`. | không đổi |
| `apps/worker-api/src/routes/ads.js` | `apps/worker-api/src/routes/ads/index.js` | Gom ADS, guard, TopPicks entry theo feature ADS. | không đổi |
| `apps/worker-api/src/routes/api-sync.js` | `apps/worker-api/src/routes/api/index.js` | Entry API sync/advanced API đưa vào feature `api`. | không đổi |
| `apps/worker-api/src/routes/api-modules.js` | `apps/worker-api/src/routes/api/modules.js` | Module API center thuộc feature `api`. | không đổi |
| `apps/worker-api/src/routes/api-features.js` | `apps/worker-api/src/routes/api/features.js` | Feature metadata của API center thuộc feature `api`. | không đổi |
| `apps/worker-api/src/routes/bot-settings.js` | `apps/worker-api/src/routes/bot/index.js` | Cấu hình bot đưa vào feature `bot`. | không đổi |
| `apps/worker-api/src/routes/customer-risk.js` | `apps/worker-api/src/routes/customer/index.js` | Risk khách hàng đưa vào feature `customer`. | không đổi |
| `apps/worker-api/src/routes/dashboard.js` | `apps/worker-api/src/routes/dashboard/index.js` | Dashboard API theo feature `dashboard`. | không đổi |
| `apps/worker-api/src/routes/dashboard-aux.js` | `apps/worker-api/src/routes/dashboard/dashboard-aux.js` | Helper dashboard giữ cùng feature dashboard. | không đổi |
| `apps/worker-api/src/routes/discounts.js` | `apps/worker-api/src/routes/discounts/index.js` | Promotion/discount API theo feature `discounts`. | không đổi |
| `apps/worker-api/src/routes/income.js` | `apps/worker-api/src/routes/finance/income.js` | Doanh thu/lãi thuộc feature tài chính. | không đổi |
| `apps/worker-api/src/routes/invoices.js` | `apps/worker-api/src/routes/finance/invoices.js` | Hóa đơn thuộc feature tài chính. | không đổi |
| `apps/worker-api/src/routes/jobs.js` | `apps/worker-api/src/routes/jobs/index.js` | Job queue/runtime theo feature `jobs`. | không đổi |
| `apps/worker-api/src/routes/labels.js` | `apps/worker-api/src/routes/labels/index.js` | Tem/label theo feature `labels`. | không đổi |
| `apps/worker-api/src/routes/logistics-watch.js` | `apps/worker-api/src/routes/logistics/index.js` | Theo dõi vận chuyển theo feature logistics. | không đổi |
| `apps/worker-api/src/routes/marketplace-webhooks.js` | `apps/worker-api/src/routes/marketplace/index.js` | Webhook sàn nằm trong feature marketplace. | không đổi |
| `apps/worker-api/src/routes/operations.js` | `apps/worker-api/src/routes/operations/index.js` | Vận hành OMS theo feature operations. | không đổi |
| `apps/worker-api/src/routes/order-analytics.js` | `apps/worker-api/src/routes/order-analytics/index.js` | Phân tích đơn theo feature riêng. | không đổi |
| `apps/worker-api/src/routes/orders.js` | `apps/worker-api/src/routes/orders/index.js` | Order API theo feature `orders`. | không đổi |
| `apps/worker-api/src/routes/products.js` | `apps/worker-api/src/routes/products/index.js` | Product API theo feature `products`. | không đổi |
| `apps/worker-api/src/routes/purchase.js` | `apps/worker-api/src/routes/purchase/index.js` | Mua hàng nội bộ theo feature purchase. | không đổi |
| `apps/worker-api/src/routes/reports.js` | `apps/worker-api/src/routes/reports/index.js` | Báo cáo/import report theo feature reports. | không đổi |
| `apps/worker-api/src/routes/returns.js` | `apps/worker-api/src/routes/returns/index.js` | Hoàn/trả theo feature returns. | không đổi |
| `apps/worker-api/src/routes/reviews.js` | `apps/worker-api/src/routes/reviews/index.js` | Đánh giá theo feature reviews. | không đổi |
| `apps/worker-api/src/routes/shops.js` | `apps/worker-api/src/routes/shops/index.js` | Shop/API config theo feature shops. | không đổi |
| `apps/worker-api/src/routes/top-picks.js` | `apps/worker-api/src/routes/top-picks/index.js` | TopPicks theo feature riêng, vẫn được ADS gọi lại. | không đổi |
| `apps/worker-api/src/routes/video.js` | `apps/worker-api/src/routes/video/index.js` | Video API theo feature video. | không đổi |
| `apps/worker-api/src/routes/worker-chat-marketplace-route.js` | `apps/worker-api/src/routes/marketplace-chat/index.js` | Chat sàn entry theo feature marketplace-chat. | không đổi |

#### Worker core

| File cũ | File mới | Lý do | Public route |
|---|---|---|---|
| `apps/worker-api/src/core/ads-campaign-guard-core.js` | `apps/worker-api/src/core/ads/campaign-guard-core.js` | Guard thao tác ADS thuộc core ADS. | không đổi |
| `apps/worker-api/src/core/chat-ai-support-policy-core.js` | `apps/worker-api/src/core/chat/ai-support-policy-core.js` | Policy AI chat thuộc core chat. | không đổi |
| `apps/worker-api/src/core/chat-identity-core.js` | `apps/worker-api/src/core/chat/identity-core.js` | Định danh hội thoại thuộc core chat. | không đổi |
| `apps/worker-api/src/core/chat-order-context-core.js` | `apps/worker-api/src/core/chat/order-context-core.js` | Ngữ cảnh đơn hàng cho chat thuộc core chat. | không đổi |
| `apps/worker-api/src/core/chat-order-resolver-core.js` | `apps/worker-api/src/core/chat/order-resolver-core.js` | Resolver đơn hàng trong chat thuộc core chat. | không đổi |
| `apps/worker-api/src/core/chat-scan-policy-core.js` | `apps/worker-api/src/core/chat/scan-policy-core.js` | Policy quét chat thuộc core chat. | không đổi |
| `apps/worker-api/src/core/chat-transport-core.js` | `apps/worker-api/src/core/chat/transport-core.js` | API/browser transport chat thuộc core chat. | không đổi |
| `apps/worker-api/src/core/customer-risk-core.js` | `apps/worker-api/src/core/customer/risk-core.js` | Risk khách hàng thuộc core customer. | không đổi |
| `apps/worker-api/src/core/dashboard-summary-core.js` | `apps/worker-api/src/core/dashboard/summary-core.js` | Tổng hợp dashboard thuộc core dashboard. | không đổi |
| `apps/worker-api/src/core/inventory-stock-core.js` | `apps/worker-api/src/core/inventory/stock-core.js` | Tồn kho thuộc core inventory. | không đổi |
| `apps/worker-api/src/core/logistics-watch-core.js` | `apps/worker-api/src/core/logistics/watch-core.js` | Watch vận chuyển thuộc core logistics. | không đổi |
| `apps/worker-api/src/core/marketplace-push-core.js` | `apps/worker-api/src/core/marketplace/push-core.js` | Push marketplace thuộc core marketplace. | không đổi |
| `apps/worker-api/src/core/marketplace-push-subscriptions-core.js` | `apps/worker-api/src/core/marketplace/push-subscriptions-core.js` | Subscription push marketplace cùng core marketplace. | không đổi |
| `apps/worker-api/src/core/marketplace-shop-capability-core.js` | `apps/worker-api/src/core/marketplace/shop-capability-core.js` | Capability shop theo sàn thuộc core marketplace. | không đổi |
| `apps/worker-api/src/core/operation-cost-core.js` | `apps/worker-api/src/core/operations/cost-core.js` | Chi phí vận hành thuộc core operations. | không đổi |
| `apps/worker-api/src/core/order-analytics-finance-core.js` | `apps/worker-api/src/core/orders/analytics-finance-core.js` | Finance analytics của đơn thuộc core orders. | không đổi |
| `apps/worker-api/src/core/order-analytics-shared-core.js` | `apps/worker-api/src/core/orders/analytics-shared-core.js` | Shared analytics của đơn thuộc core orders. | không đổi |
| `apps/worker-api/src/core/order-fee-phase1-core.js` | `apps/worker-api/src/core/orders/fee-phase1-core.js` | Fee phase 1 thuộc core orders. | không đổi |
| `apps/worker-api/src/core/order-finance-core.js` | `apps/worker-api/src/core/orders/finance-core.js` | Tài chính đơn hàng thuộc core orders. | không đổi |
| `apps/worker-api/src/core/order-return-inference-core.js` | `apps/worker-api/src/core/orders/return-inference-core.js` | Suy luận hoàn/trả theo đơn thuộc core orders. | không đổi |
| `apps/worker-api/src/core/order-status-core.js` | `apps/worker-api/src/core/orders/status-core.js` | Chuẩn hóa trạng thái đơn thuộc core orders. | không đổi |
| `apps/worker-api/src/core/order-time-core.js` | `apps/worker-api/src/core/orders/time-core.js` | Chuẩn hóa thời gian đơn thuộc core orders. | không đổi |
| `apps/worker-api/src/core/order-transport-core.js` | `apps/worker-api/src/core/orders/transport-core.js` | Transport order sync thuộc core orders. | không đổi |
| `apps/worker-api/src/core/product-catalog-audit-core.js` | `apps/worker-api/src/core/products/catalog-audit-core.js` | Audit catalog thuộc core products. | không đổi |
| `apps/worker-api/src/core/product-catalog-core.js` | `apps/worker-api/src/core/products/catalog-core.js` | Catalog sản phẩm thuộc core products. | không đổi |
| `apps/worker-api/src/core/sku-identity-core.js` | `apps/worker-api/src/core/products/sku-identity-core.js` | Định danh SKU thuộc core products. | không đổi |
| `apps/worker-api/src/core/promotion-stock-price-rule-core.js` | `apps/worker-api/src/core/promotions/stock-price-rule-core.js` | Rule giá theo tồn kho thuộc core promotions. | không đổi |
| `apps/worker-api/src/core/promotion-tool-core.js` | `apps/worker-api/src/core/promotions/tool-core.js` | Core khuyến mãi/discount thuộc promotions. | không đổi |
| `apps/worker-api/src/core/return-reverse-core.js` | `apps/worker-api/src/core/returns/reverse-core.js` | Reverse return thuộc core returns. | không đổi |
| `apps/worker-api/src/core/review-core.js` | `apps/worker-api/src/core/reviews/core.js` | Review core thuộc reviews. | không đổi |
| `apps/worker-api/src/core/review-reply-actions-core.js` | `apps/worker-api/src/core/reviews/reply-actions-core.js` | Reply action review thuộc reviews. | không đổi |
| `apps/worker-api/src/core/review-workspace-core.js` | `apps/worker-api/src/core/reviews/workspace-core.js` | Workspace review thuộc reviews. | không đổi |
| `apps/worker-api/src/core/shop-display-core.js` | `apps/worker-api/src/core/shops/display-core.js` | Hiển thị shop thuộc core shops. | không đổi |
| `apps/worker-api/src/core/shopee-shop-profile-core.js` | `apps/worker-api/src/core/shops/shopee-profile-core.js` | Hồ sơ Shopee shop thuộc core shops. | không đổi |
| `apps/worker-api/src/core/shopee-video-auth-core.js` | `apps/worker-api/src/core/shops/shopee-video-auth-core.js` | Auth Shopee video gắn với shop. | không đổi |
| `apps/worker-api/src/core/video-analytics-core.js` | `apps/worker-api/src/core/video/analytics-core.js` | Analytics video thuộc core video. | không đổi |

#### Frontend JS

| File cũ | File mới | Lý do | Public route |
|---|---|---|---|
| `apps/fe/js/admin-users.js` | `apps/fe/js/admin/admin-users.js` | JS quản trị user thuộc feature admin. | không đổi |
| `apps/fe/js/auth-guard.js` | `apps/fe/js/auth/auth-guard.js` | Guard đăng nhập thuộc feature auth. | không đổi |
| `apps/fe/js/login.js` | `apps/fe/js/auth/login.js` | Trang login thuộc feature auth. | không đổi |
| `apps/fe/js/import-orders.js` | `apps/fe/js/orders/import-orders.js` | Import đơn thuộc feature orders. | không đổi |
| `apps/fe/js/oms-api.js` | `apps/fe/js/oms-dashboard/oms-api.js` | API client OMS thuộc OMS dashboard. | không đổi |
| `apps/fe/js/oms-main.js` | `apps/fe/js/oms-dashboard/oms-main.js` | Entry OMS dashboard thuộc feature OMS. | không đổi |
| `apps/fe/js/parser.js` | `apps/fe/js/parser/index.js` | Parser import đưa vào feature parser. | không đổi |
| `apps/fe/js/report-bot.js` | `apps/fe/js/reports/report-bot.js` | Report bot thuộc feature reports. | không đổi |
| `apps/fe/js/report-history.js` | `apps/fe/js/reports/report-history.js` | Lịch sử report thuộc feature reports. | không đổi |
| `apps/fe/js/report-upload.js` | `apps/fe/js/reports/report-upload.js` | Upload report thuộc feature reports. | không đổi |
| `apps/fe/js/reviews.js` | `apps/fe/js/reviews/reviews.js` | Review frontend thuộc feature reviews. | không đổi |
| `apps/fe/js/shopee-review.js` | `apps/fe/js/reviews/shopee-review.js` | Shopee review thuộc feature reviews. | không đổi |
| `apps/fe/js/video-dashboard.js` | `apps/fe/js/video/video-dashboard.js` | Video dashboard thuộc feature video. | không đổi |

#### Frontend CSS

| File cũ | File mới | Lý do | Public route |
|---|---|---|---|
| `apps/fe/css/admin.css` | `apps/fe/css/admin/admin.css` | CSS admin thuộc feature admin. | không đổi |
| `apps/fe/css/admin-products-page.css` | `apps/fe/css/admin/admin-products-page.css` | CSS quản lý sản phẩm thuộc admin. | không đổi |
| `apps/fe/css/admin-purchase.css` | `apps/fe/css/admin/admin-purchase.css` | CSS mua hàng admin thuộc admin. | không đổi |
| `apps/fe/css/ads-page.css` | `apps/fe/css/ads/ads-page.css` | CSS ADS thuộc feature ads. | không đổi |
| `apps/fe/css/auth.css` | `apps/fe/css/auth/auth.css` | CSS đăng nhập thuộc auth. | không đổi |
| `apps/fe/css/cctv-packing.css` | `apps/fe/css/cctv-packing/cctv-packing.css` | CSS CCTV/packing thuộc feature riêng. | không đổi |
| `apps/fe/css/dashboard.css` | `apps/fe/css/dashboard/dashboard.css` | CSS dashboard thuộc feature dashboard. | không đổi |
| `apps/fe/css/import-orders.css` | `apps/fe/css/orders/import-orders.css` | CSS import đơn thuộc orders. | không đổi |
| `apps/fe/css/oms-dashboard.css` | `apps/fe/css/oms-dashboard/oms-dashboard.css` | CSS OMS dashboard thuộc OMS. | không đổi |
| `apps/fe/css/oms-dashboard-inline-a.css` | `apps/fe/css/oms-dashboard/oms-dashboard-inline-a.css` | CSS tách từ OMS dashboard, giữ cùng feature. | không đổi |
| `apps/fe/css/oms-dashboard-inline-b.css` | `apps/fe/css/oms-dashboard/oms-dashboard-inline-b.css` | CSS tách từ OMS dashboard, giữ cùng feature. | không đổi |
| `apps/fe/css/product-detail.css` | `apps/fe/css/products/product-detail.css` | CSS chi tiết sản phẩm thuộc products. | không đổi |
| `apps/fe/css/report-upload.css` | `apps/fe/css/reports/report-upload.css` | CSS upload report thuộc reports. | không đổi |
| `apps/fe/css/shopee-review.css` | `apps/fe/css/reviews/shopee-review.css` | CSS Shopee review thuộc reviews. | không đổi |
| `apps/fe/css/sku.css` | `apps/fe/css/sku/sku.css` | CSS SKU page thuộc feature SKU. | không đổi |
| `apps/fe/css/video-dashboard.css` | `apps/fe/css/video/video-dashboard.css` | CSS video dashboard thuộc video. | không đổi |
| `apps/fe/css/video-dashboard/base-shell.css` | `apps/fe/css/video/video-dashboard/base-shell.css` | CSS chunk của video dashboard đi cùng feature video. | không đổi |
| `apps/fe/css/video-dashboard/cards-search.css` | `apps/fe/css/video/video-dashboard/cards-search.css` | CSS chunk của video dashboard đi cùng feature video. | không đổi |
| `apps/fe/css/video-dashboard/library-management.css` | `apps/fe/css/video/video-dashboard/library-management.css` | CSS chunk của video dashboard đi cùng feature video. | không đổi |
| `apps/fe/css/video-dashboard/analysis-upload.css` | `apps/fe/css/video/video-dashboard/analysis-upload.css` | CSS chunk của video dashboard đi cùng feature video. | không đổi |

#### File giữ nguyên vì là entrypoint/aggregator

- Không giữ file `.js`/`.css` trực tiếp ở root của `routes`, `core`, `apps/fe/js`, `apps/fe/css`.
- Các aggregator còn lại nằm trong folder tính năng, ví dụ `routes/api/index.js`, `routes/ads/index.js`, `routes/orders/index.js`, `routes/products/index.js`, `routes/discounts/index.js`, `routes/marketplace-chat/index.js`. Lý do: router production đang import entry theo feature, giữ URL cũ nhưng source dễ grep.
- `apps/worker-api/src/index.js` và `apps/worker-api/src/worker-router/primary-routes.js` giữ nguyên ngoài `routes` vì là Worker entry/router tổng.

#### TODO phase 2: file sát 28-30KB

Các file dưới đây đã dưới 30KB sau refactor nhưng cần tách tiếp trước khi thêm logic mới:

- `apps/fe/js/modules/oms-api-advanced.js` 29.9KB.
- `apps/worker-api/src/routes/api-sync/shopee/returns/actions.js` 29.9KB.
- `apps/fe/js/admin/purchase-manager.js` 29.8KB.
- `apps/worker-api/src/routes/api-sync/ads/shopee/campaign-actions.js` 29.7KB.
- `apps/worker-api/src/routes/marketplace/index.js` 29.3KB.
- `apps/fe/js/oms-dashboard/oms-main.js` 29.2KB.
- `apps/worker-api/src/index.js` 29.1KB.
- `apps/fe/js/modules/oms-render.js` 29.1KB.
- `apps/worker-api/src/core/ads/campaign-guard-core.js` 29.3KB.
- `apps/worker-api/src/core/products/catalog-core.js` 28.9KB.
- `apps/fe/js/modules/oms-actions.js` 28.6KB.
- `apps/worker-api/src/routes/products/cost-variations-handler.js` 28.3KB.
- `apps/worker-api/src/routes/labels/index.js` 28.0KB.

#### Needs review

- Không có file root nào còn cần phân loại thủ công trong 4 thư mục mục tiêu.
- Các thư mục con cũ như `routes/api-sync`, `routes/api-modules`, `routes/worker-chat-marketplace`, `apps/fe/js/modules`, `apps/fe/js/dashboard` vẫn được giữ vì đã là cấu trúc module con đang chạy production, không xóa thư mục con hiện có.
---

## 6. Nguồn đã gộp: `archive/sql-optimization-report.md`

### SQL Optimization Report

#### Phạm vi

Đợt này tối ưu các query đang ảnh hưởng trực tiếp đến shop API, kéo đơn, realtime/polling, OMS, chat, ADS, review, return, product/SKU và video. Migration an toàn nằm tại `docs/migrations/001_refactor_api_sync_realtime_indexes.sql`.

#### Query chính đã tối ưu

- `orders_v2` lọc theo `platform`, `shop`, `order_date`, `oms_status`, `shipping_status` cho OMS, dashboard và batch sync.
- `order_items` join theo `order_id` và tra SKU.
- `shops` tra shop API theo `platform`, `shop_name`, `api_shop_id`, `api_user_id`.
- `marketplace_webhook_events` đọc realtime theo `platform`, `shop`, `order_id`, `event_code`, `processed_at`.
- `marketplace_push_sync_queue` lấy job theo `status`, `run_after` và đối chiếu theo `platform`, `shop`, `order_id`.
- Chat, ADS, review, returns, product/SKU, discounts/promotions/vouchers và video được thêm index theo các filter đang dùng nhiều nhất.

#### Index đã thêm

Migration chỉ dùng `CREATE INDEX IF NOT EXISTS`, không drop/copy dữ liệu. Các index lớn nhất có thể tăng dung lượng là nhóm `orders_v2`, `order_items`, `marketplace_chat_messages`, `marketplace_ads_campaign_snapshots`, `marketplace_product_reviews`, `marketplace_video_library` vì đây là các bảng có khả năng tăng dòng theo thời gian.

Không tạo index riêng cho `orders_v2(order_id)` và `marketplace_push_sync_queue(queue_key)` vì schema đã có unique/primary key tương ứng.

#### Ghi chú an toàn

- Không có `DROP TABLE`, `DROP COLUMN`, rename table hoặc `CREATE TABLE AS SELECT`.
- Không tạo bảng duplicate dữ liệu đơn/sản phẩm/review/chat/ads/video.
- Các cột diagnostic mới của `shops` được code thêm bằng guard runtime để tránh migration lỗi khi cột đã tồn tại. Migration hiện chỉ thêm index trên cột đã có trong schema dump.
- Đã chạy migration trên production D1 remote bằng `npx wrangler d1 execute huyvan-analytics-db --remote --file=..\..\docs\migrations\001_refactor_api_sync_realtime_indexes.sql`.
- Kết quả D1 remote: xử lý `47` query, thời gian `1204.05ms`, đọc `253644` dòng, ghi `125704` dòng, dung lượng DB sau migrate `212.19MB`, bookmark `00000b7f-0000013a-0000506b-5969d9fb66d304ea730cded30757b3ed`.
- Phần dung lượng tăng đến từ index, không đến từ copy dữ liệu. Nhóm tăng đáng kể nhất dự kiến là `orders_v2`, `order_items`, webhook/push queue, chat messages, ADS snapshots, reviews, returns, product variations và video queue/library.
- Đã chạy lệnh `EXPLAIN QUERY PLAN` trên production D1 cho 3 query ưu tiên bên dưới. Wrangler chỉ trả thống kê tổng hợp `Processed 3 queries` và không in chi tiết từng dòng plan trong output, nên report chưa ghi được plan text cụ thể.

#### Query đã chạy EXPLAIN sau migrate

```sql
EXPLAIN QUERY PLAN
SELECT order_id FROM orders_v2
WHERE platform = 'shopee' AND shop = ? AND order_date >= ?
ORDER BY order_date DESC LIMIT 100;

EXPLAIN QUERY PLAN
SELECT order_id FROM orders_v2
WHERE platform = 'shopee' AND shop = ? AND oms_status = ?
ORDER BY oms_updated_at DESC LIMIT 100;

EXPLAIN QUERY PLAN
SELECT * FROM marketplace_push_sync_queue
WHERE status = 'queued' AND run_after <= datetime('now')
ORDER BY priority ASC, run_after ASC LIMIT 10;
```
Đã canonicalize shop Shopee 166563639 về chihuy2309.
Đã chặn tạo lại shop tạm dạng Shopee <api_shop_id>.
Đã tối ưu filter ngày cho orders_v2, order_finance_core, order_analytics_shared_core.
Đã thêm index idx_order_analytics_platform_shop_order_date.
EXPLAIN xác nhận order_analytics dùng index platform/shop/order_date.
---

## 7. Nguồn đã gộp: `file-structure-kb-2026-05-13-promotion-chat-video.txt`

ShopHuyVan - File structure + KB liên quan đợt Promotion / Chat / Video 2026-05-13
Ngưỡng kiểm: mỗi file code liên quan phải dưới 30KB.

KB	Path
20.2	apps/fe/css/ads-page.css
0.6	apps/fe/css/dashboard.css
1.1	apps/fe/css/dashboard/chat-standalone-page.css
0.8	apps/fe/js/dashboard/ads.js
22.1	apps/fe/js/dashboard/ads/ads-campaign-modals.js
21.8	apps/fe/js/dashboard/ads/ads-dashboard-render.js
5.7	apps/fe/js/dashboard/ads/ads-dashboard-sync-init.js
20.2	apps/fe/js/dashboard/ads/ads-discount-actions.js
12.0	apps/fe/js/dashboard/ads/ads-discount-cards.js
16.2	apps/fe/js/dashboard/ads/ads-guard-core.js
5.0	apps/fe/js/dashboard/ads/ads-page-controls.js
27.6	apps/fe/js/dashboard/ads/ads-promotion-browser-detail.js
24.3	apps/fe/js/dashboard/ads/ads-promotion-core.js
12.9	apps/fe/js/dashboard/ads/ads-promotion-queue-guard.js
7.9	apps/fe/js/dashboard/ads/ads-state-nav-utils.js
13.7	apps/fe/js/dashboard/ads/ads-top-picks.js
0.4	apps/fe/js/dashboard/chat-marketplace-page.js
2.2	apps/fe/js/dashboard/fe-chat-marketplace-loader.js
13.6	apps/fe/js/dashboard/fe-chat-marketplace/fe-chat-context-media-guard-send.js
14.3	apps/fe/js/dashboard/fe-chat-marketplace/fe-chat-context-tab-product-advisory-status.js
17.8	apps/fe/js/dashboard/fe-chat-marketplace/fe-chat-conversation-thread-render.js
19.1	apps/fe/js/dashboard/fe-chat-marketplace/fe-chat-conversations-sync-actions.js
17.6	apps/fe/js/dashboard/fe-chat-marketplace/fe-chat-filters-automation-settings.js
14.2	apps/fe/js/dashboard/fe-chat-marketplace/fe-chat-foundation-state-utils.js
13.4	apps/fe/js/dashboard/fe-chat-marketplace/fe-chat-knowledge-order-sync-base.js
22.1	apps/fe/js/dashboard/fe-chat-marketplace/fe-chat-message-media-fetch-automation-send.js
12.9	apps/fe/js/dashboard/fe-chat-marketplace/fe-chat-notification-settings-data.js
18.6	apps/fe/js/dashboard/fe-chat-marketplace/fe-chat-order-product-actions.js
22.1	apps/fe/js/dashboard/fe-chat-marketplace/fe-chat-order-product-context-panels.js
25.9	apps/fe/js/dashboard/fe-chat-marketplace/fe-chat-product-advisory-editor.js
26.5	apps/fe/js/dashboard/fe-chat-marketplace/fe-chat-product-catalog-modal.js
7.5	apps/fe/js/dashboard/fe-chat-marketplace/fe-chat-realtime-bootstrap.js
22.9	apps/fe/js/dashboard/fe-chat-marketplace/fe-chat-settings-api-knowledge-panels.js
8.3	apps/fe/js/dashboard/fe-chat-marketplace/fe-chat-settings-quick-replies.js
16.2	apps/fe/js/dashboard/fe-chat-marketplace/fe-chat-shop-capability-settings.js
18.5	apps/fe/js/dashboard/fe-chat-marketplace/fe-chat-voucher-rule-setup-panels.js
1.3	apps/fe/js/video-dashboard.js
16.3	apps/fe/js/video/dashboard/catalog-actions.js
18.4	apps/fe/js/video/dashboard/detail-upload-helpers.js
15.4	apps/fe/js/video/dashboard/foundation-utils.js
27.6	apps/fe/js/video/dashboard/multi-shop-render.js
20.2	apps/fe/js/video/dashboard/multi-shop-state.js
22.3	apps/fe/js/video/dashboard/overview-library-render.js
15.2	apps/fe/js/video/dashboard/packing-events-init.js
24.9	apps/fe/js/video/dashboard/queue-browser-actions.js
24.8	apps/fe/js/video/dashboard/shop-lazada-panel.js
19.2	apps/fe/js/video/dashboard/upload-form.js
26.7	apps/fe/pages/ads.html
8.6	apps/fe/pages/chat-marketplace.html
17.1	apps/fe/pages/dashboard_video.html
22.6	apps/worker-api/src/core/promotion-tool-core.js
19.0	apps/worker-api/src/core/video/analytics-read-core.js
17.6	apps/worker-api/src/core/video/analytics-schema-core.js
4.6	apps/worker-api/src/routes/discounts.js
12.9	apps/worker-api/src/routes/discounts/common/foundation.js
6.7	apps/worker-api/src/routes/discounts/common/promotion-browser.js
4.0	apps/worker-api/src/routes/discounts/common/promotion-cache-batch.js
14.3	apps/worker-api/src/routes/discounts/common/promotion-program-core.js
22.2	apps/worker-api/src/routes/discounts/common/promotion-queue.js
17.6	apps/worker-api/src/routes/discounts/common/promotion-sku-detail.js
19.6	apps/worker-api/src/routes/discounts/common/route-handler.js
9.3	apps/worker-api/src/routes/discounts/common/tables.js
12.3	apps/worker-api/src/routes/discounts/lazada/promotions/sync-programs.js
13.6	apps/worker-api/src/routes/discounts/lazada/vouchers/sync.js
4.9	apps/worker-api/src/routes/discounts/shopee/discounts/actions.js
16.6	apps/worker-api/src/routes/discounts/shopee/discounts/analysis.js
16.5	apps/worker-api/src/routes/discounts/shopee/discounts/sync.js
4.2	apps/worker-api/src/routes/discounts/shopee/promotions/actions.js
15.2	apps/worker-api/src/routes/discounts/shopee/promotions/sync-programs.js
14.3	apps/worker-api/src/routes/discounts/shopee/vouchers/sync.js
27.0	apps/worker-api/src/routes/video/read-handlers.js
1.1	apps/worker-api/src/routes/worker-chat-marketplace-route.js
15.4	apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-ai-auto-reply.js
16.6	apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-ai-draft.js
14.7	apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-api-sync-webpush.js
16.5	apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-cleanup-automation.js
15.7	apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-context-messages-panel.js
19.0	apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-context-panel.js
13.2	apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-display-card-enrich.js
15.6	apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-display-conversation-enrich.js
3.0	apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-globals.js
15.1	apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-guard-policy.js
15.7	apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-identity-api-conversation.js
16.9	apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-identity-save-message.js
1.7	apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-index.js
13.8	apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-knowledge-replies.js
15.8	apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-lazada-automation-api.js
14.5	apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-lazada-im-sync-send.js
14.6	apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-message-automation-normalize.js
15.4	apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-message-media-normalize.js
10.9	apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-notifications-router.js
12.2	apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-notify-webhook.js
13.5	apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-order-product-base.js
16.7	apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-order-resolve-seed.js
15.5	apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-product-advisories.js
15.5	apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-product-knowledge-normalize.js
4.0	apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-product-knowledge-query.js
14.1	apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-products-shops-read.js
15.2	apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-send-parse-media-store.js
19.4	apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-send-reply-dispatch.js
7.4	apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-settings-schema.js
13.4	apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-shopee-api-client.js
16.4	apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-shopee-permission-product-card.js
16.6	apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-shopee-send-official.js
13.0	apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-shopee-sync-canonical.js
15.8	apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-tables-settings.js
8.9	apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-utils-gemini.js
15.8	apps/worker-api/src/routes/worker-chat-marketplace/worker-chat-webhook-record-list.js
105.0	docs/features/marketplace-api.md
423.5	docs/features/marketplace-api.md

File code vượt 30KB trong phạm vi liên quan: Không có
Ghi chú: 2 file docs checklist/progress là tài liệu theo dõi dài hạn nên không tính vào guard code 30KB.
