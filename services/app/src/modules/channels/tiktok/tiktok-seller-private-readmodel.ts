/**
 * Read-only contract for the Seller Center network response observed from an
 * owner-authorized Chrome session on 2026-11-23 (VN region).
 *
 * NOT a TikTok Partner/Open API SDK and NOT a credential/session transport.
 * Runtime must obtain these responses through an authorized seller session;
 * do not import or store browser cookies, access tokens or request signatures.
 * Keep all provider numeric status enums raw until a separately tested mapping
 * exists in OMS Core. Never infer shipping/packing from a tracking number.
 */

import { createHash, timingSafeEqual } from 'node:crypto';
import { catalogOptionalText, catalogNonnegativeNumber, type CatalogVariant, type NormalizedProductPage } from '../../../../../../packages/contracts/channel-connector.contract.ts';
import { parseAuthoritativeProviderTimestampMs } from '../provider-timestamp.util.ts';
import {
  normalizeOrderPaymentMetadata,
  sanitizePackageNumber,
  sanitizeTrackingNumber,
  type CanonicalPaymentStatus,
} from '../../orders/order-metadata.util.ts';

export const TIKTOK_SELLER_CATALOG_LIST = '/api/v1/product/local/products/list' as const;
export const TIKTOK_SELLER_STOCK_SKU_LIST = '/api/v1/product/stock/sku/list' as const;
export const TIKTOK_SELLER_STOCK_QUERY_SKU = '/api/v1/product/stock/query/sku' as const;
export const TIKTOK_SELLER_STOCK_SET_IN_SHOP = '/api/v1/product/stock/alert/set_stock' as const;
export const TIKTOK_SELLER_ORDER_LIST = '/api/fulfillment/order/list' as const;
export const TIKTOK_SELLER_REGISTRY = '/api/v1/seller/workbench/get_all_sellers' as const;
export const TIKTOK_SELLER_LOGISTIC_DETAIL = '/api/v1/fulfillment/logistic_detail/list' as const;
export const TIKTOK_SELLER_FINANCE_ORDER_LIST = '/api/v1/pay/statement/order/list' as const;
export const TIKTOK_SELLER_FINANCE_TRANSACTION_DETAIL = '/api/v1/pay/statement/transaction/detail' as const;
export const TIKTOK_SELLER_FINANCE_SETTINGS = '/api/v1/pay/settlement/settings' as const;
export const TIKTOK_SELLER_FULFILLMENT_ORDER_GET = '/api/fulfillment/order/get' as const;
export const TIKTOK_SELLER_CENTER_PROVIDER_LABEL = 'TikTok Shop — Seller Center (NO API)' as const;

export interface SellerCenterIdentity {
  readonly sellerId: string;
  readonly region: string;
  readonly shopName: string | null;
  readonly isVisible: boolean | null;
}

export interface SellerCenterLineStatus {
  readonly orderLineId: string | null;
  readonly mainOrderStatus: number | null;
  readonly mainSubOrderStatus: number | null;
  readonly skuDisplayStatus: number | null;
}

export interface SellerCenterSku {
  readonly skuId: string | null;
  readonly productId: string | null;
  readonly sellerSku: string | null;
  readonly productName: string | null;
  readonly skuName: string | null;
  readonly imageUrl?: string | null;
  readonly quantity: number | null;
  readonly itemPriceValue: string | null;
  readonly itemTotalValue: string | null;
  readonly currency: string | null;
}

export interface SellerCenterDeliveryPackage {
  readonly fulfillUnitId: string | null;
  readonly trackingNumber: string | null;
  readonly shippingCarrier: string | null;
  readonly packageSubStatus: number | null;
}

export interface SellerCenterOrder {
  readonly orderId: string;
  readonly createTimeRaw: string | null;
  readonly updateTimeRaw: string | null;
  readonly shipByTimeRaw?: string | null;
  readonly lineStatuses: readonly SellerCenterLineStatus[];
  readonly fulfillmentStatuses: readonly (number | null)[];
  readonly packageStatuses: readonly (number | null)[];
  readonly items: readonly SellerCenterSku[];
  readonly trackingNumbers: readonly string[];
  readonly deliveryPackages?: readonly SellerCenterDeliveryPackage[];
  readonly shippingCarrier?: string | null;
  readonly packageIds?: readonly string[];
  readonly paymentMethodRaw?: string | null;
  readonly paymentTimeRaw?: string | null;
  readonly statusComplete: boolean;
  readonly warnings: readonly string[];
}

export interface SellerCenterOrderPage {
  readonly source: 'TIKTOK_SELLER_CENTER_PRIVATE_ENDPOINT';
  readonly sellerId: string;
  readonly endpoint: typeof TIKTOK_SELLER_ORDER_LIST;
  readonly totalCount: number;
  readonly pageCount: number;
  readonly hasMore: boolean;
  readonly nextCursorToken: string | null;
  readonly orders: readonly SellerCenterOrder[];
}

type JsonRecord = Record<string, unknown>;

function record(value: unknown): JsonRecord | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as JsonRecord
    : null;
}
function strictRecord(value: unknown, label: string): JsonRecord {
  const r = record(value);
  if (!r) throw new Error('TIKTOK_SELLER_CONTRACT_INVALID_' + label);
  return r;
}
function optionalText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
function rawStatus(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
    ? value
    : null;
}
function safeCount(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error('TIKTOK_SELLER_CONTRACT_INVALID_' + label);
  }
  return value;
}
function records(value: unknown, label: string): JsonRecord[] {
  if (value == null) return [];
  if (!Array.isArray(value)) throw new Error('TIKTOK_SELLER_CONTRACT_INVALID_' + label);
  return value.map((v) => strictRecord(v, label + '_ITEM'));
}
function priceValue(value: unknown): string | null {
  const r = record(value);
  return optionalText(r?.price_val);
}
function priceCurrency(value: unknown): string | null {
  const r = record(value);
  return optionalText(r?.currency);
}
const CARRIER_PLACEHOLDER_TOKENS = new Set([
  'N/A',
  'NA',
  'NONE',
  'NULL',
  'UNDEFINED',
  'UNKNOWN',
  '-',
  '--',
  'CHƯA GÁN',
  'CHUA GAN',
  'CHƯA GÁN ĐƠN VỊ VC',
  'CHUA GAN DON VI VC',
  'CHƯA XÁC ĐỊNH',
  'CHUA XAC DINH',
  'CHƯA RÕ',
  'CHUA RO',
]);

function isPrivateOrLocalHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host === '::1' || host.endsWith('.local')) {
    return true;
  }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    const parts = host.split('.').map(Number);
    if (parts[0] === 127 || parts[0] === 10 || parts[0] === 0) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
  }
  return false;
}

/**
 * Validates and normalizes a Seller Center product image URL to strict `https://`.
 * Rejects `javascript:`, `data:`, `http:`, credentials, whitespace, control chars, and local/private hosts.
 */
export function sanitizeSellerHttpsImageUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2048 || /[\u0000-\u001f\u007f\s]/.test(trimmed)) {
    return null;
  }
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'https:' || !u.hostname || u.username || u.password) {
      return null;
    }
    if (isPrivateOrLocalHostname(u.hostname)) {
      return null;
    }
    return u.toString();
  } catch {
    return null;
  }
}

/**
 * Normalizes a carrier display name from Seller Center while rejecting placeholder strings.
 */
export function sanitizeSellerCarrierName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!normalized || normalized.length > 120 || /^\d+$/.test(normalized)) return null;
  if (CARRIER_PLACEHOLDER_TOKENS.has(normalized.toUpperCase())) {
    return null;
  }
  return normalized;
}

function firstValidSellerImageUrl(list: unknown): string | null {
  if (!Array.isArray(list)) return null;
  for (const candidate of list) {
    const valid = sanitizeSellerHttpsImageUrl(candidate);
    if (valid) return valid;
  }
  return null;
}

function extractSellerSkuImageUrl(sku: JsonRecord): string | null {
  const productImg = record(sku.product_image);
  if (productImg) {
    const fromThumb = firstValidSellerImageUrl(productImg.thumb_url_list);
    if (fromThumb) return fromThumb;
    const fromFull = firstValidSellerImageUrl(productImg.url_list);
    if (fromFull) return fromFull;
  }
  return (
    sanitizeSellerHttpsImageUrl(sku.product_image) ??
    sanitizeSellerHttpsImageUrl(sku.image_url) ??
    sanitizeSellerHttpsImageUrl(sku.imageUrl)
  );
}

/**
 * Resolves carrier name strictly from verified delivery packages without guessing from tracking prefixes.
 * In multi-package orders, pairs carrier to `primaryTracking` and avoids misattributing another package's carrier.
 */
export function resolveSellerOrderShippingCarrier(
  deliveryPackages: readonly SellerCenterDeliveryPackage[] | undefined,
  primaryTracking: string | undefined,
  fallbackOrderCarrier?: string | null,
): string | null {
  if (Array.isArray(deliveryPackages) && deliveryPackages.length > 0) {
    const normalizedPackages = deliveryPackages.map((p) => ({
      trackingNumber: p.trackingNumber,
      shippingCarrier: sanitizeSellerCarrierName(p.shippingCarrier),
    }));
    if (primaryTracking) {
      const matched = Array.from(
        new Set(
          normalizedPackages
            .filter((p) => p.trackingNumber === primaryTracking && p.shippingCarrier)
            .map((p) => p.shippingCarrier as string),
        ),
      );
      if (matched.length === 1) return matched[0];
      if (matched.length > 1) return matched.join(', ');
      const hasConflictingTrackedPackage = normalizedPackages.some(
        (p) => Boolean(p.trackingNumber) && p.trackingNumber !== primaryTracking,
      );
      if (!hasConflictingTrackedPackage) {
        const untaggedCarriers = Array.from(
          new Set(
            normalizedPackages
              .filter((p) => !p.trackingNumber && p.shippingCarrier)
              .map((p) => p.shippingCarrier as string),
          ),
        );
        if (untaggedCarriers.length === 1) return untaggedCarriers[0];
      }
      return null;
    }
    const allCarriers = Array.from(
      new Set(
        normalizedPackages
          .map((p) => p.shippingCarrier)
          .filter((c): c is string => Boolean(c)),
      ),
    );
    if (allCarriers.length === 1) return allCarriers[0];
    if (allCarriers.length > 1) return allCarriers.join(', ');
    return null;
  }
  return sanitizeSellerCarrierName(fallbackOrderCarrier);
}

