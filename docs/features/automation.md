# Automation

Cap nhat: `2026-08-13`

## 1. Canonical Scope

Automation owner nam ngoai repo:

- Code: `E:\ShopHuyVan\python-automation\oms_python`
- Profiles: `E:\ShopHuyVan\python-automation\profiles\browser`
- Runtime artifacts: `E:\ShopHuyVan\runtime`

Repo nay chi giu:

- API/worker hook de tao job
- docs routing
- UI doc cho operator lane

## 2. Safety Rules

- Chrome automation phai visible/headful; khong dung `--headless`, khong minimized.
- Khong `taskkill chrome.exe` toan cuc.
- Khong dung profile `E:\codex-chrome-profiles\shophuyvan-test` cho automation.
- Runtime artifact, screenshot, backup, log phai nam o `E:\ShopHuyVan\runtime`; khong dua vao repo analytics.
- Close chi PIDs da ghi vao lock/status cua runner do; khong tat browser khac.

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

Rule: `refresh_status` / `status_only` chi ghi status/tracking vao Order Core. Khong tu queue `sync_detail`, `sync_finance`, hoac `retry_label`; cac action do phai chay bang job rieng.

Rule: `pull_orders` card-scrape mode chi danh cho "new only" operational tabs khi khong co explicit date export. TikTok/Shopee no-API lanes phai pass `pull_mode=new_only`.

Rule: `pull_orders` quet that nhung khong co don moi phai ghi `completed_no_change`, khong ghi `failed`.

## 4. Report Lane Rules

- API shop report lane la browser/automation lane; khong doi sang API fallback chi vi co token.
- Report upload bulk delete: collect visible job IDs, confirm mot lan, goi `DELETE /api/jobs/:id` per visible ID, reload monitor. Khong click child button rieng le.

### Lazada report

- `LazadaEngine` phai return result tu cac task report de job recorder khong ghi `NoneType`/`parsed=0`.
- `_wait_and_download()` khong duoc silent success khi khong co file hoac parse rong. Timeout download raise `lazada_export_download_timeout`; parse rong raise `lazada_export_empty_or_parse_failed`.
- File don hang phai parse status/tracking/carrier/items: `trackingCode`, `cdTrackingCode`, `trackingCodeFM`, `shippingProvider`, `cdShippingProvider`, `shippingProviderFM`; duplicate row phai backfill tracking/carrier neu row dau thieu.
- Lazada invoice runner: capture signed `window.open` PDF URL, download qua browser context co auth, khong bao `missing_report_file` truoc khi download that.

### Shopee report

- Auth check chi dua vao host/path login that (`accounts.*`, `/login`, `/signin`); khong match substring `"login"` trong query string de gan `runner_requires_login`.
- Don hang lon phai import `/api/import-orders-v2` theo chunk `50` order, `skip_inventory=true`, `suppress_push=true`, `skip_label_backfill=true`.
- Profile `chihuy1984`, `chihuy2309`, `phambich2312` dung named-folder profile; auth check tra `true`. Loi report la loi chon ky/ngay hoac file lich su sai ky, khong phai logout.
- Profile `khogiadungcona`: can operator xac minh mat khau report truoc khi rerun.
- Income PDF July: ba file da restore vao R2 (chihuy1984, chihuy2309, phambich2312). Income parser `ShopeeIncomeParser` doc direct XLSX va ZIP bundle (inner `Income.*.xlsx` Summary sheet).

### TikTok report

- Neu job co `from_date/to_date` explicit, dispatch sang date export flow, khong phai card-scrape flow.
- Order reports la monthly-only: mot full-month range, mot file per thang.
- Truoc export: verify date route/chip va expected order count. Sau download: parsed count phai khop truoc khi import Order Core.
- Download button phai nam trong cung export row/container voi timestamp export moi; khong click global Download dau tien trong popup.
- Import bat dau 40-order chunk; neu Worker tra retryable limit (Cloudflare `1102`, timeout, CPU, payload too large) thi split chunk recursively, khong fail ca job.
- TikTok Seller Center co the tra `.xlsx` hoac UTF-8 BOM `.csv`; ca hai dung cung canonical order parser.
- TikTok `0909128999` report profile: `E:\ShopHuyVan\python-automation\profiles\browser\shophuyvan-report-tiktok-0909128999` port `9341`; khong dung chung operational `shophuyvan-runner-tiktok`.
- TikTok Finance source phai la `tiktok_seller_center_finance_transaction`.
- TikTok customer PII bi platform lock: `sync_detail` phai log `customer_pii_skipped/platform_locked`, tiep tuc voi items/status/tracking; khong click reveal icons; khong ghi buyer name/phone/address.
- TikTok CDP guard: connect port `9331` voi bounded 15s timeout; fail close chi PIDs cua `shophuyvan-runner-tiktok`.

## 5. Helper Lanes

### Product stock snapshot

- `ProductCoreHub` khong duoc bo variant ton `0`/am truoc khi gui Core; neu bo, snapshot duong cu se ton tai sai.
- `include_out_of_stock=true` la bat buoc cho writeback snapshot. `0` la du lieu that; `None/null` la thieu va khong duoc tu dong doi thanh `0` trong buoc chuan hoa Python.
- UI/list read-model co the loc hang het ton sau khi Core da luu day du snapshot. Shop fallback van phai ghi ro mode `browser_helper/import/manual`, khong gan nhan official API.

- Shopee fallback shop `khogiadungcona`: Seller Center/browser helper.
- TikTok `0909128999`: browser helper/manual.

### Zalo helper

- Canonical lane: `local helper / ZCA sidecar -> Chat Worker`.
- Runtime root: `E:\ShopHuyVan\runtime\automation\zalo-local-helper`. Moi `data/`, `logs/`, `qr`, `session`, `store`, `cache` phai ghi o day.
- Source: `E:\tool zalo`; `E:\tool zalo\data` chi la legacy seed, khong con la runtime root.
- Zalo attach profiles/runtime `9241/9242` da retire; khong con script `start-zalo-browser*.bat`, khong con profile `Zalo_*` trong `profiles/browser`.
- `E:\tool zalo\src\services\zaloAutomation.js` da hard-disable lane attach cu; goi `start()` tra `410/zalo_attach_lane_retired`.
- `POST /api/accounts/:id/conversations/:id/messages` tra `409/zalo_direct_send_retired`.
- `POST /api/accounts`, `DELETE /api/accounts/:id` tra `410/zalo_sidecar_account_managed_by_watchdog`.
- Runtime toggle: `PATCH http://127.0.0.1:8794/api/zalo-helper/runtime` (`enabled=true/false`). Khong tat `server.js`; khong `taskkill chrome.exe`.
- Launcher phai set `ZALO_HELPER_RUNTIME_ROOT=E:\ShopHuyVan\runtime\automation\zalo-local-helper`.
- Legacy WhatsApp local da retire. Archive cu da duoc don ngay 2026-08-30; port `8796` khong con listen va khong con runtime dependency.

## 6. Open Items

- `khogiadungcona` Shopee report: can operator xac minh mat khau roi rerun; phan loai dung loi truoc khi bao fail.
- Khong dua runtime backup/debug quay lai repo.
- Report hang thang: tiep tuc verify; phan loai loi chon ky, file sai ky, OTP/mat khau, hay login that.
