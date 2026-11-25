import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { buildObservedCatalogEnvelope, observeCatalogResponses, postObservedCatalogEnvelope, readCatalogViaAuthorizedSession, readSellerCenterCatalogEnvelope } from '../../services/app/src/modules/channels/tiktok/tiktok-seller-endpoint-reader.mjs';
import { verifyBridgeSignature } from '../../services/app/src/modules/channels/tiktok/tiktok-bridge.service.ts';
import { parseSellerCenterCatalogPage } from '../../services/app/src/modules/channels/tiktok/tiktok-seller-private-readmodel.ts';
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

describe('R39 read-only marketplace catalog adapters',()=>{
  const auth=(channelId:string):ChannelAuthContext=>({
    tenantId:'fixture-tenant',shopId:'12345',channelId,
    credentials:{channelId,shopId:'12345',environment:'test',partnerId:'42',partnerKey:'fixture-key'},
    tokens:{accessToken:'fixture-access',refreshToken:'fixture-refresh',expireAtEpochMs:Date.now()+60000}
  });
  const json=(value:unknown,status=200)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json'}});
  it('Shopee reads signed bounded item/base/model pages, preserves exact variant IDs, zero and missing SKU',async()=>{
    const calls:URL[]=[];
    const connector=new ShopeeConnector(async(input,init)=>{
      const url=new URL(String(input));calls.push(url);
      assert.equal(init?.method,'GET');
      assert.equal(url.searchParams.get('shop_id'),'12345');
      assert.match(url.searchParams.get('sign')??'',/^[a-f0-9]{64}$/);
      if(url.pathname.endsWith('/get_item_list')){
        if(url.searchParams.get('offset')==='2')return json({error:'',response:{item:[],has_next_page:false}});
        assert.equal(url.searchParams.get('page_size'),'10');
        return json({error:'',response:{item:[{item_id:1},{item_id:2}],has_next_page:true,next_offset:2}});
      }
      if(url.pathname.endsWith('/get_item_base_info')){
        assert.equal(url.searchParams.get('item_id_list'),'1,2');
        return json({error:'',response:{item_list:[
          {item_id:2,item_name:'Combo',has_model:true,item_status:'NORMAL',image:{image_url_list:['https://example.test/item.png']}},
          {item_id:1,item_name:'Single',has_model:false,item_sku:'K74',price_info:[{current_price:0}],stock_info_v2:{summary_info:{total_available_stock:0}},image:{image_url_list:['http://example.test/invalid.png']}}
        ]}});
      }
      if(url.pathname.endsWith('/get_model_list')){
        assert.equal(url.searchParams.get('item_id'),'2');
        return json({error:'',response:{model:[
          {model_id:'9007199254740993123',model_sku:'K74',model_name:'10 pack',price_info:[{current_price:12000}],stock_info_v2:{summary_info:{total_available_stock:7}}},
          {model_id:22,model_sku:'',model_name:'20 pack'}
        ]}});
      }
      throw Error('unexpected endpoint');
    });
    const page=await connector.fetchProducts(auth('shopee'));
    assert.equal(page.shopId,'12345');assert.equal(page.channelId,'shopee');assert.equal(page.hasMore,true);assert.equal(page.nextCursor,'2');
    assert.deepEqual(page.products.map(x=>[x.externalItemId,x.externalVariantId,x.externalSku,x.stockQuantity,x.price]),[
      ['1','0','K74',0,0],['2','9007199254740993123','K74',7,12000],['2','22',null,null,null]
    ]);
    assert.equal(page.products[0].imageUrl,undefined);assert.equal(page.products[1].imageUrl,'https://example.test/item.png');
    assert.equal(calls.length,3);
    const final=await connector.fetchProducts(auth('shopee'),page.nextCursor);
    assert.equal(final.hasMore,false);assert.equal(final.products.length,0);assert.equal(calls.length,4);
    await assert.rejects(connector.fetchProducts({...auth('shopee'),shopId:'other'}),/CATALOG_SHOP_MISMATCH/);
    await assert.rejects(connector.fetchProducts(auth('shopee'),'-1'),/CATALOG_CURSOR_INVALID/);
    assert.equal(calls.length,4);
  });
  it('Shopee rejects stalled pagination, rounded IDs and incomplete details rather than synthesizing variants',async()=>{
    const connector=(list:unknown,base:unknown,model?:unknown)=>new ShopeeConnector(async(input)=>{
      const path=new URL(String(input)).pathname;
      return json({error:'',response:path.endsWith('/get_item_list')?list:path.endsWith('/get_item_base_info')?base:model});
    });
    await assert.rejects(connector({item:[{item_id:1}],has_next_page:true,next_offset:0},{}).fetchProducts(auth('shopee')),/CURSOR_STALLED/);
    await assert.rejects(connector({item:[{item_id:9007199254740992}],has_next_page:false},{}).fetchProducts(auth('shopee')),/CATALOG_ID_INVALID/);
    await assert.rejects(connector({item:[{item_id:1}],has_next_page:false},{item_list:[]}).fetchProducts(auth('shopee')),/DETAIL_INCOMPLETE/);
    await assert.rejects(connector({item:[{item_id:1}],has_next_page:false},{item_list:[{item_id:1,item_name:'X',has_model:true}]},{model:[]}).fetchProducts(auth('shopee')),/MODELS_INCOMPLETE/);
  });
  it('Lazada reads exact item and variant IDs with one signed request per page and keeps reported stock separate',async()=>{
    const calls:URL[]=[];
    const connector=new LazadaOmsConnector(async(input,init)=>{
      const url=new URL(String(input));calls.push(url);
      assert.equal(url.origin,'https://api.lazada.vn');assert.equal(url.pathname,'/rest/products/get');assert.equal(init?.method,'GET');
      assert.equal(url.searchParams.get('filter'),'all');assert.equal(url.searchParams.get('limit'),'50');assert.match(url.searchParams.get('sign')??'',/^[A-F0-9]{64}$/);
      const second=url.searchParams.get('offset')==='1';
      return json({code:'0',data:{total_products:2,products:[{item_id:second?'102':'101',attributes:{name:'Fixture'},images:['https://example.test/item.png'],skus:[
        {SkuId:second?'203':'9007199254740993123',SellerSku:'same',price:'12000',quantity:0},
        ...(!second?[{SkuId:202,SellerSku:'',price:'',Images:['https://example.test/variant.png']}]:[])
      ]}]}});
    });
    const page=await connector.fetchProducts(auth('lazada'));
    assert.equal(page.hasMore,true);assert.equal(page.nextCursor,'1');
    assert.deepEqual(page.products.map(x=>[x.externalItemId,x.externalVariantId,x.externalSku,x.stockQuantity,x.stockSource]),[
      ['101','9007199254740993123','same',0,'LAZADA_REPORTED'],['101','202',null,null,'LAZADA_REPORTED']
    ]);
    assert.equal(page.products[1].price,null);assert.equal(page.products[1].imageUrl,'https://example.test/variant.png');
    const final=await connector.fetchProducts(auth('lazada'),page.nextCursor);
    assert.equal(final.hasMore,false);assert.equal(final.products[0].externalItemId,'102');assert.equal(calls.length,2);
    await assert.rejects(connector.fetchProducts({...auth('lazada'),channelId:'shopee'}),/CATALOG_SHOP_AUTH_INVALID/);
    assert.equal(calls.length,2);
  });
  it('Lazada fails closed on provider errors, missing SKU identity and inconsistent page totals',async()=>{
    const make=(data:unknown)=>new LazadaOmsConnector(async()=>json(data));
    await assert.rejects(make({code:'Unauthorized'}).fetchProducts(auth('lazada')),/CATALOG_READ_FAILED/);
    await assert.rejects(make({code:'0',data:{total_products:1,products:[]}}).fetchProducts(auth('lazada')),/PAGE_INVALID/);
    await assert.rejects(make({code:'0',data:{products:[{item_id:1,attributes:{name:'X'},skus:[{SellerSku:'K74'}]}]}}).fetchProducts(auth('lazada')),/CATALOG_ID_INVALID/);
    await assert.rejects(make({code:'0',data:{products:[{item_id:1,attributes:{name:'X'},skus:[{SkuId:2},{SkuId:2}]}]}}).fetchProducts(auth('lazada')),/DUPLICATE_VARIANT/);
  });
});

