import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { AnalyticsService } from '../../services/app/src/modules/analytics/analytics.service.ts';
import { PackingProofService } from '../../services/app/src/modules/packing/packing-proof.service.ts';

describe('Phase 6 Integration: Edge Cache Hit Bypassing D1 & Packing Video R2', () => {
  it('should serve cached dashboard stats on subsequent requests without querying D1', async () => {
    const analytics = new AnalyticsService(60);

    let d1QueryCount = 0;
    const mockDb = {
      prepare(sql: string) {
        return {
          bind(...args: any[]) {
            return {
              async first() {
                d1QueryCount++;
                return { total_orders: 15, total_gmv: 4500000 };
              },
            };
          },
          async first() {
            d1QueryCount++;
            return { pending_count: 8, low_stock_count: 2 };
          },
        };
      },
    } as any;

    const cacheMap = new Map<string, Response>();
    const mockCache = {
      async match(reqKey: string) {
        const hit = cacheMap.get(reqKey);
        if (!hit) return undefined;
        // Return cloned response to allow multiple reads
        return hit.clone();
      },
      async put(reqKey: string, res: Response) {
        cacheMap.set(reqKey, res);
      },
    } as any;

    // Call 1: Cache Miss -> Queries D1
    const res1 = await analytics.getDashboardStats(mockDb, mockCache, 'shop_huyvan_01');
    assert.equal(res1.isEdgeCached, false);
    assert.equal(res1.todayOrders, 15);
    assert.equal(res1.todayGmv, 4500000);
    assert.ok(d1QueryCount > 0);

    const initialD1Queries = d1QueryCount;

    // Call 2: Cache Hit -> Bypasses D1 completely!
    const res2 = await analytics.getDashboardStats(mockDb, mockCache, 'shop_huyvan_01');
    assert.equal(res2.isEdgeCached, true);
    assert.equal(res2.todayOrders, 15);
    assert.equal(res2.todayGmv, 4500000);
    // D1 queries count MUST NOT increase!
    assert.equal(d1QueryCount, initialD1Queries);
  });

  it('should upload WebRTC video to R2 and link key to D1 order tracking number', async () => {
    const packingService = new PackingProofService();

    let uploadedR2Key = '';
    let uploadedR2Bytes: Uint8Array | null = null;
    let uploadedR2Options: any = null;

    const mockBucket = {
      async put(key: string, bytes: Uint8Array, options: any) {
        uploadedR2Key = key;
        uploadedR2Bytes = bytes;
        uploadedR2Options = options;
        return {} as any;
      },
      async get(key: string) {
        if (key === uploadedR2Key) {
          return { key, size: uploadedR2Bytes?.length ?? 0 } as any;
        }
        return null;
      },
    } as any;

    let executedD1Batch: any[] = [];
    const mockDb = {
      prepare(sql: string) {
        return {
          bind(...args: any[]) {
            return { sql, args };
          },
        };
      },
      async batch(statements: any[]) {
        executedD1Batch = statements;
        return [];
      },
    } as any;

    // Emulate 100KB WebRTC video recording bytes
    const sampleVideoBytes = new Uint8Array(102400);

    const res = await packingService.uploadPackingVideo(mockBucket, mockDb, {
      trackingNumber: 'SPXVN99887766',
      videoBytes: sampleVideoBytes,
      operatorId: 'packer_lead_01',
    });

    assert.equal(res.success, true);
    assert.equal(res.trackingNumber, 'SPXVN99887766');
    assert.equal(res.sizeBytes, 102400);
    assert.ok(uploadedR2Key.startsWith('videos/'));
    assert.equal(uploadedR2Options.httpMetadata.contentType, 'video/webm');
    assert.equal(uploadedR2Options.httpMetadata.cacheControl, 'public, max-age=2592000, immutable');

    // Verify D1 batch execution: 1 order update + 1 audit_logs insert = 2 statements
    assert.equal(executedD1Batch.length, 2);
    assert.ok(executedD1Batch[0].sql.includes('UPDATE orders'));
    assert.equal(executedD1Batch[0].args[0], uploadedR2Key);
    assert.equal(executedD1Batch[0].args[2], 'SPXVN99887766');
    assert.ok(executedD1Batch[1].sql.includes('INSERT INTO audit_logs'));
  });
});
