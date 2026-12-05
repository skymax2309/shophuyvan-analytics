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

export interface OrderSettlementsListParams extends SalesOverviewParams {
  readonly limit?: number;
  readonly offset?: number;
  readonly search?: string;
}

const NON_FULFILLMENT_SQL_LIST = "('CANCELLED','CANCELED','IN_CANCEL','RETURNED','REFUNDED','TO_RETURN','REVERSE_ORDER','FAILED_DELIVERY')";
const RETURNED_STATUS_SQL_LIST = "('RETURNED','REFUNDED','TO_RETURN','REVERSE_ORDER','FAILED_DELIVERY')";
const NON_FULFILLMENT_STATUSES = new Set([
  'CANCELLED',
  'CANCELED',
  'IN_CANCEL',
  'RETURNED',
  'REFUNDED',
  'TO_RETURN',
  'REVERSE_ORDER',
  'FAILED_DELIVERY',
]);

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

const EST_BREAKDOWN_PREFIX = 'est_breakdown_v1:';
const MAX_EST_BREAKDOWN_REF_LEN = 1024;

export interface CatalogCogsComponent {
  readonly sku: string;
  readonly masterSku: string;
  readonly quantity: number;
  readonly unitCostVnd: number;
  readonly lineCostVnd: number;
}

export function normalizePlatformOnlyTotalFees(
  details: Partial<Record<SourceDetailField, number | null>> | null | undefined
): { totalFees: number | null; wasDoubleCounted: boolean } {
  if (!details || typeof details !== 'object') return { totalFees: null, wasDoubleCounted: false };
  const rawTotal = numberOrNull(details.totalFees);
  if (rawTotal === null) return { totalFees: null, wasDoubleCounted: false };
  const hasComponent =
    (details.fixedFee !== null && details.fixedFee !== undefined) ||
    (details.serviceFee !== null && details.serviceFee !== undefined) ||
    (details.paymentFee !== null && details.paymentFee !== undefined) ||
    (details.affiliateFee !== null && details.affiliateFee !== undefined) ||
    (details.otherFees !== null && details.otherFees !== undefined);
  if (!hasComponent) return { totalFees: rawTotal, wasDoubleCounted: false };
  const componentSum =
    (numberOrNull(details.fixedFee) ?? 0) +
    (numberOrNull(details.serviceFee) ?? 0) +
    (numberOrNull(details.paymentFee) ?? 0) +
    (numberOrNull(details.affiliateFee) ?? 0) +
    (numberOrNull(details.otherFees) ?? 0);
  const tax = numberOrNull(details.taxWithheld) ?? 0;
  const ship = numberOrNull(details.shipping) ?? 0;
  if ((tax !== 0 || ship !== 0) && rawTotal === componentSum + tax + ship) {
    return { totalFees: componentSum, wasDoubleCounted: true };
  }
  return { totalFees: rawTotal, wasDoubleCounted: false };
}

export function parseEstimatedBreakdownRef(
  sourceRef: unknown
): Record<SourceDetailField, number | null> | null {
  if (typeof sourceRef !== 'string' || !sourceRef.startsWith(EST_BREAKDOWN_PREFIX) || sourceRef.length > MAX_EST_BREAKDOWN_REF_LEN) {
    return null;
  }
  try {
    const raw = JSON.parse(sourceRef.slice(EST_BREAKDOWN_PREFIX.length));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const out = {} as Record<SourceDetailField, number | null>;
    let hasNonNull = false;
    for (const [key] of SOURCE_DETAIL_ENTRIES) {
      const v = (raw as Record<string, unknown>)[key];
      if (v === null || v === undefined) {
        out[key] = null;
      } else if (typeof v === 'number' && Number.isSafeInteger(v)) {
        out[key] = v;
        hasNonNull = true;
      } else {
        return null;
      }
    }
    return hasNonNull ? out : null;
  } catch {
    return null;
  }
}

export function serializeEstimatedBreakdownRef(details: SourceSettlementDetails | undefined): string | null {
  if (!details || typeof details !== 'object' || Array.isArray(details)) return null;
  const canonical = {} as Record<SourceDetailField, number | null>;
  let hasNonNull = false;
  for (const [key] of SOURCE_DETAIL_ENTRIES) {
    const v = details[key];
    if (v === null || v === undefined) {
      canonical[key] = null;
    } else if (typeof v === 'number' && Number.isSafeInteger(v)) {
      canonical[key] = v;
      hasNonNull = true;
    } else {
      return null;
    }
  }
  if (!hasNonNull) return null;
  const encoded = EST_BREAKDOWN_PREFIX + JSON.stringify(canonical);
  return encoded.length <= MAX_EST_BREAKDOWN_REF_LEN ? encoded : null;
}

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
    detailAggregates: [
      ...SOURCE_DETAIL_ENTRIES.map(([,column]) => {
        const value = sourceProjection ? `CASE WHEN ${SOURCE_INCOME_ROW} THEN f.source_${column}_vnd END` : 'NULL';
        return `SUM(${value}) AS detail_${column}_subtotal, COUNT(${value}) AS detail_${column}_count`;
      }),
      (() => {
        const pureFeeExpr = sourceProjection
          ? `CASE WHEN ${SOURCE_INCOME_ROW} THEN CASE WHEN (f.source_fixed_fee_vnd IS NOT NULL OR f.source_service_fee_vnd IS NOT NULL OR f.source_payment_fee_vnd IS NOT NULL OR f.source_affiliate_fee_vnd IS NOT NULL OR f.source_other_fees_vnd IS NOT NULL) AND (COALESCE(f.source_tax_withheld_vnd,0) != 0 OR COALESCE(f.source_shipping_vnd,0) != 0) AND f.source_total_fees_vnd = COALESCE(f.source_fixed_fee_vnd,0)+COALESCE(f.source_service_fee_vnd,0)+COALESCE(f.source_payment_fee_vnd,0)+COALESCE(f.source_affiliate_fee_vnd,0)+COALESCE(f.source_other_fees_vnd,0)+COALESCE(f.source_tax_withheld_vnd,0)+COALESCE(f.source_shipping_vnd,0) THEN COALESCE(f.source_fixed_fee_vnd,0)+COALESCE(f.source_service_fee_vnd,0)+COALESCE(f.source_payment_fee_vnd,0)+COALESCE(f.source_affiliate_fee_vnd,0)+COALESCE(f.source_other_fees_vnd,0) ELSE f.source_total_fees_vnd END END`
          : 'NULL';
        return `SUM(${pureFeeExpr}) AS pure_source_fees_subtotal, COUNT(${pureFeeExpr}) AS pure_source_fees_count`;
      })(),
    ].join(', '),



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

export interface FinanceOperatingCostConfig {
  readonly packagingPerOrderVnd: number;
  readonly handlingPerOrderVnd: number;
  readonly monthlyFixedCostVnd: number;
  readonly monthlyAdsBudgetVnd: number;
  readonly otherDailyCostVnd: number;
  readonly updatedAt: number | null;
  readonly updatedBy: string | null;
}

export interface ComputedOperatingCostsSummary {
  readonly config: FinanceOperatingCostConfig;
  readonly hasConfiguredCosts: boolean;
  readonly periodDays: number;
  readonly activeOrdersCount: number;
  readonly perOrderVnd: number;
  readonly fixedAllocatedVnd: number;
  readonly dailyOtherVnd: number;
  readonly totalVnd: number;
}

export interface MissingCogsSkuItem {
  readonly targetSku: string;
  readonly productName: string;
  readonly inventoryExists: boolean;
  readonly costPrice: number | null;
  readonly sellingPrice: number | null;
  readonly stockQuantity: number | null;
  readonly orderCount: number;
  readonly totalQty: number;
  readonly channels: ReadonlyArray<string>;
  readonly sampleOrderSkus: ReadonlyArray<string>;
}

export interface MissingCogsSkusResult {
  readonly range: ResolvedRange;
  readonly includeAll: boolean;
  readonly search: string;
  readonly summary: {
    readonly totalDistinctSkus: number;
    readonly missingCostSkusCount: number;
    readonly inInventoryMissingCount: number;
    readonly unlinkedOrderSkusCount: number;
  };
  readonly items: ReadonlyArray<MissingCogsSkuItem>;
}

export interface SkuCostUpdateInput {
  readonly sku: string;
  readonly costPrice: number;
}

export interface SkuCostUpdateResult {
  readonly updatedCount: number;
  readonly skippedNotInInventory: ReadonlyArray<string>;
  readonly items: ReadonlyArray<{
    readonly sku: string;
    readonly previousCostPrice: number;
    readonly costPrice: number;
    readonly updatedAt: number;
  }>;
}

const OPERATING_COSTS_SETTING_KEY = 'finance_operating_costs_config_v1';
const MAX_OPERATING_COST_VND = 10_000_000_000;
const MAX_SKU_COST_VND = 1_000_000_000;
const OPERATING_COST_CACHE_TTL_MS = 60_000;
let operatingCostCacheVersion = 0;
let reportCacheVersion = 0;
const operatingCostConfigCache = new WeakMap<
  object,
  { version: number; config: FinanceOperatingCostConfig; expiresAt: number }
>();

function defaultOperatingCostConfig(): FinanceOperatingCostConfig {
  return {
    packagingPerOrderVnd: 0,
    handlingPerOrderVnd: 0,
    monthlyFixedCostVnd: 0,
    monthlyAdsBudgetVnd: 0,
    otherDailyCostVnd: 0,
    updatedAt: null,
    updatedBy: null,
  };
}

function parseOperatingCostField(raw: unknown, field: string): number {
  if (raw === undefined || raw === null || raw === '') return 0;
  const num = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw.trim()) : NaN;
  if (!Number.isSafeInteger(num) || num < 0 || num > MAX_OPERATING_COST_VND) {
    throw new AnalyticsError(
      'INVALID_OPERATING_COST_CONFIG',
      400,
      `${field} must be an integer between 0 and ${MAX_OPERATING_COST_VND}.`
    );
  }
  return num;
}

function computeConfiguredOperatingCosts(
  config: FinanceOperatingCostConfig,
  range: ResolvedRange,
  activeOrdersCount: number,
  tab: SettlementTab
): ComputedOperatingCostsSummary {
  const periodDays = Math.max(1, Math.round((range.toEpochMsExclusive - range.fromEpochMs) / DAY_MS));
  const hasConfiguredCosts =
    config.packagingPerOrderVnd > 0 ||
    config.handlingPerOrderVnd > 0 ||
    config.monthlyFixedCostVnd > 0 ||
    config.monthlyAdsBudgetVnd > 0 ||
    config.otherDailyCostVnd > 0;
  const active = tab === 'CANCELLED' ? 0 : Math.max(0, activeOrdersCount);
  const includeOverhead = tab !== 'CANCELLED';
  const perOrderVnd = (config.packagingPerOrderVnd + config.handlingPerOrderVnd) * active;
  const fixedAllocatedVnd = includeOverhead
    ? Math.round(((config.monthlyFixedCostVnd + config.monthlyAdsBudgetVnd) * periodDays) / 30)
    : 0;
  const dailyOtherVnd = includeOverhead ? config.otherDailyCostVnd * periodDays : 0;
  return {
    config,
    hasConfiguredCosts,
    periodDays,
    activeOrdersCount: active,
    perOrderVnd,
    fixedAllocatedVnd,
    dailyOtherVnd,
    totalVnd: perOrderVnd + fixedAllocatedVnd + dailyOtherVnd,
  };
}

