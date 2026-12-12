import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';
import { MarketplaceStockSyncService } from '../../services/app/src/modules/inventory/marketplace-stock-sync.service.ts';
import { InventoryLedgerError, InventoryLedgerService } from '../../services/app/src/modules/inventory/inventory-ledger.service.ts';
import { SkuMappingService } from '../../services/app/src/modules/inventory/sku-mapping.service.ts';
import { createInventoryRoutes } from '../../services/app/src/modules/inventory/inventory.routes.ts';
import { ConnectorRegistry } from '../../services/app/src/core/connector-registry.ts';
import { CronReconcilerService } from '../../services/app/src/modules/ops/cron-reconciler.service.ts';
import { WebhookIngestionService } from '../../services/app/src/modules/channels/webhook-ingestion.service.ts';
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

function seedCatalogVariant(
  sqlite: DatabaseSync,
  input: {
    channel: 'shopee' | 'lazada' | 'tiktok';
    shopId: string;
    itemId: string;
    variantId: string;
    externalSku: string | null;
    title: string;
    variantName?: string | null;
    price?: number;
    stockQuantity: number;
    status?: string;
    changedAt: number;
    retiredAt?: number | null;
  }
) {
  const source =
    input.channel === 'shopee'
      ? 'SHOPEE_AVAILABLE'
      : input.channel === 'lazada'
        ? 'LAZADA_REPORTED'
        : 'TIKTOK_SELLER_CENTER_REPORTED';
  const content = JSON.stringify({
    externalItemId: input.itemId,
    externalVariantId: input.variantId,
    externalSku: input.externalSku,
    title: input.title,
    variantName: input.variantName ?? null,
    price: input.price ?? 50000,
    stockQuantity: input.stockQuantity,
    stockSource: source,
    status: input.status ?? (input.channel === 'shopee' ? 'NORMAL' : 'active'),
  });
  sqlite
    .prepare(
      `INSERT INTO inventory_catalog_checkpoints (channel, shop_id, revision, next_cursor, completed, updated_at)
       VALUES (?, ?, 1, NULL, 1, ?)
       ON CONFLICT(channel, shop_id) DO UPDATE SET
         revision = MAX(revision, 1),
         completed = 1,
         updated_at = excluded.updated_at`
    )
    .run(input.channel, input.shopId, input.changedAt);
  sqlite
    .prepare(
      `INSERT INTO inventory_catalog_variants (channel, shop_id, item_id, variant_id, content_json, changed_at, last_seen_revision, retired_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?)`
    )
    .run(input.channel, input.shopId, input.itemId, input.variantId, content, input.changedAt, input.retiredAt ?? null);
}

