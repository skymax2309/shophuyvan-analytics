# D1 Phase 6A order workflow mutation audit compact

- Status: completed
- Updated: 2026-07-05T09:12:00Z
- Repo: E:\shophuyvan-analytics

## Summary
- Phase 6A compacted old `order_workflow_mutation_audit.metadata_json` no-change rows in Main D1.
- Scope was exact predicate: `mutation_status='skipped_no_change' AND date(created_at) < '2026-07-05'`.
- No order/product/finance/label/tracking/chat business truth rows were deleted.
- No production Worker/static deploy was run in this phase.

## Backup And Archive
- Local backup: `E:\shophuyvan-runtime\d1-optimization\20260705-phase6a-order-workflow-mutation-audit\order_workflow_mutation_audit-skipped_no_change-before-20260705.jsonl.gz`
- Backup rows: `106698`
- Backup SHA-256: `d68dc9f976a2c78b96a5fec158880686c6e32a61fcf6b6f2df364e7c47e2f8ad`
- Backup size: `2627675` bytes
- Remote R2 key: `archives/d1/order_workflow_mutation_audit/2026-07-05/manual-compact-metadata-skipped-no-change-before-20260705-phase6a.jsonl.gz`
- Remote R2 readback hash matched the local backup.
- LOG_DB `d1_retention_archive_objects` row: `id=4`, `table_name=order_workflow_mutation_audit`, `action_type=manual_compact_metadata_json`, `row_count=106698`, `approx_bytes=25285698`.

## Readback
- Before compact: `106698` target rows, `metadata_json=25285698` chars, id `1..107791`, date `2026-07-02 14:14:40..2026-07-04 23:12:16`.
- After compact: `106698` target rows still exist, `metadata_json=1707168` chars.
- Marker: `{"archive_id":4}`.
- JSON validation: `json_valid=1` for all compacted target rows.

## D1 Size
- Pre-run measurement: `427278336` bytes, `85.46%`, `72721664` bytes remaining.
- Post-run measurement: `428728320` bytes, `85.75%`, `71271680` bytes remaining.
- Important: Cloudflare `database_size` did not shrink immediately even though logical payload shrank by about `23578530` chars. This matches Phase 5F behavior and likely means D1 keeps allocated pages for reuse.
- Remote `PRAGMA page_count`, `freelist_count`, and `page_size` returned `SQLITE_AUTH`, so physical free-page proof is unavailable.

## Next Actions
- Phase 6B: backup to R2/LOG_DB and compact terminal `jobs.log_text/payload` before `2026-07-01`.
- Phase 6C: backup to R2/LOG_DB and compact processed `marketplace_webhook_events` payload/message before `2026-06-28`.
- If `database_size` still does not drop after Phase 6B/6C, prepare a separate confirmation plan for controlled D1 export/import or clone/switchover to reclaim physical file size.

## Resume Prompt
Continue D1 Phase 6 after Phase 6A. Re-read AGENTS.md and cleanup guard. Do not repeat Phase 6A. Start Phase 6B only after read-only target verification, exact backup, remote R2 upload/hash check, and LOG_DB metadata insert. Keep mutation batches at max 500 rows per statement.
