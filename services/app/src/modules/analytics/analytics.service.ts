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

function placeholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(', ');
}

function numberOrNull(value: unknown): number | null {
  return value === null || value === undefined ? null : Number(value);
}

export function normalizeSettlementTab(value: unknown): SettlementTab {
  if (value === undefined || value === null || value === '') return 'ALL';
  switch (typeof value === 'string' ? value.trim().toUpperCase() : '') {
    case 'ALL': return 'ALL';
    case 'PENDING':
    case 'PENDING_SETTLEMENT': return 'PENDING_SETTLEMENT';
    case 'SETTLED': return 'SETTLED';
    case 'CANCELLED':
    case 'CANCELED': return 'CANCELLED';
    default: throw new AnalyticsError('INVALID_SETTLEMENT_TAB', 400, 'Unknown settlement tab.');
  }
}

/** Same order-created cohort in overview, cashflow, timeline and channel breakdown. */
// Missing schema is explicit. Never read old financial snapshots.
const sourceProjectionVerifiedCache = new WeakMap<object, true>();
async function hasSourceProjection(db: any): Promise<boolean> {
  if (db && typeof db === 'object' && sourceProjectionVerifiedCache.has(db)) {
    return true;
  }
  const columns = (await db.prepare('PRAGMA table_info(order_financials)').all())?.results ?? [];
  const names = new Set(columns.map((r: any) => r.name));
  const verified = ['actual_income_vnd', 'finance_revision', 'finance_event_at', ...SOURCE_DETAIL_ENTRIES.map(([,column])=>'source_'+column+'_vnd')].every(name => names.has(name));
  if (verified && db && typeof db === 'object') {
    sourceProjectionVerifiedCache.set(db, true);
  }
  return verified;
}

// All amounts are signed contributions in VND from the seller's perspective.
// Unknown is null. Initial values are absolute; adjustment values are deltas.
const SOURCE_DETAIL_FIELDS = {
  "productDiscount": "product_discount",
  "shopVoucher": "shop_voucher",
  "platformVoucher": "platform_voucher",
  "fixedFee": "fixed_fee",
  "serviceFee": "service_fee",
  "paymentFee": "payment_fee",
  "affiliateFee": "affiliate_fee",
  "otherFees": "other_fees",
  "totalFees": "total_fees",
  "vat": "vat",
  "pit": "pit",
  "taxWithheld": "tax_withheld",
  "shipping": "shipping",
  "refund": "refund"
} as const;
type SourceDetailField = keyof typeof SOURCE_DETAIL_FIELDS;
type SourceSettlementDetails = Partial<Record<SourceDetailField, number | null>>;
type SourceFeeNode = { id: string; parentId: string | null; sourceCode: string; amountVnd: number | null };
const SOURCE_DETAIL_ENTRIES = Object.entries(SOURCE_DETAIL_FIELDS) as [SourceDetailField, string][];

function normalizeSourceDetails(details: SourceSettlementDetails | undefined, tree: readonly SourceFeeNode[] | undefined) {
  const invalid = () => new AnalyticsError('INVALID_FINANCE_DETAIL',400,'Invalid signed settlement breakdown.');
  if (details !== undefined && (!details || typeof details !== 'object' || Array.isArray(details))) throw invalid();
  for (const [key,value] of Object.entries(details ?? {})) {
    if (!Object.hasOwn(SOURCE_DETAIL_FIELDS,key) || (value !== null && !Number.isSafeInteger(value))) throw invalid();
  }
  const values = SOURCE_DETAIL_ENTRIES.map(([key]) => details?.[key] ?? null);
  if (tree === undefined) return { values, treeJson: null };
  if (!Array.isArray(tree) || tree.length > 128) throw invalid();
  const validCode = (v:unknown) => typeof v === 'string' && /^[A-Za-z0-9._:/-]{1,128}$/.test(v);
  const nodes = new Map<string,SourceFeeNode>();
  for (const node of tree) {
    if (!node || !validCode(node.id) || !validCode(node.sourceCode) || (node.parentId !== null && !validCode(node.parentId)) ||
        (node.amountVnd !== null && !Number.isSafeInteger(node.amountVnd)) || nodes.has(node.id)) throw invalid();
    nodes.set(node.id,{id:node.id,parentId:node.parentId,sourceCode:node.sourceCode,amountVnd:node.amountVnd});
  }
  for (const node of nodes.values()) {
    const visited = new Set([node.id]);
    let parent = node.parentId;
    while (parent !== null) {
      const entry = nodes.get(parent);
      if (!entry || visited.has(parent)) throw invalid();
      visited.add(parent); parent=entry.parentId;
    }
  }
  // Keep parent and child nodes for drill-down only; never sum the whole tree.
  const treeJson = JSON.stringify([...nodes.values()].sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0));
  if (treeJson.length>32768) throw invalid();
  return { values, treeJson };
}

const SOURCE_INCOME_ROW = '(f.finance_revision > 0 AND f.actual_income_vnd IS NOT NULL)';
function settlementPredicates(tab: SettlementTab, sourceProjection: boolean): string[] {
  if (tab === 'CANCELLED') return ["o.status IN ('CANCELLED', 'CANCELED', 'IN_CANCEL')"];
  if (tab === 'SETTLED') return [sourceProjection ? SOURCE_INCOME_ROW : '1 = 0'];
  if (tab === 'PENDING_SETTLEMENT') return [
    "o.status NOT IN ('CANCELLED', 'CANCELED', 'IN_CANCEL', 'RETURNED', 'REFUNDED')",
    ...(sourceProjection ? [`NOT COALESCE(${SOURCE_INCOME_ROW},0)`] : []),
  ];
  return [];
}

