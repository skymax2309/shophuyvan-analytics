import { loadInventoryDefaultsPolicy } from './inventory-defaults.config.ts';

export interface RopWarningItem {
  readonly sku: string;
  readonly productName: string;
  readonly availableStock: number;
  readonly minStockAlert: number;
  readonly ropThreshold: number;
  readonly dailySalesVelocity: number;
  readonly leadTimeDays: number;
  readonly safetyBuffer: number;
  readonly suggestedPoQuantity: number;
}

type InventoryLedgerErrorFactory = (
  code: string,
  httpStatus: 400 | 403 | 404 | 409 | 500 | 503,
  message: string
) => Error;

export async function readStockAlerts(
  db: D1Database,
  input: { after?: string; limit?: number },
  createError: InventoryLedgerErrorFactory
) {
  const after = input.after ?? '';
  const limit = input.limit ?? 50;
  if (typeof after !== 'string' || after.length > 256 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw createError('INVALID_STOCK_ALERT_PAGE', 400, 'Invalid cursor or page size.');
  }

  const rows = (await db.prepare(`
    SELECT i.sku,i.product_name,i.stock_quantity,i.reserved_quantity,i.min_stock_alert,p.status
    FROM inventory i LEFT JOIN inventory_products p ON p.sku=i.sku
    WHERE i.sku>? ORDER BY i.sku LIMIT ?
  `).bind(after, limit + 1).all<{
    sku: string;
    product_name: string;
    stock_quantity: number;
    reserved_quantity: number;
    min_stock_alert: number;
    status: string | null;
  }>()).results ?? [];

  const page = rows.slice(0, limit);
  const items = page.filter((row) => row.status !== 'HIDDEN').flatMap((row) => {
    const physical = row.stock_quantity;
    const reserved = row.reserved_quantity;
    const threshold = row.min_stock_alert;
    const valid = Number.isSafeInteger(physical) && Number.isSafeInteger(reserved) &&
      Number.isSafeInteger(threshold) && physical >= 0 && reserved >= 0 &&
      reserved <= physical && threshold >= 0;
    const available = valid ? physical - reserved : null;
    const state = !valid ? 'RECONCILIATION_REQUIRED' :
      available === 0 ? 'OUT_OF_STOCK' :
      threshold > 0 && available! <= threshold ? 'LOW_STOCK' : null;
    return state ? [{
      masterSku: row.sku,
      productName: row.product_name,
      physical,
      reserved,
      available,
      threshold,
      state,
    }] : [];
  });

  return {
    scope: 'TOTAL' as const,
    items,
    scanned: page.length,
    nextCursor: rows.length > limit ? page[page.length - 1].sku : null,
  };
}

export async function readRopWarnings(db: D1Database): Promise<ReadonlyArray<RopWarningItem>> {
  const { policy: defaultPolicy } = await loadInventoryDefaultsPolicy(db);
  const rows = (await db.prepare(`
    SELECT
      i.sku,
      i.product_name,
      (i.stock_quantity - i.reserved_quantity) as available_stock,
      i.min_stock_alert,
      COALESCE(i.daily_sales_velocity, 0) as daily_sales_velocity,
      COALESCE(p.lead_time_days, ?) as lead_time_days,
      COALESCE(p.safety_buffer, ?) as safety_buffer
    FROM inventory i
    LEFT JOIN inventory_products p ON p.sku = i.sku
    WHERE (i.stock_quantity - i.reserved_quantity) <= i.min_stock_alert
       OR (i.stock_quantity - i.reserved_quantity) <= (COALESCE(i.daily_sales_velocity, 0) * COALESCE(p.lead_time_days, ?) + COALESCE(p.safety_buffer, ?))
    ORDER BY available_stock ASC
  `).bind(
    defaultPolicy.leadTimeDays,
    defaultPolicy.safetyBuffer,
    defaultPolicy.leadTimeDays,
    defaultPolicy.safetyBuffer
  ).all<any>()).results ?? [];

  return rows.map((row) => {
    const available = Number(row.available_stock || 0);
    const velocity = Number(row.daily_sales_velocity || 0);
    const leadTime = Number(row.lead_time_days || defaultPolicy.leadTimeDays);
    const safety = Number(row.safety_buffer ?? defaultPolicy.safetyBuffer);
    const ropThreshold = Math.round(velocity * leadTime + safety);
    const minAlertVal = Number(row.min_stock_alert ?? defaultPolicy.minStockAlert);
    const targetBuffer = Math.max(30 * velocity, minAlertVal * 2);
    return {
      sku: row.sku,
      productName: row.product_name,
      availableStock: available,
      minStockAlert: minAlertVal,
      ropThreshold,
      dailySalesVelocity: velocity,
      leadTimeDays: leadTime,
      safetyBuffer: safety,
      suggestedPoQuantity: Math.max(0, Math.round(targetBuffer - available)),
    };
  });
}
