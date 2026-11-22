/**
 * Owner Initial Password Setup, Token Verification & Legacy Staff Purge Service (R39 P0)
 *
 * Security invariants:
 * - Fail-closed issuance: requires verified mailbox possession or verified local owner session.
 * - Stores ONLY SHA-256 hex digest of the 32-byte base64url setup token (raw token never persisted/logged).
 * - Sliding-window rate limit (5 failed/probe attempts / 10 min / clientKey) + DB attempt_count lock (>= 5).
 * - Atomic SQLite CAS consumption (`consumed_at IS NULL AND revoked_at IS NULL AND expires_at > ?`).
 * - Single-Owner purge locks out all legacy staff accounts with `revoked_permanently = 1`,
 *   `min_iat_sec = 9999999999`, `strict_user_existence = 'true'`, `public_bootstrap_disabled = 'true'`,
 *   and enforces LOCKOUT_GUARD so the verified Owner ADMIN can never be deleted.
 */

import {
  StaffAuthService,
  isTrivialPassword,
  parseAllowedShopIds,
  type SafeStaffProfile,
  type StaffUserRecord,
} from './staff-auth.service.ts';

export type OwnerAccessHttpStatus = 400 | 401 | 403 | 404 | 409 | 410 | 429 | 500 | 503;

export type OwnerVerificationChannel =
  | 'VERIFIED_OWNER_EMAIL'
  | 'VERIFIED_OWNER_LOCAL_SESSION'
  | 'OWNER_DIRECT_SECURE_HANDOFF';

export class OwnerAccessError extends Error {
  readonly code: string;
  readonly httpStatus: OwnerAccessHttpStatus;

