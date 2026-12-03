/**
 * Integration & Contract Test Matrix for SHV_R39_ORDER_SOURCE_TIMESTAMP (R39 P0 #1)
 *
 * Covers:
 * - Authoritative provider source timestamp parsing (seconds/ms/ISO/Lazada tz/invalid/missing)
 * - Vietnam UTC+7 midnight boundaries (including 00:00..06:59 VN vs UTC midnight)
 * - Old order imported today, new order today, stale/replayed/progressed updates preserving created_at & cursor
 * - Missing/invalid date flagged (created_at=0) and excluded from sales aggregates until repaired
 * - OrderTimestampReconcilerService & POST /api/v1/orders/reconcile-source-timestamps (RBAC, dryRun, repair, invariants, cross-shop)
 * - ShopeeConnector / LazadaOmsConnector / TikTok Seller Center read-model / CSV parser zero-Date.now() regression
 * - Honest AnalyticsService GMV vs settlement badge & OrderService period/timezone filters
 * - Frontend sales-report.js & order-fulfillment.js contract verification
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import vm from 'node:vm';
import { app } from '../../services/app/src/index.ts';
import { StaffAuthService } from '../../services/app/src/modules/auth/staff-auth.service.ts';
import { ShopCredentialsService } from '../../services/app/src/modules/auth/shop-credentials.service.ts';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';
import { runMonthlyClosedOrderArchive } from '../../services/app/src/modules/ops/monthly-archive.service.ts';
import {
  parseAuthoritativeProviderTimestampMs,
  resolveOrderSourceCreatedAtStatus,
  toAuthoritativeIsoString,
  UNVERIFIED_ORDER_CREATED_AT_MS,
} from '../../services/app/src/modules/channels/provider-timestamp.util.ts';
import { WebhookIngestionService } from '../../services/app/src/modules/channels/webhook-ingestion.service.ts';
import { AnalyticsService } from '../../services/app/src/modules/analytics/analytics.service.ts';
import { OrderService } from '../../services/app/src/modules/orders/order.service.ts';
import { OrderTimestampReconcilerService } from '../../services/app/src/modules/orders/order-timestamp-reconciler.service.ts';
import { ShopeeConnector } from '../../services/app/src/modules/channels/shopee/shopee.connector.ts';
import { LazadaOmsConnector } from '../../services/app/src/modules/channels/lazada/lazada.connector.ts';
import { parseTikTokOrderCsv } from '../../services/app/src/modules/channels/tiktok/tiktok-csv-parser.ts';
import {
  mapSellerCenterPageToVerifiedCoreOrders,
  parseSellerCenterOrderPage,
} from '../../services/app/src/modules/channels/tiktok/tiktok-seller-private-readmodel.ts';
import { TikTokBridgeService } from '../../services/app/src/modules/channels/tiktok/tiktok-bridge.service.ts';
import type { ChannelAuthContext } from '../../packages/contracts/channel-connector.contract.ts';

const ANALYTICS_ROOT = path.resolve(import.meta.dirname, '../..');
const MIGRATIONS_DIR = path.join(ANALYTICS_ROOT, 'services/app/migrations');

function buildTestDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  for (const file of readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'));
  }
  return db;
}

describe('SHV_R39_ORDER_SOURCE_TIMESTAMP — Authoritative Order Creation Date & Report Integrity', () => {
  it('T1: parses seconds, milliseconds, ISO tz, Lazada offset strings and never fabricates Date.now() for invalid/missing dates', () => {
    // 10-digit Unix seconds (observed TikTok Seller Center trade_order_module.create_time)
    assert.equal(parseAuthoritativeProviderTimestampMs('1794893218'), 1794893218 * 1000);
    assert.equal(parseAuthoritativeProviderTimestampMs(1794893218), 1794893218 * 1000);

    // 13-digit Unix ms (observed TikTok update_time)
    assert.equal(parseAuthoritativeProviderTimestampMs('1794894633428'), 1794894633428);
    assert.equal(parseAuthoritativeProviderTimestampMs(1794894633428), 1794894633428);

    // Explicit timezone ISO & Lazada space-offset format
    assert.equal(
      parseAuthoritativeProviderTimestampMs('2026-11-17T12:26:58+07:00'),
      Date.UTC(2026, 10, 17, 5, 26, 58)
    );
    assert.equal(
      parseAuthoritativeProviderTimestampMs('2026-11-23 02:59:30 +0700'),
      Date.UTC(2026, 10, 22, 19, 59, 30)
    );
    assert.equal(
      parseAuthoritativeProviderTimestampMs('2026-11-17T05:26:58.000Z'),
      Date.UTC(2026, 10, 17, 5, 26, 58)
    );

    // Missing / invalid / zero / negative / timezone-ambiguous / invalid calendar date -> null (NEVER Date.now)
    for (const bad of [
      null,
      undefined,
      '',
      '   ',
      0,
      '0',
      -1794893218,
      '12345',
      NaN,
      Infinity,
      true,
      '2026-11-23 14:00:00', // ambiguous without timezone offset
      '2026-02-30T10:00:00Z', // impossible calendar date
      'not-a-timestamp',
      1000, // 1970 epoch below 2015 minimum
    ]) {
      assert.equal(parseAuthoritativeProviderTimestampMs(bad), null, `Expected null for ${String(bad)}`);
      assert.equal(toAuthoritativeIsoString(bad), undefined);
    }

    const nowMs = Date.UTC(2026, 10, 24, 2, 0, 0);
    assert.equal(
      parseAuthoritativeProviderTimestampMs(nowMs + 48 * 3600_000, { maxFutureSkewMs: 24 * 3600_000, nowMs }),
      null
    );
    assert.equal(resolveOrderSourceCreatedAtStatus(0), 'PENDING_SOURCE_VERIFICATION');
    assert.equal(resolveOrderSourceCreatedAtStatus(1794893218000), 'VERIFIED_SOURCE');
  });

  it('T2: connectors & Seller Center readmodel never substitute Date.now() or update_time for missing create_time', async () => {
    const authCtx: ChannelAuthContext = {
      tenantId: 'default',
      shopId: 'shop-conn-1',
      channelId: 'shopee',
      credentials: {
        channelId: 'shopee',
        shopId: 'shop-conn-1',
        environment: 'live',
        partnerId: '2032909',
        partnerKey: 'secret_shopee_key',
      },
      tokens: {
        accessToken: 'shp_tok',
        refreshToken: 'shp_ref',
        expireAtEpochMs: Date.now() + 3600_000,
      },
    };

    const shopeeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/get_order_list')) {
        return new Response(
          JSON.stringify({
            error: '',
            response: { more: false, order_list: [{ order_sn: 'SHP-WITH-TIME' }, { order_sn: 'SHP-NO-TIME' }] },
          }),
          { status: 200 }
        );
      }
      if (url.includes('/get_order_detail')) {
        return new Response(
          JSON.stringify({
            error: '',
            response: {
              order_list: [
                { order_sn: 'SHP-WITH-TIME', order_status: 'SHIPPED', create_time: 1794893218, update_time: 1794900000, total_amount: 100000 },
                { order_sn: 'SHP-NO-TIME', order_status: 'READY_TO_SHIP', create_time: null, update_time: 1794900000, total_amount: 200000 },
              ],
            },
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    };
    const shopee = new ShopeeConnector(shopeeFetch);
    const shpPage = await shopee.fetchOrders(authCtx, {});
    assert.equal(shpPage.orders[0].createdAtIso, new Date(1794893218 * 1000).toISOString());
    assert.equal(shpPage.orders[1].createdAtIso, undefined, 'Shopee must NOT fabricate Date.now() on missing create_time');

    const shpDetails = await shopee.fetchOrderDetailsBySn(authCtx, ['SHP-WITH-TIME', 'SHP-NO-TIME']);
    assert.equal(shpDetails[0].createTimeMs, 1794893218 * 1000);
    assert.equal(shpDetails[1].createTimeMs, null);

    const lazadaFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/orders/get')) {
        return new Response(
          JSON.stringify({
            code: '0',
            data: {
              countTotal: 2,
              orders: [
                { order_id: 'LZD-1', statuses: ['pending'], price: '236000', created_at: '2026-11-23 14:00:00 +0700', updated_at: '2026-11-24 01:00:00 +0700' },
                { order_id: 'LZD-2', statuses: ['pending'], price: '50000', created_at: '' },
              ],
            },
          }),
          { status: 200 }
        );
      }
      if (url.includes('/orders/items/get')) {
        return new Response(JSON.stringify({ code: '0', data: [] }), { status: 200 });
      }
      if (url.includes('/order/get')) {
        return new Response(
          JSON.stringify({
            code: '0',
            data: { order_id: 'LZD-1', statuses: ['pending'], price: '236000', created_at: '2026-11-23 14:00:00 +0700', updated_at: '2026-11-24 01:00:00 +0700' },
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    };
    const lazadaConn = new LazadaOmsConnector(lazadaFetch);
    const lzdAuth = { ...authCtx, channelId: 'lazada' as const };
    const lzdPage = await lazadaConn.fetchOrders(lzdAuth, {});
    assert.equal(lzdPage.orders[0].createdAtIso, '2026-11-23T07:00:00.000Z');
    assert.equal(lzdPage.orders[1].createdAtIso, undefined, 'Lazada must NOT fabricate Date.now() on empty created_at');

    const lzdDetail = await lazadaConn.fetchOrderDetailById(lzdAuth, 'LZD-1');
    assert.equal(lzdDetail?.createTimeMs, Date.UTC(2026, 10, 23, 7, 0, 0));

    // CSV parser without Created Time column must yield undefined createdAtIso (never Date.now())
    const csvNoDate = 'Order ID,Order Status,Seller SKU,Product Name,Quantity,SKU Unit Original Price\nCSV-NODATE,Shipped,SKU-1,Item,1,100000';
    const csvParsed = parseTikTokOrderCsv(csvNoDate, '7494533412491856679');
    assert.equal(csvParsed.validOrders[0].createdAtIso, undefined);

    // TikTok Seller Center read-model separates createTimeRaw vs updateTimeRaw and rejects missing createTimeRaw even if updateTimeRaw exists
    const sellerId = '7494533412491856679';
    const scPage = parseSellerCenterOrderPage(
      {
        code: 0,
        data: {
          total_count: 2,
          has_more: false,
          main_orders: [
            {
              main_order_id: 'TT-OLD-CREATED',
              trade_order_module: { create_time: '1794893218', update_time: '1795480000123' },
              order_status_module: [{ order_line_id: 'L1', main_order_status: 102, main_sub_order_status: 310, sku_display_status: 122 }],
              sku_module: [{ seller_sku_name: 'SKU-1', product_name: 'Item 1', quantity: 1, sku_unit_price: { price_val: '100000', currency: 'VND' } }],
              delivery_module: [],
              fulfillment_module: [],
            },
            {
              main_order_id: 'TT-MISSING-CREATE',
              trade_order_module: { create_time: '', update_time: '1795480000123' },
              order_status_module: [{ order_line_id: 'L2', main_order_status: 102, main_sub_order_status: 310, sku_display_status: 122 }],
              sku_module: [{ seller_sku_name: 'SKU-1', product_name: 'Item 1', quantity: 1, sku_unit_price: { price_val: '100000', currency: 'VND' } }],
              delivery_module: [],
              fulfillment_module: [],
            },
          ],
        },
      },
      sellerId,
      [sellerId]
    );
    const mapped = mapSellerCenterPageToVerifiedCoreOrders(scPage, sellerId);
    assert.equal(mapped.verifiedOrders.length, 1);
    assert.equal(mapped.verifiedOrders[0].orderSn, 'TT-OLD-CREATED');
    assert.equal(mapped.verifiedOrders[0].providerCreatedAt, 1794893218 * 1000);
    assert.equal(mapped.verifiedOrders[0].providerEventTimestamp, 1795480000123);
    assert.equal(mapped.blockedOrders.length, 1);
    assert.equal(mapped.blockedOrders[0].orderSn, 'TT-MISSING-CREATE');
    assert.equal(mapped.blockedOrders[0].reason, 'ORDER_CREATED_TIME_MISSING');
  });

  it('T3: ingestion preserves original create_time, protects UTC+7 boundaries, flags missing dates (=0), and preserves cursor sequencing', async () => {
    const rawDb = buildTestDb();
    const d1 = createD1(rawDb);
    const r2 = createR2();
    const webhook = new WebhookIngestionService();
    const bridge = new TikTokBridgeService();
    const analytics = new AnalyticsService(0);
    const orderService = new OrderService();

    // Reference "today" = 2026-11-24 10:00:00 +07:00 (= 2026-11-24 03:00:00 UTC)
    const todayRefMs = Date.UTC(2026, 10, 24, 3, 0, 0);
    const vnNov17Ts = Date.UTC(2026, 10, 17, 5, 26, 58); // 2026-11-17 12:26:58 +07:00
    const vnNov23EndTs = Date.UTC(2026, 10, 23, 16, 59, 59); // 2026-11-23 23:59:59 +07:00 -> YESTERDAY!
    const vnNov24EarlyTs = Date.UTC(2026, 10, 23, 19, 59, 30); // 2026-11-24 02:59:30 +07:00 -> TODAY (before 07:00 VN)!

    rawDb.exec(`
      INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, created_at, updated_at) VALUES
        ('shop_tt', '7494533412491856679', 'tiktok', 'Shop Huy Vân', 'VERIFIED', 1000, 1000),
        ('shop_shp', '166563639', 'shopee', 'Shopee Shop', 'ACTIVE', 1000, 1000),
        ('shop_lzd', '200166591213', 'lazada', 'Lazada Shop', 'ACTIVE', 1000, 1000);
    `);

    // 1. Old TikTok order (Nov 17) imported today via bridge
    await bridge.ingestSnapshot(
      d1,
      r2.bucket,
      '7494533412491856679',
      [
        {
          orderSn: 'TT-OLD-NOV17',
          status: 'DELIVERED',
          totalAmount: 150000,
          providerCreatedAt: vnNov17Ts,
          providerEventTimestamp: todayRefMs - 60000,
          items: [{ sku: 'SKU-1', itemName: 'SP 1', quantity: 1, price: 150000 }],
        },
      ],
      webhook,
      todayRefMs
    );

    // 2. Shopee order placed at 2026-11-23 23:59:59 +07:00 (still YESTERDAY in VN)
    await webhook.ingestOrderWebhook(
      r2.bucket,
      d1,
      JSON.stringify({ order_sn: '261123YESTEDGE' }),
      {
        orderSn: '261123YESTEDGE',
        channel: 'shopee',
        shopId: '166563639',
        status: 'READY_TO_SHIP',
        totalAmount: 200000,
        providerCreatedAt: Math.floor(vnNov23EndTs / 1000),
        providerEventTimestamp: Math.floor((vnNov23EndTs + 300_000) / 1000),
      }
    );

    // 3. Lazada order placed at 2026-11-24 02:59:30 +07:00 (UTC date is still Nov 23, but VN date is TODAY Nov 24!)
    await webhook.ingestOrderWebhook(
      r2.bucket,
      d1,
      JSON.stringify({ order_sn: '534456EARLYTODAY' }),
      {
        orderSn: '534456EARLYTODAY',
        channel: 'lazada',
        shopId: '200166591213',
        status: 'PENDING',
        totalAmount: 236000,
        providerCreatedAt: '2026-11-24 02:59:30 +0700',
        providerEventTimestamp: vnNov24EarlyTs + 60_000,
      }
    );

    // 4. Undated order (missing source creation time) -> must NOT become today, stored as 0 (PENDING_SOURCE_VERIFICATION)
    const missingRes = await webhook.ingestOrderWebhook(
      r2.bucket,
      d1,
      JSON.stringify({ order_sn: '261124NODATE01' }),
      {
        orderSn: '261124NODATE01',
        channel: 'shopee',
        shopId: '166563639',
        status: 'READY_TO_SHIP',
        totalAmount: 99000,
        providerCreatedAt: undefined,
        providerEventTimestamp: todayRefMs - 10_000,
      }
    );
    assert.equal(missingRes.createdAtMs, UNVERIFIED_ORDER_CREATED_AT_MS);
    assert.equal(missingRes.sourceCreatedAtStatus, 'PENDING_SOURCE_VERIFICATION');

    // 5. Status progression on TT-OLD-NOV17 with newer providerEventTimestamp updates status, PRESERVES original Nov 17 created_at
    await webhook.ingestOrderWebhook(
      r2.bucket,
      d1,
      JSON.stringify({ order_sn: 'TT-OLD-NOV17', status: 'COMPLETED' }),
      {
        orderSn: 'TT-OLD-NOV17',
        channel: 'tiktok',
        shopId: '7494533412491856679',
        status: 'COMPLETED',
        totalAmount: 150000,
        providerCreatedAt: vnNov17Ts + 9999, // even if slightly shifted in retry, existing created_at > 0 wins!
        providerEventTimestamp: todayRefMs,
      }
    );
    const oldRow = rawDb.prepare('SELECT status, created_at FROM orders WHERE order_sn = ?').get('TT-OLD-NOV17') as any;
    assert.equal(oldRow.status, 'COMPLETED');
    assert.equal(oldRow.created_at, vnNov17Ts);

    // 6. Stale event with older providerEventTimestamp MUST be skipped as ACK_SKIPPED_STALE (cursor uses event ts, not create_at)
    const staleRes = await webhook.ingestOrderWebhook(
      r2.bucket,
      d1,
      JSON.stringify({ order_sn: 'TT-OLD-NOV17', status: 'SHIPPED' }),
      {
        orderSn: 'TT-OLD-NOV17',
        channel: 'tiktok',
        shopId: '7494533412491856679',
        status: 'SHIPPED',
        totalAmount: 150000,
        providerCreatedAt: vnNov17Ts,
        providerEventTimestamp: vnNov17Ts + 1000,
      }
    );
    assert.equal(staleRes.action, 'ACK_SKIPPED_STALE');
    assert.equal(staleRes.skippedStale, true);

    // 7. Analytics & OrderService checks (using deterministic reference clock via today range)
    const origNow = Date.now;
    Date.now = () => todayRefMs;
    try {
      const dashStats = await analytics.getDashboardStats(d1);
      assert.equal(dashStats.todayOrders, 1, 'Only LZD-EARLY-TODAY falls on 2026-11-24 UTC+7; Nov 17 TikTok, Nov 23 23:59 Shopee, and created_at=0 MUST be excluded');
      assert.equal(dashStats.todayGmv, 236000);
    } finally {
      Date.now = origNow;
    }

    const ovToday = await analytics.getSalesOverview(d1, { scopeShopIds: null, preset: 'today', now: todayRefMs });
    assert.equal(ovToday.totalOrders, 1);
    assert.equal(ovToday.totalGmv, 236000);
    assert.equal(ovToday.unverifiedCreatedAtCount, 1);
    assert.equal(ovToday.gmvSourceStatus, 'ORDER_GMV_UNRECONCILED', 'Unsettled GMV must NEVER be labeled VERIFIED_SETTLED');
    assert.equal(ovToday.settlementStatus, 'PENDING');

    const ovYest = await analytics.getSalesOverview(d1, { scopeShopIds: null, preset: 'yesterday', now: todayRefMs });
    assert.equal(ovYest.totalOrders, 1);
    assert.equal(ovYest.totalGmv, 200000);

    const ovCustom = await analytics.getSalesOverview(d1, { scopeShopIds: null, from: '2026-11-17', to: '2026-11-24', now: todayRefMs });
    assert.equal(ovCustom.totalOrders, 3); // TT-OLD-NOV17 + 261123YESTEDGE + 534456EARLYTODAY (261124NODATE01 excluded!)
    assert.equal(ovCustom.totalGmv, 586000);
    assert.equal(ovCustom.unverifiedCreatedAtCount, 1);

    // History filter excludes created_at = 0!
    const historyList = await orderService.listOrders(d1, { scope: 'history', referenceNowMs: todayRefMs });
    assert.equal(historyList.orders.some((o) => o.order_sn === '261124NODATE01'), false);

    // Order list returns explicit source_created_at_status
    const allOrders = await orderService.listOrders(d1, { scope: 'all', referenceNowMs: todayRefMs });
    const pendingDateRow = allOrders.orders.find((o) => o.order_sn === '261124NODATE01');
    assert.equal(pendingDateRow?.source_created_at_status, 'PENDING_SOURCE_VERIFICATION');

    // P1-1: Skipped stale/duplicate replay on created_at=0 MUST return PENDING_SOURCE_VERIFICATION (not VERIFIED_SOURCE)
    const skippedOnMissingRes = await webhook.ingestOrderWebhook(
      r2.bucket,
      d1,
      JSON.stringify({ order_sn: '261124NODATE01', status: 'READY_TO_SHIP' }),
      {
        orderSn: '261124NODATE01',
        channel: 'shopee',
        shopId: '166563639',
        status: 'READY_TO_SHIP',
        totalAmount: 99000,
        providerCreatedAt: vnNov23EndTs,
        providerEventTimestamp: todayRefMs - 20_000,
      }
    );
    assert.equal(skippedOnMissingRes.action, 'ACK_SKIPPED_STALE');
    assert.equal(skippedOnMissingRes.createdAtMs, UNVERIFIED_ORDER_CREATED_AT_MS);
    assert.equal(skippedOnMissingRes.sourceCreatedAtStatus, 'PENDING_SOURCE_VERIFICATION');

    // P1-1: Cron unchanged snapshot on unverified order (created_at=0) deduplicates without mutating D1
    // and honestly returns PENDING_SOURCE_VERIFICATION (not false VERIFIED_SOURCE when D1 was not written)
    const cronUnchangedRes = await webhook.ingestOrderWebhook(
      r2.bucket,
      d1,
      JSON.stringify({ order_sn: '261124NODATE01', status: 'READY_TO_SHIP', create_time: vnNov23EndTs }),
      {
        orderSn: '261124NODATE01',
        channel: 'shopee',
        shopId: '166563639',
        status: 'READY_TO_SHIP',
        totalAmount: 99000,
        providerCreatedAt: vnNov23EndTs,
        providerEventTimestamp: todayRefMs - 10_000,
      },
      { skipIfUnchanged: true, ingestSource: 'cron_reconciler' }
    );
    assert.equal(cronUnchangedRes.action, 'ACK_DUPLICATE');
    assert.equal(cronUnchangedRes.skippedUnchanged, true);
    assert.equal(cronUnchangedRes.createdAtMs, UNVERIFIED_ORDER_CREATED_AT_MS);
    assert.equal(cronUnchangedRes.sourceCreatedAtStatus, 'PENDING_SOURCE_VERIFICATION');
    const unchangedNoDate = rawDb.prepare('SELECT created_at FROM orders WHERE order_sn = ?').get('261124NODATE01') as any;
    assert.equal(unchangedNoDate.created_at, UNVERIFIED_ORDER_CREATED_AT_MS);

    // Forward event with valid providerCreatedAt applies update and backfills created_at in D1
    const forwardUpdateRes = await webhook.ingestOrderWebhook(
      r2.bucket,
      d1,
      JSON.stringify({ order_sn: '261124NODATE01', status: 'SHIPPED', create_time: vnNov23EndTs }),
      {
        orderSn: '261124NODATE01',
        channel: 'shopee',
        shopId: '166563639',
        status: 'SHIPPED',
        totalAmount: 99000,
        providerCreatedAt: vnNov23EndTs,
        providerEventTimestamp: todayRefMs - 5_000,
      }
    );
    assert.equal(forwardUpdateRes.action, 'APPLY_UPDATE');
    assert.equal(forwardUpdateRes.createdAtMs, vnNov23EndTs);
    assert.equal(forwardUpdateRes.sourceCreatedAtStatus, 'VERIFIED_SOURCE');
    const backfilledNoDate = rawDb.prepare('SELECT created_at FROM orders WHERE order_sn = ?').get('261124NODATE01') as any;
    assert.equal(backfilledNoDate.created_at, vnNov23EndTs);

    // Subsequent identical cron poll once created_at > 0 MUST still deduplicate with zero writes
    const cronDedupAfterBackfill = await webhook.ingestOrderWebhook(
      r2.bucket,
      d1,
      JSON.stringify({ order_sn: '261124NODATE01', status: 'SHIPPED', create_time: vnNov23EndTs }),
      {
        orderSn: '261124NODATE01',
        channel: 'shopee',
        shopId: '166563639',
        status: 'SHIPPED',
        totalAmount: 99000,
        providerCreatedAt: vnNov23EndTs,
        providerEventTimestamp: todayRefMs - 5_000,
      },
      { skipIfUnchanged: true, ingestSource: 'cron_reconciler' }
    );
    assert.equal(cronDedupAfterBackfill.action, 'ACK_DUPLICATE');
    assert.equal(cronDedupAfterBackfill.skippedUnchanged, true);
    assert.equal(cronDedupAfterBackfill.createdAtMs, vnNov23EndTs);
    assert.equal(cronDedupAfterBackfill.sourceCreatedAtStatus, 'VERIFIED_SOURCE');

    // P2-1: MonthlyArchiveService must exclude closed orders with created_at = 0 (PENDING_SOURCE_VERIFICATION)
    const oldArchiveCutoffMs = todayRefMs - 65 * 86_400_000;
    rawDb.exec(`
      INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, r2_payload_key, created_at, updated_at) VALUES
        ('ord_closed_nodate', '166563639', '261124CLOSED0', 'shopee', 'DELIVERED', 'DA_GIAO_HANG', 120000, 'VND', 'webhooks/shopee/closed0.json', 0, ${todayRefMs}),
        ('ord_closed_old', '166563639', '260901OLD01', 'shopee', 'DELIVERED', 'DA_GIAO_HANG', 240000, 'VND', 'webhooks/shopee/old1.json', ${oldArchiveCutoffMs}, ${oldArchiveCutoffMs});
    `);
    const reportsR2 = createR2();
    const archiveRes = await runMonthlyClosedOrderArchive(d1, reportsR2.bucket, {
      periodKey: '2026-11',
      referenceNowMs: todayRefMs,
      passphrase: 'r39-archive-passphrase-min-32chars!',
    });
    assert.equal(archiveRes.orderCount, 1);
    const archivedNoDateCount = (
      rawDb.prepare("SELECT COUNT(*) AS c FROM order_archive_items WHERE order_id = 'ord_closed_nodate'").get() as any
    ).c;
    const archivedOldCount = (
      rawDb.prepare("SELECT COUNT(*) AS c FROM order_archive_items WHERE order_id = 'ord_closed_old'").get() as any
    ).c;
    assert.equal(archivedNoDateCount, 0, 'Closed order with created_at=0 must NEVER enter 60-day archive');
    assert.equal(archivedOldCount, 1);
  });

  it('T4: OrderTimestampReconcilerService & API repair corrupted dates with RBAC, dryRun, audit, cross-shop guard & full invariance', async () => {
    const rawDb = buildTestDb();
    const d1 = createD1(rawDb);
    const r2 = createR2();
    const now = Date.UTC(2026, 10, 24, 3, 0, 0);
    const trueNov18Ms = Date.UTC(2026, 10, 18, 8, 15, 0);
    const jwtSecret = 'r39-ts-reconcile-jwt-secret-min-32chars!';
    const masterKey = 'r39-ts-reconcile-master-key-min-32chars';

    rawDb.exec(`
      INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, created_at, updated_at) VALUES
        ('shop_tt', '7494533412491856679', 'tiktok', 'Shop Huy Vân', 'VERIFIED', ${now}, ${now}),
        ('shop_tt_other', '8888888888888888888', 'tiktok', 'Other TikTok', 'VERIFIED', ${now}, ${now});

      INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, r2_payload_key, created_at, updated_at) VALUES
        ('ord_tt_1', '7494533412491856679', 'TT-REPAIR-01', 'tiktok', 'DELIVERED', 'DA_GIAO_HANG', 350000, 'VND', 'webhooks/tiktok/2026-11-24/r1.json', ${now}, ${now}),
        ('ord_tt_other', '8888888888888888888', 'TT-OTHER-SHOP-01', 'tiktok', 'SHIPPED', 'CHO_GIAO_HANG', 220000, 'VND', 'webhooks/tiktok/2026-11-24/r2.json', ${now}, ${now});

      INSERT INTO order_items (id, order_id, order_sn, sku, item_name, quantity, price, created_at) VALUES
        ('oi_1', 'ord_tt_1', 'TT-REPAIR-01', 'SKU-R1', 'Item R1', 2, 175000, ${now});

      INSERT INTO order_event_cursors (channel, shop_id, order_sn, last_event_ts, last_status, last_event_hash, event_version, updated_at) VALUES
        ('tiktok', '7494533412491856679', 'TT-REPAIR-01', ${now - 5000}, 'DELIVERED', 'hash_abc', 2, ${now});
    `);

    const staffAuth = new StaffAuthService(jwtSecret);
    const adminToken = await staffAuth.issueJwt({
      id: 'usr_admin',
      email: 'admin@shv.local',
      fullName: 'Admin',
      role: 'ADMIN',
      allowedShopIds: ['*'],
      status: 'ACTIVE',
      createdAt: now,
    });
    const packerToken = await staffAuth.issueJwt({
      id: 'usr_packer',
      email: 'packer@shv.local',
      fullName: 'Packer',
      role: 'PACKER',
      allowedShopIds: ['*'],
      status: 'ACTIVE',
      createdAt: now,
    });

    const env = {
      DB: d1,
      BUCKET: r2.bucket,
      OMIHUB_JWT_SECRET: jwtSecret,
      OMIHUB_MASTER_ENCRYPTION_KEY: masterKey,
      OMIHUB_ENFORCE_AUTH: 'true',
      ENVIRONMENT: 'test' as const,
    };

    const postReconcile = (token: string | undefined, body: unknown) =>
      app.fetch(
        new Request('https://omihub.test/api/v1/orders/reconcile-source-timestamps', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify(body),
        }),
        env as any
      );

    // RBAC guards
    assert.equal((await postReconcile(undefined, { shopId: '7494533412491856679', channel: 'tiktok' })).status, 401);
    assert.equal((await postReconcile(packerToken, { shopId: '7494533412491856679', channel: 'tiktok' })).status, 403);
    // TikTok rejected on provider_api (no Partner API allowed)
    assert.equal(
      (await postReconcile(adminToken, { shopId: '7494533412491856679', channel: 'tiktok', mode: 'provider_api' })).status,
      400
    );

    // Dry-run preview writes 0 rows & detects cross-shop mismatch
    const dryRes = await postReconcile(adminToken, {
      shopId: '7494533412491856679',
      channel: 'tiktok',
      mode: 'verified_source_map',
      sourceRef: 'tiktok_seller_center_live:20261124',
      dryRun: true,
      items: [
        { orderSn: 'TT-REPAIR-01', providerCreatedAt: Math.floor(trueNov18Ms / 1000) },
        { orderSn: 'TT-OTHER-SHOP-01', providerCreatedAt: Math.floor(trueNov18Ms / 1000) },
      ],
    });
    assert.equal(dryRes.status, 200);
    const dryJson = (await dryRes.json()) as any;
    assert.equal(dryJson.data.affectedCount, 1);
    assert.equal(dryJson.data.repairedCount, 0);
    assert.equal(dryJson.data.shopMismatchCount, 1);
    assert.equal((rawDb.prepare('SELECT created_at FROM orders WHERE id = ?').get('ord_tt_1') as any).created_at, now);

    // Live apply without reason fails 400
    assert.equal(
      (
        await postReconcile(adminToken, {
          shopId: '7494533412491856679',
          channel: 'tiktok',
          mode: 'verified_source_map',
          sourceRef: 'tiktok_seller_center_live:20261124',
          dryRun: false,
          items: [{ orderSn: 'TT-REPAIR-01', providerCreatedAt: Math.floor(trueNov18Ms / 1000) }],
        })
      ).status,
      400
    );

    // Audited repair applies ONLY TT-REPAIR-01, preserves all invariants & leaves TT-OTHER-SHOP-01 untouched
    const applyRes = await postReconcile(adminToken, {
      shopId: '7494533412491856679',
      channel: 'tiktok',
      mode: 'verified_source_map',
      sourceRef: 'tiktok_seller_center_live:20261124',
      reason: 'Repair T3 import-time created_at to verified Seller Center create_time',
      dryRun: false,
      items: [
        { orderSn: 'TT-REPAIR-01', providerCreatedAt: Math.floor(trueNov18Ms / 1000) },
        { orderSn: 'TT-OTHER-SHOP-01', providerCreatedAt: Math.floor(trueNov18Ms / 1000) },
      ],
    });
    assert.equal(applyRes.status, 200);
    const applyJson = (await applyRes.json()) as any;
    assert.equal(applyJson.data.repairedCount, 1);
    assert.equal(applyJson.data.invariantCheckPassed, true);
    assert.ok(applyJson.data.auditLogId);
    assert.equal(applyJson.data.afterByVnDay['2026-11-18'].count, 1);
    assert.equal(applyJson.data.afterByVnDay['2026-11-18'].gmv, 350000);

    const afterOrder = rawDb.prepare('SELECT * FROM orders WHERE id = ?').get('ord_tt_1') as any;
    assert.equal(afterOrder.created_at, trueNov18Ms);
    assert.equal(afterOrder.updated_at, now);
    assert.equal(afterOrder.status, 'DELIVERED');
    assert.equal(afterOrder.warehouse_status, 'DA_GIAO_HANG');
    assert.equal(afterOrder.total_amount, 350000);
    assert.equal(afterOrder.r2_payload_key, 'webhooks/tiktok/2026-11-24/r1.json');

    const afterOther = rawDb.prepare('SELECT created_at FROM orders WHERE id = ?').get('ord_tt_other') as any;
    assert.equal(afterOther.created_at, now, 'Cross-shop order must never be mutated');

    const afterCursor = rawDb
      .prepare('SELECT last_event_ts, last_status, event_version FROM order_event_cursors WHERE order_sn = ?')
      .get('TT-REPAIR-01') as any;
    assert.equal(afterCursor.last_event_ts, now - 5000, 'Cursor event timestamp must never change');
    assert.equal(afterCursor.event_version, 2);

    // P1-2 + P2-2 + P2-3: reconcileFromProviderApi upfront validation, keyset pagination over mutating created_at=0 backlog, Lazada subrequest bound, P1-3 fail-closed 500 + cache purge
    const reconciler = new OrderTimestampReconcilerService();
    const oldCutoffMs = now - 40 * 86_400_000;
    const shopeeAuth: ChannelAuthContext = {
      tenantId: 'default',
      shopId: '166563639',
      channelId: 'shopee',
      credentials: { channelId: 'shopee', shopId: '166563639', environment: 'live', partnerId: '1', partnerKey: 'k' },
      tokens: { accessToken: 'a', refreshToken: 'r', expireAtEpochMs: now + 999999 },
    };
    let emptyConnectorCalls = 0;
    await assert.rejects(
      () =>
        reconciler.reconcileFromProviderApi(d1, {
          shopId: '166563639',
          channel: 'shopee',
          dryRun: false,
          operatorId: 'usr_admin',
          authContext: shopeeAuth,
          connector: new ShopeeConnector(async () => {
            emptyConnectorCalls++;
            return new Response('{}', { status: 200 });
          }),
        }),
      /RECONCILE_REASON_REQUIRED/
    );
    assert.equal(emptyConnectorCalls, 0, 'Validation must run BEFORE D1/API calls even on empty candidate set');

    // Seed 3 old unverified Shopee orders & 3 old unverified Lazada orders (updated_at < 30d cutoff, created_at = 0)
    rawDb.exec(`
      INSERT INTO shops (id, shop_id, channel, shop_name, auth_status, created_at, updated_at) VALUES
        ('shop_shp', '166563639', 'shopee', 'Shop Shopee Test', 'VERIFIED', ${now}, ${now}),
        ('shop_lzd', '200166591213', 'lazada', 'Shop Lazada Test', 'VERIFIED', ${now}, ${now});

      INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, r2_payload_key, created_at, updated_at) VALUES
        ('ord_shp_old_1', '166563639', '261001SHP01', 'shopee', 'COMPLETED', 'DA_GIAO_HANG', 110000, 'VND', 'webhooks/shopee/s1.json', 0, ${oldCutoffMs + 3000}),
        ('ord_shp_old_2', '166563639', '261001SHP02', 'shopee', 'COMPLETED', 'DA_GIAO_HANG', 120000, 'VND', 'webhooks/shopee/s2.json', 0, ${oldCutoffMs + 2000}),
        ('ord_shp_old_3', '166563639', '261001SHP03', 'shopee', 'COMPLETED', 'DA_GIAO_HANG', 130000, 'VND', 'webhooks/shopee/s3.json', 0, ${oldCutoffMs + 1000}),
        ('ord_lzd_old_1', '200166591213', '261002LZD01', 'lazada', 'DELIVERED', 'DA_GIAO_HANG', 210000, 'VND', 'webhooks/lazada/l1.json', 0, ${oldCutoffMs + 3000}),
        ('ord_lzd_old_2', '200166591213', '261002LZD02', 'lazada', 'DELIVERED', 'DA_GIAO_HANG', 220000, 'VND', 'webhooks/lazada/l2.json', 0, ${oldCutoffMs + 2000}),
        ('ord_lzd_old_3', '200166591213', '261002LZD03', 'lazada', 'DELIVERED', 'DA_GIAO_HANG', 230000, 'VND', 'webhooks/lazada/l3.json', 0, ${oldCutoffMs + 1000});
    `);

    const shopeeTrueSec: Record<string, number> = {
      '261001SHP01': Math.floor(oldCutoffMs / 1000),
      '261001SHP02': Math.floor((oldCutoffMs + 100) / 1000),
      '261001SHP03': Math.floor((oldCutoffMs + 200) / 1000),
    };
    const mockShopeeConn = new ShopeeConnector(async (input) => {
      const u = new URL(typeof input === 'string' ? input : input.url);
      const sns = (u.searchParams.get('order_sn_list') || '').split(',').filter(Boolean);
      return new Response(
        JSON.stringify({
          error: '',
          response: {
            order_list: sns.map((sn) => ({
              order_sn: sn,
              create_time: shopeeTrueSec[sn],
              update_time: shopeeTrueSec[sn] + 3600,
              order_status: 'COMPLETED',
            })),
          },
        }),
        { status: 200 }
      );
    });

    const shpPage1 = await reconciler.reconcileFromProviderApi(d1, {
      shopId: '166563639',
      channel: 'shopee',
      sinceDays: 30,
      limit: 2,
      dryRun: false,
      reason: 'Keyset pagination page 1 for Shopee unverified orders',
      operatorId: 'usr_admin',
      nowMs: now,
      authContext: shopeeAuth,
      connector: mockShopeeConn,
    });
    assert.equal(shpPage1.repairedCount, 2);
    assert.equal(shpPage1.hasMoreCandidates, true);
    assert.ok(shpPage1.nextCursor);

    const shpPage2 = await reconciler.reconcileFromProviderApi(d1, {
      shopId: '166563639',
      channel: 'shopee',
      sinceDays: 30,
      limit: 2,
      cursor: shpPage1.nextCursor,
      dryRun: false,
      reason: 'Keyset pagination page 2 must NOT skip 3rd unverified order',
      operatorId: 'usr_admin',
      nowMs: now,
      authContext: shopeeAuth,
      connector: mockShopeeConn,
    });
    assert.equal(shpPage2.repairedCount, 1);
    assert.equal(shpPage2.hasMoreCandidates, false);
    assert.equal(
      (rawDb.prepare("SELECT COUNT(*) AS c FROM orders WHERE shop_id = '166563639' AND created_at > 0").get() as any).c,
      3,
      'All 3 Shopee backlog orders must be repaired across keyset pages without OFFSET skip'
    );

    // Lazada keyset pagination + 25-order subrequest cap
    const lzdAuth: ChannelAuthContext = {
      tenantId: 'default',
      shopId: '200166591213',
      channelId: 'lazada',
      credentials: { channelId: 'lazada', shopId: '200166591213', environment: 'live', partnerId: 'lk', partnerKey: 'ls' },
      tokens: { accessToken: 'lzd-tok', refreshToken: 'lzd-ref', expireAtEpochMs: now + 999999 },
    };
    let lazadaDetailFetches = 0;
    const mockLazadaConn = new LazadaOmsConnector(async (input) => {
      const u = new URL(typeof input === 'string' ? input : input.url);
      if (u.pathname.endsWith('/order/get')) {
        lazadaDetailFetches++;
        const oid = u.searchParams.get('order_id') || '';
        return new Response(
          JSON.stringify({
            code: '0',
            data: {
              order_id: oid,
              statuses: ['delivered'],
              price: '210000',
              created_at: '2026-10-15 10:00:00 +0700',
              updated_at: '2026-10-16 10:00:00 +0700',
            },
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ code: '0', data: [] }), { status: 200 });
    });

    const lzdPage1 = await reconciler.reconcileFromProviderApi(d1, {
      shopId: '200166591213',
      channel: 'lazada',
      sinceDays: 30,
      limit: 2,
      dryRun: false,
      reason: 'Keyset pagination Lazada page 1',
      operatorId: 'usr_admin',
      nowMs: now,
      authContext: lzdAuth,
      connector: mockLazadaConn,
    });
    assert.equal(lzdPage1.repairedCount, 2);
    assert.equal(lzdPage1.hasMoreCandidates, true);

    const lzdPage2 = await reconciler.reconcileFromProviderApi(d1, {
      shopId: '200166591213',
      channel: 'lazada',
      sinceDays: 30,
      limit: 2,
      cursor: lzdPage1.nextCursor,
      dryRun: false,
      reason: 'Keyset pagination Lazada page 2',
      operatorId: 'usr_admin',
      nowMs: now,
      authContext: lzdAuth,
      connector: mockLazadaConn,
    });
    assert.equal(lzdPage2.repairedCount, 1);
    assert.equal(lzdPage2.hasMoreCandidates, false);
    assert.equal(
      (rawDb.prepare("SELECT COUNT(*) AS c FROM orders WHERE shop_id = '200166591213' AND created_at > 0").get() as any).c,
      3
    );

    // Explicit 30 orderSns on Lazada MUST be bounded to <= 25 upstream subrequests
    lazadaDetailFetches = 0;
    await reconciler.reconcileFromProviderApi(d1, {
      shopId: '200166591213',
      channel: 'lazada',
      dryRun: true,
      operatorId: 'usr_admin',
      orderSns: Array.from({ length: 30 }, (_, idx) => `261002LZD_CAP_${idx}`),
      authContext: lzdAuth,
      connector: mockLazadaConn,
    });
    assert.ok(lazadaDetailFetches <= 25, `Lazada subrequests (${lazadaDetailFetches}) must stay bounded <= 25`);

    // P2-3: TikTokBridgeService snake_case create_time / update_time fallback
    const bridgeSvc = new TikTokBridgeService();
    const webhookForBridge = new WebhookIngestionService();
    await bridgeSvc.ingestSnapshot(
      d1,
      r2.bucket,
      '7494533412491856679',
      [
        {
          order_sn: 'TT-SNAKE-CASE-01',
          status: 'SHIPPED',
          total_amount: 175000,
          create_time: Math.floor(trueNov18Ms / 1000),
          update_time: Math.floor((now - 1000) / 1000),
        } as any,
      ],
      webhookForBridge,
      now
    );
    const snakeOrder = rawDb.prepare('SELECT created_at FROM orders WHERE order_sn = ?').get('TT-SNAKE-CASE-01') as any;
    const snakeCursor = rawDb.prepare('SELECT last_event_ts FROM order_event_cursors WHERE order_sn = ?').get('TT-SNAKE-CASE-01') as any;
    assert.equal(snakeOrder.created_at, trueNov18Ms);
    assert.equal(snakeCursor.last_event_ts, Math.floor((now - 1000) / 1000) * 1000);

    // P1-3: Fail-closed HTTP 500 + cache purge + audit row when post-write readback invariant verification fails
    const origNowT4 = Date.now;
    Date.now = () => now;
    try {
      const preFailOv = await app.fetch(
        new Request('https://omihub.test/api/v1/analytics/overview?shopId=8888888888888888888&preset=today', {
          headers: { Authorization: `Bearer ${adminToken}` },
        }),
        env as any
      );
      assert.equal(((await preFailOv.json()) as any).data.totalOrders, 1);

      const staleReadbackD1 = {
        ...d1,
        batch: (stmts: any[]) => d1.batch(stmts),
        prepare(sql: string) {
          if (sql.includes('WHERE shop_id = ? AND id IN')) {
            return {
              bind: () => ({
                all: async () => ({
                  results: [
                    {
                      id: 'ord_tt_other',
                      shop_id: '8888888888888888888',
                      channel: 'tiktok',
                      order_sn: 'TT-OTHER-SHOP-01',
                      status: 'SHIPPED',
                      warehouse_status: 'CHO_GIAO_HANG',
                      total_amount: 220000,
                      r2_payload_key: 'webhooks/tiktok/2026-11-24/r2.json',
                      created_at: now, // simulated stale/corrupted readback!
                      updated_at: now,
                    },
                  ],
                }),
              }),
            } as any;
          }
          return d1.prepare(sql);
        },
      };
      const brokenReadbackRes = await app.fetch(
        new Request('https://omihub.test/api/v1/orders/reconcile-source-timestamps', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${adminToken}`,
          },
          body: JSON.stringify({
            shopId: '8888888888888888888',
            channel: 'tiktok',
            mode: 'verified_source_map',
            sourceRef: 'tiktok_seller_center_live:readback_fail_test',
            reason: 'Verify fail-closed 500 when post-write readback mismatches',
            dryRun: false,
            items: [{ orderSn: 'TT-OTHER-SHOP-01', providerCreatedAt: Math.floor(trueNov18Ms / 1000) }],
          }),
        }),
        { ...env, DB: staleReadbackD1 } as any
      );
      assert.equal(brokenReadbackRes.status, 500);
      const brokenJson = (await brokenReadbackRes.json()) as any;
      assert.equal(brokenJson.error.code, 'PERSISTENCE_READBACK_FAILED');
      const failAuditRow = rawDb
        .prepare("SELECT description FROM audit_logs WHERE action = 'ORDER_SOURCE_TIMESTAMP_REPAIR' AND target_id = '8888888888888888888' ORDER BY created_at DESC LIMIT 1")
        .get() as any;
      assert.ok(failAuditRow && failAuditRow.description.includes('"invariantCheckPassed":false'));

      const postFailOv = await app.fetch(
        new Request('https://omihub.test/api/v1/analytics/overview?shopId=8888888888888888888&preset=today', {
          headers: { Authorization: `Bearer ${adminToken}` },
        }),
        env as any
      );
      assert.equal(
        ((await postFailOv.json()) as any).data.totalOrders,
        0,
        'Cache MUST be invalidated even when post-write readback fails with HTTP 500'
      );
    } finally {
      Date.now = origNowT4;
    }
  });

  it('T5: FE sales-report.js renders honest unreconciled GMV badge & order-fulfillment.js shows pending source date', () => {
    const salesJs = readFileSync(path.join(ANALYTICS_ROOT, 'apps/fe/js/analytics/sales-report.js'), 'utf8');
    const fulfillJs = readFileSync(path.join(ANALYTICS_ROOT, 'apps/fe/js/orders/order-fulfillment.js'), 'utf8');

    assert.ok(salesJs.includes('ORDER_GMV_UNRECONCILED'));
    assert.ok(salesJs.includes('GMV đơn sàn (chưa đối soát quyết toán)'));
    assert.ok(salesJs.includes('r35-unverified-date-badge'));

    assert.ok(fulfillJs.includes("timeZone: 'Asia/Ho_Chi_Minh'"));
    assert.ok(fulfillJs.includes('Chờ xác minh ngày nguồn'));

    // Execute sales-report.js in VM to verify DOM rendering for unreconciled GMV + unverified dates
    const rootEl = { id: 'sales-report-dynamic-root', className: '', innerHTML: '' };
    const win: any = {
      localStorage: { getItem: () => 'fake-token' },
      __OMIHUB_LIVE_STATE__: { shops: [] },
      omihubLiveApi: {
        async request(_m: string, reqPath: string) {
          if (reqPath.includes('/overview')) {
            return {
              ok: true,
              status: 200,
              json: {
                success: true,
                data: {
                  totalOrders: 5,
                  totalGmv: 461788,
                  netRevenue: 461788,
                  netProfit: null,
                  cancelledOrders: 0,
                  unverifiedCreatedAtCount: 2,
                  settlementStatus: 'PENDING',
                  gmvSourceStatus: 'ORDER_GMV_UNRECONCILED',
                  timeSeries: [{ date: '2026-11-24', orders: 5, gmv: 461788, profit: null }],
                  byChannel: [{ channel: 'shopee', orders: 4, gmv: 225788 }],
                },
              },
            };
          }
          if (reqPath.includes('/cashflow')) {
            return { ok: true, status: 200, json: { success: true, data: { gmvAmount: 461788, settlementStatus: 'PENDING' } } };
          }
          return { ok: true, status: 200, json: { success: true, data: [] } };
        },
      },
    };
    win.window = win;
    vm.runInNewContext(salesJs, {
      window: win,
      globalThis: win,
      document: {
        readyState: 'complete',
        getElementById: (id: string) => (id === 'sales-report-dynamic-root' ? rootEl : null),
        createElement: () => ({ id: '', className: '', innerHTML: '', querySelectorAll: () => [], addEventListener: () => {} }),
        body: { appendChild: () => {} },
        addEventListener: () => {},
      },
      URL,
      URLSearchParams,
      CustomEvent: class {},
      setTimeout,
      clearTimeout,
    });
    return win.OmiHubSalesReport.refresh().then(() => {
      assert.ok(rootEl.innerHTML.includes('data-settlement-badge="ORDER_GMV_UNRECONCILED"'));
      assert.ok(rootEl.innerHTML.includes('GMV đơn sàn (chưa đối soát quyết toán)'));
      assert.equal(rootEl.innerHTML.includes('data-settlement-badge="VERIFIED_SETTLED"'), false);
      assert.ok(rootEl.innerHTML.includes('r35-unverified-date-badge'));
      assert.ok(rootEl.innerHTML.includes('2 đơn chờ xác minh ngày nguồn'));
    });
  });

  it('T6: Shopee signed webhook enforces HMAC-SHA256 & preserves separate create_time vs update_time', async () => {
    const rawDb = buildTestDb();
    const d1 = createD1(rawDb);
    const r2 = createR2();
    const now = Date.UTC(2026, 10, 24, 3, 0, 0);
    const jwtSecret = 'r39-t6-shopee-jwt-secret-min-32chars!';
    const masterKey = 'r39-t6-shopee-master-key-min-32chars';
    const partnerKey = 't6-shopee-partner-secret-0123456789';

    const staffAuth = new StaffAuthService(jwtSecret);
    const adminToken = await staffAuth.issueJwt({
      id: 'usr_admin_t6',
      email: 'admin@shv.local',
      fullName: 'Admin T6',
      role: 'ADMIN',
      allowedShopIds: ['*'],
      status: 'ACTIVE',
      createdAt: now,
    });
    const env = {
      DB: d1,
      BUCKET: r2.bucket,
      OMIHUB_JWT_SECRET: jwtSecret,
      OMIHUB_MASTER_ENCRYPTION_KEY: masterKey,
      OMIHUB_ENFORCE_AUTH: 'true',
      ENVIRONMENT: 'test' as const,
    };

    const shopCreate = await app.fetch(
      new Request('https://omihub.test/api/v1/shops', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          channel: 'shopee',
          shop_id: '166563639',
          shop_name: 'Shop Shopee T6',
          partner_id: '2034478',
          partner_key: partnerKey,
        }),
      }),
      env as any
    );
    assert.equal(shopCreate.status, 200);

    const createSec = Math.floor(Date.UTC(2026, 10, 19, 10, 0, 0) / 1000);
    const updateSec = Math.floor(Date.UTC(2026, 10, 24, 2, 0, 0) / 1000);
    const webhookUrl = 'https://omihub.test/api/webhooks/shopee';
    const rawBody = JSON.stringify({
      shop_id: 166563639,
      code: 3,
      timestamp: updateSec,
      data: {
        ordersn: '261119SHOPEEHMAC1',
        status: 'SHIPPED',
        total_amount: 312000,
        create_time: createSec,
        update_time: updateSec,
      },
    });

    const forged = await app.fetch(
      new Request(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: '0'.repeat(64) },
        body: rawBody,
      }),
      env as any
    );
    assert.equal(forged.status, 401);

    const validSig = createHmac('sha256', partnerKey).update(`${webhookUrl}|${rawBody}`).digest('hex');
    const signed = await app.fetch(
      new Request(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: validSig },
        body: rawBody,
      }),
      env as any
    );
    assert.equal(signed.status, 200);
    const row = rawDb.prepare('SELECT created_at FROM orders WHERE order_sn = ?').get('261119SHOPEEHMAC1') as any;
    const cursor = rawDb.prepare('SELECT last_event_ts FROM order_event_cursors WHERE order_sn = ?').get('261119SHOPEEHMAC1') as any;
    assert.equal(row.created_at, createSec * 1000);
    assert.equal(cursor.last_event_ts, updateSec * 1000);
  });

  it('T7: supports historical untilIso slices, bounded maxPages sync-orders backfill, and repairAuthoritativeCreatedAt on poisoned orders', async () => {
    const rawDb = buildTestDb();
    try {
      const d1 = createD1(rawDb);
      const { bucket } = createR2();

      // 1. ShopeeConnector & LazadaOmsConnector honor filter.untilIso across historical windows > 15 days ago
      let capturedShopeeListUrl = '';
      const shopeeFetcher: typeof fetch = async (input) => {
        const u = String(input);
        if (u.includes('/api/v2/order/get_order_list')) {
          capturedShopeeListUrl = u;
          return new Response(JSON.stringify({ response: { order_list: [], more: false } }), { status: 200 });
        }
        return new Response(JSON.stringify({ response: { order_list: [] } }), { status: 200 });
      };
      const shopeeConn = new ShopeeConnector(shopeeFetcher);
      const authShopee: ChannelAuthContext = {
        shopId: '178449745',
        channelId: 'shopee',
        credentials: { partnerId: '2034478', partnerKey: 'k', baseUrl: 'https://partner.shopeemobile.com' },
        tokens: { accessToken: 'tok', expiresAtEpochMs: Date.now() + 3600_000 },
      };
      const untilMs = Date.now() - 18 * 24 * 60 * 60 * 1000;
      const sinceMs = Date.now() - 32 * 24 * 60 * 60 * 1000;
      await shopeeConn.fetchOrders(authShopee, {
        sinceIso: new Date(sinceMs).toISOString(),
        untilIso: new Date(untilMs).toISOString(),
        timeRangeField: 'create_time',
      });
      const parsedShopeeUrl = new URL(capturedShopeeListUrl);
      const qFrom = Number(parsedShopeeUrl.searchParams.get('time_from'));
      const qTo = Number(parsedShopeeUrl.searchParams.get('time_to'));
      assert.equal(parsedShopeeUrl.searchParams.get('time_range_field'), 'create_time');
      assert.ok(Math.abs(qTo - Math.floor(untilMs / 1000)) <= 2, 'Shopee time_to must honor untilIso');
      assert.ok(qTo - qFrom <= 15 * 24 * 60 * 60, 'Shopee window must stay within 15-day contract');
      assert.ok(qFrom < Math.floor(Date.now() / 1000) - 25 * 24 * 60 * 60, 'Shopee must fetch >15d history');

      let capturedLazadaParams: URLSearchParams | null = null;
      const lazFetcher: typeof fetch = async (input) => {
        capturedLazadaParams = new URL(String(input)).searchParams;
        return new Response(JSON.stringify({ code: '0', data: { orders: [], countTotal: 0 } }), { status: 200 });
      };
      const lazConn = new LazadaOmsConnector(lazFetcher);
      await lazConn.fetchOrders(
        {
          shopId: '200166591213',
          channelId: 'lazada',
          credentials: { partnerId: '135731', partnerKey: 'sec' },
          tokens: { accessToken: 'ltok', expiresAtEpochMs: Date.now() + 3600_000 },
        },
        {
          sinceIso: new Date(sinceMs).toISOString(),
          untilIso: new Date(untilMs).toISOString(),
        }
      );
      assert.ok(capturedLazadaParams?.get('created_before'), 'Lazada fetchOrders must forward created_before');

      // 2. WebhookIngestionService repairs poisoned orders.created_at when repairAuthoritativeCreatedAt=true even on ACK_DUPLICATE
      const webhookSvc = new WebhookIngestionService();
      const realCreatedIso = '2026-11-01T03:00:00.000Z';
      const poisonedCreatedMs = 1794347379000;
      const eventIso = '2026-11-11T00:00:00.000Z';
      rawDb
        .prepare(
          `INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, r2_payload_key, created_at, updated_at)
           VALUES ('ord_shopee_261101POISON', '178449745', '261101POISON', 'shopee', 'COMPLETED', 'DA_GIAO_HANG', 65000, 'VND', 'k', ?, ?)`
        )
        .run(poisonedCreatedMs, poisonedCreatedMs);

      const repairInput = {
        orderSn: '261101POISON',
        channel: 'shopee',
        shopId: '178449745',
        status: 'COMPLETED',
        totalAmount: 65000,
        currency: 'VND',
        providerCreatedAt: realCreatedIso,
        providerEventTimestamp: eventIso,
        items: [{ sku: 'SKU1', itemName: 'Item 1', quantity: 1, price: 65000 }],
      };
      // First pass applies event and heals created_at
      const firstRes = await webhookSvc.ingestOrderWebhook(bucket, d1, JSON.stringify(repairInput), repairInput, {
        repairAuthoritativeCreatedAt: true,
      });
      assert.equal(firstRes.createdAtMs, Date.parse(realCreatedIso));
      const rowAfter1 = rawDb.prepare('SELECT created_at FROM orders WHERE order_sn = ?').get('261101POISON') as any;
      assert.equal(rowAfter1.created_at, Date.parse(realCreatedIso));

      // Re-poison created_at in D1 and replay exact duplicate cursor -> repairAuthoritativeCreatedAt must still heal on ACK_DUPLICATE
      rawDb.prepare('UPDATE orders SET created_at = ? WHERE order_sn = ?').run(poisonedCreatedMs, '261101POISON');
      const dupRes = await webhookSvc.ingestOrderWebhook(bucket, d1, JSON.stringify(repairInput), repairInput, {
        skipIfUnchanged: true,
        repairAuthoritativeCreatedAt: true,
      });
      assert.equal(dupRes.action, 'ACK_DUPLICATE');
      assert.equal(dupRes.createdAtMs, Date.parse(realCreatedIso));
      const rowAfter2 = rawDb.prepare('SELECT created_at FROM orders WHERE order_sn = ?').get('261101POISON') as any;
      assert.equal(rowAfter2.created_at, Date.parse(realCreatedIso));
    } finally {
      rawDb.close();
    }
  });

  it('T8: HTTP POST /api/v1/shops/:shopId/sync-orders enforces RBAC on repairCreatedAt, clamps maxPages<=5, stops stalled cursors, and heals poisoned created_at', async () => {
    const rawDb = buildTestDb();
    const d1 = createD1(rawDb);
    const { bucket } = createR2();
    const now = Date.UTC(2026, 11, 2, 6, 0, 0);
    const jwtSecret = 'r39-t8-sync-orders-jwt-secret-32c!';
    const masterKey = 'r39-t8-sync-orders-master-key-32c';

    const staffAuth = new StaffAuthService(jwtSecret);
    const credSvc = new ShopCredentialsService(masterKey);
    await credSvc.upsertShop(d1 as any, {
      id: 'shop_shopee_178449745',
      channel: 'shopee',
      shop_id: '178449745',
      shop_name: 'Shopee T8',
      partner_id: '2034478',
      partner_key: 't8_partner_key',
      access_token: 't8_access',
      refresh_token: 't8_refresh',
      token_expire_at: Math.max(now, Date.now()) + 86400_000,
    });

    const packerToken = await staffAuth.issueJwt({
      id: 'usr_packer_t8',
      email: 'packer@shv.local',
      fullName: 'Packer T8',
      role: 'PACKER',
      allowedShopIds: ['178449745'],
      status: 'ACTIVE',
      createdAt: now,
    });
    const otherShopOpToken = await staffAuth.issueJwt({
      id: 'usr_op_other_t8',
      email: 'other@shv.local',
      fullName: 'Other Operator T8',
      role: 'OPERATOR',
      allowedShopIds: ['166563639'],
      status: 'ACTIVE',
      createdAt: now,
    });
    const adminToken = await staffAuth.issueJwt({
      id: 'usr_admin_t8',
      email: 'admin@shv.local',
      fullName: 'Admin T8',
      role: 'ADMIN',
      allowedShopIds: ['*'],
      status: 'ACTIVE',
      createdAt: now,
    });

    const env = {
      DB: d1,
      BUCKET: bucket,
      OMIHUB_JWT_SECRET: jwtSecret,
      OMIHUB_MASTER_ENCRYPTION_KEY: masterKey,
      OMIHUB_ENFORCE_AUTH: 'true',
      ENVIRONMENT: 'test' as const,
    };

    const poisonedCreatedMs = 1794347379000;
    const realCreateSec = Math.floor(Date.UTC(2026, 10, 1, 3, 10, 0) / 1000);
    rawDb
      .prepare(
        `INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, r2_payload_key, created_at, updated_at)
         VALUES ('ord_shopee_261101SYNCPOISON', '178449745', '261101SYNCPOISON', 'shopee', 'COMPLETED', 'DA_GIAO_HANG', 65000, 'VND', 'k', ?, ?)`
      )
      .run(poisonedCreatedMs, poisonedCreatedMs);

    // 1. RBAC checks: low-privilege PACKER rejected for repairCreatedAt=true; cross-shop ADMIN rejected
    const packerForbidden = await app.fetch(
      new Request('https://omihub.test/api/v1/shops/178449745/sync-orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${packerToken}` },
        body: JSON.stringify({ channel: 'shopee', repairCreatedAt: true }),
      }),
      env as any
    );
    assert.equal(packerForbidden.status, 403);

    const crossShopForbidden = await app.fetch(
      new Request('https://omihub.test/api/v1/shops/178449745/sync-orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${otherShopOpToken}` },
        body: JSON.stringify({ channel: 'shopee', repairCreatedAt: true }),
      }),
      env as any
    );
    assert.equal(crossShopForbidden.status, 403);

    const originalFetch = globalThis.fetch;
    let listCalls = 0;
    let stalledCalls = 0;
    let mode: 'paginate' | 'stalled' = 'paginate';
    try {
      globalThis.fetch = async (input: RequestInfo | URL) => {
        const urlStr = String(input);
        if (urlStr.includes('/api/v2/order/get_order_list')) {
          if (mode === 'stalled') {
            stalledCalls++;
            return new Response(
              JSON.stringify({
                error: '',
                response: { order_list: [{ order_sn: '261101STALL' }], more: true, next_cursor: 'SAME_CUR' },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          listCalls++;
          const u = new URL(urlStr);
          const cur = u.searchParams.get('cursor') || '';
          const next = `CUR_${listCalls}`;
          return new Response(
            JSON.stringify({
              error: '',
              response: {
                order_list: [{ order_sn: cur ? `261101PAGE_${listCalls}` : '261101SYNCPOISON' }],
                more: true,
                next_cursor: next,
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (urlStr.includes('/api/v2/order/get_order_detail')) {
          const u = new URL(urlStr);
          const sns = (u.searchParams.get('order_sn_list') || '').split(',').filter(Boolean);
          return new Response(
            JSON.stringify({
              error: '',
              response: {
                order_list: sns.map((sn) => ({
                  order_sn: sn,
                  order_status: 'COMPLETED',
                  total_amount: 65000,
                  currency: 'VND',
                  create_time: realCreateSec,
                  update_time: Math.floor(Date.UTC(2026, 10, 12, 1, 0, 0) / 1000),
                  buyer_user: { buyer_username: 'buyer_t8' },
                  recipient_address: { name: 'Buyer T8' },
                  item_list: [{ item_sku: 'SKU_T8', item_name: 'Item T8', model_quantity_purchased: 1, model_discounted_price: 65000 }],
                })),
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response('{}', { status: 404 });
      };

      // 2. maxPages=10 is clamped to 5, repairs poisoned order timestamp & pulls subsequent pages
      const res = await app.fetch(
        new Request('https://omihub.test/api/v1/shops/178449745/sync-orders', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
          body: JSON.stringify({
            channel: 'Shopee',
            sinceIso: new Date(now - 32 * 86400_000).toISOString(),
            untilIso: new Date(now - 18 * 86400_000).toISOString(),
            timeRangeField: 'create_time',
            maxPages: 10,
            repairCreatedAt: true,
          }),
        }),
        env as any
      );
      assert.equal(res.status, 200);
      const body = (await res.json()) as any;
      assert.equal(body.success, true);
      assert.equal(body.data.pagesFetched, 5, 'maxPages > 5 must clamp at 5');
      assert.equal(body.data.syncedCount, 5);
      assert.equal(listCalls, 5);
      const healedRow = rawDb.prepare('SELECT created_at FROM orders WHERE order_sn = ?').get('261101SYNCPOISON') as any;
      assert.equal(healedRow.created_at, realCreateSec * 1000);

      // 3. Stalled cursor (nextCursor === cursor) stops cleanly without looping to 5
      mode = 'stalled';
      const stalledRes = await app.fetch(
        new Request('https://omihub.test/api/v1/shops/178449745/sync-orders', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
          body: JSON.stringify({ channel: 'shopee', cursor: 'SAME_CUR', maxPages: 5 }),
        }),
        env as any
      );
      assert.equal(stalledRes.status, 200);
      const stalledBody = (await stalledRes.json()) as any;
      assert.equal(stalledBody.data.pagesFetched, 1);
      assert.equal(stalledCalls, 1);
    } finally {
      globalThis.fetch = originalFetch;
      rawDb.close();
    }
  });
});
