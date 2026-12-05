import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import http from 'node:http';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import vm from 'node:vm';
import { app } from '../../services/app/src/index.ts';
import { StaffAuthService } from '../../services/app/src/modules/auth/staff-auth.service.ts';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';
import {
  TIKTOK_SELLER_ORDER_LIST,
  TIKTOK_SELLER_REGISTRY,
  TIKTOK_SELLER_CENTER_PROVIDER_LABEL,
  SELLER_CENTER_SYNC_BATCH_CAP,
  PROVIDER_STATUS_MAPPING_EVIDENCE,
  parseSellerCenterSellerRegistry,
  parseSellerCenterOrderPage,
  resolveVerifiedSellerCenterOmsStatus,
  mapSellerCenterPageToVerifiedCoreOrders,
  maskSellerCenterIdentity,
  buildSellerCenterEndpointAttestation,
  verifySellerCenterEndpointAttestation,
  sanitizeSellerCarrierName,
  sanitizeSellerHttpsImageUrl,
  resolveSellerOrderShippingCarrier,
} from '../../services/app/src/modules/channels/tiktok/tiktok-seller-private-readmodel.ts';
import {
  TikTokBridgeService,
  OFFICIAL_SELLER_CENTER_ORIGINS,
  computeProviderConnectionState,
  resolveAndValidateIngestOrderStatus,
} from '../../services/app/src/modules/channels/tiktok/tiktok-bridge.service.ts';
import {
  validateLoopbackCdpUrl,
  validateHttpOrigin,
  validateBoundedSyncOptions,
  detectSellerChallengeOrLoginRedirect,
  readSellerCenterOrdersBounded,
  summarizeSellerOrderPage,
} from '../../services/app/src/modules/channels/tiktok/tiktok-seller-endpoint-reader.mjs';

const sellerId = '1234567890123456789'; // Synthetic, never a real owner account.

const registry = {
  code: 0,
  data: {
    sellers_data: {
      fake_group: {
        global_seller: {
          seller_map: [
            { seller_id: sellerId, region: 'VN', shop_name: 'Fictional Shop', is_visible: true },
            { seller_id: '987654321234567890', region: 'US', shop_name: 'Outside Region', is_visible: false },
          ],
        },
      },
    },
  },
};

function sourceOrder() {
  return {
    main_order_id: 'TEST-ORDER-001',
    trade_order_module: { create_time: '1710000000', update_time: '1710000010' },
    order_status_module: [
      { order_line_id: 'LINE-1', main_order_status: 2, main_sub_order_status: 0, sku_display_status: 4 },
    ],
    fulfillment_module: [{ fulfill_unit_id: 'FU-1', fulfillment_status_v2: 1 }],
    sku_module: [{
      sku_id: 'SKU-1',
      product_id: 'PRODUCT-1',
      seller_sku_name: 'TEST-SKU',
      product_name: 'Synthetic Item',
      sku_name: 'Variant',
      quantity: 0,
      sku_unit_price: { price_val: '12345', currency: 'VND' },
      sku_total_price: { price_val: '0', currency: 'VND' },
      buyer_phone: 'MUST_NOT_BE_COPIED',
    }],
    delivery_module: [{ last_tracking_no: 'TRACKING-ONLY', package_sub_status: 4 }],
    buyer_info_module: { buyer_nickname: 'MUST_NOT_BE_COPIED' },
  };
}

function payload(orders: unknown[] = [sourceOrder()]) {
  return {
    code: 0,
    data: {
      offset: 0,
      count: orders.length,
      total_count: orders.length,
      main_orders: orders,
      next_cursor_token: 'NEXT_CURSOR',
      has_more: true,
    },
  };
}

