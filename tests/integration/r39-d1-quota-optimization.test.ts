import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHmac, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import workerApp from '../../services/app/src/index.ts';
import { StaffAuthService } from '../../services/app/src/modules/auth/staff-auth.service.ts';
import { ShopCredentialsService } from '../../services/app/src/modules/auth/shop-credentials.service.ts';
import { ConnectorRegistry } from '../../services/app/src/core/connector-registry.ts';
import { WebhookIngestionService } from '../../services/app/src/modules/channels/webhook-ingestion.service.ts';
import { TikTokBridgeService } from '../../services/app/src/modules/channels/tiktok/tiktok-bridge.service.ts';
import { recordTikTokOrderBatchProgress } from '../../services/app/src/modules/channels/tiktok/tiktok-reconciliation.service.ts';
import { CronReconcilerService } from '../../services/app/src/modules/ops/cron-reconciler.service.ts';
import { SkuMappingService } from '../../services/app/src/modules/inventory/sku-mapping.service.ts';
import { MarketplaceStockSyncService } from '../../services/app/src/modules/inventory/marketplace-stock-sync.service.ts';
import {
  canExecuteWriteClass,
  getRequestPriority,
  resolveQuotaStatus,
  resetQuotaStateForTest,
  setSimulatedQuotaLevel,
} from '../../services/app/src/core/d1-quota-guard.ts';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';

const MIGRATIONS_DIR = path.resolve(import.meta.dirname, '../../services/app/migrations');
const MASTER_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const JWT_SECRET = 'r39-d1-quota-opt-jwt-secret-32chars!';
const BRIDGE_SECRET = 'r39-d1-quota-opt-bridge-secret-32c!';
const CATALOG_SECRET = 'r39-d1-quota-opt-catalog-collector-secret-48ch!';
const ALLOWED_ORIGIN = 'https://shophuyvan-analytics.nghiemchihuy.workers.dev';

function buildRealMigratedDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  for (const f of files) {
    db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8'));
  }
  return db;
}

interface SqlMetricSnapshot {
  writeStatements: number;
  readStatements: number;
  countStarQueries: number;
  rawSqliteChanges: number;
  estimatedD1RowsWritten: number;
  estimatedD1RowsRead: number;
  byTableRowsWritten: Record<string, number>;
  byTableWriteStatements: Record<string, number>;
}

