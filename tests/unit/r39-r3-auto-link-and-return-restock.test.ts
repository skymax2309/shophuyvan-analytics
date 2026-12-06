import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { DatabaseSync } from 'node:sqlite';
import workerApp from '../../services/app/src/index.ts';
import { StaffAuthService } from '../../services/app/src/modules/auth/staff-auth.service.ts';
import { SkuMappingService } from '../../services/app/src/modules/inventory/sku-mapping.service.ts';
import { InventoryLedgerError, InventoryLedgerService } from '../../services/app/src/modules/inventory/inventory-ledger.service.ts';
import { OrderReturnsService } from '../../services/app/src/modules/orders/order-returns.service.ts';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';

function applyMigrations(sqlite: DatabaseSync) {
  const migrationsDir = path.resolve(import.meta.dirname, '../../services/app/migrations');
  for (const f of fs.readdirSync(migrationsDir).filter((x) => x.endsWith('.sql')).sort()) {
    sqlite.exec(fs.readFileSync(path.join(migrationsDir, f), 'utf8'));
  }
}

async function seedAdminEnv(sqlite: DatabaseSync) {
  applyMigrations(sqlite);
  const db = createD1(sqlite);
  const { bucket } = createR2();
  const now = Date.now();
  sqlite.exec(`
    INSERT INTO tenants (id, name, created_at) VALUES ('inhouse_default', 'Shop Huy Van', ${now});
    INSERT INTO users (id, tenant_id, email, password_hash, full_name, role, allowed_shop_ids_json, status, created_at, updated_at)
    VALUES ('st_adm', 'inhouse_default', 'adm@shophuyvan.vn', 'hash', 'Admin', 'ADMIN', '["*"]', 'ACTIVE', ${now}, ${now});
    INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, app_category, environment, created_at, updated_at)
    VALUES
      ('s_laz', 'lazada', 'laz_1', 'Lazada 1', 'ACTIVE', 'inhouse', 'live', ${now}, ${now}),
      ('s_ttk', 'tiktok', 'ttk_1', 'TikTok 1', 'ACTIVE', 'inhouse', 'live', ${now}, ${now});
  `);
  const env: any = {
    ENVIRONMENT: 'test',
    DB: db,
    BUCKET: bucket,
    REPORTS_BUCKET: bucket,
    OMIHUB_MASTER_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    OMIHUB_JWT_SECRET: 'r39-r3-test-jwt-secret-32-chars!!',
  };
  const authSvc = new StaffAuthService(env.OMIHUB_JWT_SECRET);
  const token = await authSvc.issueJwt(
    {
      id: 'st_adm',
      tenantId: 'inhouse_default',
      email: 'adm@shophuyvan.vn',
      fullName: 'Admin',
      role: 'ADMIN',
      allowedShopIds: ['*'],
      status: 'ACTIVE',
      createdAt: now,
    },
    { tv: 1, sv: 1 }
  );
  return { db, env, token, now };
}

