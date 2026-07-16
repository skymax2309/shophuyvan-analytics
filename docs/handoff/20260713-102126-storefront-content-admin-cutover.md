# Storefront desktop/mobile and website content admin cutover

- Status: needs_verification
- Updated: 2026-07-13T03:21:26.613Z
- Repo: E:\shophuyvan-analytics
- Source file: 20260713-102126-storefront-content-admin-cutover.md

## Summary
- Created a separate Website Content Admin in E:\WEB\website shop huy van\shophuyvan\apps\site-admin and a separate content Worker in workers\website-content-api with its own D1 database and R2 bucket.
- Product/Warehouse Core remains the only owner of product, SKU, stock and price. The content Worker only reads the public catalog to select banner products and images; it does not write Analytics Core data.
- Reworked the public storefront desktop header, category navigation, price filters, contact/trust hero content, and a three-slide banner sourced from live Product Core images. Desktop hides the redundant mobile controls; mobile/tablet retain the touch-first header.
- Replaced admin.shophuyvan.vn with the content-only application, removed the retired apps/admin full-admin source tree, and updated the admin deployment workflow to apps/site-admin. Added the new admin fallback rule so old paths such as /products resolve to the new content-admin entry rather than legacy product management.
- Published initial website content version 1 with real best-selling Product Core groups model:K148, model:K243 and model:K55.

## Next Actions
- Sign in manually at https://admin.shophuyvan.vn with an existing Analytics admin or manager account, optionally upload a marketing image, edit content, and use Luu va xuat ban.
- After a real authenticated save/publish, verify the changed banner, contact details and menu on https://shophuyvan.vn.
- Do not delete or deploy workers/shv-api wholesale: it still provides separate public checkout/order routes. Its retired admin endpoints are no longer used by admin.shophuyvan.vn and require a separate public-flow audit before backend removal.

## Files
- E:\WEB\website shop huy van\shophuyvan\apps\site-admin\
- E:\WEB\website shop huy van\shophuyvan\workers\website-content-api\
- E:\WEB\website shop huy van\shophuyvan\apps\fe\src\storefront-content.js
- E:\WEB\website shop huy van\shophuyvan\apps\fe\src\home-banner.js
- E:\WEB\website shop huy van\shophuyvan\apps\fe\src\category-content-ui.js
- E:\WEB\website shop huy van\shophuyvan\apps\site-admin\_redirects
- E:\WEB\website shop huy van\shophuyvan\.github\workflows\deploy-admin.yml
- E:\WEB\website shop huy van\shophuyvan\.github\workflows\deploy-website-content-api.yml

## Tests
- node scripts/test-website-content-bootstrap.mjs: pass
- node scripts/test-website-content-banner-visuals.mjs: pass
- node scripts/test-website-content-contract.mjs: pass
- node scripts/test-website-content-media-policy.mjs: pass
- node --check for Website Content Worker and admin app: pass
- npx vite build in apps/fe: pass, 57 modules transformed
- Hook Bridge before-edit, after-edit and before-final: pass; pre-existing console_log notices remain in frontend.js and maintenance scripts
- UTF-8 scan and git diff --check: pass

## Verification
- Worker deployed: shophuyvan-website-content-api.shophuyvan.workers.dev, content version 1 with three banners and Product Core image readback.
- Pages production deployed: admin.shophuyvan.vn and shophuyvan.vn. admin.shophuyvan.vn/products was read back after the fallback fix and now serves the new content-admin entry, not legacy Product Management.
- Production desktop 1366x900: four category links, three slides, hero contact rendered, no legacy mobile menu/actions, no horizontal overflow.
- Production mobile 390x844: mobile menu visible, desktop category nav hidden, hero contact and three slides rendered, category price filters present, no horizontal overflow.
- Production tablet 820x1180: mobile touch header, hero contact, category price filters present, no horizontal overflow.
- Production unauthenticated admin returns 401 and public content does not expose draft or publish metadata.

## Blockers
- Authenticated save/upload/publish has not been clicked because no admin credentials were supplied to automation.

## Resume Prompt
Continue "Storefront desktop/mobile and website content admin cutover" from this handoff. Re-read AGENTS.md, the relevant ShopHuyVan guards, and verify any drift-prone facts before editing or reporting pass.
