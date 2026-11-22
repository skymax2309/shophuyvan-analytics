/**
 * Vietnam (Asia/Ho_Chi_Minh, UTC+7) Order Period & 60-Day Cutoff Utilities.
 * Fixed UTC+7 offset (Vietnam observes no daylight saving time).
 */

export const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MONTH_KEY_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

export type OrderPeriodScope =
  | 'current_month'
  | 'month'
  | 'history'
  | 'old_pending'
  | 'old_complaints'
  | 'all';

export interface VietnamMonthRange {
  readonly month: string;
  readonly startMs: number;
  readonly endMs: number;
}

const VALID_PERIOD_SCOPES: ReadonlySet<string> = new Set([
  'current_month',
  'month',
  'history',
  'old_pending',
  'old_complaints',
  'all',
]);

/**
 * Validates that a candidate period scope belongs to the supported OrderPeriodScope union.
 */
export function isValidOrderPeriodScope(value: unknown): value is OrderPeriodScope {
  return typeof value === 'string' && VALID_PERIOD_SCOPES.has(value);
}

/**
 * Computes the current calendar month key ('YYYY-MM') in Asia/Ho_Chi_Minh (UTC+7).
 */
export function getVietnamCurrentMonthKey(nowMs: number = Date.now()): string {
  if (!Number.isFinite(nowMs)) {
    throw new Error('INVALID_REFERENCE_TIME: nowMs must be a finite epoch millisecond timestamp.');
  }
  const vnDate = new Date(nowMs + VN_OFFSET_MS);
  const year = vnDate.getUTCFullYear();
  const month = String(vnDate.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

/**
 * Validates a 'YYYY-MM' month key and resolves its exact closed-open [startMs, endMs)
 * epoch millisecond boundaries in Asia/Ho_Chi_Minh (UTC+7).
 */
export function resolveVietnamMonthRange(monthKey: string): VietnamMonthRange {
  const normalized = typeof monthKey === 'string' ? monthKey.trim() : '';
  if (!MONTH_KEY_PATTERN.test(normalized)) {
    throw new Error(
      `INVALID_ORDER_MONTH: Month "${String(monthKey ?? '')}" must match YYYY-MM (01-12).`
    );
  }

  const [yearStr, monthStr] = normalized.split('-');
  const year = Number.parseInt(yearStr, 10);
  const monthNum = Number.parseInt(monthStr, 10);
  if (!Number.isInteger(year) || year < 1970 || year > 9999) {
    throw new Error(`INVALID_ORDER_MONTH: Year in "${normalized}" must be between 1970 and 9999.`);
  }

  const startMs = Date.UTC(year, monthNum - 1, 1, 0, 0, 0, 0) - VN_OFFSET_MS;
  const endMs = Date.UTC(year, monthNum, 1, 0, 0, 0, 0) - VN_OFFSET_MS;

  return {
    month: normalized,
    startMs,
    endMs,
  };
}

/**
 * Computes the exact 60-calendar-day retention cutoff in Asia/Ho_Chi_Minh (UTC+7):
 * 00:00:00 +07:00 of the Vietnam calendar date corresponding to `referenceNowMs`, minus 60 days.
 */
export function resolveVietnamSixtyDayCutoffMs(referenceNowMs: number = Date.now()): number {
  if (!Number.isFinite(referenceNowMs)) {
    throw new Error(
      'INVALID_REFERENCE_TIME: referenceNowMs must be a finite epoch millisecond timestamp.'
    );
  }

  const vnShifted = referenceNowMs + VN_OFFSET_MS;
  const vnTodayMidnightShifted = Math.floor(vnShifted / DAY_MS) * DAY_MS;
  const vnTodayMidnightMs = vnTodayMidnightShifted - VN_OFFSET_MS;
  return vnTodayMidnightMs - 60 * DAY_MS;
}
