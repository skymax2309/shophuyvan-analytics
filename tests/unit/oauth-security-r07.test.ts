import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { app } from '../../services/app/src/index.ts';
import { StaffAuthService } from '../../services/app/src/modules/auth/staff-auth.service.ts';
import { ShopCredentialsService } from '../../services/app/src/modules/auth/shop-credentials.service.ts';
import { decryptSecret } from '../../services/app/src/core/crypto-vault.ts';

describe('R07 Security & Compliance: F39 Shopee OAuth 2024 Protocol & F41 Route-Level HTTP E2E', () => {
  const syntheticMasterKey = 'mock-test-master-key-32-chars-long-01234!';
  const syntheticJwtSecret = 'mock-test-jwt-secret-min-32-chars-long-9876!';
  const syntheticPartnerKey = 'synthetic_partner_key_0123456789abcdef0123456789abcdef';
  const testShopId = '170044686';
  const testPartnerId = '2032989';

  let originalFetch: typeof globalThis.fetch;

  before(() => {
    originalFetch = globalThis.fetch;
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/v2/auth/token/get')) {
        return new Response(JSON.stringify({
          error: '',
          message: '',
          response: {
            access_token: 'mock_shopee_access_token_r07_abc123',
            refresh_token: 'mock_shopee_refresh_token_r07_def456',
            expire_in: 14400,
            refresh_expires_in: 2592000,
          }
        }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return originalFetch(input, init);
    };
  });

  after(() => {
    globalThis.fetch = originalFetch;
  });

  function createTestDb() {
    const db = new DatabaseSync(':memory:');
    const projectRoot = path.resolve(import.meta.dirname, '..', '..');
    const migrationsDir = path.join(projectRoot, 'services', 'app', 'migrations');
    for (const file of ['0001_initial_schema.sql', '0002_saas_modules_schema.sql', '0003_schema_fixes.sql', '0004_oauth_sessions.sql', '0005_marketplace_apps.sql']) {
      db.exec(fs.readFileSync(path.join(migrationsDir, file), 'utf8'));
    }

    function makeBound(sql: string, boundArgs: any[]) {
      return {
        bind(...newArgs: any[]) {
          return makeBound(sql, newArgs);
        },
        async run() {
          const stmt = db.prepare(sql);
          const info = stmt.run(...boundArgs);
          return { meta: { changes: Number(info.changes) }, success: true };
        },
        async first<T = any>() {
          const stmt = db.prepare(sql);
          const row = stmt.get(...boundArgs);
          return (row ?? null) as T | null;
        },
        async all<T = any>() {
          const stmt = db.prepare(sql);
          const results = stmt.all(...boundArgs);
          return { results: results as T[], success: true };
        }
      };
    }

    const d1Shim = {
      prepare(sql: string) {
        return makeBound(sql, []);
      },
      async exec(sql: string) {
        db.exec(sql);
      }
    };

    return { db, d1Shim: d1Shim as any };
  }

  function createMockEnv(d1Shim: any) {
    const mockBucket = {
      async get() { return null; },
      async put() { return {}; },
    };

    return {
      DB: d1Shim,
      BUCKET: mockBucket as any,
      OMIHUB_MASTER_ENCRYPTION_KEY: syntheticMasterKey,
      OMIHUB_JWT_SECRET: syntheticJwtSecret,
      OMIHUB_ENFORCE_AUTH: 'true',
      ENVIRONMENT: 'production' as const,
      OMIHUB_API_BASE_URL: 'https://huyvan-worker-api.nghiemchihuy.workers.dev',
      OMIHUB_WEB_BASE_URL: 'https://shophuyvan-analytics.nghiemchihuy.workers.dev',
    };
  }

  async function seedShop(d1Shim: any) {
    const credService = new ShopCredentialsService(syntheticMasterKey);
    await credService.upsertShop(d1Shim, {
      id: 'shop_shopee_01',
      channel: 'shopee',
      shop_id: testShopId,
      shop_name: 'Shop Huy Vân Test',
      partner_id: testPartnerId,
      partner_key: syntheticPartnerKey,
      redirect_url: 'https://huyvan-worker-api.nghiemchihuy.workers.dev/channels/shopee/callback'
    });
  }

  async function createAdminToken(): Promise<string> {
    const staffAuth = new StaffAuthService(syntheticJwtSecret);
    return staffAuth.issueJwt({
      id: 'usr_admin_001',
      email: 'admin@shophuyvan.vn',
      fullName: 'Admin Huy Van',
      role: 'ADMIN',
      allowedShopIds: ['*'],
      status: 'ACTIVE',
      createdAt: Date.now(),
    });
  }

  it('1. F40 & F41: Unauthenticated request to /api/v1/auth/oauth-url is rejected with 401', async () => {
    const { d1Shim } = createTestDb();
    await seedShop(d1Shim);
    const mockEnv = createMockEnv(d1Shim);

    const req = new Request(`https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/auth/oauth-url/shopee?shop_id=${testShopId}`, {
      method: 'GET',
    });
    const res = await app.fetch(req, mockEnv as any);
    assert.equal(res.status, 401);
    const json = (await res.json()) as any;
    assert.equal(json.success, false);
    assert.equal(json.error.code, 'UNAUTHORIZED');
  });

  it('2. F39 & F41: Authenticated initiation returns 200, official 2024 Shopee Open Platform URL with state, sets cookie, and records D1 PENDING session', async () => {
    const { d1Shim } = createTestDb();
    await seedShop(d1Shim);
    const mockEnv = createMockEnv(d1Shim);
    const adminToken = await createAdminToken();

    const req = new Request(`https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/auth/oauth-url/shopee?shop_id=${testShopId}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${adminToken}`,
      },
    });
    const res = await app.fetch(req, mockEnv as any);
    assert.equal(res.status, 200);

    const setCookie = res.headers.get('set-cookie') || '';
    assert.ok(setCookie.includes('shv_oauth_session='));
    assert.ok(setCookie.includes('HttpOnly'));
    assert.ok(setCookie.includes('SameSite=Lax'));

    const json = (await res.json()) as any;
    assert.equal(json.success, true);
    assert.equal(json.data.channel, 'shopee');
    assert.equal(json.data.shopId, testShopId);

    const state = json.data.state;
    assert.ok(state);
    assert.equal(state.length, 64);

    // Official Shopee Open Platform V2 OAuth endpoint verification (HMAC-SHA256 signed auth_partner)
    const authUrl: string = json.data.authUrl;
    assert.ok(
      authUrl.startsWith('https://partner.shopeemobile.com/api/v2/shop/auth_partner') ||
      authUrl.startsWith('https://open.shopee.com/auth')
    );
    assert.ok(authUrl.includes(`partner_id=${testPartnerId}`));
    assert.ok(authUrl.includes(`state=${state}`));

    // Verify D1 PENDING session
    const session = await d1Shim.prepare(
      'SELECT * FROM oauth_sessions WHERE state_nonce = ?'
    ).bind(state).first<any>();

    assert.ok(session);
    assert.equal(session.channel, 'shopee');
    assert.equal(session.shop_id, testShopId);
    assert.equal(session.partner_id, testPartnerId);
    assert.equal(session.status, 'PENDING');
  });

  it('3. F39 & F41: Official 2024 callback with query state consumes CAS session, exchanges tokens, persists to D1, and clears session cookie', async () => {
    const { d1Shim } = createTestDb();
    await seedShop(d1Shim);
    const mockEnv = createMockEnv(d1Shim);
    const adminToken = await createAdminToken();

    // 1. Initiate OAuth
    const initReq = new Request(`https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/auth/oauth-url/shopee?shop_id=${testShopId}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const initRes = await app.fetch(initReq, mockEnv as any);
    const initJson = (await initRes.json()) as any;
    const stateNonce = initJson.data.state;

    // 2. Official Shopee 2024 callback echoing state
    const cbReq = new Request(`https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/auth/callback/shopee?code=shopee_auth_code_2024&state=${stateNonce}&shop_id=${testShopId}`);
    const cbRes = await app.fetch(cbReq, mockEnv as any);
    assert.equal(cbRes.status, 200);

    const cbJson = (await cbRes.json()) as any;
    assert.equal(cbJson.success, true);
    assert.equal(cbJson.data.authorized, true);
    assert.equal(cbJson.data.channel, 'shopee');
    assert.equal(cbJson.data.shopId, testShopId);

    // 3. Verify session is atomically CONSUMED
    const session = await d1Shim.prepare(
      'SELECT status, consumed_at FROM oauth_sessions WHERE state_nonce = ?'
    ).bind(stateNonce).first<any>();
    assert.equal(session.status, 'CONSUMED');
    assert.ok(session.consumed_at > 0);

    // 4. Verify shop tokens in D1 are persisted and active
    const shopRow = await d1Shim.prepare(
      'SELECT auth_status, access_token, refresh_token, token_expire_at FROM shops WHERE shop_id = ?'
    ).bind(testShopId).first<any>();
    assert.equal(shopRow.auth_status, 'ACTIVE');

    const decryptedAccess = await decryptSecret(shopRow.access_token, syntheticMasterKey);
    const decryptedRefresh = await decryptSecret(shopRow.refresh_token, syntheticMasterKey);
    assert.equal(decryptedAccess, 'mock_shopee_access_token_r07_abc123');
    assert.equal(decryptedRefresh, 'mock_shopee_refresh_token_r07_def456');

    // 5. Verify cookie deletion
    const setCookie = cbRes.headers.get('set-cookie') || '';
    assert.ok(setCookie.includes('Max-Age=0') || setCookie.includes('shv_oauth_session=;') || setCookie.includes('shv_oauth_session=;'));
  });

  it('4. F39 & F41: Legacy redirect callback (state dropped by provider) is accepted via secure initiating-browser cookie shv_oauth_session', async () => {
    const { d1Shim } = createTestDb();
    await seedShop(d1Shim);
    const mockEnv = createMockEnv(d1Shim);
    const adminToken = await createAdminToken();

    // 1. Initiate OAuth
    const initReq = new Request(`https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/auth/oauth-url/shopee?shop_id=${testShopId}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const initRes = await app.fetch(initReq, mockEnv as any);
    const initJson = (await initRes.json()) as any;
    const stateNonce = initJson.data.state;

    // 2. Legacy callback: state dropped from query, but cookie present
    const legacyCbReq = new Request(`https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/auth/callback/shopee?code=shopee_auth_code_legacy`, {
      headers: {
        Cookie: `shv_oauth_session=${stateNonce}`
      }
    });
    const legacyCbRes = await app.fetch(legacyCbReq, mockEnv as any);
    assert.equal(legacyCbRes.status, 200);

    const json = (await legacyCbRes.json()) as any;
    assert.equal(json.success, true);
    assert.equal(json.data.authorized, true);

    // Verify session CONSUMED
    const session = await d1Shim.prepare(
      'SELECT status FROM oauth_sessions WHERE state_nonce = ?'
    ).bind(stateNonce).first<any>();
    assert.equal(session.status, 'CONSUMED');
  });

  it('5. F39 & F41: Attack scenario (no state in query and no cookie) is rejected with 400 MISSING_OAUTH_STATE', async () => {
    const { d1Shim } = createTestDb();
    await seedShop(d1Shim);
    const mockEnv = createMockEnv(d1Shim);

    // Attacker tries to complete OAuth by supplying only code and shop_id
    const attackReq = new Request(`https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/auth/callback/shopee?code=attacker_code&shop_id=${testShopId}`);
    const attackRes = await app.fetch(attackReq, mockEnv as any);
    assert.equal(attackRes.status, 400);

    const json = (await attackRes.json()) as any;
    assert.equal(json.success, false);
    assert.equal(json.error.message, 'MISSING_OAUTH_STATE');
  });

  it('6. F39 & F41: Replay attack against already CONSUMED session is rejected with 400', async () => {
    const { d1Shim } = createTestDb();
    await seedShop(d1Shim);
    const mockEnv = createMockEnv(d1Shim);
    const adminToken = await createAdminToken();

    // 1. Initiate OAuth
    const initReq = new Request(`https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/auth/oauth-url/shopee?shop_id=${testShopId}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const initRes = await app.fetch(initReq, mockEnv as any);
    const initJson = (await initRes.json()) as any;
    const stateNonce = initJson.data.state;

    // 2. First callback succeeds
    const cbReq1 = new Request(`https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/auth/callback/shopee?code=code_first&state=${stateNonce}`);
    const cbRes1 = await app.fetch(cbReq1, mockEnv as any);
    assert.equal(cbRes1.status, 200);

    // 3. Replay attack with same stateNonce must fail
    const cbReq2 = new Request(`https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/auth/callback/shopee?code=code_replay&state=${stateNonce}`);
    const cbRes2 = await app.fetch(cbReq2, mockEnv as any);
    assert.equal(cbRes2.status, 400);

    const json = (await cbRes2.json()) as any;
    assert.equal(json.success, false);
    assert.ok(
      json.error.message === 'OAUTH_SESSION_ALREADY_CONSUMED' ||
      json.error.message === 'REPLAY_ATTACK_DETECTED'
    );
  });

  it('7. F39 & F41: Browser redirect route GET /channels/:channel/callback exchanges tokens and redirects 302 to dashboard with toast', async () => {
    const { d1Shim } = createTestDb();
    await seedShop(d1Shim);
    const mockEnv = createMockEnv(d1Shim);
    const adminToken = await createAdminToken();

    // 1. Initiate OAuth
    const initReq = new Request(`https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/auth/oauth-url/shopee?shop_id=${testShopId}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const initRes = await app.fetch(initReq, mockEnv as any);
    const initJson = (await initRes.json()) as any;
    const stateNonce = initJson.data.state;

    // 2. Browser redirect callback
    const browserReq = new Request(`https://huyvan-worker-api.nghiemchihuy.workers.dev/channels/shopee/callback?code=browser_code_xyz&state=${stateNonce}`);
    const browserRes = await app.fetch(browserReq, mockEnv as any);
    assert.equal(browserRes.status, 302);

    const location = browserRes.headers.get('location') || '';
    assert.ok(location.startsWith('https://shophuyvan-analytics.nghiemchihuy.workers.dev/dashboard.html#shops'));
    assert.ok(location.includes('auth=success'));
    assert.ok(location.includes('channel=shopee'));
    assert.ok(location.includes(`shop_id=${testShopId}`));

    // Verify session CONSUMED
    const session = await d1Shim.prepare(
      'SELECT status FROM oauth_sessions WHERE state_nonce = ?'
    ).bind(stateNonce).first<any>();
    assert.equal(session.status, 'CONSUMED');
  });
});
