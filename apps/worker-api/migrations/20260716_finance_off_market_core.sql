-- Finance Core: S2A-HKD off-market ledger and a narrow audit trail for reconciled report removal.
CREATE TABLE IF NOT EXISTS finance_off_market_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id TEXT UNIQUE,
  source_kind TEXT NOT NULL DEFAULT 'manual_order',
  channel TEXT NOT NULL DEFAULT 'off_market',
  status TEXT NOT NULL DEFAULT 'confirmed',
  business_date TEXT,
  period_start TEXT,
  period_end TEXT,
  document_number TEXT DEFAULT '',
  description TEXT DEFAULT '',
  payment_method TEXT DEFAULT '',
  shipping_method TEXT DEFAULT '',
  tracking_number TEXT DEFAULT '',
  gross_revenue REAL NOT NULL,
  vat_rate REAL,
  vat_amount REAL,
  pit_rate REAL,
  pit_amount REAL,
  tax_total REAL,
  cogs_total REAL,
  operation_cost REAL,
  payload_json TEXT DEFAULT '{}',
  created_by TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_finance_off_market_period
ON finance_off_market_entries(status, business_date, period_start, period_end);

CREATE TABLE IF NOT EXISTS off_market_order_drafts (
  draft_id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'preview',
  payload_json TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_by TEXT NOT NULL DEFAULT '',
  confirmed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_off_market_drafts_status_expiry
ON off_market_order_drafts(status, expires_at);

CREATE TABLE IF NOT EXISTS finance_report_deletion_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_table TEXT NOT NULL,
  source_id INTEGER NOT NULL UNIQUE,
  reason TEXT NOT NULL,
  backup_path TEXT NOT NULL,
  file_name TEXT NOT NULL,
  r2_key TEXT NOT NULL,
  gross_revenue REAL,
  refund_amount REAL,
  net_product_revenue REAL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
