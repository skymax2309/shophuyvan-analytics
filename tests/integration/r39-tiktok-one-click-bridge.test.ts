import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { app } from '../../services/app/src/index.ts';
import { StaffAuthService } from '../../services/app/src/modules/auth/staff-auth.service.ts';
import { TikTokBridgeService } from '../../services/app/src/modules/channels/tiktok/tiktok-bridge.service.ts';
import {
  TIKTOK_SELLER_STOCK_SKU_LIST,
  buildSellerCenterEndpointAttestation,
  maskSellerCenterIdentity,
} from '../../services/app/src/modules/channels/tiktok/tiktok-seller-private-readmodel.ts';
import {
  buildObservedCatalogEnvelope,
  observeExistingSellerCenterTabOrders,
} from '../../services/app/src/modules/channels/tiktok/tiktok-seller-endpoint-reader.mjs';
import {
  PersistentProfileRegistry,
  createTikTokLocalLauncher,
  createDefaultChromeController,
  validateLauncherBindHost,
  isAllowedLauncherOrigin,
  isAllowedLoopbackHostHeader,
  selectReusableSellerTab,
  DEFAULT_ALLOWED_ORIGINS,
  RESERVED_OWNER_CHROME_PORT,
} from '../../services/app/src/modules/channels/tiktok/tiktok-local-launcher.mjs';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';

const MIGRATIONS_DIR = path.resolve(import.meta.dirname, '../../services/app/migrations');
const JWT_SECRET = 'r39-one-click-jwt-secret-32-chars!!';
const MASTER_KEY = 'r39-one-click-master-key-32-chars!';
const BRIDGE_SECRET = 'r39-one-click-bridge-secret-32-ch!';
const ALLOWED_ORIGIN = DEFAULT_ALLOWED_ORIGINS[0];

const SHOP_MAIN = '7494533412491856679';
const SHOP_SECOND = '7494533412491859999';

function buildDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    db.exec(readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8'));
  }
  return db;
}

function makeCountingD1(rawDb: DatabaseSync) {
  const base = createD1(rawDb);
  const stockWrites = { count: 0 };
  function inspectSql(sql: string) {
    const trimmed = sql.trim().toUpperCase();
    if (/^(INSERT|UPDATE|DELETE|REPLACE)\b/.test(trimmed)) {
      if (/\b(inventory_items|stock_movements|warehouse_stock|sku_inventory|stock_ledger)\b/i.test(sql)) {
        stockWrites.count++;
      }
    }
  }
  function wrap(stmt: any, sql: string) {
    return {
      sql,
      params: stmt.params,
      bind(...args: unknown[]) {
        return wrap(stmt.bind(...args), sql);
      },
      first: () => stmt.first(),
      all: () => stmt.all(),
      async run() {
        inspectSql(sql);
        return stmt.run();
      },
    };
  }
  return {
    stockWrites,
    db: {
      prepare(sql: string) {
        return wrap(base.prepare(sql), sql);
      },
      async batch(stmts: any[]) {
        for (const s of stmts) inspectSql(String(s.sql || ''));
        return base.batch(stmts);
      },
    } as any,
  };
}

