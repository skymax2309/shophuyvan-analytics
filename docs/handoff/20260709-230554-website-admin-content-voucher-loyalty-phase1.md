# Website admin content vouchers loyalty Phase 1

- Status: done
- Updated: 2026-07-09T16:05:54.300Z
- Repo: E:\shophuyvan-analytics
- Source file: 20260709-230554-website-admin-content-voucher-loyalty-phase1.md

## Summary
- Created a separate Website Content/Promotion/Loyalty Core for website-only posts, vouchers, voucher redemptions, and member points.
- Added admin routes under /api/site-admin/* and public read-only routes under /api/core/site/posts and /api/core/site/vouchers.
- Added the Website b?n h?ng admin page with desktop/mobile CSS split and sidebar navigation.
- Applied D1 schema to production and deployed Main Worker plus static FE.

## Next Actions
- Later: connect shophuyvan.vn public storefront to /api/core/site/posts and /api/core/site/vouchers.
- Later: add admin image upload/reorder manager if the shop wants manual control over post/landing media.
- Later: add confirmation-gated order/voucher/point redemption flow only after website ordering rules are finalized.

## Files
- apps/worker-api/src/core/site/site-content-core.js
- apps/worker-api/src/routes/site/index.js
- apps/worker-api/migrations/20260709_site_content_loyalty.sql
- apps/worker-api/src/routes/core-data/index.js
- apps/worker-api/src/worker-router/primary-routes.js
- apps/fe/pages/site-content.html
- apps/fe/js/site-content/site-content.js
- apps/fe/css/site-content/site-content-core.css
- apps/fe/css/site-content/site-content-desktop.css
- apps/fe/css/site-content/site-content-mobile.css
- docs/PROJECT-CURRENT-STATE.md

## Tests
- node --check for new Worker/UI files and touched routers: pass
- node scripts/test-site-content-core.mjs: pass
- node scripts/test-ui-design-system-guard.mjs: pass
- npm --prefix apps/worker-api test: pass
- scoped git diff --check: pass with line-ending warnings only
- Hook Bridge before-edit and after-edit: pass with pre-existing console_log warnings outside scope

## Verification
- D1 migration applied to huyvan-analytics-db-cleanrepack-20260705: 9 queries, 21 rows written, DB size about 395.23MB.
- Worker deployed: huyvan-worker-api version 05d59b61-1928-4014-8972-1ee31e3afab6.
- Static FE deployed: shophuyvan-analytics version e03cf1e4-56f3-44ce-9598-f65f5c516b3f.
- Public /api/core/site/posts and /api/core/site/vouchers returned HTTP 200 with empty arrays.
- Unauthenticated /api/site-admin/summary returned HTTP 401; authenticated admin profile returned HTTP 200 for summary/posts/vouchers.
- Production UI desktop/tablet/mobile passed, no login redirect, no horizontal overflow, and all three tabs switched correctly. Screenshots saved under E:\shophuyvan-runtime\verify\site-content-20260709.

## Blockers
- None

## Resume Prompt
Continue "Website admin content vouchers loyalty Phase 1" from this handoff. Re-read AGENTS.md, the relevant ShopHuyVan guards, and verify any drift-prone facts before editing or reporting pass.
