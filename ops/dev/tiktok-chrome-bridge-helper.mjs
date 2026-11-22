/**
 * TikTok Chrome Bridge Helper (R35 Phase C -> R36 Hardened)
 * Pure functions only. Zero side-effects on import (no spawn, no filesystem writes, no network).
 * Protects everyday user profiles: strictly resolves to isolated ShopHuyVan runtime profiles.
 */

import { createHash, createHmac } from 'node:crypto';
import path from 'node:path';

const FORBIDDEN_PROFILE_SUBSTRINGS = [
  'appdata\\local\\google\\chrome\\user data',
  'appdata/local/google/chrome/user data',
  'google\\chrome\\user data',
  'google/chrome/user data',
];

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

/**
 * Resolves an isolated profile directory path for a specific shop.
 * Throws if path traversal is attempted or if pointing toward standard Chrome user data.
 */
export function resolveIsolatedProfileDir(shopId, baseDir) {
  const sanitized = sanitizeShopId(shopId);
  const rootDir = baseDir
    ? path.resolve(baseDir)
    : path.resolve('E:\\ShopHuyVan\\runtime\\browser-profiles\\tiktok');

  const targetPath = path.resolve(rootDir, sanitized);

  // Path traversal check
  const rel = path.relative(rootDir, targetPath);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Path traversal detected for shopId: ${shopId}`);
  }

  // Protection check against standard everyday Chrome profile
  const lowerTarget = targetPath.toLowerCase();
  for (const forbidden of FORBIDDEN_PROFILE_SUBSTRINGS) {
    if (lowerTarget.includes(forbidden)) {
      throw new Error(`Refusing to use everyday Chrome profile path: ${targetPath}`);
    }
  }

  return targetPath;
}

/**
 * Builds Chrome CLI launch specification for manual seller login.
 * Never spawns processes, never collects credentials.
 */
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
    notes: 'User must log in MANUALLY in the isolated Chrome profile. Zero credentials collected.',
  };
}

/**
 * Computes canonical HMAC-SHA256 signature for internal bridge communication.
 * Message format: `${timestamp}.${nonce}.${rawBody}`
 */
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