function observationJoin(kind: 'BUYER_PAYMENT' | 'SELLER_ESTIMATE' | 'OPERATING_COST', alias: 'b' | 'e' | 'x') {
  // Both lookups use idx_finance_observation_revision, no history scan.
  return `LEFT JOIN finance_order_observations ${alias} ON ${alias}.channel=o.channel AND ${alias}.shop_id=o.shop_id AND ${alias}.order_sn=o.order_sn
    AND ${alias}.observation_kind='${kind}' AND ${alias}.expected_revision=(
      SELECT MAX(h.expected_revision) FROM finance_order_observations h
      WHERE h.channel=o.channel AND h.shop_id=o.shop_id AND h.order_sn=o.order_sn AND h.observation_kind='${kind}'
    )`;
}

const COST_JOIN = 'LEFT JOIN finance_fulfillment_cost_snapshots fc ON fc.channel=o.channel AND fc.shop_id=o.shop_id AND fc.order_sn=o.order_sn';
const COST_VALID_ROW = "(fc.reservation_id IS NOT NULL AND o.status NOT IN ('CANCELLED','CANCELED','IN_CANCEL','RETURNED','REFUNDED','TO_RETURN','REVERSE_ORDER','FAILED_DELIVERY') AND NOT EXISTS(SELECT 1 FROM inventory_order_return_receipts rr WHERE rr.reservation_id=fc.reservation_id))";
function financeReportSql(sourceProjection: boolean) {
  const payout = sourceProjection ? `CASE WHEN ${SOURCE_INCOME_ROW} THEN f.actual_income_vnd END` : 'NULL';
  const buyer=sourceProjection?'b.amount_vnd':'NULL';
  const estimate=sourceProjection?`CASE WHEN NOT COALESCE(${SOURCE_INCOME_ROW},0) AND o.status NOT IN ('CANCELLED','CANCELED','IN_CANCEL','RETURNED','REFUNDED') THEN e.amount_vnd END`:'NULL';
  const cogs=sourceProjection?`CASE WHEN ${COST_VALID_ROW} THEN fc.total_cost_vnd END`:'NULL';
  const ops=sourceProjection?'x.amount_vnd':'NULL';
  // Arithmetic only on one complete order cohort. Never subtract fees again
  // from the platform's net payout; returned order cost recovery is unresolved.
  const profit=(income:string)=>`CASE WHEN (${income})-(${cogs})-(${ops}) BETWEEN -9007199254740991 AND 9007199254740991 THEN (${income})-(${cogs})-(${ops}) END`;
  const aggregates=(expr:string,name:string)=>`SUM(${expr}) AS ${name}_subtotal, COUNT(${expr}) AS ${name}_count`;
  return {
    join: sourceProjection ? `LEFT JOIN order_financials f ON o.shop_id=f.shop_id AND o.order_sn=f.order_sn AND o.channel=f.channel ${observationJoin('BUYER_PAYMENT','b')} ${observationJoin('SELLER_ESTIMATE','e')} ${observationJoin('OPERATING_COST','x')} ${COST_JOIN}` : '',
    aggregates: [aggregates(payout,'source_income'),aggregates(buyer,'buyer'),aggregates(estimate,'estimate'),aggregates(cogs,'cogs'),aggregates(ops,'ops'),aggregates(profit(payout),'actual_profit'),aggregates(profit(estimate),'estimated_profit')].join(', '),
    detailAggregates: SOURCE_DETAIL_ENTRIES.map(([,column]) => {
      const value = sourceProjection ? `CASE WHEN ${SOURCE_INCOME_ROW} THEN f.source_${column}_vnd END` : 'NULL';
      return `SUM(${value}) AS detail_${column}_subtotal, COUNT(${value}) AS detail_${column}_count`;
    }).join(', '),
  };
}

function sourceBreakdownCoverage(row:any,totalOrders:number) {
  const breakdown = Object.fromEntries(SOURCE_DETAIL_ENTRIES.map(([key,column]) => {
    const count=Number(row?.['detail_'+column+'_count'] ?? 0);
    const subtotal=numberOrNull(row?.['detail_'+column+'_subtotal']);
    return [key,{amount:totalOrders>0 && count===totalOrders?subtotal:null,subtotal,knownOrders:count,missingOrders:totalOrders-count}];
  })) as Record<SourceDetailField,{amount:number|null;subtotal:number|null;knownOrders:number;missingOrders:number}>;
  return breakdown;
}

