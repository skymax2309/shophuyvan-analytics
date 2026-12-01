/**
 * Packing Proof Video Service (Rule 24, Rule 28)
 *
 * Genuine evidence pipeline:
 *   scanned code -> resolve real D1 order (tenant scoped) -> validate container bytes
 *   -> R2 put -> atomic D1 link (`orders.pack_proof_video_key`) + audit row
 *   -> read-back (D1 key + R2 size) before reporting success.
 *
 * It never edits `orders.status` / `orders.warehouse_status` (Order/Status Core owns them).
 */

import {
  PACKING_LOOKUP_MAX_LIMIT,
  PACKING_VIDEO_MAX_BYTES,
  PACKING_VIDEO_MIN_BYTES,
} from './packing-recorder.contract.ts';
import type {
  IPackingRecorderService,
  PackingErrorCode,
  PackingOrderItem,
  PackingShopOption,
  PackingOrderRef,
  PackingVideoContentType,
  PackingVideoType,
  PackingVideoLookupItem,
  PackingVideoLookupQuery,
  PackingVideoLookupResult,
  PackingVideoPlayback,
  PackingVideoUploadRequest,
  PackingVideoUploadResult,
} from './packing-recorder.contract.ts';

export class PackingError extends Error {
  readonly code: PackingErrorCode;
  readonly httpStatus: 400 | 404 | 409 | 413 | 500;
  readonly details?: Record<string, unknown>;

  constructor(
    code: PackingErrorCode,
    httpStatus: 400 | 404 | 409 | 413 | 500,
    message: string,
    details?: Record<string, unknown>
  ) {
    super(`${code}: ${message}`);
    this.name = 'PackingError';
    this.code = code;
    this.httpStatus = httpStatus;
    this.details = details;
  }
}

const MAX_SCOPE_SHOPS = 200;
const KEY_PREFIX = 'videos/';
const KEY_TIMESTAMP_PATTERN = /_(\d{13})\.(?:webm|mp4)$/;
const VALID_VIDEO_TYPES = new Set<PackingVideoType>(['packing', 'unboxing', 'other']);

interface OrderRow {
  readonly id: string;
  readonly order_sn: string;
  readonly shop_id: string;
  readonly channel: string;
  readonly status?: string;
  readonly warehouse_status?: string;
  readonly buyer_name?: string | null;
  readonly shipping_carrier?: string | null;
  readonly tracking_number: string | null;
  readonly pack_proof_video_key: string | null;
  readonly shop_name?: string | null;
}

export function sanitizePackingVideoType(raw?: string | null): PackingVideoType {
  const clean = String(raw ?? '').trim().toLowerCase() as PackingVideoType;
  return VALID_VIDEO_TYPES.has(clean) ? clean : 'packing';
}

/** Normalizes scanned QR URLs or raw barcode text to a single tracking/order token. */
export function normalizePackingCode(raw: string): string {
  const cleaned = String(raw ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  if (!cleaned) return '';
  const firstLine = cleaned.split(/\r?\n/).map((part) => part.trim()).find(Boolean) ?? '';
  if (!firstLine) return '';
  if (/^https?:\/\//i.test(firstLine)) {
    try {
      const parsed = new URL(firstLine);
      for (const param of ['tracking_number', 'order_sn', 'order_id', 'waybill', 'code']) {
        const val = parsed.searchParams.get(param);
        if (val && val.trim()) return val.trim();
      }
      const segments = parsed.pathname.split('/').filter(Boolean);
      if (segments.length > 0) return segments[segments.length - 1].trim();
    } catch {
      // Fall back to trimmed token if malformed URL.
    }
  }
  return firstLine;
}

function sanitizeSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 96);
}

function toOrderRef(row: OrderRow): PackingOrderRef {
  return {
    orderId: row.id,
    orderSn: row.order_sn,
    shopId: row.shop_id,
    channel: row.channel,
    status: row.status ?? 'UNKNOWN',
    warehouseStatus: row.warehouse_status ?? 'UNKNOWN',
    buyerName: row.buyer_name ?? null,
    shippingCarrier: row.shipping_carrier ?? null,
    trackingNumber: row.tracking_number ?? null,
    packProofVideoKey: row.pack_proof_video_key ?? null,
  };
}

