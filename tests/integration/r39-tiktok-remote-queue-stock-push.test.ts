import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHmac, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import app from '../../services/app/src/index.ts';
import { StaffAuthService } from '../../services/app/src/modules/auth/staff-auth.service.ts';
import {
  TikTokBridgeService,
} from '../../services/app/src/modules/channels/tiktok/tiktok-bridge.service.ts';
import {
  TIKTOK_SELLER_CATALOG_LIST,
  TIKTOK_SELLER_ORDER_LIST,
  TIKTOK_SELLER_REGISTRY,
  TIKTOK_SELLER_STOCK_QUERY_SKU,
  TIKTOK_SELLER_STOCK_SET_IN_SHOP,
  TIKTOK_SELLER_STOCK_SKU_LIST,
  buildSellerCenterEndpointAttestation,
  maskSellerCenterIdentity,
} from '../../services/app/src/modules/channels/tiktok/tiktok-seller-private-readmodel.ts';
import {
  buildObservedCatalogEnvelope,
  createIsolatedWorldSameOriginRequester,
  pushStockUpdatesViaAuthorizedSession,
  readFinanceViaAuthorizedSession,
  readOrdersViaAuthorizedSession,
} from '../../services/app/src/modules/channels/tiktok/tiktok-seller-endpoint-reader.mjs';
import { createTikTokLocalLauncher } from '../../services/app/src/modules/channels/tiktok/tiktok-local-launcher.mjs';
import {
  MAX_COMMANDS_PER_SHOP,
  RUNNING_COMMAND_TIMEOUT_MS,
  TERMINAL_COMMAND_RETENTION_MS,
  TikTokRemoteQueueError,
  TikTokRemoteQueueService,
  buildTikTokStockPushBatch,
  buildTikTokStockPushItems,
} from '../../services/app/src/modules/channels/tiktok/tiktok-remote-queue.service.ts';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';

const MIGRATIONS_DIR = path.resolve(import.meta.dirname, '../../services/app/migrations');
const JWT_SECRET = 'r39-slice1d-staff-jwt-secret-32chars!';
const MASTER_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const BRIDGE_SECRET = 'r39-slice1d-bridge-secret-must-be-distinct-32c!';
const CATALOG_SECRET = 'r39-slice1d-catalog-collector-secret-distinct!!';
const ALLOWED_ORIGIN = 'https://shophuyvan-analytics.nghiemchihuy.workers.dev';
const SHOP_ID = '7494533412491856679';

function buildDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  for (const f of files) {
    db.exec(readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8'));
  }
  return db;
}

