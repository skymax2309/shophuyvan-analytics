-- ==============================================================================
-- Migration: 0009_sales_inventory_tiktok_bridge.sql
-- Database: Cloudflare D1 (SQLite Engine)
-- Purpose: R35 Phases B & C — Additive schema for:
--   1. Verified vs estimated order financial settlements (order_financials)
--   2. Canonical inventory extensions: product/variant metadata, immutable stock
--      movement ledger, PO line items, and warehouse locations (reusing existing
--      inventory, purchase_orders, sku_channel_mappings, orders tables — zero duplicate stock pool)
--   3. TikTok Chrome Seller Center isolated session metadata (zero cookie/password/token columns)
-- NOTE: Authored locally for SQLite/D1 tests; live D1 migration requires owner approval.
-- ==============================================================================

CREATE TABLE IF NOT EXISTS order_financials (
  order_sn TEXT NOT NULL,
  shop_id TEXT NOT NULL,
  channel TEXT NOT NULL,
  settlement_status TEXT NOT NULL DEFAULT 'MISSING_SOURCE', -- VERIFIED_SETTLED | ESTIMATED | PENDING | MISSING_SOURCE
  gmv_amount REAL NOT NULL DEFAULT 0,
  product_discount REAL NOT NULL DEFAULT 0,
  shop_voucher REAL NOT NULL DEFAULT 0,
  tax_withheld REAL NOT NULL DEFAULT 0,
  fixed_fee REAL NOT NULL DEFAULT 0,
  service_fee REAL NOT NULL DEFAULT 0,
  payment_fee REAL NOT NULL DEFAULT 0,
  affiliate_fee REAL NOT NULL DEFAULT 0,
  other_fees REAL NOT NULL DEFAULT 0,
  net_payout REAL,
  cogs_snapshot REAL,
  operating_costs REAL NOT NULL DEFAULT 0,
  source_ref TEXT,
  settled_at INTEGER,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (shop_id, order_sn)
);

CREATE INDEX IF NOT EXISTS idx_order_financials_shop_status
  ON order_financials(shop_id, settlement_status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_order_financials_order_sn
  ON order_financials(order_sn);

CREATE INDEX IF NOT EXISTS idx_order_financials_settlement
  ON order_financials(settlement_status, updated_at DESC);

CREATE TABLE IF NOT EXISTS inventory_products (
  id TEXT PRIMARY KEY,
  sku TEXT NOT NULL UNIQUE,
  parent_sku TEXT,
  variant_name TEXT,
  category_tag TEXT,
  status TEXT NOT NULL DEFAULT 'ACTIVE', -- ACTIVE | HIDDEN
  unit_price REAL NOT NULL DEFAULT 0,
  cost_price REAL NOT NULL DEFAULT 0,
  weight_g INTEGER DEFAULT 0,
  lead_time_days INTEGER NOT NULL DEFAULT 7,
  safety_buffer INTEGER NOT NULL DEFAULT 5,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_inventory_products_status
  ON inventory_products(status, updated_at DESC);

CREATE TABLE IF NOT EXISTS stock_movements_ledger (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  sku TEXT NOT NULL,
  shop_id TEXT,
  order_sn TEXT,
  batch_id TEXT,
  movement_type TEXT NOT NULL, -- RESERVE | FULFILL_DEDUCT | CANCEL_RELEASE | RETURN_RESTOCK | MANUAL_EDIT | BULK_ADJUST | BULK_ROLLBACK | IMPORT_RECEIPT
  delta_physical INTEGER NOT NULL DEFAULT 0,
  delta_reserved INTEGER NOT NULL DEFAULT 0,
  physical_after INTEGER NOT NULL,
  reserved_after INTEGER NOT NULL,
  operator_id TEXT NOT NULL,
  note TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_stock_ledger_sku_time
  ON stock_movements_ledger(sku, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_stock_ledger_batch
  ON stock_movements_ledger(batch_id);

CREATE TABLE IF NOT EXISTS purchase_order_items (
  id TEXT PRIMARY KEY,
  po_id TEXT NOT NULL,
  sku TEXT NOT NULL,
  quantity INTEGER NOT NULL,
  unit_cost REAL NOT NULL DEFAULT 0,
  received_quantity INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_po_items_po
  ON purchase_order_items(po_id);

CREATE TABLE IF NOT EXISTS warehouse_locations (
  code TEXT PRIMARY KEY,
  zone TEXT NOT NULL,
  description TEXT,
  capacity INTEGER DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS tiktok_bridge_sessions (
  shop_id TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'NOT_CONNECTED', -- NOT_CONNECTED | WAITING_USER_LOGIN | CONNECTED_VERIFIED | SESSION_EXPIRED | REAUTH_REQUIRED | SYNCING_READ_ONLY | SYNC_STALE | SYNC_ERROR | PAUSED_PC_OFFLINE | DISCONNECTED
  source_mode TEXT NOT NULL DEFAULT 'SELLER_CENTER_CHROME_OR_CSV_BRIDGE',
  masked_account_identity TEXT,
  profile_key TEXT NOT NULL,
  host_label TEXT,
  last_heartbeat_at INTEGER,
  last_success_at INTEGER,
  last_sync_orders_count INTEGER DEFAULT 0,
  last_error TEXT,
  reauth_requested_at INTEGER,
  updated_at INTEGER NOT NULL
);
