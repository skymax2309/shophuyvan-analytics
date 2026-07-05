# Chat / CSKH

## 1. Canonical Runtime

- UI operator: `apps/fe/pages/chat-cskh.html`
- Worker: `apps/chat-worker-api/src/index.js`
- Core readback: Worker chinh `/api/core/orders/*`, `/api/core/products/*`

Chat moi la canonical lane. Khong dung page Zalo rieng hay chat shell cu lam nguon trang thai chinh.

## 2. Current Route Surface

Chat Worker dang export:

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
| Lazada API shop | adapter lane | adapter lane | phai doc capability readback, khong tu gan manual |
| `khogiadungcona` | manual/browser helper | manual_only | khong goi official API |
| TikTok `0909128999` | browser helper/manual | manual/helper lane | khong ghi la official API |
| Zalo | browser helper `127.0.0.1:8794` + ZCA sidecar | `manual_only`, tin da gui writeback tu helper/sidecar | canonical lane la `local helper / ZCA sidecar -> Chat Worker`, khong dung official adapter cua Chat Worker; attach profile/runtime `9241/9242` da retire |

## 4. AI State

- Chat Worker capability cua Zalo dang la `shop_chat_mode=browser_helper`, `send_capability=manual_only`, `sync_capability=browser_helper`.
- Neu co tin Zalo `status=sent` trong Chat Core thi do helper/ZCA sidecar da day writeback vao Chat Worker, khong phai official send adapter cua Chat Worker.
- AI draft va AI jobs van duoc phep tao; lane auto-send cua Zalo neu co phai di qua helper/sidecar ben local, khong duoc doi nhan thanh official API lane.
- Auto-reply backend hien tai uu tien 4 gate gon:
  - khong dính tu khoa cam
  - khong vuong chinh sach san
  - co tri thuc phu hop trong kho
  - co cau da day hoac mau du gan
- Neu qua 4 gate tren va kenh co quyen gui that (`official_api` / `bridge`) thi Chat Worker cho phep tu tra loi. Neu thieu tri thuc hoac chua co cau da day du gan thi chi giu o muc goi y nhap.
- Backend da bo hidden gate phu: `allow_auto_send` la cong tac quyet dinh that, khong bi khoa lai chi vi mode cu.
- Khi khop duoc cau da day thi uu tien tra lai cau da day truoc `handoff_script`.

## 5. UI State

