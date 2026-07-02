# OMS order workflow hardening

- Status: in_progress
- Updated: 2026-07-02T16:22:31+07:00
- Repo: E:\shophuyvan-analytics
- Source file: 20260702-162231-oms-order-workflow-hardening.md

## Summary
- Claude visible/headful review phase order is still in force: harden owner workflow lanes first, production-readback them, then return to `/api/cctv/upload`.
- Fixed production TikTok seller-center runtime bug in `apps/worker-api/src/core/orders/tiktok-seller-center-finance-core.js` by restoring the missing `mapMarketplaceOrderStatus` import.
- Expanded `scripts/test-order-workflow-guard.mjs` to exercise the TikTok seller-center runtime path in addition to existing rollback/preserve-progress coverage.
- Redeployed Main Worker from clean staging overlay and production-verified Shopee import/seller-center rollback guards plus TikTok seller-center no-op replay.
- Closed sender dedupe production proof for `order_push_dedupe` using the real `notifyOrderSubscribers()` path against production D1 with a local stub `CHAT_WORKER_API_BASE` to avoid sending a real iPhone/web push.

## Next Actions
- Read `apps/worker-api/src/worker-router/file-routes.js` and related FE caller paths for `/api/cctv/upload`, then identify the exact production auth gate and readback tables/buckets.
- Run end-to-end proof for `/api/cctv/upload` with `CCTV_UPLOAD_TOKEN`, a safe real upload artifact, and D1/R2 readback.

## Files
- apps/worker-api/src/core/orders/tiktok-seller-center-finance-core.js
- apps/worker-api/src/routes/marketplace-chat/index.js
- apps/chat-worker-api/src/routes/notifications.js
- apps/worker-api/src/worker-router/file-routes.js
- scripts/test-order-workflow-guard.mjs
- docs/PROJECT-CURRENT-STATE.md

## Tests
- before-edit hook: pass
- node --check apps/worker-api/src/core/orders/tiktok-seller-center-finance-core.js : pass
- node --check scripts/test-order-workflow-guard.mjs : pass
- node scripts/test-order-workflow-guard.mjs : pass
- production safe-sample proof `notifyOrderSubscribers` + production D1 + local stub chat worker: pass

## Verification
- Main Worker redeployed from `E:\shophuyvan-runtime\deploy-staging\20260702-151231-order-workflow-worker\apps\worker-api`; production version `45a3427a-250d-48cc-9755-74c951e732f3`.
- Production TikTok verify: replayed real seller-center payload of order `584683245523862541` via `POST /api/orders/tiktok-seller-detail/backfill`; response `status=ok`, `touched_count=1`, `status_changed=false`, no `worker_unhandled_error`.
- Production readback after TikTok verify: order remained `CANCELLED/CANCELLED`, `last_status_sync_status=ok`; D1 `order_workflow_mutation_audit` recorded `skipped_no_change` for source `tiktok_seller_center_detail`.
- Previous production proofs still valid: bulk-oms-status no-op skip, receive-scan QR URL parse, Shopee seller-center rollback block, import-orders-v2 rollback block.
- Sender dedupe proof `CODEX_PROOF_1782984106970`: first notify returned `sent=1`, second notify returned `skipped=true`, `reason=duplicate_order_push_signature`; stub received exactly `1` POST `/api/chat/notifications/test`; D1 `order_push_dedupe` count before cleanup `1`, after cleanup `0`, final `cleanup_remaining=0`.
- `/api/cctv/upload` production proof is still missing.

## Blockers
- `/api/cctv/upload` still needs `CCTV_UPLOAD_TOKEN` and a safe real upload sample.

## Resume Prompt
Continue "OMS order workflow hardening" from this handoff. Sender dedupe production proof is already closed; current focus is `/api/cctv/upload`.
