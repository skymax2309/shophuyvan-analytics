-- ==============================================================================
-- Migration: 0010_owner_access_and_archive.sql
-- Database: Cloudflare D1 (SQLite Engine)
-- Target: shophuyvan-omihub-core-v1 (ID: e5a38920-3418-4b6b-b82b-0b28e2554305)
-- Purpose: R39 Owner Initial Password Setup, Server-Side Staff Session Controls,
--          Legacy Staff Purge Settings, Monthly 60-Day Archive Metadata, and
--          Quota-Safe Vietnam Month-Window Indexes on orders.
-- NOTE: Purely additive (CREATE TABLE IF NOT EXISTS / CREATE INDEX IF NOT EXISTS);
--       live D1 rollout requires explicit Owner approval via InfraGuard.
-- ==============================================================================

-- 1. One-time hashed Owner password-setup tokens (raw token NEVER persisted)
CREATE TABLE IF NOT EXISTS owner_password_setup_tokens (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  target_email TEXT NOT NULL,
  target_full_name TEXT NOT NULL,
  purpose TEXT NOT NULL DEFAULT 'OWNER_INITIAL_ACCESS',
  issued_by TEXT NOT NULL,
  verification_channel TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  revoked_at INTEGER,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_owner_setup_email_created
  ON owner_password_setup_tokens(target_email, created_at DESC);

-- 2. Server-side JWT token version, permanent revocation, and Owner flag
CREATE TABLE IF NOT EXISTS staff_session_controls (
  user_id TEXT PRIMARY KEY,
  token_version INTEGER NOT NULL DEFAULT 1,
  min_iat_sec INTEGER NOT NULL DEFAULT 0,
  is_owner INTEGER NOT NULL DEFAULT 0,
  revoked_permanently INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

-- 3. Persistent system authentication hardening flags (no raw secrets stored)
CREATE TABLE IF NOT EXISTS system_auth_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- 4. Monthly 60-day closed-order archive batch tracking & Drive/R2 restore proof
CREATE TABLE IF NOT EXISTS order_archive_batches (
  id TEXT PRIMARY KEY,
  period_key TEXT NOT NULL UNIQUE,
  cutoff_epoch_ms INTEGER NOT NULL,
  status TEXT NOT NULL,
  order_count INTEGER NOT NULL DEFAULT 0,
  item_count INTEGER NOT NULL DEFAULT 0,
  skipped_pending_count INTEGER NOT NULL DEFAULT 0,
  skipped_complaint_count INTEGER NOT NULL DEFAULT 0,
  manifest_sha256 TEXT,
  r2_archive_key TEXT,
  drive_file_id TEXT,
  encryption_mode TEXT NOT NULL,
  restore_verified_at INTEGER,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_archive_batches_created
  ON order_archive_batches(created_at DESC);

-- 5. Archived closed-order item ledger (idempotent dedup per batch_id + order_id)
CREATE TABLE IF NOT EXISTS order_archive_items (
  batch_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  order_sn TEXT NOT NULL,
  shop_id TEXT NOT NULL,
  warehouse_status TEXT NOT NULL,
  order_created_at INTEGER NOT NULL,
  archived_at INTEGER NOT NULL,
  PRIMARY KEY (batch_id, order_id)
);

-- 6. Quota-safe Vietnam month-window composite indexes on orders
-- (`idx_orders_shop_created_amount` is shared idempotently with 0007 so Stage 1
--  supports per-shop month queries with zero temp B-trees before 0007 backfill)
CREATE INDEX IF NOT EXISTS idx_orders_created_updated
  ON orders(created_at DESC, updated_at DESC, order_sn);

CREATE INDEX IF NOT EXISTS idx_orders_shop_wh_created
  ON orders(shop_id, warehouse_status, created_at DESC, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_orders_shop_created_amount
  ON orders(shop_id, created_at, total_amount);
