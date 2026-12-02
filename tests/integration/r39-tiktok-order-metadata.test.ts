import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { app } from '../../services/app/src/index.ts';
import { StaffAuthService } from '../../services/app/src/modules/auth/staff-auth.service.ts';
import {
  buildSellerCenterEndpointAttestation,
  mapSellerCenterPageToVerifiedCoreOrders,
  parseSellerCenterOrderPage,
} from '../../services/app/src/modules/channels/tiktok/tiktok-seller-private-readmodel.ts';
import { WebhookIngestionService } from '../../services/app/src/modules/channels/webhook-ingestion.service.ts';
import { OrderTrackingPaymentReconcilerService } from '../../services/app/src/modules/orders/order-tracking-payment-reconciler.service.ts';
import { invalidateOrdersSchemaCache } from '../../services/app/src/modules/orders/order-metadata.util.ts';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';

const MIGRATIONS_DIR = path.resolve(import.meta.dirname, '../../services/app/migrations');
const FE_FULFILLMENT_JS_PATH = path.resolve(import.meta.dirname, '../../apps/fe/js/orders/order-fulfillment.js');
const JWT_SECRET = 'r39-tt-meta-jwt-secret-min-32-ch!';
const MASTER_KEY = 'r39-tt-meta-master-key-min-32-ch!';
const TIKTOK_SHOP_A = '7494533412491856679';
const TIKTOK_SHOP_B = '7499999999999999991';
const SHOPEE_SHOP_1 = '178449745';

