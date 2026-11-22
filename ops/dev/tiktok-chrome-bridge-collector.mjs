/**
 * TikTok Shop Seller Center Local Desktop Collector CLI (R39)
 * File: analytics/ops/dev/tiktok-chrome-bridge-collector.mjs
 *
 * Security & Privacy Invariants:
 * - Zero side-effects on module import (CLI main runs only when invoked directly).
 * - Never opens everyday personal Chrome profiles; strictly uses resolveIsolatedProfileDir.
 * - Never collects, prompts for, logs, or transmits passwords, OTPs, cookies, or tokens.
 * - Never runs stealth/anti-detection or bypasses TikTok CAPTCHA / 2FA.
 * - Sends only masked seller identity + official Seller Center verification proof + HMAC-SHA256.
 */

import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  buildManualLoginLaunchSpec,
  resolveIsolatedProfileDir,
  signBridgeRequest,
  sanitizeShopId,
} from './tiktok-chrome-bridge-helper.mjs';

export const OFFICIAL_SELLER_CENTER_ORIGINS = Object.freeze([
  'https://seller-vn.tiktok.com',
  'https://seller.tiktokglobalshop.com',
  'https://seller-us.tiktok.com',
]);

const FORBIDDEN_KEY_PATTERN = /cookie|password|passwd|session_token|refresh_token|access_token|secret|localStorage|cdp_url/i;

/**
 * Masks email or phone seller identity before sending any telemetry to OmiHub.
 * Never transmits raw personal phone numbers or email addresses.
 */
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

/**
 * Client-side defense-in-depth mirror of backend secret-field rejection.
 */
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

/**
 * Builds an explicit manual-login report payload after checking official Seller Center origin.
 * Marked STRICTLY as MANUAL_LOGIN_REPORTED_UNVERIFIED because local desktop scripts cannot
 * independently attest a live TikTok session without reading browser cookies/credentials.
 * Never sets collectorAuthenticated or vendorAttestedByServer.
 */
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

/**
 * Computes canonical OmiHub HMAC-SHA256 headers for internal collector endpoints.
 */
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

/**
 * Sends a signed JSON payload to /api/internal/tiktok-bridge/{heartbeat,snapshot}.
 */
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

export function resolveChromeExecutable(explicitPath) {
  if (explicitPath && existsSync(explicitPath)) return explicitPath;
  const candidates = [
    process.env.OMIHUB_CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    path.join(os.homedir(), 'AppData\\Local\\Google\\Chrome\\Application\\chrome.exe'),
  ].filter(Boolean);
  return candidates.find((p) => existsSync(p)) || null;
}

/**
 * Launches Chrome in an isolated per-shop profile pointing strictly to official Seller Center.
 * Never touches everyday Chrome profiles or bypasses login protections.
 */
export function launchIsolatedSellerCenterChrome({
  shopId,
  chromeExecutable,
  baseDir,
  targetUrl = 'https://seller-vn.tiktok.com',
  spawner = spawn,
}) {
  const origin = new URL(targetUrl).origin;
  if (!OFFICIAL_SELLER_CENTER_ORIGINS.includes(origin)) {
    throw new Error(`INVALID_SELLER_ORIGIN: Refusing non-official TikTok login URL '${targetUrl}'`);
  }
  const exe = resolveChromeExecutable(chromeExecutable);
  if (!exe) {
    throw new Error('CHROME_EXECUTABLE_NOT_FOUND: Install Google Chrome or pass --chrome-path');
  }
  const spec = buildManualLoginLaunchSpec(shopId, { baseDir, targetUrl });
  const isolatedDir = resolveIsolatedProfileDir(shopId, baseDir);
  const child = spawner(exe, spec.chromeArgs, {
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
  });
  if (child && typeof child.unref === 'function') {
    child.unref();
  }
  return {
    launched: true,
    shopId,
    sanitizedShopId: sanitizeShopId(shopId),
    profileDir: isolatedDir,
    manualLoginUrl: spec.manualLoginUrl,
    pid: child && typeof child.pid === 'number' ? child.pid : null,
  };
}

export function inspectIsolatedProfileState({ shopId, baseDir } = {}) {
  const profileDir = resolveIsolatedProfileDir(shopId, baseDir);
  return {
    shopId: String(shopId || '').trim(),
    sanitizedShopId: sanitizeShopId(shopId),
    profileDir,
    exists: existsSync(profileDir),
  };
}

