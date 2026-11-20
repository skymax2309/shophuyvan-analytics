/**
 * Standard API Response Envelope Contract (Rule 10 & 11)
 * Enforces uniform, structured JSON responses across all Cloudflare Worker routes.
 */

export interface PaginationMeta {
  readonly page: number;
  readonly limit: number;
  readonly total: number;
  readonly totalPages: number;
  readonly hasNext: boolean;
}

export interface CursorPaginationMeta {
  readonly nextCursor?: string;
  readonly hasMore: boolean;
  readonly count: number;
}

export interface ApiResponseMeta {
  readonly timestampIso: string;
  readonly requestId?: string;
  readonly pagination?: PaginationMeta | CursorPaginationMeta;
  readonly cached?: boolean;
}

export interface ApiSuccessResponse<T> {
  readonly success: true;
  readonly data: T;
  readonly meta?: ApiResponseMeta;
}

export interface ApiErrorDetail {
  readonly code: string;
  readonly message: string;
  readonly field?: string;
  readonly details?: unknown;
}

export interface ApiErrorResponse {
  readonly success: false;
  readonly error: ApiErrorDetail;
  readonly meta?: ApiResponseMeta;
}

export type ApiResponse<T> = ApiSuccessResponse<T> | ApiErrorResponse;

export const StandardErrorCodes = {
  BAD_REQUEST: 'BAD_REQUEST',
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  RATE_LIMITED: 'RATE_LIMITED',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  CHANNEL_AUTH_FAILED: 'CHANNEL_AUTH_FAILED',
  TOKEN_EXPIRED: 'TOKEN_EXPIRED',
  HMAC_SIGNATURE_INVALID: 'HMAC_SIGNATURE_INVALID',
  R2_STORAGE_ERROR: 'R2_STORAGE_ERROR',
  D1_TRANSACTION_FAILED: 'D1_TRANSACTION_FAILED',
} as const;

export type StandardErrorCode = typeof StandardErrorCodes[keyof typeof StandardErrorCodes];

export function createSuccessResponse<T>(
  data: T,
  pagination?: PaginationMeta | CursorPaginationMeta,
  cached = false
): ApiSuccessResponse<T> {
  return {
    success: true,
    data,
    meta: {
      timestampIso: new Date().toISOString(),
      pagination,
      cached,
    },
  };
}

export function createErrorResponse(
  code: string,
  message: string,
  details?: unknown
): ApiErrorResponse {
  return {
    success: false,
    error: {
      code,
      message,
      details,
    },
    meta: {
      timestampIso: new Date().toISOString(),
    },
  };
}
