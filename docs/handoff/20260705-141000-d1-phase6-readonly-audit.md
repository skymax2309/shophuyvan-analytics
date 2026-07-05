# D1 Phase 6 read-only payload audit

- Status: needs_verification
- Updated: 2026-07-05T14:10:00+07:00
- Repo: E:\shophuyvan-analytics

## Summary
- Phase 5E/5F are already done. Main D1 still warns after Phase 5F because Cloudflare `database_size` did not shrink immediately.
- Phase 6 read-only audit measured Main D1 at `424042496` bytes, `84.81%`, `75957504` bytes remaining.
- Audit artifacts live under `E:\shophuyvan-runtime\d1-optimization\20260705-phase6-readonly-audit\`.
- No production mutation, delete, compact, deploy, marketplace endpoint, or live-write was run in Phase 6 audit.

## Findings
- `order_workflow_mutation_audit`: `115780` rows / `29567796` chars. Best target is no-change logs: `mutation_status='skipped_no_change'` before `2026-07-05` has `106698` rows / `27272279` chars, mostly `import_orders_v2`.
- `jobs`: `14307` rows / `23330082` chars. Terminal statuses before `2026-07-01` have `12432` rows / `19407359` chars.
- `marketplace_webhook_events`: `10899` rows / `17084402` chars. Processed `ok/signature_watch` before `2026-06-28` has `6776` rows / `11898376` chars.
- `marketplace_ads_campaign_snapshots`: further ADS raw reduction requires changing retention from 30 days to 14 days; `snapshot_date < 2026-06-21` has `5637` rows / `12399913` chars.
- `product_ai_jobs`: terminal jobs before `2026-06-21` have `80` rows / `4981097` chars, but only compact after proving results are materialized.
- Excluded immediate targets: `order_fee_details.raw_data` is Finance Core raw truth; `order_analytics` is read-model support data; `cleanup_*` backup tables are only about `0.12MB`; `_cf_KV` is Cloudflare internal.

## Recommended Cleanup Plan
- Phase 6A: archive to `huyvan-logs` R2 and compact `order_workflow_mutation_audit.metadata_json` for `skipped_no_change` rows before `2026-07-05`; keep real `applied/blocked` mutation rows untouched. Also patch future no-change audit payload to avoid this growth repeating.
- Phase 6B: archive terminal `jobs.log_text/payload` before `2026-07-01`, compact to an archive pointer while keeping job id/status/task/date/shop summary.
- Phase 6C: archive processed webhook payload/message before `2026-06-28`, keeping `sync_error` and recent rows.
- Phase 6D: after Product Core proof, archive/compact terminal `product_ai_jobs` payload/result for old completed jobs.
- ADS raw 14-day retention is optional and should be confirmed separately because Phase 5 already compacted 30-day raw.

## Tests
- `rg --version`: pass.
- `node scripts/measure-d1-capacity.mjs --no-monitor-push`: pass, `424042496` bytes.
- Remote D1 schema read-only audit: pass for `130` tables.
- Payload audit: pass for `90` candidate tables, `0` failures.
- Focused cutoff audit for order mutation audit, jobs, webhook, ADS raw, product AI, push queue, finance raw: pass.

## Files
- docs/PROJECT-CURRENT-STATE.md
- docs/changelog.md
- docs/handoff/LATEST.md
- docs/handoff/20260705-141000-d1-phase6-readonly-audit.md

## Blockers
- Production mutation for Phase 6A/6B/6C still needs explicit confirmation of the target order.
- Local machine still does not have `D1_RETENTION_RUN_TOKEN`; authenticated maintenance endpoint was not used.

## Resume Prompt
Continue after "D1 Phase 6 read-only payload audit". No cleanup mutation has run yet. If user confirms, start Phase 6A with exact backup of `order_workflow_mutation_audit` no-change rows before `2026-07-05`, upload backup to `huyvan-logs`, write LOG_DB metadata, then compact only backed-up `metadata_json` rows in batches <=500.
