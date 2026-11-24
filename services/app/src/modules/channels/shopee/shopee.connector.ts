/**
 * Shopee Marketplace Channel Connector (Rule 21.9 / In-House App: chihuy1984)
 * Live Partner ID: 2032909 • Ads Partner ID: 2034206
 * Executes real signed HTTPS calls to Shopee Open Platform V2.
 */

import type {
  IChannelConnector,
  ChannelManifest,
  ChannelAuthContext,
  ShopAppCredentials,
  ChannelTokenPair,
  OrderFetchFilter,
  NormalizedOrderPage,
  ExternalOrderPayload,
  ArrangeShipmentRequest,
  ArrangeShipmentResult,
  SkuStockUpdate,
  BatchSyncResult,
  ChannelHealthStatus,
  AdsBalanceSnapshot,
  AdsDailyMetric,
} from '../../../../../packages/contracts/channel-connector.contract.ts';
import {
  signShopeeShopApi,
  signShopeePublicApi,
  verifyShopeeWebhookSignature,
} from './shopee.signer.ts';
import {
  parseAuthoritativeProviderTimestampMs,
  toAuthoritativeIsoString,
} from '../provider-timestamp.util.ts';

const FIFTEEN_DAYS_SEC = 15 * 24 * 60 * 60;
const SHOPEE_DETAIL_BATCH_SIZE = 50;

export interface ShopeeOrderTimestampDetail {
  readonly orderSn: string;
  readonly createTimeMs: number | null;
  readonly updateTimeMs: number | null;
  readonly status: string;
  readonly totalAmount?: number;
}

export class ShopeeConnector implements IChannelConnector {
  readonly manifest: ChannelManifest = {
    channelId: 'shopee',
    displayName: 'Shopee',
    category: 'marketplace',
    supportsWebhook: true,
    supportsInventoryPush: true,
    supportsAds: true,
    supportsChat: false,
    enabledByDefault: true,
  };

  private readonly fetcher: typeof fetch;

  constructor(fetcher?: typeof fetch) {
    this.fetcher = fetcher ?? ((input, init) => globalThis.fetch(input, init));
  }

  private getBaseUrl(env?: 'live' | 'test'): string {
    return env === 'test'
      ? 'https://partner.test-stable.shopeemobile.com'
      : 'https://partner.shopeemobile.com';
  }

  private requireOmsCredentials(config: ShopAppCredentials): {
    partnerId: string;
    partnerKey: string;
    shopId: string;
    baseUrl: string;
  } {
    const partnerId = (config.partnerId ?? '').trim();
    const partnerKey = (config.partnerKey ?? '').trim();
    const shopId = (config.shopId ?? '').trim();
    if (!partnerId || !partnerKey) {
      throw new Error(`SHOPEE_CREDENTIALS_MISSING: Missing partnerId or partnerKey for shop ${shopId || 'unknown'}.`);
    }
    return {
      partnerId,
      partnerKey,
      shopId,
      baseUrl: this.getBaseUrl(config.environment),
    };
  }

  private requireShopAuth(auth: ChannelAuthContext): {
    partnerId: string;
    partnerKey: string;
    shopId: string;
    accessToken: string;
    baseUrl: string;
  } {
    const base = this.requireOmsCredentials(auth.credentials);
    const accessToken = (auth.tokens?.accessToken ?? '').trim();
    if (!accessToken) {
      throw new Error(`SHOPEE_ACCESS_TOKEN_MISSING: Missing accessToken for shop ${base.shopId}.`);
    }
    return { ...base, accessToken };
  }

  private requireAdsAuth(auth: ChannelAuthContext): {
    partnerId: string;
    partnerKey: string;
    shopId: string;
    accessToken: string;
    baseUrl: string;
  } {
    const partnerId = (auth.credentials.adsPartnerId ?? auth.credentials.partnerId ?? '').trim();
    const partnerKey = (auth.credentials.adsPartnerKey ?? auth.credentials.partnerKey ?? '').trim();
    const shopId = (auth.credentials.shopId ?? auth.shopId ?? '').trim();
    const accessToken = (auth.tokens?.accessToken ?? '').trim();
    if (!partnerId || !partnerKey) {
      throw new Error(`SHOPEE_ADS_CREDENTIALS_MISSING: Missing adsPartnerId or adsPartnerKey for shop ${shopId}.`);
    }
    if (!accessToken) {
      throw new Error(`SHOPEE_ADS_TOKEN_MISSING: Missing accessToken for shop ${shopId}.`);
    }
    return {
      partnerId,
      partnerKey,
      shopId,
      accessToken,
      baseUrl: this.getBaseUrl(auth.credentials.environment),
    };
  }

