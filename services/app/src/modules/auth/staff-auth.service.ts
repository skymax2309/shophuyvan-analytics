/**
 * Internal Staff Authentication & Per-Shop RBAC Service (Rule 10, Rule 22, Rule 28)
 * Designed for OmiHub In-House Omnichannel ERP:
 * - PBKDF2-SHA256 password hashing via Web Crypto API (Cloudflare Workers + Node.js compatible)
 * - Stateless HS256 JWT tokens signed with HMAC-SHA256
 * - Per-shop access enforcement via `allowed_shop_ids_json`
 */

export type StaffRole =
  | 'ADMIN'
  | 'WAREHOUSE_LEAD'
  | 'PACKER'
  | 'SHIPPER'
  | 'CSKH'
  | 'CASHIER'
  | 'OPERATOR';

export function isTransientD1ConnectionError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /D1_ERROR|Network connection lost|reset because the connection|internal error;\s*reference|temporarily unavailable|ECONNRESET|ETIMEDOUT/i.test(msg);
}

async function runReadOnlyD1WithRetry<T>(fn: () => Promise<T>, maxAttempts = 2): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt + 1 >= maxAttempts || !isTransientD1ConnectionError(err)) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
  }
  throw lastErr;
}

export interface StaffUserRecord {
  readonly id: string;
  readonly tenant_id: string;
  readonly email: string;
  readonly password_hash: string;
  readonly full_name: string;
  readonly role: StaffRole;
  readonly allowed_shop_ids_json: string;
  readonly status: 'ACTIVE' | 'LOCKED';
  readonly created_at: number;
  readonly updated_at: number;
}

export interface SafeStaffProfile {
  readonly id: string;
  readonly email: string;
  readonly fullName: string;
  readonly role: StaffRole;
  readonly allowedShopIds: ReadonlyArray<string>;
  readonly status: 'ACTIVE' | 'LOCKED';
  readonly createdAt: number;
}

export interface StaffJwtClaims {
  readonly sub: string;
  readonly email: string;
  readonly fullName: string;
  readonly role: StaffRole;
  readonly allowedShopIds: ReadonlyArray<string>;
  readonly iat: number;
  readonly exp: number;
  readonly tv?: number;
  readonly sv?: 1;
}

export interface StaffSessionControlRecord {
  readonly user_id: string;
  readonly token_version: number;
  readonly min_iat_sec: number;
  readonly is_owner: number;
  readonly revoked_permanently: number;
  readonly updated_at: number;
}

const INHOUSE_WORKSPACE_ID = 'inhouse_default';
const PBKDF2_ITERATIONS = 100_000;
const DEFAULT_JWT_TTL_SECONDS = 24 * 60 * 60; // 24 hours
const TRIVIAL_PASSWORDS: ReadonlySet<string> = new Set([
  '1234567890',
  '0123456789',
  'admin123456',
  'password123',
  'password1234',
  'shophuyvan',
  'shophuyvan123',
  'qwerty12345',
  'qwerty123456',
]);

function isMissingTableError(err: unknown, tableName?: string): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  if (!/no such table/i.test(msg)) return false;
  if (!tableName) return true;
  return msg.toLowerCase().includes(tableName.toLowerCase());
}

