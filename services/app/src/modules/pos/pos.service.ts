/**
 * Point of Sale (POS) Counter Retail Checkout Service (Rule 24, Rule 28)
 * Manages store counter orders and real-time inventory deductions.
 */

import { InventoryService } from '../inventory/inventory.service.ts';

export interface PosCheckoutInput {
  readonly tenantId?: string;
  readonly cashierId?: string;
  readonly customerName?: string;
  readonly customerPhone?: string;
  readonly paymentMethod?: 'CASH' | 'BANK_TRANSFER' | 'QR_CODE';
  readonly items: ReadonlyArray<{
    readonly sku: string;
    readonly quantity: number;
    readonly price: number;
  }>;
}

export interface PosCheckoutReceipt {
  readonly success: boolean;
  readonly posCode: string;
  readonly totalAmount: number;
  readonly paymentMethod: string;
  readonly itemsCount: number;
  readonly createdAtEpochMs: number;
}

export class PosService {
  private readonly inventoryService: InventoryService;

  constructor(inventoryService?: InventoryService) {
    this.inventoryService = inventoryService ?? new InventoryService();
  }

  /**
   * Executes POS retail checkout with immediate inventory deduction
   */
  async checkout(db: D1Database, input: PosCheckoutInput): Promise<PosCheckoutReceipt> {
    if (!input.items || input.items.length === 0) {
      throw new Error('EMPTY_CART: POS checkout requires at least 1 item.');
    }

    const now = Date.now();
    const posCode = `POS_${now.toString(36).toUpperCase()}`;
    const id = `pos_${posCode}`;

    let totalAmount = 0;
    for (const item of input.items) {
      totalAmount += item.price * item.quantity;
    }

    // 1. Deduct Master SKU inventory in D1
    for (const item of input.items) {
      const existing = await db.prepare('SELECT stock_quantity FROM inventory WHERE sku = ? LIMIT 1')
        .bind(item.sku)
        .first<{ stock_quantity: number }>();

      if (existing) {
        const newStock = Math.max(0, existing.stock_quantity - item.quantity);
        await this.inventoryService.updateMasterStockWithDiffCheck(db, {
          sku: item.sku,
          newStockQuantity: newStock,
        });
      }
    }

    // 2. Persist pos_orders record in D1
    const effectiveCashier = input.cashierId ?? 'cashier_web_01';
    const effectivePayment = input.paymentMethod ?? 'CASH';
    const effectiveTenant = input.tenantId ?? 'tenant_omihub_default';

    const orderStmt = db.prepare(`
      INSERT INTO pos_orders (
        id, tenant_id, pos_code, cashier_id, customer_name, customer_phone,
        total_amount, payment_method, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'COMPLETED', ?);
    `).bind(
      id,
      effectiveTenant,
      posCode,
      effectiveCashier,
      input.customerName ?? 'Khách Lẻ',
      input.customerPhone ?? null,
      totalAmount,
      effectivePayment,
      now
    );

    // 3. Record audit log
    const auditStmt = db.prepare(`
      INSERT INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
      VALUES (?, ?, 'POS_CHECKOUT_COMPLETED', 'POS_ORDER', ?, ?, ?);
    `).bind(
      `aud_pos_${posCode}`,
      effectiveCashier,
      posCode,
      `Total: ${totalAmount} VND via ${effectivePayment}`,
      now
    );

    await db.batch([orderStmt, auditStmt]);

    return {
      success: true,
      posCode,
      totalAmount,
      paymentMethod: input.paymentMethod,
      itemsCount: input.items.length,
      createdAtEpochMs: now,
    };
  }
}
