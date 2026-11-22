import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { app } from '../../services/app/src/index.ts';
import { encryptSecret } from '../../services/app/src/core/crypto-vault.ts';
import { computeOfficialTikTokWebhookSignature } from '../../services/app/src/modules/channels/tiktok/tiktok-signer.ts';

describe('Step 5 Integration: TikTok Shop Webhook Ingestion & CSV Import Endpoint', () => {
  const r2Storage = new Map<string, { body: any; metadata?: any }>();
  const mockBucket = {
    async put(key: string, value: any, options?: any) {
      r2Storage.set(key, { body: value, metadata: options });
      return {};
    },
    async get(key: string) {
      const obj = r2Storage.get(key);
      if (!obj) return null;
      return {
        body: obj.body,
        arrayBuffer: async () => Buffer.from(obj.body),
        text: async () => String(obj.body),
        json: async () => JSON.parse(String(obj.body)),
        httpMetadata: { contentType: 'application/json' },
      };
    },
  } as any;

  const d1Tables = {
    shops: new Map<string, any>(),
    orders: new Map<string, any>(),
    order_items: [] as any[],
  };

  const createMockStmt = (sql: string, boundArgs: any[] = []) => ({
    sql,
    args: boundArgs,
    bind(...args: any[]) {
      return createMockStmt(sql, args);
    },
    async run() {
      if (sql.includes('INSERT INTO orders')) {
        const orderSn = boundArgs[2] || boundArgs[0];
        d1Tables.orders.set(orderSn, {
          order_sn: orderSn,
          channel: boundArgs[3] || 'tiktok',
          status: boundArgs[4] || 'READY_TO_SHIP',
          total_amount: boundArgs[6] || 0,
        });
      }
      return {};
    },
    async first() {
      if (sql.includes('FROM shops WHERE shop_id = ?')) {
        const shopIdArg = String(boundArgs[0] ?? '').trim();
        for (const shop of d1Tables.shops.values()) {
          if (shop.shop_id === shopIdArg || shop.id === shopIdArg) {
            return shop;
          }
        }
        return null;
      }
      if (sql.includes('FROM shops WHERE channel = ?')) {
        for (const shop of d1Tables.shops.values()) {
          if (
            shop.channel === boundArgs[0] &&
            (boundArgs.length === 1 ||
              shop.shop_id === boundArgs[1] ||
              shop.id === boundArgs[1] ||
              shop.shop_id === boundArgs[2] ||
              shop.id === boundArgs[2])
          ) {
            return shop;
          }
        }
        return null;
      }
      return null;
    },
    async all() {
      return { results: [] };
    },
  });

  const mockDb = {
    prepare(sql: string) {
      return createMockStmt(sql);
    },
    async batch(statements: any[]) {
      for (const s of statements) {
        if (s.sql?.includes('INSERT INTO orders')) {
          const orderSn = s.args[2];
          d1Tables.orders.set(orderSn, {
            order_sn: orderSn,
            channel: s.args[3],
            status: s.args[4],
            total_amount: s.args[6],
          });
        }
      }
      return [];
    },
  } as any;

  const mockEnv = {
    DB: mockDb,
    BUCKET: mockBucket,
    OMIHUB_MASTER_ENCRYPTION_KEY: 'test-master-secret-key-32-chars-long!',
    OMIHUB_ENFORCE_AUTH: 'false',
    ENVIRONMENT: 'test' as const,
  };

  it('1. GET /health should list all 3 marketplace channels (shopee, lazada, tiktok)', async () => {
    const req = new Request('https://omihub.api/health');
    const res = await app.fetch(req, mockEnv as any);
    assert.equal(res.status, 200);

    const json = (await res.json()) as any;
    assert.equal(json.success, true);
    assert.equal(json.data.status, 'ONLINE');
    assert.ok(json.data.channels.includes('shopee'));
    assert.ok(json.data.channels.includes('lazada'));
    assert.ok(json.data.channels.includes('tiktok'));
  });

  it('2. POST /api/webhooks/tiktok should stream payload to R2 and batch write to D1', async () => {
    const appSecret = 'synthetic_tiktok_secret_test_123456';
    const encryptedSecret = await encryptSecret(appSecret, mockEnv.OMIHUB_MASTER_ENCRYPTION_KEY);
    d1Tables.shops.set('giadunghuyvan_tiktok', {
      id: 'shop_tts_01',
      channel: 'tiktok',
      shop_id: 'giadunghuyvan_tiktok',
      partner_id: 'tts_partner_app_key',
      partner_key: encryptedSecret,
      app_category: 'official_partner',
    });

    const webhookPayload = JSON.stringify({
      shop_id: 'giadunghuyvan_tiktok',
      type: 1,
      timestamp: 1732000000,
      data: {
        order_id: 'TTS99887766',
        order_status: 'AWAITING_SHIPMENT',
        payment: { total_amount: 520000 },
        shipping_provider: 'J&T Express VN',
        tracking_number: 'TTSVN778899',
      },
    });

    const signature = computeOfficialTikTokWebhookSignature(appSecret, 'tts_partner_app_key', webhookPayload);

    const req = new Request('https://omihub.api/api/webhooks/tiktok', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: signature,
      },
      body: webhookPayload,
    });

    const res = await app.fetch(req, mockEnv as any);
    assert.equal(res.status, 200);

    const json = (await res.json()) as any;
    assert.equal(json.success, true);
    assert.equal(json.data.orderSn, 'TTS99887766');
    assert.ok(json.data.r2PayloadKey.startsWith('webhooks/tiktok/'));

    // Check R2 payload storage
    const storedR2 = r2Storage.get(json.data.r2PayloadKey);
    assert.ok(storedR2);
    assert.equal(storedR2.body, webhookPayload);

    // Check D1 order record
    assert.ok(d1Tables.orders.has('TTS99887766'));
  });

  it('3. POST /api/v1/channels/tiktok/import-csv in dryRun mode should parse without writing to D1', async () => {
    const csvContent = `Order ID,Order Status,Seller SKU,Product Name,Quantity,SKU Unit Original Price,Recipient,Phone Number,Tracking ID,Shipping Provider Name,Created Time
57889955,Awaiting_Shipment,NOI-AP-SUAT-6L,Noi Ap Suat Dien 6L,1,890000,Le Thi C,0912345678,TTSVN5566,J&T Express VN,2026-11-19 14:00:00`;

    const req = new Request('https://omihub.api/api/v1/channels/tiktok/import-csv', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        shopId: 'giadunghuyvan_tiktok',
        csvContent,
        commit: false,
      }),
    });

    const res = await app.fetch(req, mockEnv as any);
    assert.equal(res.status, 200);

    const json = (await res.json()) as any;
    assert.equal(json.success, true);
    assert.equal(json.data.committed, false);
    assert.equal(json.data.committedCount, 0);
    assert.equal(json.data.parseResult.validOrders.length, 1);
    assert.equal(json.data.parseResult.validOrders[0].externalOrderId, '57889955');
  });

  it('4. POST /api/v1/channels/tiktok/import-csv with commit=true should commit parsed orders to D1', async () => {
    const csvContent = `Order ID,Order Status,Seller SKU,Product Name,Quantity,SKU Unit Original Price,Recipient,Phone Number,Tracking ID,Shipping Provider Name,Created Time
57889966,Awaiting_Shipment,CHAO-DA-28CM,Chao Da Chống Dính 28cm,1,280000,Pham Van D,0923456789,TTSVN6677,J&T Express VN,2026-11-19 14:15:00`;

    const req = new Request('https://omihub.api/api/v1/channels/tiktok/import-csv', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        shopId: 'giadunghuyvan_tiktok',
        csvContent,
        commit: true,
      }),
    });

    const res = await app.fetch(req, mockEnv as any);
    assert.equal(res.status, 200);

    const json = (await res.json()) as any;
    assert.equal(json.success, true);
    assert.equal(json.data.committed, true);
    assert.equal(json.data.committedCount, 1);
    assert.ok(d1Tables.orders.has('57889966'));
  });
});
