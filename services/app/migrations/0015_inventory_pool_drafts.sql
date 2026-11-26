-- 0015: draft stock pools, local-only until order/ledger cutover is accepted.
-- inventory remains the sole physical total; existing reservations remain in the shared residual.
-- Draft allocation never changes stock_quantity or reserved_quantity.
CREATE TABLE IF NOT EXISTS inventory_pools (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE,
  operation_id TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  archived_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_inventory_pools_active_id
  ON inventory_pools(id) WHERE archived_at IS NULL;

CREATE TABLE IF NOT EXISTS inventory_pool_draft_balances (
  pool_id TEXT NOT NULL REFERENCES inventory_pools(id) ON DELETE RESTRICT,
  master_sku TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (typeof(quantity) = 'integer' AND quantity BETWEEN 1 AND 9007199254740991),
  PRIMARY KEY(pool_id, master_sku)
);
CREATE INDEX IF NOT EXISTS idx_pool_draft_balance_sku
  ON inventory_pool_draft_balances(master_sku, pool_id);

CREATE TABLE IF NOT EXISTS inventory_shop_pool_drafts (
  channel TEXT NOT NULL,
  shop_id TEXT NOT NULL,
  pool_id TEXT REFERENCES inventory_pools(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL CHECK (typeof(version) = 'integer' AND version BETWEEN 1 AND 9007199254740991),
  operation_id TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(channel, shop_id)
);
CREATE INDEX IF NOT EXISTS idx_shop_pool_draft_pool ON inventory_shop_pool_drafts(pool_id);

CREATE TABLE IF NOT EXISTS inventory_pool_draft_transfers (
  operation_id TEXT PRIMARY KEY NOT NULL,
  master_sku TEXT NOT NULL,
  from_pool_id TEXT REFERENCES inventory_pools(id) ON DELETE RESTRICT,
  to_pool_id TEXT REFERENCES inventory_pools(id) ON DELETE RESTRICT,
  quantity INTEGER NOT NULL CHECK (typeof(quantity) = 'integer' AND quantity BETWEEN 1 AND 9007199254740991),
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  CHECK (from_pool_id IS NOT to_pool_id)
);
CREATE INDEX IF NOT EXISTS idx_pool_draft_transfer_sku
  ON inventory_pool_draft_transfers(master_sku, created_at, operation_id);

-- One INSERT is the transactional authority for a draft allocation transfer.
-- Reject invalid canonical balance, nonexistent pools, over-allocation and insufficient source.
CREATE TRIGGER IF NOT EXISTS trg_pool_draft_transfer_validate
BEFORE INSERT ON inventory_pool_draft_transfers
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM inventory i WHERE i.sku = NEW.master_sku
      AND typeof(i.stock_quantity) = 'integer' AND typeof(i.reserved_quantity) = 'integer'
      AND i.stock_quantity BETWEEN 0 AND 9007199254740991
      AND i.reserved_quantity BETWEEN 0 AND i.stock_quantity
  ) THEN RAISE(ABORT, 'POOL_INVALID_CANONICAL_BALANCE') END;
  SELECT CASE WHEN (NEW.from_pool_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM inventory_pools WHERE id = NEW.from_pool_id))
    OR (NEW.to_pool_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM inventory_pools WHERE id = NEW.to_pool_id))
    THEN RAISE(ABORT, 'POOL_NOT_FOUND') END;
  SELECT CASE WHEN (NEW.from_pool_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM inventory_pools WHERE id = NEW.from_pool_id AND archived_at IS NOT NULL))
    OR (NEW.to_pool_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM inventory_pools WHERE id = NEW.to_pool_id AND archived_at IS NOT NULL))
    THEN RAISE(ABORT, 'POOL_ARCHIVED') END;
  SELECT CASE WHEN (
    SELECT COALESCE(SUM(quantity),0) FROM inventory_pool_draft_balances WHERE master_sku = NEW.master_sku
  ) > (SELECT stock_quantity - reserved_quantity FROM inventory WHERE sku = NEW.master_sku)
    THEN RAISE(ABORT, 'POOL_ALLOCATION_STALE') END;
  SELECT CASE WHEN NEW.quantity > CASE WHEN NEW.from_pool_id IS NULL THEN
    (SELECT stock_quantity - reserved_quantity FROM inventory WHERE sku = NEW.master_sku)
    - (SELECT COALESCE(SUM(quantity),0) FROM inventory_pool_draft_balances WHERE master_sku = NEW.master_sku)
    ELSE COALESCE((SELECT quantity FROM inventory_pool_draft_balances
      WHERE pool_id = NEW.from_pool_id AND master_sku = NEW.master_sku),0) END
    THEN RAISE(ABORT, 'POOL_INSUFFICIENT_SOURCE') END;
  SELECT CASE WHEN NEW.to_pool_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM inventory_pool_draft_balances WHERE pool_id = NEW.to_pool_id AND master_sku = NEW.master_sku)
    AND (SELECT COUNT(*) FROM inventory_pool_draft_balances WHERE master_sku = NEW.master_sku) >= 100
    AND NOT (NEW.from_pool_id IS NOT NULL AND NEW.quantity = COALESCE((
      SELECT quantity FROM inventory_pool_draft_balances WHERE pool_id = NEW.from_pool_id AND master_sku = NEW.master_sku),0))
    THEN RAISE(ABORT, 'POOL_ALLOCATION_LIMIT') END;
END;

CREATE TRIGGER IF NOT EXISTS trg_pool_draft_transfer_apply
AFTER INSERT ON inventory_pool_draft_transfers
BEGIN
  DELETE FROM inventory_pool_draft_balances
    WHERE pool_id = NEW.from_pool_id AND master_sku = NEW.master_sku AND quantity = NEW.quantity;
  UPDATE inventory_pool_draft_balances SET quantity = quantity - NEW.quantity
    WHERE pool_id = NEW.from_pool_id AND master_sku = NEW.master_sku;
  INSERT INTO inventory_pool_draft_balances(pool_id, master_sku, quantity)
    SELECT NEW.to_pool_id, NEW.master_sku, NEW.quantity WHERE NEW.to_pool_id IS NOT NULL
    ON CONFLICT(pool_id, master_sku) DO UPDATE SET quantity = quantity + excluded.quantity;
END;