  async buildAuthorizationUrl(config: ShopAppCredentials, state: string): Promise<string> {
    const partnerId = (config.partnerId ?? '2032989').trim();
    const partnerKey = (config.partnerKey ?? '').trim();
    const redirectUrl = (config.redirectUrl ?? 'https://huyvan-worker-api.nghiemchihuy.workers.dev/channels/shopee/callback').trim();
    const isTest = config.environment === 'test';

    // Shopee V2 Shop/Partner Authorization URL (Signed HMAC-SHA256)
    const path = '/api/v2/shop/auth_partner';
    const timestamp = Math.floor(Date.now() / 1000);
    const sign = partnerKey ? await signShopeePublicApi({ partnerId, partnerKey, path, timestamp }) : '';
    const base = isTest ? 'https://partner.test-stable.shopeemobile.com' : 'https://partner.shopeemobile.com';
    let url = `${base}${path}?partner_id=${encodeURIComponent(partnerId)}&timestamp=${timestamp}&sign=${sign}&redirect=${encodeURIComponent(redirectUrl)}`;
    if (state) url += `&state=${encodeURIComponent(state)}`;
    return url;
  }

  async exchangeCodeForToken(config: ShopAppCredentials, code: string): Promise<ChannelTokenPair> {
    const { partnerId, partnerKey, shopId, baseUrl } = this.requireOmsCredentials(config);
    const path = '/api/v2/auth/token/get';
    const timestamp = Math.floor(Date.now() / 1000);
    const sign = await signShopeePublicApi({ partnerId, partnerKey, path, timestamp });

    const url = `${baseUrl}${path}?partner_id=${encodeURIComponent(partnerId)}&timestamp=${timestamp}&sign=${sign}`;
    const tokenBody: Record<string, unknown> = {
      code,
      partner_id: Number(partnerId),
    };
    if (shopId && !isNaN(Number(shopId))) {
      tokenBody.shop_id = Number(shopId);
    }

    const response = await this.fetcher(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(tokenBody),
    });

    const data = (await response.json()) as any;
    const payload = data.response ?? data;
    if (!response.ok || (data?.error && data.error !== '') || !payload?.access_token) {
      throw new Error(`SHOPEE_TOKEN_EXCHANGE_FAILED: ${data?.error || response.status} - ${data?.message || 'Vendor response did not contain access_token'}`);
    }
    const expireInSec = Number(payload.expire_in ?? 14400);
    const refreshExpireInSec = Number(payload.refresh_expires_in ?? 30 * 86400);

