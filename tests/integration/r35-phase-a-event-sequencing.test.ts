import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { app } from '../../services/app/src/index.ts';
import { encryptSecret } from '../../services/app/src/core/crypto-vault.ts';
import {
  normalizeProviderTimestampMs,
  classifyStatusTransition,
} from '../../services/app/src/modules/channels/order-event-cursor.service.ts';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';

const MIGRATIONS_DIR = path.resolve(import.meta.dirname, '../../services/app/migrations');
const MASTER_KEY = 'r35-phase-a-master-key-32-chars!!';
const JWT_SECRET = 'r35-phase-a-jwt-secret-32-chars!!';

function buildPhaseADb(include0008 = true): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  const files = [
    '0001_initial_schema.sql',
    '0002_saas_modules_schema.sql',
    '0003_schema_fixes.sql',
    '0004_oauth_sessions.sql',
    '0005_marketplace_apps.sql',
    '0006_packing_proof_index.sql',
    '0007_d1_quota_indexes.sql',
  ];
  if (include0008) files.push('0008_order_event_sequencing.sql');
  for (const m of files) {
    db.exec(readFileSync(path.join(MIGRATIONS_DIR, m), 'utf8'));
  }
  return db;
}

function signLazadaPush(secret: string, appKey: string, rawBody: string): string {
  return crypto.createHmac('sha256', secret).update(`${appKey}${rawBody}`).digest('hex').toUpperCase();
}

function signShopeeWebhook(secret: string, webhookUrl: string, rawBody: string): string {
  return crypto.createHmac('sha256', secret).update(`${webhookUrl}|${rawBody}`).digest('hex');
}

async function seedLazadaShop(
  db: DatabaseSync,
  shopId: string,
  appKey: string,
  appSecret: string
): Promise<void> {
  const enc = await encryptSecret(appSecret, MASTER_KEY);
  const now = Date.now();
  db.prepare(
    `INSERT INTO shops (id, channel, shop_id, shop_name, partner_id, partner_key, app_category, auth_status, created_at, updated_at)
     VALUES (?, 'lazada', ?, ?, ?, ?, 'inhouse', 'ACTIVE', ?, ?);`
  ).run(`shop_${shopId}`, shopId, `Shop ${shopId}`, appKey, enc, now, now);
}

