import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { app } from '../../services/app/src/index.ts';
import { ConnectorRegistry } from '../../services/app/src/core/connector-registry.ts';
import { ShopCredentialsService } from '../../services/app/src/modules/auth/shop-credentials.service.ts';
import { StaffAuthService } from '../../services/app/src/modules/auth/staff-auth.service.ts';
import { ShopeeConnector } from '../../services/app/src/modules/channels/shopee/shopee.connector.ts';
import { LazadaOmsConnector } from '../../services/app/src/modules/channels/lazada/lazada.connector.ts';
import { TikTokConnector } from '../../services/app/src/modules/channels/tiktok/tiktok.connector.ts';
import { WebhookIngestionService } from '../../services/app/src/modules/channels/webhook-ingestion.service.ts';
import { CronReconcilerService } from '../../services/app/src/modules/ops/cron-reconciler.service.ts';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';

const MIGRATIONS_DIR = path.resolve(import.meta.dirname, '../../services/app/migrations');
const MASTER_KEY = 'r38-cron-seq-master-key-32-chars!!';
const JWT_SECRET = 'r38-cron-seq-jwt-secret-32-chars!!';

function buildR38Sqlite(): DatabaseSync {
  const sqlite = new DatabaseSync(':memory:');
  const migrationFiles = [
    '0001_initial_schema.sql',
    '0002_saas_modules_schema.sql',
    '0003_schema_fixes.sql',
    '0004_oauth_sessions.sql',
    '0005_marketplace_apps.sql',
    '0006_packing_proof_index.sql',
    '0007_d1_quota_indexes.sql',
    '0008_order_event_sequencing.sql',
    '0009_sales_inventory_tiktok_bridge.sql',
  ];
  for (const file of migrationFiles) {
    sqlite.exec(readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'));
  }
  return sqlite;
}

function getTotalChanges(sqlite: DatabaseSync): number {
  const row = sqlite.prepare('SELECT total_changes() AS c').get() as { c: number } | undefined;
  return Number(row?.c ?? 0);
}

function getCount(sqlite: DatabaseSync, table: string, whereSql = ''): number {
  const sql = whereSql ? `SELECT COUNT(*) AS c FROM ${table} WHERE ${whereSql}` : `SELECT COUNT(*) AS c FROM ${table}`;
  const row = sqlite.prepare(sql).get() as { c: number } | undefined;
  return Number(row?.c ?? 0);
}

function signShopeeWebhook(secret: string, webhookUrl: string, rawBody: string): string {
  return crypto.createHmac('sha256', secret).update(`${webhookUrl}|${rawBody}`).digest('hex');
}

function signLazadaPush(secret: string, appKey: string, rawBody: string): string {
  return crypto.createHmac('sha256', secret).update(`${appKey}${rawBody}`).digest('hex').toUpperCase();
}

function signTikTokOfficialWebhook(secret: string, appKey: string, rawBody: string): string {
  return crypto.createHmac('sha256', secret).update(`${appKey}${rawBody}`).digest('hex').toLowerCase();
}

async function seedShop(
  credService: ShopCredentialsService,
  db: D1Database,
  params: {
    readonly id: string;
    readonly channel: 'shopee' | 'lazada' | 'tiktok';
    readonly shopId: string;
    readonly shopName: string;
    readonly partnerId: string;
    readonly partnerKey: string;
    readonly appCategory?: string;
  }
): Promise<void> {
  await credService.upsertShop(db, {
    id: params.id,
    channel: params.channel,
    shop_id: params.shopId,
    shop_name: params.shopName,
    app_category: params.appCategory ?? 'inhouse',
    partner_id: params.partnerId,
    partner_key: params.partnerKey,
    access_token: `tok_${params.shopId}`,
    refresh_token: `ref_${params.shopId}`,
    token_expire_at: Date.now() + 24 * 60 * 60 * 1000,
  });
}

async function issueAdminToken(): Promise<string> {
  const staffAuth = new StaffAuthService(JWT_SECRET);
  return staffAuth.issueJwt({
    id: 'staff_r38_admin',
    email: 'admin.r38@omihub.vn',
    fullName: 'R38 Admin',
    role: 'ADMIN',
    allowedShopIds: ['*'],
    status: 'ACTIVE',
    createdAt: Date.now(),
  });
}

function createEnv(sqlite: DatabaseSync, r2Bucket: R2Bucket) {
  return {
    DB: createD1(sqlite),
    BUCKET: r2Bucket,
    EVIDENCE_BUCKET: r2Bucket,
    OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
    OMIHUB_JWT_SECRET: JWT_SECRET,
    OMIHUB_ENFORCE_AUTH: 'true',
    ENVIRONMENT: 'production' as const,
  };
}

describe('R38 Lane A: Cron Event Sequencing, Vendor Timestamp Provenance & Zero-Write No-Op Deduplication', () => {
  it('TC-R38-CRON-01: Webhook (T2) -> Cron poll at same T2 & stale T1 suppresses unchanged no-op writes while logging stale skip', async () => {
    const sqlite = buildR38Sqlite();
    const r2 = createR2();
    let r2PutCount = 0;
    const origPut = r2.bucket.put.bind(r2.bucket);
    r2.bucket.put = (async (...args: unknown[]) => {
      r2PutCount++;
      return (origPut as (...a: unknown[]) => Promise<unknown>)(...args);
    }) as R2Bucket['put'];

    const env = createEnv(sqlite, r2.bucket);
    const credService = new ShopCredentialsService(MASTER_KEY);
    const shopId = 'SHP_R38_01';
    const partnerId = '2032909';
    const partnerKey = 'shp_secret_r38_01';
    await seedShop(credService, env.DB, {
      id: 'shop_shp_r38_01',
      channel: 'shopee',
      shopId,
      shopName: 'Shopee R38 01',
      partnerId,
      partnerKey,
    });

    const t2Sec = 1800002000;
    const t1Sec = 1800001000;
    const snSameTs = 'SHP-R38-SAME-T2';
    const snStaleTs = 'SHP-R38-STALE-T1';

    // 1. Deliver newer Shopee signed webhooks at T2 for both orders via real Hono webhook route
    const webhookUrl = 'https://omihub.api/api/webhooks/shopee';
    for (const [orderSn, amount, tracking] of [
      [snSameTs, 420000, 'SPXVN-R38-01'],
      [snStaleTs, 510000, 'SPXVN-R38-02'],
    ] as const) {
      const body = JSON.stringify({
        shop_id: shopId,
        code: 3,
        timestamp: t2Sec,
        data: {
          ordersn: orderSn,
          status: 'SHIPPED',
          update_time: t2Sec,
          total_amount: amount,
          tracking_number: tracking,
        },
      });
      const res = await app.fetch(
        new Request(webhookUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: signShopeeWebhook(partnerKey, webhookUrl, body),
          },
          body,
        }),
        env as any
      );
      assert.equal(res.status, 200);
    }

    // Advance warehouse_status to verify cron preserves warehouse progression
    sqlite.prepare("UPDATE orders SET warehouse_status = 'CHO_DONG_GOI' WHERE order_sn IN (?, ?)").run(snSameTs, snStaleTs);
    assert.equal(r2PutCount, 2);

    // 2. Poll via Hono POST /api/v1/ops/reconcile-now where ShopeeConnector returns:
    //    - snSameTs with IDENTICAL snapshot at exact T2 (raw JSON string differs from webhook raw!)
    //    - snStaleTs with STALE update_time T1 < T2 and older status READY_TO_SHIP
    const adminToken = await issueAdminToken();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/v2/order/get_order_list')) {
        return new Response(
          JSON.stringify({
            error: '',
            message: '',
            response: { more: false, order_list: [{ order_sn: snSameTs }, { order_sn: snStaleTs }] },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/api/v2/order/get_order_detail')) {
        return new Response(
          JSON.stringify({
            error: '',
            message: '',
            response: {
              order_list: [
                {
                  order_sn: snSameTs,
                  order_status: 'SHIPPED',
                  currency: 'VND',
                  total_amount: 420000,
                  create_time: t1Sec,
                  update_time: t2Sec,
                  package_list: [{ package_number: 'SPXVN-R38-01' }],
                  item_list: [],
                },
                {
                  order_sn: snStaleTs,
                  order_status: 'READY_TO_SHIP',
                  currency: 'VND',
                  total_amount: 510000,
                  create_time: t1Sec,
                  update_time: t1Sec,
                  package_list: [{ package_number: 'SPXVN-R38-02' }],
                  item_list: [],
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/api/v2/logistics/get_tracking_number')) {
        const orderSn = new URL(url).searchParams.get('order_sn');
        const trackingNumber =
          orderSn === snSameTs ? 'SPXVN-R38-01' : orderSn === snStaleTs ? 'SPXVN-R38-02' : '';
        return new Response(
          JSON.stringify({
            error: '',
            message: '',
            response: { tracking_number: trackingNumber },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ error: 'UNEXPECTED_URL', url }), { status: 400 });
    }) as typeof fetch;

    try {
      const ledgerBefore = getCount(sqlite, 'order_event_ledger');
      const r2Before = r2PutCount;
      const changesBefore = getTotalChanges(sqlite);

      const reconcileRes = await app.fetch(
        new Request('https://omihub.api/api/v1/ops/reconcile-now', {
          method: 'POST',
          headers: { Authorization: `Bearer ${adminToken}` },
        }),
        env as any
      );
      assert.equal(reconcileRes.status, 200);
      const reconcileJson = (await reconcileRes.json()) as any;
      assert.equal(reconcileJson.success, true);

      const report = reconcileJson.data;
      assert.equal(report.totalOrdersSynced, 0);
      assert.equal(report.totalOrdersSkippedUnchanged, 1);
      assert.equal(report.totalOrdersSkippedStale, 1);
      assert.equal(report.totalOrdersSkippedMissingTimestamp, 0);
      assert.equal(report.totalOrdersConflictSkipped, 0);
      assert.equal(report.errorCount, 0);
      assert.equal(report.outcomes[0].ordersSkippedUnchangedCount, 1);
      assert.equal(report.outcomes[0].ordersSkippedStaleCount, 1);

      // Zero new R2 puts
      assert.equal(r2PutCount, r2Before);

      // snSameTs: 0 new ledger rows (NOT false ACK_CONFLICT_SKIPPED, NOT ACK_MISSING_TS_SKIPPED)
      const sameTsLedger = sqlite
        .prepare('SELECT outcome FROM order_event_ledger WHERE order_sn = ? ORDER BY created_at ASC')
        .all(snSameTs) as Array<{ outcome: string }>;
      assert.deepEqual(
        sameTsLedger.map((r) => r.outcome),
        ['APPLY_NEW'],
        'Trusted unchanged cron repeat at same T2 must write ZERO extra ledger rows'
      );

      // snStaleTs: stale cron anomaly MUST still be logged to order_event_ledger
      const staleLedger = sqlite
        .prepare('SELECT outcome FROM order_event_ledger WHERE order_sn = ? ORDER BY created_at ASC')
        .all(snStaleTs) as Array<{ outcome: string }>;
      assert.deepEqual(
        staleLedger.map((r) => r.outcome),
        ['APPLY_NEW', 'ACK_SKIPPED_STALE']
      );

      // Overall delta: +1 stale ledger row + 1 CRON_RECONCILE_SUMMARY audit row = 2 SQLite row changes total
      assert.equal(getCount(sqlite, 'order_event_ledger') - ledgerBefore, 1);
      assert.equal(getTotalChanges(sqlite) - changesBefore, 2);

      // Both orders retain SHIPPED + CHO_DONG_GOI
      for (const sn of [snSameTs, snStaleTs]) {
        const row = sqlite
          .prepare('SELECT status, warehouse_status FROM orders WHERE order_sn = ?')
          .get(sn) as { status: string; warehouse_status: string };
        assert.equal(row.status, 'SHIPPED');
        assert.equal(row.warehouse_status, 'CHO_DONG_GOI');
      }

      // 3. Direct zero-change check: identical cron snapshot via WebhookIngestionService triggers 0 SQLite changes
      const changesPreDirect = getTotalChanges(sqlite);
      const ingestion = new WebhookIngestionService();
      const directRes = await ingestion.ingestOrderWebhook(
        r2.bucket,
        env.DB,
        JSON.stringify({ externalOrderId: snSameTs, status: 'SHIPPED', totalAmount: 420000, updatedAtIso: new Date(t2Sec * 1000).toISOString() }),
        {
          orderSn: snSameTs,
          channel: 'shopee',
          shopId,
          status: 'SHIPPED',
          totalAmount: 420000,
          trackingNumber: 'SPXVN-R38-01',
          providerEventTimestamp: new Date(t2Sec * 1000).toISOString(),
          providerEventType: 'CRON_RECONCILE_POLL',
        },
        { skipIfUnchanged: true, ingestSource: 'cron_reconciler' }
      );
      assert.equal(directRes.action, 'ACK_DUPLICATE');
      assert.equal(directRes.skippedUnchanged, true);
      assert.equal(directRes.conflictFlagged, false);
      assert.equal(getTotalChanges(sqlite) - changesPreDirect, 0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('TC-R38-CRON-02: Genuinely newer cron updates (T2 > T1 after webhook) across Shopee/Lazada/TikTok apply updates (NOT ACK_MISSING_TS_SKIPPED), preserve warehouse_status, and invalidate order count cache', async () => {
    const sqlite = buildR38Sqlite();
    const r2 = createR2();
    const env = createEnv(sqlite, r2.bucket);
    const credService = new ShopCredentialsService(MASTER_KEY);

    const shpShop = 'SHP_R38_02';
    const lzdShop = 'LZD_R38_02';
    const ttsShop = 'TTS_R38_02';
    await seedShop(credService, env.DB, {
      id: 's_shp_02',
      channel: 'shopee',
      shopId: shpShop,
      shopName: 'Shopee 02',
      partnerId: '2032909',
      partnerKey: 'shp_secret_02',
    });
    await seedShop(credService, env.DB, {
      id: 's_lzd_02',
      channel: 'lazada',
      shopId: lzdShop,
      shopName: 'Lazada 02',
      partnerId: '135731',
      partnerKey: 'lzd_secret_02',
    });
    await seedShop(credService, env.DB, {
      id: 's_tts_02',
      channel: 'tiktok',
      shopId: ttsShop,
      shopName: 'TikTok 02',
      partnerId: 'tts_key_02',
      partnerKey: 'tts_secret_02',
      appCategory: 'official_partner',
    });

    const t1Sec = 1800001000;
    const t2Sec = 1800003000;
    const t2Iso = new Date(t2Sec * 1000).toISOString();

    // 1. Seed initial orders at T1 via real signed webhooks on all 3 channels
    const shpSn = 'ORD-SHOPEE-PROG-02';
    const lzdSn = 'ORD-LAZADA-PROG-02';
    const ttsSn = 'ORD-TIKTOK-PROG-02';
    const shpNewSn = 'ORD-SHOPEE-NEW-02B';

    const shpRaw1 = JSON.stringify({
      shop_id: shpShop,
      code: 3,
      timestamp: t1Sec,
      data: { ordersn: shpSn, status: 'READY_TO_SHIP', update_time: t1Sec, total_amount: 199000 },
    });
    assert.equal(
      (
        await app.fetch(
          new Request('https://omihub.api/api/webhooks/shopee', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: signShopeeWebhook('shp_secret_02', 'https://omihub.api/api/webhooks/shopee', shpRaw1),
            },
            body: shpRaw1,
          }),
          env as any
        )
      ).status,
      200
    );

    const lzdRaw1 = JSON.stringify({
      seller_id: lzdShop,
      message_type: 0,
      data: { trade_order_id: lzdSn, order_status: 'ready_to_ship', status_update_time: t1Sec, price: 250000 },
    });
    assert.equal(
      (
        await app.fetch(
          new Request('https://omihub.api/api/webhooks/lazada', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: signLazadaPush('lzd_secret_02', '135731', lzdRaw1),
            },
            body: lzdRaw1,
          }),
          env as any
        )
      ).status,
      200
    );

    const ttsRaw1 = JSON.stringify({
      shop_id: ttsShop,
      type: 1,
      timestamp: t1Sec,
      data: {
        order_id: ttsSn,
        order_status: 'READY_TO_SHIP',
        update_time: t1Sec,
        payment: { total_amount: 310000 },
      },
    });
    assert.equal(
      (
        await app.fetch(
          new Request('https://omihub.api/api/webhooks/tiktok', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: signTikTokOfficialWebhook('tts_secret_02', 'tts_key_02', ttsRaw1),
            },
            body: ttsRaw1,
          }),
          env as any
        )
      ).status,
      200
    );

    // Advance warehouse_status on all 3 orders before cron runs
    sqlite.prepare("UPDATE orders SET warehouse_status = 'CHO_IN_DON' WHERE order_sn = ?").run(shpSn);
    sqlite.prepare("UPDATE orders SET warehouse_status = 'CHO_DONG_GOI' WHERE order_sn = ?").run(lzdSn);
    sqlite.prepare("UPDATE orders SET warehouse_status = 'CHO_GIAO_HANG' WHERE order_sn = ?").run(ttsSn);

    // Warm order count cache via GET /api/v1/orders?limit=1 -> total=3
    const adminToken = await issueAdminToken();
    const listBeforeRes = await app.fetch(
      new Request('https://omihub.api/api/v1/orders?limit=1', {
        headers: { Authorization: `Bearer ${adminToken}` },
      }),
      env as any
    );
    assert.equal(listBeforeRes.status, 200);
    const listBeforeJson = (await listBeforeRes.json()) as any;
    assert.equal(listBeforeJson.meta.pagination.total, 3);

    // 2. Run CronReconcilerService with real ShopeeConnector, LazadaOmsConnector, and TikTokConnector
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/api/v2/order/get_order_list')) {
        return new Response(
          JSON.stringify({
            error: '',
            message: '',
            response: { more: false, order_list: [{ order_sn: shpSn }, { order_sn: shpNewSn }] },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/api/v2/order/get_order_detail')) {
        return new Response(
          JSON.stringify({
            error: '',
            message: '',
            response: {
              order_list: [
                {
                  order_sn: shpSn,
                  order_status: 'SHIPPED',
                  currency: 'VND',
                  total_amount: 199000,
                  create_time: t1Sec,
                  update_time: t2Sec,
                  shipping_carrier: 'SPX Express',
                  package_list: [{ package_number: 'SPXVN-NEW-02' }],
                  item_list: [],
                },
                {
                  order_sn: shpNewSn,
                  order_status: 'READY_TO_SHIP',
                  currency: 'VND',
                  total_amount: 150000,
                  create_time: t2Sec,
                  update_time: t2Sec,
                  item_list: [],
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/api/v2/logistics/get_tracking_number')) {
        const orderSn = new URL(url).searchParams.get('order_sn');
        return new Response(
          JSON.stringify({
            error: '',
            message: '',
            response: { tracking_number: orderSn === shpSn ? 'SPXVN-NEW-02' : '' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/orders/get')) {
        return new Response(
          JSON.stringify({
            code: '0',
            data: {
              countTotal: 1,
              orders: [
                {
                  order_id: lzdSn,
                  statuses: ['shipped'],
                  price: '250000',
                  created_at: new Date(t1Sec * 1000).toISOString(),
                  updated_at: t2Iso,
                  customer_first_name: 'Lazada',
                  customer_last_name: 'Buyer',
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/orders/items/get')) {
        return new Response(
          JSON.stringify({
            code: '0',
            data: [
              {
                order_id: lzdSn,
                order_items: [
                  {
                    order_item_id: 'lzd_item_1',
                    sku: 'SKU-LZD-02',
                    name: 'Lazada Item',
                    paid_price: '250000',
                    tracking_code: 'LEXVN-NEW-02',
                    shipment_provider: 'LEX VN',
                  },
                ],
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/authorization/202309/shops')) {
        return new Response(
          JSON.stringify({ code: 0, data: { shops: [{ id: ttsShop, cipher: 'CIPHER_R38_02' }] } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/order/202309/orders/search')) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              orders: [
                {
                  id: ttsSn,
                  status: 'IN_TRANSIT',
                  payment: { currency: 'VND', total_amount: '310000' },
                  shipping_provider: 'J&T Express',
                  tracking_number: 'TTSVN-NEW-02',
                  create_time: t1Sec,
                  update_time: t2Sec,
                  line_items: [{ id: 'li_1', seller_sku: 'SKU-TTS-02', product_name: 'TikTok Item', sale_price: '310000' }],
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ error: 'UNEXPECTED_URL', url }), { status: 400 });
    };

    const registry = new ConnectorRegistry();
    registry.register(new ShopeeConnector(mockFetch));
    registry.register(new LazadaOmsConnector(mockFetch));
    const realTikTok = new TikTokConnector(mockFetch);
    registry.register({
      manifest: realTikTok.manifest,
      fetchOrders: (auth, filter) =>
        realTikTok.fetchOrders(
          {
            ...auth,
            credentials: { ...auth.credentials, appCategory: 'official_partner' } as any,
          },
          filter
        ),
    } as any);

    const reconciler = new CronReconcilerService();
    const report = await reconciler.runCycle({
      db: env.DB,
      bucket: r2.bucket,
      registry,
      masterEncryptionKey: MASTER_KEY,
    });

    assert.equal(report.errorCount, 0);
    assert.equal(report.totalOrdersSynced, 4, '3 existing orders updated + 1 new Shopee order inserted');
    assert.equal(report.totalOrdersSkippedMissingTimestamp, 0, 'Negative test: genuine T2 > T1 updates must NEVER be ACK_MISSING_TS_SKIPPED');
    assert.equal(report.totalOrdersConflictSkipped, 0);
    assert.equal(report.totalOrdersSkippedStale, 0);

    // Assert all 3 orders progressed to SHIPPED, tracking updated, warehouse_status preserved, cursor advanced to T2
    const expected = [
      [shpSn, 'SHIPPED', 'CHO_IN_DON', 'SPXVN-NEW-02', t2Sec * 1000],
      [lzdSn, 'SHIPPED', 'CHO_DONG_GOI', 'LEXVN-NEW-02', t2Sec * 1000],
      [ttsSn, 'SHIPPED', 'CHO_GIAO_HANG', 'TTSVN-NEW-02', t2Sec * 1000],
    ] as const;
    for (const [sn, expectedStatus, expectedWh, expectedTrack, expectedTs] of expected) {
      const row = sqlite
        .prepare('SELECT status, warehouse_status, tracking_number FROM orders WHERE order_sn = ?')
        .get(sn) as { status: string; warehouse_status: string; tracking_number: string };
      assert.equal(row.status, expectedStatus);
      assert.equal(row.warehouse_status, expectedWh);
      assert.equal(row.tracking_number, expectedTrack);

      const cursor = sqlite
        .prepare('SELECT last_event_ts, event_version FROM order_event_cursors WHERE order_sn = ?')
        .get(sn) as { last_event_ts: number; event_version: number };
      assert.equal(cursor.last_event_ts, expectedTs);
      assert.equal(cursor.event_version, 2);

      const ledger = sqlite
        .prepare('SELECT outcome FROM order_event_ledger WHERE order_sn = ? ORDER BY created_at ASC')
        .all(sn) as Array<{ outcome: string }>;
      assert.deepEqual(ledger.map((r) => r.outcome), ['APPLY_NEW', 'APPLY_UPDATE']);
    }

    // Order count cache was invalidated by WebhookIngestionService batch commit -> total is now 4 immediately
    const listAfterRes = await app.fetch(
      new Request('https://omihub.api/api/v1/orders?limit=1', {
        headers: { Authorization: `Bearer ${adminToken}` },
      }),
      env as any
    );
    assert.equal(listAfterRes.status, 200);
    const listAfterJson = (await listAfterRes.json()) as any;
    assert.equal(listAfterJson.meta.pagination.total, 4);
  });

  it('TC-R38-CRON-03: Missing updatedAtIso against timestamped cursor fails closed with ACK_MISSING_TS_SKIPPED (never uses createdAtIso or Date.now), zero order mutation, logs ledger', async () => {
    const sqlite = buildR38Sqlite();
    const r2 = createR2();
    const env = createEnv(sqlite, r2.bucket);
    const credService = new ShopCredentialsService(MASTER_KEY);

    await seedShop(credService, env.DB, {
      id: 's_shp_03',
      channel: 'shopee',
      shopId: 'SHP_R38_03',
      shopName: 'Shopee 03',
      partnerId: '2032909',
      partnerKey: 'shp_secret_03',
    });
    await seedShop(credService, env.DB, {
      id: 's_lzd_03',
      channel: 'lazada',
      shopId: 'LZD_R38_03',
      shopName: 'Lazada 03',
      partnerId: '135731',
      partnerKey: 'lzd_secret_03',
    });

    const t2Sec = 1800002000;
    const futureCreateSec = 1900009999; // Deliberately newer create_time to prove CronReconciler NEVER falls back to createdAtIso!

    const shpSn = 'SHP-MISS-TS-03';
    const lzdSn = 'LZD-MISS-TS-03';

    const shpRaw = JSON.stringify({
      shop_id: 'SHP_R38_03',
      code: 3,
      timestamp: t2Sec,
      data: { ordersn: shpSn, status: 'SHIPPED', update_time: t2Sec, total_amount: 300000 },
    });
    await app.fetch(
      new Request('https://omihub.api/api/webhooks/shopee', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: signShopeeWebhook('shp_secret_03', 'https://omihub.api/api/webhooks/shopee', shpRaw),
        },
        body: shpRaw,
      }),
      env as any
    );

    const lzdRaw = JSON.stringify({
      seller_id: 'LZD_R38_03',
      message_type: 0,
      data: { trade_order_id: lzdSn, order_status: 'shipped', status_update_time: t2Sec, price: 450000 },
    });
    await app.fetch(
      new Request('https://omihub.api/api/webhooks/lazada', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: signLazadaPush('lzd_secret_03', '135731', lzdRaw),
        },
        body: lzdRaw,
      }),
      env as any
    );

    const r2Before = r2.store.size;
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/api/v2/order/get_order_list')) {
        return new Response(
          JSON.stringify({ error: '', message: '', response: { more: false, order_list: [{ order_sn: shpSn }] } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/api/v2/order/get_order_detail')) {
        return new Response(
          JSON.stringify({
            error: '',
            message: '',
            response: {
              order_list: [
                {
                  order_sn: shpSn,
                  order_status: 'CANCELLED',
                  currency: 'VND',
                  total_amount: 999,
                  create_time: futureCreateSec,
                  // update_time omitted -> connector emits updatedAtIso: undefined
                  item_list: [],
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/api/v2/logistics/get_tracking_number')) {
        const orderSn = new URL(url).searchParams.get('order_sn');
        return new Response(
          JSON.stringify({
            error: '',
            message: '',
            response: { tracking_number: orderSn === shpSn ? 'SPXVN-NEW-02' : '' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/orders/get')) {
        return new Response(
          JSON.stringify({
            code: '0',
            data: {
              countTotal: 1,
              orders: [
                {
                  order_id: lzdSn,
                  statuses: ['cancelled'],
                  price: '999',
                  created_at: new Date(futureCreateSec * 1000).toISOString(),
                  // updated_at omitted -> connector emits updatedAtIso: undefined
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/orders/items/get')) {
        return new Response(JSON.stringify({ code: '0', data: [{ order_id: lzdSn, order_items: [] }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ error: 'UNEXPECTED' }), { status: 400 });
    };

    const registry = new ConnectorRegistry();
    registry.register(new ShopeeConnector(mockFetch));
    registry.register(new LazadaOmsConnector(mockFetch));

    const reconciler = new CronReconcilerService();
    const report = await reconciler.runCycle({
      db: env.DB,
      bucket: r2.bucket,
      registry,
      masterEncryptionKey: MASTER_KEY,
    });

    assert.equal(report.errorCount, 0);
    assert.equal(report.totalOrdersSynced, 0);
    assert.equal(report.totalOrdersSkippedUnchanged, 0);
    assert.equal(report.totalOrdersSkippedMissingTimestamp, 2);
    assert.equal(r2.store.size, r2Before, 'Missing timestamp skip must not write to R2');

    for (const [sn, expectedAmount] of [
      [shpSn, 300000],
      [lzdSn, 450000],
    ] as const) {
      const orderRow = sqlite
        .prepare('SELECT status, total_amount FROM orders WHERE order_sn = ?')
        .get(sn) as { status: string; total_amount: number };
      assert.equal(orderRow.status, 'SHIPPED');
      assert.equal(orderRow.total_amount, expectedAmount);

      const ledger = sqlite
        .prepare('SELECT outcome, event_ts FROM order_event_ledger WHERE order_sn = ? ORDER BY created_at ASC')
        .all(sn) as Array<{ outcome: string; event_ts: number | null }>;
      assert.deepEqual(ledger.map((l) => l.outcome), ['APPLY_NEW', 'ACK_MISSING_TS_SKIPPED']);
      assert.equal(ledger[1].event_ts, null);
    }

    // -------------------------------------------------------------------------
    // CYCLE 2: Repeat cron cycle with identical missing-timestamp payload
    // Must suppress duplicate event_ledger writes (Rule: zero repeat spam)
    // -------------------------------------------------------------------------
    const report2 = await reconciler.runCycle({
      db: env.DB,
      bucket: r2.bucket,
      registry,
      masterEncryptionKey: MASTER_KEY,
    });

    assert.equal(report2.errorCount, 0);
    assert.equal(report2.totalOrdersSynced, 0);
    assert.equal(report2.totalOrdersSkippedMissingTimestamp, 2);

    for (const sn of [shpSn, lzdSn]) {
      const ledgerAfterCycle2 = sqlite
        .prepare('SELECT outcome FROM order_event_ledger WHERE order_sn = ? ORDER BY created_at ASC')
        .all(sn) as Array<{ outcome: string }>;
      assert.equal(
        ledgerAfterCycle2.length,
        2,
        `Repeat cron cycle with identical missing-timestamp payload must NOT append duplicate ledger row for ${sn}`
      );
      assert.deepEqual(ledgerAfterCycle2.map((l) => l.outcome), ['APPLY_NEW', 'ACK_MISSING_TS_SKIPPED']);
    }

    // -------------------------------------------------------------------------
    // CYCLE 3: Real update arrives with valid vendor timestamp (t3Sec > t2Sec)
    // Guarantees real vendor updates are NEVER lost
    // -------------------------------------------------------------------------
    const t3Sec = 1800003000;
    const mockFetchWithRealUpdate: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/api/v2/order/get_order_list')) {
        return new Response(
          JSON.stringify({ error: '', message: '', response: { more: false, order_list: [{ order_sn: shpSn }] } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/api/v2/order/get_order_detail')) {
        return new Response(
          JSON.stringify({
            error: '',
            message: '',
            response: {
              order_list: [
                {
                  order_sn: shpSn,
                  order_status: 'COMPLETED',
                  currency: 'VND',
                  total_amount: 300000,
                  create_time: futureCreateSec,
                  update_time: t3Sec, // Real valid timestamp!
                  item_list: [],
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/api/v2/logistics/get_tracking_number')) {
        const orderSn = new URL(url).searchParams.get('order_sn');
        return new Response(
          JSON.stringify({
            error: '',
            message: '',
            response: { tracking_number: orderSn === shpSn ? 'SPXVN-NEW-02' : '' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/orders/get')) {
        return new Response(
          JSON.stringify({
            code: '0',
            data: {
              countTotal: 1,
              orders: [
                {
                  order_id: lzdSn,
                  statuses: ['delivered'],
                  price: '450000',
                  created_at: new Date(futureCreateSec * 1000).toISOString(),
                  updated_at: new Date(t3Sec * 1000).toISOString(), // Real valid timestamp!
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/orders/items/get')) {
        return new Response(JSON.stringify({ code: '0', data: [{ order_id: lzdSn, order_items: [] }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ error: 'UNEXPECTED' }), { status: 400 });
    };

    const registryWithUpdate = new ConnectorRegistry();
    registryWithUpdate.register(new ShopeeConnector(mockFetchWithRealUpdate));
    registryWithUpdate.register(new LazadaOmsConnector(mockFetchWithRealUpdate));

    const report3 = await reconciler.runCycle({
      db: env.DB,
      bucket: r2.bucket,
      registry: registryWithUpdate,
      masterEncryptionKey: MASTER_KEY,
    });

    assert.equal(report3.errorCount, 0);
    assert.equal(report3.totalOrdersSynced, 2, 'Real valid timestamped updates must be applied');
    assert.equal(report3.totalOrdersSkippedMissingTimestamp, 0);

    const shpFinal = sqlite.prepare('SELECT status FROM orders WHERE order_sn = ?').get(shpSn) as { status: string };
    assert.equal(shpFinal.status, 'COMPLETED');
    const lzdFinal = sqlite.prepare('SELECT status FROM orders WHERE order_sn = ?').get(lzdSn) as { status: string };
    assert.equal(lzdFinal.status, 'DELIVERED');

    const shpLedger = sqlite
      .prepare('SELECT outcome, event_ts FROM order_event_ledger WHERE order_sn = ? ORDER BY created_at ASC')
      .all(shpSn) as Array<{ outcome: string; event_ts: number | null }>;
    assert.deepEqual(shpLedger.map((l) => l.outcome), ['APPLY_NEW', 'ACK_MISSING_TS_SKIPPED', 'APPLY_UPDATE']);
    assert.equal(shpLedger[2].event_ts, t3Sec * 1000);
  });

  it('TC-R38-CRON-04: Stale reordering, backward status regression (even at T3 > T2), and same-ts conflicting cron payload (ACK_CONFLICT_SKIPPED) fail closed and log ledger', async () => {
    const sqlite = buildR38Sqlite();
    const r2 = createR2();
    const env = createEnv(sqlite, r2.bucket);
    const credService = new ShopCredentialsService(MASTER_KEY);

    const shopId = 'SHP_R38_04';
    await seedShop(credService, env.DB, {
      id: 's_shp_04',
      channel: 'shopee',
      shopId,
      shopName: 'Shopee 04',
      partnerId: '2032909',
      partnerKey: 'shp_secret_04',
    });

    const t1 = 1800001000;
    const t2 = 1800002000;
    const t3 = 1800003000;
    const webhookUrl = 'https://omihub.api/api/webhooks/shopee';

    const orders = [
      { sn: 'SHP-STALE-04', status: 'SHIPPED', amount: 210000, tracking: 'TRK-STALE' },
      { sn: 'SHP-REGR-04', status: 'SHIPPED', amount: 220000, tracking: 'TRK-REGR' },
      { sn: 'SHP-CONF-04', status: 'SHIPPED', amount: 230000, tracking: 'TRK-CONF' },
    ];
    for (const o of orders) {
      const body = JSON.stringify({
        shop_id: shopId,
        code: 3,
        timestamp: t2,
        data: {
          ordersn: o.sn,
          status: o.status,
          update_time: t2,
          total_amount: o.amount,
          tracking_number: o.tracking,
        },
      });
      await app.fetch(
        new Request(webhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: signShopeeWebhook('shp_secret_04', webhookUrl, body) },
          body,
        }),
        env as any
      );
    }

    const r2Before = r2.store.size;
    const registry = new ConnectorRegistry();
    registry.register({
      manifest: {
        channelId: 'shopee',
        displayName: 'Shopee',
        category: 'marketplace',
        supportsWebhook: true,
        supportsInventoryPush: true,
        enabledByDefault: true,
      },
      async fetchOrders() {
        return {
          hasMore: false,
          orders: [
            // 1. Stale reordering (T1 < T2)
            {
              externalOrderId: 'SHP-STALE-04',
              channelId: 'shopee',
              shopId,
              status: 'READY_TO_SHIP',
              currency: 'VND',
              totalAmount: 210000,
              trackingNumber: 'TRK-STALE',
              createdAtIso: new Date(t1 * 1000).toISOString(),
              updatedAtIso: new Date(t1 * 1000).toISOString(),
              items: [],
            },
            // 2. Backward regression even at newer T3 > T2 (SHIPPED -> READY_TO_SHIP)
            {
              externalOrderId: 'SHP-REGR-04',
              channelId: 'shopee',
              shopId,
              status: 'READY_TO_SHIP',
              currency: 'VND',
              totalAmount: 220000,
              trackingNumber: 'TRK-REGR',
              createdAtIso: new Date(t1 * 1000).toISOString(),
              updatedAtIso: new Date(t3 * 1000).toISOString(),
              items: [],
            },
            // 3. Same-timestamp conflicting payload (T2 === T2, differing totalAmount & tracking)
            {
              externalOrderId: 'SHP-CONF-04',
              channelId: 'shopee',
              shopId,
              status: 'SHIPPED',
              currency: 'VND',
              totalAmount: 999999,
              trackingNumber: 'TRK-HACKED',
              createdAtIso: new Date(t1 * 1000).toISOString(),
              updatedAtIso: new Date(t2 * 1000).toISOString(),
              items: [],
            },
          ],
        };
      },
    } as any);

    const reconciler = new CronReconcilerService();
    const report = await reconciler.runCycle({
      db: env.DB,
      bucket: r2.bucket,
      registry,
      masterEncryptionKey: MASTER_KEY,
    });

    assert.equal(report.errorCount, 0);
    assert.equal(report.totalOrdersSynced, 0);
    assert.equal(report.totalOrdersSkippedUnchanged, 0);
    assert.equal(report.totalOrdersSkippedStale, 2, '1 stale + 1 regression');
    assert.equal(report.totalOrdersConflictSkipped, 1, '1 same-ts conflicting cron payload');
    assert.equal(r2.store.size, r2Before);

    const check = [
      ['SHP-STALE-04', 'SHIPPED', 210000, 'TRK-STALE', 'ACK_SKIPPED_STALE'],
      ['SHP-REGR-04', 'SHIPPED', 220000, 'TRK-REGR', 'ACK_SKIPPED_REGRESSION'],
      ['SHP-CONF-04', 'SHIPPED', 230000, 'TRK-CONF', 'ACK_CONFLICT_SKIPPED'],
    ] as const;

    for (const [sn, st, amt, trk, expectedOutcome] of check) {
      const row = sqlite
        .prepare('SELECT status, total_amount, tracking_number FROM orders WHERE order_sn = ?')
        .get(sn) as { status: string; total_amount: number; tracking_number: string };
      assert.equal(row.status, st);
      assert.equal(row.total_amount, amt);
      assert.equal(row.tracking_number, trk);

      const ledger = sqlite
        .prepare('SELECT outcome FROM order_event_ledger WHERE order_sn = ? ORDER BY created_at ASC')
        .all(sn) as Array<{ outcome: string }>;
      assert.deepEqual(ledger.map((l) => l.outcome), ['APPLY_NEW', expectedOutcome]);
    }
  });

  it('TC-R38-CRON-05: External webhooks STILL write order_event_ledger audit rows for duplicate, stale, conflict, regression, and missing-ts outcomes', async () => {
    const sqlite = buildR38Sqlite();
    const r2 = createR2();
    const env = createEnv(sqlite, r2.bucket);
    const credService = new ShopCredentialsService(MASTER_KEY);

    const shopId = 'LZD_R38_05';
    const appKey = '135731';
    const secret = 'lzd_secret_05';
    await seedShop(credService, env.DB, {
      id: 's_lzd_05',
      channel: 'lazada',
      shopId,
      shopName: 'Lazada 05',
      partnerId: appKey,
      partnerKey: secret,
    });

    const url = 'https://omihub.api/api/webhooks/lazada';
    const sn = 'LZD-EXT-AUDIT-05';
    const t1 = 1800001000;
    const t2 = 1800002000;
    const t3 = 1800003000;

    const sendLzdWebhook = async (payloadObj: Record<string, unknown>) => {
      const raw = JSON.stringify(payloadObj);
      const res = await app.fetch(
        new Request(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: signLazadaPush(secret, appKey, raw) },
          body: raw,
        }),
        env as any
      );
      assert.equal(res.status, 200);
      return ((await res.json()) as any).data;
    };

    // 1. Initial APPLY_NEW at T2
    const rApply = await sendLzdWebhook({
      seller_id: shopId,
      message_type: 0,
      data: { trade_order_id: sn, order_status: 'shipped', status_update_time: t2, price: 350000 },
    });
    assert.equal(rApply.action, 'APPLY_NEW');

    // 2. Identical external duplicate -> ACK_DUPLICATE, skippedUnchanged=true, ledger logged
    const rDup = await sendLzdWebhook({
      seller_id: shopId,
      message_type: 0,
      data: { trade_order_id: sn, order_status: 'shipped', status_update_time: t2, price: 350000 },
    });
    assert.equal(rDup.action, 'ACK_DUPLICATE');
    assert.equal(rDup.skippedUnchanged, true);

    // 3. Stale external webhook (T1 < T2) -> ACK_SKIPPED_STALE, skippedUnchanged=false, ledger logged
    const rStale = await sendLzdWebhook({
      seller_id: shopId,
      message_type: 0,
      data: { trade_order_id: sn, order_status: 'ready_to_ship', status_update_time: t1, price: 350000 },
    });
    assert.equal(rStale.action, 'ACK_SKIPPED_STALE');
    assert.equal(rStale.skippedStale, true);
    assert.equal(rStale.skippedUnchanged, false);

    // 4. Same-ts different-hash external webhook -> ACK_CONFLICT_SKIPPED, conflictFlagged=true, skippedUnchanged=false, ledger logged
    const rConflict = await sendLzdWebhook({
      seller_id: shopId,
      message_type: 0,
      data: { trade_order_id: sn, order_status: 'shipped', status_update_time: t2, price: 350000, note: 'different-raw-payload' },
    });
    assert.equal(rConflict.action, 'ACK_CONFLICT_SKIPPED');
    assert.equal(rConflict.conflictFlagged, true);
    assert.equal(rConflict.skippedUnchanged, false);

    // 5. Backward regression external webhook (T3 > T2) -> ACK_SKIPPED_REGRESSION, skippedUnchanged=false, ledger logged
    const rReg = await sendLzdWebhook({
      seller_id: shopId,
      message_type: 0,
      data: { trade_order_id: sn, order_status: 'ready_to_ship', status_update_time: t3, price: 350000 },
    });
    assert.equal(rReg.action, 'ACK_SKIPPED_REGRESSION');
    assert.equal(rReg.skippedStale, true);
    assert.equal(rReg.skippedUnchanged, false);

    // 6. Missing timestamp external webhook -> ACK_MISSING_TS_SKIPPED, skippedUnchanged=false, ledger logged
    const rMissing = await sendLzdWebhook({
      seller_id: shopId,
      message_type: 0,
      data: { trade_order_id: sn, order_status: 'cancelled', status_update_time: 0 },
    });
    assert.equal(rMissing.action, 'ACK_MISSING_TS_SKIPPED');
    assert.equal(rMissing.skippedStale, true);
    assert.equal(rMissing.skippedUnchanged, false);

    assert.equal(r2.store.size, 1, 'Only initial APPLY_NEW writes to R2');
    const ledger = sqlite
      .prepare('SELECT outcome FROM order_event_ledger WHERE order_sn = ? ORDER BY rowid ASC')
      .all(sn) as Array<{ outcome: string }>;
    assert.deepEqual(
      ledger.map((l) => l.outcome),
      [
        'APPLY_NEW',
        'ACK_DUPLICATE',
        'ACK_SKIPPED_STALE',
        'ACK_CONFLICT_SKIPPED',
        'ACK_SKIPPED_REGRESSION',
        'ACK_MISSING_TS_SKIPPED',
      ]
    );
  });

  it('TC-R38-CRON-06: Scale test — 50 orders x 144 cron cycles writes 0 order/item/cursor/ledger rows and 0 R2 puts across Cycles 2..144 (vs 7,150 R36 ledger inserts)', async () => {
    const sqlite = buildR38Sqlite();
    const r2 = createR2();
    let r2PutCount = 0;
    const origPut = r2.bucket.put.bind(r2.bucket);
    r2.bucket.put = (async (...args: unknown[]) => {
      r2PutCount++;
      return (origPut as (...a: unknown[]) => Promise<unknown>)(...args);
    }) as R2Bucket['put'];

    const env = createEnv(sqlite, r2.bucket);
    const credService = new ShopCredentialsService(MASTER_KEY);
    const shopId = 'SHP_R38_SCALE';
    await seedShop(credService, env.DB, {
      id: 's_shp_scale',
      channel: 'shopee',
      shopId,
      shopName: 'Shopee Scale 50',
      partnerId: '2032909',
      partnerKey: 'shp_secret_scale',
    });

    const baseTsSec = 1800000000;
    const fiftyOrders = Array.from({ length: 50 }, (_, idx) => {
      const tsIso = new Date((baseTsSec + idx * 10) * 1000).toISOString();
      return {
        externalOrderId: `SCALE-ORD-${String(idx + 1).padStart(3, '0')}`,
        channelId: 'shopee',
        shopId,
        status: idx % 2 === 0 ? 'READY_TO_SHIP' : 'SHIPPED',
        currency: 'VND',
        totalAmount: 100000 + idx * 1000,
        trackingNumber: `SPXVN-SCALE-${idx + 1}`,
        shippingCarrier: 'SPX Express',
        createdAtIso: tsIso,
        updatedAtIso: tsIso,
        items: [
          {
            externalItemId: `item_${idx + 1}`,
            externalSku: `SKU-SCALE-${idx + 1}`,
            itemName: `Sản phẩm Scale ${idx + 1}`,
            quantity: 1,
            unitPrice: 100000 + idx * 1000,
          },
        ],
      };
    });

    const registry = new ConnectorRegistry();
    registry.register({
      manifest: {
        channelId: 'shopee',
        displayName: 'Shopee',
        category: 'marketplace',
        supportsWebhook: true,
        supportsInventoryPush: true,
        enabledByDefault: true,
      },
      async fetchOrders() {
        return { orders: fiftyOrders, hasMore: false };
      },
    } as any);

    const reconciler = new CronReconcilerService();

    // Cycle 1: inserts all 50 orders + 50 items + 50 cursors + 50 APPLY_NEW ledger rows + 50 R2 objects
    const cycle1 = await reconciler.runCycle({
      db: env.DB,
      bucket: r2.bucket,
      registry,
      masterEncryptionKey: MASTER_KEY,
    });
    assert.equal(cycle1.totalOrdersSynced, 50);
    assert.equal(cycle1.totalOrdersSkippedUnchanged, 0);
    assert.equal(cycle1.errorCount, 0);

    const ordersAfterC1 = getCount(sqlite, 'orders');
    const itemsAfterC1 = getCount(sqlite, 'order_items');
    const cursorsAfterC1 = getCount(sqlite, 'order_event_cursors');
    const ledgerAfterC1 = getCount(sqlite, 'order_event_ledger');
    const auditAfterC1 = getCount(sqlite, 'audit_logs');
    const totalChangesAfterC1 = getTotalChanges(sqlite);
    const r2PutsAfterC1 = r2PutCount;

    assert.equal(ordersAfterC1, 50);
    assert.equal(itemsAfterC1, 50);
    assert.equal(cursorsAfterC1, 50);
    assert.equal(ledgerAfterC1, 50);
    assert.equal(r2PutsAfterC1, 50);

    // Cycles 2..144 (143 repeat cycles = 7,150 unchanged order evaluations)
    let repeatSynced = 0;
    let repeatSkippedUnchanged = 0;
    let repeatStale = 0;
    let repeatMissingTs = 0;
    let repeatConflicts = 0;
    let repeatErrors = 0;

    for (let cycle = 2; cycle <= 144; cycle++) {
      const report = await reconciler.runCycle({
        db: env.DB,
        bucket: r2.bucket,
        registry,
        masterEncryptionKey: MASTER_KEY,
      });
      repeatSynced += report.totalOrdersSynced;
      repeatSkippedUnchanged += report.totalOrdersSkippedUnchanged ?? 0;
      repeatStale += report.totalOrdersSkippedStale ?? 0;
      repeatMissingTs += report.totalOrdersSkippedMissingTimestamp ?? 0;
      repeatConflicts += report.totalOrdersConflictSkipped ?? 0;
      repeatErrors += report.errorCount;
    }

    assert.equal(repeatSynced, 0);
    assert.equal(repeatSkippedUnchanged, 50 * 143);
    assert.equal(repeatStale, 0);
    assert.equal(repeatMissingTs, 0);
    assert.equal(repeatConflicts, 0);
    assert.equal(repeatErrors, 0);

    // Real SQLite row deltas across Cycles 2..144:
    const ordersDelta = getCount(sqlite, 'orders') - ordersAfterC1;
    const itemsDelta = getCount(sqlite, 'order_items') - itemsAfterC1;
    const cursorsDelta = getCount(sqlite, 'order_event_cursors') - cursorsAfterC1;
    const ledgerDelta = getCount(sqlite, 'order_event_ledger') - ledgerAfterC1;
    const auditDelta = getCount(sqlite, 'audit_logs') - auditAfterC1;
    const r2PutsDelta = r2PutCount - r2PutsAfterC1;
    const sqliteTotalChangesDelta = getTotalChanges(sqlite) - totalChangesAfterC1;

    assert.equal(ordersDelta, 0, 'Cycles 2..144 must produce 0 orders mutations');
    assert.equal(itemsDelta, 0, 'Cycles 2..144 must produce 0 order_items mutations');
    assert.equal(cursorsDelta, 0, 'Cycles 2..144 must produce 0 order_event_cursors mutations');
    assert.equal(ledgerDelta, 0, 'Cycles 2..144 must produce 0 order_event_ledger inserts (vs 7,150 in R36)');
    assert.equal(r2PutsDelta, 0, 'Cycles 2..144 must produce 0 R2 puts');
    assert.equal(auditDelta, 143, 'Exactly 1 CRON_RECONCILE_SUMMARY audit row per cycle');
    assert.equal(
      sqliteTotalChangesDelta,
      143,
      'SELECT total_changes() delta across 143 repeat cycles must equal ONLY the 143 CRON_RECONCILE_SUMMARY inserts (0 order/item/cursor/ledger writes)'
    );
  });

  it('TC-R38-CRON-07: Repeated order IDs in same page, cross-shop ORDER_TENANT_COLLISION per-order isolation, and shop-level fetchOrders partial failure isolation', async () => {
    const sqlite = buildR38Sqlite();
    const r2 = createR2();
    const env = createEnv(sqlite, r2.bucket);
    const credService = new ShopCredentialsService(MASTER_KEY);

    await seedShop(credService, env.DB, {
      id: 's_a',
      channel: 'shopee',
      shopId: 'SHOP_A',
      shopName: 'Shop A',
      partnerId: '2032909',
      partnerKey: 'key_a',
    });
    await seedShop(credService, env.DB, {
      id: 's_b',
      channel: 'lazada',
      shopId: 'SHOP_B',
      shopName: 'Shop B',
      partnerId: '135731',
      partnerKey: 'key_b',
    });
    await seedShop(credService, env.DB, {
      id: 's_c',
      channel: 'shopee',
      shopId: 'SHOP_C',
      shopName: 'Shop C Failing',
      partnerId: '2032909',
      partnerKey: 'key_c',
    });

    const t1Iso = new Date(1800001000 * 1000).toISOString();
    const t2Iso = new Date(1800002000 * 1000).toISOString();

    const registry = new ConnectorRegistry();
    registry.register({
      manifest: {
        channelId: 'shopee',
        displayName: 'Shopee',
        category: 'marketplace',
        supportsWebhook: true,
        supportsInventoryPush: true,
        enabledByDefault: true,
      },
      async fetchOrders(auth: { shopId: string }) {
        if (auth.shopId === 'SHOP_C') {
          throw new Error('SHOPEE_UPSTREAM_503: Temporary gateway timeout');
        }
        // Shop A returns:
        // - SHARED-SN-999 (owned by Shop A)
        // - PAGE-DUP-01 repeated 4 times in same page: T1(READY) -> T1(READY repeat) -> T2(SHIPPED) -> T1(stale READY)
        return {
          hasMore: false,
          orders: [
            {
              externalOrderId: 'SHARED-SN-999',
              channelId: 'shopee',
              shopId: 'SHOP_A',
              status: 'SHIPPED',
              currency: 'VND',
              totalAmount: 500000,
              createdAtIso: t1Iso,
              updatedAtIso: t2Iso,
              items: [],
            },
            {
              externalOrderId: 'PAGE-DUP-01',
              channelId: 'shopee',
              shopId: 'SHOP_A',
              status: 'READY_TO_SHIP',
              currency: 'VND',
              totalAmount: 180000,
              createdAtIso: t1Iso,
              updatedAtIso: t1Iso,
              items: [],
            },
            {
              externalOrderId: 'PAGE-DUP-01',
              channelId: 'shopee',
              shopId: 'SHOP_A',
              status: 'READY_TO_SHIP',
              currency: 'VND',
              totalAmount: 180000,
              createdAtIso: t1Iso,
              updatedAtIso: t1Iso,
              items: [],
            },
            {
              externalOrderId: 'PAGE-DUP-01',
              channelId: 'shopee',
              shopId: 'SHOP_A',
              status: 'SHIPPED',
              currency: 'VND',
              totalAmount: 180000,
              createdAtIso: t1Iso,
              updatedAtIso: t2Iso,
              items: [],
            },
            {
              externalOrderId: 'PAGE-DUP-01',
              channelId: 'shopee',
              shopId: 'SHOP_A',
              status: 'READY_TO_SHIP',
              currency: 'VND',
              totalAmount: 180000,
              createdAtIso: t1Iso,
              updatedAtIso: t1Iso,
              items: [],
            },
          ],
        };
      },
    } as any);

    registry.register({
      manifest: {
        channelId: 'lazada',
        displayName: 'Lazada',
        category: 'marketplace',
        supportsWebhook: true,
        supportsInventoryPush: true,
        enabledByDefault: true,
      },
      async fetchOrders() {
        // Shop B returns valid order before AND after colliding SHARED-SN-999
        return {
          hasMore: false,
          orders: [
            {
              externalOrderId: 'SHOPB-OK-01',
              channelId: 'lazada',
              shopId: 'SHOP_B',
              status: 'READY_TO_SHIP',
              currency: 'VND',
              totalAmount: 240000,
              createdAtIso: t1Iso,
              updatedAtIso: t1Iso,
              items: [],
            },
            {
              externalOrderId: 'SHARED-SN-999',
              channelId: 'lazada',
              shopId: 'SHOP_B',
              status: 'CANCELLED',
              currency: 'VND',
              totalAmount: 999999,
              createdAtIso: t2Iso,
              updatedAtIso: t2Iso,
              items: [],
            },
            {
              externalOrderId: 'SHOPB-OK-02',
              channelId: 'lazada',
              shopId: 'SHOP_B',
              status: 'SHIPPED',
              currency: 'VND',
              totalAmount: 360000,
              createdAtIso: t2Iso,
              updatedAtIso: t2Iso,
              items: [],
            },
          ],
        };
      },
    } as any);

    const reconciler = new CronReconcilerService();
    const report = await reconciler.runCycle({
      db: env.DB,
      bucket: r2.bucket,
      registry,
      masterEncryptionKey: MASTER_KEY,
    });

    assert.equal(report.totalShopsProcessed, 3);
    assert.equal(report.errorCount, 2, 'Shop B (1 order collision) + Shop C (fetchOrders error)');
    assert.equal(report.totalOrdersSynced, 5, 'Shop A (1 shared + 2 page-dup transitions) + Shop B (2 valid orders)');
    assert.equal(report.totalOrdersSkippedUnchanged, 1);
    assert.equal(report.totalOrdersSkippedStale, 1);

    const outcomeA = report.outcomes.find((o) => o.shopId === 'SHOP_A')!;
    const outcomeB = report.outcomes.find((o) => o.shopId === 'SHOP_B')!;
    const outcomeC = report.outcomes.find((o) => o.shopId === 'SHOP_C')!;

    assert.equal(outcomeA.status, 'OK');
    assert.equal(outcomeA.ordersSyncedCount, 3);
    assert.equal(outcomeA.ordersSkippedUnchangedCount, 1);
    assert.equal(outcomeA.ordersSkippedStaleCount, 1);
    assert.equal(outcomeA.ordersFailedCount, 0);

    assert.equal(outcomeB.status, 'ERROR');
    assert.equal(outcomeB.ordersFailedCount, 1);
    assert.equal(outcomeB.ordersSyncedCount, 2, 'Valid Shop B orders before & after collision MUST still sync');
    assert.match(String(outcomeB.error), /ORDER_TENANT_COLLISION/);

    assert.equal(outcomeC.status, 'ERROR');
    assert.equal(outcomeC.ordersSyncedCount, 0);
    assert.match(String(outcomeC.error), /SHOPEE_UPSTREAM_503/);

    // Verify D1 state:
    // 1. SHARED-SN-999 strictly belongs to SHOP_A with original SHIPPED / 500000
    const sharedRow = sqlite
      .prepare('SELECT shop_id, channel, status, total_amount FROM orders WHERE order_sn = ?')
      .get('SHARED-SN-999') as { shop_id: string; channel: string; status: string; total_amount: number };
    assert.equal(sharedRow.shop_id, 'SHOP_A');
    assert.equal(sharedRow.channel, 'shopee');
    assert.equal(sharedRow.status, 'SHIPPED');
    assert.equal(sharedRow.total_amount, 500000);

    // 2. PAGE-DUP-01 settled at SHIPPED with exact ledger ['APPLY_NEW', 'APPLY_UPDATE', 'ACK_SKIPPED_STALE'] (0 repeat ledger row!)
    const pageDupRow = sqlite.prepare('SELECT status FROM orders WHERE order_sn = ?').get('PAGE-DUP-01') as { status: string };
    assert.equal(pageDupRow.status, 'SHIPPED');
    const pageDupLedger = sqlite
      .prepare('SELECT outcome FROM order_event_ledger WHERE order_sn = ? ORDER BY rowid ASC')
      .all('PAGE-DUP-01') as Array<{ outcome: string }>;
    assert.deepEqual(pageDupLedger.map((l) => l.outcome), ['APPLY_NEW', 'APPLY_UPDATE', 'ACK_SKIPPED_STALE']);

    // 3. Both valid Shop B orders persisted cleanly
    for (const okSn of ['SHOPB-OK-01', 'SHOPB-OK-02']) {
      const bRow = sqlite.prepare('SELECT shop_id, channel FROM orders WHERE order_sn = ?').get(okSn) as any;
      assert.equal(bRow.shop_id, 'SHOP_B');
      assert.equal(bRow.channel, 'lazada');
    }
  });
});