describe('R39 TikTok Seller Center catalog readmodel',()=>{
  const sellerId='1234567890123456789';
  const sellers=[{sellerId,region:'VN',shopName:'Fixture',isVisible:true}];
  const product=(id='9007199254740993123')=>({
    product_id:id,seller_id:sellerId,region:{code:'VN'},product_name:'Combo fixture',product_status:2,
    total_sku_count:2,is_multi_warehouse:false,image:{thumb_url_list:['http://invalid.test/a','https://example.test/thumb.png']},
    skus:[
      {id:'9007199254740993124',seller_sku:'K74',properties:[{value_name:'10 pack'}],base_price:{currency:'VND',sale_price:'12000'},quantities:[{available_quantity:0}]},
      {id:'9007199254740993125',seller_sku:'',properties:[{value_name:'20 pack'}],base_price:{currency:'USD',sale_price:10},quantities:[{available_quantity:3},{available_quantity:4}]}
    ]
  });
  const page=(products:unknown[],number=1,total=2)=>({code:0,data:{page_number:number,page_size:1,total_product_count:total,products}});
  it('keeps exact seller/item/variant identity, zero and missing values and bounded pagination',()=>{
    const first=parseSellerCenterCatalogPage(page([product()]),sellerId,sellers,1);
    assert.equal(first.channelId,'tiktok');assert.equal(first.shopId,sellerId);assert.equal(first.nextCursor,'2');
    assert.deepEqual(first.products.map(v=>[v.externalItemId,v.externalVariantId,v.externalSku,v.variantName,v.price,v.stockQuantity,v.stockSource]),[
      ['9007199254740993123','9007199254740993124','K74','10 pack',12000,0,'TIKTOK_SELLER_CENTER_REPORTED'],
      ['9007199254740993123','9007199254740993125',null,'20 pack',null,null,'TIKTOK_SELLER_CENTER_REPORTED']
    ]);
    assert.equal(first.products[0].imageUrl,'https://example.test/thumb.png');
    assert.equal(first.products[0].status,'2');
    const last=parseSellerCenterCatalogPage(page([product('123')],2),sellerId,sellers,2);
    assert.equal(last.hasMore,false);assert.equal(last.nextCursor,undefined);
    const empty=parseSellerCenterCatalogPage(page([],1,0),sellerId,sellers,1);
    assert.equal(empty.products.length,0);assert.equal(empty.hasMore,false);
  });
  it('rejects mismatched shops, unverified registry, unsafe identity and incomplete pages',()=>{
    assert.throws(()=>parseSellerCenterCatalogPage(page([product()]),sellerId,[],1),/IDENTITY_UNVERIFIED/);
    assert.throws(()=>parseSellerCenterCatalogPage(page([product()]),sellerId,[{...sellers[0],region:'US'}],1),/IDENTITY_UNVERIFIED/);
    assert.throws(()=>parseSellerCenterCatalogPage(page([{...product(),seller_id:'123456789'}]),sellerId,sellers,1),/SELLER_MISMATCH/);
    assert.throws(()=>parseSellerCenterCatalogPage(page([{...product(),product_id:9007199254740992}]),sellerId,sellers,1),/ID_INVALID/);
    assert.throws(()=>parseSellerCenterCatalogPage(page([],1),sellerId,sellers,1),/PAGE_INCOMPLETE/);
    assert.throws(()=>parseSellerCenterCatalogPage(page([product()],2),sellerId,sellers,1),/PAGE_INVALID/);
    assert.throws(()=>parseSellerCenterCatalogPage(page([{...product(),total_sku_count:3}]),sellerId,sellers,1),/SKUS_INCOMPLETE/);
    const p=product();p.skus[1].id=p.skus[0].id;
    assert.throws(()=>parseSellerCenterCatalogPage(page([p]),sellerId,sellers,1),/DUPLICATE_VARIANT/);
    assert.throws(()=>parseSellerCenterCatalogPage({code:1},sellerId,sellers,1),/CATALOG_REJECTED/);
  });
  it('does not guess unsupported money, multiple warehouses or private image hosts',()=>{
    const p=product();p.is_multi_warehouse=true;p.image.thumb_url_list=['https://127.0.0.1/a','https://localhost/a'];
    const result=parseSellerCenterCatalogPage(page([p]),sellerId,sellers,1);
    assert.equal(result.products[0].stockQuantity,null);assert.equal(result.products[0].imageUrl,undefined);
    assert.equal(result.products[1].price,null);
  });
});

