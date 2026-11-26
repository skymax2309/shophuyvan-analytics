-- R39: Additive source-event foundation for the existing Finance Core.
-- Legacy default-zero amounts are not promoted to source-attested amounts.
-- Local candidate only; do not apply to production without scoped release.
ALTER TABLE order_financials ADD COLUMN actual_income_vnd INTEGER;
ALTER TABLE order_financials ADD COLUMN finance_revision INTEGER NOT NULL DEFAULT 0 CHECK(finance_revision >= 0);
ALTER TABLE order_financials ADD COLUMN finance_event_at INTEGER;
ALTER TABLE order_financials ADD COLUMN source_product_discount_vnd INTEGER CHECK(source_product_discount_vnd IS NULL OR (typeof(source_product_discount_vnd)='integer' AND source_product_discount_vnd BETWEEN -9007199254740991 AND 9007199254740991));
ALTER TABLE order_financials ADD COLUMN source_shop_voucher_vnd INTEGER CHECK(source_shop_voucher_vnd IS NULL OR (typeof(source_shop_voucher_vnd)='integer' AND source_shop_voucher_vnd BETWEEN -9007199254740991 AND 9007199254740991));
ALTER TABLE order_financials ADD COLUMN source_platform_voucher_vnd INTEGER CHECK(source_platform_voucher_vnd IS NULL OR (typeof(source_platform_voucher_vnd)='integer' AND source_platform_voucher_vnd BETWEEN -9007199254740991 AND 9007199254740991));
ALTER TABLE order_financials ADD COLUMN source_fixed_fee_vnd INTEGER CHECK(source_fixed_fee_vnd IS NULL OR (typeof(source_fixed_fee_vnd)='integer' AND source_fixed_fee_vnd BETWEEN -9007199254740991 AND 9007199254740991));
ALTER TABLE order_financials ADD COLUMN source_service_fee_vnd INTEGER CHECK(source_service_fee_vnd IS NULL OR (typeof(source_service_fee_vnd)='integer' AND source_service_fee_vnd BETWEEN -9007199254740991 AND 9007199254740991));
ALTER TABLE order_financials ADD COLUMN source_payment_fee_vnd INTEGER CHECK(source_payment_fee_vnd IS NULL OR (typeof(source_payment_fee_vnd)='integer' AND source_payment_fee_vnd BETWEEN -9007199254740991 AND 9007199254740991));
ALTER TABLE order_financials ADD COLUMN source_affiliate_fee_vnd INTEGER CHECK(source_affiliate_fee_vnd IS NULL OR (typeof(source_affiliate_fee_vnd)='integer' AND source_affiliate_fee_vnd BETWEEN -9007199254740991 AND 9007199254740991));
ALTER TABLE order_financials ADD COLUMN source_other_fees_vnd INTEGER CHECK(source_other_fees_vnd IS NULL OR (typeof(source_other_fees_vnd)='integer' AND source_other_fees_vnd BETWEEN -9007199254740991 AND 9007199254740991));
ALTER TABLE order_financials ADD COLUMN source_total_fees_vnd INTEGER CHECK(source_total_fees_vnd IS NULL OR (typeof(source_total_fees_vnd)='integer' AND source_total_fees_vnd BETWEEN -9007199254740991 AND 9007199254740991));
ALTER TABLE order_financials ADD COLUMN source_vat_vnd INTEGER CHECK(source_vat_vnd IS NULL OR (typeof(source_vat_vnd)='integer' AND source_vat_vnd BETWEEN -9007199254740991 AND 9007199254740991));
ALTER TABLE order_financials ADD COLUMN source_pit_vnd INTEGER CHECK(source_pit_vnd IS NULL OR (typeof(source_pit_vnd)='integer' AND source_pit_vnd BETWEEN -9007199254740991 AND 9007199254740991));
ALTER TABLE order_financials ADD COLUMN source_tax_withheld_vnd INTEGER CHECK(source_tax_withheld_vnd IS NULL OR (typeof(source_tax_withheld_vnd)='integer' AND source_tax_withheld_vnd BETWEEN -9007199254740991 AND 9007199254740991));
ALTER TABLE order_financials ADD COLUMN source_shipping_vnd INTEGER CHECK(source_shipping_vnd IS NULL OR (typeof(source_shipping_vnd)='integer' AND source_shipping_vnd BETWEEN -9007199254740991 AND 9007199254740991));
ALTER TABLE order_financials ADD COLUMN source_refund_vnd INTEGER CHECK(source_refund_vnd IS NULL OR (typeof(source_refund_vnd)='integer' AND source_refund_vnd BETWEEN -9007199254740991 AND 9007199254740991));

