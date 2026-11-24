-- ==============================================================================
-- Migration: 0013_d1_perf_indexes.sql
-- Database: Cloudflare D1 (SQLite Engine)
-- Purpose: R39 D1 Performance Remediation — Minimal high-ROI additive indexes
--          eliminating heap scans & full audit scans while preserving D1 Free Tier
--          write amplification budgets (D04 >= 700 orders/day) and analytics
--          covering index selection (D03 idx_orders_shop_created_amount):
--            1. Partial covering index for getOrderPeriodSummary old_pending (Q5c)
--               with zero write overhead on delivered/completed orders
--            2. Covering index for getStaffPackingStats audit_logs query (Q9)
-- NOTE: LOCAL ONLY — purely additive CREATE INDEX IF NOT EXISTS statements;
--       applying to remote production D1 requires explicit Owner approval and
--       InfraGuard D1 quota/release authorization.
-- ==============================================================================

-- 1. Partial covering index for historical pending fulfillment queue (Q5c)
CREATE INDEX IF NOT EXISTS idx_orders_wh_created
  ON orders(warehouse_status, created_at DESC, order_sn)
  WHERE warehouse_status IN ('CHO_XAC_NHAN', 'CHO_IN_DON', 'CHO_DONG_GOI', 'CHO_GIAO_HANG');

-- 2. Covering index for getStaffPackingStats (Q9) audit_logs filter & join keys
CREATE INDEX IF NOT EXISTS idx_audit_action_created_target
  ON audit_logs(action, created_at DESC, target_id, operator_id);
