/**
 * Lazada Open Platform & IM Chat HMAC-SHA256 Signer (Rule 10, Rule 22)
 * In-House OMS App: Huy OMS (App Key: 135731)
 * In-House IM Chat App: CHAT FOR SHOPHUYVAN LAZADA (App Key: 138495)
 */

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
 */
export async function verifyLazadaWebhookSignature(params: {
  readonly appSecret: string;
  readonly apiPath: string;
  readonly queryParams: Record<string, string | number | boolean | undefined>;
  readonly receivedSign: string;
}): Promise<boolean> {
  if (!params.receivedSign) return false;
  const expectedSign = await signLazadaApi({
    apiPath: params.apiPath,
    appSecret: params.appSecret,
    queryParams: params.queryParams,
  });
  return expectedSign.toUpperCase() === params.receivedSign.trim().toUpperCase();
}
