-- =============================================================================
-- Migration: 0020_order_deadline_and_internal_note.sql
-- Database: Cloudflare D1 (SQLite Engine)
-- Purpose: R39 M5 Slice 1 — Additive order ship-by deadline (`ship_by_date`)
--          and operator/warehouse internal note (`internal_note`) on `orders`.
--          No extra index added to avoid D1 Free-tier write amplification.
-- =============================================================================

ALTER TABLE orders ADD COLUMN ship_by_date INTEGER;
ALTER TABLE orders ADD COLUMN internal_note TEXT;
