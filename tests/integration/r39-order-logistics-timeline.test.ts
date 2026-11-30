import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { app } from '../../services/app/src/index.ts';
import { StaffAuthService } from '../../services/app/src/modules/auth/staff-auth.service.ts';
import { buildSellerCenterEndpointAttestation } from '../../services/app/src/modules/channels/tiktok/tiktok-seller-private-readmodel.ts';
import { OrderLogisticsTimelineService } from '../../services/app/src/modules/orders/order-logistics-timeline.service.ts';
import { invalidateOrderLogisticsTimelinesSchemaCache } from '../../services/app/src/modules/orders/order-logistics-timeline.util.ts';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';
import { encryptSecret } from '../../services/app/src/core/crypto-vault.ts';

const MIGRATIONS_DIR = path.resolve(import.meta.dirname, '../../services/app/migrations');
const JWT_SECRET = 'r39-tl-int-jwt-secret-min-32-ch!';
const MASTER_KEY = 'r39-tl-int-master-key-min-32-ch!';
const SHOPEE_SHOP = '178449745';
const LAZADA_SHOP = '200166591213';
const TIKTOK_SHOP = '7494533412491856679';

function buildSqlite(with0012 = true): DatabaseSync {
  const sqlite = new DatabaseSync(':memory:');
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .filter((f) => with0012 || f !== '0012_order_logistics_timelines.sql')
    .sort();
  for (const f of files) {
    sqlite.exec(readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8'));
  }
  return sqlite;
}

function createEnv(sqlite: DatabaseSync, overrides: Record<string, unknown> = {}) {
  const r2 = createR2();
  return {
    DB: createD1(sqlite),
    BUCKET: r2.bucket,
    EVIDENCE_BUCKET: r2.bucket,
    ENVIRONMENT: 'production' as const,
    OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
    OMIHUB_JWT_SECRET: JWT_SECRET,
    OMIHUB_ENFORCE_AUTH: 'true',
    OMIHUB_DEFAULT_ORDERS_SCOPE: 'all',
    ...overrides,
  };
}

async function issueToken(role: 'ADMIN' | 'OPERATOR' = 'ADMIN', allowedShopIds: string[] = ['*']) {
  const auth = new StaffAuthService(JWT_SECRET);
  return auth.issueJwt({
    id: `staff_${role.toLowerCase()}_tl`,
    email: `${role.toLowerCase()}@shophuyvan.test`,
    fullName: `Staff ${role}`,
    role,
    allowedShopIds,
    status: 'ACTIVE',
    createdAt: Date.now(),
  });
}

describe('R39 Order Logistics Timeline Integration Suite', () => {
  it('TC-R39-TL-I01: Pre-0012 D1 reads degrade gracefully with 200 while writes fail closed 503 MIGRATION_0012_REQUIRED', async () => {
    invalidateOrderLogisticsTimelinesSchemaCache();
    const sqlite = buildSqlite(false);
    invalidateOrderLogisticsTimelinesSchemaCache();
    const now = Date.now();
    sqlite.exec(`
      INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, created_at, updated_at)
      VALUES ('s_tt', 'tiktok', '${TIKTOK_SHOP}', 'TT Pre0012', 'ACTIVE', ${now}, ${now}),
             ('s_sp_pre', 'shopee', '${SHOPEE_SHOP}', 'SP Pre0012', 'ACTIVE', ${now}, ${now});
      INSERT INTO orders (
        id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency,
        tracking_number, shipping_carrier, created_at, updated_at
      ) VALUES (
        'ord_pre_1', '${TIKTOK_SHOP}', 'TT-PRE-0012', 'tiktok', 'SHIPPED', 'CHO_GIAO_HANG',
        125000, 'VND', '860499112233', 'J&T Express', ${now}, ${now}
      ), (
        'ord_pre_2', '${SHOPEE_SHOP}', 'SP-PRE-0012', 'shopee', 'SHIPPED', 'DA_XUAT_KHO',
        155000, 'VND', 'SPXPRE0012', 'SPX Express', ${now}, ${now}
      );
    `);
    const encPartnerKey = await encryptSecret('partner-key-32-chars-minimum-sec', MASTER_KEY);
    const encAccessTok = await encryptSecret('access-tok-32-chars-minimum-sec', MASTER_KEY);
    sqlite.prepare(
      "UPDATE shops SET partner_id = '2032909', partner_key = ?, access_token = ?, refresh_token = ?, token_expire_at = ? WHERE shop_id = ?"
    ).run(encPartnerKey, encAccessTok, encAccessTok, now + 3600_000, SHOPEE_SHOP);

    const env = createEnv(sqlite);
    const adminToken = await issueToken('ADMIN', ['*']);

    const listRes = await app.fetch(
      new Request(`https://omihub.api/api/v1/orders?shop_id=${TIKTOK_SHOP}`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      }),
      env as any
    );
    assert.equal(listRes.status, 200);
    const listJson = (await listRes.json()) as any;
    assert.equal(listJson.data.length, 1);

    const detailRes = await app.fetch(
      new Request(`https://omihub.api/api/v1/orders/TT-PRE-0012/logistics-timeline?shop_id=${TIKTOK_SHOP}`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      }),
      env as any
    );
    assert.equal(detailRes.status, 200);
    const detailJson = (await detailRes.json()) as any;
    assert.equal(detailJson.data.schemaMigrationPending, true);
    assert.equal(detailJson.data.timeline.syncStatus, 'SCHEMA_PENDING');

    const ttWriteBlockedRes = await app.fetch(
      new Request('https://omihub.api/api/v1/orders/reconcile-logistics-timeline', {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ shopId: TIKTOK_SHOP, channel: 'tiktok', dryRun: false, orderSns: ['TT-PRE-0012'] }),
      }),
      env as any
    );
    assert.equal(ttWriteBlockedRes.status, 403);
    const ttBlockedJson = (await ttWriteBlockedRes.json()) as any;
    assert.equal(ttBlockedJson.error.code, 'TIKTOK_COLLECTOR_BRIDGE_REQUIRED');

    const writeRes = await app.fetch(
      new Request('https://omihub.api/api/v1/orders/reconcile-logistics-timeline', {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ shopId: SHOPEE_SHOP, channel: 'shopee', dryRun: false, orderSns: ['SP-PRE-0012'] }),
      }),
      env as any
    );
    assert.equal(writeRes.status, 503);
    const writeJson = (await writeRes.json()) as any;
    assert.equal(writeJson.error.code, 'MIGRATION_0012_REQUIRED');
    sqlite.close();
  });

  it('TC-R39-TL-I02: 3-channel sync, batch read (<=1 timeline query, 0 N+1), detail API, cross-shop 403, and TikTok attestation guard', async () => {
    invalidateOrderLogisticsTimelinesSchemaCache();
    const sqlite = buildSqlite(true);
    const now = Date.now();
    const svc = new OrderLogisticsTimelineService();

    const encPartnerKey = await encryptSecret('partner-key-32-chars-minimum-sec', MASTER_KEY);
    const encAccessTok = await encryptSecret('access-tok-32-chars-minimum-sec', MASTER_KEY);
    sqlite.exec(`
      INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, partner_id, partner_key, access_token, token_expire_at, created_at, updated_at)
      VALUES
        ('s_sp', 'shopee', '${SHOPEE_SHOP}', 'Shopee Huy Van', 'ACTIVE', '2032909', '${encPartnerKey}', '${encAccessTok}', ${now + 3600_000}, ${now}, ${now}),
        ('s_lz', 'lazada', '${LAZADA_SHOP}', 'Lazada Huy Van', 'ACTIVE', '135731', '${encPartnerKey}', '${encAccessTok}', ${now + 3600_000}, ${now}, ${now}),
        ('s_tt', 'tiktok', '${TIKTOK_SHOP}', 'TikTok Huy Van', 'ACTIVE', NULL, NULL, NULL, NULL, ${now}, ${now});
      INSERT INTO inventory (id, sku, product_name, stock_quantity, reserved_quantity, updated_at)
      VALUES ('inv_1', 'SKU-INV-1', 'Sample SKU', 40, 2, ${now});
      INSERT INTO orders (
        id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency,
        tracking_number, package_number, shipping_carrier, created_at, updated_at
      ) VALUES
        ('ord_sp_1', '${SHOPEE_SHOP}', '261124SHP100', 'shopee', 'SHIPPED', 'CHO_GIAO_HANG', 220000, 'VND', 'SPXVN06601001', 'OFG24901001', 'SPX Express', ${now}, ${now}),
        ('ord_lz_1', '${LAZADA_SHOP}', '99887766100', 'lazada', 'SHIPPED', 'CHO_GIAO_HANG', 180000, 'VND', 'LEXVN001001', 'LZD_PKG_100', 'LEX VN', ${now}, ${now}),
        ('ord_tt_1', '${TIKTOK_SHOP}', '581224100', 'tiktok', 'SHIPPED', 'CHO_GIAO_HANG', 199000, 'VND', '860499880100', '115300100', 'J&T Express', ${now}, ${now});
    `);

    const db = createD1(sqlite);
    const spConnector = {
      async getTrackingInfo(_auth: any, orderSn: string) {
        return {
          ok: true,
          orderSn,
          trackingInfo: [
            { update_time: 1795503600, description: 'Bưu tá đang giao kiện hàng', logistics_status: 'DELIVERING', current_location: 'Bình Tân' },
            { update_time: 1795500000, description: 'Kiện đã đến kho giao', logistics_status: 'ARRIVED_AT_HUB', current_location: 'Kho Bình Tân' },
            { update_time: 1795490000, description: 'ĐVVC đã lấy hàng thành công', logistics_status: 'PICKED_UP', current_location: 'Củ Chi' },
          ],
        };
      },
    } as any;
    const spSync = await svc.reconcileTimelines(db, {
      shopId: SHOPEE_SHOP,
      channel: 'shopee',
      connector: spConnector,
      authContext: {
        tenantId: 'inhouse',
        channelId: 'shopee',
        shopId: SHOPEE_SHOP,
        credentials: { channelId: 'shopee', shopId: SHOPEE_SHOP, environment: 'live', partnerId: '2032909', partnerKey: 'k' },
        tokens: { accessToken: 'tok', refreshToken: 'ref', expireAtEpochMs: now + 3600_000 },
      },
      orderSns: ['261124SHP100'],
      dryRun: false,
      nowMs: now,
    });
    assert.equal(spSync.updatedCount, 1);
    assert.equal(spSync.items[0].eventsCount, 3);

    const lzConnector = {
      async fetchOrderTraceWithStatus() {
        return {
          fetchStatus: 'VERIFIED',
          milestones: [
            { event: 'Đang trung chuyển', title: 'Đang trung chuyển', description: 'Rời trạm Quận 12', time: '2026-11-25 09:30:00', location: 'Q12 Hub' },
            { event: 'Lấy hàng thành công', title: 'Lấy hàng thành công', description: 'LEX nhận hàng', time: '2026-11-25 08:00:00', location: 'Củ Chi' },
          ],
        };
      },
    } as any;
    const lzSync = await svc.reconcileTimelines(db, {
      shopId: LAZADA_SHOP,
      channel: 'lazada',
      connector: lzConnector,
      authContext: {
        tenantId: 'inhouse',
        channelId: 'lazada',
        shopId: LAZADA_SHOP,
        credentials: { channelId: 'lazada', shopId: LAZADA_SHOP, environment: 'live', partnerId: '135731', partnerKey: 'k' },
        tokens: { accessToken: 'tok', refreshToken: 'ref', expireAtEpochMs: now + 3600_000 },
      },
      orderSns: ['99887766100'],
      dryRun: false,
      nowMs: now,
    });
    assert.equal(lzSync.updatedCount, 1);

    // TikTok unattested write MUST fail closed 403
    await assert.rejects(
      async () => {
        await svc.reconcileTimelines(db, {
          shopId: TIKTOK_SHOP,
          channel: 'tiktok',
          orderSns: ['581224100'],
          dryRun: false,
          nowMs: now,
        });
      },
      (err: any) => err?.code === 'TIKTOK_ATTESTATION_REQUIRED' && err?.httpStatus === 403
    );

    const ttAttestation = buildSellerCenterEndpointAttestation({
      identity: { sellerId: TIKTOK_SHOP, region: 'VN', shopName: 'TikTok Huy Van', isVisible: true },
      page: {
        source: 'TIKTOK_SELLER_CENTER_PRIVATE_ENDPOINT',
        sellerId: TIKTOK_SHOP,
        endpoint: '/api/fulfillment/order/list',
        totalCount: 1,
        pageCount: 1,
        hasMore: false,
        nextCursorToken: null,
        orders: [],
      },
      verifiedAtEpochMs: now,
      nonce: 'r39_tl_tt_attest_nonce_0001',
    });
    const env = createEnv(sqlite);
    const adminToken = await issueToken('ADMIN', ['*']);
    const ttHttpBlockedSync = await app.fetch(
      new Request('https://omihub.api/api/v1/orders/reconcile-logistics-timeline', {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          shopId: TIKTOK_SHOP,
          channel: 'tiktok',
          dryRun: false,
          orderSns: ['581224100'],
          attestation: ttAttestation,
          rawSellerCenterLogisticDetails: [
            {
              mainOrderId: '581224100',
              payload: {
                code: 0,
                data: {
                  package_list: [
                    {
                      main_order_id: '581224100',
                      package_id: '115300100',
                      tracking_no: '860499880100',
                      logistic_supplier: { supplier_id: 'jt', supplier_name: 'J&T Express' },
                      logistic_detail: {
                        track_list: [
                          { time: 1795483364, title: 'Đã rời trung tâm phân loại', content: 'Rời trung tâm Củ Chi.' },
                          { time: 1795480000, title: 'Đã lấy hàng', content: 'Bưu tá đã lấy hàng.' },
                        ],
                      },
                    },
                  ],
                },
              },
            },
          ],
        }),
      }),
      env as any
    );
    assert.equal(ttHttpBlockedSync.status, 403, 'JWT route must block TikTok client-supplied timeline writes (HMAC bridge only)');
    const ttBlockedJson = (await ttHttpBlockedSync.json()) as any;
    assert.equal(ttBlockedJson.error.code, 'TIKTOK_COLLECTOR_BRIDGE_REQUIRED');

    const ttSync = await svc.reconcileTimelines(createD1(sqlite), {
      shopId: TIKTOK_SHOP,
      channel: 'tiktok',
      orderSns: ['581224100'],
      dryRun: false,
      forceRefresh: true,
      sellerCenterAttestation: ttAttestation,
      rawSellerCenterLogisticDetails: [
        {
          mainOrderId: '581224100',
          payload: {
            code: 0,
            data: {
              package_list: [
                {
                  main_order_id: '581224100',
                  package_id: '115300100',
                  tracking_no: '860499880100',
                  logistic_supplier: { supplier_id: 'jt', supplier_name: 'J&T Express' },
                  logistic_detail: {
                    track_list: [
                      { time: 1795483364, title: 'Đã rời trung tâm phân loại', content: 'Rời trung tâm Củ Chi.' },
                      { time: 1795480000, title: 'Đã lấy hàng', content: 'Bưu tá đã lấy hàng.' },
                    ],
                  },
                },
              ],
            },
          },
        },
      ],
      nowMs: now,
    });
    assert.equal(ttSync.updatedCount, 1);

    // Count SQL queries hitting order_logistics_timelines during listOrders -> MUST be <= 1 (0 N+1)
    let timelineSqlCount = 0;
    const baseDb = createD1(sqlite);
    const meteredDb = {
      ...baseDb,
      prepare(sql: string) {
        if (sql.includes('FROM order_logistics_timelines')) {
          timelineSqlCount++;
        }
        return baseDb.prepare(sql);
      },
    };
    const meteredEnv = createEnv(sqlite, { DB: meteredDb });

    const listRes = await app.fetch(
      new Request('https://omihub.api/api/v1/orders?limit=50', {
        headers: { Authorization: `Bearer ${adminToken}` },
      }),
      meteredEnv as any
    );
    assert.equal(listRes.status, 200);
    assert.equal(timelineSqlCount, 1, 'listOrders must batch read order_logistics_timelines in exactly 1 query (0 N+1)');
    const listJson = (await listRes.json()) as any;
    assert.equal(listJson.data.length, 3);
    const shpRow = listJson.data.find((o: any) => o.order_sn === '261124SHP100');
    assert.equal(shpRow.logistics_timeline.eventsCount, 3);
    assert.equal(shpRow.logistics_timeline.events.length, 2, 'listOrders returns 2 newest preview milestones');
    assert.equal(shpRow.logistics_timeline.events[0].description, 'Bưu tá đang giao kiện hàng');

    // Full timeline detail endpoint
    const fullRes = await app.fetch(
      new Request(`https://omihub.api/api/v1/orders/261124SHP100/logistics-timeline?shop_id=${SHOPEE_SHOP}`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      }),
      env as any
    );
    assert.equal(fullRes.status, 200);
    const fullJson = (await fullRes.json()) as any;
    assert.equal(fullJson.data.timeline.events.length, 3, 'Detail endpoint returns full milestone history');

    // Cross-shop isolation 403 for restricted operator
    const opShopeeOnly = await issueToken('OPERATOR', [SHOPEE_SHOP]);
    const forbiddenRes = await app.fetch(
      new Request(`https://omihub.api/api/v1/orders/581224100/logistics-timeline?shop_id=${TIKTOK_SHOP}`, {
        headers: { Authorization: `Bearer ${opShopeeOnly}` },
      }),
      env as any
    );
    assert.equal(forbiddenRes.status, 403);

    // Verify orders & inventory untouched
    const invRow = sqlite.prepare('SELECT stock_quantity, reserved_quantity FROM inventory WHERE id = ?').get('inv_1') as any;
    assert.deepEqual({ stock_quantity: invRow.stock_quantity, reserved_quantity: invRow.reserved_quantity }, { stock_quantity: 40, reserved_quantity: 2 });
    const ordRow = sqlite.prepare('SELECT status, warehouse_status, total_amount FROM orders WHERE order_sn = ?').get('261124SHP100') as any;
    assert.equal(ordRow.status, 'SHIPPED');
    assert.equal(ordRow.warehouse_status, 'CHO_GIAO_HANG');
    assert.equal(ordRow.total_amount, 220000);

    sqlite.close();
  });

  it('TC-R39-TL-I03: Preserves prior milestones on empty/error response, enforces backoff, and stops polling terminal orders', async () => {
    invalidateOrderLogisticsTimelinesSchemaCache();
    const sqlite = buildSqlite(true);
    const svc = new OrderLogisticsTimelineService();
    const now = Date.now();

    sqlite.exec(`
      INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, created_at, updated_at)
      VALUES ('s_sp', 'shopee', '${SHOPEE_SHOP}', 'Shopee Backoff', 'ACTIVE', ${now}, ${now});
      INSERT INTO orders (
        id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency,
        tracking_number, package_number, shipping_carrier, created_at, updated_at
      ) VALUES
        ('ord_act', '${SHOPEE_SHOP}', 'SHP-ACTIVE-1', 'shopee', 'SHIPPED', 'CHO_GIAO_HANG', 150000, 'VND', 'SPXVN111222', 'OFG111222', 'SPX Express', ${now}, ${now}),
        ('ord_done', '${SHOPEE_SHOP}', 'SHP-DONE-1', 'shopee', 'COMPLETED', 'DA_GIAO_HANG', 150000, 'VND', 'SPXVN333444', 'OFG333444', 'SPX Express', ${now}, ${now});
    `);

    const db = createD1(sqlite);
    let mode: 'OK' | 'EMPTY' | 'ERROR' = 'OK';
    let providerCalls = 0;
    const connector = {
      async getTrackingInfo(_auth: any, orderSn: string) {
        providerCalls++;
        if (mode === 'ERROR') {
          return { ok: false, orderSn, trackingInfo: [], errorCode: 'HTTP_502', errorMessage: 'Upstream error' };
        }
        if (mode === 'EMPTY') {
          return { ok: true, orderSn, trackingInfo: [] };
        }
        return {
          ok: true,
          orderSn,
          trackingInfo: [{ update_time: 1795500000, description: 'Đang giao hàng', logistics_status: 'DELIVERING' }],
        };
      },
    } as any;
    const authContext = { channel: 'shopee', shopId: SHOPEE_SHOP, accessToken: 'tok', environment: 'live' } as any;

    // 1. Seed initial timeline on active & completed orders
    const res1 = await svc.reconcileTimelines(db, {
      shopId: SHOPEE_SHOP,
      channel: 'shopee',
      connector,
      authContext,
      orderSns: ['SHP-ACTIVE-1', 'SHP-DONE-1'],
      dryRun: false,
      nowMs: now,
    });
    assert.equal(res1.updatedCount, 2);
    assert.equal(providerCalls, 2);

    // 2. Empty response with forceRefresh preserves prior milestones; terminal order is skipped cleanly
    mode = 'EMPTY';
    const res2 = await svc.reconcileTimelines(db, {
      shopId: SHOPEE_SHOP,
      channel: 'shopee',
      connector,
      authContext,
      orderSns: ['SHP-ACTIVE-1', 'SHP-DONE-1'],
      dryRun: false,
      forceRefresh: true,
      nowMs: now + 60_000,
    });
    assert.equal(res2.preservedPriorCount, 2);
    assert.equal(res2.items.find((i) => i.orderSn === 'SHP-ACTIVE-1')?.eventsCount, 1);

    // 3. Error on active order preserves prior milestones as STALE, schedules backoff, while completed skips without calling provider
    mode = 'ERROR';
    providerCalls = 0;
    const res3 = await svc.reconcileTimelines(db, {
      shopId: SHOPEE_SHOP,
      channel: 'shopee',
      connector,
      authContext,
      orderSns: ['SHP-ACTIVE-1', 'SHP-DONE-1'],
      dryRun: false,
      nowMs: now + 15 * 60_000, // active TTL expired (10m)
    });
    assert.equal(providerCalls, 1, 'Terminal COMPLETED order SHP-DONE-1 must NOT poll provider');
    assert.equal(res3.skippedTerminalCount, 1);
    assert.equal(res3.errorCount, 1);
    const activeItem3 = res3.items.find((i) => i.orderSn === 'SHP-ACTIVE-1')!;
    assert.equal(activeItem3.syncStatus, 'STALE');
    assert.equal(activeItem3.eventsCount, 1, 'Prior milestones preserved during error');

    // 4. Immediate retry within 5m error backoff skips provider call completely
    providerCalls = 0;
    const res4 = await svc.reconcileTimelines(db, {
      shopId: SHOPEE_SHOP,
      channel: 'shopee',
      connector,
      authContext,
      orderSns: ['SHP-ACTIVE-1', 'SHP-DONE-1'],
      dryRun: false,
      nowMs: now + 16 * 60_000,
    });
    assert.equal(providerCalls, 0);
    assert.equal(res4.skippedBackoffCount, 1);
    assert.equal(res4.skippedTerminalCount, 1);

    sqlite.close();
  });

  it('TC-R39-TL-I04: DA_GIAO_HANG+SHIPPED stays active, rotates beyond limit without starvation, isolates provider throws, preserves unobserved TikTok errors, and blocks forbidden secret fields', async () => {
    invalidateOrderLogisticsTimelinesSchemaCache();
    const sqlite = buildSqlite(true);
    const svc = new OrderLogisticsTimelineService();
    const now = Date.now();

    sqlite.exec(`
      INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, created_at, updated_at)
      VALUES
        ('s_sp_rot', 'shopee', '${SHOPEE_SHOP}', 'Shopee Rotate', 'ACTIVE', ${now}, ${now}),
        ('s_tt_obs', 'tiktok', '${TIKTOK_SHOP}', 'TikTok Unobserved', 'ACTIVE', ${now}, ${now});
      INSERT INTO orders (
        id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency,
        tracking_number, package_number, shipping_carrier, created_at, updated_at
      ) VALUES
        ('ord_r1', '${SHOPEE_SHOP}', 'SHP-ROT-1', 'shopee', 'SHIPPED', 'DA_GIAO_HANG', 150000, 'VND', 'SPXVN000001', NULL, 'SPX Express', ${now}, ${now + 3}),
        ('ord_r2', '${SHOPEE_SHOP}', 'SHP-ROT-2', 'shopee', 'SHIPPED', 'DA_GIAO_HANG', 160000, 'VND', 'OFG249000002', NULL, 'SPX Express', ${now}, ${now + 2}),
        ('ord_r3', '${SHOPEE_SHOP}', 'SHP-ROT-3', 'shopee', 'SHIPPED', 'DA_GIAO_HANG', 170000, 'VND', 'SPXVN000003', 'OFG249000003', 'SPX Express', ${now}, ${now + 1}),
        ('ord_t_err', '${TIKTOK_SHOP}', 'TT-UNOBS-1', 'tiktok', 'SHIPPED', 'DA_GIAO_HANG', 180000, 'VND', '860499880999', '115300999', 'J&T Express', ${now}, ${now});
      INSERT INTO order_logistics_timelines (
        id, order_id, shop_id, channel, order_sn, tracking_number, source_endpoint,
        sync_status, events_json, events_count, is_terminal, last_synced_at, next_retry_after, consecutive_errors, last_error, updated_at
      ) VALUES (
        'olt_tt_err', 'ord_t_err', '${TIKTOK_SHOP}', 'tiktok', 'TT-UNOBS-1', '860499880999',
        '/api/v1/fulfillment/logistic_detail/list', 'STALE',
        '[{"eventKey":"k1","timestampMs":${now - 10000},"timeIso":"2026-11-24T10:00:00.000Z","title":"Old event","description":"Old desc","location":null,"statusCode":"1","trackingNumber":"860499880999","packageNumber":"115300999","sourceChannel":"tiktok","isWarehouseEvent":false}]',
        1, 0, ${now - 600000}, ${now - 1000}, 2, 'Prev upstream err', ${now - 600000}
      );
    `);

    const db = createD1(sqlite);

    // Empty allowedShopIds fails closed to empty map
    const emptyScopedMap = await svc.getTimelinesByOrderIds(db, ['ord_r1'], { allowedShopIds: [] });
    assert.equal(emptyScopedMap.size, 0);

    const seenSns: string[] = [];
    const seenPkgParams: Array<string | undefined> = [];
    const throwingConnector = {
      async getTrackingInfo(_auth: any, orderSn: string, pkgNumber?: string) {
        seenSns.push(orderSn);
        seenPkgParams.push(pkgNumber);
        if (orderSn === 'SHP-ROT-1') {
          throw new Error('Fetch failed https://secret.example.com?token=abc caller +84 909.123.456 buyer@test.vn');
        }
        return {
          ok: true,
          orderSn,
          trackingInfo: [
            {
              update_time: 1795501000,
              description: 'Người nhận: Nguyễn Văn A - 123 Đường Lê Lợi, Q.1',
              logistics_status: 'IN_TRANSIT',
              current_location: 'HCM Hub',
            },
          ],
        };
      },
    } as any;
    const authContext = {
      tenantId: 'inhouse',
      channelId: 'shopee',
      shopId: SHOPEE_SHOP,
      credentials: { channelId: 'shopee', shopId: SHOPEE_SHOP, environment: 'live', partnerId: '2032909', partnerKey: 'k' },
      tokens: { accessToken: 'tok', refreshToken: 'ref', expireAtEpochMs: now + 3600_000 },
    } as any;

    // Batch 1 (limit=2) hits SHP-ROT-1 (throws, isolated to ERROR + masked last_error) and SHP-ROT-2 (pre-0011 OFG extracted into packageNumber)
    const rot1 = await svc.reconcileTimelines(db, {
      shopId: SHOPEE_SHOP,
      channel: 'shopee',
      connector: throwingConnector,
      authContext,
      limit: 2,
      dryRun: false,
      nowMs: now,
    });
    assert.equal(rot1.invariantCheckPassed, true);
    assert.equal(rot1.matchedCount, 2);
    assert.equal(rot1.errorCount, 1);
    assert.equal(rot1.updatedCount, 2);
    assert.equal(seenPkgParams[1], 'OFG249000002', 'Pre-0011 OFG tracking_number must be passed as packageNumber');

    const errRow = sqlite.prepare("SELECT sync_status, consecutive_errors, last_error, is_terminal FROM order_logistics_timelines WHERE order_sn = 'SHP-ROT-1'").get() as any;
    assert.equal(errRow.sync_status, 'ERROR');
    assert.equal(errRow.consecutive_errors, 1);
    assert.equal(errRow.is_terminal, 0);
    assert.equal(errRow.last_error.includes('token=abc'), false);
    assert.equal(errRow.last_error.includes('909.123.456'), false);
    assert.equal(errRow.last_error.includes('buyer@test.vn'), false);

    const rot2Row = sqlite.prepare("SELECT events_json, is_terminal FROM order_logistics_timelines WHERE order_sn = 'SHP-ROT-2'").get() as any;
    assert.equal(rot2Row.is_terminal, 0, 'SHIPPED + DA_GIAO_HANG must NOT be marked terminal');
    assert.equal(rot2Row.events_json.includes('Nguyễn Văn A'), false);
    assert.equal(rot2Row.events_json.includes('123 Đường Lê Lợi'), false);

    // Batch 2 (limit=2, same window while ROT-1/ROT-2 are in backoff/TTL) MUST rotate cleanly to SHP-ROT-3!
    seenSns.length = 0;
    const rot2 = await svc.reconcileTimelines(db, {
      shopId: SHOPEE_SHOP,
      channel: 'shopee',
      connector: throwingConnector,
      authContext,
      limit: 2,
      dryRun: false,
      nowMs: now + 1000,
    });
    assert.deepEqual(seenSns, ['SHP-ROT-3']);
    assert.equal(rot2.updatedCount, 1);

    // TikTok unobserved order MUST NOT wipe prior STALE state / error count
    const ttAttestation = buildSellerCenterEndpointAttestation({
      identity: { sellerId: TIKTOK_SHOP, region: 'VN', shopName: 'TikTok Unobserved', isVisible: true },
      page: {
        source: 'TIKTOK_SELLER_CENTER_PRIVATE_ENDPOINT',
        sellerId: TIKTOK_SHOP,
        endpoint: '/api/fulfillment/order/list',
        totalCount: 1,
        pageCount: 1,
        hasMore: false,
        nextCursorToken: null,
        orders: [],
      },
      verifiedAtEpochMs: now,
      nonce: 'r39_tl_tt_unobs_nonce_0001',
    });
    const ttRes = await svc.reconcileTimelines(db, {
      shopId: TIKTOK_SHOP,
      channel: 'tiktok',
      sellerCenterAttestation: ttAttestation,
      rawSellerCenterLogisticDetails: [{ mainOrderId: 'TT-UNOBS-1', observed: false, payload: null }],
      dryRun: false,
      nowMs: now,
    });
    assert.equal(ttRes.items[0].skippedReason, 'TIKTOK_LOGISTIC_DETAIL_NOT_OBSERVED');
    assert.equal(ttRes.updatedCount, 0);
    const ttRowAfter = sqlite.prepare("SELECT sync_status, consecutive_errors, last_error, events_count FROM order_logistics_timelines WHERE order_sn = 'TT-UNOBS-1'").get() as any;
    assert.equal(ttRowAfter.sync_status, 'STALE');
    assert.equal(ttRowAfter.consecutive_errors, 2);
    assert.equal(ttRowAfter.events_count, 1);

    // HTTP endpoint rejects forbidden secret fields
    const env = createEnv(sqlite);
    const adminToken = await issueToken('ADMIN', ['*']);
    const forbiddenFieldRes = await app.fetch(
      new Request('https://omihub.api/api/v1/orders/reconcile-logistics-timeline', {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ shopId: TIKTOK_SHOP, channel: 'tiktok', cookie: 'secret=1' }),
      }),
      env as any
    );
    assert.equal(forbiddenFieldRes.status, 400);
    const forbiddenFieldJson = (await forbiddenFieldRes.json()) as any;
    assert.equal(forbiddenFieldJson.error.code, 'BRIDGE_FORBIDDEN_SECRET_FIELD');

    sqlite.close();
  });
});
