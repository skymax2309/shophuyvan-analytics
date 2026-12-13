CREATE TABLE IF NOT EXISTS order_workflow_mutation_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id TEXT NOT NULL,
  mutation_source TEXT DEFAULT '',
  mutation_reason TEXT DEFAULT '',
  mutation_status TEXT DEFAULT 'applied',
  block_reason TEXT DEFAULT '',
  previous_oms_status TEXT DEFAULT '',
  previous_shipping_status TEXT DEFAULT '',
  previous_tracking_number TEXT DEFAULT '',
  previous_order_type TEXT DEFAULT '',
  requested_oms_status TEXT DEFAULT '',
  requested_shipping_status TEXT DEFAULT '',
  requested_tracking_number TEXT DEFAULT '',
  next_oms_status TEXT DEFAULT '',
  next_shipping_status TEXT DEFAULT '',
  next_tracking_number TEXT DEFAULT '',
  next_order_type TEXT DEFAULT '',
  metadata_json TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now', '+7 hours'))
);

CREATE INDEX IF NOT EXISTS idx_order_workflow_mutation_audit_order
ON order_workflow_mutation_audit(order_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_order_workflow_mutation_audit_retention
ON order_workflow_mutation_audit(mutation_status, created_at, id);

CREATE TABLE IF NOT EXISTS d1_retention_archive_objects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  table_name TEXT NOT NULL,
  action_type TEXT NOT NULL,
  archive_key TEXT NOT NULL UNIQUE,
  row_count INTEGER DEFAULT 0,
  approx_bytes INTEGER DEFAULT 0,
  min_row_id INTEGER DEFAULT 0,
  max_row_id INTEGER DEFAULT 0,
  min_date TEXT DEFAULT '',
  max_date TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now', '+7 hours'))
);

CREATE INDEX IF NOT EXISTS idx_d1_retention_archive_objects_lookup
ON d1_retention_archive_objects(table_name, action_type, created_at DESC);

CREATE TABLE IF NOT EXISTS d1_retention_archive_checksums (
  archive_key TEXT PRIMARY KEY,
  table_name TEXT NOT NULL,
  action_type TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  row_count INTEGER DEFAULT 0,
  approx_bytes INTEGER DEFAULT 0,
  verification_status TEXT NOT NULL DEFAULT 'verified',
  verified_at TEXT DEFAULT (datetime('now', '+7 hours'))
);

CREATE INDEX IF NOT EXISTS idx_d1_retention_archive_checksums_lookup
ON d1_retention_archive_checksums(table_name, action_type, verified_at DESC);
