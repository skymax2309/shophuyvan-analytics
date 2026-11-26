-- Local candidate only. Never enable before catalog/ingestion/stock-writer cutover.
ALTER TABLE order_items ADD COLUMN marketplace_item_id TEXT;
ALTER TABLE order_items ADD COLUMN marketplace_variant_id TEXT;
ALTER TABLE stock_movements_ledger ADD COLUMN pool_id TEXT;
ALTER TABLE inventory_products ADD COLUMN owner_image_url TEXT;
CREATE TABLE inventory_pool_runtime (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1), enabled INTEGER NOT NULL CHECK(enabled IN(0,1))
);
INSERT INTO inventory_pool_runtime VALUES(1,0);
-- Transaction-local interlock against accidental legacy writers, not a DB-admin security boundary.
CREATE TABLE inventory_pool_write_scope (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),
 operation TEXT NOT NULL CHECK(operation IN('RESERVE','TRANSITION','RETURN','ADJUST','BULK','IMPORT','POS'))
);
CREATE TABLE inventory_active_recipe_versions (
 channel TEXT NOT NULL, shop_id TEXT NOT NULL, item_id TEXT NOT NULL, variant_id TEXT NOT NULL,
 recipe_version_id TEXT NOT NULL REFERENCES inventory_variant_recipe_versions(id) ON DELETE RESTRICT,
 PRIMARY KEY(channel,shop_id,item_id,variant_id)
);
CREATE TABLE inventory_order_reservations (
 id TEXT PRIMARY KEY NOT NULL, order_id TEXT NOT NULL UNIQUE, channel TEXT NOT NULL, shop_id TEXT NOT NULL,
 order_sn TEXT NOT NULL, pool_id TEXT REFERENCES inventory_pools(id) ON DELETE RESTRICT,
 assignment_version INTEGER NOT NULL CHECK(assignment_version>=0),
 state TEXT NOT NULL CHECK(state IN('RESERVED','FULFILLED','CANCELLED')),
 created_by TEXT NOT NULL, created_at INTEGER NOT NULL, UNIQUE(channel,shop_id,order_sn)
);
-- No order FK: immutable history survives order archival.
CREATE TABLE inventory_order_reservation_lines (
 reservation_id TEXT NOT NULL REFERENCES inventory_order_reservations(id) ON DELETE RESTRICT,
 order_item_id TEXT NOT NULL, item_id TEXT NOT NULL, variant_id TEXT NOT NULL, sold_sku TEXT NOT NULL,
 sold_quantity INTEGER NOT NULL CHECK(typeof(sold_quantity)='integer' AND sold_quantity BETWEEN 1 AND 9007199254740991),
 recipe_version_id TEXT NOT NULL REFERENCES inventory_variant_recipe_versions(id) ON DELETE RESTRICT,
 recipe_version INTEGER NOT NULL, components_json TEXT NOT NULL CHECK(json_valid(components_json)),
 PRIMARY KEY(reservation_id,order_item_id)
);
CREATE TABLE inventory_order_reservation_components (
 reservation_id TEXT NOT NULL REFERENCES inventory_order_reservations(id) ON DELETE RESTRICT,
 master_sku TEXT NOT NULL, quantity INTEGER NOT NULL CHECK(typeof(quantity)='integer' AND quantity BETWEEN 1 AND 9007199254740991),
 PRIMARY KEY(reservation_id,master_sku)
);
CREATE TABLE inventory_order_reservation_events (
 id TEXT PRIMARY KEY NOT NULL, reservation_id TEXT NOT NULL REFERENCES inventory_order_reservations(id) ON DELETE RESTRICT,
 event_type TEXT NOT NULL CHECK(event_type IN('FULFILL','CANCEL')),
 created_by TEXT NOT NULL, created_at INTEGER NOT NULL, UNIQUE(reservation_id,event_type)
);
CREATE INDEX idx_inventory_reservation_pool_state ON inventory_order_reservations(pool_id,state,id);
CREATE INDEX idx_stock_ledger_shop_order ON stock_movements_ledger(shop_id,order_sn) WHERE order_sn IS NOT NULL;
CREATE INDEX idx_stock_ledger_pool_time ON stock_movements_ledger(pool_id,created_at DESC) WHERE pool_id IS NOT NULL;
CREATE TRIGGER trg_reservation_header_immutable BEFORE UPDATE OF id,order_id,channel,shop_id,order_sn,pool_id,assignment_version,created_by,created_at
 ON inventory_order_reservations BEGIN SELECT RAISE(ABORT,'RESERVATION_SNAPSHOT_IMMUTABLE'); END;
