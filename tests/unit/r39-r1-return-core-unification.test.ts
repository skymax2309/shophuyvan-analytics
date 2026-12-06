import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { DatabaseSync } from 'node:sqlite';
import workerApp from '../../services/app/src/index.ts';
import { StaffAuthService } from '../../services/app/src/modules/auth/staff-auth.service.ts';
import { LazadaOmsConnector } from '../../services/app/src/modules/channels/lazada/lazada.connector.ts';
import { OrderReturnsService } from '../../services/app/src/modules/orders/order-returns.service.ts';
import { InventoryLedgerService } from '../../services/app/src/modules/inventory/inventory-ledger.service.ts';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';
import { ConnectorRegistry } from '../../services/app/src/core/connector-registry.ts';
import { TokenManagerService } from '../../services/app/src/modules/auth/token-manager.service.ts';
import { AnalyticsService } from '../../services/app/src/modules/analytics/analytics.service.ts';

function applyMigrations(sqlite: DatabaseSync) {
  const migrationsDir = path.resolve(import.meta.dirname, '../../services/app/migrations');
  for (const f of fs.readdirSync(migrationsDir).filter((x) => x.endsWith('.sql')).sort()) {
    sqlite.exec(fs.readFileSync(path.join(migrationsDir, f), 'utf8'));
  }
}

