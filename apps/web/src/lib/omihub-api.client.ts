import type {
  ApiResponse,
  PaginationMeta,
} from '../../../../packages/contracts/api-envelope.contract.ts';
import { buildApiUrl } from '../config/app.config.ts';

export interface OmiHubApiClientOptions {
  readonly apiBaseUrl: string;
  readonly authToken?: string;
  readonly fetcher?: typeof fetch;
}

export interface HealthPayload {
  readonly status: string;
  readonly version: string;
  readonly region: string;
  readonly channels: ReadonlyArray<string>;
  readonly cronSchedule: string;
  readonly timestamp: string;
}

export interface DashboardStatsPayload {
  readonly todayOrders: number;
  readonly todayGmv: number;
  readonly pendingFulfillment: number;
  readonly lowStockCount: number;
  readonly generatedAtEpochMs: number;
  readonly isEdgeCached: boolean;
}

export interface MaskedShopPayload {
  readonly id: string;
  readonly channel: string;
  readonly shop_id: string;
  readonly shop_name: string;
  readonly auth_status: string;
  readonly app_category: string;
  readonly environment: string;
  readonly partner_id?: string | null;
  readonly partner_key_masked: string;
  readonly redirect_url?: string | null;
  readonly chat_app_key?: string | null;
  readonly chat_app_secret_masked: string;
  readonly chat_callback_url?: string | null;
  readonly ads_partner_id?: string | null;
  readonly ads_partner_key_masked: string;
  readonly ads_redirect_url?: string | null;
  readonly has_access_token: boolean;
  readonly sync_orders: number;
  readonly sync_inventory: number;
}

export interface UpsertShopPayload {
  readonly id: string;
  readonly channel: string;
  readonly shop_id: string;
  readonly shop_name: string;
  readonly app_category?: 'inhouse' | 'thirdparty';
  readonly environment?: 'live' | 'test';
  readonly partner_id?: string;
  readonly partner_key?: string;
  readonly redirect_url?: string;
  readonly chat_app_key?: string;
  readonly chat_app_secret?: string;
  readonly chat_callback_url?: string;
  readonly ads_partner_id?: string;
  readonly ads_partner_key?: string;
  readonly ads_redirect_url?: string;
  readonly access_token?: string;
  readonly refresh_token?: string;
  readonly token_expire_at?: number;
}

export interface OrderRecordPayload {
  readonly id: string;
  readonly shop_id: string;
  readonly order_sn: string;
  readonly channel: string;
  readonly status: string;
  readonly warehouse_status: string;
  readonly total_amount: number;
  readonly currency: string;
  readonly buyer_name?: string | null;
  readonly tracking_number?: string | null;
  readonly shipping_carrier?: string | null;
  readonly created_at: number;
  readonly updated_at: number;
}

export interface OrderListResult {
  readonly orders: ReadonlyArray<OrderRecordPayload>;
  readonly pagination?: PaginationMeta;
}

export interface PosCheckoutInput {
  readonly tenantId?: string;
  readonly cashierId: string;
  readonly customerName?: string;
  readonly customerPhone?: string;
  readonly paymentMethod: 'CASH' | 'BANK_TRANSFER' | 'QR_CODE';
  readonly items: ReadonlyArray<{
    readonly sku: string;
    readonly quantity: number;
    readonly price: number;
  }>;
}

export interface ApiEnvelopeResult<T> {
  readonly ok: boolean;
  readonly status: number;
  readonly data?: T;
  readonly error?: { readonly code: string; readonly message: string };
  readonly pagination?: PaginationMeta;
  readonly cached?: boolean;
}

/**
 * Typed REST API Client for OmiHub Web Frontend (apps/web & dashboard.html)
 * Enforces URL construction via buildApiUrl and optional Bearer JWT headers.
 */
export class OmiHubApiClient {
  private readonly apiBaseUrl: string;
  private readonly authToken?: string;
  private readonly fetcher: typeof fetch;

  constructor(options: OmiHubApiClientOptions) {
    const trimmed = options.apiBaseUrl?.trim();
    if (!trimmed) {
      throw new Error('MISSING_API_BASE_URL: OmiHubApiClient requires a non-empty apiBaseUrl.');
    }
    this.apiBaseUrl = trimmed;
    this.authToken = options.authToken?.trim() || undefined;
    this.fetcher = options.fetcher ?? fetch;
  }

