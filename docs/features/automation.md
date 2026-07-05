# Automation

## 1. Canonical Scope

Automation owner nam ngoai repo:

- Code: `E:\shophuyvan-python-automation\oms_python`
- Profiles: `E:\shophuyvan-python-automation\profiles\browser`
- Runtime artifacts: `E:\shophuyvan-runtime`

Repo nay chi giu:

- API/worker hook de tao job
- docs routing
- UI doc cho operator lane

## 2. Safety Rules

- Chrome automation phai visible/headful.
- Khong dung `--headless`, khong minimized.
- Khong `taskkill chrome.exe` toan cuc.
- Khong dung profile `E:\codex-chrome-profiles\shophuyvan-test` cho automation.
- Runtime artifact, screenshot, backup, log phai nam ngoai repo analytics.

## 3. Canonical Action Owners

| Action | Owner lane |
|---|---|
| `pull_orders` | Python automation / shop-specific runner |
| `refresh_status` | Python automation / shop-specific runner |
| `sync_detail` | Python automation Seller Center fallback |
| `sync_finance` | Python automation / TikTok or report lane |
| `retry_label` | Python automation read-only label retry lane |
| `legacy_report` | Python automation report download lane |
| chat browser-helper push | Chat Worker `/api/chat/browser-helper/*` + local helper |

Rule 2026-07-03: `refresh_status` / `status_only` chi duoc ghi status/tracking vao Order Core. Khong tu queue `sync_detail`, `sync_finance`, hoac `retry_label`; cac action do phai chay bang job rieng de khong lam hang doi nhieu `queued` va khong bao sai `orders_created`. Worker production da ap dung tu version `e66efc2c-165b-421f-bf0d-382cc1d5ccf7`.

## 4. Current Report Lane

