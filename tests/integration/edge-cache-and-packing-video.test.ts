import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { AnalyticsService } from '../../services/app/src/modules/analytics/analytics.service.ts';
import { PackingProofService } from '../../services/app/src/modules/packing/packing-proof.service.ts';

describe('Phase 6 Integration: Edge Cache Hit Bypassing D1 (packing video coverage: packing-recorder.test.ts)', () => {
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
});
