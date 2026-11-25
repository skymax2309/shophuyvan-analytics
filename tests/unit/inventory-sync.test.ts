import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { createInventoryRoutes } from '../../services/app/src/modules/inventory/inventory.routes.ts';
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


describe('R39 variant recipe preview against canonical SQLite inventory', () => {
  function fixture() {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec("CREATE TABLE inventory (sku TEXT PRIMARY KEY, product_name TEXT NOT NULL, stock_quantity INTEGER, reserved_quantity INTEGER);");
    const insert = sqlite.prepare('INSERT INTO inventory VALUES (?, ?, ?, ?)');
    for (const [sku, physical, reserved] of [['A', 600, 30], ['B', 100, 0], ['C', 400, 20], ['ZERO', 0, 0], ['BAD', 1, 2]] as const) {
      insert.run(sku, sku, physical, reserved);
    }
    let reads = 0;
    const db = { prepare(sql: string) {
      assert.match(sql, /^SELECT /);
      reads++;
      return { bind(...args: any[]) { return { async all() {
        return { results: sqlite.prepare(sql).all(...args) };
      } }; } };
    } } as any;
    return { sqlite, db, reads: () => reads, service: new SkuMappingService() };
  }

  it('calculates one, multipack and mixed recipes with reservation-aware capacity and one read per preview', async () => {
    const f = fixture();
    try {
      const one = await f.service.previewRecipe(f.db, [{masterSku:'A',quantity:1}]);
      assert.equal(one.sellableSets, 570);
      const pack = await f.service.previewRecipe(f.db, [{masterSku:'A',quantity:10}]);
      assert.equal(pack.sellableSets, 57);
      const combo = await f.service.previewRecipe(f.db, [{masterSku:'A',quantity:3},{masterSku:'B',quantity:1},{masterSku:'C',quantity:2}], 2);
      assert.equal(combo.sellableSets, 100);
      assert.deepEqual(combo.components.map(c=>c.requiredQuantity), [6,2,4]);
      assert.equal(combo.canFulfillFromTotal, true);
      assert.equal(combo.scope, 'TOTAL');
      assert.equal(combo.poolAware, false);
      assert.equal(f.reads(),3);
      assert.equal(f.sqlite.prepare('SELECT SUM(stock_quantity) AS n FROM inventory').get()?.n,1101);
    } finally { f.sqlite.close(); }
  });

  it('aggregates repeated components and rejects unsafe or ambiguous quantities before reading', async () => {
    const f = fixture();
    try {
      const merged = await f.service.previewRecipe(f.db, [{masterSku:'A',quantity:2},{masterSku:'A',quantity:3}]);
      assert.equal(merged.components.length,1);
      assert.equal(merged.components[0].quantity,5);
      assert.equal(merged.sellableSets,114);
      for (const quantity of [0,-1,1.5,'2',null,Number.MAX_SAFE_INTEGER+1]) {
        await assert.rejects(f.service.previewRecipe(f.db,[{masterSku:'A',quantity}]), /positive safe integer/);
      }
      await assert.rejects(f.service.previewRecipe(f.db,[{masterSku:'A',quantity:Number.MAX_SAFE_INTEGER}],2), /positive safe integer/);
      await assert.rejects(f.service.previewRecipe(f.db,[{masterSku:'A',quantity:Number.MAX_SAFE_INTEGER},{masterSku:'A',quantity:1}]), /positive safe integer/);
      await assert.rejects(f.service.previewRecipe(f.db,[{masterSku:' A',quantity:1}]), /exact physical master SKU/);
      await assert.rejects(f.service.previewRecipe(f.db,[]), /recipe components/);
      await assert.rejects(f.service.previewRecipe(f.db,Array.from({length:51},()=>({masterSku:'A',quantity:1}))), /recipe components/);
      assert.equal(f.reads(),1);
    } finally { f.sqlite.close(); }
  });

  it('serves the authenticated read-only route and rejects unauthorized and pool requests before any DB access', async () => {
    const f = fixture();
    try {
      const forbidden = new Error('forbidden');
      const app = new Hono();
      app.use('*', async (c, next) => {
        const role = c.req.header('X-Test-Role');
        if (role) c.set('staffClaims', { role, sub: 'fixture-user', allowedShopIds: [] });
        await next();
      });
      app.route('/api/v1/inventory', createInventoryRoutes({
        ledgerService: {} as any,
        skuMappingService: f.service,
        enforceRbac(c, options) {
          if (!options.allowedRoles?.includes(c.get('staffClaims')!.role)) throw forbidden;
        },
        isForbiddenError: err => err === forbidden,
      }));
      const body = { components: [{masterSku:'A',quantity:3},{masterSku:'B',quantity:1}], requestedSets:2 };
      const request = (role?: string, payload: unknown = body) => app.request('/api/v1/inventory/recipes/preview', {
        method:'POST',
        headers: {'Content-Type':'application/json', ...(role ? {'X-Test-Role':role} : {})},
        body: JSON.stringify(payload),
      }, {DB:f.db});
      assert.equal((await request()).status,401);
      assert.equal((await request('PACKER')).status,403);
      assert.equal((await request('ADMIN',{...body,poolId:'pool-1'})).status,400);
      assert.equal((await request('ADMIN',{components:[{masterSku:'A',quantity:0}]})).status,400);
      assert.equal(f.reads(),0);
      const response = await request('ADMIN');
      assert.equal(response.status,200);
      assert.equal(response.headers.get('Cache-Control'),'no-store');
      const json = await response.json() as any;
      assert.equal(json.success,true);
      assert.equal(json.data.sellableSets,100);
      assert.deepEqual(json.data.components.map((c:any)=>c.requiredQuantity),[6,2]);
      assert.equal(f.reads(),1);
    } finally { f.sqlite.close(); }
  });

  it('distinguishes missing mapping, corrupt balance, true zero and insufficient stock', async () => {
    const f = fixture();
    try {
      const missing = await f.service.previewRecipe(f.db,[{masterSku:'a',quantity:1}]);
      assert.equal(missing.state,'PENDING_MAPPING');
      assert.equal(missing.sellableSets,null);
      assert.equal(missing.canFulfillFromTotal,false);
      const invalid = await f.service.previewRecipe(f.db,[{masterSku:'BAD',quantity:1}]);
      assert.equal(invalid.state,'INVALID_BALANCE');
      assert.equal(invalid.sellableSets,null);
      const zero = await f.service.previewRecipe(f.db,[{masterSku:'ZERO',quantity:1}]);
      assert.equal(zero.state,'READY');
      assert.equal(zero.sellableSets,0);
      const insufficient = await f.service.previewRecipe(f.db,[{masterSku:'B',quantity:1}],101);
      assert.equal(insufficient.canFulfillFromTotal,false);
      assert.equal(insufficient.sellableSets,100);
    } finally { f.sqlite.close(); }
  });
});