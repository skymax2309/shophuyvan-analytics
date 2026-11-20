/**
 * WebRTC Packing Proof Video Verification Service (Rule 24, Rule 28)
 * Stores packing camera videos on Cloudflare R2 with deterministic keys linked to order tracking numbers.
 */

export interface UploadPackingVideoResult {
  readonly success: boolean;
  readonly r2VideoKey: string;
  readonly trackingNumber: string;
  readonly sizeBytes: number;
}

export class PackingProofService {
  /**
   * Generates deterministic R2 object key for packing video
   * Pattern: videos/{YYYY-MM-DD}/{tracking_number}.webm
   */
  buildVideoKey(trackingNumber: string, timestampEpochMs: number = Date.now()): string {
    const dateIso = new Date(timestampEpochMs).toISOString().split('T')[0];
    const safeTracking = trackingNumber.replace(/[^a-zA-Z0-9_-]/g, '_');
    return `videos/${dateIso}/${safeTracking}.webm`;
  }

  /**
   * Uploads WebRTC packing video recording to Cloudflare R2 and links to D1 order
   */
  async uploadPackingVideo(
    bucket: R2Bucket,
    db: D1Database,
    params: {
      readonly trackingNumber: string;
      readonly videoBytes: Uint8Array;
      readonly operatorId: string;
    }
  ): Promise<UploadPackingVideoResult> {
    const now = Date.now();
    const r2VideoKey = this.buildVideoKey(params.trackingNumber, now);

    // 1. Put video bytes into Cloudflare R2 (30-day immutable cache)
    await bucket.put(r2VideoKey, params.videoBytes, {
      httpMetadata: {
        contentType: 'video/webm',
        cacheControl: 'public, max-age=2592000, immutable',
      },
      customMetadata: {
        trackingNumber: params.trackingNumber,
        operatorId: params.operatorId,
        uploadedAt: new Date(now).toISOString(),
      },
    });

    // 2. Link video key to order in D1 and write audit log
    const updateOrderStmt = db.prepare(`
      UPDATE orders
      SET pack_proof_video_key = ?, updated_at = ?
      WHERE tracking_number = ?;
    `).bind(r2VideoKey, now, params.trackingNumber);

    const auditStmt = db.prepare(`
      INSERT INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
      VALUES (?, ?, 'PACKING_VIDEO_UPLOADED', 'ORDER', ?, ?, ?);
    `).bind(
      `aud_vid_${params.trackingNumber}_${now}`,
      params.operatorId,
      params.trackingNumber,
      `Video size: ${params.videoBytes.length} bytes at ${r2VideoKey}`,
      now
    );

    await db.batch([updateOrderStmt, auditStmt]);

    return {
      success: true,
      r2VideoKey,
      trackingNumber: params.trackingNumber,
      sizeBytes: params.videoBytes.length,
    };
  }

  /**
   * Retrieves packing video stream by deterministic key
   */
  async getPackingVideo(bucket: R2Bucket, r2Key: string): Promise<R2ObjectBody | null> {
    return bucket.get(r2Key);
  }
}
