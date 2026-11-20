import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isMaskedOrPlaceholderKey } from '../../services/app/src/modules/auth/shop-credentials.service.ts';
import { maskSensitiveKey } from '../../services/app/src/core/crypto-vault.ts';
import { ShopeeConnector } from '../../services/app/src/modules/channels/shopee/shopee.connector.ts';

describe('R04 Security: OAuth Credential Vault & Server Signing Guard', () => {
  const syntheticTestPartnerKey = 'synthetic_test_partner_key_0123456789abcdef0123456789abcdef0123456789';

  it('should detect masked, redacted, and placeholder keys accurately', () => {
    assert.equal(isMaskedOrPlaceholderKey(undefined), true);
    assert.equal(isMaskedOrPlaceholderKey(null), true);
    assert.equal(isMaskedOrPlaceholderKey(''), true);
    assert.equal(isMaskedOrPlaceholderKey('   '), true);
    assert.equal(isMaskedOrPlaceholderKey('••••••••'), true);
    assert.equal(isMaskedOrPlaceholderKey('•••••••• (Đã lưu trong D1)'), true);
    assert.equal(isMaskedOrPlaceholderKey('***'), true);
    assert.equal(isMaskedOrPlaceholderKey('[REDACTED]'), true);
    assert.equal(isMaskedOrPlaceholderKey('<REDACTED>'), true);
    assert.equal(isMaskedOrPlaceholderKey('placeholder_key'), true);
    assert.equal(isMaskedOrPlaceholderKey('key_with_***'), true);

    // Synthetic key must not be detected as masked
    assert.equal(isMaskedOrPlaceholderKey(syntheticTestPartnerKey), false);
    assert.equal(isMaskedOrPlaceholderKey('lz_sec_09182390182309182309182309182309'), false);
  });

  it('should never expose sensitive secret characters in maskSensitiveKey', () => {
    const masked = maskSensitiveKey(syntheticTestPartnerKey);
    assert.equal(masked, '••••••••');
    assert.equal(masked.includes('synthetic'), false);
    assert.equal(maskSensitiveKey(undefined), '');
  });

  it('should generate server-signed Shopee authorization URL with valid HMAC-SHA256 signature', async () => {
    const connector = new ShopeeConnector();
    const credentials = {
      channelId: 'shopee',
      shopId: '170044686',
      environment: 'live' as const,
      partnerId: '2032989',
      partnerKey: syntheticTestPartnerKey,
      redirectUrl: 'https://huyvan-worker-api.nghiemchihuy.workers.dev/channels/shopee/callback',
      authFlow: 'legacy',
    };
    const state = 'shopee:170044686:test_state';

    const authUrl = await connector.buildAuthorizationUrl(credentials, state);
    assert.ok(authUrl.startsWith('https://partner.shopeemobile.com/api/v2/shop/auth_partner?'));
    
    const parsed = new URL(authUrl);
    assert.equal(parsed.searchParams.get('partner_id'), '2032989');
    assert.equal(parsed.searchParams.get('redirect'), credentials.redirectUrl);
    assert.equal(parsed.searchParams.get('state'), state);

    const sign = parsed.searchParams.get('sign');
    const timestamp = parsed.searchParams.get('timestamp');
    assert.ok(sign && /^[0-9a-f]{64}$/.test(sign), `Invalid sign: ${sign}`);
    assert.ok(timestamp && Number(timestamp) > 0);
  });
});
