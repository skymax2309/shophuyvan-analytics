# Lịch sử Handoff

Các handoff đã hoàn thành trước đây. Handoff đang dùng tiếp tục nằm tại `docs/handoff/LATEST.md`.

> Tài liệu này được hợp nhất ngày 2026-06-12. Nội dung nguồn được giữ nguyên theo từng mục để không mất lịch sử.

## Danh sách nguồn cũ

- `docs/handoff/20260530-115937-promotions-ui-ux.md`
- `docs/handoff/20260530-120142-promotions-ui-ux.md`
- `docs/handoff/20260530-150056-python-automation-tab-dedupe-compact.md`
- `docs/handoff/20260530-154525-python-automation-compact-620x480-verified.md`
- `docs/handoff/20260530-160604-python-automation-report-worker-compact-fix.md`
- `docs/handoff/20260530-163555-compact-window-tab-fix.md`
- `docs/handoff/20260530-235438-flashsale-run-now-hotfix.md`
- `docs/handoff/20260531-010500-flashsale-timeslot-contract-fix.md`
- `docs/handoff/20260601-115617-chat-zalo-settings-ai-safety.md`
- `docs/handoff/20260601-131835-zalo-ai-settings-training.md`
- `docs/handoff/20260602-211909-chat-ai-agent-settings-phase-1.md`
- `docs/handoff/20260602-213930-chat-ai-agent-settings-phase-1-verified.md`
- `docs/handoff/20260603-123649-chat-ai-approved-learning-phase-3.md`
- `docs/handoff/20260603-131124-chat-ai-safe-mode-status-refresh.md`
- `docs/handoff/20260603-154422-chat-ai-guarded-auto-send-readiness.md`
- `docs/handoff/20260603-chat-ai-agent-evidence-phase-2.md`

---

## 1. Nguồn đã gộp: `handoff/20260530-115937-promotions-ui-ux.md`

### Promotions UI/UX redesign

- Status: in_progress
- Updated: 2026-05-30T04:59:37.984Z
- Repo: E:\shophuyvan-analytics
- Source file: 20260530-115937-promotions-ui-ux.md

#### Summary
- User requested a more professional Promotions UI/UX and simpler promotion program tab layout.
- Read ShopHuyVan UI guard skills and inspected promotions page/CSS structure.
- Hook before-edit passed for E:\shophuyvan-analytics.
- Created shophuyvan-progress-handoff skill so unfinished work can be resumed from a new chat.

#### Next Actions
- Open production Promotions page in Chrome profile E:\codex-chrome-profiles\shophuyvan-test and inspect desktop/tablet/mobile UX before editing.
- Redesign tab order around operator workflow: overview, need action, create/apply, flash auto, cleanup/history if appropriate after inspecting actual UI.
- Patch promotions HTML/CSS/JS with apply_patch, keep files under 30KB and avoid touching unrelated dirty files.
- Run node --check for changed JS, scripts/test-ui-design-system-guard.mjs, after-edit and before-final hooks.
- Deploy static only if checks pass, then verify production desktop/tablet/mobile and update docs/PROJECT-CURRENT-STATE.md.

#### Files
- apps/fe/pages/promotions.html
- apps/fe/css/dashboard/promotions-page.css
- apps/fe/js/dashboard/promotions-tabs.js
- apps/fe/js/dashboard/promotions-render.js
- apps/fe/js/dashboard/promotions-core.js
- skills/shophuyvan-progress-handoff/SKILL.md
- skills/shophuyvan-progress-handoff/scripts/progress-handoff.mjs
- AGENTS.md

#### Tests
- powershell ecc-hook before-edit: pass
- node --check skills/shophuyvan-progress-handoff/scripts/progress-handoff.mjs: pass
- python quick_validate.py skills/shophuyvan-progress-handoff: pass

#### Verification
- Promotions production UI verification is not done yet for this redesign task.
- Progress handoff script was used to generate docs/handoff/LATEST.md.

#### Blockers
- Worktree is already very dirty with many unrelated tracked and untracked changes; do not revert or cleanup unrelated files.
- Need production Chrome verification before claiming Promotions UI pass.

#### Resume Prompt
Continue "Promotions UI/UX redesign" from this handoff. Re-read AGENTS.md, the relevant ShopHuyVan guards, and verify any drift-prone facts before editing or reporting pass.
---

## 2. Nguồn đã gộp: `handoff/20260530-120142-promotions-ui-ux.md`

### Promotions UI/UX redesign

- Status: in_progress
- Updated: 2026-05-30T05:01:42.855Z
- Repo: E:\shophuyvan-analytics
- Source file: 20260530-120142-promotions-ui-ux.md

#### Summary
- User requested a more professional Promotions UI/UX and simpler promotion program tab layout.
- Read ShopHuyVan UI guard skills and inspected promotions page/CSS structure.
- Hook before-edit passed for E:\shophuyvan-analytics.
- Created shophuyvan-progress-handoff skill in repo and synced it to C:\Users\Admin\.codex\skills so new chats can invoke it.
- Added a short routing row in AGENTS.md for handoff/resume requests.

#### Next Actions
- Open production Promotions page in Chrome profile E:\codex-chrome-profiles\shophuyvan-test and inspect desktop/tablet/mobile UX before editing.
- Redesign tab order around operator workflow: overview, need action, create/apply, flash auto, cleanup/history if appropriate after inspecting actual UI.
- Patch promotions HTML/CSS/JS with apply_patch, keep files under 30KB and avoid touching unrelated dirty files.
- Run node --check for changed JS, scripts/test-ui-design-system-guard.mjs, after-edit and before-final hooks.
- Deploy static only if checks pass, then verify production desktop/tablet/mobile and update docs/PROJECT-CURRENT-STATE.md.

