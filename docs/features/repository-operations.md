# Repository Operations

## 1. Worktree Audit

Truoc khi sua:

- `git status --short`
- `git diff --stat`

Phan loai:

- `KEEP-CORE`: file active, dung owner
- `KEEP-WRAPPER`: path public con caller, giu wrapper
- `DEPRECATE`: nghi ngo con caller, chua du xoa
- `DELETE`: da du caller audit

Khong duoc stage/stash/revert file ngoai scope neu user chua yeu cau.

## 2. Hook Bridge

Moi task sua code phai chay:

1. `before-edit`
2. `after-edit`
3. `before-final`

Lenh chuan:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File C:\Users\Admin\.codex\scripts\ecc-hook-bridge\run-ecc-mode.ps1 -Mode before-edit -RepoPath E:\shophuyvan-analytics -Profile standard
```

## 2A. FE Deploy Lane

- `apps/fe` deploy len production qua static Worker `shophuyvan-analytics` bang `npx wrangler deploy`.
- `apps/fe/wrangler.jsonc` phai giu `assets.directory = "."`; khong doi sang `pages_build_output_dir` neu chua migrate production resource.
- Static FE phat hanh **toan bo cay `apps/fe`**, khong co khái niệm deploy cuc bo 1 vai file.
- Khong deploy static FE tu `E:\shophuyvan-runtime\deploy-staging\...`, overlay, snapshot `HEAD + patch`, hoac bat ky ban sao song song nao.
- Chi duoc deploy static FE tu repo that `E:\shophuyvan-analytics` bang:
  - `npm run deploy:fe:static:check`
  - `npm run deploy:fe:static`
- Scope can nhin khi deploy FE:
  - `publish scope`: `apps/fe/**`
  - `outside publish scope`: moi file dirty ngoai `apps/fe/**`; cac file nay khong duoc phat hanh trong static FE deploy va khong phai ly do de dung overlay.

### FE dirty scope snapshot 2026-07-02

- Raw publish-scope audit hien tai: `142` entry trong `apps/fe`.
- Gom theo owner lane:
  - `system-shell-settings` (`14`):
    - Owner: `layout/`, `css/theme/`, `css/system/`, `auth-guard.js`, `admin-users`, `admin-storage`, `settings.html`.
    - Deploy status: `hold`.
    - Ly do: shared foundation; `settings.html` dang `34207` bytes > gioi han `30KB`.
  - `customer-chat` (`28`):
    - Owner: `chat-cskh`, `chat-ai-playground`, `customer-database`, `chat settings`, legacy `chat-zalo`.
    - Deploy status: `hold`.
    - Ly do: phu thuoc `system-shell-settings`; `chat-ai-playground.js` dang `31128` bytes > gioi han `30KB`; co ca add + delete legacy trong cung lane.
  - `product-admin` (`24`):
    - Owner: `admin-products`, `sku`, `product-knowledge`, `product-ui`, `sku/admin` JS-CSS.
    - Deploy status: `candidate`.
    - Ly do: owner kha coherent, khong co file dirty > `30KB`, khong co cum delete lon.
  - `ads-promotions-video` tach thanh:
    - `ads-promotions` (`16`) -> `hold`: dang tron `ads`, `promotions`, `flash-auto` retire.
    - `video-cctv` (`6`) -> `candidate`: lane nho, owner ro.
  - `profit-dashboard` (`6`):
    - Owner: `profit-dashboard.html` + split CSS moi.
    - Deploy status: `candidate`.
    - Ly do: lane nho, owner ro, khong co file dirty > `30KB`.
  - `oms-purchase-reports` tach thanh:
    - `oms-dashboard` (`31`) -> `hold`: qua rong, nhieu delete css cu + owner OMS/income/kpi dang tron.
    - `purchase-report-upload` (`7`) -> `candidate`: 2 page + CSS split moi, co the audit rieng.
    - `legacy-cleanup` (`9`) -> `ship-with-owner-only`: chi la xoa diagnostics/reviews cũ, khong deploy don le.
  - `fe-config` (`1`):
    - Owner: `apps/fe/wrangler.jsonc`.
    - Deploy status: `freeze`.
    - Ly do: khong phai feature lane; chi sua khi thay doi canonical FE deploy lane.

## 2B. Worker-first Deploy Khi FE Con Ban

- Neu `apps/fe/**` dang dirty tren nhieu owner lane nhung worker lane da san sang, uu tien `deploy worker rieng truoc`.
- Khong duoc deploy static FE chi de "kem theo" worker lane. FE static van publish toan bo `apps/fe`, nen se cuon theo moi lane FE con dang mo.
- Worker-only deploy duoc xem la hop le khi cung dung:
  - Worker change nam trong `apps/worker-api/**` va migration/test/doc lien quan truc tiep.
  - Contract FE hien tai van doc duoc worker moi, hoac worker change la additive/backward-compatible.
  - Khong co field/route bi xoa ma FE production hien tai dang goi.
  - `docs/PROJECT-CURRENT-STATE.md` da ghi ro day la `worker-first deploy`, FE lane nao dang dirty va vi sao chua duoc deploy cung luc.
  - Production verify cho worker di bang API/readback/business proof, khong doi FE moi de chung minh logic worker.
- Khi worker lane can deploy rieng:
  - Worktree duoc classify thanh 2 nhom toi thieu:
    - `worker deploy scope`: worker, migration, test, docs lien quan.
    - `fe dirty but hold`: moi file con lai trong `apps/fe/**` chua du dieu kien publish.
  - Bao cao cuoi phai ghi ro: version worker da len, FE version production dang giu nguyen, va dieu kien de mo lai lane FE sau.

## 2C. Khi Nao Moi Gom Lane FE Ve FE Chinh

`Gom lane FE ve FE chinh` o day co nghia: dua cac thay doi FE dang mo thanh mot bo `apps/fe` publish-ready va deploy canonical bang `npm run deploy:fe:static`.

Chi gom khi du cac dieu kien sau:

- Tat ca file dirty trong `apps/fe/**` da duoc classify theo owner lane ro rang; khong con lane `hold` dang chen chung vao bundle se publish.
- Moi file FE trong scope deu dat guard:
  - JS/CSS/HTML owner hop le.
  - File size duoi `30KB` neu la owner file phai tach.
  - `node --check` pass cho JS touched.
  - `node scripts/test-ui-design-system-guard.mjs` pass neu co lien quan UI shell/copy/responsive.
- Worker dependency ma FE can doc da ton tai tren production, hoac duoc deploy worker truoc va da readback pass.
- Browser verify that da pass `mobile -> tablet -> desktop` tren dung page/flow se release.
- `npm run deploy:fe:static:check` da duoc chay truoc deploy va team da xac nhan:
  - `publish scope (apps/fe)` chi gom dung cac lane muon release.
  - Khong con file FE khac trong `apps/fe` bi vo tinh cuon theo.
- `docs/PROJECT-CURRENT-STATE.md` da cap nhat 3 y:
  - Lane FE nao duoc gom trong dot nay.
  - Lane FE nao van hold.
  - Vi sao dot nay duoc phep publish full `apps/fe`.

Khong nen gom lane FE ve FE chinh khi:

- `apps/fe` van tron `OMS + Profit + Chat + Product + shell` ma chua verify het.
- Van con candidate lane chua xong nhung nam chung trong `apps/fe` va se bi publish theo.
- Worker contract ma FE moi can van chua len production.

## 2D. Worker-only Preflight Gate

- Muc tieu: xac nhan worker lane san sang ma khong vo tinh day kem static FE dirty scope.
- Preflight toi thieu cho `apps/worker-api`:
  - targeted test lane cua scope worker dang sua;
  - `npx wrangler whoami --config wrangler.toml`;
  - `npx wrangler deploy --dry-run --config wrangler.toml`.
- Khi chay `wrangler` tu `apps/worker-api`, profile analytics phai doc token tu `..\\..\\profiles.local.json`. Neu doc sai path va `whoami` roi ve OAuth/account khac thi preflight do khong hop le.
- Neu full `npm test` cua worker keo theo script guard doc `apps/fe/**` va fail vi FE label/contract/mojibake ngoai scope worker, phai classify ro la `fe-contract blocker` thay vi tu dong deploy FE kem worker.
- Cach xu ly `fe-contract blocker`:
  - Khong deploy static FE chi de mo khoa worker gate.
  - Ghi blocker vao `docs/PROJECT-CURRENT-STATE.md` kem file/ly do/assertion fail.
  - Chi mo full release gate khi da patch toi thieu owner FE lien quan va verify lai, hoac khi user chap nhan targeted worker preflight la du cho pha hien tai.
- Chua co verify that cho desktop/tablet/mobile, hoac van con CORS/error doc du lieu that ma UI dang phu thuoc.

## 3. Delete Rules

Chi xoa file khi da kiem caller/import/reference bang `rg` hoac `git grep`.

Dac biet voi docs:

- Xoa doc history chi khi khong con doc canonical nao tro den no.
- Khong xoa `generated/`, `audits/`, `contracts/`, `migrations/` neu script/tool con doc truc tiep.
- File `tmp-*`, debug script, archive log khong con caller co the xoa ngay sau caller audit.

## 4. Docs Routing

- `docs/PROJECT-CURRENT-STATE.md` chi giu current state.
- `docs/SHOPHUYVAN-PROJECT-SNAPSHOT.md` chi giu snapshot kien truc.
- Feature docs chi giu owner, route, guard, open item.
- Khong append lich su dai tro lai `docs/features/*.md`.

## 5. Current Cleanup Notes

- Da xoa old archive history docs va mot temp verify script sau caller audit.
- Giu lai:
  - `docs/generated/shopee-live-api-audit.md` vi `scripts/shopee-live-api-audit.mjs` con sinh file nay
  - `docs/audits/d1_data_duplicate_audit.sql` vi van la SQL audit co the chay lai

## 6. Lane Audit Matrix

- `DELETE`
  - `apps/fe/pages/admin-shopee-diagnostics.html`
  - `apps/fe/js/admin/shopee-diagnostics.js`
  - `apps/fe/css/admin/shopee-diagnostics.css`
  - `apps/fe/pages/promotions-list.html`
  - `apps/fe/pages/flash-auto.html`
  - `apps/fe/pages/chat-zalo.html`
  - `apps/fe/pages/reviews.html`
  - `apps/fe/pages/shopee-review.html`
  - `apps/fe/js/reviews/reviews.js`
  - `apps/fe/js/reviews/shopee-review.js`
  - `apps/fe/css/features/reviews/reviews-inline-1.css`
  - `apps/fe/css/reviews/shopee-review.css`
  - `apps/fe/js/features/profit-dashboard/profit-dashboard-inline-2.js`
  - `apps/fe/js/dashboard/chat-zalo.js`
  - `apps/fe/js/features/chat-zalo/chat-zalo-inline-1.js`
  - `apps/fe/css/features/chat-zalo/chat-zalo-inline-1.css`

- `KEEP`
  - `apps/fe/pages/admin-purchase.html`
  - `apps/fe/pages/admin-users.html`
  - `apps/fe/pages/customer-database.html`
  - `apps/fe/pages/dashboard_video.html`
  - `apps/fe/pages/import-orders.html`
  - `apps/fe/pages/product-detail.html`
  - `apps/fe/pages/scan-qr.html`
  - `apps/fe/pages/cost-settings.html`
  - ly do: scan `apps/fe` van con caller runtime tu sidebar, dashboard-home, feature JS, hoac luong auth.
