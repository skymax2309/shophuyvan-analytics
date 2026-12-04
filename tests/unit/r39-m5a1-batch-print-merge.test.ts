import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { DatabaseSync } from 'node:sqlite';
import { PDFDocument } from 'pdf-lib';
import workerApp from '../../services/app/src/index.ts';
import { StaffAuthService } from '../../services/app/src/modules/auth/staff-auth.service.ts';
import {
  ShippingLabelService,
  isValidPdfBytes,
} from '../../services/app/src/modules/orders/shipping-label.service.ts';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';

function applyMigrations(sqlite: DatabaseSync) {
  const migrationsDir = path.resolve(import.meta.dirname, '../../services/app/migrations');
  for (const f of fs.readdirSync(migrationsDir).filter((x) => x.endsWith('.sql')).sort()) {
    sqlite.exec(fs.readFileSync(path.join(migrationsDir, f), 'utf8'));
  }
}

describe('M5 Option A1: Multi-Order Merged A6 Print Batch & ShipXanh Print Modal', () => {
  it('TC-M5A1-01: ShippingLabelService merges multiple A6 PDFs into one multi-page PDF via pdf-lib', async () => {
    const svc = new ShippingLabelService();
    const pdf1 = svc.generateOrderThermalA6PdfBytes({
      orderSn: 'ORD-MERGE-01',
      trackingNumber: 'SPXVN10001',
      carrier: 'SPX Express',
      channel: 'shopee',
      shopName: 'Shop A',
      buyerName: 'Nguyen Van A',
      totalAmount: 150000,
    });
    const pdf2 = svc.generateOrderThermalA6PdfBytes({
      orderSn: 'ORD-MERGE-02',
      trackingNumber: 'JTVN20002',
      carrier: 'J&T Express',
      channel: 'tiktok',
      shopName: 'Shop B',
      buyerName: 'Tran Thi B',
      totalAmount: 220000,
    });

    const merged = await svc.mergePdfDocuments([
      { orderSn: 'ORD-MERGE-01', pdfBytes: pdf1 },
      { orderSn: 'ORD-MERGE-02', pdfBytes: pdf2 },
    ]);

    assert.ok(merged.mergedBytes, 'Expected merged PDF bytes');
    assert.equal(isValidPdfBytes(merged.mergedBytes), true);
    assert.equal(merged.mergedPages, 2);
    assert.deepEqual(merged.mergedOrderSns, ['ORD-MERGE-01', 'ORD-MERGE-02']);

    const doc = await PDFDocument.load(merged.mergedBytes!);
    assert.equal(doc.getPageCount(), 2);
  });

  it('TC-M5A1-02: Worker merges batch print PDF to R2, streams via /print-jobs/:jobCode/pdf, and isolates restricted shop scopes', async () => {
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const db = createD1(sqlite);
    const { bucket, store } = createR2();
    const now = Date.now();

    sqlite.exec(`
      INSERT INTO tenants (id, name, created_at) VALUES ('inhouse_default', 'Shop Huy Van', ${now});
      INSERT INTO users (id, tenant_id, email, password_hash, full_name, role, allowed_shop_ids_json, status, created_at, updated_at)
      VALUES
        ('st_admin', 'inhouse_default', 'admin@shophuyvan.vn', 'hash', 'Admin', 'ADMIN', '["*"]', 'ACTIVE', ${now}, ${now}),
        ('st_a', 'inhouse_default', 'staffa@shophuyvan.vn', 'hash', 'Staff A', 'WAREHOUSE_LEAD', '["shop_a"]', 'ACTIVE', ${now}, ${now}),
        ('st_c', 'inhouse_default', 'staffc@shophuyvan.vn', 'hash', 'Staff C', 'WAREHOUSE_LEAD', '["shop_c"]', 'ACTIVE', ${now}, ${now}),
        ('st_zero', 'inhouse_default', 'zero@shophuyvan.vn', 'hash', 'Zero Scope', 'PACKER', '[]', 'ACTIVE', ${now}, ${now});

      INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, app_category, environment, created_at, updated_at)
      VALUES
        ('s1', 'tiktok', 'shop_a', 'Shop A TikTok', 'ACTIVE', 'inhouse', 'live', ${now}, ${now}),
        ('s2', 'tiktok', 'shop_b', 'Shop B TikTok', 'ACTIVE', 'inhouse', 'live', ${now}, ${now});

      INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, payment_status, tracking_number, shipping_carrier, buyer_name, created_at, updated_at)
      VALUES
        ('o1', 'shop_a', 'ORD-A-01', 'tiktok', 'READY_TO_SHIP', 'CHO_IN_DON', 120000, 'VND', 'COD', 'MVD-A-01', 'SPX Express', 'Buyer 1', ${now}, ${now}),
        ('o2', 'shop_a', 'ORD-A-02', 'tiktok', 'READY_TO_SHIP', 'CHO_IN_DON', 180000, 'VND', 'PAID', 'MVD-A-02', 'SPX Express', 'Buyer 2', ${now}, ${now}),
        ('o3', 'shop_b', 'ORD-B-01', 'tiktok', 'READY_TO_SHIP', 'CHO_IN_DON', 240000, 'VND', 'COD', 'MVD-B-01', 'GHN Express', 'Buyer 3', ${now}, ${now});
    `);

    const env = {
      ENVIRONMENT: 'test',
      DB: db as any,
      BUCKET: bucket as any,
      REPORTS_BUCKET: bucket as any,
      OMIHUB_MASTER_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      OMIHUB_JWT_SECRET: 'r39-m5a1-jwt-secret-min-32chars!',
    };

    const authSvc = new StaffAuthService(env.OMIHUB_JWT_SECRET);
    const adminToken = await authSvc.issueJwt(
      {
        id: 'st_admin',
        tenantId: 'inhouse_default',
        email: 'admin@shophuyvan.vn',
        fullName: 'Admin',
        role: 'ADMIN',
        allowedShopIds: ['*'],
        status: 'ACTIVE',
        createdAt: now,
      },
      { tv: 1, sv: 1 }
    );
    const shopAToken = await authSvc.issueJwt(
      {
        id: 'st_a',
        tenantId: 'inhouse_default',
        email: 'staffa@shophuyvan.vn',
        fullName: 'Staff A',
        role: 'WAREHOUSE_LEAD',
        allowedShopIds: ['shop_a'],
        status: 'ACTIVE',
        createdAt: now,
      },
      { tv: 1, sv: 1 }
    );
    const zeroShopToken = await authSvc.issueJwt(
      {
        id: 'st_zero',
        tenantId: 'inhouse_default',
        email: 'zero@shophuyvan.vn',
        fullName: 'Zero Scope',
        role: 'PACKER',
        allowedShopIds: [],
        status: 'ACTIVE',
        createdAt: now,
      },
      { tv: 1, sv: 1 }
    );

    const batchRes = await workerApp.fetch(
      new Request('http://localhost/api/v1/orders/print-labels', {
        method: 'POST',
        headers: { authorization: `Bearer ${adminToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          orderSns: ['ORD-A-01', 'ORD-A-02', 'ORD-B-01'],
          note: 'Lo in gop da shop',
        }),
      }),
      env
    );
    assert.equal(batchRes.status, 200);
    const batchJson: any = await batchRes.json();
    assert.equal(batchJson.success, true);
    const job = batchJson.data.job;
    assert.equal(job.success_count, 3);
    assert.equal(job.merged_page_count, 3);
    assert.ok(String(job.merged_pdf_url).includes(`/api/v1/orders/print-jobs/${encodeURIComponent(job.job_code)}/pdf`));
    assert.ok(String(job.merged_r2_key).startsWith('labels/jobs/'));
    assert.ok(store.has(job.merged_r2_key), 'Combined batch PDF must exist in R2');

    // Unauthenticated rejected 401
    const unauth = await workerApp.fetch(
      new Request(`http://localhost${job.merged_pdf_url}`),
      env
    );
    assert.equal(unauth.status, 401);

    // Zero assigned shops rejected 403
    const zeroRes = await workerApp.fetch(
      new Request(`http://localhost${job.merged_pdf_url}`, {
        headers: { authorization: `Bearer ${zeroShopToken}` },
      }),
      env
    );
    assert.equal(zeroRes.status, 403);

    // Admin fetches consolidated 3-page merged PDF
    const adminPdfRes = await workerApp.fetch(
      new Request(`http://localhost${job.merged_pdf_url}?download=1`, {
        headers: { authorization: `Bearer ${adminToken}` },
      }),
      env
    );
    assert.equal(adminPdfRes.status, 200);
    assert.equal(adminPdfRes.headers.get('content-type'), 'application/pdf');
    assert.equal(adminPdfRes.headers.get('x-omihub-merged-pages'), '3');
    assert.ok(String(adminPdfRes.headers.get('content-disposition')).includes('attachment;'));
    const adminPdfBytes = new Uint8Array(await adminPdfRes.arrayBuffer());
    const adminDoc = await PDFDocument.load(adminPdfBytes);
    assert.equal(adminDoc.getPageCount(), 3);

    // Restricted Staff A (only allowed shop_a) MUST ONLY receive a 2-page scoped PDF (never Shop B's page!)
    const staffAPdfRes = await workerApp.fetch(
      new Request(`http://localhost${job.merged_pdf_url}`, {
        headers: { authorization: `Bearer ${shopAToken}` },
      }),
      env
    );
    assert.equal(staffAPdfRes.status, 200);
    assert.equal(staffAPdfRes.headers.get('x-omihub-merged-pages'), '2');
    const staffADoc = await PDFDocument.load(new Uint8Array(await staffAPdfRes.arrayBuffer()));
    assert.equal(staffADoc.getPageCount(), 2);

    // Cross-shop staff (shop_c only) rejected 403
    const shopCToken = await authSvc.issueJwt(
      {
        id: 'st_c',
        tenantId: 'inhouse_default',
        email: 'staffc@shophuyvan.vn',
        fullName: 'Staff C',
        role: 'WAREHOUSE_LEAD',
        allowedShopIds: ['shop_c'],
        status: 'ACTIVE',
        createdAt: now,
      },
      { tv: 1, sv: 1 }
    );
    const crossShopPdfRes = await workerApp.fetch(
      new Request(`http://localhost${job.merged_pdf_url}`, {
        headers: { authorization: `Bearer ${shopCToken}` },
      }),
      env
    );
    assert.equal(crossShopPdfRes.status, 403);

    // Legacy historical job backfill (without cached merged R2 object) still merges lazily
    store.delete(job.merged_r2_key);
    const backfillRes = await workerApp.fetch(
      new Request(`http://localhost${job.merged_pdf_url}`, {
        headers: { authorization: `Bearer ${adminToken}` },
      }),
      env
    );
    assert.equal(backfillRes.status, 200);
    const backfillDoc = await PDFDocument.load(new Uint8Array(await backfillRes.arrayBuffer()));
    assert.equal(backfillDoc.getPageCount(), 3);
    assert.ok(store.has(job.merged_r2_key), 'Backfilled merged PDF is cached into R2');

    // Corrupt cached batch PDF with %PDF header but 0 valid pages MUST NOT fail-open:
    // it rebuilds cleanly from per-order R2 PDFs, and fails closed 404 when per-order PDFs are invalid too.
    await bucket.put(job.merged_r2_key, new TextEncoder().encode('%PDF-1.4\ncorrupt-not-a-pdf-body'));
    const repairedRes = await workerApp.fetch(
      new Request(`http://localhost${job.merged_pdf_url}`, {
        headers: { authorization: `Bearer ${adminToken}` },
      }),
      env
    );
    assert.equal(repairedRes.status, 200);
    const repairedDoc = await PDFDocument.load(new Uint8Array(await repairedRes.arrayBuffer()));
    assert.equal(repairedDoc.getPageCount(), 3);

    // If BOTH cached batch PDF and per-order R2 PDFs are corrupt, fail closed 404
    await bucket.put(job.merged_r2_key, new TextEncoder().encode('%PDF-1.4\nbad'));
    await bucket.put('labels/shop_a/ORD-A-01.pdf', new TextEncoder().encode('%PDF-1.4\nbad'));
    await bucket.put('labels/shop_a/ORD-A-02.pdf', new TextEncoder().encode('%PDF-1.4\nbad'));
    await bucket.put('labels/shop_b/ORD-B-01.pdf', new TextEncoder().encode('%PDF-1.4\nbad'));
    const failClosedRes = await workerApp.fetch(
      new Request(`http://localhost${job.merged_pdf_url}`, {
        headers: { authorization: `Bearer ${adminToken}` },
      }),
      env
    );
    assert.equal(failClosedRes.status, 404);
  });

  it('TC-M5A1-03: FE ShipXanh print modal tree & merged PDF viewer wire window.refreshPrintModalSummary and toggle groups cleanly', () => {
    const rootDir = path.resolve(import.meta.dirname, '../..');
    const pmSrc = fs.readFileSync(path.join(rootDir, 'apps/fe/js/orders/order-print-manager.js'), 'utf8');
    const ofSrc = fs.readFileSync(path.join(rootDir, 'apps/fe/js/orders/order-fulfillment.js'), 'utf8');

    assert.ok(ofSrc.includes('window.refreshPrintModalSummary = refreshPrintModalSummary;'), 'order-fulfillment.js must export window.refreshPrintModalSummary');
    assert.ok(ofSrc.includes('id="print-batch-note-input"'));
    assert.ok(ofSrc.includes('id="print-modal-channel-tree"'));
    assert.ok(ofSrc.includes('id="print-modal-order-preview"'));

    // Minimal DOM harness executing real order-print-manager.js checkbox change & openPdfViewer flows
    const listeners = new Map<string, Array<(ev: any) => void>>();
    const makeEl = (id: string) => {
      const el: any = {
        id,
        innerHTML: '',
        textContent: '',
        innerText: '',
        style: {} as Record<string, string>,
        classList: { add() {}, remove() {} },
        children: [] as any[],
        attributes: {} as Record<string, string>,
        setAttribute(k: string, v: string) { el.attributes[k] = v; },
        getAttribute(k: string) { return el.attributes[k] ?? null; },
        addEventListener(type: string, fn: (ev: any) => void) {
          const list = listeners.get(id + ':' + type) || [];
          list.push(fn);
          listeners.set(id + ':' + type, list);
        },
        querySelector() { return null; },
        querySelectorAll(sel: string) {
          if (sel === 'input[data-prn-gk]') {
            return Array.from(el.innerHTML.matchAll(/data-prn-gk="([^"]+)"\s+data-prn-parent-ch="([^"]+)"/g)).map((m: any) => ({
              getAttribute: (attr: string) => (attr === 'data-prn-gk' ? m[1] : attr === 'data-prn-parent-ch' ? m[2] : null),
            }));
          }
          if (sel === 'input[data-prn-ch]') {
            return Array.from(el.innerHTML.matchAll(/data-prn-ch="([^"]+)"/g)).map((m: any) => ({
              indeterminate: false,
              getAttribute: (attr: string) => (attr === 'data-prn-ch' ? m[1] : null),
            }));
          }
          return [];
        },
      };
      return el;
    };

    const treeEl = makeEl('print-modal-channel-tree');
    const previewEl = makeEl('print-modal-order-preview');
    const elements: Record<string, any> = {
      'print-modal-channel-tree': treeEl,
      'print-modal-order-preview': previewEl,
      'shv-a6-viewer-tabs': makeEl('shv-a6-viewer-tabs'),
      'shv-a6-viewer-sub': makeEl('shv-a6-viewer-sub'),
      'shv-a6-viewer-status': makeEl('shv-a6-viewer-status'),
      'shv-a6-pdf-iframe': makeEl('shv-a6-pdf-iframe'),
      'shv-a6-open-tab': makeEl('shv-a6-open-tab'),
      'shv-a6-print-now': makeEl('shv-a6-print-now'),
      'shv-a6-download-link': makeEl('shv-a6-download-link'),
    };

    let refreshCount = 0;
    const sampleOrders = [
      { order_sn: 'SHP-01', channel: 'shopee', shipping_carrier: 'SPX Express' },
      { order_sn: 'SHP-02', channel: 'shopee', shipping_carrier: 'Giao Hang Nhanh' },
      { order_sn: 'TIK-01', channel: 'tiktok', shipping_carrier: 'J&T Express' },
    ];

    const fakeDoc: any = {
      body: { appendChild(node: any) { elements[node.id] = node; } },
      getElementById(id: string) { return elements[id] || null; },
      createElement() {
        const node = makeEl('modal-a6-pdf-viewer');
        node.querySelector = (q: string) => elements[q.replace('#', '')] || null;
        return node;
      },
    };
    const fakeWin: any = {
      document: fakeDoc,
      refreshPrintModalSummary() {
        refreshCount += 1;
        fakeWin.OmiHubPrintManager.renderPrintModalTree(sampleOrders, 'all', sampleOrders);
      },
      fetch: async () => ({
        ok: true,
        blob: async () => new Blob([new TextEncoder().encode('%PDF-1.4')], { type: 'application/pdf' }),
      }),
      URL: { createObjectURL: () => 'blob:mock-merged', revokeObjectURL: () => {} },
    };

    vm.runInNewContext(pmSrc, { window: fakeWin, document: fakeDoc, URL: fakeWin.URL, fetch: fakeWin.fetch, Blob, Set, Map, Array, Promise, Error });
    const pm = fakeWin.OmiHubPrintManager;
    assert.ok(pm, 'OmiHubPrintManager must initialize');

    pm.resetModalGroupSelection();
    const initial = pm.renderPrintModalTree(sampleOrders, 'all', sampleOrders);
    assert.equal(initial.activeCount, 3);

    // Simulate unchecking Shopee parent checkbox -> triggers window.refreshPrintModalSummary
    const changeHandlers = listeners.get('print-modal-channel-tree:change') || [];
    assert.equal(changeHandlers.length, 1);
    changeHandlers[0]({
      target: {
        tagName: 'INPUT',
        checked: false,
        getAttribute: (attr: string) => (attr === 'data-prn-ch' ? 'shopee' : null),
      },
    });
    assert.equal(refreshCount, 1);
    const filtered = pm.getModalCheckedPrintableOrders(sampleOrders);
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0].order_sn, 'TIK-01');

    // Open viewer for 2 ok orders -> default active tab index 0 is merged batch pill
    pm.openPdfViewer([
      { ok: true, orderSn: 'SHP-01', shopId: 's1', source: 'MARKETPLACE_PDF' },
      { ok: true, orderSn: 'TIK-01', shopId: 's2', source: 'OMIHUB_THERMAL_A6' },
    ], 'IN-261204-9999');
    const tabsHtml = elements['shv-a6-viewer-tabs'].innerHTML;
    assert.ok(tabsHtml.includes('Tất cả (2 đơn gộp)'), 'Merged batch pill must appear');
    assert.ok(tabsHtml.includes('class="shv-a6-tab-pill active is-merged" data-a6-idx="0"'), 'Merged batch pill must be active by default');
    assert.equal(elements['shv-a6-print-now'].textContent, 'In tất cả (2 đơn)');
  });
});
