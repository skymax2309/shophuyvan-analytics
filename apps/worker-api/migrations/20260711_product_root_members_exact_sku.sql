DROP INDEX IF EXISTS uq_product_root_members_active_sku;

CREATE UNIQUE INDEX IF NOT EXISTS uq_product_root_members_active_sku_exact
ON product_root_members(sku COLLATE BINARY) WHERE status = 'active';
