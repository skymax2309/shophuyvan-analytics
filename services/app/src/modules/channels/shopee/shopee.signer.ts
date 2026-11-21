/**
 * Shopee Open Platform API v2 HMAC-SHA256 Signer (Rule 10, Rule 22)
 * In-House App: chihuy1984 (Partner ID: 2032909)
 * Ads Service: ADS GIADUNGHUYVAN (Partner ID: 2034206)
 */

/**
 * Computes HMAC-SHA256 hex string using Web Crypto API
 */
export async function hmacSha256Hex(keyString: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const keyData = enc.encode(keyString);
  const messageData = enc.encode(message);

  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    keyData,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );

  const signature = await crypto.subtle.sign('HMAC', cryptoKey, messageData);
  const signatureBytes = new Uint8Array(signature);

  return Array.from(signatureBytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .toLowerCase();
}

/**
 * Signs Shopee Shop-level API endpoint
 * Base String: `${partner_id}${path}${timestamp}${access_token}${shop_id}`
 * Output: 64-character lowercase hex string
 */
export async function signShopeeShopApi(params: {
  readonly partnerId: string | number;
  readonly partnerKey: string;
  readonly path: string;
  readonly timestamp: number;
  readonly accessToken: string;
  readonly shopId: string | number;
}): Promise<string> {
  const baseString = `${params.partnerId}${params.path}${params.timestamp}${params.accessToken}${params.shopId}`;
  return hmacSha256Hex(params.partnerKey, baseString);
}

/**
 * Signs Shopee Public-level API endpoint (Token exchange / refresh)
 * Base String: `${partner_id}${path}${timestamp}`
 * Output: 64-character lowercase hex string
 */
export async function signShopeePublicApi(params: {
  readonly partnerId: string | number;
  readonly partnerKey: string;
  readonly path: string;
  readonly timestamp: number;
}): Promise<string> {
  const baseString = `${params.partnerId}${params.path}${params.timestamp}`;
  return hmacSha256Hex(params.partnerKey, baseString);
}

/**
 * Verifies Shopee Webhook push signature
 * Base string: `${webhook_url}|${raw_body}`
 */
export async function verifyShopeeWebhookSignature(params: {
  readonly partnerKey: string;
  readonly webhookUrl: string;
  readonly rawBody: string;
  readonly authorizationHeader: string;
}): Promise<boolean> {
  if (!params.authorizationHeader) return false;
  const baseString = `${params.webhookUrl}|${params.rawBody}`;
  const expectedSign = await hmacSha256Hex(params.partnerKey, baseString);
  return expectedSign.toLowerCase() === params.authorizationHeader.trim().toLowerCase();
}
