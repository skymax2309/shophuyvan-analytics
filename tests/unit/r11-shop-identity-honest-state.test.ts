import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ShopCredentialsService } from '../../services/app/src/modules/auth/shop-credentials.service.ts';
import { StaffAuthService } from '../../services/app/src/modules/auth/staff-auth.service.ts';
import { app } from '../../services/app/src/index.ts';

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
  `);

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
    async exec(sql: string) {
      sqlite.exec(sql);
      return { count: 1, duration: 0 };
    },
    _raw: sqlite
  };
}

describe('R11: Correct Shop Identity & Honest State Persistence', () => {
  const masterKey = 'test-master-encryption-key-minimum-32-chars-long!';
  const jwtSecret = 'test-jwt-secret-key-minimum-32-chars-for-unit-testing!';

  it('TC-R11-01: ShopCredentialsService.upsertShop sets auth_status = UNVERIFIED when creating shop without access_token', async () => {
    const db = createInMemoryD1() as any;
    const credService = new ShopCredentialsService(masterKey);

    await credService.upsertShop(db, {
      id: 'shop_shopee_888999',
      channel: 'shopee',
      shop_id: '888999',
      shop_name: 'Shop Tân Gia',
      partner_id: '2032989',
      partner_key: 'test_partner_key_12345678',
    });

    const saved = await db.prepare('SELECT id, auth_status, partner_id FROM shops WHERE shop_id = ?')
      .bind('888999')
      .first();

    assert.ok(saved);
    assert.equal(saved.auth_status, 'UNVERIFIED', 'Shop without access_token must have auth_status UNVERIFIED');
    assert.equal(saved.partner_id, '2032989');
  });

  it('TC-R11-02: ShopCredentialsService.upsertShop sets auth_status = ACTIVE when access_token is provided', async () => {
    const db = createInMemoryD1() as any;
    const credService = new ShopCredentialsService(masterKey);

    await credService.upsertShop(db, {
      id: 'shop_shopee_111222',
      channel: 'shopee',
      shop_id: '111222',
      shop_name: 'Shop Hoàng Kim',
      partner_id: '2032989',
      partner_key: 'test_partner_key_12345678',
      access_token: 'live_access_token_abc_xyz',
      refresh_token: 'live_refresh_token_abc_xyz',
      token_expire_at: Date.now() + 14400000,
    });

    const saved = await db.prepare('SELECT id, auth_status FROM shops WHERE shop_id = ?')
      .bind('111222')
      .first();

    assert.ok(saved);
    assert.equal(saved.auth_status, 'ACTIVE', 'Shop with valid access_token must have auth_status ACTIVE');
  });

  function createEnv(d1: any) {
    return {
      DB: d1,
      BUCKET: {
        async put() { return {}; },
        async get() { return null; },
      },
      OMIHUB_MASTER_ENCRYPTION_KEY: masterKey,
      OMIHUB_JWT_SECRET: jwtSecret,
      OMIHUB_ENFORCE_AUTH: 'true',
      ENVIRONMENT: 'production' as const,
    };
  }

  it('TC-R11-03: POST /api/v1/shops rejects when shop_id is equal to partner_id', async () => {
    const db = createInMemoryD1() as any;
    const staffService = new StaffAuthService(jwtSecret);

    const adminToken = await staffService.issueJwt({
      id: 'usr_admin',
      tenantId: 'tenant_main',
      email: 'admin@shophuyvan.vn',
      fullName: 'Shop Huy Van Admin',
      role: 'ADMIN',
      allowedShopIds: ['*'],
      status: 'ACTIVE',
      createdAt: Date.now(),
    });

    const req = new Request('http://localhost/api/v1/shops', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        channel: 'shopee',
        partner_id: '2032989',
        shop_id: '2032989', // Illegal: partner_id used as shop_id
        partner_key: 'secret_partner_key_12345678',
      }),
    });

    const env = createEnv(db);
    const res = await app.fetch(req, env as any);

    assert.equal(res.status, 400);
    const body = await res.json() as any;
    assert.equal(body.success, false);
    assert.ok(body.error?.message?.includes('Partner ID cannot be used as Shop ID'));
  });

  it('TC-R11-04: POST /api/v1/shops rejects synthetic or timestamp-based shop_id', async () => {
    const db = createInMemoryD1() as any;
    const staffService = new StaffAuthService(jwtSecret);

    const adminToken = await staffService.issueJwt({
      id: 'usr_admin',
      tenantId: 'tenant_main',
      email: 'admin@shophuyvan.vn',
      fullName: 'Shop Huy Van Admin',
      role: 'ADMIN',
      allowedShopIds: ['*'],
      status: 'ACTIVE',
      createdAt: Date.now(),
    });

    const req = new Request('http://localhost/api/v1/shops', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        channel: 'shopee',
        partner_id: '2032989',
        shop_id: 'shop_1732109876543', // Illegal synthetic timestamp ID
        partner_key: 'secret_partner_key_12345678',
      }),
    });

    const env = createEnv(db);
    const res = await app.fetch(req, env as any);

    assert.equal(res.status, 400);
    const body = await res.json() as any;
    assert.equal(body.success, false);
    assert.ok(body.error?.message?.includes('Synthetic or timestamp-based Shop ID is not permitted'));
  });

  it('TC-R11-05: POST /api/v1/shops succeeds with valid vendor shop_id and returns saved: true', async () => {
    const db = createInMemoryD1() as any;
    const staffService = new StaffAuthService(jwtSecret);

    const adminToken = await staffService.issueJwt({
      id: 'usr_admin',
      tenantId: 'tenant_main',
      email: 'admin@shophuyvan.vn',
      fullName: 'Shop Huy Van Admin',
      role: 'ADMIN',
      allowedShopIds: ['*'],
      status: 'ACTIVE',
      createdAt: Date.now(),
    });

    const req = new Request('http://localhost/api/v1/shops', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        channel: 'shopee',
        partner_id: '2032989',
        shop_id: '178449745',
        shop_name: 'Shop Huy Vân 01',
        partner_key: 'secret_partner_key_12345678',
      }),
    });

    const env = createEnv(db);
    const res = await app.fetch(req, env as any);

    assert.equal(res.status, 200);
    const body = await res.json() as any;
    assert.equal(body.success, true);
    assert.equal(body.data.saved, true);
    assert.equal(body.data.shopId, '178449745');
    assert.equal(body.data.channel, 'shopee');

    // Readback assertion
    const row = await db.prepare('SELECT shop_id, shop_name, auth_status FROM shops WHERE shop_id = ?')
      .bind('178449745')
      .first();
    assert.ok(row);
    assert.equal(row.shop_id, '178449745');
    assert.equal(row.shop_name, 'Shop Huy Vân 01');
    assert.equal(row.auth_status, 'UNVERIFIED');
  });
});
