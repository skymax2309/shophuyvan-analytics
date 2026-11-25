-- 0014: immutable physical SKU recipe drafts. LOCAL migration only until approved.
-- No stock balances, legacy mappings or order rows are modified by this migration.
CREATE TABLE IF NOT EXISTS inventory_variant_recipe_versions (
  id TEXT PRIMARY KEY NOT NULL,
  channel TEXT NOT NULL,
  shop_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  variant_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (typeof(version) = 'integer' AND version BETWEEN 1 AND 9007199254740991),
  operation_id TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(channel, shop_id, item_id, variant_id, version),
  UNIQUE(channel, shop_id, item_id, variant_id, operation_id)
);

CREATE TABLE IF NOT EXISTS inventory_variant_recipe_components (
  recipe_version_id TEXT NOT NULL REFERENCES inventory_variant_recipe_versions(id) ON DELETE RESTRICT,
  master_sku TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (typeof(quantity) = 'integer' AND quantity BETWEEN 1 AND 9007199254740991),
  PRIMARY KEY(recipe_version_id, master_sku)
);

CREATE INDEX IF NOT EXISTS idx_inventory_recipe_component_sku
  ON inventory_variant_recipe_components(master_sku, recipe_version_id);
