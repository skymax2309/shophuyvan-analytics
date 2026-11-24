/**
 * Test-only harness utilities for R35/R36/R39 TikTok Seller Center bridge tests.
 * Replaces deleted legacy ops/dev/tiktok-chrome-bridge-{collector,helper}.mjs imports
 * strictly within tests/; zero production runtime or Core source exports live here.
 */

import { createHash, createHmac, randomUUID } from 'node:crypto';
import path from 'node:path';

export const OFFICIAL_SELLER_CENTER_ORIGINS = Object.freeze([
  'https://seller-vn.tiktok.com',
  'https://seller.tiktokglobalshop.com',
  'https://seller-us.tiktok.com',
]);

const FORBIDDEN_PROFILE_SUBSTRINGS = [
  'appdata\\local\\google\\chrome\\user data',
  'appdata/local/google/chrome/user data',
  'google\\chrome\\user data',
  'google/chrome/user data',
];

const FORBIDDEN_KEY_PATTERN = /cookie|password|passwd|session_token|refresh_token|access_token|secret|localStorage|cdp_url/i;

export function sanitizeShopId(shopId) {
  if (typeof shopId !== 'string') {
    throw new Error('INVALID_SHOP_ID: shopId must be a non-empty string');
  }
  if (/[\u0000-\u001f\u007f]/.test(shopId)) {
    throw new Error('INVALID_SHOP_ID: shopId contains control characters or null bytes');
  }
  const raw = shopId.trim();
  if (raw.length < 1 || raw.length > 256) {
    throw new Error('INVALID_SHOP_ID: shopId must be between 1 and 256 characters');
  }
  if (raw.includes('..') || raw.includes('/') || raw.includes('\\') || raw.includes(':')) {
    throw new Error(`INVALID_SHOP_ID: Path traversal or forbidden character detected in shopId: ${shopId}`);
  }
  const hashHex = createHash('sha256').update(raw, 'utf8').digest('hex').slice(0, 16);
  const prefix = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32) || 'shop';
  return `${prefix}__${hashHex}`;
}

export function deriveProfileKey(shopId) {
  return `tiktok-shop-${sanitizeShopId(shopId)}`;
}

