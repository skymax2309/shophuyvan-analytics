import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { DatabaseSync } from 'node:sqlite';
import workerApp from '../../services/app/src/index.ts';
import { ConnectorRegistry } from '../../services/app/src/core/connector-registry.ts';
import { encryptSecret } from '../../services/app/src/core/crypto-vault.ts';
import { CronReconcilerService } from '../../services/app/src/modules/ops/cron-reconciler.service.ts';
import { WebhookIngestionService } from '../../services/app/src/modules/channels/webhook-ingestion.service.ts';
import { OrderReturnsService } from '../../services/app/src/modules/orders/order-returns.service.ts';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';

function applyAllMigrations(sqlite: DatabaseSync) {
  const migrationsDir = path.resolve(import.meta.dirname, '../../services/app/migrations');
  for (const f of fs.readdirSync(migrationsDir).filter((x) => x.endsWith('.sql')).sort()) {
    sqlite.exec(fs.readFileSync(path.join(migrationsDir, f), 'utf8'));
  }
}

async function seedTestEnv(sqlite: DatabaseSync) {
  applyAllMigrations(sqlite);
  const db = createD1(sqlite);
  const { bucket } = createR2();
  const masterKey = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  const env: any = {
    ENVIRONMENT: 'production',
    DB: db,
    BUCKET: bucket,
    REPORTS_BUCKET: bucket,
    EVIDENCE_BUCKET: bucket,
    OMIHUB_MASTER_ENCRYPTION_KEY: masterKey,
    OMIHUB_JWT_SECRET: 'r39-r6-test-jwt-secret-32-chars!!',
  };
  return { db, bucket, env, masterKey, now: Date.now() };
}

