-- Migration 0011: Separate Shopee/TikTok package_number from tracking_number and persist 3-channel payment metadata.
-- IMPORTANT GOVERNANCE NOTE (SHV_INFRAGUARD_CLOUDFLARE_MASTER):
-- Live production Cloudflare D1 (`shophuyvan-omihub-core-v1`) MUST NOT have this DDL executed
-- without explicit Owner approval, InfraGuard migration/gate sign-off, and a D1 Time Travel bookmark.
-- Core SQL code dynamically inspects `PRAGMA table_info(orders)` so pre-0011 live D1 continues working
-- cleanly without `no such column` errors until 0011 is approved and applied.

ALTER TABLE orders ADD COLUMN package_number TEXT;
ALTER TABLE orders ADD COLUMN payment_method TEXT;
ALTER TABLE orders ADD COLUMN payment_method_raw TEXT;
ALTER TABLE orders ADD COLUMN payment_status TEXT;

CREATE INDEX IF NOT EXISTS idx_orders_package_number ON orders(shop_id, package_number);
CREATE INDEX IF NOT EXISTS idx_orders_payment_status ON orders(shop_id, payment_status);
