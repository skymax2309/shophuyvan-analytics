import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { DatabaseSync } from 'node:sqlite';
import workerApp from '../../services/app/src/index.ts';
import { StaffAuthService } from '../../services/app/src/modules/auth/staff-auth.service.ts';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';

function applyMigrations(sqlite: DatabaseSync) {
  const migrationsDir = path.resolve(import.meta.dirname, '../../services/app/migrations');
  for (const f of fs.readdirSync(migrationsDir).filter((x) => x.endsWith('.sql')).sort()) {
    sqlite.exec(fs.readFileSync(path.join(migrationsDir, f), 'utf8'));
  }
}

describe('M5 Option A2: Batch Prepare Orders & Batch Packing (DA_DONG_GOI)', () => {
  it('TC-M5A2-01: POST /api/v1/orders/batch-pack enforces auth/RBAC/shop-scope, rejects ambiguous/terminal/incomplete orders, prevents LIMIT truncation, and CAS transitions to DA_DONG_GOI', async () => {
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const db = createD1(sqlite);
    const { bucket } = createR2();
    const now = Date.now();

    sqlite.exec(`
      INSERT INTO tenants (id, name, created_at) VALUES ('inhouse_default', 'Shop Huy Van', ${now});
      INSERT INTO users (id, tenant_id, email, password_hash, full_name, role, allowed_shop_ids_json, status, created_at, updated_at)
      VALUES
        ('st_packer', 'inhouse_default', 'packer@shophuyvan.vn', 'hash', 'Packer A', 'PACKER', '["shop_1","shop_1b"]', 'ACTIVE', ${now}, ${now}),
        ('st_zero', 'inhouse_default', 'zero@shophuyvan.vn', 'hash', 'Zero Shop', 'PACKER', '[]', 'ACTIVE', ${now}, ${now});

      INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, app_category, environment, created_at, updated_at)
      VALUES
        ('s1', 'shopee', 'shop_1', 'Shop 1', 'ACTIVE', 'inhouse', 'live', ${now}, ${now}),
        ('s1b', 'shopee', 'shop_1b', 'Shop 1B', 'ACTIVE', 'inhouse', 'live', ${now}, ${now}),
        ('s2', 'shopee', 'shop_2', 'Shop 2', 'ACTIVE', 'inhouse', 'live', ${now}, ${now}),
        ('s3', 'shopee', 'shop_3', 'Shop 3', 'ACTIVE', 'inhouse', 'live', ${now}, ${now}),
        ('s4', 'shopee', 'shop_4', 'Shop 4', 'ACTIVE', 'inhouse', 'live', ${now}, ${now});

      INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, payment_status, tracking_number, shipping_carrier, created_at, updated_at)
      VALUES
        ('ord_1', 'shop_1', 'ORD-PACK-01', 'shopee', 'READY_TO_SHIP', 'CHO_IN_DON', 150000, 'VND', 'PAID', 'SPX-1001', 'SPX Express', ${now}, ${now}),
        ('ord_2', 'shop_1', 'ORD-PACK-02', 'shopee', 'PROCESSED', 'DA_IN_DON', 220000, 'VND', 'COD', 'SPX-1002', 'SPX Express', ${now}, ${now}),
        ('ord_3', 'shop_1', 'ORD-ALREADY', 'shopee', 'PROCESSED', 'DA_DONG_GOI', 100000, 'VND', 'PAID', 'SPX-1003', 'SPX Express', ${now}, ${now}),
        ('ord_cancel', 'shop_1', 'ORD-CANCEL', 'shopee', 'CANCELLED', 'DA_HUY', 100000, 'VND', 'PAID', 'SPX-9999', 'SPX Express', ${now}, ${now}),
        ('ord_ret', 'shop_1', 'ORD-RETURN', 'shopee', 'TO_RETURN', 'DA_IN_DON', 100000, 'VND', 'PAID', 'SPX-RET1', 'SPX Express', ${now}, ${now}),
        ('ord_comp', 'shop_1', 'ORD-COMPLETED', 'shopee', 'COMPLETED', 'CHO_DONG_GOI', 100000, 'VND', 'PAID', 'SPX-CMP1', 'SPX Express', ${now}, ${now}),
        ('ord_no_items', 'shop_1', 'ORD-NO-ITEMS', 'shopee', 'READY_TO_SHIP', 'CHO_IN_DON', 0, 'VND', 'PAID', 'SPX-ZERO', 'SPX Express', ${now}, ${now}),
        ('ord_amb_a', 'shop_1', 'ORD-DUP-A', 'shopee', 'READY_TO_SHIP', 'CHO_IN_DON', 120000, 'VND', 'PAID', 'SPX-DUP', 'SPX Express', ${now}, ${now}),
        ('ord_amb_b', 'shop_1b', 'ORD-DUP-B', 'shopee', 'READY_TO_SHIP', 'CHO_IN_DON', 120000, 'VND', 'PAID', 'SPX-DUP', 'SPX Express', ${now}, ${now}),
        ('ord_f2', 'shop_2', 'ORD-OTHER-2', 'shopee', 'READY_TO_SHIP', 'CHO_IN_DON', 300000, 'VND', 'PAID', 'SPX-SHARED-FORBIDDEN', 'SPX Express', ${now}, ${now}),
        ('ord_f3', 'shop_3', 'ORD-OTHER-3', 'shopee', 'READY_TO_SHIP', 'CHO_IN_DON', 300000, 'VND', 'PAID', 'SPX-SHARED-FORBIDDEN', 'SPX Express', ${now}, ${now}),
        ('ord_f4', 'shop_4', 'ORD-OTHER-4', 'shopee', 'READY_TO_SHIP', 'CHO_IN_DON', 300000, 'VND', 'PAID', 'SPX-SHARED-FORBIDDEN', 'SPX Express', ${now}, ${now}),
        ('ord_in_after_3', 'shop_1', 'ORD-AFTER-3', 'shopee', 'READY_TO_SHIP', 'CHO_IN_DON', 190000, 'VND', 'PAID', 'SPX-SHARED-FORBIDDEN', 'SPX Express', ${now}, ${now}),
        ('ord_cross_trk', 'shop_2', 'ORD-OTHER-TRK', 'shopee', 'READY_TO_SHIP', 'CHO_IN_DON', 250000, 'VND', 'PAID', 'SPX-TRK-ONLY-2', 'SPX Express', ${now}, ${now});

      INSERT INTO order_items (id, order_id, order_sn, sku, item_name, quantity, price, created_at)
      VALUES
        ('i1', 'ord_1', 'ORD-PACK-01', 'SKU-1', 'Item 1', 1, 150000, ${now}),
        ('i2', 'ord_2', 'ORD-PACK-02', 'SKU-2', 'Item 2', 1, 220000, ${now}),
        ('i3', 'ord_3', 'ORD-ALREADY', 'SKU-3', 'Item 3', 1, 100000, ${now}),
        ('i4', 'ord_in_after_3', 'ORD-AFTER-3', 'SKU-4', 'Item 4', 1, 190000, ${now});
    `);

    const env = {
      ENVIRONMENT: 'test',
      DB: db as any,
      BUCKET: bucket as any,
      REPORTS_BUCKET: bucket as any,
      OMIHUB_MASTER_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      OMIHUB_JWT_SECRET: 'r39-m5a2-jwt-secret-min-32chars!',
    };

    const unauth = await workerApp.fetch(
      new Request('http://localhost/api/v1/orders/batch-pack', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ codes: ['ORD-PACK-01'] }),
      }),
      env
    );
    assert.equal(unauth.status, 401);

    const authSvc = new StaffAuthService(env.OMIHUB_JWT_SECRET);
    const packerToken = await authSvc.issueJwt(
      {
        id: 'st_packer',
        tenantId: 'inhouse_default',
        email: 'packer@shophuyvan.vn',
        fullName: 'Packer A',
        role: 'PACKER',
        allowedShopIds: ['shop_1', 'shop_1b'],
        status: 'ACTIVE',
        createdAt: now,
      },
      { tv: 1, sv: 1 }
    );
    const zeroToken = await authSvc.issueJwt(
      {
        id: 'st_zero',
        tenantId: 'inhouse_default',
        email: 'zero@shophuyvan.vn',
        fullName: 'Zero Shop',
        role: 'PACKER',
        allowedShopIds: [],
        status: 'ACTIVE',
        createdAt: now,
      },
      { tv: 1, sv: 1 }
    );

    const zeroRes = await workerApp.fetch(
      new Request('http://localhost/api/v1/orders/batch-pack', {
        method: 'POST',
        headers: { authorization: `Bearer ${zeroToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ codes: ['ORD-PACK-01'] }),
      }),
      env
    );
    assert.equal(zeroRes.status, 403);

    // Empty & >100 validation
    const emptyRes = await workerApp.fetch(
      new Request('http://localhost/api/v1/orders/batch-pack', {
        method: 'POST',
        headers: { authorization: `Bearer ${packerToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ codes: [] }),
      }),
      env
    );
    assert.equal(emptyRes.status, 400);

    const tooManyCodes = Array.from({ length: 101 }, (_, idx) => `CODE-${idx}`);
    const tooManyRes = await workerApp.fetch(
      new Request('http://localhost/api/v1/orders/batch-pack', {
        method: 'POST',
        headers: { authorization: `Bearer ${packerToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ codes: tooManyCodes }),
      }),
      env
    );
    assert.equal(tooManyRes.status, 400);

    // Pack mixed order_sn + tracking_number + alreadyPacked + terminal/incomplete + ambiguous + cross-shop tracking + LIMIT truncation check
    const packRes = await workerApp.fetch(
      new Request('http://localhost/api/v1/orders/batch-pack', {
        method: 'POST',
        headers: { authorization: `Bearer ${packerToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          codes: [
            'ORD-PACK-01',
            'SPX-1002',
            'ORD-ALREADY',
            'ORD-CANCEL',
            'ORD-RETURN',
            'ORD-COMPLETED',
            'ORD-NO-ITEMS',
            'SPX-DUP',
            'SPX-TRK-ONLY-2',
            'SPX-SHARED-FORBIDDEN',
            'NOT-FOUND-99',
          ],
        }),
      }),
      env
    );
    assert.equal(packRes.status, 200);
    const json: any = await packRes.json();
    assert.equal(json.success, true);
    assert.equal(json.data.succeeded.length, 3);
    assert.deepEqual(
      json.data.succeeded.map((x: any) => x.orderSn).sort(),
      ['ORD-AFTER-3', 'ORD-PACK-01', 'ORD-PACK-02']
    );
    assert.equal(json.data.alreadyPacked.length, 1);
    assert.equal(json.data.alreadyPacked[0].orderSn, 'ORD-ALREADY');

    const failByCode = new Map<string, any>(json.data.failed.map((f: any) => [f.code, f]));
    assert.equal(failByCode.get('SPX-DUP')?.reason, 'AMBIGUOUS_ORDER_CODE');
    assert.equal(failByCode.get('SPX-TRK-ONLY-2')?.reason, 'FORBIDDEN_SHOP_SCOPE');
    assert.match(String(failByCode.get('ORD-RETURN')?.reason), /ORDER_STATE_INVALID/);
    assert.match(String(failByCode.get('ORD-COMPLETED')?.reason), /ORDER_STATE_INVALID/);
    assert.equal(failByCode.get('ORD-NO-ITEMS')?.reason, 'CAS_CONFLICT_OR_UNVERIFIED_ORDER');
    assert.equal(failByCode.get('NOT-FOUND-99')?.reason, 'ORDER_NOT_FOUND');

    // Verify D1 state
    const row1 = sqlite.prepare('SELECT warehouse_status FROM orders WHERE id = ?').get('ord_1') as any;
    const row2 = sqlite.prepare('SELECT warehouse_status FROM orders WHERE id = ?').get('ord_2') as any;
    const rowAfter3 = sqlite.prepare('SELECT warehouse_status FROM orders WHERE id = ?').get('ord_in_after_3') as any;
    const rowRet = sqlite.prepare('SELECT warehouse_status FROM orders WHERE id = ?').get('ord_ret') as any;
    const rowCross = sqlite.prepare('SELECT warehouse_status FROM orders WHERE id = ?').get('ord_cross_trk') as any;
    assert.equal(row1.warehouse_status, 'DA_DONG_GOI');
    assert.equal(row2.warehouse_status, 'DA_DONG_GOI');
    assert.equal(rowAfter3.warehouse_status, 'DA_DONG_GOI', 'In-scope match after >=3 unauthorized rows must NOT be truncated out');
    assert.equal(rowRet.warehouse_status, 'DA_IN_DON', 'TO_RETURN order must NOT be packed');
    assert.equal(rowCross.warehouse_status, 'CHO_IN_DON', 'Cross-shop tracking_number order must stay untouched');
  });

  it('TC-M5A2-02: FE OmiHubWarehouseOps groups batch prepare, isolates by shop, preserves subtab toolbar, and wires batch-pack / tao-phieu / hoan-hang', async () => {
    const whSrc = fs.readFileSync(
      path.resolve(import.meta.dirname, '../../apps/fe/js/orders/order-warehouse-ops.js'),
      'utf8'
    );
    const hoOrdersArea = { value: '' };
    const hoOrderCount = { textContent: '0' };
    const elements: Record<string, any> = {
      'prep-opt-preorder': { checked: true },
      'prep-opt-single': { checked: false },
      'filter-shop-select': { value: 'shop_1' },
      'batch-pack-textarea': { value: 'ORD-S1-1\nSPX-S2-2' },
      'shv-batch-pack-result': { style: {}, innerHTML: '' },
      'modal-create-handover': { classList: { add() {}, remove() {} } },
      'shv-ho-orders-textarea': hoOrdersArea,
      'shv-ho-order-count': hoOrderCount,
      'shv-ho-carrier-input': { value: '' },
      'shv-ho-driver-input': { value: '' },
      'shv-ho-phone-input': { value: '' },
      'shv-ho-note-input': { value: '' },
    };
    const apiCalls: Array<{ method: string; path: string; body: any }> = [];
    const toasts: string[] = [];
    let renderedCount = 0;
    let tabCounterUpdates = 0;
    let toolbarResetCalls = 0;
    let returnsWorkspaceOpens = 0;

    const liveOrders = [
      { order_sn: 'ORD-S1-1', shop_id: 'shop_1', channel: 'shopee', status: 'READY_TO_SHIP', warehouse_status: 'CHO_XAC_NHAN', tracking_number: 'SPX-S1-1', shipping_carrier: 'SPX Express', items: [{ sku: 'A', quantity: 1 }] },
      { order_sn: 'ORD-S1-2', shop_id: 'shop_1', channel: 'shopee', status: 'READY_TO_SHIP', warehouse_status: 'CHO_XAC_NHAN', items: [{ sku: 'B', quantity: 1 }] },
      { order_sn: 'ORD-S2-1', shop_id: 'shop_2', channel: 'lazada', status: 'PENDING', warehouse_status: 'CHO_XAC_NHAN', items: [{ sku: 'C', quantity: 1 }] },
      { order_sn: 'ORD-S1-DUP', shop_id: 'shop_1', channel: 'shopee', status: 'READY_TO_SHIP', warehouse_status: 'CHO_IN_DON', items: [{ sku: 'E', quantity: 1 }] },
      { order_sn: 'ORD-S1-DUP', shop_id: 'shop_9', channel: 'shopee', status: 'READY_TO_SHIP', warehouse_status: 'CHO_IN_DON', items: [{ sku: 'E', quantity: 1 }] },
      { order_sn: 'ORD-PRE', shop_id: 'shop_1', channel: 'shopee', status: 'READY_TO_SHIP', warehouse_status: 'CHO_XAC_NHAN', is_preorder: true, items: [{ sku: 'D', quantity: 1 }] },
    ];
    // Reset tracking_number on ORD-S1-1 so confirmBatchPrepareOrders considers it unprepared first
    liveOrders[0].tracking_number = '';

    const fakeDoc: any = {
      getElementById(id: string) { return elements[id] || null; },
      querySelector(sel: string) {
        if (sel === '#drawer-batch-packing .batch-tab-btn.active') return elements['active-batch-tab'] || null;
        return null;
      },
      createElement() { return { style: {}, innerHTML: '', addEventListener() {}, setAttribute() {} }; },
      body: { appendChild() {} },
    };
    const fakeWin: any = {
      document: fakeDoc,
      __OMIHUB_LIVE_STATE__: { orders: liveOrders },
      closeModal() {},
      openModal() {},
      closeDrawerBatchPacking() {},
      showToast(msg: string) { toasts.push(msg); },
      renderOrdersTable() { renderedCount += 1; },
      updateOrderTabCounters() { tabCounterUpdates += 1; },
      renderOrderFulfillmentToolbar() { toolbarResetCalls += 1; },
      OmiHubReturnsManager: {
        openReturnsWorkspace() { returnsWorkspaceOpens += 1; },
      },
      isOrderIncomplete: () => ({ incomplete: false }),
      apiRequest: async (method: string, reqPath: string, opts: any) => {
        apiCalls.push({ method, path: reqPath, body: opts?.body });
        if (reqPath === '/api/v1/orders/arrange-shipment') {
          return {
            ok: true,
            json: {
              success: true,
              data: {
                succeeded: opts.body.orderSns.map((sn: string) => ({
                  orderSn: sn,
                  trackingNumber: 'MV-' + sn,
                  carrier: 'SPX Express',
                })),
                failed: [],
              },
            },
          };
        }
        if (reqPath === '/api/v1/orders/batch-pack') {
          return {
            ok: true,
            json: {
              success: true,
              data: {
                succeeded: [{ code: 'ORD-S1-DUP', orderSn: 'ORD-S1-DUP', shopId: 'shop_1', warehouseStatus: 'DA_DONG_GOI' }],
                alreadyPacked: [],
                failed: [{ code: 'SPX-S2-2', reason: 'ORDER_NOT_FOUND' }],
              },
            },
          };
        }
        return { ok: false };
      },
    };

    vm.runInNewContext(whSrc, { window: fakeWin, document: fakeDoc, Map, Set, Array, Date, Promise, Number, String, Boolean });
    const wh = fakeWin.OmiHubWarehouseOps;
    assert.ok(wh);

    const prepRes = await wh.confirmBatchPrepareOrders([liveOrders[0], liveOrders[1], liveOrders[2], liveOrders[5]]);
    assert.equal(prepRes.succeeded.length, 3);
    assert.equal(prepRes.skipped.length, 1);
    assert.equal(apiCalls.filter((c) => c.path === '/api/v1/orders/arrange-shipment').length, 2);
    assert.equal(liveOrders[0].tracking_number, 'MV-ORD-S1-1');
    assert.equal(liveOrders[0].warehouse_status, 'CHO_IN_DON');
    assert.equal(renderedCount, 1);
    assert.equal(tabCounterUpdates, 1);
    assert.equal(toolbarResetCalls, 0, 'Must NOT call renderOrderFulfillmentToolbar() without subStatus');

    // Execute batch packing -> reads #filter-shop-select === 'shop_1', only mutates shop_1 (NOT shop_9 duplicate SN)
    const packRes = await wh.executeBatchPacking({ tab: 'dong-goi', codesText: 'ORD-S1-DUP\nSPX-S2-2' });
    assert.equal(packRes.succeeded.length, 1);
    const batchCall = apiCalls.find((c) => c.path === '/api/v1/orders/batch-pack');
    assert.equal(batchCall?.body?.shopId, 'shop_1');
    assert.equal(liveOrders[3].warehouse_status, 'DA_DONG_GOI');
    assert.equal(liveOrders[4].warehouse_status, 'CHO_IN_DON', 'Cross-shop duplicate SN in FE state must NOT be mutated');
    assert.equal(toolbarResetCalls, 0);

    // Execute tao-phieu tab with tracking number MV-ORD-S1-1 -> resolves to ORD-S1-1 inside handover modal!
    const handoverRes = await wh.executeBatchPacking({ tab: 'tao-phieu', codesText: 'MV-ORD-S1-1' });
    assert.equal(handoverRes.mode, 'tao-phieu');
    assert.equal(hoOrdersArea.value, 'ORD-S1-1');
    assert.equal(hoOrderCount.textContent, '1');

    // Execute hoan-hang tab -> opens OmiHubReturnsManager.openReturnsWorkspace
    const returnRes = await wh.executeBatchPacking({ tab: 'hoan-hang', codesText: 'ORD-S1-1' });
    assert.equal(returnRes.mode, 'hoan-hang');
    assert.equal(returnsWorkspaceOpens, 1);

    const cssSrc = fs.readFileSync(
      path.resolve(import.meta.dirname, '../../apps/fe/css/orders/order-fulfillment.css'),
      'utf8'
    );
    assert.ok(cssSrc.includes('.drawer-backdrop.active'), '.drawer-backdrop.active must set display:flex so batch-packing drawer is visible');
  });
});
