# D1 Cloudflare resource split Phase 4

- Status: in_progress
- Updated: 2026-07-05T05:10:21.965Z
- Repo: E:\shophuyvan-analytics
- Source file: 20260705-121021-d1-cloudflare-resource-split-phase4.md

## Summary
- Phase 4A completed: created LOG_DB and LOG_R2.
- Phase 4B completed: archive routing and legacy compatibility deployed.
- Phase 4C1 completed: created huyvan-evidence and deployed EVIDENCE_R2 routing while packing_videos metadata remains in Main D1 Order Core.
- New packing video keys use evidence/packing_videos; legacy packing_videos keys remain readable and retainable from STORAGE.
- Main Worker evidence deployment completed from clean staging.
- Canonical D1 measurement is 431284224 bytes, 86.26 percent, warning.

## Next Actions
- Phase 4C2: create a dedicated Media Cloudflare account/profile before implementing cross-account signed HMAC storage API.
- When an admin session or CCTV upload token is explicitly available, run one safe production upload sample and clean up its exact D1 row/object.
- Continue daily D1 capacity monitoring and verify the first scheduled retention run writes new archives to LOG_DB/LOG_R2.

## Files
- apps/worker-api/src/core/operations/evidence-storage-bindings.js
- apps/worker-api/src/core/operations/packing-video-retention-core.js
- apps/worker-api/src/core/operations/r2-storage-maintenance-core.js
- apps/worker-api/src/worker-router/file-routes.js
- apps/worker-api/wrangler.toml
- scripts/test-evidence-storage-bindings.mjs
- scripts/test-packing-video-retention-core.mjs
- scripts/test-r2-storage-maintenance-core.mjs
- docs/PROJECT-CURRENT-STATE.md
- docs/SHOPHUYVAN-PROJECT-SNAPSHOT.md
- docs/changelog.md

## Tests
- TDD red proof: missing evidence module and old retention routing failed before implementation.
- node scripts/test-evidence-storage-bindings.mjs: pass
- node scripts/test-packing-video-retention-core.mjs: pass
- node scripts/test-r2-storage-maintenance-core.mjs: pass
- node scripts/test-d1-retention-core.mjs: pass
- node scripts/test-d1-capacity-monitor.mjs: pass
- node scripts/test-order-workflow-guard.mjs: pass
- node scripts/test-order-detail-evidence-core.mjs: pass
- wrangler deploy --dry-run from clean staging: pass

## Verification
- Cloudflare Main profile and account were verified before deploy.
- R2 huyvan-evidence exists and EVIDENCE_R2 appeared in dry-run and production deploy bindings.
- Production D1 packing_videos count is zero, so no real evidence migration or deletion was needed.
- Remote probe through the file read route returned 200, EVIDENCE_R2 binding, private no-store cache, and matching body; exact probe deletion read back as 404.
- Unauthenticated packing upload returns 401; authenticated live upload sample remains pending because Chrome fallback was not authorized and no local upload token is available.

## Blockers
- No dedicated Media Cloudflare account profile exists for Phase 4C2.
- No local packing upload token and no explicit authorization to use Chrome as an authentication fallback for a production upload sample.

## Resume Prompt
Continue "D1 Cloudflare resource split Phase 4" from this handoff. Re-read AGENTS.md, the relevant ShopHuyVan guards, and verify any drift-prone facts before editing or reporting pass.