CREATE TABLE finance_source_events (
  channel TEXT NOT NULL CHECK(channel IN ('shopee','lazada','tiktok')),
  shop_id TEXT NOT NULL CHECK(length(shop_id) BETWEEN 1 AND 128),
  order_sn TEXT NOT NULL CHECK(length(order_sn) BETWEEN 1 AND 128),
  source_event_id TEXT NOT NULL CHECK(length(source_event_id) BETWEEN 1 AND 200),
  source_digest TEXT NOT NULL CHECK(length(source_digest)=64 AND source_digest NOT GLOB '*[^0-9a-f]*'),
  source_ref TEXT NOT NULL CHECK(length(source_ref) BETWEEN 8 AND 200),
  event_kind TEXT NOT NULL CHECK(event_kind IN ('INITIAL_SETTLEMENT','ADJUSTMENT')),
  amount_vnd INTEGER NOT NULL CHECK(typeof(amount_vnd)='integer' AND amount_vnd BETWEEN -9007199254740991 AND 9007199254740991),
  occurred_at INTEGER NOT NULL CHECK(typeof(occurred_at)='integer' AND occurred_at BETWEEN 1 AND 9007199254740991),
  expected_revision INTEGER NOT NULL CHECK(typeof(expected_revision)='integer' AND expected_revision BETWEEN 0 AND 9007199254740990),
  source_product_discount_vnd INTEGER CHECK(source_product_discount_vnd IS NULL OR (typeof(source_product_discount_vnd)='integer' AND source_product_discount_vnd BETWEEN -9007199254740991 AND 9007199254740991)),
  source_shop_voucher_vnd INTEGER CHECK(source_shop_voucher_vnd IS NULL OR (typeof(source_shop_voucher_vnd)='integer' AND source_shop_voucher_vnd BETWEEN -9007199254740991 AND 9007199254740991)),
  source_platform_voucher_vnd INTEGER CHECK(source_platform_voucher_vnd IS NULL OR (typeof(source_platform_voucher_vnd)='integer' AND source_platform_voucher_vnd BETWEEN -9007199254740991 AND 9007199254740991)),
  source_fixed_fee_vnd INTEGER CHECK(source_fixed_fee_vnd IS NULL OR (typeof(source_fixed_fee_vnd)='integer' AND source_fixed_fee_vnd BETWEEN -9007199254740991 AND 9007199254740991)),
  source_service_fee_vnd INTEGER CHECK(source_service_fee_vnd IS NULL OR (typeof(source_service_fee_vnd)='integer' AND source_service_fee_vnd BETWEEN -9007199254740991 AND 9007199254740991)),
  source_payment_fee_vnd INTEGER CHECK(source_payment_fee_vnd IS NULL OR (typeof(source_payment_fee_vnd)='integer' AND source_payment_fee_vnd BETWEEN -9007199254740991 AND 9007199254740991)),
  source_affiliate_fee_vnd INTEGER CHECK(source_affiliate_fee_vnd IS NULL OR (typeof(source_affiliate_fee_vnd)='integer' AND source_affiliate_fee_vnd BETWEEN -9007199254740991 AND 9007199254740991)),
  source_other_fees_vnd INTEGER CHECK(source_other_fees_vnd IS NULL OR (typeof(source_other_fees_vnd)='integer' AND source_other_fees_vnd BETWEEN -9007199254740991 AND 9007199254740991)),
  source_total_fees_vnd INTEGER CHECK(source_total_fees_vnd IS NULL OR (typeof(source_total_fees_vnd)='integer' AND source_total_fees_vnd BETWEEN -9007199254740991 AND 9007199254740991)),
  source_vat_vnd INTEGER CHECK(source_vat_vnd IS NULL OR (typeof(source_vat_vnd)='integer' AND source_vat_vnd BETWEEN -9007199254740991 AND 9007199254740991)),
  source_pit_vnd INTEGER CHECK(source_pit_vnd IS NULL OR (typeof(source_pit_vnd)='integer' AND source_pit_vnd BETWEEN -9007199254740991 AND 9007199254740991)),
  source_tax_withheld_vnd INTEGER CHECK(source_tax_withheld_vnd IS NULL OR (typeof(source_tax_withheld_vnd)='integer' AND source_tax_withheld_vnd BETWEEN -9007199254740991 AND 9007199254740991)),
  source_shipping_vnd INTEGER CHECK(source_shipping_vnd IS NULL OR (typeof(source_shipping_vnd)='integer' AND source_shipping_vnd BETWEEN -9007199254740991 AND 9007199254740991)),
  source_refund_vnd INTEGER CHECK(source_refund_vnd IS NULL OR (typeof(source_refund_vnd)='integer' AND source_refund_vnd BETWEEN -9007199254740991 AND 9007199254740991)),
  fee_tree_json TEXT CHECK(fee_tree_json IS NULL OR (length(fee_tree_json)<=32768 AND json_valid(fee_tree_json) AND json_type(fee_tree_json)='array')),
  PRIMARY KEY(channel,shop_id,order_sn,source_event_id)
);
CREATE INDEX idx_finance_events_order_time ON finance_source_events(channel,shop_id,order_sn,occurred_at);
CREATE UNIQUE INDEX idx_finance_events_revision ON finance_source_events(channel,shop_id,order_sn,expected_revision);

