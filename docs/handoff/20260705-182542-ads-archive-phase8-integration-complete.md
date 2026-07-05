# ADS archive split - Phase 8 cross-account integration complete

- Status: in_progress
- Updated: 2026-07-05T11:25:42.983Z
- Repo: E:\shophuyvan-analytics
- Source file: 20260705-182542-ads-archive-phase8-integration-complete.md

## Summary
- Phase 7 dedicated ADS Archive Worker is deployed and production-verified.
- Phase 8A deployed the Main Worker cross-account client from an isolated 284-file hash-verified snapshot while the external flag was false.
- Main Worker received the archive URL, HMAC signing value, and explicit disabled flag without logging their values.
- Phase 8B canary through putExternalAdsArchiveObject passed remote D1 index, R2 object, and SHA-256 readback.
- External ADS archive is now enabled on Main Worker active version 8dd0db15-f8e0-4e7d-9d09-95b8fdab1a28.
- Live read-only D1 query found zero ADS business rows currently past the configured 30, 45, or 90 day thresholds, so enable moved zero real rows.

## Next Actions
- Decide whether hourly ADS raw older than 30 days should join the daily retention cron.
- Decide whether campaign raw default should be reduced from 45 days to 30 days; do not reduce to 14 days without separate confirmation.
- After the next eligible daily retention run, verify a real archive pointer in ADS D1/R2 and remeasure Main D1.

## Files
- apps/ads-archive-worker/src/index.js
- apps/worker-api/src/core/operations/ads-archive-client.js
- apps/worker-api/src/core/operations/d1-retention-ads-core.js
- apps/worker-api/src/core/operations/d1-retention-core.js
- docs/PROJECT-CURRENT-STATE.md
- docs/changelog.md
- profiles.local.json

## Tests
- node --check ADS archive client and retention files: pass
- node scripts/test-d1-retention-ads-core.mjs: pass
- node scripts/test-d1-retention-core.mjs: pass
- Main Worker Wrangler dry-run from isolated snapshot: pass
- Main Worker production maintenance auth readback: 401 pass
- Main client canary remote D1/R2/hash readback: pass
- Live D1 threshold query: changes=0 and rows_written=0

## Verification
- ADS Archive Worker active version 17cb778b-e098-4a31-acd0-53c1c02fe272
- Main Worker code deploy version bf901a5e-cfec-4f9f-a3c9-651230f8eb46
- Main Worker final enabled version 8dd0db15-f8e0-4e7d-9d09-95b8fdab1a28
- Canary archive id ee3fbc8d-5cc9-4783-94ea-4079e8c7e2d6
- ADS archive D1 contains two probe rows and no real ADS business archive row yet

## Blockers
- None

## Resume Prompt
Continue "ADS archive split - Phase 8 cross-account integration complete" from this handoff. Re-read AGENTS.md, the relevant ShopHuyVan guards, and verify any drift-prone facts before editing or reporting pass.
