# Storefront content admin cutover and legacy-login cache fix

- Status: needs_verification
- Updated: 2026-07-13T03:40:06.992Z
- Repo: E:\shophuyvan-analytics
- Source file: 20260713-104006-content-admin-legacy-login-fix.md

## Summary
- admin.shophuyvan.vn now deploys the content-only admin and content API. Product/Warehouse Core remains read-only for product selection and banner images.
- Resolved the reported login failure: the old cached /login_admin page was still serving legacy JavaScript. The admin Pages Worker now intercepts retired paths such as /login_admin and /products, redirects them to the new login entry with no-store caching, and then serves the new content-admin application.
- Production readback confirms /login_admin returns 302 to /login.html?legacy=1, the destination renders Qu?n tr? n?i dung website, and a fresh Chrome check has zero console errors.

## Next Actions
- User should reopen https://admin.shophuyvan.vn/login_admin or refresh the existing tab, then sign in with the existing admin account.
- After successful login, verify one authenticated content save/publish and read back the change on https://shophuyvan.vn.
- Do not delete or deploy workers/shv-api wholesale: it still provides public checkout/order routes. Retired admin endpoints are not used by admin.shophuyvan.vn and require a separate public-flow audit before removal.

## Files
- E:\WEB\website shop huy van\shophuyvan\apps\site-admin\_worker.js
- E:\WEB\website shop huy van\shophuyvan\apps\site-admin\_redirects
- E:\WEB\website shop huy van\shophuyvan\apps\site-admin\src\auth.js
- E:\WEB\website shop huy van\shophuyvan\workers\website-content-api\

## Tests
- node --check apps/site-admin/_worker.js: pass
- Hook Bridge before-edit, after-edit and before-final: pass; pre-existing console_log notices only
- Preview and production route readback: /login_admin and /products redirect to the new login entry
- Fresh production Chrome login page: zero console errors
- Analytics authentication CORS preflight from admin.shophuyvan.vn: pass

## Verification
- Production Pages deployment: https://807c95b5.adminshophuyvan.pages.dev
- https://admin.shophuyvan.vn/login_admin now redirects to the new login page with no-store cache headers.
- The new login page has only account, password and login controls; it does not render legacy admin UI.

## Blockers
- A real user login and authenticated save/publish still need manual confirmation; no password was read or submitted by automation.
- The deployed Cloudflare API token lacks Zone Cache Purge permission, but the Pages Worker route override removes dependence on the stale legacy cache for affected paths.

## Resume Prompt
Continue "Storefront content admin cutover and legacy-login cache fix" from this handoff. Re-read AGENTS.md, the relevant ShopHuyVan guards, and verify any drift-prone facts before editing or reporting pass.
