/**
 * Canonical Order + Finance + Warehouse Read-Model Service (Slice C1 — Core-First Guard)
 * Authoritative owner of order classification, server-side bucket filtering/counts,
 * 3-tier Finance Core projection (buyer paid, net income, pure platform fees),
 * shipping speed / print / pick read states, and external seller center URLs.
 */

import {
  normalizePlatformOnlyTotalFees,
  parseEstimatedBreakdownRef,
} from '../analytics/analytics.service.ts';
import {
  inspectOrdersMetadataColumns,
  isGenuineCarrierTracking,
  type OrdersMetadataColumnsState,
} from './order-metadata.util.ts';
import {
  buildOrderReadCacheScopePrefix,
  getOrderReadCacheMutationEpoch,
} from './order-read-cache.util.ts';

export type OrderMainBucket =
  | 'UNPAID'
  | 'READY_TO_SHIP'
  | 'SHIPPING'
  | 'DELIVERED'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'RETURN';

export type OrderSubBucket = 'UNPAID' | 'PENDING_ARRANGE' | 'PROCESSED' | 'PACKED';
export type OrderShippingSpeed = 'EXPRESS' | 'FAST_24H' | 'STANDARD';
export type OrderPrintState = 'printed' | 'unprinted';
export type OrderPickState = 'UNASSIGNED' | 'PICKING' | 'COMPLETED';
export type OrderSortMode =
  | 'updated_desc'
  | 'updated_asc'
  | 'created_desc'
  | 'created_asc'
  | 'deadline_asc'
  | 'amount_desc'
  | 'amount_asc';

export interface OrderFeeBreakdown {
  readonly fixedFee: number | null;
  readonly serviceFee: number | null;
  readonly paymentFee: number | null;
  readonly affiliateFee: number | null;
  readonly otherFees: number | null;
  readonly shopVoucher: number | null;
  readonly platformVoucher: number | null;
  readonly shipping: number | null;
  readonly taxWithheld: number | null;
  readonly refund: number | null;
}

export interface OrderFinanceSummary {
  readonly buyer_paid_vnd: number | null;
  readonly payment_method_label: string;
  readonly settlement_status: 'VERIFIED_SETTLED' | 'ESTIMATED' | 'PENDING' | 'CANCELLED' | 'MISSING';
  readonly net_income_vnd: number | null;
  readonly pure_platform_fees_vnd: number | null;
  readonly fee_rate_pct: number | null;
  readonly fee_breakdown: OrderFeeBreakdown | null;
}

export interface OrderPickSummary {
  readonly pick_state: OrderPickState;
  readonly batch_code: string | null;
}

export interface OrderOmsReadModel {
  readonly main_bucket: OrderMainBucket;
  readonly sub_bucket: OrderSubBucket | null;
  readonly display_status_vi: string;
  readonly warehouse_status_vi: string;
  readonly shipping_speed: OrderShippingSpeed;
  readonly label_state: 'PRINTED' | 'UNPRINTED';
  readonly print_count: number;
  readonly printed_at: number | null;
  readonly unprinted_shipping_warning: boolean;
  readonly seller_center_url: string;
  readonly actions: {
    readonly can_arrange: boolean;
    readonly can_print: boolean;
    readonly can_confirm_packed: boolean;
    readonly can_handover: boolean;
  };
}

export interface OrderBucketCountsSnapshot {
  readonly all: number;
  readonly unpaid: number;
  readonly readyToShip: number;
  readonly shipping: number;
  readonly delivered: number;
  readonly completed: number;
  readonly cancelled: number;
  readonly returned: number;
  readonly subUnpaid: number;
  readonly subPendingArrange: number;
  readonly subProcessed: number;
  readonly subPacked: number;
  readonly expressReady: number;
  readonly unprintedShipping: number;
  readonly returnsInTransit: number;
  readonly returnsActionable: number;
}

const ARRANGED_WAREHOUSE_STATUS_SET = new Set([
  'CHO_IN_DON',
  'DA_IN_DON',
  'CHO_DONG_GOI',
  'DA_DONG_GOI',
  'CHO_GIAO_HANG',
  'DA_GIAO_HANG',
]);

const CANCELLED_STATUS_SET = new Set(['CANCELLED', 'CANCELED', 'IN_CANCEL']);
const RETURN_STATUS_SET = new Set([
  'RETURNED',
  'TO_RETURN',
  'REFUNDED',
  'REVERSE_ORDER',
  'REVERSE_REQUEST',
  'REVERSE_APPROVED',
  'FAILED_DELIVERY',
  'DELIVERY_FAILED',
]);
const SHIPPING_STATUS_SET = new Set(['SHIPPED', 'IN_TRANSIT', 'SHIPPING']);
const DELIVERED_STATUS_SET = new Set(['TO_CONFIRM_RECEIVE', 'DELIVERED']);
const COMPLETED_STATUS_SET = new Set(['COMPLETED']);
const READY_TO_SHIP_STATUS_SET = new Set(['READY_TO_SHIP', 'PROCESSED', 'RETRY_SHIP']);

const BUCKET_COUNT_CACHE_TTL_MS = 15_000;
const PICK_INDEX_CACHE_TTL_MS = 15_000;

const bucketCountsCacheByDb = new WeakMap<
  object,
  Map<string, { readonly epoch: number; readonly expiresAt: number; readonly value: OrderBucketCountsSnapshot }>
>();
const pickIndexCacheByDb = new WeakMap<
  object,
  {
    readonly epoch: number;
    readonly expiresAt: number;
    readonly map: Map<string, { readonly pick_state: OrderPickState; readonly batch_code: string }>;
  }
>();

function numberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function resolveShippingSpeed(carrier: unknown): OrderShippingSpeed {
  const c = String(carrier || '').toLowerCase();
  if (/hoa\s*toc|hỏa\s*tốc|instant|grab|ahamove|be\s*delivery|xanh\s*sm|spx\s*instant/i.test(c)) {
    return 'EXPRESS';
  }
  if (/trong\s*ngay|trong\s*ngày|\b24h\b|\bnhanh\b/i.test(c)) {
    return 'FAST_24H';
  }
  return 'STANDARD';
}

export function buildSellerCenterOrderUrl(channel: unknown, orderSn: unknown): string {
  const ch = String(channel || '').trim().toLowerCase();
  const sn = encodeURIComponent(String(orderSn || '').trim());
  if (ch === 'shopee') {
    return 'https://banhang.shopee.vn/portal/sale/order';
  }
  if (ch === 'tiktok') {
    return `https://seller-vn.tiktok.com/order/detail?order_no=${sn}`;
  }
  if (ch === 'lazada') {
    return `https://sellercenter.lazada.vn/apps/order/detail?tradeOrderId=${sn}`;
  }
  return '#';
}

function resolveWarehouseStatusLabelVi(wh: string): string {
  switch (wh) {
    case 'CHO_XAC_NHAN':
      return 'Chưa xử lý';
    case 'CHO_IN_DON':
      return 'Chờ in đơn';
    case 'DA_IN_DON':
      return 'Đã in đơn';
    case 'CHO_DONG_GOI':
      return 'Chờ đóng gói';
    case 'DA_DONG_GOI':
      return 'Đã đóng gói';
    case 'CHO_GIAO_HANG':
      return 'Chờ bàn giao';
    case 'DA_GIAO_HANG':
      return 'Đang vận chuyển';
    case 'KHIEU_NAI':
      return 'Đang hoàn / Khiếu nại';
    default:
      return 'Đang xử lý';
  }
}

export function classifyOrderCoreBucket(order: {
  readonly status?: string | null;
  readonly warehouse_status?: string | null;
  readonly tracking_number?: string | null;
  readonly order_sn?: string | null;
  readonly channel?: string | null;
  readonly shipping_carrier?: string | null;
  readonly payment_status?: string | null;
  readonly print_count?: number | null;
  readonly printed_at?: number | null;
}): OrderOmsReadModel {
  const st = String(order.status || 'READY_TO_SHIP').trim().toUpperCase();
  const wh = String(order.warehouse_status || 'CHO_XAC_NHAN').trim().toUpperCase();
  const paySt = String(order.payment_status || '').trim().toUpperCase();
  const hasGenuineTracking = isGenuineCarrierTracking(order.tracking_number, order.order_sn);
  const printCount = Math.max(0, Number(order.print_count ?? 0) || 0);
  const printedAt = numberOrNull(order.printed_at);
  const isPrinted = printCount > 0 || (printedAt !== null && printedAt > 0);
  const shippingSpeed = resolveShippingSpeed(order.shipping_carrier);

  let mainBucket: OrderMainBucket = 'READY_TO_SHIP';
  let subBucket: OrderSubBucket | null = null;
  let displayStatusVi = 'Chờ lấy hàng';

  if (RETURN_STATUS_SET.has(st)) {
    mainBucket = 'RETURN';
    displayStatusVi = 'Trả hàng / Hoàn tiền';
  } else if (CANCELLED_STATUS_SET.has(st)) {
    mainBucket = 'CANCELLED';
    displayStatusVi = 'Đã hủy';
  } else if (COMPLETED_STATUS_SET.has(st)) {
    mainBucket = 'COMPLETED';
    displayStatusVi = 'Hoàn thành';
  } else if (DELIVERED_STATUS_SET.has(st)) {
    mainBucket = 'DELIVERED';
    displayStatusVi = 'Đã giao';
  } else if (SHIPPING_STATUS_SET.has(st) || wh === 'DA_GIAO_HANG') {
    mainBucket = 'SHIPPING';
    displayStatusVi = 'Đang giao';
  } else if (st === 'UNPAID' || st === 'PENDING_PAYMENT' || st === 'WAITING_FOR_PAYMENT' || paySt === 'UNPAID') {
    mainBucket = 'UNPAID';
    subBucket = 'UNPAID';
    displayStatusVi = 'Chờ thanh toán';
  } else {
    mainBucket = 'READY_TO_SHIP';
    if (wh === 'DA_DONG_GOI' || wh === 'CHO_GIAO_HANG') {
      subBucket = 'PACKED';
      displayStatusVi = 'Đã đóng gói';
    } else if (
      st === 'PROCESSED' ||
      ARRANGED_WAREHOUSE_STATUS_SET.has(wh) ||
      hasGenuineTracking
    ) {
      subBucket = 'PROCESSED';
      displayStatusVi = 'Đã xử lý';
    } else {
      subBucket = 'PENDING_ARRANGE';
      displayStatusVi = 'Chưa xử lý';
    }
  }

  const canArrange = mainBucket === 'READY_TO_SHIP' && subBucket === 'PENDING_ARRANGE';
  const canConfirmPacked = mainBucket === 'READY_TO_SHIP' && subBucket === 'PROCESSED';
  const canPrint = mainBucket !== 'CANCELLED' && mainBucket !== 'UNPAID' && mainBucket !== 'RETURN';
  const canHandover = mainBucket === 'READY_TO_SHIP' && (subBucket === 'PACKED' || subBucket === 'PROCESSED');

  return {
    main_bucket: mainBucket,
    sub_bucket: subBucket,
    display_status_vi: displayStatusVi,
    warehouse_status_vi: resolveWarehouseStatusLabelVi(wh),
    shipping_speed: shippingSpeed,
    label_state: isPrinted ? 'PRINTED' : 'UNPRINTED',
    print_count: isPrinted && printCount === 0 ? 1 : printCount,
    printed_at: printedAt,
    unprinted_shipping_warning: mainBucket === 'SHIPPING' && !isPrinted,
    seller_center_url: buildSellerCenterOrderUrl(order.channel, order.order_sn),
    actions: {
      can_arrange: canArrange,
      can_print: canPrint,
      can_confirm_packed: canConfirmPacked,
      can_handover: canHandover,
    },
  };
}

