export type CanonicalPaymentStatus = 'COD' | 'PAID' | 'UNPAID' | 'UNKNOWN';

export interface NormalizedOrderPayment {
  readonly paymentMethod?: string;
  readonly paymentMethodRaw?: string;
  readonly paymentStatus?: CanonicalPaymentStatus;
}

export interface OrdersMetadataColumnsState {
  readonly hasPackageNumber: boolean;
  readonly hasPaymentMethod: boolean;
  readonly hasPaymentMethodRaw: boolean;
  readonly hasPaymentStatus: boolean;
  readonly hasShipByDate: boolean;
  readonly hasInternalNote: boolean;
  readonly hasPrintedAt: boolean;
  readonly hasPrintCount: boolean;
  readonly hasAllMetadataColumns: boolean;
}

const PLACEHOLDER_TOKENS = new Set([
  'N/A',
  'NA',
  'NONE',
  'NULL',
  'UNDEFINED',
  'UNKNOWN',
  '-',
  '--',
  'CHUA_CO_MVD',
  'CHƯA CÓ MVĐ',
]);

const UNKNOWN_PAYMENT_TOKENS = new Set([
  'UNKNOWN',
  'UNSPECIFIED',
  'TBD',
  'OTHER',
  'NONE',
  'NULL',
  'UNDEFINED',
  'N/A',
  'NA',
  '-',
  '--',
]);

const UNPAID_PAYMENT_TOKENS = new Set([
  'UNPAID',
  'PENDING',
  'PENDING_PAYMENT',
  'AWAITING_PAYMENT',
  'WAITING_PAYMENT',
  'WAITING_FOR_PAYMENT',
]);

const SCHEMA_CACHE_TTL_MS = 30_000;
const ordersSchemaCache = new WeakMap<
  object,
  { readonly expiresAtMs: number; readonly state: OrdersMetadataColumnsState }
>();

const EMPTY_METADATA_COLUMNS: OrdersMetadataColumnsState = {
  hasPackageNumber: false,
  hasPaymentMethod: false,
  hasPaymentMethodRaw: false,
  hasPaymentStatus: false,
  hasShipByDate: false,
  hasInternalNote: false,
  hasPrintedAt: false,
  hasPrintCount: false,
  hasAllMetadataColumns: false,
};

function trimNonEmpty(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return undefined;
}

/**
 * Shopee internal parcel identifiers start with `OFG` (e.g. `OFG249067487217585`),
 * which come from `order.package_list[].package_number` rather than carrier tracking numbers.
 */
export function isShopeePackageNumber(value: unknown): boolean {
  const trimmed = trimNonEmpty(value);
  if (!trimmed) return false;
  return /^OFG[A-Z0-9]{6,}$/i.test(trimmed);
}

/**
 * Rejects synthetic placeholders including the legacy fabricated `SPX${orderSn}` fallback.
 */
export function isFabricatedTrackingNumber(value: unknown, orderSn?: unknown): boolean {
  const trimmed = trimNonEmpty(value);
  if (!trimmed) return false;
  const upper = trimmed.toUpperCase();
  if (PLACEHOLDER_TOKENS.has(upper)) return true;

  const cleanSn = trimNonEmpty(orderSn);
  if (cleanSn && upper === `SPX${cleanSn.toUpperCase()}`) {
    return true;
  }
  return false;
}

export function isGenuineCarrierTracking(value: unknown, orderSn?: unknown): boolean {
  const trimmed = trimNonEmpty(value);
  if (!trimmed) return false;
  if (isShopeePackageNumber(trimmed)) return false;
  if (isFabricatedTrackingNumber(trimmed, orderSn)) return false;
  return true;
}

export function sanitizeTrackingNumber(value: unknown, orderSn?: unknown): string | undefined {
  const trimmed = trimNonEmpty(value);
  if (!trimmed) return undefined;
  return isGenuineCarrierTracking(trimmed, orderSn) ? trimmed : undefined;
}