describe('R39 TikTok authenticated Seller Center private response contract, read-only', () => {
  it('names the observed Seller Center endpoints, NOT official Partner API', () => {
    assert.equal(TIKTOK_SELLER_ORDER_LIST, '/api/fulfillment/order/list');
    assert.equal(TIKTOK_SELLER_REGISTRY, '/api/v1/seller/workbench/get_all_sellers');
  });

  it('reads seller candidates only from a successful registry response', () => {
    const shops = parseSellerCenterSellerRegistry(registry);
    assert.equal(shops.length, 2);
    assert.deepEqual(shops[0], {sellerId, region:'VN',shopName:'Fictional Shop',isVisible:true});
    assert.throws(() => parseSellerCenterSellerRegistry({code:403,data:registry.data}), /REGISTRY_REJECTED/);
  });

  it('requires a seller ID actually seen in the session registry; does not invent shop', () => {
    assert.throws(() => parseSellerCenterOrderPage(payload(), sellerId, []), /IDENTITY_UNVERIFIED/);
    assert.throws(() => parseSellerCenterOrderPage(payload(), 'fake-shop', ['fake-shop']), /IDENTITY_UNVERIFIED/);
    assert.equal(parseSellerCenterOrderPage(payload(), sellerId, [sellerId]).sellerId,sellerId);
  });

  it('preserves raw provider numeric status fields, SKU, timestamps and pagination', () => {
    const page = parseSellerCenterOrderPage(payload(), sellerId, [sellerId]);
    assert.equal(page.source, 'TIKTOK_SELLER_CENTER_PRIVATE_ENDPOINT');
    assert.equal(page.pageCount, 1);
    assert.equal(page.totalCount, 1);
    assert.equal(page.hasMore, true);
    assert.equal(page.nextCursorToken, 'NEXT_CURSOR');
    assert.equal(page.orders[0].lineStatuses[0].mainOrderStatus, 2);
    assert.equal(page.orders[0].lineStatuses[0].mainSubOrderStatus, 0);
    assert.equal(page.orders[0].fulfillmentStatuses[0], 1);
    assert.equal(page.orders[0].packageStatuses[0], 4);
    assert.equal(page.orders[0].trackingNumbers[0], 'TRACKING-ONLY');
    assert.equal(page.orders[0].items[0].quantity, 0);
    assert.equal(page.orders[0].items[0].itemTotalValue, '0');
    assert.equal(page.orders[0].createTimeRaw, '1710000000');
    // No label like SHIPPED, PACKED or DELIVERED was guessed from tracking.
    assert.equal('omsStatus' in page.orders[0], false);
    assert.equal('shippingStatus' in page.orders[0], false);
    // Recipient/phone/account data never leaves the provider response into the read-model.
    assert.equal(JSON.stringify(page).includes('MUST_NOT_BE_COPIED'), false);
  });

  it('distinguishes missing provider status from observed zero and does not fake a status', () => {
    const item = sourceOrder() as Record<string, unknown>;
    item.order_status_module = [];
    const page = parseSellerCenterOrderPage(payload([item]), sellerId, [sellerId]);
    assert.equal(page.orders[0].statusComplete, false);
    assert.deepEqual(page.orders[0].warnings, ['PROVIDER_STATUS_UNVERIFIED']);
    assert.deepEqual(page.orders[0].lineStatuses, []);
    assert.equal(page.orders[0].fulfillmentStatuses[0], 1);
  });

  it('preserves an observed zero-order page', () => {
    const p = payload([]);
    p.data.has_more = false;
    p.data.next_cursor_token = '';
    const page = parseSellerCenterOrderPage(p, sellerId, [sellerId]);
    assert.equal(page.totalCount, 0);
    assert.equal(page.pageCount, 0);
    assert.deepEqual(page.orders, []);
    assert.equal(page.nextCursorToken, null);
  });

  it('fails closed on HTTP200 responses with provider application errors', () => {
    assert.throws(() => parseSellerCenterOrderPage({code:1001,data:payload().data},sellerId,[sellerId]), /ORDER_LIST_REJECTED/);
    assert.throws(() => parseSellerCenterOrderPage({data:payload().data},sellerId,[sellerId]), /ORDER_LIST_REJECTED/);
  });

  it('rejects missing pagination and invalid orders instead of silently returning empty success', () => {
    const broken = payload();
    delete (broken.data as any).has_more;
    assert.throws(() => parseSellerCenterOrderPage(broken,sellerId,[sellerId]), /PAGINATION_INVALID/);
    assert.throws(() => parseSellerCenterOrderPage({code:0,data:{total_count:0,has_more:false}},sellerId,[sellerId]), /MAIN_ORDERS_MISSING/);
    const row = sourceOrder() as Record<string, unknown>;
    delete row.main_order_id;
    assert.throws(() => parseSellerCenterOrderPage(payload([row]),sellerId,[sellerId]), /ORDER_ID_MISSING/);
  });

  it('rejects duplicate order IDs inside a page, never double-imports by accident', () => {
    assert.throws(() => parseSellerCenterOrderPage(payload([sourceOrder(),sourceOrder()]),sellerId,[sellerId]), /DUPLICATE_ORDER_ID/);
  });

  it('never turns invalid quantity/amount into a fabricated 0', () => {
    const row = sourceOrder() as Record<string, unknown>;
    (row.sku_module as any)[0].quantity = undefined;
    (row.sku_module as any)[0].sku_unit_price = null;
    const page = parseSellerCenterOrderPage(payload([row]),sellerId,[sellerId]);
    assert.equal(page.orders[0].items[0].quantity, null);
    assert.equal(page.orders[0].items[0].itemPriceValue, null);
    assert.equal(page.orders[0].items[0].itemTotalValue, '0');
  });

  it('rejects external or credential-bearing CDP connections', () => {
    assert.equal(validateLoopbackCdpUrl('http://127.0.0.1:19422'), 'http://127.0.0.1:19422');
    assert.throws(() => validateLoopbackCdpUrl('https://127.0.0.1:19422'), /CDP_LOOPBACK_ONLY/);
    assert.throws(() => validateLoopbackCdpUrl('http://example.com:19422'), /CDP_LOOPBACK_ONLY/);
    assert.throws(() => validateLoopbackCdpUrl('http://user:pass@127.0.0.1:19422'), /CDP_LOOPBACK_ONLY/);
    assert.throws(() => validateLoopbackCdpUrl('http://127.0.0.1:80'), /CDP_LOOPBACK_ONLY/);
  });

  it('produces a privacy-minimal live read summary and zero write counts', () => {
    const page = parseSellerCenterOrderPage(payload(), sellerId, [sellerId]);
    const summary = summarizeSellerOrderPage(page);
    assert.equal(summary.ordersOnPage, 1);
    assert.equal(summary.skuRows, 1);
    assert.equal(summary.completeStatusRows, 1);
    assert.equal(summary.d1Writes, 0);
    assert.equal(summary.sellerSideWrites, 0);
    assert.equal(JSON.stringify(summary).includes(sellerId), false);
    assert.equal(JSON.stringify(summary).includes('TEST-ORDER-001'), false);
  });

  it('T1: maps only live-verified per-order status tuples and fails closed on unverified or mixed codes', () => {
    assert.ok(PROVIDER_STATUS_MAPPING_EVIDENCE.length >= 5);

    const shipped = resolveVerifiedSellerCenterOmsStatus({
      lineStatuses: [{ orderLineId: 'L1', mainOrderStatus: 102, mainSubOrderStatus: 305, skuDisplayStatus: 121 }],
    });
    assert.deepEqual(shipped, {
      verified: true,
      omsStatus: 'SHIPPED',
      providerUiLabel: 'Đang trung chuyển',
      tupleKey: '102:305:121',
      reason: 'VERIFIED',
    });

    const delivered = resolveVerifiedSellerCenterOmsStatus({
      lineStatuses: [{ orderLineId: 'L1', mainOrderStatus: 102, mainSubOrderStatus: 310, skuDisplayStatus: 122 }],
    });
    assert.deepEqual(delivered, {
      verified: true,
      omsStatus: 'DELIVERED',
      providerUiLabel: 'Đã giao hàng',
      tupleKey: '102:310:122',
      reason: 'VERIFIED',
    });

    const completed = resolveVerifiedSellerCenterOmsStatus({
      lineStatuses: [{ orderLineId: 'L1', mainOrderStatus: 103, mainSubOrderStatus: 0, skuDisplayStatus: 130 }],
    });
    assert.deepEqual(completed, {
      verified: true,
      omsStatus: 'COMPLETED',
      providerUiLabel: 'Đã hoàn thành',
      tupleKey: '103:0:130',
      reason: 'VERIFIED',
    });

    const cancelled = resolveVerifiedSellerCenterOmsStatus({
      lineStatuses: [{ orderLineId: 'L1', mainOrderStatus: 104, mainSubOrderStatus: 0, skuDisplayStatus: 140 }],
    });
    assert.deepEqual(cancelled, {
      verified: true,
      omsStatus: 'CANCELLED',
      providerUiLabel: 'Đã hủy',
      tupleKey: '104:0:140',
      reason: 'VERIFIED',
    });

    // Unobserved 101 or unknown sub-status MUST fail closed (never READY_TO_SHIP)
    const unverified101 = resolveVerifiedSellerCenterOmsStatus({
      lineStatuses: [{ orderLineId: 'L1', mainOrderStatus: 101, mainSubOrderStatus: 0, skuDisplayStatus: 110 }],
    });
    assert.equal(unverified101.verified, false);
    assert.equal(unverified101.omsStatus, null);
    assert.equal(unverified101.reason, 'PROVIDER_STATUS_UNVERIFIED');

    // T2: Live-verified 101 tuples (101:1:111 READY_TO_SHIP, 101:2:112 / 101:202:115 PROCESSED)
    const rts = resolveVerifiedSellerCenterOmsStatus({
      lineStatuses: [{ orderLineId: 'L1', mainOrderStatus: 101, mainSubOrderStatus: 1, skuDisplayStatus: 111 }],
    });
    assert.equal(rts.verified, true);
    assert.equal(rts.omsStatus, 'READY_TO_SHIP');
    assert.equal(rts.tupleKey, '101:1:111');

    const atp = resolveVerifiedSellerCenterOmsStatus({
      lineStatuses: [{ orderLineId: 'L1', mainOrderStatus: 101, mainSubOrderStatus: 2, skuDisplayStatus: 112 }],
    });
    assert.equal(atp.verified, true);
    assert.equal(atp.omsStatus, 'PROCESSED');

    const atpV2 = resolveVerifiedSellerCenterOmsStatus({
      lineStatuses: [{ orderLineId: 'L1', mainOrderStatus: 101, mainSubOrderStatus: 202, skuDisplayStatus: 115 }],
    });
    assert.equal(atpV2.verified, true);
    assert.equal(atpV2.omsStatus, 'PROCESSED');

    // Verify latest_tts_time maps through parseSellerCenterOrderPage -> shipByDate
    const rawRts = sourceOrder() as any;
    rawRts.main_order_id = 'TT-RTS-101-SLA';
    rawRts.trade_order_module.latest_tts_time = '1796489999';
    rawRts.order_status_module = [{ order_line_id: 'L1', main_order_status: 101, main_sub_order_status: 1, sku_display_status: 111 }];
    rawRts.sku_module[0].quantity = 1;
    rawRts.sku_module[0].sku_total_price = { price_val: '12345', currency: 'VND' };
    const rtsMapped = mapSellerCenterPageToVerifiedCoreOrders(parseSellerCenterOrderPage(payload([rawRts]), sellerId, [sellerId]), sellerId);
    assert.equal(rtsMapped.verifiedOrders.length, 1);
    assert.equal(rtsMapped.verifiedOrders[0].status, 'READY_TO_SHIP');
    assert.equal(rtsMapped.verifiedOrders[0].shipByDate, 1796489999 * 1000);

    // Mixed multi-line statuses MUST fail closed
    const mixed = resolveVerifiedSellerCenterOmsStatus({
      lineStatuses: [
        { orderLineId: 'L1', mainOrderStatus: 102, mainSubOrderStatus: 305, skuDisplayStatus: 121 },
        { orderLineId: 'L2', mainOrderStatus: 104, mainSubOrderStatus: 0, skuDisplayStatus: 140 },
      ],
    });
    assert.equal(mixed.verified, false);
    assert.equal(mixed.omsStatus, null);
    assert.equal(mixed.reason, 'MIXED_LINE_STATUS_UNVERIFIED');
  });

  it('T1: mapSellerCenterPageToVerifiedCoreOrders enforces shop scope and separates verified vs blocked orders', () => {
    const validShipped = sourceOrder() as any;
    validShipped.main_order_id = 'TT-VERIFIED-102-305';
    validShipped.order_status_module = [
      { order_line_id: 'L1', main_order_status: 102, main_sub_order_status: 305, sku_display_status: 121 },
    ];
    validShipped.sku_module[0].quantity = 2;
    validShipped.sku_module[0].sku_unit_price = { price_val: '150000', currency: 'VND' };
    validShipped.sku_module[0].sku_total_price = { price_val: '300000', currency: 'VND' };

    const unverifiedOrder = sourceOrder() as any;
    unverifiedOrder.main_order_id = 'TT-UNVERIFIED-101';
    unverifiedOrder.order_status_module = [
      { order_line_id: 'L2', main_order_status: 101, main_sub_order_status: 0, sku_display_status: 110 },
    ];
    unverifiedOrder.sku_module[0].quantity = 1;
    unverifiedOrder.sku_module[0].sku_total_price = { price_val: '12345', currency: 'VND' };

    const page = parseSellerCenterOrderPage(payload([validShipped, unverifiedOrder]), sellerId, [sellerId]);
    assert.throws(
      () => mapSellerCenterPageToVerifiedCoreOrders(page, '9999999999999999999'),
      /SHOP_SCOPE_MISMATCH/,
    );

    const mapped = mapSellerCenterPageToVerifiedCoreOrders(page, sellerId);
    assert.equal(mapped.verifiedOrders.length, 1);
    assert.equal(mapped.verifiedOrders[0].orderSn, 'TT-VERIFIED-102-305');
    assert.equal(mapped.verifiedOrders[0].status, 'SHIPPED');
    assert.equal(mapped.verifiedOrders[0].totalAmount, 300000);
    assert.equal(mapped.blockedOrders.length, 1);
    assert.equal(mapped.blockedOrders[0].orderSn, 'TT-UNVERIFIED-101');
    assert.equal(mapped.blockedOrders[0].reason, 'PROVIDER_STATUS_UNVERIFIED');
  });

  it('T1 regression: TikTokBridgeService.ingestSnapshot rejects missing/unknown/numeric status and wrong shopId with 0 writes', async () => {
    const bridge = new TikTokBridgeService();
    let webhookCalls = 0;
    const mockDb = {
      prepare(sql: string) {
        return {
          bind(..._args: unknown[]) {
            return {
              async first() {
                if (sql.includes('FROM shops')) return { channel: 'tiktok' };
                return null;
              },
              async run() {
                return { meta: { changes: 1 } };
              },
            };
          },
        };
      },
    } as any;
    const mockBucket = {
      async put() {
        throw new Error('R2_PUT_MUST_NOT_RUN_ON_REJECTED_ORDER');
      },
    } as any;
    const mockWebhook = {
      async ingestOrderWebhook() {
        webhookCalls++;
        return { success: true, action: 'APPLY_NEW' };
      },
    };

    const res = await bridge.ingestSnapshot(
      mockDb,
      mockBucket,
      sellerId,
      [
        // 1. Missing status (previously defaulted to READY_TO_SHIP!)
        { orderSn: 'ORD-MISSING-STATUS', status: '' as any },
        // 2. Raw numeric status
        { orderSn: 'ORD-NUMERIC-STATUS', status: 102 as any },
        // 3. Explicit UNKNOWN status
        { orderSn: 'ORD-UNKNOWN-STATUS', status: 'UNKNOWN' },
        // 4. Unverified raw lineStatuses (101)
        {
          orderSn: 'ORD-RAW-101',
          lineStatuses: [{ orderLineId: 'L1', mainOrderStatus: 101, mainSubOrderStatus: 0, skuDisplayStatus: 110 }],
        } as any,
        // 5. Foreign shopId in order row
        { orderSn: 'ORD-WRONG-SHOP', status: 'SHIPPED', shopId: '9876543210987654321' } as any,
      ],
      mockWebhook,
    );

    assert.equal(webhookCalls, 0, 'Must perform 0 webhook/D1/R2 writes for unverified status or mismatched shop');
    assert.equal(res.ingested, 0);
    assert.equal(res.rejected, 5);
    assert.equal(res.errors.length, 5);
    assert.equal(res.errors[0].reason, 'UNVERIFIED_OR_MISSING_ORDER_STATUS');
    assert.equal(res.errors[1].reason, 'UNVERIFIED_OR_MISSING_ORDER_STATUS');
    assert.equal(res.errors[2].reason, 'UNVERIFIED_OR_MISSING_ORDER_STATUS');
    assert.equal(res.errors[3].reason, 'PROVIDER_STATUS_UNVERIFIED');
    assert.equal(res.errors[4].reason, 'ORDER_SHOP_ID_MISMATCH');

    assert.deepEqual(
      resolveAndValidateIngestOrderStatus({
        lineStatuses: [{ orderLineId: 'L1', mainOrderStatus: 102, mainSubOrderStatus: 310, skuDisplayStatus: 122 }],
      }),
      { ok: true, status: 'DELIVERED' },
    );
  });

  it('T2: buildSellerCenterEndpointAttestation & verifySellerCenterEndpointAttestation enforce digest, origin, masking, and freshness', () => {
    const now = Date.now();
    const order = sourceOrder() as any;
    order.order_status_module = [
      { order_line_id: 'L1', main_order_status: 102, main_sub_order_status: 305, sku_display_status: 121 },
    ];
    const page = parseSellerCenterOrderPage(payload([order]), sellerId, [sellerId]);
    const att = buildSellerCenterEndpointAttestation({
      identity: {
        sellerId,
        region: 'VN',
        shopName: 'Shop 0909123456 owner@shop.vn',
        isVisible: true,
      },
      page,
      verifiedAtEpochMs: now,
      nonce: 'attest_nonce_0123456789abcdef',
    });

    assert.equal(att.maskedAccountIdentity.includes('0909123456'), false);
    assert.equal(att.maskedAccountIdentity.includes('owner@shop.vn'), false);
    assert.equal(att.maskedAccountIdentity.includes('*'), true);
    assert.equal(att.verifiedStatusCount, 1);

    const verified = verifySellerCenterEndpointAttestation(att, sellerId, now, OFFICIAL_SELLER_CENTER_ORIGINS);
    assert.equal(verified.ok, true);

    const wrongShop = verifySellerCenterEndpointAttestation(att, '9999999999999999999', now, OFFICIAL_SELLER_CENTER_ORIGINS);
    assert.equal(wrongShop.ok, false);
    if (!wrongShop.ok) assert.equal(wrongShop.code, 'SHOP_IDENTITY_MISMATCH');

    const tampered = verifySellerCenterEndpointAttestation(
      { ...att, totalCount: 9999 },
      sellerId,
      now,
      OFFICIAL_SELLER_CENTER_ORIGINS,
    );
    assert.equal(tampered.ok, false);
    if (!tampered.ok) assert.equal(tampered.code, 'INVALID_SELLER_VERIFICATION_PROOF');

    const stale = verifySellerCenterEndpointAttestation(att, sellerId, now + 400_000, OFFICIAL_SELLER_CENTER_ORIGINS);
    assert.equal(stale.ok, false);

    const badOrigin = verifySellerCenterEndpointAttestation(
      { ...att, verifiedSellerOrigin: 'https://evil.example.com' },
      sellerId,
      now,
      OFFICIAL_SELLER_CENTER_ORIGINS,
    );
    assert.equal(badOrigin.ok, false);

    assert.equal(validateHttpOrigin('https://shophuyvan-analytics.nghiemchihuy.workers.dev'), 'https://shophuyvan-analytics.nghiemchihuy.workers.dev');
    assert.throws(() => validateHttpOrigin('http://example.com'), /HTTPS_OR_LOOPBACK_ONLY/);
    assert.equal(maskSellerCenterIdentity({ sellerId, shopName: null }).includes('*'), true);
  });

  it('T2 E2E Core API: attests 19-digit Seller Center provider with 0 order writes, honest VERIFIED state, RBAC, replay guard, and recovery', async () => {
    const analyticsRoot = path.resolve(import.meta.dirname, '../..');
    const migrationsDir = path.join(analyticsRoot, 'services/app/migrations');
    const rawDb = new DatabaseSync(':memory:');
    for (const file of readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort()) {
      rawDb.exec(readFileSync(path.join(migrationsDir, file), 'utf8'));
    }

    const db = createD1(rawDb);
    const r2 = createR2();
    const now = Date.now();
    const jwtSecret = 't2-test-jwt-secret-minimum-32-chars-!!';
    const masterKey = 't2-test-master-key-minimum-32-chars!!';
    const bridgeSecret = 't2-test-bridge-secret-min-32-chars!!';

    // Seed another channel shop for WRONG_CHANNEL_SHOP checks
    rawDb.exec(`
      INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, created_at, updated_at)
      VALUES ('shop_shopee_178449745', 'shopee', '178449745', 'Shopee Main', 'ACTIVE', ${now}, ${now});
    `);

    const env = {
      DB: db,
      BUCKET: r2.bucket,
      EVIDENCE_BUCKET: r2.bucket,
      OMIHUB_JWT_SECRET: jwtSecret,
      OMIHUB_MASTER_ENCRYPTION_KEY: masterKey,
      OMIHUB_ENFORCE_AUTH: 'true',
      TIKTOK_BRIDGE_SECRET: bridgeSecret,
      ENVIRONMENT: 'test' as const,
    };

    const staffAuth = new StaffAuthService(jwtSecret);
    const adminToken = await staffAuth.issueJwt({
      id: 'usr_admin_t2',
      email: 'admin@omihub.local',
      fullName: 'Admin T2',
      role: 'ADMIN',
      allowedShopIds: ['*'],
      status: 'ACTIVE',
      createdAt: now,
    });
    const packerToken = await staffAuth.issueJwt({
      id: 'usr_packer_t2',
      email: 'packer@omihub.local',
      fullName: 'Packer T2',
      role: 'PACKER',
      allowedShopIds: ['*'],
      status: 'ACTIVE',
      createdAt: now,
    });
    const scopedOpToken = await staffAuth.issueJwt({
      id: 'usr_op_t2',
      email: 'op@omihub.local',
      fullName: 'Scoped Op T2',
      role: 'OPERATOR',
      allowedShopIds: ['9999999999999999998'],
      status: 'ACTIVE',
      createdAt: now,
    });

    const call = (p: string, method = 'GET', token?: string, body?: unknown) =>
      app.fetch(
        new Request(`https://omihub.test${p}`, {
          method,
          headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        }),
        env as any,
      );

    const shipOrder = sourceOrder() as any;
    shipOrder.order_status_module = [
      { order_line_id: 'L1', main_order_status: 102, main_sub_order_status: 305, sku_display_status: 121 },
    ];
    const page = parseSellerCenterOrderPage(payload([shipOrder]), sellerId, [sellerId]);
    const att1 = buildSellerCenterEndpointAttestation({
      identity: { sellerId, region: 'VN', shopName: 'Huy Van TikTok Test', isVisible: true },
      page,
      verifiedAtEpochMs: now,
      nonce: 't2_e2e_nonce_000001_abcdef',
    });

    // 1. Unauthenticated -> 401
    assert.equal(
      (await call('/api/v1/channels/tiktok/bridge/attest-seller-center', 'POST', undefined, { shopId: sellerId, attestation: att1 })).status,
      401,
    );
    // 2. Role RBAC -> 403 for PACKER
    assert.equal(
      (await call('/api/v1/channels/tiktok/bridge/attest-seller-center', 'POST', packerToken, { shopId: sellerId, attestation: att1 })).status,
      403,
    );
    // 3. Cross-shop OPERATOR -> 403
    assert.equal(
      (await call('/api/v1/channels/tiktok/bridge/attest-seller-center', 'POST', scopedOpToken, { shopId: sellerId, attestation: att1 })).status,
      403,
    );
    // 4. Forbidden credential leak rejected 400
    assert.equal(
      (await call('/api/v1/channels/tiktok/bridge/attest-seller-center', 'POST', adminToken, { shopId: sellerId, attestation: att1, cookie: 'leak' })).status,
      400,
    );
    // 5. Wrong channel shop -> 403 WRONG_CHANNEL_SHOP
    const attShopee = buildSellerCenterEndpointAttestation({
      identity: { sellerId: '178449745', region: 'VN', shopName: 'Shopee Main', isVisible: true },
      page: parseSellerCenterOrderPage(payload([shipOrder]), '178449745', ['178449745']),
      verifiedAtEpochMs: now,
      nonce: 't2_e2e_nonce_wrong_channel_01',
    });
    assert.equal(
      (await call('/api/v1/channels/tiktok/bridge/attest-seller-center', 'POST', adminToken, { shopId: '178449745', attestation: attShopee })).status,
      403,
    );

    // 6. Happy path: ADMIN attests 19-digit Seller Center shop -> VERIFIED (NOT CONNECTED!), 0 orders inserted
    const okRes = await call('/api/v1/channels/tiktok/bridge/attest-seller-center', 'POST', adminToken, {
      shopId: sellerId,
      attestation: att1,
      hostLabel: 'TEST_CHROME_CDP',
    });
    assert.equal(okRes.status, 200);
    const okJson = (await okRes.json()) as any;
    assert.equal(okJson.success, true);
    assert.equal(okJson.data.providerLabel, TIKTOK_SELLER_CENTER_PROVIDER_LABEL);
    assert.equal(okJson.data.shopId, sellerId);
    assert.equal(okJson.data.authStatus, 'VERIFIED');
    assert.equal(okJson.data.providerConnectionState, 'VERIFIED');
    assert.equal(okJson.data.status.effectiveStatus, 'CONNECTED_VERIFIED');
    assert.equal(okJson.data.status.sourceMode, 'TIKTOK_SELLER_CENTER_PRIVATE_ENDPOINT');
    assert.equal(okJson.data.status.officialPartnerApiAuthorized, false);
    assert.equal(okJson.data.d1OrderWrites, 0);

    const ordersCount = (rawDb.prepare('SELECT COUNT(*) AS c FROM orders').get() as any).c;
    assert.equal(ordersCount, 0, 'T2 attestation must write 0 rows to orders');

    // Readback via GET /api/v1/shops & GET /api/v1/channels/tiktok/bridge/status
    const shopsRes = await (await call('/api/v1/shops', 'GET', adminToken)).json() as any;
    const savedTt = shopsRes.data.find((s: any) => s.shop_id === sellerId);
    assert.ok(savedTt);
    assert.equal(savedTt.channel, 'tiktok');
    assert.equal(savedTt.auth_status, 'VERIFIED');
    assert.equal(savedTt.app_category, 'seller_center');

    // 7. Replay of same attestation nonce fails 401 BRIDGE_REPLAY
    const replayRes = await call('/api/v1/channels/tiktok/bridge/attest-seller-center', 'POST', adminToken, {
      shopId: sellerId,
      attestation: att1,
    });
    assert.equal(replayRes.status, 401);
    assert.equal(((await replayRes.json()) as any).error?.code, 'BRIDGE_REPLAY');

    // 8. Reauth -> BLOCKED; re-attest without recoverBlockedSession stays BLOCKED; with recoverBlockedSession=true restores VERIFIED
    await call('/api/v1/channels/tiktok/bridge/reauth', 'POST', adminToken, { shopId: sellerId });
    const blockedStatus = await (await call(`/api/v1/channels/tiktok/bridge/status?shopId=${sellerId}`, 'GET', adminToken)).json() as any;
    assert.equal(blockedStatus.data.providerConnectionState, 'BLOCKED');

    const att2 = buildSellerCenterEndpointAttestation({
      identity: { sellerId, region: 'VN', shopName: 'Huy Van TikTok Test', isVisible: true },
      page,
      verifiedAtEpochMs: now + 1000,
      nonce: 't2_e2e_nonce_000002_recover',
    });
    const recRes = await call('/api/v1/channels/tiktok/bridge/attest-seller-center', 'POST', adminToken, {
      shopId: sellerId,
      attestation: att2,
      recoverBlockedSession: true,
    });
    assert.equal(recRes.status, 200);
    assert.equal(((await recRes.json()) as any).data.providerConnectionState, 'VERIFIED');

    // 9. Disconnect -> BLOCKED
    await call('/api/v1/channels/tiktok/bridge/disconnect', 'POST', adminToken, { shopId: sellerId, confirmed: true });
    const discStatus = await (await call(`/api/v1/channels/tiktok/bridge/status?shopId=${sellerId}`, 'GET', adminToken)).json() as any;
    assert.equal(discStatus.data.providerConnectionState, 'BLOCKED');

    // 10. Internal HMAC heartbeat accepts verified sellerCenterEndpointAttestation after recovery
    const att3 = buildSellerCenterEndpointAttestation({
      identity: { sellerId, region: 'VN', shopName: 'Huy Van TikTok Test', isVisible: true },
      page,
      verifiedAtEpochMs: now + 2000,
      nonce: 't2_e2e_nonce_000003_hmac',
    });
    await call('/api/v1/channels/tiktok/bridge/attest-seller-center', 'POST', adminToken, {
      shopId: sellerId,
      attestation: att3,
      recoverBlockedSession: true,
    });
    const att4 = buildSellerCenterEndpointAttestation({
      identity: { sellerId, region: 'VN', shopName: 'Huy Van TikTok Test', isVisible: true },
      page,
      verifiedAtEpochMs: now + 3000,
      nonce: 't2_e2e_nonce_000004_internal',
    });
    const hbBody = JSON.stringify({ shopId: sellerId, hostLabel: 'CDP_READER', sellerCenterEndpointAttestation: att4 });
    const tsS = String(Math.floor(Date.now() / 1000));
    const hmacNonce = 'hmac_t2_nonce_0001';
    const sig = createHmac('sha256', bridgeSecret).update(`${tsS}.${hmacNonce}.${hbBody}`, 'utf8').digest('hex');
    const intRes = await app.fetch(
      new Request('https://omihub.test/api/internal/tiktok-bridge/heartbeat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-omihub-bridge-timestamp': tsS,
          'x-omihub-bridge-nonce': hmacNonce,
          'x-omihub-bridge-signature': sig,
        },
        body: hbBody,
      }),
      env as any,
    );
    assert.equal(intRes.status, 200);
    assert.equal(((await intRes.json()) as any).data.status, 'CONNECTED_VERIFIED');

    // 11. POST /api/v1/shops allows 19-digit TikTok shop_id while rejecting 13-digit synthetic timestamps
    const shop19Res = await call('/api/v1/shops', 'POST', adminToken, {
      channel: 'tiktok',
      shop_id: '7499998887776665554',
      shop_name: 'TikTok 19 Digit Shop',
    });
    assert.equal(shop19Res.status, 200);
    const shop13Res = await call('/api/v1/shops', 'POST', adminToken, {
      channel: 'tiktok',
      shop_id: '1732109876543',
      shop_name: 'Synthetic Epoch',
    });
    assert.equal(shop13Res.status, 400);

    // State mapping helper unit assertions
    assert.equal(computeProviderConnectionState('CONNECTED_VERIFIED', null, 0), 'VERIFIED');
    assert.equal(computeProviderConnectionState('CONNECTED_VERIFIED', now, 0), 'VERIFIED');
    assert.equal(computeProviderConnectionState('CONNECTED_VERIFIED', now, 20), 'CONNECTED');
    assert.equal(computeProviderConnectionState('SYNCING_READ_ONLY', null, 0), 'SYNCING');
    assert.equal(computeProviderConnectionState('SESSION_EXPIRED', now, 20), 'BLOCKED');
    assert.equal(computeProviderConnectionState('WAITING_USER_LOGIN', null, 0), 'PENDING_SESSION');
  });

  it('T2 FE UI: renders TikTok Shop — Seller Center (NO API), real Shop ID, and exact connection states in Quan ly Shop', async () => {
    const analyticsRoot = path.resolve(import.meta.dirname, '../..');
    const jsCode = readFileSync(path.join(analyticsRoot, 'apps/fe/js/channels/tiktok-chrome-connect.js'), 'utf8');

    assert.equal(/\bconsole\.log\s*\(/.test(jsCode), false);
    assert.equal(jsCode.includes("'shopB'") || jsCode.includes('"shopB"'), false);
    assert.equal(/type\s*=\s*["']password["']/i.test(jsCode), false);

    const rowBadge = { textContent: '' };
    const rowEl = {
      style: {} as Record<string, string>,
      getAttribute: (name: string) => (name === 'data-canonical-shopid' ? sellerId : null),
      querySelector: (sel: string) => (sel.includes('tt-row-bridge-status') ? rowBadge : null),
    };
    const mountEl = { id: 'tiktok-chrome-connect-mount', className: '', innerHTML: '' };
    const viewShop = { style: { display: 'block' }, firstChild: null, insertBefore: () => {} };
    const tbody = { querySelectorAll: () => [rowEl] };
    const windowObj: any = {
      innerWidth: 1366,
      localStorage: { getItem: (k: string) => (k === 'omihub_staff_token' ? 'fake-jwt-for-ui-test' : null) },
      dispatchEvent: () => {},
      omihubLiveApi: {
        async request(_method: string, reqPath: string) {
          const item = {
            shopId: sellerId,
            storedStatus: 'CONNECTED_VERIFIED',
            effectiveStatus: 'CONNECTED_VERIFIED',
            providerConnectionState: 'VERIFIED',
            providerLabel: TIKTOK_SELLER_CENTER_PROVIDER_LABEL,
            sourceMode: 'TIKTOK_SELLER_CENTER_PRIVATE_ENDPOINT',
            officialPartnerApiAuthorized: false,
            canAutoSyncOrders: false,
            profileKey: 'tiktok-shop-test',
            maskedAccountIdentity: 'Huy Van (123***6789)',
            hostLabel: 'OWNER_CHROME_CDP',
            lastHeartbeatAt: Date.now(),
            lastSuccessAt: null,
            lastSyncOrdersCount: 0,
            lastError: null,
            reauthRequestedAt: null,
            updatedAt: Date.now(),
          };
          return {
            ok: true,
            status: 200,
            json: {
              success: true,
              data: reqPath.includes('shopId=') ? item : [item],
            },
          };
        },
      },
    };
    windowObj.window = windowObj;

    const context = {
      window: windowObj,
      globalThis: windowObj,
      navigator: { userAgent: 'Mozilla/5.0 Chrome/141' },
      document: {
        readyState: 'complete',
        getElementById: (id: string) => {
          if (id === 'tiktok-chrome-connect-mount') return mountEl;
          if (id === 'view-shop-list') return viewShop;
          if (id === 'shop-table-tbody') return tbody;
          return null;
        },
        createElement: () => ({ id: '', className: '', innerHTML: '' }),
        addEventListener: () => {},
      },
      CustomEvent: class {
        type: string;
        init?: any;
        constructor(type: string, init?: any) {
          this.type = type;
          this.init = init;
        }
      },
      fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }),
      confirm: () => true,
    };

    vm.runInNewContext(jsCode, context);
    await windowObj.OmiHubTikTokBridge.syncShops(
      [{ id: `shop_tiktok_${sellerId}`, shopId: sellerId, channel: 'tiktok', name: 'Huy Van Official', auth_status: 'VERIFIED', app_category: 'seller_center' }],
      { authenticated: true },
    );

    assert.ok(mountEl.innerHTML.includes('TikTok Shop — Seller Center'));
    assert.ok(mountEl.innerHTML.includes(sellerId));
    assert.ok(mountEl.innerHTML.includes('data-provider-connection-state="VERIFIED"'));
    assert.ok(rowBadge.textContent.includes('TikTok Shop — Seller Center'));
    assert.ok(rowBadge.textContent.includes('Phiên đã xác minh'));

    for (const [bridgeStatus, lastSuccessAt, count, expectedState] of [
      ['WAITING_USER_LOGIN', null, 0, 'PENDING_SESSION'],
      ['CONNECTED_VERIFIED', null, 0, 'VERIFIED'],
      ['SYNCING_READ_ONLY', null, 0, 'SYNCING'],
      ['CONNECTED_VERIFIED', Date.now(), 20, 'CONNECTED'],
      ['SESSION_EXPIRED', null, 0, 'BLOCKED'],
    ] as const) {
      assert.equal(
        windowObj.OmiHubTikTokBridge.getProviderConnectionState(bridgeStatus, {
          lastSuccessAt,
          lastSyncOrdersCount: count,
        }),
        expectedState,
      );
    }
  });

  it('T3: tightened attestation PII mask, bounded sync options, challenge detection, and 10s->ms normalization', () => {
    const now = Date.now();
    const order = sourceOrder() as any;
    order.order_status_module = [
      { order_line_id: 'L1', main_order_status: 102, main_sub_order_status: 305, sku_display_status: 121 },
    ];
    order.trade_order_module = { create_time: '1710000000', update_time: null };
    order.sku_module[0].quantity = 1;
    order.sku_module[0].sku_total_price = { price_val: '12345', currency: 'VND' };
    const page = parseSellerCenterOrderPage(payload([order]), sellerId, [sellerId]);
    const mapped = mapSellerCenterPageToVerifiedCoreOrders(page, sellerId);
    assert.equal(mapped.verifiedOrders.length, 1);
    assert.equal(mapped.verifiedOrders[0].providerEventTimestamp, 1710000000 * 1000);
    assert.equal(mapped.verifiedOrders[0].lineStatuses.length, 1);

    const validAtt = buildSellerCenterEndpointAttestation({
      identity: { sellerId, region: 'VN', shopName: 'Shop T3', isVisible: true },
      page,
      verifiedAtEpochMs: now,
      nonce: 't3_mask_edge_nonce_000001_abcdef',
    });
    const craftUnmaskedEmail = { ...validAtt, maskedAccountIdentity: 'Shop (123***6789) owner@shop.vn' };
    assert.equal(
      verifySellerCenterEndpointAttestation(craftUnmaskedEmail, sellerId, now, OFFICIAL_SELLER_CENTER_ORIGINS).ok,
      false,
    );
    const craftSpacedPhone = { ...validAtt, maskedAccountIdentity: 'Shop (123***6789) 0909 123 456' };
    assert.equal(
      verifySellerCenterEndpointAttestation(craftSpacedPhone, sellerId, now, OFFICIAL_SELLER_CENTER_ORIGINS).ok,
      false,
    );

    assert.deepEqual(validateBoundedSyncOptions({ maxPages: 3, maxOrders: 50, pageDelayMs: 650 }), {
      maxPages: 3,
      maxOrders: 50,
      pageDelayMs: 650,
      startOffset: 0,
    });
    assert.equal(validateBoundedSyncOptions({ startOffset: 200 }).startOffset, 200);
    assert.throws(() => validateBoundedSyncOptions({ maxPages: 6 }), /SYNC_BOUNDS_INVALID/);
    assert.throws(() => validateBoundedSyncOptions({ maxOrders: 101 }), /SYNC_BOUNDS_INVALID/);
    assert.throws(() => validateBoundedSyncOptions({ pageDelayMs: 300 }), /SYNC_BOUNDS_INVALID/);

    assert.equal(
      detectSellerChallengeOrLoginRedirect({ currentUrl: 'https://seller-vn.tiktok.com/passport/login' }),
      'LOGIN_REDIRECT',
    );
    assert.equal(
      detectSellerChallengeOrLoginRedirect({ currentUrl: 'https://seller-vn.tiktok.com/order', domText: 'Security Verification: Drag the slider' }),
      'CAPTCHA_REQUIRED',
    );
    assert.equal(
      detectSellerChallengeOrLoginRedirect({ currentUrl: 'https://seller-vn.tiktok.com/order', responseCode: 98001001 }),
      'SESSION_EXPIRED',
    );
    assert.equal(
      detectSellerChallengeOrLoginRedirect({ currentUrl: 'https://seller-vn.tiktok.com/order?tab=all', responseCode: 0 }),
      null,
    );
  });

  it('T3 E2E Core API: sync-seller-center-orders enforces attestation, >50 batch cap, replay, idempotency, VERIFIED->CONNECTED, and report-session-blocked', async () => {
    const analyticsRoot = path.resolve(import.meta.dirname, '../..');
    const migrationsDir = path.join(analyticsRoot, 'services/app/migrations');
    const rawDb = new DatabaseSync(':memory:');
    for (const file of readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort()) {
      rawDb.exec(readFileSync(path.join(migrationsDir, file), 'utf8'));
    }

    const db = createD1(rawDb);
    const r2 = createR2();
    const now = Date.now();
    const jwtSecret = 't3-test-jwt-secret-minimum-32-chars-!!';
    const masterKey = 't3-test-master-key-minimum-32-chars!!';
    const env = {
      DB: db,
      BUCKET: r2.bucket,
      EVIDENCE_BUCKET: r2.bucket,
      OMIHUB_JWT_SECRET: jwtSecret,
      OMIHUB_MASTER_ENCRYPTION_KEY: masterKey,
      OMIHUB_ENFORCE_AUTH: 'true',
      ENVIRONMENT: 'test' as const,
    };

    // Seed another channel shop for WRONG_CHANNEL_SHOP negative tests
    rawDb.exec(`
      INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, created_at, updated_at)
      VALUES ('shop_shopee_178449745', 'shopee', '178449745', 'Shopee Main', 'ACTIVE', ${now}, ${now});
    `);

    const staffAuth = new StaffAuthService(jwtSecret);
    const adminToken = await staffAuth.issueJwt({
      id: 'usr_admin_t3',
      email: 'admin-t3@omihub.local',
      fullName: 'Admin T3',
      role: 'ADMIN',
      allowedShopIds: ['*'],
      status: 'ACTIVE',
      createdAt: now,
    });
    const packerToken = await staffAuth.issueJwt({
      id: 'usr_packer_t3',
      email: 'packer-t3@omihub.local',
      fullName: 'Packer T3',
      role: 'PACKER',
      allowedShopIds: ['*'],
      status: 'ACTIVE',
      createdAt: now,
    });
    const scopedOpToken = await staffAuth.issueJwt({
      id: 'usr_op_t3',
      email: 'op-t3@omihub.local',
      fullName: 'Scoped Op T3',
      role: 'OPERATOR',
      allowedShopIds: ['9999999999999999998'],
      status: 'ACTIVE',
      createdAt: now,
    });

    const call = (p: string, method = 'GET', token?: string, body?: unknown) =>
      app.fetch(
        new Request(`https://omihub.test${p}`, {
          method,
          headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        }),
        env as any,
      );

    const makeOrder = (id: string, statusTuple: [number, number, number], qty = 2) => {
      const o = sourceOrder() as any;
      o.main_order_id = id;
      o.trade_order_module = { create_time: String(Math.floor(now / 1000)), update_time: String(now) };
      o.order_status_module = [
        { order_line_id: `L_${id}`, main_order_status: statusTuple[0], main_sub_order_status: statusTuple[1], sku_display_status: statusTuple[2] },
      ];
      o.sku_module[0].quantity = qty;
      o.sku_module[0].sku_total_price = { price_val: String(qty * 12345), currency: 'VND' };
      return o;
    };

    const shipPage = parseSellerCenterOrderPage(
      payload([
        makeOrder('TT-T3-SHIPPED-1', [102, 305, 121], 2),
        makeOrder('TT-T3-DELIVERED-2', [102, 310, 122], 1),
        makeOrder('TT-T3-BLOCKED-101', [101, 200, 100], 1),
      ]),
      sellerId,
      [sellerId],
    );
    const blockedOnlyPage = parseSellerCenterOrderPage(
      payload([makeOrder('TT-T3-ONLY-101', [101, 200, 100], 1)]),
      sellerId,
      [sellerId],
    );
    const identity = { sellerId, region: 'VN', shopName: 'Huy Van TikTok T3', isVisible: true };

    const attT2 = buildSellerCenterEndpointAttestation({
      identity,
      page: shipPage,
      verifiedAtEpochMs: now,
      nonce: 't3_attest_first_000001_abcdef',
    });

    // 1. Fail-closed auth & missing attestation before T2 attest
    assert.equal((await call('/api/v1/channels/tiktok/bridge/sync-seller-center-orders', 'POST', undefined, { shopId: sellerId })).status, 401);
    assert.equal((await call('/api/v1/channels/tiktok/bridge/sync-seller-center-orders', 'POST', packerToken, { shopId: sellerId })).status, 403);
    assert.equal((await call('/api/v1/channels/tiktok/bridge/sync-seller-center-orders', 'POST', scopedOpToken, { shopId: sellerId })).status, 403);

    // 2. Attest T2 -> state VERIFIED
    const attestRes = await call('/api/v1/channels/tiktok/bridge/attest-seller-center', 'POST', adminToken, {
      shopId: sellerId,
      attestation: attT2,
    });
    assert.equal(attestRes.status, 200);
    assert.equal(((await attestRes.json()) as any).data.providerConnectionState, 'VERIFIED');

    // 3. Reject >50 batch cap
    const oversizedOrders = Array.from({ length: SELLER_CENTER_SYNC_BATCH_CAP + 1 }, (_, i) => ({
      orderId: `TT-OVER-${i}`,
    }));
    const overRes = await call('/api/v1/channels/tiktok/bridge/sync-seller-center-orders', 'POST', adminToken, {
      shopId: sellerId,
      orders: oversizedOrders,
    });
    assert.equal(overRes.status, 400);
    assert.equal(((await overRes.json()) as any).error.code, 'BRIDGE_BATCH_CAP_EXCEEDED');

    // 4. Sync blocked-only page keeps state VERIFIED and writes 0 orders (never READY_TO_SHIP)
    const blockedSyncAtt = buildSellerCenterEndpointAttestation({
      identity,
      page: blockedOnlyPage,
      verifiedAtEpochMs: Date.now(),
      nonce: 't3_sync_blocked_only_000002',
    });
    const blockedOnlyRes = await call('/api/v1/channels/tiktok/bridge/sync-seller-center-orders', 'POST', adminToken, {
      shopId: sellerId,
      attestation: blockedSyncAtt,
      page: blockedOnlyPage,
    });
    assert.equal(blockedOnlyRes.status, 200);
    const blockedOnlyJson = (await blockedOnlyRes.json()) as any;
    assert.equal(blockedOnlyJson.data.d1Ingested, 0);
    assert.equal(blockedOnlyJson.data.blockedOrdersCount, 1);
    assert.equal(blockedOnlyJson.data.providerConnectionState, 'VERIFIED');

    // 5. Real sync -> ingests 2 verified orders into D1 and transitions VERIFIED -> CONNECTED
    const syncAtt1 = buildSellerCenterEndpointAttestation({
      identity,
      page: shipPage,
      verifiedAtEpochMs: Date.now(),
      nonce: 't3_sync_real_orders_000003',
    });
    const syncRes1 = await call('/api/v1/channels/tiktok/bridge/sync-seller-center-orders', 'POST', adminToken, {
      shopId: sellerId,
      attestation: syncAtt1,
      page: shipPage,
    });
    assert.equal(syncRes1.status, 200);
    const syncJson1 = (await syncRes1.json()) as any;
    assert.equal(syncJson1.data.d1Ingested, 2);
    assert.equal(syncJson1.data.d1Duplicate, 0);
    assert.equal(syncJson1.data.blockedOrdersCount, 1);
    assert.equal(syncJson1.data.providerConnectionState, 'CONNECTED');

    const storedOrders = rawDb
      .prepare('SELECT order_sn, shop_id, status, total_amount FROM orders WHERE shop_id = ? ORDER BY order_sn ASC')
      .all(sellerId) as Array<{ order_sn: string; shop_id: string; status: string; total_amount: number }>;
    assert.deepEqual(
      storedOrders.map((r) => [r.order_sn, r.status, r.total_amount]),
      [
        ['TT-T3-DELIVERED-2', 'DELIVERED', 12345],
        ['TT-T3-SHIPPED-1', 'SHIPPED', 24690],
      ],
    );

    // 6. Replay guard rejects reused nonce (401 BRIDGE_REPLAY)
    const replayRes = await call('/api/v1/channels/tiktok/bridge/sync-seller-center-orders', 'POST', adminToken, {
      shopId: sellerId,
      attestation: syncAtt1,
      page: shipPage,
    });
    assert.equal(replayRes.status, 401);
    assert.equal(((await replayRes.json()) as any).error.code, 'BRIDGE_REPLAY');

    // 7. Idempotent re-sync with fresh nonce writes 0 new orders, reports 2 duplicates
    const syncAtt2 = buildSellerCenterEndpointAttestation({
      identity,
      page: shipPage,
      verifiedAtEpochMs: Date.now(),
      nonce: 't3_sync_idempotent_000004',
    });
    const syncRes2 = await call('/api/v1/channels/tiktok/bridge/sync-seller-center-orders', 'POST', adminToken, {
      shopId: sellerId,
      attestation: syncAtt2,
      page: shipPage,
    });
    assert.equal(syncRes2.status, 200);
    const syncJson2 = (await syncRes2.json()) as any;
    assert.equal(syncJson2.data.d1Ingested, 0);
    assert.equal(syncJson2.data.d1Duplicate, 2);
    assert.equal(syncJson2.data.providerConnectionState, 'CONNECTED');

    // 8. Fail-closed CAPTCHA/login-redirect blocker transitions state to BLOCKED & rejects sync
    const blockRes = await call('/api/v1/channels/tiktok/bridge/report-session-blocked', 'POST', adminToken, {
      shopId: sellerId,
      reason: 'CAPTCHA_REQUIRED',
    });
    assert.equal(blockRes.status, 200);
    const blockJson = (await blockRes.json()) as any;
    assert.equal(blockJson.data.providerConnectionState, 'BLOCKED');
    assert.equal(blockJson.data.blockedReason, 'CAPTCHA_REQUIRED');

    const blockedAfterSyncRes = await call('/api/v1/channels/tiktok/bridge/sync-seller-center-orders', 'POST', adminToken, {
      shopId: sellerId,
      attestation: buildSellerCenterEndpointAttestation({
        identity,
        page: shipPage,
        verifiedAtEpochMs: Date.now(),
        nonce: 't3_sync_after_block_000005',
      }),
      page: shipPage,
    });
    assert.equal(blockedAfterSyncRes.status, 409);
    assert.equal(((await blockedAfterSyncRes.json()) as any).error.code, 'SESSION_REAUTH_REQUIRED');

    // 9. P1 #1 + P2 #3 regression: recover from BLOCKED, age last_success_at > 24h (SYNC_STALE), re-attest & sync cleanly, and preserve lastError if rejected
    const recAtt = buildSellerCenterEndpointAttestation({
      identity,
      page: shipPage,
      verifiedAtEpochMs: Date.now(),
      nonce: 't3_recover_stale_000006',
    });
    assert.equal(
      (await call('/api/v1/channels/tiktok/bridge/attest-seller-center', 'POST', adminToken, {
        shopId: sellerId,
        attestation: recAtt,
        recoverBlockedSession: true,
      })).status,
      200,
    );
    const stale25hAgo = Date.now() - 25 * 60 * 60 * 1000;
    rawDb.prepare('UPDATE tiktok_bridge_sessions SET last_success_at = ?, last_heartbeat_at = ? WHERE shop_id = ?').run(stale25hAgo, stale25hAgo, sellerId);
    const day2Attest = await call('/api/v1/channels/tiktok/bridge/attest-seller-center', 'POST', adminToken, {
      shopId: sellerId,
      attestation: buildSellerCenterEndpointAttestation({
        identity,
        page: shipPage,
        verifiedAtEpochMs: Date.now(),
        nonce: 't3_day2_re_attest_000007',
      }),
    });
    assert.equal(day2Attest.status, 200);
    assert.equal(((await day2Attest.json()) as any).data.status.effectiveStatus, 'SYNC_STALE');

    const day2Sync = await call('/api/v1/channels/tiktok/bridge/sync-seller-center-orders', 'POST', adminToken, {
      shopId: sellerId,
      attestation: buildSellerCenterEndpointAttestation({
        identity,
        page: shipPage,
        verifiedAtEpochMs: Date.now(),
        nonce: 't3_day2_sync_recover_000008',
      }),
      page: shipPage,
    });
    assert.equal(day2Sync.status, 200);
    const day2SyncJson = (await day2Sync.json()) as any;
    assert.equal(day2SyncJson.data.providerConnectionState, 'CONNECTED');
    assert.equal(day2SyncJson.data.status.effectiveStatus, 'CONNECTED_VERIFIED');

    // P2 #3: rejected order (tenant collision) keeps lastError visible in response and D1 status
    const shopBId = '8888888888888888888';
    const shopBIdentity = { sellerId: shopBId, region: 'VN', shopName: 'Shop B Collision', isVisible: true };
    const shopBPage = parseSellerCenterOrderPage(
      payload([makeOrder('TT-COLLISION-1', [102, 305, 121], 1)]),
      shopBId,
      [shopBId],
    );
    assert.equal(
      (await call('/api/v1/channels/tiktok/bridge/attest-seller-center', 'POST', adminToken, {
        shopId: shopBId,
        attestation: buildSellerCenterEndpointAttestation({
          identity: shopBIdentity,
          page: shopBPage,
          verifiedAtEpochMs: Date.now(),
          nonce: 't3_shopb_attest_000009a',
        }),
      })).status,
      200,
    );
    assert.equal(
      (await call('/api/v1/channels/tiktok/bridge/sync-seller-center-orders', 'POST', adminToken, {
        shopId: shopBId,
        attestation: buildSellerCenterEndpointAttestation({
          identity: shopBIdentity,
          page: shopBPage,
          verifiedAtEpochMs: Date.now(),
          nonce: 't3_shopb_sync_000009b',
        }),
        page: shopBPage,
      })).status,
      200,
    );

    const collisionPage = parseSellerCenterOrderPage(
      payload([makeOrder('TT-COLLISION-1', [102, 305, 121], 1)]),
      sellerId,
      [sellerId],
    );
    const colSync = await call('/api/v1/channels/tiktok/bridge/sync-seller-center-orders', 'POST', adminToken, {
      shopId: sellerId,
      attestation: buildSellerCenterEndpointAttestation({
        identity,
        page: collisionPage,
        verifiedAtEpochMs: Date.now(),
        nonce: 't3_collision_last_error_000009',
      }),
      page: collisionPage,
    });
    assert.equal(colSync.status, 200);
    const colJson = (await colSync.json()) as any;
    assert.equal(colJson.data.d1Rejected, 1);
    assert.ok(typeof colJson.data.status.lastError === 'string' && colJson.data.status.lastError.includes('rejected'));

    // 10. Negative path checks (P2 #4 / #6): missing shop, wrong channel, attestation mismatch, forbidden fields, >50 page.orders, and report-session-blocked auth
    assert.equal((await call('/api/v1/channels/tiktok/bridge/sync-seller-center-orders', 'POST', adminToken, {
      shopId: '178449745',
      attestation: buildSellerCenterEndpointAttestation({
        identity: { sellerId: '178449745', region: 'VN', shopName: 'Shopee', isVisible: true },
        page: parseSellerCenterOrderPage(payload([makeOrder('TT-WC-1', [102, 305, 121], 1)]), '178449745', ['178449745']),
        verifiedAtEpochMs: Date.now(),
        nonce: 't3_wrong_channel_000010',
      }),
      page: parseSellerCenterOrderPage(payload([makeOrder('TT-WC-1', [102, 305, 121], 1)]), '178449745', ['178449745']),
    })).status, 403);

    const unregId = '7499999999999999999';
    const unregPage = parseSellerCenterOrderPage(payload([makeOrder('TT-UNREG-1', [102, 305, 121], 1)]), unregId, [unregId]);
    assert.equal((await call('/api/v1/channels/tiktok/bridge/sync-seller-center-orders', 'POST', adminToken, {
      shopId: unregId,
      attestation: buildSellerCenterEndpointAttestation({
        identity: { sellerId: unregId, region: 'VN', shopName: 'Unreg', isVisible: true },
        page: unregPage,
        verifiedAtEpochMs: Date.now(),
        nonce: 't3_unreg_shop_000011',
      }),
      page: unregPage,
    })).status, 404);

    assert.equal((await call('/api/v1/channels/tiktok/bridge/sync-seller-center-orders', 'POST', adminToken, {
      shopId: sellerId,
      cookies: 'secret',
      page: shipPage,
    })).status, 400);
    assert.equal((await call('/api/v1/channels/tiktok/bridge/sync-seller-center-orders', 'POST', adminToken, {
      shopId: sellerId,
      profileDir: 'C:\\evil',
      page: shipPage,
    })).status, 400);
    assert.equal((await call('/api/v1/channels/tiktok/bridge/sync-seller-center-orders', 'POST', adminToken, {
      shopId: sellerId,
      page: { ...shipPage, orders: Array.from({ length: SELLER_CENTER_SYNC_BATCH_CAP + 1 }, (_, i) => shipPage.orders[0]) },
    })).status, 400);
    assert.equal((await call('/api/v1/channels/tiktok/bridge/sync-seller-center-orders', 'POST', adminToken, {
      shopId: sellerId,
      attestation: buildSellerCenterEndpointAttestation({
        identity,
        page: shipPage,
        verifiedAtEpochMs: Date.now(),
        nonce: 't3_att_mismatch_000012',
      }),
      page: { ...shipPage, hasMore: !shipPage.hasMore },
    })).status, 400);

    // Raw page hardening (P2 #4): missing trackingNumbers does not throw TypeError, null order throws typed error
    const noTrackPage = { ...shipPage, orders: [{ ...shipPage.orders[0], trackingNumbers: undefined }] } as any;
    assert.equal(mapSellerCenterPageToVerifiedCoreOrders(noTrackPage, sellerId).verifiedOrders.length, 1);
    assert.throws(() => mapSellerCenterPageToVerifiedCoreOrders({ ...shipPage, orders: [null] } as any, sellerId), /TIKTOK_SELLER_ORDER_INVALID/);

    // report-session-blocked negative paths
    assert.equal((await call('/api/v1/channels/tiktok/bridge/report-session-blocked', 'POST', undefined, { shopId: sellerId, reason: 'CAPTCHA_REQUIRED' })).status, 401);
    assert.equal((await call('/api/v1/channels/tiktok/bridge/report-session-blocked', 'POST', packerToken, { shopId: sellerId, reason: 'CAPTCHA_REQUIRED' })).status, 403);
    assert.equal((await call('/api/v1/channels/tiktok/bridge/report-session-blocked', 'POST', scopedOpToken, { shopId: sellerId, reason: 'CAPTCHA_REQUIRED' })).status, 403);
    assert.equal((await call('/api/v1/channels/tiktok/bridge/report-session-blocked', 'POST', adminToken, { shopId: sellerId, reason: 'UNKNOWN_REASON' })).status, 400);
    assert.equal((await call('/api/v1/channels/tiktok/bridge/report-session-blocked', 'POST', adminToken, { shopId: '178449745', reason: 'CAPTCHA_REQUIRED' })).status, 403);
    assert.equal((await call('/api/v1/channels/tiktok/bridge/report-session-blocked', 'POST', adminToken, { shopId: unregId, reason: 'CAPTCHA_REQUIRED' })).status, 404);
  });

  it('T3 CDP Reader (P1 #2): readSellerCenterOrdersBounded enforces same-sellerId on page 2..N, dedupes, and closes tab', async () => {
    const decodeNextWsFrame = (buf: Buffer): { msg: any; rest: Buffer; close?: boolean } | null => {
      if (buf.length < 2) return null;
      const opcode = buf[0] & 0x0f;
      const masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (buf.length < 4) return null;
        len = buf.readUInt16BE(2);
        offset = 4;
      }
      const total = offset + (masked ? 4 : 0) + len;
      if (buf.length < total) return null;
      if (opcode === 8) return { msg: null, rest: buf.subarray(total), close: true };
      const mask = masked ? buf.subarray(offset, offset + 4) : null;
      offset += masked ? 4 : 0;
      const out = Buffer.alloc(len);
      for (let i = 0; i < len; i++) out[i] = mask ? (buf[offset + i] ^ mask[i % 4]) : buf[offset + i];
      return { msg: opcode === 1 ? JSON.parse(out.toString('utf8')) : null, rest: buf.subarray(total) };
    };
    const encodeWsFrame = (obj: unknown) => {
      const payloadBuf = Buffer.from(JSON.stringify(obj), 'utf8');
      if (payloadBuf.length < 126) return Buffer.concat([Buffer.from([0x81, payloadBuf.length]), payloadBuf]);
      const hdr = Buffer.alloc(4);
      hdr[0] = 0x81; hdr[1] = 126; hdr.writeUInt16BE(payloadBuf.length, 2);
      return Buffer.concat([hdr, payloadBuf]);
    };

    const otherSellerId = '9999999999999999991';
    const twoSellerRegistry = {
      code: 0,
      data: {
        sellers_data: {
          grp: {
            global_seller: {
              seller_map: [
                { seller_id: sellerId, region: 'VN', shop_name: 'Shop A', is_visible: true },
                { seller_id: otherSellerId, region: 'VN', shop_name: 'Shop B', is_visible: true },
              ],
            },
          },
        },
      },
    };
    const p1Order = sourceOrder() as any; p1Order.main_order_id = 'TT-P1-A';
    const p2Order = sourceOrder() as any; p2Order.main_order_id = 'TT-P2-B';
    const p1Raw = { code: 0, data: { main_orders: [p1Order], has_more: true, total_count: 2 } };
    const p2Raw = { code: 0, data: { main_orders: [p2Order], has_more: false, total_count: 2 } };

    let closedTargetCount = 0;
    let page2SellerId = otherSellerId;
    let port = 0;
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (req.url === '/json/version') res.end(JSON.stringify({ webSocketDebuggerUrl: `ws://127.0.0.1:${port}/browser` }));
      else res.end(JSON.stringify([{ id: 'TAB-1', type: 'page', webSocketDebuggerUrl: `ws://127.0.0.1:${port}/tab1` }]));
    });
    server.on('upgrade', (req, socket) => {
      const key = String(req.headers['sec-websocket-key'] || '');
      const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      let rxBuf = Buffer.alloc(0);
      socket.on('data', (chunk) => {
        rxBuf = Buffer.concat([rxBuf, chunk]);
        while (rxBuf.length >= 2) {
          const decoded = decodeNextWsFrame(rxBuf);
          if (!decoded) break;
          rxBuf = decoded.rest;
          if (decoded.close) { socket.end(); return; }
          const msg = decoded.msg;
          if (!msg?.id) continue;
          const send = (res: unknown) => socket.write(encodeWsFrame({ id: msg.id, result: res }));
          const ev = (method: string, params: unknown) => socket.write(encodeWsFrame({ method, params }));
          if (msg.method === 'Target.createTarget') { send({ targetId: 'TAB-1' }); continue; }
          if (msg.method === 'Target.closeTarget') { closedTargetCount++; send({}); continue; }
          if (msg.method === 'Page.navigate') {
            send({});
            setTimeout(() => {
              ev('Network.requestWillBeSent', { requestId: 'reg1', request: { url: `https://seller-vn.tiktok.com${TIKTOK_SELLER_REGISTRY}`, method: 'POST' } });
              ev('Network.loadingFinished', { requestId: 'reg1' });
              ev('Network.requestWillBeSent', { requestId: 'ord1', request: { url: `https://seller-vn.tiktok.com${TIKTOK_SELLER_ORDER_LIST}?seller_id=${sellerId}`, method: 'POST' } });
              ev('Network.loadingFinished', { requestId: 'ord1' });
            }, 20);
            continue;
          }
          if (msg.method === 'Network.getResponseBody') {
            const id = msg.params?.requestId;
            const body = id === 'reg1' ? twoSellerRegistry : id === 'ord1' ? p1Raw : p2Raw;
            send({ base64Encoded: false, body: JSON.stringify(body) });
            continue;
          }
          if (msg.method === 'Runtime.evaluate') {
            const expr = String(msg.params?.expression || '');
            if (expr.includes('location.href')) {
              send({ result: { value: { currentUrl: 'https://seller-vn.tiktok.com/order?tab=all', domText: '' } } });
            } else if (expr.includes('pagination-item-next')) {
              send({ result: { value: true } });
              setTimeout(() => {
                ev('Network.requestWillBeSent', { requestId: 'ord2', request: { url: `https://seller-vn.tiktok.com${TIKTOK_SELLER_ORDER_LIST}?seller_id=${page2SellerId}`, method: 'POST' } });
                ev('Network.loadingFinished', { requestId: 'ord2' });
              }, 20);
            } else {
              send({ result: { value: null } });
            }
            continue;
          }
          send({});
        }
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => { port = (server.address() as any).port; resolve(); }));
    try {
      // Page 2 switches to Shop B -> must reject fail-closed with SELLER_IDENTITY_MISMATCH and still close tab
      await assert.rejects(
        () => readSellerCenterOrdersBounded({ cdpUrl: `http://127.0.0.1:${port}`, maxPages: 2, maxOrders: 20, pageDelayMs: 600, timeoutMs: 8000 }),
        /SELLER_IDENTITY_MISMATCH/,
      );
      assert.equal(closedTargetCount, 1);

      // Page 2 matches Shop A and contains duplicate + new order -> dedupes & collects cleanly
      page2SellerId = sellerId;
      p2Raw.data.main_orders = [p1Order, p2Order];
      const okBatch = await readSellerCenterOrdersBounded({ cdpUrl: `http://127.0.0.1:${port}`, maxPages: 2, maxOrders: 20, pageDelayMs: 600, timeoutMs: 8000 });
      assert.equal(okBatch.pagesFetched, 2);
      assert.deepEqual(okBatch.orders.map((o: any) => o.orderId), ['TT-P1-A', 'TT-P2-B']);
      assert.equal(closedTargetCount, 2);
    } finally {
      server.close();
    }
  });

  it('T4: physically deleted legacy collector/helper and retired CSV/OAuth controls in TikTok lane', async () => {
    const analyticsRoot = path.resolve(import.meta.dirname, '../..');
    const fs = await import('node:fs');
    assert.equal(fs.existsSync(path.join(analyticsRoot, 'ops/dev/tiktok-chrome-bridge-collector.mjs')), false);
    assert.equal(fs.existsSync(path.join(analyticsRoot, 'ops/dev/tiktok-chrome-bridge-helper.mjs')), false);

    const jsCode = readFileSync(path.join(analyticsRoot, 'apps/fe/js/channels/tiktok-chrome-connect.js'), 'utf8');
    assert.equal(jsCode.includes('tiktok-chrome-bridge-collector'), false);
    assert.equal(jsCode.includes('tiktok-chrome-bridge-helper'), false);
    assert.equal(jsCode.includes('r35-btn-open-csv-modal'), false);
    assert.equal(jsCode.includes('r35-modal-tiktok-csv'), false);
    assert.equal(jsCode.includes('Official Partner API (OAuth)'), false);

    const hiddenButtons: Record<string, string> = {};
    const makeBtn = (key: string) => ({
      style: { display: '' },
      attrs: {} as Record<string, string>,
      tabIndex: 0,
      setAttribute(name: string, val: string) {
        this.attrs[name] = val;
        if (name === 'aria-hidden') hiddenButtons[key] = val;
      },
    });
    const csvBtn = makeBtn('csv');
    const addAppBtn = makeBtn('addApp');
    const rowBadge = { textContent: '' };
    const tiktokRow = {
      style: {} as Record<string, string>,
      getAttribute: (name: string) => (name === 'data-canonical-shopid' ? sellerId : null),
      querySelector: (sel: string) => (sel.includes('tt-row-bridge-status') ? rowBadge : null),
      querySelectorAll: () => [csvBtn, addAppBtn],
    };
    const mountEl = { id: 'tiktok-chrome-connect-mount', className: '', innerHTML: '' };
    const viewShop = { style: { display: 'block' }, firstChild: null, insertBefore: () => {} };
    const tbody = { querySelectorAll: () => [tiktokRow] };
    const toastMessages: string[] = [];
    const windowObj: any = {
      innerWidth: 390,
      localStorage: { getItem: (k: string) => (k === 'omihub_staff_token' ? 'fake-jwt-for-t4-test' : null) },
      dispatchEvent: () => {},
      showToast: (msg: string) => toastMessages.push(msg),
      omihubLiveApi: {
        async request() {
          return {
            ok: true,
            status: 200,
            json: {
              success: true,
              data: [{
                shopId: sellerId,
                storedStatus: 'CONNECTED_VERIFIED',
                effectiveStatus: 'CONNECTED_VERIFIED',
                providerConnectionState: 'CONNECTED',
                lastHeartbeatAt: Date.now(),
                lastSuccessAt: Date.now(),
                lastSyncOrdersCount: 35,
              }],
            },
          };
        },
      },
    };
    windowObj.window = windowObj;
    vm.runInNewContext(jsCode, {
      window: windowObj,
      globalThis: windowObj,
      navigator: { userAgent: 'Mozilla/5.0 iPhone' },
      document: {
        readyState: 'complete',
        getElementById: (id: string) =>
          id === 'tiktok-chrome-connect-mount' ? mountEl : id === 'view-shop-list' ? viewShop : id === 'shop-table-tbody' ? tbody : null,
        createElement: () => ({ id: '', className: '', innerHTML: '' }),
        addEventListener: () => {},
      },
      CustomEvent: class {
        type: string;
        constructor(type: string) { this.type = type; }
      },
      confirm: () => true,
    });

    await windowObj.OmiHubTikTokBridge.syncShops(
      [{ id: `shop_tiktok_${sellerId}`, shopId: sellerId, channel: 'tiktok', name: 'Huy Van Official', auth_status: 'VERIFIED' }],
      { authenticated: true },
    );

    assert.equal(csvBtn.style.display, 'none');
    assert.equal(addAppBtn.style.display, 'none');
    assert.equal(hiddenButtons.csv, 'true');
    assert.equal(hiddenButtons.addApp, 'true');
    assert.ok(mountEl.innerHTML.includes('CONNECTED'));
    assert.equal(mountEl.innerHTML.includes('r35-btn-open-csv-modal'), false);
    assert.equal(mountEl.innerHTML.includes('r35-modal-tiktok-csv'), false);

    const retiredOpen = windowObj.OmiHubTikTokBridge.openCsvModal();
    assert.equal(retiredOpen.retired, true);
    assert.ok(toastMessages.some((m) => m.includes('ngừng nhập CSV')));
  });

  it('R39 Order Metadata: extracts sanitized SKU thumbnails & shipping carrier with multi-package pairing and zero fabrication', () => {
    assert.equal(sanitizeSellerHttpsImageUrl(' https://p16-oec-sg.ibyteimg.com/img.webp '), 'https://p16-oec-sg.ibyteimg.com/img.webp');
    assert.equal(sanitizeSellerHttpsImageUrl('http://p16-oec-sg.ibyteimg.com/img.webp'), null);
    assert.equal(sanitizeSellerHttpsImageUrl('javascript:alert(1)'), null);
    assert.equal(sanitizeSellerHttpsImageUrl('data:image/png;base64,AAAA'), null);
    assert.equal(sanitizeSellerHttpsImageUrl('//p16-oec-sg.ibyteimg.com/img.webp'), null);
    assert.equal(sanitizeSellerHttpsImageUrl('https://user:pass@cdn.example/img.webp'), null);
    assert.equal(sanitizeSellerHttpsImageUrl('https://cdn.example/img.webp\nInjected'), null);

    assert.equal(sanitizeSellerCarrierName('  J&T   Express  '), 'J&T Express');
    assert.equal(sanitizeSellerCarrierName('Chưa gán'), null);
    assert.equal(sanitizeSellerCarrierName('Chưa xác định'), null);
    assert.equal(sanitizeSellerCarrierName('N/A'), null);
    assert.equal(sanitizeSellerCarrierName('UNKNOWN'), null);
    assert.equal(sanitizeSellerCarrierName('8604123456'), null);

    // Multi-package pairing: selects carrier belonging to primaryTracking rather than guessing or mixing
    assert.equal(
      resolveSellerOrderShippingCarrier(
        [
          { trackingNumber: '860400000001', shippingCarrier: '  J&T  Express ' },
          { trackingNumber: 'BEST99999999', shippingCarrier: 'BEST Express' },
        ],
        'BEST99999999',
      ),
      'BEST Express',
    );
    // Ambiguous conflicting carriers with unmatched primaryTracking -> never guess
    assert.equal(
      resolveSellerOrderShippingCarrier(
        [
          { trackingNumber: '860400000001', shippingCarrier: 'J&T Express' },
          { trackingNumber: 'BEST99999999', shippingCarrier: 'BEST Express' },
        ],
        'OTHER8888888',
      ),
      null,
    );
    // Single distinct carrier across untagged delivery package -> uses verified carrier, never tracking prefix
    assert.equal(
      resolveSellerOrderShippingCarrier(
        [{ trackingNumber: null, shippingCarrier: '  Ahamove ' }],
        '860499999999',
      ),
      'Ahamove',
    );

    const oWithMeta = sourceOrder() as any;
    oWithMeta.main_order_id = 'TT-META-UNIT-1';
    oWithMeta.order_status_module = [
      { order_line_id: 'L_META_1', main_order_status: 102, main_sub_order_status: 305, sku_display_status: 121 },
    ];
    oWithMeta.sku_module = [
      {
        sku_id: 'SKU_THUMB',
        product_id: 'PROD_1',
        seller_sku_name: 'HV-THUMB-1',
        product_name: 'Den Pin',
        quantity: 2,
        sku_unit_price: { price_val: '99500', currency: 'VND' },
        sku_total_price: { price_val: '199000', currency: 'VND' },
        product_image: {
          thumb_url_list: ['http://insecure.example/bad.jpg', 'https://p16-oec-sg.ibyteimg.com/thumb-84.webp'],
          url_list: ['https://p16-oec-sg.ibyteimg.com/full-1024.webp'],
        },
      },
      {
        sku_id: 'SKU_FULL_ONLY',
        product_id: 'PROD_2',
        seller_sku_name: 'HV-FULL-2',
        product_name: 'Cap Sac',
        quantity: 1,
        sku_unit_price: { price_val: '49000', currency: 'VND' },
        sku_total_price: { price_val: '49000', currency: 'VND' },
        product_image: {
          thumb_url_list: ['javascript:alert(1)'],
          url_list: ['https://p16-oec-sg.ibyteimg.com/full-only.webp'],
        },
      },
    ];
    oWithMeta.delivery_module = [
      {
        last_tracking_no: '860411223344',
        shipment_provider_info: { name: '  J&T   Express  ' },
      },
    ];

    const oWithoutMeta = sourceOrder() as any;
    oWithoutMeta.main_order_id = 'TT-META-UNIT-2';
    oWithoutMeta.order_status_module = [
      { order_line_id: 'L_META_2', main_order_status: 102, main_sub_order_status: 305, sku_display_status: 121 },
    ];
    oWithoutMeta.sku_module[0].quantity = 1;
    oWithoutMeta.sku_module[0].sku_total_price = { price_val: '12345', currency: 'VND' };
    oWithoutMeta.delivery_module = [{ last_tracking_no: '860499887766' }];

    const parsedPage = parseSellerCenterOrderPage(payload([oWithMeta, oWithoutMeta]), sellerId, [sellerId]);
    assert.equal(parsedPage.orders[0].shippingCarrier, 'J&T Express');
    assert.equal(parsedPage.orders[0].items[0].imageUrl, 'https://p16-oec-sg.ibyteimg.com/thumb-84.webp');
    assert.equal(parsedPage.orders[0].items[1].imageUrl, 'https://p16-oec-sg.ibyteimg.com/full-only.webp');
    assert.equal(parsedPage.orders[1].shippingCarrier, undefined);

    const mapped = mapSellerCenterPageToVerifiedCoreOrders(parsedPage, sellerId);
    assert.equal(mapped.verifiedOrders.length, 2);
    assert.equal(mapped.verifiedOrders[0].shippingCarrier, 'J&T Express');
    assert.equal(mapped.verifiedOrders[0].items[0].imageUrl, 'https://p16-oec-sg.ibyteimg.com/thumb-84.webp');
    assert.equal(mapped.verifiedOrders[0].items[1].imageUrl, 'https://p16-oec-sg.ibyteimg.com/full-only.webp');
    assert.equal(mapped.verifiedOrders[1].shippingCarrier, undefined);

    const summary = summarizeSellerOrderPage(parsedPage);
    assert.equal(summary.skuImageRows, 2);
    assert.equal(summary.carrierRows, 1);
    assert.equal(JSON.stringify(summary).includes('ibyteimg.com'), false);

    // P2-3 fallback precedence: invalid primary tracking/carrier/image does not mask valid secondary fields
    const oPrecedence = sourceOrder() as any;
    oPrecedence.main_order_id = 'TT-META-PRECEDENCE-1';
    oPrecedence.order_status_module = [
      { order_line_id: 'L_PREC_1', main_order_status: 102, main_sub_order_status: 305, sku_display_status: 121 },
    ];
    oPrecedence.sku_module = [
      {
        sku_id: 'SKU_PREC_1',
        product_id: 'PROD_PREC_1',
        seller_sku_name: 'HV-PREC-1',
        product_name: 'Precedence Item',
        quantity: 1,
        sku_unit_price: { price_val: '50000', currency: 'VND' },
        sku_total_price: { price_val: '50000', currency: 'VND' },
        image_url: 'http://insecure.example/primary.jpg',
        imageUrl: 'https://p16-oec-sg.ibyteimg.com/secondary-valid.webp',
      },
    ];
    oPrecedence.delivery_module = [
      {
        last_tracking_no: 'N/A',
        tracking_no: '860477778888',
        shipment_provider_info: { name: 'UNKNOWN' },
        shipping_provider_name: 'SPX Express',
      },
    ];
    const parsedPrecedence = parseSellerCenterOrderPage(payload([oPrecedence]), sellerId, [sellerId]);
    assert.deepEqual(parsedPrecedence.orders[0].trackingNumbers, ['860477778888']);
    assert.equal(parsedPrecedence.orders[0].shippingCarrier, 'SPX Express');
    assert.equal(parsedPrecedence.orders[0].items[0].imageUrl, 'https://p16-oec-sg.ibyteimg.com/secondary-valid.webp');
  });

  it('T3: ingestSnapshot trims empty primary payment strings before fallback and defaults missing SKU to TIKTOK_SKU', async () => {
    const migrationsDir = path.resolve(import.meta.dirname, '../../services/app/migrations');
    const sqlite = new DatabaseSync(':memory:');
    for (const file of readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort()) {
      sqlite.exec(readFileSync(path.join(migrationsDir, file), 'utf8'));
    }
    const now = Date.now();
    sqlite.exec(`
      INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, created_at, updated_at)
      VALUES ('shop_tt_blank', 'tiktok', '${sellerId}', 'Shop Blank Fallback', 'ACTIVE', ${now}, ${now});
    `);
    const db = createD1(sqlite);
    const r2 = createR2();
    const bridge = new TikTokBridgeService();
    let capturedParsed: any = null;
    const ingestRes = await bridge.ingestSnapshot(
      db,
      r2.bucket,
      sellerId,
      [
        {
          orderSn: 'TT-BLANK-FALLBACK-01',
          shopId: sellerId,
          status: 'SHIPPED',
          totalAmount: 95000,
          updateTime: 1795454000,
          createTime: 1795453000,
          paymentMethodRaw: '   ',
          payment_method_raw: 'Cash on Delivery',
          shippingCarrier: 'J&T Express',
          items: [{ itemName: 'Item Without SKU', quantity: 1, price: 95000 }],
        } as any,
      ],
      {
        async ingestOrderWebhook(_b, _d, _raw, parsed) {
          capturedParsed = parsed;
          return { success: true, action: 'APPLY_NEW' };
        },
      },
      now,
    );
    assert.equal(ingestRes.ingested, 1);
    assert.equal(capturedParsed?.paymentMethod, 'COD');
    assert.equal(capturedParsed?.paymentStatus, 'COD');
    assert.equal(capturedParsed?.items?.[0]?.sku, 'TIKTOK_SKU');
    sqlite.close();
  });
});
