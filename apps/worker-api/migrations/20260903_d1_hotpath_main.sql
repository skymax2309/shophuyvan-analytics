-- 2026-09-03: D1 hot-path indexes for OMS main DB.
-- Apply to binding DB / huyvan-analytics-db-cleanrepack-20260705.

CREATE INDEX IF NOT EXISTS idx_orders_v2_conv_buyer_id
ON orders_v2(LOWER(platform), shop, buyer_id, order_date DESC, order_id DESC);

CREATE INDEX IF NOT EXISTS idx_orders_v2_conv_buyer_username
ON orders_v2(LOWER(platform), shop, buyer_username, order_date DESC, order_id DESC);

CREATE INDEX IF NOT EXISTS idx_orders_v2_conv_customer_name
ON orders_v2(LOWER(platform), shop, customer_name, order_date DESC, order_id DESC);

CREATE INDEX IF NOT EXISTS idx_orders_v2_label_recent
ON orders_v2(
  LOWER(platform),
  COALESCE(NULLIF(order_date, ''), NULLIF(oms_updated_at, ''), NULLIF(source_updated_at, ''), ''),
  order_id DESC
);

UPDATE marketplace_push_sync_queue
SET run_after = ''
WHERE run_after IS NULL;

CREATE INDEX IF NOT EXISTS idx_marketplace_push_sync_queue_due
ON marketplace_push_sync_queue(status, run_after, priority, id);