-- Exact event replay must be a no-op even if its original expected revision is stale.
-- Reject different business content under the same source event identity.
CREATE TRIGGER trg_finance_event_validate BEFORE INSERT ON finance_source_events
BEGIN
  SELECT CASE WHEN EXISTS(
    SELECT 1 FROM finance_source_events e
    WHERE e.channel=NEW.channel AND e.shop_id=NEW.shop_id AND e.order_sn=NEW.order_sn
      AND e.source_event_id=NEW.source_event_id
      AND e.source_digest=NEW.source_digest AND e.source_ref=NEW.source_ref
      AND e.event_kind=NEW.event_kind AND e.amount_vnd=NEW.amount_vnd
      AND e.occurred_at=NEW.occurred_at
      AND e.source_product_discount_vnd IS NEW.source_product_discount_vnd
      AND e.source_shop_voucher_vnd IS NEW.source_shop_voucher_vnd
      AND e.source_platform_voucher_vnd IS NEW.source_platform_voucher_vnd
      AND e.source_fixed_fee_vnd IS NEW.source_fixed_fee_vnd
      AND e.source_service_fee_vnd IS NEW.source_service_fee_vnd
      AND e.source_payment_fee_vnd IS NEW.source_payment_fee_vnd
      AND e.source_affiliate_fee_vnd IS NEW.source_affiliate_fee_vnd
      AND e.source_other_fees_vnd IS NEW.source_other_fees_vnd
      AND e.source_total_fees_vnd IS NEW.source_total_fees_vnd
      AND e.source_vat_vnd IS NEW.source_vat_vnd
      AND e.source_pit_vnd IS NEW.source_pit_vnd
      AND e.source_tax_withheld_vnd IS NEW.source_tax_withheld_vnd
      AND e.source_shipping_vnd IS NEW.source_shipping_vnd
      AND e.source_refund_vnd IS NEW.source_refund_vnd
      AND e.fee_tree_json IS NEW.fee_tree_json
  ) THEN RAISE(IGNORE) END;
  SELECT CASE WHEN EXISTS(
    SELECT 1 FROM finance_source_events e
    WHERE e.channel=NEW.channel AND e.shop_id=NEW.shop_id AND e.order_sn=NEW.order_sn
      AND e.source_event_id=NEW.source_event_id
  ) THEN RAISE(ABORT,'FINANCE_EVENT_CONFLICT') END;
  SELECT CASE WHEN NOT EXISTS(
    SELECT 1 FROM orders o WHERE o.channel=NEW.channel AND o.shop_id=NEW.shop_id AND o.order_sn=NEW.order_sn AND o.currency='VND'
  ) THEN RAISE(ABORT,'FINANCE_ORDER_IDENTITY_MISMATCH') END;
  SELECT CASE WHEN EXISTS(
    SELECT 1 FROM order_financials f WHERE f.shop_id=NEW.shop_id AND f.order_sn=NEW.order_sn AND f.channel<>NEW.channel
  ) THEN RAISE(ABORT,'FINANCE_ORDER_IDENTITY_MISMATCH') END;
  SELECT CASE WHEN NEW.expected_revision<>COALESCE((
    SELECT finance_revision FROM order_financials f WHERE f.shop_id=NEW.shop_id AND f.order_sn=NEW.order_sn
  ),0) THEN RAISE(ABORT,'FINANCE_STALE_REVISION') END;
  SELECT CASE WHEN NEW.event_kind='INITIAL_SETTLEMENT' AND EXISTS(
    SELECT 1 FROM order_financials f WHERE f.shop_id=NEW.shop_id AND f.order_sn=NEW.order_sn AND f.actual_income_vnd IS NOT NULL
  ) THEN RAISE(ABORT,'FINANCE_INITIAL_EXISTS') END;
  SELECT CASE WHEN NEW.event_kind='ADJUSTMENT' AND NOT EXISTS(
    SELECT 1 FROM order_financials f WHERE f.shop_id=NEW.shop_id AND f.order_sn=NEW.order_sn AND f.actual_income_vnd IS NOT NULL
  ) THEN RAISE(ABORT,'FINANCE_BASE_REQUIRED') END;
  SELECT CASE WHEN EXISTS(
    SELECT 1 FROM order_financials f WHERE f.shop_id=NEW.shop_id AND f.order_sn=NEW.order_sn AND f.finance_event_at>NEW.occurred_at
  ) THEN RAISE(ABORT,'FINANCE_EVENT_OUT_OF_ORDER') END;
  SELECT CASE WHEN NEW.event_kind='ADJUSTMENT' AND EXISTS(
    SELECT 1 FROM order_financials f WHERE f.shop_id=NEW.shop_id AND f.order_sn=NEW.order_sn
      AND (f.actual_income_vnd+NEW.amount_vnd NOT BETWEEN -9007199254740991 AND 9007199254740991)
  ) THEN RAISE(ABORT,'FINANCE_AMOUNT_OVERFLOW') END;
  SELECT CASE WHEN NEW.event_kind='ADJUSTMENT' AND EXISTS(
    SELECT 1 FROM order_financials f WHERE f.shop_id=NEW.shop_id AND f.order_sn=NEW.order_sn AND (
      (f.source_product_discount_vnd+NEW.source_product_discount_vnd NOT BETWEEN -9007199254740991 AND 9007199254740991) OR
      (f.source_shop_voucher_vnd+NEW.source_shop_voucher_vnd NOT BETWEEN -9007199254740991 AND 9007199254740991) OR
      (f.source_platform_voucher_vnd+NEW.source_platform_voucher_vnd NOT BETWEEN -9007199254740991 AND 9007199254740991) OR
      (f.source_fixed_fee_vnd+NEW.source_fixed_fee_vnd NOT BETWEEN -9007199254740991 AND 9007199254740991) OR
      (f.source_service_fee_vnd+NEW.source_service_fee_vnd NOT BETWEEN -9007199254740991 AND 9007199254740991) OR
      (f.source_payment_fee_vnd+NEW.source_payment_fee_vnd NOT BETWEEN -9007199254740991 AND 9007199254740991) OR
      (f.source_affiliate_fee_vnd+NEW.source_affiliate_fee_vnd NOT BETWEEN -9007199254740991 AND 9007199254740991) OR
      (f.source_other_fees_vnd+NEW.source_other_fees_vnd NOT BETWEEN -9007199254740991 AND 9007199254740991) OR
      (f.source_total_fees_vnd+NEW.source_total_fees_vnd NOT BETWEEN -9007199254740991 AND 9007199254740991) OR
      (f.source_vat_vnd+NEW.source_vat_vnd NOT BETWEEN -9007199254740991 AND 9007199254740991) OR
      (f.source_pit_vnd+NEW.source_pit_vnd NOT BETWEEN -9007199254740991 AND 9007199254740991) OR
      (f.source_tax_withheld_vnd+NEW.source_tax_withheld_vnd NOT BETWEEN -9007199254740991 AND 9007199254740991) OR
      (f.source_shipping_vnd+NEW.source_shipping_vnd NOT BETWEEN -9007199254740991 AND 9007199254740991) OR
      (f.source_refund_vnd+NEW.source_refund_vnd NOT BETWEEN -9007199254740991 AND 9007199254740991)
    )
  ) THEN RAISE(ABORT,'FINANCE_AMOUNT_OVERFLOW') END;