CREATE TRIGGER trg_reservation_line_immutable BEFORE UPDATE ON inventory_order_reservation_lines BEGIN SELECT RAISE(ABORT,'RESERVATION_SNAPSHOT_IMMUTABLE'); END;
CREATE TRIGGER trg_reservation_line_no_delete BEFORE DELETE ON inventory_order_reservation_lines BEGIN SELECT RAISE(ABORT,'RESERVATION_SNAPSHOT_IMMUTABLE'); END;
CREATE TRIGGER trg_reservation_component_immutable BEFORE UPDATE ON inventory_order_reservation_components BEGIN SELECT RAISE(ABORT,'RESERVATION_SNAPSHOT_IMMUTABLE'); END;
CREATE TRIGGER trg_reservation_component_no_delete BEFORE DELETE ON inventory_order_reservation_components BEGIN SELECT RAISE(ABORT,'RESERVATION_SNAPSHOT_IMMUTABLE'); END;

CREATE TRIGGER trg_reservation_validate BEFORE INSERT ON inventory_order_reservations BEGIN
 SELECT CASE WHEN COALESCE((SELECT enabled FROM inventory_pool_runtime WHERE singleton=1),0)<>1 THEN RAISE(ABORT,'POOL_RUNTIME_DISABLED') END;
 SELECT CASE WHEN NEW.state<>'RESERVED' OR NOT EXISTS(
  SELECT 1 FROM orders o WHERE o.id=NEW.order_id AND o.channel=NEW.channel AND o.shop_id=NEW.shop_id AND o.order_sn=NEW.order_sn
  AND o.status IN('READY_TO_SHIP','PROCESSED') AND o.warehouse_status IN('CHO_XAC_NHAN','CHO_IN_DON','CHO_DONG_GOI'))
 THEN RAISE(ABORT,'ORDER_NOT_RESERVABLE') END;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM shops WHERE channel=NEW.channel AND shop_id=NEW.shop_id)
 OR NEW.pool_id IS NOT (SELECT pool_id FROM inventory_shop_pool_drafts WHERE channel=NEW.channel AND shop_id=NEW.shop_id)
 OR NEW.assignment_version<>COALESCE((SELECT version FROM inventory_shop_pool_drafts WHERE channel=NEW.channel AND shop_id=NEW.shop_id),0)
 THEN RAISE(ABORT,'ORDER_POOL_ASSIGNMENT_CHANGED') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM stock_movements_ledger WHERE shop_id=NEW.shop_id AND order_sn=NEW.order_sn AND order_sn IS NOT NULL
 AND movement_type IN('RESERVE','FULFILL_DEDUCT','CANCEL_RELEASE','RETURN_RESTOCK')) THEN RAISE(ABORT,'ORDER_LEGACY_MOVEMENT_EXISTS') END;
 SELECT CASE WHEN (SELECT COUNT(*) FROM order_items WHERE order_id=NEW.order_id) NOT BETWEEN 1 AND 100 THEN RAISE(ABORT,'ORDER_LINE_LIMIT') END;
 SELECT CASE WHEN EXISTS(
 SELECT 1 FROM order_items oi
 LEFT JOIN inventory_active_recipe_versions a ON a.channel=NEW.channel AND a.shop_id=NEW.shop_id AND a.item_id=oi.marketplace_item_id AND a.variant_id=oi.marketplace_variant_id
 LEFT JOIN inventory_variant_recipe_versions r ON r.id=a.recipe_version_id AND r.channel=a.channel AND r.shop_id=a.shop_id AND r.item_id=a.item_id AND r.variant_id=a.variant_id
 WHERE oi.order_id=NEW.order_id AND (oi.order_sn<>NEW.order_sn OR COALESCE(length(oi.marketplace_item_id),0)=0 OR COALESCE(length(oi.marketplace_variant_id),0)=0
 OR typeof(oi.quantity)<>'integer' OR oi.quantity NOT BETWEEN 1 AND 9007199254740991 OR r.id IS NULL
 OR NOT EXISTS(SELECT 1 FROM inventory_variant_recipe_components c WHERE c.recipe_version_id=r.id)))
 THEN RAISE(ABORT,'ORDER_RECIPE_MAPPING_REQUIRED') END;
