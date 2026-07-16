CREATE TABLE IF NOT EXISTS site_posts (
  id TEXT PRIMARY KEY,
  slug TEXT UNIQUE NOT NULL,
  title TEXT NOT NULL,
  excerpt TEXT DEFAULT '',
  content_html TEXT DEFAULT '',
  cover_image_url TEXT DEFAULT '',
  gallery_json TEXT DEFAULT '[]',
  status TEXT DEFAULT 'draft',
  published_at DATETIME,
  sort_order INTEGER DEFAULT 0,
  created_by TEXT DEFAULT '',
  updated_by TEXT DEFAULT '',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_site_posts_status_published
ON site_posts(status, published_at DESC, updated_at DESC);

CREATE TABLE IF NOT EXISTS site_vouchers (
  id TEXT PRIMARY KEY,
  code TEXT UNIQUE NOT NULL,
  title TEXT NOT NULL,
  description TEXT DEFAULT '',
  voucher_type TEXT DEFAULT 'fixed',
  discount_value INTEGER DEFAULT 0,
  min_order_value INTEGER DEFAULT 0,
  max_discount_value INTEGER DEFAULT 0,
  point_cost INTEGER DEFAULT 0,
  usage_limit INTEGER,
  usage_per_customer INTEGER,
  used_count INTEGER DEFAULT 0,
  starts_at DATETIME,
  ends_at DATETIME,
  status TEXT DEFAULT 'draft',
  public_note TEXT DEFAULT '',
  internal_note TEXT DEFAULT '',
  created_by TEXT DEFAULT '',
  updated_by TEXT DEFAULT '',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_site_vouchers_status_window
ON site_vouchers(status, starts_at, ends_at);

CREATE TABLE IF NOT EXISTS site_voucher_redemptions (
  id TEXT PRIMARY KEY,
  voucher_id TEXT NOT NULL,
  voucher_code TEXT NOT NULL,
  customer_key TEXT DEFAULT '',
  customer_name TEXT DEFAULT '',
  phone TEXT DEFAULT '',
  order_ref TEXT DEFAULT '',
  note TEXT DEFAULT '',
  source TEXT DEFAULT 'admin',
  redeemed_by TEXT DEFAULT '',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_site_voucher_redemptions_voucher
ON site_voucher_redemptions(voucher_id, customer_key);

CREATE TABLE IF NOT EXISTS loyalty_ledger (
  id TEXT PRIMARY KEY,
  customer_key TEXT NOT NULL,
  customer_name TEXT DEFAULT '',
  phone TEXT DEFAULT '',
  points_delta INTEGER NOT NULL,
  reason TEXT DEFAULT '',
  ref_type TEXT DEFAULT '',
  ref_id TEXT DEFAULT '',
  note TEXT DEFAULT '',
  created_by TEXT DEFAULT '',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_loyalty_ledger_customer_created
ON loyalty_ledger(customer_key, created_at DESC);

CREATE TABLE IF NOT EXISTS loyalty_balances (
  customer_key TEXT PRIMARY KEY,
  customer_name TEXT DEFAULT '',
  phone TEXT DEFAULT '',
  points_balance INTEGER DEFAULT 0,
  total_earned INTEGER DEFAULT 0,
  total_spent INTEGER DEFAULT 0,
  last_activity_at DATETIME,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
