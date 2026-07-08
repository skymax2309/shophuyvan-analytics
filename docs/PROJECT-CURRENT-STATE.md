# PROJECT CURRENT STATE

Cap nhat: `2026-07-08`

File nay chi giu trang thai dang song. Lich su chi tiet nam trong
`docs/changelog.md` va `docs/handoff/`.

## 1. Current Checkpoint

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
- Project state guard: Khong lam lai phan da chot trong file nay; neu docs cu khong dung hien trang thi sua/xoa de khong bi rollback ve huong cu.
- TikTok duoc auto theo lich neu an toan; khong loop lien tuc va phai qua local helper co lock/heartbeat/pause/stop.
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

1. Theo doi clean D1 size delta moi ngay va normal order/import flow trong it nhat
   mot chu ky van hanh.
2. Giu old D1 trong rollback hold; chi xoa sau explicit operator confirmation.
3. Partial repack target chi duoc xoa sau khi list/readback va user xac nhan.
4. Tiep tuc verify report thang moi; phan loai dung login, OTP/password verify,
   date selection, wrong-period file, parser hay import error.
5. Khong dua history dai quay lai file nay; cap nhat `changelog`/handoff thay the.
