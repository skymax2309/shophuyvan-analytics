-- ==============================================================================
-- Migration: 0008_order_event_sequencing.sql
-- Database: Cloudflare D1 (SQLite Engine)
-- Purpose: R35 Phase A — Tenant-scoped per-order event cursor & audit ledger
--          Prevent signed out-of-order/stale marketplace pushes from regressing
--          orders while permitting legitimate post-shipment reversals/refunds.
-- NOTE: Authored locally for SQLite/D1 tests; live D1 migration requires owner approval.
-- ==============================================================================

CREATE TABLE IF NOT EXISTS order_event_cursors (
  channel TEXT NOT NULL,
  shop_id TEXT NOT NULL,
  order_sn TEXT NOT NULL,
  last_event_ts INTEGER NOT NULL DEFAULT 0,
  last_status TEXT NOT NULL,
  last_event_hash TEXT NOT NULL,
  event_version INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (channel, shop_id, order_sn)
);

CREATE TABLE IF NOT EXISTS order_event_ledger (
  event_id TEXT PRIMARY KEY,
  channel TEXT NOT NULL,
  shop_id TEXT NOT NULL,
  order_sn TEXT NOT NULL,
  event_ts INTEGER,
  status TEXT NOT NULL,
  outcome TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_order_event_ledger_lookup
  ON order_event_ledger(channel, shop_id, order_sn, created_at DESC);
