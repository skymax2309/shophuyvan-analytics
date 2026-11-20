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
}

const INHOUSE_WORKSPACE_ID = 'inhouse_default';
const PBKDF2_ITERATIONS = 100_000;
const DEFAULT_JWT_TTL_SECONDS = 24 * 60 * 60; // 24 hours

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
   */
  async issueJwt(profile: SafeStaffProfile): Promise<string> {
    const nowSec = Math.floor(Date.now() / 1000);
    const claims: StaffJwtClaims = {
      sub: profile.id,
      email: profile.email,
      fullName: profile.fullName,
      role: profile.role,
      allowedShopIds: profile.allowedShopIds,
      iat: nowSec,
      exp: nowSec + this.tokenTtlSeconds,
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
    if (!claims.exp || claims.exp <= nowSec) {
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

    await this.ensureInhouseWorkspace(db);

    const now = Date.now();
    const userId = `usr_${now.toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    const passwordHash = await this.hashPassword(params.password);
    const allowedShops = params.role === 'ADMIN' ? ['*'] : Array.from(new Set(params.allowedShopIds));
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

    const token = await this.issueJwt(profile);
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
    const row = await db
      .prepare('SELECT * FROM users WHERE email = ? LIMIT 1;')
      .bind(normalizedEmail)
      .first<StaffUserRecord>();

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

    const profile: SafeStaffProfile = {
      id: row.id,
      email: row.email,
      fullName: row.full_name,
      role: row.role,
      allowedShopIds: parseAllowedShopIds(row.allowed_shop_ids_json),
      status: row.status,
      createdAt: row.created_at,
    };

    const token = await this.issueJwt(profile);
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
   * Updates a staff user's role, allowed shop IDs, or status (ADMIN action).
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
    const existing = await db
      .prepare('SELECT * FROM users WHERE id = ? LIMIT 1;')
      .bind(params.targetUserId)
      .first<StaffUserRecord>();

    if (!existing) {
      throw new Error(`USER_NOT_FOUND: Staff user "${params.targetUserId}" does not exist.`);
    }

    const nextRole = params.role ?? existing.role;
    const nextShops =
      nextRole === 'ADMIN'
        ? ['*']
        : params.allowedShopIds
          ? Array.from(new Set(params.allowedShopIds))
          : parseAllowedShopIds(existing.allowed_shop_ids_json);
    const nextStatus = params.status ?? existing.status;
    const now = Date.now();

    const updateStmt = db
      .prepare(
        `UPDATE users
         SET role = ?, allowed_shop_ids_json = ?, status = ?, updated_at = ?
         WHERE id = ?;`
      )
      .bind(nextRole, JSON.stringify(nextShops), nextStatus, now, params.targetUserId);

    const auditStmt = db
      .prepare(
        `INSERT INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
         VALUES (?, ?, 'UPDATE_STAFF_RBAC', 'USER', ?, ?, ?);`
      )
      .bind(
        `aud_rbac_${params.targetUserId}_${now}`,
        params.operatorId,
        params.targetUserId,
        `Updated role=${nextRole}, status=${nextStatus}, shops=${JSON.stringify(nextShops)}`,
        now
      );

    await db.batch([updateStmt, auditStmt]);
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
}
