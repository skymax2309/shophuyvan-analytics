/**
 * Canonical Channel Connector Contract (Rule 21.9 / Core Anti-Hardcode / Types & Pure Wire Validators)
 * All marketplace and website adapters (Shopee, TikTok Shop, Lazada, Website, etc.)
 * MUST implement this interface and register via ConnectorRegistry.
 */

export type ChannelId = string;

export interface ChannelManifest {
  readonly channelId: ChannelId;
  readonly displayName: string;
  readonly category: 'marketplace' | 'website' | 'pos' | 'custom';
  readonly supportsWebhook: boolean;
  readonly supportsInventoryPush: boolean;
  readonly supportsChat?: boolean;
  readonly supportsAds?: boolean;
  readonly enabledByDefault: boolean;
}

export interface ShopAppCredentials {
  readonly channelId: ChannelId;
  readonly shopId: string;
  readonly environment: 'live' | 'test';
  readonly partnerId?: string;
  readonly partnerKey?: string;
  readonly redirectUrl?: string;
  readonly chatAppKey?: string;
  readonly chatAppSecret?: string;
  readonly chatCallbackUrl?: string;
  readonly adsPartnerId?: string;
  readonly adsPartnerKey?: string;
  readonly adsRedirectUrl?: string;
}

export interface ChannelTokenPair {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expireAtEpochMs: number;
  readonly refreshTokenExpireAtEpochMs?: number;
  readonly openId?: string;
  readonly sellerId?: string;
}

export interface ChannelAuthContext {
  readonly tenantId: string;
  readonly shopId: string;
  readonly channelId: ChannelId;
  readonly credentials: ShopAppCredentials;
  readonly tokens?: ChannelTokenPair;
}

export interface OrderItem {
  readonly externalItemId?: string;
  readonly externalVariantId?: string;
  readonly externalSku: string;
  readonly itemName: string;
  readonly quantity: number;
  readonly unitPrice: number;
  readonly imageUrl?: string;
}

export interface ExternalOrderPayload {
  readonly externalOrderId: string;
  readonly channelId: ChannelId;
  readonly shopId: string;
  readonly status: string;
  readonly currency: string;
  readonly totalAmount: number;
  readonly explicitTotalAmount?: number | null;
  readonly priceVerified?: boolean;
  readonly incompleteReason?: string;
  readonly buyerName?: string;
  readonly buyerPhoneMasked?: string;
  readonly trackingNumber?: string;
  readonly packageNumber?: string;
  readonly packages?: ReadonlyArray<{
    readonly packageNumber: string;
    readonly trackingNumber?: string;
    readonly shippingCarrier?: string;
  }>;
  readonly shippingCarrier?: string;
  readonly paymentMethod?: string;
  readonly paymentMethodRaw?: string;
  readonly paymentStatus?: 'COD' | 'PAID' | 'UNPAID' | 'UNKNOWN';
  readonly payTimeIso?: string;
  readonly isExpress?: boolean;
  readonly shipByDateIso?: string;
  readonly createdAtIso?: string;
  readonly updatedAtIso?: string;
  readonly items: ReadonlyArray<OrderItem>;
}

export interface OrderFetchFilter {
  readonly sinceIso?: string;
  readonly untilIso?: string;
  readonly updatedAfterIso?: string;
  readonly timeRangeField?: 'create_time' | 'update_time';
  readonly status?: string;
  readonly pageSize?: number;
  readonly cursor?: string;
  readonly existingTrackingByOrderSn?: Readonly<Record<string, string>>;
  readonly maxTrackingLookups?: number;
  readonly skipUnarrangedReadyToShipTracking?: boolean;
}

export interface NormalizedOrderPage {
  readonly orders: ReadonlyArray<ExternalOrderPayload>;
  readonly nextCursor?: string;
  readonly hasMore: boolean;
  readonly upstreamSubrequestsUsed?: number;
}

export interface NormalizedWebhookEvent {
  readonly eventId: string;
  readonly channelId: ChannelId;
  readonly shopId: string;
  readonly eventType: 'ORDER_STATUS_UPDATE' | 'ORDER_CREATED' | 'TRACKING_UPDATE' | 'CHAT_MESSAGE' | 'STOCK_ALERT';
  readonly orderSn?: string;
  readonly timestampEpochMs: number;
  readonly payloadSummary: Record<string, unknown>;
  readonly rawR2Key?: string;
}

