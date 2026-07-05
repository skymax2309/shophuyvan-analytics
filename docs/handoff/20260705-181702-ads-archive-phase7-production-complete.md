# ADS archive split - Phase 7 production complete

- Status: in_progress
- Updated: 2026-07-05T11:17:02.198Z
- Repo: E:\shophuyvan-analytics
- Source file: 20260705-181702-ads-archive-phase7-production-complete.md

## Summary
- Phase 7A and 7A2 local implementation remain complete: dedicated ADS Archive Worker plus disabled-by-default Main Worker signed client.
- Phase 7B production is complete: Cloudflare token includes Workers Scripts Edit, Worker deployed, and HMAC signing value uploaded.
- Production health passed with D1, R2, and signing bindings present.
- Safe signed setup probe passed create, idempotent replay, API readback, remote D1 readback, and remote R2 SHA-256 readback.
- No real ADS raw/history row was moved; Main Worker external archive flag remains disabled.

## Next Actions
- Prepare a scoped Main Worker deployment containing only the ADS archive client and retention integration.
- Configure ADS_ARCHIVE_API_URL and HMAC signing value on Main Worker while keeping the external flag disabled for the first deploy.
- Enable a small canary/dry-run, verify archive readback, then decide the first guarded real ADS retention batch.

## Files
- apps/ads-archive-worker/src/index.js
- apps/ads-archive-worker/wrangler.toml
- apps/worker-api/src/core/operations/ads-archive-client.js
- apps/worker-api/src/core/operations/d1-retention-ads-core.js
- docs/PROJECT-CURRENT-STATE.md
- docs/changelog.md
- profiles.local.json

## Tests
- Wrangler whoami: ADS account 0af62f8ed73f84c95453102139345d6f
- Wrangler deployments list: active version 17cb778b-e098-4a31-acd0-53c1c02fe272
- GET /health: pass
- Unsigned archive request: 401 pass
- Signed create/readback/idempotent replay: pass
- Remote D1 index readback: pass
- Remote R2 object readback and SHA-256 match: pass

## Verification
- Worker URL: https://shv-ads-archive-api.chihuy239122.workers.dev
- Setup probe archive id f3571a72-d5bf-48f2-872a-1256e75cc849
- D1 probe table size after schema and one row: 32768 bytes
- R2 probe object: 58 bytes and hash matched D1 index
- Chrome token permission update was completed earlier; later read-only tab listing timed out, but HTTPS and Wrangler production checks passed

## Blockers
- None

## Resume Prompt
Continue "ADS archive split - Phase 7 production complete" from this handoff. Re-read AGENTS.md, the relevant ShopHuyVan guards, and verify any drift-prone facts before editing or reporting pass.
