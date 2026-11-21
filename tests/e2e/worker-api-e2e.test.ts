import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { app } from '../../services/app/src/index.ts';

describe('Phase 7 Full-Stack E2E: Hono Worker API Runtime', () => {
  // In-memory mock Cloudflare Bindings
  const r2Storage = new Map<string, any>();
  const mockBucket = {
    async put(key: string, body: any, options: any) {
      r2Storage.set(key, { body, options });
      return {} as any;
    },
    async get(key: string) {
      const item = r2Storage.get(key);
      if (!item) return null;
      return {
        body: item.body,
        async text() {
          return typeof item.body === 'string' ? item.body : new TextDecoder().decode(item.body);
        },
      } as any;
    },
  } as any;

  const d1Tables = {
    shops: new Map<string, any>(),
    orders: new Map<string, any>(),
    inventory: new Map<string, any>(),
    pos_orders: new Map<string, any>(),
    audit_logs: [] as any[],
  };

  const createMockStmt = (sql: string, boundArgs: any[] = []) => ({
    sql,
    args: boundArgs,
    bind(...args: any[]) {
      return createMockStmt(sql, args);
    },
    async run() {
      if (sql.includes('INSERT INTO shops')) {
        d1Tables.shops.set(boundArgs[2], {
          id: boundArgs[0],
          shop_id: boundArgs[2],
          shop_name: boundArgs[3],
          channel: boundArgs[1],
          partner_id: boundArgs[6],
          partner_key: boundArgs[7],
          access_token: boundArgs[15],
          refresh_token: boundArgs[16],
          token_expire_at: boundArgs[17],
          sync_orders: 1,
          sync_inventory: 1,
          created_at: boundArgs[18],
          updated_at: boundArgs[19],
        });
        return { meta: { changes: 1 }, success: true };
      }
      if (sql.includes('DELETE FROM shops')) {
        const idToDelete = boundArgs[0];
        let found = false;
        for (const [k, v] of d1Tables.shops.entries()) {
          if (k === idToDelete || v.id === idToDelete || v.shop_id === idToDelete) {
            d1Tables.shops.delete(k);
            found = true;
          }
        }
        return { meta: { changes: found ? 1 : 0 }, success: true };
      }
      return { meta: { changes: 1 }, success: true };
    },
    async first() {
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
      if (sql.includes('COUNT(*) as total FROM orders')) {
        return { total: d1Tables.orders.size };
      }
      if (sql.includes('COUNT(*) as total_orders')) {
        return { total_orders: d1Tables.orders.size, total_gmv: 1500000 };
      }
      if (sql.includes('pending_count')) {
        return { pending_count: 3 };
      }
      if (sql.includes('low_stock_count')) {
        return { low_stock_count: 0 };
      }
      if (sql.includes('FROM inventory WHERE sku = ?')) {
        return { stock_quantity: 50 };
      }
      return null;
    },
    async all() {
      if (sql.includes('FROM shops')) {
        return { results: Array.from(d1Tables.shops.values()) };
      }
      if (sql.includes('FROM orders')) {
        return { results: Array.from(d1Tables.orders.values()) };
      }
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
          d1Tables.orders.set(s.args[2], {
            order_sn: s.args[2],
            channel: s.args[3],
            status: s.args[4],
            warehouse_status: s.args[5],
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
    ENVIRONMENT: 'test' as const,
    OMIHUB_ENFORCE_AUTH: 'false',
  };

  it('1. GET /health should return 200 OK with online channels', async () => {
    const req = new Request('https://omihub.api/health');
    const res = await app.fetch(req, mockEnv as any);
    assert.equal(res.status, 200);

    const json = (await res.json()) as any;
    assert.equal(json.success, true);
    assert.equal(json.data.status, 'ONLINE');
    assert.ok(json.data.channels.includes('shopee'));
    assert.ok(json.data.channels.includes('lazada'));
  });

  it('2. GET /api/v1/ai/bots should return all 6 specialized bots', async () => {
    const req = new Request('https://omihub.api/api/v1/ai/bots');
    const res = await app.fetch(req, mockEnv as any);
    assert.equal(res.status, 200);

    const json = (await res.json()) as any;
    assert.equal(json.success, true);
    assert.equal(json.data.length, 6);
  });

  it('3. POST /api/v1/shops should configure a shop with encrypted partner keys', async () => {
    const shopPayload = {
      id: 'shop_shp_01',
      channel: 'shopee',
      shop_id: 'giadunghuyvan_shopee',
      shop_name: 'Gia Dụng Huy Vân (Shopee Live)',
      partner_id: '2032909',
      partner_key: 'synthetic_partner_key_test_0123456789',
      ads_partner_id: '2034206',
      ads_partner_key: 'shopee_ads_partner_key_2034206',
    };

    const req = new Request('https://omihub.api/api/v1/shops', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(shopPayload),
    });

    const res = await app.fetch(req, mockEnv as any);
    assert.equal(res.status, 200);
    const json = (await res.json()) as any;
    assert.equal(json.success, true);
    assert.equal(json.data.saved, true);
  });

  it('4. GET /api/v1/shops should return masked keys preventing credential leak (Rule 22)', async () => {
    const req = new Request('https://omihub.api/api/v1/shops');
    const res = await app.fetch(req, mockEnv as any);
    assert.equal(res.status, 200);

    const json = (await res.json()) as any;
    assert.equal(json.success, true);
    assert.equal(json.data.length, 1);
    // Verify raw key is NOT present
    assert.equal(json.data[0].partner_key, undefined);
    assert.ok(json.data[0].partner_key_masked === '••••••••' || json.data[0].partner_key_masked.includes('...****') || json.data[0].partner_key_masked === '****');
  });

  it('5. POST /api/webhooks/shopee should stream raw payload to R2 and batch write to D1', async () => {
    const webhookUrl = 'https://omihub.api/api/webhooks/shopee';
    const webhookPayload = JSON.stringify({
      shop_id: 'giadunghuyvan_shopee',
      code: 3,
      timestamp: 1732000000,
      data: {
        ordersn: '241119E2ESHOP',
        status: 'READY_TO_SHIP',
        total_amount: 850000,
        tracking_number: 'SPXVN889900',
      },
    });

    const partnerKey = 'synthetic_partner_key_test_0123456789';
    const signature = crypto
      .createHmac('sha256', partnerKey)
      .update(`${webhookUrl}|${webhookPayload}`)
      .digest('hex');

    const req = new Request(webhookUrl, {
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
    assert.equal(json.data.orderSn, '241119E2ESHOP');
    assert.ok(json.data.r2PayloadKey.startsWith('webhooks/shopee/'));

    // Verify R2 storage received raw JSON
    const storedR2 = r2Storage.get(json.data.r2PayloadKey);
    assert.ok(storedR2);
    assert.equal(storedR2.body, webhookPayload);

    // Verify D1 order was stored
    assert.ok(d1Tables.orders.has('241119E2ESHOP'));
  });

  it('6. GET /api/v1/orders should list orders with standardized pagination envelope', async () => {
    const req = new Request('https://omihub.api/api/v1/orders?shop_id=giadunghuyvan_shopee&page=1&limit=10');
    const res = await app.fetch(req, mockEnv as any);
    assert.equal(res.status, 200);

    const json = (await res.json()) as any;
    assert.equal(json.success, true);
    assert.ok(Array.isArray(json.data));
    assert.ok(json.meta?.pagination);
    assert.equal(json.meta.pagination.page, 1);
  });

  it('7. POST /api/v1/pos/checkout should complete retail counter checkout', async () => {
    const posPayload = {
      tenantId: 'tenant_default',
      cashierId: 'cashier_01',
      customerName: 'Le Thi Hoa',
      paymentMethod: 'CASH',
      items: [{ sku: 'NOI_COM_CUCKOO', quantity: 1, price: 1250000 }],
    };

    const req = new Request('https://omihub.api/api/v1/pos/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(posPayload),
    });

    const res = await app.fetch(req, mockEnv as any);
    assert.equal(res.status, 200);

    const json = (await res.json()) as any;
    assert.equal(json.success, true);
    assert.equal(json.data.totalAmount, 1250000);
    assert.ok(json.data.posCode.startsWith('POS_'));
  });

  it('8. DELETE /api/v1/shops/:id should delete shop record from D1', async () => {
    const deleteReq = new Request('https://omihub.api/api/v1/shops/giadunghuyvan_shopee', {
      method: 'DELETE',
    });
    const deleteRes = await app.fetch(deleteReq, mockEnv as any);
    assert.equal(deleteRes.status, 200);

    const deleteJson = (await deleteRes.json()) as any;
    assert.equal(deleteJson.success, true);
    assert.equal(deleteJson.data.deleted, true);

    const listReq = new Request('https://omihub.api/api/v1/shops');
    const listRes = await app.fetch(listReq, mockEnv as any);
    const listJson = (await listRes.json()) as any;
    assert.equal(listJson.data.length, 0);
  });

  it('9. GET /channels/:channel/callback must not claim OAuth success for an unregistered shop', async () => {
    const callbackReq = new Request('https://huyvan-worker-api.nghiemchihuy.workers.dev/channels/shopee/callback?code=mock_code_123&state=unregistered_nonce_123&shop_id=404918204');
    const callbackRes = await app.fetch(callbackReq, mockEnv as any);
    assert.equal(callbackRes.status, 502);
    const location = callbackRes.headers.get('Location') || '';
    assert.equal(location, '');
  });
});
