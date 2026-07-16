# Public storefront PDP desktop and mobile split

- Status: done
- Updated: 2026-07-12T08:15:45.413Z
- Repo: E:\shophuyvan-analytics
- Source file: 20260712-151545-storefront-pdp-desktop-mobile-final.md

## Summary
- Implemented separate, maintainable PDP view owners: desktop storefront header and two-column workspace, mobile media-first flow with a thumb-friendly bottom action bar, and desktop ownership for the 820px tablet breakpoint.
- Shared one normalized public catalog payload and one behavior controller for price, stock, gallery, reviews, variants, cart badges, local cart, and Zalo order preparation. No marketplace or warehouse write was added.
- Moved presentation out of the original monolith into dedicated desktop, mobile, layout, controller, variant-modal, and CSS owners. Product descriptions now pass a tag and URL allowlist before rendering. Related-product images are URL-validated and escaped before their HTML is created.
- Final Pages deployment: https://e1968c89.shophuyvan1.pages.dev. Production readback from https://shophuyvan.vn/product?id=K185 returned 200 and served the final product-Mhf47QTo.js bundle.

## Next Actions
- No additional PDP work is required for the completed desktop and mobile split.
- For future PDP work, keep desktop-view.js and mobile-view.js presentation-only and keep shared data and purchase behavior in controller.js.
- Before any commit, reconcile the broad pre-existing dirty website worktree. Do not stage, revert, or delete unrelated storefront changes.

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
- E:\WEB\website shop huy van\shophuyvan\scripts\test-pdp-desktop-mobile-split.mjs

## Tests
- Hook Bridge before-edit, after-edit, and before-final: pass; the only notice is an existing console_log in apps/fe/src/frontend.js.
- node scripts/test-pdp-desktop-mobile-split.mjs: pass.
- node scripts/test-public-storefront-detach.mjs: pass.
- Vite production build: pass, 54 modules transformed.
- node --check for PDP entry, controller, views, modal, Zalo order, and reviews modules: pass.
- git diff --check: pass.
- Mojibake scan for changed PDP HTML, JS, and CSS: no match.
- All new PDP source and CSS owners are below 30KB.

## Verification
- Local real-data PDP checked at desktop 1366x900, tablet 820x1180, and mobile 390x844: no horizontal overflow.
- Desktop variant selection changed price and stock correctly, and adding an in-stock variant updated the local cart badge and closed the modal.
- Production https://shophuyvan.vn/product?id=K185 checked at desktop 1366x900, tablet 820x1180, and mobile 390x844: correct separate surface at each breakpoint, no horizontal overflow, and no clipped primary action.
- Production mobile variant modal opened, hid the bottom action bar, and restored it on close. Production console error count was 0 before the final related-image safety-only bundle update.
- Final production static readback returned 200 for the product page and final product bundle.

## Blockers
- The website worktree contains broad pre-existing modified and untracked files outside this PDP scope. They were preserved and were not staged, reverted, or deleted.

## Resume Prompt
Continue "Public storefront PDP desktop and mobile split" from this handoff. Re-read AGENTS.md, the relevant ShopHuyVan guards, and verify any drift-prone facts before editing or reporting pass.
