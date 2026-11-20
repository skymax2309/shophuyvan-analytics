import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { MarketplaceAppsService } from '../../services/app/src/modules/auth/marketplace-apps.service.ts';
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
        return (row ?? null) as T | null;
      },
      async all<T = any>(): Promise<{ results: T[] }> {
        const stmt = sqlite.prepare(sql);
        const rows = stmt.all(...boundArgs) as T[];
        return { results: rows };
      },
      async run(): Promise<{ meta: { changes: number } }> {
        const stmt = sqlite.prepare(sql);
        const info = stmt.run(...boundArgs);
        return { meta: { changes: Number(info.changes) } };
      },
    };
  }

  const d1Shim: any = {
    prepare(sql: string) {
      return createStatement(sql);
    },
    async batch(stmts: any[]): Promise<any[]> {
      const out: any[] = [];
      for (const s of stmts) {
        out.push(await s.run());
      }
      return out;
    },
  };

  return { sqlite, d1Shim };
}

describe('R10 Security & Persistence: Shop Persistence, Staff Auth & D1 Consistency', () => {
  const masterKey = '0123456789abcdef0123456789abcdef';
  const jwtSecret = 'omihub-jwt-signing-secret-32-chars-long!';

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

  it('1. F74: Reauthorizing with TOKEN_STORED resets stale verified_at to null instead of keeping older timestamp', async () => {
    const { d1Shim, sqlite } = createInMemoryD1();
    const service = new MarketplaceAppsService(masterKey);

    // Initial authorization: VERIFIED with verified_at = 1700000000000
    await service.saveShopAppAuthorization(d1Shim, {
      shopPk: 'shop_01',
      shopId: '170044686',
      appId: '2032989',
      appCategory: 'inhouse',
      tokens: {
        accessToken: 'old_access_token',
        refreshToken: 'old_refresh_token',
        expireAt: Date.now() + 14400000,
      },
      authStatus: 'VERIFIED',
      verifiedAt: 1700000000000,
    });

    const initialRow = sqlite.prepare('SELECT auth_status, verified_at FROM shop_app_authorizations WHERE shop_id = ?').get('170044686') as any;
    assert.equal(initialRow.auth_status, 'VERIFIED');
    assert.equal(initialRow.verified_at, 1700000000000);

    // Reauthorization with newly exchanged token: authStatus = TOKEN_STORED, verifiedAt = null
    await service.saveShopAppAuthorization(d1Shim, {
      shopPk: 'shop_01',
      shopId: '170044686',
      appId: '2032989',
      appCategory: 'inhouse',
      tokens: {
        accessToken: 'new_fresh_access_token',
        refreshToken: 'new_fresh_refresh_token',
        expireAt: Date.now() + 14400000,
      },
      authStatus: 'TOKEN_STORED',
      verifiedAt: null,
    });

    const updatedRow = sqlite.prepare('SELECT auth_status, verified_at FROM shop_app_authorizations WHERE shop_id = ?').get('170044686') as any;
    assert.equal(updatedRow.auth_status, 'TOKEN_STORED');
    assert.equal(updatedRow.verified_at, null, 'verified_at must be reset to null upon reauthorization with TOKEN_STORED');
  });

  it('2. F73: ensureAppTables performs lightweight check without executing DDL in request path', async () => {
    const { d1Shim } = createInMemoryD1();
    const service = new MarketplaceAppsService(masterKey);

    // Should resolve without error when tables exist
    await assert.doesNotReject(async () => {
      await service.ensureAppTables(d1Shim);
    });
  });

  it('3. F69: GET /api/v1/shops without staff Bearer JWT fails with 401 UNAUTHORIZED (never returning fake 0 count)', async () => {
    const { d1Shim, sqlite } = createInMemoryD1();
    const env = createEnv(d1Shim);

    // Seed 2 shops in D1
    sqlite.exec(`
      INSERT INTO shops (id, channel, shop_id, shop_name, partner_id, created_at, updated_at)
      VALUES ('shop_01', 'shopee', '170044686', 'chihuy1984', '2032989', 1000, 1000),
             ('shop_02', 'tiktok', '0909128999', '0909128999', NULL, 1000, 1000);
    `);

    const res = await app.fetch(new Request('https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/shops', {
      method: 'GET',
    }), env as any);

    assert.equal(res.status, 401, 'Unauthenticated request must return HTTP 401');
    const json = (await res.json()) as any;
    assert.equal(json.success, false);
    assert.match(json.error?.message || json.error, /MISSING_AUTH_TOKEN/);
  });

  it('4. F68 & F69: With valid staff JWT, GET /api/v1/shops returns all shops from D1', async () => {
    const { d1Shim, sqlite } = createInMemoryD1();
    const env = createEnv(d1Shim);
    const staffAuth = new StaffAuthService(jwtSecret);

    sqlite.exec(`
      INSERT INTO shops (id, channel, shop_id, shop_name, partner_id, created_at, updated_at)
      VALUES ('shop_01', 'shopee', '170044686', 'chihuy1984', '2032989', 1000, 1000),
             ('shop_02', 'tiktok', '0909128999', '0909128999', NULL, 1000, 1000);
    `);

    const adminToken = await staffAuth.issueJwt({
      id: 'usr_admin_01',
      email: 'admin@shophuyvan.vn',
      fullName: 'Admin OmiHub',
      role: 'ADMIN',
      allowedShopIds: ['*'],
      status: 'ACTIVE',
      createdAt: Date.now(),
    });

    const res = await app.fetch(new Request('https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/shops', {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${adminToken}`,
      },
    }), env as any);

    assert.equal(res.status, 200);
    const json = (await res.json()) as any;
    assert.equal(json.success, true);
    assert.equal(json.data.length, 2);
    assert.equal(json.data[0].shop_name, 'chihuy1984');
    assert.equal(json.data[1].shop_name, '0909128999');
  });

  it('5. F68: POST /api/v1/shops fails 401 without staff token and succeeds with valid staff token', async () => {
    const { d1Shim, sqlite } = createInMemoryD1();
    const env = createEnv(d1Shim);
    const staffAuth = new StaffAuthService(jwtSecret);

    const payload = {
      channel: 'shopee',
      shop_id: '178449745',
      shop_name: 'phambich2312',
      partner_id: '2034478',
      partner_key: '0123456789abcdef0123456789abcdef',
    };

    // Unauthenticated attempt
    const unauthRes = await app.fetch(new Request('https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/shops', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }), env as any);
    assert.equal(unauthRes.status, 401);

    // Verify D1 has not mutated
    const countBefore = (sqlite.prepare('SELECT COUNT(*) as cnt FROM shops').get() as any).cnt;
    assert.equal(countBefore, 0);

    // Authenticated attempt
    const adminToken = await staffAuth.issueJwt({
      id: 'usr_admin_01',
      email: 'admin@shophuyvan.vn',
      fullName: 'Admin OmiHub',
      role: 'ADMIN',
      allowedShopIds: ['*'],
      status: 'ACTIVE',
      createdAt: Date.now(),
    });

    const authRes = await app.fetch(new Request('https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/shops', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify(payload),
    }), env as any);

    assert.equal(authRes.status, 200);
    const countAfter = (sqlite.prepare('SELECT COUNT(*) as cnt FROM shops').get() as any).cnt;
    assert.equal(countAfter, 1);
  });
});
