-- 0018: Pool runtime activation gate, immutable activation audit ledger, and runtime revision state.
-- Additive only; never modifies deployed 0016_inventory_order_reservations.sql triggers or tables.

CREATE TABLE IF NOT EXISTS inventory_pool_activation_scope (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  activation_id TEXT NOT NULL CHECK(length(activation_id) BETWEEN 1 AND 256)
);

CREATE TABLE IF NOT EXISTS inventory_pool_runtime_activations (
  id TEXT PRIMARY KEY NOT NULL,
  operation_id TEXT NOT NULL UNIQUE,
  readiness_digest TEXT NOT NULL CHECK(length(readiness_digest)=64),
  expected_revision INTEGER NOT NULL CHECK(typeof(expected_revision)='integer' AND expected_revision>=0),
  policy_json TEXT NOT NULL CHECK(json_valid(policy_json)),
  approved_by TEXT NOT NULL CHECK(length(approved_by) BETWEEN 1 AND 256),
  approval_ref TEXT NOT NULL CHECK(length(approval_ref) BETWEEN 1 AND 256),
  activated_at INTEGER NOT NULL CHECK(typeof(activated_at)='integer' AND activated_at>0)
);

CREATE TRIGGER IF NOT EXISTS trg_pool_activation_audit_immutable_update
BEFORE UPDATE ON inventory_pool_runtime_activations
BEGIN
  SELECT RAISE(ABORT, 'POOL_ACTIVATION_AUDIT_IMMUTABLE');
END;

CREATE TRIGGER IF NOT EXISTS trg_pool_activation_audit_immutable_delete
BEFORE DELETE ON inventory_pool_runtime_activations
BEGIN
  SELECT RAISE(ABORT, 'POOL_ACTIVATION_AUDIT_IMMUTABLE');
END;

CREATE TABLE IF NOT EXISTS inventory_pool_runtime_state (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  revision INTEGER NOT NULL CHECK(typeof(revision)='integer' AND revision>=0),
  last_activation_id TEXT REFERENCES inventory_pool_runtime_activations(id) ON DELETE RESTRICT,
  updated_at INTEGER NOT NULL CHECK(typeof(updated_at)='integer' AND updated_at>=0)
);

INSERT OR IGNORE INTO inventory_pool_runtime_state(singleton, revision, last_activation_id, updated_at)
VALUES (1, 0, NULL, 0);

CREATE TRIGGER IF NOT EXISTS trg_pool_guard_runtime_state_delete
BEFORE DELETE ON inventory_pool_runtime_state
BEGIN
  SELECT RAISE(ABORT, 'POOL_RUNTIME_RECONCILIATION_REQUIRED');
END;

CREATE TRIGGER IF NOT EXISTS trg_pool_guard_runtime_insert
BEFORE INSERT ON inventory_pool_runtime
WHEN NEW.enabled=1
BEGIN
  SELECT RAISE(ABORT, 'POOL_ACTIVATION_GATE_REQUIRED');
END;

