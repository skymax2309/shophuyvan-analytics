# Worker Product Knowledge query and D1 no-op audit follow-up

- Status: done
- Updated: 2026-07-09T12:58:01.440Z
- Repo: E:\shophuyvan-analytics
- Source file: 20260709-195801-worker-product-knowledge-query-order-audit-followup.md

## Summary
- Resolved the Worker package test failure by moving Product Knowledge list/summary reads into apps/worker-api/src/core/products/product-knowledge-query-core.js and passing canonical/search/source/quality/attention filters from product-core routes.
- Kept product-core-workflow.js under 30KB and updated Product AI job context to use the new query Core owner.
- Fixed Order Core sync completeness so TikTok pending settlement is reported before generic missing-detail status.
- Deployed Main Worker version 40869097-c2db-46e6-aebb-6c4468357a11.
- Read-only D1 audit after several cron cycles showed skipped_no_change still flat: skipped_total=216262, skipped_last_15m=0 at 2026-07-09 19:41 ICT. No D1 cleanup/delete was performed.

## Next Actions
- If the user wants to shrink old D1 rows, run a separate confirmation-gated cleanup phase with snapshot/backup, dry-run, max-500-row batches, and readback.
- For authenticated Product Core knowledge production readback, provide or configure a Product Core service token; unauthenticated production route currently returns 401 as expected.
- Continue public website/UI work as a separate phase if requested.

## Files
- apps/worker-api/src/core/products/product-knowledge-query-core.js
- apps/worker-api/src/core/products/product-core-workflow.js
- apps/worker-api/src/routes/product-core/index.js
- apps/worker-api/src/core/products/product-ai-job-context.js
- apps/worker-api/src/core/orders/read-core.js
- apps/worker-api/src/core/orders/status-mutation-core.js
- scripts/test-order-workflow-guard.mjs
- docs/PROJECT-CURRENT-STATE.md
- docs/SHOPHUYVAN-PROJECT-SNAPSHOT.md
- docs/changelog.md

## Tests
- npm test --prefix apps/worker-api: pass after docs update
- node scripts/test-product-core-workflow.mjs: pass
- node scripts/test-order-sync-completeness.mjs: pass
- node scripts/test-order-workflow-guard.mjs: pass
- node scripts/test-endpoint-first-guard.mjs: pass
- scoped git diff --check: pass with line-ending warnings only
- wrangler whoami: account efe50fab1dd644088d681fb14a4838ae
- wrangler deploy --dry-run: pass
- production deploy: version 40869097-c2db-46e6-aebb-6c4468357a11

## Verification
- /api/core/health: HTTP 200 after deploy
- /api/product-core/knowledge without token: HTTP 401 product_core_auth_required, expected protected route behavior
- D1 read-only query at 2026-07-09 19:41 ICT: total_rows=217795, skipped_total=216262, skipped_last_15m=0, latest_created_at=2026-07-09 19:41:24, size_after=394432512
- Latest audit rows after deploy were applied/blocked, not new skipped_no_change rows

## Blockers
- Authenticated Product Core knowledge production readback was not run because local profile did not contain a Product Core service token.
- Old skipped_no_change rows remain and need explicit operator confirmation before any cleanup/delete phase.

## Resume Prompt
Continue "Worker Product Knowledge query and D1 no-op audit follow-up" from this handoff. Re-read AGENTS.md, the relevant ShopHuyVan guards, and verify any drift-prone facts before editing or reporting pass.
