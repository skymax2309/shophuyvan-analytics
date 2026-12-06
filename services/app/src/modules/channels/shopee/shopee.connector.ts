/**
 * Shopee Marketplace Channel Connector (Rule 21.9 / In-House App: chihuy1984)
 * Live Partner ID: 2032909 • Ads Partner ID: 2034206
 * Executes real signed HTTPS calls to Shopee Open Platform V2.
 */

import { catalogProviderId, catalogOptionalText, catalogNonnegativeNumber, catalogImageUrl, catalogPageOffset } from '../../../../../../packages/contracts/channel-connector.contract.ts';
import type {
  IChannelConnector,
  CatalogVariant,
  NormalizedProductPage,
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
} from '../../../../../../packages/contracts/channel-connector.contract.ts';
import {
  signShopeeShopApi,
  signShopeePublicApi,
  verifyShopeeWebhookSignature,
} from './shopee.signer.ts';
import {
  parseAuthoritativeProviderTimestampMs,
  toAuthoritativeIsoString,
} from '../provider-timestamp.util.ts';
import {
  isGenuineCarrierTracking,
  normalizeOrderPaymentMetadata,
  sanitizePackageNumber,
  sanitizeTrackingNumber,
  type CanonicalPaymentStatus,
} from '../../orders/order-metadata.util.ts';

const FIFTEEN_DAYS_SEC = 15 * 24 * 60 * 60;
const SHOPEE_DETAIL_BATCH_SIZE = 50;
const MAX_SHOPEE_TRACKING_HYDRATION_PER_PAGE = 25;

export interface ShopeeOrderPackageSummary {
  readonly packageNumber: string;
  readonly trackingNumber?: string;
  readonly shippingCarrier?: string;
}

export interface ShopeeTrackingLookupResult {
  readonly ok: boolean;
  readonly orderSn: string;
  readonly packageNumber?: string;
  readonly trackingNumber?: string;
  readonly firstMileTrackingNumber?: string;
  readonly errorCode?: string;
  readonly errorMessage?: string;
  readonly httpStatus?: number;
  readonly rateLimited?: boolean;
}

export interface ShopeeTrackingInfoEntry {
  readonly update_time: number;
  readonly description: string;
  readonly logistics_status?: string;
  readonly current_location?: string;
}

export interface ShopeeTrackingInfoResult {
  readonly ok: boolean;
  readonly orderSn: string;
  readonly packageNumber?: string;
  readonly logisticsStatus?: string;
  readonly trackingInfo: ReadonlyArray<ShopeeTrackingInfoEntry>;
  readonly errorCode?: string;
  readonly errorMessage?: string;
  readonly httpStatus?: number;
  readonly rateLimited?: boolean;
}

export interface ShopeeReturnLineItem {
  readonly sku: string;
  readonly itemName: string;
  readonly quantity: number;
  readonly unitPrice: number;
  readonly imageUrl?: string;
  readonly marketplaceItemId?: string;
  readonly marketplaceVariantId?: string;
}

export interface ShopeeReturnSummary {
  readonly returnSn: string;
  readonly orderSn: string;
  readonly status: string;
  readonly reason?: string;
  readonly textReason?: string;
  readonly refundAmount?: number;
  readonly trackingNumber?: string;
  readonly buyerName?: string;
  readonly items?: ReadonlyArray<ShopeeReturnLineItem>;
  readonly createTimeMs: number | null;
  readonly updateTimeMs: number | null;
}

export interface ShopeeReturnListResult {
  readonly ok: boolean;
  readonly items: ReadonlyArray<ShopeeReturnSummary>;
  readonly permissionMissing?: boolean;
  readonly subrequestBudgetExhausted?: boolean;
  readonly errorCode?: string;
  readonly errorMessage?: string;
}

