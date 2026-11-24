-- =============================================================================
-- Migration: 0012_order_logistics_timelines.sql
-- Database: Cloudflare D1 (SQLite Engine)
-- Purpose: R39 Order Logistics Timeline — Tenant-scoped additive cache table for
--          real carrier tracking milestones across Shopee, Lazada, and TikTok
--          Seller Center (strictly separated from internal warehouse statuses).
-- NOTE: Authored locally for SQLite/D1 tests; live D1 migration requires
--       explicit release window / InfraGuard D1 quota clearance.
-- =============================================================================

CREATE TABLE IF NOT EXISTS order_logistics_timelines (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  shop_id TEXT NOT NULL,
  channel TEXT NOT NULL,
  order_sn TEXT NOT NULL,
  tracking_number TEXT,
  package_number TEXT,
  shipping_carrier TEXT,
  source_endpoint TEXT NOT NULL,
  sync_status TEXT NOT NULL DEFAULT 'EMPTY',
  latest_event_time_ms INTEGER,
  latest_event_title TEXT,
  latest_event_description TEXT,
  latest_event_location TEXT,
  events_json TEXT NOT NULL DEFAULT '[]',
  events_count INTEGER NOT NULL DEFAULT 0,
  is_terminal INTEGER NOT NULL DEFAULT 0,
  last_synced_at INTEGER NOT NULL DEFAULT 0,
  next_retry_after INTEGER NOT NULL DEFAULT 0,
  consecutive_errors INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  updated_at INTEGER NOT NULL,
  UNIQUE(channel, shop_id, order_sn),
  FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_olt_order_id
  ON order_logistics_timelines(order_id);

CREATE INDEX IF NOT EXISTS idx_olt_shop_channel_sn
  ON order_logistics_timelines(shop_id, channel, order_sn);

CREATE INDEX IF NOT EXISTS idx_olt_sync_due
  ON order_logistics_timelines(is_terminal, next_retry_after, last_synced_at);