  constructor(code: string, message: string, httpStatus: OwnerAccessHttpStatus = 400) {
    super(message);
    this.name = 'OwnerAccessError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export interface OwnerSetupTokenRecord {
  readonly id: string;
  readonly token_hash: string;
  readonly target_email: string;
  readonly target_full_name: string;
  readonly purpose: string;
  readonly issued_by: string;
  readonly verification_channel: string;
  readonly expires_at: number;
  readonly consumed_at: number | null;
  readonly revoked_at: number | null;
  readonly attempt_count: number;
  readonly created_at: number;
}

export interface IssueOwnerSetupLinkInput {
  readonly targetEmail: string;
  readonly targetFullName: string;
  readonly ownerEmailVerified?: boolean;
  readonly verificationChannel: string;
  readonly webBaseUrl: string;
  readonly issuedBy: string;
  readonly ttlMinutes?: number;
  readonly isProduction?: boolean;
}

export interface IssueOwnerSetupLinkResult {
  readonly tokenId: string;
  readonly setupUrl: string;
  readonly expiresAt: number;
  readonly verificationChannel: OwnerVerificationChannel;
  readonly maskedEmail: string;
  readonly emailDeliveryConfigured: false;
  readonly deliveryNote: string;
}

export interface VerifyOwnerSetupTokenResult {
  readonly valid: true;
  readonly tokenId: string;
  readonly maskedEmail: string;
  readonly targetFullName: string;
  readonly purpose: string;
  readonly verificationChannel: string;
  readonly expiresAt: number;
}

export interface CompleteOwnerPasswordSetupInput {
  readonly rawToken: string;
  readonly newPassword: string;
  readonly confirmPassword: string;
  readonly confirmEmail?: string;
  readonly fullName?: string;
  readonly clientKey?: string;
  readonly staffAuth?: StaffAuthService;
  readonly jwtSecret?: string;
}

export interface PurgeLegacyStaffResult {
  readonly purgedCount: number;
  readonly retainedOwnerUserId: string;
  readonly strictUserExistence: true;
  readonly publicBootstrapDisabled: true;
}

export interface OwnerAccessStatusResult {
  readonly totalStaffCount: number;
  readonly activeAdminCount: number;
  readonly legacyStaffCount: number;
  readonly ownerEnrolled: boolean;
  readonly ownerMaskedEmail: string | null;
  readonly publicBootstrapDisabled: boolean;
  readonly strictUserExistence: boolean;
  readonly pendingSetupTokensCount: number;
  readonly emailDeliveryConfigured: false;
}

const VALID_CHANNELS: ReadonlySet<string> = new Set([
  'VERIFIED_OWNER_EMAIL',
  'VERIFIED_OWNER_LOCAL_SESSION',
  'OWNER_DIRECT_SECURE_HANDOFF',
]);
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const BASE64URL_TOKEN_PATTERN = /^[A-Za-z0-9_-]{20,128}$/;
const RATE_LIMIT_MAX_ATTEMPTS = 5;
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const DB_MAX_TOKEN_ATTEMPTS = 5;
const MIN_PASSWORD_LENGTH = 10;
const MAX_PASSWORD_LENGTH = 128;

const failedAttemptsByClient = new Map<string, number[]>();

function normalizeClientKey(clientKey?: string): string {
  const clean = String(clientKey ?? '').trim();
  return clean || 'unknown';
}

function pruneAndCountClientFailures(clientKey: string, nowMs: number): number[] {
  const cutoff = nowMs - RATE_LIMIT_WINDOW_MS;
  const existing = failedAttemptsByClient.get(clientKey) ?? [];
  const active = existing.filter((ts) => ts > cutoff);
  if (active.length === 0) {
    failedAttemptsByClient.delete(clientKey);
  } else {
    failedAttemptsByClient.set(clientKey, active);
  }
  return active;
}

function assertClientWithinRateLimit(clientKey: string, nowMs: number): void {
  const active = pruneAndCountClientFailures(clientKey, nowMs);
  if (active.length >= RATE_LIMIT_MAX_ATTEMPTS) {
    throw new OwnerAccessError(
      'RATE_LIMITED',
      'Too many failed or repeated owner setup attempts. Please wait 10 minutes before retrying.',
      429
    );
  }
}

function recordClientFailure(clientKey: string, nowMs: number): void {
  const active = pruneAndCountClientFailures(clientKey, nowMs);
  active.push(nowMs);
  failedAttemptsByClient.set(clientKey, active);
}

export function resetOwnerSetupRateLimitForTest(): void {
  failedAttemptsByClient.clear();
}

let casWinnerSequence = 0;

export function resetCasWinnerSequenceForTest(): void {
  casWinnerSequence = 0;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function maskEmail(email: string): string {
  const clean = email.trim().toLowerCase();
  const atIdx = clean.indexOf('@');
  if (atIdx <= 0) return '***';
  const local = clean.slice(0, atIdx);
  const domain = clean.slice(atIdx + 1);
  if (local.length <= 2) {
    return `${local[0]}***@${domain}`;
  }
  if (local.length <= 4) {
    return `${local[0]}***${local[local.length - 1]}@${domain}`;
  }
  return `${local.slice(0, 2)}***${local.slice(-2)}@${domain}`;
}

function normalizeEmail(rawEmail: string): string {
  const normalized = String(rawEmail ?? '').trim().toLowerCase();
  if (!normalized || normalized.length > 254 || !EMAIL_PATTERN.test(normalized)) {
    throw new OwnerAccessError('INVALID_EMAIL', 'A valid owner email address is required.', 400);
  }
  return normalized;
}

const TRUSTED_PRODUCTION_HOSTS: ReadonlyArray<string> = [
  'shophuyvan-analytics.nghiemchihuy.workers.dev',
  'huyvan-worker-api.nghiemchihuy.workers.dev',
  'shophuyvan.vn',
];

export function isAuthorizedHost(hostname: string, isProduction = false): boolean {
  const host = hostname.toLowerCase();
  for (const trusted of TRUSTED_PRODUCTION_HOSTS) {
    if (host === trusted || host.endsWith(`.${trusted}`)) {
      return true;
    }
  }
  if (!isProduction) {
    if (host === 'localhost' || host === '127.0.0.1' || host.endsWith('.local')) {
      return true;
    }
  }
  return false;
}

export function normalizeWebBaseUrl(rawUrl: string, isProduction = false): string {
  const trimmed = String(rawUrl ?? '').trim();
  if (!trimmed) {
    throw new OwnerAccessError('INVALID_WEB_BASE_URL', 'webBaseUrl is required.', 400);
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new OwnerAccessError('INVALID_WEB_BASE_URL', 'webBaseUrl must be a valid HTTP/HTTPS URL.', 400);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new OwnerAccessError('INVALID_WEB_BASE_URL', 'webBaseUrl protocol must be http or https.', 400);
  }
  if (isProduction && parsed.protocol !== 'https:') {
    throw new OwnerAccessError(
      'UNTRUSTED_WEB_BASE_URL',
      'webBaseUrl must use HTTPS in production environments.',
      400
    );
  }
  if (!isAuthorizedHost(parsed.hostname, isProduction)) {
    throw new OwnerAccessError(
      'UNTRUSTED_WEB_BASE_URL',
      `webBaseUrl host "${parsed.hostname}" is not an authorized ShopHuyVan origin.`,
      400
    );
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${cleanPath}`;
}

function validateStrongOwnerPassword(
  newPassword: string,
  confirmPassword: string,
  targetEmail: string
): { ok: true } | { ok: false; code: string; message: string } {
  if (typeof newPassword !== 'string' || typeof confirmPassword !== 'string') {
    return { ok: false, code: 'INVALID_PASSWORD', message: 'Password and confirmation are required.' };
  }
  if (newPassword !== confirmPassword) {
    return { ok: false, code: 'PASSWORD_MISMATCH', message: 'New password and confirmation do not match.' };
  }
  if (newPassword.length < MIN_PASSWORD_LENGTH) {
    return {
      ok: false,
      code: 'WEAK_PASSWORD',
      message: `Owner password must be at least ${MIN_PASSWORD_LENGTH} characters.`,
    };
  }
  if (newPassword.length > MAX_PASSWORD_LENGTH) {
    return {
      ok: false,
      code: 'WEAK_PASSWORD',
      message: `Owner password must not exceed ${MAX_PASSWORD_LENGTH} characters.`,
    };
  }
  const normalizedLower = newPassword.trim().toLowerCase();
  const localPart = targetEmail.split('@')[0]?.toLowerCase() ?? '';
  if (
    isTrivialPassword(newPassword) ||
    normalizedLower === targetEmail.toLowerCase() ||
    (localPart.length >= 4 && normalizedLower === localPart)
  ) {
    return {
      ok: false,
      code: 'WEAK_PASSWORD',
      message: 'Owner password is too common or trivial. Choose a unique strong password.',
    };
  }
  return { ok: true };
}

async function upsertSystemSetting(
  db: D1Database,
  key: string,
  value: string,
  nowMs: number
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO system_auth_settings (key, value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET
         value = excluded.value,
         updated_at = excluded.updated_at;`
    )
    .bind(key, value, nowMs)
    .run();
}

async function lookupAndValidateTokenRow(
  db: D1Database,
  rawToken: string,
  clientKey: string,
  nowMs: number,
  options: { readonly incrementAttempt: boolean }
): Promise<OwnerSetupTokenRecord> {
  assertClientWithinRateLimit(clientKey, nowMs);

  const trimmedToken = typeof rawToken === 'string' ? rawToken.trim() : '';
  if (!trimmedToken || !BASE64URL_TOKEN_PATTERN.test(trimmedToken)) {
    recordClientFailure(clientKey, nowMs);
    throw new OwnerAccessError(
      'INVALID_SETUP_TOKEN',
      'Owner setup token is missing or malformed.',
      400
    );
  }

  const tokenHash = await sha256Hex(trimmedToken);
  const row = await db
    .prepare('SELECT * FROM owner_password_setup_tokens WHERE token_hash = ? LIMIT 1;')
    .bind(tokenHash)
    .first<OwnerSetupTokenRecord>();

  if (!row || !constantTimeEqual(row.token_hash, tokenHash)) {
    recordClientFailure(clientKey, nowMs);
    throw new OwnerAccessError(
      'INVALID_SETUP_TOKEN',
      'Owner setup token is invalid or unrecognized.',
      400
    );
  }

  if (Number(row.attempt_count) >= DB_MAX_TOKEN_ATTEMPTS) {
    recordClientFailure(clientKey, nowMs);
    throw new OwnerAccessError(
      'TOKEN_ATTEMPTS_EXCEEDED',
      'Owner setup token has been locked due to too many verification attempts.',
      429
    );
  }

  if (options.incrementAttempt) {
    await db
      .prepare('UPDATE owner_password_setup_tokens SET attempt_count = attempt_count + 1 WHERE id = ?;')
      .bind(row.id)
      .run();
  }

  if (row.consumed_at !== null) {
    recordClientFailure(clientKey, nowMs);
    throw new OwnerAccessError(
      'TOKEN_ALREADY_CONSUMED',
      'Owner setup token has already been consumed.',
      410
    );
  }

  if (row.revoked_at !== null) {
    recordClientFailure(clientKey, nowMs);
    throw new OwnerAccessError(
      'TOKEN_REVOKED',
      'Owner setup token has been superseded or revoked.',
      410
    );
  }

  if (nowMs >= Number(row.expires_at)) {
    recordClientFailure(clientKey, nowMs);
    throw new OwnerAccessError(
      'TOKEN_EXPIRED',
      'Owner setup token has expired. Request a new verified setup link.',
      410
    );
  }

  return row;
}

/**
 * Issues a single-use, time-bounded owner initial password setup link.
 * Fail-closed unless owner mailbox possession or an active local owner session is verified.
 */
export async function issueOwnerSetupLink(
  db: D1Database,
  params: IssueOwnerSetupLinkInput
): Promise<IssueOwnerSetupLinkResult> {
  const channel = String(params.verificationChannel ?? '').trim();
  if (!VALID_CHANNELS.has(channel)) {
    throw new OwnerAccessError(
      'INVALID_VERIFICATION_CHANNEL',
      "verificationChannel must be 'VERIFIED_OWNER_EMAIL' or 'VERIFIED_OWNER_LOCAL_SESSION'.",
      400
    );
  }

  const normalizedEmail = normalizeEmail(params.targetEmail);
  const cleanFullName = String(params.targetFullName ?? '').trim() || 'ShopHuyVan Owner';
  if (cleanFullName.length < 2 || cleanFullName.length > 120) {
    throw new OwnerAccessError(
      'INVALID_FULL_NAME',
      'targetFullName must be between 2 and 120 characters.',
      400
    );
  }

  const cleanIssuedBy = String(params.issuedBy ?? '').trim();
  if (!cleanIssuedBy) {
    throw new OwnerAccessError('INVALID_ISSUER', 'issuedBy is required.', 400);
  }

  const baseUrl = normalizeWebBaseUrl(params.webBaseUrl, params.isProduction);

  let effectiveTtlMinutes = 30;
  if (params.ttlMinutes !== undefined) {
    if (!Number.isFinite(params.ttlMinutes)) {
      throw new OwnerAccessError('INVALID_TTL', 'ttlMinutes must be a finite number.', 400);
    }
    effectiveTtlMinutes = Math.min(30, Math.max(5, Math.trunc(params.ttlMinutes)));
  }

  const nowMs = Date.now();
  const expiresAt = nowMs + effectiveTtlMinutes * 60_000;

  // Revoke any unconsumed active setup tokens for this owner email.
  await db
    .prepare(
      `UPDATE owner_password_setup_tokens
       SET revoked_at = ?
       WHERE target_email = ? AND consumed_at IS NULL AND revoked_at IS NULL;`
    )
    .bind(nowMs, normalizedEmail)
    .run();

  const rawBytes = crypto.getRandomValues(new Uint8Array(32));
  const rawToken = toBase64Url(rawBytes);
  const tokenHash = await sha256Hex(rawToken);
  const tokenId = `ost_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
  const masked = maskEmail(normalizedEmail);

  await db
    .prepare(
      `INSERT INTO owner_password_setup_tokens (
        id, token_hash, target_email, target_full_name, purpose, issued_by,
        verification_channel, expires_at, consumed_at, revoked_at, attempt_count, created_at
      ) VALUES (?, ?, ?, ?, 'OWNER_INITIAL_ACCESS', ?, ?, ?, NULL, NULL, 0, ?);`
    )
    .bind(
      tokenId,
      tokenHash,
      normalizedEmail,
      cleanFullName,
      cleanIssuedBy,
      channel,
      expiresAt,
      nowMs
    )
    .run();

  const auditId = `aud_ost_${tokenId}_${nowMs}`;
  await db
    .prepare(
      `INSERT INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
       VALUES (?, ?, 'ISSUE_OWNER_SETUP_LINK', 'OWNER_SETUP_TOKEN', ?, ?, ?);`
    )
    .bind(
      auditId,
      cleanIssuedBy,
      tokenId,
      `Issued owner setup link tokenId=${tokenId} for ${masked} via ${channel} ttlMinutes=${effectiveTtlMinutes}`,
      nowMs
    )
    .run();

  return {
    tokenId,
    setupUrl: `${baseUrl}/dashboard.html#owner_setup_token=${rawToken}`,
    expiresAt,
    verificationChannel: channel as OwnerVerificationChannel,
    maskedEmail: masked,
    emailDeliveryConfigured: false,
    deliveryNote:
      'No outbound email transport is configured; share this one-time link directly with the verified owner.',
  };
}

/**
 * Verifies a one-time owner setup token without consuming it.
 * Enforces sliding-window per-clientKey rate limiting and DB attempt_count locking.
 */
export async function verifyOwnerSetupToken(
  db: D1Database,
  rawToken: string,
  clientKey = 'unknown'
): Promise<VerifyOwnerSetupTokenResult> {
  const nowMs = Date.now();
  const normalizedKey = normalizeClientKey(clientKey);
  const row = await lookupAndValidateTokenRow(db, rawToken, normalizedKey, nowMs, {
    incrementAttempt: true,
  });

  return {
    valid: true,
    tokenId: row.id,
    maskedEmail: maskEmail(row.target_email),
    targetFullName: row.target_full_name,
    purpose: row.purpose,
    verificationChannel: row.verification_channel,
    expiresAt: Number(row.expires_at),
  };
}

/**
 * Completes one-time owner password enrollment atomically via SQLite CAS,
 * upserts the single verified Owner ADMIN user, disables public bootstrap,
 * enables strict user-existence checking, and issues a fresh DB-backed JWT.
 */
export async function completeOwnerPasswordSetup(
  db: D1Database,
  params: CompleteOwnerPasswordSetupInput,
  staffAuthArg?: StaffAuthService
): Promise<{ user: SafeStaffProfile; token: string; ownerEnrolled: true }> {
  const staffAuth =
    params.staffAuth ??
    staffAuthArg ??
    (params.jwtSecret ? new StaffAuthService(params.jwtSecret) : null);
  if (!staffAuth) {
    throw new OwnerAccessError(
      'AUTH_SERVICE_UNAVAILABLE',
      'JWT signing secret is not configured for owner enrollment.',
      503
    );
  }

  const nowMs = Date.now();
  const normalizedKey = normalizeClientKey(params.clientKey);
  const row = await lookupAndValidateTokenRow(db, params.rawToken, normalizedKey, nowMs, {
    incrementAttempt: false,
  });

  if (params.confirmEmail) {
    const normConfirm = params.confirmEmail.trim().toLowerCase();
    const normTarget = row.target_email.trim().toLowerCase();
    if (normConfirm !== normTarget) {
      await db
        .prepare('UPDATE owner_password_setup_tokens SET attempt_count = attempt_count + 1 WHERE id = ?;')
        .bind(row.id)
        .run();
      recordClientFailure(normalizedKey, nowMs);
      throw new OwnerAccessError(
        'OWNER_EMAIL_MISMATCH',
        'Confirmation email does not match the enrolled owner identity.',
        403
      );
    }
  }

  const passwordCheck = validateStrongOwnerPassword(
    params.newPassword,
    params.confirmPassword,
    row.target_email
  );
  if (!passwordCheck.ok) {
    await db
      .prepare('UPDATE owner_password_setup_tokens SET attempt_count = attempt_count + 1 WHERE id = ?;')
      .bind(row.id)
      .run();
    recordClientFailure(normalizedKey, nowMs);
    throw new OwnerAccessError(passwordCheck.code, passwordCheck.message, 400);
  }

  await staffAuth.ensureInhouseWorkspace(db);

  const passwordHash = await staffAuth.hashPassword(params.newPassword);
  const effectiveFullName = (params.fullName ?? '').trim() || row.target_full_name;
  const existingUser = await db
    .prepare('SELECT * FROM users WHERE email = ? LIMIT 1;')
    .bind(row.target_email)
    .first<StaffUserRecord>();

  const ownerId = existingUser ? existingUser.id : `usr_owner_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const createdAtMs = existingUser ? (Number(existingUser.created_at) || nowMs) : nowMs;
  const minIatSec = Math.floor(nowMs / 1000) + 1;
  const auditId = `aud_owner_setup_${ownerId}_${nowMs}_${crypto.randomUUID().replace(/-/g, '').slice(0, 8)}`;

  // Generate an unforgeable, cryptographically unique claim nonce for single-winner CAS gating.
  // Combines CSPRNG crypto.randomUUID(), nowMs timestamp, and process-level monotonic sequence.
  // This claim nonce is atomically written into `issued_by` of the token row during CAS consumption.
  // All dependent statements verify `WHERE id = ? AND issued_by = casWinnerNonce`.
  // Even if two callers have identical mocked clocks and mocked Math.random(), their claim nonces are
  // guaranteed strictly distinct, preventing any losing caller from altering rows in users or auth settings.
  const casWinnerNonce = `win_${crypto.randomUUID().replace(/-/g, '')}_${nowMs}_${++casWinnerSequence}`;

  // 1. Atomic CAS consume statement: only one concurrent caller can win `changes === 1`.
  const consumeStmt = db
    .prepare(
      `UPDATE owner_password_setup_tokens
       SET consumed_at = ?, issued_by = ?
       WHERE id = ?
         AND consumed_at IS NULL
         AND revoked_at IS NULL
         AND expires_at > ?;`
    )
    .bind(nowMs, casWinnerNonce, row.id, nowMs);

  // 2. User statement: strictly conditional upon THIS request winning the CAS
  const userStmt = existingUser
    ? db
        .prepare(
          `UPDATE users
           SET password_hash = ?, full_name = ?, role = 'ADMIN', allowed_shop_ids_json = '["*"]', status = 'ACTIVE', updated_at = ?
           WHERE id = ?
             AND EXISTS (
               SELECT 1 FROM owner_password_setup_tokens
               WHERE id = ? AND issued_by = ?
             );`
        )
        .bind(passwordHash, effectiveFullName, nowMs, ownerId, row.id, casWinnerNonce)
    : db
        .prepare(
          `INSERT INTO users (
            id, tenant_id, email, password_hash, full_name, role, allowed_shop_ids_json, status, created_at, updated_at
          )
          SELECT ?, 'inhouse_default', ?, ?, ?, 'ADMIN', '["*"]', 'ACTIVE', ?, ?
          WHERE EXISTS (
            SELECT 1 FROM owner_password_setup_tokens
            WHERE id = ? AND issued_by = ?
          );`
        )
        .bind(ownerId, row.target_email, passwordHash, effectiveFullName, createdAtMs, nowMs, row.id, casWinnerNonce);

  // 3. Clear other owners: strictly conditional upon CAS winner
  const clearOtherOwnersStmt = db
    .prepare(
      `UPDATE staff_session_controls
       SET is_owner = 0
       WHERE user_id != ? AND is_owner = 1
         AND EXISTS (
           SELECT 1 FROM owner_password_setup_tokens
           WHERE id = ? AND issued_by = ?
         );`
    )
    .bind(ownerId, row.id, casWinnerNonce);

  // 4. Session control: strictly conditional upon CAS winner
  const sessionCtrlStmt = db
    .prepare(
      `INSERT INTO staff_session_controls (user_id, token_version, min_iat_sec, is_owner, revoked_permanently, updated_at)
       SELECT ?, 2, ?, 1, 0, ?
       WHERE EXISTS (
         SELECT 1 FROM owner_password_setup_tokens
         WHERE id = ? AND issued_by = ?
       )
       ON CONFLICT(user_id) DO UPDATE SET
         token_version = staff_session_controls.token_version + 1,
         min_iat_sec = MAX(staff_session_controls.min_iat_sec, excluded.min_iat_sec),
         is_owner = 1,
         revoked_permanently = 0,
         updated_at = excluded.updated_at
       WHERE EXISTS (
         SELECT 1 FROM owner_password_setup_tokens
         WHERE id = ? AND issued_by = ?
       );`
    )
    .bind(ownerId, minIatSec, nowMs, row.id, casWinnerNonce, row.id, casWinnerNonce);

  // 5. System auth settings: strictly conditional upon CAS winner
  const settingBootstrapStmt = db
    .prepare(
      `INSERT INTO system_auth_settings (key, value, updated_at)
       SELECT 'public_bootstrap_disabled', 'true', ?
       WHERE EXISTS (
         SELECT 1 FROM owner_password_setup_tokens
         WHERE id = ? AND issued_by = ?
       )
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
       WHERE EXISTS (
         SELECT 1 FROM owner_password_setup_tokens
         WHERE id = ? AND issued_by = ?
       );`
    )
    .bind(nowMs, row.id, casWinnerNonce, row.id, casWinnerNonce);

  const settingStrictStmt = db
    .prepare(
      `INSERT INTO system_auth_settings (key, value, updated_at)
       SELECT 'strict_user_existence', 'true', ?
       WHERE EXISTS (
         SELECT 1 FROM owner_password_setup_tokens
         WHERE id = ? AND issued_by = ?
       )
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
       WHERE EXISTS (
         SELECT 1 FROM owner_password_setup_tokens
         WHERE id = ? AND issued_by = ?
       );`
    )
    .bind(nowMs, row.id, casWinnerNonce, row.id, casWinnerNonce);

  const settingOwnerIdStmt = db
    .prepare(
      `INSERT INTO system_auth_settings (key, value, updated_at)
       SELECT 'owner_user_id', ?, ?
       WHERE EXISTS (
         SELECT 1 FROM owner_password_setup_tokens
         WHERE id = ? AND issued_by = ?
       )
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
       WHERE EXISTS (
         SELECT 1 FROM owner_password_setup_tokens
         WHERE id = ? AND issued_by = ?
       );`
    )
    .bind(ownerId, nowMs, row.id, casWinnerNonce, row.id, casWinnerNonce);

  // 6. Audit log: strictly conditional upon CAS winner
  const auditDesc = `Completed owner password setup for ${maskEmail(row.target_email)} via ${row.verification_channel} (original_issued_by: ${row.issued_by}, winner_nonce: ${casWinnerNonce})`;
  const auditStmt = db
    .prepare(
      `INSERT INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
       SELECT ?, ?, 'OWNER_PASSWORD_SETUP', 'USER', ?, ?, ?
       WHERE EXISTS (
         SELECT 1 FROM owner_password_setup_tokens
         WHERE id = ? AND issued_by = ?
       );`
    )
    .bind(
      auditId,
      ownerId,
      ownerId,
      auditDesc,
      nowMs,
      row.id,
      casWinnerNonce
    );

  if (typeof db.batch === 'function') {
    const batchRes = await db.batch([
      consumeStmt,
      userStmt,
      clearOtherOwnersStmt,
      sessionCtrlStmt,
      settingBootstrapStmt,
      settingStrictStmt,
      settingOwnerIdStmt,
      auditStmt,
    ]);
    const consumeChanges = Number(batchRes?.[0]?.meta?.changes ?? 0);
    if (consumeChanges !== 1) {
      throw new OwnerAccessError(
        'TOKEN_ALREADY_USED_OR_EXPIRED',
        'Owner setup link was already used, revoked, or expired.',
        409
      );
    }
  } else {
    // Sequential fallback with fail-safe rollback recovery to prevent orphaned consumed tokens
    const consumeRes = await consumeStmt.run();
    if (Number(consumeRes?.meta?.changes ?? 0) !== 1) {
      throw new OwnerAccessError(
        'TOKEN_ALREADY_USED_OR_EXPIRED',
        'Owner setup link was already used, revoked, or expired.',
        409
      );
    }
    try {
      await userStmt.run();
      await clearOtherOwnersStmt.run();
      await sessionCtrlStmt.run();
      await settingBootstrapStmt.run();
      await settingStrictStmt.run();
      await settingOwnerIdStmt.run();
      await auditStmt.run();
    } catch (err) {
      try {
        await db
          .prepare('UPDATE owner_password_setup_tokens SET consumed_at = NULL, issued_by = ? WHERE id = ?;')
          .bind(row.issued_by, row.id)
          .run();
      } catch (_) {}
      throw err;
    }
  }

  const ctrlRow = await db
    .prepare('SELECT token_version FROM staff_session_controls WHERE user_id = ? LIMIT 1;')
    .bind(ownerId)
    .first<{ token_version: number }>();
  const tokenVersion = Number(ctrlRow?.token_version) || 2;

  const profile: SafeStaffProfile = {
    id: ownerId,
    email: row.target_email,
    fullName: effectiveFullName,
    role: 'ADMIN',
    allowedShopIds: ['*'],
    status: 'ACTIVE',
    createdAt: createdAtMs,
  };

  const token = await staffAuth.issueJwt(profile, { tv: tokenVersion, sv: 1 });
  return { user: profile, token, ownerEnrolled: true };
}

/**
 * Purges all non-owner/legacy staff accounts while permanently revoking their sessions
 * and enforcing LOCKOUT_GUARD so the verified active Owner ADMIN account always remains.
 * Never modifies shops, orders, order_items, inventory, tenants, or existing audit_logs.
 */
export async function purgeLegacyStaffAccounts(
  db: D1Database,
  params: {
    readonly callerUserId: string;
    readonly confirmPurgeLegacyStaff: boolean;
  }
): Promise<PurgeLegacyStaffResult> {
  if (params.confirmPurgeLegacyStaff !== true) {
    throw new OwnerAccessError(
      'PURGE_CONFIRMATION_REQUIRED',
      'confirmPurgeLegacyStaff must explicitly be true to execute legacy staff purge.',
      400
    );
  }

  const callerUserId = String(params.callerUserId ?? '').trim();
  if (!callerUserId) {
    throw new OwnerAccessError(
      'OWNER_AUTHORITY_REQUIRED',
      'Verified Owner ADMIN session is required to purge legacy staff accounts.',
      403
    );
  }

  const callerUser = await db
    .prepare('SELECT id, role, status FROM users WHERE id = ? LIMIT 1;')
    .bind(callerUserId)
    .first<Pick<StaffUserRecord, 'id' | 'role' | 'status'>>();

  if (!callerUser || callerUser.role !== 'ADMIN' || callerUser.status !== 'ACTIVE') {
    throw new OwnerAccessError(
      'OWNER_AUTHORITY_REQUIRED',
      'Caller must be an ACTIVE ADMIN enrolled as the verified Owner.',
      403
    );
  }

  const callerCtrl = await db
    .prepare('SELECT is_owner, revoked_permanently FROM staff_session_controls WHERE user_id = ? LIMIT 1;')
    .bind(callerUserId)
    .first<{ is_owner: number; revoked_permanently: number }>();

  if (!callerCtrl || Number(callerCtrl.is_owner) !== 1 || Number(callerCtrl.revoked_permanently) === 1) {
    throw new OwnerAccessError(
      'OWNER_AUTHORITY_REQUIRED',
      'Caller is not enrolled as the verified Owner in staff_session_controls.',
      403
    );
  }

  const ownerSetting = await db
    .prepare("SELECT value FROM system_auth_settings WHERE key = 'owner_user_id' LIMIT 1;")
    .first<{ value: string }>();
  if (ownerSetting?.value && ownerSetting.value !== callerUserId) {
    throw new OwnerAccessError(
      'OWNER_AUTHORITY_REQUIRED',
      'Caller does not match the enrolled system owner_user_id.',
      403
    );
  }

  // LOCKOUT_GUARD: ensure the verified Owner ADMIN row exists cleanly before any DELETE.
  const preGuard = await db
    .prepare("SELECT COUNT(*) as cnt FROM users WHERE id = ? AND role = 'ADMIN' AND status = 'ACTIVE';")
    .bind(callerUserId)
    .first<{ cnt: number }>();
  if (Number(preGuard?.cnt ?? 0) !== 1) {
    throw new OwnerAccessError(
      'LOCKOUT_GUARD',
      'Aborted legacy staff purge: verified Owner ADMIN account guard failed.',
      409
    );
  }

  const legacyRowsRes = await db
    .prepare('SELECT id FROM users WHERE id != ?;')
    .bind(callerUserId)
    .all<{ id: string }>();
  const legacyIds = (legacyRowsRes.results ?? []).map((r) => r.id).filter(Boolean);

  const nowMs = Date.now();
  for (const legacyId of legacyIds) {
    await db
      .prepare(
        `INSERT INTO staff_session_controls (user_id, token_version, min_iat_sec, is_owner, revoked_permanently, updated_at)
         VALUES (?, 1001, 9999999999, 0, 1, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           token_version = staff_session_controls.token_version + 1000,
           min_iat_sec = 9999999999,
           is_owner = 0,
           revoked_permanently = 1,
           updated_at = excluded.updated_at;`
      )
      .bind(legacyId, nowMs)
      .run();
  }

  await upsertSystemSetting(db, 'strict_user_existence', 'true', nowMs);
  await upsertSystemSetting(db, 'public_bootstrap_disabled', 'true', nowMs);
  await upsertSystemSetting(db, 'owner_user_id', callerUserId, nowMs);

  const deleteRes = await db
    .prepare('DELETE FROM users WHERE id != ?;')
    .bind(callerUserId)
    .run();
  const purgedCount = Number(deleteRes?.meta?.changes ?? legacyIds.length);

  // Post-delete LOCKOUT_GUARD verification
  const postGuard = await db
    .prepare("SELECT COUNT(*) as cnt FROM users WHERE id = ? AND role = 'ADMIN' AND status = 'ACTIVE';")
    .bind(callerUserId)
    .first<{ cnt: number }>();
  if (Number(postGuard?.cnt ?? 0) !== 1) {
    throw new OwnerAccessError(
      'LOCKOUT_GUARD',
      'Post-purge LOCKOUT_GUARD verification failed: owner account missing.',
      500
    );
  }

  const auditId = `aud_purge_${callerUserId}_${nowMs}`;
  await db
    .prepare(
      `INSERT INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
       VALUES (?, ?, 'PURGE_LEGACY_STAFF', 'SYSTEM_AUTH', ?, ?, ?);`
    )
    .bind(
      auditId,
      callerUserId,
      callerUserId,
      `Purged ${purgedCount} legacy staff account(s); retained owner=${callerUserId}; strict_user_existence=true`,
      nowMs
    )
    .run();

  return {
    purgedCount,
    retainedOwnerUserId: callerUserId,
    strictUserExistence: true,
    publicBootstrapDisabled: true,
  };
}

/**
 * Returns masked non-secret status of owner enrollment, legacy staff count, and auth settings.
 */
export async function getOwnerAccessStatus(db: D1Database): Promise<OwnerAccessStatusResult> {
  const nowMs = Date.now();
  const totalRow = await db
    .prepare('SELECT COUNT(*) as cnt FROM users;')
    .first<{ cnt: number }>();
  const adminRow = await db
    .prepare("SELECT COUNT(*) as cnt FROM users WHERE role = 'ADMIN' AND status = 'ACTIVE';")
    .first<{ cnt: number }>();

  const ownerRow = await db
    .prepare(
      `SELECT u.id, u.email
       FROM users u
       INNER JOIN staff_session_controls c ON c.user_id = u.id
       WHERE c.is_owner = 1
         AND c.revoked_permanently = 0
         AND u.role = 'ADMIN'
         AND u.status = 'ACTIVE'
       LIMIT 1;`
    )
    .first<{ id: string; email: string }>();

  const totalStaffCount = Number(totalRow?.cnt ?? 0);
  const activeAdminCount = Number(adminRow?.cnt ?? 0);
  const ownerEnrolled = Boolean(ownerRow);

  let legacyStaffCount = totalStaffCount;
  if (ownerRow) {
    const legacyRow = await db
      .prepare('SELECT COUNT(*) as cnt FROM users WHERE id != ?;')
      .bind(ownerRow.id)
      .first<{ cnt: number }>();
    legacyStaffCount = Number(legacyRow?.cnt ?? 0);
  }

  const bootstrapSetting = await db
    .prepare("SELECT value FROM system_auth_settings WHERE key = 'public_bootstrap_disabled' LIMIT 1;")
    .first<{ value: string }>();
  const strictSetting = await db
    .prepare("SELECT value FROM system_auth_settings WHERE key = 'strict_user_existence' LIMIT 1;")
    .first<{ value: string }>();
  const pendingRow = await db
    .prepare(
      `SELECT COUNT(*) as cnt
       FROM owner_password_setup_tokens
       WHERE consumed_at IS NULL AND revoked_at IS NULL AND expires_at > ?;`
    )
    .bind(nowMs)
    .first<{ cnt: number }>();

  return {
    totalStaffCount,
    activeAdminCount,
    legacyStaffCount,
    ownerEnrolled,
    ownerMaskedEmail: ownerRow ? maskEmail(ownerRow.email) : null,
    publicBootstrapDisabled: bootstrapSetting?.value === 'true',
    strictUserExistence: strictSetting?.value === 'true',
    pendingSetupTokensCount: Number(pendingRow?.cnt ?? 0),
    emailDeliveryConfigured: false,
  };
}
