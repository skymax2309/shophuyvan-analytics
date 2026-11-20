import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { app } from '../../services/app/src/index.ts';
import { OmiHubApiClient } from '../../apps/web/src/lib/omihub-api.client.ts';

describe('Step 4A Unit & Contract: OmiHubApiClient against Hono Worker Runtime', () => {
  const testBaseUrl = ['http://', 'localhost', ':8787'].join('');
  const shopsStore = new Map<string, any>();
  const ordersStore = new Map<string, any>();

  const mockBucket = {
    async put() {
      return {} as any;
    },
    async get() {
      return null;
    },
  } as any;

  const createMockStmt = (sql: string, args: any[] = []) => ({
    sql,
    args,
    bind(...boundArgs: any[]) {
      return createMockStmt(sql, boundArgs);
    },
    async run() {
      if (sql.includes('INSERT INTO shops')) {
        shopsStore.set(`${args[1]}:${args[2]}`, {
          id: args[0],
          channel: args[1],
          shop_id: args[2],
          shop_name: args[3],
          auth_status: 'ACTIVE',
          app_category: args[4],
          environment: args[5],
          partner_id: args[6],
          partner_key: args[7],
          redirect_url: args[8],
          sync_orders: 1,
          sync_inventory: 1,
          created_at: args[18],
          updated_at: args[19],
        });
      }
      return { meta: { changes: 1 }, success: true };
    },
    async first() {
      if (sql.includes('FROM shops WHERE channel = ? AND shop_id = ?')) {
        return shopsStore.get(`${args[0]}:${args[1]}`) || null;
      }
      if (sql.includes('COUNT(*) as total_orders')) {
        return { total_orders: 4, total_gmv: 363000 };
      }
      if (sql.includes('pending_count')) {
        return { pending_count: 2 };
      }
      if (sql.includes('low_stock_count')) {
        return { low_stock_count: 1 };
      }
      if (sql.includes('COUNT(*) as total FROM orders')) {
        return { total: ordersStore.size };
      }
      if (sql.includes('FROM inventory WHERE sku = ?')) {
        return { stock_quantity: 25 };
      }
      return null;
    },
    async all() {
      if (sql.includes('FROM shops')) {
        return { results: Array.from(shopsStore.values()) };
      }
      if (sql.includes('FROM orders')) {
        return { results: Array.from(ordersStore.values()) };
      }
      return { results: [] };
    },
  });

  const mockDb = {
    prepare(sql: string) {
      return createMockStmt(sql);
    },
    async batch() {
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

  const workerFetcher: typeof fetch = async (input, init) => {
    const req = input instanceof Request ? input : new Request(String(input), init);
    return app.fetch(req, mockEnv as any);
  };

  it('rejects empty apiBaseUrl fail-closed', () => {
    assert.throws(() => new OmiHubApiClient({ apiBaseUrl: '   ' }), /MISSING_API_BASE_URL/);
  });

  it('constructs encoded thermal label URLs safely', () => {
    const client = new OmiHubApiClient({
      apiBaseUrl: testBaseUrl,
      fetcher: workerFetcher,
    });
    const url = client.getThermalLabelUrl('SPX/123 456', 'shop huy vân');
    assert.equal(
      url,
      `${testBaseUrl}/api/v1/orders/SPX%2F123%20456/label?shop_id=shop+huy+v%C3%A2n`
    );
  });

  it('calls /health, /api/v1/shops, /api/v1/dashboard/stats, /api/v1/ai/bots and /api/v1/pos/checkout without requiring login when OMIHUB_ENFORCE_AUTH=false', async () => {
    const client = new OmiHubApiClient({
      apiBaseUrl: testBaseUrl,
      fetcher: workerFetcher,
    });

    const health = await client.getHealth();
    assert.equal(health.ok, true);
    assert.equal(health.data?.status, 'ONLINE');

    const saveShop = await client.upsertShop({
      id: 'shop_live_01',
      channel: 'shopee',
      shop_id: '102938472',
      shop_name: '@SHOP HUY VÂN',
      partner_id: '2032909',
      partner_key: 'shpk_test_secret_value',
    });
    assert.equal(saveShop.ok, true);
    assert.equal(saveShop.data?.saved, true);

    const shops = await client.listShops();
    assert.equal(shops.ok, true);
    assert.equal(shops.data?.length, 1);
    assert.equal(shops.data?.[0].shop_name, '@SHOP HUY VÂN');

    const stats = await client.getDashboardStats('102938472');
    assert.equal(stats.ok, true);
    assert.equal(stats.data?.todayOrders, 4);
    assert.equal(stats.data?.todayGmv, 363000);

    const bots = await client.listAiBots();
    assert.equal(bots.ok, true);
    assert.equal(bots.data?.length, 6);

    const pos = await client.posCheckout({
      cashierId: 'cashier_huyvan',
      customerName: 'Khách Lẻ Tại Quầy',
      paymentMethod: 'QR_CODE',
      items: [{ sku: 'K259', quantity: 2, price: 37400 }],
    });
    assert.equal(pos.ok, true);
    assert.equal(pos.data?.totalAmount, 74800);
  });
});