END;

-- Candidate active model: draft balance quantity denotes unreserved allocated stock.
-- Pool physical = free allocation + outstanding pool reservation; no second total.
CREATE TRIGGER trg_reservation_apply AFTER INSERT ON inventory_order_reservations BEGIN
 INSERT INTO inventory_pool_write_scope VALUES(1,'RESERVE');
 INSERT INTO inventory_order_reservation_lines
 (reservation_id,order_item_id,item_id,variant_id,sold_sku,sold_quantity,recipe_version_id,recipe_version,components_json)
 SELECT NEW.id,oi.id,oi.marketplace_item_id,oi.marketplace_variant_id,oi.sku,oi.quantity,r.id,r.version,
 (SELECT json_group_array(json_object('masterSku',c.master_sku,'quantity',c.quantity)) FROM inventory_variant_recipe_components c WHERE c.recipe_version_id=r.id)
 FROM order_items oi JOIN inventory_active_recipe_versions a ON a.channel=NEW.channel AND a.shop_id=NEW.shop_id AND a.item_id=oi.marketplace_item_id AND a.variant_id=oi.marketplace_variant_id
 JOIN inventory_variant_recipe_versions r ON r.id=a.recipe_version_id WHERE oi.order_id=NEW.order_id;
 INSERT INTO inventory_order_reservation_components(reservation_id,master_sku,quantity)
 SELECT NEW.id,c.master_sku,SUM(l.sold_quantity*c.quantity)
 FROM inventory_order_reservation_lines l JOIN inventory_variant_recipe_components c ON c.recipe_version_id=l.recipe_version_id
 WHERE l.reservation_id=NEW.id GROUP BY c.master_sku;
 SELECT CASE WHEN (SELECT COUNT(*) FROM inventory_order_reservation_components WHERE reservation_id=NEW.id) NOT BETWEEN 1 AND 50 THEN RAISE(ABORT,'ORDER_COMPONENT_LIMIT') END;
 SELECT CASE WHEN EXISTS(
 SELECT 1 FROM inventory_order_reservation_components c LEFT JOIN inventory i ON i.sku=c.master_sku
 WHERE c.reservation_id=NEW.id AND (i.sku IS NULL OR typeof(i.stock_quantity)<>'integer' OR typeof(i.reserved_quantity)<>'integer'
 OR i.stock_quantity NOT BETWEEN 0 AND 9007199254740991 OR i.reserved_quantity NOT BETWEEN 0 AND i.stock_quantity
 OR COALESCE((SELECT SUM(quantity) FROM inventory_pool_draft_balances WHERE master_sku=c.master_sku),0)>i.stock_quantity-i.reserved_quantity
 OR c.quantity>CASE WHEN NEW.pool_id IS NULL THEN i.stock_quantity-i.reserved_quantity-COALESCE((SELECT SUM(quantity) FROM inventory_pool_draft_balances WHERE master_sku=c.master_sku),0)
 ELSE COALESCE((SELECT quantity FROM inventory_pool_draft_balances WHERE pool_id=NEW.pool_id AND master_sku=c.master_sku),0) END))
 THEN RAISE(ABORT,'ORDER_POOL_INSUFFICIENT_OR_STALE') END;
 UPDATE inventory SET reserved_quantity=reserved_quantity+(SELECT quantity FROM inventory_order_reservation_components WHERE reservation_id=NEW.id AND master_sku=inventory.sku),updated_at=MAX(updated_at+1,NEW.created_at)
 WHERE sku IN(SELECT master_sku FROM inventory_order_reservation_components WHERE reservation_id=NEW.id);
 DELETE FROM inventory_pool_draft_balances WHERE pool_id=NEW.pool_id AND EXISTS(
 SELECT 1 FROM inventory_order_reservation_components c WHERE c.reservation_id=NEW.id AND c.master_sku=inventory_pool_draft_balances.master_sku AND c.quantity=inventory_pool_draft_balances.quantity);
 UPDATE inventory_pool_draft_balances SET quantity=quantity-(SELECT quantity FROM inventory_order_reservation_components WHERE reservation_id=NEW.id AND master_sku=inventory_pool_draft_balances.master_sku)
 WHERE pool_id=NEW.pool_id AND master_sku IN(SELECT master_sku FROM inventory_order_reservation_components WHERE reservation_id=NEW.id);
 INSERT INTO stock_movements_ledger(id,idempotency_key,sku,shop_id,order_sn,batch_id,movement_type,delta_physical,delta_reserved,physical_after,reserved_after,operator_id,note,created_at,pool_id)
 SELECT 'pool-reserve:'||NEW.id||':'||hex(c.master_sku),'pool-reserve:'||NEW.id||':'||hex(c.master_sku),c.master_sku,NEW.shop_id,NEW.order_sn,NEW.id,'RESERVE',0,c.quantity,i.stock_quantity,i.reserved_quantity,NEW.created_by,'Pool reservation',NEW.created_at,NEW.pool_id
 FROM inventory_order_reservation_components c JOIN inventory i ON i.sku=c.master_sku WHERE c.reservation_id=NEW.id;
 DELETE FROM inventory_pool_write_scope WHERE singleton=1;
