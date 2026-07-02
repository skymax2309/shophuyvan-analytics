# OMS order workflow hardening

- Status: completed
- Updated: 2026-07-02T16:34:30+07:00
- Repo: E:\shophuyvan-analytics
- Source file: 20260702-163430-oms-order-workflow-hardening.md

## Summary
- Claude visible/headful review phase order for OMS owner lanes is now closed for this scope after production readback.
- Closed `/api/cctv/upload` production proof using the live admin-session auth gate because the production Main Worker currently has no `CCTV_UPLOAD_TOKEN` secret configured.
- Safe-sample upload for order `251215DMU9DV32` returned `status=ok` with `order_status_transition.applied=false` and `reason=return_workflow_cannot_auto_pack`, so the route preserved the RETURN workflow while still persisting packing-video evidence.
- Production readback confirmed D1 `packing_videos` row creation plus R2 object existence, then cleanup removed the exact row/object and final readback returned D1 count `0`.
- OMS owner-backend phase for return/cancel notification loop, QR scan, sender dedupe, and packing-video rollback guard no longer has an open production blocker in this scope.

## Next Actions
- If the user still sees duplicate notifications on device, investigate the remaining client-side/receiver lanes (`apps/fe/js/modules/oms-notifications.js` and push-consumer behavior) rather than reopening owner-backend workflow mutations.
- If the user wants the packing-video feature verified from UI end-to-end, continue from production browser flow and CCTV FE caller state instead of backend route hardening.

## Files
- apps/worker-api/src/worker-router/file-routes.js
- apps/worker-api/src/routes/marketplace-chat/index.js
- apps/chat-worker-api/src/routes/notifications.js
- docs/PROJECT-CURRENT-STATE.md

## Tests
- before-edit hook: pass
- production safe-sample proof `notifyOrderSubscribers` + production D1 + local stub chat worker: pass
- production safe-sample proof `/api/cctv/upload` + D1 `packing_videos` readback + R2 readback + cleanup: pass

## Verification
- Main Worker proof lane remained on production version `45a3427a-250d-48cc-9755-74c951e732f3` from `E:\shophuyvan-runtime\deploy-staging\20260702-151231-order-workflow-worker\apps\worker-api`.
- `/api/cctv/upload` proof used order `251215DMU9DV32` already in `RETURN/RETURN_REFUND`, so the guard could prove no rollback on a terminal return workflow.
- Upload response returned `status=ok`, `fileName=packing_videos/251215DMU9DV32_1782985534285.webm`, and `order_status_transition={applied:false,status:blocked,reason:return_workflow_cannot_auto_pack}`.
- Production D1 readback created `packing_videos.id=27` for that order; production R2 readback from bucket `huyvan-storage` returned the uploaded object successfully (`1098` bytes).
- Cleanup proof removed the exact D1 row and exact R2 object; final D1 readback for `packing_videos` on `251215DMU9DV32` returned `0`, and order readback before/after cleanup stayed `RETURN/RETURN_REFUND`.
- Sender dedupe proof `CODEX_PROOF_1782984106970` remains valid: first notify returned `sent=1`, second notify returned `skipped=true`, `reason=duplicate_order_push_signature`; stub received exactly `1` POST `/api/chat/notifications/test`; D1 `order_push_dedupe` count before cleanup `1`, after cleanup `0`, final `cleanup_remaining=0`.

## Blockers
- No open owner-backend blocker remains in this OMS hardening scope.

## Resume Prompt
Continue from this handoff only if the next scope is client-side duplicate notifications or CCTV UI/browser-flow verification; owner-backend OMS hardening is already production-closed.
