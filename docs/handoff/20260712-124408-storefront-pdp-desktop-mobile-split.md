# Public storefront PDP desktop and mobile split

- Status: in_progress
- Updated: 2026-07-12T05:44:08.832Z
- Repo: E:\shophuyvan-analytics
- Source file: 20260712-124408-storefront-pdp-desktop-mobile-split.md

## Summary
- User chose two separately maintained customer interfaces for the product detail page: desktop for rapid comparison and purchase, mobile for one-hand shopping. Product, price, stock, variants, gallery, cart, and Zalo ordering must remain shared.
- Verified the active workspace is E:\WEB\website shop huy van\shophuyvan. The storefront continues to read the normalized public Product and Warehouse catalog; no marketplace or Core write is in scope.
- Read the PDP source and current storefront ownership rules. The current product.html is one responsive surface with desktop media-query overrides, and ui-pdp.js targets one set of unique DOM IDs. Existing PDP support modules already include media, gallery thumbnails, pricing, cart, description media, and reviews.
- No PDP source file, deployment, or browser verification was changed in this resumed session. This handoff records the agreed direction before implementation.

## Next Actions
- Run the website repo before-edit hook, preserve the existing dirty worktree, and create a short layout note before code changes.
- Split the customer PDP presentation into separately owned desktop and mobile view modules and separate CSS owners; keep shared data rendering and purchase behavior in ui-pdp.js or focused shared helpers.
- Give each surface its own header, media treatment, information hierarchy, description, review, related-product, and CTA layout while using one normalized product payload and one cart and Zalo action contract.
- Refactor dynamic rendering so titles, price, stock, media, description, reviews, related products, cart badge, and actions update both surfaces without duplicate IDs or duplicate requests.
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
- E:\shophuyvan-analytics\docs\PROJECT-CURRENT-STATE.md
- E:\shophuyvan-analytics\docs\SHOPHUYVAN-PROJECT-SNAPSHOT.md

## Tests
- Inspected git status and PDP source structure only; no source tests run in this resumed session.
- No before-edit hook has run because this session has not changed code.

## Verification
- No local or production PDP browser verification has been performed in this resumed session.
- Desktop, tablet, and mobile acceptance remain pending after the split is implemented.

## Blockers
- None

## Resume Prompt
Continue "Public storefront PDP desktop and mobile split" from this handoff. Re-read AGENTS.md, the relevant ShopHuyVan guards, and verify any drift-prone facts before editing or reporting pass.
