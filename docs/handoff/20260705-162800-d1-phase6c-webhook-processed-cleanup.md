# D1 Phase 6C webhook processed cleanup

- Status: completed
- Updated: 2026-07-05T09:28:00Z
- Repo: E:\shophuyvan-analytics

## Summary
- Phase 6A completed earlier: old `order_workflow_mutation_audit.metadata_json` no-change rows were compacted and archived under LOG_DB archive id `4`.
- Phase 6B completed earlier: terminal `jobs.payload/log_text` before `2026-07-01` was compacted and archived under LOG_DB archive id `5`.
- Phase 6C archived and deleted processed `marketplace_webhook_events` rows with status `ok` or `signature_watch` before `2026-06-28`.
- `sync_error` rows were intentionally kept.
- No business truth rows were deleted.
- No production Worker/static deploy was run.

## Phase 6C Target
- Predicate: `status IN ('ok','signature_watch')`, `date(processed_at) <= date('2026-06-27')`, payload/message length over `180`, payload not already compacted.
- Before cleanup: `6768` rows, `payload=11615069` chars, `message=283788` chars, total `11898857` chars.
- Id range: `19899..27101`.
- Date range: `2026-06-14 00:04:40..2026-06-27 23:52:21`.

## Backup And Archive
- Local backup: `E:\shophuyvan-runtime\d1-optimization\20260705-phase6c-webhook-events\marketplace_webhook_events-ok-signature-watch-before-20260628.jsonl.gz`
- Remote R2 key: `archives/d1/marketplace_webhook_events/2026-07-05/manual-delete-ok-signature-watch-before-20260628-phase6c.jsonl.gz`
- SHA-256: `2cd745c14369ba061b9a9854a4133a387fb8a38e812cdb9041895eafb032a397`
- Remote R2 readback hash matched the local backup.
- LOG_DB `d1_retention_archive_objects` row: `id=6`, `table_name=marketplace_webhook_events`, `action_type=manual_delete_processed_ok_signature_watch`, `row_count=6768`, `approx_bytes=11898857`.

## Readback
- Deleted rows: `6768`.
- Remaining Phase 6C target: `0` rows.
- Old `sync_error` rows before/equal `2026-06-27`: `427` rows kept.
- Current webhook status totals after cleanup: `signature_watch=2946`, `sync_error=1259`, `ok=8`.

## D1 Size
- Phase 6A post-run measurement: `428728320` bytes, `85.75%`.
- Phase 6B post-run measurement: `415993856` bytes, `83.20%`.
- Phase 6C post-run measurement: `398528512` bytes, `79.71%`, `101471488` bytes remaining.
- Measurement artifact: `E:\shophuyvan-runtime\monitoring\d1-capacity\d1-capacity-2026-07-05T09-26-24-593Z.json`

## Next Actions
- Phase 6D: rerun a read-only cross-table payload audit after Phase 6A/6B/6C.
- Do not compact `product_ai_jobs` until proving generated knowledge/results are materialized.
- Do not shorten ADS raw retention to 14 days without a separate confirmation.
- If Main D1 still needs deeper physical shrink, prepare a controlled D1 export/import or clone/switchover confirmation plan before touching production binding.

## Resume Prompt
Continue D1 Phase 6 after Phase 6C. Re-read AGENTS.md and cleanup guard. Do not repeat Phase 6A, Phase 6B, or Phase 6C. Start with a read-only payload audit and only mutate another table after exact backup, remote R2 upload/hash check, and LOG_DB metadata insert. Keep mutation batches at max 500 rows per statement.
