/**
 * TikTok Chrome Seller Center Bridge Service (R35 Phase C -> R36 Hardened)
 *
 * Manages isolated Chrome-profile session metadata for TikTok Seller Center.
 * Zero credential storage - no cookies, tokens, passwords, localStorage.
 * All session state: 11 canonical statuses with read-time staleness computation.
 *
 * HMAC-SHA256 signature string (canonical):
 *   `${timestamp}.${nonce}.${rawBody}`
 * Where timestamp is epoch SECONDS (string), nonce is arbitrary string, rawBody is the raw request body.
 */

import type { D1Database, R2Bucket } from '@cloudflare/workers-types';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import {
  TIKTOK_SELLER_CENTER_PROVIDER_LABEL,
  resolveVerifiedSellerCenterOmsStatus,
  sanitizeSellerCarrierName,
  sanitizeSellerHttpsImageUrl,
  type SellerCenterLineStatus,
} from './tiktok-seller-private-readmodel.ts';
import {
  normalizeOrderPaymentMetadata,
  sanitizePackageNumber,
  sanitizeTrackingNumber,
  type CanonicalPaymentStatus,
} from '../../orders/order-metadata.util.ts';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type BridgeStatus =
  | 'NOT_CONNECTED'
  | 'WAITING_USER_LOGIN'
  | 'COLLECTOR_HEARTBEAT_ONLY'
  | 'MANUAL_LOGIN_REPORTED_UNVERIFIED'
  | 'CONNECTED_VERIFIED'
  | 'SESSION_EXPIRED'
  | 'REAUTH_REQUIRED'
  | 'SYNCING_READ_ONLY'
  | 'SYNC_STALE'
  | 'SYNC_ERROR'
  | 'PAUSED_PC_OFFLINE'
  | 'DISCONNECTED';

export const OFFICIAL_SELLER_CENTER_ORIGINS = [
  'https://seller-vn.tiktok.com',
  'https://seller.tiktokglobalshop.com',
  'https://seller-us.tiktok.com',
] as const;

export interface SellerIdentityProof {
  readonly proofType:
    | 'MANUAL_LOGIN_REPORTED_UNVERIFIED'
    | 'SELLER_CENTER_SESSION_VERIFIED'
    | 'AUTHORIZED_EXPORT_PROVENANCE';
  readonly verifiedShopId: string;
  readonly verifiedSellerOrigin: string;
  readonly maskedAccountIdentity: string;
  readonly verifiedAtEpochMs: number;
  readonly proofDigest: string;
  readonly collectorAuthenticated?: boolean;
  /** Server-only attestation flag. Never trusted from HTTP collector JSON payloads. */
  readonly vendorAttestedByServer?: boolean;
}

export interface BridgeSessionRow {
  readonly shop_id: string;
  readonly status: BridgeStatus;
  readonly source_mode: string;
  readonly masked_account_identity: string | null;
  readonly profile_key: string;
  readonly host_label: string | null;
  readonly last_heartbeat_at: number | null;
  readonly last_success_at: number | null;
  readonly last_sync_orders_count: number;
  readonly last_error: string | null;
  readonly reauth_requested_at: number | null;
  readonly updated_at: number;
}

export type ProviderConnectionState =
  | 'PENDING_SESSION'
  | 'VERIFIED'
  | 'SYNCING'
  | 'CONNECTED'
  | 'BLOCKED';

export interface BridgeStatusResult {
  readonly shopId: string;
  readonly storedStatus: BridgeStatus;
  readonly effectiveStatus: BridgeStatus;
  readonly providerConnectionState: ProviderConnectionState;
  readonly sessionVerified: boolean;
  readonly dataSynced: boolean;
  readonly hasSyncedData: boolean;
  readonly providerLabel: typeof TIKTOK_SELLER_CENTER_PROVIDER_LABEL;
  readonly sourceMode: string;
  readonly officialPartnerApiAuthorized: false;
  readonly canAutoSyncOrders: false;
  readonly profileKey: string;
  readonly maskedAccountIdentity: string | null;
  readonly hostLabel: string | null;
  readonly lastHeartbeatAt: number | null;
  readonly lastSuccessAt: number | null;
  readonly lastSyncOrdersCount: number;
  readonly lastError: string | null;
  readonly reauthRequestedAt: number | null;
  readonly updatedAt: number;
  readonly stalenessReason?: string;
}

export interface ConnectLaunchSpec {
  readonly shopId: string;
  readonly profileKey: string;
  readonly profileDir: string;
  readonly manualLoginUrl: string;
  readonly chromeArgs: ReadonlyArray<string>;
}

export interface ConnectResult {
  readonly shopId: string;
  readonly status: BridgeStatus;
  readonly sourceMode: string;
  readonly officialPartnerApiAuthorized: false;
  readonly alreadyConnected?: boolean;
  readonly sessionVerified?: boolean;
  readonly dataSynced?: boolean;
  readonly providerConnectionState?: ProviderConnectionState;
  readonly profileKey: string;
  readonly profileDir: string;
  readonly manualLoginUrl: string;
  readonly chromeArgs: ReadonlyArray<string>;
  readonly launchSpec: ConnectLaunchSpec;
  readonly notes: string;
}

export interface VerifySessionResult {
  readonly status: BridgeStatus;
  readonly verified: boolean;
  readonly reason?: string;
}

export interface SyncReadOnlyResult {
  readonly requested: false;
  readonly dispatched: false;
  readonly status: BridgeStatus;
  readonly mode: 'MANUAL_COLLECTOR_PUSH_OR_CSV_ONLY';
  readonly note: string;
}

export interface IngestSnapshotOrder {
  readonly orderSn: string;
  readonly status: string;
  readonly totalAmount?: number;
  readonly currency?: string;
  readonly buyerName?: string;
  readonly buyerPhone?: string;
  readonly trackingNumber?: string;
  readonly packageNumber?: string;
  readonly shippingCarrier?: string;
  readonly paymentMethod?: string;
  readonly paymentMethodRaw?: string;
  readonly paymentStatus?: CanonicalPaymentStatus;
  readonly providerCreatedAt?: unknown;
  readonly createTime?: unknown;
  readonly updateTime?: unknown;
  readonly providerEventTimestamp?: unknown;
  readonly items?: ReadonlyArray<{
    readonly sku: string;
    readonly itemName: string;
    readonly quantity: number;
    readonly price: number;
    readonly imageUrl?: string;
    readonly marketplaceItemId?: string | null;
    readonly marketplaceVariantId?: string | null;
    readonly externalItemId?: string | null;
    readonly externalVariantId?: string | null;
    readonly productId?: string | null;
    readonly product_id?: string | null;
    readonly skuId?: string | null;
    readonly sku_id?: string | null;
  }>;
}

export interface IngestSnapshotResult {
  readonly success?: boolean;
  readonly ingested: number;
  readonly ingestedCount?: number;
  readonly duplicate: number;
  readonly duplicateCount?: number;
  readonly skipped: number;
  readonly skippedCount?: number;
  readonly rejected: number;
  readonly rejectedCount?: number;
  readonly errors: ReadonlyArray<{ orderSn: string; reason: string }>;
  readonly lastSuccessAt: number | null;
  readonly orderCount: number;
}

export interface IngestSnapshotOptions {
  readonly allowSessionVerification?: boolean;
}

export interface RecordHeartbeatOptions {
  readonly shopId?: string;
  readonly sourceMode?: string;
  readonly maskedAccountIdentity?: string;
  readonly hostLabel?: string;
  readonly now?: number;
  readonly allowStickyBlockRecovery?: boolean;
  readonly sellerVerificationProof?: SellerIdentityProof;
}

export interface HeartbeatResult {
  readonly status: BridgeStatus;
  readonly lastHeartbeatAt: number;
}

