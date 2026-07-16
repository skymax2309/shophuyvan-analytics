# Public storefront PDP desktop and mobile split

- Status: in_progress
- Updated: 2026-07-12T05:46:16.231Z
- Repo: E:\shophuyvan-analytics
- Source file: 20260712-124616-storefront-pdp-desktop-mobile-split-plan.md

## Summary
- User chose two separately maintained customer interfaces for the product detail page: desktop for rapid comparison and purchase, mobile for one-hand shopping. Product, price, stock, variants, gallery, cart, and Zalo ordering remain shared.
- Layout plan: mobile is a media-first shopping flow with floating image controls, a compact product summary, vertically stacked details and reviews, a horizontal related-product rail, and a persistent thumb-friendly action bar. Desktop is a separate storefront header and two-column product workspace with thumbnail gallery, purchase information, clear desktop CTAs, and wider detail, review, and related-product sections.
- Both views render the same normalized public catalog fields: title, price and original price, discount, stock, gallery and video, rating, sold count, description, review projection, category, cart count, and Zalo ordering action. Mobile owns widths below 768px; desktop owns 768px and above, including the 820px tablet verification target.
- Resumed from the earlier handoff, rechecked the dirty worktree, and ran the website before-edit Hook Bridge. It passed with one existing console_log notice in apps/fe/src/frontend.js; no credential-like or debugger finding was reported. No PDP source, deployment, or browser verification has changed yet.

## Next Actions
- Create separate desktop and mobile PDP view and CSS owners, then reduce product.html to a stable page shell and shared scripts.
- Refactor ui-pdp.js dynamic targets and gallery rendering so both surfaces update without duplicate IDs, duplicate API requests, or divergent cart and Zalo behavior.
- Keep one client-side cart contract, one public Product and Warehouse catalog request, one review projection request, and no marketplace or Core write.
- Run syntax and focused storefront checks, then open the actual PDP at mobile 390x844, tablet 820x1180, and desktop 1366x900 before proposing deployment.

## Files
- E:\WEB\website shop huy van\shophuyvan\apps\fe\product.html
- E:\WEB\website shop huy van\shophuyvan\apps\fe\src\ui-pdp.js
- E:\WEB\website shop huy van\shophuyvan\apps\fe\src\lib\pdp-cart.js
- E:\WEB\website shop huy van\shophuyvan\apps\fe\src\lib\pdp-media.js
- E:\WEB\website shop huy van\shophuyvan\apps\fe\src\lib\pdp-gallery-thumbs.js
- E:\WEB\website shop huy van\shophuyvan\apps\fe\src\lib\pdp-pricing.js
- E:\WEB\website shop huy van\shophuyvan\apps\fe\src\lib\pdp-description-media.js
- E:\WEB\website shop huy van\shophuyvan\apps\fe\src\lib\pdp-reviews-summary.js
- E:\shophuyvan-analytics\docs\handoff\LATEST.md

## Tests
- Hook Bridge before-edit (website repo, standard): pass; one existing console_log notice in apps/fe/src/frontend.js.
- PDP source inspection: complete; no source tests run in this resumed session.

## Verification
- No local or production PDP browser verification has been performed in this resumed session.
- Desktop, tablet, and mobile acceptance remain pending after the split is implemented.

## Blockers
- None

## Resume Prompt
Continue "Public storefront PDP desktop and mobile split" from this handoff. Re-read AGENTS.md, the relevant ShopHuyVan guards, and verify any drift-prone facts before editing or reporting pass.
