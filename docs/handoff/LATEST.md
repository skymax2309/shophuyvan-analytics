# Pool Scheduler integration - Chat AI and Product Knowledge

- Status: done
- Updated: 2026-06-14T08:34:09+07:00
- Repo: E:\shophuyvan-analytics
- Runtime: D:\codex_manager_v3.1\tools\imageflow

## Summary

- Chat AI `normal_draft` and Product Knowledge generation already run through D1 queues plus ImageFlow Pool Scheduler.
- The remaining direct account-pool reads were removed from the scoped ImageFlow gateway rotation/provider-status paths.
- Gateway consumers now use `account_pool_scheduler.account_snapshot()`, which removes runtime locks and lease hashes.
- The shadowed legacy ChatGPT/Claude handler that bypassed the scheduler wrapper was deleted.
- Added a regression test preventing direct pool-file access from returning in Chat/Product gateway and runner modules.

## Verification

- Python compile: pass.
- Targeted ImageFlow tests: 35 pass.
- Direct-read scan: 0 matches in scoped gateway/runner files.
- Final ImageFlow UI runtime: one server only, PID 18876, listening on `127.0.0.1:7096`.
- ChatGPT saved sessions: 17; Claude saved sessions: 16.
- ChatGPT account snapshot: 41 total, 10 available, 10 runtime-busy, 9 selectable; recommended account: `account_2`.
- Pool smoke job `pool-boundary-smoke-1781400796`: acquire `account_2`, heartbeat, release pass; active leases after test: 0.
- Chat and Product runners: running, no active job, no error.

## Files

- D:\codex_manager_v3.1\tools\imageflow\pipeline_helpers\core\account_pool_scheduler.py
- D:\codex_manager_v3.1\tools\imageflow\pipeline_helpers\ui\routes\local_ai_gateway_account_catalog.py
- D:\codex_manager_v3.1\tools\imageflow\pipeline_helpers\ui\routes\local_ai_gateway_rotation.py
- D:\codex_manager_v3.1\tools\imageflow\pipeline_helpers\ui\routes\local_ai_gateway_routes.py
- D:\codex_manager_v3.1\tools\imageflow\pipeline_helpers\ui\routes\tests\test_pool_scheduler_routes.py
- D:\codex_manager_v3.1\tools\imageflow\pipeline_helpers\ui\routes\tests\test_pool_scheduler_integration_boundary.py
- docs/PROJECT-CURRENT-STATE.md
- docs/changelog.md
- docs/ai_requests_log.md
- docs/features/automation.md
- docs/features/chat-cskh.md
- docs/SHOPHUYVAN-PROJECT-SNAPSHOT.md

## Blockers

- None for the Pool Scheduler integration scope.

## Resume Prompt

Continue from the completed Pool Scheduler integration. Re-read AGENTS.md and the relevant Chat/Automation/Cleanup guards before changing provider routing or removing the separate Gemini gateway used by unrelated ImageFlow features.
