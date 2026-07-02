# OMS frontend notification dedupe

- Status: needs_verification
- Updated: 2026-07-02T17:34:30+07:00
- Repo: E:\shophuyvan-analytics
- Source file: 20260702-173430-oms-frontend-notification-dedupe.md

## Summary
- Re-read `docs/handoff/LATEST.md` from the previous OMS backend phase and re-verified the key fact that owner-backend dedupe plus `/api/cctv/upload` proof were already closed before touching frontend.
- Investigated `apps/fe/js/modules/oms-notifications.js`, `apps/fe/sw.js`, `apps/fe/js/oms-dashboard/oms-main.js`, and production `shophuyvan-chat-db`; production readback showed only `4` active push subscriptions and only `1` active iPhone subscription, so the remaining duplicate-notification risk is not from multiple live iPhone endpoints.
- Fixed OMS polling/frontend dedupe in `apps/fe/js/modules/oms-notifications.js`: polling signature now matches backend order-state ownership, browser notification is suppressed when the device already has an active push subscription, and a fresh `order-push` from the service worker seeds recent-push state plus snapshot refresh so the next poll tick does not re-announce the same order state.
- Deployed static FE from clean overlay `E:\\shophuyvan-runtime\\deploy-staging\\20260702-172822-oms-notification-poll-dedupe-fe\\apps\\fe`; production version is now `05e1856f-e2a9-4e3b-83fb-0b27e96db672`.
- Production asset readback returned `200` and confirmed the new bundle contains `RECENT_PUSH_KEY`, `maybeSendBrowserNotification`, and `consumeRecentPushOrder`.

## Next Actions
- Open logged-in production OMS and verify one real order-state change does not produce a second browser/local banner after the push has already arrived.
- Verify the iPhone Add-to-Home-Screen lane specifically: with push enabled, OMS page open, and one safe order-change sample, confirm there is only one external push banner and polling only refreshes the page state.

## Files
- apps/fe/js/modules/oms-notifications.js
- apps/fe/sw.js
- apps/fe/js/oms-dashboard/oms-main.js
- docs/PROJECT-CURRENT-STATE.md

## Tests
- before-edit hook: pass
- node --check apps/fe/js/modules/oms-notifications.js : pass
- static FE deploy from clean overlay: pass
- production asset readback for `/js/modules/oms-notifications.js`: pass

## Verification
- Production `chat_push_subscriptions` readback: `16` total, `4` active, `12` disabled; grouped UA readback showed only `1` active iPhone subscription, so there is no current production evidence of one iPhone being subscribed multiple times.
- Static FE deployed with `wrangler whoami` matching account `efe50fab1dd644088d681fb14a4838ae`; current production static version `05e1856f-e2a9-4e3b-83fb-0b27e96db672`.
- Production bundle readback for `https://shophuyvan-analytics.nghiemchihuy.workers.dev/js/modules/oms-notifications.js` returned `200` and matched the new dedupe markers.
- In-app browser / logged-in OMS verification is still missing; the available browser tool timed out before opening the page, and this run did not have direct iPhone A2HS access.

## Blockers
- Still need a real logged-in OMS browser flow or direct iPhone A2HS check to close the frontend-notification phase with full production behavior proof.

## Resume Prompt
Continue from this handoff by verifying the deployed FE fix on a real OMS session and, if possible, an iPhone Add-to-Home-Screen session. Backend owner workflow hardening is already closed; focus only on the remaining frontend/receiver behavior.
