import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { DatabaseSync } from 'node:sqlite';
import workerApp from '../../services/app/src/index.ts';
import { ConnectorRegistry } from '../../services/app/src/core/connector-registry.ts';
import { encryptSecret } from '../../services/app/src/core/crypto-vault.ts';
import { StaffAuthService } from '../../services/app/src/modules/auth/staff-auth.service.ts';
import { ShopeeConnector } from '../../services/app/src/modules/channels/shopee/shopee.connector.ts';
import {
  ShippingLabelService,
  isValidPdfBytes,
  encodeCode128Symbols,
  buildBarcodeRectCommands,
} from '../../services/app/src/modules/orders/shipping-label.service.ts';
import { fetchShippingLabelsViaAuthorizedSession } from '../../services/app/src/modules/channels/tiktok/tiktok-seller-endpoint-reader.mjs';
import { createTikTokLocalLauncher } from '../../services/app/src/modules/channels/tiktok/tiktok-local-launcher.mjs';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';

function applyMigrations(sqlite: DatabaseSync) {
  const migrationsDir = path.resolve(import.meta.dirname, '../../services/app/migrations');
  for (const f of fs.readdirSync(migrationsDir).filter((x) => x.endsWith('.sql')).sort()) {
    sqlite.exec(fs.readFileSync(path.join(migrationsDir, f), 'utf8'));
  }
}

