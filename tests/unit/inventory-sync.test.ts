import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { createD1, type D1Hooks } from '../helpers/d1-r2-fixtures.ts';
import { Hono } from 'hono';
import { createInventoryRoutes } from '../../services/app/src/modules/inventory/inventory.routes.ts';
import { SkuMappingService } from '../../services/app/src/modules/inventory/sku-mapping.service.ts';
import { InventoryService } from '../../services/app/src/modules/inventory/inventory.service.ts';
import {
  InventoryPoolService,
  activatePoolRuntime,
  checkPoolRuntimeActivationReadiness,
  reconcilePreExistingReservations,
} from '../../services/app/src/modules/inventory/inventory-pool.service.ts';
import { InventoryLedgerService } from '../../services/app/src/modules/inventory/inventory-ledger.service.ts';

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


describe('R39 draft pool allocation against canonical inventory', () => {
  function fixture(migrate=true) {
    const raw=new DatabaseSync(':memory:');
    raw.exec('PRAGMA foreign_keys=ON');
    const dir=new URL('../../services/app/migrations/',import.meta.url);
    for(const file of readdirSync(dir).filter(f=>f.endsWith('.sql')).sort()) {
      if(migrate||!file.startsWith('0015_')) raw.exec(readFileSync(new URL(file,dir),'utf8'));
    }
    raw.exec(`
      INSERT INTO inventory(id,sku,product_name,stock_quantity,reserved_quantity,updated_at)
      VALUES ('a','A','A',1000,0,1),('b','B','B',100,20,1);
      INSERT INTO shops(id,channel,shop_id,shop_name,created_at,updated_at)
      VALUES ('i1','shopee','s1','Shop 1',1,1),('i2','lazada','s1','Shop 2',1,1),('i3','shopee','s2','Shop 3',1,1);
    `);
    return {raw,db:createD1(raw),service:new InventoryPoolService()};
  }
  async function pools(f:ReturnType<typeof fixture>) {
    const a=await f.service.createPool(f.db,{name:'Kho 1',operationId:'create-1'},'admin');
    const b=await f.service.createPool(f.db,{name:'Kho 2',operationId:'create-2'},'admin');
    return [a.pool.id,b.pool.id];
  }
  const move=(operationId:string,fromPoolId:string|null,toPoolId:string|null,quantity:number,masterSku='A')=>
    ({operationId,masterSku,fromPoolId,toPoolId,quantity});

  it('preserves 1000 = 600 + 300 + 100 and transfers in both directions without touching stock or reservations',async()=>{
    const f=fixture();
    try {
      const [a,b]=await pools(f);
      const before=f.raw.prepare('SELECT sku,stock_quantity,reserved_quantity FROM inventory ORDER BY sku').all();
      await f.service.transfer(f.db,move('t1',null,a,600),'admin');
      await f.service.transfer(f.db,move('t2',null,b,300),'admin');
      let x=await f.service.getAllocation(f.db,'A');
      assert.equal(x.physical,1000);assert.equal(x.allocated,900);assert.equal(x.unallocatedPhysical,100);assert.equal(x.unallocatedAvailable,100);
      assert.equal(x.activationState,'DRAFT');assert.equal(x.state,'READY');
      assert.equal(x.allocations.find(p=>p.poolId===a)?.quantity,600);
      await f.service.transfer(f.db,move('t3',a,b,50),'admin');
      await f.service.transfer(f.db,move('t4',b,null,350),'admin');
      x=await f.service.getAllocation(f.db,'A');
      assert.equal(x.allocated,550);assert.equal(x.unallocatedPhysical,450);
      assert.deepEqual(x.allocations,[{poolId:a,quantity:550}]);
      await f.service.transfer(f.db,move('t5',null,b,80,'B'),'admin');
      const y=await f.service.getAllocation(f.db,'B');
      assert.equal(y.unallocatedPhysical,20);assert.equal(y.unallocatedReserved,20);assert.equal(y.unallocatedAvailable,0);
      assert.deepEqual(f.raw.prepare('SELECT sku,stock_quantity,reserved_quantity FROM inventory ORDER BY sku').all(),before);
      assert.equal(f.raw.prepare('SELECT COUNT(*) AS n FROM stock_movements_ledger').get()?.n,0);
    }finally{f.raw.close();}
  });
  it('rejects over-allocation, reserved stock, wrong pool and stale canonical balances without partial writes',async()=>{
    const f=fixture();
    try {
      const [a,b]=await pools(f);
      await f.service.transfer(f.db,move('t1',null,a,600),'admin');
      await assert.rejects(f.service.transfer(f.db,move('t2',null,b,401),'admin'),/POOL_INSUFFICIENT_SOURCE/);
      await assert.rejects(f.service.transfer(f.db,move('t3',a,b,601),'admin'),/POOL_INSUFFICIENT_SOURCE/);
      await assert.rejects(f.service.transfer(f.db,move('t4',null,b,81,'B'),'admin'),/POOL_INSUFFICIENT_SOURCE/);
      await assert.rejects(f.service.transfer(f.db,move('t5',null,'unknown',1),'admin'),/POOL_NOT_FOUND/);
      await assert.rejects(f.service.transfer(f.db,move('t6',a,a,1),'admin'),/INVALID_POOL_INPUT/);
      await assert.rejects(f.service.transfer(f.db,move('t7',a,b,1.5),'admin'),/INVALID_POOL_INPUT/);
      f.raw.exec("UPDATE inventory SET stock_quantity=500 WHERE sku='A'");
      const stale=await f.service.getAllocation(f.db,'A');
      assert.equal(stale.state,'RECONCILIATION_REQUIRED');assert.equal(stale.unallocatedAvailable,null);
      await assert.rejects(f.service.transfer(f.db,move('t8',a,b,1),'admin'),/POOL_ALLOCATION_STALE/);
      assert.equal(f.raw.prepare('SELECT COUNT(*) AS n FROM inventory_pool_draft_transfers').get()?.n,1);
      assert.equal(f.raw.prepare('SELECT quantity FROM inventory_pool_draft_balances').get()?.quantity,600);
    }finally{f.raw.close();}
  });
  it('enforces transfer idempotency, recovers a committed timeout and rolls back trigger side effects on failure',async()=>{
    const f=fixture();
    try {
      const [a,b]=await pools(f),input=move('t1',null,a,600);
      await f.service.transfer(f.db,input,'admin');
      assert.equal((await f.service.transfer(f.db,input,'admin')).replayed,true);
      await assert.rejects(f.service.transfer(f.db,{...input,quantity:601},'admin'),/POOL_OPERATION_CONFLICT/);
      f.raw.exec("CREATE TRIGGER fixture_fail BEFORE INSERT ON inventory_pool_draft_balances WHEN NEW.pool_id='"+b+"' BEGIN SELECT RAISE(ABORT,'fixture allocation failure'); END;");
      await assert.rejects(f.service.transfer(f.db,move('t2',a,b,50),'admin'),/fixture allocation failure/);
      assert.equal(f.raw.prepare('SELECT quantity FROM inventory_pool_draft_balances WHERE pool_id=?').get(a)?.quantity,600);
      assert.equal(f.raw.prepare('SELECT COUNT(*) AS n FROM inventory_pool_draft_transfers').get()?.n,1);
      f.raw.exec('DROP TRIGGER fixture_fail');
      const wrapped={...f.db,prepare(sql:string){
        const stmt=f.db.prepare(sql);
        if(!sql.startsWith('INSERT INTO inventory_pool_draft_transfers'))return stmt;
        return {...stmt,bind(...args:unknown[]){
          const bound=stmt.bind(...args);
          return {...bound,async run(){await bound.run();throw new Error('fixture committed timeout');}};
        }};
      }};
      const replay=await f.service.transfer(wrapped,move('t3',a,b,50),'admin');
      assert.equal(replay.replayed,true);
      const x=await f.service.getAllocation(f.db,'A');
      assert.equal(x.allocations.find(p=>p.poolId===a)?.quantity,550);
      assert.equal(x.allocations.find(p=>p.poolId===b)?.quantity,50);
    }finally{f.raw.close();}
  });
  it('serializes competing allocations at the SQL statement and assigns exact channel/shop with version checks',async()=>{
    const f=fixture();
    try {
      const [a,b]=await pools(f);
      const results=await Promise.allSettled([
        f.service.transfer(f.db,move('t1',null,a,600),'admin'),
        f.service.transfer(f.db,move('t2',null,b,600),'admin')
      ]);
      assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
      assert.equal((await f.service.getAllocation(f.db,'A')).allocated,600);
      assert.equal((await f.service.listPools(f.db,{limit:1})).items.length,1);
      assert.equal((await f.service.createPool(f.db,{name:'Kho 1',operationId:'create-1'},'admin')).replayed,true);
      await assert.rejects(f.service.createPool(f.db,{name:'Kho 1',operationId:'another'},'admin'),/POOL_NAME_CONFLICT/);
      const x={channel:'shopee',shopId:'s1',poolId:a,expectedVersion:0,operationId:'assign1'};
      assert.equal((await f.service.getAssignment(f.db,x)).assignment,null);
      assert.equal((await f.service.assignShop(f.db,x,'admin')).assignment.version,1);
      assert.equal((await f.service.assignShop(f.db,x,'admin')).replayed,true);
      assert.equal((await f.service.getAssignment(f.db,{channel:'lazada',shopId:'s1'})).assignment,null);
      await f.service.assignShop(f.db,{...x,shopId:'s2',operationId:'assign2'},'admin');
      assert.equal((await f.service.getAssignment(f.db,{channel:'shopee',shopId:'s2'})).assignment?.poolId,a);
      await assert.rejects(f.service.assignShop(f.db,{...x,poolId:b,operationId:'stale'},'admin'),/POOL_ASSIGNMENT_CONFLICT/);
      const updated=await f.service.assignShop(f.db,{...x,poolId:null,expectedVersion:1,operationId:'assign3'},'admin');
      assert.equal(updated.assignment.version,2);assert.equal(updated.assignment.poolId,null);
      await assert.rejects(f.service.assignShop(f.db,{...x,shopId:'i1'},'admin'),/SHOP_NOT_FOUND/);
      assert.equal((await f.service.getAllocation(f.db,'A')).allocated,600);
    }finally{f.raw.close();}
  });
  it('exposes authenticated draft pool routes and fails closed without migration',async()=>{
    const f=fixture(),old=fixture(false);
    try{
      const forbidden=new Error('forbidden'),app=new Hono();
      app.use('*',async(c,next)=>{const role=c.req.header('X-Test-Role');if(role)c.set('staffClaims',{role,sub:'fixture-admin',allowedShopIds:[]});await next();});
      app.route('/api/v1/inventory',createInventoryRoutes({ledgerService:{} as any,
        enforceRbac(c,opts){if(!opts.allowedRoles?.includes(c.get('staffClaims')!.role))throw forbidden;},isForbiddenError:e=>e===forbidden}));
      const request=(path:string,role='ADMIN',method='GET',body?:unknown,db=f.db)=>app.request('/api/v1/inventory'+path,
        {method,headers:{'X-Test-Role':role,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})},{DB:db});
      assert.equal((await request('/pools','')).status,401);
      assert.equal((await request('/pools','PACKER','POST',{name:'Kho',operationId:'create'})).status,403);
      assert.equal((await request('/pools','ADMIN','GET',undefined,old.db)).status,503);
      const response=await request('/pools','ADMIN','POST',{name:'Kho 1',operationId:'create'});
      assert.equal(response.status,200);assert.equal(response.headers.get('Cache-Control'),'no-store');
      const id=(await response.json() as any).data.pool.id;
      assert.equal((await request('/pool-transfers','ADMIN','POST',move('transfer',null,id,600))).status,200);
      const read=await request('/pool-allocations?masterSku=A');
      assert.equal((await read.json() as any).data.unallocatedAvailable,400);
      assert.equal((await request('/shop-pool-assignments','ADMIN','PUT',{channel:'shopee',shopId:'s1',poolId:id,expectedVersion:0,operationId:'assign'})).status,200);
      const assigned=await request('/shop-pool-assignments?channel=shopee&shopId=s1');
      assert.equal((await assigned.json() as any).data.assignment.poolId,id);
      assert.equal((await request('/pool-transfers','ADMIN','POST',move('over',null,id,401))).status,409);
    }finally{f.raw.close();old.raw.close();}
  });
});


describe('R39 pool-aware recipe preview and owner stock thresholds', () => {
  function fixture() {
    const raw=new DatabaseSync(':memory:');
    raw.exec('PRAGMA foreign_keys=ON');
    const dir=new URL('../../services/app/migrations/',import.meta.url);
    for(const file of readdirSync(dir).filter(f=>f.endsWith('.sql')).sort()) raw.exec(readFileSync(new URL(file,dir),'utf8'));
    raw.exec(`
      INSERT INTO inventory(id,sku,product_name,stock_quantity,reserved_quantity,min_stock_alert,updated_at)
      VALUES ('a','A','A',1000,0,30,1),('b','B','B',300,0,20,1),('c','C','C',600,0,10,1),
       ('d','D','D',25,5,20,1),('e','E','E',5,0,0,1),('f','F','F',4,4,0,1),('g','G','G',1,2,10,1);
      INSERT INTO shops(id,channel,shop_id,shop_name,created_at,updated_at)
      VALUES ('i1','shopee','s1','Shop 1',1,1),('i2','lazada','s1','Shop 2',1,1);
    `);
    const db=createD1(raw);
    const ledger=new InventoryLedgerService(),pool=new InventoryPoolService();
    return {raw,db,ledger,pool};
  }
  const components=[{masterSku:'A',quantity:3},{masterSku:'B',quantity:1},{masterSku:'C',quantity:2}];

  it('calculates combo per selected pool or assigned shop without borrowing or multiplying shared stock',async()=>{
    const f=fixture();
    try{
      const a=(await f.pool.createPool(f.db,{name:'Kho A',operationId:'ca'},'admin')).pool.id;
      const b=(await f.pool.createPool(f.db,{name:'Kho B',operationId:'cb'},'admin')).pool.id;
      for(const [sku,x,y] of [['A',600,400],['B',100,200],['C',400,200]] as const){
        await f.pool.transfer(f.db,{masterSku:sku,fromPoolId:null,toPoolId:a,quantity:x,operationId:'a'+sku},'admin');
        await f.pool.transfer(f.db,{masterSku:sku,fromPoolId:null,toPoolId:b,quantity:y,operationId:'b'+sku},'admin');
      }
      await f.pool.assignShop(f.db,{channel:'shopee',shopId:'s1',poolId:a,expectedVersion:0,operationId:'assign'},'admin');
      const before=f.raw.prepare('SELECT sku,stock_quantity,reserved_quantity FROM inventory ORDER BY sku').all();
      let reads=0;
      const counted={...f.db,prepare(sql:string){reads++;return f.db.prepare(sql);}};
      const p=await f.pool.previewRecipeForPool(counted,{channel:'shopee',shopId:'s1',components,requestedSets:2});
      assert.equal(reads,1);assert.equal(p.poolId,a);assert.equal(p.assignmentVersion,1);assert.equal(p.sellableSets,100);
      assert.equal(p.activationState,'DRAFT');assert.equal(p.canFulfillInDraft,true);
      assert.deepEqual(p.components.map(c=>c.requiredQuantity),[6,2,4]);
      assert.equal((await f.pool.previewRecipeForPool(f.db,{poolId:b,components})).sellableSets,100);
      const shared=await f.pool.previewRecipeForPool(f.db,{channel:'lazada',shopId:'s1',components});
      assert.equal(shared.poolId,null);assert.equal(shared.assignmentVersion,0);assert.equal(shared.sellableSets,0);
      const notAllocated=await f.pool.previewRecipeForPool(f.db,{poolId:a,components:[{masterSku:'D',quantity:1}]});
      assert.equal(notAllocated.sellableSets,0);
      const missing=await f.pool.previewRecipeForPool(f.db,{poolId:a,components:[{masterSku:'missing',quantity:1}]});
      assert.equal(missing.state,'PENDING_MAPPING');assert.equal(missing.sellableSets,null);
      await assert.rejects(f.pool.previewRecipeForPool(f.db,{poolId:'unknown',components}),/POOL_NOT_FOUND/);
      await assert.rejects(f.pool.previewRecipeForPool(f.db,{channel:'shopee',shopId:'unknown',components}),/SHOP_NOT_FOUND/);
      await assert.rejects(f.pool.previewRecipeForPool(f.db,{channel:'shopee',shopId:'s1',poolId:a,components}),/INVALID_POOL_INPUT/);
      assert.deepEqual(f.raw.prepare('SELECT sku,stock_quantity,reserved_quantity FROM inventory ORDER BY sku').all(),before);
      f.raw.exec("UPDATE inventory SET stock_quantity=999 WHERE sku='A'");
      const stale=await f.pool.previewRecipeForPool(f.db,{poolId:a,components});
      assert.equal(stale.state,'RECONCILIATION_REQUIRED');assert.equal(stale.sellableSets,null);
      assert.equal(stale.canFulfillInDraft,false);
    }finally{f.raw.close();}
  });
  it('uses owner thresholds inclusive of equality and available stock, preserves zero and separates invalid balances',async()=>{
    const f=fixture();
    try{
      const alerts=await f.ledger.listStockAlerts(f.db,{limit:100});
      assert.deepEqual(alerts.items.map(x=>[x.masterSku,x.state,x.available,x.threshold]),
        [['D','LOW_STOCK',20,20],['F','OUT_OF_STOCK',0,0],['G','RECONCILIATION_REQUIRED',null,10]]);
      const before=f.raw.prepare('SELECT sku,stock_quantity,reserved_quantity FROM inventory ORDER BY sku').all();
      const saved=await f.ledger.updateStockAlertThreshold(f.db,{masterSku:'D',threshold:19,expectedThreshold:20});
      assert.equal(saved.threshold,19);
      assert.equal((await f.ledger.updateStockAlertThreshold(f.db,{masterSku:'D',threshold:19,expectedThreshold:20})).replayed,true);
      await assert.rejects(f.ledger.updateStockAlertThreshold(f.db,{masterSku:'D',threshold:18,expectedThreshold:20}),/STOCK_ALERT_THRESHOLD_CONFLICT/);
      for(const threshold of [-1,1.5,'20',null]) await assert.rejects(f.ledger.updateStockAlertThreshold(f.db,{masterSku:'D',threshold,expectedThreshold:19}),/INVALID_STOCK_ALERT_THRESHOLD/);
      await assert.rejects(f.ledger.updateStockAlertThreshold(f.db,{masterSku:'missing',threshold:10,expectedThreshold:10}),/SKU_NOT_FOUND/);
      await f.ledger.updateStockAlertThreshold(f.db,{masterSku:'E',threshold:5,expectedThreshold:0});
      assert.deepEqual((await f.ledger.listStockAlerts(f.db)).items.map(x=>x.masterSku),['E','F','G']);
      assert.deepEqual(f.raw.prepare('SELECT sku,stock_quantity,reserved_quantity FROM inventory ORDER BY sku').all(),before);
      // Pagination advances even if a scanned page contains no alerts.
      const first=await f.ledger.listStockAlerts(f.db,{limit:2});
      assert.deepEqual(first.items,[]);assert.equal(first.nextCursor,'B');assert.equal(first.scanned,2);
      const second=await f.ledger.listStockAlerts(f.db,{limit:2,after:first.nextCursor!});
      assert.equal(second.nextCursor,'D');
      await f.ledger.upsertProduct(f.db,{sku:'D',productName:'Renamed',stockQuantity:25,operatorId:'admin'});
      assert.equal(f.raw.prepare("SELECT min_stock_alert FROM inventory WHERE sku='D'").get()?.min_stock_alert,19);
      await f.ledger.upsertProduct(f.db,{sku:'D',productName:'Renamed',stockQuantity:25,minStockAlert:0,operatorId:'admin'});
      assert.equal(f.raw.prepare("SELECT min_stock_alert FROM inventory WHERE sku='D'").get()?.min_stock_alert,0);
      const list=await f.ledger.listProducts(f.db,{search:'D'});
      assert.equal(list.items.find(x=>x.sku==='D')?.min_stock_alert,0);
    }finally{f.raw.close();}
  });
  it('requires admin for alert settings and pool preview, saves actual threshold and returns no-store',async()=>{
    const f=fixture();
    try{
      const forbidden=new Error('forbidden'),app=new Hono();
      app.use('*',async(c,next)=>{const role=c.req.header('X-Test-Role');if(role)c.set('staffClaims',{role,sub:'fixture-admin',allowedShopIds:[]});await next();});
      app.route('/api/v1/inventory',createInventoryRoutes({ledgerService:f.ledger,
        enforceRbac(c,opts){if(!opts.allowedRoles?.includes(c.get('staffClaims')!.role))throw forbidden;},isForbiddenError:e=>e===forbidden}));
      const req=(path:string,role='ADMIN',method='GET',body?:unknown)=>app.request('/api/v1/inventory'+path,
        {method,headers:{'X-Test-Role':role,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})},{DB:f.db});
      assert.equal((await req('/stock-alerts','')).status,401);
      assert.equal((await req('/stock-alerts','PACKER','PUT',{masterSku:'D',threshold:1,expectedThreshold:20})).status,403);
      const result=await req('/stock-alerts','ADMIN','PUT',{masterSku:'D',threshold:21,expectedThreshold:20});
      assert.equal(result.status,200);assert.equal(result.headers.get('Cache-Control'),'no-store');
      assert.equal((await result.json() as any).data.threshold,21);
      assert.equal((await req('/stock-alerts','ADMIN','PUT',{masterSku:'D',threshold:22,expectedThreshold:20})).status,409);
      assert.equal((await req('/stock-alerts?limit=101')).status,400);
      assert.equal((await req('/pool-recipes/preview','PACKER','POST',{poolId:null,components})).status,403);
      const preview=await req('/pool-recipes/preview','ADMIN','POST',{poolId:null,components});
      assert.equal(preview.status,200);assert.equal((await preview.json() as any).data.sellableSets,300);
    }finally{f.raw.close();}
  });
});


