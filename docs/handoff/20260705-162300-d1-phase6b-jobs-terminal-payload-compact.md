# D1 Phase 6B jobs terminal payload compact

- Status: completed
- Updated: 2026-07-05T09:23:00Z
- Repo: E:\shophuyvan-analytics

## Summary
- Phase 6A completed earlier: old `order_workflow_mutation_audit.metadata_json` no-change rows were compacted and archived under LOG_DB archive id `4`.
- Phase 6B compacted terminal `jobs.payload/log_text` before `2026-07-01`.
- No business truth rows were deleted.
- No production Worker/static deploy was run.

## Phase 6B Target
- Predicate: terminal status in `completed`, `completed_no_change`, `failed`, `runner_timeout`, `runner_requires_login`; `date(created_at) <= date('2026-06-30')`; payload/log length over `180`; payload not already compacted.
- Before compact: `10849` rows, `payload=4481712` chars, `log_text=14561811` chars, total `19043523` chars.
- Id range: `9804..22255`.
- Date range: `2026-06-04 05:45:34..2026-06-30 15:52:21`.

## Backup And Archive
- Local backup: `E:\shophuyvan-runtime\d1-optimization\20260705-phase6b-jobs-history\jobs-terminal-before-20260701-payload-log.jsonl.gz`
- Remote R2 key: `archives/d1/jobs/2026-07-05/manual-compact-history-payload-log-before-20260701-phase6b.jsonl.gz`
- SHA-256: `e75c2fcc86176fb1078fcc40b2bcf7521269a8868e0b96c9f2381b311c0d0684`
- Remote R2 readback hash matched the local backup.
- LOG_DB `d1_retention_archive_objects` row: `id=5`, `table_name=jobs`, `action_type=manual_compact_history_payload_log`, `row_count=10849`, `approx_bytes=19043523`.

## Readback
- Remaining Phase 6B target after compact: `0` rows.
- Compacted rows: `10849`.
- Marker payload: `{"archive_id":5,"payload_compacted":true}`.
- Marker log_text: `[archived_to_log_db:5]`.
- Compacted payload/log chars: `683487`, down from `19043523`.

## D1 Size
- Phase 6A post-run measurement: `428728320` bytes, `85.75%`, `71271680` bytes remaining.
- Phase 6B post-run measurement: `415993856` bytes, `83.20%`, `84006144` bytes remaining.
- Physical D1 reduction from Phase 6A post-run: about `12734464` bytes.
- Measurement artifact: `E:\shophuyvan-runtime\monitoring\d1-capacity\d1-capacity-2026-07-05T09-21-02-572Z.json`

## Operational Note
- A first compact command for `jobs` hit Windows command-line length and only compacted the last `2430` rows.
- The remaining `8419` rows were rerun in smaller request groups with explicit exit-code checking.
- Final readback confirms all `10849` backed-up target rows were compacted.

## Next Actions
- Phase 6C: backup to R2/LOG_DB and compact processed `marketplace_webhook_events` payload/message before `2026-06-28`.
- If Main D1 still needs deeper physical shrink after Phase 6C, prepare a separate confirmation plan for controlled D1 export/import or clone/switchover.

## Resume Prompt
Continue D1 Phase 6 after Phase 6B. Re-read AGENTS.md and cleanup guard. Do not repeat Phase 6A or Phase 6B. Start Phase 6C only after read-only target verification, exact backup, remote R2 upload/hash check, and LOG_DB metadata insert. Keep mutation batches at max 500 rows per statement.