END;

-- SQLite trigger execution and the event INSERT are one atomic statement in D1.
-- No promotion of legacy payout/status; source-event report adoption is a later slice.
CREATE TRIGGER trg_finance_event_project AFTER INSERT ON finance_source_events
BEGIN
  INSERT INTO order_financials(order_sn,shop_id,channel,settlement_status,updated_at)
    SELECT NEW.order_sn,NEW.shop_id,NEW.channel,'MISSING_SOURCE',NEW.occurred_at
    WHERE NOT EXISTS(SELECT 1 FROM order_financials f WHERE f.shop_id=NEW.shop_id AND f.order_sn=NEW.order_sn);
  UPDATE order_financials
    SET actual_income_vnd=CASE WHEN NEW.event_kind='INITIAL_SETTLEMENT' THEN NEW.amount_vnd ELSE actual_income_vnd+NEW.amount_vnd END,
        source_product_discount_vnd=CASE WHEN NEW.event_kind='INITIAL_SETTLEMENT' THEN NEW.source_product_discount_vnd ELSE source_product_discount_vnd+NEW.source_product_discount_vnd END,
        source_shop_voucher_vnd=CASE WHEN NEW.event_kind='INITIAL_SETTLEMENT' THEN NEW.source_shop_voucher_vnd ELSE source_shop_voucher_vnd+NEW.source_shop_voucher_vnd END,
        source_platform_voucher_vnd=CASE WHEN NEW.event_kind='INITIAL_SETTLEMENT' THEN NEW.source_platform_voucher_vnd ELSE source_platform_voucher_vnd+NEW.source_platform_voucher_vnd END,
        source_fixed_fee_vnd=CASE WHEN NEW.event_kind='INITIAL_SETTLEMENT' THEN NEW.source_fixed_fee_vnd ELSE source_fixed_fee_vnd+NEW.source_fixed_fee_vnd END,
        source_service_fee_vnd=CASE WHEN NEW.event_kind='INITIAL_SETTLEMENT' THEN NEW.source_service_fee_vnd ELSE source_service_fee_vnd+NEW.source_service_fee_vnd END,
        source_payment_fee_vnd=CASE WHEN NEW.event_kind='INITIAL_SETTLEMENT' THEN NEW.source_payment_fee_vnd ELSE source_payment_fee_vnd+NEW.source_payment_fee_vnd END,
        source_affiliate_fee_vnd=CASE WHEN NEW.event_kind='INITIAL_SETTLEMENT' THEN NEW.source_affiliate_fee_vnd ELSE source_affiliate_fee_vnd+NEW.source_affiliate_fee_vnd END,
        source_other_fees_vnd=CASE WHEN NEW.event_kind='INITIAL_SETTLEMENT' THEN NEW.source_other_fees_vnd ELSE source_other_fees_vnd+NEW.source_other_fees_vnd END,
        source_total_fees_vnd=CASE WHEN NEW.event_kind='INITIAL_SETTLEMENT' THEN NEW.source_total_fees_vnd ELSE source_total_fees_vnd+NEW.source_total_fees_vnd END,
        source_vat_vnd=CASE WHEN NEW.event_kind='INITIAL_SETTLEMENT' THEN NEW.source_vat_vnd ELSE source_vat_vnd+NEW.source_vat_vnd END,
        source_pit_vnd=CASE WHEN NEW.event_kind='INITIAL_SETTLEMENT' THEN NEW.source_pit_vnd ELSE source_pit_vnd+NEW.source_pit_vnd END,
        source_tax_withheld_vnd=CASE WHEN NEW.event_kind='INITIAL_SETTLEMENT' THEN NEW.source_tax_withheld_vnd ELSE source_tax_withheld_vnd+NEW.source_tax_withheld_vnd END,
        source_shipping_vnd=CASE WHEN NEW.event_kind='INITIAL_SETTLEMENT' THEN NEW.source_shipping_vnd ELSE source_shipping_vnd+NEW.source_shipping_vnd END,
        source_refund_vnd=CASE WHEN NEW.event_kind='INITIAL_SETTLEMENT' THEN NEW.source_refund_vnd ELSE source_refund_vnd+NEW.source_refund_vnd END,
        finance_revision=finance_revision+1,
        finance_event_at=NEW.occurred_at
    WHERE shop_id=NEW.shop_id AND order_sn=NEW.order_sn AND channel=NEW.channel AND finance_revision=NEW.expected_revision;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'FINANCE_PROJECTION_CONFLICT') END;