function normalizeSnapshotOrderStatus(statusRaw) {
  const s = String(statusRaw || '').trim().toUpperCase();
  if (
    s.includes('AWAITING_SHIPMENT') ||
    s.includes('AWAITING') ||
    s.includes('CHỜ VẬN CHUYỂN') ||
    s.includes('TO_SHIP') ||
    s.includes('CHỜ GIAO HÀNG')
  ) {
    return 'READY_TO_SHIP';
  }
  if (s.includes('SHIPPED') || s.includes('ĐANG VẬN CHUYỂN') || s.includes('IN_TRANSIT')) {
    return 'SHIPPED';
  }
  if (
    s.includes('DELIVERED') ||
    s.includes('COMPLETED') ||
    s.includes('ĐÃ GIAO HÀNG') ||
    s.includes('HOÀN THÀNH')
  ) {
    return 'COMPLETED';
  }
  if (s.includes('CANCEL') || s.includes('HỦY')) {
    return 'CANCELLED';
  }
  return s || 'READY_TO_SHIP';
}

function maskBuyerPhoneIfRaw(raw) {
  const s = String(raw || '').trim();
  if (!s) return undefined;
  if (s.includes('*')) return s;
  if (s.length >= 6) return `${s.slice(0, 3)}****${s.slice(-3)}`;
  return '***';
}

function splitCsvLineSimple(line) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

export function parseCsvOrdersForSnapshot(csvText) {
  const clean = String(csvText || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = clean.split('\n').filter((l) => l.trim().length > 0);
  if (lines.length < 2) return [];
  const headers = splitCsvLineSimple(lines[0]).map((h) => h.trim().toLowerCase());
  const idx = (names) => headers.findIndex((h) => names.some((n) => h.includes(n)));
  const cOrder = idx(['order id', 'mã đơn hàng', 'order_id']);
  const cStatus = idx(['order status', 'trạng thái đơn hàng', 'trạng thái']);
  const cSku = idx(['seller sku', 'mã sku người bán', 'mã sku', 'sku']);
  const cItem = idx(['product name', 'tên sản phẩm', 'item_name']);
  const cQty = idx(['quantity', 'số lượng', 'qty']);
  const cPrice = idx(['sku unit original price', 'order amount', 'đơn giá', 'tổng số tiền']);
  const cBuyer = idx(['recipient', 'người nhận', 'buyer name', 'tên người mua']);
  const cPhone = idx(['phone number', 'số điện thoại', 'phone']);
  const cTracking = idx(['tracking id', 'mã vận đơn', 'tracking number']);
  const cCarrier = idx(['shipping provider name', 'đơn vị vận chuyển', 'carrier']);
  const cUpdated = idx(['update time', 'updated time', 'updated at', 'thời gian cập nhật']);
  if (cOrder === -1 || cSku === -1) {
    throw new Error('CSV_MISSING_COLUMNS: Order ID and Seller SKU are required');
  }
  const byOrder = new Map();
  for (let r = 1; r < lines.length; r++) {
    const cols = splitCsvLineSimple(lines[r]);
    const orderSn = (cols[cOrder] || '').trim();
    const sku = (cols[cSku] || '').trim();
    if (!orderSn || !sku) continue;
    const qty = Math.max(1, parseInt(cols[cQty] || '1', 10) || 1);
    const unitPrice = parseFloat(String(cols[cPrice] || '0').replace(/[^0-9.]/g, '')) || 0;
    const itemName = cItem !== -1 ? (cols[cItem] || sku).trim() : sku;
    const rawUpdated = cUpdated !== -1 ? (cols[cUpdated] || '').trim() : '';
    const parsedUpdateTs = rawUpdated ? Date.parse(rawUpdated) : Number.NaN;
    const providerEventTimestamp =
      Number.isFinite(parsedUpdateTs) && parsedUpdateTs > 0 ? Math.floor(parsedUpdateTs / 1000) : undefined;
    const normalizedStatus = normalizeSnapshotOrderStatus(cStatus !== -1 ? cols[cStatus] : 'READY_TO_SHIP');
    const buyerName = cBuyer !== -1 ? (cols[cBuyer] || '').trim() || undefined : undefined;
    const buyerPhone = cPhone !== -1 ? maskBuyerPhoneIfRaw(cols[cPhone]) : undefined;
    const trackingNumber = cTracking !== -1 ? (cols[cTracking] || '').trim() || undefined : undefined;
    const shippingCarrier = cCarrier !== -1 ? (cols[cCarrier] || '').trim() || undefined : undefined;
    if (!byOrder.has(orderSn)) {
      byOrder.set(orderSn, {
        orderSn,
        status: normalizedStatus,
        totalAmount: unitPrice * qty,
        currency: 'VND',
        ...(buyerName ? { buyerName } : {}),
        ...(buyerPhone ? { buyerPhone } : {}),
        ...(trackingNumber ? { trackingNumber } : {}),
        ...(shippingCarrier ? { shippingCarrier } : {}),
        ...(providerEventTimestamp ? { providerEventTimestamp } : {}),
        items: [{ sku, itemName, quantity: qty, price: unitPrice }],
      });
    } else {
      const existing = byOrder.get(orderSn);
      existing.totalAmount += unitPrice * qty;
      existing.items.push({ sku, itemName, quantity: qty, price: unitPrice });
    }
  }
  return Array.from(byOrder.values());
}

function parseCliArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) {
      args[key] = next;
      i++;
    } else {
      args[key] = 'true';
    }
  }
  return args;
}

