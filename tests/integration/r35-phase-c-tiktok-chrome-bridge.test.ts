import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import {
  TikTokBridgeService,
  verifyBridgeSignature,
  hasForbiddenSecretKeys,
  containsForbiddenProfileOverride,
  sanitizeShopId as serverSanitizeShopId,
  deriveProfileKey,
  type SellerIdentityProof,
} from '../../services/app/src/modules/channels/tiktok/tiktok-bridge.service.ts';
import {
  createTikTokBridgeRoutes,
  createTikTokInternalBridgeRoutes,
} from '../../services/app/src/modules/channels/tiktok/tiktok-bridge.routes.ts';
import {
  resolveIsolatedProfileDir,
  buildManualLoginLaunchSpec,
  signBridgeRequest,
  sanitizeShopId as helperSanitizeShopId,
} from '../helpers/tiktok-bridge-test-helpers.mjs';
import { WebhookIngestionService } from '../../services/app/src/modules/channels/webhook-ingestion.service.ts';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';

const MIGRATIONS_DIR = path.resolve(import.meta.dirname, '../../services/app/migrations');
const BRIDGE_SECRET = 'r35-tiktok-bridge-secret-must-be-32-chars-long!!';

function buildTestDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  for (const f of files) {
    db.exec(readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8'));
  }
  return db;
}

function makeValidProof(shopId: string, now: number, overrides: Partial<SellerIdentityProof> = {}): SellerIdentityProof {
  return {
    proofType: 'SELLER_CENTER_SESSION_VERIFIED',
    verifiedShopId: shopId,
    verifiedSellerOrigin: 'https://seller-vn.tiktok.com',
    maskedAccountIdentity: 'shop_***@gmail.com',
    verifiedAtEpochMs: now,
    proofDigest: 'a1b2c3d4e5f60718293a4b5c6d7e8f90',
    collectorAuthenticated: true,
    // Server-attested unit fixture only; untrusted HTTP collector routes strip this flag.
    vendorAttestedByServer: true,
    ...overrides,
  };
}