END;
-- Projection fields may advance only with the matching immutable event.
CREATE TRIGGER trg_finance_projection_guard BEFORE UPDATE OF actual_income_vnd,finance_revision,finance_event_at,source_product_discount_vnd,source_shop_voucher_vnd,source_platform_voucher_vnd,source_fixed_fee_vnd,source_service_fee_vnd,source_payment_fee_vnd,source_affiliate_fee_vnd,source_other_fees_vnd,source_total_fees_vnd,source_vat_vnd,source_pit_vnd,source_tax_withheld_vnd,source_shipping_vnd,source_refund_vnd ON order_financials
WHEN NEW.actual_income_vnd IS NOT OLD.actual_income_vnd OR NEW.finance_revision IS NOT OLD.finance_revision OR NEW.finance_event_at IS NOT OLD.finance_event_at
  OR NEW.source_product_discount_vnd IS NOT OLD.source_product_discount_vnd
  OR NEW.source_shop_voucher_vnd IS NOT OLD.source_shop_voucher_vnd
  OR NEW.source_platform_voucher_vnd IS NOT OLD.source_platform_voucher_vnd
  OR NEW.source_fixed_fee_vnd IS NOT OLD.source_fixed_fee_vnd
  OR NEW.source_service_fee_vnd IS NOT OLD.source_service_fee_vnd
  OR NEW.source_payment_fee_vnd IS NOT OLD.source_payment_fee_vnd
  OR NEW.source_affiliate_fee_vnd IS NOT OLD.source_affiliate_fee_vnd
  OR NEW.source_other_fees_vnd IS NOT OLD.source_other_fees_vnd
  OR NEW.source_total_fees_vnd IS NOT OLD.source_total_fees_vnd
  OR NEW.source_vat_vnd IS NOT OLD.source_vat_vnd
  OR NEW.source_pit_vnd IS NOT OLD.source_pit_vnd
  OR NEW.source_tax_withheld_vnd IS NOT OLD.source_tax_withheld_vnd
  OR NEW.source_shipping_vnd IS NOT OLD.source_shipping_vnd
  OR NEW.source_refund_vnd IS NOT OLD.source_refund_vnd
BEGIN
  SELECT CASE WHEN NEW.finance_revision<>OLD.finance_revision+1 OR NOT EXISTS(
    SELECT 1 FROM finance_source_events e
    WHERE e.channel=OLD.channel AND e.shop_id=OLD.shop_id AND e.order_sn=OLD.order_sn
      AND e.expected_revision=OLD.finance_revision AND e.occurred_at=NEW.finance_event_at
      AND NEW.actual_income_vnd IS CASE WHEN e.event_kind='INITIAL_SETTLEMENT' THEN e.amount_vnd ELSE OLD.actual_income_vnd+e.amount_vnd END
      AND NEW.source_product_discount_vnd IS CASE WHEN e.event_kind='INITIAL_SETTLEMENT' THEN e.source_product_discount_vnd ELSE OLD.source_product_discount_vnd+e.source_product_discount_vnd END
      AND NEW.source_shop_voucher_vnd IS CASE WHEN e.event_kind='INITIAL_SETTLEMENT' THEN e.source_shop_voucher_vnd ELSE OLD.source_shop_voucher_vnd+e.source_shop_voucher_vnd END
      AND NEW.source_platform_voucher_vnd IS CASE WHEN e.event_kind='INITIAL_SETTLEMENT' THEN e.source_platform_voucher_vnd ELSE OLD.source_platform_voucher_vnd+e.source_platform_voucher_vnd END
      AND NEW.source_fixed_fee_vnd IS CASE WHEN e.event_kind='INITIAL_SETTLEMENT' THEN e.source_fixed_fee_vnd ELSE OLD.source_fixed_fee_vnd+e.source_fixed_fee_vnd END
      AND NEW.source_service_fee_vnd IS CASE WHEN e.event_kind='INITIAL_SETTLEMENT' THEN e.source_service_fee_vnd ELSE OLD.source_service_fee_vnd+e.source_service_fee_vnd END
      AND NEW.source_payment_fee_vnd IS CASE WHEN e.event_kind='INITIAL_SETTLEMENT' THEN e.source_payment_fee_vnd ELSE OLD.source_payment_fee_vnd+e.source_payment_fee_vnd END
      AND NEW.source_affiliate_fee_vnd IS CASE WHEN e.event_kind='INITIAL_SETTLEMENT' THEN e.source_affiliate_fee_vnd ELSE OLD.source_affiliate_fee_vnd+e.source_affiliate_fee_vnd END
      AND NEW.source_other_fees_vnd IS CASE WHEN e.event_kind='INITIAL_SETTLEMENT' THEN e.source_other_fees_vnd ELSE OLD.source_other_fees_vnd+e.source_other_fees_vnd END
      AND NEW.source_total_fees_vnd IS CASE WHEN e.event_kind='INITIAL_SETTLEMENT' THEN e.source_total_fees_vnd ELSE OLD.source_total_fees_vnd+e.source_total_fees_vnd END
      AND NEW.source_vat_vnd IS CASE WHEN e.event_kind='INITIAL_SETTLEMENT' THEN e.source_vat_vnd ELSE OLD.source_vat_vnd+e.source_vat_vnd END
      AND NEW.source_pit_vnd IS CASE WHEN e.event_kind='INITIAL_SETTLEMENT' THEN e.source_pit_vnd ELSE OLD.source_pit_vnd+e.source_pit_vnd END
      AND NEW.source_tax_withheld_vnd IS CASE WHEN e.event_kind='INITIAL_SETTLEMENT' THEN e.source_tax_withheld_vnd ELSE OLD.source_tax_withheld_vnd+e.source_tax_withheld_vnd END
      AND NEW.source_shipping_vnd IS CASE WHEN e.event_kind='INITIAL_SETTLEMENT' THEN e.source_shipping_vnd ELSE OLD.source_shipping_vnd+e.source_shipping_vnd END
      AND NEW.source_refund_vnd IS CASE WHEN e.event_kind='INITIAL_SETTLEMENT' THEN e.source_refund_vnd ELSE OLD.source_refund_vnd+e.source_refund_vnd END
  ) THEN RAISE(ABORT,'FINANCE_PROJECTION_WRITE_BLOCKED') END;
