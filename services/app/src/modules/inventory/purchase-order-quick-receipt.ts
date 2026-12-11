export interface QuickPoReceiptParams {
  readonly poId: string;
  readonly supplierName?: string;
  readonly operatorId: string;
  readonly poolId?: string | null;
  readonly receiptId?: string;
  readonly items: ReadonlyArray<{
    readonly sku: string;
    readonly receivedQuantity?: number;
    readonly quantity?: number;
    readonly unitCost?: number;
  }>;
}

export interface QuickPoReceiptResult {
  readonly success: boolean;
  readonly poId: string;
  readonly poolId?: string | null;
  readonly receivedItemsCount: number;
}

interface QuickPoReceiptDependencies {
  readonly createError: (
    code: string,
    httpStatus: 400 | 403 | 404 | 409 | 500 | 503,
    message: string
  ) => Error;
  readonly normalizeTargetPoolId: (value: unknown) => string | null | undefined;
  readonly parseFiniteInteger: (value: unknown) => number | null;
  readonly parseFiniteNumber: (value: unknown) => number | null;
  readonly assertMigration0009Ready: (db: D1Database) => Promise<void>;
  readonly receivePurchaseOrder: (
    db: D1Database,
    params: {
      poId: string;
      operatorId: string;
      poolId?: string | null;
      receiptId?: string;
      items: ReadonlyArray<{ sku: string; receivedQuantity: number }>;
    }
  ) => Promise<QuickPoReceiptResult>;
}

/**
 * Quick receipt input normalization and PO creation.
 * Stock and Ledger writes remain exclusively inside InventoryLedgerService.receivePurchaseOrder().
 */
export async function executeQuickPoReceipt(
  db: D1Database,
  params: QuickPoReceiptParams,
  dependencies: QuickPoReceiptDependencies
): Promise<QuickPoReceiptResult> {
  const cleanPoId = typeof params?.poId === 'string' ? params.poId.trim() : '';
  if (!cleanPoId) {
    throw dependencies.createError('INVALID_INPUT', 400, 'poId is required.');
  }
  if (!Array.isArray(params?.items) || params.items.length === 0) {
    throw dependencies.createError('INVALID_INPUT', 400, 'At least one purchase order item is required.');
  }

  const targetPoolId = dependencies.normalizeTargetPoolId(params.poolId);
  await dependencies.assertMigration0009Ready(db);

  const normalizedItems: Array<{ sku: string; receivedQuantity: number; unitCost: number }> = [];
  for (const item of params.items) {
    const sku = typeof item?.sku === 'string' ? item.sku.trim() : '';
    const qty = dependencies.parseFiniteInteger(item?.receivedQuantity ?? item?.quantity);
    const unitCost = item?.unitCost === undefined ? 0 : dependencies.parseFiniteNumber(item.unitCost);
    if (!sku || qty === null || qty <= 0 || unitCost === null || unitCost < 0) {
      throw dependencies.createError(
        'INVALID_INPUT',
        400,
        'Each PO receipt item requires a valid sku, positive integer receivedQuantity, and non-negative unitCost.'
      );
    }
    const exists = await db.prepare('SELECT sku FROM inventory WHERE sku = ? LIMIT 1').bind(sku).first<{ sku: string }>();
    if (!exists) {
      throw dependencies.createError('SKU_NOT_FOUND', 404, `SKU ${sku} not found.`);
    }
    normalizedItems.push({ sku, receivedQuantity: qty, unitCost });
  }

  let resolvedPo = await db
    .prepare('SELECT id FROM purchase_orders WHERE id = ? OR po_code = ? LIMIT 1')
    .bind(cleanPoId, cleanPoId)
    .first<{ id: string }>();

  if (!resolvedPo) {
    const now = Date.now();
    const supplierName =
      typeof params.supplierName === 'string' && params.supplierName.trim()
        ? params.supplierName.trim()
        : 'Quick PO Receipt';
    const totalCost = normalizedItems.reduce((sum, item) => sum + item.receivedQuantity * item.unitCost, 0);
    const poStmt = db
      .prepare(`
        INSERT OR IGNORE INTO purchase_orders (id, po_code, supplier_name, total_cost, status, expected_delivery_at, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'ORDERED', NULL, ?, ?);
      `)
      .bind(cleanPoId, cleanPoId, supplierName, totalCost, now, now);
    const itemStmts = normalizedItems.map((item, idx) =>
      db
        .prepare(`
          INSERT OR IGNORE INTO purchase_order_items (id, po_id, sku, quantity, unit_cost, received_quantity, created_at)
          VALUES (?, ?, ?, ?, ?, 0, ?);
        `)
        .bind(`poi_${cleanPoId}_${idx}_${item.sku}`, cleanPoId, item.sku, item.receivedQuantity, item.unitCost, now)
    );
    await db.batch([poStmt, ...itemStmts]);
    resolvedPo = { id: cleanPoId };
  }

  return dependencies.receivePurchaseOrder(db, {
    poId: resolvedPo.id,
    operatorId: params.operatorId,
    poolId: targetPoolId,
    receiptId: params.receiptId,
    items: normalizedItems.map(({ sku, receivedQuantity }) => ({ sku, receivedQuantity })),
  });
}
