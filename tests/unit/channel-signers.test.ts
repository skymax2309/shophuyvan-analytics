import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  signShopeeShopApi,
  signShopeePublicApi,
  verifyShopeeWebhookSignature,
} from '../../services/app/src/modules/channels/shopee/shopee.signer.ts';
import {
  signLazadaApi,
  verifyLazadaWebhookSignature,
} from '../../services/app/src/modules/channels/lazada/lazada.signer.ts';

describe('Phase 2 Channel Signers: Shopee & Lazada HMAC-SHA256 Unit Tests', () => {
  const shopeePartnerKey = 'test_shopee_secret_partner_key_123456';
  const shopeePartnerId = '2032909';
  const shopeeShopId = '123456789';
  const shopeeAccessToken = 'shopee_sample_access_token_abcdef';
  const timestampSec = 1732000000;

  it('should sign Shopee Shop API returning valid 64-char lowercase hex string', async () => {
    const sign = await signShopeeShopApi({
      partnerId: shopeePartnerId,
      partnerKey: shopeePartnerKey,
      path: '/api/v2/order/get_order_list',
      timestamp: timestampSec,
      accessToken: shopeeAccessToken,
      shopId: shopeeShopId,
    });

    assert.equal(typeof sign, 'string');
    assert.equal(sign.length, 64);
    assert.match(sign, /^[0-9a-f]{64}$/);
    assert.equal(sign, sign.toLowerCase());
  });

  it('should sign Shopee Public API correctly for token operations', async () => {
    const sign = await signShopeePublicApi({
      partnerId: shopeePartnerId,
      partnerKey: shopeePartnerKey,
      path: '/api/v2/auth/token/get',
      timestamp: timestampSec,
    });

    assert.equal(typeof sign, 'string');
    assert.equal(sign.length, 64);
    assert.match(sign, /^[0-9a-f]{64}$/);
  });

  it('should verify Shopee Webhook signature correctly', async () => {
    const webhookUrl = 'https://omihub.pages.dev/api/v1/webhooks/shopee';
    const rawBody = JSON.stringify({ code: 3, data: { ordersn: '241119AABBCC' } });
    
    // Generate valid signature
    const enc = new TextEncoder();
    const keyData = enc.encode(shopeePartnerKey);
    const msgData = enc.encode(`${webhookUrl}|${rawBody}`);
    const key = await crypto.subtle.importKey('raw', keyData, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const sigBuf = await crypto.subtle.sign('HMAC', key, msgData);
    const validSign = Array.from(new Uint8Array(sigBuf)).map((b) => b.toString(16).padStart(2, '0')).join('');

    const isValid = await verifyShopeeWebhookSignature({
      partnerKey: shopeePartnerKey,
      webhookUrl,
      rawBody,
      authorizationHeader: validSign,
    });
    assert.equal(isValid, true);

    const isInvalid = await verifyShopeeWebhookSignature({
      partnerKey: shopeePartnerKey,
      webhookUrl,
      rawBody,
      authorizationHeader: 'bad_signature_here',
    });
    assert.equal(isInvalid, false);
  });

  it('should sign Lazada API with ASCII sorted params returning 64-char uppercase hex string', async () => {
    const lazadaAppSecret = 'test_lazada_secret_key_789';
    const params = {
      app_key: '135731',
      timestamp: 1732000000000,
      sign_method: 'sha256',
      access_token: 'lazada_token_xyz',
      order_id: '99887766',
    };

    const sign = await signLazadaApi({
      apiPath: '/order/get',
      appSecret: lazadaAppSecret,
      queryParams: params,
    });

    assert.equal(typeof sign, 'string');
    assert.equal(sign.length, 64);
    assert.match(sign, /^[0-9A-F]{64}$/);
    assert.equal(sign, sign.toUpperCase());
  });

  it('should verify Lazada Webhook signature matching uppercase format', async () => {
    const lazadaAppSecret = 'test_lazada_secret_key_789';
    const queryParams = {
      app_key: '138495',
      timestamp: 1732000000000,
      sign_method: 'sha256',
      session_id: 'session_buyer_01',
    };

    const sign = await signLazadaApi({
      apiPath: '/channels/lazada/chat/callback',
      appSecret: lazadaAppSecret,
      queryParams,
    });

    const isValid = await verifyLazadaWebhookSignature({
      appSecret: lazadaAppSecret,
      apiPath: '/channels/lazada/chat/callback',
      queryParams,
      receivedSign: sign,
    });
    assert.equal(isValid, true);
  });
});
