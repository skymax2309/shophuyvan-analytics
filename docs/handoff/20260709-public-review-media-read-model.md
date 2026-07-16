# Public storefront customer review/media read-model

- Status: done
- Updated: 2026-07-09T22:10:00+07:00
- Repo: E:\shophuyvan-analytics
- Website repo: E:\WEB\website shop huy van\shophuyvan

## Summary

- Added public-safe review read-model for website PDP at `GET /api/core/products/public-catalog/:id/reviews`.
- Worker owner: `apps/worker-api/src/core/products/public-site-review-core.js`.
- Website owner: `E:\WEB\website shop huy van\shophuyvan\apps\fe\src\lib\pdp-reviews-summary.js`.
- Review cards now render masked buyer name, marketplace source, rating, review text, image/video thumbnails, and lightbox.
- Public endpoint excludes raw marketplace payload, order id, full buyer name, and internal seller fields.

## Deploy

- Worker: `huyvan-worker-api` version `cade336b-df7e-4d0a-8650-888702b59649`.
- Website Pages: project `shophuyvan`, preview `https://c4b88802.shophuyvan1.pages.dev`, production `https://shophuyvan.vn`.

## Verification

- `node --check apps/worker-api/src/core/products/public-site-review-core.js`: pass.
- `node --check apps/worker-api/src/routes/core-data/index.js`: pass.
- `node scripts/test-public-product-reviews.mjs`: pass.
- `npm --prefix apps/worker-api test`: pass.
- `node --check apps/fe/src/lib/pdp-reviews-summary.js`: pass.
- `node --check apps/fe/src/ui-pdp.js`: pass.
- `npx vite build` from website `apps/fe`: pass.
- Worker production API readback:
  - K059: `matched_public_reviews`, `total=1`, `with_media=1`, masked buyer `th***e`, 2 images, 1 video.
  - Platform item `4848363969`: same K059 review.
  - K148: `empty_public_reviews`.
- Production browser verification with Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`:
  - K059 desktop `1365x900`, tablet `768x900`, mobile `400x848`: 1 review card, 3 media buttons, source note present, masked buyer present, no horizontal overflow.
  - Mobile lightbox click: image lightbox opened successfully.
  - K148 mobile: aggregate rating shown, no fake review cards, waiting copy shown.

## Evidence

- Claude route: `/api/open-provider-runtime`
- Claude account: `account_1`
- CDP: `9501`
- Bundle: `E:\shophuyvan-runtime\claude-briefs\public-review-pdp-20260709-213952.txt`
- Claude response: `E:\shophuyvan-runtime\claude-briefs\public-review-pdp-20260709-213952-response.txt`
- Screenshots:
  - `E:\shophuyvan-runtime\screenshots\pdp-review-desktop-1783609226598.png`
  - `E:\shophuyvan-runtime\screenshots\pdp-review-tablet-1783609237215.png`
  - `E:\shophuyvan-runtime\screenshots\pdp-review-mobile-1783609247848.png`
  - `E:\shophuyvan-runtime\screenshots\pdp-review-lightbox-1783609296022.png`
  - `E:\shophuyvan-runtime\screenshots\pdp-review-empty-k148-1783609325297.png`

## Files

- `apps/worker-api/src/core/products/public-site-review-core.js`
- `apps/worker-api/src/routes/core-data/index.js`
- `apps/worker-api/src/core/reviews/core.js`
- `scripts/test-public-product-reviews.mjs`
- `docs/PROJECT-CURRENT-STATE.md`
- `docs/SHOPHUYVAN-PROJECT-SNAPSHOT.md`
- `docs/features/marketplace-api.md`
- `docs/changelog.md`
- `E:\WEB\website shop huy van\shophuyvan\apps\fe\src\lib\pdp-reviews-summary.js`
- `E:\WEB\website shop huy van\shophuyvan\apps\fe\src\ui-pdp.js`
- `E:\WEB\website shop huy van\shophuyvan\apps\fe\product.html`

## Open Items

- Products such as K148 have aggregate review counts but no detailed public review rows yet. Next phase should extend or schedule Review Core sync coverage through marketplace API/import lanes, then website will show them automatically.
- TikTok connected seller review-image endpoint remains unconfirmed. Do not label TikTok review-image sync as official API until docs/permission are verified.
- Public media currently uses marketplace URLs directly. If hotlink expiry appears in production, add a proxy/cache lane through Worker/R2 before exposing at scale.

## Resume Prompt

Continue public storefront review/media sync coverage. Start from Review Core and marketplace API/import lane; do not scrape public storefront UI and do not expose raw marketplace payload. Verify production with K148 and another product that has detailed review media after sync.
