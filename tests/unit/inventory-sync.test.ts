import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SkuMappingService } from '../../services/app/src/modules/inventory/sku-mapping.service.ts';
import { InventoryService } from '../../services/app/src/modules/inventory/inventory.service.ts';

describe('Phase 4 Unit: Master SKU Mapping & Inventory Hash Diffing', () => {
  it('should calculate channel stock accurately using combo conversion ratios', () => {
    const skuMapping = new SkuMappingService();

    // 1-to-1 ratio
    assert.equal(skuMapping.calculateChannelStock(100, 1), 100);

    // Combo carton ratio 24 (100 cans / 24 = 4 full cartons)
    assert.equal(skuMapping.calculateChannelStock(100, 24), 4);

    // Pack of 6 (100 cans / 6 = 16 full packs)
    assert.equal(skuMapping.calculateChannelStock(100, 6), 16);

    // Zero stock
    assert.equal(skuMapping.calculateChannelStock(0, 10), 0);

    // Negative stock guard
    assert.equal(skuMapping.calculateChannelStock(-5, 1), 0);
  });

  it('should analyze stock velocity and calculate replenishment suggestions', () => {
    const inventoryService = new InventoryService();

    // Case 1: Healthy stock (100 units, 2 units/day -> 50 days)
    const healthy = inventoryService.analyzeStockAlert({
      stockQuantity: 100,
      minStockAlert: 10,
      dailySalesVelocity: 2,
    });
    assert.equal(healthy.isLowStock, false);
    assert.equal(healthy.daysRemaining, 50);
    assert.equal(healthy.suggestedPoQuantity, 0);

    // Case 2: Low stock under threshold (8 units <= 10 min alert, 2 units/day -> 4 days)
    const lowStock = inventoryService.analyzeStockAlert({
      stockQuantity: 8,
      minStockAlert: 10,
      dailySalesVelocity: 2,
    });
    assert.equal(lowStock.isLowStock, true);
    assert.equal(lowStock.daysRemaining, 4);
    // Target 30 days = 60 units -> Suggestion = 60 - 8 = 52 units
    assert.equal(lowStock.suggestedPoQuantity, 52);
  });

  it('should skip D1 writes when available stock has not changed (Rule 28 Hash Diffing)', async () => {
    const inventoryService = new InventoryService();

    let d1WriteCount = 0;

    const mockDb = {
      prepare(sql: string) {
        return {
          bind(...args: any[]) {
            return {
              async first() {
                // Return existing item with stock_quantity = 50, reserved_quantity = 0
                return {
                  id: 'inv_SKU_A',
                  sku: 'SKU_A',
                  product_name: 'Product A',
                  stock_quantity: 50,
                  reserved_quantity: 0,
                  min_stock_alert: 10,
                };
              },
              async run() {
                d1WriteCount++;
                return {};
              },
            };
          },
        };
      },
    } as any;

    // Test 1: Update with identical stock (50 -> 50)
    const resNoDiff = await inventoryService.updateMasterStockWithDiffCheck(mockDb, {
      sku: 'SKU_A',
      newStockQuantity: 50,
      reservedDelta: 0,
    });

    assert.equal(resNoDiff.skippedDueToNoDiff, true);
    assert.equal(d1WriteCount, 0); // 0 D1 writes performed!

    // Test 2: Update with changed stock (50 -> 45)
    const resWithDiff = await inventoryService.updateMasterStockWithDiffCheck(mockDb, {
      sku: 'SKU_A',
      newStockQuantity: 45,
      reservedDelta: 0,
    });

    assert.equal(resWithDiff.skippedDueToNoDiff, false);
    assert.equal(resWithDiff.newStock, 45);
    assert.equal(d1WriteCount, 1); // Exactly 1 D1 write performed!
  });
});