function escapeLike(term: string): string {
  return term.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function scopePlaceholders(scope: ReadonlyArray<string>): string {
  return scope.map(() => '?').join(', ');
}

/** Hex SHA-256 used for transit-integrity checks and idempotent upload replays. */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Detects the real container from magic bytes; never trusts the client MIME header. */
export function detectVideoContainer(bytes: Uint8Array): PackingVideoContentType | null {
  if (bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    return 'video/webm';
  }
  if (bytes.length >= 12 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
    return 'video/mp4';
  }
  return null;
}

export class PackingProofService implements IPackingRecorderService {
  /** Key pattern: videos/{shopId}/{YYYY-MM-DD}/{orderSn}_{tracking}_{epochMs}.{webm|mp4} */
  buildVideoKey(
    shopId: string,
    orderSn: string,
    trackingNumber: string,
    timestampEpochMs: number = Date.now(),
    extension: 'webm' | 'mp4' = 'webm'
  ): string {
    const dateIso = new Date(timestampEpochMs).toISOString().split('T')[0];
    return `${KEY_PREFIX}${sanitizeSegment(shopId)}/${dateIso}/${sanitizeSegment(orderSn)}_${sanitizeSegment(trackingNumber)}_${timestampEpochMs}.${extension}`;
  }

  /** Resolves a scanned tracking number / order_sn to exactly one real D1 order within the caller's scope. */
  async resolveOrder(
    db: D1Database,
    code: string,
    shopId?: string,
    scopeShopIds: ReadonlyArray<string> | null = null
  ): Promise<PackingOrderRef> {
    const cleanCode = normalizePackingCode(code);
    if (!cleanCode) {
      throw new PackingError('PACK_CODE_REQUIRED', 400, 'Scanned code (tracking number or order_sn) is required.');
    }
    if (scopeShopIds && scopeShopIds.length === 0) {
      throw new PackingError('PACK_ORDER_NOT_FOUND', 404, 'No order matches the scanned code.');
    }
    if (scopeShopIds && scopeShopIds.length > MAX_SCOPE_SHOPS) {
      throw new PackingError('PACK_ORDER_NOT_FOUND', 404, 'Shop scope too large to evaluate.');
    }

    const scopeClauses: string[] = [];
    const scopeBinds: unknown[] = [];
    if (shopId && shopId.trim()) {
      scopeClauses.push('shop_id = ?');
      scopeBinds.push(shopId.trim());
    }
    if (scopeShopIds) {
      scopeClauses.push(`shop_id IN (${scopePlaceholders(scopeShopIds)})`);
      scopeBinds.push(...scopeShopIds);
    }
    const extraWhere = scopeClauses.length ? ` AND ${scopeClauses.join(' AND ')}` : '';
    const sql = `SELECT id, order_sn, shop_id, channel, status, warehouse_status, buyer_name, shipping_carrier, tracking_number, pack_proof_video_key
                 FROM orders WHERE (tracking_number = ? OR order_sn = ?)${extraWhere} LIMIT 10;`;

    let rows = (await db.prepare(sql).bind(cleanCode, cleanCode, ...scopeBinds).all<OrderRow>()).results ?? [];
    const upperCode = cleanCode.toUpperCase();
    if (rows.length === 0 && upperCode !== cleanCode) {
      rows = (await db.prepare(sql).bind(upperCode, upperCode, ...scopeBinds).all<OrderRow>()).results ?? [];
    }

    if (rows.length === 0) {
      throw new PackingError('PACK_ORDER_NOT_FOUND', 404, 'No order matches the scanned code.');
    }
    if (rows.length > 1) {
      const seen = new Set<string>();
      const candidateShops: PackingShopOption[] = [];
      for (const r of rows) {
        const key = `${r.shop_id}::${r.channel}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const shopName = (await this.getShopName(db, r.shop_id, r.channel)) ?? r.shop_id;
        candidateShops.push({ shopId: r.shop_id, shopName, channel: r.channel });
      }
      throw new PackingError(
        'PACK_ORDER_AMBIGUOUS',
        409,
        'Scanned code matches more than one order; specify shop_id.',
        { candidateShops }
      );
    }
    return toOrderRef(rows[0]);
  }

  /** Shops the caller may record for (explicit selector in the recorder UI). */
  async listScopedShops(
    db: D1Database,
    scopeShopIds: ReadonlyArray<string> | null
  ): Promise<ReadonlyArray<PackingShopOption>> {
    if (scopeShopIds && (scopeShopIds.length === 0 || scopeShopIds.length > MAX_SCOPE_SHOPS)) return [];
    const where = scopeShopIds ? `WHERE shop_id IN (${scopePlaceholders(scopeShopIds)})` : '';
    const result = await db
      .prepare(`SELECT shop_id, shop_name, channel FROM shops ${where} ORDER BY shop_name LIMIT ${MAX_SCOPE_SHOPS};`)
      .bind(...(scopeShopIds ?? []))
      .all<{ shop_id: string; shop_name: string | null; channel: string }>();
    return (result.results ?? []).map((row) => ({
      shopId: row.shop_id,
      shopName: row.shop_name ?? row.shop_id,
      channel: row.channel,
    }));
  }

  async getShopName(db: D1Database, shopId: string, channel: string): Promise<string | null> {
    const row = await db
      .prepare('SELECT shop_name FROM shops WHERE shop_id = ? AND channel = ? LIMIT 1;')
      .bind(shopId, channel)
      .first<{ shop_name: string | null }>();
    return row?.shop_name ?? null;
  }

  /** Real line items of a resolved order, for the packer's check-before-packing list. */
  async getOrderItems(db: D1Database, orderId: string): Promise<ReadonlyArray<PackingOrderItem>> {
    const result = await db
      .prepare(
        `SELECT sku, item_name, quantity, image_url FROM order_items WHERE order_id = ? ORDER BY created_at, id LIMIT 100;`
      )
      .bind(orderId)
      .all<{ sku: string; item_name: string; quantity: number; image_url: string | null }>();
    return (result.results ?? []).map((row) => ({
      sku: row.sku,
      itemName: row.item_name,
      quantity: Number(row.quantity),
      imageUrl: row.image_url ?? null,
    }));
  }

  async uploadPackingVideo(
    bucket: R2Bucket,
    db: D1Database,
    params: PackingVideoUploadRequest,
    operatorId: string,
    scopeShopIds: ReadonlyArray<string> | null = null
  ): Promise<PackingVideoUploadResult> {
    const bytes = params.videoBytes;
    if (!bytes || bytes.length === 0) {
      throw new PackingError('PACK_VIDEO_EMPTY', 400, 'Video body is empty.');
    }
    if (bytes.length < PACKING_VIDEO_MIN_BYTES) {
      throw new PackingError('PACK_VIDEO_TOO_SMALL', 400, `Video is smaller than ${PACKING_VIDEO_MIN_BYTES} bytes.`);
    }
    if (bytes.length > PACKING_VIDEO_MAX_BYTES) {
      throw new PackingError('PACK_VIDEO_TOO_LARGE', 413, `Video exceeds ${PACKING_VIDEO_MAX_BYTES} bytes.`);
    }
    const contentType = detectVideoContainer(bytes);
    if (!contentType) {
      throw new PackingError('PACK_VIDEO_INVALID_FORMAT', 400, 'Body is not a WebM or MP4 video container.');
    }
    const sha256 = await sha256Hex(bytes);
    if (params.expectedSha256 && params.expectedSha256.trim().toLowerCase() !== sha256) {
      throw new PackingError('PACK_VIDEO_HASH_MISMATCH', 400, 'Uploaded bytes do not match the client SHA-256 (corrupted in transit).');
    }

    const order = await this.resolveOrder(db, params.code, params.shopId, scopeShopIds);
    const previousKey = order.packProofVideoKey;

    if (previousKey) {
      // Idempotent replay: a retry of an upload that already committed (lost response / timeout)
      // must succeed without writing again; any other existing video is protected.
      const existing = await this.headQuietly(bucket, previousKey);
      if (existing && existing.size === bytes.length && existing.customMetadata?.sha256 === sha256) {
        return {
          success: true,
          videoId: `replay_${order.orderId}`,
          orderSn: order.orderSn,
          trackingNumber: order.trackingNumber ?? '',
          shopId: order.shopId,
          r2ObjectKey: previousKey,
          contentType,
          fileSizeBytes: bytes.length,
          sha256,
          idempotentReplay: true,
          verified: true,
        };
      }
      if (!params.replaceExisting) {
        throw new PackingError('PACK_VIDEO_EXISTS', 409, `Order ${order.orderSn} already has a proof video.`);
      }
    }

    const now = Date.now();
    const videoType = sanitizePackingVideoType(params.videoType);
    const extension = contentType === 'video/mp4' ? 'mp4' : 'webm';
    const r2Key = this.buildVideoKey(order.shopId, order.orderSn, order.trackingNumber ?? order.orderSn, now, extension);
    const durationSeconds =
      typeof params.durationSeconds === 'number' && Number.isFinite(params.durationSeconds) && params.durationSeconds >= 0
        ? Math.round(params.durationSeconds)
        : null;

    try {
      await bucket.put(r2Key, bytes, {
        httpMetadata: { contentType, cacheControl: 'private, no-store' },
        customMetadata: {
          orderId: order.orderId,
          orderSn: order.orderSn,
          shopId: order.shopId,
          trackingNumber: order.trackingNumber ?? '',
          videoType,
          operatorId,
          uploadedAt: new Date(now).toISOString(),
          durationSeconds: durationSeconds === null ? '' : String(durationSeconds),
          sha256,
        },
      });
    } catch (err) {
      throw new PackingError('PACK_STORAGE_FAILED', 500, `R2 write failed: ${(err as Error)?.message ?? 'unknown'}`);
    }

    const videoId = `aud_vid_${order.orderId}_${now}`;
    const description = `Video [${videoType}] ${contentType} ${bytes.length} bytes at ${r2Key}${durationSeconds === null ? '' : ` (${durationSeconds}s)`}`;

    const linkStmt = db
      .prepare(
        `UPDATE orders SET pack_proof_video_key = ?, updated_at = ?
         WHERE id = ? AND COALESCE(pack_proof_video_key, '') = ?;`
      )
      .bind(r2Key, now, order.orderId, previousKey ?? '');
    const auditStmt = db
      .prepare(
        `INSERT INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
         SELECT ?, ?, 'PACKING_VIDEO_UPLOADED', 'ORDER', ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM orders WHERE id = ? AND pack_proof_video_key = ?);`
      )
      .bind(videoId, operatorId, order.orderSn, description, now, order.orderId, r2Key);

    let linked = false;
    try {
      const results = await db.batch([linkStmt, auditStmt]);
      const changes = Number((results?.[0] as { meta?: { changes?: number } } | undefined)?.meta?.changes ?? 0);
      if (changes !== 1) {
        // CAS lost to a concurrent writer: nothing of ours is referenced by D1.
        await this.deleteQuietly(bucket, r2Key);
        throw new PackingError(
          'PACK_VIDEO_EXISTS',
          409,
          `Order ${order.orderSn} changed concurrently; proof video was not linked.`
        );
      }
      linked = true;
    } catch (err) {
      if (err instanceof PackingError) throw err;
      // The batch outcome is AMBIGUOUS (it may have committed before the error surfaced).
      // Never delete the R2 object unless D1 provably does not reference it.
      const current = await this.readLinkedKey(db, order.orderId);
      if (current.ok && current.key === r2Key) {
        linked = true; // committed after all; continue to verification
      } else if (current.ok) {
        await this.deleteQuietly(bucket, r2Key);
        throw new PackingError('PACK_PERSIST_FAILED', 500, `D1 link failed: ${(err as Error)?.message ?? 'unknown'}`);
      } else {
        throw new PackingError(
          'PACK_PERSIST_FAILED',
          500,
          `D1 link outcome unknown (${(err as Error)?.message ?? 'unknown'}); retrying the same upload is idempotent.`
        );
      }
    }

    // Read-back: D1 must hold exactly this key and R2 must hold exactly these bytes.
    if (linked) {
      let mismatch: string | null = null;
      try {
        const persisted = await this.readLinkedKey(db, order.orderId);
        const head = await bucket.head(r2Key);
        if (!persisted.ok) mismatch = 'D1 read-back failed';
        else if (persisted.key !== r2Key) mismatch = `d1=${persisted.key ?? 'null'}`;
        else if (!head) mismatch = 'r2=missing';
        else if (head.size !== bytes.length) mismatch = `r2Size=${head.size}`;
      } catch (err) {
        mismatch = `read-back error: ${(err as Error)?.message ?? 'unknown'}`;
      }
      if (mismatch) {
        await this.rollbackLink(bucket, db, {
          orderId: order.orderId,
          orderSn: order.orderSn,
          operatorId,
          newKey: r2Key,
          previousKey,
          reason: mismatch,
        });
        throw new PackingError(
          'PACK_READBACK_MISMATCH',
          500,
          `Read-back mismatch for order ${order.orderSn} (${mismatch}); link rolled back, previous video preserved. Retry is safe.`
        );
      }
    }

    // Only after a verified link may the superseded object be removed.
    if (previousKey && previousKey !== r2Key && previousKey.startsWith(KEY_PREFIX)) {
      await this.deleteQuietly(bucket, previousKey);
    }

    return {
      success: true,
      videoId,
      orderSn: order.orderSn,
      trackingNumber: order.trackingNumber ?? '',
      shopId: order.shopId,
      r2ObjectKey: r2Key,
      contentType,
      fileSizeBytes: bytes.length,
      sha256,
      idempotentReplay: false,
      verified: true,
    };
  }

  /** Reads the persisted D1 key; `ok:false` means the read itself failed (state unknown). */
  private async readLinkedKey(
    db: D1Database,
    orderId: string
  ): Promise<{ ok: true; key: string | null } | { ok: false }> {
    try {
      const row = await db
        .prepare('SELECT pack_proof_video_key FROM orders WHERE id = ?;')
        .bind(orderId)
        .first<{ pack_proof_video_key: string | null }>();
      return { ok: true, key: row?.pack_proof_video_key ?? null };
    } catch {
      return { ok: false };
    }
  }

  private async headQuietly(bucket: R2Bucket, key: string): Promise<R2Object | null> {
    try {
      return await bucket.head(key);
    } catch {
      return null;
    }
  }

  /**
   * Compare-and-set rollback: restores the previous key only if D1 still references the new one,
   * records an audit row, then removes the new object. The previous video is never touched.
   * If D1 cannot be reached the new object is KEPT (a dangling D1 pointer is worse than an orphan).
   */
  private async rollbackLink(
    bucket: R2Bucket,
    db: D1Database,
    ctx: {
      readonly orderId: string;
      readonly orderSn: string;
      readonly operatorId: string;
      readonly newKey: string;
      readonly previousKey: string | null;
      readonly reason: string;
    }
  ): Promise<void> {
    const now = Date.now();
    const revert = db
      .prepare(
        `UPDATE orders SET pack_proof_video_key = ?, updated_at = ?
         WHERE id = ? AND pack_proof_video_key = ?;`
      )
      .bind(ctx.previousKey, now, ctx.orderId, ctx.newKey);
    const audit = db
      .prepare(
        `INSERT INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
         SELECT ?, ?, 'PACKING_VIDEO_ROLLED_BACK', 'ORDER', ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM orders WHERE id = ? AND COALESCE(pack_proof_video_key, '') = ?);`
      )
      .bind(
        `aud_vid_rb_${ctx.orderId}_${now}`,
        ctx.operatorId,
        ctx.orderSn,
        `Rolled back ${ctx.newKey}: ${ctx.reason}`,
        now,
        ctx.orderId,
        ctx.previousKey ?? ''
      );
    try {
      await db.batch([revert, audit]);
    } catch (err) {
      const current = await this.readLinkedKey(db, ctx.orderId);
      if (!(current.ok && current.key !== ctx.newKey)) {
        throw new PackingError(
          'PACK_ROLLBACK_FAILED',
          500,
          `Could not restore previous proof video for order ${ctx.orderSn} (${(err as Error)?.message ?? 'unknown'}); new object kept; retrying the same upload is idempotent.`
        );
      }
    }
    const after = await this.readLinkedKey(db, ctx.orderId);
    if (after.ok && after.key !== ctx.newKey) {
      await this.deleteQuietly(bucket, ctx.newKey);
    }
  }

  async lookupPackingVideos(db: D1Database, query: PackingVideoLookupQuery): Promise<PackingVideoLookupResult> {
    const limit = Math.min(PACKING_LOOKUP_MAX_LIMIT, Math.max(1, Math.trunc(query.limit ?? 20)));
    const page = Math.max(1, Math.trunc(query.page ?? 1));
    const offset = (page - 1) * limit;

    if (query.scopeShopIds && (query.scopeShopIds.length === 0 || query.scopeShopIds.length > MAX_SCOPE_SHOPS)) {
      return { items: [], total: 0, page, limit };
    }

    const clauses: string[] = ['o.pack_proof_video_key IS NOT NULL'];
    const binds: unknown[] = [];
    if (query.shopId && query.shopId.trim()) {
      clauses.push('o.shop_id = ?');
      binds.push(query.shopId.trim());
    }
    if (query.scopeShopIds) {
      clauses.push(`o.shop_id IN (${scopePlaceholders(query.scopeShopIds)})`);
      binds.push(...query.scopeShopIds);
    }
    const search = normalizePackingCode(query.search ?? '');
    if (search) {
      const like = `${escapeLike(search)}%`;
      clauses.push("(o.order_sn LIKE ? ESCAPE '\\' OR o.tracking_number LIKE ? ESCAPE '\\')");
      binds.push(like, like);
    }
    const where = clauses.join(' AND ');

    const countRow = await db
      .prepare(`SELECT COUNT(*) AS total FROM orders o WHERE ${where};`)
      .bind(...binds)
      .first<{ total: number }>();
    const rows = await db
      .prepare(
        `SELECT o.id, o.order_sn, o.shop_id, o.channel, o.status, o.tracking_number, o.pack_proof_video_key, s.shop_name
         FROM orders o
         LEFT JOIN shops s ON s.shop_id = o.shop_id AND s.channel = o.channel
         WHERE ${where} ORDER BY o.updated_at DESC LIMIT ? OFFSET ?;`
      )
      .bind(...binds, limit, offset)
      .all<OrderRow>();

    const items: PackingVideoLookupItem[] = (rows.results ?? []).map((row) => {
      const key = row.pack_proof_video_key ?? null;
      const stamp = key ? KEY_TIMESTAMP_PATTERN.exec(key)?.[1] : undefined;
      return {
        orderId: row.id,
        orderSn: row.order_sn,
        shopId: row.shop_id,
        shopName: row.shop_name ?? row.shop_id,
        channel: row.channel,
        orderStatus: row.status ?? 'UNKNOWN',
        trackingNumber: row.tracking_number ?? null,
        hasVideo: key !== null,
        recordedAtEpochMs: stamp ? Number(stamp) : null,
        playbackPath: key
          ? `/api/v1/packing/videos/stream?code=${encodeURIComponent(row.order_sn)}&shop_id=${encodeURIComponent(row.shop_id)}`
          : null,
      };
    });

    return { items, total: Number(countRow?.total ?? 0), page, limit };
  }

  async getPackingVideoPlayback(
    bucket: R2Bucket,
    db: D1Database,
    params: { readonly code: string; readonly shopId?: string; readonly scopeShopIds?: ReadonlyArray<string> | null },
    rangeHeader?: string | null
  ): Promise<PackingVideoPlayback> {
    const order = await this.resolveOrder(db, params.code, params.shopId, params.scopeShopIds ?? null);
    const key = order.packProofVideoKey;
    if (!key) {
      throw new PackingError('PACK_VIDEO_NOT_FOUND', 404, `Order ${order.orderSn} has no proof video.`);
    }

    const requested = this.parseRange(rangeHeader);
    let object: R2ObjectBody | null = null;
    try {
      object = (await bucket.get(key, requested ? { range: requested } : undefined)) as R2ObjectBody | null;
    } catch {
      // Unsatisfiable range: fall back to the full object rather than failing playback.
      object = (await bucket.get(key)) as R2ObjectBody | null;
    }
    if (!object) {
      throw new PackingError('PACK_VIDEO_NOT_FOUND', 404, `Video object for order ${order.orderSn} is missing from storage.`);
    }

    const total = object.size;
    let range: { start: number; end: number } | null = null;
    const applied = (object as { range?: { offset?: number; length?: number; suffix?: number } }).range;
    if (requested && applied) {
      const start = applied.offset ?? (applied.suffix !== undefined ? Math.max(0, total - applied.suffix) : 0);
      const length = applied.length ?? (applied.suffix !== undefined ? Math.min(applied.suffix, total) : total - start);
      range = { start, end: start + length - 1 };
    }

    return {
      body: object.body,
      contentType: object.httpMetadata?.contentType ?? 'video/webm',
      totalSize: total,
      range,
      etag: object.httpEtag ?? null,
    };
  }

  private parseRange(header?: string | null): { offset: number; length?: number } | { suffix: number } | null {
    if (!header) return null;
    const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
    if (!match) return null;
    const [, startRaw, endRaw] = match;
    if (startRaw === '' && endRaw === '') return null;
    if (startRaw === '') return { suffix: Number(endRaw) };
    const offset = Number(startRaw);
    if (endRaw === '') return { offset };
    const end = Number(endRaw);
    if (end < offset) return null;
    return { offset, length: end - offset + 1 };
  }

  private async deleteQuietly(bucket: R2Bucket, key: string): Promise<void> {
    try {
      await bucket.delete(key);
    } catch {
      // Orphan cleanup is best-effort; D1 never references this key.
    }
  }
}