END;

CREATE TRIGGER trg_reservation_event_validate BEFORE INSERT ON inventory_order_reservation_events BEGIN
 SELECT CASE WHEN COALESCE((SELECT enabled FROM inventory_pool_runtime WHERE singleton=1),0)<>1 THEN RAISE(ABORT,'POOL_RUNTIME_DISABLED') END;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM inventory_order_reservations r JOIN orders o ON o.id=r.order_id AND o.channel=r.channel AND o.shop_id=r.shop_id AND o.order_sn=r.order_sn
 WHERE r.id=NEW.reservation_id AND r.state='RESERVED' AND (
 (NEW.event_type='CANCEL' AND o.status='CANCELLED' AND o.warehouse_status IN('CHO_XAC_NHAN','CHO_IN_DON','CHO_DONG_GOI'))
 OR (NEW.event_type='FULFILL' AND o.status<>'CANCELLED' AND o.warehouse_status IN('CHO_GIAO_HANG','DA_GIAO_HANG'))))
 THEN RAISE(ABORT,'ORDER_RESERVATION_TRANSITION_INVALID') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM inventory_order_reservation_components c LEFT JOIN inventory i ON i.sku=c.master_sku
 WHERE c.reservation_id=NEW.reservation_id AND (i.sku IS NULL OR typeof(i.stock_quantity)<>'integer' OR typeof(i.reserved_quantity)<>'integer'
 OR i.stock_quantity NOT BETWEEN 0 AND 9007199254740991 OR i.reserved_quantity NOT BETWEEN c.quantity AND i.stock_quantity
 OR COALESCE((SELECT SUM(quantity) FROM inventory_pool_draft_balances WHERE master_sku=c.master_sku),0)>i.stock_quantity-i.reserved_quantity))
 THEN RAISE(ABORT,'ORDER_POOL_INSUFFICIENT_OR_STALE') END;
END;

