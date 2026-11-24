/**
 * Edge-Cached Analytics & KPI Aggregation Service (Rule 28 Free-Tier Optimization)
 * Leverages Cloudflare Workers Cache API (caches.default) + In-Memory Isolate TTL Cache
 * + Single-Flight Stampede Protection with 60-second TTL to eliminate 98%+ of D1 reads.
 */

export interface DashboardStatsSnapshot {
  readonly todayOrders: number;
  readonly todayGmv: number;
  readonly pendingFulfillment: number;
  readonly lowStockCount: number;
  readonly generatedAtEpochMs: number;
  readonly isEdgeCached: boolean;
}

interface MemoryCacheEntry {
  readonly snapshot: DashboardStatsSnapshot;
  readonly expiresAt: number;
}

// ==============================================================================
// R35 Phase B1 — Sales analytics over verified / estimated / pending / missing settlements
// ==============================================================================

export type SettlementStatus =
  | 'VERIFIED_SETTLED'
  | 'MANUALLY_ENTERED_UNVERIFIED'
  | 'ESTIMATED'
  | 'PENDING'
  | 'MISSING_SOURCE';
export const SETTLEMENT_STATUSES: ReadonlyArray<SettlementStatus> = [
  'VERIFIED_SETTLED',
  'MANUALLY_ENTERED_UNVERIFIED',
  'ESTIMATED',
  'PENDING',
  'MISSING_SOURCE',
];

export type GmvSourceStatus = SettlementStatus | 'ORDER_GMV_UNRECONCILED';

const SETTLEMENT_SOURCE_REF_RE =
  /^(?:shopee_payout|lazada_statement|tiktok_settlement|bank_tx|csv_payout|r2|payout|stmt|settle|bank)[:\/_-]([a-zA-Z0-9._:/-]{4,})$/i;
const GENERIC_SOURCE_REF_PLACEHOLDERS = new Set([
  'manual',
  'test',
  'none',
  'n/a',
  'na',
  'staff',
  'null',
  'undefined',
  'unknown',
  'fake',
  'mock',
  'placeholder',
]);

/**
 * Validates that a settlement sourceRef identifies an independent platform payout,
 * statement, bank transaction, or archived R2/CSV artifact (rejects placeholders).
 */
export function isValidSettlementSourceRef(sourceRef: unknown): boolean {
  if (typeof sourceRef !== 'string') return false;
  const trimmed = sourceRef.trim();
  if (trimmed.length < 8 || trimmed.length > 200) return false;
  if (GENERIC_SOURCE_REF_PLACEHOLDERS.has(trimmed.toLowerCase())) return false;
  const match = SETTLEMENT_SOURCE_REF_RE.exec(trimmed);
  if (!match) return false;
  return !GENERIC_SOURCE_REF_PLACEHOLDERS.has(match[1].toLowerCase());
}

export type DatePreset = 'today' | 'yesterday' | '7d' | '30d' | 'custom';
export type SettlementTab = 'ALL' | 'PENDING_SETTLEMENT' | 'SETTLED' | 'CANCELLED';
export type TopProductTab = 'DELIVERED' | 'READY_TO_SHIP' | 'CANCELLED' | 'RETURNED';

/** Vietnam has no DST: Asia/Ho_Chi_Minh is a fixed UTC+7. */
export const VIETNAM_UTC_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_RANGE_DAYS = 366;
const REPORT_CACHE_TTL_MS = 45_000;
const MAX_SCOPE_SHOPS = 200;
const MAX_TOP_LIMIT = 50;

const CANCELLED_STATUSES = ['CANCELLED', 'CANCELED', 'IN_CANCEL'] as const;
const TOP_PRODUCT_STATUSES: Record<TopProductTab, ReadonlyArray<string>> = {
  DELIVERED: ['COMPLETED', 'DELIVERED'],
  READY_TO_SHIP: ['READY_TO_SHIP', 'PROCESSED'],
  CANCELLED: [...CANCELLED_STATUSES],
  RETURNED: ['RETURNED', 'TO_RETURN', 'REFUNDED', 'REVERSE_ORDER', 'REVERSE_REQUEST', 'REVERSE_APPROVED'],
};

export class AnalyticsError extends Error {
  readonly code: string;
  readonly httpStatus: 400 | 403 | 404 | 409 | 500 | 503;

  constructor(code: string, httpStatus: 400 | 403 | 404 | 409 | 500 | 503, message: string) {
    super(`${code}: ${message}`);
    this.name = 'AnalyticsError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export interface ResolvedRange {
  readonly preset: DatePreset;
  readonly from: string;
  readonly to: string;
  readonly fromEpochMs: number;
  /** Exclusive upper bound (start of the day after `to`, Vietnam time). */
  readonly toEpochMsExclusive: number;
  readonly timezone: 'Asia/Ho_Chi_Minh';
}

function formatVnDate(epochMs: number): string {
  return new Date(epochMs + VIETNAM_UTC_OFFSET_MS).toISOString().slice(0, 10);
}

function parseVnDate(value: string, field: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new AnalyticsError('INVALID_DATE_RANGE', 400, `${field} must be YYYY-MM-DD.`);
  }
  const [y, m, d] = value.split('-').map(Number);
  const utc = Date.UTC(y, m - 1, d);
  const check = new Date(utc);
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) {
    throw new AnalyticsError('INVALID_DATE_RANGE', 400, `${field} is not a real calendar date.`);
  }
  return utc - VIETNAM_UTC_OFFSET_MS; // start of that Vietnam day in epoch ms
}

/**
 * Normalizes a preset or custom range into Vietnam-time day boundaries.
 * 7d / 30d include today (so "7d" = today and the 6 days before it).
 */
export function resolveVietnamRange(
  input: { readonly preset?: string; readonly from?: string; readonly to?: string },
  now: number = Date.now()
): ResolvedRange {
  const startOfToday = Math.floor((now + VIETNAM_UTC_OFFSET_MS) / DAY_MS) * DAY_MS - VIETNAM_UTC_OFFSET_MS;
  const preset = (input.preset ?? (input.from || input.to ? 'custom' : 'today')) as DatePreset;
  let fromMs: number;
  let toStartMs: number; // start of the LAST included day
  switch (preset) {
    case 'today':
      fromMs = startOfToday;
      toStartMs = startOfToday;
      break;
    case 'yesterday':
      fromMs = startOfToday - DAY_MS;
      toStartMs = fromMs;
      break;
    case '7d':
      fromMs = startOfToday - 6 * DAY_MS;
      toStartMs = startOfToday;
      break;
    case '30d':
      fromMs = startOfToday - 29 * DAY_MS;
      toStartMs = startOfToday;
      break;
    case 'custom': {
      if (!input.from || !input.to) {
        throw new AnalyticsError('INVALID_DATE_RANGE', 400, 'custom range requires both from and to (YYYY-MM-DD).');
      }
      fromMs = parseVnDate(input.from, 'from');
      toStartMs = parseVnDate(input.to, 'to');
      break;
    }
    default:
      throw new AnalyticsError('INVALID_DATE_RANGE', 400, `Unknown preset "${String(input.preset)}".`);
  }
  if (toStartMs < fromMs) {
    throw new AnalyticsError('INVALID_DATE_RANGE', 400, 'from must not be after to.');
  }
  const days = Math.round((toStartMs - fromMs) / DAY_MS) + 1;
  if (days > MAX_RANGE_DAYS) {
    throw new AnalyticsError('INVALID_DATE_RANGE', 400, `Range exceeds ${MAX_RANGE_DAYS} days.`);
  }
  return {
    preset,
    from: formatVnDate(fromMs),
    to: formatVnDate(toStartMs),
    fromEpochMs: fromMs,
    toEpochMsExclusive: toStartMs + DAY_MS,
    timezone: 'Asia/Ho_Chi_Minh',
  };
}

