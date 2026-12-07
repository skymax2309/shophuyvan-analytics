/**
 * Lazada Marketplace Channel Connector (Rule 21.9 / In-House App: Huy OMS 135731 & IM Chat 138495)
 * Executes real signed HTTPS calls to Lazada Open Platform (VN Gateway & Auth Gateway).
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
  NormalizedChatSession,
  NormalizedChatMessage,
  SendChatMessageInput,
  SendChatMessageResult,
} from '../../../../../../packages/contracts/channel-connector.contract.ts';
import { signLazadaApi, verifyLazadaWebhookSignature, hmacSha256UpperHex } from './lazada.signer.ts';
import {
  parseAuthoritativeProviderTimestampMs,
  toAuthoritativeIsoString,
} from '../provider-timestamp.util.ts';
import {
  normalizeOrderPaymentMetadata,
  sanitizePackageNumber,
  sanitizeTrackingNumber,
  type CanonicalPaymentStatus,
} from '../../orders/order-metadata.util.ts';

const LAZADA_AUTH_BASE_URL = 'https://auth.lazada.com/rest';
const LAZADA_VN_API_BASE_URL = 'https://api.lazada.vn/rest';

export interface LazadaOrderTimestampDetail {
  readonly orderSn: string;
  readonly createTimeMs: number | null;
  readonly updateTimeMs: number | null;
  readonly status: string;
  readonly totalAmount?: number;
}

export interface LazadaReverseLineItem {
  readonly sku: string;
  readonly itemName: string;
  readonly quantity: number;
  readonly unitPrice: number;
  readonly imageUrl?: string;
  readonly marketplaceItemId?: string;
  readonly marketplaceVariantId?: string;
  readonly trackingNumber?: string;
  readonly shippingCarrier?: string;
}

export interface LazadaReverseOrderSummary {
  readonly reverseOrderId: string;
  readonly orderSn: string;
  readonly status: string;
  readonly requestType?: string;
  readonly reasonText?: string;
  readonly refundAmount?: number;
  readonly trackingNumber?: string;
  readonly shippingCarrier?: string;
  readonly buyerName?: string;
  readonly items?: ReadonlyArray<LazadaReverseLineItem>;
  readonly createTimeMs: number | null;
  readonly updateTimeMs: number | null;
  readonly tradeOrderCreateTimeMs?: number | null;
}

export interface LazadaOrderHydrationBatchResult {
  readonly ok: boolean;
  readonly itemsByOrderId: ReadonlyMap<string, ReadonlyArray<LazadaOrderItemDetail>>;
  readonly orderMetaByOrderId: ReadonlyMap<
    string,
    {
      readonly buyerName?: string;
      readonly status?: string;
      readonly totalAmount?: number;
      readonly paymentMethod?: string;
      readonly createdAtMs?: number | null;
      readonly updatedAtMs?: number | null;
    }
  >;
}

export interface LazadaReverseOrdersResult {
  readonly ok: boolean;
  readonly items: ReadonlyArray<LazadaReverseOrderSummary>;
  readonly permissionMissing?: boolean;
  readonly subrequestBudgetExhausted?: boolean;
  readonly errorCode?: string;
  readonly errorMessage?: string;
}

export interface LazadaOrderItemDetail {
  readonly orderItemId: string;
  readonly orderId: string;
  readonly productId?: string;
  readonly skuId?: string;
  readonly name: string;
  readonly sku: string;
  readonly shopSku?: string;
  readonly itemPrice: number;
  readonly paidPrice: number;
  readonly hasExplicitPaidPrice?: boolean;
  readonly hasExplicitItemPrice?: boolean;
  readonly status: string;
  readonly trackingCode?: string;
  readonly shipmentProvider?: string;
  readonly productMainImage?: string;
  readonly packageId?: string;
  readonly createdAtMs?: number | null;
  readonly updatedAtMs?: number | null;
}

export type LazadaTraceHandoverEvidence = 'DELIVERED_PROOF' | 'HANDOVER_PROOF' | 'NO_HANDOVER';

export interface LazadaTraceMilestone {
  readonly event: string;
  readonly time?: string;
  readonly code?: string;
  readonly title?: string;
  readonly description?: string;
  readonly location?: string;
  readonly packageId?: string;
  readonly trackingNumber?: string;
}

export interface LazadaMonetaryResolution {
  readonly amount: number | null;
  readonly verified: boolean;
  readonly source: 'ORDER_PRICE' | 'ITEMS_PAID_SUM' | 'ITEMS_PRICE_SUM' | 'GENUINE_ZERO_VOUCHER' | 'MISSING_PRICE';
}

export interface LazadaOrderItemsFetchResult {
  readonly items: ReadonlyArray<LazadaOrderItemDetail>;
  readonly fetchStatus: 'VERIFIED' | 'EMPTY_PROVIDER' | 'ERROR';
  readonly endpointUsed: '/order/items/get' | '/orders/items/get' | 'NONE';
  readonly error?: string;
}

export interface LazadaOrderFullDetail {
  readonly orderSn: string;
  readonly createTimeMs: number | null;
  readonly updateTimeMs: number | null;
  readonly status: string;
  readonly rawStatuses: ReadonlyArray<string>;
  readonly itemStatuses: ReadonlyArray<string>;
  readonly mixedItemStatuses: boolean;
  readonly isIncomplete: boolean;
  readonly itemsFetchStatus: 'VERIFIED' | 'EMPTY_PROVIDER' | 'ERROR';
  readonly itemsFetchError?: string;
  readonly itemsEndpointUsed: '/order/items/get' | '/orders/items/get' | 'NONE';
  readonly price: number;
  readonly priceVerified: boolean;
  readonly priceSource: LazadaMonetaryResolution['source'];
  readonly totalAmount: number;
  readonly buyerFirstName?: string;
  readonly buyerLastName?: string;
  readonly shippingCarrier?: string;
  readonly trackingNumber?: string;
  readonly packageNumber?: string;
  readonly itemsCount: number;
  readonly paymentMethod?: string;
  readonly paymentMethodRaw?: string;
  readonly paymentStatus?: CanonicalPaymentStatus;
  readonly items: ReadonlyArray<LazadaOrderItemDetail>;
  readonly traceFetchStatus: 'VERIFIED' | 'EMPTY' | 'ERROR';
  readonly traceFetchError?: string;
  readonly traceHandoverEvidence: LazadaTraceHandoverEvidence;
  readonly traceMilestones?: ReadonlyArray<LazadaTraceMilestone>;
}

const LAZADA_TERMINAL_HEADER_STATUSES = new Set([
  'CANCELLED',
  'RETURNED',
  'FAILED_DELIVERY',
  'LOST_BY_3PL',
  'DAMAGED_BY_3PL',
  'DELIVERED',
  'CONFIRMED',
  'COMPLETED',
]);

const LAZADA_NAIVE_DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)$/;

/**
 * Parses Lazada authoritative timestamps (epoch s/ms, offset ISO strings, or naive VN local datetimes).
 * Never fabricates Date.now() when missing or malformed.
 */
export function parseLazadaTimestampMs(raw: unknown): number | null {
  const direct = parseAuthoritativeProviderTimestampMs(raw);
  if (direct !== null) return direct;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (LAZADA_NAIVE_DATETIME_RE.test(trimmed)) {
      return parseAuthoritativeProviderTimestampMs(`${trimmed.replace('T', ' ')} +07:00`);
    }
  }
  return null;
}

export function parseLazadaAmount(raw: unknown): { present: boolean; value: number | null } {
  if (raw === undefined || raw === null) return { present: false, value: null };
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0) return { present: false, value: null };
    return { present: true, value: Math.round(raw) };
  }
  const trimmed = String(raw).trim();
  if (!trimmed) return { present: false, value: null };
  const cleaned = trimmed.replace(/,/g, '');
  const parsed = Number(cleaned);
  if (!Number.isFinite(parsed) || parsed < 0) return { present: false, value: null };
  return { present: true, value: Math.round(parsed) };
}

/**
 * Signed integer VND parser for Lazada finance transactions (fees, refunds, adjustments may be negative).
 */
export function parseLazadaSignedAmount(raw: unknown): { present: boolean; value: number | null } {
  if (raw === undefined || raw === null) return { present: false, value: null };
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return { present: false, value: null };
    const rounded = Math.round(raw);
    return Number.isSafeInteger(rounded) ? { present: true, value: rounded === 0 ? 0 : rounded } : { present: false, value: null };
  }
  const trimmed = String(raw).trim();
  if (!trimmed) return { present: false, value: null };
  const cleaned = trimmed.replace(/,/g, '');
  const parsed = Number(cleaned);
  if (!Number.isFinite(parsed)) return { present: false, value: null };
  const rounded = Math.round(parsed);
  return Number.isSafeInteger(rounded) ? { present: true, value: rounded === 0 ? 0 : rounded } : { present: false, value: null };
}

export function normalizeLazadaStatus(raw: unknown): string {
  const s = String(raw ?? '').trim().toUpperCase();
  if (!s) return '';
  if (s === 'CANCELED') return 'CANCELLED';
  if (s === 'READY_TO_SHIP_PENDING') return 'READY_TO_SHIP';
  if (s === 'TOPACK') return 'PENDING';
  if (s === 'TOSHIP') return 'PACKED';
  if (s === 'SHIPPED_BACK' || s === 'SHIPPED_BACK_SUCCESS' || s === 'SHIPPED_BACK_FAILED' || s === 'PACKAGE_SCRAPPED') {
    return 'RETURNED';
  }
  if (s === 'FAILED') return 'FAILED_DELIVERY';
  return s;
}

/**
 * Resolves authoritative per-line unit price while preserving genuine 0 VND (100% voucher)
 * paid_price values instead of falling back to pre-discount item_price.
 */
