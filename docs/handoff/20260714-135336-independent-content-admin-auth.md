# Independent content-admin authentication

- Status: needs_verification
- Updated: 2026-07-14T06:53:36.401Z
- Repo: E:\shophuyvan-analytics
- Source file: 20260714-135336-independent-content-admin-auth.md

## Summary
- Retired the compatibility login path that depended on Analytics admin credentials.
- Deployed a dedicated content-admin identity/session service in Worker shophuyvan-website-content-api with dedicated D1 tables and migration 0003_content_admin_auth.sql.
- Admin Pages now proxies /api/website-content same-origin so secure content-admin sessions work on admin.shophuyvan.vn.
- Removed obsolete website admin auth/content compatibility modules. No Analytics auth route is called by the content-admin login flow.
- Analytics Product Core remains read-only for public catalog search and banner/image enrichment only; website content admin cannot write SKU, stock, price, marketplace, or Analytics Core data.

## Next Actions
- User creates the one initial content-editor account on https://admin.shophuyvan.vn/setup with the separately provided one-time setup code and a new password.
- After successful setup, verify a real login and one harmless content save/publish from admin.shophuyvan.vn.
- After user confirms login works, remove the temporary bootstrap configuration from the content Worker and preserve the dedicated login/session flow.

## Files
- E:/WEB/website shop huy van/shophuyvan/workers/website-content-api/src/website-auth.js
- E:/WEB/website shop huy van/shophuyvan/workers/website-content-api/src/auth.js
- E:/WEB/website shop huy van/shophuyvan/workers/website-content-api/migrations/0003_content_admin_auth.sql
- E:/WEB/website shop huy van/shophuyvan/apps/site-admin/setup.html
- E:/WEB/website shop huy van/shophuyvan/apps/site-admin/src/auth-20260714-content-account.js
- E:/WEB/website shop huy van/shophuyvan/apps/site-admin/src/content-api-20260714-content-account.js
- E:/WEB/website shop huy van/shophuyvan/apps/site-admin/src/login-20260714-content-account.js
- E:/WEB/website shop huy van/shophuyvan/apps/site-admin/src/setup-20260714-content-account.js
- E:/WEB/website shop huy van/shophuyvan/apps/site-admin/_worker.js
- E:/shophuyvan-analytics/docs/PROJECT-CURRENT-STATE.md

## Tests
- RED then GREEN: node scripts/test-website-content-auth.mjs
- node scripts/test-website-content-bootstrap.mjs: pass
- node scripts/test-website-content-contract.mjs: pass
- node scripts/test-website-product-posts.mjs: pass
- node scripts/test-website-content-media-policy.mjs: pass
- node --check for changed Worker and site-admin JavaScript: pass
- Scoped legacy auth caller scan for /api/admin/auth: no matches
- Scoped mojibake, file-size, and git diff checks: pass
- ECC Hook Bridge before-edit, after-edit, before-final: pass

## Verification
- Worker deployment e6c2d437-27c3-4e8b-b042-5efa88ebb14b is live; Admin Pages deployment https://5f276986.adminshophuyvan.pages.dev is live at admin.shophuyvan.vn.
- Direct and same-origin proxy /api/website-content/auth/status returned HTTP 200 with setupRequired true.
- Protected admin config returned HTTP 401 before login; invalid setup code returned the expected rejection and no user was created.
- Setup UI at admin.shophuyvan.vn/setup passed desktop 1366x900, tablet 820x1180, and mobile 390x844 with no horizontal overflow and no browser console errors.
- Actual account setup, authenticated login, and authenticated content save/publish remain pending user action because the user must choose and enter the new password.

## Blockers
- Waiting for the user to create the initial dedicated content-admin account. Do not request, capture, or inspect the user's password.

## Resume Prompt
Continue "Independent content-admin authentication" from this handoff. Re-read AGENTS.md, the relevant ShopHuyVan guards, and verify any drift-prone facts before editing or reporting pass.