describe('R35 Phase C — TikTok Chrome Seller Center Bridge', () => {
  it('C1: helper and server derive collision-resistant profile dirs/keys and refuse everyday Chrome paths', () => {
    const profileDir = resolveIsolatedProfileDir('shop-tiktok-01');
    assert.ok(profileDir.includes('shop-tiktok-01'));
    assert.ok(profileDir.includes('browser-profiles'));
    assert.equal(serverSanitizeShopId('shop-tiktok-01'), helperSanitizeShopId('shop-tiktok-01'));
    assert.ok(deriveProfileKey('shop-tiktok-01').includes('shop-tiktok-01'));

    // Collision resistance across dot vs underscore, case differences, and long shared prefixes
    const long1 = `longprefix_${'a'.repeat(72)}1`;
    const long2 = `longprefix_${'a'.repeat(72)}2`;
    const pairs: Array<[string, string]> = [
      ['shop.a', 'shop_a'],
      ['ShopA', 'shopa'],
      [long1, long2],
    ];
    for (const [idA, idB] of pairs) {
      assert.equal(serverSanitizeShopId(idA), helperSanitizeShopId(idA));
      assert.equal(serverSanitizeShopId(idB), helperSanitizeShopId(idB));
      assert.notEqual(serverSanitizeShopId(idA), serverSanitizeShopId(idB));
      assert.notEqual(deriveProfileKey(idA), deriveProfileKey(idB));
      assert.notEqual(resolveIsolatedProfileDir(idA), resolveIsolatedProfileDir(idB));
    }

    // Throws on invalid shopId (traversal, colon, control chars, length bounds)
    for (const badId of ['', '   ', 'x'.repeat(257), 'shop\x00a', 'shop\na', '../../etc/passwd', 'a/b', 'a\\b', 'C:shop']) {
      assert.throws(() => serverSanitizeShopId(badId));
      assert.throws(() => helperSanitizeShopId(badId));
      assert.throws(() => resolveIsolatedProfileDir(badId));
    }

    // Throws if pointing toward everyday Chrome User Data
    assert.throws(() =>
      resolveIsolatedProfileDir('shop1', 'C:\\Users\\Admin\\AppData\\Local\\Google\\Chrome\\User Data')
    );

    const spec = buildManualLoginLaunchSpec('shop-tiktok-01');
    assert.equal(spec.shopId, 'shop-tiktok-01');
    assert.ok(spec.chromeArgs.some((arg: string) => arg.includes('--user-data-dir=')));
    assert.ok(spec.chromeArgs.includes('https://seller-vn.tiktok.com'));
  });

  it('C2: rejects forbidden secret fields and profile override fields recursively at any depth', () => {
    assert.equal(hasForbiddenSecretKeys({ shopId: 'shop-01', safeField: 'hello' }), false);
    assert.equal(hasForbiddenSecretKeys({ shopId: 'shop-01', cookie: 'session=xyz' }), true);
    assert.equal(hasForbiddenSecretKeys({ shopId: 'shop-01', nested: { password: '123' } }), true);
    assert.equal(hasForbiddenSecretKeys({ shopId: 'shop-01', tokens: [{ access_token: 'abc' }] }), true);
    assert.equal(hasForbiddenSecretKeys({ shopId: 'shop-01', cdp_url: 'ws://...' }), true);
    assert.equal(hasForbiddenSecretKeys({ shopId: 'shop-01', localStorage: {} }), true);

    for (const key of ['profileDir', 'profile_dir', 'profilePath', 'profile_path', 'userDataDir', 'user_data_dir', 'profileKey', 'profile_key']) {
      assert.equal(containsForbiddenProfileOverride({ shopId: 'shop-01', [key]: '/tmp/x' }), key);
      assert.equal(containsForbiddenProfileOverride({ nested: [{ [key]: '/tmp/x' }] }), key);
    }
    assert.equal(containsForbiddenProfileOverride({ shopId: 'shop-01', hostLabel: 'PC-01' }), null);
  });

  it('C3: separates COLLECTOR_HEARTBEAT_ONLY from CONNECTED_VERIFIED, requires genuine proof, and computes staleness on read', async () => {
    const rawDb = buildTestDb();
    const d1 = createD1(rawDb);
    const r2 = createR2();
    const bridge = new TikTokBridgeService();
    const ingestion = new WebhookIngestionService();

    // Seed TikTok shop
    rawDb.exec(`
      INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, created_at, updated_at)
      VALUES ('shop-tt-01', 'shop-tt-01', 'tiktok', 'Shop TikTok 1', 'ACTIVE', 1000, 1000);
    `);

    // 1. Initial status -> null before connect, verifySession -> NOT_CONNECTED (verified: false)
    const initial = await bridge.getStatus(d1, 'shop-tt-01');
    assert.equal(initial, null);
    const initialVerify = await bridge.verifySession(d1, 'shop-tt-01');
    assert.deepEqual(initialVerify, { status: 'NOT_CONNECTED', verified: false, reason: 'NO_SESSION_ROW' });

    // 2. Connect -> WAITING_USER_LOGIN (verifySession never promotes)
    const connectRes = await bridge.connect(d1, 'shop-tt-01', 'staff-01');
    assert.equal(connectRes.status, 'WAITING_USER_LOGIN');
    assert.ok(connectRes.chromeArgs.length > 0);
    const waitingVerify = await bridge.verifySession(d1, 'shop-tt-01');
    assert.deepEqual(waitingVerify, {
      status: 'WAITING_USER_LOGIN',
      verified: false,
      reason: 'SELLER_IDENTITY_NOT_VERIFIED',
    });

    // 3. Bare collector heartbeat (no sellerVerificationProof) -> COLLECTOR_HEARTBEAT_ONLY with lastSuccessAt: null
    const now = Date.now();
    const bareHb = await bridge.recordHeartbeat(d1, {
      shopId: 'shop-tt-01',
      hostLabel: 'PC-WAREHOUSE-01',
      maskedAccountIdentity: 'shop_***@gmail.com',
      now,
    });
    assert.equal(bareHb.status, 'COLLECTOR_HEARTBEAT_ONLY');
    const hbOnlyStatus = await bridge.getStatus(d1, 'shop-tt-01', now);
    assert.ok(hbOnlyStatus);
    assert.equal(hbOnlyStatus.storedStatus, 'COLLECTOR_HEARTBEAT_ONLY');
    assert.equal(hbOnlyStatus.effectiveStatus, 'COLLECTOR_HEARTBEAT_ONLY');
    assert.equal(hbOnlyStatus.lastSuccessAt, null);

    // verifySession NEVER promotes COLLECTOR_HEARTBEAT_ONLY
    const hbOnlyVerify = await bridge.verifySession(d1, 'shop-tt-01', now);
    assert.deepEqual(hbOnlyVerify, {
      status: 'COLLECTOR_HEARTBEAT_ONLY',
      verified: false,
      reason: 'SELLER_IDENTITY_NOT_VERIFIED',
    });

    // 4. Stale heartbeat (>120s ago) on COLLECTOR_HEARTBEAT_ONLY -> PAUSED_PC_OFFLINE
    const staleHbNow = now + 150_000;
    const staleHbStatus = await bridge.getStatus(d1, 'shop-tt-01', staleHbNow);
    assert.ok(staleHbStatus);
    assert.equal(staleHbStatus.storedStatus, 'COLLECTOR_HEARTBEAT_ONLY');
    assert.equal(staleHbStatus.effectiveStatus, 'PAUSED_PC_OFFLINE');
    const staleHbVerify = await bridge.verifySession(d1, 'shop-tt-01', staleHbNow);
    assert.deepEqual(staleHbVerify, {
      status: 'PAUSED_PC_OFFLINE',
      verified: false,
      reason: 'NO_COLLECTOR_HEARTBEAT',
    });

    // 5. Forged or invalid SellerIdentityProof must fail closed
    await assert.rejects(
      () =>
        bridge.recordHeartbeat(d1, {
          shopId: 'shop-tt-01',
          now,
          sellerVerificationProof: makeValidProof('shop-tt-01', now, { collectorAuthenticated: false }),
        }),
      (err: any) => err?.httpStatus === 403 && err?.code === 'UNAUTHORIZED_SELLER_PROOF'
    );
    await assert.rejects(
      () =>
        bridge.recordHeartbeat(d1, {
          shopId: 'shop-tt-01',
          now,
          sellerVerificationProof: makeValidProof('other-shop', now),
        }),
      (err: any) => err?.httpStatus === 403 && err?.code === 'SHOP_IDENTITY_MISMATCH'
    );
    await assert.rejects(
      () =>
        bridge.recordHeartbeat(d1, {
          shopId: 'shop-tt-01',
          now,
          sellerVerificationProof: makeValidProof('shop-tt-01', now, { verifiedSellerOrigin: 'https://evil.example.com' }),
        }),
      (err: any) => err?.httpStatus === 400 && err?.code === 'INVALID_SELLER_VERIFICATION_PROOF'
    );
    await assert.rejects(
      () =>
        bridge.recordHeartbeat(d1, {
          shopId: 'shop-tt-01',
          now,
          sellerVerificationProof: makeValidProof('shop-tt-01', now, { verifiedAtEpochMs: now - 400_000 }),
        }),
      (err: any) => err?.httpStatus === 400 && err?.code === 'INVALID_SELLER_VERIFICATION_PROOF'
    );
    await assert.rejects(
      () =>
        bridge.recordHeartbeat(d1, {
          shopId: 'shop-tt-01',
          now,
          sellerVerificationProof: makeValidProof('shop-tt-01', now, { proofDigest: 'not-hex' }),
        }),
      (err: any) => err?.httpStatus === 400 && err?.code === 'INVALID_SELLER_VERIFICATION_PROOF'
    );

    await assert.rejects(
      () =>
        bridge.recordHeartbeat(d1, {
          shopId: 'shop-tt-01',
          now,
          sellerVerificationProof: makeValidProof('shop-tt-01', now, { vendorAttestedByServer: false }),
        }),
      (err: any) => err?.httpStatus === 403 && err?.code === 'VENDOR_ATTESTATION_REQUIRED'
    );

    // 5b. Honest MANUAL_LOGIN_REPORTED_UNVERIFIED -> MANUAL_LOGIN_REPORTED_UNVERIFIED (verified=false)
    const manualHb = await bridge.recordHeartbeat(d1, {
      shopId: 'shop-tt-01',
      hostLabel: 'PC-WAREHOUSE-01',
      now,
      sellerVerificationProof: makeValidProof('shop-tt-01', now, {
        proofType: 'MANUAL_LOGIN_REPORTED_UNVERIFIED',
        vendorAttestedByServer: false,
      }),
    });
    assert.equal(manualHb.status, 'MANUAL_LOGIN_REPORTED_UNVERIFIED');
    assert.deepEqual(await bridge.verifySession(d1, 'shop-tt-01', now), {
      status: 'MANUAL_LOGIN_REPORTED_UNVERIFIED',
      verified: false,
      reason: 'VENDOR_ATTESTATION_UNAVAILABLE',
    });

    // 6. Server-attested SellerIdentityProof -> CONNECTED_VERIFIED (still preserves lastSuccessAt: null!)
    const verifiedHb = await bridge.recordHeartbeat(d1, {
      shopId: 'shop-tt-01',
      hostLabel: 'PC-WAREHOUSE-01',
      now,
      sellerVerificationProof: makeValidProof('shop-tt-01', now),
    });
    assert.equal(verifiedHb.status, 'CONNECTED_VERIFIED');
    const verified = await bridge.getStatus(d1, 'shop-tt-01', now);
    assert.ok(verified);
    assert.equal(verified.storedStatus, 'CONNECTED_VERIFIED');
    assert.equal(verified.effectiveStatus, 'CONNECTED_VERIFIED');
    assert.equal(verified.lastSuccessAt, null);
    assert.deepEqual(await bridge.verifySession(d1, 'shop-tt-01', now), {
      status: 'CONNECTED_VERIFIED',
      verified: true,
    });

    // 7. Honest syncReadOnly never claims Worker dispatched Chrome pull
    const syncInfo = await bridge.syncReadOnly(d1, 'shop-tt-01');
    assert.equal(syncInfo.requested, false);
    assert.equal(syncInfo.dispatched, false);
    assert.equal(syncInfo.mode, 'MANUAL_COLLECTOR_PUSH_OR_CSV_ONLY');

    // 8. Real snapshot ingest sets lastSuccessAt; >24h later with live heartbeat -> SYNC_STALE
    await bridge.ingestSnapshot(
      d1,
      r2,
      'shop-tt-01',
      [
        {
          orderSn: 'TT-C3-ORD-01',
          status: 'READY_TO_SHIP',
          totalAmount: 199000,
          providerEventTimestamp: Math.floor(now / 1000),
          items: [{ sku: 'SKU-C3', itemName: 'Test Item', quantity: 1, price: 199000 }],
        },
      ],
      ingestion,
      now
    );

    const liveHeartbeatOldSuccess = now + 25 * 3600 * 1000;
    await bridge.recordHeartbeat(d1, {
      shopId: 'shop-tt-01',
      now: liveHeartbeatOldSuccess,
    });
    const staleSync = await bridge.getStatus(d1, 'shop-tt-01', liveHeartbeatOldSuccess);
    assert.ok(staleSync);
    assert.equal(staleSync.storedStatus, 'CONNECTED_VERIFIED');
    assert.equal(staleSync.effectiveStatus, 'SYNC_STALE');
    const staleSyncVerify = await bridge.verifySession(d1, 'shop-tt-01', liveHeartbeatOldSuccess);
    assert.equal(staleSyncVerify.status, 'SYNC_STALE');
    assert.equal(staleSyncVerify.verified, false);

    // 9. Sticky REAUTH_REQUIRED cannot be cleared even by valid proof heartbeat
    await bridge.requestReauth(d1, 'shop-tt-01', { requestedFrom: 'qa' });
    const stickyHb = await bridge.recordHeartbeat(d1, {
      shopId: 'shop-tt-01',
      now: liveHeartbeatOldSuccess + 1000,
      sellerVerificationProof: makeValidProof('shop-tt-01', liveHeartbeatOldSuccess + 1000),
    });
    assert.equal(stickyHb.status, 'REAUTH_REQUIRED');
    const stickyVerify = await bridge.verifySession(d1, 'shop-tt-01', liveHeartbeatOldSuccess + 1000);
    assert.equal(stickyVerify.status, 'REAUTH_REQUIRED');
    assert.equal(stickyVerify.verified, false);
  });

  it('C4: HMAC signature verification enforces time window, replay protection, and secret length', async () => {
    const nowS = Math.floor(Date.now() / 1000);
    const nonce = 'nonce-12345';
    const body = JSON.stringify({ shopId: 'shop-tt-01', ping: true });

    const sig = signBridgeRequest({
      secret: BRIDGE_SECRET,
      timestamp: String(nowS),
      nonce,
      rawBody: body,
    });

    // Valid
    const validRes = verifyBridgeSignature({
      secret: BRIDGE_SECRET,
      timestamp: String(nowS),
      nonce,
      signature: sig,
      rawBody: body,
    });
    assert.equal(validRes.valid, true);

    // Tampered body
    const tamperedRes = verifyBridgeSignature({
      secret: BRIDGE_SECRET,
      timestamp: String(nowS),
      nonce,
      signature: sig,
      rawBody: JSON.stringify({ shopId: 'shop-tt-01', ping: false }),
    });
    assert.equal(tamperedRes.valid, false);
    assert.equal(tamperedRes.errorCode, 'BRIDGE_SIGNATURE_INVALID');

    // Expired timestamp (>300s)
    const expiredRes = verifyBridgeSignature({
      secret: BRIDGE_SECRET,
      timestamp: String(nowS - 400),
      nonce,
      signature: sig,
      rawBody: body,
    });
    assert.equal(expiredRes.valid, false);
    assert.equal(expiredRes.errorCode, 'BRIDGE_TIMESTAMP_OUT_OF_WINDOW');

    // Short secret (<32 chars)
    const shortSecretRes = verifyBridgeSignature({
      secret: 'short',
      timestamp: String(nowS),
      nonce,
      signature: sig,
      rawBody: body,
    });
    assert.equal(shortSecretRes.valid, false);
    assert.equal(shortSecretRes.errorCode, 'BRIDGE_SECRET_NOT_CONFIGURED');
  });

  it('C5: snapshot ingestion parses orders, updates success timestamp, and is idempotent', async () => {
    const rawDb = buildTestDb();
    const d1 = createD1(rawDb);
    const r2 = createR2();
    const bridge = new TikTokBridgeService();
    const ingestion = new WebhookIngestionService();

    rawDb.exec(`
      INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, created_at, updated_at)
      VALUES ('shop-tt-01', 'shop-tt-01', 'tiktok', 'Shop TikTok 1', 'ACTIVE', 1000, 1000);
      INSERT INTO tiktok_bridge_sessions (shop_id, status, profile_key, updated_at)
      VALUES ('shop-tt-01', 'CONNECTED_VERIFIED', 'tiktok-shop-shop-tt-01', 1000);
    `);

    const orderPayload = {
      orderSn: 'TT-ORD-999',
      status: 'READY_TO_SHIP',
      createTime: 1732000000,
      totalAmount: 250000,
      currency: 'VND',
      buyerName: 'Nguyen Van A',
      buyerPhone: '0901234567',
      items: [
        { sku: 'SKU-TT-01', itemName: 'Máy sấy tóc ion', quantity: 1, price: 250000 },
      ],
    };

    // 1. Ingest snapshot
    const res1 = await bridge.ingestSnapshot(d1, r2, 'shop-tt-01', [orderPayload], ingestion);
    assert.equal(res1.ingested, 1);
    assert.equal(res1.duplicate, 0);

    // Verify order in D1
    const dbOrder = rawDb.prepare(`SELECT order_sn, status, total_amount FROM orders WHERE order_sn = 'TT-ORD-999'`).get() as any;
    assert.equal(dbOrder.order_sn, 'TT-ORD-999');
    assert.equal(dbOrder.status, 'READY_TO_SHIP');
    assert.equal(dbOrder.total_amount, 250000);

    // 2. Re-ingesting same snapshot is idempotent (duplicate = 1)
    const res2 = await bridge.ingestSnapshot(d1, r2, 'shop-tt-01', [orderPayload], ingestion);
    assert.equal(res2.duplicate, 1);
    assert.equal(res2.ingested, 0);

    // 3. Empty/zero-success batch or allowSessionVerification:false never promotes WAITING_USER_LOGIN
    rawDb.exec(`
      INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, created_at, updated_at)
      VALUES ('shop-tt-02', 'shop-tt-02', 'tiktok', 'Shop TikTok 2', 'ACTIVE', 1000, 1000);
    `);
    await bridge.connect(d1, 'shop-tt-02', 'staff-01');
    const emptyRes = await bridge.ingestSnapshot(d1, r2, 'shop-tt-02', [], ingestion, 2000);
    assert.equal(emptyRes.lastSuccessAt, null);
    const s2AfterEmpty = await bridge.getStatus(d1, 'shop-tt-02', 2000);
    assert.equal(s2AfterEmpty?.storedStatus, 'WAITING_USER_LOGIN');
    assert.equal(s2AfterEmpty?.lastSuccessAt, null);

    const staffOrder = {
      orderSn: 'TT-ORD-STAFF-02',
      status: 'READY_TO_SHIP',
      createTime: 1732000100,
      totalAmount: 180000,
      items: [{ sku: 'SKU-TT-02', itemName: 'Item 2', quantity: 1, price: 180000 }],
    };
    const staffIngest = await bridge.ingestSnapshot(d1, r2, 'shop-tt-02', [staffOrder], ingestion, 3000, {
      allowSessionVerification: false,
    });
    assert.equal(staffIngest.ingested, 1);
    const s2AfterStaff = await bridge.getStatus(d1, 'shop-tt-02', 3000);
    assert.equal(s2AfterStaff?.storedStatus, 'WAITING_USER_LOGIN');
    assert.equal(s2AfterStaff?.lastSuccessAt, 3000);

    // 4. Sticky REAUTH_REQUIRED rejects snapshot ingestion with 409 SESSION_REAUTH_REQUIRED
    await bridge.requestReauth(d1, 'shop-tt-02', { requestedFrom: 'qa' });
    await assert.rejects(
      () => bridge.ingestSnapshot(d1, r2, 'shop-tt-02', [staffOrder], ingestion, 4000),
      (err: any) => err?.httpStatus === 409 && err?.code === 'SESSION_REAUTH_REQUIRED'
    );
  });

  it('C6: UI and internal routes enforce security, profile override blocks, and collector provenance', async () => {
    const rawDb = buildTestDb();
    const d1 = createD1(rawDb);
    const r2 = createR2();
    const bridge = new TikTokBridgeService();
    const ingestion = new WebhookIngestionService();

    rawDb.exec(`
      INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, created_at, updated_at)
      VALUES ('shop-tt-01', 'shop-tt-01', 'tiktok', 'Shop TikTok 1', 'ACTIVE', 1000, 1000),
             ('shop-tt-02', 'shop-tt-02', 'tiktok', 'Shop TikTok 2', 'ACTIVE', 1000, 1000);
      INSERT INTO tiktok_bridge_sessions (shop_id, status, profile_key, updated_at)
      VALUES ('shop-tt-01', 'CONNECTED_VERIFIED', 'tiktok-shop-shop-tt-01', 1000);
    `);

    const app = new Hono<{ Bindings: any; Variables: any }>();
    app.use('*', async (c, next) => {
      c.env = {
        DB: d1,
        BUCKET: r2,
        TIKTOK_BRIDGE_SECRET: BRIDGE_SECRET,
      };
      // Set staff claims
      c.set('staffClaims', {
        sub: 'user-01',
        role: 'ADMIN',
        allowedShopIds: ['*'],
        tenantId: 'default',
      });
      return next();
    });

    app.route(
      '/api/v1/channels/tiktok/bridge',
      createTikTokBridgeRoutes({
        bridgeService: bridge,
        ingestionService: ingestion,
        enforceRbac: () => {},
        isForbiddenError: () => false,
      })
    );

    app.route(
      '/api/internal/tiktok-bridge',
      createTikTokInternalBridgeRoutes({
        bridgeService: bridge,
        ingestionService: ingestion,
      })
    );

    const signAndSendInternal = async (routePath: string, payload: unknown, nonce: string) => {
      const nowS = Math.floor(Date.now() / 1000);
      const rawBody = JSON.stringify(payload);
      const sig = signBridgeRequest({
        secret: BRIDGE_SECRET,
        timestamp: String(nowS),
        nonce,
        rawBody,
      });
      return app.request(routePath, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-omihub-bridge-signature': sig,
          'x-omihub-bridge-timestamp': String(nowS),
          'x-omihub-bridge-nonce': nonce,
        },
        body: rawBody,
      });
    };

    // 1. UI route: GET /status
    const resStatus = await app.request('/api/v1/channels/tiktok/bridge/status?shopId=shop-tt-01');
    assert.equal(resStatus.status, 200);

    // 2. UI route: Secret rejection in POST /connect
    const resSecret = await app.request('/api/v1/channels/tiktok/bridge/connect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ shopId: 'shop-tt-01', password: 'secretpassword' }),
    });
    assert.equal(resSecret.status, 400);
    const jsonSecret = await resSecret.json();
    assert.equal(jsonSecret.error?.code, 'BRIDGE_FORBIDDEN_SECRET_FIELD');

    // 2B. UI route: Client profile override fields are rejected with 400 BRIDGE_FORBIDDEN_PROFILE_OVERRIDE
    for (const field of ['profileDir', 'profile_dir', 'profilePath', 'profile_path', 'userDataDir', 'user_data_dir', 'profileKey', 'profile_key']) {
      const resOverride = await app.request('/api/v1/channels/tiktok/bridge/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ shopId: 'shop-tt-01', [field]: 'C:\\Users\\Admin\\AppData\\Local\\Google\\Chrome\\User Data' }),
      });
      assert.equal(resOverride.status, 400);
      const jsonOverride = await resOverride.json();
      assert.equal(jsonOverride.error?.code, 'BRIDGE_FORBIDDEN_PROFILE_OVERRIDE');
    }

    // 2C. UI route: Staff JWT heartbeat ALWAYS fails closed with 403 STAFF_HEARTBEAT_FORBIDDEN
    const resStaffHb = await app.request('/api/v1/channels/tiktok/bridge/heartbeat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ shopId: 'shop-tt-02', hostLabel: 'FORGED-UI-HOST' }),
    });
    assert.equal(resStaffHb.status, 403);
    const jsonStaffHb = await resStaffHb.json();
    assert.equal(jsonStaffHb.error?.code, 'STAFF_HEARTBEAT_FORBIDDEN');

    // 2D. UI route: Staff JWT ingest-snapshot never verifies Chrome session
    await bridge.connect(d1, 'shop-tt-02', 'user-01');
    const resStaffIngest = await app.request('/api/v1/channels/tiktok/bridge/ingest-snapshot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        shopId: 'shop-tt-02',
        orders: [
          {
            orderSn: 'TT-STAFF-INGEST-01',
            status: 'READY_TO_SHIP',
            totalAmount: 150000,
            createTime: 1732000200,
            items: [{ sku: 'SKU-S1', itemName: 'Staff Item', quantity: 1, price: 150000 }],
          },
        ],
      }),
    });
    assert.equal(resStaffIngest.status, 200);
    const s2AfterStaffRoute = await bridge.getStatus(d1, 'shop-tt-02');
    assert.equal(s2AfterStaffRoute?.storedStatus, 'WAITING_USER_LOGIN');

    // 3. UI route: Disconnect without confirmation is rejected
    const resNoConfirm = await app.request('/api/v1/channels/tiktok/bridge/disconnect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ shopId: 'shop-tt-01', confirmed: false }),
    });
    assert.equal(resNoConfirm.status, 400);

    // 4. Internal route: Heartbeat with valid HMAC
    const nowS = Math.floor(Date.now() / 1000);
    const nonce = 'internal-nonce-001';
    const hbBody = JSON.stringify({ shopId: 'shop-tt-01', hostLabel: 'WAREHOUSE-PC' });
    const hbSig = signBridgeRequest({
      secret: BRIDGE_SECRET,
      timestamp: String(nowS),
      nonce,
      rawBody: hbBody,
    });

    const resHb = await app.request('/api/internal/tiktok-bridge/heartbeat', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-omihub-bridge-signature': hbSig,
        'x-omihub-bridge-timestamp': String(nowS),
        'x-omihub-bridge-nonce': nonce,
      },
      body: hbBody,
    });
    assert.equal(resHb.status, 200);

    // 5. Internal route: Replay same nonce is rejected
    const resReplay = await app.request('/api/internal/tiktok-bridge/heartbeat', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-omihub-bridge-signature': hbSig,
        'x-omihub-bridge-timestamp': String(nowS),
        'x-omihub-bridge-nonce': nonce,
      },
      body: hbBody,
    });
    assert.equal(resReplay.status, 401);
    const jsonReplay = await resReplay.json();
    assert.equal(jsonReplay.error?.code, 'BRIDGE_REPLAY');

    // 6. Internal route: Bare heartbeat on shop-tt-02 -> COLLECTOR_HEARTBEAT_ONLY
    const resBareHb2 = await signAndSendInternal(
      '/api/internal/tiktok-bridge/heartbeat',
      { shopId: 'shop-tt-02', hostLabel: 'WAREHOUSE-PC-2' },
      'internal-nonce-002'
    );
    assert.equal(resBareHb2.status, 200);
    const jsonBareHb2 = await resBareHb2.json();
    assert.equal(jsonBareHb2.data?.status, 'COLLECTOR_HEARTBEAT_ONLY');

    // 7. Internal route: Mismatched verifiedShopId in proof -> 403 SHOP_IDENTITY_MISMATCH
    const proofNow = Date.now();
    const resMismatchProof = await signAndSendInternal(
      '/api/internal/tiktok-bridge/heartbeat',
      {
        shopId: 'shop-tt-02',
        sellerVerificationProof: makeValidProof('shop-tt-01', proofNow),
      },
      'internal-nonce-003'
    );
    assert.equal(resMismatchProof.status, 403);
    const jsonMismatchProof = await resMismatchProof.json();
    assert.equal(jsonMismatchProof.error?.code, 'SHOP_IDENTITY_MISMATCH');

    // 8. Internal route: Self-attested SELLER_CENTER_SESSION_VERIFIED (even spoofing flags) rejects 403 VENDOR_ATTESTATION_REQUIRED;
    //    MANUAL_LOGIN_REPORTED_UNVERIFIED persists honestly as unverified manual login report.
    const resForgedSelfAttested = await signAndSendInternal(
      '/api/internal/tiktok-bridge/heartbeat',
      {
        shopId: 'shop-tt-02',
        hostLabel: 'WAREHOUSE-PC-2',
        sellerVerificationProof: makeValidProof('shop-tt-02', proofNow, {
          collectorAuthenticated: true,
          vendorAttestedByServer: true,
        }),
      },
      'internal-nonce-004'
    );
    assert.equal(resForgedSelfAttested.status, 403);
    const jsonForgedSelfAttested = await resForgedSelfAttested.json();
    assert.equal(jsonForgedSelfAttested.error?.code, 'VENDOR_ATTESTATION_REQUIRED');

    const resManualReport = await signAndSendInternal(
      '/api/internal/tiktok-bridge/heartbeat',
      {
        shopId: 'shop-tt-02',
        hostLabel: 'WAREHOUSE-PC-2',
        sellerVerificationProof: {
          proofType: 'MANUAL_LOGIN_REPORTED_UNVERIFIED',
          verifiedShopId: 'shop-tt-02',
          verifiedSellerOrigin: 'https://seller-vn.tiktok.com',
          maskedAccountIdentity: 'shop_***@gmail.com',
          verifiedAtEpochMs: proofNow,
          proofDigest: 'a1b2c3d4e5f60718293a4b5c6d7e8f90',
        },
      },
      'internal-nonce-004b'
    );
    assert.equal(resManualReport.status, 200);
    const jsonManualReport = await resManualReport.json();
    assert.equal(jsonManualReport.data?.status, 'MANUAL_LOGIN_REPORTED_UNVERIFIED');

    // 9. Internal route: Snapshot sourceShopId mismatch -> 403 SHOP_IDENTITY_MISMATCH; REAUTH_REQUIRED -> 409
    const resSnapMismatch = await signAndSendInternal(
      '/api/internal/tiktok-bridge/snapshot',
      { shopId: 'shop-tt-02', sourceShopId: 'shop-tt-01', orders: [] },
      'internal-nonce-005'
    );
    assert.equal(resSnapMismatch.status, 403);
    const jsonSnapMismatch = await resSnapMismatch.json();
    assert.equal(jsonSnapMismatch.error?.code, 'SHOP_IDENTITY_MISMATCH');

    await bridge.requestReauth(d1, 'shop-tt-02', { requestedFrom: 'admin' });
    const resSnapReauth = await signAndSendInternal(
      '/api/internal/tiktok-bridge/snapshot',
      { shopId: 'shop-tt-02', verifiedShopId: 'shop-tt-02', orders: [] },
      'internal-nonce-006'
    );
    assert.equal(resSnapReauth.status, 409);
    const jsonSnapReauth = await resSnapReauth.json();
    assert.equal(jsonSnapReauth.error?.code, 'SESSION_REAUTH_REQUIRED');
  });
});