function makeTempProfilesRoot(suffix: string): string {
  const dir = path.join(os.tmpdir(), `shv-r39-oneclick-${suffix}-${process.pid}-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

async function issueStaffJwt(role: 'ADMIN' | 'OPERATOR' | 'PACKER' = 'ADMIN', allowedShopIds: string[] = ['*']) {
  return new StaffAuthService(JWT_SECRET).issueJwt({
    id: `staff_${role.toLowerCase()}`,
    email: `${role.toLowerCase()}@shophuyvan.local`,
    fullName: `Staff ${role}`,
    role,
    allowedShopIds,
    status: 'ACTIVE',
    createdAt: Date.now(),
  });
}

function makeVerifiedOrder(orderId: string, createTs = 1764000000) {
  return {
    orderId,
    createTimeRaw: String(createTs),
    updateTimeRaw: String(createTs + 120),
    lineStatuses: [{ orderLineId: `${orderId}-L1`, mainOrderStatus: 103, mainSubOrderStatus: 0, skuDisplayStatus: 130 }],
    fulfillmentStatuses: [17000],
    packageStatuses: [17000],
    items: [
      {
        skuId: `SKU-${orderId}`,
        productId: `PROD-${orderId}`,
        sellerSku: 'SHV-ONECLICK-SKU',
        productName: 'Đèn bắt muỗi SHV OneClick',
        skuName: 'Trắng',
        quantity: 1,
        itemPriceValue: '299000',
        itemTotalValue: '299000',
        currency: 'VND',
      },
    ],
    trackingNumbers: [`TTVN-${orderId}`],
    deliveryPackages: [
      { fulfillUnitId: `FU-${orderId}`, trackingNumber: `TTVN-${orderId}`, shippingCarrier: 'J&T Express VN', packageSubStatus: 17000 },
    ],
    shippingCarrier: 'J&T Express VN',
    packageIds: [`PKG-${orderId}`],
    paymentMethodRaw: 'Thanh toán khi nhận hàng',
    paymentTimeRaw: '',
    statusComplete: true,
    warnings: [],
  };
}

function makeObserveReady(shopId: string, shopName: string, orderIds: string[]) {
  const identity = { sellerId: shopId, region: 'VN', shopName, isVisible: true };
  const orders = orderIds.map((id, i) => makeVerifiedOrder(id, 1764000000 + i * 60));
  const chunkPage = {
    source: 'TIKTOK_SELLER_CENTER_PRIVATE_ENDPOINT' as const,
    sellerId: shopId,
    endpoint: '/api/fulfillment/order/list' as const,
    region: 'VN',
    totalCount: orders.length,
    pageCount: orders.length,
    hasMore: false,
    nextCursorToken: null,
    orders,
  };
  const now = Date.now();
  return {
    outcome: 'SYNC_READY' as const,
    identity: { sellerId: shopId, shopName, region: 'VN' },
    shopIdMasked: maskSellerCenterIdentity(identity),
    pagesFetched: 1,
    sellerReportedTotalCount: orders.length,
    hasMore: false,
    ordersCount: orders.length,
    attestation: buildSellerCenterEndpointAttestation({
      identity,
      page: chunkPage,
      verifiedAtEpochMs: now,
      nonce: `attest_nonce_${Math.random().toString(16).slice(2)}_${Date.now()}`.slice(0, 32),
    }),
    syncBatches: [
      {
        attestation: buildSellerCenterEndpointAttestation({
          identity,
          page: chunkPage,
          verifiedAtEpochMs: now,
          nonce: `batch_nonce_${Math.random().toString(16).slice(2)}_${Date.now()}`.slice(0, 32),
        }),
        page: {
          source: 'TIKTOK_SELLER_CENTER_PRIVATE_ENDPOINT',
          sellerId: shopId,
          region: 'VN',
          totalCount: orders.length,
          pageCount: orders.length,
          hasMore: false,
          nextCursorToken: null,
          orders,
        },
      },
    ],
  };
}

async function waitForJobTerminal(launcherBase: string, shopId: string, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await fetch(`${launcherBase}/api/local/tiktok/state?shopId=${encodeURIComponent(shopId)}`, {
      headers: { Origin: ALLOWED_ORIGIN },
    });
    const json = (await res.json()) as any;
    const job = json?.data?.job;
    if (job && ['SYNC_READY', 'CONNECTED', 'CAPTCHA_REQUIRED', 'WRONG_SHOP', 'ERROR', 'CANCELLED'].includes(job.phase)) {
      return job;
    }
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error('Timed out waiting for local launcher job');
}

describe('R39 Slice A — TikTok One-Click Dedicated Chrome Profile & Local Launcher', () => {
  it('T1/T2: separates sessionVerified vs dataSynced and preserves CONNECTED_VERIFIED on connect() reopen', async () => {
    const rawDb = buildDb();
    const { db, stockWrites } = makeCountingD1(rawDb);
    const { bucket } = createR2();
    const bridge = new TikTokBridgeService();
    const now = Date.now();

    rawDb.exec(`
      INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, created_at, updated_at)
      VALUES ('row_t1', '${SHOP_MAIN}', 'tiktok', 'Huy Van Official', 'UNVERIFIED', ${now}, ${now});
    `);

    const env = {
      DB: db,
      BUCKET: bucket,
      OMIHUB_JWT_SECRET: JWT_SECRET,
      OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
      OMIHUB_ENFORCE_AUTH: 'true',
      TIKTOK_BRIDGE_SECRET: BRIDGE_SECRET,
      ENVIRONMENT: 'test',
    } as any;
    const adminToken = await issueStaffJwt('ADMIN');
    const callApi = (p: string, method = 'GET', body?: unknown, token = adminToken) =>
      app.fetch(
        new Request(`https://omihub.test${p}`, {
          method,
          headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        }),
        env
      );

    // 1. Initial connect -> WAITING_USER_LOGIN, sessionVerified=false, dataSynced=false
    const c1 = (await (await callApi('/api/v1/channels/tiktok/bridge/connect', 'POST', { shopId: SHOP_MAIN })).json()) as any;
    assert.equal(c1.data.status, 'WAITING_USER_LOGIN');
    assert.equal(c1.data.alreadyConnected, false);
    assert.equal(c1.data.sessionVerified, false);
    assert.equal(c1.data.dataSynced, false);

    // 2. Attest session only (0 orders) -> sessionVerified=true, dataSynced=false, providerConnectionState='VERIFIED'
    const readyZero = makeObserveReady(SHOP_MAIN, 'Huy Van Official', []);
    const attRes = (await (await callApi('/api/v1/channels/tiktok/bridge/attest-seller-center', 'POST', {
      shopId: SHOP_MAIN,
      attestation: readyZero.attestation,
      hostLabel: 'OWNER_LOCAL_CHROME_BRIDGE',
    })).json()) as any;
    assert.equal(attRes.data.providerConnectionState, 'VERIFIED');
    assert.equal(attRes.data.status.sessionVerified, true);
    assert.equal(attRes.data.status.dataSynced, false);
    assert.equal(attRes.data.status.hasSyncedData, false);

    // 3. Reopening connect() while CONNECTED_VERIFIED MUST NOT downgrade to WAITING_USER_LOGIN
    const cReopen = await bridge.connect(db, SHOP_MAIN, 'admin', now + 1000);
    assert.equal(cReopen.status, 'CONNECTED_VERIFIED');
    assert.equal(cReopen.alreadyConnected, true);
    assert.equal(cReopen.sessionVerified, true);
    assert.equal(cReopen.dataSynced, false);

    // 4. Sync real order -> sessionVerified=true, dataSynced=true, providerConnectionState='CONNECTED'
    const readyOne = makeObserveReady(SHOP_MAIN, 'Huy Van Official', ['TT-ONECLICK-T1-001']);
    const syncRes = (await (await callApi('/api/v1/channels/tiktok/bridge/sync-seller-center-orders', 'POST', {
      shopId: SHOP_MAIN,
      hostLabel: 'OWNER_LOCAL_CHROME_BRIDGE',
      attestation: readyOne.syncBatches[0].attestation,
      page: readyOne.syncBatches[0].page,
    })).json()) as any;
    assert.equal(syncRes.data.d1Ingested, 1);
    assert.equal(syncRes.data.providerConnectionState, 'CONNECTED');
    assert.equal(syncRes.data.status.sessionVerified, true);
    assert.equal(syncRes.data.status.dataSynced, true);
    assert.equal(syncRes.data.status.hasSyncedData, true);

    // Reopen again after full sync -> stays CONNECTED_VERIFIED + dataSynced=true
    const cReopenSynced = (await (await callApi('/api/v1/channels/tiktok/bridge/connect', 'POST', { shopId: SHOP_MAIN })).json()) as any;
    assert.equal(cReopenSynced.data.status, 'CONNECTED_VERIFIED');
    assert.equal(cReopenSynced.data.alreadyConnected, true);
    assert.equal(cReopenSynced.data.sessionVerified, true);
    assert.equal(cReopenSynced.data.dataSynced, true);
    assert.equal(stockWrites.count, 0, 'Bridge connect/attest/sync must make 0 stock/inventory writes');
  });

  it('T3: /record-sync-error and /report-session-blocked preserve lastSuccessAt, lastSyncOrdersCount, and existing orders', async () => {
    const rawDb = buildDb();
    const { db, stockWrites } = makeCountingD1(rawDb);
    const { bucket } = createR2();
    const now = Date.now();
    rawDb.exec(`
      INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, created_at, updated_at)
      VALUES ('row_t3', '${SHOP_MAIN}', 'tiktok', 'Huy Van Official', 'ACTIVE', ${now}, ${now});
    `);
    const env = {
      DB: db,
      BUCKET: bucket,
      OMIHUB_JWT_SECRET: JWT_SECRET,
      OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
      OMIHUB_ENFORCE_AUTH: 'true',
      TIKTOK_BRIDGE_SECRET: BRIDGE_SECRET,
      ENVIRONMENT: 'test',
    } as any;
    const adminToken = await issueStaffJwt('ADMIN');
    const packerToken = await issueStaffJwt('PACKER');
    const callApi = (p: string, method = 'POST', body?: unknown, token?: string) =>
      app.fetch(
        new Request(`https://omihub.test${p}`, {
          method,
          headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        }),
        env
      );

    // RBAC & security checks on /record-sync-error
    assert.equal((await callApi('/api/v1/channels/tiktok/bridge/record-sync-error', 'POST', { shopId: SHOP_MAIN, errorCode: 'SYNC_ERROR' })).status, 401);
    assert.equal((await callApi('/api/v1/channels/tiktok/bridge/record-sync-error', 'POST', { shopId: SHOP_MAIN, errorCode: 'SYNC_ERROR' }, packerToken)).status, 403);
    assert.equal((await callApi('/api/v1/channels/tiktok/bridge/record-sync-error', 'POST', { shopId: SHOP_MAIN, errorCode: 'SYNC_ERROR', cookie: 'secret' }, adminToken)).status, 400);

    // Seed verified + synced baseline
    const ready = makeObserveReady(SHOP_MAIN, 'Huy Van Official', ['TT-PRESERVE-001', 'TT-PRESERVE-002']);
    await callApi('/api/v1/channels/tiktok/bridge/attest-seller-center', 'POST', { shopId: SHOP_MAIN, attestation: ready.attestation }, adminToken);
    const sRes = await callApi('/api/v1/channels/tiktok/bridge/sync-seller-center-orders', 'POST', {
      shopId: SHOP_MAIN,
      attestation: ready.syncBatches[0].attestation,
      page: ready.syncBatches[0].page,
    }, adminToken);
    const syncedJson = (await sRes.json()) as any;
    const baselineSuccessAt = syncedJson.data.status.lastSuccessAt;
    assert.ok(baselineSuccessAt > 0);
    assert.equal(syncedJson.data.status.lastSyncOrdersCount, 2);

    // Wrong-shop error MUST preserve lastSuccessAt & lastSyncOrdersCount & orders
    const wrongRes = await callApi('/api/v1/channels/tiktok/bridge/record-sync-error', 'POST', {
      shopId: SHOP_MAIN,
      errorCode: 'SHOP_IDENTITY_MISMATCH',
      errorMessage: 'Observed wrong account owner@hidden.vn on Seller Center',
    }, adminToken);
    assert.equal(wrongRes.status, 200);
    const wrongJson = (await wrongRes.json()) as any;
    assert.equal(wrongJson.data.status.effectiveStatus, 'REAUTH_REQUIRED');
    assert.equal(wrongJson.data.status.sessionVerified, false);
    assert.equal(wrongJson.data.status.dataSynced, false);
    assert.equal(wrongJson.data.status.hasSyncedData, true);
    assert.equal(wrongJson.data.status.lastSuccessAt, baselineSuccessAt);
    assert.equal(wrongJson.data.status.lastSyncOrdersCount, 2);
    assert.ok(wrongJson.data.status.lastError.includes('SHOP_IDENTITY_MISMATCH'));
    assert.equal(wrongJson.data.status.lastError.includes('owner@hidden.vn'), false, 'Unmasked email must be redacted');

    const ordersLeft = (rawDb.prepare('SELECT COUNT(*) AS c FROM orders WHERE shop_id = ?').get(SHOP_MAIN) as any).c;
    assert.equal(ordersLeft, 2);
    assert.equal(stockWrites.count, 0);
  });

  it('T4/T5/T6/T7: persistent profile registry, single-flight zero-duplicate tabs, bounded wait->sync E2E, wrong-shop/CAPTCHA guards, and strict CORS/Origin', async () => {
    const profilesRoot = makeTempProfilesRoot('registry');
    const registry = new PersistentProfileRegistry(profilesRoot);
    try {
      // Security: non-loopback host rejected; Google User Data rejected
      assert.throws(() => validateLauncherBindHost('0.0.0.0'), /LAUNCHER_LOOPBACK_ONLY/);
      assert.throws(() => new PersistentProfileRegistry('C:\\Users\\Admin\\AppData\\Local\\Google\\Chrome\\User Data'), /CHROME_USER_DATA_FORBIDDEN/);
      assert.equal(isAllowedLauncherOrigin(ALLOWED_ORIGIN), true);
      assert.equal(isAllowedLauncherOrigin('http://127.0.0.1:4173'), true);
      assert.equal(isAllowedLauncherOrigin('https://evil.attacker.example'), false);

      // Registry persistence & multi-shop port allocation (never 19422)
      const e1 = registry.ensureEntry(SHOP_MAIN);
      const e2 = registry.ensureEntry(SHOP_SECOND);
      assert.ok(e1.cdpPort >= 19521 && e1.cdpPort !== RESERVED_OWNER_CHROME_PORT);
      assert.notEqual(e1.cdpPort, e2.cdpPort);
      assert.notEqual(e1.profileDir, e2.profileDir);

      // New instance after simulated process restart MUST reuse exact same port & profileDir
      const restartedRegistry = new PersistentProfileRegistry(profilesRoot);
      const e1Again = restartedRegistry.ensureEntry(SHOP_MAIN);
      assert.equal(e1Again.cdpPort, e1.cdpPort);
      assert.equal(e1Again.profileDir, e1.profileDir);
      assert.equal(e1Again.profileKey, e1.profileKey);
      const diskText = readFileSync(registry.registryPath, 'utf8');
      assert.equal(/cookie|password|token|authorization/i.test(diskText), false, 'Registry file must contain 0 secrets');

      // Reusable tab selection prefers Seller Center tab cleanly without spawning duplicates
      const picked = selectReusableSellerTab([
        { id: 't_blank', type: 'page', url: 'about:blank' },
        { id: 't_seller', type: 'page', url: 'https://seller-vn.tiktok.com/order?tab=all' },
      ]);
      assert.equal(picked?.id, 't_seller');

      // Setup Core D1 + local launcher with deterministic fake Chrome controller & Seller observer
      const rawDb = buildDb();
      const { db, stockWrites } = makeCountingD1(rawDb);
      const { bucket } = createR2();
      const now = Date.now();
      rawDb.exec(`
        INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, created_at, updated_at)
        VALUES
          ('row_s1', '${SHOP_MAIN}', 'tiktok', 'Huy Van Shop 1', 'UNVERIFIED', ${now}, ${now}),
          ('row_s2', '${SHOP_SECOND}', 'tiktok', 'Huy Van Shop 2', 'UNVERIFIED', ${now}, ${now});
      `);
      const env = {
        DB: db,
        BUCKET: bucket,
        OMIHUB_JWT_SECRET: JWT_SECRET,
        OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
        OMIHUB_ENFORCE_AUTH: 'true',
        TIKTOK_BRIDGE_SECRET: BRIDGE_SECRET,
        ENVIRONMENT: 'test',
      } as any;
      const adminToken = await issueStaffJwt('ADMIN');
      const callCore = (p: string, method = 'GET', body?: unknown) =>
        app.fetch(
          new Request(`https://omihub.test${p}`, {
            method,
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
            ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          }),
          env
        );

      let profileLaunchCount = 0;
      let focusCount = 0;
      let tabCountByShop: Record<string, number> = {};
      let mode: 'WAIT_THEN_LOGIN' | 'READY' | 'WRONG_SHOP' | 'CAPTCHA' = 'WAIT_THEN_LOGIN';
      let probeCalls = 0;
      const observeReady = makeObserveReady(SHOP_MAIN, 'Huy Van Shop 1', ['TT-E2E-1C-01']);

      const launcher = createTikTokLocalLauncher({
        port: 0,
        profilesRoot,
        noDefaultDpapi: true,
        backoffScheduleMs: [15, 20, 25],
        maxAttempts: 20,
        sleepFn: (ms) => new Promise((r) => setTimeout(r, ms)),
        chromeController: {
          async ensureShopChromeTab(entry) {
            profileLaunchCount++;
            tabCountByShop[entry.shopId] = 1;
            return {
              cdpUrl: `http://127.0.0.1:${entry.cdpPort}`,
              targetId: `tab_${entry.shopId}`,
              currentUrl: 'https://seller-vn.tiktok.com/order',
              launched: profileLaunchCount === 1,
              reusedExistingTab: profileLaunchCount > 1,
              tabCount: tabCountByShop[entry.shopId],
            };
          },
          async focusShopTab() {
            focusCount++;
            return true;
          },
        },
        async probeTabState() {
          probeCalls++;
          if (mode === 'CAPTCHA') return { state: 'CAPTCHA_REQUIRED', currentUrl: 'https://seller-vn.tiktok.com/verifycenter' };
          if (probeCalls >= 2) return { state: 'SELLER_WORKSPACE', currentUrl: 'https://seller-vn.tiktok.com/homepage' };
          return { state: 'LOGIN_REDIRECT', currentUrl: 'https://seller-vn.tiktok.com/account/login' };
        },
        async observeTabOrders({ expectedShopId }) {
          if (mode === 'WRONG_SHOP') {
            return {
              outcome: 'SHOP_IDENTITY_MISMATCH',
              expectedShopId,
              observedShopIdMasked: 'Other Shop (999***0001)',
            };
          }
          if (mode === 'CAPTCHA') {
            return { outcome: 'CAPTCHA_REQUIRED', currentUrl: 'https://seller-vn.tiktok.com/verifycenter' };
          }
          if (mode === 'WAIT_THEN_LOGIN' && probeCalls < 2) {
            return { outcome: 'LOGIN_REDIRECT', currentUrl: 'https://seller-vn.tiktok.com/account/login' };
          }
          return makeObserveReady(expectedShopId, 'Huy Van Shop 1', ['TT-E2E-1C-01']);
        },
      });

      const { port: launcherPort } = await launcher.listen();
      const base = `http://127.0.0.1:${launcherPort}`;
      try {
        // Security T7: rejects missing Origin on POST, disallowed Origin, Authorization header, secret body keys, profile override
        const noOriginPost = await fetch(`${base}/api/local/tiktok/one-click`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ shopId: SHOP_MAIN }),
        });
        assert.equal(noOriginPost.status, 403);

        const badOriginOpts = await fetch(`${base}/api/local/tiktok/one-click`, {
          method: 'OPTIONS',
          headers: { Origin: 'https://phishing.example.com' },
        });
        assert.equal(badOriginOpts.status, 403);

        const pnaOpts = await fetch(`${base}/api/local/tiktok/one-click`, {
          method: 'OPTIONS',
          headers: { Origin: ALLOWED_ORIGIN },
        });
        assert.equal(pnaOpts.status, 204);
        assert.equal(pnaOpts.headers.get('access-control-allow-private-network'), 'true');
        assert.equal(pnaOpts.headers.get('access-control-allow-origin'), ALLOWED_ORIGIN);

        const authHeaderReject = await fetch(`${base}/api/local/tiktok/one-click`, {
          method: 'POST',
          headers: { Origin: ALLOWED_ORIGIN, 'Content-Type': 'application/json', Authorization: 'Bearer should-reject' },
          body: JSON.stringify({ shopId: SHOP_MAIN }),
        });
        assert.equal(authHeaderReject.status, 400);

        const secretBodyReject = await fetch(`${base}/api/local/tiktok/one-click`, {
          method: 'POST',
          headers: { Origin: ALLOWED_ORIGIN, 'Content-Type': 'application/json' },
          body: JSON.stringify({ shopId: SHOP_MAIN, cookie: 'session=abc' }),
        });
        assert.equal(secretBodyReject.status, 400);

        const cdpCamelSecretReject = await fetch(`${base}/api/local/tiktok/one-click`, {
          method: 'POST',
          headers: { Origin: ALLOWED_ORIGIN, 'Content-Type': 'application/json' },
          body: JSON.stringify({ shopId: SHOP_MAIN, cdpUrl: 'http://127.0.0.1:19422' }),
        });
        assert.equal(cdpCamelSecretReject.status, 400);

        const workerCdpCamelReject = await callCore('/api/v1/channels/tiktok/bridge/record-sync-error', 'POST', {
          shopId: SHOP_MAIN,
          errorCode: 'SYNC_ERROR',
          cdpUrl: 'http://127.0.0.1:19422',
        });
        assert.equal(workerCdpCamelReject.status, 400);

        assert.equal(isAllowedLoopbackHostHeader(`127.0.0.1:${launcherPort}`), true);
        assert.equal(isAllowedLoopbackHostHeader('localhost:19510'), true);
        assert.equal(isAllowedLoopbackHostHeader('evil.attacker.example'), false);
        const badHostRes = await new Promise<{ status: number; body: any }>((resolve, reject) => {
          const req = http.request(
            {
              hostname: '127.0.0.1',
              port: launcherPort,
              path: '/health',
              method: 'GET',
              headers: { Host: 'evil.attacker.example' },
            },
            (res) => {
              const chunks: Buffer[] = [];
              res.on('data', (c) => chunks.push(c));
              res.on('end', () => {
                resolve({
                  status: res.statusCode || 0,
                  body: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'),
                });
              });
            }
          );
          req.on('error', reject);
          req.end();
        });
        assert.equal(badHostRes.status, 403);
        assert.equal(badHostRes.body?.error?.code, 'HOST_NOT_ALLOWED');

        const overrideReject = await fetch(`${base}/api/local/tiktok/one-click`, {
          method: 'POST',
          headers: { Origin: ALLOWED_ORIGIN, 'Content-Type': 'application/json' },
          body: JSON.stringify({ shopId: SHOP_MAIN, profileDir: 'C:\\Users\\Admin\\AppData\\Local\\Google\\Chrome\\User Data' }),
        });
        assert.equal(overrideReject.status, 400);

        // T5/T6a: One-click manual-login-needed -> duplicate click deduplicated -> finishes login -> SYNC_READY -> Core D1 commit
        const start1 = await (await fetch(`${base}/api/local/tiktok/one-click`, {
          method: 'POST',
          headers: { Origin: ALLOWED_ORIGIN, 'Content-Type': 'application/json' },
          body: JSON.stringify({ shopId: SHOP_MAIN }),
        })).json() as any;
        assert.equal(start1.data.deduplicated, false);
        assert.equal(start1.data.cdpPort, e1.cdpPort);

        // Duplicate click while in flight MUST deduplicate without spawning extra profile/tab
        const dup = await (await fetch(`${base}/api/local/tiktok/one-click`, {
          method: 'POST',
          headers: { Origin: ALLOWED_ORIGIN, 'Content-Type': 'application/json' },
          body: JSON.stringify({ shopId: SHOP_MAIN }),
        })).json() as any;
        assert.equal(dup.data.deduplicated, true);
        assert.equal(dup.data.jobId, start1.data.jobId);
        assert.ok(focusCount >= 1);

        const readyJob = await waitForJobTerminal(base, SHOP_MAIN);
        assert.equal(readyJob.phase, 'SYNC_READY');
        assert.equal(readyJob.tabCount, 1);
        assert.equal(readyJob.cdpPort, e1.cdpPort);
        assert.ok(readyJob.commitPayload.attestation);
        assert.equal(readyJob.commitPayload.syncBatches.length, 1);

        // P1-1: Duplicate /one-click while job is in SYNC_READY (awaiting D1 commit & /ack) MUST deduplicate
        // with identical jobId without overwriting jobsByShopId or spawning another job
        const focusBeforeSyncReadyDup = focusCount;
        const syncReadyDup = await (await fetch(`${base}/api/local/tiktok/one-click`, {
          method: 'POST',
          headers: { Origin: ALLOWED_ORIGIN, 'Content-Type': 'application/json' },
          body: JSON.stringify({ shopId: SHOP_MAIN }),
        })).json() as any;
        assert.equal(syncReadyDup.data.deduplicated, true);
        assert.equal(syncReadyDup.data.jobId, readyJob.jobId);
        assert.equal(syncReadyDup.data.phase, 'SYNC_READY');
        assert.ok(focusCount > focusBeforeSyncReadyDup);

        // Commit to Core + ack clears transient commitPayload from RAM and MUST return 200 (not 409 JOB_ID_MISMATCH)
        const aRes = await callCore('/api/v1/channels/tiktok/bridge/attest-seller-center', 'POST', {
          shopId: SHOP_MAIN,
          attestation: readyJob.commitPayload.attestation,
          hostLabel: readyJob.commitPayload.hostLabel,
          recoverBlockedSession: true,
        });
        assert.equal(aRes.status, 200);
        const oRes = (await (await callCore('/api/v1/channels/tiktok/bridge/sync-seller-center-orders', 'POST', {
          shopId: SHOP_MAIN,
          hostLabel: readyJob.commitPayload.hostLabel,
          attestation: readyJob.commitPayload.syncBatches[0].attestation,
          page: readyJob.commitPayload.syncBatches[0].page,
        })).json()) as any;
        assert.equal(oRes.data.d1Ingested, 1);
        assert.equal(oRes.data.providerConnectionState, 'CONNECTED');

        const ackHttp = await fetch(`${base}/api/local/tiktok/ack`, {
          method: 'POST',
          headers: { Origin: ALLOWED_ORIGIN, 'Content-Type': 'application/json' },
          body: JSON.stringify({ shopId: SHOP_MAIN, jobId: readyJob.jobId, committed: true }),
        });
        assert.equal(ackHttp.status, 200);
        const ackRes = (await ackHttp.json()) as any;
        assert.equal(ackRes.data.phase, 'CONNECTED');
        assert.equal(ackRes.data.commitPayload, undefined);

        // T6b: Reopen / repeat click when already logged in -> same profile & 1 tab, repeat sync is 100% idempotent
        mode = 'READY';
        const repeatStart = await (await fetch(`${base}/api/local/tiktok/one-click`, {
          method: 'POST',
          headers: { Origin: ALLOWED_ORIGIN, 'Content-Type': 'application/json' },
          body: JSON.stringify({ shopId: SHOP_MAIN }),
        })).json() as any;
        assert.equal(repeatStart.data.cdpPort, e1.cdpPort);
        assert.equal(repeatStart.data.reusedExistingProfile, true);
        const repeatReady = await waitForJobTerminal(base, SHOP_MAIN);
        assert.equal(repeatReady.phase, 'SYNC_READY');
        assert.equal(repeatReady.tabCount, 1);

        const repeatSync = (await (await callCore('/api/v1/channels/tiktok/bridge/sync-seller-center-orders', 'POST', {
          shopId: SHOP_MAIN,
          attestation: repeatReady.commitPayload.syncBatches[0].attestation,
          page: repeatReady.commitPayload.syncBatches[0].page,
        })).json()) as any;
        assert.equal(repeatSync.data.d1Ingested, 0);
        assert.equal(repeatSync.data.d1Duplicate, 1);
        await fetch(`${base}/api/local/tiktok/ack`, {
          method: 'POST',
          headers: { Origin: ALLOWED_ORIGIN, 'Content-Type': 'application/json' },
          body: JSON.stringify({ shopId: SHOP_MAIN, jobId: repeatReady.jobId, committed: true }),
        });

        // T6c: reauth reuses EXACT same profile & port
        const reauthRes = await (await fetch(`${base}/api/local/tiktok/reauth`, {
          method: 'POST',
          headers: { Origin: ALLOWED_ORIGIN, 'Content-Type': 'application/json' },
          body: JSON.stringify({ shopId: SHOP_MAIN }),
        })).json() as any;
        assert.equal(reauthRes.data.cdpPort, e1.cdpPort);
        assert.equal(reauthRes.data.profileDir, e1.profileDir);
        const reauthJob = await waitForJobTerminal(base, SHOP_MAIN);
        await fetch(`${base}/api/local/tiktok/ack`, {
          method: 'POST',
          headers: { Origin: ALLOWED_ORIGIN, 'Content-Type': 'application/json' },
          body: JSON.stringify({ shopId: SHOP_MAIN, jobId: reauthJob.jobId, committed: true }),
        });

        // T6d: Wrong shop -> WRONG_SHOP immediate stop with zero attested orders
        mode = 'WRONG_SHOP';
        await fetch(`${base}/api/local/tiktok/one-click`, {
          method: 'POST',
          headers: { Origin: ALLOWED_ORIGIN, 'Content-Type': 'application/json' },
          body: JSON.stringify({ shopId: SHOP_MAIN }),
        });
        const wrongJob = await waitForJobTerminal(base, SHOP_MAIN);
        assert.equal(wrongJob.phase, 'WRONG_SHOP');
        assert.equal(wrongJob.errorCode, 'SHOP_IDENTITY_MISMATCH');
        assert.equal(wrongJob.commitPayload, undefined);

        // T6e: CAPTCHA -> immediate stop
        mode = 'CAPTCHA';
        await fetch(`${base}/api/local/tiktok/one-click`, {
          method: 'POST',
          headers: { Origin: ALLOWED_ORIGIN, 'Content-Type': 'application/json' },
          body: JSON.stringify({ shopId: SHOP_SECOND }),
        });
        const capJob = await waitForJobTerminal(base, SHOP_SECOND);
        assert.equal(capJob.phase, 'CAPTCHA_REQUIRED');
        assert.equal(capJob.blockedReason, 'CAPTCHA_REQUIRED');

        assert.equal(observeReady.ordersCount, 1);
        assert.equal(stockWrites.count, 0, 'Zero stock mutations across entire TikTok one-click lifecycle');
      } finally {
        await launcher.close();
      }
    } finally {
      if (existsSync(profilesRoot)) {
        rmSync(profilesRoot, { recursive: true, force: true });
      }
    }
  });

  it('T8: createDefaultChromeController reuses live CDP /json/list Seller tab; TTL expiry & unobserved-endpoint login fallback recover cleanly', async () => {
    const profilesRoot = makeTempProfilesRoot('cdp-ttl');
    let cdpMockServer: http.Server | null = null;
    try {
      // P2-1: Exercise createDefaultChromeController against real loopback /json/list endpoint
      cdpMockServer = http.createServer((req, res) => {
        if (req.url === '/json/list') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify([
            { id: 'tab_blank', type: 'page', url: 'about:blank' },
            { id: 'tab_seller_order', type: 'page', url: 'https://seller-vn.tiktok.com/order?tab=all' },
          ]));
        }
        res.writeHead(404);
        res.end();
      });
      await new Promise<void>((r) => cdpMockServer!.listen(0, '127.0.0.1', () => r()));
      const cdpPort = (cdpMockServer.address() as any).port;

      const defaultCtrl = createDefaultChromeController({
        chromeExecutable: 'Z:\\nonexistent-must-not-spawn\\chrome.exe',
      });
      const tabSession = await defaultCtrl.ensureShopChromeTab({
        shopId: SHOP_MAIN,
        profileKey: `tiktok-shop-${SHOP_MAIN}`,
        profileDir: profilesRoot,
        cdpPort,
      });
      assert.equal(tabSession.launched, false);
      assert.equal(tabSession.reusedExistingTab, true);
      assert.equal(tabSession.targetId, 'tab_seller_order');
      assert.equal(tabSession.tabCount, 2);

      // P2-2 & P2-3: commitPayload TTL expiry clears stale un-acked SYNC_READY; SELLER_ORDER_ENDPOINT_NOT_OBSERVED falls back to WAITING_USER_LOGIN
      let throwUnobserved = true;
      let pollSeq = 0;
      const ttlLauncher = createTikTokLocalLauncher({
        port: 0,
        profilesRoot,
        noDefaultDpapi: true,
        backoffScheduleMs: [15, 20],
        maxAttempts: 10,
        commitPayloadTtlMs: 1500,
        chromeController: {
          async ensureShopChromeTab(entry: any) {
            return {
              cdpUrl: `http://127.0.0.1:${entry.cdpPort}`,
              targetId: `tab_${entry.shopId}`,
              currentUrl: 'https://seller-vn.tiktok.com/order',
              launched: false,
              reusedExistingTab: true,
              tabCount: 1,
            };
          },
          async focusShopTab() {
            return true;
          },
        },
        async probeTabState() {
          pollSeq++;
          if (pollSeq >= 2) {
            throwUnobserved = false;
            return { state: 'SELLER_WORKSPACE', currentUrl: 'https://seller-vn.tiktok.com/order' };
          }
          return { state: 'OTHER', currentUrl: 'https://sso.tiktok.com/unrecognized-gate' };
        },
        async observeTabOrders({ expectedShopId }: any) {
          if (throwUnobserved) {
            throw new Error('SELLER_ORDER_ENDPOINT_NOT_OBSERVED');
          }
          return makeObserveReady(expectedShopId, 'Huy Van Shop 1', ['TT-TTL-RECOVER-01']);
        },
      });
      const { port: ttlPort } = await ttlLauncher.listen();
      const ttlBase = `http://127.0.0.1:${ttlPort}`;
      try {
        await fetch(`${ttlBase}/api/local/tiktok/one-click`, {
          method: 'POST',
          headers: { Origin: ALLOWED_ORIGIN, 'Content-Type': 'application/json' },
          body: JSON.stringify({ shopId: SHOP_MAIN }),
        });
        const readyJob = await waitForJobTerminal(ttlBase, SHOP_MAIN);
        assert.equal(readyJob.phase, 'SYNC_READY');
        assert.ok(readyJob.commitPayload);

        // Wait past commitPayloadTtlMs -> GET /state clears un-acked payload cleanly and /one-click can start fresh
        await new Promise((r) => setTimeout(r, 1550));
        const expiredState = await (await fetch(`${ttlBase}/api/local/tiktok/state?shopId=${SHOP_MAIN}`, {
          headers: { Origin: ALLOWED_ORIGIN },
        })).json() as any;
        assert.equal(expiredState.data.job.phase, 'ERROR');
        assert.equal(expiredState.data.job.errorCode, 'COMMIT_ACK_EXPIRED');
        assert.equal(expiredState.data.job.commitPayload, undefined);

        const restartAfterExpiry = await (await fetch(`${ttlBase}/api/local/tiktok/one-click`, {
          method: 'POST',
          headers: { Origin: ALLOWED_ORIGIN, 'Content-Type': 'application/json' },
          body: JSON.stringify({ shopId: SHOP_MAIN }),
        })).json() as any;
        assert.equal(restartAfterExpiry.data.deduplicated, false);
        assert.notEqual(restartAfterExpiry.data.jobId, readyJob.jobId);
        const freshReady = await waitForJobTerminal(ttlBase, SHOP_MAIN);
        assert.equal(freshReady.phase, 'SYNC_READY');
      } finally {
        await ttlLauncher.close();
      }
    } finally {
      if (cdpMockServer) {
        await new Promise<void>((r) => cdpMockServer!.close(() => r()));
      }
      if (existsSync(profilesRoot)) {
        rmSync(profilesRoot, { recursive: true, force: true });
      }
    }
  });

  it('T9: focusTab un-minimizes via CDP Browser.getWindowForTarget/setWindowBounds with graceful fallback, and win32 launch shim failure surfaces CHROME_LAUNCH_SHIM_FAILED', async () => {
    const profilesRoot = makeTempProfilesRoot('focus-shim');
    const cdpCalls: Array<{ method: string; params: any }> = [];
    const wsSockets = new Set<any>();
    let failGetWindow = false;
    let cdpWsServer: http.Server | null = null;

    function parseWsFrames(buf: Buffer) {
      const messages: string[] = [];
      let offset = 0;
      while (buf.length - offset >= 2) {
        const b0 = buf[offset];
        const b1 = buf[offset + 1];
        const opcode = b0 & 0x0f;
        const masked = (b1 & 0x80) !== 0;
        let len = b1 & 0x7f;
        let pos = offset + 2;
        if (len === 126) {
          if (buf.length - pos < 2) break;
          len = buf.readUInt16BE(pos);
          pos += 2;
        } else if (len === 127) {
          if (buf.length - pos < 8) break;
          len = Number(buf.readBigUInt64BE(pos));
          pos += 8;
        }
        const maskLen = masked ? 4 : 0;
        if (buf.length - pos < maskLen + len) break;
        const payload = Buffer.from(buf.subarray(pos + maskLen, pos + maskLen + len));
        if (masked) {
          const mask = buf.subarray(pos, pos + 4);
          for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
        }
        offset = pos + maskLen + len;
        if (opcode === 0x8) break;
        if (opcode === 0x1) messages.push(payload.toString('utf8'));
      }
      return { messages, rest: buf.subarray(offset) };
    }

    function encodeWsTextFrame(text: string): Buffer {
      const payload = Buffer.from(text, 'utf8');
      if (payload.length < 126) {
        return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
      }
      const header = Buffer.alloc(4);
      header[0] = 0x81;
      header[1] = 126;
      header.writeUInt16BE(payload.length, 2);
      return Buffer.concat([header, payload]);
    }

    try {
      cdpWsServer = http.createServer((req, res) => {
        if (req.url === '/json/version') {
          const addr = cdpWsServer!.address() as any;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ webSocketDebuggerUrl: `ws://127.0.0.1:${addr.port}/devtools/browser/mock` }));
        }
        res.writeHead(404);
        res.end();
      });

      cdpWsServer.on('upgrade', (req, socket) => {
        wsSockets.add(socket);
        socket.on('close', () => wsSockets.delete(socket));
        const key = String(req.headers['sec-websocket-key'] || '');
        const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
        socket.write(
          [
            'HTTP/1.1 101 Switching Protocols',
            'Upgrade: websocket',
            'Connection: Upgrade',
            `Sec-WebSocket-Accept: ${accept}`,
            '',
            '',
          ].join('\r\n')
        );
        let pending = Buffer.alloc(0);
        socket.on('data', (chunk: Buffer) => {
          pending = Buffer.concat([pending, chunk]);
          const parsed = parseWsFrames(pending);
          pending = parsed.rest;
          for (const raw of parsed.messages) {
            const reqMsg = JSON.parse(raw);
            cdpCalls.push({ method: reqMsg.method, params: reqMsg.params });
            if (reqMsg.method === 'Browser.getWindowForTarget') {
              const reply = failGetWindow
                ? { id: reqMsg.id, error: { code: -32601, message: 'Method not found' } }
                : { id: reqMsg.id, result: { windowId: 77, bounds: { windowState: 'minimized' } } };
              socket.write(encodeWsTextFrame(JSON.stringify(reply)));
            } else {
              socket.write(encodeWsTextFrame(JSON.stringify({ id: reqMsg.id, result: {} })));
            }
          }
        });
      });

      await new Promise<void>((r) => cdpWsServer!.listen(0, '127.0.0.1', () => r()));
      const wsPort = (cdpWsServer.address() as any).port;
      const ctrl = createDefaultChromeController({
        chromeExecutable: 'Z:\\nonexistent-must-not-spawn\\chrome.exe',
      });

      // Case A: minimized window -> activateTarget -> getWindowForTarget -> setWindowBounds(normal) -> activateTarget
      const okMin = await ctrl.focusShopTab({ cdpPort: wsPort }, 'tab_min');
      assert.equal(okMin, true);
      assert.deepEqual(
        cdpCalls.map((c) => c.method),
        ['Target.activateTarget', 'Browser.getWindowForTarget', 'Browser.setWindowBounds', 'Target.activateTarget']
      );
      assert.deepEqual(cdpCalls[2].params, { windowId: 77, bounds: { windowState: 'normal' } });

      // Case B: Browser.getWindowForTarget unsupported error -> graceful fallback still returns true without setWindowBounds
      cdpCalls.length = 0;
      failGetWindow = true;
      const okFallback = await ctrl.focusShopTab({ cdpPort: wsPort }, 'tab_old');
      assert.equal(okFallback, true);
      assert.deepEqual(
        cdpCalls.map((c) => c.method),
        ['Target.activateTarget', 'Browser.getWindowForTarget']
      );

      // Case C (win32): invalid PE file triggers Start-Process shim failure -> CHROME_LAUNCH_SHIM_FAILED -> job ERROR
      if (process.platform === 'win32') {
        mkdirSync(profilesRoot, { recursive: true });
        const fakeExe = path.join(profilesRoot, 'fake-chrome-invalid.exe');
        writeFileSync(fakeExe, 'NOT_A_VALID_PE', 'utf8');

        const portProbe = http.createServer();
        await new Promise<void>((r) => portProbe.listen(0, '127.0.0.1', () => r()));
        const offlinePort = (portProbe.address() as any).port;
        await new Promise<void>((r) => portProbe.close(() => r()));

        const failCtrl = createDefaultChromeController({
          chromeExecutable: fakeExe,
          chromeStartTimeoutMs: 500,
        });

        await assert.rejects(
          () => failCtrl.ensureShopChromeTab({
            shopId: SHOP_MAIN,
            profileKey: `tiktok-shop-${SHOP_MAIN}`,
            profileDir: profilesRoot,
            cdpPort: offlinePort,
          }),
          (err: any) =>
            err?.code === 'CHROME_LAUNCH_SHIM_FAILED' &&
            /^CHROME_LAUNCH_SHIM_FAILED:\s+\S/.test(String(err?.message || ''))
        );

        const failLauncher = createTikTokLocalLauncher({
          port: 0,
          profilesRoot,
          noDefaultDpapi: true,
          backoffScheduleMs: [15],
          chromeController: {
            ensureShopChromeTab(entry: any) {
              return failCtrl.ensureShopChromeTab({ ...entry, cdpPort: offlinePort });
            },
            focusShopTab(entry: any, targetId: string) {
              return failCtrl.focusShopTab(entry, targetId);
            },
          },
        });
        const { port: failPort } = await failLauncher.listen();
        const failBase = `http://127.0.0.1:${failPort}`;
        try {
          const postRes = await fetch(`${failBase}/api/local/tiktok/one-click`, {
            method: 'POST',
            headers: { Origin: ALLOWED_ORIGIN, 'Content-Type': 'application/json' },
            body: JSON.stringify({ shopId: SHOP_MAIN }),
          });
          assert.equal(postRes.status, 200);
          const termJob = await waitForJobTerminal(failBase, SHOP_MAIN, 12000);
          assert.equal(termJob.phase, 'ERROR');
          assert.equal(termJob.errorCode, 'CHROME_LAUNCH_SHIM_FAILED');
          assert.ok(String(termJob.errorMessage || '').includes('CHROME_LAUNCH_SHIM_FAILED'));
        } finally {
          await failLauncher.close();
        }
      }
    } finally {
      for (const s of wsSockets) {
        try { s.destroy(); } catch {}
      }
      if (cdpWsServer) {
        await new Promise<void>((r) => cdpWsServer!.close(() => r()));
      }
      if (existsSync(profilesRoot)) {
        rmSync(profilesRoot, { recursive: true, force: true });
      }
    }
  });

  it('T10: POST /api/local/tiktok/sync-catalog enforces host-only collectorKey, bounded retry/backoff on 429/timeout, immediate REAUTH_REQUIRED on 401/403, and syncs multi-page stock/sku/list to Core D1', async () => {
    const profilesRoot = makeTempProfilesRoot('sync-catalog');
    const rawDb = buildDb();
    const { db } = makeCountingD1(rawDb);
    const { bucket } = createR2();
    const now = Date.now();
    const CATALOG_SECRET = 'r39-catalog-collector-host-secret-48chars-abcdef1234';

    rawDb.exec(`
      INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, created_at, updated_at)
      VALUES ('row_cat', '${SHOP_MAIN}', 'tiktok', 'Huy Van Official', 'ACTIVE', ${now}, ${now});
    `);

    const env = {
      DB: db,
      BUCKET: bucket,
      OMIHUB_JWT_SECRET: JWT_SECRET,
      OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
      OMIHUB_ENFORCE_AUTH: 'true',
      TIKTOK_BRIDGE_SECRET: BRIDGE_SECRET,
      TIKTOK_CATALOG_BRIDGE_SECRET: CATALOG_SECRET,
      ENVIRONMENT: 'test',
    } as any;

    const registryPayload = {
      code: 0,
      data: {
        sellers_data: {
          group: {
            global_seller: {
              seller_map: [{ seller_id: SHOP_MAIN, region: 'VN', is_visible: true, shop_name: 'Huy Van Official' }],
            },
          },
        },
      },
    };
    const makeStockRaw = (page: number) => ({
      code: 0,
      data: {
        total_sku_count: 3,
        skus:
          page === 1
            ? [
                {
                  sku_id: '71001',
                  product_id: '61001',
                  product_title: 'Sản phẩm A',
                  seller_sku: 'SHV-A1',
                  properties: [{ id: '1', name: 'Màu', value_id: '10', value_name: 'Đen' }],
                  images: [{ thumb_url_list: ['https://example.test/a1.png'] }],
                  warehouse_stock_list: [{ warehouse_id: 'wh1', warehouse_name: 'HCM', total_quantity: 20, in_shop_stock: 18 }],
                  open_quantity: 18,
                  warehouse_total_quantity: 20,
                  status: 2,
                },
                {
                  sku_id: '71002',
                  product_id: '61001',
                  product_title: 'Sản phẩm A',
                  seller_sku: 'SHV-A2',
                  properties: [{ id: '1', name: 'Màu', value_id: '11', value_name: 'Trắng' }],
                  images: [{ thumb_url_list: ['https://example.test/a2.png'] }],
                  warehouse_stock_list: [
                    { warehouse_id: 'wh1', warehouse_name: 'HCM', total_quantity: 5, in_shop_stock: 5 },
                    { warehouse_id: 'wh2', warehouse_name: 'HN', total_quantity: 7, in_shop_stock: 7 },
                  ],
                  open_quantity: 12,
                  warehouse_total_quantity: 12,
                  status: 2,
                },
              ]
            : [
                {
                  sku_id: '71003',
                  product_id: '61002',
                  product_title: 'Sản phẩm B',
                  seller_sku: 'SHV-B1',
                  properties: [],
                  images: [{ thumb_url_list: ['https://example.test/b1.png'] }],
                  warehouse_stock_list: [{ warehouse_id: 'wh1', warehouse_name: 'HCM', total_quantity: 9, in_shop_stock: 9 }],
                  open_quantity: 9,
                  warehouse_total_quantity: 9,
                  status: 2,
                },
              ],
      },
    });

    try {
      // 1. Unconfigured collector key MUST fail closed 503 with zero Chrome/Core calls
      let readCallsWhenUnconfigured = 0;
      const unconfigured = createTikTokLocalLauncher({
        port: 0,
        profilesRoot,
        catalogCollectorKey: '',
        noDefaultDpapi: true,
        readCatalogEnvelope: async () => {
          readCallsWhenUnconfigured++;
          throw new Error('MUST_NOT_RUN');
        },
      });
      const { port: uPort } = await unconfigured.listen();
      const uBase = `http://127.0.0.1:${uPort}`;
      try {
        const uHealth = (await (await fetch(`${uBase}/health`, { headers: { Origin: ALLOWED_ORIGIN } })).json()) as any;
        assert.equal(uHealth.data.catalogCollectorConfigured, false);
        const uRes = await fetch(`${uBase}/api/local/tiktok/sync-catalog`, {
          method: 'POST',
          headers: { Origin: ALLOWED_ORIGIN, 'Content-Type': 'application/json' },
          body: JSON.stringify({ shopId: SHOP_MAIN }),
        });
        assert.equal(uRes.status, 503);
        const uJson = (await uRes.json()) as any;
        assert.equal(uJson.error.code, 'CATALOG_COLLECTOR_NOT_CONFIGURED');
        assert.equal(uJson.data.configRequired, true);
        assert.equal(readCallsWhenUnconfigured, 0);
      } finally {
        await unconfigured.close();
      }

      // 2. Configured launcher syncing against real Hono Core route + retry/backoff + REAUTH_REQUIRED
      let mode: 'NORMAL' | 'RATE_LIMIT_ONCE' | 'RATE_LIMIT_ALWAYS' | 'TIMEOUT_ALWAYS' | 'REAUTH_403' = 'RATE_LIMIT_ONCE';
      let readAttempts = 0;
      const sleepDelays: number[] = [];

      const launcher = createTikTokLocalLauncher({
        port: 0,
        profilesRoot,
        apiBaseUrl: 'http://127.0.0.1:8787',
        catalogCollectorKey: CATALOG_SECRET,
        catalogRetryBackoffMs: [5, 10],
        catalogPageDelayMs: 0,
        sleepFn: async (ms: number) => {
          sleepDelays.push(ms);
        },
        readCatalogEnvelope: async (opts: any) => {
          readAttempts++;
          if (mode === 'REAUTH_403') throw new Error('CATALOG_SESSION_REAUTH_REQUIRED');
          if (mode === 'RATE_LIMIT_ALWAYS') throw new Error('CATALOG_RATE_LIMITED');
          if (mode === 'TIMEOUT_ALWAYS') throw new Error('CATALOG_ENDPOINT_TIMEOUT');
          if (mode === 'RATE_LIMIT_ONCE') {
            mode = 'NORMAL';
            throw new Error('CATALOG_RATE_LIMITED');
          }
          return buildObservedCatalogEnvelope(makeStockRaw(opts.expectedPage), registryPayload, {
            shopId: opts.shopId,
            expectedPage: opts.expectedPage,
            expectedRevision: opts.expectedRevision,
            restart: opts.restart,
            endpoint: opts.endpoint,
            pageSize: opts.pageSize,
          });
        },
        catalogFetcher: async (url: string, init: any) => {
          const parsedUrl = new URL(String(url));
          return app.fetch(
            new Request(`https://omihub.test${parsedUrl.pathname}${parsedUrl.search}`, {
              method: init?.method || 'POST',
              headers: init?.headers,
              body: init?.body,
            }),
            env
          );
        },
      });
      const { port } = await launcher.listen();
      const base = `http://127.0.0.1:${port}`;
      try {
        // Security: NEVER accept collectorKey or cookie from browser
        const forbiddenKeyRes = await fetch(`${base}/api/local/tiktok/sync-catalog`, {
          method: 'POST',
          headers: { Origin: ALLOWED_ORIGIN, 'Content-Type': 'application/json' },
          body: JSON.stringify({ shopId: SHOP_MAIN, collectorKey: 'client-injected-secret' }),
        });
        assert.equal(forbiddenKeyRes.status, 400);

        // Unregistered shop fails closed 409 without launching Chrome
        const noTabRes = await fetch(`${base}/api/local/tiktok/sync-catalog`, {
          method: 'POST',
          headers: { Origin: ALLOWED_ORIGIN, 'Content-Type': 'application/json' },
          body: JSON.stringify({ shopId: SHOP_MAIN }),
        });
        assert.equal(noTabRes.status, 409);
        assert.equal(((await noTabRes.json()) as any).error.code, 'CATALOG_SESSION_TAB_REQUIRED');

        // Register shop profile (persists cdpPort without launching Chrome)
        launcher.registry.ensureEntry(SHOP_MAIN);

        // Multi-page sync with 1 transient 429 retry -> recovers and persists 3 SKUs across 2 pages into D1
        const syncRes = await fetch(`${base}/api/local/tiktok/sync-catalog`, {
          method: 'POST',
          headers: { Origin: ALLOWED_ORIGIN, 'Content-Type': 'application/json' },
          body: JSON.stringify({ shopId: SHOP_MAIN, pageSize: 2, maxPages: 5, catalogMode: 'stock_sku_list' }),
        });
        assert.equal(syncRes.status, 200);
        const syncText = await syncRes.text();
        assert.equal(syncText.includes(CATALOG_SECRET), false, 'Collector secret MUST NEVER leak in response');
        const syncJson = JSON.parse(syncText);
        assert.equal(syncJson.data.status, 'COMPLETED');
        assert.equal(syncJson.data.endpoint, TIKTOK_SELLER_STOCK_SKU_LIST);
        assert.equal(syncJson.data.transport, 'ENDPOINT_FIRST');
        assert.equal(syncJson.data.completed, true);
        assert.equal(syncJson.data.revision, 2);
        assert.equal(syncJson.data.pagesSynced, 2);
        assert.equal(syncJson.data.variantCount, 3);
        assert.equal(syncJson.data.retriesUsed, 1);
        assert.deepEqual(sleepDelays, [5]);

        // Verify D1 persistence + multi-warehouse stockQuantity=null
        const d1Rows = rawDb
          .prepare('SELECT variant_id, content_json FROM inventory_catalog_variants ORDER BY variant_id')
          .all() as Array<{ variant_id: string; content_json: string }>;
        assert.equal(d1Rows.length, 3);
        assert.equal(JSON.parse(d1Rows[0].content_json).stockQuantity, 18);
        assert.equal(JSON.parse(d1Rows[1].content_json).stockQuantity, null);
        assert.equal(JSON.parse(d1Rows[2].content_json).stockQuantity, 9);

        // /health and /state expose configured boolean & checkpoint, NEVER collector secret
        const healthText = await (await fetch(`${base}/health`, { headers: { Origin: ALLOWED_ORIGIN } })).text();
        const stateText = await (await fetch(`${base}/api/local/tiktok/state?shopId=${SHOP_MAIN}`, { headers: { Origin: ALLOWED_ORIGIN } })).text();
        assert.equal(healthText.includes(CATALOG_SECRET), false);
        assert.equal(stateText.includes(CATALOG_SECRET), false);
        assert.equal(JSON.parse(healthText).data.catalogCollectorConfigured, true);
        assert.equal(JSON.parse(stateText).data.catalogCheckpoint.revision, 2);

        // Immediate 401 REAUTH_REQUIRED on 401/403 with ZERO retries
        mode = 'REAUTH_403';
        const attemptsBeforeReauth = readAttempts;
        const reauthRes = await fetch(`${base}/api/local/tiktok/sync-catalog`, {
          method: 'POST',
          headers: { Origin: ALLOWED_ORIGIN, 'Content-Type': 'application/json' },
          body: JSON.stringify({ shopId: SHOP_MAIN, restart: true, pageSize: 2 }),
        });
        assert.equal(reauthRes.status, 401);
        const reauthJson = (await reauthRes.json()) as any;
        assert.equal(reauthJson.error.code, 'REAUTH_REQUIRED');
        assert.equal(reauthJson.data.reauthRequired, true);
        assert.equal(readAttempts - attemptsBeforeReauth, 1, '401/403 must NOT retry');

        // Exhausted 429 returns 429 CATALOG_RATE_LIMITED after bounded retries
        mode = 'RATE_LIMIT_ALWAYS';
        const rlRes = await fetch(`${base}/api/local/tiktok/sync-catalog`, {
          method: 'POST',
          headers: { Origin: ALLOWED_ORIGIN, 'Content-Type': 'application/json' },
          body: JSON.stringify({ shopId: SHOP_MAIN, restart: true, pageSize: 2 }),
        });
        assert.equal(rlRes.status, 429);
        const rlJson = (await rlRes.json()) as any;
        assert.equal(rlJson.error.code, 'CATALOG_RATE_LIMITED');
        assert.equal(rlJson.data.retriesUsed, 2);

        // Exhausted timeout returns 504 CATALOG_ENDPOINT_TIMEOUT after bounded retries
        mode = 'TIMEOUT_ALWAYS';
        const toRes = await fetch(`${base}/api/local/tiktok/sync-catalog`, {
          method: 'POST',
          headers: { Origin: ALLOWED_ORIGIN, 'Content-Type': 'application/json' },
          body: JSON.stringify({ shopId: SHOP_MAIN, restart: true, pageSize: 2 }),
        });
        assert.equal(toRes.status, 504);
        assert.equal(((await toRes.json()) as any).error.code, 'CATALOG_ENDPOINT_TIMEOUT');
      } finally {
        await launcher.close();
      }
    } finally {
      rawDb.close();
      if (existsSync(profilesRoot)) {
        rmSync(profilesRoot, { recursive: true, force: true });
      }
    }
  });

  it('T11: observeExistingSellerCenterTabOrders uses Endpoint First same-origin fetch when authorized tab exists with zero Target.createTarget / Page.navigate / clicks', async () => {
    const cdpCommands: string[] = [];
    const sockets = new Set<any>();
    let port = 0;

    const registryPayload = {
      code: 0,
      data: {
        sellers_data: {
          group: {
            global_seller: {
              seller_map: [{ seller_id: SHOP_MAIN, region: 'VN', is_visible: true, shop_name: 'Huy Van Official' }],
            },
          },
        },
      },
    };
    const orderPayload = {
      code: 0,
      data: {
        total_count: 1,
        has_more: false,
        main_orders: [
          {
            main_order_id: '5879000099887766',
            trade_order_module: { create_time: '1764000000', update_time: '1764000300', pay_method: 'COD' },
            order_status_module: [{ order_line_id: 'L1', main_order_status: 103, main_sub_order_status: 0, sku_display_status: 130 }],
            sku_module: [
              {
                sku_id: '173000000000077777',
                product_id: '172999999999966666',
                seller_sku_name: 'SHV-EF-ORDER',
                product_name: 'Kệ gia vị SHV',
                sku_name: '2 tầng',
                quantity: 1,
                sku_unit_price: { price_val: '199000', currency: 'VND' },
                sku_total_price: { price_val: '199000', currency: 'VND' },
              },
            ],
            fulfillment_module: [{ fulfillment_status_v2: 17000 }],
            delivery_module: [{ package_sub_status: 17000, last_tracking_no: 'JTVN55443322', shipping_provider_name: 'J&T Express' }],
            fulfill_unit_id_mapper: [{ package_id: 'PKG-55' }],
          },
        ],
      },
    };

    const server = http.createServer((req, res) => {
      if (req.url === '/json/list') {
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify([
            {
              id: 'tab_homepage',
              type: 'page',
              url: 'https://seller-vn.tiktok.com/homepage?shop_region=VN',
              webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/page/tab_homepage`,
            },
          ])
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });

    server.on('upgrade', (req, socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
      const accept = createHash('sha1')
        .update(`${String(req.headers['sec-websocket-key'] || '')}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest('base64');
      socket.write(
        `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`
      );
      let buf = Buffer.alloc(0);
      socket.on('data', (chunk: Buffer) => {
        buf = Buffer.concat([buf, chunk]);
        while (buf.length >= 2) {
          const opcode = buf[0] & 15;
          const masked = (buf[1] & 128) !== 0;
          let len = buf[1] & 127;
          let offset = 2;
          if (len === 126) {
            if (buf.length < 4) return;
            len = buf.readUInt16BE(2);
            offset = 4;
          }
          if (len === 127) {
            socket.destroy();
            return;
          }
          const end = offset + (masked ? 4 : 0) + len;
          if (buf.length < end) return;
          if (opcode === 8) {
            socket.end();
            return;
          }
          const mask = masked ? buf.subarray(offset, offset + 4) : null;
          offset += masked ? 4 : 0;
          const bytes = Buffer.from(buf.subarray(offset, end));
          buf = buf.subarray(end);
          if (mask) for (let i = 0; i < bytes.length; i++) bytes[i] ^= mask[i % 4];
          if (opcode !== 1) continue;
          const m = JSON.parse(bytes.toString());
          cdpCommands.push(m.method);
          let result: any;
          if (m.method === 'Runtime.enable') {
            result = {};
          } else if (m.method === 'Page.getFrameTree') {
            result = { frameTree: { frame: { id: 'f_home', url: 'https://seller-vn.tiktok.com/homepage?shop_region=VN' } } };
          } else if (m.method === 'Page.createIsolatedWorld') {
            result = { executionContextId: 77 };
          } else if (m.method === 'Runtime.evaluate' && m.params?.contextId !== 77) {
            result = {
              result: {
                value: {
                  currentUrl: 'https://seller-vn.tiktok.com/homepage?shop_region=VN',
                  title: 'TikTok Shop Seller Center',
                  hasCaptchaDom: false,
                  hasLoginDom: false,
                },
              },
            };
          } else if (m.method === 'Runtime.evaluate' && m.params?.contextId === 77) {
            const expr = String(m.params.expression);
            const args = JSON.parse(expr.slice(expr.lastIndexOf(')(') + 2, -1));
            const isReg = args.path === '/api/v1/seller/workbench/get_all_sellers';
            if (isReg) {
              assert.equal(args.headers?.['Content-Type'], 'application/json');
              assert.equal(args.body, '{}');
            }
            result = {
              result: {
                value: {
                  status: 200,
                  origin: 'https://seller-vn.tiktok.com',
                  path: args.path,
                  data: isReg ? registryPayload : orderPayload,
                },
              },
            };
          } else {
            socket.destroy();
            return;
          }
          const out = Buffer.from(JSON.stringify({ id: m.id, result }));
          const header = Buffer.alloc(4);
          header[0] = 129;
          header[1] = 126;
          header.writeUInt16BE(out.length, 2);
          socket.write(out.length < 126 ? Buffer.concat([Buffer.from([129, out.length]), out]) : Buffer.concat([header, out]));
        }
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => { port = (server.address() as any).port; resolve(); }));
    try {
      const obs = (await observeExistingSellerCenterTabOrders({
        cdpUrl: `http://127.0.0.1:${port}`,
        targetId: 'tab_homepage',
        expectedShopId: SHOP_MAIN,
        maxPages: 1,
        maxOrders: 10,
        pageDelayMs: 600,
        timeoutMs: 7000,
      })) as any;
      assert.equal(obs.outcome, 'SYNC_READY');
      assert.equal(obs.transport, 'ENDPOINT_FIRST');
      assert.equal(obs.ordersCount, 1);
      assert.equal(obs.syncBatches.length, 1);
      assert.equal(cdpCommands.includes('Target.createTarget'), false);
      assert.equal(cdpCommands.includes('Page.navigate'), false);
      assert.equal(cdpCommands.includes('Page.reload'), false);
      assert.deepEqual(cdpCommands, [
        'Runtime.enable',
        'Runtime.evaluate',
        'Page.getFrameTree',
        'Page.createIsolatedWorld',
        'Runtime.evaluate',
        'Runtime.evaluate',
      ]);
    } finally {
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('T12: loads DPAPI secret via in-memory stdin/stdout pipe, exposes pid & secretSource on /health without leaks, and fails closed on invalid secrets', async () => {
    const lifecycleScript = 'E:\\ShopHuyVan\\tools\\SHV_TEST_ARTIFACT_LIFECYCLE.ps1';
    const bridgePs1 = path.resolve(import.meta.dirname, '../../ops/dev/start-tiktok-local-bridge.ps1');
    const runId = `r39-p1-dpapi-${process.pid}-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;
    const psExe = process.env.SystemRoot
      ? path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
      : 'powershell.exe';

    let runRoot = '';
    if (process.platform === 'win32' && existsSync(lifecycleScript)) {
      const createRes = spawnSync(psExe, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', lifecycleScript, '-Action', 'Create', '-RunId', runId], {
        encoding: 'utf8',
      });
      assert.equal(createRes.status, 0, `Lifecycle Create failed: ${createRes.stderr || createRes.stdout}`);
      runRoot = `E:\\ShopHuyVan\\output\\test-tmp\\${runId}`;
    } else {
      runRoot = makeTempProfilesRoot('dpapi-unit');
    }

    const rawDb = buildDb();
    const { db } = makeCountingD1(rawDb);
    const { bucket } = createR2();
    const now = Date.now();
    const DPAPI_SECRET = 'r39-p1-dpapi-catalog-secret-48chars-xyz987654321';

    rawDb.exec(`
      INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, created_at, updated_at)
      VALUES ('row_dpapi', '${SHOP_MAIN}', 'tiktok', 'Huy Van Official', 'ACTIVE', ${now}, ${now});
    `);

    const env = {
      DB: db,
      BUCKET: bucket,
      OMIHUB_JWT_SECRET: JWT_SECRET,
      OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
      OMIHUB_ENFORCE_AUTH: 'true',
      TIKTOK_BRIDGE_SECRET: BRIDGE_SECRET,
      TIKTOK_CATALOG_BRIDGE_SECRET: DPAPI_SECRET,
      ENVIRONMENT: 'test',
    } as any;

    const profilesRoot = path.join(runRoot, 'profiles');
    const dpapiPath = path.join(runRoot, 'secrets', 'catalog-bridge.dpapi');
    const corruptDpapiPath = path.join(runRoot, 'secrets', 'corrupt.dpapi');
    mkdirSync(profilesRoot, { recursive: true });
    mkdirSync(path.dirname(dpapiPath), { recursive: true });

    const prevBridgeSecretEnv = process.env.TIKTOK_BRIDGE_SECRET;
    const prevCatalogSecretEnv = process.env.OMIHUB_TIKTOK_CATALOG_BRIDGE_SECRET;
    const prevLegacyCatalogEnv = process.env.TIKTOK_CATALOG_BRIDGE_SECRET;
    const prevDpapiPathEnv = process.env.OMIHUB_TIKTOK_CATALOG_SECRET_DPAPI_PATH;

    try {
      process.env.TIKTOK_BRIDGE_SECRET = BRIDGE_SECRET;
      delete process.env.OMIHUB_TIKTOK_CATALOG_BRIDGE_SECRET;
      delete process.env.TIKTOK_CATALOG_BRIDGE_SECRET;
      delete process.env.OMIHUB_TIKTOK_CATALOG_SECRET_DPAPI_PATH;

      // 1. noDefaultDpapi and explicit empty secretDpapiPath -> secretSource='none', pid=process.pid
      for (const opts of [{ noDefaultDpapi: true }, { secretDpapiPath: '' }]) {
        const noneLauncher = createTikTokLocalLauncher({ port: 0, profilesRoot, ...opts });
        const { port: nonePort } = await noneLauncher.listen();
        try {
          const health = (await (await fetch(`http://127.0.0.1:${nonePort}/health`, { headers: { Origin: ALLOWED_ORIGIN } })).json()) as any;
          assert.equal(health.data.ok, true);
          assert.equal(health.data.pid, process.pid);
          assert.equal(health.data.secretSource, 'none');
          assert.equal(health.data.catalogCollectorConfigured, false);
          assert.equal(health.data.loopbackOnly, true);
        } finally {
          await noneLauncher.close();
        }
      }

      // 2. Explicit collector key -> secretSource='env' without leaking key
      const envLauncher = createTikTokLocalLauncher({
        port: 0,
        profilesRoot,
        catalogCollectorKey: DPAPI_SECRET,
        noDefaultDpapi: true,
      });
      const { port: envPort } = await envLauncher.listen();
      try {
        const rawHealth = await (await fetch(`http://127.0.0.1:${envPort}/health`, { headers: { Origin: ALLOWED_ORIGIN } })).text();
        assert.equal(rawHealth.includes(DPAPI_SECRET), false);
        const parsed = JSON.parse(rawHealth);
        assert.equal(parsed.data.pid, process.pid);
        assert.equal(parsed.data.secretSource, 'env');
        assert.equal(parsed.data.catalogCollectorConfigured, true);
      } finally {
        await envLauncher.close();
      }

      // 3. Reject collector key equal to TIKTOK_BRIDGE_SECRET even from DPAPI decryptor
      writeFileSync(corruptDpapiPath, Buffer.from('not-valid-dpapi-cipher-bytes'));

      const sameSecretLauncher = createTikTokLocalLauncher({
        port: 0,
        profilesRoot,
        secretDpapiPath: corruptDpapiPath,
        dpapiDecryptFn: async () => BRIDGE_SECRET,
      });
      const { port: samePort } = await sameSecretLauncher.listen();
      try {
        const h = (await (await fetch(`http://127.0.0.1:${samePort}/health`, { headers: { Origin: ALLOWED_ORIGIN } })).json()) as any;
        assert.equal(h.data.secretSource, 'none');
        assert.equal(h.data.catalogCollectorConfigured, false);
      } finally {
        await sameSecretLauncher.close();
      }

      // Corrupt DPAPI file fails closed cleanly
      const corruptLauncher = createTikTokLocalLauncher({
        port: 0,
        profilesRoot,
        secretDpapiPath: corruptDpapiPath,
      });
      const { port: corruptPort } = await corruptLauncher.listen();
      try {
        const h = (await (await fetch(`http://127.0.0.1:${corruptPort}/health`, { headers: { Origin: ALLOWED_ORIGIN } })).json()) as any;
        assert.equal(h.data.secretSource, 'none');
        assert.equal(h.data.catalogCollectorConfigured, false);
      } finally {
        await corruptLauncher.close();
      }

      if (process.platform === 'win32') {
        // 4. Short secret rejected on store
        const shortStore = spawnSync(
          psExe,
          ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', bridgePs1, '-StoreProtectedSecretFromStdin', '-ProtectedSecretPath', dpapiPath],
          { input: 'too-short-secret', encoding: 'utf8' }
        );
        assert.notEqual(shortStore.status, 0);
        assert.equal((shortStore.stdout + shortStore.stderr).includes('too-short-secret'), false);
        assert.equal(existsSync(dpapiPath), false);

        // 5. Store valid DPAPI secret via stdin -> load in launcher via secretDpapiPath & authenticate sync-catalog
        const storeRes = spawnSync(
          psExe,
          ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', bridgePs1, '-StoreProtectedSecretFromStdin', '-ProtectedSecretPath', dpapiPath],
          { input: DPAPI_SECRET, encoding: 'utf8' }
        );
        assert.equal(storeRes.status, 0, `Store failed: ${storeRes.stderr || storeRes.stdout}`);
        assert.match(storeRes.stdout, /TIKTOK_CATALOG_SECRET_PROTECTED=STORED path=/);
        assert.equal(storeRes.stdout.includes(DPAPI_SECRET), false);
        assert.equal(readFileSync(dpapiPath).toString('utf8').includes(DPAPI_SECRET), false);

        const registryPayload = {
          code: 0,
          data: { sellers_data: { group: { global_seller: { seller_map: [{ seller_id: SHOP_MAIN, region: 'VN', is_visible: true, shop_name: 'Huy Van Official' }] } } } },
        };
        const stockPayload = {
          code: 0,
          data: {
            total_sku_count: 1,
            skus: [
              {
                sku_id: '81001',
                product_id: '71001',
                product_title: 'Sản phẩm DPAPI',
                seller_sku: 'SHV-DPAPI-1',
                properties: [],
                images: [{ thumb_url_list: ['https://example.test/dpapi.png'] }],
                warehouse_stock_list: [{ warehouse_id: 'wh1', warehouse_name: 'HCM', total_quantity: 5, in_shop_stock: 5 }],
                open_quantity: 5,
                warehouse_total_quantity: 5,
                status: 2,
              },
            ],
          },
        };

        const dpapiLauncher = createTikTokLocalLauncher({
          port: 0,
          profilesRoot,
          apiBaseUrl: 'http://127.0.0.1:8787',
          secretDpapiPath: dpapiPath,
          readCatalogEnvelope: async (opts: any) =>
            buildObservedCatalogEnvelope(stockPayload, registryPayload, {
              shopId: opts.shopId,
              expectedPage: opts.expectedPage,
              expectedRevision: opts.expectedRevision,
              restart: opts.restart,
              endpoint: opts.endpoint,
              pageSize: opts.pageSize,
            }),
          catalogFetcher: async (url: string, init: any) => {
            const parsedUrl = new URL(String(url));
            return app.fetch(
              new Request(`https://omihub.test${parsedUrl.pathname}${parsedUrl.search}`, {
                method: init?.method || 'POST',
                headers: init?.headers,
                body: init?.body,
              }),
              env
            );
          },
        });
        dpapiLauncher.registry.ensureEntry(SHOP_MAIN);
        const { port: dpapiPort } = await dpapiLauncher.listen();
        try {
          const rawHealth = await (await fetch(`http://127.0.0.1:${dpapiPort}/health`, { headers: { Origin: ALLOWED_ORIGIN } })).text();
          assert.equal(rawHealth.includes(DPAPI_SECRET), false);
          const hJson = JSON.parse(rawHealth);
          assert.equal(hJson.data.pid, process.pid);
          assert.equal(hJson.data.secretSource, 'dpapi');
          assert.equal(hJson.data.catalogCollectorConfigured, true);
          assert.equal(hJson.data.loopbackOnly, true);

          const syncRes = await fetch(`http://127.0.0.1:${dpapiPort}/api/local/tiktok/sync-catalog`, {
            method: 'POST',
            headers: { Origin: ALLOWED_ORIGIN, 'Content-Type': 'application/json' },
            body: JSON.stringify({ shopId: SHOP_MAIN, pageSize: 10, maxPages: 1 }),
          });
          assert.equal(syncRes.status, 200);
          const syncText = await syncRes.text();
          assert.equal(syncText.includes(DPAPI_SECRET), false);
          assert.equal(JSON.parse(syncText).data.variantCount, 1);

          // T1: Collector HTTP 429/503 transient retry generates fresh nonce per attempt
          const seenNonces: string[] = [];
          let transientCalls = 0;
          const retryLauncher = createTikTokLocalLauncher({
            port: 0,
            profilesRoot,
            apiBaseUrl: 'http://127.0.0.1:8787',
            secretDpapiPath: dpapiPath,
            collectorRetryDelaysMs: [1, 1],
            enableRemotePoller: true,
            buildAttestation: async () => ({ verified: false, reason: 'CDP_UNAVAILABLE' }),
            catalogFetcher: async (url: string, init: any) => {
              transientCalls++;
              seenNonces.push(String(init?.headers?.['X-OmiHub-Bridge-Nonce'] || ''));
              if (transientCalls === 1) {
                return new Response(JSON.stringify({ success: false }), { status: 429, headers: { 'Content-Type': 'application/json' } });
              }
              if (transientCalls === 2) {
                return new Response(JSON.stringify({ success: false }), { status: 503, headers: { 'Content-Type': 'application/json' } });
              }
              const parsedUrl = new URL(String(url));
              return app.fetch(
                new Request(`https://omihub.test${parsedUrl.pathname}${parsedUrl.search}`, {
                  method: init?.method || 'POST',
                  headers: init?.headers,
                  body: init?.body,
                }),
                env
              );
            },
          });
          retryLauncher.registry.ensureEntry(SHOP_MAIN);
          const { port: retryPort } = await retryLauncher.listen();
          try {
            const tickOut = await retryLauncher.runRemotePollerTick();
            assert.equal(tickOut.processed, 0);
            assert.equal(transientCalls, 3);
            assert.equal(new Set(seenNonces).size, 3);
            const retryHealth = (await (await fetch(`http://127.0.0.1:${retryPort}/health`, { headers: { Origin: ALLOWED_ORIGIN } })).json()) as any;
            assert.equal(retryHealth.data.lastRemotePollOk, true);
          } finally {
            await retryLauncher.close();
          }
        } finally {
          await dpapiLauncher.close();
        }

        // 6. Env OMIHUB_TIKTOK_CATALOG_SECRET_DPAPI_PATH works when secret env vars are unset
        process.env.OMIHUB_TIKTOK_CATALOG_SECRET_DPAPI_PATH = dpapiPath;
        const envPathLauncher = createTikTokLocalLauncher({ port: 0, profilesRoot });
        const { port: envPathPort } = await envPathLauncher.listen();
        try {
          const eph = (await (await fetch(`http://127.0.0.1:${envPathPort}/health`, { headers: { Origin: ALLOWED_ORIGIN } })).json()) as any;
          assert.equal(eph.data.secretSource, 'dpapi');
          assert.equal(eph.data.catalogCollectorConfigured, true);
        } finally {
          await envPathLauncher.close();
        }

        // 7. Env var collector secret overrides DPAPI path
        process.env.OMIHUB_TIKTOK_CATALOG_BRIDGE_SECRET = 'r39-env-override-secret-32chars-123456';
        const overrideLauncher = createTikTokLocalLauncher({ port: 0, profilesRoot, secretDpapiPath: dpapiPath });
        const { port: overridePort } = await overrideLauncher.listen();
        try {
          const oh = (await (await fetch(`http://127.0.0.1:${overridePort}/health`, { headers: { Origin: ALLOWED_ORIGIN } })).json()) as any;
          assert.equal(oh.data.secretSource, 'env');
          assert.equal(oh.data.catalogCollectorConfigured, true);
        } finally {
          await overrideLauncher.close();
        }
      }
    } finally {
      if (prevBridgeSecretEnv === undefined) delete process.env.TIKTOK_BRIDGE_SECRET;
      else process.env.TIKTOK_BRIDGE_SECRET = prevBridgeSecretEnv;
      if (prevCatalogSecretEnv === undefined) delete process.env.OMIHUB_TIKTOK_CATALOG_BRIDGE_SECRET;
      else process.env.OMIHUB_TIKTOK_CATALOG_BRIDGE_SECRET = prevCatalogSecretEnv;
      if (prevLegacyCatalogEnv === undefined) delete process.env.TIKTOK_CATALOG_BRIDGE_SECRET;
      else process.env.TIKTOK_CATALOG_BRIDGE_SECRET = prevLegacyCatalogEnv;
      if (prevDpapiPathEnv === undefined) delete process.env.OMIHUB_TIKTOK_CATALOG_SECRET_DPAPI_PATH;
      else process.env.OMIHUB_TIKTOK_CATALOG_SECRET_DPAPI_PATH = prevDpapiPathEnv;
      rawDb.close();
      if (process.platform === 'win32' && existsSync(lifecycleScript)) {
        spawnSync(psExe, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', lifecycleScript, '-Action', 'Cleanup', '-RunId', runId], {
          encoding: 'utf8',
        });
      } else if (existsSync(runRoot)) {
        rmSync(runRoot, { recursive: true, force: true });
      }
    }
  });

  if (process.platform === 'win32') {
    it('T13: start-tiktok-local-bridge.ps1 persists detached node.exe after starter exit, loads DPAPI secret, handles ALREADY_RUNNING/-Status/-Restart/-Stop, and leaks zero secrets', async () => {
      const lifecycleScript = 'E:\\ShopHuyVan\\tools\\SHV_TEST_ARTIFACT_LIFECYCLE.ps1';
      const bridgePs1 = path.resolve(import.meta.dirname, '../../ops/dev/start-tiktok-local-bridge.ps1');
      const runId = `r39-p1-ps1-${process.pid}-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;
      const psExe = process.env.SystemRoot
        ? path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
        : 'powershell.exe';

      assert.equal(existsSync(lifecycleScript), true, 'SHV_TEST_ARTIFACT_LIFECYCLE.ps1 must exist');
      const createRes = spawnSync(psExe, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', lifecycleScript, '-Action', 'Create', '-RunId', runId], {
        encoding: 'utf8',
      });
      assert.equal(createRes.status, 0, `Lifecycle Create failed: ${createRes.stderr || createRes.stdout}`);
      const runRoot = `E:\\ShopHuyVan\\output\\test-tmp\\${runId}`;

      const allocateFreePort = async (): Promise<number> => {
        for (let attempt = 0; attempt < 15; attempt++) {
          const probe = net.createServer();
          await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', () => resolve()));
          const candidate = (probe.address() as any).port as number;
          await new Promise<void>((resolve) => probe.close(() => resolve()));
          if (candidate >= 20000 && candidate !== 19510 && candidate !== 19422 && candidate !== 19521) {
            return candidate;
          }
        }
        throw new Error('Failed to allocate isolated loopback test port');
      };

      const isolatedPort = await allocateFreePort();
      const profilesRoot = path.join(runRoot, 'profiles');
      const logsDir = path.join(runRoot, 'logs');
      const dpapiPath = path.join(runRoot, 'secrets', 'bridge.dpapi');
      const pidFile = path.join(logsDir, `tiktok-local-launcher-${isolatedPort}.pid`);
      const logFile = path.join(logsDir, `tiktok-local-launcher-${isolatedPort}.log`);
      const errLogFile = path.join(logsDir, `tiktok-local-launcher-${isolatedPort}.err.log`);
      const SECRET_VAL = `r39-p1-detached-dpapi-secret-${randomBytes(12).toString('hex')}`;
      const trackedPids = new Set<number>();

      const cleanEnv: NodeJS.ProcessEnv = { ...process.env };
      delete cleanEnv.OMIHUB_TIKTOK_CATALOG_BRIDGE_SECRET;
      delete cleanEnv.TIKTOK_CATALOG_BRIDGE_SECRET;
      delete cleanEnv.OMIHUB_TIKTOK_CATALOG_SECRET_DPAPI_PATH;
      delete cleanEnv.TIKTOK_BRIDGE_SECRET;

      const runBridgePs1 = (args: string[], input?: string) =>
        spawnSync(psExe, ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', bridgePs1, ...args], {
          encoding: 'utf8',
          env: cleanEnv,
          ...(input !== undefined ? { input } : {}),
        });

      const httpGetHealth = (portNum: number) =>
        new Promise<{ status: number; text: string; json: any }>((resolve, reject) => {
          const req = http.request(
            {
              hostname: '127.0.0.1',
              port: portNum,
              path: '/health',
              method: 'GET',
              agent: false,
              headers: { Origin: ALLOWED_ORIGIN, Connection: 'close' },
            },
            (res) => {
              const chunks: Buffer[] = [];
              res.on('data', (c) => chunks.push(c));
              res.on('end', () => {
                const text = Buffer.concat(chunks).toString('utf8');
                resolve({ status: res.statusCode || 0, text, json: JSON.parse(text || '{}') });
              });
            }
          );
          req.setTimeout(3000, () => req.destroy(new Error('HEALTH_TIMEOUT')));
          req.on('error', reject);
          req.end();
        });

      const isPidAlive = (pid: number) => {
        if (!Number.isInteger(pid) || pid <= 0) return false;
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      };

      try {
        // 1. Store protected secret via stdin
        const storeRes = runBridgePs1(['-StoreProtectedSecretFromStdin', '-ProtectedSecretPath', dpapiPath], SECRET_VAL);
        assert.equal(storeRes.status, 0, `Store failed: ${storeRes.stderr || storeRes.stdout}`);
        assert.match(storeRes.stdout, /TIKTOK_CATALOG_SECRET_PROTECTED=STORED path=/);
        assert.equal((storeRes.stdout + storeRes.stderr).includes(SECRET_VAL), false);
        assert.equal(readFileSync(dpapiPath).toString('utf8').includes(SECRET_VAL), false);

        // 2. Read-only -Status before start
        const preStatusRes = runBridgePs1(['-Status', '-Port', String(isolatedPort), '-LogsDir', logsDir]);
        assert.equal(preStatusRes.status, 0, preStatusRes.stderr);
        const preStatus = JSON.parse(preStatusRes.stdout.trim());
        assert.equal(preStatus.status, 'STOPPED');
        assert.equal(preStatus.marker, 'TIKTOK_LOCAL_BRIDGE_STATUS=STOPPED');
        assert.equal(preStatus.port, isolatedPort);

        // 3. Seed stale PID file before start to confirm cleanup
        mkdirSync(logsDir, { recursive: true });
        writeFileSync(pidFile, '999999\n', 'ascii');

        // 4. Start detached; starter PowerShell exits completely before we probe /health
        const startRes = runBridgePs1([
          '-Port', String(isolatedPort),
          '-ProfilesRoot', profilesRoot,
          '-ProtectedSecretPath', dpapiPath,
          '-LogsDir', logsDir,
        ]);
        assert.equal(startRes.status, 0, `Start failed: ${startRes.stderr || startRes.stdout}`);
        const startMatch = startRes.stdout.match(
          new RegExp(`TIKTOK_LOCAL_BRIDGE_STATUS=STARTED port=${isolatedPort} pid=(\\d+) secretSource=dpapi`)
        );
        assert.ok(startMatch, `Unexpected start output: ${startRes.stdout}`);
        trackedPids.add(Number(startMatch[1]));
        assert.equal((startRes.stdout + startRes.stderr).includes(SECRET_VAL), false);

        const healthRes = await httpGetHealth(isolatedPort);
        assert.equal(healthRes.status, 200);
        const healthRaw = healthRes.text;
        assert.equal(healthRaw.includes(SECRET_VAL), false);
        const healthJson = healthRes.json;
        assert.equal(healthJson.data.ok, true);
        assert.equal(healthJson.data.catalogCollectorConfigured, true);
        assert.equal(healthJson.data.secretSource, 'dpapi');
        assert.equal(healthJson.data.loopbackOnly, true);
        assert.equal(healthJson.data.port, isolatedPort);
        const firstPid = Number(healthJson.data.pid);
        assert.ok(Number.isInteger(firstPid) && firstPid > 0);
        trackedPids.add(firstPid);
        assert.equal(isPidAlive(firstPid), true, 'Detached node.exe MUST stay alive after starter PowerShell exits');
        assert.equal(Number(readFileSync(pidFile, 'ascii').trim()), firstPid);

        // Verify CommandLine of detached node.exe has zero secrets
        const cimCheck = spawnSync(
          psExe,
          ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${firstPid}").CommandLine`],
          { encoding: 'utf8' }
        );
        assert.equal(cimCheck.status, 0);
        assert.ok(cimCheck.stdout.includes(`--port ${isolatedPort}`));
        assert.equal(cimCheck.stdout.includes(SECRET_VAL), false);

        // 5. -Status while running
        const runStatusRes = runBridgePs1(['-Status', '-Port', String(isolatedPort), '-LogsDir', logsDir]);
        assert.equal(runStatusRes.status, 0, runStatusRes.stderr);
        const runStatus = JSON.parse(runStatusRes.stdout.trim());
        assert.equal(runStatus.status, 'RUNNING');
        assert.equal(runStatus.marker, 'TIKTOK_LOCAL_BRIDGE_STATUS=RUNNING');
        assert.equal(runStatus.pid, firstPid);
        assert.equal(runStatus.pidAlive, true);
        assert.equal(runStatus.catalogCollectorConfigured, true);
        assert.equal(runStatus.secretSource, 'dpapi');

        // 6. Duplicate start returns ALREADY_RUNNING without spawning a second process
        const dupRes = runBridgePs1([
          '-Port', String(isolatedPort),
          '-ProfilesRoot', profilesRoot,
          '-ProtectedSecretPath', dpapiPath,
          '-LogsDir', logsDir,
        ]);
        assert.equal(dupRes.status, 0, dupRes.stderr);
        assert.match(dupRes.stdout, new RegExp(`TIKTOK_LOCAL_BRIDGE_STATUS=ALREADY_RUNNING port=${isolatedPort}`));
        const healthAfterDup = (await httpGetHealth(isolatedPort)).json;
        assert.equal(healthAfterDup.data.pid, firstPid);

        // 7. -Restart stops old process, spawns a new detached process, and recovers DPAPI secret
        const restartRes = runBridgePs1([
          '-Restart',
          '-Port', String(isolatedPort),
          '-ProfilesRoot', profilesRoot,
          '-ProtectedSecretPath', dpapiPath,
          '-LogsDir', logsDir,
        ]);
        assert.equal(restartRes.status, 0, `Restart failed: ${restartRes.stderr || restartRes.stdout}`);
        const restartMatch = restartRes.stdout.match(
          new RegExp(`TIKTOK_LOCAL_BRIDGE_STATUS=STARTED port=${isolatedPort} pid=(\\d+) secretSource=dpapi`)
        );
        assert.ok(restartMatch, `Unexpected restart output: ${restartRes.stdout}`);
        trackedPids.add(Number(restartMatch[1]));
        const healthAfterRestart = (await httpGetHealth(isolatedPort)).json;
        const restartedPid = Number(healthAfterRestart.data.pid);
        assert.ok(Number.isInteger(restartedPid) && restartedPid > 0);
        trackedPids.add(restartedPid);
        assert.notEqual(restartedPid, firstPid);
        assert.equal(isPidAlive(firstPid), false, 'Previous process must exit on -Restart');
        assert.equal(isPidAlive(restartedPid), true, 'Restarted process must stay alive');
        assert.equal(healthAfterRestart.data.catalogCollectorConfigured, true);
        assert.equal(healthAfterRestart.data.secretSource, 'dpapi');

        // 8. -Stop cleanly terminates bridge, deletes PID file, and leaves port offline
        const stopRes = runBridgePs1(['-Stop', '-Port', String(isolatedPort), '-LogsDir', logsDir]);
        assert.equal(stopRes.status, 0, stopRes.stderr);
        assert.match(stopRes.stdout, new RegExp(`TIKTOK_LOCAL_BRIDGE_STATUS=STOPPED port=${isolatedPort}`));
        assert.equal(isPidAlive(restartedPid), false, 'Process must be terminated after -Stop');
        assert.equal(existsSync(pidFile), false);
        await assert.rejects(() => httpGetHealth(isolatedPort));

        const postStopStatusRes = runBridgePs1(['-Status', '-Port', String(isolatedPort), '-LogsDir', logsDir]);
        assert.equal(postStopStatusRes.status, 0);
        assert.equal(JSON.parse(postStopStatusRes.stdout.trim()).status, 'STOPPED');

        // 9. Empty -ProtectedSecretPath passes --no-default-dpapi -> starts cleanly with secretSource='none'
        const noDpapiStart = runBridgePs1([
          '-Port', String(isolatedPort),
          '-ProfilesRoot', profilesRoot,
          '-ProtectedSecretPath', '',
          '-LogsDir', logsDir,
        ]);
        assert.equal(noDpapiStart.status, 0, `No-DPAPI start failed: ${noDpapiStart.stderr || noDpapiStart.stdout}`);
        const noDpapiMatch = noDpapiStart.stdout.match(
          new RegExp(`TIKTOK_LOCAL_BRIDGE_STATUS=STARTED port=${isolatedPort} pid=(\\d+) secretSource=none`)
        );
        assert.ok(noDpapiMatch, `Unexpected no-dpapi output: ${noDpapiStart.stdout}`);
        trackedPids.add(Number(noDpapiMatch[1]));
        const noDpapiHealth = (await httpGetHealth(isolatedPort)).json;
        assert.equal(noDpapiHealth.data.secretSource, 'none');
        assert.equal(noDpapiHealth.data.catalogCollectorConfigured, false);
        const noDpapiStop = runBridgePs1(['-Stop', '-Port', String(isolatedPort), '-LogsDir', logsDir]);
        assert.equal(noDpapiStop.status, 0, noDpapiStop.stderr);

        // 9B. -InstallWatchdog / -UninstallWatchdog scripts resolve canonical path cleanly & clean up scheduled task
        const watchdogInstall = runBridgePs1([
          '-InstallWatchdog',
          '-Port', String(isolatedPort),
          '-ProfilesRoot', profilesRoot,
          '-ProtectedSecretPath', '',
          '-LogsDir', logsDir,
        ]);
        assert.equal(watchdogInstall.status, 0, `Watchdog install failed: ${watchdogInstall.stderr || watchdogInstall.stdout}`);
        assert.match(watchdogInstall.stdout, new RegExp(`TIKTOK_LOCAL_BRIDGE_WATCHDOG=INSTALLED taskName=OmiHub-TikTok-Local-Bridge-Watchdog-${isolatedPort}`));
        const watchdogVbs = path.join(logsDir, `tiktok-local-launcher-${isolatedPort}-watchdog.vbs`);
        assert.equal(existsSync(watchdogVbs), true);
        const watchdogVbsBody = readFileSync(watchdogVbs, 'utf8');
        assert.match(watchdogVbsBody, /start-tiktok-local-bridge\.ps1/);
        assert.doesNotMatch(watchdogVbsBody, /worktrees/);

        const watchdogUninstall = runBridgePs1(['-UninstallWatchdog', '-Port', String(isolatedPort), '-LogsDir', logsDir]);
        assert.equal(watchdogUninstall.status, 0, `Watchdog uninstall failed: ${watchdogUninstall.stderr || watchdogUninstall.stdout}`);
        assert.match(watchdogUninstall.stdout, new RegExp(`TIKTOK_LOCAL_BRIDGE_WATCHDOG=REMOVED taskName=OmiHub-TikTok-Local-Bridge-Watchdog-${isolatedPort}`));
        assert.equal(existsSync(watchdogVbs), false);

        // 10. Zero plaintext secrets in log files
        if (existsSync(logFile)) {
          const logTxt = readFileSync(logFile, 'utf8');
          assert.ok(logTxt.includes('OMIHUB_TIKTOK_LOCAL_LAUNCHER_READY'));
          assert.equal(logTxt.includes(SECRET_VAL), false);
        }
        if (existsSync(errLogFile)) {
          assert.equal(readFileSync(errLogFile, 'utf8').includes(SECRET_VAL), false);
        }
      } finally {
        runBridgePs1(['-Stop', '-Port', String(isolatedPort), '-LogsDir', logsDir]);
        for (const pid of trackedPids) {
          if (isPidAlive(pid)) {
            spawnSync(
              psExe,
              ['-NoProfile', '-Command', `if ((Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" -ErrorAction SilentlyContinue).CommandLine -match 'tiktok-local-launcher\\.mjs') { Stop-Process -Id ${pid} -Force -ErrorAction SilentlyContinue }`],
              { encoding: 'utf8' }
            );
          }
        }
        spawnSync(psExe, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', lifecycleScript, '-Action', 'Cleanup', '-RunId', runId], {
          encoding: 'utf8',
        });
      }
    });
  }
});
