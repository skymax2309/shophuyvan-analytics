import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { createD1, type D1Hooks } from '../helpers/d1-r2-fixtures.ts';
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

describe('R39 immutable variant recipe drafts with real migrations', () => {
  const key = {channel:'shopee',shopId:'shop-1',itemId:'item-1',variantId:'variant-1'};
  const payload = { ...key, expectedVersion:0, operationId:'operation-1',
    components:[{masterSku:'B',quantity:1},{masterSku:'A',quantity:2},{masterSku:'A',quantity:1}] };

  function draftFixture(migrate = true) {
    const raw = new DatabaseSync(':memory:');
    raw.exec('PRAGMA foreign_keys=ON');
    const dir = new URL('../../services/app/migrations/', import.meta.url);
    for (const file of readdirSync(dir).filter(f=>f.endsWith('.sql')).sort()) {
      if (migrate || !file.startsWith('0014_')) raw.exec(readFileSync(new URL(file, dir),'utf8'));
    }
    raw.exec(`
      INSERT INTO shops (id,channel,shop_id,shop_name,created_at,updated_at) VALUES
       ('internal-1','shopee','shop-1','Fixture 1',1,1),
       ('internal-2','shopee','shop-2','Fixture 2',1,1),
       ('internal-3','lazada','shop-1','Fixture 3',1,1);
      INSERT INTO inventory (id,sku,product_name,stock_quantity,reserved_quantity,updated_at)
       VALUES ('a','A','A',600,30,1),('b','B','B',100,0,1);
    `);
    const hooks: D1Hooks = {failBatch:false};
    const db = createD1(raw,hooks);
    return {raw,db,hooks,service:new SkuMappingService()};
  }

  it('saves immutable revisions, isolates exact variant/shop/channel and keeps stock and legacy mapping unchanged', async () => {
    const f=draftFixture();
    try {
      const before=f.raw.prepare('SELECT sku,stock_quantity,reserved_quantity FROM inventory ORDER BY sku').all();
      assert.equal(await f.service.getVariantRecipe(f.db,key),null);
      const first=await f.service.saveVariantRecipe(f.db,payload,'staff');
      assert.equal(first.replayed,false);
      assert.equal(first.recipe.version,1);
      assert.equal(first.recipe.activationState,'DRAFT');
      assert.deepEqual(first.recipe.components,[{masterSku:'A',quantity:3},{masterSku:'B',quantity:1}]);
      const second=await f.service.saveVariantRecipe(f.db,{...payload,expectedVersion:1,operationId:'op-2',
        components:[{masterSku:'A',quantity:5}]},'staff');
      assert.equal(second.recipe.version,2);
      assert.deepEqual(await f.service.getVariantRecipe(f.db,key,1),first.recipe);
      assert.deepEqual(await f.service.getVariantRecipe(f.db,key),second.recipe);
      for (const other of [{...key,shopId:'shop-2'},{...key,channel:'lazada'},{...key,itemId:'item-2'},{...key,variantId:'variant-2'}]) {
        assert.equal(await f.service.getVariantRecipe(f.db,other),null);
      }
      const copied=await f.service.saveVariantRecipe(f.db,{...payload,shopId:'shop-2'},'staff');
      assert.equal(copied.recipe.version,1);
      assert.notEqual(copied.recipe.id,first.recipe.id);
      assert.deepEqual(f.raw.prepare('SELECT sku,stock_quantity,reserved_quantity FROM inventory ORDER BY sku').all(),before);
      assert.equal(f.raw.prepare('SELECT COUNT(*) AS n FROM sku_channel_mappings').get()?.n,0);
      assert.equal(f.raw.prepare('SELECT COUNT(*) AS n FROM stock_movements_ledger').get()?.n,0);
      assert.equal(f.raw.prepare('SELECT COUNT(*) AS n FROM inventory').get()?.n,2);
      const plan=f.raw.prepare("EXPLAIN QUERY PLAN SELECT recipe_version_id FROM inventory_variant_recipe_components WHERE master_sku = ?").all('A');
      assert.ok(plan.some(r=>String(r.detail).includes('idx_inventory_recipe_component_sku')));
    } finally {f.raw.close();}
  });

  it('rejects stale edits, unknown canonical shop, invalid/missing SKU and conflicting replay', async () => {
    const f=draftFixture();
    try {
      await f.service.saveVariantRecipe(f.db,payload,'staff');
      const replay=await f.service.saveVariantRecipe(f.db,{...payload,components:[{masterSku:'A',quantity:3},{masterSku:'B',quantity:1}]},'staff');
      assert.equal(replay.replayed,true);
      await assert.rejects(f.service.saveVariantRecipe(f.db,{...payload,components:[{masterSku:'A',quantity:4}]},'staff'), /different recipe/);
      await assert.rejects(f.service.saveVariantRecipe(f.db,{...payload,operationId:'stale'},'staff'), /reload before saving/);
      await assert.rejects(f.service.saveVariantRecipe(f.db,{...payload,shopId:'internal-1'},'staff'), /Canonical shop/);
      await assert.rejects(f.service.saveVariantRecipe(f.db,{...payload,variantId:'v2',components:[{masterSku:'missing',quantity:1}]},'staff'), /missing/);
      await assert.rejects(f.service.saveVariantRecipe(f.db,{...payload,variantId:'v2',expectedVersion:'0'},'staff'), /nonnegative safe integer/);
      await assert.rejects(f.service.saveVariantRecipe(f.db,{...payload,variantId:''},'staff'), /exact identifier/);
      assert.equal(f.raw.prepare('SELECT COUNT(*) AS n FROM inventory_variant_recipe_versions').get()?.n,1);
    } finally {f.raw.close();}
  });

  it('rolls back both header and components on a real SQL constraint failure and recovers ambiguous committed timeout', async () => {
    const f=draftFixture();
    try {
      f.raw.exec("CREATE TRIGGER reject_component BEFORE INSERT ON inventory_variant_recipe_components WHEN NEW.master_sku='B' BEGIN SELECT RAISE(ABORT,'fixture failure'); END;");
      await assert.rejects(f.service.saveVariantRecipe(f.db,payload,'staff'), /fixture failure/);
      assert.equal(f.raw.prepare('SELECT COUNT(*) AS n FROM inventory_variant_recipe_versions').get()?.n,0);
      assert.equal(f.raw.prepare('SELECT COUNT(*) AS n FROM inventory_variant_recipe_components').get()?.n,0);
      f.raw.exec('DROP TRIGGER reject_component');
      f.hooks.throwAfterCommitWhen=()=>true;
      const recovered=await f.service.saveVariantRecipe(f.db,payload,'staff');
      assert.equal(recovered.replayed,true);
      assert.equal(recovered.recipe.version,1);
      assert.equal(f.raw.prepare('SELECT COUNT(*) AS n FROM inventory_variant_recipe_versions').get()?.n,1);
      assert.equal(f.raw.prepare('SELECT COUNT(*) AS n FROM inventory_variant_recipe_components').get()?.n,2);
    } finally {f.raw.close();}
  });

  it('checks compare-and-swap inside the batch even when a competing save happens after preflight', async () => {
    const f=draftFixture();
    try {
      const wrapped={...f.db,async batch(stmts:any[]) {
        await f.service.saveVariantRecipe(f.db,{...payload,operationId:'winning-op'},'other-staff');
        return f.db.batch(stmts);
      }};
      await assert.rejects(f.service.saveVariantRecipe(wrapped,payload,'staff'),/reload before saving/);
      assert.equal(f.raw.prepare('SELECT COUNT(*) AS n FROM inventory_variant_recipe_versions').get()?.n,1);
      assert.equal(f.raw.prepare('SELECT operation_id FROM inventory_variant_recipe_versions').get()?.operation_id,'winning-op');
    } finally {f.raw.close();}
  });

  it('requires admin, returns actual saved draft and historical version, fails closed before migration', async () => {
    const f=draftFixture(), old=draftFixture(false);
    try {
      const forbidden=new Error('forbidden');
      const app=new Hono();
      app.use('*',async(c,next)=>{
        const role=c.req.header('X-Test-Role');
        if(role)c.set('staffClaims',{role,sub:'fixture-admin',allowedShopIds:[]});
        await next();
      });
      app.route('/api/v1/inventory',createInventoryRoutes({ledgerService:{} as any,skuMappingService:f.service,
        enforceRbac(c,options){if(!options.allowedRoles?.includes(c.get('staffClaims')!.role))throw forbidden;},
        isForbiddenError:err=>err===forbidden}));
      const query=new URLSearchParams(key).toString();
      const get=(role:string, db=f.db, q=query)=>app.request('/api/v1/inventory/recipes?'+q,
        {headers:{'X-Test-Role':role}},{DB:db});
      const save=(role:string,body:unknown=payload,db=f.db)=>app.request('/api/v1/inventory/recipes',
        {method:'POST',headers:{'X-Test-Role':role,'Content-Type':'application/json'},body:JSON.stringify(body)},{DB:db});
      assert.equal((await get('')).status,401);
      assert.equal((await save('PACKER')).status,403);
      const absent=await get('ADMIN');
      assert.equal((await absent.json() as any).data.state,'PENDING_MAPPING');
      const missing=await save('ADMIN',payload,old.db);
      assert.equal(missing.status,503);
      assert.equal((await missing.json() as any).error.code,'MIGRATION_0014_REQUIRED');
      assert.equal((await get('ADMIN',old.db)).status,503);
      const response=await save('ADMIN',{...payload,operatorId:'spoofed'});
      assert.equal(response.status,201);
      assert.equal(response.headers.get('Cache-Control'),'no-store');
      assert.equal((await response.json() as any).data.recipe.activationState,'DRAFT');
      assert.equal(f.raw.prepare('SELECT created_by FROM inventory_variant_recipe_versions').get()?.created_by,'fixture-admin');
      assert.equal((await save('ADMIN')).status,200);
      assert.equal((await save('ADMIN',{...payload,operationId:'stale'})).status,409);
      assert.equal((await save('ADMIN',{...payload,shopId:'unknown'})).status,404);
      assert.equal((await get('ADMIN',f.db,query+'&version=0')).status,400);
      assert.equal((await get('ADMIN',f.db,query+'&version=1')).status,200);
    } finally {f.raw.close();old.raw.close();}
  });
});