export function sanitizePackageNumber(value: unknown): string | undefined {
  const trimmed = trimNonEmpty(value);
  if (!trimmed) return undefined;
  if (PLACEHOLDER_TOKENS.has(trimmed.toUpperCase())) return undefined;
  return trimmed;
}

function parsePositiveEpochSecondsOrMs(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  return null;
}

function isUnpaidOrderStatus(orderStatus?: unknown): boolean {
  const normalized = trimNonEmpty(orderStatus)?.toUpperCase() ?? '';
  return (
    normalized === 'UNPAID' ||
    normalized === 'PENDING_PAYMENT' ||
    normalized === 'WAITING_FOR_PAYMENT'
  );
}

function canonicalizeNonCodMethod(rawMethod: string): string {
  const lower = rawMethod.toLowerCase();
  if (lower.includes('shopeepay') || lower.includes('airpay')) {
    return 'ShopeePay';
  }
  if (lower.includes('spaylater') || lower.includes('lazpaylater') || lower.includes('paylater')) {
    return 'PayLater / Trả sau';
  }
  if (lower.includes('momo')) {
    return 'Ví MoMo';
  }
  if (lower.includes('zalopay')) {
    return 'ZaloPay';
  }
  if (lower.includes('vnpay')) {
    return 'VNPay';
  }
  if (lower.includes('apple pay') || lower.includes('apple_pay')) {
    return 'Apple Pay';
  }
  if (lower.includes('google pay') || lower.includes('google_pay')) {
    return 'Google Pay';
  }
  if (lower.includes('lazada_wallet') || lower.includes('lazada wallet')) {
    return 'Lazada Wallet';
  }
  if (lower.includes('tiktokpay') || lower.includes('tiktok_pay')) {
    return 'TikTok Pay';
  }
  if (
    lower.includes('credit') ||
    lower.includes('debit') ||
    lower.includes('visa') ||
    lower.includes('mastercard') ||
    lower.includes('jcb') ||
    lower.includes('mixed_card') ||
    lower.includes('cybersource') ||
    lower.includes('card') ||
    lower.includes('thẻ')
  ) {
    return 'Thẻ tín dụng / ghi nợ';
  }
  if (
    lower.includes('bank') ||
    lower.includes('atm') ||
    lower.includes('ibanking') ||
    lower.includes('napas') ||
    lower.includes('chuyển khoản') ||
    lower.includes('chuyen khoan')
  ) {
    return 'Chuyển khoản / Ngân hàng';
  }
  if (lower.includes('installment') || lower.includes('trả góp')) {
    return 'Trả góp';
  }
  if (lower.includes('wallet') || lower.includes('ví')) {
    return 'Ví điện tử';
  }
  return rawMethod;
}

function matchesCodPattern(rawMethod: string): boolean {
  const lower = rawMethod.toLowerCase();
  return (
    lower === 'cod' ||
    lower.includes('cash on delivery') ||
    lower.includes('cash_on_delivery') ||
    lower.includes('thanh toán khi giao hàng') ||
    lower.includes('thanh toán khi nhận hàng') ||
    lower.includes('trả tiền mặt khi nhận') ||
    lower.includes('thu hộ') ||
    /\bcod\b/.test(lower)
  );
}

/**
 * Normalizes provider payment metadata across Shopee, Lazada, and TikTok Shop.
 * Never fabricates `COD` when payment method is absent or ambiguous.
 */
