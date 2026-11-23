import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { app } from '../../services/app/src/index.ts';
import { StaffAuthService } from '../../services/app/src/modules/auth/staff-auth.service.ts';
import { createD1, createR2, fakeWebm } from '../helpers/d1-r2-fixtures.ts';
import {
  OFFICIAL_SELLER_CENTER_ORIGINS,
  maskSellerIdentity,
  assertNoForbiddenFields,
  buildManualLoginReport,
  inspectIsolatedProfileState,
  postSignedBridgeRequest,
  launchIsolatedSellerCenterChrome,
  parseCsvOrdersForSnapshot,
  runCli,
} from '../../ops/dev/tiktok-chrome-bridge-collector.mjs';

const MIGRATIONS_DIR = path.resolve(import.meta.dirname, '../../services/app/migrations');
const ANALYTICS_ROOT = path.resolve(import.meta.dirname, '../..');
const JWT_SECRET = 'r39-tiktok-test-jwt-secret-32-chars!!';
const MASTER_KEY = 'r39-tiktok-master-key-32-chars-long!';
const BRIDGE_SECRET = 'r39-tiktok-bridge-secret-32-chars-!!';

function buildFullSqliteDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  for (const f of files) {
    db.exec(readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8'));
  }
  return db;
}

function createCountingD1(rawDb: DatabaseSync) {
  const base = createD1(rawDb);
  const writes = { orders: 0, order_items: 0, order_event_cursors: 0, order_event_ledger: 0, r2Puts: 0 };

  function recordSql(sql: string) {
    const upper = sql.trim().toUpperCase();
    if (/^(INSERT|UPDATE|DELETE|REPLACE)\b/.test(upper)) {
      if (/\bINTO\s+orders\b|\bUPDATE\s+orders\b/i.test(sql)) writes.orders++;
      if (/\bINTO\s+order_items\b|\bDELETE\s+FROM\s+order_items\b/i.test(sql)) writes.order_items++;
      if (/\bINTO\s+order_event_cursors\b|\bUPDATE\s+order_event_cursors\b/i.test(sql)) writes.order_event_cursors++;
      if (/\bINTO\s+order_event_ledger\b/i.test(sql)) writes.order_event_ledger++;
    }
  }

  function wrapStmt(stmt: any, sql: string) {
    return {
      sql,
      params: stmt.params,
      bind(...args: unknown[]) {
        return wrapStmt(stmt.bind(...args), sql);
      },
      first: () => stmt.first(),
      all: () => stmt.all(),
      async run() {
        recordSql(sql);
        return stmt.run();
      },
    };
  }

  return {
    writes,
    resetCounters() {
      writes.orders = 0;
      writes.order_items = 0;
      writes.order_event_cursors = 0;
      writes.order_event_ledger = 0;
      writes.r2Puts = 0;
    },
    db: {
      prepare(sql: string) {
        return wrapStmt(base.prepare(sql), sql);
      },
      async batch(stmts: any[]) {
        for (const s of stmts) recordSql(String(s.sql || ''));
        return base.batch(stmts);
      },
    } as any,
  };
}

function createCountingR2() {
  const r2 = createR2();
  let putCalls = 0;
  const origPut = r2.bucket.put.bind(r2.bucket);
  const bucket = {
    ...r2.bucket,
    async put(key: string, value: any, options: any) {
      putCalls++;
      return origPut(key, value, options);
    },
  };
  return {
    bucket,
    store: r2.store,
    getPutCalls: () => putCalls,
    resetPutCalls: () => {
      putCalls = 0;
    },
  };
}

async function issueStaffToken(
  role: 'ADMIN' | 'WAREHOUSE_LEAD' | 'OPERATOR' | 'CSKH' | 'PACKER',
  allowedShopIds: string[] = ['*'],
  sub = 'staff_tiktok_01'
): Promise<string> {
  const auth = new StaffAuthService(JWT_SECRET);
  return auth.issueJwt({
    id: sub,
    email: `${sub}@omihub.local`,
    fullName: `Test ${role}`,
    role,
    allowedShopIds,
    status: 'ACTIVE',
    createdAt: Date.now(),
  });
}