describe('R39 disabled-by-default pool order reservation candidate', () => {
  async function fixture() {
    const raw=new DatabaseSync(':memory:');
    raw.exec('PRAGMA foreign_keys=ON');
    const dir=new URL('../../services/app/migrations/',import.meta.url);
    for(const file of readdirSync(dir).filter(f=>f.endsWith('.sql')).sort()) raw.exec(readFileSync(new URL(file,dir),'utf8'));
    raw.exec(`
      INSERT INTO inventory(id,sku,product_name,stock_quantity,reserved_quantity,updated_at)
      VALUES ('a','A','A',1000,0,1),('b','B','B',300,0,1),('c','C','C',600,0,1);
      INSERT INTO shops(id,channel,shop_id,shop_name,created_at,updated_at)
      VALUES ('s','shopee','shop-1','Shop 1',1,1);
    `);
    const db=createD1(raw), ledger=new InventoryLedgerService(),pool=new InventoryPoolService(),mapping=new SkuMappingService();
    const a=(await pool.createPool(db,{name:'Kho 1',operationId:'create-1'},'admin')).pool.id;
    const b=(await pool.createPool(db,{name:'Kho 2',operationId:'create-2'},'admin')).pool.id;
    for(const [sku,x,y] of [['A',600,300],['B',100,100],['C',400,100]] as const){
      await pool.transfer(db,{masterSku:sku,fromPoolId:null,toPoolId:a,quantity:x,operationId:'a'+sku},'admin');
      await pool.transfer(db,{masterSku:sku,fromPoolId:null,toPoolId:b,quantity:y,operationId:'b'+sku},'admin');
    }
    await pool.assignShop(db,{channel:'shopee',shopId:'shop-1',poolId:a,expectedVersion:0,operationId:'assign'},'admin');
    const identity={channel:'shopee',shopId:'shop-1',itemId:'item-1',variantId:'v1'};
    const first=(await mapping.saveVariantRecipe(db,{...identity,expectedVersion:0,operationId:'recipe1',
      components:[{masterSku:'A',quantity:3},{masterSku:'B',quantity:1},{masterSku:'C',quantity:2}]},'admin')).recipe;
    const secondIdentity={...identity,variantId:'v2'};
    const second=(await mapping.saveVariantRecipe(db,{...secondIdentity,expectedVersion:0,operationId:'recipe2',
      components:[{masterSku:'A',quantity:1}]},'admin')).recipe;
    // Authorized activation through the 0018 activation gate.
    const activate=async()=>{
      const stmt=raw.prepare('INSERT OR REPLACE INTO inventory_active_recipe_versions VALUES(?,?,?,?,?)');
      stmt.run('shopee','shop-1','item-1','v1',first.id);
      stmt.run('shopee','shop-1','item-1','v2',second.id);
      const readiness=await checkPoolRuntimeActivationReadiness(db);
      assert.equal(readiness.ready,true,`Expected fixture readiness to pass, got blockers: ${JSON.stringify(readiness.blockers)}`);
      await activatePoolRuntime(db,{
        confirmed:true,
        operationId:`fixture-activate-${readiness.revision}`,
        approvalRef:'TEST-FIXTURE-APPROVAL',
        expectedRevision:readiness.revision,
        expectedReadinessDigest:readiness.readinessDigest,
      },'admin');
    };
    const order=(id:string,qty=2,extra=0,variant:string|null='v1')=>{
      raw.prepare("INSERT INTO orders(id,shop_id,order_sn,channel,status,warehouse_status,created_at,updated_at) VALUES(?,'shop-1',?,'shopee','READY_TO_SHIP','CHO_DONG_GOI',1,1)").run(id,'sn-'+id);
      const insert=raw.prepare("INSERT INTO order_items(id,order_id,order_sn,sku,item_name,quantity,created_at,marketplace_item_id,marketplace_variant_id) VALUES(?,?,?,'seller-sku','Fixture',?,1,'item-1',?)");
      insert.run(id+'-1',id,'sn-'+id,qty,variant);
      if(extra)insert.run(id+'-2',id,'sn-'+id,extra,'v2');
    };
    const stock=()=>raw.prepare('SELECT sku,stock_quantity AS physical,reserved_quantity AS reserved FROM inventory ORDER BY sku').all().map(r=>[r.sku,r.physical,r.reserved]);
    const free=(id:string,sku:string)=>Number(raw.prepare('SELECT quantity FROM inventory_pool_draft_balances WHERE pool_id=? AND master_sku=?').get(id,sku)?.quantity??0);
    const ledgerCount=()=>raw.prepare('SELECT COUNT(*) AS n FROM stock_movements_ledger').get()?.n;
    return {raw,db,ledger,pool,mapping,a,b,first,identity,activate,order,stock,free,ledgerCount};
  }
  it('fails closed when disabled or exact variant activation is missing, never guesses from seller SKU',async()=>{
    const f=await fixture();
    try{
      f.order('o1');
      await assert.rejects(f.ledger.reservePoolOrderCandidate(f.db,'o1','admin'),/POOL_RUNTIME_DISABLED/);
      assert.throws(()=>f.raw.exec('UPDATE inventory_pool_runtime SET enabled=1'),/POOL_ACTIVATION_GATE_REQUIRED/);
      const preReadiness=await checkPoolRuntimeActivationReadiness(f.db);
      assert.equal(preReadiness.ready,false);
      assert.ok(preReadiness.blockers.some(b=>b.code==='UNMAPPED_OPERATIONAL_ORDER_VARIANTS'));
      await f.activate();
      f.order('o2',2,0,null);
      await assert.rejects(f.ledger.reservePoolOrderCandidate(f.db,'o2','admin'),/ORDER_RECIPE_MAPPING_REQUIRED/);
      f.order('o3',2,0,'v-unmapped');
      await assert.rejects(f.ledger.reservePoolOrderCandidate(f.db,'o3','admin'),/ORDER_RECIPE_MAPPING_REQUIRED/);
      assert.equal(f.ledgerCount(),0);
      assert.equal(f.raw.prepare('SELECT COUNT(*) AS n FROM inventory_order_reservations').get()?.n,0);
      assert.deepEqual(f.stock(),[['A',1000,0],['B',300,0],['C',600,0]]);
    }finally{f.raw.close();}
  });
  it('atomically reserves all components, aggregates overlapping lines, snapshots pool/recipe and fulfills only once after edits',async()=>{
    const f=await fixture();
    try{
      await f.activate();f.order('o1',2,2);
      const initial=await f.ledger.reservePoolOrderCandidate(f.db,'o1','admin');
      const snapshot=initial.reservation;
      assert.equal(initial.replayed,false);assert.equal(snapshot.poolId,f.a);assert.equal(snapshot.assignmentVersion,1);
      assert.deepEqual(snapshot.components,[{masterSku:'A',quantity:8},{masterSku:'B',quantity:2},{masterSku:'C',quantity:4}]);
      assert.equal(snapshot.lines[0].recipeVersionId,f.first.id);
      assert.deepEqual(f.stock(),[['A',1000,8],['B',300,2],['C',600,4]]);
      assert.equal(f.free(f.a,'A'),592);assert.equal(f.free(f.b,'A'),300);assert.equal(f.ledgerCount(),3);
      assert.equal((await f.ledger.reservePoolOrderCandidate(f.db,'o1','admin')).replayed,true);
      await assert.rejects(f.ledger.transitionPoolOrderCandidate(f.db,'o1','FULFILL','admin'),/ORDER_RESERVATION_TRANSITION_INVALID/);
      const changed=(await f.mapping.saveVariantRecipe(f.db,{...f.identity,expectedVersion:1,operationId:'recipe-new',
        components:[{masterSku:'A',quantity:10}]},'admin')).recipe;
      f.raw.prepare("UPDATE inventory_active_recipe_versions SET recipe_version_id=? WHERE variant_id='v1'").run(changed.id);
      await f.pool.assignShop(f.db,{channel:'shopee',shopId:'shop-1',poolId:f.b,expectedVersion:1,operationId:'move-shop'},'admin');
      // Even rewritten source line metadata does not alter the original reservation.
      f.raw.exec("UPDATE order_items SET quantity=20 WHERE order_id='o1'; UPDATE orders SET warehouse_status='CHO_GIAO_HANG' WHERE id='o1'");
      const done=await f.ledger.transitionPoolOrderCandidate(f.db,'o1','FULFILL','admin');
      assert.equal(done.reservation.state,'FULFILLED');assert.equal(done.reservation.poolId,f.a);
      assert.deepEqual(done.reservation.lines,snapshot.lines);assert.deepEqual(done.reservation.components,snapshot.components);
      assert.deepEqual(f.stock(),[['A',992,0],['B',298,0],['C',596,0]]);
      assert.equal(f.free(f.a,'A'),592);assert.equal(f.free(f.b,'A'),300);assert.equal(f.ledgerCount(),6);
      assert.equal((await f.ledger.transitionPoolOrderCandidate(f.db,'o1','FULFILL','admin')).replayed,true);
      await assert.rejects(f.ledger.transitionPoolOrderCandidate(f.db,'o1','CANCEL','admin'),/ORDER_RESERVATION_TRANSITION_INVALID/);
      assert.equal(f.ledgerCount(),6);
      assert.throws(()=>f.raw.prepare('UPDATE inventory_order_reservation_components SET quantity=1 WHERE reservation_id=?').run(snapshot.id),/RESERVATION_SNAPSHOT_IMMUTABLE/);
      f.raw.exec("DELETE FROM orders WHERE id='o1'");
      assert.deepEqual((await f.ledger.readPoolOrderReservation(f.db,'o1'))?.components,snapshot.components);
    }finally{f.raw.close();}
  });
  it('cancels into the original pool, never changes physical total and does not restore twice',async()=>{
    const f=await fixture();
    try{
      await f.activate();f.order('o1');
      await f.ledger.reservePoolOrderCandidate(f.db,'o1','admin');
      await f.pool.assignShop(f.db,{channel:'shopee',shopId:'shop-1',poolId:f.b,expectedVersion:1,operationId:'move-shop'},'admin');
      f.raw.exec("UPDATE orders SET status='CANCELLED' WHERE id='o1'");
      const cancelled=await f.ledger.transitionPoolOrderCandidate(f.db,'o1','CANCEL','admin');
      assert.equal(cancelled.reservation.state,'CANCELLED');assert.equal(cancelled.reservation.poolId,f.a);
      assert.deepEqual(f.stock(),[['A',1000,0],['B',300,0],['C',600,0]]);
      assert.equal(f.free(f.a,'A'),600);assert.equal(f.free(f.a,'B'),100);assert.equal(f.free(f.b,'A'),300);
      assert.equal((await f.ledger.transitionPoolOrderCandidate(f.db,'o1','CANCEL','admin')).replayed,true);
      assert.equal(f.ledgerCount(),6);
    }finally{f.raw.close();}
  });
  it('rolls back insufficient multi-component stock and SQL failure; competing orders cannot over-reserve',async()=>{
    const f=await fixture();
    try{
      await f.activate();f.order('too-big',101);
      await assert.rejects(f.ledger.reservePoolOrderCandidate(f.db,'too-big','admin'),/ORDER_POOL_INSUFFICIENT_OR_STALE/);
      assert.deepEqual(f.stock(),[['A',1000,0],['B',300,0],['C',600,0]]);assert.equal(f.ledgerCount(),0);
      assert.equal(await f.ledger.readPoolOrderReservation(f.db,'too-big'),null);
      f.order('sql-fail');
      f.raw.exec("CREATE TRIGGER fixture_reject BEFORE INSERT ON stock_movements_ledger WHEN NEW.sku='C' BEGIN SELECT RAISE(ABORT,'fixture failure'); END");
      await assert.rejects(f.ledger.reservePoolOrderCandidate(f.db,'sql-fail','admin'),/fixture failure/);
      assert.deepEqual(f.stock(),[['A',1000,0],['B',300,0],['C',600,0]]);assert.equal(f.free(f.a,'A'),600);
      assert.equal(f.ledgerCount(),0);assert.equal(await f.ledger.readPoolOrderReservation(f.db,'sql-fail'),null);
      f.raw.exec('DROP TRIGGER fixture_reject');
      f.order('r1',60);f.order('r2',60);
      const results=await Promise.allSettled([f.ledger.reservePoolOrderCandidate(f.db,'r1','admin'),f.ledger.reservePoolOrderCandidate(f.db,'r2','admin')]);
      assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
      assert.deepEqual(f.stock(),[['A',1000,180],['B',300,60],['C',600,120]]);
      assert.equal(f.free(f.a,'B'),40);assert.equal(f.ledgerCount(),3);
    }finally{f.raw.close();}
  });
  it('blocks old ledger overlap and recovers ambiguous committed reserve timeout',async()=>{
    const f=await fixture();
    try{
      f.raw.exec("INSERT INTO stock_movements_ledger(id,idempotency_key,sku,shop_id,order_sn,movement_type,delta_physical,delta_reserved,physical_after,reserved_after,operator_id,created_at) VALUES('old','old','A','shop-1','sn-old','RESERVE',0,1,1000,1,'old',1)");
      await f.activate();
      f.order('old');
      await assert.rejects(f.ledger.reservePoolOrderCandidate(f.db,'old','admin'),/ORDER_LEGACY_MOVEMENT_EXISTS/);
      f.order('new');
      const wrapped={...f.db,prepare(sql:string){
        const stmt=f.db.prepare(sql);
        if(!sql.includes('INSERT INTO inventory_order_reservations('))return stmt;
        return {...stmt,bind(...args:unknown[]){const bound=stmt.bind(...args);return {...bound,async run(){await bound.run();throw new Error('fixture committed timeout');}};}};
      }};
      const recovered=await f.ledger.reservePoolOrderCandidate(wrapped,'new','admin');
      assert.equal(recovered.replayed,true);assert.equal(recovered.reservation.state,'RESERVED');
      assert.equal(f.ledgerCount(),4);assert.equal(f.free(f.a,'A'),594);
    }finally{f.raw.close();}
  });

  it('receives partial inspected returns into original pool, tracks damage, then completes without over-restock',async()=>{
    const f=await fixture();
    try{
      await f.activate();f.order('ret');
      await f.ledger.reservePoolOrderCandidate(f.db,'ret','admin');
      f.raw.exec("UPDATE orders SET warehouse_status='CHO_GIAO_HANG' WHERE id='ret'");
      await f.ledger.transitionPoolOrderCandidate(f.db,'ret','FULFILL','admin');
      const input={receiptRef:'parcel-1',inspected:true,components:[{masterSku:'A',sellable:2,damaged:1},{masterSku:'C',sellable:0,damaged:1}]};
      await assert.rejects(f.ledger.receivePoolReturnCandidate(f.db,'ret',input,'admin'),/ORDER_RETURN_NOT_ELIGIBLE/);
      f.raw.exec("UPDATE orders SET status='REFUNDED' WHERE id='ret'");
      await assert.rejects(f.ledger.receivePoolReturnCandidate(f.db,'ret',input,'admin'),/ORDER_RETURN_NOT_ELIGIBLE/);
      f.raw.exec("UPDATE orders SET status='RETURNED' WHERE id='ret'");
      await f.pool.assignShop(f.db,{channel:'shopee',shopId:'shop-1',poolId:f.b,expectedVersion:1,operationId:'move'},'admin');
      assert.equal((await f.ledger.readPoolReturnProgress(f.db,'ret'))?.state,'NOT_RECEIVED');
      const rec=await f.ledger.receivePoolReturnCandidate(f.db,'ret',input,'admin');
      assert.equal(rec.poolId,f.a);assert.equal(rec.replayed,false);
      assert.deepEqual(f.stock(),[['A',996,0],['B',298,0],['C',596,0]]);
      assert.equal(f.free(f.a,'A'),596);assert.equal(f.free(f.b,'A'),300);
      const progress=await f.ledger.readPoolReturnProgress(f.db,'ret');
      assert.equal(progress?.state,'PARTIAL_RECEIVED');
      assert.deepEqual(progress?.components,[{masterSku:'A',shipped:6,sellable:2,damaged:1,remaining:3},{masterSku:'B',shipped:2,sellable:0,damaged:0,remaining:2},{masterSku:'C',shipped:4,sellable:0,damaged:1,remaining:3}]);
      assert.equal((await f.ledger.receivePoolReturnCandidate(f.db,'ret',{...input,components:[...input.components].reverse()},'admin')).replayed,true);
      await assert.rejects(f.ledger.receivePoolReturnCandidate(f.db,'ret',{...input,components:[{masterSku:'A',sellable:3,damaged:0}]},'admin'),/RETURN_RECEIPT_CONFLICT/);
      await assert.rejects(f.ledger.receivePoolReturnCandidate(f.db,'ret',{...input,receiptRef:'over',components:[{masterSku:'A',sellable:4,damaged:0}]},'admin'),/RETURN_EXCEEDS_SHIPPED/);
      await f.ledger.receivePoolReturnCandidate(f.db,'ret',{receiptRef:'parcel-2',inspected:true,components:[{masterSku:'A',sellable:3,damaged:0},{masterSku:'B',sellable:2,damaged:0},{masterSku:'C',sellable:3,damaged:0}]},'admin');
      assert.equal((await f.ledger.readPoolReturnProgress(f.db,'ret'))?.state,'FULL_RECEIVED');
      assert.deepEqual(f.stock(),[['A',999,0],['B',300,0],['C',599,0]]);
      assert.equal(f.free(f.a,'A'),599);assert.equal(f.free(f.a,'C'),399);
      assert.equal(f.ledgerCount(),10);
      await assert.rejects(f.ledger.receivePoolReturnCandidate(f.db,'ret',{...input,receiptRef:'third'},'admin'),/RETURN_EXCEEDS_SHIPPED/);
    }finally{f.raw.close();}
  });
  it('requires inspection and shipment; rejects wrong SKU, rolls back a mixed receipt on ledger failure, and recovers timeout',async()=>{
    const f=await fixture();
    try{
      await f.activate();f.order('ret');
      await f.ledger.reservePoolOrderCandidate(f.db,'ret','admin');
      const input={receiptRef:'parcel',inspected:true,components:[{masterSku:'A',sellable:1,damaged:0},{masterSku:'B',sellable:1,damaged:0}]};
      await assert.rejects(f.ledger.receivePoolReturnCandidate(f.db,'ret',{...input,inspected:false},'admin'),/INVALID_RETURN_RECEIPT/);
      f.raw.exec("UPDATE orders SET status='RETURNED' WHERE id='ret'");
      await assert.rejects(f.ledger.receivePoolReturnCandidate(f.db,'ret',input,'admin'),/ORDER_RETURN_NOT_ELIGIBLE/);
      f.raw.exec("UPDATE orders SET status='SHIPPED',warehouse_status='CHO_GIAO_HANG' WHERE id='ret'");
      await f.ledger.transitionPoolOrderCandidate(f.db,'ret','FULFILL','admin');
      f.raw.exec("UPDATE orders SET status='RETURNED' WHERE id='ret'");
      await assert.rejects(f.ledger.receivePoolReturnCandidate(f.db,'ret',{...input,components:[{masterSku:'unknown',sellable:1,damaged:0}]},'admin'),/RETURN_EXCEEDS_SHIPPED/);
      await assert.rejects(f.ledger.receivePoolReturnCandidate(f.db,'ret',{...input,components:[input.components[0],input.components[0]]},'admin'),/RETURN_COMPONENT_INVALID/);
      const before=f.stock();
      f.raw.exec("CREATE TRIGGER reject_return BEFORE INSERT ON stock_movements_ledger WHEN NEW.movement_type='RETURN_RESTOCK' AND NEW.sku='B' BEGIN SELECT RAISE(ABORT,'fixture return failure'); END");
      await assert.rejects(f.ledger.receivePoolReturnCandidate(f.db,'ret',input,'admin'),/fixture return failure/);
      assert.deepEqual(f.stock(),before);assert.equal(f.free(f.a,'A'),594);
      assert.equal(f.raw.prepare('SELECT COUNT(*) AS n FROM inventory_order_return_receipts').get()?.n,0);
      f.raw.exec('DROP TRIGGER reject_return');
      const wrapped={...f.db,prepare(sql:string){
        const stmt=f.db.prepare(sql);if(!sql.includes('INSERT INTO inventory_order_return_receipts('))return stmt;
        return {...stmt,bind(...args:unknown[]){const bound=stmt.bind(...args);return {...bound,async run(){await bound.run();throw Error('committed timeout');}};}};
      }};
      const rec=await f.ledger.receivePoolReturnCandidate(wrapped,'ret',input,'admin');
      assert.equal(rec.replayed,true);
      assert.deepEqual(f.stock(),[['A',995,0],['B',299,0],['C',596,0]]);
      assert.equal(f.ledgerCount(),8);
    }finally{f.raw.close();}
  });
  it('serializes competing partial receipts and counts damaged units toward the original shipped cap',async()=>{
    const f=await fixture();
    try{
      await f.activate();f.order('ret');
      await f.ledger.reservePoolOrderCandidate(f.db,'ret','admin');
      f.raw.exec("UPDATE orders SET warehouse_status='CHO_GIAO_HANG' WHERE id='ret'");
      await f.ledger.transitionPoolOrderCandidate(f.db,'ret','FULFILL','admin');
      f.raw.exec("UPDATE orders SET status='RETURNED' WHERE id='ret'");
      const make=(receiptRef:string)=>({receiptRef,inspected:true,components:[{masterSku:'A',sellable:2,damaged:2}]});
      const results=await Promise.allSettled([f.ledger.receivePoolReturnCandidate(f.db,'ret',make('p1'),'admin'),f.ledger.receivePoolReturnCandidate(f.db,'ret',make('p2'),'admin')]);
      assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
      assert.equal((await f.ledger.readPoolReturnProgress(f.db,'ret'))?.components[0].remaining,2);
      assert.deepEqual(f.stock(),[['A',996,0],['B',298,0],['C',596,0]]);
      assert.equal(f.ledgerCount(),7);
    }finally{f.raw.close();}
  });


  it('blocks legacy canonical stock and ledger writes only after activation',async()=>{
    const f=await fixture();
    try{
      f.raw.exec("UPDATE inventory SET stock_quantity=1001 WHERE sku='A'");
      f.raw.exec("UPDATE inventory SET stock_quantity=1000 WHERE sku='A'");
      await f.activate();
      const before=f.stock();
      for(const sql of [
        "UPDATE inventory SET stock_quantity=999 WHERE sku='A'",
        "UPDATE inventory SET reserved_quantity=1 WHERE sku='A'",
        "DELETE FROM inventory WHERE sku='A'",
        "INSERT INTO inventory SELECT * FROM inventory WHERE sku='A'",
        "INSERT INTO stock_movements_ledger(id,idempotency_key,sku,shop_id,order_sn,movement_type,delta_physical,delta_reserved,physical_after,reserved_after,operator_id,created_at) VALUES('legacy','legacy','A','shop-1','sn-old','RESERVE',0,1,1000,1,'old',1)"
      ]) assert.throws(()=>f.raw.exec(sql),/POOL_LEGACY_WRITE_BLOCKED/);
      f.raw.exec("UPDATE inventory SET min_stock_alert=19 WHERE sku='A'");
      assert.equal(f.raw.prepare("SELECT min_stock_alert AS n FROM inventory WHERE sku='A'").get()?.n,19);
      assert.deepEqual(f.stock(),before);assert.equal(f.ledgerCount(),0);
      f.order('guard');
      await f.ledger.reservePoolOrderCandidate(f.db,'guard','admin');
      assert.throws(()=>f.raw.exec("UPDATE stock_movements_ledger SET delta_reserved=0"),/POOL_LEGACY_WRITE_BLOCKED/);
      assert.throws(()=>f.raw.exec("DELETE FROM stock_movements_ledger"),/POOL_LEGACY_WRITE_BLOCKED/);
      assert.throws(()=>f.raw.exec("UPDATE inventory_pool_runtime SET enabled=0 WHERE singleton=1"),/POOL_RUNTIME_RECONCILIATION_REQUIRED/);
      assert.throws(()=>f.raw.exec("DELETE FROM inventory_pool_runtime"),/POOL_RUNTIME_RECONCILIATION_REQUIRED/);
      assert.equal(f.raw.prepare('SELECT COUNT(*) AS n FROM inventory_pool_write_scope').get()?.n,0);
      assert.equal(f.ledgerCount(),3);
    }finally{f.raw.close();}
  });
  it('rolls back the writer scope on failure and closes it after reserve, fulfill and return',async()=>{
    const f=await fixture();
    try{
      await f.activate();f.order('guard');
      const scope=()=>f.raw.prepare('SELECT COUNT(*) AS n FROM inventory_pool_write_scope').get()?.n;
      f.raw.exec("CREATE TRIGGER scope_fixture_reject BEFORE INSERT ON stock_movements_ledger WHEN NEW.sku='C' BEGIN SELECT RAISE(ABORT,'scope fixture failure'); END");
      await assert.rejects(f.ledger.reservePoolOrderCandidate(f.db,'guard','admin'),/scope fixture failure/);
      assert.equal(scope(),0);
      assert.throws(()=>f.raw.exec("UPDATE inventory SET stock_quantity=1 WHERE sku='A'"),/POOL_LEGACY_WRITE_BLOCKED/);
      f.raw.exec('DROP TRIGGER scope_fixture_reject');
      await f.ledger.reservePoolOrderCandidate(f.db,'guard','admin');
      assert.equal(scope(),0);
      f.raw.exec("UPDATE orders SET warehouse_status='CHO_GIAO_HANG' WHERE id='guard'");
      await f.ledger.transitionPoolOrderCandidate(f.db,'guard','FULFILL','admin');
      assert.equal(scope(),0);
      f.raw.exec("UPDATE orders SET status='RETURNED' WHERE id='guard'");
      await f.ledger.receivePoolReturnCandidate(f.db,'guard',{receiptRef:'parcel-guard',inspected:true,components:[{masterSku:'A',sellable:1,damaged:0}]},'admin');
      assert.equal(scope(),0);assert.deepEqual(f.stock(),[['A',995,0],['B',298,0],['C',596,0]]);
      assert.throws(()=>f.raw.exec("UPDATE inventory SET reserved_quantity=1 WHERE sku='A'"),/POOL_LEGACY_WRITE_BLOCKED/);
    }finally{f.raw.close();}
  });
});

