# Website content admin: product post editor

- Status: needs_verification
- Updated: 2026-07-13T08:17:42.590Z
- Repo: E:\shophuyvan-analytics
- Source file: 20260713-151742-website-product-post-editor.md

## Summary
- Added a content-only Bài viết workspace at admin.shophuyvan.vn for creating drafts, editing title/slug/excerpt/plain-text body, selecting cover/gallery images, linking one public Product Core group read-only, publishing, hiding and showing articles.
- Added separate website-content Worker/D1 post storage and public article APIs. This path never writes Product/SKU/price/stock/marketplace or Analytics Core data.
- Applied remote D1 migration 0002_storefront_posts.sql and deployed Worker version 8d15f40d-e4f5-43a9-a02f-dd8b8bcabc67, storefront Pages e1d26ef4-ac27-4abd-817b-6e3e31319a1d and admin Pages 6fdcf348.adminshophuyvan.pages.dev.
- Production readback proved the public posts API returns an honest empty list, unauthenticated admin post routes return 401, and shophuyvan.vn/post loads the deployed article page with a safe missing-post state and no console errors.
- Found and fixed an initial missing Vite post.html build entry before the final storefront deploy.

## Next Actions
- User signs in manually at admin.shophuyvan.vn in the open Chrome tab and tells Codex when ready.
- Create one harmless draft, verify product search/link, save, publish confirmation, public article detail/card, hide/show, then remove only the test article if the user wants no sample left.
- Repeat authenticated UI checks at real desktop 1366x900, tablet 820x1180 and mobile 390x844; the current Chrome viewport override remained at its extension size and is not valid responsive proof.

## Files
- E:\WEB\website shop huy van\shophuyvan\apps\site-admin\src\posts\post-manager.js
- E:\WEB\website shop huy van\shophuyvan\workers\website-content-api\src\posts\post-contract.js
- E:\WEB\website shop huy van\shophuyvan\workers\website-content-api\src\posts\post-store.js
- E:\WEB\website shop huy van\shophuyvan\workers\website-content-api\src\index.js
- E:\WEB\website shop huy van\shophuyvan\apps\fe\src\site-post-detail.js
- E:\WEB\website shop huy van\shophuyvan\apps\fe\vite.config.js
- E:\shophuyvan-analytics\docs\PROJECT-CURRENT-STATE.md

## Tests
- node scripts/test-website-product-posts.mjs: pass
- node --check for scoped Worker/admin/storefront source: pass
- npx vite build in apps/fe: pass; dist/post.html exists
- Scoped UTF-8 mojibake, legacy Analytics post route and unsafe DOM execution scans: pass
- Hook Bridge before-edit, after-edit and before-final: pass; existing Vite BASE_URL configuration was reported as a non-blocking scan false positive.
- Wrangler account check: correct website account 7f99645b54f99e54fbdc5189dc6309d1

## Verification
- Worker public posts API: HTTP 200 with empty posts list.
- Worker admin posts API without login: HTTP 401.
- Production article route: public post bundle loaded and missing-post state rendered; Chrome console had no errors.
- Admin login page visibly includes Bài viết sản phẩm in its scope.
- Authenticated draft/save/publish/hide/show and valid desktop/tablet/mobile responsive verification remain pending user login.

## Blockers
- No authenticated admin session is available in the Chrome tab; do not guess or inspect credentials.
- Chrome responsive viewport override did not apply requested desktop/tablet/mobile dimensions, so current UI observation is not sufficient for the required responsive pass.
- Visible/headful Claude UI review runtime on 127.0.0.1:7096 remained unavailable after launching D:\ImageFlow\launchers\MAIN.py ui.

## Resume Prompt
Continue "Website content admin: product post editor" from this handoff. Re-read AGENTS.md, the relevant ShopHuyVan guards, and verify any drift-prone facts before editing or reporting pass.
