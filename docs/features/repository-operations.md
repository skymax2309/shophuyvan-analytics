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
powershell -NoProfile -ExecutionPolicy Bypass -File C:\Users\Admin\.codex\scripts\ecc-hook-bridge\run-ecc-mode.ps1 -Mode before-edit -RepoPath E:\ShopHuyVan\analytics -Profile standard
```

## 2A. FE Deploy Lane

- `apps/fe` deploy len production qua static Worker `shophuyvan-analytics` bang `npx wrangler deploy`.
- `apps/fe/wrangler.jsonc` phai giu `assets.directory = "."`; khong doi sang `pages_build_output_dir` neu chua migrate production resource.
- Static FE phat hanh **toan bo cay `apps/fe`**, khong co khái niệm deploy cuc bo 1 vai file.
- Khong deploy static FE tu `E:\ShopHuyVan\runtime\deploy-staging\...`, overlay, snapshot `HEAD + patch`, hoac bat ky ban sao song song nao.
- Chi duoc deploy static FE tu repo that `E:\ShopHuyVan\analytics` bang:
  - `npm run deploy:fe:static:check`
  - `npm run deploy:fe:static`
- Scope can nhin khi deploy FE:
  - `publish scope`: `apps/fe/**`
  - `outside publish scope`: moi file dirty ngoai `apps/fe/**`; cac file nay khong duoc phat hanh trong static FE deploy va khong phai ly do de dung overlay.

### FE Deploy Status (2026-08-11)

Cac lane sau da deploy va verify production:
- `system-shell-settings`, `customer-chat`, `product-admin`, `ads-promotions`, `profit-dashboard`, `purchase-report-upload`, `video-cctv`
- Legacy cleanup (`diagnostics/reviews`) da bi xoa sau caller audit.

Con hold / chua du dieu kien deploy:
- CCTV runtime pages (`cctv_packing`, `video_dong_goi`) chua migrate vao shared shell.
- Non-shell utility pages con caller runtime: `import-orders`, `product-detail`, `scan-qr`, `cost-settings`.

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
  - File first-party source/canonical áp dụng giới hạn và vùng cảnh báo từ `governance/source-file-size-policy.json` (nguồn máy duy nhất); generated/minified/vendor ngoại lệ.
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

Da bi xoa khoi repo sau caller audit:
- `apps/fe/pages/{admin-shopee-diagnostics,promotions-list,flash-auto,chat-zalo,reviews,shopee-review}.html`
- JS/CSS tuong ung cua cac page tren

Con trong repo (co caller runtime, chua du dieu kien xoa):
- `apps/fe/pages/admin-purchase.html`
- `apps/fe/pages/admin-users.html`
- `apps/fe/pages/customer-database.html`
- `apps/fe/pages/dashboard_video.html` (da migrate shared shell)
- `apps/fe/pages/import-orders.html`
- `apps/fe/pages/product-detail.html`
- `apps/fe/pages/scan-qr.html`
- `apps/fe/pages/cost-settings.html`
- `apps/fe/pages/cctv_packing.html`, `video_dong_goi.html` (chua migrate shared shell)

De xoa them: dung `rg` kiem caller truoc, doi caller sang shell moi hoac xoa caller truoc.
