/**
 * =========================================================================
 * OMIHUB CORE — PACKING RECORDER CONTRACT (Diátaxis Canonical Specification)
 * File: analytics/services/app/src/modules/packing/packing-recorder.contract.ts
 * =========================================================================
 */

export interface PackingVideoMetadata {
  readonly videoId: string;
  readonly orderSn: string;
  readonly trackingNumber: string;
  readonly shopId: string;
  readonly r2ObjectKey: string;
  readonly durationSeconds: number;
  readonly fileSizeBytes: number;
  readonly recordedBy: string;
  readonly recordedAtEpochMs: number;
}

export interface PackingVideoUploadRequest {
  readonly orderSn: string;
  readonly trackingNumber: string;
  readonly shopId: string;
  readonly durationSeconds?: number;
  readonly videoBytes: Uint8Array;
}

export interface PackingVideoUploadResult {
  readonly success: boolean;
  readonly videoId: string;
  readonly r2ObjectKey: string;
  readonly signedEvidenceUrl?: string;
  readonly fileSizeBytes: number;
  readonly warehouseStatusUpdated: 'DA_DONG_GOI';
}

export interface PackingVideoLookupQuery {
  readonly search?: string;
  readonly orderSn?: string;
  readonly trackingNumber?: string;
  readonly shopId?: string;
  readonly page?: number;
  readonly limit?: number;
}

export interface IPackingRecorderService {
  buildVideoKey(shopId: string, orderSn: string, trackingNumber: string, timestampEpochMs?: number): string;
  uploadPackingVideo(
    bucket: R2Bucket,
    db: D1Database,
    params: PackingVideoUploadRequest,
    operatorId: string
  ): Promise<PackingVideoUploadResult>;
  getPackingVideoUrl(bucket: R2Bucket, r2Key: string, ttlSeconds?: number): Promise<string>;
}