export interface ShopeeOrderTimestampDetail {
  readonly orderSn: string;
  readonly createTimeMs: number | null;
  readonly updateTimeMs: number | null;
  readonly status: string;
  readonly totalAmount?: number;
  readonly packageNumber?: string;
  readonly packages?: ReadonlyArray<ShopeeOrderPackageSummary>;
  readonly shippingCarrier?: string;
  readonly paymentMethod?: string;
  readonly paymentMethodRaw?: string;
  readonly paymentStatus?: CanonicalPaymentStatus;
  readonly payTimeMs?: number | null;
  readonly codFlag?: boolean;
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
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(fetcher?: typeof fetch, sleep?: (ms: number) => Promise<void>) {
    this.fetcher = fetcher ?? ((input, init) => globalThis.fetch(input, init));
    this.sleep = sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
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
      'https://huyvan-worker-api.nghiemchihuy.workers.dev/api/webhooks/shopee',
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

  /** One bounded, signed, read-only page of active listings; no D1 or stock mutation. */
  async fetchProducts(auth: ChannelAuthContext, cursor?: string): Promise<NormalizedProductPage> {
    const { partnerId, partnerKey, shopId, accessToken, baseUrl } = this.requireShopAuth(auth);
    if (auth.channelId !== 'shopee' || auth.credentials.channelId !== 'shopee' || !shopId || auth.shopId !== shopId) throw new Error('CATALOG_SHOP_MISMATCH');
    const offset = catalogPageOffset(cursor);
    const pageSize = 10; // cap detail hydration at 10 model requests per page
    const read = async (path: string, params: Record<string, string>) => {
      const timestamp = Math.floor(Date.now() / 1000);
      const sign = await signShopeeShopApi({partnerId, partnerKey, path, timestamp, accessToken, shopId});
      const url = new URL(baseUrl + path);
      for (const [key, value] of Object.entries({partner_id:partnerId,timestamp:String(timestamp),access_token:accessToken,shop_id:shopId,sign,...params})) {
        url.searchParams.set(key,value);
      }
      const response = await this.fetcher(url.toString(), {method:'GET'});
      if (!response.ok) throw new Error('SHOPEE_CATALOG_HTTP_' + response.status);
      const payload = await response.json().catch(() => null) as any;
      if (!payload || typeof payload !== 'object') throw new Error('SHOPEE_CATALOG_PROVIDER_ERROR');
      if (payload.error) {
        const errToken = String(payload.error).toLowerCase();
        if (errToken.includes('rate_limit') || errToken.includes('too_many_request')) {
          throw new Error('SHOPEE_CATALOG_RATE_LIMITED');
        }
        if (errToken.includes('auth') || errToken.includes('token') || errToken.includes('permission') || errToken.includes('forbidden')) {
          throw new Error('SHOPEE_CATALOG_AUTH_ERROR');
        }
        throw new Error('SHOPEE_CATALOG_PROVIDER_ERROR');
      }
      if (!payload.response || typeof payload.response !== 'object') throw new Error('SHOPEE_CATALOG_PROVIDER_ERROR');
      return payload.response;
    };
    const list = await read('/api/v2/product/get_item_list',{offset:String(offset),page_size:String(pageSize),item_status:'NORMAL'});
    if (!Array.isArray(list.item) || list.item.length > pageSize || typeof list.has_next_page !== 'boolean') throw new Error('SHOPEE_CATALOG_PAGE_INVALID');
    const ids = list.item.map((item:any)=>catalogProviderId(item.item_id)) as string[];
    if (new Set(ids).size !== ids.length || (list.has_next_page && !ids.length)) throw new Error('SHOPEE_CATALOG_PAGE_INVALID');
    const nextOffset = list.has_next_page ? catalogNonnegativeNumber(list.next_offset,true) : null;
    if (list.has_next_page && (nextOffset === null || nextOffset <= offset)) throw new Error('SHOPEE_CATALOG_CURSOR_STALLED');
    const resolveTierImageUrl = (model: any, tierVariations: unknown): string | undefined => {
      const direct =
        catalogImageUrl(model?.image?.image_url_list?.[0]) ??
        catalogImageUrl(model?.image?.image_url) ??
        catalogImageUrl(model?.image_url);
      if (direct) return direct;
      if (!Array.isArray(tierVariations) || !Array.isArray(model?.tier_index)) return undefined;
      for (let tierIdx = 0; tierIdx < model.tier_index.length; tierIdx++) {
        const optIdx = model.tier_index[tierIdx];
        if (typeof optIdx !== 'number' || !Number.isInteger(optIdx) || optIdx < 0) continue;
        const opt = tierVariations[tierIdx]?.option_list?.[optIdx];
        const tierImg =
          catalogImageUrl(opt?.image?.image_url) ??
          catalogImageUrl(opt?.image?.image_url_list?.[0]);
        if (tierImg) return tierImg;
      }
      return undefined;
    };
    const products: CatalogVariant[] = [];
    if (ids.length) {
      const base = await read('/api/v2/product/get_item_base_info',{item_id_list:ids.join(',')});
      if (!Array.isArray(base.item_list) || base.item_list.length !== ids.length) throw new Error('SHOPEE_CATALOG_DETAIL_INCOMPLETE');
      const byId = new Map<string,any>();
      for (const item of base.item_list) {
        const id = catalogProviderId(item.item_id);
        if (!ids.includes(id) || byId.has(id)) throw new Error('SHOPEE_CATALOG_DETAIL_MISMATCH');
        byId.set(id,item);
      }
      for (const id of ids) {
        const item = byId.get(id);
        const title = catalogOptionalText(item.item_name);
        if (!title) throw new Error('SHOPEE_CATALOG_TITLE_MISSING');
        const itemImageUrl = catalogImageUrl(item.image?.image_url_list?.[0]);
        const add = (variant: any, variantId: string, sku: unknown, variantName: unknown, variantImageUrl?: string) => {
          const resolvedImage = variantImageUrl ?? itemImageUrl;
          products.push({externalItemId:id,externalVariantId:variantId,externalSku:catalogOptionalText(sku),
            title,variantName:catalogOptionalText(variantName),price:catalogNonnegativeNumber(variant.price_info?.[0]?.current_price),
            stockQuantity:catalogNonnegativeNumber(variant.stock_info_v2?.summary_info?.total_available_stock,true),
            stockSource:'SHOPEE_AVAILABLE',status:catalogOptionalText(item.item_status),
            ...(resolvedImage ? {imageUrl:resolvedImage} : {}),
            ...(itemImageUrl ? {itemImageUrl} : {})});
          if (products.length > 500) throw new Error('SHOPEE_CATALOG_VARIANT_LIMIT');
        };
        if (item.has_model === false) {
          add(item,'0',item.item_sku,null,itemImageUrl);
        } else {
          const detail = await read('/api/v2/product/get_model_list',{item_id:id});
          if (!Array.isArray(detail.model) || !detail.model.length) throw new Error('SHOPEE_CATALOG_MODELS_INCOMPLETE');
          const seen = new Set<string>();
          for (const model of detail.model) {
            const variantId = catalogProviderId(model.model_id);
            if (seen.has(variantId)) throw new Error('SHOPEE_CATALOG_DUPLICATE_VARIANT');
            seen.add(variantId);
            const variantImage = resolveTierImageUrl(model, detail.tier_variation);
            add(model,variantId,model.model_sku,model.model_name,variantImage);
          }
        }
      }
    }
    return {channelId:'shopee',shopId,products,hasMore:list.has_next_page,
      ...(nextOffset === null ? {} : {nextCursor:String(nextOffset)})};
  }

  async fetchOrders(auth: ChannelAuthContext, filter: OrderFetchFilter): Promise<NormalizedOrderPage> {
    const { partnerId, partnerKey, shopId, accessToken, baseUrl } = this.requireShopAuth(auth);
    const nowSec = Math.floor(Date.now() / 1000);
    const parsedUntilSec = filter.untilIso ? Math.floor(new Date(filter.untilIso).getTime() / 1000) : NaN;
    const timeTo = Number.isFinite(parsedUntilSec) && parsedUntilSec > 0 ? Math.min(nowSec, parsedUntilSec) : nowSec;
    const requestedFromSec = filter.sinceIso
      ? Math.floor(new Date(filter.sinceIso).getTime() / 1000)
      : timeTo - 3 * 24 * 60 * 60;
    const validFromSec = Number.isFinite(requestedFromSec) ? requestedFromSec : timeTo - 3 * 24 * 60 * 60;
    const timeFrom = Math.max(timeTo - FIFTEEN_DAYS_SEC + 60, validFromSec);
    if (timeFrom >= timeTo) {
      return { orders: [], hasMore: false, upstreamSubrequestsUsed: 0 };
    }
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
    const timeRangeField = filter.timeRangeField === 'create_time' ? 'create_time' : 'update_time';
    listUrl.searchParams.set('time_range_field', timeRangeField);
    listUrl.searchParams.set('time_from', String(timeFrom));
    listUrl.searchParams.set('time_to', String(timeTo));
    listUrl.searchParams.set('page_size', String(pageSize));
    if (filter.cursor) {
      listUrl.searchParams.set('cursor', filter.cursor);
    }
    if (filter.status) {
      listUrl.searchParams.set('order_status', filter.status);
    }

    const listRes = await this.fetcher(listUrl.toString(), { method: 'GET' });
    let subrequestsUsed = 1;
    const listJson = (await listRes.json()) as any;
    if (!listRes.ok || listJson?.error) {
      throw new Error(`SHOPEE_FETCH_ORDER_LIST_FAILED: ${listJson?.error || listRes.status} - ${listJson?.message || 'Unknown error'}`);
    }

    const orderList: Array<{ order_sn: string }> = listJson.response?.order_list ?? [];
    const nextCursor: string | undefined = listJson.response?.next_cursor || undefined;
    const hasMore = Boolean(listJson.response?.more);

    if (orderList.length === 0) {
      return { orders: [], nextCursor, hasMore, upstreamSubrequestsUsed: subrequestsUsed };
    }

    // Step 2: Hydrate order details in chunks of 50 per Shopee spec
    const detailPath = '/api/v2/order/get_order_detail';
    const rawOrders: any[] = [];
    for (let i = 0; i < orderList.length; i += SHOPEE_DETAIL_BATCH_SIZE) {
      const chunk = orderList.slice(i, i + SHOPEE_DETAIL_BATCH_SIZE);
      if (chunk.length === 0) continue;
      const detailTimestamp = Math.floor(Date.now() / 1000);
      const detailSign = await signShopeeShopApi({
        partnerId,
        partnerKey,
        path: detailPath,
        timestamp: detailTimestamp,
        accessToken,
        shopId,
      });

      const orderSnBatch = chunk.map((o) => o.order_sn).join(',');
      const detailUrl = new URL(`${baseUrl}${detailPath}`);
      detailUrl.searchParams.set('partner_id', partnerId);
      detailUrl.searchParams.set('timestamp', String(detailTimestamp));
      detailUrl.searchParams.set('access_token', accessToken);
      detailUrl.searchParams.set('shop_id', shopId);
      detailUrl.searchParams.set('sign', detailSign);
      detailUrl.searchParams.set('order_sn_list', orderSnBatch);
      detailUrl.searchParams.set(
        'response_optional_fields',
        'buyer_username,item_list,package_list,shipping_carrier,total_amount,currency,payment_method,pay_time'
      );

      subrequestsUsed++;
      const detailRes = await this.fetcher(detailUrl.toString(), { method: 'GET' });
      const detailJson = (await detailRes.json()) as any;
      if (!detailRes.ok || detailJson?.error) {
        throw new Error(`SHOPEE_FETCH_ORDER_DETAIL_FAILED: ${detailJson?.error || detailRes.status} - ${detailJson?.message || 'Unknown error'}`);
      }

      const chunkOrders: any[] = detailJson.response?.order_list ?? [];
      rawOrders.push(...chunkOrders);
    }
    const existingTrackingMap = filter.existingTrackingByOrderSn ?? {};
    const requestedTrackingLimit =
      typeof filter.maxTrackingLookups === 'number' && Number.isInteger(filter.maxTrackingLookups) && filter.maxTrackingLookups >= 0
        ? Math.min(MAX_SHOPEE_TRACKING_HYDRATION_PER_PAGE, filter.maxTrackingLookups)
        : MAX_SHOPEE_TRACKING_HYDRATION_PER_PAGE;
    let trackingLookupBudget = requestedTrackingLimit;
    const TRACKING_ELIGIBLE_STATUSES = new Set([
      'READY_TO_SHIP',
      'PROCESSED',
      'SHIPPED',
      'COMPLETED',
      'TO_CONFIRM_RECEIVE',
      'TO_RETURN',
    ]);

    const normalizedOrders: ExternalOrderPayload[] = [];
    for (const o of rawOrders) {
      const orderSn = String(o.order_sn ?? '').trim();
      if (!orderSn) continue;
      const statusUpper = String(o.order_status ?? 'READY_TO_SHIP').trim().toUpperCase();
      const rawPkgList: any[] = Array.isArray(o.package_list) ? o.package_list : [];
      const uniquePkgNums = Array.from(
        new Set(
          rawPkgList
            .map((pkg) => sanitizePackageNumber(pkg?.package_number))
            .filter((v): v is string => Boolean(v)),
        ),
      );
      const primaryPackageNumber = uniquePkgNums[0];
      const cachedTracking = sanitizeTrackingNumber(existingTrackingMap[orderSn], orderSn);
      const packageTargets = uniquePkgNums.length > 0 ? uniquePkgNums : [''];

      let trackingNumber: string | undefined;
      const packages: Array<{
        readonly packageNumber: string;
        readonly trackingNumber?: string;
        readonly shippingCarrier?: string;
      }> = [];

      const shouldLookupTracking =
        filter.skipUnarrangedReadyToShipTracking === true
          ? uniquePkgNums.length > 0 || (TRACKING_ELIGIBLE_STATUSES.has(statusUpper) && statusUpper !== 'READY_TO_SHIP')
          : uniquePkgNums.length > 0 || TRACKING_ELIGIBLE_STATUSES.has(statusUpper);

      if (uniquePkgNums.length <= 1 && cachedTracking && isGenuineCarrierTracking(cachedTracking, orderSn)) {
        trackingNumber = cachedTracking;
        if (primaryPackageNumber) {
          const pkgCarrier = rawPkgList[0]?.shipping_carrier ? String(rawPkgList[0].shipping_carrier).trim() : undefined;
          packages.push({
            packageNumber: primaryPackageNumber,
            trackingNumber: cachedTracking,
            ...(pkgCarrier || o.shipping_carrier
              ? { shippingCarrier: pkgCarrier || String(o.shipping_carrier).trim() }
              : {}),
          });
        }
      } else if (trackingLookupBudget > 0 && shouldLookupTracking) {
        const realTrackings: string[] = [];
        for (let idx = 0; idx < packageTargets.length; idx++) {
          if (trackingLookupBudget <= 0) break;
          const pkgNum = packageTargets[idx] || undefined;
          trackingLookupBudget--;
          subrequestsUsed++;
          let lookup = await this.getTrackingNumber(auth, orderSn, pkgNum);
          if (!lookup.ok && pkgNum && uniquePkgNums.length === 1 && lookup.errorCode === 'error_param' && trackingLookupBudget > 0) {
            trackingLookupBudget--;
            subrequestsUsed++;
            lookup = await this.getTrackingNumber(auth, orderSn);
          }
          if (lookup.trackingNumber && !realTrackings.includes(lookup.trackingNumber)) {
            realTrackings.push(lookup.trackingNumber);
          }
          if (pkgNum) {
            const rawPkg = rawPkgList.find((p) => sanitizePackageNumber(p?.package_number) === pkgNum);
            const pkgCarrier = rawPkg?.shipping_carrier
              ? String(rawPkg.shipping_carrier).trim()
              : (o.shipping_carrier ? String(o.shipping_carrier).trim() : undefined);
            packages.push({
              packageNumber: pkgNum,
              ...(lookup.trackingNumber ? { trackingNumber: lookup.trackingNumber } : {}),
              ...(pkgCarrier ? { shippingCarrier: pkgCarrier } : {}),
            });
          }
        }
        trackingNumber = realTrackings.length > 0 ? realTrackings.join(', ') : undefined;
      } else if (primaryPackageNumber) {
        for (const pkgNum of uniquePkgNums) {
          const rawPkg = rawPkgList.find((p) => sanitizePackageNumber(p?.package_number) === pkgNum);
          const pkgCarrier = rawPkg?.shipping_carrier
            ? String(rawPkg.shipping_carrier).trim()
            : (o.shipping_carrier ? String(o.shipping_carrier).trim() : undefined);
          packages.push({
            packageNumber: pkgNum,
            ...(pkgCarrier ? { shippingCarrier: pkgCarrier } : {}),
          });
        }
      }

      const payment = normalizeOrderPaymentMetadata({
        paymentMethodRaw: o.payment_method,
        codFlag: typeof o.cod === 'boolean' ? o.cod : null,
        payTimeRaw: o.pay_time,
        orderStatus: statusUpper,
      });
      const payTimeIso = toAuthoritativeIsoString(o.pay_time);
      const shipByDateIso = toAuthoritativeIsoString(
        o.ship_by_date ?? rawPkgList[0]?.package_ship_by_date
      );

      normalizedOrders.push({
        externalOrderId: orderSn,
        channelId: 'shopee',
        shopId,
        status: statusUpper,
        currency: String(o.currency ?? 'VND'),
        totalAmount: Number(o.total_amount ?? 0),
        buyerName: o.buyer_username ? String(o.buyer_username) : undefined,
        trackingNumber,
        ...(primaryPackageNumber ? { packageNumber: primaryPackageNumber } : {}),
        ...(packages.length > 0 ? { packages } : {}),
        shippingCarrier: o.shipping_carrier ? String(o.shipping_carrier).trim() : undefined,
        ...(payment.paymentMethod ? { paymentMethod: payment.paymentMethod } : {}),
        ...(payment.paymentMethodRaw ? { paymentMethodRaw: payment.paymentMethodRaw } : {}),
        ...(payment.paymentStatus ? { paymentStatus: payment.paymentStatus } : {}),
        ...(payTimeIso ? { payTimeIso } : {}),
        ...(shipByDateIso ? { shipByDateIso } : {}),
        createdAtIso: toAuthoritativeIsoString(o.create_time),
        updatedAtIso: toAuthoritativeIsoString(o.update_time),
        items: Array.isArray(o.item_list)
          ? o.item_list.map((it: any) => {
              const rawModelId = it.model_id;
              const externalVariantId =
                rawModelId !== undefined && rawModelId !== null && String(rawModelId).trim() !== ''
                  ? String(rawModelId).trim()
                  : undefined;
              return {
                externalItemId: String(it.item_id ?? ''),
                ...(externalVariantId ? { externalVariantId } : {}),
                externalSku: String(it.model_sku || it.item_sku || it.item_id),
                itemName: String(it.item_name ?? 'Shopee Item'),
                quantity: Number(it.model_quantity_purchased ?? 1),
                unitPrice: Number(it.model_discounted_price ?? it.model_original_price ?? 0),
                imageUrl: it.image_info?.image_url ? String(it.image_info.image_url) : undefined,
              };
            })
          : [],
      });
    }

    return {
      orders: normalizedOrders,
      nextCursor,
      hasMore,
      upstreamSubrequestsUsed: subrequestsUsed,
    };
  }

  /**
   * Read-only official Shopee V2 `v2.logistics.get_tracking_number` lookup.
   * Rejects Shopee internal `OFG...` package numbers and synthetic `SPX<order_sn>` placeholders.
   */
  async getTrackingNumber(
    auth: ChannelAuthContext,
    orderSn: string,
    packageNumber?: string
  ): Promise<ShopeeTrackingLookupResult> {
    const cleanOrderSn = String(orderSn || '').trim();
    const cleanPackageNumber = sanitizePackageNumber(packageNumber);
    if (!cleanOrderSn) {
      return {
        ok: false,
        orderSn: '',
        ...(cleanPackageNumber ? { packageNumber: cleanPackageNumber } : {}),
        errorCode: 'INVALID_ORDER_SN',
        errorMessage: 'order_sn is required',
      };
    }

    const { partnerId, partnerKey, shopId, accessToken, baseUrl } = this.requireShopAuth(auth);
    const trackPath = '/api/v2/logistics/get_tracking_number';
    const maxRetries = 2;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const trackTs = Math.floor(Date.now() / 1000);
      const trackSign = await signShopeeShopApi({
        partnerId,
        partnerKey,
        path: trackPath,
        timestamp: trackTs,
        accessToken,
        shopId,
      });

      const trackUrl = new URL(`${baseUrl}${trackPath}`);
      trackUrl.searchParams.set('partner_id', partnerId);
      trackUrl.searchParams.set('timestamp', String(trackTs));
      trackUrl.searchParams.set('access_token', accessToken);
      trackUrl.searchParams.set('shop_id', shopId);
      trackUrl.searchParams.set('sign', trackSign);
      trackUrl.searchParams.set('order_sn', cleanOrderSn);
      if (cleanPackageNumber) {
        trackUrl.searchParams.set('package_number', cleanPackageNumber);
      }

      const trackRes = await this.fetcher(trackUrl.toString(), { method: 'GET' });
      const trackJson = (await trackRes.json().catch(() => ({}))) as any;
      const errCode = String(trackJson?.error ?? '').trim();
      const errCodeLower = errCode.toLowerCase();
      const isRateLimited =
        trackRes.status === 429 ||
        errCodeLower === 'error_rate_limit' ||
        errCodeLower.includes('too_many_requests') ||
        errCodeLower.includes('rate_limit');

      if (isRateLimited && attempt < maxRetries) {
        await this.sleep(350 * (attempt + 1));
        continue;
      }

      if (!trackRes.ok || errCode) {
        return {
          ok: false,
          orderSn: cleanOrderSn,
          ...(cleanPackageNumber ? { packageNumber: cleanPackageNumber } : {}),
          errorCode: errCode || String(trackRes.status),
          errorMessage: String(trackJson?.message || `HTTP ${trackRes.status}`),
          httpStatus: trackRes.status,
          rateLimited: isRateLimited,
        };
      }

      const trackingNumber = sanitizeTrackingNumber(trackJson?.response?.tracking_number, cleanOrderSn);
      const firstMileTrackingNumber = sanitizeTrackingNumber(
        trackJson?.response?.first_mile_tracking_number,
        cleanOrderSn
      );
      return {
        ok: true,
        orderSn: cleanOrderSn,
        ...(cleanPackageNumber ? { packageNumber: cleanPackageNumber } : {}),
        ...(trackingNumber ? { trackingNumber } : {}),
        ...(firstMileTrackingNumber ? { firstMileTrackingNumber } : {}),
        httpStatus: trackRes.status,
      };
    }

    return {
      ok: false,
      orderSn: cleanOrderSn,
      ...(cleanPackageNumber ? { packageNumber: cleanPackageNumber } : {}),
      errorCode: 'RATE_LIMITED',
      errorMessage: 'Exceeded bounded retry attempts for get_tracking_number',
      httpStatus: 429,
      rateLimited: true,
    };
  }