- Canonical page: `chat-cskh.html`
- Màn train noi bo: `chat-ai-playground.html`
- Playground goi truc tiep `POST /api/chat/ai/suggest` de thu cau tra loi va `POST /api/chat/ai/knowledge` de luu cau da day ngay trong luong noi bo.
- Update production 2026-07-02: playground doi sang huong `dung chung toan he thong` mac dinh, chi mo khoa shop khi can; form da co them `SKU / ma san pham`, `Ten mau / ten san pham`, `Ma don mau`, va meta card doc lai pham vi/san pham/don hang ma AI vua bam theo.
- Update production 2026-07-02b theo plan Claude: playground doi sang luong `hoi/test nhanh` cho nguoi non-tech, gom `Cau hoi -> Chon nhanh san pham -> Chon nhanh don mau -> AI tra loi -> Luu/Test lai`; bo strip `Trang thai hien tai / 3 buoc`, bo ep chon pham vi som, va dua `Chi ap dung rieng cho 1 shop` vao block nang cao. Man nay nay da co them list `Cac cau da day gan day` de nap lai va sua nhanh, cong voi endpoint main worker `GET /api/core/orders/search` de go ten khach/ma van don roi chon dung don tu Order Core.
- Update production 2026-07-02c theo vong Claude chot cuoi: playground da duoc don gon them 1 dot nua cho non-tech. Khoi lap `Dang day cho` da bo han; `Chi ap dung rieng cho 1 shop` chi con la link nho; khoi `Vi sao AI tra loi nhu vay` mac dinh chi hien 1 dong tom tat va bam moi mo 3 dong chi tiet; toast thong bao da doi len dau man de tranh de vao khu `Ly do / Cac cau da day`.
- Static FE version moi cho lane nay: `6040ce6f-90d3-4948-bb41-bfb122446581`; Chat Worker version moi cho matcher/product-scope: `91d6fe5d-b1b8-4728-909e-461528574143`.
- Static FE version moi nhat cho bo cuc plan Claude: `38378388-f090-4234-b965-d1f24fa15468`; Main Worker version moi nhat cho `orders/search`: `13980b31-011a-4ad7-a2f1-10cc23e01ae4`.
- Static FE version moi nhat cho dot final polish: `c6908b1d-834c-4143-b37f-d3273ec7a0a9`.
- Update production 2026-07-02d: lane tim `don mau` da co them mode `recent` rieng tren Main Worker. Khi operator focus vao o don mau hoac moi go rat ngan, man train se tu keo don that gan day tu Order Core len cho chon nhanh, khong can cho tin nhan khach moi hoac nho lai ma don cu.
- Update production 2026-07-02e: neu man `Train AI noi bo` da gan dung san pham thi AI khong duoc hoi nguoc lai `SKU/model` cho cac cau hoi kieu `mui khoan nao`, `tac ke nao`, `co vua khong`, `kich co nao`. Chat Worker phai bam vao mau da match san va tra loi truc tiep theo size/mau cua san pham; mo ta listing se duoc dua them vao prompt khi co du lieu.
- Main Worker version moi nhat cho lane `orders/search?mode=recent`: `317876c5-14a3-4e21-83b3-c2e6fd77fc84`; static FE version moi nhat cho auto-show don that gan day: `ee378ebd-aee5-467d-bff2-6b47159cf8d8`.
- Trang playground da deploy production trong static FE version `d3f16a00-7630-4e52-85ee-b73a94f320d3` va da verify that qua flow `chat-cskh -> Train AI nội bộ`.
- Man `settings` da deploy production wording cleanup trong static FE version `7a6b3bff-4626-4df6-933f-dea4c7d6858e` de operator thay ro AI co the tu gui khi du dieu kien, khong con copy cu theo huong "chi goi y".
- Man `settings` da deploy production cleanup Zalo sidecar-only trong static FE version `800b02b5-98ce-41d8-8cfb-24c6a9cba142`: badge `Profile 1/2` da bien mat, block Zalo hien `Da go profile attach 9241/9242, chi dung ZCA sidecar`.
- Local/prod update 2026-07-03: man `settings -> Kenh chat -> Zalo` da co nut `Tao QR dang nhap` ngay trong UI, goi local helper `POST /api/zalo-zca/login` va render QR tu ZCA sidecar. Route status `GET /api/zalo-zca/login/status` chi hien da dang nhap that khi listener/watchdog chay; neu chi co session file cu thi UI bao can quet/dang nhap lai. Static FE da len production o version `649f831f-7393-4d90-a72b-2f697e212a48`.
- Production update 2026-07-04: Settings chi con `Zalo/Shopee/Lazada/TikTok` va co control `Bat/Tat Zalo helper` tren panel Zalo. Control nay goi local helper `PATCH /api/zalo-helper/runtime`; tat helper chi pause scheduler va dung dung PID ZCA sidecar account, khong kill local server va khong dong Chrome toan cuc; bat lai giu `startOnBoot=true` de helper tu len cung Windows. Static FE version final truoc cleanup `7cb62347-709d-45f3-82c3-ffaddab6e21f`; production desktop/tablet/mobile da verify khong overflow.
- Zalo-only cleanup final 2026-07-04: Chat Worker `400760cc-5bc8-4ac6-8965-15db0ff54af4`, static FE `39508901-7568-4e47-a34e-6ae8e859991a`. UI/runtime chi con Zalo cho social local; legacy conversation chi read-only voi capability `disabled/none/none`. Production Settings desktop/tablet/mobile khong con DOM/text/request lane da retire va khong overflow/clipped tab.
- Non-tech Settings final 2026-07-04: static FE `d57f7bf8-f937-4382-9523-104945360394` doi default sang tab `Kenh chat`, moi kenh `Zalo/Facebook/Shopee/Lazada/TikTok` co nut `+ Them tai khoan`; Zalo hien ro `Bat/Tat nhan tin`, `Tu mo khi bat may`, va nut bat/tat tung account. Cac phan dang nhap/dong bo, AI Zalo, lich/cua so nen duoc thu gon bang `details`. Local helper `8794` da co `PATCH /api/zalo-zca/accounts/:id/runtime` va `PATCH /api/zalo-helper/runtime` tach rieng `enabled` voi `startOnBoot`; production verify desktop/tablet/mobile va click off/on 3 nut deu pass, artifact click `E:\shophuyvan-runtime\verification\20260704-nontech-chat-settings-production-82ce6197\summary.json`. CSS Settings da tach owner rieng `apps/fe/css/dashboard/chat-settings/{core,desktop,mobile}.css` de chinh desktop/mobile doc lap; verify CSS split pass tai `E:\shophuyvan-runtime\verification\20260704-chat-settings-css-split-d57f7bf8\summary.json`.
- Chat lane health fix 2026-07-04: Chat Worker `54deb402-6536-4ae5-ac59-ac5d30d4dddf` doc `chat_sync_state` theo shop de tinh `sync_health`, khong de hoi thoai cu lam ca lane do `critical`. `khogiadungcona` duoc hard-lock no-API `browser_helper/manual_only/browser_helper`. Production API readback sau deploy + Zalo helper sync: `200/200` conversations `sync_health=ok`; browser page verify visible list `critical=0`, active `khogiadungcona` van hien dung canh bao gui tay.
- Chat empty-history/product-card fix production 2026-07-04: Shop API health khong con dong nghia moi conversation deu co message history. Chat Core them `message_count`, `message_history_status=empty_after_sync`, va diagnostic `message_history_empty` de hoi thoai API ma san tra rong lich su khong bi bao `healthy`. UI Chat bo call `shopee-outlet-eligibility` va doi panel san pham sang `productCardAvailability` tu `send_capability` cua Chat conversation; shop API `bridge/official_api` duoc phep gui the san pham, shop manual/helper chi chuyen sang nhap/gui tay. Deploy Chat Worker `9f916e18-c1f8-4ce7-b2a4-63b73dcfa016`, Static FE `22cdc213-3a3f-4b20-9a0e-752714d72070`. Production readback conversation `shopee_166563639_715395047131799560`: `sync_health=stale`, `sync_health_reason=message_history_empty`, `message_history_status=empty_after_sync`, `message_count=0`, diagnostic `root_cause=message_history_empty`; browser desktop/tablet/mobile khong overflow va khong con `Instant Mart`/`Chặn gửi`.
- Settings Chat/AI status/layout production 2026-07-04: static FE `e549f52a-4ef4-41bd-b9a9-42db31fcf5af` tach trang thai kenh khoi hardcode UI. Settings overview lay `capabilities` tu `/api/chat/settings`, sync stats tu `/api/chat/settings/stats`, va Zalo helper tu `127.0.0.1:8794/api/automation/slots`. Ket qua verify production desktop/tablet/mobile: Zalo `Dang nhan tin` nhung 1 account can dang nhap lai; Facebook `Chua bat cho shop nay`; Shopee/Lazada `Dang nhan tin` theo Shop API/polling; TikTok `Dang doc bang helper`. AI tab da don gon, gom ghi chu hoc AI vao card huan luyen, thu gon bo nho/lich su bang `details`, va che actor/preview ky thuat trong lich su hoc AI.
- Runtime owner cho lane nay da chot: source helper giu o `E:\tool zalo`, con runtime/session/log/qr/store cua helper phai nam o `E:\shophuyvan-runtime\automation\zalo-local-helper`; khong tiep tuc coi `E:\tool zalo\data` la noi chay runtime chinh.
- Helper local da harden tiep cho lane nay: `GET /api/accounts` tra account `zca-sidecar`, `GET /api/accounts/:id/automation/status` doc watchdog sidecar, `POST /api/accounts/:id/automation/start` tra `410/zalo_attach_lane_retired`, va `POST /api/shophuyvan-chat/sync-history` khong con scrape browser slot ma chi day cache helper local vao Chat Worker.
- Hardening tiep 2026-07-02b: local helper khong con cho gui truc tiep tren lane sidecar. `POST /api/accounts/:id/conversations/:id/messages` gio tra `409/zalo_direct_send_retired`; `POST /api/accounts` va `DELETE /api/accounts/:id` cung tra `410/zalo_sidecar_account_managed_by_watchdog`. Vai tro local helper duoc thu hep ve `sidecar/watchdog + sync bridge`, khong con la lane chat gui doc lap song song Chat Worker.
- Verify production 2026-07-02:
  - Mở từ màn `Chat/CSKH` sang `Train AI nội bộ` thành công.
  - Lưu một câu hỏi tự nhiên theo shop/kênh rồi hỏi lại ngay cho ra `Khớp đúng với câu đã dạy`, `answer_source=trained_answer_exact`, `knowledge_match=true`.
  - Desktop `1366x900`, tablet `820x1180`, mobile `390x844` đều không tràn ngang, không lộ text kỹ thuật.
  - Artifact: `E:\shophuyvan-runtime\ui-verification\20260702-chat-ai-playground-d3f16a00\summary.json`.
  - Verify bo sung global/product scope: save tam KB tag `SKU: CODEX-SKU-VERIFY-01`, hoi lai voi dung `product_sku` thi match `exact`, doi SKU khac thi khong match; tren page production, `Hoi AI ngay` do dung cau tra loi theo SKU va `Luu day AI dung luon` ghi ra tag `Dung chung toan he thong` + `SKU: CODEX-SKU-SAVE-01`, sau do cleanup sach row test.
  - Artifact bo sung global-first scope: `E:\shophuyvan-runtime\ui-verification\20260702-chat-ai-playground-global-context-6040ce6f\summary.json`.
  - Verify bo sung phase `hoi/test nhanh`: desktop `1366x900`, tablet `820x1180`, mobile `390x844` deu khong tran ngang; strip cu bien mat; `Chon nhanh san pham` go `K256` ra danh sach that; `Chon nhanh don mau` go `2507` ra danh sach that; list `Cac cau da day gan day` co row that; va `Hoi AI ngay` tren production tra ra cau nhap an toan theo don dang chon. Artifact: `E:\shophuyvan-runtime\ui-verification\20260702-chat-ai-playground-phase12-38378388\summary.json`.
  - Verify bo sung order lane `recent`: API production `GET /api/core/orders/search?platform=shopee&limit=3&mode=recent` tra ngay 3 don moi nhat voi `match_state=recent_order_core`; query exact `260702KJ6RCDGS` van tra dung 1 don that. Tren giao dien production, focus vao o `Chon nhanh don mau` tren desktop `1440x1000`, tablet `1024x1366`, mobile `390x844` deu mo ngay 8 don that gan day cho operator chon. Artifact: `E:\shophuyvan-runtime\ui-verification\20260702-chat-ai-playground-order-lane-ee378ebd\{desktop.png,tablet.png,mobile.png,summary.json}`.
  - Verify bo sung final polish: desktop `1366x900`, tablet `820x1180`, mobile `390x844` deu `overflowX=false`; khong con khoi `Dang day cho`; `Chi ap dung rieng cho 1 shop` mac dinh chi la link nho; `Vi sao AI tra loi nhu vay` mac dinh dong chi tiet an; bam `Xem chi tiet` mo lai dung 3 dong `Tri thuc / Chinh sach / Kenh gui`; toast moi nam top-right/top-edge thay vi de vao khối ben duoi. Product picker `K256` van ra du lieu that. Mau order query `2507` / `260630` hien tra `Khong tim thay don trong Order Core`, nen verify dot nay khong dung order-context lam bang chung. Artifact: `E:\shophuyvan-runtime\ui-verification\20260702-chat-ai-playground-finalpolish-c6908b1d\summary.json`.
  - Verify bo sung product-bound reply: Chat Worker production version `c3dfdfae-808b-499d-9ec2-08dc21756f40` da readback dung payload UTF-8 that `question=text="mũi khoan 8mm dùng tắc kê nào"`, `product_sku=233418_COMBO`, `product_name="50Bộ 8mmx60mm+ Vít"`; response tra `answer_mode=product_core_fact`, `suggested_text="Dạ mẫu 50Bộ  8mmx60mm+ Vít là cỡ 8mm, đi với mũi khoan 8mm ạ."`, `matched_product.matched=true`, khong con hoi nguoc lai `SKU/model`. Dot verify nay moi chot bang API production vi lane Playwright noi bo timeout khi mo browser tab.
  - Man `settings` production da hien dung cac option `Tự trả lời khi đủ điều kiện`, `Chỉ soạn nháp để nhân viên xem lại`, text Zalo/Bộ nhớ AI mới, va khong con dong cu kieu `AI chỉ soạn gợi ý theo Core`.
  - Artifact bo sung cho settings: `E:\shophuyvan-runtime\ui-verification\20260702-settings-ai-copy-7a6b3bff\summary.json`.