export function isTrivialPassword(password: string): boolean {
  const normalized = password.trim().toLowerCase();
  return TRIVIAL_PASSWORDS.has(normalized);
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(base64Url: string): Uint8Array {
  const padded = base64Url.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((base64Url.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function hexToBytes(hex: string): Uint8Array {
  const pairs = hex.match(/.{1,2}/g) ?? [];
  return new Uint8Array(pairs.map((p) => parseInt(p, 16)));
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function parseAllowedShopIds(rawJson: string | null | undefined): ReadonlyArray<string> {
  if (!rawJson) return [];
  try {
    const parsed = JSON.parse(rawJson);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((id) => String(id).trim()).filter(Boolean);
  } catch {
    return [];
  }
}

const VALID_STAFF_ROLES: ReadonlySet<StaffRole> = new Set<StaffRole>([
  'ADMIN',
  'WAREHOUSE_LEAD',
  'PACKER',
  'SHIPPER',
  'CSKH',
  'CASHIER',
  'OPERATOR',
]);

const MAX_JWT_CLOCK_SKEW_SECONDS = 60;

function isCanonicalScopeElement(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value === value.trim();
}

function normalizeRequestedShopIds(shops: ReadonlyArray<string>): string[] {
  const unique = new Set<string>();
  for (const id of shops) {
    const clean = String(id ?? '').trim();
    if (clean) unique.add(clean);
  }
  return Array.from(unique);
}

function parseAuthoritativeAllowedShopIdsStrict(rawJson: string | null | undefined): string[] {
  if (typeof rawJson !== 'string') {
    throw new Error('SESSION_REVOKED: Corrupt authoritative staff shop permissions.');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error('SESSION_REVOKED: Corrupt authoritative staff shop permissions.');
  }
  if (!Array.isArray(parsed)) {
    throw new Error('SESSION_REVOKED: Corrupt authoritative staff shop permissions.');
  }
  const unique = new Set<string>();
  for (const entry of parsed) {
    if (typeof entry !== 'string') {
      throw new Error('SESSION_REVOKED: Non-string authoritative shop permission entry.');
    }
    const clean = entry.trim();
    if (!clean) {
      throw new Error('SESSION_REVOKED: Empty authoritative shop permission entry.');
    }
    unique.add(clean);
  }
  return Array.from(unique).sort();
}

function normalizeCanonicalClaimScopesStrict(shops: unknown): string[] {
  if (!Array.isArray(shops)) {
    throw new Error('SESSION_REVOKED: Staff shop permissions must be a string array.');
  }
  const unique = new Set<string>();
  for (const entry of shops) {
    if (!isCanonicalScopeElement(entry)) {
      throw new Error('SESSION_REVOKED: Noncanonical staff shop claim detected.');
    }
    unique.add(entry);
  }
  return Array.from(unique).sort();
}

function assertCanonicalJwtClaimsShape(claims: StaffJwtClaims, source: 'JWT' | 'SESSION'): void {
  const errPrefix = source === 'JWT' ? 'INVALID_JWT_CLAIMS' : 'SESSION_REVOKED';
  if (
    !claims ||
    typeof claims !== 'object' ||
    typeof claims.sub !== 'string' ||
    !claims.sub.trim() ||
    !isCanonicalScopeElement(claims.role) ||
    !Array.isArray(claims.allowedShopIds) ||
    !claims.allowedShopIds.every((id) => isCanonicalScopeElement(id))
  ) {
    throw new Error(`${errPrefix}: Session token contains unrecognized or noncanonical authority claims.`);
  }
  if (!Number.isSafeInteger(claims.iat) || claims.iat <= 0) {
    throw new Error(`${errPrefix}: Session token issued-at timestamp is invalid.`);
  }
  if (claims.tv !== undefined && (!Number.isSafeInteger(claims.tv) || claims.tv < 1)) {
    throw new Error(`${errPrefix}: Session token version must be a positive safe integer.`);
  }
}

function assertClaimsMatchAuthoritativeUser(
  claims: StaffJwtClaims,
  dbRole: string | null | undefined,
  dbAllowedShopIdsJson: string | null | undefined
): void {
  if (dbRole !== undefined) {
    if (!isCanonicalScopeElement(dbRole)) {
      throw new Error('SESSION_REVOKED: Authoritative staff role is malformed.');
    }
    if (!isCanonicalScopeElement(claims.role) || claims.role !== dbRole) {
      throw new Error('SESSION_REVOKED: Staff role has changed or is noncanonical since session token was issued.');
    }
  }

  if (dbAllowedShopIdsJson !== undefined) {
    const claimScopes = normalizeCanonicalClaimScopesStrict(claims.allowedShopIds);
    const dbScopes = parseAuthoritativeAllowedShopIdsStrict(dbAllowedShopIdsJson);
    if (dbScopes.length !== claimScopes.length) {
      throw new Error('SESSION_REVOKED: Staff shop permissions have changed since session token was issued.');
    }
    for (let i = 0; i < dbScopes.length; i++) {
      if (dbScopes[i] !== claimScopes[i]) {
        throw new Error('SESSION_REVOKED: Staff shop permissions have changed since session token was issued.');
      }
    }
  }
}

export class StaffAuthService {
  private readonly jwtSecret: string;
  private readonly tokenTtlSeconds: number;

  constructor(jwtSecret: string, tokenTtlSeconds: number = DEFAULT_JWT_TTL_SECONDS) {
    if (!jwtSecret || jwtSecret.length < 16) {
      throw new Error('INVALID_JWT_SECRET: JWT signing secret must be at least 16 characters.');
    }
    this.jwtSecret = jwtSecret;
    this.tokenTtlSeconds = tokenTtlSeconds;
  }

  /**
   * Hashes a plaintext password using PBKDF2-SHA256 with a 16-byte random salt.
   */
  async hashPassword(plainPassword: string): Promise<string> {
    if (!plainPassword || plainPassword.length < 6) {
      throw new Error('WEAK_PASSWORD: Password must be at least 6 characters.');
    }

    const salt = crypto.getRandomValues(new Uint8Array(16));
    const enc = new TextEncoder();
    const baseKey = await crypto.subtle.importKey(
      'raw',
      enc.encode(plainPassword),
      { name: 'PBKDF2' },
      false,
      ['deriveBits']
    );

    const derivedBits = await crypto.subtle.deriveBits(
      {
        name: 'PBKDF2',
        salt,
        iterations: PBKDF2_ITERATIONS,
        hash: 'SHA-256',
      },
      baseKey,
      256
    );

    return `pbkdf2_sha256$${bytesToHex(salt)}$${bytesToHex(new Uint8Array(derivedBits))}`;
  }

  /**
   * Verifies a plaintext password against a stored PBKDF2-SHA256 hash.
   */
  async verifyPassword(plainPassword: string, storedHash: string): Promise<boolean> {
    const parts = storedHash.split('$');
    if (parts.length !== 3 || parts[0] !== 'pbkdf2_sha256') {
      return false;
    }

    const salt = hexToBytes(parts[1]);
    const expectedHashHex = parts[2];
    const enc = new TextEncoder();

    const baseKey = await crypto.subtle.importKey(
      'raw',
      enc.encode(plainPassword),
      { name: 'PBKDF2' },
      false,
      ['deriveBits']
    );

    const derivedBits = await crypto.subtle.deriveBits(
      {
        name: 'PBKDF2',
        salt,
        iterations: PBKDF2_ITERATIONS,
        hash: 'SHA-256',
      },
      baseKey,
      256
    );

    const actualHashHex = bytesToHex(new Uint8Array(derivedBits));
    return constantTimeEqual(actualHashHex, expectedHashHex);
  }

  /**
   * Issues an HS256 JWT token for an authenticated internal staff user.
   * Stateless callers (`issueJwt(profile)`) retain backwards-compatible claims without `tv`/`sv`.
   */
  async issueJwt(
    profile: SafeStaffProfile,
    options?: { readonly tv?: number; readonly sv?: 1 }
  ): Promise<string> {
    const nowSec = Math.floor(Date.now() / 1000);
    const claims: StaffJwtClaims = {
      sub: profile.id,
      email: profile.email,
      fullName: profile.fullName,
      role: profile.role,
      allowedShopIds: profile.allowedShopIds,
      iat: nowSec,
      exp: nowSec + this.tokenTtlSeconds,
      ...(options?.tv !== undefined ? { tv: options.tv } : {}),
      ...(options?.sv !== undefined ? { sv: options.sv } : {}),
    };

    const enc = new TextEncoder();
    const headerPart = toBase64Url(enc.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
    const payloadPart = toBase64Url(enc.encode(JSON.stringify(claims)));
    const signingInput = `${headerPart}.${payloadPart}`;

    const cryptoKey = await crypto.subtle.importKey(
      'raw',
      enc.encode(this.jwtSecret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );

    const sigBuffer = await crypto.subtle.sign('HMAC', cryptoKey, enc.encode(signingInput));
    const sigPart = toBase64Url(new Uint8Array(sigBuffer));

    return `${signingInput}.${sigPart}`;
  }

  /**
   * Verifies an HS256 JWT token and returns decoded staff claims.
   */
  async verifyJwt(token: string): Promise<StaffJwtClaims> {
    const parts = token.trim().split('.');
    if (parts.length !== 3) {
      throw new Error('INVALID_JWT_FORMAT: Token must have 3 dot-separated segments.');
    }

    const [headerPart, payloadPart, sigPart] = parts;
    const signingInput = `${headerPart}.${payloadPart}`;
    const enc = new TextEncoder();

    const cryptoKey = await crypto.subtle.importKey(
      'raw',
      enc.encode(this.jwtSecret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['verify']
    );

    const signatureBytes = fromBase64Url(sigPart);
    const isValid = await crypto.subtle.verify(
      'HMAC',
      cryptoKey,
      signatureBytes,
      enc.encode(signingInput)
    );

    if (!isValid) {
      throw new Error('INVALID_JWT_SIGNATURE: JWT signature verification failed.');
    }

    const payloadJson = new TextDecoder().decode(fromBase64Url(payloadPart));
    const claims = JSON.parse(payloadJson) as StaffJwtClaims;

    const nowSec = Math.floor(Date.now() / 1000);
    assertCanonicalJwtClaimsShape(claims, 'JWT');
    if (!Number.isSafeInteger(claims.exp) || claims.exp <= claims.iat || claims.exp <= nowSec) {
      throw new Error('JWT_EXPIRED: Session token has expired.');
    }

    return claims;
  }

  /**
   * Ensures the default internal workspace row exists in `tenants` to satisfy FK constraints.
   */
  async ensureInhouseWorkspace(db: D1Database): Promise<void> {
    const now = Date.now();
    await db
      .prepare(
        `INSERT OR IGNORE INTO tenants (id, name, plan_tier, status, created_at)
         VALUES (?, 'OmiHub In-House ERP', 'ENTERPRISE', 'ACTIVE', ?);`
      )
      .bind(INHOUSE_WORKSPACE_ID, now)
      .run();
  }

  /**
   * Bootstraps the first ADMIN account if no ADMIN exists yet in the system.
   */
  async bootstrapInitialAdmin(
    db: D1Database,
    params: {
      readonly email: string;
      readonly password: string;
      readonly fullName: string;
    }
  ): Promise<{ user: SafeStaffProfile; token: string }> {
    try {
      const disabledSetting = await db
        .prepare("SELECT value FROM system_auth_settings WHERE key = 'public_bootstrap_disabled' LIMIT 1;")
        .first<{ value: string }>();
      if (disabledSetting?.value === 'true') {
        throw new Error(
          'PUBLIC_BOOTSTRAP_DISABLED: Public admin bootstrap is permanently disabled after owner enrollment.'
        );
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('PUBLIC_BOOTSTRAP_DISABLED')) {
        throw err;
      }
      if (!isMissingTableError(err, 'system_auth_settings')) {
        throw err;
      }
    }

    const existingAdmin = await db
      .prepare("SELECT id FROM users WHERE role = 'ADMIN' LIMIT 1;")
      .first<{ id: string }>();

    if (existingAdmin) {
      throw new Error('ADMIN_ALREADY_EXISTS: Initial admin account is already configured. Use /api/v1/auth/login.');
    }

    return this.createStaffUser(db, {
      email: params.email,
      password: params.password,
      fullName: params.fullName,
      role: 'ADMIN',
      allowedShopIds: ['*'],
      operatorId: 'system_bootstrap',
    });
  }

  /**
   * Creates an internal staff user with explicit role & allowed shop IDs.
   */
  async createStaffUser(
    db: D1Database,
    params: {
      readonly email: string;
      readonly password: string;
      readonly fullName: string;
      readonly role: StaffRole;
      readonly allowedShopIds: ReadonlyArray<string>;
      readonly operatorId: string;
    }
  ): Promise<{ user: SafeStaffProfile; token: string }> {
    const normalizedEmail = params.email.trim().toLowerCase();
    if (!normalizedEmail || !normalizedEmail.includes('@')) {
      throw new Error('INVALID_EMAIL: Valid staff email address is required.');
    }
    if (typeof params.role !== 'string' || !VALID_STAFF_ROLES.has(params.role)) {
      throw new Error(`INVALID_ROLE: Unsupported staff role "${String(params.role)}".`);
    }
    if (!Array.isArray(params.allowedShopIds)) {
      throw new Error('INVALID_ALLOWED_SHOPS: allowedShopIds must be an array.');
    }

    await this.ensureInhouseWorkspace(db);

    const now = Date.now();
    const userId = `usr_${now.toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    const passwordHash = await this.hashPassword(params.password);
    const allowedShops = params.role === 'ADMIN' ? ['*'] : normalizeRequestedShopIds(params.allowedShopIds);
    const allowedShopsJson = JSON.stringify(allowedShops);

    const insertUserStmt = db
      .prepare(
        `INSERT INTO users (
          id, tenant_id, email, password_hash, full_name, role, allowed_shop_ids_json, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?);`
      )
      .bind(
        userId,
        INHOUSE_WORKSPACE_ID,
        normalizedEmail,
        passwordHash,
        params.fullName.trim(),
        params.role,
        allowedShopsJson,
        now,
        now
      );

    const auditStmt = db
      .prepare(
        `INSERT INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
         VALUES (?, ?, 'CREATE_STAFF_USER', 'USER', ?, ?, ?);`
      )
      .bind(
        `aud_usr_${userId}_${now}`,
        params.operatorId,
        userId,
        `Created internal staff ${normalizedEmail} with role=${params.role}, shops=${allowedShopsJson}`,
        now
      );

    await db.batch([insertUserStmt, auditStmt]);

    const profile: SafeStaffProfile = {
      id: userId,
      email: normalizedEmail,
      fullName: params.fullName.trim(),
      role: params.role,
      allowedShopIds: allowedShops,
      status: 'ACTIVE',
      createdAt: now,
    };

    const tv = await ensureUserTokenVersion(db, userId);
    const token = await this.issueJwt(profile, { tv, sv: 1 });
    return { user: profile, token };
  }

  /**
   * Authenticates an internal staff account with email & password.
   */
  async loginWithPassword(
    db: D1Database,
    email: string,
    password: string
  ): Promise<{ user: SafeStaffProfile; token: string }> {
    const normalizedEmail = email.trim().toLowerCase();
    const row = await runReadOnlyD1WithRetry(() =>
      db
        .prepare('SELECT * FROM users WHERE email = ? LIMIT 1;')
        .bind(normalizedEmail)
        .first<StaffUserRecord>()
    );

    if (!row) {
      throw new Error('INVALID_CREDENTIALS: Email or password is incorrect.');
    }

    if (row.status !== 'ACTIVE') {
      throw new Error('ACCOUNT_LOCKED: This internal staff account is locked.');
    }

    const valid = await this.verifyPassword(password, row.password_hash);
    if (!valid) {
      throw new Error('INVALID_CREDENTIALS: Email or password is incorrect.');
    }

    const allowedShopIds = parseAuthoritativeAllowedShopIdsStrict(row.allowed_shop_ids_json);

    let tokenVersion = 1;
    try {
      const ctrl = await runReadOnlyD1WithRetry(() =>
        db
          .prepare('SELECT token_version, revoked_permanently FROM staff_session_controls WHERE user_id = ? LIMIT 1;')
          .bind(row.id)
          .first<Pick<StaffSessionControlRecord, 'token_version' | 'revoked_permanently'>>()
      );
      if (ctrl) {
        if (Number(ctrl.revoked_permanently) === 1) {
          throw new Error('ACCOUNT_LOCKED: This internal staff account session is permanently revoked.');
        }
        const parsedTv = Number(ctrl.token_version);
        if (Number.isFinite(parsedTv) && parsedTv >= 1) {
          tokenVersion = parsedTv;
        }
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('ACCOUNT_LOCKED')) {
        throw err;
      }
      if (!isMissingTableError(err, 'staff_session_controls')) {
        throw err;
      }
    }

    const profile: SafeStaffProfile = {
      id: row.id,
      email: row.email,
      fullName: row.full_name,
      role: row.role,
      allowedShopIds,
      status: row.status,
      createdAt: row.created_at,
    };

    const token = await this.issueJwt(profile, { tv: tokenVersion, sv: 1 });
    return { user: profile, token };
  }

  /**
   * Lists internal staff accounts (never returns password_hash).
   */
  async listStaffUsers(db: D1Database): Promise<ReadonlyArray<SafeStaffProfile>> {
    const res = await db
      .prepare('SELECT id, email, full_name, role, allowed_shop_ids_json, status, created_at FROM users ORDER BY created_at DESC;')
      .all<Omit<StaffUserRecord, 'password_hash' | 'tenant_id' | 'updated_at'>>();

    return (res.results ?? []).map((r) => ({
      id: r.id,
      email: r.email,
      fullName: r.full_name,
      role: r.role,
      allowedShopIds: parseAllowedShopIds(r.allowed_shop_ids_json),
      status: r.status,
      createdAt: r.created_at,
    }));
  }

  /**
   * Updates a staff user's role, allowed shop IDs, or status (ADMIN action) using an atomic CAS
   * + write-time protection batch so concurrent RBAC/TOCTOU mutations cannot lose updates or emit
   * false session/audit side effects, and fails closed if `staff_session_controls` is missing.
   */
  async updateStaffPermissions(
    db: D1Database,
    params: {
      readonly targetUserId: string;
      readonly role?: StaffRole;
      readonly allowedShopIds?: ReadonlyArray<string>;
      readonly status?: 'ACTIVE' | 'LOCKED';
      readonly operatorId: string;
    }
  ): Promise<void> {
    const cleanTargetUserId = String(params.targetUserId ?? '').trim();
    if (!cleanTargetUserId) {
      throw new Error('USER_NOT_FOUND: Target userId is required.');
    }
    if (params.role !== undefined && (typeof params.role !== 'string' || !VALID_STAFF_ROLES.has(params.role))) {
      throw new Error(`INVALID_ROLE: Unsupported staff role "${String(params.role)}".`);
    }
    if (params.status !== undefined && params.status !== 'ACTIVE' && params.status !== 'LOCKED') {
      throw new Error(`INVALID_STATUS: Unsupported staff status "${String(params.status)}".`);
    }
    if (params.allowedShopIds !== undefined && !Array.isArray(params.allowedShopIds)) {
      throw new Error('INVALID_ALLOWED_SHOPS: allowedShopIds must be an array.');
    }
    if (typeof db.batch !== 'function') {
      throw new Error('ATOMIC_BATCH_REQUIRED: D1 batch() is required for atomic RBAC mutation.');
    }

    let existingCtrl: Pick<
      StaffSessionControlRecord,
      'token_version' | 'min_iat_sec' | 'is_owner' | 'revoked_permanently'
    > | null = null;
    try {
      existingCtrl = await db
        .prepare(
          'SELECT token_version, min_iat_sec, is_owner, revoked_permanently FROM staff_session_controls WHERE user_id = ? LIMIT 1;'
        )
        .bind(cleanTargetUserId)
        .first<
          Pick<StaffSessionControlRecord, 'token_version' | 'min_iat_sec' | 'is_owner' | 'revoked_permanently'>
        >();
    } catch (err) {
      if (isMissingTableError(err, 'staff_session_controls')) {
        throw new Error(
          'SESSION_CONTROLS_REQUIRED: Cannot update staff permissions when staff_session_controls is unavailable; persistent session revocation is mandatory.'
        );
      }
      throw err;
    }

    const existing = await db
      .prepare('SELECT * FROM users WHERE id = ? LIMIT 1;')
      .bind(cleanTargetUserId)
      .first<StaffUserRecord>();

    if (!existing) {
      throw new Error(`USER_NOT_FOUND: Staff user "${cleanTargetUserId}" does not exist.`);
    }

    if (existingCtrl && Number(existingCtrl.revoked_permanently) === 1) {
      throw new Error(
        'ROLE_ACCESS_DENIED: SESSION_REVOKED_PERMANENTLY: Cannot modify permissions or unlock a permanently revoked staff account.'
      );
    }

    const requestedShops =
      params.allowedShopIds !== undefined ? normalizeRequestedShopIds(params.allowedShopIds) : undefined;
    const nextRole = params.role ?? existing.role;
    const nextShops =
      nextRole === 'ADMIN'
        ? ['*']
        : requestedShops !== undefined
          ? requestedShops
          : parseAuthoritativeAllowedShopIdsStrict(existing.allowed_shop_ids_json);
    const nextStatus = params.status ?? existing.status;

    const ownerConstraintViolated =
      nextRole !== 'ADMIN' ||
      nextStatus !== 'ACTIVE' ||
      !nextShops.includes('*') ||
      (requestedShops !== undefined && !requestedShops.includes('*'));

    if (existingCtrl && Number(existingCtrl.is_owner) === 1 && ownerConstraintViolated) {
      throw new Error(
        'ROLE_ACCESS_DENIED: OWNER_PROTECTED: Cannot downgrade role, lock status, or restrict shops of the verified Owner account.'
      );
    }

    const now = Date.now();
    const nextUpdatedAt = Math.max(now, Number(existing.updated_at || 0) + 1);
    const minIatSec = Math.floor(now / 1000) + 1;
    const auditId = `aud_rbac_${cleanTargetUserId}_${now}_${Math.random().toString(36).slice(2, 7)}`;
    const hasCtrlSnapshot = existingCtrl ? 1 : 0;
    const snapTokenVersion = existingCtrl ? Number(existingCtrl.token_version) : -1;
    const snapIsOwner = existingCtrl ? Number(existingCtrl.is_owner) : 0;
    const snapRevokedPerm = existingCtrl ? Number(existingCtrl.revoked_permanently) : 0;
    const allowsOwnerMutationFlag = ownerConstraintViolated ? 0 : 1;

    const updateStmt = db
      .prepare(
        `UPDATE users
         SET role = ?, allowed_shop_ids_json = ?, status = ?, updated_at = ?
         WHERE id = ?
           AND role = ?
           AND allowed_shop_ids_json = ?
           AND status = ?
           AND updated_at = ?
           AND COALESCE((SELECT MAX(revoked_permanently) FROM staff_session_controls WHERE user_id = ?), 0) = 0
           AND (
             COALESCE((SELECT MAX(is_owner) FROM staff_session_controls WHERE user_id = ?), 0) = 0
             OR ? = 1
           )
           AND (
             (? = 0 AND NOT EXISTS (SELECT 1 FROM staff_session_controls WHERE user_id = ?))
             OR (
               ? = 1 AND EXISTS (
                 SELECT 1 FROM staff_session_controls
                 WHERE user_id = ?
                   AND token_version = ?
                   AND is_owner = ?
                   AND revoked_permanently = ?
               )
             )
           );`
      )
      .bind(
        nextRole,
        JSON.stringify(nextShops),
        nextStatus,
        nextUpdatedAt,
        cleanTargetUserId,
        existing.role,
        existing.allowed_shop_ids_json,
        existing.status,
        existing.updated_at,
        cleanTargetUserId,
        cleanTargetUserId,
        allowsOwnerMutationFlag,
        hasCtrlSnapshot,
        cleanTargetUserId,
        hasCtrlSnapshot,
        cleanTargetUserId,
        snapTokenVersion,
        snapIsOwner,
        snapRevokedPerm
      );

    const sessionInvalidateStmt = db
      .prepare(
        `INSERT INTO staff_session_controls (user_id, token_version, min_iat_sec, is_owner, revoked_permanently, updated_at)
         SELECT ?, 2, ?, 0, 0, ?
         FROM (SELECT 1) AS _cas_gate
         WHERE (SELECT changes()) = 1
           AND COALESCE((SELECT MAX(revoked_permanently) FROM staff_session_controls WHERE user_id = ?), 0) = 0
         ON CONFLICT(user_id) DO UPDATE SET
           token_version = COALESCE(staff_session_controls.token_version, 1) + 1,
           min_iat_sec = MAX(staff_session_controls.min_iat_sec, excluded.min_iat_sec),
           updated_at = excluded.updated_at;`
      )
      .bind(cleanTargetUserId, minIatSec, now, cleanTargetUserId);

    const auditStmt = db
      .prepare(
        `INSERT INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
         SELECT ?, ?, 'UPDATE_STAFF_RBAC', 'USER', ?, ?, ?
         FROM (SELECT 1) AS _cas_gate
         WHERE (SELECT changes()) = 1;`
      )
      .bind(
        auditId,
        params.operatorId,
        cleanTargetUserId,
        `Updated role=${nextRole}, status=${nextStatus}, shops=${JSON.stringify(nextShops)}`,
        now
      );

    const batchResults = await db.batch([updateStmt, sessionInvalidateStmt, auditStmt]);
    const updateChanges = Number(batchResults?.[0]?.meta?.changes ?? 0);
    if (updateChanges !== 1) {
      const currentUser = await db
        .prepare('SELECT id FROM users WHERE id = ? LIMIT 1;')
        .bind(cleanTargetUserId)
        .first<{ id: string }>();
      if (!currentUser) {
        throw new Error(`USER_NOT_FOUND: Staff user "${cleanTargetUserId}" no longer exists.`);
      }
      const currentCtrl = await db
        .prepare('SELECT is_owner, revoked_permanently FROM staff_session_controls WHERE user_id = ? LIMIT 1;')
        .bind(cleanTargetUserId)
        .first<Pick<StaffSessionControlRecord, 'is_owner' | 'revoked_permanently'>>();
      if (currentCtrl && Number(currentCtrl.revoked_permanently) === 1) {
        throw new Error(
          'ROLE_ACCESS_DENIED: SESSION_REVOKED_PERMANENTLY: Cannot modify permissions or unlock a permanently revoked staff account.'
        );
      }
      if (currentCtrl && Number(currentCtrl.is_owner) === 1 && ownerConstraintViolated) {
        throw new Error(
          'ROLE_ACCESS_DENIED: OWNER_PROTECTED: Cannot downgrade role, lock status, or restrict shops of the verified Owner account.'
        );
      }
      throw new Error(
        'RBAC_CONCURRENT_CONFLICT: Staff permissions or session state changed concurrently; reload and retry.'
      );
    }
  }

  /**
   * Enforces per-shop RBAC access check.
   */
  assertShopAccess(claims: StaffJwtClaims, shopId?: string | null): void {
    if (!shopId || shopId.trim() === '') return;
    if (claims.role === 'ADMIN' || claims.allowedShopIds.includes('*')) return;
    if (!claims.allowedShopIds.includes(shopId.trim())) {
      throw new Error(
        `SHOP_ACCESS_DENIED: Staff "${claims.email}" (${claims.role}) is not authorized for shop "${shopId}".`
      );
    }
  }

  /**
   * Enforces role-level RBAC access check.
   */
  assertRoleAccess(claims: StaffJwtClaims, allowedRoles: ReadonlyArray<StaffRole>): void {
    if (claims.role === 'ADMIN' || allowedRoles.includes(claims.role)) return;
    throw new Error(
      `ROLE_ACCESS_DENIED: Role "${claims.role}" is not permitted for this endpoint.`
    );
  }

  /**
   * Verifies that a decoded JWT session has not been revoked, superseded, or purged.
   */
  async verifyActiveSession(db: D1Database, claims: StaffJwtClaims): Promise<void> {
    return verifyActiveSession(db, claims);
  }

  /**
   * Revokes all active sessions for a staff user by bumping token_version & min_iat_sec.
   */
  async revokeUserSessions(
    db: D1Database,
    userId: string
  ): Promise<{ tokenVersion: number; minIatSec: number }> {
    return revokeUserSessions(db, userId);
  }

  /**
   * Verifies currentPassword, updates password_hash, bumps token_version, and returns fresh JWT.
   */
  async changePassword(
    db: D1Database,
    params: {
      readonly userId: string;
      readonly currentPassword: string;
      readonly newPassword: string;
    }
  ): Promise<{ user: SafeStaffProfile; token: string }> {
    return changePassword(db, {
      userId: params.userId,
      currentPassword: params.currentPassword,
      newPassword: params.newPassword,
      staffAuth: this,
    });
  }
}

/**
 * Reads the authoritative `token_version` for a user from `staff_session_controls`.
 * Returns `1` when the row or migration 0010 table does not exist yet.
 */
export async function ensureUserTokenVersion(db: D1Database, userId: string): Promise<number> {
  try {
    const row = await db
      .prepare('SELECT token_version FROM staff_session_controls WHERE user_id = ? LIMIT 1;')
      .bind(userId)
      .first<{ token_version: number }>();
    const tv = Number(row?.token_version);
    return Number.isFinite(tv) && tv >= 1 ? tv : 1;
  } catch (err) {
    if (isMissingTableError(err, 'staff_session_controls')) {
      return 1;
    }
    throw err;
  }
}

interface CoalescedActiveSessionRow {
  readonly strict_user_existence: string | null;
  readonly ctrl_user_id: string | null;
  readonly ctrl_token_version: number | null;
  readonly ctrl_min_iat_sec: number | null;
  readonly ctrl_revoked_permanently: number | null;
  readonly user_id: string | null;
  readonly user_status: string | null;
  readonly user_role?: string | null;
  readonly user_allowed_shop_ids_json?: string | null;
}

function assertSessionControlMatchesClaims(
  claims: StaffJwtClaims,
  ctrl: {
    readonly hasCtrlRow: boolean;
    readonly tokenVersion?: unknown;
    readonly minIatSec?: unknown;
    readonly revokedPermanently?: unknown;
  }
): void {
  const nowSec = Math.floor(Date.now() / 1000);
  if (
    (ctrl.hasCtrlRow || claims.tv !== undefined || claims.sv === 1) &&
    claims.iat > nowSec + MAX_JWT_CLOCK_SKEW_SECONDS
  ) {
    throw new Error('SESSION_REVOKED: Session token issued-at timestamp exceeds allowed clock skew.');
  }
  if (!ctrl.hasCtrlRow) {
    if (claims.tv !== undefined && claims.tv !== 1) {
      throw new Error('SESSION_REVOKED: Session token version does not match active state.');
    }
    return;
  }
  if (Number(ctrl.revokedPermanently) === 1) {
    throw new Error('SESSION_REVOKED: This staff session has been permanently revoked.');
  }
  const currentVersion = Number(ctrl.tokenVersion);
  if (!Number.isSafeInteger(currentVersion) || currentVersion < 1) {
    throw new Error('SESSION_REVOKED: Authoritative session version state is invalid.');
  }
  if (claims.tv !== undefined && claims.tv !== currentVersion) {
    throw new Error('SESSION_REVOKED: Session token version has been superseded or mismatched.');
  }
  const minIatSec = Number(ctrl.minIatSec) || 0;
  if (claims.tv === undefined && minIatSec > 0 && claims.iat < minIatSec) {
    throw new Error('SESSION_REVOKED: Stateless session token predates revocation boundary.');
  }
}

/**
 * Legacy 3-query sequential session verification fallback for partial pre-0010 schemas
 * or minimal unit-test mock DBs that match only single-table SQL statements.
 */
async function verifyActiveSessionSequentialFallback(
  db: D1Database,
  claims: StaffJwtClaims
): Promise<void> {
  let strictUserExistence = false;
  try {
    const setting = await db
      .prepare("SELECT value FROM system_auth_settings WHERE key = 'strict_user_existence' LIMIT 1;")
      .first<{ value: string }>();
    strictUserExistence = setting?.value === 'true';
  } catch (err) {
    if (!isMissingTableError(err, 'system_auth_settings')) {
      throw err;
    }
  }

  try {
    const ctrl = await db
      .prepare(
        'SELECT user_id, token_version, min_iat_sec, is_owner, revoked_permanently, updated_at FROM staff_session_controls WHERE user_id = ? LIMIT 1;'
      )
      .bind(claims.sub)
      .first<StaffSessionControlRecord>();

    assertSessionControlMatchesClaims(claims, {
      hasCtrlRow: Boolean(ctrl),
      tokenVersion: ctrl?.token_version,
      minIatSec: ctrl?.min_iat_sec,
      revokedPermanently: ctrl?.revoked_permanently,
    });
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('SESSION_REVOKED')) {
      throw err;
    }
    if (!isMissingTableError(err, 'staff_session_controls')) {
      throw err;
    }
  }

  if (claims.sv === 1 || strictUserExistence) {
    const userRow = await db
      .prepare('SELECT * FROM users WHERE id = ? LIMIT 1;')
      .bind(claims.sub)
      .first<Pick<StaffUserRecord, 'id' | 'status' | 'role' | 'allowed_shop_ids_json'>>();

    if (!userRow) {
      throw new Error('SESSION_USER_REVOKED: Staff account does not exist or has been purged.');
    }
    if (userRow.status !== 'ACTIVE') {
      throw new Error('ACCOUNT_LOCKED: This internal staff account is locked.');
    }
    assertClaimsMatchAuthoritativeUser(claims, userRow.role, userRow.allowed_shop_ids_json);
    return;
  }

  try {
    const userRow = await db
      .prepare('SELECT * FROM users WHERE id = ? LIMIT 1;')
      .bind(claims.sub)
      .first<Pick<StaffUserRecord, 'id' | 'status' | 'role' | 'allowed_shop_ids_json'>>();
    if (userRow && userRow.status !== 'ACTIVE') {
      throw new Error('ACCOUNT_LOCKED: This internal staff account is locked.');
    }
    if (userRow) {
      assertClaimsMatchAuthoritativeUser(claims, userRow.role, userRow.allowed_shop_ids_json);
    }
  } catch (err) {
    if (
      err instanceof Error &&
      (err.message.startsWith('ACCOUNT_LOCKED') || err.message.startsWith('SESSION_REVOKED'))
    ) {
      throw err;
    }
    if (!isMissingTableError(err, 'users')) {
      throw err;
    }
  }
}

/**
 * Server-side session verification against `system_auth_settings`, `staff_session_controls`, and `users`.
 * Coalesces all 3 live D1 reads into 1 query (never cached so revocations/locks/RBAC changes apply instantaneously),
 * falling back to sequential reads only for pre-0010 partial schemas or single-table mock DBs.
 */
export async function verifyActiveSession(db: D1Database, claims: StaffJwtClaims): Promise<void> {
  assertCanonicalJwtClaimsShape(claims, 'SESSION');

  let row: CoalescedActiveSessionRow | null | undefined;
  try {
    row = await db
      .prepare(
        `SELECT
           s.value AS strict_user_existence,
           c.user_id AS ctrl_user_id,
           c.token_version AS ctrl_token_version,
           c.min_iat_sec AS ctrl_min_iat_sec,
           c.revoked_permanently AS ctrl_revoked_permanently,
           u.id AS user_id,
           u.status AS user_status,
           u.role AS user_role,
           u.allowed_shop_ids_json AS user_allowed_shop_ids_json
         FROM (SELECT 1) AS _anchor
         LEFT JOIN system_auth_settings s ON s.key = 'strict_user_existence'
         LEFT JOIN staff_session_controls c ON c.user_id = ?
         LEFT JOIN users u ON u.id = ?
         LIMIT 1;`
      )
      .bind(claims.sub, claims.sub)
      .first<CoalescedActiveSessionRow>();
  } catch (err) {
    if (
      isMissingTableError(err, 'system_auth_settings') ||
      isMissingTableError(err, 'staff_session_controls') ||
      isMissingTableError(err, 'users')
    ) {
      return verifyActiveSessionSequentialFallback(db, claims);
    }
    throw err;
  }

  if (!row) {
    return verifyActiveSessionSequentialFallback(db, claims);
  }

  assertSessionControlMatchesClaims(claims, {
    hasCtrlRow: Boolean(row.ctrl_user_id),
    tokenVersion: row.ctrl_token_version,
    minIatSec: row.ctrl_min_iat_sec,
    revokedPermanently: row.ctrl_revoked_permanently,
  });

  const strictUserExistence = row.strict_user_existence === 'true';

  if (claims.sv === 1 || strictUserExistence) {
    if (!row.user_id) {
      throw new Error('SESSION_USER_REVOKED: Staff account does not exist or has been purged.');
    }
    if (row.user_status !== 'ACTIVE') {
      throw new Error('ACCOUNT_LOCKED: This internal staff account is locked.');
    }
    assertClaimsMatchAuthoritativeUser(claims, row.user_role, row.user_allowed_shop_ids_json);
    return;
  }

  if (row.user_id && row.user_status !== 'ACTIVE') {
    throw new Error('ACCOUNT_LOCKED: This internal staff account is locked.');
  }
  if (row.user_id) {
    assertClaimsMatchAuthoritativeUser(claims, row.user_role, row.user_allowed_shop_ids_json);
  }
}

/**
 * Revokes existing sessions for a staff account by bumping `token_version` and advancing `min_iat_sec`.
 * Same-second re-login receives the newer `tv` and remains valid while older tokens fail immediately.
 */
export async function revokeUserSessions(
  db: D1Database,
  userId: string
): Promise<{ tokenVersion: number; minIatSec: number }> {
  const cleanUserId = userId.trim();
  if (!cleanUserId) {
    throw new Error('USER_NOT_FOUND: Target userId is required.');
  }

  const nowMs = Date.now();
  const minIatSec = Math.floor(nowMs / 1000) + 1;

  await db
    .prepare(
      `INSERT INTO staff_session_controls (user_id, token_version, min_iat_sec, is_owner, revoked_permanently, updated_at)
       VALUES (?, 2, ?, 0, 0, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         token_version = staff_session_controls.token_version + 1,
         min_iat_sec = MAX(staff_session_controls.min_iat_sec, excluded.min_iat_sec),
         updated_at = excluded.updated_at;`
    )
    .bind(cleanUserId, minIatSec, nowMs)
    .run();

  const updated = await db
    .prepare('SELECT token_version, min_iat_sec FROM staff_session_controls WHERE user_id = ? LIMIT 1;')
    .bind(cleanUserId)
    .first<{ token_version: number; min_iat_sec: number }>();

  return {
    tokenVersion: Number(updated?.token_version) || 2,
    minIatSec: Number(updated?.min_iat_sec) || minIatSec,
  };
}

/**
 * Verifies currentPassword, stores a new PBKDF2-SHA256 hash (>= 10 chars), bumps token_version,
 * writes a sanitized CHANGE_STAFF_PASSWORD audit log, and returns a fresh `{ user, token }`.
 */
export async function changePassword(
  db: D1Database,
  params: {
    readonly userId: string;
    readonly currentPassword: string;
    readonly newPassword: string;
    readonly staffAuth?: StaffAuthService;
    readonly jwtSecret?: string;
  }
): Promise<{ user: SafeStaffProfile; token: string }> {
  const auth =
    params.staffAuth ??
    (params.jwtSecret ? new StaffAuthService(params.jwtSecret) : null);
  if (!auth) {
    throw new Error('INVALID_JWT_SECRET: StaffAuthService or jwtSecret is required to issue fresh JWT.');
  }

  const cleanUserId = String(params.userId ?? '').trim();
  if (!cleanUserId) {
    throw new Error('USER_NOT_FOUND: User ID is required.');
  }
  if (!params.currentPassword) {
    throw new Error('INVALID_CREDENTIALS: Current password is required.');
  }
  if (!params.newPassword || params.newPassword.length < 10) {
    throw new Error('WEAK_PASSWORD: New password must be at least 10 characters.');
  }
  if (isTrivialPassword(params.newPassword)) {
    throw new Error('WEAK_PASSWORD: New password is too common or trivial.');
  }

  const row = await db
    .prepare('SELECT * FROM users WHERE id = ? LIMIT 1;')
    .bind(cleanUserId)
    .first<StaffUserRecord>();

  if (!row) {
    throw new Error(`USER_NOT_FOUND: Staff user "${cleanUserId}" does not exist.`);
  }
  if (row.status !== 'ACTIVE') {
    throw new Error('ACCOUNT_LOCKED: This internal staff account is locked.');
  }

  const validCurrent = await auth.verifyPassword(params.currentPassword, row.password_hash);
  if (!validCurrent) {
    throw new Error('INVALID_CREDENTIALS: Current password is incorrect.');
  }

  const allowedShopIds = parseAuthoritativeAllowedShopIdsStrict(row.allowed_shop_ids_json);

  const nextHash = await auth.hashPassword(params.newPassword);
  const nowMs = Date.now();

  await db
    .prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?;')
    .bind(nextHash, nowMs, cleanUserId)
    .run();

  const { tokenVersion } = await revokeUserSessions(db, cleanUserId);

  const auditId = `aud_pwd_${cleanUserId}_${nowMs}_${Math.random().toString(36).slice(2, 7)}`;
  await db
    .prepare(
      `INSERT INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
       VALUES (?, ?, 'CHANGE_STAFF_PASSWORD', 'USER', ?, ?, ?);`
    )
    .bind(
      auditId,
      cleanUserId,
      cleanUserId,
      `Rotated staff password and bumped token_version=${tokenVersion}`,
      nowMs
    )
    .run();

  const profile: SafeStaffProfile = {
    id: row.id,
    email: row.email,
    fullName: row.full_name,
    role: row.role,
    allowedShopIds,
    status: row.status,
    createdAt: row.created_at,
  };

  const token = await auth.issueJwt(profile, { tv: tokenVersion, sv: 1 });
  return { user: profile, token };
}