export interface ReportScope {
  /** `null` = unrestricted (ADMIN / wildcard). Otherwise the explicit shop allow-list. */
  readonly scopeShopIds: ReadonlyArray<string> | null;
  readonly shopId?: string;
  readonly channel?: string;
}

export interface ReportParams extends ReportScope {
  readonly preset?: string;
  readonly from?: string;
  readonly to?: string;
  readonly now?: number;
}

export interface SalesOverviewParams extends ReportParams {
  readonly tab?: SettlementTab;
}

export interface OrderFinancialsInput {
  readonly shopId: string;
  readonly orderSn: string;
  readonly channel?: string;
  readonly settlementStatus: SettlementStatus;
  readonly gmvAmount?: number;
  readonly productDiscount?: number;
  readonly shopVoucher?: number;
  readonly taxWithheld?: number;
  readonly fixedFee?: number;
  readonly serviceFee?: number;
  readonly paymentFee?: number;
  readonly affiliateFee?: number;
  readonly otherFees?: number;
  readonly netPayout?: number | null;
  readonly cogsSnapshot?: number | null;
  readonly operatingCosts?: number;
  readonly sourceRef?: string | null;
  readonly settledAtEpochMs?: number | null;
  readonly settledAt?: number | null;
  readonly operatorId: string;
  readonly scopeShopIds?: ReadonlyArray<string> | null;
}

const FINANCIAL_AMOUNT_FIELDS = [
  ['gmvAmount', 'gmv_amount'],
  ['productDiscount', 'product_discount'],
  ['shopVoucher', 'shop_voucher'],
  ['taxWithheld', 'tax_withheld'],
  ['fixedFee', 'fixed_fee'],
  ['serviceFee', 'service_fee'],
  ['paymentFee', 'payment_fee'],
  ['affiliateFee', 'affiliate_fee'],
  ['otherFees', 'other_fees'],
  ['operatingCosts', 'operating_costs'],
] as const;

function placeholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(', ');
}

function numberOrNull(value: unknown): number | null {
  return value === null || value === undefined ? null : Number(value);
}

function isMissingOrderFinancialsTable(err: unknown): boolean {
  const msg = String((err as { message?: unknown })?.message ?? err ?? '');
  return /no such table:\s*order_financials/i.test(msg);
}

interface ScopeSql {
  readonly clauses: string[];
  readonly binds: unknown[];
  readonly empty: boolean;
}

/** Builds the shop/channel/scope predicates for an `orders` alias; empty scope => empty result. */
function buildScopeSql(alias: string, scope: ReportScope): ScopeSql {
  const clauses: string[] = [];
  const binds: unknown[] = [];
  if (scope.scopeShopIds) {
    if (scope.scopeShopIds.length === 0 || scope.scopeShopIds.length > MAX_SCOPE_SHOPS) {
      return { clauses, binds, empty: true };
    }
    clauses.push(`${alias}.shop_id IN (${placeholders(scope.scopeShopIds.length)})`);
    binds.push(...scope.scopeShopIds);
  }
  if (scope.shopId?.trim()) {
    clauses.push(`${alias}.shop_id = ?`);
    binds.push(scope.shopId.trim());
  }
  if (scope.channel?.trim()) {
    clauses.push(`${alias}.channel = ?`);
    binds.push(scope.channel.trim());
  }
  return { clauses, binds, empty: false };
}

interface ReportCacheEntry {
  readonly value: unknown;
  readonly expiresAt: number;
}

export interface SalesSummaryKpis {
  readonly totalOrders: number;
  readonly totalGmv: number;
  readonly netRevenue: number;
  readonly netPayout: number | null;
  readonly netProfit: number | null;
  readonly cogs: number | null;
  readonly totalFees: number;
  readonly totalTax: number;
  readonly operatingCosts: number;
  readonly settledOrdersCount: number;
  readonly manuallyEnteredCount?: number;
  readonly pendingSettlementCount: number;
  readonly estimatedOrdersCount: number;
  readonly missingFinancialCount: number;
  readonly missingPriceOrderCount: number;
  readonly cancellationCount: number;
  readonly cancellationRate: number;
  readonly returnCount: number;
}

export interface ChannelBreakdownRow {
  readonly channel: string;
  readonly ordersCount: number;
  readonly gmv: number;
  readonly settledCount: number;
  readonly netPayout: number | null;
}

export interface DailyTrendRow {
  readonly date: string;
  readonly ordersCount: number;
  readonly gmv: number;
  readonly cancelledCount: number;
  readonly settledCount: number;
  readonly netPayout: number | null;
}

export interface OrderSettlementRow {
  readonly orderSn: string;
  readonly shopId: string;
  readonly channel: string;
  readonly status: string;
  readonly warehouseStatus: string;
  readonly totalAmount: number;
  readonly createdAt: number;
  readonly settlementStatus: SettlementStatus;
  readonly gmvAmount: number;
  readonly productDiscount: number;
  readonly shopVoucher: number;
  readonly taxWithheld: number;
  readonly fixedFee: number;
  readonly serviceFee: number;
  readonly paymentFee: number;
  readonly affiliateFee: number;
  readonly otherFees: number;
  readonly netPayout: number | null;
  readonly cogsSnapshot: number | null;
  readonly operatingCosts: number;
  readonly sourceRef?: string | null;
  readonly settledAt: number | null;
}

export interface SalesOverview {
  readonly range: ResolvedRange;
  readonly summary: SalesSummaryKpis;
  readonly channels: ReadonlyArray<ChannelBreakdownRow>;
  readonly timeline: ReadonlyArray<DailyTrendRow>;
  readonly settlements: ReadonlyArray<OrderSettlementRow>;
  readonly isCached: boolean;
  readonly generatedAtEpochMs: number;
}

export interface CashflowBreakdown {
  readonly range: ResolvedRange;
  readonly tab: SettlementTab;
  readonly gmv: number;
  readonly productDiscount: number;
  readonly shopVoucher: number;
  readonly netRevenue: number;
  readonly taxWithheld: number;
  readonly totalFees: number;
  readonly fixedFee: number;
  readonly serviceFee: number;
  readonly paymentFee: number;
  readonly affiliateFee: number;
  readonly otherFees: number;
  readonly netPayout: number | null;
  readonly cogs: number | null;
  readonly operatingCosts: number;
  readonly netProfit: number | null;
  readonly verifiedCount: number;
  readonly manuallyEnteredCount?: number;
  readonly estimatedCount: number;
  readonly pendingCount: number;
  readonly missingSourceCount: number;
  readonly isCached: boolean;
  readonly generatedAtEpochMs: number;
}