function escapeSqlLikeTerm(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
}

export function buildGenuineTrackingSqlExpr(tableAlias = ''): string {
  const col = (name: string) => (tableAlias ? `${tableAlias}.${name}` : name);
  return `(
    ${col('tracking_number')} IS NOT NULL
    AND TRIM(${col('tracking_number')}) != ''
    AND UPPER(TRIM(${col('tracking_number')})) NOT IN ('N/A','NA','NONE','NULL','UNDEFINED','UNKNOWN','-','--','CHUA_CO_MVD','CHƯA CÓ MVĐ')
    AND UPPER(TRIM(${col('tracking_number')})) NOT GLOB 'OFG[A-Z0-9]*'
    AND UPPER(TRIM(${col('tracking_number')})) != ('SPX' || UPPER(TRIM(${col('order_sn')})))
  )`;
}

export function buildBucketPredicateSql(
  opts: {
    readonly mainBucket?: string;
    readonly subBucket?: string;
    readonly printState?: string;
    readonly shippingSpeed?: string;
    readonly skuSearch?: string;
  },
  schemaCols: OrdersMetadataColumnsState
): { readonly clauses: ReadonlyArray<string>; readonly binds: ReadonlyArray<unknown> } {
  const clauses: string[] = [];
  const binds: unknown[] = [];

  const payUnpaidExpr = schemaCols.hasPaymentStatus
    ? "status IN ('UNPAID','PENDING_PAYMENT','WAITING_FOR_PAYMENT') OR UPPER(COALESCE(payment_status,'')) = 'UNPAID'"
    : "status IN ('UNPAID','PENDING_PAYMENT','WAITING_FOR_PAYMENT')";
  const genuineTrackExpr = buildGenuineTrackingSqlExpr();

  const main = String(opts.mainBucket || '').trim().toUpperCase();
  if (main && main !== 'ALL') {
    switch (main) {
      case 'UNPAID':
        clauses.push(`(${payUnpaidExpr})`);
        break;
      case 'RETURN':
        clauses.push(
          "status IN ('RETURNED','TO_RETURN','REFUNDED','REVERSE_ORDER','REVERSE_REQUEST','REVERSE_APPROVED','FAILED_DELIVERY','DELIVERY_FAILED')"
        );
        break;
      case 'CANCELLED':
        clauses.push("status IN ('CANCELLED','CANCELED','IN_CANCEL')");
        break;
      case 'COMPLETED':
        clauses.push("status = 'COMPLETED'");
        break;
      case 'DELIVERED':
        clauses.push("status IN ('TO_CONFIRM_RECEIVE','DELIVERED')");
        break;
      case 'SHIPPING':
        clauses.push("(status IN ('SHIPPED','IN_TRANSIT','SHIPPING') OR warehouse_status = 'DA_GIAO_HANG')");
        clauses.push("status NOT IN ('CANCELLED','CANCELED','IN_CANCEL','COMPLETED','TO_CONFIRM_RECEIVE','DELIVERED','RETURNED','TO_RETURN','REFUNDED','REVERSE_ORDER','REVERSE_REQUEST','REVERSE_APPROVED','FAILED_DELIVERY','DELIVERY_FAILED')");
        break;
      case 'READY_TO_SHIP':
        clauses.push(
          "status NOT IN ('CANCELLED','CANCELED','IN_CANCEL','COMPLETED','TO_CONFIRM_RECEIVE','DELIVERED','SHIPPED','IN_TRANSIT','SHIPPING','RETURNED','TO_RETURN','REFUNDED','REVERSE_ORDER','REVERSE_REQUEST','REVERSE_APPROVED','FAILED_DELIVERY','DELIVERY_FAILED')"
        );
        clauses.push("warehouse_status != 'DA_GIAO_HANG'");
        break;
      default:
        break;
    }
  }

  const sub = String(opts.subBucket || '').trim().toUpperCase();
  if (sub && sub !== 'ALL') {
    if (sub === 'UNPAID') {
      clauses.push(`(${payUnpaidExpr})`);
    } else if (sub === 'PACKED') {
      clauses.push(`NOT (${payUnpaidExpr})`);
      clauses.push("warehouse_status IN ('DA_DONG_GOI','CHO_GIAO_HANG')");
    } else if (sub === 'PROCESSED') {
      clauses.push(`NOT (${payUnpaidExpr})`);
      clauses.push("warehouse_status NOT IN ('DA_DONG_GOI','CHO_GIAO_HANG')");
      clauses.push(
        `(status = 'PROCESSED' OR warehouse_status IN ('CHO_IN_DON','DA_IN_DON','CHO_DONG_GOI') OR ${genuineTrackExpr})`
      );
    } else if (sub === 'PENDING_ARRANGE') {
      clauses.push(`NOT (${payUnpaidExpr})`);
      clauses.push("warehouse_status NOT IN ('CHO_IN_DON','DA_IN_DON','CHO_DONG_GOI','DA_DONG_GOI','CHO_GIAO_HANG','DA_GIAO_HANG')");
      clauses.push("status != 'PROCESSED'");
      clauses.push(`NOT (${genuineTrackExpr})`);
    }
  }

  const printState = String(opts.printState || '').trim().toLowerCase();
  if (printState === 'printed' || printState === 'unprinted') {
    if (schemaCols.hasPrintCount && schemaCols.hasPrintedAt) {
      clauses.push(
        printState === 'printed'
          ? '(COALESCE(print_count, 0) > 0 OR COALESCE(printed_at, 0) > 0)'
          : '(COALESCE(print_count, 0) <= 0 AND COALESCE(printed_at, 0) <= 0)'
      );
    } else if (schemaCols.hasPrintCount) {
      clauses.push(printState === 'printed' ? 'COALESCE(print_count, 0) > 0' : 'COALESCE(print_count, 0) <= 0');
    } else if (printState === 'printed') {
      clauses.push('1 = 0');
    }
  }

  const speed = String(opts.shippingSpeed || '').trim().toUpperCase();
  const expressCond =
    "(LOWER(COALESCE(shipping_carrier,'')) LIKE '%hoa toc%' OR LOWER(COALESCE(shipping_carrier,'')) LIKE '%hỏa tốc%' OR LOWER(COALESCE(shipping_carrier,'')) LIKE '%instant%' OR LOWER(COALESCE(shipping_carrier,'')) LIKE '%grab%' OR LOWER(COALESCE(shipping_carrier,'')) LIKE '%ahamove%' OR LOWER(COALESCE(shipping_carrier,'')) LIKE '%be delivery%' OR LOWER(COALESCE(shipping_carrier,'')) LIKE '%xanh sm%')";
  const fast24Cond =
    "(LOWER(COALESCE(shipping_carrier,'')) LIKE '%trong ngay%' OR LOWER(COALESCE(shipping_carrier,'')) LIKE '%trong ngày%' OR LOWER(COALESCE(shipping_carrier,'')) LIKE '%24h%')";
  if (speed === 'EXPRESS') {
    clauses.push(expressCond);
  } else if (speed === 'FAST_24H') {
    clauses.push(`(NOT ${expressCond} AND ${fast24Cond})`);
  } else if (speed === 'STANDARD') {
    clauses.push(`(NOT ${expressCond} AND NOT ${fast24Cond})`);
  }

  const skuSearch = String(opts.skuSearch || '').trim().toUpperCase();
  if (skuSearch) {
    const escaped = `%${escapeSqlLikeTerm(skuSearch)}%`;
    clauses.push(
      "EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = orders.id AND (UPPER(COALESCE(oi.sku,'')) LIKE ? ESCAPE '\\' OR UPPER(COALESCE(oi.item_name,'')) LIKE ? ESCAPE '\\'))"
    );
    binds.push(escaped, escaped);
  }

  return { clauses, binds };
}

