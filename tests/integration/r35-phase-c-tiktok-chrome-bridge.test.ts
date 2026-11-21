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
} from '../../services/app/src/modules/channels/tiktok/tiktok-bridge.service.ts';
import {
  createTikTokBridgeRoutes,
  createTikTokInternalBridgeRoutes,
} from '../../services/app/src/modules/channels/tiktok/tiktok-bridge.routes.ts';
import {
  resolveIsolatedProfileDir,
  buildManualLoginLaunchSpec,
  signBridgeRequest,
} from '../../ops/dev/tiktok-chrome-bridge-helper.mjs';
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

describe('R35 Phase C — TikTok Chrome Seller Center Bridge', () => {
  it('C1: helper functions isolate profile dir and strictly refuse everyday Chrome path', () => {
    const profileDir = resolveIsolatedProfileDir('shop-tiktok-01');
    assert.ok(profileDir.includes('shop-tiktok-01'));
    assert.ok(profileDir.includes('browser-profiles'));

    // Throws on path traversal
    assert.throws(() => resolveIsolatedProfileDir('../../etc/passwd'));

    // Throws if pointing toward everyday Chrome User Data
    assert.throws(() =>
      resolveIsolatedProfileDir('shop1', 'C:\\Users\\Admin\\AppData\\Local\\Google\\Chrome\\User Data')
    );

    const spec = buildManualLoginLaunchSpec('shop-tiktok-01');
    assert.equal(spec.shopId, 'shop-tiktok-01');
    assert.ok(spec.chromeArgs.some((arg: string) => arg.includes('--user-data-dir=')));
    assert.ok(spec.chromeArgs.includes('https://seller-vn.tiktok.com'));
  });

  it('C2: rejects forbidden secret fields recursively at any depth', () => {
    assert.equal(hasForbiddenSecretKeys({ shopId: 'shop-01', safeField: 'hello' }), false);
    assert.equal(hasForbiddenSecretKeys({ shopId: 'shop-01', cookie: 'session=xyz' }), true);
    assert.equal(hasForbiddenSecretKeys({ shopId: 'shop-01', nested: { password: '123' } }), true);
    assert.equal(hasForbiddenSecretKeys({ shopId: 'shop-01', tokens: [{ access_token: 'abc' }] }), true);
    assert.equal(hasForbiddenSecretKeys({ shopId: 'shop-01', cdp_url: 'ws://...' }), true);
    assert.equal(hasForbiddenSecretKeys({ shopId: 'shop-01', localStorage: {} }), true);
  });

  it('C3: computes staleness on read without rewriting session row', async () => {
    const rawDb = buildTestDb();
    const d1 = createD1(rawDb);
    const bridge = new TikTokBridgeService();

    // Seed TikTok shop
    rawDb.exec(`
      INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, created_at, updated_at)
      VALUES ('shop-tt-01', 'shop-tt-01', 'tiktok', 'Shop TikTok 1', 'ACTIVE', 1000, 1000);
    `);

    // 1. Initial status -> null before connect
    const initial = await bridge.getStatus(d1, 'shop-tt-01');
    assert.equal(initial, null);

    // 2. Connect -> WAITING_USER_LOGIN
    const connectRes = await bridge.connect(d1, 'shop-tt-01', 'staff-01');
    assert.equal(connectRes.status, 'WAITING_USER_LOGIN');
    assert.ok(connectRes.chromeArgs.length > 0);

    // 3. Heartbeat -> CONNECTED_VERIFIED
    const now = Date.now();
    await bridge.recordHeartbeat(d1, {
      shopId: 'shop-tt-01',
      hostLabel: 'PC-WAREHOUSE-01',
      maskedAccountIdentity: 'shop_***@gmail.com',
      now,
    });
    const verified = await bridge.getStatus(d1, 'shop-tt-01', now);
    assert.ok(verified);
    assert.equal(verified.storedStatus, 'CONNECTED_VERIFIED');
    assert.equal(verified.effectiveStatus, 'CONNECTED_VERIFIED');

    // 4. Stale heartbeat (>120s ago) -> effective status PAUSED_PC_OFFLINE while storedStatus remains CONNECTED_VERIFIED
    const staleNow = now + 150_000;
    const stale = await bridge.getStatus(d1, 'shop-tt-01', staleNow);
    assert.ok(stale);
    assert.equal(stale.storedStatus, 'CONNECTED_VERIFIED');
    assert.equal(stale.effectiveStatus, 'PAUSED_PC_OFFLINE');

    // 5. Stale success (>24h ago) with live heartbeat -> effective status SYNC_STALE
    const liveHeartbeatOldSuccess = now + 25 * 3600 * 1000;
    await bridge.recordHeartbeat(d1, {
      shopId: 'shop-tt-01',
      now: liveHeartbeatOldSuccess,
    });
    const staleSync = await bridge.getStatus(d1, 'shop-tt-01', liveHeartbeatOldSuccess);
    assert.ok(staleSync);
    assert.equal(staleSync.storedStatus, 'CONNECTED_VERIFIED');
    assert.equal(staleSync.effectiveStatus, 'SYNC_STALE');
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
  });

  it('C6: UI and internal routes enforce security and secret rejection', async () => {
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
  });
});
