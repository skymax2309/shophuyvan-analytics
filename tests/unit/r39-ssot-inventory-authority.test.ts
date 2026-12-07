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

  it('TC-SSOT-INV-02: saveCatalogPage advances last_seen_revision on unchanged repeats without overwriting changed_at, keeping preview fresh across unchanged polls', async () => {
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

    // Repeat identical page now -> changedCount=0, skippedCount=1, changed_at preserves t0,
    // BUT last_seen_revision advances to 2 and checkpoint observedAt becomes current time.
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
    assert.equal(row.last_seen_revision, 2);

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
});