const orderItemsOrderSnIndexCache = new WeakMap<object, boolean>();

async function hasOrderItemsOrderSnIndex(db: any): Promise<boolean> {
  if (!db || typeof db !== 'object' || typeof db.prepare !== 'function') {
    return false;
  }
  const cached = orderItemsOrderSnIndexCache.get(db);
  if (cached !== undefined) {
    return cached;
  }
  try {
    const row = await db
      .prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type = 'index' AND name = 'idx_order_items_order_sn' LIMIT 1`)
      .first();
    const exists = Number(row?.ok ?? 0) === 1;
    orderItemsOrderSnIndexCache.set(db, exists);
    return exists;
  } catch {
    return false;
  }
}

const orderItemsMarketplaceColsCache = new WeakMap<object, boolean>();

async function hasOrderItemsMarketplaceCols(db: any): Promise<boolean> {
  if (!db || typeof db !== 'object' || typeof db.prepare !== 'function') {
    return false;
  }
  const cached = orderItemsMarketplaceColsCache.get(db);
  if (cached !== undefined) {
    return cached;
  }
  try {
    const cols = (await db.prepare('PRAGMA table_info(order_items)').all())?.results ?? [];
    const names = new Set(cols.map((c: any) => String(c?.name || '')));
    const exists = names.has('marketplace_item_id') && names.has('marketplace_variant_id');
    orderItemsMarketplaceColsCache.set(db, exists);
    return exists;
  } catch {
    return false;
  }
}

interface CatalogRecipeComponentRef {
  readonly masterSku: string;
  readonly quantity: number;
}

interface CatalogRecipeLookup {
  readonly byVariantKey: Map<string, ReadonlyArray<CatalogRecipeComponentRef>>;
  readonly byShopExtSku: Map<string, ReadonlyArray<CatalogRecipeComponentRef> | 'AMBIGUOUS'>;
  readonly byMappingKey: Map<string, ReadonlyArray<CatalogRecipeComponentRef>>;
}

async function loadCatalogRecipeLookup(db: any, shopIds: ReadonlyArray<string>): Promise<CatalogRecipeLookup> {
  const byVariantKey = new Map<string, ReadonlyArray<CatalogRecipeComponentRef>>();
  const byShopExtSku = new Map<string, ReadonlyArray<CatalogRecipeComponentRef> | 'AMBIGUOUS'>();
  const byMappingKey = new Map<string, ReadonlyArray<CatalogRecipeComponentRef>>();
  if (shopIds.length === 0) {
    return { byVariantKey, byShopExtSku, byMappingKey };
  }

  try {
    const recipeRows =
      (
        await db
          .prepare(
            `SELECT a.channel, a.shop_id, a.item_id, a.variant_id,
                    json_extract(cv.content_json, '$.externalSku') AS external_sku,
                    rc.master_sku, rc.quantity
               FROM inventory_active_recipe_versions a
               JOIN inventory_variant_recipe_components rc ON rc.recipe_version_id = a.recipe_version_id
               LEFT JOIN inventory_catalog_variants cv
                 ON cv.channel = a.channel AND cv.shop_id = a.shop_id
                AND cv.item_id = a.item_id AND cv.variant_id = a.variant_id
              WHERE a.shop_id IN (SELECT value FROM json_each(?))
                AND (cv.retired_at IS NULL OR cv.variant_id IS NULL)
              ORDER BY a.channel, a.shop_id, a.item_id, a.variant_id, rc.master_sku`
          )
          .bind(JSON.stringify(shopIds))
          .all()
      )?.results ?? [];

    const groupedByVariant = new Map<string, { shopId: string; extSku: string; comps: CatalogRecipeComponentRef[] }>();
    for (const r of recipeRows) {
      const ch = String(r?.channel || '').trim().toLowerCase();
      const sid = String(r?.shop_id || '').trim();
      const iid = String(r?.item_id || '').trim();
      const vid = String(r?.variant_id || '').trim();
      const masterSku = String(r?.master_sku || '').trim().toUpperCase();
      const qty = Math.max(1, Math.round(Number(r?.quantity) || 1));
      if (!ch || !sid || !iid || !vid || !masterSku) continue;
      const vKey = `${ch}\0${sid}\0${iid}\0${vid}`;
      let entry = groupedByVariant.get(vKey);
      if (!entry) {
        entry = {
          shopId: sid,
          extSku: String(r?.external_sku || '').trim().toUpperCase(),
          comps: [],
        };
        groupedByVariant.set(vKey, entry);
      }
      entry.comps.push({ masterSku, quantity: qty });
    }

    for (const [vKey, entry] of groupedByVariant.entries()) {
      byVariantKey.set(vKey, entry.comps);
      if (!entry.extSku) continue;
      const extKey = `${entry.shopId}\0${entry.extSku}`;
      const prev = byShopExtSku.get(extKey);
      if (!prev) {
        byShopExtSku.set(extKey, entry.comps);
      } else if (prev !== 'AMBIGUOUS') {
        const prevSig = prev.map((c) => `${c.masterSku}:${c.quantity}`).join('|');
        const nextSig = entry.comps.map((c) => `${c.masterSku}:${c.quantity}`).join('|');
        if (prevSig !== nextSig) {
          byShopExtSku.set(extKey, 'AMBIGUOUS');
        }
      }
    }
  } catch {
    // Minimal test fixtures may omit migration 0016 recipe tables
  }

  try {
    const mapRows =
      (
        await db
          .prepare(
            `SELECT shop_id, external_sku, master_sku, ratio FROM sku_channel_mappings WHERE shop_id IN (SELECT value FROM json_each(?))`
          )
          .bind(JSON.stringify(shopIds))
          .all()
      )?.results ?? [];
    for (const m of mapRows) {
      const sid = String(m?.shop_id || '').trim();
      const ext = String(m?.external_sku || '').trim().toUpperCase();
      const master = String(m?.master_sku || '').trim().toUpperCase();
      const ratio = Math.max(1, Math.round(Number(m?.ratio) || 1));
      if (sid && ext && master) {
        byMappingKey.set(`${sid}\0${ext}`, [{ masterSku: master, quantity: ratio }]);
      }
    }
  } catch {
    // Mock DB fixtures may omit sku_channel_mappings
  }

  return { byVariantKey, byShopExtSku, byMappingKey };
}

function resolveOrderItemRecipeComponents(
  item: {
    readonly channel: string;
    readonly shopId: string;
    readonly skuUpper: string;
    readonly marketplaceItemId?: string;
    readonly marketplaceVariantId?: string;
  },
  lookup: CatalogRecipeLookup
): ReadonlyArray<CatalogRecipeComponentRef> | null {
  const ch = String(item.channel || '').trim().toLowerCase();
  const sid = String(item.shopId || '').trim();
  const iid = String(item.marketplaceItemId || '').trim();
  const vid = String(item.marketplaceVariantId || '').trim();
  if (ch && sid && iid && vid) {
    const exact = lookup.byVariantKey.get(`${ch}\0${sid}\0${iid}\0${vid}`);
    if (exact && exact.length > 0) return exact;
  }
  if (sid && item.skuUpper) {
    const extMatch = lookup.byShopExtSku.get(`${sid}\0${item.skuUpper}`);
    if (extMatch && extMatch !== 'AMBIGUOUS' && extMatch.length > 0) return extMatch;
    const legacy = lookup.byMappingKey.get(`${sid}\0${item.skuUpper}`);
    if (legacy && legacy.length > 0) return legacy;
  }
  return null;
}

export class AnalyticsService {
  private readonly defaultCacheTtlSeconds: number;
  private readonly memoryCache = new Map<string, MemoryCacheEntry>();
  private readonly inFlight = new Map<string, { readonly promise: Promise<DashboardStatsSnapshot>; readonly createdAt: number }>();
  private readonly reportCache = new Map<string, ReportCacheEntry>();
  private readonly reportInFlight = new Map<string, { readonly promise: Promise<unknown>; readonly createdAt: number }>();

  constructor(cacheTtlSeconds = 120) {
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
    reportCacheVersion++;
    operatingCostCacheVersion++;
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

    // 1C. Single-Flight Stampede Protection with Cloudflare cross-request promise self-healing
    const existingFlight = this.inFlight.get(cacheKey);
    if (existingFlight && now - existingFlight.createdAt < 15_000) {
      try {
        const flightSnap = await existingFlight.promise;
        return {
          ...flightSnap,
          isEdgeCached: true,
        };
      } catch {
        if (this.inFlight.get(cacheKey) === existingFlight) {
          this.inFlight.delete(cacheKey);
        }
      }
    } else if (existingFlight) {
      this.inFlight.delete(cacheKey);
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

      // Pending fulfillment (shop-scoped uses idx_orders_shop_wh_created; global matches 0013 partial covering index idx_orders_wh_created)
      let pendingStats: { pending_count: number } | null = null;
      if (normalizedShop) {
        const scopedPendingQuery = `SELECT COUNT(*) as pending_count FROM orders WHERE shop_id = ? AND warehouse_status IN ('CHO_XAC_NHAN', 'CHO_IN_DON', 'CHO_DONG_GOI');`;
        pendingStats = await db.prepare(scopedPendingQuery).bind(normalizedShop).first<{ pending_count: number }>();
      } else {
        const globalPendingQuery = `SELECT COALESCE(SUM(CASE WHEN warehouse_status != 'CHO_GIAO_HANG' THEN 1 ELSE 0 END), 0) as pending_count FROM orders WHERE warehouse_status IN ('CHO_XAC_NHAN', 'CHO_IN_DON', 'CHO_DONG_GOI', 'CHO_GIAO_HANG');`;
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

    const entry = { promise: computePromise, createdAt: Date.now() };
    computePromise.catch(() => {});
    this.inFlight.set(cacheKey, entry);
    try {
      return await computePromise;
    } finally {
      if (this.inFlight.get(cacheKey) === entry) {
        this.inFlight.delete(cacheKey);
      }
    }
  }

  /**
   * Builds cache key for report results.
   */
  private buildReportCacheKey(kind: string, range: ResolvedRange, scope: ReportScope, extra?: string): string {
    const scopePart = scope.scopeShopIds ? scope.scopeShopIds.slice().sort().join(',') : 'all';
    const shopPart = (scope.shopId || 'all').trim();
    const channelPart = (scope.channel || 'all').trim();
    return `v${reportCacheVersion}:${kind}:${range.preset}:${range.from}:${range.to}:${scopePart}:${shopPart}:${channelPart}:${extra || ''}`;
  }

  /**
   * Cached execution helper with 45s TTL and single-flight deduplication.
   */
  private async cachedReport<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const now = Date.now();
    const cached = this.reportCache.get(key);
    if (cached && cached.expiresAt > now) {
      return cached.value as T;
    }
    const existing = this.reportInFlight.get(key);
    if (existing && now - existing.createdAt < 15_000) {
      try {
        return (await existing.promise) as T;
      } catch {
        if (this.reportInFlight.get(key) === existing) {
          this.reportInFlight.delete(key);
        }
      }
    } else if (existing) {
      this.reportInFlight.delete(key);
    }
    let entry: { readonly promise: Promise<unknown>; readonly createdAt: number };
    const promise = fn()
      .then((val) => {
        this.reportCache.set(key, { value: val, expiresAt: Date.now() + REPORT_CACHE_TTL_MS });
        return val;
      })
      .finally(() => {
        if (this.reportInFlight.get(key) === entry) {
          this.reportInFlight.delete(key);
        }
      });
    promise.catch(() => {});
    entry = { promise, createdAt: Date.now() };
    this.reportInFlight.set(key, entry);
    return promise;
  }

  private async readLastAutoSyncAt(db: any): Promise<number | null> {
    try {
      const row = await db
        .prepare("SELECT value, updated_at FROM system_auth_settings WHERE key = 'finance_auto_sync_last' LIMIT 1")
        .first<{ value?: string; updated_at?: number }>();
      if (!row) return null;
      const valNum = Number(row.value ?? row.updated_at);
      return Number.isSafeInteger(valNum) && valNum > 0 ? valNum : null;
    } catch {
      return null;
    }
  }

  /** Reads Owner-configured packaging, fixed, ads & daily operating cost settings with 60s isolate cache. */
  async getOperatingCostConfig(
    db: any,
    opts: { readonly bypassCache?: boolean } = {}
  ): Promise<FinanceOperatingCostConfig> {
    const canCache = Boolean(db && typeof db === 'object');
    const now = Date.now();
    if (canCache && !opts.bypassCache) {
      const hit = operatingCostConfigCache.get(db);
      if (hit && hit.version === operatingCostCacheVersion && hit.expiresAt > now) {
        return { ...hit.config };
      }
    }
    let config = defaultOperatingCostConfig();
    try {
      const row = await db
        .prepare('SELECT value, updated_at FROM system_auth_settings WHERE key = ? LIMIT 1')
        .bind(OPERATING_COSTS_SETTING_KEY)
        .first<{ value?: string; updated_at?: number }>();
      if (row && typeof row.value === 'string' && row.value.trim()) {
        const parsed = JSON.parse(row.value) as Record<string, unknown>;
        const safeNonNeg = (v: unknown) => {
          const n = Number(v);
          return Number.isSafeInteger(n) && n >= 0 && n <= MAX_OPERATING_COST_VND ? n : 0;
        };
        config = {
          packagingPerOrderVnd: safeNonNeg(parsed.packagingPerOrderVnd),
          handlingPerOrderVnd: safeNonNeg(parsed.handlingPerOrderVnd),
          monthlyFixedCostVnd: safeNonNeg(parsed.monthlyFixedCostVnd),
          monthlyAdsBudgetVnd: safeNonNeg(parsed.monthlyAdsBudgetVnd),
          otherDailyCostVnd: safeNonNeg(parsed.otherDailyCostVnd),
          updatedAt: Number.isSafeInteger(Number(row.updated_at)) ? Number(row.updated_at) : null,
          updatedBy: typeof parsed.updatedBy === 'string' && parsed.updatedBy.trim() ? parsed.updatedBy.trim() : null,
        };
      }
    } catch {
      return config;
    }
    if (canCache) {
      operatingCostConfigCache.set(db, {
        version: operatingCostCacheVersion,
        config,
        expiresAt: now + OPERATING_COST_CACHE_TTL_MS,
      });
    }
    return { ...config };
  }

  /** Persists validated integer-VND operating cost settings in system_auth_settings and clears caches. */
  async saveOperatingCostConfig(
    db: any,
    input: Record<string, unknown>,
    actorId: string
  ): Promise<FinanceOperatingCostConfig> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new AnalyticsError('INVALID_OPERATING_COST_CONFIG', 400, 'Operating cost payload must be an object.');
    }
    const now = Date.now();
    const actor = typeof actorId === 'string' && actorId.trim() ? actorId.trim().slice(0, 128) : 'admin';
    const saved: FinanceOperatingCostConfig = {
      packagingPerOrderVnd: parseOperatingCostField(input.packagingPerOrderVnd, 'packagingPerOrderVnd'),
      handlingPerOrderVnd: parseOperatingCostField(input.handlingPerOrderVnd, 'handlingPerOrderVnd'),
      monthlyFixedCostVnd: parseOperatingCostField(input.monthlyFixedCostVnd, 'monthlyFixedCostVnd'),
      monthlyAdsBudgetVnd: parseOperatingCostField(input.monthlyAdsBudgetVnd, 'monthlyAdsBudgetVnd'),
      otherDailyCostVnd: parseOperatingCostField(input.otherDailyCostVnd, 'otherDailyCostVnd'),
      updatedAt: now,
      updatedBy: actor,
    };
    const payload = JSON.stringify({
      packagingPerOrderVnd: saved.packagingPerOrderVnd,
      handlingPerOrderVnd: saved.handlingPerOrderVnd,
      monthlyFixedCostVnd: saved.monthlyFixedCostVnd,
      monthlyAdsBudgetVnd: saved.monthlyAdsBudgetVnd,
      otherDailyCostVnd: saved.otherDailyCostVnd,
      updatedBy: actor,
    });
    try {
      await db
        .prepare(
          `INSERT INTO system_auth_settings (key, value, updated_at)
           VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
        )
        .bind(OPERATING_COSTS_SETTING_KEY, payload, now)
        .run();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/no such table: (?:main\.)?system_auth_settings/i.test(msg)) {
        throw new AnalyticsError('MIGRATION_0010_REQUIRED', 503, 'system_auth_settings requires migration 0010.');
      }
      throw err;
    }
    try {
      await db
        .prepare(
          `INSERT INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
           VALUES (?, ?, 'FINANCE_OPERATING_COSTS_UPDATED', 'FINANCE_CONFIG', ?, ?, ?)`
        )
        .bind(
          `fin_ops_${now}_${Math.random().toString(36).slice(2, 8)}`,
          actor,
          OPERATING_COSTS_SETTING_KEY,
          payload,
          now
        )
        .run();
    } catch {
      // Audit table may be absent in minimal fixtures
    }
    if (db && typeof db === 'object') {
      operatingCostConfigCache.delete(db);
    }
    this.invalidateCache();
    return saved;
  }

  /** Lists order-cohort SKUs missing inventory cost_price (no-0007 indexed CTE + catalog mapping resolution). */
  async getMissingCogsSkus(
    db: any,
    params: ReportParams & { readonly search?: string; readonly includeAll?: boolean; readonly limit?: number } = {
      scopeShopIds: null,
    }
  ): Promise<MissingCogsSkusResult> {
    const range = resolveVietnamRange(params, params.now);
    const scopeSql = buildScopeSql('o', params);
    const includeAll = Boolean(params.includeAll);
    const search = typeof params.search === 'string' ? params.search.trim().slice(0, 64) : '';
    const searchNorm = search.toUpperCase();
    const limit = Math.min(100, Math.max(1, Number.isInteger(params.limit) ? Number(params.limit) : 50));

    if (scopeSql.empty) {
      return {
        range,
        includeAll,
        search,
        summary: {
          totalDistinctSkus: 0,
          missingCostSkusCount: 0,
          inInventoryMissingCount: 0,
          unlinkedOrderSkusCount: 0,
        },
        items: [],
      };
    }

    const excludedStatuses = Array.from(NON_FULFILLMENT_STATUSES);
    const scopeWhere = scopeSql.clauses.length > 0 ? ` AND ${scopeSql.clauses.join(' AND ')}` : '';
    const hasMktCols = await hasOrderItemsMarketplaceCols(db);
    const aggRows =
      (
        await db
          .prepare(
            `WITH scoped_orders AS MATERIALIZED (
               SELECT o.id, o.shop_id, o.channel
               FROM orders o
               WHERE o.created_at >= ? AND o.created_at < ?
                 AND o.status NOT IN (${placeholders(excludedStatuses.length)})${scopeWhere}
               ORDER BY o.created_at DESC
               LIMIT 2000
             )
             SELECT o.shop_id, o.channel, oi.sku,
                    ${hasMktCols ? 'oi.marketplace_item_id, oi.marketplace_variant_id,' : "'' AS marketplace_item_id, '' AS marketplace_variant_id,"}
                    MAX(oi.item_name) AS item_name,
                    COUNT(DISTINCT o.id) AS order_count,
                    SUM(CASE WHEN oi.quantity > 0 THEN oi.quantity ELSE 1 END) AS total_qty
             FROM scoped_orders o
             CROSS JOIN order_items oi ON oi.order_id = o.id
             WHERE oi.sku IS NOT NULL AND TRIM(oi.sku) != ''
             GROUP BY o.shop_id, o.channel, oi.sku${hasMktCols ? ', oi.marketplace_item_id, oi.marketplace_variant_id' : ''}`
          )
          .bind(range.fromEpochMs, range.toEpochMsExclusive, ...excludedStatuses, ...scopeSql.binds)
          .all()
      )?.results ?? [];

    const invRows =
      (await db.prepare('SELECT sku, product_name, cost_price, selling_price, stock_quantity FROM inventory').all())
        ?.results ?? [];
    const invByNormSku = new Map<
      string,
      { sku: string; productName: string; costPrice: number; sellingPrice: number; stockQuantity: number }
    >();
    for (const inv of invRows) {
      const rawSku = String(inv?.sku || '').trim();
      const norm = rawSku.toUpperCase();
      if (!norm) continue;
      invByNormSku.set(norm, {
        sku: rawSku,
        productName: String(inv?.product_name || rawSku),
        costPrice: Math.max(0, Math.round(Number(inv?.cost_price ?? 0))),
        sellingPrice: Math.max(0, Math.round(Number(inv?.selling_price ?? 0))),
        stockQuantity: Math.round(Number(inv?.stock_quantity ?? 0)),
      });
    }

    const shopIds = Array.from(new Set(aggRows.map((r: any) => String(r?.shop_id || '').trim()).filter(Boolean)));
    const recipeLookup = await loadCatalogRecipeLookup(db, shopIds);

    const grouped = new Map<
      string,
      {
        targetSku: string;
        productName: string;
        inventoryExists: boolean;
        costPrice: number | null;
        sellingPrice: number | null;
        stockQuantity: number | null;
        orderCount: number;
        totalQty: number;
        channels: Set<string>;
        sampleOrderSkus: Set<string>;
      }
    >();

    for (const row of aggRows) {
      const shopId = String(row?.shop_id || '').trim();
      const channel = String(row?.channel || '').trim().toLowerCase();
      const rawOrderSku = String(row?.sku || '').trim();
      const normOrderSku = rawOrderSku.toUpperCase();
      if (!normOrderSku) continue;
      const orderCount = Math.max(0, Math.round(Number(row?.order_count ?? 0)));
      const baseTotalQty = Math.max(0, Math.round(Number(row?.total_qty ?? 0)));
      const itemName = String(row?.item_name || '').trim();

      const recipeComps = resolveOrderItemRecipeComponents(
        {
          channel,
          shopId,
          skuUpper: normOrderSku,
          marketplaceItemId: String(row?.marketplace_item_id || '').trim(),
          marketplaceVariantId: String(row?.marketplace_variant_id || '').trim(),
        },
        recipeLookup
      );
      const targets: ReadonlyArray<CatalogRecipeComponentRef> =
        recipeComps && recipeComps.length > 1
          ? recipeComps
          : recipeComps && recipeComps.length === 1
            ? invByNormSku.has(recipeComps[0].masterSku)
              ? recipeComps
              : invByNormSku.has(normOrderSku)
                ? [{ masterSku: normOrderSku, quantity: 1 }]
                : recipeComps
            : [{ masterSku: normOrderSku, quantity: 1 }];

      for (const comp of targets) {
        const inv = invByNormSku.get(comp.masterSku);
        const groupKey = inv ? inv.sku.toUpperCase() : comp.masterSku;
        const existing = grouped.get(groupKey);
        const compQty = Math.max(0, Math.round(baseTotalQty * comp.quantity));

        if (existing) {
          existing.orderCount += orderCount;
          existing.totalQty += compQty;
          if (channel) existing.channels.add(channel);
          if (rawOrderSku) existing.sampleOrderSkus.add(rawOrderSku);
          if (!existing.inventoryExists && itemName && existing.productName === existing.targetSku) {
            existing.productName = itemName;
          }
        } else {
          grouped.set(groupKey, {
            targetSku: inv ? inv.sku : comp.masterSku,
            productName: inv ? inv.productName : itemName || rawOrderSku,
            inventoryExists: Boolean(inv),
            costPrice: inv ? inv.costPrice : null,
            sellingPrice: inv ? inv.sellingPrice : null,
            stockQuantity: inv ? inv.stockQuantity : null,
            orderCount,
            totalQty: compQty,
            channels: new Set(channel ? [channel] : []),
            sampleOrderSkus: new Set(rawOrderSku ? [rawOrderSku] : []),
          });
        }
      }
    }

    const allEntries: MissingCogsSkuItem[] = [...grouped.values()].map((g) => ({
      targetSku: g.targetSku,
      productName: g.productName,
      inventoryExists: g.inventoryExists,
      costPrice: g.costPrice,
      sellingPrice: g.sellingPrice,
      stockQuantity: g.stockQuantity,
      orderCount: g.orderCount,
      totalQty: g.totalQty,
      channels: [...g.channels].sort(),
      sampleOrderSkus: [...g.sampleOrderSkus].slice(0, 5),
    }));

    const missingEntries = allEntries.filter((it) => !it.inventoryExists || !it.costPrice || it.costPrice <= 0);
    const inInventoryMissingCount = missingEntries.filter((it) => it.inventoryExists).length;
    const unlinkedOrderSkusCount = missingEntries.filter((it) => !it.inventoryExists).length;

    let visible = includeAll ? allEntries : missingEntries;
    if (searchNorm) {
      visible = visible.filter(
        (it) =>
          it.targetSku.toUpperCase().includes(searchNorm) ||
          it.productName.toUpperCase().includes(searchNorm) ||
          it.sampleOrderSkus.some((s) => s.toUpperCase().includes(searchNorm))
      );
    }
    visible.sort((a, b) => {
      if (a.inventoryExists !== b.inventoryExists) return a.inventoryExists ? -1 : 1;
      if (b.orderCount !== a.orderCount) return b.orderCount - a.orderCount;
      if (b.totalQty !== a.totalQty) return b.totalQty - a.totalQty;
      return a.targetSku.localeCompare(b.targetSku);
    });

    return {
      range,
      includeAll,
      search,
      summary: {
        totalDistinctSkus: allEntries.length,
        missingCostSkusCount: missingEntries.length,
        inInventoryMissingCount,
        unlinkedOrderSkusCount,
      },
      items: visible.slice(0, limit),
    };
  }

  /** Updates cost_price on existing inventory rows only (never creates phantom SKUs or mutates stock). */
  async batchUpdateSkuCostPrices(
    db: any,
    rawItems: unknown,
    actorId: string
  ): Promise<SkuCostUpdateResult> {
    if (!Array.isArray(rawItems) || rawItems.length === 0 || rawItems.length > 50) {
      throw new AnalyticsError('INVALID_SKU_COST_PAYLOAD', 400, 'items must contain between 1 and 50 SKU entries.');
    }
    const seen = new Set<string>();
    const normalized: Array<{ normSku: string; rawSku: string; costPrice: number }> = [];
    for (const entry of rawItems) {
      if (!entry || typeof entry !== 'object') {
        throw new AnalyticsError('INVALID_SKU_COST_PAYLOAD', 400, 'Each SKU cost item must be an object.');
      }
      const rawSku = typeof (entry as any).sku === 'string' ? (entry as any).sku.trim() : '';
      if (!rawSku || rawSku.length > 128 || /[\x00-\x1f]/.test(rawSku)) {
        throw new AnalyticsError('INVALID_SKU_COST_PAYLOAD', 400, 'Invalid SKU string.');
      }
      const normSku = rawSku.toUpperCase();
      if (seen.has(normSku)) {
        throw new AnalyticsError('INVALID_SKU_COST_PAYLOAD', 400, `Duplicate SKU in request: ${rawSku}`);
      }
      const cp = Number((entry as any).costPrice);
      if (!Number.isSafeInteger(cp) || cp < 0 || cp > MAX_SKU_COST_VND) {
        throw new AnalyticsError(
          'INVALID_SKU_COST_PAYLOAD',
          400,
          `costPrice for ${rawSku} must be an integer between 0 and ${MAX_SKU_COST_VND}.`
        );
      }
      seen.add(normSku);
      normalized.push({ normSku, rawSku, costPrice: cp });
    }

    const existingRows =
      (
        await db
          .prepare('SELECT id, sku, cost_price FROM inventory WHERE UPPER(TRIM(sku)) IN (SELECT value FROM json_each(?))')
          .bind(JSON.stringify(normalized.map((n) => n.normSku)))
          .all()
      )?.results ?? [];
    const byNorm = new Map<string, { id: string; sku: string; previousCostPrice: number }>();
    for (const r of existingRows) {
      const sku = String(r?.sku || '').trim();
      const norm = sku.toUpperCase();
      if (norm && r?.id) {
        byNorm.set(norm, {
          id: String(r.id),
          sku,
          previousCostPrice: Math.max(0, Math.round(Number(r?.cost_price ?? 0))),
        });
      }
    }

    const now = Date.now();
    const actor = typeof actorId === 'string' && actorId.trim() ? actorId.trim().slice(0, 128) : 'admin';
    const skippedNotInInventory: string[] = [];
    const updates: Array<{ id: string; sku: string; previousCostPrice: number; costPrice: number; updatedAt: number }> = [];

    for (const item of normalized) {
      const match = byNorm.get(item.normSku);
      if (!match) {
        skippedNotInInventory.push(item.rawSku);
        continue;
      }
      updates.push({
        id: match.id,
        sku: match.sku,
        previousCostPrice: match.previousCostPrice,
        costPrice: item.costPrice,
        updatedAt: now,
      });
    }

    if (updates.length > 0) {
      const stmts = updates.map((u) =>
        db.prepare('UPDATE inventory SET cost_price = ?, updated_at = ? WHERE id = ?').bind(u.costPrice, u.updatedAt, u.id)
      );
      if (typeof db.batch === 'function') {
        await db.batch(stmts);
      } else {
        for (const s of stmts) await s.run();
      }
      try {
        const prodStmts = updates.map((u) =>
          db
            .prepare('UPDATE inventory_products SET cost_price = ?, updated_at = ? WHERE UPPER(TRIM(sku)) = ?')
            .bind(u.costPrice, u.updatedAt, u.sku.toUpperCase())
        );
        if (typeof db.batch === 'function') {
          await db.batch(prodStmts);
        } else {
          for (const ps of prodStmts) await ps.run();
        }
      } catch {
        // Optional companion table in minimal test DBs
      }
      try {
        await db
          .prepare(
            `INSERT INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
             VALUES (?, ?, 'FINANCE_SKU_COST_UPDATED', 'INVENTORY', ?, ?, ?)`
          )
          .bind(
            `fin_cogs_${now}_${Math.random().toString(36).slice(2, 8)}`,
            actor,
            updates.map((u) => u.sku).slice(0, 5).join(','),
            JSON.stringify(updates.map((u) => ({ sku: u.sku, costPrice: u.costPrice }))),
            now
          )
          .run();
      } catch {
        // Audit table may be absent in minimal fixtures
      }
      this.invalidateCache();
    }

    return {
      updatedCount: updates.length,
      skippedNotInInventory,
      items: updates.map((u) => ({
        sku: u.sku,
        previousCostPrice: u.previousCostPrice,
        costPrice: u.costPrice,
        updatedAt: u.updatedAt,
      })),
    };
  }

  private async computeCatalogCogsSummary(
    db: any,
    cohortRows: ReadonlyArray<{
      id: string;
      channel: string;
      shop_id: string;
      order_sn: string;
      status: string;
      actual_income_vnd: unknown;
      est_income_vnd: unknown;
      snapshot_cogs_vnd: unknown;
      ops_vnd?: unknown;
    }>
  ): Promise<{
    byOrderKey: Map<string, { cogsVnd: number | null; source: 'SNAPSHOT' | 'CATALOG' | 'MISSING'; components?: ReadonlyArray<CatalogCogsComponent> }>;
    catalogCogsSubtotal: number | null;
    catalogCogsCount: number;
    activeNonCancelledOrdersCount: number;
    missingCatalogCogsCount: number;
    combinedIncomeSubtotal: number | null;
    combinedIncomeCount: number;
    estimatedNetProfitSubtotal: number | null;
    estimatedNetProfitCount: number;
    missingCogsIncomeSubtotal: number | null;
    missingCogsIncomeCount: number;
    byChannelCatalog: Record<
      string,
      {
        catalogCogsSubtotal: number | null;
        catalogCogsCount: number;
        combinedIncomeSubtotal: number | null;
        combinedIncomeCount: number;
        estimatedNetProfitSubtotal: number | null;
        estimatedNetProfitCount: number;
      }
    >;
  }> {
    const byOrderKey = new Map<string, { cogsVnd: number | null; source: 'SNAPSHOT' | 'CATALOG' | 'MISSING'; components?: ReadonlyArray<CatalogCogsComponent> }>();
    const channelStats: Record<
      string,
      {
        cogsSum: number;
        cogsCount: number;
        combSum: number;
        combCount: number;
        profitSum: number;
        profitCount: number;
      }
    > = {};
    const ensureCh = (ch: string) => {
      if (!channelStats[ch]) {
        channelStats[ch] = { cogsSum: 0, cogsCount: 0, combSum: 0, combCount: 0, profitSum: 0, profitCount: 0 };
      }
      return channelStats[ch];
    };

    const activeOrdersNeedingCatalog: Array<{ key: string; id: string; channel: string; shopId: string; status: string }> = [];
    for (const r of cohortRows) {
      const status = String(r.status || '').toUpperCase();
      const key = `${r.channel}:${r.shop_id}:${r.order_sn}`;
      if (NON_FULFILLMENT_STATUSES.has(status)) continue;
      const snap = numberOrNull(r.snapshot_cogs_vnd);
      if (snap !== null) {
        byOrderKey.set(key, { cogsVnd: snap, source: 'SNAPSHOT' });
      } else {
        activeOrdersNeedingCatalog.push({
          key,
          id: String(r.id || ''),
          channel: String(r.channel || '').trim().toLowerCase(),
          shopId: String(r.shop_id || '').trim(),
          status,
        });
      }
    }

    if (activeOrdersNeedingCatalog.length > 0) {
      try {
        const orderIds = Array.from(new Set(activeOrdersNeedingCatalog.map((o) => o.id).filter(Boolean)));
        const hasMktCols = await hasOrderItemsMarketplaceCols(db);
        const itemsByOrderId = new Map<
          string,
          Array<{ rawSku: string; sku: string; qty: number; marketplaceItemId: string; marketplaceVariantId: string }>
        >();

        for (let i = 0; i < orderIds.length; i += 250) {
          const chunk = orderIds.slice(i, i + 250);
          const itemRows =
            (
              await db
                .prepare(
                  `SELECT order_id, sku, quantity${hasMktCols ? ', marketplace_item_id, marketplace_variant_id' : ''} FROM order_items WHERE order_id IN (SELECT value FROM json_each(?))`
                )
                .bind(JSON.stringify(chunk))
                .all()
            )?.results ?? [];
          for (const it of itemRows) {
            const oid = String(it?.order_id || '');
            const rawSku = String(it?.sku || '').trim();
            const marketplaceItemId = String(it?.marketplace_item_id || '').trim();
            const marketplaceVariantId = String(it?.marketplace_variant_id || '').trim();
            if (!oid || (!rawSku && (!marketplaceItemId || !marketplaceVariantId))) continue;
            const normSku = rawSku.toUpperCase();
            const list = itemsByOrderId.get(oid) ?? [];
            list.push({
              rawSku,
              sku: normSku,
              qty: Math.max(1, Math.round(Number(it?.quantity) || 1)),
              marketplaceItemId,
              marketplaceVariantId,
            });
            itemsByOrderId.set(oid, list);
          }
        }

        const invRows =
          (await db.prepare('SELECT sku, cost_price FROM inventory WHERE cost_price > 0').all())?.results ?? [];
        const invCostByNormSku = new Map<string, number>();
        for (const inv of invRows) {
          const k = String(inv?.sku || '').trim().toUpperCase();
          const cp = Math.round(Number(inv?.cost_price));
          if (k && Number.isSafeInteger(cp) && cp > 0) {
            invCostByNormSku.set(k, cp);
          }
        }

        const shopIds = Array.from(new Set(activeOrdersNeedingCatalog.map((o) => o.shopId).filter(Boolean)));
        const recipeLookup = await loadCatalogRecipeLookup(db, shopIds);

        for (const ord of activeOrdersNeedingCatalog) {
          const items = itemsByOrderId.get(ord.id) ?? [];
          if (items.length === 0) {
            byOrderKey.set(ord.key, { cogsVnd: null, source: 'MISSING' });
            continue;
          }
          let totalCogs = 0;
          let allResolved = true;
          const components: CatalogCogsComponent[] = [];
          for (const it of items) {
            const recipeComps = resolveOrderItemRecipeComponents(
              {
                channel: ord.channel,
                shopId: ord.shopId,
                skuUpper: it.sku,
                marketplaceItemId: it.marketplaceItemId,
                marketplaceVariantId: it.marketplaceVariantId,
              },
              recipeLookup
            );
            if (recipeComps && recipeComps.length > 0) {
              let compCostSum = 0;
              let allCompsHaveCost = true;
              const resolvedComps: CatalogCogsComponent[] = [];
              for (const comp of recipeComps) {
                const unitCost = invCostByNormSku.get(comp.masterSku);
                if (!unitCost || unitCost <= 0) {
                  allCompsHaveCost = false;
                  break;
                }
                const effQty = it.qty * comp.quantity;
                const lineCost = Math.round(effQty * unitCost);
                compCostSum += lineCost;
                resolvedComps.push({
                  sku: it.rawSku || comp.masterSku,
                  masterSku: comp.masterSku,
                  quantity: effQty,
                  unitCostVnd: unitCost,
                  lineCostVnd: lineCost,
                });
              }
              if (allCompsHaveCost) {
                totalCogs += compCostSum;
                components.push(...resolvedComps);
                continue;
              }
              if (recipeComps.length > 1) {
                allResolved = false;
                break;
              }
            }
            const directCost = it.sku ? invCostByNormSku.get(it.sku) : undefined;
            if (directCost && directCost > 0) {
              const lineCost = Math.round(it.qty * directCost);
              totalCogs += lineCost;
              components.push({
                sku: it.rawSku,
                masterSku: it.sku,
                quantity: it.qty,
                unitCostVnd: directCost,
                lineCostVnd: lineCost,
              });
              continue;
            }
            allResolved = false;
            break;
          }
          byOrderKey.set(
            ord.key,
            allResolved && Number.isSafeInteger(Math.round(totalCogs))
              ? { cogsVnd: Math.round(totalCogs), source: 'CATALOG', components }
              : { cogsVnd: null, source: 'MISSING' }
          );
        }
      } catch {
        // Minimal test fixtures lacking inventory/order_items fall back cleanly without breaking report queries
      }
    }

    let cogsSum = 0;
    let cogsCount = 0;
    let activeCount = 0;
    let combSum = 0;
    let combCount = 0;
    let profitSum = 0;
    let profitCount = 0;
    let missingCogsIncomeSum = 0;
    let missingCogsIncomeCount = 0;

    for (const r of cohortRows) {
      const ch = String(r.channel || 'unknown');
      const cs = ensureCh(ch);
      const status = String(r.status || '').toUpperCase();
      const key = `${r.channel}:${r.shop_id}:${r.order_sn}`;
      const actual = numberOrNull(r.actual_income_vnd);
      const est = !NON_FULFILLMENT_STATUSES.has(status) ? numberOrNull(r.est_income_vnd) : null;
      const effectiveIncome = actual !== null ? actual : est;
      if (effectiveIncome !== null) {
        combSum += effectiveIncome;
        combCount++;
        cs.combSum += effectiveIncome;
        cs.combCount++;
      }

      if (!NON_FULFILLMENT_STATUSES.has(status)) {
        activeCount++;
        const cogsEntry = byOrderKey.get(key);
        if (cogsEntry && cogsEntry.cogsVnd !== null) {
          cogsSum += cogsEntry.cogsVnd;
          cogsCount++;
          cs.cogsSum += cogsEntry.cogsVnd;
          cs.cogsCount++;

          if (effectiveIncome !== null) {
            const ops = numberOrNull(r.ops_vnd) ?? 0;
            const p = effectiveIncome - cogsEntry.cogsVnd - ops;
            profitSum += p;
            profitCount++;
            cs.profitSum += p;
            cs.profitCount++;
          }
        } else if (effectiveIncome !== null) {
          missingCogsIncomeSum += effectiveIncome;
          missingCogsIncomeCount++;
        }
      }
    }

    const byChannelCatalog = Object.fromEntries(
      Object.entries(channelStats).map(([ch, s]) => [
        ch,
        {
          catalogCogsSubtotal: s.cogsCount > 0 ? s.cogsSum : null,
          catalogCogsCount: s.cogsCount,
          combinedIncomeSubtotal: s.combCount > 0 ? s.combSum : null,
          combinedIncomeCount: s.combCount,
          estimatedNetProfitSubtotal: s.profitCount > 0 ? s.profitSum : null,
          estimatedNetProfitCount: s.profitCount,
        },
      ])
    );

    return {
      byOrderKey,
      catalogCogsSubtotal: cogsCount > 0 ? cogsSum : null,
      catalogCogsCount: cogsCount,
      activeNonCancelledOrdersCount: activeCount,
      missingCatalogCogsCount: Math.max(0, activeCount - cogsCount),
      combinedIncomeSubtotal: combCount > 0 ? combSum : null,
      combinedIncomeCount: combCount,
      estimatedNetProfitSubtotal: profitCount > 0 ? profitSum : null,
      estimatedNetProfitCount: profitCount,
      missingCogsIncomeSubtotal: missingCogsIncomeCount > 0 ? missingCogsIncomeSum : null,
      missingCogsIncomeCount,
      byChannelCatalog,
    };
  }

  private async buildOperatingCostOverlay(
    db: any,
    scopeEmpty: boolean,
    range: ResolvedRange,
    activeOrdersCount: number,
    tab: SettlementTab,
    operatingCostsSubtotal0017: number | null,
    catalogEstimatedProfit: number | null
  ) {
    const opCostConfig = scopeEmpty ? defaultOperatingCostConfig() : await this.getOperatingCostConfig(db);
    const configuredOperatingCosts = computeConfiguredOperatingCosts(opCostConfig, range, activeOrdersCount, tab);
    const configuredOperatingCostsSubtotal = configuredOperatingCosts.hasConfiguredCosts
      ? configuredOperatingCosts.totalVnd
      : null;
    const effectiveOperatingCostsSubtotal =
      operatingCostsSubtotal0017 !== null ? operatingCostsSubtotal0017 : configuredOperatingCostsSubtotal;
    const extraConfiguredOpsVnd = configuredOperatingCosts.hasConfiguredCosts
      ? operatingCostsSubtotal0017 !== null
        ? Math.max(0, configuredOperatingCosts.totalVnd - operatingCostsSubtotal0017)
        : configuredOperatingCosts.totalVnd
      : 0;
    const estimatedNetProfitSubtotal =
      catalogEstimatedProfit !== null ? catalogEstimatedProfit - extraConfiguredOpsVnd : null;
    return {
      configuredOperatingCosts,
      configuredOperatingCostsSubtotal,
      effectiveOperatingCostsSubtotal,
      estimatedNetProfitSubtotal,
    };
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
        SUM(CASE WHEN o.status NOT IN ${NON_FULFILLMENT_SQL_LIST} THEN o.total_amount ELSE 0 END) active_gmv,
        SUM(CASE WHEN o.status IN ${NON_FULFILLMENT_SQL_LIST} THEN o.total_amount ELSE 0 END) cancelled_gmv,
        SUM(CASE WHEN o.status NOT IN ${NON_FULFILLMENT_SQL_LIST} THEN 1 ELSE 0 END) sold_orders,
        SUM(CASE WHEN o.status IN ${NON_FULFILLMENT_SQL_LIST} THEN 1 ELSE 0 END) cancelled_orders,
        SUM(CASE WHEN o.status IN ${RETURNED_STATUS_SQL_LIST} THEN 1 ELSE 0 END) returned_orders,
        SUM(CASE WHEN o.total_amount IS NULL OR o.total_amount=0 THEN 1 ELSE 0 END) missing_price_count,
        ${finance.aggregates} ${fromSql}`).bind(...binds).first();
      const totalOrders = Number(agg?.total_orders ?? 0);
      const money = financialCoverage(agg, totalOrders);
      const verifiedCount = money.coverage.sourceIncomeCount;
      const unverified = scopeSql.empty ? null : await db.prepare(`SELECT COUNT(o.id) cnt FROM orders o WHERE ${['o.created_at <= 0', ...scopeSql.clauses].join(' AND ')}`).bind(...scopeSql.binds).first();
      const cohortRows = sourceProjection && totalOrders > 0
        ? (await db.prepare(`SELECT o.id, o.channel, o.shop_id, o.order_sn, o.status,
            CASE WHEN ${SOURCE_INCOME_ROW} THEN f.actual_income_vnd END AS actual_income_vnd,
            CASE WHEN NOT COALESCE(${SOURCE_INCOME_ROW},0) AND o.status NOT IN ('CANCELLED','CANCELED','IN_CANCEL','RETURNED','REFUNDED') THEN e.amount_vnd END AS est_income_vnd,
            CASE WHEN ${COST_VALID_ROW} THEN fc.total_cost_vnd END AS snapshot_cogs_vnd,
            x.amount_vnd AS ops_vnd
            ${fromSql} ORDER BY o.created_at DESC LIMIT 2000`).bind(...binds).all())?.results ?? []
        : [];
      const catalogSummary = await this.computeCatalogCogsSummary(db, cohortRows);
      const lastAutoSyncAt = sourceProjection ? await this.readLastAutoSyncAt(db) : null;
      const opsOverlay = await this.buildOperatingCostOverlay(
        db,
        scopeSql.empty,
        range,
        catalogSummary.activeNonCancelledOrdersCount,
        tab,
        money.operatingCostsSubtotal,
        catalogSummary.estimatedNetProfitSubtotal
      );
      const summary = {
        totalOrders, totalGmv: Number(agg?.total_gmv ?? 0),
        activeGmv: Number(agg?.active_gmv ?? 0),
        cancelledGmv: Number(agg?.cancelled_gmv ?? 0),
        soldOrdersCount: Number(agg?.sold_orders ?? 0),
        returnedOrdersCount: Number(agg?.returned_orders ?? 0),
        tab, netRevenue: null, ...money,
        catalogCogsSubtotal: catalogSummary.catalogCogsSubtotal,
        catalogCogsCount: catalogSummary.catalogCogsCount,
        activeNonCancelledOrdersCount: catalogSummary.activeNonCancelledOrdersCount,
        missingCatalogCogsCount: catalogSummary.missingCatalogCogsCount,
        combinedIncomeSubtotal: catalogSummary.combinedIncomeSubtotal,
        combinedIncomeCount: catalogSummary.combinedIncomeCount,
        estimatedNetProfitSubtotal: opsOverlay.estimatedNetProfitSubtotal,
        estimatedNetProfitCount: catalogSummary.estimatedNetProfitCount,
        estimatedNetProfitMissingCogsIncomeSubtotal: catalogSummary.missingCogsIncomeSubtotal,
        estimatedNetProfitMissingCogsCount: catalogSummary.missingCogsIncomeCount,
        configuredOperatingCosts: opsOverlay.configuredOperatingCosts,
        configuredOperatingCostsSubtotal: opsOverlay.configuredOperatingCostsSubtotal,
        effectiveOperatingCostsSubtotal: opsOverlay.effectiveOperatingCostsSubtotal,
        lastAutoSyncAt,
        cancelledOrders: Number(agg?.cancelled_orders ?? 0),
        missingPriceOrderCount: Number(agg?.missing_price_count ?? 0),
        unverifiedCreatedAtCount: Number(unverified?.cnt ?? 0),
        settlementStatus: !scopeSql.empty && !sourceProjection ? 'MISSING_SOURCE' : totalOrders > 0 && verifiedCount === totalOrders ? 'VERIFIED_SETTLED' : 'PENDING',
        gmvSourceStatus: totalOrders > 0 ? 'ORDER_GMV_UNRECONCILED' : 'PENDING',
        settledOrdersCount: verifiedCount, verifiedSettledCount: verifiedCount, manuallyEnteredCount: 0, estimatedCount: money.coverage.estimatedIncomeCount,
        ...(!scopeSql.empty && !sourceProjection ? { migrationWarning: 'MIGRATION_0017_REQUIRED' } : {}),
      };
      const tsRows = scopeSql.empty ? [] : (await db.prepare(`SELECT ((o.created_at + ${VIETNAM_UTC_OFFSET_MS}) / ${DAY_MS}) day_bucket, COUNT(o.id) orders,
        SUM(o.total_amount) gmv,
        SUM(CASE WHEN o.status NOT IN ${NON_FULFILLMENT_SQL_LIST} THEN o.total_amount ELSE 0 END) active_gmv,
        SUM(CASE WHEN o.status NOT IN ${NON_FULFILLMENT_SQL_LIST} THEN 1 ELSE 0 END) sold_orders,
        ${finance.aggregates} ${fromSql} GROUP BY day_bucket ORDER BY day_bucket ASC`).bind(...binds).all())?.results ?? [];
      const timeSeries = tsRows.map((r:any) => ({ date: formatVnDate(Number(r.day_bucket)*DAY_MS-VIETNAM_UTC_OFFSET_MS), orders:Number(r.orders), soldOrdersCount:Number(r.sold_orders ?? 0), gmv:Number(r.gmv ?? 0), activeGmv:Number(r.active_gmv ?? 0), profit:financialCoverage(r,Number(r.orders)).netProfit, ...financialCoverage(r, Number(r.orders)) }));
      const chRows = scopeSql.empty ? [] : (await db.prepare(`SELECT o.channel, COUNT(o.id) orders, SUM(o.total_amount) gmv,
        SUM(CASE WHEN o.status NOT IN ${NON_FULFILLMENT_SQL_LIST} THEN o.total_amount ELSE 0 END) active_gmv,
        SUM(CASE WHEN o.status NOT IN ${NON_FULFILLMENT_SQL_LIST} THEN 1 ELSE 0 END) sold_orders,
        ${finance.aggregates} ${fromSql} GROUP BY o.channel ORDER BY gmv DESC`).bind(...binds).all())?.results ?? [];
      const byChannel = chRows.map((r:any) => {
        const chName = String(r.channel ?? 'unknown');
        const catCh = catalogSummary.byChannelCatalog[chName] ?? {
          catalogCogsSubtotal: null,
          catalogCogsCount: 0,
          combinedIncomeSubtotal: null,
          combinedIncomeCount: 0,
          estimatedNetProfitSubtotal: null,
          estimatedNetProfitCount: 0,
        };
        return { channel: chName, orders: Number(r.orders), soldOrdersCount: Number(r.sold_orders ?? 0), gmv: Number(r.gmv ?? 0), activeGmv: Number(r.active_gmv ?? 0), ...financialCoverage(r, Number(r.orders)), ...catCh };
      });
      return {range,...summary,timeSeries,byChannel,summary,channels:byChannel,timeline:timeSeries};
    });
  }

  /** Paginated per-order finance list for drill-down UI (read-only). */
  async getOrderSettlementsList(db: any, params: OrderSettlementsListParams = { scopeShopIds: null }): Promise<any> {
    const tab = normalizeSettlementTab(params.tab);
    const range = resolveVietnamRange(params, params.now);
    const scopeSql = buildScopeSql('o', params);
    const limit = Math.min(50, Math.max(1, Number.isInteger(params.limit) ? Number(params.limit) : 25));
    const offset = Math.max(0, Number.isInteger(params.offset) ? Number(params.offset) : 0);
    const search = typeof params.search === 'string' ? params.search.trim().slice(0, 64) : '';
    const cacheKey = this.buildReportCacheKey('order_settlements', range, params, `${tab}:${limit}:${offset}:${search}`);

    return this.cachedReport(cacheKey, async () => {
      if (scopeSql.empty) {
        return { range, tab, total: 0, limit, offset, hasMore: false, nextOffset: null, items: [] };
      }
      const sourceProjection = await hasSourceProjection(db);
      if (!sourceProjection) {
        return {
          range, tab, total: 0, limit, offset, hasMore: false, nextOffset: null,
          migrationWarning: 'MIGRATION_0017_REQUIRED',
          items: [],
        };
      }
      const finance = financeReportSql(sourceProjection);
      const where = ['o.created_at >= ?', 'o.created_at < ?', ...scopeSql.clauses, ...settlementPredicates(tab, sourceProjection)];
      const binds: unknown[] = [range.fromEpochMs, range.toEpochMsExclusive, ...scopeSql.binds];
      if (search) {
        where.push('UPPER(o.order_sn) LIKE ?');
        binds.push(`%${search.toUpperCase()}%`);
      }
      const fromSql = `FROM orders o ${finance.join} WHERE ${where.join(' AND ')}`;
      const countRow = await db.prepare(`SELECT COUNT(o.id) AS total ${fromSql}`).bind(...binds).first();
      const total = Number(countRow?.total ?? 0);
      const rows = (
        await db
          .prepare(
            `SELECT o.id, o.order_sn, o.shop_id, o.channel, o.status, o.created_at, o.total_amount,
                    CASE WHEN ${SOURCE_INCOME_ROW} THEN f.actual_income_vnd END AS actual_income_vnd,
                    f.finance_event_at,
                    f.source_total_fees_vnd, f.source_tax_withheld_vnd, f.source_shipping_vnd,
                    f.source_shop_voucher_vnd, f.source_platform_voucher_vnd,
                    b.amount_vnd AS buyer_paid_vnd,
                    CASE WHEN NOT COALESCE(${SOURCE_INCOME_ROW},0) AND o.status NOT IN ('CANCELLED','CANCELED','IN_CANCEL','RETURNED','REFUNDED') THEN e.amount_vnd END AS est_income_vnd,
                    CASE WHEN ${COST_VALID_ROW} THEN fc.total_cost_vnd END AS snapshot_cogs_vnd,
                    x.amount_vnd AS ops_vnd
               ${fromSql}
               ORDER BY o.created_at DESC
               LIMIT ? OFFSET ?`
          )
          .bind(...binds, limit, offset)
          .all()
      )?.results ?? [];

      const cogsSummary = await this.computeCatalogCogsSummary(db, rows);
      const items = rows.map((r: any) => {
        const status = String(r.status || '').toUpperCase();
        const actualIncome = numberOrNull(r.actual_income_vnd);
        const estimatedIncome = !NON_FULFILLMENT_STATUSES.has(status) ? numberOrNull(r.est_income_vnd) : null;
        const cogsEntry = cogsSummary.byOrderKey.get(`${r.channel}:${r.shop_id}:${r.order_sn}`);
        const catalogCogs = cogsEntry?.cogsVnd ?? null;
        const effectiveIncome = actualIncome !== null ? actualIncome : estimatedIncome;
        const estimatedProfit = effectiveIncome !== null && catalogCogs !== null ? effectiveIncome - catalogCogs - (numberOrNull(r.ops_vnd) ?? 0) : null;
        let settlementState: 'CANCELLED' | 'SETTLED' | 'ESTIMATED' | 'PENDING' = 'PENDING';
        if (NON_FULFILLMENT_STATUSES.has(status)) settlementState = 'CANCELLED';
        else if (actualIncome !== null) settlementState = 'SETTLED';
        else if (estimatedIncome !== null) settlementState = 'ESTIMATED';

        return {
          orderSn: String(r.order_sn || ''),
          shopId: String(r.shop_id || ''),
          channel: String(r.channel || ''),
          status,
          createdAt: Number(r.created_at || 0),
          gmv: numberOrNull(r.total_amount),
          actualIncome,
          estimatedIncome,
          buyerPaid: numberOrNull(r.buyer_paid_vnd),
          totalFees: actualIncome !== null ? numberOrNull(r.source_total_fees_vnd) : null,
          taxWithheld: actualIncome !== null ? numberOrNull(r.source_tax_withheld_vnd) : null,
          shipping: actualIncome !== null ? numberOrNull(r.source_shipping_vnd) : null,
          shopVoucher: actualIncome !== null ? numberOrNull(r.source_shop_voucher_vnd) : null,
          platformVoucher: actualIncome !== null ? numberOrNull(r.source_platform_voucher_vnd) : null,
          catalogCogs,
          cogsSource: cogsEntry?.source ?? 'MISSING',
          estimatedProfit,
          settlementState,
          financeEventAt: actualIncome !== null && r.finance_event_at ? Number(r.finance_event_at) : null,
        };
      });

      const hasMore = offset + items.length < total;
      return {
        range,
        tab,
        total,
        limit,
        offset,
        hasMore,
        nextOffset: hasMore ? offset + items.length : null,
        items,
      };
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
    const row = await db.prepare(`SELECT o.id order_id,o.channel,o.shop_id,o.order_sn,o.created_at,o.total_amount,o.status,
      f.actual_income_vnd,f.finance_revision,f.finance_event_at,f.source_ref est_breakdown_ref,${columns.map(c=>'f.'+c).join(',')},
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
    const statusUpper = String(row.status || '').toUpperCase();
    const isCancelledOrReturned = NON_FULFILLMENT_STATUSES.has(statusUpper);
    const details = Object.fromEntries(SOURCE_DETAIL_ENTRIES.map(([key,c])=>[key,sourceManaged?numberOrNull(row['source_'+c+'_vnd']):null]));
    const estimatedDetails = !sourceManaged && !isCancelledOrReturned ? parseEstimatedBreakdownRef(row.est_breakdown_ref) : null;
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
    const parsedFulfillmentComponents = row.cost_ref && row.cost_components
      ? (() => { try { const p = JSON.parse(row.cost_components); return Array.isArray(p) ? p : []; } catch { return []; } })()
      : [];
    let catalogCogs: {
      amountVnd: number | null;
      source: 'FULFILLMENT_SNAPSHOT' | 'CATALOG' | 'MISSING';
      components: ReadonlyArray<CatalogCogsComponent | any>;
    } = { amountVnd: null, source: 'MISSING', components: [] };
    if (cogs !== null) {
      catalogCogs = {
        amountVnd: cogs,
        source: 'FULFILLMENT_SNAPSHOT',
        components: parsedFulfillmentComponents,
      };
    } else if (!isCancelledOrReturned && row.order_id) {
      const singleSummary = await this.computeCatalogCogsSummary(db, [{
        id: String(row.order_id),
        channel: String(row.channel),
        shop_id: String(row.shop_id),
        order_sn: String(row.order_sn),
        status: statusUpper,
        actual_income_vnd: actual,
        est_income_vnd: estimate,
        snapshot_cogs_vnd: null,
        ops_vnd: ops,
      }]);
      const entry = singleSummary.byOrderKey.get(`${row.channel}:${row.shop_id}:${row.order_sn}`);
      if (entry && entry.cogsVnd !== null && entry.source === 'CATALOG') {
        catalogCogs = {
          amountVnd: entry.cogsVnd,
          source: 'CATALOG',
          components: entry.components ?? [],
        };
      }
    }
    let configuredOperatingCost: {
      packagingPerOrderVnd: number;
      handlingPerOrderVnd: number;
      totalPerOrderVnd: number;
    } | null = null;
    if (!isCancelledOrReturned) {
      const opCfg = await this.getOperatingCostConfig(db);
      const totalPerOrderVnd = opCfg.packagingPerOrderVnd + opCfg.handlingPerOrderVnd;
      if (totalPerOrderVnd > 0) {
        configuredOperatingCost = {
          packagingPerOrderVnd: opCfg.packagingPerOrderVnd,
          handlingPerOrderVnd: opCfg.handlingPerOrderVnd,
          totalPerOrderVnd,
        };
      }
    }
    const effectiveCogs = cogs ?? catalogCogs.amountVnd;
    const effectiveOperatingCost = ops ?? configuredOperatingCost?.totalPerOrderVnd ?? null;
    const effectiveIncome = actual ?? estimate;
    const effectiveEstimatedProfit =
      effectiveIncome !== null && effectiveCogs !== null &&
      Number.isSafeInteger(effectiveIncome - effectiveCogs - (effectiveOperatingCost ?? 0))
        ? effectiveIncome - effectiveCogs - (effectiveOperatingCost ?? 0)
        : null;
    return {channel:input.channel,shopId:input.shopId,orderSn:input.orderSn,orderCreatedAt:Number(row.created_at),
      orderStatus:row.status,orderGmv:numberOrNull(row.total_amount),gmvSourceStatus:'ORDER_GMV_UNRECONCILED',
      actualIncome:sourceManaged?numberOrNull(row.actual_income_vnd):null,
      incomeProvenance:sourceManaged?'SOURCE_EVENT':'MISSING_SOURCE',revision,
      lastSettlementEventAt:sourceManaged?Number(row.finance_event_at):null,
      details,estimatedDetails,pureTotalFees:normalizePlatformOnlyTotalFees(sourceManaged?details:(estimatedDetails??details)).totalFees,feeSignConvention:'SIGNED_SELLER_VND',buyerPaid:numberOrNull(row.buyer_amount),
      estimatedIncome:!sourceManaged && !['CANCELLED','CANCELED','IN_CANCEL','RETURNED','REFUNDED'].includes(row.status)?numberOrNull(row.estimate_amount):null,
      buyerObservation:row.buyer_ref?{amountVnd:numberOrNull(row.buyer_amount),sourceRef:row.buyer_ref,observedAt:Number(row.buyer_at),revision:Number(row.buyer_revision)+1}:null,
      estimateObservation:row.estimate_ref?{amountVnd:numberOrNull(row.estimate_amount),sourceRef:row.estimate_ref,observedAt:Number(row.estimate_at),revision:Number(row.estimate_revision)+1}:null,
      cogsSnapshot:cogs,operatingCosts:ops,netProfit:profit(actual),estimatedProfit:profit(estimate),
      catalogCogs,configuredOperatingCost,effectiveCogs,effectiveOperatingCost,effectiveEstimatedProfit,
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
        SUM(CASE WHEN o.status NOT IN ${NON_FULFILLMENT_SQL_LIST} THEN o.total_amount ELSE 0 END) active_gmv,
        SUM(CASE WHEN o.status IN ${NON_FULFILLMENT_SQL_LIST} THEN o.total_amount ELSE 0 END) cancelled_gmv,
        SUM(CASE WHEN o.status NOT IN ${NON_FULFILLMENT_SQL_LIST} THEN 1 ELSE 0 END) sold_orders,
        SUM(CASE WHEN o.status IN ${NON_FULFILLMENT_SQL_LIST} THEN 1 ELSE 0 END) cancelled_orders,
        SUM(CASE WHEN o.total_amount IS NULL OR o.total_amount=0 THEN 1 ELSE 0 END) missing_price_count,
        ${finance.aggregates}, ${finance.detailAggregates} FROM orders o ${finance.join} WHERE ${where.join(' AND ')}`).bind(range.fromEpochMs,range.toEpochMsExclusive,...scopeSql.binds).first();
      const totalOrders = Number(agg?.total_orders ?? 0);
      const money = financialCoverage(agg,totalOrders);
      const sourceBreakdown = sourceBreakdownCoverage(agg,totalOrders);
      const verifiedCount = money.coverage.sourceIncomeCount;
      const unverified = scopeSql.empty ? null : await db.prepare(`SELECT COUNT(o.id) cnt FROM orders o WHERE ${['o.created_at <= 0', ...scopeSql.clauses].join(' AND ')}`).bind(...scopeSql.binds).first();
      const cohortRows = sourceProjection && totalOrders > 0
        ? (await db.prepare(`SELECT o.id, o.channel, o.shop_id, o.order_sn, o.status,
            CASE WHEN ${SOURCE_INCOME_ROW} THEN f.actual_income_vnd END AS actual_income_vnd,
            CASE WHEN NOT COALESCE(${SOURCE_INCOME_ROW},0) AND o.status NOT IN ('CANCELLED','CANCELED','IN_CANCEL','RETURNED','REFUNDED') THEN e.amount_vnd END AS est_income_vnd,
            CASE WHEN ${COST_VALID_ROW} THEN fc.total_cost_vnd END AS snapshot_cogs_vnd,
            x.amount_vnd AS ops_vnd,
            f.source_ref AS est_breakdown_ref
            FROM orders o ${finance.join} WHERE ${where.join(' AND ')} ORDER BY o.created_at DESC LIMIT 2000`)
            .bind(range.fromEpochMs, range.toEpochMsExclusive, ...scopeSql.binds).all())?.results ?? []
        : [];
      const estAcc = Object.fromEntries(
        SOURCE_DETAIL_ENTRIES.map(([key]) => [key, { sum: 0, count: 0 }])
      ) as Record<SourceDetailField, { sum: number; count: number }>;
      let pureEstFeesSum = 0;
      let pureEstFeesCount = 0;
      for (const r of cohortRows) {
        const st = String(r.status || '').toUpperCase();
        const isSettledRow = numberOrNull(r.actual_income_vnd) !== null;
        if (isSettledRow || NON_FULFILLMENT_STATUSES.has(st)) continue;
        const parsedEst = parseEstimatedBreakdownRef(r.est_breakdown_ref);
        if (!parsedEst) continue;
        const pureEstFee = normalizePlatformOnlyTotalFees(parsedEst).totalFees;
        if (pureEstFee !== null && Number.isSafeInteger(pureEstFee)) {
          pureEstFeesSum += pureEstFee;
          pureEstFeesCount += 1;
        }
        for (const [key] of SOURCE_DETAIL_ENTRIES) {
          const val = parsedEst[key];
          if (val !== null && val !== undefined && Number.isSafeInteger(val)) {
            estAcc[key].sum += val;
            estAcc[key].count += 1;
          }
        }
      }
      const pureSettledFeesOrders = Number(agg?.pure_source_fees_count ?? 0);
      const pureSettledFeesSubtotal = pureSettledFeesOrders > 0 ? numberOrNull(agg?.pure_source_fees_subtotal) : null;
      const pureEstFeesSubtotal = pureEstFeesCount > 0 ? pureEstFeesSum : null;
      const pureTotalKnown = pureSettledFeesOrders + pureEstFeesCount;
      const purePlatformFees = {
        subtotal: pureTotalKnown > 0 ? (pureSettledFeesSubtotal ?? 0) + (pureEstFeesSubtotal ?? 0) : null,
        knownOrders: pureTotalKnown,
        settledSubtotal: pureSettledFeesSubtotal,
        settledOrders: pureSettledFeesOrders,
        estimatedSubtotal: pureEstFeesSubtotal,
        estimatedOrders: pureEstFeesCount,
        missingOrders: Math.max(0, totalOrders - pureTotalKnown),
      };
      const estimatedBreakdown = Object.fromEntries(
        SOURCE_DETAIL_ENTRIES.map(([key]) => {
          const { sum, count } = estAcc[key];
          return [
            key,
            {
              subtotal: count > 0 ? sum : null,
              knownOrders: count,
              missingOrders: Math.max(0, totalOrders - count),
            },
          ];
        })
      ) as Record<SourceDetailField, { subtotal: number | null; knownOrders: number; missingOrders: number }>;
      const combinedBreakdown = Object.fromEntries(
        SOURCE_DETAIL_ENTRIES.map(([key]) => {
          const sbEntry = sourceBreakdown[key];
          const ebEntry = estimatedBreakdown[key];
          const settledOrders = sbEntry?.knownOrders ?? 0;
          const estimatedOrders = ebEntry?.knownOrders ?? 0;
          const knownOrders = settledOrders + estimatedOrders;
          const subtotal = knownOrders > 0 ? (sbEntry?.subtotal ?? 0) + (ebEntry?.subtotal ?? 0) : null;
          return [
            key,
            {
              subtotal,
              knownOrders,
              settledOrders,
              estimatedOrders,
              missingOrders: Math.max(0, totalOrders - knownOrders),
            },
          ];
        })
      ) as Record<
        SourceDetailField,
        { subtotal: number | null; knownOrders: number; settledOrders: number; estimatedOrders: number; missingOrders: number }
      >;
      const catalogSummary = await this.computeCatalogCogsSummary(db, cohortRows);
      const lastAutoSyncAt = sourceProjection ? await this.readLastAutoSyncAt(db) : null;
      const opsOverlay = await this.buildOperatingCostOverlay(
        db,
        scopeSql.empty,
        range,
        catalogSummary.activeNonCancelledOrdersCount,
        tab,
        money.operatingCostsSubtotal,
        catalogSummary.estimatedNetProfitSubtotal
      );
      return {
        range,tab,totalOrders,gmvAmount:Number(agg?.gmv_amount ?? 0),
        activeGmv: Number(agg?.active_gmv ?? 0),
        cancelledGmv: Number(agg?.cancelled_gmv ?? 0),
        soldOrdersCount: Number(agg?.sold_orders ?? 0),
        cancelledOrders: Number(agg?.cancelled_orders ?? 0),
        purePlatformFees,
        ...Object.fromEntries(SOURCE_DETAIL_ENTRIES.map(([key])=>[key,sourceBreakdown[key].amount])),
        sourceBreakdown, estimatedBreakdown, combinedBreakdown, feeSignConvention:'SIGNED_SELLER_VND',
        feeProvenance: sourceBreakdown.totalFees.knownOrders>0 ? (sourceBreakdown.totalFees.missingOrders===0?'SOURCE_EVENT':'PARTIAL_SOURCE_EVENT') : 'MISSING_SOURCE_FEE_BREAKDOWN',
        ...money,
        catalogCogsSubtotal: catalogSummary.catalogCogsSubtotal,
        catalogCogsCount: catalogSummary.catalogCogsCount,
        activeNonCancelledOrdersCount: catalogSummary.activeNonCancelledOrdersCount,
        missingCatalogCogsCount: catalogSummary.missingCatalogCogsCount,
        combinedIncomeSubtotal: catalogSummary.combinedIncomeSubtotal,
        combinedIncomeCount: catalogSummary.combinedIncomeCount,
        estimatedNetProfitSubtotal: opsOverlay.estimatedNetProfitSubtotal,
        estimatedNetProfitCount: catalogSummary.estimatedNetProfitCount,
        estimatedNetProfitMissingCogsIncomeSubtotal: catalogSummary.missingCogsIncomeSubtotal,
        estimatedNetProfitMissingCogsCount: catalogSummary.missingCogsIncomeCount,
        configuredOperatingCosts: opsOverlay.configuredOperatingCosts,
        configuredOperatingCostsSubtotal: opsOverlay.configuredOperatingCostsSubtotal,
        effectiveOperatingCostsSubtotal: opsOverlay.effectiveOperatingCostsSubtotal,
        lastAutoSyncAt,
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
      const scopeWhere = scopeSql.clauses.length > 0 ? ` AND ${scopeSql.clauses.join(' AND ')}` : '';
      const filterBinds: any[] = [range.fromEpochMs, range.toEpochMsExclusive, ...allowedStatuses, ...scopeSql.binds];
      const useOrderSnFallback = await hasOrderItemsOrderSnIndex(db);

      // Materialized date-scoped CTE keeps SQLite on idx_orders_created_amount / idx_orders_shop_created_amount
      // instead of scanning historical DELIVERED orders via idx_orders_status_updated.
      // When idx_order_items_order_sn is absent (production no-0007 schema where order_items.order_id is NOT NULL),
      // avoid the fallback branch so SQLite never builds an AUTOMATIC PARTIAL COVERING INDEX across all order_items.
      const query = useOrderSnFallback
        ? `
        WITH scoped_orders AS MATERIALIZED (
          SELECT o.id, o.order_sn
          FROM orders o
          WHERE o.created_at >= ?
            AND o.created_at < ?
            AND (+o.status) IN (${statusPlaceholders})${scopeWhere}
        )
        SELECT
          sku,
          item_name,
          SUM(quantity) as total_qty,
          SUM(price * quantity) as total_gmv
        FROM (
          SELECT oi.sku AS sku, oi.item_name AS item_name, oi.quantity AS quantity, oi.price AS price
          FROM scoped_orders o
          CROSS JOIN order_items oi ON oi.order_id = o.id
          UNION ALL
          SELECT oi.sku AS sku, oi.item_name AS item_name, oi.quantity AS quantity, oi.price AS price
          FROM scoped_orders o
          CROSS JOIN order_items oi ON oi.order_sn = o.order_sn
          WHERE (
            oi.order_id IS NULL
            OR oi.order_id = ''
            OR (oi.order_id != o.id AND NOT EXISTS (SELECT 1 FROM orders o_owner WHERE o_owner.id = oi.order_id))
          )
        ) matched_items
        GROUP BY sku, item_name
        ORDER BY total_qty DESC
        LIMIT ?;
      `
        : `
        WITH scoped_orders AS MATERIALIZED (
          SELECT o.id, o.order_sn
          FROM orders o
          WHERE o.created_at >= ?
            AND o.created_at < ?
            AND (+o.status) IN (${statusPlaceholders})${scopeWhere}
        )
        SELECT
          oi.sku AS sku,
          oi.item_name AS item_name,
          SUM(oi.quantity) as total_qty,
          SUM(oi.price * oi.quantity) as total_gmv
        FROM scoped_orders o
        CROSS JOIN order_items oi ON oi.order_id = o.id
        GROUP BY oi.sku, oi.item_name
        ORDER BY total_qty DESC
        LIMIT ?;
      `;
      const binds: any[] = [...filterBinds, limit];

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

  /**
   * Stores pre-settlement 14-field estimated breakdown on unsettled order_financials rows (`finance_revision = 0` only).
   * Preserves all 0017 triggers: never touches `actual_income_vnd`, `finance_revision`, `finance_event_at`, or `source_*_vnd`.
   */
  async recordEstimatedOrderBreakdown(db: any, input: {
    channel: 'shopee' | 'lazada' | 'tiktok';
    shopId: string;
    orderSn: string;
    estimatedIncomeVnd: number | null;
    details: SourceSettlementDetails;
    observedAt: number;
    scopeShopIds: readonly string[];
  }): Promise<{ updated: boolean }> {
    const id = (v: unknown, max: number) => typeof v === 'string' && v.length > 0 && v.length <= max && /^[A-Za-z0-9._:/-]+$/.test(v);
    if (!['shopee', 'lazada', 'tiktok'].includes(input.channel) || !id(input.shopId, 128) || !id(input.orderSn, 128) ||
        !Number.isSafeInteger(input.observedAt) || input.observedAt <= 0 ||
        (input.estimatedIncomeVnd !== null && !Number.isSafeInteger(input.estimatedIncomeVnd))) {
      throw new AnalyticsError('INVALID_FINANCE_ESTIMATE_BREAKDOWN', 400, 'Invalid estimated finance breakdown.');
    }
    if (!Array.isArray(input.scopeShopIds) || !input.scopeShopIds.includes(input.shopId)) {
      throw new AnalyticsError('SHOP_ACCESS_DENIED', 403, 'Exact shop scope is required.');
    }
    normalizeSourceDetails(input.details, undefined);
    const sourceRef = serializeEstimatedBreakdownRef(input.details);
    if (!sourceRef) {
      return { updated: false };
    }
    if (!await hasSourceProjection(db)) {
      throw new AnalyticsError('MIGRATION_0017_REQUIRED', 503, 'Finance source events require migration 0017.');
    }
    const existing = await db
      .prepare('SELECT channel, finance_revision, actual_income_vnd FROM order_financials WHERE shop_id = ? AND order_sn = ? LIMIT 1')
      .bind(input.shopId, input.orderSn)
      .first<{ channel?: string; finance_revision?: number; actual_income_vnd?: number | null }>();
    if (existing) {
      if (
        existing.channel !== input.channel ||
        Number(existing.finance_revision ?? 0) > 0 ||
        (existing.actual_income_vnd !== null && existing.actual_income_vnd !== undefined)
      ) {
        return { updated: false };
      }
    }
    const numOrZero = (v: number | null | undefined): number =>
      typeof v === 'number' && Number.isSafeInteger(v) ? v : 0;
    const d = input.details;
    const netPayoutVal = input.estimatedIncomeVnd;
    let res: any;
    if (existing) {
      res = await db
        .prepare(
          `UPDATE order_financials
             SET settlement_status = 'ESTIMATED',
                 product_discount = ?,
                 shop_voucher = ?,
                 tax_withheld = ?,
                 fixed_fee = ?,
                 service_fee = ?,
                 payment_fee = ?,
                 affiliate_fee = ?,
                 other_fees = ?,
                 net_payout = COALESCE(?, net_payout),
                 source_ref = ?,
                 updated_at = ?
           WHERE shop_id = ? AND order_sn = ? AND channel = ?
             AND finance_revision = 0 AND actual_income_vnd IS NULL`
        )
        .bind(
          numOrZero(d.productDiscount),
          numOrZero(d.shopVoucher),
          numOrZero(d.taxWithheld),
          numOrZero(d.fixedFee),
          numOrZero(d.serviceFee),
          numOrZero(d.paymentFee),
          numOrZero(d.affiliateFee),
          numOrZero(d.otherFees),
          netPayoutVal,
          sourceRef,
          input.observedAt,
          input.shopId,
          input.orderSn,
          input.channel
        )
        .run();
    } else {
      const orderRow = await db
        .prepare("SELECT total_amount FROM orders WHERE channel = ? AND shop_id = ? AND order_sn = ? AND currency = 'VND' LIMIT 1")
        .bind(input.channel, input.shopId, input.orderSn)
        .first<{ total_amount?: number | null }>();
      if (!orderRow) {
        return { updated: false };
      }
      res = await db
        .prepare(
          `INSERT INTO order_financials (
             order_sn, shop_id, channel, settlement_status, gmv_amount,
             product_discount, shop_voucher, tax_withheld, fixed_fee,
             service_fee, payment_fee, affiliate_fee, other_fees,
             net_payout, source_ref, updated_at
           ) VALUES (?, ?, ?, 'ESTIMATED', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(shop_id, order_sn) DO UPDATE SET
             settlement_status = 'ESTIMATED',
             product_discount = excluded.product_discount,
             shop_voucher = excluded.shop_voucher,
             tax_withheld = excluded.tax_withheld,
             fixed_fee = excluded.fixed_fee,
             service_fee = excluded.service_fee,
             payment_fee = excluded.payment_fee,
             affiliate_fee = excluded.affiliate_fee,
             other_fees = excluded.other_fees,
             net_payout = COALESCE(excluded.net_payout, order_financials.net_payout),
             source_ref = excluded.source_ref,
             updated_at = excluded.updated_at
           WHERE order_financials.channel = excluded.channel
             AND order_financials.finance_revision = 0
             AND order_financials.actual_income_vnd IS NULL`
        )
        .bind(
          input.orderSn,
          input.shopId,
          input.channel,
          Number(orderRow.total_amount ?? 0),
          numOrZero(d.productDiscount),
          numOrZero(d.shopVoucher),
          numOrZero(d.taxWithheld),
          numOrZero(d.fixedFee),
          numOrZero(d.serviceFee),
          numOrZero(d.paymentFee),
          numOrZero(d.affiliateFee),
          numOrZero(d.otherFees),
          netPayoutVal,
          sourceRef,
          input.observedAt
        )
        .run();
    }
    this.invalidateCache(input.shopId);
    return { updated: Number(res?.meta?.changes ?? 0) >= 1 };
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