export interface ArrangeShipmentRequest {
  readonly orderSn: string;
  readonly trackingNumber?: string;
  readonly shippingCarrier?: string;
  readonly pickupTimeSlot?: string;
}

export interface ArrangeShipmentResult {
  readonly success: boolean;
  readonly orderSn: string;
  readonly trackingNumber: string;
  readonly carrier: string;
  readonly labelAvailable: boolean;
  readonly message?: string;
}

export interface SkuStockUpdate {
  readonly externalSku: string;
  readonly externalItemId?: string;
  readonly externalVariantId?: string;
  readonly availableQty: number;
}

export interface BatchSyncResult {
  readonly successCount: number;
  readonly failedCount: number;
  readonly errors?: ReadonlyArray<{ readonly sku: string; readonly error: string }>;
}

export interface CatalogVariant {
  readonly externalItemId: string;
  readonly externalVariantId: string;
  readonly externalSku: string | null;
  readonly title: string;
  readonly variantName: string | null;
  readonly price: number | null;
  /** Marketplace-reported quantity only; never physical warehouse stock. */
  readonly stockQuantity: number | null;
  readonly stockSource: 'SHOPEE_AVAILABLE' | 'LAZADA_REPORTED' | 'TIKTOK_SELLER_CENTER_REPORTED';
  readonly stockSemantic?: 'NET_AVAILABLE' | 'GROSS_REPORTED' | 'UNKNOWN';
  readonly stockField?: string;
  readonly status: string | null;
  readonly imageUrl?: string;
  readonly itemImageUrl?: string;
}

export interface NormalizedProductPage {
  readonly channelId: ChannelId;
  readonly shopId: string;
  readonly products: ReadonlyArray<CatalogVariant>;
  readonly nextCursor?: string;
  readonly hasMore: boolean;
}

/** Exact numeric provider identity. Reject unsafe JSON numbers instead of rounding IDs. */
export function catalogProviderId(value: unknown): string {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return String(value);
  if (typeof value === 'string' && /^[0-9]{1,64}$/.test(value)) return value;
  throw new Error('CATALOG_ID_INVALID');
}

export function catalogOptionalText(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

export function catalogNonnegativeNumber(value: unknown, integer = false): number | null {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^[0-9]+(?:\.[0-9]+)?$/.test(value))) return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 && (!integer || Number.isSafeInteger(n)) ? n : null;
}

export function catalogImageUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 4096) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? value : undefined;
  } catch { return undefined; }
}

export function catalogPageOffset(cursor?: string): number {
  if (cursor === undefined) return 0;
  if (!/^(0|[1-9][0-9]*)$/.test(cursor) || !Number.isSafeInteger(Number(cursor))) throw new Error('CATALOG_CURSOR_INVALID');
  return Number(cursor);
}

export interface NormalizedChatSession {
  readonly sessionId: string;
  readonly shopId: string;
  readonly buyerId: string;
  readonly buyerName: string;
  readonly unreadCount: number;
  readonly lastMessagePreview: string;
  readonly lastMessageTimestampEpochMs: number;
}

export interface NormalizedChatMessage {
  readonly messageId: string;
  readonly sessionId: string;
  readonly senderType: 'BUYER' | 'SELLER' | 'SYSTEM';
  readonly contentType: 'TEXT' | 'IMAGE' | 'ORDER_CARD' | 'PRODUCT_CARD';
  readonly contentText: string;
  readonly mediaUrl?: string;
  readonly timestampEpochMs: number;
}

export interface SendChatMessageInput {
  readonly sessionId: string;
  readonly buyerId: string;
  readonly contentType: 'TEXT' | 'IMAGE';
  readonly content: string;
}

export interface SendChatMessageResult {
  readonly success: boolean;
  readonly messageId: string;
  readonly timestampEpochMs: number;
}

export interface AdsBalanceSnapshot {
  readonly shopId: string;
  readonly totalBalance: number;
  readonly currency: string;
  readonly cashBalance: number;
  readonly bonusBalance: number;
}

export interface AdsDailyMetric {
  readonly reportDate: string;
  readonly adSpend: number;
  readonly impressions: number;
  readonly clicks: number;
  readonly ctr: number;
  readonly ordersCount: number;
  readonly adsGmv: number;
  readonly roas: number;
  readonly cpc: number;
}

