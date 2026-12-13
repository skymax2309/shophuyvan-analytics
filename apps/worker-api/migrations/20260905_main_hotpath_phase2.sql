-- 2026-09-05 Phase 2 MAIN hot-path indexes.
-- Additive only. No production rows are deleted or rewritten.

CREATE INDEX IF NOT EXISTS idx_orders_v2_status_sync_oms
ON orders_v2(platform, shop, oms_updated_at, last_status_sync_at, order_id);

CREATE INDEX IF NOT EXISTS idx_orders_v2_status_sync_order_date
ON orders_v2(platform, shop, order_date, last_status_sync_at, order_id);

CREATE INDEX IF NOT EXISTS idx_product_variations_resolution_sku
ON product_variations(map_status, platform, shop, platform_sku);

CREATE INDEX IF NOT EXISTS idx_product_variations_resolution_variation_name
ON product_variations(map_status, platform, shop, variation_name);

CREATE INDEX IF NOT EXISTS idx_product_variations_resolution_product_name
ON product_variations(map_status, platform, shop, product_name);
