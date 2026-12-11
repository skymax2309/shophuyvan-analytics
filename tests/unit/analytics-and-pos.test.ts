import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { AnalyticsService } from '../../services/app/src/modules/analytics/analytics.service.ts';
import { PosService } from '../../services/app/src/modules/pos/pos.service.ts';
import { PackingProofService } from '../../services/app/src/modules/packing/packing-proof.service.ts';

describe('Phase 6 Unit: Analytics Cache, POS Checkout & Packing Video', () => {
  it('should generate deterministic Edge cache keys for dashboard metrics', () => {
    const analytics = new AnalyticsService(60);
    assert.equal(analytics.buildCacheKey('all'), 'https://omihub.cache.edge/api/v1/dashboard/stats/all');
    assert.equal(analytics.buildCacheKey('shop_01'), 'https://omihub.cache.edge/api/v1/dashboard/stats/shop_01');
  });

  it('should generate deterministic R2 video storage keys', () => {
    const packing = new PackingProofService();
    const epoch = 1732000000000;
    const key = packing.buildVideoKey('shop_01', 'SN-0001', 'SPXVN0123456789', epoch);
    assert.equal(key, `videos/shop_01/2024-11-19/SN-0001_SPXVN0123456789_${epoch}.webm`);
    assert.equal(packing.buildVideoKey('shop_01', 'SN-0001', 'SPXVN0123456789', epoch), key, 'same inputs => same key');
    assert.match(packing.buildVideoKey('a/../b', 'x y', 'z?', epoch, 'mp4'), /^videos\/a____b\/2024-11-19\/x_y_z__1732000000000\.mp4$/, 'path characters are sanitised');
  });

  it('should calculate POS checkout total and generate atomic D1 statements', async () => {
    let ledgerInput: any = null;
    const ledgerStub = {
      async deductPosCartAtomic(_db: any, input: any) {
        ledgerInput = input;
        return { posCode: input.posCode, poolId: input.poolId ?? null, replayed: false, deductedCount: input.items.length };
      },
    };
    const posService = new PosService(ledgerStub as any);

    let executedBatch: any[] = [];
    const mockDb = {
      prepare(sql: string) {
        return {
          bind(...args: any[]) {
            return {
              sql,
              args,
              async first() {
                return { stock_quantity: 20 };
              },
              async run() {
                return {};
              },
            };
          },
        };
      },
      async batch(statements: any[]) {
        executedBatch = statements;
        return [];
      },
    } as any;

    const receipt = await posService.checkout(mockDb, {
      tenantId: 'tenant_default',
      cashierId: 'cashier_01',
      customerName: 'Nguyen Thi Mai',
      paymentMethod: 'QR_CODE',
      items: [
        { sku: 'NOI_COM_CUCKOO', quantity: 1, price: 1200000 },
        { sku: 'CHAO_TEFAL', quantity: 2, price: 350000 },
      ],
    });

    assert.equal(receipt.success, true);
    assert.equal(ledgerInput.items.length, 2, 'POS stock deduction must go through canonical ledger');
    assert.equal(receipt.totalAmount, 1900000); // 1.2M + 700k
    assert.equal(receipt.paymentMethod, 'QR_CODE');
    assert.equal(receipt.itemsCount, 2);
    assert.ok(receipt.posCode.startsWith('POS_'));

    // Verify D1 batch execution: 1 pos_orders insert + 1 audit_logs insert = 2 statements
    assert.equal(executedBatch.length, 2);
    assert.ok(executedBatch[0].sql.includes('INSERT INTO pos_orders'));
    assert.equal(executedBatch[0].args[6], 1900000);
    assert.ok(executedBatch[1].sql.includes('INSERT INTO audit_logs'));
  });

  it('should reject POS checkout with empty item list', async () => {
    let ledgerInput: any = null;
    const ledgerStub = { async deductPosCartAtomic(_db: any, input: any) { ledgerInput = input; return { posCode: input.posCode, poolId: input.poolId ?? null, replayed: false, deductedCount: input.items.length }; } };
    const posService = new PosService(ledgerStub as any);
    const mockDb = {} as any;

    await assert.rejects(
      async () =>
        posService.checkout(mockDb, {
          tenantId: 'tenant_default',
          cashierId: 'cashier_01',
          paymentMethod: 'CASH',
          items: [],
        }),
      /EMPTY_CART/
    );
  });
});