describe('R39 TikTok Seller Center Login Slice — Security, UI Contract, Collector & Order E2E', () => {
  it('T01: static UI contract eliminates hardcoded shopB, forbids password inputs, preserves dashboard parity, and separates modes', () => {
    const connectJs = readFileSync(path.join(ANALYTICS_ROOT, 'apps/fe/js/channels/tiktok-chrome-connect.js'), 'utf8');
    const feDashboard = readFileSync(path.join(ANALYTICS_ROOT, 'apps/fe/dashboard.html'), 'utf8');
    const rootDashboard = readFileSync(path.join(ANALYTICS_ROOT, 'dashboard.html'), 'utf8');

    assert.equal(feDashboard, rootDashboard, 'apps/fe/dashboard.html and dashboard.html must stay byte-identical');
    assert.ok(Buffer.byteLength(feDashboard, 'utf8') < 204800, 'dashboard.html must stay under 200KB source policy');

    assert.equal(connectJs.includes("'shopB'"), false, 'tiktok-chrome-connect.js must never hardcode shopB');
    assert.equal(connectJs.includes('"shopB"'), false, 'tiktok-chrome-connect.js must never hardcode shopB');
    assert.equal(/type\s*=\s*["']password["']/i.test(connectJs), false, 'TikTok UI must never include password inputs');
    assert.ok(connectJs.includes('https://seller-vn.tiktok.com'), 'Must link strictly to official TikTok Seller Center');
    assert.ok(
      connectJs.includes('Đã mở Seller Center — chờ chủ shop tự đăng nhập'),
      'WAITING_USER_LOGIN must honestly show Seller Center opened and waiting for manual login'
    );
    assert.ok(
      connectJs.includes('Đang chờ xác minh phiên TikTok'),
      'MANUAL_LOGIN_REPORTED_UNVERIFIED must honestly show awaiting TikTok session verification'
    );
    assert.equal(
      connectJs.includes('Đã đăng nhập Seller Center — chưa thể đồng bộ tự động'),
      false,
      'UI must never display false "Đã đăng nhập Seller Center" wording without verified server attestation'
    );
    assert.ok(connectJs.includes('Official Partner API (OAuth)'), 'Must visually separate Official Partner API OAuth');

    const collectorJs = readFileSync(path.join(ANALYTICS_ROOT, 'ops/dev/tiktok-chrome-bridge-collector.mjs'), 'utf8');
    assert.equal(
      collectorJs.includes('SELLER_CENTER_SESSION_VERIFIED'),
      false,
      'Collector CLI must never emit self-attested SELLER_CENTER_SESSION_VERIFIED proofType'
    );
    assert.ok(
      collectorJs.includes('MANUAL_LOGIN_REPORTED_UNVERIFIED'),
      'Collector CLI must emit honest MANUAL_LOGIN_REPORTED_UNVERIFIED status'
    );
    assert.equal(/\bconsole\.log\s*\(/.test(connectJs), false, 'tiktok-chrome-connect.js must have zero console.log');

    assert.ok(feDashboard.includes('btn-api-tiktok-login'), 'dashboard.html must render TikTok row login button');
    assert.ok(feDashboard.includes('OmiHubTikTokBridge.openShopLogin'), 'TikTok row button must invoke openShopLogin with canonical shopId');
    assert.ok(feDashboard.includes('window.OmiHubTikTokBridge?.syncShops'), 'hydrateFromLiveApi must sync authorized shops to OmiHubTikTokBridge');

    // R39 UI Separation Contract: Seller Center browser login (default) vs Partner API OAuth (optional)
    const hydrateJs = readFileSync(path.join(ANALYTICS_ROOT, 'apps/fe/js/dashboard/omihub-live-hydrate.js'), 'utf8');
    assert.ok(feDashboard.includes('id="cfg-tiktok-mode-switcher"'), 'modal must expose separated TikTok mode switcher');
    assert.ok(feDashboard.includes('id="cfg-tiktok-seller-panel"'), 'modal must expose dedicated TikTok Seller Center panel');
    assert.ok(feDashboard.includes('id="cfg-open-api-sections"'), 'modal must wrap Open API / Partner credentials inside #cfg-open-api-sections');
    assert.ok(feDashboard.includes('id="btn-tt-open-official-seller"'), 'Seller Center panel must provide direct official login button');
    assert.ok(hydrateJs.includes("currentTikTokConnectMode = 'seller_center'"), 'TikTok modal must default to seller_center mode');
    assert.ok(hydrateJs.includes('window.selectTikTokConnectMode = selectTikTokConnectMode'), 'Must export selectTikTokConnectMode');
    assert.ok(hydrateJs.includes('window.openTikTokSellerCenterDirect = openTikTokSellerCenterDirect'), 'Must export openTikTokSellerCenterDirect');
    assert.ok(hydrateJs.includes('window.verifyTikTokSellerModalSession = verifyTikTokSellerModalSession'), 'Must export verifyTikTokSellerModalSession');
    assert.ok(hydrateJs.includes('window.openTikTokCsvFromModal = openTikTokCsvFromModal'), 'Must export openTikTokCsvFromModal');
    assert.equal(
      hydrateJs.includes("'noopener,noreferrer'"),
      false,
      'Must not pass noopener,noreferrer windowFeatures to window.open (returns null in real browsers and triggers false popup-blocked errors)'
    );
    assert.ok(hydrateJs.includes('popup.opener = null'), 'Must isolate window.opener explicitly after window.open');
    assert.ok(hydrateJs.includes('applyValidDefaultAppCategory'), 'Must filter defaultCategory against channel options after selectChannel');
    assert.equal(
      hydrateJs.includes("partnerInput.value = '739201982'") ||
        hydrateJs.includes("pInput.value = '739201982'") ||
        hydrateJs.includes(": '739201982' :"),
      false,
      'Must not prefill hardcoded TikTok Partner App Key 739201982 into modal config'
    );
    assert.equal(hydrateJs.includes("'shopB'") || hydrateJs.includes('"shopB"'), false, 'omihub-live-hydrate.js must never hardcode shopB');
    assert.ok(connectJs.includes('--masked-identity &lt;email_hoac_sdt&gt;'), 'CLI hint in bridge notice must include --masked-identity');
  });

  it('T02: enforces 401/403 RBAC, channel isolation, secret/profile rejections, unmasked identity blocks, and no tiktok_default fallback', async () => {
    const rawDb = buildFullSqliteDb();
    const { db } = createCountingD1(rawDb);
    const { bucket } = createCountingR2();
    const now = Date.now();

    rawDb.exec(`
      INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, created_at, updated_at)
      VALUES
        ('row_shp_1', 'shop_shp_01', 'shopee', 'Shopee Main', 'ACTIVE', ${now}, ${now}),
        ('row_lzd_1', 'shop_lzd_01', 'lazada', 'Lazada Main', 'ACTIVE', ${now}, ${now}),
        ('row_tt_1', '74990123456', 'tiktok', 'Shop Huy Van TikTok', 'UNVERIFIED', ${now}, ${now}),
        ('row_tt_2', '74990999888', 'tiktok', 'Shop TikTok Branch 2', 'UNVERIFIED', ${now}, ${now});
    `);

    const env = {
      DB: db,
      BUCKET: bucket,
      OMIHUB_JWT_SECRET: JWT_SECRET,
      OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
      OMIHUB_ENFORCE_AUTH: 'true',
      TIKTOK_BRIDGE_SECRET: BRIDGE_SECRET,
      ENVIRONMENT: 'test' as const,
    };

    const adminToken = await issueStaffToken('ADMIN', ['*']);
    const packerToken = await issueStaffToken('PACKER', ['*']);
    const scopedOpToken = await issueStaffToken('OPERATOR', ['74990123456']);

    const callApp = (p: string, method = 'GET', token?: string, body?: unknown) =>
      app.fetch(
        new Request(`https://omihub.test${p}`, {
          method,
          headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        }),
        env as any
      );

    // 1. Unauthenticated must fail 401
    assert.equal((await callApp('/api/v1/channels/tiktok/bridge/status')).status, 401);
    assert.equal((await callApp('/api/v1/channels/tiktok/bridge/connect', 'POST', undefined, { shopId: '74990123456' })).status, 401);
    assert.equal((await callApp('/api/v1/channels/tiktok/import-csv', 'POST', undefined, { shopId: '74990123456', csvText: 'a' })).status, 401);

    // 2. Role & shop-scope RBAC (403)
    assert.equal((await callApp('/api/v1/channels/tiktok/bridge/connect', 'POST', packerToken, { shopId: '74990123456' })).status, 403);
    assert.equal((await callApp('/api/v1/channels/tiktok/import-csv', 'POST', packerToken, { shopId: '74990123456', csvText: 'a' })).status, 403);
    assert.equal((await callApp('/api/v1/channels/tiktok/bridge/connect', 'POST', scopedOpToken, { shopId: '74990999888' })).status, 403);

    // 3. Missing shopId on import-csv must fail closed (400 INVALID_SHOP_ID, NO 'tiktok_default' fallback)
    const missingShopCsv = await callApp('/api/v1/channels/tiktok/import-csv', 'POST', adminToken, {
      csvText: 'Order ID,Seller SKU\nORD1,SKU1',
      commit: true,
    });
    assert.equal(missingShopCsv.status, 400);
    assert.equal(((await missingShopCsv.json()) as any).error?.code, 'INVALID_SHOP_ID');

    // 4. Unknown shop (404) & wrong-channel shop (403 WRONG_CHANNEL_SHOP) across ALL endpoints
    assert.equal((await callApp('/api/v1/channels/tiktok/bridge/verify-session', 'POST', adminToken, { shopId: 'missing_tt' })).status, 404);
    assert.equal((await callApp('/api/v1/channels/tiktok/import-csv', 'POST', adminToken, { shopId: 'missing_tt', csvText: 'a' })).status, 404);

    for (const wrongShop of ['shop_shp_01', 'shop_lzd_01']) {
      for (const ep of [
        '/api/v1/channels/tiktok/bridge/connect',
        '/api/v1/channels/tiktok/bridge/verify-session',
        '/api/v1/channels/tiktok/bridge/reauth',
        '/api/v1/channels/tiktok/bridge/sync-readonly',
      ]) {
        const res = await callApp(ep, 'POST', adminToken, { shopId: wrongShop });
        assert.equal(res.status, 403, `Expected 403 for ${ep} with ${wrongShop}`);
      }
      const csvWrong = await callApp('/api/v1/channels/tiktok/import-csv', 'POST', adminToken, {
        shopId: wrongShop,
        csvText: 'Order ID,Seller SKU\n1,SKU1',
      });
      assert.equal(csvWrong.status, 403);
    }

    // 5. Reject secret fields & profile override fields in import-csv
    const csvSecret = await callApp('/api/v1/channels/tiktok/import-csv', 'POST', adminToken, {
      shopId: '74990123456',
      csvText: 'Order ID,Seller SKU\n1,SKU1',
      nested: { password: 'leak' },
    });
    assert.equal(csvSecret.status, 400);
    assert.equal(((await csvSecret.json()) as any).error?.code, 'BRIDGE_FORBIDDEN_SECRET_FIELD');

    const csvOverride = await callApp('/api/v1/channels/tiktok/import-csv', 'POST', adminToken, {
      shopId: '74990123456',
      csvText: 'Order ID,Seller SKU\n1,SKU1',
      profileDir: 'C:\\Users\\Admin\\AppData\\Local\\Google\\Chrome\\User Data',
    });
    assert.equal(csvOverride.status, 400);
    assert.equal(((await csvOverride.json()) as any).error?.code, 'BRIDGE_FORBIDDEN_PROFILE_OVERRIDE');

    // 6. Collector internal endpoint rejects unmasked phone ('0909128999') and unmasked email
    const appFetcher = async (url: string, init?: RequestInit) => app.fetch(new Request(url, init), env as any);
    const rawPhoneHb = await postSignedBridgeRequest({
      apiBase: 'https://omihub.test',
      endpointPath: '/api/internal/tiktok-bridge/heartbeat',
      secret: BRIDGE_SECRET,
      payload: { shopId: '74990123456', maskedAccountIdentity: '0909128999', hostLabel: 'WIN-PC-1' },
      fetcher: appFetcher,
    });
    assert.equal(rawPhoneHb.status, 400);
    assert.equal(rawPhoneHb.json?.error?.code, 'UNMASKED_IDENTITY');

    const rawEmailHb = await postSignedBridgeRequest({
      apiBase: 'https://omihub.test',
      endpointPath: '/api/internal/tiktok-bridge/heartbeat',
      secret: BRIDGE_SECRET,
      payload: { shopId: '74990123456', maskedAccountIdentity: 'seller@shop.vn', hostLabel: 'WIN-PC-1' },
      fetcher: appFetcher,
    });
    assert.equal(rawEmailHb.status, 400);
    assert.equal(rawEmailHb.json?.error?.code, 'UNMASKED_IDENTITY');

    // 7. Invalid HMAC signature rejected 401
    const badHmac = await postSignedBridgeRequest({
      apiBase: 'https://omihub.test',
      endpointPath: '/api/internal/tiktok-bridge/heartbeat',
      secret: 'wrong-secret-key-must-fail-32-chars!!',
      payload: { shopId: '74990123456', maskedAccountIdentity: '09******99' },
      fetcher: appFetcher,
    });
    assert.equal(badHmac.status, 401);
    assert.equal(badHmac.json?.error?.code, 'BRIDGE_SIGNATURE_INVALID');
  });

  it('T03: multi-TikTok-shop isolation, state transitions, collector proof -> orders -> zero-write dedupe -> packing video E2E', async () => {
    const rawDb = buildFullSqliteDb();
    const { db, writes, resetCounters } = createCountingD1(rawDb);
    const r2Ctrl = createCountingR2();
    const now = Date.now();

    rawDb.exec(`
      INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, created_at, updated_at)
      VALUES
        ('row_tt_1', 'shop_tt_alpha', 'tiktok', 'Shop TikTok Alpha', 'UNVERIFIED', ${now}, ${now}),
        ('row_tt_2', 'shop_tt_beta', 'tiktok', 'Shop TikTok Beta', 'UNVERIFIED', ${now}, ${now});
    `);

    const env = {
      DB: db,
      BUCKET: r2Ctrl.bucket,
      EVIDENCE_BUCKET: r2Ctrl.bucket,
      OMIHUB_JWT_SECRET: JWT_SECRET,
      OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
      OMIHUB_ENFORCE_AUTH: 'true',
      TIKTOK_BRIDGE_SECRET: BRIDGE_SECRET,
      ENVIRONMENT: 'test' as const,
    };

    const adminToken = await issueStaffToken('ADMIN', ['*']);
    const packerToken = await issueStaffToken('PACKER', ['shop_tt_alpha']);
    const callApp = (p: string, method = 'GET', token = adminToken, body?: unknown) =>
      app.fetch(
        new Request(`https://omihub.test${p}`, {
          method,
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        }),
        env as any
      );
    const appFetcher = async (url: string, init?: RequestInit) => app.fetch(new Request(url, init), env as any);

    // 1. Connect Alpha only -> WAITING_USER_LOGIN, Beta remains unset
    const connAlpha = await callApp('/api/v1/channels/tiktok/bridge/connect', 'POST', adminToken, { shopId: 'shop_tt_alpha' });
    assert.equal(connAlpha.status, 200);
    const connAlphaJson = (await connAlpha.json()) as any;
    assert.equal(connAlphaJson.data.status, 'WAITING_USER_LOGIN');
    assert.equal(connAlphaJson.data.shopId, 'shop_tt_alpha');
    assert.equal(connAlphaJson.data.officialPartnerApiAuthorized, false);
    assert.equal(connAlphaJson.data.manualLoginUrl, 'https://seller-vn.tiktok.com');
    assert.equal((await callApp('/api/v1/channels/tiktok/bridge/status?shopId=shop_tt_beta')).status, 404);

    // 2. Bare heartbeat on Alpha -> COLLECTOR_HEARTBEAT_ONLY (verifySession remains verified=false)
    const bareRes = await postSignedBridgeRequest({
      apiBase: 'https://omihub.test',
      endpointPath: '/api/internal/tiktok-bridge/heartbeat',
      secret: BRIDGE_SECRET,
      payload: { shopId: 'shop_tt_alpha', hostLabel: 'WAREHOUSE-PC', maskedAccountIdentity: maskSellerIdentity('0909128999') },
      fetcher: appFetcher,
    });
    assert.equal(bareRes.status, 200);
    assert.equal(bareRes.json?.data?.status, 'COLLECTOR_HEARTBEAT_ONLY');

    const verifyUnverified = await (await callApp('/api/v1/channels/tiktok/bridge/verify-session', 'POST', adminToken, { shopId: 'shop_tt_alpha' })).json() as any;
    assert.equal(verifyUnverified.data.verified, false);
    assert.equal(verifyUnverified.data.status, 'COLLECTOR_HEARTBEAT_ONLY');

    // 3a. P0 Fail-Closed: self-attested SELLER_CENTER_SESSION_VERIFIED over HMAC collector MUST reject 403 VENDOR_ATTESTATION_REQUIRED
    const forgedProof = {
      proofType: 'SELLER_CENTER_SESSION_VERIFIED',
      verifiedShopId: 'shop_tt_alpha',
      verifiedSellerOrigin: 'https://seller-vn.tiktok.com',
      maskedAccountIdentity: maskSellerIdentity('0909128999'),
      verifiedAtEpochMs: Date.now(),
      proofDigest: 'f'.repeat(64),
      collectorAuthenticated: true,
      vendorAttestedByServer: true,
    };
    const forgedRes = await postSignedBridgeRequest({
      apiBase: 'https://omihub.test',
      endpointPath: '/api/internal/tiktok-bridge/heartbeat',
      secret: BRIDGE_SECRET,
      payload: {
        shopId: 'shop_tt_alpha',
        hostLabel: 'WAREHOUSE-PC',
        maskedAccountIdentity: forgedProof.maskedAccountIdentity,
        sellerVerificationProof: forgedProof,
      },
      fetcher: appFetcher,
    });
    assert.equal(forgedRes.status, 403);
    assert.equal(forgedRes.json?.error?.code, 'VENDOR_ATTESTATION_REQUIRED');
    const alphaAfterForged = await (await callApp('/api/v1/channels/tiktok/bridge/status?shopId=shop_tt_alpha')).json() as any;
    assert.equal(alphaAfterForged.data.effectiveStatus, 'COLLECTOR_HEARTBEAT_ONLY');

    // 3b. Honest manual login report on Alpha -> MANUAL_LOGIN_REPORTED_UNVERIFIED (verified=false, officialPartnerApiAuthorized=false)
    const manualReport = buildManualLoginReport({
      shopId: 'shop_tt_alpha',
      sellerOrigin: 'https://seller-vn.tiktok.com',
      maskedAccountIdentity: '0909128999',
      verifiedAtEpochMs: Date.now(),
      sessionMarker: 'seller-session-1',
    });
    assert.equal(manualReport.proofType, 'MANUAL_LOGIN_REPORTED_UNVERIFIED');
    const reportRes = await postSignedBridgeRequest({
      apiBase: 'https://omihub.test',
      endpointPath: '/api/internal/tiktok-bridge/heartbeat',
      secret: BRIDGE_SECRET,
      payload: { shopId: 'shop_tt_alpha', hostLabel: 'WAREHOUSE-PC', maskedAccountIdentity: manualReport.maskedAccountIdentity, sellerVerificationProof: manualReport },
      fetcher: appFetcher,
    });
    assert.equal(reportRes.status, 200);
    assert.equal(reportRes.json?.data?.status, 'MANUAL_LOGIN_REPORTED_UNVERIFIED');

    const verifyAfterReport = await (await callApp('/api/v1/channels/tiktok/bridge/verify-session', 'POST', adminToken, { shopId: 'shop_tt_alpha' })).json() as any;
    assert.equal(verifyAfterReport.data.verified, false);
    assert.equal(verifyAfterReport.data.status, 'MANUAL_LOGIN_REPORTED_UNVERIFIED');
    assert.equal(verifyAfterReport.data.reason, 'VENDOR_ATTESTATION_UNAVAILABLE');

    const alphaStatusJson = await (await callApp('/api/v1/channels/tiktok/bridge/status?shopId=shop_tt_alpha')).json() as any;
    assert.equal(alphaStatusJson.data.effectiveStatus, 'MANUAL_LOGIN_REPORTED_UNVERIFIED');
    assert.equal(alphaStatusJson.data.officialPartnerApiAuthorized, false);
    assert.equal(alphaStatusJson.data.canAutoSyncOrders, false);
    assert.equal(alphaStatusJson.data.lastSuccessAt, null);

    // 4. Signed collector snapshot pushes real November 2026 TikTok order into Alpha; Beta stays untouched
    const orderTsS = Math.floor(now / 1000);
    const snapshotOrder = {
      orderSn: 'TT-R39-LIVE-001',
      status: 'READY_TO_SHIP',
      totalAmount: 420000,
      currency: 'VND',
      trackingNumber: 'TTVN-R39-001',
      shippingCarrier: 'J&T Express VN',
      providerEventTimestamp: orderTsS,
      items: [{ sku: 'SHV-TT-SKU1', itemName: 'Đèn bắt muỗi SHV', quantity: 2, price: 210000 }],
    };
    const snap1 = await postSignedBridgeRequest({
      apiBase: 'https://omihub.test',
      endpointPath: '/api/internal/tiktok-bridge/snapshot',
      secret: BRIDGE_SECRET,
      payload: { shopId: 'shop_tt_alpha', sourceShopId: 'shop_tt_alpha', orders: [snapshotOrder] },
      fetcher: appFetcher,
    });
    assert.equal(snap1.status, 200);
    assert.equal(snap1.json?.data?.ingestedCount, 1);

    // 5. Repeat identical signed snapshot -> ZERO R2 puts & ZERO orders/items/cursor writes!
    resetCounters();
    r2Ctrl.resetPutCalls();
    const snapDup = await postSignedBridgeRequest({
      apiBase: 'https://omihub.test',
      endpointPath: '/api/internal/tiktok-bridge/snapshot',
      secret: BRIDGE_SECRET,
      payload: { shopId: 'shop_tt_alpha', sourceShopId: 'shop_tt_alpha', orders: [snapshotOrder] },
      fetcher: appFetcher,
    });
    assert.equal(snapDup.status, 200);
    assert.equal(snapDup.json?.data?.duplicateCount, 1);
    assert.equal(snapDup.json?.data?.ingestedCount, 0);
    assert.equal(r2Ctrl.getPutCalls(), 0, 'Duplicate snapshot must perform 0 R2 puts');
    assert.equal(writes.orders, 0, 'Duplicate snapshot must perform 0 orders table writes');
    assert.equal(writes.order_items, 0, 'Duplicate snapshot must perform 0 order_items table writes');
    assert.equal(writes.order_event_cursors, 0, 'Duplicate snapshot must perform 0 order_event_cursors table writes');

    // 6. Status progression snapshot -> updates canonical order cleanly
    const shippedSnap = await postSignedBridgeRequest({
      apiBase: 'https://omihub.test',
      endpointPath: '/api/internal/tiktok-bridge/snapshot',
      secret: BRIDGE_SECRET,
      payload: {
        shopId: 'shop_tt_alpha',
        sourceShopId: 'shop_tt_alpha',
        orders: [{ ...snapshotOrder, status: 'SHIPPED', providerEventTimestamp: orderTsS + 60 }],
      },
      fetcher: appFetcher,
    });
    assert.equal(shippedSnap.status, 200);
    assert.equal(shippedSnap.json?.data?.ingestedCount, 1);
    const updatedOrderRow = rawDb.prepare('SELECT status, shop_id, channel FROM orders WHERE order_sn = ?').get('TT-R39-LIVE-001') as any;
    assert.equal(updatedOrderRow.status, 'SHIPPED');
    assert.equal(updatedOrderRow.shop_id, 'shop_tt_alpha');
    assert.equal(updatedOrderRow.channel, 'tiktok');

    // 7. Packing-video association E2E on ingested TikTok order
    const resolveRes = await callApp('/api/v1/packing/orders/resolve?code=TT-R39-LIVE-001&shop_id=shop_tt_alpha', 'GET', packerToken);
    assert.equal(resolveRes.status, 200);
    const videoBytes = fakeWebm(2048);
    const videoSha = createHash('sha256').update(videoBytes).digest('hex');
    const uploadRes = await app.fetch(
      new Request(`https://omihub.test/api/v1/packing/videos?code=TT-R39-LIVE-001&shop_id=shop_tt_alpha&duration_ms=2200&sha256=${videoSha}`, {
        method: 'POST',
        headers: { 'Content-Type': 'video/webm', Authorization: `Bearer ${packerToken}` },
        body: videoBytes,
      }),
      env as any
    );
    assert.equal(uploadRes.status, 200);
    const uploadJson = (await uploadRes.json()) as any;
    assert.equal(uploadJson.data.orderSn, 'TT-R39-LIVE-001');
    assert.equal(uploadJson.data.shopId, 'shop_tt_alpha');
    assert.equal(uploadJson.data.verified, true);

    // 8. CSV import into Beta + duplicate CSV re-import performs 0 R2/orders/items/cursors writes
    const csvSample = [
      'Order ID,Order Status,Seller SKU,Product Name,Quantity,SKU Unit Original Price,Recipient,Phone Number,Tracking ID,Shipping Provider Name,Created Time',
      'TT-CSV-BETA-01,Awaiting_Shipment,SHV-BETA-01,Bình giữ nhiệt,1,350000,Tran Van B,0912345678,TTVBETA01,GHN,2026-11-22 10:00:00',
    ].join('\n');
    const csvFirst = await callApp('/api/v1/channels/tiktok/import-csv', 'POST', adminToken, {
      shopId: 'shop_tt_beta',
      csvText: csvSample,
      commit: true,
    });
    assert.equal(csvFirst.status, 200);
    const csvFirstJson = (await csvFirst.json()) as any;
    assert.equal(csvFirstJson.data.committedCount, 1);
    assert.equal(csvFirstJson.data.shopId, 'shop_tt_beta');

    resetCounters();
    r2Ctrl.resetPutCalls();
    const csvRepeat = await callApp('/api/v1/channels/tiktok/import-csv', 'POST', adminToken, {
      shopId: 'shop_tt_beta',
      csvText: csvSample,
      commit: true,
    });
    assert.equal(csvRepeat.status, 200);
    const csvRepeatJson = (await csvRepeat.json()) as any;
    assert.equal(csvRepeatJson.data.committedCount, 0);
    assert.equal(csvRepeatJson.data.duplicateCount, 1);
    assert.equal(r2Ctrl.getPutCalls(), 0);
    assert.equal(writes.orders, 0);
    assert.equal(writes.order_items, 0);
    assert.equal(writes.order_event_cursors, 0);

    // 9. CSV status progression with IDENTICAL Created Time MUST apply cleanly (not blocked as ACK_CONFLICT_SKIPPED)
    const csvShippedSameCreated = [
      'Order ID,Order Status,Seller SKU,Product Name,Quantity,SKU Unit Original Price,Recipient,Phone Number,Tracking ID,Shipping Provider Name,Created Time',
      'TT-CSV-BETA-01,Shipped,SHV-BETA-01,Bình giữ nhiệt,1,350000,Tran Van B,0912345678,TTVBETA01,GHN,2026-11-22 10:00:00',
    ].join('\n');
    const csvShippedRes = await callApp('/api/v1/channels/tiktok/import-csv', 'POST', adminToken, {
      shopId: 'shop_tt_beta',
      csvText: csvShippedSameCreated,
      commit: true,
    });
    assert.equal(csvShippedRes.status, 200);
    const csvShippedJson = (await csvShippedRes.json()) as any;
    assert.equal(csvShippedJson.data.committedCount, 1);
    const betaCsvOrder = rawDb.prepare('SELECT status FROM orders WHERE order_sn = ?').get('TT-CSV-BETA-01') as any;
    assert.equal(betaCsvOrder.status, 'SHIPPED');

    // Backward regression via CSV MUST be skipped and never counted as committed
    const csvRegression = await callApp('/api/v1/channels/tiktok/import-csv', 'POST', adminToken, {
      shopId: 'shop_tt_beta',
      csvText: csvSample,
      commit: true,
    });
    assert.equal(csvRegression.status, 200);
    const csvRegressionJson = (await csvRegression.json()) as any;
    assert.equal(csvRegressionJson.data.committedCount, 0);
    assert.equal(csvRegressionJson.data.skippedCount, 1);

    // 10. CSV WITHOUT Created Time column must still deduplicate deterministically across time (0 R2/D1 writes)
    const csvNoCreated = [
      'Order ID,Order Status,Seller SKU,Product Name,Quantity,SKU Unit Original Price',
      'TT-CSV-NOTIME-01,Awaiting_Shipment,SHV-BETA-02,Nồi chiên không dầu,1,950000',
    ].join('\n');
    const noTimeFirst = await callApp('/api/v1/channels/tiktok/import-csv', 'POST', adminToken, {
      shopId: 'shop_tt_beta',
      csvText: csvNoCreated,
      commit: true,
    });
    assert.equal(((await noTimeFirst.json()) as any).data.committedCount, 1);
    await new Promise((r) => setTimeout(r, 25));
    resetCounters();
    r2Ctrl.resetPutCalls();
    const noTimeRepeat = await callApp('/api/v1/channels/tiktok/import-csv', 'POST', adminToken, {
      shopId: 'shop_tt_beta',
      csvText: csvNoCreated,
      commit: true,
    });
    const noTimeRepeatJson = (await noTimeRepeat.json()) as any;
    assert.equal(noTimeRepeatJson.data.committedCount, 0);
    assert.equal(noTimeRepeatJson.data.duplicateCount, 1);
    assert.equal(r2Ctrl.getPutCalls(), 0);
    assert.equal(writes.orders, 0);

    // 11. Official timestamped cursor (>0) protects against stale CSV overwrite & counts ACK_MISSING_TS_SKIPPED as skippedCount
    const csvAgainstLiveTimestamp = [
      'Order ID,Order Status,Seller SKU,Product Name,Quantity,SKU Unit Original Price',
      'TT-R39-LIVE-001,Completed,SHV-TT-SKU1,Đèn bắt muỗi SHV,2,210000',
    ].join('\n');
    const staleCsvRes = await callApp('/api/v1/channels/tiktok/import-csv', 'POST', adminToken, {
      shopId: 'shop_tt_alpha',
      csvText: csvAgainstLiveTimestamp,
      commit: true,
    });
    const staleCsvJson = (await staleCsvRes.json()) as any;
    assert.equal(staleCsvJson.data.committedCount, 0);
    assert.equal(staleCsvJson.data.skippedCount, 1);
    const liveAlphaOrder = rawDb.prepare('SELECT status FROM orders WHERE order_sn = ?').get('TT-R39-LIVE-001') as any;
    assert.equal(liveAlphaOrder.status, 'SHIPPED', 'Timestamped official/collector order must not be overwritten by undated CSV');

    // 12. Snapshot ingestion NEVER promotes unverified shop_tt_beta to CONNECTED_VERIFIED without SellerIdentityProof
    const unverifiedSnapRes = await postSignedBridgeRequest({
      apiBase: 'https://omihub.test',
      endpointPath: '/api/internal/tiktok-bridge/snapshot',
      secret: BRIDGE_SECRET,
      payload: {
        shopId: 'shop_tt_beta',
        sourceShopId: 'shop_tt_beta',
        snapshotSource: 'SELLER_CENTER_CSV_SNAPSHOT',
        orders: [{ orderSn: 'TT-UNVERIFIED-SNAP-01', status: 'READY_TO_SHIP', totalAmount: 199000, items: [{ sku: 'SKU-U1', itemName: 'Test', quantity: 1, price: 199000 }] }],
      },
      fetcher: appFetcher,
    });
    assert.equal(unverifiedSnapRes.status, 200);
    const betaVerifyAfterSnap = await (await callApp('/api/v1/channels/tiktok/bridge/verify-session', 'POST', adminToken, { shopId: 'shop_tt_beta' })).json() as any;
    assert.equal(betaVerifyAfterSnap.data.verified, false);
    assert.notEqual(betaVerifyAfterSnap.data.status, 'CONNECTED_VERIFIED');
  });

  it('T04: collector CLI helpers mask identities safely, block secrets/non-official origins, enforce profile+confirm gate, and normalize Vietnamese statuses', async () => {
    assert.ok(OFFICIAL_SELLER_CENTER_ORIGINS.includes('https://seller-vn.tiktok.com'));
    assert.equal(maskSellerIdentity('0909128999'), '09******99');
    assert.equal(maskSellerIdentity('seller@shophuyvan.vn'), 'se***@shophuyvan.vn');

    assert.throws(() => assertNoForbiddenFields({ nested: [{ cookie: 'abc' }] }), /BRIDGE_FORBIDDEN_SECRET_FIELD/);
    assert.throws(() => assertNoForbiddenFields({ password: 'raw' }), /BRIDGE_FORBIDDEN_SECRET_FIELD/);
    assert.throws(() =>
      buildManualLoginReport({
        shopId: 'tt1',
        sellerOrigin: 'https://evil.example.com',
        maskedAccountIdentity: '0909128999',
      })
    );
    const validReport = buildManualLoginReport({
      shopId: 'tt1',
      sellerOrigin: 'https://seller-vn.tiktok.com',
      maskedAccountIdentity: '0909128999',
    });
    assert.equal(validReport.proofType, 'MANUAL_LOGIN_REPORTED_UNVERIFIED');
    assert.equal((validReport as any).vendorAttestedByServer, undefined);
    assert.equal((validReport as any).collectorAuthenticated, undefined);

    const parsedCsv = parseCsvOrdersForSnapshot([
      'Order ID,Order Status,Seller SKU,Quantity,SKU Unit Original Price,Recipient,Phone Number,Tracking ID,Shipping Provider Name,Created Time',
      'ORD-1,Chờ vận chuyển,SKU-1,2,150000,Nguyen A,0912345678,TRK1,GHN,2026-11-22 08:00:00',
      'ORD-2,Đang vận chuyển,SKU-2,1,200000,Tran B,0987654321,TRK2,GHTK,2026-11-22 09:00:00',
      'ORD-3,Hoàn thành,SKU-3,1,300000,Le C,0933445566,TRK3,SPX,2026-11-22 10:00:00',
      'ORD-4,Đã hủy,SKU-4,1,100000,Pham D,0944556677,TRK4,VTP,2026-11-22 11:00:00',
    ].join('\n'));
    assert.equal(parsedCsv.length, 4);
    assert.equal(parsedCsv[0].status, 'READY_TO_SHIP');
    assert.equal(parsedCsv[0].totalAmount, 300000);
    assert.equal(parsedCsv[0].trackingNumber, 'TRK1');
    assert.equal(parsedCsv[0].shippingCarrier, 'GHN');
    assert.equal(parsedCsv[0].buyerPhone, '091****678');
    assert.equal(parsedCsv[0].providerEventTimestamp, undefined);
    assert.equal(parsedCsv[1].status, 'SHIPPED');
    assert.equal(parsedCsv[2].status, 'COMPLETED');
    assert.equal(parsedCsv[3].status, 'CANCELLED');

    // CLI --mode verify MUST refuse without --confirm-manual-login true and isolated profile directory on disk
    const tmpBase = mkdtempSync(path.join(os.tmpdir(), 'shv-tt-cli-'));
    const prevSecret = process.env.TIKTOK_BRIDGE_SECRET;
    process.env.TIKTOK_BRIDGE_SECRET = BRIDGE_SECRET;
    try {
      await assert.rejects(
        () => runCli(['--mode', 'verify', '--shop-id', 'tt_cli_01', '--base-dir', tmpBase, '--masked-identity', '0909128999']),
        /VERIFY_CONFIRMATION_REQUIRED/
      );
      await assert.rejects(
        () => runCli(['--mode', 'verify', '--shop-id', 'tt_cli_01', '--base-dir', tmpBase, '--masked-identity', '0909128999', '--confirm-manual-login', 'true']),
        /ISOLATED_PROFILE_NOT_FOUND/
      );
      const profileDir = inspectIsolatedProfileState({ shopId: 'tt_cli_01', baseDir: tmpBase }).profileDir;
      mkdirSync(profileDir, { recursive: true });
      assert.equal(existsSync(profileDir), true);

      const capturedPayloads: string[] = [];
      const stdoutLines: string[] = [];
      const prevFetch = globalThis.fetch;
      const prevWrite = process.stdout.write.bind(process.stdout);
      globalThis.fetch = (async (_url: any, init: any) => {
        capturedPayloads.push(String(init?.body || ''));
        return new Response(JSON.stringify({ success: true, data: { status: 'MANUAL_LOGIN_REPORTED_UNVERIFIED' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;
      (process.stdout as any).write = (chunk: any) => {
        stdoutLines.push(String(chunk));
        return true;
      };
      try {
        const exit = await runCli([
          '--mode', 'report-manual-login',
          '--shop-id', 'tt_cli_01',
          '--api-base', 'https://omihub.test',
          '--base-dir', tmpBase,
          '--masked-identity', '0909128999',
          '--confirm-manual-login', 'true',
        ]);
        assert.equal(exit, 0);
        assert.equal(capturedPayloads.length, 1);
        assert.equal(capturedPayloads[0].includes('SELLER_CENTER_SESSION_VERIFIED'), false);
        const sent = JSON.parse(capturedPayloads[0]);
        assert.equal(sent.sellerVerificationProof.proofType, 'MANUAL_LOGIN_REPORTED_UNVERIFIED');
        assert.equal(sent.sellerVerificationProof.vendorAttestedByServer, undefined);
        const cliOut = JSON.parse(stdoutLines.join('').trim());
        assert.equal(cliOut.vendorAttestationAvailable, false);
        assert.equal(cliOut.sellerSessionVerified, false);
        assert.equal(cliOut.statusReported, 'MANUAL_LOGIN_REPORTED_UNVERIFIED');
      } finally {
        globalThis.fetch = prevFetch;
        (process.stdout as any).write = prevWrite;
      }
    } finally {
      if (prevSecret === undefined) delete process.env.TIKTOK_BRIDGE_SECRET;
      else process.env.TIKTOK_BRIDGE_SECRET = prevSecret;
      rmSync(tmpBase, { recursive: true, force: true });
    }

    // Refuse launching everyday Chrome User Data dir or phishing URL
    assert.throws(() =>
      launchIsolatedSellerCenterChrome({
        shopId: 'shop1',
        chromeExecutable: process.execPath,
        baseDir: 'C:\\Users\\Admin\\AppData\\Local\\Google\\Chrome\\User Data',
        spawner: () => ({ pid: 1, unref() {} }) as any,
      })
    );
    assert.throws(() =>
      launchIsolatedSellerCenterChrome({
        shopId: 'shop1',
        chromeExecutable: process.execPath,
        targetUrl: 'https://phishing.example.com',
        spawner: () => ({ pid: 1, unref() {} }) as any,
      })
    );

    let capturedArgs: string[] = [];
    const launchRes = launchIsolatedSellerCenterChrome({
      shopId: '74990123456',
      chromeExecutable: process.execPath,
      spawner: (_exe, args) => {
        capturedArgs = args;
        return { pid: 4242, unref() {} } as any;
      },
    });
    assert.equal(launchRes.launched, true);
    assert.equal(launchRes.pid, 4242);
    assert.equal(launchRes.manualLoginUrl, 'https://seller-vn.tiktok.com');
    assert.ok(capturedArgs.includes('https://seller-vn.tiktok.com'));
    assert.ok(capturedArgs.some((a) => a.startsWith('--user-data-dir=') && a.includes('74990123456')));
  });
});
