CREATE INDEX IF NOT EXISTS idx_marketplace_push_sync_queue_terminal_retention
ON marketplace_push_sync_queue(
  date(COALESCE(NULLIF(processed_at, ''), NULLIF(updated_at, ''), created_at)),
  id
)
WHERE COALESCE(NULLIF(processed_at, ''), NULLIF(updated_at, ''), created_at) <> ''
  AND status IN ('done', 'log_only', 'skipped');
