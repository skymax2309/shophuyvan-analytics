/**
 * Point of Sale (POS) Counter Retail Checkout Service (Rule 24, Rule 28)
 * Manages store counter orders and real-time inventory deductions.
 */

import { InventoryService } from '../inventory/inventory.service.ts';
import { InventoryLedgerService } from '../inventory/inventory-ledger.service.ts';

async function hasCanonicalStockLedger(db: D1Database): Promise<boolean> {
  if (!db || typeof db.prepare !== 'function') return false;
  try {
    const probe = db.prepare('SELECT 1') as any;
    if (!probe || typeof probe.first !== 'function') return false;
    const row = await db
      .prepare("SELECT COUNT(*) as cnt FROM sqlite_master WHERE type = 'table' AND name = 'stock_movements_ledger'")
      .first<{ cnt?: number }>();
    return Number(row?.cnt ?? 0) === 1;
  } catch (err) {
    const msg = String((err as any)?.message ?? err ?? '');
    if (/no such table/i.test(msg)) return false;
    throw err;
  }
}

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
  private readonly inventoryService: InventoryService;
  private readonly ledgerService: InventoryLedgerService;

  constructor(inventoryService?: InventoryService, ledgerService?: InventoryLedgerService) {
    this.inventoryService = inventoryService ?? new InventoryService();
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

    // 1. Deduct Master SKU inventory in D1
    let resolvedPoolId: string | null | undefined = input.poolId;
    let replayed = false;
    if (await hasCanonicalStockLedger(db)) {
      const deduction = await this.ledgerService.deductPosCartAtomic(db, {
        posCode,
        poolId: input.poolId,
        operatorId: effectiveCashier,
        items: input.items.map((item) => ({ sku: item.sku, quantity: item.quantity })),
        note: `POS checkout ${posCode} (${effectivePayment})`,
      });
      resolvedPoolId = deduction.poolId;
      replayed = deduction.replayed;
    } else {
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
    }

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
