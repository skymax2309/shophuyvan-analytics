import test from 'node:test';
import assert from 'node:assert/strict';
import { ShopeeConnector } from '../../services/app/src/modules/channels/shopee/shopee.connector.ts';
import { LazadaOmsConnector } from '../../services/app/src/modules/channels/lazada/lazada.connector.ts';
import type { ShopAppCredentials } from '../../packages/contracts/channel-connector.contract.ts';

test('R16: Shopee OAuth V2 Authorization URL & Error Diagnostics Fix', async (t) => {
  const syntheticPartnerKey = 'shpk6c53544374724f4d5241596e725a7a425450647071435a6c727751644a77';

  await t.test('TC-R16-01: buildAuthorizationUrl always generates official signed Shopee V2 auth_partner URL', async () => {
    const connector = new ShopeeConnector();
    const creds: ShopAppCredentials = {
      channelId: 'shopee',
      shopId: '170044686',
      environment: 'live',
      partnerId: '2032989',
      partnerKey: syntheticPartnerKey,
      redirectUrl: 'https://huyvan-worker-api.nghiemchihuy.workers.dev/channels/shopee/callback',
    };
    const nonce = 'a193b169ee7843d1929c58f33c754b7466f6fab669bf4c5caa98be035ee787cb';

    const authUrl = await connector.buildAuthorizationUrl(creds, nonce);

    // 1. Must use official Shopee Open Platform V2 shop authorization endpoint
    assert.ok(
      authUrl.startsWith('https://partner.shopeemobile.com/api/v2/shop/auth_partner?'),
      `Expected auth_partner endpoint, got: ${authUrl}`
    );

    // 2. Must NEVER use unofficial or unsigned open.shopee.com/auth
    assert.equal(authUrl.includes('open.shopee.com/auth'), false);

    // 3. Must contain exact partner_id, timestamp, sign, redirect, and state nonce
    const parsed = new URL(authUrl);
    assert.equal(parsed.searchParams.get('partner_id'), '2032989');
    assert.equal(parsed.searchParams.get('state'), nonce);
    assert.equal(parsed.searchParams.get('redirect'), creds.redirectUrl);

    const timestamp = parsed.searchParams.get('timestamp');
    assert.ok(timestamp && Number(timestamp) > 0);

    const sign = parsed.searchParams.get('sign');
    assert.ok(sign && /^[0-9a-f]{64}$/.test(sign), `Invalid HMAC-SHA256 signature format: ${sign}`);
  });

  await t.test('TC-R16-02: buildAuthorizationUrl defaults to In-House partner ID 2032989 when omitted', async () => {
    const connector = new ShopeeConnector();
    const creds: ShopAppCredentials = {
      channelId: 'shopee',
      partnerKey: syntheticPartnerKey,
    };
    const authUrl = await connector.buildAuthorizationUrl(creds, 'test_nonce_999');
    const parsed = new URL(authUrl);
    assert.equal(parsed.searchParams.get('partner_id'), '2032989');
    assert.equal(parsed.searchParams.get('state'), 'test_nonce_999');
  });

  await t.test('TC-R16-03: exchangeCodeForToken passes numeric partner_id and shop_id in POST body', async () => {
    let capturedUrl = '';
    let capturedBody: any = null;

    const mockFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      capturedBody = JSON.parse(String(init?.body || '{}'));
      return new Response(
        JSON.stringify({
          error: '',
          message: '',
          response: {
            access_token: 'test_access_token_token123',
            refresh_token: 'test_refresh_token_ref456',
            expire_in: 14400,
            refresh_expires_in: 2592000,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const connector = new ShopeeConnector(mockFetch);
    const creds: ShopAppCredentials = {
      channelId: 'shopee',
      shopId: '170044686',
      environment: 'live',
      partnerId: '2032989',
      partnerKey: syntheticPartnerKey,
    };

    const tokens = await connector.exchangeCodeForToken(creds, 'valid_code_from_shopee');

    assert.ok(capturedUrl.includes('/api/v2/auth/token/get'));
    assert.ok(capturedUrl.includes('partner_id=2032989'));
    assert.ok(capturedUrl.includes('sign='));
    assert.equal(capturedBody.code, 'valid_code_from_shopee');
    assert.equal(capturedBody.partner_id, 2032989);
    assert.equal(capturedBody.shop_id, 170044686);
    assert.equal(tokens.accessToken, 'test_access_token_token123');
    assert.equal(tokens.refreshToken, 'test_refresh_token_ref456');
    assert.equal(tokens.sellerId, '170044686');
  });

  await t.test('TC-R16-04: exchangeCodeForToken throws descriptive SHOPEE_TOKEN_EXCHANGE_FAILED on vendor error', async () => {
    const mockFetch: typeof fetch = async () => {
      return new Response(
        JSON.stringify({
          error: 'invalid_code',
          message: 'The code is expired or used or invalid, please check the code.',
          request_id: 'e3e3e7f360bd993863a6dc385483d400',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const connector = new ShopeeConnector(mockFetch);
    const creds: ShopAppCredentials = {
      channelId: 'shopee',
      shopId: '170044686',
      environment: 'live',
      partnerId: '2032989',
      partnerKey: syntheticPartnerKey,
    };

    await assert.rejects(
      async () => {
        await connector.exchangeCodeForToken(creds, 'expired_or_invalid_code');
      },
      (err: any) => {
        return (
          err instanceof Error &&
          err.message.includes('SHOPEE_TOKEN_EXCHANGE_FAILED') &&
          err.message.includes('invalid_code')
        );
      }
    );
  });

  await t.test('TC-R16-05: Lazada buildAuthorizationUrl defaults to canonical /channels/lazada/callback', () => {
    const lazada = new LazadaOmsConnector();
    const creds: ShopAppCredentials = {
      channelId: 'lazada',
      partnerId: '135731',
      partnerKey: 'UHMS2CUNhAspEYgNMYZ1ywytbHhCx1wK',
    };
    const authUrl = lazada.buildAuthorizationUrl(creds, 'state_lazada_test_123');
    assert.ok(authUrl.startsWith('https://auth.lazada.com/oauth/authorize?'));
    assert.ok(authUrl.includes('client_id=135731'));
    assert.ok(authUrl.includes('state=state_lazada_test_123'));
    assert.ok(authUrl.includes('redirect_uri=https%3A%2F%2Fhuyvan-worker-api.nghiemchihuy.workers.dev%2Fchannels%2Flazada%2Fcallback'));
  });

  await t.test('TC-R16-06: Lazada exchangeCodeForToken sends all params in query string (legacy ShopHuyVan match)', async () => {
    let capturedUrl = '';
    let capturedMethod = '';

    const mockFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      capturedMethod = init?.method || 'GET';
      return new Response(
        JSON.stringify({
          access_token: 'lazada_live_access_token_123',
          refresh_token: 'lazada_live_refresh_token_456',
          expires_in: 2592000,
          refresh_expires_in: 15552000,
          country_user_info: [{ country: 'vn', seller_id: 'vn_seller_100234' }],
          account: 'kinhdoanhonlinegiasoc@gmail.com',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const lazada = new LazadaOmsConnector(mockFetch);
    const creds: ShopAppCredentials = {
      channelId: 'lazada',
      partnerId: '135731',
      partnerKey: 'UHMS2CUNhAspEYgNMYZ1ywytbHhCx1wK',
      shopId: 'shop-lazada-200166591213',
    };

    const tokens = await lazada.exchangeCodeForToken(creds, '0_135731_testcode');

    assert.equal(capturedMethod, 'POST');
    assert.ok(capturedUrl.startsWith('https://auth.lazada.com/rest/auth/token/create?'));
    const parsed = new URL(capturedUrl);
    assert.equal(parsed.searchParams.get('app_key'), '135731');
    assert.equal(parsed.searchParams.get('code'), '0_135731_testcode');
    assert.equal(parsed.searchParams.get('sign_method'), 'sha256');
    const sign = parsed.searchParams.get('sign');
    assert.ok(sign && /^[0-9A-F]{64}$/.test(sign), `Expected uppercase 64-hex sign, got: ${sign}`);

    assert.equal(tokens.accessToken, 'lazada_live_access_token_123');
    assert.equal(tokens.refreshToken, 'lazada_live_refresh_token_456');
    assert.equal(tokens.sellerId, 'vn_seller_100234');
  });
});
