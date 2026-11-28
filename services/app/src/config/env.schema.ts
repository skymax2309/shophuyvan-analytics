/**
 * Cloudflare Workers Runtime Environment & Bindings Validation Boundary (Rule 10 / Rule 28)
 * Validates D1 (DB), R2 (BUCKET), and Master Encryption Key bindings.
 */

export interface CloudflareEnv {
  readonly DB: D1Database;
  readonly BUCKET: R2Bucket;
  readonly REPORTS_BUCKET?: R2Bucket;
  readonly LOGS_BUCKET?: R2Bucket;
  readonly EVIDENCE_BUCKET?: R2Bucket;
  readonly OMIHUB_MASTER_ENCRYPTION_KEY?: string;
  readonly HISTORICAL_ENCRYPTION_KEYS?: string;
  readonly OMIHUB_JWT_SECRET?: string;
  readonly TIKTOK_BRIDGE_SECRET?: string;
  /** Dedicated catalog collector credential, never exposed to browser/frontend. Unset disables ingress. */
  readonly TIKTOK_CATALOG_BRIDGE_SECRET?: string;
  readonly OMIHUB_ENFORCE_AUTH?: string;
  readonly ENVIRONMENT?: 'development' | 'test' | 'production';
  readonly OMIHUB_API_BASE_URL?: string;
  readonly OMIHUB_WEB_BASE_URL?: string;
  readonly OMIHUB_REQUEST_TIMEOUT_MS?: string;
  readonly OMIHUB_DEFAULT_ORDERS_SCOPE?: string;
  readonly OMIHUB_OWNER_EMAIL?: string;
  readonly OMIHUB_OWNER_PROVISION_SECRET?: string;
  readonly OMIHUB_ENABLE_OWNER_SETUP?: string;
  readonly OMIHUB_ENABLE_MONTHLY_ARCHIVE?: string;
  readonly OMIHUB_ARCHIVE_PASSPHRASE?: string;
  readonly OMIHUB_OWNER_RECOVERY_KEY?: string;
  readonly OMIHUB_DRIVE_OAUTH_CLIENT_ID?: string;
  readonly OMIHUB_DRIVE_OAUTH_CLIENT_SECRET?: string;
  readonly OMIHUB_DRIVE_OAUTH_REFRESH_TOKEN?: string;
  readonly OMIHUB_DRIVE_FOLDER_ID?: string;
  readonly D1_QUOTA_CONTRACT_R2?: R2Bucket;
  readonly D1_QUOTA_HMAC_KEY?: string;
  readonly D1_QUOTA_HMAC_KEY_ID?: string;
  readonly D1_QUOTA_CONTRACT_KEY?: string;
  readonly D1_QUOTA_ACCOUNT_ID?: string;
  readonly CLOUDFLARE_ACCOUNT_ID?: string;
  readonly D1_QUOTA_IG_SNAPSHOT_JSON?: string;
  readonly D1_QUOTA_SNAPSHOT_TTL_MS?: string;
  readonly D1_QUOTA_SIMULATED_LEVEL?: string;
  readonly D1_QUOTA_SIMULATED_READ_PERCENT?: string;
  readonly D1_QUOTA_SIMULATED_WRITE_PERCENT?: string;
}

export type DefaultOrdersScope = 'current_month' | 'all';

/**
 * Resolves the default orders listing scope with a safe fallback to current Vietnam month.
 */
export function resolveDefaultOrdersScope(
  env?: Pick<CloudflareEnv, 'OMIHUB_DEFAULT_ORDERS_SCOPE'> | null
): DefaultOrdersScope {
  const normalized = String(env?.OMIHUB_DEFAULT_ORDERS_SCOPE ?? '').trim().toLowerCase();
  return normalized === 'all' ? 'all' : 'current_month';
}

export interface ValidatedWorkerConfig {
  readonly environment: 'development' | 'test' | 'production';
  readonly apiBaseUrl: string;
  readonly webBaseUrl: string;
  readonly requestTimeoutMs: number;
  readonly hasMasterEncryptionKey: boolean;
  readonly enforceAuth: boolean;
}

/**
 * Validates Cloudflare Workers env bindings at request/bootstrap boundary.
 */
export function validateCloudflareEnv(env: unknown): CloudflareEnv {
  if (!env || typeof env !== 'object') {
    throw new Error('INVALID_WORKER_ENV: Worker environment bindings object is missing or null.');
  }

  const candidate = env as Partial<CloudflareEnv>;

  // Validate D1 Database Binding
  if (!candidate.DB || typeof candidate.DB !== 'object' || typeof candidate.DB.prepare !== 'function') {
    throw new Error('MISSING_D1_BINDING: Cloudflare D1 binding "DB" is missing or invalid.');
  }

  // Validate R2 Bucket Binding
  if (!candidate.BUCKET || typeof candidate.BUCKET !== 'object' || typeof candidate.BUCKET.get !== 'function') {
    throw new Error('MISSING_R2_BINDING: Cloudflare R2 binding "BUCKET" is missing or invalid.');
  }

  return candidate as CloudflareEnv;
}

/**
 * Resolves configuration parameters with safe fallbacks
 */
export function resolveWorkerConfig(env: CloudflareEnv): ValidatedWorkerConfig {
  const environment = env.ENVIRONMENT ?? 'production';
  const apiBaseUrl = env.OMIHUB_API_BASE_URL?.trim() || 'https://huyvan-worker-api.nghiemchihuy.workers.dev';
  const webBaseUrl = env.OMIHUB_WEB_BASE_URL?.trim() || 'https://shophuyvan-analytics.nghiemchihuy.workers.dev';

  let requestTimeoutMs = 15000;
  if (env.OMIHUB_REQUEST_TIMEOUT_MS) {
    const parsed = Number.parseInt(env.OMIHUB_REQUEST_TIMEOUT_MS, 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      requestTimeoutMs = parsed;
    }
  }

  return {
    environment,
    apiBaseUrl,
    webBaseUrl,
    requestTimeoutMs,
    hasMasterEncryptionKey: Boolean(env.OMIHUB_MASTER_ENCRYPTION_KEY && env.OMIHUB_MASTER_ENCRYPTION_KEY.length >= 16),
    enforceAuth: environment === 'production' || env.OMIHUB_ENFORCE_AUTH !== 'false',
  };
}
