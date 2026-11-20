import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { app } from '../../services/app/src/index.ts';
import { StaffAuthService } from '../../services/app/src/modules/auth/staff-auth.service.ts';
import { decryptSecret } from '../../services/app/src/core/crypto-vault.ts';

describe('R08 Security & Architecture: F46 Two-Field Onboarding & F47 One Shop Multi-App Grants', () => {
  const syntheticMasterKey = 'mock-test-master-key-32-chars-long-01234!';
  const syntheticJwtSecret = 'mock-test-jwt-secret-min-32-chars-long-9876!';
  const partnerKey1 = 'synthetic_key_inhouse_2032989_0123456789abcdef';
  const partnerKey2 = 'synthetic_key_ads_2034206_0123456789abcdef012';
  const partnerKey3 = 'synthetic_key_video_2034160_0123456789abcdef0';

  const testShopId1 = '170044686';
  const testShopId2 = '170044687';

  let originalFetch: typeof globalThis.fetch;

  before(() => {
    originalFetch = globalThis.fetch;
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/v2/auth/token/get')) {
        let suffix = 'inhouse';
        if (url.includes('2034206')) suffix = 'ads';
        if (url.includes('2034160')) suffix = 'video';
        return new Response(JSON.stringify({
          error: '',
          message: '',
          response: {
            access_token: `mock_shopee_access_token_${suffix}_${Date.now()}`,
            refresh_token: `mock_shopee_refresh_token_${suffix}_${Date.now()}`,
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
    for (const file of [
      '0001_initial_schema.sql',
      '0002_saas_modules_schema.sql',
      '0003_schema_fixes.sql',
      '0004_oauth_sessions.sql',
      '0005_marketplace_apps.sql'
    ]) {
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

  it('1. F46: Two-field new shop onboarding initiates without pre-known Shop ID', async () => {
    const { d1Shim } = createTestDb();
    const mockEnv = createMockEnv(d1Shim);
    const adminToken = await createAdminToken();

    // User only enters partnerId and partnerKey (no shopId required)
    const initReq = new Request('https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/auth/oauth-initiate/shopee', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        partnerId: '2032989',
        partnerKey: partnerKey1,
        appCategory: 'inhouse',
        appName: 'chihuy1984',
      }),
    });

    const initRes = await app.fetch(initReq, mockEnv as any);
    assert.equal(initRes.status, 200);

    const initJson = (await initRes.json()) as any;
    assert.equal(initJson.success, true);
    assert.equal(initJson.data.channel, 'shopee');
    assert.equal(initJson.data.shopId, null); // Proves no pre-known Shop ID required
    assert.equal(initJson.data.partnerId, '2032989');
    assert.equal(initJson.data.appCategory, 'inhouse');
    assert.ok(initJson.data.authUrl.includes('open.shopee.com') || initJson.data.authUrl.includes('shopeemobile.com'));
    assert.ok(initJson.data.state.length >= 32);

    // Verify session stored in D1
    const session = await d1Shim.prepare(
      'SELECT channel, partner_id, shop_id, status FROM oauth_sessions WHERE state_nonce = ?'
    ).bind(initJson.data.state).first<any>();
    assert.equal(session.channel, 'shopee');
    assert.equal(session.partner_id, '2032989');
    assert.equal(session.shop_id, null);
    assert.equal(session.status, 'PENDING');
  });

  it('2. F46: Official vendor callback auto-creates canonical shop and attaches in-house grant', async () => {
    const { d1Shim } = createTestDb();
    const mockEnv = createMockEnv(d1Shim);
    const adminToken = await createAdminToken();

    // 1. Initiate without shop ID
    const initReq = new Request('https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/auth/oauth-initiate/shopee', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        partnerId: '2032989',
        partnerKey: partnerKey1,
        appCategory: 'inhouse',
        appName: 'chihuy1984',
      }),
    });
    const initRes = await app.fetch(initReq, mockEnv as any);
    const initJson = (await initRes.json()) as any;
    const stateNonce = initJson.data.state;

    // 2. Official Shopee 2024 callback providing shop_id and code
    const cbReq = new Request(`https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/auth/callback/shopee?code=code_inhouse_123&state=${stateNonce}&shop_id=${testShopId1}`);
    const cbRes = await app.fetch(cbReq, mockEnv as any);
    assert.equal(cbRes.status, 200);

    const cbJson = (await cbRes.json()) as any;
    assert.equal(cbJson.success, true);
    assert.equal(cbJson.data.authorized, true);
    assert.equal(cbJson.data.shopId, testShopId1);

    // 3. Verify shop row was created in D1
    const shopRow = await d1Shim.prepare(
      'SELECT id, channel, shop_id, auth_status, partner_id FROM shops WHERE channel = ? AND shop_id = ?'
    ).bind('shopee', testShopId1).first<any>();
    assert.ok(shopRow);
    assert.equal(shopRow.shop_id, testShopId1);
    assert.equal(shopRow.auth_status, 'ACTIVE');
    assert.equal(shopRow.partner_id, '2032989');

    // 4. Verify in-house grant was created in shop_app_authorizations
    const auths = await d1Shim.prepare(
      'SELECT * FROM shop_app_authorizations WHERE shop_id = ?'
    ).bind(testShopId1).all<any>();
    assert.equal(auths.results.length, 1);
    assert.equal(auths.results[0].app_category, 'inhouse');
    assert.ok(['ACTIVE', 'TOKEN_STORED', 'VERIFIED'].includes(auths.results[0].auth_status));
  });

  it('3. F47: One shop connects three distinct apps (In-House 2032989, Ads 2034206, Video 2034160) without duplicating shop record', async () => {
    const { d1Shim } = createTestDb();
    const mockEnv = createMockEnv(d1Shim);
    const adminToken = await createAdminToken();

    // --- APP 1: In-House Core (2032989) ---
    const init1 = await app.fetch(new Request('https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/auth/oauth-initiate/shopee', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ partnerId: '2032989', partnerKey: partnerKey1, appCategory: 'inhouse', appName: 'chihuy1984' }),
    }), mockEnv as any);
    const state1 = ((await init1.json()) as any).data.state;

    await app.fetch(new Request(`https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/auth/callback/shopee?code=code_inhouse&state=${state1}&shop_id=${testShopId1}`), mockEnv as any);

    // --- APP 2: Ads Service (2034206) for SAME shop ---
    const init2 = await app.fetch(new Request('https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/auth/oauth-initiate/shopee', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ partnerId: '2034206', partnerKey: partnerKey2, appCategory: 'ads', appName: 'ADS GIADUNGHUYVAN', shopId: testShopId1 }),
    }), mockEnv as any);
    const state2 = ((await init2.json()) as any).data.state;

    await app.fetch(new Request(`https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/auth/callback/shopee?code=code_ads&state=${state2}&shop_id=${testShopId1}`), mockEnv as any);

    // --- APP 3: Video Management (2034160) for SAME shop ---
    const init3 = await app.fetch(new Request('https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/auth/oauth-initiate/shopee', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ partnerId: '2034160', partnerKey: partnerKey3, appCategory: 'video', appName: 'GiaDungHuyVan Video', shopId: testShopId1 }),
    }), mockEnv as any);
    const state3 = ((await init3.json()) as any).data.state;

    await app.fetch(new Request(`https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/auth/callback/shopee?code=code_video&state=${state3}&shop_id=${testShopId1}`), mockEnv as any);

    // === CRITICAL ASSERTION: EXACTLY 1 SHOP ROW EXISTS IN SHOPS TABLE ===
    const shopRows = await d1Shim.prepare(
      'SELECT id, shop_id, channel FROM shops WHERE channel = ? AND shop_id = ?'
    ).bind('shopee', testShopId1).all<any>();
    assert.equal(shopRows.results.length, 1, 'MUST have exactly 1 shop record (never duplicate shop rows for multi-app grants)');

    // === CRITICAL ASSERTION: EXACTLY 3 GRANTS ATTACHED TO THIS SHOP ===
    const grants = await d1Shim.prepare(
      'SELECT id, app_id, app_category, auth_status FROM shop_app_authorizations WHERE shop_id = ? ORDER BY app_category ASC'
    ).bind(testShopId1).all<any>();
    assert.equal(grants.results.length, 3, 'MUST have exactly 3 authorized app grants');

    const categories = grants.results.map((g: any) => g.app_category).sort();
    assert.deepEqual(categories, ['ads', 'inhouse', 'video']);
    assert.ok(grants.results.every((g: any) => ['ACTIVE', 'TOKEN_STORED', 'VERIFIED'].includes(g.auth_status)));
  });

  it('4. F48: GET /api/v1/shops/:id/apps returns masked grants and real auth statuses', async () => {
    const { d1Shim } = createTestDb();
    const mockEnv = createMockEnv(d1Shim);
    const adminToken = await createAdminToken();

    // Seed 1 shop with In-House & Ads
    const init1 = await app.fetch(new Request('https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/auth/oauth-initiate/shopee', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ partnerId: '2032989', partnerKey: partnerKey1, appCategory: 'inhouse', appName: 'chihuy1984' }),
    }), mockEnv as any);
    const state1 = ((await init1.json()) as any).data.state;
    await app.fetch(new Request(`https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/auth/callback/shopee?code=code_1&state=${state1}&shop_id=${testShopId1}`), mockEnv as any);

    const init2 = await app.fetch(new Request('https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/auth/oauth-initiate/shopee', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ partnerId: '2034206', partnerKey: partnerKey2, appCategory: 'ads', appName: 'ADS GIADUNGHUYVAN', shopId: testShopId1 }),
    }), mockEnv as any);
    const state2 = ((await init2.json()) as any).data.state;
    await app.fetch(new Request(`https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/auth/callback/shopee?code=code_2&state=${state2}&shop_id=${testShopId1}`), mockEnv as any);

    // Call GET /api/v1/shops/shopee_170044686/apps
    const getRes = await app.fetch(new Request(`https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/shops/shopee_${testShopId1}/apps`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    }), mockEnv as any);

    assert.equal(getRes.status, 200);
    const getJson = (await getRes.json()) as any;
    assert.equal(getJson.success, true);
    assert.equal(getJson.data.length, 2);
    assert.equal(getJson.data[0].appCategory, 'inhouse');
    assert.ok(['ACTIVE', 'TOKEN_STORED', 'VERIFIED'].includes(getJson.data[0].authStatus));
    assert.equal(getJson.data[0].isExpired, false);
    assert.equal(getJson.data[1].appCategory, 'ads');
    assert.ok(['ACTIVE', 'TOKEN_STORED', 'VERIFIED'].includes(getJson.data[1].authStatus));
  });

  it('5. F47: Multi-shop isolation: Distinct shops have isolated rows and grants', async () => {
    const { d1Shim } = createTestDb();
    const mockEnv = createMockEnv(d1Shim);
    const adminToken = await createAdminToken();

    // Onboard Shop 1
    const init1 = await app.fetch(new Request('https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/auth/oauth-initiate/shopee', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ partnerId: '2032989', partnerKey: partnerKey1, appCategory: 'inhouse' }),
    }), mockEnv as any);
    const state1 = ((await init1.json()) as any).data.state;
    await app.fetch(new Request(`https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/auth/callback/shopee?code=code_1&state=${state1}&shop_id=${testShopId1}`), mockEnv as any);

    // Onboard Shop 2
    const init2 = await app.fetch(new Request('https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/auth/oauth-initiate/shopee', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ partnerId: '2032989', partnerKey: partnerKey1, appCategory: 'inhouse' }),
    }), mockEnv as any);
    const state2 = ((await init2.json()) as any).data.state;
    await app.fetch(new Request(`https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/auth/callback/shopee?code=code_2&state=${state2}&shop_id=${testShopId2}`), mockEnv as any);

    // Verify 2 distinct shop rows
    const totalShops = await d1Shim.prepare('SELECT COUNT(*) as count FROM shops').first<any>();
    assert.equal(totalShops.count, 2);

    // Verify grants are cleanly separated by shop_id and shop_pk
    const shop1Auths = await d1Shim.prepare('SELECT * FROM shop_app_authorizations WHERE shop_id = ?').bind(testShopId1).all<any>();
    const shop2Auths = await d1Shim.prepare('SELECT * FROM shop_app_authorizations WHERE shop_id = ?').bind(testShopId2).all<any>();
    assert.equal(shop1Auths.results.length, 1);
    assert.equal(shop2Auths.results.length, 1);
    assert.notEqual(shop1Auths.results[0].shop_pk, shop2Auths.results[0].shop_pk);
  });

  it('6. Rule 22: GET /api/v1/apps lists registered apps with masked keys and never exposes plaintext secrets', async () => {
    const { d1Shim } = createTestDb();
    const mockEnv = createMockEnv(d1Shim);
    const adminToken = await createAdminToken();

    // Register 2 apps
    await app.fetch(new Request('https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/apps', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ channel: 'shopee', appCategory: 'inhouse', partnerId: '2032989', partnerKey: partnerKey1, appName: 'chihuy1984' }),
    }), mockEnv as any);

    await app.fetch(new Request('https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/apps', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ channel: 'shopee', appCategory: 'ads', partnerId: '2034206', partnerKey: partnerKey2, appName: 'ADS GIADUNGHUYVAN' }),
    }), mockEnv as any);

    // List apps
    const listRes = await app.fetch(new Request('https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/apps?channel=shopee', {
      headers: { Authorization: `Bearer ${adminToken}` },
    }), mockEnv as any);

    assert.equal(listRes.status, 200);
    const listJson = (await listRes.json()) as any;
    assert.equal(listJson.success, true);
    assert.equal(listJson.data.length, 2);

    for (const appItem of listJson.data) {
      assert.equal(appItem.partnerKeyMasked, '••••••••');
      assert.notEqual(appItem.partnerKeyMasked, partnerKey1);
      assert.notEqual(appItem.partnerKeyMasked, partnerKey2);
      assert.ok(!JSON.stringify(appItem).includes(partnerKey1));
      assert.ok(!JSON.stringify(appItem).includes(partnerKey2));
    }
  });
});