CREATE TRIGGER trg_reservation_event_apply AFTER INSERT ON inventory_order_reservation_events BEGIN
 INSERT INTO inventory_pool_write_scope VALUES(1,'TRANSITION');
 UPDATE inventory SET stock_quantity=stock_quantity-CASE WHEN NEW.event_type='FULFILL' THEN
 (SELECT quantity FROM inventory_order_reservation_components WHERE reservation_id=NEW.reservation_id AND master_sku=inventory.sku) ELSE 0 END,
 reserved_quantity=reserved_quantity-(SELECT quantity FROM inventory_order_reservation_components WHERE reservation_id=NEW.reservation_id AND master_sku=inventory.sku),updated_at=MAX(updated_at+1,NEW.created_at)
 WHERE sku IN(SELECT master_sku FROM inventory_order_reservation_components WHERE reservation_id=NEW.reservation_id);
 INSERT INTO inventory_pool_draft_balances(pool_id,master_sku,quantity)
 SELECT r.pool_id,c.master_sku,c.quantity FROM inventory_order_reservations r JOIN inventory_order_reservation_components c ON c.reservation_id=r.id
 WHERE r.id=NEW.reservation_id AND r.pool_id IS NOT NULL AND NEW.event_type='CANCEL'
 ON CONFLICT(pool_id,master_sku) DO UPDATE SET quantity=quantity+excluded.quantity;
 INSERT INTO stock_movements_ledger(id,idempotency_key,sku,shop_id,order_sn,batch_id,movement_type,delta_physical,delta_reserved,physical_after,reserved_after,operator_id,note,created_at,pool_id)
 SELECT 'pool-event:'||NEW.id||':'||hex(c.master_sku),'pool-event:'||NEW.id||':'||hex(c.master_sku),c.master_sku,r.shop_id,r.order_sn,r.id,
 CASE WHEN NEW.event_type='FULFILL' THEN 'FULFILL_DEDUCT' ELSE 'CANCEL_RELEASE' END,
 CASE WHEN NEW.event_type='FULFILL' THEN -c.quantity ELSE 0 END,-c.quantity,i.stock_quantity,i.reserved_quantity,NEW.created_by,'Pool reservation transition',NEW.created_at,r.pool_id
 FROM inventory_order_reservations r JOIN inventory_order_reservation_components c ON c.reservation_id=r.id JOIN inventory i ON i.sku=c.master_sku WHERE r.id=NEW.reservation_id;
 UPDATE inventory_order_reservations SET state=CASE WHEN NEW.event_type='FULFILL' THEN 'FULFILLED' ELSE 'CANCELLED' END WHERE id=NEW.reservation_id;
 DELETE FROM inventory_pool_write_scope WHERE singleton=1;
END;

-- Inspected return receipts (candidate only): never restock on a marketplace status alone.
-- Each receipt is one confirmed warehouse inspection; damaged units consume the return
-- allowance but are not added to sellable inventory. No second stock authority.
CREATE TABLE inventory_order_return_receipts (
 id TEXT PRIMARY KEY NOT NULL,
 reservation_id TEXT NOT NULL REFERENCES inventory_order_reservations(id) ON DELETE RESTRICT,
 receipt_ref TEXT NOT NULL CHECK(length(receipt_ref) BETWEEN 1 AND 256),
 components_json TEXT NOT NULL CHECK(json_valid(components_json)),
 created_by TEXT NOT NULL, created_at INTEGER NOT NULL,
 UNIQUE(reservation_id,receipt_ref)
);
CREATE TABLE inventory_order_return_components (
 receipt_id TEXT NOT NULL REFERENCES inventory_order_return_receipts(id) ON DELETE RESTRICT,
 reservation_id TEXT NOT NULL REFERENCES inventory_order_reservations(id) ON DELETE RESTRICT,
 master_sku TEXT NOT NULL,
 sellable INTEGER NOT NULL CHECK(typeof(sellable)='integer' AND sellable BETWEEN 0 AND 9007199254740991),
 damaged INTEGER NOT NULL CHECK(typeof(damaged)='integer' AND damaged BETWEEN 0 AND 9007199254740991),
 CHECK(sellable+damaged BETWEEN 1 AND 9007199254740991),
 PRIMARY KEY(receipt_id,master_sku)
);
CREATE INDEX idx_order_return_component_reservation_sku ON inventory_order_return_components(reservation_id,master_sku);
CREATE TRIGGER trg_return_receipt_no_update BEFORE UPDATE ON inventory_order_return_receipts BEGIN SELECT RAISE(ABORT,'RETURN_RECEIPT_IMMUTABLE'); END;
CREATE TRIGGER trg_return_receipt_no_delete BEFORE DELETE ON inventory_order_return_receipts BEGIN SELECT RAISE(ABORT,'RETURN_RECEIPT_IMMUTABLE'); END;
CREATE TRIGGER trg_return_component_no_update BEFORE UPDATE ON inventory_order_return_components BEGIN SELECT RAISE(ABORT,'RETURN_RECEIPT_IMMUTABLE'); END;
CREATE TRIGGER trg_return_component_no_delete BEFORE DELETE ON inventory_order_return_components BEGIN SELECT RAISE(ABORT,'RETURN_RECEIPT_IMMUTABLE'); END;