export function resolveOrderBySql(sort: unknown, dateFilterApplied: boolean): {
  readonly orderBySql: string;
  readonly usesDefaultCursorOrder: boolean;
} {
  const s = String(sort || '').trim().toLowerCase();
  switch (s) {
    case 'updated_asc':
      return { orderBySql: 'ORDER BY updated_at ASC, id ASC', usesDefaultCursorOrder: false };
    case 'created_desc':
      return { orderBySql: 'ORDER BY created_at DESC, id DESC', usesDefaultCursorOrder: dateFilterApplied };
    case 'created_asc':
      return { orderBySql: 'ORDER BY created_at ASC, id ASC', usesDefaultCursorOrder: false };
    case 'deadline_asc':
      return {
        orderBySql:
          'ORDER BY CASE WHEN ship_by_date IS NULL OR ship_by_date <= 0 THEN 1 ELSE 0 END ASC, ship_by_date ASC, updated_at DESC, id DESC',
        usesDefaultCursorOrder: false,
      };
    case 'amount_desc':
      return { orderBySql: 'ORDER BY COALESCE(total_amount, 0) DESC, updated_at DESC, id DESC', usesDefaultCursorOrder: false };
    case 'amount_asc':
      return { orderBySql: 'ORDER BY COALESCE(total_amount, 0) ASC, updated_at DESC, id DESC', usesDefaultCursorOrder: false };
    case 'updated_desc':
    default:
      return {
        orderBySql: dateFilterApplied ? 'ORDER BY created_at DESC, id DESC' : 'ORDER BY updated_at DESC, id DESC',
        usesDefaultCursorOrder: true,
      };
  }
}

function formatConcisePaymentMethod(method: unknown, status: unknown): string {
  const raw = String(method || '').trim();
  const st = String(status || '').trim().toUpperCase();
  if (st === 'COD' || /^cod$/i.test(raw)) return 'COD';
  if (st === 'UNPAID') return 'Chưa thanh toán';
  if (raw) {
    if (raw.toLowerCase().includes('shopeepay')) return 'ShopeePay';
    if (raw.toLowerCase().includes('vnpay')) return 'VNPAY';
    if (raw.toLowerCase().includes('zalopay')) return 'ZaloPay';
    if (raw.toLowerCase().includes('momo')) return 'MoMo';
    if (raw.toLowerCase().includes('tiktok')) return 'TikTok Pay';
    if (raw.toLowerCase().includes('chuyển khoản')) return 'Chuyển khoản';
    if (raw.toLowerCase().includes('thẻ')) return 'Thẻ NH';
    return raw;
  }
  return st === 'PAID' ? 'Đã thanh toán' : 'Chưa rõ';
}

function buildFeeBreakdownFromFinancialRow(fin: any): OrderFeeBreakdown | null {
  if (!fin || typeof fin !== 'object') return null;
  return {
    fixedFee: numberOrNull(fin.source_fixed_fee_vnd ?? fin.fixedFee),
    serviceFee: numberOrNull(fin.source_service_fee_vnd ?? fin.serviceFee),
    paymentFee: numberOrNull(fin.source_payment_fee_vnd ?? fin.paymentFee),
    affiliateFee: numberOrNull(fin.source_affiliate_fee_vnd ?? fin.affiliateFee),
    otherFees: numberOrNull(fin.source_other_fees_vnd ?? fin.otherFees),
    shopVoucher: numberOrNull(fin.source_shop_voucher_vnd ?? fin.shopVoucher),
    platformVoucher: numberOrNull(fin.source_platform_voucher_vnd ?? fin.platformVoucher),
    shipping: numberOrNull(fin.source_shipping_vnd ?? fin.shipping),
    taxWithheld: numberOrNull(fin.source_tax_withheld_vnd ?? fin.taxWithheld),
    refund: numberOrNull(fin.source_refund_vnd ?? fin.refund),
  };
}