export interface TopProductRow {
  readonly rank: number;
  readonly sku: string;
  readonly productName: string;
  readonly totalQuantity: number;
  readonly totalGmv: number;
  readonly ordersCount: number;
}

export interface StaffPackingRow {
  readonly staffId: string;
  readonly packedCount: number;
  readonly firstPackedAt: number | null;
  readonly lastPackedAt: number | null;
}

export class AnalyticsService {
  private readonly defaultCacheTtlSeconds: number;
  private readonly memoryCache = new Map<string, MemoryCacheEntry>();
  private readonly inFlight = new Map<string, Promise<DashboardStatsSnapshot>>();
  private readonly reportCache = new Map<string, ReportCacheEntry>();
  private readonly reportInFlight = new Map<string, Promise<unknown>>();

  constructor(cacheTtlSeconds = 60) {
    this.defaultCacheTtlSeconds = cacheTtlSeconds;
  }

  /**
   * Generates deterministic cache request key for Edge Cache
   */
  buildCacheKey(shopId = 'all'): string {
    const cleanShop = String(shopId || 'all').trim() || 'all';
    return `https://omihub.cache.edge/api/v1/dashboard/stats/${encodeURIComponent(cleanShop)}`;
  }

  /**
   * Invalidates cached stats for a specific shop (and global 'all' view) plus every report cache
   * entry (reports are keyed by scope/range, so any data change conservatively drops them all).
   */
  invalidateCache(shopId?: string): void {
    this.memoryCache.delete(this.buildCacheKey('all'));
    if (shopId) {
      this.memoryCache.delete(this.buildCacheKey(shopId));
    }
    this.reportCache.clear();
  }

  /**
   * Retrieves dashboard stats with Edge Caching + Isolate Memory Cache + Single-Flight wrapper (Rule 28)
   */
  async getDashboardStats(
    db: D1Database,
    cacheStorage?: Cache,
    shopId?: string
  ): Promise<DashboardStatsSnapshot> {
    const normalizedShop = shopId && String(shopId).trim() ? String(shopId).trim() : undefined;
    const cacheKey = this.buildCacheKey(normalizedShop ?? 'all');
    const now = Date.now();

    // 1A. Try Edge Cache first (Zero D1 reads)
    if (cacheStorage) {
      const cachedResponse = await cacheStorage.match(cacheKey);
      if (cachedResponse) {
        const cachedData = (await cachedResponse.json()) as DashboardStatsSnapshot;
        return {
          ...cachedData,
          isEdgeCached: true,
        };
      }
    }

    // 1B. Try Isolate In-Memory TTL Cache (protects *.workers.dev and local isolates when caches.default is unavailable)
    const memHit = this.memoryCache.get(cacheKey);
    if (memHit && memHit.expiresAt > now) {
      return {
        ...memHit.snapshot,
        isEdgeCached: true,
      };
    }

    // 1C. Single-Flight Stampede Protection: coalesce concurrent cold requests for the same shop key
    const existingFlight = this.inFlight.get(cacheKey);
    if (existingFlight) {
      const flightSnap = await existingFlight;
      return {
        ...flightSnap,
        isEdgeCached: true,
      };
    }

    const computePromise = (async (): Promise<DashboardStatsSnapshot> => {
      // 2. Cache Miss: Execute fast covering-index aggregate queries on D1 using Asia/Ho_Chi_Minh midnight bounds
      const todayRange = resolveVietnamRange({ preset: 'today' }, now);

      let whereClause = 'WHERE created_at >= ? AND created_at < ?';
      const bindArgs: any[] = [todayRange.fromEpochMs, todayRange.toEpochMsExclusive];
      if (normalizedShop) {
        whereClause = 'WHERE shop_id = ? AND created_at >= ? AND created_at < ?';
        bindArgs.length = 0;
        bindArgs.push(normalizedShop, todayRange.fromEpochMs, todayRange.toEpochMsExclusive);
      }

      // Orders count & GMV (uses idx_orders_shop_created_amount or idx_orders_created_amount)
      const orderStatsQuery = `SELECT COUNT(*) as total_orders, COALESCE(SUM(total_amount), 0) as total_gmv FROM orders ${whereClause};`;
      const orderStats = await db.prepare(orderStatsQuery).bind(...bindArgs).first<{ total_orders: number; total_gmv: number }>();

      // Pending fulfillment (uses idx_orders_warehouse_status when shop-scoped, or idx_orders_wh_status_updated globally)
      let pendingStats: { pending_count: number } | null = null;
      if (normalizedShop) {
        const scopedPendingQuery = `SELECT COUNT(*) as pending_count FROM orders WHERE shop_id = ? AND warehouse_status IN ('CHO_XAC_NHAN', 'CHO_IN_DON', 'CHO_DONG_GOI');`;
        pendingStats = await db.prepare(scopedPendingQuery).bind(normalizedShop).first<{ pending_count: number }>();
      } else {
        const globalPendingQuery = `SELECT COUNT(*) as pending_count FROM orders WHERE warehouse_status IN ('CHO_XAC_NHAN', 'CHO_IN_DON', 'CHO_DONG_GOI');`;
        pendingStats = await db.prepare(globalPendingQuery).first<{ pending_count: number }>();
      }

      // Low stock alerts (uses idx_inventory_alert)
      const stockQuery = `SELECT COUNT(*) as low_stock_count FROM inventory WHERE stock_quantity <= min_stock_alert;`;
      const stockStats = await db.prepare(stockQuery).first<{ low_stock_count: number }>();

      const snapshot: DashboardStatsSnapshot = {
        todayOrders: orderStats?.total_orders ?? 0,
        todayGmv: orderStats?.total_gmv ?? 0,
        pendingFulfillment: pendingStats?.pending_count ?? 0,
        lowStockCount: stockStats?.low_stock_count ?? 0,
        generatedAtEpochMs: Date.now(),
        isEdgeCached: false,
      };

      // 3A. Store into Isolate In-Memory Cache
      if (this.defaultCacheTtlSeconds > 0) {
        this.memoryCache.set(cacheKey, {
          snapshot,
          expiresAt: Date.now() + this.defaultCacheTtlSeconds * 1000,
        });
      }

      // 3B. Store into Edge Cache for next 60 seconds
      if (cacheStorage && this.defaultCacheTtlSeconds > 0) {
        const responseToCache = new Response(JSON.stringify(snapshot), {
          headers: {
            'Content-Type': 'application/json',
            'Cache-Control': `public, max-age=${this.defaultCacheTtlSeconds}`,
          },
        });
        await cacheStorage.put(cacheKey, responseToCache);
      }

      return snapshot;
    })();

    this.inFlight.set(cacheKey, computePromise);
    try {
      return await computePromise;
    } finally {
      this.inFlight.delete(cacheKey);
    }
  }