- API shop report lane van la browser/automation lane, khong duoc doi sang API fallback chi vi co token.
- Report Upload UI bulk delete 2026-07-05: `deleteAllJobs()` must not click child `deleteJob(id)` buttons because each child action opens its own confirm modal. The UI must collect visible job IDs once, confirm once, call existing `DELETE /api/jobs/:id` per visible ID, then reload `/api/jobs?mode=monitor`. Scope is visible monitor list deletion only; no marketplace action, no automation runner action, and no Seller Center fallback.
- Lazada report fix 2026-07-05: `LazadaEngine` phai return result tu cac task report (`doanh_thu`, `hoa_don`, `don_hang`, `don_hang_ngay`) de job recorder khong ghi `NoneType`/`parsed=0` sau khi browser da tai/import that.
- Lazada report guard 2026-07-05: `_wait_and_download()` khong duoc silent success khi khong co file hoac parse rong. Timeout nut download phai raise `lazada_export_download_timeout`; parse rong phai raise `lazada_export_empty_or_parse_failed`; upload loi phai raise `lazada_upload_failed`; import Worker loi phai raise theo HTTP/API response.
- Lazada report parser 2026-07-05: file don hang phai parse status/tracking/carrier/items, gom cac field `trackingCode`, `cdTrackingCode`, `trackingCodeFM`, `shippingProvider`, `cdShippingProvider`, `shippingProviderFM`; duplicate order row phai backfill tracking/carrier neu row dau thieu.
- Verified Lazada monthly report 2026-07-05: job `24281` shop `kinhdoanhonlinegiasoc@gmail.com` month `06/2026` completed, file `E:\Doanh Thu Sàn TMDT 2026\NGHIÊM CHÍ HUY\lazada\Tháng 06 2026\lazada_kinhdoanhonlinegiasoc@gmail.com_donhang_202606.xlsx`, parsed/imported `76 orders / 123 items`, `72` orders co tracking, `core_readback_ok=true`, `orders_updated=76`, `uploaded=true`, `api_request_id=import-orders-v2-1783262311206-kjuspx`, sample Core readback order `530108743551421`.
- Lazada report note 2026-07-05: job `24280` da tai/import file truoc khi engine return fix nhung recorder ghi ket qua sai; job `24281` la verification sau fix recorder. Whole-month Core readback co `78` Lazada June rows vi Core da co them API-source rows, con monthly report file import trong job `24281` la `76` rows.
- Shopee report fix 2026-07-05: Seller Center URL `https://banhang.shopee.vn/?is_from_login=true` la trang da login, khong duoc match substring `"login"` tren query string de gan `runner_requires_login`. Auth check phai chi dua vao host/path login that (`accounts.*`, `/login`, `/signin`).
- Shopee report import 2026-07-05: report don hang lon phai import `/api/import-orders-v2` theo chunk 50 order, match item theo `order_id`, giu `skip_inventory=true`, `suppress_push=true`, `skip_label_backfill=true`; khong gui mot request cuc lon neu co hang tram order/item.
- Runner result rule 2026-07-05: `pull_orders` neu quet that nhung khong co don moi (`no_orders_found` hoac `no_eligible_orders`) phai ghi `completed_no_change`, khong ghi `failed`. Day la ket qua hop le cua bot, khong phai captcha/logout/runner crash.
- Verified Shopee report runtime 2026-07-05: job `24215` `chihuy1984` completed `426 orders / 457 items`, `core_readback_ok=true`, `error_count=0`; job `24216` `chihuy2309` completed `264 orders / 357 items`, `core_readback_ok=true`, `error_count=0`; job `24218` `phambich2312` completed `199 orders / 229 items`.
- Verified queued runner 2026-07-05: job `24225` TikTok `0909128999` completed `12 orders / 14 items`, `core_readback_ok=true`; job `24226` Shopee `khogiadungcona` rerun completed as `completed_no_change`, `core_readback_ok=true`, vi khong co don moi trong tab cho lay hang.
- Open Shopee report issue 2026-07-05: job `24217` `khogiadungcona` failed do Shopee revenue password verification screen, khong phai captcha/logout. Can operator xac minh mat khau tren profile report roi rerun.
- Operational TikTok `pull_orders` 2026-07-04: if a job has an explicit `from_date/to_date`, dispatch to the TikTok date export flow, not the card-scrape "new only" tab flow. The runner must verify Seller Center route/chip count, parse the downloaded file, then filter/guard parsed orders by requested date range before importing to Order Core. Production proof: job `23911` for shop `0909128999`, date `2026-07-04`, parsed/imported `3 orders / 3 items`, `core_readback_ok=true`.
- Operational TikTok `sync_finance` 2026-07-04: narrow auto-created finance job `23912` for the 3 new July 4 orders completed with `orders_scanned=3`, `orders_updated=3`, `core_readback_ok=true`. Finance source must stay `tiktok_seller_center_finance_transaction`; Order Analytics row hydration must read Finance Core taxonomy before showing finance status.
- TikTok customer PII 2026-07-04: do not click reveal icons or parse/write buyer name, phone, or shipping address from TikTok Seller Center. TikTok has locked these fields; `sync_detail` must log `customer_pii_skipped` / `platform_locked` and continue with items, status, tracking, and finance evidence. Do not treat missing TikTok customer PII as a retry/error. Main Worker version `6f602cb7-e248-473a-8aca-37ae2ebd1928` also blanks old TikTok buyer/customer PII in `/api/orders` read-model without deleting historical DB values.
- TikTok operational CDP guard 2026-07-04: connect to port `9331` with a bounded 15s timeout; on attach failure, close only browser PIDs recorded for `E:\shophuyvan-python-automation\profiles\browser\shophuyvan-runner-tiktok`. Do not kill global Chrome.
- `pull_orders` card-scrape mode is only for "new only" operational tabs when no explicit date export is requested. TikTok/Shopee no-API lanes must pass `pull_mode=new_only` so they do not scan old completed/canceled tabs as new orders.
- TikTok `0909128999` report lane uses dedicated profile `E:\shophuyvan-python-automation\profiles\browser\shophuyvan-report-tiktok-0909128999` on port `9341`; it must not share the operational `shophuyvan-runner-tiktok` profile.
- TikTok order reports are monthly-only: one full-month date range and one downloaded order file per month. Do not split or download weekly files.
- Before export, the runner must verify the date route/chip and expected order count. After download, the parsed file count must match the filtered month before any Order Core import.
- TikTok monthly export history rule 2026-07-05: the Download button must be inside the same export row/container as the new export timestamp. Never click the first/global Download button in the popup, because it may belong to an older daily/month file.
- TikTok monthly import rule 2026-07-05: import starts at 40-order chunks, but if Worker/import returns retryable limit markers such as Cloudflare `1102`, timeout, CPU exceeded, or payload too large, split that chunk recursively and continue. Do not fail the whole monthly job after partial successful chunks.
- Verified TikTok monthly report 2026-07-05: job `24252` shop `0909128999` month `06/2026` used report profile `shophuyvan-report-tiktok-0909128999`, `headless=false`, Seller Center filter/readback `406` orders, parsed file `406 orders / 421 items`, production Core readback `total=406` for `2026-06-01..2026-06-30`, final `core_readback_ok=true`, `error_count=0`.
- TikTok Seller Center may return `.xlsx` or UTF-8 BOM `.csv`; both formats use the same canonical order parser and must produce equivalent `{orders, items}` output.
- Verified production evidence: job `23765` (`2026-03`) completed with `603 orders / 638 items`, `16` import batches, and Order Core readback `orders_scanned=603`, status/tracking/items all parsed, `error_count=0`. Job `23764` (`2026-02`) completed with `335 orders / 350 items`.
- Latest facts con hieu luc:
  - Shopee `chihuy1984` report import `05/2026` da verify live.
  - `chihuy1984`, `chihuy2309`, `phambich2312` dang dung named-folder profile dung va da verify lai truc tiep ngay `2026-07-04`: ca ba o trang `https://banhang.shopee.vn/`, DOM hien dung ten shop, khong co form dang nhap; `ShopeeAuth.check_and_login()` tra `true` cho ca ba. Khong duoc gan `runner_requires_login` neu chua co URL/form dang nhap that.
  - Cac loi report Shopee da thay trong log la loi chon ky/ngay hoac file lich su sai ky, khong phai logout profile.
  - Lazada report job `20897` da `completed` sau khi sua date picker; parse/import `74` orders, `118` items.

