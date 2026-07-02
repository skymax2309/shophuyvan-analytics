# OMS order workflow hardening

- Status: in_progress
- Updated: 2026-07-02T07:53:33.322Z
- Repo: E:\shophuyvan-analytics
- Source file: 20260702-145333-oms-order-workflow-hardening.md

## Summary
- Consulted Claude via visible runtime and updated the phase order: full write-site audit first, then notification sender trace, then fix high-risk lanes before CCTV proof.
- Traced iPhone OMS push path to apps/worker-api/src/routes/marketplace-chat/index.js -> apps/chat-worker-api/src/routes/notifications.js -> apps/chat-worker-api/src/core/push-notification-core.js.
- Migrated apps/worker-api/src/routes/api-sync/common/foundation-orders.js updateSyncedOrder to mutateOrderWorkflowState with rollback guard.
- Migrated apps/worker-api/src/routes/api-sync/shopee/returns/list.js applyReturnLedgerRowsToOrders to mutateOrderWorkflowState with rollback guard and received-return preservation.
- Added backend order push dedupe in apps/worker-api/src/routes/marketplace-chat/index.js so the same order state signature is not pushed twice.
- Expanded scripts/test-order-workflow-guard.mjs with rollback guard and sync/return regression cases, and updated docs/PROJECT-CURRENT-STATE.md.

## Next Actions
- Audit and migrate remaining workflow write-sites: import-orders-v2.js, shopee-seller-center-detail-core.js, tiktok-seller-center-finance-core.js.
- Deploy the new worker phase from a clean staging overlay, not from the dirty main worktree.
- Production-verify order push dedupe and sync hardening with safe sample orders and D1 readback.
- After the wider write-site audit is clean, run end-to-end production proof for /api/cctv/upload with real upload evidence.

## Files
- apps/worker-api/src/core/orders/status-mutation-core.js
- apps/worker-api/src/routes/api-sync/common/foundation-orders.js
- apps/worker-api/src/routes/api-sync/shopee/returns/list.js
- apps/worker-api/src/routes/marketplace-chat/index.js
- scripts/test-order-workflow-guard.mjs
- docs/PROJECT-CURRENT-STATE.md

## Tests
- Get-Content apps/worker-api/src/core/orders/status-mutation-core.js -Raw | node --input-type=module --check : pass
- Get-Content apps/worker-api/src/routes/api-sync/common/foundation-orders.js -Raw | node --input-type=module --check : pass
- Get-Content apps/worker-api/src/routes/api-sync/shopee/returns/list.js -Raw | node --input-type=module --check : pass
- Get-Content apps/worker-api/src/routes/marketplace-chat/index.js -Raw | node --input-type=module --check : pass
- node scripts/test-order-workflow-guard.mjs : pass
- inline notifyOrderSubscribers duplicate signature smoke : pass

## Verification
- Claude visible/headful review completed with bundle at E:\shophuyvan-runtime\ui-claude-brief\order-workflow-plan-20260702\claude-order-workflow-plan-bundle.txt and response artifact at E:\shophuyvan-runtime\ui-claude-brief\order-workflow-plan-20260702\claude-response.txt.
- Previous production proofs still valid: bulk-oms-status no-op skip and receive-scan QR URL parse.
- Latest sync/return/push-dedupe phase is local-verified only and not deployed yet.
- CCTV /api/cctv/upload production proof still missing.

## Blockers
- Dirty main worktree means deploy should use a clean staging overlay.
- Need safe production sample orders and D1 readback for push/sync verification.
- Need CCTV_UPLOAD_TOKEN and a real upload sample for final /api/cctv/upload proof.

## Resume Prompt
Continue "OMS order workflow hardening" from this handoff. Re-read AGENTS.md, the relevant ShopHuyVan guards, and verify any drift-prone facts before editing or reporting pass.
