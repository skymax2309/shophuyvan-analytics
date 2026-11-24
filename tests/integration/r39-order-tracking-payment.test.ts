import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { app } from '../../services/app/src/index.ts';
import { ShopCredentialsService } from '../../services/app/src/modules/auth/shop-credentials.service.ts';
import { StaffAuthService } from '../../services/app/src/modules/auth/staff-auth.service.ts';
import { ShopeeConnector } from '../../services/app/src/modules/channels/shopee/shopee.connector.ts';
import { LazadaOmsConnector } from '../../services/app/src/modules/channels/lazada/lazada.connector.ts';
import {
  mapSellerCenterPageToVerifiedCoreOrders,
  parseSellerCenterOrderPage,
} from '../../services/app/src/modules/channels/tiktok/tiktok-seller-private-readmodel.ts';
import {
  invalidateOrdersSchemaCache,
  isFabricatedTrackingNumber,
  isGenuineCarrierTracking,
  isShopeePackageNumber,
  normalizeOrderPaymentMetadata,
} from '../../services/app/src/modules/orders/order-metadata.util.ts';
import { OrderService } from '../../services/app/src/modules/orders/order.service.ts';
import { WebhookIngestionService } from '../../services/app/src/modules/channels/webhook-ingestion.service.ts';
import { CronReconcilerService } from '../../services/app/src/modules/ops/cron-reconciler.service.ts';
import { ConnectorRegistry } from '../../services/app/src/core/connector-registry.ts';
import type { ChannelAuthContext, ShopAppCredentials } from '../../packages/contracts/channel-connector.contract.ts';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';

const MIGRATIONS_DIR = path.resolve(import.meta.dirname, '../../services/app/migrations');
const FE_FULFILLMENT_JS_PATH = path.resolve(import.meta.dirname, '../../apps/fe/js/orders/order-fulfillment.js');
const MASTER_KEY = 'r39-trk-pay-master-key-32-chars!!';
const JWT_SECRET = 'r39-trk-pay-jwt-secret-32-chars!!';

const BASE_MIGRATIONS = [
  '0001_initial_schema.sql',
  '0002_saas_modules_schema.sql',
  '0003_schema_fixes.sql',
  '0004_oauth_sessions.sql',
  '0005_marketplace_apps.sql',
  '0006_packing_proof_index.sql',
  '0007_d1_quota_indexes.sql',
  '0008_order_event_sequencing.sql',
  '0009_sales_inventory_tiktok_bridge.sql',
  '0010_owner_access_and_archive.sql',
];

function buildSqlite(with0011: boolean): DatabaseSync {
  const sqlite = new DatabaseSync(':memory:');
  const files = with0011 ? [...BASE_MIGRATIONS, '0011_order_tracking_payment.sql'] : BASE_MIGRATIONS;
  for (const file of files) {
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
    id: 'staff_owner_r39',
    email: 'owner.r39@shophuyvan.test',
    fullName: 'R39 Owner Admin',
    role: 'ADMIN',
    allowedShopIds: ['*'],
    status: 'ACTIVE',
    createdAt: Date.now(),
  });
}

function signShopeeWebhook(secret: string, webhookUrl: string, rawBody: string): string {
  return crypto.createHmac('sha256', secret).update(`${webhookUrl}|${rawBody}`).digest('hex');
}

function makeShopeeCreds(shopId: string): ShopAppCredentials {
  return {
    channelId: 'shopee',
    shopId,
    environment: 'live',
    partnerId: '2032909',
    partnerKey: 'shopee_partner_key_r39',
    redirectUrl: 'https://omihub.pages.dev/api/v1/auth/callback/shopee',
  };
}

function makeLazadaCreds(shopId: string): ShopAppCredentials {
  return {
    channelId: 'lazada',
    shopId,
    environment: 'live',
    appKey: '135731',
    appSecret: 'lazada_app_secret_r39',
    redirectUrl: 'https://omihub.pages.dev/api/v1/auth/callback/lazada',
  };
}