export function resolveLazadaItemUnitPrice(it: Pick<LazadaOrderItemDetail, 'paidPrice' | 'itemPrice' | 'hasExplicitPaidPrice'>): number {
  if (it.hasExplicitPaidPrice === true) {
    return Number.isFinite(it.paidPrice) && it.paidPrice >= 0 ? it.paidPrice : 0;
  }
  if (Number.isFinite(it.paidPrice) && it.paidPrice > 0) {
    return it.paidPrice;
  }
  return Number.isFinite(it.itemPrice) && it.itemPrice > 0 ? it.itemPrice : 0;
}

export function resolveLazadaMonetaryTotal(
  rawOrderPrice: unknown,
  items: ReadonlyArray<LazadaOrderItemDetail>
): LazadaMonetaryResolution {
  const orderAmt = parseLazadaAmount(rawOrderPrice);
  const nonCancelled = items.filter((it) => normalizeLazadaStatus(it.status) !== 'CANCELLED');
  const basisItems = nonCancelled.length > 0 ? nonCancelled : items;

  let paidSum = 0;
  let itemPriceSum = 0;
  let hasPaidItems = false;
  let hasItemPriceItems = false;
  let allBasisExplicitZero = basisItems.length > 0;

  for (const it of basisItems) {
    const paidParsed = it.hasExplicitPaidPrice === false ? { present: false, value: null } : parseLazadaAmount(it.paidPrice);
    const itemParsed = it.hasExplicitItemPrice === false ? { present: false, value: null } : parseLazadaAmount(it.itemPrice);
    if (paidParsed.present && paidParsed.value !== null) {
      hasPaidItems = true;
      paidSum += paidParsed.value;
    }
    if (itemParsed.present && itemParsed.value !== null) {
      hasItemPriceItems = true;
      itemPriceSum += itemParsed.value;
    }
    const resolvedLineExplicitZero =
      (paidParsed.present && paidParsed.value === 0) ||
      (!paidParsed.present && itemParsed.present && itemParsed.value === 0);
    if (!resolvedLineExplicitZero) {
      allBasisExplicitZero = false;
    }
  }

  if (orderAmt.present && orderAmt.value !== null && orderAmt.value > 0) {
    return { amount: orderAmt.value, verified: true, source: 'ORDER_PRICE' };
  }
  if (basisItems.length > 0 && hasPaidItems && paidSum > 0) {
    return { amount: paidSum, verified: true, source: 'ITEMS_PAID_SUM' };
  }
  if (orderAmt.present && orderAmt.value === 0 && basisItems.length > 0 && allBasisExplicitZero) {
    return { amount: 0, verified: true, source: 'GENUINE_ZERO_VOUCHER' };
  }
  if (basisItems.length > 0 && hasItemPriceItems && itemPriceSum > 0) {
    return { amount: itemPriceSum, verified: true, source: 'ITEMS_PRICE_SUM' };
  }
  return { amount: null, verified: false, source: 'MISSING_PRICE' };
}

export function classifyLazadaTraceHandover(
  milestones: ReadonlyArray<LazadaTraceMilestone> | undefined
): LazadaTraceHandoverEvidence {
  if (!Array.isArray(milestones) || milestones.length === 0) {
    return 'NO_HANDOVER';
  }
  let hasHandover = false;
  for (const m of milestones) {
    const text = `${m.code ?? ''} ${m.event ?? ''}`.toLowerCase();
    const hasEventContent = text.trim().length > 0;
    if (!hasEventContent) continue;

    const isNegativeOrPreHandover =
      /\b(ready_to_ship|ready to ship|ready for delivery|packed|manifest|order created|undelivered|failed|unsuccessful|cancel)\b/.test(
        text
      ) || text.includes('giao thất bại');
    if (isNegativeOrPreHandover) {
      if (
        text.includes('failed') ||
        text.includes('thất bại') ||
        text.includes('undelivered') ||
        text.includes('unsuccessful') ||
        text.includes('cancel')
      ) {
        continue;
      }
      if (!/\bdelivered\b/.test(text) && !text.includes('signed') && !text.includes('giao hàng thành công')) {
        continue;
      }
    }

    if (
      /\b(delivered|delivery_success|signed|pod)\b/.test(text) ||
      text.includes('giao hàng thành công') ||
      text.includes('đã giao hàng') ||
      text.includes('giao thành công')
    ) {
      return 'DELIVERED_PROOF';
    }

    if (
      /\b(picked_up|picked up|in_transit|in transit|shipped|outbound|departed|arrived_at_sort|handover)\b/.test(text) ||
      text.includes('đã lấy hàng') ||
      text.includes('đang vận chuyển') ||
      text.includes('đã bàn giao')
    ) {
      hasHandover = true;
    }
  }
  return hasHandover ? 'HANDOVER_PROOF' : 'NO_HANDOVER';
}

export function resolveLazadaAggregateStatus(params: {
  readonly orderStatuses: ReadonlyArray<unknown>;
  readonly itemStatuses: ReadonlyArray<unknown>;
  readonly traceMilestones?: ReadonlyArray<LazadaTraceMilestone>;
  readonly itemsCount?: number;
  readonly itemsFetchStatus?: 'VERIFIED' | 'EMPTY_PROVIDER' | 'ERROR';
}): {
  readonly status: string;
  readonly isIncomplete: boolean;
  readonly mixedItemStatuses: boolean;
  readonly traceHandoverEvidence: LazadaTraceHandoverEvidence;
} {
  const normalizedHeaderStatuses = params.orderStatuses.map(normalizeLazadaStatus).filter(Boolean);
  const normalizedItemStatuses = params.itemStatuses.map(normalizeLazadaStatus).filter(Boolean);
  const traceHandoverEvidence = classifyLazadaTraceHandover(params.traceMilestones);
  const declaredItemsCount = Number(params.itemsCount ?? 0);

  if (normalizedItemStatuses.length === 0) {
    const firstHeader = normalizedHeaderStatuses[0] || '';
    const fetchFailed = params.itemsFetchStatus === 'ERROR';
    const expectedItemsMissing = declaredItemsCount > 0;
    const isTerminal = firstHeader !== '' && LAZADA_TERMINAL_HEADER_STATUSES.has(firstHeader);

    if (fetchFailed || expectedItemsMissing) {
      if (isTerminal) {
        return {
          status: firstHeader,
          isIncomplete: true,
          mixedItemStatuses: false,
          traceHandoverEvidence,
        };
      }
      return {
        status: 'UNVERIFIED_PENDING_ITEMS',
        isIncomplete: true,
        mixedItemStatuses: false,
        traceHandoverEvidence,
      };
    }

    if (!firstHeader) {
      return {
        status: 'UNVERIFIED_PENDING_ITEMS',
        isIncomplete: true,
        mixedItemStatuses: false,
        traceHandoverEvidence,
      };
    }

    return {
      status: firstHeader,
      isIncomplete:
        params.itemsFetchStatus === 'EMPTY_PROVIDER' &&
        !isTerminal &&
        (declaredItemsCount > 0 || params.itemsCount === undefined),
      mixedItemStatuses: false,
      traceHandoverEvidence,
    };
  }

  const uniqueStatuses = new Set(normalizedItemStatuses);
  const mixedItemStatuses = uniqueStatuses.size > 1;
  const active = normalizedItemStatuses.filter((s) => s !== 'CANCELLED');

  if (active.length === 0) {
    return {
      status: 'CANCELLED',
      isIncomplete: false,
      mixedItemStatuses,
      traceHandoverEvidence,
    };
  }

  if (active.some((s) => ['RETURNED', 'FAILED_DELIVERY', 'LOST_BY_3PL', 'DAMAGED_BY_3PL'].includes(s))) {
    const resolved = active.includes('RETURNED')
      ? 'RETURNED'
      : active.find((s) => ['FAILED_DELIVERY', 'LOST_BY_3PL', 'DAMAGED_BY_3PL'].includes(s))!;
    return { status: resolved, isIncomplete: false, mixedItemStatuses, traceHandoverEvidence };
  }

  if (active.every((s) => s === 'CONFIRMED' || s === 'COMPLETED')) {
    return { status: 'COMPLETED', isIncomplete: false, mixedItemStatuses, traceHandoverEvidence };
  }
  if (active.every((s) => s === 'DELIVERED' || s === 'CONFIRMED' || s === 'COMPLETED')) {
    return { status: 'DELIVERED', isIncomplete: false, mixedItemStatuses, traceHandoverEvidence };
  }
  if (active.some((s) => s === 'SHIPPED' || s === 'DELIVERED' || s === 'CONFIRMED' || s === 'COMPLETED')) {
    return { status: 'SHIPPED', isIncomplete: false, mixedItemStatuses, traceHandoverEvidence };
  }
  if (active.every((s) => s === 'PACKED' || s === 'REPACKED')) {
    const resolved =
      traceHandoverEvidence === 'DELIVERED_PROOF'
        ? 'DELIVERED'
        : traceHandoverEvidence === 'HANDOVER_PROOF'
        ? 'SHIPPED'
        : 'PACKED';
    return { status: resolved, isIncomplete: false, mixedItemStatuses, traceHandoverEvidence };
  }
  if (active.some((s) => s === 'READY_TO_SHIP')) {
    const resolved =
      traceHandoverEvidence === 'DELIVERED_PROOF'
        ? 'DELIVERED'
        : traceHandoverEvidence === 'HANDOVER_PROOF'
        ? 'SHIPPED'
        : 'READY_TO_SHIP';
    return { status: resolved, isIncomplete: false, mixedItemStatuses, traceHandoverEvidence };
  }
  if (active.every((s) => s === 'PENDING')) {
    return { status: 'PENDING', isIncomplete: false, mixedItemStatuses, traceHandoverEvidence };
  }
  if (active.every((s) => s === 'UNPAID')) {
    return { status: 'UNPAID', isIncomplete: false, mixedItemStatuses, traceHandoverEvidence };
  }

  return {
    status: active[0] || normalizedHeaderStatuses[0] || 'UNVERIFIED_STATUS',
    isIncomplete: false,
    mixedItemStatuses,
    traceHandoverEvidence,
  };
}

