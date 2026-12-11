/**
 * Point of Sale (POS) Counter Retail Checkout Service (Rule 24, Rule 28)
 * Manages store counter orders and real-time inventory deductions.
 */

import { InventoryLedgerService } from '../inventory/inventory-ledger.service.ts';

export interface PosCheckoutInput {
  readonly tenantId?: string;
  readonly cashierId?: string;
  readonly customerName?: string;
  readonly customerPhone?: string;
  readonly paymentMethod?: 'CASH' | 'BANK_TRANSFER' | 'QR_CODE';
  readonly poolId?: string | null;
  readonly posCode?: string;
  readonly items: ReadonlyArray<{
    readonly sku: string;
    readonly quantity: number;
    readonly price: number;
  }>;
}

export interface PosCheckoutReceipt {
  readonly success: boolean;
  readonly posCode: string;
  readonly poolId?: string | null;
  readonly totalAmount: number;
  readonly paymentMethod: string;
  readonly itemsCount: number;
  readonly createdAtEpochMs: number;
  readonly replayed?: boolean;
}

export class PosService {
  private readonly ledgerService: InventoryLedgerService;

  constructor(ledgerService?: InventoryLedgerService) {
    this.ledgerService = ledgerService ?? new InventoryLedgerService();
  }

  /**
   * Executes POS retail checkout with immediate atomic inventory deduction.
   * When canonical ledger (Migration 0009+) is present, deducts through InventoryLedgerService
   * respecting target poolId and inventory_pool_runtime write scope.
   */
  async checkout(db: D1Database, input: PosCheckoutInput): Promise<PosCheckoutReceipt> {
    if (!input.items || input.items.length === 0) {
      throw new Error('EMPTY_CART: POS checkout requires at least 1 item.');
    }

    const now = Date.now();
    const posCode =
      typeof input.posCode === 'string' && input.posCode.trim()
        ? input.posCode.trim()
        : `POS_${now.toString(36).toUpperCase()}_${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
    const id = `pos_${posCode}`;

    let totalAmount = 0;
    for (const item of input.items) {
      totalAmount += item.price * item.quantity;
    }

    const effectiveCashier = input.cashierId ?? 'cashier_web_01';
    const effectivePayment = input.paymentMethod ?? 'CASH';
    const effectiveTenant = input.tenantId ?? 'tenant_omihub_default';

    // POS writes are Ledger-only. Missing migrations/ledger must fail closed; no direct inventory fallback.
    const deduction = await this.ledgerService.deductPosCartAtomic(db, {
      posCode,
      poolId: input.poolId,
      operatorId: effectiveCashier,
      items: input.items.map((item) => ({ sku: item.sku, quantity: item.quantity })),
      note: `POS checkout ${posCode} (${effectivePayment})`,
    });
    const resolvedPoolId: string | null = deduction.poolId;
    const replayed = deduction.replayed;

    if (!replayed) {
      // 2. Persist pos_orders record in D1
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
        `Total: ${totalAmount} VND via ${effectivePayment}${resolvedPoolId ? ` [pool:${resolvedPoolId}]` : ''}`,
        now
      );

      await db.batch([orderStmt, auditStmt]);
    }

    return {
      success: true,
      posCode,
      ...(resolvedPoolId !== undefined ? { poolId: resolvedPoolId } : {}),
      totalAmount,
      paymentMethod: effectivePayment,
      itemsCount: input.items.length,
      createdAtEpochMs: now,
      ...(replayed ? { replayed: true } : {}),
    };
  }
}
