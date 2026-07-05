# D1 ADS retention Phase 5

- Status: done
- Updated: 2026-07-05T13:50:00+07:00
- Repo: E:\shophuyvan-analytics

## Summary
- Phase 5A completed: read-only ADS D1 audit showed ADS pressure is mostly raw/history, not active ADS Core/read-model tables.
- Main D1 measured `432078848` bytes, `86.42%`, `67921152` bytes remaining, warning.
- `marketplace_ads_campaign_snapshots.raw_data`: `36910` rows, raw about `37232829` bytes; >30-day raw about `13730645` bytes.
- `marketplace_ads_hourly_snapshots.raw_data`: `659` rows, raw about `7089326` bytes; all current rows are older than 30 days.
- `ads_action_logs` payload columns: `7150` rows, about `16693370` bytes; >30-day payload about `2979338` bytes.
- Decision from audit: do not split ADS into a separate Cloudflare account yet. First compact ADS raw/history to LOG_R2/LOG_DB while keeping active ADS read-model/action state in Main D1.

## Completed
- Phase 5B completed locally: moved ADS cleanup logic into `apps/worker-api/src/core/operations/d1-retention-ads-core.js`.
- `apps/worker-api/src/core/operations/d1-retention-core.js` is now under 30KB again and imports ADS retention helpers.
- Added explicit `ads_hourly_snapshots` lane. It archives hourly raw rows first, then compacts `raw_data` to `{}` while preserving numeric metrics.
- Added `ads_retention_days` for campaign snapshot raw, so a 30-day dry-run/live run can be requested explicitly.
- Kept campaign default at 45 days and kept hourly lane out of default cron to avoid production mutation before confirmation.
- Maintenance route now reports hourly ADS retention status and accepts hourly dry-run/live parameters.
- Phase 5D completed: deployed Main Worker `huyvan-worker-api` version `333742f0-23b1-424b-b2f8-fb8c521ced0a` on Cloudflare account `efe50fab1dd644088d681fb14a4838ae`.
- Production route `/api/maintenance/d1-retention-status` returns `401` without token, so the maintenance route remains auth locked.
- D1 read-only size after deploy: `432586752` bytes, `86.52%`, `67413248` bytes remaining, warning.
- Read-only SQL estimate after deploy: campaign raw >30 days `6225` rows / `13690629` bytes; hourly raw >30 days `659` rows / `7089326` bytes; ads action log payload >30 days `1378` rows / `2843013` bytes. Campaign + hourly compact target is about `20779955` bytes raw payload.
- Phase 5E completed after user continued: exact production backups were saved locally and uploaded to `huyvan-logs`, LOG_DB metadata was written, and only exact backed-up row ids were compacted.
- Campaign raw compacted `6225/6225` rows in 13 batches; hourly raw compacted `659/659` rows in 2 batches.
- Readback after compact: campaign old raw >30 days `0` rows; hourly old raw >30 days `0` rows.
- Main D1 after compact: `423313408` bytes, `84.66%`, `76686592` bytes remaining. Immediate reduction from post-deploy measure: `9273344` bytes.
- Phase 5F completed after user continued: exact `ads_action_logs` backup for `1378` rows older than `2026-06-05` was saved locally and uploaded to `huyvan-logs`, LOG_DB metadata was written and read back, and payload columns were compacted without deleting any log row.
- Action log readback after compact: old target rows `0`; `action_id 1..1378` still has `1378` rows and `1378/1378` are marked `payload_compacted`; payload in that id range is now `457834` chars. Total `ads_action_logs` remains `7154`.
- Main D1 after Phase 5F measured `423981056` bytes, `84.80%`, `76018944` bytes remaining. The action-log table payload is smaller, but Cloudflare `database_size` did not shrink immediately after this phase.

## Tests
- `node --check apps/worker-api/src/core/operations/d1-retention-core.js`: pass
- `node --check apps/worker-api/src/core/operations/d1-retention-ads-core.js`: pass
- `node --check apps/worker-api/src/routes/maintenance/index.js`: pass
- `node scripts/test-d1-retention-core.mjs`: pass
- `node scripts/test-d1-retention-ads-core.mjs`: pass
- `node scripts/test-d1-capacity-monitor.mjs`: pass
- `node scripts/test-r2-storage-maintenance-core.mjs`: pass
- `node scripts/test-d1-capacity-measure.mjs`: pass
- `npm test` in `apps/worker-api`: pass
- `npx wrangler deploy --dry-run --config wrangler.toml`: pass
- `npx wrangler deploy --config wrangler.toml`: pass, version `333742f0-23b1-424b-b2f8-fb8c521ced0a`
- Production backup to local runtime and `huyvan-logs` R2: pass
- LOG_DB archive metadata readback: pass
- Production compact batch summary: campaign `6225`, hourly `659`, all changed
- Production post-compact D1 measurement: pass, `423313408` bytes
- Production action-log backup to local runtime and `huyvan-logs` R2: pass
- LOG_DB archive metadata readback for `ads_action_logs`: pass
- Production action-log compact summary: `1378` requested rows in `14` batches
- Production action-log readback: pass, remaining old compactable target `0`, compacted rows `1378/1378`, total rows `7154`
- Production post-Phase 5F D1 measurement: pass, `423981056` bytes

## Files
- apps/worker-api/src/core/operations/d1-retention-core.js
- apps/worker-api/src/core/operations/d1-retention-ads-core.js
- apps/worker-api/src/routes/maintenance/index.js
- scripts/test-d1-retention-ads-core.mjs
- docs/PROJECT-CURRENT-STATE.md
- docs/handoff/LATEST.md
- docs/handoff/20260705-123605-d1-ads-retention-phase5.md

## Not Done Yet
- No ADS data has been moved to another Cloudflare account.
- No ADS account split is recommended until raw/history compaction is measured.
- Local machine does not have `D1_RETENTION_RUN_TOKEN`, so authenticated maintenance endpoint dry-run was not run.
- Remote D1 does not authorize `PRAGMA page_count`, `freelist_count`, or `page_size`, so free-page proof is unavailable.

## Next Actions
- Watch D1 size trend after the next sync/cron runs.
- If D1 keeps growing, audit the next biggest non-business-truth raw/debug payload table before any more cleanup.
- Do not split ADS to a separate Cloudflare account until the raw/history compaction trend is measured.

## Resume Prompt
Continue after "D1 ADS retention Phase 5". Phase 5E and Phase 5F are done: Main Worker version `333742f0-23b1-424b-b2f8-fb8c521ced0a` deployed, campaign+hourly old raw compacted, action-log old payload compacted, and D1 now measures `423981056` bytes (`84.80%`). Next work is trend monitoring or a new read-only audit of the next biggest raw/debug payload source.
