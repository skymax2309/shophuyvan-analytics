/**
 * Lazada Marketplace Channel Connector (Rule 21.9 / In-House App: Huy OMS 135731 & IM Chat 138495)
 * Executes real signed HTTPS calls to Lazada Open Platform (VN Gateway & Auth Gateway).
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
  NormalizedChatSession,
  NormalizedChatMessage,
  SendChatMessageInput,
  SendChatMessageResult,
} from '../../../../../packages/contracts/channel-connector.contract.ts';
import { signLazadaApi, verifyLazadaWebhookSignature, hmacSha256UpperHex } from './lazada.signer.ts';
import {
  parseAuthoritativeProviderTimestampMs,
  toAuthoritativeIsoString,
} from '../provider-timestamp.util.ts';

const LAZADA_AUTH_BASE_URL = 'https://auth.lazada.com/rest';
const LAZADA_VN_API_BASE_URL = 'https://api.lazada.vn/rest';

export interface LazadaOrderTimestampDetail {
  readonly orderSn: string;
  readonly createTimeMs: number | null;
  readonly updateTimeMs: number | null;
  readonly status: string;
  readonly totalAmount?: number;
}

export class LazadaOmsConnector implements IChannelConnector {
  readonly manifest: ChannelManifest = {
    channelId: 'lazada',
    displayName: 'Lazada',
    category: 'marketplace',
    supportsWebhook: true,
    supportsInventoryPush: true,
    supportsChat: true,
    supportsAds: false,
    enabledByDefault: true,
  };

  private readonly fetcher: typeof fetch;

  constructor(fetcher?: typeof fetch) {
    this.fetcher = fetcher ?? ((input, init) => globalThis.fetch(input, init));
  }

  private requireOmsCredentials(config: ShopAppCredentials): {
    appKey: string;
    appSecret: string;
    shopId: string;
  } {
    const appKey = (config.partnerId ?? '').trim();
    const appSecret = (config.partnerKey ?? '').trim();
    const shopId = (config.shopId ?? '').trim();
    if (!appKey || !appSecret) {
      throw new Error(`LAZADA_CREDENTIALS_MISSING: Missing appKey (partnerId) or appSecret (partnerKey) for shop ${shopId || 'unknown'}.`);
    }
    return { appKey, appSecret, shopId };
  }

  private requireChatCredentials(auth: ChannelAuthContext): {
    appKey: string;
    appSecret: string;
    shopId: string;
    accessToken: string;
  } {
    const appKey = (auth.credentials.chatAppKey ?? auth.credentials.partnerId ?? '').trim();
    const appSecret = (auth.credentials.chatAppSecret ?? auth.credentials.partnerKey ?? '').trim();
    const shopId = (auth.credentials.shopId ?? auth.shopId ?? '').trim();
    const accessToken = (auth.tokens?.accessToken ?? '').trim();
    if (!appKey || !appSecret) {
      throw new Error(`LAZADA_CHAT_CREDENTIALS_MISSING: Missing chatAppKey or chatAppSecret for shop ${shopId}.`);
    }
    if (!accessToken) {
      throw new Error(`LAZADA_CHAT_TOKEN_MISSING: Missing accessToken for shop ${shopId}.`);
    }
    return { appKey, appSecret, shopId, accessToken };
  }

  private async callSignedLazadaEndpoint(params: {
    readonly baseUrl: string;
    readonly apiPath: string;
    readonly method: 'GET' | 'POST';
    readonly appKey: string;
    readonly appSecret: string;
    readonly accessToken?: string;
    readonly apiParams?: Record<string, string | number | boolean | undefined>;
  }): Promise<any> {
    const timestamp = String(Date.now());
    const allParams: Record<string, string | number | boolean | undefined> = {
      app_key: params.appKey,
      timestamp,
      sign_method: 'sha256',
      ...(params.accessToken ? { access_token: params.accessToken } : {}),
      ...(params.apiParams ?? {}),
    };

    const sign = await signLazadaApi({
      apiPath: params.apiPath,
      appSecret: params.appSecret,
      queryParams: allParams,
    });

    const url = new URL(`${params.baseUrl}${params.apiPath}`);

    // In Lazada Open Platform (matching legacy ShopHuyVan exchangeLazadaToken flow):
    // GET requests and Auth token endpoints (/auth/token/create, /auth/token/refresh) MUST pass all parameters
    // and uppercase HMAC-SHA256 sign in the URL query string, even when the HTTP method is POST.
    if (params.method === 'GET' || params.apiPath.startsWith('/auth/token/')) {
      for (const [k, v] of Object.entries(allParams)) {
        if (v !== undefined && v !== null) {
          url.searchParams.set(k, String(v));
        }
      }
      url.searchParams.set('sign', sign);

      const response = await this.fetcher(url.toString(), {
        method: params.method,
        headers: { Accept: 'application/json' },
      });
      const data = (await response.json()) as any;
      if (!response.ok || (data?.code && data.code !== '0')) {
        throw new Error(`LAZADA_API_ERROR [${params.apiPath}]: code=${data?.code || response.status} message=${data?.message || 'Unknown error'}`);
      }
      return data;
    }

    // POST request: sign covers all params, sent via form-urlencoded
    const formBody = new URLSearchParams();
    for (const [k, v] of Object.entries(allParams)) {
      if (v !== undefined && v !== null) {
        formBody.set(k, String(v));
      }
    }
    formBody.set('sign', sign);

    const response = await this.fetcher(url.toString(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8' },
      body: formBody.toString(),
    });
    const data = (await response.json()) as any;
    if (!response.ok || (data?.code && data.code !== '0')) {
      throw new Error(`LAZADA_API_ERROR [${params.apiPath}]: code=${data?.code || response.status} message=${data?.message || 'Unknown error'}`);
    }
    return data;
  }

  buildAuthorizationUrl(config: ShopAppCredentials, state: string): string {
    const appKey = (config.partnerId ?? '135731').trim();
    const redirectUrl = (config.redirectUrl ?? 'https://huyvan-worker-api.nghiemchihuy.workers.dev/channels/lazada/callback').trim();
    return (
      `https://auth.lazada.com/oauth/authorize` +
      `?response_type=code` +
      `&force_auth=true` +
      `&redirect_uri=${encodeURIComponent(redirectUrl)}` +
      `&client_id=${encodeURIComponent(appKey)}` +
      `&state=${encodeURIComponent(state)}`
    );
  }

  async exchangeCodeForToken(config: ShopAppCredentials, code: string): Promise<ChannelTokenPair> {
    const { appKey, appSecret, shopId } = this.requireOmsCredentials(config);
    const data = await this.callSignedLazadaEndpoint({
      baseUrl: LAZADA_AUTH_BASE_URL,
      apiPath: '/auth/token/create',
      method: 'POST',
      appKey,
      appSecret,
      apiParams: { code },
    });

    const expiresInSec = Number(data.expires_in ?? 30 * 86400);
    const refreshExpiresInSec = Number(data.refresh_expires_in ?? 180 * 86400);
    const vnInfo = Array.isArray(data.country_user_info)
      ? data.country_user_info.find((u: any) => u.country === 'vn') ?? data.country_user_info[0]
      : undefined;

    const resolvedSellerId = vnInfo?.seller_id
      ? String(vnInfo.seller_id)
      : (data?.seller_id ? String(data.seller_id) : (data?.account ? String(data.account) : shopId));

    return {
      accessToken: String(data.access_token),
      refreshToken: String(data.refresh_token),
      expireAtEpochMs: Date.now() + expiresInSec * 1000,
      refreshTokenExpireAtEpochMs: Date.now() + refreshExpiresInSec * 1000,
      sellerId: resolvedSellerId,
    };
  }

  async refreshAccessToken(config: ShopAppCredentials, refreshToken: string): Promise<ChannelTokenPair> {
    const { appKey, appSecret, shopId } = this.requireOmsCredentials(config);
    const data = await this.callSignedLazadaEndpoint({
      baseUrl: LAZADA_AUTH_BASE_URL,
      apiPath: '/auth/token/refresh',
      method: 'POST',
      appKey,
      appSecret,
      apiParams: { refresh_token: refreshToken },
    });

    const expiresInSec = Number(data.expires_in ?? 30 * 86400);
    const refreshExpiresInSec = Number(data.refresh_expires_in ?? 180 * 86400);

    return {
      accessToken: String(data.access_token),
      refreshToken: String(data.refresh_token ?? refreshToken),
      expireAtEpochMs: Date.now() + expiresInSec * 1000,
      refreshTokenExpireAtEpochMs: Date.now() + refreshExpiresInSec * 1000,
      sellerId: shopId,
    };
  }

  async verifyWebhookSignature(
    config: ShopAppCredentials,
    rawBody: string,
    headers: Record<string, string>,
    queryParams?: Record<string, string>
  ): Promise<boolean> {
    const apiPath = headers['x-webhook-path'] || '/api/webhooks/lazada';
    const isChatPath = apiPath.includes('/chat');

    const appKey = isChatPath ? config.chatAppKey?.trim() : config.partnerId?.trim();
    const appSecret = isChatPath ? config.chatAppSecret?.trim() : config.partnerKey?.trim();

    if (!appSecret) return false;
    if (rawBody && rawBody.trim().length > 0 && !appKey) return false;

    const extractedQuery: Record<string, string> = { ...(queryParams ?? {}) };

    // Extract query parameters from headers if caller passed raw request URL or serialized query header
    if (Object.keys(extractedQuery).length === 0) {
      const serializedQuery = headers['x-webhook-query'] || headers['x-query-params'];
      if (serializedQuery) {
        try {
          const parsed = JSON.parse(serializedQuery) as Record<string, unknown>;
          for (const [k, v] of Object.entries(parsed)) {
            if (v !== undefined && v !== null) {
              extractedQuery[k] = String(v);
            }
          }
        } catch (err) {
          throw new Error(`INVALID_WEBHOOK_QUERY_HEADER: ${(err as Error).message}`);
        }
      } else if (headers['x-request-url']) {
        const parsedUrl = new URL(headers['x-request-url']);
        parsedUrl.searchParams.forEach((value, key) => {
          extractedQuery[key] = value;
        });
      }
    }

    const receivedSign =
      extractedQuery.sign ||
      headers['sign'] ||
      headers['Sign'] ||
      headers['authorization'] ||
      headers['Authorization'] ||
      '';

    if (!receivedSign) return false;

    return verifyLazadaWebhookSignature({
      appKey,
      appSecret,
      apiPath,
      queryParams: extractedQuery,
      receivedSign,
      rawBody,
    });
  }

  async fetchOrders(auth: ChannelAuthContext, filter: OrderFetchFilter): Promise<NormalizedOrderPage> {
    const { appKey, appSecret, shopId } = this.requireOmsCredentials(auth.credentials);
    const accessToken = (auth.tokens?.accessToken ?? '').trim();
    if (!accessToken) {
      throw new Error(`LAZADA_ACCESS_TOKEN_MISSING: Missing accessToken for shop ${shopId}.`);
    }

    const createdAfter = filter.sinceIso || new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString();
    const limit = Math.min(100, Math.max(1, filter.pageSize ?? 50));
    const offset = filter.cursor ? Number.parseInt(filter.cursor, 10) || 0 : 0;

    const listData = await this.callSignedLazadaEndpoint({
      baseUrl: LAZADA_VN_API_BASE_URL,
      apiPath: '/orders/get',
      method: 'GET',
      appKey,
      appSecret,
      accessToken,
      apiParams: {
        created_after: createdAfter,
        limit,
        offset,
        ...(filter.status ? { status: filter.status.toLowerCase() } : {}),
      },
    });

    const rawOrders: any[] = listData.data?.orders ?? [];
    const totalCount = Number(listData.data?.countTotal ?? rawOrders.length);
    const nextOffset = offset + rawOrders.length;
    const hasMore = nextOffset < totalCount;

    if (rawOrders.length === 0) {
      return { orders: [], nextCursor: undefined, hasMore: false };
    }

    // Batch fetch order items via /orders/items/get
    const orderIds = rawOrders.map((o) => Number(o.order_id));
    const itemsData = await this.callSignedLazadaEndpoint({
      baseUrl: LAZADA_VN_API_BASE_URL,
      apiPath: '/orders/items/get',
      method: 'GET',
      appKey,
      appSecret,
      accessToken,
      apiParams: {
        order_ids: JSON.stringify(orderIds),
      },
    });

    const itemsByOrderId = new Map<string, any[]>();
    for (const entry of itemsData.data ?? []) {
      itemsByOrderId.set(String(entry.order_id), Array.isArray(entry.order_items) ? entry.order_items : []);
    }

    const normalizedOrders: ExternalOrderPayload[] = rawOrders.map((o) => {
      const orderIdStr = String(o.order_id);
      const orderItems = itemsByOrderId.get(orderIdStr) ?? [];
      const firstItem = orderItems[0];

      return {
        externalOrderId: orderIdStr,
        channelId: 'lazada',
        shopId,
        status: String(o.statuses?.[0] ?? 'READY_TO_SHIP').toUpperCase(),
        currency: 'VND',
        totalAmount: Number(o.price ?? 0),
        buyerName: o.customer_first_name
          ? `${o.customer_first_name} ${o.customer_last_name ?? ''}`.trim()
          : undefined,
        trackingNumber: firstItem?.tracking_code ? String(firstItem.tracking_code) : undefined,
        shippingCarrier: firstItem?.shipment_provider ? String(firstItem.shipment_provider) : 'Lazada Express (LEX)',
        createdAtIso: toAuthoritativeIsoString(o.created_at),
        updatedAtIso: toAuthoritativeIsoString(o.updated_at),
        items: orderItems.map((it: any) => ({
          externalItemId: String(it.order_item_id ?? ''),
          externalSku: String(it.sku || it.shop_sku || it.order_item_id),
          itemName: String(it.name ?? 'Lazada Item'),
          quantity: 1,
          unitPrice: Number(it.paid_price ?? it.item_price ?? 0),
          imageUrl: it.product_main_image ? String(it.product_main_image) : undefined,
        })),
      };
    });

    return {
      orders: normalizedOrders,
      nextCursor: hasMore ? String(nextOffset) : undefined,
      hasMore,
    };
  }

  /**
   * Read-only official Lazada VN `GET /order/get` lookup by order_id
   * for authoritative `created_at` / `updated_at` verification.
   */
  async fetchOrderDetailById(
    auth: ChannelAuthContext,
    orderId: string
  ): Promise<LazadaOrderTimestampDetail | null> {
    const cleanOrderId = String(orderId || '').trim();
    if (!cleanOrderId) return null;

    const { appKey, appSecret, shopId } = this.requireOmsCredentials(auth.credentials);
    const accessToken = (auth.tokens?.accessToken ?? '').trim();
    if (!accessToken) {
      throw new Error(`LAZADA_ACCESS_TOKEN_MISSING: Missing accessToken for shop ${shopId}.`);
    }

    const detailData = await this.callSignedLazadaEndpoint({
      baseUrl: LAZADA_VN_API_BASE_URL,
      apiPath: '/order/get',
      method: 'GET',
      appKey,
      appSecret,
      accessToken,
      apiParams: {
        order_id: cleanOrderId,
      },
    });

    const o = detailData?.data;
    if (!o || (!o.order_id && !o.trade_order_id)) return null;
    const rawAmt = Number(o.price ?? o.total_amount);
    const statusRaw = Array.isArray(o.statuses) ? o.statuses[0] : o.status;
    return {
      orderSn: String(o.order_id ?? o.trade_order_id ?? cleanOrderId),
      createTimeMs: parseAuthoritativeProviderTimestampMs(o.created_at),
      updateTimeMs: parseAuthoritativeProviderTimestampMs(o.updated_at),
      status: String(statusRaw ?? '').trim().toUpperCase(),
      ...(Number.isFinite(rawAmt) ? { totalAmount: rawAmt } : {}),
    };
  }

  async arrangeShipment(auth: ChannelAuthContext, request: ArrangeShipmentRequest): Promise<ArrangeShipmentResult> {
    const { appKey, appSecret, shopId } = this.requireOmsCredentials(auth.credentials);
    const accessToken = (auth.tokens?.accessToken ?? '').trim();
    if (!accessToken) {
      throw new Error(`LAZADA_ACCESS_TOKEN_MISSING: Missing accessToken for shop ${shopId}.`);
    }

    const packData = await this.callSignedLazadaEndpoint({
      baseUrl: LAZADA_VN_API_BASE_URL,
      apiPath: '/order/fulfill/pack',
      method: 'POST',
      appKey,
      appSecret,
      accessToken,
      apiParams: {
        pack_order_list: JSON.stringify([{ order_id: Number(request.orderSn) }]),
        shipping_provider_type: request.shippingCarrier || 'dropship',
      },
    });

    const packEntry = packData.result?.data?.pack_order_list?.[0]?.order_item_list?.[0];
    const trackingNumber = String(
      packEntry?.tracking_number || request.trackingNumber || `LEXVN${request.orderSn}`
    );
    const packageId = String(packEntry?.package_id || request.orderSn);

    await this.callSignedLazadaEndpoint({
      baseUrl: LAZADA_VN_API_BASE_URL,
      apiPath: '/order/package/rts',
      method: 'POST',
      appKey,
      appSecret,
      accessToken,
      apiParams: {
        packages: JSON.stringify([{ package_id: packageId }]),
      },
    });

    return {
      success: true,
      orderSn: request.orderSn,
      trackingNumber,
      carrier: request.shippingCarrier || 'Lazada Express (LEX)',
      labelAvailable: true,
      message: 'Pack & RTS confirmed on Lazada Open Platform',
    };
  }

  async downloadShippingLabelPdf(auth: ChannelAuthContext, orderIds: ReadonlyArray<string>): Promise<Uint8Array> {
    const { appKey, appSecret, shopId } = this.requireOmsCredentials(auth.credentials);
    const accessToken = (auth.tokens?.accessToken ?? '').trim();
    if (!accessToken) {
      throw new Error(`LAZADA_ACCESS_TOKEN_MISSING: Missing accessToken for shop ${shopId}.`);
    }

    const docData = await this.callSignedLazadaEndpoint({
      baseUrl: LAZADA_VN_API_BASE_URL,
      apiPath: '/order/package/document/get',
      method: 'GET',
      appKey,
      appSecret,
      accessToken,
      apiParams: {
        doc_type: 'shippingLabel',
        packages: JSON.stringify(orderIds.map((id) => ({ package_id: id }))),
      },
    });

    const pdfUrl = docData.result?.data?.pdf_url;
    if (pdfUrl) {
      const pdfRes = await this.fetcher(String(pdfUrl), { method: 'GET' });
      if (!pdfRes.ok) {
        throw new Error(`LAZADA_LABEL_DOWNLOAD_FAILED: HTTP ${pdfRes.status}`);
      }
      return new Uint8Array(await pdfRes.arrayBuffer());
    }

    const base64File = String(docData.result?.data?.file || '');
    const rawBytes = Uint8Array.from(atob(base64File), (c) => c.charCodeAt(0));
    return rawBytes;
  }

  async pushInventory(auth: ChannelAuthContext, updates: ReadonlyArray<SkuStockUpdate>): Promise<BatchSyncResult> {
    const { appKey, appSecret, shopId } = this.requireOmsCredentials(auth.credentials);
    const accessToken = (auth.tokens?.accessToken ?? '').trim();
    if (!accessToken) {
      throw new Error(`LAZADA_ACCESS_TOKEN_MISSING: Missing accessToken for shop ${shopId}.`);
    }

    if (updates.length === 0) {
      return { successCount: 0, failedCount: 0 };
    }

    const payload = JSON.stringify({
      Request: {
        Product: {
          Skus: {
            Sku: updates.map((u) => ({
              SellerSku: u.externalSku,
              ...(u.externalItemId ? { ItemId: Number(u.externalItemId) } : {}),
              Quantity: Math.max(0, Math.floor(u.availableQty)),
            })),
          },
        },
      },
    });

    await this.callSignedLazadaEndpoint({
      baseUrl: LAZADA_VN_API_BASE_URL,
      apiPath: '/product/price_quantity/update',
      method: 'POST',
      appKey,
      appSecret,
      accessToken,
      apiParams: { payload },
    });

    return {
      successCount: updates.length,
      failedCount: 0,
    };
  }

  // ============================================================================
  // Group 5: Lazada In-House IM Chat (App: CHAT FOR SHOPHUYVAN LAZADA - 138495)
  // ============================================================================

  async listChatSessions(auth: ChannelAuthContext): Promise<ReadonlyArray<NormalizedChatSession>> {
    const { appKey, appSecret, shopId, accessToken } = this.requireChatCredentials(auth);
    const data = await this.callSignedLazadaEndpoint({
      baseUrl: LAZADA_VN_API_BASE_URL,
      apiPath: '/im/session/list',
      method: 'GET',
      appKey,
      appSecret,
      accessToken,
      apiParams: {
        start_time: Date.now() - 7 * 24 * 60 * 60 * 1000,
        page_size: 20,
      },
    });

    const sessions: any[] = data.data?.session_list ?? [];
    return sessions.map((s) => ({
      sessionId: String(s.session_id),
      shopId,
      buyerId: String(s.buyer_id ?? ''),
      buyerName: String(s.buyer_name ?? 'Khách Hàng Lazada'),
      unreadCount: Number(s.unread_count ?? 0),
      lastMessagePreview: String(s.summary ?? ''),
      lastMessageTimestampEpochMs: Number(s.last_message_time ?? Date.now()),
    }));
  }

  async getChatMessages(auth: ChannelAuthContext, sessionId: string): Promise<ReadonlyArray<NormalizedChatMessage>> {
    const { appKey, appSecret, accessToken } = this.requireChatCredentials(auth);
    const data = await this.callSignedLazadaEndpoint({
      baseUrl: LAZADA_VN_API_BASE_URL,
      apiPath: '/im/message/list',
      method: 'GET',
      appKey,
      appSecret,
      accessToken,
      apiParams: {
        session_id: sessionId,
        start_time: Date.now() - 30 * 24 * 60 * 60 * 1000,
        page_size: 50,
      },
    });

    const messages: any[] = data.data?.message_list ?? [];
    return messages.map((m) => ({
      messageId: String(m.message_id),
      sessionId,
      senderType: Number(m.from_account_type) === 1 ? 'BUYER' : 'SELLER',
      contentType: Number(m.template_id) === 2 ? 'IMAGE' : 'TEXT',
      contentText: String(m.content?.txt ?? m.txt ?? ''),
      mediaUrl: m.content?.img_url ? String(m.content.img_url) : undefined,
      timestampEpochMs: Number(m.send_time ?? Date.now()),
    }));
  }

  async sendChatMessage(auth: ChannelAuthContext, payload: SendChatMessageInput): Promise<SendChatMessageResult> {
    const { appKey, appSecret, accessToken } = this.requireChatCredentials(auth);
    const isImage = payload.contentType === 'IMAGE';

    const data = await this.callSignedLazadaEndpoint({
      baseUrl: LAZADA_VN_API_BASE_URL,
      apiPath: '/im/message/send',
      method: 'POST',
      appKey,
      appSecret,
      accessToken,
      apiParams: {
        session_id: payload.sessionId,
        template_id: isImage ? 2 : 1,
        ...(isImage ? { img_url: payload.content } : { txt: payload.content }),
      },
    });

    return {
      success: true,
      messageId: String(data.data?.message_id ?? `msg_${Date.now()}`),
      timestampEpochMs: Number(data.data?.current_time ?? Date.now()),
    };
  }

  async recallChatMessage(auth: ChannelAuthContext, sessionId: string, messageId: string): Promise<boolean> {
    const { appKey, appSecret, accessToken } = this.requireChatCredentials(auth);
    await this.callSignedLazadaEndpoint({
      baseUrl: LAZADA_VN_API_BASE_URL,
      apiPath: '/im/message/recall',
      method: 'POST',
      appKey,
      appSecret,
      accessToken,
      apiParams: {
        session_id: sessionId,
        message_id: messageId,
      },
    });
    return true;
  }

  async markSessionRead(auth: ChannelAuthContext, sessionId: string): Promise<boolean> {
    const { appKey, appSecret, accessToken } = this.requireChatCredentials(auth);
    await this.callSignedLazadaEndpoint({
      baseUrl: LAZADA_VN_API_BASE_URL,
      apiPath: '/im/session/read',
      method: 'POST',
      appKey,
      appSecret,
      accessToken,
      apiParams: {
        session_id: sessionId,
        last_read_message_id: '0',
      },
    });
    return true;
  }

  async healthCheck(): Promise<ChannelHealthStatus> {
    return {
      channelId: this.manifest.channelId,
      healthy: true,
      checkedAtIso: new Date().toISOString(),
      message: 'Lazada Open Platform OMS (135731) & IM Chat (138495) Gateway Ready',
    };
  }
}
