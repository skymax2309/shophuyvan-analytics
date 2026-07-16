# Website product-content workspace

- Status: needs_verification
- Updated: 2026-07-16T11:07:00.156Z
- Repo: E:\shophuyvan-analytics
- Source file: 20260716-180700-website-product-content-workspace.md

## Summary
- Replaced the misleading B?i vi?t operator workspace with S?n ph?m website.
- Added website-only product name, main/additional images, short/detail description, category, classification, direct HTTPS MP4/WebM video and display-price fields.
- Added safe public rendering for category, display price, classification and direct video without writing marketplace, Product/Warehouse, SKU, inventory or Analytics data.
- Deployed website-content Worker d35200a8-09a1-4714-bc66-37745cc2096d, Admin Pages 52b81653.adminshophuyvan.pages.dev and Storefront Pages 54c8c882.shophuyvan1.pages.dev.

## Next Actions
- Sign in with the operator's current content-admin password and create or open one real website product.
- Save and publish it, then verify its public detail page shows category, display price, classification, images and video.
- If a real product price must also change on the marketplace, use Product/Warehouse Core separately; do not treat the website display-price field as marketplace pricing.

## Files
- E:\WEB\website shop huy van\shophuyvan\apps\site-admin\src\content-admin.js
- E:\WEB\website shop huy van\shophuyvan\workers\website-content-api\src\posts\post-contract.js
- E:\WEB\website shop huy van\shophuyvan\workers\website-content-api\src\posts\post-store.js
- E:\WEB\website shop huy van\shophuyvan\workers\website-content-api\src\index.js
- E:\WEB\website shop huy van\shophuyvan\apps\fe\src\site-post-detail.js

## Tests
- node scripts/test-website-content-auth.mjs: pass
- node scripts/test-website-product-posts.mjs: pass
- node scripts/test-website-content-bootstrap.mjs: pass
- node scripts/test-website-content-contract.mjs: pass
- node scripts/test-website-content-media-policy.mjs: pass
- node scripts/test-website-content-banner-visuals.mjs: pass
- node --check changed modules: pass
- after-edit hook and scoped diff/file-size checks: pass

## Verification
- Production source readback confirmed clean-v3 admin product fields and storefront product-detail v2 bundle.
- Admin login shell passed mobile 390x844, tablet 820x1180 and desktop 1366x900 without horizontal overflow.
- Authenticated product-editor click-through is pending because the earlier temporary password returned 401; no reset was performed.

## Blockers
- Need the operator's current content-admin password or an already signed-in browser session to verify create/save/publish using a real product without creating test content.

## Resume Prompt
Continue "Website product-content workspace" from this handoff. Re-read AGENTS.md, the relevant ShopHuyVan guards, and verify any drift-prone facts before editing or reporting pass.
