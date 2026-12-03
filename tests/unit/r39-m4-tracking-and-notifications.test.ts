import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { OrderLogisticsTimelineService } from '../../services/app/src/modules/orders/order-logistics-timeline.service.ts';
import { CronReconcilerService } from '../../services/app/src/modules/ops/cron-reconciler.service.ts';
import { ConnectorRegistry } from '../../services/app/src/core/connector-registry.ts';
import { encryptSecret } from '../../services/app/src/core/crypto-vault.ts';
import { readLogisticDetailsViaAuthorizedSession } from '../../services/app/src/modules/channels/tiktok/tiktok-seller-endpoint-reader.mjs';
import { OrderService } from '../../services/app/src/modules/orders/order.service.ts';
import { StaffAuthService } from '../../services/app/src/modules/auth/staff-auth.service.ts';
import { app as workerApp } from '../../services/app/src/index.ts';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';

function applyMigrations(sqlite: DatabaseSync) {
  const migrationsDir = path.resolve(import.meta.dirname, '../../services/app/migrations');
  for (const f of fs.readdirSync(migrationsDir).filter((x) => x.endsWith('.sql')).sort()) {
    sqlite.exec(fs.readFileSync(path.join(migrationsDir, f), 'utf8'));
  }
}

describe('R39 M4 Tracking Sync Hardening & Actionable Notifications (Slice 1)', () => {
  it('TC-M4-TL-01: halts on Too many subrequests without poisoning D1 rows, ignores being allocated error, heals stale rows, and forwards Lazada packageIds', async () => {
    const sqlite = new DatabaseSync(':memory:');
    try {
      applyMigrations(sqlite);
      const now = 1796271000000;
      const db = createD1(sqlite);

      sqlite.exec(`
        INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, sync_orders, environment, created_at, updated_at)
        VALUES
          ('s_sp', 'shopee', '166563639', 'Shopee Chính', 'ACTIVE', 1, 'live', ${now - 90000}, ${now}),
          ('s_lz', 'lazada', '200166591213', 'Lazada Chính', 'ACTIVE', 1, 'live', ${now - 90000}, ${now});
        INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, tracking_number, package_number, shipping_carrier, created_at, updated_at)
        VALUES
          ('o_sp_1', '166563639', 'SP_ALLOC_1', 'shopee', 'PROCESSED', 'CHO_XAC_NHAN', 100000, 'VND', 'SPX01', 'OFG01', 'SPX', ${now - 10000}, ${now}),
          ('o_sp_2', '166563639', 'SP_SUBREQ_2', 'shopee', 'SHIPPED', 'DA_XUAT_KHO', 120000, 'VND', 'SPX02', 'OFG02', 'SPX', ${now - 20000}, ${now}),
          ('o_sp_3', '166563639', 'SP_UNTOUCHED_3', 'shopee', 'SHIPPED', 'DA_XUAT_KHO', 130000, 'VND', 'SPX03', 'OFG03', 'SPX', ${now - 30000}, ${now}),
          ('o_lz_1', '200166591213', '534722999888777', 'lazada', 'SHIPPED', 'DA_XUAT_KHO', 180000, 'VND', 'LEX01', 'OFC_PKG_999', 'LEX', ${now - 20000}, ${now});
        INSERT INTO order_logistics_timelines (
          id, order_id, shop_id, channel, order_sn, tracking_number, package_number, shipping_carrier,
          source_endpoint, sync_status, events_json, events_count, is_terminal, last_synced_at, next_retry_after, consecutive_errors, last_error, updated_at
        ) VALUES
          (
            'olt_heal_1', 'o_sp_1', '166563639', 'shopee', 'SP_ALLOC_1', 'SPX01', 'OFG01', 'SPX',
            '/api/v2/logistics/get_tracking_info', 'ERROR', '[]', 0, 0, ${now - 10000}, ${now + 3600000}, 4,
            'SHOPEE_TRACKING_INFO_ERROR: Too many subrequests by single Worker invocation.', ${now - 10000}
          ),
          (
            'olt_heal_2', 'o_sp_2', '166563639', 'shopee', 'SP_SUBREQ_2', 'SPX02', 'OFG02', 'SPX',
            '/api/v2/logistics/get_tracking_info', 'MISSING', '[]', 0, 0, ${now - 20000}, ${now + 3600000}, 1,
            'SHOPEE_TRACKING_INFO_ERROR: Too many subrequests by single Worker invocation.', ${now - 20000}
          ),
          (
            'olt_heal_3', 'o_sp_3', '166563639', 'shopee', 'SP_UNTOUCHED_3', 'SPX03', 'OFG03', 'SPX',
            '/api/v2/logistics/get_tracking_info', 'MISSING', '[]', 0, 0, ${now - 30000}, ${now + 3600000}, 0,
            'SHOPEE_TRACKING_INFO_ERROR: Too many subrequests by single Worker invocation.', ${now - 30000}
          );
      `);

      const svc = new OrderLogisticsTimelineService();
      const calledSns: string[] = [];
      const shopeeStub: any = {
        getTrackingInfo: async (_auth: any, orderSn: string) => {
          calledSns.push(orderSn);
          if (orderSn === 'SP_ALLOC_1') {
            return {
              ok: false,
              orderSn,
              trackingInfo: [],
              errorCode: 'logistics.error_param',
              errorMessage: 'The order is being allocated, please wait until the allocate is completed.',
            };
          }
          if (orderSn === 'SP_SUBREQ_2') {
            return {
              ok: false,
              orderSn,
              trackingInfo: [],
              errorCode: 'SHOPEE_TRACKING_INFO_ERROR',
              errorMessage: 'Too many subrequests by single Worker invocation. To configure this limit, refer to ...',
            };
          }
          throw new Error('Must NOT reach SP_UNTOUCHED_3 once subrequest budget is exhausted');
        },
      };

      const resSp = await svc.reconcileTimelines(db, {
        shopId: '166563639',
        channel: 'shopee',
        connector: shopeeStub,
        authContext: {} as any,
        limit: 5,
        dryRun: false,
        nowMs: now,
      });

      // Self-healed SP_ALLOC_1 despite future next_retry_after, treated allocating as EMPTY/ok, stopped on SP_SUBREQ_2
      assert.deepEqual(calledSns, ['SP_ALLOC_1', 'SP_SUBREQ_2']);
      assert.equal(resSp.subrequestBudgetExhausted, true);
      assert.equal(resSp.errorCount, 0);
      assert.equal(resSp.items.length, 2);
      assert.equal(resSp.items[0].orderSn, 'SP_ALLOC_1');
      assert.equal(resSp.items[0].syncStatus, 'EMPTY');
      assert.equal(resSp.items[1].orderSn, 'SP_SUBREQ_2');
      assert.equal(resSp.items[1].skippedReason, 'SUBREQUEST_BUDGET_EXHAUSTED');

      const healedRow = sqlite
        .prepare('SELECT sync_status, consecutive_errors, last_error FROM order_logistics_timelines WHERE order_sn = ?')
        .get('SP_ALLOC_1') as any;
      assert.equal(healedRow.sync_status, 'EMPTY');
      assert.equal(healedRow.consecutive_errors, 0);
      assert.equal(healedRow.last_error, null);

      const skippedSubreqRow = sqlite
        .prepare('SELECT sync_status, last_error FROM order_logistics_timelines WHERE order_sn = ?')
        .get('SP_SUBREQ_2') as any;
      assert.equal(skippedSubreqRow.sync_status, 'MISSING', 'Must not overwrite sync_status with ERROR on Too many subrequests');

      // Lazada forwards packageIds ([cleanPkg]) to fetchOrderTraceWithStatus
      let forwardedPkgIds: ReadonlyArray<string> | undefined;
      const lazadaStub: any = {
        fetchOrderTraceWithStatus: async (_auth: any, _orderId: string, pkgIds?: ReadonlyArray<string>) => {
          forwardedPkgIds = pkgIds;
          return {
            fetchStatus: 'VERIFIED',
            milestones: [{ event: 'Đang giao hàng', time: '2026-12-03T10:00:00+07:00', location: 'Kho HCM' }],
          };
        },
      };
      const resLz = await svc.reconcileTimelines(db, {
        shopId: '200166591213',
        channel: 'lazada',
        connector: lazadaStub,
        authContext: {} as any,
        limit: 5,
        dryRun: false,
        nowMs: now,
      });
      assert.deepEqual(forwardedPkgIds, ['OFC_PKG_999']);
      assert.equal(resLz.items[0].syncStatus, 'OK');
      assert.equal(resLz.items[0].eventsCount, 1);
    } finally {
      sqlite.close();
    }
  });

  it('TC-M4-CRON-02: CronReconcilerService runs timeline before finance and stops subsequent shops after subrequestBudgetExhausted', async () => {
    const sqlite = new DatabaseSync(':memory:');
    try {
      applyMigrations(sqlite);
      const now = 1796271000000;
      const futureExpireAt = Math.max(now, Date.now()) + 86400_000;
      const masterKey = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
      const tok = await encryptSecret('tok', masterKey);
      const ref = await encryptSecret('ref', masterKey);
      const sec = await encryptSecret('sec', masterKey);
      sqlite
        .prepare(
          `INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, sync_orders, environment, partner_id, partner_key, access_token, refresh_token, token_expire_at, created_at, updated_at)
           VALUES ('s1', 'shopee', 'shop_sp_1', 'Shop 1', 'ACTIVE', 1, 'live', '2032909', ?, ?, ?, ?, ?, ?),
                  ('s2', 'lazada', 'shop_lz_2', 'Shop 2', 'ACTIVE', 1, 'live', '111', ?, ?, ?, ?, ?, ?)`
        )
        .run(sec, tok, ref, futureExpireAt, now - 2000, now - 2000, sec, tok, ref, futureExpireAt, now - 1000, now - 1000);

      const callOrder: string[] = [];
      const reg = new ConnectorRegistry();
      reg.register({
        manifest: { channelId: 'shopee' },
        channelId: 'shopee',
        fetchOrders: async () => { callOrder.push('sp_orders'); return { orders: [], hasMore: false }; },
      } as any);
      reg.register({
        manifest: { channelId: 'lazada' },
        channelId: 'lazada',
        fetchOrders: async () => { callOrder.push('lz_orders'); return { orders: [], hasMore: false }; },
      } as any);

      const stubTimelineSvc: any = {
        reconcileTimelines: async (_db: any, args: any) => {
          callOrder.push(`tl_${args.shopId}`);
          return {
            shopId: args.shopId,
            channel: args.channel,
            dryRun: false,
            requestedCount: 0,
            matchedCount: 1,
            refreshedCount: 1,
            updatedCount: 0,
            skippedTerminalCount: 0,
            skippedBackoffCount: 0,
            errorCount: 0,
            preservedPriorCount: 0,
            schemaMigrationPending: false,
            invariantCheckPassed: true,
            subrequestBudgetExhausted: true,
            items: [],
          };
        },
      };
      const stubFinanceSvc: any = {
        syncShopFinance: async (_db: any, args: any) => {
          callOrder.push(`fin_${args.shopId}`);
          return { syncedCount: 0, estimatedSyncedCount: 0 };
        },
      };

      const cron = new CronReconcilerService();
      await cron.runCycle({
        db: createD1(sqlite),
        bucket: createR2().bucket,
        registry: reg,
        masterEncryptionKey: masterKey,
        orderLogisticsTimelineService: stubTimelineSvc,
        financeSyncService: stubFinanceSvc,
      });

      assert.ok(callOrder.includes('tl_shop_sp_1'), 'Shop 1 timeline sync must run first');
      assert.equal(callOrder.includes('fin_shop_sp_1'), false, 'Finance on Shop 1 must be skipped after subrequest exhaustion');
      assert.equal(callOrder.includes('tl_shop_lz_2'), false, 'Timeline on Shop 2 must be skipped after subrequest exhaustion');
      assert.equal(callOrder.includes('fin_shop_lz_2'), false, 'Finance on Shop 2 must be skipped after subrequest exhaustion');
    } finally {
      sqlite.close();
    }
  });

  it('TC-M4-TT-03: readLogisticDetailsViaAuthorizedSession retries once with backoff on TIKTOK_SELLER_CODE_10000', async () => {
    const sleepDurations: number[] = [];
    let detailCalls = 0;
    const req = async ({ path: reqPath }: { path: string }) => {
      if (reqPath.includes('/seller/workbench/get_all_sellers')) {
        return {
          status: 200,
          origin: 'https://seller-vn.tiktok.com',
          path: reqPath,
          data: {
            code: 0,
            data: {
              sellers_data: {
                sg1: {
                  global_seller: {
                    seller_map: [{ seller_id: '7494533412491856679', region: 'VN', shop_name: 'Shop Huy Vân', is_visible: true }],
                  },
                },
              },
            },
          },
        };
      }
      detailCalls++;
      if (detailCalls === 1) {
        return {
          status: 200,
          origin: 'https://seller-vn.tiktok.com',
          path: reqPath,
          data: { code: 10000, msg: '' },
        };
      }
      return {
        status: 200,
        origin: 'https://seller-vn.tiktok.com',
        path: reqPath,
        data: {
          code: 0,
          data: {
            package_list: [
              {
                main_order_id: 'TT_ORD_1',
                package_id: 'PKG_1',
                tracking_no: 'TTVN123456',
                logistic_supplier: { supplier_name: 'J&T Express' },
                logistic_detail: {
                  track_list: [{ update_time: 1796270000, description: 'Đã lấy hàng thành công' }],
                },
              },
            ],
          },
        },
      };
    };

    const res = await readLogisticDetailsViaAuthorizedSession(req, {
      orderIds: ['TT_ORD_1'],
      delayMs: 500,
      sleepFn: async (ms: number) => {
        sleepDurations.push(ms);
      },
    });
    assert.equal(detailCalls, 2);
    assert.ok(sleepDurations.some((ms) => ms >= 2200), 'Retry after code 10000 must backoff >= 2200ms');
    assert.equal(res.details[0].parsed.ok, true);
    assert.equal(res.details[0].parsed.packages.length, 1);
  });

  it('TC-M4-NOTIF-04: OrderService + API category filter surfaces New/Cancel/Return without intermediate shipping clutter and FE switches tabs cleanly', async () => {
    const sqlite = new DatabaseSync(':memory:');
    try {
      applyMigrations(sqlite);
      const now = 1796271000000;
      const db = createD1(sqlite);
      const { bucket } = createR2();
      const jwtSecret = 'r39-m4-notif-jwt-secret-min-32chars!';
      const masterKey = 'r39-m4-notif-master-min-32chars!!';

      sqlite.exec(`
        INSERT INTO tenants (id, name, created_at) VALUES ('inhouse_default', 'Shop Huy Van', ${now});
        INSERT INTO users (id, tenant_id, email, password_hash, full_name, role, allowed_shop_ids_json, status, created_at, updated_at)
          VALUES ('u_admin', 'inhouse_default', 'admin@shophuyvan.vn', 'hash', 'Admin', 'ADMIN', '["*"]', 'ACTIVE', ${now}, ${now});
        INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, created_at, updated_at)
          VALUES ('s_1', 'shopee', 'shop_1', 'Shop Chính', 'ACTIVE', ${now - 90000}, ${now});
        INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at)
          VALUES
            ('o1', 'shop_1', 'ORD_NEW', 'shopee', 'READY_TO_SHIP', 'CHO_XAC_NHAN', 250000, 'VND', ${now - 5000}, ${now - 5000}),
            ('o2', 'shop_1', 'ORD_CANCEL', 'shopee', 'CANCELLED', 'CHO_XAC_NHAN', 190000, 'VND', ${now - 4000}, ${now - 4000}),
            ('o3', 'shop_1', 'ORD_RET', 'shopee', 'REVERSE_ORDER', 'CHO_XAC_NHAN', 310000, 'VND', ${now - 3000}, ${now - 3000}),
            ('o4', 'shop_1', 'ORD_NEW_CANCELLED', 'shopee', 'CANCELLED', 'CHO_XAC_NHAN', 150000, 'VND', ${now - 2000}, ${now - 2000}),
            ('o5', 'shop_1', 'ORD_SHIP_SPAM', 'shopee', 'SHIPPED', 'DA_XUAT_KHO', 400000, 'VND', ${now - 1000}, ${now - 1000});
        INSERT INTO order_event_ledger (event_id, channel, shop_id, order_sn, event_ts, status, outcome, payload_hash, created_at)
          VALUES
            ('ev_new', 'shopee', 'shop_1', 'ORD_NEW', ${now - 5000}, 'READY_TO_SHIP', 'APPLY_NEW', 'h1', ${now - 5000}),
            ('ev_ship', 'shopee', 'shop_1', 'ORD_SHIP_SPAM', ${now - 1000}, 'SHIPPED', 'APPLY_UPDATE', 'h5', ${now - 1000}),
            ('ev_cancel', 'shopee', 'shop_1', 'ORD_CANCEL', ${now - 4000}, 'CANCELLED', 'APPLY_UPDATE', 'h2', ${now - 4000}),
            ('ev_ret', 'shopee', 'shop_1', 'ORD_RET', ${now - 3000}, 'REVERSE_ORDER', 'APPLY_UPDATE', 'h3', ${now - 3000}),
            ('ev_new_cancel', 'shopee', 'shop_1', 'ORD_NEW_CANCELLED', ${now - 2000}, 'CANCELLED', 'APPLY_NEW', 'h4', ${now - 2000});
      `);

      const svc = new OrderService();
      const imp = await svc.listOrderNotifications(db, { category: 'important' });
      assert.deepEqual(
        imp.items.map((x) => [x.orderSn, x.kind]),
        [
          ['ORD_NEW_CANCELLED', 'CANCELLED'],
          ['ORD_RET', 'RETURN_REFUND'],
          ['ORD_CANCEL', 'CANCELLED'],
          ['ORD_NEW', 'NEW_ORDER'],
        ]
      );
      assert.ok(imp.items[1].message.includes('Đơn hoàn trả'), 'Return message must use plain Vietnamese label');
      assert.equal(imp.items[1].message.includes('REVERSE_ORDER'), false);

      const newOnly = await svc.listOrderNotifications(db, { category: 'new' });
      assert.deepEqual(newOnly.items.map((x) => x.orderSn), ['ORD_NEW']);

      const cancelRetOnly = await svc.listOrderNotifications(db, { category: 'cancel_return' });
      assert.deepEqual(cancelRetOnly.items.map((x) => x.orderSn), ['ORD_NEW_CANCELLED', 'ORD_RET', 'ORD_CANCEL']);

      const auth = new StaffAuthService(jwtSecret);
      const token = await auth.issueJwt(
        {
          id: 'u_admin',
          tenantId: 'inhouse_default',
          email: 'admin@shophuyvan.vn',
          fullName: 'Admin',
          role: 'ADMIN',
          allowedShopIds: ['*'],
          status: 'ACTIVE',
          createdAt: now,
        },
        { tv: 1, sv: 1 }
      );
      const env: any = { DB: db, BUCKET: bucket, REPORTS_BUCKET: bucket, OMIHUB_JWT_SECRET: jwtSecret, OMIHUB_MASTER_ENCRYPTION_KEY: masterKey };

      const badCat = await workerApp.fetch(
        new Request('https://omihub.api/api/v1/notifications/orders?category=bogus', { headers: { Authorization: `Bearer ${token}` } }),
        env
      );
      assert.equal(badCat.status, 400);

      const impRes = await workerApp.fetch(
        new Request('https://omihub.api/api/v1/notifications/orders?category=important', { headers: { Authorization: `Bearer ${token}` } }),
        env
      );
      assert.equal(impRes.status, 200);
      const impBody: any = await impRes.json();
      assert.equal(impBody.data.count, 4);

      // FE bootstrap defaults to activeCategory: 'important' and setCategory switches & re-fetches
      const bootSrc = fs.readFileSync(path.resolve(import.meta.dirname, '../../apps/fe/js/dashboard/omihub-live-bootstrap.js'), 'utf8');
      const seenQueries: any[] = [];
      const reg = new Map<string, any>();
      const makeEl = (id: string) => {
        const cls = new Set<string>();
        const el: any = {
          id,
          innerHTML: '',
          textContent: '',
          style: { display: 'none' },
          children: [],
          classList: { add: (c: string) => cls.add(c), remove: (c: string) => cls.delete(c), contains: (c: string) => cls.has(c) },
          addEventListener: () => {},
          setAttribute: () => {},
          insertBefore: (c: any) => el.children.unshift(c),
          appendChild: (c: any) => {
            el.children.push(c);
            if (c?.id) reg.set(c.id, c);
            return c;
          },
        };
        if (id) reg.set(id, el);
        return el;
      };
      makeEl('btn-order-notif-desktop');
      makeEl('notif-unread-badge-desktop');
      makeEl('notif-unread-badge-mobile');
      makeEl('view-order-list');
      const doc: any = {
        visibilityState: 'visible',
        body: makeEl('doc-body'),
        getElementById: (id: string) => reg.get(id) || null,
        querySelector: () => null,
        querySelectorAll: () => [],
        createElement: () => makeEl('dyn-' + Math.random()),
        addEventListener: () => {},
      };
      const win: any = {
        innerWidth: 1366,
        location: { hash: '#orders', search: '' },
        __OMIHUB_AUTH_SHELL__: { navigation: { allowedViews: ['view-order-list'], defaultView: 'view-order-list' } },
        localStorage: { getItem: () => null, setItem: () => {} },
        OmiHubAdminGate: {
          resolveApiBaseUrl: () => 'https://omihub.api',
          apiFetch: async (_b: string, _m: string, p: string, opts: any) => {
            seenQueries.push({ p, q: opts?.query });
            return { ok: true, status: 200, json: { data: { latestCursorMs: now, latestCursorEventId: 'ev_1', items: [] } } };
          },
        },
        setInterval: () => 1,
        clearInterval: () => {},
      };
      new Function('window', 'document', bootSrc)(win, doc);
      win.OmiHubOrderNotifications.init();
      await new Promise((r) => setTimeout(r, 25));
      assert.equal(seenQueries.length > 0, true, `Expected initial notification fetch, got: ${JSON.stringify(seenQueries)}`);
      assert.equal(seenQueries[0]?.q?.category, 'important');
      win.OmiHubOrderNotifications.togglePanel();
      assert.ok(reg.get('shv-order-notif-panel').innerHTML.includes('Huỷ &amp; Hoàn') || reg.get('shv-order-notif-panel').innerHTML.includes('Huỷ & Hoàn'));
      await win.OmiHubOrderNotifications.setCategory('cancel_return');
      assert.equal(win.OmiHubOrderNotifications.getState().activeCategory, 'cancel_return');
      assert.equal(seenQueries[seenQueries.length - 1]?.q?.category, 'cancel_return');
      win.OmiHubOrderNotifications.stop();
    } finally {
      sqlite.close();
    }
  });
});
