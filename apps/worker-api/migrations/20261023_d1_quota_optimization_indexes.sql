-- 2026-10-23: D1 Quota Optimization Indexes (CP01)
-- Safe additive indexes only; no production rows are deleted or rewritten.

-- 1. Index on order_items(order_id) to eliminate full table scans on batch item lookups
CREATE INDEX IF NOT EXISTS idx_order_items_order_id
ON order_items(order_id);

-- 2. Composite indexes on orders_v2 for OMS list filtering and pagination
CREATE INDEX IF NOT EXISTS idx_orders_v2_oms_status_order_date
ON orders_v2(oms_status, order_date DESC, order_id DESC);

CREATE INDEX IF NOT EXISTS idx_orders_v2_shop_oms_status_order_date
ON orders_v2(shop, oms_status, order_date DESC, order_id DESC);

CREATE INDEX IF NOT EXISTS idx_orders_v2_shipping_status_order_date
ON orders_v2(shipping_status, order_date DESC, order_id DESC);

CREATE INDEX IF NOT EXISTS idx_orders_v2_order_date
ON orders_v2(order_date DESC, order_id DESC);

CREATE INDEX IF NOT EXISTS idx_orders_v2_shop_order_date
ON orders_v2(shop, order_date DESC);
