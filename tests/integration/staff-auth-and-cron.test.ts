import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import workerEntrypoint, { app } from '../../services/app/src/index.ts';
import { ShopCredentialsService } from '../../services/app/src/modules/auth/shop-credentials.service.ts';

describe('Step 3 Integration: Internal Staff RBAC & 10-Minute Scheduled Cron Reconciliation', () => {
  const masterKey = 'omihub-master-secret-key-32-chars-long!';
  const jwtSecret = 'omihub-jwt-signing-secret-32-chars!';

  function createStatefulMockEnv() {
    const usersTable = new Map<string, any>();
    const shopsTable = new Map<string, any>();
    const ordersTable = new Map<string, any>();
    const auditLogs: any[] = [];
    const r2Storage = new Map<string, string>();

    const mockBucket = {
      async put(key: string, body: string) {
        r2Storage.set(key, body);
        return {} as any;
      },
      async get(key: string) {
        const val = r2Storage.get(key);
        if (!val) return null;
        return {
          body: val,
          async text() {
            return val;
          },
        } as any;
      },
    } as any;

    const createStmt = (sql: string, args: any[] = []) => ({
      sql,
      args,
      bind(...boundArgs: any[]) {
        return createStmt(sql, boundArgs);
      },
      async run() {
        if (sql.includes('INSERT INTO shops')) {
          shopsTable.set(`${args[1]}:${args[2]}`, {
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
            access_token: args[15],
            refresh_token: args[16],
            token_expire_at: args[17],
            sync_orders: 1,
            sync_inventory: 1,
            created_at: args[18],
            updated_at: args[19],
          });
        } else if (sql.includes('UPDATE shops')) {
          const channel = args[4];
          const shopId = args[5];
          const existing = shopsTable.get(`${channel}:${shopId}`);
          let changes = 0;
          if (existing) {
            existing.access_token = args[0];
            existing.refresh_token = args[1];
            existing.token_expire_at = args[2];
            existing.auth_status = 'ACTIVE';
            existing.updated_at = args[3];
            changes = 1;
          }
          return { meta: { changes }, success: true };
        } else if (sql.includes('INSERT INTO audit_logs')) {
          auditLogs.push({ sql, args });
          return { meta: { changes: 1 }, success: true };
        }
        return { meta: { changes: 1 }, success: true };
      },
      async first() {
        if (sql.includes("SELECT id FROM users WHERE role = 'ADMIN'")) {
          const admin = Array.from(usersTable.values()).find((u) => u.role === 'ADMIN');
          return admin ? { id: admin.id } : null;
        }
        if (sql.includes('SELECT * FROM users WHERE email = ?')) {
          return usersTable.get(args[0]) ?? null;
        }
        if (sql.includes('SELECT * FROM users WHERE id = ?')) {
          return Array.from(usersTable.values()).find((u) => u.id === args[0]) ?? null;
        }
        if (sql.includes('FROM shops WHERE channel = ?')) {
          return shopsTable.get(`${args[0]}:${args[1]}`) ?? null;
        }
        if (sql.includes('COUNT(*) as total FROM orders')) {
          if (sql.includes('WHERE shop_id = ?')) {
            const count = Array.from(ordersTable.values()).filter((o) => o.shop_id === args[0]).length;
            return { total: count };
          }
          return { total: ordersTable.size };
        }
        return null;
      },
      async all() {
        if (sql.includes('FROM users')) {
          return { results: Array.from(usersTable.values()) };
        }
        if (sql.includes('FROM shops')) {
          return { results: Array.from(shopsTable.values()) };
        }
        if (sql.includes('FROM orders')) {
          if (sql.includes('WHERE shop_id = ?')) {
            return {
              results: Array.from(ordersTable.values()).filter((o) => o.shop_id === args[0]),
            };
          }
          return { results: Array.from(ordersTable.values()) };
        }
        return { results: [] };
      },
    });

    const mockDb = {
      prepare(sql: string) {
        return createStmt(sql);
      },
      async batch(statements: any[]) {
        for (const s of statements) {
          if (s.sql?.includes('INSERT INTO users')) {
            usersTable.set(s.args[2], {
              id: s.args[0],
              tenant_id: s.args[1],
              email: s.args[2],
              password_hash: s.args[3],
              full_name: s.args[4],
              role: s.args[5],
              allowed_shop_ids_json: s.args[6],
              status: 'ACTIVE',
              created_at: s.args[7],
              updated_at: s.args[8],
            });
          } else if (s.sql?.includes('UPDATE users')) {
            const target = Array.from(usersTable.values()).find((u) => u.id === s.args[4]);
            if (target) {
              target.role = s.args[0];
              target.allowed_shop_ids_json = s.args[1];
              target.status = s.args[2];
              target.updated_at = s.args[3];
            }
          } else if (s.sql?.includes('INSERT INTO orders')) {
            ordersTable.set(s.args[2], {
              id: s.args[0],
              shop_id: s.args[1],
              order_sn: s.args[2],
              channel: s.args[3],
              status: s.args[4],
              warehouse_status: s.args[5],
              total_amount: s.args[6],
            });
          } else if (s.sql?.includes('INSERT INTO audit_logs')) {
            auditLogs.push({ sql: s.sql, args: s.args });
          }
        }
        return [];
      },
    } as any;

    const env = {
      DB: mockDb,
      BUCKET: mockBucket,
      OMIHUB_MASTER_ENCRYPTION_KEY: masterKey,
      OMIHUB_JWT_SECRET: jwtSecret,
      OMIHUB_ENFORCE_AUTH: 'true',
      ENVIRONMENT: 'production' as const,
    };

    return { env, usersTable, shopsTable, ordersTable, auditLogs, r2Storage };
  }

  it('should enforce JWT authentication & per-shop RBAC across internal staff roles', async () => {
    const { env } = createStatefulMockEnv();

    // 1. Unauthenticated request must fail with 401 when OMIHUB_ENFORCE_AUTH="true"
    const unauthRes = await app.fetch(new Request('https://omihub.api/api/v1/shops'), env as any);
    assert.equal(unauthRes.status, 401);

    // 2. Bootstrap initial ADMIN account
    const bootRes = await app.fetch(
      new Request('https://omihub.api/api/v1/auth/bootstrap-admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'nghiemchihuy@gmail.com',
          password: 'AdminStrongPassword2026!',
          fullName: 'Nghiêm Chí Huy',
        }),
      }),
      env as any
    );
    assert.equal(bootRes.status, 200);
    const bootJson = (await bootRes.json()) as any;
    assert.equal(bootJson.success, true);
    assert.equal(bootJson.data.user.role, 'ADMIN');
    const adminToken = bootJson.data.token;
    assert.ok(adminToken);

    // 3. Second bootstrap attempt must return 409 CONFLICT
    const bootAgainRes = await app.fetch(
      new Request('https://omihub.api/api/v1/auth/bootstrap-admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'hacker@example.com',
          password: 'HackerPassword123!',
          fullName: 'Unauthorized',
        }),
      }),
      env as any
    );
    assert.equal(bootAgainRes.status, 409);

    // 4. Admin configures 2 shops (Shop A & Shop B)
    for (const shop of [
      { id: 's1', channel: 'shopee', shop_id: 'shop_hcm_01', shop_name: 'Kho Gia Dụng HCM', partner_id: '2032909', partner_key: 'key_a' },
      { id: 's2', channel: 'lazada', shop_id: 'shop_lzd_02', shop_name: 'Huy Vân Lazada', partner_id: '135731', partner_key: 'key_b' },
    ]) {
      const res = await app.fetch(
        new Request('https://omihub.api/api/v1/shops', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${adminToken}`,
          },
          body: JSON.stringify(shop),
        }),
        env as any
      );
      assert.equal(res.status, 200);
    }

    // 5. Admin creates a PACKER staff user restricted strictly to 'shop_hcm_01'
    const createStaffRes = await app.fetch(
      new Request('https://omihub.api/api/v1/staff', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          email: 'packer.nam@omihub.vn',
          password: 'PackerPassword123!',
          fullName: 'Trần Văn Nam',
          role: 'PACKER',
          allowedShopIds: ['shop_hcm_01'],
        }),
      }),
      env as any
    );
    assert.equal(createStaffRes.status, 200);

    // 6. Staff logs in with email & password
    const loginRes = await app.fetch(
      new Request('https://omihub.api/api/v1/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'packer.nam@omihub.vn',
          password: 'PackerPassword123!',
        }),
      }),
      env as any
    );
    assert.equal(loginRes.status, 200);
    const loginJson = (await loginRes.json()) as any;
    const staffToken = loginJson.data.token;
    assert.equal(loginJson.data.user.role, 'PACKER');

    // 7. Staff can list ONLY their assigned shop ('shop_hcm_01')
    const staffShopsRes = await app.fetch(
      new Request('https://omihub.api/api/v1/shops', {
        headers: { Authorization: `Bearer ${staffToken}` },
      }),
      env as any
    );
    const staffShopsJson = (await staffShopsRes.json()) as any;
    assert.equal(staffShopsJson.data.length, 1);
    assert.equal(staffShopsJson.data[0].shop_id, 'shop_hcm_01');

    // 8. Staff attempting to query orders of unauthorized 'shop_lzd_02' must get 403 FORBIDDEN
    const forbiddenOrdersRes = await app.fetch(
      new Request('https://omihub.api/api/v1/orders?shop_id=shop_lzd_02', {
        headers: { Authorization: `Bearer ${staffToken}` },
      }),
      env as any
    );
    assert.equal(forbiddenOrdersRes.status, 403);

    // 9. Staff attempting to access ADMIN-only Shopee Ads suggestions must get 403 FORBIDDEN
    const forbiddenAdsRes = await app.fetch(
      new Request('https://omihub.api/api/v1/ads/suggestions?shop_id=shop_hcm_01', {
        headers: { Authorization: `Bearer ${staffToken}` },
      }),
      env as any
    );
    assert.equal(forbiddenAdsRes.status, 403);

    // 10. Staff CAN access orders of their authorized 'shop_hcm_01'
    const allowedOrdersRes = await app.fetch(
      new Request('https://omihub.api/api/v1/orders?shop_id=shop_hcm_01', {
        headers: { Authorization: `Bearer ${staffToken}` },
      }),
      env as any
    );
    assert.equal(allowedOrdersRes.status, 200);

    // 11. When OMIHUB_ENFORCE_AUTH="false" (active E2E dev mode), requests bypass login frictionlessly
    const openEnv = { ...env, ENVIRONMENT: 'test', OMIHUB_ENFORCE_AUTH: 'false' };
    const openShopsRes = await app.fetch(new Request('https://omihub.api/api/v1/shops'), openEnv as any);
    assert.equal(openShopsRes.status, 200);

    // Production always requires an authenticated staff session, regardless of toggle drift.
    const unsafeProduction = { ...env, OMIHUB_ENFORCE_AUTH: 'false' };
    const blocked = await app.fetch(new Request('https://omihub.api/api/v1/shops'), unsafeProduction as any);
    assert.equal(blocked.status, 401);
  });

  it('should run 10-minute scheduled cron handler to rotate expiring tokens and catch up missed orders', async () => {
    const { env, ordersTable, r2Storage, auditLogs } = createStatefulMockEnv();
    const credService = new ShopCredentialsService(masterKey);

    // Seed an active Shopee shop whose token is expiring in 3 minutes
    await credService.upsertShop(env.DB, {
      id: 'shop_cron_01',
      channel: 'shopee',
      shop_id: '88776655',
      shop_name: 'Gia Dụng Huy Vân Live',
      partner_id: '2032909',
      partner_key: 'live_secret_2032909',
      access_token: 'expiring_cron_token_v1',
      refresh_token: 'valid_cron_refresh_v1',
      token_expire_at: Date.now() + 3 * 60 * 1000,
    });

    // Mock global fetch for Shopee token refresh + order list + order detail
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/v2/auth/access_token/get')) {
        return new Response(
          JSON.stringify({
            error: '',
            message: '',
            response: {
              access_token: 'cron_refreshed_access_token_v2',
              refresh_token: 'cron_refreshed_refresh_token_v2',
              expire_in: 14400,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/api/v2/order/get_order_list')) {
        return new Response(
          JSON.stringify({
            error: '',
            message: '',
            response: {
              more: false,
              order_list: [{ order_sn: '261119CRON001' }],
            },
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
                  order_sn: '261119CRON001',
                  order_status: 'READY_TO_SHIP',
                  currency: 'VND',
                  total_amount: 590000,
                  buyer_username: 'khach_cron_catchup',
                  shipping_carrier: 'Shopee Xpress',
                  cod: true,
                  payment_method: 'Cash on Delivery',
                  package_list: [{ package_number: 'OFGCRON001' }],
                  item_list: [
                    {
                      item_id: 1001,
                      item_sku: 'K258',
                      item_name: 'Bộ tua vít 24 đầu',
                      model_quantity_purchased: 1,
                      model_discounted_price: 590000,
                    },
                  ],
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/api/v2/logistics/get_tracking_number')) {
        return new Response(
          JSON.stringify({
            error: '',
            message: '',
            response: { tracking_number: 'SPXVNCRON001' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ error: 'UNEXPECTED_URL', url }), { status: 400 });
    }) as typeof fetch;

    try {
      const pendingPromises: Promise<unknown>[] = [];
      await workerEntrypoint.scheduled(
        { cron: '*/10 * * * *', scheduledTime: Date.now() },
        env as any,
        {
          waitUntil(p: Promise<unknown>) {
            pendingPromises.push(p);
          },
        }
      );

      assert.equal(pendingPromises.length, 1);
      await Promise.all(pendingPromises);

      // 1. Verify token was rotated and decrypted value matches new token
      const decryptedAfterCron = await credService.getDecryptedShop(env.DB, 'shopee', '88776655');
      assert.ok(decryptedAfterCron);
      assert.equal(decryptedAfterCron.tokens?.accessToken, 'cron_refreshed_access_token_v2');
      assert.equal(decryptedAfterCron.tokens?.refreshToken, 'cron_refreshed_refresh_token_v2');

      // 2. Verify missed order '261119CRON001' was caught up into D1 & R2
      assert.equal(ordersTable.has('261119CRON001'), true);
      const r2Keys = Array.from(r2Storage.keys());
      assert.ok(r2Keys.some((k) => k.startsWith('webhooks/shopee/') && k.includes('261119CRON001')));

      // 3. Verify cron audit summary was recorded
      assert.ok(auditLogs.some((log) => log.sql.includes('CRON_RECONCILE_SUMMARY')));
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
