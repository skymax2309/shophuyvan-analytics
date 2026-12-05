import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createHmac, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';

import { ShopeeConnector } from '../../services/app/src/modules/channels/shopee/shopee.connector.ts';
import { CronReconcilerService } from '../../services/app/src/modules/ops/cron-reconciler.service.ts';
import { ConnectorRegistry } from '../../services/app/src/core/connector-registry.ts';
import { encryptSecret } from '../../services/app/src/core/crypto-vault.ts';
import {
  getTikTokReconciliationSummary,
  loadTikTokOrderSyncState,
  recordTikTokFinanceReconcileOutcome,
  recordTikTokOrderBatchProgress,
  selectMissingTikTokFinanceOrderSns,
} from '../../services/app/src/modules/channels/tiktok/tiktok-reconciliation.service.ts';
import {
  readFinanceViaAuthorizedSession,
  readOrdersViaAuthorizedSession,
} from '../../services/app/src/modules/channels/tiktok/tiktok-seller-endpoint-reader.mjs';
import {
  createTikTokInternalBridgeRoutes,
} from '../../services/app/src/modules/channels/tiktok/tiktok-bridge.routes.ts';
import { TikTokBridgeService } from '../../services/app/src/modules/channels/tiktok/tiktok-bridge.service.ts';
import { WebhookIngestionService } from '../../services/app/src/modules/channels/webhook-ingestion.service.ts';
import { AnalyticsService } from '../../services/app/src/modules/analytics/analytics.service.ts';
import { createDefaultChromeController } from '../../services/app/src/modules/channels/tiktok/tiktok-local-launcher.mjs';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';

function buildFullSqliteDb() {
  const sqlite = new DatabaseSync(':memory:');
  const migrationsDir = path.resolve(import.meta.dirname, '../../services/app/migrations');
  for (const f of fs.readdirSync(migrationsDir).filter((x) => x.endsWith('.sql')).sort()) {
    sqlite.exec(fs.readFileSync(path.join(migrationsDir, f), 'utf8'));
  }
  return sqlite;
}

