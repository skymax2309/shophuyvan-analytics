-- Migration 0021: Shipping Label Print Tracking & Batch Print History (M5 Slice 3)
-- Safe additive schema only; no new index on hot `orders` table (D1 Free-Tier Quota Guard).

ALTER TABLE orders ADD COLUMN printed_at INTEGER;
ALTER TABLE orders ADD COLUMN print_count INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS label_print_jobs (
  id TEXT PRIMARY KEY,
  job_code TEXT NOT NULL,
  shop_id TEXT NOT NULL DEFAULT 'all',
  channel TEXT NOT NULL DEFAULT 'all',
  status TEXT NOT NULL DEFAULT 'COMPLETED',
  total_orders INTEGER NOT NULL DEFAULT 0,
  success_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  source_summary TEXT,
  order_sns_json TEXT NOT NULL DEFAULT '[]',
  printer_name TEXT,
  operator_id TEXT NOT NULL DEFAULT 'system',
  note TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_label_print_jobs_created ON label_print_jobs (created_at DESC);
