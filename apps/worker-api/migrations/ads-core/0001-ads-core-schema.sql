-- ADS Core owns these operational tables. Product, order, finance and shop
-- tables intentionally remain in the main D1 database.
CREATE TABLE IF NOT EXISTS ads_action_logs (
  action_id INTEGER PRIMARY KEY AUTOINCREMENT,
  platform TEXT NOT NULL, shop_key TEXT NOT NULL, action_type TEXT DEFAULT '', target_type TEXT DEFAULT '',
  campaign_id TEXT DEFAULT '', adgroup_id TEXT DEFAULT '', sku_id TEXT DEFAULT '', before_payload TEXT DEFAULT '{}',
  proposed_payload TEXT DEFAULT '{}', write_payload TEXT DEFAULT '{}', response_payload TEXT DEFAULT '{}',
  readback_payload TEXT DEFAULT '{}', user_facing_result TEXT DEFAULT '', status TEXT DEFAULT '',
  error_code TEXT DEFAULT '', error_message TEXT DEFAULT '', created_by TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now', '+7 hours')), applied_at TEXT DEFAULT '', readback_at TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS ads_adgroups (
  id INTEGER PRIMARY KEY AUTOINCREMENT, platform TEXT NOT NULL, shop_key TEXT NOT NULL, campaign_id TEXT NOT NULL,
  adgroup_id TEXT NOT NULL, adgroup_name TEXT DEFAULT '', status TEXT DEFAULT '', budget REAL DEFAULT 0,
  bid_price REAL DEFAULT 0, roas_target REAL, source TEXT DEFAULT '', last_synced_at TEXT DEFAULT '',
  raw_payload TEXT DEFAULT '{}', UNIQUE(platform, shop_key, campaign_id, adgroup_id)
);
CREATE TABLE IF NOT EXISTS ads_automation_settings (
  setting_key TEXT PRIMARY KEY, setting_json TEXT DEFAULT '{}', updated_at TEXT DEFAULT '', shop_key TEXT DEFAULT '',
  auto_enabled INTEGER DEFAULT 0, emergency_stop INTEGER DEFAULT 0, time_windows TEXT DEFAULT '[]',
  dry_run_mode INTEGER DEFAULT 1, max_campaigns_per_run INTEGER DEFAULT 10, max_budget_increase_pct REAL DEFAULT 30.0,
  max_budget_decrease_pct REAL DEFAULT 30.0, require_admin_confirm_above_pct REAL DEFAULT 50.0
);
CREATE TABLE IF NOT EXISTS ads_campaigns (
  id INTEGER PRIMARY KEY AUTOINCREMENT, platform TEXT NOT NULL, shop_key TEXT NOT NULL, campaign_id TEXT NOT NULL,
  campaign_name TEXT DEFAULT '', campaign_type TEXT DEFAULT '', status TEXT DEFAULT '', budget REAL DEFAULT 0,
  daily_budget REAL DEFAULT 0, roas_target REAL, start_time TEXT DEFAULT '', end_time TEXT DEFAULT '',
  source TEXT DEFAULT '', last_synced_at TEXT DEFAULT '', raw_payload TEXT DEFAULT '{}',
  UNIQUE(platform, shop_key, campaign_id)
);
CREATE TABLE IF NOT EXISTS ads_daily_metrics (
  id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT NOT NULL, platform TEXT NOT NULL, shop_key TEXT NOT NULL,
  campaign_id TEXT DEFAULT '', adgroup_id TEXT DEFAULT '', sku_id TEXT DEFAULT '', spend REAL DEFAULT 0,
  impressions INTEGER DEFAULT 0, clicks INTEGER DEFAULT 0, orders INTEGER DEFAULT 0, ads_revenue REAL DEFAULT 0,
  ctr REAL DEFAULT 0, cpc REAL DEFAULT 0, roas REAL DEFAULT 0, acos REAL DEFAULT 0, source TEXT DEFAULT '',
  last_synced_at TEXT DEFAULT '', UNIQUE(date, platform, shop_key, campaign_id, adgroup_id, sku_id)
);
CREATE TABLE IF NOT EXISTS ads_decision_read_model (
  id INTEGER PRIMARY KEY AUTOINCREMENT, sku_id TEXT NOT NULL, platform TEXT DEFAULT '', shop_key TEXT DEFAULT '',
  product_name TEXT DEFAULT '', image_url TEXT DEFAULT '', current_stock REAL, current_cost REAL, spend REAL DEFAULT 0,
  ads_revenue REAL DEFAULT 0, profit_after_ads REAL, roas REAL DEFAULT 0, acos REAL DEFAULT 0,
  recommendation TEXT DEFAULT '', recommendation_reason TEXT DEFAULT '', data_status TEXT DEFAULT '',
  action_status TEXT DEFAULT '', last_synced_at TEXT DEFAULT (datetime('now', '+7 hours')),
  UNIQUE(sku_id, platform, shop_key)
);
CREATE TABLE IF NOT EXISTS ads_product_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT, platform TEXT NOT NULL, shop_key TEXT NOT NULL, campaign_id TEXT DEFAULT '',
  adgroup_id TEXT DEFAULT '', item_id TEXT DEFAULT '', model_id TEXT DEFAULT '', sku_id TEXT DEFAULT '',
  seller_sku TEXT DEFAULT '', internal_sku TEXT DEFAULT '', product_name TEXT DEFAULT '', source TEXT DEFAULT '',
  match_status TEXT DEFAULT '', UNIQUE(platform, shop_key, campaign_id, adgroup_id, item_id, model_id, seller_sku)
);
CREATE TABLE IF NOT EXISTS ads_write_capabilities (
  id INTEGER PRIMARY KEY AUTOINCREMENT, platform TEXT NOT NULL, shop_key TEXT NOT NULL, action TEXT NOT NULL,
  endpoint TEXT DEFAULT '', allowed INTEGER DEFAULT 0, requires_admin_confirm INTEGER DEFAULT 1,
  requires_preview INTEGER DEFAULT 1, requires_readback INTEGER DEFAULT 1, capability_status TEXT DEFAULT '',
  last_verified_at TEXT DEFAULT '', UNIQUE(platform, shop_key, action)
);
CREATE TABLE IF NOT EXISTS marketplace_ads_campaign_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT, platform TEXT NOT NULL, shop TEXT DEFAULT '', campaign_id TEXT DEFAULT '',
  campaign_name TEXT DEFAULT '', campaign_type TEXT DEFAULT '', product_sku TEXT DEFAULT '', product_name TEXT DEFAULT '',
  spend REAL DEFAULT 0, revenue REAL DEFAULT 0, orders INTEGER DEFAULT 0, impressions INTEGER DEFAULT 0,
  clicks INTEGER DEFAULT 0, ctr REAL DEFAULT 0, cpc REAL DEFAULT 0, cvr REAL DEFAULT 0, roas REAL DEFAULT 0,
  acos REAL DEFAULT 0, status TEXT DEFAULT '', snapshot_date TEXT DEFAULT '', raw_data TEXT DEFAULT '{}',
  updated_at TEXT DEFAULT (datetime('now', '+7 hours'))
);
CREATE TABLE IF NOT EXISTS marketplace_ads_guard_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, platform TEXT NOT NULL, shop TEXT DEFAULT '', capability_mode TEXT DEFAULT '',
  ads_transport_mode TEXT DEFAULT '', action_scope TEXT DEFAULT '', action_name TEXT DEFAULT '', route_key TEXT DEFAULT '',
  entity_id TEXT DEFAULT '', mode TEXT DEFAULT 'preview', status TEXT DEFAULT '', endpoint TEXT DEFAULT '',
  request_id TEXT DEFAULT '', request_payload TEXT DEFAULT '{}', response_payload TEXT DEFAULT '{}',
  error_message TEXT DEFAULT '', created_at TEXT DEFAULT (datetime('now', '+7 hours'))
);
CREATE TABLE IF NOT EXISTS marketplace_ads_hourly_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT, platform TEXT NOT NULL, shop TEXT DEFAULT '', snapshot_date TEXT DEFAULT '',
  hour INTEGER DEFAULT 0, spend REAL DEFAULT 0, revenue REAL DEFAULT 0, orders INTEGER DEFAULT 0,
  impressions INTEGER DEFAULT 0, clicks INTEGER DEFAULT 0, ctr REAL DEFAULT 0, cpc REAL DEFAULT 0,
  cvr REAL DEFAULT 0, roas REAL DEFAULT 0, raw_data TEXT DEFAULT '{}',
  updated_at TEXT DEFAULT (datetime('now', '+7 hours'))
);
CREATE TABLE IF NOT EXISTS marketplace_affiliate_performance_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT, platform TEXT NOT NULL, shop TEXT DEFAULT '', affiliate_id TEXT DEFAULT '',
  affiliate_name TEXT DEFAULT '', affiliate_username TEXT DEFAULT '', sales REAL DEFAULT 0, items_sold INTEGER DEFAULT 0,
  orders INTEGER DEFAULT 0, clicks INTEGER DEFAULT 0, est_commission REAL DEFAULT 0, roi REAL DEFAULT 0,
  total_buyers INTEGER DEFAULT 0, new_buyers INTEGER DEFAULT 0, period_type TEXT DEFAULT '', start_date TEXT DEFAULT '',
  end_date TEXT DEFAULT '', fetched_date_range TEXT DEFAULT '', raw_data TEXT DEFAULT '{}',
  updated_at TEXT DEFAULT (datetime('now', '+7 hours'))
);
CREATE TABLE IF NOT EXISTS marketplace_ams_open_campaign_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT, platform TEXT NOT NULL, shop TEXT DEFAULT '', item_id TEXT DEFAULT '',
  item_name TEXT DEFAULT '', affiliates INTEGER DEFAULT 0, sales REAL DEFAULT 0, item_sold INTEGER DEFAULT 0,
  est_commission REAL DEFAULT 0, period_type TEXT DEFAULT '', start_date TEXT DEFAULT '', end_date TEXT DEFAULT '',
  fetched_date_range TEXT DEFAULT '', raw_data TEXT DEFAULT '{}', updated_at TEXT DEFAULT (datetime('now', '+7 hours'))
);
CREATE INDEX IF NOT EXISTS idx_ads_campaign_snapshots_lookup
  ON marketplace_ads_campaign_snapshots(platform, shop, snapshot_date);
CREATE INDEX IF NOT EXISTS idx_marketplace_ads_campaign_snapshots_campaign_date
  ON marketplace_ads_campaign_snapshots(platform, shop, campaign_id, snapshot_date);
CREATE INDEX IF NOT EXISTS idx_marketplace_ads_campaign_snapshots_platform_shop_date
  ON marketplace_ads_campaign_snapshots(platform, shop, snapshot_date);
CREATE INDEX IF NOT EXISTS idx_marketplace_ads_guard_logs_lookup
  ON marketplace_ads_guard_logs(platform, shop, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_ads_hourly_snapshots_unique
  ON marketplace_ads_hourly_snapshots(platform, shop, snapshot_date, hour);
CREATE INDEX IF NOT EXISTS idx_marketplace_ads_hourly_snapshots_platform_shop_date_hour
  ON marketplace_ads_hourly_snapshots(platform, shop, snapshot_date, hour);
CREATE INDEX IF NOT EXISTS idx_affiliate_performance_lookup
  ON marketplace_affiliate_performance_snapshots(platform, shop, start_date, end_date);
CREATE INDEX IF NOT EXISTS idx_ams_open_campaign_lookup
  ON marketplace_ams_open_campaign_snapshots(platform, shop, start_date, end_date);
