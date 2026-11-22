import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { app } from '../../services/app/src/index.ts';
import { encryptSecret } from '../../services/app/src/core/crypto-vault.ts';
import { ConnectorRegistry } from '../../services/app/src/core/connector-registry.ts';
import { OrderService } from '../../services/app/src/modules/orders/order.service.ts';
import { TikTokConnector } from '../../services/app/src/modules/channels/tiktok/tiktok.connector.ts';
import { verifyTikTokWebhookSignature } from '../../services/app/src/modules/channels/tiktok/tiktok-signer.ts';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';

const MIGRATIONS_DIR = path.resolve(import.meta.dirname, '../../services/app/migrations');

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
    sqlite.exec(readFileSync(path.join(MIGRATIONS_DIR, m), 'utf8'));
  }
  return sqlite;
}

/** Independent HMAC computation using node:crypto directly (never calls app signer under test). */
function independentLazadaPushHmac(appSecret: string, appKey: string, rawBody: string): string {
  return crypto.createHmac('sha256', appSecret).update(appKey + rawBody, 'utf8').digest('hex').toUpperCase();
}

function independentTikTokOfficialHmac(appSecret: string, appKey: string, rawBody: string): string {
  return crypto.createHmac('sha256', appSecret).update(appKey + rawBody, 'utf8').digest('hex').toLowerCase();
}

