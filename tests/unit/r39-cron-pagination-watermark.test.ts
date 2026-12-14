import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../../services/app/src/modules/ops/cron-reconciler.service.ts', import.meta.url), 'utf8');

describe('R39 cron pagination watermark safety', () => {
  it('does not advance the per-shop watermark when the final bounded page still has a continuation', () => {
    assert.match(source, /let continuationPending = false;/);
    assert.match(source, /if \(!page\.hasMore\)\s*\{\s*continuationPending = false;\s*break;/);
    assert.match(source, /if \(!nextCursor \|\| seenCursors\.has\(nextCursor\)\)\s*\{[\s\S]*?continuationPending = true;/);
    assert.match(source, /if \(continuationPending\)\s*\{[\s\S]*?orderFetchTruncated = true;/);
    assert.match(source, /else if \(shop\.sync_orders === 1 && !orderFetchTruncated\)/);
  });
});

import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { ConnectorRegistry } from '../../services/app/src/core/connector-registry.ts';
import { ShopCredentialsService } from '../../services/app/src/modules/auth/shop-credentials.service.ts';
import { CronReconcilerService } from '../../services/app/src/modules/ops/cron-reconciler.service.ts';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';

type Page = { orders: any[]; hasMore: boolean; nextCursor?: string; upstreamSubrequestsUsed?: number };
const shopId = 'R39_WATERMARK_FIXTURE';
const watermarkKey = 'cron_order_watermark::shopee::' + shopId;
const migrations = [
  '0001_initial_schema.sql', '0002_saas_modules_schema.sql', '0003_schema_fixes.sql',
  '0004_oauth_sessions.sql', '0005_marketplace_apps.sql', '0006_packing_proof_index.sql',
  '0007_d1_quota_indexes.sql', '0008_order_event_sequencing.sql',
  '0009_sales_inventory_tiktok_bridge.sql', '0010_owner_access_and_archive.sql',
];

// Real service and SQL persistence; only the provider and R2 transport are fixtures.
// These migrations run in memory and never connect to a live D1 database.
async function withCycle(
  pages: (index: number) => Page,
  verify: (result: {report: any; before: string; after: string; cursors: (string | undefined)[]; orderCount: number}) => void,
  failPut = false,
) {
  const sqlite = new DatabaseSync(':memory:');
  try {
    for (const migration of migrations) {
      sqlite.exec(readFileSync(new URL('../../services/app/migrations/' + migration, import.meta.url), 'utf8'));
    }
    const db = createD1(sqlite);
    const r2 = createR2({ failPut });
    const masterKey = randomUUID() + randomUUID();
    const credentials = new ShopCredentialsService(masterKey);
    await credentials.upsertShop(db, {
      id: 'shop_watermark_fixture', channel: 'shopee', shop_id: shopId,
      shop_name: 'Watermark fixture', app_category: 'inhouse', partner_id: '1',
      partner_key: randomUUID(), access_token: randomUUID(), refresh_token: randomUUID(),
      token_expire_at: Date.now() + 86400000,
    });
    const before = String(Date.now() - 2 * 86400000);
    sqlite.prepare('INSERT INTO system_auth_settings (key, value, updated_at) VALUES (?, ?, ?)').run(watermarkKey, before, Date.now());
    const cursors: (string | undefined)[] = [];
    const registry = new ConnectorRegistry();
    registry.register({
      manifest: { channelId: 'shopee', displayName: 'Fixture', category: 'marketplace',
        supportsWebhook: true, supportsInventoryPush: true, enabledByDefault: true },
      async fetchOrders(_auth: unknown, filter: { cursor?: string }) {
        cursors.push(filter.cursor);
        return pages(cursors.length - 1);
      },
    } as any);
    const report = await new CronReconcilerService().runCycle({
      db, bucket: r2.bucket, registry, masterEncryptionKey: masterKey,
    });
    assert.equal(report.totalShopsProcessed, 1);
    assert.equal(report.skippedByQuotaGuard, undefined);
    const row = sqlite.prepare('SELECT value FROM system_auth_settings WHERE key = ?').get(watermarkKey) as {value: string};
    const count = sqlite.prepare('SELECT COUNT(*) AS n FROM orders').get() as {n: number};
    verify({report, before, after: row.value, cursors, orderCount: count.n});
  } finally {
    sqlite.close();
  }
}
const page = (hasMore: boolean, nextCursor?: string, upstreamSubrequestsUsed = 2): Page =>
  ({orders: [], hasMore, nextCursor, upstreamSubrequestsUsed});

function orderPage(): Page {
  const ts = new Date(Date.now() - 60_000).toISOString();
  return {
    orders: [{
      externalOrderId: 'R39-WATERMARK-ORDER', channelId: 'shopee', shopId,
      status: 'READY_TO_SHIP', currency: 'VND', totalAmount: 100000,
      trackingNumber: 'SPXVN-WATERMARK', shippingCarrier: 'SPX Express',
      createdAtIso: ts, updatedAtIso: ts,
      items: [{ externalItemId: 'item-1', externalSku: 'SKU-1', itemName: 'Fixture item',
        quantity: 1, unitPrice: 100000 }],
    }],
    hasMore: false,
    upstreamSubrequestsUsed: 2,
  };
}

describe('R39 actual cron cycle watermark persistence (local SQLite)', () => {
  it('advances only after the fetched order is persisted through real ingestion', async () => {
    await withCycle(orderPage, ({report, before, after, orderCount}) => {
      assert.equal(report.errorCount, 0);
      assert.equal(report.totalOrdersSynced, 1);
      assert.equal(orderCount, 1);
      assert.ok(Number(after) > Number(before));
    });
  });
  it('holds the watermark on a failed ingestion even if the final page is complete', async () => {
    await withCycle(orderPage, ({report, before, after, orderCount}) => {
      assert.equal(report.errorCount, 1);
      assert.equal(report.outcomes[0].ordersFailedCount, 1);
      assert.equal(orderCount, 0);
      assert.equal(after, before);
    }, true);
  });
  it('advances on an explicitly completed multi-page fetch', async () => {
    await withCycle(i => i === 0 ? page(true, 'next') : page(false), ({report, before, after, cursors}) => {
      assert.deepEqual(cursors, [undefined, 'next']);
      assert.equal(report.errorCount, 0);
      assert.equal(after, String(Date.parse(report.startedAtIso)));
      assert.ok(Number(after) > Number(before));
    });
  });
  it('holds the watermark when the sixth page still has more', async () => {
    await withCycle(i => page(true, 'page-' + (i + 1)), ({report, before, after, cursors}) => {
      assert.equal(report.errorCount, 0);
      assert.deepEqual(cursors, [undefined, 'page-1', 'page-2', 'page-3', 'page-4', 'page-5']);
      assert.equal(after, before);
    });
  });
  it('advances if the sixth page is the terminal page', async () => {
    await withCycle(i => i === 5 ? page(false) : page(true, 'page-' + (i + 1)), ({report, before, after, cursors}) => {
      assert.equal(cursors.length, 6);
      assert.equal(report.errorCount, 0);
      assert.ok(Number(after) > Number(before));
    });
  });
  it('holds on missing continuation', async () => {
    await withCycle(() => page(true), ({report, before, after, cursors}) => {
      assert.equal(report.errorCount, 0);
      assert.equal(cursors.length, 1);
      assert.equal(after, before);
    });
  });
  it('holds on repeated continuation', async () => {
    await withCycle(() => page(true, 'repeat'), ({report, before, after, cursors}) => {
      assert.equal(report.errorCount, 0);
      assert.deepEqual(cursors, [undefined, 'repeat']);
      assert.equal(after, before);
    });
  });
  it('holds when the estimated subrequest budget prevents the next page', async () => {
    await withCycle(() => page(true, 'next', 30), ({report, before, after, cursors}) => {
      assert.equal(report.errorCount, 0);
      assert.equal(cursors.length, 1);
      assert.equal(after, before);
    });
  });
  it('holds after an upstream error on a subsequent page', async () => {
    await withCycle(i => {
      if (i > 0) throw new Error('fixture provider unavailable');
      return page(true, 'next');
    }, ({report, before, after, cursors}) => {
      assert.equal(report.errorCount, 1);
      assert.deepEqual(cursors, [undefined, 'next']);
      assert.equal(after, before);
    });
  });
});
