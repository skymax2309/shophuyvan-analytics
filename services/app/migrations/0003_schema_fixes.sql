-- ==============================================================================
-- Migration: 0003_schema_fixes.sql
-- Database: Cloudflare D1 (SQLite Engine)
-- Target: omihubdb (ID: 20eb141f-7299-4e05-875d-352d4b401ecc)
-- Purpose: Patch missing columns required by ShippingLabelService & InventoryService
--          for internal single-workspace OmiHub ERP operation.
-- ==============================================================================

-- 1. Link deterministic R2 A6 thermal label PDF key (`labels/{shop_id}/{order_sn}.pdf`)
ALTER TABLE orders ADD COLUMN label_r2_key TEXT;

-- 2. Track daily sales velocity per Master SKU for stockout runway & PO forecasting
ALTER TABLE inventory ADD COLUMN daily_sales_velocity REAL NOT NULL DEFAULT 0;