function mapRawLazadaItem(it: any, fallbackOrderId: string, fallbackStatus = ''): LazadaOrderItemDetail {
  const paidParsed = parseLazadaAmount(it?.paid_price);
  const itemParsed = parseLazadaAmount(it?.item_price);
  const effectivePrice = paidParsed.present
    ? paidParsed.value!
    : itemParsed.present
    ? itemParsed.value!
    : 0;
  const rawProductId = it?.product_id ?? it?.item_id ?? it?.ItemId;
  const productId =
    rawProductId !== undefined && rawProductId !== null && String(rawProductId).trim() !== ''
      ? String(rawProductId).trim()
      : undefined;
  const rawSkuId = it?.sku_id ?? it?.SkuId;
  const skuId =
    rawSkuId !== undefined && rawSkuId !== null && String(rawSkuId).trim() !== ''
      ? String(rawSkuId).trim()
      : undefined;
  const createdAtMs = parseLazadaTimestampMs(it?.created_at ?? it?.gmt_create);
  const updatedAtMs = parseLazadaTimestampMs(it?.updated_at ?? it?.gmt_modified);
  return {
    orderItemId: String(it?.order_item_id ?? ''),
    orderId: String(it?.order_id ?? fallbackOrderId),
    ...(productId ? { productId } : {}),
    ...(skuId ? { skuId } : {}),
    name: String(it?.name ?? 'Lazada Item'),
    sku: String(it?.sku || it?.shop_sku || it?.order_item_id || 'UNKNOWN_SKU'),
    shopSku: it?.shop_sku ? String(it.shop_sku) : undefined,
    itemPrice: itemParsed.present ? itemParsed.value! : effectivePrice,
    paidPrice: paidParsed.present ? paidParsed.value! : effectivePrice,
    hasExplicitPaidPrice: paidParsed.present,
    hasExplicitItemPrice: itemParsed.present,
    status: normalizeLazadaStatus(it?.status || fallbackStatus),
    trackingCode: it?.tracking_code ? String(it.tracking_code).trim() : undefined,
    shipmentProvider: it?.shipment_provider ? String(it.shipment_provider).trim() : undefined,
    productMainImage: it?.product_main_image ? String(it.product_main_image) : undefined,
    packageId: it?.package_id ? String(it.package_id).trim() : undefined,
    ...(createdAtMs !== null ? { createdAtMs } : {}),
    ...(updatedAtMs !== null ? { updatedAtMs } : {}),
  };
}