async function loadActivePickStateMap(
  db: any,
  bucket?: R2Bucket
): Promise<Map<string, { readonly pick_state: OrderPickState; readonly batch_code: string }>> {
  const empty = new Map<string, { readonly pick_state: OrderPickState; readonly batch_code: string }>();
  if (!db || typeof db.prepare !== 'function' || !bucket || typeof bucket.get !== 'function') {
    return empty;
  }

  const epoch = getOrderReadCacheMutationEpoch(db as object);
  const now = Date.now();
  const cached = pickIndexCacheByDb.get(db as object);
  if (cached && cached.epoch === epoch && cached.expiresAt > now) {
    return cached.map;
  }

  const map = new Map<string, { readonly pick_state: OrderPickState; readonly batch_code: string }>();
  try {
    const pickRows =
      (
        await db
          .prepare(
            "SELECT batch_code, status, r2_detail_key FROM pick_lists WHERE status IN ('DRAFT','PICKING','COMPLETED') ORDER BY created_at DESC LIMIT 40;"
          )
          .all()
      )?.results ?? [];

    for (const pr of pickRows) {
      const r2Key = String(pr?.r2_detail_key || '').trim();
      const batchCode = String(pr?.batch_code || '').trim();
      const rawState = String(pr?.status || '').trim().toUpperCase();
      if (!r2Key || !batchCode) continue;
      const pickState: OrderPickState = rawState === 'COMPLETED' ? 'COMPLETED' : 'PICKING';
      try {
        const obj = await bucket.get(r2Key);
        if (!obj) continue;
        const text =
          typeof (obj as any).text === 'function'
            ? await (obj as any).text()
            : typeof (obj as any).arrayBuffer === 'function'
              ? new TextDecoder().decode(await (obj as any).arrayBuffer())
              : (obj as any).body
                ? await new Response((obj as any).body).text()
                : null;
        if (!text) continue;
        const detail = JSON.parse(text);
        const ordersList: unknown[] = Array.isArray(detail?.orders) ? detail.orders : [];
        const detailShopIds: string[] = Array.isArray(detail?.shopIds) ? detail.shopIds.map(String) : [];
        const singleShopId = detailShopIds.length === 1 ? detailShopIds[0] : '';
        for (const sn of ordersList) {
          const cleanSn = String(sn || '').trim();
          if (!cleanSn) continue;
          const scopedKey = singleShopId ? `${singleShopId}\0${cleanSn}` : `*\0${cleanSn}`;
          if (!map.has(scopedKey)) {
            map.set(scopedKey, { pick_state: pickState, batch_code: batchCode });
          }
          if (!map.has(`*\0${cleanSn}`)) {
            map.set(`*\0${cleanSn}`, { pick_state: pickState, batch_code: batchCode });
          }
        }
      } catch {
        // Ignore unreadable/corrupt R2 pick metadata entries safely
      }
    }
  } catch {
    // Minimal fixtures without pick_lists table keep UNASSIGNED cleanly
  }

  pickIndexCacheByDb.set(db as object, {
    epoch,
    expiresAt: now + PICK_INDEX_CACHE_TTL_MS,
    map,
  });
  return map;
}

export async function batchEnrichOrderReadModels<
  T extends {
    readonly shop_id: string;
    readonly order_sn: string;
    readonly channel: string;
    readonly status?: string | null;
    readonly warehouse_status?: string | null;
    readonly total_amount?: number | null;
    readonly tracking_number?: string | null;
    readonly shipping_carrier?: string | null;
    readonly payment_method?: string | null;
    readonly payment_status?: string | null;
    readonly print_count?: number | null;
    readonly printed_at?: number | null;
  }
