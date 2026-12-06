import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { DatabaseSync } from 'node:sqlite';
import workerApp from '../../services/app/src/index.ts';
import { ConnectorRegistry } from '../../services/app/src/core/connector-registry.ts';
import { StaffAuthService } from '../../services/app/src/modules/auth/staff-auth.service.ts';
import { TokenManagerService } from '../../services/app/src/modules/auth/token-manager.service.ts';
import { LazadaOmsConnector, parseLazadaTimestampMs } from '../../services/app/src/modules/channels/lazada/lazada.connector.ts';
import { OrderReturnsService } from '../../services/app/src/modules/orders/order-returns.service.ts';
import { hydrateReturnOrderIntoOrderCore } from '../../services/app/src/modules/orders/order-returns-core-enricher.ts';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';

function applyMigrations(sqlite: DatabaseSync) {
  const migrationsDir = path.resolve(import.meta.dirname, '../../services/app/migrations');
  for (const f of fs.readdirSync(migrationsDir).filter((x) => x.endsWith('.sql')).sort()) {
    sqlite.exec(fs.readFileSync(path.join(migrationsDir, f), 'utf8'));
  }
}

async function seedEnv(sqlite: DatabaseSync) {
  applyMigrations(sqlite);
  const db = createD1(sqlite);
  const { bucket } = createR2();
  const now = Date.now();
  sqlite.exec(`
    INSERT INTO tenants (id, name, created_at) VALUES ('inhouse_default', 'Shop Huy Van', ${now});
    INSERT INTO users (id, tenant_id, email, password_hash, full_name, role, allowed_shop_ids_json, status, created_at, updated_at)
    VALUES
      ('st_adm', 'inhouse_default', 'adm@shophuyvan.vn', 'hash', 'Admin', 'ADMIN', '["*"]', 'ACTIVE', ${now}, ${now}),
      ('st_op', 'inhouse_default', 'op@shophuyvan.vn', 'hash', 'Operator', 'OPERATOR', '["laz_1"]', 'ACTIVE', ${now}, ${now});
    INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, app_category, environment, created_at, updated_at)
    VALUES
      ('s_laz', 'lazada', 'laz_1', 'Lazada Main', 'ACTIVE', 'inhouse', 'live', ${now}, ${now}),
      ('s_ttk', 'tiktok', 'ttk_1', 'TikTok Main', 'ACTIVE', 'inhouse', 'live', ${now}, ${now});
  `);
  const env: any = {
    ENVIRONMENT: 'test',
    DB: db,
    BUCKET: bucket,
    REPORTS_BUCKET: bucket,
    OMIHUB_MASTER_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    OMIHUB_JWT_SECRET: 'r39-r4-test-jwt-secret-32-chars!!',
  };
  const authSvc = new StaffAuthService(env.OMIHUB_JWT_SECRET);
  const adminToken = await authSvc.issueJwt(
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
  const opToken = await authSvc.issueJwt(
    {
      id: 'st_op',
      tenantId: 'inhouse_default',
      email: 'op@shophuyvan.vn',
      fullName: 'Operator',
      role: 'OPERATOR',
      allowedShopIds: ['laz_1'],
      status: 'ACTIVE',
      createdAt: now,
    },
    { tv: 1, sv: 1 }
  );
  return { db, env, adminToken, opToken, now };
}

describe('Slice R4: Authoritative Return Timestamps & Stale Lazada Cleanup', () => {
  it('TC-R4-01: Lazada fetchReverseOrders reads nested line timestamps and filters >45d unless skipCutoffFilter is true', async () => {
    const now = Date.UTC(2026, 11, 6, 12, 0, 0);
    const recentCreate = now - 5 * 86_400_000;
    const recentModified = now - 2 * 86_400_000;
    const oldTradeCreate = now - 120 * 86_400_000;
    const oldModified = now - 90 * 86_400_000;

    assert.equal(
      parseLazadaTimestampMs('2026-10-05 14:30:00'),
      Date.parse('2026-10-05T14:30:00+07:00')
    );
    assert.equal(parseLazadaTimestampMs(null), null);
    assert.equal(parseLazadaTimestampMs('invalid'), null);

    const mockFetch = (async () =>
      new Response(
        JSON.stringify({
          code: '0',
          data: {
            reverse_orders: [
              {
                reverse_order_id: 'REV_RECENT_LINE',
                trade_order_id: '496521711408624',
                request_type: 'RETURN_REFUND',
                reverse_status: 'REQUEST_INITIATE',
                reverse_order_lines: [
                  {
                    reverse_order_line_id: 'L1',
                    seller_sku_id: 'COMBO2LOBOTTHONGCONGYUHAO',
                    return_order_line_gmt_create: recentCreate,
                    return_order_line_gmt_modified: recentModified,
                    trade_order_gmt_create: recentCreate - 86_400_000,
                    refund_amount: 75905,
                  },
                ],
              },
              {
                reverse_order_id: 'REV_OLD_STALE',
                trade_order_id: '406869157377252',
                request_type: 'RETURN_REFUND',
                reverse_status: 'REVERSE_COMPLETE',
                reverse_order_line_dto_list: [
                  {
                    reverse_order_line_id: 'L2',
                    seller_sku_id: 'OLD-SKU-1',
                    return_order_line_gmt_create: oldModified - 86_400_000,
                    return_order_line_gmt_modified: oldModified,
                    trade_order_gmt_create: oldTradeCreate,
                    refund_amount: 27200,
                  },
                ],
              },
            ],
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )) as typeof fetch;

    const connector = new LazadaOmsConnector(mockFetch);
    const fakeAuth: any = {
      shopId: 'laz_1',
      channel: 'lazada',
      credentials: { shopId: 'laz_1', partnerId: 'k', partnerKey: 's', environment: 'live' },
      tokens: { accessToken: 'tok' },
    };

    const defaultRes = await connector.fetchReverseOrders(fakeAuth, { nowMs: now });
    assert.equal(defaultRes.ok, true);
    assert.equal(defaultRes.items.length, 1);
    assert.equal(defaultRes.items[0].reverseOrderId, 'REV_RECENT_LINE');
    assert.equal(defaultRes.items[0].createTimeMs, recentCreate);
    assert.equal(defaultRes.items[0].updateTimeMs, recentModified);
    assert.equal(defaultRes.items[0].tradeOrderCreateTimeMs, recentCreate - 86_400_000);

    const allRes = await connector.fetchReverseOrders(fakeAuth, { nowMs: now, skipCutoffFilter: true });
    assert.equal(allRes.ok, true);
    assert.equal(allRes.items.length, 2);
    assert.equal(allRes.items[1].reverseOrderId, 'REV_OLD_STALE');
    assert.equal(allRes.items[1].updateTimeMs, oldModified);
  });

  it('TC-R4-02: fetchOrdersItemsBatchForHydration derives order timestamps without /order/get, and syncLiveReturns drops stale >45d Lazada items', async () => {
    const now = Date.UTC(2026, 11, 6, 12, 0, 0);
    const recentItemCreated = '2026-12-01 09:00:00 +0700';
    const recentItemUpdated = '2026-12-03 10:15:00 +0700';
    const staleItemCreated = '2026-08-01 08:00:00 +0700';
    const staleItemUpdated = '2026-08-05 11:00:00 +0700';

    const sqlite = new DatabaseSync(':memory:');
    const origEnsure = TokenManagerService.prototype.ensureValidShopAuth;
    try {
      const { db } = await seedEnv(sqlite);
      const mockFetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/reverse/getreverseordersforseller')) {
          return new Response(
            JSON.stringify({
              code: '0',
              result: {
                items: [
                  {
                    reverse_order_id: 'REV_NO_TS_RECENT',
                    trade_order_id: '700011112222',
                    status: 'REQUEST_INITIATE',
                    reverse_order_lines: [{ sku_id: 'S1', seller_sku: 'K1', paid_price: 50000 }],
                  },
                  {
                    reverse_order_id: 'REV_NO_TS_STALE',
                    trade_order_id: '700033334444',
                    status: 'REVERSE_COMPLETE',
                    reverse_order_lines: [{ sku_id: 'S2', seller_sku: 'K2', paid_price: 25000 }],
                  },
                ],
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        if (url.includes('/orders/items/get')) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  order_id: '700011112222',
                  order_items: [
                    {
                      order_item_id: 'oi_1',
                      order_id: '700011112222',
                      sku: 'K1',
                      name: 'Keo dan',
                      paid_price: 50000,
                      status: 'returned',
                      created_at: recentItemCreated,
                      updated_at: recentItemUpdated,
                    },
                  ],
                },
                {
                  order_id: '700033334444',
                  order_items: [
                    {
                      order_item_id: 'oi_2',
                      order_id: '700033334444',
                      sku: 'K2',
                      name: 'Hang cu',
                      paid_price: 25000,
                      status: 'returned',
                      created_at: staleItemCreated,
                      updated_at: staleItemUpdated,
                    },
                  ],
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        return new Response(JSON.stringify({ data: {} }), { status: 200 });
      }) as typeof fetch;

      const connector = new LazadaOmsConnector(mockFetch);
      const fakeAuth: any = {
        shopId: 'laz_1',
        channel: 'lazada',
        credentials: { shopId: 'laz_1', partnerId: 'k', partnerKey: 's', environment: 'live' },
        tokens: { accessToken: 'tok' },
      };

      const batch = await connector.fetchOrdersItemsBatchForHydration(fakeAuth, ['700011112222', '700033334444'], {
        detailFetchLimit: 0,
      });
      assert.equal(batch.orderMetaByOrderId.get('700011112222')?.createdAtMs, Date.parse('2026-12-01T09:00:00+07:00'));
      assert.equal(batch.orderMetaByOrderId.get('700011112222')?.updatedAtMs, Date.parse('2026-12-03T10:15:00+07:00'));

      TokenManagerService.prototype.ensureValidShopAuth = async () => fakeAuth;
      const reg = new ConnectorRegistry();
      reg.register(connector);
      const retSvc = new OrderReturnsService();
      const origNow = Date.now;
      Date.now = () => now;
      try {
        await retSvc.syncLiveReturns(db, {
          registry: reg,
          masterEncryptionKey: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
          shopId: 'laz_1',
        });
      } finally {
        Date.now = origNow;
      }

      const rows = sqlite.prepare('SELECT order_sn, created_at, updated_at FROM return_orders WHERE shop_id = ?').all('laz_1') as any[];
      assert.equal(rows.length, 1, 'Stale >45d Lazada reverse row MUST be skipped when resolved via /orders/items/get');
      assert.equal(rows[0].order_sn, '700011112222');
      assert.equal(rows[0].created_at, Date.parse('2026-12-01T09:00:00+07:00'));
      assert.equal(rows[0].updated_at, Date.parse('2026-12-03T10:15:00+07:00'));
    } finally {
      TokenManagerService.prototype.ensureValidShopAuth = origEnsure;
      sqlite.close();
    }
  });

  it('TC-R4-03: upsertMarketplaceReturn & hydrateReturnOrderIntoOrderCore never fabricate Date.now() and repair poisoned newer timestamps downward', async () => {
    const sqlite = new DatabaseSync(':memory:');
    try {
      const { db, now } = await seedEnv(sqlite);
      const retSvc = new OrderReturnsService();

      // 1. Missing source timestamps MUST persist as 0 (never Date.now())
      await retSvc.upsertMarketplaceReturn(db, {
        returnId: 'R_NO_TS',
        orderSn: 'ORD_NO_TS',
        shopId: 'laz_1',
        channel: 'lazada',
        rawStatus: 'REQUEST_INITIATE',
      });
      await hydrateReturnOrderIntoOrderCore(db, {
        channel: 'lazada',
        shopId: 'laz_1',
        orderSn: 'ORD_NO_TS',
        items: [{ sku: 'SKU-1', itemName: 'Item 1', quantity: 1, price: 20000 }],
      });
      const noTsRet = sqlite.prepare("SELECT created_at, updated_at FROM return_orders WHERE order_sn = 'ORD_NO_TS'").get() as any;
      const noTsOrd = sqlite.prepare("SELECT created_at, updated_at FROM orders WHERE order_sn = 'ORD_NO_TS'").get() as any;
      assert.equal(noTsRet.created_at, 0);
      assert.equal(noTsRet.updated_at, 0);
      assert.equal(noTsOrd.created_at, 0);
      assert.equal(noTsOrd.updated_at, 0);

      // 2. Poisoned 2026-12-06 sync timestamp gets repaired downward when authoritativeEventTs is true
      const poisonedTs = now;
      const realCreated = now - 10 * 86_400_000;
      const realUpdated = now - 7 * 86_400_000;
      await retSvc.upsertMarketplaceReturn(db, {
        returnId: 'R_POISONED',
        orderSn: 'ORD_POISONED',
        shopId: 'laz_1',
        channel: 'lazada',
        rawStatus: 'REQUEST_INITIATE',
        createdAtTs: poisonedTs,
        eventTs: poisonedTs,
      });
      await retSvc.upsertMarketplaceReturn(db, {
        returnId: 'R_POISONED',
        orderSn: 'ORD_POISONED',
        shopId: 'laz_1',
        channel: 'lazada',
        rawStatus: 'REQUEST_INITIATE',
        createdAtTs: realCreated,
        eventTs: realUpdated,
        authoritativeEventTs: true,
      });
      const fixed = sqlite.prepare("SELECT created_at, updated_at FROM return_orders WHERE order_sn = 'ORD_POISONED'").get() as any;
      assert.equal(fixed.created_at, realCreated);
      assert.equal(fixed.updated_at, realUpdated);
    } finally {
      sqlite.close();
    }
  });

  it('TC-R4-04: reconcileReturnTimestampsAndPruneStale enforces RBAC, supports dryRun, repairs recent rows, prunes >45d un-restocked, preserves restocked', async () => {
    const now = Date.now();
    const recentOrderTs = now - 12 * 86_400_000;
    const staleUnrestockedTs = now - 120 * 86_400_000;
    const staleRestockedTs = now - 95 * 86_400_000;
    const realRestockLedgerTs = now - 80 * 86_400_000;

    const sqlite = new DatabaseSync(':memory:');
    const origEnsure = TokenManagerService.prototype.ensureValidShopAuth;
    const origFetch = globalThis.fetch;
    try {
      const { db, env, adminToken, opToken } = await seedEnv(sqlite);

      // Seed 3 poisoned Lazada returns (all stamped with sync time = now)
      sqlite.exec(`
        INSERT INTO inventory (id, sku, product_name, stock_quantity, reserved_quantity, min_stock_alert, updated_at)
        VALUES ('inv_k1', 'K1_RESTOCK', 'Prod K1', 5, 0, 1, ${now});

        INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, created_at, updated_at)
        VALUES
          ('ord_recent', 'laz_1', '9001000001', 'lazada', 'RETURNED', 'CHO_XAC_NHAN', 50000, ${now}, ${now}),
          ('ord_old_un', 'laz_1', '9001000002', 'lazada', 'RETURNED', 'CHO_XAC_NHAN', 30000, ${now}, ${now}),
          ('ord_old_ok', 'laz_1', '9001000003', 'lazada', 'RETURNED', 'CHO_XAC_NHAN', 40000, ${now}, ${now}),
          ('ord_old_dmg', 'laz_1', '9001000004', 'lazada', 'RETURNED', 'CHO_XAC_NHAN', 20000, ${now}, ${now});

        INSERT INTO return_orders (id, order_sn, shop_id, channel, return_type, return_status, restocked, created_at, updated_at)
        VALUES
          ('ret:lazada:laz_1:R_RECENT', '9001000001', 'laz_1', 'lazada', 'RETURN_REFUND', 'PENDING', 0, ${now}, ${now}),
          ('ret:lazada:laz_1:R_OLD_UN', '9001000002', 'laz_1', 'lazada', 'RETURN_REFUND', 'SHIPPER_RETURNED', 0, ${now}, ${now}),
          ('ret:lazada:laz_1:R_OLD_OK', '9001000003', 'laz_1', 'lazada', 'RETURN_REFUND', 'RESTOCKED', 1, ${now}, ${now}),
          ('ret:lazada:laz_1:R_OLD_DMG', '9001000004', 'laz_1', 'lazada', 'RETURN_REFUND', 'RECEIVED', 0, ${now}, ${now});

        INSERT INTO stock_movements_ledger (id, idempotency_key, sku, shop_id, order_sn, movement_type, delta_physical, delta_reserved, physical_after, reserved_after, operator_id, note, created_at)
        VALUES ('mov_r4_keep', 'idem_r4_keep', 'K1_RESTOCK', 'laz_1', '9001000003', 'RETURN_RESTOCK', 1, 0, 6, 0, 'st_adm', 'keep', ${realRestockLedgerTs});

        -- Also simulate a cron-inserted order_event_ledger entry with event_ts = 0 (missing provider ts)
        INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, created_at, updated_at)
        VALUES ('ord_nots_cron', 'laz_1', '9001000099', 'lazada', 'RETURNED', 'CHO_XAC_NHAN', 15000, 0, 0);
        INSERT INTO order_event_ledger (event_id, channel, shop_id, order_sn, event_ts, status, outcome, payload_hash, created_at)
        VALUES ('ret_lazada_laz_1_RETURN_REFUND_R_NO_TS_CRON', 'lazada', 'laz_1', '9001000099', 0, 'RETURN_REFUND', 'APPLY_UPDATE', 'ret:R_NO_TS_CRON:REQUEST_INITIATE:0', ${now});
      `);

      // syncReturnsFromExistingData MUST NOT re-poison return_orders with created_at/now when order_event_ledger.event_ts = 0
      const bfSvc = new OrderReturnsService();
      await bfSvc.syncReturnsFromExistingData(db, { shopId: 'laz_1', nowMs: now });
      const cronRet = sqlite.prepare("SELECT created_at, updated_at FROM return_orders WHERE order_sn = '9001000099'").get() as any;
      assert.equal(cronRet.created_at, 0);
      assert.equal(cronRet.updated_at, 0);
      sqlite.exec("DELETE FROM return_orders WHERE order_sn = '9001000099'; DELETE FROM order_event_ledger WHERE order_sn = '9001000099';");

      // Invalid channel -> 400
      const badChRes = await workerApp.fetch(
        new Request('https://test.local/api/v1/returns/reconcile-timestamps', {
          method: 'POST',
          headers: { Authorization: `Bearer ${adminToken}`, 'content-type': 'application/json' },
          body: JSON.stringify({ channel: 'shopee' }),
        }),
        env
      );
      assert.equal(badChRes.status, 400);

      // RBAC check via HTTP route: OPERATOR MUST receive 403
      const forbiddenRes = await workerApp.fetch(
        new Request('https://test.local/api/v1/returns/reconcile-timestamps', {
          method: 'POST',
          headers: { Authorization: `Bearer ${opToken}`, 'content-type': 'application/json' },
          body: JSON.stringify({ channel: 'lazada', dryRun: true }),
        }),
        env
      );
      assert.equal(forbiddenRes.status, 403);

      const fakeAuth: any = {
        shopId: 'laz_1',
        channel: 'lazada',
        credentials: { shopId: 'laz_1', partnerId: 'k', partnerKey: 's', environment: 'live' },
        tokens: { accessToken: 'tok' },
      };
      TokenManagerService.prototype.ensureValidShopAuth = async () => fakeAuth;

      const mockLazadaFetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/reverse/getreverseordersforseller')) {
          return new Response(
            JSON.stringify({
              code: '0',
              data: {
                reverse_orders: [
                  {
                    reverse_order_id: 'R_RECENT',
                    trade_order_id: '9001000001',
                    reverse_status: 'REQUEST_INITIATE',
                    reverse_order_lines: [
                      { return_order_line_gmt_create: recentOrderTs, return_order_line_gmt_modified: recentOrderTs + 3600_000 },
                    ],
                  },
                ],
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        if (url.includes('/orders/items/get')) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  order_id: '9001000002',
                  order_items: [
                    { order_item_id: 'oi_a', order_id: '9001000002', sku: 'S1', name: 'Old 1', created_at: staleUnrestockedTs, updated_at: staleUnrestockedTs },
                  ],
                },
                {
                  order_id: '9001000003',
                  order_items: [
                    { order_item_id: 'oi_b', order_id: '9001000003', sku: 'S2', name: 'Old 2', created_at: staleRestockedTs, updated_at: staleRestockedTs },
                  ],
                },
                {
                  order_id: '9001000004',
                  order_items: [
                    { order_item_id: 'oi_c', order_id: '9001000004', sku: 'S3', name: 'Damaged Old', created_at: staleRestockedTs, updated_at: staleRestockedTs },
                  ],
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        return new Response(JSON.stringify({ data: {} }), { status: 200 });
      }) as typeof fetch;

      globalThis.fetch = mockLazadaFetch;
      const reg = new ConnectorRegistry();
      reg.register(new LazadaOmsConnector(mockLazadaFetch));
      const retSvc = new OrderReturnsService();

      const dryOut = await retSvc.reconcileReturnTimestampsAndPruneStale(db, {
        registry: reg,
        masterEncryptionKey: env.OMIHUB_MASTER_ENCRYPTION_KEY,
        channel: 'lazada',
        staleDays: 45,
        dryRun: true,
        nowMs: now,
      });
      assert.equal(dryOut.dryRun, true);
      assert.equal(dryOut.inspected, 4);
      assert.equal(dryOut.prunedStale, 1);
      assert.equal(dryOut.preservedRestocked, 2);
      assert.equal(dryOut.repairedTimestamps, 3);
      assert.equal((sqlite.prepare('SELECT COUNT(*) AS cnt FROM return_orders').get() as any).cnt, 4, 'dryRun must not mutate D1');

      // Omitted dryRun on HTTP route MUST default to dryRun=true
      const defaultDryHttp = await workerApp.fetch(
        new Request('https://test.local/api/v1/returns/reconcile-timestamps', {
          method: 'POST',
          headers: { Authorization: `Bearer ${adminToken}`, 'content-type': 'application/json' },
          body: JSON.stringify({ channel: 'lazada' }),
        }),
        env
      );
      assert.equal(defaultDryHttp.status, 200);
      const defaultDryBody = await defaultDryHttp.json() as any;
      assert.equal(defaultDryBody.data.dryRun, true);
      assert.equal((sqlite.prepare('SELECT COUNT(*) AS cnt FROM return_orders').get() as any).cnt, 4);

      // Execute apply via HTTP route (ADMIN)
      const applyHttp = await workerApp.fetch(
        new Request('https://test.local/api/v1/returns/reconcile-timestamps', {
          method: 'POST',
          headers: { Authorization: `Bearer ${adminToken}`, 'content-type': 'application/json' },
          body: JSON.stringify({ channel: 'lazada', staleDays: 45, dryRun: false }),
        }),
        env
      );
      assert.equal(applyHttp.status, 200);
      const body = await applyHttp.json() as any;
      assert.equal(body.data.prunedStale, 1);
      assert.equal(body.data.preservedRestocked, 2);
      assert.equal(body.data.repairedTimestamps, 3);

      const remaining = sqlite.prepare('SELECT id, order_sn, created_at, updated_at FROM return_orders ORDER BY order_sn').all() as any[];
      assert.equal(remaining.length, 3);
      const oldUnrestockedLeft = remaining.find((r) => r.order_sn === '9001000002');
      assert.equal(oldUnrestockedLeft, undefined, 'Stale >45d un-restocked Lazada return MUST be pruned');
      const damagedPreserved = remaining.find((r) => r.order_sn === '9001000004');
      assert.ok(damagedPreserved, 'Confirmed DAMAGED (RECEIVED) stale return MUST be preserved');

      const recentRet = remaining.find((r) => r.order_sn === '9001000001');
      assert.equal(recentRet.updated_at, recentOrderTs + 3600_000);
      const recentOrd = sqlite.prepare("SELECT created_at, updated_at FROM orders WHERE order_sn = '9001000001'").get() as any;
      assert.equal(recentOrd.created_at, recentOrderTs);

      const oldRestockedRet = remaining.find((r) => r.order_sn === '9001000003');
      assert.equal(oldRestockedRet.created_at, staleRestockedTs);
      assert.equal(oldRestockedRet.updated_at, realRestockLedgerTs, 'Restocked order preserves real RETURN_RESTOCK timestamp');
      assert.equal((sqlite.prepare("SELECT COUNT(*) AS cnt FROM orders WHERE order_sn = '9001000002'").get() as any).cnt, 1, 'Order Core row must NOT be deleted when pruning return_orders');
    } finally {
      globalThis.fetch = origFetch;
      TokenManagerService.prototype.ensureValidShopAuth = origEnsure;
      sqlite.close();
    }
  });

  it('TC-R4-05: FE order-returns-manager.js displays "Chưa rõ ngày sàn" when updated_at and created_at are 0 on Desktop & Mobile', async () => {
    const mgrSrc = fs.readFileSync(
      path.resolve(import.meta.dirname, '../../apps/fe/js/orders/order-returns-manager.js'),
      'utf8'
    );
    const elements = new Map<string, any>();
    const makeEl = (id?: string) => {
      let _inner = '';
      const el: any = {
        id: id || '',
        className: '',
        style: {},
        dataset: {},
        textContent: '',
        value: '',
        disabled: false,
        classList: {
          set: new Set<string>(),
          add(c: string) { this.set.add(c); },
          remove(c: string) { this.set.delete(c); },
          toggle(c: string, f?: boolean) { if (f === undefined ? !this.set.has(c) : f) this.set.add(c); else this.set.delete(c); },
          contains(c: string) { return this.set.has(c); },
        },
        children: [] as any[],
        listeners: {} as Record<string, Function[]>,
        get innerHTML() { return _inner; },
        set innerHTML(v: string) {
          _inner = String(v || '');
          if (_inner === '') {
            el.children = [];
            el._subSlots = null;
          } else if (_inner.includes('id="shv-ret-results-wrap"')) {
            el._subSlots = {
              '#shv-ret-results-wrap': makeEl('shv-ret-results-wrap'),
              '#shv-ret-tabs-wrap': makeEl('shv-ret-tabs-wrap'),
              '#shv-ret-batch-slot': makeEl('shv-ret-batch-slot'),
            };
          }
        },
        appendChild(child: any) {
          this.children.push(child);
          child.parentNode = this;
          if (child.id) elements.set(child.id, child);
          return child;
        },
        removeChild(child: any) {
          this.children = this.children.filter((x: any) => x !== child);
          if (child) child.parentNode = null;
          return child;
        },
        addEventListener(ev: string, fn: Function) {
          this.listeners[ev] = this.listeners[ev] || [];
          this.listeners[ev].push(fn);
        },
        querySelector(sel: string) {
          if (sel === '#shv-ret-results-wrap' || sel === '#shv-ret-tabs-wrap' || sel === '#shv-ret-batch-slot') {
            el._subSlots = el._subSlots || {};
            if (!el._subSlots[sel]) el._subSlots[sel] = makeEl(sel.slice(1));
            return el._subSlots[sel];
          }
          if (sel.startsWith('#')) return elements.get(sel.slice(1)) || null;
          return null;
        },
        querySelectorAll: () => [],
      };
      if (id) elements.set(id, el);
      return el;
    };
    const deskHost = makeEl('orders-desktop-workbench-host');
    const mobHost = makeEl('orders-mobile-webapp-host');
    const bodyEl = makeEl('__body__');
    let activeSurface = 'desktop';

    const sampleItems = [
      {
        id: 'ret:lazada:200166591213:7014',
        return_sn: '7014',
        order_sn: '496521711408624',
        shop_id: '200166591213',
        shop_name: 'Lazada Main',
        channel: 'lazada',
        return_type: 'RETURN_REFUND',
        return_status: 'PENDING',
        ui_status: 'PENDING',
        restocked: 0,
        created_at: 0,
        updated_at: 0,
        items: [{ sku: 'SKU-Z', item_name: 'San pham Z', quantity: 1, price: 75905 }],
      },
    ];

    const windowObj: any = {
      innerWidth: 1366,
      OmiHubOrderRouter: { getActiveSurface: () => activeSurface },
      showToast: () => {},
      apiRequest: async (method: string, url: string) => {
        if (method === 'GET' && url === '/api/v1/returns') {
          return {
            ok: true,
            status: 200,
            json: {
              success: true,
              data: {
                items: sampleItems,
                counts: { all: 1, failedDelivery: 0, returnRefund: 1, lost: 0, pending: 1, shipperReturned: 0, restocked: 0 },
                channelCounts: { all: 1, shopee: 0, lazada: 1, tiktok: 0 },
              },
            },
          };
        }
        return { ok: true, status: 200, json: { success: true, data: {} } };
      },
    };
    const sandbox: any = {
      window: windowObj,
      document: {
        body: bodyEl,
        getElementById: (id: string) => elements.get(id) || null,
        querySelector: () => null,
        querySelectorAll: () => [],
        createElement: () => makeEl(),
      },
      console, setTimeout, clearTimeout, Date, Math, JSON, Number, String, Boolean, Array, Object, Set, Map, RegExp, Error, Promise,
      encodeURIComponent, decodeURIComponent,
    };
    windowObj.window = windowObj;
    windowObj.document = sandbox.document;
    vm.runInNewContext(mgrSrc, sandbox);

    const mgr = windowObj.OmiHubReturnsManager;
    mgr.openReturnsWorkspace('all', { surface: 'desktop' });
    await new Promise((r) => setTimeout(r, 25));
    const deskHtml = deskHost.children[0]?.querySelector('#shv-ret-results-wrap')?.innerHTML || '';
    assert.ok(deskHtml.includes('Chưa rõ ngày sàn'));

    activeSurface = 'mobile';
    windowObj.innerWidth = 390;
    mgr.openReturnsWorkspace('all', { surface: 'mobile' });
    await new Promise((r) => setTimeout(r, 25));
    const mobHtml = mobHost.children[0]?.querySelector('#shv-ret-results-wrap')?.innerHTML || '';
    assert.ok(mobHtml.includes('Chưa rõ ngày sàn'));
    assert.equal(mobHtml.includes('<table'), false);
  });
});