  /**
   * Read-only official Shopee V2 `v2.logistics.get_tracking_info` endpoint.
   * Returns real carrier logistics milestones (NEVER calls `v2.logistics.ship_order`).
   */
  async getTrackingInfo(
    auth: ChannelAuthContext,
    orderSn: string,
    packageNumber?: string
  ): Promise<ShopeeTrackingInfoResult> {
    const cleanOrderSn = String(orderSn ?? '').trim();
    const cleanPackageNumber = sanitizePackageNumber(packageNumber);
    if (!cleanOrderSn) {
      return {
        ok: false,
        orderSn: '',
        trackingInfo: [],
        errorCode: 'INVALID_ORDER_SN',
        errorMessage: 'order_sn is required',
      };
    }

    try {
      const { partnerId, partnerKey, shopId, accessToken, baseUrl } = this.requireShopAuth(auth);
      const trackPath = '/api/v2/logistics/get_tracking_info';
      const maxRetries = 2;

      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        const trackTs = Math.floor(Date.now() / 1000);
        const trackSign = await signShopeeShopApi({
          partnerId,
          partnerKey,
          path: trackPath,
          timestamp: trackTs,
          accessToken,
          shopId,
        });

        const trackUrl = new URL(`${baseUrl}${trackPath}`);
        trackUrl.searchParams.set('partner_id', partnerId);
        trackUrl.searchParams.set('timestamp', String(trackTs));
        trackUrl.searchParams.set('access_token', accessToken);
        trackUrl.searchParams.set('shop_id', shopId);
        trackUrl.searchParams.set('sign', trackSign);
        trackUrl.searchParams.set('order_sn', cleanOrderSn);
        if (cleanPackageNumber) {
          trackUrl.searchParams.set('package_number', cleanPackageNumber);
        }

        const trackRes = await this.fetcher(trackUrl.toString(), { method: 'GET' });
        let trackJson: any = null;
        try {
          trackJson = await trackRes.json();
        } catch {
          return {
            ok: false,
            orderSn: cleanOrderSn,
            ...(cleanPackageNumber ? { packageNumber: cleanPackageNumber } : {}),
            trackingInfo: [],
            errorCode: 'INVALID_JSON_RESPONSE',
            errorMessage: `Shopee get_tracking_info returned invalid JSON body (HTTP ${trackRes.status})`,
            httpStatus: trackRes.status,
            rateLimited: trackRes.status === 429,
          };
        }
        if (!trackJson || typeof trackJson !== 'object' || Array.isArray(trackJson)) {
          return {
            ok: false,
            orderSn: cleanOrderSn,
            ...(cleanPackageNumber ? { packageNumber: cleanPackageNumber } : {}),
            trackingInfo: [],
            errorCode: 'INVALID_JSON_RESPONSE',
            errorMessage: `Shopee get_tracking_info returned non-object JSON payload (HTTP ${trackRes.status})`,
            httpStatus: trackRes.status,
            rateLimited: trackRes.status === 429,
          };
        }
        const errCode = String(trackJson?.error ?? '').trim();
        const errCodeLower = errCode.toLowerCase();
        const isRateLimited =
          trackRes.status === 429 ||
          errCodeLower === 'error_rate_limit' ||
          errCodeLower.includes('too_many_requests') ||
          errCodeLower.includes('rate_limit');

        if (isRateLimited && attempt < maxRetries) {
          await this.sleep(350 * (attempt + 1));
          continue;
        }

        if (!trackRes.ok || errCode) {
          return {
            ok: false,
            orderSn: cleanOrderSn,
            ...(cleanPackageNumber ? { packageNumber: cleanPackageNumber } : {}),
            trackingInfo: [],
            errorCode: errCode || String(trackRes.status),
            errorMessage: String(trackJson?.message || `HTTP ${trackRes.status}`),
            httpStatus: trackRes.status,
            rateLimited: isRateLimited,
          };
        }

        const rawList = Array.isArray(trackJson?.response?.tracking_info)
          ? trackJson.response.tracking_info
          : Array.isArray(trackJson?.response?.tracking_info_list)
            ? trackJson.response.tracking_info_list
            : [];
        const trackingInfo: ShopeeTrackingInfoEntry[] = rawList.map((entry: any) => ({
          update_time: Number(entry?.update_time ?? entry?.timestamp ?? 0),
          description: String(entry?.description ?? entry?.message ?? '').trim(),
          ...(entry?.logistics_status !== undefined ? { logistics_status: String(entry.logistics_status).trim() } : {}),
          ...(entry?.current_location !== undefined ? { current_location: String(entry.current_location).trim() } : {}),
        }));

        return {
          ok: true,
          orderSn: cleanOrderSn,
          ...(cleanPackageNumber ? { packageNumber: cleanPackageNumber } : {}),
          ...(trackJson?.response?.logistics_status
            ? { logisticsStatus: String(trackJson.response.logistics_status).trim() }
            : {}),
          trackingInfo,
          httpStatus: trackRes.status,
        };
      }

      return {
        ok: false,
        orderSn: cleanOrderSn,
        ...(cleanPackageNumber ? { packageNumber: cleanPackageNumber } : {}),
        trackingInfo: [],
        errorCode: 'RATE_LIMITED',
        errorMessage: 'Exceeded bounded retry attempts for get_tracking_info',
        httpStatus: 429,
        rateLimited: true,
      };
    } catch (err: any) {
      return {
        ok: false,
        orderSn: cleanOrderSn,
        ...(cleanPackageNumber ? { packageNumber: cleanPackageNumber } : {}),
        trackingInfo: [],
        errorCode: 'SHOPEE_TRACKING_INFO_ERROR',
        errorMessage: String(err?.message || 'Shopee tracking lookup failed'),
      };
    }
  }

  /**
   * Read-only official Shopee V2 `v2.order.get_order_detail` lookup by order_sn list
   * for source creation timestamp & metadata reconciliation (`<= 50` per Shopee spec).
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
        'order_status,total_amount,currency,package_list,shipping_carrier,payment_method,pay_time'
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
        const statusUpper = String(o?.order_status ?? '').trim().toUpperCase();
        const rawPkgList: any[] = Array.isArray(o?.package_list) ? o.package_list : [];
        const packages: ShopeeOrderPackageSummary[] = rawPkgList
          .map((pkg): ShopeeOrderPackageSummary | null => {
            const pkgNum = sanitizePackageNumber(pkg?.package_number);
            if (!pkgNum) return null;
            const pkgCarrier = pkg?.shipping_carrier
              ? String(pkg.shipping_carrier).trim()
              : (o?.shipping_carrier ? String(o.shipping_carrier).trim() : undefined);
            return {
              packageNumber: pkgNum,
              ...(pkgCarrier ? { shippingCarrier: pkgCarrier } : {}),
            };
          })
          .filter((p): p is ShopeeOrderPackageSummary => p !== null);
        const payment = normalizeOrderPaymentMetadata({
          paymentMethodRaw: o?.payment_method,
          codFlag: typeof o?.cod === 'boolean' ? o.cod : null,
          payTimeRaw: o?.pay_time,
          orderStatus: statusUpper,
        });
        const payTimeMs = parseAuthoritativeProviderTimestampMs(o?.pay_time);
        const carrier = o?.shipping_carrier ? String(o.shipping_carrier).trim() : undefined;

        results.push({
          orderSn: sn,
          createTimeMs: parseAuthoritativeProviderTimestampMs(o?.create_time),
          updateTimeMs: parseAuthoritativeProviderTimestampMs(o?.update_time),
          status: statusUpper,
          ...(Number.isFinite(rawAmt) ? { totalAmount: rawAmt } : {}),
          ...(packages[0]?.packageNumber ? { packageNumber: packages[0].packageNumber } : {}),
          ...(packages.length > 0 ? { packages } : {}),
          ...(carrier ? { shippingCarrier: carrier } : {}),
          ...(payment.paymentMethod ? { paymentMethod: payment.paymentMethod } : {}),
          ...(payment.paymentMethodRaw ? { paymentMethodRaw: payment.paymentMethodRaw } : {}),
          ...(payment.paymentStatus ? { paymentStatus: payment.paymentStatus } : {}),
          ...(payTimeMs !== null ? { payTimeMs } : {}),
          ...(typeof o?.cod === 'boolean' ? { codFlag: o.cod } : {}),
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
    const requestedTracking = sanitizeTrackingNumber(request.trackingNumber, request.orderSn) || '';
    if (!shipRes.ok || shipJson?.error) {
      return {
        success: false,
        orderSn: request.orderSn,
        trackingNumber: requestedTracking,
        carrier: request.shippingCarrier || 'Shopee Xpress',
        labelAvailable: false,
        message: `SHOPEE_SHIP_ORDER_FAILED: ${shipJson?.error || shipRes.status} - ${shipJson?.message || 'Arrange shipment failed'}`,
      };
    }

    // Fetch genuine carrier tracking number assigned by Shopee (never fabricate SPX+orderSn or keep OFG)
    let trackingNumber = requestedTracking;
    if (!trackingNumber) {
      const lookup = await this.getTrackingNumber(auth, request.orderSn);
      trackingNumber = lookup.trackingNumber || '';
    }

    return {
      success: true,
      orderSn: request.orderSn,
      trackingNumber,
      carrier: request.shippingCarrier || 'Shopee Xpress',
      labelAvailable: Boolean(trackingNumber),
      message: trackingNumber
        ? 'Shipment arranged via Shopee Logistics v2'
        : 'Shipment arranged via Shopee Logistics v2 (carrier tracking pending from Shopee)',
    };
  }

  async downloadShippingLabelPdf(
    auth: ChannelAuthContext,
    orderIds: ReadonlyArray<string | { readonly orderSn: string; readonly packageNumber?: string | null; readonly trackingNumber?: string | null }>
  ): Promise<Uint8Array> {
    const { partnerId, partnerKey, shopId, accessToken, baseUrl } = this.requireShopAuth(auth);
    const specs = orderIds
      .map((entry) =>
        typeof entry === 'string'
          ? { orderSn: entry.trim() }
          : {
              orderSn: String(entry.orderSn || '').trim(),
              ...(entry.packageNumber ? { packageNumber: String(entry.packageNumber).trim() } : {}),
              ...(entry.trackingNumber ? { trackingNumber: String(entry.trackingNumber).trim() } : {}),
            }
      )
      .filter((s) => Boolean(s.orderSn));

    if (specs.length === 0) {
      throw new Error('SHOPEE_DOWNLOAD_LABEL_FAILED: EMPTY_ORDER_LIST');
    }

    const buildSignedUrl = async (apiPath: string): Promise<string> => {
      const timestamp = Math.floor(Date.now() / 1000);
      const sign = await signShopeeShopApi({
        partnerId,
        partnerKey,
        path: apiPath,
        timestamp,
        accessToken,
        shopId,
      });
      return `${baseUrl}${apiPath}?partner_id=${encodeURIComponent(partnerId)}&timestamp=${timestamp}&access_token=${encodeURIComponent(accessToken)}&shop_id=${encodeURIComponent(shopId)}&sign=${sign}`;
    };

    const isPdfBytes = (bytes: Uint8Array): boolean =>
      bytes.length >= 4 &&
      bytes[0] === 0x25 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x44 &&
      bytes[3] === 0x46;

    const callDownload = async (): Promise<{ okPdf: boolean; bytes?: Uint8Array; errorMsg?: string }> => {
      const dlUrl = await buildSignedUrl('/api/v2/logistics/download_shipping_document');
      const response = await this.fetcher(dlUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          shipping_document_type: 'THERMAL_AIR_WAYBILL',
          order_list: specs.map((s) => ({
            order_sn: s.orderSn,
            ...(s.packageNumber ? { package_number: s.packageNumber } : {}),
          })),
        }),
      });

      if (!response.ok) {
        return { okPdf: false, errorMsg: `HTTP ${response.status}` };
      }
      const buffer = await response.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      if (isPdfBytes(bytes)) {
        return { okPdf: true, bytes };
      }
      try {
        const text = new TextDecoder().decode(bytes.slice(0, 1024));
        const parsed = JSON.parse(text) as { error?: string; message?: string };
        return {
          okPdf: false,
          errorMsg: parsed.message || parsed.error || 'SHOPEE_NON_PDF_RESPONSE',
        };
      } catch {
        return { okPdf: false, errorMsg: 'SHOPEE_NON_PDF_RESPONSE' };
      }
    };

    const firstAttempt = await callDownload();
    if (firstAttempt.okPdf && firstAttempt.bytes) {
      return firstAttempt.bytes;
    }

    // Per Shopee V2 Playbook: create_shipping_document -> get_shipping_document_result -> download_shipping_document
    const createUrl = await buildSignedUrl('/api/v2/logistics/create_shipping_document');
    const createResp = await this.fetcher(createUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        order_list: specs.map((s) => ({
          order_sn: s.orderSn,
          ...(s.packageNumber ? { package_number: s.packageNumber } : {}),
          ...(s.trackingNumber ? { tracking_number: s.trackingNumber } : {}),
          shipping_document_type: 'THERMAL_AIR_WAYBILL',
        })),
      }),
    });

    if (!createResp.ok) {
      throw new Error(`SHOPEE_DOWNLOAD_LABEL_FAILED: ${firstAttempt.errorMsg || `CREATE_HTTP_${createResp.status}`}`);
    }
    try {
      const createData = (await createResp.json()) as { error?: string; message?: string };
      if (createData?.error) {
        throw new Error(`SHOPEE_DOWNLOAD_LABEL_FAILED: ${createData.message || createData.error}`);
      }
    } catch (e) {
      if (e instanceof Error && e.message.startsWith('SHOPEE_DOWNLOAD_LABEL_FAILED:')) {
        throw e;
      }
    }

    const resultUrl = await buildSignedUrl('/api/v2/logistics/get_shipping_document_result');
    await this.fetcher(resultUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        order_list: specs.map((s) => ({
          order_sn: s.orderSn,
          ...(s.packageNumber ? { package_number: s.packageNumber } : {}),
          shipping_document_type: 'THERMAL_AIR_WAYBILL',
        })),
      }),
    }).catch(() => null);

    const secondAttempt = await callDownload();
    if (secondAttempt.okPdf && secondAttempt.bytes) {
      return secondAttempt.bytes;
    }

    throw new Error(
      `SHOPEE_DOWNLOAD_LABEL_FAILED: ${secondAttempt.errorMsg || firstAttempt.errorMsg || 'DOCUMENT_NOT_READY'}`
    );
  }

  async pushInventory(auth: ChannelAuthContext, updates: ReadonlyArray<SkuStockUpdate>): Promise<BatchSyncResult> {
    const { partnerId, partnerKey, shopId, accessToken, baseUrl } = this.requireShopAuth(auth);
    const path = '/api/v2/product/update_stock';

    let successCount = 0;
    let failedCount = 0;
    const errors: Array<{ sku: string; error: string }> = [];

    for (const item of updates) {
      const rawItemId = String(item.externalItemId ?? '').trim();
      const itemId = /^[1-9][0-9]*$/.test(rawItemId) ? Number(rawItemId) : Number.NaN;
      if (!Number.isSafeInteger(itemId) || itemId <= 0) {
        failedCount++;
        errors.push({ sku: item.externalSku, error: 'INVALID_SHOPEE_ITEM_ID: Numeric externalItemId is required.' });
        continue;
      }

      let modelId = 0;
      if (item.externalVariantId !== undefined && item.externalVariantId !== null && String(item.externalVariantId).trim() !== '') {
        const rawModelId = String(item.externalVariantId).trim();
        const parsedModelId = /^(0|[1-9][0-9]*)$/.test(rawModelId) ? Number(rawModelId) : Number.NaN;
        if (!Number.isSafeInteger(parsedModelId) || parsedModelId < 0) {
          failedCount++;
          errors.push({ sku: item.externalSku, error: 'INVALID_SHOPEE_MODEL_ID: Numeric externalVariantId is required when provided.' });
          continue;
        }
        modelId = parsedModelId;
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
          stock_list: [{ model_id: modelId, normal_stock: Math.max(0, Math.floor(item.availableQty)) }],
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

  /**
   * Fetch escrow detail for a single order from Shopee Open Platform V2.
   * Path: /api/v2/payment/get_escrow_detail
   */
  async fetchOrderEscrowDetail(auth: ChannelAuthContext, orderSn: string): Promise<any> {
    const { partnerId, partnerKey, shopId, accessToken, baseUrl } = this.requireShopAuth(auth);
    const path = '/api/v2/payment/get_escrow_detail';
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
    url.searchParams.set('order_sn', orderSn);

    const res = await this.fetcher(url.toString(), { method: 'GET' });
    const json = (await res.json().catch(() => ({}))) as any;
    if (!res.ok || json?.error) {
      const err = new Error(`SHOPEE_ESCROW_DETAIL_FAILED: ${json?.error || res.status} - ${json?.message || 'Unknown error'}`);
      (err as any).shopeeError = json?.error;
      (err as any).shopeeMessage = json?.message;
      (err as any).httpStatus = res.status;
      throw err;
    }
    return json.response ?? json;
  }

  /**
   * Fetch escrow list (orders with escrow released) from Shopee Open Platform V2.
   * Path: /api/v2/payment/get_escrow_list
   */
  async fetchEscrowList(
    auth: ChannelAuthContext,
    params: { releaseTimeFrom: number; releaseTimeTo: number; pageSize?: number; pageNo?: number }
  ): Promise<any> {
    const { partnerId, partnerKey, shopId, accessToken, baseUrl } = this.requireShopAuth(auth);
    const path = '/api/v2/payment/get_escrow_list';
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
    url.searchParams.set('release_time_from', String(params.releaseTimeFrom));
    url.searchParams.set('release_time_to', String(params.releaseTimeTo));
    if (params.pageSize) url.searchParams.set('page_size', String(params.pageSize));
    if (params.pageNo) url.searchParams.set('page_no', String(params.pageNo));

    const res = await this.fetcher(url.toString(), { method: 'GET' });
    const json = (await res.json().catch(() => ({}))) as any;
    if (!res.ok || json?.error) {
      const err = new Error(`SHOPEE_ESCROW_LIST_FAILED: ${json?.error || res.status} - ${json?.message || 'Unknown error'}`);
      (err as any).shopeeError = json?.error;
      (err as any).shopeeMessage = json?.message;
      (err as any).httpStatus = res.status;
      throw err;
    }
    return json.response ?? json;
  }

  /**
   * Probe whether current tokens have permission for finance/escrow APIs.
   * Read-only live test; does not mutate any DB state.
   */
  async probeFinancePermission(
    auth: ChannelAuthContext,
    sampleOrderSn?: string
  ): Promise<{
    granted: boolean;
    status: 'GRANTED' | 'PERMISSION_MISSING' | 'TOKEN_REQUIRED' | 'PROBE_FAILED' | 'REAUTH_REQUIRED';
    code?: string;
    message?: string;
  }> {
    try {
      if (sampleOrderSn) {
        await this.fetchOrderEscrowDetail(auth, sampleOrderSn);
      } else {
        const nowSec = Math.floor(Date.now() / 1000);
        await this.fetchEscrowList(auth, { releaseTimeFrom: nowSec - 86400, releaseTimeTo: nowSec, pageSize: 1 });
      }
      return { granted: true, status: 'GRANTED' };
    } catch (err: any) {
      const shopeeError = String(err.shopeeError || err.message || '').toLowerCase();
      const msg = err.shopeeMessage || err.message || '';
      if (
        shopeeError.includes('permission') ||
        shopeeError.includes('scope') ||
        shopeeError.includes('forbidden') ||
        shopeeError.includes('no_access')
      ) {
        return { granted: false, status: 'PERMISSION_MISSING', code: err.shopeeError || 'error_permission', message: msg };
      }
      if (shopeeError.includes('token') || shopeeError.includes('auth') || shopeeError.includes('expired')) {
        return { granted: false, status: 'REAUTH_REQUIRED', code: err.shopeeError || 'error_auth', message: msg };
      }
      return { granted: false, status: 'PROBE_FAILED', code: err.shopeeError || 'error_probe', message: msg };
    }
  }

  /**
   * Read-only official Shopee V2 `v2.returns.get_return_list` polling (bounded pages)
   * + batched `get_order_detail` hydration helper without tracking fan-out.
   */
  async fetchReturnList(
    auth: ChannelAuthContext,
    options: {
      readonly lookbackWindowMs?: number;
      readonly pageSize?: number;
      readonly maxPages?: number;
      readonly nowMs?: number;
    } = {}
  ): Promise<ShopeeReturnListResult> {
    try {
      const { partnerId, partnerKey, shopId, accessToken, baseUrl } = this.requireShopAuth(auth);
      const nowMs = typeof options.nowMs === 'number' && Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
      const maxWindowMs = 14 * 24 * 60 * 60 * 1000;
      const defaultWindowMs = 7 * 24 * 60 * 60 * 1000;
      const windowMs =
        typeof options.lookbackWindowMs === 'number' &&
        Number.isFinite(options.lookbackWindowMs) &&
        options.lookbackWindowMs > 0
          ? Math.min(maxWindowMs, Math.trunc(options.lookbackWindowMs))
          : defaultWindowMs;
      const pageSize =
        typeof options.pageSize === 'number' && Number.isFinite(options.pageSize)
          ? Math.min(50, Math.max(1, Math.trunc(options.pageSize)))
          : 30;
      const maxPages =
        typeof options.maxPages === 'number' && Number.isFinite(options.maxPages)
          ? Math.min(3, Math.max(1, Math.trunc(options.maxPages)))
          : 2;

      const updateToSec = Math.floor(nowMs / 1000);
      const updateFromSec = Math.max(1, updateToSec - Math.floor(windowMs / 1000));
      const path = '/api/v2/returns/get_return_list';
      const items: ShopeeReturnSummary[] = [];
      const seenReturnSns = new Set<string>();

      for (let pageNo = 0; pageNo < maxPages; pageNo++) {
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
        url.searchParams.set('page_no', String(pageNo));
        url.searchParams.set('page_size', String(pageSize));
        url.searchParams.set('update_time_from', String(updateFromSec));
        url.searchParams.set('update_time_to', String(updateToSec));

        const res = await this.fetcher(url.toString(), { method: 'GET' });
        let json: any;
        try {
          json = await res.json();
        } catch {
          return {
            ok: false,
            items: [],
            permissionMissing: res.status === 401 || res.status === 403,
            errorCode: 'SHOPEE_RETURNS_INVALID_JSON',
            errorMessage: `Invalid JSON response (HTTP ${res.status})`,
          };
        }
        if (!res.ok || json?.error) {
          const errCode = String(json?.error || res.status || 'SHOPEE_RETURNS_ERROR');
          const errMsg = String(json?.message || 'Shopee return list lookup failed');
          const lower = `${errCode} ${errMsg}`.toLowerCase();
          return {
            ok: false,
            items: [],
            permissionMissing:
              res.status === 401 ||
              res.status === 403 ||
              lower.includes('error_auth') ||
              lower.includes('error_permission') ||
              lower.includes('no_access') ||
              lower.includes('scope'),
            subrequestBudgetExhausted: lower.includes('too many subrequests'),
            errorCode: errCode,
            errorMessage: errMsg,
          };
        }

        const rawList: any[] = Array.isArray(json?.response?.return)
          ? json.response.return
          : Array.isArray(json?.response?.return_list)
            ? json.response.return_list
            : [];
        for (const r of rawList) {
          const returnSn = String(r?.return_sn ?? '').trim();
          const orderSn = String(r?.order_sn ?? '').trim();
          const status = String(r?.status ?? '').trim().toUpperCase();
          if (!returnSn || !orderSn || !status || seenReturnSns.has(returnSn)) continue;
          seenReturnSns.add(returnSn);
          const refundNum = Number(r?.refund_amount);
          const rawTracking = typeof r?.tracking_number === 'string' ? r.tracking_number.trim() : undefined;
          const trackingClean = sanitizeTrackingNumber(rawTracking, orderSn);
          const buyerName = typeof r?.user?.username === 'string' && r.user.username.trim() ? r.user.username.trim() : undefined;
          const textReason = typeof r?.text_reason === 'string' && r.text_reason.trim() ? r.text_reason.trim() : undefined;
          const rawReturnItems: any[] = Array.isArray(r?.item) ? r.item : [];
          const mappedItems: ShopeeReturnLineItem[] = rawReturnItems
            .map((it: any): ShopeeReturnLineItem | null => {
              const skuStr = String(it?.model_sku || it?.item_sku || it?.item_id || '').trim();
              const nameStr = String(it?.name || it?.item_name || skuStr).trim();
              if (!skuStr && !nameStr) return null;
              const imgArr: string[] = Array.isArray(it?.images) ? it.images : [];
              const imgUrl = typeof imgArr[0] === 'string' && imgArr[0].trim() ? imgArr[0].trim() : undefined;
              const modelIdStr =
                it?.model_id !== undefined && it?.model_id !== null && String(it.model_id).trim() !== ''
                  ? String(it.model_id).trim()
                  : undefined;
              return {
                sku: skuStr || nameStr.slice(0, 64),
                itemName: nameStr || skuStr,
                quantity: Math.max(1, Math.trunc(Number(it?.amount ?? 1) || 1)),
                unitPrice: Number.isFinite(Number(it?.item_price)) ? Math.round(Number(it.item_price)) : 0,
                ...(imgUrl ? { imageUrl: imgUrl } : {}),
                ...(it?.item_id ? { marketplaceItemId: String(it.item_id) } : {}),
                ...(modelIdStr ? { marketplaceVariantId: modelIdStr } : {}),
              };
            })
            .filter((x): x is ShopeeReturnLineItem => x !== null);

          items.push({
            returnSn,
            orderSn,
            status,
            ...(typeof r?.reason === 'string' && r.reason.trim() ? { reason: r.reason.trim() } : {}),
            ...(textReason ? { textReason } : {}),
            ...(Number.isFinite(refundNum) && refundNum > 0 ? { refundAmount: refundNum } : {}),
            ...(trackingClean ? { trackingNumber: trackingClean } : {}),
            ...(buyerName ? { buyerName } : {}),
            ...(mappedItems.length > 0 ? { items: mappedItems } : {}),
            createTimeMs: parseAuthoritativeProviderTimestampMs(r?.create_time) ?? null,
            updateTimeMs: parseAuthoritativeProviderTimestampMs(r?.update_time) ?? null,
          });
        }

        if (json?.response?.more !== true || rawList.length < pageSize) break;
      }
      return { ok: true, items };
    } catch (err: any) {
      const msg = String(err?.message || 'Shopee return list lookup failed');
      const lower = msg.toLowerCase();
      return {
        ok: false,
        items: [],
        permissionMissing: lower.includes('permission') || lower.includes('error_auth') || lower.includes('scope'),
        subrequestBudgetExhausted: lower.includes('too many subrequests'),
        errorCode: 'SHOPEE_RETURNS_ERROR',
        errorMessage: msg,
      };
    }
  }

  /**
   * Batched `get_order_detail` lookup (50 orders / 1 subrequest) to hydrate missing
   * return orders into Order Core (`orders` + `order_items`) without extra tracking fan-out.
   */
  async fetchOrdersForReturnHydration(
    auth: ChannelAuthContext,
    orderSns: ReadonlyArray<string>
  ): Promise<ReadonlyArray<ExternalOrderPayload>> {
    const cleanSns = Array.from(new Set(orderSns.map((s) => String(s || '').trim()).filter(Boolean)));
    if (cleanSns.length === 0 || auth.credentials?.environment === 'test') return [];
    const { partnerId, partnerKey, shopId, accessToken, baseUrl } = this.requireShopAuth(auth);
    const detailPath = '/api/v2/order/get_order_detail';
    const out: ExternalOrderPayload[] = [];

    for (let i = 0; i < cleanSns.length; i += SHOPEE_DETAIL_BATCH_SIZE) {
      const batch = cleanSns.slice(i, i + SHOPEE_DETAIL_BATCH_SIZE);
      try {
        const ts = Math.floor(Date.now() / 1000);
        const sign = await signShopeeShopApi({ partnerId, partnerKey, path: detailPath, timestamp: ts, accessToken, shopId });
        const url = new URL(`${baseUrl}${detailPath}`);
        url.searchParams.set('partner_id', partnerId);
        url.searchParams.set('timestamp', String(ts));
        url.searchParams.set('access_token', accessToken);
        url.searchParams.set('shop_id', shopId);
        url.searchParams.set('sign', sign);
        url.searchParams.set('order_sn_list', batch.join(','));
        url.searchParams.set(
          'response_optional_fields',
          'buyer_username,order_status,item_list,package_list,shipping_carrier,total_amount,currency,payment_method,pay_time,create_time,update_time'
        );
        const res = await this.fetcher(url.toString(), { method: 'GET' });
        const json = (await res.json()) as any;
        if (!res.ok || json?.error) continue;
        for (const o of json?.response?.order_list ?? []) {
          const orderSn = String(o?.order_sn ?? '').trim();
          if (!orderSn) continue;
          const statusUpper = String(o?.order_status ?? 'TO_RETURN').trim().toUpperCase();
          const rawPkgList: any[] = Array.isArray(o?.package_list) ? o.package_list : [];
          const primaryPkgNum = sanitizePackageNumber(rawPkgList[0]?.package_number);
          const payment = normalizeOrderPaymentMetadata({
            paymentMethodRaw: o?.payment_method,
            codFlag: typeof o?.cod === 'boolean' ? o.cod : null,
            payTimeRaw: o?.pay_time,
            orderStatus: statusUpper,
          });
          out.push({
            externalOrderId: orderSn,
            channelId: 'shopee',
            shopId,
            status: statusUpper,
            currency: String(o?.currency ?? 'VND'),
            totalAmount: Number(o?.total_amount ?? 0),
            buyerName: o?.buyer_username ? String(o.buyer_username) : undefined,
            ...(primaryPkgNum ? { packageNumber: primaryPkgNum } : {}),
            shippingCarrier: o?.shipping_carrier ? String(o.shipping_carrier).trim() : undefined,
            ...(payment.paymentMethod ? { paymentMethod: payment.paymentMethod } : {}),
            ...(payment.paymentMethodRaw ? { paymentMethodRaw: payment.paymentMethodRaw } : {}),
            ...(payment.paymentStatus ? { paymentStatus: payment.paymentStatus } : {}),
            createdAtIso: toAuthoritativeIsoString(o?.create_time),
            updatedAtIso: toAuthoritativeIsoString(o?.update_time),
            items: Array.isArray(o?.item_list)
              ? o.item_list.map((it: any) => ({
                  externalItemId: String(it?.item_id ?? ''),
                  ...(it?.model_id !== undefined && it?.model_id !== null && String(it.model_id).trim() !== ''
                    ? { externalVariantId: String(it.model_id).trim() }
                    : {}),
                  externalSku: String(it?.model_sku || it?.item_sku || it?.item_id || ''),
                  itemName: String(it?.item_name ?? 'Shopee Item'),
                  quantity: Number(it?.model_quantity_purchased ?? 1),
                  unitPrice: Number(it?.model_discounted_price ?? it?.model_original_price ?? 0),
                  imageUrl: it?.image_info?.image_url ? String(it.image_info.image_url) : undefined,
                }))
              : [],
          });
        }
      } catch {
        // Keep hydration fail-soft
      }
    }
    return out;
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
