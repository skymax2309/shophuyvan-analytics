# ShopHuyVan Analytics — Active Plan

Updated: 2026-09-06

## Current objective
Reduce D1 rows-read on measured production hotpaths without changing Core ownership, retention semantics, marketplace write behavior, or deleting additive indexes.

## Accepted checkpoints
- MAIN Phase 2: PASS from clean post-reset production evidence.
- ADS Phase 3: PASS for bounded 7-day metrics + fail-closed automation safety; ADS remains dry-run until separately authorized for live-write.
- ADS campaign retention hotpath: additive partial index deployed and selector verified with production index/readback evidence.

## Current lane — MAIN push sync queue retention
1. Preserve `14`-day retention, terminal statuses `done/log_only/skipped`, batch size `100`, and verified archive-before-delete semantics.
2. Optimize only the old-terminal-row selector on `marketplace_push_sync_queue` using an additive index whose expression exactly matches the existing effective timestamp expression.
3. Keep existing worktree changes untouched; add a focused migration and regression guard.
4. Run ECC hooks, syntax/regression tests, `git diff --check`, and Graphify affected-node review.
5. Production gate: exact managed profile `DuAn_shophuyvan-analytics`; no OAuth fallback.
6. Apply additive MAIN D1 index only after profile/account gate passes; do not delete business rows merely to benchmark.
7. Verify remote index SQL, EXPLAIN, one bounded read-only selector, then refresh InfraGuard after natural runtime/retention activity.
8. Roll back Worker only for a proven code regression; additive indexes remain unless separately proven harmful.

## Next measured lanes
Continue from the next highest InfraGuard rows-read/query offender after this lane is production-verified. Do not optimize by guesswork.