function buildSqlite(): DatabaseSync {
  const sqlite = new DatabaseSync(':memory:');
  for (const file of readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()) {
    sqlite.exec(readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'));
  }
  return sqlite;
}

function createEnv(sqlite: DatabaseSync, bucket: R2Bucket) {
  return {
    DB: createD1(sqlite),
    BUCKET: bucket,
    EVIDENCE_BUCKET: bucket,
    ENVIRONMENT: 'production' as const,
    OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
    OMIHUB_JWT_SECRET: JWT_SECRET,
    OMIHUB_ENFORCE_AUTH: 'true',
    OMIHUB_DEFAULT_ORDERS_SCOPE: 'all',
  };
}

async function issueAdminToken(): Promise<string> {
  const auth = new StaffAuthService(JWT_SECRET);
  return auth.issueJwt({
    id: 'staff_owner_r39_meta',
    email: 'owner.meta@shophuyvan.test',
    fullName: 'R39 Owner Admin',
    role: 'ADMIN',
    allowedShopIds: ['*'],
    status: 'ACTIVE',
    createdAt: Date.now(),
  });
}

function makeSellerOrder(opts: {
  orderId: string;
  createTimeSec: number;
  updateTimeSec: number;
  statusTuple?: [number, number, number];
  trackingNo?: string | null;
  carrierName?: string | null;
  payMethod?: string;
  items: Array<{
    skuId: string;
    sellerSku: string;
    productName: string;
    qty: number;
    unitPrice: number;
    thumbUrls?: string[];
    fullUrls?: string[];
  }>;
}) {
  const statusTuple = opts.statusTuple ?? [102, 305, 121];
  const deliveryEntry: Record<string, unknown> = {
    package_sub_status: 15000,
    ...(opts.trackingNo ? { last_tracking_no: opts.trackingNo } : {}),
    ...(opts.carrierName !== undefined && opts.carrierName !== null
      ? { shipment_provider_info: { name: opts.carrierName } }
      : {}),
  };

  return {
    main_order_id: opts.orderId,
    trade_order_module: {
      create_time: String(opts.createTimeSec),
      update_time: String(opts.updateTimeSec),
      pay_method: opts.payMethod ?? 'Thanh toán khi giao hàng',
      payment_time: '0',
    },
    order_status_module: [
      {
        order_line_id: `LINE_${opts.orderId}`,
        main_order_status: statusTuple[0],
        main_sub_order_status: statusTuple[1],
        sku_display_status: statusTuple[2],
      },
    ],
    fulfillment_module: [{ fulfill_unit_id: `FU_${opts.orderId}`, fulfillment_status_v2: 15000 }],
    delivery_module: [deliveryEntry],
    fulfill_unit_id_mapper: [{ fulfill_unit_id: `FU_${opts.orderId}`, package_id: `579${opts.orderId.slice(-6)}` }],
    sku_module: opts.items.map((it) => ({
      sku_id: it.skuId,
      product_id: `PROD_${it.skuId}`,
      seller_sku_name: it.sellerSku,
      product_name: it.productName,
      sku_name: 'Default',
      quantity: it.qty,
      sku_unit_price: { price_val: String(it.unitPrice), currency: 'VND' },
      sku_total_price: { price_val: String(it.unitPrice * it.qty), currency: 'VND' },
      ...(it.thumbUrls || it.fullUrls
        ? {
            product_image: {
              ...(it.thumbUrls ? { thumb_url_list: it.thumbUrls } : {}),
              ...(it.fullUrls ? { url_list: it.fullUrls } : {}),
            },
          }
        : {}),
    })),
  };
}

function wrapSellerPagePayload(orders: unknown[]) {
  return {
    code: 0,
    data: {
      offset: 0,
      count: orders.length,
      total_count: orders.length,
      main_orders: orders,
      next_cursor_token: null,
      has_more: false,
    },
  };
}

describe('R39 TikTok Order Metadata (Carrier & Thumbnail) Integration Suite', () => {
  it('TC-R39-META-01: repairs carrier & image_url on identical update_time, deduplicates repeat syncs, rejects stale writes, preserves non-empty metadata, and maintains stock/amount/timestamp invariants', async () => {
    invalidateOrdersSchemaCache();
    const sqlite = buildSqlite();
    const r2 = createR2();
    const env = createEnv(sqlite, r2.bucket);
    const adminToken = await issueAdminToken();
    const now = Date.now();
    const tCreate = 1795400000;
    const tUpdate1 = 1795400600;
    const tUpdateOlder = 1795400300;
    const tUpdateNewer = 1795401200;

    sqlite.exec(`
      INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, created_at, updated_at)
      VALUES
        ('shop_tt_${TIKTOK_SHOP_A}', 'tiktok', '${TIKTOK_SHOP_A}', 'Huy Van TikTok Official', 'ACTIVE', ${now}, ${now}),
        ('shop_shopee_${SHOPEE_SHOP_1}', 'shopee', '${SHOPEE_SHOP_1}', 'Huy Van Shopee Main', 'ACTIVE', ${now}, ${now});
      INSERT INTO inventory (id, sku, product_name, stock_quantity, reserved_quantity, updated_at)
      VALUES ('inv_sku_tt_01', 'SKU-TT-01', 'Den Pin TikTok', 50, 0, ${now});
    `);

    const identity = {
      sellerId: TIKTOK_SHOP_A,
      region: 'VN',
      shopName: 'Huy Van TikTok Official',
      isVisible: true,
    };

    const call = (p: string, method = 'GET', body?: unknown) =>
      app.fetch(
        new Request(`https://omihub.test${p}`, {
          method,
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${adminToken}`,
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        }),
        env as any,
      );

    // 1. Initial sync WITHOUT carrier & WITHOUT product_image
    const rawInitialPage = wrapSellerPagePayload([
      makeSellerOrder({
        orderId: 'TT-META-REPAIR-01',
        createTimeSec: tCreate,
        updateTimeSec: tUpdate1,
        trackingNo: '860412345678',
        carrierName: null,
        items: [
          {
            skuId: 'SKU_ID_1',
            sellerSku: 'SKU-TT-01',
            productName: 'Den Pin Sieu Sang',
            qty: 1,
            unitPrice: 199000,
          },
        ],
      }),
      makeSellerOrder({
        orderId: 'TT-META-KEEP-02',
        createTimeSec: tCreate,
        updateTimeSec: tUpdate1,
        trackingNo: 'AHA11223344',
        carrierName: 'Ahamove',
        items: [
          {
            skuId: 'SKU_ID_KEEP',
            sellerSku: 'SKU-TT-EMPTY-KEEP',
            productName: 'Binh Giu Nhiet',
            qty: 1,
            unitPrice: 129000,
            thumbUrls: ['https://p16-oec-sg.ibyteimg.com/empty-keep.webp'],
          },
        ],
      }),
    ]);
    const pageInitial = parseSellerCenterOrderPage(rawInitialPage, TIKTOK_SHOP_A, [TIKTOK_SHOP_A]);

    const attestRes = await call('/api/v1/channels/tiktok/bridge/attest-seller-center', 'POST', {
      shopId: TIKTOK_SHOP_A,
      attestation: buildSellerCenterEndpointAttestation({
        identity,
        page: pageInitial,
        verifiedAtEpochMs: Date.now(),
        nonce: 'meta_attest_000001_abcdef',
      }),
    });
    assert.equal(attestRes.status, 200);

    const syncRes1 = await call('/api/v1/channels/tiktok/bridge/sync-seller-center-orders', 'POST', {
      shopId: TIKTOK_SHOP_A,
      attestation: buildSellerCenterEndpointAttestation({
        identity,
        page: pageInitial,
        verifiedAtEpochMs: Date.now(),
        nonce: 'meta_sync_initial_000002',
      }),
      page: pageInitial,
    });
    assert.equal(syncRes1.status, 200);
    const syncJson1 = (await syncRes1.json()) as any;
    assert.equal(syncJson1.data.d1Ingested, 2);

    const orderBefore = sqlite
      .prepare('SELECT id, status, tracking_number, shipping_carrier, total_amount, created_at, payment_method, payment_status FROM orders WHERE order_sn = ?')
      .get('TT-META-REPAIR-01') as any;
    const itemBefore = sqlite
      .prepare('SELECT image_url, created_at FROM order_items WHERE order_id = ?')
      .get(orderBefore.id) as any;
    assert.equal(orderBefore.shipping_carrier, null);
    assert.equal(itemBefore.image_url, null);

    // 2. Re-sync EXACT SAME update_time = tUpdate1 WITH carrier & thumbnail
    const rawEnrichedPage = wrapSellerPagePayload([
      makeSellerOrder({
        orderId: 'TT-META-REPAIR-01',
        createTimeSec: tCreate,
        updateTimeSec: tUpdate1,
        trackingNo: '860412345678',
        carrierName: '  J&T   Express  ',
        items: [
          {
            skuId: 'SKU_ID_1',
            sellerSku: 'SKU-TT-01',
            productName: 'Den Pin Sieu Sang',
            qty: 1,
            unitPrice: 199000,
            thumbUrls: ['https://p16-oec-sg.ibyteimg.com/thumb-tt-01.webp'],
          },
        ],
      }),
    ]);
    const pageEnriched = parseSellerCenterOrderPage(rawEnrichedPage, TIKTOK_SHOP_A, [TIKTOK_SHOP_A]);

    const syncRes2 = await call('/api/v1/channels/tiktok/bridge/sync-seller-center-orders', 'POST', {
      shopId: TIKTOK_SHOP_A,
      attestation: buildSellerCenterEndpointAttestation({
        identity,
        page: pageEnriched,
        verifiedAtEpochMs: Date.now(),
        nonce: 'meta_sync_same_ts_000003',
      }),
      page: pageEnriched,
    });
    assert.equal(syncRes2.status, 200);
    const syncJson2 = (await syncRes2.json()) as any;
    assert.equal(syncJson2.data.d1Ingested, 1, 'same update_time must allow metadata enrichment when carrier or item images were missing');
    assert.equal(syncJson2.data.d1Duplicate, 0);

    const orderAfterRepair = sqlite
      .prepare('SELECT id, status, tracking_number, shipping_carrier, total_amount, created_at, payment_method, payment_status FROM orders WHERE order_sn = ?')
      .get('TT-META-REPAIR-01') as any;
    const itemAfterRepair = sqlite
      .prepare('SELECT image_url, created_at FROM order_items WHERE order_id = ?')
      .get(orderAfterRepair.id) as any;
    const cursorAfterRepair = sqlite
      .prepare('SELECT event_version FROM order_event_cursors WHERE order_sn = ?')
      .get('TT-META-REPAIR-01') as any;
    const invAfterRepair = sqlite
      .prepare('SELECT stock_quantity, reserved_quantity FROM inventory WHERE sku = ?')
      .get('SKU-TT-01') as any;

    assert.equal(orderAfterRepair.shipping_carrier, 'J&T Express');
    assert.equal(itemAfterRepair.image_url, 'https://p16-oec-sg.ibyteimg.com/thumb-tt-01.webp');
    assert.equal(itemAfterRepair.created_at, itemBefore.created_at);
    // Invariants untouched
    assert.equal(orderAfterRepair.status, orderBefore.status);
    assert.equal(orderAfterRepair.tracking_number, '860412345678');
    assert.equal(orderAfterRepair.total_amount, 199000);
    assert.equal(orderAfterRepair.created_at, orderBefore.created_at);
    assert.equal(orderAfterRepair.payment_method, orderBefore.payment_method);
    assert.equal(orderAfterRepair.payment_status, orderBefore.payment_status);
    assert.equal(invAfterRepair.stock_quantity, 50);
    assert.equal(invAfterRepair.reserved_quantity, 0);

    // 3. Immediate identical repeat -> ACK_DUPLICATE with 0 D1 writes
    const syncRes3 = await call('/api/v1/channels/tiktok/bridge/sync-seller-center-orders', 'POST', {
      shopId: TIKTOK_SHOP_A,
      attestation: buildSellerCenterEndpointAttestation({
        identity,
        page: pageEnriched,
        verifiedAtEpochMs: Date.now(),
        nonce: 'meta_sync_idempotent_000004',
      }),
      page: pageEnriched,
    });
    assert.equal(syncRes3.status, 200);
    const syncJson3 = (await syncRes3.json()) as any;
    assert.equal(syncJson3.data.d1Ingested, 0);
    assert.equal(syncJson3.data.d1Duplicate, 1);
    const cursorAfterDup = sqlite
      .prepare('SELECT event_version FROM order_event_cursors WHERE order_sn = ?')
      .get('TT-META-REPAIR-01') as any;
    assert.equal(cursorAfterDup.event_version, cursorAfterRepair.event_version);

    // 4. Stale timestamp tUpdateOlder < tUpdate1 must be skipped and cannot overwrite carrier/image
    const rawStalePage = wrapSellerPagePayload([
      makeSellerOrder({
        orderId: 'TT-META-REPAIR-01',
        createTimeSec: tCreate,
        updateTimeSec: tUpdateOlder,
        trackingNo: '860412345678',
        carrierName: 'BEST Express',
        items: [
          {
            skuId: 'SKU_ID_1',
            sellerSku: 'SKU-TT-01',
            productName: 'Den Pin Sieu Sang',
            qty: 1,
            unitPrice: 199000,
            thumbUrls: ['https://p16-oec-sg.ibyteimg.com/stale-override.webp'],
          },
        ],
      }),
    ]);
    const pageStale = parseSellerCenterOrderPage(rawStalePage, TIKTOK_SHOP_A, [TIKTOK_SHOP_A]);
    const syncResStale = await call('/api/v1/channels/tiktok/bridge/sync-seller-center-orders', 'POST', {
      shopId: TIKTOK_SHOP_A,
      attestation: buildSellerCenterEndpointAttestation({
        identity,
        page: pageStale,
        verifiedAtEpochMs: Date.now(),
        nonce: 'meta_sync_stale_000005',
      }),
      page: pageStale,
    });
    assert.equal(syncResStale.status, 200);
    const syncJsonStale = (await syncResStale.json()) as any;
    assert.equal(syncJsonStale.data.d1Ingested, 0);
    const orderAfterStale = sqlite
      .prepare('SELECT shipping_carrier FROM orders WHERE order_sn = ?')
      .get('TT-META-REPAIR-01') as any;
    const itemAfterStale = sqlite
      .prepare('SELECT image_url FROM order_items WHERE order_sn = ?')
      .get('TT-META-REPAIR-01') as any;
    assert.equal(orderAfterStale.shipping_carrier, 'J&T Express');
    assert.equal(itemAfterStale.image_url, 'https://p16-oec-sg.ibyteimg.com/thumb-tt-01.webp');

    // 5. Newer timestamp with EMPTY carrier & EMPTY product_image must preserve stored carrier & image_url
    const rawNewerEmptyPage = wrapSellerPagePayload([
      makeSellerOrder({
        orderId: 'TT-META-KEEP-02',
        createTimeSec: tCreate,
        updateTimeSec: tUpdateNewer,
        statusTuple: [102, 310, 122],
        trackingNo: 'AHA11223344',
        carrierName: null,
        items: [
          {
            skuId: 'SKU_ID_KEEP',
            sellerSku: 'SKU-TT-EMPTY-KEEP-DIFFERENT',
            productName: 'Binh Giu Nhiet',
            qty: 1,
            unitPrice: 129000,
          },
        ],
      }),
    ]);
    const pageNewerEmpty = parseSellerCenterOrderPage(rawNewerEmptyPage, TIKTOK_SHOP_A, [TIKTOK_SHOP_A]);
    const syncResKeep = await call('/api/v1/channels/tiktok/bridge/sync-seller-center-orders', 'POST', {
      shopId: TIKTOK_SHOP_A,
      attestation: buildSellerCenterEndpointAttestation({
        identity,
        page: pageNewerEmpty,
        verifiedAtEpochMs: Date.now(),
        nonce: 'meta_sync_keep_000006',
      }),
      page: pageNewerEmpty,
    });
    assert.equal(syncResKeep.status, 200);
    const orderKept = sqlite
      .prepare('SELECT status, shipping_carrier FROM orders WHERE order_sn = ?')
      .get('TT-META-KEEP-02') as any;
    const itemKept = sqlite
      .prepare('SELECT image_url FROM order_items WHERE order_sn = ?')
      .get('TT-META-KEEP-02') as any;
    assert.equal(orderKept.status, 'DELIVERED');
    assert.equal(orderKept.shipping_carrier, 'Ahamove');
    assert.equal(itemKept.image_url, 'https://p16-oec-sg.ibyteimg.com/empty-keep.webp');

    // 6. GET /api/v1/orders and GET /api/v1/orders/:id readback return shipping_carrier & items[].image_url
    const listRes = await call('/api/v1/orders?channel=tiktok&limit=10');
    assert.equal(listRes.status, 200);
    const listJson = (await listRes.json()) as any;
    const apiOrder1 = listJson.data.find((o: any) => o.order_sn === 'TT-META-REPAIR-01');
    assert.ok(apiOrder1);
    assert.equal(apiOrder1.shipping_carrier, 'J&T Express');
    assert.equal(apiOrder1.items?.[0]?.image_url, 'https://p16-oec-sg.ibyteimg.com/thumb-tt-01.webp');

    const detailRes = await call('/api/v1/orders?channel=tiktok&search=TT-META-REPAIR-01');
    assert.equal(detailRes.status, 200);
    const detailJson = (await detailRes.json()) as any;
    const searchedOrder1 = detailJson.data.find((o: any) => o.order_sn === 'TT-META-REPAIR-01');
    assert.ok(searchedOrder1);
    assert.equal(searchedOrder1.shipping_carrier, 'J&T Express');
    assert.equal(searchedOrder1.items?.[0]?.image_url, 'https://p16-oec-sg.ibyteimg.com/thumb-tt-01.webp');
  });

  it('TC-R39-META-02: multi-item partial-image order writes partial image once and deduplicates repeat sync without infinite update churn', async () => {
    invalidateOrdersSchemaCache();
    const sqlite = buildSqlite();
    const r2 = createR2();
    const env = createEnv(sqlite, r2.bucket);
    const adminToken = await issueAdminToken();
    const now = Date.now();
    const tCreate = 1795410000;
    const tUpdate = 1795410600;

    sqlite.exec(`
      INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, created_at, updated_at)
      VALUES ('shop_tt_${TIKTOK_SHOP_A}', 'tiktok', '${TIKTOK_SHOP_A}', 'Huy Van TikTok Official', 'ACTIVE', ${now}, ${now});
    `);

    const identity = { sellerId: TIKTOK_SHOP_A, region: 'VN', shopName: 'Huy Van TikTok Official', isVisible: true };
    const call = (p: string, method = 'GET', body?: unknown) =>
      app.fetch(
        new Request(`https://omihub.test${p}`, {
          method,
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        }),
        env as any,
      );

    const rawPartialPage = wrapSellerPagePayload([
      makeSellerOrder({
        orderId: 'TT-MULTI-PARTIAL-01',
        createTimeSec: tCreate,
        updateTimeSec: tUpdate,
        trackingNo: '860455667788',
        carrierName: 'J&T Express',
        items: [
          {
            skuId: 'SKU_HAS',
            sellerSku: 'SKU-HAS-IMG',
            productName: 'San Pham Co Anh',
            qty: 1,
            unitPrice: 100000,
            thumbUrls: ['https://p16-oec-sg.ibyteimg.com/has-img.webp'],
          },
          {
            skuId: 'SKU_MISSING',
            sellerSku: 'SKU-GENUINE-NO-IMG',
            productName: 'San Pham Khong Anh',
            qty: 1,
            unitPrice: 50000,
          },
        ],
      }),
    ]);
    const pagePartial = parseSellerCenterOrderPage(rawPartialPage, TIKTOK_SHOP_A, [TIKTOK_SHOP_A]);

    assert.equal(
      (
        await call('/api/v1/channels/tiktok/bridge/attest-seller-center', 'POST', {
          shopId: TIKTOK_SHOP_A,
          attestation: buildSellerCenterEndpointAttestation({
            identity,
            page: pagePartial,
            verifiedAtEpochMs: Date.now(),
            nonce: 'partial_attest_000001',
          }),
        })
      ).status,
      200,
    );

    const firstRes = await call('/api/v1/channels/tiktok/bridge/sync-seller-center-orders', 'POST', {
      shopId: TIKTOK_SHOP_A,
      attestation: buildSellerCenterEndpointAttestation({
        identity,
        page: pagePartial,
        verifiedAtEpochMs: Date.now(),
        nonce: 'partial_sync_1_000002',
      }),
      page: pagePartial,
    });
    assert.equal(firstRes.status, 200);
    const firstJson = (await firstRes.json()) as any;
    assert.equal(firstJson.data.d1Ingested, 1);

    const itemsStored = sqlite
      .prepare('SELECT sku, image_url FROM order_items WHERE order_sn = ? ORDER BY sku ASC')
      .all('TT-MULTI-PARTIAL-01') as Array<{ sku: string; image_url: string | null }>;
    assert.equal(itemsStored.length, 2);
    assert.deepEqual(
      itemsStored.map((r) => ({ sku: r.sku, image_url: r.image_url })),
      [
        { sku: 'SKU-GENUINE-NO-IMG', image_url: null },
        { sku: 'SKU-HAS-IMG', image_url: 'https://p16-oec-sg.ibyteimg.com/has-img.webp' },
      ],
    );

    const cursor1 = sqlite
      .prepare('SELECT event_version FROM order_event_cursors WHERE order_sn = ?')
      .get('TT-MULTI-PARTIAL-01') as { event_version: number };

    // Second identical sync must see existingPresentImages == 1 == incomingItemImagesCount -> ACK_DUPLICATE!
    const repeatRes = await call('/api/v1/channels/tiktok/bridge/sync-seller-center-orders', 'POST', {
      shopId: TIKTOK_SHOP_A,
      attestation: buildSellerCenterEndpointAttestation({
        identity,
        page: pagePartial,
        verifiedAtEpochMs: Date.now(),
        nonce: 'partial_sync_2_000003',
      }),
      page: pagePartial,
    });
    assert.equal(repeatRes.status, 200);
    const repeatJson = (await repeatRes.json()) as any;
    assert.equal(repeatJson.data.d1Ingested, 0);
    assert.equal(repeatJson.data.d1Duplicate, 1);

    const cursor2 = sqlite
      .prepare('SELECT event_version FROM order_event_cursors WHERE order_sn = ?')
      .get('TT-MULTI-PARTIAL-01') as { event_version: number };
    assert.equal(cursor2.event_version, cursor1.event_version);
  });

  it('TC-R39-META-03: same-shop SKU image fallback stays strictly scoped within (shop_id, channel) and never leaks cross-shop or cross-channel', async () => {
    invalidateOrdersSchemaCache();
    const sqlite = buildSqlite();
    const r2 = createR2();
    const db = createD1(sqlite);
    const ingestion = new WebhookIngestionService();
    const now = Date.now();

    sqlite.exec(`
      INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, created_at, updated_at)
      VALUES
        ('shop_tt_a', 'tiktok', '${TIKTOK_SHOP_A}', 'TikTok Shop A', 'ACTIVE', ${now}, ${now}),
        ('shop_tt_b', 'tiktok', '${TIKTOK_SHOP_B}', 'TikTok Shop B', 'ACTIVE', ${now}, ${now}),
        ('shop_shp_1', 'shopee', '${SHOPEE_SHOP_1}', 'Shopee Shop 1', 'ACTIVE', ${now}, ${now});
    `);

    const seedRes = await ingestion.ingestOrderWebhook(
      r2.bucket,
      db,
      JSON.stringify({ source: 'seed' }),
      {
        channel: 'tiktok',
        shopId: TIKTOK_SHOP_A,
        orderSn: 'TT-SEED-IMG-01',
        status: 'SHIPPED',
        totalAmount: 150000,
        currency: 'VND',
        shippingCarrier: 'J&T Express',
        trackingNumber: '860400001111',
        providerCreatedAt: 1795420000000,
        providerEventTimestamp: 1795420100000,
        items: [
          {
            sku: 'SHARED-SKU-01',
            itemName: 'San Pham Dung Chung',
            quantity: 1,
            price: 150000,
            imageUrl: 'https://p16-oec-sg.ibyteimg.com/shop-a-canonical.webp',
          },
        ],
      },
    );
    assert.equal(seedRes.action, 'APPLY_NEW');

    // Same shop + same channel -> fills missing image from shop's historical SKU
    const sameShopRes = await ingestion.ingestOrderWebhook(
      r2.bucket,
      db,
      JSON.stringify({ source: 'same-shop' }),
      {
        channel: 'tiktok',
        shopId: TIKTOK_SHOP_A,
        orderSn: 'TT-FALLBACK-SAME-SHOP',
        status: 'SHIPPED',
        totalAmount: 150000,
        currency: 'VND',
        shippingCarrier: 'J&T Express',
        trackingNumber: '860400002222',
        providerCreatedAt: 1795420200000,
        providerEventTimestamp: 1795420300000,
        items: [
          {
            sku: 'SHARED-SKU-01',
            itemName: 'San Pham Dung Chung',
            quantity: 1,
            price: 150000,
          },
        ],
      },
    );
    assert.equal(sameShopRes.action, 'APPLY_NEW');
    const sameShopItem = sqlite
      .prepare('SELECT image_url FROM order_items WHERE order_sn = ?')
      .get('TT-FALLBACK-SAME-SHOP') as { image_url: string | null };
    assert.equal(sameShopItem.image_url, 'https://p16-oec-sg.ibyteimg.com/shop-a-canonical.webp');

    // Different TikTok shop -> MUST NOT borrow Shop A's image
    await ingestion.ingestOrderWebhook(
      r2.bucket,
      db,
      JSON.stringify({ source: 'other-shop' }),
      {
        channel: 'tiktok',
        shopId: TIKTOK_SHOP_B,
        orderSn: 'TT-CROSS-SHOP-ISOLATED',
        status: 'SHIPPED',
        totalAmount: 150000,
        currency: 'VND',
        shippingCarrier: 'J&T Express',
        trackingNumber: '860400003333',
        providerCreatedAt: 1795420400000,
        providerEventTimestamp: 1795420500000,
        items: [
          {
            sku: 'SHARED-SKU-01',
            itemName: 'San Pham Dung Chung',
            quantity: 1,
            price: 150000,
          },
        ],
      },
    );
    const otherShopItem = sqlite
      .prepare('SELECT image_url FROM order_items WHERE order_sn = ?')
      .get('TT-CROSS-SHOP-ISOLATED') as { image_url: string | null };
    assert.equal(otherShopItem.image_url, null);

    // Different channel (Shopee) -> MUST NOT borrow TikTok Shop A's image
    await ingestion.ingestOrderWebhook(
      r2.bucket,
      db,
      JSON.stringify({ source: 'other-channel' }),
      {
        channel: 'shopee',
        shopId: SHOPEE_SHOP_1,
        orderSn: '261124CROSSCHAN',
        status: 'SHIPPED',
        totalAmount: 150000,
        currency: 'VND',
        shippingCarrier: 'SPX Express',
        trackingNumber: 'SPXVN00004444',
        providerCreatedAt: 1795420600000,
        providerEventTimestamp: 1795420700000,
        items: [
          {
            sku: 'SHARED-SKU-01',
            itemName: 'San Pham Dung Chung',
            quantity: 1,
            price: 150000,
          },
        ],
      },
    );
    const otherChannelItem = sqlite
      .prepare('SELECT image_url FROM order_items WHERE order_sn = ?')
      .get('261124CROSSCHAN') as { image_url: string | null };
    assert.equal(otherChannelItem.image_url, null);
  });

  it('TC-R39-META-04: OrderTrackingPaymentReconcilerService backfills missing shipping_carrier from verified Seller Center & R2 snapshots cleanly', async () => {
    invalidateOrdersSchemaCache();
    const sqlite = buildSqlite();
    const r2 = createR2();
    const env = createEnv(sqlite, r2.bucket);
    const adminToken = await issueAdminToken();
    const now = Date.now();
    const r2Key = 'webhooks/tiktok/TT-RECON-R2/snapshot.json';

    sqlite.exec(`
      INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, created_at, updated_at)
      VALUES ('shop_tt_${TIKTOK_SHOP_A}', 'tiktok', '${TIKTOK_SHOP_A}', 'Huy Van TikTok Official', 'ACTIVE', ${now}, ${now});
      INSERT INTO orders (
        id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency,
        tracking_number, shipping_carrier, r2_payload_key, created_at, updated_at
      ) VALUES (
        'ord_tt_recon_1', '${TIKTOK_SHOP_A}', 'TT-RECON-R2', 'tiktok', 'SHIPPED', 'CHO_DONG_GOI',
        215000, 'VND', 'BESTVN88776655', NULL, '${r2Key}', 1795430000000, ${now}
      );
    `);
    await r2.bucket.put(
      r2Key,
      JSON.stringify({
        orderSn: 'TT-RECON-R2',
        status: 'SHIPPED',
        trackingNumber: 'BESTVN88776655',
        shippingCarrier: 'BEST Express',
        paymentMethodRaw: 'Thanh toán khi giao hàng',
      }),
    );

    const rawPreviewPage = wrapSellerPagePayload([
      makeSellerOrder({
        orderId: 'TT-RECON-R2',
        createTimeSec: 1795430000,
        updateTimeSec: 1795430500,
        trackingNo: 'BESTVN88776655',
        carrierName: 'BEST Express',
        items: [{ skuId: 'S1', sellerSku: 'SKU-R', productName: 'May Khoan', qty: 1, unitPrice: 215000 }],
      }),
    ]);

    const dryRes = await app.fetch(
      new Request('https://omihub.test/api/v1/orders/reconcile-tracking-payment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          shopId: TIKTOK_SHOP_A,
          channel: 'tiktok',
          dryRun: true,
          orderSns: ['TT-RECON-R2'],
          rawSellerCenterPage: rawPreviewPage,
        }),
      }),
      env as any,
    );
    assert.equal(dryRes.status, 200);
    const dryJson = (await dryRes.json()) as any;
    assert.equal(dryJson.data.items[0].before.shippingCarrier, null);
    assert.equal(dryJson.data.items[0].after.shippingCarrier, 'BEST Express');

    // Trusted R2 snapshot backfill with dryRun: false persists shipping_carrier cleanly
    const r2WithBodyHelpers = {
      ...r2.bucket,
      async get(key: string, options?: any) {
        const obj = await r2.bucket.get(key, options);
        if (!obj) return null;
        return {
          ...obj,
          async text() {
            return new Response(obj.body).text();
          },
          async json() {
            return new Response(obj.body).json();
          },
        };
      },
    };
    const reconciler = new OrderTrackingPaymentReconcilerService();
    const res = await reconciler.reconcile(env.DB, {
      shopId: TIKTOK_SHOP_A,
      channel: 'tiktok',
      dryRun: false,
      bucket: r2WithBodyHelpers as any,
      orderSns: ['TT-RECON-R2'],
      nowMs: now,
    });
    assert.equal(res.repairedCount, 1);
    assert.equal(res.items[0].after.shippingCarrier, 'BEST Express');

    const stored = sqlite
      .prepare('SELECT shipping_carrier, total_amount, created_at FROM orders WHERE order_sn = ?')
      .get('TT-RECON-R2') as { shipping_carrier: string | null; total_amount: number; created_at: number };
    assert.equal(stored.shipping_carrier, 'BEST Express');
    assert.equal(stored.total_amount, 215000);
    assert.equal(stored.created_at, 1795430000000);
  });

  it('TC-R39-META-05: Frontend order-fulfillment.js sanitizes thumbnail URLs, prevents XSS, and renders real TikTok carriers & fallback labels', () => {
    const feJs = readFileSync(FE_FULFILLMENT_JS_PATH, 'utf8');
    const tbodyChildren: any[] = [];
    const elements: Record<string, any> = {
      'orders-table-tbody': {
        querySelectorAll: () => [],
        appendChild: (el: any) => tbodyChildren.push(el),
      },
      'modal-view-items-list': { innerHTML: '' },
      'modal-view-search-input': { placeholder: '' },
      'selected-orders-count': { parentElement: { innerHTML: '' } },
    };

    const orders = [
      {
        order_sn: 'TT_LIVE_META_01',
        shop_id: TIKTOK_SHOP_A,
        channel: 'tiktok',
        status: 'SHIPPED',
        warehouse_status: 'CHO_GIAO_HANG',
        total_amount: 199000,
        tracking_number: '860412345678',
        shipping_carrier: 'J&T Express',
        payment_method: 'COD',
        payment_status: 'COD',
        created_at: 1795400000000,
        items: [
          {
            sku: 'SKU-TT-01',
            item_name: 'Den Pin Sieu Sang',
            quantity: 1,
            price: 199000,
            image_url: 'https://p16-oec-sg.ibyteimg.com/thumb-tt-01.webp',
          },
        ],
      },
      {
        order_sn: 'TT_LIVE_XSS_02',
        shop_id: TIKTOK_SHOP_A,
        channel: 'tiktok',
        status: 'READY_TO_SHIP',
        warehouse_status: 'CHO_XAC_NHAN',
        total_amount: 99000,
        tracking_number: null,
        shipping_carrier: null,
        payment_method: null,
        payment_status: 'UNKNOWN',
        created_at: 1795400100000,
        items: [
          {
            sku: 'SKU-TT-02',
            item_name: 'San Pham Test XSS',
            quantity: 1,
            price: 99000,
            image_url: 'javascript:alert(1)',
          },
        ],
      },
    ];

    const win: any = {
      __OMIHUB_LIVE_STATE__: { orders, shops: [{ shop_id: TIKTOK_SHOP_A, shop_name: 'Huy Van TikTok Official' }] },
      showToast: () => {},
    };
    const doc: any = {
      readyState: 'complete',
      body: { appendChild: () => {}, removeChild: () => {} },
      addEventListener: () => {},
      getElementById: (id: string) => elements[id] || null,
      querySelectorAll: () => [],
      querySelector: () => null,
      createElement: (tag: string) => ({
        tagName: tag.toUpperCase(),
        style: {},
        innerHTML: '',
        id: '',
        setAttribute: () => {},
        click: () => {},
        remove: () => {},
      }),
    };
    win.document = doc;

    const fe = new Function(
      'window',
      'document',
      `${feJs}
       return {
         sanitizeUrl: window.sanitizeOrderImageUrl,
         renderThumb: window.renderSafeOrderThumbHtml,
         renderTable: window.renderOrdersTable,
         renderQuickView: window.renderItemsInQuickView,
       };`,
    )(win, doc);

    assert.equal(fe.sanitizeUrl('https://p16-oec-sg.ibyteimg.com/thumb.webp'), 'https://p16-oec-sg.ibyteimg.com/thumb.webp');
    assert.equal(fe.sanitizeUrl('/assets/local.png'), '/assets/local.png');
    assert.equal(fe.sanitizeUrl('javascript:alert(1)'), '');
    assert.equal(fe.sanitizeUrl('data:text/html,<script>alert(1)</script>'), '');
    assert.equal(fe.sanitizeUrl('http://insecure.example/img.jpg'), '');
    assert.equal(fe.sanitizeUrl('//proto-relative.example/img.jpg'), '');
    assert.equal(fe.sanitizeUrl('https://user:pass@cdn.example/img.jpg'), '');
    assert.equal(fe.sanitizeUrl('https://cdn.example/a.jpg" onerror="alert(1)'), '');

    const safeThumbHtml = fe.renderThumb('https://p16-oec-sg.ibyteimg.com/thumb-tt-01.webp', 18);
    assert.ok(safeThumbHtml.includes('<img src="https://p16-oec-sg.ibyteimg.com/thumb-tt-01.webp"'));
    assert.ok(safeThumbHtml.includes('referrerpolicy="no-referrer"'));
    assert.ok(safeThumbHtml.includes('loading="lazy"'));
    assert.ok(safeThumbHtml.includes('data-order-thumb-fallback="1"'));
    assert.equal(safeThumbHtml.includes('onerror='), false);

    const blockedThumbHtml = fe.renderThumb('javascript:alert(1)', 18);
    assert.equal(blockedThumbHtml.includes('<img'), false);
    assert.ok(blockedThumbHtml.includes('<svg'));

    fe.renderTable(orders);
    assert.equal(tbodyChildren.length, 2);
    assert.ok(tbodyChildren[0].innerHTML.includes('https://p16-oec-sg.ibyteimg.com/thumb-tt-01.webp'));
    assert.ok(tbodyChildren[0].innerHTML.includes('J&amp;T Express'));
    assert.equal(tbodyChildren[1].innerHTML.includes('javascript:alert'), false);

    fe.renderQuickView([orders[0]], false);
    const qv1 = elements['modal-view-items-list'].innerHTML;
    assert.ok(qv1.includes('J&amp;T Express'));
    assert.ok(qv1.includes('https://p16-oec-sg.ibyteimg.com/thumb-tt-01.webp'));

    fe.renderQuickView([orders[1]], false);
    const qv2 = elements['modal-view-items-list'].innerHTML;
    assert.ok(qv2.includes('Chưa gán đơn vị VC'));
    assert.equal(qv2.includes('<img'), false);
  });

  it('TC-R39-META-06: P2 same-timestamp identical-payload SKU image fallback, multi-SKU per-item upgrade, TIKTOK_SKU exclusion & Reconciler carrier sanitization', async () => {
    invalidateOrdersSchemaCache();
    const sqlite = buildSqlite();
    const r2 = createR2();
    const db = createD1(sqlite);
    const ingestion = new WebhookIngestionService();
    const now = Date.now();

    sqlite.exec(`
      INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, created_at, updated_at)
      VALUES ('shop_tt_p2', 'tiktok', '${TIKTOK_SHOP_A}', 'TikTok P2 Shop', 'ACTIVE', ${now}, ${now});
    `);

    // 1. Order A ingested BEFORE Order B supplies image for SKU-P2-SHARED
    const orderARaw = JSON.stringify({
      main_order_id: 'TT-P2-ORDER-A',
      update_time: 1795440000,
      sku: 'SKU-P2-SHARED',
      image_present: false,
    });
    const orderAParsed = {
      channel: 'tiktok',
      shopId: TIKTOK_SHOP_A,
      orderSn: 'TT-P2-ORDER-A',
      status: 'SHIPPED',
      totalAmount: 120000,
      currency: 'VND',
      shippingCarrier: 'J&T Express',
      trackingNumber: '860499110001',
      providerCreatedAt: 1795439000000,
      providerEventTimestamp: 1795440000000,
      items: [
        {
          sku: 'SKU-P2-SHARED',
          itemName: 'San Pham P2',
          quantity: 1,
          price: 120000,
        },
      ],
    };
    const resA1 = await ingestion.ingestOrderWebhook(r2.bucket, db, orderARaw, orderAParsed, { skipIfUnchanged: true });
    assert.equal(resA1.action, 'APPLY_NEW');

    // 2. Order B arrives with verified SKU-P2-SHARED thumbnail AND a second generic 'TIKTOK_SKU' thumbnail (which MUST NOT leak into other orders)
    const resB = await ingestion.ingestOrderWebhook(
      r2.bucket,
      db,
      JSON.stringify({ main_order_id: 'TT-P2-ORDER-B', update_time: 1795440100 }),
      {
        channel: 'tiktok',
        shopId: TIKTOK_SHOP_A,
        orderSn: 'TT-P2-ORDER-B',
        status: 'SHIPPED',
        totalAmount: 200000,
        currency: 'VND',
        shippingCarrier: 'J&T Express',
        trackingNumber: '860499110002',
        providerCreatedAt: 1795439500000,
        providerEventTimestamp: 1795440100000,
        items: [
          {
            sku: 'SKU-P2-SHARED',
            itemName: 'San Pham P2',
            quantity: 1,
            price: 120000,
            imageUrl: 'https://p16-oec-sg.ibyteimg.com/p2-shared-sku.webp',
          },
          {
            sku: 'TIKTOK_SKU',
            itemName: 'Generic Fallback SKU',
            quantity: 1,
            price: 80000,
            imageUrl: 'https://p16-oec-sg.ibyteimg.com/generic-do-not-share.webp',
          },
        ],
      },
      { skipIfUnchanged: true },
    );
    assert.equal(resB.action, 'APPLY_NEW');

    // 3. Re-sync Order A with IDENTICAL update_time AND IDENTICAL raw payload -> must backfill via same-shop SKU fallback
    const resA2 = await ingestion.ingestOrderWebhook(r2.bucket, db, orderARaw, orderAParsed, { skipIfUnchanged: true });
    assert.equal(resA2.action, 'APPLY_UPDATE');
    const itemAAfter = sqlite
      .prepare('SELECT image_url FROM order_items WHERE order_sn = ?')
      .get('TT-P2-ORDER-A') as { image_url: string | null };
    assert.equal(itemAAfter.image_url, 'https://p16-oec-sg.ibyteimg.com/p2-shared-sku.webp');

    // 4. 3rd repeat of Order A -> no remaining upgrade -> ACK_DUPLICATE with zero writes
    const cursorBeforeDup = sqlite
      .prepare('SELECT event_version FROM order_event_cursors WHERE order_sn = ?')
      .get('TT-P2-ORDER-A') as { event_version: number };
    const resA3 = await ingestion.ingestOrderWebhook(r2.bucket, db, orderARaw, orderAParsed, { skipIfUnchanged: true });
    assert.equal(resA3.action, 'ACK_DUPLICATE');
    const cursorAfterDup = sqlite
      .prepare('SELECT event_version FROM order_event_cursors WHERE order_sn = ?')
      .get('TT-P2-ORDER-A') as { event_version: number };
    assert.equal(cursorAfterDup.event_version, cursorBeforeDup.event_version);

    // 5. Generic 'TIKTOK_SKU' excluded from cross-order fallback
    await ingestion.ingestOrderWebhook(
      r2.bucket,
      db,
      JSON.stringify({ main_order_id: 'TT-P2-GENERIC-SKU' }),
      {
        channel: 'tiktok',
        shopId: TIKTOK_SHOP_A,
        orderSn: 'TT-P2-GENERIC-SKU',
        status: 'SHIPPED',
        totalAmount: 80000,
        currency: 'VND',
        shippingCarrier: 'J&T Express',
        trackingNumber: '860499110003',
        providerCreatedAt: 1795439600000,
        providerEventTimestamp: 1795440200000,
        items: [{ sku: 'TIKTOK_SKU', itemName: 'Another Generic', quantity: 1, price: 80000 }],
      },
      { skipIfUnchanged: true },
    );
    const genericItem = sqlite
      .prepare('SELECT image_url FROM order_items WHERE order_sn = ?')
      .get('TT-P2-GENERIC-SKU') as { image_url: string | null };
    assert.equal(genericItem.image_url, null);

    // 6. Multi-SKU per-item upgrade: item 0 already has image, item 1 lacks image ->
    // same-timestamp update supplies ONLY item 1's image (omitting item 0's imageUrl) -> BOTH items end up with valid images!
    await ingestion.ingestOrderWebhook(
      r2.bucket,
      db,
      JSON.stringify({ main_order_id: 'TT-P2-MULTISKU', step: 1 }),
      {
        channel: 'tiktok',
        shopId: TIKTOK_SHOP_A,
        orderSn: 'TT-P2-MULTISKU',
        status: 'SHIPPED',
        totalAmount: 300000,
        currency: 'VND',
        shippingCarrier: 'J&T Express',
        trackingNumber: '860499110004',
        providerCreatedAt: 1795439700000,
        providerEventTimestamp: 1795440300000,
        items: [
          { sku: 'MSKU-0', itemName: 'Item 0', quantity: 1, price: 150000, imageUrl: 'https://p16-oec-sg.ibyteimg.com/msku-0.webp' },
          { sku: 'MSKU-1', itemName: 'Item 1', quantity: 1, price: 150000 },
        ],
      },
      { skipIfUnchanged: true },
    );
    const multiUpgradeRes = await ingestion.ingestOrderWebhook(
      r2.bucket,
      db,
      JSON.stringify({ main_order_id: 'TT-P2-MULTISKU', step: 2 }),
      {
        channel: 'tiktok',
        shopId: TIKTOK_SHOP_A,
        orderSn: 'TT-P2-MULTISKU',
        status: 'SHIPPED',
        totalAmount: 300000,
        currency: 'VND',
        shippingCarrier: 'J&T Express',
        trackingNumber: '860499110004',
        providerCreatedAt: 1795439700000,
        providerEventTimestamp: 1795440300000,
        items: [
          { sku: 'MSKU-0', itemName: 'Item 0', quantity: 1, price: 150000 },
          { sku: 'MSKU-1', itemName: 'Item 1', quantity: 1, price: 150000, imageUrl: 'https://p16-oec-sg.ibyteimg.com/msku-1.webp' },
        ],
      },
      { skipIfUnchanged: true },
    );
    assert.equal(multiUpgradeRes.action, 'APPLY_UPDATE');
    const multiRows = (sqlite
      .prepare('SELECT id, image_url FROM order_items WHERE order_sn = ? ORDER BY id ASC')
      .all('TT-P2-MULTISKU') as Array<{ id: string; image_url: string | null }>).map((r) => ({ id: r.id, image_url: r.image_url }));
    assert.deepEqual(multiRows, [
      { id: 'item_TT-P2-MULTISKU_0', image_url: 'https://p16-oec-sg.ibyteimg.com/msku-0.webp' },
      { id: 'item_TT-P2-MULTISKU_1', image_url: 'https://p16-oec-sg.ibyteimg.com/msku-1.webp' },
    ]);

    // 7. OrderTrackingPaymentReconcilerService sanitizes stored 'UNKNOWN' placeholder carrier & reads delivery_module fallback
    const r2KeyMod = 'webhooks/tiktok/TT-RECON-MOD/snapshot.json';
    sqlite.exec(`
      INSERT INTO orders (
        id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency,
        tracking_number, shipping_carrier, r2_payload_key, created_at, updated_at
      ) VALUES (
        'ord_tt_recon_mod', '${TIKTOK_SHOP_A}', 'TT-RECON-MOD', 'tiktok', 'SHIPPED', 'CHO_DONG_GOI',
        180000, 'VND', '860455667788', 'UNKNOWN', '${r2KeyMod}', 1795431000000, ${now}
      );
    `);
    await r2.bucket.put(
      r2KeyMod,
      JSON.stringify({
        orderSn: 'TT-RECON-MOD',
        status: 'SHIPPED',
        shippingCarrier: 'N/A',
        delivery_module: [
          {
            last_tracking_no: '860455667788',
            shipment_provider_info: { name: 'J&T Express' },
          },
        ],
      }),
    );
    const r2Helper = {
      ...r2.bucket,
      async get(key: string, options?: any) {
        const obj = await r2.bucket.get(key, options);
        if (!obj) return null;
        return {
          ...obj,
          async text() { return new Response(obj.body).text(); },
          async json() { return new Response(obj.body).json(); },
        };
      },
    };
    const reconciler = new OrderTrackingPaymentReconcilerService();
    const recRes = await reconciler.reconcile(db, {
      shopId: TIKTOK_SHOP_A,
      channel: 'tiktok',
      dryRun: false,
      bucket: r2Helper as any,
      orderSns: ['TT-RECON-MOD'],
      nowMs: now,
    });
    assert.equal(recRes.items[0].before.shippingCarrier, null);
    assert.equal(recRes.items[0].after.shippingCarrier, 'J&T Express');
    const storedMod = sqlite
      .prepare('SELECT shipping_carrier FROM orders WHERE order_sn = ?')
      .get('TT-RECON-MOD') as { shipping_carrier: string | null };
    assert.equal(storedMod.shipping_carrier, 'J&T Express');
  });

  it('TC-R39-META-07: CAS concurrency safety on same-ts SKU backfill, corrupt image repair, appended items, and Shopee/Lazada/R2 carrier & package sanitization', async () => {
    invalidateOrdersSchemaCache();
    const sqlite = buildSqlite();
    const r2 = createR2();
    const db = createD1(sqlite);
    const ingestion = new WebhookIngestionService();
    const now = Date.now();

    sqlite.exec(`
      INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, created_at, updated_at)
      VALUES
        ('shop_tt_meta07', 'tiktok', '${TIKTOK_SHOP_A}', 'TikTok Meta07', 'ACTIVE', ${now}, ${now}),
        ('shop_sp_meta07', 'shopee', '${SHOPEE_SHOP_1}', 'Shopee Meta07', 'ACTIVE', ${now}, ${now}),
        ('shop_lz_meta07', 'lazada', 'LZD_SHOP_07', 'Lazada Meta07', 'ACTIVE', ${now}, ${now});
    `);

    // 1. Concurrent Promise.all same-ts/same-hash SKU-image backfill with realistic async R2 latency
    const asyncBucket = {
      ...r2.bucket,
      async put(key: string, value: any, options?: any) {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return r2.bucket.put(key, value, options);
      },
      async delete(key: string) {
        await new Promise((resolve) => setTimeout(resolve, 2));
        return r2.bucket.delete(key);
      },
    };

    const raceRaw = JSON.stringify({ main_order_id: 'TT-RACE-META-07', update_time: 1795450000 });
    const raceParsed = {
      channel: 'tiktok',
      shopId: TIKTOK_SHOP_A,
      orderSn: 'TT-RACE-META-07',
      status: 'SHIPPED',
      totalAmount: 135000,
      currency: 'VND',
      shippingCarrier: 'J&T Express',
      trackingNumber: '860499770001',
      providerCreatedAt: 1795449000000,
      providerEventTimestamp: 1795450000000,
      items: [{ sku: 'SKU-RACE-07', itemName: 'Race Item', quantity: 1, price: 135000 }],
    };
    const initRaceRes = await ingestion.ingestOrderWebhook(asyncBucket as any, db, raceRaw, raceParsed, {
      skipIfUnchanged: true,
    });
    assert.equal(initRaceRes.action, 'APPLY_NEW');

    // Donor order supplies image for SKU-RACE-07
    await ingestion.ingestOrderWebhook(
      asyncBucket as any,
      db,
      JSON.stringify({ main_order_id: 'TT-DONOR-07', update_time: 1795450100 }),
      {
        channel: 'tiktok',
        shopId: TIKTOK_SHOP_A,
        orderSn: 'TT-DONOR-07',
        status: 'SHIPPED',
        totalAmount: 135000,
        currency: 'VND',
        shippingCarrier: 'J&T Express',
        trackingNumber: '860499770002',
        providerCreatedAt: 1795449100000,
        providerEventTimestamp: 1795450100000,
        items: [
          {
            sku: 'SKU-RACE-07',
            itemName: 'Race Item',
            quantity: 1,
            price: 135000,
            imageUrl: 'https://p16-oec-sg.ibyteimg.com/donor-07.webp',
          },
        ],
      },
      { skipIfUnchanged: true },
    );

    const [concurrentA, concurrentB] = await Promise.all([
      ingestion.ingestOrderWebhook(asyncBucket as any, db, raceRaw, raceParsed, { skipIfUnchanged: true }),
      ingestion.ingestOrderWebhook(asyncBucket as any, db, raceRaw, raceParsed, { skipIfUnchanged: true }),
    ]);
    assert.deepEqual(
      [concurrentA.action, concurrentB.action].sort(),
      ['ACK_DUPLICATE', 'APPLY_UPDATE'],
      'Exactly one concurrent writer may APPLY_UPDATE while the loser retries cleanly as ACK_DUPLICATE',
    );

    const cursorAfterRace = sqlite
      .prepare('SELECT event_version FROM order_event_cursors WHERE order_sn = ?')
      .get('TT-RACE-META-07') as { event_version: number };
    assert.equal(cursorAfterRace.event_version, 2);

    const applyUpdateLedger = sqlite
      .prepare("SELECT outcome FROM order_event_ledger WHERE order_sn = ? AND outcome = 'APPLY_UPDATE'")
      .all('TT-RACE-META-07');
    assert.equal(applyUpdateLedger.length, 1, 'Zero phantom APPLY_UPDATE ledger rows may be recorded');

    const storedOrderAfterRace = sqlite
      .prepare('SELECT r2_payload_key FROM orders WHERE order_sn = ?')
      .get('TT-RACE-META-07') as { r2_payload_key: string };
    assert.ok(storedOrderAfterRace.r2_payload_key);
    assert.equal(r2.store.has(storedOrderAfterRace.r2_payload_key), true, 'Winner R2 payload must remain intact');

    const raceKeysInR2 = Array.from(r2.store.keys()).filter((k) => k.includes('TT-RACE-META-07'));
    assert.equal(raceKeysInR2.length, 2, 'Loser speculative R2 key must be deleted after CAS retry');

    const raceItemAfter = sqlite
      .prepare('SELECT image_url FROM order_items WHERE order_sn = ?')
      .get('TT-RACE-META-07') as { image_url: string | null };
    assert.equal(raceItemAfter.image_url, 'https://p16-oec-sg.ibyteimg.com/donor-07.webp');

    // 2. Historical corrupt non-HTTPS image_url is repaired on same-timestamp sync
    sqlite.exec(`
      INSERT INTO orders (
        id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency,
        shipping_carrier, created_at, updated_at
      ) VALUES (
        'ord_tt_corrupt_07', '${TIKTOK_SHOP_A}', 'TT-CORRUPT-07', 'tiktok', 'SHIPPED', 'CHO_DONG_GOI',
        120000, 'VND', 'J&T Express', 1795451000000, ${now}
      );
      INSERT INTO order_items (
        id, order_id, order_sn, sku, item_name, quantity, price, image_url, created_at
      ) VALUES (
        'item_TT-CORRUPT-07_0', 'ord_tt_corrupt_07', 'TT-CORRUPT-07', 'SKU-RACE-07', 'Legacy Corrupt', 1, 120000,
        'http://insecure.example/legacy.jpg', ${now}
      );
      INSERT INTO order_event_cursors (
        channel, shop_id, order_sn, last_event_ts, last_status, last_event_hash, event_version, updated_at
      ) VALUES (
        'tiktok', '${TIKTOK_SHOP_A}', 'TT-CORRUPT-07', 1795451100000, 'SHIPPED', 'legacy_hash', 1, ${now}
      );
    `);
    const corruptRepairRes = await ingestion.ingestOrderWebhook(
      r2.bucket,
      db,
      JSON.stringify({ main_order_id: 'TT-CORRUPT-07', update_time: 1795451100 }),
      {
        channel: 'tiktok',
        shopId: TIKTOK_SHOP_A,
        orderSn: 'TT-CORRUPT-07',
        status: 'SHIPPED',
        totalAmount: 120000,
        currency: 'VND',
        shippingCarrier: 'J&T Express',
        providerCreatedAt: 1795451000000,
        providerEventTimestamp: 1795451100000,
        items: [{ sku: 'SKU-RACE-07', itemName: 'Legacy Corrupt', quantity: 1, price: 120000 }],
      },
      { skipIfUnchanged: true },
    );
    assert.equal(corruptRepairRes.action, 'APPLY_UPDATE');
    const repairedCorruptItem = sqlite
      .prepare('SELECT image_url FROM order_items WHERE id = ?')
      .get('item_TT-CORRUPT-07_0') as { image_url: string | null };
    assert.equal(repairedCorruptItem.image_url, 'https://p16-oec-sg.ibyteimg.com/donor-07.webp');

    // 3. Appended item at index >= existingCount with valid HTTPS image triggers same-ts upgrade
    const appendRaw = JSON.stringify({ main_order_id: 'TT-APPEND-07', update_time: 1795452000 });
    const appendInitRes = await ingestion.ingestOrderWebhook(
      r2.bucket,
      db,
      appendRaw,
      {
        channel: 'tiktok',
        shopId: TIKTOK_SHOP_A,
        orderSn: 'TT-APPEND-07',
        status: 'SHIPPED',
        totalAmount: 200000,
        currency: 'VND',
        shippingCarrier: 'J&T Express',
        providerCreatedAt: 1795451500000,
        providerEventTimestamp: 1795452000000,
        items: [
          { sku: 'SKU-APP-0', itemName: 'Item 0', quantity: 1, price: 100000, imageUrl: 'https://p16-oec-sg.ibyteimg.com/app-0.webp' },
        ],
      },
      { skipIfUnchanged: true },
    );
    assert.equal(appendInitRes.action, 'APPLY_NEW');
    const appendUpgradeRes = await ingestion.ingestOrderWebhook(
      r2.bucket,
      db,
      appendRaw,
      {
        channel: 'tiktok',
        shopId: TIKTOK_SHOP_A,
        orderSn: 'TT-APPEND-07',
        status: 'SHIPPED',
        totalAmount: 200000,
        currency: 'VND',
        shippingCarrier: 'J&T Express',
        providerCreatedAt: 1795451500000,
        providerEventTimestamp: 1795452000000,
        items: [
          { sku: 'SKU-APP-0', itemName: 'Item 0', quantity: 1, price: 100000, imageUrl: 'https://p16-oec-sg.ibyteimg.com/app-0.webp' },
          { sku: 'SKU-APP-1', itemName: 'Item 1', quantity: 1, price: 100000, imageUrl: 'https://p16-oec-sg.ibyteimg.com/app-1.webp' },
        ],
      },
      { skipIfUnchanged: true },
    );
    assert.equal(appendUpgradeRes.action, 'APPLY_UPDATE');

    // 4. Shopee/Lazada reconciler never persists UNKNOWN/N/A carrier + R2 packageNumber precedence
    const r2KeyPkg = 'webhooks/tiktok/2026-11-24/tt_pkg_07.json';
    sqlite.exec(`
      INSERT INTO orders (
        id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency,
        tracking_number, package_number, shipping_carrier, r2_payload_key, created_at, updated_at
      ) VALUES
        ('ord_sp_07', '${SHOPEE_SHOP_1}', 'SP-RECON-07', 'shopee', 'READY_TO_SHIP', 'CHO_IN_DON', 100000, 'VND', 'SPXVN00778899', 'OFG00778899', 'UNKNOWN', NULL, 1795453000000, ${now}),
        ('ord_lz_07', 'LZD_SHOP_07', 'LZD-RECON-07', 'lazada', 'READY_TO_SHIP', 'CHO_IN_DON', 100000, 'VND', 'LEXVN00778899', 'PKG_LZD_07', 'N/A', NULL, 1795453000000, ${now}),
        ('ord_tt_pkg07', '${TIKTOK_SHOP_A}', 'TT-PKG-07', 'tiktok', 'SHIPPED', 'CHO_DONG_GOI', 100000, 'VND', '860411223344', NULL, 'J&T Express', '${r2KeyPkg}', 1795453000000, ${now});
    `);
    await r2.bucket.put(
      r2KeyPkg,
      JSON.stringify({
        orderSn: 'TT-PKG-07',
        status: 'SHIPPED',
        packageNumber: 'N/A',
        package_number: 'PKG_R2_VALID_07',
        shippingCarrier: 'J&T Express',
      }),
    );

    const reconciler = new OrderTrackingPaymentReconcilerService();
    const spRes = await reconciler.reconcile(db, {
      shopId: SHOPEE_SHOP_1,
      channel: 'shopee',
      dryRun: false,
      orderSns: ['SP-RECON-07'],
      authContext: { channel: 'shopee', shopId: SHOPEE_SHOP_1, accessToken: 'tok', environment: 'live' },
      connector: {
        async fetchOrderDetailsBySn() {
          return [
            {
              orderSn: 'SP-RECON-07',
              createTimeMs: 1795453000000,
              updateTimeMs: 1795453050000,
              status: 'READY_TO_SHIP',
              packageNumber: 'OFG00778899',
              packages: [{ packageNumber: 'OFG00778899', shippingCarrier: 'UNKNOWN' }],
              shippingCarrier: 'UNKNOWN',
            },
          ];
        },
        async getTrackingNumber() {
          return {
            ok: true,
            orderSn: 'SP-RECON-07',
            trackingNumber: 'SPXVN00778899',
          };
        },
      } as any,
      nowMs: now,
    });
    assert.equal(spRes.items[0].after.shippingCarrier, null);
    assert.equal(spRes.repairedCount, 0);

    const lzRes = await reconciler.reconcile(db, {
      shopId: 'LZD_SHOP_07',
      channel: 'lazada',
      dryRun: false,
      orderSns: ['LZD-RECON-07'],
      authContext: { channel: 'lazada', shopId: 'LZD_SHOP_07', accessToken: 'tok', environment: 'live' },
      connector: {
        async fetchOrderFullDetail() {
          return {
            orderSn: 'LZD-RECON-07',
            status: 'READY_TO_SHIP',
            trackingNumber: 'LEXVN00778899',
            packageNumber: 'PKG_LZD_07',
            shippingCarrier: 'N/A',
          };
        },
      } as any,
      nowMs: now,
    });
    assert.equal(lzRes.items[0].after.shippingCarrier, null);
    assert.equal(lzRes.repairedCount, 0);

    const r2Helper = {
      ...r2.bucket,
      async get(key: string, options?: any) {
        const obj = await r2.bucket.get(key, options);
        if (!obj) return null;
        return {
          ...obj,
          async text() { return new Response(obj.body).text(); },
          async json() { return new Response(obj.body).json(); },
        };
      },
    };
    const ttPkgRes = await reconciler.reconcile(db, {
      shopId: TIKTOK_SHOP_A,
      channel: 'tiktok',
      dryRun: false,
      bucket: r2Helper as any,
      orderSns: ['TT-PKG-07'],
      nowMs: now,
    });
    assert.equal(ttPkgRes.items[0].after.packageNumber, 'PKG_R2_VALID_07');
  });
});