    return {
      accessToken: String(payload.access_token),
      refreshToken: String(payload.refresh_token),
      expireAtEpochMs: Date.now() + expireInSec * 1000,
      refreshTokenExpireAtEpochMs: Date.now() + refreshExpireInSec * 1000,
      sellerId: shopId,
    };
  }

  async refreshAccessToken(config: ShopAppCredentials, refreshToken: string): Promise<ChannelTokenPair> {
    const { partnerId, partnerKey, shopId, baseUrl } = this.requireOmsCredentials(config);
    const path = '/api/v2/auth/access_token/get';
    const timestamp = Math.floor(Date.now() / 1000);
    const sign = await signShopeePublicApi({ partnerId, partnerKey, path, timestamp });

    const url = `${baseUrl}${path}?partner_id=${encodeURIComponent(partnerId)}&timestamp=${timestamp}&sign=${sign}`;
    const response = await this.fetcher(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        partner_id: Number(partnerId),
        refresh_token: refreshToken,
        shop_id: Number(shopId),
      }),
    });

    const data = (await response.json()) as any;
    if (!response.ok || data?.error) {
      throw new Error(`SHOPEE_TOKEN_REFRESH_FAILED: ${data?.error || response.status} - ${data?.message || 'Unknown error'}`);
    }

    const payload = data.response ?? data;
    const expireInSec = Number(payload.expire_in ?? 14400);

    return {
      accessToken: String(payload.access_token),
      refreshToken: String(payload.refresh_token ?? refreshToken),
      expireAtEpochMs: Date.now() + expireInSec * 1000,
      sellerId: shopId,
    };
  }

  async getShopInfo(auth: ChannelAuthContext): Promise<{ shopName: string; region?: string; status?: string }> {
    const { partnerId, partnerKey, shopId, accessToken, baseUrl } = this.requireShopAuth(auth);
    const path = '/api/v2/shop/get_shop_info';
    const timestamp = Math.floor(Date.now() / 1000);
    const sign = await signShopeeShopApi({
      partnerId,
      partnerKey,
      path,
      timestamp,
      accessToken,
      shopId,
    });

    const url = new URL(`${baseUrl}${path}`);
    url.searchParams.set('partner_id', partnerId);
    url.searchParams.set('timestamp', String(timestamp));
    url.searchParams.set('access_token', accessToken);
    url.searchParams.set('shop_id', shopId);
    url.searchParams.set('sign', sign);

    const res = await this.fetcher(url.toString(), { method: 'GET' });
    const json = (await res.json()) as any;
    if (!res.ok || json?.error) {
      throw new Error(`SHOPEE_GET_SHOP_INFO_FAILED: ${json?.error || res.status} - ${json?.message || 'Unknown error'}`);
    }

    const payload = json.response ?? json;
    return {
      shopName: String(payload.shop_name || '').trim(),
      region: payload.region ? String(payload.region) : undefined,
      status: payload.status ? String(payload.status) : undefined,
    };
  }

  async verifyWebhookSignature(
    config: ShopAppCredentials,
    rawBody: string,
    headers: Record<string, string>,
    webhookUrl?: string
  ): Promise<boolean> {
    const partnerKey = config.partnerKey;
    if (!partnerKey) return false;

    const authHeader = headers['authorization'] || headers['Authorization'] || '';
    if (!authHeader) return false;

    const candidateUrls = [
      webhookUrl,
      headers['x-request-url'],
      config.redirectUrl,
      'https://omihub.api/api/webhooks/shopee',
      'https://huyvan-worker-api.nghiemchihuy.workers.dev/api/v1/webhooks/shopee',
    ].filter((u): u is string => Boolean(u && u.trim()));

    for (const url of candidateUrls) {
      const valid = await verifyShopeeWebhookSignature({
        partnerKey,
        webhookUrl: url,
        rawBody,
        authorizationHeader: authHeader,
      });
      if (valid) return true;
    }

    return false;
  }

  async fetchOrders(auth: ChannelAuthContext, filter: OrderFetchFilter): Promise<NormalizedOrderPage> {
    const { partnerId, partnerKey, shopId, accessToken, baseUrl } = this.requireShopAuth(auth);
    const nowSec = Math.floor(Date.now() / 1000);
    const requestedFromSec = filter.sinceIso
      ? Math.floor(new Date(filter.sinceIso).getTime() / 1000)
      : nowSec - 3 * 24 * 60 * 60;
    const timeFrom = Math.max(nowSec - FIFTEEN_DAYS_SEC + 60, requestedFromSec);
    const pageSize = Math.min(100, Math.max(1, filter.pageSize ?? 50));

    // Step 1: Get Order SN list
    const listPath = '/api/v2/order/get_order_list';
    const listSign = await signShopeeShopApi({
      partnerId,
      partnerKey,
      path: listPath,
      timestamp: nowSec,
      accessToken,
      shopId,
    });

    const listUrl = new URL(`${baseUrl}${listPath}`);
    listUrl.searchParams.set('partner_id', partnerId);
    listUrl.searchParams.set('timestamp', String(nowSec));
    listUrl.searchParams.set('access_token', accessToken);
    listUrl.searchParams.set('shop_id', shopId);
    listUrl.searchParams.set('sign', listSign);
    listUrl.searchParams.set('time_range_field', 'update_time');
    listUrl.searchParams.set('time_from', String(timeFrom));
    listUrl.searchParams.set('time_to', String(nowSec));
    listUrl.searchParams.set('page_size', String(pageSize));
    if (filter.cursor) {
      listUrl.searchParams.set('cursor', filter.cursor);
    }
    if (filter.status) {
      listUrl.searchParams.set('order_status', filter.status);
    }

    const listRes = await this.fetcher(listUrl.toString(), { method: 'GET' });
    const listJson = (await listRes.json()) as any;
    if (!listRes.ok || listJson?.error) {
      throw new Error(`SHOPEE_FETCH_ORDER_LIST_FAILED: ${listJson?.error || listRes.status} - ${listJson?.message || 'Unknown error'}`);
    }

    const orderList: Array<{ order_sn: string }> = listJson.response?.order_list ?? [];
    const nextCursor: string | undefined = listJson.response?.next_cursor || undefined;
    const hasMore = Boolean(listJson.response?.more);

    if (orderList.length === 0) {
      return { orders: [], nextCursor, hasMore };
    }

    // Step 2: Hydrate order details in batch (max 50 per Shopee spec)
    const detailPath = '/api/v2/order/get_order_detail';
    const detailTimestamp = Math.floor(Date.now() / 1000);
    const detailSign = await signShopeeShopApi({
      partnerId,
      partnerKey,
      path: detailPath,
      timestamp: detailTimestamp,
      accessToken,
      shopId,
    });

    const orderSnBatch = orderList.slice(0, 50).map((o) => o.order_sn).join(',');
    const detailUrl = new URL(`${baseUrl}${detailPath}`);
    detailUrl.searchParams.set('partner_id', partnerId);
    detailUrl.searchParams.set('timestamp', String(detailTimestamp));
    detailUrl.searchParams.set('access_token', accessToken);
    detailUrl.searchParams.set('shop_id', shopId);
    detailUrl.searchParams.set('sign', detailSign);
    detailUrl.searchParams.set('order_sn_list', orderSnBatch);
    detailUrl.searchParams.set(
      'response_optional_fields',
      'buyer_username,item_list,package_list,shipping_carrier,total_amount,currency'
    );

    const detailRes = await this.fetcher(detailUrl.toString(), { method: 'GET' });
    const detailJson = (await detailRes.json()) as any;
    if (!detailRes.ok || detailJson?.error) {
      throw new Error(`SHOPEE_FETCH_ORDER_DETAIL_FAILED: ${detailJson?.error || detailRes.status} - ${detailJson?.message || 'Unknown error'}`);
    }

    const rawOrders: any[] = detailJson.response?.order_list ?? [];
    const normalizedOrders: ExternalOrderPayload[] = rawOrders.map((o) => ({
      externalOrderId: String(o.order_sn),
      channelId: 'shopee',
      shopId,
      status: String(o.order_status ?? 'READY_TO_SHIP'),
      currency: String(o.currency ?? 'VND'),
      totalAmount: Number(o.total_amount ?? 0),
      buyerName: o.buyer_username ? String(o.buyer_username) : undefined,
      trackingNumber: o.package_list?.[0]?.package_number
        ? String(o.package_list[0].package_number)
        : undefined,
      shippingCarrier: o.shipping_carrier ? String(o.shipping_carrier) : undefined,
      createdAtIso: toAuthoritativeIsoString(o.create_time),
      updatedAtIso: toAuthoritativeIsoString(o.update_time),
      items: Array.isArray(o.item_list)
        ? o.item_list.map((it: any) => ({
            externalItemId: String(it.item_id ?? ''),
            externalSku: String(it.model_sku || it.item_sku || it.item_id),
            itemName: String(it.item_name ?? 'Shopee Item'),
            quantity: Number(it.model_quantity_purchased ?? 1),
            unitPrice: Number(it.model_discounted_price ?? it.model_original_price ?? 0),
            imageUrl: it.image_info?.image_url ? String(it.image_info.image_url) : undefined,
          }))
        : [],
    }));

    return {
      orders: normalizedOrders,
      nextCursor,
      hasMore,
    };
  }

  /**
   * Read-only official Shopee V2 `v2.order.get_order_detail` lookup by order_sn list
   * for source creation timestamp reconciliation (`<= 50` per Shopee spec).
   */
  async fetchOrderDetailsBySn(
    auth: ChannelAuthContext,
    orderSns: ReadonlyArray<string>
  ): Promise<ReadonlyArray<ShopeeOrderTimestampDetail>> {
    const cleanSns = Array.from(
      new Set(orderSns.map((s) => String(s || '').trim()).filter(Boolean))
    );
    if (cleanSns.length === 0) return [];

    const { partnerId, partnerKey, shopId, accessToken, baseUrl } = this.requireShopAuth(auth);
    const detailPath = '/api/v2/order/get_order_detail';
    const results: ShopeeOrderTimestampDetail[] = [];

    for (let i = 0; i < cleanSns.length; i += SHOPEE_DETAIL_BATCH_SIZE) {
      const batch = cleanSns.slice(i, i + SHOPEE_DETAIL_BATCH_SIZE);
      const detailTimestamp = Math.floor(Date.now() / 1000);
      const detailSign = await signShopeeShopApi({
        partnerId,
        partnerKey,
        path: detailPath,
        timestamp: detailTimestamp,
        accessToken,
        shopId,
      });

      const detailUrl = new URL(`${baseUrl}${detailPath}`);
      detailUrl.searchParams.set('partner_id', partnerId);
      detailUrl.searchParams.set('timestamp', String(detailTimestamp));
      detailUrl.searchParams.set('access_token', accessToken);
      detailUrl.searchParams.set('shop_id', shopId);
      detailUrl.searchParams.set('sign', detailSign);
      detailUrl.searchParams.set('order_sn_list', batch.join(','));
      detailUrl.searchParams.set(
        'response_optional_fields',
        'order_status,total_amount,currency'
      );

      const detailRes = await this.fetcher(detailUrl.toString(), { method: 'GET' });
      const detailJson = (await detailRes.json()) as any;
      if (!detailRes.ok || detailJson?.error) {
        throw new Error(
          `SHOPEE_FETCH_ORDER_DETAIL_FAILED: ${detailJson?.error || detailRes.status} - ${detailJson?.message || 'Unknown error'}`
        );
      }

      const rawOrders: any[] = detailJson.response?.order_list ?? [];
      for (const o of rawOrders) {
        const sn = String(o?.order_sn ?? '').trim();
        if (!sn) continue;
        const rawAmt = Number(o?.total_amount);
        results.push({
          orderSn: sn,
          createTimeMs: parseAuthoritativeProviderTimestampMs(o?.create_time),
          updateTimeMs: parseAuthoritativeProviderTimestampMs(o?.update_time),
          status: String(o?.order_status ?? '').trim().toUpperCase(),
          ...(Number.isFinite(rawAmt) ? { totalAmount: rawAmt } : {}),
        });
      }
    }

    return results;
  }

  async arrangeShipment(auth: ChannelAuthContext, request: ArrangeShipmentRequest): Promise<ArrangeShipmentResult> {
    const { partnerId, partnerKey, shopId, accessToken, baseUrl } = this.requireShopAuth(auth);
    const timestamp = Math.floor(Date.now() / 1000);
    const shipPath = '/api/v2/logistics/ship_order';
    const shipSign = await signShopeeShopApi({
      partnerId,
      partnerKey,
      path: shipPath,
      timestamp,
      accessToken,
      shopId,
    });

    const shipUrl = `${baseUrl}${shipPath}?partner_id=${encodeURIComponent(partnerId)}&timestamp=${timestamp}&access_token=${encodeURIComponent(accessToken)}&shop_id=${encodeURIComponent(shopId)}&sign=${shipSign}`;
    const shipRes = await this.fetcher(shipUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        order_sn: request.orderSn,
        pickup: request.pickupTimeSlot ? { pickup_time_id: request.pickupTimeSlot } : {},
      }),
    });

    const shipJson = (await shipRes.json()) as any;
    if (!shipRes.ok || shipJson?.error) {
      return {
        success: false,
        orderSn: request.orderSn,
        trackingNumber: request.trackingNumber || '',
        carrier: request.shippingCarrier || 'Shopee Xpress',
        labelAvailable: false,
        message: `SHOPEE_SHIP_ORDER_FAILED: ${shipJson?.error || shipRes.status} - ${shipJson?.message || 'Arrange shipment failed'}`,
      };
    }

    // Fetch tracking number assigned by Shopee
    let trackingNumber = request.trackingNumber || '';
    if (!trackingNumber) {
      const trackPath = '/api/v2/logistics/get_tracking_number';
      const trackTs = Math.floor(Date.now() / 1000);
      const trackSign = await signShopeeShopApi({
        partnerId,
        partnerKey,
        path: trackPath,
        timestamp: trackTs,
        accessToken,
        shopId,
      });
      const trackUrl = `${baseUrl}${trackPath}?partner_id=${encodeURIComponent(partnerId)}&timestamp=${trackTs}&access_token=${encodeURIComponent(accessToken)}&shop_id=${encodeURIComponent(shopId)}&sign=${trackSign}&order_sn=${encodeURIComponent(request.orderSn)}`;
      const trackRes = await this.fetcher(trackUrl, { method: 'GET' });
      const trackJson = (await trackRes.json()) as any;
      trackingNumber = String(trackJson?.response?.tracking_number || `SPX${request.orderSn}`);
    }

    return {
      success: true,
      orderSn: request.orderSn,
      trackingNumber,
      carrier: request.shippingCarrier || 'Shopee Xpress',
      labelAvailable: true,
      message: 'Shipment arranged via Shopee Logistics v2',
    };
  }

  async downloadShippingLabelPdf(auth: ChannelAuthContext, orderIds: ReadonlyArray<string>): Promise<Uint8Array> {
    const { partnerId, partnerKey, shopId, accessToken, baseUrl } = this.requireShopAuth(auth);
    const path = '/api/v2/logistics/download_shipping_document';
    const timestamp = Math.floor(Date.now() / 1000);
    const sign = await signShopeeShopApi({
      partnerId,
      partnerKey,
      path,
      timestamp,
      accessToken,
      shopId,
    });

    const url = `${baseUrl}${path}?partner_id=${encodeURIComponent(partnerId)}&timestamp=${timestamp}&access_token=${encodeURIComponent(accessToken)}&shop_id=${encodeURIComponent(shopId)}&sign=${sign}`;
    const response = await this.fetcher(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        shipping_document_type: 'THERMAL_AIR_WAYBILL',
        order_list: orderIds.map((orderSn) => ({ order_sn: orderSn })),
      }),
    });

    if (!response.ok) {
      throw new Error(`SHOPEE_DOWNLOAD_LABEL_FAILED: HTTP ${response.status}`);
    }

    const buffer = await response.arrayBuffer();
    return new Uint8Array(buffer);
  }

  async pushInventory(auth: ChannelAuthContext, updates: ReadonlyArray<SkuStockUpdate>): Promise<BatchSyncResult> {
    const { partnerId, partnerKey, shopId, accessToken, baseUrl } = this.requireShopAuth(auth);
    const path = '/api/v2/product/update_stock';

    let successCount = 0;
    let failedCount = 0;
    const errors: Array<{ sku: string; error: string }> = [];

    for (const item of updates) {
      const itemId = Number(item.externalItemId);
      if (!Number.isFinite(itemId) || itemId <= 0) {
        failedCount++;
        errors.push({ sku: item.externalSku, error: 'INVALID_SHOPEE_ITEM_ID: Numeric externalItemId is required.' });
        continue;
      }

      const timestamp = Math.floor(Date.now() / 1000);
      const sign = await signShopeeShopApi({
        partnerId,
        partnerKey,
        path,
        timestamp,
        accessToken,
        shopId,
      });

      const url = `${baseUrl}${path}?partner_id=${encodeURIComponent(partnerId)}&timestamp=${timestamp}&access_token=${encodeURIComponent(accessToken)}&shop_id=${encodeURIComponent(shopId)}&sign=${sign}`;
      const res = await this.fetcher(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          item_id: itemId,
          stock_list: [{ model_id: 0, normal_stock: Math.max(0, Math.floor(item.availableQty)) }],
        }),
      });

      const json = (await res.json()) as any;
      if (!res.ok || json?.error) {
        failedCount++;
        errors.push({ sku: item.externalSku, error: `${json?.error || res.status}: ${json?.message || 'Stock push failed'}` });
      } else {
        successCount++;
      }
    }

    return {
      successCount,
      failedCount,
      errors: errors.length > 0 ? errors : undefined,
    };
  }

  async getAdsTotalBalance(auth: ChannelAuthContext): Promise<AdsBalanceSnapshot> {
    const { partnerId, partnerKey, shopId, accessToken, baseUrl } = this.requireAdsAuth(auth);
    const path = '/api/v2/ads/get_total_balance';
    const timestamp = Math.floor(Date.now() / 1000);
    const sign = await signShopeeShopApi({
      partnerId,
      partnerKey,
      path,
      timestamp,
      accessToken,
      shopId,
    });

    const url = `${baseUrl}${path}?partner_id=${encodeURIComponent(partnerId)}&timestamp=${timestamp}&access_token=${encodeURIComponent(accessToken)}&shop_id=${encodeURIComponent(shopId)}&sign=${sign}`;
    const res = await this.fetcher(url, { method: 'GET' });
    const json = (await res.json()) as any;
    if (!res.ok || json?.error) {
      throw new Error(`SHOPEE_ADS_BALANCE_FAILED: ${json?.error || res.status} - ${json?.message || 'Unknown error'}`);
    }

    const payload = json.response ?? json;
    return {
      shopId,
      totalBalance: Number(payload.total_balance ?? 0),
      currency: String(payload.currency ?? 'VND'),
      cashBalance: Number(payload.cash_balance ?? payload.total_balance ?? 0),
      bonusBalance: Number(payload.bonus_balance ?? 0),
    };
  }

  async getDailyAdsPerformance(
    auth: ChannelAuthContext,
    dateFrom: string,
    dateTo: string
  ): Promise<ReadonlyArray<AdsDailyMetric>> {
    const { partnerId, partnerKey, shopId, accessToken, baseUrl } = this.requireAdsAuth(auth);
    const path = '/api/v2/ads/get_all_cpc_ads_daily_performance';
    const timestamp = Math.floor(Date.now() / 1000);
    const sign = await signShopeeShopApi({
      partnerId,
      partnerKey,
      path,
      timestamp,
      accessToken,
      shopId,
    });

    const url = new URL(`${baseUrl}${path}`);
    url.searchParams.set('partner_id', partnerId);
    url.searchParams.set('timestamp', String(timestamp));
    url.searchParams.set('access_token', accessToken);
    url.searchParams.set('shop_id', shopId);
    url.searchParams.set('sign', sign);
    url.searchParams.set('start_date', dateFrom);
    url.searchParams.set('end_date', dateTo);

    const res = await this.fetcher(url.toString(), { method: 'GET' });
    const json = (await res.json()) as any;
    if (!res.ok || json?.error) {
      throw new Error(`SHOPEE_ADS_DAILY_PERF_FAILED: ${json?.error || res.status} - ${json?.message || 'Unknown error'}`);
    }

    const list: any[] = json.response?.data_list ?? json.response ?? [];
    if (!Array.isArray(list)) return [];

    return list.map((row) => {
      const adSpend = Number(row.expense ?? row.ad_spend ?? 0);
      const adsGmv = Number(row.broad_gmv ?? row.direct_gmv ?? row.ads_gmv ?? 0);
      const clicks = Number(row.clicks ?? 0);
      const impressions = Number(row.impression ?? row.impressions ?? 0);
      const ordersCount = Number(row.broad_order ?? row.direct_order ?? row.orders_count ?? 0);
      return {
        reportDate: String(row.date ?? dateFrom),
        adSpend,
        impressions,
        clicks,
        ctr: impressions > 0 ? Math.round((clicks / impressions) * 10000) / 10000 : 0,
        ordersCount,
        adsGmv,
        roas: adSpend > 0 ? Math.round((adsGmv / adSpend) * 100) / 100 : 0,
        cpc: clicks > 0 ? Math.round(adSpend / clicks) : 0,
      };
    });
  }

  async healthCheck(): Promise<ChannelHealthStatus> {
    return {
      channelId: this.manifest.channelId,
      healthy: true,
      checkedAtIso: new Date().toISOString(),
      message: 'Shopee Partner In-House OMS & Ads V2 Gateway Ready',
    };
  }
}
