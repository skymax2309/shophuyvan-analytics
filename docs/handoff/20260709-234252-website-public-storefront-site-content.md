# Website public storefront site content hookup

- Status: done
- Updated: 2026-07-09T23:42:52+07:00
- Analytics repo: E:\shophuyvan-analytics
- Website repo: E:\WEB\website shop huy van\shophuyvan

## Summary
- Connected the public `shophuyvan.vn` homepage to the Main System public Website Content routes for posts and vouchers.
- Added a blue/white homepage band that stays hidden while public posts/vouchers are empty, so the live page has no blank panel.
- Added a minimal public post detail page that reads `/api/core/site/posts/:slug` for future published posts.
- Kept storefront ordering via Zalo; no login/member auth, checkout, marketplace live-write, or Seller Center fallback was added.

## Claude Review Evidence
- Runtime route: `POST /api/open-provider-runtime`
- Account: `account_5`
- CDP port: `9505`
- Bundle: `E:\shophuyvan-runtime\claude-briefs\storefront-site-content-20260709\brief.txt`
- Screenshots: `before-desktop.png`, `before-mobile.png`
- Response artifact: `E:\shophuyvan-runtime\claude-briefs\storefront-site-content-20260709\claude_response.txt`
- Conversation: `https://claude.ai/chat/9bcec3af-dc40-4aae-bc2e-7114877ec1b2`

## Files
- `E:\WEB\website shop huy van\shophuyvan\apps\fe\index.html`
- `E:\WEB\website shop huy van\shophuyvan\apps\fe\src\site-content-home.js`
- `E:\WEB\website shop huy van\shophuyvan\apps\fe\src\lib\voucher-card.js`
- `E:\WEB\website shop huy van\shophuyvan\apps\fe\src\lib\post-card.js`
- `E:\WEB\website shop huy van\shophuyvan\apps\fe\post.html`
- `E:\WEB\website shop huy van\shophuyvan\apps\fe\src\site-post-detail.js`
- `E:\WEB\website shop huy van\shophuyvan\scripts\test-public-storefront-detach.mjs`
- `docs/PROJECT-CURRENT-STATE.md`

## Tests
- `node --check` for new storefront modules: pass
- `node scripts/test-public-storefront-detach.mjs`: pass
- Scoped mojibake scan on new/touched storefront files: pass
- Hook Bridge before-edit/after-edit: pass
- Local browser empty-state desktop/mobile: pass
- Local browser mocked voucher/post layout desktop/mobile: pass
- Local browser mocked post detail desktop/mobile: pass

## Deploy
- Cloudflare Pages account: `7f99645b54f99e54fbdc5189dc6309d1`
- Pages project: `shophuyvan`
- Preview URL: `https://85e9f637.shophuyvan1.pages.dev`
- Custom domain verified: `https://shophuyvan.vn`

## Production Verification
- `https://shophuyvan.vn/?codex_site_content_verify=20260709-*` included `/src/site-content-home.js` and `id="site-content"`.
- Public posts route returned HTTP 200 with empty arrays.
- Public vouchers route returned HTTP 200 with empty arrays.
- Desktop `1440x900`, tablet `820x1180`, and mobile `390x844` passed with no console errors, no failed requests, no horizontal overflow, and `#site-content` hidden because public content is currently empty.
- `/post.html` passed desktop/mobile missing-slug state with no console errors and no horizontal overflow.
- Screenshots saved under `E:\shophuyvan-runtime\claude-briefs\storefront-site-content-20260709\`.

## Next Actions
- Create/publish real website posts and active website vouchers in Main System admin; the public homepage will render them automatically.
- Later: add richer post SEO and post listing page only after there is real content to manage.
- Later: add confirmation-gated voucher/point redemption flow only after website ordering rules are finalized.

## Blockers
- None.

## Resume Prompt
Continue "Website public storefront site content hookup" from this handoff. Re-read AGENTS.md, ShopHuyVan UI guards, and verify live `shophuyvan.vn` plus public Core routes before making further changes.
