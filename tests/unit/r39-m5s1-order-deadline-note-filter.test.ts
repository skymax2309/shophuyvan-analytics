import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { DatabaseSync } from 'node:sqlite';
import workerApp from '../../services/app/src/index.ts';
import { StaffAuthService } from '../../services/app/src/modules/auth/staff-auth.service.ts';
import { inspectOrdersMetadataColumns, invalidateOrdersSchemaCache } from '../../services/app/src/modules/orders/order-metadata.util.ts';
import { OrderService } from '../../services/app/src/modules/orders/order.service.ts';
import { WebhookIngestionService } from '../../services/app/src/modules/channels/webhook-ingestion.service.ts';
import { ShopeeConnector } from '../../services/app/src/modules/channels/shopee/shopee.connector.ts';
import { LazadaOmsConnector } from '../../services/app/src/modules/channels/lazada/lazada.connector.ts';
import { parseSellerCenterOrderPage } from '../../services/app/src/modules/channels/tiktok/tiktok-seller-private-readmodel.ts';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';

function applyMigrations(sqlite: DatabaseSync) {
  const migrationsDir = path.resolve(import.meta.dirname, '../../services/app/migrations');
  for (const f of fs.readdirSync(migrationsDir).filter((x) => x.endsWith('.sql')).sort()) {
    sqlite.exec(fs.readFileSync(path.join(migrationsDir, f), 'utf8'));
  }
}

function createBootstrappedEnv(initialOrders: any[] = []) {
  const windowObj: any = {
    __OMIHUB_LIVE_STATE__: {
      shops: [
        { shop_id: '166563639', shop_name: 'chihuy2309', channel: 'shopee' },
        { shop_id: '200166591213', shop_name: 'kinhdoanhonline', channel: 'lazada' },
      ],
      orders: initialOrders,
    },
    currentOrderMainStatus: 'cho-lay-hang',
    currentOrderSubStatus: 'all',
    showToast: () => {},
    openModal: () => {},
    closeModal: () => {},
  };
  windowObj.window = windowObj;
  windowObj.globalThis = windowObj;

  const elements = new Map<string, any>();
  const makeEl = (id?: string) => {
    const el: any = {
      id: id || '',
      value: '',
      checked: false,
      style: {},
      className: '',
      innerHTML: '',
      innerText: '',
      textContent: '',
      disabled: false,
      children: [],
      attrs: new Map<string, string>(),
      classList: {
        _set: new Set<string>(),
        add: (...c: string[]) => c.forEach((x) => el.classList._set.add(x)),
        remove: (...c: string[]) => c.forEach((x) => el.classList._set.delete(x)),
        contains: (c: string) => el.classList._set.has(c),
        toggle: (c: string, force?: boolean) => {
          if (force === true) el.classList._set.add(c);
          else if (force === false) el.classList._set.delete(c);
          else if (el.classList._set.has(c)) el.classList._set.delete(c);
          else el.classList._set.add(c);
        },
      },
      setAttribute: (k: string, v: string) => el.attrs.set(k, String(v)),
      getAttribute: (k: string) => el.attrs.get(k) ?? null,
      addEventListener: () => {},
      appendChild: (c: any) => { el.children.push(c); return c; },
      removeChild: (c: any) => { const idx = el.children.indexOf(c); if (idx >= 0) el.children.splice(idx, 1); return c; },
      insertBefore: (c: any) => { el.children.unshift(c); return c; },
      querySelector: () => null,
      querySelectorAll: () => [],
      focus: () => {},
      select: () => {},
    };
    return el;
  };
  const docObj: any = {
    readyState: 'complete',
    body: makeEl('body'),
    head: makeEl('head'),
    getElementById: (id: string) => elements.get(id) || null,
    createElement: (tag: string) => makeEl(tag),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
    execCommand: () => true,
  };
  return { windowObj, docObj, makeEl, elements };
}