async function issueStaffJwt(
  role: 'ADMIN' | 'WAREHOUSE_LEAD' | 'OPERATOR' | 'PACKER' = 'ADMIN',
  allowedShopIds: string[] = ['*']
) {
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

function makeSellerAttestation(shopId: string, shopName: string, now = Date.now()) {
  const identity = { sellerId: shopId, region: 'VN', shopName, isVisible: true };
  return {
    identity,
    maskedAccountIdentity: maskSellerCenterIdentity(identity),
    attestation: buildSellerCenterEndpointAttestation({
      identity,
      page: {
        source: 'TIKTOK_SELLER_CENTER_PRIVATE_ENDPOINT',
        sellerId: shopId,
        endpoint: TIKTOK_SELLER_ORDER_LIST,
        region: 'VN',
        totalCount: 0,
        pageCount: 0,
        hasMore: false,
        nextCursorToken: null,
        orders: [],
      },
      verifiedAtEpochMs: now,
      nonce: `attest_${randomBytes(12).toString('hex')}`,
    }),
  };
}

function signCollectorHeaders(secret: string, bodyObj: unknown, timestampSec?: number, customNonce?: string) {
  const rawBody = JSON.stringify(bodyObj);
  const ts = String(timestampSec ?? Math.floor(Date.now() / 1000));
  const nonce = customNonce ?? randomBytes(16).toString('hex');
  const signature = createHmac('sha256', secret).update(`${ts}.${nonce}.${rawBody}`, 'utf8').digest('hex');
  return {
    rawBody,
    headers: {
      'Content-Type': 'application/json',
      'X-OmiHub-Bridge-Timestamp': ts,
      'X-OmiHub-Bridge-Nonce': nonce,
      'X-OmiHub-Bridge-Signature': signature,
    },
  };
}

function seedShopAndCatalogRecipes(rawDb: DatabaseSync, now = Date.now()) {
  rawDb.exec(`
    INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, created_at, updated_at)
    VALUES ('row_tt_1d', '${SHOP_ID}', 'tiktok', 'Shop Huy Van', 'ACTIVE', ${now}, ${now});

    INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, created_at, updated_at)
    VALUES ('row_sp_1d', '888111222', 'shopee', 'Shopee Shop', 'ACTIVE', ${now}, ${now});

    INSERT INTO inventory (id, sku, barcode, product_name, shelf_location, stock_quantity, reserved_quantity, min_stock_alert, cost_price, selling_price, updated_at)
    VALUES
      ('inv_a', 'SKU-SINGLE-A', NULL, 'San pham don A', 'A-01', 12, 2, 5, 10000, 25000, ${now}),
      ('inv_box', 'BOX-COMBO-1', NULL, 'Hop combo 1', 'A-02', 15, 0, 5, 5000, 15000, ${now}),
      ('inv_tape', 'TAPE-COMBO-1', NULL, 'Bang keo combo', 'A-03', 8, 3, 2, 2000, 9000, ${now});

    INSERT INTO inventory_catalog_variants (channel, shop_id, item_id, variant_id, content_json, changed_at, last_seen_revision, retired_at)
    VALUES
      ('tiktok', '${SHOP_ID}', '1729981965804145447', '1731432131200256807', '{"externalSku":"SKU-SINGLE-A","variantName":"Don A"}', ${now}, 1, NULL),
      ('tiktok', '${SHOP_ID}', '1729981965804999999', '1731432131200999999', '{"externalSku":"COMBO-AB","variantName":"Combo 2 Hop + 1 Keo"}', ${now}, 1, NULL),
      ('tiktok', '${SHOP_ID}', '1729981965804888888', '1731432131200888888', '{"externalSku":"RETIRED-SKU","variantName":"Ngung ban"}', ${now}, 1, ${now});

    INSERT INTO inventory_variant_recipe_versions (id, channel, shop_id, item_id, variant_id, version, operation_id, created_by, created_at)
    VALUES
      ('rv_single', 'tiktok', '${SHOP_ID}', '1729981965804145447', '1731432131200256807', 1, 'op_single_1', 'admin', ${now}),
      ('rv_combo', 'tiktok', '${SHOP_ID}', '1729981965804999999', '1731432131200999999', 1, 'op_combo_1', 'admin', ${now}),
      ('rv_retired', 'tiktok', '${SHOP_ID}', '1729981965804888888', '1731432131200888888', 1, 'op_retired_1', 'admin', ${now});

    INSERT INTO inventory_variant_recipe_components (recipe_version_id, master_sku, quantity)
    VALUES
      ('rv_single', 'SKU-SINGLE-A', 1),
      ('rv_combo', 'BOX-COMBO-1', 2),
      ('rv_combo', 'TAPE-COMBO-1', 1),
      ('rv_retired', 'SKU-SINGLE-A', 1);

    INSERT INTO inventory_active_recipe_versions (channel, shop_id, item_id, variant_id, recipe_version_id)
    VALUES
      ('tiktok', '${SHOP_ID}', '1729981965804145447', '1731432131200256807', 'rv_single'),
      ('tiktok', '${SHOP_ID}', '1729981965804999999', '1731432131200999999', 'rv_combo'),
      ('tiktok', '${SHOP_ID}', '1729981965804888888', '1731432131200888888', 'rv_retired');
  `);
}

describe('R39 Inventory Slice 1D — TikTok Remote Queue, Outbound Stock Push & Poller', () => {
  it('Q1: manages remote command lifecycle (enqueue, dedupe, single-flight claim, complete, 180s expiry, retention & validation)', async () => {
    const rawDb = buildDb();
    const db = createD1(rawDb);
    const now = 1_765_000_000_000;
    seedShopAndCatalogRecipes(rawDb, now);

    const queue = new TikTokRemoteQueueService();

    // Forbidden secret/profile fields & non-tiktok shops fail closed
    await assert.rejects(
      () =>
        queue.enqueueCommand(db, {
          shopId: SHOP_ID,
          type: 'VERIFY_SESSION',
          requestedBy: 'admin',
          cookie: 'forbidden=1',
        } as any),
      (err: any) => err instanceof TikTokRemoteQueueError && err.code === 'BRIDGE_FORBIDDEN_SECRET_FIELD'
    );
    await assert.rejects(
      () =>
        queue.enqueueCommand(db, {
          shopId: '888111222',
          type: 'SYNC_CATALOG',
          requestedBy: 'admin',
        }),
      (err: any) => err instanceof TikTokRemoteQueueError && err.code === 'WRONG_CHANNEL_SHOP'
    );

    // Enqueue + deduplicate active SYNC_CATALOG
    const e1 = await queue.enqueueCommand(db, {
      shopId: SHOP_ID,
      type: 'SYNC_CATALOG',
      requestedBy: 'staff_admin',
      requestedFrom: 'iphone_safari',
      restart: true,
      maxPages: 6,
      now,
    });
    assert.equal(e1.deduplicated, false);
    assert.equal(e1.command.status, 'QUEUED');

    const e1Dup = await queue.enqueueCommand(db, {
      shopId: SHOP_ID,
      type: 'SYNC_CATALOG',
      requestedBy: 'staff_admin',
      requestedFrom: 'web',
      now: now + 500,
    });
    assert.equal(e1Dup.deduplicated, true);
    assert.equal(e1Dup.command.id, e1.command.id);

    // Enqueue second distinct command (VERIFY_SESSION)
    const e2 = await queue.enqueueCommand(db, {
      shopId: SHOP_ID,
      type: 'VERIFY_SESSION',
      requestedBy: 'staff_admin',
      now: now + 1000,
    });
    assert.equal(e2.deduplicated, false);

    // Single-flight claim: claim #1 -> RUNNING, claim again returns null until terminal
    const c1 = await queue.claimNextCommand(db, SHOP_ID, 'OWNER_PC', now + 2000);
    assert.ok(c1);
    assert.equal(c1.id, e1.command.id);
    assert.equal(c1.status, 'RUNNING');

    const blockedClaim = await queue.claimNextCommand(db, SHOP_ID, 'OWNER_PC', now + 3000);
    assert.equal(blockedClaim, null);

    // Complete #1 -> idempotent second complete preserves state; now #2 can be claimed
    const done1 = await queue.completeCommand(db, {
      shopId: SHOP_ID,
      commandId: c1.id,
      status: 'COMPLETED',
      result: { variantsSynced: 244, autoActivatedCount: 12, message: 'Synced OK' },
      now: now + 4000,
    });
    assert.equal(done1.status, 'COMPLETED');
    assert.equal(done1.result?.variantsSynced, 244);

    const idemDone = await queue.completeCommand(db, {
      shopId: SHOP_ID,
      commandId: c1.id,
      status: 'FAILED',
      errorMessage: 'Should not overwrite COMPLETED',
      now: now + 5000,
    });
    assert.equal(idemDone.status, 'COMPLETED');

    // Claim #2 and simulate crashed worker exceeding RUNNING_COMMAND_TIMEOUT_MS (180s)
    const c2 = await queue.claimNextCommand(db, SHOP_ID, 'OWNER_PC', now + 6000);
    assert.ok(c2);
    assert.equal(c2.id, e2.command.id);

    const expiredRead = await queue.getCommand(db, SHOP_ID, c2.id, now + 6000 + RUNNING_COMMAND_TIMEOUT_MS + 1000);
    assert.ok(expiredRead);
    assert.equal(expiredRead.status, 'FAILED');
    assert.equal(expiredRead.errorCode, 'COMMAND_EXECUTION_TIMEOUT');

    // Queue unlocked after timeout expiry -> enqueue new command & test FIFO retention cap (30) + 24h prune
    const batchBaseNow = now + TERMINAL_COMMAND_RETENTION_MS + 500_000;
    for (let i = 0; i < MAX_COMMANDS_PER_SHOP + 4; i++) {
      const enq = await queue.enqueueCommand(db, {
        shopId: SHOP_ID,
        type: 'VERIFY_SESSION',
        requestedBy: 'staff_admin',
        now: batchBaseNow + i * 100,
      });
      const cl = await queue.claimNextCommand(db, SHOP_ID, 'OWNER_PC', batchBaseNow + i * 100 + 10);
      assert.ok(cl);
      await queue.completeCommand(db, {
        shopId: SHOP_ID,
        commandId: enq.command.id,
        status: 'COMPLETED',
        now: batchBaseNow + i * 100 + 20,
      });
    }
    const listed = await queue.listCommands(db, SHOP_ID, 30, batchBaseNow + 10_000);
    assert.ok(listed.length <= MAX_COMMANDS_PER_SHOP);
    assert.equal(await queue.getCommand(db, SHOP_ID, e1.command.id, batchBaseNow + 10_000), null);
  });

  it('Q2: computes authoritative D1 single/combo stock targets and enforces RBAC, HMAC auth, replay & REAUTH recovery on Worker HTTP routes', async () => {
    const rawDb = buildDb();
    const db = createD1(rawDb);
    const { bucket } = createR2();
    const now = Date.now();
    seedShopAndCatalogRecipes(rawDb, now);

    // 1. Direct D1 helper calculation check:
    // - SKU-SINGLE-A: 12 - 2 = 10
    // - Combo (BOX: floor(15/2)=7, TAPE: floor((8-3)/1)=5) -> min = 5
    // - Retired SKU excluded
    const computed = await buildTikTokStockPushItems(db, SHOP_ID);
    assert.equal(computed.length, 2);
    const single = computed.find((x) => x.skuId === '1731432131200256807');
    const combo = computed.find((x) => x.skuId === '1731432131200999999');
    assert.equal(single?.targetQty, 10);
    assert.equal(combo?.targetQty, 5);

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

    const adminToken = await issueStaffJwt('ADMIN');
    const packerToken = await issueStaffJwt('PACKER');

    const callStaff = (p: string, method = 'GET', body?: unknown, token: string | null = adminToken) =>
      app.fetch(
        new Request(`https://omihub.test${p}`, {
          method,
          headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        }),
        env
      );

    // Unauth -> 401; PACKER -> 403
    assert.equal((await callStaff('/api/v1/channels/tiktok/bridge/commands', 'POST', { shopId: SHOP_ID, type: 'SYNC_CATALOG' }, null)).status, 401);
    assert.equal((await callStaff('/api/v1/channels/tiktok/bridge/commands', 'POST', { shopId: SHOP_ID, type: 'SYNC_CATALOG' }, packerToken)).status, 403);
    assert.equal((await callStaff('/api/v1/channels/tiktok/bridge/commands/push-stock', 'POST', { shopId: SHOP_ID }, packerToken)).status, 403);

    // /commands rejects PUSH_STOCK and client-supplied items/targetQty
    const pushWrongEp = await callStaff('/api/v1/channels/tiktok/bridge/commands', 'POST', { shopId: SHOP_ID, type: 'PUSH_STOCK' });
    assert.equal(pushWrongEp.status, 400);
    assert.equal(((await pushWrongEp.json()) as any).error.code, 'USE_PUSH_STOCK_ENDPOINT');

    const clientItemsReject = await callStaff('/api/v1/channels/tiktok/bridge/commands/push-stock', 'POST', {
      shopId: SHOP_ID,
      items: [{ skuId: '1731432131200256807', targetQty: 999 }],
    });
    assert.equal(clientItemsReject.status, 400);
    assert.equal(((await clientItemsReject.json()) as any).error.code, 'INVALID_STOCK_PUSH_OPTIONS');

    // Enqueue authoritative push-stock -> 201 with targetQty = 10 & 5 from D1
    const pushEnqRes = await callStaff('/api/v1/channels/tiktok/bridge/commands/push-stock', 'POST', {
      shopId: SHOP_ID,
      requestedFrom: 'iphone_safari',
    });
    assert.equal(pushEnqRes.status, 201);
    const pushEnqJson = (await pushEnqRes.json()) as any;
    assert.equal(pushEnqJson.data.targetCount, 2);
    assert.equal(pushEnqJson.data.command.items.find((i: any) => i.skuId === '1731432131200999999').targetQty, 5);

    // Read single command & list commands as STAFF
    const getCmdRes = await callStaff(`/api/v1/channels/tiktok/bridge/commands/${pushEnqJson.data.command.id}?shopId=${SHOP_ID}`);
    assert.equal(getCmdRes.status, 200);
    const listRes = await callStaff(`/api/v1/channels/tiktok/bridge/commands?shopId=${SHOP_ID}&limit=5`);
    assert.equal(listRes.status, 200);
    assert.equal(((await listRes.json()) as any).data.commands.length, 1);

    // Internal /poll requires valid distinct TIKTOK_CATALOG_BRIDGE_SECRET + non-replayed nonce
    const badPoll = signCollectorHeaders(BRIDGE_SECRET, { shopId: SHOP_ID });
    assert.equal(
      (
        await app.fetch(
          new Request('https://omihub.test/api/internal/tiktok-bridge/commands/poll', {
            method: 'POST',
            headers: badPoll.headers,
            body: badPoll.rawBody,
          }),
          env
        )
      ).status,
      401
    );

    // Mark shop CONNECTED_VERIFIED then report CAPTCHA_REQUIRED via /poll (verifies markSessionBlocked({ reason }) fix!)
    const att1 = makeSellerAttestation(SHOP_ID, 'Shop Huy Van');
    const attPoll = signCollectorHeaders(CATALOG_SECRET, {
      shopId: SHOP_ID,
      hostLabel: 'OWNER_LOCAL_CHROME_BRIDGE',
      sellerCenterEndpointAttestation: att1.attestation,
    });
    const rPoll1 = await app.fetch(
      new Request('https://omihub.test/api/internal/tiktok-bridge/commands/poll', {
        method: 'POST',
        headers: attPoll.headers,
        body: attPoll.rawBody,
      }),
      env
    );
    assert.equal(rPoll1.status, 200);
    const pollJson1 = (await rPoll1.json()) as any;
    assert.equal(pollJson1.data.sessionStatus.effectiveStatus, 'CONNECTED_VERIFIED');
    assert.equal(pollJson1.data.command.id, pushEnqJson.data.command.id);
    assert.equal(pollJson1.data.command.status, 'RUNNING');

    // Replay with exact same headers MUST be rejected 401 CATALOG_COLLECTOR_REPLAY
    const replayRes = await app.fetch(
      new Request('https://omihub.test/api/internal/tiktok-bridge/commands/poll', {
        method: 'POST',
        headers: attPoll.headers,
        body: attPoll.rawBody,
      }),
      env
    );
    assert.equal(replayRes.status, 401);

    // /complete with REAUTH_REQUIRED MUST cleanly transition bridge to REAUTH_REQUIRED (tests fix in routes line ~2114)
    const completeReauth = signCollectorHeaders(CATALOG_SECRET, {
      shopId: SHOP_ID,
      commandId: pollJson1.data.command.id,
      status: 'REAUTH_REQUIRED',
      hostLabel: 'OWNER_LOCAL_CHROME_BRIDGE',
      errorCode: 'CAPTCHA_REQUIRED',
      errorMessage: 'Captcha triggered',
    });
    const rCompReauth = await app.fetch(
      new Request('https://omihub.test/api/internal/tiktok-bridge/commands/complete', {
        method: 'POST',
        headers: completeReauth.headers,
        body: completeReauth.rawBody,
      }),
      env
    );
    assert.equal(rCompReauth.status, 200);

    // Confirm sticky REAUTH_REQUIRED on status, then /poll with CAPTCHA_REQUIRED stays 200 (tests fix in routes line ~2024)
    const captchaPoll = signCollectorHeaders(CATALOG_SECRET, {
      shopId: SHOP_ID,
      hostLabel: 'OWNER_LOCAL_CHROME_BRIDGE',
      sessionState: 'CAPTCHA_REQUIRED',
    });
    const rCaptcha = await app.fetch(
      new Request('https://omihub.test/api/internal/tiktok-bridge/commands/poll', {
        method: 'POST',
        headers: captchaPoll.headers,
        body: captchaPoll.rawBody,
      }),
      env
    );
    assert.equal(rCaptcha.status, 200);
    assert.equal(((await rCaptcha.json()) as any).data.sessionStatus.effectiveStatus, 'REAUTH_REQUIRED');

    // Now /poll with fresh valid Seller Center attestation RECOVERS sticky REAUTH_REQUIRED -> CONNECTED_VERIFIED
    const att2 = makeSellerAttestation(SHOP_ID, 'Shop Huy Van');
    const recoverPoll = signCollectorHeaders(CATALOG_SECRET, {
      shopId: SHOP_ID,
      hostLabel: 'OWNER_LOCAL_CHROME_BRIDGE',
      sellerCenterEndpointAttestation: att2.attestation,
    });
    const rRecover = await app.fetch(
      new Request('https://omihub.test/api/internal/tiktok-bridge/commands/poll', {
        method: 'POST',
        headers: recoverPoll.headers,
        body: recoverPoll.rawBody,
      }),
      env
    );
    assert.equal(rRecover.status, 200);
    assert.equal(((await rRecover.json()) as any).data.sessionStatus.effectiveStatus, 'CONNECTED_VERIFIED');
  });

  it('Q3: pushStockUpdatesViaAuthorizedSession computes signed deltas, enforces withheld/multi-warehouse/prohibited guards, skips 0-delta & verifies readback', async () => {
    const stockState = new Map<string, number>([
      ['1001', 10], // target 15 -> +5
      ['1002', 20], // target 20 -> delta 0 UNCHANGED
      ['1003', 5],  // withheld=4 + campaign=2 = 6; target 2 -> clamped to 6 -> +1
      ['1004', 8],  // multi-warehouse
      ['1005', 8],  // prohibited
      ['1006', 8],  // unit_inventories
    ]);
    const setCalls: Array<{ product_id: string; sku_id: string; quantity: number }> = [];

    const mockTransport = async ({ path: reqPath, body }: { path: string; method?: string; body?: string }) => {
      if (reqPath.startsWith(TIKTOK_SELLER_REGISTRY)) {
        return {
          status: 200,
          origin: 'https://seller-vn.tiktok.com',
          data: {
            code: 0,
            data: {
              sellers_data: {
                group: {
                  global_seller: {
                    seller_map: [{ seller_id: SHOP_ID, region: 'VN', is_visible: true, shop_name: 'Shop Huy Van' }],
                  },
                },
              },
            },
          },
        };
      }
      if (reqPath.startsWith(TIKTOK_SELLER_STOCK_QUERY_SKU)) {
        const parsed = JSON.parse(body || '{}');
        const skus = (parsed.sku_ids || []).map((sid: string) => {
          const qty = stockState.get(sid) ?? 0;
          if (sid === '1004') {
            return {
              product_id: '7004',
              sku_id: '1004',
              warehouse_stock_list: [
                { warehouse_id: 'w1', total_quantity: 4, is_stock_edit_prohibited: false },
                { warehouse_id: 'w2', total_quantity: 4, is_stock_edit_prohibited: false },
              ],
            };
          }
          return {
            product_id: `7${sid.slice(1)}`,
            sku_id: sid,
            withholding_quantity: sid === '1003' ? 4 : 1,
            campaign_quantity: sid === '1003' ? 2 : 0,
            creator_quantity: 0,
            warehouse_stock_list: [
              {
                warehouse_id: '7069451191066937093',
                total_quantity: qty,
                is_stock_edit_prohibited: sid === '1005',
                ...(sid === '1006' ? { unit_inventories: [{ unit_id: 'u1' }] } : {}),
              },
            ],
          };
        });
        return { status: 200, origin: 'https://seller-vn.tiktok.com', data: { code: 0, data: { skus } } };
      }
      if (reqPath.startsWith(TIKTOK_SELLER_STOCK_SET_IN_SHOP)) {
        const parsed = JSON.parse(body || '{}');
        const delta = Number(parsed.warehouse_quantity_list[0].quantity);
        const cur = stockState.get(parsed.sku_id) ?? 0;
        stockState.set(parsed.sku_id, cur + delta);
        setCalls.push({ product_id: parsed.product_id, sku_id: parsed.sku_id, quantity: delta });
        return { status: 200, origin: 'https://seller-vn.tiktok.com', data: { code: 0, message: 'success' } };
      }
      throw new Error(`Unexpected path: ${reqPath}`);
    };

    const res = await pushStockUpdatesViaAuthorizedSession(mockTransport, {
      shopId: SHOP_ID,
      delayMs: 0,
      updates: [
        { productId: '7001', skuId: '1001', targetQty: 15 },
        { productId: '7002', skuId: '1002', targetQty: 20 },
        { productId: '7003', skuId: '1003', targetQty: 2 },
        { productId: '7004', skuId: '1004', targetQty: 5 },
        { productId: '7005', skuId: '1005', targetQty: 5 },
        { productId: '7006', skuId: '1006', targetQty: 5 },
      ],
    });

    assert.equal(res.pushedCount, 2);
    assert.equal(res.skippedUnchangedCount, 1);
    assert.equal(res.failedCount, 3);
    assert.deepEqual(setCalls, [
      { product_id: '7001', sku_id: '1001', quantity: 5 },
      { product_id: '7003', sku_id: '1003', quantity: 1 },
    ]);
    assert.equal(res.details.find((d: any) => d.skuId === '1001').finalQty, 15);
    assert.equal(res.details.find((d: any) => d.skuId === '1002').status, 'UNCHANGED');
    assert.equal(res.details.find((d: any) => d.skuId === '1003').finalQty, 6);
    assert.equal(res.details.find((d: any) => d.skuId === '1004').errorCode, 'MULTI_WAREHOUSE_BLOCKED');
    assert.equal(res.details.find((d: any) => d.skuId === '1005').errorCode, 'STOCK_EDIT_PROHIBITED');
    assert.equal(res.details.find((d: any) => d.skuId === '1006').errorCode, 'UNIT_INVENTORIES_UNSUPPORTED');

    // 401/403 from Seller Center throws REAUTH_REQUIRED
    await assert.rejects(
      () =>
        pushStockUpdatesViaAuthorizedSession(
          async () => ({ status: 401, origin: 'https://seller-vn.tiktok.com', data: {} }),
          { shopId: SHOP_ID, delayMs: 0, updates: [{ productId: '7001', skuId: '1001', targetQty: 15 }] }
        ),
      /REAUTH_REQUIRED/
    );
  });

  it('Q4: local launcher remote poller recovers REAUTH_REQUIRED, executes SYNC_CATALOG/PUSH_STOCK/VERIFY_SESSION & handles uncaught errors safely', async () => {
    const rawDb = buildDb();
    const db = createD1(rawDb);
    const { bucket } = createR2();
    const now = Date.now();
    seedShopAndCatalogRecipes(rawDb, now);

    // Seed sticky REAUTH_REQUIRED state BEFORE poller wakes up
    const bridgeSvc = new TikTokBridgeService();
    await bridgeSvc.markSessionBlocked(db, SHOP_ID, {
      reason: 'SELLER_VERIFICATION_FAILED',
      hostLabel: 'iphone_safari',
      now: now - 60_000,
    });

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
    const adminToken = await issueStaffJwt('ADMIN');

    const registryPayload = {
      code: 0,
      data: { sellers_data: { group: { global_seller: { seller_map: [{ seller_id: SHOP_ID, region: 'VN', is_visible: true, shop_name: 'Shop Huy Van' }] } } } },
    };
    const stockPayload = {
      code: 0,
      data: {
        total_sku_count: 1,
        skus: [
          {
            sku_id: '1731432131200256807',
            product_id: '1729981965804145447',
            product_title: 'San pham don A',
            seller_sku: 'SKU-SINGLE-A',
            properties: [],
            images: [{ thumb_url_list: ['https://cdn.example/a.png'] }],
            warehouse_stock_list: [{ warehouse_id: '7069451191066937093', warehouse_name: 'HCM', total_quantity: 5, in_shop_stock: 5 }],
            open_quantity: 5,
            warehouse_total_quantity: 5,
            status: 2,
          },
        ],
      },
    };

    let throwEnsureTab = false;
    let failNextCompleteOnce = false;
    const observedCatalogTabIds: Array<string | undefined> = [];
    const observedPushTabIds: Array<string | undefined> = [];
    const profilesRoot = mkdtempSync(path.join(os.tmpdir(), 'shv-1d-poller-'));
    const launcher = createTikTokLocalLauncher({
      port: 0,
      profilesRoot,
      noDefaultDpapi: true,
      catalogCollectorKey: CATALOG_SECRET,
      apiBaseUrl: 'http://127.0.0.1:8787',
      enableRemotePoller: true,
      pollIntervalMs: 600_000,
      commandCompleteRetryDelayMs: 0,
      chromeController: {
        ensureShopChromeTab: async () => {
          if (throwEnsureTab) throw new Error('CDP_CRASHED');
          return { targetId: 'tab_remote_1', cdpUrl: 'http://127.0.0.1:19521', launched: false, tabCount: 1 };
        },
        focusShopTab: async () => {},
      },
      buildAttestation: async ({ shopId }: any) => {
        const a = makeSellerAttestation(shopId, 'Shop Huy Van');
        return { verified: true, sellerId: shopId, maskedAccountIdentity: a.maskedAccountIdentity, attestation: a.attestation };
      },
      readCatalogEnvelope: async (opts: any) => {
        observedCatalogTabIds.push(opts.tabId);
        return buildObservedCatalogEnvelope(stockPayload, registryPayload, {
          shopId: opts.shopId,
          expectedPage: opts.expectedPage,
          expectedRevision: opts.expectedRevision,
          restart: opts.restart,
          endpoint: opts.endpoint || TIKTOK_SELLER_CATALOG_LIST,
          pageSize: opts.pageSize,
        });
      },
      pushStockUpdates: async ({ shopId, updates, tabId }: any) => {
        observedPushTabIds.push(tabId);
        return {
          shopId,
          pushedCount: updates.length,
          skippedUnchangedCount: 0,
          failedCount: 0,
          details: updates.map((u: any) => ({ skuId: u.skuId, status: 'PUSHED', previousQty: 5, targetQty: u.targetQty, finalQty: u.targetQty, deltaApplied: u.targetQty - 5 })),
        };
      },
      catalogFetcher: async (url: string, init: any) => {
        const parsed = new URL(String(url));
        if (parsed.pathname === '/api/internal/tiktok-bridge/commands/complete' && failNextCompleteOnce) {
          failNextCompleteOnce = false;
          return new Response(JSON.stringify({ success: false, error: { code: 'TRANSIENT_500' } }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return app.fetch(
          new Request(`https://omihub.test${parsed.pathname}${parsed.search}`, {
            method: init?.method || 'POST',
            headers: init?.headers,
            body: init?.body,
          }),
          env
        );
      },
    });
    launcher.registry.ensureEntry(SHOP_ID, 'Shop Huy Van');
    const { port } = await launcher.listen();

    try {
      // 1. First poll tick recovers sticky REAUTH_REQUIRED -> CONNECTED_VERIFIED and health hides secret
      const t1 = await launcher.runRemotePollerTick();
      assert.equal(t1.processed, 0);
      const statusAfterPoll = await (
        await app.fetch(
          new Request(`https://omihub.test/api/v1/channels/tiktok/bridge/status?shopId=${SHOP_ID}`, {
            headers: { Authorization: `Bearer ${adminToken}` },
          }),
          env
        )
      ).json() as any;
      assert.equal(statusAfterPoll.data.effectiveStatus, 'CONNECTED_VERIFIED');

      const healthText = await (await fetch(`http://127.0.0.1:${port}/health`, { headers: { Origin: ALLOWED_ORIGIN } })).text();
      assert.equal(healthText.includes(CATALOG_SECRET), false);
      const health = JSON.parse(healthText);
      assert.equal(health.data.remotePollerEnabled, true);
      assert.equal(health.data.lastRemotePollOk, true);

      // 2. Remote SYNC_CATALOG
      const enqSync = (await (
        await app.fetch(
          new Request('https://omihub.test/api/v1/channels/tiktok/bridge/commands', {
            method: 'POST',
            headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ shopId: SHOP_ID, type: 'SYNC_CATALOG', restart: true, maxPages: 1 }),
          }),
          env
        )
      ).json()) as any;
      const t2 = await launcher.runRemotePollerTick();
      assert.equal(t2.processed, 1);
      const syncDone = (await (
        await app.fetch(
          new Request(`https://omihub.test/api/v1/channels/tiktok/bridge/commands/${enqSync.data.command.id}?shopId=${SHOP_ID}`, {
            headers: { Authorization: `Bearer ${adminToken}` },
          }),
          env
        )
      ).json()) as any;
      assert.equal(syncDone.data.command.status, 'COMPLETED', `SYNC_CATALOG result: ${JSON.stringify(syncDone.data.command)}`);
      assert.equal(syncDone.data.command.result.variantsSynced, 1);
      assert.equal(syncDone.data.command.result.changedCount, 1);
      assert.equal(syncDone.data.command.result.skippedCount, 0);
      assert.deepEqual(observedCatalogTabIds, ['tab_remote_1']);

      // P0 #1: removed unauthenticated localhost /api/local/tiktok/push-stock returns 404
      const removedLocalPush = await fetch(`http://127.0.0.1:${port}/api/local/tiktok/push-stock`, {
        method: 'POST',
        headers: { Origin: ALLOWED_ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ shopId: SHOP_ID, updates: [{ productId: '1729981965804145447', skuId: '1731432131200256807', targetQty: 99 }] }),
      });
      assert.equal(removedLocalPush.status, 404);

      // 3. Remote PUSH_STOCK (also verifies transient 500 on /commands/complete retries once & passes tabId)
      failNextCompleteOnce = true;
      const enqPush = (await (
        await app.fetch(
          new Request('https://omihub.test/api/v1/channels/tiktok/bridge/commands/push-stock', {
            method: 'POST',
            headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ shopId: SHOP_ID }),
          }),
          env
        )
      ).json()) as any;
      await launcher.runRemotePollerTick();
      const pushDone = (await (
        await app.fetch(
          new Request(`https://omihub.test/api/v1/channels/tiktok/bridge/commands/${enqPush.data.command.id}?shopId=${SHOP_ID}`, {
            headers: { Authorization: `Bearer ${adminToken}` },
          }),
          env
        )
      ).json()) as any;
      assert.equal(pushDone.data.command.status, 'COMPLETED');
      assert.equal(pushDone.data.command.result.pushedCount, 2);
      assert.deepEqual(observedPushTabIds, ['tab_remote_1']);

      // 4. Remote VERIFY_SESSION
      const enqVer = (await (
        await app.fetch(
          new Request('https://omihub.test/api/v1/channels/tiktok/bridge/commands', {
            method: 'POST',
            headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ shopId: SHOP_ID, type: 'VERIFY_SESSION' }),
          }),
          env
        )
      ).json()) as any;
      await launcher.runRemotePollerTick();
      const verDone = (await (
        await app.fetch(
          new Request(`https://omihub.test/api/v1/channels/tiktok/bridge/commands/${enqVer.data.command.id}?shopId=${SHOP_ID}`, {
            headers: { Authorization: `Bearer ${adminToken}` },
          }),
          env
        )
      ).json()) as any;
      assert.equal(verDone.data.command.status, 'COMPLETED');

      // 5. Outer try/catch in runSingleRemoteCommand completes FAILED on uncaught tab error instead of hanging 180s
      throwEnsureTab = true;
      const enqErr = (await (
        await app.fetch(
          new Request('https://omihub.test/api/v1/channels/tiktok/bridge/commands', {
            method: 'POST',
            headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ shopId: SHOP_ID, type: 'VERIFY_SESSION' }),
          }),
          env
        )
      ).json()) as any;
      await launcher.runRemotePollerTick();
      const errDone = (await (
        await app.fetch(
          new Request(`https://omihub.test/api/v1/channels/tiktok/bridge/commands/${enqErr.data.command.id}?shopId=${SHOP_ID}`, {
            headers: { Authorization: `Bearer ${adminToken}` },
          }),
          env
        )
      ).json()) as any;
      assert.equal(errDone.data.command.status, 'FAILED');
    } finally {
      await launcher.close();
      rmSync(profilesRoot, { recursive: true, force: true });
    }
  });

  it('Q5: rejects null/string quantities, fails closed on post-write readback mismatch/failure, and removes hardcoded shopId fallback from warehouse-inventory.js', async () => {
    const registryData = {
      code: 0,
      data: { sellers_data: { group: { global_seller: { seller_map: [{ seller_id: SHOP_ID, region: 'VN', is_visible: true, shop_name: 'Shop Huy Van' }] } } } },
    };

    // 1. null and string total_quantity MUST NOT coerce to 0; set_stock never called
    let setCalledCount = 0;
    const nullTransport = async ({ path: reqPath, body }: { path: string; body?: string }) => {
      if (reqPath.startsWith(TIKTOK_SELLER_REGISTRY)) {
        return { status: 200, origin: 'https://seller-vn.tiktok.com', data: registryData };
      }
      if (reqPath.startsWith(TIKTOK_SELLER_STOCK_QUERY_SKU)) {
        const parsed = JSON.parse(body || '{}');
        return {
          status: 200,
          origin: 'https://seller-vn.tiktok.com',
          data: {
            code: 0,
            data: {
              skus: (parsed.sku_ids || []).map((sid: string) => ({
                product_id: sid === '2001' ? '8001' : '8002',
                sku_id: sid,
                warehouse_stock_list: [
                  { warehouse_id: '7069451191066937093', total_quantity: sid === '2001' ? null : '5', is_stock_edit_prohibited: false },
                ],
              })),
            },
          },
        };
      }
      if (reqPath.startsWith(TIKTOK_SELLER_STOCK_SET_IN_SHOP)) {
        setCalledCount++;
        return { status: 200, origin: 'https://seller-vn.tiktok.com', data: { code: 0 } };
      }
      throw new Error(`Unexpected path: ${reqPath}`);
    };
    const nullRes = await pushStockUpdatesViaAuthorizedSession(nullTransport, {
      shopId: SHOP_ID,
      delayMs: 0,
      updates: [
        { productId: '8001', skuId: '2001', targetQty: 10 },
        { productId: '8002', skuId: '2002', targetQty: 10 },
      ],
    });
    assert.equal(setCalledCount, 0);
    assert.equal(nullRes.pushedCount, 0);
    assert.equal(nullRes.failedCount, 2);
    assert.ok(nullRes.details.every((d: any) => d.errorCode === 'STOCK_TOTAL_QUANTITY_INVALID'));

    // 2. Post-write readback mismatch -> READBACK_MISMATCH (pushedCount: 0, failedCount: 1)
    let queryCallNum = 0;
    const mismatchTransport = async ({ path: reqPath }: { path: string }) => {
      if (reqPath.startsWith(TIKTOK_SELLER_REGISTRY)) {
        return { status: 200, origin: 'https://seller-vn.tiktok.com', data: registryData };
      }
      if (reqPath.startsWith(TIKTOK_SELLER_STOCK_QUERY_SKU)) {
        queryCallNum++;
        return {
          status: 200,
          origin: 'https://seller-vn.tiktok.com',
          data: {
            code: 0,
            data: {
              skus: [
                {
                  product_id: '8003',
                  sku_id: '2003',
                  warehouse_stock_list: [
                    { warehouse_id: '7069451191066937093', total_quantity: queryCallNum === 1 ? 5 : 12, is_stock_edit_prohibited: false },
                  ],
                },
              ],
            },
          },
        };
      }
      if (reqPath.startsWith(TIKTOK_SELLER_STOCK_SET_IN_SHOP)) {
        return { status: 200, origin: 'https://seller-vn.tiktok.com', data: { code: 0 } };
      }
      throw new Error(`Unexpected path: ${reqPath}`);
    };
    const mmRes = await pushStockUpdatesViaAuthorizedSession(mismatchTransport, {
      shopId: SHOP_ID,
      delayMs: 0,
      updates: [{ productId: '8003', skuId: '2003', targetQty: 15 }],
    });
    assert.equal(mmRes.pushedCount, 0);
    assert.equal(mmRes.failedCount, 1);
    assert.equal(mmRes.details[0].status, 'READBACK_MISMATCH');
    assert.equal(mmRes.details[0].finalQty, 12);

    // 3. Post-write readback failure (code != 0) -> READBACK_UNVERIFIED (pushedCount: 0, failedCount: 1)
    let queryFailNum = 0;
    const readbackErrTransport = async ({ path: reqPath }: { path: string }) => {
      if (reqPath.startsWith(TIKTOK_SELLER_REGISTRY)) {
        return { status: 200, origin: 'https://seller-vn.tiktok.com', data: registryData };
      }
      if (reqPath.startsWith(TIKTOK_SELLER_STOCK_QUERY_SKU)) {
        queryFailNum++;
        if (queryFailNum > 1) return { status: 200, origin: 'https://seller-vn.tiktok.com', data: { code: 50001 } };
        return {
          status: 200,
          origin: 'https://seller-vn.tiktok.com',
          data: {
            code: 0,
            data: { skus: [{ product_id: '8004', sku_id: '2004', warehouse_stock_list: [{ warehouse_id: 'w1', total_quantity: 5, is_stock_edit_prohibited: false }] }] },
          },
        };
      }
      if (reqPath.startsWith(TIKTOK_SELLER_STOCK_SET_IN_SHOP)) {
        return { status: 200, origin: 'https://seller-vn.tiktok.com', data: { code: 0 } };
      }
      throw new Error(`Unexpected path: ${reqPath}`);
    };
    const rbfRes = await pushStockUpdatesViaAuthorizedSession(readbackErrTransport, {
      shopId: SHOP_ID,
      delayMs: 0,
      updates: [{ productId: '8004', skuId: '2004', targetQty: 10 }],
    });
    assert.equal(rbfRes.pushedCount, 0);
    assert.equal(rbfRes.failedCount, 1);
    assert.equal(rbfRes.details[0].status, 'READBACK_UNVERIFIED');
    assert.equal(rbfRes.details[0].errorCode, 'STOCK_READBACK_FAILED');

    // 4. Verify warehouse-inventory.js has NO hardcoded shop ID fallback literal
    const wiPath = path.resolve(import.meta.dirname, '../../apps/fe/js/inventory/warehouse-inventory.js');
    const wiSrc = readFileSync(wiPath, 'utf8');
    assert.equal(wiSrc.includes('7494533412491856679'), false);
  });

  it('Q6: excludes stale marketplace statuses, paginates >50 SKUs with cursor, and rejects QUEUED/404 /commands/complete before touching attestation', async () => {
    const rawDb = buildDb();
    const db = createD1(rawDb);
    const { bucket } = createR2();
    const now = Date.now();

    rawDb.exec(`
      INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, created_at, updated_at)
      VALUES ('row_tt_pag', '${SHOP_ID}', 'tiktok', 'Shop Huy Van', 'ACTIVE', ${now}, ${now});
      INSERT INTO inventory (id, sku, barcode, product_name, shelf_location, stock_quantity, reserved_quantity, min_stock_alert, cost_price, selling_price, updated_at)
      VALUES ('inv_pag', 'SKU-PAG-1', NULL, 'San pham pag', 'A-01', 33, 3, 5, 10000, 25000, ${now});
    `);

    const insVar = rawDb.prepare(
      `INSERT INTO inventory_catalog_variants (channel, shop_id, item_id, variant_id, content_json, changed_at, last_seen_revision, retired_at)
       VALUES ('tiktok', '${SHOP_ID}', ?, ?, ?, ${now}, 1, NULL)`
    );
    const insVer = rawDb.prepare(
      `INSERT INTO inventory_variant_recipe_versions (id, channel, shop_id, item_id, variant_id, version, operation_id, created_by, created_at)
       VALUES (?, 'tiktok', '${SHOP_ID}', ?, ?, 1, ?, 'admin', ${now})`
    );
    const insComp = rawDb.prepare(
      `INSERT INTO inventory_variant_recipe_components (recipe_version_id, master_sku, quantity) VALUES (?, 'SKU-PAG-1', 1)`
    );
    const insAct = rawDb.prepare(
      `INSERT INTO inventory_active_recipe_versions (channel, shop_id, item_id, variant_id, recipe_version_id)
       VALUES ('tiktok', '${SHOP_ID}', ?, ?, ?)`
    );

    // Insert 52 active variants + 3 stale variants (DELETED, BANNED, INACTIVE)
    for (let i = 1; i <= 55; i++) {
      const itemId = String(900000 + i);
      const varId = String(800000 + i);
      const stale = i === 10 ? 'DELETED' : i === 20 ? 'BANNED' : i === 30 ? 'INACTIVE' : 'ACTIVE';
      const rvId = `rv_pag_${i}`;
      insVar.run(itemId, varId, JSON.stringify({ externalSku: `EXT-${i}`, status: stale }));
      insVer.run(rvId, itemId, varId, `op_pag_${i}`);
      insComp.run(rvId);
      insAct.run(itemId, varId, rvId);
    }

    // Batch 1 -> 50 items, hasMore: true, nextCursor
    const b1 = await buildTikTokStockPushBatch(db, SHOP_ID, { limit: 50 });
    assert.equal(b1.items.length, 50);
    assert.equal(b1.hasMore, true);
    assert.ok(b1.nextCursor);

    // Batch 2 -> remaining 2 items (55 - 3 stale - 50 = 2), hasMore: false
    const b2 = await buildTikTokStockPushBatch(db, SHOP_ID, {
      limit: 50,
      afterItemId: b1.nextCursor!.afterItemId,
      afterVariantId: b1.nextCursor!.afterVariantId,
    });
    assert.equal(b2.items.length, 2);
    assert.equal(b2.hasMore, false);
    assert.equal(b2.nextCursor, null);

    // Combined unique SKUs strictly exclude stale variants (900010/900020/900030)
    const allIds = [...b1.items, ...b2.items].map((x) => x.productId);
    assert.equal(new Set(allIds).size, 52);
    assert.equal(allIds.includes('900010'), false);
    assert.equal(allIds.includes('900020'), false);
    assert.equal(allIds.includes('900030'), false);

    // /commands/complete rejects QUEUED (409 COMMAND_NOT_RUNNING) and missing 404 BEFORE consuming attestation nonce or clearing REAUTH_REQUIRED
    const bridgeSvc = new TikTokBridgeService();
    await bridgeSvc.markSessionBlocked(db, SHOP_ID, {
      reason: 'SELLER_VERIFICATION_FAILED',
      hostLabel: 'iphone_safari',
      now: now - 5000,
    });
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
    const adminToken = await issueStaffJwt('ADMIN');

    // Enqueue batch 1 via HTTP route (verifies cursor + hasMore fields on /commands/push-stock)
    const enq1Res = await app.fetch(
      new Request('https://omihub.test/api/v1/channels/tiktok/bridge/commands/push-stock', {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ shopId: SHOP_ID }),
      }),
      env
    );
    assert.equal(enq1Res.status, 201);
    const enq1Json = (await enq1Res.json()) as any;
    assert.equal(enq1Json.data.targetCount, 50);
    assert.equal(enq1Json.data.hasMore, true);
    assert.ok(enq1Json.data.nextCursor);

    // Attempt /commands/complete directly on QUEUED command with valid attestation -> 409 COMMAND_NOT_RUNNING, nonce NOT consumed, status stays REAUTH_REQUIRED
    const att = makeSellerAttestation(SHOP_ID, 'Shop Huy Van');
    const badCompleteQueued = signCollectorHeaders(CATALOG_SECRET, {
      shopId: SHOP_ID,
      commandId: enq1Json.data.command.id,
      status: 'COMPLETED',
      sellerCenterEndpointAttestation: att.attestation,
    });
    const queuedResp = await app.fetch(
      new Request('https://omihub.test/api/internal/tiktok-bridge/commands/complete', {
        method: 'POST',
        headers: badCompleteQueued.headers,
        body: badCompleteQueued.rawBody,
      }),
      env
    );
    assert.equal(queuedResp.status, 409);
    assert.equal(((await queuedResp.json()) as any).error.code, 'COMMAND_NOT_RUNNING');

    // Attempt /commands/complete on non-existent command with same attestation -> 404 COMMAND_NOT_FOUND
    const badCompleteMissing = signCollectorHeaders(CATALOG_SECRET, {
      shopId: SHOP_ID,
      commandId: '1765000000000_deadbeef',
      status: 'COMPLETED',
      sellerCenterEndpointAttestation: att.attestation,
    });
    const missingResp = await app.fetch(
      new Request('https://omihub.test/api/internal/tiktok-bridge/commands/complete', {
        method: 'POST',
        headers: badCompleteMissing.headers,
        body: badCompleteMissing.rawBody,
      }),
      env
    );
    assert.equal(missingResp.status, 404);

    // Bridge status MUST remain REAUTH_REQUIRED, and the exact same attestation MUST still work once claimed!
    const statusStillBlocked = await bridgeSvc.getStatus(db, SHOP_ID);
    assert.equal(statusStillBlocked.effectiveStatus, 'REAUTH_REQUIRED');

    const pollClaim = signCollectorHeaders(CATALOG_SECRET, { shopId: SHOP_ID, hostLabel: 'OWNER_LOCAL_CHROME_BRIDGE' });
    const pollRes = await app.fetch(
      new Request('https://omihub.test/api/internal/tiktok-bridge/commands/poll', {
        method: 'POST',
        headers: pollClaim.headers,
        body: pollClaim.rawBody,
      }),
      env
    );
    assert.equal(pollRes.status, 200);
    assert.equal(((await pollRes.json()) as any).data.command.status, 'RUNNING');

    const validComplete = signCollectorHeaders(CATALOG_SECRET, {
      shopId: SHOP_ID,
      commandId: enq1Json.data.command.id,
      status: 'COMPLETED',
      sellerCenterEndpointAttestation: att.attestation,
    });
    const validCompResp = await app.fetch(
      new Request('https://omihub.test/api/internal/tiktok-bridge/commands/complete', {
        method: 'POST',
        headers: validComplete.headers,
        body: validComplete.rawBody,
      }),
      env
    );
    assert.equal(validCompResp.status, 200);
    assert.equal((await bridgeSvc.getStatus(db, SHOP_ID)).effectiveStatus, 'CONNECTED_VERIFIED');

    // Verify P2 edge cases: masterSkus: [] throws 400 INVALID_MASTER_SKUS; non-string cursor returns 400 INVALID_STOCK_PUSH_CURSOR
    await assert.rejects(
      () => buildTikTokStockPushBatch(db, SHOP_ID, { masterSkus: [] }),
      (err: any) => err instanceof TikTokRemoteQueueError && err.code === 'INVALID_MASTER_SKUS' && err.httpStatus === 400
    );
    const badCursorResp = await app.fetch(
      new Request('https://omihub.test/api/v1/channels/tiktok/bridge/commands/push-stock', {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ shopId: SHOP_ID, afterItemId: 123 }),
      }),
      env
    );
    assert.equal(badCursorResp.status, 400);
    assert.equal(((await badCursorResp.json()) as any).error.code, 'INVALID_STOCK_PUSH_CURSOR');

    // Verify P1 #1 + live order/list contract: readOrdersViaAuthorizedSession with buildFreshSellerCenterAttestation bounds (pageDelayMs: 800 >= 600) succeeds
    const attestBatch = await readOrdersViaAuthorizedSession(
      async ({ path: reqPath, body: reqBody }) => {
        if (reqPath.startsWith(TIKTOK_SELLER_REGISTRY)) {
          return {
            status: 200,
            origin: 'https://seller-vn.tiktok.com',
            path: reqPath,
            data: { code: 0, data: { sellers_data: { group: { global_seller: { seller_map: [{ seller_id: SHOP_ID, region: 'VN', is_visible: true, shop_name: 'Shop Huy Van' }] } } } } },
          };
        }
        const orderUrl = new URL(reqPath, 'https://seller-vn.tiktok.com');
        assert.equal(orderUrl.searchParams.get('aid'), '4068');
        assert.equal(orderUrl.searchParams.get('locale'), 'vi-VN');
        const parsedOrderBody = JSON.parse(String(reqBody || '{}'));
        assert.equal(parsedOrderBody.pagination_type, 0);
        assert.equal(parsedOrderBody.sort_info, '6');
        assert.deepEqual(parsedOrderBody.search_condition, { condition_list: {} });
        assert.equal(parsedOrderBody.search_cursor, '');
        return {
          status: 200,
          origin: 'https://seller-vn.tiktok.com',
          path: reqPath,
          data: { code: 0, data: { main_orders: [], has_more: false, total_count: 0 } },
        };
      },
      { expectedShopId: SHOP_ID, maxPages: 1, maxOrders: 5, pageDelayMs: 800 }
    );
    assert.equal(attestBatch.identity.sellerId, SHOP_ID);
    const readerSrc = readFileSync(
      path.resolve(import.meta.dirname, '../../services/app/src/modules/channels/tiktok/tiktok-seller-endpoint-reader.mjs'),
      'utf8'
    );
    assert.equal(readerSrc.includes('pageDelayMs: 800'), true);
    assert.equal(readerSrc.includes('pageDelayMs: 500'), false);
  });

  it('Slice 2 D1 hotfix: TikTok remote queue uses prefix range seek without table/index full scan and Chrome bridge reads real changedCount/skippedCount', async () => {
    const raw = new DatabaseSync(':memory:');
    for (const f of readdirSync(MIGRATIONS_DIR).filter((x) => x.endsWith('.sql')).sort()) {
      raw.exec(readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8'));
    }
    const baseDb = createD1(raw);
    const seenSqls: string[] = [];
    const trackedDb: D1Database = {
      prepare(sql: string) {
        seenSqls.push(sql);
        const stmt = baseDb.prepare(sql);
        const origBind = stmt.bind.bind(stmt);
        stmt.bind = (...args: unknown[]) => origBind(...args);
        return stmt;
      },
      dump: () => baseDb.dump(),
      exec: (sql: string) => baseDb.exec(sql),
      batch: (stmts: D1PreparedStatement[]) => baseDb.batch(stmts),
    };
    const SHOP_A = '7494533412491856679';
    const SHOP_PREFIX_NEIGHBOR = '74945334124918566790';
    raw.exec(`
      INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, app_category, environment, sync_orders, sync_inventory, created_at, updated_at)
      VALUES ('s-a', 'tiktok', '${SHOP_A}', 'Shop A', 'ACTIVE', 'seller_center', 'live', 1, 0, 1, 1),
             ('s-b', 'tiktok', '${SHOP_PREFIX_NEIGHBOR}', 'Shop Neighbor', 'ACTIVE', 'seller_center', 'live', 1, 0, 1, 1);
    `);

    try {
      const queue = new TikTokRemoteQueueService();
      await queue.enqueueCommand(trackedDb, { shopId: SHOP_A, type: 'VERIFY_SESSION', requestedBy: 'admin' });
      await queue.enqueueCommand(trackedDb, { shopId: SHOP_PREFIX_NEIGHBOR, type: 'VERIFY_SESSION', requestedBy: 'admin' });

      seenSqls.length = 0;
      const cmdsA = await queue.listCommands(trackedDb, SHOP_A, 10);
      assert.equal(cmdsA.length, 1);
      assert.equal(cmdsA[0].shopId, SHOP_A);
      assert.ok(seenSqls.some((s) => /key >= \? AND key < \?/i.test(s)), 'Expected range seek query on system_auth_settings');
      assert.equal(seenSqls.some((s) => /key LIKE \?/i.test(s)), false, 'Full index scan LIKE query must not be used');

      const eqp = raw
        .prepare('EXPLAIN QUERY PLAN SELECT key, value, updated_at FROM system_auth_settings WHERE key >= ? AND key < ? ORDER BY key ASC LIMIT 100')
        .all(`tiktok_remote_cmd::${SHOP_A}::`, `tiktok_remote_cmd::${SHOP_A}:;`) as Array<{ detail: string }>;
      assert.ok(eqp.some((r) => /SEARCH system_auth_settings USING INDEX/i.test(r.detail)), `Expected index range SEARCH, got ${JSON.stringify(eqp)}`);
      assert.equal(eqp.some((r) => /\bSCAN\b/i.test(r.detail)), false, `Must not full-scan system_auth_settings: ${JSON.stringify(eqp)}`);

      // Verify FE tiktok-chrome-connect.js reads real changedCount/skippedCount (never autoActivatedCount)
      const bridgeJs = readFileSync(
        path.resolve(import.meta.dirname, '../../apps/fe/js/channels/tiktok-chrome-connect.js'),
        'utf8'
      );
      assert.ok(bridgeJs.includes('const changedVal = Number(resObj.changedCount ?? resObj.upsertedCount ?? resObj.changed ?? 0) || 0;'));
      assert.ok(bridgeJs.includes('const skippedVal = Number(resObj.skippedCount ?? resObj.unchangedCount ?? resObj.skipped ?? 0) || 0;'));
    } finally {
      raw.close();
    }
  });

  it('Finance Slice TC-1: ADMIN enqueues remote SYNC_FINANCE -> poller executes readFinanceViaCdp -> /finance-batch updates D1 order_financials', async () => {
    const raw = buildDb();
    const db = createD1(raw);
    try {
      const now = Date.now();
      raw.exec(`
        INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, app_category, environment, sync_orders, sync_inventory, created_at, updated_at)
        VALUES ('shop_rf_1', 'tiktok', '${SHOP_ID}', 'Shop Huy Van', 'VERIFIED', 'seller_center', 'live', 1, 0, ${now}, ${now});
        INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at)
        VALUES ('ord_tt_rf1', '${SHOP_ID}', 'TT_REMOTE_FIN_01', 'tiktok', 'COMPLETED', 'DA_GIAO_HANG', 150000, 'VND', ${now}, ${now});
      `);

      const env = {
        DB: db,
        OMIHUB_JWT_SECRET: JWT_SECRET,
        OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
        OMIHUB_ENFORCE_AUTH: 'true',
        TIKTOK_BRIDGE_SECRET: BRIDGE_SECRET,
        TIKTOK_CATALOG_BRIDGE_SECRET: CATALOG_SECRET,
        ENVIRONMENT: 'test',
      } as any;
      const adminToken = await issueStaffJwt('ADMIN');
      const observedFinanceOpts: any[] = [];
      const profilesRoot = mkdtempSync(path.join(os.tmpdir(), 'shv-tc1-fin-poller-'));
      const launcher = createTikTokLocalLauncher({
        port: 0,
        profilesRoot,
        noDefaultDpapi: true,
        catalogCollectorKey: CATALOG_SECRET,
        apiBaseUrl: 'http://127.0.0.1:8787',
        enableRemotePoller: true,
        pollIntervalMs: 600_000,
        commandCompleteRetryDelayMs: 0,
        chromeController: {
          ensureShopChromeTab: async () => ({
            targetId: 'tab_fin_1',
            cdpUrl: 'http://127.0.0.1:19521',
            launched: false,
            tabCount: 1,
          }),
          focusShopTab: async () => {},
        },
        buildAttestation: async ({ shopId }: any) => {
          const a = makeSellerAttestation(shopId, 'Shop Huy Van');
          return { verified: true, sellerId: shopId, maskedAccountIdentity: a.maskedAccountIdentity, attestation: a.attestation };
        },
        readFinanceViaCdp: async (opts: any) => {
          observedFinanceOpts.push(opts);
          return {
            identity: { sellerId: opts.shopId },
            statementVersion: '2026-11-29T09:00Z',
            scannedRecords: 1,
            settledCount: 1,
            unsettledSkippedCount: 0,
            buyerObservationsCount: 1,
            feeTreesCount: 1,
            parsedTransactions: [
              {
                orderSn: 'TT_REMOTE_FIN_01',
                statementDetailId: 'stmt_tt_rf1',
                settlementStatus: 2,
                settlementAmountVnd: 136500,
                occurredAt: now,
                details: { fixedFee: -6000, paymentFee: -3000, shipping: -4500, totalFees: -13500 },
              },
            ],
            buyerObservations: [{ orderSn: 'TT_REMOTE_FIN_01', grandTotalVnd: 150000, observedAt: now }],
          };
        },
        catalogFetcher: async (url: string, init: any) => {
          const parsed = new URL(String(url));
          return app.fetch(
            new Request(`https://omihub.test${parsed.pathname}${parsed.search}`, {
              method: init?.method || 'POST',
              headers: init?.headers,
              body: init?.body,
            }),
            env
          );
        },
      });

      launcher.registry.ensureEntry(SHOP_ID, 'Shop Huy Van');
      await launcher.listen();
      try {
        const enqRes = await app.fetch(
          new Request('https://omihub.test/api/v1/channels/tiktok/bridge/commands', {
            method: 'POST',
            headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ shopId: SHOP_ID, type: 'SYNC_FINANCE', limit: 25, requestedFrom: 'mobile_web' }),
          }),
          env
        );
        assert.equal(enqRes.status, 201);
        const enqJson = (await enqRes.json()) as any;
        const cmdId = enqJson.data.command.id;

        const tick = await launcher.runRemotePollerTick();
        assert.equal(tick.processed, 1);

        const doneJson = (await (
          await app.fetch(
            new Request(`https://omihub.test/api/v1/channels/tiktok/bridge/commands/${cmdId}?shopId=${SHOP_ID}`, {
              headers: { Authorization: `Bearer ${adminToken}` },
            }),
            env
          )
        ).json()) as any;
        assert.equal(doneJson.data.command.status, 'COMPLETED');
        assert.equal(doneJson.data.command.result.syncedCount, 1);
        assert.equal(doneJson.data.command.result.settledCount, 1);
        assert.equal(observedFinanceOpts.length, 1);
        assert.equal(observedFinanceOpts[0].limit, 25);
        assert.equal(observedFinanceOpts[0].tabId, 'tab_fin_1');

        const finRow = raw
          .prepare('SELECT actual_income_vnd, finance_revision, source_total_fees_vnd FROM order_financials WHERE shop_id = ? AND order_sn = ?')
          .get(SHOP_ID, 'TT_REMOTE_FIN_01') as any;
        assert.equal(finRow.actual_income_vnd, 136500);
        assert.equal(finRow.finance_revision, 1);
        assert.equal(finRow.source_total_fees_vnd, -13500);
      } finally {
        await launcher.close();
        rmSync(profilesRoot, { recursive: true, force: true });
      }
    } finally {
      raw.close();
    }
  });

  it('Finance Slice TC-2A: readFinanceViaAuthorizedSession supports limit 50 and captures non-zero pendingEstimates while skipping placeholder 0', async () => {
    const requestedUrls: string[] = [];
    const mockRequest = async ({ path: urlPath }: { path: string }) => {
      requestedUrls.push(urlPath);
      if (urlPath.includes('/api/v1/seller/workbench/get_all_sellers')) {
        return {
          status: 200,
          data: {
            code: 0,
            data: {
              sellers_data: {
                [SHOP_ID]: {
                  global_seller: {
                    seller_map: [{ seller_id: SHOP_ID, region: 'VN', is_visible: true, seller_name: 'Shop Huy Van' }],
                  },
                },
              },
            },
          },
        };
      }
      if (urlPath.includes('/api/v1/pay/settlement/settings')) {
        return { status: 200, data: { code: 0, data: { statement_version: { value: 2 } } } };
      }
      if (urlPath.includes('settlement_status=2')) {
        return { status: 200, data: { code: 0, data: { order_records: [], total_record: 0, search_next_has_more: false } } };
      }
      if (urlPath.includes('settlement_status=1')) {
        return {
          status: 200,
          data: {
            code: 0,
            data: {
              order_records: [
                { statement_detail_id: 'det_est_1', reference_id: 'TT_EST_VALID', settlement_status: 1, settlement_amount: '0', earning_amount: '92500', placed_time: 1795900000 },
                { statement_detail_id: 'det_est_zero', reference_id: 'TT_EST_ZERO', settlement_status: 1, settlement_amount: '0', earning_amount: '0', placed_time: 1795900001 },
              ],
            },
          },
        };
      }
      if (urlPath.includes('statement_detail_id=det_est_1')) {
        return {
          status: 200,
          data: {
            code: 0,
            data: {
              order_record: {
                statement_detail_id: 'det_est_1',
                reference_id: 'TT_EST_VALID',
                seller_id: SHOP_ID,
                settlement_status: 1,
                settlement_amount: '0',
                earning_amount: '92500',
                placed_time: 1795900000,
                income_list: [],
                outcome_list: [],
              },
            },
          },
        };
      }
      if (urlPath.includes('statement_detail_id=det_est_zero')) {
        return {
          status: 200,
          data: {
            code: 0,
            data: {
              order_record: {
                statement_detail_id: 'det_est_zero',
                reference_id: 'TT_EST_ZERO',
                seller_id: SHOP_ID,
                settlement_status: 1,
                settlement_amount: '0',
                earning_amount: '0',
                placed_time: 1795900001,
                income_list: [],
                outcome_list: [],
              },
            },
          },
        };
      }
      if (urlPath.includes('/api/fulfillment/order/get')) {
        return { status: 200, data: { code: 0, data: { main_order: [] } } };
      }
      return { status: 404, data: {} };
    };

    const res = await readFinanceViaAuthorizedSession(mockRequest, {
      expectedShopId: SHOP_ID,
      limit: 50,
      includeUnsettled: true,
      includeBuyerOrders: false,
      sleepFn: async () => {},
    });

    assert.ok(requestedUrls.some((u) => u.includes('settlement_status=2') && u.includes('size=50')), 'Settled list query must accept size=50');
    assert.equal(res.settledCount, 0);
    assert.equal(res.unsettledSkippedCount, 2, 'Both pending orders remain skipped for INITIAL_SETTLEMENT');
    assert.equal(res.pendingEstimatesCount, 1, 'Only non-zero pending estimate is captured');
    assert.equal(res.pendingEstimates[0].orderSn, 'TT_EST_VALID');
    assert.equal(res.pendingEstimates[0].estimatedAmountVnd, 92500);
  });

  it('Finance Slice TC-2A: /commands/poll with enableAutoFinance auto-enqueues SYNC_FINANCE once per 15m cooldown and /finance-batch writes SELLER_ESTIMATE', async () => {
    const raw = buildDb();
    try {
      const now = Date.now();
      seedShopAndCatalogRecipes(raw, now);
      raw.exec(`
        INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at)
        VALUES ('ord_tt_pend_tc2a', '${SHOP_ID}', 'TT_PEND_01', 'tiktok', 'IN_TRANSIT', 'DA_GUI_HANG', 150000, 'VND', ${now}, ${now});
      `);
      const d1 = createD1(raw);
      const env = {
        DB: d1,
        OMIHUB_JWT_SECRET: JWT_SECRET,
        OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
        TIKTOK_BRIDGE_SECRET: BRIDGE_SECRET,
        TIKTOK_CATALOG_BRIDGE_SECRET: CATALOG_SECRET,
      };

      // Poll #1 with enableAutoFinance=true + verified attestation -> recovers CONNECTED_VERIFIED & auto-enqueues SYNC_FINANCE (limit=50)
      const att1 = makeSellerAttestation(SHOP_ID, 'Shop Huy Van', now);
      const poll1 = signCollectorHeaders(CATALOG_SECRET, {
        shopId: SHOP_ID,
        hostLabel: 'TEST_PC',
        enableAutoFinance: true,
        sellerCenterEndpointAttestation: att1.attestation,
      });
      const pollRes1 = await app.fetch(
        new Request('https://omihub.test/api/internal/tiktok-bridge/commands/poll', {
          method: 'POST',
          headers: poll1.headers,
          body: poll1.rawBody,
        }),
        env
      );
      assert.equal(pollRes1.status, 200);
      const pollJson1 = (await pollRes1.json()) as any;
      assert.equal(pollJson1.data.sessionStatus.effectiveStatus, 'CONNECTED_VERIFIED');
      assert.ok(pollJson1.data.command, 'First CONNECTED_VERIFIED poll should auto-claim SYNC_FINANCE');
      assert.equal(pollJson1.data.command.type, 'SYNC_FINANCE');
      assert.equal(pollJson1.data.command.status, 'RUNNING');
      assert.equal(pollJson1.data.command.limit, 50);
      assert.equal(pollJson1.data.command.requestedBy, 'system_auto_finance');

      // Ingest pending estimate via /finance-batch
      const batchSigned = signCollectorHeaders(CATALOG_SECRET, {
        shopId: SHOP_ID,
        commandId: pollJson1.data.command.id,
        parsedTransactions: [],
        pendingEstimates: [
          {
            orderSn: 'TT_PEND_01',
            statementDetailId: 'st_tt_est_1',
            settlementStatus: 1,
            estimatedAmountVnd: 118000,
            observedAt: now,
          },
        ],
        buyerObservations: [],
      });
      const batchRes = await app.fetch(
        new Request('https://omihub.test/api/internal/tiktok-bridge/finance-batch', {
          method: 'POST',
          headers: batchSigned.headers,
          body: batchSigned.rawBody,
        }),
        env
      );
      assert.equal(batchRes.status, 200);
      const batchJson = (await batchRes.json()) as any;
      assert.equal(batchJson.data.estimatedSyncedCount, 1);

      const estRow = raw
        .prepare("SELECT amount_vnd, observation_kind, source_ref FROM finance_order_observations WHERE shop_id = ? AND order_sn = ? AND observation_kind = 'SELLER_ESTIMATE'")
        .get(SHOP_ID, 'TT_PEND_01') as any;
      assert.equal(estRow.amount_vnd, 118000);
      assert.equal(estRow.source_ref, 'tiktok_estimate:st_tt_est_1');

      const autoLast = raw.prepare("SELECT value FROM system_auth_settings WHERE key = 'finance_auto_sync_last'").get() as any;
      assert.ok(Number(autoLast?.value) > 0, 'finance_auto_sync_last must update after TikTok /finance-batch');

      // Complete SYNC_FINANCE then poll again immediately -> 15m cooldown skips second enqueue
      const completeSigned = signCollectorHeaders(CATALOG_SECRET, {
        shopId: SHOP_ID,
        commandId: pollJson1.data.command.id,
        status: 'COMPLETED',
        hostLabel: 'TEST_PC',
        result: { syncedCount: 0, estimatedSyncedCount: 1, pendingEstimatesCount: 1 },
      });
      const compRes = await app.fetch(
        new Request('https://omihub.test/api/internal/tiktok-bridge/commands/complete', {
          method: 'POST',
          headers: completeSigned.headers,
          body: completeSigned.rawBody,
        }),
        env
      );
      assert.equal(compRes.status, 200);

      const poll2 = signCollectorHeaders(CATALOG_SECRET, {
        shopId: SHOP_ID,
        hostLabel: 'TEST_PC',
        enableAutoFinance: true,
      });
      const pollRes2 = await app.fetch(
        new Request('https://omihub.test/api/internal/tiktok-bridge/commands/poll', {
          method: 'POST',
          headers: poll2.headers,
          body: poll2.rawBody,
        }),
        env
      );
      assert.equal(pollRes2.status, 200);
      const pollJson2 = (await pollRes2.json()) as any;
      assert.equal(pollJson2.data.command, null, '15-minute auto-finance cooldown must prevent immediate re-enqueue');
    } finally {
      raw.close();
    }
  });

  it('Slice 2: TikTok readFinanceViaAuthorizedSession fetches pending orders even when settledOrders fills maxLimit and /finance-batch records est_breakdown_v1 without setting actual_income_vnd', async () => {
    const SHOP_S2_BD = '7494533412491856699';
    const requestedUrls: string[] = [];
    const settled50 = Array.from({ length: 50 }, (_, idx) => ({
      statement_detail_id: 'det_settled_' + idx,
      reference_id: 'TT_OLD_' + idx,
      settlement_status: 2,
      settlement_amount: '50000',
      earning_amount: '60000',
      placed_time: 1795800000 + idx,
      settlement_time: 1795850000 + idx,
    }));
    const mockReq = async ({ path: urlPath }: { path: string }) => {
      requestedUrls.push(urlPath);
      if (urlPath.includes('/api/v1/seller/workbench/get_all_sellers')) {
        return {
          status: 200,
          data: {
            code: 0,
            data: {
              sellers_data: {
                [SHOP_S2_BD]: { global_seller: { seller_map: [{ seller_id: SHOP_S2_BD, region: 'VN', is_visible: true, seller_name: 'Shop Huy Van' }] } },
              },
            },
          },
        };
      }
      if (urlPath.includes('/api/v1/pay/settlement/settings')) {
        return { status: 200, data: { code: 0, data: { statement_version: { value: 2 } } } };
      }
      if (urlPath.includes('settlement_status=2')) {
        return { status: 200, data: { code: 0, data: { order_records: settled50, total_record: 50, search_next_has_more: false } } };
      }
      if (urlPath.includes('settlement_status=1')) {
        return {
          status: 200,
          data: {
            code: 0,
            data: {
              order_records: [
                { statement_detail_id: 'det_pend_full', reference_id: 'TT_PEND_BREAKDOWN', settlement_status: 1, settlement_amount: '0', earning_amount: '70000', placed_time: 1796100000 },
              ],
            },
          },
        };
      }
      if (urlPath.includes('statement_detail_id=det_pend_full')) {
        return {
          status: 200,
          data: {
            code: 0,
            data: {
              order_record: {
                statement_detail_id: 'det_pend_full',
                reference_id: 'TT_PEND_BREAKDOWN',
                seller_id: SHOP_S2_BD,
                settlement_status: 1,
                settlement_amount: { amount: '0' },
                earning_amount: { amount: '70000' },
                fees: { amount: '-30000' },
                placed_time: 1796100000,
                in_come: { amount: { amount: '100000' }, fee_list: [{ type: 'subtotal_after_discount', amount: { amount: '100000' } }] },
                out_come: {
                  amount: { amount: '-30000' },
                  fee_list: [
                    { type: 'platform_commission', amount: { amount: '-15000' } },
                    { type: 'total_transaction_fee', amount: { amount: '-5000' } },
                    { type: 'affiliate_commission', amount: { amount: '-5000' } },
                    { type: 'vn_fix_infrastructure_fee', amount: { amount: '-3000' } },
                    { type: 'withholding_vat', amount: { amount: '-1300' } },
                    { type: 'withholding_pit', amount: { amount: '-700' } },
                  ],
                },
              },
            },
          },
        };
      }
      if (urlPath.includes('statement_detail_id=det_settled_')) {
        const idx = urlPath.split('det_settled_')[1]?.split('&')[0] || '0';
        return {
          status: 200,
          data: {
            code: 0,
            data: {
              order_record: {
                statement_detail_id: 'det_settled_' + idx,
                reference_id: 'TT_OLD_' + idx,
                seller_id: SHOP_S2_BD,
                settlement_status: 2,
                settlement_amount: { amount: '50000' },
                placed_time: 1795800000,
                settlement_time: 1795850000,
                in_come: { fee_list: [] },
                out_come: { fee_list: [] },
              },
            },
          },
        };
      }
      return { status: 404, data: {} };
    };

    const finRes = await readFinanceViaAuthorizedSession(mockReq, {
      expectedShopId: SHOP_S2_BD,
      limit: 50,
      includeUnsettled: true,
      includeBuyerOrders: false,
      sleepFn: async () => {},
    });
    assert.ok(requestedUrls.some((u) => u.includes('settlement_status=1')), 'Must STILL fetch unsettled orders even when settledOrders reaches maxLimit 50');
    assert.equal(finRes.pendingEstimatesCount, 1);
    assert.equal(finRes.pendingEstimates[0].orderSn, 'TT_PEND_BREAKDOWN');
    assert.equal(finRes.pendingEstimates[0].details?.fixedFee, -18000);
    assert.equal(finRes.pendingEstimates[0].details?.affiliateFee, -5000);
    assert.equal(finRes.pendingEstimates[0].details?.taxWithheld, -2000);

    const raw = buildDb();
    try {
      const now = Date.now();
      seedShopAndCatalogRecipes(raw, now);
      raw.exec(
        "INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, created_at, updated_at) VALUES ('row_tt_s2_bd', '" + SHOP_S2_BD + "', 'tiktok', 'Shop Huy Van', 'ACTIVE', " + now + ", " + now + ");" +
        "INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at) VALUES ('ord_tt_bd_s2', '" + SHOP_S2_BD + "', 'TT_PEND_BREAKDOWN', 'tiktok', 'SHIPPED', 'DA_GUI_HANG', 100000, 'VND', " + now + ", " + now + ");"
      );
      const d1 = createD1(raw);
      const env = { DB: d1, OMIHUB_JWT_SECRET: JWT_SECRET, OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY, TIKTOK_BRIDGE_SECRET: BRIDGE_SECRET, TIKTOK_CATALOG_BRIDGE_SECRET: CATALOG_SECRET };
      const att = makeSellerAttestation(SHOP_S2_BD, 'Shop Huy Van', now);
      const pollSigned = signCollectorHeaders(CATALOG_SECRET, { shopId: SHOP_S2_BD, hostLabel: 'TEST_PC', enableAutoFinance: true, sellerCenterEndpointAttestation: att.attestation });
      const pollJson = (await (await app.fetch(new Request('https://omihub.test/api/internal/tiktok-bridge/commands/poll', { method: 'POST', headers: pollSigned.headers, body: pollSigned.rawBody }), env)).json()) as any;
      const cmdId = pollJson.data.command.id;

      const batchSigned = signCollectorHeaders(CATALOG_SECRET, {
        shopId: SHOP_S2_BD,
        commandId: cmdId,
        parsedTransactions: [],
        pendingEstimates: finRes.pendingEstimates,
        buyerObservations: [],
      });
      const bRes = await app.fetch(new Request('https://omihub.test/api/internal/tiktok-bridge/finance-batch', { method: 'POST', headers: batchSigned.headers, body: batchSigned.rawBody }), env);
      assert.equal(bRes.status, 200);
      const bJson = (await bRes.json()) as any;
      assert.equal(bJson.data.estimatedSyncedCount, 1);

      const proj = raw.prepare("SELECT actual_income_vnd, finance_revision, settlement_status, fixed_fee, payment_fee, service_fee, affiliate_fee, tax_withheld, source_ref FROM order_financials WHERE shop_id = ? AND order_sn = 'TT_PEND_BREAKDOWN'").get(SHOP_S2_BD) as any;
      assert.equal(proj.actual_income_vnd, null);
      assert.equal(proj.finance_revision, 0);
      assert.equal(proj.settlement_status, 'ESTIMATED');
      assert.equal(proj.fixed_fee, -18000);
      assert.equal(proj.payment_fee, -5000);
      assert.equal(proj.service_fee, 0);
      assert.equal(proj.affiliate_fee, -5000);
      assert.equal(proj.tax_withheld, -2000);
      assert.ok(String(proj.source_ref).startsWith('est_breakdown_v1:'));

      const settledSigned = signCollectorHeaders(CATALOG_SECRET, {
        shopId: SHOP_S2_BD,
        commandId: cmdId,
        parsedTransactions: [
          {
            statementDetailId: 'det_pend_full',
            orderSn: 'TT_PEND_BREAKDOWN',
            settlementStatus: 2,
            settlementAmountVnd: 70000,
            occurredAt: now + 5000,
            details: finRes.pendingEstimates[0].details,
            feeTree: [],
          },
        ],
        pendingEstimates: [],
        buyerObservations: [],
      });
      const sRes = await app.fetch(new Request('https://omihub.test/api/internal/tiktok-bridge/finance-batch', { method: 'POST', headers: settledSigned.headers, body: settledSigned.rawBody }), env);
      assert.equal(sRes.status, 200);
      const sJson = (await sRes.json()) as any;
      assert.equal(sJson.data.syncedCount, 1);
      const afterSettle = raw.prepare("SELECT actual_income_vnd, finance_revision, source_fixed_fee_vnd FROM order_financials WHERE shop_id = ? AND order_sn = 'TT_PEND_BREAKDOWN'").get(SHOP_S2_BD) as any;
      assert.equal(afterSettle.actual_income_vnd, 70000);
      assert.equal(afterSettle.finance_revision, 1);
      assert.equal(afterSettle.source_fixed_fee_vnd, -18000);
    } finally {
      raw.close();
    }
  });

  it('Slice 2 ĐH-2: SYNC_ORDERS remote command RBAC, 15m enableAutoOrders cooldown, and /orders-batch attestation + timeline ingest', async () => {
    const raw = buildDb();
    try {
      const now = Date.now();
      seedShopAndCatalogRecipes(raw, now);
      const d1 = createD1(raw);
      const r2 = createR2();
      const env: any = {
        DB: d1,
        BUCKET: r2.bucket,
        OMIHUB_JWT_SECRET: JWT_SECRET,
        OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
        TIKTOK_BRIDGE_SECRET: BRIDGE_SECRET,
        TIKTOK_CATALOG_BRIDGE_SECRET: CATALOG_SECRET,
      };

      const opJwt = await issueStaffJwt('OPERATOR', ['*']);
      const packerJwt = await issueStaffJwt('PACKER', ['*']);

      // 1. PACKER cannot enqueue SYNC_ORDERS (403); OPERATOR can (201)
      const denyRes = await app.fetch(
        new Request('https://omihub.test/api/v1/channels/tiktok/bridge/commands', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${packerJwt}` },
          body: JSON.stringify({ shopId: SHOP_ID, type: 'SYNC_ORDERS' }),
        }),
        env
      );
      assert.equal(denyRes.status, 403);

      const enqueueRes = await app.fetch(
        new Request('https://omihub.test/api/v1/channels/tiktok/bridge/commands', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${opJwt}` },
          body: JSON.stringify({ shopId: SHOP_ID, type: 'SYNC_ORDERS', maxPages: 2, limit: 15, orderSns: ['577112233445566778'] }),
        }),
        env
      );
      assert.equal(enqueueRes.status, 201);
      const enqueueJson = (await enqueueRes.json()) as any;
      assert.equal(enqueueJson.data.command.type, 'SYNC_ORDERS');
      assert.deepEqual(enqueueJson.data.command.orderSns, ['577112233445566778']);

      // Reject >5 orderSns with 400
      const tooManyRes = await app.fetch(
        new Request('https://omihub.test/api/v1/channels/tiktok/bridge/commands', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${opJwt}` },
          body: JSON.stringify({
            shopId: SHOP_ID,
            type: 'SYNC_ORDERS',
            orderSns: ['5771100001', '5771100002', '5771100003', '5771100004', '5771100005', '5771100006'],
          }),
        }),
        env
      );
      assert.equal(tooManyRes.status, 400);

      // Cancel active command before testing auto-enqueue via poll
      raw.prepare("DELETE FROM system_auth_settings WHERE key LIKE 'tiktok_cmd::%'").run();

      // Seed an older unsynced TikTok order AND active backoff for target order to prove /orders-batch uses observed orderSns + forceRefresh
      raw.exec(`
        INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, tracking_number, shipping_carrier, created_at, updated_at)
        VALUES ('ord_tt_old_backlog', '${SHOP_ID}', '577112233445500001', 'tiktok', 'SHIPPED', 'DA_XUAT_KHO', 55000, 'VND', 'JT000001', 'J&T Express', ${now - 86400_000}, ${now - 86400_000}),
               ('ord_tt_backoff_target', '${SHOP_ID}', '577112233445566778', 'tiktok', 'SHIPPED', 'DA_XUAT_KHO', 99000, 'VND', 'JT8899776655', 'J&T Express', ${now - 3600_000}, ${now - 120_000});
        INSERT INTO order_logistics_timelines (
          id, order_id, channel, shop_id, order_sn, tracking_number, shipping_carrier, source_endpoint, sync_status,
          latest_event_time_ms, latest_event_title, latest_event_description, latest_event_location,
          events_json, events_count, is_terminal, last_synced_at, next_retry_after,
          consecutive_errors, last_error, updated_at
        ) VALUES (
          'tl_tt_backoff', 'ord_tt_backoff_target', 'tiktok', '${SHOP_ID}', '577112233445566778', 'JT8899776655', 'J&T Express', '/api/v1/fulfillment/logistic_detail/list', 'STALE',
          0, '', '', '',
          '[]', 0, 0, ${now - 120_000}, ${now + 600_000},
          1, 'Transient', ${now - 120_000}
        );
      `);

      const rawOrders = [
        {
          orderId: '577112233445566778',
          createTimeRaw: String(Math.floor((now - 3600_000) / 1000)),
          updateTimeRaw: String(Math.floor((now - 120_000) / 1000)),
          lineStatuses: [{ orderLineId: 'ol_1', mainOrderStatus: 102, mainSubOrderStatus: 305, skuDisplayStatus: 121 }],
          fulfillmentStatuses: [15000],
          packageStatuses: [15000],
          items: [
            {
              skuId: '1731432131200256807',
              productId: '1729981965804145447',
              sellerSku: 'SKU-SINGLE-A',
              productName: 'San pham don A',
              skuName: 'Mac dinh',
              quantity: 1,
              itemPriceValue: '99000',
              itemTotalValue: '99000',
              currency: 'VND',
            },
          ],
          trackingNumbers: ['JT8899776655'],
          deliveryPackages: [
            { fulfillUnitId: 'fu_1', trackingNumber: 'JT8899776655', shippingCarrier: 'J&T Express', packageSubStatus: 15000 },
          ],
          shippingCarrier: 'J&T Express',
          packageIds: ['fu_1'],
          statusComplete: true,
          warnings: [],
        },
      ];
      const pageObj: any = {
        source: 'TIKTOK_SELLER_CENTER_PRIVATE_ENDPOINT',
        sellerId: SHOP_ID,
        endpoint: TIKTOK_SELLER_ORDER_LIST,
        totalCount: 1,
        pageCount: 1,
        hasMore: false,
        nextCursorToken: null,
        orders: rawOrders,
      };
      const identity = { sellerId: SHOP_ID, region: 'VN', shopName: 'Shop Huy Van', isVisible: true };
      const orderAtt = buildSellerCenterEndpointAttestation({
        identity,
        page: pageObj,
        verifiedAtEpochMs: now,
        nonce: `ord_${randomBytes(12).toString('hex')}`,
      });

      // 2. Poll with enableAutoOrders=true + attestation claims SYNC_ORDERS
      const att0 = makeSellerAttestation(SHOP_ID, 'Shop Huy Van', now);
      const poll1 = signCollectorHeaders(CATALOG_SECRET, {
        shopId: SHOP_ID,
        hostLabel: 'TEST_PC',
        enableAutoOrders: true,
        sellerCenterEndpointAttestation: att0.attestation,
      });
      const pollRes1 = await app.fetch(
        new Request('https://omihub.test/api/internal/tiktok-bridge/commands/poll', {
          method: 'POST',
          headers: poll1.headers,
          body: poll1.rawBody,
        }),
        env
      );
      assert.equal(pollRes1.status, 200);
      const pollJson1 = (await pollRes1.json()) as any;
      assert.equal(pollJson1.data.command.type, 'SYNC_ORDERS');
      const runningCmdId = pollJson1.data.command.id;

      // 3. Reject wrong commandId on /orders-batch (409)
      const wrongBatch = signCollectorHeaders(CATALOG_SECRET, {
        shopId: SHOP_ID,
        commandId: '1700000000000_deadbeef',
        rawPage: pageObj,
        sellerCenterEndpointAttestation: orderAtt,
      });
      const wrongRes = await app.fetch(
        new Request('https://omihub.test/api/internal/tiktok-bridge/orders-batch', {
          method: 'POST',
          headers: wrongBatch.headers,
          body: wrongBatch.rawBody,
        }),
        env
      );
      assert.equal(wrongRes.status, 409);

      // 4. Valid /orders-batch ingests order + logistics timeline
      const okBatch = signCollectorHeaders(CATALOG_SECRET, {
        shopId: SHOP_ID,
        commandId: runningCmdId,
        rawPage: pageObj,
        sellerCenterEndpointAttestation: orderAtt,
        rawSellerCenterLogisticDetails: [
          {
            mainOrderId: '577112233445566778',
            observed: true,
            payload: {
              code: 0,
              data: {
                package_list: [
                  {
                    main_order_id: '577112233445566778',
                    package_id: 'fu_1',
                    tracking_no: 'JT8899776655',
                    logistic_supplier: { supplier_id: 'jt_vn', supplier_name: 'J&T Express' },
                    logistic_detail: {
                      track_list: [
                        {
                          time: Math.floor((now - 30_000) / 1000),
                          title: 'Đã lấy hàng',
                          content: 'Buu cuc HCM da lay hang',
                          track_status: 2,
                        },
                      ],
                    },
                  },
                ],
              },
            },
          },
        ],
      });
      const okRes = await app.fetch(
        new Request('https://omihub.test/api/internal/tiktok-bridge/orders-batch', {
          method: 'POST',
          headers: okBatch.headers,
          body: okBatch.rawBody,
        }),
        env
      );
      assert.equal(okRes.status, 200);
      const okJson = (await okRes.json()) as any;
      assert.equal(okJson.data.syncedOrdersCount, 1);
      assert.equal(okJson.data.timelinesUpdatedCount, 1);

      const savedOrd = raw.prepare("SELECT order_sn, status, tracking_number FROM orders WHERE order_sn = '577112233445566778'").get() as any;
      assert.equal(savedOrd.order_sn, '577112233445566778');
      assert.equal(savedOrd.tracking_number, 'JT8899776655');

      const savedTl = raw.prepare("SELECT sync_status, events_count FROM order_logistics_timelines WHERE order_sn = '577112233445566778'").get() as any;
      assert.equal(savedTl.sync_status, 'OK');
      assert.equal(savedTl.events_count, 1);

      // 4b. Replaying same attestation nonce on /orders-batch MUST return 409 ATTESTATION_NONCE_REPLAYED
      const replayBatch = signCollectorHeaders(CATALOG_SECRET, {
        shopId: SHOP_ID,
        commandId: runningCmdId,
        rawPage: pageObj,
        sellerCenterEndpointAttestation: orderAtt,
      });
      const replayRes = await app.fetch(
        new Request('https://omihub.test/api/internal/tiktok-bridge/orders-batch', {
          method: 'POST',
          headers: replayBatch.headers,
          body: replayBatch.rawBody,
        }),
        env
      );
      assert.equal(replayRes.status, 409);
      const replayJson = (await replayRes.json()) as any;
      assert.equal(replayJson.error.code, 'ATTESTATION_NONCE_REPLAYED');

      // 5. Complete command with fresh attestation nonce and verify 15m enableAutoOrders cooldown
      const completeAtt = buildSellerCenterEndpointAttestation({
        identity,
        page: pageObj,
        verifiedAtEpochMs: Date.now(),
        nonce: `cmp_${randomBytes(12).toString('hex')}`,
      });
      const compSigned = signCollectorHeaders(CATALOG_SECRET, {
        shopId: SHOP_ID,
        commandId: runningCmdId,
        status: 'COMPLETED',
        hostLabel: 'TEST_PC',
        sellerCenterEndpointAttestation: completeAtt,
        result: { syncedOrdersCount: 1, timelinesUpdatedCount: 1 },
      });
      const compRes = await app.fetch(
        new Request('https://omihub.test/api/internal/tiktok-bridge/commands/complete', {
          method: 'POST',
          headers: compSigned.headers,
          body: compSigned.rawBody,
        }),
        env
      );
      assert.equal(compRes.status, 200);

      const poll2 = signCollectorHeaders(CATALOG_SECRET, {
        shopId: SHOP_ID,
        hostLabel: 'TEST_PC',
        enableAutoOrders: true,
      });
      const pollRes2 = await app.fetch(
        new Request('https://omihub.test/api/internal/tiktok-bridge/commands/poll', {
          method: 'POST',
          headers: poll2.headers,
          body: poll2.rawBody,
        }),
        env
      );
      assert.equal(pollRes2.status, 200);
      const pollJson2 = (await pollRes2.json()) as any;
      assert.equal(pollJson2.data.command, null, '15-minute enableAutoOrders cooldown must prevent immediate re-enqueue');

      // 6. Exercise real createTikTokLocalLauncher SYNC_ORDERS handler: cmd.orderSns priority, distinct completeAttestation nonce, and REAUTH_REQUIRED propagation
      const observedLauncherDetailCalls: string[][] = [];
      const observedBatchAttNonces: string[] = [];
      const observedCompleteAttNonces: string[] = [];
      let logisticErrorToThrow: { code: string; message: string } | null = null;
      let customOrdersOverride: any[] | null = null;
      let observedMaxPages = 0;
      let observedMaxOrders = 0;
      const observedBatchSizes: number[] = [];
      const syncProfilesRoot = mkdtempSync(path.join(os.tmpdir(), 'shv-dh2-orders-'));
      const launcherFetcher = async (url: string, init: any) => {
        const parsed = new URL(String(url));
        if (parsed.pathname === '/api/internal/tiktok-bridge/orders-batch' && typeof init?.body === 'string') {
          const parsedBody = JSON.parse(init.body);
          observedBatchSizes.push(Array.isArray(parsedBody?.rawPage?.orders) ? parsedBody.rawPage.orders.length : 0);
          if (parsedBody?.sellerCenterEndpointAttestation?.nonce) {
            observedBatchAttNonces.push(parsedBody.sellerCenterEndpointAttestation.nonce);
          }
        }
        if (parsed.pathname === '/api/internal/tiktok-bridge/commands/complete' && typeof init?.body === 'string') {
          const parsedBody = JSON.parse(init.body);
          if (parsedBody?.sellerCenterEndpointAttestation?.nonce) {
            observedCompleteAttNonces.push(parsedBody.sellerCenterEndpointAttestation.nonce);
          }
        }
        return app.fetch(
          new Request(`https://omihub.test${parsed.pathname}${parsed.search}`, {
            method: init?.method || 'POST',
            headers: init?.headers,
            body: init?.body,
          }),
          env
        );
      };
      const syncLauncher = createTikTokLocalLauncher({
        port: 0,
        profilesRoot: syncProfilesRoot,
        noDefaultDpapi: true,
        catalogCollectorKey: CATALOG_SECRET,
        hostLabel: 'TEST_PC_ORDERS',
        apiBaseUrl: 'https://omihub.test',
        enableRemotePoller: true,
        pollIntervalMs: 600_000,
        commandCompleteRetryDelayMs: 0,
        chromeController: {
          ensureShopChromeTab: async () => ({ targetId: 'tab_orders_1', cdpUrl: 'http://127.0.0.1:19521', launched: false, tabCount: 1 }),
          focusShopTab: async () => {},
        },
        buildAttestation: async ({ shopId }: any) => {
          const a = makeSellerAttestation(shopId, 'Shop Huy Van');
          return { verified: true, sellerId: shopId, maskedAccountIdentity: a.maskedAccountIdentity, attestation: a.attestation };
        },
        readOrdersBounded: async ({ expectedShopId, maxPages, maxOrders }: any) => {
          observedMaxPages = maxPages;
          observedMaxOrders = maxOrders;
          if (customOrdersOverride) {
            return {
              identity: { sellerId: expectedShopId, region: 'VN', shopName: 'Shop Huy Van', isVisible: true },
              sellerReportedTotalCount: customOrdersOverride.length,
              hasMore: false,
              orders: customOrdersOverride,
            };
          }
          return {
            identity: { sellerId: expectedShopId, region: 'VN', shopName: 'Shop Huy Van', isVisible: true },
            sellerReportedTotalCount: 2,
            hasMore: false,
            orders: [
              {
                ...rawOrders[0],
                orderId: '577112233445599001',
                trackingNumbers: ['JT990001'],
                deliveryPackages: [{ fulfillUnitId: 'fu_a', trackingNumber: 'JT990001', shippingCarrier: 'J&T Express', packageSubStatus: 15000 }],
                packageIds: ['fu_a'],
              },
              {
                ...rawOrders[0],
                orderId: '577112233445599002',
                trackingNumbers: ['JT990002'],
                deliveryPackages: [{ fulfillUnitId: 'fu_b', trackingNumber: 'JT990002', shippingCarrier: 'J&T Express', packageSubStatus: 15000 }],
                packageIds: ['fu_b'],
              },
            ],
          };
        },
        readLogisticDetailsBounded: async ({ orderIds }: any) => {
          observedLauncherDetailCalls.push([...orderIds]);
          if (logisticErrorToThrow) {
            const e: any = new Error(logisticErrorToThrow.message);
            e.code = logisticErrorToThrow.code;
            throw e;
          }
          return {
            details: [
              {
                mainOrderId: '577112233445599002',
                observed: true,
                payload: {
                  code: 0,
                  data: {
                    package_list: [
                      {
                        main_order_id: '577112233445599002',
                        package_id: 'fu_b',
                        tracking_no: 'JT990002',
                        logistic_supplier: { supplier_id: 'jt_vn', supplier_name: 'J&T Express' },
                        logistic_detail: {
                          track_list: [{ time: Math.floor((Date.now() - 20_000) / 1000), title: 'Đang giao', content: 'Đang giao bưu cục B', track_status: 2 }],
                        },
                      },
                    ],
                  },
                },
              },
            ],
          };
        },
        catalogFetcher: launcherFetcher,
        ordersFetcher: launcherFetcher,
      });
      syncLauncher.registry.ensureEntry(SHOP_ID, 'Shop Huy Van');
      await syncLauncher.listen();
      try {
        const enqTargeted = (await (
          await app.fetch(
            new Request('https://omihub.test/api/v1/channels/tiktok/bridge/commands', {
              method: 'POST',
              headers: { Authorization: `Bearer ${opJwt}`, 'Content-Type': 'application/json' },
              body: JSON.stringify({ shopId: SHOP_ID, type: 'SYNC_ORDERS', orderSns: ['577112233445599002'], maxPages: 1, limit: 10 }),
            }),
            env
          )
        ).json()) as any;
        const tickRes = await syncLauncher.runRemotePollerTick();
        assert.equal(tickRes.processed, 1);
        const doneTargeted = (await (
          await app.fetch(
            new Request(`https://omihub.test/api/v1/channels/tiktok/bridge/commands/${enqTargeted.data.command.id}?shopId=${SHOP_ID}`, {
              headers: { Authorization: `Bearer ${opJwt}` },
            }),
            env
          )
        ).json()) as any;
        assert.equal(doneTargeted.data.command.status, 'COMPLETED');
        assert.equal(observedLauncherDetailCalls[0][0], '577112233445599002', 'Requested cmd.orderSns must be queried FIRST');
        assert.equal(observedBatchAttNonces.length, 1);
        assert.equal(observedCompleteAttNonces.length, 1);
        assert.notEqual(observedBatchAttNonces[0], observedCompleteAttNonces[0], '/commands/complete must use a distinct nonce from /orders-batch');

        // T2: Full 5-page / 100-limit chunked SYNC_ORDERS + 101:1:111 READY_TO_SHIP ingestion
        customOrdersOverride = Array.from({ length: 65 }, (_, idx) => ({
          ...rawOrders[0],
          orderId: `57711223344660${String(idx + 1).padStart(4, '0')}`,
          shipByTimeRaw: '1796489999',
          lineStatuses: [{ orderLineId: `L_${idx}`, mainOrderStatus: 101, mainSubOrderStatus: 1, skuDisplayStatus: 111 }],
          trackingNumbers: [],
          deliveryPackages: [{ fulfillUnitId: `fu_rts_${idx}`, trackingNumber: null, shippingCarrier: 'J&T Express', packageSubStatus: 11000 }],
          packageIds: [],
        }));
        const enqBulk101 = (await (
          await app.fetch(
            new Request('https://omihub.test/api/v1/channels/tiktok/bridge/commands', {
              method: 'POST',
              headers: { Authorization: `Bearer ${opJwt}`, 'Content-Type': 'application/json' },
              body: JSON.stringify({ shopId: SHOP_ID, type: 'SYNC_ORDERS', maxPages: 5, limit: 100 }),
            }),
            env
          )
        ).json()) as any;
        assert.equal(enqBulk101.success, true);
        observedBatchSizes.length = 0;
        observedBatchAttNonces.length = 0;
        const tickBulk = await syncLauncher.runRemotePollerTick();
        assert.equal(tickBulk.processed, 1);
        assert.equal(observedMaxPages, 5);
        assert.equal(observedMaxOrders, 100);
        assert.deepEqual(observedBatchSizes, [50, 15], 'Orders >50 must chunk cleanly into <=50 attested batches');
        assert.equal(new Set(observedBatchAttNonces).size, 2, 'Each chunked batch must sign a fresh attestation nonce');
        const rtsRowCount = raw.prepare(`SELECT COUNT(*) AS c FROM orders WHERE shop_id = ? AND status = 'READY_TO_SHIP' AND ship_by_date = 1796489999000`).get(SHOP_ID) as any;
        assert.equal(Number(rtsRowCount?.c ?? 0), 65);
        customOrdersOverride = null;

        // Verify SELLER_IDENTITY_MISMATCH and LOGIN_REDIRECT propagate -> REAUTH_REQUIRED (never swallowed as COMPLETED/FAILED)
        for (const errCase of [
          { code: 'SELLER_IDENTITY_MISMATCH', message: 'Seller shop mismatch' },
          { code: 'LOGIN_REDIRECT', message: 'Redirected to Seller Center login' },
        ]) {
          logisticErrorToThrow = errCase;
          const enqReauth = (await (
            await app.fetch(
              new Request('https://omihub.test/api/v1/channels/tiktok/bridge/commands', {
                method: 'POST',
                headers: { Authorization: `Bearer ${opJwt}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({ shopId: SHOP_ID, type: 'SYNC_ORDERS', orderSns: ['577112233445599002'], maxPages: 1, limit: 10 }),
              }),
              env
            )
          ).json()) as any;
          await syncLauncher.runRemotePollerTick();
          const doneReauth = (await (
            await app.fetch(
              new Request(`https://omihub.test/api/v1/channels/tiktok/bridge/commands/${enqReauth.data.command.id}?shopId=${SHOP_ID}`, {
                headers: { Authorization: `Bearer ${opJwt}` },
              }),
              env
            )
          ).json()) as any;
          assert.equal(doneReauth.data.command.status, 'REAUTH_REQUIRED', `${errCase.code} must transition command to REAUTH_REQUIRED`);
          assert.equal(doneReauth.data.command.errorCode, errCase.code);
        }
      } finally {
        await syncLauncher.close();
        rmSync(syncProfilesRoot, { recursive: true, force: true });
      }
    } finally {
      raw.close();
    }
  });

  it('Slice 1 ĐH-3A: SYNC_STALE & PAUSED_PC_OFFLINE auto-recover via /commands/poll while REAUTH/EXPIRED/DISCONNECTED stay blocked, and launcher focuses tab on REAUTH', async () => {
    const raw = buildDb();
    try {
      const now = Date.now();
      const d1 = createD1(raw);
      const r2 = createR2();
      const env: any = {
        DB: d1,
        BUCKET: r2.bucket,
        OMIHUB_JWT_SECRET: JWT_SECRET,
        OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
        TIKTOK_BRIDGE_SECRET: BRIDGE_SECRET,
        TIKTOK_CATALOG_BRIDGE_SECRET: CATALOG_SECRET,
      };

      const staleOrdersShop = '749453399900112201';
      const staleFinShop = '749453399900112202';
      const offlineShop = '749453399900112203';
      const blockedShops = [
        { shopId: '749453399900112204', status: 'REAUTH_REQUIRED' },
        { shopId: '749453399900112205', status: 'SESSION_EXPIRED' },
        { shopId: '749453399900112206', status: 'DISCONNECTED' },
        { shopId: '749453399900112207', status: 'NOT_CONNECTED' },
        { shopId: '749453399900112208', status: 'MANUAL_LOGIN_REPORTED_UNVERIFIED' },
        { shopId: '749453399900112209', status: 'COLLECTOR_HEARTBEAT_ONLY' },
        { shopId: '749453399900112210', status: 'SYNC_ERROR' },
      ];

      for (const sid of [staleOrdersShop, staleFinShop, offlineShop, ...blockedShops.map((b) => b.shopId)]) {
        raw.prepare(
          `INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, created_at, updated_at)
           VALUES (?, ?, 'tiktok', ?, 'ACTIVE', ?, ?)`
        ).run(`row_${sid}`, sid, `Shop ${sid}`, now, now);
      }

      // 1. SYNC_STALE (storedStatus = CONNECTED_VERIFIED, last_success_at > 24h ago)
      raw.prepare(
        `INSERT INTO tiktok_bridge_sessions (shop_id, status, source_mode, masked_account_identity, profile_key, host_label, last_heartbeat_at, last_success_at, last_sync_orders_count, updated_at)
         VALUES (?, 'CONNECTED_VERIFIED', 'TIKTOK_SELLER_CENTER_PRIVATE_ENDPOINT', 'Shop Stale Ord', 'pk_stale_ord', 'OWNER_PC', ?, ?, 10, ?)`
      ).run(staleOrdersShop, now - 10_000, now - 90_000_000, now);

      raw.prepare(
        `INSERT INTO tiktok_bridge_sessions (shop_id, status, source_mode, masked_account_identity, profile_key, host_label, last_heartbeat_at, last_success_at, last_sync_orders_count, updated_at)
         VALUES (?, 'CONNECTED_VERIFIED', 'TIKTOK_SELLER_CENTER_PRIVATE_ENDPOINT', 'Shop Stale Fin', 'pk_stale_fin', 'OWNER_PC', ?, ?, 10, ?)`
      ).run(staleFinShop, now - 10_000, now - 90_000_000, now);

      // 2. PAUSED_PC_OFFLINE (storedStatus = CONNECTED_VERIFIED, last_heartbeat_at > 24h ago)
      raw.prepare(
        `INSERT INTO tiktok_bridge_sessions (shop_id, status, source_mode, masked_account_identity, profile_key, host_label, last_heartbeat_at, last_success_at, last_sync_orders_count, updated_at)
         VALUES (?, 'CONNECTED_VERIFIED', 'TIKTOK_SELLER_CENTER_PRIVATE_ENDPOINT', 'Shop Offline', 'pk_offline', 'OWNER_PC', ?, ?, 5, ?)`
      ).run(offlineShop, now - 90_000_000, now - 90_000_000, now);

      // 3. Blocked statuses (must NEVER auto-enqueue)
      for (const b of blockedShops) {
        raw.prepare(
          `INSERT INTO tiktok_bridge_sessions (shop_id, status, source_mode, masked_account_identity, profile_key, host_label, last_heartbeat_at, last_success_at, last_sync_orders_count, updated_at)
           VALUES (?, ?, 'TIKTOK_SELLER_CENTER_PRIVATE_ENDPOINT', 'Shop Blocked', ?, 'OWNER_PC', ?, ?, 0, ?)`
        ).run(b.shopId, b.status, `pk_${b.shopId}`, now - 10_000, now - 90_000_000, now);
      }

      const pollStaleOrders = signCollectorHeaders(CATALOG_SECRET, {
        shopId: staleOrdersShop,
        hostLabel: 'TEST_PC',
        enableAutoOrders: true,
      });
      const resStaleOrd = (await (
        await app.fetch(
          new Request('https://omihub.test/api/internal/tiktok-bridge/commands/poll', {
            method: 'POST',
            headers: pollStaleOrders.headers,
            body: pollStaleOrders.rawBody,
          }),
          env
        )
      ).json()) as any;
      assert.equal(resStaleOrd.data.sessionStatus.effectiveStatus, 'SYNC_STALE');
      assert.equal(resStaleOrd.data.command?.type, 'SYNC_ORDERS', 'SYNC_STALE must still auto-enqueue SYNC_ORDERS to self-heal');
      assert.equal(resStaleOrd.data.command?.limit, 30, 'Auto SYNC_ORDERS limit should be 30');

      const pollStaleFin = signCollectorHeaders(CATALOG_SECRET, {
        shopId: staleFinShop,
        hostLabel: 'TEST_PC',
        enableAutoFinance: true,
      });
      const resStaleFin = (await (
        await app.fetch(
          new Request('https://omihub.test/api/internal/tiktok-bridge/commands/poll', {
            method: 'POST',
            headers: pollStaleFin.headers,
            body: pollStaleFin.rawBody,
          }),
          env
        )
      ).json()) as any;
      assert.equal(resStaleFin.data.command?.type, 'SYNC_FINANCE', 'SYNC_STALE must allow auto-enqueue SYNC_FINANCE');

      const pollOffline = signCollectorHeaders(CATALOG_SECRET, {
        shopId: offlineShop,
        hostLabel: 'TEST_PC',
        enableAutoOrders: true,
      });
      const resOffline = (await (
        await app.fetch(
          new Request('https://omihub.test/api/internal/tiktok-bridge/commands/poll', {
            method: 'POST',
            headers: pollOffline.headers,
            body: pollOffline.rawBody,
          }),
          env
        )
      ).json()) as any;
      assert.equal(resOffline.data.sessionStatus.effectiveStatus, 'PAUSED_PC_OFFLINE');
      assert.equal(resOffline.data.command?.type, 'SYNC_ORDERS', 'PAUSED_PC_OFFLINE with storedStatus=CONNECTED_VERIFIED must recover on poll');

      for (const b of blockedShops) {
        const pollBlocked = signCollectorHeaders(CATALOG_SECRET, {
          shopId: b.shopId,
          hostLabel: 'TEST_PC',
          enableAutoOrders: true,
          enableAutoFinance: true,
        });
        const resBlocked = (await (
          await app.fetch(
            new Request('https://omihub.test/api/internal/tiktok-bridge/commands/poll', {
              method: 'POST',
              headers: pollBlocked.headers,
              body: pollBlocked.rawBody,
            }),
            env
          )
        ).json()) as any;
        assert.equal(resBlocked.data.command, null, `${b.status} must NOT auto-enqueue commands`);
      }

      // 4. Launcher focusShopTab on CAPTCHA_REQUIRED during readOrdersBounded
      raw.prepare("DELETE FROM system_auth_settings WHERE key LIKE 'tiktok_cmd::%'").run();
      let focusCalls = 0;
      const syncProfilesRoot = mkdtempSync(path.join(os.tmpdir(), 'shv-dh3a-focus-'));
      const launcherFetcher = async (url: string, init: any) => {
        const parsed = new URL(String(url));
        return app.fetch(
          new Request(`https://omihub.test${parsed.pathname}${parsed.search}`, {
            method: init?.method || 'POST',
            headers: init?.headers,
            body: init?.body,
          }),
          env
        );
      };
      const focusLauncher = createTikTokLocalLauncher({
        port: 0,
        profilesRoot: syncProfilesRoot,
        noDefaultDpapi: true,
        catalogCollectorKey: CATALOG_SECRET,
        hostLabel: 'TEST_PC',
        apiBaseUrl: 'https://omihub.test',
        enableRemotePoller: true,
        pollIntervalMs: 600_000,
        commandCompleteRetryDelayMs: 0,
        chromeController: {
          ensureShopChromeTab: async () => ({ targetId: 'tab_focus_1', cdpUrl: 'http://127.0.0.1:19521', launched: false, tabCount: 1 }),
          focusShopTab: async () => { focusCalls++; },
        },
        buildAttestation: async ({ shopId }: any) => {
          const a = makeSellerAttestation(shopId, 'Shop Stale Fin');
          return { verified: true, sellerId: shopId, maskedAccountIdentity: a.maskedAccountIdentity, attestation: a.attestation };
        },
        readOrdersBounded: async () => {
          const err: any = new Error('CAPTCHA_REQUIRED: Seller Center captcha visible');
          err.code = 'CAPTCHA_REQUIRED';
          throw err;
        },
        catalogFetcher: launcherFetcher,
        ordersFetcher: launcherFetcher,
      });
      focusLauncher.registry.ensureEntry(staleFinShop, 'Shop Stale Fin');
      await focusLauncher.listen();
      try {
        const opJwt = await issueStaffJwt('OPERATOR', ['*']);
        const enqRes = (await (
          await app.fetch(
            new Request('https://omihub.test/api/v1/channels/tiktok/bridge/commands', {
              method: 'POST',
              headers: { Authorization: `Bearer ${opJwt}`, 'Content-Type': 'application/json' },
              body: JSON.stringify({ shopId: staleFinShop, type: 'SYNC_ORDERS', maxPages: 1, limit: 10 }),
            }),
            env
          )
        ).json()) as any;
        await focusLauncher.runRemotePollerTick();
        assert.equal(focusCalls, 1, 'focusShopTab must be invoked when SYNC_ORDERS hits CAPTCHA_REQUIRED');
        const cmdAfter = (await (
          await app.fetch(
            new Request(`https://omihub.test/api/v1/channels/tiktok/bridge/commands/${enqRes.data.command.id}?shopId=${staleFinShop}`, {
              headers: { Authorization: `Bearer ${opJwt}` },
            }),
            env
          )
        ).json()) as any;
        assert.equal(cmdAfter.data.command.status, 'REAUTH_REQUIRED');
      } finally {
        await focusLauncher.close();
        rmSync(syncProfilesRoot, { recursive: true, force: true });
      }
    } finally {
      raw.close();
    }
  });

  it('TikTok Slice 2 (DH-3B): createIsolatedWorldSameOriginRequester waits past about:blank cold-start while still failing fast on foreign origins and login redirects', async () => {
    // 1. Cold-start about:blank -> chrome:// -> https://seller-vn.tiktok.com/order recovers cleanly
    let pollIdx = 0;
    const urls = ['about:blank', 'chrome://newtab', 'https://seller-vn.tiktok.com/order'];
    const calls1: string[] = [];
    const req = await createIsolatedWorldSameOriginRequester(
      {
        async send(method: string) {
          calls1.push(method);
          if (method === 'Page.getFrameTree') {
            const url = urls[Math.min(pollIdx++, urls.length - 1)];
            return { frameTree: { frame: { id: 'frame_1', url } } };
          }
          if (method === 'Page.createIsolatedWorld') {
            return { executionContextId: 42 };
          }
          if (method === 'Runtime.evaluate') {
            return { result: { value: { status: 200, ok: true, json: { code: 0 } } } };
          }
          throw new Error(`Unexpected CDP method: ${method}`);
        },
      },
      1500,
      'omihub-test-world'
    );
    const okRes = await req({ path: '/api/v1/orders' });
    assert.equal(okRes.status, 200);
    assert.equal(calls1.filter((m) => m === 'Page.getFrameTree').length, 3);

    // 2. Persistent about:blank past deadline throws CATALOG_SESSION_ORIGIN_MISMATCH
    await assert.rejects(
      () =>
        createIsolatedWorldSameOriginRequester(
          {
            async send(method: string) {
              if (method === 'Page.getFrameTree') {
                return { frameTree: { frame: { id: 'frame_blank', url: 'about:blank' } } };
              }
              throw new Error(`Unexpected method: ${method}`);
            },
          },
          120
        ),
      /CATALOG_SESSION_ORIGIN_MISMATCH/
    );

    // 3. Immediate foreign origin rejects in a single Page.getFrameTree call without polling wait
    let foreignPolls = 0;
    await assert.rejects(
      () =>
        createIsolatedWorldSameOriginRequester(
          {
            async send(method: string) {
              if (method === 'Page.getFrameTree') {
                foreignPolls++;
                return { frameTree: { frame: { id: 'frame_evil', url: 'https://evil.example/order' } } };
              }
              throw new Error(`Unexpected method: ${method}`);
            },
          },
          5000
        ),
      /CATALOG_SESSION_ORIGIN_MISMATCH/
    );
    assert.equal(foreignPolls, 1, 'Foreign non-blank origin must reject immediately on first check');

    // 4. Seller login redirect throws CATALOG_SESSION_REAUTH_REQUIRED
    await assert.rejects(
      () =>
        createIsolatedWorldSameOriginRequester(
          {
            async send(method: string) {
              if (method === 'Page.getFrameTree') {
                return { frameTree: { frame: { id: 'frame_login', url: 'https://seller-vn.tiktok.com/passport/login' } } };
              }
              throw new Error(`Unexpected method: ${method}`);
            },
          },
          1500
        ),
      /CATALOG_SESSION_REAUTH_REQUIRED/
    );
  });
});
