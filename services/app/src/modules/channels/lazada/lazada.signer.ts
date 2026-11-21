/**
 * Lazada Open Platform & IM Chat HMAC-SHA256 Signer (Rule 10, Rule 22)
 * In-House OMS App: Huy OMS (App Key: 135731)
 * In-House IM Chat App: CHAT FOR SHOPHUYVAN LAZADA (App Key: 138495)
 */

import crypto from 'node:crypto';

/**
 * Compares two hex strings using timing-safe comparison to prevent side-channel timing attacks
 */
export function timingSafeCompareHex(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const cleanA = a.trim().toUpperCase();
  const cleanB = b.trim().toUpperCase();
  if (cleanA.length === 0 || cleanB.length === 0 || cleanA.length !== cleanB.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(cleanA, 'utf8'), Buffer.from(cleanB, 'utf8'));
  } catch {
    return false;
  }
}

/**
 * Computes HMAC-SHA256 uppercase hex string using Web Crypto API
 */
export async function hmacSha256UpperHex(keyString: string, message: string): Promise<string> {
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
    .toUpperCase();
}

/**
 * Signs Lazada API request
 * 1. Sort all parameters (except sign itself) in ASCII alphabetical order
 * 2. Concatenate: apiPath + key1 + val1 + key2 + val2 ...
 * 3. HMAC-SHA256 using appSecret
 * 4. Hex uppercase
 */
export async function signLazadaApi(params: {
  readonly apiPath: string;
  readonly appSecret: string;
  readonly queryParams: Record<string, string | number | boolean | undefined>;
}): Promise<string> {
  const sortedKeys = Object.keys(params.queryParams)
    .filter((k) => k !== 'sign' && params.queryParams[k] !== undefined && params.queryParams[k] !== null)
    .sort();

  let signSource = params.apiPath;
  for (const key of sortedKeys) {
    signSource += `${key}${params.queryParams[key]}`;
  }

  return hmacSha256UpperHex(params.appSecret, signSource);
}

/**
 * Verifies Lazada Webhook Callback signature
 * If rawBody is non-empty, the signature MUST cryptographically bind rawBody
 * (either direct HMAC of rawBody or HMAC of apiPath + sortedQueryParams + rawBody).
 * If rawBody is empty (e.g. GET handshake), verifies query parameters alone.
 */
export async function verifyLazadaWebhookSignature(params: {
  readonly appSecret: string;
  readonly apiPath: string;
  readonly queryParams: Record<string, string | number | boolean | undefined>;
  readonly receivedSign: string;
  readonly rawBody?: string;
}): Promise<boolean> {
  if (!params.receivedSign) return false;

  // When rawBody is provided and non-empty (as in order push POSTs),
  // a query-only signature that does not incorporate rawBody CANNOT authorize the request.
  if (params.rawBody && params.rawBody.trim().length > 0) {
    // 1. Direct raw body signature: HMAC-SHA256(appSecret, rawBody)
    const bodySig = await hmacSha256UpperHex(params.appSecret, params.rawBody);
    if (timingSafeCompareHex(bodySig, params.receivedSign)) {
      return true;
    }

    // 2. Bound query + rawBody signature: apiPath + sortedQueryParams + rawBody
    const sortedKeys = Object.keys(params.queryParams)
      .filter((k) => k !== 'sign' && params.queryParams[k] !== undefined && params.queryParams[k] !== null)
      .sort();
    let signSource = params.apiPath;
    for (const key of sortedKeys) {
      signSource += `${key}${params.queryParams[key]}`;
    }
    signSource += params.rawBody;
    const boundSig = await hmacSha256UpperHex(params.appSecret, signSource);
    if (timingSafeCompareHex(boundSig, params.receivedSign)) {
      return true;
    }

    // Fail closed: rawBody is present but not cryptographically bound by receivedSign
    return false;
  }

  // Only if rawBody is completely absent/empty (e.g. GET handshake), verify query parameters
  const expectedSign = await signLazadaApi({
    apiPath: params.apiPath,
    appSecret: params.appSecret,
    queryParams: params.queryParams,
  });
  return timingSafeCompareHex(expectedSign, params.receivedSign);
}
