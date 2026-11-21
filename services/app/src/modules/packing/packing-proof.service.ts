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
  PackingOrderRef,
  PackingVideoContentType,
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

  constructor(code: PackingErrorCode, httpStatus: 400 | 404 | 409 | 413 | 500, message: string) {
    super(`${code}: ${message}`);
    this.name = 'PackingError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

const MAX_SCOPE_SHOPS = 200;
const KEY_PREFIX = 'videos/';
const KEY_TIMESTAMP_PATTERN = /_(\d{13})\.(?:webm|mp4)$/;

interface OrderRow {
  readonly id: string;
  readonly order_sn: string;
  readonly shop_id: string;
  readonly channel: string;
  readonly tracking_number: string | null;
  readonly pack_proof_video_key: string | null;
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
    const cleanCode = (code ?? '').trim();
    if (!cleanCode) {
      throw new PackingError('PACK_CODE_REQUIRED', 400, 'Scanned code (tracking number or order_sn) is required.');
    }
    if (scopeShopIds && scopeShopIds.length === 0) {
      throw new PackingError('PACK_ORDER_NOT_FOUND', 404, 'No order matches the scanned code.');
    }
    if (scopeShopIds && scopeShopIds.length > MAX_SCOPE_SHOPS) {
      throw new PackingError('PACK_ORDER_NOT_FOUND', 404, 'Shop scope too large to evaluate.');
    }

    const clauses: string[] = ['(tracking_number = ? OR order_sn = ?)'];
    const binds: unknown[] = [cleanCode, cleanCode];
    if (shopId && shopId.trim()) {
      clauses.push('shop_id = ?');
      binds.push(shopId.trim());
    }
    if (scopeShopIds) {
      clauses.push(`shop_id IN (${scopePlaceholders(scopeShopIds)})`);
      binds.push(...scopeShopIds);
    }

    const result = await db
      .prepare(
        `SELECT id, order_sn, shop_id, channel, tracking_number, pack_proof_video_key
         FROM orders WHERE ${clauses.join(' AND ')} LIMIT 3;`
      )
      .bind(...binds)
      .all<OrderRow>();
    const rows = result.results ?? [];

    if (rows.length === 0) {
      throw new PackingError('PACK_ORDER_NOT_FOUND', 404, 'No order matches the scanned code.');
    }
    if (rows.length > 1) {
      throw new PackingError(
        'PACK_ORDER_AMBIGUOUS',
        409,
        'Scanned code matches more than one order; specify shop_id.'
      );
    }
    return toOrderRef(rows[0]);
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

    const order = await this.resolveOrder(db, params.code, params.shopId, scopeShopIds);
    const previousKey = order.packProofVideoKey;
    if (previousKey && !params.replaceExisting) {
      throw new PackingError('PACK_VIDEO_EXISTS', 409, `Order ${order.orderSn} already has a proof video.`);
    }

    const now = Date.now();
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
          operatorId,
          uploadedAt: new Date(now).toISOString(),
          durationSeconds: durationSeconds === null ? '' : String(durationSeconds),
        },
      });
    } catch (err) {
      throw new PackingError('PACK_STORAGE_FAILED', 500, `R2 write failed: ${(err as Error)?.message ?? 'unknown'}`);
    }

    const videoId = `aud_vid_${order.orderId}_${now}`;
    const description = `Video ${contentType} ${bytes.length} bytes at ${r2Key}${durationSeconds === null ? '' : ` (${durationSeconds}s)`}`;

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

    let linkChanges = 0;
    try {
      const results = await db.batch([linkStmt, auditStmt]);
      linkChanges = Number((results?.[0] as { meta?: { changes?: number } } | undefined)?.meta?.changes ?? 0);
    } catch (err) {
      await this.deleteQuietly(bucket, r2Key);
      throw new PackingError('PACK_PERSIST_FAILED', 500, `D1 link failed: ${(err as Error)?.message ?? 'unknown'}`);
    }
    if (linkChanges !== 1) {
      await this.deleteQuietly(bucket, r2Key);
      throw new PackingError(
        'PACK_VIDEO_EXISTS',
        409,
        `Order ${order.orderSn} changed concurrently; proof video was not linked.`
      );
    }

    // Read-back: D1 must hold exactly this key and R2 must hold exactly these bytes.
    const persisted = await db
      .prepare('SELECT pack_proof_video_key FROM orders WHERE id = ?;')
      .bind(order.orderId)
      .first<{ pack_proof_video_key: string | null }>();
    const head = await bucket.head(r2Key);
    if (persisted?.pack_proof_video_key !== r2Key || !head || head.size !== bytes.length) {
      throw new PackingError(
        'PACK_READBACK_MISMATCH',
        500,
        `Read-back mismatch for order ${order.orderSn} (d1=${persisted?.pack_proof_video_key ?? 'null'}, r2Size=${head?.size ?? 'missing'}).`
      );
    }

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
      verified: true,
    };
  }

  async lookupPackingVideos(db: D1Database, query: PackingVideoLookupQuery): Promise<PackingVideoLookupResult> {
    const limit = Math.min(PACKING_LOOKUP_MAX_LIMIT, Math.max(1, Math.trunc(query.limit ?? 20)));
    const page = Math.max(1, Math.trunc(query.page ?? 1));
    const offset = (page - 1) * limit;

    if (query.scopeShopIds && (query.scopeShopIds.length === 0 || query.scopeShopIds.length > MAX_SCOPE_SHOPS)) {
      return { items: [], total: 0, page, limit };
    }

    const clauses: string[] = ['pack_proof_video_key IS NOT NULL'];
    const binds: unknown[] = [];
    if (query.shopId && query.shopId.trim()) {
      clauses.push('shop_id = ?');
      binds.push(query.shopId.trim());
    }
    if (query.scopeShopIds) {
      clauses.push(`shop_id IN (${scopePlaceholders(query.scopeShopIds)})`);
      binds.push(...query.scopeShopIds);
    }
    const search = (query.search ?? '').trim();
    if (search) {
      const like = `${escapeLike(search)}%`;
      clauses.push("(order_sn LIKE ? ESCAPE '\\' OR tracking_number LIKE ? ESCAPE '\\')");
      binds.push(like, like);
    }
    const where = clauses.join(' AND ');

    const countRow = await db
      .prepare(`SELECT COUNT(*) AS total FROM orders WHERE ${where};`)
      .bind(...binds)
      .first<{ total: number }>();
    const rows = await db
      .prepare(
        `SELECT id, order_sn, shop_id, channel, tracking_number, pack_proof_video_key
         FROM orders WHERE ${where} ORDER BY updated_at DESC LIMIT ? OFFSET ?;`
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
        channel: row.channel,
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
