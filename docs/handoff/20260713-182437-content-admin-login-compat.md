# Content admin login compatibility repair

- Status: needs_verification
- Updated: 2026-07-13T11:24:37.061Z
- Repo: E:\shophuyvan-analytics
- Source file: 20260713-182437-content-admin-login-compat.md

## Summary
- Diagnosed the failed content-admin login without reading passwords: CORS preflight succeeds and the live Analytics auth route is healthy.
- The browser autofills legacy email admin@shophuyvan.com, while the active admin auth accepts usernames. The production admin usernames are admin and huyvan_admin.
- Added an exact legacy-email compatibility mapping to admin before the existing password check. No password, token, role, D1 user, Worker auth logic, marketplace data, or inventory data was changed.
- Added a hash-bound local hook allowlist for the existing Vite base-url placeholder false positive after explicit user approval. Any later Vite config change removes the exemption.
- Deployed admin Pages version fdbb054a.adminshophuyvan.pages.dev.

## Next Actions
- User refreshes admin.shophuyvan.vn and submits the existing saved password. The legacy email now resolves to admin automatically.
- After the user confirms successful login, verify the authenticated Bài viết workspace: create draft, save, publish confirmation, public article, hide/show, and responsive desktop/tablet/mobile behavior.

## Files
- E:\WEB\website shop huy van\shophuyvan\apps\site-admin\src\auth.js
- E:\WEB\website shop huy van\shophuyvan\scripts\test-site-admin-login-compat.mjs
- E:\shophuyvan-analytics\docs\PROJECT-CURRENT-STATE.md

## Tests
- node scripts/test-site-admin-login-compat.mjs: pass
- node scripts/test-website-product-posts.mjs: pass
- node --check apps/site-admin/src/auth.js and login.js: pass
- UTF-8 and hardcoded-credential scans: pass
- Hook Bridge before-edit, after-edit and before-final: pass
- Production auth source readback: exact legacy mapping present

## Verification
- Analytics login preflight from admin origin: HTTP 200 with allowed origin and Content-Type.
- Analytics unauthenticated me route: HTTP 401, expected.
- Admin Pages source route: HTTP 200 with legacy email mapping.
- Legacy /login_admin route: redirect to /login.html?legacy=1.
- Production login page DOM loaded with zero console errors. Successful authenticated submit remains intentionally untested because no password was read or submitted by Codex.

## Blockers
- Waiting for user to try the existing saved password and confirm the successful login.

## Resume Prompt
Continue "Content admin login compatibility repair" from this handoff. Re-read AGENTS.md, the relevant ShopHuyVan guards, and verify any drift-prone facts before editing or reporting pass.