export interface ProductCampaignMetric {
  readonly campaignId: string;
  readonly campaignName: string;
  readonly externalItemId: string;
  readonly skuTitle: string;
  readonly status: 'ONGOING' | 'PAUSED' | 'CLOSED';
  readonly dailyBudget: number;
  readonly adSpend: number;
  readonly ordersCount: number;
  readonly adsGmv: number;
  readonly roas: number;
}

export interface AdsOptimizationSuggestion {
  readonly suggestionId: string;
  readonly campaignId: string;
  readonly skuTitle: string;
  readonly currentBid: number;
  readonly suggestedBid: number;
  readonly reason: string;
  readonly expectedRoasLiftPercent: number;
}

export interface AdsBudgetOrBidUpdate {
  readonly campaignId: string;
  readonly targetType: 'BUDGET' | 'BID' | 'STATUS';
  readonly newValue: number | string;
}

export interface AdsUpdateReceipt {
  readonly success: boolean;
  readonly campaignId: string;
  readonly appliedValue: number | string;
  readonly appliedAtIso: string;
  readonly operatorId: string;
}

export interface ChannelHealthStatus {
  readonly channelId: ChannelId;
  readonly healthy: boolean;
  readonly checkedAtIso: string;
  readonly message?: string;
}

/**
 * Universal IChannelConnector Interface
 * Single Responsibility & Registry Driven (Rule 21.9)
 */
export interface IChannelConnector {
  readonly manifest: ChannelManifest;

  // Group 1: Per-Shop OAuth & Token Management
  buildAuthorizationUrl?(config: ShopAppCredentials, state: string): string | Promise<string>;
  exchangeCodeForToken?(config: ShopAppCredentials, code: string): Promise<ChannelTokenPair>;
  refreshAccessToken?(config: ShopAppCredentials, refreshToken: string): Promise<ChannelTokenPair>;
  getShopInfo?(auth: ChannelAuthContext): Promise<{ shopName: string; region?: string; status?: string }>;

  // Group 2: Webhook & Order Ingestion
  verifyWebhookSignature?(config: ShopAppCredentials, rawBody: string, headers: Record<string, string>): Promise<boolean>;
  parseWebhookEvent?(rawBody: string): Promise<NormalizedWebhookEvent>;
  fetchOrders(auth: ChannelAuthContext, filter: OrderFetchFilter): Promise<NormalizedOrderPage>;

  // Group 3: Logistics & Thermal Print
  arrangeShipment?(auth: ChannelAuthContext, request: ArrangeShipmentRequest): Promise<ArrangeShipmentResult>;
  downloadShippingLabelPdf?(auth: ChannelAuthContext, orderIds: ReadonlyArray<string>): Promise<Uint8Array>;

  // Group 4: Inventory Sync & Catalog
  pushInventory(auth: ChannelAuthContext, updates: ReadonlyArray<SkuStockUpdate>): Promise<BatchSyncResult>;
  fetchProducts?(auth: ChannelAuthContext, cursor?: string): Promise<NormalizedProductPage>;

  // Group 5: Instant Messaging / ERP IM Chat
  listChatSessions?(auth: ChannelAuthContext): Promise<ReadonlyArray<NormalizedChatSession>>;
  getChatMessages?(auth: ChannelAuthContext, sessionId: string): Promise<ReadonlyArray<NormalizedChatMessage>>;
  sendChatMessage?(auth: ChannelAuthContext, payload: SendChatMessageInput): Promise<SendChatMessageResult>;
  recallChatMessage?(auth: ChannelAuthContext, sessionId: string, messageId: string): Promise<boolean>;
  markSessionRead?(auth: ChannelAuthContext, sessionId: string): Promise<boolean>;

  // Group 6: Sàn Ads Service
  getAdsTotalBalance?(auth: ChannelAuthContext): Promise<AdsBalanceSnapshot>;
  getDailyAdsPerformance?(auth: ChannelAuthContext, dateFrom: string, dateTo: string): Promise<ReadonlyArray<AdsDailyMetric>>;
  getProductCampaignPerformance?(auth: ChannelAuthContext, campaignIds: ReadonlyArray<string>): Promise<ReadonlyArray<ProductCampaignMetric>>;
  getAdsOptimizationSuggestions?(auth: ChannelAuthContext): Promise<ReadonlyArray<AdsOptimizationSuggestion>>;
  applyApprovedAdsAdjustment?(auth: ChannelAuthContext, approvalId: string, adjustment: AdsBudgetOrBidUpdate): Promise<AdsUpdateReceipt>;

  // Health Check
  healthCheck(): Promise<ChannelHealthStatus>;
}