function isSellerId(value: string): boolean {
  // Seller Center seller_map.seller_id is a string identifier, not a number.
  return /^\d{6,32}$/.test(value);
}

/**
 * Only exposed seller-map identities from a genuine, authorized browser
 * response are candidates. This function does NOT prove session authenticity.
 */
export function parseSellerCenterSellerRegistry(raw: unknown): SellerCenterIdentity[] {
  const response = strictRecord(raw, 'REGISTRY');
  if (response.code !== 0) throw new Error('TIKTOK_SELLER_REGISTRY_REJECTED');
  const data = strictRecord(response.data, 'REGISTRY_DATA');
  const sellers = strictRecord(data.sellers_data, 'SELLERS_DATA');
  const unique = new Map<string, SellerCenterIdentity>();
  for (const value of Object.values(sellers)) {
    const globalSeller = record(record(value)?.global_seller);
    const list = globalSeller?.seller_map;
    if (!Array.isArray(list)) continue;
    for (const row of list) {
      const seller = record(row);
      const sellerId = optionalText(seller?.seller_id);
      const region = optionalText(seller?.region);
      if (!sellerId || !isSellerId(sellerId) || !region) continue;
      unique.set(sellerId, {
        sellerId,
        region,
        shopName: optionalText(seller?.shop_name),
        isVisible: typeof seller?.is_visible === 'boolean' ? seller.is_visible : null,
      });
    }
  }
  return [...unique.values()];
}

export interface SellerCenterCatalogVariant extends CatalogVariant {
  readonly multiSkuIncomplete?: boolean;
  readonly totalSkuCount?: number;
  readonly priceRangeMin?: number | null;
  readonly priceRangeMax?: number | null;
  readonly openQuantity?: number | null;
  readonly warehouseTotalQuantity?: number | null;
  readonly warehouseCount?: number;
}

export interface SellerCenterCatalogPage extends NormalizedProductPage {
  readonly products: ReadonlyArray<SellerCenterCatalogVariant>;
  readonly endpoint: typeof TIKTOK_SELLER_CATALOG_LIST | typeof TIKTOK_SELLER_STOCK_SKU_LIST;
  readonly multiSkuIncomplete: boolean;
  readonly incompleteProductCount: number;
}

function exactCatalogId(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{1,64}$/.test(value)) {
    throw new Error('TIKTOK_CATALOG_ID_INVALID');
  }
  return value;
}

function extractCatalogImageFromRecord(value: unknown): string | undefined {
  const direct = sanitizeSellerHttpsImageUrl(value);
  if (direct) return direct;
  const image = record(value);
  if (!image) return undefined;
  for (const list of [image.thumb_url_list, image.url_list]) {
    if (!Array.isArray(list)) continue;
    for (const url of list.slice(0, 10)) {
      const clean = sanitizeSellerHttpsImageUrl(url);
      if (clean) return clean;
    }
  }
  return undefined;
}

function extractCatalogImageFromList(value: unknown): string | undefined {
  if (Array.isArray(value)) {
    for (const entry of value.slice(0, 10)) {
      const clean = extractCatalogImageFromRecord(entry);
      if (clean) return clean;
    }
    return undefined;
  }
  return extractCatalogImageFromRecord(value);
}

function extractVndPriceScalar(value: unknown): number | null {
  const r = record(value);
  if (!r || r.currency !== 'VND') return null;
  return (
    catalogNonnegativeNumber(r.sale_price) ??
    catalogNonnegativeNumber(r.price) ??
    catalogNonnegativeNumber(r.list_price) ??
    catalogNonnegativeNumber(r.price_val)
  );
}

function extractParentPriceInfo(item: JsonRecord): {
  readonly basePrice: number | null;
  readonly priceRangeMin: number | null;
  readonly priceRangeMax: number | null;
} {
  const fromBase = extractVndPriceScalar(item.base_price);
  const priceRange = record(item.price_range);
  let rangeMin: number | null = null;
  let rangeMax: number | null = null;

  if (priceRange) {
    if (priceRange.currency === 'VND') {
      rangeMin =
        catalogNonnegativeNumber(priceRange.min_price) ??
        catalogNonnegativeNumber(priceRange.min_sale_price);
      rangeMax =
        catalogNonnegativeNumber(priceRange.max_price) ??
        catalogNonnegativeNumber(priceRange.max_sale_price);
    } else {
      rangeMin = extractVndPriceScalar(priceRange.min ?? priceRange.min_price);
      rangeMax = extractVndPriceScalar(priceRange.max ?? priceRange.max_price);
    }
  }

  if (rangeMin === null) {
    rangeMin =
      extractVndPriceScalar(item.min_price) ??
      (item.currency === 'VND' ? catalogNonnegativeNumber(item.min_price) : null);
  }
  if (rangeMax === null) {
    rangeMax =
      extractVndPriceScalar(item.max_price) ??
      (item.currency === 'VND' ? catalogNonnegativeNumber(item.max_price) : null);
  }

  const basePrice = fromBase ?? rangeMin ?? null;
  if (rangeMin === null && basePrice !== null) {
    rangeMin = basePrice;
  }
  if (rangeMax === null && rangeMin !== null) {
    rangeMax = rangeMin;
  }
  return { basePrice, priceRangeMin: rangeMin, priceRangeMax: rangeMax };
}

function extractSkuVndPrice(sku: JsonRecord, parentBasePrice: number | null): number | null {
  if (sku.base_price !== undefined && sku.base_price !== null) {
    const bp = record(sku.base_price);
    if (bp && typeof bp.currency === 'string' && bp.currency.trim() !== '' && bp.currency !== 'VND') {
      return null;
    }
    const direct = extractVndPriceScalar(sku.base_price);
    if (direct !== null) return direct;
  }
  if (Array.isArray(sku.region_prices)) {
    for (const rp of sku.region_prices.slice(0, 10)) {
      const rpRec = record(rp);
      if (rpRec && (rpRec.region === 'VN' || rpRec.region === undefined) && rpRec.currency === 'VND') {
        const vnPrice = extractVndPriceScalar(rpRec);
        if (vnPrice !== null) return vnPrice;
      }
    }
  }
  if (sku.base_price === undefined || sku.base_price === null) {
    return parentBasePrice;
  }
  return null;
}

/** Parse one observed catalog page from GET /api/v1/product/local/products/list.
 * Never initiates a request or attests a browser session.
 * The caller must verify the same authorized VN session and bind its seller to the canonical shop.
 * Preview truncation (total_sku_count > skus.length when sku_number=1) is surfaced via multiSkuIncomplete
 * rather than crashing; total_sku_count < skus.length or empty skus still fails closed.
 * No seller SKU fallback, no stock aggregation across unverified warehouse classes.
 */
export function parseSellerCenterCatalogPage(
  raw: unknown,
  sellerId: string,
  sessionSellers: readonly SellerCenterIdentity[],
  expectedPage: number,
): SellerCenterCatalogPage {
  if (!isSellerId(sellerId) || !sessionSellers.some(s => s.sellerId === sellerId && s.region === 'VN' && s.isVisible !== false)) {
    throw new Error('TIKTOK_CATALOG_IDENTITY_UNVERIFIED');
  }
  if (!Number.isSafeInteger(expectedPage) || expectedPage < 1) throw new Error('TIKTOK_CATALOG_PAGE_INVALID');
  const envelope = strictRecord(raw, 'CATALOG');
  if (envelope.code !== 0) throw new Error('TIKTOK_CATALOG_REJECTED');
  const data = strictRecord(envelope.data, 'CATALOG_DATA');
  const page = safeCount(data.page_number, 'CATALOG_PAGE');
  const size = safeCount(data.page_size, 'CATALOG_SIZE');
  const total = safeCount(data.total_product_count, 'CATALOG_TOTAL');
  if (page !== expectedPage || size < 1 || size > 50 || !Array.isArray(data.products)) throw new Error('TIKTOK_CATALOG_PAGE_INVALID');
  const offset = (page - 1) * size;
  if (!Number.isSafeInteger(offset) || offset > total || data.products.length !== Math.min(size, total - offset)) {
    throw new Error('TIKTOK_CATALOG_PAGE_INCOMPLETE');
  }
  const products: SellerCenterCatalogVariant[] = [];
  const seenProducts = new Set<string>();
  let incompleteProductCount = 0;

  for (const value of data.products) {
    const item = strictRecord(value, 'CATALOG_PRODUCT');
    if (item.seller_id !== sellerId || record(item.region)?.code !== 'VN') throw new Error('TIKTOK_CATALOG_SELLER_MISMATCH');
    const itemId = exactCatalogId(item.product_id);
    if (seenProducts.has(itemId)) throw new Error('TIKTOK_CATALOG_DUPLICATE_PRODUCT');
    seenProducts.add(itemId);
    const title = catalogOptionalText(item.product_name);
    const totalSkuCount = safeCount(item.total_sku_count, 'CATALOG_SKU_COUNT');
    if (!title || !Array.isArray(item.skus) || !item.skus.length || totalSkuCount < item.skus.length) {
      throw new Error('TIKTOK_CATALOG_SKUS_INCOMPLETE');
    }
    const isMultiSkuIncomplete = totalSkuCount > item.skus.length;
    if (isMultiSkuIncomplete) incompleteProductCount++;
    const seenSkus = new Set<string>();
    const parentImage = extractCatalogImageFromRecord(item.image);
    const parentPricing = extractParentPriceInfo(item);
    for (const rawSku of item.skus) {
      const sku = strictRecord(rawSku, 'CATALOG_SKU');
      const variantId = exactCatalogId(sku.id);
      if (seenSkus.has(variantId)) throw new Error('TIKTOK_CATALOG_DUPLICATE_VARIANT');
      seenSkus.add(variantId);
      const properties = records(sku.properties, 'CATALOG_PROPERTIES');
      const names = properties.map(p => catalogOptionalText(p.value_name)).filter((name): name is string => name !== null);
      const quantities = records(sku.quantities, 'CATALOG_QUANTITIES');
      // Only explicit VND scalar price and a single non-multi-warehouse quantity are interpretable.
      // Structured money and multiple warehouse classes remain unknown until verified.
      const stockQuantity = item.is_multi_warehouse === false && quantities.length === 1
        ? catalogNonnegativeNumber(quantities[0].available_quantity, true) : null;
      const stockSemantic = stockQuantity !== null ? ('NET_AVAILABLE' as const) : ('UNKNOWN' as const);
      const status = typeof item.product_status === 'number' && Number.isSafeInteger(item.product_status)
        ? String(item.product_status) : catalogOptionalText(item.product_status);
      const skuImage =
        extractCatalogImageFromRecord(sku.image) ??
        extractCatalogImageFromRecord(sku.product_image) ??
        extractCatalogImageFromList(sku.images);
      const resolvedImageUrl = skuImage ?? parentImage;
      products.push({
        externalItemId: itemId,
        externalVariantId: variantId,
        externalSku: catalogOptionalText(sku.seller_sku),
        title,
        variantName: names.length ? names.join(' / ') : null,
        price: extractSkuVndPrice(sku, parentPricing.basePrice),
        stockQuantity,
        stockSource: 'TIKTOK_SELLER_CENTER_REPORTED',
        stockSemantic,
        ...(stockQuantity !== null ? { stockField: 'available_quantity' } : {}),
        status,
        ...(resolvedImageUrl ? { imageUrl: resolvedImageUrl } : {}),
        ...(parentImage ? { itemImageUrl: parentImage } : {}),
        multiSkuIncomplete: isMultiSkuIncomplete,
        totalSkuCount,
        ...(parentPricing.priceRangeMin !== null ? { priceRangeMin: parentPricing.priceRangeMin } : {}),
        ...(parentPricing.priceRangeMax !== null ? { priceRangeMax: parentPricing.priceRangeMax } : {}),
      });
      if (products.length > 500) throw new Error('TIKTOK_CATALOG_VARIANT_LIMIT');
    }
  }
  const hasMore = offset + data.products.length < total;
  return {
    channelId: 'tiktok',
    shopId: sellerId,
    endpoint: TIKTOK_SELLER_CATALOG_LIST,
    products,
    hasMore,
    ...(hasMore ? { nextCursor: String(page + 1) } : {}),
    multiSkuIncomplete: incompleteProductCount > 0,
    incompleteProductCount,
  };
}

