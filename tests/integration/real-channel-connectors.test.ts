import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ShopeeConnector } from '../../services/app/src/modules/channels/shopee/shopee.connector.ts';
import { LazadaOmsConnector } from '../../services/app/src/modules/channels/lazada/lazada.connector.ts';
import { signLazadaApi, hmacSha256UpperHex } from '../../services/app/src/modules/channels/lazada/lazada.signer.ts';
import { TokenManagerService } from '../../services/app/src/modules/auth/token-manager.service.ts';
import { ShopCredentialsService } from '../../services/app/src/modules/auth/shop-credentials.service.ts';
import { ConnectorRegistry } from '../../services/app/src/core/connector-registry.ts';
import type { ChannelAuthContext, ShopAppCredentials } from '../../packages/contracts/channel-connector.contract.ts';

describe('Step 2 Integration: Real HTTP Channel Connectors & Single-Flight Token Rotation', () => {
  it('should execute real signed Shopee OAuth, Order Sync, Stock Push & Ads 2034206 requests', async () => {
    const capturedCalls: Array<{ url: string; method: string; body?: string }> = [];

    const mockShopeeFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? init.body : undefined;
      capturedCalls.push({ url, method, body });

      if (url.includes('/api/v2/auth/token/get')) {
        return new Response(
          JSON.stringify({
            error: '',
            message: '',
            response: {
              access_token: 'shp_live_access_new',
              refresh_token: 'shp_live_refresh_new',
              expire_in: 14400,
              refresh_expires_in: 2592000,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.includes('/api/v2/order/get_order_list')) {
        return new Response(
          JSON.stringify({
            error: '',
            message: '',
            response: {
              more: false,
              next_cursor: '',
              order_list: [{ order_sn: '261119SHP999' }],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.includes('/api/v2/order/get_order_detail')) {
        return new Response(
          JSON.stringify({
            error: '',
            message: '',
            response: {
              order_list: [
                {
                  order_sn: '261119SHP999',
                  order_status: 'READY_TO_SHIP',
                  currency: 'VND',
                  total_amount: 420000,
                  buyer_username: 'khach_vip_hcm',
                  shipping_carrier: 'Shopee Xpress',
                  create_time: 1732000000,
                  update_time: 1732000300,
                  cod: true,
                  payment_method: 'Cash on Delivery',
                  package_list: [{ package_number: 'OFG261119999' }],
                  item_list: [
                    {
                      item_id: 88990011,
                      item_sku: 'K259',
                      model_sku: 'K259-DEN',
                      item_name: 'Phích cắm gập 90 độ',
                      model_quantity_purchased: 2,
                      model_discounted_price: 210000,
                    },
                  ],
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.includes('/api/v2/logistics/get_tracking_number')) {
        return new Response(
          JSON.stringify({
            error: '',
            message: '',
            response: {
              tracking_number: 'SPXVN261119999',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.includes('/api/v2/product/update_stock')) {
        return new Response(
          JSON.stringify({ error: '', message: '', response: { failure_list: [] } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.includes('/api/v2/ads/get_total_balance')) {
        return new Response(
          JSON.stringify({
            error: '',
            message: '',
            response: {
              total_balance: 3500000,
              currency: 'VND',
              cash_balance: 3000000,
              bonus_balance: 500000,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.includes('/api/v2/ads/get_all_cpc_ads_daily_performance')) {
        return new Response(
          JSON.stringify({
            error: '',
            message: '',
            response: {
              data_list: [
                {
                  date: '2026-11-19',
                  expense: 200000,
                  impression: 10000,
                  clicks: 250,
                  broad_order: 15,
                  broad_gmv: 2400000,
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return new Response(JSON.stringify({ error: 'NOT_MOCKED', message: url }), { status: 404 });
    };

    const connector = new ShopeeConnector(mockShopeeFetch);
    const creds: ShopAppCredentials = {
      channelId: 'shopee',
      shopId: '99887766',
      environment: 'live',
      partnerId: '2032909',
      partnerKey: 'oms_secret_key_2032909',
      redirectUrl: 'https://omihub.pages.dev/api/v1/auth/callback/shopee',
      adsPartnerId: '2034206',
      adsPartnerKey: 'ads_secret_key_2034206',
    };

    // 1. OAuth Authorization URL
    const authUrl = await connector.buildAuthorizationUrl(creds, 'csrf_state_123');
    assert.ok(authUrl.startsWith('https://partner.shopeemobile.com/api/v2/shop/auth_partner?') || authUrl.startsWith('https://open.shopee.com/auth?'));
    assert.ok(authUrl.includes('partner_id=2032909'));
    assert.ok(authUrl.includes('state=csrf_state_123'));

    // 2. OAuth Code Exchange
    const tokens = await connector.exchangeCodeForToken(creds, 'auth_code_xyz');
    assert.equal(tokens.accessToken, 'shp_live_access_new');
    assert.equal(tokens.refreshToken, 'shp_live_refresh_new');

    const authCtx: ChannelAuthContext = {
      tenantId: 'inhouse_default',
      shopId: '99887766',
      channelId: 'shopee',
      credentials: creds,
      tokens,
    };

    // 3. Fetch Orders (List + Detail hydration)
    const orderPage = await connector.fetchOrders(authCtx, { pageSize: 20 });
    assert.equal(orderPage.orders.length, 1);
    assert.equal(orderPage.orders[0].externalOrderId, '261119SHP999');
    assert.equal(orderPage.orders[0].trackingNumber, 'SPXVN261119999');
    assert.equal(orderPage.orders[0].packageNumber, 'OFG261119999');
    assert.equal(orderPage.orders[0].paymentMethod, 'COD');
    assert.equal(orderPage.orders[0].items[0].externalSku, 'K259-DEN');
    assert.equal(orderPage.orders[0].items[0].quantity, 2);

    // 4. Push Inventory (1 valid numeric item ID, 1 invalid non-numeric item ID)
    const stockRes = await connector.pushInventory(authCtx, [
      { externalSku: 'K259-DEN', externalItemId: '88990011', availableQty: 45 },
      { externalSku: 'BAD-SKU', externalItemId: 'not-a-number', availableQty: 10 },
    ]);
    assert.equal(stockRes.successCount, 1);
    assert.equal(stockRes.failedCount, 1);

    // 5. Shopee Ads Service (must sign with adsPartnerId 2034206, NOT OMS 2032909)
    const balance = await connector.getAdsTotalBalance(authCtx);
    assert.equal(balance.totalBalance, 3500000);
    const adsBalanceCall = capturedCalls.find((c) => c.url.includes('/api/v2/ads/get_total_balance'));
    assert.ok(adsBalanceCall);
    assert.ok(adsBalanceCall.url.includes('partner_id=2034206'));

    const dailyAds = await connector.getDailyAdsPerformance(authCtx, '2026-11-19', '2026-11-19');
    assert.equal(dailyAds.length, 1);
    assert.equal(dailyAds[0].roas, 12); // 2,400,000 / 200,000 = 12.0
    assert.equal(dailyAds[0].cpc, 800); // 200,000 / 250 = 800
  });

  it('should execute real signed Lazada OMS 135731, Webhook Query Verification & IM Chat 138495 requests', async () => {
    const capturedCalls: Array<{ url: string; method: string; body?: string }> = [];

    const mockLazadaFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? init.body : undefined;
      capturedCalls.push({ url, method, body });

      if (url.includes('/auth/token/create')) {
        return new Response(
          JSON.stringify({
            code: '0',
            access_token: 'lzd_access_token_live',
            refresh_token: 'lzd_refresh_token_live',
            expires_in: 2592000,
            refresh_expires_in: 15552000,
            country_user_info: [{ country: 'vn', seller_id: 'VN10023456' }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.includes('/orders/get')) {
        return new Response(
          JSON.stringify({
            code: '0',
            data: {
              countTotal: 1,
              orders: [
                {
                  order_id: 5566778899,
                  statuses: ['ready_to_ship'],
                  price: '315000.00',
                  customer_first_name: 'Le',
                  customer_last_name: 'Minh',
                  created_at: '2026-11-19 10:00:00 +0700',
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.includes('/orders/items/get')) {
        return new Response(
          JSON.stringify({
            code: '0',
            data: [
              {
                order_id: 5566778899,
                order_items: [
                  {
                    order_item_id: 112233,
                    sku: 'H168',
                    name: 'Gioăng cao su bồn cầu',
                    paid_price: 315000,
                    tracking_code: 'LEXVN55667788',
                    shipment_provider: 'Lazada Express (LEX)',
                  },
                ],
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.includes('/order/fulfill/pack')) {
        return new Response(
          JSON.stringify({
            code: '0',
            result: {
              data: {
                pack_order_list: [
                  {
                    order_item_list: [
                      { package_id: 'PKG_LZD_01', tracking_number: 'LEXVN55667788' },
                    ],
                  },
                ],
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.includes('/order/package/rts')) {
        return new Response(JSON.stringify({ code: '0', result: { success: true } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url.includes('/product/price_quantity/update')) {
        return new Response(JSON.stringify({ code: '0', data: {} }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url.includes('/im/session/list')) {
        return new Response(
          JSON.stringify({
            code: '0',
            data: {
              session_list: [
                {
                  session_id: 'sess_lz_900',
                  buyer_id: 'buyer_555',
                  buyer_name: 'Phạm Hoàng Nam',
                  unread_count: 2,
                  summary: 'Cho mình hỏi shop ở quận mấy?',
                  last_message_time: 1732000500000,
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.includes('/im/message/send')) {
        return new Response(
          JSON.stringify({
            code: '0',
            data: { message_id: 'msg_lz_out_777', current_time: 1732000600000 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.includes('/im/message/recall') || url.includes('/im/session/read')) {
        return new Response(JSON.stringify({ code: '0', data: { success: true } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      return new Response(JSON.stringify({ code: '999', message: url }), { status: 404 });
    };

    const connector = new LazadaOmsConnector(mockLazadaFetch);
    const creds: ShopAppCredentials = {
      channelId: 'lazada',
      shopId: 'lazada_huyvan',
      environment: 'live',
      partnerId: '135731',
      partnerKey: 'lazada_oms_secret_135731',
      chatAppKey: '138495',
      chatAppSecret: 'lazada_chat_secret_138495',
    };

    // 1. Token exchange
    const tokens = await connector.exchangeCodeForToken(creds, 'lzd_oauth_code_01');
    assert.equal(tokens.accessToken, 'lzd_access_token_live');
    assert.equal(tokens.sellerId, 'VN10023456');

    // 2. Webhook signature verification with official Push Mechanism HMAC-SHA256(chatAppSecret, chatAppKey + rawBody)
    const queryParams = {
      app_key: '138495',
      timestamp: '1732000000000',
      sign_method: 'sha256',
      session_id: 'sess_lz_900',
    };
    const rawBody = '{"event":"message"}';
    const validSign = await hmacSha256UpperHex('lazada_chat_secret_138495', `138495${rawBody}`);
    const verified = await connector.verifyWebhookSignature(
      creds,
      rawBody,
      { 'x-webhook-path': '/channels/lazada/chat/callback', authorization: validSign },
      queryParams
    );
    assert.equal(verified, true);
    // Cross-app check: OMS app credentials MUST NOT verify IM Chat callback
    const wrongOmsSignOnChat = await hmacSha256UpperHex('lazada_oms_secret_135731', `135731${rawBody}`);
    assert.equal(
      await connector.verifyWebhookSignature(
        creds,
        rawBody,
        { 'x-webhook-path': '/channels/lazada/chat/callback', authorization: wrongOmsSignOnChat },
        queryParams
      ),
      false
    );

    const authCtx: ChannelAuthContext = {
      tenantId: 'inhouse_default',
      shopId: 'lazada_huyvan',
      channelId: 'lazada',
      credentials: creds,
      tokens,
    };

    // 3. Fetch orders & items
    const orders = await connector.fetchOrders(authCtx, { pageSize: 20 });
    assert.equal(orders.orders.length, 1);
    assert.equal(orders.orders[0].externalOrderId, '5566778899');
    assert.equal(orders.orders[0].trackingNumber, 'LEXVN55667788');
    assert.equal(orders.orders[0].items[0].externalSku, 'H168');

    // 4. Arrange shipment (Pack + RTS)
    const shipRes = await connector.arrangeShipment(authCtx, { orderSn: '5566778899' });
    assert.equal(shipRes.success, true);
    assert.equal(shipRes.trackingNumber, 'LEXVN55667788');

    // 5. Lazada IM Chat (must use chatAppKey 138495, NOT OMS 135731)
    const sessions = await connector.listChatSessions(authCtx);
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].buyerName, 'Phạm Hoàng Nam');
    const chatListCall = capturedCalls.find((c) => c.url.includes('/im/session/list'));
    assert.ok(chatListCall);
    assert.ok(chatListCall.url.includes('app_key=138495'));

    const sent = await connector.sendChatMessage(authCtx, {
      sessionId: 'sess_lz_900',
      buyerId: 'buyer_555',
      contentType: 'TEXT',
      content: 'Dạ shop ở Quận Tân Phú TP.HCM ạ!',
    });
    assert.equal(sent.success, true);
    assert.equal(sent.messageId, 'msg_lz_out_777');

    assert.equal(await connector.markSessionRead(authCtx, 'sess_lz_900'), true);
    assert.equal(await connector.recallChatMessage(authCtx, 'sess_lz_900', 'msg_lz_out_777'), true);
  });

  it('should coalesce concurrent token refresh calls into a single HTTP request (Single-Flight)', async () => {
    const masterKey = 'omihub-master-secret-key-32-chars-long!';
    const credService = new ShopCredentialsService(masterKey);
    const tokenManager = new TokenManagerService(masterKey);
    const registry = new ConnectorRegistry();

    let httpRefreshCalls = 0;

    const mockShopeeRefreshFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/api/v2/auth/access_token/get')) {
        httpRefreshCalls++;
        // Simulate slight network latency so concurrent requests overlap
        await new Promise((resolve) => setTimeout(resolve, 25));
        return new Response(
          JSON.stringify({
            error: '',
            message: '',
            response: {
              access_token: 'rotated_access_token_v2',
              refresh_token: 'rotated_refresh_token_v2',
              expire_in: 14400,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ error: 'UNEXPECTED' }), { status: 400 });
    };

    registry.register(new ShopeeConnector(mockShopeeRefreshFetch));

    // In-memory mock D1 shop store
    const shopsTable = new Map<string, any>();
    let d1TokenUpdates = 0;

    const createStmt = (sql: string, args: any[] = []) => ({
      bind(...boundArgs: any[]) {
        return createStmt(sql, boundArgs);
      },
      async run() {
        if (sql.includes('INSERT INTO shops')) {
          shopsTable.set(`${args[1]}:${args[2]}`, {
            id: args[0],
            channel: args[1],
            shop_id: args[2],
            shop_name: args[3],
            auth_status: 'ACTIVE',
            app_category: args[4],
            environment: args[5],
            partner_id: args[6],
            partner_key: args[7],
            redirect_url: args[8],
            access_token: args[15],
            refresh_token: args[16],
            token_expire_at: args[17],
            sync_orders: 1,
            sync_inventory: 1,
            created_at: args[18],
            updated_at: args[19],
          });
        } else if (sql.includes('UPDATE shops')) {
          const channel = args[4];
          const shopId = args[5];
          const existing = shopsTable.get(`${channel}:${shopId}`);
          if (existing) {
            existing.access_token = args[0];
            existing.refresh_token = args[1];
            existing.token_expire_at = args[2];
            existing.updated_at = args[3];
            d1TokenUpdates++;
            return { meta: { changes: 1 } };
          }
          return { meta: { changes: 0 } };
        }
        return { meta: { changes: 1 } };
      },
      async first() {
        return shopsTable.get(`${args[0]}:${args[1]}`) ?? null;
      },
    });

    const mockDb = {
      prepare(sql: string) {
        return createStmt(sql);
      },
    } as any;

    // Seed shop with an access token expiring in 60 seconds (inside 15-minute refresh buffer)
    await credService.upsertShop(mockDb, {
      id: 'shop_huyvan_01',
      channel: 'shopee',
      shop_id: 'shop_huyvan_01',
      shop_name: 'Gia Dụng Huy Vân',
      partner_id: '2032909',
      partner_key: 'live_partner_key_2032909',
      access_token: 'expiring_access_token_v1',
      refresh_token: 'valid_refresh_token_v1',
      token_expire_at: Date.now() + 60_000,
    });

    // Fire 5 concurrent requests simultaneously
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        tokenManager.ensureValidShopAuth(mockDb, registry, {
          channel: 'shopee',
          shopId: 'shop_huyvan_01',
        })
      )
    );

    // Must execute ONLY 1 HTTP refresh call and ONLY 1 D1 write despite 5 concurrent callers
    assert.equal(httpRefreshCalls, 1);
    assert.equal(d1TokenUpdates, 1);
    for (const ctx of results) {
      assert.equal(ctx.tokens?.accessToken, 'rotated_access_token_v2');
      assert.equal(ctx.tokens?.refreshToken, 'rotated_refresh_token_v2');
    }

    // Subsequent call after rotation must NOT refresh again
    const cachedCtx = await tokenManager.ensureValidShopAuth(mockDb, registry, {
      channel: 'shopee',
      shopId: 'shop_huyvan_01',
    });
    assert.equal(httpRefreshCalls, 1);
    assert.equal(cachedCtx.tokens?.accessToken, 'rotated_access_token_v2');
  });
});
