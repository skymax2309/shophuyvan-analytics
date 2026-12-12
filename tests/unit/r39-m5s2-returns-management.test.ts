import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { DatabaseSync } from 'node:sqlite';
import workerApp from '../../services/app/src/index.ts';
import { StaffAuthService } from '../../services/app/src/modules/auth/staff-auth.service.ts';
import { InventoryLedgerService } from '../../services/app/src/modules/inventory/inventory-ledger.service.ts';
import { SkuMappingService } from '../../services/app/src/modules/inventory/sku-mapping.service.ts';
import {
  OrderReturnsService,
  classifyReturnType,
  mapMarketplaceReturnToStatus,
  buildDeterministicReturnId,
} from '../../services/app/src/modules/orders/order-returns.service.ts';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';

function applyMigrations(sqlite: DatabaseSync) {
  const migrationsDir = path.resolve(import.meta.dirname, '../../services/app/migrations');
  for (const f of fs.readdirSync(migrationsDir).filter((x) => x.endsWith('.sql')).sort()) {
    sqlite.exec(fs.readFileSync(path.join(migrationsDir, f), 'utf8'));
  }
}

describe('M5 Slice 2: Returns Management (Failed Delivery vs Return/Refund) + Inventory Restock', () => {
  it('TC-M5S2-01: classifies return types and maps marketplace return statuses accurately', () => {
    assert.equal(classifyReturnType('FAILED_DELIVERY'), 'FAILED_DELIVERY');
    assert.equal(classifyReturnType('DELIVERY_FAILED'), 'FAILED_DELIVERY');
    assert.equal(classifyReturnType('TO_RETURN'), 'FAILED_DELIVERY');
    assert.equal(classifyReturnType('LOST_BY_3PL'), 'LOST');
    assert.equal(classifyReturnType('DAMAGED_BY_3PL'), 'LOST');
    assert.equal(classifyReturnType('RETURN_REQUESTED'), 'RETURN_REFUND');
    assert.equal(classifyReturnType('REVERSE_APPROVED'), 'RETURN_REFUND');
    assert.equal(classifyReturnType('PROCESSING', 'RETURN_REFUND'), 'RETURN_REFUND');

    assert.equal(mapMarketplaceReturnToStatus('PROCESSING'), 'PENDING');
    assert.equal(mapMarketplaceReturnToStatus('ACCEPTED'), 'PENDING');
    assert.equal(mapMarketplaceReturnToStatus('REFUND_PAID'), 'SHIPPER_RETURNED');
    assert.equal(mapMarketplaceReturnToStatus('COMPLETED'), 'SHIPPER_RETURNED');
    assert.equal(mapMarketplaceReturnToStatus('CANCELLED'), 'REJECTED');
  });

  it('TC-M5S2-02: backfills polled ledger/orders, preserves RESTOCKED state, and enforces RBAC tenant scope', async () => {
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const db = createD1(sqlite);
    const now = Date.now();

    sqlite.exec(`
      INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, app_category, environment, created_at, updated_at)
      VALUES
        ('s1', 'shopee', '166563639', 'chihuy2309', 'ACTIVE', 'inhouse', 'live', ${now}, ${now}),
        ('s2', 'lazada', '200166591213', 'kinhdoanhonline', 'ACTIVE', 'inhouse', 'live', ${now}, ${now});

      INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, tracking_number, shipping_carrier, created_at, updated_at)
      VALUES
        ('261118KY4DA6KN', '166563639', '261118KY4DA6KN', 'shopee', 'COMPLETED', 'DA_GIAO_HANG', 397000, 'VND', 'VN261665030297U', 'SPX Express', ${now - 3600000}, ${now}),
        ('534000FAIL001', '200166591213', '534000FAIL001', 'lazada', 'FAILED_DELIVERY', 'KHIEU_NAI', 180000, 'VND', 'LXVN999888777', 'LEX VN', ${now - 1800000}, ${now});

      INSERT INTO order_items (id, order_id, order_sn, sku, item_name, quantity, price, created_at)
      VALUES
        ('it1', '261118KY4DA6KN', '261118KY4DA6KN', 'SKU-A', 'Keo Dan', 2, 198500, ${now}),
        ('it2', '534000FAIL001', '534000FAIL001', 'SKU-B', 'Bang Keo', 1, 180000, ${now});

      INSERT INTO order_event_ledger (event_id, channel, shop_id, order_sn, event_ts, status, outcome, payload_hash, created_at)
      VALUES
        ('ret_shopee_166563639_REVERSE_APPROVED_261125070G9Q24N', 'shopee', '166563639', '261118KY4DA6KN', ${now - 500}, 'REVERSE_APPROVED', 'APPLY_UPDATE', 'ret:261125070G9Q24N:REFUND_PAID:${now - 500}', ${now});
    `);

    const svc = new OrderReturnsService();
    const resAll = await svc.listReturns(db, { autoBackfill: true });
    assert.equal(resAll.total, 2);
    assert.equal(resAll.counts.returnRefund, 1);
    assert.equal(resAll.counts.failedDelivery, 1);
    assert.equal(resAll.counts.shipperReturned, 1);
    assert.equal(resAll.counts.pending, 1);

    // Fail-closed empty allowedShopIds
    const resEmptyScope = await svc.listReturns(db, { allowedShopIds: [], autoBackfill: false });
    assert.equal(resEmptyScope.total, 0);

    const shopeeRetId = buildDeterministicReturnId('shopee', '166563639', '261125070G9Q24N', false);
    const ledgerSvc = new InventoryLedgerService(new SkuMappingService());
    sqlite.exec(`
      INSERT INTO inventory (id, sku, product_name, stock_quantity, reserved_quantity, cost_price, updated_at)
      VALUES ('inv1', 'SKU-A', 'Keo Dan', 10, 0, 50000, ${now});
    `);

    const confirmRes = await svc.confirmReturnReceipt(db, ledgerSvc, {
      returnId: shopeeRetId,
      condition: 'SELLABLE',
      operatorId: 'op_1',
    });
    assert.equal(confirmRes.ok, true);
    assert.equal(confirmRes.alreadyConfirmed, false);
    assert.deepEqual(confirmRes.restockedSkus, ['SKU-A']);

    // Re-polling the marketplace event MUST NOT clobber RESTOCKED status
    await svc.upsertMarketplaceReturn(db, {
      returnId: '261125070G9Q24N',
      orderSn: '261118KY4DA6KN',
      shopId: '166563639',
      channel: 'shopee',
      rawStatus: 'PROCESSING',
      eventTs: now + 5000,
    });
    const rowAfterPoll = sqlite.prepare('SELECT return_status, restocked FROM return_orders WHERE id = ?').get(shopeeRetId) as any;
    assert.equal(rowAfterPoll.return_status, 'RESTOCKED');
    assert.equal(rowAfterPoll.restocked, 1);

    // Tenant scope filter
    const lazadaOnly = await svc.listReturns(db, { allowedShopIds: ['200166591213'], autoBackfill: false });
    assert.equal(lazadaOnly.total, 1);
    assert.equal(lazadaOnly.items[0].order_sn, '534000FAIL001');
  });

  it('TC-M5S2-03: HTTP routes enforce auth/RBAC, idempotently restock sellable goods, and skip restock for damaged items', async () => {
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const db = createD1(sqlite);
    const { bucket } = createR2();
    const now = Date.now();

    sqlite.exec(`
      INSERT INTO tenants (id, name, created_at) VALUES ('inhouse_default', 'Shop Huy Van', ${now});
      INSERT INTO users (id, tenant_id, email, password_hash, full_name, role, allowed_shop_ids_json, status, created_at, updated_at)
      VALUES
        ('st_op', 'inhouse_default', 'kho@shophuyvan.vn', 'hash', 'Kho Lead', 'WAREHOUSE_LEAD', '["166563639"]', 'ACTIVE', ${now}, ${now}),
        ('st_cskh', 'inhouse_default', 'cskh@shophuyvan.vn', 'hash', 'CSKH', 'CSKH', '["166563639"]', 'ACTIVE', ${now}, ${now}),
        ('st_other', 'inhouse_default', 'other@shophuyvan.vn', 'hash', 'Other', 'OPERATOR', '["999999"]', 'ACTIVE', ${now}, ${now});

      INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, app_category, environment, created_at, updated_at)
      VALUES ('s1', 'shopee', '166563639', 'chihuy2309', 'ACTIVE', 'inhouse', 'live', ${now}, ${now});

      INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at)
      VALUES
        ('ORD_SELL', '166563639', 'ORD_SELL', 'shopee', 'FAILED_DELIVERY', 'KHIEU_NAI', 100000, 'VND', ${now}, ${now}),
        ('ORD_DMG', '166563639', 'ORD_DMG', 'shopee', 'RETURNED', 'KHIEU_NAI', 100000, 'VND', ${now}, ${now});

      INSERT INTO order_items (id, order_id, order_sn, sku, item_name, quantity, price, created_at)
      VALUES
        ('i1', 'ORD_SELL', 'ORD_SELL', 'SKU-1', 'San pham 1 (dong 1)', 2, 30000, ${now}),
        ('i1b', 'ORD_SELL', 'ORD_SELL', 'SKU-1', 'San pham 1 (dong 2)', 1, 30000, ${now}),
        ('i2', 'ORD_SELL', 'ORD_SELL', 'SKU-MISSING', 'Chua map kho', 1, 10000, ${now}),
        ('i3', 'ORD_DMG', 'ORD_DMG', 'SKU-1', 'San pham 1', 2, 50000, ${now});

      INSERT INTO inventory (id, sku, product_name, stock_quantity, reserved_quantity, cost_price, updated_at)
      VALUES ('inv1', 'SKU-1', 'San pham 1', 5, 0, 15000, ${now});

      INSERT INTO return_orders (id, order_sn, shop_id, channel, return_type, return_status, restocked, created_at, updated_at)
      VALUES
        ('ret-ord:shopee:166563639:ORD_SELL', 'ORD_SELL', '166563639', 'shopee', 'FAILED_DELIVERY', 'PENDING', 0, ${now}, ${now}),
        ('ret-ord:shopee:166563639:ORD_DMG', 'ORD_DMG', '166563639', 'shopee', 'RETURN_REFUND', 'SHIPPER_RETURNED', 0, ${now}, ${now});
    `);

    const env = {
      ENVIRONMENT: 'test',
      DB: db as any,
      BUCKET: bucket as any,
      REPORTS_BUCKET: bucket as any,
      OMIHUB_MASTER_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      OMIHUB_JWT_SECRET: 'r39-m5s2-jwt-secret-min-32chars!',
    };

    // 1. Unauthenticated must 401
    const unauthRes = await workerApp.fetch(new Request('http://localhost/api/v1/returns'), env);
    assert.equal(unauthRes.status, 401);

    const authSvc = new StaffAuthService(env.OMIHUB_JWT_SECRET);
    const token = await authSvc.issueJwt(
      {
        id: 'st_op',
        tenantId: 'inhouse_default',
        email: 'kho@shophuyvan.vn',
        fullName: 'Kho Lead',
        role: 'WAREHOUSE_LEAD',
        allowedShopIds: ['166563639'],
        status: 'ACTIVE',
        createdAt: now,
      },
      { tv: 1, sv: 1 }
    );

    // 1b. Authenticated GET /api/v1/returns returns seeded records with counts
    const listRes = await workerApp.fetch(
      new Request('http://localhost/api/v1/returns?return_type=FAILED_DELIVERY', {
        headers: { authorization: `Bearer ${token}` },
      }),
      env
    );
    const listBodyText = await listRes.clone().text();
    assert.equal(listRes.status, 200, listBodyText);
    const listJson: any = await listRes.json();
    assert.equal(listJson.success, true);
    assert.equal(listJson.data.items.length, 1);
    assert.equal(listJson.data.counts.all, 2);

    // 2. Confirm SELLABLE -> +3 physical stock for SKU-1, SKU-MISSING reported gracefully
    const confirmSell = await workerApp.fetch(
      new Request('http://localhost/api/v1/returns/ret-ord%3Ashopee%3A166563639%3AORD_SELL/confirm-receipt', {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ shopId: '166563639', condition: 'SELLABLE', note: 'Nguyen ven' }),
      }),
      env
    );
    assert.equal(confirmSell.status, 200);
    const sellJson: any = await confirmSell.json();
    assert.equal(sellJson.success, true);
    assert.deepEqual(sellJson.data.restockedSkus, ['SKU-1']);
    assert.deepEqual(sellJson.data.unmappedSkus, ['SKU-MISSING']);

    let invRow = sqlite.prepare('SELECT stock_quantity FROM inventory WHERE sku = ?').get('SKU-1') as any;
    assert.equal(invRow.stock_quantity, 8);

    // 3. Re-confirm same return -> idempotent replay, stock stays 8
    const replaySell = await workerApp.fetch(
      new Request('http://localhost/api/v1/returns/ret-ord%3Ashopee%3A166563639%3AORD_SELL/confirm-receipt', {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ shopId: '166563639', condition: 'SELLABLE' }),
      }),
      env
    );
    assert.equal(replaySell.status, 200);
    const replayJson: any = await replaySell.json();
    assert.equal(replayJson.data.alreadyConfirmed, true);
    invRow = sqlite.prepare('SELECT stock_quantity FROM inventory WHERE sku = ?').get('SKU-1') as any;
    assert.equal(invRow.stock_quantity, 8);

    // 4. Confirm DAMAGED -> marks RECEIVED, does NOT increment inventory stock_quantity
    const confirmDmg = await workerApp.fetch(
      new Request('http://localhost/api/v1/returns/ret-ord%3Ashopee%3A166563639%3AORD_DMG/confirm-receipt', {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ shopId: '166563639', condition: 'DAMAGED', note: 'Vo vo hop' }),
      }),
      env
    );
    assert.equal(confirmDmg.status, 200);
    const dmgJson: any = await confirmDmg.json();
    assert.equal(dmgJson.data.condition, 'DAMAGED');
    invRow = sqlite.prepare('SELECT stock_quantity FROM inventory WHERE sku = ?').get('SKU-1') as any;
    assert.equal(invRow.stock_quantity, 8);
    const dmgDbRow = sqlite.prepare('SELECT return_status, restocked FROM return_orders WHERE id = ?').get('ret-ord:shopee:166563639:ORD_DMG') as any;
    assert.equal(dmgDbRow.return_status, 'RECEIVED');
    assert.equal(dmgDbRow.restocked, 0);

    // 5. Negative RBAC checks: CSKH role and cross-shop staff must receive 403
    const cskhToken = await authSvc.issueJwt(
      {
        id: 'st_cskh',
        tenantId: 'inhouse_default',
        email: 'cskh@shophuyvan.vn',
        fullName: 'CSKH',
        role: 'CSKH',
        allowedShopIds: ['166563639'],
        status: 'ACTIVE',
        createdAt: now,
      },
      { tv: 1, sv: 1 }
    );
    const cskhDeny = await workerApp.fetch(
      new Request('http://localhost/api/v1/returns/ret-ord%3Ashopee%3A166563639%3AORD_DMG/confirm-receipt', {
        method: 'POST',
        headers: { authorization: `Bearer ${cskhToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ shopId: '166563639', condition: 'SELLABLE' }),
      }),
      env
    );
    assert.equal(cskhDeny.status, 403);

    const otherToken = await authSvc.issueJwt(
      {
        id: 'st_other',
        tenantId: 'inhouse_default',
        email: 'other@shophuyvan.vn',
        fullName: 'Other',
        role: 'OPERATOR',
        allowedShopIds: ['999999'],
        status: 'ACTIVE',
        createdAt: now,
      },
      { tv: 1, sv: 1 }
    );
    const crossShopDeny = await workerApp.fetch(
      new Request('http://localhost/api/v1/returns/ret-ord%3Ashopee%3A166563639%3AORD_DMG/confirm-receipt', {
        method: 'POST',
        headers: { authorization: `Bearer ${otherToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ condition: 'SELLABLE' }),
      }),
      env
    );
    assert.equal(crossShopDeny.status, 403);
  });

  it('TC-M5S2-04: FE order-returns-manager.js boots cleanly, wires Desktop/Mobile tabs, toggles real DOM IDs, and includes script in gate boot', async () => {
    const gateBootSrc = fs.readFileSync(path.resolve(import.meta.dirname, '../../apps/fe/js/dashboard/omihub-gate-boot.js'), 'utf8');
    assert.ok(gateBootSrc.includes('./js/orders/order-returns-manager.js'));

    const periodJs = fs.readFileSync(path.resolve(import.meta.dirname, '../../apps/fe/js/orders/order-period-history.js'), 'utf8');
    const mobileJs = fs.readFileSync(path.resolve(import.meta.dirname, '../../apps/fe/js/orders/order-fulfillment-mobile.js'), 'utf8');
    assert.ok(periodJs.includes('btn-period-returns'));
    assert.ok(mobileJs.includes('shv-ord-mob-returns-btn'));
    assert.ok(periodJs.includes('modal-confirm-return-receipt'));

    const mgrSrc = fs.readFileSync(path.resolve(import.meta.dirname, '../../apps/fe/js/orders/order-returns-manager.js'), 'utf8');
    const calls: any[] = [];
    const windowObj: any = {
      apiRequest: async (method: string, url: string, opts: any) => {
        calls.push({ method, url, opts });
        return {
          ok: true,
          status: 200,
          json: {
            success: true,
            data: {
              items: [
                {
                  id: 'ret:shopee:166563639:R1',
                  return_sn: 'R1',
                  order_sn: '261118KY4DA6KN',
                  shop_id: '166563639',
                  shop_name: 'chihuy2309',
                  channel: 'shopee',
                  return_type: 'RETURN_REFUND',
                  return_status: 'PENDING',
                  ui_status: 'PENDING',
                  total_amount: 150000,
                  refund_amount: 150000,
                  restocked: 0,
                  items: [{ sku: 'SKU-1', item_name: 'Keo Dan', quantity: 1, price: 150000 }],
                  created_at: Date.now(),
                  updated_at: Date.now(),
                },
              ],
              total: 1,
              counts: { all: 1, failedDelivery: 0, returnRefund: 1, lost: 0, pending: 1, shipperReturned: 0, restocked: 0 },
            },
          },
        };
      },
      showToast: () => {},
    };
    windowObj.window = windowObj;

    const makeEl = (id: string) => ({
      id,
      style: { display: '' },
      dataset: {} as Record<string, string>,
      innerHTML: '',
      textContent: '',
      children: [] as any[],
      className: '',
      classList: {
        _set: new Set<string>(),
        toggle(c: string, f?: boolean) {
          if (f === true) this._set.add(c);
          else if (f === false) this._set.delete(c);
        },
        contains(c: string) {
          return this._set.has(c);
        },
      },
      addEventListener: () => {},
      querySelector: () => null,
      insertBefore(el: any) {
        this.children.push(el);
      },
      appendChild(el: any) {
        this.children.push(el);
      },
    });
    const orderView = makeEl('view-order-list');
    const domBySelector: Record<string, any> = {
      '#order-period-load-more-bar': makeEl('order-period-load-more-bar'),
      '#shv-orders-mobile-root .shv-ord-mob-search-wrap': makeEl('mob-search-wrap'),
      '#shv-ord-mob-list': makeEl('shv-ord-mob-list'),
    };
    const domById: Record<string, any> = {
      'view-order-list': orderView,
      'order-period-toolbar': makeEl('order-period-toolbar'),
    };

    const documentObj: any = {
      createElement: () => makeEl('dyn'),
      getElementById: (id: string) => {
        if (id === 'shv-returns-workspace') return orderView.children.find((c: any) => c.id === id) || null;
        return domById[id] || null;
      },
      querySelector: (sel: string) => domBySelector[sel] || null,
    };
    const ctx = vm.createContext({ window: windowObj, document: documentObj, console, setTimeout, clearTimeout });
    vm.runInContext(mgrSrc, ctx);
    assert.equal(typeof windowObj.OmiHubReturnsManager.openReturnsWorkspace, 'function');
    assert.equal(typeof windowObj.OmiHubReturnsManager.syncReturnsNow, 'function');

    windowObj.OmiHubReturnsManager.openReturnsWorkspace();
    assert.equal(domBySelector['#order-period-load-more-bar'].style.display, 'none');
    assert.equal(domBySelector['#shv-orders-mobile-root .shv-ord-mob-search-wrap'].style.display, 'none');
    assert.equal(domBySelector['#shv-ord-mob-list'].style.display, 'none');

    await new Promise((r) => setTimeout(r, 15));
    assert.equal(calls.some((c) => c.method === 'GET' && c.url === '/api/v1/returns'), true);

    windowObj.OmiHubReturnsManager.closeReturnsWorkspace();
    assert.equal(domBySelector['#order-period-load-more-bar'].style.display, '');
    assert.equal(domBySelector['#shv-orders-mobile-root .shv-ord-mob-search-wrap'].style.display, '');
    assert.equal(domBySelector['#shv-ord-mob-list'].style.display, '');
  });
});
