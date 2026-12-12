import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';
import {
  TikTokRemoteQueueError,
  TikTokRemoteQueueService,
} from '../../services/app/src/modules/channels/tiktok/tiktok-remote-queue.service.ts';
import { registerOrderRoutes } from '../../services/app/src/modules/orders/orders.routes.ts';
import { OrderReturnsService } from '../../services/app/src/modules/orders/order-returns.service.ts';
import { hydrateReturnOrderIntoOrderCore } from '../../services/app/src/modules/orders/order-returns-core-enricher.ts';
import { ShippingLabelService } from '../../services/app/src/modules/orders/shipping-label.service.ts';
import { PosService } from '../../services/app/src/modules/pos/pos.service.ts';
import { ConnectorRegistry } from '../../services/app/src/core/connector-registry.ts';
import { InventoryLedgerService } from '../../services/app/src/modules/inventory/inventory-ledger.service.ts';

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

describe('R39 SSOT P1: Cross-Domain Consistency, Core Bridge Queue & Loopback Elimination', () => {
  it('TC-SSOT-BR-01: FETCH_LABELS validates 1..20 orderSns, deduplicates active commands, and is enqueued by POST /api/v1/orders/print-labels', async () => {
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const db = createD1(sqlite);
    const { bucket } = createR2();
    const now = Date.now();

    sqlite
      .prepare(
        `INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, environment, created_at, updated_at)
         VALUES ('s_ttk', 'tiktok', '3001', 'TikTok Main', 'ACTIVE', 'live', ?, ?)`
      )
      .run(now, now);
    sqlite
      .prepare(
        `INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, buyer_name, tracking_number, shipping_carrier, created_at, updated_at)
         VALUES ('ord_1', '3001', 'TTK_ORDER_1001', 'tiktok', 'PROCESSED', 'CHO_IN_DON', 120000, 'VND', 'Nguyen Van A', 'TTKTRK001', 'J&T Express', ?, ?)`
      )
      .run(now - 60_000, now - 60_000);

    const queueSvc = new TikTokRemoteQueueService();
    await assert.rejects(
      () => queueSvc.enqueueCommand(db, { shopId: '3001', type: 'FETCH_LABELS', requestedBy: 'op1', orderSns: [] }),
      (err: unknown) => err instanceof TikTokRemoteQueueError && err.httpStatus === 400
    );

    const app = new Hono<any>();
    app.use('*', async (c, next) => {
      c.set('staffClaims', { sub: 'admin_1', role: 'ADMIN', allowedShopIds: ['*'] });
      await next();
    });
    registerOrderRoutes(app, {
      orderService: {} as any,
      orderReturnsService: new OrderReturnsService(),
      orderTimestampReconciler: {} as any,
      lazadaOrderReconciler: {} as any,
      orderTrackingPaymentReconciler: {} as any,
      orderLogisticsTimelineService: {} as any,
      labelService: new ShippingLabelService(),
      manifestService: {} as any,
      analyticsService: {} as any,
      inventoryLedgerService: new InventoryLedgerService(),
      registry: new ConnectorRegistry(),
      getTokenManagerService: () => ({} as any),
      resolveMasterKey: () => MASTER_KEY,
      enforceStaffRbac() {},
      isForbiddenError: () => false,
    });

    const env = {
      ENVIRONMENT: 'test',
      DB: db,
      BUCKET: bucket,
      REPORTS_BUCKET: bucket,
      OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
      OMIHUB_JWT_SECRET: 'r39-ssot-test-jwt-secret-32-bytes!',
    } as any;
    const res1 = await app.fetch(
      new Request('https://omihub.test/api/v1/orders/print-labels', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ shopId: '3001', orderSns: ['TTK_ORDER_1001'] }),
      }),
      env
    );
    assert.equal(res1.status, 200, `Expected 200 but got ${res1.status}: ${await res1.clone().text()}`);
    const json1 = (await res1.json()) as any;
    assert.equal(json1.success, true);
    assert.equal(json1.data.tiktokBridgeStatus.queuedCommands.length, 1);
    assert.equal(json1.data.tiktokBridgeStatus.queuedCommands[0].deduplicated, false);
    assert.deepEqual(json1.data.tiktokBridgeStatus.offlineOrStaleShops, ['3001']);

    // Second print request with forceRefresh while command is still QUEUED deduplicates cleanly
    const res2 = await app.fetch(
      new Request('https://omihub.test/api/v1/orders/print-labels', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ shopId: '3001', orderSns: ['TTK_ORDER_1001'], forceRefresh: true }),
      }),
      env
    );
    const json2 = (await res2.json()) as any;
    assert.equal(json2.data.tiktokBridgeStatus.queuedCommands[0].deduplicated, true);

    const row = sqlite
      .prepare("SELECT value FROM system_auth_settings WHERE key LIKE 'tiktok_cmd::3001::%'")
      .get() as { value: string };
    const storedCmd = JSON.parse(row.value);
    assert.equal(storedCmd.type, 'FETCH_LABELS');
    assert.deepEqual(storedCmd.orderSns, ['TTK_ORDER_1001']);
  });

  it('TC-SSOT-BR-02: POST /api/v1/returns/sync exposes explicit tiktokBridgeStatus and Core launcher handles FETCH_LABELS cleanly', async () => {
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const db = createD1(sqlite);
    const now = Date.now();

    sqlite
      .prepare(
        `INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, environment, created_at, updated_at)
         VALUES ('s_ttk', 'tiktok', '3001', 'TikTok Live', 'ACTIVE', 'live', ?, ?)`
      )
      .run(now, now);
    sqlite
      .prepare(
        `INSERT INTO tiktok_bridge_sessions (shop_id, status, source_mode, profile_key, last_heartbeat_at, updated_at)
         VALUES ('3001', 'CONNECTED_VERIFIED', 'TIKTOK_SELLER_CENTER_PRIVATE_ENDPOINT', 'prof_3001', ?, ?)`
      )
      .run(now - 10_000, now);

    const svc = new OrderReturnsService();
    const res = await svc.syncLiveReturns(db, {
      registry: new ConnectorRegistry(),
      masterEncryptionKey: MASTER_KEY,
    });
    assert.equal(res.tiktokQueuedShops, 1);
    assert.deepEqual(res.tiktokBridgeStatus.queuedShops, ['3001']);
    assert.deepEqual(res.tiktokBridgeStatus.bridgeOnlineShops, ['3001']);

    const launcherCode = fs.readFileSync(
      path.resolve(process.cwd(), 'services/app/src/modules/channels/tiktok/tiktok-local-launcher.mjs'),
      'utf8'
    );
    assert.ok(launcherCode.includes("cmd.type === 'FETCH_LABELS'"));
    assert.ok(launcherCode.includes('async function executeFetchLabelsForShop'));
  });

  it('TC-SSOT-BR-03: FE returns, print, bootstrap, and sales-report contain ZERO direct 127.0.0.1:19510 loopback references', () => {
    const filesToCheck = [
      'apps/fe/js/orders/order-returns-manager.js',
      'apps/fe/js/orders/order-print-manager.js',
      'apps/fe/js/dashboard/omihub-live-bootstrap.js',
      'apps/fe/js/analytics/sales-report.js',
      'services/app/src/modules/channels/finance-sync.service.ts',
    ];
    for (const rel of filesToCheck) {
      const code = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      assert.equal(code.includes('19510'), false, `${rel} must contain ZERO references to port 19510`);
    }
  });

  it('TC-SSOT-BR-04: tiktok-chrome-connect.js on mobile/iPhone NEVER invokes direct loopback 127.0.0.1:19510 and routes via Core queue', async () => {
    const code = fs.readFileSync(
      path.resolve(process.cwd(), 'apps/fe/js/channels/tiktok-chrome-connect.js'),
      'utf8'
    );
    const fetchCalls: string[] = [];
    const apiCalls: Array<{ method: string; url: string; body: any }> = [];

    const docObj: any = {
      readyState: 'complete',
      getElementById: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
    };
    const windowObj: any = {
      innerWidth: 390,
      location: { hash: '' },
      localStorage: { getItem: () => 'tok_staff', setItem() {}, removeItem() {} },
      showToast() {},
      omihubLiveApi: {
        request: async (method: string, url: string, opts: any) => {
          apiCalls.push({ method, url, body: opts?.body });
          if (url === '/api/v1/channels/tiktok/bridge/commands') {
            return { ok: true, status: 201, json: { success: true, data: { command: { id: 'cmd_m_1', status: 'QUEUED' } } } };
          }
          if (url.startsWith('/api/v1/channels/tiktok/bridge/commands/cmd_m_1')) {
            return { ok: true, status: 200, json: { success: true, data: { command: { id: 'cmd_m_1', status: 'COMPLETED', result: { completed: true, pagesSynced: 1, variantsSynced: 10 } } } } };
          }
          return { ok: true, status: 200, json: { success: true, data: { alreadyConnected: false } } };
        },
      },
    };
    windowObj.window = windowObj;
    windowObj.document = docObj;

    const ctx: any = {
      window: windowObj,
      document: docObj,
      navigator: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148' },
      fetch: async (url: string) => {
        fetchCalls.push(String(url));
        throw new Error(`Mobile browser must NOT call direct fetch(${url})`);
      },
      AbortController,
      setTimeout,
      clearTimeout,
      Promise,
      Date,
      Set,
      Map,
      Array,
      Object,
      Number,
      String,
      Boolean,
      Math,
      JSON,
      encodeURIComponent,
      __OMIHUB_TIKTOK_POLL_MS__: 5,
    };
    ctx.globalThis = ctx;
    vm.runInNewContext(code, ctx);

    await windowObj.OmiHubTikTokBridge.oneClickLogin('3001');
    await windowObj.OmiHubTikTokBridge.syncShopCatalog('3001', { remoteTimeoutMs: 50 });
    assert.equal(fetchCalls.length, 0, 'Mobile browser must make 0 loopback fetch calls during connect & catalog sync');
    assert.ok(apiCalls.some((c) => c.url === '/api/v1/channels/tiktok/bridge/commands'));
  });

  it('TC-SSOT-BR-05: inventory-subtabs-mobile.js surfaces multiPoolConflicts, snapshot exclusions, and unknown cost on Desktop (table) & Mobile (0 tables)', () => {
    const coreSrc = fs.readFileSync(path.resolve(process.cwd(), 'apps/fe/js/inventory/inventory-core-state.js'), 'utf8');
    const ledgerSrc = fs.readFileSync(path.resolve(process.cwd(), 'apps/fe/js/inventory/inventory-ledger.js'), 'utf8');
    const mobCode = fs.readFileSync(path.resolve(process.cwd(), 'apps/fe/js/inventory/inventory-subtabs-mobile.js'), 'utf8');
    const shopPoolViewCode = fs.readFileSync(path.resolve(process.cwd(), 'apps/fe/js/inventory/inventory-shop-pool-view.js'), 'utf8');
    const whCode = fs.readFileSync(path.resolve(process.cwd(), 'apps/fe/js/inventory/warehouse-inventory.js'), 'utf8');
    const rootEl = { id: 'inventory-dynamic-root', innerHTML: '', style: {} };
    const panelEl = { id: 'view-product-list', innerHTML: '', style: { display: 'block' } };
    const docObj: any = {
      readyState: 'complete',
      body: { getAttribute: () => null, appendChild() {}, querySelectorAll: () => [] },
      getElementById: (id: string) => (id === 'inventory-dynamic-root' ? rootEl : id === 'view-product-list' ? panelEl : null),
      createElement: () => ({ id: '', innerHTML: '', style: {} }),
      querySelectorAll: () => [],
      addEventListener() {},
    };
    const previewData = {
      poolRuntimeEnabled: false,
      createMissingSkus: true,
      updatedCount: 0,
      createdCount: 1,
      unchangedCount: 0,
      skippedComboVariantsCount: 1,
      skippedIncompleteSnapshotVariantsCount: 3,
      skippedStaleSnapshotVariantsCount: 2,
      skippedUnknownStockCount: 1,
      skippedUnknownStockSourceCount: 1,
      skippedMultiPoolConflictsCount: 1,
      multiPoolConflicts: [
        { sku: 'SKU_CONFLICT', pools: [{ poolId: 'P1', poolName: 'Kho Bac', minStock: 10 }, { poolId: 'P2', poolName: 'Kho Nam', minStock: 20 }] },
      ],
      unmatchedMasterSkusCount: 0,
      updates: [],
      creates: [
        { sku: 'NEW_SKU_NOCOST', productName: 'San pham moi', targetStock: 15, costPrice: null, costStatus: 'UNKNOWN', sellingPrice: null, sellingPriceStatus: 'UNKNOWN', sources: [{ channel: 'tiktok', stockQuantity: 15 }] },
      ],
      previewToken: 'tok_ui',
    };
    const apiReq = async (_m: string, url: string) => {
      if (url.includes('/marketplace-stock/preview')) return { ok: true, json: { success: true, data: previewData } };
      return { ok: true, json: { success: true, data: { items: [], total: 0, tabCounts: { all: 0, active: 0, lowStock: 0, outOfStock: 0, hidden: 0 }, pools: [] } } };
    };
    const winObj: any = { innerWidth: 390, location: { hash: '' }, omihubLiveApi: { request: apiReq }, apiRequest: apiReq, showToast() {} };
    winObj.window = winObj;
    winObj.document = docObj;

    const ctx: any = { window: winObj, document: docObj, setTimeout, clearTimeout, Date, Set, Map, Array, Number, String, Boolean, Object, Math, Promise, JSON, encodeURIComponent, URLSearchParams, URL };
    ctx.globalThis = ctx;
    vm.runInNewContext(coreSrc, ctx);
    vm.runInNewContext(ledgerSrc, ctx);
    vm.runInNewContext(mobCode, ctx);
    vm.runInNewContext(shopPoolViewCode, ctx);
    vm.runInNewContext(whCode, ctx);

    return winObj.OmiHubInventory.openMarketplaceStockSyncPanel().then(() => {
      assert.ok(rootEl.innerHTML.includes('SKU_CONFLICT'));
      assert.ok(rootEl.innerHTML.includes('Chưa quét xong: 3'));
      assert.ok(rootEl.innerHTML.includes('Chưa có giá vốn'));
      assert.equal(rootEl.innerHTML.includes('<table'), false, 'Mobile panel must render 0 <table> elements');

      winObj.innerWidth = 1366;
      return winObj.OmiHubInventory.loadMarketplaceStockPreview();
    }).then(() => {
      assert.ok(rootEl.innerHTML.includes('id="r35-mkt-sync-table"'));
      assert.ok(rootEl.innerHTML.includes('Chưa có giá vốn'));
    });
  });

  it('TC-SSOT-BR-06: hydrateReturnOrderIntoOrderCore never regresses orders.updated_at on timestamp repair and PosService fails closed on D1 error', async () => {
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const db = createD1(sqlite);
    const newerTs = Date.now();
    const olderTs = newerTs - 3600_000;

    sqlite
      .prepare(
        `INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at)
         VALUES ('ord_1', '1001', 'ORD_TS_KEEP', 'shopee', 'RETURNED', 'DA_GIAO_HANG', 90000, 'VND', 1000, ?)`
      )
      .run(newerTs);

    await hydrateReturnOrderIntoOrderCore(db, {
      channel: 'shopee',
      shopId: '1001',
      orderSn: 'ORD_TS_KEEP',
      createdAtMs: olderTs - 600_000,
      updatedAtMs: olderTs,
      repairTimestamps: true,
    });

    const row = sqlite.prepare(`SELECT created_at, updated_at FROM orders WHERE order_sn = 'ORD_TS_KEEP'`).get() as {
      created_at: number;
      updated_at: number;
    };
    assert.equal(row.created_at, olderTs - 600_000);
    assert.equal(row.updated_at, newerTs, 'Timestamp repair must NEVER regress orders.updated_at');

    const pos = new PosService();
    const brokenDb = {
      prepare() {
        return {
          bind() {
            return {
              async first() {
                throw new Error('D1_INTERNAL_IO_ERROR');
              },
            };
          },
        };
      },
    } as any;
    await assert.rejects(
      () => pos.checkout(brokenDb, { items: [{ sku: 'A', quantity: 1, price: 1000 }] }),
      /D1_INTERNAL_IO_ERROR/
    );
  });

  it('TC-SSOT-BR-07: FETCH_LABELS completion marks FAILED when core upload fails with cachedCount === 0 (no dead fetchedCount === 0 && coreError branch)', () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), 'services/app/src/modules/channels/tiktok/tiktok-local-launcher.mjs'),
      'utf8'
    );
    assert.equal(src.includes('labelData.fetchedCount === 0 && labelData.coreError'), false);
    assert.match(src, /const failedCoreUpload = Boolean\(labelData\.coreError\) && labelData\.cachedCount === 0;/);
    assert.match(src, /status:\s*failedCoreUpload \? 'FAILED' : 'COMPLETED'/);
  });

  it('TC-SSOT-BR-08: POST /api/v1/orders/print-labels chunks 25 TikTok orders into 2 Core FETCH_LABELS commands (20 + 5) and surfaces queue errors explicitly', async () => {
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const db = createD1(sqlite);
    const { bucket } = createR2();
    const now = Date.now();

    sqlite
      .prepare(
        `INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, environment, created_at, updated_at)
         VALUES ('s_ttk_25', 'tiktok', '3001', 'TikTok 25', 'ACTIVE', 'live', ?, ?)`
      )
      .run(now, now);

    const insOrd = sqlite.prepare(
      `INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, buyer_name, tracking_number, shipping_carrier, created_at, updated_at)
       VALUES (?, '3001', ?, 'tiktok', 'PROCESSED', 'CHO_IN_DON', 100000, 'VND', 'Buyer', ?, 'J&T', ?, ?)`
    );
    const orderSns: string[] = [];
    for (let i = 1; i <= 25; i++) {
      const sn = `TTK_CHUNK_${String(i).padStart(2, '0')}`;
      orderSns.push(sn);
      insOrd.run(`ord_c_${i}`, sn, `TRK_${i}`, now - 60_000, now - 60_000);
    }

    const app = new Hono<any>();
    app.use('*', async (c, next) => {
      c.set('staffClaims', { sub: 'admin_1', role: 'ADMIN', allowedShopIds: ['*'] });
      await next();
    });
    registerOrderRoutes(app, {
      orderService: {} as any,
      orderReturnsService: new OrderReturnsService(),
      orderTimestampReconciler: {} as any,
      lazadaOrderReconciler: {} as any,
      orderTrackingPaymentReconciler: {} as any,
      orderLogisticsTimelineService: {} as any,
      labelService: new ShippingLabelService(),
      manifestService: {} as any,
      analyticsService: {} as any,
      inventoryLedgerService: new InventoryLedgerService(),
      registry: new ConnectorRegistry(),
      getTokenManagerService: () => ({} as any),
      resolveMasterKey: () => MASTER_KEY,
      enforceStaffRbac() {},
      isForbiddenError: () => false,
    });

    const env = {
      ENVIRONMENT: 'test',
      DB: db,
      BUCKET: bucket,
      REPORTS_BUCKET: bucket,
      OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
      OMIHUB_JWT_SECRET: 'r39-ssot-test-jwt-secret-32-bytes!',
    } as any;

    const res1 = await app.fetch(
      new Request('https://omihub.test/api/v1/orders/print-labels', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ shopId: '3001', orderSns }),
      }),
      env
    );
    assert.equal(res1.status, 200);
    const json1 = (await res1.json()) as any;
    const bridge1 = json1.data.tiktokBridgeStatus;
    assert.equal(bridge1.queuedCommands.length, 2, '25 orders must be chunked into 2 Core FETCH_LABELS commands (20 + 5)');
    assert.deepEqual(
      bridge1.queuedCommands.map((c: any) => c.orderCount),
      [20, 5]
    );
    assert.equal(bridge1.partialQueueFailure, false);
    assert.deepEqual(bridge1.failedQueueCommands, []);

    // Explicit failure surfacing test when TikTok queue throws on invalid command write
    insOrd.run('ord_c_fail_1', 'TTK_CHUNK_FAIL_01', 'TRK_FAIL_01', now - 30_000, now - 30_000);
    const origEnqueue = TikTokRemoteQueueService.prototype.enqueueCommand;
    TikTokRemoteQueueService.prototype.enqueueCommand = async () => {
      throw new TikTokRemoteQueueError('QUEUE_WRITE_UNAVAILABLE', 503, 'Simulated bridge queue unavailable');
    };
    try {
      const resFail = await app.fetch(
        new Request('https://omihub.test/api/v1/orders/print-labels', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ shopId: '3001', orderSns: ['TTK_CHUNK_FAIL_01'] }),
        }),
        env
      );
      assert.equal(resFail.status, 200);
      const jsonFail = (await resFail.json()) as any;
      assert.equal(jsonFail.data.tiktokBridgeStatus.partialQueueFailure, true);
      assert.equal(jsonFail.data.tiktokBridgeStatus.failedQueueCommands.length, 1);
      assert.equal(jsonFail.data.tiktokBridgeStatus.failedQueueCommands[0].code, 'QUEUE_WRITE_UNAVAILABLE');
    } finally {
      TikTokRemoteQueueService.prototype.enqueueCommand = origEnqueue;
    }
  });
});