describe('R35 Phase A: Tenant-Scoped Order Event Sequencing, Atomic CAS & Provider State Graph', () => {
  it('TC-R35-A01: normalizes Unix seconds, Unix milliseconds, ISO dates, and rejects invalid/zero timestamps', () => {
    assert.equal(normalizeProviderTimestampMs(1800000200), 1800000200000);
    assert.equal(normalizeProviderTimestampMs('1800000200'), 1800000200000);
    assert.equal(normalizeProviderTimestampMs(1800000200000), 1800000200000);
    assert.equal(normalizeProviderTimestampMs('2026-11-21T16:00:00.000Z'), Date.parse('2026-11-21T16:00:00.000Z'));
    assert.equal(normalizeProviderTimestampMs(0), null);
    assert.equal(normalizeProviderTimestampMs(-100), null);
    assert.equal(normalizeProviderTimestampMs('0'), null);
    assert.equal(normalizeProviderTimestampMs('not-a-timestamp'), null);
    assert.equal(normalizeProviderTimestampMs(undefined), null);
  });

  it('TC-R35-A02: provider state graph allows post-SHIPPED reversals/cancels/refunds and blocks backward regressions', () => {
    assert.equal(classifyStatusTransition('lazada', 'READY_TO_SHIP', 'SHIPPED'), 'FORWARD');
    assert.equal(classifyStatusTransition('lazada', 'SHIPPED', 'DELIVERED'), 'FORWARD');
    assert.equal(classifyStatusTransition('lazada', 'SHIPPED', 'CANCELLED'), 'VALID_POST_SHIP_REVERSAL');
    assert.equal(classifyStatusTransition('lazada', 'SHIPPED', 'REVERSE_ORDER'), 'VALID_POST_SHIP_REVERSAL');
    assert.equal(classifyStatusTransition('lazada', 'SHIPPED', 'RETURNED'), 'VALID_POST_SHIP_REVERSAL');
    assert.equal(classifyStatusTransition('lazada', 'SHIPPED', 'REFUNDED'), 'VALID_POST_SHIP_REVERSAL');
    assert.equal(classifyStatusTransition('lazada', 'DELIVERED', 'RETURNED'), 'VALID_POST_SHIP_REVERSAL');
    assert.equal(classifyStatusTransition('lazada', 'SHIPPED', 'READY_TO_SHIP'), 'BACKWARD_REGRESSION');
    assert.equal(classifyStatusTransition('lazada', 'CANCELLED', 'READY_TO_SHIP'), 'BACKWARD_REGRESSION');
    assert.equal(classifyStatusTransition('lazada', 'COMPLETED', 'SHIPPED'), 'BACKWARD_REGRESSION');
  });

  it('TC-R35-A03: blocks delayed older signed READY_TO_SHIP after newer SHIPPED without R2 bloat, price loss, or warehouse regression', async () => {
    const db = buildPhaseADb(true);
    const r2 = createR2();
    const shopId = 'LZD_SHOP_A03';
    const appKey = 'LZD_APP_A03';
    const secret = 'LZD_SECRET_A03';
    await seedLazadaShop(db, shopId, appKey, secret);
    const env = {
      DB: createD1(db),
      BUCKET: r2.bucket,
      EVIDENCE_BUCKET: r2.bucket,
      OMIHUB_JWT_SECRET: JWT_SECRET,
      OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
      OMIHUB_ENFORCE_AUTH: 'true',
      ENVIRONMENT: 'production' as const,
    };

    const sn = 'LZD-A03-OUTOFORDER';
    const newerRaw = JSON.stringify({
      seller_id: shopId,
      message_type: 0,
      data: { trade_order_id: sn, order_status: 'shipped', status_update_time: 1800000200, price: 350000 },
      site: 'lazada_vn',
    });
    const res1 = await app.fetch(
      new Request('https://omihub.api/api/webhooks/lazada', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: signLazadaPush(secret, appKey, newerRaw) },
        body: newerRaw,
      }),
      env as any
    );
    assert.equal(res1.status, 200);
    assert.equal(r2.store.size, 1);

    // Advance warehouse_status to verify delayed event also preserves warehouse progress
    db.prepare("UPDATE orders SET warehouse_status = 'CHO_GIAO_HANG' WHERE order_sn = ?").run(sn);

    const olderRaw = JSON.stringify({
      seller_id: shopId,
      message_type: 0,
      data: { trade_order_id: sn, order_status: 'ready_to_ship', status_update_time: 1800000000, price: 120000 },
      site: 'lazada_vn',
    });
    const res2 = await app.fetch(
      new Request('https://omihub.api/api/webhooks/lazada', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: signLazadaPush(secret, appKey, olderRaw) },
        body: olderRaw,
      }),
      env as any
    );
    assert.equal(res2.status, 200);
    const body2 = (await res2.json()) as any;
    assert.equal(body2.success, true);
    assert.equal(body2.data.acknowledged, true);
    assert.equal(body2.data.action, 'ACK_SKIPPED_STALE');
    assert.equal(body2.data.skippedStale, true);

    const orderRow = db.prepare('SELECT status, warehouse_status, total_amount FROM orders WHERE order_sn = ?').get(sn) as any;
    assert.equal(orderRow.status, 'SHIPPED');
    assert.equal(orderRow.warehouse_status, 'CHO_GIAO_HANG');
    assert.equal(orderRow.total_amount, 350000);
    assert.equal(r2.store.size, 1, 'Stale skipped event must not store extra R2 object');

    const ledgerRows = db.prepare('SELECT outcome FROM order_event_ledger WHERE order_sn = ? ORDER BY created_at ASC').all(sn) as any[];
    assert.deepEqual(ledgerRows.map((r) => r.outcome), ['APPLY_NEW', 'ACK_SKIPPED_STALE']);
  });

  it('TC-R35-A04: accepts legitimate later CANCELLED/RETURNED/REFUNDED/REVERSE_ORDER transitions after SHIPPED', async () => {
    const db = buildPhaseADb(true);
    const r2 = createR2();
    const shopId = 'LZD_SHOP_A04';
    const appKey = 'LZD_APP_A04';
    const secret = 'LZD_SECRET_A04';
    await seedLazadaShop(db, shopId, appKey, secret);
    const env = {
      DB: createD1(db),
      BUCKET: r2.bucket,
      EVIDENCE_BUCKET: r2.bucket,
      OMIHUB_JWT_SECRET: JWT_SECRET,
      OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
      OMIHUB_ENFORCE_AUTH: 'true',
      ENVIRONMENT: 'production' as const,
    };

    const transitions = [
      { sn: 'LZD-REV-1', nextStatus: 'cancelled', messageType: 0, expected: 'CANCELLED' },
      { sn: 'LZD-REV-2', nextStatus: 'returned', messageType: 0, expected: 'RETURNED' },
      { sn: 'LZD-REV-3', nextStatus: 'refunded', messageType: 0, expected: 'REFUNDED' },
      { sn: 'LZD-REV-4', nextStatus: undefined, messageType: 2, expected: 'REVERSE_ORDER' },
    ];

    for (const tc of transitions) {
      const shipRaw = JSON.stringify({
        seller_id: shopId,
        message_type: 0,
        data: { trade_order_id: tc.sn, order_status: 'shipped', status_update_time: 1800000100, price: 420000 },
      });
      const rShip = await app.fetch(
        new Request('https://omihub.api/api/webhooks/lazada', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: signLazadaPush(secret, appKey, shipRaw) },
          body: shipRaw,
        }),
        env as any
      );
      assert.equal(rShip.status, 200);

      const revRaw = JSON.stringify({
        seller_id: shopId,
        message_type: tc.messageType,
        data: {
          trade_order_id: tc.sn,
          ...(tc.nextStatus ? { order_status: tc.nextStatus } : {}),
          status_update_time: 1800000500,
        },
      });
      const rRev = await app.fetch(
        new Request('https://omihub.api/api/webhooks/lazada', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: signLazadaPush(secret, appKey, revRaw) },
          body: revRaw,
        }),
        env as any
      );
      assert.equal(rRev.status, 200);
      const revJson = (await rRev.json()) as any;
      assert.equal(revJson.data.action, 'APPLY_UPDATE');

      const row = db.prepare('SELECT status, total_amount FROM orders WHERE order_sn = ?').get(tc.sn) as any;
      assert.equal(row.status, tc.expected);
      assert.equal(row.total_amount, 420000, 'Price preserved across status-only reversal push');
    }
  });

  it('TC-R35-A05: handles concurrent competing events deterministically, deduplicates identical retries, flags same-timestamp conflicts, and blocks missing-ts overwrite', async () => {
    const db = buildPhaseADb(true);
    const r2 = createR2();
    const shopId = 'LZD_SHOP_A05';
    const appKey = 'LZD_APP_A05';
    const secret = 'LZD_SECRET_A05';
    await seedLazadaShop(db, shopId, appKey, secret);
    const env = {
      DB: createD1(db),
      BUCKET: r2.bucket,
      EVIDENCE_BUCKET: r2.bucket,
      OMIHUB_JWT_SECRET: JWT_SECRET,
      OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
      OMIHUB_ENFORCE_AUTH: 'true',
      ENVIRONMENT: 'production' as const,
    };

    // 1. Concurrent competing initial events launched simultaneously
    const raceSn = 'LZD-RACE-A05';
    const olderRaw = JSON.stringify({
      seller_id: shopId,
      message_type: 0,
      data: { trade_order_id: raceSn, order_status: 'ready_to_ship', status_update_time: 1800001000, price: 250000 },
    });
    const newerRaw = JSON.stringify({
      seller_id: shopId,
      message_type: 0,
      data: { trade_order_id: raceSn, order_status: 'shipped', status_update_time: 1800001500, price: 250000 },
    });
    const [raceA, raceB] = await Promise.all([
      app.fetch(
        new Request('https://omihub.api/api/webhooks/lazada', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: signLazadaPush(secret, appKey, newerRaw) },
          body: newerRaw,
        }),
        env as any
      ),
      app.fetch(
        new Request('https://omihub.api/api/webhooks/lazada', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: signLazadaPush(secret, appKey, olderRaw) },
          body: olderRaw,
        }),
        env as any
      ),
    ]);
    assert.equal(raceA.status, 200);
    assert.equal(raceB.status, 200);
    const raceRow = db.prepare('SELECT status FROM orders WHERE order_sn = ?').get(raceSn) as any;
    assert.equal(raceRow.status, 'SHIPPED', 'Concurrent race must settle on newer timestamp SHIPPED');

    // 2. Identical duplicate event -> ACK_DUPLICATE, zero extra R2
    const r2BeforeDup = r2.store.size;
    const dupRes = await app.fetch(
      new Request('https://omihub.api/api/webhooks/lazada', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: signLazadaPush(secret, appKey, newerRaw) },
        body: newerRaw,
      }),
      env as any
    );
    const dupJson = (await dupRes.json()) as any;
    assert.equal(dupJson.data.action, 'ACK_DUPLICATE');
    assert.equal(r2.store.size, r2BeforeDup);

    // 3. Same-timestamp conflicting payload -> ACK_CONFLICT_SKIPPED + conflictFlagged=true
    const sameTsConflictRaw = JSON.stringify({
      seller_id: shopId,
      message_type: 0,
      data: { trade_order_id: raceSn, order_status: 'ready_to_ship', status_update_time: 1800001500, price: 999999 },
    });
    const conflictRes = await app.fetch(
      new Request('https://omihub.api/api/webhooks/lazada', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: signLazadaPush(secret, appKey, sameTsConflictRaw) },
        body: sameTsConflictRaw,
      }),
      env as any
    );
    const conflictJson = (await conflictRes.json()) as any;
    assert.equal(conflictJson.data.action, 'ACK_CONFLICT_SKIPPED');
    assert.equal(conflictJson.data.conflictFlagged, true);
    const afterConflictRow = db.prepare('SELECT status, total_amount FROM orders WHERE order_sn = ?').get(raceSn) as any;
    assert.equal(afterConflictRow.status, 'SHIPPED');
    assert.equal(afterConflictRow.total_amount, 250000);

    // 4. Timestamp 0 / missing against cursor with ts > 0 -> ACK_MISSING_TS_SKIPPED
    const zeroTsRaw = JSON.stringify({
      seller_id: shopId,
      message_type: 0,
      data: { trade_order_id: raceSn, order_status: 'cancelled', status_update_time: 0 },
    });
    const zeroTsRes = await app.fetch(
      new Request('https://omihub.api/api/webhooks/lazada', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: signLazadaPush(secret, appKey, zeroTsRaw) },
        body: zeroTsRaw,
      }),
      env as any
    );
    const zeroTsJson = (await zeroTsRes.json()) as any;
    assert.equal(zeroTsJson.data.action, 'ACK_MISSING_TS_SKIPPED');
    assert.equal((db.prepare('SELECT status FROM orders WHERE order_sn = ?').get(raceSn) as any).status, 'SHIPPED');

    // 5. Tampered signature -> 401 and cross-shop same order_sn -> 400 ORDER_TENANT_COLLISION
    const badSigRes = await app.fetch(
      new Request('https://omihub.api/api/webhooks/lazada', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'DEADBEEF' },
        body: newerRaw,
      }),
      env as any
    );
    assert.equal(badSigRes.status, 401);

    await seedLazadaShop(db, 'LZD_SHOP_B', 'APP_B', 'SECRET_B');
    const crossShopRaw = JSON.stringify({
      seller_id: 'LZD_SHOP_B',
      message_type: 0,
      data: { trade_order_id: raceSn, order_status: 'cancelled', status_update_time: 1800009999 },
    });
    const crossRes = await app.fetch(
      new Request('https://omihub.api/api/webhooks/lazada', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: signLazadaPush('SECRET_B', 'APP_B', crossShopRaw) },
        body: crossShopRaw,
      }),
      env as any
    );
    assert.equal(crossRes.status, 400);
    const crossJson = (await crossRes.json()) as any;
    assert.match(String(crossJson.error?.message || ''), /ORDER_TENANT_COLLISION/);
    assert.equal((db.prepare('SELECT status FROM orders WHERE order_sn = ?').get(raceSn) as any).status, 'SHIPPED');
  });

  it('TC-R35-A06: protects Shopee signed webhooks from delayed older status_update events as well', async () => {
    const db = buildPhaseADb(true);
    const r2 = createR2();
    const shopId = 'SHP_A06';
    const partnerKey = 'SHP_KEY_A06';
    const enc = await encryptSecret(partnerKey, MASTER_KEY);
    db.prepare(
      `INSERT INTO shops (id, channel, shop_id, shop_name, partner_id, partner_key, app_category, auth_status, created_at, updated_at)
       VALUES ('shop_shp_a06', 'shopee', ?, 'Shopee A06', '2032909', ?, 'inhouse', 'ACTIVE', ?, ?);`
    ).run(shopId, enc, Date.now(), Date.now());
    const env = {
      DB: createD1(db),
      BUCKET: r2.bucket,
      EVIDENCE_BUCKET: r2.bucket,
      OMIHUB_JWT_SECRET: JWT_SECRET,
      OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
      OMIHUB_ENFORCE_AUTH: 'true',
      ENVIRONMENT: 'production' as const,
    };

    const webhookUrl = 'https://omihub.api/api/webhooks/shopee';
    const newerBody = JSON.stringify({
      shop_id: shopId,
      code: 3,
      timestamp: 1800000900,
      data: { ordersn: 'SHP-A06-001', status: 'SHIPPED', total_amount: 199000 },
    });
    const res1 = await app.fetch(
      new Request(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: signShopeeWebhook(partnerKey, webhookUrl, newerBody) },
        body: newerBody,
      }),
      env as any
    );
    assert.equal(res1.status, 200);

    const olderBody = JSON.stringify({
      shop_id: shopId,
      code: 3,
      timestamp: 1800000100,
      data: { ordersn: 'SHP-A06-001', status: 'READY_TO_SHIP', total_amount: 199000 },
    });
    const res2 = await app.fetch(
      new Request(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: signShopeeWebhook(partnerKey, webhookUrl, olderBody) },
        body: olderBody,
      }),
      env as any
    );
    assert.equal(res2.status, 200);
    const body2 = (await res2.json()) as any;
    assert.equal(body2.data.action, 'ACK_SKIPPED_STALE');
    assert.equal((db.prepare('SELECT status FROM orders WHERE order_sn = ?').get('SHP-A06-001') as any).status, 'SHIPPED');
    assert.equal(r2.store.size, 1);
  });
});