CREATE TRIGGER trg_return_receipt_validate BEFORE INSERT ON inventory_order_return_receipts BEGIN
 SELECT CASE WHEN COALESCE((SELECT enabled FROM inventory_pool_runtime WHERE singleton=1),0)<>1 THEN RAISE(ABORT,'POOL_RUNTIME_DISABLED') END;
 SELECT CASE WHEN NOT EXISTS(
 SELECT 1 FROM inventory_order_reservations r JOIN orders o ON o.id=r.order_id AND o.channel=r.channel AND o.shop_id=r.shop_id AND o.order_sn=r.order_sn
 WHERE r.id=NEW.reservation_id AND r.state='FULFILLED' AND o.status IN('RETURNED','TO_RETURN','REVERSE_ORDER','FAILED_DELIVERY'))
 THEN RAISE(ABORT,'ORDER_RETURN_NOT_ELIGIBLE') END;
 SELECT CASE WHEN json_type(NEW.components_json)<>'array' OR json_array_length(NEW.components_json) NOT BETWEEN 1 AND 50
 THEN RAISE(ABORT,'RETURN_COMPONENT_INVALID') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM json_each(NEW.components_json) j WHERE
 json_type(j.value,'$.masterSku') IS NOT 'text' OR length(json_extract(j.value,'$.masterSku')) NOT BETWEEN 1 AND 256
 OR json_type(j.value,'$.sellable') IS NOT 'integer' OR json_type(j.value,'$.damaged') IS NOT 'integer'
 OR json_extract(j.value,'$.sellable') NOT BETWEEN 0 AND 9007199254740991
 OR json_extract(j.value,'$.damaged') NOT BETWEEN 0 AND 9007199254740991
 OR json_extract(j.value,'$.sellable')+json_extract(j.value,'$.damaged') NOT BETWEEN 1 AND 9007199254740991)
 THEN RAISE(ABORT,'RETURN_COMPONENT_INVALID') END;
 SELECT CASE WHEN (SELECT COUNT(DISTINCT json_extract(value,'$.masterSku')) FROM json_each(NEW.components_json))<>json_array_length(NEW.components_json)
 THEN RAISE(ABORT,'RETURN_COMPONENT_INVALID') END;
 SELECT CASE WHEN EXISTS(
 SELECT 1 FROM json_each(NEW.components_json) j
 LEFT JOIN inventory_order_reservation_components c ON c.reservation_id=NEW.reservation_id AND c.master_sku=json_extract(j.value,'$.masterSku')
 WHERE c.master_sku IS NULL OR json_extract(j.value,'$.sellable')+json_extract(j.value,'$.damaged')+
 COALESCE((SELECT SUM(x.sellable+x.damaged) FROM inventory_order_return_components x WHERE x.reservation_id=NEW.reservation_id AND x.master_sku=c.master_sku),0)>c.quantity)
 THEN RAISE(ABORT,'RETURN_EXCEEDS_SHIPPED') END;
 SELECT CASE WHEN EXISTS(
 SELECT 1 FROM json_each(NEW.components_json) j LEFT JOIN inventory i ON i.sku=json_extract(j.value,'$.masterSku')
 WHERE i.sku IS NULL OR typeof(i.stock_quantity)<>'integer' OR typeof(i.reserved_quantity)<>'integer'
 OR i.stock_quantity NOT BETWEEN 0 AND 9007199254740991 OR i.reserved_quantity NOT BETWEEN 0 AND i.stock_quantity
 OR i.stock_quantity>9007199254740991-json_extract(j.value,'$.sellable')
 OR COALESCE((SELECT SUM(quantity) FROM inventory_pool_draft_balances WHERE master_sku=i.sku),0)>i.stock_quantity-i.reserved_quantity)
 THEN RAISE(ABORT,'ORDER_POOL_INSUFFICIENT_OR_STALE') END;
