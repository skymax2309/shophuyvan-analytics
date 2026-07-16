CREATE TABLE IF NOT EXISTS product_root_merge_locks (
  root_id TEXT PRIMARY KEY,
  merge_id TEXT NOT NULL,
  expected_profile_version INTEGER NOT NULL,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_product_root_merge_locks_merge
  ON product_root_merge_locks(merge_id, root_id);