END;
CREATE TRIGGER trg_finance_projection_identity_guard BEFORE UPDATE OF channel,shop_id,order_sn ON order_financials
WHEN OLD.finance_revision>0 AND (NEW.channel IS NOT OLD.channel OR NEW.shop_id IS NOT OLD.shop_id OR NEW.order_sn IS NOT OLD.order_sn)
BEGIN SELECT RAISE(ABORT,'FINANCE_PROJECTION_WRITE_BLOCKED'); END;
CREATE TRIGGER trg_finance_projection_insert_guard BEFORE INSERT ON order_financials
WHEN NEW.actual_income_vnd IS NOT NULL OR NEW.finance_revision<>0 OR NEW.finance_event_at IS NOT NULL
  OR NEW.source_product_discount_vnd IS NOT NULL
  OR NEW.source_shop_voucher_vnd IS NOT NULL
  OR NEW.source_platform_voucher_vnd IS NOT NULL
  OR NEW.source_fixed_fee_vnd IS NOT NULL
  OR NEW.source_service_fee_vnd IS NOT NULL
  OR NEW.source_payment_fee_vnd IS NOT NULL
  OR NEW.source_affiliate_fee_vnd IS NOT NULL
  OR NEW.source_other_fees_vnd IS NOT NULL
  OR NEW.source_total_fees_vnd IS NOT NULL
  OR NEW.source_vat_vnd IS NOT NULL
  OR NEW.source_pit_vnd IS NOT NULL
  OR NEW.source_tax_withheld_vnd IS NOT NULL
  OR NEW.source_shipping_vnd IS NOT NULL
  OR NEW.source_refund_vnd IS NOT NULL
  OR EXISTS(SELECT 1 FROM order_financials f WHERE f.shop_id=NEW.shop_id AND f.order_sn=NEW.order_sn AND f.finance_revision>0)
BEGIN SELECT RAISE(ABORT,'FINANCE_PROJECTION_WRITE_BLOCKED'); END;
CREATE TRIGGER trg_finance_projection_delete_guard BEFORE DELETE ON order_financials
WHEN OLD.finance_revision>0
BEGIN SELECT RAISE(ABORT,'FINANCE_PROJECTION_WRITE_BLOCKED'); END;
CREATE TRIGGER trg_finance_event_immutable_update BEFORE UPDATE ON finance_source_events
BEGIN SELECT RAISE(ABORT,'FINANCE_EVENT_IMMUTABLE'); END;
CREATE TRIGGER trg_finance_event_immutable_delete BEFORE DELETE ON finance_source_events
BEGIN SELECT RAISE(ABORT,'FINANCE_EVENT_IMMUTABLE'); END;