export interface VerifySignatureParams {
  readonly secret: string;
  readonly timestamp: string;
  readonly nonce: string;
  readonly signature: string;
  readonly rawBody: string;
  readonly now?: number;
}

export interface VerifySignatureResult {
  readonly valid: boolean;
  readonly errorCode?: string;
  readonly errorMessage?: string;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const HEARTBEAT_STALE_MS = 120_000; // 2 minutes -> PAUSED_PC_OFFLINE
const SUCCESS_STALE_MS = 24 * 60 * 60 * 1000; // 24h -> SYNC_STALE
const MAX_SIGNATURE_WINDOW_S = 300; // +/- 5 minutes
const MIN_SECRET_LENGTH = 32;
const BRIDGE_BATCH_CAP = 100;
const PROOF_FRESHNESS_WINDOW_MS = 300_000; // +/- 5 minutes
const PROOF_DIGEST_REGEX = /^[a-fA-F0-9]{16,128}$/;

function bridgeError(code: string, httpStatus: number, message: string): Error {
  return Object.assign(new Error(`${code}: ${message}`), { code, httpStatus });
}

/** Validate and normalize shopId before derivation or DB operations. */
export function validateAndNormalizeShopId(shopId: string): string {
  if (typeof shopId !== 'string') {
    throw bridgeError('INVALID_SHOP_ID', 400, 'shopId must be a non-empty string');
  }
  if (/[\u0000-\u001f\u007f]/.test(shopId)) {
    throw bridgeError('INVALID_SHOP_ID', 400, 'shopId contains control characters or null bytes');
  }
  const raw = shopId.trim();
  if (raw.length < 1 || raw.length > 256) {
    throw bridgeError('INVALID_SHOP_ID', 400, 'shopId must be between 1 and 256 characters');
  }
  if (raw.includes('..') || raw.includes('/') || raw.includes('\\') || raw.includes(':')) {
    throw bridgeError('INVALID_SHOP_ID', 400, `shopId contains forbidden path or drive characters: '${raw}'`);
  }
  return raw;
}

/** Collision-resistant deterministic shopId sanitization with SHA-256 suffixing. */
export function sanitizeShopId(shopId: string): string {
  const raw = validateAndNormalizeShopId(shopId);
  const hashHex = createHash('sha256').update(raw, 'utf8').digest('hex').slice(0, 16);
  const prefix = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32) || 'shop';
  return `${prefix}__${hashHex}`;
}

/** Return the first non-nullish, non-blank value so empty string primary fields fall through cleanly. */
function firstNonBlankValue(...values: unknown[]): unknown {
  for (const val of values) {
    if (val === undefined || val === null) continue;
    if (typeof val === 'string' && val.trim().length === 0) continue;
    return val;
  }
  return undefined;
}

/** Derive the isolated Chrome profile key for a shopId. */
export function deriveProfileKey(shopId: string): string {
  return `tiktok-shop-${sanitizeShopId(shopId)}`;
}

// ---------------------------------------------------------------------------
// Canonical HMAC signature string builder
// ---------------------------------------------------------------------------

/**
 * Build the canonical message string for HMAC-SHA256 signing.
 * Format: `${timestamp}.${nonce}.${rawBody}`
 * timestamp = epoch SECONDS as string, nonce = arbitrary string, rawBody = raw HTTP body.
 */
export function buildBridgeSignatureMessage(timestamp: string, nonce: string, rawBody: string): string {
  return `${timestamp}.${nonce}.${rawBody}`;
}

// ---------------------------------------------------------------------------
// Secret field rejection (recursive, case-insensitive)
// ---------------------------------------------------------------------------

const FORBIDDEN_KEY_PATTERN = /cookie|password|passwd|session_token|refresh_token|access_token|secret|localStorage|cdp_url|cdpurl/i;

export function containsForbiddenField(value: unknown, depth = 0): string | null {
  if (depth > 20) return null;
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const r = containsForbiddenField(item, depth + 1);
      if (r !== null) return r;
    }
    return null;
  }
  if (typeof value === 'object') {
    for (const key of Object.keys(value as Record<string, unknown>)) {
      if (FORBIDDEN_KEY_PATTERN.test(key)) return key;
      const r = containsForbiddenField((value as Record<string, unknown>)[key], depth + 1);
      if (r !== null) return r;
    }
    return null;
  }
  return null;
}

export function hasForbiddenSecretKeys(value: unknown): boolean {
  return containsForbiddenField(value) !== null;
}

const FORBIDDEN_PROFILE_OVERRIDE_KEYS = new Set([
  'profiledir',
  'profile_dir',
  'profilepath',
  'profile_path',
  'userdatadir',
  'user_data_dir',
  'profilekey',
  'profile_key',
]);

