# Website content-admin clean rebuild

- Status: done
- Updated: 2026-07-16T02:50:27.761Z
- Repo: E:\shophuyvan-analytics
- Source file: 20260716-095027-website-content-admin-clean-rebuild.md

## Summary
- Rebuilt only apps/site-admin from a clean direct-login baseline.
- Removed the dated compatibility admin modules and retired login/setup pages from the new admin app.
- Retained only dedicated website-content data and media access through the same-origin /_cms proxy.
- Added brand, banner, product-post, desktop menu and price-filter, media-library, publish and password-change workspaces.
- Added cache-safe root delivery and immutable clean-v2 admin asset entry URLs.
- Refreshed the dedicated content-editor sign-in and revoked prior sessions for that account.

## Next Actions
- Operator signs in at https://admin.shophuyvan.vn/ and changes the temporary sign-in phrase from the Password change screen.
- Use the content workspaces to add managed banner images and product posts, then publish when ready.

## Files
- E:\WEB\website shop huy van\shophuyvan\apps\site-admin\_worker.js
- E:\WEB\website shop huy van\shophuyvan\apps\site-admin\index.html
- E:\WEB\website shop huy van\shophuyvan\apps\site-admin\_headers
- E:\WEB\website shop huy van\shophuyvan\apps\site-admin\assets\content-admin.css
- E:\WEB\website shop huy van\shophuyvan\apps\site-admin\src\content-admin.js
- E:\WEB\website shop huy van\shophuyvan\apps\site-admin\src\content-admin-api.js
- E:\WEB\website shop huy van\shophuyvan\scripts\test-website-content-auth.mjs
- docs\PROJECT-CURRENT-STATE.md

## Tests
- node --check apps/site-admin worker and client modules: pass
- node scripts/test-website-content-auth.mjs: pass
- node scripts/test-website-product-posts.mjs: pass
- node scripts/test-website-content-bootstrap.mjs: pass
- node scripts/test-website-content-contract.mjs: pass
- node scripts/test-website-content-media-policy.mjs: pass
- node scripts/test-website-content-banner-visuals.mjs: pass
- Scoped diff, size and hook checks: pass

## Verification
- Custom-domain Pages production deployed from the website profile after account verification.
- Direct sign-out then direct sign-in succeeded in Chrome with no console warning or error.
- Brand, Banner, Product posts, Menu and price filters, Media library, publish overview and Password change views opened successfully.
- No horizontal overflow at mobile 390x844, tablet 820x1180 or desktop 1366x900.

## Blockers
- None

## Resume Prompt
Continue "Website content-admin clean rebuild" from this handoff. Re-read AGENTS.md, the relevant ShopHuyVan guards, and verify any drift-prone facts before editing or reporting pass.
