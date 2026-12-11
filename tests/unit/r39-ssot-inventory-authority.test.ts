import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';
import {
  INVENTORY_DEFAULTS_POLICY_SETTINGS_KEY,
  validateInventoryDefaultsPolicy,
  loadInventoryDefaultsPolicy,
  loadVerifiedZeroCostSkus,
  resolveSkuCostStatus,
  updateVerifiedZeroCostSkus,
} from '../../services/app/src/modules/inventory/inventory-defaults.config.ts';
import {
  InventoryLedgerError,
  InventoryLedgerService,
} from '../../services/app/src/modules/inventory/inventory-ledger.service.ts';
import { SkuMappingService } from '../../services/app/src/modules/inventory/sku-mapping.service.ts';
import { MarketplaceStockSyncService } from '../../services/app/src/modules/inventory/marketplace-stock-sync.service.ts';
import { CronReconcilerService } from '../../services/app/src/modules/ops/cron-reconciler.service.ts';
import { WebhookIngestionService } from '../../services/app/src/modules/channels/webhook-ingestion.service.ts';
import { AnalyticsError, AnalyticsService } from '../../services/app/src/modules/analytics/analytics.service.ts';
import { LazadaOmsConnector } from '../../services/app/src/modules/channels/lazada/lazada.connector.ts';
import {
  parseSellerCenterCatalogPage,
  parseSellerCenterStockSkuListPage,
} from '../../services/app/src/modules/channels/tiktok/tiktok-seller-private-readmodel.ts';
import { ConnectorRegistry } from '../../services/app/src/core/connector-registry.ts';
import { encryptSecret } from '../../services/app/src/core/crypto-vault.ts';

const MIGRATIONS_DIR = path.resolve(process.cwd(), 'services/app/migrations');
const MASTER_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

function applyMigrations(sqlite: DatabaseSync) {
  sqlite.exec('PRAGMA foreign_keys = ON;');
  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => /^\d{4}_.*\.sql$/.test(f) && !f.startsWith('0007_'))
    .sort();
  for (const f of files) {
    sqlite.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8'));
  }
}

function seedShopAndPool(
  sqlite: DatabaseSync,
  input: {
    id: string;
    channel: 'shopee' | 'lazada' | 'tiktok';
    shopId: string;
    shopName: string;
    poolId?: string | null;
    poolName?: string | null;
    now: number;
  }
) {
  sqlite
    .prepare(
      `INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, environment, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'ACTIVE', 'live', ?, ?)`
    )
    .run(input.id, input.channel, input.shopId, input.shopName, input.now, input.now);

  if (input.poolId) {
    sqlite
      .prepare(
        `INSERT OR IGNORE INTO inventory_pools (id, name, operation_id, created_by, created_at)
         VALUES (?, ?, ?, 'test_seed', ?)`
      )
      .run(input.poolId, input.poolName ?? input.poolId, `op_pool_${input.poolId}`, input.now);
    sqlite
      .prepare(
        `INSERT OR REPLACE INTO inventory_shop_pool_drafts
           (channel, shop_id, pool_id, version, operation_id, updated_by, updated_at)
         VALUES (?, ?, ?, 1, ?, 'test_seed', ?)`
      )
      .run(input.channel, input.shopId, input.poolId, `op_map_${input.id}`, input.now);
  }
}

