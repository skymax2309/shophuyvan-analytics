import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  validateSafeDiagnosticSql,
  evaluateExplainQueryPlan,
  evaluateD1QuotaSafety,
} from '../../scripts/safe-d1-inspect.mjs';
import { ShopeeConnector } from '../../services/app/src/modules/channels/shopee/shopee.connector.ts';
import { LazadaOmsConnector } from '../../services/app/src/modules/channels/lazada/lazada.connector.ts';
import { CronReconcilerService } from '../../services/app/src/modules/ops/cron-reconciler.service.ts';
import { ConnectorRegistry } from '../../services/app/src/core/connector-registry.ts';
import { encryptSecret } from '../../services/app/src/core/crypto-vault.ts';
import { OrderService } from '../../services/app/src/modules/orders/order.service.ts';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';

function applyMigrations(sqlite: DatabaseSync) {
  const migrationsDir = path.resolve(import.meta.dirname, '../../services/app/migrations');
  for (const f of fs.readdirSync(migrationsDir).filter((x) => x.endsWith('.sql')).sort()) {
    sqlite.exec(fs.readFileSync(path.join(migrationsDir, f), 'utf8'));
  }
}

describe('R39 M4 Slice 2: Safe D1 Diagnostic Guard, Notif Partial Index & Returns Polling', () => {
  it('TC-M4S2-D1GUARD-01: blocks correlated subqueries, writes, unbounded SELECTs, alias-cloaked unindexed scans, and >=50% D1 quota', () => {
    const spikeSql = `SELECT order_sn, (SELECT GROUP_CONCAT(status) FROM order_event_ledger e WHERE e.order_sn = orders.order_sn) FROM orders WHERE UPPER(status) LIKE '%RETURN%' LIMIT 50`;
    const subqCheck = validateSafeDiagnosticSql(spikeSql);
    assert.equal(subqCheck.ok, false);
    assert.equal(subqCheck.reasonCode, 'SUBQUERY_FORBIDDEN_ON_DIAGNOSTIC_D1');

    assert.equal(validateSafeDiagnosticSql('DELETE FROM orders LIMIT 1').reasonCode, 'ONLY_SELECT_ALLOWED');
    assert.equal(validateSafeDiagnosticSql('SELECT id FROM orders').reasonCode, 'LIMIT_REQUIRED_MAX_100');
    assert.equal(validateSafeDiagnosticSql('SELECT id FROM orders LIMIT 500').reasonCode, 'LIMIT_OUT_OF_RANGE');
    assert.equal(validateSafeDiagnosticSql('SELECT a.id FROM orders a, order_items b LIMIT 10').reasonCode, 'CROSS_OR_COMMA_JOIN_FORBIDDEN');
    assert.equal(
      validateSafeDiagnosticSql('SELECT a.id FROM orders a JOIN shops s ON s.shop_id = a.shop_id, order_items b LIMIT 10').reasonCode,
      'CROSS_OR_COMMA_JOIN_FORBIDDEN'
    );
    assert.equal(
      validateSafeDiagnosticSql('SELECT a.id FROM "orders" a, "shops" b LIMIT 10').reasonCode,
      'CROSS_OR_COMMA_JOIN_FORBIDDEN'
    );
    assert.equal(
      validateSafeDiagnosticSql("SELECT '/*' || (SELECT count(*) FROM order_event_ledger) || '*/' FROM orders WHERE order_sn = 'x' LIMIT 1").reasonCode,
      'SUBQUERY_FORBIDDEN_ON_DIAGNOSTIC_D1'
    );
    assert.equal(validateSafeDiagnosticSql('SELECT id FROM orders WHERE 1=1; DROP TABLE orders; LIMIT 1').reasonCode, 'MULTI_STATEMENT_FORBIDDEN');

    const okSql = validateSafeDiagnosticSql(
      "SELECT event_id, status FROM order_event_ledger WHERE outcome IN ('APPLY_NEW', 'APPLY_UPDATE') ORDER BY created_at DESC, event_id DESC LIMIT 30"
    );
    assert.equal(okSql.ok, true);

    const aliasScanBlocked = evaluateExplainQueryPlan(
      [{ detail: 'SCAN e' }],
      { sql: 'SELECT e.event_id FROM "order_event_ledger" e WHERE e.status = "CANCELLED" LIMIT 10', allowSingleSmallScan: true }
    );
    assert.equal(aliasScanBlocked.ok, false);
    assert.equal(aliasScanBlocked.reasonCode, 'PROTECTED_TABLE_FULL_SCAN_FORBIDDEN');
    assert.equal(
      evaluateExplainQueryPlan([{ detail: 'SCALAR SUBQUERY 1' }], { sql: okSql.sql }).reasonCode,
      'CORRELATED_SUBQUERY_DETECTED'
    );

    const indexedAllowed = evaluateExplainQueryPlan(
      [{ detail: 'SCAN e USING INDEX idx_order_event_ledger_notif_created' }],
      { sql: okSql.sql }
    );
    assert.equal(indexedAllowed.ok, true);

    const nowMs = Date.parse('2026-12-03T06:00:00Z');
    assert.equal(
      evaluateD1QuotaSafety(
        { checkedAt: '2026-12-03T05:50:00Z', percentUsed: { rowsRead: '144.64' } },
        { nowMs }
      ).ok,
      false
    );
    assert.equal(
      evaluateD1QuotaSafety(
        { checkedAt: '2026-12-03T05:50:00Z', percentUsed: { rowsRead: null }, totals: { rowsRead: '990000' }, quotas: { rowsRead: '1000000' } },
        { nowMs }
      ).ok,
      false
    );
    assert.equal(
      evaluateD1QuotaSafety(
        { checkedAt: '2026-12-03T05:50:00Z', percentUsed: { rowsRead: '' }, totals: { rowsRead: '990000' }, quotas: { rowsRead: '1000000' } },
        { nowMs }
      ).reasonCode,
      'D1_QUOTA_TOO_HIGH_FOR_DIAGNOSTIC'
    );
    assert.equal(
      evaluateD1QuotaSafety(
        { checkedAt: '2026-12-03T05:50:00Z', percentUsed: { rowsRead: '50.00' } },
        { nowMs }
      ).reasonCode,
      'D1_QUOTA_TOO_HIGH_FOR_DIAGNOSTIC'
    );
    assert.equal(
      evaluateD1QuotaSafety(
        { checkedAt: '2026-12-03T05:50:00Z', percentUsed: { rowsRead: '18.50' } },
        { nowMs }
      ).ok,
      true
    );
  });

  it('TC-M4S2-IDX-02: migration 0019 eliminates full-table scan and temp B-tree sort on order_event_ledger notification queries', () => {
    const sqlite = new DatabaseSync(':memory:');
    try {
      applyMigrations(sqlite);
      const now = 1796280000000;
      const insOrder = sqlite.prepare(
        `INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at)
         VALUES (?, ?, ?, 'shopee', ?, 'CHO_XAC_NHAN', 100000, 'VND', ?, ?)`
      );
      const insLedger = sqlite.prepare(
        `INSERT INTO order_event_ledger (event_id, channel, shop_id, order_sn, event_ts, status, outcome, payload_hash, created_at)
         VALUES (?, 'shopee', ?, ?, ?, ?, ?, ?, ?)`
      );
      for (let i = 0; i < 200; i++) {
        const shop = i % 2 === 0 ? 'shop_1' : 'shop_2';
        const outcome = i % 3 === 0 ? 'ACK_DUPLICATE' : (i % 5 === 0 ? 'APPLY_NEW' : 'APPLY_UPDATE');
        const st = i % 7 === 0 ? 'CANCELLED' : 'SHIPPED';
        const sn = `ORD_${i}`;
        insOrder.run(`o_${i}`, shop, sn, st, now - i * 1000, now - i * 1000);
        insLedger.run(`ev_${i}`, shop, sn, now - i * 1000, st, outcome, `h_${i}`, now - i * 1000);
      }

      const baseSelect = `
        SELECT e.event_id, e.channel, e.shop_id, e.order_sn, e.status, o.status AS order_status, s.shop_name
        FROM order_event_ledger e
        LEFT JOIN orders o ON o.order_sn = e.order_sn AND o.channel = e.channel AND o.shop_id = e.shop_id
        LEFT JOIN shops s ON s.shop_id = e.shop_id AND s.channel = e.channel
      `;
      const plans: Array<{ name: string; sql: string; expectedIdx: string }> = [
        {
          name: 'all-shops-important',
          sql: `${baseSelect}
                WHERE e.outcome IN ('APPLY_NEW', 'APPLY_UPDATE')
                  AND (e.outcome = 'APPLY_NEW' OR UPPER(COALESCE(e.status, o.status, '')) IN ('CANCELLED','RETURN_REQUESTED'))
                ORDER BY e.created_at DESC, e.event_id DESC LIMIT 30`,
          expectedIdx: 'idx_order_event_ledger_notif_created',
        },
        {
          name: 'single-shop-cancel-return',
          sql: `${baseSelect}
                WHERE e.outcome IN ('APPLY_NEW', 'APPLY_UPDATE')
                  AND UPPER(COALESCE(e.status, o.status, '')) IN ('CANCELLED','RETURN_REQUESTED')
                  AND e.shop_id = 'shop_1'
                ORDER BY e.created_at DESC, e.event_id DESC LIMIT 30`,
          expectedIdx: 'idx_order_event_ledger_notif_shop_created',
        },
        {
          name: 'incremental-since',
          sql: `${baseSelect}
                WHERE e.outcome IN ('APPLY_NEW', 'APPLY_UPDATE')
                  AND (e.created_at > ${now - 50000} OR (e.created_at = ${now - 50000} AND e.event_id > 'ev_10'))
                ORDER BY e.created_at ASC, e.event_id ASC LIMIT 30`,
          expectedIdx: 'idx_order_event_ledger_notif_created',
        },
      ];

      for (const p of plans) {
        const rows = sqlite.prepare(`EXPLAIN QUERY PLAN ${p.sql}`).all() as Array<{ detail: string }>;
        const joined = rows.map((r) => r.detail).join(' | ');
        assert.ok(joined.includes(p.expectedIdx), `${p.name} expected ${p.expectedIdx}, got: ${joined}`);
        assert.equal(/USE TEMP B-TREE FOR ORDER BY/i.test(joined), false, `${p.name} must not sort via temp B-tree: ${joined}`);
      }
    } finally {
      sqlite.close();
    }
  });

  it('TC-M4S2-RET-03: Shopee/Lazada returns polling emits idempotent RETURN_REFUND notifications without mutating orders and skips exhausted shops cleanly', async () => {
    const sqlite = new DatabaseSync(':memory:');
    try {
      applyMigrations(sqlite);
      const now = Date.now();
      const db = createD1(sqlite);
      const bucket = createR2();
      const masterKey = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
      const tok = await encryptSecret('tok', masterKey);
      const ref = await encryptSecret('ref', masterKey);
      const sec = await encryptSecret('sec', masterKey);

      sqlite
        .prepare(
          `INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, sync_orders, environment, partner_id, partner_key, access_token, refresh_token, token_expire_at, created_at, updated_at)
           VALUES
             ('s1', 'shopee', '166563639', 'Shopee Chính', 'ACTIVE', 1, 'live', '2032909', ?, ?, ?, ?, ?, ?),
             ('s2', 'lazada', '200166591213', 'Lazada Chính', 'ACTIVE', 1, 'live', '111', ?, ?, ?, ?, ?, ?)`
        )
        .run(sec, tok, ref, now + 86400000, now - 10000, now - 2000, sec, tok, ref, now + 86400000, now - 10000, now - 1000);

      sqlite.exec(`
        INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at)
        VALUES
          ('o_sp', '166563639', 'SP_RET_101', 'shopee', 'COMPLETED', 'DA_GIAO_HANG', 240000, 'VND', ${now - 800000}, ${now - 500000}),
          ('o_lz', '200166591213', '534722900001', 'lazada', 'DELIVERED', 'DA_GIAO_HANG', 360000, 'VND', ${now - 800000}, ${now - 500000});
      `);

      let spUrls: string[] = [];
      const shopeeFetcher: typeof fetch = async (input) => {
        const u = String(input);
        spUrls.push(u);
        if (u.includes('/api/v2/returns/get_return_list')) {
          return new Response(
            JSON.stringify({
              error: '',
              response: {
                more: false,
                return: [
                  {
                    return_sn: '261203RET01',
                    order_sn: 'SP_RET_101',
                    status: 'REQUESTED',
                    reason: 'ITEM_WRONG',
                    refund_amount: 240000,
                    create_time: Math.floor((now - 10000) / 1000),
                    update_time: Math.floor((now - 5000) / 1000),
                  },
                  {
                    return_sn: '261203RET_CAN',
                    order_sn: 'SP_RET_CAN',
                    status: 'CANCELLED',
                    create_time: Math.floor((now - 10000) / 1000),
                    update_time: Math.floor((now - 5000) / 1000),
                  },
                ],
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        return new Response(JSON.stringify({ error: '', response: { order_list: [], more: false } }), { status: 200 });
      };

      const lazadaFetcher: typeof fetch = async (input) => {
        const u = String(input);
        if (u.includes('/reverse/getreverseordersforseller')) {
          return new Response(
            JSON.stringify({
              code: '0',
              result: {
                items: [
                  {
                    reverse_order_id: 'LZ_REV_501',
                    trade_order_id: '534722900001',
                    status: 'REFUND_SUCCESS',
                    gmt_modified: new Date(now - 3000).toISOString(),
                    refund_amount: 360000,
                  },
                  {
                    reverse_order_id: 'LZ_REV_IGN',
                    trade_order_id: '534722900002',
                    status: 'REJECTED',
                    gmt_modified: new Date(now - 3000).toISOString(),
                  },
                ],
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        return new Response(JSON.stringify({ code: '0', data: { orders: [] } }), { status: 200 });
      };

      const spConn = new ShopeeConnector(shopeeFetcher);
      const lzConn = new LazadaOmsConnector(lazadaFetcher);

      // Fail-soft permission error test on Shopee & Lazada connectors directly
      const spPermDenied = new ShopeeConnector(async () => new Response(JSON.stringify({ error: 'error_permission', message: 'No access' }), { status: 403 }));
      const permRes = await spPermDenied.fetchReturnList({
        shopId: '166563639',
        channel: 'shopee',
        credentials: { partnerId: '2032909', partnerKey: 'sec', shopId: '166563639' },
        tokens: { accessToken: 'tok', refreshToken: 'ref', expireAtEpochMs: now + 86400000 },
      });
      assert.equal(permRes.ok, false);
      assert.equal(permRes.permissionMissing, true, `Expected permissionMissing=true, got: ${JSON.stringify(permRes)}`);

      const lzPermDenied = new LazadaOmsConnector(async () => new Response(JSON.stringify({ code: 'InsufficientPermission', message: 'Denied' }), { status: 200 }));
      const lzPermRes = await lzPermDenied.fetchReverseOrders({
        shopId: '200166591213',
        channel: 'lazada',
        credentials: { partnerId: '111', partnerKey: 'sec', shopId: '200166591213' },
        tokens: { accessToken: 'tok', refreshToken: 'ref', expireAtEpochMs: now + 86400000 },
      });
      assert.equal(lzPermRes.ok, false);
      assert.equal(lzPermRes.permissionMissing, true, `Expected lz permissionMissing=true, got: ${JSON.stringify(lzPermRes)}`);

      const reg = new ConnectorRegistry();
      reg.register(spConn);
      reg.register(lzConn);

      const cron = new CronReconcilerService();
      const cycle1 = await cron.runCycle({ db, bucket, registry: reg, masterEncryptionKey: masterKey });
      assert.equal(cycle1.errorCount, 0);
      assert.equal(cycle1.totalReturnsEventsEmitted, 2);
      assert.ok(spUrls.some((u) => u.includes('/api/v2/returns/get_return_list')));

      // Verify orders.status was NOT mutated on COMPLETED / DELIVERED orders
      const oSp = sqlite.prepare("SELECT status FROM orders WHERE order_sn = 'SP_RET_101'").get() as any;
      assert.equal(oSp.status, 'COMPLETED');

      // Notifications category=cancel_return surfaces both new return notifications
      const ordSvc = new OrderService();
      const notifs = await ordSvc.listOrderNotifications(db, { category: 'cancel_return' });
      assert.equal(notifs.count, 2);
      assert.ok(notifs.items.every((n) => n.kind === 'RETURN_REFUND'));

      // 2nd cron run must NOT emit duplicate rows
      const cycle2 = await cron.runCycle({ db, bucket, registry: reg, masterEncryptionKey: masterKey });
      assert.equal(cycle2.totalReturnsEventsEmitted, undefined);
      const countRows = (sqlite.prepare('SELECT COUNT(*) AS cnt FROM order_event_ledger').get() as any).cnt;
      assert.equal(countRows, 2);

      // Early shop skip test when subrequest budget exhausted during Shop 1
      const budgetTimelineStub: any = {
        reconcileTimelines: async () => ({
          shopId: '166563639',
          channel: 'shopee',
          requestedCount: 1,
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
        }),
      };
      let lzOrdersCalled = false;
      const regBudget = new ConnectorRegistry();
      regBudget.register({
        ...spConn,
        manifest: spConn.manifest,
        fetchOrders: async () => ({ orders: [], hasMore: false }),
      } as any);
      regBudget.register({
        ...lzConn,
        manifest: lzConn.manifest,
        fetchOrders: async () => {
          lzOrdersCalled = true;
          return { orders: [], hasMore: false };
        },
      } as any);
      const budgetReport = await cron.runCycle({
        db,
        bucket,
        registry: regBudget,
        masterEncryptionKey: masterKey,
        orderLogisticsTimelineService: budgetTimelineStub,
      });
      assert.equal(lzOrdersCalled, false, 'Shop 2 fetchOrders must be skipped once Shop 1 reports subrequestBudgetExhausted');
      assert.equal(budgetReport.errorCount, 0);
      assert.equal(budgetReport.outcomes[1].status, 'SKIPPED');
    } finally {
      sqlite.close();
    }
  });

  it('TC-M4S2-FE-04: FE bell badge count stays preserved when switching tabs and ignores stale out-of-order responses', async () => {
    const bootSrc = fs.readFileSync(path.resolve(import.meta.dirname, '../../apps/fe/js/dashboard/omihub-live-bootstrap.js'), 'utf8');
    const reg = new Map<string, any>();
    const makeEl = (id: string) => {
      const cls = new Set<string>();
      const el: any = {
        id,
        innerHTML: '',
        textContent: '',
        style: { display: 'none' },
        children: [],
        classList: {
          add: (c: string) => cls.add(c),
          remove: (c: string) => cls.delete(c),
          contains: (c: string) => cls.has(c),
        },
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

    const now = 1796280000000;
    let resolveSlowNew!: (val: any) => void;
    let slowNewStarted = false;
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
      localStorage: { getItem: (k: string) => (k === 'omihub_notif_last_read_ms' ? String(now - 50000) : null), setItem: () => {} },
      OmiHubAdminGate: {
        resolveApiBaseUrl: () => 'https://omihub.api',
        apiFetch: async (_b: string, _m: string, _p: string, opts: any) => {
          const cat = opts?.query?.category || 'important';
          if (cat === 'important') {
            return {
              ok: true,
              status: 200,
              json: {
                data: {
                  latestCursorMs: now,
                  latestCursorEventId: 'ev_imp_2',
                  items: [
                    { eventId: 'ev_imp_2', orderSn: 'ORD_2', kind: 'RETURN_REFUND', badge: 'Hoàn', title: 'Hoàn #ORD_2', message: 'Shopee', createdAt: now },
                    { eventId: 'ev_imp_1', orderSn: 'ORD_1', kind: 'NEW_ORDER', badge: 'Mới', title: 'Mới #ORD_1', message: 'Shopee', createdAt: now - 1000 },
                  ],
                },
              },
            };
          }
          if (cat === 'new') {
            slowNewStarted = true;
            return await new Promise((resolve) => {
              resolveSlowNew = resolve;
            });
          }
          return {
            ok: true,
            status: 200,
            json: {
              data: {
                latestCursorMs: now,
                latestCursorEventId: 'ev_cr_1',
                items: [
                  { eventId: 'ev_cr_1', orderSn: 'ORD_CR_1', kind: 'CANCELLED', badge: 'Huỷ', title: 'Huỷ #ORD_CR_1', message: 'Lazada', createdAt: now },
                ],
              },
            },
          };
        },
      },
      setInterval: () => 1,
      clearInterval: () => {},
    };

    new Function('window', 'document', bootSrc)(win, doc);
    win.OmiHubOrderNotifications.init();
    await new Promise((r) => setTimeout(r, 30));

    const badgeDesk = reg.get('notif-unread-badge-desktop');
    assert.equal(badgeDesk.textContent, '2');
    assert.equal(badgeDesk.classList.contains('hidden'), false);

    // Start slow 'new' fetch, then immediately switch to 'cancel_return'
    const newPromise = win.OmiHubOrderNotifications.setCategory('new');
    assert.equal(slowNewStarted, true);
    // While 'new' has 0 items, badge must STILL preserve the 2 unread alerts from 'important'
    assert.equal(badgeDesk.textContent, '2');
    assert.equal(badgeDesk.classList.contains('hidden'), false);

    await win.OmiHubOrderNotifications.setCategory('cancel_return');
    assert.equal(win.OmiHubOrderNotifications.getState().activeCategory, 'cancel_return');
    assert.equal(win.OmiHubOrderNotifications.getState().items.length, 1);

    // Resolve stale 'new' request out-of-order: must be ignored without overwriting cancel_return items
    resolveSlowNew({
      ok: true,
      status: 200,
      json: { data: { latestCursorMs: now, latestCursorEventId: 'ev_stale', items: [{ eventId: 'ev_stale', orderSn: 'STALE', kind: 'NEW_ORDER', title: 'Stale', message: 'Stale', createdAt: now }] } },
    });
    await newPromise;
    assert.equal(win.OmiHubOrderNotifications.getState().activeCategory, 'cancel_return');
    assert.equal(win.OmiHubOrderNotifications.getState().items.length, 1);

    // markAllRead clears both active tab & preserved important badge to 0
    win.OmiHubOrderNotifications.markAllRead();
    assert.equal(badgeDesk.textContent, '0');
    assert.equal(badgeDesk.classList.contains('hidden'), true);
    win.OmiHubOrderNotifications.stop();
  });
});
