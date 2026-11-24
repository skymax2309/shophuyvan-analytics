import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { app } from '../../services/app/src/index.ts';
import { encryptSecret } from '../../services/app/src/core/crypto-vault.ts';
import { StaffAuthService } from '../../services/app/src/modules/auth/staff-auth.service.ts';
import { ConnectorRegistry } from '../../services/app/src/core/connector-registry.ts';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';
import {
  LazadaOmsConnector,
  parseLazadaAmount,
  resolveLazadaMonetaryTotal,
  resolveLazadaAggregateStatus,
  classifyLazadaTraceHandover,
} from '../../services/app/src/modules/channels/lazada/lazada.connector.ts';
import {
  LazadaOrderReconcilerService,
  LazadaOrderReconcileError,
} from '../../services/app/src/modules/orders/lazada-order-reconciler.service.ts';
import { OrderService } from '../../services/app/src/modules/orders/order.service.ts';
import { WebhookIngestionService } from '../../services/app/src/modules/channels/webhook-ingestion.service.ts';
import { CronReconcilerService } from '../../services/app/src/modules/ops/cron-reconciler.service.ts';

const MIGRATIONS_DIR = path.resolve(import.meta.dirname, '../../services/app/migrations');
const FE_FULFILLMENT_JS_PATH = path.resolve(
  import.meta.dirname,
  '../../apps/fe/js/orders/order-fulfillment.js'
);

function buildTestSqlite(): DatabaseSync {
  const sqlite = new DatabaseSync(':memory:');
  for (const m of [
    '0001_initial_schema.sql',
    '0002_saas_modules_schema.sql',
    '0003_schema_fixes.sql',
    '0004_oauth_sessions.sql',
    '0005_marketplace_apps.sql',
    '0006_packing_proof_index.sql',
    '0007_d1_quota_indexes.sql',
    '0008_order_event_sequencing.sql',
  ]) {
    const sql = readFileSync(path.join(MIGRATIONS_DIR, m), 'utf8');
    sqlite.exec(sql);
  }
  return sqlite;
}

