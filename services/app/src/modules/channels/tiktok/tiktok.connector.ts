import type {
  ArrangeShipmentRequest,
  ArrangeShipmentResult,
  BatchSyncResult,
  ChannelAuthContext,
  ChannelHealthStatus,
  ChannelManifest,
  ChannelTokenPair,
  ExternalOrderPayload,
  IChannelConnector,
  NormalizedOrderPage,
  NormalizedWebhookEvent,
  OrderFetchFilter,
  ShopAppCredentials,
  SkuStockUpdate,
} from '../../../../../packages/contracts/channel-connector.contract';
import { signTikTokRequest, verifyTikTokWebhookSignature } from './tiktok-signer.ts';
import { parseTikTokOrderCsv, type CsvOrderParseResult } from './tiktok-csv-parser.ts';

export type TikTokIntegrationMode = 'OFFICIAL_PARTNER_API' | 'SELLER_CENTER_CHROME_OR_CSV_BRIDGE';

const OFFICIAL_CATEGORY = 'official_partner';
const API_TIMEOUT_MS = 15_000;
const MAX_ORDER_PAGE_SIZE = 100;
const MAX_INVENTORY_UPDATES_PER_CALL = 200;
const SHOP_CIPHER_TTL_MS = 10 * 60 * 1000;

/**
 * Official mode requires BOTH an explicit `official_partner` app category and a configured
 * partner app (app key + secret). Anything else is the Seller Center Chrome / CSV bridge.
 */
export function getTikTokIntegrationMode(
  config: ShopAppCredentials,
  shopRecord?: { app_category?: string }
): TikTokIntegrationMode {
  const declaredOfficial =
    shopRecord?.app_category === OFFICIAL_CATEGORY ||
    (config as { appCategory?: string } | undefined)?.appCategory === OFFICIAL_CATEGORY;
  const hasPartnerApp = Boolean(config?.partnerId?.trim() && config?.partnerKey?.trim());
  return declaredOfficial && hasPartnerApp ? 'OFFICIAL_PARTNER_API' : 'SELLER_CENTER_CHROME_OR_CSV_BRIDGE';
}

export interface TikTokArrangeShipmentRequest extends ArrangeShipmentRequest {
  readonly orderId?: string;
  readonly handoverMethod?: 'PICKUP' | 'DROP_OFF';
}

export type TikTokArrangeShipmentResult = ArrangeShipmentResult & {
  readonly orderId: string;
  readonly channelId: 'tiktok';
  readonly shippingCarrier: string;
  readonly status: 'ARRANGED' | 'FAILED' | 'UNSUPPORTED';
};

export interface TikTokStockReceipt {
  readonly sku: string;
  readonly channelId: 'tiktok';
  readonly success: boolean;
  readonly status: 'SYNCED' | 'FAILED' | 'UNSUPPORTED';
  readonly updatedQuantity: number;
  readonly syncedAtIso: string;
}

export type TikTokBatchSyncResult = BatchSyncResult & {
  readonly totalRequested: number;
  readonly failureCount: number;
  readonly status: 'SYNCED' | 'PARTIAL' | 'FAILED' | 'UNSUPPORTED';
  readonly receipts: ReadonlyArray<TikTokStockReceipt>;
};

export type TikTokHealthStatus = ChannelHealthStatus & {
  readonly status: 'HEALTHY' | 'UNHEALTHY' | 'UNSUPPORTED';
};

interface TikTokEnvelope {
  readonly code?: number;
  readonly message?: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly data?: any;
}

/**
 * Verified official session: the shop is declared `official_partner`, the partner app is configured,
 * and a non-expired access token is present. Without this the connector never talks to TikTok.
 */
function hasVerifiedOfficialSession(auth: ChannelAuthContext | undefined): boolean {
  if (!auth) return false;
  const creds = auth.credentials as (ShopAppCredentials & { appCategory?: string }) | undefined;
  const tokens = auth.tokens;
  return Boolean(
    creds?.appCategory === OFFICIAL_CATEGORY &&
      creds.partnerId?.trim() &&
      creds.partnerKey?.trim() &&
      tokens?.accessToken?.trim() &&
      Number(tokens.expireAtEpochMs) > Date.now()
  );
}