/** Parse one observed full-variant catalog page from POST /api/v1/product/stock/sku/list.
 * Supports both `{ code: 0, data: { skus, total_sku_count } }` and root `{ code: 0, skus, total_sku_count }`.
 * Never invents or sums multi-warehouse stock: when warehouse_stock_list has > 1 warehouse,
 * `stockQuantity` remains null while reported `openQuantity` / `warehouseTotalQuantity` are preserved as reported.
 */
export function parseSellerCenterStockSkuListPage(
  raw: unknown,
  sellerId: string,
  sessionSellers: readonly SellerCenterIdentity[],
  expectedPage: number,
  expectedPageSize = 50,
): SellerCenterCatalogPage {
  if (!isSellerId(sellerId) || !sessionSellers.some(s => s.sellerId === sellerId && s.region === 'VN' && s.isVisible !== false)) {
    throw new Error('TIKTOK_CATALOG_IDENTITY_UNVERIFIED');
  }
  if (
    !Number.isSafeInteger(expectedPage) || expectedPage < 1 ||
    !Number.isSafeInteger(expectedPageSize) || expectedPageSize < 1 || expectedPageSize > 50
  ) {
    throw new Error('TIKTOK_CATALOG_PAGE_INVALID');
  }
  const envelope = strictRecord(raw, 'STOCK_SKU_CATALOG');
  if (envelope.code !== 0) throw new Error('TIKTOK_CATALOG_REJECTED');
  const nestedData = record(envelope.data);
  const data = nestedData && Array.isArray(nestedData.skus) ? nestedData : envelope;
  if (!Array.isArray(data.skus)) throw new Error('TIKTOK_CATALOG_PAGE_INVALID');
  if (data.page !== undefined && safeCount(data.page, 'CATALOG_PAGE') !== expectedPage) {
    throw new Error('TIKTOK_CATALOG_PAGE_INVALID');
  }
  if (data.size !== undefined) {
    const reportedSize = safeCount(data.size, 'CATALOG_SIZE');
    if (reportedSize < 1 || reportedSize > 50 || reportedSize !== expectedPageSize) {
      throw new Error('TIKTOK_CATALOG_PAGE_INVALID');
    }
  }
  const totalSkus = safeCount(data.total_sku_count, 'CATALOG_TOTAL_SKUS');
  const offset = (expectedPage - 1) * expectedPageSize;
  if (!Number.isSafeInteger(offset) || offset > totalSkus || data.skus.length !== Math.min(expectedPageSize, totalSkus - offset)) {
    throw new Error('TIKTOK_CATALOG_PAGE_INCOMPLETE');
  }

  const products: SellerCenterCatalogVariant[] = [];
  const seenPairs = new Set<string>();
  for (const rawRow of data.skus) {
    const row = strictRecord(rawRow, 'STOCK_SKU_ROW');
    if (row.seller_id !== undefined && row.seller_id !== null && String(row.seller_id) !== sellerId) {
      throw new Error('TIKTOK_CATALOG_SELLER_MISMATCH');
    }
    const itemId = exactCatalogId(row.product_id);
    const variantId = exactCatalogId(row.sku_id);
    const pairKey = `${itemId}:${variantId}`;
    if (seenPairs.has(pairKey)) throw new Error('TIKTOK_CATALOG_DUPLICATE_VARIANT');
    seenPairs.add(pairKey);

    const title = catalogOptionalText(row.product_title ?? row.product_name);
    if (!title) throw new Error('TIKTOK_CATALOG_TITLE_MISSING');

    const properties = records(row.properties, 'CATALOG_PROPERTIES');
    const names = properties
      .map(p => catalogOptionalText(p.value_name))
      .filter((name): name is string => name !== null);

    const variantImage = extractCatalogImageFromList(row.images);
    const itemImage =
      extractCatalogImageFromRecord(row.product_image ?? row.item_image) ??
      variantImage;
    const resolvedImage = variantImage ?? itemImage;

    const warehouseStockList = records(row.warehouse_stock_list, 'CATALOG_WAREHOUSE_STOCK_LIST');
    const openQuantity = catalogNonnegativeNumber(row.open_quantity, true);
    const warehouseTotalQuantity = catalogNonnegativeNumber(row.warehouse_total_quantity, true);
    // Never invent or guess multi-warehouse stock; distinguish open_quantity (NET_AVAILABLE) vs warehouse_total_quantity (GROSS_REPORTED).
    let stockQuantity: number | null = null;
    let stockSemantic: 'NET_AVAILABLE' | 'GROSS_REPORTED' | 'UNKNOWN' = 'UNKNOWN';
    let stockField: string | undefined;
    if (warehouseStockList.length <= 1) {
      if (openQuantity !== null) {
        stockQuantity = openQuantity;
        stockSemantic = 'NET_AVAILABLE';
        stockField = 'open_quantity';
      } else if (warehouseTotalQuantity !== null) {
        stockQuantity = warehouseTotalQuantity;
        stockSemantic = 'GROSS_REPORTED';
        stockField = 'warehouse_total_quantity';
      } else if (warehouseStockList.length === 1) {
        const whInShop = catalogNonnegativeNumber(warehouseStockList[0].in_shop_stock, true);
        const whTotal = catalogNonnegativeNumber(warehouseStockList[0].total_quantity, true);
        if (whInShop !== null) {
          stockQuantity = whInShop;
          stockSemantic = 'GROSS_REPORTED';
          stockField = 'warehouse_stock_list.in_shop_stock';
        } else if (whTotal !== null) {
          stockQuantity = whTotal;
          stockSemantic = 'GROSS_REPORTED';
          stockField = 'warehouse_stock_list.total_quantity';
        }
      }
    }

    const status = typeof row.status === 'number' && Number.isSafeInteger(row.status)
      ? String(row.status)
      : catalogOptionalText(row.status);

    products.push({
      externalItemId: itemId,
      externalVariantId: variantId,
      externalSku: catalogOptionalText(row.seller_sku),
      title,
      variantName: names.length ? names.join(' / ') : null,
      price: extractSkuVndPrice(row, null),
      stockQuantity,
      stockSource: 'TIKTOK_SELLER_CENTER_REPORTED',
      stockSemantic,
      ...(stockField ? { stockField } : {}),
      status,
      ...(resolvedImage ? { imageUrl: resolvedImage } : {}),
      ...(itemImage ? { itemImageUrl: itemImage } : {}),
      multiSkuIncomplete: false,
      openQuantity,
      warehouseTotalQuantity,
      warehouseCount: warehouseStockList.length,
    });
    if (products.length > 500) throw new Error('TIKTOK_CATALOG_VARIANT_LIMIT');
  }

  const hasMore = offset + data.skus.length < totalSkus;
  return {
    channelId: 'tiktok',
    shopId: sellerId,
    endpoint: TIKTOK_SELLER_STOCK_SKU_LIST,
    products,
    hasMore,
    ...(hasMore ? { nextCursor: String(expectedPage + 1) } : {}),
    multiSkuIncomplete: false,
    incompleteProductCount: 0,
  };
}

/**
 * Parse only the fields actually observed in Seller Center /order/list.
 * Verified seller identity must come from the SAME authorized browser session,
 * then be scoped against OmiHub's canonical D1 shop row before any write.
 */
