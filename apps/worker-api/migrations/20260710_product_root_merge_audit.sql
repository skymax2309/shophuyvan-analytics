CREATE TABLE IF NOT EXISTS product_root_merge_events (
  merge_id TEXT PRIMARY KEY,
  source_link_id TEXT NOT NULL,
  survivor_root_id TEXT NOT NULL,
  absorbed_root_ids_json TEXT NOT NULL DEFAULT '[]',
  preview_token TEXT NOT NULL,
  snapshot_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'confirmed',
  created_by TEXT DEFAULT '',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  reverted_by TEXT DEFAULT '',
  reverted_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_product_root_merge_events_source
  ON product_root_merge_events(source_link_id, status, created_at DESC);
