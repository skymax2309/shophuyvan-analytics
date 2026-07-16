# Website content admin login and mobile recovery

- Status: done
- Updated: 2026-07-15T11:48:50.189Z
- Repo: E:\shophuyvan-analytics
- Source file: 20260715-184850-website-content-admin-login-mobile.md

## Summary
- Dedicated website-content admin sign-in works at admin.shophuyvan.vn and no longer uses Analytics authentication.
- Fixed custom-domain production deployment, neutral /_shv API proxy, dedicated session scope, and cache-safe module and stylesheet paths.
- Removed temporary admin probe pages and redirects after scoped caller proof.
- Opened but did not submit the password form, so the operator can choose their own new password.

## Next Actions
- Use admin.shophuyvan.vn to manage website content and change the dedicated content-admin password when ready.
- If a browser looks stale, reload once; current admin entry and stylesheet use cache-safe paths.

## Files
- E:\WEB\website shop huy van\shophuyvan\apps\site-admin\_worker.js
- E:\WEB\website shop huy van\shophuyvan\apps\site-admin\index.html
- E:\WEB\website shop huy van\shophuyvan\apps\site-admin\assets\site-admin.css
- E:\WEB\website shop huy van\shophuyvan\apps\site-admin\_redirects
- E:\WEB\website shop huy van\shophuyvan\workers\website-content-api\src\website-auth.js
- E:\WEB\website shop huy van\shophuyvan\scripts\test-website-content-auth.mjs

## Tests
- node scripts/test-website-content-auth.mjs passed
- node scripts/test-website-content-bootstrap.mjs passed
- node scripts/test-website-content-contract.mjs passed
- node scripts/test-website-content-media-policy.mjs passed
- Scoped debug-route caller check passed

## Verification
- Custom-domain production Pages deployment https://86ee0938.adminshophuyvan.pages.dev verified
- Real Chrome sign-in completed with the dedicated content account; dashboard and password form loaded
- Fresh Chrome tab had no console warnings or errors
- Desktop 1366x900, tablet 820x1180, and mobile 390x844 had no page horizontal overflow

## Blockers
- Local Claude UI review runtime at 127.0.0.1:7096 was unavailable during the final CSS repair; production Chrome verification completed instead.

## Resume Prompt
Continue "Website content admin login and mobile recovery" from this handoff. Re-read AGENTS.md, the relevant ShopHuyVan guards, and verify any drift-prone facts before editing or reporting pass.