export function parseSellerCenterOrderPage(
  raw: unknown,
  sellerId: string,
  sessionSellerIds: readonly string[],
): SellerCenterOrderPage {
  if (!isSellerId(sellerId) || !sessionSellerIds.includes(sellerId)) {
    throw new Error('TIKTOK_SELLER_IDENTITY_UNVERIFIED');
  }
  const response = strictRecord(raw, 'ORDER_LIST');
  if (response.code !== 0) throw new Error('TIKTOK_SELLER_ORDER_LIST_REJECTED');
  const data = strictRecord(response.data, 'ORDER_LIST_DATA');
  if (!Array.isArray(data.main_orders)) throw new Error('TIKTOK_SELLER_MAIN_ORDERS_MISSING');
  if (typeof data.has_more !== 'boolean') throw new Error('TIKTOK_SELLER_PAGINATION_INVALID');
  const totalCount = safeCount(data.total_count, 'TOTAL_COUNT');
  const orders: SellerCenterOrder[] = [];
  const seen = new Set<string>();
  for (const value of data.main_orders) {
    const row = strictRecord(value, 'MAIN_ORDER');
    const orderId = optionalText(row.main_order_id);
    if (!orderId) throw new Error('TIKTOK_SELLER_ORDER_ID_MISSING');
    if (seen.has(orderId)) throw new Error('TIKTOK_SELLER_DUPLICATE_ORDER_ID');
    seen.add(orderId);
    const trade = record(row.trade_order_module);
    const lineStatuses = records(row.order_status_module, 'ORDER_STATUS_MODULE')
      .map((line): SellerCenterLineStatus => ({
        orderLineId: optionalText(line.order_line_id),
        mainOrderStatus: rawStatus(line.main_order_status),
        mainSubOrderStatus: rawStatus(line.main_sub_order_status),
        skuDisplayStatus: rawStatus(line.sku_display_status),
      }));
    const fulfillments = records(row.fulfillment_module, 'FULFILLMENT_MODULE');
    const deliveries = records(row.delivery_module, 'DELIVERY_MODULE');
    const items = records(row.sku_module, 'SKU_MODULE').map((sku): SellerCenterSku => {
      const quantity = sku.quantity;
      const imageUrl = extractSellerSkuImageUrl(sku);
      return {
        skuId: optionalText(sku.sku_id),
        productId: optionalText(sku.product_id),
        sellerSku: optionalText(sku.seller_sku_name),
        productName: optionalText(sku.product_name),
        skuName: optionalText(sku.sku_name),
        ...(imageUrl ? { imageUrl } : {}),
        quantity: typeof quantity === 'number' && Number.isSafeInteger(quantity) && quantity >= 0 ? quantity : null,
        itemPriceValue: priceValue(sku.sku_unit_price),
        itemTotalValue: priceValue(sku.sku_total_price),
        currency: priceCurrency(sku.sku_total_price) ?? priceCurrency(sku.sku_unit_price),
      };
    });
    const warnings: string[] = [];
    const fulfillUnitMappers = Array.isArray(row.fulfill_unit_id_mapper)
      ? row.fulfill_unit_id_mapper
      : [];
    const packageIds = Array.from(
      new Set(
        fulfillUnitMappers
          .map((m) => sanitizePackageNumber(optionalText(record(m)?.package_id)))
          .filter((v): v is string => Boolean(v)),
      ),
    );
    const deliveryPackages: SellerCenterDeliveryPackage[] = deliveries.map((d) => {
      const providerInfo = record(d.shipment_provider_info);
      const trk =
        sanitizeTrackingNumber(optionalText(d.last_tracking_no), orderId) ??
        sanitizeTrackingNumber(optionalText(d.tracking_no), orderId) ??
        null;
      const carrier =
        sanitizeSellerCarrierName(optionalText(providerInfo?.name)) ??
        sanitizeSellerCarrierName(optionalText(d.shipping_provider_name)) ??
        sanitizeSellerCarrierName(optionalText(d.shipping_provider));
      return {
        fulfillUnitId: optionalText(d.fulfill_unit_id),
        trackingNumber: trk,
        shippingCarrier: carrier,
        packageSubStatus: rawStatus(d.package_sub_status),
      };
    });
    const trackingNumbers = Array.from(
      new Set(
        deliveries
          .flatMap((d) => [optionalText(d.last_tracking_no), optionalText(d.tracking_no)])
          .map((v) => sanitizeTrackingNumber(v, orderId))
          .filter((v): v is string => Boolean(v)),
      ),
    );
    const shippingCarrier = resolveSellerOrderShippingCarrier(
      deliveryPackages,
      trackingNumbers[0],
      null,
    );
    if (!lineStatuses.length || lineStatuses.some((line) => line.mainOrderStatus === null)) {
      warnings.push('PROVIDER_STATUS_UNVERIFIED');
    }
    if (!items.length) warnings.push('ORDER_SKU_NOT_PRESENT');
    const firstFulfillment = fulfillments[0] ?? null;
    const shipByTimeRaw =
      optionalText(firstFulfillment?.rts_sla_time) ??
      optionalText(firstFulfillment?.tts_sla_time) ??
      optionalText(firstFulfillment?.fulfillment_sla_time) ??
      optionalText(trade?.rts_sla_time) ??
      optionalText(trade?.latest_tts_time) ??
      optionalText(trade?.latest_rts_time) ??
      optionalText(trade?.fulfillment_sla_time) ??
      optionalText(trade?.close_sla_time) ??
      null;
    orders.push({
      orderId,
      createTimeRaw: optionalText(trade?.create_time),
      updateTimeRaw: optionalText(trade?.update_time),
      ...(shipByTimeRaw ? { shipByTimeRaw } : {}),
      lineStatuses,
      fulfillmentStatuses: fulfillments.map((f) => rawStatus(f.fulfillment_status_v2)),
      packageStatuses: deliveries.map((d) => rawStatus(d.package_sub_status)),
      items,
      trackingNumbers,
      ...(deliveryPackages.length > 0 ? { deliveryPackages } : {}),
      ...(shippingCarrier ? { shippingCarrier } : {}),
      packageIds,
      paymentMethodRaw: optionalText(trade?.pay_method),
      paymentTimeRaw: optionalText(trade?.payment_time),
      statusComplete: !warnings.includes('PROVIDER_STATUS_UNVERIFIED'),
      warnings,
    });
  }
  // A page with 0 orders is valid; do not turn "missing" into a fabricated 0.
  return {
    source: 'TIKTOK_SELLER_CENTER_PRIVATE_ENDPOINT',
    sellerId,
    endpoint: TIKTOK_SELLER_ORDER_LIST,
    totalCount,
    pageCount: orders.length,
    hasMore: data.has_more,
    nextCursorToken: optionalText(data.next_cursor_token),
    orders,
  };
}

export type VerifiedSellerCenterOmsStatus =
  | 'READY_TO_SHIP'
  | 'PROCESSED'
  | 'SHIPPED'
  | 'DELIVERED'
  | 'COMPLETED'
  | 'CANCELLED';

export interface ProviderStatusMappingRule {
  readonly tupleKey: string;
  readonly mainOrderStatus: number;
  readonly mainSubOrderStatus: number;
  readonly skuDisplayStatus: number;
  readonly fulfillmentStatusV2: number;
  readonly packageSubStatus: number;
  readonly providerUiLabel: string;
  readonly coreOmsStatus: VerifiedSellerCenterOmsStatus | null;
  readonly verified: boolean;
  readonly provenance: string;
}

/**
 * T1 Empirical Per-Order Status Mapping Table (2026-11-23, VN Seller Center).
 * Proven by matching identical main_order_id values between
 * POST /api/fulfillment/order/list and live Seller Center UI order cards.
 * Unobserved/unverified provider codes (e.g. 101 with live count=0) remain
 * verified=false and MUST fail closed (never default to READY_TO_SHIP).
 */
export const PROVIDER_STATUS_MAPPING_EVIDENCE: readonly ProviderStatusMappingRule[] = [
  {
    tupleKey: '102:305:121',
    mainOrderStatus: 102,
    mainSubOrderStatus: 305,
    skuDisplayStatus: 121,
    fulfillmentStatusV2: 15000,
    packageSubStatus: 15000,
    providerUiLabel: 'Đang trung chuyển',
    coreOmsStatus: 'SHIPPED',
    verified: true,
    provenance: 'LIVE_PER_ORDER_MATCH_20261123: 587***8069, 587***7314, 587***0237, 587***4291, 587***7631, 587***6066, 587***7890',
  },
  {
    tupleKey: '102:310:122',
    mainOrderStatus: 102,
    mainSubOrderStatus: 310,
    skuDisplayStatus: 122,
    fulfillmentStatusV2: 17000,
    packageSubStatus: 17000,
    providerUiLabel: 'Đã giao hàng',
    coreOmsStatus: 'DELIVERED',
    verified: true,
    provenance: 'LIVE_PER_ORDER_MATCH_20261123: 587***4497, 587***9854, 587***5701, 587***0619, 587***0365, 587***8586, 587***1520, 587***1517, 587***3477',
  },
  {
    tupleKey: '103:0:130',
    mainOrderStatus: 103,
    mainSubOrderStatus: 0,
    skuDisplayStatus: 130,
    fulfillmentStatusV2: 17000,
    packageSubStatus: 17000,
    providerUiLabel: 'Đã hoàn thành',
    coreOmsStatus: 'COMPLETED',
    verified: true,
    provenance: 'LIVE_PER_ORDER_MATCH_20261123: 587***6293, 586***4452, 586***0547, 586***0351, 586***2482',
  },
  {
    tupleKey: '104:0:140',
    mainOrderStatus: 104,
    mainSubOrderStatus: 0,
    skuDisplayStatus: 140,
    fulfillmentStatusV2: 19000,
    packageSubStatus: 19000,
    providerUiLabel: 'Đã hủy',
    coreOmsStatus: 'CANCELLED',
    verified: true,
    provenance: 'LIVE_PER_ORDER_MATCH_20261123: 587***7717, 587***0687, 587***0958, 587***0508, 587***0159',
  },
  {
    tupleKey: '101:1:111',
    mainOrderStatus: 101,
    mainSubOrderStatus: 1,
    skuDisplayStatus: 111,
    fulfillmentStatusV2: 11000,
    packageSubStatus: 11000,
    providerUiLabel: 'Chờ lấy hàng',
    coreOmsStatus: 'READY_TO_SHIP',
    verified: true,
    provenance: 'LIVE_PER_ORDER_MATCH_20261204: 587575103102682211, 587572358630507695 (Seller Center AWAITING_SHIPMENT)',
  },
  {
    tupleKey: '101:2:112',
    mainOrderStatus: 101,
    mainSubOrderStatus: 2,
    skuDisplayStatus: 112,
    fulfillmentStatusV2: 11000,
    packageSubStatus: 11000,
    providerUiLabel: 'Chờ bàn giao',
    coreOmsStatus: 'PROCESSED',
    verified: true,
    provenance: 'LIVE_BUNDLE_ENUM_MATCH_20261204: jhdstk79.js MAIN_ORDER_SUB_ATP=2, SKU_DISPLAY_STATUS_AWAITING_COLLECTION=112',
  },
  {
    tupleKey: '101:202:115',
    mainOrderStatus: 101,
    mainSubOrderStatus: 202,
    skuDisplayStatus: 115,
    fulfillmentStatusV2: 11000,
    packageSubStatus: 11000,
    providerUiLabel: 'Chờ bàn giao',
    coreOmsStatus: 'PROCESSED',
    verified: true,
    provenance: 'LIVE_BUNDLE_ENUM_MATCH_20261204: jhdstk79.js MAIN_ORDER_SUB_AWAITING_COLLECTION_V2=202, SKU_DISPLAY_STATUS_AWAITING_COLLECTION_V2=115',
  },
  {
    tupleKey: '101:*:*',
    mainOrderStatus: 101,
    mainSubOrderStatus: -1,
    skuDisplayStatus: -1,
    fulfillmentStatusV2: -1,
    packageSubStatus: -1,
    providerUiLabel: 'UNVERIFIED_IN_LIVE_ORDERS_COUNT_ZERO',
    coreOmsStatus: null,
    verified: false,
    provenance: 'UNVERIFIED_FAIL_CLOSED_20261123: search_count.count_map[101]=0; never infer from search_tab or tracking',
  },
] as const;