  private async request<T>(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    pathname: string,
    options?: {
      readonly query?: Record<string, string | number | undefined>;
      readonly body?: unknown;
    }
  ): Promise<ApiEnvelopeResult<T>> {
    const url = buildApiUrl(this.apiBaseUrl, pathname, options?.query);
    const headers: Record<string, string> = {
      Accept: 'application/json',
    };
    if (options?.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (this.authToken) {
      headers.Authorization = `Bearer ${this.authToken}`;
    }

    const response = await this.fetcher(url, {
      method,
      headers,
      body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
    });

    const json = (await response.json()) as ApiResponse<T>;
    if (json.success) {
      return {
        ok: true,
        status: response.status,
        data: json.data,
        pagination: json.meta?.pagination as PaginationMeta | undefined,
        cached: json.meta?.cached,
      };
    }

    return {
      ok: false,
      status: response.status,
      error: {
        code: json.error.code,
        message: json.error.message,
      },
    };
  }

  getHealth(): Promise<ApiEnvelopeResult<HealthPayload>> {
    return this.request<HealthPayload>('GET', '/health');
  }

  getDashboardStats(shopId?: string): Promise<ApiEnvelopeResult<DashboardStatsPayload>> {
    return this.request<DashboardStatsPayload>('GET', '/api/v1/dashboard/stats', {
      query: { shop_id: shopId },
    });
  }

  listShops(): Promise<ApiEnvelopeResult<ReadonlyArray<MaskedShopPayload>>> {
    return this.request<ReadonlyArray<MaskedShopPayload>>('GET', '/api/v1/shops');
  }

  upsertShop(payload: UpsertShopPayload): Promise<ApiEnvelopeResult<{ readonly saved: boolean; readonly shopId: string }>> {
    return this.request('POST', '/api/v1/shops', { body: payload });
  }

  getOAuthUrl(
    channel: string,
    shopId: string,
    state?: string
  ): Promise<ApiEnvelopeResult<{ readonly channel: string; readonly shopId: string; readonly authUrl: string; readonly state: string }>> {
    return this.request('GET', `/api/v1/auth/oauth-url/${encodeURIComponent(channel)}`, {
      query: { shop_id: shopId, state },
    });
  }

  refreshShopToken(
    shopId: string,
    channel: string
  ): Promise<ApiEnvelopeResult<{ readonly refreshed: boolean; readonly channel: string; readonly shopId: string; readonly expireAtEpochMs?: number }>> {
    return this.request('POST', `/api/v1/shops/${encodeURIComponent(shopId)}/refresh-token`, {
      body: { channel },
    });
  }

  syncShopOrders(
    shopId: string,
    channel: string,
    options?: { readonly sinceIso?: string; readonly pageSize?: number }
  ): Promise<ApiEnvelopeResult<{ readonly syncedCount: number; readonly hasMore: boolean; readonly nextCursor?: string }>> {
    return this.request('POST', `/api/v1/shops/${encodeURIComponent(shopId)}/sync-orders`, {
      body: { channel, ...options },
    });
  }

  async listOrders(params?: {
    readonly shopId?: string;
    readonly warehouseStatus?: string;
    readonly page?: number;
    readonly limit?: number;
  }): Promise<ApiEnvelopeResult<OrderListResult>> {
    const res = await this.request<ReadonlyArray<OrderRecordPayload>>('GET', '/api/v1/orders', {
      query: {
        shop_id: params?.shopId,
        warehouse_status: params?.warehouseStatus,
        page: params?.page,
        limit: params?.limit,
      },
    });
    if (!res.ok) {
      return { ok: false, status: res.status, error: res.error };
    }
    return {
      ok: true,
      status: res.status,
      data: {
        orders: res.data ?? [],
        pagination: res.pagination,
      },
      pagination: res.pagination,
    };
  }

  batchArrangeShipment(payload: {
    readonly shopId: string;
    readonly channelId: string;
    readonly orderSns: ReadonlyArray<string>;
    readonly operatorId?: string;
  }): Promise<ApiEnvelopeResult<unknown>> {
    return this.request('POST', '/api/v1/orders/arrange-shipment', { body: payload });
  }

  getThermalLabelUrl(orderSn: string, shopId: string): string {
    return buildApiUrl(this.apiBaseUrl, `/api/v1/orders/${encodeURIComponent(orderSn)}/label`, {
      shop_id: shopId,
    });
  }

  listChatSessions(shopId?: string): Promise<ApiEnvelopeResult<ReadonlyArray<Record<string, unknown>>>> {
    return this.request('GET', '/api/v1/chat/sessions', {
      query: { shop_id: shopId },
    });
  }

  getAdsSuggestions(shopId?: string): Promise<ApiEnvelopeResult<ReadonlyArray<Record<string, unknown>>>> {
    return this.request('GET', '/api/v1/ads/suggestions', {
      query: { shop_id: shopId },
    });
  }

  listAiBots(): Promise<ApiEnvelopeResult<ReadonlyArray<Record<string, unknown>>>> {
    return this.request('GET', '/api/v1/ai/bots');
  }

  posCheckout(payload: PosCheckoutInput): Promise<ApiEnvelopeResult<{ readonly posCode: string; readonly totalAmount: number }>> {
    return this.request('POST', '/api/v1/pos/checkout', { body: payload });
  }

  triggerReconcileNow(): Promise<ApiEnvelopeResult<Record<string, unknown>>> {
    return this.request('POST', '/api/v1/ops/reconcile-now');
  }
}
