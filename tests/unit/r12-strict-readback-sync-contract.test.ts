import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ShopCredentialsService } from '../../services/app/src/modules/auth/shop-credentials.service.ts';
import { StaffAuthService } from '../../services/app/src/modules/auth/staff-auth.service.ts';
import { app } from '../../services/app/src/index.ts';

const __dirname = fileURLToPath(new URL('.', import.meta.url));

function createInMemoryD1() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS tenants (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      plan_tier TEXT NOT NULL DEFAULT 'FREE',
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      full_name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'OPERATOR',
      allowed_shop_ids_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS shops (
      id TEXT PRIMARY KEY,
      channel TEXT NOT NULL,
      shop_id TEXT NOT NULL,
      shop_name TEXT NOT NULL,
      auth_status TEXT NOT NULL DEFAULT 'PENDING',
      app_category TEXT NOT NULL DEFAULT 'inhouse',
      environment TEXT NOT NULL DEFAULT 'live',
      partner_id TEXT,
      partner_key TEXT,
      redirect_url TEXT,
      access_token TEXT,
      refresh_token TEXT,
      token_expire_at INTEGER,
      sync_orders INTEGER NOT NULL DEFAULT 1,
      sync_inventory INTEGER NOT NULL DEFAULT 1,
      chat_app_key TEXT,
      chat_app_secret TEXT,
      chat_callback_url TEXT,
      ads_partner_id TEXT,
      ads_partner_key TEXT,
      ads_redirect_url TEXT,
      ads_access_token TEXT,
      ads_refresh_token TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      CONSTRAINT uq_channel_shop UNIQUE (channel, shop_id)
    );

    CREATE TABLE IF NOT EXISTS marketplace_app_credentials (
      app_id TEXT PRIMARY KEY,
      channel TEXT NOT NULL,
      app_category TEXT NOT NULL,
      app_name TEXT,
      partner_id TEXT NOT NULL,
      encrypted_partner_key TEXT NOT NULL,
      environment TEXT NOT NULL DEFAULT 'live',
      redirect_uri TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE(channel, partner_id, environment)
    );

    CREATE TABLE IF NOT EXISTS shop_app_authorizations (
      id TEXT PRIMARY KEY,
      shop_pk TEXT NOT NULL,
      shop_id TEXT NOT NULL,
      app_id TEXT NOT NULL,
      app_category TEXT NOT NULL,
      encrypted_access_token TEXT,
      encrypted_refresh_token TEXT,
      token_expire_at INTEGER,
      auth_status TEXT NOT NULL DEFAULT 'ACTIVE',
      scope TEXT,
      verified_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE(shop_pk, app_id)
    );

    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      shop_id TEXT NOT NULL,
      order_sn TEXT NOT NULL UNIQUE,
      channel TEXT NOT NULL,
      status TEXT NOT NULL,
      warehouse_status TEXT NOT NULL DEFAULT 'CHO_XAC_NHAN',
      total_amount REAL NOT NULL DEFAULT 0,
      currency TEXT NOT NULL DEFAULT 'VND',
      buyer_name TEXT,
      buyer_phone TEXT,
      tracking_number TEXT,
      shipping_carrier TEXT,
      r2_payload_key TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS order_items (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL,
      order_sn TEXT NOT NULL,
      sku TEXT NOT NULL,
      item_name TEXT NOT NULL,
      quantity INTEGER NOT NULL DEFAULT 1,
      price REAL NOT NULL DEFAULT 0,
      image_url TEXT,
      created_at INTEGER NOT NULL
    );
  `);
  sqlite.exec(
    readFileSync(resolve(__dirname, '../../services/app/migrations/0008_order_event_sequencing.sql'), 'utf8')
  );

  function createStatement(sql: string, boundArgs: any[] = []) {
    return {
      bind(...args: any[]) {
        return createStatement(sql, args);
      },
      async first<T = any>(): Promise<T | null> {
        const stmt = sqlite.prepare(sql);
        const row = stmt.get(...boundArgs) as T | undefined;
        return (row !== undefined) ? row : null;
      },
      async all<T = any>(): Promise<{ results: T[] }> {
        const stmt = sqlite.prepare(sql);
        const rows = stmt.all(...boundArgs) as T[];
        return { results: rows };
      },
      async run(): Promise<{ meta: { changes: number } }> {
        const stmt = sqlite.prepare(sql);
        const res = stmt.run(...boundArgs);
        return { meta: { changes: Number(res.changes) } };
      }
    };
  }

  return {
    prepare(sql: string) {
      return createStatement(sql);
    },
    async batch(statements: any[]) {
      for (const s of statements) {
        if (s && typeof s.run === 'function') {
          await s.run();
        }
      }
      return statements.map(() => ({ meta: { changes: 1 }, success: true }));
    },
    async exec(sql: string) {
      sqlite.exec(sql);
      return { count: 1, duration: 0 };
    },
    _raw: sqlite
  };
}

describe('R12: Strict D1 Persistence Readback & Sync Contract Tests', () => {
  const masterKey = 'test-master-encryption-key-minimum-32-chars-long!';
  const jwtSecret = 'test-jwt-secret-key-minimum-32-chars-for-unit-testing!';

  it('TC-R12-01: ShopCredentialsService.upsertShop throws D1_WRITE_FAILED if changes < 1 or meta missing', async () => {
    const credService = new ShopCredentialsService(masterKey);

    const brokenDb = {
      prepare(sql: string) {
        return {
          bind(...args: any[]) {
            return {
              async run() {
                return { meta: { changes: 0 } };
              },
              async first() {
                return null;
              }
            };
          }
        };
      }
    } as any;

    await assert.rejects(
      async () => {
        await credService.upsertShop(brokenDb, {
          id: 'shop_shopee_fail1',
          channel: 'shopee',
          shop_id: 'fail1',
          shop_name: 'Fail Shop',
          partner_id: '123456',
          partner_key: 'test_key'
        });
      },
      (err: any) => {
        assert.ok(err.message.includes('D1_WRITE_FAILED'), `Expected D1_WRITE_FAILED but got: ${err.message}`);
        return true;
      }
    );
  });

  it('TC-R12-02: ShopCredentialsService.upsertShop throws PERSISTENCE_READBACK_FAILED if readback is null', async () => {
    const credService = new ShopCredentialsService(masterKey);

    const nullReadbackDb = {
      prepare(sql: string) {
        return {
          bind(...args: any[]) {
            return {
              async run() {
                return { meta: { changes: 1 } };
              },
              async first() {
                // simulate failed readback
                return null;
              }
            };
          }
        };
      }
    } as any;

    await assert.rejects(
      async () => {
        await credService.upsertShop(nullReadbackDb, {
          id: 'shop_shopee_fail2',
          channel: 'shopee',
          shop_id: 'fail2',
          shop_name: 'Fail Shop 2',
          partner_id: '123456',
          partner_key: 'test_key'
        });
      },
      (err: any) => {
        assert.ok(err.message.includes('PERSISTENCE_READBACK_FAILED'), `Expected PERSISTENCE_READBACK_FAILED but got: ${err.message}`);
        assert.ok(err.message.includes('not found after write'));
        return true;
      }
    );
  });

  it('TC-R12-03: ShopCredentialsService.upsertShop throws PERSISTENCE_READBACK_FAILED if attributes mismatch', async () => {
    const credService = new ShopCredentialsService(masterKey);

    const mismatchDb = {
      prepare(sql: string) {
        return {
          bind(...args: any[]) {
            return {
              async run() {
                return { meta: { changes: 1 } };
              },
              async first() {
                // Return mismatched channel
                return { id: 'shop_shopee_fail3', channel: 'lazada', shop_id: 'fail3', shop_name: 'Fail Shop 3', auth_status: 'UNVERIFIED' };
              }
            };
          }
        };
      }
    } as any;

    await assert.rejects(
      async () => {
        await credService.upsertShop(mismatchDb, {
          id: 'shop_shopee_fail3',
          channel: 'shopee',
          shop_id: 'fail3',
          shop_name: 'Fail Shop 3',
          partner_id: '123456',
          partner_key: 'test_key'
        });
      },
      (err: any) => {
        assert.ok(err.message.includes('PERSISTENCE_READBACK_FAILED'), `Expected PERSISTENCE_READBACK_FAILED but got: ${err.message}`);
        assert.ok(err.message.includes('attributes mismatch'));
        return true;
      }
    );
  });

  function createEnv(d1: any) {
    return {
      DB: d1,
      BUCKET: {
        async put() { return {}; },
        async get() { return null; },
        async delete() { return {}; }
      },
      OMIHUB_MASTER_ENCRYPTION_KEY: masterKey,
      OMIHUB_JWT_SECRET: jwtSecret,
      OMIHUB_ENFORCE_AUTH: 'true',
      ENVIRONMENT: 'production' as const,
    };
  }

  it('TC-R12-04: POST /api/v1/shops returns HTTP 500 when PERSISTENCE_READBACK_FAILED or D1_WRITE_FAILED is thrown', async () => {
    const db = createInMemoryD1() as any;
    const staffService = new StaffAuthService(jwtSecret);

    const brokenD1 = {
      prepare(sql: string) {
        if (sql.includes('INSERT INTO shops')) {
          return {
            bind(...args: any[]) {
              return {
                async run() {
                  return { meta: { changes: 0 } }; // triggers D1_WRITE_FAILED
                }
              };
            }
          };
        }
        return db.prepare(sql);
      }
    };

    const token = await staffService.issueJwt({
      id: 'usr_admin',
      tenantId: 'default',
      role: 'ADMIN',
      email: 'admin@shophuyvan.vn',
      fullName: 'Admin User',
      allowedShopIds: ['*'],
      status: 'ACTIVE',
      createdAt: Date.now(),
      updatedAt: Date.now()
    });

    const req = new Request('http://localhost/api/v1/shops', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({
        channel: 'shopee',
        shop_id: '999888',
        shop_name: 'Test Fail Write',
        partner_id: '2032989',
        partner_key: 'test_partner_key'
      })
    });

    const env = createEnv(brokenD1);
    const res = await app.fetch(req, env as any);

    assert.equal(res.status, 500, 'Must return HTTP 500 when D1 write/readback fails');
    const json = await res.json() as any;
    assert.equal(json.success, false);
    assert.ok(json.error?.message?.includes('D1_WRITE_FAILED'));
  });

  it('TC-R12-05: POST /api/v1/shops/:shopId/sync-orders response contract contains syncedCount', async () => {
    const db = createInMemoryD1() as any;
    const staffService = new StaffAuthService(jwtSecret);
    const credService = new ShopCredentialsService(masterKey);

    // Insert an active shop with properly encrypted credentials and tokens
    await credService.upsertShop(db, {
      id: 'shop_shopee_777',
      channel: 'shopee',
      shop_id: '777',
      shop_name: 'Test Shop 777',
      partner_id: '2032989',
      partner_key: 'test_partner_key_123',
      access_token: 'valid_mock_access_token',
      refresh_token: 'valid_mock_refresh_token',
      token_expire_at: Date.now() + 86400000
    });

    const token = await staffService.issueJwt({
      id: 'usr_admin',
      tenantId: 'default',
      role: 'ADMIN',
      email: 'admin@shophuyvan.vn',
      fullName: 'Admin User',
      allowedShopIds: ['*'],
      status: 'ACTIVE',
      createdAt: Date.now(),
      updatedAt: Date.now()
    });

    // Mock fetch for Shopee connector order list & details
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
        const urlStr = String(input);
        if (urlStr.includes('/api/v2/order/get_order_list')) {
          return new Response(JSON.stringify({
            error: '',
            message: '',
            response: {
              order_list: [{ order_sn: 'ORDER_SN_R12_TEST_01' }],
              more: false,
              next_cursor: ''
            }
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (urlStr.includes('/api/v2/order/get_order_detail')) {
          return new Response(JSON.stringify({
            error: '',
            message: '',
            response: {
              order_list: [{
                order_sn: 'ORDER_SN_R12_TEST_01',
                order_status: 'READY_TO_SHIP',
                total_amount: 199000,
                currency: 'VND',
                buyer_user: { buyer_username: 'test_buyer' },
                recipient_address: { name: 'Test Buyer' },
                item_list: [{
                  item_sku: 'SKU_TEST_01',
                  item_name: 'Test Product R12',
                  model_quantity_purchased: 1,
                  model_discounted_price: 199000,
                  image_info: { image_url: 'https://example.com/img.jpg' }
                }]
              }]
            }
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return originalFetch(input, init);
      };

      const req = new Request('http://localhost/api/v1/shops/777/sync-orders', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({
          channel: 'shopee'
        })
      });

      const env = createEnv(db);
      const res = await app.fetch(req, env as any);

      assert.equal(res.status, 200);
      const json = await res.json() as any;
      assert.equal(json.success, true);
      assert.ok(json.data);
      assert.equal(typeof json.data.syncedCount, 'number', 'syncedCount must be a number');
      assert.equal(json.data.syncedCount, 1, 'syncedCount must be 1 for 1 synced order');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('TC-R12-06: Verify omihub-live-bootstrap.js contains escapeHtml function and sanitized table row rendering', () => {
    const bootstrapJsPath = resolve(__dirname, '../../apps/fe/js/dashboard/omihub-live-bootstrap.js');
    const content = readFileSync(bootstrapJsPath, 'utf8');

    assert.ok(content.includes('function escapeHtml(str)'), 'omihub-live-bootstrap.js must define escapeHtml');
    assert.ok(content.includes('${escapedName}'), 'omihub-live-bootstrap.js must use escapedName in shop table');
    assert.ok(content.includes('data.syncedCount'), 'quickSyncShop must check data.syncedCount');
  });
});
