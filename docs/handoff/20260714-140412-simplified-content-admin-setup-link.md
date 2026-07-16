# Simplified one-time content-admin setup link

- Status: blocked
- Updated: 2026-07-14T07:04:12.385Z
- Repo: E:\shophuyvan-analytics
- Source file: 20260714-140412-simplified-content-admin-setup-link.md

## Summary
- Prepared a simpler setup screen: the one-time code is read from a URL fragment, removed from the visible address after page load, and never shown in the form.
- The initial account field defaults to admin@shophuyvan.com; the user only chooses and confirms a new password.
- Created immutable module setup-20260714-setup-link.js to avoid browser cache reuse, then removed the retired setup module after full-repo caller proof.
- The reported invalid-code problem was traced to Cloudflare ownership mismatch: Website profile is account 7f99645b54f99e54fbdc5189dc6309d1 while the current Worker configuration command targets account efe50fab1dd644088d681fb14a4838ae.

## Next Actions
- Obtain user confirmation for using the existing Analytics Cloudflare account that owns shophuyvan-website-content-api, or direction to move the Worker into the website account.
- After ownership is confirmed, rotate the one-time setup credential in the correct account, deploy apps/site-admin, and provide the setup link privately.
- Open the production setup link on desktop, tablet, and mobile; then let the user create the initial account without sharing the password.
- After successful account creation, verify one login and one harmless content save/publish, then remove the temporary bootstrap configuration.

## Files
- E:/WEB/website shop huy van/shophuyvan/apps/site-admin/setup.html
- E:/WEB/website shop huy van/shophuyvan/apps/site-admin/src/setup-20260714-setup-link.js
- E:/WEB/website shop huy van/shophuyvan/scripts/test-website-content-auth.mjs
- E:/WEB/website shop huy van/shophuyvan/workers/website-content-api/wrangler.toml
- E:/shophuyvan-analytics/docs/PROJECT-CURRENT-STATE.md

## Tests
- TDD RED: node scripts/test-website-content-auth.mjs failed before the simplified setup flow existed.
- TDD GREEN: node scripts/test-website-content-auth.mjs: pass
- node scripts/test-website-content-bootstrap.mjs: pass
- node scripts/test-website-content-contract.mjs: pass
- node --check apps/site-admin/src/setup-20260714-setup-link.js: pass
- UTF-8 scan and old-module caller scan: pass
- ECC Hook Bridge before-edit and after-edit: pass

## Verification
- No production deployment was made for the simplified link yet.
- Website profile wrangler whoami confirmed account 7f99645b54f99e54fbdc5189dc6309d1.
- The content Worker configuration listing attempted account efe50fab1dd644088d681fb14a4838ae and was rejected by the website token, proving the account mismatch.
- Previous deployed setup UI had passed desktop/tablet/mobile, but the new simplified link UI still needs production browser verification after deployment.

## Blockers
- Need user direction to use the Analytics Cloudflare account that currently owns the content Worker, or to migrate that Worker to the website Cloudflare account. Do not rotate the one-time setup credential or deploy until ownership is confirmed.
- Do not request, capture, or inspect the user's password.

## Resume Prompt
Continue "Simplified one-time content-admin setup link" from this handoff. Re-read AGENTS.md, the relevant ShopHuyVan guards, and verify any drift-prone facts before editing or reporting pass.
