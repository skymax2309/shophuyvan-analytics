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

## 4. Current Report Lane

- API shop report lane van la browser/automation lane, khong duoc doi sang API fallback chi vi co token.
- Latest facts con hieu luc:
  - Shopee `chihuy1984` report import `05/2026` da verify live.
  - `chihuy1984`, `chihuy2309`, `phambich2312` hien dung named-folder profile dung, nhung dang `runner_requires_login`.
  - Lazada report job `20897` da `completed` sau khi sua date picker; parse/import `74` orders, `118` items.

## 5. Helper Lanes

- Shopee fallback shop `khogiadungcona`: Seller Center/browser helper.
- TikTok `0909128999`: browser helper/manual.
- Zalo local helper canonical: `127.0.0.1:8794` + ZCA sidecar, day lich su/tin da gui vao Chat Worker theo lane `local helper / ZCA sidecar -> Chat Worker`.
- Zalo attach profiles/runtime `9241/9242` da retire: khong con script `start-zalo-browser*.bat`, khong con profile `Zalo_*` trong `profiles/browser`, va khong con runtime `E:\tool zalo\data\browser-slot*`.
- Helper `E:\tool zalo\src\services\zaloAutomation.js` da hard-disable lane attach cu; neu caller legacy co goi `start()` se nhan `410/zalo_attach_lane_retired` thay vi duoc mo lai browser-slot.
- Helper `E:\tool zalo\server.js` gio tra account canonical theo sidecar (`session=zca-sidecar`, `transport.provider=zca_sidecar`), `GET /api/accounts/:id/automation/status` doc watchdog state, va `POST /api/accounts/:id/automation/start`/`GET /api/accounts/:id/automation/qr` tra lane retired ro rang.
- `POST /api/accounts/:id/automation/sync` va `POST /api/shophuyvan-chat/sync-history` da bo scrape browser-slot; neu co cache helper local thi day lai vao Chat Worker, khong mo lai lane CDP `9241/9242`.
- `POST /api/accounts` va `DELETE /api/accounts/:id` da tra `410/zalo_sidecar_account_managed_by_watchdog`; helper local khong con cho tao/xoa stub account ngoai watchdog-config.
- `E:\tool zalo\src\services\transport.js` da khoa direct-send cho sidecar: `POST /api/accounts/:id/conversations/:id/messages` tra `409/zalo_direct_send_retired`, helper local khong con fake `ok=true` cho lane khong duoc gui.
- WhatsApp khong phai canonical Chat Core lane hien tai; khong mo lai neu chua co scope moi.

## 6. Open Items

- Operator login lai 3 profile Shopee report lane.
- Tiep tuc verify report-upload production sau khi deploy UI moi.
- Khong dua runtime backup/debug quay lai repo.