  /**
   * Builds cache key for report results.
   */
  private buildReportCacheKey(kind: string, range: ResolvedRange, scope: ReportScope, extra?: string): string {
    const scopePart = scope.scopeShopIds ? scope.scopeShopIds.slice().sort().join(',') : 'all';
    const shopPart = (scope.shopId || 'all').trim();
    const channelPart = (scope.channel || 'all').trim();
    return `${kind}:${range.preset}:${range.from}:${range.to}:${scopePart}:${shopPart}:${channelPart}:${extra || ''}`;
  }

  /**
   * Cached execution helper with 45s TTL and single-flight deduplication.
   */
  private async cachedReport<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const cached = this.reportCache.get(key);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value as T;
    }
    const inFlight = this.reportInFlight.get(key);
    if (inFlight) {
      return inFlight as Promise<T>;
    }
    const promise = fn().then((val) => {
      this.reportCache.set(key, { value: val, expiresAt: Date.now() + REPORT_CACHE_TTL_MS });
      return val;
    }).finally(() => {
      this.reportInFlight.delete(key);
    });
    this.reportInFlight.set(key, promise);
    return promise;
  }

  /**
   * Retrieves Sales Overview KPI & time-series with UTC+7 date boundaries.
   * D1 verified vs estimated settlements, zero hardcoded fee percentages.
   */
  async getSalesOverview(db: any, params: SalesOverviewParams = { scopeShopIds: null }): Promise<any> {
    const range = resolveVietnamRange(params, params.now);
    const scopeSql = buildScopeSql('o', params);
    if (scopeSql.empty) {
      return {
        range,
        totalOrders: 0,
        totalGmv: 0,
        netRevenue: 0,
        netPayout: null,
        netProfit: null,
        cancelledOrders: 0,
        missingPriceOrderCount: 0,
        unverifiedCreatedAtCount: 0,
        settlementStatus: 'PENDING',
        gmvSourceStatus: 'PENDING',
        timeSeries: [],
        byChannel: [],
      };
    }

    const cacheKey = this.buildReportCacheKey('sales_overview', range, params, params.tab || 'ALL');

    return this.cachedReport(cacheKey, async () => {
      const whereClauses = [
        `o.created_at >= ?`,
        `o.created_at < ?`,
        ...scopeSql.clauses,
      ];
      const binds: any[] = [range.fromEpochMs, range.toEpochMsExclusive, ...scopeSql.binds];

      if (params.tab === 'PENDING_SETTLEMENT') {
        whereClauses.push(`(f.settlement_status = 'PENDING' OR f.settlement_status IS NULL)`);
        whereClauses.push(`o.status NOT IN ('CANCELLED', 'CANCELED', 'IN_CANCEL', 'RETURNED', 'REFUNDED')`);
      } else if (params.tab === 'SETTLED') {
        whereClauses.push(`f.settlement_status = 'VERIFIED_SETTLED'`);
      } else if (params.tab === 'CANCELLED') {
        whereClauses.push(`o.status IN ('CANCELLED', 'CANCELED', 'IN_CANCEL')`);
      }

      const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

      const query = `
        SELECT
          COUNT(o.id) as total_orders,
          SUM(COALESCE(f.gmv_amount, o.total_amount, 0)) as total_gmv,
          SUM(CASE WHEN o.status IN ('CANCELLED', 'CANCELED', 'IN_CANCEL', 'RETURNED', 'REFUNDED') THEN 1 ELSE 0 END) as cancelled_orders,
          SUM(CASE WHEN (f.gmv_amount IS NULL OR f.gmv_amount = 0) AND (o.total_amount IS NULL OR o.total_amount = 0) THEN 1 ELSE 0 END) as missing_price_count,
          SUM(f.net_payout) as sum_net_payout,
          SUM(CASE WHEN f.net_payout IS NOT NULL AND f.cogs_snapshot IS NOT NULL THEN (f.net_payout - f.cogs_snapshot - COALESCE(f.operating_costs, 0)) ELSE NULL END) as sum_net_profit,
          COUNT(f.order_sn) as financial_rows_count,
          SUM(CASE WHEN f.settlement_status = 'VERIFIED_SETTLED' THEN 1 ELSE 0 END) as verified_settled_count,
          SUM(CASE WHEN f.settlement_status = 'MANUALLY_ENTERED_UNVERIFIED' THEN 1 ELSE 0 END) as manually_entered_count,
          SUM(CASE WHEN f.settlement_status = 'ESTIMATED' THEN 1 ELSE 0 END) as estimated_count
        FROM orders o
        LEFT JOIN order_financials f ON (o.shop_id = f.shop_id AND o.order_sn = f.order_sn)
        ${whereSql};
      `;

      let agg: any;
      let missingOrderFinancials = false;
      try {
        agg = await db.prepare(query).bind(...binds).first();
      } catch (err) {
        if (!isMissingOrderFinancialsTable(err)) throw err;
        missingOrderFinancials = true;
        const baseClauses = [`o.created_at >= ?`, `o.created_at < ?`, ...scopeSql.clauses];
        if (params.tab === 'SETTLED') {
          baseClauses.push('1 = 0');
        } else if (params.tab === 'PENDING_SETTLEMENT') {
          baseClauses.push(`o.status NOT IN ('CANCELLED', 'CANCELED', 'IN_CANCEL', 'RETURNED', 'REFUNDED')`);
        } else if (params.tab === 'CANCELLED') {
          baseClauses.push(`o.status IN ('CANCELLED', 'CANCELED', 'IN_CANCEL')`);
        }
        const fallbackQuery = `
          SELECT
            COUNT(o.id) as total_orders,
            SUM(COALESCE(o.total_amount, 0)) as total_gmv,
            SUM(CASE WHEN o.status IN ('CANCELLED', 'CANCELED', 'IN_CANCEL', 'RETURNED', 'REFUNDED') THEN 1 ELSE 0 END) as cancelled_orders,
            SUM(CASE WHEN o.total_amount IS NULL OR o.total_amount = 0 THEN 1 ELSE 0 END) as missing_price_count
          FROM orders o
          WHERE ${baseClauses.join(' AND ')};
        `;
        agg = await db.prepare(fallbackQuery).bind(...binds).first();
      }

      const totalOrders = Number(agg?.total_orders || 0);
      const totalGmv = Number(agg?.total_gmv || 0);
      const cancelledOrders = Number(agg?.cancelled_orders || 0);
      const missingPriceOrderCount = Number(agg?.missing_price_count || 0);
      const netPayout = !missingOrderFinancials && agg?.sum_net_payout !== null && agg?.sum_net_payout !== undefined ? Number(agg.sum_net_payout) : null;
      const netProfit = !missingOrderFinancials && agg?.sum_net_profit !== null && agg?.sum_net_profit !== undefined ? Number(agg.sum_net_profit) : null;
      const verifiedCount = missingOrderFinancials ? 0 : Number(agg?.verified_settled_count || 0);
      const manuallyEnteredCount = missingOrderFinancials ? 0 : Number(agg?.manually_entered_count || 0);
      const estimatedCount = missingOrderFinancials ? 0 : Number(agg?.estimated_count || 0);

      const unverifiedWhere = ['o.created_at <= 0', ...scopeSql.clauses].join(' AND ');
      const unverifiedRow = await db
        .prepare(`SELECT COUNT(o.id) as cnt FROM orders o WHERE ${unverifiedWhere};`)
        .bind(...scopeSql.binds)
        .first<{ cnt: number }>();
      const unverifiedCreatedAtCount = Number(unverifiedRow?.cnt || 0);

      let settlementStatus: SettlementStatus = 'PENDING';
      if (missingOrderFinancials) {
        settlementStatus = 'MISSING_SOURCE';
      } else if (totalOrders === 0) {
        settlementStatus = 'VERIFIED_SETTLED';
      } else if (missingPriceOrderCount > 0) {
        settlementStatus = 'MISSING_SOURCE';
      } else if (verifiedCount === totalOrders) {
        settlementStatus = 'VERIFIED_SETTLED';
      } else if (manuallyEnteredCount > 0) {
        settlementStatus = 'MANUALLY_ENTERED_UNVERIFIED';
      } else if (estimatedCount > 0) {
        settlementStatus = 'ESTIMATED';
      }

      const gmvSourceStatus: GmvSourceStatus = missingOrderFinancials
        ? 'MISSING_SOURCE'
        : totalOrders === 0
          ? 'PENDING'
          : missingPriceOrderCount > 0
            ? 'ESTIMATED'
            : verifiedCount === totalOrders
              ? 'VERIFIED_SETTLED'
              : 'ORDER_GMV_UNRECONCILED';

      // Time series query by Vietnam date
      const tsQuery = missingOrderFinancials
        ? `
        SELECT
          ((o.created_at + ${VIETNAM_UTC_OFFSET_MS}) / ${DAY_MS}) as day_bucket,
          COUNT(o.id) as orders,
          SUM(COALESCE(o.total_amount, 0)) as gmv,
          NULL as profit
        FROM orders o
        WHERE o.created_at >= ? AND o.created_at < ?${scopeSql.clauses.length ? ' AND ' + scopeSql.clauses.join(' AND ') : ''}
        GROUP BY day_bucket
        ORDER BY day_bucket ASC;
      `
        : `
        SELECT
          ((o.created_at + ${VIETNAM_UTC_OFFSET_MS}) / ${DAY_MS}) as day_bucket,
          COUNT(o.id) as orders,
          SUM(COALESCE(f.gmv_amount, o.total_amount, 0)) as gmv,
          SUM(CASE WHEN f.net_payout IS NOT NULL AND f.cogs_snapshot IS NOT NULL THEN (f.net_payout - f.cogs_snapshot - COALESCE(f.operating_costs, 0)) ELSE NULL END) as profit
        FROM orders o
        LEFT JOIN order_financials f ON (o.shop_id = f.shop_id AND o.order_sn = f.order_sn)
        ${whereSql}
        GROUP BY day_bucket
        ORDER BY day_bucket ASC;
      `;
      const tsRows = (await db.prepare(tsQuery).bind(...binds).all())?.results || [];

      const timeSeries = tsRows.map((r: any) => {
        const bucketStartMs = Number(r.day_bucket) * DAY_MS - VIETNAM_UTC_OFFSET_MS;
        return {
          date: formatVnDate(bucketStartMs),
          orders: Number(r.orders || 0),
          gmv: Number(r.gmv || 0),
          profit: r.profit !== null && r.profit !== undefined ? Number(r.profit) : null,
        };
      });

      // Channel breakdown query
      const chQuery = missingOrderFinancials
        ? `
        SELECT
          o.channel,
          COUNT(o.id) as orders,
          SUM(COALESCE(o.total_amount, 0)) as gmv
        FROM orders o
        WHERE o.created_at >= ? AND o.created_at < ?${scopeSql.clauses.length ? ' AND ' + scopeSql.clauses.join(' AND ') : ''}
        GROUP BY o.channel
        ORDER BY gmv DESC;
      `
        : `
        SELECT
          o.channel,
          COUNT(o.id) as orders,
          SUM(COALESCE(f.gmv_amount, o.total_amount, 0)) as gmv
        FROM orders o
        LEFT JOIN order_financials f ON (o.shop_id = f.shop_id AND o.order_sn = f.order_sn)
        ${whereSql}
        GROUP BY o.channel
        ORDER BY gmv DESC;
      `;
      const chRows = (await db.prepare(chQuery).bind(...binds).all())?.results || [];
      const byChannel = chRows.map((r: any) => ({
        channel: String(r.channel || 'unknown'),
        orders: Number(r.orders || 0),
        gmv: Number(r.gmv || 0),
      }));

      const overviewResult = {
        range,
        totalOrders,
        totalGmv,
        netRevenue: totalGmv,
        netPayout,
        netProfit,
        cancelledOrders,
        missingPriceOrderCount,
        unverifiedCreatedAtCount,
        settlementStatus,
        gmvSourceStatus,
        settledOrdersCount: verifiedCount,
        verifiedSettledCount: verifiedCount,
        manuallyEnteredCount,
        estimatedCount,
        ...(missingOrderFinancials ? { migrationWarning: 'MIGRATION_0009_PENDING_ORDER_FINANCIALS' } : {}),
        timeSeries,
        byChannel,
        summary: {
          totalOrders,
          totalGmv,
          netRevenue: totalGmv,
          netPayout,
          netProfit,
          cancelledOrders,
          missingPriceOrderCount,
          unverifiedCreatedAtCount,
          settlementStatus,
          gmvSourceStatus,
          settledOrdersCount: verifiedCount,
          verifiedSettledCount: verifiedCount,
          manuallyEnteredCount,
          estimatedCount,
        },
        channels: byChannel,
        timeline: timeSeries,
      };
      return overviewResult;
    });
  }

  /**
   * Retrieves Cashflow Breakdown (GMV, platform fees, taxes, COGS, net payout).
   */
  async getCashflowBreakdown(db: any, params: ReportParams = { scopeShopIds: null }): Promise<any> {
    const range = resolveVietnamRange(params, params.now);
    const scopeSql = buildScopeSql('o', params);
    if (scopeSql.empty) {
      return {
        range,
        gmvAmount: 0,
        productDiscount: 0,
        shopVoucher: 0,
        fixedFee: null,
        serviceFee: null,
        paymentFee: null,
        affiliateFee: null,
        otherFees: null,
        totalFees: null,
        taxWithheld: null,
        netPayout: null,
        cogsSnapshot: null,
        operatingCosts: 0,
        netProfit: null,
        settlementStatus: 'PENDING',
        settledOrdersCount: 0,
        pendingSettlementCount: 0,
        missingPriceOrderCount: 0,
        unverifiedCreatedAtCount: 0,
      };
    }

    const cacheKey = this.buildReportCacheKey('cashflow_breakdown', range, params);

    return this.cachedReport(cacheKey, async () => {
      const whereClauses = [
        `o.created_at >= ?`,
        `o.created_at < ?`,
        ...scopeSql.clauses,
      ];
      const binds: any[] = [range.fromEpochMs, range.toEpochMsExclusive, ...scopeSql.binds];
      const whereSql = `WHERE ${whereClauses.join(' AND ')}`;

      const query = `
        SELECT
          COUNT(o.id) as total_orders,
          SUM(COALESCE(f.gmv_amount, o.total_amount, 0)) as gmv_amount,
          SUM(f.product_discount) as product_discount,
          SUM(f.shop_voucher) as shop_voucher,
          SUM(f.fixed_fee) as fixed_fee,
          SUM(f.service_fee) as service_fee,
          SUM(f.payment_fee) as payment_fee,
          SUM(f.affiliate_fee) as affiliate_fee,
          SUM(f.other_fees) as other_fees,
          SUM(f.tax_withheld) as tax_withheld,
          SUM(f.net_payout) as net_payout,
          SUM(f.cogs_snapshot) as cogs_snapshot,
          SUM(f.operating_costs) as operating_costs,
          COUNT(f.order_sn) as financial_rows_count,
          SUM(CASE WHEN f.settlement_status = 'VERIFIED_SETTLED' THEN 1 ELSE 0 END) as verified_count,
          SUM(CASE WHEN f.settlement_status = 'MANUALLY_ENTERED_UNVERIFIED' THEN 1 ELSE 0 END) as manually_entered_count,
          SUM(CASE WHEN f.settlement_status = 'ESTIMATED' THEN 1 ELSE 0 END) as estimated_count,
          SUM(CASE WHEN (f.gmv_amount IS NULL OR f.gmv_amount = 0) AND (o.total_amount IS NULL OR o.total_amount = 0) THEN 1 ELSE 0 END) as missing_price_count
        FROM orders o
        LEFT JOIN order_financials f ON (o.shop_id = f.shop_id AND o.order_sn = f.order_sn)
        ${whereSql};
      `;

      let agg: any;
      let missingOrderFinancials = false;
      try {
        agg = await db.prepare(query).bind(...binds).first();
      } catch (err) {
        if (!isMissingOrderFinancialsTable(err)) throw err;
        missingOrderFinancials = true;
        const fallbackQuery = `
          SELECT
            COUNT(o.id) as total_orders,
            SUM(COALESCE(o.total_amount, 0)) as gmv_amount,
            SUM(CASE WHEN o.total_amount IS NULL OR o.total_amount = 0 THEN 1 ELSE 0 END) as missing_price_count
          FROM orders o
          ${whereSql};
        `;
        agg = await db.prepare(fallbackQuery).bind(...binds).first();
      }

      const totalOrders = Number(agg?.total_orders || 0);
      const gmvAmount = Number(agg?.gmv_amount || 0);
      const productDiscount = missingOrderFinancials ? 0 : Number(agg?.product_discount || 0);
      const shopVoucher = missingOrderFinancials ? 0 : Number(agg?.shop_voucher || 0);
      const fixedFee = missingOrderFinancials ? null : numberOrNull(agg?.fixed_fee);
      const serviceFee = missingOrderFinancials ? null : numberOrNull(agg?.service_fee);
      const paymentFee = missingOrderFinancials ? null : numberOrNull(agg?.payment_fee);
      const affiliateFee = missingOrderFinancials ? null : numberOrNull(agg?.affiliate_fee);
      const otherFees = missingOrderFinancials ? null : numberOrNull(agg?.other_fees);
      const taxWithheld = missingOrderFinancials ? null : numberOrNull(agg?.tax_withheld);
      const netPayout = missingOrderFinancials ? null : numberOrNull(agg?.net_payout);
      const cogsSnapshot = missingOrderFinancials ? null : numberOrNull(agg?.cogs_snapshot);
      const operatingCosts = missingOrderFinancials ? 0 : Number(agg?.operating_costs || 0);
      const verifiedCount = missingOrderFinancials ? 0 : Number(agg?.verified_count || 0);
      const manuallyEnteredCount = missingOrderFinancials ? 0 : Number(agg?.manually_entered_count || 0);
      const estimatedCount = missingOrderFinancials ? 0 : Number(agg?.estimated_count || 0);
      const missingPriceOrderCount = Number(agg?.missing_price_count || 0);

      const hasFeeData = !missingOrderFinancials && (fixedFee !== null || serviceFee !== null || paymentFee !== null || affiliateFee !== null || otherFees !== null);
      const totalFees = missingOrderFinancials
        ? 0
        : hasFeeData
          ? Number(fixedFee || 0) + Number(serviceFee || 0) + Number(paymentFee || 0) + Number(affiliateFee || 0) + Number(otherFees || 0)
          : null;

      const netProfit = !missingOrderFinancials && netPayout !== null && cogsSnapshot !== null
        ? netPayout - cogsSnapshot - operatingCosts
        : null;

      const unverifiedWhere = ['o.created_at <= 0', ...scopeSql.clauses].join(' AND ');
      const unverifiedRow = await db
        .prepare(`SELECT COUNT(o.id) as cnt FROM orders o WHERE ${unverifiedWhere};`)
        .bind(...scopeSql.binds)
        .first<{ cnt: number }>();
      const unverifiedCreatedAtCount = Number(unverifiedRow?.cnt || 0);

      let settlementStatus: SettlementStatus = 'PENDING';
      if (missingOrderFinancials) {
        settlementStatus = 'MISSING_SOURCE';
      } else if (totalOrders === 0) {
        settlementStatus = 'VERIFIED_SETTLED';
      } else if (missingPriceOrderCount > 0) {
        settlementStatus = 'MISSING_SOURCE';
      } else if (verifiedCount === totalOrders) {
        settlementStatus = 'VERIFIED_SETTLED';
      } else if (manuallyEnteredCount > 0) {
        settlementStatus = 'MANUALLY_ENTERED_UNVERIFIED';
      } else if (estimatedCount > 0) {
        settlementStatus = 'ESTIMATED';
      }

      const gmvSourceStatus: GmvSourceStatus = missingOrderFinancials
        ? 'MISSING_SOURCE'
        : totalOrders === 0
          ? 'PENDING'
          : missingPriceOrderCount > 0
            ? 'ESTIMATED'
            : verifiedCount === totalOrders
              ? 'VERIFIED_SETTLED'
              : 'ORDER_GMV_UNRECONCILED';

      return {
        range,
        gmvAmount,
        productDiscount,
        shopVoucher,
        fixedFee,
        serviceFee,
        paymentFee,
        affiliateFee,
        otherFees,
        totalFees,
        taxWithheld,
        netPayout,
        cogsSnapshot,
        operatingCosts,
        netProfit,
        settlementStatus,
        gmvSourceStatus,
        settledOrdersCount: verifiedCount,
        verifiedCount,
        manuallyEnteredCount,
        estimatedCount,
        pendingSettlementCount: Math.max(0, totalOrders - verifiedCount),
        missingPriceOrderCount,
        unverifiedCreatedAtCount,
        ...(missingOrderFinancials ? { migrationWarning: 'MIGRATION_0009_PENDING_ORDER_FINANCIALS' } : {}),
      };
    });
  }

  /**
   * Retrieves Top Selling / Moving Products grouped by SKU.
   */
  async getTopProducts(
    db: any,
    params: ReportParams & { tab?: TopProductTab; limit?: number } = { scopeShopIds: null }
  ): Promise<any[]> {
    const range = resolveVietnamRange(params, params.now);
    const scopeSql = buildScopeSql('o', params);
    if (scopeSql.empty) return [];

    const tab: TopProductTab = params.tab || 'DELIVERED';
    const limit = Math.min(Math.max(1, params.limit || 10), MAX_TOP_LIMIT);
    const cacheKey = this.buildReportCacheKey('top_products', range, params, `${tab}:${limit}`);

    return this.cachedReport(cacheKey, async () => {
      const allowedStatuses = TOP_PRODUCT_STATUSES[tab] || TOP_PRODUCT_STATUSES.DELIVERED;
      const statusPlaceholders = placeholders(allowedStatuses.length);

      const whereClauses = [
        `o.created_at >= ?`,
        `o.created_at < ?`,
        `o.status IN (${statusPlaceholders})`,
        ...scopeSql.clauses,
      ];
      const filterBinds: any[] = [range.fromEpochMs, range.toEpochMsExclusive, ...allowedStatuses, ...scopeSql.binds];
      const whereSql = `WHERE ${whereClauses.join(' AND ')}`;

      // Disjoint indexed branches eliminate SQLite MULTI-INDEX OR while preserving legacy
      // items lacking a valid order_id and preventing cross-shop colliding order_sn leaks.
      const query = `
        SELECT
          sku,
          item_name,
          SUM(quantity) as total_qty,
          SUM(price * quantity) as total_gmv
        FROM (
          SELECT oi.sku AS sku, oi.item_name AS item_name, oi.quantity AS quantity, oi.price AS price
          FROM orders o
          INNER JOIN order_items oi ON oi.order_id = o.id
          ${whereSql}
          UNION ALL
          SELECT oi.sku AS sku, oi.item_name AS item_name, oi.quantity AS quantity, oi.price AS price
          FROM orders o
          INNER JOIN order_items oi ON oi.order_sn = o.order_sn
          ${whereSql}
            AND (
              oi.order_id IS NULL
              OR oi.order_id = ''
              OR (oi.order_id != o.id AND NOT EXISTS (SELECT 1 FROM orders o_owner WHERE o_owner.id = oi.order_id))
            )
        ) matched_items
        GROUP BY sku, item_name
        ORDER BY total_qty DESC
        LIMIT ?;
      `;
      const binds: any[] = [...filterBinds, ...filterBinds, limit];

      const rows = (await db.prepare(query).bind(...binds).all())?.results || [];
      return rows.map((r: any) => ({
        sku: String(r.sku || ''),
        itemName: String(r.item_name || ''),
        totalQty: Number(r.total_qty || 0),
        totalGmv: Number(r.total_gmv || 0),
      }));
    });
  }

  /**
   * Retrieves staff packing throughput from audit_logs.
   */
  async getStaffPackingStats(db: any, params: ReportParams = { scopeShopIds: null }): Promise<any[]> {
    const range = resolveVietnamRange(params, params.now);
    const scopeSql = buildScopeSql('o', params);
    if (scopeSql.empty) return [];

    const cacheKey = this.buildReportCacheKey('staff_packing', range, params);

    return this.cachedReport(cacheKey, async () => {
      const scopeFilterSql = scopeSql.clauses.length > 0 ? ` AND ${scopeSql.clauses.join(' AND ')}` : '';
      const binds: any[] = [
        range.fromEpochMs,
        range.toEpochMsExclusive,
        ...scopeSql.binds,
        ...scopeSql.binds,
      ];

      const query = `
        SELECT
          al.operator_id,
          COUNT(DISTINCT al.target_id) as packed_count,
          MIN(al.created_at) as first_packed_at,
          MAX(al.created_at) as last_packed_at
        FROM audit_logs al
        WHERE al.action IN ('PACKING_VIDEO_UPLOADED', 'PACK_CONFIRM')
          AND al.created_at >= ?
          AND al.created_at < ?
          AND (
            EXISTS (SELECT 1 FROM orders o WHERE o.order_sn = al.target_id${scopeFilterSql})
            OR EXISTS (SELECT 1 FROM orders o WHERE o.id = al.target_id${scopeFilterSql})
          )
        GROUP BY al.operator_id
        ORDER BY packed_count DESC;
      `;
      const rows = (await db.prepare(query).bind(...binds).all())?.results || [];
      return rows.map((r: any) => ({
        staffId: String(r.operator_id || 'unknown'),
        operatorId: String(r.operator_id || 'unknown'),
        packedCount: Number(r.packed_count || 0),
        firstPackedAt: r.first_packed_at ? Number(r.first_packed_at) : null,
        lastPackedAt: r.last_packed_at ? Number(r.last_packed_at) : null,
      }));
    });
  }

  /**
   * Upserts order financial settlement entry.
   * Enforces independent settlement provenance for VERIFIED_SETTLED; manual staff
   * entries without platform/bank proof must use MANUALLY_ENTERED_UNVERIFIED.
   */
  async upsertOrderFinancials(
    db: any,
    input: OrderFinancialsInput
  ): Promise<{
    success: boolean;
    orderSn: string;
    settlementStatus: SettlementStatus;
    sourceRef: string | null;
    settledAt: number | null;
  }> {
    const orderSn = input.orderSn?.trim() || '';
    const shopId = input.shopId?.trim() || '';
    if (!orderSn || !shopId) {
      throw new AnalyticsError('INVALID_INPUT', 400, 'orderSn and shopId are required.');
    }
    if (!SETTLEMENT_STATUSES.includes(input.settlementStatus)) {
      throw new AnalyticsError('INVALID_INPUT', 400, `Invalid settlementStatus: ${input.settlementStatus}`);
    }
    if (input.scopeShopIds && !input.scopeShopIds.includes('*') && !input.scopeShopIds.includes(shopId)) {
      throw new AnalyticsError('SHOP_ACCESS_DENIED', 403, `Access denied for shop ${shopId}`);
    }

    const order = await db
      .prepare('SELECT channel, total_amount FROM orders WHERE shop_id = ? AND order_sn = ? LIMIT 1')
      .bind(shopId, orderSn)
      .first();

    if (!order) {
      throw new AnalyticsError('ORDER_NOT_FOUND', 404, `Order ${orderSn} not found in shop ${shopId}`);
    }

    const now = Date.now();
    const gmv =
      input.gmvAmount !== undefined && input.gmvAmount !== null
        ? Number(input.gmvAmount)
        : Number(order.total_amount ?? 0);
    const discount = Number(input.productDiscount ?? 0);
    const voucher = Number(input.shopVoucher ?? 0);
    const tax = Number(input.taxWithheld ?? 0);
    const fixedFee = Number(input.fixedFee ?? 0);
    const serviceFee = Number(input.serviceFee ?? 0);
    const paymentFee = Number(input.paymentFee ?? 0);
    const affiliateFee = Number(input.affiliateFee ?? 0);
    const otherFees = Number(input.otherFees ?? 0);
    const operatingCosts = Number(input.operatingCosts ?? 0);
    const fees = fixedFee + serviceFee + paymentFee + affiliateFee + otherFees;

    if (
      !Number.isFinite(gmv) ||
      !Number.isFinite(discount) ||
      !Number.isFinite(voucher) ||
      !Number.isFinite(tax) ||
      !Number.isFinite(fixedFee) ||
      !Number.isFinite(serviceFee) ||
      !Number.isFinite(paymentFee) ||
      !Number.isFinite(affiliateFee) ||
      !Number.isFinite(otherFees) ||
      !Number.isFinite(operatingCosts)
    ) {
      throw new AnalyticsError('INVALID_INPUT', 400, 'Financial amounts must be finite numbers.');
    }
    if (
      gmv < 0 ||
      discount < 0 ||
      voucher < 0 ||
      tax < 0 ||
      fixedFee < 0 ||
      serviceFee < 0 ||
      paymentFee < 0 ||
      affiliateFee < 0 ||
      otherFees < 0 ||
      operatingCosts < 0
    ) {
      throw new AnalyticsError('INVALID_INPUT', 400, 'Financial amounts and fees must not be negative.');
    }

    const rawCogs = input.cogsSnapshot;
    const hasCogs =
      rawCogs !== undefined &&
      rawCogs !== null &&
      !(typeof rawCogs === 'string' && String(rawCogs).trim() === '') &&
      typeof rawCogs !== 'boolean';
    const cogsSnapshot = hasCogs ? Number(rawCogs) : null;
    if (cogsSnapshot !== null && (!Number.isFinite(cogsSnapshot) || cogsSnapshot < 0)) {
      throw new AnalyticsError('INVALID_INPUT', 400, 'cogsSnapshot must be a non-negative finite number.');
    }

    const sourceRef = typeof input.sourceRef === 'string' && input.sourceRef.trim() ? input.sourceRef.trim() : null;
    const rawSettledAt =
      input.settledAtEpochMs !== undefined &&
      input.settledAtEpochMs !== null &&
      !(typeof input.settledAtEpochMs === 'string' && String(input.settledAtEpochMs).trim() === '')
        ? input.settledAtEpochMs
        : (input as { settledAt?: unknown }).settledAt !== undefined &&
            (input as { settledAt?: unknown }).settledAt !== null &&
            !(
              typeof (input as { settledAt?: unknown }).settledAt === 'string' &&
              String((input as { settledAt?: unknown }).settledAt).trim() === ''
            )
          ? (input as { settledAt?: unknown }).settledAt
          : null;
    const settledAtEpochMs = rawSettledAt !== null && typeof rawSettledAt !== 'boolean' ? Number(rawSettledAt) : null;

    const rawNetPayout = input.netPayout;
    const hasExplicitNetPayout =
      rawNetPayout !== undefined &&
      rawNetPayout !== null &&
      !(typeof rawNetPayout === 'string' && String(rawNetPayout).trim() === '') &&
      typeof rawNetPayout !== 'boolean';

    let netPayout: number | null;
    if (input.settlementStatus === 'VERIFIED_SETTLED') {
      if (!isValidSettlementSourceRef(sourceRef)) {
        throw new AnalyticsError(
          'SETTLEMENT_PROVENANCE_REQUIRED',
          400,
          'VERIFIED_SETTLED requires an independent platform/bank sourceRef (e.g. shopee_payout:..., lazada_statement:..., tiktok_settlement:..., bank_tx:...). Use MANUALLY_ENTERED_UNVERIFIED for manual staff entries.'
        );
      }
      if (settledAtEpochMs === null || !Number.isFinite(settledAtEpochMs) || settledAtEpochMs <= 0) {
        throw new AnalyticsError(
          'SETTLEMENT_PROVENANCE_REQUIRED',
          400,
          'VERIFIED_SETTLED requires explicit positive settledAtEpochMs; server never auto-populates settled_at.'
        );
      }
      if (!hasExplicitNetPayout || !Number.isFinite(Number(rawNetPayout))) {
        throw new AnalyticsError(
          'SETTLEMENT_PROVENANCE_REQUIRED',
          400,
          'VERIFIED_SETTLED requires explicit numeric netPayout.'
        );
      }
      const numericPayout = Number(rawNetPayout);
      if (
        numericPayout < 0 ||
        numericPayout > gmv ||
        (discount + voucher + tax + fees > 0 &&
          Math.abs(numericPayout - (gmv - discount - voucher - tax - fees)) > 1)
      ) {
        throw new AnalyticsError(
          'SETTLEMENT_AMOUNT_MISMATCH',
          400,
          'netPayout does not reconcile with GMV minus discounts, vouchers, tax, and platform fees.'
        );
      }
      netPayout = numericPayout;
    } else if (hasExplicitNetPayout) {
      const numericPayout = Number(rawNetPayout);
      if (!Number.isFinite(numericPayout)) {
        throw new AnalyticsError('INVALID_INPUT', 400, 'netPayout must be a finite number.');
      }
      netPayout = numericPayout;
    } else if (rawNetPayout === undefined && input.gmvAmount !== undefined) {
      netPayout = gmv - discount - voucher - tax - fees;
    } else {
      netPayout = null;
    }

    const persistedSettledAt =
      input.settlementStatus === 'VERIFIED_SETTLED'
        ? settledAtEpochMs
        : settledAtEpochMs !== null && Number.isFinite(settledAtEpochMs) && settledAtEpochMs > 0
          ? settledAtEpochMs
          : null;

    const query = `
      INSERT INTO order_financials (
        order_sn, shop_id, channel, settlement_status,
        gmv_amount, product_discount, shop_voucher, tax_withheld,
        fixed_fee, service_fee, payment_fee, affiliate_fee, other_fees,
        net_payout, cogs_snapshot, operating_costs, source_ref,
        settled_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(shop_id, order_sn) DO UPDATE SET
        channel = excluded.channel,
        settlement_status = excluded.settlement_status,
        gmv_amount = excluded.gmv_amount,
        product_discount = excluded.product_discount,
        shop_voucher = excluded.shop_voucher,
        tax_withheld = excluded.tax_withheld,
        fixed_fee = excluded.fixed_fee,
        service_fee = excluded.service_fee,
        payment_fee = excluded.payment_fee,
        affiliate_fee = excluded.affiliate_fee,
        other_fees = excluded.other_fees,
        net_payout = excluded.net_payout,
        cogs_snapshot = excluded.cogs_snapshot,
        operating_costs = excluded.operating_costs,
        source_ref = excluded.source_ref,
        settled_at = excluded.settled_at,
        updated_at = excluded.updated_at;
    `;

    try {
      await db.prepare(query).bind(
        orderSn,
        shopId,
        order.channel,
        input.settlementStatus,
        gmv,
        discount,
        voucher,
        tax,
        fixedFee,
        serviceFee,
        paymentFee,
        affiliateFee,
        otherFees,
        netPayout,
        cogsSnapshot,
        operatingCosts,
        sourceRef,
        persistedSettledAt,
        now
      ).run();
    } catch (err) {
      if (isMissingOrderFinancialsTable(err)) {
        throw new AnalyticsError(
          'MIGRATION_0009_REQUIRED',
          503,
          'Migration 0009 (order_financials) is required before saving settlements.'
        );
      }
      throw err;
    }

    this.invalidateCache(shopId);

    return {
      success: true,
      orderSn,
      settlementStatus: input.settlementStatus,
      sourceRef,
      settledAt: persistedSettledAt,
    };
  }
}
