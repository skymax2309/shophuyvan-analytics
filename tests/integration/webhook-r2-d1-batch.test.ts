import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { WebhookIngestionService } from '../../services/app/src/modules/channels/webhook-ingestion.service.ts';
import { ShopCredentialsService } from '../../services/app/src/modules/auth/shop-credentials.service.ts';
import { ConnectorRegistry } from '../../services/app/src/core/connector-registry.ts';
import { ShopeeConnector } from '../../services/app/src/modules/channels/shopee/shopee.connector.ts';
import { LazadaOmsConnector } from '../../services/app/src/modules/channels/lazada/lazada.connector.ts';

describe('Phase 2 Integration: Webhook Ingestion, R2 Offloading & D1 Batch', () => {
  const masterKey = 'omihub-master-test-key-32-chars-long!';

  it('should register both Shopee and Lazada connectors into ConnectorRegistry without coupling', () => {
    const registry = new ConnectorRegistry();
    const shopee = new ShopeeConnector();
    const lazada = new LazadaOmsConnector();

    registry.register(shopee);
    registry.register(lazada);

    assert.equal(registry.has('shopee'), true);
    assert.equal(registry.has('lazada'), true);
    assert.equal(registry.listManifests().length, 2);

    const resolvedShopee = registry.resolve('shopee');
    assert.equal(resolvedShopee.manifest.displayName, 'Shopee');
    assert.equal(resolvedShopee.manifest.supportsAds, true);

    const resolvedLazada = registry.resolve('lazada');
    assert.equal(resolvedLazada.manifest.displayName, 'Lazada');
    assert.equal(resolvedLazada.manifest.supportsChat, true);
  });

  it('should construct deterministic R2 object keys without calling R2.list', () => {
    const service = new WebhookIngestionService();
    const epoch = 1732000000000; // 2024-11-19
    const keyShopee = service.buildR2Key('shopee', '241119A1B2C3', epoch);
    const keyLazada = service.buildR2Key('lazada', 'LZD-998877', epoch);

    assert.match(keyShopee, /^webhooks\/shopee\/\d{4}-\d{2}-\d{2}\/241119A1B2C3_\d+\.json$/);
    assert.match(keyLazada, /^webhooks\/lazada\/\d{4}-\d{2}-\d{2}\/LZD-998877_\d+\.json$/);
  });

  it('should offload raw payload to R2 and execute atomic db.batch on D1', async () => {
    const ingestion = new WebhookIngestionService();

    let capturedR2Key = '';
    let capturedR2Body = '';
    let capturedR2Meta: any = null;

    const mockBucket = {
      async put(key: string, body: string, options: any) {
        capturedR2Key = key;
        capturedR2Body = body;
        capturedR2Meta = options;
        return {} as any;
      },
    } as any;

    let batchedStatements: any[] = [];
    const mockDb = {
      prepare(sql: string) {
        return {
          bind(...args: any[]) {
            return { sql, args };
          },
        };
      },
      async batch(statements: any[]) {
        batchedStatements = statements;
        return [];
      },
    } as any;

    const sampleRawJson = JSON.stringify({
      order_sn: '241119XYZ001',
      buyer_user: { id: 101, name: 'Chi Huy' },
      items: [{ item_name: 'Nồi cơm điện Cuckoo', count: 1 }],
    });

    const result = await ingestion.ingestOrderWebhook(mockBucket, mockDb, sampleRawJson, {
      orderSn: '241119XYZ001',
      channel: 'shopee',
      shopId: 'shop_giadunghuyvan_01',
      status: 'READY_TO_SHIP',
      warehouseStatus: 'CHO_DONG_GOI',
      totalAmount: 1250000,
      currency: 'VND',
      buyerName: 'Chi Huy',
      buyerPhone: '0901234567',
      trackingNumber: 'SPXVN0123456789',
      shippingCarrier: 'Shopee Xpress',
      items: [
        {
          sku: 'NC-CUCKOO-18L',
          itemName: 'Nồi cơm điện Cuckoo 1.8L',
          quantity: 1,
          price: 1250000,
          imageUrl: 'https://cdn.omihub.vn/cuckoo.jpg',
        },
      ],
    });

    // Verification
    assert.equal(result.success, true);
    assert.equal(result.orderSn, '241119XYZ001');
    assert.equal(result.insertedItemsCount, 1);
    assert.equal(capturedR2Key, result.r2PayloadKey);
    assert.equal(capturedR2Body, sampleRawJson);
    assert.equal(capturedR2Meta.customMetadata.channel, 'shopee');

    // Verify D1 batch statements count: 1 order statement + 1 item statement = 2 statements
    assert.equal(batchedStatements.length, 2);
    assert.ok(batchedStatements[0].sql.includes('INSERT INTO orders'));
    assert.equal(batchedStatements[0].args[2], '241119XYZ001'); // order_sn
    assert.equal(batchedStatements[0].args[6], 1250000); // total_amount
    assert.ok(batchedStatements[1].sql.includes('INSERT OR REPLACE INTO order_items'));
    assert.equal(batchedStatements[1].args[3], 'NC-CUCKOO-18L'); // sku
  });

  it('should encrypt and isolate credentials for multiple shops with zero crosstalk', async () => {
    const credService = new ShopCredentialsService(masterKey);

    const insertedRows = new Map<string, any>();

    const createStmt = (sql: string, boundArgs: any[] = []) => ({
      bind(...args: any[]) {
        return createStmt(sql, args);
      },
      async run() {
        const shopKey = `${boundArgs[1]}:${boundArgs[2]}`; // channel:shop_id
        insertedRows.set(shopKey, {
          id: boundArgs[0],
          channel: boundArgs[1],
          shop_id: boundArgs[2],
          shop_name: boundArgs[3],
          app_category: boundArgs[4],
          environment: boundArgs[5],
          partner_id: boundArgs[6],
          partner_key: boundArgs[7], // encrypted
          redirect_url: boundArgs[8],
          chat_app_key: boundArgs[9],
          chat_app_secret: boundArgs[10], // encrypted
          chat_callback_url: boundArgs[11],
          ads_partner_id: boundArgs[12],
          ads_partner_key: boundArgs[13], // encrypted
          ads_redirect_url: boundArgs[14],
          access_token: boundArgs[15], // encrypted
          refresh_token: boundArgs[16], // encrypted
          token_expire_at: boundArgs[17],
          created_at: boundArgs[18],
          updated_at: boundArgs[19],
          sync_orders: 1,
          sync_inventory: 1,
        });
        return { meta: { changes: 1 }, success: true };
      },
      async first() {
        const shopKey = `${boundArgs[0]}:${boundArgs[1]}`;
        return insertedRows.get(shopKey) || null;
      },
      async all() {
        return { results: Array.from(insertedRows.values()) };
      },
    });

    const mockDb = {
      prepare(sql: string) {
        return createStmt(sql);
      },
    } as any;

    // Shop 1: Shopee OMS + Ads
    await credService.upsertShop(mockDb, {
      id: 'shop_001',
      channel: 'shopee',
      shop_id: 'shopee_huyvan',
      shop_name: 'GIA DỤNG HUY VÂN (Shopee)',
      partner_id: '2032909',
      partner_key: 'shopee_raw_partner_key_live_2032909',
      ads_partner_id: '2034206',
      ads_partner_key: 'shopee_ads_partner_key_live_2034206',
      access_token: 'shopee_access_token_live',
      refresh_token: 'shopee_refresh_token_live',
      token_expire_at: Date.now() + 4 * 3600 * 1000,
    });

    // Shop 2: Lazada OMS + IM Chat
    await credService.upsertShop(mockDb, {
      id: 'shop_002',
      channel: 'lazada',
      shop_id: 'lazada_huyvan',
      shop_name: 'Huy Vân Store (Lazada)',
      partner_id: '135731',
      partner_key: 'lazada_raw_app_secret_135731',
      chat_app_key: '138495',
      chat_app_secret: 'lazada_chat_app_secret_138495',
      access_token: 'lazada_access_token_live',
      refresh_token: 'lazada_refresh_token_live',
      token_expire_at: Date.now() + 30 * 86400 * 1000,
    });

    // Verify raw storage in mock DB has NO plain text keys
    const rawShopee = insertedRows.get('shopee:shopee_huyvan');
    assert.notEqual(rawShopee.partner_key, 'shopee_raw_partner_key_live_2032909');
    assert.ok(rawShopee.partner_key.includes(':')); // AES-GCM IV:Cipher
    assert.notEqual(rawShopee.ads_partner_key, 'shopee_ads_partner_key_live_2034206');

    const rawLazada = insertedRows.get('lazada:lazada_huyvan');
    assert.notEqual(rawLazada.partner_key, 'lazada_raw_app_secret_135731');
    assert.notEqual(rawLazada.chat_app_secret, 'lazada_chat_app_secret_138495');

    // Verify Decrypted Shop retrieval
    const decShopee = await credService.getDecryptedShop(mockDb, 'shopee', 'shopee_huyvan');
    assert.ok(decShopee);
    assert.equal(decShopee.credentials.partnerKey, 'shopee_raw_partner_key_live_2032909');
    assert.equal(decShopee.credentials.adsPartnerKey, 'shopee_ads_partner_key_live_2034206');
    assert.equal(decShopee.tokens?.accessToken, 'shopee_access_token_live');

    const decLazada = await credService.getDecryptedShop(mockDb, 'lazada', 'lazada_huyvan');
    assert.ok(decLazada);
    assert.equal(decLazada.credentials.partnerKey, 'lazada_raw_app_secret_135731');
    assert.equal(decLazada.credentials.chatAppSecret, 'lazada_chat_app_secret_138495');

    // Verify Masked Shop list for UI (never returns raw secrets)
    const maskedList = await credService.listMaskedShops(mockDb);
    assert.equal(maskedList.length, 2);
    for (const shop of maskedList) {
      assert.equal((shop as any).partner_key, undefined);
      assert.equal((shop as any).chat_app_secret, undefined);
      assert.ok(shop.partner_key_masked === '••••••••' || shop.partner_key_masked.includes('...****') || shop.partner_key_masked === '****');
      assert.equal(shop.has_access_token, true);
    }
  });
});
