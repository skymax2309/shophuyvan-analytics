# MAIN Phase 2 clean deploy checkpoint

- Time: 2026-09-05 20:24 +07:00
- Repo: E:\ShopHuyVan\analytics
- Status: deployed_observe_after_d1_reset

## Deployment

- User approved deploying the clean Phase 2 bundle now and evaluating production behavior after the D1 daily reset.
- Cloudflare credential gate PASS via live CorePilot Admin MCP hub.
- Profile: `DuAn_shophuyvan-analytics`
- Auth mode: `managed-profile`
- Account: `efe50fab1dd644088d681fb14a4838ae`
- OAuth: not used
- Final dry-run bundle SHA-256 before deploy: `725BF2924411561C503FACABBA37747068FEF80623EAEFA6201FFA4DD13FB46E`
- Worker deploy PASS: `huyvan-worker-api`
- New active version: `e79aad53-d1f4-4d78-b6da-057441688843`
- Upload: `4527.97 KiB`, gzip `866.07 KiB`
- Startup: `25 ms`
- Cron triggers unchanged: `17 1 * * *`, `*/5 * * * *`, `23 * * * *`
- D1/R2 bindings unchanged.

## Effective production delta

- Exact rollback baseline Worker: `44cf3c0c-38d1-4155-a1c3-e17a7f2df6f4`.
- Final dry-run comparison proved the Worker code delta is exactly one bundled source line in `cost-resolution.js`: scoped variation lookup changed from `LOWER(platform) = ?` to direct `platform = ?`.
- Production probe before deploy confirmed `product_variations.platform` values are normalized lowercase (`lazada`, `shopee`, `tiktok`).
- Five additive Phase 2 MAIN D1 indexes remain active.

## Verification state

- Four focused benchmark/regression scripts PASS before deploy.
- Targeted diff check PASS.
- Graphify current state: 12,407 nodes / 32,378 edges / 604 communities; no public API/signature change.
- Immediate post-deploy non-D1 smoke PASS: `GET /api/core/health` = HTTP 200 at `2026-09-05 20:25:22 +07:00`, `ok=true`.
- D1-backed smoke tonight cannot be treated as a deployment pass/fail signal because the Cloudflare account is already hard-blocked by the enforced daily D1 row-read limit.
- Phase 2 therefore remains deployed + observation pending, not final PASS.
- Phase 3 ADS has NOT started.

## Next production check

After the D1 daily window resets:
1. Smoke `/api/core/health`, `/api/core/shops`, `/api/core/products/by-sku/K241`, `/api/core/products/search`, `/api/core/products/public-catalog`.
2. Refresh InfraGuard after real traffic/cron and compare rows-read/query/error rate against baseline.
3. Verify status-sync and variation-resolution hotpaths materially reduce rows-read.
4. If a code regression is proven, rollback Worker to `44cf3c0c-38d1-4155-a1c3-e17a7f2df6f4`; keep additive indexes unless separately proven harmful.
5. Mark Phase 2 PASS only on clean production evidence; then proceed to ADS.