const VERIFIED_TUPLE_LOOKUP = new Map<string, ProviderStatusMappingRule>(
  PROVIDER_STATUS_MAPPING_EVIDENCE
    .filter((rule) => rule.verified && rule.coreOmsStatus !== null)
    .map((rule) => [rule.tupleKey, rule]),
);

export interface ResolvedSellerCenterOrderStatus {
  readonly verified: boolean;
  readonly omsStatus: VerifiedSellerCenterOmsStatus | null;
  readonly providerUiLabel: string | null;
  readonly tupleKey: string | null;
  readonly reason: 'VERIFIED' | 'PROVIDER_STATUS_UNVERIFIED' | 'MIXED_LINE_STATUS_UNVERIFIED';
}

/**
 * Resolves a SellerCenterOrder's lineStatuses strictly against live-verified
 * per-order tuples. Never guesses from trackingNumbers or defaults to READY_TO_SHIP.
 */
export function resolveVerifiedSellerCenterOmsStatus(
  order: Pick<SellerCenterOrder, 'lineStatuses'>,
): ResolvedSellerCenterOrderStatus {
  const lines = order?.lineStatuses;
  if (!Array.isArray(lines) || lines.length === 0) {
    return {
      verified: false,
      omsStatus: null,
      providerUiLabel: null,
      tupleKey: null,
      reason: 'PROVIDER_STATUS_UNVERIFIED',
    };
  }

  let matchedRule: ProviderStatusMappingRule | null = null;
  for (const line of lines) {
    if (
      line.mainOrderStatus === null ||
      line.mainSubOrderStatus === null ||
      line.skuDisplayStatus === null
    ) {
      return {
        verified: false,
        omsStatus: null,
        providerUiLabel: null,
        tupleKey: null,
        reason: 'PROVIDER_STATUS_UNVERIFIED',
      };
    }
    const key = `${line.mainOrderStatus}:${line.mainSubOrderStatus}:${line.skuDisplayStatus}`;
    const rule = VERIFIED_TUPLE_LOOKUP.get(key);
    if (!rule || !rule.coreOmsStatus) {
      return {
        verified: false,
        omsStatus: null,
        providerUiLabel: null,
        tupleKey: key,
        reason: 'PROVIDER_STATUS_UNVERIFIED',
      };
    }
    if (matchedRule && matchedRule.coreOmsStatus !== rule.coreOmsStatus) {
      return {
        verified: false,
        omsStatus: null,
        providerUiLabel: null,
        tupleKey: key,
        reason: 'MIXED_LINE_STATUS_UNVERIFIED',
      };
    }
    matchedRule = rule;
  }

  return {
    verified: true,
    omsStatus: matchedRule!.coreOmsStatus,
    providerUiLabel: matchedRule!.providerUiLabel,
    tupleKey: matchedRule!.tupleKey,
    reason: 'VERIFIED',
  };
}

export interface VerifiedCoreIngestOrderItem {
  readonly externalItemId?: string;
  readonly externalVariantId?: string;
  readonly sku: string;
  readonly itemName: string;
  readonly quantity: number;
  readonly price: number;
  readonly imageUrl?: string;
}

export interface VerifiedCoreIngestOrder {
  readonly orderSn: string;
  readonly shopId: string;
  readonly status: VerifiedSellerCenterOmsStatus;
  readonly providerTupleKey: string;
  readonly providerUiLabel: string;
  readonly totalAmount: number;
  readonly currency: string;
  readonly trackingNumber?: string;
  readonly packageNumber?: string;
  readonly shippingCarrier?: string;
  readonly paymentMethod?: string;
  readonly paymentMethodRaw?: string;
  readonly paymentStatus?: CanonicalPaymentStatus;
  readonly shipByDate?: number;
  readonly providerCreatedAt: number;
  readonly providerEventTimestamp: number;
  readonly lineStatuses: readonly SellerCenterLineStatus[];
  readonly items: readonly VerifiedCoreIngestOrderItem[];
}

export const SELLER_CENTER_SYNC_BATCH_CAP = 50;

export interface BlockedSellerCenterOrder {
  readonly orderSn: string;
  readonly reason: string;
  readonly tupleKey: string | null;
}

export function mapSellerCenterPageToVerifiedCoreOrders(
  page: SellerCenterOrderPage,
  expectedShopId: string,
): {
  readonly sellerId: string;
  readonly verifiedOrders: readonly VerifiedCoreIngestOrder[];
  readonly blockedOrders: readonly BlockedSellerCenterOrder[];
} {
  const cleanExpected = typeof expectedShopId === 'string' ? expectedShopId.trim() : '';
  if (!cleanExpected || !isSellerId(cleanExpected) || page.sellerId !== cleanExpected) {
    throw new Error('TIKTOK_SELLER_SHOP_SCOPE_MISMATCH');
  }

  if (!Array.isArray(page?.orders)) {
    throw new Error('TIKTOK_SELLER_ORDER_PAGE_INVALID');
  }

  const verifiedOrders: VerifiedCoreIngestOrder[] = [];
  const blockedOrders: BlockedSellerCenterOrder[] = [];

  for (const order of page.orders) {
    if (
      !order ||
      typeof order !== 'object' ||
      Array.isArray(order) ||
      typeof order.orderId !== 'string' ||
      !order.orderId.trim() ||
      !Array.isArray(order.lineStatuses) ||
      !Array.isArray(order.items)
    ) {
      throw new Error('TIKTOK_SELLER_ORDER_INVALID');
    }
    const resolved = resolveVerifiedSellerCenterOmsStatus(order);
    if (!resolved.verified || !resolved.omsStatus || !resolved.tupleKey || !resolved.providerUiLabel) {
      blockedOrders.push({
        orderSn: order.orderId,
        reason: resolved.reason,
        tupleKey: resolved.tupleKey,
      });
      continue;
    }

    const createdAtMs = parseAuthoritativeProviderTimestampMs(order.createTimeRaw);
    if (createdAtMs === null) {
      blockedOrders.push({
        orderSn: order.orderId,
        reason: 'ORDER_CREATED_TIME_MISSING',
        tupleKey: resolved.tupleKey,
      });
      continue;
    }
    const updateAtMs = parseAuthoritativeProviderTimestampMs(order.updateTimeRaw);

    if (!order.items.length) {
      blockedOrders.push({
        orderSn: order.orderId,
        reason: 'ORDER_SKU_NOT_PRESENT',
        tupleKey: resolved.tupleKey,
      });
      continue;
    }

    const mappedItems: VerifiedCoreIngestOrderItem[] = [];
    let totalAmount = 0;
    let currency = 'VND';
    let itemInvalid = false;

    for (const item of order.items) {
      if (item.quantity === null || item.quantity <= 0) {
        itemInvalid = true;
        break;
      }
      const unitPrice = item.itemPriceValue !== null && /^\d+$/.test(item.itemPriceValue)
        ? Number(item.itemPriceValue)
        : null;
      const lineTotal = item.itemTotalValue !== null && /^\d+$/.test(item.itemTotalValue)
        ? Number(item.itemTotalValue)
        : (unitPrice !== null ? unitPrice * item.quantity : null);
      if (unitPrice === null || lineTotal === null) {
        itemInvalid = true;
        break;
      }
      if (item.currency) currency = item.currency;
      totalAmount += lineTotal;
      const itemImageUrl = sanitizeSellerHttpsImageUrl(item.imageUrl);
      const externalItemId = optionalText(item.productId) ?? undefined;
      const externalVariantId = optionalText(item.skuId) ?? undefined;
      mappedItems.push({
        ...(externalItemId ? { externalItemId } : {}),
        ...(externalVariantId ? { externalVariantId } : {}),
        sku: item.sellerSku ?? item.skuId ?? item.productId ?? 'TIKTOK_SKU',
        itemName: item.productName ?? item.skuName ?? 'TikTok Shop Item',
        quantity: item.quantity,
        price: unitPrice,
        ...(itemImageUrl ? { imageUrl: itemImageUrl } : {}),
      });
    }

    if (itemInvalid) {
      blockedOrders.push({
        orderSn: order.orderId,
        reason: 'ORDER_ITEM_PRICE_OR_QTY_UNVERIFIED',
        tupleKey: resolved.tupleKey,
      });
      continue;
    }

    const normalizedEventTs = updateAtMs ?? createdAtMs;
    const trackingList = Array.isArray(order.trackingNumbers) ? order.trackingNumbers : [];
    const primaryTracking = sanitizeTrackingNumber(trackingList[0], order.orderId);
    const primaryPackage = Array.isArray(order.packageIds)
      ? sanitizePackageNumber(order.packageIds[0])
      : undefined;
    const shippingCarrier = resolveSellerOrderShippingCarrier(
      order.deliveryPackages,
      primaryTracking,
      order.shippingCarrier,
    );
    const payment = normalizeOrderPaymentMetadata({
      paymentMethodRaw: order.paymentMethodRaw,
      payTimeRaw: order.paymentTimeRaw,
      orderStatus: resolved.omsStatus,
    });

    const shipByDateMs = parseAuthoritativeProviderTimestampMs(order.shipByTimeRaw);

    verifiedOrders.push({
      orderSn: order.orderId,
      shopId: page.sellerId,
      status: resolved.omsStatus,
      providerTupleKey: resolved.tupleKey,
      providerUiLabel: resolved.providerUiLabel,
      totalAmount,
      currency,
      ...(primaryTracking ? { trackingNumber: primaryTracking } : {}),
      ...(primaryPackage ? { packageNumber: primaryPackage } : {}),
      ...(shippingCarrier ? { shippingCarrier } : {}),
      ...(payment.paymentMethod ? { paymentMethod: payment.paymentMethod } : {}),
      ...(payment.paymentMethodRaw ? { paymentMethodRaw: payment.paymentMethodRaw } : {}),
      ...(payment.paymentStatus ? { paymentStatus: payment.paymentStatus } : {}),
      ...(shipByDateMs !== null ? { shipByDate: shipByDateMs } : {}),
      providerCreatedAt: createdAtMs,
      providerEventTimestamp: normalizedEventTs,
      lineStatuses: order.lineStatuses,
      items: mappedItems,
    });
  }

  return {
    sellerId: page.sellerId,
    verifiedOrders,
    blockedOrders,
  };
}