>(
  db: any,
  bucket: R2Bucket | undefined,
  orders: ReadonlyArray<T>
): Promise<Map<string, { readonly oms: OrderOmsReadModel; readonly finance: OrderFinanceSummary; readonly pick: OrderPickSummary }>> {
  const out = new Map<
    string,
    { readonly oms: OrderOmsReadModel; readonly finance: OrderFinanceSummary; readonly pick: OrderPickSummary }
  >();
  if (!Array.isArray(orders) || orders.length === 0) return out;

  const channels = Array.from(new Set(orders.map((o) => String(o.channel || '').trim().toLowerCase()).filter(Boolean)));
  const shopIds = Array.from(new Set(orders.map((o) => String(o.shop_id || '').trim()).filter(Boolean)));
  const orderSns = Array.from(new Set(orders.map((o) => String(o.order_sn || '').trim()).filter(Boolean)));

  const finByKey = new Map<string, any>();
  const obsByKey = new Map<string, { readonly buyerAmount: number | null; readonly estimateAmount: number | null; readonly estimateRef: string | null }>();

  if (db && typeof db.prepare === 'function' && channels.length > 0 && shopIds.length > 0 && orderSns.length > 0) {
    try {
      const chPh = channels.map(() => '?').join(',');
      const shopPh = shopIds.map(() => '?').join(',');
      for (let i = 0; i < orderSns.length; i += 50) {
        const snChunk = orderSns.slice(i, i + 50);
        const snPh = snChunk.map(() => '?').join(',');
        const finRes = await db
          .prepare(
            `SELECT channel, shop_id, order_sn, actual_income_vnd, finance_revision,
                    source_product_discount_vnd, source_shop_voucher_vnd, source_platform_voucher_vnd,
                    source_fixed_fee_vnd, source_service_fee_vnd, source_payment_fee_vnd,
                    source_affiliate_fee_vnd, source_other_fees_vnd, source_total_fees_vnd,
                    source_vat_vnd, source_pit_vnd, source_tax_withheld_vnd, source_shipping_vnd, source_refund_vnd
               FROM order_financials
              WHERE shop_id IN (${shopPh}) AND order_sn IN (${snPh});`
          )
          .bind(...shopIds, ...snChunk)
          .all();
        for (const r of finRes?.results ?? []) {
          const key = `${String(r.channel || '').trim().toLowerCase()}\0${String(r.shop_id || '').trim()}\0${String(r.order_sn || '').trim()}`;
          finByKey.set(key, r);
        }
      }
    } catch {
      // Minimal fixtures without 0017 source columns degrade cleanly to null finance
    }

    try {
      const chPh = channels.map(() => '?').join(',');
      const shopPh = shopIds.map(() => '?').join(',');
      for (let i = 0; i < orderSns.length; i += 50) {
        const snChunk = orderSns.slice(i, i + 50);
        const snPh = snChunk.map(() => '?').join(',');
        const obsRes = await db
          .prepare(
            `SELECT channel, shop_id, order_sn, observation_kind, expected_revision, amount_vnd, source_ref
               FROM finance_order_observations
              WHERE channel IN (${chPh}) AND shop_id IN (${shopPh}) AND order_sn IN (${snPh})
                AND observation_kind IN ('BUYER_PAYMENT', 'SELLER_ESTIMATE')
              ORDER BY expected_revision DESC;`
          )
          .bind(...channels, ...shopIds, ...snChunk)
          .all();
        for (const obs of obsRes?.results ?? []) {
          const key = `${String(obs.channel || '').trim().toLowerCase()}\0${String(obs.shop_id || '').trim()}\0${String(obs.order_sn || '').trim()}`;
          const current = obsByKey.get(key) ?? { buyerAmount: null, estimateAmount: null, estimateRef: null };
          const kind = String(obs.observation_kind || '').trim().toUpperCase();
          if (kind === 'BUYER_PAYMENT' && current.buyerAmount === null) {
            obsByKey.set(key, { ...current, buyerAmount: numberOrNull(obs.amount_vnd) });
          } else if (kind === 'SELLER_ESTIMATE' && current.estimateAmount === null) {
            obsByKey.set(key, {
              ...current,
              estimateAmount: numberOrNull(obs.amount_vnd),
              estimateRef: typeof obs.source_ref === 'string' ? obs.source_ref : null,
            });
          }
        }
      }
    } catch {
      // Optional 0017 observations table absent in minimal fixtures
    }
  }

  const pickMap = await loadActivePickStateMap(db, bucket);

  for (const order of orders) {
    const ch = String(order.channel || '').trim().toLowerCase();
    const sid = String(order.shop_id || '').trim();
    const sn = String(order.order_sn || '').trim();
    const tupleKey = `${ch}\0${sid}\0${sn}`;

    const oms = classifyOrderCoreBucket(order);
    const fin = finByKey.get(tupleKey);
    const obs = obsByKey.get(tupleKey);

    const buyerPaid = obs?.buyerAmount !== null && obs?.buyerAmount !== undefined
      ? obs.buyerAmount
      : numberOrNull(order.total_amount);

    const isNonFulfillment = oms.main_bucket === 'CANCELLED' || oms.main_bucket === 'RETURN';
    const settledRevision = Number(fin?.finance_revision ?? 0);
    const actualIncome = numberOrNull(fin?.actual_income_vnd);
    const hasSettledIncome = settledRevision > 0 && actualIncome !== null;

    let settlementStatus: OrderFinanceSummary['settlement_status'] = 'PENDING';
    let netIncomeVnd: number | null = null;
    let purePlatformFeesVnd: number | null = null;
    let feeBreakdown: OrderFeeBreakdown | null = null;

    if (hasSettledIncome) {
      settlementStatus = 'VERIFIED_SETTLED';
      netIncomeVnd = actualIncome;
      const settledDetails = {
        fixedFee: numberOrNull(fin.source_fixed_fee_vnd),
        serviceFee: numberOrNull(fin.source_service_fee_vnd),
        paymentFee: numberOrNull(fin.source_payment_fee_vnd),
        affiliateFee: numberOrNull(fin.source_affiliate_fee_vnd),
        otherFees: numberOrNull(fin.source_other_fees_vnd),
        totalFees: numberOrNull(fin.source_total_fees_vnd),
        taxWithheld: numberOrNull(fin.source_tax_withheld_vnd),
        shipping: numberOrNull(fin.source_shipping_vnd),
      };
      purePlatformFeesVnd = normalizePlatformOnlyTotalFees(settledDetails).totalFees;
      feeBreakdown = buildFeeBreakdownFromFinancialRow(fin);
    } else if (isNonFulfillment) {
      settlementStatus = 'CANCELLED';
    } else if (obs && obs.estimateAmount !== null) {
      settlementStatus = 'ESTIMATED';
      netIncomeVnd = obs.estimateAmount;
      const parsedEst = parseEstimatedBreakdownRef(obs.estimateRef);
      if (parsedEst) {
        purePlatformFeesVnd = normalizePlatformOnlyTotalFees(parsedEst).totalFees;
        feeBreakdown = buildFeeBreakdownFromFinancialRow(parsedEst);
      }
    } else {
      settlementStatus = 'MISSING';
    }

    let feeRatePct: number | null = null;
    if (purePlatformFeesVnd !== null) {
      if (purePlatformFeesVnd === 0) {
        feeRatePct = 0;
      } else if (buyerPaid !== null && buyerPaid > 0) {
        feeRatePct = Math.round((Math.abs(purePlatformFeesVnd) / buyerPaid) * 100);
      }
    }

    const pickEntry = pickMap.get(`${sid}\0${sn}`) ?? pickMap.get(`*\0${sn}`);
    out.set(tupleKey, {
      oms,
      finance: {
        buyer_paid_vnd: buyerPaid,
        payment_method_label: formatConcisePaymentMethod(order.payment_method, order.payment_status),
        settlement_status: settlementStatus,
        net_income_vnd: netIncomeVnd,
        pure_platform_fees_vnd: purePlatformFeesVnd,
        fee_rate_pct: feeRatePct,
        fee_breakdown: feeBreakdown,
      },
      pick: pickEntry
        ? { pick_state: pickEntry.pick_state, batch_code: pickEntry.batch_code }
        : { pick_state: 'UNASSIGNED', batch_code: null },
    });
  }

  return out;
}