## 5. Helper Lanes

- Shopee fallback shop `khogiadungcona`: Seller Center/browser helper.
- TikTok `0909128999`: browser helper/manual.
- Zalo local helper canonical: `127.0.0.1:8794` + ZCA sidecar, day lich su/tin da gui vao Chat Worker theo lane `local helper / ZCA sidecar -> Chat Worker`.
- Source helper Zalo van nam o `E:\tool zalo`, nhung runtime canonical da chot ve `E:\shophuyvan-runtime\automation\zalo-local-helper`. Moi `data/`, `logs/`, `qr`, `session`, `store`, `cache` cua helper/ZCA sidecar phai ghi o runtime root nay; `E:\tool zalo\data` chi con la legacy seed de migrate, khong duoc tiep tuc coi la runtime root.
- Zalo attach profiles/runtime `9241/9242` da retire: khong con script `start-zalo-browser*.bat`, khong con profile `Zalo_*` trong `profiles/browser`, va khong con runtime `E:\tool zalo\data\browser-slot*`.
- Helper `E:\tool zalo\src\services\zaloAutomation.js` da hard-disable lane attach cu; neu caller legacy co goi `start()` se nhan `410/zalo_attach_lane_retired` thay vi duoc mo lai browser-slot.
- Helper `E:\tool zalo\server.js` gio tra account canonical theo sidecar (`session=zca-sidecar`, `transport.provider=zca_sidecar`), `GET /api/accounts/:id/automation/status` doc watchdog state, va `POST /api/accounts/:id/automation/start`/`GET /api/accounts/:id/automation/qr` tra lane retired ro rang.
- Helper ZCA login 2026-07-03: `E:\tool zalo\src\services\zcaLoginManager.js` tao QR dang nhap qua `scripts/zalo-zca-pilot.mjs --login --force-qr`; server expose `POST /api/zalo-zca/login` va `GET /api/zalo-zca/login/status`. UI chi hien QR/status, khong luu cookie/session trong repo.
- Helper runtime toggle 2026-07-04: `PATCH http://127.0.0.1:8794/api/zalo-helper/runtime` la control UI cho `Bat/Tat Zalo helper`. `enabled=false` pause scheduler va dung dung PID sidecar ZCA account; `enabled=true` resume scheduler, giu `startOnBoot=true`, dam bao watchdog ZCA dang chay. Khong tat `server.js` de UI con bat lai duoc, khong `taskkill chrome.exe`.
- Launcher local `start-zalo-all.ps1`, `start-zalo-tool.bat`, `start-zalo-zca-*.bat`, va `scripts/start-zca-watchdog.ps1` phai set/ton trong voi `ZALO_HELPER_RUNTIME_ROOT=E:\shophuyvan-runtime\automation\zalo-local-helper` de khong xuat log moi vao root `E:\tool zalo`.
- Cleanup 2026-07-04: helper social local cu da retire khoi source/profile/startup va duoc archive tai `E:\shophuyvan-runtime\archives\legacy-whatsapp-20260704`; port `8796` khong listen. Khong co automation caller trong `E:\shophuyvan-python-automation`; Zalo port `8794` van la owner duy nhat.
- `POST /api/accounts/:id/automation/sync` va `POST /api/shophuyvan-chat/sync-history` da bo scrape browser-slot; neu co cache helper local thi day lai vao Chat Worker, khong mo lai lane CDP `9241/9242`.
- `POST /api/accounts` va `DELETE /api/accounts/:id` da tra `410/zalo_sidecar_account_managed_by_watchdog`; helper local khong con cho tao/xoa stub account ngoai watchdog-config.
- `E:\tool zalo\src\services\transport.js` da khoa direct-send cho sidecar: `POST /api/accounts/:id/conversations/:id/messages` tra `409/zalo_direct_send_retired`, helper local khong con fake `ok=true` cho lane khong duoc gui.

## 6. Open Items

- Run follow-up `sync_detail` for the new TikTok July 4 orders only when needed; do not let queued detail/finance jobs run as a broad unbounded batch. Finance job `23912` has already completed and production Order Analytics readback is clean. TikTok `sync_detail` must skip customer PII because TikTok locks buyer name/phone/address.
- Tiep tuc chay va verify report theo thang cho 3 profile Shopee; neu fail phai phan loai dung loi chon ky/ngay, file sai ky, OTP/mat khau xac minh, hay login route that.
- Tiep tuc verify report-upload production sau khi deploy UI moi.
- Khong dua runtime backup/debug quay lai repo.