export interface SellerCenterEndpointAttestation {
  readonly source: 'TIKTOK_SELLER_CENTER_PRIVATE_ENDPOINT';
  readonly verifiedSellerOrigin: string;
  readonly verifiedShopId: string;
  readonly shopName: string | null;
  readonly region: string;
  readonly maskedAccountIdentity: string;
  readonly registryEndpoint: typeof TIKTOK_SELLER_REGISTRY;
  readonly orderListEndpoint: typeof TIKTOK_SELLER_ORDER_LIST;
  readonly endpointHttpStatus: 200;
  readonly endpointAppCode: 0;
  readonly totalCount: number;
  readonly pageCount: number;
  readonly verifiedStatusCount: number;
  readonly hasMore: boolean;
  readonly verifiedAtEpochMs: number;
  readonly nonce: string;
  readonly proofDigest: string;
}

const ATTESTATION_FRESHNESS_WINDOW_MS = 300_000;
const ATTESTATION_NONCE_REGEX = /^[a-zA-Z0-9_-]{16,128}$/;

function isAttestationIdentityMaskedSafe(value: string): boolean {
  if (!value || /[\u0000-\u001f\u007f]/.test(value) || value.length > 120) return false;
  if (!value.includes('*')) return false;
  for (const token of value.split(/\s+/)) {
    const atIdx = token.indexOf('@');
    if (atIdx >= 0 && !token.slice(0, atIdx).includes('*')) return false;
  }
  if (/\d{7,}/.test(value.replace(/[\s.-]+/g, ''))) return false;
  return true;
}

/**
 * Produces a deterministic masked Seller Center operator identity that always
 * includes '*' and never leaks raw phone/email/full seller ID into storage.
 */
export function maskSellerCenterIdentity(
  identity: Pick<SellerCenterIdentity, 'sellerId' | 'shopName'>,
): string {
  const id = String(identity.sellerId ?? '').trim();
  const maskedId = id.length >= 6 ? `${id.slice(0, 3)}***${id.slice(-4)}` : '***';
  const rawName = typeof identity.shopName === 'string' ? identity.shopName.trim() : '';
  const safeName = rawName
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email ẩn]')
    .replace(/\d{7,}/g, (m) => `${m.slice(0, 2)}***${m.slice(-2)}`)
    .replace(/\s+/g, ' ')
    .slice(0, 40);
  return safeName ? `${safeName} (${maskedId})` : `seller_${maskedId}`;
}

