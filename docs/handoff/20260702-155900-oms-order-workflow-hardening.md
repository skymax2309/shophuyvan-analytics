# OMS order workflow hardening

- Status: in_progress
- Updated: 2026-07-02T15:59:00+07:00
- Repo: E:\shophuyvan-analytics

## Summary
- Fixed the open production blocker in `apps/worker-api/src/core/orders/tiktok-seller-center-finance-core.js`: seller-center backfill was calling `mapMarketplaceOrderStatus(...)` without importing it, causing `worker_unhandled_error`.
- Added a repo regression in `scripts/test-order-workflow-guard.mjs` for the TikTok seller-center runtime path, then re-ran the whole script successfully.
- Reused the clean worker staging overlay at `E:\shophuyvan-runtime\deploy-staging\20260702-151231-order-workflow-worker\apps\worker-api`, copied the patched owner file in, and redeployed Main Worker to production version `45a3427a-250d-48cc-9755-74c951e732f3`.
- Production-verified TikTok seller-center by replaying a real existing payload for order `584683245523862541`; the route returned `ok`, workflow stayed `CANCELLED/CANCELLED`, and D1 audit showed `skipped_no_change` instead of any rollback or runtime crash.

## Next
- Prove backend sender dedupe (`order_push_dedupe`) with a repeated identical order-state signature on production.
- Then return to `/api/cctv/upload` for end-to-end proof with real upload, token, and readback.

## Files
- apps/worker-api/src/core/orders/tiktok-seller-center-finance-core.js
- scripts/test-order-workflow-guard.mjs
- docs/PROJECT-CURRENT-STATE.md
- docs/handoff/LATEST.md

## Tests
- before-edit hook: pass
- node --check apps/worker-api/src/core/orders/tiktok-seller-center-finance-core.js : pass
- node --check scripts/test-order-workflow-guard.mjs : pass
- node scripts/test-order-workflow-guard.mjs : pass

## Verification
- Production deploy: `45a3427a-250d-48cc-9755-74c951e732f3`
- TikTok backfill verify:
  - order: `584683245523862541`
  - request: `POST /api/orders/tiktok-seller-detail/backfill`
  - result: `status=ok`, `touched_count=1`, `status_changed=false`
  - no `worker_unhandled_error`
- D1 audit verify:
  - table: `order_workflow_mutation_audit`
  - latest row: `mutation_status=skipped_no_change`, `mutation_source=tiktok_seller_center_detail`, `mutation_reason=seller_center_detail_sync`
- OMS readback verify:
  - order remained `oms_status=CANCELLED`, `shipping_status=CANCELLED`
  - `last_status_sync_status=ok`

## Blockers
- Sender dedupe production proof is still missing.
- `/api/cctv/upload` production proof is still missing and needs `CCTV_UPLOAD_TOKEN`.