describe('Slice R6: Returns Realtime Auto-Sync (Webhook, Cron, TikTok Bridge, 30s UI Auto-Refresh)', () => {
  it('TC-R6-01: syncReturnFromWebhookEvent creates RETURN_REFUND directly and promotes CANCELLED with failure timeline to FAILED_DELIVERY while ignoring unshipped cancels', async () => {
    const sqlite = new DatabaseSync(':memory:');
    const { db, now } = await seedTestEnv(sqlite);
    const svc = new OrderReturnsService();

    const rDirect = await svc.syncReturnFromWebhookEvent(db, {
      shopId: 'shp_1',
      channel: 'shopee',
      orderSn: '261207RET_DIRECT',
      status: 'REFUNDED',
      trackingNumber: 'SPXRET001',
      totalAmount: 145000,
      eventTs: now - 5000,
      orderCreatedAt: now - 2 * 86_400_000,
    });
    assert.equal(rDirect.matched, true);
    assert.equal(rDirect.changed, true);
    assert.equal(rDirect.returnType, 'RETURN_REFUND');

    const tEv = now - 60_000;
    sqlite.exec(`
      INSERT INTO orders (id, order_sn, shop_id, channel, status, warehouse_status, tracking_number, shipping_carrier, total_amount, print_count, created_at, updated_at)
      VALUES
        ('ord_r6_fail', '261207CANCEL_FAIL', 'shp_1', 'shopee', 'CANCELLED', 'CHO_XAC_NHAN', 'GRQ9FAIL', 'GHN', 199000, 0, ${now - 86_400_000}, ${tEv}),
        ('ord_r6_plain', '261207CANCEL_PLAIN', 'shp_1', 'shopee', 'CANCELLED', 'CHO_XAC_NHAN', '', 'SPX', 89000, 0, ${now - 86_400_000}, ${tEv});
      INSERT INTO order_logistics_timelines (
        id, order_id, shop_id, channel, order_sn, tracking_number, shipping_carrier,
        source_endpoint, sync_status, latest_event_time_ms, latest_event_title, latest_event_description,
        events_json, events_count, is_terminal, last_synced_at, next_retry_after, updated_at
      ) VALUES (
        'olt_r6_fail', 'ord_r6_fail', 'shp_1', 'shopee', '261207CANCEL_FAIL', 'GRQ9FAIL', 'GHN',
        '/api/v2/logistics/get_tracking_info', 'OK', ${tEv}, 'RETURN_INITIATED', 'Giao hàng không thành công - hoàn về người gửi',
        '${JSON.stringify([{ eventKey: 'e1', timestampMs: tEv, timeIso: new Date(tEv).toISOString(), title: 'RETURN_INITIATED', description: 'Giao hàng không thành công - hoàn về người gửi', statusCode: 'RETURN_INITIATED', trackingNumber: 'GRQ9FAIL', sourceChannel: 'shopee', isWarehouseEvent: false }])}',
        1, 0, ${tEv}, ${tEv + 3600_000}, ${tEv}
      );
    `);

    const rFail = await svc.syncReturnFromWebhookEvent(db, {
      shopId: 'shp_1',
      channel: 'shopee',
      orderSn: '261207CANCEL_FAIL',
      status: 'CANCELLED',
      trackingNumber: 'GRQ9FAIL',
      eventTs: tEv,
    });
    assert.equal(rFail.matched, true);
    assert.equal(rFail.returnType, 'FAILED_DELIVERY');

    const rPlain = await svc.syncReturnFromWebhookEvent(db, {
      shopId: 'shp_1',
      channel: 'shopee',
      orderSn: '261207CANCEL_PLAIN',
      status: 'CANCELLED',
      eventTs: tEv,
    });
    assert.equal(rPlain.matched, false, 'Unshipped buyer cancel without failure timeline must not become return');
  });

  it('TC-R6-02: Shopee and Lazada webhooks trigger realtime return projection in executionCtx.waitUntil', async () => {
    const sqlite = new DatabaseSync(':memory:');
    const { env, masterKey, now } = await seedTestEnv(sqlite);
    const shpKey = 'shopee_secret_test_r6_12345';
    const lzdKey = 'lazada_secret_test_r6_67890';
    const encShp = await encryptSecret(shpKey, masterKey);
    const encLzd = await encryptSecret(lzdKey, masterKey);

    sqlite
      .prepare(
        `INSERT INTO shops (id, channel, shop_id, shop_name, partner_id, partner_key, app_category, auth_status, environment, created_at, updated_at)
         VALUES (?, 'shopee', 'shp_wh_1', 'Shopee WH', 'PID_SHP', ?, 'inhouse', 'ACTIVE', 'live', ?, ?)`
      )
      .run('s_shp_wh', encShp, now, now);
    sqlite
      .prepare(
        `INSERT INTO shops (id, channel, shop_id, shop_name, partner_id, partner_key, app_category, auth_status, environment, created_at, updated_at)
         VALUES (?, 'lazada', 'lzd_wh_1', 'Lazada WH', 'PID_LZD', ?, 'inhouse', 'ACTIVE', 'live', ?, ?)`
      )
      .run('s_lzd_wh', encLzd, now, now);

    const pendingPromises: Promise<unknown>[] = [];
    const execCtx = {
      waitUntil(p: Promise<unknown>) {
        pendingPromises.push(Promise.resolve(p));
      },
      passThroughOnException() {},
    };

    const shpUrl = 'https://omihub.api/api/webhooks/shopee';
    const shpPayload = JSON.stringify({
      shop_id: 'shp_wh_1',
      code: 3,
      timestamp: Math.floor(now / 1000),
      data: {
        ordersn: 'SHP-WH-RET-01',
        status: 'RETURNED',
        tracking_no: 'SPXWH0001',
        total_amount: 175000,
        create_time: Math.floor((now - 86_400_000) / 1000),
        update_time: Math.floor(now / 1000),
      },
    });
    const shpSig = crypto.createHmac('sha256', shpKey).update(`${shpUrl}|${shpPayload}`).digest('hex');
    const shpRes = await workerApp.fetch(
      new Request(shpUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: shpSig },
        body: shpPayload,
      }),
      env,
      execCtx as any
    );
    assert.equal(shpRes.status, 200);

    const lzdPayload = JSON.stringify({
      seller_id: 'lzd_wh_1',
      message_type: 2,
      data: {
        trade_order_id: 'LZD-WH-RET-01',
        order_status: 'RETURNED',
        tracking_number: 'LEXWH0002',
        price: 220000,
        created_at: new Date(now - 86_400_000).toISOString(),
        status_update_time: Math.floor(now / 1000),
      },
    });
    const lzdSig = crypto.createHmac('sha256', lzdKey).update(`PID_LZD${lzdPayload}`).digest('hex').toUpperCase();
    const lzdRes = await workerApp.fetch(
      new Request('https://omihub.api/api/webhooks/lazada', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: lzdSig },
        body: lzdPayload,
      }),
      env,
      execCtx as any
    );
    assert.equal(lzdRes.status, 200);

    // Second Lazada reverse-order webhook (message_type: 2 without order_status -> REVERSE_ORDER -> RETURN_REFUND)
    const lzdRevPayload = JSON.stringify({
      seller_id: 'lzd_wh_1',
      message_type: 2,
      data: {
        trade_order_id: 'LZD-WH-REV-01',
        tracking_number: 'LEXWH0003',
        price: 185000,
        created_at: new Date(now - 72_000_000).toISOString(),
        status_update_time: Math.floor(now / 1000),
      },
    });
    const lzdRevSig = crypto.createHmac('sha256', lzdKey).update(`PID_LZD${lzdRevPayload}`).digest('hex').toUpperCase();
    const lzdRevRes = await workerApp.fetch(
      new Request('https://omihub.api/api/webhooks/lazada', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: lzdRevSig },
        body: lzdRevPayload,
      }),
      env,
      execCtx as any
    );
    assert.equal(lzdRevRes.status, 200);

    assert.ok(pendingPromises.length >= 3, 'All return/reverse webhooks must schedule background return projection');
    await Promise.all(pendingPromises);

    const rows = sqlite
      .prepare('SELECT order_sn, channel, return_type, tracking_number FROM return_orders ORDER BY order_sn;')
      .all() as Array<{ order_sn: string; channel: string; return_type: string; tracking_number: string }>;
    assert.equal(rows.length, 3);
    assert.deepEqual(
      rows.map((r) => [r.order_sn, r.channel, r.return_type]),
      [
        ['LZD-WH-RET-01', 'lazada', 'FAILED_DELIVERY'],
        ['LZD-WH-REV-01', 'lazada', 'RETURN_REFUND'],
        ['SHP-WH-RET-01', 'shopee', 'FAILED_DELIVERY'],
      ]
    );
  });

  it('TC-R6-03: CronReconcilerService promotes CANCELLED failed-delivery orders for Shopee and queues SYNC_RETURNS for online TikTok Seller Center bridge without Partner OAuth', async () => {
    const sqlite = new DatabaseSync(':memory:');
    const { db, bucket, masterKey, now } = await seedTestEnv(sqlite);
    const encSecret = await encryptSecret('dummy_secret', masterKey);
    const encToken = await encryptSecret('dummy_access_tok', masterKey);

    sqlite
      .prepare(
        `INSERT INTO shops (id, channel, shop_id, shop_name, partner_id, partner_key, access_token, refresh_token, token_expire_at, app_category, auth_status, environment, sync_orders, created_at, updated_at)
         VALUES (?, 'shopee', 'shp_cron_1', 'Shopee Cron', 'PID_CRON', ?, ?, ?, ?, 'inhouse', 'ACTIVE', 'live', 1, ?, ?)`
      )
      .run('s_shp_c', encSecret, encToken, encToken, now + 4 * 3600_000, now, now);

    sqlite
      .prepare(
        `INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, app_category, environment, sync_orders, created_at, updated_at)
         VALUES ('s_ttk_c', 'tiktok', '7499999999999999991', 'TikTok Online Bridge', 'ACTIVE', 'inhouse', 'live', 1, ?, ?)`
      )
      .run(now, now);

    sqlite
      .prepare(
        `INSERT INTO tiktok_bridge_sessions (
           shop_id, status, source_mode, profile_key, last_heartbeat_at, updated_at
         ) VALUES ('7499999999999999991', 'CONNECTED_VERIFIED', 'TIKTOK_SELLER_CENTER_PRIVATE_ENDPOINT', 'prof_ttk_749', ?, ?)`
      )
      .run(now - 30_000, now);

    const tEv = now - 3600_000;
    sqlite.exec(`
      INSERT INTO orders (id, order_sn, shop_id, channel, status, warehouse_status, tracking_number, shipping_carrier, total_amount, print_count, created_at, updated_at)
      VALUES ('ord_cron_fd', '261207CRON_FD', 'shp_cron_1', 'shopee', 'CANCELLED', 'DA_DONG_GOI', 'SPXCRON99', 'SPX', 150000, 1, ${now - 86_400_000}, ${tEv});
    `);

    const reg = new ConnectorRegistry();
    reg.register({
      manifest: { channelId: 'shopee' },
      fetchOrders: async () => ({ orders: [], hasMore: false }),
      fetchReturnList: async () => ({ ok: true, items: [] }),
    } as any);
    let ttkOAuthCalled = false;
    reg.register({
      manifest: { channelId: 'tiktok' },
      refreshAccessToken: async () => {
        ttkOAuthCalled = true;
        throw new Error('Must not call Partner OAuth for Seller Center TikTok');
      },
    } as any);

    const reconciler = new CronReconcilerService(new WebhookIngestionService());
    const report = await reconciler.runCycle({
      db,
      bucket,
      registry: reg,
      masterEncryptionKey: masterKey,
    });
    assert.equal(report.errorCount, 0);
    assert.equal(ttkOAuthCalled, false, 'Cron must never call TikTok Partner OAuth');

    const fdRow = sqlite
      .prepare("SELECT order_sn, return_type FROM return_orders WHERE order_sn = '261207CRON_FD';")
      .get() as { order_sn: string; return_type: string } | undefined;
    assert.ok(fdRow);
    assert.equal(fdRow.return_type, 'FAILED_DELIVERY');

    const cmdRows = sqlite
      .prepare("SELECT key, value FROM system_auth_settings WHERE key LIKE 'tiktok_cmd::7499999999999999991::%';")
      .all() as Array<{ key: string; value: string }>;
    assert.equal(cmdRows.length, 1);
    const cmd = JSON.parse(cmdRows[0].value);
    assert.equal(cmd.type, 'SYNC_RETURNS');
    assert.equal(cmd.status, 'QUEUED');
  });

  it('TC-R6-04: FE order-returns-manager starts 30s silent auto-refresh, pauses when modal/hidden, preserves selection, and shows honest auto-sync empty state', async () => {
    const mgrPath = path.resolve(import.meta.dirname, '../../apps/fe/js/orders/order-returns-manager.js');
    const mgrSrc = fs.readFileSync(mgrPath, 'utf8');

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
        checked: false,
        disabled: false,
        children: [] as any[],
        listeners: {} as Record<string, Function[]>,
        classList: {
          add() {},
          remove() {},
          contains(cls: string) {
            return String(el.className || '').split(/\s+/).includes(cls);
          },
        },
        get innerHTML() {
          return _inner;
        },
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
              '.shv-ret-sub': makeEl('__sub__'),
            };
          }
        },
        appendChild(ch: any) {
          this.children.push(ch);
          ch.parentNode = this;
          if (ch.id) elements.set(ch.id, ch);
          return ch;
        },
        removeChild(ch: any) {
          this.children = this.children.filter((x: any) => x !== ch);
          return ch;
        },
        addEventListener(t: string, fn: Function) {
          this.listeners[t] = this.listeners[t] || [];
          this.listeners[t].push(fn);
        },
        querySelector(sel: string) {
          if (['#shv-ret-results-wrap', '#shv-ret-tabs-wrap', '#shv-ret-batch-slot', '.shv-ret-sub'].includes(sel)) {
            return (el._subSlots && el._subSlots[sel]) || null;
          }
          if (sel.startsWith('#')) return elements.get(sel.slice(1)) || null;
          return null;
        },
        querySelectorAll() {
          return [];
        },
        setAttribute() {},
        getAttribute() {
          return '';
        },
        hasAttribute() {
          return false;
        },
      };
      if (id) elements.set(id, el);
      return el;
    };

    const deskHost = makeEl('orders-desktop-workbench-host');
    const mobHost = makeEl('orders-mobile-webapp-host');
    const bodyEl = makeEl('__body__');
    const modalClasses = new Set<string>(['modal-backdrop']);
    const modalEl: any = {
      id: 'modal-confirm-return-receipt',
      style: { display: '' },
      classList: {
        contains(cls: string) {
          return modalClasses.has(cls);
        },
        add(cls: string) {
          modalClasses.add(cls);
        },
        remove(cls: string) {
          modalClasses.delete(cls);
        },
      },
    };
    const docListeners: Record<string, Function[]> = {};
    const docObj: any = {
      body: bodyEl,
      visibilityState: 'visible',
      getElementById(id: string) {
        if (id === 'orders-desktop-workbench-host') return deskHost;
        if (id === 'orders-mobile-webapp-host') return mobHost;
        if (id === 'modal-confirm-return-receipt') return modalEl;
        return elements.get(id) || null;
      },
      createElement: () => makeEl(),
      querySelector: () => null,
      addEventListener(t: string, fn: Function) {
        docListeners[t] = docListeners[t] || [];
        docListeners[t].push(fn);
      },
      removeEventListener(t: string, fn: Function) {
        docListeners[t] = (docListeners[t] || []).filter((x) => x !== fn);
      },
    };

    let fetchCount = 0;
    let resolveSlowFetch: (() => void) | null = null;
    let slowNextFetch = false;
    let activeSurface = 'desktop';
    let intervalCb: Function | null = null;
    let intervalMs = 0;
    let clearedCount = 0;
    const windowObj: any = {
      innerWidth: 1366,
      OmiHubOrderRouter: { getActiveSurface: () => activeSurface },
      apiRequest: async () => {
        fetchCount++;
        if (slowNextFetch) {
          slowNextFetch = false;
          await new Promise<void>((resolve) => {
            resolveSlowFetch = resolve;
          });
        }
        return {
          ok: true,
          json: {
            success: true,
            data: {
              items: [],
              counts: { all: 0, failedDelivery: 0, returnRefund: 0, lost: 0, pending: 0, shipperReturned: 0, restocked: 0 },
              channelCounts: { all: 0, shopee: 0, lazada: 0, tiktok: 0 },
            },
          },
        };
      },
      setInterval(fn: Function, ms: number) {
        intervalCb = fn;
        intervalMs = ms;
        return 101;
      },
      clearInterval() {
        clearedCount++;
        intervalCb = null;
      },
      showToast() {},
    };
    windowObj.window = windowObj;
    windowObj.document = docObj;

    vm.runInNewContext(mgrSrc, {
      window: windowObj,
      document: docObj,
      setTimeout,
      clearTimeout,
      Date,
      Set,
      Array,
      Number,
      String,
      Boolean,
      Object,
      Math,
      Promise,
    });

    const mgr = windowObj.OmiHubReturnsManager;
    mgr.openReturnsWorkspace('FAILED_DELIVERY', { surface: 'desktop' });
    await new Promise((r) => setTimeout(r, 25));

    assert.equal(intervalMs, 30000);
    assert.ok(typeof intervalCb === 'function', 'Must schedule 30s silent auto-refresh timer on open');
    assert.equal(fetchCount, 1);

    const deskRoot = deskHost.children[0];
    const deskHtml = deskRoot.innerHTML;
    const deskResults = deskRoot.querySelector('#shv-ret-results-wrap').innerHTML;
    const deskSubText = deskRoot.querySelector('.shv-ret-sub').textContent;
    assert.ok(deskHtml.includes('Tự động đồng bộ realtime từ Shopee, Lazada, TikTok Shop'));
    assert.ok(deskSubText.includes('Tự động đồng bộ realtime từ Shopee, Lazada, TikTok Shop · Cập nhật lúc '));
    assert.ok(deskResults.includes('Chưa có đơn nào trong mục này'));
    assert.equal(deskResults.includes('Đồng bộ đơn hoàn ngay'), false, 'Empty state must not show misleading manual sync CTA');

    // Timer tick while visible and mounted modal is closed (backdrop without open/active/flex) triggers silent reload
    await intervalCb!();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(fetchCount, 2, 'Mounted closed modal-backdrop must not block auto-refresh');

    // Timer tick skips while modal has .open, and resumes once .open is removed
    modalClasses.add('open');
    await intervalCb!();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(fetchCount, 2, 'Auto-refresh must pause while confirm modal has .open');
    modalClasses.delete('open');
    await intervalCb!();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(fetchCount, 3, 'Auto-refresh must resume cleanly after modal closes');

    // Overlapping silent ticks must skip while slow request is in flight
    slowNextFetch = true;
    const slowTick = intervalCb!();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(fetchCount, 4);
    await intervalCb!();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(fetchCount, 4, 'Overlapping silent refresh tick must skip while previous load is in flight');
    resolveSlowFetch!();
    await slowTick;
    await new Promise((r) => setTimeout(r, 10));

    // Timer tick skips while tab is hidden
    docObj.visibilityState = 'hidden';
    await intervalCb!();
    assert.equal(fetchCount, 4, 'Auto-refresh must pause while document is hidden');

    // Visibility resume while open triggers immediate silent refresh
    docObj.visibilityState = 'visible';
    (docListeners.visibilitychange || []).forEach((fn) => fn());
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(fetchCount, 5, 'Switching back to visible tab triggers silent refresh');

    activeSurface = 'mobile';
    windowObj.innerWidth = 390;
    mgr.openReturnsWorkspace('FAILED_DELIVERY', { surface: 'mobile' });
    await new Promise((r) => setTimeout(r, 25));
    const mobRoot = mobHost.children[0];
    const mobResults = mobRoot.querySelector('#shv-ret-results-wrap').innerHTML;
    assert.equal(mobResults.includes('<table'), false);
    assert.ok(mobResults.includes('Tự động đồng bộ realtime từ các sàn.'));

    mgr.closeReturnsWorkspace();
    assert.ok(clearedCount >= 1, 'Must clear auto-refresh timer on workspace close');
  });
});