describe('SHV_R39_LAZADA_ORDER_RECONCILIATION — Authoritative Order Items, Monetary, Trace & Integrity', () => {
  const masterKey = 'r39-master-encryption-key-32-chars!';
  const jwtSecret = 'r39-jwt-secret-at-least-32-chars-long!';
  const lazadaSecret = 'lazada_test_secret_32_bytes_ok!';
  const lazadaShopId = '200166591213';
  const partnerId = '135731';

  function createTestEnv(sqlite: DatabaseSync, r2Bucket: any, enforceAuth = false) {
    return {
      DB: createD1(sqlite),
      BUCKET: r2Bucket,
      EVIDENCE_BUCKET: r2Bucket,
      OMIHUB_JWT_SECRET: jwtSecret,
      OMIHUB_MASTER_ENCRYPTION_KEY: masterKey,
      OMIHUB_ENFORCE_AUTH: enforceAuth ? 'true' : 'false',
      ENVIRONMENT: 'production' as const,
    };
  }

  async function seedLazadaShop(sqlite: DatabaseSync, shopId = lazadaShopId, accessToken = 'valid_test_token') {
    const encKey = await encryptSecret(lazadaSecret, masterKey);
    const encToken = await encryptSecret(accessToken, masterKey);
    const encRefresh = await encryptSecret('valid_refresh_token', masterKey);
    sqlite
      .prepare(
        `INSERT INTO shops (id, channel, shop_id, shop_name, partner_id, partner_key, access_token, refresh_token, token_expire_at, app_category, auth_status, sync_orders, created_at, updated_at)
         VALUES (?, 'lazada', ?, ?, ?, ?, ?, ?, ?, 'inhouse', 'ACTIVE', 1, ?, ?)`
      )
      .run(
        `shop_lazada_${shopId}`,
        shopId,
        `Shop Huy Vân Lazada ${shopId}`,
        partnerId,
        encKey,
        encToken,
        encRefresh,
        Date.now() + 86400 * 1000,
        Date.now(),
        Date.now()
      );
  }

  function seedLazadaOrder(
    sqlite: DatabaseSync,
    orderSn: string,
    status: string,
    totalAmount: number,
    createdAt: number,
    trackingNumber: string | null = null,
    shippingCarrier: string | null = null,
    warehouseStatus = 'CHO_XAC_NHAN',
    shopId = lazadaShopId
  ) {
    sqlite
      .prepare(
        `INSERT INTO orders (
           id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency,
           tracking_number, shipping_carrier, r2_payload_key, created_at, updated_at
         ) VALUES (?, ?, ?, 'lazada', ?, ?, ?, 'VND', ?, ?, 'webhooks/lazada/payload.json', ?, ?);`
      )
      .run(
        `ord_lazada_${orderSn}`,
        shopId,
        orderSn,
        status,
        warehouseStatus,
        totalAmount,
        trackingNumber,
        shippingCarrier,
        createdAt,
        Date.now()
      );
  }

  function makeAuthContext(shopId = lazadaShopId) {
    return {
      channelId: 'lazada',
      shopId,
      credentials: { partnerId, partnerKey: lazadaSecret, shopId },
      tokens: { accessToken: 'valid_test_token' },
    } as any;
  }

  it('TC-LZD-01: repairs incomplete order 534229326624030, preserves created_at, syncs cursor, and masks PII', async () => {
    const sqlite = buildTestSqlite();
    await seedLazadaShop(sqlite);

    const orderSn = '534229326624030';
    const originalCreatedAt = 1794666983000;
    seedLazadaOrder(sqlite, orderSn, 'READY_TO_SHIP', 0, originalCreatedAt);

    const mockFetcher: typeof fetch = async (input) => {
      const urlStr = String(input);
      if (urlStr.includes('/order/get')) {
        return new Response(
          JSON.stringify({
            code: '0',
            data: {
              order_id: Number(orderSn),
              statuses: ['ready_to_ship'],
              price: '118000.00',
              customer_first_name: 'Nguyen',
              customer_last_name: 'Van A',
              created_at: '2026-11-14T06:36:23+07:00',
              updated_at: '2026-11-21T07:37:19+07:00',
              items_count: 2,
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (urlStr.includes('/order/items/get')) {
        return new Response(
          JSON.stringify({
            code: '0',
            data: [
              {
                order_item_id: 'item_1',
                order_id: Number(orderSn),
                name: 'Miếng dán chân cửa K185',
                sku: 'K185_XAM',
                item_price: 59000,
                paid_price: 59000,
                status: 'ready_to_ship',
                tracking_code: 'JNTMP0043814597VNA',
                shipment_provider: 'Pickup: J&T VN, Delivery: J&T VN',
                product_main_image: 'https://img.slatic.net/p/item1.jpg',
              },
              {
                order_item_id: 'item_2',
                order_id: Number(orderSn),
                name: 'Băng dính 2 mặt K112',
                sku: 'K112_2M',
                item_price: 59000,
                paid_price: 59000,
                status: 'ready_to_ship',
                tracking_code: 'JNTMP0043814597VNA',
                shipment_provider: 'Pickup: J&T VN, Delivery: J&T VN',
                product_main_image: 'https://img.slatic.net/p/item2.jpg',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (urlStr.includes('/logistic/order/trace')) {
        return new Response(JSON.stringify({ code: '0', data: { module: [] } }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    };

    const connector = new LazadaOmsConnector(mockFetcher);
    const reconciler = new LazadaOrderReconcilerService();
    const d1 = createD1(sqlite);

    const result = await reconciler.reconcileOrders(d1, {
      shopId: lazadaShopId,
      authContext: makeAuthContext(),
      connector,
      dryRun: false,
      orderSns: [orderSn],
      operatorId: 'test_operator',
      reason: 'TC-LZD-01 repair test',
    });

    assert.equal(result.repairedCount, 1);
    assert.equal(result.invariantCheckPassed, true);
    assert.equal(result.samples[0].after.totalAmount, 118000);
    assert.equal(result.samples[0].after.itemsCount, 2);
    assert.equal(result.samples[0].after.trackingNumber, 'JNTMP0043814597VNA');
    assert.equal(result.samples[0].after.shippingCarrier, 'Pickup: J&T VN, Delivery: J&T VN');
    assert.equal(result.samples[0].after.maskedBuyerName, 'N***A');
    assert.equal(result.samples[0].verifiedAfterReadback, true);

    const row = sqlite
      .prepare('SELECT total_amount, tracking_number, shipping_carrier, created_at, buyer_name FROM orders WHERE order_sn = ?')
      .get(orderSn) as any;
    assert.equal(row.total_amount, 118000);
    assert.equal(row.tracking_number, 'JNTMP0043814597VNA');
    assert.equal(row.shipping_carrier, 'Pickup: J&T VN, Delivery: J&T VN');
    assert.equal(row.created_at, originalCreatedAt, 'Must strictly preserve authoritative created_at');
    assert.equal(row.buyer_name, 'Nguyen Van A');

    const items = sqlite
      .prepare('SELECT sku, item_name, price FROM order_items WHERE order_sn = ? ORDER BY id ASC')
      .all(orderSn) as any[];
    assert.equal(items.length, 2);
    assert.equal(items[0].sku, 'K185_XAM');
    assert.equal(items[1].sku, 'K112_2M');

    const cursor = sqlite
      .prepare("SELECT last_status, event_version FROM order_event_cursors WHERE channel = 'lazada' AND shop_id = ? AND order_sn = ?")
      .get(lazadaShopId, orderSn) as any;
    assert.ok(cursor);
    assert.equal(cursor.last_status, 'READY_TO_SHIP');
    assert.equal(cursor.event_version, 1);
  });

  it('TC-LZD-02: repairs order 534330517695741 (total=0 with existing 175k item), keeps READY_TO_SHIP without trace handover', async () => {
    const sqlite = buildTestSqlite();
    await seedLazadaShop(sqlite);

    const orderSn = '534330517695741';
    const originalCreatedAt = 1794961997000;
    seedLazadaOrder(
      sqlite,
      orderSn,
      'READY_TO_SHIP',
      0,
      originalCreatedAt,
      'JNTMP0043814597VNA',
      'Pickup: J&T VN, Delivery: J&T VN'
    );

    sqlite
      .prepare(
        `INSERT INTO order_items (id, order_id, order_sn, sku, item_name, quantity, price, created_at)
         VALUES ('item_old_1', 'ord_lazada_534330517695741', ?, '162116_combo_4_lo_yuhao_268g', 'Bột Thông Cống YUHAO', 1, 175000, ?);`
      )
      .run(orderSn, Date.now());

    const mockFetcher: typeof fetch = async (input) => {
      const urlStr = String(input);
      if (urlStr.includes('/order/get')) {
        return new Response(
          JSON.stringify({
            code: '0',
            data: {
              order_id: Number(orderSn),
              statuses: ['ready_to_ship'],
              price: '175000.00',
              customer_first_name: '0**7',
              created_at: '2026-11-18T14:33:17+07:00',
              items_count: 1,
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (urlStr.includes('/order/items/get')) {
        return new Response(
          JSON.stringify({
            code: '0',
            data: [
              {
                order_item_id: 'item_yuhao',
                order_id: Number(orderSn),
                name: 'Bột Thông Cống YUHAO Thần Thánh',
                sku: '162116_combo_4_lo_yuhao_268g',
                item_price: 175000,
                paid_price: 175000,
                status: 'ready_to_ship',
                tracking_code: 'JNTMP0043814597VNA',
                shipment_provider: 'Pickup: J&T VN, Delivery: J&T VN',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (urlStr.includes('/logistic/order/trace')) {
        return new Response(JSON.stringify({ code: '0', data: { module: [{ title: 'Tracking number created' }] } }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    };

    const connector = new LazadaOmsConnector(mockFetcher);
    const reconciler = new LazadaOrderReconcilerService();
    const d1 = createD1(sqlite);

    const result = await reconciler.reconcileOrders(d1, {
      shopId: lazadaShopId,
      authContext: makeAuthContext(),
      connector,
      dryRun: false,
      orderSns: [orderSn],
      operatorId: 'test_operator',
      reason: 'TC-LZD-02 repair 175k order',
    });

    assert.equal(result.repairedCount, 1);
    assert.equal(result.samples[0].after.totalAmount, 175000);
    assert.equal(result.samples[0].after.status, 'READY_TO_SHIP', 'Must not infer SHIPPED from tracking number without handover trace');
    assert.equal(result.samples[0].sourceTruthSummary.traceHandoverEvidence, 'NO_HANDOVER');

    const row = sqlite.prepare('SELECT total_amount, created_at, status FROM orders WHERE order_sn = ?').get(orderSn) as any;
    assert.equal(row.total_amount, 175000);
    assert.equal(row.created_at, originalCreatedAt);
    assert.equal(row.status, 'READY_TO_SHIP');
  });

  it('TC-LZD-03: HTTP endpoint enforces reason when dryRun=false and performs zero writes on dryRun=true', async () => {
    const sqlite = buildTestSqlite();
    const r2 = createR2();
    const env = createTestEnv(sqlite, r2.bucket, true);
    await seedLazadaShop(sqlite);

    const orderSn = '530739844427642';
    seedLazadaOrder(sqlite, orderSn, 'READY_TO_SHIP', 0, 1794577183000);

    const staffAuth = new StaffAuthService(jwtSecret);
    const adminToken = await staffAuth.issueJwt({
      id: 'staff_admin_01',
      email: 'admin@omihub.vn',
      fullName: 'Admin',
      role: 'ADMIN',
      allowedShopIds: ['*'],
      status: 'ACTIVE',
      createdAt: Date.now(),
    });

    // Missing/short reason with dryRun=false -> HTTP 400 RECONCILE_REASON_REQUIRED
    const badRes = await app.fetch(
      new Request('https://omihub.api/api/v1/orders/reconcile-lazada', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          shopId: lazadaShopId,
          orderSns: [orderSn],
          dryRun: false,
          reason: 'no',
        }),
      }),
      env as any
    );
    assert.equal(badRes.status, 400);
    const badJson = (await badRes.json()) as any;
    assert.equal(badJson.error.code, 'RECONCILE_REASON_REQUIRED');

    // dryRun=true via service leaves D1 untouched
    const mockFetcher: typeof fetch = async (input) => {
      const urlStr = String(input);
      if (urlStr.includes('/order/get')) {
        return new Response(
          JSON.stringify({
            code: '0',
            data: { order_id: Number(orderSn), statuses: ['delivered'], price: '250000.00', items_count: 1 },
          }),
          { status: 200 }
        );
      }
      if (urlStr.includes('/order/items/get')) {
        return new Response(
          JSON.stringify({
            code: '0',
            data: [
              { order_item_id: 'item_deliv', order_id: Number(orderSn), name: 'Gương Mini', sku: 'GUONG_01', item_price: 250000, paid_price: 250000, status: 'delivered' },
            ],
          }),
          { status: 200 }
        );
      }
      if (urlStr.includes('/logistic/order/trace')) {
        return new Response(JSON.stringify({ code: '0', data: { module: [] } }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    };

    const reconciler = new LazadaOrderReconcilerService();
    const dryResult = await reconciler.reconcileOrders(env.DB, {
      shopId: lazadaShopId,
      authContext: makeAuthContext(),
      connector: new LazadaOmsConnector(mockFetcher),
      dryRun: true,
      orderSns: [orderSn],
      operatorId: 'staff_admin_01',
    });

    assert.equal(dryResult.dryRun, true);
    assert.equal(dryResult.repairedCount, 1);
    assert.equal(dryResult.auditLogId, null);
    const row = sqlite.prepare('SELECT total_amount, status FROM orders WHERE order_sn = ?').get(orderSn) as any;
    assert.equal(row.total_amount, 0);
    assert.equal(row.status, 'READY_TO_SHIP');
    assert.equal((sqlite.prepare('SELECT COUNT(*) as cnt FROM audit_logs').get() as any).cnt, 0);
  });

  it('TC-LZD-04: monetary semantics distinguish genuine 0 VND voucher from absent price and parse comma prices', async () => {
    assert.deepEqual(parseLazadaAmount('175,000.00'), { present: true, value: 175000 });
    assert.deepEqual(parseLazadaAmount('0.00'), { present: true, value: 0 });
    assert.deepEqual(parseLazadaAmount(undefined), { present: false, value: null });
    assert.deepEqual(parseLazadaAmount(''), { present: false, value: null });

    // Genuine 0 VND (100% voucher)
    const zeroVoucher = resolveLazadaMonetaryTotal('0.00', [
      {
        orderItemId: 'i0',
        orderId: '1',
        name: 'Gift',
        sku: 'GIFT_01',
        itemPrice: 50000,
        paidPrice: 0,
        hasExplicitPaidPrice: true,
        hasExplicitItemPrice: true,
        status: 'READY_TO_SHIP',
      },
    ]);
    assert.equal(zeroVoucher.verified, true);
    assert.equal(zeroVoucher.amount, 0);
    assert.equal(zeroVoucher.source, 'GENUINE_ZERO_VOUCHER');

    // Absent price -> priceVerified=false, preserves existing D1 price and adds blocker
    const sqlite = buildTestSqlite();
    await seedLazadaShop(sqlite);
    const orderSn = '534000000000004';
    seedLazadaOrder(sqlite, orderSn, 'READY_TO_SHIP', 123000, 1794600000000);

    const mockFetcher: typeof fetch = async (input) => {
      const urlStr = String(input);
      if (urlStr.includes('/order/get')) {
        return new Response(
          JSON.stringify({ code: '0', data: { order_id: Number(orderSn), statuses: ['ready_to_ship'], items_count: 1 } }),
          { status: 200 }
        );
      }
      if (urlStr.includes('/order/items/get')) {
        return new Response(
          JSON.stringify({
            code: '0',
            data: [{ order_item_id: 'i1', order_id: Number(orderSn), name: 'NoPriceItem', sku: 'NP_1', status: 'ready_to_ship' }],
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ code: '0', data: { module: [] } }), { status: 200 });
    };

    const res = await new LazadaOrderReconcilerService().reconcileOrders(createD1(sqlite), {
      shopId: lazadaShopId,
      authContext: makeAuthContext(),
      connector: new LazadaOmsConnector(mockFetcher),
      dryRun: false,
      orderSns: [orderSn],
      reason: 'TC-LZD-04 missing price preserves existing valid total',
    });

    assert.equal(res.samples[0].sourceTruthSummary.priceVerified, false);
    assert.equal(res.samples[0].after.totalAmount, 123000, 'Must preserve valid D1 total when provider omits price');

    // Genuine 0 VND 100%-voucher round-trip: D1 persist -> OrderService -> FE order-fulfillment.js MUST stay COMPLETE & actionable
    const voucherSn = '534000000000044';
    seedLazadaOrder(sqlite, voucherSn, 'UNVERIFIED_PENDING_ITEMS', 0, 1794600000000);
    const voucherMockFetcher: typeof fetch = async (input) => {
      const urlStr = String(input);
      if (urlStr.includes('/order/get')) {
        return new Response(
          JSON.stringify({ code: '0', data: { order_id: Number(voucherSn), statuses: ['ready_to_ship'], price: '0.00', items_count: 1 } }),
          { status: 200 }
        );
      }
      if (urlStr.includes('/order/items/get')) {
        return new Response(
          JSON.stringify({
            code: '0',
            data: [{ order_item_id: 'i_v0', order_id: Number(voucherSn), name: 'Voucher 100%', sku: 'VOUCHER_01', item_price: '175,000.00', paid_price: '0.00', status: 'ready_to_ship' }],
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ code: '0', result: { success: true, module: [] } }), { status: 200 });
    };
    const voucherRes = await new LazadaOrderReconcilerService().reconcileOrders(createD1(sqlite), {
      shopId: lazadaShopId,
      authContext: makeAuthContext(),
      connector: new LazadaOmsConnector(voucherMockFetcher),
      dryRun: false,
      orderSns: [voucherSn],
      reason: 'TC-LZD-04 genuine 0 VND voucher round-trip',
    });
    assert.equal(voucherRes.samples[0].sourceTruthSummary.priceSource, 'GENUINE_ZERO_VOUCHER');
    assert.equal(voucherRes.samples[0].after.totalAmount, 0);
    assert.equal(voucherRes.samples[0].items[0].price, 0, 'Must persist explicit paid_price=0 rather than item_price=175000');

    const d1Voucher = createD1(sqlite);
    const orderService = new OrderService();
    const voucherDetail = await orderService.getOrderDetail(d1Voucher, voucherSn, lazadaShopId);
    assert.ok(voucherDetail);
    assert.equal(voucherDetail.total_amount, 0);
    assert.equal(voucherDetail.items[0].price, 0);
    assert.equal(voucherDetail.data_integrity_status, 'COMPLETE');
    const voucherWhOk = await orderService.updateWarehouseStatus(d1Voucher, {
      orderSn: voucherSn,
      shopId: lazadaShopId,
      channel: 'lazada',
      newStatus: 'CHO_IN_DON',
      operatorId: 'op_1',
    });
    assert.equal(voucherWhOk, true, 'Verified 0 VND voucher order must NOT be blocked by updateWarehouseStatus');

    // Verify P2-2: cursor does NOT advance to local Date.now() when provider update_time is omitted
    const voucherCursor = sqlite
      .prepare("SELECT last_event_ts FROM order_event_cursors WHERE channel = 'lazada' AND shop_id = ? AND order_sn = ?")
      .get(lazadaShopId, voucherSn) as any;
    assert.ok(voucherCursor);
    assert.equal(voucherCursor.last_event_ts, 1794600000000);

    const feJs = readFileSync(FE_FULFILLMENT_JS_PATH, 'utf8');
    const winVoucher: any = { __OMIHUB_LIVE_STATE__: { orders: [] }, showToast: () => {} };
    const docVoucher: any = {
      readyState: 'complete',
      body: { appendChild: () => {} },
      addEventListener: () => {},
      getElementById: () => null,
      querySelectorAll: () => [],
      querySelector: () => null,
      createElement: (tag: string) => ({
        tagName: tag.toUpperCase(),
        style: {},
        innerHTML: '',
        id: '',
        setAttribute: () => {},
        getAttribute: () => null,
        remove: () => {},
      }),
    };
    const feVoucher = new Function('window', 'document', `${feJs}\nreturn { classify: window.classifyOrderDisplayState };`)(winVoucher, docVoucher);
    const clsVoucher = feVoucher.classify(voucherDetail);
    assert.equal(clsVoucher.isIncomplete, false);
    assert.equal(clsVoucher.canPrepare, true);

    // /api/webhooks/lazada comma-formatted monetary price parsing
    const r2 = createR2();
    const env = createTestEnv(sqlite, r2.bucket, false);
    const whBody = JSON.stringify({
      seller_id: lazadaShopId,
      message_type: 0,
      timestamp: 1800001000,
      data: {
        trade_order_id: '534000000000055',
        order_status: 'ready_to_ship',
        price: '175,000.00',
        created_at: '2026-11-20T05:00:00+07:00',
        status_update_time: 1800001000,
      },
    });
    const whSig = createHmac('sha256', lazadaSecret).update(`${partnerId}${whBody}`).digest('hex');
    const whRes = await app.fetch(
      new Request(`https://omihub.api/api/webhooks/lazada?shop_id=${lazadaShopId}&app_key=${partnerId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: whSig },
        body: whBody,
      }),
      env as any
    );
    assert.equal(whRes.status, 200);
    const whRow = sqlite.prepare('SELECT total_amount FROM orders WHERE order_sn = ?').get('534000000000055') as any;
    assert.equal(whRow.total_amount, 175000);
  });

  it('TC-LZD-05: falls back to batch /orders/items/get with exact numeric order_ids; preserves existing items when both fail', async () => {
    const sqlite = buildTestSqlite();
    await seedLazadaShop(sqlite);
    const d1 = createD1(sqlite);

    // Part A: /order/items/get errors twice -> batch /orders/items/get succeeds
    const orderSn = '534229326624099';
    seedLazadaOrder(sqlite, orderSn, 'READY_TO_SHIP', 0, 1794600000000);

    let capturedBatchOrderIds = '';
    const fallbackMockFetch: typeof fetch = async (input) => {
      const urlStr = String(input);
      if (urlStr.includes('/order/get')) {
        return new Response(
          JSON.stringify({ code: '0', data: { order_id: orderSn, statuses: ['shipped'], price: '89000', items_count: 1 } }),
          { status: 200 }
        );
      }
      if (urlStr.includes('/order/items/get')) {
        return new Response(JSON.stringify({ code: '500', message: 'Transient item endpoint error' }), { status: 500 });
      }
      if (urlStr.includes('/orders/items/get')) {
        capturedBatchOrderIds = new URL(urlStr).searchParams.get('order_ids') || '';
        return new Response(
          JSON.stringify({
            code: '0',
            data: [
              {
                order_id: orderSn,
                order_items: [
                  { order_item_id: 'b_1', order_id: orderSn, name: 'Batch Recovered SKU', sku: 'SKU_B1', paid_price: 89000, status: 'shipped' },
                ],
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ code: '0', data: { module: [] } }), { status: 200 });
    };

    const reconciler = new LazadaOrderReconcilerService();
    const resFallback = await reconciler.reconcileOrders(d1, {
      shopId: lazadaShopId,
      authContext: makeAuthContext(),
      connector: new LazadaOmsConnector(fallbackMockFetch),
      dryRun: false,
      orderSns: [orderSn],
      reason: 'TC-LZD-05 batch fallback recovery',
    });

    assert.equal(capturedBatchOrderIds, `[${orderSn}]`, 'Batch order_ids must format raw integer array without quotes');
    assert.equal(resFallback.repairedCount, 1);
    assert.equal(resFallback.samples[0].sourceTruthSummary.itemsEndpointUsed, '/orders/items/get');

    // Part B: both /order/items/get AND /orders/items/get fail -> blocker recorded & existing D1 item preserved
    const failSn = '534229326624100';
    seedLazadaOrder(sqlite, failSn, 'READY_TO_SHIP', 150000, 1794600000000);
    sqlite
      .prepare("INSERT INTO order_items (id, order_id, order_sn, sku, item_name, quantity, price, created_at) VALUES ('keep_1', 'ord_lazada_534229326624100', ?, 'KEEP_SKU', 'Keep Existing Item', 1, 150000, ?)")
      .run(failSn, Date.now());

    const bothFailFetch: typeof fetch = async (input) => {
      const urlStr = String(input);
      if (urlStr.includes('/order/get')) {
        return new Response(JSON.stringify({ code: '0', data: { order_id: failSn, statuses: ['ready_to_ship'], price: '150000', items_count: 1 } }), { status: 200 });
      }
      return new Response(JSON.stringify({ code: '503', message: 'Upstream Down' }), { status: 503 });
    };

    const resFail = await reconciler.reconcileOrders(d1, {
      shopId: lazadaShopId,
      authContext: makeAuthContext(),
      connector: new LazadaOmsConnector(bothFailFetch),
      dryRun: false,
      orderSns: [failSn],
      reason: 'TC-LZD-05 preserve valid existing items on failure',
    });

    assert.equal(resFail.repairedCount, 0);
    assert.ok(resFail.blockers.some((b) => b.orderSn === failSn && b.reason.includes('LAZADA_ITEMS_FETCH_FAILED')));
    const preservedItems = sqlite.prepare('SELECT COUNT(*) as cnt FROM order_items WHERE order_sn = ?').get(failSn) as any;
    assert.equal(preservedItems.cnt, 1, 'Existing valid order_items row must NEVER be wiped on API failure');
  });

  it('TC-LZD-06: aggregates multi-item split, mixed cancellation, return & non-active total calculation accurately', () => {
    const splitDelivered = resolveLazadaAggregateStatus({
      orderStatuses: ['ready_to_ship'],
      itemStatuses: ['canceled', 'delivered'],
    });
    assert.equal(splitDelivered.status, 'DELIVERED');
    assert.equal(splitDelivered.mixedItemStatuses, true);

    const splitShipped = resolveLazadaAggregateStatus({
      orderStatuses: ['shipped'],
      itemStatuses: ['delivered', 'shipped'],
    });
    assert.equal(splitShipped.status, 'SHIPPED');
    assert.equal(splitShipped.mixedItemStatuses, true);

    const partialReturn = resolveLazadaAggregateStatus({
      orderStatuses: ['shipped'],
      itemStatuses: ['shipped_back_success', 'delivered'],
    });
    assert.equal(partialReturn.status, 'RETURNED');

    const allCancelled = resolveLazadaAggregateStatus({
      orderStatuses: ['canceled'],
      itemStatuses: ['canceled', 'cancelled'],
    });
    assert.equal(allCancelled.status, 'CANCELLED');
    assert.equal(allCancelled.mixedItemStatuses, false);

    // Exclude canceled item from sum when active item exists
    const monetaryMixed = resolveLazadaMonetaryTotal(undefined, [
      { orderItemId: 'c1', orderId: '1', name: 'Cancelled', sku: 'S1', itemPrice: 50000, paidPrice: 50000, hasExplicitPaidPrice: true, status: 'CANCELED' },
      { orderItemId: 'd1', orderId: '1', name: 'Delivered', sku: 'S2', itemPrice: 90000, paidPrice: 85000, hasExplicitPaidPrice: true, status: 'DELIVERED' },
    ]);
    assert.equal(monetaryMixed.verified, true);
    assert.equal(monetaryMixed.amount, 85000);
  });

  it('TC-LZD-07: trace milestones distinguish handover vs tracking assignment, and block backward status regression', async () => {
    // Nested LazOP trace upgrade READY_TO_SHIP -> SHIPPED / DELIVERED
    const handedOver = resolveLazadaAggregateStatus({
      orderStatuses: ['ready_to_ship'],
      itemStatuses: ['ready_to_ship'],
      traceMilestones: [{ event: 'Parcel has been picked up by J&T Express', code: 'PICKED_UP', time: '2026-11-22 10:00:00' }],
    });
    assert.equal(handedOver.status, 'SHIPPED');
    assert.equal(handedOver.traceHandoverEvidence, 'HANDOVER_PROOF');

    const deliveredTrace = resolveLazadaAggregateStatus({
      orderStatuses: ['shipped'],
      itemStatuses: ['ready_to_ship'],
      traceMilestones: [{ event: 'Giao hàng thành công bởi bưu tá', code: 'DELIVERED', time: '2026-11-23 15:00:00' }],
    });
    assert.equal(deliveredTrace.status, 'DELIVERED');
    assert.equal(deliveredTrace.traceHandoverEvidence, 'DELIVERED_PROOF');

    // Non-regression: D1 order already DELIVERED must NEVER regress to READY_TO_SHIP even on stale provider status
    const sqlite = buildTestSqlite();
    await seedLazadaShop(sqlite);
    const delivSn = '534427514747999';
    seedLazadaOrder(sqlite, delivSn, 'DELIVERED', 50000, 1795313551000, 'JNT999', 'J&T VN');
    sqlite
      .prepare("INSERT INTO order_items (id, order_id, order_sn, sku, item_name, quantity, price, created_at) VALUES ('it_d1', 'ord_lazada_534427514747999', ?, 'SKU_D', 'Delivered Item', 1, 50000, ?)")
      .run(delivSn, Date.now());

    const staleMockFetch: typeof fetch = async (input) => {
      const urlStr = String(input);
      if (urlStr.includes('/order/get')) {
        return new Response(
          JSON.stringify({ code: '0', data: { order_id: delivSn, statuses: ['ready_to_ship'], price: '50000', items_count: 1 } }),
          { status: 200 }
        );
      }
      if (urlStr.includes('/order/items/get')) {
        return new Response(
          JSON.stringify({
            code: '0',
            data: [{ order_item_id: 'i_d1', order_id: delivSn, name: 'Delivered Item', sku: 'SKU_D', paid_price: 50000, status: 'ready_to_ship' }],
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ code: '0', data: { module: [] } }), { status: 200 });
    };

    const res = await new LazadaOrderReconcilerService().reconcileOrders(createD1(sqlite), {
      shopId: lazadaShopId,
      authContext: makeAuthContext(),
      connector: new LazadaOmsConnector(staleMockFetch),
      dryRun: false,
      orderSns: [delivSn],
      reason: 'TC-LZD-07 non-regression guard',
    });

    const dbRow = sqlite.prepare('SELECT status FROM orders WHERE order_sn = ?').get(delivSn) as any;
    assert.equal(dbRow.status, 'DELIVERED', 'Verified DELIVERED order must NEVER regress to READY_TO_SHIP');
    assert.ok(res.blockers.some((b) => b.reason.includes('STATUS_REGRESSION_BLOCKED')));

    // Verify LazOP result.module envelope, camelCase ofcPackageIdList query param, and 'undelivered' non-delivery guard
    assert.equal(classifyLazadaTraceHandover([{ event: 'Parcel undelivered by courier', code: 'UNDELIVERED' }]), 'NO_HANDOVER');

    const traceUrls: string[] = [];
    const resultEnvelopeFetch: typeof fetch = async (input) => {
      const urlStr = String(input);
      if (urlStr.includes('/order/get')) {
        return new Response(
          JSON.stringify({ code: '0', data: { order_id: '534427514748001', statuses: ['ready_to_ship'], price: '236000', items_count: 1 } }),
          { status: 200 }
        );
      }
      if (urlStr.includes('/order/items/get')) {
        return new Response(
          JSON.stringify({
            code: '0',
            data: [{ order_item_id: 'i_env1', order_id: '534427514748001', sku: 'SKU_ENV', name: 'Env Item', paid_price: 236000, status: 'ready_to_ship', package_id: 'FP_PKG_7788' }],
          }),
          { status: 200 }
        );
      }
      if (urlStr.includes('/logistic/order/trace')) {
        traceUrls.push(urlStr);
        return new Response(
          JSON.stringify({
            code: '0',
            result: {
              success: true,
              module: [
                {
                  package_detail_info_list: [
                    {
                      logistic_detail_info_list: [
                        { title: 'Delivered', description: 'Giao hàng thành công', status_code: 'DELIVERED', event_time: '2026-11-23 16:00:00' },
                      ],
                    },
                  ],
                },
              ],
            },
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    };
    const envDetail = await new LazadaOmsConnector(resultEnvelopeFetch).fetchOrderFullDetail(makeAuthContext(), '534427514748001');
    assert.equal(envDetail.traceFetchStatus, 'VERIFIED');
    assert.equal(envDetail.traceHandoverEvidence, 'DELIVERED_PROOF');
    assert.equal(envDetail.status, 'DELIVERED');
    assert.ok(traceUrls.some((u) => u.includes('ofcPackageIdList=')), 'Trace query MUST use camelCase ofcPackageIdList');
    assert.equal(traceUrls.some((u) => u.includes('ofc_package_id_list=')), false, 'Trace query must NOT send snake_case ofc_package_id_list');
  });

  it('TC-LZD-08: rejects cross-shop 403, CSKH RBAC 403, >15 bounded batch 400, and makes zero inventory/ship writes', async () => {
    const sqlite = buildTestSqlite();
    const r2 = createR2();
    const env = createTestEnv(sqlite, r2.bucket, true);
    await seedLazadaShop(sqlite, lazadaShopId);
    await seedLazadaShop(sqlite, '999888777');

    // Foreign shop owns 534000999
    seedLazadaOrder(sqlite, '534000999', 'READY_TO_SHIP', 0, 1794600000000, null, null, 'CHO_XAC_NHAN', '999888777');
    sqlite.prepare("INSERT INTO inventory (id, sku, product_name, stock_quantity, reserved_quantity, updated_at) VALUES ('inv_1', 'SKU_INV', 'Test', 42, 3, ?)").run(Date.now());

    const reconciler = new LazadaOrderReconcilerService();
    let vendorCalls = 0;
    const spyConnector = new LazadaOmsConnector(async () => {
      vendorCalls++;
      return new Response('{}', { status: 500 });
    });

    await assert.rejects(
      () =>
        reconciler.reconcileOrders(env.DB, {
          shopId: lazadaShopId,
          authContext: makeAuthContext(),
          connector: spyConnector,
          dryRun: true,
          orderSns: ['534000999'],
        }),
      (err: any) => err instanceof LazadaOrderReconcileError && err.httpStatus === 403 && err.code === 'FORBIDDEN_CROSS_SHOP_ORDER'
    );
    assert.equal(vendorCalls, 0, 'Cross-shop rejection must fail BEFORE calling Lazada API');

    // Bounded batch limit > 15
    await assert.rejects(
      () =>
        reconciler.reconcileOrders(env.DB, {
          shopId: lazadaShopId,
          authContext: makeAuthContext(),
          connector: spyConnector,
          dryRun: true,
          orderSns: Array.from({ length: 16 }, (_, i) => `5340000${i}`),
        }),
      (err: any) => err instanceof LazadaOrderReconcileError && err.httpStatus === 400 && err.code === 'BOUNDED_BATCH_LIMIT_EXCEEDED'
    );

    // RBAC rejects CSKH role with 403
    const staffAuth = new StaffAuthService(jwtSecret);
    const cskhToken = await staffAuth.issueJwt({
      id: 'staff_cskh',
      email: 'cskh@omihub.vn',
      fullName: 'CSKH',
      role: 'CSKH',
      allowedShopIds: [lazadaShopId],
      status: 'ACTIVE',
      createdAt: Date.now(),
    });
    const rbcRes = await app.fetch(
      new Request('https://omihub.api/api/v1/orders/reconcile-lazada', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cskhToken}` },
        body: JSON.stringify({ shopId: lazadaShopId, dryRun: true }),
      }),
      env as any
    );
    assert.equal(rbcRes.status, 403);

    const invRow = sqlite.prepare("SELECT stock_quantity, reserved_quantity FROM inventory WHERE sku = 'SKU_INV'").get() as any;
    assert.equal(invRow.stock_quantity, 42);
    assert.equal(invRow.reserved_quantity, 3);
  });

  it('TC-LZD-09: backend OrderService & FE order-fulfillment.js block prepare/print/warehouse progress on incomplete orders', async () => {
    const sqlite = buildTestSqlite();
    const d1 = createD1(sqlite);
    const orderService = new OrderService();

    // Seed broken Lazada order (0 items, 0 total, status READY_TO_SHIP)
    seedLazadaOrder(sqlite, '534229326624030', 'READY_TO_SHIP', 0, 1794666983000);
    // Seed unverified status order
    seedLazadaOrder(sqlite, '534229326624031', 'UNVERIFIED_PENDING_ITEMS', 50000, 1794666983000);

    let vendorShipCalled = false;
    const registry = new ConnectorRegistry();
    registry.register({
      manifest: { channelId: 'lazada', displayName: 'Lazada', category: 'marketplace', supportsWebhook: true, supportsInventoryPush: true, enabledByDefault: true },
      async arrangeShipment() {
        vendorShipCalled = true;
        return { success: true, orderSn: 'x', trackingNumber: 'BAD', carrier: 'LEX', labelAvailable: true };
      },
      async fetchOrders() { return { orders: [], hasMore: false }; },
      async pushInventory() { return { successCount: 0, failedCount: 0 }; },
      async healthCheck() { return { channelId: 'lazada', healthy: true, checkedAtIso: new Date().toISOString() }; },
    } as any);

    const arrRes = await orderService.batchArrangeShipment(d1, registry, {
      shopId: lazadaShopId,
      channelId: 'lazada',
      orderSns: ['534229326624030', '534229326624031'],
      authContext: makeAuthContext(),
      operatorId: 'op_1',
    });
    assert.equal(vendorShipCalled, false, 'Backend MUST NEVER call vendor arrangeShipment for incomplete orders');
    assert.equal(arrRes.succeeded.length, 0);
    assert.equal(arrRes.failed.length, 2);
    assert.ok(arrRes.failed.every((f) => f.reason.startsWith('ORDER_INCOMPLETE_UNVERIFIED')));

    const whOk = await orderService.updateWarehouseStatus(d1, {
      orderSn: '534229326624030',
      shopId: lazadaShopId,
      channel: 'lazada',
      newStatus: 'CHO_IN_DON',
      operatorId: 'op_1',
    });
    assert.equal(whOk, false, 'Backend updateWarehouseStatus must block moving incomplete order into CHO_IN_DON');

    // Frontend order-fulfillment.js contract check
    const feJs = readFileSync(FE_FULFILLMENT_JS_PATH, 'utf8');
    const win: any = { __OMIHUB_LIVE_STATE__: { orders: [] }, showToast: () => {} };
    const doc: any = {
      readyState: 'complete',
      body: { appendChild: () => {} },
      addEventListener: () => {},
      getElementById: () => null,
      querySelectorAll: () => [],
      querySelector: () => null,
      createElement: (tag: string) => ({
        tagName: tag.toUpperCase(),
        style: {},
        innerHTML: '',
        id: '',
        setAttribute: () => {},
        getAttribute: () => null,
        remove: () => {},
      }),
    };
    const feApi = new Function('window', 'document', `${feJs}\nreturn { classify: window.classifyOrderDisplayState, isOrderIncomplete: window.isOrderIncomplete, singlePrepare: window.singlePrepareOrder };`)(win, doc);

    const clsEmpty = feApi.classify({ order_sn: '534229326624030', channel: 'lazada', status: 'READY_TO_SHIP', warehouse_status: 'CHO_XAC_NHAN', total_amount: 0, items: [] });
    assert.equal(clsEmpty.isIncomplete, true);
    assert.equal(clsEmpty.canPrepare, false);
    assert.equal(clsEmpty.canPrint, false);
    assert.ok(clsEmpty.statusBadge.includes('Chưa đủ dữ liệu'));

    const clsZeroMismatch = feApi.classify({
      order_sn: '534330517695741',
      channel: 'lazada',
      status: 'READY_TO_SHIP',
      warehouse_status: 'CHO_XAC_NHAN',
      total_amount: 0,
      tracking_number: 'JNTMP0043814597VNA',
      items: [{ sku: 'YUHAO', price: 175000, quantity: 1 }],
    });
    assert.equal(clsZeroMismatch.isIncomplete, true);
    assert.equal(clsZeroMismatch.canPrepare, false);
    assert.equal(clsZeroMismatch.canPrint, false);
    assert.ok(clsZeroMismatch.statusBadge.includes('Lệch tổng tiền Core'));
  });

  it('TC-LZD-10: CronReconciler pulls update_after for older Lazada orders, avoids fake LEX carrier, and enriches 0-item same-ts cursors', async () => {
    const sqlite = buildTestSqlite();
    const r2 = createR2();
    await seedLazadaShop(sqlite);
    const d1 = createD1(sqlite);

    // 1. Ingest skeleton webhook at ts=1800001000000 with 0 items & unverified status/price=0
    const tsIso = new Date(1800001000000).toISOString();
    const ingestion = new WebhookIngestionService();
    const first = await ingestion.ingestOrderWebhook(
      r2.bucket,
      d1,
      JSON.stringify({ seller_id: lazadaShopId, trade_order_id: '534000111222', order_status: 'UNVERIFIED_STATUS' }),
      {
        orderSn: '534000111222',
        channel: 'lazada',
        shopId: lazadaShopId,
        status: 'UNVERIFIED_STATUS',
        providerCreatedAt: '2026-11-10T05:00:00+07:00',
        providerEventTimestamp: tsIso,
      },
      { skipIfUnchanged: true, ingestSource: 'external_webhook' }
    );
    assert.equal(first.action, 'APPLY_NEW');

    // 2. LazadaOmsConnector.fetchOrders with update_after AND zero items without shipment_provider must NOT invent LEX
    const sawUpdateAfterUrls: string[] = [];
    const cronMockFetch: typeof fetch = async (input) => {
      const urlStr = String(input);
      if (urlStr.includes('/orders/get')) {
        sawUpdateAfterUrls.push(urlStr);
        return new Response(
          JSON.stringify({
            code: '0',
            data: {
              countTotal: 1,
              orders: [
                {
                  order_id: 534000111222,
                  statuses: ['ready_to_ship'],
                  price: '199000.00',
                  created_at: '2026-11-10T05:00:00+07:00',
                  updated_at: tsIso, // SAME timestamp!
                  items_count: 1,
                },
              ],
            },
          }),
          { status: 200 }
        );
      }
      if (urlStr.includes('/orders/items/get')) {
        return new Response(
          JSON.stringify({
            code: '0',
            data: [
              {
                order_id: 534000111222,
                order_items: [
                  { order_item_id: 'i_enr_1', order_id: 534000111222, sku: 'ENR_1', name: 'Enriched Item', paid_price: 199000, status: 'ready_to_ship' },
                ],
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    };

    const connector = new LazadaOmsConnector(cronMockFetch);
    const registry = new ConnectorRegistry();
    registry.register(connector);

    const cron = new CronReconcilerService(ingestion);
    const report = await cron.runCycle({
      db: d1,
      bucket: r2.bucket,
      registry,
      masterEncryptionKey: masterKey,
    });

    assert.equal(report.errorCount, 0);
    assert.equal(report.totalOrdersSynced, 1, 'Same-ts enrichment must upgrade skeleton order instead of blocking as ACK_CONFLICT_SKIPPED');
    assert.ok(sawUpdateAfterUrls.some((u) => u.includes('update_after=')), 'Lazada cron must call /orders/get with update_after');

    const enrichedRow = sqlite
      .prepare('SELECT status, total_amount, shipping_carrier FROM orders WHERE order_sn = ?')
      .get('534000111222') as any;
    assert.equal(enrichedRow.status, 'READY_TO_SHIP');
    assert.equal(enrichedRow.total_amount, 199000);
    assert.equal(enrichedRow.shipping_carrier, null, 'Must NEVER invent Lazada Express (LEX) when provider omitted carrier');

    const enrichedItems = sqlite.prepare('SELECT COUNT(*) as cnt FROM order_items WHERE order_sn = ?').get('534000111222') as any;
    assert.equal(enrichedItems.cnt, 1);
  });
});
