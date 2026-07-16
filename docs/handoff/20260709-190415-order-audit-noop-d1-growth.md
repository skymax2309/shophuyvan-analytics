# Order workflow audit no-op D1 growth fix

- Status: done
- Updated: 2026-07-09T12:04:15.655Z
- Repo: E:\shophuyvan-analytics
- Source file: 20260709-190415-order-audit-noop-d1-growth.md

## Summary
- Read current ShopHuyVan state and resumed the D1 growth audit.
- Changed Order/Status Core so skipped_no_change audit rows are not written by default; explicit auditNoChange=true still records them.
- Deployed Main Worker version af47497c-0a95-409f-88ac-f237e27fd608 to production with DB binding huyvan-analytics-db-cleanrepack-20260705.
- Production D1 readback at 2026-07-09 19:03 ICT showed skipped_total=216262, skipped_last_5m=0, and only applied rows after deploy.
- No D1 DELETE/cleanup, schema migration, marketplace live-write, Seller Center fallback, or Cloudflare resource deletion was performed.

## Next Actions
- Monitor order_workflow_mutation_audit for one normal import/status cycle to ensure skipped_no_change stays flat.
- If the user wants to shrink old D1 rows, run a separate confirmation-gated cleanup phase: snapshot/backup, dry-run, max-500-row batches, readback.
- Package-wide apps/worker-api npm test still has unrelated Product Core canonical-view assertion to resolve separately.

## Files
- apps/worker-api/src/core/orders/status-mutation-core.js
- scripts/test-order-workflow-guard.mjs
- docs/PROJECT-CURRENT-STATE.md
- docs/SHOPHUYVAN-PROJECT-SNAPSHOT.md
- docs/changelog.md

## Tests
- node --check apps/worker-api/src/core/orders/status-mutation-core.js: pass
- node --check scripts/test-order-workflow-guard.mjs: pass
- node scripts/test-order-workflow-guard.mjs: pass
- scoped git diff --check: pass with line-ending warnings only
- wrangler whoami: account efe50fab1dd644088d681fb14a4838ae
- wrangler deploy --dry-run: pass
- production deploy: version af47497c-0a95-409f-88ac-f237e27fd608

## Verification
- /api/core/health: HTTP 200
- /api/orders?limit=1: live Order Core data returned
- D1 read-only query 2026-07-09 19:03 ICT: total_rows=217760, skipped_total=216262, skipped_last_5m=0, size_after=393539584
- Minutes 19:00, 19:01, and 19:02 after deploy contained applied audit rows only

## Blockers
- Old skipped_no_change rows remain and need explicit operator confirmation before any cleanup/delete phase.
- Existing package-wide Product Core test failure is unrelated and not fixed in this scope.

## Resume Prompt
Continue "Order workflow audit no-op D1 growth fix" from this handoff. Re-read AGENTS.md, the relevant ShopHuyVan guards, and verify any drift-prone facts before editing or reporting pass.