#### Files
- apps/fe/pages/promotions.html
- apps/fe/css/dashboard/promotions-page.css
- apps/fe/js/dashboard/promotions-tabs.js
- apps/fe/js/dashboard/promotions-render.js
- apps/fe/js/dashboard/promotions-core.js
- skills/shophuyvan-progress-handoff/SKILL.md
- skills/shophuyvan-progress-handoff/scripts/progress-handoff.mjs
- C:\Users\Admin\.codex\skills\shophuyvan-progress-handoff
- AGENTS.md

#### Tests
- powershell ecc-hook before-edit: pass
- node --check skills/shophuyvan-progress-handoff/scripts/progress-handoff.mjs: pass
- python quick_validate.py skills/shophuyvan-progress-handoff: pass
- python quick_validate.py C:\Users\Admin\.codex\skills\shophuyvan-progress-handoff: pass
- powershell ecc-hook after-edit: pass
- powershell ecc-hook before-final: pass

#### Verification
- Promotions production UI verification is not done yet for this redesign task.
- Progress handoff script generated docs/handoff/LATEST.md and list/latest readback works.

#### Blockers
- Worktree is already very dirty with many unrelated tracked and untracked changes; do not revert or cleanup unrelated files.
- Need production Chrome verification before claiming Promotions UI pass.

#### Resume Prompt
Continue "Promotions UI/UX redesign" from this handoff. Re-read AGENTS.md, the relevant ShopHuyVan guards, and verify any drift-prone facts before editing or reporting pass.
---

## 3. Nguồn đã gộp: `handoff/20260530-150056-python-automation-tab-dedupe-compact.md`

### Python automation tab dedupe + compact window for TikTok and khogiadungcona

- Status: needs_verification
- Updated: 2026-05-30T08:00:56.286Z
- Repo: E:\shophuyvan-analytics
- Source file: 20260530-150056-python-automation-tab-dedupe-compact.md

#### Summary
- Read required guards/docs and resumed from docs/handoff/LATEST.md before implementation.
- Patched run_report_jobs.py to enforce one-tab-per-feature key (platform:shop:action_type), reuse existing tab, and close duplicate tabs for same key.
- Patched automation_browser.py task-page selection to reuse existing marketplace tab and close duplicate tagged tabs.
- Patched oms_radar_tab.py auto chat payload to request compact top window (760x560) with platform-based left offset.
- Updated project/docs checkpoints for current state and marketplace endpoint tracking.

#### Next Actions
- Run real scheduler/report/chat cycles on TikTok 0909128999 and Shopee khogiadungcona profiles.
- Confirm tab count remains stable across repeated cycles (no new duplicate tabs per same feature).
- Verify operator visibility and RAM reduction with live Chrome windows.
- Capture production/runtime evidence and update docs/features/marketplace-api.md with final readback.

#### Files
- E:/shophuyvan-python-automation/oms_python/features/reports/run_report_jobs.py
- E:/shophuyvan-python-automation/oms_python/features/chat/automation_browser.py
- E:/shophuyvan-python-automation/oms_python/ui/tabs/oms_radar_tab.py
- docs/PROJECT-CURRENT-STATE.md
- docs/features/automation.md
- docs/features/marketplace-api.md
- docs/features/marketplace-api.md

#### Tests
- python -m py_compile E:/shophuyvan-python-automation/oms_python/features/reports/run_report_jobs.py (pass)
- python -m py_compile E:/shophuyvan-python-automation/oms_python/features/chat/automation_browser.py (pass)
- python -m py_compile E:/shophuyvan-python-automation/oms_python/ui/tabs/oms_radar_tab.py (pass)
- ECC hook before-edit/after-edit/before-final for E:/shophuyvan-analytics (pass)

#### Verification
- Code-level verification complete.
- Live production/runtime browser verification still pending in this turn.

#### Blockers
- Worktree in E:/shophuyvan-analytics already contains many unrelated pre-existing changes.
- No live browser/scheduler run executed in this turn, so final production proof is pending.

#### Resume Prompt
Continue "Python automation tab dedupe + compact window for TikTok and khogiadungcona" from this handoff. Re-read AGENTS.md, the relevant ShopHuyVan guards, and verify any drift-prone facts before editing or reporting pass.
---

## 4. Nguồn đã gộp: `handoff/20260530-154525-python-automation-compact-620x480-verified.md`

### Python automation compact 620x480 + tab dedupe verified

- Status: in_progress
- Updated: 2026-05-30T08:45:25.018Z
- Repo: E:\shophuyvan-analytics
- Source file: 20260530-154525-python-automation-compact-620x480-verified.md

#### Summary
- Fixed root cause of window auto-expanding by locking compact mode when browser width <=700.
- Set auto chat runtime compact size to 620x480.
- Applied window bounds through CDP even when attaching existing browser session.
- Live readback: TikTok and Shopee no-API both returned window_bounds 620x480.
- Tab count stayed stable after rerun: TikTok 2->2, Shopee 2->2.

#### Next Actions
- Run long-duration scheduler cycle (>=30 minutes) to confirm stability over repeated loops.
- Monitor memory trend while scheduler runs and compare with prior baseline if needed.

#### Files
- E:/shophuyvan-python-automation/oms_python/features/reports/run_report_jobs.py
- E:/shophuyvan-python-automation/oms_python/features/chat/automation_browser.py
- E:/shophuyvan-python-automation/oms_python/ui/tabs/oms_radar_tab.py
- docs/PROJECT-CURRENT-STATE.md
- docs/features/automation.md
- docs/features/marketplace-api.md
- docs/features/marketplace-api.md

#### Tests
- python -m py_compile for 3 edited python files: pass
- POST /chat-sync TikTok 0909128999 with 620x480: pass
- POST /chat-sync Shopee khogiadungcona with 620x480: pass
- CDP tab count check 9331/9332 before-after rerun: stable
- ECC hooks before-edit/after-edit/before-final: pass

#### Verification
- Immediate live verification done for both shops.
- Long-duration loop verification still pending.