describe('R34 Integration: Official Lazada Push Contract, TikTok Fail-Closed Integrity & Schema-True D1 Metering', () => {
  const masterKey = 'r34-master-encryption-key-32-chars!';
  const jwtSecret = 'r34-jwt-secret-at-least-32-chars-long!!';
  const lazadaAppKey = '135731';
  const lazadaAppSecret = 'lzd_r34_oms_secret_independent_key';
  const lazadaChatAppKey = '138495';
  const lazadaChatAppSecret = 'lzd_r34_chat_secret_independent_key';
  const lazadaShopId = '1234567';

  const tiktokAppKey = 'tts_r34_official_app_key';
  const tiktokAppSecret = 'tts_r34_official_app_secret';
  const tiktokShopId = 'tts_r34_shop_01';

  function createEnv(sqlite: DatabaseSync, r2Bucket: any) {
    return {
      DB: createD1(sqlite),
      BUCKET: r2Bucket,
      EVIDENCE_BUCKET: r2Bucket,
      OMIHUB_JWT_SECRET: jwtSecret,
      OMIHUB_MASTER_ENCRYPTION_KEY: masterKey,
      OMIHUB_ENFORCE_AUTH: 'true',
      ENVIRONMENT: 'production' as const,
    };
  }

  async function seedLazadaShop(
    sqlite: DatabaseSync,
    shopId: string,
    appKey: string = lazadaAppKey,
    appSecret: string = lazadaAppSecret,
    chatAppKey?: string,
    chatAppSecret?: string
  ) {
    const encOms = await encryptSecret(appSecret, masterKey);
    const encChat = chatAppSecret ? await encryptSecret(chatAppSecret, masterKey) : null;
    sqlite
      .prepare(
        `INSERT INTO shops (id, channel, shop_id, shop_name, partner_id, partner_key, chat_app_key, chat_app_secret, app_category, auth_status, created_at, updated_at)
         VALUES (?, 'lazada', ?, ?, ?, ?, ?, ?, 'inhouse', 'ACTIVE', ?, ?)`
      )
      .run(
        `shop_lazada_${shopId}`,
        shopId,
        `Lazada Shop ${shopId}`,
        appKey,
        encOms,
        chatAppKey ?? null,
        encChat,
        Date.now(),
        Date.now()
      );
  }

  async function seedTikTokShop(
    sqlite: DatabaseSync,
    shopId: string,
    appKey: string,
    appSecret: string,
    appCategory: string
  ) {
    const encKey = await encryptSecret(appSecret, masterKey);
    sqlite
      .prepare(
        `INSERT INTO shops (id, channel, shop_id, shop_name, partner_id, partner_key, app_category, auth_status, created_at, updated_at)
         VALUES (?, 'tiktok', ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)`
      )
      .run(
        `shop_tiktok_${shopId}`,
        shopId,
        `TikTok Shop ${shopId}`,
        appKey,
        encKey,
        appCategory,
        Date.now(),
        Date.now()
      );
  }

  // =========================================================================
  // 1. R33-F01 P0: Official Lazada Open Platform Push Mechanism
  // =========================================================================
  describe('1. R33-F01 P0: Official Lazada Push Mechanism Contract', () => {
    it('TC-R34-LZD-01: accepts official HMAC(appSecret, appKey + rawBody) with data.trade_order_id and persists D1/R2', async () => {
      const sqlite = buildTestSqlite();
      const r2 = createR2();
      const env = createEnv(sqlite, r2.bucket);
      await seedLazadaShop(sqlite, lazadaShopId);

      const payload = JSON.stringify({
        seller_id: lazadaShopId,
        message_type: 0,
        data: {
          order_status: 'shipped',
          trade_order_id: '260422900198363',
          trade_order_line_id: '260422900298363',
          status_update_time: 1603698638,
        },
        timestamp: 1603766859530,
        site: 'lazada_vn',
      });
      const authSig = independentLazadaPushHmac(lazadaAppSecret, lazadaAppKey, payload);

      const res = await app.fetch(
        new Request('https://omihub.api/api/webhooks/lazada', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: authSig },
          body: payload,
        }),
        env as any
      );

      assert.equal(res.status, 200);
      const json = (await res.json()) as any;
      assert.equal(json.success, true);
      assert.equal(json.data.orderSn, '260422900198363');
      assert.equal(json.data.status, 'SHIPPED');

      const row = sqlite
        .prepare('SELECT order_sn, shop_id, channel, status FROM orders WHERE order_sn = ?')
        .get('260422900198363') as any;
      assert.ok(row);
      assert.equal(row.shop_id, lazadaShopId);
      assert.equal(row.channel, 'lazada');
      assert.equal(row.status, 'SHIPPED');
      assert.equal(r2.store.size, 1);
    });

    it('TC-R34-LZD-02: rejects bare rawBody-only HMAC and wrong appKey/IM-Chat secret on OMS route with 401 and zero writes', async () => {
      const sqlite = buildTestSqlite();
      const r2 = createR2();
      const env = createEnv(sqlite, r2.bucket);
      await seedLazadaShop(
        sqlite,
        lazadaShopId,
        lazadaAppKey,
        lazadaAppSecret,
        lazadaChatAppKey,
        lazadaChatAppSecret
      );

      const payload = JSON.stringify({
        seller_id: lazadaShopId,
        message_type: 0,
        data: { order_status: 'shipped', trade_order_id: '260422900198364' },
        site: 'lazada_vn',
      });

      const bareBodyOnlySig = crypto.createHmac('sha256', lazadaAppSecret).update(payload).digest('hex').toUpperCase();
      const chatAppSig = independentLazadaPushHmac(lazadaChatAppSecret, lazadaChatAppKey, payload);
      const wrongAppKeySig = independentLazadaPushHmac(lazadaAppSecret, '999999', payload);

      for (const badSig of [bareBodyOnlySig, chatAppSig, wrongAppKeySig]) {
        const res = await app.fetch(
          new Request('https://omihub.api/api/webhooks/lazada', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: badSig },
            body: payload,
          }),
          env as any
        );
        assert.equal(res.status, 401);
        const json = (await res.json()) as any;
        assert.equal(json.success, false);
        assert.equal(json.error.code, 'UNAUTHORIZED');
      }

      assert.equal(sqlite.prepare('SELECT COUNT(*) as c FROM orders').get()?.c, 0);
      assert.equal(r2.store.size, 0);
    });

    it('TC-R34-LZD-03: status-only Lazada push preserves existing total_amount and progressed warehouse_status (never zeroes price)', async () => {
      const sqlite = buildTestSqlite();
      const r2 = createR2();
      const env = createEnv(sqlite, r2.bucket);
      await seedLazadaShop(sqlite, lazadaShopId);

      // Seed existing Lazada order with real total_amount=350000 and progressed warehouse_status=CHO_DONG_GOI
      sqlite
        .prepare(
          `INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at)
           VALUES ('ord_lzd_350k', ?, '260422900199999', 'lazada', 'READY_TO_SHIP', 'CHO_DONG_GOI', 350000, 'VND', ?, ?)`
        )
        .run(lazadaShopId, Date.now(), Date.now());

      // Status-only Lazada push omits `price`
      const statusOnlyPush = JSON.stringify({
        seller_id: lazadaShopId,
        message_type: 0,
        data: {
          order_status: 'shipped',
          trade_order_id: '260422900199999',
          status_update_time: 1732000500,
        },
        site: 'lazada_vn',
      });
      const authSig = independentLazadaPushHmac(lazadaAppSecret, lazadaAppKey, statusOnlyPush);

      const res = await app.fetch(
        new Request('https://omihub.api/api/webhooks/lazada', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: authSig },
          body: statusOnlyPush,
        }),
        env as any
      );
      assert.equal(res.status, 200);

      const after = sqlite
        .prepare('SELECT status, warehouse_status, total_amount FROM orders WHERE order_sn = ?')
        .get('260422900199999') as any;
      assert.equal(after.status, 'SHIPPED');
      assert.equal(after.total_amount, 350000, 'Existing total_amount MUST NOT be overwritten with 0');
      assert.equal(after.warehouse_status, 'CHO_DONG_GOI', 'Progressed warehouse_status MUST NOT regress');
    });

    it('TC-R34-LZD-04: duplicate identical Lazada push retries are idempotent and produce zero extra R2 writes', async () => {
      const sqlite = buildTestSqlite();
      const r2 = createR2();
      const env = createEnv(sqlite, r2.bucket);
      await seedLazadaShop(sqlite, lazadaShopId);

      const payload = JSON.stringify({
        seller_id: lazadaShopId,
        message_type: 0,
        data: { order_status: 'ready_to_ship', trade_order_id: '260422900188888', price: 220000 },
        site: 'lazada_vn',
      });
      const authSig = independentLazadaPushHmac(lazadaAppSecret, lazadaAppKey, payload);

      const first = await app.fetch(
        new Request('https://omihub.api/api/webhooks/lazada', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: authSig },
          body: payload,
        }),
        env as any
      );
      assert.equal(first.status, 200);
      assert.equal(r2.store.size, 1);

      const retry = await app.fetch(
        new Request('https://omihub.api/api/webhooks/lazada', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: authSig },
          body: payload,
        }),
        env as any
      );
      assert.equal(retry.status, 200);
      const retryJson = (await retry.json()) as any;
      assert.equal(retryJson.data.skippedUnchanged, true);
      assert.equal(r2.store.size, 1, 'Duplicate retry must not create duplicate R2 payloads');
    });

    it('TC-R34-LZD-05: signed unknown event without order_id returns 400 (NOT silent testPing); explicit TEST_PING returns 200 testPing', async () => {
      const sqlite = buildTestSqlite();
      const r2 = createR2();
      const env = createEnv(sqlite, r2.bucket);
      await seedLazadaShop(sqlite, lazadaShopId);

      const unknownPayload = JSON.stringify({
        seller_id: lazadaShopId,
        message_type: 99,
        data: { random_field: 'no_order_id' },
      });
      const unknownSig = independentLazadaPushHmac(lazadaAppSecret, lazadaAppKey, unknownPayload);
      const unknownRes = await app.fetch(
        new Request('https://omihub.api/api/webhooks/lazada', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: unknownSig },
          body: unknownPayload,
        }),
        env as any
      );
      assert.equal(unknownRes.status, 400);
      const unknownJson = (await unknownRes.json()) as any;
      assert.match(unknownJson.error.message, /UNSUPPORTED_LAZADA_WEBHOOK_EVENT/);

      const pingPayload = JSON.stringify({
        seller_id: lazadaShopId,
        event_type: 'TEST_PING',
      });
      const pingSig = independentLazadaPushHmac(lazadaAppSecret, lazadaAppKey, pingPayload);
      const pingRes = await app.fetch(
        new Request('https://omihub.api/api/webhooks/lazada', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: pingSig },
          body: pingPayload,
        }),
        env as any
      );
      assert.equal(pingRes.status, 200);
      const pingJson = (await pingRes.json()) as any;
      assert.equal(pingJson.data.testPing, true);
      assert.equal(r2.store.size, 0);
    });

    it('TC-R34-LZD-06: cross-shop collision on same trade_order_id fails closed and leaves Shop A intact', async () => {
      const sqlite = buildTestSqlite();
      const r2 = createR2();
      const env = createEnv(sqlite, r2.bucket);
      await seedLazadaShop(sqlite, 'shopA_lzd', '135731', 'secret_A');
      await seedLazadaShop(sqlite, 'shopB_lzd', '135731', 'secret_B');

      const pushA = JSON.stringify({
        seller_id: 'shopA_lzd',
        message_type: 0,
        data: { trade_order_id: 'LZD-TENANT-777', order_status: 'ready_to_ship', price: 180000 },
      });
      const resA = await app.fetch(
        new Request('https://omihub.api/api/webhooks/lazada', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: independentLazadaPushHmac('secret_A', '135731', pushA),
          },
          body: pushA,
        }),
        env as any
      );
      assert.equal(resA.status, 200);

      const pushB = JSON.stringify({
        seller_id: 'shopB_lzd',
        message_type: 0,
        data: { trade_order_id: 'LZD-TENANT-777', order_status: 'cancelled', price: 999999 },
      });
      const resB = await app.fetch(
        new Request('https://omihub.api/api/webhooks/lazada', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: independentLazadaPushHmac('secret_B', '135731', pushB),
          },
          body: pushB,
        }),
        env as any
      );
      assert.equal(resB.status, 400);
      const jsonB = (await resB.json()) as any;
      assert.match(jsonB.error.message, /ORDER_TENANT_COLLISION/);

      const row = sqlite
        .prepare('SELECT shop_id, status, total_amount FROM orders WHERE order_sn = ?')
        .get('LZD-TENANT-777') as any;
      assert.equal(row.shop_id, 'shopA_lzd');
      assert.equal(row.status, 'READY_TO_SHIP');
      assert.equal(row.total_amount, 180000);
    });
  });

  // =========================================================================
  // 2. R33-F02 & R33-F03 P0: TikTok Official Verifier & Fail-Closed Integrity
  // =========================================================================
  describe('2. R33-F02 & R33-F03 P0: TikTok Strict Signature & Zero Fake Vendor Success', () => {
    it('TC-R34-TTS-01: rejects legacy rawBody-only HMAC in official mode (both unit verifier and HTTP route)', async () => {
      const sqlite = buildTestSqlite();
      const r2 = createR2();
      const env = createEnv(sqlite, r2.bucket);
      await seedTikTokShop(sqlite, tiktokShopId, tiktokAppKey, tiktokAppSecret, 'official_partner');

      const payload = JSON.stringify({
        shop_id: tiktokShopId,
        type: 1,
        data: { order_id: 'TTS-R34-LEG-01', order_status: 'AWAITING_SHIPMENT' },
      });
      const legacySig = crypto.createHmac('sha256', tiktokAppSecret).update(payload, 'utf8').digest('hex');
      const officialSig = independentTikTokOfficialHmac(tiktokAppSecret, tiktokAppKey, payload);

      assert.notEqual(officialSig, legacySig);
      assert.equal(verifyTikTokWebhookSignature(tiktokAppSecret, payload, legacySig, tiktokAppKey), false);
      assert.equal(verifyTikTokWebhookSignature(tiktokAppSecret, payload, officialSig, tiktokAppKey), true);

      // HTTP route rejects legacy signature with 401 and zero writes
      const badRes = await app.fetch(
        new Request('https://omihub.api/api/webhooks/tiktok', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: legacySig },
          body: payload,
        }),
        env as any
      );
      assert.equal(badRes.status, 401);
      assert.equal(r2.store.size, 0);

      // HTTP route accepts genuine official signature
      const goodRes = await app.fetch(
        new Request('https://omihub.api/api/webhooks/tiktok', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: officialSig },
          body: payload,
        }),
        env as any
      );
      assert.equal(goodRes.status, 200);
      assert.equal(r2.store.size, 1);
    });

    it('TC-R34-TTS-02: fails closed with zero network calls for unverified TikTok shop (no mock token, tracking, stock, health, or 0-order page)', async () => {
      let networkCalls = 0;
      const guardedFetcher: typeof fetch = async () => {
        networkCalls++;
        throw new Error('NETWORK_NOT_ALLOWED');
      };
      const connector = new TikTokConnector(guardedFetcher);

      const unverifiedAuth = {
        tenantId: 'inhouse_default',
        shopId: tiktokShopId,
        channelId: 'tiktok',
        credentials: {
          channelId: 'tiktok',
          shopId: tiktokShopId,
          partnerId: tiktokAppKey,
          partnerKey: tiktokAppSecret,
          environment: 'live' as const,
        },
        tokens: { accessToken: 'EXPIRED', refreshToken: 'EXPIRED', expireAtEpochMs: 0 },
      };

      const shipment = (await connector.arrangeShipment(unverifiedAuth, { orderSn: 'TTS-UNVERIFIED-1' })) as any;
      assert.equal(shipment.success, false);
      assert.equal(shipment.status, 'UNSUPPORTED');
      assert.equal(shipment.trackingNumber, '');

      const stock = (await connector.pushInventory(unverifiedAuth, [
        { externalSku: 'SKU-1', availableQty: 5 },
      ])) as any;
      assert.equal(stock.successCount, 0);
      assert.equal(stock.failedCount, 1);
      assert.equal(stock.status, 'UNSUPPORTED');

      const health = (await connector.healthCheck()) as any;
      assert.equal(health.healthy, false);
      assert.equal(health.status, 'UNSUPPORTED');

      await assert.rejects(() => connector.fetchOrders(unverifiedAuth, {}), /UNSUPPORTED/);
      assert.equal(networkCalls, 0, 'Unverified TikTok operations must fail closed before network');
    });

    it('TC-R34-TTS-03: OrderService.batchArrangeShipment on unverified TikTok shop does NOT mutate warehouse_status or claim success', async () => {
      const sqlite = buildTestSqlite();
      const db = createD1(sqlite);
      const registry = new ConnectorRegistry();
      registry.register(new TikTokConnector());
      const orderService = new OrderService();

      sqlite
        .prepare(
          `INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at)
           VALUES ('ord_tts_fc', ?, 'TTS-FAILCLOSED-1', 'tiktok', 'READY_TO_SHIP', 'CHO_XAC_NHAN', 290000, 'VND', ?, ?)`
        )
        .run(tiktokShopId, Date.now(), Date.now());

      const res = await orderService.batchArrangeShipment(db, registry, {
        shopId: tiktokShopId,
        channelId: 'tiktok',
        orderSns: ['TTS-FAILCLOSED-1'],
        operatorId: 'op_test',
        authContext: {
          tenantId: 'inhouse_default',
          shopId: tiktokShopId,
          channelId: 'tiktok',
          credentials: { channelId: 'tiktok', shopId: tiktokShopId, environment: 'live' },
        },
      });

      assert.equal(res.succeeded.length, 0);
      assert.equal(res.failed.length, 1);
      assert.match(res.failed[0].reason, /UNSUPPORTED/);

      const row = sqlite
        .prepare('SELECT warehouse_status, tracking_number FROM orders WHERE order_sn = ?')
        .get('TTS-FAILCLOSED-1') as any;
      assert.equal(row.warehouse_status, 'CHO_XAC_NHAN', 'D1 warehouse_status must remain unchanged');
      assert.equal(row.tracking_number, null, 'No fabricated tracking number written to D1');
    });

    it('TC-R34-TTS-04: genuine externally injected fetcher succeeds ONLY when verified official partner upstream returns HTTP 200 code=0', async () => {
      const calls: string[] = [];
      const officialMockFetch: typeof fetch = async (input) => {
        const url = String(input);
        calls.push(url);
        if (url.includes('/authorization/202309/shops')) {
          return new Response(
            JSON.stringify({ code: 0, data: { shops: [{ id: tiktokShopId, cipher: 'CIPHER_REAL_01' }] } }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url.includes('/order/202309/orders/search')) {
          return new Response(
            JSON.stringify({
              code: 0,
              data: {
                total_count: 1,
                orders: [
                  {
                    id: 'TTS-REAL-9001',
                    status: 'AWAITING_SHIPMENT',
                    payment: { currency: 'VND', total_amount: '450000' },
                    shipping_provider: 'J&T Express',
                    tracking_number: 'JT9001REAL',
                    create_time: 1732000000,
                    line_items: [
                      { id: 'LI-1', seller_sku: 'SKU-A', product_name: 'Am Sieu Toc', sale_price: '450000' },
                    ],
                  },
                ],
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url.includes('/order/202309/orders?')) {
          return new Response(
            JSON.stringify({ code: 0, data: { orders: [{ id: 'TTS-REAL-9001', packages: [{ id: 'PKG-9001' }] }] } }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url.includes('/fulfillment/202309/packages/PKG-9001/ship')) {
          return new Response(JSON.stringify({ code: 0, data: {} }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/fulfillment/202309/packages/PKG-9001')) {
          return new Response(
            JSON.stringify({
              code: 0,
              data: { tracking_number: 'JT9001CONFIRMED', shipping_provider_name: 'J&T Express' },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(JSON.stringify({ code: 404, message: 'not mocked' }), { status: 404 });
      };

      const connector = new TikTokConnector(officialMockFetch);
      const verifiedAuth = {
        tenantId: 'inhouse_default',
        shopId: tiktokShopId,
        channelId: 'tiktok',
        credentials: {
          channelId: 'tiktok',
          shopId: tiktokShopId,
          partnerId: tiktokAppKey,
          partnerKey: tiktokAppSecret,
          environment: 'live' as const,
          appCategory: 'official_partner',
        } as any,
        tokens: {
          accessToken: 'live_verified_token',
          refreshToken: 'live_verified_refresh',
          expireAtEpochMs: Date.now() + 3600_000,
        },
      };

      const health = await connector.healthCheck(verifiedAuth);
      assert.equal(health.healthy, true);

      const page = await connector.fetchOrders(verifiedAuth, { pageSize: 10 });
      assert.equal(page.orders.length, 1);
      assert.equal(page.orders[0].externalOrderId, 'TTS-REAL-9001');
      assert.equal(page.orders[0].totalAmount, 450000);

      const ship = await connector.arrangeShipment(verifiedAuth, { orderSn: 'TTS-REAL-9001' });
      assert.equal(ship.success, true);
      assert.equal(ship.trackingNumber, 'JT9001CONFIRMED');
      assert.ok(calls.length >= 4);
    });
  });

  // =========================================================================
  // 3. R33-F04 P1: Schema-True D1 Index Amplification & Core Query Plans
  // =========================================================================
  describe('3. R33-F04 P1: Schema-True D1 Free Index Write Amplification & Core EXPLAIN Plans', () => {
    it('TC-R34-D1-01 [MODELLED_SCHEMA_DERIVED]: computes exact write units directly from PRAGMA index_list on migrations 0001-0007', () => {
      const sqlite = buildTestSqlite();

      const ordersIndexes = sqlite.prepare("PRAGMA index_list('orders')").all() as any[];
      const orderItemsIndexes = sqlite.prepare("PRAGMA index_list('order_items')").all() as any[];
      const auditIndexes = sqlite.prepare("PRAGMA index_list('audit_logs')").all() as any[];

      // Verify exact schema index inventory (orders: 2 autoindexes + 12 explicit indexes including 1 partial = 14)
      const ordersUnconditionalIndexes = ordersIndexes.filter((idx) => idx.partial === 0).length;
      const ordersPartialIndexes = ordersIndexes.filter((idx) => idx.partial === 1).length;
      assert.equal(ordersUnconditionalIndexes, 13, 'orders has 2 autoindexes + 11 unconditional secondary indexes = 13');
      assert.equal(ordersPartialIndexes, 1, 'orders has 1 partial index (idx_orders_pack_proof)');
      assert.equal(orderItemsIndexes.length, 4, 'order_items has 1 PK autoindex + 3 secondary indexes = 4');
      assert.equal(auditIndexes.length, 2, 'audit_logs has 1 PK autoindex + 1 secondary index = 2');

      // Exact schema-derived write amplification for 50 new orders/day (1 item/order) + 50 status updates + 50 audit rows:
      const dailyOrders = 50;
      const writesPerOrderInsert = 1 + ordersUnconditionalIndexes; // 1 table row + 13 index entries = 14
      const writesPerItemInsert = 1 + orderItemsIndexes.length; // 1 table row + 4 index entries = 5
      // Status/warehouse_status/updated_at update touches 1 table row + 6 indexes containing those columns = 7
      const statusTouchedIndexNames = [
        'idx_orders_shop_status',
        'idx_orders_warehouse_status',
        'idx_orders_updated_at',
        'idx_orders_shop_updated_at',
        'idx_orders_wh_status_updated',
        'idx_orders_status_updated',
      ];
      for (const idxName of statusTouchedIndexNames) {
        assert.ok(ordersIndexes.some((i) => i.name === idxName), `Expected index ${idxName} in schema`);
      }
      const writesPerStatusUpdate = 1 + statusTouchedIndexNames.length; // 7
      const writesPerAuditInsert = 1 + auditIndexes.length; // 3

      const modelledDailyWritesExact =
        dailyOrders * (writesPerOrderInsert + writesPerItemInsert) +
        dailyOrders * (writesPerStatusUpdate + writesPerAuditInsert);
      const modelledDailyWritesWorstCase =
        dailyOrders * (1 + ordersIndexes.length + writesPerItemInsert) +
        dailyOrders * (1 + ordersIndexes.length + writesPerAuditInsert);

      assert.equal(modelledDailyWritesExact, 1450); // 50*(14+5) + 50*(7+3) = 950 + 500 = 1450
      assert.equal(modelledDailyWritesWorstCase, 1900); // 50*(15+5) + 50*(15+3) = 1000 + 900 = 1900

      // Still < 2% of Cloudflare D1 Free daily write allowance (100,000 rows_written/day)
      assert.ok((modelledDailyWritesWorstCase / 100_000) * 100 < 2.0);
    });

    it('TC-R34-D1-02 [LOCAL_MEASURED]: verifies zero full-table SCAN on core operational SQL queries (EXPLAIN QUERY PLAN only, NOT D1 billing meter)', () => {
      const sqlite = buildTestSqlite();

      // Seed 100 orders + 100 items
      const insOrder = sqlite.prepare(
        `INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, pack_proof_video_key, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'VND', ?, ?, ?)`
      );
      const insItem = sqlite.prepare(
        `INSERT INTO order_items (id, order_id, order_sn, sku, item_name, quantity, price, created_at)
         VALUES (?, ?, ?, ?, 'Item', 1, 100000, ?)`
      );
      const now = Date.now();
      for (let i = 0; i < 100; i++) {
        const ordId = `ord_q_${i}`;
        const sn = `SN_Q_${i}`;
        insOrder.run(
          ordId,
          i % 2 === 0 ? 'shop_1' : 'shop_2',
          sn,
          'shopee',
          'READY_TO_SHIP',
          'CHO_XAC_NHAN',
          100000,
          i % 5 === 0 ? `packing/${sn}.webm` : null,
          now - i * 1000,
          now - i * 1000
        );
        insItem.run(`it_q_${i}`, ordId, sn, `SKU_${i % 10}`, now);
      }

      const coreQueries: Array<{ name: string; sql: string; args: unknown[] }> = [
        { name: 'webhook_point_seek', sql: 'SELECT id, shop_id, status FROM orders WHERE order_sn = ? LIMIT 1', args: ['SN_Q_10'] },
        { name: 'order_scope_identity', sql: 'SELECT * FROM orders WHERE order_sn = ? AND shop_id = ? AND channel = ? LIMIT 2', args: ['SN_Q_10', 'shop_1', 'shopee'] },
        { name: 'list_by_shop_warehouse', sql: 'SELECT * FROM orders WHERE shop_id = ? AND warehouse_status = ? ORDER BY updated_at DESC LIMIT 50', args: ['shop_1', 'CHO_XAC_NHAN'] },
        { name: 'list_by_shop_status', sql: 'SELECT * FROM orders WHERE shop_id = ? AND status = ? ORDER BY created_at DESC LIMIT 50', args: ['shop_1', 'READY_TO_SHIP'] },
        { name: 'cron_shop_updated_window', sql: 'SELECT id, order_sn FROM orders WHERE shop_id = ? AND updated_at >= ? ORDER BY updated_at DESC LIMIT 50', args: ['shop_1', now - 86400_000] },
        { name: 'packing_proof_lookup', sql: 'SELECT id, order_sn, pack_proof_video_key FROM orders WHERE shop_id = ? AND pack_proof_video_key IS NOT NULL ORDER BY updated_at DESC LIMIT 20', args: ['shop_1'] },
        { name: 'items_by_order_id', sql: 'SELECT * FROM order_items WHERE order_id = ?', args: ['ord_q_10'] },
        { name: 'items_by_order_sn', sql: 'SELECT * FROM order_items WHERE order_sn = ?', args: ['SN_Q_10'] },
      ];

      for (const q of coreQueries) {
        const plan = sqlite.prepare(`EXPLAIN QUERY PLAN ${q.sql}`).all(...q.args) as Array<{ detail: string }>;
        const planText = plan.map((r) => r.detail).join(' | ');
        assert.doesNotMatch(planText, /\bSCAN (orders|order_items)\b/, `Query ${q.name} must not full-scan: ${planText}`);
        assert.match(planText, /\bSEARCH (orders|order_items) USING (COVERING )?INDEX\b/, `Query ${q.name} must use index: ${planText}`);
      }
    });
  });
});