describe('M5 Slice 3: Thermal A6 Print Labels, R2 Storage & Print History', () => {
  it('TC-M5S3-01: ShopeeConnector.downloadShippingLabelPdf validates %PDF- and creates shipping document when missing', async () => {
    const calls: string[] = [];
    let dlAttempt = 0;
    const mockPdf = new TextEncoder().encode('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n');
    const mockFetch = (async (url: string) => {
      calls.push(url);
      if (url.includes('download_shipping_document')) {
        dlAttempt++;
        if (dlAttempt === 1) {
          return new Response(JSON.stringify({ error: 'error_not_exist', message: 'Shipping document not created' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(mockPdf, {
          status: 200,
          headers: { 'content-type': 'application/pdf' },
        });
      }
      if (url.includes('create_shipping_document') || url.includes('get_shipping_document_result')) {
        return new Response(JSON.stringify({ error: '', message: '' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const connector = new ShopeeConnector(mockFetch);
    const bytes = await connector.downloadShippingLabelPdf(
      {
        channel: 'shopee',
        shopId: '166563639',
        tokens: { accessToken: 'tok_test' },
        credentials: {
          partnerId: '1001',
          partnerKey: 'key_test',
          shopId: '166563639',
          baseUrl: 'https://partner.shopeemobile.com',
        },
      } as any,
      [{ orderSn: '261204SHOPEE1', packageNumber: 'OFG123456', trackingNumber: 'SPXVN001' }]
    );

    assert.equal(isValidPdfBytes(bytes), true);
    assert.ok(calls.some((u) => u.includes('create_shipping_document')));
    assert.ok(calls.some((u) => u.includes('get_shipping_document_result')));
    assert.equal(calls.filter((u) => u.includes('download_shipping_document')).length, 2);
  });

  it('TC-M5S3-02: Worker print-labels, print-jobs, and GET label enforce auth, RBAC, R2 archival, and print_count increments', async () => {
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const db = createD1(sqlite);
    const { bucket } = createR2();
    const now = Date.now();

    sqlite.exec(`
      INSERT INTO tenants (id, name, created_at) VALUES ('inhouse_default', 'Shop Huy Van', ${now});
      INSERT INTO users (id, tenant_id, email, password_hash, full_name, role, allowed_shop_ids_json, status, created_at, updated_at)
      VALUES ('st_packer', 'inhouse_default', 'packer@shophuyvan.vn', 'hash', 'Packer A', 'WAREHOUSE_LEAD', '["tiktok_main"]', 'ACTIVE', ${now}, ${now});

      INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, app_category, environment, created_at, updated_at)
      VALUES
        ('s1', 'tiktok', 'tiktok_main', 'Shop Huy Van TikTok', 'ACTIVE', 'inhouse', 'live', ${now}, ${now}),
        ('s2', 'shopee', '999888777', 'Shop Khac', 'ACTIVE', 'inhouse', 'live', ${now}, ${now});

      INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, payment_status, tracking_number, shipping_carrier, buyer_name, internal_note, created_at, updated_at)
      VALUES
        ('ORD-TT-001', 'tiktok_main', 'ORD-TT-001', 'tiktok', 'READY_TO_SHIP', 'CHO_DONG_GOI', 215000, 'VND', 'COD', 'JTVN88990011', 'J&T Express', 'Nguyen Van A', 'Goi ky giup shop', ${now - 600000}, ${now}),
        ('ORD-TT-NO-MVD', 'tiktok_main', 'ORD-TT-NO-MVD', 'tiktok', 'UNPAID', 'CHO_XAC_NHAN', 150000, 'VND', 'UNPAID', NULL, NULL, 'Nguyen Van B', NULL, ${now - 300000}, ${now}),
        ('ORD-OTHER-SHOP', '999888777', 'ORD-OTHER-SHOP', 'shopee', 'READY_TO_SHIP', 'CHO_IN_DON', 310000, 'VND', 'PAID', 'SPXVN777666', 'SPX Express', 'Tran C', NULL, ${now - 200000}, ${now});

      INSERT INTO order_items (id, order_id, order_sn, sku, item_name, quantity, price, created_at)
      VALUES
        ('it1', 'ORD-TT-001', 'ORD-TT-001', 'KEO-DAN-3M', 'Băng keo 2 mặt siêu dính', 2, 107500, ${now});
    `);

    const env = {
      ENVIRONMENT: 'test',
      DB: db as any,
      BUCKET: bucket as any,
      REPORTS_BUCKET: bucket as any,
      OMIHUB_MASTER_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      OMIHUB_JWT_SECRET: 'r39-m5s3-jwt-secret-min-32chars!',
    };

    // Unauthenticated requests blocked with 401
    const unauthPrint = await workerApp.fetch(
      new Request('http://localhost/api/v1/orders/print-labels', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ orderSns: ['ORD-TT-001'] }),
      }),
      env
    );
    assert.equal(unauthPrint.status, 401);

    const authSvc = new StaffAuthService(env.OMIHUB_JWT_SECRET);
    const staffToken = await authSvc.issueJwt(
      {
        id: 'st_packer',
        tenantId: 'inhouse_default',
        email: 'packer@shophuyvan.vn',
        fullName: 'Packer A',
        role: 'WAREHOUSE_LEAD',
        allowedShopIds: ['tiktok_main'],
        status: 'ACTIVE',
        createdAt: now,
      },
      { tv: 1, sv: 1 }
    );

    // Cross-shop print request must return 403
    const crossShopRes = await workerApp.fetch(
      new Request('http://localhost/api/v1/orders/print-labels', {
        method: 'POST',
        headers: { authorization: `Bearer ${staffToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ orderSns: ['ORD-OTHER-SHOP'] }),
      }),
      env
    );
    assert.equal(crossShopRes.status, 403);

    // Print valid TikTok order + missing tracking order together -> PARTIAL batch job
    const batchRes = await workerApp.fetch(
      new Request('http://localhost/api/v1/orders/print-labels', {
        method: 'POST',
        headers: { authorization: `Bearer ${staffToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          orderSns: ['ORD-TT-001', 'ORD-TT-NO-MVD'],
          watermarkText: 'Shop Huy Van - 0387976660',
          note: 'Lo in test sang',
        }),
      }),
      env
    );
    assert.equal(batchRes.status, 200);
    const batchJson: any = await batchRes.json();
    assert.equal(batchJson.success, true);
    assert.equal(batchJson.data.job.status, 'PARTIAL');
    assert.equal(batchJson.data.job.success_count, 1);
    assert.equal(batchJson.data.job.failed_count, 1);

    const okItem = batchJson.data.results.find((r: any) => r.orderSn === 'ORD-TT-001');
    const failItem = batchJson.data.results.find((r: any) => r.orderSn === 'ORD-TT-NO-MVD');
    assert.equal(okItem.ok, true);
    assert.equal(okItem.source, 'OMIHUB_THERMAL_A6');
    assert.equal(okItem.printCount, 1);
    assert.equal(failItem.ok, false);

    // Verify D1 orders printed_at / print_count / label_r2_key updated
    const orderRow = sqlite
      .prepare('SELECT label_r2_key, printed_at, print_count FROM orders WHERE order_sn = ?')
      .get('ORD-TT-001') as any;
    assert.equal(orderRow.label_r2_key, 'labels/tiktok_main/ORD-TT-001.pdf');
    assert.ok(Number(orderRow.printed_at) > 0);
    assert.equal(orderRow.print_count, 1);

    // Serve archived A6 PDF via GET /api/v1/orders/:orderSn/label
    const pdfRes = await workerApp.fetch(
      new Request('http://localhost/api/v1/orders/ORD-TT-001/label?shop_id=tiktok_main', {
        headers: { authorization: `Bearer ${staffToken}` },
      }),
      env
    );
    assert.equal(pdfRes.status, 200);
    assert.equal(pdfRes.headers.get('content-type'), 'application/pdf');
    assert.equal(pdfRes.headers.get('x-omihub-label-source'), 'R2_CACHE');
    const pdfBytes = new Uint8Array(await pdfRes.arrayBuffer());
    assert.equal(isValidPdfBytes(pdfBytes), true);
    const pdfText = new TextDecoder().decode(pdfBytes);
    assert.ok(pdfText.includes('JTVN88990011'));
    assert.ok(pdfText.includes('KEO-DAN-3M'));

    // Cross-shop GET label rejected with 403
    const crossGetLabel = await workerApp.fetch(
      new Request('http://localhost/api/v1/orders/ORD-OTHER-SHOP/label?shop_id=999888777', {
        headers: { authorization: `Bearer ${staffToken}` },
      }),
      env
    );
    assert.equal(crossGetLabel.status, 403);

    // Re-printing same order hits R2_CACHE & increments print_count to 2
    const reprintRes = await workerApp.fetch(
      new Request('http://localhost/api/v1/orders/print-labels', {
        method: 'POST',
        headers: { authorization: `Bearer ${staffToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ orderSns: ['ORD-TT-001'] }),
      }),
      env
    );
    assert.equal(reprintRes.status, 200);
    const reprintJson: any = await reprintRes.json();
    assert.equal(reprintJson.data.results[0].source, 'R2_CACHE');
    assert.equal(reprintJson.data.results[0].printCount, 2);

    // Search print jobs via GET /api/v1/orders/print-jobs
    const jobsRes = await workerApp.fetch(
      new Request('http://localhost/api/v1/orders/print-jobs?search=ORD-TT-001', {
        headers: { authorization: `Bearer ${staffToken}` },
      }),
      env
    );
    assert.equal(jobsRes.status, 200);
    const jobsJson: any = await jobsRes.json();
    assert.equal(jobsJson.data.jobs.length, 2);
  });

  it('TC-M5S3-03: OmiHubPrintManager FE module updates printed state, opens PDF viewer, and renders Print History workspace', async () => {
    const jsPath = path.resolve(import.meta.dirname, '../../apps/fe/js/orders/order-print-manager.js');
    const jsCode = fs.readFileSync(jsPath, 'utf8');

    const createdEls: Record<string, any> = {};
    const makeEl = (tag: string, id?: string) => {
      const el: any = {
        tagName: tag.toUpperCase(),
        id: id || '',
        className: '',
        innerHTML: '',
        textContent: '',
        style: {},
        attrs: {} as Record<string, string>,
        children: [] as any[],
        parentNode: null,
        classList: {
          add: () => {},
          remove: () => {},
        },
        setAttribute: function (k: string, v: string) {
          this.attrs[k] = v;
        },
        getAttribute: function (k: string) {
          return this.attrs[k] ?? null;
        },
        hasAttribute: function (k: string) {
          return k in this.attrs;
        },
        removeAttribute: function (k: string) {
          delete this.attrs[k];
        },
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
        querySelectorAll: () => [],
      };
      if (id) createdEls[id] = el;
      return el;
    };

    const viewOrderList = makeEl('div', 'view-order-list');
    const periodToolbar = makeEl('div', 'order-period-toolbar');
    const otherPanel = makeEl('div', 'orders-main-table-panel');
    viewOrderList.appendChild(periodToolbar);
    viewOrderList.appendChild(otherPanel);
    const wmMsg = makeEl('input', 'watermark-input-message');
    wmMsg.value = 'Quay video khi mo';
    const wmHotline = makeEl('input', 'watermark-input-hotline');
    wmHotline.value = '0387976660';
    const bodyEl = makeEl('body', 'doc-body');
    const toastMessages: string[] = [];
    let renderCalls = 0;
    let capturedWatermark: string | null = null;

    const sandboxWindow: any = {
      __OMIHUB_API_BASE__: 'https://example.invalid',
      __OMIHUB_LIVE_STATE__: {
        orders: [
          {
            order_sn: 'ORD-FE-1',
            shop_id: 'shop_1',
            channel: 'tiktok',
            tracking_number: 'JTVN001',
            label_r2_key: null,
            printed_at: null,
            print_count: 0,
          },
        ],
      },
      localStorage: { getItem: () => 'tok_fe' },
      showToast: (msg: string) => toastMessages.push(msg),
      renderOrdersTable: () => {
        renderCalls++;
      },
      openModal: () => {},
      closeModal: () => {},
      apiRequest: async (method: string, url: string, opts?: any) => {
        if (method === 'POST' && url === '/api/v1/orders/print-labels') {
          capturedWatermark = opts?.body?.watermarkText ?? null;
          return {
            ok: true,
            status: 200,
            json: {
              success: true,
              data: {
                job: { job_code: 'IN-261204-0001' },
                results: [
                  {
                    ok: true,
                    orderSn: 'ORD-FE-1',
                    shopId: 'shop_1',
                    channel: 'tiktok',
                    r2Key: 'labels/shop_1/ORD-FE-1.pdf',
                    source: 'OMIHUB_THERMAL_A6',
                    labelUrl: '/api/v1/orders/ORD-FE-1/label?shop_id=shop_1',
                    printedAt: 1733290000000,
                    printCount: 1,
                  },
                ],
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
                    id: 'pj_1',
                    job_code: 'IN-261204-0001',
                    shop_id: 'shop_1',
                    channel: 'tiktok',
                    status: 'COMPLETED',
                    total_orders: 1,
                    success_count: 1,
                    failed_count: 0,
                    source_summary: 'OMIHUB_THERMAL_A6:1',
                    orders: [{ orderSn: 'ORD-FE-1', shopId: 'shop_1', channel: 'tiktok', ok: true }],
                    operator_id: 'admin',
                    created_at: 1733290000000,
                  },
                ],
              },
            },
          };
        }
        return { ok: false, status: 404, json: null };
      },
      URL: {
        createObjectURL: () => 'blob:mock-pdf',
        revokeObjectURL: () => {},
      },
      fetch: async () => ({
        ok: true,
        status: 200,
        blob: async () => new Blob(['%PDF-1.4\n%%EOF'], { type: 'application/pdf' }),
      }),
    };
    sandboxWindow.window = sandboxWindow;

    const sandboxDoc: any = {
      body: bodyEl,
      createElement: (tag: string) => makeEl(tag),
      getElementById: (id: string) => createdEls[id] || null,
    };
    sandboxWindow.document = sandboxDoc;

    vm.runInNewContext(jsCode, {
      window: sandboxWindow,
      document: sandboxDoc,
      fetch: sandboxWindow.fetch,
      URL: sandboxWindow.URL,
      Map,
      Set,
    });

    const pm = sandboxWindow.OmiHubPrintManager;
    assert.ok(pm);
    assert.equal(pm.hasOrderPrinted(sandboxWindow.__OMIHUB_LIVE_STATE__.orders[0]), false);

    await pm.executeBatchPrint(['ORD-FE-1'], { isReprint: false });
    assert.equal(renderCalls, 1);
    assert.equal(capturedWatermark, 'Quay video khi mo - Hotline: 0387976660');
    assert.equal(pm.hasOrderPrinted(sandboxWindow.__OMIHUB_LIVE_STATE__.orders[0]), true);
    assert.equal(pm.getOrderPrintCount(sandboxWindow.__OMIHUB_LIVE_STATE__.orders[0]), 1);
    assert.ok(createdEls['modal-a6-pdf-viewer'], 'PDF viewer modal must be mounted');
    assert.ok(toastMessages.some((m) => m.includes('IN-261204-0001')));

    await pm.openPrintHistoryWorkspace();
    assert.equal(pm.isPrintHistoryOpen(), true);
    assert.notEqual(periodToolbar.style.display, 'none', '#order-period-toolbar must remain visible');
    assert.equal(otherPanel.style.display, 'none');
    assert.ok(createdEls['shv-print-history-workspace']?.innerHTML.includes('IN-261204-0001'));

    // Also verify Slice 2 CSS polish, Slice 3 CSS classes, and XSS/R30 cleanup
    const deskCss = fs.readFileSync(path.resolve(import.meta.dirname, '../../apps/fe/css/orders/order-fulfillment.css'), 'utf8');
    const mobCss = fs.readFileSync(path.resolve(import.meta.dirname, '../../apps/fe/css/r35-erp-mobile.css'), 'utf8');
    const fulfillJs = fs.readFileSync(path.resolve(import.meta.dirname, '../../apps/fe/js/orders/order-fulfillment.js'), 'utf8');
    assert.ok(deskCss.includes('.shv-ret-desk-card') && deskCss.includes('overflow-x: auto'));
    assert.ok(mobCss.includes('.shv-ret-workspace .shv-ret-type-tabs'));
    assert.ok(!fulfillJs.includes('OUT_OF_SCOPE_NOT_ACCEPTED'), 'Stale R30 banner text must be removed');
    assert.ok(!fulfillJs.includes('previewOrderLabel(\''), 'Inline onclick XSS with previewOrderLabel must not exist');
  });

  it('TC-M5S3-04: isolates order_items by order_id, rejects ambiguous order_sn, scopes multi-shop print jobs, and blocks default_shop R2 bypass', async () => {
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const db = createD1(sqlite);
    const { bucket } = createR2();
    const now = Date.now();

    // 1. Direct mock-DB proof that duplicate order_sn rows without shopId fail closed with AMBIGUOUS_ORDER_SN
    const svc = new ShippingLabelService();
    const dupDb = {
      prepare(sql: string) {
        const stmt = {
          bind() {
            return stmt;
          },
          async all() {
            if (sql.includes('FROM orders WHERE')) {
              return {
                results: [
                  { id: 'ord_a', shop_id: 'shop_a', channel: 'tiktok', order_sn: 'SHARED-SN', tracking_number: 'MVD-A' },
                  { id: 'ord_b', shop_id: 'shop_b', channel: 'tiktok', order_sn: 'SHARED-SN', tracking_number: 'MVD-B' },
                ],
              };
            }
            return { results: [] };
          },
        };
        return stmt;
      },
    } as any;
    const ambigBatch = await svc.printOrdersBatch(dupDb, bucket, {
      orderSns: ['SHARED-SN'],
      operatorId: 'st_admin',
    });
    assert.equal(ambigBatch.results[0].ok, false);
    assert.ok(String(ambigBatch.results[0].error).includes('AMBIGUOUS_ORDER_SN'));

    sqlite.exec(`
      INSERT INTO tenants (id, name, created_at) VALUES ('inhouse_default', 'Shop Huy Van', ${now});
      INSERT INTO users (id, tenant_id, email, password_hash, full_name, role, allowed_shop_ids_json, status, created_at, updated_at)
      VALUES
        ('st_admin', 'inhouse_default', 'admin@shophuyvan.vn', 'hash', 'Admin', 'ADMIN', '["*"]', 'ACTIVE', ${now}, ${now}),
        ('st_a', 'inhouse_default', 'a@shophuyvan.vn', 'hash', 'Staff A', 'OPERATOR', '["shop_a"]', 'ACTIVE', ${now}, ${now});

      INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, app_category, environment, created_at, updated_at)
      VALUES
        ('sa', 'tiktok', 'shop_a', 'Shop A', 'ACTIVE', 'inhouse', 'live', ${now}, ${now}),
        ('sb', 'tiktok', 'shop_b', 'Shop B', 'ACTIVE', 'inhouse', 'live', ${now}, ${now});

      INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, payment_status, tracking_number, shipping_carrier, created_at, updated_at)
      VALUES
        ('ord_a', 'shop_a', 'SHARED-SN', 'tiktok', 'READY_TO_SHIP', 'CHO_IN_DON', 100000, 'VND', 'COD', 'MVD-SHOP-A', 'GHN', ${now}, ${now}),
        ('ord_b_only', 'shop_b', 'ONLY-B-SN', 'tiktok', 'READY_TO_SHIP', 'CHO_IN_DON', 250000, 'VND', 'COD', 'MVD-ONLY-B', 'GHTK', ${now}, ${now});

      INSERT INTO order_items (id, order_id, order_sn, sku, item_name, quantity, price, created_at)
      VALUES
        ('ita', 'ord_a', 'SHARED-SN', 'SKU-ONLY-A', 'Item of Shop A', 1, 100000, ${now}),
        ('itb', 'ord_b_only', 'SHARED-SN', 'SKU-SECRET-B', 'Wrongly tagged order_sn item', 1, 200000, ${now});
    `);

    const env = {
      ENVIRONMENT: 'test',
      DB: db as any,
      BUCKET: bucket as any,
      REPORTS_BUCKET: bucket as any,
      OMIHUB_MASTER_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      OMIHUB_JWT_SECRET: 'r39-m5s3-rbac-jwt-secret-min-32c!',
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
    const staffAToken = await authSvc.issueJwt(
      {
        id: 'st_a',
        tenantId: 'inhouse_default',
        email: 'a@shophuyvan.vn',
        fullName: 'Staff A',
        role: 'OPERATOR',
        allowedShopIds: ['shop_a'],
        status: 'ACTIVE',
        createdAt: now,
      },
      { tv: 1, sv: 1 }
    );

    // 2. Scoped SHARED-SN with shop_a renders ONLY SKU-ONLY-A (items queried by order_id, never order_sn)
    const scopedRes = await workerApp.fetch(
      new Request('http://localhost/api/v1/orders/print-labels', {
        method: 'POST',
        headers: { authorization: `Bearer ${staffAToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ orderSns: ['SHARED-SN'], shopId: 'shop_a' }),
      }),
      env
    );
    assert.equal(scopedRes.status, 200);
    const scopedPdfRes = await workerApp.fetch(
      new Request('http://localhost/api/v1/orders/SHARED-SN/label?shop_id=shop_a', {
        headers: { authorization: `Bearer ${staffAToken}` },
      }),
      env
    );
    const scopedPdfText = new TextDecoder().decode(new Uint8Array(await scopedPdfRes.arrayBuffer()));
    assert.ok(scopedPdfText.includes('SKU-ONLY-A'));
    assert.ok(!scopedPdfText.includes('SKU-SECRET-B'), 'Other order item with colliding order_sn must never leak');

    // 3. Multi-shop print job must strip shop_b entries for Staff A
    await workerApp.fetch(
      new Request('http://localhost/api/v1/orders/print-labels', {
        method: 'POST',
        headers: { authorization: `Bearer ${adminToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ orderSns: ['ONLY-B-SN'], shopId: 'shop_b' }),
      }),
      env
    );
    sqlite.exec(`
      INSERT INTO label_print_jobs (id, job_code, shop_id, channel, status, total_orders, success_count, failed_count, order_sns_json, operator_id, created_at)
      VALUES (
        'pj_mixed', 'IN-MIXED-01', 'all', 'tiktok', 'COMPLETED', 2, 2, 0,
        '[{"orderSn":"SHARED-SN","shopId":"shop_a","channel":"tiktok","trackingNumber":"MVD-SHOP-A","ok":true},{"orderSn":"ONLY-B-SN","shopId":"shop_b","channel":"tiktok","trackingNumber":"MVD-ONLY-B","ok":true}]',
        'st_admin', ${now + 5000}
      );
    `);

    const jobsForStaffA = await workerApp.fetch(
      new Request('http://localhost/api/v1/orders/print-jobs', {
        headers: { authorization: `Bearer ${staffAToken}` },
      }),
      env
    );
    const jobsJson: any = await jobsForStaffA.json();
    const mixedForA = jobsJson.data.jobs.find((j: any) => j.job_code === 'IN-MIXED-01');
    assert.ok(mixedForA);
    assert.equal(mixedForA.orders.length, 1);
    assert.equal(mixedForA.orders[0].shopId, 'shop_a');
    assert.ok(!jobsJson.data.jobs.some((j: any) => j.orders.some((o: any) => o.shopId === 'shop_b')));

    // 4. Legacy R2 fallback blocks default_shop read by restricted staff
    await bucket.put('labels/default_shop/ORPHAN-R2.pdf', new TextEncoder().encode('%PDF-1.4\n%%EOF'));
    const fallbackBlocked = await workerApp.fetch(
      new Request('http://localhost/api/v1/orders/ORPHAN-R2/label', {
        headers: { authorization: `Bearer ${staffAToken}` },
      }),
      env
    );
    assert.equal(fallbackBlocked.status, 403);
  });

  it('TC-M5S3-05: uses OMIHUB_MASTER_ENCRYPTION_KEY in index.ts and invokes ShopeeConnector live download with MARKETPLACE_PDF', async () => {
    const indexSrc =
      fs.readFileSync(path.resolve(import.meta.dirname, '../../services/app/src/index.ts'), 'utf8') +
      '\n' +
      fs.readFileSync(path.resolve(import.meta.dirname, '../../services/app/src/modules/orders/orders.routes.ts'), 'utf8');
    assert.ok(!indexSrc.includes('validatedEnv.MASTER_ENCRYPTION_KEY'), 'index.ts must not reference undefined MASTER_ENCRYPTION_KEY');
    assert.ok(indexSrc.includes('masterEncryptionKey: validatedEnv.OMIHUB_MASTER_ENCRYPTION_KEY'));

    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const db = createD1(sqlite);
    const { bucket } = createR2();
    const now = Date.now();
    const masterKey = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

    const encPartnerKey = await encryptSecret('partner_secret_live', masterKey);
    const encAccessToken = await encryptSecret('live_access_tok', masterKey);
    const encRefreshToken = await encryptSecret('live_refresh_tok', masterKey);
    const futureExp = now + 4 * 3600 * 1000;

    sqlite.prepare(`
      INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, partner_id, partner_key, access_token, refresh_token, token_expire_at, app_category, environment, created_at, updated_at)
      VALUES (?, 'shopee', '166563639', 'chihuy2309', 'ACTIVE', '100999', ?, ?, ?, ?, 'inhouse', 'live', ?, ?);
    `).run('s_shp', encPartnerKey, encAccessToken, encRefreshToken, futureExp, now, now);

    sqlite.exec(`
      INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, payment_status, tracking_number, shipping_carrier, package_number, created_at, updated_at)
      VALUES ('ord_shp1', '166563639', '261204LIVE01', 'shopee', 'READY_TO_SHIP', 'CHO_IN_DON', 190000, 'VND', 'COD', 'SPXVN888111', 'SPX Express', 'OFG888111', ${now}, ${now});
    `);

    const mockShopeePdf = new TextEncoder().encode('%PDF-1.4\n%OFFICIAL-SHOPEE-LABEL\n%%EOF\n');
    let connectorCalled = false;
    const registry = new ConnectorRegistry();
    const shopeeMock = new ShopeeConnector((async (url: string) => {
      if (url.includes('download_shipping_document')) {
        connectorCalled = true;
        return new Response(mockShopeePdf, { status: 200, headers: { 'content-type': 'application/pdf' } });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch);
    registry.register(shopeeMock);

    const svc = new ShippingLabelService();
    const batchOut = await svc.printOrdersBatch(db, bucket, {
      orderSns: ['261204LIVE01'],
      shopId: '166563639',
      registry,
      masterEncryptionKey: masterKey,
      operatorId: 'op_live',
    });

    assert.equal(connectorCalled, true, 'ShopeeConnector.downloadShippingLabelPdf must be invoked when master key exists');
    assert.equal(batchOut.ok, true);
    assert.equal(batchOut.results[0].source, 'MARKETPLACE_PDF');
  });

  it('TC-T3-01: encodes genuine ISO/IEC 15417 Code128 Start/Data/Checksum/Stop geometry in thermal A6 PDF', () => {
    const symsAlphaNum = encodeCode128Symbols('SPXVN888111');
    assert.equal(symsAlphaNum[0], 104, 'Alphanumeric tracking must start with Code128 Start-B (104)');
    assert.equal(symsAlphaNum[symsAlphaNum.length - 1], 106, 'Code128 must end with Stop symbol (106)');
    let expectedCheck = symsAlphaNum[0];
    for (let i = 1; i < symsAlphaNum.length - 2; i++) expectedCheck += symsAlphaNum[i] * i;
    assert.equal(symsAlphaNum[symsAlphaNum.length - 2], expectedCheck % 103, 'Check digit must satisfy mod 103');

    const symsNumeric = encodeCode128Symbols('851234567890');
    assert.equal(symsNumeric[0], 105, 'Numeric tracking must start with Code128 Start-C (105)');
    assert.equal(symsNumeric[symsNumeric.length - 1], 106);

    const rectCmds = buildBarcodeRectCommands('JT5875751031026', 18, 336, 247, 36);
    const rects = rectCmds.split('\n').filter(Boolean);
    assert.ok(rects.length >= 25 && rects.every((r) => /^\d+\.\d{2} 336\.0 \d+\.\d{2} 36\.0 re f$/.test(r)));

    const svc = new ShippingLabelService();
    const pdfBytes = svc.generateOrderThermalA6PdfBytes({
      orderSn: '587575103102682211',
      trackingNumber: 'JT5875751031026',
      carrier: 'J&T Express',
      channel: 'tiktok',
      totalAmount: 45000,
    });
    const pdfText = Buffer.from(pdfBytes).toString('latin1');
    assert.ok(isValidPdfBytes(pdfBytes));
    assert.ok(pdfText.includes('MVD: JT5875751031026'));
  });

  it('TC-T3-02: fetches official TikTok PDF via authorized session, blocks untrusted CDN, persists to R2 via /labels-batch & protects from forceRefresh overwrite', async () => {
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const db = createD1(sqlite);
    const { bucket } = createR2();
    const now = Date.now();
    const shopId = '7494533412491856679';
    const collectorSecret = 'collector_secret_tiktok_t3_verify_min32chars_123456';
    const officialPdf = new TextEncoder().encode('%PDF-1.4\n%OFFICIAL-TIKTOK-SELLER-CENTER\n%%EOF\n');

    sqlite.exec(`
      INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, created_at, updated_at)
      VALUES ('s_tt', 'tiktok', '${shopId}', 'Shop Huy Van', 'ACTIVE', ${now}, ${now});
      INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, payment_status, tracking_number, shipping_carrier, created_at, updated_at)
      VALUES
        ('ord_tt_1', '${shopId}', '587575103102682211', 'tiktok', 'PROCESSED', 'CHO_IN_DON', 45000, 'VND', 'COD', 'JT5875751031026', 'J&T Express', ${now}, ${now}),
        ('ord_tt_2', '${shopId}', '587554091918919023', 'tiktok', 'SHIPPED', 'DANG_GIAO', 190000, 'VND', 'COD', 'BEST12345678', 'BEST Express', ${now}, ${now}),
        ('ord_tt_3', '${shopId}', '587599999999999999', 'tiktok', 'PROCESSED', 'CHO_IN_DON', 99000, 'VND', 'COD', 'JT99999999', 'J&T Express', ${now}, ${now});
    `);

    const labelRead = await fetchShippingLabelsViaAuthorizedSession(
      async ({ path: reqPath, body }: any) => {
        const cleanPath = String(reqPath || '').split('?')[0];
        if (cleanPath === '/api/v1/seller/workbench/get_all_sellers') {
          return {
            status: 200,
            origin: 'https://seller-vn.tiktok.com',
            path: reqPath,
            data: { code: 0, data: { sellers_data: { g: { global_seller: { seller_map: [{ seller_id: shopId, region: 'VN', shop_name: 'Shop Huy Van', is_visible: true }] } } } } },
          };
        }
        if (cleanPath === '/api/fulfillment/order/get') {
          return {
            status: 200,
            origin: 'https://seller-vn.tiktok.com',
            path: reqPath,
            data: {
              code: 0,
              data: {
                main_orders: [
                  { main_order_id: '587575103102682211', order_status_module: [{ main_order_status: 101, main_sub_order_status: 2 }], fulfillment_module: [{ fulfill_unit_id: 'fu_101' }] },
                  { main_order_id: '587554091918919023', order_status_module: [{ main_order_status: 102, main_sub_order_status: 305 }], fulfillment_module: [{ fulfill_unit_id: 'fu_102' }] },
                  { main_order_id: '587599999999999999', order_status_module: [{ main_order_status: 101, main_sub_order_status: 2 }], fulfillment_module: [{ fulfill_unit_id: 'fu_evil' }] },
                ],
              },
            },
          };
        }
        if (cleanPath === '/api/fulfillment/package_view/unit/print') {
          const parsedBody = JSON.parse(String(body || '{}'));
          const unitId = parsedBody?.pv_unit_id_list?.[0];
          if (unitId === 'fu_101') {
            return { status: 200, origin: 'https://seller-vn.tiktok.com', path: reqPath, data: { code: 0, data: { doc_url: 'https://lf16-cdn-tos.tiktokcdn-us.com/label-101.pdf' } } };
          }
          if (unitId === 'fu_evil') {
            return { status: 200, origin: 'https://seller-vn.tiktok.com', path: reqPath, data: { code: 0, data: { doc_url: 'https://evil.example.com/steal.pdf' } } };
          }
          return {
            status: 200,
            origin: 'https://seller-vn.tiktok.com',
            path: reqPath,
            data: { code: 0, data: { doc_url: '', failed_reason: [{ status_code: 21042102, status_msg_text: 'Đơn hàng đã được vận chuyển.' }] } },
          };
        }
        return { status: 404, origin: 'https://seller-vn.tiktok.com', path: reqPath, data: {} };
      },
      {
        shopId,
        orderIds: ['587575103102682211', '587554091918919023', '587599999999999999'],
        delayMs: 0,
        binaryFetcher: (async () => new Response(officialPdf, { status: 200, headers: { 'content-type': 'application/pdf' } })) as typeof fetch,
      }
    );

    assert.equal(labelRead.results[0].ok, true);
    assert.equal(labelRead.results[1].ok, false);
    assert.equal(labelRead.results[1].errorCode, '21042102');
    assert.equal(labelRead.results[2].ok, false);
    assert.equal(labelRead.results[2].errorCode, 'UNTRUSTED_DOC_URL_ORIGIN');

    const env: any = {
      DB: db,
      BUCKET: bucket,
      OMIHUB_JWT_SECRET: 'jwt_secret_for_t3_unit_test_at_least_32chars_0001',
      OMIHUB_MASTER_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      TIKTOK_BRIDGE_SECRET: 'bridge_secret_distinct_32chars_value_aaaa_bbbb',
      TIKTOK_CATALOG_BRIDGE_SECRET: collectorSecret,
    };

    const tmpProfilesRoot = fs.mkdtempSync(path.join(process.env.TEMP || '/tmp', 'shv-t3-lbl-'));
    const launcher = createTikTokLocalLauncher({
      port: 0,
      profilesRoot: tmpProfilesRoot,
      noDefaultDpapi: true,
      catalogCollectorKey: collectorSecret,
      apiBaseUrl: 'https://omihub.test',
      readShippingLabelsBounded: async () => labelRead,
      catalogFetcher: async (url: string, init: any) => {
        const u = new URL(String(url));
        return workerApp.fetch(
          new Request(`https://omihub.test${u.pathname}${u.search}`, { method: init?.method || 'POST', headers: init?.headers, body: init?.body }),
          env
        );
      },
    });
    const { port } = await launcher.listen();
    try {
      const fetchRes = await fetch(`http://127.0.0.1:${port}/api/local/tiktok/fetch-labels`, {
        method: 'POST',
        headers: { Origin: 'https://shophuyvan-analytics.nghiemchihuy.workers.dev', 'Content-Type': 'application/json' },
        body: JSON.stringify({ shopId, orderSns: ['587575103102682211', '587554091918919023', '587599999999999999'] }),
      });
      assert.equal(fetchRes.status, 200);
      const fetchJson = (await fetchRes.json()) as any;
      assert.equal(fetchJson.data.fetchedCount, 1);
      assert.equal(fetchJson.data.cachedCount, 1);

      // forceRefresh: true MUST still preserve official TikTok PDF stored in R2
      const svc = new ShippingLabelService();
      const batch = await svc.printOrdersBatch(db, bucket, {
        orderSns: ['587575103102682211', '587554091918919023'],
        shopId,
        forceRefresh: true,
        operatorId: 'op_t3',
      });
      assert.equal(batch.ok, true);
      assert.equal(batch.results[0].orderSn, '587575103102682211');
      assert.equal(batch.results[0].source, 'R2_CACHE');
      assert.equal(batch.results[1].orderSn, '587554091918919023');
      assert.equal(batch.results[1].source, 'OMIHUB_THERMAL_A6');
      const r2Stored = await bucket.get(`labels/${shopId}/587575103102682211.pdf`);
      assert.ok(r2Stored);
      const storedText = Buffer.from(await new Response(r2Stored.body).arrayBuffer()).toString('latin1');
      assert.ok(storedText.includes('%OFFICIAL-TIKTOK-SELLER-CENTER'));
    } finally {
      await launcher.close();
      fs.rmSync(tmpProfilesRoot, { recursive: true, force: true });
    }
  });
});