END;
CREATE TRIGGER trg_return_receipt_apply AFTER INSERT ON inventory_order_return_receipts BEGIN
 INSERT INTO inventory_pool_write_scope VALUES(1,'RETURN');
 INSERT INTO inventory_order_return_components(receipt_id,reservation_id,master_sku,sellable,damaged)
 SELECT NEW.id,NEW.reservation_id,json_extract(value,'$.masterSku'),json_extract(value,'$.sellable'),json_extract(value,'$.damaged')
 FROM json_each(NEW.components_json);
 UPDATE inventory SET stock_quantity=stock_quantity+(SELECT sellable FROM inventory_order_return_components WHERE receipt_id=NEW.id AND master_sku=inventory.sku),
 updated_at=MAX(updated_at+1,NEW.created_at)
 WHERE sku IN(SELECT master_sku FROM inventory_order_return_components WHERE receipt_id=NEW.id AND sellable>0);
 INSERT INTO inventory_pool_draft_balances(pool_id,master_sku,quantity)
 SELECT r.pool_id,c.master_sku,c.sellable FROM inventory_order_reservations r JOIN inventory_order_return_components c ON c.reservation_id=r.id
 WHERE c.receipt_id=NEW.id AND r.pool_id IS NOT NULL AND c.sellable>0
 ON CONFLICT(pool_id,master_sku) DO UPDATE SET quantity=quantity+excluded.quantity;
 INSERT INTO stock_movements_ledger(id,idempotency_key,sku,shop_id,order_sn,batch_id,movement_type,delta_physical,delta_reserved,physical_after,reserved_after,operator_id,note,created_at,pool_id)
 SELECT 'pool-return:'||NEW.id||':'||hex(c.master_sku),'pool-return:'||NEW.id||':'||hex(c.master_sku),c.master_sku,r.shop_id,r.order_sn,r.id,
 'RETURN_RESTOCK',c.sellable,0,i.stock_quantity,i.reserved_quantity,NEW.created_by,'Inspected sellable return',NEW.created_at,r.pool_id
 FROM inventory_order_reservations r JOIN inventory_order_return_components c ON c.reservation_id=r.id
 JOIN inventory i ON i.sku=c.master_sku WHERE c.receipt_id=NEW.id AND c.sellable>0;
 DELETE FROM inventory_pool_write_scope WHERE singleton=1;
END;


-- Activation is a controlled cutover. Old SQL must fail closed rather than silently
-- change canonical stock without the pool snapshot and canonical movement ledger.
CREATE TRIGGER trg_pool_guard_inventory_update BEFORE UPDATE OF stock_quantity,reserved_quantity ON inventory
WHEN (SELECT enabled FROM inventory_pool_runtime WHERE singleton=1)=1
 AND (NEW.stock_quantity IS NOT OLD.stock_quantity OR NEW.reserved_quantity IS NOT OLD.reserved_quantity)
 AND NOT EXISTS(SELECT 1 FROM inventory_pool_write_scope WHERE singleton=1)
BEGIN SELECT RAISE(ABORT,'POOL_LEGACY_WRITE_BLOCKED'); END;
CREATE TRIGGER trg_pool_guard_inventory_insert BEFORE INSERT ON inventory
WHEN (SELECT enabled FROM inventory_pool_runtime WHERE singleton=1)=1
 AND NOT EXISTS(SELECT 1 FROM inventory_pool_write_scope WHERE singleton=1)