#### Blockers
- No blocker at this moment.

#### Resume Prompt
Continue "Python automation compact 620x480 + tab dedupe verified" from this handoff. Re-read AGENTS.md, the relevant ShopHuyVan guards, and verify any drift-prone facts before editing or reporting pass.
---

## 5. Nguồn đã gộp: `handoff/20260530-160604-python-automation-report-worker-compact-fix.md`

### Python automation report worker recovered + compact window lock

- Status: in_progress
- Updated: 2026-05-30T09:06:04.356Z
- Repo: E:\shophuyvan-analytics
- Source file: 20260530-160604-python-automation-report-worker-compact-fix.md

#### Summary
- Re-read required guards/docs and resumed from docs/handoff/LATEST.md (20260530-154525...).
- Fixed report-worker crash causing non-chat tasks to stall: removed lifecycle kwargs collision (pages_count/first_page_url).
- Locked compact window for tiktok 0909128999 and shopee khogiadungcona at 620x480 in report flow, including login/fallback launch path.
- Added blank-tab cleanup in report tab selector to reduce tab growth.
- Live verify: report worker now runs non-chat jobs again (job 7110 completed, shopee run active).
- CDP readback confirms both windows stay at 620x480 with top positions and tab counts stable over 20s sample.

#### Next Actions
- Let current shopee cycle finish and verify latest order/finance/label statuses move from partial_error to completed where eligible.
- Run one explicit /report-run for sync_finance and retry_label for both shops to validate non-chat branches after fix.
- If user still sees big window, capture exact timestamp + port and read CDP bounds at that moment.

#### Files
- E:/shophuyvan-python-automation/oms_python/features/reports/run_report_jobs.py
- E:/shophuyvan-python-automation/oms_python/core/browser/lifecycle.py
- E:/bot-report-download-out.log
- E:/bot-report-download-err.log

#### Tests
- python -m py_compile run_report_jobs.py lifecycle.py: pass
- POST http://127.0.0.1:8765/report-run (job_ids 7105,7106): worker restarted and non-chat runs observed
- CDP bounds check ports 9331/9332: both 620x480
- CDP sample t1->t2 (20s): pages_count stable (9331: 3->3, 9332: 2->2)

#### Verification
- Non-chat execution verified via out log timestamps 15:58-16:02.
- Crash signature TypeError(lifecycle_message multiple values) no longer appears in new run interval.
- Window compact bounds verified live via Browser.getWindowBounds.

#### Blockers
- No blocker. Remaining work is long-cycle validation for finance/label branches.

#### Resume Prompt
Continue "Python automation report worker recovered + compact window lock" from this handoff. Re-read AGENTS.md, the relevant ShopHuyVan guards, and verify any drift-prone facts before editing or reporting pass.
---

## 6. Nguồn đã gộp: `handoff/20260530-163555-compact-window-tab-fix.md`

### Fix compact browser size + tab growth for TikTok and khogiadungcona

- Status: done
- Updated: 2026-05-30T09:35:55.116Z
- Repo: E:\shophuyvan-analytics
- Source file: 20260530-163555-compact-window-tab-fix.md

#### Summary
- Applied missing compact-lock paths in automation_browser.py so chat-send, chat-scan, and chat-warm all force per-shop compact bounds.
- Updated TikTok viewport guard to derive target from per-shop window config and keep compact mode locked instead of expanding to 1380x860.
- Updated tab selection to close duplicate same-platform pages before reuse to stop tab count growth.

#### Next Actions
- Monitor one full scheduler cycle; if any oversized window reappears, capture timestamp and port for CDP trace.
- If needed, extend same compact override strategy to any additional no-API shop profiles.

#### Files
- E:/shophuyvan-python-automation/oms_python/features/chat/automation_browser.py
- E:/shophuyvan-analytics/docs/handoff/LATEST.md

#### Tests
- python -m py_compile E:/shophuyvan-python-automation/oms_python/features/chat/automation_browser.py : pass
- POST http://127.0.0.1:8765/chat-warm (tiktok 0909128999): window_bounds 620x480
- POST http://127.0.0.1:8765/chat-warm (shopee khogiadungcona): window_bounds 620x480
- POST http://127.0.0.1:8765/chat-sync for both shops: pass and bounds remain compact
- CDP snapshot ports 9331/9332: pages_count=1 each, bounds=620x480

#### Verification
- Live CDP verify after sync: 9331 left=0 top=0 width=620 height=480 windowState=normal
- Live CDP verify after sync: 9332 left=630 top=0 width=620 height=480 windowState=normal
- 20s stability sample: tab count unchanged (1 -> 1 for both ports)

#### Blockers
- None

#### Resume Prompt
Continue "Fix compact browser size + tab growth for TikTok and khogiadungcona" from this handoff. Re-read AGENTS.md, the relevant ShopHuyVan guards, and verify any drift-prone facts before editing or reporting pass.
---

## 7. Nguồn đã gộp: `handoff/20260530-235438-flashsale-run-now-hotfix.md`

### Flash Sale run-now endpoint hotfix and production partial verify

- Status: needs_verification
- Updated: 2026-05-30T16:54:38.537Z
- Repo: E:\shophuyvan-analytics
- Source file: 20260530-235438-flashsale-run-now-hotfix.md

#### Summary
- Read required AGENTS/guards/docs and resumed from promotions handoff before editing.
- Fixed Flash Auto FE shop selection + retry/polling logic in apps/fe/js/dashboard/flash-auto.js.
- Fixed wrapper request body consumption and SQL fallback/runtime risk in flash-auto backend files.
- Switched Flash Auto adapter from flashdeal endpoints to shop_flash_sale endpoints and adjusted create/add/get flow.
- Deployed Worker and static to production; run-batch no longer returns error_not_found for chihuy1984.