- Verify bo sung lane Zalo sidecar-only: profile `E:\codex-chrome-profiles\shophuyvan-test` qua CDP `9333` doc production `settings?channel=zalo` cho thay `Dang chay cong 8794`, `Da noi Zalo local vao Chat Worker`, `slotStatus=Da go profile attach 9241/9242, chi dung ZCA sidecar`, khong con `Profile 1/2`, va desktop/tablet/mobile deu `overflow=false`.
- Zalo local canonical UI da nam o `apps/fe/settings.html` va `apps/fe/js/dashboard/chat-settings*.js`.
- `settings.html` chi giu owner cho cau hinh Chat/AI, kenh chat va thong bao. Cac thao tac export bo nho AI, cleanup du lieu phu tro va reset cai dat da chuyen sang `apps/fe/pages/admin-storage.html`.
- `apps/fe/pages/chat-zalo.html` da bi xoa khoi repo; khong mo lai page rieng neu chua co owner/caller moi.

## 6. Hard Rules

- Chat UI chi doc read-model va capability do Core/Chat Worker tra ve.
- Khong tu map send/sync mode trong frontend.
- Khong goi Seller Center cho API shops.
- Khong fake `sent`; phai append `sending` truoc, doi adapter tra thanh cong roi moi `sent`.

## 7. Open Items

- Khong mo lai page Zalo rieng neu chua co owner/caller moi; uu tien giu mot owner duy nhat o settings + chat worker/helper lane.
- Channel legacy chi duoc giu read-compat cho du lieu cu; khong co UI, helper, send/sync runtime hoac adapter van hanh.
