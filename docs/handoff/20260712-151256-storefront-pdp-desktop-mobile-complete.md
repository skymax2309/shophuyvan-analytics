# Public storefront PDP desktop and mobile split

- Status: done
- Updated: 2026-07-12T08:12:56.226Z
- Repo: E:\shophuyvan-analytics
- Source file: 20260712-151256-storefront-pdp-desktop-mobile-complete.md

## Summary
- Implemented two separately owned customer PDP interfaces. Desktop uses a storefront header and two-column product workspace; mobile uses a media-first flow with a thumb-friendly bottom action bar. Tablet 820px follows the desktop owner.
- Kept one normalized product payload and shared behavior for price, stock, gallery, review projection, cart, variants, cart badges, and Zalo order preparation. No marketplace or warehouse write was added.
- Moved presentation ownership out of the single product.html and ui-pdp.js files into dedicated desktop, mobile, layout, controller, modal, and CSS files. Product descriptions are sanitized before rendering; reviews no longer expose internal implementation wording.
- Deployed the static storefront to Cloudflare Pages project shophuyvan. Deployment: https://217fca92.shophuyvan1.pages.dev. The live custom domain https://shophuyvan.vn/product?id=K185 served the new PDP and real catalog data.

## Next Actions
- No further PDP implementation is required for this split.
- If another storefront change is requested, preserve the two view owners and keep data and purchase behavior shared in the PDP controller.
- Before any commit, reconcile the broader pre-existing dirty worktree; do not stage or revert unrelated storefront changes.

## Files
- E:\WEB\website shop huy van\shophuyvan\apps\fe\product.html
- E:\WEB\website shop huy van\shophuyvan\apps\fe\src\ui-pdp.js
- E:\WEB\website shop huy van\shophuyvan\apps\fe\src\pdp\desktop-view.js
- E:\WEB\website shop huy van\shophuyvan\apps\fe\src\pdp\mobile-view.js
- E:\WEB\website shop huy van\shophuyvan\apps\fe\src\pdp\layout.js
- E:\WEB\website shop huy van\shophuyvan\apps\fe\src\pdp\controller.js
- E:\WEB\website shop huy van\shophuyvan\apps\fe\src\pdp\variant-modal.js
- E:\WEB\website shop huy van\shophuyvan\apps\fe\assets\pdp-base.css
- E:\WEB\website shop huy van\shophuyvan\apps\fe\assets\pdp-desktop.css
- E:\WEB\website shop huy van\shophuyvan\apps\fe\assets\pdp-mobile.css
- E:\WEB\website shop huy van\shophuyvan\apps\fe\src\lib\zalo-order.js
- E:\WEB\website shop huy van\shophuyvan\apps\fe\src\lib\pdp-reviews-summary.js

## Tests
- Hook Bridge before-edit, after-edit, and before-final: pass; the only notice is an existing console_log in apps/fe/src/frontend.js.
- node scripts/test-public-storefront-detach.mjs: pass.
- Vite production build: pass, 54 modules transformed.
- node --check for PDP entry, controller, views, modal, Zalo order, and reviews modules: pass.
- git diff --check: pass.
- Mojibake scan for changed PDP HTML, JS, and CSS: no match.
- All new PDP source and CSS owners are below 30KB.

## Verification
- Local real-data PDP verified at desktop 1366x900, tablet 820x1180, and mobile 390x844: no horizontal overflow.
- Desktop variant selection changed price and stock correctly, and adding an in-stock variant updated the local cart badge and closed the modal.
- Production https://shophuyvan.vn/product?id=K185 verified at desktop 1366x900, tablet 820x1180, and mobile 390x844: correct separate surface at each breakpoint, no horizontal overflow, no clipped primary action.
- Production mobile variant modal opened, hid the bottom action bar, and restored it on close. Production console error count: 0.

## Blockers
- The website worktree contains broad pre-existing modified and untracked files outside this PDP scope. They were preserved and were not staged, reverted, or deleted.

## Resume Prompt
Continue "Public storefront PDP desktop and mobile split" from this handoff. Re-read AGENTS.md, the relevant ShopHuyVan guards, and verify any drift-prone facts before editing or reporting pass.