#### Next Actions
- Verify promotions flash-auto UI on production desktop/tablet/mobile with profile E:/codex-chrome-profiles/shophuyvan-test.
- Trigger run-now from UI and confirm toast/history/readback align with API result (prepared or sent/verified depending auto_submit).
- If business expects live write immediately, confirm auto_submit=1 on target shop and rerun production check.
- Update scripts/test-promotions-ui.mjs expected script versions to restore regression gate.

#### Files
- apps/fe/js/dashboard/flash-auto.js
- apps/worker-api/src/routes/discounts/flash-deal-endpoints.js
- apps/worker-api/src/routes/discounts/flash-auto-run.js
- apps/worker-api/src/routes/discounts/flash-auto-settings.js
- apps/worker-api/src/discounts/flash-auto-engine.js
- docs/PROJECT-CURRENT-STATE.md
- docs/features/marketplace-api.md
- docs/features/marketplace-api.md

#### Tests
- before-edit hook: pass
- node --check flash-auto.js/flash-deal-endpoints.js/flash-auto-engine.js/flash-auto-run.js/flash-auto-settings.js: pass
- after-edit hook: pass
- before-final hook: pass (first run)
- POST production /api/discounts/flash-auto/run/batch shop chihuy1984: error_not_found removed; now prepared with timeslot_id and items_submitted

#### Verification
- Worker deploy versions: 0c7589cb-92f2-4d18-b24a-1f6e3d8865fb -> d3880c23-f932-45f8-a835-97005967a760 -> b70fe800-7b2d-420b-a96e-b5e52a1ea5e3
- Static deploy version: 61a5c7c1-00b8-4575-9fe8-b09a58701e95 (uploaded /js/dashboard/flash-auto.js)
- Production API readback verified; production UI viewport verification still missing due unavailable Playwright Chrome extension in current environment

#### Blockers
- Cannot complete in-thread UI desktop/tablet/mobile verification because Playwright tool cannot launch without Chrome extension in this environment

#### Resume Prompt
Continue "Flash Sale run-now endpoint hotfix and production partial verify" from this handoff. Re-read AGENTS.md, the relevant ShopHuyVan guards, and verify any drift-prone facts before editing or reporting pass.
---

## 8. Nguồn đã gộp: `handoff/20260531-010500-flashsale-timeslot-contract-fix.md`

### Flash Sale timeslot + flash_sale_id contract fix (production API verified)

- Status: needs_ui_verification
- Updated: 2026-05-31T01:05:00+07:00
- Repo: E:\shophuyvan-analytics

#### Summary
- Fixed backend route `apps/worker-api/src/routes/discounts/flash-deal-endpoints.js` for:
  - `timeslot_id` to `flash_sale_id` resolve before item read/update/delete.
  - admin guard on `POST /api/discounts/flash-deal/items/add`.
  - empty payload guard (`empty_item_payload`) before Shopee mutation.
  - auto default `start_time/end_time` on `/api/discounts/flash-deal/timeslots`.
- Deployed Worker latest version: `e10ec7c9-1b21-4f04-8510-7473f1ec5af4`.

#### Production checks done
- `GET /api/discounts/flash-deal/timeslots?shop=chihuy1984`
  - before: `400 shop_flash_sale_param_error`
  - after: `200` with `timeslots[]`.
- `GET /api/discounts/flash-deal/items?shop=chihuy1984&timeslot_id=<slot>`
  - returns `missing_flash_sale_id` when slot has no flash sale yet (expected with new contract).
- `POST /api/discounts/flash-auto/run` without auth returns `403 admin_required` (guard OK).

#### Endpoint status
- Shopee Flash Sale family (`shop_flash_sale/*`): available and in use.
- Lazada Flash Sale create/list/add/update/delete item: endpoint_not_available in public docs.

#### Remaining
- UI production verification desktop/tablet/mobile for run-now is pending due missing Playwright Chrome Extension in current environment.
- Need manual browser verification with profile `E:\codex-chrome-profiles\shophuyvan-test`.
---

## 9. Nguồn đã gộp: `handoff/20260601-115617-chat-zalo-settings-ai-safety.md`

### Chat/Zalo settings centralized and local AI safety lock

- Status: done
- Updated: 2026-06-01T04:56:17.297Z
- Repo: E:\shophuyvan-analytics
- Source file: 20260601-115617-chat-zalo-settings-ai-safety.md

#### Summary
- Moved Zalo helper operational settings into production /settings: scheduler, scan interval, profiles, safe-mode, auto-rule/account AI status, and disable auto-reply action.
- Locked local Zalo AI auto-reply behind ZALO_LOCAL_AI_REPLY_ENABLED=1 and autostart keeps both ZALO_AUTO_SEND_ENABLED=0 and ZALO_LOCAL_AI_REPLY_ENABLED=0.
- Restarted the exact local helper PID and verified the new helper response exposes localAiReplyEnabled=false, autoRules=false, account AI off, and both Zalo profiles connected.
- Updated Chat/CSKH notification title/data so in-page notifications include channel, sender, and message content.
- Deployed production static twice: settings version 9af0b5c7-50d3-4e12-8638-0bb5c3adca00 and chat-notice version 3c192c55-2ff0-4fba-8f88-f2da43ce47b7.