export async function runCli(argv) {
  const opts = parseCliArgs(argv);
  const mode = opts.mode || 'launch';
  const shopId = opts['shop-id'];
  const apiBase = opts['api-base'] || process.env.OMIHUB_API_BASE || 'https://huyvan-worker-api.nghiemchihuy.workers.dev';
  const secret = process.env.TIKTOK_BRIDGE_SECRET || '';
  const hostLabel = opts['host-label'] || os.hostname();

  if (!shopId) {
    throw new Error('CLI_ARG_ERROR: --shop-id <shopId> is required');
  }

  if (mode === 'launch') {
    const launched = launchIsolatedSellerCenterChrome({
      shopId,
      chromeExecutable: opts['chrome-path'],
      baseDir: opts['base-dir'],
    });
    process.stdout.write(`${JSON.stringify({ ok: true, mode, ...launched })}\n`);
    return 0;
  }

  if (!secret || secret.length < 32) {
    throw new Error('BRIDGE_SECRET_NOT_CONFIGURED: set TIKTOK_BRIDGE_SECRET (>=32 chars) in environment');
  }

  if (mode === 'heartbeat') {
    const payload = {
      shopId,
      hostLabel,
      ...(opts['masked-identity'] ? { maskedAccountIdentity: maskSellerIdentity(opts['masked-identity']) } : {}),
    };
    const res = await postSignedBridgeRequest({ apiBase, endpointPath: '/api/internal/tiktok-bridge/heartbeat', secret, payload });
    process.stdout.write(`${JSON.stringify(res)}\n`);
    return res.ok ? 0 : 1;
  }

  if (mode === 'report-manual-login' || mode === 'verify') {
    if (String(opts['confirm-manual-login'] || '').toLowerCase() !== 'true') {
      throw new Error('VERIFY_CONFIRMATION_REQUIRED: pass --confirm-manual-login true only after human Seller Center login completes');
    }
    const profileState = inspectIsolatedProfileState({ shopId, baseDir: opts['base-dir'] });
    if (!profileState.exists) {
      throw new Error(`ISOLATED_PROFILE_NOT_FOUND: isolated profile '${profileState.profileDir}' does not exist; run --mode launch first`);
    }
    const sellerOrigin = opts['seller-origin'] || 'https://seller-vn.tiktok.com';
    const rawIdentity = opts['masked-identity'] || '';
    const manualReport = buildManualLoginReport({
      shopId,
      sellerOrigin,
      maskedAccountIdentity: rawIdentity,
      sessionMarker: opts['session-marker'] || '',
    });
    const res = await postSignedBridgeRequest({
      apiBase,
      endpointPath: '/api/internal/tiktok-bridge/heartbeat',
      secret,
      payload: {
        shopId,
        hostLabel,
        maskedAccountIdentity: manualReport.maskedAccountIdentity,
        sellerVerificationProof: manualReport,
      },
    });
    process.stdout.write(
      `${JSON.stringify({
        ...res,
        profileDirVerified: true,
        vendorAttestationAvailable: false,
        sellerSessionVerified: false,
        statusReported: 'MANUAL_LOGIN_REPORTED_UNVERIFIED',
      })}\n`
    );
    return res.ok ? 0 : 1;
  }

  if (mode === 'snapshot-csv') {
    const csvFile = opts['csv-file'];
    if (!csvFile || !existsSync(csvFile)) {
      throw new Error('CLI_ARG_ERROR: valid --csv-file <path> is required for snapshot-csv mode');
    }
    const orders = parseCsvOrdersForSnapshot(readFileSync(csvFile, 'utf8'));
    const res = await postSignedBridgeRequest({
      apiBase,
      endpointPath: '/api/internal/tiktok-bridge/snapshot',
      secret,
      payload: {
        shopId,
        sourceShopId: shopId,
        snapshotSource: 'SELLER_CENTER_CSV_SNAPSHOT',
        orders,
      },
    });
    process.stdout.write(`${JSON.stringify({ ...res, sellerCenterSessionVerifiedByCsv: false })}\n`);
    return res.ok ? 0 : 1;
  }

  throw new Error(`UNSUPPORTED_MODE: '${mode}' (supported: launch, heartbeat, report-manual-login, verify, snapshot-csv)`);
}

const isEntrypoint = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isEntrypoint) {
  runCli(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((err) => {
      process.stderr.write(`${err?.message || String(err)}\n`);
      process.exit(1);
    });
}