export function computeSellerCenterAttestationDigest(input: {
  readonly verifiedSellerOrigin: string;
  readonly verifiedShopId: string;
  readonly region: string;
  readonly registryEndpoint: string;
  readonly orderListEndpoint: string;
  readonly endpointHttpStatus: number;
  readonly endpointAppCode: number;
  readonly totalCount: number;
  readonly pageCount: number;
  readonly verifiedStatusCount: number;
  readonly verifiedAtEpochMs: number;
  readonly nonce: string;
}): string {
  const canonical = [
    'TIKTOK_SELLER_CENTER_PRIVATE_ENDPOINT',
    input.verifiedSellerOrigin,
    input.verifiedShopId,
    input.region,
    input.registryEndpoint,
    input.orderListEndpoint,
    String(input.endpointHttpStatus),
    String(input.endpointAppCode),
    String(input.totalCount),
    String(input.pageCount),
    String(input.verifiedStatusCount),
    String(input.verifiedAtEpochMs),
    input.nonce,
  ].join('|');
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export function buildSellerCenterEndpointAttestation(params: {
  readonly identity: SellerCenterIdentity;
  readonly page: SellerCenterOrderPage;
  readonly verifiedAtEpochMs: number;
  readonly nonce: string;
  readonly verifiedSellerOrigin?: string;
}): SellerCenterEndpointAttestation {
  const verifiedSellerOrigin = params.verifiedSellerOrigin ?? 'https://seller-vn.tiktok.com';
  const { identity, page, verifiedAtEpochMs, nonce } = params;
  if (!isSellerId(identity.sellerId) || identity.sellerId !== page.sellerId) {
    throw new Error('TIKTOK_SELLER_IDENTITY_UNVERIFIED');
  }
  if (!Number.isSafeInteger(verifiedAtEpochMs) || verifiedAtEpochMs <= 0) {
    throw new Error('TIKTOK_ATTESTATION_TIMESTAMP_INVALID');
  }
  if (!ATTESTATION_NONCE_REGEX.test(nonce)) {
    throw new Error('TIKTOK_ATTESTATION_NONCE_INVALID');
  }
  const verifiedStatusCount = page.orders.filter(
    (o) => resolveVerifiedSellerCenterOmsStatus(o).verified,
  ).length;
  const maskedAccountIdentity = maskSellerCenterIdentity(identity);
  const proofDigest = computeSellerCenterAttestationDigest({
    verifiedSellerOrigin,
    verifiedShopId: identity.sellerId,
    region: identity.region,
    registryEndpoint: TIKTOK_SELLER_REGISTRY,
    orderListEndpoint: TIKTOK_SELLER_ORDER_LIST,
    endpointHttpStatus: 200,
    endpointAppCode: 0,
    totalCount: page.totalCount,
    pageCount: page.pageCount,
    verifiedStatusCount,
    verifiedAtEpochMs,
    nonce,
  });

  return {
    source: 'TIKTOK_SELLER_CENTER_PRIVATE_ENDPOINT',
    verifiedSellerOrigin,
    verifiedShopId: identity.sellerId,
    shopName: identity.shopName,
    region: identity.region,
    maskedAccountIdentity,
    registryEndpoint: TIKTOK_SELLER_REGISTRY,
    orderListEndpoint: TIKTOK_SELLER_ORDER_LIST,
    endpointHttpStatus: 200,
    endpointAppCode: 0,
    totalCount: page.totalCount,
    pageCount: page.pageCount,
    verifiedStatusCount,
    hasMore: page.hasMore,
    verifiedAtEpochMs,
    nonce,
    proofDigest,
  };
}

export function verifySellerCenterEndpointAttestation(
  raw: unknown,
  expectedShopId: string,
  nowEpochMs: number,
  allowedOrigins: readonly string[],
):
  | { readonly ok: true; readonly attestation: SellerCenterEndpointAttestation }
  | { readonly ok: false; readonly code: 'SHOP_IDENTITY_MISMATCH' | 'INVALID_SELLER_VERIFICATION_PROOF'; readonly message: string } {
  const obj = record(raw);
  if (!obj) {
    return { ok: false, code: 'INVALID_SELLER_VERIFICATION_PROOF', message: 'attestation must be a JSON object' };
  }
  if (obj.source !== 'TIKTOK_SELLER_CENTER_PRIVATE_ENDPOINT') {
    return { ok: false, code: 'INVALID_SELLER_VERIFICATION_PROOF', message: 'attestation.source invalid' };
  }
  const verifiedSellerOrigin = optionalText(obj.verifiedSellerOrigin);
  if (!verifiedSellerOrigin || !allowedOrigins.includes(verifiedSellerOrigin)) {
    return { ok: false, code: 'INVALID_SELLER_VERIFICATION_PROOF', message: 'attestation.verifiedSellerOrigin is not an allowed official Seller Center origin' };
  }
  const verifiedShopId = optionalText(obj.verifiedShopId);
  if (!verifiedShopId || !isSellerId(verifiedShopId) || /^\d{13,14}$/.test(verifiedShopId)) {
    return { ok: false, code: 'INVALID_SELLER_VERIFICATION_PROOF', message: 'attestation.verifiedShopId invalid' };
  }
  if (verifiedShopId !== expectedShopId) {
    return { ok: false, code: 'SHOP_IDENTITY_MISMATCH', message: `attestation.verifiedShopId '${verifiedShopId}' does not match '${expectedShopId}'` };
  }
  const region = optionalText(obj.region);
  if (!region || !/^[A-Z]{2,8}$/.test(region)) {
    return { ok: false, code: 'INVALID_SELLER_VERIFICATION_PROOF', message: 'attestation.region invalid' };
  }
  if (obj.registryEndpoint !== TIKTOK_SELLER_REGISTRY || obj.orderListEndpoint !== TIKTOK_SELLER_ORDER_LIST) {
    return { ok: false, code: 'INVALID_SELLER_VERIFICATION_PROOF', message: 'attestation endpoint paths do not match Seller Center contract' };
  }
  if (obj.endpointHttpStatus !== 200 || obj.endpointAppCode !== 0) {
    return { ok: false, code: 'INVALID_SELLER_VERIFICATION_PROOF', message: 'attestation endpoint HTTP status or app code invalid' };
  }
  const totalCount = obj.totalCount;
  const pageCount = obj.pageCount;
  const verifiedStatusCount = obj.verifiedStatusCount;
  if (
    typeof totalCount !== 'number' || !Number.isSafeInteger(totalCount) || totalCount < 0 ||
    typeof pageCount !== 'number' || !Number.isSafeInteger(pageCount) || pageCount < 0 ||
    typeof verifiedStatusCount !== 'number' || !Number.isSafeInteger(verifiedStatusCount) || verifiedStatusCount < 0 ||
    verifiedStatusCount > pageCount
  ) {
    return { ok: false, code: 'INVALID_SELLER_VERIFICATION_PROOF', message: 'attestation counts invalid' };
  }
  if (typeof obj.hasMore !== 'boolean') {
    return { ok: false, code: 'INVALID_SELLER_VERIFICATION_PROOF', message: 'attestation.hasMore must be boolean' };
  }
  const verifiedAtEpochMs = obj.verifiedAtEpochMs;
  if (
    typeof verifiedAtEpochMs !== 'number' ||
    !Number.isSafeInteger(verifiedAtEpochMs) ||
    Math.abs(nowEpochMs - verifiedAtEpochMs) > ATTESTATION_FRESHNESS_WINDOW_MS
  ) {
    return { ok: false, code: 'INVALID_SELLER_VERIFICATION_PROOF', message: 'attestation timestamp expired or out of window' };
  }
  const nonce = typeof obj.nonce === 'string' ? obj.nonce : '';
  if (!ATTESTATION_NONCE_REGEX.test(nonce)) {
    return { ok: false, code: 'INVALID_SELLER_VERIFICATION_PROOF', message: 'attestation.nonce format invalid' };
  }
  const maskedAccountIdentity = typeof obj.maskedAccountIdentity === 'string' ? obj.maskedAccountIdentity.trim() : '';
  if (!isAttestationIdentityMaskedSafe(maskedAccountIdentity)) {
    return { ok: false, code: 'INVALID_SELLER_VERIFICATION_PROOF', message: 'attestation.maskedAccountIdentity must be masked safely' };
  }
  const proofDigest = typeof obj.proofDigest === 'string' ? obj.proofDigest.trim().toLowerCase() : '';
  if (!/^[a-f0-9]{64}$/.test(proofDigest)) {
    return { ok: false, code: 'INVALID_SELLER_VERIFICATION_PROOF', message: 'attestation.proofDigest must be 64-char hex' };
  }
  const expectedDigest = computeSellerCenterAttestationDigest({
    verifiedSellerOrigin,
    verifiedShopId,
    region,
    registryEndpoint: obj.registryEndpoint,
    orderListEndpoint: obj.orderListEndpoint,
    endpointHttpStatus: obj.endpointHttpStatus,
    endpointAppCode: obj.endpointAppCode,
    totalCount,
    pageCount,
    verifiedStatusCount,
    verifiedAtEpochMs,
    nonce,
  });
  const gotBuf = Buffer.from(proofDigest, 'hex');
  const expBuf = Buffer.from(expectedDigest, 'hex');
  if (gotBuf.length !== expBuf.length || !timingSafeEqual(gotBuf, expBuf)) {
    return { ok: false, code: 'INVALID_SELLER_VERIFICATION_PROOF', message: 'attestation.proofDigest mismatch' };
  }

  return {
    ok: true,
    attestation: {
      source: 'TIKTOK_SELLER_CENTER_PRIVATE_ENDPOINT',
      verifiedSellerOrigin,
      verifiedShopId,
      shopName: optionalText(obj.shopName),
      region,
      maskedAccountIdentity,
      registryEndpoint: TIKTOK_SELLER_REGISTRY,
      orderListEndpoint: TIKTOK_SELLER_ORDER_LIST,
      endpointHttpStatus: 200,
      endpointAppCode: 0,
      totalCount,
      pageCount,
      verifiedStatusCount,
      hasMore: obj.hasMore,
      verifiedAtEpochMs,
      nonce,
      proofDigest,
    },
  };
}

export interface SellerCenterLogisticTrackItem {
  readonly time: number | string | null;
  readonly title: string | null;
  readonly content: string | null;
  readonly trackStatus: number | string | null;
  readonly location: string | null;
}

export interface SellerCenterLogisticDetailPackage {
  readonly mainOrderId: string | null;
  readonly packageId: string | null;
  readonly trackingNumber: string | null;
  readonly shippingCarrier: string | null;
  readonly tracks: ReadonlyArray<SellerCenterLogisticTrackItem>;
}

export interface SellerCenterLogisticDetailResult {
  readonly ok: boolean;
  readonly sourceEndpoint: typeof TIKTOK_SELLER_LOGISTIC_DETAIL;
  readonly code: number | null;
  readonly packages: ReadonlyArray<SellerCenterLogisticDetailPackage>;
  readonly error?: string;
}

export function parseSellerCenterLogisticDetailResponse(
  payload: unknown,
  expectedOrderId?: string | null
): SellerCenterLogisticDetailResult {
  const obj = payload && typeof payload === 'object' ? (payload as Record<string, any>) : null;
  const code = typeof obj?.code === 'number' && Number.isFinite(obj.code) ? obj.code : null;
  if (!obj || code !== 0) {
    return {
      ok: false,
      sourceEndpoint: TIKTOK_SELLER_LOGISTIC_DETAIL,
      code,
      packages: [],
      error: optionalText(obj?.message || obj?.msg) || `TIKTOK_SELLER_CODE_${code ?? 'MISSING'}`,
    };
  }

  const hasPackageListField = Array.isArray(obj.data?.package_list) || Array.isArray(obj.package_list);
  if (!hasPackageListField) {
    return {
      ok: false,
      sourceEndpoint: TIKTOK_SELLER_LOGISTIC_DETAIL,
      code,
      packages: [],
      error: 'TIKTOK_SELLER_LOGISTIC_CONTRACT_INVALID',
    };
  }
  const rawPkgList = Array.isArray(obj.data?.package_list) ? obj.data.package_list : obj.package_list;
  const wantedOrderId = typeof expectedOrderId === 'string' && expectedOrderId.trim()
    ? expectedOrderId.trim()
    : null;

  const packages: SellerCenterLogisticDetailPackage[] = [];
  for (const rawPkg of rawPkgList) {
    if (!rawPkg || typeof rawPkg !== 'object') continue;
    const mainOrderId =
      optionalText(rawPkg.main_order_id ?? rawPkg.mainOrderId ?? wantedOrderId) ?? null;
    if (wantedOrderId && mainOrderId && mainOrderId !== wantedOrderId) {
      continue;
    }
    const packageId = sanitizePackageNumber(rawPkg.package_id ?? rawPkg.packageId) ?? null;
    const trackingNumber =
      sanitizeTrackingNumber(
        rawPkg.tracking_no ?? rawPkg.trackingNumber ?? rawPkg.last_tracking_no,
        mainOrderId ?? wantedOrderId ?? undefined
      ) ?? null;
    const shippingCarrier =
      sanitizeSellerCarrierName(rawPkg.logistic_supplier?.supplier_name) ??
      sanitizeSellerCarrierName(rawPkg.shipping_carrier) ??
      sanitizeSellerCarrierName(rawPkg.shippingCarrier) ??
      null;

    const rawTracks = Array.isArray(rawPkg.logistic_detail?.track_list)
      ? rawPkg.logistic_detail.track_list
      : Array.isArray(rawPkg.track_list)
        ? rawPkg.track_list
        : [];
    const tracks: SellerCenterLogisticTrackItem[] = [];
    for (const tr of rawTracks) {
      if (!tr || typeof tr !== 'object') continue;
      const rawTime =
        typeof tr.time === 'number' || typeof tr.time === 'string'
          ? tr.time
          : null;
      const title = optionalText(tr.title) ?? null;
      const content = optionalText(tr.content) ?? null;
      if (!rawTime && !title && !content) continue;
      const trackStatus =
        typeof tr.track_status === 'number' || typeof tr.track_status === 'string'
          ? tr.track_status
          : null;
      const location = optionalText(tr.location ?? tr.city) ?? null;
      tracks.push({
        time: rawTime,
        title,
        content,
        trackStatus,
        location,
      });
    }

    packages.push({
      mainOrderId,
      packageId,
      trackingNumber,
      shippingCarrier,
      tracks,
    });
  }

  return {
    ok: true,
    sourceEndpoint: TIKTOK_SELLER_LOGISTIC_DETAIL,
    code: code ?? 0,
    packages,
  };
}

// ---------------------------------------------------------------------------
// R39: TikTok Seller Center Finance Models & Parsers (NO Partner API / NO CSV)
// ---------------------------------------------------------------------------

export interface SellerCenterFeeNode {
  readonly id: string;
  readonly parentId: string | null;
  readonly sourceCode: string;
  readonly amountVnd: number | null;
}

export interface SellerCenterFinanceBreakdown {
  readonly productDiscount: number | null;
  readonly shopVoucher: number | null;
  readonly platformVoucher: number | null;
  readonly fixedFee: number | null;
  readonly serviceFee: number | null;
  readonly paymentFee: number | null;
  readonly affiliateFee: number | null;
  readonly otherFees: number | null;
  readonly totalFees: number | null;
  readonly vat: number | null;
  readonly pit: number | null;
  readonly taxWithheld: number | null;
  readonly shipping: number | null;
  readonly refund: number | null;
}

export interface ParsedSellerCenterTransactionDetail {
  readonly statementDetailId: string;
  readonly orderSn: string;
  readonly settlementStatus: number | null; // 1 = pending, 2 = settled
  readonly settlementAmountVnd: number | null;
  readonly earningAmountVnd: number | null;
  readonly feesVnd: number | null;
  readonly shippingAmountVnd: number | null;
  readonly eventKind: 'INITIAL_SETTLEMENT' | 'ADJUSTMENT';
  readonly occurredAt: number | null;
  readonly details: SellerCenterFinanceBreakdown;
  readonly feeTree: readonly SellerCenterFeeNode[];
  readonly sourceRef: string;
  readonly sourceEventId: string;
}

export function parseSellerCenterMoneyVnd(val: unknown): number | null {
  if (val === undefined || val === null) return null;
  if (typeof val === 'number') {
    return Number.isFinite(val) ? Math.round(val) : null;
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return null;
    const cleaned = trimmed.replace(/,/g, '');
    const num = Number(cleaned);
    return Number.isFinite(num) ? Math.round(num) : null;
  }
  if (typeof val === 'object') {
    const obj = val as Record<string, any>;
    if (obj.amount !== undefined) return parseSellerCenterMoneyVnd(obj.amount);
    if (obj.price_val !== undefined) return parseSellerCenterMoneyVnd(obj.price_val);
    if (obj.val !== undefined) return parseSellerCenterMoneyVnd(obj.val);
  }
  return null;
}

export function parseSellerCenterFinanceOrderList(raw: unknown): {
  readonly orders: ReadonlyArray<{
    readonly statementDetailId: string;
    readonly orderSn: string;
    readonly settlementStatus: number;
    readonly settlementAmountVnd: number | null;
    readonly earningAmountVnd: number | null;
    readonly feesVnd: number | null;
    readonly shippingAmountVnd: number | null;
    readonly placedTimeMs: number | null;
    readonly settlementTimeMs: number | null;
  }>;
  readonly totalCount: number;
  readonly nextCursor?: string;
  readonly hasMore: boolean;
} {
  const data = (raw as any)?.data ?? raw;
  const rawRecords = Array.isArray(data?.order_records)
    ? data.order_records
    : Array.isArray(data?.records)
      ? data.records
      : [];

  const orders = rawRecords.map((r: any) => {
    const statementDetailId = String(r.statement_detail_id ?? r.id ?? '').trim();
    const orderSn = String(r.reference_id ?? r.trade_order_id ?? r.order_id ?? '').trim();
    const settlementStatus = Number(r.settlement_status ?? 0);
    const settlementAmountVnd = parseSellerCenterMoneyVnd(r.settlement_amount);
    const earningAmountVnd = parseSellerCenterMoneyVnd(r.earning_amount);
    const feesVnd = parseSellerCenterMoneyVnd(r.fees);
    const shippingAmountVnd = parseSellerCenterMoneyVnd(r.shipping_amount);

    const parseTs = (val: unknown) => {
      if (!val) return null;
      const n = Number(val);
      if (!Number.isFinite(n) || n <= 0) return null;
      return n > 9999999999 ? n : n * 1000;
    };

    return {
      statementDetailId,
      orderSn,
      settlementStatus,
      settlementAmountVnd,
      earningAmountVnd,
      feesVnd,
      shippingAmountVnd,
      placedTimeMs: parseTs(r.placed_time),
      settlementTimeMs: parseTs(r.settlement_time),
    };
  }).filter((o: any) => o.statementDetailId && o.orderSn);

  const totalCount = Number(data?.total_record ?? data?.total_count ?? orders.length);
  const nextCursor = data?.search_next_cursor ? String(data.search_next_cursor) : undefined;
  const hasMore = Boolean(data?.search_next_has_more ?? data?.has_more ?? false);

  return { orders, totalCount, nextCursor, hasMore };
}

export function parseSellerCenterFinanceTransactionDetail(
  raw: unknown,
  expectedShopId?: string
): ParsedSellerCenterTransactionDetail {
  const root = (raw as any)?.data?.order_record ?? (raw as any)?.order_record ?? (raw as any)?.data ?? raw;
  if (!root || typeof root !== 'object') {
    throw new Error('INVALID_TRANSACTION_DETAIL: Empty order_record in payload');
  }

  const statementDetailId = String(root.statement_detail_id ?? root.id ?? '').trim();
  const orderSn = String(root.reference_id ?? root.trade_order_id ?? root.order_id ?? '').trim();
  if (!statementDetailId || !orderSn) {
    throw new Error('INVALID_TRANSACTION_DETAIL: Missing statement_detail_id or orderSn');
  }

  const rawSellerId = String(root.seller_id ?? root.shop_id ?? '').trim();
  if (expectedShopId && rawSellerId && rawSellerId !== expectedShopId.trim()) {
    throw new Error(`CROSS_SHOP_FINANCE_MISMATCH: Expected shop ${expectedShopId} but payload belongs to ${rawSellerId}`);
  }

  const rawStatus = root.settlement_status;
  const parsedStatusNum =
    rawStatus !== undefined && rawStatus !== null && rawStatus !== '' ? Number(rawStatus) : NaN;
  const settlementStatus = Number.isInteger(parsedStatusNum) ? parsedStatusNum : null;
  const rawSettlementAmount = parseSellerCenterMoneyVnd(root.settlement_amount);
  const earningAmountVnd = parseSellerCenterMoneyVnd(root.earning_amount);
  const feesVnd = parseSellerCenterMoneyVnd(root.fees);
  const shippingAmountVnd = parseSellerCenterMoneyVnd(root.shipping_amount);

  let settlementAmountVnd = rawSettlementAmount;
  // CRITICAL REQUIREMENT: Only positively settled transactions (settlement_status === 2)
  // carry valid settlement payouts. Unsettled/missing status (including status=1 placeholder "0")
  // must fail closed to null so it is NEVER persisted as INITIAL_SETTLEMENT.
  if (settlementStatus !== 2) {
    settlementAmountVnd = null;
  }

  const parseTs = (val: unknown) => {
    if (!val) return null;
    const n = Number(val);
    if (!Number.isFinite(n) || n <= 0) return null;
    return n > 9999999999 ? n : n * 1000;
  };
  const occurredAt = parseTs(root.settlement_time) ?? parseTs(root.placed_time);

  const feeTree: SellerCenterFeeNode[] = [];
  let nodeCounter = 1;

  let productDiscount: number | null = null;
  let shopVoucher: number | null = null;
  let platformVoucher: number | null = null;
  let fixedFee: number | null = null;
  let serviceFee: number | null = null;
  let paymentFee: number | null = null;
  let affiliateFee: number | null = null;
  let otherFees: number | null = null;
  let totalFees: number | null = feesVnd;
  let vat: number | null = null;
  let pit: number | null = null;
  let taxWithheld: number | null = null;
  let shipping: number | null = null;
  let refund: number | null = null;

  const addVnd = (current: number | null, addition: number | null): number | null => {
    if (addition === null) return current;
    return (current ?? 0) + addition;
  };

  const sanitizeFeeCode = (raw: string, fallback: string): string => {
    const cleaned = raw.replace(/[^A-Za-z0-9._:/-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 120);
    return cleaned || fallback;
  };

  const appendSubFees = (subFees: unknown, parentNodeId: string, depth: number) => {
    if (!Array.isArray(subFees) || depth > 8) return;
    for (const sub of subFees) {
      if (!sub || typeof sub !== 'object' || feeTree.length >= 128) continue;
      const subObj = sub as Record<string, unknown>;
      const subType = String(subObj.type ?? subObj.fee_name ?? subObj.statement_item_id ?? '').trim();
      const subAmt = parseSellerCenterMoneyVnd(subObj.amount);
      const subNodeId = `node_${nodeCounter++}`;
      feeTree.push({
        id: subNodeId,
        parentId: parentNodeId,
        sourceCode: sanitizeFeeCode(subType, 'sub_fee'),
        amountVnd: subAmt,
      });
      if (Array.isArray(subObj.sub_fees) && subObj.sub_fees.length > 0) {
        appendSubFees(subObj.sub_fees, subNodeId, depth + 1);
      }
    }
  };

  const processFeeList = (feeList: unknown[], isIncome: boolean) => {
    if (!Array.isArray(feeList)) return;
    for (const item of feeList) {
      if (!item || typeof item !== 'object') continue;
      const itemObj = item as Record<string, unknown>;
      const type = String(itemObj.type ?? itemObj.fee_name ?? itemObj.statement_item_id ?? '').trim();
      const rawAmt = parseSellerCenterMoneyVnd(itemObj.amount);
      const amountVnd = rawAmt;

      const nodeId = `node_${nodeCounter++}`;
      const sourceCode = sanitizeFeeCode(type, isIncome ? 'income_fee' : 'outcome_fee');

      if (feeTree.length < 128) {
        feeTree.push({
          id: nodeId,
          parentId: null,
          sourceCode,
          amountVnd,
        });

        // Recurse sub_fees for feeTree hierarchy drilldown ONLY (do not add to top-level bucket to prevent double-counting!)
        if (Array.isArray(itemObj.sub_fees) && itemObj.sub_fees.length > 0) {
          appendSubFees(itemObj.sub_fees, nodeId, 1);
        }
      }

      // Map top-level nodes only to 14 signed integer VND fields
      const lower = type.toLowerCase();
      if (isIncome) {
        if (lower.includes('product_discount') || lower.includes('subtotal_discount')) {
          productDiscount = addVnd(productDiscount, amountVnd);
        } else if (lower.includes('seller_discount') || lower.includes('shop_voucher')) {
          shopVoucher = addVnd(shopVoucher, amountVnd);
        } else if (lower.includes('platform_discount') || lower.includes('platform_voucher')) {
          platformVoucher = addVnd(platformVoucher, amountVnd);
        } else if (lower.includes('refund')) {
          refund = addVnd(refund, amountVnd);
        }
      } else {
        // Outcome
        if (lower === 'total_transaction_fee' || lower.includes('transaction_fee')) {
          paymentFee = addVnd(paymentFee, amountVnd);
        } else if (
          lower === 'platform_commission' ||
          (lower.includes('commission') && !lower.includes('affiliate')) ||
          lower === 'id_order_processing_fee' ||
          lower.includes('vn_fix_infrastructure_fee') ||
          lower.includes('order_processing_fee')
        ) {
          fixedFee = addVnd(fixedFee, amountVnd);
        } else if (
          lower.includes('shipping_fee_guarantee_service_fee') ||
          lower.includes('service_fee')
        ) {
          serviceFee = addVnd(serviceFee, amountVnd);
        } else if (lower.includes('affiliate_commission') || lower.includes('affiliate')) {
          affiliateFee = addVnd(affiliateFee, amountVnd);
        } else if (lower === 'withholding_vat' || lower.includes('vat')) {
          vat = addVnd(vat, amountVnd);
        } else if (lower === 'withholding_pit' || lower.includes('pit')) {
          pit = addVnd(pit, amountVnd);
        } else if (lower === 'seller_shipping_fee' || lower.includes('shipping_fee')) {
          shipping = addVnd(shipping, amountVnd);
        } else if (lower.includes('refund')) {
          refund = addVnd(refund, amountVnd);
        } else {
          otherFees = addVnd(otherFees, amountVnd);
        }
      }
    }
  };

  const incomeList = Array.isArray(root.in_come?.fee_list) ? root.in_come.fee_list : [];
  const outcomeList = Array.isArray(root.out_come?.fee_list) ? root.out_come.fee_list : [];

  processFeeList(incomeList, true);
  processFeeList(outcomeList, false);

  if (vat !== null || pit !== null) {
    taxWithheld = (vat ?? 0) + (pit ?? 0);
  }

  const eventKind = (settlementAmountVnd !== null && settlementAmountVnd < 0)
    ? 'ADJUSTMENT'
    : 'INITIAL_SETTLEMENT';

  return {
    statementDetailId,
    orderSn,
    settlementStatus,
    settlementAmountVnd,
    earningAmountVnd,
    feesVnd,
    shippingAmountVnd,
    eventKind,
    occurredAt,
    details: {
      productDiscount,
      shopVoucher,
      platformVoucher,
      fixedFee,
      serviceFee,
      paymentFee,
      affiliateFee,
      otherFees,
      totalFees,
      vat,
      pit,
      taxWithheld,
      shipping,
      refund,
    },
    feeTree,
    sourceRef: `tiktok_settlement:${statementDetailId}`,
    sourceEventId: `tiktok_stmt_${statementDetailId}`,
  };
}

export function parseSellerCenterBuyerPayment(raw: unknown, targetOrderSn?: string): {
  readonly orderSn: string;
  readonly grandTotalVnd: number | null;
  readonly currency: string;
  readonly observedAt: number;
} | null {
  const data = (raw as any)?.data ?? raw;
  const mainOrders = Array.isArray(data?.main_order)
    ? data.main_order
    : Array.isArray(data?.orders)
      ? data.orders
      : [];

  const order = targetOrderSn
    ? mainOrders.find((o: any) => String(o.main_order_id ?? o.order_id ?? '') === targetOrderSn)
    : mainOrders[0];

  if (!order) return null;

  const orderSn = String(order.main_order_id ?? order.order_id ?? targetOrderSn ?? '').trim();
  const grandTotalVnd = parseSellerCenterMoneyVnd(order.price_module?.grand_total ?? order.grand_total);
  const currency = String(order.price_module?.grand_total?.currency ?? 'VND');

  return {
    orderSn,
    grandTotalVnd,
    currency,
    observedAt: Date.now(),
  };
}
