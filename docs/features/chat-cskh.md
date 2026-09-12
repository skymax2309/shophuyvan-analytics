# Chat / CSKH

Cap nhat: `2026-08-11`

## 1. Canonical Runtime

- UI operator: `apps/fe/pages/chat-cskh.html`
- Worker: `apps/chat-worker-api/src/index.js`
- Core readback: Worker chinh `/api/core/orders/*`, `/api/core/products/*`

Chat moi la canonical lane. Khong dung page Zalo rieng hay chat shell cu lam nguon trang thai chinh.

## 2. Current Route Surface

Chat Worker export:

- `/api/chat/conversations`
- `/api/chat/conversations/:id/messages`
- `/api/chat/messages/send`
- `/api/chat/sync`
- `/api/chat/ai/suggest`
- `/api/chat/ai-jobs`
- `/api/chat/settings`
- `/api/chat/browser-helper/push`
- `/api/chat/browser-helper/poll`
- `/api/chat/product-context/resolve`
- `/api/chat/notifications/*`

## 3. Channel Modes

| Channel / shop | Sync | Send | Note |
|---|---|---|---|
| Shopee API shops | polling/API bridge | bridge/API lane | canonical marketplace chat lane |
| Lazada API shop | adapter lane | adapter lane | doc capability readback, khong tu gan manual |
| `khogiadungcona` | manual/browser helper | manual_only | khong goi official API |
| TikTok `0909128999` | browser helper/manual | manual/helper lane | khong ghi la official API |
| Zalo | `127.0.0.1:8794` + ZCA sidecar | `manual_only` (writeback tu helper/sidecar) | lane: `local helper / ZCA sidecar -> Chat Worker`; attach profile/runtime `9241/9242` da retire |

## 4. AI State

- AI mode song: `auto_send_guarded` — chi send khi pass 4 gate: khong tu khoa cam, khong vuong chinh sach san, co tri thuc phu hop, co cau da day / mau du gan.
- Kenh co quyen gui that (`official_api` / `bridge`) moi duoc auto-reply. Thieu tri thuc hoac chua du mau → giu o muc goi y nhap.
- `allow_auto_send=true` la cong tac quyet dinh that; backend khong con hidden gate phu.
- Khi khop cau da day → uu tien tra lai cau da day truoc `handoff_script`.
- Zalo: AI draft / AI jobs van duoc phep tao; lane auto-send phai di qua helper/sidecar local, khong doi nhan thanh official API.
- Zalo capability: `shop_chat_mode=browser_helper`, `send_capability=manual_only`, `sync_capability=browser_helper`.
- Tin Zalo `status=sent` trong Chat Core: do helper/ZCA sidecar writeback, khong phai official send adapter.

## 5. UI State

- Canonical page: `chat-cskh.html`.
- Train noi bo: `chat-ai-playground.html` — goi truc tiep `POST /api/chat/ai/suggest` de thu, `POST /api/chat/ai/knowledge` de luu. Day la lane production; operator hoi/sua/luu ma khong can doi tin khach.
- Playground pham vi mac dinh: `dung chung toan he thong`; chi mo khoa shop khi can.
- Playground co picker `SKU / ma san pham`, `Ten mau / ten san pham`, `Ma don mau` + list `Cac cau da day gan day`. AI khong hoi nguoc lai SKU/model neu da gan san pham.
- Don mau: `GET /api/core/orders/search?mode=recent` tra don that gan day; query exact tra dung 1 don.
- Settings owner: `apps/fe/settings.html` + `apps/fe/css/dashboard/chat-settings/{core,desktop,mobile}.css` + `apps/fe/js/dashboard/chat-settings*.js`. Settings chi giu Chat/AI/kenh chat/thong bao.
- Settings wording production: hien ro `Tu tra loi khi du dieu kien`, `Chi soan nhap de nhan vien xem lai`; khong con text `chi goi y`.
- Zalo settings: hien `Dang chay cong 8794`, `Da noi Zalo local vao Chat Worker`, `slotStatus=Da go profile attach 9241/9242, chi dung ZCA sidecar`. Nut `Tao QR dang nhap` goi local helper `POST /api/zalo-zca/login`.
- Export bo nho AI, cleanup, reset → `apps/fe/pages/admin-storage.html`; khong dua lai `settings.html`.
- `apps/fe/pages/chat-zalo.html` da bi xoa; khong mo lai chua co owner/caller moi.

## 6. Zalo Helper Runtime

- Runtime root: `E:\ShopHuyVan\runtime\automation\zalo-local-helper`.
- `E:\tool zalo\data` chi la legacy seed; khong con la runtime root.
- `POST /api/accounts/:id/conversations/:id/messages` → `409/zalo_direct_send_retired`.
- `POST /api/accounts`, `DELETE /api/accounts/:id` → `410/zalo_sidecar_account_managed_by_watchdog`.
- `PATCH /api/zalo-helper/runtime` (`enabled=true/false`): pause/resume scheduler + ZCA sidecar PID. Khong kill server; khong `taskkill chrome.exe`.
- Launcher phai set `ZALO_HELPER_RUNTIME_ROOT=E:\ShopHuyVan\runtime\automation\zalo-local-helper`.
- Legacy WhatsApp local da retire; port `8796` khong listen.

## 7. Hard Rules

- Chat UI chi doc read-model va capability do Core/Chat Worker tra ve.
- Khong tu map send/sync mode trong frontend.
- Khong goi Seller Center cho API shops.
- Khong fake `sent`; phai append `sending` truoc, doi adapter tra thanh cong roi moi `sent`.

## 8. Open Items

- Khong mo lai page Zalo rieng neu chua co owner/caller moi.
- Channel legacy chi read-compat cho du lieu cu; khong co UI/helper/send/sync runtime song song.