function normalizeApiStatus(raw: unknown): string {
  const s = String(raw ?? '').trim().toUpperCase();
  switch (s) {
    case 'UNPAID':
      return 'UNPAID';
    case 'ON_HOLD':
    case 'AWAITING_SHIPMENT':
    case 'PARTIALLY_SHIPPING':
    case 'AWAITING_COLLECTION':
      return 'READY_TO_SHIP';
    case 'IN_TRANSIT':
      return 'SHIPPED';
    case 'DELIVERED':
    case 'COMPLETED':
      return 'COMPLETED';
    case 'CANCELLED':
      return 'CANCELLED';
    default:
      return s || 'UNPROCESSED';
  }
}

function epochSecondsToIso(value: unknown, field: string): string {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(`TIKTOK_PARSE_ERROR: order field "${field}" is missing or invalid.`);
  }
  return new Date(n * 1000).toISOString();
}

/** TikTok returns token expiry either as an absolute epoch (seconds) or as a lifetime in seconds. */
function tokenExpiryEpochMs(value: unknown, defaultLifetimeSeconds: number): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return Date.now() + defaultLifetimeSeconds * 1000;
  return n > 1_000_000_000 ? n * 1000 : Date.now() + n * 1000;
}

/**
 * TikTok Shop Channel Connector
 * Official Partner API calls are made ONLY with a verified official session; otherwise every live
 * operation fails closed (UNSUPPORTED) and the Seller Center CSV import remains the supported path.
 * No fabricated tokens, tracking numbers, receipts or health results.
 */
export class TikTokConnector implements IChannelConnector {
  private readonly fetcher: typeof fetch;
  private readonly shopCipherCache = new Map<string, { readonly cipher: string; readonly expiresAt: number }>();

  constructor(fetcher?: typeof fetch) {
    this.fetcher = fetcher ?? ((input, init) => globalThis.fetch(input, init));
  }

  getIntegrationMode(
    config: ShopAppCredentials,
    shopRecord?: { app_category?: string }
  ): TikTokIntegrationMode {
    return getTikTokIntegrationMode(config, shopRecord);
  }

  hasVerifiedOfficialSession(auth: ChannelAuthContext): boolean {
    return hasVerifiedOfficialSession(auth);
  }

  private readonly baseUrl = 'https://open-api.tiktokglobalshop.com';
  private readonly authUrl = 'https://auth.tiktok-shops.com';

  readonly manifest: ChannelManifest = {
    channelId: 'tiktok',
    displayName: 'TikTok Shop',
    category: 'marketplace',
    supportsWebhook: true,
    supportsInventoryPush: true,
    supportsChat: false, // Customer chat requires special TikTok closed-beta whitelist
    supportsAds: false,
    enabledByDefault: true,
  };

  /**
   * Group 1: OAuth & Token Management
   */
  buildAuthorizationUrl(config: ShopAppCredentials, state: string): string {
    const appKey = config.partnerId || '';
    if (!appKey) {
      throw new Error('TIKTOK_OAUTH_ERROR: partnerId (App Key) is required.');
    }
    const redirect = config.redirectUrl ? encodeURIComponent(config.redirectUrl) : '';
    return `https://services.tiktokshop.com/open/authorize?app_key=${encodeURIComponent(appKey)}&state=${encodeURIComponent(state)}${redirect ? `&redirect_uri=${redirect}` : ''}`;
  }

