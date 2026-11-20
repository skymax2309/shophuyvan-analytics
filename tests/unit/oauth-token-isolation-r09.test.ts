import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { app } from '../../services/app/src/index.ts';
import { StaffAuthService } from '../../services/app/src/modules/auth/staff-auth.service.ts';
import { decryptSecret } from '../../services/app/src/core/crypto-vault.ts';

describe('R09 Security & Architecture: F60 Multi-App Token Isolation & F61 Verification Semantics', () => {
  const syntheticMasterKey = 'mock-test-master-key-32-chars-long-01234!';
  const syntheticJwtSecret = 'mock-test-jwt-secret-min-32-chars-long-9876!';
  const partnerKeyInHouse = 'synthetic_key_inhouse_2032989_0123456789abcdef';
  const partnerKeyAds = 'synthetic_key_ads_2034206_0123456789abcdef012';
  const partnerKeyVideo = 'synthetic_key_video_2034160_0123456789abcdef0';

  const testShopId = '170044686';

  let originalFetch: typeof globalThis.fetch;

  before(() => {
    originalFetch = globalThis.fetch;
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/v2/auth/token/get') || url.includes('/api/v2/auth/access_token/get')) {
        let suffix = 'inhouse';
        if (url.includes('2034206')) suffix = 'ads';
        if (url.includes('2034160')) suffix = 'video';
        return new Response(JSON.stringify({
          error: '',
          message: '',
          response: {
            access_token: `mock_shopee_access_token_${suffix}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            refresh_token: `mock_shopee_refresh_token_${suffix}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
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

  it('1. F60: Order A (InHouse -> Ads -> Video): Ads and Video authorization MUST NOT overwrite shops main In-House partner_key or tokens', async () => {
    const { d1Shim } = createTestDb();
    const mockEnv = createMockEnv(d1Shim);
    const adminToken = await createAdminToken();

    // 1. Authorize In-House Core (2032989)
    const init1 = await app.fetch(new Request('https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/auth/oauth-initiate/shopee', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ partnerId: '2032989', partnerKey: partnerKeyInHouse, appCategory: 'inhouse', appName: 'chihuy1984' }),
    }), mockEnv as any);
    const state1 = ((await init1.json()) as any).data.state;

    await app.fetch(new Request(`https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/auth/callback/shopee?code=code_inhouse&state=${state1}&shop_id=${testShopId}`), mockEnv as any);

    // Read initial In-House credentials & tokens on shops table
    const shopAfterInHouse = await d1Shim.prepare(
      'SELECT partner_id, partner_key, access_token, refresh_token FROM shops WHERE shop_id = ?'
    ).bind(testShopId).first<any>();

    assert.equal(shopAfterInHouse.partner_id, '2032989', 'Initial partner_id must be 2032989 (In-House)');
    const initialDecryptedAccess = await decryptSecret(shopAfterInHouse.access_token, syntheticMasterKey);
    assert.ok(initialDecryptedAccess.includes('inhouse'), 'Initial access_token must belong to In-House');

    // 2. Authorize Ads Service (2034206) on the SAME shop
    const init2 = await app.fetch(new Request('https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/auth/oauth-initiate/shopee', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ partnerId: '2034206', partnerKey: partnerKeyAds, appCategory: 'ads', appName: 'ADS GIADUNGHUYVAN', shopId: testShopId }),
    }), mockEnv as any);
    const state2 = ((await init2.json()) as any).data.state;

    await app.fetch(new Request(`https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/auth/callback/shopee?code=code_ads&state=${state2}&shop_id=${testShopId}`), mockEnv as any);

    // Verify shops table main columns were NOT overwritten by Ads
    const shopAfterAds = await d1Shim.prepare(
      'SELECT partner_id, partner_key, access_token, refresh_token, ads_partner_id, ads_access_token FROM shops WHERE shop_id = ?'
    ).bind(testShopId).first<any>();

    assert.equal(shopAfterAds.partner_id, '2032989', 'Main partner_id MUST remain In-House (2032989) after Ads authorization');
    const decryptedAccessAfterAds = await decryptSecret(shopAfterAds.access_token, syntheticMasterKey);
    assert.ok(decryptedAccessAfterAds.includes('inhouse'), 'Main access_token MUST remain In-House token, NOT overwritten by Ads');
    assert.equal(decryptedAccessAfterAds, initialDecryptedAccess, 'In-House access_token must be byte-for-byte identical');

    // Verify Ads token was saved in legacy ads_access_token and in shop_app_authorizations
    assert.equal(shopAfterAds.ads_partner_id, '2034206');
    const decryptedAdsAccess = await decryptSecret(shopAfterAds.ads_access_token, syntheticMasterKey);
    assert.ok(decryptedAdsAccess.includes('ads'), 'ads_access_token must contain Ads token');

    // 3. Authorize Video Management (2034160) on the SAME shop
    const init3 = await app.fetch(new Request('https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/auth/oauth-initiate/shopee', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ partnerId: '2034160', partnerKey: partnerKeyVideo, appCategory: 'video', appName: 'GiaDungHuyVan Video', shopId: testShopId }),
    }), mockEnv as any);
    const state3 = ((await init3.json()) as any).data.state;

    await app.fetch(new Request(`https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/auth/callback/shopee?code=code_video&state=${state3}&shop_id=${testShopId}`), mockEnv as any);

    // Verify shops table main columns were NOT overwritten by Video
    const shopAfterVideo = await d1Shim.prepare(
      'SELECT partner_id, access_token, refresh_token FROM shops WHERE shop_id = ?'
    ).bind(testShopId).first<any>();

    assert.equal(shopAfterVideo.partner_id, '2032989', 'Main partner_id MUST remain In-House (2032989) after Video authorization');
    const decryptedAccessAfterVideo = await decryptSecret(shopAfterVideo.access_token, syntheticMasterKey);
    assert.ok(decryptedAccessAfterVideo.includes('inhouse'), 'Main access_token MUST remain In-House token, NOT overwritten by Video');
    assert.equal(decryptedAccessAfterVideo, initialDecryptedAccess, 'In-House access_token must still be byte-for-byte identical');

    // Verify 3 distinct grants in shop_app_authorizations
    const allGrants = await d1Shim.prepare(
      'SELECT app_category, encrypted_access_token FROM shop_app_authorizations WHERE shop_id = ? ORDER BY app_category'
    ).bind(testShopId).all<any>();
    assert.equal(allGrants.results.length, 3);
  });

  it('2. F60: Order B (Video -> Ads -> InHouse): Authorizing Video/Ads first must not corrupt In-House credentials when In-House arrives', async () => {
    const { d1Shim } = createTestDb();
    const mockEnv = createMockEnv(d1Shim);
    const adminToken = await createAdminToken();

    // 1. Authorize Video Management (2034160) FIRST (Shop does NOT exist yet)
    const initVideo = await app.fetch(new Request('https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/auth/oauth-initiate/shopee', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ partnerId: '2034160', partnerKey: partnerKeyVideo, appCategory: 'video', appName: 'GiaDungHuyVan Video' }),
    }), mockEnv as any);
    const stateVideo = ((await initVideo.json()) as any).data.state;

    await app.fetch(new Request(`https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/auth/callback/shopee?code=code_video&state=${stateVideo}&shop_id=${testShopId}`), mockEnv as any);

    // Verify shop record was created, but main partner_id is NOT 2034160
    const shopFirst = await d1Shim.prepare(
      'SELECT id, partner_id, access_token FROM shops WHERE shop_id = ?'
    ).bind(testShopId).first<any>();
    assert.ok(shopFirst, 'Canonical shop row must be created');
    assert.notEqual(shopFirst.partner_id, '2034160', 'Main shops.partner_id must NOT be set to Video partner_id');

    // 2. Authorize In-House (2032989) subsequently
    const initInHouse = await app.fetch(new Request('https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/auth/oauth-initiate/shopee', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ partnerId: '2032989', partnerKey: partnerKeyInHouse, appCategory: 'inhouse', appName: 'chihuy1984', shopId: testShopId }),
    }), mockEnv as any);
    const stateInHouse = ((await initInHouse.json()) as any).data.state;

    await app.fetch(new Request(`https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/auth/callback/shopee?code=code_inhouse&state=${stateInHouse}&shop_id=${testShopId}`), mockEnv as any);

    // Verify main shop columns are now properly assigned to In-House
    const shopFinal = await d1Shim.prepare(
      'SELECT partner_id, access_token FROM shops WHERE shop_id = ?'
    ).bind(testShopId).first<any>();

    assert.equal(shopFinal.partner_id, '2032989', 'Main shops.partner_id must be assigned to In-House (2032989)');
    const decryptedInHouse = await decryptSecret(shopFinal.access_token, syntheticMasterKey);
    assert.ok(decryptedInHouse.includes('inhouse'), 'Main shops.access_token must be In-House access token');

    // Verify both grants exist in shop_app_authorizations
    const grants = await d1Shim.prepare(
      'SELECT app_category FROM shop_app_authorizations WHERE shop_id = ?'
    ).bind(testShopId).all<any>();
    assert.equal(grants.results.length, 2);
  });

  it('3. F61: Verification semantics: OAuth callback sets TOKEN_STORED, verifiedAt is null until vendor check', async () => {
    const { d1Shim } = createTestDb();
    const mockEnv = createMockEnv(d1Shim);
    const adminToken = await createAdminToken();

    const init = await app.fetch(new Request('https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/auth/oauth-initiate/shopee', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ partnerId: '2032989', partnerKey: partnerKeyInHouse, appCategory: 'inhouse' }),
    }), mockEnv as any);
    const state = ((await init.json()) as any).data.state;

    await app.fetch(new Request(`https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/auth/callback/shopee?code=code_1&state=${state}&shop_id=${testShopId}`), mockEnv as any);

    const grant = await d1Shim.prepare(
      'SELECT auth_status, verified_at FROM shop_app_authorizations WHERE shop_id = ?'
    ).bind(testShopId).first<any>();

    assert.equal(grant.auth_status, 'TOKEN_STORED', 'OAuth token callback should set auth_status=TOKEN_STORED, not claim VERIFIED');
    assert.equal(grant.verified_at, null, 'verified_at must be null until signed read-only vendor check succeeds');
  });

  it('4. F60: Token refresh isolation: Refreshing In-House token preserves Ads token, and refreshing Ads token preserves In-House token', async () => {
    const { d1Shim } = createTestDb();
    const mockEnv = createMockEnv(d1Shim);
    const adminToken = await createAdminToken();

    // 1. Authorize In-House
    const init1 = await app.fetch(new Request('https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/auth/oauth-initiate/shopee', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ partnerId: '2032989', partnerKey: partnerKeyInHouse, appCategory: 'inhouse' }),
    }), mockEnv as any);
    const state1 = ((await init1.json()) as any).data.state;
    await app.fetch(new Request(`https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/auth/callback/shopee?code=code_1&state=${state1}&shop_id=${testShopId}`), mockEnv as any);

    // 2. Authorize Ads
    const init2 = await app.fetch(new Request('https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/auth/oauth-initiate/shopee', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ partnerId: '2034206', partnerKey: partnerKeyAds, appCategory: 'ads', shopId: testShopId }),
    }), mockEnv as any);
    const state2 = ((await init2.json()) as any).data.state;
    await app.fetch(new Request(`https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/auth/callback/shopee?code=code_2&state=${state2}&shop_id=${testShopId}`), mockEnv as any);

    // Snapshot pre-refresh tokens
    const preRefreshShop = await d1Shim.prepare(
      'SELECT access_token, refresh_token, ads_access_token, ads_refresh_token FROM shops WHERE shop_id = ?'
    ).bind(testShopId).first<any>();

    const preInHouseAccess = await decryptSecret(preRefreshShop.access_token, syntheticMasterKey);
    const preAdsAccess = await decryptSecret(preRefreshShop.ads_access_token, syntheticMasterKey);

    // 3. Refresh Ads Token via /api/v1/shops/:shopId/refresh-token with app_category: 'ads'
    const refreshAdsRes = await app.fetch(new Request(`https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/shops/${testShopId}/refresh-token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ channel: 'shopee', app_category: 'ads' }),
    }), mockEnv as any);
    assert.equal(refreshAdsRes.status, 200, 'Ads token refresh must succeed');

    const shopAfterAdsRefresh = await d1Shim.prepare(
      'SELECT access_token, refresh_token, ads_access_token, ads_refresh_token FROM shops WHERE shop_id = ?'
    ).bind(testShopId).first<any>();

    const postInHouseAccess = await decryptSecret(shopAfterAdsRefresh.access_token, syntheticMasterKey);
    const postAdsAccess = await decryptSecret(shopAfterAdsRefresh.ads_access_token, syntheticMasterKey);

    // CRITICAL: Main In-House access token MUST remain exactly identical!
    assert.equal(postInHouseAccess, preInHouseAccess, 'In-House access token MUST NOT be touched when Ads refreshes');
    // Ads token MUST be freshly rotated
    assert.notEqual(postAdsAccess, preAdsAccess, 'Ads access token MUST be rotated after Ads refresh');

    // 4. Refresh In-House Token via /api/v1/shops/:shopId/refresh-token (default inhouse)
    const refreshInHouseRes = await app.fetch(new Request(`https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/shops/${testShopId}/refresh-token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ channel: 'shopee' }),
    }), mockEnv as any);
    assert.equal(refreshInHouseRes.status, 200, 'In-House token refresh must succeed');

    const shopAfterInHouseRefresh = await d1Shim.prepare(
      'SELECT access_token, refresh_token, ads_access_token, ads_refresh_token FROM shops WHERE shop_id = ?'
    ).bind(testShopId).first<any>();

    const finalInHouseAccess = await decryptSecret(shopAfterInHouseRefresh.access_token, syntheticMasterKey);
    const finalAdsAccess = await decryptSecret(shopAfterInHouseRefresh.ads_access_token, syntheticMasterKey);

    // CRITICAL: In-House token was freshly rotated, and Ads token was NOT touched!
    assert.notEqual(finalInHouseAccess, postInHouseAccess, 'In-House access token MUST be rotated');
    assert.equal(finalAdsAccess, postAdsAccess, 'Ads access token MUST remain untouched when In-House refreshes');
  });
});