describe('R39 canonical catalog storage and checkpoint',()=>{
  function fixture(){
    const raw=new DatabaseSync(':memory:');
    raw.exec('PRAGMA foreign_keys=ON');
    const dir=new URL('../../services/app/migrations/',import.meta.url);
    for(const file of readdirSync(dir).filter(f=>f.endsWith('.sql')).sort())raw.exec(readFileSync(new URL(file,dir),'utf8'));
    raw.exec("INSERT INTO shops(id,channel,shop_id,shop_name,created_at,updated_at) VALUES ('s1','shopee','shop-1','Fixture',1,1),('s2','lazada','shop-1','Fixture',1,1),('s3','tiktok','shop-1','Fixture',1,1); INSERT INTO inventory(id,sku,product_name,stock_quantity,reserved_quantity,updated_at) VALUES('a','A','A',600,30,1)");
    return {raw,db:createD1(raw),service:new SkuMappingService()};
  }
  const variant=(id='1',sku:string|null='A',stock=10)=>({externalItemId:'101',externalVariantId:id,externalSku:sku,title:'Fixture',variantName:null,price:0,stockQuantity:stock,stockSource:'SHOPEE_AVAILABLE' as const,status:'NORMAL',imageUrl:'https://example.test/item.png'});
  const page=(products=[variant()],hasMore=false)=>({channelId:'shopee' as const,shopId:'shop-1',products,hasMore,...(hasMore?{nextCursor:'10'}:{})});
  it('persists exact variants, keeps physical stock unchanged, skips unchanged rows and exposes mapping state',async()=>{
    const f=fixture();try{
      const first=await f.service.saveCatalogPage(f.db,page([variant(),variant('2',null,0)]),{operationId:'one',expectedRevision:0,cursor:null});
      assert.equal(first.revision,1);assert.equal(first.completed,true);
      f.raw.exec('UPDATE inventory_catalog_variants SET changed_at=1');
      const again=await f.service.saveCatalogPage(f.db,page([variant('2',null,0),variant()]),{operationId:'two',expectedRevision:1,cursor:null});
      assert.equal(again.revision,2);
      assert.deepEqual(f.raw.prepare('SELECT changed_at FROM inventory_catalog_variants ORDER BY variant_id').all().map(r=>r.changed_at),[1,1]);
      const replay=await f.service.saveCatalogPage(f.db,page([variant(),variant('2',null,0)]),{operationId:'two',expectedRevision:1,cursor:null});
      assert.equal(replay.replayed,true);
      await assert.rejects(f.service.saveCatalogPage(f.db,page([variant('1','A',99)]),{operationId:'two',expectedRevision:1,cursor:null}),/Operation already used/);
      await f.service.saveCatalogPage(f.db,page([variant('1','A',99),variant('2',null,0)]),{operationId:'three',expectedRevision:2,cursor:null});
      const times=f.raw.prepare('SELECT changed_at FROM inventory_catalog_variants ORDER BY variant_id').all();
      assert.ok(Number(times[0].changed_at)>1);assert.equal(times[1].changed_at,1);
      await f.service.saveVariantRecipe(f.db,{channel:'shopee',shopId:'shop-1',itemId:'101',variantId:'1',expectedVersion:0,operationId:'draft',components:[{masterSku:'A',quantity:1}]},'admin');
      const list=await f.service.listCatalogVariants(f.db,{channel:'shopee',shopId:'shop-1',limit:1});
      assert.equal(list.items[0].mappingState,'DRAFT');assert.equal(list.items[0].stockQuantity,99);assert.equal(list.items[0].imageUrl,'https://example.test/item.png');
      const last=await f.service.listCatalogVariants(f.db,{channel:'shopee',shopId:'shop-1',...list.nextCursor!,limit:1});
      assert.equal(last.items[0].externalSku,null);assert.equal(last.items[0].stockQuantity,0);assert.equal(last.items[0].mappingState,'PENDING_MAPPING');assert.equal(last.nextCursor,null);
      assert.equal(f.raw.prepare("SELECT stock_quantity FROM inventory WHERE sku='A'").get()?.stock_quantity,600);
      assert.equal(f.raw.prepare('SELECT COUNT(*) n FROM inventory_active_recipe_versions').get()?.n,0);
    }finally{f.raw.close();}
  });
  it('scopes checkpoints by channel and shop, rejects invalid cursor or duplicate keys, rolls back page failures',async()=>{
    const f=fixture();try{
      const first=await f.service.saveCatalogPage(f.db,page([variant()],true),{operationId:'p1',expectedRevision:0,cursor:null});
      assert.equal(first.nextCursor,'10');assert.equal(first.completed,false);
      const resume=await f.service.getCatalogCheckpoint(f.db,{channel:'shopee',shopId:'shop-1'});
      assert.equal(resume.revision,1);assert.equal(resume.nextCursor,'10');assert.equal(resume.completed,false);
      await assert.rejects(f.service.saveCatalogPage(f.db,page(),{operationId:'stale',expectedRevision:1,cursor:null}),/checkpoint/i);
      await assert.rejects(f.service.saveCatalogPage(f.db,page([variant(),variant()]),{operationId:'dup',expectedRevision:1,cursor:'10'}),/Invalid catalog/);
      await assert.rejects(f.service.saveCatalogPage(f.db,{...page(),shopId:'unknown'},{operationId:'wrong',expectedRevision:0,cursor:null}),/Canonical shop/);
      f.raw.exec("CREATE TRIGGER fixture_catalog_fail BEFORE INSERT ON inventory_catalog_variants WHEN NEW.variant_id='3' BEGIN SELECT RAISE(ABORT,'fixture failure'); END");
      await assert.rejects(f.service.saveCatalogPage(f.db,page([variant('3')]),{operationId:'p2',expectedRevision:1,cursor:'10'}),/fixture failure/);
      assert.equal(f.raw.prepare('SELECT revision FROM inventory_catalog_checkpoints').get()?.revision,1);
      assert.equal(f.raw.prepare('SELECT COUNT(*) n FROM inventory_catalog_page_receipts').get()?.n,1);
      f.raw.exec('DROP TRIGGER fixture_catalog_fail');
      const timeoutDb=createD1(f.raw,{failBatch:false,throwAfterCommitWhen:sqls=>sqls.some(x=>x.includes('INSERT INTO inventory_catalog_page_receipts'))});
      const recovered=await f.service.saveCatalogPage(timeoutDb,page([variant('3')]),{operationId:'p2',expectedRevision:1,cursor:'10'});
      assert.equal(recovered.replayed,true);assert.equal(recovered.revision,2);
      assert.equal((await f.service.getCatalogCheckpoint(f.db,{channel:'shopee',shopId:'shop-1'})).completed,true);
      const lazada={...page(),channelId:'lazada' as const,products:[{...variant(),stockSource:'LAZADA_REPORTED' as const}]};
      await f.service.saveCatalogPage(f.db,lazada,{operationId:'p1',expectedRevision:0,cursor:null});
      assert.equal((await f.service.listCatalogVariants(f.db,{channel:'lazada',shopId:'shop-1'})).items.length,1);
      assert.equal((await f.service.listCatalogVariants(f.db,{channel:'shopee',shopId:'shop-1'})).items.length,2);
      assert.equal(f.raw.prepare('SELECT COUNT(*) n FROM inventory_catalog_checkpoints').get()?.n,2);
    }finally{f.raw.close();}
  });

  it('serves authenticated catalog and one-page sync with server-owned auth and checkpoint',async()=>{
    const f=fixture();try{
      const forbidden=new Error('forbidden');
      let authCalls=0,fetchCalls=0,mode='ok';
      const cursors:Array<string|undefined>=[];
      const app=new Hono();
      app.use('*',async(c,next)=>{
        const role=c.req.header('X-Test-Role');
        if(role)c.set('staffClaims',{role,sub:'fixture-admin',allowedShopIds:[]});
        await next();
      });
      app.route('/api/v1/inventory',createInventoryRoutes({
        ledgerService:{} as any,skuMappingService:f.service,
        connectorRegistry:{has:()=>true,resolve:()=>({async fetchProducts(_auth:unknown,cursor?:string){
          fetchCalls++;cursors.push(cursor);
          if(mode==='provider-fail')throw Error('signed-url fixture secret');
          if(mode==='wrong-page')return {...page(),shopId:'wrong'};
          return cursor===undefined?page([variant()],true):page([variant('2')]);
        }})} as any,
        async resolveCatalogAuth(_c,key){
          authCalls++;return {channelId:key.channel,shopId:mode==='wrong-auth'?'wrong':key.shopId,
            credentials:{channelId:key.channel,shopId:key.shopId}} as any;
        },
        enforceRbac(c,options){if(!options.allowedRoles?.includes(c.get('staffClaims')!.role))throw forbidden;},
        isForbiddenError:err=>err===forbidden
      }));
      const base='/api/v1/inventory/catalog';
      const get=(suffix:string,role='ADMIN',db=f.db)=>app.request(base+suffix,{headers:{'X-Test-Role':role}},{DB:db});
      const payload={channel:'shopee',shopId:'shop-1',expectedRevision:0};
      const sync=(body:unknown=payload,role='ADMIN')=>app.request(base+'/sync-page',{method:'POST',headers:{'X-Test-Role':role,'Content-Type':'application/json'},body:JSON.stringify(body)},{DB:f.db});
      assert.equal((await get('?channel=shopee&shopId=shop-1','')).status,401);
      assert.equal((await get('/checkpoint?channel=shopee&shopId=shop-1','PACKER')).status,403);
      assert.equal((await sync(payload,'PACKER')).status,403);
      assert.equal((await sync({...payload,products:[variant()]})).status,400);
      assert.equal((await sync({...payload,authContext:{}})).status,400);
      assert.equal((await sync({...payload,channel:'tiktok'})).status,503);
      assert.equal((await sync({...payload,shopId:'missing'})).status,404);
      assert.equal(authCalls,0);assert.equal(fetchCalls,0);
      mode='wrong-auth';assert.equal((await sync()).status,503);assert.equal(fetchCalls,0);
      mode='provider-fail';const bad=await sync();assert.equal(bad.status,503);assert.doesNotMatch(await bad.text(),/fixture secret/);
      mode='wrong-page';assert.equal((await sync()).status,409);
      mode='ok';const first=await sync();assert.equal(first.status,200);assert.equal(first.headers.get('cache-control'),'no-store');
      assert.equal((await first.json() as any).data.nextCursor,'10');
      const before=authCalls;assert.equal((await sync()).status,409);assert.equal(authCalls,before);
      const resumed=await sync({...payload,expectedRevision:1});assert.equal(resumed.status,200);
      assert.equal((await resumed.json() as any).data.completed,true);assert.equal(cursors.at(-1),'10');
      const cp=await get('/checkpoint?channel=shopee&shopId=shop-1');assert.equal((await cp.json() as any).data.revision,2);
      const list=await get('?channel=shopee&shopId=shop-1&limit=1');
      assert.equal(list.status,200);assert.equal((await list.json() as any).data.items.length,1);
      assert.equal((await sync({...payload,expectedRevision:2})).status,409);
      assert.equal((await sync({...payload,expectedRevision:2,restart:true})).status,200);
      assert.equal(cursors.at(-1),undefined);
      assert.equal(f.raw.prepare("SELECT stock_quantity FROM inventory WHERE sku='A'").get()?.stock_quantity,600);
    }finally{f.raw.close();}
  });


  it('projects exact single-SKU catalog thumbnails for only the requested inventory page, never a combo or obsolete draft',async()=>{
    const f=fixture();try{
      f.raw.exec("INSERT INTO inventory(id,sku,product_name,stock_quantity,reserved_quantity,updated_at) VALUES('b','B','B',200,0,2),('c','C','C',300,0,3)");
      await f.service.saveCatalogPage(f.db,page([
        {...variant('1'),imageUrl:'https://example.test/a.png'},
        {...variant('2'),imageUrl:'https://example.test/combo.png'},
        {...variant('3'),imageUrl:'https://example.test/multipack.png'},
        {...variant('4'),imageUrl:'https://example.test/old.png'},
        {...variant('5'),externalSku:'C',imageUrl:'https://example.test/unmapped.png'}
      ]),{operationId:'photos',expectedRevision:0,cursor:null});
      const recipe=(variantId:string,components:Array<{masterSku:string;quantity:number}>,version=0)=>f.service.saveVariantRecipe(f.db,{channel:'shopee',shopId:'shop-1',itemId:'101',variantId,expectedVersion:version,operationId:'map-'+variantId+'-'+version,components},'admin');
      const single=await recipe('1',[{masterSku:'A',quantity:1}]);
      await recipe('2',[{masterSku:'A',quantity:1},{masterSku:'B',quantity:1}]);
      await recipe('3',[{masterSku:'B',quantity:2}]);
      await recipe('4',[{masterSku:'B',quantity:1}]);
      await recipe('4',[{masterSku:'B',quantity:2}],1);
      const ledger=new InventoryLedgerService();
      const first=await ledger.listProducts(f.db,{limit:1});
      assert.equal(first.items.length,1);assert.equal(first.items[0].sku,'C');assert.equal(first.items[0].image_url,null);
      const all=await ledger.listProducts(f.db,{limit:10});
      const bySku=new Map(all.items.map(v=>[v.sku,v]));
      assert.equal(bySku.get('A')?.image_url,'https://example.test/a.png');
      assert.equal(bySku.get('A')?.image_source?.recipeState,'DRAFT');
      assert.equal(bySku.get('B')?.image_url,null);
      assert.equal(bySku.get('C')?.image_url,null);
      assert.equal(bySku.get('A')?.stock_quantity,600);
      f.raw.prepare('INSERT INTO inventory_active_recipe_versions VALUES(?,?,?,?,?)').run('shopee','shop-1','101','1',single.recipe.id);
      await recipe('1',[{masterSku:'C',quantity:1}],1);
      const active=await ledger.listProducts(f.db,{search:'A'});
      assert.equal(active.items[0].image_url,'https://example.test/a.png');
      assert.equal(active.items[0].image_source?.recipeState,'ACTIVE');
      const other=await ledger.listProducts(f.db,{search:'C'});
      assert.equal(other.items[0].image_url,null);
      f.raw.exec('DROP TABLE inventory_catalog_variants');
      const legacy=await ledger.listProducts(f.db,{search:'A'});
      assert.equal(legacy.items[0].image_url,null);assert.equal(legacy.items[0].stock_quantity,600);
    }finally{f.raw.close();}
  });

});