describe('R39 Order Tracking Number & 3-Channel Payment Method Suite', () => {
  it('TC-R39-TP-01: ShopeeConnector separates package_number from tracking_number, strips cod from optional_fields, and caches genuine tracking', async () => {
    const calls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      calls.push(url);
      if (url.includes('/api/v2/order/get_order_list')) {
        return new Response(
          JSON.stringify({
            error: '',
            message: '',
            response: { more: false, order_list: [{ order_sn: '2611231XU9TD80' }] },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/api/v2/order/get_order_detail')) {
        const parsedUrl = new URL(url);
        const fields = (parsedUrl.searchParams.get('response_optional_fields') || '').split(',');
        assert.ok(fields.includes('payment_method'), 'response_optional_fields must request payment_method');
        assert.ok(fields.includes('pay_time'), 'response_optional_fields must request pay_time');
        assert.ok(!fields.includes('cod'), 'cod is a Shopee base field and must NEVER be placed in response_optional_fields');
        return new Response(
          JSON.stringify({
            error: '',
            message: '',
            response: {
              order_list: [
                {
                  order_sn: '2611231XU9TD80',
                  order_status: 'SHIPPED',
                  currency: 'VND',
                  total_amount: 159000,
                  cod: true,
                  payment_method: 'Cash on Delivery',
                  pay_time: 0,
                  buyer_username: 'khach_test',
                  shipping_carrier: 'SPX Express',
                  create_time: 1795368289,
                  update_time: 1795369000,
                  package_list: [{ package_number: 'OFG249067487217585', shipping_carrier: 'SPX Express' }],
                  item_list: [{ item_id: 111, model_sku: 'SKU-1', item_name: 'Den Pin', model_quantity_purchased: 1, model_discounted_price: 159000 }],
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/api/v2/logistics/get_tracking_number')) {
        const u = new URL(url);
        assert.equal(u.searchParams.get('order_sn'), '2611231XU9TD80');
        assert.equal(u.searchParams.get('package_number'), 'OFG249067487217585');
        return new Response(
          JSON.stringify({
            error: '',
            message: '',
            response: { tracking_number: 'SPXVN06609593380B' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ error: 'UNEXPECTED', url }), { status: 400 });
    };

    const connector = new ShopeeConnector(mockFetch, async () => {});
    const auth: ChannelAuthContext = {
      tenantId: 'inhouse',
      shopId: '178449745',
      channelId: 'shopee',
      credentials: makeShopeeCreds('178449745'),
      tokens: { accessToken: 'tok_178449745', refreshToken: 'ref_178449745', expiresAtEpochMs: Date.now() + 3600_000 },
    };

    const page1 = await connector.fetchOrders(auth, { pageSize: 20 });
    assert.equal(page1.orders.length, 1);
    const ord = page1.orders[0];
    assert.equal(ord.trackingNumber, 'SPXVN06609593380B');
    assert.equal(ord.packageNumber, 'OFG249067487217585');
    assert.equal(ord.paymentMethod, 'COD');
    assert.equal(ord.paymentMethodRaw, 'Cash on Delivery');
    assert.equal(ord.paymentStatus, 'COD');

    // Second fetch with existingTrackingByOrderSn cache must NOT call get_tracking_number again
    const beforeCachedCalls = calls.length;
    const page2 = await connector.fetchOrders(auth, {
      pageSize: 20,
      existingTrackingByOrderSn: { '2611231XU9TD80': 'SPXVN06609593380B' },
    });
    assert.equal(page2.orders[0].trackingNumber, 'SPXVN06609593380B');
    const newTrackCalls = calls.slice(beforeCachedCalls).filter((c) => c.includes('/get_tracking_number'));
    assert.equal(newTrackCalls.length, 0);
  });

  it('TC-R39-TP-02: ShopeeConnector handles split packages, empty tracking, 429 retry, empty package_number omission, and zero fake SPX+orderSn in arrangeShipment', async () => {
    let track429Count = 0;
    const seenUrls: string[] = [];
    const sleeps: number[] = [];

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      seenUrls.push(url);
      if (url.includes('/api/v2/order/get_order_list')) {
        return new Response(
          JSON.stringify({
            error: '',
            message: '',
            response: { more: false, order_list: [{ order_sn: 'SPLIT_ORD_01' }, { order_sn: 'PENDING_TRK_02' }] },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/api/v2/order/get_order_detail')) {
        return new Response(
          JSON.stringify({
            error: '',
            message: '',
            response: {
              order_list: [
                {
                  order_sn: 'SPLIT_ORD_01',
                  order_status: 'SHIPPED',
                  currency: 'VND',
                  total_amount: 500000,
                  cod: false,
                  payment_method: 'ShopeePay',
                  pay_time: 1795368500,
                  shipping_carrier: 'SPX Express',
                  create_time: 1795368000,
                  update_time: 1795368600,
                  package_list: [
                    { package_number: 'OFG_SPLIT_1', shipping_carrier: 'SPX Express' },
                    { package_number: 'OFG_SPLIT_2', shipping_carrier: 'SPX Express' },
                  ],
                  item_list: [],
                },
                {
                  order_sn: 'PENDING_TRK_02',
                  order_status: 'READY_TO_SHIP',
                  currency: 'VND',
                  total_amount: 120000,
                  cod: false,
                  payment_method: '',
                  pay_time: 0,
                  shipping_carrier: 'GHN',
                  create_time: 1795368000,
                  update_time: 1795368600,
                  package_list: [],
                  item_list: [],
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/api/v2/logistics/get_tracking_number')) {
        const u = new URL(url);
        const sn = u.searchParams.get('order_sn');
        const pkg = u.searchParams.get('package_number');
        if (sn === 'SPLIT_ORD_01' && pkg === 'OFG_SPLIT_1') {
          track429Count++;
          if (track429Count === 1) {
            return new Response(JSON.stringify({ error: 'error_rate_limit', message: 'Too many requests' }), {
              status: 429,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          return new Response(JSON.stringify({ error: '', response: { tracking_number: 'SPXVN_SPLIT_A' } }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (sn === 'SPLIT_ORD_01' && pkg === 'OFG_SPLIT_2') {
          return new Response(JSON.stringify({ error: '', response: { tracking_number: 'SPXVN_SPLIT_B' } }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (sn === 'PENDING_TRK_02' || sn === 'ARRANGE_PENDING_03') {
          assert.equal(u.searchParams.has('package_number'), false, 'Empty package_number must be omitted from query params');
          return new Response(JSON.stringify({ error: '', response: { tracking_number: '' } }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
      }
      if (url.includes('/api/v2/logistics/ship_order')) {
        return new Response(JSON.stringify({ error: '', response: {} }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ error: 'UNEXPECTED', url }), { status: 400 });
    };

    const connector = new ShopeeConnector(mockFetch, async (ms) => {
      sleeps.push(ms);
    });
    const auth: ChannelAuthContext = {
      tenantId: 'inhouse',
      shopId: '178449745',
      channelId: 'shopee',
      credentials: makeShopeeCreds('178449745'),
      tokens: { accessToken: 'tok_178449745', refreshToken: 'ref_178449745', expiresAtEpochMs: Date.now() + 3600_000 },
    };

    const page = await connector.fetchOrders(auth, { pageSize: 20 });
    assert.equal(sleeps.length, 1, 'HTTP 429 must trigger bounded backoff retry');
    assert.equal(page.orders[0].trackingNumber, 'SPXVN_SPLIT_A, SPXVN_SPLIT_B');
    assert.equal(page.orders[0].packages?.length, 2);
    assert.equal(page.orders[0].paymentMethod, 'ShopeePay');
    assert.equal(page.orders[0].paymentStatus, 'PAID');

    assert.equal(page.orders[1].trackingNumber, undefined, 'Empty tracking must stay undefined, never OFG/fake');
    assert.equal(page.orders[1].paymentMethod, undefined, 'Missing Shopee payment_method + cod=false must NEVER fabricate COD');
    assert.equal(page.orders[1].paymentStatus, 'UNKNOWN');

    const arranged = await connector.arrangeShipment(auth, { orderSn: 'ARRANGE_PENDING_03' });
    assert.equal(arranged.success, true);
    assert.equal(arranged.trackingNumber, '', 'arrangeShipment must NEVER fabricate SPX+orderSn');
    assert.equal(arranged.labelAvailable, false);
  });

  it('TC-R39-TP-03: Payment normalization & TikTok Seller Center readmodel extract COD/prepaid/package_id without fabricating COD', () => {
    assert.equal(isShopeePackageNumber('OFG249067487217585'), true);
    assert.equal(isShopeePackageNumber('SPXVN06609593380B'), false);
    assert.equal(isFabricatedTrackingNumber('SPX2611231XU9TD80', '2611231XU9TD80'), true);
    assert.equal(isGenuineCarrierTracking('SPXVN06609593380B', '2611231XU9TD80'), true);
    assert.equal(isGenuineCarrierTracking('OFG249067487217585', '2611231XU9TD80'), false);

    assert.deepEqual(
      normalizeOrderPaymentMetadata({ paymentMethodRaw: '', codFlag: true, orderStatus: 'SHIPPED' }),
      { paymentMethod: 'COD', paymentMethodRaw: 'cod=true', paymentStatus: 'COD' }
    );
    assert.deepEqual(
      normalizeOrderPaymentMetadata({ paymentMethodRaw: 'MIXED_CARD', codFlag: false, orderStatus: 'SHIPPED' }),
      { paymentMethod: 'Thẻ tín dụng / ghi nợ', paymentMethodRaw: 'MIXED_CARD', paymentStatus: 'PAID' }
    );
    assert.deepEqual(
      normalizeOrderPaymentMetadata({ paymentMethodRaw: 'PENDING_PAYMENT', orderStatus: 'READY_TO_SHIP' }),
      { paymentMethodRaw: 'PENDING_PAYMENT', paymentStatus: 'UNPAID' }
    );
    assert.deepEqual(
      normalizeOrderPaymentMetadata({ paymentMethodRaw: 'TBD', orderStatus: 'SHIPPED' }),
      { paymentMethodRaw: 'TBD', paymentStatus: 'UNKNOWN' }
    );
    assert.deepEqual(
      normalizeOrderPaymentMetadata({ paymentMethodRaw: '', codFlag: null, payTimeRaw: null, orderStatus: 'SHIPPED' }),
      { paymentStatus: 'UNKNOWN' }
    );

    const sellerId = '7494533412491856679';
    const rawPage = {
      code: 0,
      data: {
        total_count: 2,
        has_more: false,
        main_orders: [
          {
            main_order_id: '587777000111222',
            trade_order_module: {
              create_time: '1795400000',
              update_time: '1795410000',
              pay_method: 'Thanh toán khi giao hàng',
              payment_time: '0',
            },
            order_status_module: [{ order_line_id: '1', main_order_status: 102, main_sub_order_status: 305, sku_display_status: 121 }],
            fulfillment_module: [{ fulfillment_status_v2: 15000 }],
            delivery_module: [{ package_sub_status: 15000, last_tracking_no: 'JNT8899001122' }],
            fulfill_unit_id_mapper: [{ fulfill_unit_id: 'fu_1', package_id: '579888777666' }],
            sku_module: [{ sku_id: 'sku1', product_id: 'p1', seller_sku_name: 'K259', product_name: 'SP1', sku_name: 'Mac dinh', quantity: 1, sku_unit_price: { price_val: '150000', currency: 'VND' }, sku_total_price: { price_val: '150000', currency: 'VND' } }],
          },
          {
            main_order_id: '587777000111333',
            trade_order_module: {
              create_time: '1795400000',
              update_time: '1795410000',
            },
            order_status_module: [{ order_line_id: '2', main_order_status: 102, main_sub_order_status: 310, sku_display_status: 122 }],
            fulfillment_module: [{ fulfillment_status_v2: 17000 }],
            delivery_module: [{ package_sub_status: 17000, last_tracking_no: '' }],
            sku_module: [{ sku_id: 'sku2', product_id: 'p2', seller_sku_name: 'K260', product_name: 'SP2', sku_name: 'Mac dinh', quantity: 1, sku_unit_price: { price_val: '200000', currency: 'VND' }, sku_total_price: { price_val: '200000', currency: 'VND' } }],
          },
        ],
      },
    };
    const parsedPage = parseSellerCenterOrderPage(rawPage, sellerId, [sellerId]);
    const mapped = mapSellerCenterPageToVerifiedCoreOrders(parsedPage, sellerId);
    assert.equal(mapped.verifiedOrders.length, 2);
    assert.equal(mapped.verifiedOrders[0].packageNumber, '579888777666');
    assert.equal(mapped.verifiedOrders[0].paymentMethod, 'COD');
    assert.equal(mapped.verifiedOrders[0].paymentMethodRaw, 'Thanh toán khi giao hàng');
    assert.equal(mapped.verifiedOrders[0].paymentStatus, 'COD');
    assert.equal(mapped.verifiedOrders[0].trackingNumber, 'JNT8899001122');

    assert.equal(mapped.verifiedOrders[1].paymentMethod, undefined, 'TikTok without pay_method must stay undefined');
    assert.equal(mapped.verifiedOrders[1].paymentStatus, 'UNKNOWN');
    assert.equal(mapped.verifiedOrders[1].trackingNumber, undefined);
  });

  it('TC-R39-TP-04: Pre-0011 (17-col) schema works cleanly without SQL errors, preserves cron zero-write, repairs OFG -> SPXVN, and guards invariants', async () => {
    const sqlite = buildSqlite(false);
    invalidateOrdersSchemaCache();
    const { bucket, putCalls } = (() => {
      const store = new Map<string, string>();
      let puts = 0;
      const b = {
        async put(k: string, v: string) {
          puts++;
          store.set(k, v);
          return { key: k } as any;
        },
        async get(k: string) {
          const val = store.get(k);
          return val !== undefined ? ({ async text() { return val; } } as any) : null;
        },
        async delete(k: string) {
          store.delete(k);
        },
      } as unknown as R2Bucket;
      return { bucket: b, get putCalls() { return puts; } };
    })();

    const env = createEnv(sqlite, bucket);
    const credService = new ShopCredentialsService(MASTER_KEY);
    await credService.upsertShop(env.DB, {
      id: 'shop_178449745',
      channel: 'shopee',
      shop_id: '178449745',
      shop_name: 'Shopee Test R39',
      app_category: 'inhouse',
      partner_id: '2032909',
      partner_key: 'shopee_partner_key_r39',
      access_token: 'tok_178449745',
      refresh_token: 'ref_178449745',
      token_expire_at: Date.now() + 3600_000,
    });

    // Seed corrupted Shopee OFG order, cancelled OFG order, genuine order, and cross-shop order
    const created1 = 1795368289156;
    sqlite.prepare(
      `INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, buyer_name, tracking_number, shipping_carrier, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run('ord_shp_1', '178449745', '2611231XU9TD80', 'shopee', 'SHIPPED', 'CHO_XAC_NHAN', 159000, 'VND', 'buyer1', 'OFG249067487217585', 'SPX Express', created1, created1);
    sqlite.prepare(
      `INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, buyer_name, tracking_number, shipping_carrier, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run('ord_shp_cancel', '178449745', '261123CANCEL99', 'shopee', 'CANCELLED', 'CHO_XAC_NHAN', 99000, 'VND', 'buyer2', 'OFG999000111222', 'SPX Express', created1, created1);
    sqlite.prepare(
      `INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, buyer_name, tracking_number, shipping_carrier, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run('ord_shp_good', '178449745', '261123GOOD888', 'shopee', 'SHIPPED', 'CHO_DONG_GOI', 250000, 'VND', 'buyer3', 'SPXVN_EXISTING_REAL', 'SPX Express', created1, created1);
    sqlite.prepare(
      `INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, buyer_name, tracking_number, shipping_carrier, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run('ord_other_shop', '170044686', '261123OTHER777', 'shopee', 'SHIPPED', 'CHO_XAC_NHAN', 100000, 'VND', 'buyer4', 'OFG777', 'SPX Express', created1, created1);

    // Ensure webhook with OFG tracking NEVER inserts OFG into tracking_number
    const webhookUrl = 'https://omihub.api/api/webhooks/shopee';
    const webhookBody = JSON.stringify({
      shop_id: '178449745',
      code: 3,
      timestamp: 1795370000,
      data: {
        ordersn: '261123WEBHOOKOFG',
        status: 'READY_TO_SHIP',
        update_time: 1795370000,
        total_amount: 88000,
        tracking_number: 'OFG111222333444',
      },
    });
    const whRes = await app.fetch(
      new Request(webhookUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: signShopeeWebhook('shopee_partner_key_r39', webhookUrl, webhookBody),
        },
        body: webhookBody,
      }),
      env as any
    );
    const whResText = await whRes.text();
    assert.equal(whRes.status, 200, `Webhook failed (${whRes.status}): ${whResText}`);
    const whRow = sqlite.prepare('SELECT tracking_number FROM orders WHERE order_sn = ?').get('261123WEBHOOKOFG') as any;
    assert.equal(whRow.tracking_number, null, 'Webhook must NEVER persist OFG package ID into orders.tracking_number');

    const adminToken = await issueAdminToken();
    const originalFetch = globalThis.fetch;
    let shipOrderCalled = false;

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/v2/logistics/ship_order')) {
        shipOrderCalled = true;
        return new Response(JSON.stringify({ error: 'FORBIDDEN' }), { status: 403 });
      }
      if (url.includes('/api/v2/order/get_order_detail')) {
        return new Response(
          JSON.stringify({
            error: '',
            message: '',
            response: {
              order_list: [
                {
                  order_sn: '2611231XU9TD80',
                  order_status: 'SHIPPED',
                  currency: 'VND',
                  total_amount: 159000,
                  cod: true,
                  payment_method: 'Cash on Delivery',
                  shipping_carrier: 'SPX Express',
                  create_time: 1795368289,
                  update_time: 1795369000,
                  package_list: [{ package_number: 'OFG249067487217585', shipping_carrier: 'SPX Express' }],
                },
                {
                  order_sn: '261123CANCEL99',
                  order_status: 'CANCELLED',
                  currency: 'VND',
                  total_amount: 99000,
                  cod: false,
                  payment_method: '',
                  shipping_carrier: 'SPX Express',
                  create_time: 1795368289,
                  update_time: 1795369000,
                  package_list: [],
                },
                {
                  order_sn: '261123GOOD888',
                  order_status: 'SHIPPED',
                  currency: 'VND',
                  total_amount: 250000,
                  cod: false,
                  payment_method: 'ShopeePay',
                  pay_time: 1795368400,
                  shipping_carrier: 'SPX Express',
                  create_time: 1795368289,
                  update_time: 1795369000,
                  package_list: [{ package_number: 'OFG888000111' }],
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/api/v2/logistics/get_tracking_number')) {
        const sn = new URL(url).searchParams.get('order_sn');
        if (sn === '2611231XU9TD80') {
          return new Response(JSON.stringify({ error: '', response: { tracking_number: 'SPXVN06609593380B' } }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ error: '', response: { tracking_number: '' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ error: 'UNEXPECTED', url }), { status: 400 });
    }) as typeof fetch;

    try {
      // Cross-shop ownership rejection -> 403
      const crossRes = await app.fetch(
        new Request('https://omihub.api/api/v1/orders/reconcile-tracking-payment', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
          body: JSON.stringify({ shopId: '178449745', channel: 'shopee', dryRun: true, orderSns: ['261123OTHER777'] }),
        }),
        env as any
      );
      assert.equal(crossRes.status, 403);

      // DryRun on pre-0011 D1
      const dryRes = await app.fetch(
        new Request('https://omihub.api/api/v1/orders/reconcile-tracking-payment', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
          body: JSON.stringify({
            shopId: '178449745',
            channel: 'shopee',
            dryRun: true,
            orderSns: ['2611231XU9TD80', '261123CANCEL99', '261123GOOD888'],
          }),
        }),
        env as any
      );
      assert.equal(dryRes.status, 200);
      const dryJson = (await dryRes.json()) as any;
      assert.equal(dryJson.data.schemaMigrationPending, true);
      assert.deepEqual(dryJson.data.pendingMigrationColumns, [
        'package_number',
        'payment_method',
        'payment_method_raw',
        'payment_status',
      ]);
      assert.equal(dryJson.data.repairedCount, 0);
      assert.equal(dryJson.data.items[0].after.trackingNumber, 'SPXVN06609593380B');
      assert.equal(dryJson.data.items[0].after.packageNumber, 'OFG249067487217585');
      assert.equal(dryJson.data.items[0].after.paymentMethod, 'COD');
      assert.equal(dryJson.data.items[1].after.trackingNumber, null, 'Cancelled OFG order with empty carrier tracking must resolve to NULL');
      assert.equal(dryJson.data.items[2].after.trackingNumber, 'SPXVN_EXISTING_REAL', 'Genuine tracking must NEVER be overwritten with empty');

      // Live apply on pre-0011 D1
      const applyRes = await app.fetch(
        new Request('https://omihub.api/api/v1/orders/reconcile-tracking-payment', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
          body: JSON.stringify({
            shopId: '178449745',
            channel: 'shopee',
            dryRun: false,
            orderSns: ['2611231XU9TD80', '261123CANCEL99', '261123GOOD888'],
            reason: 'R39 pre-0011 test repair',
          }),
        }),
        env as any
      );
      assert.equal(applyRes.status, 200);
      const applyJson = (await applyRes.json()) as any;
      assert.equal(applyJson.data.repairedCount, 2, '2611231XU9TD80 + 261123CANCEL99 updated; 261123GOOD888 unchanged');
      assert.equal(applyJson.data.invariantCheckPassed, true);
      assert.equal(shipOrderCalled, false, 'Tracking repair must NEVER call ship_order');

      const postMain = sqlite.prepare('SELECT tracking_number, created_at, status, warehouse_status, total_amount FROM orders WHERE order_sn = ?').get('2611231XU9TD80') as any;
      assert.equal(postMain.tracking_number, 'SPXVN06609593380B');
      assert.equal(postMain.created_at, created1);
      assert.equal(postMain.status, 'SHIPPED');
      assert.equal(postMain.warehouse_status, 'CHO_XAC_NHAN');
      assert.equal(postMain.total_amount, 159000);

      // Idempotent second run
      const rerunRes = await app.fetch(
        new Request('https://omihub.api/api/v1/orders/reconcile-tracking-payment', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
          body: JSON.stringify({
            shopId: '178449745',
            channel: 'shopee',
            dryRun: false,
            orderSns: ['2611231XU9TD80', '261123CANCEL99', '261123GOOD888'],
          }),
        }),
        env as any
      );
      const rerunJson = (await rerunRes.json()) as any;
      assert.equal(rerunJson.data.repairedCount, 0);

      // Verify pre-0011 cron zero-write deduplication remains intact
      const webhookService = new WebhookIngestionService();
      const t2Sec = 1795375000;
      const payloadGood = {
        orderSn: '261123GOOD888',
        channel: 'shopee',
        shopId: '178449745',
        status: 'SHIPPED',
        totalAmount: 250000,
        trackingNumber: 'SPXVN_EXISTING_REAL',
        packageNumber: 'OFG888000111',
        shippingCarrier: 'SPX Express',
        paymentMethod: 'ShopeePay',
        paymentMethodRaw: 'ShopeePay',
        paymentStatus: 'PAID',
        providerCreatedAt: created1,
        providerEventTimestamp: t2Sec,
      };
      await webhookService.ingestOrderWebhook(bucket, env.DB, JSON.stringify(payloadGood), payloadGood, {
        skipIfUnchanged: true,
        ingestSource: 'cron_reconciler',
      });
      const r2PutsBeforeRepeat = putCalls;
      const repeatIngest = await webhookService.ingestOrderWebhook(
        bucket,
        env.DB,
        JSON.stringify({ ...payloadGood, _differentRawOrder: true }),
        payloadGood,
        { skipIfUnchanged: true, ingestSource: 'cron_reconciler' }
      );
      assert.equal(repeatIngest.action, 'ACK_DUPLICATE');
      assert.equal(putCalls, r2PutsBeforeRepeat, 'Pre-0011 cron poll with identical persisted snapshot must stay zero-write');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('TC-R39-TP-05: Post-0011 (21-col) persists all 4 new columns across Shopee/Lazada/TikTok, supports package_number search, and blocks unattested TikTok write', async () => {
    const sqlite = buildSqlite(true);
    invalidateOrdersSchemaCache();
    const { bucket } = createR2();
    const env = createEnv(sqlite, bucket);
    const credService = new ShopCredentialsService(MASTER_KEY);
    const orderService = new OrderService();

    await credService.upsertShop(env.DB, {
      id: 'shop_lzd_200166591213',
      channel: 'lazada',
      shop_id: '200166591213',
      shop_name: 'Lazada Test',
      app_category: 'inhouse',
      partner_id: '135731',
      partner_key: 'lazada_app_secret_r39',
      access_token: 'tok_lzd_r39',
      refresh_token: 'ref_lzd_r39',
      token_expire_at: Date.now() + 3600_000,
    });
    await credService.upsertShop(env.DB, {
      id: 'shop_tts_7494533412491856679',
      channel: 'tiktok',
      shop_id: '7494533412491856679',
      shop_name: 'TikTok Test',
      app_category: 'inhouse',
      partner_id: 'sc',
      partner_key: 'sc_key',
      access_token: '',
      refresh_token: '',
      token_expire_at: 0,
    });

    const ts = 1795380000000;
    sqlite.prepare(
      `INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, buyer_name, tracking_number, shipping_carrier, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run('ord_lzd_1', '200166591213', '534999888777666', 'lazada', 'SHIPPED', 'CHO_XAC_NHAN', 320000, 'VND', 'lzd_buyer', '', '', ts, ts);

    sqlite.prepare(
      `INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, buyer_name, tracking_number, shipping_carrier, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run('ord_tts_1', '7494533412491856679', '587888999000111', 'tiktok', 'SHIPPED', 'CHO_XAC_NHAN', 240000, 'VND', 'tts_buyer', '', 'J&T Express', ts, ts);

    // Seed an order and verify batchArrangeShipment rejects fabricated SPX+orderSn / OFG tracking into NEEDS_RECONCILIATION
    sqlite.prepare(
      `INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, buyer_name, tracking_number, shipping_carrier, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run('ord_shp_bad', '178449745', '261123BADTRACK', 'shopee', 'READY_TO_SHIP', 'CHO_XAC_NHAN', 180000, 'VND', 'buyer_bad', '', '', ts, ts);
    sqlite.prepare(
      `INSERT INTO order_items (id, order_id, order_sn, sku, item_name, quantity, price, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run('oi_bad_1', 'ord_shp_bad', '261123BADTRACK', 'K259', 'Item Bad', 1, 180000, ts);

    const mockReg = new ConnectorRegistry();
    mockReg.register({
      manifest: { channelId: 'shopee', displayName: 'Shopee', category: 'marketplace', supportsWebhook: true, supportsInventoryPush: true, supportsAds: false, supportsChat: false, enabledByDefault: true },
      async fetchOrders() { return { orders: [], hasMore: false }; },
      async arrangeShipment(_a: ChannelAuthContext, r: any) {
        return { success: true, orderSn: r.orderSn, trackingNumber: `SPX${r.orderSn}`, carrier: 'SPX Express', labelAvailable: true };
      },
      async pushInventory() { return { successCount: 0, failedCount: 0 }; },
      async verifyWebhook() { return false; },
      async parseWebhook() { return null; },
    } as any);

    const arrRes = await orderService.batchArrangeShipment(env.DB, mockReg, {
      shopId: '178449745',
      channelId: 'shopee',
      operatorId: 'op_test',
      orderSns: ['261123BADTRACK'],
      authContext: {
        tenantId: 'inhouse',
        shopId: '178449745',
        channelId: 'shopee',
        credentials: makeShopeeCreds('178449745'),
      },
    });
    assert.equal(arrRes.succeeded.length, 0);
    assert.equal(arrRes.failed.length, 1);
    assert.equal(arrRes.failed[0].status, 'NEEDS_RECONCILIATION');

    const adminToken = await issueAdminToken();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/order/get')) {
        return new Response(
          JSON.stringify({
            code: '0',
            data: {
              order_id: '534999888777666',
              statuses: ['shipped'],
              price: '320000',
              payment_method: 'MIXED_CARD',
              created_at: new Date(ts).toISOString(),
              updated_at: new Date(ts + 5000).toISOString(),
              items_count: 1,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/order/items/get')) {
        return new Response(
          JSON.stringify({
            code: '0',
            data: [
              {
                order_item_id: 'lzd_i1',
                order_id: '534999888777666',
                sku: 'K259',
                name: 'Lazada Item',
                paid_price: '320000',
                status: 'shipped',
                tracking_code: 'LEXVN9988776655',
                shipment_provider: 'LEX VN',
                package_id: 'LZD_PKG_9988',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/logistic/order/trace')) {
        return new Response(JSON.stringify({ code: '0', result: { module: [] } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ error: 'UNEXPECTED', url }), { status: 400 });
    }) as typeof fetch;

    try {
      const lzdRes = await app.fetch(
        new Request('https://omihub.api/api/v1/orders/reconcile-tracking-payment', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
          body: JSON.stringify({
            shopId: '200166591213',
            channel: 'lazada',
            dryRun: false,
            orderSns: ['534999888777666'],
          }),
        }),
        env as any
      );
      assert.equal(lzdRes.status, 200);
      const lzdJson = (await lzdRes.json()) as any;
      assert.equal(lzdJson.data.schemaMigrationPending, false);
      assert.equal(lzdJson.data.repairedCount, 1);
      assert.equal(lzdJson.data.paymentPersistedCount, 1);

      const lzdRow = sqlite
        .prepare('SELECT tracking_number, package_number, payment_method, payment_method_raw, payment_status FROM orders WHERE order_sn = ?')
        .get('534999888777666') as any;
      assert.equal(lzdRow.tracking_number, 'LEXVN9988776655');
      assert.equal(lzdRow.package_number, 'LZD_PKG_9988');
      assert.equal(lzdRow.payment_method, 'Thẻ tín dụng / ghi nợ');
      assert.equal(lzdRow.payment_method_raw, 'MIXED_CARD');
      assert.equal(lzdRow.payment_status, 'PAID');

      // Search by package_number on post-0011 DB
      const foundByPkg = await orderService.listOrders(env.DB, {
        allowedShopIds: ['200166591213'],
        search: 'LZD_PKG_9988',
      });
      assert.equal(foundByPkg.orders.length, 1);
      assert.equal(foundByPkg.orders[0].order_sn, '534999888777666');

      // TikTok dryRun: true read-only Seller Center extraction works WITHOUT Partner API
      const ttsPage = {
        code: 0,
        data: {
          total_count: 1,
          has_more: false,
          main_orders: [
            {
              main_order_id: '587888999000111',
              trade_order_module: { create_time: '1795380000', update_time: '1795381000', pay_method: 'Thanh toán khi giao hàng', payment_time: '0' },
              order_status_module: [{ order_line_id: '1', main_order_status: 102, main_sub_order_status: 305, sku_display_status: 121 }],
              fulfillment_module: [{ fulfillment_status_v2: 15000 }],
              delivery_module: [{ package_sub_status: 15000, last_tracking_no: 'TTSVN77889900' }],
              fulfill_unit_id_mapper: [{ fulfill_unit_id: 'fu1', package_id: '579000111222' }],
              sku_module: [{ sku_id: 's1', product_id: 'p1', seller_sku_name: 'K1', product_name: 'TTS Item', sku_name: 'Default', quantity: 1, sku_unit_price: { price_val: '240000', currency: 'VND' }, sku_total_price: { price_val: '240000', currency: 'VND' } }],
            },
          ],
        },
      };

      const ttsDry = await app.fetch(
        new Request('https://omihub.api/api/v1/orders/reconcile-tracking-payment', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
          body: JSON.stringify({
            shopId: '7494533412491856679',
            channel: 'tiktok',
            dryRun: true,
            orderSns: ['587888999000111'],
            rawSellerCenterPage: ttsPage,
          }),
        }),
        env as any
      );
      assert.equal(ttsDry.status, 200);
      const ttsDryJson = (await ttsDry.json()) as any;
      assert.equal(ttsDryJson.data.items[0].after.trackingNumber, 'TTSVN77889900');
      assert.equal(ttsDryJson.data.items[0].after.packageNumber, '579000111222');
      assert.equal(ttsDryJson.data.items[0].after.paymentMethod, 'COD');
      assert.equal(ttsDryJson.data.items[0].after.paymentMethodRaw, 'Thanh toán khi giao hàng');

      // TikTok unattested write MUST fail closed 403
      const ttsWriteBlocked = await app.fetch(
        new Request('https://omihub.api/api/v1/orders/reconcile-tracking-payment', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
          body: JSON.stringify({
            shopId: '7494533412491856679',
            channel: 'tiktok',
            dryRun: false,
            orderSns: ['587888999000111'],
            rawSellerCenterPage: ttsPage,
          }),
        }),
        env as any
      );
      assert.equal(ttsWriteBlocked.status, 403);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('TC-R39-TP-06: Frontend order-fulfillment.js separates Mã kiện sàn vs MVĐ, renders single-order detail metadata, exports CSV, and never fabricates COD', () => {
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
        order_sn: '2611231XU9TD80',
        shop_id: '178449745',
        channel: 'shopee',
        status: 'SHIPPED',
        warehouse_status: 'CHO_XAC_NHAN',
        total_amount: 159000,
        tracking_number: 'SPXVN06609593380B',
        package_number: 'OFG249067487217585',
        shipping_carrier: 'SPX Express',
        payment_method: 'COD',
        payment_method_raw: 'Cash on Delivery',
        payment_status: 'COD',
        created_at: 1795368289156,
        items: [{ sku: 'K259', item_name: 'Den Pin', quantity: 1, price: 159000 }],
      },
      {
        order_sn: '261123LEGACYOFG',
        shop_id: '178449745',
        channel: 'shopee',
        status: 'READY_TO_SHIP',
        warehouse_status: 'CHO_XAC_NHAN',
        total_amount: 99000,
        tracking_number: 'OFG998877665544',
        shipping_carrier: 'SPX Express',
        payment_method: null,
        payment_status: 'UNKNOWN',
        created_at: 1795368289156,
        items: [{ sku: 'K260', item_name: 'Day Cap', quantity: 1, price: 99000 }],
      },
    ];

    const win: any = {
      __OMIHUB_LIVE_STATE__: { orders, shops: [{ shop_id: '178449745', shop_name: 'Shopee Test' }] },
      showToast: () => {},
      document: { createElement: () => ({ click() {}, style: {}, setAttribute() {} }) },
    };
    const doc: any = {
      readyState: 'complete',
      body: { appendChild: () => {}, removeChild: () => {} },
      addEventListener: () => {},
      getElementById: (id: string) => elements[id] || null,
      querySelectorAll: () => [],
      querySelector: () => null,
      createElement: (tag: string) => {
        const attrs: Record<string, string> = {};
        return {
          tagName: tag.toUpperCase(),
          style: {},
          innerHTML: '',
          id: '',
          attrs,
          setAttribute: (k: string, v: string) => { attrs[k] = v; },
          getAttribute: (k: string) => attrs[k] ?? null,
          click: () => {},
          remove: () => {},
        };
      },
    };
    win.document = doc;

    const fe = new Function(
      'window',
      'document',
      `${feJs}
       return {
         classify: window.classifyOrderDisplayState,
         formatPay: window.formatOrderPaymentDisplay,
         renderTable: window.renderOrdersTable,
         renderQuickView: window.renderItemsInQuickView,
         exportCsv: window.exportOrdersCsv,
         getWin: () => window
       };`
    )(win, doc);

    const clsReal = fe.classify(orders[0]);
    assert.equal(clsReal.hasRealTracking, true);
    assert.equal(clsReal.packageNumber, 'OFG249067487217585');

    const clsOfg = fe.classify(orders[1]);
    assert.equal(clsOfg.hasRealTracking, false);
    assert.equal(clsOfg.isShopeePackageId, true);
    assert.equal(clsOfg.packageNumber, 'OFG998877665544');

    const clsFab = fe.classify({ order_sn: '261123FAKE01', tracking_number: 'SPX261123FAKE01', status: 'SHIPPED', items: [] });
    assert.equal(clsFab.hasRealTracking, false);
    assert.equal(clsFab.isFabricatedTracking, true);

    assert.equal(fe.formatPay({ payment_method: null, payment_status: 'UNKNOWN' }).label, 'Chưa rõ phương thức');
    assert.equal(fe.formatPay({ payment_method: 'COD', payment_status: 'COD' }).label, 'COD');
    assert.equal(fe.formatPay({ payment_method: 'ShopeePay', payment_status: 'PAID' }).label, 'ShopeePay');

    fe.renderTable(orders);
    assert.equal(tbodyChildren.length, 2);
    assert.ok(tbodyChildren[0].innerHTML.includes('SPXVN06609593380B'));
    assert.ok(tbodyChildren[0].innerHTML.includes('Mã kiện sàn: OFG249067487217585'));
    assert.ok(tbodyChildren[0].innerHTML.includes('💵 COD'));
    assert.ok(tbodyChildren[1].innerHTML.includes('Chưa có MVĐ'));
    assert.ok(tbodyChildren[1].innerHTML.includes('Mã kiện sàn: OFG998877665544'));
    assert.ok(tbodyChildren[1].innerHTML.includes('Chưa rõ phương thức'));

    fe.renderQuickView([orders[0]], false);
    const qvHtml = elements['modal-view-items-list'].innerHTML;
    assert.ok(qvHtml.includes('SPXVN06609593380B'));
    assert.ok(qvHtml.includes('OFG249067487217585'));
    assert.ok(qvHtml.includes('Cash on Delivery'));

    fe.exportCsv();
    const csv = fe.getWin().__OMIHUB_LAST_CSV_EXPORT__.csvContent;
    assert.ok(csv.includes('tracking_number,package_number,shipping_carrier,payment_method,payment_status'));
    assert.ok(csv.includes('"SPXVN06609593380B","OFG249067487217585","SPX Express","COD","COD"'));
  });
});
