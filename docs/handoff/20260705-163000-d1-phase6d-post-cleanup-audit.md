# D1 Phase 6D post-cleanup audit

- Status: completed
- Updated: 2026-07-05T09:30:00Z
- Repo: E:\shophuyvan-analytics

## Summary
- Phase 6A completed: `order_workflow_mutation_audit.metadata_json` no-change rows compacted and archived under LOG_DB archive id `4`.
- Phase 6B completed: terminal `jobs.payload/log_text` before `2026-07-01` compacted and archived under LOG_DB archive id `5`.
- Phase 6C completed: processed `marketplace_webhook_events` `ok/signature_watch` before `2026-06-28` archived and deleted under LOG_DB archive id `6`.
- Phase 6D was read-only only. No further production mutation was run.

## D1 Size
- Final measurement: `398581760` bytes, `79.72%`, `101418240` bytes remaining.
- Artifact: `E:\shophuyvan-runtime\monitoring\d1-capacity\d1-capacity-2026-07-05T09-30-25-453Z.json`

## Completed Archive Records
- LOG_DB id `4`: `order_workflow_mutation_audit`, `manual_compact_metadata_json`, `106698` rows.
- LOG_DB id `5`: `jobs`, `manual_compact_history_payload_log`, `10849` rows.
- LOG_DB id `6`: `marketplace_webhook_events`, `manual_delete_processed_ok_signature_watch`, `6768` rows.

## Remaining Large Payload Areas
- `marketplace_ads_campaign_snapshots.raw_data`: `36910` rows / `23554650` chars.
- `order_analytics.source_json+formula_display_json`: `5622` rows / `21127845` chars. Treat as read-model unless a rebuild-safe retention plan is confirmed.
- `order_fee_details.raw_data`: `3291` rows / `14194829` chars. Treat as Finance Core raw truth.
- `product_ai_jobs.payload_json+result_json`: `288` rows / `12399272` chars.
- `marketplace_webhook_events.payload+message`: `4214` rows / `5260503` chars.
- `order_workflow_mutation_audit.metadata_json`: `123539` rows / `5679628` chars.
- `jobs.payload+log_text`: `14331` rows / `5013448` chars.

## Gated Next Targets
- ADS 14-day optional target: `marketplace_ads_campaign_snapshots.snapshot_date < 2026-06-21` has `5637` rows / `12399913` chars. Do not run without separate confirmation because this shortens ADS raw retention from 30 days to 14 days.
- Product AI old terminal target: `80` rows / `4980225` chars before/equal `2026-06-21`, but only `62/80` have `knowledge_id`. Do not compact until Product Core proof shows generated knowledge/results are materialized or safely obsolete.
- Physical shrink path: if Main D1 still needs deeper shrink, prepare a controlled D1 export/import or clone/switchover plan and get confirmation before touching production binding.

## Resume Prompt
Continue after D1 Phase 6D post-cleanup audit. Re-read AGENTS.md and cleanup guard. Do not repeat Phase 6A, Phase 6B, or Phase 6C. For any next mutation, first confirm target choice, then run exact backup, remote R2 upload/hash check, LOG_DB metadata insert, mutation batches max 500 rows per statement, and readback measurement.
