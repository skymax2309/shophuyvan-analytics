-- Lazada E2E additions for SHV-LAZADA-REALTIME-20261116 (Workstream A).
-- Applied AFTER fixture-base-r01.sql + fixture-additions.sql.
-- All rows are synthetic TEST_ONLY. No production data, no real secrets.
-- Watermark seed epoch 1794675600 = 2026-11-15T00:00:00+07:00.
-- shop_key for shop-gamma is its api_shop_id lowercased: '2001'
-- (syncShopKey = api_shop_id || shop_name || user_name).

CREATE TABLE IF NOT EXISTS marketplace_sync_watermarks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  platform TEXT NOT NULL,
  shop_key TEXT NOT NULL,
  flow TEXT NOT NULL DEFAULT 'orders',
  watermark_epoch INTEGER NOT NULL DEFAULT 0,
  last_status TEXT DEFAULT '',
  last_error TEXT DEFAULT '',
  last_fetched INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now', '+7 hours')),
  updated_at TEXT DEFAULT (datetime('now', '+7 hours')),
  UNIQUE(platform, shop_key, flow)
);

-- LZ-OLD-1: old order (created 2026-09-01) sitting PENDING in D1. The mock
-- serves it with a FRESH updated_at, so only the update_after window can
-- catch its status change; the created_after fallback window excludes it.
INSERT INTO orders_v2 (order_id, platform, shop, order_date, revenue, source_mode, source_updated_at, oms_status, shipping_status, oms_updated_at) VALUES ('LZ-OLD-1', 'lazada', 'shop-gamma', '2026-09-01', 250000, 'api_sync', '2026-09-02 06:00:00', 'PENDING', 'LOGISTICS_PENDING_ARRANGE', '2026-09-02 06:00:00');
-- LZ-STATUS-2: pending order for the status-sync path. Deliberately absent
-- from every /orders/get scenario list; only /order/items/get serves it.
INSERT INTO orders_v2 (order_id, platform, shop, order_date, revenue, source_mode, source_updated_at, oms_status, shipping_status, oms_updated_at) VALUES ('LZ-STATUS-2', 'lazada', 'shop-gamma', '2026-11-10', 180000, 'api_sync', '2026-11-10 06:00:00', 'PENDING', 'LOGISTICS_PENDING_ARRANGE', '2026-11-10 06:00:00');
-- LZ-DELTA-OWNED-1: order owned by shop-delta; the shop-spoof probe names it
-- in a shop-gamma-signed webhook and must never modify it.
INSERT INTO orders_v2 (order_id, platform, shop, order_date, revenue, source_mode, source_updated_at, oms_status, shipping_status, oms_updated_at) VALUES ('LZ-DELTA-OWNED-1', 'lazada', 'shop-delta', '2026-11-09', 200000, 'api_sync', '2026-11-09 06:00:00', 'PENDING', 'LOGISTICS_PENDING_ARRANGE', '2026-11-09 06:00:00');
-- LZ-FEE-CONFLICT-1: fee-detail-only owner conflict (no orders_v2 row).
-- The list-stage owner filter cannot see it (orders_v2 only); the
-- import-orders-v2 fee save must abort the batch with ORDER_ID_OWNER_CONFLICT.
INSERT INTO order_fee_details (order_id, platform, shop, source, fee_commission, total_fees, settlement) VALUES ('LZ-FEE-CONFLICT-1', 'lazada', 'shop-delta', 'lazada.orders.get+order.items.get', 4000, 6000, 86000);
-- Watermark seed: shop-gamma orders flow at 2026-11-15T00:00:00+07:00.
INSERT INTO marketplace_sync_watermarks (platform, shop_key, flow, watermark_epoch, last_status, last_error, last_fetched) VALUES ('lazada', '2001', 'orders', 1794675600, 'ok', '', 0);