describe('R39 pool lifecycle, catalog stale/activation, 4-tier thumbnails, pool fanout & EXPLAIN QUERY PLAN', () => {
  function fullFixture() {
    const raw = new DatabaseSync(':memory:');
    raw.exec('PRAGMA foreign_keys=ON');
    const dir = new URL('../../services/app/migrations/', import.meta.url);
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
      raw.exec(readFileSync(new URL(file, dir), 'utf8'));
    }
    raw.exec(`
      INSERT INTO inventory(id,sku,product_name,stock_quantity,reserved_quantity,min_stock_alert,cost_price,selling_price,updated_at)
      VALUES
        ('inv_a','SKU_A','San pham A',1000,0,10,50000,100000,100),
        ('inv_b','SKU_B','San pham B',500,0,10,40000,80000,90),
        ('inv_c','SKU_C','San pham C',200,0,10,30000,60000,80),
        ('inv_d','SKU_D','San pham D',150,0,10,20000,40000,70);
      INSERT INTO inventory_products(id,sku,status,unit_price,cost_price,safety_buffer,updated_at)
      VALUES
        ('prod_a','SKU_A','ACTIVE',100000,50000,5,100),
        ('prod_b','SKU_B','ACTIVE',80000,40000,10,90),
        ('prod_c','SKU_C','ACTIVE',60000,30000,0,80),
        ('prod_d','SKU_D','ACTIVE',40000,20000,0,70);
      INSERT INTO shops(id,channel,shop_id,shop_name,created_at,updated_at)
      VALUES
        ('s_sp1','shopee','shop-sp-1','Shopee 1',1,1),
        ('s_lz1','lazada','shop-lz-1','Lazada 1',1,1),
        ('s_tt1','tiktok','shop-tt-1','TikTok 1',1,1);
    `);
    const db = createD1(raw);
    const skuMapping = new SkuMappingService();
    const poolService = new InventoryPoolService();
    const ledger = new InventoryLedgerService(skuMapping);
    const inventoryService = new InventoryService(skuMapping);
    const app = new Hono<any>();
    const forbidden = new Error('FORBIDDEN');
    app.use('/api/v1/inventory/*', async (c, next) => {
      const role = c.req.header('X-Test-Role');
      if (role) {
        c.set('staffClaims', {
          sub: 'owner-admin',
          role: role as any,
          allowedShopIds: ['*'],
        });
      }
      await next();
    });
    app.route(
      '/api/v1/inventory',
      createInventoryRoutes({
        ledgerService: ledger,
        skuMappingService: skuMapping,
        inventoryService,
        enforceRbac(c, options) {
          if (!options.allowedRoles?.includes(c.get('staffClaims')!.role)) throw forbidden;
        },
        isForbiddenError: (err) => err === forbidden,
      })
    );
    return { raw, db, skuMapping, poolService, ledger, inventoryService, app };
  }

  it('enforces pool rename/archive lifecycle (409 POOL_IN_USE & POOL_NAME_CONFLICT), hides archived pools by default, and filters ledger by poolId', async () => {
    const f = fullFixture();
    try {
      const req = (method: string, path: string, body?: unknown, role = 'ADMIN') =>
        f.app.request(
          '/api/v1/inventory' + path,
          {
            method,
            headers: { 'X-Test-Role': role, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
            ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          },
          { DB: f.db }
        );

      const c1 = (await (await req('POST', '/pools', { name: 'Kho Chinh', operationId: 'op-p1' })).json()) as any;
      const c2 = (await (await req('POST', '/pools', { name: 'Kho Phu', operationId: 'op-p2' })).json()) as any;
      const p1 = c1.data.pool.id;
      const p2 = c2.data.pool.id;

      // Rename pool + replay + conflict + audit log
      const renamed = await req('PATCH', `/pools/${p1}`, { name: 'Kho Ha Noi' });
      assert.equal(renamed.status, 200);
      assert.equal(((await renamed.json()) as any).data.pool.name, 'Kho Ha Noi');
      const replayRename = await req('PATCH', `/pools/${p1}`, { name: 'Kho Ha Noi' });
      assert.equal(replayRename.status, 200);
      assert.equal(((await replayRename.json()) as any).data.replayed, true);
      const conflictRename = await req('PATCH', `/pools/${p1}`, { name: 'kho phu' });
      assert.equal(conflictRename.status, 409);
      assert.equal(((await conflictRename.json()) as any).error.details.inventoryCode, 'POOL_NAME_CONFLICT');
      const auditRename = f.raw
        .prepare("SELECT COUNT(*) as cnt FROM audit_logs WHERE action='INVENTORY_POOL_RENAME' AND target_id=?")
        .get(p1) as any;
      assert.equal(auditRename.cnt, 1);

      // Allocate stock into p1 -> archive must fail closed 409 POOL_IN_USE
      await f.poolService.transfer(
        f.db,
        { masterSku: 'SKU_A', fromPoolId: null, toPoolId: p1, quantity: 600, operationId: 'tr-1' },
        'owner-admin'
      );
      const archWithBal = await req('POST', `/pools/${p1}/archive`);
      assert.equal(archWithBal.status, 409);
      assert.equal(((await archWithBal.json()) as any).error.details.inventoryCode, 'POOL_IN_USE');

      // Clear balance, assign shop -> archive must still fail closed 409 POOL_IN_USE
      await f.poolService.transfer(
        f.db,
        { masterSku: 'SKU_A', fromPoolId: p1, toPoolId: null, quantity: 600, operationId: 'tr-clear' },
        'owner-admin'
      );
      await f.poolService.assignShop(
        f.db,
        { channel: 'shopee', shopId: 'shop-sp-1', poolId: p1, expectedVersion: 0, operationId: 'asg-1' },
        'owner-admin'
      );
      const archWithShop = await req('POST', `/pools/${p1}/archive`);
      assert.equal(archWithShop.status, 409);
      assert.equal(((await archWithShop.json()) as any).error.details.inventoryCode, 'POOL_IN_USE');

      // Unassign shop, but create an open RESERVED reservation on p1 -> archive must fail closed 409 POOL_IN_USE
      await f.poolService.assignShop(
        f.db,
        { channel: 'shopee', shopId: 'shop-sp-1', poolId: null, expectedVersion: 1, operationId: 'asg-2' },
        'owner-admin'
      );
      await f.poolService.transfer(
        f.db,
        { masterSku: 'SKU_A', fromPoolId: null, toPoolId: p1, quantity: 100, operationId: 'tr-res' },
        'owner-admin'
      );
      await f.poolService.assignShop(
        f.db,
        { channel: 'shopee', shopId: 'shop-sp-1', poolId: p1, expectedVersion: 2, operationId: 'asg-3' },
        'owner-admin'
      );
      const v1 = await f.skuMapping.saveVariantRecipe(
        f.db,
        {
          channel: 'shopee',
          shopId: 'shop-sp-1',
          itemId: 'item-1',
          variantId: 'var-1',
          expectedVersion: 0,
          operationId: 'rec-1',
          components: [{ masterSku: 'SKU_A', quantity: 1 }],
        },
        'owner-admin'
      );
      await f.skuMapping.activateVariantRecipe(
        f.db,
        { channel: 'shopee', shopId: 'shop-sp-1', itemId: 'item-1', variantId: 'var-1', version: v1.recipe.version },
        'owner-admin'
      );
      await f.poolService.assignShop(
        f.db,
        { channel: 'lazada', shopId: 'shop-lz-1', poolId: null, expectedVersion: 0, operationId: 'asg-lz-null' },
        'owner-admin'
      );
      await f.poolService.assignShop(
        f.db,
        { channel: 'tiktok', shopId: 'shop-tt-1', poolId: null, expectedVersion: 0, operationId: 'asg-tt-null' },
        'owner-admin'
      );
      const archReady = await checkPoolRuntimeActivationReadiness(f.db);
      assert.equal(archReady.ready, true);
      await activatePoolRuntime(
        f.db,
        {
          confirmed: true,
          operationId: 'act-arch-test',
          approvalRef: 'ARCH-TEST-APPROVAL',
          expectedRevision: archReady.revision,
          expectedReadinessDigest: archReady.readinessDigest,
        },
        'owner-admin'
      );
      f.raw.exec(`
        INSERT INTO orders(id,shop_id,order_sn,channel,status,warehouse_status,total_amount,created_at,updated_at)
        VALUES('ord-arch-1','shop-sp-1','SN-ARCH-1','shopee','READY_TO_SHIP','CHO_XAC_NHAN',10000000,10,10);
        INSERT INTO order_items(id,order_id,order_sn,sku,item_name,quantity,price,created_at,marketplace_item_id,marketplace_variant_id)
        VALUES('oi-arch-1','ord-arch-1','SN-ARCH-1','EXT-A','Item A',100,100000,10,'item-1','var-1');
      `);
      await f.ledger.reservePoolOrderCandidate(f.db, 'ord-arch-1', 'owner-admin');
      // Now p1 free balance = 0, unassign shop, open reservation still RESERVED -> must reject 409 POOL_IN_USE
      await f.poolService.assignShop(
        f.db,
        { channel: 'shopee', shopId: 'shop-sp-1', poolId: null, expectedVersion: 3, operationId: 'asg-4' },
        'owner-admin'
      );
      const archWithOpenRes = await req('POST', `/pools/${p1}/archive`);
      assert.equal(archWithOpenRes.status, 409);
      assert.equal(((await archWithOpenRes.json()) as any).error.details.inventoryCode, 'POOL_IN_USE');

      // Fulfill the reservation -> now p1 has 0 balance, 0 assigned shops, 0 open reservations -> archive succeeds!
      f.raw.exec("UPDATE orders SET warehouse_status='CHO_GIAO_HANG' WHERE id='ord-arch-1'");
      await f.ledger.transitionPoolOrderCandidate(f.db, 'ord-arch-1', 'FULFILL', 'owner-admin');
      const archOk = await req('POST', `/pools/${p1}/archive`);
      assert.equal(archOk.status, 200);
      const archJson = (await archOk.json()) as any;
      assert.equal(archJson.data.pool.archived, true);
      assert.ok(Number(archJson.data.pool.archivedAt) > 0);

      // Default GET /pools excludes archived p1; includeArchived=true shows both
      const activeList = ((await (await req('GET', '/pools')).json()) as any).data.items;
      assert.deepEqual(
        activeList.map((x: any) => x.id),
        [p2]
      );
      const allList = ((await (await req('GET', '/pools?includeArchived=true')).json()) as any).data.items;
      assert.equal(allList.length, 2);

      // Cannot rename, assign shop, or transfer into archived pool
      assert.equal((await req('PATCH', `/pools/${p1}`, { name: 'Blocked' })).status, 409);
      assert.equal(
        (
          await req('PUT', '/shop-pool-assignments', {
            channel: 'shopee',
            shopId: 'shop-sp-1',
            poolId: p1,
            expectedVersion: 4,
            operationId: 'asg-arch-fail',
          })
        ).status,
        409
      );
      assert.equal(
        (
          await req('POST', '/pool-transfers', {
            masterSku: 'SKU_A',
            fromPoolId: null,
            toPoolId: p1,
            quantity: 5,
            operationId: 'tr-arch-fail',
          })
        ).status,
        409
      );

      // GET /ledger?poolId=... returns ONLY rows for p1
      const p1Ledger = ((await (await req('GET', `/ledger?poolId=${encodeURIComponent(p1)}`)).json()) as any).data;
      assert.equal(p1Ledger.length, 2);
      assert.ok(p1Ledger.every((row: any) => row.pool_id === p1));
      const p2Ledger = ((await (await req('GET', `/ledger?poolId=${encodeURIComponent(p2)}`)).json()) as any).data;
      assert.equal(p2Ledger.length, 0);
    } finally {
      f.raw.close();
    }
  });

  it('activates recipes atomically, retires stale catalog rows without deleting master SKUs/snapshots, and enforces 4-tier thumbnail priority', async () => {
    const f = fullFixture();
    try {
      const req = (method: string, path: string, body?: unknown, role = 'ADMIN') =>
        f.app.request(
          '/api/v1/inventory' + path,
          {
            method,
            headers: { 'X-Test-Role': role, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
            ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          },
          { DB: f.db }
        );

      // Save catalog page containing variant imageUrl, item-only itemImageUrl, and a stale variant
      await f.skuMapping.saveCatalogPage(
        f.db,
        {
          channelId: 'shopee',
          shopId: 'shop-sp-1',
          products: [
            {
              externalItemId: '10010',
              externalVariantId: '20010',
              externalSku: 'EXT-A',
              title: 'Item A',
              variantName: 'Red',
              price: 100000,
              stockQuantity: 50,
              stockSource: 'SHOPEE_AVAILABLE',
              status: 'NORMAL',
              imageUrl: 'https://cdn.example.test/variant-a.png',
              itemImageUrl: 'https://cdn.example.test/item-a.png',
            },
            {
              externalItemId: '10020',
              externalVariantId: '20020',
              externalSku: 'EXT-B',
              title: 'Item B',
              variantName: null,
              price: 80000,
              stockQuantity: 30,
              stockSource: 'SHOPEE_AVAILABLE',
              status: 'NORMAL',
              itemImageUrl: 'https://cdn.example.test/item-b-only.png',
            },
            {
              externalItemId: '10030',
              externalVariantId: '20030',
              externalSku: 'EXT-STALE',
              title: 'Deleted Listing',
              variantName: null,
              price: 50000,
              stockQuantity: 0,
              stockSource: 'SHOPEE_AVAILABLE',
              status: 'DELETED',
            },
          ],
          hasMore: false,
        },
        { operationId: 'cat-op-1', expectedRevision: 0, cursor: null }
      );

      // Save draft recipes for 20010 -> SKU_A and 20020 -> SKU_B
      await req('POST', '/recipes', {
        channel: 'shopee',
        shopId: 'shop-sp-1',
        itemId: '10010',
        variantId: '20010',
        expectedVersion: 0,
        operationId: 'draft-a',
        components: [{ masterSku: 'SKU_A', quantity: 1 }],
      });
      await req('POST', '/recipes', {
        channel: 'shopee',
        shopId: 'shop-sp-1',
        itemId: '10020',
        variantId: '20020',
        expectedVersion: 0,
        operationId: 'draft-b',
        components: [{ masterSku: 'SKU_B', quantity: 1 }],
      });

      // Before activation, GET /recipes shows DRAFT
      const beforeAct = ((await (await req('GET', '/recipes?channel=shopee&shopId=shop-sp-1&itemId=10010&variantId=20010')).json()) as any).data;
      assert.equal(beforeAct.state, 'DRAFT');

      // Activate 20010 via POST /recipes/activate -> ACTIVE + idempotent replay
      const act1 = await req('POST', '/recipes/activate', {
        channel: 'shopee',
        shopId: 'shop-sp-1',
        itemId: '10010',
        variantId: '20010',
        version: 1,
      });
      assert.equal(act1.status, 200);
      const act1Json = (await act1.json()) as any;
      assert.equal(act1Json.data.replayed, false);
      assert.equal(act1Json.data.recipe.activationState, 'ACTIVE');
      const actReplay = await req('POST', '/recipes/activate', {
        channel: 'shopee',
        shopId: 'shop-sp-1',
        itemId: '10010',
        variantId: '20010',
        version: 1,
      });
      assert.equal(((await actReplay.json()) as any).data.replayed, true);
      const afterAct = ((await (await req('GET', '/recipes?channel=shopee&shopId=shop-sp-1&itemId=10010&variantId=20010')).json()) as any).data;
      assert.equal(afterAct.state, 'ACTIVE');
      assert.equal(afterAct.activeVersion, 1);

      // Reject activating unknown recipe (404)
      const actMissing = await req('POST', '/recipes/activate', {
        channel: 'shopee',
        shopId: 'shop-sp-1',
        itemId: '99999',
        variantId: '88888',
      });
      assert.equal(actMissing.status, 404);

      // Retire stale/deleted catalog variants via POST /catalog/retire-stale
      const retireRes = await req('POST', '/catalog/retire-stale', {
        channel: 'shopee',
        shopId: 'shop-sp-1',
        includeInactiveStatus: true,
      });
      assert.equal(retireRes.status, 200);
      assert.equal(((await retireRes.json()) as any).data.retiredCount, 1);

      const catAll = ((await (await req('GET', '/catalog?channel=shopee&shopId=shop-sp-1')).json()) as any).data.items;
      const byVar = new Map<string, any>(catAll.map((x: any) => [x.externalVariantId, x]));
      assert.equal(byVar.get('20010').mappingState, 'ACTIVE');
      assert.equal(byVar.get('20020').mappingState, 'DRAFT');
      assert.equal(byVar.get('20030').mappingState, 'STALE');
      assert.equal(byVar.get('20030').listingState, 'RETIRED');
      assert.ok(byVar.get('20030').isStale);

      // includeStale=false hides retired listings; master inventory & active recipe remain intact
      const catActiveOnly = ((await (await req('GET', '/catalog?channel=shopee&shopId=shop-sp-1&includeStale=false')).json()) as any).data.items;
      assert.equal(catActiveOnly.length, 2);
      assert.equal((f.raw.prepare("SELECT stock_quantity FROM inventory WHERE sku='SKU_A'").get() as any).stock_quantity, 1000);
      assert.equal((f.raw.prepare('SELECT COUNT(*) as cnt FROM inventory_active_recipe_versions').get() as any).cnt, 1);

      // Verified order_items fallback for SKU_C (Tier 4), plus unverified placeholder SKU_D excluded
      f.raw.exec(`
        INSERT INTO orders(id,shop_id,order_sn,channel,status,warehouse_status,total_amount,created_at,updated_at)
        VALUES('ord-img-1','shop-sp-1','SN-IMG-1','shopee','READY_TO_SHIP','CHO_XAC_NHAN',100000,50,50);
        INSERT INTO order_items(id,order_id,order_sn,sku,item_name,quantity,price,image_url,created_at,marketplace_item_id,marketplace_variant_id)
        VALUES
          ('oi-c','ord-img-1','SN-IMG-1','SKU_C','San pham C',1,60000,'https://cdn.example.test/order-c.png',50,'ord-item-c','ord-var-c'),
          ('oi-d-bad','ord-img-1','SN-IMG-1','SKU_D','San pham D',1,40000,'http://insecure.example.test/d.png',50,'ord-item-d','ord-var-d');
      `);

      // Verify Tier 2 (CATALOG_VARIANT), Tier 3 (CATALOG_ITEM), Tier 4 (ORDER_ITEM), and null
      const prod1 = ((await (await req('GET', '/products?limit=20')).json()) as any).data.items;
      const pMap1 = new Map<string, any>(prod1.map((x: any) => [x.sku, x]));
      assert.equal(pMap1.get('SKU_A').image_url, 'https://cdn.example.test/variant-a.png');
      assert.equal(pMap1.get('SKU_A').image_source.kind, 'CATALOG_VARIANT');
      assert.equal(pMap1.get('SKU_B').image_url, 'https://cdn.example.test/item-b-only.png');
      assert.equal(pMap1.get('SKU_B').image_source.kind, 'CATALOG_ITEM');
      assert.equal(pMap1.get('SKU_C').image_url, 'https://cdn.example.test/order-c.png');
      assert.equal(pMap1.get('SKU_C').image_source.kind, 'ORDER_ITEM');
      assert.equal(pMap1.get('SKU_D').image_url, null);

      // Tier 1 Owner override via PUT /products/:sku/image (HTTPS + relative assets/* + reject unsafe URLs)
      assert.equal((await req('PUT', '/products/SKU_A/image', { imageUrl: 'http://bad.example/a.png' })).status, 400);
      assert.equal((await req('PUT', '/products/SKU_A/image', { imageUrl: 'javascript:alert(1)' })).status, 400);
      assert.equal((await req('PUT', '/products/SKU_A/image', { imageUrl: 'assets/../secret.png' })).status, 400);
      assert.equal((await req('PUT', '/products/SKU_A/image', { imageUrl: 'https://localhost/a.png' })).status, 400);

      const ov1 = await req('PUT', '/products/SKU_A/image', { imageUrl: 'assets/products/sku-a-owner.webp' });
      assert.equal(ov1.status, 200);
      const ov1Data = ((await ov1.json()) as any).data;
      assert.equal(ov1Data.owner_image_url, 'assets/products/sku-a-owner.webp');
      assert.equal(ov1Data.image_url, 'assets/products/sku-a-owner.webp');
      assert.equal(ov1Data.image_source.kind, 'OWNER_OVERRIDE');

      // Clearing owner override (null) cleanly falls back to Tier 2 (CATALOG_VARIANT)
      const cleared = await req('PUT', '/products/SKU_A/image', { imageUrl: null });
      assert.equal(cleared.status, 200);
      const clearedData = ((await cleared.json()) as any).data;
      assert.equal(clearedData.owner_image_url, null);
      assert.equal(clearedData.image_url, 'https://cdn.example.test/variant-a.png');
      assert.equal(clearedData.image_source.kind, 'CATALOG_VARIANT');
    } finally {
      f.raw.close();
    }
  });

  it('proves activation readiness, pre-existing reservation reconciliation, 1000=600+300+100 pool math, no cross-pool borrow, and gated pool outbound fanout', async () => {
    const f = fullFixture();
    try {
      // 0. Runtime MUST remain disabled by default after migration 0016
      assert.equal((f.raw.prepare('SELECT enabled FROM inventory_pool_runtime WHERE singleton=1').get() as any).enabled, 0);

      const pool1 = (await f.poolService.createPool(f.db, { name: 'Pool 1', operationId: 'p-1' }, 'admin')).pool.id;
      const pool2 = (await f.poolService.createPool(f.db, { name: 'Pool 2', operationId: 'p-2' }, 'admin')).pool.id;
      await f.poolService.transfer(f.db, { masterSku: 'SKU_A', fromPoolId: null, toPoolId: pool1, quantity: 600, operationId: 'alloc-1' }, 'admin');
      await f.poolService.transfer(f.db, { masterSku: 'SKU_A', fromPoolId: null, toPoolId: pool2, quantity: 300, operationId: 'alloc-2' }, 'admin');
      await f.poolService.transfer(f.db, { masterSku: 'SKU_B', fromPoolId: null, toPoolId: pool1, quantity: 200, operationId: 'alloc-b1' }, 'admin');

      // Simulate pre-existing legacy reservation reducing available from 1000 -> 850 (over-allocated by 50)
      await f.ledger.adjustStockAtomic(f.db, {
        idempotencyKey: 'legacy-res-1',
        sku: 'SKU_A',
        deltaPhysical: 0,
        deltaReserved: 150,
        movementType: 'RESERVE',
        shopId: 'shop-sp-1',
        orderSn: 'LEG-ORD-1',
        operatorId: 'system',
      });
      const preCheck = await checkPoolRuntimeActivationReadiness(f.db);
      assert.equal(preCheck.ready, false);
      assert.equal(preCheck.summary.overAllocatedSkusCount, 1);
      assert.equal(preCheck.summary.legacyReservedUnits, 150);
      assert.ok(preCheck.blockers.some((b) => b.code === 'POOL_OVER_ALLOCATED'));

      // Reconcile trims draft over-allocation without touching canonical stock_quantity/reserved_quantity
      const reconciled = await reconcilePreExistingReservations(f.db, { operatorId: 'owner-admin' });
      assert.equal(reconciled.reconciled, true);
      assert.equal(reconciled.adjustedSkus.length, 1);
      assert.equal(reconciled.adjustedSkus[0].excessTrimmed, 50);
      assert.equal(reconciled.verification.totalsPreserved, true);
      const postCheck = await checkPoolRuntimeActivationReadiness(f.db);
      assert.equal(postCheck.summary.overAllocatedSkusCount, 0);
      assert.ok(!postCheck.blockers.some((b) => b.code === 'POOL_OVER_ALLOCATED'));
      assert.equal(postCheck.ready, false);
      assert.ok(postCheck.blockers.some((b) => b.code === 'LEGACY_RESERVED_UNITS_UNRECONCILED'));
      const skuARow = f.raw.prepare("SELECT stock_quantity, reserved_quantity FROM inventory WHERE sku='SKU_A'").get() as any;
      assert.equal(skuARow.stock_quantity, 1000);
      assert.equal(skuARow.reserved_quantity, 150);

      // Release the legacy reservation and restore exact 1000 = 600 + 300 + 100 split
      await f.ledger.adjustStockAtomic(f.db, {
        idempotencyKey: 'legacy-rel-1',
        sku: 'SKU_A',
        deltaPhysical: 0,
        deltaReserved: -150,
        movementType: 'CANCEL_RELEASE',
        shopId: 'shop-sp-1',
        orderSn: 'LEG-ORD-1',
        operatorId: 'system',
      });
      const allocNow = await f.poolService.getAllocation(f.db, 'SKU_A');
      const curP1 = allocNow.allocations.find((a) => a.poolId === pool1)?.quantity ?? 0;
      const curP2 = allocNow.allocations.find((a) => a.poolId === pool2)?.quantity ?? 0;
      if (curP1 < 600) {
        await f.poolService.transfer(f.db, { masterSku: 'SKU_A', fromPoolId: null, toPoolId: pool1, quantity: 600 - curP1, operationId: 'fix-p1' }, 'admin');
      }
      if (curP2 < 300) {
        await f.poolService.transfer(f.db, { masterSku: 'SKU_A', fromPoolId: null, toPoolId: pool2, quantity: 300 - curP2, operationId: 'fix-p2' }, 'admin');
      }

      // Assign Shopee -> Pool 1, Lazada -> Pool 2, TikTok -> Pool 1
      await f.poolService.assignShop(f.db, { channel: 'shopee', shopId: 'shop-sp-1', poolId: pool1, expectedVersion: 0, operationId: 'asg-sp1' }, 'admin');
      await f.poolService.assignShop(f.db, { channel: 'lazada', shopId: 'shop-lz-1', poolId: pool2, expectedVersion: 0, operationId: 'asg-lz1' }, 'admin');
      await f.poolService.assignShop(f.db, { channel: 'tiktok', shopId: 'shop-tt-1', poolId: pool1, expectedVersion: 0, operationId: 'asg-tt1' }, 'admin');

      // Seed catalog + active recipes (single & combo) across shops
      await f.skuMapping.saveCatalogPage(
        f.db,
        {
          channelId: 'shopee',
          shopId: 'shop-sp-1',
          products: [
            { externalItemId: '50101', externalVariantId: '60101', externalSku: 'SP-A', title: 'Single A', variantName: null, price: 100000, stockQuantity: 600, stockSource: 'SHOPEE_AVAILABLE', status: 'NORMAL' },
            { externalItemId: '50102', externalVariantId: '60102', externalSku: 'SP-COMBO', title: 'Combo 2A+1B', variantName: null, price: 250000, stockQuantity: 100, stockSource: 'SHOPEE_AVAILABLE', status: 'NORMAL' },
          ],
          hasMore: false,
        },
        { operationId: 'sp-cat-1', expectedRevision: 0, cursor: null }
      );
      await f.skuMapping.saveCatalogPage(
        f.db,
        {
          channelId: 'lazada',
          shopId: 'shop-lz-1',
          products: [
            { externalItemId: '50201', externalVariantId: '60201', externalSku: 'LZ-A', title: 'Lazada A', variantName: null, price: 100000, stockQuantity: 300, stockSource: 'LAZADA_REPORTED', status: 'NORMAL' },
          ],
          hasMore: false,
        },
        { operationId: 'lz-cat-1', expectedRevision: 0, cursor: null }
      );
      await f.skuMapping.saveCatalogPage(
        f.db,
        {
          channelId: 'tiktok',
          shopId: 'shop-tt-1',
          products: [
            { externalItemId: '50301', externalVariantId: '60301', externalSku: 'TT-A', title: 'TikTok A', variantName: null, price: 100000, stockQuantity: 600, stockSource: 'TIKTOK_SELLER_CENTER_REPORTED', status: 'NORMAL' },
          ],
          hasMore: false,
        },
        { operationId: 'tt-cat-1', expectedRevision: 0, cursor: null }
      );

      for (const rec of [
        { channel: 'shopee', shopId: 'shop-sp-1', itemId: '50101', variantId: '60101', operationId: 'r-sp-1', components: [{ masterSku: 'SKU_A', quantity: 1 }] },
        { channel: 'shopee', shopId: 'shop-sp-1', itemId: '50102', variantId: '60102', operationId: 'r-sp-2', components: [{ masterSku: 'SKU_A', quantity: 2 }, { masterSku: 'SKU_B', quantity: 1 }] },
        { channel: 'lazada', shopId: 'shop-lz-1', itemId: '50201', variantId: '60201', operationId: 'r-lz-1', components: [{ masterSku: 'SKU_A', quantity: 1 }] },
        { channel: 'tiktok', shopId: 'shop-tt-1', itemId: '50301', variantId: '60301', operationId: 'r-tt-1', components: [{ masterSku: 'SKU_A', quantity: 1 }] },
      ]) {
        await f.skuMapping.saveVariantRecipe(f.db, { ...rec, expectedVersion: 0 }, 'admin');
        await f.skuMapping.activateVariantRecipe(f.db, { channel: rec.channel, shopId: rec.shopId, itemId: rec.itemId, variantId: rec.variantId, version: 1 }, 'admin');
      }

      // Verify full readiness passes and activate pool runtime via the authorized 0018 gate
      const fullReady = await checkPoolRuntimeActivationReadiness(f.db);
      assert.equal(fullReady.ready, true, `Expected full readiness, got blockers: ${JSON.stringify(fullReady.blockers)}`);
      const activated = await activatePoolRuntime(
        f.db,
        {
          confirmed: true,
          operationId: 'act-full-cutover',
          approvalRef: 'OWNER-FULL-CUTOVER-01',
          expectedRevision: fullReady.revision,
          expectedReadinessDigest: fullReady.readinessDigest,
        },
        'owner-admin'
      );
      assert.equal(activated.activated, true);
      assert.equal(activated.runtimeEnabled, true);
      assert.equal(activated.revision, 1);

      // Sale of 20 on Shopee (Pool 1): 1000=600+300+100 -> total 980, pool1 580, pool2 300, unallocated 100
      f.raw.exec(`
        INSERT INTO orders(id,shop_id,order_sn,channel,status,warehouse_status,total_amount,created_at,updated_at)
        VALUES('ord-s20','shop-sp-1','SN-S20','shopee','READY_TO_SHIP','CHO_XAC_NHAN',2000000,100,100);
        INSERT INTO order_items(id,order_id,order_sn,sku,item_name,quantity,price,created_at,marketplace_item_id,marketplace_variant_id)
        VALUES('oi-s20','ord-s20','SN-S20','SP-A','Single A',20,100000,100,'50101','60101');
      `);
      await f.ledger.reservePoolOrderCandidate(f.db, 'ord-s20', 'admin');
      f.raw.exec("UPDATE orders SET warehouse_status='CHO_GIAO_HANG' WHERE id='ord-s20'");
      await f.ledger.transitionPoolOrderCandidate(f.db, 'ord-s20', 'FULFILL', 'admin');

      const afterSale = await f.poolService.getAllocation(f.db, 'SKU_A');
      assert.equal(afterSale.physical, 980);
      assert.equal(afterSale.reserved, 0);
      assert.equal(afterSale.allocations.find((x) => x.poolId === pool1)?.quantity, 580);
      assert.equal(afterSale.allocations.find((x) => x.poolId === pool2)?.quantity, 300);
      assert.equal(afterSale.unallocatedAvailable, 100);

      // No silent cross-pool borrowing: unallocated deduct > 100 MUST fail closed
      await assert.rejects(
        () =>
          f.ledger.adjustStockAtomic(f.db, {
            idempotencyKey: 'no-borrow-unalloc',
            sku: 'SKU_A',
            deltaPhysical: -120,
            movementType: 'MANUAL_EDIT',
            operatorId: 'admin',
          }),
        /POOL_INSUFFICIENT_SOURCE/
      );
      // Pool 2 deduct > 300 MUST fail closed (cannot borrow from Pool 1 or unallocated)
      await assert.rejects(
        () =>
          f.ledger.adjustStockAtomic(f.db, {
            idempotencyKey: 'no-borrow-p2',
            sku: 'SKU_A',
            poolId: pool2,
            deltaPhysical: -350,
            movementType: 'MANUAL_EDIT',
            operatorId: 'admin',
          }),
        /POOL_INSUFFICIENT_SOURCE/
      );

      // Partial inspected return (12 sellable + 3 damaged of 20 shipped) -> total 992, pool1 592, pool2 stays 300
      f.raw.exec("UPDATE orders SET status='RETURNED' WHERE id='ord-s20'");
      await f.ledger.receivePoolReturnCandidate(
        f.db,
        'ord-s20',
        { receiptRef: 'ret-1', inspected: true, components: [{ masterSku: 'SKU_A', sellable: 12, damaged: 3 }] },
        'admin'
      );
      const afterRet = await f.poolService.getAllocation(f.db, 'SKU_A');
      assert.equal(afterRet.physical, 992);
      assert.equal(afterRet.allocations.find((x) => x.poolId === pool1)?.quantity, 592);
      assert.equal(afterRet.allocations.find((x) => x.poolId === pool2)?.quantity, 300);

      // Outbound pool fanout plan: scoped ONLY to Pool 1 shops (Shopee + TikTok; NEVER Lazada in Pool 2!)
      const plan1 = await f.inventoryService.buildPoolOutboundSyncPlan(f.db, {
        poolId: pool1,
        changedMasterSkus: ['SKU_A'],
        safetyBufferBySku: { SKU_A: 2 }, // 592 - 2 = 590; combo = min(floor(590/2)=295, floor(200/1)=200) = 200
      });
      assert.deepEqual(
        plan1.shopsScoped.map((s) => `${s.channel}:${s.shopId}`),
        ['shopee:shop-sp-1', 'tiktok:shop-tt-1']
      );
      const spSingle = plan1.targets.find((t) => t.externalVariantId === '60101');
      const spCombo = plan1.targets.find((t) => t.externalVariantId === '60102');
      const ttTarget = plan1.targets.find((t) => t.channel === 'tiktok');
      assert.equal(spSingle?.availableQty, 590);
      assert.equal(spSingle?.update.externalItemId, '50101');
      assert.equal(spSingle?.update.externalVariantId, '60101');
      assert.equal(spCombo?.availableQty, 200);
      assert.equal(ttTarget?.supported, false);
      assert.equal(ttTarget?.skipReason, 'TIKTOK_UNOFFICIAL_NO_OUTBOUND_STOCK_PUSH');
      assert.equal(plan1.pushableByShop['lazada:shop-lz-1'], undefined);

      // Hash-unchanged skip + safely gated dry-run by default (0 pushInventory calls)
      let pushCalls = 0;
      const mockRegistry = {
        resolve() {
          return {
            async pushInventory(_auth: any, updates: any[]) {
              pushCalls++;
              return { successCount: updates.length };
            },
          };
        },
      } as any;
      const dryExec = await f.inventoryService.executePoolOutboundSync(f.db, mockRegistry, {
        poolId: pool1,
        changedMasterSkus: ['SKU_A'],
        safetyBufferBySku: { SKU_A: 2 },
      });
      assert.equal(dryExec.dryRun, true);
      assert.equal(pushCalls, 0);
      assert.ok(dryExec.results.some((r) => r.channel === 'shopee' && r.reason === 'OUTBOUND_WRITE_GATED_DRY_RUN'));
      assert.ok(dryExec.results.some((r) => r.channel === 'tiktok' && r.status === 'UNSUPPORTED'));

      // Explicit allowMarketplaceWrite=true pushes once, then identical previousPayloadHashes skips 100%
      const authMap = { 'shopee:shop-sp-1': { channelId: 'shopee', shopId: 'shop-sp-1' } as any };
      const liveExec = await f.inventoryService.executePoolOutboundSync(f.db, mockRegistry, {
        poolId: pool1,
        changedMasterSkus: ['SKU_A'],
        safetyBufferBySku: { SKU_A: 2 },
        authContextMap: authMap,
        allowMarketplaceWrite: true,
      });
      assert.equal(liveExec.dryRun, false);
      assert.equal(pushCalls, 1);
      assert.equal(liveExec.results.find((r) => r.channel === 'shopee')?.pushedCount, 2);

      const hashes: Record<string, string> = {};
      for (const t of liveExec.plan.targets) {
        hashes[`${t.channel}:${t.shopId}:${t.externalItemId}:${t.externalVariantId}`] = t.payloadHash;
      }
      const repeatExec = await f.inventoryService.executePoolOutboundSync(f.db, mockRegistry, {
        poolId: pool1,
        changedMasterSkus: ['SKU_A'],
        safetyBufferBySku: { SKU_A: 2 },
        previousPayloadHashes: hashes,
        authContextMap: authMap,
        allowMarketplaceWrite: true,
      });
      assert.equal(pushCalls, 1, 'Hash-unchanged targets MUST skip outbound push');
      assert.equal(repeatExec.plan.skippedUnchangedCount, 2);
      assert.equal(repeatExec.results.find((r) => r.channel === 'shopee')?.reason, 'HASH_UNCHANGED');
    } finally {
      f.raw.close();
    }
  });

  it('proves real SQLite EXPLAIN QUERY PLAN uses bounded indexed scans on hot catalog, pool, alert, product & ledger queries', () => {
    const f = fullFixture();
    try {
      const explain = (sql: string, ...args: any[]) =>
        (f.raw.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args) as Array<{ detail: string }>).map((r) => r.detail);

      const checks: Array<{ name: string; sql: string; args: any[]; mustInclude: RegExp; mustNotScan: RegExp }> = [
        {
          name: 'catalog keyset list',
          sql: 'SELECT channel,shop_id,item_id,variant_id FROM inventory_catalog_variants WHERE channel=? AND shop_id=? AND (item_id>? OR (item_id=? AND variant_id>?)) ORDER BY item_id,variant_id LIMIT 51',
          args: ['shopee', 'shop-sp-1', '', '', ''],
          mustInclude: /SEARCH inventory_catalog_variants USING (?:COVERING )?INDEX sqlite_autoindex_inventory_catalog_variants_1/i,
          mustNotScan: /\bSCAN inventory_catalog_variants\b/i,
        },
        {
          name: 'catalog checkpoint lookup',
          sql: 'SELECT revision,next_cursor,completed,updated_at FROM inventory_catalog_checkpoints WHERE channel=? AND shop_id=?',
          args: ['shopee', 'shop-sp-1'],
          mustInclude: /SEARCH inventory_catalog_checkpoints USING INDEX sqlite_autoindex_inventory_catalog_checkpoints_1/i,
          mustNotScan: /\bSCAN inventory_catalog_checkpoints\b/i,
        },
        {
          name: 'active pools keyset scan',
          sql: 'SELECT id,name,operation_id,created_by,created_at,archived_at FROM inventory_pools WHERE archived_at IS NULL AND id>? ORDER BY id LIMIT 51',
          args: [''],
          mustInclude: /SEARCH inventory_pools USING INDEX idx_inventory_pools_active_id/i,
          mustNotScan: /\bSCAN inventory_pools\b/i,
        },
        {
          name: 'pool allocations by master_sku',
          sql: 'SELECT pool_id,quantity FROM inventory_pool_draft_balances WHERE master_sku=? ORDER BY pool_id',
          args: ['SKU_A'],
          mustInclude: /SEARCH inventory_pool_draft_balances USING INDEX idx_pool_draft_balance_sku/i,
          mustNotScan: /\bSCAN inventory_pool_draft_balances\b/i,
        },
        {
          name: 'shop-pool assignments by pool_id',
          sql: 'SELECT channel,shop_id FROM inventory_shop_pool_drafts WHERE pool_id=?',
          args: ['pool-1'],
          mustInclude: /SEARCH inventory_shop_pool_drafts USING (?:COVERING )?INDEX idx_shop_pool_draft_pool/i,
          mustNotScan: /\bSCAN inventory_shop_pool_drafts\b/i,
        },
        {
          name: 'open reservations by pool_id and state',
          sql: "SELECT id FROM inventory_order_reservations WHERE pool_id=? AND state='RESERVED' LIMIT 1",
          args: ['pool-1'],
          mustInclude: /SEARCH inventory_order_reservations USING (?:COVERING )?INDEX idx_inventory_reservation_pool_state/i,
          mustNotScan: /\bSCAN inventory_order_reservations\b/i,
        },
        {
          name: 'stock alerts bounded keyset scan',
          sql: 'SELECT i.sku,i.stock_quantity,i.reserved_quantity,i.min_stock_alert,p.status FROM inventory i LEFT JOIN inventory_products p ON p.sku=i.sku WHERE i.sku>? ORDER BY i.sku LIMIT 51',
          args: [''],
          mustInclude: /SEARCH i USING INDEX sqlite_autoindex_inventory_[12]/i,
          mustNotScan: /\bSCAN i\b/i,
        },
        {
          name: 'product thumbnail catalog component lookup',
          sql: 'SELECT rc.master_sku,r.channel,r.shop_id,r.item_id,r.variant_id FROM json_each(?) k JOIN inventory_variant_recipe_components rc ON rc.master_sku=k.value JOIN inventory_variant_recipe_versions r ON r.id=rc.recipe_version_id JOIN inventory_catalog_variants c ON c.channel=r.channel AND c.shop_id=r.shop_id AND c.item_id=r.item_id AND c.variant_id=r.variant_id',
          args: ['["SKU_A"]'],
          mustInclude: /SEARCH rc USING (?:COVERING )?INDEX idx_inventory_recipe_component_sku/i,
          mustNotScan: /\bSCAN (?:rc|r|c)\b/i,
        },
        {
          name: 'product thumbnail verified order_items fallback',
          sql: 'SELECT oi.sku,oi.image_url FROM json_each(?) k JOIN order_items oi ON oi.sku=k.value JOIN orders o ON o.id=oi.order_id',
          args: ['["SKU_C"]'],
          mustInclude: /SEARCH oi USING INDEX idx_order_items_sku/i,
          mustNotScan: /\bSCAN (?:oi|o)\b/i,
        },
        {
          name: 'ledger filtered by pool_id (partial index)',
          sql: 'SELECT * FROM stock_movements_ledger WHERE pool_id=? AND pool_id IS NOT NULL ORDER BY created_at DESC LIMIT 50 OFFSET 0',
          args: ['pool-1'],
          mustInclude: /SEARCH stock_movements_ledger USING INDEX idx_stock_ledger_pool_time/i,
          mustNotScan: /\bSCAN stock_movements_ledger\b/i,
        },
        {
          name: 'ledger filtered by sku',
          sql: 'SELECT * FROM stock_movements_ledger WHERE sku=? ORDER BY created_at DESC LIMIT 50 OFFSET 0',
          args: ['SKU_A'],
          mustInclude: /SEARCH stock_movements_ledger USING INDEX idx_stock_ledger_sku_time/i,
          mustNotScan: /\bSCAN stock_movements_ledger\b/i,
        },
      ];

      for (const chk of checks) {
        const planLines = explain(chk.sql, ...chk.args);
        const joined = planLines.join(' | ');
        assert.match(joined, chk.mustInclude, `[EXPLAIN ${chk.name}] expected index usage, got: ${joined}`);
        assert.doesNotMatch(joined, chk.mustNotScan, `[EXPLAIN ${chk.name}] unexpected table scan, got: ${joined}`);
      }
    } finally {
      f.raw.close();
    }
  });

  it('supports POST /po/receipt direct PO receipt with poolId and aggregates per-pool reserved when runtime enabled', async () => {
    const f = fullFixture();
    try {
      const req = (method: string, path: string, body?: unknown, role = 'ADMIN') =>
        f.app.request(
          path,
          {
            method,
            headers: { 'Content-Type': 'application/json', 'X-Test-Role': role },
            body: body === undefined ? undefined : JSON.stringify(body),
          },
          { DB: f.db }
        );

      const createPool = await req('POST', '/api/v1/inventory/pools', { name: 'Kho PO', operationId: 'op-po-pool' });
      assert.equal(createPool.status, 200);
      const poolId = (await createPool.json()).data.pool.id;

      // 1) POST /po/receipt creates missing PO idempotently and receives stock into target poolId
      const poRes = await req('POST', '/api/v1/inventory/po/receipt', {
        poId: 'PO-QUICK-01',
        items: [{ sku: 'SKU_A', receivedQuantity: 25, unitCost: 50000 }],
        poolId,
      }, 'OPERATOR');
      assert.equal(poRes.status, 200);
      const poJson = await poRes.json();
      assert.equal(poJson.data.poId, 'PO-QUICK-01');
      assert.equal(poJson.data.poolId, poolId);
      assert.equal(poJson.data.receivedItemsCount, 1);

      // Idempotent replay does not double-count
      const replayRes = await req('POST', '/api/v1/inventory/po/receipt', {
        poId: 'PO-QUICK-01',
        items: [{ sku: 'SKU_A', receivedQuantity: 25, unitCost: 50000 }],
        poolId,
      }, 'OPERATOR');
      assert.equal(replayRes.status, 200);
      const invRow = f.raw.prepare('SELECT stock_quantity FROM inventory WHERE sku = ?').get('SKU_A') as any;
      assert.equal(invRow.stock_quantity, 1025);
      const ledgerRow = f.raw
        .prepare("SELECT pool_id, delta_physical, movement_type FROM stock_movements_ledger WHERE sku = ? AND movement_type = 'IMPORT_RECEIPT'")
        .get('SKU_A') as any;
      assert.equal(ledgerRow.pool_id, poolId);
      assert.equal(ledgerRow.delta_physical, 25);

      // Unknown SKU fails closed 404 without orphan PO
      const badSkuRes = await req('POST', '/api/v1/inventory/po/receipt', {
        poId: 'PO-QUICK-BAD',
        items: [{ sku: 'MISSING_SKU', receivedQuantity: 5, unitCost: 1000 }],
        poolId,
      }, 'OPERATOR');
      assert.equal(badSkuRes.status, 404);
      const orphanPo = f.raw.prepare('SELECT id FROM purchase_orders WHERE id = ?').get('PO-QUICK-BAD');
      assert.equal(orphanPo, undefined);

      // 2) getAllocation aggregates per-pool reserved when inventory_pool_runtime.enabled = 1
      await f.poolService.assignShop(f.db, {
        channel: 'shopee',
        shopId: 'shop-sp-1',
        poolId,
        expectedVersion: 0,
        operationId: 'op-sp-assign',
      }, 'owner-admin');
      await f.poolService.transfer(f.db, {
        operationId: 'alloc-op-1',
        masterSku: 'SKU_B',
        fromPoolId: null,
        toPoolId: poolId,
        quantity: 60,
      }, 'owner-admin');
      f.raw.prepare("INSERT INTO orders(id,channel,shop_id,order_sn,status,warehouse_status,total_amount,created_at,updated_at) VALUES ('ord-res-1','shopee','shop-sp-1','SN-RES-1','READY_TO_SHIP','CHO_XAC_NHAN',100000,1,1)").run();
      f.raw.prepare("INSERT INTO order_items(id,order_id,order_sn,sku,item_name,quantity,price,created_at,marketplace_item_id,marketplace_variant_id) VALUES ('oi-res-1','ord-res-1','SN-RES-1','SHOP_SKU_B','SP B',1,100000,1,'1001','2001')").run();
      f.raw.prepare("INSERT INTO inventory_variant_recipe_versions(id,channel,shop_id,item_id,variant_id,version,operation_id,created_by,created_at) VALUES ('rv-res-1','shopee','shop-sp-1','1001','2001',1,'op-rv-1','owner-admin',1)").run();
      f.raw.prepare("INSERT INTO inventory_variant_recipe_components(recipe_version_id,master_sku,quantity) VALUES ('rv-res-1','SKU_B',12)").run();
      f.raw.prepare("INSERT INTO inventory_active_recipe_versions(channel,shop_id,item_id,variant_id,recipe_version_id) VALUES ('shopee','shop-sp-1','1001','2001','rv-res-1')").run();
      await f.poolService.assignShop(f.db, {
        channel: 'lazada',
        shopId: 'shop-lz-1',
        poolId: null,
        expectedVersion: 0,
        operationId: 'op-lz-assign-shared',
      }, 'owner-admin');
      await f.poolService.assignShop(f.db, {
        channel: 'tiktok',
        shopId: 'shop-tt-1',
        poolId: null,
        expectedVersion: 0,
        operationId: 'op-tt-assign-shared',
      }, 'owner-admin');
      const poReady = await checkPoolRuntimeActivationReadiness(f.db);
      assert.equal(poReady.ready, true);
      await activatePoolRuntime(
        f.db,
        {
          confirmed: true,
          operationId: 'op-po-act-1',
          approvalRef: 'PO-TEST-ACT',
          expectedRevision: poReady.revision,
          expectedReadinessDigest: poReady.readinessDigest,
        },
        'owner-admin'
      );
      f.raw.prepare("INSERT INTO inventory_order_reservations(id,order_id,channel,shop_id,order_sn,pool_id,assignment_version,state,created_by,created_at) VALUES ('res-1','ord-res-1','shopee','shop-sp-1','SN-RES-1',?,1,'RESERVED','owner-admin',1)").run(poolId);

      const alloc = await f.poolService.getAllocation(f.db, 'SKU_B');
      assert.equal(alloc.reserved, 12);
      assert.equal(alloc.allocated, 60);
      assert.equal(alloc.unallocatedPhysical, 440);
      assert.equal(alloc.unallocatedReserved, 0);
      assert.equal(alloc.unallocatedAvailable, 440);
      assert.equal((alloc.allocations[0] as any).quantity, 60);
      assert.equal((alloc.allocations[0] as any).reserved, 12);
      assert.equal((alloc.allocations[0] as any).available, 48);
    } finally {
      f.raw.close();
    }
  });
});