function financialCoverage(row: any, totalOrders: number) {
  const amount=(name:string)=> {
    const subtotal=numberOrNull(row?.[name+'_subtotal']);
    const count=Number(row?.[name+'_count']??0);
    return {subtotal,count,complete:totalOrders>0 && count===totalOrders?subtotal:null};
  };
  const actual=amount('source_income'),buyer=amount('buyer'),estimate=amount('estimate'),cogs=amount('cogs'),ops=amount('ops'),actualProfit=amount('actual_profit'),estimatedProfit=amount('estimated_profit');
  return {
    netPayout:actual.complete,sourcePayout:actual.complete,netProfit:actualProfit.complete,
    actualIncomeSubtotal:actual.subtotal,actualProfitSubtotal:actualProfit.subtotal,
    buyerPaid:buyer.complete,buyerPaidSubtotal:buyer.subtotal,
    estimatedIncome:estimate.complete,estimatedIncomeSubtotal:estimate.subtotal,estimatedProfit:estimatedProfit.complete,estimatedProfitSubtotal:estimatedProfit.subtotal,
    cogsSnapshot:cogs.complete,cogsSubtotal:cogs.subtotal,operatingCosts:ops.complete,operatingCostsSubtotal:ops.subtotal,
    sourceIncomeSubtotal:actual.subtotal,
    incomeProvenance:actual.count>0?'SOURCE_EVENT':'MISSING_SOURCE',
    profitProvenance:actualProfit.count>0?(actualProfit.count===totalOrders?'SOURCE_COST_SNAPSHOT':'PARTIAL_SOURCE_COST_SNAPSHOT'):'MISSING_COST_PROVENANCE',
    coverage:{totalOrders,actualIncomeCount:actual.count,actualProfitCount:actualProfit.count,
      buyerPaidCount:buyer.count,missingBuyerPaidCount:totalOrders-buyer.count,
      estimatedIncomeCount:estimate.count,missingEstimatedIncomeCount:totalOrders-estimate.count,
      estimatedProfitCount:estimatedProfit.count,missingEstimatedProfitCount:totalOrders-estimatedProfit.count,
      cogsCount:cogs.count,missingCogsCount:totalOrders-cogs.count,operatingCostCount:ops.count,missingOperatingCostCount:totalOrders-ops.count,
      sourceIncomeCount:actual.count,missingSourceIncomeCount:totalOrders-actual.count,
      missingActualIncomeCount:totalOrders-actual.count,missingActualProfitCount:totalOrders-actualProfit.count},
  };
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
  readonly netRevenue: number | null;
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
    const tab = normalizeSettlementTab(params.tab);
    const range = resolveVietnamRange(params, params.now);
    const scopeSql = buildScopeSql('o', params);
    const cacheKey = this.buildReportCacheKey('sales_overview', range, params, tab);
    return this.cachedReport(cacheKey, async () => {
      const sourceProjection = !scopeSql.empty && await hasSourceProjection(db);
      const finance = financeReportSql(sourceProjection);
      const where = ['o.created_at >= ?', 'o.created_at < ?', ...scopeSql.clauses, ...settlementPredicates(tab, sourceProjection)];
      const binds = [range.fromEpochMs, range.toEpochMsExclusive, ...scopeSql.binds];
      const fromSql = `FROM orders o ${finance.join} WHERE ${where.join(' AND ')}`;
      const agg = scopeSql.empty ? null : await db.prepare(`SELECT COUNT(o.id) total_orders,
        SUM(o.total_amount) total_gmv,
        SUM(CASE WHEN o.status IN ('CANCELLED','CANCELED','IN_CANCEL','RETURNED','REFUNDED') THEN 1 ELSE 0 END) cancelled_orders,
        SUM(CASE WHEN o.total_amount IS NULL OR o.total_amount=0 THEN 1 ELSE 0 END) missing_price_count,
        ${finance.aggregates} ${fromSql}`).bind(...binds).first();
      const totalOrders = Number(agg?.total_orders ?? 0);
      const money = financialCoverage(agg, totalOrders);
      const verifiedCount = money.coverage.sourceIncomeCount;
      const unverified = scopeSql.empty ? null : await db.prepare(`SELECT COUNT(o.id) cnt FROM orders o WHERE ${['o.created_at <= 0', ...scopeSql.clauses].join(' AND ')}`).bind(...scopeSql.binds).first();
      const summary = {
        totalOrders, totalGmv: Number(agg?.total_gmv ?? 0), tab, netRevenue: null, ...money,
        cancelledOrders: Number(agg?.cancelled_orders ?? 0),
        missingPriceOrderCount: Number(agg?.missing_price_count ?? 0),
        unverifiedCreatedAtCount: Number(unverified?.cnt ?? 0),
        settlementStatus: !scopeSql.empty && !sourceProjection ? 'MISSING_SOURCE' : totalOrders > 0 && verifiedCount === totalOrders ? 'VERIFIED_SETTLED' : 'PENDING',
        gmvSourceStatus: totalOrders > 0 ? 'ORDER_GMV_UNRECONCILED' : 'PENDING',
        settledOrdersCount: verifiedCount, verifiedSettledCount: verifiedCount, manuallyEnteredCount: 0, estimatedCount: money.coverage.estimatedIncomeCount,
        ...(!scopeSql.empty && !sourceProjection ? { migrationWarning: 'MIGRATION_0017_REQUIRED' } : {}),
      };
      const tsRows = scopeSql.empty ? [] : (await db.prepare(`SELECT ((o.created_at + ${VIETNAM_UTC_OFFSET_MS}) / ${DAY_MS}) day_bucket, COUNT(o.id) orders,
        SUM(o.total_amount) gmv, ${finance.aggregates} ${fromSql} GROUP BY day_bucket ORDER BY day_bucket ASC`).bind(...binds).all())?.results ?? [];
      const timeSeries = tsRows.map((r:any) => ({ date: formatVnDate(Number(r.day_bucket)*DAY_MS-VIETNAM_UTC_OFFSET_MS), orders:Number(r.orders), gmv:Number(r.gmv ?? 0), profit:financialCoverage(r,Number(r.orders)).netProfit, ...financialCoverage(r, Number(r.orders)) }));
      const chRows = scopeSql.empty ? [] : (await db.prepare(`SELECT o.channel, COUNT(o.id) orders, SUM(o.total_amount) gmv,
        ${finance.aggregates} ${fromSql} GROUP BY o.channel ORDER BY gmv DESC`).bind(...binds).all())?.results ?? [];
      const byChannel = chRows.map((r:any) => ({ channel:String(r.channel ?? 'unknown'),orders:Number(r.orders),gmv:Number(r.gmv ?? 0),...financialCoverage(r, Number(r.orders)) }));
      return {range,...summary,timeSeries,byChannel,summary,channels:byChannel,timeline:timeSeries};
    });
  }

  /** Bounded, read-only detail from the new source event projection. */
  async getOrderFinanceDetail(db: any, input: {
    channel: string; shopId: string; orderSn: string;
    scopeShopIds: readonly string[] | null;
    beforeRevision?: number; limit?: number;
  }) {
    const id = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9._:/-]{1,128}$/.test(v);
    const limit = input.limit ?? 20;
    if (!['shopee','lazada','tiktok'].includes(input.channel) || !id(input.shopId) || !id(input.orderSn) ||
        !Number.isSafeInteger(limit) || limit < 1 || limit > 50 ||
        (input.beforeRevision !== undefined && (!Number.isSafeInteger(input.beforeRevision) || input.beforeRevision < 1))) {
      throw new AnalyticsError('INVALID_FINANCE_DETAIL_QUERY',400,'Invalid order finance identity or pagination.');
    }
    if (input.scopeShopIds !== null && (!Array.isArray(input.scopeShopIds) || !input.scopeShopIds.includes(input.shopId))) {
      throw new AnalyticsError('SHOP_ACCESS_DENIED',403,'Shop access denied.');
    }
    if (!await hasSourceProjection(db)) {
      throw new AnalyticsError('MIGRATION_0017_REQUIRED',503,'Finance source events require migration 0017.');
    }
    const columns = SOURCE_DETAIL_ENTRIES.map(([,c])=>'source_'+c+'_vnd');
    const row = await db.prepare(`SELECT o.channel,o.shop_id,o.order_sn,o.created_at,o.total_amount,o.status,
      f.actual_income_vnd,f.finance_revision,f.finance_event_at,${columns.map(c=>'f.'+c).join(',')},
      b.amount_vnd buyer_amount,b.source_ref buyer_ref,b.observed_at buyer_at,b.expected_revision buyer_revision,
      e.amount_vnd estimate_amount,e.source_ref estimate_ref,e.observed_at estimate_at,e.expected_revision estimate_revision,
      x.amount_vnd ops_amount,x.source_ref ops_ref,x.observed_at ops_at,x.expected_revision ops_revision,
      fc.total_cost_vnd original_cost,fc.source_ref cost_ref,fc.fulfilled_at cost_at,fc.components_json cost_components,
      CASE WHEN ${COST_VALID_ROW} THEN fc.total_cost_vnd END current_cogs
      FROM orders o LEFT JOIN order_financials f ON o.channel=f.channel AND o.shop_id=f.shop_id AND o.order_sn=f.order_sn
      ${observationJoin('BUYER_PAYMENT','b')} ${observationJoin('SELLER_ESTIMATE','e')} ${observationJoin('OPERATING_COST','x')} ${COST_JOIN}
      WHERE o.channel=? AND o.shop_id=? AND o.order_sn=?`).bind(input.channel,input.shopId,input.orderSn).first();
    if (!row) throw new AnalyticsError('ORDER_NOT_FOUND',404,'Order not found.');
    const revision = Number(row.finance_revision ?? 0);
    const sourceManaged = revision > 0 && row.actual_income_vnd !== null && row.actual_income_vnd !== undefined;
    const details = Object.fromEntries(SOURCE_DETAIL_ENTRIES.map(([key,c])=>[key,sourceManaged?numberOrNull(row['source_'+c+'_vnd']):null]));
    // expected_revision is the zero-based immutable event sequence. Limit to
    // the captured projection revision even if a new event arrives mid-read.
    const cutoff = Math.min(revision, (input.beforeRevision ?? (revision+1))-1);
    const rows = sourceManaged && cutoff > 0 ? (await db.prepare(`SELECT source_event_id,source_ref,event_kind,amount_vnd,occurred_at,expected_revision,${columns.join(',')},fee_tree_json
      FROM finance_source_events WHERE channel=? AND shop_id=? AND order_sn=? AND expected_revision<?
      ORDER BY expected_revision DESC LIMIT ?`).bind(input.channel,input.shopId,input.orderSn,cutoff,limit+1).all())?.results ?? [] : [];
    const events = rows.slice(0,limit).map((e:any)=>{
      let feeTree = null;
      if (e.fee_tree_json !== null && e.fee_tree_json !== undefined) {
        try { feeTree=JSON.parse(e.fee_tree_json); if (!Array.isArray(feeTree)) throw Error('invalid'); }
        catch { throw new AnalyticsError('FINANCE_EVIDENCE_INVALID',503,'Stored fee hierarchy is invalid.'); }
      }
      return {revision:Number(e.expected_revision)+1,sourceEventId:e.source_event_id,sourceRef:e.source_ref,
        eventKind:e.event_kind,amountVnd:numberOrNull(e.amount_vnd),occurredAt:Number(e.occurred_at),
        details:Object.fromEntries(SOURCE_DETAIL_ENTRIES.map(([key,c])=>[key,numberOrNull(e['source_'+c+'_vnd'])])),feeTree};
    });
    const cogs=numberOrNull(row.current_cogs),ops=numberOrNull(row.ops_amount);
    const actual=sourceManaged?numberOrNull(row.actual_income_vnd):null;
    const estimate=!sourceManaged&&!['CANCELLED','CANCELED','IN_CANCEL','RETURNED','REFUNDED'].includes(row.status)?numberOrNull(row.estimate_amount):null;
    const profit=(income:number|null)=>income!==null&&cogs!==null&&ops!==null&&Number.isSafeInteger(income-cogs-ops)?income-cogs-ops:null;
    return {channel:input.channel,shopId:input.shopId,orderSn:input.orderSn,orderCreatedAt:Number(row.created_at),
      orderStatus:row.status,orderGmv:numberOrNull(row.total_amount),gmvSourceStatus:'ORDER_GMV_UNRECONCILED',
      actualIncome:sourceManaged?numberOrNull(row.actual_income_vnd):null,
      incomeProvenance:sourceManaged?'SOURCE_EVENT':'MISSING_SOURCE',revision,
      lastSettlementEventAt:sourceManaged?Number(row.finance_event_at):null,
      details,feeSignConvention:'SIGNED_SELLER_VND',buyerPaid:numberOrNull(row.buyer_amount),
      estimatedIncome:!sourceManaged && !['CANCELLED','CANCELED','IN_CANCEL','RETURNED','REFUNDED'].includes(row.status)?numberOrNull(row.estimate_amount):null,
      buyerObservation:row.buyer_ref?{amountVnd:numberOrNull(row.buyer_amount),sourceRef:row.buyer_ref,observedAt:Number(row.buyer_at),revision:Number(row.buyer_revision)+1}:null,
      estimateObservation:row.estimate_ref?{amountVnd:numberOrNull(row.estimate_amount),sourceRef:row.estimate_ref,observedAt:Number(row.estimate_at),revision:Number(row.estimate_revision)+1}:null,
      cogsSnapshot:cogs,operatingCosts:ops,netProfit:profit(actual),estimatedProfit:profit(estimate),
      costProvenance:row.cost_ref?(cogs===null?'RETURN_COST_RECONCILIATION_REQUIRED':'FULFILLMENT_COST_EVIDENCE'):'MISSING_COST_PROVENANCE',
      fulfillmentCostSnapshot:row.cost_ref?{originalCostVnd:numberOrNull(row.original_cost),sourceRef:row.cost_ref,fulfilledAt:Number(row.cost_at),components:JSON.parse(row.cost_components)}:null,
      operatingCostObservation:row.ops_ref?{amountVnd:ops,sourceRef:row.ops_ref,observedAt:Number(row.ops_at),revision:Number(row.ops_revision)+1}:null,
      events,nextBeforeRevision:rows.length>limit?events[events.length-1].revision:null};
  }

  /** Source-event cashflow; unavailable fee/cost fields remain unknown. */
  async getCashflowBreakdown(db: any, params: SalesOverviewParams = { scopeShopIds: null }): Promise<any> {
    const tab = normalizeSettlementTab(params.tab);
    const range = resolveVietnamRange(params, params.now);
    const scopeSql = buildScopeSql('o', params);
    const cacheKey = this.buildReportCacheKey('cashflow_breakdown', range, params, tab);
    return this.cachedReport(cacheKey, async () => {
      const sourceProjection = !scopeSql.empty && await hasSourceProjection(db);
      const finance = financeReportSql(sourceProjection);
      const where = ['o.created_at >= ?', 'o.created_at < ?', ...scopeSql.clauses, ...settlementPredicates(tab, sourceProjection)];
      const agg = scopeSql.empty ? null : await db.prepare(`SELECT COUNT(o.id) total_orders, SUM(o.total_amount) gmv_amount,
        SUM(CASE WHEN o.total_amount IS NULL OR o.total_amount=0 THEN 1 ELSE 0 END) missing_price_count,
        ${finance.aggregates}, ${finance.detailAggregates} FROM orders o ${finance.join} WHERE ${where.join(' AND ')}`).bind(range.fromEpochMs,range.toEpochMsExclusive,...scopeSql.binds).first();
      const totalOrders = Number(agg?.total_orders ?? 0);
      const money = financialCoverage(agg,totalOrders);
      const sourceBreakdown = sourceBreakdownCoverage(agg,totalOrders);
      const verifiedCount = money.coverage.sourceIncomeCount;
      const unverified = scopeSql.empty ? null : await db.prepare(`SELECT COUNT(o.id) cnt FROM orders o WHERE ${['o.created_at <= 0', ...scopeSql.clauses].join(' AND ')}`).bind(...scopeSql.binds).first();
      return {
        range,tab,totalOrders,gmvAmount:Number(agg?.gmv_amount ?? 0),
        ...Object.fromEntries(SOURCE_DETAIL_ENTRIES.map(([key])=>[key,sourceBreakdown[key].amount])),
        sourceBreakdown, feeSignConvention:'SIGNED_SELLER_VND',
        feeProvenance: sourceBreakdown.totalFees.knownOrders>0 ? (sourceBreakdown.totalFees.missingOrders===0?'SOURCE_EVENT':'PARTIAL_SOURCE_EVENT') : 'MISSING_SOURCE_FEE_BREAKDOWN',
        ...money,
        settlementStatus: !scopeSql.empty && !sourceProjection ? 'MISSING_SOURCE' : totalOrders > 0 && verifiedCount === totalOrders ? 'VERIFIED_SETTLED' : 'PENDING',
        gmvSourceStatus: totalOrders > 0 ? 'ORDER_GMV_UNRECONCILED' : 'PENDING',
        settledOrdersCount:verifiedCount,verifiedCount,manuallyEnteredCount:0,estimatedCount:money.coverage.estimatedIncomeCount,
        pendingSettlementCount:Math.max(0,totalOrders-verifiedCount),missingPriceOrderCount:Number(agg?.missing_price_count ?? 0),
        unverifiedCreatedAtCount:Number(unverified?.cnt ?? 0),
        ...(!scopeSql.empty && !sourceProjection ? {migrationWarning:'MIGRATION_0017_REQUIRED'} : {}),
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
  /**
   * Internal persistence boundary for authenticated adapter events.
   * Callers must first verify platform identity, payment state and source evidence.
   * A digest is an idempotency check, not authentication. No public route exposes
   * this method. Signed integer VND settlement/delta only; fee trees follow later.
   */
  /** Internal adapter boundary: latest absolute buyer/estimate observations.
   * Adapter must establish source authorization, identity, amount semantics and
   * provider timestamp first. A digest is not proof of source authentication.
   */
  /** An ignored insert is a replay only when the exact immutable evidence
   * exists. An ambiguous timeout may have committed before the retry; refresh
   * report caches even on verified replay or uncertain outcome.
   */
  private async confirmFinanceWrite(result:any,shopId:string,readExact:()=>Promise<any>):Promise<{applied:boolean;replayed:boolean}> {
    this.invalidateCache(shopId);
    const changes = result?.meta?.changes;
    if(result?.success===true && changes===1) return {applied:true,replayed:false};
    if(result?.success===true && typeof changes==='number' && Number.isSafeInteger(changes) && changes>1) {
      try {
        if(await readExact()) return {applied:true,replayed:false};
      } catch {
        // A read failure cannot establish a committed trigger-augmented write.
      }
    }
    if(result?.success===true && changes===0) {
      try {
        if(await readExact()) return {applied:false,replayed:true};
      } catch {
        // A read failure cannot establish a committed replay.
      }
    }
    throw new AnalyticsError('FINANCE_WRITE_UNCONFIRMED',503,'Finance write could not be confirmed; retry the same evidence identity.');
  }

  async recordSourceFinanceObservation(db:any,input:{
    channel:'shopee'|'lazada'|'tiktok';shopId:string;orderSn:string;
    observationKind:'BUYER_PAYMENT'|'SELLER_ESTIMATE'|'OPERATING_COST';sourceEventId:string;
    sourceDigest:string;sourceRef:string;amountVnd:number|null;observedAt:number;
    expectedRevision:number;scopeShopIds:readonly string[];
  }):Promise<{applied:boolean;replayed:boolean}> {
    const id=(v:unknown,max:number)=>typeof v==='string' && v.length>0 && v.length<=max && /^[A-Za-z0-9._:/-]+$/.test(v);
    const kind=input.observationKind;
    const prefix=input.channel+(kind==='BUYER_PAYMENT'?'_order:':kind==='SELLER_ESTIMATE'?'_estimate:':'_operating_cost:');
    if (!['shopee','lazada','tiktok'].includes(input.channel) || !['BUYER_PAYMENT','SELLER_ESTIMATE','OPERATING_COST'].includes(kind) ||
        !id(input.shopId,128) || !id(input.orderSn,128) || !id(input.sourceEventId,200) ||
        !id(input.sourceRef,200) || !input.sourceRef.startsWith(prefix) || input.sourceRef.length<=prefix.length ||
        !/^[a-f0-9]{64}$/.test(input.sourceDigest) ||
        (input.amountVnd!==null && (!Number.isSafeInteger(input.amountVnd) || (kind!=='SELLER_ESTIMATE' && input.amountVnd<0))) ||
        !Number.isSafeInteger(input.observedAt) || input.observedAt<=0 ||
        !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision<0 || input.expectedRevision>=Number.MAX_SAFE_INTEGER) {
      throw new AnalyticsError('INVALID_FINANCE_OBSERVATION',400,'Invalid source finance observation.');
    }
    if (!Array.isArray(input.scopeShopIds) || !input.scopeShopIds.includes(input.shopId)) {
      throw new AnalyticsError('SHOP_ACCESS_DENIED',403,'Exact shop scope is required.');
    }
    let result;
    try {
      result=await db.prepare(`INSERT INTO finance_order_observations
        (channel,shop_id,order_sn,observation_kind,source_event_id,source_digest,source_ref,amount_vnd,observed_at,expected_revision)
        VALUES (?,?,?,?,?,?,?,?,?,?)`).bind(input.channel,input.shopId,input.orderSn,kind,input.sourceEventId,input.sourceDigest,
          input.sourceRef,input.amountVnd,input.observedAt,input.expectedRevision).run();
    } catch(err) {
      const msg=err instanceof Error?err.message:String(err);
      if (/no such table: (?:main\.)?finance_order_observations/i.test(msg)) throw new AnalyticsError('MIGRATION_0017_REQUIRED',503,'Finance observations require migration 0017.');
      const conflict=msg.match(/FINANCE_(?:OBSERVATION_CONFLICT|ORDER_IDENTITY_MISMATCH|STALE_REVISION|OBSERVATION_OUT_OF_ORDER)/);
      if(conflict) throw new AnalyticsError(conflict[0],409,'Finance observation conflicts with source history.');
      this.invalidateCache(input.shopId);
      throw err;
    }
    return this.confirmFinanceWrite(result,input.shopId,()=>db.prepare(`SELECT 1 FROM finance_order_observations WHERE channel=? AND shop_id=? AND order_sn=? AND observation_kind=? AND source_event_id=? AND source_digest=? AND source_ref=? AND amount_vnd IS ? AND observed_at=?`).bind(input.channel,input.shopId,input.orderSn,kind,input.sourceEventId,input.sourceDigest,input.sourceRef,input.amountVnd,input.observedAt).first());
  }

  /** Capture immutable cost evidence for an actual physical fulfillment.
   * Only trusted internal accounting/inventory integration may call this.
   * Cost evidence verification and authorization are upstream responsibilities.
   * The DB validates every component against the fulfilled reservation/ledger.
   */
  async recordFulfillmentCostSnapshot(db:any,input:{
    channel:'shopee'|'lazada'|'tiktok';shopId:string;orderSn:string;reservationId:string;
    fulfillmentEventId:string;sourceRef:string;sourceDigest:string;fulfilledAt:number;
    components:readonly {masterSku:string;quantity:number;unitCostVnd:number;costEffectiveAt:number;costRef:string}[];
    scopeShopIds:readonly string[];
  }):Promise<{applied:boolean;replayed:boolean}> {
    const invalid=()=>new AnalyticsError('INVALID_FINANCE_COST',400,'Invalid fulfillment cost evidence.');
    const id=(v:unknown,max:number)=>typeof v==='string'&&v.length>0&&v.length<=max&&/^[A-Za-z0-9._:/-]+$/.test(v);
    const ref=(v:unknown)=>id(v,200)&&String(v).startsWith('cost_evidence:')&&String(v).length>14;
    if (!['shopee','lazada','tiktok'].includes(input.channel)||!id(input.shopId,128)||!id(input.orderSn,128)||
        !id(input.reservationId,200)||!id(input.fulfillmentEventId,200)||!ref(input.sourceRef)||
        !/^[a-f0-9]{64}$/.test(input.sourceDigest)||!Number.isSafeInteger(input.fulfilledAt)||input.fulfilledAt<=0||
        !Array.isArray(input.components)||input.components.length<1||input.components.length>50) throw invalid();
    if (!Array.isArray(input.scopeShopIds)||!input.scopeShopIds.includes(input.shopId)) throw new AnalyticsError('SHOP_ACCESS_DENIED',403,'Exact shop scope is required.');
    const seen=new Set<string>();
    let total=0;
    const components=input.components.map(c=>{
      if (!c||typeof c.masterSku!=='string'||c.masterSku.length<1||c.masterSku.length>128||seen.has(c.masterSku)||
          !Number.isSafeInteger(c.quantity)||c.quantity<=0||!Number.isSafeInteger(c.unitCostVnd)||c.unitCostVnd<0||
          !Number.isSafeInteger(c.costEffectiveAt)||c.costEffectiveAt<=0||c.costEffectiveAt>input.fulfilledAt||!ref(c.costRef)) throw invalid();
      const amount=c.quantity*c.unitCostVnd;
      if(!Number.isSafeInteger(amount)||!Number.isSafeInteger(total+amount)) throw invalid();
      total+=amount;seen.add(c.masterSku);
      return {masterSku:c.masterSku,quantity:c.quantity,unitCostVnd:c.unitCostVnd,costEffectiveAt:c.costEffectiveAt,costRef:c.costRef};
    }).sort((a,b)=>a.masterSku<b.masterSku?-1:a.masterSku>b.masterSku?1:0);
    const json=JSON.stringify(components);
    if(json.length>32768)throw invalid();
    let result;
    try {
      result=await db.prepare(`INSERT INTO finance_fulfillment_cost_snapshots
        (channel,shop_id,order_sn,reservation_id,fulfillment_event_id,source_ref,source_digest,fulfilled_at,total_cost_vnd,components_json)
        VALUES (?,?,?,?,?,?,?,?,?,?)`).bind(input.channel,input.shopId,input.orderSn,input.reservationId,input.fulfillmentEventId,
          input.sourceRef,input.sourceDigest,input.fulfilledAt,total,json).run();
    } catch(err) {
      const msg=err instanceof Error?err.message:String(err);
      if(/no such table: (?:main\.)?finance_fulfillment_cost_snapshots/i.test(msg))throw new AnalyticsError('MIGRATION_0017_REQUIRED',503,'Finance cost evidence requires migration 0017.');
      const conflict=msg.match(/FINANCE_(?:COST_CONFLICT|FULFILLMENT_REQUIRED|COST_COMPONENT_MISMATCH|COST_TOTAL_MISMATCH)/);
      if(conflict)throw new AnalyticsError(conflict[0],409,'Cost evidence conflicts with physical fulfillment.');
      this.invalidateCache(input.shopId);
      throw err;
    }
    return this.confirmFinanceWrite(result,input.shopId,()=>db.prepare(`SELECT 1 FROM finance_fulfillment_cost_snapshots WHERE channel=? AND shop_id=? AND order_sn=? AND reservation_id=? AND fulfillment_event_id=? AND source_ref=? AND source_digest=? AND fulfilled_at=? AND total_cost_vnd=? AND components_json=?`).bind(input.channel,input.shopId,input.orderSn,input.reservationId,input.fulfillmentEventId,input.sourceRef,input.sourceDigest,input.fulfilledAt,total,json).first());
  }

  async recordSourceSettlementEvent(db: any, input: {
    channel: 'shopee' | 'lazada' | 'tiktok';
    shopId: string;
    orderSn: string;
    sourceEventId: string;
    sourceDigest: string;
    sourceRef: string;
    eventKind: 'INITIAL_SETTLEMENT' | 'ADJUSTMENT';
    amountVnd: number;
    occurredAt: number;
    expectedRevision: number;
    scopeShopIds: readonly string[];
    details?: SourceSettlementDetails;
    feeTree?: readonly SourceFeeNode[];
  }): Promise<{ applied: boolean; replayed: boolean }> {
    const validId = (v: unknown, max: number) =>
      typeof v === 'string' && v.length >= 1 && v.length <= max && /^[A-Za-z0-9._:/-]+$/.test(v);
    const prefixes = { shopee: 'shopee_payout:', lazada: 'lazada_statement:', tiktok: 'tiktok_settlement:' } as const;
    if (!Object.hasOwn(prefixes, input.channel) ||
        !validId(input.shopId, 128) || !validId(input.orderSn, 128) ||
        !validId(input.sourceEventId, 200) || !/^[a-f0-9]{64}$/.test(input.sourceDigest) ||
        !validId(input.sourceRef, 200) || !input.sourceRef.startsWith(prefixes[input.channel]) ||
        !isValidSettlementSourceRef(input.sourceRef) ||
        !['INITIAL_SETTLEMENT', 'ADJUSTMENT'].includes(input.eventKind) ||
        !Number.isSafeInteger(input.amountVnd) ||
        !Number.isSafeInteger(input.occurredAt) || input.occurredAt <= 0 ||
        !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0 ||
        input.expectedRevision >= Number.MAX_SAFE_INTEGER) {
      throw new AnalyticsError('INVALID_FINANCE_EVENT', 400, 'Invalid source settlement event.');
    }
    if (!Array.isArray(input.scopeShopIds) || !input.scopeShopIds.includes(input.shopId)) {
      throw new AnalyticsError('SHOP_ACCESS_DENIED', 403, 'Exact shop scope is required.');
    }
    const {values,treeJson} = normalizeSourceDetails(input.details,input.feeTree);
    const detailColumns = SOURCE_DETAIL_ENTRIES.map(([,column])=>'source_'+column+'_vnd');
    let result;
    try {
      result = await db.prepare(`INSERT INTO finance_source_events
        (channel,shop_id,order_sn,source_event_id,source_digest,source_ref,event_kind,amount_vnd,occurred_at,expected_revision,${detailColumns.join(',')},fee_tree_json)
        VALUES (${placeholders(11+detailColumns.length)})`).bind(
        input.channel,input.shopId,input.orderSn,input.sourceEventId,input.sourceDigest,input.sourceRef,
        input.eventKind,input.amountVnd,input.occurredAt,input.expectedRevision,...values,treeJson
      ).run();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (/no such table: (?:main\.)?finance_source_events/i.test(message)) {
        throw new AnalyticsError('MIGRATION_0017_REQUIRED', 503, 'Finance source events require migration 0017.');
      }
      const conflict = message.match(/FINANCE_(?:EVENT_CONFLICT|ORDER_IDENTITY_MISMATCH|STALE_REVISION|INITIAL_EXISTS|BASE_REQUIRED|EVENT_OUT_OF_ORDER|AMOUNT_OVERFLOW|PROJECTION_CONFLICT)/);
      if (conflict) throw new AnalyticsError(conflict[0], 409, 'Source event conflicts with the canonical finance projection.');
      this.invalidateCache(input.shopId);
      throw err;
    }
    return this.confirmFinanceWrite(result,input.shopId,()=>db.prepare(`SELECT 1 FROM finance_source_events WHERE channel=? AND shop_id=? AND order_sn=? AND source_event_id=? AND source_digest=? AND source_ref=? AND event_kind=? AND amount_vnd=? AND occurred_at=? AND ${detailColumns.map(c=>c+' IS ?').join(' AND ')} AND fee_tree_json IS ?`).bind(input.channel,input.shopId,input.orderSn,input.sourceEventId,input.sourceDigest,input.sourceRef,input.eventKind,input.amountVnd,input.occurredAt,...values,treeJson).first());
  }

}
