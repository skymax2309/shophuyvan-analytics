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
 * Computes official TikTok Shop Partner webhook signature
 * String to sign = app_key + rawBody
 * Signature = HMAC-SHA256(app_secret, app_key + rawBody)
 */
export function computeOfficialTikTokWebhookSignature(
  appSecret: string,
  appKey: string,
  rawBody: string
): string {
  if (!appSecret || !appKey) {
    throw new Error('TIKTOK_SIGN_ERROR: appSecret and appKey are required for official webhook signature.');
  }
  return crypto
    .createHmac('sha256', appSecret)
    .update(appKey + rawBody, 'utf8')
    .digest('hex')
    .toLowerCase();
}

/**
 * Verifies incoming TikTok Shop webhook signature.
 * Compares timing-safely to prevent side-channel timing attacks.
 * In OFFICIAL_PARTNER_API mode with appKey, enforces HMAC-SHA256(app_secret, app_key + rawBody).
 */
export function verifyTikTokWebhookSignature(
  appSecret: string,
  rawBody: string,
  providedSignature: string,
  appKey?: string
): boolean {
  if (!appSecret || !rawBody || !providedSignature) {
    return false;
  }

  const cleanProvided = providedSignature.trim().toLowerCase();

  // 1. If appKey is provided (Official TikTok Shop Partner Webhook contract):
  if (appKey && appKey.trim().length > 0) {
    const expectedOfficial = computeOfficialTikTokWebhookSignature(appSecret, appKey.trim(), rawBody);
    if (expectedOfficial.length === cleanProvided.length) {
      try {
        if (
          crypto.timingSafeEqual(
            Buffer.from(expectedOfficial, 'utf8'),
            Buffer.from(cleanProvided, 'utf8')
          )
        ) {
          return true;
        }
      } catch {
        // Fall through to direct fallback
      }
    }
  }

  // 2. Direct rawBody HMAC (legacy / fallback)
  const expected = crypto
    .createHmac('sha256', appSecret)
    .update(rawBody, 'utf8')
    .digest('hex')
    .toLowerCase();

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
