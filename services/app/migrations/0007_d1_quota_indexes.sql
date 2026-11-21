-- ==============================================================================
-- Migration: 0007_d1_quota_indexes.sql
-- Database: Cloudflare D1 (SQLite Engine)
-- Target: shophuyvan-omihub-core-v1 (ID: e5a38920-3418-4b6b-b82b-0b28e2554305)
-- Purpose: Additive composite & covering indexes for R30 D1 Quota Remediation
--          (Rule 28 Free-Tier Optimization: eliminate full-table scans & temp B-trees)
-- NOTE: Authored in source & verified on local SQLite/D1 fixtures; applying to
--       production D1 requires explicit owner release authorization via InfraGuard.
-- ==============================================================================

-- 1. Global & per-shop updated_at ordering + order_sn covering predicate for listOrders
CREATE INDEX IF NOT EXISTS idx_orders_updated_at
  ON orders(updated_at DESC, order_sn);

CREATE INDEX IF NOT EXISTS idx_orders_shop_updated_at
  ON orders(shop_id, updated_at DESC, order_sn);

-- 2. Cross-shop warehouse_status & marketplace status filtering + ordering
CREATE INDEX IF NOT EXISTS idx_orders_wh_status_updated
  ON orders(warehouse_status, updated_at DESC, order_sn);

CREATE INDEX IF NOT EXISTS idx_orders_status_updated
  ON orders(status, updated_at DESC, order_sn);

-- 3. Covering indexes for Dashboard KPIs (COUNT(*) + SUM(total_amount) WHERE created_at >= ?)
CREATE INDEX IF NOT EXISTS idx_orders_created_amount
  ON orders(created_at, total_amount);

CREATE INDEX IF NOT EXISTS idx_orders_shop_created_amount
  ON orders(shop_id, created_at, total_amount);

-- 4. Record-level shop/channel/order_sn identity lookup for scoped mutations & readback
CREATE INDEX IF NOT EXISTS idx_orders_scope_identity
  ON orders(order_sn, shop_id, channel);

-- 5. Fallback index on order_items(order_sn) for any legacy order_sn lookups
CREATE INDEX IF NOT EXISTS idx_order_items_order_sn
  ON order_items(order_sn);