function seedCatalogState(
  sqlite: DatabaseSync,
  input: {
    channel: 'shopee' | 'lazada' | 'tiktok';
    shopId: string;
    itemId: string;
    variantId: string;
    externalSku: string | null;
    title: string;
    price?: number | null;
    stockQuantity?: number | null;
    stockSource?: string | null;
    status?: string;
    changedAt: number;
    observedAt: number;
    completed?: boolean;
    lastSeenRevision?: number;
    retiredAt?: number | null;
  }
) {
  const rev = input.lastSeenRevision ?? 1;
  const completed = input.completed === false ? 0 : 1;
  const nextCursor = completed === 1 ? null : '10';

  sqlite
    .prepare(
      `INSERT INTO inventory_catalog_checkpoints
         (channel, shop_id, revision, next_cursor, completed, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(channel, shop_id) DO UPDATE SET
         revision = excluded.revision,
         next_cursor = excluded.next_cursor,
         completed = excluded.completed,
         updated_at = excluded.updated_at`
    )
    .run(input.channel, input.shopId, rev, nextCursor, completed, input.observedAt);

  const content = JSON.stringify({
    externalItemId: input.itemId,
    externalVariantId: input.variantId,
    externalSku: input.externalSku,
    title: input.title,
    variantName: null,
    price: input.price === undefined ? 50000 : input.price,
    stockQuantity: input.stockQuantity === undefined ? 10 : input.stockQuantity,
    stockSource: input.stockSource === undefined ? 'SHOPEE_AVAILABLE' : input.stockSource,
    status: input.status ?? 'NORMAL',
  });

  sqlite
    .prepare(
      `INSERT INTO inventory_catalog_variants
         (channel, shop_id, item_id, variant_id, content_json, changed_at, last_seen_revision, retired_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(input.channel, input.shopId, input.itemId, input.variantId, content, input.changedAt, rev, input.retiredAt ?? null);
}

describe('R39 SSOT P0: Inventory Authority, Catalog Observation Semantics & Policy Defaults', () => {
  it('TC-SSOT-INV-01: validates observation sources, distinguishes null stock vs valid 0, excludes incomplete & expired snapshots, and exposes multi-pool conflicts fail-closed', async () => {
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const db = createD1(sqlite);
    const now = Date.now();

    // Two pools: Pool North (1001, 2001) vs Pool South (3001) + incomplete shop (1002)
    seedShopAndPool(sqlite, { id: 's1', channel: 'shopee', shopId: '1001', shopName: 'Shopee North', poolId: 'POOL_N', now });
    seedShopAndPool(sqlite, { id: 's2', channel: 'lazada', shopId: '2001', shopName: 'Lazada North', poolId: 'POOL_N', now });
    seedShopAndPool(sqlite, { id: 's3', channel: 'tiktok', shopId: '3001', shopName: 'TikTok South', poolId: 'POOL_S', now });
    seedShopAndPool(sqlite, { id: 's4', channel: 'shopee', shopId: '1002', shopName: 'Shopee Incomplete', poolId: 'POOL_N', now });

    sqlite
      .prepare(
        `INSERT INTO inventory (id, sku, barcode, product_name, shelf_location, stock_quantity, reserved_quantity, min_stock_alert, cost_price, selling_price, updated_at)
         VALUES
           ('inv-zero', 'SKU_TRUE_ZERO', 'SKU_TRUE_ZERO', 'Out of stock valid', 'A-01', 15, 0, 5, 10000, 25000, ?),
           ('inv-null', 'SKU_NULL_QTY', 'SKU_NULL_QTY', 'Missing stock field', 'A-01', 42, 0, 5, 10000, 25000, ?),
           ('inv-src', 'SKU_BAD_SRC', 'SKU_BAD_SRC', 'Bad stockSource', 'A-01', 33, 0, 5, 10000, 25000, ?),
           ('inv-inc', 'SKU_INCOMPLETE', 'SKU_INCOMPLETE', 'Incomplete scan', 'A-01', 19, 0, 5, 10000, 25000, ?),
           ('inv-exp', 'SKU_EXPIRED', 'SKU_EXPIRED', 'Expired observation', 'A-01', 21, 0, 5, 10000, 25000, ?),
           ('inv-pool', 'SKU_MULTI_POOL', 'SKU_MULTI_POOL', 'Cross-pool conflict', 'A-01', 80, 0, 5, 10000, 25000, ?)`
      )
      .run(now, now, now, now, now, now);

    // Valid stockQuantity = 0 with valid source
    seedCatalogState(sqlite, {
      channel: 'shopee',
      shopId: '1001',
      itemId: '101',
      variantId: '1001',
      externalSku: 'SKU_TRUE_ZERO',
      title: 'Zero ok',
      stockQuantity: 0,
      stockSource: 'SHOPEE_AVAILABLE',
      changedAt: now - 300_000,
      observedAt: now - 60_000,
    });
    // stockQuantity = null -> skippedUnknownStockCount
    seedCatalogState(sqlite, {
      channel: 'lazada',
      shopId: '2001',
      itemId: '102',
      variantId: '1002',
      externalSku: 'SKU_NULL_QTY',
      title: 'Null qty',
      stockQuantity: null,
      stockSource: 'LAZADA_REPORTED',
      changedAt: now - 300_000,
      observedAt: now - 60_000,
    });
    // Unknown stockSource -> skippedUnknownStockSourceCount
    seedCatalogState(sqlite, {
      channel: 'lazada',
      shopId: '2001',
      itemId: '103',
      variantId: '1003',
      externalSku: 'SKU_BAD_SRC',
      title: 'Legacy source',
      stockQuantity: 99,
      stockSource: 'UNVERIFIED_SOURCE',
      changedAt: now - 300_000,
      observedAt: now - 60_000,
    });
    // Incomplete scan (completed=0 on shop 1002) -> skippedIncompleteSnapshotVariantsCount
    seedCatalogState(sqlite, {
      channel: 'shopee',
      shopId: '1002',
      itemId: '104',
      variantId: '1004',
      externalSku: 'SKU_INCOMPLETE',
      title: 'Incomplete shop',
      stockQuantity: 5,
      stockSource: 'SHOPEE_AVAILABLE',
      completed: false,
      changedAt: now - 120_000,
      observedAt: now - 60_000,
    });
    // Expired observation (observedAt > 6h ago) -> skippedStaleSnapshotVariantsCount
    sqlite
      .prepare(`INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, environment, created_at, updated_at) VALUES ('s5','shopee','1009','Expired Shop','ACTIVE','live',?,?)`)
      .run(now, now);
    seedCatalogState(sqlite, {
      channel: 'shopee',
      shopId: '1009',
      itemId: '105',
      variantId: '1005',
      externalSku: 'SKU_EXPIRED',
      title: 'Old observation',
      stockQuantity: 2,
      stockSource: 'SHOPEE_AVAILABLE',
      changedAt: now - 8 * 3600_000,
      observedAt: now - 7 * 3600_000,
    });
    // Multi-pool conflict (POOL_N=50 vs POOL_S=70) -> skippedMultiPoolConflictsCount + multiPoolConflicts
    seedCatalogState(sqlite, {
      channel: 'shopee',
      shopId: '1001',
      itemId: '106',
      variantId: '1006',
      externalSku: 'SKU_MULTI_POOL',
      title: 'North Pool',
      stockQuantity: 50,
      stockSource: 'SHOPEE_AVAILABLE',
      changedAt: now - 60_000,
      observedAt: now - 30_000,
    });
    seedCatalogState(sqlite, {
      channel: 'tiktok',
      shopId: '3001',
      itemId: '107',
      variantId: '1007',
      externalSku: 'SKU_MULTI_POOL',
      title: 'South Pool',
      stockQuantity: 70,
      stockSource: 'TIKTOK_SELLER_CENTER_REPORTED',
      changedAt: now - 60_000,
      observedAt: now - 30_000,
    });

    const svc = new MarketplaceStockSyncService();
    const pv = await svc.previewMarketplaceStockSync(db, { nowMs: now });

    assert.equal(pv.updatedCount, 1);
    assert.equal(pv.updates[0].sku, 'SKU_TRUE_ZERO');
    assert.equal(pv.updates[0].targetStock, 0);
    assert.equal(pv.updates[0].observationBasis, 'MARKETPLACE_AVAILABLE_OBSERVATION');
    assert.deepEqual(pv.updates[0].stockSources, ['SHOPEE_AVAILABLE']);
    assert.equal(pv.skippedUnknownStockCount, 1);
    assert.equal(pv.skippedUnknownStockSourceCount, 1);
    assert.equal(pv.skippedIncompleteSnapshotVariantsCount, 1);
    assert.equal(pv.skippedStaleSnapshotVariantsCount, 1);
    assert.equal(pv.skippedMultiPoolConflictsCount, 1);
    assert.equal(pv.multiPoolConflicts.length, 1);
    assert.equal(pv.multiPoolConflicts[0].sku, 'SKU_MULTI_POOL');
    assert.equal(pv.multiPoolConflicts[0].pools.length, 2);
  });

  it('TC-SSOT-INV-02: saveCatalogPage skips unchanged variant writes via catalog_scan_floor while preserving changed_at & fresh preview across unchanged polls', async () => {
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const db = createD1(sqlite);
    const skuMapping = new SkuMappingService();
    const syncSvc = new MarketplaceStockSyncService({ skuMappingService: skuMapping });
    const now = Date.now();
    const t0 = now - 12 * 3600_000;

    seedShopAndPool(sqlite, { id: 's1', channel: 'shopee', shopId: '1001', shopName: 'Shopee 1', now: t0 });
    sqlite
      .prepare(
        `INSERT INTO inventory (id, sku, barcode, product_name, shelf_location, stock_quantity, reserved_quantity, min_stock_alert, cost_price, selling_price, updated_at)
         VALUES ('inv-1', 'SKU_KEEP', 'SKU_KEEP', 'Keep', 'A-01', 100, 0, 5, 10000, 20000, ?)`
      )
      .run(t0);

    // Page 1 at initial sync -> changedCount = 1, last_seen_revision = 1
    const save1 = await skuMapping.saveCatalogPage(
      db,
      {
        channelId: 'shopee',
        shopId: '1001',
        hasMore: false,
        products: [
          {
            externalItemId: '1001',
            externalVariantId: '2001',
            externalSku: 'SKU_KEEP',
            title: 'Keep Item',
            variantName: null,
            price: 20000,
            stockQuantity: 45,
            stockSource: 'SHOPEE_AVAILABLE',
            status: 'NORMAL',
          },
        ],
      },
      { operationId: 'cat_op_1', expectedRevision: 0, cursor: null }
    );
    assert.equal(save1.completed, true);
    assert.equal(save1.changedCount, 1);

    // Backdate changed_at & initial checkpoint timestamp to 12h ago to simulate aging content
    sqlite.prepare(`UPDATE inventory_catalog_variants SET changed_at = ? WHERE item_id = '1001'`).run(t0);
    sqlite.prepare(`UPDATE inventory_catalog_checkpoints SET updated_at = ? WHERE shop_id = '1001'`).run(t0);

    // Repeat identical page now -> changedCount=0, skippedCount=1, changed_at & last_seen_revision stay 1 (0 variant rewrites),
    // while catalog_scan_floor keeps scanStartRevision=1 so item remains fresh at current checkpoint observedAt.
    const save2 = await skuMapping.saveCatalogPage(
      db,
      {
        channelId: 'shopee',
        shopId: '1001',
        hasMore: false,
        products: [
          {
            externalItemId: '1001',
            externalVariantId: '2001',
            externalSku: 'SKU_KEEP',
            title: 'Keep Item',
            variantName: null,
            price: 20000,
            stockQuantity: 45,
            stockSource: 'SHOPEE_AVAILABLE',
            status: 'NORMAL',
          },
        ],
      },
      { operationId: 'cat_op_2', expectedRevision: 1, cursor: null }
    );
    assert.equal(save2.changedCount, 0);
    assert.equal(save2.skippedCount, 1);

    const row = sqlite
      .prepare(`SELECT changed_at, last_seen_revision FROM inventory_catalog_variants WHERE item_id = '1001'`)
      .get() as { changed_at: number; last_seen_revision: number };
    assert.equal(row.changed_at, t0);
    assert.equal(row.last_seen_revision, 1);

    const windows = await skuMapping.getLatestCompletedCatalogScanWindows(db);
    assert.equal(windows.get('shopee\u00001001')?.revision, 2);
    assert.equal(windows.get('shopee\u00001001')?.scanStartRevision, 1);

    // Even though changed_at is 12h old, scan completed now so item is NOT retired and preview treats it as fresh!
    const retired = await skuMapping.retireStaleCatalogVariants(
      db,
      { channel: 'shopee', shopId: '1001', retireMissingFromCompletedScan: true },
      'admin_test'
    );
    assert.equal(retired.retiredCount, 0);

    const pv = await syncSvc.previewMarketplaceStockSync(db, { nowMs: Date.now() });
    assert.equal(pv.updatedCount, 1);
    assert.equal(pv.updates[0].targetStock, 45);
    assert.equal(pv.skippedStaleSnapshotVariantsCount, 0);
  });

  it('TC-SSOT-INV-03: unknown cost/weight/price on new SKU creation never forge 0 values and apply -> partial chunk retry -> rollback works idempotently', async () => {
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const db = createD1(sqlite);
    const ledger = new InventoryLedgerService();
    const syncSvc = new MarketplaceStockSyncService({ ledgerService: ledger });
    const now = Date.now();

    seedShopAndPool(sqlite, { id: 's1', channel: 'tiktok', shopId: '3001', shopName: 'TikTok Main', now });
    seedCatalogState(sqlite, {
      channel: 'tiktok',
      shopId: '3001',
      itemId: '30010',
      variantId: '30011',
      externalSku: 'NEW_UNKNOWN_COST',
      title: 'New Unknown Cost',
      price: 42000,
      stockQuantity: 15,
      stockSource: 'TIKTOK_SELLER_CENTER_REPORTED',
      changedAt: now - 10_000,
      observedAt: now - 5_000,
    });
    seedCatalogState(sqlite, {
      channel: 'tiktok',
      shopId: '3001',
      itemId: '30020',
      variantId: '30021',
      externalSku: 'NEW_UNKNOWN_PRICE',
      title: 'New Unknown Price',
      price: null,
      stockQuantity: 8,
      stockSource: 'TIKTOK_SELLER_CENTER_REPORTED',
      changedAt: now - 10_000,
      observedAt: now - 5_000,
    });

    const pv = await syncSvc.previewMarketplaceStockSync(db, { createMissingSkus: true, nowMs: now });
    assert.equal(pv.createdCount, 2);
    const cCost = pv.creates.find((c) => c.sku === 'NEW_UNKNOWN_COST')!;
    const cPrice = pv.creates.find((c) => c.sku === 'NEW_UNKNOWN_PRICE')!;
    assert.equal(cCost.costPrice, null);
    assert.equal(cCost.costStatus, 'UNKNOWN');
    assert.equal(cCost.weightG, null);
    assert.equal(cCost.sellingPrice, 42000);
    assert.equal(cCost.sellingPriceStatus, 'MARKETPLACE_OBSERVED');
    assert.equal(cCost.shelfLocation, 'UNASSIGNED');
    assert.equal(cPrice.sellingPrice, null);
    assert.equal(cPrice.sellingPriceStatus, 'UNKNOWN');

    const batchId = 'mkt_retry_batch_01';
    const apply1 = await syncSvc.applyMarketplaceStockSync(db, {
      confirmed: true,
      previewToken: pv.previewToken,
      createMissingSkus: true,
      nowMs: now,
      operatorId: 'admin_test',
      batchId,
    });
    assert.equal(apply1.createdCount, 2);

    const prodRow = sqlite
      .prepare(`SELECT weight_g, unit_price, cost_price FROM inventory_products WHERE sku = 'NEW_UNKNOWN_PRICE'`)
      .get() as { weight_g: number | null; unit_price: number; cost_price: number };
    assert.equal(prodRow.weight_g, null);

    // Retry same batchId at ledger writer level verifies idempotency_key replay -> replayedCount = 2, no duplicate writes
    const loadedPolicy = await loadInventoryDefaultsPolicy(db);
    const replayRes = await ledger.applyMarketplaceReconciliationBatch(db, {
      batchId,
      operatorId: 'admin_test',
      policy: loadedPolicy.policy,
      updates: [],
      creates: pv.creates.map((c) => ({
        sku: c.sku,
        productName: c.productName,
        targetStock: c.targetStock,
        sellingPrice: c.sellingPrice,
      })),
    });
    assert.equal(replayRes.replayedCount, 2);
    assert.equal(replayRes.createdAppliedCount, 0);

    // Rollback restores created/updated SKUs cleanly
    const rb = await ledger.rollbackBulkAdjust(db, batchId, 'admin_test');
    assert.equal(rb.rolledBackCount, 2);
  });

  it('TC-SSOT-INV-04: CAS rejects concurrent inventory writes with 409 and reservation floor is enforced atomically', async () => {
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const db = createD1(sqlite);
    const ledger = new InventoryLedgerService();
    const syncSvc = new MarketplaceStockSyncService({ ledgerService: ledger });
    const now = Date.now();

    seedShopAndPool(sqlite, { id: 's1', channel: 'shopee', shopId: '1001', shopName: 'Shopee 1', now });
    sqlite
      .prepare(
        `INSERT INTO inventory (id, sku, barcode, product_name, shelf_location, stock_quantity, reserved_quantity, min_stock_alert, cost_price, selling_price, updated_at)
         VALUES ('inv-1', 'SKU_CAS', 'SKU_CAS', 'CAS Product', 'A-01', 50, 12, 5, 10000, 20000, ?)`
      )
      .run(now);
    seedCatalogState(sqlite, {
      channel: 'shopee',
      shopId: '1001',
      itemId: '101',
      variantId: '1001',
      externalSku: 'SKU_CAS',
      title: 'CAS',
      stockQuantity: 25,
      changedAt: now - 10_000,
      observedAt: now - 5_000,
    });

    const pv = await syncSvc.previewMarketplaceStockSync(db, { nowMs: now });
    // Concurrent stock change invalidates stale preview token cleanly with 409 PREVIEW_STALE
    sqlite.prepare(`UPDATE inventory SET stock_quantity = 48, updated_at = ? WHERE sku = 'SKU_CAS'`).run(now + 1000);

    await assert.rejects(
      () =>
        syncSvc.applyMarketplaceStockSync(db, {
          confirmed: true,
          previewToken: pv.previewToken,
          nowMs: now,
          operatorId: 'admin_test',
        }),
      (err: unknown) => err instanceof InventoryLedgerError && err.httpStatus === 409 && err.code === 'PREVIEW_STALE'
    );

    // Direct ledger batch with stale expectedUpdatedAt enforces SQL CAS 409 CONCURRENT_MODIFICATION
    const loadedPolicy = await loadInventoryDefaultsPolicy(db);
    await assert.rejects(
      () =>
        ledger.applyMarketplaceReconciliationBatch(db, {
          batchId: 'mkt_cas_direct',
          operatorId: 'admin_test',
          policy: loadedPolicy.policy,
          updates: [
            {
              sku: 'SKU_CAS',
              currentStock: 48,
              reservedQuantity: 12,
              targetStock: 25,
              delta: -23,
              expectedUpdatedAt: now, // stale compared to now + 1000
            },
          ],
          creates: [],
        }),
      (err: unknown) => err instanceof InventoryLedgerError && err.httpStatus === 409 && err.code === 'INVENTORY_CONFLICT'
    );

    // Reservation floor enforcement: cannot set targetStock below live reserved_quantity (48 -> 15 when reserved=18)
    sqlite.prepare(`UPDATE inventory SET reserved_quantity = 18 WHERE sku = 'SKU_CAS'`).run();
    await assert.rejects(
      () =>
        ledger.applyMarketplaceReconciliationBatch(db, {
          batchId: 'mkt_floor_test',
          operatorId: 'admin_test',
          policy: loadedPolicy.policy,
          updates: [
            {
              sku: 'SKU_CAS',
              currentStock: 48,
              reservedQuantity: 12,
              targetStock: 15,
              delta: -33,
              expectedUpdatedAt: now + 1000,
            },
          ],
          creates: [],
        }),
      (err: unknown) => err instanceof InventoryLedgerError && err.httpStatus === 409
    );
  });

  it('TC-SSOT-INV-05: configurable inventory_defaults_policy_json drives shelf/minStock/ROP defaults and rejects invalid policies fail-closed', async () => {
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const db = createD1(sqlite);
    const ledger = new InventoryLedgerService();
    const syncSvc = new MarketplaceStockSyncService({ ledgerService: ledger });
    const now = Date.now();

    const bad = validateInventoryDefaultsPolicy({ minStockAlert: -5, marketplaceUnassignedShelfLocation: '' });
    assert.equal(bad.ok, false);

    const customPolicy = {
      manualProductShelfLocation: 'KHO-CHINH-B2',
      marketplaceUnassignedShelfLocation: 'CHO-PHAN-LOAI',
      minStockAlert: 18,
      leadTimeDays: 14,
      safetyBuffer: 9,
      maxObservationAgeMs: 4 * 3600_000,
      freshWindowMs: 30 * 60_000,
      catalogStaleMs: 2 * 3600_000,
    };
    sqlite
      .prepare(`INSERT INTO system_auth_settings (key, value, updated_at) VALUES (?, ?, ?)`)
      .run(INVENTORY_DEFAULTS_POLICY_SETTINGS_KEY, JSON.stringify(customPolicy), now);

    const loaded = await loadInventoryDefaultsPolicy(db);
    assert.equal(loaded.provenance, 'SYSTEM_SETTINGS');
    assert.equal(loaded.policy.marketplaceUnassignedShelfLocation, 'CHO-PHAN-LOAI');

    const upserted = await ledger.upsertProduct(db, {
      sku: 'SKU_POLICY_MANUAL',
      productName: 'Policy Driven Manual',
      costPrice: 15000,
      sellingPrice: 35000,
      stockQuantity: 10,
      operatorId: 'admin_test',
    });
    assert.equal(upserted.success, true);

    const invRow = sqlite
      .prepare(`SELECT shelf_location, min_stock_alert FROM inventory WHERE sku = 'SKU_POLICY_MANUAL'`)
      .get() as { shelf_location: string; min_stock_alert: number };
    assert.equal(invRow.shelf_location, 'KHO-CHINH-B2');
    assert.equal(invRow.min_stock_alert, 18);

    const rop = await ledger.getRopWarnings(db);
    const targetRop = rop.find((r) => r.sku === 'SKU_POLICY_MANUAL');
    assert.ok(targetRop);
    assert.equal(targetRop.leadTimeDays, 14);
    assert.equal(targetRop.safetyBuffer, 9);

    seedShopAndPool(sqlite, { id: 's1', channel: 'shopee', shopId: '1001', shopName: 'Shopee 1', now });
    seedCatalogState(sqlite, {
      channel: 'shopee',
      shopId: '1001',
      itemId: '101',
      variantId: '1001',
      externalSku: 'SKU_POLICY_MKT',
      title: 'Policy Mkt',
      stockQuantity: 12,
      changedAt: now - 10_000,
      observedAt: now - 5_000,
    });
    const pv = await syncSvc.previewMarketplaceStockSync(db, { createMissingSkus: true, nowMs: now });
    assert.equal(pv.defaultsPolicyProvenance, 'SYSTEM_SETTINGS');
    assert.equal(pv.creates[0].shelfLocation, 'CHO-PHAN-LOAI');
  });

  it('TC-SSOT-INV-06: AnalyticsService.batchUpdateSkuCostPrices writes solely through InventoryLedgerService and audits FINANCE_SKU_COST_UPDATED cleanly', async () => {
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const db = createD1(sqlite);
    const ledger = new InventoryLedgerService();
    const analyticsSvc = new AnalyticsService(undefined, ledger);
    const now = Date.now();

    sqlite
      .prepare(
        `INSERT INTO inventory (id, sku, barcode, product_name, shelf_location, stock_quantity, reserved_quantity, min_stock_alert, cost_price, selling_price, updated_at)
         VALUES ('inv-1', 'SKU_COST_1', 'SKU_COST_1', 'Cost Item', 'A-01', 25, 0, 5, 10000, 50000, ?)`
      )
      .run(now);
    sqlite
      .prepare(
        `INSERT INTO inventory_products (id, sku, parent_sku, variant_name, category_tag, status, unit_price, cost_price, weight_g, lead_time_days, safety_buffer, updated_at)
         VALUES ('prod-1', 'SKU_COST_1', NULL, NULL, NULL, 'ACTIVE', 50000, 10000, NULL, 7, 5, ?)`
      )
      .run(now);

    const res = await analyticsSvc.batchUpdateSkuCostPrices(
      db,
      [{ sku: 'SKU_COST_1', costPrice: 27500 }],
      'admin_cost_editor'
    );
    assert.equal(res.updatedCount, 1);

    const inv = sqlite.prepare(`SELECT cost_price FROM inventory WHERE sku = 'SKU_COST_1'`).get() as { cost_price: number };
    const prod = sqlite.prepare(`SELECT cost_price FROM inventory_products WHERE sku = 'SKU_COST_1'`).get() as { cost_price: number };
    const audit = sqlite
      .prepare(`SELECT action, operator_id, target_id FROM audit_logs WHERE target_id = 'SKU_COST_1'`)
      .get() as { action: string; operator_id: string; target_id: string };
    assert.equal(inv.cost_price, 27500);
    assert.equal(prod.cost_price, 27500);
    assert.equal(audit.action, 'FINANCE_SKU_COST_UPDATED');
    assert.equal(audit.operator_id, 'admin_cost_editor');

    await assert.rejects(
      () => analyticsSvc.batchUpdateSkuCostPrices(db, [], 'admin_cost_editor'),
      (err: unknown) => err instanceof AnalyticsError && (err as any).httpStatus === 400
    );
  });

  it('TC-SSOT-INV-07: CronReconcilerService surfaces catalog refresh errors visibly without swallowing them and never overwrites physical stock', async () => {
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const db = createD1(sqlite);
    const bucket = createR2();
    const now = Date.now();

    const encSec = await encryptSecret('sec_p1', MASTER_KEY);
    const encTok = await encryptSecret('tok_1', MASTER_KEY);

    sqlite
      .prepare(
        `INSERT INTO shops (id, channel, shop_id, shop_name, partner_id, partner_key, access_token, refresh_token, token_expire_at, app_category, auth_status, environment, sync_orders, created_at, updated_at)
         VALUES ('s1', 'shopee', '1001', 'Shopee FailCat', 'PID', ?, ?, ?, ?, 'inhouse', 'ACTIVE', 'live', 1, ?, ?)`
      )
      .run(encSec, encTok, encTok, now + 3600_000, now, now);
    sqlite
      .prepare(
        `INSERT INTO inventory (id, sku, barcode, product_name, shelf_location, stock_quantity, reserved_quantity, min_stock_alert, cost_price, selling_price, updated_at)
         VALUES ('inv-1', 'SKU_KEEP_PHYSICAL', 'SKU_KEEP_PHYSICAL', 'Keep Phys', 'A-01', 999, 0, 5, 10000, 20000, ?)`
      )
      .run(now);
    sqlite
      .prepare(
        `INSERT INTO inventory_catalog_checkpoints (channel, shop_id, revision, next_cursor, completed, updated_at)
         VALUES ('shopee', '1001', 1, NULL, 1, ?)`
      )
      .run(now - 8 * 3600_000);

    const reg = new ConnectorRegistry();
    reg.register({
      manifest: { channelId: 'shopee', displayName: 'Shopee', supportsOrders: true, supportsCatalog: true } as any,
      async fetchOrders() {
        return { orders: [], hasMore: false };
      },
      async fetchProducts() {
        throw new Error('SHOPEE_CATALOG_RATE_LIMIT');
      },
    } as any);

    const cron = new CronReconcilerService(new WebhookIngestionService());
    const report = await cron.runCycle({
      db,
      bucket,
      registry: reg,
      masterEncryptionKey: MASTER_KEY,
    });

    assert.equal(report.catalogErrorCount, 1);
    assert.equal(report.outcomes[0].catalogSyncError, 'SHOPEE_CATALOG_RATE_LIMIT');

    const row = sqlite.prepare(`SELECT stock_quantity FROM inventory WHERE sku = 'SKU_KEEP_PHYSICAL'`).get() as {
      stock_quantity: number;
    };
    assert.equal(row.stock_quantity, 999);
  });

  it('TC-SSOT-GPT-P0-1: matching SHOPEE_AVAILABLE (80 == physical 100 - reserved 20) triggers ZERO physical mutation; shrinkage and 0-available floor compute physical = available + reserved', async () => {
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const db = createD1(sqlite);
    const now = Date.now();

    seedShopAndPool(sqlite, {
      id: 's-p0-1',
      channel: 'shopee',
      shopId: '1001',
      shopName: 'Shopee P0-1',
      poolId: 'POOL_1',
      now,
    });
    seedShopAndPool(sqlite, {
      id: 's-p0-1b',
      channel: 'tiktok',
      shopId: '3001',
      shopName: 'TikTok Pool 2',
      poolId: 'POOL_2',
      now,
    });

    sqlite
      .prepare(
        `INSERT INTO inventory (id, sku, barcode, product_name, shelf_location, stock_quantity, reserved_quantity, min_stock_alert, cost_price, selling_price, updated_at)
         VALUES
           ('inv-match', 'SKU_AVAIL_MATCH', 'SKU_AVAIL_MATCH', 'Avail Match', 'A-01', 100, 20, 10, 30000, 60000, ?),
           ('inv-shrink', 'SKU_AVAIL_SHRINK', 'SKU_AVAIL_SHRINK', 'Avail Shrink', 'A-01', 100, 20, 10, 30000, 60000, ?),
           ('inv-zero', 'SKU_AVAIL_ZERO', 'SKU_AVAIL_ZERO', 'Avail Zero', 'A-01', 25, 20, 10, 30000, 60000, ?),
           ('inv-multi', 'SKU_MULTI_ALLOC', 'SKU_MULTI_ALLOC', 'Multi Alloc', 'A-01', 90, 10, 10, 30000, 60000, ?)`
      )
      .run(now - 60_000, now - 60_000, now - 60_000, now - 60_000);

    seedCatalogState(sqlite, {
      channel: 'shopee',
      shopId: '1001',
      itemId: 'item_m1',
      variantId: 'var_m1',
      externalSku: 'SKU_AVAIL_MATCH',
      title: 'Avail Match',
      stockQuantity: 80,
      stockSource: 'SHOPEE_AVAILABLE',
      changedAt: now,
      observedAt: now,
    });
    seedCatalogState(sqlite, {
      channel: 'shopee',
      shopId: '1001',
      itemId: 'item_s1',
      variantId: 'var_s1',
      externalSku: 'SKU_AVAIL_SHRINK',
      title: 'Avail Shrink',
      stockQuantity: 60,
      stockSource: 'SHOPEE_AVAILABLE',
      changedAt: now,
      observedAt: now,
    });
    seedCatalogState(sqlite, {
      channel: 'shopee',
      shopId: '1001',
      itemId: 'item_z1',
      variantId: 'var_z1',
      externalSku: 'SKU_AVAIL_ZERO',
      title: 'Avail Zero',
      stockQuantity: 0,
      stockSource: 'SHOPEE_AVAILABLE',
      changedAt: now,
      observedAt: now,
    });
    // Multi-pool SKU & combo variant must never auto-mutate physical stock
    seedCatalogState(sqlite, {
      channel: 'shopee',
      shopId: '1001',
      itemId: 'item_mp1',
      variantId: 'var_mp1',
      externalSku: 'SKU_MULTI_ALLOC',
      title: 'Multi Alloc P1',
      stockQuantity: 50,
      stockSource: 'SHOPEE_AVAILABLE',
      changedAt: now,
      observedAt: now,
    });
    seedCatalogState(sqlite, {
      channel: 'tiktok',
      shopId: '3001',
      itemId: 'item_mp2',
      variantId: 'var_mp2',
      externalSku: 'SKU_MULTI_ALLOC',
      title: 'Multi Alloc P2',
      stockQuantity: 70,
      stockSource: 'TIKTOK_SELLER_CENTER_REPORTED',
      changedAt: now,
      observedAt: now,
    });
    seedCatalogState(sqlite, {
      channel: 'shopee',
      shopId: '1001',
      itemId: 'item_cmb1',
      variantId: 'var_cmb1',
      externalSku: 'COMBO_BOX_X2',
      title: 'Combo X2',
      stockQuantity: 15,
      stockSource: 'SHOPEE_AVAILABLE',
      changedAt: now,
      observedAt: now,
    });
    sqlite
      .prepare(
        `INSERT INTO inventory_variant_recipe_versions (id, channel, shop_id, item_id, variant_id, version, operation_id, created_by, created_at)
         VALUES ('rec_cmb', 'shopee', '1001', 'item_cmb1', 'var_cmb1', 1, 'op_cmb_1', 'op1', ?)`
      )
      .run(now);
    sqlite
      .prepare(
        `INSERT INTO inventory_active_recipe_versions (channel, shop_id, item_id, variant_id, recipe_version_id)
         VALUES ('shopee', '1001', 'item_cmb1', 'var_cmb1', 'rec_cmb')`
      )
      .run();
    sqlite
      .prepare(
        `INSERT INTO inventory_variant_recipe_components (recipe_version_id, master_sku, quantity)
         VALUES ('rec_cmb', 'SKU_AVAIL_MATCH', 2)`
      )
      .run();

    const svc = new MarketplaceStockSyncService();
    const pv = await svc.previewMarketplaceStockSync(db, { createMissingSkus: false, nowMs: now });

    // SKU_AVAIL_MATCH: physical 100, reserved 20 -> available 80 == SHOPEE_AVAILABLE 80 -> unchanged (0 physical delta!)
    assert.equal(pv.unchangedCount, 1);
    assert.equal(pv.skippedComboVariantsCount, 1);
    assert.equal(pv.skippedMultiPoolConflictsCount, 1);
    assert.equal(pv.updates.find((u) => u.sku === 'SKU_AVAIL_MATCH'), undefined);

    const shrink = pv.updates.find((u) => u.sku === 'SKU_AVAIL_SHRINK');
    assert.ok(shrink);
    assert.equal(shrink.targetStock, 80); // 60 available + 20 reserved
    assert.equal(shrink.delta, -20);

    const zeroAvail = pv.updates.find((u) => u.sku === 'SKU_AVAIL_ZERO');
    assert.ok(zeroAvail);
    assert.equal(zeroAvail.targetStock, 20); // 0 available + 20 reserved floor
    assert.equal(zeroAvail.delta, -5);

    const applyRes = await svc.applyMarketplaceStockSync(db, {
      confirmed: true,
      previewToken: pv.previewToken,
      createMissingSkus: false,
      nowMs: now,
      operatorId: 'op_p01',
    });
    assert.equal(applyRes.updatedCount, 2);

    const matchAfter = sqlite
      .prepare(`SELECT stock_quantity, reserved_quantity FROM inventory WHERE sku = 'SKU_AVAIL_MATCH'`)
      .get() as { stock_quantity: number; reserved_quantity: number };
    assert.equal(matchAfter.stock_quantity, 100);
    assert.equal(matchAfter.reserved_quantity, 20);

    const shrinkAfter = sqlite
      .prepare(`SELECT stock_quantity, reserved_quantity FROM inventory WHERE sku = 'SKU_AVAIL_SHRINK'`)
      .get() as { stock_quantity: number; reserved_quantity: number };
    assert.equal(shrinkAfter.stock_quantity, 80);
    assert.equal(shrinkAfter.stock_quantity - shrinkAfter.reserved_quantity, 60);
  });

  it('TC-SSOT-GPT-P0-2: canonical maxObservationAgeMs/freshWindowMs policy is strict upper bound and future observedAt is rejected fail-closed', async () => {
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const db = createD1(sqlite);
    const now = Date.now();

    seedShopAndPool(sqlite, { id: 's-p0-2', channel: 'shopee', shopId: '1001', shopName: 'Shopee P0-2', now });
    sqlite
      .prepare(
        `INSERT INTO inventory (id, sku, barcode, product_name, shelf_location, stock_quantity, reserved_quantity, min_stock_alert, cost_price, selling_price, updated_at)
         VALUES ('inv-age', 'SKU_AGE', 'SKU_AGE', 'Aged', 'A-01', 50, 0, 10, 10000, 20000, ?)`
      )
      .run(now - 25 * 3600_000);

    // 24h old checkpoint -> beyond default 6h policy
    seedCatalogState(sqlite, {
      channel: 'shopee',
      shopId: '1001',
      itemId: 'item_a1',
      variantId: 'var_a1',
      externalSku: 'SKU_AGE',
      title: 'Aged SKU',
      stockQuantity: 30,
      stockSource: 'SHOPEE_AVAILABLE',
      changedAt: now - 24 * 3600_000,
      observedAt: now - 24 * 3600_000,
    });

    const svc = new MarketplaceStockSyncService();
    const pvDefault = await svc.previewMarketplaceStockSync(db, { nowMs: now });
    assert.equal(pvDefault.updatedCount, 0);
    assert.equal(pvDefault.skippedStaleSnapshotVariantsCount, 1);

    // Client override exceeding canonical 6h upper bound MUST fail closed with 400 INVALID_FRESHNESS_OVERRIDE
    await assert.rejects(
      () => svc.previewMarketplaceStockSync(db, { nowMs: now, maxObservationAgeMs: 48 * 3600_000 }),
      (err: unknown) => err instanceof InventoryLedgerError && err.code === 'INVALID_FRESHNESS_OVERRIDE' && err.httpStatus === 400
    );
    await assert.rejects(
      () => svc.previewMarketplaceStockSync(db, { nowMs: now, freshWindowMs: 2 * 3600_000 }),
      (err: unknown) => err instanceof InventoryLedgerError && err.code === 'INVALID_FRESHNESS_OVERRIDE' && err.httpStatus === 400
    );

    // Tightening override IS allowed and excludes 2h-old data
    sqlite.prepare(`UPDATE inventory_catalog_checkpoints SET updated_at = ? WHERE shop_id = '1001'`).run(now - 2 * 3600_000);
    const pvTight = await svc.previewMarketplaceStockSync(db, { nowMs: now, maxObservationAgeMs: 3600_000 });
    assert.equal(pvTight.updatedCount, 0);
    assert.equal(pvTight.skippedStaleSnapshotVariantsCount, 1);

    // Future checkpoint timestamp (> now + 5m) MUST be excluded fail-closed
    sqlite.prepare(`UPDATE inventory_catalog_checkpoints SET updated_at = ? WHERE shop_id = '1001'`).run(now + 20 * 60_000);
    const pvFuture = await svc.previewMarketplaceStockSync(db, { nowMs: now });
    assert.equal(pvFuture.updatedCount, 0);
    assert.equal(pvFuture.skippedStaleSnapshotVariantsCount, 1);
  });

  it('TC-SSOT-GPT-P0-3: missing checkpoint or NULL last_seen_revision is excluded fail-closed, and >500 page receipts do not starve later shops', async () => {
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const db = createD1(sqlite);
    const now = Date.now();

    seedShopAndPool(sqlite, { id: 's-1', channel: 'shopee', shopId: '1001', shopName: 'Shop 1001', poolId: 'P1', now });
    seedShopAndPool(sqlite, { id: 's-2', channel: 'lazada', shopId: '2001', shopName: 'Shop 2001', poolId: 'P2', now });

    sqlite
      .prepare(
        `INSERT INTO inventory (id, sku, barcode, product_name, shelf_location, stock_quantity, reserved_quantity, min_stock_alert, cost_price, selling_price, updated_at)
         VALUES
           ('inv-nocp', 'SKU_NO_CP', 'SKU_NO_CP', 'No CP', 'A-01', 100, 0, 10, 10000, 20000, ?),
           ('inv-nullrev', 'SKU_NULL_REV', 'SKU_NULL_REV', 'Null Rev', 'A-01', 100, 0, 10, 10000, 20000, ?),
           ('inv-lzd', 'SKU_LZD_501', 'SKU_LZD_501', 'Lazada >500', 'A-01', 100, 0, 10, 10000, 20000, ?)`
      )
      .run(now - 60_000, now - 60_000, now - 60_000);

    // 1. Orphaned variant WITHOUT inventory_catalog_checkpoints row for shop 1001
    sqlite
      .prepare(
        `INSERT INTO inventory_catalog_variants (channel, shop_id, item_id, variant_id, content_json, changed_at, last_seen_revision, retired_at)
         VALUES ('shopee', '1001', 'i_ncp', 'v_ncp', ?, ?, 1, NULL)`
      )
      .run(
        JSON.stringify({
          externalItemId: 'i_ncp',
          externalVariantId: 'v_ncp',
          externalSku: 'SKU_NO_CP',
          title: 'No CP',
          stockQuantity: 40,
          stockSource: 'SHOPEE_AVAILABLE',
          status: 'NORMAL',
        }),
        now
      );

    // 2. Shop 2001 completed scan revision 3 (after >520 receipts in shop 1001) + NULL last_seen_revision variant
    const insRec = sqlite.prepare(
      `INSERT INTO inventory_catalog_page_receipts
         (channel, shop_id, operation_id, revision, payload_sha256, next_cursor, completed, variant_count, created_at)
       VALUES (?, ?, ?, ?, ?, NULL, 1, 10, ?)`
    );
    const sha64 = 'a'.repeat(64);
    for (let rev = 1; rev <= 520; rev++) {
      insRec.run('shopee', '1001', `op_1001_${rev}`, rev, sha64, now - (600 - rev) * 1000);
    }
    insRec.run('lazada', '2001', 'op_2001_1', 1, sha64, now - 10_000);
    insRec.run('lazada', '2001', 'op_2001_2', 2, sha64, now - 5_000);
    insRec.run('lazada', '2001', 'op_2001_3', 3, sha64, now - 1_000);

    sqlite
      .prepare(
        `INSERT INTO inventory_catalog_checkpoints (channel, shop_id, revision, next_cursor, completed, updated_at)
         VALUES ('lazada', '2001', 3, NULL, 1, ?)`
      )
      .run(now - 1_000);

    // Fresh variant from rev=3 on 2001 -> must be included
    sqlite
      .prepare(
        `INSERT INTO inventory_catalog_variants (channel, shop_id, item_id, variant_id, content_json, changed_at, last_seen_revision, retired_at)
         VALUES ('lazada', '2001', 'i_lzd_ok', 'v_lzd_ok', ?, ?, 3, NULL)`
      )
      .run(
        JSON.stringify({
          externalItemId: 'i_lzd_ok',
          externalVariantId: 'v_lzd_ok',
          externalSku: 'SKU_LZD_501',
          title: 'LZD Fresh',
          stockQuantity: 55,
          stockSource: 'LAZADA_REPORTED',
          status: 'active',
        }),
        now
      );

    // Legacy NULL last_seen_revision variant on 2001 -> must NOT pass through!
    sqlite
      .prepare(
        `INSERT INTO inventory_catalog_variants (channel, shop_id, item_id, variant_id, content_json, changed_at, last_seen_revision, retired_at)
         VALUES ('lazada', '2001', 'i_lzd_null', 'v_lzd_null', ?, ?, NULL, NULL)`
      )
      .run(
        JSON.stringify({
          externalItemId: 'i_lzd_null',
          externalVariantId: 'v_lzd_null',
          externalSku: 'SKU_NULL_REV',
          title: 'Null Rev',
          stockQuantity: 10,
          stockSource: 'LAZADA_REPORTED',
          status: 'active',
        }),
        now
      );

    const skuMapping = new SkuMappingService();
    const windows = await skuMapping.getLatestCompletedCatalogScanWindows(db);
    assert.equal(windows.get('lazada\u00002001')?.scanStartRevision, 3, 'Shop 2001 must not be starved by >500 receipts on shop 1001');

    const svc = new MarketplaceStockSyncService({ skuMappingService: skuMapping });
    const pv = await svc.previewMarketplaceStockSync(db, { nowMs: now });
    assert.equal(pv.skippedIncompleteSnapshotVariantsCount, 1); // SKU_NO_CP missing checkpoint
    assert.equal(pv.skippedStaleVariantsCount, 1); // SKU_NULL_REV NULL revision
    assert.equal(pv.updatedCount, 1);
    assert.equal(pv.updates[0].sku, 'SKU_LZD_501');
    assert.equal(pv.updates[0].targetStock, 55);
  });

  it('TC-SSOT-GPT-P1-2/3/4: malformed persisted policy blocks apply, post-commit recipe activation failure surfaces explicitly, and verified zero cost is distinct from unknown across preview & finance', async () => {
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const db = createD1(sqlite);
    const now = Date.now();

    seedShopAndPool(sqlite, { id: 's-p1', channel: 'shopee', shopId: '1001', shopName: 'Shop P1', now });
    sqlite
      .prepare(
        `INSERT INTO inventory (id, sku, barcode, product_name, shelf_location, stock_quantity, reserved_quantity, min_stock_alert, cost_price, selling_price, updated_at)
         VALUES ('inv-v0', 'SKU_VERIFIED_ZERO', 'SKU_VERIFIED_ZERO', 'Verified 0', 'A-01', 10, 0, 5, 1000, 20000, ?)`
      )
      .run(now - 60_000);
    sqlite
      .prepare(
        `INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at)
         VALUES ('ord_v0', '1001', 'ORD_V0_1', 'shopee', 'COMPLETED', 'DA_GIAO_HANG', 20000, 'VND', ?, ?)`
      )
      .run(now, now);
    sqlite
      .prepare(
        `INSERT INTO order_items (id, order_id, order_sn, sku, item_name, quantity, price, created_at)
         VALUES ('oi_v0', 'ord_v0', 'ORD_V0_1', 'SKU_VERIFIED_ZERO', 'Verified 0', 1, 20000, ?)`
      )
      .run(now);

    // Verify P1-4: explicit 0 cost update marks VERIFIED_ZERO, whereas uninitialized 0 cost SKU stays UNKNOWN
    const ledger = new InventoryLedgerService();
    const analyticsSvc = new AnalyticsService(undefined, ledger);
    await analyticsSvc.batchUpdateSkuCostPrices(
      db,
      [{ sku: 'SKU_VERIFIED_ZERO', costPrice: 0 }],
      'admin_p1_4'
    );

    const missingAfterVerifiedZero = await analyticsSvc.getMissingCogsSkus(db, { scopeShopIds: null, preset: '30d', now });
    assert.equal(missingAfterVerifiedZero.summary.missingCostSkusCount, 0);

    seedCatalogState(sqlite, {
      channel: 'shopee',
      shopId: '1001',
      itemId: 'i_v0',
      variantId: 'v_v0',
      externalSku: 'SKU_VERIFIED_ZERO',
      title: 'Verified 0',
      stockQuantity: 15,
      stockSource: 'SHOPEE_AVAILABLE',
      changedAt: now,
      observedAt: now,
    });
    seedCatalogState(sqlite, {
      channel: 'shopee',
      shopId: '1001',
      itemId: 'i_newu',
      variantId: 'v_newu',
      externalSku: 'SKU_NEW_UNK',
      title: 'New Unknown Cost',
      stockQuantity: 12,
      stockSource: 'SHOPEE_AVAILABLE',
      changedAt: now,
      observedAt: now,
    });

    // Malformed persisted policy -> preview exposes defaultsPolicyInvalid + warning; apply rejects 409 fail-closed
    sqlite
      .prepare(`INSERT INTO system_auth_settings (key, value, updated_at) VALUES (?, '{invalid-json', ?)`)
      .run(INVENTORY_DEFAULTS_POLICY_SETTINGS_KEY, now);

    const syncSvc = new MarketplaceStockSyncService({ ledgerService: ledger });
    const badPv = await syncSvc.previewMarketplaceStockSync(db, { nowMs: now });
    assert.equal((badPv as any).defaultsPolicyInvalid, true);
    assert.ok((badPv as any).defaultsPolicyWarning);
    assert.equal(badPv.updates.find((u) => u.sku === 'SKU_VERIFIED_ZERO')?.costStatus, 'VERIFIED_ZERO');
    assert.equal(badPv.creates.find((c) => c.sku === 'SKU_NEW_UNK')?.costStatus, 'UNKNOWN');

    await assert.rejects(
      () =>
        syncSvc.applyMarketplaceStockSync(db, {
          confirmed: true,
          previewToken: badPv.previewToken,
          nowMs: now,
          operatorId: 'op_p1',
        }),
      (err: unknown) => err instanceof InventoryLedgerError && err.code === 'INVALID_INVENTORY_POLICY' && err.httpStatus === 409
    );

    // Clear bad policy -> test P1-3 partial recipe activation failure surfacing
    sqlite.prepare(`DELETE FROM system_auth_settings WHERE key = ?`).run(INVENTORY_DEFAULTS_POLICY_SETTINGS_KEY);
    const cleanPv = await syncSvc.previewMarketplaceStockSync(db, { nowMs: now });
    const failingMappingSvc = {
      async getLatestCompletedCatalogScanWindows(d: any) {
        return new SkuMappingService().getLatestCompletedCatalogScanWindows(d);
      },
      async autoActivateExactCatalogMappings() {
        throw new Error('RECIPE_ACTIVATION_IO_FAIL');
      },
    } as any;

    const partialRes = (await syncSvc.applyMarketplaceStockSync(db, {
      confirmed: true,
      previewToken: cleanPv.previewToken,
      nowMs: now,
      operatorId: 'op_p1',
      skuMappingService: failingMappingSvc,
    })) as any;

    assert.equal(partialRes.createdCount, 1);
    assert.equal(partialRes.partialFailure, true);
    assert.equal(partialRes.partialStatus, 'COMMITTED_RECIPE_ACTIVATION_PARTIAL_FAILURE');
    assert.equal(partialRes.recipeActivationFailures.length, 1);
  });

  it('TC-SSOT-GPT2-01: concurrent cost provenance updates across distinct and same SKUs never drop verified-zero state or leave torn state', async () => {
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const rawDb = createD1(sqlite);
    // Serialize single-writer SQLite BEGIN..COMMIT batches cleanly (like D1's single-actor write queue) while allowing async read interleaving.
    let batchChain: Promise<unknown> = Promise.resolve();
    const db = {
      prepare: (sql: string) => rawDb.prepare(sql),
      batch: (stmts: any[]) => {
        const next = batchChain.then(() => rawDb.batch(stmts));
        batchChain = next.catch(() => {});
        return next;
      },
    } as any;
    const ledger = new InventoryLedgerService();
    const analyticsSvc = new AnalyticsService(undefined, ledger);
    const now = Date.now();

    sqlite
      .prepare(
        `INSERT INTO inventory (id, sku, barcode, product_name, shelf_location, stock_quantity, reserved_quantity, min_stock_alert, cost_price, selling_price, updated_at)
         VALUES
           ('inv-ca', 'SKU_CONC_A', 'SKU_CONC_A', 'Conc A', 'A-01', 10, 0, 5, 15000, 30000, ?),
           ('inv-cb', 'SKU_CONC_B', 'SKU_CONC_B', 'Conc B', 'A-01', 10, 0, 5, 16000, 30000, ?),
           ('inv-cc', 'SKU_CONC_C', 'SKU_CONC_C', 'Conc C', 'A-01', 10, 0, 5, 17000, 30000, ?),
           ('inv-cs', 'SKU_CONC_SAME', 'SKU_CONC_SAME', 'Conc Same', 'A-01', 10, 0, 5, 12000, 30000, ?)`
      )
      .run(now - 5000, now - 5000, now - 5000, now - 5000);
    sqlite
      .prepare(
        `INSERT INTO inventory_products (id, sku, status, unit_price, cost_price, lead_time_days, safety_buffer, updated_at)
         VALUES
           ('prod-ca', 'SKU_CONC_A', 'ACTIVE', 30000, 15000, 7, 5, ?),
           ('prod-cb', 'SKU_CONC_B', 'ACTIVE', 30000, 16000, 7, 5, ?),
           ('prod-cc', 'SKU_CONC_C', 'ACTIVE', 30000, 17000, 7, 5, ?),
           ('prod-cs', 'SKU_CONC_SAME', 'ACTIVE', 30000, 12000, 7, 5, ?)`
      )
      .run(now - 5000, now - 5000, now - 5000, now - 5000);

    // 1. Concurrent distinct-SKU VERIFIED_ZERO updates through BOTH batchUpdateSkuCostPrices and updateVerifiedZeroCostSkus
    await Promise.all([
      analyticsSvc.batchUpdateSkuCostPrices(db, [{ sku: 'SKU_CONC_A', costPrice: 0 }], 'op_a'),
      analyticsSvc.batchUpdateSkuCostPrices(db, [{ sku: 'SKU_CONC_B', costPrice: 0 }], 'op_b'),
      updateVerifiedZeroCostSkus(db, [{ sku: 'SKU_CONC_C', costStatus: 'VERIFIED_ZERO' }], now),
    ]);

    const verifiedAfterDistinct = await loadVerifiedZeroCostSkus(db);
    assert.equal(verifiedAfterDistinct.has('SKU_CONC_A'), true, 'SKU_CONC_A VERIFIED_ZERO must not be lost under Promise.all');
    assert.equal(verifiedAfterDistinct.has('SKU_CONC_B'), true, 'SKU_CONC_B VERIFIED_ZERO must not be lost under Promise.all');
    assert.equal(verifiedAfterDistinct.has('SKU_CONC_C'), true, 'SKU_CONC_C VERIFIED_ZERO must not be lost under Promise.all');

    // Legacy single-blob array key must NOT be the uncoordinated shared lock target
    const perSkuRows = sqlite
      .prepare(`SELECT key, value FROM system_auth_settings WHERE key LIKE 'inventory_cost_provenance::%'`)
      .all() as Array<{ key: string; value: string }>;
    assert.equal(perSkuRows.length >= 3, true, 'Must persist atomic per-SKU provenance rows');

    // 2. Concurrent same-SKU updates (0 vs 25000) must commit without torn state
    await Promise.all([
      analyticsSvc.batchUpdateSkuCostPrices(db, [{ sku: 'SKU_CONC_SAME', costPrice: 0 }], 'op_s1'),
      analyticsSvc.batchUpdateSkuCostPrices(db, [{ sku: 'SKU_CONC_SAME', costPrice: 25000 }], 'op_s2'),
    ]);
    const finalInvSame = sqlite
      .prepare(`SELECT cost_price FROM inventory WHERE sku = 'SKU_CONC_SAME'`)
      .get() as { cost_price: number };
    const finalProdSame = sqlite
      .prepare(`SELECT cost_price FROM inventory_products WHERE sku = 'SKU_CONC_SAME'`)
      .get() as { cost_price: number };
    const verifiedAfterSame = await loadVerifiedZeroCostSkus(db);
    const statusSame = resolveSkuCostStatus(finalInvSame.cost_price, 'SKU_CONC_SAME', verifiedAfterSame);
    assert.equal(finalInvSame.cost_price, finalProdSame.cost_price, 'inventory and inventory_products cost_price must match');
    if (finalInvSame.cost_price === 0) {
      assert.equal(statusSame, 'VERIFIED_ZERO', '0 cost winning race must have VERIFIED_ZERO provenance');
    } else {
      assert.equal(finalInvSame.cost_price, 25000);
      assert.equal(statusSame, 'CONFIGURED', '25000 cost winning race must have CONFIGURED provenance');
    }
    const sameProvRow = sqlite
      .prepare(`SELECT value FROM system_auth_settings WHERE key = 'inventory_cost_provenance::SKU_CONC_SAME'`)
      .get() as { value?: string } | undefined;
    assert.ok(sameProvRow?.value);
    assert.ok(JSON.parse(sameProvRow.value).revision >= 2, 'Same-SKU provenance revision must advance monotonically');
  });

  it('TC-SSOT-GPT2-02: batch failure atomicity, all inventory cost/SKU lifecycle writers, and analytics cache invalidation', async () => {
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const baseDb = createD1(sqlite);
    const ledger = new InventoryLedgerService();
    const analyticsSvc = new AnalyticsService(undefined, ledger);
    const now = Date.now();

    seedShopAndPool(sqlite, { id: 's-lc', channel: 'shopee', shopId: '1001', shopName: 'Shop LC', now });

    // 1. upsertProduct(createOnly) with explicit costPrice=0 -> VERIFIED_ZERO; omitted costPrice -> UNKNOWN
    await ledger.upsertProduct(baseDb, {
      sku: 'SKU_UP_ZERO',
      productName: 'Upsert Zero',
      costPrice: 0,
      sellingPrice: 10000,
      stockQuantity: 5,
      createOnly: true,
    });
    await ledger.upsertProduct(baseDb, {
      sku: 'SKU_UP_OMIT',
      productName: 'Upsert Omitted Cost',
      sellingPrice: 10000,
      stockQuantity: 5,
      createOnly: true,
    });
    const openingMovement = await baseDb.prepare(
      'SELECT movement_type, delta_physical, physical_after, note FROM stock_movements_ledger WHERE sku = ? AND idempotency_key LIKE ?'
    ).bind('SKU_UP_ZERO', 'sku_opening:SKU_UP_ZERO:%').first<{movement_type:string;delta_physical:number;physical_after:number;note:string}>();
    assert.equal(openingMovement?.movement_type, 'MANUAL_EDIT');
    assert.equal(openingMovement?.delta_physical, 5);
    assert.equal(openingMovement?.physical_after, 5);
    assert.match(openingMovement?.note ?? '', /Opening balance/);
    // Duplicate createOnly 409 must NOT clobber existing VERIFIED_ZERO provenance
    await assert.rejects(
      () =>
        ledger.upsertProduct(baseDb, {
          sku: 'SKU_UP_ZERO',
          productName: 'Duplicate Should 409',
          costPrice: 50000,
          sellingPrice: 10000,
          stockQuantity: 5,
          createOnly: true,
        }),
      (err: unknown) => err instanceof InventoryLedgerError && err.httpStatus === 409
    );

    // Omitting the legacy createOnly flag must still be insert-only; never overwrite stock/provenance.
    await assert.rejects(
      () => ledger.upsertProduct(baseDb, {
        sku: 'SKU_UP_ZERO',
        productName: 'Legacy overwrite attempt',
        costPrice: 50000,
        sellingPrice: 99999,
        stockQuantity: 0,
      }),
      (err: unknown) => err instanceof InventoryLedgerError && err.httpStatus === 409
    );
    const preserved = await baseDb.prepare('SELECT stock_quantity, cost_price FROM inventory WHERE sku = ?').bind('SKU_UP_ZERO').first<{stock_quantity:number;cost_price:number}>();
    assert.equal(preserved?.stock_quantity, 5);
    assert.equal(preserved?.cost_price, 0);

    let verifiedSet = await loadVerifiedZeroCostSkus(baseDb);
    assert.equal(verifiedSet.has('SKU_UP_ZERO'), true, 'Explicit upsert costPrice=0 must persist VERIFIED_ZERO');
    assert.equal(verifiedSet.has('SKU_UP_OMIT'), false, 'Omitted upsert costPrice must remain UNKNOWN');

    // 2. Failure atomicity on db.batch inside batchUpdateSkuCostPrices:
    // Force failure inside batch execution by dropping system_auth_settings? Better: simulate SQLite trigger failure on system_auth_settings write
    sqlite.exec(`
      CREATE TRIGGER trg_test_fail_prov BEFORE UPDATE ON system_auth_settings
      WHEN NEW.key = 'inventory_cost_provenance::SKU_UP_ZERO'
      BEGIN
        SELECT RAISE(ABORT, 'SIMULATED_PROV_FAILURE');
      END;
    `);
    await assert.rejects(
      () => analyticsSvc.batchUpdateSkuCostPrices(baseDb, [{ sku: 'SKU_UP_ZERO', costPrice: 19000 }], 'op_abort'),
      /SIMULATED_PROV_FAILURE/
    );
    sqlite.exec(`DROP TRIGGER IF EXISTS trg_test_fail_prov;`);
    const zeroInvAfterFail = sqlite
      .prepare(`SELECT cost_price FROM inventory WHERE sku = 'SKU_UP_ZERO'`)
      .get() as { cost_price: number };
    assert.equal(zeroInvAfterFail.cost_price, 0, 'Aborted batch must roll back primary inventory.cost_price atomically');

    // 3. quickUpdateProduct: cost edit -> VERIFIED_ZERO / CONFIGURED, AND SKU rename preserves/clears provenance + busts Analytics report cache
    sqlite
      .prepare(
        `INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at)
         VALUES ('ord_qup', '1001', 'ORD_QUP_1', 'shopee', 'COMPLETED', 'DA_GIAO_HANG', 50000, 'VND', ?, ?)`
      )
      .run(now, now);
    sqlite
      .prepare(
        `INSERT INTO order_items (id, order_id, order_sn, sku, item_name, quantity, price, created_at)
         VALUES ('oi_qup', 'ord_qup', 'ORD_QUP_1', 'SKU_UP_OMIT', 'Upsert Omitted', 1, 50000, ?)`
      )
      .run(now);

    const ovBefore = await analyticsSvc.getSalesOverview(baseDb, { scopeShopIds: null, preset: '30d', now });
    assert.equal(ovBefore.summary.missingCatalogCogsCount, 1, 'Before setting cost, omitted-cost SKU has missing catalog COGS');

    await ledger.quickEditSku(baseDb, { sku: 'SKU_UP_OMIT', costPrice: 0, operatorId: 'op_qup' });
    verifiedSet = await loadVerifiedZeroCostSkus(baseDb);
    assert.equal(verifiedSet.has('SKU_UP_OMIT'), true, 'quickEditSku costPrice=0 must mark VERIFIED_ZERO');

    // Immediately query getSalesOverview again with same instance -> cache MUST be invalidated by quickEditSku!
    const ovAfterZero = await analyticsSvc.getSalesOverview(baseDb, { scopeShopIds: null, preset: '30d', now });
    assert.equal(
      ovAfterZero.summary.missingCatalogCogsCount,
      0,
      'Analytics report cache must invalidate on quickEditSku cost mutation'
    );

    // Rename SKU_UP_ZERO -> SKU_RENAMED without changing costPrice -> migrates VERIFIED_ZERO and clears old key
    await ledger.quickEditSku(baseDb, { sku: 'SKU_UP_ZERO', newSku: 'SKU_RENAMED', operatorId: 'op_rename' });
    verifiedSet = await loadVerifiedZeroCostSkus(baseDb);
    assert.equal(verifiedSet.has('SKU_RENAMED'), true, 'Rename must preserve VERIFIED_ZERO on target SKU');
    assert.equal(verifiedSet.has('SKU_UP_ZERO'), false, 'Rename must clear stale VERIFIED_ZERO on old SKU');

    // 4. DELETE removes VERIFIED_ZERO provenance cleanly
    await ledger.quickEditSku(baseDb, { sku: 'SKU_RENAMED', stockQuantity: 0, operatorId: 'op_zero_stk' });
    await ledger.hideOrDeleteProduct(baseDb, 'SKU_RENAMED', 'DELETE');
    verifiedSet = await loadVerifiedZeroCostSkus(baseDb);
    assert.equal(verifiedSet.has('SKU_RENAMED'), false, 'DELETE must clear VERIFIED_ZERO provenance');

    // 5. applyBulkAdjust('cost_price') -> 0 marks VERIFIED_ZERO and >0 marks CONFIGURED
    await ledger.upsertProduct(baseDb, {
      sku: 'SKU_BULK_COST',
      productName: 'Bulk Cost Item',
      costPrice: 10000,
      sellingPrice: 30000,
      stockQuantity: 10,
      createOnly: true,
    });
    const pvBulkZero = await ledger.previewBulkAdjust(baseDb, {
      shopId: null,
      skus: ['SKU_BULK_COST'],
      attribute: 'cost_price',
      operator: 'SET',
      value: 0,
    });
    await ledger.applyBulkAdjust(baseDb, {
      batchId: 'bulk_cost_zero_1',
      shopId: null,
      skus: ['SKU_BULK_COST'],
      attribute: 'cost_price',
      operator: 'SET',
      value: 0,
      confirmed: true,
      previewToken: pvBulkZero.previewToken,
      operatorId: 'op_bulk',
    });
    verifiedSet = await loadVerifiedZeroCostSkus(baseDb);
    assert.equal(verifiedSet.has('SKU_BULK_COST'), true, 'applyBulkAdjust cost_price=0 must mark VERIFIED_ZERO');

    const pvBulkPos = await ledger.previewBulkAdjust(baseDb, {
      shopId: null,
      skus: ['SKU_BULK_COST'],
      attribute: 'cost_price',
      operator: 'SET',
      value: 18000,
    });
    await ledger.applyBulkAdjust(baseDb, {
      batchId: 'bulk_cost_pos_2',
      shopId: null,
      skus: ['SKU_BULK_COST'],
      attribute: 'cost_price',
      operator: 'SET',
      value: 18000,
      confirmed: true,
      previewToken: pvBulkPos.previewToken,
      operatorId: 'op_bulk',
    });
    verifiedSet = await loadVerifiedZeroCostSkus(baseDb);
    assert.equal(verifiedSet.has('SKU_BULK_COST'), false, 'applyBulkAdjust cost_price>0 must clear VERIFIED_ZERO');
  });

  it('TC-SSOT-GPT2-03: Order-level COGS P&L estimator agrees with getMissingCogsSkus for VERIFIED_ZERO vs UNKNOWN SKUs and recipes', async () => {
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const db = createD1(sqlite);
    const ledger = new InventoryLedgerService();
    const analyticsSvc = new AnalyticsService(undefined, ledger);
    const skuMapping = new SkuMappingService();
    const now = Date.now();

    seedShopAndPool(sqlite, { id: 's-pnl', channel: 'shopee', shopId: '1001', shopName: 'Shop PNL', now });

    // Seed SKUs: one VERIFIED_ZERO (cost 0), one UNKNOWN (cost 0, unverified), one CONFIGURED (cost 10000)
    await ledger.upsertProduct(db, {
      sku: 'SKU_PNL_ZERO_VERIFIED',
      productName: 'Zero Verified Gift',
      costPrice: 0,
      sellingPrice: 10000,
      stockQuantity: 10,
      createOnly: true,
    });
    await ledger.upsertProduct(db, {
      sku: 'SKU_PNL_ZERO_UNKNOWN',
      productName: 'Missing Cost SKU',
      sellingPrice: 20000,
      stockQuantity: 10,
      createOnly: true,
    });
    await ledger.upsertProduct(db, {
      sku: 'SKU_PNL_CONF',
      productName: 'Configured Main SKU',
      costPrice: 10000,
      sellingPrice: 30000,
      stockQuantity: 10,
      createOnly: true,
    });

    // Recipe on COMBO_GIFT_ITEM = 1x SKU_PNL_CONF (10000) + 1x SKU_PNL_ZERO_VERIFIED (0) => expected COGS = 10000
    await skuMapping.saveCatalogPage(
      db,
      {
        channelId: 'shopee',
        shopId: '1001',
        hasMore: false,
        products: [
          {
            externalItemId: '701',
            externalVariantId: '7001',
            externalSku: 'COMBO_GIFT_ITEM',
            title: 'Main + Free Gift',
            variantName: null,
            price: 30000,
            stockQuantity: 5,
            stockSource: 'SHOPEE_AVAILABLE',
            status: 'NORMAL',
          },
        ],
      },
      { operationId: 'op_pnl_cat_1', expectedRevision: 0, cursor: null }
    );
    sqlite
      .prepare(
        `INSERT INTO inventory_variant_recipe_versions (id, channel, shop_id, item_id, variant_id, version, operation_id, created_by, created_at)
         VALUES ('rv_pnl_gift', 'shopee', '1001', '701', '7001', 1, 'op_pnl_r1', 'op_pnl', ?)`
      )
      .run(now);
    sqlite
      .prepare(
        `INSERT INTO inventory_variant_recipe_components (recipe_version_id, master_sku, quantity)
         VALUES ('rv_pnl_gift', 'SKU_PNL_CONF', 1), ('rv_pnl_gift', 'SKU_PNL_ZERO_VERIFIED', 1)`
      )
      .run();
    sqlite
      .prepare(
        `INSERT INTO inventory_active_recipe_versions (channel, shop_id, item_id, variant_id, recipe_version_id)
         VALUES ('shopee', '1001', '701', '7001', 'rv_pnl_gift')`
      )
      .run();

    // 3 orders with verified settlement income (20000 each)
    sqlite
      .prepare(
        `INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at)
         VALUES
           ('ord_vz', '1001', 'ORD_PNL_VZ', 'shopee', 'COMPLETED', 'DA_GIAO_HANG', 20000, 'VND', ?, ?),
           ('ord_unk', '1001', 'ORD_PNL_UNK', 'shopee', 'COMPLETED', 'DA_GIAO_HANG', 20000, 'VND', ?, ?),
           ('ord_cmb', '1001', 'ORD_PNL_CMB', 'shopee', 'COMPLETED', 'DA_GIAO_HANG', 30000, 'VND', ?, ?)`
      )
      .run(now, now, now, now, now, now);
    sqlite
      .prepare(
        `INSERT INTO order_items (id, order_id, order_sn, sku, item_name, quantity, price, marketplace_item_id, marketplace_variant_id, created_at)
         VALUES
           ('oi_vz', 'ord_vz', 'ORD_PNL_VZ', 'SKU_PNL_ZERO_VERIFIED', 'Zero Verified Gift', 2, 10000, NULL, NULL, ?),
           ('oi_unk', 'ord_unk', 'ORD_PNL_UNK', 'SKU_PNL_ZERO_UNKNOWN', 'Missing Cost SKU', 1, 20000, NULL, NULL, ?),
           ('oi_cmb', 'ord_cmb', 'ORD_PNL_CMB', 'COMBO_GIFT_ITEM', 'Main + Free Gift', 1, 30000, '701', '7001', ?)`
      )
      .run(now, now, now);
    await analyticsSvc.recordSourceSettlementEvent(db, {
      channel: 'shopee',
      shopId: '1001',
      orderSn: 'ORD_PNL_VZ',
      sourceEventId: 'ev_pnl_vz_1',
      sourceDigest: 'a'.repeat(64),
      sourceRef: 'shopee_payout:settle_ORD_PNL_VZ',
      eventKind: 'INITIAL_SETTLEMENT',
      amountVnd: 18000,
      occurredAt: now,
      expectedRevision: 0,
      scopeShopIds: ['1001'],
    });
    await analyticsSvc.recordSourceSettlementEvent(db, {
      channel: 'shopee',
      shopId: '1001',
      orderSn: 'ORD_PNL_UNK',
      sourceEventId: 'ev_pnl_unk_1',
      sourceDigest: 'b'.repeat(64),
      sourceRef: 'shopee_payout:settle_ORD_PNL_UNK',
      eventKind: 'INITIAL_SETTLEMENT',
      amountVnd: 18000,
      occurredAt: now,
      expectedRevision: 0,
      scopeShopIds: ['1001'],
    });
    await analyticsSvc.recordSourceSettlementEvent(db, {
      channel: 'shopee',
      shopId: '1001',
      orderSn: 'ORD_PNL_CMB',
      sourceEventId: 'ev_pnl_cmb_1',
      sourceDigest: 'c'.repeat(64),
      sourceRef: 'shopee_payout:settle_ORD_PNL_CMB',
      eventKind: 'INITIAL_SETTLEMENT',
      amountVnd: 27000,
      occurredAt: now,
      expectedRevision: 0,
      scopeShopIds: ['1001'],
    });

    const missingRes = await analyticsSvc.getMissingCogsSkus(db, { scopeShopIds: null, preset: '30d', now });
    assert.deepEqual(
      missingRes.items.map((x: any) => x.targetSku),
      ['SKU_PNL_ZERO_UNKNOWN'],
      'getMissingCogsSkus must report ONLY unverified UNKNOWN SKU, never VERIFIED_ZERO'
    );

    const salesRes = await analyticsSvc.getSalesOverview(db, { scopeShopIds: null, preset: '30d', now });
    assert.equal(salesRes.summary.missingCatalogCogsCount, 1, 'Order P&L must agree: 2 resolved orders (0 + 10000), 1 missing order');
    assert.equal(salesRes.summary.catalogCogsCount, 2);
    assert.equal(salesRes.summary.catalogCogsSubtotal, 10000);
    assert.equal(salesRes.summary.estimatedNetProfitSubtotal, 18000 + 27000 - 10000);
  });

  it('TC-SSOT-GPT2-04: channel stock extraction & MarketplaceStockSync respect NET_AVAILABLE vs GROSS_REPORTED semantics per ALLINONE-API', async () => {
    // 1. Lazada connector: sellableQuantity vs quantity vs multiWarehouseInventories
    const lzdCreds = {
      channelId: 'lazada',
      shopId: '2001',
      tenantId: 't1',
      credentials: { channelId: 'lazada', shopId: '2001', environment: 'live' as const, partnerId: '101', partnerKey: 'sec' },
      tokens: { accessToken: 'tok', refreshToken: 'ref', expireAtEpochMs: Date.now() + 3600_000 },
    };
    const lzdConnector = new LazadaOmsConnector(async () =>
      new Response(
        JSON.stringify({
          code: '0',
          data: {
            total_products: 1,
            products: [
              {
                item_id: '101',
                attributes: { name: 'LZD Contract Item' },
                skus: [
                  { SkuId: '1', SellerSku: 'LZD_SELLABLE', price: '10000', sellableQuantity: 40, quantity: 45 },
                  { SkuId: '2', SellerSku: 'LZD_GROSS', price: '10000', quantity: 40 },
                  {
                    SkuId: '3',
                    SellerSku: 'LZD_MULTI_WH',
                    price: '10000',
                    quantity: 40,
                    multiWarehouseInventories: [
                      { warehouseCode: 'WH1', quantity: 20, sellableQuantity: 18 },
                      { warehouseCode: 'WH2', quantity: 20, sellableQuantity: 17 },
                    ],
                  },
                ],
              },
            ],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    const lzdPage = await lzdConnector.fetchProducts(lzdCreds);
    assert.equal(lzdPage.products[0].stockQuantity, 40);
    assert.equal((lzdPage.products[0] as any).stockSemantic, 'NET_AVAILABLE');
    assert.equal(lzdPage.products[1].stockQuantity, 40);
    assert.equal((lzdPage.products[1] as any).stockSemantic, 'GROSS_REPORTED');
    assert.equal(lzdPage.products[2].stockQuantity, null, 'Multi-warehouse Lazada SKU must stay unknown without blind sum');
    assert.equal((lzdPage.products[2] as any).stockSemantic, 'UNKNOWN');

    // 2. TikTok Seller Center: available_quantity / open_quantity vs warehouse_total_quantity vs multi-warehouse
    const sellerId = '1234567890123456789';
    const sellers = [{ sellerId, region: 'VN', shopName: 'TikTok Test', isVisible: true }];
    const ttListPage = parseSellerCenterCatalogPage(
      {
        code: 0,
        data: {
          page_number: 1,
          page_size: 50,
          total_product_count: 1,
          products: [
            {
              product_id: '501',
              seller_id: sellerId,
              region: { code: 'VN' },
              product_name: 'TT List',
              product_status: 2,
              total_sku_count: 1,
              is_multi_warehouse: false,
              skus: [
                { id: '5001', seller_sku: 'TT_LIST_AVAIL', base_price: { currency: 'VND', sale_price: '15000' }, quantities: [{ available_quantity: 15 }] },
              ],
            },
          ],
        },
      },
      sellerId,
      sellers,
      1
    );
    assert.equal(ttListPage.products[0].stockQuantity, 15);
    assert.equal((ttListPage.products[0] as any).stockSemantic, 'NET_AVAILABLE');

    const ttStockPage = parseSellerCenterStockSkuListPage(
      {
        code: 0,
        data: {
          page: 1,
          size: 50,
          total_sku_count: 3,
          skus: [
            { product_id: '601', sku_id: '6001', seller_sku: 'TT_OPEN', product_title: 'TT Open', status: 2, open_quantity: 18, warehouse_total_quantity: 22, warehouse_stock_list: [{ warehouse_id: 'w1', total_quantity: 22 }] },
            { product_id: '602', sku_id: '6002', seller_sku: 'TT_WH_TOTAL', product_title: 'TT Gross', status: 2, warehouse_total_quantity: 25, warehouse_stock_list: [{ warehouse_id: 'w1', total_quantity: 25 }] },
            { product_id: '603', sku_id: '6003', seller_sku: 'TT_MULTI_WH', product_title: 'TT Multi', status: 2, warehouse_total_quantity: 30, warehouse_stock_list: [{ warehouse_id: 'w1', total_quantity: 15 }, { warehouse_id: 'w2', total_quantity: 15 }] },
          ],
        },
      },
      sellerId,
      sellers,
      1,
      50
    );
    assert.equal(ttStockPage.products[0].stockQuantity, 18);
    assert.equal((ttStockPage.products[0] as any).stockSemantic, 'NET_AVAILABLE');
    assert.equal(ttStockPage.products[1].stockQuantity, 25);
    assert.equal((ttStockPage.products[1] as any).stockSemantic, 'GROSS_REPORTED');
    assert.equal(ttStockPage.products[2].stockQuantity, null);
    assert.equal((ttStockPage.products[2] as any).stockSemantic, 'UNKNOWN');

    // 3. MarketplaceStockSync must ONLY add + reserved_quantity for NET_AVAILABLE sources, never for GROSS_REPORTED
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const db = createD1(sqlite);
    const now = Date.now();
    seedShopAndPool(sqlite, { id: 's-sh', channel: 'shopee', shopId: '1001', shopName: 'SH1', now });
    seedShopAndPool(sqlite, { id: 's-lz', channel: 'lazada', shopId: '2001', shopName: 'LZ1', now });
    seedShopAndPool(sqlite, { id: 's-tt', channel: 'tiktok', shopId: '3001', shopName: 'TT1', now });

    sqlite
      .prepare(
        `INSERT INTO inventory (id, sku, barcode, product_name, shelf_location, stock_quantity, reserved_quantity, min_stock_alert, cost_price, selling_price, updated_at)
         VALUES
           ('i-sh', 'SKU_SEM_SHP', 'SKU_SEM_SHP', 'Shopee Net', 'A-01', 100, 5, 5, 10000, 20000, ?),
           ('i-lz-net', 'SKU_SEM_LZD_NET', 'SKU_SEM_LZD_NET', 'Lazada Net', 'A-01', 100, 5, 5, 10000, 20000, ?),
           ('i-lz-grs', 'SKU_SEM_LZD_GRS', 'SKU_SEM_LZD_GRS', 'Lazada Gross', 'A-01', 100, 5, 5, 10000, 20000, ?),
           ('i-tt-flr', 'SKU_SEM_TTK_FLR', 'SKU_SEM_TTK_FLR', 'TikTok Gross Floor', 'A-01', 100, 5, 5, 10000, 20000, ?)`
      )
      .run(now - 60_000, now - 60_000, now - 60_000, now - 60_000);

    const seedVar = (
      ch: 'shopee' | 'lazada' | 'tiktok',
      shopId: string,
      itemId: string,
      variantId: string,
      extSku: string,
      qty: number,
      stockSource: string,
      stockSemantic?: string
    ) => {
      sqlite
        .prepare(
          `INSERT INTO inventory_catalog_checkpoints (channel, shop_id, revision, next_cursor, completed, updated_at)
           VALUES (?, ?, 1, NULL, 1, ?)
           ON CONFLICT(channel, shop_id) DO UPDATE SET completed = 1, updated_at = excluded.updated_at`
        )
        .run(ch, shopId, now);
      sqlite
        .prepare(
          `INSERT INTO inventory_catalog_variants (channel, shop_id, item_id, variant_id, content_json, changed_at, last_seen_revision, retired_at)
           VALUES (?, ?, ?, ?, ?, ?, 1, NULL)`
        )
        .run(
          ch,
          shopId,
          itemId,
          variantId,
          JSON.stringify({
            externalItemId: itemId,
            externalVariantId: variantId,
            externalSku: extSku,
            title: extSku,
            stockQuantity: qty,
            stockSource,
            ...(stockSemantic ? { stockSemantic } : {}),
            status: 'NORMAL',
          }),
          now
        );
    };

    seedVar('shopee', '1001', '801', '8001', 'SKU_SEM_SHP', 20, 'SHOPEE_AVAILABLE');
    seedVar('lazada', '2001', '802', '8002', 'SKU_SEM_LZD_NET', 20, 'LAZADA_REPORTED', 'NET_AVAILABLE');
    seedVar('lazada', '2001', '803', '8003', 'SKU_SEM_LZD_GRS', 20, 'LAZADA_REPORTED');
    seedVar('tiktok', '3001', '804', '8004', 'SKU_SEM_TTK_FLR', 3, 'TIKTOK_SELLER_CENTER_REPORTED', 'GROSS_REPORTED');

    const syncSvc = new MarketplaceStockSyncService();
    const pv = await syncSvc.previewMarketplaceStockSync(db, { nowMs: now });

    const uShp = pv.updates.find((u) => u.sku === 'SKU_SEM_SHP');
    const uLzdNet = pv.updates.find((u) => u.sku === 'SKU_SEM_LZD_NET');
    const uLzdGrs = pv.updates.find((u) => u.sku === 'SKU_SEM_LZD_GRS');
    const uTtkFlr = pv.updates.find((u) => u.sku === 'SKU_SEM_TTK_FLR');

    assert.equal(uShp?.targetStock, 25, 'SHOPEE_AVAILABLE (20) + reserved (5) = 25');
    assert.equal(uShp?.observationBasis, 'MARKETPLACE_AVAILABLE_OBSERVATION');
    assert.equal(uLzdNet?.targetStock, 25, 'LAZADA_REPORTED with NET_AVAILABLE (20) + reserved (5) = 25');
    assert.equal(uLzdGrs?.targetStock, 20, 'LAZADA_REPORTED GROSS (20) must NOT blindly add reserved (5)');
    assert.equal(uLzdGrs?.targetAvailable, 15);
    assert.equal((uLzdGrs as any)?.observationBasis, 'MARKETPLACE_REPORTED_OBSERVATION');
    assert.equal(uTtkFlr?.targetStock, 5, 'TIKTOK GROSS (3 < reserved 5) clamps to reserved floor 5 without adding +5');
  });

  it('TC-SSOT-GPT2-05: same-millisecond multi-way concurrent batchUpdateSkuCostPrices leaves zero torn state across inventory, inventory_products, and provenance', async () => {
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const rawDb = createD1(sqlite);
    let batchChain: Promise<unknown> = Promise.resolve();
    const db = {
      prepare: (sql: string) => rawDb.prepare(sql),
      batch: (stmts: any[]) => {
        const next = batchChain.then(() => rawDb.batch(stmts));
        batchChain = next.catch(() => {});
        return next;
      },
    } as any;
    const ledger = new InventoryLedgerService();
    const analyticsSvc = new AnalyticsService(undefined, ledger);
    const pinnedNow = 1_765_100_000_000;

    sqlite
      .prepare(
        `INSERT INTO inventory (id, sku, barcode, product_name, shelf_location, stock_quantity, reserved_quantity, min_stock_alert, cost_price, selling_price, updated_at)
         VALUES ('inv-same-ms', 'SKU_SAME_MS', 'SKU_SAME_MS', 'Same MS Race', 'A-01', 10, 0, 5, 10000, 50000, ?)`
      )
      .run(pinnedNow - 1000);
    sqlite
      .prepare(
        `INSERT INTO inventory_products (id, sku, status, unit_price, cost_price, lead_time_days, safety_buffer, updated_at)
         VALUES ('prod-same-ms', 'SKU_SAME_MS', 'ACTIVE', 50000, 10000, 7, 5, ?)`
      )
      .run(pinnedNow - 1000);

    const origDateNow = Date.now;
    Date.now = () => pinnedNow;
    let settled: PromiseSettledResult<any>[] = [];
    try {
      const prices = [25000, 35000, 45000, 55000, 65000, 0];
      settled = await Promise.allSettled(
        prices.map((cp, idx) => analyticsSvc.batchUpdateSkuCostPrices(db, [{ sku: 'SKU_SAME_MS', costPrice: cp }], `op_${idx}`))
      );
    } finally {
      Date.now = origDateNow;
    }

    assert.equal(
      settled.some((s) => s.status === 'fulfilled'),
      true,
      'At least one concurrent same-ms cost update must succeed'
    );
    const finalInv = sqlite
      .prepare(`SELECT cost_price FROM inventory WHERE sku = 'SKU_SAME_MS'`)
      .get() as { cost_price: number };
    const finalProd = sqlite
      .prepare(`SELECT cost_price FROM inventory_products WHERE sku = 'SKU_SAME_MS'`)
      .get() as { cost_price: number };
    const verifiedSet = await loadVerifiedZeroCostSkus(db);
    const finalStatus = resolveSkuCostStatus(finalInv.cost_price, 'SKU_SAME_MS', verifiedSet);

    assert.equal(finalInv.cost_price, finalProd.cost_price, 'inventory and inventory_products cost_price must never diverge');
    assert.equal(
      finalStatus,
      finalInv.cost_price === 0 ? 'VERIFIED_ZERO' : 'CONFIGURED',
      'Cost provenance must match winning inventory.cost_price without torn overwrite'
    );
  });

  it('TC-SSOT-GPT2-06: same-millisecond concurrent upsertProduct(createOnly: true) duplicate 409 never clobbers winner cost provenance', async () => {
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const rawDb = createD1(sqlite);
    let batchChain: Promise<unknown> = Promise.resolve();
    const db = {
      prepare: (sql: string) => rawDb.prepare(sql),
      batch: (stmts: any[]) => {
        const next = batchChain.then(() => rawDb.batch(stmts));
        batchChain = next.catch(() => {});
        return next;
      },
    } as any;
    const ledger = new InventoryLedgerService();
    const pinnedNow = 1_765_100_005_000;

    const origDateNow = Date.now;
    Date.now = () => pinnedNow;
    let res: PromiseSettledResult<any>[] = [];
    try {
      res = await Promise.allSettled([
        ledger.upsertProduct(db, {
          sku: 'RACE_CREATE',
          productName: 'Zero Cost Winner',
          costPrice: 0,
          sellingPrice: 20000,
          stockQuantity: 5,
          createOnly: true,
        }),
        ledger.upsertProduct(db, {
          sku: 'RACE_CREATE',
          productName: 'Omitted Cost Loser',
          sellingPrice: 20000,
          stockQuantity: 5,
          createOnly: true,
        }),
      ]);
    } finally {
      Date.now = origDateNow;
    }

    assert.equal(res[0].status, 'fulfilled', 'First createOnly with costPrice=0 must win');
    assert.equal(res[1].status, 'rejected', 'Concurrent duplicate createOnly must reject 409');
    assert.equal((res[1] as PromiseRejectedResult).reason?.httpStatus, 409);

    const verifiedSet = await loadVerifiedZeroCostSkus(db);
    assert.equal(verifiedSet.has('RACE_CREATE'), true, 'Losing 409 createOnly must NEVER overwrite winner VERIFIED_ZERO provenance');
  });
});