export function normalizeOrderPaymentMetadata(input: {
  readonly paymentMethodRaw?: unknown;
  readonly codFlag?: boolean | null;
  readonly payTimeRaw?: unknown;
  readonly orderStatus?: unknown;
}): NormalizedOrderPayment {
  const rawMethod = trimNonEmpty(input.paymentMethodRaw);
  const payTime = parsePositiveEpochSecondsOrMs(input.payTimeRaw);
  const unpaid = isUnpaidOrderStatus(input.orderStatus);

  if (rawMethod) {
    const upper = rawMethod.toUpperCase();
    if (UNKNOWN_PAYMENT_TOKENS.has(upper)) {
      return {
        paymentMethodRaw: rawMethod,
        paymentStatus: unpaid ? 'UNPAID' : 'UNKNOWN',
      };
    }
    if (UNPAID_PAYMENT_TOKENS.has(upper) || rawMethod.toLowerCase() === 'chưa thanh toán') {
      return {
        paymentMethodRaw: rawMethod,
        paymentStatus: 'UNPAID',
      };
    }
    if (matchesCodPattern(rawMethod)) {
      return {
        paymentMethod: 'COD',
        paymentMethodRaw: rawMethod,
        paymentStatus: 'COD',
      };
    }

    const canonical = canonicalizeNonCodMethod(rawMethod);
    let status: CanonicalPaymentStatus = 'UNKNOWN';
    if (unpaid) {
      status = 'UNPAID';
    } else if (payTime !== null || input.codFlag === false || canonical !== rawMethod || rawMethod.length > 0) {
      status = 'PAID';
    }
    return {
      paymentMethod: canonical,
      paymentMethodRaw: rawMethod,
      paymentStatus: status,
    };
  }

  if (input.codFlag === true) {
    return {
      paymentMethod: 'COD',
      paymentMethodRaw: 'cod=true',
      paymentStatus: 'COD',
    };
  }

  if (unpaid) {
    return {
      paymentStatus: 'UNPAID',
    };
  }

  if (payTime !== null) {
    return {
      paymentMethod: 'Thanh toán trước',
      paymentStatus: 'PAID',
    };
  }

  return {
    paymentStatus: 'UNKNOWN',
  };
}

export function invalidateOrdersSchemaCache(db?: unknown): void {
  if (db && typeof db === 'object') {
    ordersSchemaCache.delete(db);
  }
}

export async function inspectOrdersMetadataColumns(db: any): Promise<OrdersMetadataColumnsState> {
  if (!db || typeof db !== 'object' || typeof db.prepare !== 'function') {
    return EMPTY_METADATA_COLUMNS;
  }
  const now = Date.now();
  const cached = ordersSchemaCache.get(db);
  if (cached && (cached.state.hasAllMetadataColumns || cached.expiresAtMs > now)) {
    return cached.state;
  }

  try {
    const res = await db.prepare('PRAGMA table_info(orders)').all();
    const rows = Array.isArray(res?.results) ? res.results : [];
    const colNames = new Set(rows.map((r: any) => String(r?.name ?? '').trim()));
    const hasPackageNumber = colNames.has('package_number');
    const hasPaymentMethod = colNames.has('payment_method');
    const hasPaymentMethodRaw = colNames.has('payment_method_raw');
    const hasPaymentStatus = colNames.has('payment_status');
    const hasShipByDate = colNames.has('ship_by_date');
    const hasInternalNote = colNames.has('internal_note');
    const hasPrintedAt = colNames.has('printed_at');
    const hasPrintCount = colNames.has('print_count');
    const state: OrdersMetadataColumnsState = {
      hasPackageNumber,
      hasPaymentMethod,
      hasPaymentMethodRaw,
      hasPaymentStatus,
      hasShipByDate,
      hasInternalNote,
      hasPrintedAt,
      hasPrintCount,
      hasAllMetadataColumns:
        hasPackageNumber &&
        hasPaymentMethod &&
        hasPaymentMethodRaw &&
        hasPaymentStatus &&
        hasShipByDate &&
        hasInternalNote &&
        hasPrintedAt &&
        hasPrintCount,
    };
    ordersSchemaCache.set(db, {
      expiresAtMs: now + SCHEMA_CACHE_TTL_MS,
      state,
    });
    return state;
  } catch {
    return EMPTY_METADATA_COLUMNS;
  }
}