export function containsForbiddenProfileOverride(value: unknown, depth = 0): string | null {
  if (depth > 20 || value === null || value === undefined) return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const r = containsForbiddenProfileOverride(item, depth + 1);
      if (r !== null) return r;
    }
    return null;
  }
  if (typeof value === 'object') {
    for (const key of Object.keys(value as Record<string, unknown>)) {
      if (FORBIDDEN_PROFILE_OVERRIDE_KEYS.has(key.toLowerCase())) return key;
      const r = containsForbiddenProfileOverride((value as Record<string, unknown>)[key], depth + 1);
      if (r !== null) return r;
    }
    return null;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Staleness computation (computed on READ, never stored)
// ---------------------------------------------------------------------------

export function computeProviderConnectionState(
  effectiveStatus: BridgeStatus,
  lastSuccessAt: number | null,
  lastSyncOrdersCount: number,
): ProviderConnectionState {
  if (
    effectiveStatus === 'REAUTH_REQUIRED' ||
    effectiveStatus === 'SESSION_EXPIRED' ||
    effectiveStatus === 'PAUSED_PC_OFFLINE' ||
    effectiveStatus === 'SYNC_ERROR' ||
    effectiveStatus === 'DISCONNECTED'
  ) {
    return 'BLOCKED';
  }
  if (effectiveStatus === 'SYNCING_READ_ONLY') {
    return 'SYNCING';
  }
  if (effectiveStatus === 'CONNECTED_VERIFIED') {
    return lastSuccessAt !== null && lastSyncOrdersCount > 0 ? 'CONNECTED' : 'VERIFIED';
  }
  return 'PENDING_SESSION';
}

function computeEffectiveStatus(row: BridgeSessionRow, now: number): { effectiveStatus: BridgeStatus; stalenessReason?: string } {
  const { status, last_heartbeat_at, last_success_at, source_mode } = row;
  const heartbeatStaleWindowMs =
    source_mode === 'TIKTOK_SELLER_CENTER_PRIVATE_ENDPOINT' && status === 'CONNECTED_VERIFIED'
      ? SUCCESS_STALE_MS
      : HEARTBEAT_STALE_MS;

  if (
    status === 'COLLECTOR_HEARTBEAT_ONLY' ||
    status === 'MANUAL_LOGIN_REPORTED_UNVERIFIED' ||
    status === 'CONNECTED_VERIFIED' ||
    status === 'SYNCING_READ_ONLY'
  ) {
    if (last_heartbeat_at !== null && now - last_heartbeat_at > heartbeatStaleWindowMs) {
      return { effectiveStatus: 'PAUSED_PC_OFFLINE', stalenessReason: `No heartbeat for ${Math.floor((now - last_heartbeat_at) / 1000)}s (threshold ${heartbeatStaleWindowMs / 1000}s)` };
    }
    if ((status === 'CONNECTED_VERIFIED' || status === 'SYNCING_READ_ONLY') && last_success_at !== null && now - last_success_at > SUCCESS_STALE_MS) {
      return { effectiveStatus: 'SYNC_STALE', stalenessReason: `No successful sync for ${Math.floor((now - last_success_at) / 1000)}s (threshold ${SUCCESS_STALE_MS / 1000}s)` };
    }
  }

  return { effectiveStatus: status };
}

function rowToStatusResult(row: BridgeSessionRow, now: number): BridgeStatusResult {
  const { effectiveStatus, stalenessReason } = computeEffectiveStatus(row, now);
  const providerConnectionState = computeProviderConnectionState(
    effectiveStatus,
    row.last_success_at,
    row.last_sync_orders_count,
  );
  const sessionVerified = effectiveStatus === 'CONNECTED_VERIFIED' || effectiveStatus === 'SYNCING_READ_ONLY';
  const hasSyncedData = row.last_success_at !== null && row.last_sync_orders_count > 0;
  const dataSynced = effectiveStatus === 'CONNECTED_VERIFIED' && hasSyncedData;
  return {
    shopId: row.shop_id,
    storedStatus: row.status,
    effectiveStatus,
    providerConnectionState,
    sessionVerified,
    dataSynced,
    hasSyncedData,
    providerLabel: TIKTOK_SELLER_CENTER_PROVIDER_LABEL,
    sourceMode: row.source_mode || 'SELLER_CENTER_CHROME_OR_CSV_BRIDGE',
    officialPartnerApiAuthorized: false,
    canAutoSyncOrders: false,
    profileKey: row.profile_key,
    maskedAccountIdentity: row.masked_account_identity,
    hostLabel: row.host_label,
    lastHeartbeatAt: row.last_heartbeat_at,
    lastSuccessAt: row.last_success_at,
    lastSyncOrdersCount: row.last_sync_orders_count,
    lastError: row.last_error,
    reauthRequestedAt: row.reauth_requested_at,
    updatedAt: row.updated_at,
    ...(stalenessReason ? { stalenessReason } : {}),
  };
}

// ---------------------------------------------------------------------------
// D1 helpers
// ---------------------------------------------------------------------------

async function getRow(db: D1Database, shopId: string): Promise<BridgeSessionRow | null> {
  const result = await (db.prepare('SELECT * FROM tiktok_bridge_sessions WHERE shop_id = ?').bind(shopId) as any).first<BridgeSessionRow>();
  return result ?? null;
}

async function upsertRow(db: D1Database, row: Partial<BridgeSessionRow> & { shop_id: string }): Promise<void> {
  const now = Date.now();
  await db.prepare(`
    INSERT INTO tiktok_bridge_sessions (
      shop_id, status, source_mode, masked_account_identity, profile_key,
      host_label, last_heartbeat_at, last_success_at, last_sync_orders_count,
      last_error, reauth_requested_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(shop_id) DO UPDATE SET
      status = excluded.status,
      source_mode = excluded.source_mode,
      profile_key = excluded.profile_key,
      masked_account_identity = COALESCE(excluded.masked_account_identity, tiktok_bridge_sessions.masked_account_identity),
      host_label = COALESCE(excluded.host_label, tiktok_bridge_sessions.host_label),
      last_heartbeat_at = COALESCE(excluded.last_heartbeat_at, tiktok_bridge_sessions.last_heartbeat_at),
      last_success_at = COALESCE(excluded.last_success_at, tiktok_bridge_sessions.last_success_at),
      last_sync_orders_count = excluded.last_sync_orders_count,
      last_error = excluded.last_error,
      reauth_requested_at = excluded.reauth_requested_at,
      updated_at = excluded.updated_at
  `).bind(
    row.shop_id,
    row.status ?? 'NOT_CONNECTED',
    row.source_mode ?? 'SELLER_CENTER_CHROME_OR_CSV_BRIDGE',
    row.masked_account_identity ?? null,
    row.profile_key ?? deriveProfileKey(row.shop_id),
    row.host_label ?? null,
    row.last_heartbeat_at ?? null,
    row.last_success_at ?? null,
    row.last_sync_orders_count ?? 0,
    row.last_error ?? null,
    row.reauth_requested_at ?? null,
    row.updated_at ?? now,
  ).run();
}

async function updateRow(db: D1Database, shopId: string, patch: Partial<BridgeSessionRow>): Promise<void> {
  const now = Date.now();
  const fields: string[] = [];
  const values: unknown[] = [];

  for (const [k, v] of Object.entries(patch)) {
    if (k === 'shop_id') continue;
    fields.push(`${k} = ?`);
    values.push(v);
  }
  if (!fields.length) return;
  fields.push('updated_at = ?');
  values.push(now);
  values.push(shopId);

  await db.prepare(`UPDATE tiktok_bridge_sessions SET ${fields.join(', ')} WHERE shop_id = ?`).bind(...values).run();
}

// ---------------------------------------------------------------------------
// Masked identity validation
// ---------------------------------------------------------------------------

function isMaskedIdentitySafe(value: string): boolean {
  if (/[\u0000-\u001f\u007f]/.test(value) || value.length > 120) return false;
  // Reject if looks unmasked: contains '@' without '*', or unmasked phone digits
  if (value.includes('@') && !value.includes('*')) return false;
  const trimmed = value.trim();
  if (!trimmed.includes('*') && /^\+?\d[\d\s().-]{6,}$/.test(trimmed)) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Verified order status guard (T1: zero READY_TO_SHIP fallback on unknown/numeric)
// ---------------------------------------------------------------------------

export const VERIFIED_CANONICAL_OMS_STATUSES: ReadonlySet<string> = new Set([
  'UNPAID',
  'PENDING',
  'AWAITING_PAYMENT',
  'PROCESSED',
  'CONFIRMED',
  'READY_TO_SHIP',
  'AWAITING_SHIPMENT',
  'TO_SHIP',
  'AWAITING_COLLECTION',
  'PACKED',
  'REPACKED',
  'SHIPPED',
  'IN_TRANSIT',
  'PICKED_UP',
  'ON_THE_WAY',
  'DELIVERED',
  'BUYER_CONFIRMED',
  'COMPLETED',
  'FINISHED',
  'CANCELLED',
  'CANCELED',
  'IN_CANCEL',
  'RETURNED',
  'TO_RETURN',
  'REFUNDED',
  'REVERSE_ORDER',
  'REVERSE_REQUEST',
  'REVERSE_APPROVED',
  'FAILED_DELIVERY',
  'DELIVERY_FAILED',
  'LOST_BY_3PL',
  'DAMAGED_BY_3PL',
]);

function extractLineStatuses(order: any): SellerCenterLineStatus[] | null {
  if (Array.isArray(order?.lineStatuses)) {
    return order.lineStatuses as SellerCenterLineStatus[];
  }
  if (Array.isArray(order?.order_status_module)) {
    return order.order_status_module.map((l: any): SellerCenterLineStatus => ({
      orderLineId: typeof l?.order_line_id === 'string' ? l.order_line_id : null,
      mainOrderStatus: typeof l?.main_order_status === 'number' && Number.isInteger(l.main_order_status) ? l.main_order_status : null,
      mainSubOrderStatus: typeof l?.main_sub_order_status === 'number' && Number.isInteger(l.main_sub_order_status) ? l.main_sub_order_status : null,
      skuDisplayStatus: typeof l?.sku_display_status === 'number' && Number.isInteger(l.sku_display_status) ? l.sku_display_status : null,
    }));
  }
  return null;
}

export function resolveAndValidateIngestOrderStatus(
  order: unknown,
): { readonly ok: true; readonly status: string } | { readonly ok: false; readonly reason: string } {
  if (!order || typeof order !== 'object' || Array.isArray(order)) {
    return { ok: false, reason: 'UNVERIFIED_OR_MISSING_ORDER_STATUS' };
  }
  const o = order as Record<string, unknown>;
  const rawLines = extractLineStatuses(o);
  const rawStatusField = o.status ?? o.orderStatus;

  if (rawLines !== null) {
    const resolved = resolveVerifiedSellerCenterOmsStatus({ lineStatuses: rawLines });
    if (!resolved.verified || !resolved.omsStatus) {
      return { ok: false, reason: resolved.reason };
    }
    if (rawStatusField !== undefined && rawStatusField !== null && rawStatusField !== '') {
      if (typeof rawStatusField !== 'string') {
        return { ok: false, reason: 'UNVERIFIED_OR_MISSING_ORDER_STATUS' };
      }
      const norm = rawStatusField.trim().toUpperCase();
      if (norm !== resolved.omsStatus) {
        return { ok: false, reason: 'PROVIDER_STATUS_MISMATCH_WITH_DECLARED_STATUS' };
      }
    }
    return { ok: true, status: resolved.omsStatus };
  }

  if (typeof rawStatusField !== 'string') {
    return { ok: false, reason: 'UNVERIFIED_OR_MISSING_ORDER_STATUS' };
  }
  let normalized = rawStatusField.trim().toUpperCase();
  if (!normalized || normalized === 'UNKNOWN' || normalized === 'BLOCKED' || /^\d+$/.test(normalized)) {
    return { ok: false, reason: 'UNVERIFIED_OR_MISSING_ORDER_STATUS' };
  }
  if (!VERIFIED_CANONICAL_OMS_STATUSES.has(normalized)) {
    return { ok: false, reason: 'UNVERIFIED_OR_MISSING_ORDER_STATUS' };
  }
  if (normalized === 'AWAITING_SHIPMENT') {
    normalized = 'READY_TO_SHIP';
  }
  return { ok: true, status: normalized };
}

// ---------------------------------------------------------------------------
// Shop channel guard
// ---------------------------------------------------------------------------

async function assertTikTokShop(db: D1Database, shopId: string): Promise<void> {
  const row = await (db.prepare('SELECT channel FROM shops WHERE shop_id = ? LIMIT 1').bind(shopId) as any).first<{ channel: string }>();
  if (!row) throw bridgeError('SHOP_NOT_FOUND', 404, `shop '${shopId}' does not exist`);
  if (row.channel !== 'tiktok') throw bridgeError('WRONG_CHANNEL_SHOP', 403, `shop '${shopId}' is channel '${row.channel}', not 'tiktok'`);
}

// ---------------------------------------------------------------------------
// Class TikTokBridgeService
// ---------------------------------------------------------------------------

export class TikTokBridgeService {
  // ---- getStatus ----
  async getStatus(db: D1Database, shopId: string, now?: number): Promise<BridgeStatusResult | null> {
    const cleanShopId = validateAndNormalizeShopId(shopId);
    await assertTikTokShop(db, cleanShopId);
    const row = await getRow(db, cleanShopId);
    if (!row) {
      return null;
    }
    return rowToStatusResult(row, now ?? Date.now());
  }

  // ---- listStatuses ----
  async listStatuses(db: D1Database, scopeShopIds: ReadonlyArray<string> | null): Promise<ReadonlyArray<BridgeStatusResult>> {
    const now = Date.now();
    let rows: BridgeSessionRow[];
    if (scopeShopIds === null) {
      const result = await (db.prepare('SELECT * FROM tiktok_bridge_sessions ORDER BY updated_at DESC') as any).all<BridgeSessionRow>();
      rows = result?.results ?? [];
    } else {
      if (scopeShopIds.length === 0) return [];
      const placeholders = scopeShopIds.map(() => '?').join(',');
      const result = await (db.prepare(`SELECT * FROM tiktok_bridge_sessions WHERE shop_id IN (${placeholders}) ORDER BY updated_at DESC`).bind(...scopeShopIds) as any).all<BridgeSessionRow>();
      rows = result?.results ?? [];
    }
    return rows.map((r) => rowToStatusResult(r, now));
  }

  // ---- connect ----
  async connect(db: D1Database, shopId: string, _operatorId: string, nowOverride?: number): Promise<ConnectResult> {
    const cleanShopId = validateAndNormalizeShopId(shopId);
    await assertTikTokShop(db, cleanShopId);
    const profileKey = deriveProfileKey(cleanShopId);
    const profileDir = `E:\\ShopHuyVan\\runtime\\browser-profiles\\tiktok\\${sanitizeShopId(cleanShopId)}`;
    const chromeArgs = [
      `--user-data-dir=${profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-sync',
      'https://seller-vn.tiktok.com',
    ];
    const launchSpec: ConnectLaunchSpec = {
      shopId: cleanShopId,
      profileKey,
      profileDir,
      manualLoginUrl: 'https://seller-vn.tiktok.com',
      chromeArgs,
    };

    const now = nowOverride ?? Date.now();
    const existing = await getRow(db, cleanShopId);
    const existingEff = existing ? computeEffectiveStatus(existing, now) : null;
    if (existing && existingEff?.effectiveStatus === 'CONNECTED_VERIFIED' && existing.last_heartbeat_at !== null) {
      const dataSynced = existing.last_success_at !== null && existing.last_sync_orders_count > 0;
      const providerConnectionState = computeProviderConnectionState(
        'CONNECTED_VERIFIED',
        existing.last_success_at,
        existing.last_sync_orders_count,
      );
      return {
        shopId: cleanShopId,
        status: 'CONNECTED_VERIFIED',
        sourceMode: existing.source_mode || 'SELLER_CENTER_CHROME_OR_CSV_BRIDGE',
        officialPartnerApiAuthorized: false,
        alreadyConnected: true,
        sessionVerified: true,
        dataSynced,
        providerConnectionState,
        profileKey,
        profileDir,
        manualLoginUrl: 'https://seller-vn.tiktok.com',
        chromeArgs,
        launchSpec,
        notes: 'Existing verified Seller Center session preserved. Reusing isolated Chrome profile.',
      };
    }

    await upsertRow(db, {
      shop_id: cleanShopId,
      status: 'WAITING_USER_LOGIN',
      source_mode: 'SELLER_CENTER_CHROME_OR_CSV_BRIDGE',
      masked_account_identity: existing?.masked_account_identity ?? null,
      profile_key: profileKey,
      host_label: existing?.host_label ?? null,
      last_heartbeat_at: existing?.last_heartbeat_at ?? null,
      last_success_at: existing?.last_success_at ?? null,
      last_sync_orders_count: existing?.last_sync_orders_count ?? 0,
      last_error: null,
      reauth_requested_at: existing?.reauth_requested_at ?? null,
      updated_at: now,
    });

    return {
      shopId: cleanShopId,
      status: 'WAITING_USER_LOGIN',
      sourceMode: 'SELLER_CENTER_CHROME_OR_CSV_BRIDGE',
      officialPartnerApiAuthorized: false,
      alreadyConnected: false,
      sessionVerified: false,
      dataSynced: false,
      providerConnectionState: 'PENDING_SESSION',
      profileKey,
      profileDir,
      manualLoginUrl: 'https://seller-vn.tiktok.com',
      chromeArgs,
      launchSpec,
      notes: 'User must log in MANUALLY in the isolated Chrome profile. The system never collects credentials.',
    };
  }

  // ---- verifySession ----
  async verifySession(db: D1Database, shopId: string, nowOverride?: number): Promise<VerifySessionResult> {
    const cleanShopId = validateAndNormalizeShopId(shopId);
    await assertTikTokShop(db, cleanShopId);
    const row = await getRow(db, cleanShopId);
    if (!row) return { status: 'NOT_CONNECTED', verified: false, reason: 'NO_SESSION_ROW' };

    const now = nowOverride ?? Date.now();
    const eff = computeEffectiveStatus(row, now);

    if (eff.effectiveStatus === 'PAUSED_PC_OFFLINE') {
      return { status: 'PAUSED_PC_OFFLINE', verified: false, reason: 'NO_COLLECTOR_HEARTBEAT' };
    }

    if (row.status === 'WAITING_USER_LOGIN' || row.status === 'COLLECTOR_HEARTBEAT_ONLY') {
      return { status: row.status, verified: false, reason: 'SELLER_IDENTITY_NOT_VERIFIED' };
    }

    if (row.status === 'MANUAL_LOGIN_REPORTED_UNVERIFIED') {
      return {
        status: 'MANUAL_LOGIN_REPORTED_UNVERIFIED',
        verified: false,
        reason: 'VENDOR_ATTESTATION_UNAVAILABLE',
      };
    }

    if (
      eff.effectiveStatus === 'REAUTH_REQUIRED' ||
      eff.effectiveStatus === 'SESSION_EXPIRED' ||
      eff.effectiveStatus === 'DISCONNECTED' ||
      eff.effectiveStatus === 'SYNC_ERROR' ||
      eff.effectiveStatus === 'SYNC_STALE'
    ) {
      return {
        status: eff.effectiveStatus,
        verified: false,
        reason: eff.stalenessReason ?? eff.effectiveStatus,
      };
    }

    if (eff.effectiveStatus === 'CONNECTED_VERIFIED') {
      if (row.last_heartbeat_at === null) {
        return { status: 'PAUSED_PC_OFFLINE', verified: false, reason: 'NO_COLLECTOR_HEARTBEAT' };
      }
      return { status: 'CONNECTED_VERIFIED', verified: true };
    }

    return { status: eff.effectiveStatus, verified: false, reason: eff.effectiveStatus };
  }

  // ---- requestReauth ----
  async requestReauth(db: D1Database, shopId: string, opts: { requestedFrom?: string }): Promise<BridgeStatusResult> {
    const cleanShopId = validateAndNormalizeShopId(shopId);
    await assertTikTokShop(db, cleanShopId);
    const row = await getRow(db, cleanShopId);
    if (!row) throw bridgeError('SESSION_NOT_FOUND', 404, `no bridge session for shop '${cleanShopId}'`);

    const now = Date.now();
    await updateRow(db, cleanShopId, {
      status: 'REAUTH_REQUIRED',
      reauth_requested_at: now,
      last_error: opts.requestedFrom ? `Reauth requested from: ${opts.requestedFrom}` : null,
    });
    const updated = await getRow(db, cleanShopId);
    return rowToStatusResult(updated!, now);
  }

  // ---- syncReadOnly ----
  async syncReadOnly(db: D1Database, shopId: string): Promise<SyncReadOnlyResult> {
    const cleanShopId = validateAndNormalizeShopId(shopId);
    await assertTikTokShop(db, cleanShopId);
    const row = await getRow(db, cleanShopId);
    const status: BridgeStatus = row ? computeEffectiveStatus(row, Date.now()).effectiveStatus : 'NOT_CONNECTED';
    return {
      requested: false,
      dispatched: false,
      status,
      mode: 'MANUAL_COLLECTOR_PUSH_OR_CSV_ONLY',
      note: 'Worker cannot launch Chrome or pull Seller Center directly. Orders sync only when an authorized local collector pushes an HMAC-signed snapshot or via authorized CSV import.',
    };
  }

  // ---- disconnectSession ----
  async disconnectSession(db: D1Database, shopId: string, confirmed: boolean): Promise<BridgeStatusResult> {
    if (!confirmed) throw bridgeError('DISCONNECT_NOT_CONFIRMED', 400, 'body must include { confirmed: true }');
    const cleanShopId = validateAndNormalizeShopId(shopId);
    await assertTikTokShop(db, cleanShopId);
    const row = await getRow(db, cleanShopId);
    if (!row) throw bridgeError('SESSION_NOT_FOUND', 404, `no bridge session for shop '${cleanShopId}'`);

    const now = Date.now();
    // Must NOT delete or modify orders/inventory/stock
    await updateRow(db, cleanShopId, { status: 'DISCONNECTED', last_error: null, reauth_requested_at: null });
    const updated = await getRow(db, cleanShopId);
    return rowToStatusResult(updated!, now);
  }

  // ---- markSessionBlocked (T3 fail-closed CAPTCHA/login-redirect/mismatch guard) ----
  async markSessionBlocked(
    db: D1Database,
    shopId: string,
    opts: {
      readonly reason:
        | 'SESSION_EXPIRED'
        | 'CAPTCHA_REQUIRED'
        | 'LOGIN_REDIRECT'
        | 'SELLER_VERIFICATION_FAILED'
        | 'SHOP_IDENTITY_MISMATCH';
      readonly hostLabel?: string;
      readonly now?: number;
    }
  ): Promise<BridgeStatusResult> {
    const cleanShopId = validateAndNormalizeShopId(shopId);
    await assertTikTokShop(db, cleanShopId);
    const allowedReasons = new Set([
      'SESSION_EXPIRED',
      'CAPTCHA_REQUIRED',
      'LOGIN_REDIRECT',
      'SELLER_VERIFICATION_FAILED',
      'SHOP_IDENTITY_MISMATCH',
    ]);
    if (!allowedReasons.has(opts.reason)) {
      throw bridgeError('INVALID_BLOCKED_REASON', 400, `Unsupported blocked reason '${String(opts.reason)}'`);
    }
    const now = opts.now ?? Date.now();
    const existing = await getRow(db, cleanShopId);
    const bridgeStatus: BridgeStatus =
      opts.reason === 'SESSION_EXPIRED' || opts.reason === 'LOGIN_REDIRECT'
        ? 'SESSION_EXPIRED'
        : 'REAUTH_REQUIRED';
    const safeLastError = `${opts.reason}: Seller Center Chrome session requires owner re-verification`;
    const hostLabel =
      typeof opts.hostLabel === 'string' && opts.hostLabel.trim()
        ? opts.hostLabel.trim().slice(0, 80)
        : (existing?.host_label ?? 'OWNER_CHROME_CDP');

    if (existing) {
      await updateRow(db, cleanShopId, {
        status: bridgeStatus,
        host_label: hostLabel,
        reauth_requested_at: now,
        last_error: safeLastError,
      });
    } else {
      await upsertRow(db, {
        shop_id: cleanShopId,
        status: bridgeStatus,
        source_mode: 'TIKTOK_SELLER_CENTER_PRIVATE_ENDPOINT',
        masked_account_identity: null,
        profile_key: deriveProfileKey(cleanShopId),
        host_label: hostLabel,
        last_heartbeat_at: now,
        last_success_at: null,
        last_sync_orders_count: 0,
        last_error: safeLastError,
        reauth_requested_at: now,
        updated_at: now,
      });
    }

    const updated = await getRow(db, cleanShopId);
    return rowToStatusResult(updated!, now);
  }

  // ---- recordSyncError (preserves last_success_at & last_sync_orders_count) ----
  async recordSyncError(
    db: D1Database,
    shopId: string,
    opts: {
      readonly errorCode: string;
      readonly errorMessage?: string;
      readonly hostLabel?: string;
      readonly now?: number;
    }
  ): Promise<BridgeStatusResult> {
    const cleanShopId = validateAndNormalizeShopId(shopId);
    await assertTikTokShop(db, cleanShopId);
    const rawCode = typeof opts?.errorCode === 'string' ? opts.errorCode.trim().toUpperCase() : '';
    const cleanCode = /^[A-Z][A-Z0-9_]{1,63}$/.test(rawCode) ? rawCode : 'SYNC_ERROR';
    const cleanMsg =
      typeof opts?.errorMessage === 'string'
        ? opts.errorMessage
            .replace(/[\u0000-\u001f\u007f]+/g, ' ')
            .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 200)
        : '';
    const safeLastError = cleanMsg ? `${cleanCode}: ${cleanMsg}` : cleanCode;
    const nextStatus: BridgeStatus =
      cleanCode === 'SHOP_IDENTITY_MISMATCH' || cleanCode === 'CAPTCHA_REQUIRED'
        ? 'REAUTH_REQUIRED'
        : cleanCode === 'SESSION_EXPIRED' || cleanCode === 'LOGIN_REDIRECT'
          ? 'SESSION_EXPIRED'
          : cleanCode === 'BRIDGE_OFFLINE' || cleanCode === 'LOCAL_BRIDGE_OFFLINE'
            ? 'PAUSED_PC_OFFLINE'
            : 'SYNC_ERROR';

    const now = opts.now ?? Date.now();
    const existing = await getRow(db, cleanShopId);
    const hostLabel =
      typeof opts.hostLabel === 'string' && opts.hostLabel.trim()
        ? opts.hostLabel.trim().slice(0, 80)
        : (existing?.host_label ?? 'OWNER_CHROME_CDP');

    if (existing) {
      await updateRow(db, cleanShopId, {
        status: nextStatus,
        host_label: hostLabel,
        last_error: safeLastError,
        ...(nextStatus === 'REAUTH_REQUIRED' || nextStatus === 'SESSION_EXPIRED'
          ? { reauth_requested_at: now }
          : {}),
      });
    } else {
      await upsertRow(db, {
        shop_id: cleanShopId,
        status: nextStatus,
        source_mode: 'TIKTOK_SELLER_CENTER_PRIVATE_ENDPOINT',
        masked_account_identity: null,
        profile_key: deriveProfileKey(cleanShopId),
        host_label: hostLabel,
        last_heartbeat_at: nextStatus === 'PAUSED_PC_OFFLINE' ? null : now,
        last_success_at: null,
        last_sync_orders_count: 0,
        last_error: safeLastError,
        reauth_requested_at:
          nextStatus === 'REAUTH_REQUIRED' || nextStatus === 'SESSION_EXPIRED' ? now : null,
        updated_at: now,
      });
    }

    const updated = await getRow(db, cleanShopId);
    return rowToStatusResult(updated!, now);
  }

  // ---- recordHeartbeat ----
  async recordHeartbeat(
    db: D1Database,
    shopIdOrOpts: string | (RecordHeartbeatOptions & { readonly shopId: string }),
    opts?: RecordHeartbeatOptions
  ): Promise<HeartbeatResult> {
    const rawShopId = typeof shopIdOrOpts === 'string' ? shopIdOrOpts : shopIdOrOpts.shopId;
    const cleanShopId = validateAndNormalizeShopId(rawShopId);
    const finalOpts: RecordHeartbeatOptions = typeof shopIdOrOpts === 'object' ? shopIdOrOpts : (opts ?? {});
    await assertTikTokShop(db, cleanShopId);
    const now = finalOpts.now ?? Date.now();

    if (finalOpts.maskedAccountIdentity !== undefined) {
      if (typeof finalOpts.maskedAccountIdentity !== 'string' || !isMaskedIdentitySafe(finalOpts.maskedAccountIdentity)) {
        throw bridgeError('UNMASKED_IDENTITY', 400, 'masked_account_identity looks unmasked (contains @ without *)');
      }
    }

    const existing = await getRow(db, cleanShopId);
    const isStickyBlocked =
      existing !== null &&
      (existing.status === 'REAUTH_REQUIRED' ||
        existing.status === 'SESSION_EXPIRED' ||
        existing.status === 'DISCONNECTED');

    const proof = finalOpts.sellerVerificationProof;
    let newStatus: BridgeStatus;
    let maskedAccountIdentity: string | null = existing?.masked_account_identity ?? null;
    const hostLabel: string | null = finalOpts.hostLabel ?? existing?.host_label ?? null;
    const lastSuccessAt: number | null = existing?.last_success_at ?? null;
    let lastError: string | null = existing?.last_error ?? null;
    let reauthRequestedAt: number | null = existing?.reauth_requested_at ?? null;

    if (proof !== undefined) {
      if (!proof || typeof proof !== 'object' || Array.isArray(proof)) {
        throw bridgeError('INVALID_SELLER_VERIFICATION_PROOF', 400, 'sellerVerificationProof must be an object');
      }
      if (proof.collectorAuthenticated !== true) {
        throw bridgeError(
          'UNAUTHORIZED_SELLER_PROOF',
          403,
          'Seller verification proof must originate from an HMAC-authenticated collector'
        );
      }
      if (typeof proof.verifiedShopId !== 'string' || proof.verifiedShopId !== cleanShopId) {
        throw bridgeError(
          'SHOP_IDENTITY_MISMATCH',
          403,
          `Seller verification proof verifiedShopId '${String(proof.verifiedShopId ?? '')}' does not match '${cleanShopId}'`
        );
      }
      if (
        proof.proofType !== 'MANUAL_LOGIN_REPORTED_UNVERIFIED' &&
        proof.proofType !== 'SELLER_CENTER_SESSION_VERIFIED' &&
        proof.proofType !== 'AUTHORIZED_EXPORT_PROVENANCE'
      ) {
        throw bridgeError('INVALID_SELLER_VERIFICATION_PROOF', 400, 'Unsupported sellerVerificationProof.proofType');
      }
      if (!(OFFICIAL_SELLER_CENTER_ORIGINS as ReadonlyArray<string>).includes(proof.verifiedSellerOrigin)) {
        throw bridgeError(
          'INVALID_SELLER_VERIFICATION_PROOF',
          400,
          'verifiedSellerOrigin must be an exact official TikTok Seller Center HTTPS origin'
        );
      }
      const proofMasked = typeof proof.maskedAccountIdentity === 'string' ? proof.maskedAccountIdentity.trim() : '';
      if (!proofMasked || !isMaskedIdentitySafe(proofMasked)) {
        throw bridgeError(
          'INVALID_SELLER_VERIFICATION_PROOF',
          400,
          'proof.maskedAccountIdentity must be non-empty and properly masked (UNMASKED_IDENTITY)'
        );
      }
      if (
        typeof proof.verifiedAtEpochMs !== 'number' ||
        !Number.isFinite(proof.verifiedAtEpochMs) ||
        !Number.isInteger(proof.verifiedAtEpochMs) ||
        Math.abs(now - proof.verifiedAtEpochMs) > PROOF_FRESHNESS_WINDOW_MS
      ) {
        throw bridgeError(
          'INVALID_SELLER_VERIFICATION_PROOF',
          400,
          `proof.verifiedAtEpochMs must be a finite integer within ±${PROOF_FRESHNESS_WINDOW_MS}ms of server time`
        );
      }
      if (typeof proof.proofDigest !== 'string' || !PROOF_DIGEST_REGEX.test(proof.proofDigest)) {
        throw bridgeError(
          'INVALID_SELLER_VERIFICATION_PROOF',
          400,
          'proof.proofDigest must be a 16-128 character hex digest'
        );
      }

      if (proof.proofType === 'MANUAL_LOGIN_REPORTED_UNVERIFIED') {
        if (isStickyBlocked) {
          newStatus = existing!.status;
        } else {
          newStatus = 'MANUAL_LOGIN_REPORTED_UNVERIFIED';
          maskedAccountIdentity = proofMasked;
          lastError = null;
          reauthRequestedAt = null;
        }
      } else {
        // P0 Fail-Closed Guard: self-attested collector payloads cannot grant CONNECTED_VERIFIED
        // without independent server-side TikTok vendor attestation.
        if (proof.vendorAttestedByServer !== true) {
          throw bridgeError(
            'VENDOR_ATTESTATION_REQUIRED',
            403,
            'Self-attested SELLER_CENTER_SESSION_VERIFIED proof from HMAC collector cannot promote session to CONNECTED_VERIFIED without independent server-side TikTok vendor attestation. Use proofType=MANUAL_LOGIN_REPORTED_UNVERIFIED instead.'
          );
        }
        if (isStickyBlocked && finalOpts.allowStickyBlockRecovery !== true) {
          newStatus = existing!.status;
        } else {
          newStatus = 'CONNECTED_VERIFIED';
          maskedAccountIdentity = proofMasked;
          lastError = null;
          reauthRequestedAt = null;
        }
      }
    } else if (isStickyBlocked) {
      newStatus = existing!.status;
    } else if (existing?.status === 'CONNECTED_VERIFIED' || existing?.status === 'MANUAL_LOGIN_REPORTED_UNVERIFIED') {
      newStatus = existing.status;
      if (finalOpts.maskedAccountIdentity !== undefined) {
        maskedAccountIdentity = finalOpts.maskedAccountIdentity.trim() || maskedAccountIdentity;
      }
    } else {
      newStatus = 'COLLECTOR_HEARTBEAT_ONLY';
      if (finalOpts.maskedAccountIdentity !== undefined) {
        maskedAccountIdentity = finalOpts.maskedAccountIdentity.trim() || maskedAccountIdentity;
      }
    }

    await upsertRow(db, {
      shop_id: cleanShopId,
      status: newStatus,
      source_mode: finalOpts.sourceMode ?? existing?.source_mode ?? 'SELLER_CENTER_CHROME_OR_CSV_BRIDGE',
      masked_account_identity: maskedAccountIdentity,
      profile_key: deriveProfileKey(cleanShopId),
      host_label: hostLabel,
      last_heartbeat_at: now,
      last_success_at: lastSuccessAt,
      last_sync_orders_count: existing?.last_sync_orders_count ?? 0,
      last_error: lastError,
      reauth_requested_at: reauthRequestedAt,
      updated_at: now,
    });

    return { status: newStatus, lastHeartbeatAt: now };
  }

  // ---- ingestSnapshot ----
  async ingestSnapshot(
    db: D1Database,
    bucket: R2Bucket,
    shopId: string,
    orders: ReadonlyArray<IngestSnapshotOrder>,
    webhookService: { ingestOrderWebhook(bucket: R2Bucket, db: D1Database, raw: string, parsed: any, opts?: any): Promise<any> },
    now?: number,
    opts?: IngestSnapshotOptions
  ): Promise<IngestSnapshotResult> {
    const cleanShopId = validateAndNormalizeShopId(shopId);
    await assertTikTokShop(db, cleanShopId);
    const existing = await getRow(db, cleanShopId);
    if (
      existing &&
      (existing.status === 'REAUTH_REQUIRED' ||
        existing.status === 'SESSION_EXPIRED' ||
        existing.status === 'DISCONNECTED')
    ) {
      throw bridgeError(
        'SESSION_REAUTH_REQUIRED',
        409,
        `Bridge session for shop '${cleanShopId}' is '${existing.status}' and requires reconnection before ingesting snapshots.`
      );
    }

    const actualBucket = typeof (bucket as any)?.put === 'function' ? bucket : ((bucket as any)?.bucket ?? bucket);
    const ts = now ?? Date.now();
    const batch = orders.slice(0, BRIDGE_BATCH_CAP);
    let ingested = 0;
    let duplicate = 0;
    let skipped = 0;
    let rejected = 0;
    const errors: Array<{ orderSn: string; reason: string }> = [];

    for (const order of batch) {
      try {
        const orderSn = String((order as any).orderSn || (order as any).orderId || (order as any).order_sn || (order as any).main_order_id || '').trim();
        const declaredOrderShop =
          (order as any)?.shopId ??
          (order as any)?.shop_id ??
          (order as any)?.sellerId ??
          (order as any)?.seller_id;
        if (
          declaredOrderShop !== undefined &&
          declaredOrderShop !== null &&
          String(declaredOrderShop).trim() !== cleanShopId
        ) {
          rejected++;
          errors.push({ orderSn: orderSn || 'UNKNOWN', reason: 'ORDER_SHOP_ID_MISMATCH' });
          continue;
        }

        const statusRes = resolveAndValidateIngestOrderStatus(order);
        if (!statusRes.ok) {
          rejected++;
          errors.push({ orderSn: orderSn || 'UNKNOWN', reason: statusRes.reason });
          continue;
        }

        const status = statusRes.status;
        const providerCreatedAt =
          (order as any).providerCreatedAt ??
          (order as any).createTime ??
          (order as any).create_time;
        const providerEventTimestamp =
          (order as any).providerEventTimestamp ??
          (order as any).updateTime ??
          (order as any).update_time ??
          (order as any).createTime ??
          (order as any).create_time;
        const rawShipByDate =
          (order as any).shipByDate ??
          (order as any).shipByTimeRaw ??
          (order as any).ship_by_date ??
          (order as any).rtsSlaTime ??
          (order as any).rts_sla_time;
        const cleanTracking =
          sanitizeTrackingNumber((order as any).trackingNumber, orderSn) ??
          sanitizeTrackingNumber((order as any).tracking_number, orderSn);
        const cleanPackageNumber =
          sanitizePackageNumber((order as any).packageNumber) ??
          sanitizePackageNumber((order as any).package_number) ??
          sanitizePackageNumber((order as any).packageId) ??
          sanitizePackageNumber((order as any).package_id) ??
          sanitizePackageNumber((order as any).fulfill_unit_id_mapper?.[0]?.package_id);
        const rawPayMethod = firstNonBlankValue(
          (order as any).paymentMethodRaw,
          (order as any).payment_method_raw,
          (order as any).paymentMethod,
          (order as any).payment_method,
          (order as any).pay_method,
          (order as any).trade_order_module?.pay_method,
        );
        const rawPayTime = firstNonBlankValue(
          (order as any).paymentTimeRaw,
          (order as any).payment_time,
          (order as any).payTime,
          (order as any).pay_time,
          (order as any).trade_order_module?.payment_time,
        );
        const normalizedPayment =
          (order as any).paymentMethod && (order as any).paymentStatus
            ? {
                paymentMethod: String((order as any).paymentMethod),
                paymentMethodRaw: (order as any).paymentMethodRaw
                  ? String((order as any).paymentMethodRaw)
                  : undefined,
                paymentStatus: (order as any).paymentStatus as CanonicalPaymentStatus,
              }
            : normalizeOrderPaymentMetadata({
                paymentMethodRaw: rawPayMethod,
                payTimeRaw: rawPayTime,
                orderStatus: status,
              });
        const sanitizedCarrier =
          sanitizeSellerCarrierName((order as any).shippingCarrier) ??
          sanitizeSellerCarrierName((order as any).shipping_carrier);
        const rawItemsList = Array.isArray((order as any).items)
          ? (order as any).items
          : Array.isArray((order as any).itemList)
          ? (order as any).itemList
          : [];
        const sanitizeTikTokProviderId = (val: unknown): string | null => {
          if (typeof val === 'number' && Number.isSafeInteger(val) && val >= 0) {
            return String(val);
          }
          if (typeof val === 'string') {
            const trimmed = val.trim();
            if (trimmed.length > 0 && trimmed.length <= 256 && !/[\u0000-\u001f\u007f]/.test(trimmed)) {
              return trimmed;
            }
          }
          return null;
        };
        const normalizedItems = rawItemsList.map((it: any) => {
          const thumbList = Array.isArray(it?.product_image?.thumb_url_list) ? it.product_image.thumb_url_list : [];
          const fullList = Array.isArray(it?.product_image?.url_list) ? it.product_image.url_list : [];
          const cleanImageUrl =
            sanitizeSellerHttpsImageUrl(it?.imageUrl) ??
            sanitizeSellerHttpsImageUrl(it?.image_url) ??
            thumbList.map((u: unknown) => sanitizeSellerHttpsImageUrl(u)).find(Boolean) ??
            fullList.map((u: unknown) => sanitizeSellerHttpsImageUrl(u)).find(Boolean) ??
            null;
          // Exact marketplace item/variant identity only — NEVER infer from seller SKU.
          const marketplaceItemId = sanitizeTikTokProviderId(
            it?.marketplaceItemId ?? it?.externalItemId ?? it?.productId ?? it?.product_id
          );
          const marketplaceVariantId = sanitizeTikTokProviderId(
            it?.marketplaceVariantId ?? it?.externalVariantId ?? it?.skuId ?? it?.sku_id
          );
          return {
            sku:
              String(it.sku || it.sellerSku || it.seller_sku_name || it.skuId || it.sku_id || '').trim() ||
              'TIKTOK_SKU',
            itemName: it.itemName || it.productName || it.product_name || 'TikTok Shop Item',
            quantity: it.quantity || 1,
            price: it.price || it.salePrice || 0,
            ...(cleanImageUrl ? { imageUrl: cleanImageUrl } : {}),
            ...(marketplaceItemId ? { marketplaceItemId } : {}),
            ...(marketplaceVariantId ? { marketplaceVariantId } : {}),
          };
        });
        const parsed = {
          orderSn,
          channel: 'tiktok',
          shopId: cleanShopId,
          status,
          totalAmount: (order as any).totalAmount ?? (order as any).total_amount,
          currency: (order as any).currency || 'VND',
          buyerName: (order as any).buyerName || (order as any).recipientAddress?.name,
          buyerPhone: (order as any).buyerPhone || (order as any).recipientAddress?.phone,
          ...(cleanTracking ? { trackingNumber: cleanTracking } : {}),
          ...(cleanPackageNumber ? { packageNumber: cleanPackageNumber } : {}),
          ...(sanitizedCarrier ? { shippingCarrier: sanitizedCarrier } : {}),
          ...(normalizedPayment.paymentMethod ? { paymentMethod: normalizedPayment.paymentMethod } : {}),
          ...(normalizedPayment.paymentMethodRaw ? { paymentMethodRaw: normalizedPayment.paymentMethodRaw } : {}),
          ...(normalizedPayment.paymentStatus ? { paymentStatus: normalizedPayment.paymentStatus } : {}),
          ...(rawShipByDate !== undefined && rawShipByDate !== null ? { shipByDate: rawShipByDate } : {}),
          ...(providerCreatedAt !== undefined && providerCreatedAt !== null ? { providerCreatedAt } : {}),
          providerEventTimestamp,
          items: normalizedItems,
        };
        const rawStr = JSON.stringify(parsed);
        const result = await webhookService.ingestOrderWebhook(actualBucket, db, rawStr, parsed, {
          skipIfUnchanged: true,
          ingestSource: 'tiktok_seller_bridge',
        });

        const actionStr = String(result?.action || '');
        if (result.skippedUnchanged || actionStr === 'ACK_DUPLICATE') {
          duplicate++;
        } else if (
          result.skippedStale ||
          result.conflictFlagged ||
          actionStr === 'ACK_CONFLICT_SKIPPED' ||
          actionStr === 'ACK_MISSING_TS_SKIPPED' ||
          actionStr.startsWith('ACK_SKIPPED')
        ) {
          skipped++;
        } else if (result.success) {
          ingested++;
        } else {
          rejected++;
          errors.push({ orderSn, reason: result.action ?? 'UNKNOWN' });
        }
      } catch (err) {
        rejected++;
        const failedSn = (order as any).orderSn || (order as any).orderId || (order as any).order_sn || 'UNKNOWN';
        errors.push({ orderSn: failedSn, reason: (err as Error).message });
      }
    }

    const allowSessionVerification = opts?.allowSessionVerification !== false;
    const hasSyncedOrders = ingested > 0 || duplicate > 0;
    const keepVerifiedStatus =
      allowSessionVerification && existing !== null && existing.status === 'CONNECTED_VERIFIED';

    if (hasSyncedOrders) {
      if (existing) {
        await updateRow(db, cleanShopId, {
          ...(keepVerifiedStatus ? { status: 'CONNECTED_VERIFIED' as BridgeStatus } : {}),
          last_success_at: ts,
          last_sync_orders_count: batch.length,
          last_error: rejected > 0 ? `${rejected} order(s) rejected` : null,
        });
      } else {
        await upsertRow(db, {
          shop_id: cleanShopId,
          status: 'NOT_CONNECTED',
          profile_key: deriveProfileKey(cleanShopId),
          last_success_at: ts,
          last_sync_orders_count: batch.length,
          last_error: rejected > 0 ? `${rejected} order(s) rejected` : null,
          updated_at: ts,
        });
      }
    } else if (rejected > 0 && existing) {
      await updateRow(db, cleanShopId, { last_error: `${rejected} order(s) rejected` });
    }

    return {
      success: true,
      ingested,
      ingestedCount: ingested,
      duplicate,
      duplicateCount: duplicate,
      skipped,
      skippedCount: skipped,
      rejected,
      rejectedCount: rejected,
      errors,
      lastSuccessAt: hasSyncedOrders ? ts : (existing?.last_success_at ?? null),
      orderCount: batch.length,
    };
  }

  // ---- verifyBridgeSignature (pure, exported) ----
  verifyBridgeSignature(params: VerifySignatureParams): VerifySignatureResult {
    return verifyBridgeSignature(params);
  }
}

// ---------------------------------------------------------------------------
// Pure exported verifyBridgeSignature
// ---------------------------------------------------------------------------

/**
 * Verify HMAC-SHA256 bridge signature.
 * Signature string: `${timestamp}.${nonce}.${rawBody}`
 * timestamp = epoch SECONDS (as string), nonce = arbitrary string, rawBody = raw request body.
 */
export function verifyBridgeSignature(params: VerifySignatureParams): VerifySignatureResult {
  const { secret, timestamp, nonce, signature, rawBody, now } = params;

  if (!secret || secret.length < MIN_SECRET_LENGTH) {
    return { valid: false, errorCode: 'BRIDGE_SECRET_NOT_CONFIGURED', errorMessage: 'Bridge secret is missing or shorter than 32 characters' };
  }

  const tsNum = parseInt(timestamp, 10);
  if (!Number.isFinite(tsNum) || tsNum <= 0) {
    return { valid: false, errorCode: 'BRIDGE_BAD_TIMESTAMP', errorMessage: 'X-OmiHub-Bridge-Timestamp is not a valid epoch seconds integer' };
  }

  const nowS = Math.floor((now ?? Date.now()) / 1000);
  const diff = nowS - tsNum;
  if (Math.abs(diff) > MAX_SIGNATURE_WINDOW_S) {
    return { valid: false, errorCode: 'BRIDGE_TIMESTAMP_OUT_OF_WINDOW', errorMessage: `Timestamp is ${diff}s from server time (allowed: ±${MAX_SIGNATURE_WINDOW_S}s)` };
  }

  if (!nonce) {
    return { valid: false, errorCode: 'BRIDGE_MISSING_NONCE', errorMessage: 'X-OmiHub-Bridge-Nonce is required' };
  }

  // Build canonical message and compute HMAC
  const message = buildBridgeSignatureMessage(timestamp, nonce, rawBody);
  const expected = createHmac('sha256', secret).update(message, 'utf8').digest('hex');

  if (!signature) {
    return { valid: false, errorCode: 'BRIDGE_MISSING_SIGNATURE', errorMessage: 'X-OmiHub-Bridge-Signature is required' };
  }

  // Timing-safe compare
  let sigOk = false;
  try {
    const sigBuf = Buffer.from(signature, 'hex');
    const expBuf = Buffer.from(expected, 'hex');
    sigOk = sigBuf.length === expBuf.length && timingSafeEqual(sigBuf, expBuf);
  } catch {
    sigOk = false;
  }

  if (!sigOk) {
    return { valid: false, errorCode: 'BRIDGE_SIGNATURE_INVALID', errorMessage: 'HMAC-SHA256 signature does not match' };
  }

  return { valid: true };
}
