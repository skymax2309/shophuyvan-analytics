# OMS live bundle proof

- Status: needs_ios_verification
- Updated: 2026-07-02T19:20:00+07:00
- Repo: E:\shophuyvan-analytics
- Source file: 20260702-192000-oms-live-bundle-proof.md

## Summary
- Re-checked the OMS frontend dedupe rollout and found production had drifted back to an older `oms-notifications.js` bundle (`22360` bytes, missing `RECENT_PUSH_KEY` / `maybeSendBrowserNotification` / `consumeRecentPushOrder` / `orderStateSignature`), so the first FE proof was no longer the live asset.
- Re-deployed FE from clean overlay `E:\shophuyvan-runtime\deploy-staging\20260702-190912-oms-notification-redploy-fe\apps\fe`; `wrangler whoami` still matched Cloudflare account `efe50fab1dd644088d681fb14a4838ae`, and live version is now `bcc10130-d898-4109-b119-a2e0b2ab1493`.
- Cache-bust production readback for `https://shophuyvan-analytics.nghiemchihuy.workers.dev/js/modules/oms-notifications.js` now returns `200`, `26308` bytes, and contains all FE dedupe markers: `RECENT_PUSH_KEY`, `maybeSendBrowserNotification`, `consumeRecentPushOrder`, `orderStateSignature`.
- Opened production OMS with Chrome visible using profile `E:\codex-chrome-profiles\shophuyvan-test`; page loads directly into the logged-in OMS dashboard (`OMS — Quản lý Đơn Hàng`), so the production browser lane is available.
- Ran a same-origin live-bundle harness against the production asset in visible Chrome and proved the three FE behaviors on the live bundle:
  - `active-push-suppresses-browser-banner`: `updatedIds=["CODEX-OMS-DEDUPE-001"]`, `showNotificationCount=0`, `fallbackNotificationCount=0`
  - `push-sync-refresh-prevents-poll-repeat`: `updatedIds=null`, `showNotificationCount=0`, `fallbackNotificationCount=0`
  - `recent-push-consumed-when-poll-sees-change`: `updatedIds=null`, `showNotificationCount=0`, `fallbackNotificationCount=0`

## Next Actions
- Verify the iPhone Add-to-Home-Screen lane directly: with push enabled, OMS opened from the iPhone home-screen icon, and one safe order-state sample, confirm there is only one external push banner and polling only refreshes the OMS page state.

## Files
- apps/fe/js/modules/oms-notifications.js
- docs/PROJECT-CURRENT-STATE.md
- E:\shophuyvan-runtime\playwright-checks\20260702-oms-dedupe-harness-r2\results.json
- E:\shophuyvan-runtime\playwright-checks\20260702-oms-dedupe-harness-r2\active-push-suppresses-browser-banner.png
- E:\shophuyvan-runtime\playwright-checks\20260702-oms-dedupe-harness-r2\push-sync-refresh-prevents-poll-repeat.png
- E:\shophuyvan-runtime\playwright-checks\20260702-oms-dedupe-harness-r2\recent-push-consumed-when-poll-sees-change.png

## Tests
- before-edit hook: pass
- node --check apps/fe/js/modules/oms-notifications.js : pass
- `wrangler whoami` on FE overlay: pass
- static FE redeploy from clean overlay: pass
- cache-bust production asset readback for `/js/modules/oms-notifications.js`: pass
- visible Chrome harness on live production bundle: pass

## Verification
- Production `chat_push_subscriptions` readback still shows `16` total, `4` active, `12` disabled, and only `1` active iPhone subscription, so duplicate iPhone notifications are still not explained by multiple live endpoints.
- Production OMS page opened successfully in visible Chrome with `E:\codex-chrome-profiles\shophuyvan-test`; title/body readback confirmed the real OMS dashboard is reachable in a logged-in session.
- Live FE bundle is confirmed on production version `bcc10130-d898-4109-b119-a2e0b2ab1493` by cache-bust readback and marker check.
- Harness evidence in `E:\shophuyvan-runtime\playwright-checks\20260702-oms-dedupe-harness-r2\results.json` proves the live production bundle suppresses duplicate browser/poll notifications in the three intended paths.

## Blockers
- The only remaining proof gap in this OMS notification phase is a direct iPhone Add-to-Home-Screen verification. This run did not have device-level iPhone access.

## Resume Prompt
Continue from this handoff by doing the direct iPhone Add-to-Home-Screen proof only. Backend sender dedupe, `/api/cctv/upload`, FE redeploy, live bundle readback, logged-in OMS browser access, and same-origin live-bundle harness proof are already complete.
