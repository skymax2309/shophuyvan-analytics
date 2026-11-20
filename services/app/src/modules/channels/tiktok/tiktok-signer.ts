import crypto from 'node:crypto';

/**
 * TikTok Shop Open API v2 HMAC-SHA256 Signer
 * Reference: TikTok Shop Partner Open Platform Documentation
 */

export interface TikTokSignOptions {
  readonly appSecret: string;
  readonly pathname: string;
  readonly queryParams: Record<string, string | number | boolean | undefined | null>;
  readonly bodyString?: string;
}

/**
 * Generates canonical HMAC-SHA256 signature for TikTok Shop Open API v2.
 * String to sign = app_secret + pathname + sorted(k1v1k2v2...) + [body] + app_secret
 */
export function signTikTokRequest(options: TikTokSignOptions): string {
  const { appSecret, pathname, queryParams, bodyString } = options;
  if (!appSecret) {
    throw new Error('TIKTOK_SIGN_ERROR: appSecret is required.');
  }

  // 1. Filter out 'sign' and 'access_token' from query parameters
  const filteredKeys = Object.keys(queryParams).filter(
    (k) => k !== 'sign' && k !== 'access_token' && queryParams[k] !== undefined && queryParams[k] !== null
  );

  // 2. Sort keys alphabetically (ASCII order)
  filteredKeys.sort();

  // 3. Concatenate: app_secret + pathname + k1v1k2v2... + [body] + app_secret
  let stringToSign = appSecret + pathname;
  for (const key of filteredKeys) {
    stringToSign += key + String(queryParams[key]);
  }

  if (bodyString && bodyString.length > 0) {
    stringToSign += bodyString;
  }

  stringToSign += appSecret;

  // 4. Compute HMAC-SHA256 lowercase hex
  return crypto.createHmac('sha256', appSecret).update(stringToSign, 'utf8').digest('hex');
}

/**
 * Verifies incoming TikTok Shop webhook signature.
 * Compares timing-safely to prevent side-channel timing attacks.
 */
export function verifyTikTokWebhookSignature(
  appSecret: string,
  rawBody: string,
  providedSignature: string
): boolean {
  if (!appSecret || !rawBody || !providedSignature) {
    return false;
  }

  const expected = crypto
    .createHmac('sha256', appSecret)
    .update(rawBody, 'utf8')
    .digest('hex')
    .toLowerCase();

  const cleanProvided = providedSignature.trim().toLowerCase();
  if (expected.length !== cleanProvided.length) {
    return false;
  }

  try {
    return crypto.timingSafeEqual(
      Buffer.from(expected, 'utf8'),
      Buffer.from(cleanProvided, 'utf8')
    );
  } catch {
    return false;
  }
}