describe('R39 Criterion A: Pool Runtime Activation Gate & Invariant Enforcement', () => {
  function gateFixture(options: { readonly maxMigration?: string; readonly hooks?: D1Hooks } = {}) {
    const raw = new DatabaseSync(':memory:');
    raw.exec('PRAGMA foreign_keys=ON');
    const dir = new URL('../../services/app/migrations/', import.meta.url);
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
      if (options.maxMigration && file > options.maxMigration) continue;
      raw.exec(readFileSync(new URL(file, dir), 'utf8'));
    }
    const db = createD1(raw, options.hooks);
    const poolService = new InventoryPoolService();
    const skuMapping = new SkuMappingService();
    const ledger = new InventoryLedgerService(skuMapping);
    const app = new Hono<any>();
    const forbidden = new Error('FORBIDDEN');
    app.use('/api/v1/inventory/*', async (c, next) => {
      const role = c.req.header('X-Test-Role');
      const sub = c.req.header('X-Test-Sub') || 'owner-admin';
      if (role) {
        const rawScope = c.req.header('X-Test-Shop-Scope');
        const allowedShopIds = rawScope === undefined ? ['*'] : rawScope.split(',').filter(Boolean);
        c.set('staffClaims', { role: role as any, sub, allowedShopIds });
      }
      await next();
    });
    app.route(
      '/api/v1/inventory',
      createInventoryRoutes({
        ledgerService: ledger,
        skuMappingService: skuMapping,
        enforceRbac(c, opts) {
          if (!opts.allowedRoles?.includes(c.get('staffClaims')!.role)) throw forbidden;
        },
        isForbiddenError: (err) => err === forbidden,
      })
    );
    return { raw, db, poolService, skuMapping, ledger, app };
  }

  it('upgrades the production migration baseline without replaying 0007 or activating stock pools', () => {
    const raw = new DatabaseSync(':memory:');
    try {
      raw.exec('PRAGMA foreign_keys=ON');
      const dir = new URL('../../services/app/migrations/', import.meta.url);
      const files = readdirSync(dir).filter(f => /^\d{4}_.*\.sql$/.test(f)).sort();
      const baseline = files.filter(f => Number(f.slice(0,4)) <= 16 && !f.startsWith('0007_'));
      assert.deepEqual(baseline.map(f => Number(f.slice(0,4))), [1,2,3,4,5,6,8,9,10,11,12,13,14,15,16]);
      const targets = files.filter(f => /^001[78]_/.test(f));
      assert.deepEqual(targets, ['0017_finance_evidence_and_events.sql','0018_inventory_pool_runtime_activation_gate.sql']);
      for (const file of baseline) raw.exec(readFileSync(new URL(file, dir), 'utf8'));
      raw.exec(`
        CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);
        INSERT INTO inventory(id,sku,product_name,stock_quantity,reserved_quantity,updated_at)
        VALUES ('migration-fixture','MIGRATION_SKU','Migration fixture',3,0,1);
        INSERT INTO orders(id,shop_id,order_sn,channel,status,warehouse_status,total_amount,created_at,updated_at)
        VALUES ('migration-order','fixture-shop','fixture-order','shopee','READY_TO_SHIP','CHO_DONG_GOI',100000,1,1);
        INSERT INTO order_financials(order_sn,shop_id,channel,settlement_status,updated_at)
        VALUES ('fixture-order','fixture-shop','shopee','PENDING',1);
      `);
      const record = raw.prepare('INSERT INTO d1_migrations(id,name) VALUES(?,?)');
      for (const file of baseline) record.run(Number(file.slice(0,4)), file);
      const snapshot = () => raw.prepare('SELECT sku,stock_quantity,reserved_quantity FROM inventory ORDER BY sku').all();
      const before = snapshot();
      const ordersBefore = raw.prepare('SELECT * FROM orders').all();
      const runtimeEnabled = () => (raw.prepare('SELECT enabled FROM inventory_pool_runtime WHERE singleton=1').get() as any).enabled;
      assert.equal(runtimeEnabled(),0);
      for (const file of targets) {
        raw.exec('BEGIN');
        try {
          raw.exec(readFileSync(new URL(file, dir), 'utf8'));
          record.run(Number(file.slice(0,4)),file);
          assert.deepEqual(snapshot(),before);
          assert.deepEqual(raw.prepare('SELECT * FROM orders').all(),ordersBefore);
          assert.equal(runtimeEnabled(),0);
          raw.exec('COMMIT');
        } catch (error) {
          raw.exec('ROLLBACK');
          throw error;
        }
      }
      assert.deepEqual(raw.prepare('SELECT id FROM d1_migrations ORDER BY id').all().map((r:any)=>r.id),[1,2,3,4,5,6,8,9,10,11,12,13,14,15,16,17,18]);
      const finance = raw.prepare('SELECT finance_revision,actual_income_vnd,source_total_fees_vnd FROM order_financials WHERE order_sn=?').get('fixture-order') as any;
      assert.equal(finance.finance_revision,0);
      assert.equal(finance.actual_income_vnd,null);
      assert.equal(finance.source_total_fees_vnd,null);
      assert.equal((raw.prepare('SELECT COUNT(*) AS n FROM finance_source_events').get() as any).n,0);
      assert.equal((raw.prepare('SELECT revision FROM inventory_pool_runtime_state WHERE singleton=1').get() as any).revision,0);
      assert.throws(()=>raw.exec('UPDATE inventory_pool_runtime SET enabled=1 WHERE singleton=1'),/POOL_ACTIVATION_GATE_REQUIRED/);
      assert.equal(runtimeEnabled(),0);
      assert.deepEqual(raw.prepare('PRAGMA foreign_key_check').all(),[]);
      assert.equal((raw.prepare('PRAGMA integrity_check').get() as any).integrity_check,'ok');
    } finally { raw.close(); }
  });

  it('returns an honest empty ledger only after a successful SQLite read', async () => {
    const f = gateFixture();
    try {
      assert.deepEqual(await f.ledger.listStockLedger(f.db, { sku: 'LEDGER_TEST' }), []);
      f.raw.exec(`
        INSERT INTO inventory(id,sku,product_name,stock_quantity,reserved_quantity,updated_at)
        VALUES ('ledger-test-inv','LEDGER_TEST','Ledger test',10,0,1);
        INSERT INTO stock_movements_ledger(id,idempotency_key,sku,movement_type,delta_physical,delta_reserved,physical_after,reserved_after,operator_id,created_at)
        VALUES ('ledger-test-row','ledger-test-key','LEDGER_TEST','IMPORT_RECEIPT',10,0,10,0,'admin',1);
      `);
      const rows = await f.ledger.listStockLedger(f.db, { sku: 'LEDGER_TEST', poolId: 'UNALLOCATED' });
      assert.equal(rows.length, 1);
      assert.equal(rows[0].id, 'ledger-test-row');
      assert.deepEqual(await f.ledger.listStockLedger(f.db, { sku: 'NO_SUCH_SKU' }), []);
    } finally {
      f.raw.close();
    }
  });

  it('fails closed when ledger pool schema is unavailable instead of reporting no transactions', async () => {
    const f = gateFixture({ maxMigration: '0015_inventory_pool_drafts.sql' });
    try {
      await assert.rejects(
        () => f.ledger.listStockLedger(f.db, { poolId: 'UNALLOCATED' }),
        { code: 'LEDGER_POOL_SCHEMA_UNAVAILABLE', httpStatus: 503 }
      );
      const response = await f.app.request('/api/v1/inventory/ledger?poolId=UNALLOCATED', {
        headers: { 'X-Test-Role': 'ADMIN' },
      }, { DB: f.db });
      assert.equal(response.status, 503);
      assert.equal(((await response.json()) as any).error.details.inventoryCode, 'LEDGER_POOL_SCHEMA_UNAVAILABLE');
    } finally {
      f.raw.close();
    }
  });

  it('returns HTTP 503 for a D1 ledger read failure and recovers on retry', async () => {
    const hooks: D1Hooks = { failBatch: false };
    const f = gateFixture({ hooks });
    try {
      hooks.failReadWhen = (sql) => /SELECT .*FROM stock_movements_ledger/i.test(sql);
      await assert.rejects(
        () => f.ledger.listStockLedger(f.db),
        { code: 'LEDGER_READ_UNAVAILABLE', httpStatus: 503 }
      );
      const req = () => f.app.request('/api/v1/inventory/ledger', {
        headers: { 'X-Test-Role': 'ADMIN' },
      }, { DB: f.db });
      const failure = await req();
      assert.equal(failure.status, 503);
      assert.equal(((await failure.json()) as any).error.details.inventoryCode, 'LEDGER_READ_UNAVAILABLE');
      hooks.failReadWhen = undefined;
      const recovered = await req();
      assert.equal(recovered.status, 200);
      assert.deepEqual(((await recovered.json()) as any).data, []);
    } finally {
      f.raw.close();
    }
  });

  it('rejects unsuccessful and malformed D1 result envelopes', async () => {
    const ledger = new InventoryLedgerService(new SkuMappingService());
    for (const result of [{ success: false, results: [] }, { success: true }, { results: null }, { results: {} }, null]) {
      const invalidDb = { prepare: () => ({ bind: () => ({ all: async () => result }) }) } as any;
      await assert.rejects(() => ledger.listStockLedger(invalidDb), {
        code: 'LEDGER_READ_UNAVAILABLE', httpStatus: 503,
      });
    }
  });

  it('isolates ledger shop history, redacts shared balances and denies cross-shop requests', async () => {
    const f = gateFixture();
    try {
      f.raw.exec(`
        INSERT INTO shops(id,channel,shop_id,shop_name,auth_status,created_at,updated_at)
        VALUES ('ledger-s1','shopee','ledger-A','A','ACTIVE',1,1),
               ('ledger-s2','lazada','ledger-B','B','ACTIVE',1,1),
               ('ledger-s3','shopee','ledger-collision','C1','ACTIVE',1,1),
               ('ledger-s4','lazada','ledger-collision','C2','ACTIVE',1,1);
        INSERT INTO inventory(id,sku,product_name,stock_quantity,reserved_quantity,updated_at)
        VALUES ('ledger-scope-inv','LEDGER_SCOPE','Scope test',100,0,1);
        INSERT INTO stock_movements_ledger(id,idempotency_key,sku,shop_id,order_sn,movement_type,delta_physical,delta_reserved,physical_after,reserved_after,operator_id,note,created_at)
        VALUES ('ledger-a','key-a','LEDGER_SCOPE','ledger-A','order-A','RESERVE',0,1,100,1,'operator-a','private note',1),
               ('ledger-b','key-b','LEDGER_SCOPE','ledger-B','order-B','RESERVE',0,2,100,3,'operator-b','other shop',2),
               ('ledger-c','key-c','LEDGER_SCOPE','ledger-collision','order-C','RESERVE',0,1,100,4,'operator-c','ambiguous shop',3),
               ('ledger-u','key-u','LEDGER_SCOPE',NULL,NULL,'MANUAL_EDIT',1,0,101,4,'owner','global',4),
               ('ledger-x','key-x','LEDGER_SCOPE','unknown-shop','order-X','RESERVE',0,1,101,5,'operator-x','unknown',5);
      `);
      const query = (suffix: string, scope: string, role = 'OPERATOR') =>
        f.app.request('/api/v1/inventory/ledger?sku=LEDGER_SCOPE' + suffix, {
          headers: { 'X-Test-Role': role, 'X-Test-Shop-Scope': scope },
        }, { DB: f.db });
      const scoped = await query('', 'ledger-A,ledger-collision,unknown-shop');
      assert.equal(scoped.status, 200);
      assert.equal(scoped.headers.get('Cache-Control'), 'no-store');
      const payload = await scoped.json() as any;
      assert.deepEqual(payload.data.map((r: any) => r.id), ['ledger-a']);
      assert.equal(payload.data[0].order_sn, 'order-A');
      assert.equal(payload.data[0].physical_after, null);
      assert.equal(payload.data[0].reserved_after, null);
      assert.equal(payload.data[0].note, null);
      assert.equal(payload.data[0].idempotency_key, null);
      assert.equal(payload.meta.ledgerScope, 'SHOP_SCOPED');
      assert.equal(payload.meta.balanceScope, 'REDACTED');
      const forbidden = await query('&shopId=ledger-B', 'ledger-A');
      assert.equal(forbidden.status, 403);
      assert.equal(((await forbidden.json()) as any).error.details.inventoryCode, 'LEDGER_SHOP_FORBIDDEN');
      const noScope = await query('', '');
      assert.deepEqual(((await noScope.json()) as any).data, []);
      const wildcard = await query('', '*');
      assert.equal(((await wildcard.json()) as any).data.length, 5);
      const admin = await query('', '', 'ADMIN');
      const global = await admin.json() as any;
      assert.equal(global.data.length, 5);
      assert.equal(global.meta.ledgerScope, 'GLOBAL');
      assert.equal(global.data.find((r: any) => r.id === 'ledger-a').physical_after, 100);
      const selected = await query('&shopId=ledger-A', '', 'ADMIN');
      assert.deepEqual(((await selected.json()) as any).data.map((r: any) => r.id), ['ledger-a']);
      const unauthorized = await f.app.request('/api/v1/inventory/ledger', {}, { DB: f.db });
      assert.equal(unauthorized.status, 401);
      const wrongRole = await query('', '*', 'SHIPPER');
      assert.equal(wrongRole.status, 403);
    } finally {
      f.raw.close();
    }
  });

  it('rejects invalid ledger pagination and repeated filters before querying the ledger', async () => {
    const hooks: D1Hooks = { failBatch: false, failReadWhen: sql => /SELECT .*FROM stock_movements_ledger/i.test(sql) };
    const f = gateFixture({ hooks });
    try {
      for (const q of ['limit=0', 'limit=-1', 'limit=201', 'limit=2x', 'limit=1.5', 'limit=', 'offset=-1', 'offset=10001', 'offset=1e2', 'offset=9007199254740992', 'limit=1&limit=2', 'shopId=A&shopId=B', 'shopId=']) {
        const r = await f.app.request('/api/v1/inventory/ledger?' + q, {
          headers: { 'X-Test-Role': 'ADMIN' },
        }, { DB: f.db });
        assert.equal(r.status, 400, q);
      }
      await assert.rejects(() => f.ledger.listStockLedger(f.db, { limit: 0 }), {
        code: 'INVALID_LEDGER_PAGINATION', httpStatus: 400,
      });
    } finally {
      f.raw.close();
    }
  });

  it('paginates equal-timestamp movements deterministically with one-row lookahead and no full count', async () => {
    const hooks: D1Hooks = { failBatch: false, failReadWhen: sql => /COUNT\s*\(/i.test(sql) };
    const f = gateFixture({ hooks });
    try {
      f.raw.exec(`
        INSERT INTO inventory(id,sku,product_name,stock_quantity,reserved_quantity,updated_at)
        VALUES ('ledger-page-inv','LEDGER_PAGE','Page test',3,0,1);
        INSERT INTO stock_movements_ledger(id,idempotency_key,sku,movement_type,delta_physical,delta_reserved,physical_after,reserved_after,operator_id,created_at)
        VALUES ('page-a','page-key-a','LEDGER_PAGE','IMPORT_RECEIPT',1,0,1,0,'admin',1),
               ('page-b','page-key-b','LEDGER_PAGE','IMPORT_RECEIPT',1,0,2,0,'admin',1),
               ('page-c','page-key-c','LEDGER_PAGE','IMPORT_RECEIPT',1,0,3,0,'admin',1);
      `);
      const query = (offset: number) => f.app.request('/api/v1/inventory/ledger?sku=LEDGER_PAGE&limit=2&offset=' + offset, {
        headers: { 'X-Test-Role': 'ADMIN' },
      }, { DB: f.db });
      const firstResponse = await query(0);
      assert.equal(firstResponse.status, 200);
      const first = await firstResponse.json() as any;
      assert.deepEqual(first.data.map((r: any) => r.id), ['page-c','page-b']);
      assert.deepEqual(first.meta.ledgerPage, { limit: 2, offset: 0, hasMore: true, nextOffset: 2, limitReached: false });
      const second = await (await query(2)).json() as any;
      assert.deepEqual(second.data.map((r: any) => r.id), ['page-a']);
      assert.deepEqual(second.meta.ledgerPage, { limit: 2, offset: 2, hasMore: false, nextOffset: null, limitReached: false });
    } finally {
      f.raw.close();
    }
  });

  it('distinguishes temporary schema read failure from a genuinely missing pool column', async () => {
    const hooks: D1Hooks = { failBatch: false, failReadWhen: sql => /PRAGMA table_info\(stock_movements_ledger\)/i.test(sql) };
    const f = gateFixture({ hooks });
    try {
      await assert.rejects(() => f.ledger.listStockLedger(f.db, { poolId: 'UNALLOCATED' }), {
        code: 'LEDGER_READ_UNAVAILABLE', httpStatus: 503,
      });
      hooks.failReadWhen = undefined;
      assert.deepEqual(await f.ledger.listStockLedger(f.db, { poolId: 'UNALLOCATED' }), []);
    } finally {
      f.raw.close();
    }
  });

  it('reports bounded observed inventory movements by Vietnam dates without inventing opening or closing balances', async () => {
    const f = gateFixture();
    try {
      const from = Date.parse('2026-11-01T00:00:00+07:00');
      const to = Date.parse('2026-12-01T00:00:00+07:00');
      f.raw.exec("INSERT INTO inventory(id,sku,product_name,stock_quantity,reserved_quantity,updated_at) VALUES ('period-inv','PERIOD_SKU','Period test',13,0,1)");
      const insert = f.raw.prepare('INSERT INTO stock_movements_ledger(id,idempotency_key,sku,movement_type,delta_physical,delta_reserved,physical_after,reserved_after,operator_id,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)');
      const add = (id: string, movement: string, p: number, q: number, after: number, reserved: number, time: number) =>
        insert.run(id, 'key-'+id, 'PERIOD_SKU', movement, p, q, after, reserved, 'admin', time);
      add('before', 'IMPORT_RECEIPT', 5, 0, 5, 0, from-1);
      add('receipt', 'IMPORT_RECEIPT', 10, 0, 15, 0, from);
      add('reserve', 'RESERVE', 0, 2, 15, 2, from+1);
      add('fulfill', 'FULFILL_DEDUCT', -2, -2, 13, 0, from+2);
      add('unreserved', 'FULFILL_DEDUCT', -1, 0, 12, 0, from+3);
      add('return', 'RETURN_RESTOCK', 1, 0, 13, 0, from+4);
      add('adjust', 'BULK_ADJUST', 2, 0, 15, 0, from+5);
      add('rollback', 'BULK_ROLLBACK', -2, 0, 13, 0, from+6);
      add('after', 'IMPORT_RECEIPT', 9, 0, 22, 0, to);
      const req = (q: string, role = 'ADMIN') => f.app.request('/api/v1/inventory/reports/period-movements?' + q, {
        headers: { 'X-Test-Role': role },
      }, { DB: f.db });
      const r = await req('sku=PERIOD_SKU&from=2026-11-01&to=2026-12-01');
      assert.equal(r.status, 200);
      assert.equal(r.headers.get('Cache-Control'), 'no-store');
      const { data } = await r.json() as any;
      assert.equal(data.ledgerRows, 7);
      assert.equal(data.fromEpochMs, from);
      assert.equal(data.toEpochMs, to);
      assert.equal(data.status, 'OBSERVED_MOVEMENTS_ONLY');
      assert.equal(data.coverageVerified, false);
      assert.equal(data.openingPhysical, null);
      assert.equal(data.closingPhysical, null);
      assert.equal(data.closingAvailable, null);
      assert.deepEqual(data.totals, { receipts:10, fulfilled:3, returns:1, adjustmentIn:2, adjustmentOut:2, reservedAdded:2, reservedReleased:2, physicalDelta:8, reservedDelta:0 });
      assert.equal(data.observedBoundary.state, 'RECORDED_CHAIN_CONSISTENT');
      assert.equal(data.observedBoundary.beforeFirstPhysical, 5);
      assert.equal(data.observedBoundary.afterLastPhysical, 13);
      const plan = f.raw.prepare('EXPLAIN QUERY PLAN SELECT id, movement_type, delta_physical, delta_reserved, physical_after, reserved_after, created_at FROM stock_movements_ledger WHERE sku = ? AND created_at >= ? AND created_at < ? ORDER BY created_at ASC LIMIT ?').all('PERIOD_SKU', from, to, 2001);
      assert.ok(plan.some((row: any) => String(row.detail).includes('idx_stock_ledger_sku_time')));
      assert.equal((await req('sku=PERIOD_SKU', 'OPERATOR')).status, 403);
      assert.equal((await f.app.request('/api/v1/inventory/reports/period-movements?sku=PERIOD_SKU', {}, { DB: f.db })).status, 401);
      for (const q of ['sku=PERIOD_SKU&from=2026-11-31&to=2026-12-01', 'sku=PERIOD_SKU&from=2026-11-01', 'sku=PERIOD_SKU&from=2026-11-01&to=2027-01-01', 'sku=PERIOD_SKU&sku=OTHER', 'sku=PERIOD_SKU&poolId=p1', 'sku=']) {
        assert.equal((await req(q)).status, 400, q);
      }
      const empty = await (await req('sku=EMPTY&from=2026-11-01&to=2026-12-01')).json() as any;
      assert.equal(empty.data.observedBoundary.state, 'NO_MOVEMENTS');
      assert.equal(empty.data.closingPhysical, null);
      assert.equal(empty.data.totals.physicalDelta, 0);
      const nowVN = new Date(Date.now()+7*3600000);
      const month = nowVN.toISOString().slice(0,7)+'-01';
      const defaults = await (await req('sku=EMPTY')).json() as any;
      assert.equal(defaults.data.period.from, month);
    } finally {
      f.raw.close();
    }
  });

  it('does not certify balances when ledger chain is discontinuous or timestamps are tied', async () => {
    const f = gateFixture();
    try {
      f.raw.exec(`
        INSERT INTO inventory(id,sku,product_name,stock_quantity,reserved_quantity,updated_at)
        VALUES ('period-gap','GAP_SKU','Gap',9,0,1);
        INSERT INTO stock_movements_ledger(id,idempotency_key,sku,movement_type,delta_physical,delta_reserved,physical_after,reserved_after,operator_id,created_at)
        VALUES ('gap-a','gap-key-a','GAP_SKU','IMPORT_RECEIPT',1,0,1,0,'admin',1),
               ('gap-b','gap-key-b','GAP_SKU','IMPORT_RECEIPT',1,0,9,0,'admin',2);
      `);
      const query = () => f.ledger.summarizeObservedPeriod(f.db, { sku: 'GAP_SKU', fromEpochMs: 0, toEpochMs: 10 });
      const gap = await query();
      assert.equal(gap.observedBoundary.state, 'LEDGER_GAP');
      assert.equal(gap.observedBoundary.discontinuities, 1);
      assert.equal(gap.observedBoundary.beforeFirstPhysical, null);
      f.raw.exec("INSERT INTO stock_movements_ledger(id,idempotency_key,sku,movement_type,delta_physical,delta_reserved,physical_after,reserved_after,operator_id,created_at) VALUES ('gap-c','gap-key-c','GAP_SKU','IMPORT_RECEIPT',1,0,10,0,'admin',2)");
      const tie = await query();
      assert.equal(tie.observedBoundary.state, 'AMBIGUOUS_EVENT_ORDER');
      assert.equal(tie.observedBoundary.afterLastPhysical, null);
      assert.equal(tie.closingPhysical, null);
      assert.equal(tie.totals.receipts, 3);
    } finally {
      f.raw.close();
    }
  });

  it('fails closed on period read errors, invalid movements and excessive rows', async () => {
    const hooks: D1Hooks = { failBatch: false };
    const f = gateFixture({ hooks });
    try {
      const params = { sku: 'DENSE_SKU', fromEpochMs: 0, toEpochMs: 3000 };
      hooks.failReadWhen = sql => /FROM stock_movements_ledger WHERE sku =/i.test(sql);
      await assert.rejects(() => f.ledger.summarizeObservedPeriod(f.db, params), { code:'LEDGER_READ_UNAVAILABLE', httpStatus:503 });
      hooks.failReadWhen = undefined;
      f.raw.exec("INSERT INTO inventory(id,sku,product_name,stock_quantity,reserved_quantity,updated_at) VALUES ('dense-inv','DENSE_SKU','Dense',2001,0,1)");
      const insert = f.raw.prepare('INSERT INTO stock_movements_ledger(id,idempotency_key,sku,movement_type,delta_physical,delta_reserved,physical_after,reserved_after,operator_id,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)');
      insert.run('bad','bad-key','DENSE_SKU','RESERVE',1,1,1,1,'admin',0);
      await assert.rejects(() => f.ledger.summarizeObservedPeriod(f.db, params), { code:'REPORT_MOVEMENT_UNRECONCILED', httpStatus:409 });
      for (let i=1;i<=2000;i++) insert.run('dense-'+i,'dense-key-'+i,'DENSE_SKU','IMPORT_RECEIPT',1,0,i,0,'admin',i);
      await assert.rejects(() => f.ledger.summarizeObservedPeriod(f.db, params), { code:'REPORT_PERIOD_TOO_DENSE', httpStatus:409 });
    } finally {
      f.raw.close();
    }
  });

  async function seedReadyState(f: ReturnType<typeof gateFixture>) {
    f.raw.exec(`
      INSERT INTO inventory(id,sku,product_name,stock_quantity,reserved_quantity,min_stock_alert,updated_at)
      VALUES ('i1','SKU_ONE','Item 1',500,0,10,1),('i2','SKU_TWO','Item 2',200,0,10,1);
      INSERT INTO shops(id,channel,shop_id,shop_name,auth_status,created_at,updated_at)
      VALUES ('s1','shopee','sp-1','Shopee 1','ACTIVE',1,1),
             ('s2','lazada','lz-1','Lazada 1','ACTIVE',1,1),
             ('s3','tiktok','tt-disc','TikTok Disconnected','DISCONNECTED',1,1);
    `);
    const p1 = (await f.poolService.createPool(f.db, { name: 'Kho Nha', operationId: 'g-p1' }, 'admin')).pool.id;
    await f.poolService.transfer(f.db, { masterSku: 'SKU_ONE', fromPoolId: null, toPoolId: p1, quantity: 300, operationId: 'g-tr1' }, 'admin');
    await f.poolService.assignShop(f.db, { channel: 'shopee', shopId: 'sp-1', poolId: p1, expectedVersion: 0, operationId: 'g-asg1' }, 'admin');
    await f.poolService.assignShop(f.db, { channel: 'lazada', shopId: 'lz-1', poolId: p1, expectedVersion: 0, operationId: 'g-asg2' }, 'admin');
    await f.skuMapping.saveCatalogPage(
      f.db,
      {
        channelId: 'shopee',
        shopId: 'sp-1',
        products: [
          { externalItemId: '1001', externalVariantId: '2001', externalSku: 'SP-1', title: 'Item 1', variantName: null, price: 10000, stockQuantity: 10, stockSource: 'SHOPEE_AVAILABLE', status: 'NORMAL' },
        ],
        hasMore: false,
      },
      { operationId: 'g-cat1', expectedRevision: 0, cursor: null }
    );
    await f.skuMapping.saveVariantRecipe(
      f.db,
      { channel: 'shopee', shopId: 'sp-1', itemId: '1001', variantId: '2001', expectedVersion: 0, operationId: 'g-rec1', components: [{ masterSku: 'SKU_ONE', quantity: 1 }] },
      'admin'
    );
    await f.skuMapping.activateVariantRecipe(
      f.db,
      { channel: 'shopee', shopId: 'sp-1', itemId: '1001', variantId: '2001', version: 1 },
      'admin'
    );
    return { p1 };
  }

  it('fails closed on missing 0016 or 0018 migrations across readiness, activation, and routes', async () => {
    const pre0016 = gateFixture({ maxMigration: '0015_inventory_pool_drafts.sql' });
    const pre0018 = gateFixture({ maxMigration: '0016_inventory_order_reservations.sql' });
    try {
      const r16 = await checkPoolRuntimeActivationReadiness(pre0016.db);
      assert.equal(r16.ready, false);
      assert.equal(r16.blockers[0].code, 'MIGRATION_0016_REQUIRED');

      const r18 = await checkPoolRuntimeActivationReadiness(pre0018.db);
      assert.equal(r18.ready, false);
      assert.equal(r18.blockers[0].code, 'MIGRATION_0018_REQUIRED');

      await assert.rejects(
        () =>
          activatePoolRuntime(
            pre0018.db,
            {
              confirmed: true,
              operationId: 'op-pre18',
              approvalRef: 'REF-1',
              expectedRevision: 0,
              expectedReadinessDigest: r18.readinessDigest,
            },
            'admin'
          ),
        /MIGRATION_0018_REQUIRED/
      );

      const httpRes = await pre0018.app.request(
        '/api/v1/inventory/pool-runtime/readiness',
        { headers: { 'X-Test-Role': 'ADMIN' } },
        { DB: pre0018.db }
      );
      assert.equal(httpRes.status, 200);
      assert.equal(httpRes.headers.get('Cache-Control'), 'no-store');
      assert.equal(((await httpRes.json()) as any).data.blockers[0].code, 'MIGRATION_0018_REQUIRED');

      const actRes = await pre0018.app.request(
        '/api/v1/inventory/pool-runtime/activate',
        {
          method: 'POST',
          headers: { 'X-Test-Role': 'ADMIN', 'Content-Type': 'application/json' },
          body: JSON.stringify({
            confirmed: true,
            operationId: 'op-pre18-http',
            approvalRef: 'REF-1',
            expectedRevision: 0,
            expectedReadinessDigest: r18.readinessDigest,
          }),
        },
        { DB: pre0018.db }
      );
      assert.equal(actRes.status, 503);
      assert.equal(actRes.headers.get('Cache-Control'), 'no-store');
      assert.equal(((await actRes.json()) as any).error.code, 'MIGRATION_0018_REQUIRED');
    } finally {
      pre0016.raw.close();
      pre0018.raw.close();
    }
  });

  it('blocks activation even with zero negative SKUs on missing shop assignments, unmapped orders/catalog, broken recipes, legacy orders, stale scope, and unresolved case collisions', async () => {
    const f = gateFixture();
    try {
      // 1. Zero operational shops -> NO_OPERATIONAL_SHOPS
      f.raw.exec(`
        INSERT INTO inventory(id,sku,product_name,stock_quantity,reserved_quantity,updated_at)
        VALUES ('i0','SKU_ZERO_NEG','Clean Stock',100,0,1);
        INSERT INTO shops(id,channel,shop_id,shop_name,auth_status,created_at,updated_at)
        VALUES ('sd','shopee','sp-disc','Disconnected','DISCONNECTED',1,1);
      `);
      let r = await checkPoolRuntimeActivationReadiness(f.db);
      assert.equal(r.ready, false);
      assert.ok(r.blockers.some((b) => b.code === 'NO_OPERATIONAL_SHOPS'));

      // 2. Partial shop assignment (1 assigned, 1 unassigned) -> UNASSIGNED_OPERATIONAL_SHOPS (never count > 0!)
      f.raw.exec(`
        INSERT INTO shops(id,channel,shop_id,shop_name,auth_status,created_at,updated_at)
        VALUES ('s1','shopee','sp-1','Shopee 1','ACTIVE',1,1),
               ('s2','lazada','lz-1','Lazada 1','ACTIVE',1,1);
      `);
      const p1 = (await f.poolService.createPool(f.db, { name: 'Pool 1', operationId: 'b-p1' }, 'admin')).pool.id;
      await f.poolService.assignShop(f.db, { channel: 'shopee', shopId: 'sp-1', poolId: p1, expectedVersion: 0, operationId: 'b-asg1' }, 'admin');
      r = await checkPoolRuntimeActivationReadiness(f.db);
      assert.equal(r.ready, false);
      assert.ok(r.blockers.some((b) => b.code === 'UNASSIGNED_OPERATIONAL_SHOPS'));
      assert.equal(r.coverage.poolAssignedShopsCount, 1);
      assert.equal(r.coverage.unassignedShopsCount, 1);

      // Assign second shop -> shop assignments satisfied
      await f.poolService.assignShop(f.db, { channel: 'lazada', shopId: 'lz-1', poolId: p1, expectedVersion: 0, operationId: 'b-asg2' }, 'admin');

      // 3. Unmapped open order variant (even with DRAFT recipe only) -> UNMAPPED_OPERATIONAL_ORDER_VARIANTS
      f.raw.exec(`
        INSERT INTO orders(id,shop_id,order_sn,channel,status,warehouse_status,created_at,updated_at)
        VALUES ('ord-u1','sp-1','SN-U1','shopee','READY_TO_SHIP','CHO_XAC_NHAN',1,1);
        INSERT INTO order_items(id,order_id,order_sn,sku,item_name,quantity,created_at,marketplace_item_id,marketplace_variant_id)
        VALUES ('oi-u1','ord-u1','SN-U1','EXT-1','Item',1,1,'item-ord','var-ord');
      `);
      await f.skuMapping.saveVariantRecipe(
        f.db,
        { channel: 'shopee', shopId: 'sp-1', itemId: 'item-ord', variantId: 'var-ord', expectedVersion: 0, operationId: 'b-rec-ord', components: [{ masterSku: 'SKU_ZERO_NEG', quantity: 1 }] },
        'admin'
      );
      r = await checkPoolRuntimeActivationReadiness(f.db);
      assert.equal(r.ready, false);
      assert.ok(r.blockers.some((b) => b.code === 'UNMAPPED_OPERATIONAL_ORDER_VARIANTS'));

      // Promote order recipe -> cleared
      await f.skuMapping.activateVariantRecipe(
        f.db,
        { channel: 'shopee', shopId: 'sp-1', itemId: 'item-ord', variantId: 'var-ord', version: 1 },
        'admin'
      );

      // 4. Non-retired catalog variant on operational shop without active recipe -> UNMAPPED_SELLABLE_CATALOG_VARIANTS
      //    (Meanwhile a non-retired catalog variant on DISCONNECTED shop does NOT block!)
      await f.skuMapping.saveCatalogPage(
        f.db,
        {
          channelId: 'lazada',
          shopId: 'lz-1',
          products: [
            { externalItemId: '9001', externalVariantId: '9002', externalSku: 'LZ-UNMAPPED', title: 'Unmapped', variantName: null, price: 50000, stockQuantity: 5, stockSource: 'LAZADA_REPORTED', status: 'NORMAL' },
            { externalItemId: '9003', externalVariantId: '9004', externalSku: 'LZ-DIS', title: 'Disabled Item', variantName: null, price: 50000, stockQuantity: 0, stockSource: 'LAZADA_REPORTED', status: 'NORMAL' },
          ],
          hasMore: false,
        },
        { operationId: 'b-cat-lz', expectedRevision: 0, cursor: null }
      );
      await f.skuMapping.saveCatalogPage(
        f.db,
        {
          channelId: 'shopee',
          shopId: 'sp-disc',
          products: [
            { externalItemId: '8001', externalVariantId: '8002', externalSku: 'DISC-1', title: 'Disconnected Shop Variant', variantName: null, price: 10000, stockQuantity: 0, stockSource: 'SHOPEE_AVAILABLE', status: 'NORMAL' },
          ],
          hasMore: false,
        },
        { operationId: 'b-cat-disc', expectedRevision: 0, cursor: null }
      );
      r = await checkPoolRuntimeActivationReadiness(f.db);
      assert.equal(r.ready, false);
      assert.ok(r.blockers.some((b) => b.code === 'UNMAPPED_SELLABLE_CATALOG_VARIANTS'));

      // Retire 9001/9002 and exclude 9003/9004 via policy.intentionallyDisabledVariants -> catalog blocker cleared!
      await f.skuMapping.retireStaleCatalogVariants(
        f.db,
        { channel: 'lazada', shopId: 'lz-1', variants: [{ itemId: '9001', variantId: '9002' }] },
        'admin'
      );
      const policyWithDisabled: PoolActivationPolicy = {
        intentionallyDisabledVariants: [{ channel: 'lazada', shopId: 'lz-1', itemId: '9003', variantId: '9004' }],
      };
      r = await checkPoolRuntimeActivationReadiness(f.db, policyWithDisabled);
      assert.equal(r.ready, true, `Expected ready after retire+exclude, got: ${JSON.stringify(r.blockers)}`);
      assert.equal(r.coverage.disabledCatalogVariantsCount, 1);

      // 5. Legacy open reserved order + legacy reserved units -> LEGACY_OPEN_RESERVED_ORDERS_PRESENT + LEGACY_RESERVED_UNITS_UNRECONCILED
      f.raw.exec(`
        INSERT INTO stock_movements_ledger(id,idempotency_key,sku,shop_id,order_sn,movement_type,delta_physical,delta_reserved,physical_after,reserved_after,operator_id,created_at)
        VALUES ('leg-mov-1','leg-mov-1','SKU_ZERO_NEG','sp-1','SN-U1','RESERVE',0,1,100,1,'sys',1);
        UPDATE inventory SET reserved_quantity = 1 WHERE sku = 'SKU_ZERO_NEG';
      `);
      r = await checkPoolRuntimeActivationReadiness(f.db, policyWithDisabled);
      assert.equal(r.ready, false);
      assert.ok(r.blockers.some((b) => b.code === 'LEGACY_OPEN_RESERVED_ORDERS_PRESENT'));
      assert.ok(r.blockers.some((b) => b.code === 'LEGACY_RESERVED_UNITS_UNRECONCILED'));
      f.raw.exec("DELETE FROM stock_movements_ledger WHERE id = 'leg-mov-1'; UPDATE inventory SET reserved_quantity = 0 WHERE sku = 'SKU_ZERO_NEG';");

      // 6. Stale write scope -> STALE_WRITE_SCOPE
      f.raw.exec("INSERT INTO inventory_pool_write_scope(singleton, operation) VALUES (1, 'ADJUST')");
      r = await checkPoolRuntimeActivationReadiness(f.db, policyWithDisabled);
      assert.equal(r.ready, false);
      assert.ok(r.blockers.some((b) => b.code === 'STALE_WRITE_SCOPE'));
      f.raw.exec('DELETE FROM inventory_pool_write_scope');

      // 7. Invalid active recipe component -> INVALID_ACTIVE_RECIPE_COMPONENTS
      f.raw.exec(`
        INSERT INTO inventory(id,sku,product_name,stock_quantity,reserved_quantity,updated_at) VALUES ('i-tmp','TMP_DEL','Temp',10,0,1);
        INSERT INTO inventory_variant_recipe_versions(id,channel,shop_id,item_id,variant_id,version,operation_id,created_by,created_at)
        VALUES ('rv-broken','shopee','sp-1','broken-item','broken-var',1,'op-broken','admin',1);
        INSERT INTO inventory_variant_recipe_components(recipe_version_id,master_sku,quantity) VALUES ('rv-broken','TMP_DEL',1);
        INSERT INTO inventory_active_recipe_versions(channel,shop_id,item_id,variant_id,recipe_version_id)
        VALUES ('shopee','sp-1','broken-item','broken-var','rv-broken');
        DELETE FROM inventory WHERE sku = 'TMP_DEL';
      `);
      r = await checkPoolRuntimeActivationReadiness(f.db, policyWithDisabled);
      assert.equal(r.ready, false);
      assert.ok(r.blockers.some((b) => b.code === 'INVALID_ACTIVE_RECIPE_COMPONENTS'));
      f.raw.exec("DELETE FROM inventory_active_recipe_versions WHERE item_id = 'broken-item'");

      // 8. Case-insensitive SKU collision -> SKU_CASE_COLLISION_UNRESOLVED unless acknowledged in policy
      f.raw.exec(`
        INSERT INTO inventory(id,sku,product_name,stock_quantity,reserved_quantity,updated_at)
        VALUES ('i-c1','162114_combo_2_lo_yuhao_268g','Lowercase',10,0,1),
               ('i-c2','162114_COMBO_2_LO_YUHAO_268G','Uppercase',378,0,1);
      `);
      r = await checkPoolRuntimeActivationReadiness(f.db, policyWithDisabled);
      assert.equal(r.ready, false);
      assert.equal(r.caseCollisionGroups.length, 1);
      assert.equal(r.caseCollisionGroups[0].normalizedKey, '162114_combo_2_lo_yuhao_268g');
      assert.equal(r.caseCollisionGroups[0].acknowledged, false);
      assert.ok(r.blockers.some((b) => b.code === 'SKU_CASE_COLLISION_UNRESOLVED'));

      // Acknowledge collision -> ready: true (and original SKUs & stock untouched!)
      const ackPolicy: PoolActivationPolicy = {
        ...policyWithDisabled,
        acknowledgedCaseCollisionKeys: ['162114_COMBO_2_LO_YUHAO_268G'],
      };
      r = await checkPoolRuntimeActivationReadiness(f.db, ackPolicy);
      assert.equal(r.ready, true);
      assert.equal(r.caseCollisionGroups[0].acknowledged, true);
      assert.equal((f.raw.prepare("SELECT stock_quantity FROM inventory WHERE sku='162114_combo_2_lo_yuhao_268g'").get() as any).stock_quantity, 10);
      assert.equal((f.raw.prepare("SELECT stock_quantity FROM inventory WHERE sku='162114_COMBO_2_LO_YUHAO_268G'").get() as any).stock_quantity, 378);

      // Failed activation attempt (missing ack) leaves enabled=0 & 0 stock/ledger writes
      const unackReadiness = await checkPoolRuntimeActivationReadiness(f.db, policyWithDisabled);
      await assert.rejects(
        () =>
          activatePoolRuntime(
            f.db,
            {
              confirmed: true,
              operationId: 'act-fail-collision',
              approvalRef: 'REF-COLL',
              expectedRevision: unackReadiness.revision,
              expectedReadinessDigest: unackReadiness.readinessDigest,
              policy: policyWithDisabled,
            },
            'admin'
          ),
        /POOL_ACTIVATION_BLOCKED.*SKU_CASE_COLLISION_UNRESOLVED/
      );
      assert.equal((f.raw.prepare('SELECT enabled FROM inventory_pool_runtime WHERE singleton=1').get() as any).enabled, 0);
      assert.equal((f.raw.prepare('SELECT COUNT(*) AS n FROM stock_movements_ledger').get() as any).n, 0);
      assert.equal((f.raw.prepare('SELECT COUNT(*) AS n FROM inventory_pool_runtime_activations').get() as any).n, 0);
      assert.equal((f.raw.prepare('SELECT COUNT(*) AS n FROM inventory_pool_activation_scope').get() as any).n, 0);
    } finally {
      f.raw.close();
    }
  });

  it('accepts explicit shared residual selection via DB or policy and rejects disallowed/missing shared residual', async () => {
    const f = gateFixture();
    try {
      f.raw.exec(`
        INSERT INTO inventory(id,sku,product_name,stock_quantity,reserved_quantity,updated_at) VALUES ('i1','SKU_1','Item 1',100,0,1);
        INSERT INTO shops(id,channel,shop_id,shop_name,auth_status,created_at,updated_at)
        VALUES ('s1','shopee','sp-1','Shopee 1','ACTIVE',1,1),
               ('s2','lazada','lz-1','Lazada 1','ACTIVE',1,1);
      `);
      // Case A: explicit DB selection of Shared Residual (poolId: null) for sp-1 + policy approval for lz-1
      await f.poolService.assignShop(f.db, { channel: 'shopee', shopId: 'sp-1', poolId: null, expectedVersion: 0, operationId: 'sr-db' }, 'admin');

      // Without policy approval for lz-1 -> blocked
      let r = await checkPoolRuntimeActivationReadiness(f.db);
      assert.equal(r.ready, false);
      assert.ok(r.blockers.some((b) => b.code === 'UNASSIGNED_OPERATIONAL_SHOPS'));

      // Explicitly disallowing Shared Residual blocks DB pool_id IS NULL row
      r = await checkPoolRuntimeActivationReadiness(f.db, { allowSharedResidual: false, sharedResidualApprovedShops: [{ channel: 'lazada', shopId: 'lz-1' }] });
      assert.equal(r.ready, false);
      assert.ok(r.blockers.some((b) => b.code === 'INVALID_SHOP_POOL_ASSIGNMENT'));
      assert.ok(r.blockers.some((b) => b.code === 'UNASSIGNED_OPERATIONAL_SHOPS'));

      // With allowSharedResidual: true and exact lz-1 listed -> READY!
      const sharedPolicy: PoolActivationPolicy = {
        allowSharedResidual: true,
        sharedResidualApprovedShops: [{ channel: 'lazada', shopId: 'lz-1' }],
      };
      r = await checkPoolRuntimeActivationReadiness(f.db, sharedPolicy);
      assert.equal(r.ready, true);
      assert.equal(r.coverage.sharedResidualShopsCount, 2);

      const act = await activatePoolRuntime(
        f.db,
        {
          confirmed: true,
          operationId: 'act-shared-ok',
          approvalRef: 'OWNER-SHARED-RESIDUAL-20261126',
          expectedRevision: r.revision,
          expectedReadinessDigest: r.readinessDigest,
          policy: sharedPolicy,
        },
        'owner-admin'
      );
      assert.equal(act.activated, true);
      assert.equal(act.runtimeEnabled, true);
      assert.equal(act.revision, 1);
    } finally {
      f.raw.close();
    }
  });

  it('enforces readinessDigest determinism, staleness, idempotent replay, concurrency race, raw SQL trigger gates, and disable rollback guard', async () => {
    const f = gateFixture();
    try {
      const { p1 } = await seedReadyState(f);

      const r1 = await checkPoolRuntimeActivationReadiness(f.db);
      const r2 = await checkPoolRuntimeActivationReadiness(f.db);
      assert.equal(r1.ready, true);
      assert.equal(r1.readinessDigest, r2.readinessDigest);
      assert.match(r1.readinessDigest, /^[0-9a-f]{64}$/);
      assert.equal(r1.revision, 0);

      // Raw SQL enable without activation scope MUST fail closed with POOL_ACTIVATION_GATE_REQUIRED
      assert.throws(() => f.raw.exec('UPDATE inventory_pool_runtime SET enabled = 1 WHERE singleton = 1'), /POOL_ACTIVATION_GATE_REQUIRED/);
      assert.throws(() => f.raw.exec('INSERT INTO inventory_pool_runtime VALUES (1, 1)'), /POOL_ACTIVATION_GATE_REQUIRED/);

      // Forged scope row without matching inventory_pool_runtime_activations row MUST fail closed
      f.raw.exec("INSERT INTO inventory_pool_activation_scope(singleton, activation_id) VALUES (1, 'fake-act-id')");
      assert.throws(() => f.raw.exec('UPDATE inventory_pool_runtime SET enabled = 1 WHERE singleton = 1'), /POOL_ACTIVATION_GATE_REQUIRED/);
      f.raw.exec('DELETE FROM inventory_pool_activation_scope');

      // Even if scope + activation audit are created in SQL, trg_pool_guard_runtime_enable enforces DB invariants
      f.raw.exec('BEGIN');
      try {
        f.raw.prepare("INSERT INTO inventory_pool_runtime_activations VALUES('forged-act','forged-op',?,0,'{}','sql','REF',1)").run(r1.readinessDigest);
        f.raw.exec("INSERT INTO inventory_pool_activation_scope VALUES(1,'forged-act')");
        f.raw.exec("INSERT INTO inventory_pool_write_scope VALUES(1,'ADJUST')");
        assert.throws(() => f.raw.exec('UPDATE inventory_pool_runtime SET enabled = 1 WHERE singleton = 1'), /STALE_WRITE_SCOPE/);
        f.raw.exec('DELETE FROM inventory_pool_write_scope');
        f.raw.exec("UPDATE inventory SET stock_quantity = 100 WHERE sku = 'SKU_ONE'");
        assert.throws(() => f.raw.exec('UPDATE inventory_pool_runtime SET enabled = 1 WHERE singleton = 1'), /POOL_OVER_ALLOCATED/);
      } finally {
        f.raw.exec('ROLLBACK');
      }

      // Mutating stock after computing r1 changes readinessDigest -> stale activation rejected with 409 POOL_ACTIVATION_STALE
      await f.ledger.adjustStockAtomic(f.db, {
        idempotencyKey: 'bump-stock-1',
        sku: 'SKU_TWO',
        deltaPhysical: 5,
        movementType: 'MANUAL_EDIT',
        operatorId: 'admin',
      });
      const rFresh = await checkPoolRuntimeActivationReadiness(f.db);
      assert.notEqual(rFresh.readinessDigest, r1.readinessDigest);

      await assert.rejects(
        () =>
          activatePoolRuntime(
            f.db,
            {
              confirmed: true,
              operationId: 'act-stale-digest',
              approvalRef: 'REF-STALE',
              expectedRevision: 0,
              expectedReadinessDigest: r1.readinessDigest,
            },
            'admin'
          ),
        /POOL_ACTIVATION_STALE/
      );
      assert.equal((f.raw.prepare('SELECT enabled FROM inventory_pool_runtime WHERE singleton=1').get() as any).enabled, 0);

      // Stale revision rejected
      await assert.rejects(
        () =>
          activatePoolRuntime(
            f.db,
            {
              confirmed: true,
              operationId: 'act-stale-rev',
              approvalRef: 'REF-REV',
              expectedRevision: 1,
              expectedReadinessDigest: rFresh.readinessDigest,
            },
            'admin'
          ),
        /POOL_ACTIVATION_STALE/
      );

      // Concurrent activation race: exactly 1 succeeds, 1 rejects POOL_ACTIVATION_STALE, 0 orphan scope
      const raceResults = await Promise.allSettled([
        activatePoolRuntime(
          f.db,
          {
            confirmed: true,
            operationId: 'act-race-1',
            approvalRef: 'REF-RACE-1',
            expectedRevision: rFresh.revision,
            expectedReadinessDigest: rFresh.readinessDigest,
          },
          'admin-a'
        ),
        activatePoolRuntime(
          f.db,
          {
            confirmed: true,
            operationId: 'act-race-2',
            approvalRef: 'REF-RACE-2',
            expectedRevision: rFresh.revision,
            expectedReadinessDigest: rFresh.readinessDigest,
          },
          'admin-b'
        ),
      ]);
      assert.equal(raceResults.filter((x) => x.status === 'fulfilled').length, 1);
      assert.equal(raceResults.filter((x) => x.status === 'rejected').length, 1);
      const rejectedReason = (raceResults.find((x) => x.status === 'rejected') as PromiseRejectedResult).reason;
      assert.match(String(rejectedReason), /POOL_ACTIVATION_STALE/);
      assert.equal((f.raw.prepare('SELECT COUNT(*) AS n FROM inventory_pool_runtime_activations').get() as any).n, 1);
      assert.equal((f.raw.prepare('SELECT COUNT(*) AS n FROM inventory_pool_activation_scope').get() as any).n, 0);
      assert.equal((f.raw.prepare('SELECT revision FROM inventory_pool_runtime_state WHERE singleton=1').get() as any).revision, 1);

      const winningOp = (raceResults.find((x) => x.status === 'fulfilled') as PromiseFulfilledResult<any>).value.activation.operationId;
      // Idempotent replay succeeds with replayed: true, different payload rejects 409 POOL_OPERATION_CONFLICT
      const replay = await activatePoolRuntime(
        f.db,
        {
          confirmed: true,
          operationId: winningOp,
          approvalRef: winningOp === 'act-race-1' ? 'REF-RACE-1' : 'REF-RACE-2',
          expectedRevision: 0,
          expectedReadinessDigest: rFresh.readinessDigest,
        },
        'admin-a'
      );
      assert.equal(replay.replayed, true);
      await assert.rejects(
        () =>
          activatePoolRuntime(
            f.db,
            {
              confirmed: true,
              operationId: winningOp,
              approvalRef: 'DIFFERENT-REF',
              expectedRevision: 0,
              expectedReadinessDigest: rFresh.readinessDigest,
            },
            'admin-a'
          ),
        /POOL_OPERATION_CONFLICT/
      );

      // Audit immutability triggers
      assert.throws(() => f.raw.exec("UPDATE inventory_pool_runtime_activations SET approval_ref = 'TAMPERED'"), /POOL_ACTIVATION_AUDIT_IMMUTABLE/);
      assert.throws(() => f.raw.exec('DELETE FROM inventory_pool_runtime_activations'), /POOL_ACTIVATION_AUDIT_IMMUTABLE/);

      // Disable rollback guard BEFORE any reservations: succeeds! Then re-activation requires revision=1!
      f.raw.exec('UPDATE inventory_pool_runtime SET enabled = 0 WHERE singleton = 1');
      assert.equal((f.raw.prepare('SELECT enabled FROM inventory_pool_runtime WHERE singleton=1').get() as any).enabled, 0);
      const rReact = await checkPoolRuntimeActivationReadiness(f.db);
      assert.equal(rReact.revision, 1);
      assert.equal(rReact.ready, true);
      const reactivated = await activatePoolRuntime(
        f.db,
        {
          confirmed: true,
          operationId: 'act-reactivate-2',
          approvalRef: 'REF-REACTIVATE',
          expectedRevision: 1,
          expectedReadinessDigest: rReact.readinessDigest,
        },
        'admin'
      );
      assert.equal(reactivated.revision, 2);
      assert.equal(reactivated.runtimeEnabled, true);

      // Create a pool reservation -> disable MUST now fail closed with POOL_RUNTIME_RECONCILIATION_REQUIRED!
      f.raw.exec(`
        INSERT INTO orders(id,shop_id,order_sn,channel,status,warehouse_status,created_at,updated_at)
        VALUES ('ord-lock','sp-1','SN-LOCK','shopee','READY_TO_SHIP','CHO_XAC_NHAN',1,1);
        INSERT INTO order_items(id,order_id,order_sn,sku,item_name,quantity,created_at,marketplace_item_id,marketplace_variant_id)
        VALUES ('oi-lock','ord-lock','SN-LOCK','SP-1','Item 1',1,1,'1001','2001');
      `);
      await f.ledger.reservePoolOrderCandidate(f.db, 'ord-lock', 'admin');
      assert.throws(() => f.raw.exec('UPDATE inventory_pool_runtime SET enabled = 0 WHERE singleton = 1'), /POOL_RUNTIME_RECONCILIATION_REQUIRED/);
      assert.equal((f.raw.prepare('SELECT pool_id FROM inventory_order_reservations WHERE order_id=?').get('ord-lock') as any).pool_id, p1);
    } finally {
      f.raw.close();
    }
  });

  it('exposes ADMIN-only no-store HTTP routes GET /pool-runtime/readiness and POST /pool-runtime/activate and recovers ambiguous timeout', async () => {
    let throwAfterCommit = false;
    const f = gateFixture({
      hooks: {
        failBatch: false,
        throwAfterCommitWhen: (sqls) => throwAfterCommit && sqls.some((s) => s.includes('inventory_pool_runtime_activations')),
      },
    });
    try {
      await seedReadyState(f);
      const req = (method: string, path: string, role?: string, body?: unknown, sub = 'owner-admin') =>
        f.app.request(
          '/api/v1/inventory' + path,
          {
            method,
            headers: {
              ...(role ? { 'X-Test-Role': role, 'X-Test-Sub': sub } : {}),
              ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
            },
            ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          },
          { DB: f.db }
        );

      // 401 & 403 RBAC + Cache-Control: no-store
      const unauth = await req('GET', '/pool-runtime/readiness');
      assert.equal(unauth.status, 401);
      assert.equal(unauth.headers.get('Cache-Control'), 'no-store');
      assert.equal((await req('GET', '/pool-runtime/readiness', 'WAREHOUSE_LEAD')).status, 403);
      assert.equal((await req('POST', '/pool-runtime/activate', 'PACKER', {})).status, 403);

      // Valid ADMIN readiness read
      const readyRes = await req('GET', '/pool-runtime/readiness', 'ADMIN');
      assert.equal(readyRes.status, 200);
      assert.equal(readyRes.headers.get('Cache-Control'), 'no-store');
      const readyData = ((await readyRes.json()) as any).data;
      assert.equal(readyData.ready, true);
      assert.equal(readyData.revision, 0);
      assert.match(readyData.readinessDigest, /^[0-9a-f]{64}$/);

      // Query policy support + invalid query fail-closed
      assert.equal((await req('GET', '/pool-runtime/readiness?allowSharedResidual=false', 'ADMIN')).status, 200);
      assert.equal((await req('GET', '/pool-runtime/readiness?policy=bad-json', 'ADMIN')).status, 400);

      // Activate requires confirmed: true
      const noConfirm = await req('POST', '/pool-runtime/activate', 'ADMIN', {
        confirmed: false,
        operationId: 'http-act-1',
        approvalRef: 'OWNER-REF-1',
        expectedRevision: 0,
        expectedReadinessDigest: readyData.readinessDigest,
      });
      assert.equal(noConfirm.status, 400);
      assert.equal(((await noConfirm.json()) as any).error.details.inventoryCode, 'CONFIRMATION_REQUIRED');

      // Ambiguous timeout after commit recovers cleanly via idempotency replay!
      throwAfterCommit = true;
      const actRes = await req(
        'POST',
        '/pool-runtime/activate',
        'ADMIN',
        {
          confirmed: true,
          operationId: 'http-act-timeout',
          approvalRef: 'OWNER-REF-HTTP',
          expectedRevision: readyData.revision,
          expectedReadinessDigest: readyData.readinessDigest,
          approvedBy: 'spoofed-user',
        },
        'real-owner-sub'
      );
      throwAfterCommit = false;
      assert.equal(actRes.status, 200);
      assert.equal(actRes.headers.get('Cache-Control'), 'no-store');
      const actJson = ((await actRes.json()) as any).data;
      assert.equal(actJson.activated, true);
      assert.equal(actJson.replayed, true);
      assert.equal(actJson.runtimeEnabled, true);
      assert.equal(actJson.revision, 1);
      assert.equal(actJson.activation.approvedBy, 'real-owner-sub');
    } finally {
      f.raw.close();
    }
  });

  it('autoActivateExactCatalogMappings links 1:1 matching SKUs, promotes exact drafts, preserves custom combos & skips stale/unmatched without creating phantom SKUs', async () => {
    const raw = new DatabaseSync(':memory:');
    const dir = new URL('../../services/app/migrations/', import.meta.url);
    for (const file of readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) raw.exec(readFileSync(new URL(file, dir), 'utf8'));
    raw.exec(`
      INSERT INTO shops(id, channel, shop_id, shop_name, created_at, updated_at)
      VALUES ('s1', 'tiktok', 'tt-1', 'TikTok Huy Vân', 1, 1);
      INSERT INTO inventory(id, sku, product_name, stock_quantity, reserved_quantity, updated_at)
      VALUES ('i1', 'SKU_MATCHED_1', 'Khớp 1', 15, 0, 1), ('i2', 'SKU_COMBO_A', 'Thành phần Combo', 30, 0, 1), ('i3', 'SKU_DRAFT_1', 'Nháp 1:1', 20, 0, 1);
    `);
    const db = createD1(raw);
    const service = new SkuMappingService();
    try {
      await service.saveCatalogPage(db, {
        channelId: 'tiktok',
        shopId: 'tt-1',
        hasMore: false,
        products: [
          { externalItemId: '1001', externalVariantId: '1', externalSku: 'SKU_MATCHED_1', title: 'SP Khớp Mới', variantName: null, price: 45000, stockQuantity: 10, stockSource: 'TIKTOK_SELLER_CENTER_REPORTED', status: 'NORMAL' },
          { externalItemId: '1002', externalVariantId: '2', externalSku: 'SKU_DRAFT_1', title: 'SP Có Nháp 1:1', variantName: null, price: 50000, stockQuantity: 5, stockSource: 'TIKTOK_SELLER_CENTER_REPORTED', status: 'NORMAL' },
          { externalItemId: '1003', externalVariantId: '3', externalSku: 'SKU_MATCHED_1', title: 'SP Combo Riêng', variantName: null, price: 99000, stockQuantity: 2, stockSource: 'TIKTOK_SELLER_CENTER_REPORTED', status: 'NORMAL' },
          { externalItemId: '1004', externalVariantId: '4', externalSku: 'SKU_MISSING_IN_INV', title: 'SP Chưa Có Trong Kho', variantName: null, price: 30000, stockQuantity: 1, stockSource: 'TIKTOK_SELLER_CENTER_REPORTED', status: 'NORMAL' },
          { externalItemId: '1005', externalVariantId: '5', externalSku: 'SKU_MATCHED_1', title: 'SP Đã Xóa Trên Sàn', variantName: null, price: 10000, stockQuantity: 0, stockSource: 'TIKTOK_SELLER_CENTER_REPORTED', status: 'SELLER_DELETE' },
        ],
      }, { operationId: 'tt-seed', expectedRevision: 0, cursor: null });

      // Existing 1:1 draft for 1002/2 and custom 2-unit draft for 1003/3
      await service.saveVariantRecipe(db, {
        channel: 'tiktok', shopId: 'tt-1', itemId: '1002', variantId: '2',
        expectedVersion: 0, operationId: 'draft-1to1', components: [{ masterSku: 'SKU_DRAFT_1', quantity: 1 }],
      }, 'admin');
      await service.saveVariantRecipe(db, {
        channel: 'tiktok', shopId: 'tt-1', itemId: '1003', variantId: '3',
        expectedVersion: 0, operationId: 'draft-combo', components: [{ masterSku: 'SKU_COMBO_A', quantity: 2 }],
      }, 'admin');

      const first = await service.autoActivateExactCatalogMappings(db, { channel: 'tiktok', shopId: 'tt-1' }, 'owner-1');
      assert.equal(first.activatedCount, 2, '1001/1 + 1002/2 exact matches must activate');
      assert.equal(first.alreadyActiveCount, 2);
      assert.equal(first.unmatchedCount, 1);
      assert.equal(first.skippedDraftComboCount, 1);
      assert.equal(first.skippedStaleCount, 1);
      assert.equal(first.hasMore, false);
      assert.equal(first.unmatchedSample.length, 1);
      assert.equal(first.unmatchedSample[0].externalSku, 'SKU_MISSING_IN_INV');
      // Phương án 1: never auto-create missing physical SKU
      assert.equal(raw.prepare("SELECT sku FROM inventory WHERE sku = 'SKU_MISSING_IN_INV'").get(), undefined);

      // Replay idempotency: repeated run makes 0 new activations
      const second = await service.autoActivateExactCatalogMappings(db, { channel: 'tiktok', shopId: 'tt-1' }, 'owner-1');
      assert.equal(second.activatedCount, 0);
      assert.equal(second.alreadyActiveCount, 2);

      // listCatalogVariants exposes matchedMasterSku and activeComponents cleanly
      const listed = await service.listCatalogVariants(db, { channel: 'tiktok', shopId: 'tt-1', limit: 10 });
      const byItem = new Map(listed.items.map((x: any) => [x.externalItemId, x]));
      assert.equal(byItem.get('1001').mappingState, 'ACTIVE');
      assert.deepEqual(byItem.get('1001').activeComponents, [{ masterSku: 'SKU_MATCHED_1', quantity: 1 }]);
      assert.equal(byItem.get('1001').matchedMasterSku, 'SKU_MATCHED_1');
      assert.equal(byItem.get('1002').mappingState, 'ACTIVE');
      assert.equal(byItem.get('1003').mappingState, 'DRAFT');
      assert.equal(byItem.get('1004').mappingState, 'PENDING_MAPPING');
      assert.equal(byItem.get('1004').matchedMasterSku, null);
      assert.equal(byItem.get('1005').mappingState, 'STALE');
    } finally {
      raw.close();
    }
  });

  it('Slice 1C Round 2: excludes/retires all 6 stale statuses, handles >60 D1 batch statements, counts retired explicit variants & enforces CAS against concurrent combo v2', async () => {
    const raw = new DatabaseSync(':memory:');
    const dir = new URL('../../services/app/migrations/', import.meta.url);
    for (const file of readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) raw.exec(readFileSync(new URL(file, dir), 'utf8'));
    raw.exec(`INSERT INTO shops(id, channel, shop_id, shop_name, created_at, updated_at) VALUES ('s2', 'shopee', 'sp-r2', 'Shopee R2', 1, 1);`);
    const insInv = raw.prepare("INSERT INTO inventory(id, sku, product_name, stock_quantity, reserved_quantity, updated_at) VALUES (?, ?, ?, 10, 0, 1)");
    for (let i = 1; i <= 25; i++) insInv.run(`ib${i}`, `SKU_B_${i}`, `Batch ${i}`);
    insInv.run('i-race', 'SKU_RACE', 'Race Master');
    insInv.run('i-combo', 'SKU_COMBO_R2', 'Combo Master');

    const db = createD1(raw);
    const service = new SkuMappingService();
    try {
      const products: any[] = [];
      for (let i = 1; i <= 25; i++) {
        products.push({ externalItemId: String(1000 + i), externalVariantId: '1', externalSku: `SKU_B_${i}`, title: `B ${i}`, variantName: null, price: 10000, stockQuantity: 5, stockSource: 'SHOPEE_AVAILABLE', status: 'NORMAL' });
      }
      const staleStatuses = ['DELETED', 'REMOVED', 'BANNED', 'STOPPED', 'UNLISTED', 'ARCHIVED'];
      staleStatuses.forEach((st, idx) => {
        products.push({ externalItemId: String(2000 + idx), externalVariantId: '1', externalSku: 'SKU_B_1', title: `Stale ${st}`, variantName: null, price: 10000, stockQuantity: 0, stockSource: 'SHOPEE_AVAILABLE', status: st });
      });
      products.push({ externalItemId: '3001', externalVariantId: '1', externalSku: 'SKU_B_1', title: 'Retired Row', variantName: null, price: 10000, stockQuantity: 0, stockSource: 'SHOPEE_AVAILABLE', status: 'NORMAL' });

      await service.saveCatalogPage(db, { channelId: 'shopee', shopId: 'sp-r2', hasMore: false, products }, { operationId: 'r2-seed', expectedRevision: 0, cursor: null });
      raw.prepare("UPDATE inventory_catalog_variants SET retired_at = 5000 WHERE channel = 'shopee' AND shop_id = 'sp-r2' AND item_id = '3001'").run();

      const res = await service.autoActivateExactCatalogMappings(db, { channel: 'shopee', shopId: 'sp-r2' }, 'owner-r2');
      assert.equal(res.activatedCount, 25, '75 statements (>60 CHUNK_STMTS) must flush cleanly across D1 batches');
      assert.equal(res.skippedStaleCount, 6);

      const listed = await service.listCatalogVariants(db, { channel: 'shopee', shopId: 'sp-r2', limit: 50 });
      for (const [idx, st] of staleStatuses.entries()) {
        const found = listed.items.find((x: any) => x.externalItemId === String(2000 + idx));
        assert.equal(found?.mappingState, 'STALE', `${st} must map to STALE`);
        assert.equal(found?.isStale, true);
      }
      const retiredRes = await service.retireStaleCatalogVariants(db, { channel: 'shopee', shopId: 'sp-r2', includeInactiveStatus: true }, 'owner-r2');
      assert.equal(retiredRes.retiredCount, 6);

      const expRet = await service.autoActivateExactCatalogMappings(db, { channel: 'shopee', shopId: 'sp-r2', variants: [{ itemId: '3001', variantId: '1' }] }, 'owner-r2');
      assert.equal(expRet.activatedCount, 0);
      assert.equal(expRet.skippedStaleCount, 1);

      // CAS race test: draft v1 read, then concurrent v2 combo saved before db.batch executes
      await service.saveCatalogPage(db, {
        channelId: 'shopee', shopId: 'sp-r2', hasMore: false,
        products: [{ externalItemId: '4001', externalVariantId: '1', externalSku: 'SKU_RACE', title: 'Race Item', variantName: null, price: 20000, stockQuantity: 3, stockSource: 'SHOPEE_AVAILABLE', status: 'NORMAL' }],
      }, { operationId: 'r2-race', expectedRevision: 1, cursor: null });
      await service.saveVariantRecipe(db, {
        channel: 'shopee', shopId: 'sp-r2', itemId: '4001', variantId: '1', expectedVersion: 0, operationId: 'v1-race', components: [{ masterSku: 'SKU_RACE', quantity: 1 }],
      }, 'admin');

      let injected = false;
      const raceDb: D1Database = {
        prepare: (sql: string) => db.prepare(sql),
        dump: () => db.dump(),
        exec: (sql: string) => db.exec(sql),
        batch: async (stmts: D1PreparedStatement[]) => {
          if (!injected) {
            injected = true;
            await service.saveVariantRecipe(db, {
              channel: 'shopee', shopId: 'sp-r2', itemId: '4001', variantId: '1', expectedVersion: 1, operationId: 'v2-combo-concurrent', components: [{ masterSku: 'SKU_COMBO_R2', quantity: 2 }],
            }, 'admin');
          }
          return db.batch(stmts);
        },
      };
      const raceRes = await service.autoActivateExactCatalogMappings(raceDb, { channel: 'shopee', shopId: 'sp-r2', variants: [{ itemId: '4001', variantId: '1' }] }, 'owner-r2');
      assert.equal(raceRes.activatedCount, 0, 'SQL CAS must block stale v1 promotion after concurrent combo v2 save');
      assert.equal(raw.prepare("SELECT 1 FROM inventory_active_recipe_versions WHERE item_id = '4001'").get(), undefined);
    } finally {
      raw.close();
    }
  });

  it('Slice 2 D1 hotfix: saveCatalogPage returns real changedCount/skippedCount and explicit autoActivate uses CROSS JOIN index seek without shop COUNT(*)', async () => {
    const raw = new DatabaseSync(':memory:');
    const dir = new URL('../../services/app/migrations/', import.meta.url);
    for (const file of readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) raw.exec(readFileSync(new URL(file, dir), 'utf8'));
    raw.exec(`INSERT INTO shops(id, channel, shop_id, shop_name, created_at, updated_at) VALUES ('s-sl2', 'shopee', 'sp-sl2', 'Shop Slice 2', 1, 1);`);
    raw.exec(`INSERT INTO inventory(id, sku, product_name, stock_quantity, reserved_quantity, updated_at) VALUES ('i-sl2-1', 'SKU_SL2_1', 'Item 1', 10, 0, 1), ('i-sl2-2', 'SKU_SL2_2', 'Item 2', 20, 0, 1);`);
    const baseDb = createD1(raw);
    const executedSqls: string[] = [];
    const trackedDb: D1Database = {
      prepare(sql: string) {
        executedSqls.push(sql);
        const stmt = baseDb.prepare(sql);
        const origBind = stmt.bind.bind(stmt);
        stmt.bind = (...args: unknown[]) => origBind(...args);
        return stmt;
      },
      dump: () => baseDb.dump(),
      exec: (sql: string) => baseDb.exec(sql),
      batch: (stmts: D1PreparedStatement[]) => baseDb.batch(stmts),
    };
    const service = new SkuMappingService();
    try {
      const v1 = { externalItemId: '5001', externalVariantId: '1', externalSku: 'SKU_SL2_1', title: 'Item 1', variantName: null, price: 15000, stockQuantity: 10, stockSource: 'SHOPEE_AVAILABLE' as const, status: 'NORMAL' };
      const v2 = { externalItemId: '5002', externalVariantId: '1', externalSku: 'SKU_SL2_2', title: 'Item 2', variantName: null, price: 25000, stockQuantity: 20, stockSource: 'SHOPEE_AVAILABLE' as const, status: 'NORMAL' };

      const first = await service.saveCatalogPage(trackedDb, { channelId: 'shopee', shopId: 'sp-sl2', hasMore: false, products: [v1, v2] }, { operationId: 'sl2-1', expectedRevision: 0, cursor: null });
      assert.equal(first.changedCount, 2);
      assert.equal(first.skippedCount, 0);

      const repeat = await service.saveCatalogPage(trackedDb, { channelId: 'shopee', shopId: 'sp-sl2', hasMore: false, products: [v1, v2] }, { operationId: 'sl2-2', expectedRevision: 1, cursor: null });
      assert.equal(repeat.replayed, false);
      assert.equal(repeat.changedCount, 0);
      assert.equal(repeat.skippedCount, 2);

      const partial = await service.saveCatalogPage(trackedDb, { channelId: 'shopee', shopId: 'sp-sl2', hasMore: false, products: [{ ...v1, stockQuantity: 18 }, v2] }, { operationId: 'sl2-3', expectedRevision: 2, cursor: null });
      assert.equal(partial.changedCount, 1);
      assert.equal(partial.skippedCount, 1);

      const replay = await service.saveCatalogPage(trackedDb, { channelId: 'shopee', shopId: 'sp-sl2', hasMore: false, products: [{ ...v1, stockQuantity: 18 }, v2] }, { operationId: 'sl2-3', expectedRevision: 2, cursor: null });
      assert.equal(replay.replayed, true);
      assert.equal(replay.changedCount, 0);
      assert.equal(replay.skippedCount, 2);

      executedSqls.length = 0;
      const autoRes = await service.autoActivateCatalogPageMappings(trackedDb, 'shopee', 'sp-sl2', [v1, v2], 'owner-sl2');
      assert.equal(autoRes.activatedCount, 2);
      assert.equal(autoRes.alreadyActiveCount, 2);
      assert.equal(executedSqls.some(s => /SELECT COUNT\(\*\)/i.test(s)), false, 'Per-page explicit autoActivate must skip full-shop COUNT(*)');

      const eqp = raw.prepare(`EXPLAIN QUERY PLAN
        SELECT c.channel, c.shop_id, c.item_id, c.variant_id
        FROM json_each('[{"itemId":"5001","variantId":"1"}]') j
        CROSS JOIN inventory_catalog_variants c
          ON c.channel = 'shopee' AND c.shop_id = 'sp-sl2'
         AND c.item_id = json_extract(j.value, '$.itemId')
         AND c.variant_id = json_extract(j.value, '$.variantId')`).all() as Array<{ detail: string }>;
      assert.ok(eqp[0]?.detail?.includes('SCAN j'), `Expected json_each driving loop first: ${JSON.stringify(eqp)}`);
      assert.ok(eqp.some(r => /SEARCH c USING.*(item_id=\? AND variant_id=\?)/i.test(r.detail)), `Expected exact PK lookup on c: ${JSON.stringify(eqp)}`);
    } finally {
      raw.close();
    }
  });
});
