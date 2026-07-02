# OMS frontend import contract hotfix

- Status: blocked
- Updated: 2026-07-02T12:00:39.730Z
- Repo: E:\shophuyvan-analytics
- Source file: 20260702-190039-oms-frontend-import-hotfix.md

## Summary
- Re-verified production OMS blank page as a frontend ES module contract failure, not missing order data.
- Patched apps/fe/js/modules/oms-render.js to import popup helpers directly from oms-fee-popup.js and removed unused popup imports from oms-fee-render.js.
- Recorded the local-only hotfix state and deploy blocker in docs/PROJECT-CURRENT-STATE.md.

## Next Actions
- Decide with the user how to handle the dirty apps/fe worktree before any production FE publish.
- If approved, run the canonical FE deploy lane and then verify production OMS desktop/tablet/mobile plus console clean state.
- Re-fetch live oms-render.js and oms-fee-render.js after deploy to confirm production serves the fixed bundle.

## Files
- apps/fe/js/modules/oms-render.js
- apps/fe/js/modules/oms-fee-render.js
- docs/PROJECT-CURRENT-STATE.md
- docs/handoff/LATEST.md

## Tests
- Hook before-edit: pass
- node --check apps/fe/js/modules/oms-render.js: pass
- node --check apps/fe/js/modules/oms-fee-render.js: pass
- node --check apps/fe/js/modules/oms-fee-popup.js: pass
- node --check apps/fe/js/features/oms-dashboard/oms-dashboard-inline-1.js: pass
- npm run deploy:fe:static:check: pass

## Verification
- Production OMS still not redeployed in this turn.
- Deploy preflight proved FE publish would currently include 142 dirty apps/fe entries outside the hotfix scope.

## Blockers
- Canonical FE deploy publishes the entire apps/fe tree, and the current repo has many unrelated dirty FE changes that would be pushed with the OMS fix.

## Resume Prompt
Continue "OMS frontend import contract hotfix" from this handoff. Re-read AGENTS.md, the relevant ShopHuyVan guards, and verify any drift-prone facts before editing or reporting pass.