export async function queryOrderBucketCounts(
  db: any,
  params: {
    readonly tenantId?: string;
    readonly role?: string;
    readonly shopId?: string;
    readonly allowedShopIds?: ReadonlyArray<string>;
    readonly channel?: string;
    readonly whereClauses: ReadonlyArray<string>;
    readonly bindArgs: ReadonlyArray<unknown>;
    readonly scopeKeySuffix: string;
    readonly useCache?: boolean;
  }
): Promise<OrderBucketCountsSnapshot> {
  const zeroSnapshot: OrderBucketCountsSnapshot = {
    all: 0,
    unpaid: 0,
    readyToShip: 0,
    shipping: 0,
    delivered: 0,
    completed: 0,
    cancelled: 0,
    returned: 0,
    subUnpaid: 0,
    subPendingArrange: 0,
    subProcessed: 0,
    subPacked: 0,
    expressReady: 0,
    unprintedShipping: 0,
    returnsInTransit: 0,
    returnsActionable: 0,
  };

  const requestedShopId = params.shopId?.trim() || '';
  if (params.allowedShopIds && !params.allowedShopIds.includes('*')) {
    if (
      params.allowedShopIds.length === 0 ||
      (requestedShopId && !params.allowedShopIds.includes(requestedShopId))
    ) {
      return zeroSnapshot;
    }
  }

  const epoch = getOrderReadCacheMutationEpoch(db as object);
  const now = Date.now();
  const scopePrefix = buildOrderReadCacheScopePrefix({
    tenantId: params.tenantId,
    role: params.role,
    shopId: requestedShopId || undefined,
    allowedShopIds: params.allowedShopIds,
  });
  const cacheKey = `${scopePrefix}|${params.scopeKeySuffix}`;
  if (params.useCache !== false) {
    const dbMap = bucketCountsCacheByDb.get(db as object);
    const hit = dbMap?.get(cacheKey);
    if (hit && hit.epoch === epoch && hit.expiresAt > now) {
      return hit.value;
    }
  }

  const schemaCols = await inspectOrdersMetadataColumns(db);
  const whereSql = params.whereClauses.length > 0 ? `WHERE ${params.whereClauses.join(' AND ')}` : '';
  const unpaidExpr = schemaCols.hasPaymentStatus
    ? "(status IN ('UNPAID','PENDING_PAYMENT','WAITING_FOR_PAYMENT') OR UPPER(COALESCE(payment_status,'')) = 'UNPAID')"
    : "status IN ('UNPAID','PENDING_PAYMENT','WAITING_FOR_PAYMENT')";
  const genuineTrackExpr = buildGenuineTrackingSqlExpr();
  const returnCond =
    "status IN ('RETURNED','TO_RETURN','REFUNDED','REVERSE_ORDER','REVERSE_REQUEST','REVERSE_APPROVED','FAILED_DELIVERY','DELIVERY_FAILED')";
  const cancelCond = "status IN ('CANCELLED','CANCELED','IN_CANCEL')";
  const completedCond = "status = 'COMPLETED'";
  const deliveredCond = "status IN ('TO_CONFIRM_RECEIVE','DELIVERED')";
  const shippingCond = `(NOT (${returnCond}) AND NOT (${cancelCond}) AND NOT (${completedCond}) AND NOT (${deliveredCond}) AND (status IN ('SHIPPED','IN_TRANSIT','SHIPPING') OR warehouse_status = 'DA_GIAO_HANG'))`;
  const readyCond = `(NOT (${returnCond}) AND NOT (${cancelCond}) AND NOT (${completedCond}) AND NOT (${deliveredCond}) AND NOT (${shippingCond}) AND NOT (${unpaidExpr}))`;
  const printedCond =
    schemaCols.hasPrintCount && schemaCols.hasPrintedAt
      ? '(COALESCE(print_count, 0) > 0 OR COALESCE(printed_at, 0) > 0)'
      : schemaCols.hasPrintCount
        ? 'COALESCE(print_count, 0) > 0'
        : '1 = 0';
  const expressCond =
    "(LOWER(COALESCE(shipping_carrier,'')) LIKE '%hoa toc%' OR LOWER(COALESCE(shipping_carrier,'')) LIKE '%hỏa tốc%' OR LOWER(COALESCE(shipping_carrier,'')) LIKE '%instant%' OR LOWER(COALESCE(shipping_carrier,'')) LIKE '%grab%' OR LOWER(COALESCE(shipping_carrier,'')) LIKE '%ahamove%' OR LOWER(COALESCE(shipping_carrier,'')) LIKE '%be delivery%' OR LOWER(COALESCE(shipping_carrier,'')) LIKE '%xanh sm%')";

  const aggSql = `
    SELECT
      COUNT(*) AS all_cnt,
      COALESCE(SUM(CASE WHEN NOT (${returnCond}) AND NOT (${cancelCond}) AND NOT (${completedCond}) AND NOT (${deliveredCond}) AND NOT (${shippingCond}) AND (${unpaidExpr}) THEN 1 ELSE 0 END), 0) AS unpaid_cnt,
      COALESCE(SUM(CASE WHEN (${readyCond}) THEN 1 ELSE 0 END), 0) AS ready_cnt,
      COALESCE(SUM(CASE WHEN (${shippingCond}) THEN 1 ELSE 0 END), 0) AS shipping_cnt,
      COALESCE(SUM(CASE WHEN (${deliveredCond}) THEN 1 ELSE 0 END), 0) AS delivered_cnt,
      COALESCE(SUM(CASE WHEN (${completedCond}) THEN 1 ELSE 0 END), 0) AS completed_cnt,
      COALESCE(SUM(CASE WHEN (${cancelCond}) THEN 1 ELSE 0 END), 0) AS cancelled_cnt,
      COALESCE(SUM(CASE WHEN (${returnCond}) THEN 1 ELSE 0 END), 0) AS return_cnt,
      COALESCE(SUM(CASE WHEN (${readyCond}) AND warehouse_status IN ('DA_DONG_GOI','CHO_GIAO_HANG') THEN 1 ELSE 0 END), 0) AS sub_packed_cnt,
      COALESCE(SUM(CASE WHEN (${readyCond}) AND warehouse_status NOT IN ('DA_DONG_GOI','CHO_GIAO_HANG') AND (status = 'PROCESSED' OR warehouse_status IN ('CHO_IN_DON','DA_IN_DON','CHO_DONG_GOI') OR ${genuineTrackExpr}) THEN 1 ELSE 0 END), 0) AS sub_processed_cnt,
      COALESCE(SUM(CASE WHEN (${readyCond}) AND warehouse_status NOT IN ('CHO_IN_DON','DA_IN_DON','CHO_DONG_GOI','DA_DONG_GOI','CHO_GIAO_HANG','DA_GIAO_HANG') AND status != 'PROCESSED' AND NOT (${genuineTrackExpr}) THEN 1 ELSE 0 END), 0) AS sub_pending_cnt,
      COALESCE(SUM(CASE WHEN (${readyCond}) AND (${expressCond}) THEN 1 ELSE 0 END), 0) AS express_ready_cnt,
      COALESCE(SUM(CASE WHEN (${shippingCond}) AND NOT (${printedCond}) THEN 1 ELSE 0 END), 0) AS unprinted_shipping_cnt
    FROM orders
    ${whereSql};
  `;

  const row = await db.prepare(aggSql).bind(...params.bindArgs).first();

  let returnsInTransit = 0;
  let returnsActionable = 0;
  try {
    const retClauses: string[] = [];
    const retBinds: unknown[] = [];
    if (requestedShopId) {
      retClauses.push('shop_id = ?');
      retBinds.push(requestedShopId);
    } else if (params.allowedShopIds && params.allowedShopIds.length > 0 && !params.allowedShopIds.includes('*')) {
      retClauses.push(`shop_id IN (${params.allowedShopIds.map(() => '?').join(',')})`);
      retBinds.push(...params.allowedShopIds);
    }
    if (params.channel?.trim() && params.channel.trim() !== 'all') {
      retClauses.push('channel = ?');
      retBinds.push(params.channel.trim());
    }
    const retWhere = retClauses.length > 0 ? `WHERE ${retClauses.join(' AND ')}` : '';
    const retRow = await db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN return_status = 'PENDING' AND COALESCE(restocked, 0) = 0 THEN 1 ELSE 0 END), 0) AS in_transit,
           COALESCE(SUM(CASE WHEN return_status = 'SHIPPER_RETURNED' AND COALESCE(restocked, 0) = 0 THEN 1 ELSE 0 END), 0) AS actionable
         FROM return_orders
         ${retWhere};`
      )
      .bind(...retBinds)
      .first();
    returnsInTransit = Number(retRow?.in_transit ?? 0);
    returnsActionable = Number(retRow?.actionable ?? 0);
  } catch {
    // Minimal fixtures without return_orders table keep zero safely
  }

  const unpaid = Number(row?.unpaid_cnt ?? 0);
  const readyPendingOrArranged = Number(row?.ready_cnt ?? 0);
  const snapshot: OrderBucketCountsSnapshot = {
    all: Number(row?.all_cnt ?? 0),
    unpaid,
    readyToShip: readyPendingOrArranged + unpaid,
    shipping: Number(row?.shipping_cnt ?? 0),
    delivered: Number(row?.delivered_cnt ?? 0),
    completed: Number(row?.completed_cnt ?? 0),
    cancelled: Number(row?.cancelled_cnt ?? 0),
    returned: Number(row?.return_cnt ?? 0),
    subUnpaid: unpaid,
    subPendingArrange: Number(row?.sub_pending_cnt ?? 0),
    subProcessed: Number(row?.sub_processed_cnt ?? 0),
    subPacked: Number(row?.sub_packed_cnt ?? 0),
    expressReady: Number(row?.express_ready_cnt ?? 0),
    unprintedShipping: Number(row?.unprinted_shipping_cnt ?? 0),
    returnsInTransit,
    returnsActionable,
  };

  if (params.useCache !== false && db && typeof db === 'object') {
    let dbMap = bucketCountsCacheByDb.get(db as object);
    if (!dbMap) {
      dbMap = new Map();
      bucketCountsCacheByDb.set(db as object, dbMap);
    }
    dbMap.set(cacheKey, {
      epoch,
      expiresAt: now + BUCKET_COUNT_CACHE_TTL_MS,
      value: snapshot,
    });
  }

  return snapshot;
}