BEGIN SELECT RAISE(ABORT,'POOL_LEGACY_WRITE_BLOCKED'); END;
CREATE TRIGGER trg_pool_guard_inventory_delete BEFORE DELETE ON inventory
WHEN (SELECT enabled FROM inventory_pool_runtime WHERE singleton=1)=1
BEGIN SELECT RAISE(ABORT,'POOL_LEGACY_WRITE_BLOCKED'); END;
CREATE TRIGGER trg_pool_guard_ledger_insert BEFORE INSERT ON stock_movements_ledger
WHEN (SELECT enabled FROM inventory_pool_runtime WHERE singleton=1)=1
 AND NOT EXISTS(SELECT 1 FROM inventory_pool_write_scope WHERE singleton=1)
BEGIN SELECT RAISE(ABORT,'POOL_LEGACY_WRITE_BLOCKED'); END;
CREATE TRIGGER trg_pool_guard_ledger_update BEFORE UPDATE ON stock_movements_ledger
WHEN (SELECT enabled FROM inventory_pool_runtime WHERE singleton=1)=1
BEGIN SELECT RAISE(ABORT,'POOL_LEGACY_WRITE_BLOCKED'); END;
CREATE TRIGGER trg_pool_guard_ledger_delete BEFORE DELETE ON stock_movements_ledger
WHEN (SELECT enabled FROM inventory_pool_runtime WHERE singleton=1)=1
BEGIN SELECT RAISE(ABORT,'POOL_LEGACY_WRITE_BLOCKED'); END;
CREATE TRIGGER trg_pool_guard_runtime_disable BEFORE UPDATE OF enabled ON inventory_pool_runtime
WHEN OLD.enabled=1 AND NEW.enabled=0 AND EXISTS(SELECT 1 FROM inventory_order_reservations)
BEGIN SELECT RAISE(ABORT,'POOL_RUNTIME_RECONCILIATION_REQUIRED'); END;
CREATE TRIGGER trg_pool_guard_runtime_delete BEFORE DELETE ON inventory_pool_runtime
BEGIN SELECT RAISE(ABORT,'POOL_RUNTIME_RECONCILIATION_REQUIRED'); END;

-- Canonical marketplace catalog; reference data only, not warehouse balances.
-- Candidate 0016 is not deployed; no existing physical stock or mappings are changed.
CREATE TABLE inventory_catalog_variants (
 channel TEXT NOT NULL CHECK(channel IN('shopee','lazada','tiktok')),
 shop_id TEXT NOT NULL,
 item_id TEXT NOT NULL,
 variant_id TEXT NOT NULL,
 content_json TEXT NOT NULL CHECK(json_valid(content_json)),
 changed_at INTEGER NOT NULL,
 last_seen_revision INTEGER,
 retired_at INTEGER,
 PRIMARY KEY(channel,shop_id,item_id,variant_id)
);
CREATE TABLE inventory_catalog_checkpoints (
 channel TEXT NOT NULL CHECK(channel IN('shopee','lazada','tiktok')),
 shop_id TEXT NOT NULL,
 revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 9007199254740991),
 next_cursor TEXT,
 completed INTEGER NOT NULL CHECK(completed IN(0,1)),
 updated_at INTEGER NOT NULL,
 CHECK((completed=1 AND next_cursor IS NULL) OR (completed=0 AND next_cursor IS NOT NULL)),
 PRIMARY KEY(channel,shop_id)
);
CREATE TABLE inventory_catalog_page_receipts (
 channel TEXT NOT NULL CHECK(channel IN('shopee','lazada','tiktok')),
 shop_id TEXT NOT NULL,
 operation_id TEXT NOT NULL,
 revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 9007199254740991),
 payload_sha256 TEXT NOT NULL CHECK(length(payload_sha256)=64),
 next_cursor TEXT,
 completed INTEGER NOT NULL CHECK(completed IN(0,1)),
 variant_count INTEGER NOT NULL CHECK(variant_count BETWEEN 0 AND 500),
 created_at INTEGER NOT NULL,
 PRIMARY KEY(channel,shop_id,operation_id),
 UNIQUE(channel,shop_id,revision)
);
