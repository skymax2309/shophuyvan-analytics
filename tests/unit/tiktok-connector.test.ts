import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  signTikTokRequest,
  verifyTikTokWebhookSignature,
} from '../../services/app/src/modules/channels/tiktok/tiktok-signer.ts';
import {
  parseTikTokOrderCsv,
  sanitizeCsvCell,
  parseCsvLine,
} from '../../services/app/src/modules/channels/tiktok/tiktok-csv-parser.ts';
import { TikTokConnector } from '../../services/app/src/modules/channels/tiktok/tiktok.connector.ts';
import { ConnectorRegistry } from '../../services/app/src/core/connector-registry.ts';

describe('Step 5 Unit: TikTok Shop Connector, HMAC Signer & CSV Normalizer', () => {
  const mockAppKey = 'test_app_key_123';
  const mockAppSecret = 'test_app_secret_456_xyz';
  const mockShopId = 'shop_giadunghuyvan_tiktok';

  describe('1. TikTok Shop HMAC-SHA256 Signer', () => {
    it('should sort query params alphabetically and produce valid 64-char lowercase hex signature', () => {
      const pathname = '/order/202309/orders/search';
      const queryParams = {
        timestamp: 1732000000,
        app_key: mockAppKey,
        shop_cipher: mockShopId,
        page_size: 20,
        sign: 'SHOULD_BE_IGNORED',
        access_token: 'SHOULD_BE_IGNORED',
      };

      const signature = signTikTokRequest({
        appSecret: mockAppSecret,
        pathname,
        queryParams,
      });

      assert.equal(typeof signature, 'string');
      assert.equal(signature.length, 64);
      assert.match(signature, /^[0-9a-f]{64}$/);

      // Verify manually against expected string to sign
      // sorted keys: app_key, page_size, shop_cipher, timestamp
      const expectedStringToSign =
        mockAppSecret +
        pathname +
        'app_key' + mockAppKey +
        'page_size20' +
        'shop_cipher' + mockShopId +
        'timestamp1732000000' +
        mockAppSecret;

      const expectedSig = crypto
        .createHmac('sha256', mockAppSecret)
        .update(expectedStringToSign, 'utf8')
        .digest('hex');

      assert.equal(signature, expectedSig);
    });

    it('should include bodyString into signature computation when present', () => {
      const pathname = '/product/202309/inventory/update';
      const queryParams = { app_key: mockAppKey, timestamp: 1732000000 };
      const body = JSON.stringify({ product_id: '123456', skus: [{ id: 'sku_1', stock: 50 }] });

      const sigWithBody = signTikTokRequest({
        appSecret: mockAppSecret,
        pathname,
        queryParams,
        bodyString: body,
      });

      const sigWithoutBody = signTikTokRequest({
        appSecret: mockAppSecret,
        pathname,
        queryParams,
      });

      assert.notEqual(sigWithBody, sigWithoutBody);
    });

    it('should verify valid webhook signature and reject tampered body', () => {
      const rawBody = JSON.stringify({ type: 1, event: 'ORDER_STATUS_CHANGE', order_id: '57889900' });
      const validSig = crypto.createHmac('sha256', mockAppSecret).update(rawBody, 'utf8').digest('hex');

      assert.equal(verifyTikTokWebhookSignature(mockAppSecret, rawBody, validSig), true);
      assert.equal(verifyTikTokWebhookSignature(mockAppSecret, rawBody, 'tampered_or_invalid_sig'), false);
      assert.equal(verifyTikTokWebhookSignature(mockAppSecret, rawBody + ' ', validSig), false);
      assert.equal(verifyTikTokWebhookSignature('', rawBody, validSig), false);
    });
  });

  describe('2. TikTok Shop Seller Export CSV Parser & Security Normalizer', () => {
    it('should disarm formula injection attacks (leading =, +, -, @)', () => {
      assert.equal(sanitizeCsvCell("=cmd|' /C calc'!A0"), "'=cmd|' /C calc'!A0");
      assert.equal(sanitizeCsvCell('+12345678'), "'+12345678");
      assert.equal(sanitizeCsvCell('-SUM(A1:A10)'), "'-SUM(A1:A10)");
      assert.equal(sanitizeCsvCell('@ATTACK'), "'@ATTACK");
      assert.equal(sanitizeCsvCell('Normal SKU 123'), 'Normal SKU 123');
    });

    it('should parse CSV lines with quotes and nested commas', () => {
      const line = '57889900,"Bo Noi Inox, 3 Mon",2,350000,"Nguyen Van A"';
      const parsed = parseCsvLine(line);
      assert.equal(parsed.length, 5);
      assert.equal(parsed[0], '57889900');
      assert.equal(parsed[1], 'Bo Noi Inox, 3 Mon');
      assert.equal(parsed[2], '2');
      assert.equal(parsed[3], '350000');
      assert.equal(parsed[4], 'Nguyen Van A');
    });

    it('should parse valid synthetic TikTok Shop order export and normalize into ExternalOrderPayload', () => {
      const sampleCsv = `Order ID,Order Status,Seller SKU,Product Name,Quantity,SKU Unit Original Price,Recipient,Phone Number,Tracking ID,Shipping Provider Name,Created Time
57889901,Awaiting_Shipment,NOI-INOX-01,Bo Noi Inox 3 Mon,1,350000,Nguyen Van A,0901234567,TTSVN001,J&T Express VN,2026-11-19 10:00:00
57889901,Awaiting_Shipment,CHAO-CHONG-DINH,Chao Chien Chống Dính 24cm,2,150000,Nguyen Van A,0901234567,TTSVN001,J&T Express VN,2026-11-19 10:00:00
57889902,In_Transit,BINH-GIU-NHIET-500ML,Binh Nuoc Inox 500ml,1,120000,Tran Thi B,0987654321,TTSVN002,J&T Express VN,2026-11-19 11:30:00`;

      const result = parseTikTokOrderCsv(sampleCsv, mockShopId);

      assert.equal(result.totalRows, 3);
      assert.equal(result.uniqueOrderCount, 2);
      assert.equal(result.validOrders.length, 2);
      assert.equal(result.rejectedRows.length, 0);

      // Verify order 1 (has 2 aggregated items)
      const order1 = result.validOrders.find((o) => o.externalOrderId === '57889901');
      assert.ok(order1);
      assert.equal(order1.channelId, 'tiktok');
      assert.equal(order1.shopId, mockShopId);
      assert.equal(order1.status, 'READY_TO_SHIP');
      assert.equal(order1.items.length, 2);
      assert.equal(order1.totalAmount, 350000 + 150000 * 2);
      assert.equal(order1.shippingCarrier, 'J&T Express VN');
      assert.equal(order1.trackingNumber, 'TTSVN001');

      // Verify order 2
      const order2 = result.validOrders.find((o) => o.externalOrderId === '57889902');
      assert.ok(order2);
      assert.equal(order2.status, 'SHIPPED');
      assert.equal(order2.items.length, 1);
      assert.equal(order2.totalAmount, 120000);
    });

    it('should reject malformed rows without Order ID or SKU and record rejection reasons', () => {
      const badCsv = `Order ID,Seller SKU,Quantity,Order Status
,NOI-INOX-01,1,Awaiting_Shipment
57889903,,2,Awaiting_Shipment
57889904,CHAO-01,1,Awaiting_Shipment`;

      const result = parseTikTokOrderCsv(badCsv, mockShopId);
      assert.equal(result.rejectedRows.length, 2);
      assert.equal(result.validOrders.length, 1);
      assert.equal(result.validOrders[0].externalOrderId, '57889904');
    });

    it('should throw when CSV has missing required header columns', () => {
      const invalidHeaderCsv = `Some Column,Another Column,Price\n1,2,300`;
      assert.throws(() => parseTikTokOrderCsv(invalidHeaderCsv, mockShopId), /CSV_PARSE_ERROR/);
    });
  });

  describe('3. TikTokConnector Operations & Registry Integration', () => {
    const connector = new TikTokConnector();

    it('should expose valid manifest with supportsChat=false per owner requirements', () => {
      assert.equal(connector.manifest.channelId, 'tiktok');
      assert.equal(connector.manifest.displayName, 'TikTok Shop');
      assert.equal(connector.manifest.category, 'marketplace');
      assert.equal(connector.manifest.supportsWebhook, true);
      assert.equal(connector.manifest.supportsInventoryPush, true);
      assert.equal(connector.manifest.supportsChat, false); // Chat requires special closed-beta whitelist
      assert.equal(connector.manifest.supportsAds, false);
    });

    it('should build valid OAuth authorization URL', () => {
      const url = connector.buildAuthorizationUrl(
        {
          channelId: 'tiktok',
          shopId: mockShopId,
          environment: 'live',
          partnerId: mockAppKey,
          redirectUrl: 'https://omihub.pages.dev/api/v1/auth/callback/tiktok',
        },
        'xyz_csrf_state_123'
      );

      assert.ok(url.startsWith('https://services.tiktokshop.com/open/authorize'));
      assert.ok(url.includes(`app_key=${mockAppKey}`));
      assert.ok(url.includes('state=xyz_csrf_state_123'));
      assert.ok(url.includes('redirect_uri='));
    });

    it('should exchange code for tokens and refresh tokens', async () => {
      const tokens = await connector.exchangeCodeForToken(
        {
          channelId: 'tiktok',
          shopId: mockShopId,
          environment: 'live',
          partnerId: mockAppKey,
          partnerKey: mockAppSecret,
        },
        'test_auth_code_999'
      );

      assert.ok(tokens.accessToken);
      assert.ok(tokens.refreshToken);
      assert.ok(tokens.expireAtEpochMs > Date.now());

      const refreshed = await connector.refreshAccessToken(
        {
          channelId: 'tiktok',
          shopId: mockShopId,
          environment: 'live',
          partnerId: mockAppKey,
          partnerKey: mockAppSecret,
        },
        tokens.refreshToken
      );

      assert.ok(refreshed.accessToken);
      assert.equal(refreshed.refreshToken, tokens.refreshToken);
    });

    it('should arrange shipment and produce tracking number receipt', async () => {
      const auth = {
        tenantId: 'inhouse',
        shopId: mockShopId,
        channelId: 'tiktok',
        credentials: { channelId: 'tiktok', shopId: mockShopId, environment: 'live' as const },
      };

      const result = await connector.arrangeShipment(auth, {
        orderId: '57889901',
        shippingMethod: 'PICKUP',
      });

      assert.equal(result.success, true);
      assert.equal(result.channelId, 'tiktok');
      assert.ok(result.trackingNumber?.startsWith('TTSVN'));
    });

    it('should push inventory updates returning valid receipts', async () => {
      const auth = {
        tenantId: 'inhouse',
        shopId: mockShopId,
        channelId: 'tiktok',
        credentials: { channelId: 'tiktok', shopId: mockShopId, environment: 'live' as const },
      };

      const result = await connector.pushInventory(auth, [
        { sku: 'NOI-INOX-01', quantity: 75 },
        { sku: 'CHAO-CHONG-DINH', quantity: 30 },
      ]);

      assert.equal(result.totalRequested, 2);
      assert.equal(result.successCount, 2);
      assert.equal(result.receipts.length, 2);
      assert.equal(result.receipts[0].channelId, 'tiktok');
      assert.equal(result.receipts[0].updatedQuantity, 75);
    });

    it('should return online health status', async () => {
      const health = await connector.healthCheck();
      assert.equal(health.healthy, true);
      assert.equal(health.channelId, 'tiktok');
    });

    it('should register into ConnectorRegistry seamlessly without coupling in generic layers (Rule 21.9)', () => {
      const registry = new ConnectorRegistry();
      registry.register(connector);

      assert.equal(registry.has('tiktok'), true);
      const resolved = registry.resolve('tiktok');
      assert.equal(resolved.manifest.channelId, 'tiktok');
      assert.equal(resolved.manifest.displayName, 'TikTok Shop');
    });
  });
});
