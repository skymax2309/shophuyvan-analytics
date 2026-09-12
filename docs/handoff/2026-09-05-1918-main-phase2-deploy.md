# MAIN Phase 2 D1 hotpath production rollout

- Status: production_verification
- Updated: 2026-09-05 19:18 +07:00
- Repo: E:\ShopHuyVan\analytics

## Summary

- CorePilot Admin live MCP runtime `cloudflare-local` v1.2.0 exposes explicit `profile`; the current ChatGPT connector surface is stale, so all MAIN Cloudflare operations in this rollout are routed through the live Admin MCP hub with explicit managed profile.
- Credential gate PASS: `profile=DuAn_shophuyvan-analytics`, `authMode=managed-profile`, account `efe50fab1dd644088d681fb14a4838ae`. OAuth was not used.
- InfraGuard baseline before production mutation: MAIN today `rowsRead=3,656,636`, `rowsWritten=31,005`, `readQueries=59,702`, `writeQueries=9,928` at state timestamp `2026-09-05T12:13:56.620Z`. Snapshot: `E:\ShopHuyVan\runtime\infraguard-main-phase2-baseline-20260905-1913.json`.
- Additive migration `apps/worker-api/migrations/20260905_main_hotpath_phase2.sql` PASS on remote MAIN D1: 5 queries, 104.50ms; remote verification confirmed all five intended indexes.
- Worker deploy PASS from `apps/worker-api` using the same managed profile.
- Previous Worker / rollback point: `44cf3c0c-38d1-4155-a1c3-e17a7f2df6f4`.
- New Worker: `4b61719e-22f4-4257-928f-c0480ba34879`.
- Deploy reported 4527.98 KiB upload (866.07 KiB gzip), 23ms startup and successfully deployed the configured D1/R2 bindings and cron triggers.

## Files / migration

- `docs/PROJECT-CURRENT-STATE.md` updated after credential verification, migration, and deploy.
- `docs/handoff/LATEST.md` updated at each production checkpoint.
- Historical checkpoint: `docs/handoff/2026-09-05-1916-main-phase2-d1.md`.
- Migration executed: `apps/worker-api/migrations/20260905_main_hotpath_phase2.sql`.
- Source refactors were prepared before this rollout in the five Phase 2 MAIN files recorded in project state.

## Remote index verification

- `idx_orders_v2_status_sync_oms`
- `idx_orders_v2_status_sync_order_date`
- `idx_product_variations_resolution_sku`
- `idx_product_variations_resolution_variation_name`
- `idx_product_variations_resolution_product_name`

## Tests / guards

- `scripts/test-main-order-import-hotpath.mjs`: exit 0
- `scripts/test-cron-order-incremental.mjs`: exit 0
- `scripts/test-d1-rows-read-hotfix.mjs`: exit 0
- Targeted Phase 2 `git diff --check`: PASS
- Whole-repo `git diff --check`: only a pre-existing unrelated blank line at EOF in `docs/changelog.md`; left untouched.

## Cloudflare identity

- D1: `huyvan-analytics-db-cleanrepack-20260705`
- D1 id: `43063e62-f7f6-441a-80f9-c9d154ce75c2`
- Profile: `DuAn_shophuyvan-analytics`
- Account: `efe50fab1dd644088d681fb14a4838ae`
- Auth mode: `managed-profile`
- OAuth fallback: not used

## InfraGuard / Graphify

- Pre-production baseline captured as above.
- Immediate post-deploy InfraGuard refresh/comparison is next and not yet recorded at this checkpoint.
- Graphify refresh/affected-node inspection is pending after post-deploy production sampling.

## Rollback

- Worker rollback point: `44cf3c0c-38d1-4155-a1c3-e17a7f2df6f4`.
- D1 migration is additive indexes only; do not DROP/delete production data to roll back.

## Blockers / caveats

- `C:\Users\Admin\Downloads\CODEX_AGENT_RULES.md` referenced by analytics AGENTS is absent. Root project rules and explicit current handoff are available.
- Repo contains unrelated pre-existing dirty changes; do not reset/stash/overwrite them.

## Next actions

1. Refresh InfraGuard now and record MAIN deltas, Worker requests/errors/error rate and rows/query if exposed.
2. Take another sample after traffic/cron interval and confirm the old status-sync/full variation-map hot paths stop dominating.
3. Refresh Graphify and inspect affected Phase 2 nodes.
4. Read back the notes; if production evidence is healthy, mark Phase 2 PASS and continue automatically to Phase 3 ADS.
