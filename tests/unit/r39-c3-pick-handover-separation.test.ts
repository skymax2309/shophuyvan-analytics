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

function applyMigrations(sqlite: DatabaseSync) {
  const migrationsDir = path.resolve(import.meta.dirname, '../../services/app/migrations');
  for (const f of fs.readdirSync(migrationsDir).filter((x) => x.endsWith('.sql')).sort()) {
    sqlite.exec(fs.readFileSync(path.join(migrationsDir, f), 'utf8'));
  }
}

describe('Slice C3: Pick Lists & Handover Separation, Pick PDF, Draft Delete & Runbook', () => {
  it('TC-C3-01: GET /api/v1/orders/pick-lists supports ownerScope=mine and /pdf generates scoped A4 PDF', async () => {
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
        ('st_packer', 'inhouse_default', 'packer@shophuyvan.vn', 'hash', 'Packer 1', 'PACKER', '["shop_1"]', 'ACTIVE', ${now}, ${now}),
        ('st_other', 'inhouse_default', 'other@shophuyvan.vn', 'hash', 'Other', 'OPERATOR', '["shop_2"]', 'ACTIVE', ${now}, ${now});

      INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, app_category, environment, created_at, updated_at)
      VALUES
        ('s1', 'shopee', 'shop_1', 'Shop 1', 'ACTIVE', 'inhouse', 'live', ${now}, ${now}),
        ('s2', 'lazada', 'shop_2', 'Shop 2', 'ACTIVE', 'inhouse', 'live', ${now}, ${now});

      INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, tracking_number, shipping_carrier, created_at, updated_at)
      VALUES
        ('o1', 'shop_1', 'ORD-C3-P1', 'shopee', 'READY_TO_SHIP', 'CHO_DONG_GOI', 100000, 'VND', 'SPX-P1', 'SPX Express', ${now}, ${now}),
        ('o2', 'shop_1', 'ORD-C3-P2', 'shopee', 'READY_TO_SHIP', 'CHO_DONG_GOI', 120000, 'VND', 'SPX-P2', 'SPX Express', ${now}, ${now});

      INSERT INTO order_items (id, order_id, order_sn, sku, item_name, quantity, price, created_at)
      VALUES
        ('i1', 'o1', 'ORD-C3-P1', 'SKU-C3-A', 'Mat hang A', 2, 50000, ${now}),
        ('i2', 'o2', 'ORD-C3-P2', 'SKU-C3-B', 'Mat hang B', 3, 40000, ${now});
    `);

    const env = {
      ENVIRONMENT: 'test',
      DB: db as any,
      BUCKET: bucket as any,
      REPORTS_BUCKET: bucket as any,
      OMIHUB_MASTER_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      OMIHUB_JWT_SECRET: 'r39-c3-jwt-secret-minimum-32chars!',
    };
    const authSvc = new StaffAuthService(env.OMIHUB_JWT_SECRET);
    const leadToken = await authSvc.issueJwt(
      { id: 'st_lead', tenantId: 'inhouse_default', email: 'lead@shophuyvan.vn', fullName: 'Kho Lead', role: 'WAREHOUSE_LEAD', allowedShopIds: ['shop_1'], status: 'ACTIVE', createdAt: now },
      { tv: 1, sv: 1 }
    );
    const packerToken = await authSvc.issueJwt(
      { id: 'st_packer', tenantId: 'inhouse_default', email: 'packer@shophuyvan.vn', fullName: 'Packer 1', role: 'PACKER', allowedShopIds: ['shop_1'], status: 'ACTIVE', createdAt: now },
      { tv: 1, sv: 1 }
    );
    const otherToken = await authSvc.issueJwt(
      { id: 'st_other', tenantId: 'inhouse_default', email: 'other@shophuyvan.vn', fullName: 'Other', role: 'OPERATOR', allowedShopIds: ['shop_2'], status: 'ACTIVE', createdAt: now },
      { tv: 1, sv: 1 }
    );

    // Lead creates PL1 (assigned to self) & Packer creates PL2
    const c1 = await workerApp.fetch(
      new Request('http://localhost/api/v1/orders/pick-lists', {
        method: 'POST',
        headers: { authorization: `Bearer ${leadToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ orderSns: ['ORD-C3-P1'], shopId: 'shop_1', note: 'Lo 1' }),
      }),
      env
    );
    assert.equal(c1.status, 200);
    const code1 = ((await c1.json()) as any).data.batchCode;

    await new Promise((r) => setTimeout(r, 15));
    const c2 = await workerApp.fetch(
      new Request('http://localhost/api/v1/orders/pick-lists', {
        method: 'POST',
        headers: { authorization: `Bearer ${packerToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ orderSns: ['ORD-C3-P2'], shopId: 'shop_1', note: 'Lo 2' }),
      }),
      env
    );
    assert.equal(c2.status, 200);
    const code2 = ((await c2.json()) as any).data.batchCode;

    // ownerScope=all returns both
    const listAll = await workerApp.fetch(
      new Request('http://localhost/api/v1/orders/pick-lists?ownerScope=all', {
        headers: { authorization: `Bearer ${leadToken}` },
      }),
      env
    );
    assert.equal(listAll.status, 200);
    const allCodes = (((await listAll.json()) as any).data.pickLists || []).map((x: any) => x.batch_code);
    assert.ok(allCodes.includes(code1) && allCodes.includes(code2));

    // ownerScope=mine for st_lead returns ONLY code1
    const listMine = await workerApp.fetch(
      new Request('http://localhost/api/v1/orders/pick-lists?ownerScope=mine', {
        headers: { authorization: `Bearer ${leadToken}` },
      }),
      env
    );
    assert.equal(listMine.status, 200);
    const mineCodes = (((await listMine.json()) as any).data.pickLists || []).map((x: any) => x.batch_code);
    assert.deepEqual(mineCodes, [code1]);

    // Pick list A4 PDF endpoint
    const pdfRes = await workerApp.fetch(
      new Request(`http://localhost/api/v1/orders/pick-lists/${encodeURIComponent(code1)}/pdf`, {
        headers: { authorization: `Bearer ${leadToken}` },
      }),
      env
    );
    assert.equal(pdfRes.status, 200);
    assert.equal(pdfRes.headers.get('content-type'), 'application/pdf');
    const pdfBytes = new Uint8Array(await pdfRes.arrayBuffer());
    assert.equal(isValidPdfBytes(pdfBytes), true);

    // Cross-shop staff must receive 403
    const crossPdf = await workerApp.fetch(
      new Request(`http://localhost/api/v1/orders/pick-lists/${encodeURIComponent(code1)}/pdf`, {
        headers: { authorization: `Bearer ${otherToken}` },
      }),
      env
    );
    assert.equal(crossPdf.status, 403);
  });

  it('TC-C3-02: Handover manifests support manifestType filtering, DRAFT initialStatus, and DRAFT-only DELETE', async () => {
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
        ('o1', 'shop_1', 'ORD-C3-M1', 'shopee', 'READY_TO_SHIP', 'DA_DONG_GOI', 180000, 'VND', 'SPX-M1', 'SPX Express', ${now}, ${now});
    `);

    const env = {
      ENVIRONMENT: 'test',
      DB: db as any,
      BUCKET: bucket as any,
      REPORTS_BUCKET: bucket as any,
      OMIHUB_MASTER_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      OMIHUB_JWT_SECRET: 'r39-c3-jwt-secret-minimum-32chars!',
    };
    const authSvc = new StaffAuthService(env.OMIHUB_JWT_SECRET);
    const leadToken = await authSvc.issueJwt(
      { id: 'st_lead', tenantId: 'inhouse_default', email: 'lead@shophuyvan.vn', fullName: 'Kho Lead', role: 'WAREHOUSE_LEAD', allowedShopIds: ['shop_1'], status: 'ACTIVE', createdAt: now },
      { tv: 1, sv: 1 }
    );
    const otherToken = await authSvc.issueJwt(
      { id: 'st_other', tenantId: 'inhouse_default', email: 'other@shophuyvan.vn', fullName: 'Other', role: 'OPERATOR', allowedShopIds: ['shop_2'], status: 'ACTIVE', createdAt: now },
      { tv: 1, sv: 1 }
    );

    // Create DRAFT RETURN_RECEIPT manifest
    const cDraft = await workerApp.fetch(
      new Request('http://localhost/api/v1/orders/handover-manifests', {
        method: 'POST',
        headers: { authorization: `Bearer ${leadToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ carrier: 'SPX Express', orderSns: ['ORD-C3-M1'], shopId: 'shop_1', manifestType: 'RETURN_RECEIPT', initialStatus: 'DRAFT' }),
      }),
      env
    );
    assert.equal(cDraft.status, 200);
    const draftData = ((await cDraft.json()) as any).data;
    assert.equal(draftData.status, 'DRAFT');
    assert.equal(draftData.manifestType, 'RETURN_RECEIPT');

    await new Promise((r) => setTimeout(r, 15));
    // Create CONFIRMED DELIVERY manifest
    const cConf = await workerApp.fetch(
      new Request('http://localhost/api/v1/orders/handover-manifests', {
        method: 'POST',
        headers: { authorization: `Bearer ${leadToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ carrier: 'SPX Express', orderSns: ['ORD-C3-M1'], shopId: 'shop_1' }),
      }),
      env
    );
    assert.equal(cConf.status, 200);
    const confData = ((await cConf.json()) as any).data;
    assert.equal(confData.status, 'CONFIRMED');
    assert.equal(confData.manifestType, 'DELIVERY');

    // Filter by manifestType=RETURN_RECEIPT
    const listRet = await workerApp.fetch(
      new Request('http://localhost/api/v1/orders/handover-manifests?manifestType=RETURN_RECEIPT', {
        headers: { authorization: `Bearer ${leadToken}` },
      }),
      env
    );
    assert.equal(listRet.status, 200);
    const retList = ((await listRet.json()) as any).data.manifests;
    assert.equal(retList.length, 1);
    assert.equal(retList[0].manifest_code, draftData.manifestCode);

    // Cannot delete CONFIRMED manifest (409 MANIFEST_ALREADY_COMMITTED)
    const delConf = await workerApp.fetch(
      new Request(`http://localhost/api/v1/orders/handover-manifests/${encodeURIComponent(confData.manifestCode)}`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${leadToken}` },
      }),
      env
    );
    assert.equal(delConf.status, 409);

    // Cross-shop staff blocked from deleting DRAFT (403)
    const delCross = await workerApp.fetch(
      new Request(`http://localhost/api/v1/orders/handover-manifests/${encodeURIComponent(draftData.manifestCode)}`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${otherToken}` },
      }),
      env
    );
    assert.equal(delCross.status, 403);

    // Same-shop deletes DRAFT cleanly (200)
    const delDraft = await workerApp.fetch(
      new Request(`http://localhost/api/v1/orders/handover-manifests/${encodeURIComponent(draftData.manifestCode)}`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${leadToken}` },
      }),
      env
    );
    assert.equal(delDraft.status, 200);
    const rowAfter = sqlite.prepare('SELECT id FROM handover_manifests WHERE manifest_code = ?').get(draftData.manifestCode);
    assert.equal(rowAfter, undefined);
  });

  it('TC-C3-03: FE OmiHubWarehouseOps separates Desktop <table> vs Mobile 0-<table> across pick-lists, handover-bills & modals', async () => {
    const routerSrc = fs.readFileSync(path.resolve(import.meta.dirname, '../../apps/fe/js/orders/orders-router.js'), 'utf8');
    const mobSrc = fs.readFileSync(path.resolve(import.meta.dirname, '../../apps/fe/js/orders/orders-mobile-webapp.js'), 'utf8');
    const whSrc = fs.readFileSync(path.resolve(import.meta.dirname, '../../apps/fe/js/orders/order-warehouse-ops.js'), 'utf8');

    const makeNode = (tag: string, id?: string) => {
      const n: any = {
        tagName: tag.toUpperCase(),
        id: id || '',
        className: '',
        _html: '',
        get innerHTML() { return this._html; },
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
    const collectHtml = (node: any): string => (!node ? '' : [node._html || '', ...(node.children || []).map(collectHtml)].join('\n'));

    const pickItem = {
      id: 'pl_1',
      batch_code: 'PICK-261206-0001',
      operator_id: 'st_lead',
      assignee: 'Kho 1',
      order_count: 1,
      total_items: 2,
      status: 'PICKING',
      note: 'Uu tien',
      orders: ['ORD-C3-1'],
      items: [{ sku: 'SKU-C3-M', itemName: 'San pham C3', totalQuantity: 2, orderSns: ['ORD-C3-1'] }],
      created_at: Date.now(),
      updated_at: Date.now(),
    };
    const draftManifest = {
      id: 'mnf_1',
      manifest_code: 'MNF_SPX_C3',
      shipping_carrier: 'SPX Express',
      package_count: 1,
      driver_name: 'Tai xe A',
      driver_phone: '0909',
      status: 'DRAFT',
      manifest_type: 'DELIVERY',
      r2_pdf_key: 'manifests/SPX/MNF_SPX_C3.pdf',
      orders: [{ orderSn: 'ORD-C3-1', trackingNumber: 'SPX1', shopId: 'shop_1' }],
      created_at: Date.now(),
    };

    const sandboxWin: any = {
      innerWidth: 390,
      location: { hash: '#orders' },
      addEventListener: () => {},
      matchMedia: () => ({ addEventListener: () => {} }),
      showToast: () => {},
      openModal: () => {},
      closeModal: () => {},
      __OMIHUB_LIVE_STATE__: { orders: [] },
      apiRequest: async (_method: string, url: string) => {
        if (url === '/api/v1/orders/pick-lists') {
          return { ok: true, status: 200, json: { success: true, data: { pickLists: [pickItem] } } };
        }
        if (url === '/api/v1/orders/pick-lists/PICK-261206-0001') {
          return { ok: true, status: 200, json: { success: true, data: pickItem } };
        }
        if (url === '/api/v1/orders/handover-manifests') {
          return { ok: true, status: 200, json: { success: true, data: { manifests: [draftManifest] } } };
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
    vm.runInNewContext(whSrc, vmCtx);

    // 1. Mobile 390: orders -> pick-lists -> handover-bills -> orders
    sandboxWin.OmiHubOrderRouter.activate('orders');
    await new Promise((r) => setTimeout(r, 15));
    const mobHost = findById(viewOrderList, 'orders-mobile-webapp-host');
    assert.ok(mobHost);
    assert.ok(findById(mobHost, 'shv-mob-orders-list'));

    sandboxWin.OmiHubOrderRouter.activate('pick-lists');
    await new Promise((r) => setTimeout(r, 25));
    assert.ok(findById(mobHost, 'shv-mob-subnav-bar'));
    const pickMobWs = findById(findById(mobHost, 'shv-mob-subroute-body'), 'shv-warehouse-ops-workspace');
    const pickMobHtml = collectHtml(pickMobWs);
    assert.ok(pickMobWs && pickMobHtml.includes('PICK-261206-0001'));
    assert.equal(/<table\b/i.test(collectHtml(mobHost)), false, 'Mobile Pick Lists must contain ZERO <table>');

    // Mobile Pick Detail Modal must also have 0 <table>
    await sandboxWin.OmiHubWarehouseOps.openPickDetailModal('PICK-261206-0001');
    const pickDetailBody = findById(docBody, 'shv-pick-detail-body');
    const pickDetailHtml = collectHtml(pickDetailBody);
    assert.ok(pickDetailHtml.includes('SKU-C3-M') && pickDetailHtml.includes('shv-mob-sku-summary-card'));
    assert.equal(/<table\b/i.test(pickDetailHtml), false, 'Mobile Pick Detail Modal must contain ZERO <table>');

    sandboxWin.OmiHubOrderRouter.activate('handover-bills');
    await new Promise((r) => setTimeout(r, 25));
    assert.ok(findById(mobHost, 'shv-mob-subnav-bar'));
    const hoMobWs = findById(findById(mobHost, 'shv-mob-subroute-body'), 'shv-warehouse-ops-workspace');
    const hoMobHtml = collectHtml(hoMobWs);
    assert.ok(hoMobWs && hoMobHtml.includes('MNF_SPX_C3') && hoMobHtml.includes('confirm-delete-draft'));
    assert.equal(/<table\b/i.test(collectHtml(mobHost)), false, 'Mobile Handover Bills must contain ZERO <table>');

    // Return back to orders on Mobile
    sandboxWin.OmiHubOrderRouter.activate('orders');
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(findById(mobHost, 'shv-mob-orders-list'));
    assert.equal(findById(mobHost, 'shv-mob-subroute-body'), null);

    // 2. Desktop 1366: pick-lists & handover-bills mount in #orders-desktop-workbench-host with <table> & 0 mobile cards
    sandboxWin.OmiHubOrderRouter.activate('handover-bills');
    await new Promise((r) => setTimeout(r, 25));
    sandboxWin.innerWidth = 1366;
    sandboxWin.OmiHubOrderRouter.handleViewportChange();
    await new Promise((r) => setTimeout(r, 25));
    const deskHost = findById(viewOrderList, 'orders-desktop-workbench-host');
    assert.ok(deskHost);
    const hoDeskHtml = collectHtml(findById(deskHost, 'shv-warehouse-ops-workspace'));
    assert.ok(/<table\b/i.test(hoDeskHtml));
    assert.equal(hoDeskHtml.includes('shv-ret-mob-cards'), false);

    sandboxWin.OmiHubOrderRouter.activate('pick-lists');
    await new Promise((r) => setTimeout(r, 25));
    const pickDeskHtml = collectHtml(findById(deskHost, 'shv-warehouse-ops-workspace'));
    assert.ok(/<table\b/i.test(pickDeskHtml));
    assert.equal(pickDeskHtml.includes('shv-ret-mob-cards'), false);
  });
});