describe('R39 Slice S1: Self-Healing Multi-Channel Watermarks, Subrequest Budget & Targeted TikTok Finance', () => {
  it('TC-S1-01: ShopeeConnector skips unarranged READY_TO_SHIP tracking lookups & CronReconcilerService rotates shops and recovers gaps >24h', async () => {
    const calledUrls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = input.toString();
      calledUrls.push(url);
      if (url.includes('/api/v2/order/get_order_list')) {
        return new Response(
          JSON.stringify({
            response: {
              more: false,
              next_cursor: '',
              order_list: [
                { order_sn: 'SP_RTS_UNARRANGED' },
                { order_sn: 'SP_PROCESSED_1' },
                { order_sn: 'SP_SHIPPED_2' },
                { order_sn: 'SP_COMPLETED_3' },
              ],
            },
          }),
          { status: 200 }
        );
      }
      if (url.includes('/api/v2/order/get_order_detail')) {
        return new Response(
          JSON.stringify({
            response: {
              order_list: [
                {
                  order_sn: 'SP_RTS_UNARRANGED',
                  order_status: 'READY_TO_SHIP',
                  total_amount: 100000,
                  currency: 'VND',
                  create_time: 1796400000,
                  update_time: 1796400000,
                  package_list: [],
                  item_list: [{ item_id: 1, model_id: 1, model_sku: 'SKU1', item_name: 'Item 1', model_quantity_purchased: 1, model_discounted_price: 100000 }],
                },
                {
                  order_sn: 'SP_PROCESSED_1',
                  order_status: 'PROCESSED',
                  total_amount: 100000,
                  currency: 'VND',
                  create_time: 1796400000,
                  update_time: 1796400000,
                  package_list: [{ package_number: 'PKG_1', shipping_carrier: 'SPX' }],
                  item_list: [{ item_id: 2, model_id: 2, model_sku: 'SKU2', item_name: 'Item 2', model_quantity_purchased: 1, model_discounted_price: 100000 }],
                },
                {
                  order_sn: 'SP_SHIPPED_2',
                  order_status: 'SHIPPED',
                  total_amount: 100000,
                  currency: 'VND',
                  create_time: 1796400000,
                  update_time: 1796400000,
                  package_list: [{ package_number: 'PKG_2', shipping_carrier: 'SPX' }],
                  item_list: [{ item_id: 3, model_id: 3, model_sku: 'SKU3', item_name: 'Item 3', model_quantity_purchased: 1, model_discounted_price: 100000 }],
                },
                {
                  order_sn: 'SP_COMPLETED_3',
                  order_status: 'COMPLETED',
                  total_amount: 100000,
                  currency: 'VND',
                  create_time: 1796400000,
                  update_time: 1796400000,
                  package_list: [{ package_number: 'PKG_3', shipping_carrier: 'SPX' }],
                  item_list: [{ item_id: 4, model_id: 4, model_sku: 'SKU4', item_name: 'Item 4', model_quantity_purchased: 1, model_discounted_price: 100000 }],
                },
              ],
            },
          }),
          { status: 200 }
        );
      }
      if (url.includes('/api/v2/logistics/get_tracking_number')) {
        const u = new URL(url);
        const sn = u.searchParams.get('order_sn');
        return new Response(JSON.stringify({ response: { tracking_number: `TRK_${sn}` } }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    };

    const connector = new ShopeeConnector(mockFetch, async () => {});
    const authCtx = {
      tenantId: 'ten_1',
      channelId: 'shopee',
      shopId: '178449745',
      credentials: { channelId: 'shopee', shopId: '178449745', environment: 'live', partnerId: '2032909', partnerKey: 'test_partner_key' },
      tokens: { accessToken: 'tok_1', refreshToken: 'ref_1', expireAtEpochMs: Date.now() + 3600_000 },
    } as any;

    const page = await connector.fetchOrders(authCtx, {
      sinceIso: new Date(Date.now() - 3600_000).toISOString(),
      maxTrackingLookups: 2,
      skipUnarrangedReadyToShipTracking: true,
    });
    assert.equal(page.orders.length, 4);
    const trackingCalls = calledUrls.filter((u) => u.includes('/api/v2/logistics/get_tracking_number'));
    assert.equal(trackingCalls.length, 2, 'Must cap tracking calls to maxTrackingLookups=2');
    assert.ok(!trackingCalls.some((u) => u.includes('SP_RTS_UNARRANGED')), 'Must skip unarranged READY_TO_SHIP order');
    assert.equal(page.upstreamSubrequestsUsed, 4, '1 list + 1 detail + 2 tracking = 4 upstream subrequests');

    // Verify CronReconcilerService shop rotation, >24h watermark catchup, 30d finance preset & failure detail log
    const sqlite = buildFullSqliteDb();
    try {
      const d1 = createD1(sqlite);
      const bucket = createR2();
      const masterKey = '0123456789abcdef0123456789abcdef';
      const now = Date.now();
      const encKey = await encryptSecret('partner_key_secret_123456', masterKey);
      const encTok = await encryptSecret('access_token_123456', masterKey);
      const encRef = await encryptSecret('refresh_token_123456', masterKey);

      for (const [id, shopId, ch, name] of [
        ['sh_1', '10001', 'shopee', 'Shop One'],
        ['sh_2', '10002', 'shopee', 'Shop Two'],
      ] as const) {
        sqlite.prepare(
          `INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, environment, partner_id, partner_key, access_token, refresh_token, token_expire_at, sync_orders, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'ACTIVE', 'live', '2032909', ?, ?, ?, ?, 1, ?, ?)`
        ).run(id, ch, shopId, name, encKey, encTok, encRef, now + 86_400_000, now, now);
      }
      // Seed Shop Two with a 4-day-old watermark so Cron widens sinceIso beyond 24h!
      const fourDaysAgoMs = now - 4 * 24 * 60 * 60 * 1000;
      sqlite.prepare(
        `INSERT INTO system_auth_settings (key, value, updated_at) VALUES (?, ?, ?)`
      ).run('cron_order_watermark::shopee::10002', String(fourDaysAgoMs), fourDaysAgoMs);

      const seenShopOrderPerCycle: string[][] = [];
      const seenSinceByCycle: Array<Map<string, string>> = [];
      const seenFinancePresets: string[] = [];

      const reg = new ConnectorRegistry();
      reg.register({
        manifest: { channelId: 'shopee', displayName: 'Shopee', category: 'marketplace', supportsWebhook: true, supportsInventoryPush: true, enabledByDefault: true },
        async fetchOrders(auth: any, filter: any) {
          seenShopOrderPerCycle.at(-1)?.push(auth.shopId);
          seenSinceByCycle.at(-1)?.set(auth.shopId, String(filter.sinceIso || ''));
          return { orders: [], hasMore: false, upstreamSubrequestsUsed: 1 };
        },
        async arrangeShipment() { return { success: true, orderSn: '', trackingNumber: '', carrier: '', labelAvailable: false }; },
        async pushInventory() { return { successCount: 0, failedCount: 0 }; },
        async healthCheck() { return { channelId: 'shopee', healthy: true, checkedAtIso: new Date().toISOString() }; },
      } as any);

      const mockFinSvc = {
        async syncShopFinance(_db: any, p: any) {
          seenFinancePresets.push(String(p.preset || ''));
          return {
            shopId: p.shopId, channel: p.channel, syncStatus: 'OK', authority: 'GRANTED',
            syncedCount: 0, replayedCount: 0, observationCount: 0, skippedUnsettledCount: 0,
            skippedMissingOrderCount: 0, missingPermissions: [], blockers: [],
          };
        },
      } as any;

      const cron = new CronReconcilerService();
      seenShopOrderPerCycle.push([]);
      seenSinceByCycle.push(new Map());
      await cron.runCycle({ db: d1, bucket, registry: reg, masterEncryptionKey: masterKey, financeSyncService: mockFinSvc });
      seenShopOrderPerCycle.push([]);
      seenSinceByCycle.push(new Map());
      await cron.runCycle({ db: d1, bucket, registry: reg, masterEncryptionKey: masterKey, financeSyncService: mockFinSvc });

      assert.deepEqual(seenShopOrderPerCycle[0], ['10001', '10002']);
      assert.deepEqual(seenShopOrderPerCycle[1], ['10002', '10001'], 'Second cycle must rotate start shop round-robin');
      assert.ok(seenFinancePresets.every((p) => p === '30d'), 'Cron finance sync must widen window to 30d for late COD settlements');

      const shop2Cycle1SinceMs = Date.parse(seenSinceByCycle[0]?.get('10002') || '');
      const shop2Cycle2SinceMs = Date.parse(seenSinceByCycle[1]?.get('10002') || '');
      assert.ok(now - shop2Cycle1SinceMs >= 3.9 * 24 * 60 * 60 * 1000, 'Shop 2 cycle-1 catch-up sinceIso must recover the 4-day outage gap');
      assert.ok(shop2Cycle2SinceMs > shop2Cycle1SinceMs, 'Shop 2 cycle-2 sinceIso must advance after watermark update');
      const updatedWm = sqlite.prepare("SELECT value FROM system_auth_settings WHERE key = 'cron_order_watermark::shopee::10002'").get() as any;
      assert.ok(Number(updatedWm?.value) > fourDaysAgoMs, 'Cron must advance per-shop watermark after clean cycle');
    } finally {
      sqlite.close();
    }
  });

  it('TC-S1-02: tiktok-reconciliation.service selects missing finance orders via indexed queries, enforces 6h cooldown & tracks backfill cursors', async () => {
    const sqlite = buildFullSqliteDb();
    try {
      const d1 = createD1(sqlite);
      const shopId = '7494533412491856679';
      const now = 1796500000000;

      sqlite.prepare(
        `INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, created_at, updated_at) VALUES ('sh_tt', 'tiktok', ?, 'Shop Huy Van', 'VERIFIED', ?, ?)`
      ).run(shopId, now, now);

      // Seed 3 orders: ORD_SETTLED (has actual_income_vnd), ORD_MISSING_1 (no fin row), ORD_MISSING_2 (ESTIMATED only, null actual_income_vnd)
      for (const [id, sn, st, ts] of [
        ['o1', 'TT_SETTLED_1', 'COMPLETED', now - 1000],
        ['o2', 'TT_MISS_1', 'COMPLETED', now - 2000],
        ['o3', 'TT_MISS_2', 'DELIVERED', now - 3000],
        ['o4', 'TT_CANCEL_1', 'CANCELLED', now - 4000],
      ] as const) {
        sqlite.prepare(
          `INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at)
           VALUES (?, ?, ?, 'tiktok', ?, 'DA_GIAO_HANG', 150000, 'VND', ?, ?)`
        ).run(id, shopId, sn, st, ts, ts);
      }

      const analyticsSvc = new AnalyticsService();
      await analyticsSvc.recordSourceSettlementEvent(d1, {
        channel: 'tiktok',
        shopId,
        orderSn: 'TT_SETTLED_1',
        sourceEventId: 'tiktok_stmt_9988776655443322',
        sourceDigest: 'a'.repeat(64),
        sourceRef: 'tiktok_settlement:9988776655443322',
        eventKind: 'INITIAL_SETTLEMENT',
        amountVnd: 130000,
        occurredAt: now - 1000,
        expectedRevision: 0,
        scopeShopIds: [shopId],
      });
      sqlite.prepare(
        `INSERT INTO order_financials (order_sn, shop_id, channel, settlement_status, gmv_amount, actual_income_vnd, finance_revision, updated_at)
         VALUES ('TT_MISS_2', ?, 'tiktok', 'ESTIMATED', 150000, NULL, 0, ?)`
      ).run(shopId, now);

      const sel1 = await selectMissingTikTokFinanceOrderSns(d1, shopId, { limit: 15, now });
      assert.deepEqual(sel1.targetOrderSns, ['TT_MISS_1', 'TT_MISS_2']);

      // Mark TT_MISS_2 as unsettled -> cooldown skips it on next pass until settled or 6h expires
      await recordTikTokFinanceReconcileOutcome(d1, shopId, {
        settledOrderSns: ['TT_MISS_1'],
        unsettledOrderSns: ['TT_MISS_2'],
        remainingMissingCount: 1,
        now,
      });

      const sel2 = await selectMissingTikTokFinanceOrderSns(d1, shopId, { limit: 15, now: now + 60_000 });
      assert.deepEqual(sel2.targetOrderSns, ['TT_MISS_1'], 'TT_MISS_2 must stay in 6h cooldown while TT_MISS_1 stays eligible until actual_income_vnd is written');

      const selAfterCooldown = await selectMissingTikTokFinanceOrderSns(d1, shopId, { limit: 15, now: now + 7 * 60 * 60 * 1000 });
      assert.deepEqual(selAfterCooldown.targetOrderSns, ['TT_MISS_1', 'TT_MISS_2'], 'Cooldown expires cleanly after 6h');

      // Backfill progress + unmapped tuple diagnostics
      await recordTikTokOrderBatchProgress(d1, shopId, {
        mode: 'BACKFILL',
        startOffset: 100,
        fetchedCount: 100,
        hasMore: true,
        sellerReportedTotalCount: 4431,
        blockedOrders: [{ orderSn: '58750000123456', reason: 'PROVIDER_STATUS_UNVERIFIED', tupleKey: '101:99:199' }],
        now,
      });
      const st = await loadTikTokOrderSyncState(d1, shopId);
      assert.equal(st.backfillOffset, 200);
      assert.equal(st.backfillComplete, false);
      assert.equal(st.sellerReportedTotalCount, 4431);
      assert.equal(st.lastBlockedTuples[0]?.tupleKey, '101:99:199');
      assert.equal(st.lastBlockedTuples[0]?.count, 1);

      const summary = await getTikTokReconciliationSummary(d1, shopId, now);
      assert.equal(summary.d1OrdersCount, 4);
      assert.equal(summary.backfillOffset, 200);
    } finally {
      sqlite.close();
    }
  });

  it('TC-S1-03: readOrdersViaAuthorizedSession supports startOffset backfill & readFinanceViaAuthorizedSession supports targeted reference_id lookups', async () => {
    const shopId = '7494533412491856679';
    const orderReqs: any[] = [];
    const orderRes = await readOrdersViaAuthorizedSession(
      async ({ path: reqPath, body }) => {
        if (reqPath.includes('get_all_sellers')) {
          return {
            status: 200,
            origin: 'https://seller-vn.tiktok.com',
            path: reqPath,
            data: { code: 0, data: { sellers_data: { s1: { global_seller: { seller_map: [{ seller_id: shopId, region: 'VN', shop_name: 'Shop Huy Van', is_visible: true }] } } } } },
          };
        }
        const parsedBody = JSON.parse(String(body));
        orderReqs.push(parsedBody);
        return {
          status: 200,
          origin: 'https://seller-vn.tiktok.com',
          path: reqPath,
          data: {
            code: 0,
            data: {
              total_count: 250,
              has_more: true,
              next_cursor_token: 'cur_2',
              main_orders: [
                {
                  main_order_id: '587111222333444',
                  trade_order_module: { create_time: '1793000000', update_time: '1793001000', pay_method: 'COD' },
                  order_status_module: [{ order_line_id: 'l1', main_order_status: 103, main_sub_order_status: 0, sku_display_status: 130 }],
                  fulfillment_module: [{ fulfillment_status_v2: 17000 }],
                  delivery_module: [],
                  sku_module: [{ sku_id: '11', product_id: '22', seller_sku_name: 'SKU_HIST', product_name: 'Prod Hist', sku_name: 'S1', quantity: 1, sku_unit_price: { price_val: '100000', currency: 'VND' }, sku_total_price: { price_val: '100000', currency: 'VND' } }],
                },
              ],
            },
          },
        };
      },
      { expectedShopId: shopId, maxPages: 1, maxOrders: 50, startOffset: 100, sleepFn: async () => {} }
    );
    assert.equal(orderReqs[0].offset, 100);
    assert.equal(orderReqs[0].count, 50);
    assert.equal(orderRes.startOffset, 100);
    assert.equal(orderRes.nextOffset, 101);

    // Targeted finance read: 1 settled order + 1 unsettled order, zero fulfillment/order/get calls
    const finPaths: string[] = [];
    const finRes = await readFinanceViaAuthorizedSession(
      async ({ path: reqPath }) => {
        finPaths.push(reqPath);
        if (reqPath.includes('get_all_sellers')) {
          return { status: 200, data: { code: 0, data: { sellers_data: { s1: { global_seller: { seller_map: [{ seller_id: shopId, region: 'VN', shop_name: 'Shop Huy Van', is_visible: true }] } } } } } };
        }
        if (reqPath.includes('/pay/settlement/settings')) {
          return { status: 200, data: { code: 0, data: { statement_version: { value: 2 } } } };
        }
        if (reqPath.includes('reference_id=ORD_HIST_SETTLED')) {
          if (reqPath.includes('settlement_status=2')) {
            return {
              status: 200,
              data: {
                code: 0,
                data: {
                  order_records: [{ statement_detail_id: 'STD_9001', reference_id: 'ORD_HIST_SETTLED', settlement_status: 2, settlement_amount: '105848', settlement_time: 1786590640 }],
                },
              },
            };
          }
          return { status: 200, data: { code: 0, data: { order_records: [] } } };
        }
        if (reqPath.includes('reference_id=ORD_HIST_UNSETTLED')) {
          return { status: 200, data: { code: 0, data: { order_records: [] } } };
        }
        if (reqPath.includes('statement_detail_id=STD_9001')) {
          return {
            status: 200,
            data: {
              code: 0,
              data: {
                order_record: {
                  statement_detail_id: 'STD_9001',
                  reference_id: 'ORD_HIST_SETTLED',
                  seller_id: shopId,
                  settlement_status: 2,
                  settlement_amount: '105848',
                  settlement_time: 1786590640,
                  in_come: { fee_list: [] },
                  out_come: { fee_list: [{ type: 'platform_commission', amount: '-5000' }] },
                },
              },
            },
          };
        }
        return { status: 200, data: { code: 0, data: {} } };
      },
      {
        expectedShopId: shopId,
        targetOrderSns: ['ORD_HIST_SETTLED', 'ORD_HIST_UNSETTLED'],
        includeBuyerOrders: false,
        sleepFn: async () => {},
      }
    );

    assert.equal(finRes.settledCount, 1);
    assert.equal(finRes.parsedTransactions[0]?.orderSn, 'ORD_HIST_SETTLED');
    assert.equal(finRes.parsedTransactions[0]?.settlementAmountVnd, 105848);
    assert.deepEqual(finRes.unsettledOrderSns, ['ORD_HIST_UNSETTLED']);
    assert.ok(!finPaths.some((p) => p.includes('/api/fulfillment/order/get')), 'Targeted mode with includeBuyerOrders=false must skip fulfillment/order/get');
    assert.ok(!finPaths.some((p) => p.includes('size=50')), 'Targeted mode must NOT scan bulk 50-record page 1');
  });

  it('TC-S1-04: /commands/poll schedules BACKFILL + TARGETED finance commands & background launcher does not spawn Chrome when closed', async () => {
    const sqlite = buildFullSqliteDb();
    try {
      const d1 = createD1(sqlite);
      const shopId = '7494533412491856679';
      const collectorKey = 'collector_key_32_characters_minimum_valid_secret';
      const now = Date.now();

      sqlite.prepare(
        `INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, created_at, updated_at) VALUES ('sh_tt', 'tiktok', ?, 'Shop Huy Van', 'VERIFIED', ?, ?)`
      ).run(shopId, now, now);
      sqlite.prepare(
        `INSERT INTO tiktok_bridge_sessions (shop_id, status, source_mode, profile_key, last_heartbeat_at, updated_at)
         VALUES (?, 'CONNECTED_VERIFIED', 'TIKTOK_SELLER_CENTER_PRIVATE_ENDPOINT', 'prof_1', ?, ?)`
      ).run(shopId, now, now);
      // Set HEAD recently synced so BACKFILL fires immediately on poll!
      sqlite.prepare(
        `INSERT INTO system_auth_settings (key, value, updated_at) VALUES (?, ?, ?)`
      ).run(`tiktok_auto_orders_last::${shopId}`, String(now), now);
      sqlite.prepare(
        `INSERT INTO system_auth_settings (key, value, updated_at) VALUES (?, ?, ?)`
      ).run(`tiktok_order_sync_state::${shopId}`, JSON.stringify({ backfillOffset: 100, backfillComplete: false, sellerReportedTotalCount: 4431, lastHeadSyncAt: now, lastBackfillSyncAt: 0, lastBlockedTuples: [], updatedAt: now }), now);
      // Seed missing settled order for targeted finance
      sqlite.prepare(
        `INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at)
         VALUES ('ord_back_1', ?, '587000111222333', 'tiktok', 'COMPLETED', 'DA_GIAO_HANG', 120000, 'VND', ?, ?)`
      ).run(shopId, now - 500_000, now - 500_000);

      const bridgeSvc = new TikTokBridgeService();
      const internalRoutes = createTikTokInternalBridgeRoutes({
        service: bridgeSvc,
        webhookService: new WebhookIngestionService(),
      });
      const app = new Hono<any>();
      app.route('/api/internal/tiktok-bridge', internalRoutes);

      const postSigned = async (pathname: string, bodyObj: any, extraEnv: Record<string, unknown> = {}) => {
        const rawBody = JSON.stringify(bodyObj);
        const ts = String(Math.floor(Date.now() / 1000));
        const nonce = randomBytes(16).toString('hex');
        const sig = createHmac('sha256', collectorKey).update(`${ts}.${nonce}.${rawBody}`, 'utf8').digest('hex');
        return app.request(
          pathname,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-OmiHub-Bridge-Timestamp': ts,
              'X-OmiHub-Bridge-Nonce': nonce,
              'X-OmiHub-Bridge-Signature': sig,
            },
            body: rawBody,
          },
          {
            DB: d1,
            BUCKET: createR2(),
            TIKTOK_BRIDGE_SECRET: 'bridge_secret_other_32_characters_long_xx',
            TIKTOK_CATALOG_BRIDGE_SECRET: collectorKey,
            ...extraEnv,
          } as any
        );
      };

      // When D1 quota is WARNING (>= 60%), BACKFILL must be suppressed safely
      const resWarn = await postSigned(
        '/api/internal/tiktok-bridge/commands/poll',
        {
          shopId,
          hostLabel: 'OWNER_LOCAL_CHROME_BRIDGE',
          enableAutoOrders: true,
          enableAutoFinance: false,
        },
        { D1_QUOTA_SIMULATED_LEVEL: 'WARNING' }
      );
      assert.equal(resWarn.status, 200);
      const jWarn: any = await resWarn.json();
      assert.equal(jWarn.data.command, null, 'BACKFILL must defer when D1 quota is WARNING (>= 60%)');

      const res1 = await postSigned('/api/internal/tiktok-bridge/commands/poll', {
        shopId,
        hostLabel: 'OWNER_LOCAL_CHROME_BRIDGE',
        enableAutoOrders: true,
        enableAutoFinance: true,
      });
      assert.equal(res1.status, 200);
      const j1: any = await res1.json();
      assert.equal(j1.data.command.type, 'SYNC_ORDERS');
      assert.equal(j1.data.command.mode, 'BACKFILL');
      assert.equal(j1.data.command.startOffset, 100);

      // Mark backfill complete in D1 + complete first command -> next poll claims TARGETED SYNC_FINANCE!
      await postSigned('/api/internal/tiktok-bridge/commands/complete', {
        shopId,
        commandId: j1.data.command.id,
        status: 'COMPLETED',
        result: { syncedOrdersCount: 100 },
      });
      sqlite.prepare(`UPDATE system_auth_settings SET value = ? WHERE key = ?`).run(
        JSON.stringify({ backfillOffset: 4431, backfillComplete: true, sellerReportedTotalCount: 4431, lastHeadSyncAt: now, lastBackfillSyncAt: now, lastBlockedTuples: [], updatedAt: now }),
        `tiktok_order_sync_state::${shopId}`
      );

      const res2 = await postSigned('/api/internal/tiktok-bridge/commands/poll', {
        shopId,
        hostLabel: 'OWNER_LOCAL_CHROME_BRIDGE',
        enableAutoOrders: true,
        enableAutoFinance: true,
      });
      assert.equal(res2.status, 200);
      const j2: any = await res2.json();
      assert.equal(j2.data.command.type, 'SYNC_FINANCE');
      assert.equal(j2.data.command.mode, 'TARGETED');
      assert.deepEqual(j2.data.command.targetOrderSns, ['587000111222333']);

      // Verify createDefaultChromeController({ backgroundOnly: true }) fails closed with CHROME_BROWSER_CLOSED on unused port
      const closedPortSrv = http.createServer();
      await new Promise<void>((r) => closedPortSrv.listen(0, '127.0.0.1', () => r()));
      const unusedPort = (closedPortSrv.address() as any).port;
      await new Promise<void>((r) => closedPortSrv.close(() => r()));

      const ctrl = createDefaultChromeController();
      await assert.rejects(
        () => ctrl.ensureShopChromeTab({ shopId, cdpPort: unusedPort, profileDir: 'C:\\nonexistent' }, { backgroundOnly: true }),
        (err: any) => err?.code === 'CHROME_BROWSER_CLOSED'
      );
    } finally {
      sqlite.close();
    }
  });
});
