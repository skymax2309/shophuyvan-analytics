CREATE TABLE IF NOT EXISTS marketplace_product_reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  platform TEXT NOT NULL,
  shop TEXT DEFAULT '',
  shop_id TEXT DEFAULT '',
  review_id TEXT NOT NULL,
  order_id TEXT DEFAULT '',
  platform_item_id TEXT DEFAULT '',
  model_id TEXT DEFAULT '',
  item_sku TEXT DEFAULT '',
  product_name TEXT DEFAULT '',
  buyer_name TEXT DEFAULT '',
  rating_overall REAL DEFAULT 0,
  rating_product REAL DEFAULT 0,
  rating_seller REAL DEFAULT 0,
  rating_logistics REAL DEFAULT 0,
  review_text TEXT DEFAULT '',
  review_type TEXT DEFAULT '',
  review_status TEXT DEFAULT '',
  can_reply INTEGER DEFAULT 0,
  has_reply INTEGER DEFAULT 0,
  seller_reply TEXT DEFAULT '',
  is_negative INTEGER DEFAULT 0,
  has_media INTEGER DEFAULT 0,
  media_payload TEXT DEFAULT '{}',
  source TEXT DEFAULT 'api',
  raw_data TEXT DEFAULT '{}',
  reviewed_at TEXT DEFAULT '',
  replied_at TEXT DEFAULT '',
  synced_at TEXT DEFAULT (datetime('now', '+7 hours')),
  created_at TEXT DEFAULT (datetime('now', '+7 hours')),
  updated_at TEXT DEFAULT (datetime('now', '+7 hours')),
  UNIQUE(platform, shop, review_id)
);

CREATE INDEX IF NOT EXISTS idx_marketplace_product_reviews_shop
ON marketplace_product_reviews(platform, shop, reviewed_at);

CREATE INDEX IF NOT EXISTS idx_marketplace_product_reviews_attention
ON marketplace_product_reviews(platform, shop, is_negative, can_reply, has_reply);

CREATE INDEX IF NOT EXISTS idx_marketplace_product_reviews_item_public
ON marketplace_product_reviews(platform, platform_item_id, reviewed_at);

CREATE INDEX IF NOT EXISTS idx_marketplace_product_reviews_sku_public
ON marketplace_product_reviews(platform, item_sku, reviewed_at);

CREATE TABLE IF NOT EXISTS marketplace_review_action_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  platform TEXT NOT NULL,
  shop TEXT DEFAULT '',
  shop_id TEXT DEFAULT '',
  review_id TEXT DEFAULT '',
  action_type TEXT DEFAULT '',
  action_status TEXT DEFAULT 'preview_locked',
  request_payload TEXT DEFAULT '{}',
  preview_payload TEXT DEFAULT '{}',
  result_payload TEXT DEFAULT '{}',
  note TEXT DEFAULT '',
  sent_to_platform INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now', '+7 hours')),
  updated_at TEXT DEFAULT (datetime('now', '+7 hours'))
);

CREATE TABLE IF NOT EXISTS review_sync_coverage_cursor (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  platform TEXT NOT NULL,
  shop TEXT NOT NULL DEFAULT '',
  platform_item_id TEXT NOT NULL,
  last_checked_at TEXT DEFAULT '',
  last_status TEXT DEFAULT 'unknown',
  last_fetched_count INTEGER DEFAULT 0,
  last_saved_count INTEGER DEFAULT 0,
  last_media_count INTEGER DEFAULT 0,
  last_error TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now', '+7 hours')),
  updated_at TEXT DEFAULT (datetime('now', '+7 hours')),
  UNIQUE(platform, shop, platform_item_id)
);

CREATE INDEX IF NOT EXISTS idx_review_sync_coverage_due
ON review_sync_coverage_cursor(platform, shop, last_checked_at);
