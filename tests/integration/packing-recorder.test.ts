import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createD1, createR2, fakeWebm } from '../helpers/d1-r2-fixtures.ts';
import { app } from '../../services/app/src/index.ts';
import { StaffAuthService } from '../../services/app/src/modules/auth/staff-auth.service.ts';
import type { StaffRole } from '../../services/app/src/modules/auth/staff-auth.service.ts';
import { detectVideoContainer } from '../../services/app/src/modules/packing/packing-proof.service.ts';

const JWT_SECRET = 'packing-recorder-test-secret-32-chars!!';
const BASE = 'https://omihub.api';

describe('Packing recorder: real SQLite + R2 contract through the Hono app', () => {
  const sqlite = new DatabaseSync(':memory:');
  const d1Hooks = { failBatch: false };
  const evidence = createR2();
  const evidenceHooks = evidence.hooks;
  const general = createR2();
  let env: any;
  const tokens: Record<string, string> = {};

  async function token(role: StaffRole, shops: string[], id = `u_${role}_${shops.join('')}`) {
    const key = `${role}:${shops.join(',')}`;
    if (!tokens[key]) {
      const auth = new StaffAuthService(JWT_SECRET);
      tokens[key] = await auth.issueJwt({
        id,
        email: `${id}@test.local`,
        fullName: id,
        role,
        allowedShopIds: shops,
        status: 'ACTIVE',
        createdAt: Date.now(),
      });
    }
    return tokens[key];
  }

  function call(path: string, init: RequestInit & { jwt?: string } = {}) {
    const headers = new Headers(init.headers);
    if (init.jwt) headers.set('Authorization', `Bearer ${init.jwt}`);
    return app.fetch(new Request(`${BASE}${path}`, { ...init, headers }), env);
  }

  function orderRow(id: string) {
    return sqlite.prepare('SELECT * FROM orders WHERE id = ?').get(id) as any;
  }

  before(() => {
    sqlite.exec(readFileSync('services/app/migrations/0001_initial_schema.sql', 'utf8'));
    sqlite.exec(readFileSync('services/app/migrations/0006_packing_proof_index.sql', 'utf8'));
    const ins = sqlite.prepare(
      `INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, tracking_number, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'READY_TO_SHIP', 'CHO_DONG_GOI', ?, 1, 1)`
    );
    ins.run('o1', 'shopA', 'SN-A-001', 'shopee', 'SPXVN0001');
    ins.run('o2', 'shopA', 'SN-A-002', 'lazada', 'SPXVN0002');
    ins.run('o3', 'shopB', 'SN-B-001', 'tiktok', 'GHN0003');
    ins.run('o4', 'shopA', 'SN-A-004', 'shopee', 'SPXVN0004');
    const shop = sqlite.prepare(
      `INSERT INTO shops (id, channel, shop_id, shop_name, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)`
    );
    shop.run('s1', 'shopee', 'shopA', 'Shop A Shopee');
    shop.run('s2', 'lazada', 'shopA', 'Shop A Lazada');
    shop.run('s3', 'tiktok', 'shopB', 'Shop B TikTok');
    const item = sqlite.prepare(
      `INSERT INTO order_items (id, order_id, order_sn, sku, item_name, quantity, price, image_url, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 1000, ?, ?)`
    );
    item.run('i1', 'o1', 'SN-A-001', 'SKU-RED', 'Áo thun đỏ', 2, 'https://img.example/red.jpg', 1);
    item.run('i2', 'o1', 'SN-A-001', 'SKU-BLUE', 'Áo thun xanh', 1, null, 2);
    env = {
      DB: createD1(sqlite, d1Hooks),
      BUCKET: general.bucket,
      EVIDENCE_BUCKET: evidence.bucket,
      OMIHUB_JWT_SECRET: JWT_SECRET,
      OMIHUB_MASTER_ENCRYPTION_KEY: 'test-master-secret-key-32-chars-long!',
      OMIHUB_ENFORCE_AUTH: 'true',
      ENVIRONMENT: 'test',
    };
  });

  after(() => {
    sqlite.close();
  });

  it('detects real WebM/MP4 containers and rejects arbitrary bytes', () => {
    assert.equal(detectVideoContainer(fakeWebm(64)), 'video/webm');
    const mp4 = new Uint8Array(32);
    mp4.set([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70]);
    assert.equal(detectVideoContainer(mp4), 'video/mp4');
    assert.equal(detectVideoContainer(new TextEncoder().encode('<html>not a video</html>')), null);
  });

  it('rejects every packing route without a Bearer token (401)', async () => {
    for (const [method, path] of [
      ['GET', '/api/v1/packing/orders/resolve?code=SPXVN0001'],
      ['POST', '/api/v1/packing/videos?code=SPXVN0001'],
      ['GET', '/api/v1/packing/videos'],
      ['GET', '/api/v1/packing/videos/stream?code=SPXVN0001'],
    ]) {
      const res = await call(path, { method });
      assert.equal(res.status, 401, `${method} ${path}`);
    }
  });

  it('resolves a scanned tracking number or order_sn to the real D1 order, scoped by shop', async () => {
    const jwtA = await token('PACKER', ['shopA']);
    const byTracking = await (await call('/api/v1/packing/orders/resolve?code=SPXVN0001', { jwt: jwtA })).json();
    assert.equal(byTracking.data.orderSn, 'SN-A-001');
    assert.equal(byTracking.data.hasVideo, false);
    const bySn = await (await call('/api/v1/packing/orders/resolve?code=SN-A-002', { jwt: jwtA })).json();
    assert.equal(bySn.data.trackingNumber, 'SPXVN0002');

    // shopA packer must not see shopB's order, neither via implicit scope nor explicit shop_id.
    assert.equal((await call('/api/v1/packing/orders/resolve?code=GHN0003', { jwt: jwtA })).status, 404);
    assert.equal((await call('/api/v1/packing/orders/resolve?code=GHN0003&shop_id=shopB', { jwt: jwtA })).status, 403);
    // unknown code
    assert.equal((await call('/api/v1/packing/orders/resolve?code=NOPE', { jwt: jwtA })).status, 404);
  });

  it('uploads a video: R2 object + D1 pack_proof_video_key + audit row, verified by read-back', async () => {
    const jwtA = await token('PACKER', ['shopA']);
    const bytes = fakeWebm(4096);
    const res = await call('/api/v1/packing/videos?code=SPXVN0001&shop_id=shopA&duration_ms=12500', {
      method: 'POST',
      jwt: jwtA,
      headers: { 'Content-Type': 'video/webm' },
      body: bytes,
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.data.verified, true);
    assert.equal(body.data.fileSizeBytes, 4096);
    assert.equal(body.data.orderSn, 'SN-A-001');
    assert.equal(JSON.stringify(body).includes('videos/'), false, 'R2 key must not leak to the client');

    const row = orderRow('o1');
    assert.ok(row.pack_proof_video_key.startsWith('videos/shopA/'));
    assert.ok(row.pack_proof_video_key.endsWith('.webm'));
    assert.equal(row.warehouse_status, 'CHO_DONG_GOI', 'recorder must not mutate order status');
    assert.equal(row.status, 'READY_TO_SHIP');

    const stored = evidence.store.get(row.pack_proof_video_key);
    assert.ok(stored, 'object must be in EVIDENCE_BUCKET');
    assert.equal(stored!.bytes.length, 4096);
    assert.equal(stored!.httpMetadata.contentType, 'video/webm');
    assert.ok(!/public/.test(stored!.httpMetadata.cacheControl), 'evidence must not be publicly cacheable');
    assert.equal(general.store.size, 0, 'nothing may be written to the general bucket');

    const audit = sqlite.prepare("SELECT * FROM audit_logs WHERE action = 'PACKING_VIDEO_UPLOADED'").all() as any[];
    assert.equal(audit.length, 1);
    assert.equal(audit[0].target_id, 'SN-A-001');
    assert.equal(audit[0].operator_id, 'u_PACKER_shopA');
  });

  it('refuses invalid bytes, empty bodies, unknown orders, cross-shop uploads and wrong roles without writing anything', async () => {
    const jwtA = await token('PACKER', ['shopA']);
    const before = evidence.store.size;

    const html = await call('/api/v1/packing/videos?code=SPXVN0002&shop_id=shopA', {
      method: 'POST', jwt: jwtA, headers: { 'Content-Type': 'video/webm' },
      body: new TextEncoder().encode('<html>'.repeat(400)),
    });
    assert.equal(html.status, 400);
    assert.equal((await html.json()).error.details.packingCode, 'PACK_VIDEO_INVALID_FORMAT');

    const tiny = await call('/api/v1/packing/videos?code=SPXVN0002&shop_id=shopA', {
      method: 'POST', jwt: jwtA, body: fakeWebm(100),
    });
    assert.equal(tiny.status, 400);

    const unknown = await call('/api/v1/packing/videos?code=NOPE&shop_id=shopA', { method: 'POST', jwt: jwtA, body: fakeWebm(2048) });
    assert.equal(unknown.status, 404);

    const cross = await call('/api/v1/packing/videos?code=GHN0003&shop_id=shopB', { method: 'POST', jwt: jwtA, body: fakeWebm(2048) });
    assert.equal(cross.status, 403);
    const crossImplicit = await call('/api/v1/packing/videos?code=GHN0003', { method: 'POST', jwt: jwtA, body: fakeWebm(2048) });
    assert.equal(crossImplicit.status, 404);

    for (const role of ['CSKH', 'SHIPPER', 'CASHIER'] as StaffRole[]) {
      const denied = await call('/api/v1/packing/videos?code=SPXVN0002&shop_id=shopA', {
        method: 'POST', jwt: await token(role, ['shopA']), body: fakeWebm(2048),
      });
      assert.equal(denied.status, 403, `${role} must not upload`);
    }

    assert.equal(evidence.store.size, before);
    assert.equal(orderRow('o2').pack_proof_video_key, null);
    assert.equal(orderRow('o3').pack_proof_video_key, null);
  });

  it('rejects an oversized declared body before reading it (413)', async () => {
    const jwtA = await token('PACKER', ['shopA']);
    const res = await call('/api/v1/packing/videos?code=SPXVN0002&shop_id=shopA', {
      method: 'POST', jwt: jwtA, headers: { 'Content-Length': String(60 * 1024 * 1024) }, body: fakeWebm(2048),
    });
    assert.equal(res.status, 413);
  });

  it('protects existing evidence: 409 on duplicate, replace only for ADMIN/WAREHOUSE_LEAD and old object is removed', async () => {
    const jwtA = await token('PACKER', ['shopA']);
    const dup = await call('/api/v1/packing/videos?code=SPXVN0001&shop_id=shopA', { method: 'POST', jwt: jwtA, body: fakeWebm(2048) });
    assert.equal(dup.status, 409);
    assert.equal((await dup.json()).error.details.packingCode, 'PACK_VIDEO_EXISTS');

    const packerReplace = await call('/api/v1/packing/videos?code=SPXVN0001&shop_id=shopA&replace=true', {
      method: 'POST', jwt: jwtA, body: fakeWebm(2048),
    });
    assert.equal(packerReplace.status, 403);

    const oldKey = orderRow('o1').pack_proof_video_key;
    await new Promise((r) => setTimeout(r, 5)); // distinct epoch in the new key
    const lead = await token('WAREHOUSE_LEAD', ['shopA']);
    const replaced = await call('/api/v1/packing/videos?code=SPXVN0001&shop_id=shopA&replace=true', {
      method: 'POST', jwt: lead, body: fakeWebm(3000),
    });
    assert.equal(replaced.status, 200);
    const newKey = orderRow('o1').pack_proof_video_key;
    assert.notEqual(newKey, oldKey);
    assert.equal(evidence.store.has(oldKey), false, 'superseded object must be deleted');
    assert.equal(evidence.store.get(newKey)!.bytes.length, 3000);
  });

  it('leaves no D1 link when R2 fails, and no orphan R2 object when D1 fails', async () => {
    const jwtA = await token('PACKER', ['shopA']);

    evidenceHooks.failPut = true;
    const r2Down = await call('/api/v1/packing/videos?code=SPXVN0002&shop_id=shopA', { method: 'POST', jwt: jwtA, body: fakeWebm(2048) });
    evidenceHooks.failPut = false;
    assert.equal(r2Down.status, 500);
    assert.equal(orderRow('o2').pack_proof_video_key, null);

    const sizeBefore = evidence.store.size;
    d1Hooks.failBatch = true;
    const d1Down = await call('/api/v1/packing/videos?code=SPXVN0002&shop_id=shopA', { method: 'POST', jwt: jwtA, body: fakeWebm(2048) });
    d1Hooks.failBatch = false;
    assert.equal(d1Down.status, 500);
    assert.equal(orderRow('o2').pack_proof_video_key, null);
    assert.equal(evidence.store.size, sizeBefore, 'compensating delete must remove the orphan');
  });

  it('looks up persisted videos scoped to the caller shops with prefix search and pagination', async () => {
    const lead = await token('ADMIN', ['*']);
    // second video on shopB so scoping is observable
    const up = await call('/api/v1/packing/videos?code=GHN0003&shop_id=shopB', {
      method: 'POST', jwt: await token('PACKER', ['shopB']), body: fakeWebm(2048),
    });
    assert.equal(up.status, 200);

    const jwtA = await token('PACKER', ['shopA']);
    const scoped = await (await call('/api/v1/packing/videos', { jwt: jwtA })).json();
    assert.deepEqual(scoped.data.map((i: any) => i.orderSn), ['SN-A-001']);
    assert.equal(scoped.meta.pagination.total, 1);
    assert.ok(scoped.data[0].recordedAtEpochMs > 0);
    assert.ok(scoped.data[0].playbackPath.startsWith('/api/v1/packing/videos/stream?'));

    const all = await (await call('/api/v1/packing/videos?limit=1&page=1', { jwt: lead })).json();
    assert.equal(all.data.length, 1);
    assert.equal(all.meta.pagination.total, 2);
    assert.equal(all.meta.pagination.hasNext, true);

    const search = await (await call('/api/v1/packing/videos?search=GHN', { jwt: lead })).json();
    assert.deepEqual(search.data.map((i: any) => i.orderSn), ['SN-B-001']);
    // LIKE wildcards in user input must be literal
    const wildcard = await (await call('/api/v1/packing/videos?search=%25', { jwt: lead })).json();
    assert.equal(wildcard.data.length, 0);

    // explicit foreign shop is forbidden
    assert.equal((await call('/api/v1/packing/videos?shop_id=shopB', { jwt: jwtA })).status, 403);
  });

  it('streams the stored bytes with auth, 206 Range support, and rejects other shops / roles', async () => {
    const jwtA = await token('PACKER', ['shopA']);
    const key = orderRow('o1').pack_proof_video_key;
    const expected = evidence.store.get(key)!.bytes;

    const full = await call('/api/v1/packing/videos/stream?code=SN-A-001&shop_id=shopA', { jwt: jwtA });
    assert.equal(full.status, 200);
    assert.equal(full.headers.get('content-type'), 'video/webm');
    assert.equal(full.headers.get('cache-control'), 'private, no-store');
    assert.equal(full.headers.get('accept-ranges'), 'bytes');
    assert.deepEqual(new Uint8Array(await full.arrayBuffer()), expected);

    const part = await call('/api/v1/packing/videos/stream?code=SN-A-001&shop_id=shopA', { jwt: jwtA, headers: { Range: 'bytes=10-19' } });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get('content-range'), `bytes 10-19/${expected.length}`);
    assert.deepEqual(new Uint8Array(await part.arrayBuffer()), expected.slice(10, 20));

    const tail = await call('/api/v1/packing/videos/stream?code=SN-A-001&shop_id=shopA', { jwt: jwtA, headers: { Range: 'bytes=-8' } });
    assert.equal(tail.status, 206);
    assert.deepEqual(new Uint8Array(await tail.arrayBuffer()), expected.slice(expected.length - 8));

    assert.equal((await call('/api/v1/packing/videos/stream?code=GHN0003&shop_id=shopB', { jwt: jwtA })).status, 403);
    assert.equal((await call('/api/v1/packing/videos/stream?code=GHN0003', { jwt: jwtA })).status, 404);
    assert.equal((await call('/api/v1/packing/videos/stream?code=SN-A-002&shop_id=shopA', { jwt: jwtA })).status, 404, 'order without video');
    assert.equal((await call('/api/v1/packing/videos/stream?code=SN-A-001&shop_id=shopA', { jwt: await token('SHIPPER', ['shopA']) })).status, 403);
    // CSKH may review evidence for disputes
    assert.equal((await call('/api/v1/packing/videos/stream?code=SN-A-001&shop_id=shopA', { jwt: await token('CSKH', ['shopA']) })).status, 200);
  });
  it('lists only the shops the caller may record for (explicit selector source) and exposes no credentials', async () => {
    const packerA = await (await call('/api/v1/packing/shops', { jwt: await token('PACKER', ['shopA']) })).json();
    assert.deepEqual(
      packerA.data.map((s: any) => [s.shopId, s.shopName, s.channel]).sort(),
      [['shopA', 'Shop A Lazada', 'lazada'], ['shopA', 'Shop A Shopee', 'shopee']]
    );
    assert.deepEqual(Object.keys(packerA.data[0]).sort(), ['channel', 'shopId', 'shopName']);

    const admin = await (await call('/api/v1/packing/shops', { jwt: await token('ADMIN', ['*']) })).json();
    assert.equal(admin.data.length, 3);
    assert.equal((await call('/api/v1/packing/shops', { jwt: await token('SHIPPER', ['shopA']) })).status, 403);
    assert.equal((await call('/api/v1/packing/shops')).status, 401);
  });

  it('resolve returns the real shop name and D1 order_items for the check-before-packing list', async () => {
    const jwtA = await token('PACKER', ['shopA']);
    const res = await (await call('/api/v1/packing/orders/resolve?code=SPXVN0001&shop_id=shopA', { jwt: jwtA })).json();
    assert.equal(res.data.shopName, 'Shop A Shopee');
    assert.deepEqual(
      res.data.items.map((i: any) => [i.sku, i.itemName, i.quantity, i.imageUrl]),
      [['SKU-RED', 'Áo thun đỏ', 2, 'https://img.example/red.jpg'], ['SKU-BLUE', 'Áo thun xanh', 1, null]]
    );
    const noItems = await (await call('/api/v1/packing/orders/resolve?code=SPXVN0002&shop_id=shopA', { jwt: jwtA })).json();
    assert.deepEqual(noItems.data.items, []);
  });

  it('a lost-response retry of the same upload succeeds idempotently over HTTP (no second copy, no 409)', async () => {
    const jwtB = await token('PACKER', ['shopB']);
    const key = orderRow('o3').pack_proof_video_key;
    const bytes = evidence.store.get(key)!.bytes;
    const before = evidence.store.size;
    const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) => b.toString(16).padStart(2, '0')).join('');
    const again = await call(`/api/v1/packing/videos?code=GHN0003&shop_id=shopB&sha256=${digest}`, { method: 'POST', jwt: jwtB, body: bytes });
    assert.equal(again.status, 200);
    const body = await again.json();
    assert.equal(body.data.idempotentReplay, true);
    assert.equal(body.data.sha256, digest);
    assert.equal(evidence.store.size, before);

    const corrupted = await call(`/api/v1/packing/videos?code=SPXVN0002&shop_id=shopA&sha256=${'0'.repeat(64)}`, {
      method: 'POST', jwt: await token('PACKER', ['shopA']), body: bytes,
    });
    assert.equal(corrupted.status, 400);
    assert.equal((await corrupted.json()).error.details.packingCode, 'PACK_VIDEO_HASH_MISMATCH');
  });

  it('auto-resolves shop across multi-shop scope, normalizes QR URLs, exposes order flags & video_type=unboxing', async () => {
    sqlite.prepare(
      `INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, shipping_carrier, tracking_number, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 1)`
    ).run('o_cancel', 'shopB', 'SN-B-CANCEL', 'tiktok', 'CANCELLED', 'HUY', 'J&T', 'JT999888');
    sqlite.prepare(
      `INSERT INTO order_items (id, order_id, order_sn, sku, item_name, quantity, price, image_url, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 1000, NULL, 1)`
    ).run('i_combo', 'o4', 'SN-A-004', 'CB-TEST', 'Combo 2 món tiết kiệm', 1);

    const jwtMulti = await token('PACKER', ['shopA', 'shopB'], 'u_multi_shop');

    // QR URL without shop_id -> auto-resolves shopA & Shopee + multi-item count
    const qrRes = await call(
      `/api/v1/packing/orders/resolve?code=${encodeURIComponent('https://spx.vn/track?tracking_number=spxvn0001')}`,
      { jwt: jwtMulti }
    );
    assert.equal(qrRes.status, 200);
    const qrData = (await qrRes.json()).data;
    assert.equal(qrData.shopId, 'shopA');
    assert.equal(qrData.shopName, 'Shop A Shopee');
    assert.equal(qrData.status, 'READY_TO_SHIP');
    assert.equal(qrData.warehouseStatus, 'CHO_DONG_GOI');
    assert.equal(qrData.totalQuantity, 3);
    assert.equal(qrData.isMultiItem, true);

    // Next scan belongs to shopB -> no shop_id needed, auto-resolves shopB + CANCELLED status
    const cancelRes = await call('/api/v1/packing/orders/resolve?code=jt999888', { jwt: jwtMulti });
    assert.equal(cancelRes.status, 200);
    const cancelData = (await cancelRes.json()).data;
    assert.equal(cancelData.shopId, 'shopB');
    assert.equal(cancelData.status, 'CANCELLED');
    assert.equal(cancelData.shippingCarrier, 'J&T');

    // Combo detection
    const comboRes = await call('/api/v1/packing/orders/resolve?code=SPXVN0004', { jwt: jwtMulti });
    assert.equal((await comboRes.json()).data.hasCombo, true);

    // Upload unboxing video with video_type=unboxing
    const up = await call('/api/v1/packing/videos?code=JT999888&shop_id=shopB&video_type=unboxing', {
      method: 'POST', jwt: jwtMulti, body: fakeWebm(2048),
    });
    assert.equal(up.status, 200);
    const upJson = await up.json();
    assert.equal(upJson.data.videoType, 'unboxing');
    const key = orderRow('o_cancel').pack_proof_video_key;
    assert.equal(evidence.store.get(key)!.customMetadata.videoType, 'unboxing');

    // Library returns shopName without duplicating multi-channel shopA rows
    const lib = await call('/api/v1/packing/videos?search=SN-A-001', { jwt: jwtMulti });
    const libData = (await lib.json()).data;
    assert.equal(libData.length, 1);
    assert.equal(libData[0].shopName, 'Shop A Shopee');

    // Ambiguous tracking code across 2 authorized shops fails closed with 409 PACK_ORDER_AMBIGUOUS
    sqlite.prepare(
      `INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, tracking_number, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'READY_TO_SHIP', 'CHO_DONG_GOI', ?, 1, 1)`
    ).run('o_ambig_a', 'shopA', 'SN-AMB-A', 'shopee', 'DUP_TRK_001');
    sqlite.prepare(
      `INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, tracking_number, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'READY_TO_SHIP', 'CHO_DONG_GOI', ?, 1, 1)`
    ).run('o_ambig_b', 'shopB', 'SN-AMB-B', 'tiktok', 'DUP_TRK_001');

    const ambigRes = await call('/api/v1/packing/orders/resolve?code=DUP_TRK_001', { jwt: jwtMulti });
    assert.equal(ambigRes.status, 409);
    const ambigBody = await ambigRes.json();
    assert.equal(ambigBody.error.details.packingCode, 'PACK_ORDER_AMBIGUOUS');
    assert.equal(ambigBody.error.details.candidateShops.length, 2);

    const disambigRes = await call('/api/v1/packing/orders/resolve?code=DUP_TRK_001&shop_id=shopB', { jwt: jwtMulti });
    assert.equal(disambigRes.status, 200);
    assert.equal((await disambigRes.json()).data.shopId, 'shopB');
  });
});