describe('R39 M5 Slice 1: Ship-by deadline, quick copy, internal note & expanded filters', () => {
  it('TC-M5S1-D1-01: migration 0020 adds ship_by_date + internal_note and inspectOrdersMetadataColumns detects them', async () => {
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const db = createD1(sqlite);
    invalidateOrdersSchemaCache(db);

    const cols = await inspectOrdersMetadataColumns(db);
    assert.equal(cols.hasShipByDate, true);
    assert.equal(cols.hasInternalNote, true);
    assert.equal(cols.hasAllMetadataColumns, true);

    const colRows = sqlite.prepare("PRAGMA table_info('orders')").all() as Array<{ name: string }>;
    assert.ok(colRows.some((r) => r.name === 'ship_by_date'));
    assert.ok(colRows.some((r) => r.name === 'internal_note'));
    sqlite.close();
  });

  it('TC-M5S1-CONN-02: Shopee/Lazada/TikTok extract ship_by_date, WebhookIngestion persists & backfills cleanly without wiping internal_note', async () => {
    const shopeeFetch = async (url: string) => {
      if (url.includes('get_order_list')) {
        return new Response(
          JSON.stringify({ response: { order_list: [{ order_sn: 'SHP_DEADLINE_1' }], more: false } }),
          { status: 200 }
        );
      }
      if (url.includes('get_order_detail')) {
        return new Response(
          JSON.stringify({
            response: {
              order_list: [
                {
                  order_sn: 'SHP_DEADLINE_1',
                  order_status: 'READY_TO_SHIP',
                  currency: 'VND',
                  total_amount: 150000,
                  payment_method: 'COD',
                  cod: true,
                  create_time: 1796200000,
                  update_time: 1796200100,
                  ship_by_date: 1796380000,
                  shipping_carrier: 'SPX Express',
                  package_list: [{ package_number: 'OFG123456', shipping_carrier: 'SPX Express' }],
                  item_list: [{ item_id: 11, model_id: 22, item_sku: 'SKU_K1', model_quantity_purchased: 1, model_discounted_price: 150000 }],
                },
              ],
            },
          }),
          { status: 200 }
        );
      }
      if (url.includes('get_tracking_number')) {
        return new Response(JSON.stringify({ response: { tracking_number: 'SPXVN001' } }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    };

    const shopee = new ShopeeConnector(shopeeFetch as any);
    const shopeePage = await shopee.fetchOrders(
      {
        tenantId: 't1',
        shopId: '166563639',
        channelId: 'shopee',
        credentials: { channelId: 'shopee', shopId: '166563639', environment: 'live', partnerId: '100', partnerKey: 'sec' },
        tokens: { accessToken: 'tok', refreshToken: 'ref', expireAtEpochMs: Date.now() + 3600_000 },
      },
      {}
    );
    assert.equal(shopeePage.orders[0].shipByDateIso, new Date(1796380000 * 1000).toISOString());

    const lazadaFetch = async (url: string) => {
      if (url.includes('/orders/get')) {
        return new Response(
          JSON.stringify({
            data: {
              orders: [
                {
                  order_id: 900123,
                  statuses: ['pending'],
                  price: '99000',
                  payment_method: 'COD',
                  created_at: '2026-12-03 10:00:00 +0700',
                  updated_at: '2026-12-03 10:05:00 +0700',
                  promised_shipping_times: '2026-12-04 18:00:00 +0700',
                },
              ],
            },
          }),
          { status: 200 }
        );
      }
      if (url.includes('/orders/items/get')) {
        return new Response(
          JSON.stringify({
            data: [{ order_id: 900123, order_items: [{ order_item_id: 1, name: 'Sp Lzd', sku: 'LZD_K1', paid_price: '99000', status: 'pending' }] }],
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 200 });
    };

    const lazada = new LazadaOmsConnector(lazadaFetch as any);
    const lzdPage = await lazada.fetchOrders(
      {
        tenantId: 't1',
        shopId: '200166591213',
        channelId: 'lazada',
        credentials: { channelId: 'lazada', shopId: '200166591213', environment: 'live', partnerId: '101', partnerKey: 'lsec' },
        tokens: { accessToken: 'ltok', refreshToken: 'lref', expireAtEpochMs: Date.now() + 3600_000 },
      },
      {}
    );
    assert.equal(lzdPage.orders[0].shipByDateIso, new Date('2026-12-04T18:00:00+07:00').toISOString());

    const ttParsed = parseSellerCenterOrderPage(
      {
        code: 0,
        data: {
          main_orders: [
            {
              main_order_id: '587554091918919023',
              trade_order_module: { create_time: '1796200000', update_time: '1796200100' },
              order_status_module: [{ main_order_status: 200, main_sub_order_status: 201, sku_display_status: 1 }],
              fulfillment_module: [{ fulfillment_status_v2: 1, rts_sla_time: '1796400000' }],
              delivery_module: [],
              sku_module: [{ sku_id: '1', seller_sku_name: 'TT_SKU_1', quantity: 1 }],
            },
          ],
          has_more: false,
          total_count: 1,
        },
      },
      '749453312345678',
      ['749453312345678']
    );
    assert.equal(ttParsed.orders[0].shipByTimeRaw, '1796400000');

    // WebhookIngestion persists ship_by_date and backfills NULL ship_by_date on ACK_DUPLICATE while preserving internal_note
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const db = createD1(sqlite);
    const { bucket } = createR2();
    const ingestSvc = new WebhookIngestionService();

    // First insert without shipByDate
    await ingestSvc.ingestOrderWebhook(
      bucket,
      db,
      JSON.stringify({ order_sn: 'ORD_SLA_1' }),
      {
        orderSn: 'ORD_SLA_1',
        channel: 'shopee',
        shopId: '166563639',
        status: 'READY_TO_SHIP',
        totalAmount: 100000,
        providerCreatedAt: 1796200000,
        providerEventTimestamp: 1796200100,
        items: [{ sku: 'K1', itemName: 'Item 1', quantity: 1, price: 100000 }],
      },
      { skipIfUnchanged: true }
    );
    sqlite.prepare("UPDATE orders SET internal_note = 'Khach VIP' WHERE order_sn = 'ORD_SLA_1'").run();

    // Duplicate poll with same event timestamp now carries shipByDate -> backfilled without losing internal_note!
    await ingestSvc.ingestOrderWebhook(
      bucket,
      db,
      JSON.stringify({ order_sn: 'ORD_SLA_1' }),
      {
        orderSn: 'ORD_SLA_1',
        channel: 'shopee',
        shopId: '166563639',
        status: 'READY_TO_SHIP',
        totalAmount: 100000,
        shipByDate: 1796380000,
        providerCreatedAt: 1796200000,
        providerEventTimestamp: 1796200100,
        items: [{ sku: 'K1', itemName: 'Item 1', quantity: 1, price: 100000 }],
      },
      { skipIfUnchanged: true }
    );
    const savedRow = sqlite.prepare("SELECT ship_by_date, internal_note FROM orders WHERE order_sn = 'ORD_SLA_1'").get() as any;
    assert.equal(savedRow.ship_by_date, 1796380000 * 1000);
    assert.equal(savedRow.internal_note, 'Khach VIP');
    sqlite.close();
  });

  it('TC-M5S1-NOTE-03: PATCH /api/v1/orders/:orderSn/note updates & clears note with RBAC, shop isolation & 500-char guard', async () => {
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const db = createD1(sqlite);
    const { bucket } = createR2();
    const now = Date.now();
    sqlite.exec(`
      INSERT INTO tenants (id, name, created_at) VALUES ('inhouse_default', 'Shop Huy Van', ${now});
      INSERT INTO users (id, tenant_id, email, password_hash, full_name, role, allowed_shop_ids_json, status, created_at, updated_at)
        VALUES ('u_cskh', 'inhouse_default', 'cskh@shophuyvan.vn', 'hash', 'CSKH', 'CSKH', '["shop_A"]', 'ACTIVE', ${now}, ${now});
    `);
    sqlite.prepare(`
      INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, currency, created_at, updated_at)
      VALUES ('ord_1', 'shop_A', 'SN_A_1', 'shopee', 'READY_TO_SHIP', 'CHO_XAC_NHAN', 100000, 'VND', ?, ?),
             ('ord_2', 'shop_B', 'SN_B_1', 'shopee', 'READY_TO_SHIP', 'CHO_XAC_NHAN', 100000, 'VND', ?, ?)
    `).run(now, now, now, now);

    const jwtSecret = 'r39-m5-note-jwt-secret-min-32chars!';
    const masterKey = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    const auth = new StaffAuthService(jwtSecret);
    const tokenShopA = await auth.issueJwt(
      {
        id: 'u_cskh',
        tenantId: 'inhouse_default',
        email: 'cskh@shophuyvan.vn',
        fullName: 'CSKH',
        role: 'CSKH',
        allowedShopIds: ['shop_A'],
        status: 'ACTIVE',
        createdAt: now,
      },
      { tv: 1, sv: 1 }
    );
    const env: any = { DB: db, BUCKET: bucket, REPORTS_BUCKET: bucket, OMIHUB_JWT_SECRET: jwtSecret, OMIHUB_MASTER_ENCRYPTION_KEY: masterKey };

    const forbiddenCross = await workerApp.fetch(
      new Request('https://omihub.api/api/v1/orders/SN_B_1/note', {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${tokenShopA}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ note: 'Hack' }),
      }),
      env
    );
    assert.equal(forbiddenCross.status, 403);

    const tooLong = await workerApp.fetch(
      new Request('https://omihub.api/api/v1/orders/SN_A_1/note', {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${tokenShopA}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ shopId: 'shop_A', note: 'x'.repeat(501) }),
      }),
      env
    );
    assert.equal(tooLong.status, 400);

    const okSave = await workerApp.fetch(
      new Request('https://omihub.api/api/v1/orders/SN_A_1/note', {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${tokenShopA}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ shopId: 'shop_A', note: 'Goi can than K162' }),
      }),
      env
    );
    assert.equal(okSave.status, 200);
    const saveJson: any = await okSave.json();
    assert.equal(saveJson.data.internalNote, 'Goi can than K162');

    const dbRow = sqlite.prepare("SELECT internal_note FROM orders WHERE order_sn = 'SN_A_1'").get() as any;
    assert.equal(dbRow.internal_note, 'Goi can than K162');

    const okClear = await workerApp.fetch(
      new Request('https://omihub.api/api/v1/orders/SN_A_1/note', {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${tokenShopA}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ shopId: 'shop_A', note: '   ' }),
      }),
      env
    );
    assert.equal(okClear.status, 200);
    const clearedRow = sqlite.prepare("SELECT internal_note FROM orders WHERE order_sn = 'SN_A_1'").get() as any;
    assert.equal(clearedRow.internal_note, null);
    sqlite.close();
  });

  it('TC-M5S1-FE-04: order-row-enhancements.js renders deadlines, copy chips, XSS-escaped notes, and evaluates all expanded filters accurately', () => {
    // 2026-12-04T09:00:00+07:00 = 2026-12-04T02:00:00Z
    const nowMs = Date.parse('2026-12-04T02:00:00.000Z');
    const orders = [
      {
        order_sn: 'ORD_1_URGENT',
        shop_id: '166563639',
        channel: 'shopee',
        status: 'READY_TO_SHIP',
        warehouse_status: 'CHO_XAC_NHAN',
        tracking_number: 'SPXVN01',
        created_at: Date.parse('2026-12-04T01:30:00.000Z'), // 08:30 VN (morning 00_12)
        ship_by_date: nowMs + 3 * 3600_000, // 3h left -> due_6h & due_today
        internal_note: '<script>alert(1)</script> Giao sáng',
        items: [{ sku: 'K162_KEO', item_name: 'Keo Gosu', quantity: 1, price: 75000 }],
      },
      {
        order_sn: 'ORD_2_OVERDUE_MULTI',
        shop_id: '166563639',
        channel: 'shopee',
        status: 'READY_TO_SHIP',
        warehouse_status: 'CHO_XAC_NHAN',
        created_at: Date.parse('2026-12-03T13:00:00.000Z'), // 20:00 VN (evening 18_24)
        ship_by_date: nowMs - 2 * 3600_000, // 2h overdue
        items: [
          { sku: 'K239_GIOANG', item_name: 'Gioăng H239', quantity: 2, price: 99000 },
        ],
      },
      {
        order_sn: 'ORD_3_COMPLETED',
        shop_id: '200166591213',
        channel: 'lazada',
        status: 'COMPLETED',
        warehouse_status: 'DA_GIAO_HANG',
        created_at: Date.parse('2026-12-03T08:00:00.000Z'), // 15:00 VN (afternoon 12_18)
        ship_by_date: nowMs - 5 * 3600_000,
        items: [
          { sku: 'A1', item_name: 'Sp A', quantity: 1, price: 50000 },
          { sku: 'B2', item_name: 'Sp B', quantity: 1, price: 60000 },
        ],
      },
    ];

    const { windowObj, docObj } = createBootstrappedEnv(orders);
    const enhJs = fs.readFileSync(path.resolve(import.meta.dirname, '../../apps/fe/js/orders/order-row-enhancements.js'), 'utf8');
    vm.runInNewContext(enhJs, { window: windowObj, document: docObj, navigator: {}, console, Date, Number, String, Array, Map, Set, Math });

    const enh = windowObj.OmiHubOrderRowEnhancements;
    assert.ok(enh, 'OmiHubOrderRowEnhancements must attach to window');

    // Deadline evaluation
    const d1 = enh.evaluateShipByDeadline(orders[0], { mainStatus: 'cho-lay-hang' }, nowMs);
    assert.equal(d1.state, 'due_6h');
    assert.equal(d1.toneClass, 'is-urgent');
    assert.ok(d1.badgeText.includes('3 giờ'));

    const d2 = enh.evaluateShipByDeadline(orders[1], { mainStatus: 'cho-lay-hang' }, nowMs);
    assert.equal(d2.state, 'overdue');
    assert.equal(d2.toneClass, 'is-overdue');
    assert.ok(d2.badgeText.includes('Quá hạn 2 giờ'));

    const d3 = enh.evaluateShipByDeadline(orders[2], { mainStatus: 'hoan-thanh' }, nowMs);
    assert.equal(d3.state, 'non_pending');
    assert.equal(d3.badgeText, '');

    // HTML rendering & XSS escape
    const copyHtml = enh.renderCopyButtonHtml('SPXVN01', 'MVĐ');
    assert.ok(copyHtml.includes('data-shv-copy="SPXVN01"'));
    const noteHtml = enh.renderInternalNoteHtml(orders[0], 'desktop');
    assert.equal(noteHtml.includes('<script>'), false);
    assert.ok(noteHtml.includes('&lt;script&gt;'));
    assert.ok(noteHtml.includes('Sửa ghi chú'));

    // Expanded Filters
    assert.equal(enh.matchesExpandedOrderFilters(orders[0], { itemQtyScope: 'single' }, { mainStatus: 'cho-lay-hang' }, nowMs), true);
    assert.equal(enh.matchesExpandedOrderFilters(orders[1], { itemQtyScope: 'single' }, { mainStatus: 'cho-lay-hang' }, nowMs), false);
    assert.equal(enh.matchesExpandedOrderFilters(orders[1], { itemQtyScope: 'multi' }, { mainStatus: 'cho-lay-hang' }, nowMs), true);
    assert.equal(enh.matchesExpandedOrderFilters(orders[2], { itemQtyScope: 'multi' }, { mainStatus: 'hoan-thanh' }, nowMs), true);

    assert.equal(enh.matchesExpandedOrderFilters(orders[1], { deadlineScope: 'overdue' }, { mainStatus: 'cho-lay-hang' }, nowMs), true);
    assert.equal(enh.matchesExpandedOrderFilters(orders[0], { deadlineScope: 'overdue' }, { mainStatus: 'cho-lay-hang' }, nowMs), false);
    assert.equal(enh.matchesExpandedOrderFilters(orders[0], { deadlineScope: 'due_6h' }, { mainStatus: 'cho-lay-hang' }, nowMs), true);
    assert.equal(enh.matchesExpandedOrderFilters(orders[0], { deadlineScope: 'due_today' }, { mainStatus: 'cho-lay-hang' }, nowMs), true);

    assert.equal(enh.matchesExpandedOrderFilters(orders[0], { skuFilter: 'k162' }, { mainStatus: 'cho-lay-hang' }, nowMs), true);
    assert.equal(enh.matchesExpandedOrderFilters(orders[1], { skuFilter: 'k162' }, { mainStatus: 'cho-lay-hang' }, nowMs), false);

    assert.equal(enh.matchesExpandedOrderFilters(orders[0], { hourSlot: '00_12' }, { mainStatus: 'cho-lay-hang' }, nowMs), true);
    assert.equal(enh.matchesExpandedOrderFilters(orders[2], { hourSlot: '12_18' }, { mainStatus: 'hoan-thanh' }, nowMs), true);
    assert.equal(enh.matchesExpandedOrderFilters(orders[1], { hourSlot: '18_24' }, { mainStatus: 'cho-lay-hang' }, nowMs), true);
    assert.equal(enh.matchesExpandedOrderFilters(orders[0], { hourSlot: '18_24' }, { mainStatus: 'cho-lay-hang' }, nowMs), false);

    assert.equal(
      enh.countActiveExpandedFilters({ channel: 'shopee', itemQtyScope: 'single', skuFilter: 'K162', hourSlot: '00_18', deadlineScope: 'all', carrier: 'all', videoStatus: 'all' }),
      4
    );

    // Contract check: Desktop + Mobile order modules integrate enhancements cleanly
    const fulfillJs = fs.readFileSync(path.resolve(import.meta.dirname, '../../apps/fe/js/orders/order-fulfillment.js'), 'utf8');
    const mobileJs = fs.readFileSync(path.resolve(import.meta.dirname, '../../apps/fe/js/orders/order-period-history.js'), 'utf8');
    assert.ok(fulfillJs.includes('OmiHubOrderRowEnhancements'));
    assert.ok(fulfillJs.includes('adv-filter-item-qty'));
    assert.ok(fulfillJs.includes('adv-filter-deadline'));
    assert.ok(fulfillJs.includes('adv-filter-hour-slot'));
    assert.ok(fulfillJs.includes('adv-filter-sku'));
    assert.ok(mobileJs.includes('shv-ord-mob-qty-sel'));
    assert.ok(mobileJs.includes('shv-ord-mob-deadline-sel'));
    assert.ok(mobileJs.includes('shv-ord-mob-hour-sel'));
    assert.ok(mobileJs.includes('shv-ord-mob-sku-input'));
  });

  it('TC-M5S1-FE-05: saveNoteFromModal sends { body } payload per apiRequest contract, escapes showToast XSS with numeric duration, and registers auto-refresh modal guard', async () => {
    const transientOrder = { order_sn: 'SN_SEARCH_1', shop_id: 'shop_X', internal_note: null };
    const { windowObj, docObj, makeEl, elements } = createBootstrappedEnv([]);
    const modalEl = makeEl('modal-order-internal-note');
    const taEl = makeEl('shv-order-internal-note-input');
    const saveBtn = makeEl('shv-note-modal-save');
    const errEl = makeEl('shv-note-modal-error');
    const snEl = makeEl('shv-note-modal-ordersn');
    elements.set('modal-order-internal-note', modalEl);
    elements.set('shv-order-internal-note-input', taEl);
    elements.set('shv-note-modal-save', saveBtn);
    elements.set('shv-note-modal-error', errEl);
    elements.set('shv-note-modal-ordersn', snEl);

    const apiCalls: Array<{ method: string; path: string; opts: any }> = [];
    const toastCalls: Array<{ msg: string; dur: unknown }> = [];
    let reRenderedLen = -1;

    windowObj.OmiHubOrderFulfillmentCore = { getActiveOrdersPool: () => [transientOrder] };
    windowObj.renderOrdersTable = (pool: any[]) => { reRenderedLen = pool.length; };
    windowObj.showToast = (msg: string, dur: unknown) => { toastCalls.push({ msg, dur }); };
    windowObj.apiRequest = async (method: string, reqPath: string, opts: any) => {
      apiCalls.push({ method, path: reqPath, opts });
      assert.ok(opts && typeof opts.body === 'object' && opts.body !== null, 'apiRequest must receive { body } wrapper');
      return { ok: true, status: 200, json: { success: true, data: { internalNote: opts.body.note } } };
    };

    const enhJs = fs.readFileSync(path.resolve(import.meta.dirname, '../../apps/fe/js/orders/order-row-enhancements.js'), 'utf8');
    vm.runInNewContext(enhJs, {
      window: windowObj,
      document: docObj,
      navigator: {},
      console,
      Date,
      Number,
      String,
      Array,
      Map,
      Set,
      Math,
    });

    const enh = windowObj.OmiHubOrderRowEnhancements;
    modalEl.setAttribute('data-target-ordersn', 'SN_SEARCH_1');
    modalEl.setAttribute('data-target-shopid', 'shop_X');
    taEl.value = 'Ghi chu qua tim kiem';
    await enh.saveNoteFromModal();

    assert.equal(apiCalls.length, 1);
    assert.equal(apiCalls[0].method, 'PATCH');
    assert.equal(apiCalls[0].path, '/api/v1/orders/SN_SEARCH_1/note');
    assert.equal(apiCalls[0].opts.body.shopId, 'shop_X');
    assert.equal(apiCalls[0].opts.body.note, 'Ghi chu qua tim kiem');
    assert.equal(transientOrder.internal_note, 'Ghi chu qua tim kiem');
    assert.equal(reRenderedLen, 1);
    assert.equal(typeof toastCalls[0].dur, 'number');

    enh.copyText('<img src=x onerror=alert(1)>', 'SKU');
    const copyToast = toastCalls[toastCalls.length - 1];
    assert.equal(copyToast.msg.includes('<img'), false);
    assert.ok(copyToast.msg.includes('&lt;img'));
    assert.equal(copyToast.dur, 2000);

    const mobileJs = fs.readFileSync(path.resolve(import.meta.dirname, '../../apps/fe/js/orders/order-period-history.js'), 'utf8');
    assert.ok(mobileJs.includes("'modal-order-internal-note'"), 'Auto-refresh guard must recognize open note modal');
  });
});