#### Next Actions
- If continuing cleanup, audit and retire the local Zalo KB/routes only after backing up incident evidence and confirming no local UI caller still needs /api/kb/*.
- If user reports new Zalo duplicate/wrong-thread data, re-run logged-in Zalo profile checks at CDP 9241/9242 and Chat Core readback before editing again.

#### Files
- apps/fe/settings.html
- apps/fe/css/dashboard/chat-settings.css
- apps/fe/js/dashboard/chat-settings.js
- apps/fe/js/dashboard/chat/data.js
- apps/fe/pages/chat-cskh.html
- apps/fe/js/dashboard/chat/*.js version query bump
- E:\tool zalo\server.js
- E:\tool zalo\start-zalo-all.ps1
- docs/PROJECT-CURRENT-STATE.md

#### Tests
- node --check apps/fe/js/dashboard/chat-settings.js: pass
- node --check E:\tool zalo\server.js: pass
- node scripts/test-ui-design-system-guard.mjs: pass
- node --check apps/fe/js/dashboard/chat/*.js: pass
- Scoped mojibake scan: pass
- ECC hook before-edit/after-edit for E:\shophuyvan-analytics and E:\tool zalo: pass

#### Verification
- Production /settings opened with ShopHuyVan Chrome profile via CDP 9333; Zalo safe-mode card showed helper 8794, scheduler running, both profiles open, local AI and auto-send off.
- Clicked Disable Zalo auto-reply on production /settings and read back all rules/accounts off.
- Clicked Save Zalo helper on production /settings and verified safe-mode stayed on with scanValue=30.
- Responsive checks for /settings mobile 390x844, tablet 768x1024, desktop 1440x900: overflowX=false.
- Production /pages/chat-cskh.html loaded module version chat-notice-20260601a; simulated Zalo customer message showed toast 'Zalo - Khach Test Zalo: ok test noi dung thong bao' (production UI uses the middle dot separator).

#### Blockers
- None

#### Resume Prompt
Continue "Chat/Zalo settings centralized and local AI safety lock" from this handoff. Re-read AGENTS.md, the relevant ShopHuyVan guards, and verify any drift-prone facts before editing or reporting pass.
---

## 10. Nguồn đã gộp: `handoff/20260601-131835-zalo-ai-settings-training.md`

### Settings Zalo AI reply configuration and training

- Status: done
- Updated: 2026-06-01T06:18:35.886Z
- Repo: E:\shophuyvan-analytics
- Source file: 20260601-131835-zalo-ai-settings-training.md

#### Summary
- Added a real Zalo auto-reply configuration panel at the top of /settings tab Kenh chat.
- Saved reply style, welcome template, first-inbound template, training notes, and future auto-send delay into Chat settings as zalo_reply_config.
- Merged the Zalo training section into ai_learning_notes so the current AI context can read it.
- Mirrored safe greeting templates to the local Zalo helper while keeping welcome/first-inbound auto rules off.
- Renamed technical labels in this panel to operator-facing Vietnamese labels.

#### Next Actions
- Only enable Zalo AI auto-send later after adding reviewed rules, visible countdown, cancel action, and live conversation tests.
- If Zalo replies are still irrelevant, inspect AI prompt composition and ensure zalo_reply_config is included in the actual suggestion path.
- Clean up old local Zalo KB/routes only after confirming no production caller still depends on them.

#### Files
- apps/fe/settings.html
- apps/fe/js/dashboard/chat-settings.js
- apps/fe/css/dashboard/chat-settings.css
- docs/PROJECT-CURRENT-STATE.md

#### Tests
- node --check apps/fe/js/dashboard/chat-settings.js: pass
- node scripts/test-ui-design-system-guard.mjs: pass
- Scoped mojibake scan for settings/chat-settings files: pass
- ECC hook before-edit: pass
- ECC hook after-edit: pass

#### Verification
- Deployed static shophuyvan-analytics version 8593b41f-a008-4950-9bd1-460a9522c742.
- Production /settings tab Kenh chat loaded script/css cache-bust zalo-ai-training-20260601e.
- Clicked Save Zalo AI config on production; toast confirmed saved and safe auto-send lock.
- Chat Worker readback shows Vietnamese zalo_reply_config and ai_learning_notes marker Zalo - cach tra loi rieng.
- Zalo local readback shows autoSendEnabled=false, localAiReplyEnabled=false, auto rules false, both accounts connected and AI off.
- Production desktop 1366x900, tablet 820x1180, mobile 390x844: overflowX=false and first card is Tu tra loi Zalo.

#### Blockers
- None

#### Resume Prompt
Continue "Settings Zalo AI reply configuration and training" from this handoff. Re-read AGENTS.md, the relevant ShopHuyVan guards, and verify any drift-prone facts before editing or reporting pass.
---

## 11. Nguồn đã gộp: `handoff/20260602-211909-chat-ai-agent-settings-phase-1.md`

### Chat AI Agent Settings Phase 1

- Status: in_progress
- Updated: 2026-06-02T14:19:09.791Z
- Repo: E:\shophuyvan-analytics
- Source file: 20260602-211909-chat-ai-agent-settings-phase-1.md

#### Summary
- Added Settings UI for AI CSKH training: role, allowed data sources, confidence gate, handoff rule, evidence requirement, future cancel countdown.
- Stored new configuration through Chat settings as chat_ai_agent_config and kept Zalo configuration as zalo_reply_config.
- Merged managed AI CSKH and Zalo training sections into ai_learning_notes so current AI suggestions can use the rules before backend structured-agent work.
- Split AI/Zalo settings logic into apps/fe/js/dashboard/chat-settings-agent.js; chat-settings.js is now below 30KB.
- Zalo helper mirroring still forces autoWelcomeOnNewFriend=false and autoGreetOnFirstInbound=false; Zalo auto-send remains locked.

#### Next Actions
- Open /settings and save Hu?n luy?n AI CSKH, then read back chat_ai_agent_config from /api/chat/settings.
- Run UI design guard and browser verification on desktop, tablet, and mobile viewports.
- Deploy FE static only after local/browser verification passes.
- Next phase: update AI suggestion backend to read chat_ai_agent_config structurally and return evidence/risk before staff sends.

#### Files
- apps/fe/settings.html
- apps/fe/js/dashboard/chat-settings.js
- apps/fe/js/dashboard/chat-settings-agent.js
- apps/fe/css/dashboard/chat-settings.css
- docs/features/chat-cskh.md
- docs/PROJECT-CURRENT-STATE.md

#### Tests
- node --check apps/fe/js/dashboard/chat-settings.js: pass
- node --check apps/fe/js/dashboard/chat-settings-agent.js: pass
- node scripts/test-chat-ai-policy.mjs: pass
- node scripts/test-chat-ai-context.mjs: pass

#### Verification
- Not deployed yet in this handoff.
- Production/browser settings save-readback still pending.

#### Blockers
- No blocker yet.

#### Resume Prompt
Continue "Chat AI Agent Settings Phase 1" from this handoff. Re-read AGENTS.md, the relevant ShopHuyVan guards, and verify any drift-prone facts before editing or reporting pass.
---

## 12. Nguồn đã gộp: `handoff/20260602-213930-chat-ai-agent-settings-phase-1-verified.md`

### Chat AI Agent Settings Phase 1

- Status: verified
- Updated: 2026-06-02T14:39:30.920Z
- Repo: E:\shophuyvan-analytics
- Source file: 20260602-213930-chat-ai-agent-settings-phase-1-verified.md

#### Summary
- Added production Settings UI for AI CSKH training: role, allowed data sources, confidence gate, handoff rule, evidence requirement, future cancel countdown.
- Stored new configuration through Chat settings as chat_ai_agent_config and kept Zalo configuration as zalo_reply_config.
- Merged managed AI CSKH and Zalo training sections into ai_learning_notes so current AI suggestions can use the rules before backend structured-agent work.
- Split AI/Zalo settings logic into apps/fe/js/dashboard/chat-settings-agent.js; chat-settings.js is now below 30KB.
- Zalo helper mirroring still forces autoWelcomeOnNewFriend=false and autoGreetOnFirstInbound=false; production readback confirms Zalo auto-send remains locked.

#### Next Actions
- Next phase: update AI suggestion backend to read chat_ai_agent_config structurally and return evidence/risk before staff sends.
- Add one-click approved-reply learning from staff-sent replies, excluding private customer data unless staff edits it.
- Do not enable Zalo auto-send until source evidence, countdown, cancel, and audit logging are implemented and verified.

#### Files
- apps/fe/settings.html
- apps/fe/js/dashboard/chat-settings.js
- apps/fe/js/dashboard/chat-settings-agent.js
- apps/fe/css/dashboard/chat-settings.css
- docs/features/chat-cskh.md
- docs/PROJECT-CURRENT-STATE.md

#### Tests
- node --check apps/fe/js/dashboard/chat-settings.js: pass
- node --check apps/fe/js/dashboard/chat-settings-agent.js: pass
- node scripts/test-chat-ai-policy.mjs: pass
- node scripts/test-chat-ai-context.mjs: pass
- node scripts/test-ui-design-system-guard.mjs: pass
- ECC before-edit and after-edit: pass

#### Verification
- Deployed FE static shophuyvan-analytics version 7a30bba9-276e-478a-9599-a827854c4912.
- Production /settings save/readback pass for chat_ai_agent_config, ai_learning_notes managed sections, raw_conversation_learning=false, Zalo suggest_only.
- Production K?nh chat shows Zalo helper 8794 connected, local AI off, auto sender off, safe mode on.
- Production mobile/tablet/desktop no horizontal overflow; console errors/warnings = 0.

#### Blockers
- No blocker for Phase 1.

#### Resume Prompt
Continue "Chat AI Agent Settings Phase 1" from this handoff. Re-read AGENTS.md, the relevant ShopHuyVan guards, and verify any drift-prone facts before editing or reporting pass.
---

## 13. Nguồn đã gộp: `handoff/20260603-123649-chat-ai-approved-learning-phase-3.md`

### Chat AI Agent Phase 3 approved learning

- Status: done
- Updated: 2026-06-03T05:36:49.779Z
- Repo: E:\shophuyvan-analytics
- Source file: 20260603-123649-chat-ai-approved-learning-phase-3.md

#### Summary
- Implemented approved-learning memory in Chat Worker with sanitization, dedupe, status toggles, and learning audit logs.
- Settings page now manages B? nh? tr? l?i in one place: add, edit, disable, enable, delete, search, status filter, and audit history.
- Chat UI only learns after a staff reply is sent successfully; learning before send is blocked.
- Production full-flow created a test memory row, redacted private data, toggled disabled/enabled, edited, audited, deleted, and cleaned the test row.

#### Next Actions
- Do not reopen Zalo auto-send until Phase 4 countdown/cancel, policy gate, source evidence, and send-result audit are designed and verified.
- If AI suggestion quality is poor, first check Gemini key health because production status can fall back when keys fail.
- If Settings UI is edited again, keep chat-settings.js under 30KB and continue using chat-settings-knowledge.js for memory management.

#### Files
- apps/chat-worker-api/src/core/ai-knowledge-core.js
- apps/chat-worker-api/src/core/ai-learning-sanitize-core.js
- apps/chat-worker-api/src/routes/ai.js
- apps/chat-worker-api/src/routes/settings.js
- apps/chat-worker-api/src/index.js
- apps/chat-worker-api/src/core/ai-policy-core.js
- apps/chat-worker-api/wrangler.toml
- apps/fe/settings.html
- apps/fe/js/dashboard/chat-settings.js
- apps/fe/js/dashboard/chat-settings-knowledge.js
- apps/fe/js/dashboard/chat/events.js
- apps/fe/js/dashboard/chat/render.js
- apps/fe/css/dashboard/chat-settings.css
- scripts/test-chat-ai-approved-learning.mjs
- docs/features/chat-cskh.md
- docs/PROJECT-CURRENT-STATE.md

#### Tests
- node scripts/test-chat-ai-approved-learning.mjs: pass
- node scripts/test-chat-ai-policy.mjs: pass
- npm run check in apps/chat-worker-api: pass
- node scripts/test-ui-design-system-guard.mjs: pass
- node --check for touched JS files: pass
- ECC hook before-edit and after-edit: pass earlier in implementation; before-final still required if new edits occur.

#### Verification
- Chat Worker production shophuyvan-chat-api version 9bb26567-4ae8-4555-a964-e912e57a2f8d deployed.
- Static production shophuyvan-analytics version cf6539de-af91-4592-ae36-8e4c0b00adf8 deployed.
- Production Settings full-flow passed in Chrome headful: create, redact private data, disable, enable, edit, audit, delete, cleanup.
- Responsive screenshots saved: .playwright-mcp/chat-ai-learning-desktop.png, tablet.png, mobile.png; no horizontal overflow and no important console errors.

#### Blockers
- None

#### Resume Prompt
Continue "Chat AI Agent Phase 3 approved learning" from this handoff. Re-read AGENTS.md, the relevant ShopHuyVan guards, and verify any drift-prone facts before editing or reporting pass.
---

## 14. Nguồn đã gộp: `handoff/20260603-131124-chat-ai-safe-mode-status-refresh.md`

### Chat AI safe-mode status refresh and backend guard

- Status: done
- Updated: 2026-06-03T14:55:00+07:00
- Repo: E:\shophuyvan-analytics
- Source file: 20260603-131124-chat-ai-safe-mode-status-refresh.md

#### Summary
- Verified production Gemini keys: /api/chat/ai/test returned active with 2 saved keys.
- Patched backend settings normalization locally so stale allow_auto_send=true cannot survive when chat_ai_agent_config.mode is suggest_only.
- Patched Settings UI so Test Gemini reloads status after the test.
- Deployed static shophuyvan-analytics version 034d97f6-3755-46c1-8c44-a973477cb715.
- Locked production settings through /api/chat/settings: ai_mode=suggest_only, allow_auto_send=false, agent mode suggest_only, Zalo mode suggest_only.
- Verified production AI suggest on a Shopee bridge conversation returns policy_status=needs_review and auto_send=false, then rejected the test suggestion.
- Refreshed Wrangler OAuth with Cloudflare account zacha030596@gmail.com / 39cf0fe9b3eda88bda53e369770cabeb.
- Deployed Chat Worker shophuyvan-chat-api version f6a05400-969d-4048-aeb0-2b776a2650c9.
- Verified backend guard is live on production after deploy: settings remain suggest_only and allow_auto_send=false; safe AI suggest remains needs_review and auto_send=false.

#### Next Actions
- Do not start Phase 4 auto-send until countdown/cancel/policy/evidence/send-result audit is implemented and verified.

#### Files
- apps/chat-worker-api/src/core/ai-settings-defaults.js
- apps/chat-worker-api/src/core/conversation-core.js
- apps/fe/js/dashboard/chat-settings.js
- scripts/test-chat-ai-policy.mjs
- docs/PROJECT-CURRENT-STATE.md
- docs/features/chat-cskh.md

#### Tests
- node --check apps/chat-worker-api/src/core/ai-settings-defaults.js apps/chat-worker-api/src/core/conversation-core.js apps/fe/js/dashboard/chat-settings.js: pass
- node scripts/test-chat-ai-policy.mjs: pass
- npm run check in apps/chat-worker-api: pass
- node scripts/test-ui-design-system-guard.mjs --files apps/fe/js/dashboard/chat-settings.js: pass
- wrangler whoami: pass on zacha030596@gmail.com / 39cf0fe9b3eda88bda53e369770cabeb
- npx wrangler deploy in apps/chat-worker-api: pass, version f6a05400-969d-4048-aeb0-2b776a2650c9
- ECC after-edit: pass
- ECC before-final: pass

#### Verification
- Production /api/chat/ai/status: active, Gemini key count 2.
- Production /api/chat/settings: allow_auto_send=false, ai_mode=suggest_only, agent mode suggest_only, Zalo mode suggest_only.
- Chrome/CDP 127.0.0.1:9333 /settings?v=chat-ai-safe-20260603b: AI active, 2/5 keys, allowAutoSend unchecked, aiMode suggest_only, agentReplyMode suggest_only, desktop overflowX=false.
- Clicked Test Gemini in production Settings via CDP: Gemini test passed, status remained active.
- Production AI suggest safe readback: provider gemini, policy_status needs_review, allowed_to_send=false, auto_send=false; test suggestion rejected.
- Production /settings?v=chat-ai-backend-f6a05400 via Chrome CDP: AI active, saved 2/5 keys, aiMode=suggest_only, allowAutoSend=false, agentMode=suggest_only, zaloMode=suggest_only.
- Clicked production Test Gemini via #testGeminiBtn: toast "Gemini hoat dong tot. Da nhan 2/5 key."; status remains active.
- Responsive CDP readback: desktop 1366x900, tablet 820x1180, mobile 390x844 all overflowX=false.

#### Blockers
- None for this handoff. Backend Chat Worker deploy blocker was resolved by OAuth into zacha030596@gmail.com on account 39cf0fe9b3eda88bda53e369770cabeb.

#### Resume Prompt
This handoff is done. For the next phase, continue only if implementing guarded auto-send with countdown/cancel/policy/evidence/send-result audit; otherwise keep Zalo and Chat AI in suggest_only.
---

## 15. Nguồn đã gộp: `handoff/20260603-154422-chat-ai-guarded-auto-send-readiness.md`

### Chat AI guarded auto-send readiness deployed

- Status: done
- Updated: 2026-06-03T08:44:22.264Z
- Repo: E:\shophuyvan-analytics
- Source file: 20260603-154422-chat-ai-guarded-auto-send-readiness.md

#### Summary
- Backend scheduled auto-send is blocked by default and requires explicit env + guarded settings.
- AI suggest now returns auto_send_readiness with visible countdown and cancel requirements.
- Chat composer includes guarded countdown shell, but production remains suggest_only so current AI drafts only.
- Deployed Chat Worker shophuyvan-chat-api version 681fc9c6-a396-4f7f-a427-1a690b353d72.
- Deployed static shophuyvan-analytics final version 708784cb-a7e7-481f-a133-5cf14a4ab1f2.

#### Next Actions
- Keep Zalo/Facebook/marketplace AI in suggest_only unless guarded auto-send is explicitly enabled and verified per channel.
- If enabling auto-send later, verify countdown, cancel on edit/new customer message, bridge send result, and audit logs in production before allowing it.

#### Files
- apps/chat-worker-api/src/core/ai-agent-evidence-core.js
- apps/chat-worker-api/src/core/ai-policy-core.js
- apps/chat-worker-api/src/core/sync-core.js
- apps/fe/js/dashboard/chat/auto-send.js
- apps/fe/js/dashboard/chat/events.js
- apps/fe/js/dashboard/chat/render.js
- apps/fe/js/dashboard/chat/state.js
- apps/fe/css/dashboard/chat.css
- apps/fe/pages/chat-cskh.html
- scripts/test-chat-ai-policy.mjs
- docs/PROJECT-CURRENT-STATE.md
- docs/features/chat-cskh.md

#### Tests
- node --check changed Chat Worker core files: pass
- node --check changed Chat frontend files: pass
- node scripts/test-chat-ai-policy.mjs: pass
- npm run check in apps/chat-worker-api: pass
- node scripts/test-ui-design-system-guard.mjs for changed Chat UI files: pass
- ECC before-edit/after-edit hooks: pass

#### Verification
- Production /api/chat/settings: ai_mode=suggest_only, allow_auto_send=false, agent mode suggest_only.
- Production /api/chat/ai/status: active with 2 Gemini keys.
- Production /api/chat/ai/suggest on real Lazada bridge conversation: auto_send=false, readiness eligible=false, visible countdown required; test suggestion rejected.
- Chrome CDP 127.0.0.1:9333 production /pages/chat-cskh?v=chat-auto-send-20260603a&verify=708784cb: clicked Goi y AI, draft/evidence appeared, shop message count unchanged, countdown false, sending false, no Failed to fetch.
- Responsive production readback: desktop 1366x900, tablet 820x1180, mobile 390x844 all overflowX=false, controls visible, no console warnings/errors.

#### Blockers
- None for this phase. Auto-send remains intentionally locked by settings/env until a separate guarded channel verification is requested.

#### Resume Prompt
Continue "Chat AI guarded auto-send readiness deployed" from this handoff. Re-read AGENTS.md, the relevant ShopHuyVan guards, and verify any drift-prone facts before editing or reporting pass.
---

## 16. Nguồn đã gộp: `handoff/20260603-chat-ai-agent-evidence-phase-2.md`

### Chat AI Agent Phase 2

- Status: verified
- Updated: 2026-06-03T00:00:00+07:00
- Repo: E:\shophuyvan-analytics

#### Summary
- Backend AI suggestion now reads `chat_ai_agent_config` structurally through `ai-agent-evidence-core.js`.
- Each AI draft stores and returns source/risk evidence in `suggestion.prompt_context`.
- Chat UI shows evidence before staff sends: enabled sources, matched order/product evidence, missing context, and handoff reason.
- Draft cleanup removes internal `Nguồn/Căn cứ/Rủi ro/Source/Evidence/Risk` lines from customer-facing text.
- Auto-send remains locked: production response verifies `policy_status=needs_review`, `agent_mode=suggest_only`, `auto_send=false`.

#### Files
- apps/chat-worker-api/src/core/ai-agent-evidence-core.js
- apps/chat-worker-api/src/core/ai-policy-core.js
- apps/chat-worker-api/src/core/ai-settings-defaults.js
- apps/fe/js/dashboard/chat/render.js
- apps/fe/js/dashboard/chat/events.js
- apps/fe/pages/chat-cskh.html
- scripts/test-chat-ai-policy.mjs
- docs/features/chat-cskh.md
- docs/PROJECT-CURRENT-STATE.md

#### Tests
- node --check for touched Chat Worker and Chat UI JS: pass
- node scripts/test-chat-ai-policy.mjs: pass
- node scripts/test-chat-ai-context.mjs: pass
- ECC before-edit and after-edit: pass

#### Deploy
- Chat Worker `shophuyvan-chat-api`: version `4b08df34-187f-4690-8e5a-7250ac9ebcb7`, account `39cf0fe9b3eda88bda53e369770cabeb`.
- Static `shophuyvan-analytics`: version `fb62add1-fe62-42b6-9b2b-a7cfa4fe4929`, account `efe50fab1dd644088d681fb14a4838ae`.
- Worker chính `huyvan-worker-api`: not deployed.

#### Verification
- Production `POST /api/chat/ai/suggest` returns `policy_status=needs_review`, `agent_mode=suggest_only`, `agent_handoff_required=true`, `agent_handoff_reason=Chưa khớp được đơn hàng với hội thoại`, `auto_send=false`, `provider=gemini`, `ai_status=active`.
- Production `pages/chat-cskh.html?v=chat-ai-evidence-20260603a` opened with Chrome profile `E:\codex-chrome-profiles\shophuyvan-test`; clicked `Gợi ý AI`; evidence block rendered; toast asks staff to read evidence before sending; `Gửi` was not clicked.
- Desktop/tablet/mobile viewport checks pass: evidence, composer, and send button visible; no horizontal overflow.

#### Next Actions
- Phase 3: add approved-learning loop from staff-approved/sent replies, with private-data cleanup before saving reusable memory.
- Keep Zalo auto-send off until source evidence, countdown/cancel, send bridge, and audit log are implemented and verified in production.

#### Resume Prompt
Continue "Chat AI Agent Phase 2" from this handoff. Re-read AGENTS.md, Chat/Core/UI guards, and `docs/PROJECT-CURRENT-STATE.md`; next step is Phase 3 approved-learning loop, not redoing settings or evidence.
