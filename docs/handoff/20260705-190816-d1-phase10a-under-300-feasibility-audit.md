# D1 Phase 10A under-300MB feasibility audit

- Status: needs_confirmation
- Updated: 2026-07-05T12:08:16Z
- Repo: E:\shophuyvan-analytics

## Summary
- Phase 10A read-only audit completed for the user's target of getting Main D1 below 300MB.
- Latest canonical Main D1 measurement is `402354176` bytes, `80.47%`, with `97645824` bytes remaining before the Free 500MB DB limit.
- Target below `300MB` requires at least `102354176` bytes of physical shrink from the current size; a safer planning target is about `120MB`.
- No production data was mutated. Every D1 audit query returned `changed_db=false` and `rows_written=0`.
- Conclusion: safe remaining cleanup exists, but it is not enough by itself to reliably reach below 300MB. A controlled D1 repack/clone/export-import path is likely required if the hard target is below 300MB.

## Audit Results
- `marketplace_ads_campaign_snapshots.raw_data`: `36910` rows / `23554650` chars total; optional 14-day cut has `5637` rows / `12399913` chars; 30-day target is `0`.
- `order_analytics.source_json+formula_display_json`: `5622` rows / `21127845` chars; old-90-day eligible rows are `0`, so current retention cannot safely compact it yet.
- `order_fee_details.raw_data`: `3297` rows / `14219735` chars; TikTok old-90 eligible rows are `0`, so this remains Finance Core raw truth.
- `product_ai_jobs.payload_json+result_json`: `288` rows / `12399272` chars; old terminal candidate is `80` rows / `4980225` chars, with only `62/80` linked to `knowledge_id`.
- `marketplace_webhook_events.payload+message`: `4296` rows / `5365587` chars; old processed candidate only `435` rows / `124758` chars.
- `jobs.payload+log_text`: `14366` rows / `5071285` chars; old terminal uncompacted candidate only `113` rows / `11752` chars.
- `order_workflow_mutation_audit.metadata_json`: `129414` rows / `7060341` chars; no-change uncompacted candidate is `0`.

## Next Actions
- Confirm whether to run Phase 10B safe compaction only: Product AI old terminal payload after Product Core proof, plus optional ADS 14-day raw only if explicitly approved.
- If the real requirement is hard `<300MB`, prepare Phase 10C controlled D1 repack/clone/export-import plan with full backup, schema/data readback, staging verification, rollback, and explicit user confirmation before any production binding switch.
- Do not casually compact `order_analytics` or `order_fee_details`; they are active read-model/Finance raw truth.

## Files
- docs/PROJECT-CURRENT-STATE.md
- docs/changelog.md
- docs/handoff/LATEST.md
- docs/handoff/20260705-190816-d1-phase10a-under-300-feasibility-audit.md

## Tests
- `rg --version`: pass.
- `node scripts\measure-d1-capacity.mjs --no-monitor-push`: pass, current size `402354176`.
- Remote D1 SELECT audit: pass, all `changed_db=false`, `rows_written=0`.
- Hook before-edit: pass with existing warnings only.

## Verification
- Production D1 read-only only; no delete, update, insert, archive, compact, deploy, or binding change was run in Phase 10A.

## Blockers
- User confirmation is required before any Phase 10B compaction or Phase 10C D1 repack/clone/switchover.

## Resume Prompt
Continue "D1 Phase 10A under-300MB feasibility audit" from this handoff. Re-read AGENTS.md and cleanup guard, then ask for confirmation before any production D1 mutation. If user approves the hard below-300MB target, prepare controlled D1 repack/clone/export-import with rollback instead of casually compacting active business read-model tables.
