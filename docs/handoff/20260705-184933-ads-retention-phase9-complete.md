# ADS retention Phase 9 hourly default + campaign 30d

- Status: done
- Updated: 2026-07-05T11:49:33.869Z
- Repo: E:\shophuyvan-analytics
- Source file: 20260705-184933-ads-retention-phase9-complete.md

## Summary
- Phase 9 completed: hourly ADS raw older than 30 days now joins default daily D1 retention.
- Campaign raw default retention changed from 45 days to 30 days; 14 days was not enabled.
- Main Worker deployed from isolated staging snapshot to version 323a91df-7086-4728-ad9c-c76a23e4b9aa.
- No ADS live-write endpoint was called and no UI was changed.
- Production read-only D1 query found 0 campaign/hourly raw rows currently past 30 days, so deploy did not create a new business archive row immediately.

## Next Actions
- After the next daily cron run, verify ADS archive D1/R2 for any new real business archive row if new eligible data appears.
- Continue with non-ADS payload candidates only after separate confirmation: Order Analytics source_json, finance raw, or Product AI job payloads.

## Files
- apps/worker-api/src/core/operations/d1-retention-core.js
- apps/worker-api/src/core/operations/d1-retention-ads-core.js
- scripts/test-d1-retention-core.mjs
- scripts/test-d1-retention-ads-core.mjs
- docs/PROJECT-CURRENT-STATE.md
- docs/changelog.md

## Tests
- npm test in apps/worker-api: pass
- node scripts/test-d1-retention-core.mjs: pass
- node scripts/test-d1-retention-ads-core.mjs: pass
- node scripts/test-ads-archive-worker.mjs: pass
- node scripts/test-d1-capacity-monitor.mjs: pass
- Wrangler dry-run from staging snapshot: pass
- git diff --check: pass
- Hook after-edit and before-final: pass with only existing warnings

## Verification
- Main Worker version 323a91df-7086-4728-ad9c-c76a23e4b9aa deployed.
- POST /api/maintenance/d1-retention without token returned 401.
- GET /api/maintenance/d1-retention-status without token returned 401.
- ADS Archive Worker /health returned ok with D1/R2/signing bindings true.
- ADS archive D1 row count remained 2 probe rows / 149 bytes.
- Main D1 read-only query: campaign_30_rows=0, hourly_30_rows=0, changed_db=false, rows_written=0.
- Main D1 capacity: 401813504 bytes, 80.36 percent, 98186496 bytes remaining, warning.

## Blockers
- None

## Resume Prompt
Continue "ADS retention Phase 9 hourly default + campaign 30d" from this handoff. Re-read AGENTS.md, the relevant ShopHuyVan guards, and verify any drift-prone facts before editing or reporting pass.
