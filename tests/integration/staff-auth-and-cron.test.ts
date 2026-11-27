import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import workerEntrypoint, { app } from '../../services/app/src/index.ts';
import { ShopCredentialsService } from '../../services/app/src/modules/auth/shop-credentials.service.ts';
import {
  StaffAuthService,
  verifyActiveSession,
  type StaffRole,
} from '../../services/app/src/modules/auth/staff-auth.service.ts';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';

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

describe('R39 P1-06 Core Auth: Atomic RBAC Mutation & Immediate Session Invalidation', () => {
  const MIGRATIONS_DIR = path.resolve(import.meta.dirname, '../../services/app/migrations');
  const CANONICAL_MIGRATIONS = [
    '0001_initial_schema.sql',
    '0002_saas_modules_schema.sql',
    '0003_schema_fixes.sql',
    '0004_oauth_sessions.sql',
    '0005_marketplace_apps.sql',
    '0006_packing_proof_index.sql',
    '0008_order_event_sequencing.sql',
    '0009_sales_inventory_tiktok_bridge.sql',
    '0010_owner_access_and_archive.sql',
    '0011_order_tracking_payment.sql',
    '0012_order_logistics_timelines.sql',
    '0013_d1_perf_indexes.sql',
    '0014_inventory_variant_recipes.sql',
    '0015_inventory_pool_drafts.sql',
    '0016_inventory_order_reservations.sql',
    '0017_finance_evidence_and_events.sql',
    '0018_inventory_pool_runtime_activation_gate.sql',
  ] as const;
  const PRE_0010_MIGRATIONS = CANONICAL_MIGRATIONS.slice(0, 8);
  const JWT_SECRET = 'r39-p106-auth-jwt-secret-min-32-chars!!';
  const MASTER_KEY = 'r39-p106-auth-master-key-min-32-chars!';

  function buildAuthTestDb(migrations: ReadonlyArray<string> = CANONICAL_MIGRATIONS) {
    const sqlite = new DatabaseSync(':memory:');
    for (const file of migrations) {
      sqlite.exec(readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'));
    }

    const now = Date.now();
    sqlite.prepare(`INSERT OR IGNORE INTO tenants (id, name, plan_tier, status, created_at) VALUES ('inhouse_default', 'ERP', 'ENTERPRISE', 'ACTIVE', ?)`).run(now);
    sqlite.prepare(`INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, created_at, updated_at) VALUES ('sA', 'shopee', 'shopA', 'Shop A', 'ACTIVE', ?, ?)`).run(now, now);
    sqlite.prepare(`INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, created_at, updated_at) VALUES ('sB', 'lazada', 'shopB', 'Shop B', 'ACTIVE', ?, ?)`).run(now, now);
    sqlite.prepare(`INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at) VALUES ('ord_a', 'shopA', 'SN-A-1', 'shopee', 'READY_TO_SHIP', 'CHO_DONG_GOI', 100000, 'VND', ?, ?)`).run(now, now);
    sqlite.prepare(`INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at) VALUES ('ord_b', 'shopB', 'SN-B-1', 'lazada', 'READY_TO_SHIP', 'CHO_DONG_GOI', 200000, 'VND', ?, ?)`).run(now, now);
    sqlite.prepare(
      `INSERT INTO inventory (id, sku, barcode, product_name, shelf_location, stock_quantity, reserved_quantity, min_stock_alert, cost_price, selling_price, updated_at)
       VALUES ('inv_k1', 'SKU_P106', '893999', 'SKU P106 Test', 'A1', 50, 0, 5, 50000, 99000, ?)`
    ).run(now);
    sqlite.prepare(
      `INSERT INTO stock_movements_ledger (id, idempotency_key, sku, shop_id, movement_type, delta_physical, delta_reserved, physical_after, reserved_after, operator_id, note, created_at)
       VALUES ('lg_b_secret', 'idem_b_1', 'SKU_P106', 'shopB', 'MANUAL_EDIT', 5, 0, 50, 0, 'lead_op', 'PRIVATE_SHOP_B_LEDGER_NOTE', ?)`
    ).run(now);

    if (migrations.includes('0010_owner_access_and_archive.sql')) {
      sqlite.prepare(`INSERT OR REPLACE INTO system_auth_settings (key, value, updated_at) VALUES ('strict_user_existence', 'true', ?)`).run(now);
    }

    const baseD1 = createD1(sqlite);
    const authQueries: string[] = [];
    const wrapStmt = (stmt: any, sql: string): any => ({
      sql,
      bind(...args: unknown[]) {
        return wrapStmt(stmt.bind(...args), sql);
      },
      async first() {
        if (sql.includes('FROM (SELECT 1) AS _anchor')) authQueries.push(sql);
        return stmt.first();
      },
      async all() {
        return stmt.all();
      },
      async run() {
        return stmt.run();
      },
    });
    const spyDb = {
      prepare: (sql: string) => wrapStmt(baseD1.prepare(sql), sql),
      batch: (stmts: any[]) => baseD1.batch(stmts),
    } as unknown as D1Database;

    const r2 = createR2();
    const env = {
      DB: spyDb,
      BUCKET: r2.bucket,
      EVIDENCE_BUCKET: r2.bucket,
      R2_MEDIA: r2.bucket,
      OMIHUB_JWT_SECRET: JWT_SECRET,
      OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
      OMIHUB_ENFORCE_AUTH: 'true',
      ENVIRONMENT: 'production' as const,
    };

    return {
      sqlite,
      env,
      authQueries,
      resetAuthSpy: () => { authQueries.length = 0; },
    };
  }

  async function seedOwnerAndStaff(sqlite: DatabaseSync, env: any, auth: StaffAuthService) {
    const owner = await auth.createStaffUser(env.DB, {
      email: 'owner@shophuyvan.vn',
      password: 'OwnerStrongPassword#2026',
      fullName: 'Owner Huy Van',
      role: 'ADMIN',
      allowedShopIds: ['*'],
      operatorId: 'system_bootstrap',
    });
    sqlite
      .prepare(
        `INSERT INTO staff_session_controls (user_id, token_version, min_iat_sec, is_owner, revoked_permanently, updated_at)
         VALUES (?, 1, 0, 1, 0, ?)
         ON CONFLICT(user_id) DO UPDATE SET is_owner = 1;`
      )
      .run(owner.user.id, Date.now());

    const lead = await auth.createStaffUser(env.DB, {
      email: 'lead@shophuyvan.vn',
      password: 'LeadStrongPassword#2026',
      fullName: 'Warehouse Lead',
      role: 'WAREHOUSE_LEAD',
      allowedShopIds: ['*'],
      operatorId: owner.user.id,
    });
    sqlite
      .prepare(
        `INSERT OR IGNORE INTO staff_session_controls (user_id, token_version, min_iat_sec, is_owner, revoked_permanently, updated_at)
         VALUES (?, 1, 0, 0, 0, ?)`
      )
      .run(lead.user.id, Date.now());

    const peer = await auth.createStaffUser(env.DB, {
      email: 'peer@shophuyvan.vn',
      password: 'PeerStrongPassword#2026',
      fullName: 'Peer Operator',
      role: 'OPERATOR',
      allowedShopIds: ['shopB'],
      operatorId: owner.user.id,
    });
    sqlite
      .prepare(
        `INSERT OR IGNORE INTO staff_session_controls (user_id, token_version, min_iat_sec, is_owner, revoked_permanently, updated_at)
         VALUES (?, 1, 0, 0, 0, ?)`
      )
      .run(peer.user.id, Date.now());

    return { owner, lead, peer };
  }

  async function loginViaHttp(env: any, email: string, password: string) {
    const res = await app.fetch(
      new Request('https://omihub.api/api/v1/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      }),
      env
    );
    const json = (await res.json()) as any;
    return { status: res.status, json };
  }

  it('P1-06-01: permission downgrade atomically revokes prior JWT, preserves unaffected peers, succeeds on same-second fresh login, and keeps 1 coalesced D1 read', async () => {
    const { sqlite, env, authQueries, resetAuthSpy } = buildAuthTestDb();
    const auth = new StaffAuthService(JWT_SECRET);
    const { owner, lead, peer } = await seedOwnerAndStaff(sqlite, env, auth);

    const fixedMs = Math.floor(Date.now() / 1000) * 1000 + 250;
    const origNow = Date.now;
    Date.now = () => fixedMs;
    try {
      const loginBefore = await loginViaHttp(env, 'lead@shophuyvan.vn', 'LeadStrongPassword#2026');
      assert.equal(loginBefore.status, 200);
      const staleLeadJwt = loginBefore.json.data.token as string;
      const staleClaims = await auth.verifyJwt(staleLeadJwt);
      assert.equal(staleClaims.tv, 1);

      const peerLogin = await loginViaHttp(env, 'peer@shophuyvan.vn', 'PeerStrongPassword#2026');
      assert.equal(peerLogin.status, 200);
      const peerJwt = peerLogin.json.data.token as string;

      // 1. Before downgrade: WAREHOUSE_LEAD reads GLOBAL/GLOBAL_SKU ledger + shopB orders in exactly 1 coalesced auth read/req
      resetAuthSpy();
      const preLedger = await app.fetch(
        new Request('https://omihub.api/api/v1/inventory/ledger?sku=SKU_P106', {
          headers: { Authorization: `Bearer ${staleLeadJwt}` },
        }),
        env
      );
      assert.equal(preLedger.status, 200);
      const preLedgerJson = (await preLedger.json()) as any;
      assert.equal(preLedgerJson.meta.ledgerScope, 'GLOBAL');
      assert.equal(preLedgerJson.meta.balanceScope, 'GLOBAL_SKU');
      assert.equal(preLedgerJson.data[0].note, 'PRIVATE_SHOP_B_LEDGER_NOTE');
      assert.equal(authQueries.length, 1, 'Hot-path auth must run strictly 1 coalesced D1 read');

      const preOrdersB = await app.fetch(
        new Request('https://omihub.api/api/v1/orders?shop_id=shopB', {
          headers: { Authorization: `Bearer ${staleLeadJwt}` },
        }),
        env
      );
      assert.equal(preOrdersB.status, 200);

      // 2. Same-second ADMIN downgrade: WAREHOUSE_LEAD ['*'] -> PACKER ['shopA']
      const putRes = await app.fetch(
        new Request(`https://omihub.api/api/v1/staff/${lead.user.id}/permissions`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${owner.token}`,
          },
          body: JSON.stringify({ role: 'PACKER', allowedShopIds: [' shopA ', ''], status: 'ACTIVE' }),
        }),
        env
      );
      assert.equal(putRes.status, 200);

      const ctrlAfter = sqlite
        .prepare('SELECT token_version, min_iat_sec, is_owner, revoked_permanently FROM staff_session_controls WHERE user_id = ?')
        .get(lead.user.id) as any;
      assert.equal(ctrlAfter.token_version, 2);
      assert.equal(ctrlAfter.min_iat_sec, Math.floor(fixedMs / 1000) + 1);
      assert.equal(ctrlAfter.is_owner, 0);
      assert.equal(ctrlAfter.revoked_permanently, 0);

      // 3. Stale WAREHOUSE_LEAD JWT MUST fail 401 across ALL shared Core routes immediately
      for (const route of [
        '/api/v1/inventory/ledger?sku=SKU_P106',
        '/api/v1/orders?shop_id=shopA',
        '/api/v1/orders?shop_id=shopB',
        '/api/v1/auth/me',
        '/api/v1/auth/app-shell',
      ]) {
        const deniedRes = await app.fetch(
          new Request(`https://omihub.api${route}`, {
            headers: { Authorization: `Bearer ${staleLeadJwt}` },
          }),
          env
        );
        assert.equal(deniedRes.status, 401, `Stale JWT must fail 401 on ${route}`);
        const deniedJson = (await deniedRes.json()) as any;
        assert.match(deniedJson.error.message, /SESSION_REVOKED/);
      }

      // 4. Unaffected peer account must stay active (tv remains 1, HTTP 200)
      const peerCtrl = sqlite.prepare('SELECT token_version FROM staff_session_controls WHERE user_id = ?').get(peer.user.id) as any;
      assert.equal(peerCtrl.token_version, 1);
      const peerOk = await app.fetch(
        new Request('https://omihub.api/api/v1/orders?shop_id=shopB', {
          headers: { Authorization: `Bearer ${peerJwt}` },
        }),
        env
      );
      assert.equal(peerOk.status, 200);

      // 5. Same-second fresh login gets tv=2 + PACKER ['shopA'] with 1 coalesced D1 read and scoped data
      const loginFresh = await loginViaHttp(env, 'lead@shophuyvan.vn', 'LeadStrongPassword#2026');
      assert.equal(loginFresh.status, 200);
      assert.equal(loginFresh.json.data.user.role, 'PACKER');
      assert.deepEqual(loginFresh.json.data.user.allowedShopIds, ['shopA']);
      const freshJwt = loginFresh.json.data.token as string;
      const freshClaims = await auth.verifyJwt(freshJwt);
      assert.equal(freshClaims.tv, 2);

      resetAuthSpy();
      const postLedger = await app.fetch(
        new Request('https://omihub.api/api/v1/inventory/ledger?sku=SKU_P106', {
          headers: { Authorization: `Bearer ${freshJwt}` },
        }),
        env
      );
      assert.equal(postLedger.status, 200);
      assert.equal(authQueries.length, 1, 'Post-mutation auth must stay strictly 1 coalesced D1 read');
      const postLedgerJson = (await postLedger.json()) as any;
      assert.equal(postLedgerJson.meta.ledgerScope, 'SHOP_SCOPED');
      assert.equal(postLedgerJson.meta.balanceScope, 'REDACTED');

      const okShopA = await app.fetch(
        new Request('https://omihub.api/api/v1/orders?shop_id=shopA', {
          headers: { Authorization: `Bearer ${freshJwt}` },
        }),
        env
      );
      assert.equal(okShopA.status, 200);

      const deniedShopB = await app.fetch(
        new Request('https://omihub.api/api/v1/orders?shop_id=shopB', {
          headers: { Authorization: `Bearer ${freshJwt}` },
        }),
        env
      );
      assert.equal(deniedShopB.status, 403);

      const freshShell = await app.fetch(
        new Request('https://omihub.api/api/v1/auth/app-shell', {
          headers: { Authorization: `Bearer ${freshJwt}` },
        }),
        env
      );
      assert.equal(freshShell.status, 200);
      const freshShellJson = (await freshShell.json()) as any;
      assert.equal(freshShellJson.data.user.role, 'PACKER');
      assert.deepEqual(freshShellJson.data.user.allowedShopIds, ['shopA']);
    } finally {
      Date.now = origNow;
      sqlite.close();
    }
  });

  it('P1-06-02: revokes legacy stateless JWTs (no tv/sv, min_iat_sec) and enforces authoritative role/shop parity on pre-0010 DBs', async () => {
    // A. Canonical DB with stateless legacy token (tv undefined)
    const { sqlite, env } = buildAuthTestDb();
    const auth = new StaffAuthService(JWT_SECRET);
    const { owner, lead } = await seedOwnerAndStaff(sqlite, env, auth);
    try {
      const statelessLeadJwt = await auth.issueJwt({
        id: lead.user.id,
        email: lead.user.email,
        fullName: lead.user.fullName,
        role: 'WAREHOUSE_LEAD',
        allowedShopIds: ['*'],
        status: 'ACTIVE',
        createdAt: lead.user.createdAt,
      });
      const preRes = await app.fetch(
        new Request('https://omihub.api/api/v1/inventory/ledger', {
          headers: { Authorization: `Bearer ${statelessLeadJwt}` },
        }),
        env
      );
      assert.equal(preRes.status, 200);

      const putRes = await app.fetch(
        new Request(`https://omihub.api/api/v1/staff/${lead.user.id}/permissions`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${owner.token}` },
          body: JSON.stringify({ role: 'PACKER', allowedShopIds: ['shopA'] }),
        }),
        env
      );
      assert.equal(putRes.status, 200);

      const staleStatelessRes = await app.fetch(
        new Request('https://omihub.api/api/v1/inventory/ledger', {
          headers: { Authorization: `Bearer ${statelessLeadJwt}` },
        }),
        env
      );
      assert.equal(staleStatelessRes.status, 401);
    } finally {
      sqlite.close();
    }

    // B. Pre-0010 DB (no staff_session_controls table): updateStaffPermissions + verifyActiveSession still fail closed via authoritative users check
    const pre0010 = buildAuthTestDb(PRE_0010_MIGRATIONS);
    try {
      const created = await auth.createStaffUser(pre0010.env.DB, {
        email: 'pre0010_op@shophuyvan.vn',
        password: 'Pre0010Password#2026',
        fullName: 'Pre0010 Op',
        role: 'OPERATOR',
        allowedShopIds: ['shopA', 'shopB'],
        operatorId: 'seed_admin',
      });
      const oldStatelessJwt = await auth.issueJwt(created.user);
      const oldClaims = await auth.verifyJwt(oldStatelessJwt);
      await verifyActiveSession(pre0010.env.DB, oldClaims);

      await auth.updateStaffPermissions(pre0010.env.DB, {
        targetUserId: created.user.id,
        role: 'OPERATOR',
        allowedShopIds: ['shopA'],
        operatorId: 'seed_admin',
      });

      await assert.rejects(() => verifyActiveSession(pre0010.env.DB, oldClaims), /SESSION_REVOKED/);
    } finally {
      pre0010.sqlite.close();
    }
  });

  it('P1-06-03: revokes sessions across role upgrade, shop removal, lock, and unlock (keeping pre-lock JWT dead after unlock)', async () => {
    const { sqlite, env } = buildAuthTestDb();
    const auth = new StaffAuthService(JWT_SECRET);
    const { owner } = await seedOwnerAndStaff(sqlite, env, auth);

    try {
      const staff = await auth.createStaffUser(env.DB, {
        email: 'mutable@shophuyvan.vn',
        password: 'MutablePassword#2026',
        fullName: 'Mutable Staff',
        role: 'PACKER',
        allowedShopIds: ['shopA'],
        operatorId: owner.user.id,
      });
      const packerJwt = (await loginViaHttp(env, 'mutable@shophuyvan.vn', 'MutablePassword#2026')).json.data.token as string;

      // 1. Upgrade: PACKER ['shopA'] -> WAREHOUSE_LEAD ['*']
      const upRes = await app.fetch(
        new Request(`https://omihub.api/api/v1/staff/${staff.user.id}/permissions`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${owner.token}` },
          body: JSON.stringify({ role: 'WAREHOUSE_LEAD', allowedShopIds: ['*'] }),
        }),
        env
      );
      assert.equal(upRes.status, 200);
      assert.equal(
        (await app.fetch(new Request('https://omihub.api/api/v1/inventory/ledger', { headers: { Authorization: `Bearer ${packerJwt}` } }), env)).status,
        401
      );
      const leadJwt = (await loginViaHttp(env, 'mutable@shophuyvan.vn', 'MutablePassword#2026')).json.data.token as string;
      const leadLedger = await app.fetch(new Request('https://omihub.api/api/v1/inventory/ledger', { headers: { Authorization: `Bearer ${leadJwt}` } }), env);
      assert.equal(leadLedger.status, 200);
      assert.equal(((await leadLedger.json()) as any).meta.ledgerScope, 'GLOBAL');

      // 2. Shop removal: WAREHOUSE_LEAD ['*'] -> OPERATOR ['shopA','shopB'] -> remove shopB ['shopA']
      await app.fetch(
        new Request(`https://omihub.api/api/v1/staff/${staff.user.id}/permissions`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${owner.token}` },
          body: JSON.stringify({ role: 'OPERATOR', allowedShopIds: ['shopA', 'shopB'] }),
        }),
        env
      );
      const abJwt = (await loginViaHttp(env, 'mutable@shophuyvan.vn', 'MutablePassword#2026')).json.data.token as string;
      assert.equal(
        (await app.fetch(new Request('https://omihub.api/api/v1/orders?shop_id=shopB', { headers: { Authorization: `Bearer ${abJwt}` } }), env)).status,
        200
      );

      await app.fetch(
        new Request(`https://omihub.api/api/v1/staff/${staff.user.id}/permissions`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${owner.token}` },
          body: JSON.stringify({ role: 'OPERATOR', allowedShopIds: ['shopA'] }),
        }),
        env
      );
      assert.equal(
        (await app.fetch(new Request('https://omihub.api/api/v1/orders?shop_id=shopA', { headers: { Authorization: `Bearer ${abJwt}` } }), env)).status,
        401
      );
      const aOnlyJwt = (await loginViaHttp(env, 'mutable@shophuyvan.vn', 'MutablePassword#2026')).json.data.token as string;
      assert.equal(
        (await app.fetch(new Request('https://omihub.api/api/v1/orders?shop_id=shopA', { headers: { Authorization: `Bearer ${aOnlyJwt}` } }), env)).status,
        200
      );
      assert.equal(
        (await app.fetch(new Request('https://omihub.api/api/v1/orders?shop_id=shopB', { headers: { Authorization: `Bearer ${aOnlyJwt}` } }), env)).status,
        403
      );

      // 3. Lock -> fails active JWT + login; Unlock -> bumps tv again so pre-lock JWT STILL fails 401
      await app.fetch(
        new Request(`https://omihub.api/api/v1/staff/${staff.user.id}/permissions`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${owner.token}` },
          body: JSON.stringify({ status: 'LOCKED' }),
        }),
        env
      );
      assert.equal(
        (await app.fetch(new Request('https://omihub.api/api/v1/auth/me', { headers: { Authorization: `Bearer ${aOnlyJwt}` } }), env)).status,
        401
      );
      assert.equal((await loginViaHttp(env, 'mutable@shophuyvan.vn', 'MutablePassword#2026')).status, 401);

      await app.fetch(
        new Request(`https://omihub.api/api/v1/staff/${staff.user.id}/permissions`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${owner.token}` },
          body: JSON.stringify({ status: 'ACTIVE' }),
        }),
        env
      );
      assert.equal(
        (await app.fetch(new Request('https://omihub.api/api/v1/auth/me', { headers: { Authorization: `Bearer ${aOnlyJwt}` } }), env)).status,
        401,
        'Pre-lock JWT must stay revoked after account unlock'
      );
      const unlockedJwt = (await loginViaHttp(env, 'mutable@shophuyvan.vn', 'MutablePassword#2026')).json.data.token as string;
      assert.equal(
        (await app.fetch(new Request('https://omihub.api/api/v1/orders?shop_id=shopA', { headers: { Authorization: `Bearer ${unlockedJwt}` } }), env)).status,
        200
      );
    } finally {
      sqlite.close();
    }
  });

  it('P1-06-04: rolls back all user & session mutations atomically on audit failure and preserves Owner, permanent revocation, and logout/password rotation', async () => {
    const { sqlite, env } = buildAuthTestDb();
    const auth = new StaffAuthService(JWT_SECRET);
    const { owner, lead } = await seedOwnerAndStaff(sqlite, env, auth);

    try {
      // 1. Trigger audit failure during PUT /permissions -> full atomic rollback
      const preLeadUser = sqlite.prepare('SELECT role, allowed_shop_ids_json, status FROM users WHERE id = ?').get(lead.user.id) as any;
      const preLeadCtrl = sqlite.prepare('SELECT token_version, min_iat_sec FROM staff_session_controls WHERE user_id = ?').get(lead.user.id) as any;
      const preAuditCount = (sqlite.prepare("SELECT COUNT(*) as c FROM audit_logs WHERE action = 'UPDATE_STAFF_RBAC'").get() as any).c;

      sqlite.exec(`
        CREATE TRIGGER trg_fail_rbac_audit
        BEFORE INSERT ON audit_logs
        WHEN NEW.action = 'UPDATE_STAFF_RBAC'
        BEGIN
          SELECT RAISE(ABORT, 'SIMULATED_AUDIT_FAILURE');
        END;
      `);
      const failRes = await app.fetch(
        new Request(`https://omihub.api/api/v1/staff/${lead.user.id}/permissions`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${owner.token}` },
          body: JSON.stringify({ role: 'PACKER', allowedShopIds: ['shopA'], status: 'LOCKED' }),
        }),
        env
      );
      assert.notEqual(failRes.status, 200);
      sqlite.exec('DROP TRIGGER trg_fail_rbac_audit;');

      const postLeadUser = sqlite.prepare('SELECT role, allowed_shop_ids_json, status FROM users WHERE id = ?').get(lead.user.id) as any;
      const postLeadCtrl = sqlite.prepare('SELECT token_version, min_iat_sec FROM staff_session_controls WHERE user_id = ?').get(lead.user.id) as any;
      const postAuditCount = (sqlite.prepare("SELECT COUNT(*) as c FROM audit_logs WHERE action = 'UPDATE_STAFF_RBAC'").get() as any).c;
      assert.deepEqual(postLeadUser, preLeadUser);
      assert.deepEqual(postLeadCtrl, preLeadCtrl);
      assert.equal(postAuditCount, preAuditCount);
      assert.equal(
        (await app.fetch(new Request('https://omihub.api/api/v1/inventory/ledger', { headers: { Authorization: `Bearer ${lead.token}` } }), env)).status,
        200
      );

      // 2. Owner protection (is_owner=1 cannot be downgraded, locked, or shop-restricted)
      for (const badOwnerPayload of [
        { role: 'PACKER', allowedShopIds: ['shopA'] },
        { status: 'LOCKED' },
        { role: 'ADMIN', allowedShopIds: ['shopA'] },
      ]) {
        const res = await app.fetch(
          new Request(`https://omihub.api/api/v1/staff/${owner.user.id}/permissions`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${owner.token}` },
            body: JSON.stringify(badOwnerPayload),
          }),
          env
        );
        assert.equal(res.status, 403);
        const body = (await res.json()) as any;
        assert.match(body.error.message, /OWNER_PROTECTED/);
      }
      const ownerRow = sqlite.prepare('SELECT role, allowed_shop_ids_json, status FROM users WHERE id = ?').get(owner.user.id) as any;
      const ownerCtrl = sqlite.prepare('SELECT is_owner, token_version FROM staff_session_controls WHERE user_id = ?').get(owner.user.id) as any;
      assert.equal(ownerRow.role, 'ADMIN');
      assert.equal(ownerRow.status, 'ACTIVE');
      assert.equal(ownerCtrl.is_owner, 1);
      assert.equal(ownerCtrl.token_version, 1);
      assert.equal(
        (await app.fetch(new Request('https://omihub.api/api/v1/auth/me', { headers: { Authorization: `Bearer ${owner.token}` } }), env)).status,
        200
      );

      // 3. Permanent revocation protection (revoked_permanently=1 cannot be unlocked or re-permitted)
      const purgedTarget = await auth.createStaffUser(env.DB, {
        email: 'revoked@shophuyvan.vn',
        password: 'RevokedPassword#2026',
        fullName: 'Revoked Staff',
        role: 'OPERATOR',
        allowedShopIds: ['shopA'],
        operatorId: owner.user.id,
      });
      sqlite
        .prepare(
          `INSERT INTO staff_session_controls (user_id, token_version, min_iat_sec, is_owner, revoked_permanently, updated_at)
           VALUES (?, 99, 9999999999, 0, 1, ?)
           ON CONFLICT(user_id) DO UPDATE SET token_version = 99, min_iat_sec = 9999999999, revoked_permanently = 1;`
        )
        .run(purgedTarget.user.id, Date.now());

      const unlockPermRes = await app.fetch(
        new Request(`https://omihub.api/api/v1/staff/${purgedTarget.user.id}/permissions`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${owner.token}` },
          body: JSON.stringify({ role: 'OPERATOR', allowedShopIds: ['shopA'], status: 'ACTIVE' }),
        }),
        env
      );
      assert.equal(unlockPermRes.status, 403);
      const unlockBody = (await unlockPermRes.json()) as any;
      assert.match(unlockBody.error.message, /SESSION_REVOKED_PERMANENTLY/);
      const revokedCtrl = sqlite.prepare('SELECT revoked_permanently, token_version FROM staff_session_controls WHERE user_id = ?').get(purgedTarget.user.id) as any;
      assert.equal(revokedCtrl.revoked_permanently, 1);
      assert.equal(revokedCtrl.token_version, 99);
      assert.equal(
        (await app.fetch(new Request('https://omihub.api/api/v1/auth/me', { headers: { Authorization: `Bearer ${purgedTarget.token}` } }), env)).status,
        401
      );

      // 4. Permission update + change-password + logout coexistence
      await app.fetch(
        new Request(`https://omihub.api/api/v1/staff/${lead.user.id}/permissions`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${owner.token}` },
          body: JSON.stringify({ role: 'PACKER', allowedShopIds: ['shopA'] }),
        }),
        env
      );
      const afterPermJwt = (await loginViaHttp(env, 'lead@shophuyvan.vn', 'LeadStrongPassword#2026')).json.data.token as string;

      const pwdRes = await app.fetch(
        new Request('https://omihub.api/api/v1/auth/change-password', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${afterPermJwt}` },
          body: JSON.stringify({
            currentPassword: 'LeadStrongPassword#2026',
            newPassword: 'LeadRotatedPassword#2026!',
          }),
        }),
        env
      );
      assert.equal(pwdRes.status, 200);
      const afterPwdJwt = ((await pwdRes.json()) as any).data.token as string;
      assert.equal(
        (await app.fetch(new Request('https://omihub.api/api/v1/auth/me', { headers: { Authorization: `Bearer ${afterPermJwt}` } }), env)).status,
        401
      );

      const logoutRes = await app.fetch(
        new Request('https://omihub.api/api/v1/auth/logout', {
          method: 'POST',
          headers: { Authorization: `Bearer ${afterPwdJwt}` },
        }),
        env
      );
      assert.equal(logoutRes.status, 200);
      assert.equal(
        (await app.fetch(new Request('https://omihub.api/api/v1/auth/me', { headers: { Authorization: `Bearer ${afterPwdJwt}` } }), env)).status,
        401
      );
    } finally {
      sqlite.close();
    }
  });
});