describe('Lát cắt R1: Core Return Unification (Lazada/Shopee Hydration + Product Core + Finance Core)', () => {
  it('TC-R1-01: Lazada fetchReverseOrders parses full lines, hydrates missing Order Core row, and restocks inventory', async () => {
    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/reverse/getreverseordersforseller')) {
        return new Response(
          JSON.stringify({
            data: {
              items: [
                {
                  reverse_order_id: '706232267685136',
                  trade_order_id: '519862300785136',
                  status: 'INIT',
                  request_type: 'RETURN_REFUND',
                  refund_amount: 33500,
                  tracking_number: 'LEXVN9988776655',
                  shipping_provider_name: 'LEX VN',
                  buyer: { user_name: 'nguyen_van_a' },
                  gmt_create: Date.now() - 3600_000,
                  gmt_modified: Date.now() - 1000_000,
                  reverse_order_lines: [
                    {
                      seller_sku: 'LAZ-EXT-K185',
                      reason_text: 'Đổi ý',
                      paid_price: 33500,
                      quantity: 1,
                      product_id: '9001001',
                      sku_id: '9001002',
                      product: {
                        product_name: 'Thanh chan cua K185',
                        product_main_image: 'https://lzd-img.example.com/k185.jpg',
                      },
                    },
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
                order_id: '519862300785136',
                order_items: [
                  {
                    order_item_id: '88001122',
                    order_id: '519862300785136',
                    product_id: '9001001',
                    sku_id: '9001002',
                    name: 'Thanh chan cua K185',
                    sku: 'LAZ-EXT-K185',
                    item_price: 35000,
                    paid_price: 33500,
                    status: 'returned',
                    tracking_code: 'LEXVN9988776655',
                    shipment_provider: 'LEX VN',
                    product_main_image: 'https://lzd-img.example.com/k185.jpg',
                  },
                ],
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('/order/get')) {
        return new Response(
          JSON.stringify({
            data: {
              order_id: '519862300785136',
              price: '33500',
              customer_first_name: 'Nguyen',
              customer_last_name: 'An',
              statuses: ['returned'],
              payment_method: 'COD',
              created_at: '2026-12-01T10:00:00+07:00',
              updated_at: '2026-12-05T10:00:00+07:00',
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ data: {} }), { status: 200 });
    }) as typeof fetch;

    const connector = new LazadaOmsConnector(mockFetch);
    const fakeAuth: any = {
      shopId: 'laz_shop_1',
      channel: 'lazada',
      credentials: { shopId: 'laz_shop_1', partnerId: 'k1', partnerKey: 's1', environment: 'live' },
      tokens: { accessToken: 'tok1' },
    };

    const revRes = await connector.fetchReverseOrders(fakeAuth, { lookbackWindowMs: 14 * 24 * 3600_000 });
    assert.equal(revRes.ok, true);
    assert.equal(revRes.items.length, 1);
    assert.equal(revRes.items[0].items?.length, 1);
    assert.equal(revRes.items[0].items?.[0].sku, 'LAZ-EXT-K185');
    assert.equal(revRes.items[0].items?.[0].imageUrl, 'https://lzd-img.example.com/k185.jpg');
    assert.equal(revRes.items[0].trackingNumber, 'LEXVN9988776655');

    // Now test full syncLiveReturns -> Order Core hydration -> Confirm receipt restocks master SKU!
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const db = createD1(sqlite);
    const { bucket } = createR2();
    const now = Date.now();
    const masterKey = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

    sqlite.exec(`
      INSERT INTO tenants (id, name, created_at) VALUES ('inhouse_default', 'Shop Huy Van', ${now});
      INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, app_category, environment, created_at, updated_at)
      VALUES ('s_laz', 'lazada', 'laz_shop_1', 'Lazada Shop 1', 'ACTIVE', 'inhouse', 'live', ${now}, ${now});

      INSERT INTO inventory (id, sku, product_name, stock_quantity, reserved_quantity, cost_price, selling_price, updated_at)
      VALUES ('inv_k185', 'MASTER-K185', 'Thanh chan cua kho K185', 10, 0, 12000, 39000, ${now});
      INSERT INTO inventory_products (id, sku, variant_name, status, unit_price, cost_price, updated_at)
      VALUES ('ip_k185', 'MASTER-K185', 'Xám 3.6cm', 'ACTIVE', 39000, 12000, ${now});
      INSERT INTO sku_channel_mappings (id, tenant_id, master_sku, shop_id, channel, external_item_id, external_sku, auto_sync_stock, ratio, updated_at)
      VALUES ('map_laz_1', 'inhouse_default', 'MASTER-K185', 'laz_shop_1', 'lazada', '9001001', 'LAZ-EXT-K185', 1, 1, ${now});
    `);

    const reg = new ConnectorRegistry();
    reg.register(connector);
    const retService = new OrderReturnsService();

    // Also pre-seed token_manager shop app secret env fallback via shop_app_authorizations/env or stub tokenManager method safely on local instance
    const origEnsure = TokenManagerService.prototype.ensureValidShopAuth;
    TokenManagerService.prototype.ensureValidShopAuth = async () => fakeAuth;
    try {
      const syncOut = await retService.syncLiveReturns(db, {
        registry: reg,
        masterEncryptionKey: masterKey,
        shopId: 'laz_shop_1',
      });
      assert.equal(syncOut.polledShops, 1);
      assert.equal(syncOut.upsertedLive, 1);
      assert.equal(syncOut.hydratedOrders, 1);

      // Verify `orders` + `order_items` populated into Order Core!
      const ordRow = sqlite.prepare('SELECT id, tracking_number, buyer_name, total_amount FROM orders WHERE shop_id = ? AND order_sn = ?').get('laz_shop_1', '519862300785136') as any;
      assert.ok(ordRow);
      assert.equal(ordRow.tracking_number, 'LEXVN9988776655');
      assert.equal(ordRow.total_amount, 33500);
      const itemRow = sqlite.prepare('SELECT sku, price, image_url FROM order_items WHERE order_id = ?').get(ordRow.id) as any;
      assert.equal(itemRow.sku, 'LAZ-EXT-K185');
      assert.equal(itemRow.price, 33500);
      assert.equal(itemRow.image_url, 'https://lzd-img.example.com/k185.jpg');

      // List returns checks Product Core + Finance Core enrichment
      const listed = await retService.listReturns(db, { shopId: 'laz_shop_1', bucket });
      assert.equal(listed.items.length, 1);
      assert.equal(listed.channelCounts.lazada, 1);
      assert.equal(listed.items[0].items[0].master_sku, 'MASTER-K185');
      assert.equal(listed.items[0].items[0].warehouse_product_name, 'Thanh chan cua kho K185');
      assert.equal(listed.items[0].items[0].variant_name, 'Xám 3.6cm');
      assert.equal(listed.items[0].items[0].available_stock, 10);
      assert.equal(listed.items[0].items[0].warehouse_linked, true);
      assert.ok(listed.items[0].finance_summary);

      // Now confirm return receipt -> restocks `MASTER-K185` (+1 = 11) via `sku_channel_mappings` + hydrated `order_items`!
      const ledger = new InventoryLedgerService();
      const conf = await retService.confirmReturnReceipt(db, ledger, {
        returnId: listed.items[0].id,
        condition: 'SELLABLE',
        operatorId: 'op_1',
        shopId: 'laz_shop_1',
      });
      assert.equal(conf.ok, true);
      assert.ok(conf.restockedSkus.includes('LAZ-EXT-K185') || conf.restockedSkus.includes('MASTER-K185'));
      const invAfter = sqlite.prepare('SELECT stock_quantity FROM inventory WHERE sku = ?').get('MASTER-K185') as any;
      assert.equal(invAfter.stock_quantity, 11);
    } finally {
      TokenManagerService.prototype.ensureValidShopAuth = origEnsure;
    }
  });

  it('TC-R1-02: GET /api/v1/returns enriches Product Core + Finance Core + Vietnamese reasons without cross-shop leakage', async () => {
    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const db = createD1(sqlite);
    const { bucket } = createR2();
    const now = Date.now();

    sqlite.exec(`
      INSERT INTO tenants (id, name, created_at) VALUES ('inhouse_default', 'Shop Huy Van', ${now});
      INSERT INTO users (id, tenant_id, email, password_hash, full_name, role, allowed_shop_ids_json, status, created_at, updated_at)
      VALUES ('st_adm', 'inhouse_default', 'adm@shophuyvan.vn', 'hash', 'Admin', 'ADMIN', '["*"]', 'ACTIVE', ${now}, ${now});

      INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, app_category, environment, created_at, updated_at)
      VALUES
        ('s_sh', 'shopee', 'shop_sh', 'chihuy2309', 'ACTIVE', 'inhouse', 'live', ${now}, ${now}),
        ('s_lz', 'lazada', 'shop_lz', 'Lazada Mall', 'ACTIVE', 'inhouse', 'live', ${now}, ${now});

      INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, buyer_name, tracking_number, shipping_carrier, payment_method, currency, created_at, updated_at)
      VALUES
        ('ord_sh_1', 'shop_sh', '2611258C5EXATF', 'shopee', 'TO_RETURN', 'KHIEU_NAI', 28460, 'kieuoanh2191', 'SPXVN06779303303B', 'SPX Express', 'ShopeePay', 'VND', ${now}, ${now});

      INSERT INTO order_items (id, order_id, order_sn, sku, item_name, quantity, price, image_url, created_at)
      VALUES
        ('it_sh_1', 'ord_sh_1', '2611258C5EXATF', 'BO20TRONGDUCH110', 'Bo 20 Nep Day Dien', 1, 29000, 'https://cf.shopee.vn/item.jpg', ${now});

      INSERT INTO inventory (id, sku, product_name, stock_quantity, reserved_quantity, cost_price, selling_price, updated_at)
      VALUES ('inv_110', 'BO20TRONGDUCH110', 'Nep Day Dien Kho H145', 42, 2, 10000, 29000, ${now});
      INSERT INTO inventory_products (id, sku, variant_name, status, unit_price, cost_price, updated_at)
      VALUES ('ip_110', 'BO20TRONGDUCH110', 'Trong suốt 20 cái', 'ACTIVE', 29000, 10000, ${now});

      INSERT INTO return_orders (id, order_sn, shop_id, channel, return_type, return_status, reason, refund_amount, restocked, created_at, updated_at)
      VALUES
        ('ret:shopee:shop_sh:2612020TP0Y86HS', '2611258C5EXATF', 'shop_sh', 'shopee', 'RETURN_REFUND', 'PENDING', 'DIFFERENT_DESCRIPTION', 28460, 0, ${now}, ${now});
    `);

    const analyticsSvc = new AnalyticsService();
    await analyticsSvc.recordSourceSettlementEvent(db, {
      channel: 'shopee',
      shopId: 'shop_sh',
      orderSn: '2611258C5EXATF',
      sourceEventId: 'sh_evt_2611258C5EXATF_1',
      sourceDigest: 'a'.repeat(64),
      sourceRef: 'shopee_payout:stmt_2611258C5EXATF',
      eventKind: 'INITIAL_SETTLEMENT',
      amountVnd: 21000,
      occurredAt: now,
      expectedRevision: 0,
      scopeShopIds: ['shop_sh'],
      details: {
        fixedFee: -3000,
        serviceFee: -3000,
        paymentFee: -1460,
        totalFees: -7460,
      },
    });

    const env: any = {
      ENVIRONMENT: 'test',
      DB: db,
      BUCKET: bucket,
      REPORTS_BUCKET: bucket,
      OMIHUB_MASTER_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      OMIHUB_JWT_SECRET: 'r39-r1-returns-jwt-secret-32chars!',
    };
    const authSvc = new StaffAuthService(env.OMIHUB_JWT_SECRET);
    const token = await authSvc.issueJwt(
      { id: 'st_adm', tenantId: 'inhouse_default', email: 'adm@shophuyvan.vn', fullName: 'Admin', role: 'ADMIN', allowedShopIds: ['*'], status: 'ACTIVE', createdAt: now },
      { tv: 1, sv: 1 }
    );

    const res = await workerApp.fetch(
      new Request('http://localhost/api/v1/returns?limit=20', {
        headers: { authorization: `Bearer ${token}` },
      }),
      env
    );
    assert.equal(res.status, 200);
    const body = (await res.json()) as any;
    assert.equal(body.success, true);
    assert.equal(body.data.channelCounts.shopee, 1);
    const row = body.data.items[0];
    assert.equal(row.reason_vi, 'Sản phẩm khác với mô tả');
    assert.equal(row.items[0].image_url, 'https://cf.shopee.vn/item.jpg');
    assert.equal(row.items[0].price, 29000);
    assert.equal(row.items[0].master_sku, 'BO20TRONGDUCH110');
    assert.equal(row.items[0].warehouse_product_name, 'Nep Day Dien Kho H145');
    assert.equal(row.items[0].variant_name, 'Trong suốt 20 cái');
    assert.equal(row.items[0].available_stock, 40);
    assert.equal(row.finance_summary.settlement_status, 'VERIFIED_SETTLED');
    assert.equal(row.finance_summary.net_income_vnd, 21000);
    assert.equal(row.finance_summary.pure_platform_fees_vnd, -7460);
  });

  it('TC-R1-03: order-returns-manager.js renders Product/Finance Core cards on Desktop & 0 <table> on Mobile', async () => {
    const jsCode = fs.readFileSync(
      path.resolve(import.meta.dirname, '../../apps/fe/js/orders/order-returns-manager.js'),
      'utf8'
    );
    function makeEl(id = '') {
      const classes = new Set<string>();
      const el: any = {
        id,
        style: {},
        dataset: {},
        _html: '',
        get innerHTML() {
          return this._html;
        },
        set innerHTML(val: string) {
          this._html = String(val || '');
          this.children = [];
          const seen = new Set<string>();
          for (const m of this._html.matchAll(/\bid="([^"]+)"/g)) {
            const cid = m[1];
            if (!seen.has(cid)) {
              seen.add(cid);
              this.appendChild(makeEl(cid));
            }
          }
        },
        textContent: '',
        value: 'all',
        children: [] as any[],
        classList: {
          add: (c: string) => classes.add(c),
          remove: (c: string) => classes.delete(c),
          toggle: (c: string, f?: boolean) => (f ? classes.add(c) : classes.delete(c)),
          contains: (c: string) => classes.has(c),
        },
        appendChild: (c: any) => {
          el.children.push(c);
          c.parentNode = el;
          return c;
        },
        removeChild: (c: any) => {
          el.children = el.children.filter((x: any) => x !== c);
          if (c) c.parentNode = null;
          return c;
        },
        addEventListener: () => {},
        querySelector: (sel: string): any => {
          if (sel.startsWith('#')) {
            const target = sel.slice(1);
            for (const c of el.children) {
              if (c.id === target) return c;
              const deep = c.querySelector ? c.querySelector(sel) : null;
              if (deep) return deep;
            }
            return null;
          }
          return null;
        },
        querySelectorAll: () => [],
        getAttribute: () => '',
        hasAttribute: () => false,
      };
      return el;
    }

    const deskHost = makeEl('orders-desktop-workbench-host');
    const mobBody = makeEl('shv-mob-subroute-body');
    const mobHost = makeEl('orders-mobile-webapp-host');
    let activeSurface: 'desktop' | 'mobile' = 'desktop';

    const doc: any = {
      getElementById: (id: string) => {
        if (id === 'orders-desktop-workbench-host') return deskHost;
        if (id === 'shv-mob-subroute-body') return mobBody;
        if (id === 'orders-mobile-webapp-host') return mobHost;
        return deskHost.querySelector('#' + id) || mobBody.querySelector('#' + id) || null;
      },
      createElement: () => makeEl(),
      querySelector: () => null,
      querySelectorAll: () => [],
      body: { appendChild: () => {} },
    };

    const samplePayload = {
      items: [
        {
          id: 'ret:lazada:s1:7062',
          return_sn: '7062',
          order_sn: '519862300785136',
          shop_id: 's1',
          shop_name: 'Lazada Mall',
          channel: 'lazada',
          return_type: 'RETURN_REFUND',
          return_status: 'PENDING',
          ui_status: 'PENDING',
          tracking_number: 'LEX9988',
          shipping_carrier: 'LEX VN',
          buyer_name: 'Anh A',
          total_amount: 33500,
          refund_amount: 33500,
          reason: 'CHANGE_MIND',
          reason_vi: 'Khách đổi ý không muốn mua nữa',
          finance_summary: {
            buyer_paid_vnd: 33500,
            payment_method_label: 'COD',
            settlement_status: 'ESTIMATED',
            net_income_vnd: 28000,
            pure_platform_fees_vnd: -5500,
          },
          restocked: 0,
          items: [
            {
              sku: 'LAZ-K185',
              item_name: 'Thanh chan cua K185',
              quantity: 1,
              price: 33500,
              image_url: 'https://img.example.com/k185.jpg',
              variant_name: 'Xám 1m',
              master_sku: 'MASTER-K185',
              warehouse_product_name: 'Thanh chan cua kho K185',
              available_stock: 10,
              warehouse_linked: true,
            },
            {
              sku: 'BAD-XSS',
              item_name: 'Bad img item',
              quantity: 1,
              price: 10000,
              image_url: 'javascript:alert(1)',
              warehouse_linked: false,
            },
          ],
          created_at: Date.now(),
          updated_at: Date.now(),
        },
      ],
      counts: { all: 1, failedDelivery: 0, returnRefund: 1, lost: 0, pending: 1, shipperReturned: 0, restocked: 0 },
      channelCounts: { all: 1, shopee: 0, lazada: 1, tiktok: 0 },
    };

    const ctx: any = {
      window: null as any,
      document: doc,
      URL,
      OmiHubOrderRouter: { getActiveSurface: () => activeSurface },
      apiRequest: async () => ({ ok: true, status: 200, json: { success: true, data: samplePayload } }),
      showToast: () => {},
      Set,
      Map,
      Date,
      Number,
      String,
      Array,
      Math,
      JSON,
      encodeURIComponent,
      setTimeout,
      clearTimeout,
    };
    ctx.window = ctx;
    vm.runInNewContext(jsCode, ctx);

    ctx.window.OmiHubReturnsManager.openReturnsWorkspace('all', { surface: 'desktop' });
    await new Promise((r) => setTimeout(r, 20));
    const deskRoot = deskHost.children[0];
    const deskHtml = (deskRoot?.querySelector('#shv-ret-tabs-wrap')?.innerHTML || '') + '\n' + (deskRoot?.querySelector('#shv-ret-results-wrap')?.innerHTML || deskRoot?.innerHTML || '');
    assert.ok(deskHtml.includes('<table'), 'Desktop must use <table>');
    assert.ok(deskHtml.includes('https://img.example.com/k185.jpg'), 'Desktop renders product thumbnail');
    assert.ok(deskHtml.includes('MASTER-K185'), 'Desktop renders master_sku from Product Core');
    assert.ok(deskHtml.includes('Tạm tính'), 'Desktop renders Finance Core badge');
    assert.ok(deskHtml.includes('Khách đổi ý không muốn mua nữa'), 'Desktop renders Vietnamese reason');
    assert.ok(deskHtml.includes('Lazada <span>(1)</span>'), 'Desktop renders channel pill counts');

    activeSurface = 'mobile';
    ctx.window.OmiHubReturnsManager.openReturnsWorkspace('all', { surface: 'mobile' });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(deskHost.children.length, 0, 'Old desktop root must be detached on surface switch');
    const mobRoot = mobBody.children[0];
    const mobHtml = (mobRoot?.querySelector('#shv-ret-tabs-wrap')?.innerHTML || '') + '\n' + (mobRoot?.querySelector('#shv-ret-results-wrap')?.innerHTML || mobRoot?.innerHTML || '');
    assert.equal(mobHtml.includes('<table'), false, 'Mobile WebApp MUST have 0 <table>');
    assert.equal(mobHtml.includes('javascript:'), false, 'Untrusted image_url must be sanitized');
    assert.ok(mobHtml.includes('https://img.example.com/k185.jpg'), 'Mobile renders product thumbnail');
    assert.ok(mobHtml.includes('MASTER-K185'), 'Mobile renders master_sku');
    assert.ok(mobHtml.includes('Tạm tính'), 'Mobile renders Finance Core badge');
  });

  it('TC-R1-04: Shopee hydration, ratio>1 restock without double-multiply, cross-shop order_sn safety, and deduped backfill', async () => {
    const { ShopeeConnector } = await import('../../services/app/src/modules/channels/shopee/shopee.connector.ts');
    const { hydrateReturnOrderIntoOrderCore } = await import('../../services/app/src/modules/orders/order-returns-core-enricher.ts');

    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/v2/returns/get_return_list')) {
        return new Response(
          JSON.stringify({
            error: '',
            response: {
              more: false,
              return: [
                {
                  return_sn: '261206SHRET01',
                  order_sn: '261206SHORD01',
                  status: 'REQUESTED',
                  refund_amount: 50000,
                  reason: 'WRONG_ITEM',
                  tracking_number: 'SPXVN0011223344',
                  user: { username: 'buyer_sh' },
                  create_time: Math.floor(Date.now() / 1000) - 3600,
                  update_time: Math.floor(Date.now() / 1000) - 600,
                  item: [
                    {
                      item_id: 777111,
                      model_id: 888222,
                      item_sku: 'SH-PACK2',
                      name: 'Combo 2 cai kep',
                      amount: 1,
                      item_price: 50000,
                      images: ['https://cf.shopee.vn/pack2.jpg'],
                    },
                  ],
                },
              ],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('/api/v2/order/get_order_detail')) {
        return new Response(
          JSON.stringify({
            error: '',
            response: {
              order_list: [
                {
                  order_sn: '261206SHORD01',
                  order_status: 'TO_RETURN',
                  total_amount: 50000,
                  buyer_username: 'buyer_sh',
                  shipping_carrier: 'SPX Express',
                  payment_method: 'COD',
                  create_time: Math.floor(Date.now() / 1000) - 7200,
                  update_time: Math.floor(Date.now() / 1000) - 600,
                  item_list: [
                    {
                      item_id: 777111,
                      model_id: 888222,
                      model_sku: 'SH-PACK2',
                      item_name: 'Combo 2 cai kep',
                      model_quantity_purchased: 1,
                      model_discounted_price: 50000,
                      image_info: { image_url: 'https://cf.shopee.vn/pack2.jpg' },
                    },
                  ],
                },
              ],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ error: '', response: {} }), { status: 200 });
    }) as typeof fetch;

    const connector = new ShopeeConnector(mockFetch);
    const fakeAuth: any = {
      shopId: 'sh_shop_1',
      channel: 'shopee',
      credentials: { shopId: 'sh_shop_1', partnerId: '1001', partnerKey: 'sec1', environment: 'live' },
      tokens: { accessToken: 'tok_sh' },
    };

    const sqlite = new DatabaseSync(':memory:');
    applyMigrations(sqlite);
    const db = createD1(sqlite);
    const now = Date.now();

    sqlite.exec(`
      INSERT INTO tenants (id, name, created_at) VALUES ('inhouse_default', 'Shop Huy Van', ${now});
      INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, app_category, environment, created_at, updated_at)
      VALUES
        ('s_sh1', 'shopee', 'sh_shop_1', 'Shopee One', 'ACTIVE', 'inhouse', 'live', ${now}, ${now}),
        ('s_sh2', 'shopee', 'sh_shop_other', 'Shopee Other', 'ACTIVE', 'inhouse', 'live', ${now}, ${now});

      INSERT INTO inventory (id, sku, product_name, stock_quantity, reserved_quantity, cost_price, selling_price, updated_at)
      VALUES ('inv_single', 'SINGLE-KEP', 'Kep don', 10, 0, 10000, 25000, ${now});
      INSERT INTO sku_channel_mappings (id, tenant_id, master_sku, shop_id, channel, external_item_id, external_sku, auto_sync_stock, ratio, updated_at)
      VALUES ('map_sh_ratio2', 'inhouse_default', 'SINGLE-KEP', 'sh_shop_1', 'shopee', '777111', 'SH-PACK2', 1, 2, ${now});
    `);

    const reg = new ConnectorRegistry();
    reg.register(connector);
    const retService = new OrderReturnsService();
    const origEnsure = TokenManagerService.prototype.ensureValidShopAuth;
    TokenManagerService.prototype.ensureValidShopAuth = async () => fakeAuth;
    try {
      const syncOut = await retService.syncLiveReturns(db, {
        registry: reg,
        masterEncryptionKey: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
        shopId: 'sh_shop_1',
      });
      assert.equal(syncOut.upsertedLive, 1);
      assert.equal(syncOut.hydratedOrders, 1);

      // Re-running backfill must NOT create duplicate ret-ord:... row
      const bf = await retService.syncReturnsFromExistingData(db, { shopId: 'sh_shop_1', nowMs: now });
      assert.equal(bf.upsertedFromOrders, 0);
      const countRows = sqlite.prepare('SELECT COUNT(*) AS cnt FROM return_orders WHERE shop_id = ?').get('sh_shop_1') as any;
      assert.equal(countRows.cnt, 1);

      // Confirm receipt restocks SINGLE-KEP by ratio=2 ONCE (10 -> 12, NOT +4)
      const retRow = sqlite.prepare('SELECT id FROM return_orders WHERE shop_id = ?').get('sh_shop_1') as any;
      const conf = await retService.confirmReturnReceipt(db, new InventoryLedgerService(), {
        returnId: retRow.id,
        condition: 'SELLABLE',
        operatorId: 'op_1',
        shopId: 'sh_shop_1',
      });
      assert.equal(conf.ok, true);
      const invAfter = sqlite.prepare('SELECT stock_quantity FROM inventory WHERE sku = ?').get('SINGLE-KEP') as any;
      assert.equal(invAfter.stock_quantity, 12);

      // Cross-shop order_sn collision must fail safely without FOREIGN KEY error
      const crossOut = await hydrateReturnOrderIntoOrderCore(db, {
        channel: 'shopee',
        shopId: 'sh_shop_other',
        orderSn: '261206SHORD01',
        status: 'TO_RETURN',
        items: [{ sku: 'X', itemName: 'X', quantity: 1, price: 1000 }],
      });
      assert.equal(crossOut.orderId, '');
      assert.equal(crossOut.hydratedItems, 0);
    } finally {
      TokenManagerService.prototype.ensureValidShopAuth = origEnsure;
    }
  });
});
