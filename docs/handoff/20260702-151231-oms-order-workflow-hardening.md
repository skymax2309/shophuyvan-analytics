# OMS order workflow hardening

- Status: in_progress
- Updated: 2026-07-02T15:12:31+07:00
- Repo: E:\shophuyvan-analytics

## Summary
- Claude visible/headful review phase order is still in force: finish full workflow hardening first, then do clean staging deploy + production readback, then return to CCTV upload proof.
- Migrated `apps/worker-api/src/routes/orders/import-orders-v2.js` so existing orders no longer change workflow state inside `ON CONFLICT`; workflow reconciliation now goes through `mutateOrderWorkflowState`.
- Migrated `apps/worker-api/src/core/orders/shopee-seller-center-detail-core.js` and `apps/worker-api/src/core/orders/tiktok-seller-center-finance-core.js` so seller-center detail/status lanes also go through `mutateOrderWorkflowState`.
- Added `preserveMarketplaceWorkflowProgress` in `apps/worker-api/src/core/orders/status-mutation-core.js` to keep stronger child progress within the same parent workflow and avoid weak payloads downgrading status.
- Expanded `scripts/test-order-workflow-guard.mjs` with preserve-progress cases for `PENDING`, `SHIPPING`, and `RETURN`.

## Next Actions
- Build a clean staging overlay for Worker deploy because the main repo worktree is still very dirty.
- Production-verify safe samples for:
  - backend order push dedupe
  - import-orders-v2 workflow reconcile
  - shopee/tiktok seller-center workflow reconcile
- After production sync/push verification is clean, run end-to-end proof for `/api/cctv/upload` with real upload evidence and D1/R2 readback.

## Files
- apps/worker-api/src/core/orders/status-mutation-core.js
- apps/worker-api/src/routes/orders/import-orders-v2.js
- apps/worker-api/src/core/orders/shopee-seller-center-detail-core.js
- apps/worker-api/src/core/orders/tiktok-seller-center-finance-core.js
- scripts/test-order-workflow-guard.mjs
- docs/PROJECT-CURRENT-STATE.md

## Tests
- `node --check apps/worker-api/src/core/orders/status-mutation-core.js`
- `node --check apps/worker-api/src/routes/orders/import-orders-v2.js`
- `node --check apps/worker-api/src/core/orders/shopee-seller-center-detail-core.js`
- `node --check apps/worker-api/src/core/orders/tiktok-seller-center-finance-core.js`
- `node --check scripts/test-order-workflow-guard.mjs`
- `node scripts/test-order-workflow-guard.mjs`
- `rg "mutateOrderWorkflowState|preserveMarketplaceWorkflowProgress|guardMarketplaceWorkflowRollback"` on the 3 migrated lanes

## Blockers
- Dirty main worktree means deploy must use staging overlay, not direct repo deploy.
- Production verification still needs safe sample orders and D1 readback for the new import/seller-center lanes.
- Final CCTV proof still needs `CCTV_UPLOAD_TOKEN` and a real upload sample.
