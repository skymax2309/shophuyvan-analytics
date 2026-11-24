/**
 * Authoritative Marketplace Order Source Timestamp Utilities
 *
 * Separates authoritative provider creation time (`providerCreatedAt` -> `orders.created_at`)
 * from provider event/update time (`providerEventTimestamp` -> `order_event_cursors.last_event_ts`)
 * and local ingestion time (`updated_at` / R2 `ingestedAt`).
 *
 * Strictly fail-closed: NEVER fabricates `Date.now()` when a source timestamp is missing,
 * zero, non-finite, malformed, or timezone-ambiguous.
 */

export const UNVERIFIED_ORDER_CREATED_AT_MS = 0;

export type OrderSourceCreatedAtStatus = 'VERIFIED_SOURCE' | 'PENDING_SOURCE_VERIFICATION';

const DEFAULT_MIN_EPOCH_MS = Date.UTC(2015, 0, 1);
const DEFAULT_MAX_EPOCH_MS = Date.UTC(2100, 0, 1);
const LAZADA_SPACE_OFFSET_RE =
  /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)\s*([+-]\d{2}):?(\d{2})$/;
const STRICT_EXPLICIT_TZ_ISO_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?)?(Z|z|[+-]\d{2}:\d{2})$/;

export interface ParseAuthoritativeTimestampOptions {
  readonly minEpochMs?: number;
  readonly maxEpochMs?: number;
  readonly maxFutureSkewMs?: number;
  readonly nowMs?: number;
}

function validateCalendarDateParts(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number
): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) return false;
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day &&
    check.getUTCHours() === hour &&
    check.getUTCMinutes() === minute &&
    check.getUTCSeconds() === second
  );
}

/**
 * Parses an authoritative marketplace timestamp into UTC epoch milliseconds.
 *
 * Accepted inputs:
 * - Finite positive numbers (Unix seconds `< 1e12` normalized to ms; Unix ms `>= 1e12`)
 * - Numeric strings representing Unix seconds or milliseconds
 * - ISO-8601 / RFC-3339 strings WITH explicit timezone (`Z` or `+HH:MM` / `-HH:MM`)
 * - Lazada offset strings (`YYYY-MM-DD HH:mm:ss +0700` or `+07:00`)
 *
 * Returns `null` for missing, empty, zero, non-finite, invalid calendar dates,
 * out-of-bounds epochs, or timezone-ambiguous strings. NEVER falls back to `Date.now()`.
 */
export function parseAuthoritativeProviderTimestampMs(
  raw: unknown,
  options: ParseAuthoritativeTimestampOptions = {}
): number | null {
  if (raw === null || raw === undefined || raw === '' || typeof raw === 'boolean') {
    return null;
  }

  const minEpochMs = options.minEpochMs ?? DEFAULT_MIN_EPOCH_MS;
  const maxEpochMs = options.maxEpochMs ?? DEFAULT_MAX_EPOCH_MS;
  const nowMs = options.nowMs ?? Date.now();
  const effectiveMaxMs =
    options.maxFutureSkewMs !== undefined
      ? Math.min(maxEpochMs, nowMs + options.maxFutureSkewMs)
      : maxEpochMs;

  let ms = NaN;

  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) return null;
    ms = raw < 1_000_000_000_000 ? Math.trunc(raw * 1000) : Math.trunc(raw);
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;

    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      if (!/^\d{10,13}(?:\.\d+)?$/.test(trimmed)) {
        return null;
      }
      const num = Number(trimmed);
      if (!Number.isFinite(num) || num <= 0) return null;
      ms = num < 1_000_000_000_000 ? Math.trunc(num * 1000) : Math.trunc(num);
    } else {
      let normalized = trimmed;
      const lzdMatch = LAZADA_SPACE_OFFSET_RE.exec(trimmed);
      if (lzdMatch) {
        normalized = `${lzdMatch[1]}-${lzdMatch[2]}-${lzdMatch[3]}T${lzdMatch[4]}:${lzdMatch[5]}:${lzdMatch[6]}${lzdMatch[7]}:${lzdMatch[8]}`;
      } else {
        // Normalize trailing +HHMM / -HHMM without colon on T-separated ISO strings (e.g. 2026-11-23T10:00:00+0700)
        normalized = trimmed.replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
      }

      const isoMatch = STRICT_EXPLICIT_TZ_ISO_RE.exec(normalized);
      if (!isoMatch) {
        return null;
      }
      const year = Number(isoMatch[1]);
      const month = Number(isoMatch[2]);
      const day = Number(isoMatch[3]);
      const hour = Number(isoMatch[4] ?? '00');
      const minute = Number(isoMatch[5] ?? '00');
      const second = Number(isoMatch[6] ?? '00');
      if (!validateCalendarDateParts(year, month, day, hour, minute, second)) {
        return null;
      }
      const parsed = Date.parse(normalized);
      if (!Number.isFinite(parsed)) return null;
      ms = Math.trunc(parsed);
    }
  } else {
    return null;
  }

  if (!Number.isFinite(ms) || ms < minEpochMs || ms > effectiveMaxMs) {
    return null;
  }
  return ms;
}

/**
 * Formats an authoritative provider timestamp into canonical UTC ISO string,
 * or returns `undefined` when missing/invalid (never fabricates `new Date().toISOString()`).
 */
export function toAuthoritativeIsoString(
  raw: unknown,
  options: ParseAuthoritativeTimestampOptions = {}
): string | undefined {
  const ms = parseAuthoritativeProviderTimestampMs(raw, options);
  return ms !== null ? new Date(ms).toISOString() : undefined;
}

/**
 * Resolves explicit source creation verification status for a stored `orders.created_at` value.
 */
export function resolveOrderSourceCreatedAtStatus(createdAtMs: unknown): OrderSourceCreatedAtStatus {
  const num = Number(createdAtMs);
  return Number.isFinite(num) && num > 0 ? 'VERIFIED_SOURCE' : 'PENDING_SOURCE_VERIFICATION';
}