  private async requestTokens(
    config: ShopAppCredentials,
    pathname: string,
    params: Record<string, string>,
    previousRefreshToken?: string
  ): Promise<ChannelTokenPair> {
    const appKey = config.partnerId?.trim() || '';
    const appSecret = config.partnerKey?.trim() || '';
    if (!appKey || !appSecret) {
      throw new Error('TIKTOK_AUTH_FAILED: Missing appKey or appSecret.');
    }

    const qs = new URLSearchParams({ app_key: appKey, app_secret: appSecret, ...params }).toString();
    let json: TikTokEnvelope;
    try {
      const res = await this.fetcher(`${this.authUrl}${pathname}?${qs}`, {
        method: 'GET',
        signal: AbortSignal.timeout(API_TIMEOUT_MS),
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      json = (await res.json()) as TikTokEnvelope;
    } catch (err) {
      throw new Error(`TIKTOK_AUTH_FAILED: token endpoint request failed (${(err as Error)?.message ?? 'unknown'}).`);
    }
    if (json?.code !== 0) {
      throw new Error(`TIKTOK_AUTH_FAILED: token endpoint returned code ${json?.code} (${json?.message ?? 'no message'}).`);
    }
    const data = json.data;
    if (!data?.access_token) {
      throw new Error('TIKTOK_AUTH_FAILED: token endpoint response has no access_token.');
    }
    const refreshToken = data.refresh_token || previousRefreshToken;
    if (!refreshToken) {
      throw new Error('TIKTOK_AUTH_FAILED: token endpoint response has no refresh_token.');
    }
    return {
      accessToken: data.access_token,
      refreshToken,
      expireAtEpochMs: tokenExpiryEpochMs(data.access_token_expire_in, 86400),
      refreshTokenExpireAtEpochMs: tokenExpiryEpochMs(data.refresh_token_expire_in, 2592000),
      sellerId: data.seller_id,
      openId: data.open_id,
    };
  }

  async exchangeCodeForToken(config: ShopAppCredentials, code: string): Promise<ChannelTokenPair> {
    return this.requestTokens(config, '/api/v2/token/get', { auth_code: code, grant_type: 'authorized_code' });
  }

  async refreshAccessToken(config: ShopAppCredentials, refreshToken: string): Promise<ChannelTokenPair> {
    return this.requestTokens(
      config,
      '/api/v2/token/refresh',
      { refresh_token: refreshToken, grant_type: 'refresh_token' },
      refreshToken
    );
  }

  /**
   * Group 2: Webhooks & Orders
   */
  async verifyWebhookSignature(
    config: ShopAppCredentials,
    rawBody: string,
    headers: Record<string, string>,
    shopRecord?: { app_category?: string }
  ): Promise<boolean> {
    const mode = this.getIntegrationMode(config, shopRecord);
    // If shop is operating in SELLER_CENTER_CHROME_OR_CSV_BRIDGE mode,
    // public vendor webhooks are disabled (fail-closed)
    if (mode !== 'OFFICIAL_PARTNER_API') {
      return false;
    }

    const appKey = config.partnerId || '';
    const appSecret = config.partnerKey || '';
    if (!appKey || !appSecret) {
      return false;
    }

    const sig =
      headers['authorization'] ||
      headers['Authorization'] ||
      headers['x-tts-signature'] ||
      headers['signature'] ||
      '';
    return verifyTikTokWebhookSignature(appSecret, rawBody, sig, appKey);
  }

  async parseWebhookEvent(rawBody: string): Promise<NormalizedWebhookEvent> {
    const parsed = JSON.parse(rawBody);
    return {
      eventType: parsed.type || parsed.event_type || 'ORDER_STATUS_UPDATE',
      channelId: 'tiktok',
      shopId: String(parsed.shop_id || parsed.seller_id || ''),
      timestampEpochMs: parsed.timestamp ? parsed.timestamp * 1000 : Date.now(),
      orderId: parsed.data?.order_id || parsed.order_id,
      rawPayload: parsed,
    } as unknown as NormalizedWebhookEvent;
  }

  /**
   * Signed Open API call. Fails closed on transport errors, non-2xx, and `code !== 0`.
   * One attempt, hard timeout (no retry loops).
   */
  private async callApi(
    auth: ChannelAuthContext,
    method: 'GET' | 'POST',
    pathname: string,
    options: { readonly query?: Record<string, string | number>; readonly body?: unknown } = {}
  ): Promise<TikTokEnvelope['data']> {
    const appKey = auth.credentials.partnerId?.trim() || '';
    const appSecret = auth.credentials.partnerKey?.trim() || '';
    const accessToken = auth.tokens?.accessToken?.trim() || '';
    const bodyString = options.body === undefined ? undefined : JSON.stringify(options.body);

    const query: Record<string, string | number> = {
      ...(options.query ?? {}),
      app_key: appKey,
      timestamp: Math.floor(Date.now() / 1000),
    };
    const sign = signTikTokRequest({ appSecret, pathname, queryParams: query, bodyString });
    const qs = new URLSearchParams(
      Object.entries({ ...query, sign }).map(([k, v]) => [k, String(v)] as [string, string])
    ).toString();

    let json: TikTokEnvelope;
    try {
      const res = await this.fetcher(`${this.baseUrl}${pathname}?${qs}`, {
        method,
        headers: { 'x-tts-access-token': accessToken, 'Content-Type': 'application/json' },
        body: bodyString,
        signal: AbortSignal.timeout(API_TIMEOUT_MS),
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      json = (await res.json()) as TikTokEnvelope;
    } catch (err) {
      throw new Error(`TIKTOK_API_FAILED: ${method} ${pathname} request failed (${(err as Error)?.message ?? 'unknown'}).`);
    }
    if (json?.code !== 0) {
      throw new Error(`TIKTOK_API_FAILED: ${method} ${pathname} returned code ${json?.code} (${json?.message ?? 'no message'}).`);
    }
    return json.data;
  }

  /** Resolves the shop_cipher TikTok requires, from the authorized-shops list (never guessed from shopId). */
  private async resolveShopCipher(auth: ChannelAuthContext): Promise<string> {
    const cached = this.shopCipherCache.get(auth.shopId);
    if (cached && cached.expiresAt > Date.now()) return cached.cipher;

    const data = await this.callApi(auth, 'GET', '/authorization/202309/shops');
    const shops: Array<{ id?: string; code?: string; cipher?: string }> = Array.isArray(data?.shops) ? data.shops : [];
    const match = shops.find((s) => String(s.id) === auth.shopId || String(s.code) === auth.shopId);
    if (!match?.cipher) {
      throw new Error(`TIKTOK_API_FAILED: shop "${auth.shopId}" is not among the shops authorized for this access token.`);
    }
    this.shopCipherCache.set(auth.shopId, { cipher: match.cipher, expiresAt: Date.now() + SHOP_CIPHER_TTL_MS });
    return match.cipher;
  }

  async fetchOrders(auth: ChannelAuthContext, filter: OrderFetchFilter): Promise<NormalizedOrderPage> {
    if (!this.hasVerifiedOfficialSession(auth)) {
      throw new Error(
        'UNSUPPORTED: TikTok Shop live order fetch requires a verified OFFICIAL_PARTNER_API session. Use authorized Seller Center CSV import.'
      );
    }

    const shopCipher = await this.resolveShopCipher(auth);
    const pageSize = Math.min(MAX_ORDER_PAGE_SIZE, Math.max(1, Math.trunc(filter.pageSize ?? 20)));
    const query: Record<string, string | number> = {
      shop_cipher: shopCipher,
      page_size: pageSize,
      sort_field: 'update_time',
      sort_order: 'DESC',
    };
    if (filter.cursor) query.page_token = filter.cursor;

    const body: Record<string, unknown> = {};
    if (filter.status) body.order_status = filter.status;
    if (filter.sinceIso) {
      const since = Date.parse(filter.sinceIso);
      if (!Number.isFinite(since)) {
        throw new Error(`TIKTOK_API_FAILED: invalid sinceIso "${filter.sinceIso}".`);
      }
      body.update_time_ge = Math.floor(since / 1000);
    }

    const data = await this.callApi(auth, 'POST', '/order/202309/orders/search', { query, body });
    const rawOrders: unknown[] = Array.isArray(data?.orders) ? data.orders : [];
    const orders = rawOrders.map((o) => this.normalizeOrder(auth, o as Record<string, any>));
    const nextCursor = data?.next_page_token ? String(data.next_page_token) : undefined;
    return { orders, nextCursor, hasMore: Boolean(nextCursor) };
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private normalizeOrder(auth: ChannelAuthContext, o: Record<string, any>): ExternalOrderPayload {
    if (!o?.id) {
      throw new Error('TIKTOK_PARSE_ERROR: upstream order has no id.');
    }
    const total = Number(o.payment?.total_amount);
    if (!Number.isFinite(total)) {
      throw new Error(`TIKTOK_PARSE_ERROR: order ${o.id} has no numeric payment.total_amount.`);
    }

    // API 202309 lists one line item per unit: group by SKU and count.
    const grouped = new Map<string, { sku: string; name: string; price: number; image?: string; itemId?: string; qty: number }>();
    for (const li of Array.isArray(o.line_items) ? o.line_items : []) {
      const key = String(li.sku_id ?? li.seller_sku ?? li.id);
      const existing = grouped.get(key);
      if (existing) {
        existing.qty += 1;
      } else {
        grouped.set(key, {
          sku: String(li.seller_sku ?? li.sku_id ?? ''),
          name: String(li.product_name ?? ''),
          price: Number(li.sale_price) || 0,
          image: li.sku_image ? String(li.sku_image) : undefined,
          itemId: li.product_id ? String(li.product_id) : undefined,
          qty: 1,
        });
      }
    }

    return {
      externalOrderId: String(o.id),
      channelId: 'tiktok',
      shopId: auth.shopId,
      status: normalizeApiStatus(o.status),
      currency: String(o.payment?.currency ?? ''),
      totalAmount: total,
      buyerName: o.recipient_address?.name ? String(o.recipient_address.name) : undefined,
      buyerPhoneMasked: o.recipient_address?.phone_number ? String(o.recipient_address.phone_number) : undefined,
      trackingNumber: o.tracking_number ? String(o.tracking_number) : undefined,
      shippingCarrier: o.shipping_provider ? String(o.shipping_provider) : undefined,
      createdAtIso: epochSecondsToIso(o.create_time, 'create_time'),
      updatedAtIso: o.update_time ? epochSecondsToIso(o.update_time, 'update_time') : undefined,
      items: Array.from(grouped.values()).map((g) => ({
        externalItemId: g.itemId,
        externalSku: g.sku,
        itemName: g.name,
        quantity: g.qty,
        unitPrice: g.price,
        imageUrl: g.image,
      })),
    };
  }

  /**
   * Group 3: Logistics & Shipment
   */
  async arrangeShipment(
    auth: ChannelAuthContext,
    request: TikTokArrangeShipmentRequest
  ): Promise<TikTokArrangeShipmentResult> {
    const orderSn = request.orderSn || request.orderId || '';
    const base = {
      orderSn,
      orderId: request.orderId || request.orderSn || '',
      channelId: 'tiktok' as const,
    };
    const failure = (
      status: 'FAILED' | 'UNSUPPORTED',
      message: string,
      carrier = '',
      trackingNumber = ''
    ): TikTokArrangeShipmentResult => ({
      ...base,
      success: false,
      trackingNumber,
      carrier,
      shippingCarrier: carrier,
      labelAvailable: false,
      status,
      message,
    });

    if (!this.hasVerifiedOfficialSession(auth)) {
      return failure('UNSUPPORTED', 'UNSUPPORTED: TikTok Shop Partner shipment API is not enabled/verified for this shop.');
    }
    if (!orderSn) {
      return failure('FAILED', 'TIKTOK_API_FAILED: orderSn is required to arrange a shipment.');
    }

    try {
      const shopCipher = await this.resolveShopCipher(auth);
      const detail = await this.callApi(auth, 'GET', '/order/202309/orders', {
        query: { ids: orderSn, shop_cipher: shopCipher },
      });
      const order = Array.isArray(detail?.orders) ? detail.orders[0] : undefined;
      if (!order || String(order.id) !== orderSn) {
        return failure('FAILED', `TIKTOK_API_FAILED: order ${orderSn} was not returned by TikTok for this shop.`);
      }

      const packageIds = new Set<string>();
      for (const p of Array.isArray(order.packages) ? order.packages : []) if (p?.id) packageIds.add(String(p.id));
      for (const li of Array.isArray(order.line_items) ? order.line_items : []) if (li?.package_id) packageIds.add(String(li.package_id));
      if (packageIds.size === 0) {
        return failure('FAILED', `TIKTOK_API_FAILED: order ${orderSn} has no package to ship.`);
      }

      const handover = request.handoverMethod ?? (request.pickupTimeSlot ? 'PICKUP' : 'DROP_OFF');
      const ids = Array.from(packageIds);
      for (const packageId of ids) {
        await this.callApi(auth, 'POST', `/fulfillment/202309/packages/${encodeURIComponent(packageId)}/ship`, {
          query: { shop_cipher: shopCipher },
          body: { handover_method: handover },
        });
      }

      // Tracking is read back from TikTok; it is never generated locally.
      const pkg = await this.callApi(auth, 'GET', `/fulfillment/202309/packages/${encodeURIComponent(ids[0])}`, {
        query: { shop_cipher: shopCipher },
      });
      const trackingNumber = pkg?.tracking_number ? String(pkg.tracking_number) : '';
      const carrier = pkg?.shipping_provider_name ? String(pkg.shipping_provider_name) : '';
      if (!trackingNumber) {
        return failure(
          'FAILED',
          `NEEDS_RECONCILIATION: TikTok accepted the shipment for order ${orderSn} but returned no tracking number yet.`,
          carrier
        );
      }
      return {
        ...base,
        success: true,
        trackingNumber,
        carrier,
        shippingCarrier: carrier,
        labelAvailable: false,
        status: 'ARRANGED',
      };
    } catch (err) {
      return failure('FAILED', (err as Error)?.message ?? 'TIKTOK_API_FAILED: shipment arrangement failed.');
    }
  }

  /**
   * Group 4: Inventory Sync
   */
  async pushInventory(
    auth: ChannelAuthContext,
    updates: ReadonlyArray<SkuStockUpdate>
  ): Promise<TikTokBatchSyncResult> {
    const norm = updates.map((u) => {
      const legacy = u as unknown as { sku?: string; quantity?: number };
      return {
        sku: u.externalSku || legacy.sku || '',
        itemId: u.externalItemId || '',
        qty: Number.isFinite(u.availableQty) ? u.availableQty : Number(legacy.quantity),
      };
    });
    const nowIso = () => new Date().toISOString();
    const receipt = (sku: string, ok: boolean, status: TikTokStockReceipt['status'], qty: number): TikTokStockReceipt => ({
      sku,
      channelId: 'tiktok',
      success: ok,
      status,
      updatedQuantity: ok ? qty : 0,
      syncedAtIso: nowIso(),
    });
    const summarize = (
      errors: Array<{ sku: string; error: string }>,
      receipts: TikTokStockReceipt[]
    ): TikTokBatchSyncResult => {
      const failed = errors.length;
      const ok = norm.length - failed;
      return {
        totalRequested: norm.length,
        successCount: ok,
        failedCount: failed,
        failureCount: failed,
        status: failed === 0 ? 'SYNCED' : ok > 0 ? 'PARTIAL' : 'FAILED',
        errors,
        receipts,
      };
    };

    if (!this.hasVerifiedOfficialSession(auth)) {
      const message = 'UNSUPPORTED: TikTok Shop Partner inventory push API is not enabled/verified for this shop.';
      return {
        totalRequested: norm.length,
        successCount: 0,
        failedCount: norm.length,
        failureCount: norm.length,
        status: 'UNSUPPORTED',
        errors: norm.map((u) => ({ sku: u.sku, error: message })),
        receipts: norm.map((u) => receipt(u.sku, false, 'UNSUPPORTED', 0)),
      };
    }

    const errors: Array<{ sku: string; error: string }> = [];
    const receipts: TikTokStockReceipt[] = [];
    const fail = (sku: string, error: string) => {
      errors.push({ sku, error });
      receipts.push(receipt(sku, false, 'FAILED', 0));
    };

    const accepted = norm.slice(0, MAX_INVENTORY_UPDATES_PER_CALL);
    for (const u of norm.slice(MAX_INVENTORY_UPDATES_PER_CALL)) {
      fail(u.sku, `TIKTOK_API_FAILED: batch exceeds ${MAX_INVENTORY_UPDATES_PER_CALL} updates per call.`);
    }

    const byProduct = new Map<string, typeof accepted>();
    for (const u of accepted) {
      if (!u.sku || !u.itemId) {
        fail(u.sku, 'TIKTOK_API_FAILED: externalSku and externalItemId (TikTok product_id) are required.');
      } else if (!Number.isFinite(u.qty) || u.qty < 0) {
        fail(u.sku, 'TIKTOK_API_FAILED: availableQty must be a non-negative number.');
      } else {
        byProduct.set(u.itemId, [...(byProduct.get(u.itemId) ?? []), u]);
      }
    }

    let shopCipher = '';
    if (byProduct.size > 0) {
      try {
        shopCipher = await this.resolveShopCipher(auth);
      } catch (err) {
        for (const list of byProduct.values()) for (const u of list) fail(u.sku, (err as Error).message);
        byProduct.clear();
      }
    }

    for (const [productId, list] of byProduct) {
      try {
        const product = await this.callApi(auth, 'GET', `/product/202309/products/${encodeURIComponent(productId)}`, {
          query: { shop_cipher: shopCipher },
        });
        const skus: Array<{ id?: string; seller_sku?: string; inventory?: Array<{ warehouse_id?: string }> }> =
          Array.isArray(product?.skus) ? product.skus : [];

        const payload: Array<{ id: string; inventory: Array<{ warehouse_id?: string; quantity: number }> }> = [];
        const sent: typeof list = [];
        for (const u of list) {
          const sku = skus.find((s) => s.seller_sku === u.sku);
          if (!sku?.id) {
            fail(u.sku, `TIKTOK_API_FAILED: seller SKU "${u.sku}" was not found on TikTok product ${productId}.`);
            continue;
          }
          const warehouseId = sku.inventory?.[0]?.warehouse_id;
          payload.push({
            id: String(sku.id),
            inventory: [warehouseId ? { warehouse_id: String(warehouseId), quantity: u.qty } : { quantity: u.qty }],
          });
          sent.push(u);
        }
        if (payload.length === 0) continue;

        await this.callApi(auth, 'POST', `/product/202309/products/${encodeURIComponent(productId)}/inventory/update`, {
          query: { shop_cipher: shopCipher },
          body: { skus: payload },
        });
        for (const u of sent) receipts.push(receipt(u.sku, true, 'SYNCED', u.qty));
      } catch (err) {
        for (const u of list) {
          if (!receipts.some((r) => r.sku === u.sku) && !errors.some((e) => e.sku === u.sku)) fail(u.sku, (err as Error).message);
        }
      }
    }

    return summarize(errors, receipts);
  }

  /**
   * Seller Center VN CSV order export offline parsing (T0 Fallback)
   */
  parseSellerExportOrders(csvContent: string, targetShopId: string): CsvOrderParseResult {
    return parseTikTokOrderCsv(csvContent, targetShopId);
  }

  /**
   * Health Check: healthy ONLY after a real upstream probe succeeds (HTTP 200 and code 0).
   */
  async healthCheck(auth?: ChannelAuthContext): Promise<TikTokHealthStatus> {
    const checkedAtIso = new Date().toISOString();
    if (!auth || !this.hasVerifiedOfficialSession(auth)) {
      return {
        channelId: 'tiktok',
        healthy: false,
        status: 'UNSUPPORTED',
        checkedAtIso,
        message:
          'UNSUPPORTED: No verified TikTok Shop Partner API session or active Seller Center Chrome bridge connected. Offline CSV import available.',
      };
    }
    try {
      await this.callApi(auth, 'GET', '/authorization/202309/shops');
      return {
        channelId: 'tiktok',
        healthy: true,
        status: 'HEALTHY',
        checkedAtIso,
        message: 'TikTok Shop Partner API reachable with the stored access token.',
      };
    } catch (err) {
      return {
        channelId: 'tiktok',
        healthy: false,
        status: 'UNHEALTHY',
        checkedAtIso,
        message: (err as Error)?.message ?? 'TikTok upstream probe failed.',
      };
    }
  }
}
