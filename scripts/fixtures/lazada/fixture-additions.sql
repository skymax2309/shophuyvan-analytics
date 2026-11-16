-- Fixture additions for SHV-SECURITY-P0-HTTP-AUTH-SURFACE-DECISION-20261107 R01.
-- Applied AFTER fixture-base-r01.sql (R01 base: orders_v2, order_fee_details,
-- order_items, order_analytics, products, shops, users, app_sessions,
-- cost_settings, sku_alias, marketplace_sync_jobs).
-- All tables below are derived from the worker code's own SQL (columns the
-- code SELECTs/INSERTs/UPDATEs); no production data, all synthetic.

CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT DEFAULT 'admin',
  shop_name TEXT DEFAULT 'ALL',
  platform TEXT DEFAULT 'ALL',
  month INTEGER,
  year INTEGER,
  status TEXT DEFAULT 'queued',
  scheduled_at TEXT,
  task_type TEXT DEFAULT '',
  action_type TEXT DEFAULT '',
  from_date TEXT,
  to_date TEXT,
  payload TEXT DEFAULT '{}',
  file_url TEXT,
  log_text TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  completed_at TEXT,
  started_at TEXT
);

CREATE TABLE IF NOT EXISTS app_config (
  key TEXT PRIMARY KEY,
  value TEXT
);

-- Exact DDL from ensureMarketplacePushCoreTables
-- (push-subscriptions-core.js:262); the worker would create it on first use.
CREATE TABLE IF NOT EXISTS marketplace_push_sync_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  queue_key TEXT NOT NULL UNIQUE,
  platform TEXT NOT NULL,
  shop TEXT DEFAULT '',
  shop_id TEXT DEFAULT '',
  event_code TEXT DEFAULT '',
  event_group TEXT DEFAULT '',
  action_taken TEXT DEFAULT '',
  entity_id TEXT DEFAULT '',
  order_id TEXT DEFAULT '',
  payload TEXT DEFAULT '',
  status TEXT DEFAULT 'queued',
  verified INTEGER DEFAULT 0,
  provenance TEXT DEFAULT '',
  priority INTEGER DEFAULT 50,
  attempts INTEGER DEFAULT 0,
  last_error TEXT DEFAULT '',
  result TEXT DEFAULT '',
  run_after TEXT DEFAULT '',
  created_at TEXT DEFAULT '',
  updated_at TEXT DEFAULT '',
  processed_at TEXT DEFAULT ''
);

-- packing_videos: columns the worker code touches (INSERT order_id/video_url;
-- SELECT order_id/video_url/created_at). The worker ensures this table too.
CREATE TABLE IF NOT EXISTS packing_videos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id TEXT DEFAULT '',
  video_url TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now'))
);

-- Seeds: one fake queue row (synthetic, non-sensitive), one fake CCTV tunnel
-- URL, one fake scan order + one fake packing video row.
INSERT INTO app_config (key, value) VALUES ('cctv_url', 'https://fake-tunnel.sec-auth.local:8443');
INSERT INTO marketplace_push_sync_queue (queue_key, platform, shop, shop_id, event_code, event_group, action_taken, entity_id, order_id, payload, status, verified, provenance, priority, attempts, last_error, result, created_at, updated_at) VALUES ('SEC-AUTH-QUEUE-01', 'shopee', 'shop-alpha', '1001', 'order_status_push', 'order', 'sync_order', 'SEC-AUTH-ENTITY-01', 'SEC-AUTH-ORDER-01', '{"order_sn":"SEC-AUTH-ORDER-01","note":"synthetic non-sensitive test payload"}', 'queued', 0, '', 50, 0, '', '', '2026-11-10 00:00:00', '2026-11-10 00:00:00');
INSERT INTO orders_v2 (order_id, platform, shop, order_date, revenue, source_mode, source_updated_at, oms_status, tracking_number) VALUES ('SEC-AUTH-SCAN-01', 'shopee', 'shop-alpha', '2026-11-09', 50000, 'api_sync', '2026-11-01 00:00:00', 'READY_TO_SHIP', 'SEC-AUTH-TRACK-01');
INSERT INTO packing_videos (order_id, video_url, created_at) VALUES ('SEC-AUTH-SCAN-01', 'packing-videos/SEC-AUTH-SCAN-01-1.mp4', '2026-11-10 00:00:00');

-- platform_reports: the worker NEVER creates this table itself —
-- storePlatformReportFile (report-storage-core.js) only ensures COLUMNS via
-- ALTER TABLE, which fails with "no such table" on a missing table (run 5:
-- A1/A2/A3 all 500 D1_ERROR). DDL below = every column the uploadReport
-- INSERT (reports/index.js:394) writes, plus id/r2_key (findPlatformReportRow)
-- and the UNIQUE(platform, report_month, file_name) the INSERT's ON CONFLICT
-- clause requires. Binding: env.DB.
CREATE TABLE IF NOT EXISTS platform_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  platform TEXT DEFAULT '',
  shop TEXT DEFAULT '',
  report_month TEXT DEFAULT '',
  report_type TEXT DEFAULT '',
  file_name TEXT DEFAULT '',
  r2_key TEXT DEFAULT '',
  storage_provider TEXT DEFAULT '',
  storage_key TEXT DEFAULT '',
  storage_bucket TEXT DEFAULT '',
  storage_parent_ref TEXT DEFAULT '',
  storage_status TEXT DEFAULT '',
  storage_uploaded_at TEXT DEFAULT '',
  storage_migrated_at TEXT DEFAULT '',
  file_size_bytes INTEGER DEFAULT 0,
  content_type TEXT DEFAULT '',
  gross_revenue REAL DEFAULT 0,
  refund_amount REAL DEFAULT 0,
  net_product_revenue REAL DEFAULT 0,
  platform_subsidy REAL DEFAULT 0,
  seller_voucher REAL DEFAULT 0,
  co_funded_voucher REAL DEFAULT 0,
  shipping_net REAL DEFAULT 0,
  shipping_return REAL DEFAULT 0,
  shipping_failed REAL DEFAULT 0,
  fee_commission REAL DEFAULT 0,
  fee_payment REAL DEFAULT 0,
  fee_service REAL DEFAULT 0,
  fee_affiliate REAL DEFAULT 0,
  fee_piship_sfr REAL DEFAULT 0,
  fee_handling REAL DEFAULT 0,
  fee_ads REAL DEFAULT 0,
  fee_total REAL DEFAULT 0,
  compensation REAL DEFAULT 0,
  tax_vat REAL DEFAULT 0,
  tax_pit REAL DEFAULT 0,
  tax_total REAL DEFAULT 0,
  total_payout REAL DEFAULT 0,
  account_owner_name TEXT DEFAULT '',
  account_owner_source TEXT DEFAULT '',
  raw_data TEXT DEFAULT '',
  UNIQUE(platform, report_month, file_name)
);