describe('R39 bounded Seller Center catalog collector',()=>{
  const shopId='1234567890123456789';
  const registry={code:0,data:{sellers_data:{group:{global_seller:{seller_map:[{seller_id:shopId,region:'VN',is_visible:true,shop_name:'Fixture'}]}}}}};
  const raw={code:0,data:{page_number:1,page_size:1,total_product_count:1,products:[{
    product_id:'101',seller_id:shopId,region:{code:'VN'},product_name:'Fixture',product_status:2,total_sku_count:1,is_multi_warehouse:false,
    image:{thumb_url_list:['https://example.test/image.png']},
    skus:[{id:'201',seller_sku:'K74',properties:[],base_price:{currency:'VND',sale_price:'12000'},quantities:[{available_quantity:0}]}],
    ignored_provider_field:'not forwarded'
  }]}};
  const opts={shopId,expectedPage:1,expectedRevision:0};
  it('projects exact catalog fields and verifies selected visible shop',()=>{
    const e=buildObservedCatalogEnvelope(raw,registry,opts);
    assert.equal(e.catalog.data.products[0].product_id,'101');
    assert.equal(e.catalog.data.products[0].skus[0].quantities[0].available_quantity,0);
    assert.doesNotMatch(JSON.stringify(e),/ignored_provider_field|Fixture Shop|sellers_data/);
    assert.throws(()=>buildObservedCatalogEnvelope(raw,registry,{...opts,shopId:'999'}),/SELLER_UNVERIFIED/);
    assert.throws(()=>buildObservedCatalogEnvelope(raw,registry,{...opts,expectedPage:2}),/PAGE_INVALID/);
  });
  it('observes only matching HTTPS responses with correct request IDs and page, not redirects or errors',async()=>{
    let listener:any;
    const read:string[]=[];
    const tab={on(cb:any){listener=cb;},async send(method:string,params:any){
      assert.equal(method,'Network.getResponseBody');read.push(params.requestId);
      return {body:JSON.stringify(params.requestId==='registry'?registry:raw),base64Encoded:false};
    }};
    const observer=observeCatalogResponses(tab,1);
    const event=(id:string,url:string,method='GET',status=200,redirect=false)=>{
      listener('Network.requestWillBeSent',{requestId:id,request:{url,method},...(redirect?{redirectResponse:{}}:{})});
      listener('Network.responseReceived',{requestId:id,response:{url,status}});
      listener('Network.loadingFinished',{requestId:id,encodedDataLength:100});
    };
    const catalog='https://seller-vn.tiktok.com/api/v1/product/local/products/list?page_number=';
    event('wrongpage',catalog+'2');event('error',catalog+'1','GET',403);
    event('redirect',catalog+'1','GET',200,true);event('other','https://example.test/api/v1/product/local/products/list?page_number=1');
    event('registry','https://seller-vn.tiktok.com/api/v1/seller/workbench/get_all_sellers','POST');
    await Promise.resolve();await Promise.resolve();await Promise.resolve();
    assert.equal(observer.result(),null);
    event('catalog',catalog+'1');await Promise.resolve();await Promise.resolve();await Promise.resolve();
    assert.deepEqual(read,['registry','catalog']);assert.deepEqual(observer.result(),{registry,catalog:raw});
  });
  it('reads exact endpoint pages 1 and 2 through the authorized session without browser navigation',async()=>{
    const calls:Array<{path:string;method:string}>=[];
    const request=async(q:{path:string;method:string})=>{
      calls.push(q);
      if(q.path==='/api/v1/seller/workbench/get_all_sellers'){
        assert.equal(q.method,'POST');
        return {status:200,origin:'https://seller-vn.tiktok.com',path:q.path,data:registry};
      }
      assert.equal(q.method,'GET');
      const url=new URL(q.path,'https://seller-vn.tiktok.com');
      assert.equal(url.pathname,'/api/v1/product/local/products/list');
      const n=Number(url.searchParams.get('page_number'));
      assert.equal(url.searchParams.get('page_size'),'1');
      return {status:200,origin:url.origin,path:q.path,data:{...raw,data:{...raw.data,
        page_number:n,total_product_count:2,products:[{...raw.data.products[0],product_id:String(100+n)}]}}};
    };
    const a=await readCatalogViaAuthorizedSession(request,{...opts,pageSize:1});
    const b=await readCatalogViaAuthorizedSession(request,{...opts,expectedPage:2,expectedRevision:1,pageSize:1});
    assert.equal(a.catalog.data.products[0].product_id,'101');
    assert.equal(b.catalog.data.products[0].product_id,'102');
    assert.equal(b.expectedRevision,1);
    assert.deepEqual(calls.map(x=>x.path),[
      '/api/v1/seller/workbench/get_all_sellers','/api/v1/product/local/products/list?page_number=1&page_size=1',
      '/api/v1/seller/workbench/get_all_sellers','/api/v1/product/local/products/list?page_number=2&page_size=1'
    ]);
  });
  it('fails closed on endpoint denial, wrong origin, wrong seller or page and never falls back to UI',async()=>{
    let calls=0;
    const request=async(q:{path:string;method:string})=>{
      calls++;return {status:403,origin:'https://seller-vn.tiktok.com',path:q.path};
    };
    await assert.rejects(readCatalogViaAuthorizedSession(request,opts),/SESSION_REAUTH_REQUIRED/);
    assert.equal(calls,1);
    await assert.rejects(readCatalogViaAuthorizedSession(async q=>({status:200,origin:'https://example.test',path:q.path,data:registry}),opts),/ENDPOINT_REJECTED/);
    await assert.rejects(readCatalogViaAuthorizedSession(async q=>({status:200,origin:'https://seller-vn.tiktok.com',path:q.path,data:registry}),{...opts,shopId:'999'}),/SELLER_UNVERIFIED/);
    await assert.rejects(readCatalogViaAuthorizedSession(async q=>({status:200,origin:'https://seller-vn.tiktok.com',path:q.path,
      data:q.method==='POST'?registry:raw}),{...opts,expectedPage:2,pageSize:1}),/PAGE_INVALID/);
    await assert.rejects(readCatalogViaAuthorizedSession(async q=>({status:200,origin:'https://seller-vn.tiktok.com',path:q.path,
      data:q.method==='POST'?registry:raw}),opts),/PAGE_SIZE_MISMATCH/);
    await assert.rejects(readCatalogViaAuthorizedSession(request,{...opts,pageSize:51}),/OPTIONS_INVALID/);
    assert.equal(calls,1);
  });
  it('uses only existing-tab CDP commands on a local protocol fixture and stops on denial',async()=>{
    const commands:string[]=[];let port=0,deny=false,ambiguous=false;
    const sockets=new Set<any>();
    const server=http.createServer((req,res)=>{
      assert.equal(req.url,'/json/list');
      const tab={id:'fixture-tab',type:'page',url:'https://seller-vn.tiktok.com/product/manage',webSocketDebuggerUrl:'ws://127.0.0.1:'+port+'/devtools/page/fixture-tab'};
      res.setHeader('Content-Type','application/json');res.end(JSON.stringify(ambiguous?[tab,{...tab,id:'second'}]:[tab]));
    });
    server.on('upgrade',(req,socket)=>{
      sockets.add(socket);socket.on('close',()=>sockets.delete(socket));
      const accept=createHash('sha1').update(String(req.headers['sec-websocket-key'])+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
      socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+accept+'\r\n\r\n');
      let buf=Buffer.alloc(0);
      socket.on('data',chunk=>{
        buf=Buffer.concat([buf,chunk]);
        while(buf.length>=2){
          const opcode=buf[0]&15,masked=(buf[1]&128)!==0;let len=buf[1]&127,offset=2;
          if(len===126){if(buf.length<4)return;len=buf.readUInt16BE(2);offset=4;}
          if(len===127){socket.destroy();return;}
          const end=offset+(masked?4:0)+len;if(buf.length<end)return;
          if(opcode===8){socket.end();return;}
          const mask=masked?buf.subarray(offset,offset+4):null;offset+=masked?4:0;
          const bytes=Buffer.from(buf.subarray(offset,end));buf=buf.subarray(end);
          if(mask)for(let i=0;i<bytes.length;i++)bytes[i]^=mask[i%4];
          if(opcode!==1)continue;
          const m=JSON.parse(bytes.toString());commands.push(m.method);
          let result:any;
          if(m.method==='Page.getFrameTree')result={frameTree:{frame:{id:'frame',url:'https://seller-vn.tiktok.com/product/manage'}}};
          else if(m.method==='Page.createIsolatedWorld')result={executionContextId:42};
          else if(m.method==='Runtime.evaluate'){
            assert.equal(m.params.contextId,42);assert.equal(m.params.awaitPromise,true);
            const expression=String(m.params.expression);
            assert.match(expression,/credentials:\s*'same-origin'/);
            assert.match(expression,/redirect:\s*'error'/);
            const args=JSON.parse(expression.slice(expression.lastIndexOf(')(')+2,-1));
            const isRegistry=args.path==='/api/v1/seller/workbench/get_all_sellers';
            assert.equal(args.method,isRegistry?'POST':'GET');
            if(!isRegistry)assert.equal(args.path,'/api/v1/product/local/products/list?page_number=1&page_size=1');
            result={result:{value:deny?{status:403}:{status:200,origin:'https://seller-vn.tiktok.com',path:args.path,data:isRegistry?registry:raw}}};
          }else{socket.destroy();return;}
          const bytesOut=Buffer.from(JSON.stringify({id:m.id,result}));const header=Buffer.alloc(4);header[0]=129;header[1]=126;header.writeUInt16BE(bytesOut.length,2);
          socket.write(bytesOut.length<126?Buffer.concat([Buffer.from([129,bytesOut.length]),bytesOut]):Buffer.concat([header,bytesOut]));
        }
      });
    });
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',()=>{port=(server.address() as any).port;resolve();}));
    try{
      const options={...opts,pageSize:1,cdpUrl:'http://127.0.0.1:'+port,timeoutMs:7000};
      const envelope=await readSellerCenterCatalogEnvelope(options);
      assert.equal(envelope.catalog.data.products[0].product_id,'101');
      assert.deepEqual(commands,['Page.getFrameTree','Page.createIsolatedWorld','Runtime.evaluate','Runtime.evaluate']);
      commands.length=0;deny=true;
      await assert.rejects(readSellerCenterCatalogEnvelope(options),/SESSION_REAUTH_REQUIRED/);
      assert.deepEqual(commands,['Page.getFrameTree','Page.createIsolatedWorld','Runtime.evaluate']);
      commands.length=0;ambiguous=true;
      await assert.rejects(readSellerCenterCatalogEnvelope(options),/SESSION_TAB_AMBIGUOUS/);
      assert.deepEqual(commands,[]);
    }finally{
      for(const s of sockets)s.destroy();
      await new Promise<void>(resolve=>server.close(()=>resolve()));
    }
  });
  it('signs exact projected body to Core only and verifies response revision',async()=>{
    const envelope=buildObservedCatalogEnvelope(raw,registry,opts);
    const fixtureKey='catalog-fixture-'+ 'x'.repeat(40);
    let calls=0;
    const fetcher=async(url:string,init:any)=>{
      calls++;assert.equal(url,'http://127.0.0.1:8787/api/internal/tiktok-bridge/catalog-page');
      assert.equal(init.redirect,'error');
      const verified=verifyBridgeSignature({secret:fixtureKey,timestamp:init.headers['X-OmiHub-Bridge-Timestamp'],nonce:init.headers['X-OmiHub-Bridge-Nonce'],
        signature:init.headers['X-OmiHub-Bridge-Signature'],rawBody:init.body,now:Date.now()});
      assert.equal(verified.valid,true);assert.deepEqual(JSON.parse(init.body),JSON.parse(JSON.stringify(envelope)));
      return new Response(JSON.stringify({data:{channel:'tiktok',shopId,revision:1,completed:true,nextCursor:null,variantCount:1}}));
    };
    const result=await postObservedCatalogEnvelope(envelope,{apiBaseUrl:'http://127.0.0.1:8787',collectorKey:fixtureKey,fetcher});
    assert.equal(result.revision,1);assert.equal(result.completed,true);
    await assert.rejects(postObservedCatalogEnvelope(envelope,{apiBaseUrl:'https://example.test',collectorKey:fixtureKey,fetcher}),/ORIGIN_DENIED/);
    await assert.rejects(postObservedCatalogEnvelope(envelope,{apiBaseUrl:'http://127.0.0.1:8787',collectorKey:'short',fetcher}),/NOT_CONFIGURED/);
    assert.equal(calls,1);
  });
});