CREATE TRIGGER IF NOT EXISTS trg_pool_guard_runtime_enable
BEFORE UPDATE OF enabled ON inventory_pool_runtime
WHEN OLD.enabled=0 AND NEW.enabled=1
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1
    FROM inventory_pool_activation_scope sc
    JOIN inventory_pool_runtime_activations act ON act.id = sc.activation_id
    WHERE sc.singleton = 1
      AND act.expected_revision = COALESCE((SELECT revision FROM inventory_pool_runtime_state WHERE singleton = 1), 0)
  ) THEN RAISE(ABORT, 'POOL_ACTIVATION_GATE_REQUIRED') END;

  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM inventory_pool_write_scope
  ) THEN RAISE(ABORT, 'STALE_WRITE_SCOPE') END;

  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM inventory
    WHERE typeof(stock_quantity) <> 'integer'
       OR typeof(reserved_quantity) <> 'integer'
       OR stock_quantity NOT BETWEEN 0 AND 9007199254740991
       OR reserved_quantity NOT BETWEEN 0 AND stock_quantity
  ) THEN RAISE(ABORT, 'INVALID_CANONICAL_BALANCE') END;

  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM inventory i
    WHERE COALESCE((SELECT SUM(b.quantity) FROM inventory_pool_draft_balances b WHERE b.master_sku = i.sku), 0)
          > (i.stock_quantity - i.reserved_quantity)
  ) THEN RAISE(ABORT, 'POOL_OVER_ALLOCATED') END;

  SELECT CASE WHEN EXISTS (
    SELECT 1
    FROM orders o
    JOIN stock_movements_ledger l
      ON l.shop_id = o.shop_id AND l.order_sn = o.order_sn AND l.order_sn IS NOT NULL
    LEFT JOIN inventory_order_reservations r ON r.order_id = o.id
    WHERE o.status IN ('READY_TO_SHIP', 'PROCESSED')
      AND o.warehouse_status IN ('CHO_XAC_NHAN', 'CHO_IN_DON', 'CHO_DONG_GOI')
      AND l.movement_type = 'RESERVE'
      AND r.id IS NULL
  ) THEN RAISE(ABORT, 'LEGACY_OPEN_RESERVED_ORDERS_PRESENT') END;

  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM inventory i
    WHERE i.reserved_quantity > COALESCE((
      SELECT SUM(c.quantity)
      FROM inventory_order_reservation_components c
      JOIN inventory_order_reservations r ON r.id = c.reservation_id
      WHERE c.master_sku = i.sku AND r.state = 'RESERVED'
    ), 0)
  ) THEN RAISE(ABORT, 'LEGACY_RESERVED_UNITS_UNRECONCILED') END;

  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM shops s
    WHERE COALESCE(UPPER(TRIM(s.auth_status)), 'ACTIVE') NOT IN ('DISCONNECTED', 'DISABLED', 'ARCHIVED', 'DELETED')
  ) THEN RAISE(ABORT, 'NO_OPERATIONAL_SHOPS') END;

  SELECT CASE WHEN EXISTS (
    SELECT 1
    FROM shops s
    JOIN inventory_shop_pool_drafts d ON d.channel = s.channel AND d.shop_id = s.shop_id
    LEFT JOIN inventory_pools p ON p.id = d.pool_id
    WHERE COALESCE(UPPER(TRIM(s.auth_status)), 'ACTIVE') NOT IN ('DISCONNECTED', 'DISABLED', 'ARCHIVED', 'DELETED')
      AND (
        (d.pool_id IS NOT NULL AND (p.id IS NULL OR p.archived_at IS NOT NULL))
        OR (
          d.pool_id IS NULL
          AND json_extract(
            (SELECT act.policy_json
             FROM inventory_pool_activation_scope sc
             JOIN inventory_pool_runtime_activations act ON act.id = sc.activation_id
             WHERE sc.singleton = 1),
            '$.allowSharedResidual'
          ) IS 0
        )
      )
  ) THEN RAISE(ABORT, 'INVALID_SHOP_POOL_ASSIGNMENT') END;

  SELECT CASE WHEN EXISTS (
    SELECT 1
    FROM shops s
    LEFT JOIN inventory_shop_pool_drafts d ON d.channel = s.channel AND d.shop_id = s.shop_id
    WHERE COALESCE(UPPER(TRIM(s.auth_status)), 'ACTIVE') NOT IN ('DISCONNECTED', 'DISABLED', 'ARCHIVED', 'DELETED')
      AND d.channel IS NULL
      AND NOT (
        json_extract(
          (SELECT act.policy_json
           FROM inventory_pool_activation_scope sc
           JOIN inventory_pool_runtime_activations act ON act.id = sc.activation_id
           WHERE sc.singleton = 1),
          '$.allowSharedResidual'
        ) = 1
        AND EXISTS (
          SELECT 1 FROM json_each(
            COALESCE(
              json_extract(
                (SELECT act.policy_json
                 FROM inventory_pool_activation_scope sc
                 JOIN inventory_pool_runtime_activations act ON act.id = sc.activation_id
                 WHERE sc.singleton = 1),
                '$.sharedResidualApprovedShops'
              ),
              '[]'
            )
          ) j
          WHERE json_extract(j.value, '$.channel') = s.channel
            AND json_extract(j.value, '$.shopId') = s.shop_id
        )
      )
  ) THEN RAISE(ABORT, 'UNASSIGNED_OPERATIONAL_SHOPS') END;

  SELECT CASE WHEN EXISTS (
    SELECT 1
    FROM inventory_active_recipe_versions a
    LEFT JOIN inventory_variant_recipe_versions r
      ON r.id = a.recipe_version_id
     AND r.channel = a.channel AND r.shop_id = a.shop_id
     AND r.item_id = a.item_id AND r.variant_id = a.variant_id
    WHERE r.id IS NULL
       OR NOT EXISTS (SELECT 1 FROM inventory_variant_recipe_components c WHERE c.recipe_version_id = r.id)
       OR EXISTS (
         SELECT 1 FROM inventory_variant_recipe_components c
         LEFT JOIN inventory i ON i.sku = c.master_sku
         WHERE c.recipe_version_id = r.id AND i.sku IS NULL
       )
  ) THEN RAISE(ABORT, 'INVALID_ACTIVE_RECIPE_COMPONENTS') END;

  SELECT CASE WHEN EXISTS (
    SELECT 1
    FROM orders o
    JOIN order_items oi ON oi.order_id = o.id
    LEFT JOIN inventory_active_recipe_versions a
      ON a.channel = o.channel AND a.shop_id = o.shop_id
     AND a.item_id = oi.marketplace_item_id AND a.variant_id = oi.marketplace_variant_id
    WHERE o.status IN ('READY_TO_SHIP', 'PROCESSED')
      AND o.warehouse_status IN ('CHO_XAC_NHAN', 'CHO_IN_DON', 'CHO_DONG_GOI')
      AND (
        COALESCE(length(oi.marketplace_item_id), 0) = 0
        OR COALESCE(length(oi.marketplace_variant_id), 0) = 0
        OR a.recipe_version_id IS NULL
      )
  ) THEN RAISE(ABORT, 'UNMAPPED_OPERATIONAL_ORDER_VARIANTS') END;

  SELECT CASE WHEN EXISTS (
    SELECT 1
    FROM inventory_catalog_variants c
    JOIN shops s ON s.channel = c.channel AND s.shop_id = c.shop_id
    LEFT JOIN inventory_active_recipe_versions a
      ON a.channel = c.channel AND a.shop_id = c.shop_id
     AND a.item_id = c.item_id AND a.variant_id = c.variant_id
    WHERE c.retired_at IS NULL
      AND COALESCE(UPPER(TRIM(s.auth_status)), 'ACTIVE') NOT IN ('DISCONNECTED', 'DISABLED', 'ARCHIVED', 'DELETED')
      AND a.recipe_version_id IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM json_each(
          COALESCE(
            json_extract(
              (SELECT act.policy_json
               FROM inventory_pool_activation_scope sc
               JOIN inventory_pool_runtime_activations act ON act.id = sc.activation_id
               WHERE sc.singleton = 1),
              '$.intentionallyDisabledVariants'
            ),
            '[]'
          )
        ) j
        WHERE json_extract(j.value, '$.channel') = c.channel
          AND json_extract(j.value, '$.shopId') = c.shop_id
          AND json_extract(j.value, '$.itemId') = c.item_id
          AND json_extract(j.value, '$.variantId') = c.variant_id
      )
  ) THEN RAISE(ABORT, 'UNMAPPED_SELLABLE_CATALOG_VARIANTS') END;

  SELECT CASE WHEN EXISTS (
    SELECT 1
    FROM (
      SELECT LOWER(TRIM(sku)) AS norm_key
      FROM inventory
      GROUP BY LOWER(TRIM(sku))
      HAVING COUNT(DISTINCT sku) >= 2
    ) g
    WHERE NOT EXISTS (
      SELECT 1 FROM json_each(
        COALESCE(
          json_extract(
            (SELECT act.policy_json
             FROM inventory_pool_activation_scope sc
             JOIN inventory_pool_runtime_activations act ON act.id = sc.activation_id
             WHERE sc.singleton = 1),
            '$.acknowledgedCaseCollisionKeys'
          ),
          '[]'
        )
      ) j
      WHERE LOWER(TRIM(CAST(j.value AS TEXT))) = g.norm_key
    )
  ) THEN RAISE(ABORT, 'SKU_CASE_COLLISION_UNRESOLVED') END;
END;