export function resolveIsolatedProfileDir(shopId, baseDir) {
  const sanitized = sanitizeShopId(shopId);
  const rootDir = baseDir
    ? path.resolve(baseDir)
    : path.resolve('E:\\ShopHuyVan\\runtime\\browser-profiles\\tiktok');

  const targetPath = path.resolve(rootDir, sanitized);
  const rel = path.relative(rootDir, targetPath);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Path traversal detected for shopId: ${shopId}`);
  }

  const lowerTarget = targetPath.toLowerCase();
  for (const forbidden of FORBIDDEN_PROFILE_SUBSTRINGS) {
    if (lowerTarget.includes(forbidden)) {
      throw new Error(`Refusing to use everyday Chrome profile path: ${targetPath}`);
    }
  }

  return targetPath;
}

export function buildManualLoginLaunchSpec(shopId, options = {}) {
  const profileDir = resolveIsolatedProfileDir(shopId, options.baseDir);
  const targetUrl = options.targetUrl || 'https://seller-vn.tiktok.com';
  const chromeArgs = [
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-sync',
    targetUrl,
  ];
  return {
    shopId,
    profileDir,
    targetUrl,
    loginUrl: targetUrl,
    manualLoginUrl: targetUrl,
    chromeArgs,
  };
}

export function signBridgeRequest({ secret, timestamp, nonce, rawBody }) {
  if (!secret || typeof secret !== 'string' || secret.length < 32) {
    throw new Error('secret must be at least 32 characters');
  }
  if (!timestamp || !nonce) {
    throw new Error('timestamp and nonce are required');
  }
  const bodyStr = typeof rawBody === 'string' ? rawBody : JSON.stringify(rawBody ?? '');
  const canonical = `${timestamp}.${nonce}.${bodyStr}`;
  return createHmac('sha256', secret).update(canonical, 'utf8').digest('hex');
}

export function maskSellerIdentity(raw) {
  if (typeof raw !== 'string') {
    throw new Error('INVALID_IDENTITY: seller identity must be a non-empty string');
  }
  const trimmed = raw.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new Error('INVALID_IDENTITY: seller identity must be non-empty without control characters');
  }

  if (trimmed.includes('@')) {
    const parts = trimmed.split('@');
    const local = parts[0] || '';
    const domain = parts.slice(1).join('@');
    const visiblePrefix = local.slice(0, Math.min(2, local.length));
    return `${visiblePrefix}***@${domain}`;
  }

  const digitsOnly = trimmed.replace(/\D/g, '');
  if (digitsOnly.length >= 7 && /^\+?[\d\s().-]+$/.test(trimmed)) {
    const head = digitsOnly.slice(0, 2);
    const tail = digitsOnly.slice(-2);
    return `${head}******${tail}`;
  }

  if (trimmed.includes('*')) {
    return trimmed.slice(0, 120);
  }
  if (trimmed.length <= 2) {
    return `${trimmed[0]}***`;
  }
  return `${trimmed.slice(0, 2)}***${trimmed.slice(-2)}`;
}

export function assertNoForbiddenFields(value, depth = 0) {
  if (depth > 20 || value === null || value === undefined) return;
  if (Array.isArray(value)) {
    for (const item of value) {
      assertNoForbiddenFields(item, depth + 1);
    }
    return;
  }
  if (typeof value === 'object') {
    for (const key of Object.keys(value)) {
      if (FORBIDDEN_KEY_PATTERN.test(key)) {
        throw new Error(`BRIDGE_FORBIDDEN_SECRET_FIELD: Refusing to send credential/secret key '${key}'`);
      }
      assertNoForbiddenFields(value[key], depth + 1);
    }
  }
}

export function buildManualLoginReport({
  shopId,
  sellerOrigin,
  maskedAccountIdentity,
  verifiedAtEpochMs = Date.now(),
  sessionMarker = '',
}) {
  const cleanShopId = typeof shopId === 'string' ? shopId.trim() : '';
  if (!cleanShopId) throw new Error('INVALID_SHOP_ID: shopId is required');
  if (!OFFICIAL_SELLER_CENTER_ORIGINS.includes(sellerOrigin)) {
    throw new Error(`INVALID_SELLER_ORIGIN: '${String(sellerOrigin)}' is not an official TikTok Seller Center HTTPS origin`);
  }
  const masked = maskSellerIdentity(maskedAccountIdentity);
  const ts = Math.trunc(Number(verifiedAtEpochMs));
  if (!Number.isFinite(ts) || ts <= 0) {
    throw new Error('INVALID_PROOF_TIMESTAMP: verifiedAtEpochMs must be a positive epoch ms integer');
  }
  const digestInput = `${cleanShopId}|${sellerOrigin}|${masked}|${ts}|${String(sessionMarker || '')}`;
  const proofDigest = createHash('sha256').update(digestInput, 'utf8').digest('hex');

  return {
    proofType: 'MANUAL_LOGIN_REPORTED_UNVERIFIED',
    verifiedShopId: cleanShopId,
    verifiedSellerOrigin: sellerOrigin,
    maskedAccountIdentity: masked,
    verifiedAtEpochMs: ts,
    proofDigest,
  };
}

export function createSignedBridgeHeaders({
  secret,
  rawBody,
  timestampS = String(Math.floor(Date.now() / 1000)),
  nonce = randomUUID(),
}) {
  const signature = signBridgeRequest({
    secret,
    timestamp: String(timestampS),
    nonce: String(nonce),
    rawBody,
  });
  return {
    'Content-Type': 'application/json',
    'X-OmiHub-Bridge-Timestamp': String(timestampS),
    'X-OmiHub-Bridge-Nonce': String(nonce),
    'X-OmiHub-Bridge-Signature': signature,
  };
}

export async function postSignedBridgeRequest({
  apiBase,
  endpointPath,
  secret,
  payload,
  fetcher = globalThis.fetch,
  nowMs = Date.now(),
  nonce = randomUUID(),
}) {
  if (!apiBase || typeof apiBase !== 'string') {
    throw new Error('API_BASE_REQUIRED: apiBase is required');
  }
  if (!endpointPath || typeof endpointPath !== 'string') {
    throw new Error('ENDPOINT_PATH_REQUIRED: endpointPath is required');
  }
  if (typeof fetcher !== 'function') {
    throw new Error('FETCH_UNAVAILABLE: fetch implementation is required');
  }

  assertNoForbiddenFields(payload);
  const rawBody = JSON.stringify(payload);
  const timestampS = String(Math.floor(Number(nowMs) / 1000));
  const headers = createSignedBridgeHeaders({ secret, rawBody, timestampS, nonce });
  const baseUrl = apiBase.replace(/\/+$/, '');
  const normPath = endpointPath.startsWith('/') ? endpointPath : `/${endpointPath}`;

  const res = await fetcher(`${baseUrl}${normPath}`, {
    method: 'POST',
    headers,
    body: rawBody,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, ok: res.ok && json?.success !== false, json };
}
