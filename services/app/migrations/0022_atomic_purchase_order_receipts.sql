-- R39: atomic, event-scoped purchase-order receipts.
ALTER TABLE stock_movements_ledger ADD COLUMN po_receipt_id TEXT;
ALTER TABLE stock_movements_ledger ADD COLUMN po_receipt_item_id TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_stock_ledger_po_receipt_event
  ON stock_movements_ledger(po_receipt_id, po_receipt_item_id)
  WHERE po_receipt_id IS NOT NULL AND po_receipt_item_id IS NOT NULL;

CREATE TRIGGER IF NOT EXISTS trg_po_receipt_validate
BEFORE INSERT ON stock_movements_ledger
WHEN NEW.po_receipt_item_id IS NOT NULL AND NEW.sku IS NOT NULL
BEGIN
  SELECT CASE WHEN NEW.po_receipt_id IS NULL OR NEW.delta_physical <= 0
    THEN RAISE(ABORT, 'PO_RECEIPT_INVALID') END;
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1
    FROM purchase_order_items poi
    JOIN purchase_orders po ON po.id = poi.po_id
    WHERE poi.id = NEW.po_receipt_item_id
      AND poi.sku = NEW.sku
      AND po.status <> 'CANCELLED'
      AND poi.received_quantity + NEW.delta_physical <= poi.quantity
  ) THEN RAISE(ABORT, 'PO_RECEIPT_OVER_ORDERED') END;
END;

CREATE TRIGGER IF NOT EXISTS trg_po_receipt_apply
AFTER INSERT ON stock_movements_ledger
WHEN NEW.po_receipt_item_id IS NOT NULL
BEGIN
  UPDATE purchase_order_items
  SET received_quantity = received_quantity + NEW.delta_physical
  WHERE id = NEW.po_receipt_item_id;

  UPDATE purchase_orders
  SET status = CASE
    WHEN EXISTS (
      SELECT 1 FROM purchase_order_items
      WHERE po_id = (SELECT po_id FROM purchase_order_items WHERE id = NEW.po_receipt_item_id)
        AND received_quantity > 0
    ) AND EXISTS (
      SELECT 1 FROM purchase_order_items
      WHERE po_id = (SELECT po_id FROM purchase_order_items WHERE id = NEW.po_receipt_item_id)
        AND received_quantity < quantity
    ) THEN 'PARTIALLY_RECEIVED'
    WHEN NOT EXISTS (
      SELECT 1 FROM purchase_order_items
      WHERE po_id = (SELECT po_id FROM purchase_order_items WHERE id = NEW.po_receipt_item_id)
        AND received_quantity < quantity
    ) THEN 'RECEIVED'
    ELSE status
  END,
  updated_at = NEW.created_at
  WHERE id = (SELECT po_id FROM purchase_order_items WHERE id = NEW.po_receipt_item_id)
    AND status <> 'CANCELLED';
END;