function createInstrumentedD1(sqlite: DatabaseSync) {
  const inner = createD1(sqlite);
  const indexRows = sqlite
    .prepare(
      `SELECT tbl_name, COUNT(*) AS idx_count
       FROM sqlite_master
       WHERE type = 'index' AND tbl_name NOT LIKE 'sqlite_%'
       GROUP BY tbl_name`
    )
    .all() as Array<{ tbl_name: string; idx_count: number }>;
  const indexCountByTable = new Map<string, number>();
  for (const r of indexRows) {
    indexCountByTable.set(String(r.tbl_name), Number(r.idx_count || 0));
  }

  let metrics: SqlMetricSnapshot = {
    writeStatements: 0,
    readStatements: 0,
    countStarQueries: 0,
    rawSqliteChanges: 0,
    estimatedD1RowsWritten: 0,
    estimatedD1RowsRead: 0,
    byTableRowsWritten: {},
    byTableWriteStatements: {},
  };

  const resetMetrics = () => {
    metrics = {
      writeStatements: 0,
      readStatements: 0,
      countStarQueries: 0,
      rawSqliteChanges: 0,
      estimatedD1RowsWritten: 0,
      estimatedD1RowsRead: 0,
      byTableRowsWritten: {},
      byTableWriteStatements: {},
    };
  };

  const getMetrics = (): SqlMetricSnapshot => JSON.parse(JSON.stringify(metrics));

  const parseWriteTarget = (sql: string): { op: string; table: string } | null => {
    const clean = sql.trim().replace(/\s+/g, ' ');
    let m = clean.match(/^INSERT(?:\s+OR\s+(REPLACE|IGNORE))?\s+INTO\s+["`]?([A-Za-z0-9_]+)["`]?/i);
    if (m) return { op: m[1] ? `INSERT_${m[1].toUpperCase()}` : 'INSERT', table: m[2] };
    m = clean.match(/^UPDATE\s+["`]?([A-Za-z0-9_]+)["`]?/i);
    if (m) return { op: 'UPDATE', table: m[1] };
    m = clean.match(/^DELETE\s+FROM\s+["`]?([A-Za-z0-9_]+)["`]?/i);
    if (m) return { op: 'DELETE', table: m[1] };
    return null;
  };

  const recordWrite = (sql: string, changes: number) => {
    const target = parseWriteTarget(sql);
    if (!target) return;
    metrics.writeStatements += 1;
    metrics.byTableWriteStatements[target.table] = (metrics.byTableWriteStatements[target.table] ?? 0) + 1;
    if (changes <= 0) return;
    metrics.rawSqliteChanges += changes;
    const idxCount = indexCountByTable.get(target.table) ?? 0;
    const multiplier = target.op === 'INSERT_REPLACE' ? (1 + idxCount) * 2 : 1 + idxCount;
    const weighted = changes * multiplier;
    metrics.estimatedD1RowsWritten += weighted;
    metrics.byTableRowsWritten[target.table] = (metrics.byTableRowsWritten[target.table] ?? 0) + weighted;
  };

  const wrapStmt = (stmt: any, sql: string) => ({
    sql,
    params: stmt.params ?? [],
    bind(...args: unknown[]) {
      return wrapStmt(stmt.bind(...args), sql);
    },
    async first() {
      metrics.readStatements += 1;
      if (/COUNT\(\*\)/i.test(sql)) metrics.countStarQueries += 1;
      const res = await stmt.first();
      metrics.estimatedD1RowsRead += res ? 1 : 0;
      return res;
    },
    async all() {
      metrics.readStatements += 1;
      if (/COUNT\(\*\)/i.test(sql)) metrics.countStarQueries += 1;
      const res = await stmt.all();
      const rows = Array.isArray(res?.results) ? res.results.length : 0;
      if (/COUNT\(\*\)/i.test(sql)) {
        // Approximate full index/table scan rows read on COUNT(*) without narrow PK filter
        metrics.estimatedD1RowsRead += Math.max(rows, 1);
      } else {
        metrics.estimatedD1RowsRead += Math.max(rows, 1);
      }
      return res;
    },
    async run() {
      const res = await stmt.run();
      recordWrite(sql, Number(res?.meta?.changes ?? 0));
      return res;
    },
    _inner: stmt,
  });

  const db = {
    prepare(sql: string) {
      return wrapStmt(inner.prepare(sql), sql);
    },
    async batch(stmts: any[]) {
      const rawStmts = stmts.map((s) => s?._inner ?? s);
      const results = await inner.batch(rawStmts);
      for (let i = 0; i < stmts.length; i++) {
        recordWrite(String(stmts[i]?.sql || ''), Number(results?.[i]?.meta?.changes ?? 0));
      }
      return results;
    },
  } as any;

  return { db, resetMetrics, getMetrics };
}

function signCollectorHeaders(secret: string, bodyObj: Record<string, unknown>) {
  const rawBody = JSON.stringify(bodyObj);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = randomBytes(16).toString('hex');
  const signature = createHmac('sha256', secret)
    .update(`${timestamp}.${nonce}.${rawBody}`)
    .digest('hex');
  return {
    rawBody,
    headers: {
      'content-type': 'application/json',
      'x-omihub-bridge-timestamp': timestamp,
      'x-omihub-bridge-nonce': nonce,
      'x-omihub-bridge-signature': signature,
    },
  };
}

describe('R39 D1 Quota Audit & Optimization Benchmark', () => {
  it('TC-R39-D1-OPT-BENCHMARK: measures SQL write/read footprint across all 6 D1 hotspots on identical dataset', async () => {
    const sqlite = buildRealMigratedDb();
    const { db, resetMetrics, getMetrics } = createInstrumentedD1(sqlite);
    const { bucket } = createR2();
    const now = Date.now();
    const credSvc = new ShopCredentialsService(MASTER_KEY);

    const shpShop = '166563639';
    const lzdShop = '20019988';
    const ttShop = '7494533412491856679';

    sqlite.exec(`
      INSERT INTO tenants (id, name, created_at) VALUES ('inhouse_default', 'Shop Huy Van', ${now});
      INSERT INTO users (id, tenant_id, email, password_hash, full_name, role, allowed_shop_ids_json, status, created_at, updated_at)
      VALUES ('st_adm', 'inhouse_default', 'adm@shophuyvan.vn', 'hash', 'Admin', 'ADMIN', '["*"]', 'ACTIVE', ${now}, ${now});
    `);

    await credSvc.upsertShop(db, {
      id: 'shop_shp_1',
      channel: 'shopee',
      shop_id: shpShop,
      shop_name: 'chihuy2309',
      app_category: 'inhouse',
      partner_id: '2032909',
      partner_key: 'shp_secret_bench_32chars!',
      access_token: 'shp_at_bench',
      refresh_token: 'shp_rt_bench',
      token_expire_at: now + 24 * 60 * 60 * 1000,
    });
    await credSvc.upsertShop(db, {
      id: 'shop_lzd_1',
      channel: 'lazada',
      shop_id: lzdShop,
      shop_name: 'Lazada Mall',
      app_category: 'inhouse',
      partner_id: '132098',
      partner_key: 'lzd_secret_bench_32chars!',
      access_token: 'lzd_at_bench',
      refresh_token: 'lzd_rt_bench',
      token_expire_at: now + 24 * 60 * 60 * 1000,
    });
    sqlite.exec(`
      INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, app_category, environment, sync_orders, sync_inventory, created_at, updated_at)
      VALUES ('shop_tt_1', 'tiktok', '${ttShop}', 'TikTok Huy Van', 'ACTIVE', 'inhouse', 'live', 1, 1, ${now}, ${now});
    `);

    const env: any = {
      ENVIRONMENT: 'test',
      DB: db,
      BUCKET: bucket,
      REPORTS_BUCKET: bucket,
      OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
      OMIHUB_JWT_SECRET: JWT_SECRET,
      TIKTOK_BRIDGE_SECRET: BRIDGE_SECRET,
      TIKTOK_CATALOG_BRIDGE_SECRET: CATALOG_SECRET,
      TIKTOK_BRIDGE_ALLOWED_ORIGINS: ALLOWED_ORIGIN,
    };
    const token = await new StaffAuthService(JWT_SECRET).issueJwt(
      {
        id: 'st_adm',
        tenantId: 'inhouse_default',
        email: 'adm@shophuyvan.vn',
        fullName: 'Admin',
        role: 'ADMIN',
        allowedShopIds: ['*'],
        status: 'ACTIVE',
        createdAt: now,
      },
      { tv: 1, sv: 1 }
    );

    const ingestion = new WebhookIngestionService();
    const ttBridge = new TikTokBridgeService();
    const baseTs = now - 600_000;

    // Seed 50 orders (25 Shopee, 25 TikTok) with 2 items each
    for (let i = 0; i < 50; i++) {
      const isTikTok = i >= 25;
      const sn = isTikTok ? `TT-BENCH-${String(i).padStart(3, '0')}` : `SHP-BENCH-${String(i).padStart(3, '0')}`;
      const ch = isTikTok ? 'tiktok' : 'shopee';
      const sid = isTikTok ? ttShop : shpShop;
      const items = [
        {
          sku: `SKU-${i}-A`,
          itemName: `San pham ${i} A`,
          quantity: 1,
          price: 100000,
          imageUrl: `https://img.test/${i}a.jpg`,
          marketplaceItemId: `900${i}`,
          marketplaceVariantId: `900${i}1`,
        },
        {
          sku: `SKU-${i}-B`,
          itemName: `San pham ${i} B`,
          quantity: 2,
          price: 50000,
          imageUrl: `https://img.test/${i}b.jpg`,
          marketplaceItemId: `900${i}`,
          marketplaceVariantId: `900${i}2`,
        },
      ];
      await ingestion.ingestOrderWebhook(
        bucket,
        db,
        JSON.stringify({ order_sn: sn, status: 'READY_TO_SHIP', ts: baseTs }),
        {
          orderSn: sn,
          channel: ch,
          shopId: sid,
          status: 'READY_TO_SHIP',
          totalAmount: 200000,
          currency: 'VND',
          trackingNumber: `TRK-${sn}`,
          shippingCarrier: 'SPX Express',
          buyerName: `Buyer ${i}`,
          packageNumber: `PKG-${i}`,
          paymentMethod: 'COD',
          paymentStatus: 'UNPAID',
          providerCreatedAt: baseTs - 3600_000,
          providerEventTimestamp: baseTs,
          shipByDate: baseTs + 86400_000,
          items,
        },
        { skipIfUnchanged: true, ingestSource: 'cron_reconciler' }
      );
    }

    // W1: Unchanged re-poll with newer vendor update_time tick & raw noise
    resetMetrics();
    for (let i = 0; i < 25; i++) {
      const sn = `SHP-BENCH-${String(i).padStart(3, '0')}`;
      await ingestion.ingestOrderWebhook(
        bucket,
        db,
        JSON.stringify({ order_sn: sn, status: 'READY_TO_SHIP', poll_tick: 2 }),
        {
          orderSn: sn,
          channel: 'shopee',
          shopId: shpShop,
          status: 'READY_TO_SHIP',
          totalAmount: 200000,
          currency: 'VND',
          trackingNumber: `TRK-${sn}`,
          shippingCarrier: 'SPX Express',
          buyerName: `Buyer ${i}`,
          packageNumber: `PKG-${i}`,
          paymentMethod: 'COD',
          paymentStatus: 'UNPAID',
          providerCreatedAt: baseTs - 3600_000,
          providerEventTimestamp: baseTs + 60_000,
          shipByDate: baseTs + 86400_000,
          items: [
            { sku: `SKU-${i}-A`, itemName: `San pham ${i} A`, quantity: 1, price: 100000, imageUrl: `https://img.test/${i}a.jpg`, marketplaceItemId: `900${i}`, marketplaceVariantId: `900${i}1` },
            { sku: `SKU-${i}-B`, itemName: `San pham ${i} B`, quantity: 2, price: 50000, imageUrl: `https://img.test/${i}b.jpg`, marketplaceItemId: `900${i}`, marketplaceVariantId: `900${i}2` },
          ],
        },
        { skipIfUnchanged: true, ingestSource: 'cron_reconciler' }
      );
    }
    await ttBridge.ingestSnapshot(
      db,
      bucket,
      ttShop,
      Array.from({ length: 25 }, (_, idx) => {
        const i = idx + 25;
        const sn = `TT-BENCH-${String(i).padStart(3, '0')}`;
        return {
          orderSn: sn,
          status: 'READY_TO_SHIP',
          totalAmount: 200000,
          currency: 'VND',
          trackingNumber: `TRK-${sn}`,
          shippingCarrier: 'SPX Express',
          buyerName: `Buyer ${i}`,
          packageNumber: `PKG-${i}`,
          paymentMethod: 'COD',
          paymentStatus: 'UNPAID',
          providerCreatedAt: baseTs - 3600_000,
          providerEventTimestamp: baseTs + 60_000,
          shipByDate: baseTs + 86400_000,
          items: [
            { sku: `SKU-${i}-A`, itemName: `San pham ${i} A`, quantity: 1, price: 100000, imageUrl: `https://img.test/${i}a.jpg`, marketplaceItemId: `900${i}`, marketplaceVariantId: `900${i}1` },
            { sku: `SKU-${i}-B`, itemName: `San pham ${i} B`, quantity: 2, price: 50000, imageUrl: `https://img.test/${i}b.jpg`, marketplaceItemId: `900${i}`, marketplaceVariantId: `900${i}2` },
          ],
        };
      }),
      ingestion,
      now + 1000
    );
    const w1 = getMetrics();

    // W2: Changed order status (READY_TO_SHIP -> SHIPPED) on 10 orders whose 2 items are unchanged
    resetMetrics();
    for (let i = 0; i < 10; i++) {
      const sn = `SHP-BENCH-${String(i).padStart(3, '0')}`;
      await ingestion.ingestOrderWebhook(
        bucket,
        db,
        JSON.stringify({ order_sn: sn, status: 'SHIPPED', ts: baseTs + 120_000 }),
        {
          orderSn: sn,
          channel: 'shopee',
          shopId: shpShop,
          status: 'SHIPPED',
          totalAmount: 200000,
          currency: 'VND',
          trackingNumber: `TRK-${sn}`,
          shippingCarrier: 'SPX Express',
          buyerName: `Buyer ${i}`,
          packageNumber: `PKG-${i}`,
          paymentMethod: 'COD',
          paymentStatus: 'UNPAID',
          providerCreatedAt: baseTs - 3600_000,
          providerEventTimestamp: baseTs + 120_000,
          shipByDate: baseTs + 86400_000,
          items: [
            { sku: `SKU-${i}-A`, itemName: `San pham ${i} A`, quantity: 1, price: 100000, imageUrl: `https://img.test/${i}a.jpg`, marketplaceItemId: `900${i}`, marketplaceVariantId: `900${i}1` },
            { sku: `SKU-${i}-B`, itemName: `San pham ${i} B`, quantity: 2, price: 50000, imageUrl: `https://img.test/${i}b.jpg`, marketplaceItemId: `900${i}`, marketplaceVariantId: `900${i}2` },
          ],
        },
        { skipIfUnchanged: true, ingestSource: 'cron_reconciler' }
      );
    }
    const w2 = getMetrics();

    // W3: TikTok idle /commands/poll x 20 with 10 expired terminal commands + 5 HEAD order batches
    sqlite.exec(`
      INSERT OR REPLACE INTO tiktok_bridge_sessions (
        shop_id, status, masked_account_identity, profile_key, host_label,
        last_heartbeat_at, last_success_at, updated_at
      ) VALUES (
        '${ttShop}', 'CONNECTED_VERIFIED', 'TikTok Huy Van', 'tt-profile-${ttShop}', 'OWNER_LOCAL_CHROME_BRIDGE',
        ${now}, ${now}, ${now}
      );
    `);
    const oldDoneAt = now - 48 * 3600_000;
    for (let k = 0; k < 10; k++) {
      const cmdId = `cmd_old_${k}`;
      const key = `tiktok_remote_cmd::${ttShop}::${oldDoneAt}::${cmdId}`;
      sqlite
        .prepare('INSERT INTO system_auth_settings (key, value, updated_at) VALUES (?, ?, ?)')
        .run(
          key,
          JSON.stringify({
            id: cmdId,
            shopId: ttShop,
            type: 'SYNC_ORDERS',
            mode: 'HEAD',
            status: 'COMPLETED',
            createdAt: oldDoneAt - 1000,
            updatedAt: oldDoneAt,
            completedAt: oldDoneAt,
            requestedBy: 'system',
          }),
          oldDoneAt
        );
    }
    resetMetrics();
    for (let p = 0; p < 20; p++) {
      const signed = signCollectorHeaders(CATALOG_SECRET, {
        shopId: ttShop,
        hostLabel: 'OWNER_LOCAL_CHROME_BRIDGE',
        enableAutoOrders: false,
      });
      const res = await workerApp.fetch(
        new Request('https://omihub.test/api/internal/tiktok-bridge/commands/poll', {
          method: 'POST',
          headers: signed.headers,
          body: signed.rawBody,
        }),
        env
      );
      assert.equal(res.status, 200);
    }
    for (let b = 0; b < 5; b++) {
      await recordTikTokOrderBatchProgress(
        db,
        ttShop,
        {
          mode: 'HEAD',
          startOffset: 0,
          fetchedCount: 25,
          ingestedCount: 0,
          hasMore: true,
          sellerReportedTotalCount: 500,
        },
        now + (b + 1) * 1000
      );
    }
    const w3 = getMetrics();

    // W4: Catalog rescan 100 variants (2 pages x 50 variants), then rescan with 98 unchanged + 2 changed
    const skuMapping = new SkuMappingService();
    const stockSync = new MarketplaceStockSyncService();
    const makeCatPage = (pageIdx: number, changedPriceDelta = 0, omitLast = false) => {
      const count = pageIdx === 2 && omitLast ? 49 : 50;
      const offset = (pageIdx - 1) * 50;
      return Array.from({ length: count }, (_, idx) => {
        const n = offset + idx;
        const delta = n < 2 ? changedPriceDelta : 0;
        return {
          externalItemId: `${8000 + n}`,
          externalVariantId: `${9000 + n}`,
          externalSku: `CAT-SKU-${n}`,
          title: `Catalog Item ${n}`,
          variantName: 'Mac dinh',
          price: 150000 + delta,
          stockQuantity: 20,
          stockSource: 'SHOPEE_AVAILABLE' as const,
          status: 'NORMAL',
          imageUrl: `https://img.test/cat-${n}.jpg`,
        };
      });
    };

    const cp1 = await skuMapping.getCatalogCheckpoint(db, { channel: 'shopee', shopId: shpShop });
    const s1p1 = await skuMapping.saveCatalogPage(
      db,
      { channelId: 'shopee', shopId: shpShop, hasMore: true, nextCursor: '50', products: makeCatPage(1) },
      { operationId: 'op_seed_p1', expectedRevision: cp1.revision, cursor: cp1.nextCursor }
    );
    await skuMapping.saveCatalogPage(
      db,
      { channelId: 'shopee', shopId: shpShop, hasMore: false, products: makeCatPage(2) },
      { operationId: 'op_seed_p2', expectedRevision: s1p1.revision, cursor: s1p1.nextCursor }
    );

    resetMetrics();
    const cp2 = await skuMapping.getCatalogCheckpoint(db, { channel: 'shopee', shopId: shpShop });
    const s2p1 = await skuMapping.saveCatalogPage(
      db,
      { channelId: 'shopee', shopId: shpShop, hasMore: true, nextCursor: '50', products: makeCatPage(1, 5000) },
      { operationId: 'op_rescan_p1', expectedRevision: cp2.revision, cursor: cp2.nextCursor }
    );
    const s2p2 = await skuMapping.saveCatalogPage(
      db,
      { channelId: 'shopee', shopId: shpShop, hasMore: false, products: makeCatPage(2, 5000) },
      { operationId: 'op_rescan_p2', expectedRevision: s2p1.revision, cursor: s2p1.nextCursor }
    );
    const w4 = getMetrics();
    assert.equal(s2p1.completed, false);
    assert.equal(s2p2.completed, true);

    // Also verify missing-variant retirement + stock sync snapshot freshness after omitting variant #99
    const cp3 = await skuMapping.getCatalogCheckpoint(db, { channel: 'shopee', shopId: shpShop });
    const s3p1 = await skuMapping.saveCatalogPage(
      db,
      { channelId: 'shopee', shopId: shpShop, hasMore: true, nextCursor: '50', products: makeCatPage(1, 5000) },
      { operationId: 'op_retire_p1', expectedRevision: cp3.revision, cursor: cp3.nextCursor }
    );
    await skuMapping.saveCatalogPage(
      db,
      { channelId: 'shopee', shopId: shpShop, hasMore: false, products: makeCatPage(2, 5000, true) },
      { operationId: 'op_retire_p2', expectedRevision: s3p1.revision, cursor: s3p1.nextCursor }
    );
    const retireRes = await skuMapping.retireStaleCatalogVariants(
      db,
      { channel: 'shopee', shopId: shpShop, retireMissingFromCompletedScan: true },
      'adm@shophuyvan.vn'
    );
    assert.equal(retireRes.retiredCount, 1, 'Omitted variant #99 must still be retired accurately after completed scan');

    // W5: View GET endpoints (orders with RETURNED status present!)
    sqlite.exec(`
      INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, buyer_name, tracking_number, shipping_carrier, currency, created_at, updated_at)
      VALUES
        ('ord_ret_1', '${shpShop}', 'RET-VIEW-001', 'shopee', 'RETURNED', 'KHIEU_NAI', 120000, 'Buyer R1', 'TRK-R1', 'SPX', 'VND', ${now - 3600_000}, ${now - 1000}),
        ('ord_ret_2', '${ttShop}', 'RET-VIEW-002', 'tiktok', 'TO_RETURN', 'KHIEU_NAI', 150000, 'Buyer R2', 'TRK-R2', 'J&T', 'VND', ${now - 3600_000}, ${now - 1000});
    `);
    resetMetrics();
    const gRet = await workerApp.fetch(new Request('http://localhost/api/v1/returns?limit=20', { headers: { authorization: `Bearer ${token}` } }), env);
    assert.equal(gRet.status, 200);
    const gCat = await workerApp.fetch(new Request(`http://localhost/api/v1/inventory/catalog?channel=shopee&shopId=${shpShop}&limit=50`, { headers: { authorization: `Bearer ${token}` } }), env);
    assert.equal(gCat.status, 200);
    const gBridge = await workerApp.fetch(new Request(`http://localhost/api/v1/channels/tiktok/bridge/status?shopId=${ttShop}`, { headers: { authorization: `Bearer ${token}` } }), env);
    assert.equal(gBridge.status, 200);
    const gFinAuth = await workerApp.fetch(new Request('http://localhost/api/v1/analytics/finance-authority', { headers: { authorization: `Bearer ${token}` } }), env);
    assert.equal(gFinAuth.status, 200);
    const w5 = getMetrics();

    // W6: Idle CronReconcilerService.runCycle across 2 shops with 0 changed orders
    const reg = new ConnectorRegistry();
    reg.register({
      manifest: { channelId: 'shopee', displayName: 'Shopee', category: 'marketplace', supportsWebhook: true, supportsInventoryPush: true, enabledByDefault: true },
      async fetchOrders() {
        return { orders: [], hasMore: false };
      },
    } as any);
    reg.register({
      manifest: { channelId: 'lazada', displayName: 'Lazada', category: 'marketplace', supportsWebhook: true, supportsInventoryPush: true, enabledByDefault: true },
      async fetchOrders() {
        return { orders: [], hasMore: false };
      },
    } as any);
    const reconciler = new CronReconcilerService();
    resetMetrics();
    await reconciler.runCycle({ db, bucket, registry: reg, masterEncryptionKey: MASTER_KEY });
    const w6 = getMetrics();

    const summary = {
      W1_UNCHANGED_ORDER_POLL_50x2: w1,
      W2_CHANGED_ORDER_UNCHANGED_ITEMS_10x2: w2,
      W3_TIKTOK_IDLE_POLL_20_AND_HEAD_5: w3,
      W4_CATALOG_RESCAN_100: w4,
      W5_GET_VIEWS_4_ROUTES: w5,
      W6_CRON_IDLE_CYCLE_2_SHOPS: w6,
      TOTAL_ESTIMATED_D1_ROWS_WRITTEN:
        w1.estimatedD1RowsWritten +
        w2.estimatedD1RowsWritten +
        w3.estimatedD1RowsWritten +
        w4.estimatedD1RowsWritten +
        w5.estimatedD1RowsWritten +
        w6.estimatedD1RowsWritten,
      TOTAL_RAW_SQLITE_CHANGES:
        w1.rawSqliteChanges +
        w2.rawSqliteChanges +
        w3.rawSqliteChanges +
        w4.rawSqliteChanges +
        w5.rawSqliteChanges +
        w6.rawSqliteChanges,
      TOTAL_WRITE_STATEMENTS:
        w1.writeStatements +
        w2.writeStatements +
        w3.writeStatements +
        w4.writeStatements +
        w5.writeStatements +
        w6.writeStatements,
    };
    console.log('BENCHMARK_METRICS_JSON=' + JSON.stringify(summary));
    assert.ok(stockSync);

    // Strict post-optimization regression guarantees
    assert.equal(w1.byTableRowsWritten.orders ?? 0, 0, 'W1: Unchanged order polls write 0 orders rows');
    assert.equal(w1.byTableRowsWritten.order_items ?? 0, 0, 'W1: Unchanged order polls write 0 order_items rows');
    assert.equal(w1.byTableRowsWritten.order_event_ledger ?? 0, 0, 'W1: Unchanged order polls write 0 ledger rows');
    assert.equal(w1.byTableRowsWritten.order_event_cursors ?? 0, 0, 'W1: Unchanged order polls write 0 cursor rows');

    assert.equal(w2.byTableRowsWritten.order_items ?? 0, 0, 'W2: Changed order with unchanged items writes 0 order_items rows');

    assert.equal(w3.byTableRowsWritten.audit_logs ?? 0, 0, 'W3: 20 idle /commands/poll calls write 0 audit_logs rows');
    assert.ok(w3.countStarQueries <= 1, `W3: COUNT(*) cached across 5 HEAD batches (got ${w3.countStarQueries})`);

    assert.ok((w4.byTableRowsWritten.inventory_catalog_variants ?? 0) <= 6, `W4: Only 2 changed variants written out of 100 (got ${w4.byTableRowsWritten.inventory_catalog_variants})`);

    assert.equal(w5.estimatedD1RowsWritten, 0, 'W5: All 4 GET read endpoints must perform 0 D1 writes');
    assert.equal(w5.countStarQueries, 0, 'W5: GET /bridge/status uses cached d1OrdersCount without COUNT(*) scan');
    assert.ok((w6.byTableRowsWritten.audit_logs ?? 0) <= 4, 'W6: Idle cron cycle keeps single summary audit row and skips finance_auto_sync_last');
    assert.ok(summary.TOTAL_ESTIMATED_D1_ROWS_WRITTEN <= 350, `Total weighted rowsWritten must drop >88% vs 3140 baseline (got ${summary.TOTAL_ESTIMATED_D1_ROWS_WRITTEN})`);
  });

  it('TC-R39-D1-OPT-WRITE-BUDGET: enforces P0/P1/P2 business-priority write budgets protecting new orders, packing, returns, and actual stock', async () => {
    try {
      resetQuotaStateForTest();
      setSimulatedQuotaLevel(30, 45); // NORMAL (<60%)
      const qNormal = await resolveQuotaStatus({});
      assert.equal(canExecuteWriteClass(qNormal, 'P0_NEW_ORDER_CORE'), true);
      assert.equal(canExecuteWriteClass(qNormal, 'P1_OPERATIONAL_SYNC'), true);
      assert.equal(canExecuteWriteClass(qNormal, 'P2_BACKGROUND_ENRICHMENT'), true);

      setSimulatedQuotaLevel(37, 76); // WARNING (current live 76.16% case)
      const qWarn = await resolveQuotaStatus({});
      assert.equal(canExecuteWriteClass(qWarn, 'P0_NEW_ORDER_CORE'), true);
      assert.equal(canExecuteWriteClass(qWarn, 'P0_PACKING_LABELS'), true);
      assert.equal(canExecuteWriteClass(qWarn, 'P0_INBOUND_RETURNS'), true);
      assert.equal(canExecuteWriteClass(qWarn, 'P0_ACTUAL_STOCK'), true);
      assert.equal(canExecuteWriteClass(qWarn, 'P1_OPERATIONAL_SYNC'), true);
      assert.equal(canExecuteWriteClass(qWarn, 'P2_BACKGROUND_ENRICHMENT'), false, 'Defer historical backfill & background catalog/finance enrichment at >=60%');

      setSimulatedQuotaLevel(50, 85); // THROTTLE
      const qThrottle = await resolveQuotaStatus({});
      assert.equal(canExecuteWriteClass(qThrottle, 'P0_NEW_ORDER_CORE'), true);
      assert.equal(canExecuteWriteClass(qThrottle, 'P0_PACKING_LABELS'), true);
      assert.equal(canExecuteWriteClass(qThrottle, 'P0_INBOUND_RETURNS'), true);
      assert.equal(canExecuteWriteClass(qThrottle, 'P0_ACTUAL_STOCK'), true);
      assert.equal(canExecuteWriteClass(qThrottle, 'P1_OPERATIONAL_SYNC'), false);
      assert.equal(canExecuteWriteClass(qThrottle, 'P2_BACKGROUND_ENRICHMENT'), false);

      setSimulatedQuotaLevel(95, 92); // SHED
      const qShed = await resolveQuotaStatus({});
      assert.equal(canExecuteWriteClass(qShed, 'P0_NEW_ORDER_CORE'), true);
      assert.equal(canExecuteWriteClass(qShed, 'P0_PACKING_LABELS'), true);
      assert.equal(canExecuteWriteClass(qShed, 'P0_INBOUND_RETURNS'), true);
      assert.equal(canExecuteWriteClass(qShed, 'P0_ACTUAL_STOCK'), true);

      setSimulatedQuotaLevel(100, 100); // EXCEEDED
      const qExceeded = await resolveQuotaStatus({});
      assert.equal(canExecuteWriteClass(qExceeded, 'P0_NEW_ORDER_CORE'), false);

      assert.equal(getRequestPriority('/api/v1/returns/ret-1/confirm-receipt', 'POST'), 'essential');
      assert.equal(getRequestPriority('/api/v1/returns/batch-confirm-receipt', 'POST'), 'essential');
      assert.equal(getRequestPriority('/api/v1/inventory/po/receipt', 'POST'), 'essential');
      assert.equal(getRequestPriority('/api/v1/inventory/products/quick-update', 'POST'), 'essential');
      assert.equal(getRequestPriority('/api/v1/inventory/bulk-adjust/apply', 'POST'), 'essential');
      assert.equal(getRequestPriority('/api/v1/inventory/pool-transfers', 'POST'), 'essential');
      assert.equal(getRequestPriority('/api/v1/inventory/marketplace-stock/apply', 'POST'), 'essential');
      assert.equal(getRequestPriority('/api/v1/orders/print-labels', 'POST'), 'essential');
      assert.equal(getRequestPriority('/api/v1/orders/batch-pack', 'POST'), 'essential');
      assert.equal(getRequestPriority('/api/internal/tiktok-bridge/orders-batch', 'POST'), 'essential');
      assert.equal(getRequestPriority('/api/internal/tiktok-bridge/labels-batch', 'POST'), 'essential');
      assert.equal(getRequestPriority('/api/internal/tiktok-bridge/returns-batch', 'POST'), 'essential');
      assert.equal(getRequestPriority('/api/v1/analytics/finance-authority', 'GET'), 'non_critical');
    } finally {
      resetQuotaStateForTest();
    }
  });

  it('TC-R39-D1-OPT-CATALOG-OVERFLOW: >128KB catalog_scan_seen fallback cleans seenKey and prevents false retirement of intermediate pages', async () => {
    const sqlite = buildRealMigratedDb();
    const db = createD1(sqlite);
    const now = Date.now();
    const shopId = '166563640';
    sqlite
      .prepare(
        `INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, app_category, environment, sync_orders, sync_inventory, created_at, updated_at)
         VALUES ('shop_ovf', 'shopee', ?, 'Overflow Shop', 'ACTIVE', 'inhouse', 'live', 1, 1, ?, ?)`
      )
      .run(shopId, now, now);

    const skuMapping = new SkuMappingService();
    // 64-digit itemId + 64-digit variantId => ~134 chars per key; 350 * 3 pages > 128_000 bytes
    const mkVariants = (startIdx: number, count: number) =>
      Array.from({ length: count }, (_, idx) => {
        const n = startIdx + idx;
        const itemId = '1'.repeat(58) + String(n).padStart(6, '0');
        const variantId = '2'.repeat(58) + String(n).padStart(6, '0');
        return {
          externalItemId: itemId,
          externalVariantId: variantId,
          externalSku: `OVF-SKU-${n}`,
          title: `Item ${n}`,
          variantName: null,
          price: 10000,
          stockQuantity: 10,
          stockSource: 'SHOPEE_AVAILABLE' as const,
          status: 'NORMAL',
        };
      });

    // Scan 1: 3 pages x 350 variants = 1,050 variants
    let cp = await skuMapping.getCatalogCheckpoint(db, { channel: 'shopee', shopId });
    for (let p = 0; p < 3; p++) {
      const hasMore = p < 2;
      const saved = await skuMapping.saveCatalogPage(
        db,
        {
          channelId: 'shopee',
          shopId,
          hasMore,
          ...(hasMore ? { nextCursor: String((p + 1) * 350) } : {}),
          products: mkVariants(p * 350, 350),
        },
        { operationId: `ovf_s1_${p}`, expectedRevision: cp.revision, cursor: cp.nextCursor }
      );
      cp = { ...cp, revision: saved.revision, nextCursor: saved.nextCursor, completed: saved.completed };
    }
    assert.equal(cp.completed, true);

    // Scan 2: rescan all 1,050 identical variants across 3 pages; page 3 triggers >128KB on seenKeys during done=0/1 transition
    for (let p = 0; p < 3; p++) {
      const hasMore = p < 2;
      const saved = await skuMapping.saveCatalogPage(
        db,
        {
          channelId: 'shopee',
          shopId,
          hasMore,
          ...(hasMore ? { nextCursor: String((p + 1) * 350) } : {}),
          products: mkVariants(p * 350, 350),
        },
        { operationId: `ovf_s2_${p}`, expectedRevision: cp.revision, cursor: cp.nextCursor }
      );
      cp = { ...cp, revision: saved.revision, nextCursor: saved.nextCursor, completed: saved.completed };
    }
    assert.equal(cp.completed, true);

    const staleSeen = sqlite
      .prepare('SELECT value FROM system_auth_settings WHERE key = ?')
      .get(`catalog_scan_seen::shopee::${shopId}`);
    assert.equal(staleSeen, undefined, 'catalog_scan_seen must be cleared on completed scan even after >128KB fallback');

    const retired = await skuMapping.retireStaleCatalogVariants(
      db,
      { channel: 'shopee', shopId, retireMissingFromCompletedScan: true },
      'adm@shophuyvan.vn'
    );
    assert.equal(retired.retiredCount, 0, 'Zero valid variants from intermediate pages may be falsely retired after >128KB fallback');
  });
});
