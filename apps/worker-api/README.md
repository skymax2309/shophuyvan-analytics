# huyvan-push-retention-worker (R39 lane A)

Isolated retention for the legacy `marketplace_push_sync_queue` table.

- Source/config restored 2026-12-13 after verification against the live
  Worker (account `efe50fab…`, bindings DB legacy
  `huyvan-analytics-db-cleanrepack-20260705`, LOG_DB `huyvan-logs-db`,
  LOG_R2 `huyvan-logs`). The originals were deleted in commit `44b53d0e`
  (Wave 1A hard-delete) while the Worker kept running in production.
- Behavior: daily cron `12 1 * * *` (UTC) archives terminal rows
  (`done`/`log_only`/`skipped`) older than 14 days (Asia/Bangkok) to R2
  NDJSON with SHA-256 readback verification, indexes the archive object in
  LOG_DB, then deletes the source rows. Bounded at 100 rows/batch,
  10 batches, 1000 rows/run. Any archive/verify/record failure stops the
  run before further deletes.
- This table exists only in the legacy DB. Never repoint `DB` at the
  OmiHub core D1 (`shophuyvan-omihub-core-v1`); it has no such table.
- `migrations/` is the historical legacy schema record restored from Git
  history. **Do not apply these migrations anywhere.**
- Rollback: previous live version `c0671d4a-91b6-4c09-bce3-42c5dd9cb1fb`
  (deployment `08a4ea14-e239-4e2e-a489-be5ef8e16d77`, 2026-09-07).
- Test: `npm test` in this directory (syntax + 5 unit tests, fake DB/R2).
