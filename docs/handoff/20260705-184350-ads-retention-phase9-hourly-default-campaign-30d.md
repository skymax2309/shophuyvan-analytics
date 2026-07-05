# ADS retention Phase 9 hourly default + campaign 30d

- Status: in_progress
- Updated: 2026-07-05T11:43:50.216Z
- Repo: E:\shophuyvan-analytics
- Source file: 20260705-184350-ads-retention-phase9-hourly-default-campaign-30d.md

## Summary
- Re-read ShopHuyVan guards, project docs, latest handoff, and D1 memory before editing.
- Added tests proving hourly ADS raw joins default daily retention and campaign raw default uses 30 days.
- Changed d1-retention-core.js so ads_hourly_snapshots runs with default lanes.
- Changed d1-retention-ads-core.js campaign raw default retention from 45 to 30 days.
- Local retention tests and scoped syntax checks passed. Production deploy/readback still pending.

## Next Actions
- Run after-edit hook and broader verification.
- Run Worker dry-run from an isolated staging snapshot.
- Deploy Main Worker if account/profile checks pass.
- Verify production maintenance auth lock, ADS archive health/count, and D1 capacity.

## Files
- apps/worker-api/src/core/operations/d1-retention-core.js
- apps/worker-api/src/core/operations/d1-retention-ads-core.js
- scripts/test-d1-retention-core.mjs
- scripts/test-d1-retention-ads-core.mjs
- docs/PROJECT-CURRENT-STATE.md
- docs/changelog.md

## Tests
- node scripts/test-d1-retention-core.mjs: pass after expected TDD failure
- node scripts/test-d1-retention-ads-core.mjs: pass after expected TDD failure
- node --check apps/worker-api/src/core/operations/d1-retention-core.js: pass
- node --check apps/worker-api/src/core/operations/d1-retention-ads-core.js: pass

## Verification
- No production deploy/readback yet in this handoff.
- No ADS live-write endpoint was called.

## Blockers
- None

## Resume Prompt
Continue "ADS retention Phase 9 hourly default + campaign 30d" from this handoff. Re-read AGENTS.md, the relevant ShopHuyVan guards, and verify any drift-prone facts before editing or reporting pass.
