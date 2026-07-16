# Content admin login cache refresh

- Status: needs_verification
- Updated: 2026-07-14T06:30:28.288Z
- Repo: E:\shophuyvan-analytics
- Source file: 20260714-133028-content-admin-login-cache-refresh.md

## Summary
- Verified live content-admin login route and Analytics auth compatibility.
- Found that script URLs with query parameters are redirected to the login HTML, so query cache busting is unsafe.
- Deployed immutable login and auth modules on the content-admin site.

## Next Actions
- User reloads admin.shophuyvan.vn/login and submits the saved credential without sharing it.
- If the response says the credential is invalid, get explicit approval before creating a separate content-admin account bootstrap flow.
- If approved, move content-admin authentication from the Analytics API to the website-content service and remove the compatibility dependency after production verification.

## Files
- E:/WEB/website shop huy van/shophuyvan/apps/site-admin/login.html
- E:/WEB/website shop huy van/shophuyvan/apps/site-admin/src/login-20260714-login-compat.js
- E:/WEB/website shop huy van/shophuyvan/apps/site-admin/src/auth-20260714-login-compat.js
- E:/shophuyvan-analytics/docs/PROJECT-CURRENT-STATE.md

## Tests
- node scripts/test-site-admin-login-compat.mjs: pass
- node scripts/test-website-product-posts.mjs: pass
- Syntax checks and scoped encoding/diff checks: pass
- ECC hooks before-edit, after-edit, before-final: pass

## Verification
- Deployed admin Pages: https://44bff912.adminshophuyvan.pages.dev
- Live /login?legacy=1 and the immutable login/auth module paths return HTTP 200 with the expected import chain.
- Mobile 390x844 login form has no horizontal overflow.
- No authenticated submission was performed because the saved credential was not read or transmitted by Codex.

## Blockers
- Need user to submit the saved credential or explicitly approve a new independent content-admin credential bootstrap.

## Resume Prompt
Continue "Content admin login cache refresh" from this handoff. Re-read AGENTS.md, the relevant ShopHuyVan guards, and verify any drift-prone facts before editing or reporting pass.
