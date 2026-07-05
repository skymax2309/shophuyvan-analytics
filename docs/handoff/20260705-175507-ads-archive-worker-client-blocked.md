# ADS Archive Worker and Main Worker client

- Status: blocked
- Updated: 2026-07-05T10:55:07.713Z
- Repo: E:\shophuyvan-analytics
- Source file: 20260705-175507-ads-archive-worker-client-blocked.md

## Summary
- Phase 7A completed locally: added apps/ads-archive-worker with HMAC-protected archive API, D1 index binding, R2 object binding, table/key allowlist, and idempotency.
- Generated and stored ADS archive HMAC signing value in profiles.local.json without logging the value.
- Phase 7A2 completed locally: added disabled-by-default Main Worker HMAC client and wired ADS retention to use it only when ADS_ARCHIVE_EXTERNAL_ENABLED=true plus URL/signing value are configured.
- Existing production behavior remains on LOG_R2/LOG_DB because the external ADS archive env vars are not enabled.
- Real deploy attempt for shv-ads-archive-api was blocked by Cloudflare API authentication error because the current ADS token lacks Account -> Workers Scripts -> Edit.

## Next Actions
- Add Account -> Workers Scripts -> Edit to the shophuyvan-ads-archive Cloudflare token or create a replacement token with D1:Edit, Workers R2 Storage:Edit, Account Settings:Read, and Workers Scripts:Edit.
- Deploy apps/ads-archive-worker with the ADS account token.
- Set Worker HMAC signing value from profiles.local.json without printing it.
- Run production /health and signed archive write/readback probe against shv-ads-archive-api.
- Only after ADS archive worker readback passes, enable Main Worker ADS_ARCHIVE_EXTERNAL_ENABLED and run dry-run/readback before any production ADS raw movement.

## Files
- apps/ads-archive-worker/package.json
- apps/ads-archive-worker/wrangler.toml
- apps/ads-archive-worker/src/index.js
- apps/worker-api/src/core/operations/ads-archive-client.js
- apps/worker-api/src/core/operations/d1-retention-ads-core.js
- scripts/test-ads-archive-worker.mjs
- scripts/test-d1-retention-ads-core.mjs
- docs/PROJECT-CURRENT-STATE.md
- docs/changelog.md
- profiles.local.json

## Tests
- node --check apps/ads-archive-worker/src/index.js: pass
- node scripts/test-ads-archive-worker.mjs: pass
- npx wrangler deploy --dry-run --config apps/ads-archive-worker/wrangler.toml: pass
- node --check apps/worker-api/src/core/operations/ads-archive-client.js: pass
- node --check apps/worker-api/src/core/operations/d1-retention-ads-core.js: pass
- node scripts/test-d1-retention-ads-core.mjs: pass
- node scripts/test-d1-retention-core.mjs: pass
- npx wrangler deploy --dry-run --config apps/worker-api/wrangler.toml: pass
- npx wrangler deploy --config apps/ads-archive-worker/wrangler.toml: blocked by Cloudflare API code 10000 due missing Workers Scripts Edit permission

## Verification
- No production ADS data movement was run.
- ADS D1/R2 resources were previously verified by API and Wrangler.
- ADS archive worker production deploy and health/readback are not verified because deploy is blocked by token permission.

## Blockers
- Current Cloudflare ADS token lacks Account -> Workers Scripts -> Edit, so Wrangler cannot create/update shv-ads-archive-api.

## Resume Prompt
Continue "ADS Archive Worker and Main Worker client" from this handoff. Re-read AGENTS.md, the relevant ShopHuyVan guards, and verify any drift-prone facts before editing or reporting pass.
