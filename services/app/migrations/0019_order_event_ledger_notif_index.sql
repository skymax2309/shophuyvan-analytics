-- ==============================================================================
-- Migration: 0019_order_event_ledger_notif_index.sql
-- Database: Cloudflare D1 (SQLite Engine)
-- Purpose: M4 Slice 2 — Eliminate full-table scans (~5,882 rowsRead/call) on
--          `order_event_ledger` during GET /api/v1/notifications/orders polling.
--          Partial indexes cover only applied events (`APPLY_NEW`, `APPLY_UPDATE`)
--          so duplicate/skipped cron polls incur ZERO index write amplification.
-- NOTE: LOCAL ONLY — additive CREATE INDEX IF NOT EXISTS; remote D1 apply
--       requires D1 quota headroom + explicit Owner/InfraGuard authorization.
-- ==============================================================================

CREATE INDEX IF NOT EXISTS idx_order_event_ledger_notif_created
  ON order_event_ledger(created_at DESC, event_id DESC)
  WHERE outcome IN ('APPLY_NEW', 'APPLY_UPDATE');

CREATE INDEX IF NOT EXISTS idx_order_event_ledger_notif_shop_created
  ON order_event_ledger(shop_id, created_at DESC, event_id DESC)
  WHERE outcome IN ('APPLY_NEW', 'APPLY_UPDATE');
