import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { DatabaseSync } from 'node:sqlite';
import workerApp from '../../services/app/src/index.ts';
import { StaffAuthService } from '../../services/app/src/modules/auth/staff-auth.service.ts';
import { isValidPdfBytes } from '../../services/app/src/modules/orders/shipping-label.service.ts';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';

function applyMigrations(sqlite: DatabaseSync, options?: { relaxUniqueOrderSn?: boolean }) {
  const migrationsDir = path.resolve(import.meta.dirname, '../../services/app/migrations');
  for (const f of fs.readdirSync(migrationsDir).filter((x) => x.endsWith('.sql')).sort()) {
    let sql = fs.readFileSync(path.join(migrationsDir, f), 'utf8');
    if (f === '0001_initial_schema.sql' && options?.relaxUniqueOrderSn) {
      sql = sql.replace('order_sn TEXT NOT NULL UNIQUE,', 'order_sn TEXT NOT NULL,');
    }
    sqlite.exec(sql);
  }
}

describe('M5 Slice 4: Warehouse Pick Lists & Carrier Handover Manifests', () => {
  it('TC-M5S4-01: pick-lists CRUD routes enforce auth/RBAC, aggregate SKUs cleanly, and transition status', async () => {
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const db = createD1(sqlite);
    const { bucket } = createR2();
    const now = Date.now();

    sqlite.exec(`
      INSERT INTO tenants (id, name, created_at) VALUES ('inhouse_default', 'Shop Huy Van', ${now});
      INSERT INTO users (id, tenant_id, email, password_hash, full_name, role, allowed_shop_ids_json, status, created_at, updated_at)
      VALUES
        ('st_lead', 'inhouse_default', 'lead@shophuyvan.vn', 'hash', 'Kho Lead', 'WAREHOUSE_LEAD', '["shop_1"]', 'ACTIVE', ${now}, ${now}),
        ('st_other', 'inhouse_default', 'other@shophuyvan.vn', 'hash', 'Other', 'OPERATOR', '["shop_2"]', 'ACTIVE', ${now}, ${now});

      INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, app_category, environment, created_at, updated_at)
      VALUES
        ('s1', 'shopee', 'shop_1', 'Shop 1', 'ACTIVE', 'inhouse', 'live', ${now}, ${now}),
        ('s2', 'lazada', 'shop_2', 'Shop 2', 'ACTIVE', 'inhouse', 'live', ${now}, ${now});

      INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, tracking_number, shipping_carrier, created_at, updated_at)
      VALUES
        ('o1', 'shop_1', 'ORD-PICK-01', 'shopee', 'READY_TO_SHIP', 'CHO_DONG_GOI', 100000, 'VND', 'SPX01', 'SPX Express', ${now}, ${now}),
        ('o2', 'shop_1', 'ORD-PICK-02', 'shopee', 'READY_TO_SHIP', 'CHO_DONG_GOI', 150000, 'VND', 'SPX02', 'SPX Express', ${now}, ${now}),
        ('o3', 'shop_2', 'ORD-PICK-03', 'lazada', 'READY_TO_SHIP', 'CHO_DONG_GOI', 200000, 'VND', 'LEX03', 'LEX VN', ${now}, ${now});

      INSERT INTO order_items (id, order_id, order_sn, sku, item_name, quantity, price, created_at)
      VALUES
        ('i1', 'o1', 'ORD-PICK-01', 'SKU-X', 'San pham X', 2, 30000, ${now}),
        ('i2', 'o2', 'ORD-PICK-02', 'SKU-X', 'San pham X', 1, 30000, ${now}),
        ('i3', 'o2', 'ORD-PICK-02', 'SKU-Y', 'San pham Y', 1, 90000, ${now}),
        ('i4', 'o3', 'ORD-PICK-03', 'SKU-OTHER', 'San pham Shop 2', 5, 40000, ${now});
    `);

    const env = {
      ENVIRONMENT: 'test',
      DB: db as any,
      BUCKET: bucket as any,
      REPORTS_BUCKET: bucket as any,
      OMIHUB_MASTER_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      OMIHUB_JWT_SECRET: 'r39-m5s4-jwt-secret-min-32chars!',
    };

    const unauthGet = await workerApp.fetch(new Request('http://localhost/api/v1/orders/pick-lists'), env);
    assert.equal(unauthGet.status, 401);

    const authSvc = new StaffAuthService(env.OMIHUB_JWT_SECRET);
    const leadToken = await authSvc.issueJwt(
      {
        id: 'st_lead',
        tenantId: 'inhouse_default',
        email: 'lead@shophuyvan.vn',
        fullName: 'Kho Lead',
        role: 'WAREHOUSE_LEAD',
        allowedShopIds: ['shop_1'],
        status: 'ACTIVE',
        createdAt: now,
      },
      { tv: 1, sv: 1 }
    );
    const otherToken = await authSvc.issueJwt(
      {
        id: 'st_other',
        tenantId: 'inhouse_default',
        email: 'other@shophuyvan.vn',
        fullName: 'Other',
        role: 'OPERATOR',
        allowedShopIds: ['shop_2'],
        status: 'ACTIVE',
        createdAt: now,
      },
      { tv: 1, sv: 1 }
    );

    // Cross-shop pick creation denied with 403
    const crossCreate = await workerApp.fetch(
      new Request('http://localhost/api/v1/orders/pick-lists', {
        method: 'POST',
        headers: { authorization: `Bearer ${leadToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ orderSns: ['ORD-PICK-03'] }),
      }),
      env
    );
    assert.equal(crossCreate.status, 403);

    // Create valid pick list aggregating ORD-PICK-01 + ORD-PICK-02
    const createRes = await workerApp.fetch(
      new Request('http://localhost/api/v1/orders/pick-lists', {
        method: 'POST',
        headers: { authorization: `Bearer ${leadToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          orderSns: ['ORD-PICK-01', 'ORD-PICK-02'],
          assignee: 'Nhan vien kho 01',
          note: 'Ca sang uu tien hoa toc',
        }),
      }),
      env
    );
    assert.equal(createRes.status, 200);
    const createJson: any = await createRes.json();
    assert.equal(createJson.success, true);
    assert.equal(createJson.data.totalOrders, 2);
    assert.equal(createJson.data.totalItems, 4);
    const batchCode = createJson.data.batchCode;
    assert.ok(batchCode.startsWith('PICK_'));

    // Detail endpoint returns SKU aggregation (SKU-X = 3, SKU-Y = 1)
    const detailRes = await workerApp.fetch(
      new Request(`http://localhost/api/v1/orders/pick-lists/${encodeURIComponent(batchCode)}`, {
        headers: { authorization: `Bearer ${leadToken}` },
      }),
      env
    );
    assert.equal(detailRes.status, 200);
    const detailJson: any = await detailRes.json();
    assert.equal(detailJson.data.assignee, 'Nhan vien kho 01');
    const skuX = detailJson.data.items.find((x: any) => x.sku === 'SKU-X');
    assert.equal(skuX.totalQuantity, 3);
    assert.deepEqual([...skuX.orderSns].sort(), ['ORD-PICK-01', 'ORD-PICK-02']);

    // Other shop staff cannot read pick list detail or list it
    const otherDetail = await workerApp.fetch(
      new Request(`http://localhost/api/v1/orders/pick-lists/${encodeURIComponent(batchCode)}`, {
        headers: { authorization: `Bearer ${otherToken}` },
      }),
      env
    );
    assert.equal(otherDetail.status, 403);

    const otherList = await workerApp.fetch(
      new Request('http://localhost/api/v1/orders/pick-lists', {
        headers: { authorization: `Bearer ${otherToken}` },
      }),
      env
    );
    const otherListJson: any = await otherList.json();
    assert.equal(otherListJson.data.pickLists.length, 0);

    // Invalid status returns 400; valid COMPLETED persists in D1
    const badPatch = await workerApp.fetch(
      new Request(`http://localhost/api/v1/orders/pick-lists/${encodeURIComponent(batchCode)}/status`, {
        method: 'PATCH',
        headers: { authorization: `Bearer ${leadToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ status: 'BOGUS' }),
      }),
      env
    );
    assert.equal(badPatch.status, 400);

    const okPatch = await workerApp.fetch(
      new Request(`http://localhost/api/v1/orders/pick-lists/${encodeURIComponent(batchCode)}/status`, {
        method: 'PATCH',
        headers: { authorization: `Bearer ${leadToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ status: 'COMPLETED' }),
      }),
      env
    );
    assert.equal(okPatch.status, 200);
    const dbRow = sqlite.prepare('SELECT status FROM pick_lists WHERE batch_code = ?').get(batchCode) as any;
    assert.equal(dbRow.status, 'COMPLETED');
  });

  it('TC-M5S4-02: handover-manifests routes enforce RBAC, archive valid PDF in R2, and confirm handover status', async () => {
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const db = createD1(sqlite);
    const { bucket } = createR2();
    const now = Date.now();

    sqlite.exec(`
      INSERT INTO tenants (id, name, created_at) VALUES ('inhouse_default', 'Shop Huy Van', ${now});
      INSERT INTO users (id, tenant_id, email, password_hash, full_name, role, allowed_shop_ids_json, status, created_at, updated_at)
      VALUES
        ('st_lead', 'inhouse_default', 'lead@shophuyvan.vn', 'hash', 'Kho Lead', 'WAREHOUSE_LEAD', '["shop_1"]', 'ACTIVE', ${now}, ${now}),
        ('st_other', 'inhouse_default', 'other@shophuyvan.vn', 'hash', 'Other', 'OPERATOR', '["shop_2"]', 'ACTIVE', ${now}, ${now});

      INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, app_category, environment, created_at, updated_at)
      VALUES
        ('s1', 'shopee', 'shop_1', 'Shop 1', 'ACTIVE', 'inhouse', 'live', ${now}, ${now}),
        ('s2', 'lazada', 'shop_2', 'Shop 2', 'ACTIVE', 'inhouse', 'live', ${now}, ${now});

      INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, tracking_number, shipping_carrier, created_at, updated_at)
      VALUES
        ('o1', 'shop_1', 'ORD-HO-01', 'shopee', 'PROCESSED', 'DA_DONG_GOI', 120000, 'VND', 'SPXVN001122', 'SPX Express', ${now}, ${now}),
        ('o2', 'shop_2', 'ORD-HO-02', 'lazada', 'PROCESSED', 'DA_DONG_GOI', 180000, 'VND', 'LEXVN9988', 'LEX VN', ${now}, ${now});
    `);

    const env = {
      ENVIRONMENT: 'test',
      DB: db as any,
      BUCKET: bucket as any,
      REPORTS_BUCKET: bucket as any,
      OMIHUB_MASTER_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      OMIHUB_JWT_SECRET: 'r39-m5s4-ho-jwt-secret-min-32chars!',
    };
    const authSvc = new StaffAuthService(env.OMIHUB_JWT_SECRET);
    const leadToken = await authSvc.issueJwt(
      {
        id: 'st_lead',
        tenantId: 'inhouse_default',
        email: 'lead@shophuyvan.vn',
        fullName: 'Kho Lead',
        role: 'WAREHOUSE_LEAD',
        allowedShopIds: ['shop_1'],
        status: 'ACTIVE',
        createdAt: now,
      },
      { tv: 1, sv: 1 }
    );
    const otherToken = await authSvc.issueJwt(
      {
        id: 'st_other',
        tenantId: 'inhouse_default',
        email: 'other@shophuyvan.vn',
        fullName: 'Other',
        role: 'OPERATOR',
        allowedShopIds: ['shop_2'],
        status: 'ACTIVE',
        createdAt: now,
      },
      { tv: 1, sv: 1 }
    );

    const unauthPost = await workerApp.fetch(
      new Request('http://localhost/api/v1/orders/handover-manifests', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ carrier: 'SPX Express', orderSns: ['ORD-HO-01'] }),
      }),
      env
    );
    assert.equal(unauthPost.status, 401);

    // Cross-shop rejected 403
    const crossPost = await workerApp.fetch(
      new Request('http://localhost/api/v1/orders/handover-manifests', {
        method: 'POST',
        headers: { authorization: `Bearer ${leadToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ carrier: 'LEX VN', orderSns: ['ORD-HO-02'] }),
      }),
      env
    );
    assert.equal(crossPost.status, 403);

    // Create SPX manifest
    const createRes = await workerApp.fetch(
      new Request('http://localhost/api/v1/orders/handover-manifests', {
        method: 'POST',
        headers: { authorization: `Bearer ${leadToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          carrier: 'SPX Express',
          orderSns: ['ORD-HO-01'],
          driverName: 'Anh Hung Buu Ta',
          driverPhone: '0909123456',
          note: 'Ban giao ca 14h',
        }),
      }),
      env
    );
    assert.equal(createRes.status, 200);
    const createJson: any = await createRes.json();
    const manifestCode = createJson.data.manifestCode;
    assert.ok(manifestCode.startsWith('MNF_SPX_Express_'));

    // PDF endpoint returns valid PDF bytes containing orderSn & tracking
    const pdfRes = await workerApp.fetch(
      new Request(`http://localhost/api/v1/orders/handover-manifests/${encodeURIComponent(manifestCode)}/pdf`, {
        headers: { authorization: `Bearer ${leadToken}` },
      }),
      env
    );
    assert.equal(pdfRes.status, 200);
    assert.equal(pdfRes.headers.get('content-type'), 'application/pdf');
    const pdfBytes = new Uint8Array(await pdfRes.arrayBuffer());
    assert.equal(isValidPdfBytes(pdfBytes), true);
    const pdfText = new TextDecoder().decode(pdfBytes);
    assert.ok(pdfText.includes('ORD-HO-01'));
    assert.ok(pdfText.includes('SPXVN001122'));

    // Cross-shop PDF & list denied
    const crossPdf = await workerApp.fetch(
      new Request(`http://localhost/api/v1/orders/handover-manifests/${encodeURIComponent(manifestCode)}/pdf`, {
        headers: { authorization: `Bearer ${otherToken}` },
      }),
      env
    );
    assert.equal(crossPdf.status, 403);

    const listRes = await workerApp.fetch(
      new Request('http://localhost/api/v1/orders/handover-manifests?search=ORD-HO-01', {
        headers: { authorization: `Bearer ${leadToken}` },
      }),
      env
    );
    const listJson: any = await listRes.json();
    assert.equal(listJson.data.manifests.length, 1);
    assert.equal(listJson.data.manifests[0].note, 'Ban giao ca 14h');

    // Confirm handed over
    const patchRes = await workerApp.fetch(
      new Request(`http://localhost/api/v1/orders/handover-manifests/${encodeURIComponent(manifestCode)}/status`, {
        method: 'PATCH',
        headers: { authorization: `Bearer ${leadToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ status: 'HANDED_OVER' }),
      }),
      env
    );
    assert.equal(patchRes.status, 200);
    const row = sqlite.prepare('SELECT status FROM handover_manifests WHERE manifest_code = ?').get(manifestCode) as any;
    assert.equal(row.status, 'HANDED_OVER');
  });

  it('TC-M5S4-03: OmiHubWarehouseOps FE module submits pick assignment, switches tabs, and removes stale pick stub copy', async () => {
    const whJs = fs.readFileSync(path.resolve(import.meta.dirname, '../../apps/fe/js/orders/order-warehouse-ops.js'), 'utf8');
    const fulfillJs = fs.readFileSync(path.resolve(import.meta.dirname, '../../apps/fe/js/orders/order-fulfillment.js'), 'utf8');
    assert.ok(!fulfillJs.includes('PickListService (Chưa kết nối Core)'), 'Stale pick stub message must be removed');
    assert.ok(!fulfillJs.includes('ManifestService để tạo phiếu bàn giao'), 'Stale handover stub toast must be removed');

    const createdEls: Record<string, any> = {};
    const makeEl = (tag: string, id?: string) => {
      const el: any = {
        tagName: tag.toUpperCase(),
        id: id || '',
        value: '',
        innerHTML: '',
        textContent: '',
        style: {},
        attrs: {} as Record<string, string>,
        children: [] as any[],
        classList: { add: () => {}, remove: () => {} },
        setAttribute: function (k: string, v: string) { this.attrs[k] = v; },
        getAttribute: function (k: string) { return this.attrs[k] ?? null; },
        hasAttribute: function (k: string) { return k in this.attrs; },
        removeAttribute: function (k: string) { delete this.attrs[k]; },
        appendChild: function (child: any) {
          child.parentNode = this;
          this.children.push(child);
          if (child.id) createdEls[child.id] = child;
          return child;
        },
        insertBefore: function (child: any) {
          child.parentNode = this;
          this.children.push(child);
          if (child.id) createdEls[child.id] = child;
          return child;
        },
        addEventListener: () => {},
        querySelector: () => null,
      };
      if (id) createdEls[id] = el;
      return el;
    };

    const viewOrderList = makeEl('div', 'view-order-list');
    const periodToolbar = makeEl('div', 'order-period-toolbar');
    const ordersPanel = makeEl('div', 'orders-panel');
    viewOrderList.appendChild(periodToolbar);
    viewOrderList.appendChild(ordersPanel);
    const bodyEl = makeEl('body', 'doc-body');
    const assignSel = makeEl('select', 'pick-assignee-select');
    assignSel.value = 'Huy Van';
    const noteInp = makeEl('textarea', 'pick-note-input');
    noteInp.value = 'Uu tien hoa toc';

    const openedPdfs: any[] = [];
    const toasts: string[] = [];

    const sandboxWindow: any = {
      getSelectedOrders: () => [{ order_sn: 'ORD-WH-1', shop_id: 'shop_1', shipping_carrier: 'SPX Express' }],
      showToast: (m: string) => toasts.push(m),
      closeModal: () => {},
      openModal: () => {},
      OmiHubPrintManager: {
        isPrintHistoryOpen: () => false,
        openPdfViewer: (items: any[], code: string) => openedPdfs.push({ items, code }),
      },
      apiRequest: async (method: string, url: string) => {
        if (method === 'POST' && url === '/api/v1/orders/pick-lists') {
          return {
            ok: true,
            status: 200,
            json: { success: true, data: { batchCode: 'PICK_M5S4_TEST', totalOrders: 1, totalItems: 2 } },
          };
        }
        if (method === 'GET' && url === '/api/v1/orders/pick-lists') {
          return {
            ok: true,
            status: 200,
            json: {
              success: true,
              data: {
                pickLists: [
                  {
                    id: 'pl_1',
                    batch_code: 'PICK_M5S4_TEST',
                    operator_id: 'Huy Van',
                    assignee: 'Huy Van',
                    order_count: 1,
                    total_items: 2,
                    status: 'PICKING',
                    items: [{ sku: 'SKU-A', itemName: 'Sp A', totalQuantity: 2, orderSns: ['ORD-WH-1'] }],
                    created_at: 1733290000000,
                  },
                ],
              },
            },
          };
        }
        if (method === 'GET' && url === '/api/v1/orders/handover-manifests') {
          return {
            ok: true,
            status: 200,
            json: {
              success: true,
              data: {
                manifests: [
                  {
                    id: 'mnf_1',
                    manifest_code: 'MNF_SPX_123',
                    shipping_carrier: 'SPX Express',
                    package_count: 1,
                    driver_name: 'Hung',
                    status: 'CONFIRMED',
                    orders: [{ orderSn: 'ORD-WH-1' }],
                    created_at: 1733290000000,
                  },
                ],
              },
            },
          };
        }
        return { ok: false, status: 404, json: null };
      },
    };
    sandboxWindow.window = sandboxWindow;
    const sandboxDoc: any = {
      body: bodyEl,
      createElement: (tag: string) => makeEl(tag),
      getElementById: (id: string) => createdEls[id] || null,
      querySelector: () => null,
    };
    sandboxWindow.document = sandboxDoc;

    vm.runInNewContext(whJs, {
      window: sandboxWindow,
      document: sandboxDoc,
      Set,
      Map,
      Promise,
    });

    const wh = sandboxWindow.OmiHubWarehouseOps;
    assert.ok(wh);
    await wh.submitPickAssignment();
    assert.equal(wh.isWarehouseWorkspaceOpen(), true);
    assert.notEqual(periodToolbar.style.display, 'none');
    assert.equal(ordersPanel.style.display, 'none');
    assert.ok(createdEls['shv-warehouse-ops-workspace']?.innerHTML.includes('PICK_M5S4_TEST'));
    assert.ok(toasts.some((m) => m.includes('PICK_M5S4_TEST')));

    wh.openHandoverPdf('MNF_SPX_123');
    assert.equal(openedPdfs.length, 1);
    assert.equal(openedPdfs[0].code, 'MNF_SPX_123');
  });

  it('TC-M5S4-04: fail-closed RBAC denies empty allowedShopIds=[], blocks unscoped order_items fallback, and enforces handover bounds/disambiguation', async () => {
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite, { relaxUniqueOrderSn: true });
    const db = createD1(sqlite);
    const { bucket } = createR2();
    const now = Date.now();

    sqlite.exec(`
      INSERT INTO tenants (id, name, created_at) VALUES ('inhouse_default', 'Shop Huy Van', ${now});
      INSERT INTO users (id, tenant_id, email, password_hash, full_name, role, allowed_shop_ids_json, status, created_at, updated_at)
      VALUES
        ('st_empty', 'inhouse_default', 'empty@shophuyvan.vn', 'hash', 'Empty', 'OPERATOR', '[]', 'ACTIVE', ${now}, ${now}),
        ('st_multi', 'inhouse_default', 'multi@shophuyvan.vn', 'hash', 'Multi', 'WAREHOUSE_LEAD', '["shop_1","shop_2"]', 'ACTIVE', ${now}, ${now});

      INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, app_category, environment, created_at, updated_at)
      VALUES
        ('s1', 'shopee', 'shop_1', 'Shop 1', 'ACTIVE', 'inhouse', 'live', ${now}, ${now}),
        ('s2', 'lazada', 'shop_2', 'Shop 2', 'ACTIVE', 'inhouse', 'live', ${now}, ${now}),
        ('s3', 'tiktok', 'shop_3', 'Shop 3', 'ACTIVE', 'inhouse', 'live', ${now}, ${now});

      INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, tracking_number, shipping_carrier, created_at, updated_at)
      VALUES
        ('o1', 'shop_1', 'ORD-DUP-HO', 'shopee', 'PROCESSED', 'DA_DONG_GOI', 100000, 'VND', 'SPX-A', 'SPX Express', ${now}, ${now}),
        ('o2', 'shop_2', 'ORD-DUP-HO', 'lazada', 'PROCESSED', 'DA_DONG_GOI', 100000, 'VND', 'LEX-B', 'LEX VN', ${now}, ${now}),
        ('o3', 'shop_3', 'ORD-ORPHAN-99', 'tiktok', 'PROCESSED', 'CHO_DONG_GOI', 100000, 'VND', 'JNT-3', 'J&T Express', ${now}, ${now});

      INSERT INTO order_items (id, order_id, order_sn, sku, item_name, quantity, price, created_at)
      VALUES
        ('i_other', 'o3', 'ORD-ORPHAN-99', 'SKU-ORPHAN', 'Shop 3 Item', 3, 50000, ${now});
    `);

    const env = {
      ENVIRONMENT: 'test',
      DB: db as any,
      BUCKET: bucket as any,
      REPORTS_BUCKET: bucket as any,
      OMIHUB_MASTER_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      OMIHUB_JWT_SECRET: 'r39-m5s4-sec-jwt-secret-min-32chars!',
    };
    const authSvc = new StaffAuthService(env.OMIHUB_JWT_SECRET);
    const emptyToken = await authSvc.issueJwt(
      {
        id: 'st_empty',
        tenantId: 'inhouse_default',
        email: 'empty@shophuyvan.vn',
        fullName: 'Empty',
        role: 'OPERATOR',
        allowedShopIds: [],
        status: 'ACTIVE',
        createdAt: now,
      },
      { tv: 1, sv: 1 }
    );
    const multiToken = await authSvc.issueJwt(
      {
        id: 'st_multi',
        tenantId: 'inhouse_default',
        email: 'multi@shophuyvan.vn',
        fullName: 'Multi',
        role: 'WAREHOUSE_LEAD',
        allowedShopIds: ['shop_1', 'shop_2'],
        status: 'ACTIVE',
        createdAt: now,
      },
      { tv: 1, sv: 1 }
    );

    // Seed 1 manifest & 1 pick list as multi-shop lead first
    sqlite.exec(`INSERT INTO order_items (id, order_id, order_sn, sku, item_name, quantity, price, created_at) VALUES ('i1', 'o1', 'ORD-DUP-HO', 'SKU-1', 'Item 1', 1, 10000, ${now});`);
    const plSeed = await workerApp.fetch(
      new Request('http://localhost/api/v1/orders/pick-lists', {
        method: 'POST',
        headers: { authorization: `Bearer ${multiToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ orderSns: ['ORD-DUP-HO'], shopId: 'shop_1' }),
      }),
      env
    );
    assert.equal(plSeed.status, 200);
    const batchCode = ((await plSeed.json()) as any).data.batchCode;

    const mnfSeed = await workerApp.fetch(
      new Request('http://localhost/api/v1/orders/handover-manifests', {
        method: 'POST',
        headers: { authorization: `Bearer ${multiToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ carrier: 'SPX Express', orderSns: ['ORD-DUP-HO'], shopId: 'shop_1' }),
      }),
      env
    );
    assert.equal(mnfSeed.status, 200);
    const manifestCode = ((await mnfSeed.json()) as any).data.manifestCode;

    // 1) Empty allowedShopIds: [] must get 403 across all 8 pick/handover endpoints
    const emptyRequests = [
      new Request('http://localhost/api/v1/orders/pick-lists', { headers: { authorization: `Bearer ${emptyToken}` } }),
      new Request('http://localhost/api/v1/orders/pick-lists', {
        method: 'POST',
        headers: { authorization: `Bearer ${emptyToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ orderSns: ['ORD-DUP-HO'] }),
      }),
      new Request(`http://localhost/api/v1/orders/pick-lists/${encodeURIComponent(batchCode)}`, {
        headers: { authorization: `Bearer ${emptyToken}` },
      }),
      new Request(`http://localhost/api/v1/orders/pick-lists/${encodeURIComponent(batchCode)}/status`, {
        method: 'PATCH',
        headers: { authorization: `Bearer ${emptyToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ status: 'COMPLETED' }),
      }),
      new Request('http://localhost/api/v1/orders/handover-manifests', { headers: { authorization: `Bearer ${emptyToken}` } }),
      new Request('http://localhost/api/v1/orders/handover-manifests', {
        method: 'POST',
        headers: { authorization: `Bearer ${emptyToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ carrier: 'SPX Express', orderSns: ['ORD-DUP-HO'] }),
      }),
      new Request(`http://localhost/api/v1/orders/handover-manifests/${encodeURIComponent(manifestCode)}/status`, {
        method: 'PATCH',
        headers: { authorization: `Bearer ${emptyToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ status: 'HANDED_OVER' }),
      }),
      new Request(`http://localhost/api/v1/orders/handover-manifests/${encodeURIComponent(manifestCode)}/pdf`, {
        headers: { authorization: `Bearer ${emptyToken}` },
      }),
    ];
    for (const req of emptyRequests) {
      const r = await workerApp.fetch(req, env);
      assert.equal(r.status, 403, `Expected 403 for ${req.method} ${req.url}, got ${r.status}`);
    }

    // 2) Unscoped orphan order_items cannot be read by restricted staff createPickList
    const orphanPick = await workerApp.fetch(
      new Request('http://localhost/api/v1/orders/pick-lists', {
        method: 'POST',
        headers: { authorization: `Bearer ${multiToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ orderSns: ['ORD-ORPHAN-99'] }),
      }),
      env
    );
    assert.equal(orphanPick.status, 403);

    const missingPick = await workerApp.fetch(
      new Request('http://localhost/api/v1/orders/pick-lists', {
        method: 'POST',
        headers: { authorization: `Bearer ${multiToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ orderSns: ['ORD-MISSING-99'] }),
      }),
      env
    );
    assert.equal(missingPick.status, 403);

    // 3) Ambiguous order_sn without shopId returns 400 AMBIGUOUS_ORDER_SN
    const ambigHo = await workerApp.fetch(
      new Request('http://localhost/api/v1/orders/handover-manifests', {
        method: 'POST',
        headers: { authorization: `Bearer ${multiToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ carrier: 'SPX Express', orderSns: ['ORD-DUP-HO'] }),
      }),
      env
    );
    assert.equal(ambigHo.status, 400);
    const ambigJson: any = await ambigHo.json();
    assert.ok(String(ambigJson.error?.message || '').includes('AMBIGUOUS_ORDER_SN'));

    // 4) > 100 orderSns returns 400 TOO_MANY_ORDERS
    const tooManySns = Array.from({ length: 101 }, (_, i) => `ORD-OVER-${i}`);
    const tooManyHo = await workerApp.fetch(
      new Request('http://localhost/api/v1/orders/handover-manifests', {
        method: 'POST',
        headers: { authorization: `Bearer ${multiToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ carrier: 'SPX Express', orderSns: tooManySns }),
      }),
      env
    );
    assert.equal(tooManyHo.status, 400);
    const tooManyJson: any = await tooManyHo.json();
    assert.ok(String(tooManyJson.error?.message || '').includes('TOO_MANY_ORDERS'));
  });
});