-- Independent source snapshots for buyer payment and pending seller estimate.
-- These are absolute observations, not settlement deltas; never promote to actual.
CREATE TABLE finance_order_observations (
  channel TEXT NOT NULL CHECK(channel IN ('shopee','lazada','tiktok')),
  shop_id TEXT NOT NULL CHECK(length(shop_id) BETWEEN 1 AND 128),
  order_sn TEXT NOT NULL CHECK(length(order_sn) BETWEEN 1 AND 128),
  observation_kind TEXT NOT NULL CHECK(observation_kind IN ('BUYER_PAYMENT','SELLER_ESTIMATE','OPERATING_COST')),
  source_event_id TEXT NOT NULL CHECK(length(source_event_id) BETWEEN 1 AND 200),
  source_digest TEXT NOT NULL CHECK(length(source_digest)=64 AND source_digest NOT GLOB '*[^0-9a-f]*'),
  source_ref TEXT NOT NULL CHECK(length(source_ref) BETWEEN 8 AND 200),
  amount_vnd INTEGER CHECK(amount_vnd IS NULL OR (typeof(amount_vnd)='integer' AND amount_vnd BETWEEN -9007199254740991 AND 9007199254740991)),
  observed_at INTEGER NOT NULL CHECK(typeof(observed_at)='integer' AND observed_at BETWEEN 1 AND 9007199254740991),
  expected_revision INTEGER NOT NULL CHECK(typeof(expected_revision)='integer' AND expected_revision BETWEEN 0 AND 9007199254740990),
  CHECK(observation_kind='SELLER_ESTIMATE' OR amount_vnd IS NULL OR amount_vnd>=0),
  PRIMARY KEY(channel,shop_id,order_sn,observation_kind,source_event_id)
);
CREATE UNIQUE INDEX idx_finance_observation_revision ON finance_order_observations(channel,shop_id,order_sn,observation_kind,expected_revision);
CREATE TRIGGER trg_finance_observation_validate BEFORE INSERT ON finance_order_observations
BEGIN
  SELECT CASE WHEN EXISTS(
    SELECT 1 FROM finance_order_observations e WHERE e.channel=NEW.channel AND e.shop_id=NEW.shop_id AND e.order_sn=NEW.order_sn
      AND e.observation_kind=NEW.observation_kind AND e.source_event_id=NEW.source_event_id
      AND e.source_digest=NEW.source_digest AND e.source_ref=NEW.source_ref AND e.amount_vnd IS NEW.amount_vnd AND e.observed_at=NEW.observed_at
  ) THEN RAISE(IGNORE) END;
  SELECT CASE WHEN EXISTS(
    SELECT 1 FROM finance_order_observations e WHERE e.channel=NEW.channel AND e.shop_id=NEW.shop_id AND e.order_sn=NEW.order_sn
      AND e.observation_kind=NEW.observation_kind AND e.source_event_id=NEW.source_event_id
  ) THEN RAISE(ABORT,'FINANCE_OBSERVATION_CONFLICT') END;
  SELECT CASE WHEN NOT EXISTS(
    SELECT 1 FROM orders o WHERE o.channel=NEW.channel AND o.shop_id=NEW.shop_id AND o.order_sn=NEW.order_sn AND o.currency='VND'
  ) THEN RAISE(ABORT,'FINANCE_ORDER_IDENTITY_MISMATCH') END;
  SELECT CASE WHEN NEW.expected_revision<>COALESCE((
    SELECT MAX(e.expected_revision)+1 FROM finance_order_observations e WHERE e.channel=NEW.channel AND e.shop_id=NEW.shop_id AND e.order_sn=NEW.order_sn AND e.observation_kind=NEW.observation_kind
  ),0) THEN RAISE(ABORT,'FINANCE_STALE_REVISION') END;
  SELECT CASE WHEN EXISTS(
    SELECT 1 FROM finance_order_observations e WHERE e.channel=NEW.channel AND e.shop_id=NEW.shop_id AND e.order_sn=NEW.order_sn AND e.observation_kind=NEW.observation_kind AND e.expected_revision=NEW.expected_revision-1 AND e.observed_at>=NEW.observed_at
  ) THEN RAISE(ABORT,'FINANCE_OBSERVATION_OUT_OF_ORDER') END;
END;
CREATE TRIGGER trg_finance_observation_immutable_update BEFORE UPDATE ON finance_order_observations
BEGIN SELECT RAISE(ABORT,'FINANCE_OBSERVATION_IMMUTABLE'); END;
CREATE TRIGGER trg_finance_observation_immutable_delete BEFORE DELETE ON finance_order_observations
BEGIN SELECT RAISE(ABORT,'FINANCE_OBSERVATION_IMMUTABLE'); END;

