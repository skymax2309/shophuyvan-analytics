/**
 * TikTok Chrome Seller Center Bridge Service (R35 Phase C)
 *
 * Manages isolated Chrome-profile session metadata for TikTok Seller Center.
 * Zero credential storage - no cookies, tokens, passwords, localStorage.
 * All session state: 10 canonical statuses with read-time staleness computation.
 *
 * HMAC-SHA256 signature string (canonical):
 *   `${timestamp}.${nonce}.${rawBody}`
 * Where timestamp is epoch SECONDS (string), nonce is arbitrary string, rawBody is the raw request body.
 */

import type { D1Database } from '@cloudflare/workers-types';
import { createHmac, timingSafeEqual } from 'node:crypto';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type BridgeStatus =
  | 'NOT_CONNECTED'
  | 'WAITING_USER_LOGIN'
  | 'CONNECTED_VERIFIED'
  | 'SESSION_EXPIRED'
  | 'REAUTH_REQUIRED'
  | 'SYNCING_READ_ONLY'
  | 'SYNC_STALE'
  | 'SYNC_ERROR'
  | 'PAUSED_PC_OFFLINE'
  | 'DISCONNECTED';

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

export interface BridgeStatusResult {
  readonly shopId: string;
  readonly storedStatus: BridgeStatus;
  readonly effectiveStatus: BridgeStatus;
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

export interface ConnectResult {
  readonly status: BridgeStatus;
  readonly profileKey: string;
  readonly profileDir: string;
  readonly manualLoginUrl: string;
  readonly chromeArgs: ReadonlyArray<string>;
  readonly notes: string;
}

export interface VerifySessionResult {
  readonly status: BridgeStatus;
  readonly reason?: string;
}

export interface SyncReadOnlyResult {
  readonly requested: true;
  readonly status: BridgeStatus;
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
  readonly shippingCarrier?: string;
  readonly providerEventTimestamp?: unknown;
  readonly items?: ReadonlyArray<{
    readonly sku: string;
    readonly itemName: string;
    readonly quantity: number;
    readonly price: number;
    readonly imageUrl?: string;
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
  readonly lastSuccessAt: number;
  readonly orderCount: number;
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

/** Sanitize shopId for profile key derivation. */
export function sanitizeShopId(shopId: string): string {
  return shopId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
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

const FORBIDDEN_KEY_PATTERN = /cookie|password|passwd|session_token|refresh_token|access_token|secret|localStorage|cdp_url/i;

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

// ---------------------------------------------------------------------------
// Staleness computation (computed on READ, never stored)
// ---------------------------------------------------------------------------

function computeEffectiveStatus(row: BridgeSessionRow, now: number): { effectiveStatus: BridgeStatus; stalenessReason?: string } {
  const { status, last_heartbeat_at, last_success_at } = row;

  if (status === 'CONNECTED_VERIFIED' || status === 'SYNCING_READ_ONLY') {
    if (last_heartbeat_at !== null && now - last_heartbeat_at > HEARTBEAT_STALE_MS) {
      return { effectiveStatus: 'PAUSED_PC_OFFLINE', stalenessReason: `No heartbeat for ${Math.floor((now - last_heartbeat_at) / 1000)}s (threshold ${HEARTBEAT_STALE_MS / 1000}s)` };
    }
    if (last_success_at !== null && now - last_success_at > SUCCESS_STALE_MS) {
      return { effectiveStatus: 'SYNC_STALE', stalenessReason: `No successful sync for ${Math.floor((now - last_success_at) / 1000)}s (threshold ${SUCCESS_STALE_MS / 1000}s)` };
    }
  }

  return { effectiveStatus: status };
}

function rowToStatusResult(row: BridgeSessionRow, now: number): BridgeStatusResult {
  const { effectiveStatus, stalenessReason } = computeEffectiveStatus(row, now);
  return {
    shopId: row.shop_id,
    storedStatus: row.status,
    effectiveStatus,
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
  // Reject if looks unmasked: contains '@' but no '*'
  if (value.includes('@') && !value.includes('*')) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Shop channel guard
// ---------------------------------------------------------------------------

async function assertTikTokShop(db: D1Database, shopId: string): Promise<void> {
  const row = await (db.prepare('SELECT channel FROM shops WHERE shop_id = ? LIMIT 1').bind(shopId) as any).first<{ channel: string }>();
  if (!row) throw Object.assign(new Error(`SHOP_NOT_FOUND: shop '${shopId}' does not exist`), { httpStatus: 404 });
  if (row.channel !== 'tiktok') throw Object.assign(new Error(`WRONG_CHANNEL_SHOP: shop '${shopId}' is channel '${row.channel}', not 'tiktok'`), { httpStatus: 403 });
}

// ---------------------------------------------------------------------------
// Class TikTokBridgeService
// ---------------------------------------------------------------------------

export class TikTokBridgeService {
  // ---- getStatus ----
  async getStatus(db: D1Database, shopId: string, now?: number): Promise<BridgeStatusResult | null> {
    await assertTikTokShop(db, shopId);
    const row = await getRow(db, shopId);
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
  async connect(db: D1Database, shopId: string, _operatorId: string): Promise<ConnectResult> {
    await assertTikTokShop(db, shopId);
    const profileKey = deriveProfileKey(shopId);
    const profileDir = `E:\\ShopHuyVan\\runtime\\browser-profiles\\tiktok\\${sanitizeShopId(shopId)}`;
    const chromeArgs = [
      `--user-data-dir=${profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-sync',
      'https://seller-vn.tiktok.com',
    ];

    const existing = await getRow(db, shopId);
    await upsertRow(db, {
      shop_id: shopId,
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
      updated_at: Date.now(),
    });

    return {
      status: 'WAITING_USER_LOGIN',
      profileKey,
      profileDir,
      manualLoginUrl: 'https://seller-vn.tiktok.com',
      chromeArgs,
      notes: 'User must log in MANUALLY in the isolated Chrome profile. The system never collects credentials.',
    };
  }

  // ---- verifySession ----
  async verifySession(db: D1Database, shopId: string): Promise<VerifySessionResult> {
    const row = await getRow(db, shopId);
    if (!row) return { status: 'NOT_CONNECTED', reason: 'NO_SESSION_ROW' };

    const now = Date.now();
    // A "fresh" heartbeat = last_heartbeat_at within the stale window
    const hasRecentHeartbeat = row.last_heartbeat_at !== null && now - row.last_heartbeat_at <= HEARTBEAT_STALE_MS;

    if (!hasRecentHeartbeat) {
      // Cannot verify without fresh collector heartbeat
      return { status: row.status, reason: 'NO_COLLECTOR_HEARTBEAT' };
    }

    if (row.status === 'WAITING_USER_LOGIN') {
      await updateRow(db, shopId, { status: 'CONNECTED_VERIFIED' });
      return { status: 'CONNECTED_VERIFIED' };
    }

    return { status: row.status };
  }

  // ---- requestReauth ----
  async requestReauth(db: D1Database, shopId: string, opts: { requestedFrom?: string }): Promise<BridgeStatusResult> {
    const row = await getRow(db, shopId);
    if (!row) throw Object.assign(new Error(`SESSION_NOT_FOUND: no bridge session for shop '${shopId}'`), { httpStatus: 404 });

    const now = Date.now();
    await updateRow(db, shopId, { status: 'REAUTH_REQUIRED', reauth_requested_at: now, last_error: opts.requestedFrom ? `Reauth requested from: ${opts.requestedFrom}` : null });
    const updated = await getRow(db, shopId);
    return rowToStatusResult(updated!, now);
  }

  // ---- syncReadOnly ----
  async syncReadOnly(db: D1Database, shopId: string): Promise<SyncReadOnlyResult> {
    const row = await getRow(db, shopId);
    const status: BridgeStatus = row ? (computeEffectiveStatus(row, Date.now()).effectiveStatus) : 'NOT_CONNECTED';
    return {
      requested: true,
      status,
      note: 'Read-only bridge: the collector pushes order snapshots via POST /heartbeat + /ingest-snapshot. This endpoint cannot pull orders itself.',
    };
  }

  // ---- disconnectSession ----
  async disconnectSession(db: D1Database, shopId: string, confirmed: boolean): Promise<BridgeStatusResult> {
    if (!confirmed) throw Object.assign(new Error('DISCONNECT_NOT_CONFIRMED: body must include { confirmed: true }'), { httpStatus: 400 });
    const row = await getRow(db, shopId);
    if (!row) throw Object.assign(new Error(`SESSION_NOT_FOUND: no bridge session for shop '${shopId}'`), { httpStatus: 404 });

    const now = Date.now();
    // Must NOT delete or modify orders/inventory/stock
    await updateRow(db, shopId, { status: 'DISCONNECTED', last_error: null, reauth_requested_at: null });
    const updated = await getRow(db, shopId);
    return rowToStatusResult(updated!, now);
  }

  // ---- recordHeartbeat ----
  async recordHeartbeat(
    db: D1Database,
    shopIdOrOpts: string | { shopId: string; maskedAccountIdentity?: string; hostLabel?: string; now?: number },
    opts?: { maskedAccountIdentity?: string; hostLabel?: string; now?: number }
  ): Promise<HeartbeatResult> {
    const shopId = typeof shopIdOrOpts === 'string' ? shopIdOrOpts : shopIdOrOpts.shopId;
    const finalOpts = typeof shopIdOrOpts === 'object' ? shopIdOrOpts : (opts ?? {});
    await assertTikTokShop(db, shopId);
    const now = finalOpts.now ?? Date.now();

    if (finalOpts.maskedAccountIdentity !== undefined) {
      if (!isMaskedIdentitySafe(finalOpts.maskedAccountIdentity)) {
        throw Object.assign(new Error('UNMASKED_IDENTITY: masked_account_identity looks unmasked (contains @ without *)'), { httpStatus: 400 });
      }
    }

    const existing = await getRow(db, shopId);
    const newStatus: BridgeStatus = existing?.status === 'REAUTH_REQUIRED' ? 'REAUTH_REQUIRED' : 'CONNECTED_VERIFIED';

    await upsertRow(db, {
      shop_id: shopId,
      status: newStatus,
      source_mode: existing?.source_mode ?? 'SELLER_CENTER_CHROME_OR_CSV_BRIDGE',
      masked_account_identity: finalOpts.maskedAccountIdentity ?? existing?.masked_account_identity ?? null,
      profile_key: existing?.profile_key ?? deriveProfileKey(shopId),
      host_label: finalOpts.hostLabel ?? existing?.host_label ?? null,
      last_heartbeat_at: now,
      last_success_at: existing?.last_success_at ?? now,
      last_sync_orders_count: existing?.last_sync_orders_count ?? 0,
      last_error: existing?.last_error ?? null,
      reauth_requested_at: existing?.reauth_requested_at ?? null,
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
    now?: number
  ): Promise<IngestSnapshotResult> {
    await assertTikTokShop(db, shopId);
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
        const orderSn = (order as any).orderSn || (order as any).orderId || (order as any).order_sn || '';
        let status = (order as any).status || (order as any).orderStatus || 'READY_TO_SHIP';
        if (status === 'AWAITING_SHIPMENT') status = 'READY_TO_SHIP';
        const parsed = {
          orderSn,
          channel: 'tiktok',
          shopId,
          status,
          totalAmount: (order as any).totalAmount ?? (order as any).total_amount,
          currency: (order as any).currency || 'VND',
          buyerName: (order as any).buyerName || (order as any).recipientAddress?.name,
          buyerPhone: (order as any).buyerPhone || (order as any).recipientAddress?.phone,
          trackingNumber: (order as any).trackingNumber,
          shippingCarrier: (order as any).shippingCarrier,
          providerEventTimestamp: (order as any).providerEventTimestamp || (order as any).createTime,
          items: (order as any).items || ((order as any).itemList || []).map((it: any) => ({
            sku: it.sku || it.skuId || it.sku_id,
            itemName: it.itemName || it.productName || it.product_name,
            quantity: it.quantity || 1,
            price: it.price || it.salePrice || 0,
          })),
        };
        const rawStr = JSON.stringify(parsed);
        const result = await webhookService.ingestOrderWebhook(actualBucket, db, rawStr, parsed, { skipIfUnchanged: true });

        if (result.skippedUnchanged || result.action === 'ACK_DUPLICATE') {
          duplicate++;
        } else if (result.skippedStale) {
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

    // Update session on success
    if (ingested > 0 || duplicate > 0) {
      await updateRow(db, shopId, {
        status: 'CONNECTED_VERIFIED',
        last_success_at: ts,
        last_sync_orders_count: batch.length,
        last_error: rejected > 0 ? `${rejected} order(s) rejected` : null,
      });
    } else if (rejected > 0) {
      await updateRow(db, shopId, { last_error: `${rejected} order(s) rejected` });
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
      lastSuccessAt: ts,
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