describe('R39 dedicated TikTok catalog collector ingress',()=>{
  const shopId='1234567890123456789';
  const fixtureKey='catalog-test-fixture-'+ 'x'.repeat(40);
  const endpoint='/api/internal/tiktok-bridge/catalog-page';
  it('requires dedicated authentication and exact seller, rejects replay, preserves physical stock and auto-activates exact 1:1 SKU matches',async()=>{
    const raw=buildTestDb();
    try{
      raw.prepare("INSERT INTO shops(id,shop_id,channel,shop_name,auth_status,created_at,updated_at) VALUES(?,?,'tiktok','Fixture','ACTIVE',1,1)").run('catalog-shop',shopId);
      raw.exec("INSERT INTO inventory(id,sku,product_name,stock_quantity,reserved_quantity,updated_at) VALUES('a','A','A',600,30,1)");
      const db=createD1(raw), app=new Hono();
      app.route('/api/internal/tiktok-bridge',createTikTokInternalBridgeRoutes({bridgeService:new TikTokBridgeService(),ingestionService:new WebhookIngestionService()}));
      const page=(number=1,revision=0)=>({
        purpose:'TIKTOK_CATALOG_PAGE_V1',shopId,expectedRevision:revision,origin:'https://seller-vn.tiktok.com',
        endpoint:'/api/v1/product/local/products/list',httpStatus:200,observedAt:Date.now(),
        seller:{sellerId:shopId,region:'VN',isVisible:true},
        catalog:{code:0,data:{page_number:number,page_size:1,total_product_count:2,products:[
          {product_id:String(100+number),seller_id:shopId,region:{code:'VN'},product_name:'Fixture',product_status:2,
          total_sku_count:1,is_multi_warehouse:false,image:{thumb_url_list:['https://example.test/item.png']},
          skus:[{id:String(200+number),seller_sku:'A',properties:[],base_price:{currency:'VND',sale_price:'12000'},quantities:[{available_quantity:0}]}]}
        ]}}
      });
      const send=(body:unknown,nonce:string,opts:{key?:string;configured?:string|null;timestamp?:string;tamper?:boolean}={})=>{
        const rawBody=JSON.stringify(body),timestamp=opts.timestamp??String(Math.floor(Date.now()/1000));
        const signature=signBridgeRequest({secret:opts.key??fixtureKey,timestamp,nonce,rawBody});
        return app.request(endpoint,{method:'POST',headers:{'Content-Type':'application/json',
          'X-OmiHub-Bridge-Timestamp':timestamp,'X-OmiHub-Bridge-Nonce':nonce,'X-OmiHub-Bridge-Signature':signature},
          body:rawBody+(opts.tamper?' ':'')},{DB:db,TIKTOK_BRIDGE_SECRET:BRIDGE_SECRET,TIKTOK_CATALOG_BRIDGE_SECRET:opts.configured===null?undefined:opts.configured??fixtureKey});
      };
      const nonce=(i:number)=>i.toString(16).padStart(32,'0');
      assert.equal((await send(page(),nonce(1),{configured:null})).status,503);
      assert.equal((await send(page(),nonce(2),{configured:BRIDGE_SECRET})).status,503);
      assert.equal((await send(page(),nonce(3),{key:BRIDGE_SECRET})).status,401);
      assert.equal((await send(page(),nonce(4),{tamper:true})).status,401);
      assert.equal((await send(page(),nonce(5),{timestamp:'1000'})).status,401);
      assert.equal((await send({...page(),origin:'https://example.test'},nonce(6))).status,400);
      assert.equal((await send({...page(),observedAt:1},nonce(7))).status,400);
      assert.equal((await send({...page(),seller:{sellerId:'999',region:'VN',isVisible:true}},nonce(8))).status,403);
      assert.equal((await send(page(2),nonce(9))).status,400);
      assert.equal((await send({...page(),catalog:{...page().catalog,cookie:'fixture-rejected'}},nonce(10))).status,400);
      assert.equal(raw.prepare('SELECT COUNT(*) n FROM inventory_catalog_variants').get()?.n,0);
      const first=await send(page(),nonce(11));
      assert.equal(first.status,200,await first.clone().text());
      assert.equal(first.headers.get('cache-control'),'no-store');
      assert.equal((await first.json() as any).data.nextCursor,'2');
      assert.equal((await send(page(),nonce(11))).status,409);
      assert.equal((await send(page(2,1),nonce(11))).status,401);
      const second=await send(page(2,1),nonce(12));
      assert.equal(second.status,200,await second.clone().text());
      assert.equal((await second.json() as any).data.completed,true);
      assert.equal((await send(page(1,2),nonce(13))).status,409);
      assert.equal(raw.prepare('SELECT COUNT(*) n FROM inventory_catalog_variants').get()?.n,2);
      assert.equal(raw.prepare("SELECT COUNT(*) n FROM audit_logs WHERE action='TIKTOK_CATALOG_NONCE'").get()?.n,2);
      assert.equal(raw.prepare("SELECT stock_quantity FROM inventory WHERE sku='A'").get()?.stock_quantity,600);
      assert.equal(raw.prepare('SELECT COUNT(*) n FROM inventory_active_recipe_versions').get()?.n,2);
    }finally{raw.close();}
  });
});
