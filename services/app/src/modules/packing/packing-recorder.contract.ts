/**
 * =========================================================================
 * OMIHUB CORE — PACKING RECORDER CONTRACT (Diátaxis Canonical Specification)
 * File: analytics/services/app/src/modules/packing/packing-recorder.contract.ts
 *
 * Source of truth for packing-proof video evidence:
 *   - Bytes live in R2 (EVIDENCE_BUCKET, fallback BUCKET).
 *   - The ONLY D1 link is `orders.pack_proof_video_key` (no second video table).
 *   - The recorder never mutates `orders.status` / `orders.warehouse_status`;
 *     those belong to the Order/Status Core.
 * =========================================================================
 */

export const PACKING_VIDEO_MAX_BYTES = 48 * 1024 * 1024;
export const PACKING_VIDEO_MIN_BYTES = 1024;
export const PACKING_LOOKUP_MAX_LIMIT = 100;

export type PackingVideoContentType = 'video/webm' | 'video/mp4';
export type PackingVideoType = 'packing' | 'unboxing' | 'other';

/** One real order line (D1 order_items) shown to the packer before packing. */
export interface PackingOrderItem {
  readonly sku: string;
  readonly itemName: string;
  readonly quantity: number;
  readonly imageUrl: string | null;
}

/** Shop the signed-in staff may record for (explicit selector in the UI). */
export interface PackingShopOption {
  readonly shopId: string;
  readonly shopName: string;
  readonly channel: string;
}

/** Identifies an order from a scanned barcode: tracking number or order_sn. */
export interface PackingOrderRef {
  readonly orderId: string;
  readonly orderSn: string;
  readonly shopId: string;
  readonly channel: string;
  readonly status: string;
  readonly warehouseStatus: string;
  readonly buyerName: string | null;
  readonly shippingCarrier: string | null;
  readonly trackingNumber: string | null;
  /** Persisted D1 `orders.pack_proof_video_key` (null = no proof video yet). */
  readonly packProofVideoKey: string | null;
}

export interface PackingVideoMetadata {
  readonly videoId: string;
  readonly orderSn: string;
  readonly trackingNumber: string;
  readonly shopId: string;
  readonly r2ObjectKey: string;
  readonly durationSeconds: number | null;
  readonly fileSizeBytes: number;
  readonly recordedBy: string;
  readonly recordedAtEpochMs: number;
}

export interface PackingVideoUploadRequest {
  /** Scanned code: tracking number or order_sn. Resolved server-side against D1. */
  readonly code: string;
  readonly shopId?: string;
  readonly durationSeconds?: number;
  readonly videoType?: PackingVideoType;
  readonly videoBytes: Uint8Array;
  /** Allow overwriting an existing proof video (privileged roles only). */
  readonly replaceExisting?: boolean;
  /** Hex SHA-256 computed by the browser; rejected when the received bytes differ. */
  readonly expectedSha256?: string;
}

export interface PackingVideoUploadResult {
  readonly success: true;
  readonly videoId: string;
  readonly orderSn: string;
  readonly trackingNumber: string;
  readonly shopId: string;
  readonly r2ObjectKey: string;
  readonly contentType: PackingVideoContentType;
  readonly fileSizeBytes: number;
  readonly sha256: string;
  /** True when a retry matched the already-committed video (nothing was rewritten). */
  readonly idempotentReplay: boolean;
  /**
   * True only after read-back: D1 `pack_proof_video_key` equals the stored key
   * AND the R2 object size equals the uploaded byte length.
   */
  readonly verified: true;
}

export interface PackingVideoLookupQuery {
  readonly search?: string;
  readonly shopId?: string;
  /** Shops the caller may see. `null` = unrestricted (ADMIN / '*'). */
  readonly scopeShopIds: ReadonlyArray<string> | null;
  readonly page?: number;
  readonly limit?: number;
}

export interface PackingVideoLookupItem {
  readonly orderId: string;
  readonly orderSn: string;
  readonly shopId: string;
  readonly shopName?: string;
  readonly channel: string;
  readonly orderStatus?: string;
  readonly trackingNumber: string | null;
  readonly hasVideo: boolean;
  readonly recordedAtEpochMs: number | null;
  /** Authenticated API path; must be fetched with the staff Bearer token. */
  readonly playbackPath: string | null;
}

export interface PackingVideoLookupResult {
  readonly items: ReadonlyArray<PackingVideoLookupItem>;
  readonly total: number;
  readonly page: number;
  readonly limit: number;
}

export interface PackingVideoPlayback {
  readonly body: ReadableStream | null;
  readonly contentType: string;
  readonly totalSize: number;
  /** Present when a byte range was served (HTTP 206). */
  readonly range: { readonly start: number; readonly end: number } | null;
  readonly etag: string | null;
}

export type PackingErrorCode =
  | 'PACK_CODE_REQUIRED'
  | 'PACK_ORDER_NOT_FOUND'
  | 'PACK_ORDER_AMBIGUOUS'
  | 'PACK_VIDEO_EMPTY'
  | 'PACK_VIDEO_TOO_SMALL'
  | 'PACK_VIDEO_TOO_LARGE'
  | 'PACK_VIDEO_HASH_MISMATCH'
  | 'PACK_VIDEO_INVALID_FORMAT'
  | 'PACK_VIDEO_EXISTS'
  | 'PACK_VIDEO_NOT_FOUND'
  | 'PACK_STORAGE_FAILED'
  | 'PACK_PERSIST_FAILED'
  | 'PACK_ROLLBACK_FAILED'
  | 'PACK_READBACK_MISMATCH';

export interface IPackingRecorderService {
  buildVideoKey(shopId: string, orderSn: string, trackingNumber: string, timestampEpochMs?: number): string;
  resolveOrder(db: D1Database, code: string, shopId?: string, scopeShopIds?: ReadonlyArray<string> | null): Promise<PackingOrderRef>;
  uploadPackingVideo(
    bucket: R2Bucket,
    db: D1Database,
    params: PackingVideoUploadRequest,
    operatorId: string,
    scopeShopIds?: ReadonlyArray<string> | null
  ): Promise<PackingVideoUploadResult>;
  lookupPackingVideos(db: D1Database, query: PackingVideoLookupQuery): Promise<PackingVideoLookupResult>;
  getPackingVideoPlayback(
    bucket: R2Bucket,
    db: D1Database,
    params: { readonly code: string; readonly shopId?: string; readonly scopeShopIds?: ReadonlyArray<string> | null },
    rangeHeader?: string | null
  ): Promise<PackingVideoPlayback>;
}