describe('Slice R3: Core 2-Way SKU Auto-Link & Honest Product-Core Return Restock', () => {
  it('TC-R3-01: autoActivateExactCatalogMappings finds CI matches past 100 unmatched rows, paginates hasMore, skips manualUnlink/combos/collisions', async () => {
    const sqlite = new DatabaseSync(':memory:');
    try {
      const { db, now } = await seedAdminEnv(sqlite);
      sqlite.exec(`
        INSERT INTO inventory (id, sku, product_name, stock_quantity, reserved_quantity, min_stock_alert, updated_at)
        VALUES
          ('inv1', 'LATE_MATCH_K112', 'Bang keo nano K112', 12, 0, 5, ${now}),
          ('inv2', 'DUP_SKU', 'Upper dup', 5, 0, 1, ${now}),
          ('inv3', 'dup_sku', 'Lower dup', 6, 0, 1, ${now}),
          ('inv4', 'MANUAL_SKU', 'Manual unlinked', 10, 0, 1, ${now}),
          ('inv5', 'COMBO_PART_A', 'Part A', 20, 0, 1, ${now});
      `);

      const products: any[] = [];
      // 110 unmatched rows first (IDs 1000..1109) — would have exhausted old LIMIT 100 CI scan
      for (let i = 0; i < 110; i++) {
        products.push({
          externalItemId: String(1000 + i),
          externalVariantId: '1',
          externalSku: `NO_SUCH_SKU_${i}`,
          title: `Unmatched ${i}`,
          variantName: null,
          status: 'active',
          price: 25000,
          stockQuantity: 10,
          stockSource: 'LAZADA_REPORTED',
        });
      }
      // 8 case-insensitive matches AFTER the 110 unmatched rows (IDs 2001..2008)
      for (let j = 1; j <= 8; j++) {
        products.push({
          externalItemId: String(2000 + j),
          externalVariantId: '1',
          externalSku: 'late_match_k112',
          title: `Lazada CI ${j}`,
          variantName: null,
          status: 'active',
          price: 29000,
          stockQuantity: 15,
          stockSource: 'LAZADA_REPORTED',
        });
      }
      // Collision mix case (should fail closed), manual unlink, and combo draft
      products.push(
        {
          externalItemId: '3001',
          externalVariantId: '1',
          externalSku: 'Dup_Sku',
          title: 'Ambiguous Case',
          variantName: null,
          status: 'active',
          price: 10000,
          stockQuantity: 1,
          stockSource: 'LAZADA_REPORTED',
        },
        {
          externalItemId: '3002',
          externalVariantId: '1',
          externalSku: 'manual_sku',
          title: 'Manual Unlink',
          variantName: null,
          status: 'active',
          price: 10000,
          stockQuantity: 1,
          stockSource: 'LAZADA_REPORTED',
        },
        {
          externalItemId: '3003',
          externalVariantId: '1',
          externalSku: 'late_match_k112',
          title: 'Custom Combo Draft',
          variantName: null,
          status: 'active',
          price: 50000,
          stockQuantity: 3,
          stockSource: 'LAZADA_REPORTED',
        }
      );

      const svc = new SkuMappingService();
      await svc.saveCatalogPage(
        db,
        { channelId: 'lazada', shopId: 'laz_1', hasMore: false, products },
        { operationId: 'r3-seed-1', expectedRevision: 0, cursor: null }
      );
      await svc.saveVariantRecipe(
        db,
        {
          channel: 'lazada',
          shopId: 'laz_1',
          itemId: '3003',
          variantId: '1',
          expectedVersion: 0,
          operationId: 'r3-combo-draft',
          components: [{ masterSku: 'COMBO_PART_A', quantity: 2 }],
        },
        'admin'
      );
      // Mark 3002 as manually unlinked
      sqlite.exec(`
        UPDATE inventory_catalog_variants
        SET content_json = json_set(content_json, '$.manualUnlinkAt', ${now})
        WHERE channel = 'lazada' AND shop_id = 'laz_1' AND item_id = '3002' AND variant_id = '1';
      `);

      // Pass 1 with limit=5 activates first 5 of 8 late CI matches and sets hasMore=true
      const p1 = await svc.autoActivateExactCatalogMappings(
        db,
        { channel: 'lazada', shopId: 'laz_1', limit: 5 },
        'owner-1'
      );
      assert.equal(p1.activatedCount, 5);
      assert.equal(p1.hasMore, true);
      assert.equal(p1.skippedDraftComboCount, 1);
      assert.equal(p1.skippedManualUnlinkCount, 1);
      assert.equal(p1.unmatchedCount, 111); // 110 NO_SUCH_SKU + 1 Dup_Sku

      // Pass 2 activates remaining 3 CI matches and returns hasMore=false
      const p2 = await svc.autoActivateExactCatalogMappings(
        db,
        { channel: 'lazada', shopId: 'laz_1', limit: 5 },
        'owner-1'
      );
      assert.equal(p2.activatedCount, 3);
      assert.equal(p2.hasMore, false);

      const activeCnt = (sqlite
        .prepare("SELECT COUNT(*) AS cnt FROM inventory_active_recipe_versions WHERE shop_id = 'laz_1'")
        .get() as any).cnt;
      assert.equal(activeCnt, 8);
    } finally {
      sqlite.close();
    }
  });

  it('TC-R3-02: POST /inventory/products auto-links matching Lazada & TikTok catalog variants without manual click', async () => {
    const sqlite = new DatabaseSync(':memory:');
    try {
      const { db, env, token } = await seedAdminEnv(sqlite);
      const svc = new SkuMappingService();
      await svc.saveCatalogPage(
        db,
        {
          channelId: 'lazada',
          shopId: 'laz_1',
          hasMore: false,
          products: [
            {
              externalItemId: '5001',
              externalVariantId: '1',
              externalSku: 'moc_dan_tuong_k11',
              title: 'Moc dan tuong K11',
              variantName: 'Bac',
              status: 'active',
              price: 19000,
              stockQuantity: 40,
              stockSource: 'LAZADA_REPORTED',
            },
            {
              externalItemId: '5002',
              externalVariantId: '1',
              externalSku: 'moc_dan_tuong_k11',
              title: 'Moc K11 (Manual Unlinked)',
              variantName: 'Den',
              status: 'active',
              price: 19000,
              stockQuantity: 10,
              stockSource: 'LAZADA_REPORTED',
            },
          ],
        },
        { operationId: 'seed-laz-2', expectedRevision: 0, cursor: null }
      );
      sqlite.exec(`
        UPDATE inventory_catalog_variants
        SET content_json = json_set(content_json, '$.manualUnlinkAt', 1700000000000)
        WHERE channel = 'lazada' AND shop_id = 'laz_1' AND item_id = '5002' AND variant_id = '1';
      `);
      await svc.saveCatalogPage(
        db,
        {
          channelId: 'tiktok',
          shopId: 'ttk_1',
          hasMore: false,
          products: [
            {
              externalItemId: '6001',
              externalVariantId: '1',
              externalSku: 'MOC_DAN_TUONG_K11',
              title: 'TikTok Moc K11',
              variantName: 'Bac',
              status: '2',
              price: 21000,
              stockQuantity: 25,
              stockSource: 'TIKTOK_SELLER_CENTER_REPORTED',
            },
          ],
        },
        { operationId: 'seed-ttk-2', expectedRevision: 0, cursor: null }
      );

      // Creating the physical SKU in warehouse must immediately auto-link Lazada 5001 & TikTok 6001 (while skipping manual-unlinked 5002)
      const createRes = await workerApp.fetch(
        new Request('http://localhost/api/v1/inventory/products', {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify({
            sku: 'MOC_DAN_TUONG_K11',
            productName: 'Moc Dan Tuong K11',
            stockQuantity: 50,
            sellingPrice: 20000,
            costPrice: 8000,
            minStockAlert: 5,
            createOnly: true,
          }),
        }),
        env
      );
      assert.equal(createRes.status, 200, await createRes.clone().text());
      const createJson: any = await createRes.json();
      assert.equal(createJson.data.autoActivated.activatedCount, 2);
      assert.equal(createJson.data.autoActivated.skippedManualUnlinkCount, 0);

      const lazAfter = await svc.listCatalogVariants(db, { channel: 'lazada', shopId: 'laz_1', limit: 10 });
      const lazById = new Map(lazAfter.items.map((x: any) => [x.externalItemId, x]));
      assert.equal(lazById.get('5001').mappingState, 'ACTIVE');
      assert.deepEqual(lazById.get('5001').activeComponents, [{ masterSku: 'MOC_DAN_TUONG_K11', quantity: 1 }]);
      assert.equal(lazById.get('5002').mappingState, 'PENDING_MAPPING');

      const ttkAfter = await svc.listCatalogVariants(db, { channel: 'tiktok', shopId: 'ttk_1', limit: 10 });
      assert.equal(ttkAfter.items[0].mappingState, 'ACTIVE');
      assert.deepEqual(ttkAfter.items[0].activeComponents, [{ masterSku: 'MOC_DAN_TUONG_K11', quantity: 1 }]);
    } finally {
      sqlite.close();
    }
  });

  it('TC-R3-03: restockReturnedOrder & confirmReturnReceipt expand active Product-Core combo recipes and CI SKUs atomically', async () => {
    const sqlite = new DatabaseSync(':memory:');
    try {
      const { db, env, token, now } = await seedAdminEnv(sqlite);
      sqlite.exec(`
        INSERT INTO inventory (id, sku, product_name, stock_quantity, reserved_quantity, cost_price, updated_at)
        VALUES
          ('i_a', 'COMP_KEO', 'Keo don', 10, 0, 5000, ${now}),
          ('i_b', 'COMP_VIT', 'Vit inox', 20, 0, 1000, ${now}),
          ('i_c', 'SINGLE_CI_K112', 'Bang keo K112', 7, 0, 9000, ${now});
      `);

      const svc = new SkuMappingService();
      await svc.saveCatalogPage(
        db,
        {
          channelId: 'lazada',
          shopId: 'laz_1',
          hasMore: false,
          products: [
            {
              externalItemId: '7001',
              externalVariantId: '1',
              externalSku: 'LAZ-COMBO-KEO-VIT',
              title: 'Combo 2 keo + 3 vit',
              variantName: null,
              status: 'active',
              price: 49000,
              stockQuantity: 8,
              stockSource: 'LAZADA_REPORTED',
            },
          ],
        },
        { operationId: 'seed-combo-3', expectedRevision: 0, cursor: null }
      );
      const draft = await svc.saveVariantRecipe(
        db,
        {
          channel: 'lazada',
          shopId: 'laz_1',
          itemId: '7001',
          variantId: '1',
          expectedVersion: 0,
          operationId: 'draft-combo-3',
          components: [
            { masterSku: 'COMP_KEO', quantity: 2 },
            { masterSku: 'COMP_VIT', quantity: 3 },
          ],
        },
        'admin'
      );
      await svc.activateVariantRecipe(
        db,
        {
          channel: 'lazada',
          shopId: 'laz_1',
          itemId: '7001',
          variantId: '1',
          expectedVersion: draft.version,
          operationId: 'act-combo-3',
        },
        'admin'
      );

      sqlite.exec(`
        INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at)
        VALUES ('o_combo', 'laz_1', 'LAZ_ORD_COMBO_1', 'lazada', 'RETURNED', 'KHIEU_NAI', 98000, 'VND', ${now}, ${now});
        INSERT INTO order_items (id, order_id, order_sn, sku, item_name, quantity, price, created_at)
        VALUES
          ('oi_1', 'o_combo', 'LAZ_ORD_COMBO_1', 'laz-combo-keo-vit', 'Combo 2 keo + 3 vit', 2, 49000, ${now}),
          ('oi_2', 'o_combo', 'LAZ_ORD_COMBO_1', 'single_ci_k112', 'Bang keo K112', 1, 15000, ${now});
        INSERT INTO return_orders (id, order_sn, shop_id, channel, return_type, return_status, restocked, created_at, updated_at)
        VALUES ('ret:lazada:laz_1:LAZ_ORD_COMBO_1', 'LAZ_ORD_COMBO_1', 'laz_1', 'lazada', 'RETURN_REFUND', 'PENDING', 0, ${now}, ${now});
      `);

      const res = await workerApp.fetch(
        new Request('http://localhost/api/v1/returns/ret%3Alazada%3Alaz_1%3ALAZ_ORD_COMBO_1/confirm-receipt', {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ shopId: 'laz_1', condition: 'SELLABLE' }),
        }),
        env
      );
      assert.equal(res.status, 200, await res.clone().text());
      const json: any = await res.json();
      assert.equal(json.data.ok, true);
      assert.deepEqual(new Set(json.data.restockedSkus), new Set(['COMP_KEO', 'COMP_VIT', 'SINGLE_CI_K112']));

      const keoAfter = (sqlite.prepare("SELECT stock_quantity FROM inventory WHERE sku = 'COMP_KEO'").get() as any).stock_quantity;
      const vitAfter = (sqlite.prepare("SELECT stock_quantity FROM inventory WHERE sku = 'COMP_VIT'").get() as any).stock_quantity;
      const ciAfter = (sqlite.prepare("SELECT stock_quantity FROM inventory WHERE sku = 'SINGLE_CI_K112'").get() as any).stock_quantity;
      assert.equal(keoAfter, 14, '10 + (2 qty * 2 comp) = 14');
      assert.equal(vitAfter, 26, '20 + (2 qty * 3 comp) = 26');
      assert.equal(ciAfter, 8, '7 + 1 = 8');

      const ledgerRows = sqlite
        .prepare("SELECT sku, delta_physical, movement_type FROM stock_movements_ledger WHERE order_sn = 'LAZ_ORD_COMBO_1' ORDER BY sku")
        .all() as any[];
      assert.equal(ledgerRows.length, 3);
      assert.deepEqual(
        ledgerRows.map((r) => ({ sku: r.sku, delta: r.delta_physical, type: r.movement_type })),
        [
          { sku: 'COMP_KEO', delta: 4, type: 'RETURN_RESTOCK' },
          { sku: 'COMP_VIT', delta: 6, type: 'RETURN_RESTOCK' },
          { sku: 'SINGLE_CI_K112', delta: 1, type: 'RETURN_RESTOCK' },
        ]
      );

      // Direct restockReturnedOrder on an unmapped SKU still throws SKU_NOT_FOUND
      const ledgerSvc = new InventoryLedgerService(svc);
      await assert.rejects(
        () => ledgerSvc.restockReturnedOrder(db, { channel: 'lazada', shopId: 'laz_1', orderSn: 'NONE', items: [{ sku: 'MISSING_X', quantity: 1 }], operatorId: 'adm' }),
        (err: any) => err instanceof InventoryLedgerError && err.code === 'SKU_NOT_FOUND'
      );
    } finally {
      sqlite.close();
    }
  });

  it('TC-R3-04: confirmReturnReceipt fails closed (409) when 0 SKUs map, and recovers legacy fake-RESTOCKED rows idempotently', async () => {
    const sqlite = new DatabaseSync(':memory:');
    try {
      const { env, token, now } = await seedAdminEnv(sqlite);
      sqlite.exec(`
        INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at)
        VALUES
          ('o_unmap', 'laz_1', 'LAZ_UNMAPPED_1', 'lazada', 'RETURNED', 'KHIEU_NAI', 50000, 'VND', ${now}, ${now}),
          ('o_fake', 'laz_1', 'LAZ_FAKE_DONE_1', 'lazada', 'RETURNED', 'KHIEU_NAI', 60000, 'VND', ${now}, ${now});
        INSERT INTO order_items (id, order_id, order_sn, sku, item_name, quantity, price, created_at)
        VALUES
          ('oi_u', 'o_unmap', 'LAZ_UNMAPPED_1', '1651036352-UNMAPPED-0', 'Hang chua map', 2, 25000, ${now}),
          ('oi_f', 'o_fake', 'LAZ_FAKE_DONE_1', '1977589209-FAKE-1', 'Hang da lo RESTOCKED', 3, 20000, ${now});
        INSERT INTO return_orders (id, order_sn, shop_id, channel, return_type, return_status, restocked, created_at, updated_at)
        VALUES
          ('ret:lazada:laz_1:LAZ_UNMAPPED_1', 'LAZ_UNMAPPED_1', 'laz_1', 'lazada', 'RETURN_REFUND', 'PENDING', 0, ${now}, ${now}),
          ('ret:lazada:laz_1:LAZ_FAKE_DONE_1', 'LAZ_FAKE_DONE_1', 'laz_1', 'lazada', 'RETURN_REFUND', 'RESTOCKED', 1, ${now}, ${now});
      `);

      // 1. Listing surfaces needs_restock_reconcile=true for fake-RESTOCKED order with 0 ledger rows
      const list1 = await workerApp.fetch(
        new Request('http://localhost/api/v1/returns?shop_id=laz_1', {
          headers: { authorization: `Bearer ${token}` },
        }),
        env
      );
      assert.equal(list1.status, 200);
      const list1Json: any = await list1.json();
      const fakeRow = list1Json.data.items.find((r: any) => r.order_sn === 'LAZ_FAKE_DONE_1');
      assert.equal(fakeRow.restocked_ledger_count, 0);
      assert.equal(fakeRow.restocked_ledger_qty, 0);
      assert.equal(fakeRow.needs_restock_reconcile, true);

      // 2. Confirming unmapped SELLABLE return must 409 and NOT mark RESTOCKED
      const failUnmap = await workerApp.fetch(
        new Request('http://localhost/api/v1/returns/ret%3Alazada%3Alaz_1%3ALAZ_UNMAPPED_1/confirm-receipt', {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ shopId: 'laz_1', condition: 'SELLABLE' }),
        }),
        env
      );
      assert.equal(failUnmap.status, 409);
      const failJson: any = await failUnmap.json();
      assert.equal(failJson.error.code, 'UNMAPPED_RETURN_SKUS');
      const unmapDb = sqlite.prepare("SELECT return_status, restocked FROM return_orders WHERE order_sn = 'LAZ_UNMAPPED_1'").get() as any;
      assert.equal(unmapDb.return_status, 'PENDING');
      assert.equal(unmapDb.restocked, 0);

      // 3. Reconciling fake-RESTOCKED while still unmapped also fails closed with 409
      const failFake = await workerApp.fetch(
        new Request('http://localhost/api/v1/returns/ret%3Alazada%3Alaz_1%3ALAZ_FAKE_DONE_1/confirm-receipt', {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ shopId: 'laz_1', condition: 'SELLABLE' }),
        }),
        env
      );
      assert.equal(failFake.status, 409);

      // 4. Now create warehouse SKU & legacy mapping for FAKE-1, then confirm/reconcile once
      sqlite.exec(`
        INSERT INTO inventory (id, sku, product_name, stock_quantity, reserved_quantity, cost_price, updated_at)
        VALUES ('inv_f1', 'WH_RECOVER_1', 'SP Phuc Hoi 1', 10, 0, 5000, ${now});
        INSERT INTO sku_channel_mappings (id, tenant_id, master_sku, shop_id, channel, external_item_id, external_sku, auto_sync_stock, ratio, updated_at)
        VALUES ('map_f1', 'inhouse_default', 'WH_RECOVER_1', 'laz_1', 'lazada', '999', '1977589209-FAKE-1', 1, 1, ${now});
      `);

      const recOk = await workerApp.fetch(
        new Request('http://localhost/api/v1/returns/ret%3Alazada%3Alaz_1%3ALAZ_FAKE_DONE_1/confirm-receipt', {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ shopId: 'laz_1', condition: 'SELLABLE', note: 'Bo sung kho' }),
        }),
        env
      );
      assert.equal(recOk.status, 200, await recOk.clone().text());
      const recJson: any = await recOk.json();
      assert.equal(recJson.data.reconciled, true);
      assert.deepEqual(recJson.data.restockedSkus, ['WH_RECOVER_1']);
      assert.equal((sqlite.prepare("SELECT stock_quantity FROM inventory WHERE sku = 'WH_RECOVER_1'").get() as any).stock_quantity, 13);

      // Re-running after recovery returns alreadyConfirmed=true and does not double-increment stock
      const recReplay = await workerApp.fetch(
        new Request('http://localhost/api/v1/returns/ret%3Alazada%3Alaz_1%3ALAZ_FAKE_DONE_1/confirm-receipt', {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ shopId: 'laz_1', condition: 'SELLABLE' }),
        }),
        env
      );
      assert.equal(recReplay.status, 200);
      assert.equal((await recReplay.json() as any).data.alreadyConfirmed, true);
      assert.equal((sqlite.prepare("SELECT stock_quantity FROM inventory WHERE sku = 'WH_RECOVER_1'").get() as any).stock_quantity, 13);

      // Listing now reflects restocked_ledger_count=1, restocked_ledger_qty=3, needs_restock_reconcile=false
      const list2 = await workerApp.fetch(
        new Request('http://localhost/api/v1/returns?shop_id=laz_1', {
          headers: { authorization: `Bearer ${token}` },
        }),
        env
      );
      const fakeAfter = (await list2.json() as any).data.items.find((r: any) => r.order_sn === 'LAZ_FAKE_DONE_1');
      assert.equal(fakeAfter.restocked_ledger_count, 1);
      assert.equal(fakeAfter.restocked_ledger_qty, 3);
      assert.equal(fakeAfter.needs_restock_reconcile, false);

      // 5. Batch confirm with only unmapped order -> 409; DAMAGED on unmapped order -> 200 RECEIVED
      const batchFail = await workerApp.fetch(
        new Request('http://localhost/api/v1/returns/batch-confirm-receipt', {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ returnIds: ['ret:lazada:laz_1:LAZ_UNMAPPED_1'], condition: 'SELLABLE' }),
        }),
        env
      );
      assert.equal(batchFail.status, 409);

      const dmgOk = await workerApp.fetch(
        new Request('http://localhost/api/v1/returns/ret%3Alazada%3Alaz_1%3ALAZ_UNMAPPED_1/confirm-receipt', {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ shopId: 'laz_1', condition: 'DAMAGED', note: 'Hang vo' }),
        }),
        env
      );
      assert.equal(dmgOk.status, 200);
      const dmgDb = sqlite.prepare("SELECT return_status, restocked FROM return_orders WHERE order_sn = 'LAZ_UNMAPPED_1'").get() as any;
      assert.equal(dmgDb.return_status, 'RECEIVED');
      assert.equal(dmgDb.restocked, 0);
    } finally {
      sqlite.close();
    }
  });

  it('TC-R3-05: FE order-returns-manager.js surfaces reconcile warning/button on Desktop & Mobile (0 table) and keeps modal open on 409', async () => {
    const mgrSrc = fs.readFileSync(
      path.resolve(import.meta.dirname, '../../apps/fe/js/orders/order-returns-manager.js'),
      'utf8'
    );
    const elements = new Map<string, any>();
    const makeEl = (id?: string) => {
      let _inner = '';
      const el: any = {
        id: id || '',
        className: '',
        style: {},
        dataset: {},
        textContent: '',
        value: '',
        disabled: false,
        classList: {
          set: new Set<string>(),
          add(c: string) { this.set.add(c); },
          remove(c: string) { this.set.delete(c); },
          toggle(c: string, f?: boolean) { if (f === undefined ? !this.set.has(c) : f) this.set.add(c); else this.set.delete(c); },
          contains(c: string) { return this.set.has(c); },
        },
        children: [] as any[],
        listeners: {} as Record<string, Function[]>,
        get innerHTML() { return _inner; },
        set innerHTML(v: string) {
          _inner = String(v || '');
          if (_inner === '') {
            el.children = [];
            el._subSlots = null;
          } else if (_inner.includes('id="shv-ret-results-wrap"')) {
            el._subSlots = {
              '#shv-ret-results-wrap': makeEl('shv-ret-results-wrap'),
              '#shv-ret-tabs-wrap': makeEl('shv-ret-tabs-wrap'),
              '#shv-ret-batch-slot': makeEl('shv-ret-batch-slot'),
            };
          }
        },
        appendChild(child: any) {
          this.children.push(child);
          child.parentNode = this;
          if (child.id) elements.set(child.id, child);
          return child;
        },
        removeChild(child: any) {
          this.children = this.children.filter((x: any) => x !== child);
          if (child) child.parentNode = null;
          return child;
        },
        addEventListener(ev: string, fn: Function) {
          this.listeners[ev] = this.listeners[ev] || [];
          this.listeners[ev].push(fn);
        },
        querySelector(sel: string) {
          if (sel === '#shv-ret-results-wrap' || sel === '#shv-ret-tabs-wrap' || sel === '#shv-ret-batch-slot') {
            if (!el._innerReady && !el._subSlots) return null;
            el._subSlots = el._subSlots || {};
            if (!el._subSlots[sel]) el._subSlots[sel] = makeEl(sel.slice(1));
            return el._subSlots[sel];
          }
          if (sel.startsWith('#')) return elements.get(sel.slice(1)) || null;
          if (sel === 'input[name="shv_ret_condition"]:checked') return { value: 'SELLABLE' };
          return null;
        },
        querySelectorAll(sel: string) {
          if (sel === 'input[name="shv_ret_condition"]') return [{ value: 'SELLABLE', checked: true }, { value: 'DAMAGED', checked: false }];
          return [];
        },
      };
      if (id) elements.set(id, el);
      return el;
    };
    const deskHost = makeEl('orders-desktop-workbench-host');
    const mobHost = makeEl('orders-mobile-webapp-host');
    const registerModalIds = () => {
      for (const mid of ['shv-ret-modal-ordersn', 'shv-ret-modal-items', 'shv-ret-modal-warn', 'shv-ret-modal-error', 'shv-ret-modal-note', 'shv-ret-modal-submit']) {
        if (!elements.has(mid)) makeEl(mid);
      }
    };
    const bodyEl = makeEl('__body__');
    bodyEl.appendChild = function (c: any) {
      this.children.push(c);
      if (c.id) elements.set(c.id, c);
      if (c.id === 'modal-confirm-return-receipt') registerModalIds();
      return c;
    };

    let activeSurface = 'desktop';
    const sampleItems = [
      {
        id: 'ret:lazada:200166591213:111',
        return_sn: '111',
        order_sn: '477798257936531',
        shop_id: '200166591213',
        shop_name: 'Lazada Main',
        channel: 'lazada',
        return_type: 'RETURN_REFUND',
        return_status: 'RESTOCKED',
        ui_status: 'RESTOCKED',
        restocked: 1,
        restocked_ledger_count: 0,
        restocked_ledger_qty: 0,
        needs_restock_reconcile: true,
        items: [{ sku: 'UNMAPPED-SKU-1', item_name: 'San pham X', quantity: 2, warehouse_linked: false }],
      },
    ];

    const toasts: string[] = [];
    const windowObj: any = {
      innerWidth: 1366,
      OmiHubOrderRouter: { getActiveSurface: () => activeSurface },
      showToast: (m: string) => { toasts.push(m); },
      openModal: (id: string) => { elements.get(id)?.classList.add('active'); },
      closeModal: (id: string) => { elements.get(id)?.classList.remove('active'); },
      apiRequest: async (method: string, url: string) => {
        if (method === 'GET' && url === '/api/v1/returns') {
          return {
            ok: true,
            status: 200,
            json: {
              success: true,
              data: {
                items: sampleItems,
                counts: { all: 1, failedDelivery: 0, returnRefund: 1, lost: 0, pending: 0, shipperReturned: 0, restocked: 1 },
                channelCounts: { all: 1, shopee: 0, lazada: 1, tiktok: 0 },
              },
            },
          };
        }
        if (method === 'POST' && url.includes('/confirm-receipt')) {
          return {
            ok: false,
            status: 409,
            json: {
              success: false,
              error: { code: 'UNMAPPED_RETURN_SKUS', message: 'Chưa thể cộng kho: SKU sàn chưa liên kết SKU kho (UNMAPPED-SKU-1).' },
            },
          };
        }
        return { ok: true, status: 200, json: { success: true, data: {} } };
      },
    };
    const sandbox: any = {
      window: windowObj,
      document: {
        body: bodyEl,
        getElementById: (id: string) => elements.get(id) || null,
        querySelector: () => null,
        querySelectorAll: () => [],
        createElement: () => makeEl(),
      },
      console, setTimeout, clearTimeout, Date, Math, JSON, Number, String, Boolean, Array, Object, Set, Map, RegExp, Error, Promise,
      encodeURIComponent, decodeURIComponent,
    };
    windowObj.window = windowObj;
    windowObj.document = sandbox.document;
    vm.runInNewContext(mgrSrc, sandbox);

    const mgr = windowObj.OmiHubReturnsManager;
    assert.ok(mgr);
    mgr.openReturnsWorkspace('all', { surface: 'desktop' });
    await new Promise((r) => setTimeout(r, 25));
    const deskRoot = deskHost.children[0];
    const deskHtml = (deskRoot?.querySelector('#shv-ret-results-wrap')?.innerHTML || '') + '\n' + (deskRoot?.innerHTML || '');
    assert.ok(deskHtml.includes('Chưa cộng sổ kho (0 SKU)'));
    assert.ok(deskHtml.includes('Nhập kho bổ sung'));
    assert.ok(deskHtml.includes('<table'));

    activeSurface = 'mobile';
    windowObj.innerWidth = 390;
    mgr.openReturnsWorkspace('all', { surface: 'mobile' });
    await new Promise((r) => setTimeout(r, 25));
    const mobRoot = mobHost.children[0];
    const mobHtml = (mobRoot?.querySelector('#shv-ret-results-wrap')?.innerHTML || '') + '\n' + (mobRoot?.innerHTML || '');
    assert.ok(mobHtml.includes('Chưa cộng sổ kho (0 SKU)'));
    assert.ok(mobHtml.includes('Nhập kho bổ sung'));
    assert.equal(mobHtml.includes('<table'), false, 'Mobile WebApp returns MUST have 0 <table> tags');

    // Trigger "Nhập kho bổ sung" click on root to open confirm modal
    const fakeConfirmBtn = {
      getAttribute: (name: string) => (name === 'data-ret-action' ? 'open-confirm' : name === 'data-ret-id' ? 'ret:lazada:200166591213:111' : null),
    };
    mobRoot.listeners.click[0]({
      target: {
        closest: (sel: string) => (sel.includes('data-ret-action') ? fakeConfirmBtn : null),
      },
    });
    assert.ok(elements.get('shv-ret-modal-warn')?.textContent.includes('UNMAPPED-SKU-1'));
    const submitListeners = elements.get('shv-ret-modal-submit')?.listeners?.click || [];
    assert.ok(submitListeners.length > 0);
    await submitListeners[0]();
    assert.equal(elements.get('modal-confirm-return-receipt')?.classList.contains('active'), true, 'Modal must stay open on 409');
    assert.ok(elements.get('shv-ret-modal-error')?.textContent.includes('UNMAPPED-SKU-1'));
    assert.ok(toasts.some((t) => t.includes('UNMAPPED-SKU-1')));
  });
});
