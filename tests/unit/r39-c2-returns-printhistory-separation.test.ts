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

describe('Slice C2: Returns & Print History Strict Desktop vs Mobile WebApp Separation', () => {
  it('TC-C2-01: POST /api/v1/returns/batch-confirm-receipt enforces auth, fail-closed shop RBAC, >50 bound, and idempotent restock', async () => {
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
        ('st_empty', 'inhouse_default', 'empty@shophuyvan.vn', 'hash', 'No Shop', 'OPERATOR', '[]', 'ACTIVE', ${now}, ${now});

      INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, app_category, environment, created_at, updated_at)
      VALUES
        ('s1', 'shopee', 'shop_1', 'Shop 1', 'ACTIVE', 'inhouse', 'live', ${now}, ${now}),
        ('s2', 'lazada', 'shop_2', 'Shop 2', 'ACTIVE', 'inhouse', 'live', ${now}, ${now});

      INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at)
      VALUES
        ('o1', 'shop_1', 'ORD-RET-1', 'shopee', 'FAILED_DELIVERY', 'KHIEU_NAI', 100000, 'VND', ${now}, ${now}),
        ('o2', 'shop_1', 'ORD-RET-2', 'shopee', 'RETURNED', 'KHIEU_NAI', 120000, 'VND', ${now}, ${now}),
        ('o3', 'shop_2', 'ORD-RET-OTHER', 'lazada', 'RETURNED', 'KHIEU_NAI', 150000, 'VND', ${now}, ${now});

      INSERT INTO order_items (id, order_id, order_sn, sku, item_name, quantity, price, created_at)
      VALUES
        ('i1', 'o1', 'ORD-RET-1', 'SKU-C2', 'San pham C2', 2, 50000, ${now}),
        ('i2', 'o2', 'ORD-RET-2', 'SKU-C2', 'San pham C2', 1, 60000, ${now});

      INSERT INTO inventory (id, sku, product_name, stock_quantity, reserved_quantity, cost_price, updated_at)
      VALUES ('inv_c2', 'SKU-C2', 'San pham C2', 10, 0, 20000, ${now});

      INSERT INTO return_orders (id, order_sn, shop_id, channel, return_type, return_status, restocked, created_at, updated_at)
      VALUES
        ('ret-ord:shopee:shop_1:ORD-RET-1', 'ORD-RET-1', 'shop_1', 'shopee', 'FAILED_DELIVERY', 'PENDING', 0, ${now}, ${now}),
        ('ret-ord:shopee:shop_1:ORD-RET-2', 'ORD-RET-2', 'shop_1', 'shopee', 'RETURN_REFUND', 'SHIPPER_RETURNED', 0, ${now}, ${now}),
        ('ret-ord:lazada:shop_2:ORD-RET-OTHER', 'ORD-RET-OTHER', 'shop_2', 'lazada', 'RETURN_REFUND', 'PENDING', 0, ${now}, ${now});
    `);

    const env: any = {
      ENVIRONMENT: 'test',
      DB: db,
      BUCKET: bucket,
      REPORTS_BUCKET: bucket,
      OMIHUB_MASTER_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      OMIHUB_JWT_SECRET: 'r39-c2-returns-jwt-secret-32chars!',
    };
    const authSvc = new StaffAuthService(env.OMIHUB_JWT_SECRET);
    const leadToken = await authSvc.issueJwt(
      { id: 'st_lead', tenantId: 'inhouse_default', email: 'lead@shophuyvan.vn', fullName: 'Kho Lead', role: 'WAREHOUSE_LEAD', allowedShopIds: ['shop_1'], status: 'ACTIVE', createdAt: now },
      { tv: 1, sv: 1 }
    );
    const emptyToken = await authSvc.issueJwt(
      { id: 'st_empty', tenantId: 'inhouse_default', email: 'empty@shophuyvan.vn', fullName: 'No Shop', role: 'OPERATOR', allowedShopIds: [], status: 'ACTIVE', createdAt: now },
      { tv: 1, sv: 1 }
    );

    const unauth = await workerApp.fetch(
      new Request('http://localhost/api/v1/returns/batch-confirm-receipt', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ returnIds: ['ret-ord:shopee:shop_1:ORD-RET-1'] }),
      }),
      env
    );
    assert.equal(unauth.status, 401);

    const emptyRes = await workerApp.fetch(
      new Request('http://localhost/api/v1/returns/batch-confirm-receipt', {
        method: 'POST',
        headers: { authorization: `Bearer ${emptyToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ returnIds: ['ret-ord:shopee:shop_1:ORD-RET-1'] }),
      }),
      env
    );
    assert.equal(emptyRes.status, 403);

    // Mixed shop IDs must fail closed before mutating shop_1
    const mixedCross = await workerApp.fetch(
      new Request('http://localhost/api/v1/returns/batch-confirm-receipt', {
        method: 'POST',
        headers: { authorization: `Bearer ${leadToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          returnIds: ['ret-ord:shopee:shop_1:ORD-RET-1', 'ret-ord:lazada:shop_2:ORD-RET-OTHER'],
          condition: 'SELLABLE',
        }),
      }),
      env
    );
    assert.equal(mixedCross.status, 403);
    const invBefore = sqlite.prepare("SELECT stock_quantity FROM inventory WHERE sku = 'SKU-C2'").get() as any;
    assert.equal(invBefore.stock_quantity, 10, 'Fail-closed check must not partially restock authorized item');

    const overLimit = await workerApp.fetch(
      new Request('http://localhost/api/v1/returns/batch-confirm-receipt', {
        method: 'POST',
        headers: { authorization: `Bearer ${leadToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ returnIds: Array.from({ length: 51 }, (_, i) => `ret-${i}`) }),
      }),
      env
    );
    assert.equal(overLimit.status, 400);

    const okBatch = await workerApp.fetch(
      new Request('http://localhost/api/v1/returns/batch-confirm-receipt', {
        method: 'POST',
        headers: { authorization: `Bearer ${leadToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          returnIds: ['ret-ord:shopee:shop_1:ORD-RET-1', 'ret-ord:shopee:shop_1:ORD-RET-2'],
          condition: 'SELLABLE',
          note: 'Kiem tot ca lo',
        }),
      }),
      env
    );
    assert.equal(okBatch.status, 200);
    const okJson: any = await okBatch.json();
    assert.equal(okJson.data.confirmedCount, 2);
    assert.deepEqual(okJson.data.restockedSkus, ['SKU-C2']);
    const invAfter = sqlite.prepare("SELECT stock_quantity FROM inventory WHERE sku = 'SKU-C2'").get() as any;
    assert.equal(invAfter.stock_quantity, 13);

    // Re-running is idempotent
    const replay = await workerApp.fetch(
      new Request('http://localhost/api/v1/returns/batch-confirm-receipt', {
        method: 'POST',
        headers: { authorization: `Bearer ${leadToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          returnIds: ['ret-ord:shopee:shop_1:ORD-RET-1', 'ret-ord:shopee:shop_1:ORD-RET-2'],
          condition: 'SELLABLE',
        }),
      }),
      env
    );
    assert.equal(replay.status, 200);
    const replayJson: any = await replay.json();
    assert.equal(replayJson.data.confirmedCount, 0);
    assert.equal(replayJson.data.alreadyConfirmedCount, 2);
  });

  it('TC-C2-02: GET /api/v1/orders/print-jobs/:jobCode enforces RBAC and isolates order_items by order_id', async () => {
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    sqlite.exec('DROP INDEX IF EXISTS idx_orders_shop_sn;');
    const db = createD1(sqlite);
    const { bucket } = createR2();
    const now = Date.now();

    sqlite.exec(`
      INSERT INTO tenants (id, name, created_at) VALUES ('inhouse_default', 'Shop Huy Van', ${now});
      INSERT INTO users (id, tenant_id, email, password_hash, full_name, role, allowed_shop_ids_json, status, created_at, updated_at)
      VALUES
        ('st_a', 'inhouse_default', 'a@shophuyvan.vn', 'hash', 'Staff A', 'OPERATOR', '["shop_a"]', 'ACTIVE', ${now}, ${now}),
        ('st_c', 'inhouse_default', 'c@shophuyvan.vn', 'hash', 'Staff C', 'OPERATOR', '["shop_c"]', 'ACTIVE', ${now}, ${now});

      INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, app_category, environment, created_at, updated_at)
      VALUES
        ('sa', 'shopee', 'shop_a', 'Shop A', 'ACTIVE', 'inhouse', 'live', ${now}, ${now}),
        ('sb', 'tiktok', 'shop_b', 'Shop B', 'ACTIVE', 'inhouse', 'live', ${now}, ${now});

      INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, tracking_number, shipping_carrier, buyer_name, created_at, updated_at)
      VALUES
        ('ord_a1', 'shop_a', 'SN-A1', 'shopee', 'PROCESSED', 'CHO_IN_DON', 180000, 'VND', 'SPX-A1', 'SPX Express', 'Khach A', ${now}, ${now}),
        ('ord_b1', 'shop_b', 'SN-B1', 'tiktok', 'PROCESSED', 'CHO_IN_DON', 240000, 'VND', 'JT-B1', 'J&T Express', 'Khach B', ${now}, ${now});

      INSERT INTO order_items (id, order_id, order_sn, sku, item_name, quantity, price, created_at)
      VALUES
        ('ita', 'ord_a1', 'SN-A1', 'SKU-A1', 'Mat hang A1', 2, 90000, ${now}),
        ('it_leak', 'ord_b1', 'SN-A1', 'SKU-LEAK-B', 'Mat hang Shop B', 1, 240000, ${now});

      INSERT INTO label_print_jobs (id, job_code, shop_id, channel, status, total_orders, success_count, failed_count, source_summary, order_sns_json, operator_id, note, created_at)
      VALUES (
        'pj_c2', 'IN-261205-C201', 'all', 'mixed', 'COMPLETED', 2, 2, 0, 'MARKETPLACE_PDF:1, R2_CACHE:1',
        '[{"orderSn":"SN-A1","shopId":"shop_a","channel":"shopee","trackingNumber":"SPX-A1","source":"MARKETPLACE_PDF","ok":true},{"orderSn":"SN-B1","shopId":"shop_b","channel":"tiktok","trackingNumber":"JT-B1","source":"R2_CACHE","ok":true}]',
        'admin', 'Lo in buoi chieu', ${now}
      );
    `);

    const env: any = {
      ENVIRONMENT: 'test',
      DB: db,
      BUCKET: bucket,
      REPORTS_BUCKET: bucket,
      OMIHUB_MASTER_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      OMIHUB_JWT_SECRET: 'r39-c2-print-jwt-secret-32chars!',
    };
    const authSvc = new StaffAuthService(env.OMIHUB_JWT_SECRET);
    const tokenA = await authSvc.issueJwt(
      { id: 'st_a', tenantId: 'inhouse_default', email: 'a@shophuyvan.vn', fullName: 'Staff A', role: 'OPERATOR', allowedShopIds: ['shop_a'], status: 'ACTIVE', createdAt: now },
      { tv: 1, sv: 1 }
    );
    const tokenC = await authSvc.issueJwt(
      { id: 'st_c', tenantId: 'inhouse_default', email: 'c@shophuyvan.vn', fullName: 'Staff C', role: 'OPERATOR', allowedShopIds: ['shop_c'], status: 'ACTIVE', createdAt: now },
      { tv: 1, sv: 1 }
    );

    const unauth = await workerApp.fetch(new Request('http://localhost/api/v1/orders/print-jobs/IN-261205-C201'), env);
    assert.equal(unauth.status, 401);

    const forbiddenC = await workerApp.fetch(
      new Request('http://localhost/api/v1/orders/print-jobs/IN-261205-C201', {
        headers: { authorization: `Bearer ${tokenC}` },
      }),
      env
    );
    assert.equal(forbiddenC.status, 403);

    const detailA = await workerApp.fetch(
      new Request('http://localhost/api/v1/orders/print-jobs/IN-261205-C201', {
        headers: { authorization: `Bearer ${tokenA}` },
      }),
      env
    );
    assert.equal(detailA.status, 200);
    const detailJson: any = await detailA.json();
    assert.equal(detailJson.data.job_code, 'IN-261205-C201');
    assert.equal(detailJson.data.orders.length, 1);
    assert.equal(detailJson.data.orders[0].orderSn, 'SN-A1');
    assert.equal(detailJson.data.orders[0].items.length, 1);
    assert.equal(detailJson.data.orders[0].items[0].sku, 'SKU-A1');
    assert.ok(!detailJson.data.orders[0].items.some((x: any) => x.sku === 'SKU-LEAK-B'));
  });

  it('TC-C2-03: FE OmiHubReturnsManager & OmiHubPrintManager strictly separate Desktop tables vs Mobile 0-<table> WebApp and remove jargon', async () => {
    const routerSrc = fs.readFileSync(path.resolve(import.meta.dirname, '../../apps/fe/js/orders/orders-router.js'), 'utf8');
    const mobSrc = fs.readFileSync(path.resolve(import.meta.dirname, '../../apps/fe/js/orders/orders-mobile-webapp.js'), 'utf8');
    const retSrc = fs.readFileSync(path.resolve(import.meta.dirname, '../../apps/fe/js/orders/order-returns-manager.js'), 'utf8');
    const prnSrc = fs.readFileSync(path.resolve(import.meta.dirname, '../../apps/fe/js/orders/order-print-manager.js'), 'utf8');

    const makeNode = (tag: string, id?: string) => {
      const n: any = {
        tagName: tag.toUpperCase(),
        id: id || '',
        className: '',
        _html: '',
        get innerHTML() {
          return this._html;
        },
        set innerHTML(val: string) {
          this._html = String(val || '');
          this.children = [];
          const seen = new Set<string>();
          for (const m of this._html.matchAll(/\bid="([^"]+)"/g)) {
            const cid = m[1];
            if (!seen.has(cid)) {
              seen.add(cid);
              this.appendChild(makeNode('div', cid));
            }
          }
        },
        textContent: '',
        value: '',
        style: { display: '' },
        dataset: {} as Record<string, string>,
        attrs: {} as Record<string, string>,
        children: [] as any[],
        parentNode: null as any,
        classList: {
          _s: new Set<string>(),
          add(c: string) { this._s.add(c); },
          remove(c: string) { this._s.delete(c); },
          toggle(c: string, f?: boolean) { if (f === true) this._s.add(c); else if (f === false) this._s.delete(c); },
        },
        setAttribute(k: string, v: string) { this.attrs[k] = v; },
        getAttribute(k: string) { return this.attrs[k] ?? null; },
        hasAttribute(k: string) { return k in this.attrs; },
        removeAttribute(k: string) { delete this.attrs[k]; },
        addEventListener() {},
        appendChild(ch: any) { ch.parentNode = this; this.children.push(ch); return ch; },
        insertBefore(ch: any) { ch.parentNode = this; this.children.push(ch); return ch; },
        remove() {
          if (this.parentNode) {
            this.parentNode.children = this.parentNode.children.filter((c: any) => c !== this);
            this.parentNode = null;
          }
        },
        querySelector(sel: string): any {
          if (sel.startsWith('[data-oms-surface=')) {
            const m = sel.match(/="([^"]+)"/);
            const target = m ? m[1] : '';
            for (const c of this.children) {
              if (c.attrs && c.attrs['data-oms-surface'] === target) return c;
            }
          }
          if (sel.startsWith('#')) {
            const idTarget = sel.slice(1);
            for (const c of this.children) {
              if (c.id === idTarget) return c;
              const deep = typeof c.querySelector === 'function' ? c.querySelector(sel) : null;
              if (deep) return deep;
            }
          }
          return null;
        },
        querySelectorAll: () => [],
      };
      return n;
    };

    const viewOrderList = makeNode('div', 'view-order-list');
    const dynRoot = makeNode('div', 'orders-module-dynamic-root');
    const docBody = makeNode('body', 'doc-body');
    viewOrderList.appendChild(dynRoot);

    const findById = (node: any, targetId: string): any => {
      if (!node) return null;
      if (node.id === targetId) return node;
      for (const ch of node.children || []) {
        const hit = findById(ch, targetId);
        if (hit) return hit;
      }
      return null;
    };

    const sandboxWin: any = {
      innerWidth: 390,
      location: { hash: '#order-returns' },
      addEventListener: () => {},
      matchMedia: () => ({ addEventListener: () => {} }),
      showToast: () => {},
      openModal: () => {},
      closeModal: () => {},
      __OMIHUB_LIVE_STATE__: { orders: [] },
      apiRequest: async (method: string, url: string) => {
        if (method === 'GET' && url === '/api/v1/returns') {
          return {
            ok: true,
            status: 200,
            json: {
              success: true,
              data: {
                items: [
                  {
                    id: 'ret-c2-1',
                    return_sn: 'RET-01',
                    order_sn: '261205TEST01',
                    shop_id: 'shop_1',
                    shop_name: 'Shop Huy Van',
                    channel: 'shopee',
                    return_type: 'RETURN_REFUND',
                    return_status: 'PENDING',
                    ui_status: 'PENDING',
                    refund_amount: 99000,
                    restocked: 0,
                    items: [{ sku: 'SKU-C2-M', item_name: 'Mat hang C2', quantity: 2, price: 49500 }],
                    created_at: Date.now(),
                    updated_at: Date.now(),
                  },
                ],
                total: 1,
                counts: { all: 1, failedDelivery: 0, returnRefund: 1, lost: 0, pending: 1, shipperReturned: 0, restocked: 0 },
              },
            },
          };
        }
        if (method === 'GET' && url === '/api/v1/orders/print-jobs') {
          return {
            ok: true,
            status: 200,
            json: {
              success: true,
              data: {
                schemaReady: true,
                jobs: [
                  {
                    id: 'pj_c2',
                    job_code: 'IN-261205-0099',
                    shop_id: 'shop_1',
                    channel: 'shopee',
                    status: 'COMPLETED',
                    total_orders: 1,
                    success_count: 1,
                    failed_count: 0,
                    source_summary: 'R2_CACHE:1',
                    orders: [{ orderSn: '261205TEST01', shopId: 'shop_1', channel: 'shopee', source: 'R2_CACHE', ok: true }],
                    operator_id: 'admin',
                    created_at: Date.now(),
                  },
                ],
              },
            },
          };
        }
        if (method === 'GET' && url === '/api/v1/orders/print-jobs/IN-261205-0099') {
          return {
            ok: true,
            status: 200,
            json: {
              success: true,
              data: {
                id: 'pj_c2',
                job_code: 'IN-261205-0099',
                status: 'COMPLETED',
                total_orders: 1,
                success_count: 1,
                failed_count: 0,
                operator_id: 'admin',
                created_at: Date.now(),
                orders: [{ orderSn: '261205TEST01', shopId: 'shop_1', channel: 'shopee', source: 'R2_CACHE', ok: true, items: [{ sku: 'SKU-C2-M', itemName: 'Mat hang C2', quantity: 2 }] }],
              },
            },
          };
        }
        return { ok: false, status: 404, json: null };
      },
    };
    sandboxWin.window = sandboxWin;
    const sandboxDoc: any = {
      body: docBody,
      createElement: (tag: string) => makeNode(tag),
      getElementById: (id: string) => findById(viewOrderList, id) || findById(docBody, id),
      querySelector: () => null,
      querySelectorAll: () => [],
    };
    sandboxWin.document = sandboxDoc;

    const vmCtx = { window: sandboxWin, document: sandboxDoc, console, Map, Set, setTimeout, clearTimeout };
    vm.runInNewContext(routerSrc, vmCtx);
    vm.runInNewContext(mobSrc, vmCtx);
    vm.runInNewContext(retSrc, vmCtx);
    vm.runInNewContext(prnSrc, vmCtx);

    const collectHtml = (node: any): string => {
      if (!node) return '';
      return [node._html || '', ...(node.children || []).map(collectHtml)].join('\n');
    };

    // 1. Mobile 390: Start on 'orders', transition orders -> returns -> print-history -> orders, preserving subnav & 0 <table>
    sandboxWin.OmiHubOrderRouter.activate('orders');
    await new Promise((r) => setTimeout(r, 15));
    const mobHost = findById(viewOrderList, 'orders-mobile-webapp-host');
    assert.ok(mobHost, 'Mobile host must mount at 390px');
    assert.ok(findById(mobHost, 'shv-mob-subnav-bar'), 'Mobile Orders must render subnav bar');
    assert.ok(findById(mobHost, 'shv-mob-orders-list'), 'Mobile Orders must render orders list');

    sandboxWin.OmiHubOrderRouter.activate('returns');
    await new Promise((r) => setTimeout(r, 25));
    assert.ok(findById(mobHost, 'shv-mob-subnav-bar'), 'Subnav bar must stay intact after orders -> returns');
    const mobSubBodyRet = findById(mobHost, 'shv-mob-subroute-body');
    assert.ok(mobSubBodyRet, 'Mobile Returns must mount inside #shv-mob-subroute-body');
    const retWsMob = findById(mobSubBodyRet, 'shv-returns-workspace');
    const retMobHtml = collectHtml(retWsMob);
    assert.ok(retWsMob && retMobHtml.includes('shv-ret-mob-card'));
    assert.equal(/<table\b/i.test(collectHtml(mobHost)) || /<table\b/i.test(retMobHtml), false, 'Mobile Returns must contain ZERO <table>');

    // Mobile SKU summary modal must also have 0 <table>
    sandboxWin.OmiHubReturnsManager.openSkuSummaryModal();
    const skuModal = findById(docBody, 'modal-ret-sku-summary');
    assert.ok(skuModal);
    const skuBody = findById(skuModal, 'shv-ret-sku-body');
    assert.ok(skuBody && !/<table\b/i.test(collectHtml(skuBody)));

    // 2. Mobile 390: Print History mounts inside #shv-mob-subroute-body with 0 <table> & 0 R2 jargon
    sandboxWin.OmiHubOrderRouter.activate('print-history');
    await new Promise((r) => setTimeout(r, 25));
    assert.ok(findById(mobHost, 'shv-mob-subnav-bar'), 'Subnav bar must stay intact on print-history');
    const mobSubBodyPrn = findById(mobHost, 'shv-mob-subroute-body');
    assert.ok(mobSubBodyPrn, 'Mobile Print History must mount inside #shv-mob-subroute-body');
    const prnWsMob = findById(mobSubBodyPrn, 'shv-print-history-workspace');
    assert.ok(prnWsMob);
    assert.equal(/<table\b/i.test(collectHtml(prnWsMob)), false, 'Mobile Print History must contain ZERO <table>');
    assert.equal(/\bR2\b|Migration/i.test(collectHtml(prnWsMob)), false, 'Print History UI must not expose R2/Migration jargon');

    await sandboxWin.OmiHubPrintManager.openJobDetailDrawer('IN-261205-0099');
    const prnMobDetailHtml = collectHtml(prnWsMob);
    assert.ok(prnMobDetailHtml.includes('shv-prn-mob-detail-sheet'));
    assert.ok(prnMobDetailHtml.includes('SKU-C2-M'));
    assert.equal(/<table\b/i.test(prnMobDetailHtml), false);

    // 2b. Returning from print-history -> orders on Mobile restores #shv-mob-orders-list cleanly
    sandboxWin.OmiHubOrderRouter.activate('orders');
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(findById(mobHost, 'shv-mob-subnav-bar'), 'Subnav bar must remain after returning to orders');
    assert.ok(findById(mobHost, 'shv-mob-orders-list'), 'Orders list must restore after returning to orders');
    assert.equal(findById(mobHost, 'shv-mob-subroute-body'), null, 'Subroute body should clear when back on orders');
    sandboxWin.OmiHubOrderRouter.activate('print-history');
    await new Promise((r) => setTimeout(r, 25));

    // 3. Desktop 1366: Both Returns & Print History mount inside #orders-desktop-workbench-host with <table> & 0 mobile cards
    sandboxWin.innerWidth = 1366;
    sandboxWin.OmiHubOrderRouter.handleViewportChange();
    await new Promise((r) => setTimeout(r, 25));
    const deskHost = findById(viewOrderList, 'orders-desktop-workbench-host');
    assert.ok(deskHost);
    const prnWsDesk = findById(deskHost, 'shv-print-history-workspace');
    const prnDeskHtml = collectHtml(prnWsDesk);
    assert.ok(prnWsDesk && /<table\b/i.test(prnDeskHtml));
    assert.equal(prnDeskHtml.includes('shv-ret-mob-cards'), false, 'Desktop Print History must NOT render mobile cards');
    assert.equal(/\bR2\b|Migration/i.test(prnDeskHtml), false, 'Desktop Print History must not expose R2/Migration jargon');

    sandboxWin.OmiHubOrderRouter.activate('returns');
    await new Promise((r) => setTimeout(r, 25));
    const retWsDesk = findById(deskHost, 'shv-returns-workspace');
    const retDeskHtml = collectHtml(retWsDesk);
    assert.ok(retWsDesk && /<table\b/i.test(retDeskHtml));
    assert.equal(retDeskHtml.includes('shv-ret-mob-cards'), false, 'Desktop Returns must NOT render mobile cards');
  });
});