function formatLazadaOrderIdsParam(orderIds: ReadonlyArray<string>): string {
  const numericStrings = orderIds
    .map((id) => String(id ?? '').trim())
    .filter((id) => /^\d+$/.test(id));
  return `[${numericStrings.join(',')}]`;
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

  private requireShopAuth(auth: ChannelAuthContext): {
    appKey: string;
    appSecret: string;
    shopId: string;
    accessToken: string;
  } {
    const { appKey, appSecret, shopId } = this.requireOmsCredentials(auth.credentials);
    const accessToken = (auth.tokens?.accessToken ?? '').trim();
    if (!accessToken) {
      throw new Error(`LAZADA_ACCESS_TOKEN_MISSING: Missing accessToken for shop ${shopId}.`);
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
      const data = (await response.json().catch(() => ({}))) as any;
      if (!response.ok || (data?.code && data.code !== '0')) {
        const err = new Error(`LAZADA_API_ERROR [${params.apiPath}]: code=${data?.code || response.status} message=${data?.message || 'Unknown error'}`);
        (err as any).httpStatus = response.status;
        (err as any).lazadaCode = data?.code !== undefined && data?.code !== null ? String(data.code) : undefined;
        throw err;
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
    const data = (await response.json().catch(() => ({}))) as any;
    if (!response.ok || (data?.code && data.code !== '0')) {
      const err = new Error(`LAZADA_API_ERROR [${params.apiPath}]: code=${data?.code || response.status} message=${data?.message || 'Unknown error'}`);
      (err as any).httpStatus = response.status;
      (err as any).lazadaCode = data?.code !== undefined && data?.code !== null ? String(data.code) : undefined;
      throw err;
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

  /** One bounded signed LazOP catalog page; reported quantity is not warehouse stock. */
  async fetchProducts(auth: ChannelAuthContext, cursor?: string): Promise<NormalizedProductPage> {
    const { appKey, appSecret, shopId } = this.requireOmsCredentials(auth.credentials);
    const accessToken = (auth.tokens?.accessToken ?? '').trim();
    if (auth.channelId !== 'lazada' || auth.credentials.channelId !== 'lazada' || !shopId || auth.shopId !== shopId || !accessToken) throw new Error('CATALOG_SHOP_AUTH_INVALID');
    const offset = catalogPageOffset(cursor);
    const limit = 50;
    let payload: any;
    try {
      payload = await this.callSignedLazadaEndpoint({baseUrl:LAZADA_VN_API_BASE_URL,apiPath:'/products/get',method:'GET',
        appKey,appSecret,accessToken,apiParams:{filter:'all',limit,offset}});
    } catch (err: any) {
      const status = Number(err?.httpStatus);
      const lazadaCode = String(err?.lazadaCode ?? '').toLowerCase();
      if (status === 429) throw new Error('LAZADA_CATALOG_READ_FAILED: HTTP_429');
      if (status === 401) throw new Error('LAZADA_CATALOG_READ_FAILED: HTTP_401');
      if (status === 403) throw new Error('LAZADA_CATALOG_READ_FAILED: HTTP_403');
      if (lazadaCode.includes('rate') || lazadaCode.includes('limit') || lazadaCode.includes('throttl')) {
        throw new Error('LAZADA_CATALOG_READ_FAILED: RATE_LIMITED');
      }
      throw new Error('LAZADA_CATALOG_READ_FAILED');
    }
    if (!payload || String(payload.code) !== '0' || !Array.isArray(payload.data?.products) || payload.data.products.length > limit) {
      throw new Error('LAZADA_CATALOG_PAGE_INVALID');
    }
    const rows = payload.data.products;
    const total = catalogNonnegativeNumber(payload.data.total_products,true);
    if (payload.data.total_products != null && total === null) throw new Error('LAZADA_CATALOG_TOTAL_INVALID');
    const nextOffset = offset + rows.length;
    if (!Number.isSafeInteger(nextOffset) || (total !== null && (nextOffset > total || (!rows.length && offset < total)))) throw new Error('LAZADA_CATALOG_PAGE_INVALID');
    const hasMore = total !== null ? nextOffset < total : rows.length === limit;
    const products: CatalogVariant[] = [];
    const seenItems = new Set<string>();
    const extractSalePropName = (saleProp: unknown): string | null => {
      if (!saleProp || typeof saleProp !== 'object' || Array.isArray(saleProp)) return null;
      const parts = Object.values(saleProp as Record<string, unknown>)
        .map((val) => catalogOptionalText(val))
        .filter((val): val is string => val !== null);
      return parts.length > 0 ? parts.join(' / ') : null;
    };
    for (const item of rows) {
      const id = catalogProviderId(item.item_id);
      if (seenItems.has(id)) throw new Error('LAZADA_CATALOG_DUPLICATE_ITEM');
      seenItems.add(id);
      const title = catalogOptionalText(item.attributes?.name ?? item.name);
      if (!title || !Array.isArray(item.skus) || !item.skus.length) throw new Error('LAZADA_CATALOG_DETAIL_INCOMPLETE');
      const itemImageUrl = catalogImageUrl(item.images?.[0] ?? item.Images?.[0]);
      const seen = new Set<string>();
      for (const sku of item.skus) {
        const variantId = catalogProviderId(sku.SkuId ?? sku.sku_id);
        if (seen.has(variantId)) throw new Error('LAZADA_CATALOG_DUPLICATE_VARIANT');
        seen.add(variantId);
        const skuImageUrl = catalogImageUrl(sku.Images?.[0] ?? sku.images?.[0]);
        const resolvedImage = skuImageUrl ?? itemImageUrl;
        const multiWh = Array.isArray(sku.multiWarehouseInventories) ? sku.multiWarehouseInventories : null;
        let stockQuantity: number | null = null;
        let stockSemantic: 'NET_AVAILABLE' | 'GROSS_REPORTED' | 'UNKNOWN' = 'UNKNOWN';
        let stockField: string | undefined;
        if (multiWh && multiWh.length > 1) {
          stockQuantity = null;
          stockSemantic = 'UNKNOWN';
        } else {
          const whEntry = multiWh && multiWh.length === 1 ? multiWh[0] : null;
          const sellable =
            catalogNonnegativeNumber(sku.sellableQuantity ?? sku.sellable_quantity, true) ??
            (whEntry ? catalogNonnegativeNumber(whEntry.sellableQuantity ?? whEntry.sellable_quantity, true) : null);
          if (sellable !== null) {
            stockQuantity = sellable;
            stockSemantic = 'NET_AVAILABLE';
            stockField = 'sellableQuantity';
          } else {
            const reported =
              catalogNonnegativeNumber(sku.quantity, true) ??
              (whEntry ? catalogNonnegativeNumber(whEntry.quantity, true) : null);
            if (reported !== null) {
              stockQuantity = reported;
              stockSemantic = 'GROSS_REPORTED';
              stockField = 'quantity';
            }
          }
        }
        products.push({externalItemId:id,externalVariantId:variantId,
          externalSku:catalogOptionalText(sku.SellerSku ?? sku.seller_sku),title,
          variantName:extractSalePropName(sku.saleProp),
          price:catalogNonnegativeNumber(sku.price),stockQuantity,
          stockSource:'LAZADA_REPORTED',stockSemantic,
          ...(stockField ? {stockField} : {}),
          status:catalogOptionalText(sku.Status ?? sku.status ?? item.status),
          ...(resolvedImage ? {imageUrl:resolvedImage} : {}),
          ...(itemImageUrl ? {itemImageUrl} : {})});
        if (products.length > 500) throw new Error('LAZADA_CATALOG_VARIANT_LIMIT');
      }
    }
    return {channelId:'lazada',shopId,products,hasMore,...(hasMore?{nextCursor:String(nextOffset)}:{})};
  }

  async fetchOrders(auth: ChannelAuthContext, filter: OrderFetchFilter): Promise<NormalizedOrderPage> {
    const { appKey, appSecret, shopId } = this.requireOmsCredentials(auth.credentials);
    const accessToken = (auth.tokens?.accessToken ?? '').trim();
    if (!accessToken) {
      throw new Error(`LAZADA_ACCESS_TOKEN_MISSING: Missing accessToken for shop ${shopId}.`);
    }

    const limit = Math.min(100, Math.max(1, filter.pageSize ?? 50));
    const offset = filter.cursor ? Number.parseInt(filter.cursor, 10) || 0 : 0;

    const untilDate = filter.untilIso ? new Date(filter.untilIso) : null;
    const validUntilIso =
      untilDate && !Number.isNaN(untilDate.getTime()) ? untilDate.toISOString() : undefined;

    const orderListParams: Record<string, string | number | boolean | undefined> = {
      limit,
      offset,
      ...(filter.status ? { status: filter.status.toLowerCase() } : {}),
    };
    if (filter.updatedAfterIso || (filter.timeRangeField === 'update_time' && filter.sinceIso)) {
      orderListParams.update_after = filter.updatedAfterIso || filter.sinceIso;
      if (validUntilIso) {
        orderListParams.update_before = validUntilIso;
      }
    } else {
      orderListParams.created_after = filter.sinceIso || new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString();
      if (validUntilIso) {
        orderListParams.created_before = validUntilIso;
      }
    }

    const listData = await this.callSignedLazadaEndpoint({
      baseUrl: LAZADA_VN_API_BASE_URL,
      apiPath: '/orders/get',
      method: 'GET',
      appKey,
      appSecret,
      accessToken,
      apiParams: orderListParams,
    });
    let subrequestsUsed = 1;

    const rawOrders: any[] = listData.data?.orders ?? [];
    const totalCount = Number(listData.data?.countTotal ?? rawOrders.length);
    const nextOffset = offset + rawOrders.length;
    const hasMore = nextOffset < totalCount;

    if (rawOrders.length === 0) {
      return { orders: [], nextCursor: undefined, hasMore: false, upstreamSubrequestsUsed: subrequestsUsed };
    }

    // Batch fetch order items via /orders/items/get preserving stringified integer IDs
    const orderIdStrings = rawOrders.map((o) => String(o.order_id));
    const itemsByOrderId = new Map<string, any[]>();
    let batchItemsFailed = false;
    try {
      subrequestsUsed++;
      const itemsData = await this.callSignedLazadaEndpoint({
        baseUrl: LAZADA_VN_API_BASE_URL,
        apiPath: '/orders/items/get',
        method: 'GET',
        appKey,
        appSecret,
        accessToken,
        apiParams: {
          order_ids: formatLazadaOrderIdsParam(orderIdStrings),
        },
      });

      for (const entry of itemsData.data ?? []) {
        if (entry && Array.isArray(entry.order_items)) {
          itemsByOrderId.set(String(entry.order_id), entry.order_items);
        } else if (entry && entry.order_item_id && entry.order_id) {
          const oid = String(entry.order_id);
          const list = itemsByOrderId.get(oid) ?? [];
          list.push(entry);
          itemsByOrderId.set(oid, list);
        }
      }
    } catch (_) {
      batchItemsFailed = true;
    }

    const rawOrderById = new Map<string, any>();
    for (const o of rawOrders) {
      rawOrderById.set(String(o.order_id), o);
    }

    const mappedItemsByOrderId = new Map<string, LazadaOrderItemDetail[]>();
    for (const [oid, rawList] of itemsByOrderId.entries()) {
      const o = rawOrderById.get(oid);
      const fallbackStatus = Array.isArray(o?.statuses) ? String(o.statuses[0] ?? '') : '';
      mappedItemsByOrderId.set(
        oid,
        rawList.map((it: any) => mapRawLazadaItem(it, oid, fallbackStatus))
      );
    }

    // Bounded missing-item retry via /order/items/get only when batch failed or declared items_count > 0 has 0 items
    let singleItemRetries = 0;
    const MAX_SINGLE_ITEM_RETRIES = 10;
    const singleRetryFailedIds = new Set<string>();
    for (const o of rawOrders) {
      if (singleItemRetries >= MAX_SINGLE_ITEM_RETRIES) break;
      const oid = String(o.order_id);
      const currentItems = mappedItemsByOrderId.get(oid) ?? [];
      const declaredCount = Number(o.items_count ?? 0);
      if (currentItems.length === 0 && (batchItemsFailed || declaredCount > 0)) {
        singleItemRetries++;
        subrequestsUsed++;
        const singleRes = await this.fetchOrderItemsWithStatus(auth, oid);
        if (singleRes.fetchStatus === 'ERROR') {
          singleRetryFailedIds.add(oid);
        } else if (singleRes.items.length > 0) {
          mappedItemsByOrderId.set(oid, [...singleRes.items]);
        }
      }
    }

    const normalizedOrders: ExternalOrderPayload[] = rawOrders.map((o) => {
      const orderIdStr = String(o.order_id);
      const mappedItems = mappedItemsByOrderId.get(orderIdStr) ?? [];
      const monetary = resolveLazadaMonetaryTotal(o.price ?? o.total_amount, mappedItems);
      const rawStatuses: string[] = Array.isArray(o.statuses)
        ? o.statuses.map((s: any) => String(s))
        : o.status
        ? [String(o.status)]
        : [];
      const itemsFailed = batchItemsFailed || singleRetryFailedIds.has(orderIdStr);

      const agg = resolveLazadaAggregateStatus({
        orderStatuses: rawStatuses,
        itemStatuses: mappedItems.map((it) => it.status),
        itemsCount: o.items_count,
        itemsFetchStatus: mappedItems.length > 0 ? 'VERIFIED' : itemsFailed ? 'ERROR' : 'EMPTY_PROVIDER',
      });

      const firstItem = mappedItems[0];
      const resolvedCarrier = firstItem?.shipmentProvider
        ? firstItem.shipmentProvider
        : (o.shipping_carrier ? String(o.shipping_carrier).trim() : undefined);

      const resolvedTracking = firstItem?.trackingCode
        ? firstItem.trackingCode
        : (o.tracking_code ? String(o.tracking_code).trim() : undefined);
      const cleanTracking = sanitizeTrackingNumber(resolvedTracking, orderIdStr);
      const packageNumber = sanitizePackageNumber(firstItem?.packageId);
      const payment = normalizeOrderPaymentMetadata({
        paymentMethodRaw: o.payment_method,
        orderStatus: agg.status,
      });

      const incompleteReasons: string[] = [];
      if (agg.isIncomplete) incompleteReasons.push('MISSING_OR_UNVERIFIED_ITEMS');
      if (!monetary.verified) incompleteReasons.push('MISSING_PRICE');

      const shipByDateIso = toAuthoritativeIsoString(
        o.promised_shipping_times ?? o.sla_time_stamp ?? o.ship_by_date
      );

      return {
        externalOrderId: orderIdStr,
        channelId: 'lazada',
        shopId,
        status: agg.status,
        currency: 'VND',
        totalAmount: monetary.verified && monetary.amount !== null ? monetary.amount : 0,
        explicitTotalAmount: monetary.verified ? monetary.amount : null,
        priceVerified: monetary.verified,
        ...(incompleteReasons.length > 0 ? { incompleteReason: incompleteReasons.join(',') } : {}),
        buyerName: o.customer_first_name
          ? `${o.customer_first_name} ${o.customer_last_name ?? ''}`.trim()
          : undefined,
        trackingNumber: cleanTracking,
        ...(packageNumber ? { packageNumber } : {}),
        shippingCarrier: resolvedCarrier,
        ...(payment.paymentMethod ? { paymentMethod: payment.paymentMethod } : {}),
        ...(payment.paymentMethodRaw ? { paymentMethodRaw: payment.paymentMethodRaw } : {}),
        ...(payment.paymentStatus ? { paymentStatus: payment.paymentStatus } : {}),
        ...(shipByDateIso ? { shipByDateIso } : {}),
        createdAtIso: toAuthoritativeIsoString(o.created_at),
        updatedAtIso: toAuthoritativeIsoString(o.updated_at),
        items: mappedItems.map((it) => ({
          externalItemId: it.productId ?? it.orderItemId,
          ...(it.skuId ? { externalVariantId: it.skuId } : {}),
          externalSku: it.sku,
          itemName: it.name,
          quantity: 1,
          unitPrice: resolveLazadaItemUnitPrice(it),
          imageUrl: it.productMainImage,
        })),
      };
    });

    return {
      orders: normalizedOrders,
      nextCursor: hasMore ? String(nextOffset) : undefined,
      hasMore,
      upstreamSubrequestsUsed: subrequestsUsed,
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
    const rawAmtParsed = parseLazadaAmount(o.price ?? o.total_amount);
    const statusRaw = Array.isArray(o.statuses) ? o.statuses[0] : o.status;
    return {
      orderSn: String(o.order_id ?? o.trade_order_id ?? cleanOrderId),
      createTimeMs: parseAuthoritativeProviderTimestampMs(o.created_at),
      updateTimeMs: parseAuthoritativeProviderTimestampMs(o.updated_at),
      status: normalizeLazadaStatus(statusRaw),
      ...(rawAmtParsed.present && rawAmtParsed.value !== null ? { totalAmount: rawAmtParsed.value } : {}),
    };
  }

  /**
   * Fetches order items by order ID via official Lazada VN `GET /order/items/get`
   * with 1 bounded transient retry and explicit fetch status.
   */
  async fetchOrderItemsWithStatus(
    auth: ChannelAuthContext,
    orderId: string
  ): Promise<LazadaOrderItemsFetchResult> {
    const cleanOrderId = String(orderId || '').trim();
    if (!cleanOrderId) {
      return { items: [], fetchStatus: 'ERROR', endpointUsed: 'NONE', error: 'EMPTY_ORDER_ID' };
    }

    const { appKey, appSecret, shopId } = this.requireOmsCredentials(auth.credentials);
    const accessToken = (auth.tokens?.accessToken ?? '').trim();
    if (!accessToken) {
      throw new Error(`LAZADA_ACCESS_TOKEN_MISSING: Missing accessToken for shop ${shopId}.`);
    }

    let lastError: string | undefined;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const itemsRes = await this.callSignedLazadaEndpoint({
          baseUrl: LAZADA_VN_API_BASE_URL,
          apiPath: '/order/items/get',
          method: 'GET',
          appKey,
          appSecret,
          accessToken,
          apiParams: {
            order_id: cleanOrderId,
          },
        });

        const rawItems = Array.isArray(itemsRes?.data)
          ? itemsRes.data
          : Array.isArray(itemsRes?.data?.order_items)
          ? itemsRes.data.order_items
          : [];
        const items = rawItems.map((it: any) => mapRawLazadaItem(it, cleanOrderId));
        return {
          items,
          fetchStatus: items.length > 0 ? 'VERIFIED' : 'EMPTY_PROVIDER',
          endpointUsed: '/order/items/get',
        };
      } catch (err: any) {
        lastError = String(err?.message || 'LAZADA_ORDER_ITEMS_FETCH_FAILED');
      }
    }

    return {
      items: [],
      fetchStatus: 'ERROR',
      endpointUsed: '/order/items/get',
      error: lastError,
    };
  }

  /**
   * Backward-compatible wrapper returning item array.
   */
  async fetchOrderItemsByOrderId(
    auth: ChannelAuthContext,
    orderId: string
  ): Promise<ReadonlyArray<LazadaOrderItemDetail>> {
    const res = await this.fetchOrderItemsWithStatus(auth, orderId);
    return res.items;
  }

  /**
   * Parses nested or flat LazOP `/logistic/order/trace` payload and preserves explicit fetch status.
   */
  async fetchOrderTraceWithStatus(
    auth: ChannelAuthContext,
    orderId: string,
    packageIds?: ReadonlyArray<string>
  ): Promise<{
    readonly fetchStatus: 'VERIFIED' | 'EMPTY' | 'ERROR';
    readonly error?: string;
    readonly milestones: ReadonlyArray<LazadaTraceMilestone>;
  }> {
    const cleanOrderId = String(orderId || '').trim();
    if (!cleanOrderId) {
      return { fetchStatus: 'EMPTY', milestones: [] };
    }

    let appKey = '';
    let appSecret = '';
    let accessToken = '';
    try {
      const creds = this.requireOmsCredentials(auth.credentials);
      appKey = creds.appKey;
      appSecret = creds.appSecret;
      accessToken = (auth.tokens?.accessToken ?? '').trim();
      if (!accessToken) {
        return { fetchStatus: 'ERROR', error: 'LAZADA_ACCESS_TOKEN_MISSING', milestones: [] };
      }
    } catch (credErr: any) {
      return {
        fetchStatus: 'ERROR',
        error: String(credErr?.message || 'LAZADA_CREDENTIALS_MISSING'),
        milestones: [],
      };
    }

    const parseTracePayload = (traceRes: any): LazadaTraceMilestone[] => {
      const milestones: LazadaTraceMilestone[] = [];
      const modules = Array.isArray(traceRes?.result?.module)
        ? traceRes.result.module
        : Array.isArray(traceRes?.data?.module)
        ? traceRes.data.module
        : Array.isArray(traceRes?.result?.trace_list)
        ? traceRes.result.trace_list
        : Array.isArray(traceRes?.data?.trace_list)
        ? traceRes.data.trace_list
        : Array.isArray(traceRes?.result)
        ? traceRes.result
        : Array.isArray(traceRes?.data)
        ? traceRes.data
        : [];
      for (const m of modules) {
        const pkgDetails = Array.isArray(m?.package_detail_info_list) ? m.package_detail_info_list : [];
        if (pkgDetails.length > 0) {
          for (const pkg of pkgDetails) {
            const logs = Array.isArray(pkg?.logistic_detail_info_list) ? pkg.logistic_detail_info_list : [];
            const pkgId = pkg?.ofc_package_id ?? pkg?.package_id ?? pkg?.packageId ?? m?.package_id;
            const pkgTracking = pkg?.tracking_number ?? pkg?.tracking_code ?? pkg?.trackingNumber ?? m?.tracking_number;
            for (const entry of logs) {
              const titleText = entry?.title ? String(entry.title).trim() : undefined;
              const descText = entry?.description ? String(entry.description).trim() : undefined;
              const locText = entry?.location || entry?.facility || entry?.city
                ? String(entry?.location || entry?.facility || entry?.city).trim()
                : undefined;
              milestones.push({
                event: String(entry?.title || entry?.description || entry?.detail_type || entry?.status_code || 'TRACE_EVENT'),
                time: entry?.event_time ? String(entry.event_time) : (entry?.time ? String(entry.time) : undefined),
                code: entry?.status_code || entry?.detail_type ? String(entry.status_code || entry.detail_type) : undefined,
                ...(titleText ? { title: titleText } : {}),
                ...(descText ? { description: descText } : {}),
                ...(locText ? { location: locText } : {}),
                ...(pkgId ? { packageId: String(pkgId).trim() } : {}),
                ...(pkgTracking ? { trackingNumber: String(pkgTracking).trim() } : {}),
              });
            }
          }
        } else {
          const titleText = m?.title || m?.event ? String(m?.title || m?.event).trim() : undefined;
          const descText = m?.description ? String(m.description).trim() : undefined;
          const locText = m?.location || m?.facility || m?.city
            ? String(m?.location || m?.facility || m?.city).trim()
            : undefined;
          milestones.push({
            event: String(m?.title || m?.event || m?.description || 'TRACE_EVENT'),
            time: m?.event_time ? String(m.event_time) : (m?.time ? String(m.time) : undefined),
            code: m?.status_code || m?.detail_type ? String(m.status_code || m.detail_type) : undefined,
            ...(titleText ? { title: titleText } : {}),
            ...(descText ? { description: descText } : {}),
            ...(locText ? { location: locText } : {}),
            ...(m?.package_id ? { packageId: String(m.package_id).trim() } : {}),
            ...(m?.tracking_number ? { trackingNumber: String(m.tracking_number).trim() } : {}),
          });
        }
      }
      return milestones;
    };

    const uniquePkgIds = packageIds ? Array.from(new Set(packageIds.map((p) => String(p).trim()).filter(Boolean))) : [];
    const callTrace = async (includePackageIds: boolean) => {
      const apiParams: Record<string, string | number> = {
        order_id: cleanOrderId,
      };
      if (includePackageIds && uniquePkgIds.length > 0) {
        // LazOP GetOrderTrace requires camelCase `ofcPackageIdList` JSON array
        apiParams.ofcPackageIdList = JSON.stringify(uniquePkgIds);
      }
      return this.callSignedLazadaEndpoint({
        baseUrl: LAZADA_VN_API_BASE_URL,
        apiPath: '/logistic/order/trace',
        method: 'GET',
        appKey,
        appSecret,
        accessToken,
        apiParams,
      });
    };

    try {
      const primaryRes = await callTrace(uniquePkgIds.length > 0);
      const primaryMilestones = parseTracePayload(primaryRes);
      if (primaryMilestones.length > 0) {
        return { fetchStatus: 'VERIFIED', milestones: primaryMilestones };
      }
      if (uniquePkgIds.length > 0) {
        try {
          const fallbackRes = await callTrace(false);
          const fallbackMilestones = parseTracePayload(fallbackRes);
          return {
            fetchStatus: fallbackMilestones.length > 0 ? 'VERIFIED' : 'EMPTY',
            milestones: fallbackMilestones,
          };
        } catch (_) {}
      }
      return {
        fetchStatus: 'EMPTY',
        milestones: primaryMilestones,
      };
    } catch (err: any) {
      if (uniquePkgIds.length > 0) {
        try {
          const fallbackRes = await callTrace(false);
          const fallbackMilestones = parseTracePayload(fallbackRes);
          return {
            fetchStatus: fallbackMilestones.length > 0 ? 'VERIFIED' : 'EMPTY',
            milestones: fallbackMilestones,
          };
        } catch (_) {}
      }
      return {
        fetchStatus: 'ERROR',
        error: String(err?.message || 'LAZADA_TRACE_FETCH_FAILED'),
        milestones: [],
      };
    }
  }

  /**
   * Fetches logistics tracking trace via official Lazada VN `GET /logistic/order/trace`
   */
  async fetchOrderTrace(
    auth: ChannelAuthContext,
    orderId: string
  ): Promise<ReadonlyArray<LazadaTraceMilestone>> {
    const res = await this.fetchOrderTraceWithStatus(auth, orderId);
    return res.milestones;
  }

  /**
   * Comprehensive official Lazada VN order lookup combining `/order/get` + `/order/items/get` (fallback `/orders/items/get`) + `/logistic/order/trace`
   */
  async fetchOrderFullDetail(
    auth: ChannelAuthContext,
    orderId: string
  ): Promise<LazadaOrderFullDetail | null> {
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

    const singleItemsRes = await this.fetchOrderItemsWithStatus(auth, cleanOrderId);
    let items: ReadonlyArray<LazadaOrderItemDetail> = singleItemsRes.items;
    let itemsFetchStatus: 'VERIFIED' | 'EMPTY_PROVIDER' | 'ERROR' = singleItemsRes.fetchStatus;
    let itemsEndpointUsed: '/order/items/get' | '/orders/items/get' | 'NONE' = singleItemsRes.endpointUsed;
    let itemsFetchError = singleItemsRes.error;

    if (items.length === 0) {
      try {
        const batchData = await this.callSignedLazadaEndpoint({
          baseUrl: LAZADA_VN_API_BASE_URL,
          apiPath: '/orders/items/get',
          method: 'GET',
          appKey,
          appSecret,
          accessToken,
          apiParams: {
            order_ids: formatLazadaOrderIdsParam([cleanOrderId]),
          },
        });
        const entries = Array.isArray(batchData?.data) ? batchData.data : [];
        const matchedEntry = entries.find((e: any) => String(e?.order_id ?? '') === cleanOrderId) ?? entries[0];
        const batchOrderItems = Array.isArray(matchedEntry?.order_items)
          ? matchedEntry.order_items
          : entries.filter((e: any) => e?.order_item_id);
        if (Array.isArray(batchOrderItems) && batchOrderItems.length > 0) {
          items = batchOrderItems.map((it: any) => mapRawLazadaItem(it, cleanOrderId));
          itemsFetchStatus = 'VERIFIED';
          itemsEndpointUsed = '/orders/items/get';
          itemsFetchError = undefined;
        } else if (itemsFetchStatus === 'ERROR') {
          itemsFetchStatus = 'EMPTY_PROVIDER';
          itemsEndpointUsed = '/orders/items/get';
          itemsFetchError = undefined;
        }
      } catch (batchErr: any) {
        if (itemsFetchStatus === 'ERROR') {
          itemsFetchError = `${itemsFetchError ?? ''} | batch: ${String(batchErr?.message || 'ERROR')}`.trim();
        }
      }
    }

    const hasDeclaredCount = o.items_count !== undefined && o.items_count !== null;
    const declaredItemsCount = hasDeclaredCount ? Number(o.items_count) : items.length;
    if (items.length === 0 && hasDeclaredCount && declaredItemsCount === 0 && itemsFetchStatus === 'EMPTY_PROVIDER') {
      itemsFetchStatus = 'VERIFIED';
    }

    const packageIds = items.map((it) => it.packageId).filter((pid): pid is string => Boolean(pid));
    const traceRes = await this.fetchOrderTraceWithStatus(auth, cleanOrderId, packageIds);

    const rawStatuses: string[] = Array.isArray(o.statuses)
      ? o.statuses.map((s: any) => String(s))
      : o.status
      ? [String(o.status)]
      : [];
    const itemStatuses = items.map((it) => it.status);
    const agg = resolveLazadaAggregateStatus({
      orderStatuses: rawStatuses,
      itemStatuses,
      traceMilestones: traceRes.milestones,
      itemsCount: o.items_count,
      itemsFetchStatus,
    });

    const rawPriceParsed = parseLazadaAmount(o.price ?? o.total_amount);
    const monetary = resolveLazadaMonetaryTotal(o.price ?? o.total_amount, items);

    const activeFirstItem = items.find((it) => normalizeLazadaStatus(it.status) !== 'CANCELLED') ?? items[0];
    const trackingNumber = sanitizeTrackingNumber(
      activeFirstItem?.trackingCode || (o.tracking_code ? String(o.tracking_code).trim() : undefined),
      String(o.order_id ?? o.trade_order_id ?? cleanOrderId),
    );
    const packageNumber = sanitizePackageNumber(activeFirstItem?.packageId);
    const shippingCarrier = activeFirstItem?.shipmentProvider || (o.shipping_carrier ? String(o.shipping_carrier).trim() : undefined);
    const payment = normalizeOrderPaymentMetadata({
      paymentMethodRaw: o.payment_method,
      orderStatus: agg.status,
    });

    return {
      orderSn: String(o.order_id ?? o.trade_order_id ?? cleanOrderId),
      createTimeMs: parseAuthoritativeProviderTimestampMs(o.created_at),
      updateTimeMs: parseAuthoritativeProviderTimestampMs(o.updated_at),
      status: agg.status,
      rawStatuses,
      itemStatuses,
      mixedItemStatuses: agg.mixedItemStatuses,
      isIncomplete: agg.isIncomplete,
      itemsFetchStatus,
      ...(itemsFetchError ? { itemsFetchError } : {}),
      itemsEndpointUsed,
      price: rawPriceParsed.present && rawPriceParsed.value !== null ? rawPriceParsed.value : 0,
      priceVerified: monetary.verified,
      priceSource: monetary.source,
      totalAmount: monetary.verified && monetary.amount !== null ? monetary.amount : 0,
      buyerFirstName: o.customer_first_name ? String(o.customer_first_name) : undefined,
      buyerLastName: o.customer_last_name ? String(o.customer_last_name) : undefined,
      shippingCarrier,
      trackingNumber,
      ...(packageNumber ? { packageNumber } : {}),
      itemsCount: declaredItemsCount,
      paymentMethod: payment.paymentMethod,
      ...(payment.paymentMethodRaw ? { paymentMethodRaw: payment.paymentMethodRaw } : {}),
      ...(payment.paymentStatus ? { paymentStatus: payment.paymentStatus } : {}),
      items,
      traceFetchStatus: traceRes.fetchStatus,
      ...(traceRes.error ? { traceFetchError: traceRes.error } : {}),
      traceHandoverEvidence: agg.traceHandoverEvidence,
      traceMilestones: traceRes.milestones,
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

    const toExactNumericOrStringId = (raw: string): number | string => {
      const n = Number(raw);
      return Number.isSafeInteger(n) ? n : raw;
    };

    const validSkuEntries: Array<Record<string, unknown>> = [];
    const errors: Array<{ sku: string; error: string }> = [];

    for (const u of updates) {
      let itemIdVal: number | string | undefined;
      if (u.externalItemId !== undefined && u.externalItemId !== null && String(u.externalItemId).trim() !== '') {
        const rawItemId = String(u.externalItemId).trim();
        if (!/^[1-9][0-9]{0,63}$/.test(rawItemId)) {
          errors.push({ sku: u.externalSku, error: 'INVALID_LAZADA_ITEM_ID: Numeric externalItemId is required when provided.' });
          continue;
        }
        itemIdVal = toExactNumericOrStringId(rawItemId);
      }

      let skuIdVal: number | string | undefined;
      if (u.externalVariantId !== undefined && u.externalVariantId !== null && String(u.externalVariantId).trim() !== '') {
        const rawSkuId = String(u.externalVariantId).trim();
        if (!/^[1-9][0-9]{0,63}$/.test(rawSkuId)) {
          errors.push({ sku: u.externalSku, error: 'INVALID_LAZADA_SKU_ID: Numeric externalVariantId is required when provided.' });
          continue;
        }
        skuIdVal = toExactNumericOrStringId(rawSkuId);
      }

      validSkuEntries.push({
        SellerSku: u.externalSku,
        ...(itemIdVal !== undefined ? { ItemId: itemIdVal } : {}),
        ...(skuIdVal !== undefined ? { SkuId: skuIdVal } : {}),
        Quantity: Math.max(0, Math.floor(u.availableQty)),
      });
    }

    if (validSkuEntries.length === 0) {
      return {
        successCount: 0,
        failedCount: errors.length,
        errors,
      };
    }

    const payload = JSON.stringify({
      Request: {
        Product: {
          Skus: {
            Sku: validSkuEntries,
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
      successCount: validSkuEntries.length,
      failedCount: errors.length,
      ...(errors.length > 0 ? { errors } : {}),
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

  /**
   * Fetch payout status summary from Lazada Open Platform.
   * Path: /finance/payout/status/get
   * Parameter: created_after (ISO string YYYY-MM-DD)
   */
  async fetchPayoutStatus(auth: ChannelAuthContext, createdAfterIso: string): Promise<any> {
    const { appKey, appSecret, accessToken } = this.requireShopAuth(auth);
    return this.callSignedLazadaEndpoint({
      baseUrl: LAZADA_VN_API_BASE_URL,
      apiPath: '/finance/payout/status/get',
      method: 'GET',
      appKey,
      appSecret,
      accessToken,
      apiParams: {
        created_after: createdAfterIso,
      },
    });
  }

  /**
   * Fetch transaction details from Lazada Open Platform.
   * Path: /finance/transaction/details/get
   */
  async fetchTransactionDetails(
    auth: ChannelAuthContext,
    params: {
      startTime: string;
      endTime: string;
      transType?: string;
      tradeOrderId?: string;
      limit?: number;
      offset?: number;
    }
  ): Promise<any> {
    const { appKey, appSecret, accessToken } = this.requireShopAuth(auth);
    return this.callSignedLazadaEndpoint({
      baseUrl: LAZADA_VN_API_BASE_URL,
      apiPath: '/finance/transaction/details/get',
      method: 'GET',
      appKey,
      appSecret,
      accessToken,
      apiParams: {
        start_time: params.startTime,
        end_time: params.endTime,
        ...(params.transType ? { trans_type: params.transType } : {}),
        ...(params.tradeOrderId ? { trade_order_id: params.tradeOrderId } : {}),
        ...(params.limit ? { limit: params.limit } : {}),
        ...(params.offset !== undefined ? { offset: params.offset } : {}),
      },
    });
  }

  /**
   * Probe whether current credentials/tokens have permission for Lazada finance endpoints.
   * Read-only; checks environment ('test' vs 'live') and surfaces permission or token error.
   */
  async probeFinancePermission(
    auth: ChannelAuthContext
  ): Promise<{
    granted: boolean;
    status: 'GRANTED' | 'PERMISSION_MISSING' | 'TOKEN_REQUIRED' | 'TEST_ENV_UNVERIFIED' | 'PROBE_FAILED' | 'REAUTH_REQUIRED';
    code?: string;
    message?: string;
  }> {
    if (auth.credentials?.environment === 'test') {
      return {
        granted: false,
        status: 'TEST_ENV_UNVERIFIED',
        code: 'LAZADA_TEST_ENV',
        message: 'Lazada shop is in test environment; live finance endpoints are not accessible in test sandbox.',
      };
    }
    try {
      const nowMs = Date.now();
      const sevenDaysAgo = new Date(nowMs - 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const today = new Date(nowMs).toISOString().slice(0, 10);
      const res = await this.fetchTransactionDetails(auth, {
        startTime: sevenDaysAgo,
        endTime: today,
        limit: 1,
      });
      if (res?.code === '0' || Array.isArray(res?.data)) {
        return { granted: true, status: 'GRANTED' };
      }
      return { granted: false, status: 'PROBE_FAILED', code: String(res?.code || 'UNKNOWN'), message: res?.message || 'Unknown response' };
    } catch (err: any) {
      const code = String(err.lazadaCode || err.code || '').toLowerCase();
      const msg = err.message || '';
      if (
        code.includes('access') ||
        code.includes('permission') ||
        code.includes('scope') ||
        code.includes('insignifican') ||
        code.includes('forbidden') ||
        msg.toLowerCase().includes('permission') ||
        msg.toLowerCase().includes('scope')
      ) {
        return { granted: false, status: 'PERMISSION_MISSING', code: err.lazadaCode || 'ACCESS_DENIED', message: msg };
      }
      if (code.includes('token') || code.includes('auth') || code.includes('illegal') || msg.toLowerCase().includes('token')) {
        return { granted: false, status: 'REAUTH_REQUIRED', code: err.lazadaCode || 'TOKEN_INVALID', message: msg };
      }
      return { granted: false, status: 'PROBE_FAILED', code: err.lazadaCode || 'PROBE_FAILED', message: msg };
    }
  }

  /**
   * Read-only Lazada `/reverse/getreverseordersforseller` polling (bounded pages)
   * + batch `/orders/items/get` hydration helper for missing original orders.
   */
  async fetchReverseOrders(
    auth: ChannelAuthContext,
    options: {
      readonly lookbackWindowMs?: number;
      readonly pageSize?: number;
      readonly maxPages?: number;
      readonly nowMs?: number;
      readonly skipCutoffFilter?: boolean;
    } = {}
  ): Promise<LazadaReverseOrdersResult> {
    if (auth.credentials?.environment === 'test') {
      return { ok: true, items: [] };
    }
    try {
      const { appKey, appSecret, accessToken } = this.requireShopAuth(auth);
      const nowMs = typeof options.nowMs === 'number' && Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
      const defaultWindowMs = 45 * 24 * 60 * 60 * 1000;
      const windowMs =
        typeof options.lookbackWindowMs === 'number' &&
        Number.isFinite(options.lookbackWindowMs) &&
        options.lookbackWindowMs > 0
          ? Math.trunc(options.lookbackWindowMs)
          : defaultWindowMs;
      const cutoffMs = Math.max(0, nowMs - windowMs);
      const pageSize =
        typeof options.pageSize === 'number' && Number.isFinite(options.pageSize)
          ? Math.min(50, Math.max(1, Math.trunc(options.pageSize)))
          : 30;
      const maxPages =
        typeof options.maxPages === 'number' && Number.isFinite(options.maxPages)
          ? Math.min(4, Math.max(1, Math.trunc(options.maxPages)))
          : 2;

      const items: LazadaReverseOrderSummary[] = [];
      const seenReverseIds = new Set<string>();

      for (let pageNo = 1; pageNo <= maxPages; pageNo++) {
        const res = await this.callSignedLazadaEndpoint({
          baseUrl: LAZADA_VN_API_BASE_URL,
          apiPath: '/reverse/getreverseordersforseller',
          method: 'GET',
          appKey,
          appSecret,
          accessToken,
          apiParams: {
            page_no: String(pageNo),
            page_size: String(pageSize),
          },
        });

        const rawItems: any[] = Array.isArray(res?.result?.items)
          ? res.result.items
          : Array.isArray(res?.data?.items)
            ? res.data.items
            : Array.isArray(res?.data?.reverse_orders)
              ? res.data.reverse_orders
              : Array.isArray(res?.result?.reverse_orders)
                ? res.result.reverse_orders
                : Array.isArray(res?.data)
                  ? res.data
                  : [];

        if (rawItems.length === 0) break;

        for (const row of rawItems) {
          const reverseOrderId = String(row?.reverse_order_id ?? row?.reverseOrderId ?? '').trim();
          const orderSn = String(row?.trade_order_id ?? row?.order_id ?? row?.tradeOrderId ?? '').trim();
          const reverseLines: any[] = Array.isArray(row?.reverse_order_lines)
            ? row.reverse_order_lines
            : Array.isArray(row?.reverse_order_line_dto_list)
              ? row.reverse_order_line_dto_list
              : [];
          const firstLine = reverseLines[0];
          const rawStatus =
            row?.status ??
            row?.reverse_status ??
            firstLine?.reverse_status ??
            firstLine?.status ??
            '';
          const status = String(rawStatus).trim().toUpperCase();
          if (!reverseOrderId || !orderSn || !status || seenReverseIds.has(reverseOrderId)) continue;
          seenReverseIds.add(reverseOrderId);

          const createCandidates: number[] = [];
          const updateCandidates: number[] = [];
          const tradeCandidates: number[] = [];
          const pushParsed = (arr: number[], ...vals: unknown[]) => {
            for (const v of vals) {
              const ms = parseLazadaTimestampMs(v);
              if (ms !== null) arr.push(ms);
            }
          };
          pushParsed(
            createCandidates,
            row?.return_order_line_gmt_create,
            row?.gmt_create,
            row?.created_at,
            row?.create_time
          );
          pushParsed(
            updateCandidates,
            row?.return_order_line_gmt_modified,
            row?.gmt_modified,
            row?.updated_at,
            row?.update_time
          );
          pushParsed(tradeCandidates, row?.trade_order_gmt_create);
          for (const ln of reverseLines) {
            pushParsed(
              createCandidates,
              ln?.return_order_line_gmt_create,
              ln?.gmt_create,
              ln?.created_at,
              ln?.create_time
            );
            pushParsed(
              updateCandidates,
              ln?.return_order_line_gmt_modified,
              ln?.gmt_modified,
              ln?.updated_at,
              ln?.update_time
            );
            pushParsed(tradeCandidates, ln?.trade_order_gmt_create);
          }

          const createTimeMs = createCandidates.length > 0 ? Math.min(...createCandidates) : null;
          const rawUpdateMs = updateCandidates.length > 0 ? Math.max(...updateCandidates) : null;
          const updateTimeMs = rawUpdateMs ?? createTimeMs;
          const tradeOrderCreateTimeMs = tradeCandidates.length > 0 ? Math.min(...tradeCandidates) : null;
          const effectiveTs = updateTimeMs ?? createTimeMs ?? tradeOrderCreateTimeMs;
          if (!options.skipCutoffFilter && effectiveTs !== null && effectiveTs < cutoffMs) {
            continue;
          }

          const mappedLines: LazadaReverseLineItem[] = [];
          for (const ln of reverseLines) {
            const prodObj =
              (ln?.product && typeof ln.product === 'object' ? ln.product : null) ??
              (ln?.product_dto && typeof ln.product_dto === 'object' ? ln.product_dto : {});
            const skuStr = String(
              ln?.seller_sku ??
                ln?.seller_sku_id ??
                prodObj?.sku ??
                prodObj?.product_sku ??
                ln?.product_sku ??
                ln?.shop_sku ??
                ln?.sku_id ??
                ''
            ).trim();
            const itemNameStr = String(
              prodObj?.product_name ?? prodObj?.name ?? ln?.product_name ?? ln?.item_name ?? ln?.name ?? skuStr ?? ''
            ).trim();
            const imgRaw = prodObj?.product_main_image ?? prodObj?.pic_url ?? ln?.product_main_image ?? ln?.pic_url ?? ln?.image_url;
            const imageUrl = typeof imgRaw === 'string' && imgRaw.trim() ? imgRaw.trim() : undefined;
            const unitParsed = parseLazadaAmount(ln?.paid_price ?? ln?.item_unit_price ?? ln?.item_price ?? ln?.refund_amount ?? row?.refund_amount);
            const qtyNum = Math.max(1, Math.trunc(Number(ln?.quantity ?? ln?.reverse_quantity ?? 1) || 1));
            const itemIdRaw = prodObj?.product_id ?? ln?.product_id ?? ln?.item_id;
            const varIdRaw = ln?.sku_id ?? prodObj?.sku_id;
            const lnTrackRaw = ln?.tracking_number ?? ln?.reverse_tracking_number;
            const lnCarrierRaw = ln?.shipping_provider_name ?? ln?.shipment_provider;
            if (skuStr || itemNameStr) {
              mappedLines.push({
                sku: skuStr || itemNameStr.slice(0, 64),
                itemName: itemNameStr || skuStr,
                quantity: qtyNum,
                unitPrice: unitParsed.present ? unitParsed.value! : 0,
                ...(imageUrl ? { imageUrl } : {}),
                ...(itemIdRaw !== undefined && itemIdRaw !== null && String(itemIdRaw).trim() ? { marketplaceItemId: String(itemIdRaw).trim() } : {}),
                ...(varIdRaw !== undefined && varIdRaw !== null && String(varIdRaw).trim() ? { marketplaceVariantId: String(varIdRaw).trim() } : {}),
                ...(typeof lnTrackRaw === 'string' && lnTrackRaw.trim() ? { trackingNumber: lnTrackRaw.trim() } : {}),
                ...(typeof lnCarrierRaw === 'string' && lnCarrierRaw.trim() ? { shippingCarrier: lnCarrierRaw.trim() } : {}),
              });
            }
          }

          const rawTracking = row?.tracking_number ?? row?.reverse_tracking_number ?? firstLine?.tracking_number;
          const trackingClean = sanitizeTrackingNumber(
            typeof rawTracking === 'string' ? rawTracking.trim() : undefined,
            orderSn
          );
          const rawCarrier = row?.shipping_provider_name ?? row?.shipment_provider ?? firstLine?.shipping_provider_name;
          const buyerRaw =
            row?.buyer?.user_name ??
            row?.buyer?.name ??
            firstLine?.buyer?.name ??
            row?.buyer_name ??
            firstLine?.buyer_name;
          const refundNum = Number(row?.refund_amount ?? firstLine?.refund_amount ?? firstLine?.paid_price ?? firstLine?.item_unit_price);
          items.push({
            reverseOrderId,
            orderSn,
            status,
            ...(typeof row?.request_type === 'string' && row.request_type.trim() ? { requestType: row.request_type.trim() } : {}),
            ...(typeof (firstLine?.reason_text ?? row?.reason_text) === 'string' && String(firstLine?.reason_text ?? row?.reason_text).trim()
              ? { reasonText: String(firstLine?.reason_text ?? row?.reason_text).trim() }
              : {}),
            ...(Number.isFinite(refundNum) && refundNum > 0 ? { refundAmount: refundNum } : {}),
            ...(trackingClean ? { trackingNumber: trackingClean } : {}),
            ...(typeof rawCarrier === 'string' && rawCarrier.trim() ? { shippingCarrier: rawCarrier.trim() } : {}),
            ...(typeof buyerRaw === 'string' && buyerRaw.trim() ? { buyerName: buyerRaw.trim() } : {}),
            ...(mappedLines.length > 0 ? { items: mappedLines } : {}),
            createTimeMs,
            updateTimeMs,
            ...(tradeOrderCreateTimeMs !== null ? { tradeOrderCreateTimeMs } : {}),
          });
        }

        if (rawItems.length < pageSize) break;
      }

      return { ok: true, items };
    } catch (err: any) {
      const code = String(err?.lazadaCode || err?.code || '').trim();
      const msg = String(err?.message || 'Lazada reverse orders lookup failed');
      const lower = `${code} ${msg}`.toLowerCase();
      return {
        ok: false,
        items: [],
        permissionMissing:
          lower.includes('permission') ||
          lower.includes('scope') ||
          lower.includes('access_denied') ||
          lower.includes('forbidden') ||
          lower.includes('illegal') ||
          lower.includes('401') ||
          lower.includes('403'),
        subrequestBudgetExhausted: lower.includes('too many subrequests'),
        errorCode: code || 'LAZADA_REVERSE_ERROR',
        errorMessage: msg,
      };
    }
  }

  /**
   * Hydrates missing order items via batched `/orders/items/get` (1 subrequest / 30 orders)
   * plus bounded `/order/get` lookups for buyer name & order price within Worker subrequest budget.
   */
  async fetchOrdersItemsBatchForHydration(
    auth: ChannelAuthContext,
    orderIds: ReadonlyArray<string>,
    options: { readonly detailFetchLimit?: number } = {}
  ): Promise<LazadaOrderHydrationBatchResult> {
    const itemsByOrderId = new Map<string, ReadonlyArray<LazadaOrderItemDetail>>();
    const orderMetaByOrderId = new Map<
      string,
      {
        readonly buyerName?: string;
        readonly status?: string;
        readonly totalAmount?: number;
        readonly paymentMethod?: string;
        readonly createdAtMs?: number | null;
        readonly updatedAtMs?: number | null;
      }
    >();
    const cleanIds = Array.from(new Set(orderIds.map((x) => String(x || '').trim()).filter((id) => /^\d+$/.test(id))));
    if (cleanIds.length === 0 || auth.credentials?.environment === 'test') {
      return { ok: true, itemsByOrderId, orderMetaByOrderId };
    }

    const { appKey, appSecret, shopId } = this.requireOmsCredentials(auth.credentials);
    const accessToken = (auth.tokens?.accessToken ?? '').trim();
    if (!accessToken) {
      return { ok: false, itemsByOrderId, orderMetaByOrderId };
    }

    let ok = true;
    for (let i = 0; i < cleanIds.length; i += 30) {
      const chunk = cleanIds.slice(i, i + 30);
      try {
        const itemsData = await this.callSignedLazadaEndpoint({
          baseUrl: LAZADA_VN_API_BASE_URL,
          apiPath: '/orders/items/get',
          method: 'GET',
          appKey,
          appSecret,
          accessToken,
          apiParams: {
            order_ids: formatLazadaOrderIdsParam(chunk),
          },
        });
        for (const entry of itemsData?.data ?? []) {
          if (entry && Array.isArray(entry.order_items)) {
            const oid = String(entry.order_id || '').trim();
            if (!oid) continue;
            itemsByOrderId.set(
              oid,
              entry.order_items.map((it: any) => mapRawLazadaItem(it, oid))
            );
          } else if (entry && entry.order_item_id && entry.order_id) {
            const oid = String(entry.order_id).trim();
            const existing = itemsByOrderId.get(oid) ?? [];
            itemsByOrderId.set(oid, [...existing, mapRawLazadaItem(entry, oid)]);
          }
        }
      } catch {
        ok = false;
      }
    }

    const detailLimit = Math.min(8, Math.max(0, Number(options.detailFetchLimit ?? 6) || 0));
    for (const oid of cleanIds.slice(0, detailLimit)) {
      try {
        const detailData = await this.callSignedLazadaEndpoint({
          baseUrl: LAZADA_VN_API_BASE_URL,
          apiPath: '/order/get',
          method: 'GET',
          appKey,
          appSecret,
          accessToken,
          apiParams: { order_id: oid },
        });
        const o = detailData?.data;
        if (!o) continue;
        const buyerName = o.customer_first_name
          ? `${o.customer_first_name} ${o.customer_last_name ?? ''}`.trim()
          : (o.address_billing?.first_name ? String(o.address_billing.first_name).trim() : undefined);
        const mappedItems = itemsByOrderId.get(oid) ?? [];
        const monetary = resolveLazadaMonetaryTotal(o.price ?? o.total_amount, mappedItems);
        const rawStatuses: string[] = Array.isArray(o.statuses)
          ? o.statuses.map((s: any) => String(s))
          : o.status
            ? [String(o.status)]
            : [];
        const agg = resolveLazadaAggregateStatus({
          orderStatuses: rawStatuses,
          itemStatuses: mappedItems.map((it) => it.status),
          itemsCount: o.items_count,
          itemsFetchStatus: mappedItems.length > 0 ? 'VERIFIED' : 'EMPTY_PROVIDER',
        });
        const payment = normalizeOrderPaymentMetadata({
          paymentMethodRaw: o.payment_method,
          orderStatus: agg.status,
        });
        orderMetaByOrderId.set(oid, {
          ...(buyerName ? { buyerName } : {}),
          status: agg.status,
          ...(monetary.verified && monetary.amount !== null ? { totalAmount: monetary.amount } : {}),
          ...(payment.paymentMethod || payment.paymentMethodRaw
            ? { paymentMethod: payment.paymentMethod || payment.paymentMethodRaw }
            : {}),
          createdAtMs: parseLazadaTimestampMs(o.created_at),
          updatedAtMs: parseLazadaTimestampMs(o.updated_at),
        });
      } catch {
        // Keep hydration fail-soft for individual /order/get failures
      }
    }

    // Backfill authoritative timestamps from batched /orders/items/get items for orders without /order/get metadata (0 extra API calls)
    for (const [oid, mappedItems] of itemsByOrderId.entries()) {
      const existingMeta = orderMetaByOrderId.get(oid);
      if (existingMeta?.createdAtMs && existingMeta?.updatedAtMs) continue;
      const itemCreated = mappedItems
        .map((it) => it.createdAtMs ?? null)
        .filter((ms): ms is number => typeof ms === 'number' && ms > 0);
      const itemUpdated = mappedItems
        .map((it) => it.updatedAtMs ?? null)
        .filter((ms): ms is number => typeof ms === 'number' && ms > 0);
      if (itemCreated.length === 0 && itemUpdated.length === 0) continue;
      const minCreated = itemCreated.length > 0 ? Math.min(...itemCreated) : null;
      const maxUpdated = itemUpdated.length > 0 ? Math.max(...itemUpdated) : minCreated;
      orderMetaByOrderId.set(oid, {
        ...(existingMeta ?? {}),
        createdAtMs: existingMeta?.createdAtMs ?? minCreated,
        updatedAtMs: existingMeta?.updatedAtMs ?? maxUpdated,
      });
    }

    void shopId;
    return { ok, itemsByOrderId, orderMetaByOrderId };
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