describe('Slice R7: Marketplace Catalog & Core 1:1 Stock Sync', () => {
  it('TC-R7-01: preview consolidates multi-shop 1:1 stock via freshest MIN (never sums), skips combos/stale/case-collisions, preserves cost & OmiHub-only SKUs', async () => {
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const db = createD1(sqlite);
    const now = Date.now();

    // Seed shops
    sqlite
      .prepare(
        `INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, environment, created_at, updated_at)
         VALUES ('s1', 'shopee', '1001', 'Shopee 1', 'ACTIVE', 'live', ?, ?),
                ('s2', 'lazada', '2001', 'Lazada 1', 'ACTIVE', 'live', ?, ?),
                ('s3', 'tiktok', '3001', 'TikTok 1', 'ACTIVE', 'live', ?, ?)`
      )
      .run(now, now, now, now, now, now);

    // Master SKUs in OmiHub
    sqlite
      .prepare(
        `INSERT INTO inventory (id, sku, barcode, product_name, shelf_location, stock_quantity, reserved_quantity, min_stock_alert, cost_price, selling_price, updated_at)
         VALUES
           ('inv-1', 'K162_KEO', 'K162_KEO', 'Keo chong tham K162', 'A-01', 1277, 3, 5, 35000, 75000, ?),
           ('inv-2', 'K154_DIETGIAN', 'K154_DIETGIAN', 'Bich diet gian K154', 'A-02', 1182, 0, 5, 6000, 29000, ?),
           ('inv-3', 'COLLIDE_SKU', 'COLLIDE_SKU', 'Collide Upper', 'A-03', 100, 0, 5, 5000, 10000, ?),
           ('inv-4', 'collide_sku', 'collide_sku', 'Collide Lower', 'A-04', 200, 0, 5, 5000, 10000, ?),
           ('inv-5', 'OMIHUB_ONLY_SKU', 'OMIHUB_ONLY_SKU', 'OmiHub Private', 'B-01', 99, 0, 5, 12000, 30000, ?)`
      )
      .run(now, now, now, now, now);

    // K162_KEO: stale Shopee=589 (9 days old) vs fresh TikTok=573 (5 min ago) & Lazada=575 (10 min ago) -> picks freshest MIN(573, 575) = 573
    seedCatalogVariant(sqlite, {
      channel: 'shopee',
      shopId: '1001',
      itemId: '101',
      variantId: '1001',
      externalSku: 'k162_keo', // case-insensitive unique match
      title: 'Keo K162',
      stockQuantity: 589,
      changedAt: now - 9 * 86_400_000,
    });
    seedCatalogVariant(sqlite, {
      channel: 'tiktok',
      shopId: '3001',
      itemId: '102',
      variantId: '1002',
      externalSku: 'K162_KEO',
      title: 'Keo K162',
      stockQuantity: 573,
      changedAt: now - 5 * 60_000,
    });
    seedCatalogVariant(sqlite, {
      channel: 'lazada',
      shopId: '2001',
      itemId: '103',
      variantId: '1003',
      externalSku: 'K162_KEO',
      title: 'Keo K162',
      stockQuantity: 575,
      changedAt: now - 10 * 60_000,
    });

    // K154_DIETGIAN: single variant=456 AND an active 3-pack combo recipe (stock=152) -> must skip combo and use 456!
    seedCatalogVariant(sqlite, {
      channel: 'shopee',
      shopId: '1001',
      itemId: '201',
      variantId: '2001',
      externalSku: 'K154_DIETGIAN',
      title: 'Diet gian 1 bich',
      stockQuantity: 456,
      changedAt: now - 2 * 60_000,
    });
    seedCatalogVariant(sqlite, {
      channel: 'shopee',
      shopId: '1001',
      itemId: '202',
      variantId: '2002',
      externalSku: 'COMBO_3_K154',
      title: 'Combo 3 bich diet gian',
      stockQuantity: 152,
      changedAt: now - 1 * 60_000,
    });
    // Register active 3x recipe for COMBO_3_K154
    sqlite
      .prepare(
        `INSERT INTO inventory_variant_recipe_versions (id, channel, shop_id, item_id, variant_id, version, operation_id, created_by, created_at)
         VALUES ('rv_combo3', 'shopee', '1001', '202', '2002', 1, 'op_combo3', 'tester', ?)`
      )
      .run(now);
    sqlite
      .prepare(
        `INSERT INTO inventory_variant_recipe_components (recipe_version_id, master_sku, quantity)
         VALUES ('rv_combo3', 'K154_DIETGIAN', 3)`
      )
      .run();
    sqlite
      .prepare(
        `INSERT INTO inventory_active_recipe_versions (channel, shop_id, item_id, variant_id, recipe_version_id)
         VALUES ('shopee', '1001', '202', '2002', 'rv_combo3')`
      )
      .run();

    // Unmapped case-colliding external SKU ('Collide_Sku') -> skipped fail-closed
    seedCatalogVariant(sqlite, {
      channel: 'shopee',
      shopId: '1001',
      itemId: '301',
      variantId: '3001',
      externalSku: 'Collide_Sku',
      title: 'Ambiguous Collide',
      stockQuantity: 77,
      changedAt: now,
    });

    // Stale UNLISTED variant -> ignored
    seedCatalogVariant(sqlite, {
      channel: 'shopee',
      shopId: '1001',
      itemId: '401',
      variantId: '4001',
      externalSku: 'OMIHUB_ONLY_SKU',
      title: 'Unlisted item',
      stockQuantity: 0,
      status: 'UNLISTED',
      changedAt: now,
    });

    // Missing Master SKU present across 2 shops with same lowercase name -> single create candidate with MIN(210, 215) = 210
    seedCatalogVariant(sqlite, {
      channel: 'shopee',
      shopId: '1001',
      itemId: '501',
      variantId: '5001',
      externalSku: 'K243_NEW_10BO',
      title: 'Bo 10 tac ke',
      variantName: '5x30mm',
      price: 42000,
      stockQuantity: 215,
      changedAt: now - 3 * 60_000,
    });
    seedCatalogVariant(sqlite, {
      channel: 'lazada',
      shopId: '2001',
      itemId: '502',
      variantId: '5002',
      externalSku: 'k243_new_10bo',
      title: 'Bo 10 tac ke',
      variantName: '5x30mm',
      price: 42000,
      stockQuantity: 210,
      changedAt: now - 1 * 60_000,
    });

    const svc = new MarketplaceStockSyncService();
    const pv = await svc.previewMarketplaceStockSync(db, { createMissingSkus: true });

    assert.equal(pv.updatedCount, 2);
    assert.equal(pv.createdCount, 1);
    assert.equal(pv.skippedComboVariantsCount, 1);
    assert.equal(pv.skippedStaleVariantsCount, 1);
    assert.equal(pv.skippedCaseCollisionVariantsCount, 1);
    assert.equal(pv.unmatchedMasterSkusCount, 3); // COLLIDE_SKU, collide_sku, OMIHUB_ONLY_SKU preserved

    const k162Upd = pv.updates.find((u) => u.sku === 'K162_KEO');
    assert.ok(k162Upd);
    assert.equal(k162Upd.currentStock, 1277);
    assert.equal(k162Upd.targetAvailable, 570);
    assert.equal(k162Upd.targetStock, 573);
    assert.equal(k162Upd.delta, -704);
    assert.equal(k162Upd.hasCrossShopDivergence, true);
    assert.equal(k162Upd.costPrice, 35000);

    const k154Upd = pv.updates.find((u) => u.sku === 'K154_DIETGIAN');
    assert.ok(k154Upd);
    assert.equal(k154Upd.targetStock, 456);

    assert.equal(pv.creates.length, 1);
    assert.equal(pv.creates[0].targetStock, 210);
    assert.equal(pv.totalPhysicalBefore, 1277 + 1182 + 100 + 200 + 99);
    assert.equal(pv.totalPhysicalAfter, 573 + 456 + 100 + 200 + 99 + 210);
  });

  it('TC-R7-02: apply requires confirmation + valid previewToken, creates missing SKUs + recipes, logs BULK_ADJUST, and rolls back cleanly', async () => {
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const db = createD1(sqlite);
    const now = Date.now();

    sqlite
      .prepare(
        `INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, environment, created_at, updated_at)
         VALUES ('s1', 'shopee', '1001', 'Shopee 1', 'ACTIVE', 'live', ?, ?)`
      )
      .run(now, now);
    sqlite
      .prepare(
        `INSERT INTO inventory (id, sku, barcode, product_name, shelf_location, stock_quantity, reserved_quantity, min_stock_alert, cost_price, selling_price, updated_at)
         VALUES ('inv-k162', 'K162_KEO', 'K162_KEO', 'Keo K162', 'A-01', 1277, 0, 5, 35000, 75000, ?)`
      )
      .run(now);
    seedCatalogVariant(sqlite, {
      channel: 'shopee',
      shopId: '1001',
      itemId: '101',
      variantId: '1001',
      externalSku: 'K162_KEO',
      title: 'Keo K162',
      stockQuantity: 573,
      changedAt: now,
    });
    seedCatalogVariant(sqlite, {
      channel: 'shopee',
      shopId: '1001',
      itemId: '601',
      variantId: '6001',
      externalSku: 'NEW_PIN_3AAA',
      title: 'Pin 3AAA',
      price: 19000,
      stockQuantity: 436,
      changedAt: now,
    });

    const svc = new MarketplaceStockSyncService();
    const mappingSvc = new SkuMappingService();
    const ledgerSvc = new InventoryLedgerService();

    const pv = await svc.previewMarketplaceStockSync(db, { createMissingSkus: true });
    assert.equal(pv.updatedCount, 1);
    assert.equal(pv.createdCount, 1);

    await assert.rejects(
      () =>
        svc.applyMarketplaceStockSync(db, {
          confirmed: false as any,
          previewToken: pv.previewToken,
          operatorId: 'admin',
        }),
      (err: any) => err instanceof InventoryLedgerError && err.code === 'CONFIRMATION_REQUIRED'
    );

    await assert.rejects(
      () =>
        svc.applyMarketplaceStockSync(db, {
          confirmed: true,
          previewToken: 'stale_wrong_token',
          operatorId: 'admin',
        }),
      (err: any) => err instanceof InventoryLedgerError && err.code === 'PREVIEW_STALE'
    );

    const applied = await svc.applyMarketplaceStockSync(db, {
      confirmed: true,
      previewToken: pv.previewToken,
      createMissingSkus: true,
      operatorId: 'admin',
      skuMappingService: mappingSvc,
    });

    assert.equal(applied.updatedCount, 1);
    assert.equal(applied.createdCount, 1);
    assert.equal(applied.recipesActivatedCount, 2);
    assert.equal(applied.noChanges, false);

    const k162 = sqlite.prepare("SELECT stock_quantity, cost_price FROM inventory WHERE sku = 'K162_KEO'").get() as any;
    const newSku = sqlite.prepare("SELECT stock_quantity, selling_price FROM inventory WHERE sku = 'NEW_PIN_3AAA'").get() as any;
    assert.equal(k162.stock_quantity, 573);
    assert.equal(k162.cost_price, 35000);
    assert.equal(newSku.stock_quantity, 436);
    assert.equal(newSku.selling_price, 19000);

    const activeRecipe = sqlite
      .prepare("SELECT recipe_version_id FROM inventory_active_recipe_versions WHERE channel='shopee' AND shop_id='1001' AND item_id='601' AND variant_id='6001'")
      .get() as any;
    assert.ok(activeRecipe?.recipe_version_id, 'Must auto-activate 1:1 recipe for newly created SKU');

    // Verify full 1-click rollback restores exact prior stock
    const rb = await ledgerSvc.rollbackBulkAdjust(db, applied.batchId, 'admin');
    assert.equal(rb.rolledBackCount, 2);

    const k162AfterRb = sqlite.prepare("SELECT stock_quantity FROM inventory WHERE sku = 'K162_KEO'").get() as any;
    const newAfterRb = sqlite.prepare("SELECT stock_quantity FROM inventory WHERE sku = 'NEW_PIN_3AAA'").get() as any;
    assert.equal(k162AfterRb.stock_quantity, 1277);
    assert.equal(newAfterRb.stock_quantity, 0);
  });

  it('TC-R7-03: fails closed 409 POOL_RUNTIME_ACTIVE when inventory_pool_runtime.enabled = 1', async () => {
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const db = createD1(sqlite);

    // Simulate enabled pool runtime in memory DB to verify MarketplaceStockSyncService fails closed 409
    sqlite.exec('DROP TRIGGER IF EXISTS trg_pool_guard_runtime_enable;');
    sqlite.prepare('UPDATE inventory_pool_runtime SET enabled = 1 WHERE singleton = 1').run();

    const svc = new MarketplaceStockSyncService();
    await assert.rejects(
      () => svc.previewMarketplaceStockSync(db),
      (err: any) => err instanceof InventoryLedgerError && err.httpStatus === 409 && err.code === 'POOL_RUNTIME_ACTIVE'
    );
  });

  it('TC-R7-04: HTTP /marketplace-stock/* routes refresh catalogs + apply sync, and CronReconcilerService refreshes stale catalog cleanly', async () => {
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const db = createD1(sqlite);
    const { bucket } = createR2();
    const now = Date.now();

    const encSec = await encryptSecret('sec_val', MASTER_KEY);
    const encTok = await encryptSecret('tok_val', MASTER_KEY);

    sqlite
      .prepare(
        `INSERT INTO shops (id, channel, shop_id, shop_name, partner_id, partner_key, access_token, refresh_token, token_expire_at, app_category, auth_status, environment, sync_orders, created_at, updated_at)
         VALUES
           ('s_shp', 'shopee', '1001', 'Shopee Cron', 'PID', ?, ?, ?, ?, 'inhouse', 'ACTIVE', 'live', 1, ?, ?),
           ('s_lzd', 'lazada', '2001', 'Lazada Cron', 'PID', ?, ?, ?, ?, 'inhouse', 'ACTIVE', 'live', 1, ?, ?),
           ('s_ttk', 'tiktok', '3001', 'TikTok SC', NULL, NULL, NULL, NULL, NULL, 'bridge', 'ACTIVE', 'live', 1, ?, ?)`
      )
      .run(encSec, encTok, encTok, now + 14_400_000, now, now, encSec, encTok, encTok, now + 14_400_000, now, now, now, now);

    // Online Seller Center bridge heartbeat for TikTok
    sqlite
      .prepare(
        `INSERT INTO tiktok_bridge_sessions (shop_id, status, source_mode, profile_key, last_heartbeat_at, updated_at)
         VALUES ('3001', 'CONNECTED_VERIFIED', 'TIKTOK_SELLER_CENTER_PRIVATE_ENDPOINT', 'prof_3001', ?, ?)`
      )
      .run(now - 30_000, now);

    sqlite
      .prepare(
        `INSERT INTO inventory (id, sku, barcode, product_name, shelf_location, stock_quantity, reserved_quantity, min_stock_alert, cost_price, selling_price, updated_at)
         VALUES ('inv-1', 'K162_KEO', 'K162_KEO', 'Keo K162', 'A-01', 999, 0, 5, 35000, 75000, ?)`
      )
      .run(now);

    const reg = new ConnectorRegistry();
    let shopeeStock = 573;
    reg.register({
      manifest: { channelId: 'shopee', displayName: 'Shopee', supportsOrders: true, supportsCatalog: true } as any,
      async fetchOrders() {
        return { orders: [], hasMore: false };
      },
      async fetchProducts(auth) {
        return {
          channelId: 'shopee',
          shopId: auth.shopId,
          hasMore: false,
          products: [
            {
              externalItemId: '9001',
              externalVariantId: '90011',
              externalSku: 'K162_KEO',
              title: 'Keo K162',
              variantName: null,
              price: 75000,
              stockQuantity: shopeeStock,
              stockSource: 'SHOPEE_AVAILABLE',
              status: 'NORMAL',
            },
          ],
        };
      },
    } as any);
    reg.register({
      manifest: { channelId: 'lazada', displayName: 'Lazada', supportsOrders: true, supportsCatalog: true } as any,
      async fetchOrders() {
        return { orders: [], hasMore: false };
      },
      async fetchProducts(auth) {
        return {
          channelId: 'lazada',
          shopId: auth.shopId,
          hasMore: false,
          products: [
            {
              externalItemId: '8001',
              externalVariantId: '80011',
              externalSku: 'NEW_LZD_SKU',
              title: 'Hang Lazada Moi',
              variantName: 'Do',
              price: 49000,
              stockQuantity: 120,
              stockSource: 'LAZADA_REPORTED',
              status: 'active',
            },
          ],
        };
      },
    } as any);

    const ledger = new InventoryLedgerService();
    const skuMapping = new SkuMappingService();
    const app = new Hono<any>();
    app.use('*', async (c, next) => {
      c.set('staffClaims', { sub: 'owner-admin', role: 'ADMIN', allowedShopIds: ['*'] });
      await next();
    });
    app.route(
      '/api/v1/inventory',
      createInventoryRoutes({
        ledgerService: ledger,
        skuMappingService: skuMapping,
        connectorRegistry: reg,
        resolveCatalogAuth: async (_c, key) => ({
          channelId: key.channel as any,
          shopId: key.shopId,
          credentials: { channelId: key.channel as any, shopId: key.shopId, partnerId: 'PID', partnerKey: 'sec_val', appKey: 'PID', appSecret: 'sec_val' },
          tokens: { accessToken: 'tok_val', refreshToken: 'tok_val', expireAtEpochMs: now + 14_400_000 },
        }),
        enforceRbac() {},
        isForbiddenError: () => false,
      })
    );

    const env = { DB: db, BUCKET: bucket, OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY } as any;

    // 1. HTTP refresh-catalog pulls Shopee & Lazada and enqueues TikTok SYNC_CATALOG
    const refRes = await app.fetch(
      new Request('https://omihub.test/api/v1/inventory/marketplace-stock/refresh-catalog', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      }),
      env
    );
    assert.equal(refRes.status, 200);
    const refJson = (await refRes.json()) as any;
    assert.equal(refJson.success, true);
    assert.equal(refJson.data.hasMore, false);
    assert.equal(refJson.data.totalPagesFetched, 2);

    const ttkCmdRows = sqlite
      .prepare("SELECT value FROM system_auth_settings WHERE key LIKE 'tiktok_cmd::3001::%'")
      .all() as Array<{ value: string }>;
    const ttkCatCmd = ttkCmdRows.map((r) => JSON.parse(r.value)).find((c) => c.type === 'SYNC_CATALOG');
    assert.equal(ttkCatCmd?.type, 'SYNC_CATALOG');

    // 2. HTTP preview + apply
    const pvRes = await app.fetch(
      new Request('https://omihub.test/api/v1/inventory/marketplace-stock/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ createMissingSkus: true }),
      }),
      env
    );
    const pvJson = (await pvRes.json()) as any;
    assert.equal(pvJson.data.updatedCount, 1);
    assert.equal(pvJson.data.createdCount, 1);

    const apRes = await app.fetch(
      new Request('https://omihub.test/api/v1/inventory/marketplace-stock/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmed: true, previewToken: pvJson.data.previewToken, createMissingSkus: true }),
      }),
      env
    );
    assert.equal(apRes.status, 200);

    // 3. CronReconcilerService detects stale checkpoint (>= 6h old), refreshes catalog observation to 512,
    //    NEVER silently overwrites physical inventory (keeps 573 until explicit reconciliation preview/apply).
    shopeeStock = 512;
    sqlite
      .prepare("UPDATE inventory_catalog_checkpoints SET updated_at = ? WHERE channel = 'shopee' AND shop_id = '1001'")
      .run(now - 7 * 3600_000);

    const cron = new CronReconcilerService(new WebhookIngestionService());
    const report = await cron.runCycle({
      db,
      bucket,
      registry: reg,
      masterEncryptionKey: MASTER_KEY,
    });
    assert.equal(report.errorCount, 0);
    assert.equal(report.catalogErrorCount ?? 0, 0);
    assert.ok((report.totalCatalogPagesFetched ?? 0) >= 1);

    const afterCron = sqlite.prepare("SELECT stock_quantity FROM inventory WHERE sku = 'K162_KEO'").get() as any;
    assert.equal(afterCron.stock_quantity, 573, 'Cron must refresh observation only without overwriting physical stock');
    const postCronPreview = await new MarketplaceStockSyncService({ ledgerService: ledger, skuMappingService: skuMapping }).previewMarketplaceStockSync(db);
    assert.equal(postCronPreview.updates.find((u) => u.sku === 'K162_KEO')?.targetStock, 512);
  });

  it('TC-R7-05: FE warehouse-inventory.js renders marketplace sync button & preview panel on Desktop (table) and Mobile (0 tables)', async () => {
    const coreSrc = fs.readFileSync(path.resolve(process.cwd(), 'apps/fe/js/inventory/inventory-core-state.js'), 'utf8');
    const ledgerSrc = fs.readFileSync(path.resolve(process.cwd(), 'apps/fe/js/inventory/inventory-ledger.js'), 'utf8');
    const subtabsMobSrc = fs.readFileSync(path.resolve(process.cwd(), 'apps/fe/js/inventory/inventory-subtabs-mobile.js'), 'utf8');
    const shopPoolViewSrc = fs.readFileSync(path.resolve(process.cwd(), 'apps/fe/js/inventory/inventory-shop-pool-view.js'), 'utf8');
    const whSrc = fs.readFileSync(path.resolve(process.cwd(), 'apps/fe/js/inventory/warehouse-inventory.js'), 'utf8');

    const rootEl: any = { id: 'inventory-dynamic-root', innerHTML: '', style: {} };
    const panelEl: any = { id: 'view-product-list', innerHTML: '', style: { display: 'block' } };
    const bodyEl: any = {
      getAttribute: () => null,
      appendChild: () => {},
    };
    const elements = new Map<string, any>([
      ['inventory-dynamic-root', rootEl],
      ['view-product-list', panelEl],
    ]);

    const docObj: any = {
      readyState: 'complete',
      body: bodyEl,
      getElementById(id: string) {
        return elements.get(id) || null;
      },
      createElement: () => ({ id: '', innerHTML: '', style: {} }),
      querySelectorAll: () => [],
      addEventListener() {},
    };

    const previewData = {
      poolRuntimeEnabled: false,
      createMissingSkus: true,
      freshWindowMs: 3600000,
      totalMasterSkusBefore: 1,
      totalPhysicalBefore: 1277,
      totalPhysicalAfter: 1009,
      updatedCount: 1,
      createdCount: 1,
      unchangedCount: 0,
      skippedComboVariantsCount: 14,
      skippedStaleVariantsCount: 2,
      skippedCaseCollisionVariantsCount: 0,
      unmatchedMasterSkusCount: 54,
      unmatchedMasterSkusSample: [],
      updates: [
        {
          sku: 'K162_KEO',
          productName: 'Keo K162',
          currentStock: 1277,
          targetStock: 573,
          delta: -704,
          costPrice: 35000,
          reservedQuantity: 0,
          hasCrossShopDivergence: false,
          sources: [{ channel: 'tiktok', shopId: '3001', stockQuantity: 573 }],
        },
      ],
      creates: [
        {
          sku: 'NEW_PIN_3AAA',
          productName: 'Pin 3AAA',
          targetStock: 436,
          sellingPrice: 19000,
          hasCrossShopDivergence: false,
          sources: [{ channel: 'shopee', shopId: '1001', stockQuantity: 436 }],
        },
      ],
      previewToken: 'tok_r7_preview',
    };

    const handleApiRequest = async (_m: string, url: string) => {
      if (url.includes('/api/v1/inventory/products')) {
        return {
          ok: true,
          json: {
            success: true,
            data: {
              items: [{ sku: 'K162_KEO', product_name: 'Keo K162', stock_quantity: 1277, reserved_quantity: 0, available_stock: 1277, cost_price: 35000, selling_price: 75000 }],
              total: 1,
              tabCounts: { all: 1, active: 1, warning: 0, out: 0, hidden: 0 },
            },
          },
        };
      }
      if (url.includes('/marketplace-stock/refresh-catalog')) {
        return {
          ok: true,
          json: {
            success: true,
            data: { hasMore: false, totalPagesFetched: 4, totalVariantsSaved: 100, shops: [{ channel: 'shopee', shopId: '1001', shopName: 'Shopee 1', status: 'COMPLETED' }] },
          },
        };
      }
      if (url.includes('/marketplace-stock/preview')) {
        return { ok: true, json: { success: true, data: previewData } };
      }
      if (url.includes('/marketplace-stock/apply')) {
        return {
          ok: true,
          json: {
            success: true,
            data: { batchId: 'mkt_sync_test_1', updatedCount: 1, createdCount: 1, recipesActivatedCount: 1, totalPhysicalBefore: 1277, totalPhysicalAfter: 1009 },
          },
        };
      }
      return { ok: true, json: { success: true, data: { items: [], pools: [] } } };
    };

    const windowObj: any = {
      innerWidth: 1366,
      location: { hash: '' },
      omihubLiveApi: { request: handleApiRequest },
      apiRequest: handleApiRequest,
      showToast() {},
    };
    windowObj.window = windowObj;
    windowObj.document = docObj;

    const ctx = {
      window: windowObj,
      document: docObj,
      setTimeout,
      clearTimeout,
      Date,
      Set,
      Map,
      Array,
      Number,
      String,
      Boolean,
      Object,
      Math,
      Promise,
      URLSearchParams,
      URL,
    };

    vm.runInNewContext(coreSrc, ctx);
    vm.runInNewContext(ledgerSrc, ctx);
    vm.runInNewContext(subtabsMobSrc, ctx);
    vm.runInNewContext(shopPoolViewSrc, ctx);
    vm.runInNewContext(whSrc, ctx);

    const inv = windowObj.OmiHubInventory;
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(rootEl.innerHTML.includes('id="r35-btn-mkt-stock-sync"'));
    assert.ok(rootEl.innerHTML.includes('Đồng bộ tồn từ Sàn'));

    await inv.openMarketplaceStockSyncPanel();
    assert.ok(rootEl.innerHTML.includes('id="r35-mkt-sync-panel"'));
    assert.ok(rootEl.innerHTML.includes('id="r35-mkt-sync-table"'));
    assert.ok(rootEl.innerHTML.includes('K162_KEO'));
    assert.ok(rootEl.innerHTML.includes('NEW_PIN_3AAA'));

    // Switch to mobile viewport: strict 0 <table> rule (Rule 0F)
    windowObj.innerWidth = 390;
    await inv.loadMarketplaceStockPreview();
    assert.equal(rootEl.innerHTML.includes('<table'), false, 'Mobile inventory + sync panel must render 0 <table> tags');
    assert.ok(rootEl.innerHTML.includes('id="r35-mkt-sync-mobile-list"'));

    // Apply on mobile using data-batch-id attribute (no unsafe JS inline literal)
    await inv.applyMarketplaceStockSync();
    assert.ok(rootEl.innerHTML.includes('mkt_sync_test_1'));
    assert.ok(rootEl.innerHTML.includes('data-batch-id="mkt_sync_test_1"'));
    assert.ok(rootEl.innerHTML.includes('Hoàn tác lô này'));
  });

  it('TC-R7-06: clamps reserved floor, excludes disconnected/test/orphaned shops + REMOVED + manualUnlinkAt, and maps CAS conflicts to 409', async () => {
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const db = createD1(sqlite);
    const now = Date.now();

    sqlite
      .prepare(
        `INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, environment, created_at, updated_at)
         VALUES ('s-live', 'shopee', '1001', 'Live Shopee', 'ACTIVE', 'live', ?, ?),
                ('s-revoked', 'shopee', '1002', 'Revoked Shopee', 'REAUTH_REQUIRED', 'live', ?, ?),
                ('s-test', 'lazada', '2002', 'Test Lazada', 'ACTIVE', 'test', ?, ?)`
      )
      .run(now, now, now, now, now, now);

    sqlite
      .prepare(
        `INSERT INTO inventory (id, sku, barcode, product_name, shelf_location, stock_quantity, reserved_quantity, min_stock_alert, cost_price, selling_price, updated_at)
         VALUES ('inv-res', 'RES_CLAMP', 'RES_CLAMP', 'Reserved Clamp', 'A-01', 12, 5, 5, 10000, 20000, ?),
                ('inv-disc', 'DISC_SKU', 'DISC_SKU', 'Disconnected Shop SKU', 'A-02', 50, 0, 5, 10000, 20000, ?),
                ('inv-unl', 'UNLINK_SKU', 'UNLINK_SKU', 'Manually Unlinked SKU', 'A-03', 40, 0, 5, 10000, 20000, ?)`
      )
      .run(now, now, now);

    // Marketplace available=2 + reserved_quantity=5 -> physical targetStock=7 (available=2, never below reserved 5)
    seedCatalogVariant(sqlite, {
      channel: 'shopee',
      shopId: '1001',
      itemId: '901',
      variantId: '9001',
      externalSku: 'RES_CLAMP',
      title: 'Reserved Clamp',
      stockQuantity: 2,
      changedAt: now,
    });
    // Disconnected, test, and orphaned shop variants MUST be ignored
    seedCatalogVariant(sqlite, {
      channel: 'shopee',
      shopId: '1002',
      itemId: '902',
      variantId: '9002',
      externalSku: 'DISC_SKU',
      title: 'Revoked Shop Variant',
      stockQuantity: 999,
      changedAt: now,
    });
    seedCatalogVariant(sqlite, {
      channel: 'lazada',
      shopId: '2002',
      itemId: '903',
      variantId: '9003',
      externalSku: 'DISC_SKU',
      title: 'Test Shop Variant',
      stockQuantity: 888,
      changedAt: now,
    });
    seedCatalogVariant(sqlite, {
      channel: 'shopee',
      shopId: '9999', // orphaned: not in shops table
      itemId: '904',
      variantId: '9004',
      externalSku: 'DISC_SKU',
      title: 'Orphaned Shop Variant',
      stockQuantity: 777,
      changedAt: now,
    });
    // REMOVED stale status
    seedCatalogVariant(sqlite, {
      channel: 'shopee',
      shopId: '1001',
      itemId: '905',
      variantId: '9005',
      externalSku: 'REMOVED_SKU',
      title: 'Removed Item',
      stockQuantity: 100,
      status: 'REMOVED',
      changedAt: now,
    });
    // manualUnlinkAt set -> must be skipped by unmapped SKU matching
    sqlite
      .prepare(
        `INSERT INTO inventory_catalog_variants (channel, shop_id, item_id, variant_id, content_json, changed_at, last_seen_revision, retired_at)
         VALUES ('shopee', '1001', '906', '9006', ?, ?, 1, NULL)`
      )
      .run(
        JSON.stringify({
          externalItemId: '906',
          externalVariantId: '9006',
          externalSku: 'UNLINK_SKU',
          title: 'Unlinked Item',
          price: 20000,
          stockQuantity: 15,
          stockSource: 'SHOPEE_AVAILABLE',
          status: 'NORMAL',
          manualUnlinkAt: now - 1000,
        }),
        now
      );

    // Also seed a new missing SKU to test concurrent create CAS 409 conflict
    seedCatalogVariant(sqlite, {
      channel: 'shopee',
      shopId: '1001',
      itemId: '907',
      variantId: '9007',
      externalSku: 'CONCURRENT_NEW_SKU',
      title: 'Concurrent Create',
      stockQuantity: 25,
      changedAt: now,
    });

    const svc = new MarketplaceStockSyncService();
    const pv = await svc.previewMarketplaceStockSync(db, { createMissingSkus: true });
    assert.equal(pv.skippedStaleVariantsCount, 1);
    assert.equal(pv.updates.length, 1);
    assert.equal(pv.updates[0].sku, 'RES_CLAMP');
    assert.equal(pv.updates[0].targetStock, 7); // observedAvailable 2 + reserved 5 = 7
    assert.equal(pv.updates[0].targetAvailable, 2);
    assert.equal(pv.creates.length, 1);
    assert.equal(pv.creates[0].sku, 'CONCURRENT_NEW_SKU');

    // Mid-flight race between apply's internal preview and db.batch -> 409 INVENTORY_CONFLICT
    const origBatch = db.batch.bind(db);
    const racedUpdateDb: any = {
      prepare: db.prepare.bind(db),
      async batch(stmts: any[]) {
        sqlite.prepare(`UPDATE inventory SET stock_quantity = 99 WHERE sku = 'RES_CLAMP'`).run();
        return origBatch(stmts);
      },
    };
    await assert.rejects(
      () =>
        svc.applyMarketplaceStockSync(racedUpdateDb, {
          confirmed: true,
          previewToken: pv.previewToken,
          createMissingSkus: true,
          operatorId: 'admin',
        }),
      (err: any) => err instanceof InventoryLedgerError && err.code === 'INVENTORY_CONFLICT' && err.httpStatus === 409
    );

    // Mid-flight race on concurrent creation of CONCURRENT_NEW_SKU -> 409 INVENTORY_CONFLICT & rolled-back chunk
    sqlite.prepare(`UPDATE inventory SET stock_quantity = 12 WHERE sku = 'RES_CLAMP'`).run();
    const pvFresh = await svc.previewMarketplaceStockSync(db, { createMissingSkus: true });
    let batchCallCount = 0;
    const racedCreateDb: any = {
      prepare: db.prepare.bind(db),
      async batch(stmts: any[]) {
        batchCallCount++;
        if (batchCallCount === 2) {
          sqlite
            .prepare(
              `INSERT INTO inventory (id, sku, barcode, product_name, shelf_location, stock_quantity, reserved_quantity, min_stock_alert, cost_price, selling_price, updated_at)
               VALUES ('inv-race', 'CONCURRENT_NEW_SKU', 'CONCURRENT_NEW_SKU', 'Race SKU', 'A-01', 10, 0, 5, 0, 0, ?)`
            )
            .run(now);
        }
        return origBatch(stmts);
      },
    };
    await assert.rejects(
      () =>
        svc.applyMarketplaceStockSync(racedCreateDb, {
          confirmed: true,
          previewToken: pvFresh.previewToken,
          createMissingSkus: true,
          operatorId: 'admin',
        }),
      (err: any) => err instanceof InventoryLedgerError && err.code === 'INVENTORY_CONFLICT' && err.httpStatus === 409
    );
    const leakedCreateLedger = sqlite
      .prepare(`SELECT COUNT(*) AS cnt FROM stock_movements_ledger WHERE sku = 'CONCURRENT_NEW_SKU'`)
      .get() as { cnt: number };
    assert.equal(leakedCreateLedger.cnt, 0);
  });

  it('TC-R7-07: clamps future client minUpdatedAt on refresh-catalog and never auto-enqueues TikTok SYNC_CATALOG when revision===0 & updatedAt===null', async () => {
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const db = createD1(sqlite);
    const bucket = createR2();
    const now = Date.now();
    const registry = new ConnectorRegistry();

    const encToken = await encryptSecret('tok-live', MASTER_KEY);
    sqlite
      .prepare(
        `INSERT INTO shops (id, channel, shop_id, shop_name, partner_id, partner_key, access_token, refresh_token, token_expire_at, app_category, auth_status, environment, sync_orders, created_at, updated_at)
         VALUES ('s-sp', 'shopee', '1001', 'Shopee Live', 'PID', ?, ?, ?, ?, 'inhouse', 'ACTIVE', 'live', 1, ?, ?),
                ('s-tt', 'tiktok', '7494533412491856679', 'TikTok Live', NULL, NULL, NULL, NULL, NULL, 'bridge', 'ACTIVE', 'live', 1, ?, ?)`
      )
      .run(encToken, encToken, encToken, now + 14_400_000, now, now, now, now);

    sqlite
      .prepare(
        `INSERT INTO tiktok_bridge_sessions (shop_id, status, source_mode, profile_key, last_heartbeat_at, updated_at)
         VALUES ('7494533412491856679', 'CONNECTED_VERIFIED', 'TIKTOK_SELLER_CENTER_PRIVATE_ENDPOINT', 'prof_tt', ?, ?)`
      )
      .run(now - 30_000, now);

    registry.register({
      manifest: { channelId: 'shopee', displayName: 'Shopee', supportsOrders: true, supportsCatalog: true } as any,
      async fetchOrders() {
        return { orders: [], hasMore: false };
      },
      async fetchProducts() {
        return {
          channelId: 'shopee',
          shopId: '1001',
          hasMore: false,
          products: [
            {
              externalItemId: 'item-1',
              externalVariantId: 'var-1',
              externalSku: 'CLOCK_SKU',
              title: 'Clock Test',
              variantName: null,
              price: 10000,
              stockQuantity: 10,
              stockSource: 'SHOPEE_AVAILABLE',
              status: 'NORMAL',
            },
          ],
        };
      },
    } as any);

    // Future client clock (now + 10 hours) must be clamped to serverNow so completed shop does NOT loop 60x
    const wrappedApp = new Hono<any>();
    wrappedApp.use('*', async (c, next) => {
      c.set('staffClaims', { sub: 'admin-1', role: 'ADMIN', shopIds: ['1001', '7494533412491856679'] });
      await next();
    });
    wrappedApp.route(
      '/api/v1/inventory',
      createInventoryRoutes({
        enforceRbac() {},
        connectorRegistry: registry,
        resolveCatalogAuth: async (_c, q) => ({
          channelId: q.channel as any,
          shopId: q.shopId,
          credentials: { channelId: q.channel as any, shopId: q.shopId, accessToken: 'tok-live', partnerId: '1', partnerKey: 'k' } as any,
        }),
      })
    );

    const env = { DB: db, BUCKET: bucket, OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY } as any;
    const res = await wrappedApp.fetch(
      new Request('https://omihub.test/api/v1/inventory/marketplace-stock/refresh-catalog', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ channel: 'shopee', shopId: '1001', minUpdatedAt: Date.now() + 36_000_000 }),
      }),
      env
    );
    assert.equal(res.status, 200);
    const body = (await res.json()) as any;
    assert.equal(body.data.hasMore, false);
    assert.ok(body.data.anchorUpdatedAt <= Date.now());

    // CronReconcilerService: returns-only TikTok shop (catalog checkpoint revision===0 && updatedAt===null) must NOT enqueue SYNC_CATALOG
    registry.register({
      manifest: { channelId: 'tiktok', displayName: 'TikTok', supportsOrders: true, supportsCatalog: false } as any,
    } as any);
    const cron = new CronReconcilerService(new WebhookIngestionService());
    const cronReport = await cron.runCycle({
      db,
      bucket,
      registry,
      masterEncryptionKey: MASTER_KEY,
    });
    assert.equal(cronReport.errorCount, 0);
    const ttkCmdRows = sqlite
      .prepare("SELECT value FROM system_auth_settings WHERE key LIKE 'tiktok_cmd::7494533412491856679::%'")
      .all() as Array<{ value: string }>;
    const cmdTypes = ttkCmdRows.map((r) => JSON.parse(r.value).type);
    assert.ok(cmdTypes.includes('SYNC_RETURNS'));
    assert.equal(cmdTypes.includes('SYNC_CATALOG'), false);
  });
});