-- Cost snapshots bind to the immutable physical fulfillment components, not
-- inventory.cost_price at report time. Upstream must attest the cost evidence.
CREATE TABLE finance_fulfillment_cost_snapshots (
  channel TEXT NOT NULL CHECK(channel IN ('shopee','lazada','tiktok')),
  shop_id TEXT NOT NULL,
  order_sn TEXT NOT NULL,
  reservation_id TEXT NOT NULL UNIQUE REFERENCES inventory_order_reservations(id) ON DELETE RESTRICT,
  fulfillment_event_id TEXT NOT NULL UNIQUE REFERENCES inventory_order_reservation_events(id) ON DELETE RESTRICT,
  source_ref TEXT NOT NULL CHECK(length(source_ref) BETWEEN 8 AND 200),
  source_digest TEXT NOT NULL CHECK(length(source_digest)=64 AND source_digest NOT GLOB '*[^0-9a-f]*'),
  fulfilled_at INTEGER NOT NULL CHECK(typeof(fulfilled_at)='integer' AND fulfilled_at>0),
  total_cost_vnd INTEGER NOT NULL CHECK(typeof(total_cost_vnd)='integer' AND total_cost_vnd BETWEEN 0 AND 9007199254740991),
  components_json TEXT NOT NULL CHECK(length(components_json)<=32768 AND json_valid(components_json) AND json_type(components_json)='array' AND json_array_length(components_json) BETWEEN 1 AND 50),
  PRIMARY KEY(channel,shop_id,order_sn)
);
CREATE TRIGGER trg_finance_cost_snapshot_validate BEFORE INSERT ON finance_fulfillment_cost_snapshots
BEGIN
  SELECT CASE WHEN EXISTS(SELECT 1 FROM finance_fulfillment_cost_snapshots s WHERE
    s.channel=NEW.channel AND s.shop_id=NEW.shop_id AND s.order_sn=NEW.order_sn AND s.reservation_id=NEW.reservation_id
    AND s.fulfillment_event_id=NEW.fulfillment_event_id AND s.source_ref=NEW.source_ref AND s.source_digest=NEW.source_digest
    AND s.fulfilled_at=NEW.fulfilled_at AND s.total_cost_vnd=NEW.total_cost_vnd AND s.components_json=NEW.components_json
  ) THEN RAISE(IGNORE) END;
  SELECT CASE WHEN EXISTS(SELECT 1 FROM finance_fulfillment_cost_snapshots s WHERE
    (s.channel=NEW.channel AND s.shop_id=NEW.shop_id AND s.order_sn=NEW.order_sn)
    OR s.reservation_id=NEW.reservation_id OR s.fulfillment_event_id=NEW.fulfillment_event_id
  ) THEN RAISE(ABORT,'FINANCE_COST_CONFLICT') END;
  SELECT CASE WHEN NOT EXISTS(
    SELECT 1 FROM inventory_order_reservations r
    JOIN orders o ON o.id=r.order_id AND o.channel=r.channel AND o.shop_id=r.shop_id AND o.order_sn=r.order_sn AND o.currency='VND'
    JOIN inventory_order_reservation_events e ON e.reservation_id=r.id AND e.event_type='FULFILL'
    WHERE r.id=NEW.reservation_id AND r.channel=NEW.channel AND r.shop_id=NEW.shop_id AND r.order_sn=NEW.order_sn
      AND r.state='FULFILLED' AND e.id=NEW.fulfillment_event_id AND e.created_at=NEW.fulfilled_at
  ) THEN RAISE(ABORT,'FINANCE_FULFILLMENT_REQUIRED') END;
  SELECT CASE WHEN json_array_length(NEW.components_json)<>(SELECT COUNT(*) FROM inventory_order_reservation_components c WHERE c.reservation_id=NEW.reservation_id)
    OR (SELECT COUNT(DISTINCT json_extract(j.value,'$.masterSku')) FROM json_each(NEW.components_json) j)<>json_array_length(NEW.components_json)
    OR EXISTS(
      SELECT 1 FROM json_each(NEW.components_json) j
      WHERE j.type<>'object' OR json_type(j.value,'$.masterSku') IS NOT 'text'
        OR json_type(j.value,'$.quantity') IS NOT 'integer' OR json_extract(j.value,'$.quantity') NOT BETWEEN 1 AND 9007199254740991
        OR json_type(j.value,'$.unitCostVnd') IS NOT 'integer' OR json_extract(j.value,'$.unitCostVnd') NOT BETWEEN 0 AND 9007199254740991
        OR json_type(j.value,'$.costEffectiveAt') IS NOT 'integer' OR json_extract(j.value,'$.costEffectiveAt') NOT BETWEEN 1 AND NEW.fulfilled_at
        OR json_type(j.value,'$.costRef') IS NOT 'text' OR length(json_extract(j.value,'$.costRef')) NOT BETWEEN 8 AND 200
        OR json_extract(j.value,'$.quantity')*json_extract(j.value,'$.unitCostVnd')>9007199254740991
        OR NOT EXISTS(SELECT 1 FROM inventory_order_reservation_components c
          JOIN stock_movements_ledger l ON l.id='pool-event:'||NEW.fulfillment_event_id||':'||hex(c.master_sku)
          WHERE c.reservation_id=NEW.reservation_id AND c.master_sku=json_extract(j.value,'$.masterSku')
          AND c.quantity=json_extract(j.value,'$.quantity') AND l.sku=c.master_sku AND l.shop_id=NEW.shop_id
          AND l.order_sn=NEW.order_sn AND l.batch_id=NEW.reservation_id AND l.movement_type='FULFILL_DEDUCT'
          AND l.delta_physical=-c.quantity AND l.delta_reserved=-c.quantity AND l.created_at=NEW.fulfilled_at)
    ) THEN RAISE(ABORT,'FINANCE_COST_COMPONENT_MISMATCH') END;
  SELECT CASE WHEN NEW.total_cost_vnd IS NOT (
    SELECT SUM(json_extract(j.value,'$.quantity')*json_extract(j.value,'$.unitCostVnd')) FROM json_each(NEW.components_json) j
  ) THEN RAISE(ABORT,'FINANCE_COST_TOTAL_MISMATCH') END;
END;
CREATE TRIGGER trg_finance_cost_snapshot_immutable_update BEFORE UPDATE ON finance_fulfillment_cost_snapshots
BEGIN SELECT RAISE(ABORT,'FINANCE_COST_IMMUTABLE'); END;
CREATE TRIGGER trg_finance_cost_snapshot_immutable_delete BEFORE DELETE ON finance_fulfillment_cost_snapshots
BEGIN SELECT RAISE(ABORT,'FINANCE_COST_IMMUTABLE'); END;
