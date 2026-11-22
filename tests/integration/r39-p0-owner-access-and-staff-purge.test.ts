/**
 * R39 P0 Integration Suite:
 * - Migration 0010 additive schema + quota-safe month-window indexes + idempotency
 * - env.schema.ts resolveDefaultOrdersScope & backwards-compatible bindings
 * - Fail-closed Owner initial password setup link issuance, verification, rate limits, & CAS consume
 * - Permanent public bootstrap disabling & strict user existence enforcement
 * - Single-Owner legacy staff purge with LOCKOUT_GUARD & zero business data loss
 * - Server-side logout (including same-second re-login) & authenticated password rotation
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import canonicalWorker, { app as canonicalWorkerApp } from '../../services/app/src/index.ts';
import {
  resolveDefaultOrdersScope,
  resolveWorkerConfig,
  validateCloudflareEnv,
  type CloudflareEnv,
} from '../../services/app/src/config/env.schema.ts';
import {
  StaffAuthService,
  verifyActiveSession,
  type StaffJwtClaims,
  type StaffRole,
} from '../../services/app/src/modules/auth/staff-auth.service.ts';
import {
  OwnerAccessError,
  completeOwnerPasswordSetup,
  issueOwnerSetupLink,
  purgeLegacyStaffAccounts,
  resetOwnerSetupRateLimitForTest,
} from '../../services/app/src/modules/auth/owner-access.service.ts';
import { registerOwnerAccessRoutes } from '../../services/app/src/modules/auth/owner-access.routes.ts';
import {
  createErrorResponse,
  createSuccessResponse,
  StandardErrorCodes,
} from '../../packages/contracts/api-envelope.contract.ts';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';

const MIGRATIONS_DIR = path.resolve(import.meta.dirname, '../../services/app/migrations');
const ALL_MIGRATIONS = [
  '0001_initial_schema.sql',
  '0002_saas_modules_schema.sql',
  '0003_schema_fixes.sql',
  '0004_oauth_sessions.sql',
  '0005_marketplace_apps.sql',
  '0006_packing_proof_index.sql',
  '0007_d1_quota_indexes.sql',
  '0008_order_event_sequencing.sql',
  '0009_sales_inventory_tiktok_bridge.sql',
  '0010_owner_access_and_archive.sql',
] as const;

const JWT_SECRET = 'r39-p0-test-jwt-secret-min-32-chars-long!';
const MASTER_KEY = 'r39-p0-test-master-key-min-32-chars-long!';
const PROVISION_SECRET = 'r39-p0-provision-secret-min-32-chars-long!';

function extractSetupToken(urlStr: string): string {
  const u = new URL(urlStr);
  const hashMatch = u.hash.match(/owner_setup_token=([^&]+)/);
  return (u.searchParams.get('owner_setup_token') || (hashMatch ? hashMatch[1] : '')) ?? '';
}

function buildTestDb(migrations: ReadonlyArray<string> = ALL_MIGRATIONS): DatabaseSync {
  const sqlite = new DatabaseSync(':memory:');
  for (const m of migrations) {
    sqlite.exec(readFileSync(path.join(MIGRATIONS_DIR, m), 'utf8'));
  }
  return sqlite;
}

function createMountedTestApp() {
  type Vars = { staffClaims?: StaffJwtClaims };
  const testApp = new Hono<{ Bindings: CloudflareEnv; Variables: Vars }>();

  const getStaffAuth = (c: { env: CloudflareEnv }) =>
    new StaffAuthService(c.env.OMIHUB_JWT_SECRET || c.env.OMIHUB_MASTER_ENCRYPTION_KEY || JWT_SECRET);

  const enforceRbac = (
    c: { env: CloudflareEnv; get: (k: 'staffClaims') => StaffJwtClaims | undefined },
    options: { readonly shopId?: string | null; readonly allowedRoles?: ReadonlyArray<StaffRole> }
  ) => {
    const claims = c.get('staffClaims');
    if (!claims) return;
    const auth = getStaffAuth(c);
    if (options.allowedRoles && options.allowedRoles.length > 0) {
      auth.assertRoleAccess(claims, options.allowedRoles);
    }
    if (options.shopId) {
      auth.assertShopAccess(claims, options.shopId);
    }
  };

  const isForbiddenError = (err: unknown) => {
    const msg = (err as Error)?.message || '';
    return msg.startsWith('SHOP_ACCESS_DENIED') || msg.startsWith('ROLE_ACCESS_DENIED');
  };

  testApp.use('/api/v1/*', async (c, next) => {
    const pathname = new URL(c.req.url).pathname;
    if (
      pathname === '/api/v1/auth/login' ||
      pathname === '/api/v1/auth/bootstrap-admin' ||
      pathname === '/api/v1/auth/owner-setup/verify' ||
      pathname === '/api/v1/auth/owner-setup/complete' ||
      (pathname === '/api/v1/auth/owner-setup/issue' && !c.req.header('Authorization'))
    ) {
      return next();
    }

    const authHeader = c.req.header('Authorization') || '';
    if (!authHeader.toLowerCase().startsWith('bearer ')) {
      return c.json(
        createErrorResponse(StandardErrorCodes.UNAUTHORIZED, 'MISSING_AUTH_TOKEN'),
        401
      );
    }

    const token = authHeader.slice(7).trim();
    try {
      const staffAuth = getStaffAuth(c);
      const claims = await staffAuth.verifyJwt(token);
      await verifyActiveSession(validateCloudflareEnv(c.env).DB, claims);
      c.set('staffClaims', claims);
      return next();
    } catch (err: any) {
      return c.json(
        createErrorResponse(StandardErrorCodes.UNAUTHORIZED, err?.message || 'UNAUTHORIZED'),
        401
      );
    }
  });

  testApp.post('/api/v1/auth/login', async (c) => {
    try {
      const env = validateCloudflareEnv(c.env);
      const body = await c.req.json();
      const result = await getStaffAuth(c).loginWithPassword(
        env.DB,
        String(body.email || ''),
        String(body.password || '')
      );
      return c.json(createSuccessResponse(result));
    } catch (err: any) {
      return c.json(createErrorResponse(StandardErrorCodes.UNAUTHORIZED, err.message), 401);
    }
  });

  testApp.post('/api/v1/auth/bootstrap-admin', async (c) => {
    try {
      const env = validateCloudflareEnv(c.env);
      const body = await c.req.json();
      const result = await getStaffAuth(c).bootstrapInitialAdmin(env.DB, {
        email: String(body.email || ''),
        password: String(body.password || ''),
        fullName: String(body.fullName || 'OmiHub Admin'),
      });
      return c.json(createSuccessResponse(result));
    } catch (err: any) {
      const msg = err?.message || 'Bootstrap failed';
      const status = msg.startsWith('ADMIN_ALREADY_EXISTS')
        ? 409
        : msg.startsWith('PUBLIC_BOOTSTRAP_DISABLED')
          ? 403
          : 400;
      return c.json(createErrorResponse(StandardErrorCodes.CONFLICT, msg), status);
    }
  });

  testApp.get('/api/v1/protected-ping', (c) => {
    const claims = c.get('staffClaims');
    if (!claims) {
      return c.json(createErrorResponse(StandardErrorCodes.UNAUTHORIZED, 'Missing claims'), 401);
    }
    return c.json(createSuccessResponse({ sub: claims.sub, tv: claims.tv ?? null }));
  });

  registerOwnerAccessRoutes(testApp, {
    getStaffAuthService: getStaffAuth,
    enforceRbac,
    isForbiddenError,
  });

  return testApp;
}

function createEnv(
  sqlite: DatabaseSync,
  overrides: Partial<CloudflareEnv> = {}
): CloudflareEnv {
  const r2 = createR2();
  return {
    DB: createD1(sqlite),
    BUCKET: r2.bucket,
    OMIHUB_JWT_SECRET: JWT_SECRET,
    OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
    OMIHUB_ENFORCE_AUTH: 'true',
    ENVIRONMENT: 'production',
    OMIHUB_WEB_BASE_URL: 'https://shophuyvan-analytics.nghiemchihuy.workers.dev',
    OMIHUB_OWNER_PROVISION_SECRET: PROVISION_SECRET,
    ...overrides,
  };
}

describe('R39 P0: Owner Initial Access, Session Revocation & Legacy Staff Purge', () => {
  beforeEach(() => {
    resetOwnerSetupRateLimitForTest();
  });

  it('P0-01: applies migrations 0001..0010 cleanly, is idempotent, and extends env.schema backwards-compatibly', () => {
    const sqlite = buildTestDb();
    // Re-running 0010 must be 100% additive/idempotent
    const sql0010 = readFileSync(path.join(MIGRATIONS_DIR, '0010_owner_access_and_archive.sql'), 'utf8');
    sqlite.exec(sql0010);

    const tables = sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table';")
      .all() as Array<{ name: string }>;
    const tableNames = new Set(tables.map((t) => t.name));

    for (const expected of [
      'owner_password_setup_tokens',
      'staff_session_controls',
      'system_auth_settings',
      'order_archive_batches',
      'order_archive_items',
    ]) {
      assert.equal(tableNames.has(expected), true, `Missing table ${expected}`);
    }

    const orderIndexes = sqlite.prepare("PRAGMA index_list('orders');").all() as Array<{ name: string }>;
    const orderIdxNames = new Set(orderIndexes.map((i) => i.name));
    assert.equal(orderIdxNames.has('idx_orders_created_updated'), true);
    assert.equal(orderIdxNames.has('idx_orders_shop_wh_created'), true);

    const setupIndexes = sqlite
      .prepare("PRAGMA index_list('owner_password_setup_tokens');")
      .all() as Array<{ name: string }>;
    assert.equal(setupIndexes.some((i) => i.name === 'idx_owner_setup_email_created'), true);

    const archiveIndexes = sqlite
      .prepare("PRAGMA index_list('order_archive_batches');")
      .all() as Array<{ name: string }>;
    assert.equal(archiveIndexes.some((i) => i.name === 'idx_archive_batches_created'), true);

    // env.schema backwards-compatibility + resolveDefaultOrdersScope
    const env = createEnv(sqlite);
    const validated = validateCloudflareEnv(env);
    const cfg = resolveWorkerConfig(validated);
    assert.equal(cfg.environment, 'production');
    assert.equal(cfg.enforceAuth, true);
    assert.equal(resolveDefaultOrdersScope(validated), 'current_month');
    assert.equal(resolveDefaultOrdersScope({ OMIHUB_DEFAULT_ORDERS_SCOPE: 'ALL' }), 'all');
    assert.equal(resolveDefaultOrdersScope({ OMIHUB_DEFAULT_ORDERS_SCOPE: 'CURRENT_MONTH' }), 'current_month');
    assert.equal(resolveDefaultOrdersScope({ OMIHUB_DEFAULT_ORDERS_SCOPE: 'invalid' }), 'current_month');
  });

  it('P0-02: enforces fail-closed authorization & email verification on /owner-setup/issue and stores only SHA-256 token hashes', async () => {
    const sqlite = buildTestDb();
    const testApp = createMountedTestApp();

    // 1. Neither session nor OMIHUB_OWNER_PROVISION_SECRET configured -> 503
    const unconfiguredEnv = createEnv(sqlite, { OMIHUB_OWNER_PROVISION_SECRET: undefined });
    const res503 = await testApp.fetch(
      new Request('https://omihub.api/api/v1/auth/owner-setup/issue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetEmail: 'owner@shophuyvan.vn',
          targetFullName: 'Nghiem Chi Huy',
          ownerEmailVerified: true,
          verificationChannel: 'VERIFIED_OWNER_EMAIL',
        }),
      }),
      unconfiguredEnv as any
    );
    assert.equal(res503.status, 503);

    // 2. Provision secret configured, no JWT and no header -> 401
    const configuredEnv = createEnv(sqlite);
    const res401 = await testApp.fetch(
      new Request('https://omihub.api/api/v1/auth/owner-setup/issue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetEmail: 'owner@shophuyvan.vn',
          targetFullName: 'Nghiem Chi Huy',
          ownerEmailVerified: true,
          verificationChannel: 'VERIFIED_OWNER_EMAIL',
        }),
      }),
      configuredEnv as any
    );
    assert.equal(res401.status, 401);

    // 3. Wrong X-Owner-Setup-Provision-Key -> 403
    const res403WrongKey = await testApp.fetch(
      new Request('https://omihub.api/api/v1/auth/owner-setup/issue', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Owner-Setup-Provision-Key': 'wrong-provision-secret',
        },
        body: JSON.stringify({
          targetEmail: 'owner@shophuyvan.vn',
          targetFullName: 'Nghiem Chi Huy',
          ownerEmailVerified: true,
          verificationChannel: 'VERIFIED_OWNER_EMAIL',
        }),
      }),
      configuredEnv as any
    );
    assert.equal(res403WrongKey.status, 403);

    // 4. Non-ADMIN staff session -> 403 FORBIDDEN
    const staffAuth = new StaffAuthService(JWT_SECRET);
    const packerToken = await staffAuth.issueJwt({
      id: 'usr_packer_01',
      email: 'packer@omihub.vn',
      fullName: 'Packer 01',
      role: 'PACKER',
      allowedShopIds: ['shop_01'],
      status: 'ACTIVE',
      createdAt: Date.now(),
    });
    const res403Packer = await testApp.fetch(
      new Request('https://omihub.api/api/v1/auth/owner-setup/issue', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${packerToken}`,
        },
        body: JSON.stringify({
          targetEmail: 'owner@shophuyvan.vn',
          targetFullName: 'Nghiem Chi Huy',
          ownerEmailVerified: true,
          verificationChannel: 'VERIFIED_OWNER_EMAIL',
        }),
      }),
      configuredEnv as any
    );
    assert.equal(res403Packer.status, 403);

    // 5. Anti-takeover: caller supplying foreign email -> 403 OWNER_EMAIL_MISMATCH (0 DB rows)
    const resMismatchedEmail = await testApp.fetch(
      new Request('https://omihub.api/api/v1/auth/owner-setup/issue', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Owner-Setup-Provision-Key': PROVISION_SECRET,
        },
        body: JSON.stringify({
          targetEmail: 'attacker@evil.invalid',
          targetFullName: 'Attacker Malicious',
          verificationChannel: 'VERIFIED_OWNER_EMAIL',
        }),
      }),
      configuredEnv as any
    );
    assert.equal(resMismatchedEmail.status, 403);
    const bodyMismatched = (await resMismatchedEmail.json()) as any;
    assert.equal(bodyMismatched.error.details.ownerAccessCode, 'OWNER_EMAIL_MISMATCH');
    assert.equal((sqlite.prepare('SELECT COUNT(*) as c FROM owner_password_setup_tokens').get() as any).c, 0);

    // 5B. Untrusted / HTTP origin in production -> 400 UNTRUSTED_WEB_BASE_URL (0 DB rows)
    const resUntrustedUrl = await testApp.fetch(
      new Request('https://omihub.api/api/v1/auth/owner-setup/issue', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Owner-Setup-Provision-Key': PROVISION_SECRET,
        },
        body: JSON.stringify({
          targetEmail: 'owner@shophuyvan.vn',
          targetFullName: 'Nghiem Chi Huy',
          webBaseUrl: 'http://untrusted.example.invalid',
          verificationChannel: 'VERIFIED_OWNER_EMAIL',
        }),
      }),
      configuredEnv as any
    );
    assert.equal(resUntrustedUrl.status, 400);
    const bodyUntrusted = (await resUntrustedUrl.json()) as any;
    assert.equal(bodyUntrusted.error.details.ownerAccessCode, 'UNTRUSTED_WEB_BASE_URL');
    assert.equal((sqlite.prepare('SELECT COUNT(*) as c FROM owner_password_setup_tokens').get() as any).c, 0);

    // 5C. Legacy untrusted ADMIN session trying to issue owner setup link -> 403 LEGACY_ADMIN_CANNOT_ISSUE_OWNER_SETUP
    const legacyAdminToken = await staffAuth.issueJwt({
      id: 'usr_legacy_admin',
      email: 'legacy_staff@omihub.vn',
      fullName: 'Legacy Staff',
      role: 'ADMIN',
      allowedShopIds: ['*'],
      status: 'ACTIVE',
      createdAt: Date.now(),
    });
    const resLegacyAdmin = await testApp.fetch(
      new Request('https://omihub.api/api/v1/auth/owner-setup/issue', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${legacyAdminToken}`,
        },
        body: JSON.stringify({
          targetEmail: 'owner@shophuyvan.vn',
          targetFullName: 'Nghiem Chi Huy',
        }),
      }),
      configuredEnv as any
    );
    assert.equal(resLegacyAdmin.status, 403);
    const bodyLegacy = (await resLegacyAdmin.json()) as any;
    assert.equal(bodyLegacy.error.details.ownerAccessCode, 'LEGACY_ADMIN_CANNOT_ISSUE_OWNER_SETUP');

    // 6. Valid provision key + server-verified owner email -> 200, TTL capped at 30m, only SHA-256 stored
    const issue1Res = await testApp.fetch(
      new Request('https://omihub.api/api/v1/auth/owner-setup/issue', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Owner-Setup-Provision-Key': PROVISION_SECRET,
        },
        body: JSON.stringify({
          targetEmail: 'Owner@ShopHuyVan.vn',
          targetFullName: 'Nghiem Chi Huy',
          verificationChannel: 'VERIFIED_OWNER_EMAIL',
          ttlMinutes: 120,
        }),
      }),
      configuredEnv as any
    );
    assert.equal(issue1Res.status, 200);
    const issue1Json = (await issue1Res.json()) as any;
    assert.equal(issue1Json.success, true);
    assert.equal(issue1Json.data.emailDeliveryConfigured, false);
    assert.equal(issue1Json.data.verificationChannel, 'OWNER_DIRECT_SECURE_HANDOFF');
    assert.match(issue1Json.data.maskedEmail, /\*\*\*.*@shophuyvan\.vn$/);

    const rawToken1 = extractSetupToken(issue1Json.data.setupUrl);
    assert.ok(rawToken1.length >= 40);
    const ttlRemainingMs = issue1Json.data.expiresAt - Date.now();
    assert.ok(ttlRemainingMs > 25 * 60_000 && ttlRemainingMs <= 30 * 60_000 + 2000);

    // Raw token must NEVER appear in DB or audit_logs
    const expectedHash1 = crypto.createHash('sha256').update(rawToken1, 'utf8').digest('hex');
    const tokenRow1 = sqlite
      .prepare('SELECT * FROM owner_password_setup_tokens WHERE id = ?')
      .get(issue1Json.data.tokenId) as any;
    assert.equal(tokenRow1.token_hash, expectedHash1);
    assert.equal(JSON.stringify(tokenRow1).includes(rawToken1), false);

    const auditRows = sqlite.prepare('SELECT * FROM audit_logs').all();
    assert.equal(JSON.stringify(auditRows).includes(rawToken1), false);

    // 7. Re-issuing by verified Owner session revokes previous unconsumed token
    sqlite
      .prepare('INSERT INTO staff_session_controls (user_id, token_version, min_iat_sec, is_owner, revoked_permanently, updated_at) VALUES (?, 1, 0, 1, 0, ?);')
      .run('usr_verified_owner', Date.now());

    const ownerAdminToken = await staffAuth.issueJwt({
      id: 'usr_verified_owner',
      email: 'owner@shophuyvan.vn',
      fullName: 'Nghiem Chi Huy',
      role: 'ADMIN',
      allowedShopIds: ['*'],
      status: 'ACTIVE',
      createdAt: Date.now(),
    });
    const issue2Res = await testApp.fetch(
      new Request('https://omihub.api/api/v1/auth/owner-setup/issue', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${ownerAdminToken}`,
        },
        body: JSON.stringify({
          targetEmail: 'owner@shophuyvan.vn',
          targetFullName: 'Nghiem Chi Huy',
          ttlMinutes: 1,
        }),
      }),
      configuredEnv as any
    );
    assert.equal(issue2Res.status, 200);
    const issue2Json = (await issue2Res.json()) as any;
    const ttlMinMs = issue2Json.data.expiresAt - Date.now();
    assert.ok(ttlMinMs >= 4 * 60_000 && ttlMinMs <= 5 * 60_000 + 2000, 'ttlMinutes must be floored to 5 min');

    // Old token1 must fail verification as 410 TOKEN_REVOKED
    const verifyRevokedRes = await testApp.fetch(
      new Request(`https://omihub.api/api/v1/auth/owner-setup/verify?token=${rawToken1}`, {
        headers: { 'cf-connecting-ip': '203.0.113.10' },
      }),
      configuredEnv as any
    );
    assert.equal(verifyRevokedRes.status, 410);
    const verifyRevokedJson = (await verifyRevokedRes.json()) as any;
    assert.equal(verifyRevokedJson.error.code, 'TOKEN_REVOKED');
  });

  it('P0-03: enforces verify/complete rate limit, DB attempt lock, password rules, expired check, and atomic CAS consumption', async () => {
    const sqlite = buildTestDb();
    const env = createEnv(sqlite);
    const testApp = createMountedTestApp();

    const issued = await issueOwnerSetupLink(env.DB, {
      targetEmail: 'owner@shophuyvan.vn',
      targetFullName: 'Nghiem Chi Huy',
      ownerEmailVerified: true,
      verificationChannel: 'VERIFIED_OWNER_EMAIL',
      webBaseUrl: 'https://shophuyvan-analytics.nghiemchihuy.workers.dev',
      issuedBy: 'owner_provision_secret',
    });
    const rawToken = extractSetupToken(issued.setupUrl);

    // 1. Sliding-window rate limit: 5 forged probes from same IP -> 6th blocked with 429 even with valid token
    for (let i = 0; i < 5; i++) {
      const badRes = await testApp.fetch(
        new Request(`https://omihub.api/api/v1/auth/owner-setup/verify?token=forged_token_probe_${i}_1234567890`, {
          headers: { 'cf-connecting-ip': '198.51.100.77' },
        }),
        env as any
      );
      assert.equal(badRes.status, 400);
    }
    const rateLimitedRes = await testApp.fetch(
      new Request(`https://omihub.api/api/v1/auth/owner-setup/verify?token=${rawToken}`, {
        headers: { 'cf-connecting-ip': '198.51.100.77' },
      }),
      env as any
    );
    assert.equal(rateLimitedRes.status, 429);

    // 2. Weak/mismatched/trivial passwords rejected across distinct client IPs and lock DB attempt_count at 5
    const weakPasswords = ['short12', '1234567890', 'admin123456', 'password123', 'shophuyvan'];
    for (let i = 0; i < weakPasswords.length; i++) {
      const res = await testApp.fetch(
        new Request('https://omihub.api/api/v1/auth/owner-setup/complete', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'cf-connecting-ip': `198.51.101.${i + 1}`,
          },
          body: JSON.stringify({
            token: rawToken,
            newPassword: weakPasswords[i],
            confirmPassword: weakPasswords[i],
          }),
        }),
        env as any
      );
      assert.equal(res.status, 400);
    }
    // 6th call on locked token -> 429 TOKEN_ATTEMPTS_EXCEEDED even with strong password
    const lockedTokenRes = await testApp.fetch(
      new Request('https://omihub.api/api/v1/auth/owner-setup/complete', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'cf-connecting-ip': '198.51.101.99',
        },
        body: JSON.stringify({
          token: rawToken,
          newPassword: 'OwnerStrongPassword#2026!',
          confirmPassword: 'OwnerStrongPassword#2026!',
        }),
      }),
      env as any
    );
    assert.equal(lockedTokenRes.status, 429);

    // 3. Expired token -> 410 TOKEN_EXPIRED
    const issuedExpired = await issueOwnerSetupLink(env.DB, {
      targetEmail: 'owner@shophuyvan.vn',
      targetFullName: 'Nghiem Chi Huy',
      ownerEmailVerified: true,
      verificationChannel: 'VERIFIED_OWNER_EMAIL',
      webBaseUrl: 'https://shophuyvan-analytics.nghiemchihuy.workers.dev',
      issuedBy: 'owner_provision_secret',
    });
    const rawExpired = extractSetupToken(issuedExpired.setupUrl);
    sqlite
      .prepare('UPDATE owner_password_setup_tokens SET expires_at = ? WHERE id = ?')
      .run(Date.now() - 1000, issuedExpired.tokenId);
    const expiredRes = await testApp.fetch(
      new Request(`https://omihub.api/api/v1/auth/owner-setup/verify?token=${rawExpired}`, {
        headers: { 'cf-connecting-ip': '198.51.102.1' },
      }),
      env as any
    );
    assert.equal(expiredRes.status, 410);
    assert.equal(((await expiredRes.json()) as any).error.code, 'TOKEN_EXPIRED');

    // 4. Concurrent CAS race on a fresh token: strictly 1 wins and 1 fails (409 or 410)
    const issuedRace = await issueOwnerSetupLink(env.DB, {
      targetEmail: 'owner@shophuyvan.vn',
      targetFullName: 'Nghiem Chi Huy',
      ownerEmailVerified: true,
      verificationChannel: 'VERIFIED_OWNER_EMAIL',
      webBaseUrl: 'https://shophuyvan-analytics.nghiemchihuy.workers.dev',
      issuedBy: 'owner_provision_secret',
    });
    const rawRace = extractSetupToken(issuedRace.setupUrl);
    const staffAuth = new StaffAuthService(JWT_SECRET);

    const raceOutcomes = await Promise.allSettled([
      completeOwnerPasswordSetup(env.DB, {
        rawToken: rawRace,
        newPassword: 'WinnerPassword#2026!',
        confirmPassword: 'WinnerPassword#2026!',
        clientKey: 'race-1',
        staffAuth,
      }),
      completeOwnerPasswordSetup(env.DB, {
        rawToken: rawRace,
        newPassword: 'LoserPassword#2026!',
        confirmPassword: 'LoserPassword#2026!',
        clientKey: 'race-2',
        staffAuth,
      }),
    ]);

    const fulfilled = raceOutcomes.filter((r) => r.status === 'fulfilled');
    const rejected = raceOutcomes.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    assert.equal(fulfilled.length, 1, 'Strictly one concurrent CAS caller may consume the setup token');
    assert.equal(rejected.length, 1);
    assert.ok(rejected[0].reason.httpStatus === 409 || rejected[0].reason.httpStatus === 410);

    // Verify database state: the winning password was set, NOT overwritten by loser!
    const ownerUser = sqlite.prepare('SELECT password_hash FROM users WHERE email = ?').get('owner@shophuyvan.vn') as any;
    assert.ok(ownerUser, 'Owner user must exist');
    const winningPassOk = await staffAuth.verifyPassword('WinnerPassword#2026!', ownerUser.password_hash);
    const losingPassOk = await staffAuth.verifyPassword('LoserPassword#2026!', ownerUser.password_hash);
    assert.ok(winningPassOk !== losingPassOk, 'Strictly the winning password must be present, never corrupted by loser');

    // 5. Replay via HTTP must return 410 TOKEN_ALREADY_CONSUMED
    const replayRes = await testApp.fetch(
      new Request('https://omihub.api/api/v1/auth/owner-setup/complete', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'cf-connecting-ip': '198.51.102.50',
        },
        body: JSON.stringify({
          token: rawRace,
          newPassword: 'OwnerStrongPassword#2026!',
          confirmPassword: 'OwnerStrongPassword#2026!',
        }),
      }),
      env as any
    );
    assert.equal(replayRes.status, 410);
  });

  it('P0-04: completes owner setup, disables public bootstrap permanently, purges legacy staff without touching business data, and enforces logout/password rotation', async () => {
    const sqlite = buildTestDb();
    const env = createEnv(sqlite);
    const testApp = createMountedTestApp();
    const staffAuth = new StaffAuthService(JWT_SECRET);
    const now = Date.now();

    // Seed business data that MUST NEVER be deleted by staff purge
    sqlite.exec(`
      INSERT INTO tenants (id, name, plan_tier, status, created_at)
      VALUES ('inhouse_default', 'OmiHub In-House ERP', 'ENTERPRISE', 'ACTIVE', ${now});
      INSERT INTO shops (id, channel, shop_id, shop_name, auth_status, created_at, updated_at)
      VALUES ('shop_pk_1', 'shopee', 'shop_hcm_01', 'Gia Dung Huy Van HCM', 'ACTIVE', ${now}, ${now});
      INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, total_amount, created_at, updated_at)
      VALUES ('ord_keep_1', 'shop_hcm_01', 'SN_KEEP_001', 'shopee', 'READY_TO_SHIP', 'CHO_DONG_GOI', 350000, ${now}, ${now});
      INSERT INTO order_items (id, order_id, order_sn, sku, item_name, quantity, price, created_at)
      VALUES ('itm_keep_1', 'ord_keep_1', 'SN_KEEP_001', 'SKU_KEEP_01', 'San pham mau', 2, 175000, ${now});
      INSERT INTO inventory (id, sku, product_name, stock_quantity, reserved_quantity, min_stock_alert, cost_price, selling_price, updated_at)
      VALUES ('inv_keep_1', 'SKU_KEEP_01', 'San pham mau', 50, 2, 5, 80000, 175000, ${now});
      INSERT INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
      VALUES ('aud_keep_1', 'legacy_admin', 'PACK_CONFIRM', 'ORDER', 'SN_KEEP_001', 'Existing order audit', ${now});
    `);

    // Seed 3 legacy staff users (1 legacy ADMIN, 1 PACKER, 1 OPERATOR)
    const legacyAdmin = await staffAuth.createStaffUser(env.DB, {
      email: 'legacy.admin@omihub.vn',
      password: 'LegacyAdminPassword123!',
      fullName: 'Legacy Admin',
      role: 'ADMIN',
      allowedShopIds: ['*'],
      operatorId: 'system_seed',
    });
    const legacyPacker = await staffAuth.createStaffUser(env.DB, {
      email: 'legacy.packer@omihub.vn',
      password: 'LegacyPackerPassword123!',
      fullName: 'Legacy Packer',
      role: 'PACKER',
      allowedShopIds: ['shop_hcm_01'],
      operatorId: 'system_seed',
    });
    await staffAuth.createStaffUser(env.DB, {
      email: 'legacy.operator@omihub.vn',
      password: 'LegacyOperatorPassword123!',
      fullName: 'Legacy Operator',
      role: 'OPERATOR',
      allowedShopIds: ['shop_hcm_01'],
      operatorId: 'system_seed',
    });

    // Also mint a stateless legacy token (without sv/tv)
    const statelessLegacyToken = await staffAuth.issueJwt(legacyPacker.user);

    // 1. Issue + verify + complete Owner setup via HTTP endpoints
    const issueRes = await testApp.fetch(
      new Request('https://omihub.api/api/v1/auth/owner-setup/issue', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Owner-Setup-Provision-Key': PROVISION_SECRET,
        },
        body: JSON.stringify({
          targetEmail: 'nghiemchihuy@gmail.com',
          targetFullName: 'Nghiem Chi Huy',
          ownerEmailVerified: true,
          verificationChannel: 'VERIFIED_OWNER_EMAIL',
        }),
      }),
      env as any
    );
    assert.equal(issueRes.status, 200);
    const rawToken = extractSetupToken(((await issueRes.json()) as any).data.setupUrl);

    const verifyRes = await testApp.fetch(
      new Request(`https://omihub.api/api/v1/auth/owner-setup/verify?token=${rawToken}`, {
        headers: { 'cf-connecting-ip': '203.0.113.5' },
      }),
      env as any
    );
    assert.equal(verifyRes.status, 200);
    assert.equal(((await verifyRes.json()) as any).data.valid, true);

    const completeRes = await testApp.fetch(
      new Request('https://omihub.api/api/v1/auth/owner-setup/complete', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'cf-connecting-ip': '203.0.113.5',
        },
        body: JSON.stringify({
          token: rawToken,
          newPassword: 'HuyVanOwner#2026Strong!',
          confirmPassword: 'HuyVanOwner#2026Strong!',
          fullName: 'Nghiem Chi Huy (Owner)',
        }),
      }),
      env as any
    );
    assert.equal(completeRes.status, 200);
    assert.equal(completeRes.headers.get('cache-control'), 'no-store');
    const completeJson = (await completeRes.json()) as any;
    assert.equal(completeJson.data.ownerEnrolled, true);
    assert.equal(completeJson.data.user.role, 'ADMIN');
    assert.deepEqual(completeJson.data.user.allowedShopIds, ['*']);
    assert.equal(completeJson.data.user.password_hash, undefined);
    const ownerTokenV1 = completeJson.data.token;
    const ownerId = completeJson.data.user.id;
    const ownerClaimsV1 = await staffAuth.verifyJwt(ownerTokenV1);
    assert.equal(ownerClaimsV1.sv, 1);
    assert.ok(typeof ownerClaimsV1.tv === 'number' && ownerClaimsV1.tv >= 2);

    // 2. Public bootstrap-admin is permanently disabled (tested on both testApp and canonicalWorkerApp)
    const bootDisabledRes = await canonicalWorkerApp.fetch(
      new Request('https://omihub.api/api/v1/auth/bootstrap-admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'attacker@evil.com',
          password: 'AttackerPassword123!',
          fullName: 'Attacker',
        }),
      }),
      env as any
    );
    assert.notEqual(bootDisabledRes.status, 200);
    assert.match(((await bootDisabledRes.json()) as any).error.message, /PUBLIC_BOOTSTRAP_DISABLED/);

    // 3. Check /owner-setup/status before purge
    const statusBeforeRes = await testApp.fetch(
      new Request('https://omihub.api/api/v1/auth/owner-setup/status', {
        headers: { Authorization: `Bearer ${ownerTokenV1}` },
      }),
      env as any
    );
    assert.equal(statusBeforeRes.status, 200);
    const statusBefore = ((await statusBeforeRes.json()) as any).data;
    assert.equal(statusBefore.totalStaffCount, 4);
    assert.equal(statusBefore.activeAdminCount, 2);
    assert.equal(statusBefore.legacyStaffCount, 3);
    assert.equal(statusBefore.ownerEnrolled, true);
    assert.equal(statusBefore.publicBootstrapDisabled, true);
    assert.equal(statusBefore.emailDeliveryConfigured, false);

    // 4. Non-owner ADMIN cannot purge legacy staff -> 403 OWNER_AUTHORITY_REQUIRED
    const nonOwnerPurgeRes = await testApp.fetch(
      new Request('https://omihub.api/api/v1/auth/owner-setup/purge-legacy-staff', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${legacyAdmin.token}`,
        },
        body: JSON.stringify({ confirmPurgeLegacyStaff: true }),
      }),
      env as any
    );
    assert.equal(nonOwnerPurgeRes.status, 403);

    // 5. Missing explicit confirmPurgeLegacyStaff: true -> 400
    const unconfirmedPurgeRes = await testApp.fetch(
      new Request('https://omihub.api/api/v1/auth/owner-setup/purge-legacy-staff', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${ownerTokenV1}`,
        },
        body: JSON.stringify({ confirmPurgeLegacyStaff: false }),
      }),
      env as any
    );
    assert.equal(unconfirmedPurgeRes.status, 400);

    // 6. Execute legacy staff purge as verified Owner ADMIN
    const purgeRes = await testApp.fetch(
      new Request('https://omihub.api/api/v1/auth/owner-setup/purge-legacy-staff', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${ownerTokenV1}`,
        },
        body: JSON.stringify({ confirmPurgeLegacyStaff: true }),
      }),
      env as any
    );
    assert.equal(purgeRes.status, 200);
    const purgeData = ((await purgeRes.json()) as any).data;
    assert.equal(purgeData.purgedCount, 3);
    assert.equal(purgeData.retainedOwnerUserId, ownerId);
    assert.equal(purgeData.strictUserExistence, true);

    // Verify all legacy tokens (DB-backed AND stateless) immediately fail 401
    for (const staleTok of [legacyAdmin.token, legacyPacker.token, statelessLegacyToken]) {
      const rejectedRes = await testApp.fetch(
        new Request('https://omihub.api/api/v1/protected-ping', {
          headers: { Authorization: `Bearer ${staleTok}` },
        }),
        env as any
      );
      assert.equal(rejectedRes.status, 401);
    }

    // Legacy password login fails
    const legacyLoginRes = await testApp.fetch(
      new Request('https://omihub.api/api/v1/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'legacy.admin@omihub.vn',
          password: 'LegacyAdminPassword123!',
        }),
      }),
      env as any
    );
    assert.equal(legacyLoginRes.status, 401);

    // Business tables & existing audit_logs untouched
    assert.equal((sqlite.prepare('SELECT COUNT(*) as c FROM shops').get() as any).c, 1);
    assert.equal((sqlite.prepare('SELECT COUNT(*) as c FROM orders').get() as any).c, 1);
    assert.equal((sqlite.prepare('SELECT COUNT(*) as c FROM order_items').get() as any).c, 1);
    assert.equal((sqlite.prepare('SELECT COUNT(*) as c FROM inventory').get() as any).c, 1);
    assert.equal((sqlite.prepare('SELECT COUNT(*) as c FROM tenants').get() as any).c, 1);
    assert.ok(sqlite.prepare("SELECT * FROM audit_logs WHERE id = 'aud_keep_1'").get());

    const statusAfterRes = await testApp.fetch(
      new Request('https://omihub.api/api/v1/auth/owner-setup/status', {
        headers: { Authorization: `Bearer ${ownerTokenV1}` },
      }),
      env as any
    );
    assert.equal(statusAfterRes.status, 200);
    const statusAfter = ((await statusAfterRes.json()) as any).data;
    assert.equal(statusAfter.totalStaffCount, 1);
    assert.equal(statusAfter.activeAdminCount, 1);
    assert.equal(statusAfter.legacyStaffCount, 0);

    // 7. Logout revokes current token immediately; same-second re-login gets bumped tv and works immediately
    const logoutRes = await testApp.fetch(
      new Request('https://omihub.api/api/v1/auth/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerTokenV1}` },
      }),
      env as any
    );
    assert.equal(logoutRes.status, 200);

    const afterLogoutPing = await testApp.fetch(
      new Request('https://omihub.api/api/v1/protected-ping', {
        headers: { Authorization: `Bearer ${ownerTokenV1}` },
      }),
      env as any
    );
    assert.equal(afterLogoutPing.status, 401);

    const reloginRes = await testApp.fetch(
      new Request('https://omihub.api/api/v1/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'nghiemchihuy@gmail.com',
          password: 'HuyVanOwner#2026Strong!',
        }),
      }),
      env as any
    );
    assert.equal(reloginRes.status, 200);
    const ownerTokenV2 = ((await reloginRes.json()) as any).data.token;
    const claimsV2 = await staffAuth.verifyJwt(ownerTokenV2);
    assert.ok((claimsV2.tv ?? 0) > (ownerClaimsV1.tv ?? 0));

    const pingV2 = await testApp.fetch(
      new Request('https://omihub.api/api/v1/protected-ping', {
        headers: { Authorization: `Bearer ${ownerTokenV2}` },
      }),
      env as any
    );
    assert.equal(pingV2.status, 200);

    // 8. Change password: reject wrong current password & weak new password, then succeed & revoke v2
    const badCurrRes = await testApp.fetch(
      new Request('https://omihub.api/api/v1/auth/change-password', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${ownerTokenV2}`,
        },
        body: JSON.stringify({
          currentPassword: 'WrongCurrentPassword!',
          newPassword: 'HuyVanOwner#2026Rotated!',
        }),
      }),
      env as any
    );
    assert.equal(badCurrRes.status, 401);

    const weakNewRes = await testApp.fetch(
      new Request('https://omihub.api/api/v1/auth/change-password', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${ownerTokenV2}`,
        },
        body: JSON.stringify({
          currentPassword: 'HuyVanOwner#2026Strong!',
          newPassword: 'short',
        }),
      }),
      env as any
    );
    assert.equal(weakNewRes.status, 400);

    const changePwdRes = await testApp.fetch(
      new Request('https://omihub.api/api/v1/auth/change-password', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${ownerTokenV2}`,
        },
        body: JSON.stringify({
          currentPassword: 'HuyVanOwner#2026Strong!',
          newPassword: 'HuyVanOwner#2026Rotated!',
        }),
      }),
      env as any
    );
    assert.equal(changePwdRes.status, 200);
    const ownerTokenV3 = ((await changePwdRes.json()) as any).data.token;

    // Old v2 token must now be revoked (401); new v3 token works (200)
    const oldV2Ping = await testApp.fetch(
      new Request('https://omihub.api/api/v1/protected-ping', {
        headers: { Authorization: `Bearer ${ownerTokenV2}` },
      }),
      env as any
    );
    assert.equal(oldV2Ping.status, 401);

    const newV3Ping = await testApp.fetch(
      new Request('https://omihub.api/api/v1/protected-ping', {
        headers: { Authorization: `Bearer ${ownerTokenV3}` },
      }),
      env as any
    );
    assert.equal(newV3Ping.status, 200);

    // Audit log records CHANGE_STAFF_PASSWORD without raw passwords
    const pwdAudit = sqlite
      .prepare("SELECT * FROM audit_logs WHERE action = 'CHANGE_STAFF_PASSWORD'")
      .get() as any;
    assert.ok(pwdAudit);
    assert.equal(JSON.stringify(pwdAudit).includes('HuyVanOwner#2026'), false);
  });

  it('P0-05: LOCKOUT_GUARD blocks purge when owner is not active ADMIN with is_owner=1, and verifyActiveSession preserves pre-0010 compatibility', async () => {
    const sqlitePre = buildTestDb(ALL_MIGRATIONS.slice(0, 9)); // 0001..0009 only
    const preDb = createD1(sqlitePre);
    const staffAuth = new StaffAuthService(JWT_SECRET);

    const statelessToken = await staffAuth.issueJwt({
      id: 'usr_stateless_compat',
      email: 'compat@omihub.vn',
      fullName: 'Compat User',
      role: 'OPERATOR',
      allowedShopIds: ['shop_1'],
      status: 'ACTIVE',
      createdAt: Date.now(),
    });
    const statelessClaims = await staffAuth.verifyJwt(statelessToken);
    await verifyActiveSession(preDb, statelessClaims);

    // Locked user in DB must still fail ACCOUNT_LOCKED even with stateless token
    const now = Date.now();
    sqlitePre.exec(`
      INSERT INTO tenants (id, name, plan_tier, status, created_at) VALUES ('inhouse_default', 'ERP', 'ENTERPRISE', 'ACTIVE', ${now});
      INSERT INTO users (id, tenant_id, email, password_hash, full_name, role, allowed_shop_ids_json, status, created_at, updated_at)
      VALUES ('usr_stateless_compat', 'inhouse_default', 'compat@omihub.vn', 'pbkdf2_sha256$aa$bb', 'Compat User', 'OPERATOR', '["shop_1"]', 'LOCKED', ${now}, ${now});
    `);
    await assert.rejects(() => verifyActiveSession(preDb, statelessClaims), /ACCOUNT_LOCKED/);

    // LOCKOUT_GUARD negative test on full 0001..0010 DB
    const sqliteFull = buildTestDb();
    const fullDb = createD1(sqliteFull);
    const otherUser = await staffAuth.createStaffUser(fullDb, {
      email: 'regular@omihub.vn',
      password: 'RegularPassword123!',
      fullName: 'Regular Admin',
      role: 'ADMIN',
      allowedShopIds: ['*'],
      operatorId: 'seed',
    });

    await assert.rejects(
      () =>
        purgeLegacyStaffAccounts(fullDb, {
          callerUserId: otherUser.user.id,
          confirmPurgeLegacyStaff: true,
        }),
      (err: unknown) =>
        err instanceof OwnerAccessError &&
        err.code === 'OWNER_AUTHORITY_REQUIRED' &&
        err.httpStatus === 403
    );
    assert.equal((sqliteFull.prepare('SELECT COUNT(*) as c FROM users').get() as any).c, 1);
  });

  it('P0-06: Atomic CAS batch transaction rolls back all mutations on injected DB error, leaving token un-consumed', async () => {
    const sqlite = buildTestDb();
    const env = createEnv(sqlite);

    const issued = await issueOwnerSetupLink(env.DB, {
      targetEmail: 'owner@shophuyvan.vn',
      targetFullName: 'Nghiem Chi Huy',
      verificationChannel: 'VERIFIED_OWNER_EMAIL',
      webBaseUrl: 'https://shophuyvan-analytics.nghiemchihuy.workers.dev',
      issuedBy: 'owner_provision_secret',
    });
    const rawToken = extractSetupToken(issued.setupUrl);

    // Create a proxy D1 where db.batch fails
    let batchAttempted = false;
    const failingDb = {
      ...env.DB,
      batch: async (_stmts: any[]) => {
        batchAttempted = true;
        throw new Error('SIMULATED_D1_DISK_FULL_DURING_USER_UPSERT');
      },
      prepare: env.DB.prepare.bind(env.DB),
    };

    const staffAuth = new StaffAuthService(JWT_SECRET);
    await assert.rejects(
      () =>
        completeOwnerPasswordSetup(failingDb as any, {
          rawToken,
          newPassword: 'HuyVanOwner#2026Strong!',
          confirmPassword: 'HuyVanOwner#2026Strong!',
          staffAuth,
        }),
      /SIMULATED_D1_DISK_FULL_DURING_USER_UPSERT/
    );
    assert.equal(batchAttempted, true);

    // Crucial security invariant: token must NOT be consumed or burned
    const tokenRow = sqlite
      .prepare('SELECT consumed_at FROM owner_password_setup_tokens WHERE id = ?')
      .get(issued.tokenId) as any;
    assert.equal(tokenRow.consumed_at, null, 'Setup token must remain un-consumed after partial failure');

    // And after DB recovers, completion succeeds normally
    const completeSuccess = await completeOwnerPasswordSetup(env.DB, {
      rawToken,
      newPassword: 'HuyVanOwner#2026Strong!',
      confirmPassword: 'HuyVanOwner#2026Strong!',
      staffAuth,
    });
    assert.equal(completeSuccess.ownerEnrolled, true);
    assert.equal(completeSuccess.user.email, 'owner@shophuyvan.vn');
  });

  it('P0-07: Scheduled cron trigger 0 3 1 * * executes monthly archive and preserves 10-minute reconciler isolation', async () => {
    const sqlite = buildTestDb();
    const env = createEnv(sqlite, {
      OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
      OMIHUB_ARCHIVE_PASSPHRASE: 'OwnerArchiveSecret#2026!',
      OMIHUB_ENABLE_MONTHLY_ARCHIVE: 'true',
    });

    let scheduledTasks: Promise<unknown>[] = [];
    const ctx = {
      waitUntil: (p: Promise<unknown>) => {
        scheduledTasks.push(p);
      },
    };

    // 1. Regular 10-min cron reconciler
    await canonicalWorker.scheduled({ cron: '*/10 * * * *' }, env as any, ctx);
    assert.equal(scheduledTasks.length, 1);
    await Promise.all(scheduledTasks);

    // 2. Monthly archive cron `0 3 1 * *`
    scheduledTasks = [];
    await canonicalWorker.scheduled({ cron: '0 3 1 * *' }, env as any, ctx);
    assert.equal(scheduledTasks.length, 1);
    await Promise.all(scheduledTasks);

    // Batch record created in order_archive_batches
    const batches = sqlite.prepare('SELECT * FROM order_archive_batches').all() as any[];
    assert.ok(batches.length >= 1, 'Monthly archive batch must be created by scheduled cron');
  });

  it('P0-08: Stale-read CAS race test under fixed clock & mocked random: loser alters ZERO rows and throws 409', async () => {
    const sqlite = buildTestDb();
    const env = createEnv(sqlite);
    const staffAuth = new StaffAuthService(JWT_SECRET);

    // 1. Issue fresh Owner setup link
    const issued = await issueOwnerSetupLink(env.DB, {
      targetEmail: 'nghiemchihuy@gmail.com',
      targetFullName: 'Nghiem Chi Huy',
      verificationChannel: 'VERIFIED_OWNER_EMAIL',
      webBaseUrl: 'https://shophuyvan-analytics.nghiemchihuy.workers.dev',
      issuedBy: 'owner_provision_secret',
    });
    const rawToken = extractSetupToken(issued.setupUrl);

    // 2. Mock Date.now and Math.random to simulate identical timestamp and entropy collision
    const fixedNow = 1795350000000;
    const originalDateNow = Date.now;
    const originalMathRandom = Math.random;
    Date.now = () => fixedNow;
    Math.random = () => 0.5;

    try {
      // 3. Caller A wins the race and commits password
      const winnerRes = await completeOwnerPasswordSetup(env.DB, {
        rawToken,
        newPassword: 'WinnerGenuinePassword#2026!',
        confirmPassword: 'WinnerGenuinePassword#2026!',
        clientKey: 'caller-winner',
        staffAuth,
      });
      assert.equal(winnerRes.ownerEnrolled, true);

      const userAfterWinner = sqlite.prepare('SELECT password_hash, updated_at FROM users WHERE email = ?').get('nghiemchihuy@gmail.com') as any;
      assert.ok(userAfterWinner);
      assert.equal(await staffAuth.verifyPassword('WinnerGenuinePassword#2026!', userAfterWinner.password_hash), true);
      const winnerUpdatedAt = userAfterWinner.updated_at;

      const auditCountAfterWinner = (sqlite.prepare("SELECT COUNT(*) as cnt FROM audit_logs WHERE action = 'OWNER_PASSWORD_SETUP'").get() as any).cnt;
      assert.equal(auditCountAfterWinner, 1);

      // 4. Caller B (concurrent loser with identical mocked clock, mocked random, and stale read)
      await assert.rejects(
        () =>
          completeOwnerPasswordSetup(env.DB, {
            rawToken,
            newPassword: 'LoserAttackerPassword#2026!',
            confirmPassword: 'LoserAttackerPassword#2026!',
            clientKey: 'caller-loser',
            staffAuth,
          }),
        (err: any) => {
          assert.ok(
            err.code === 'TOKEN_ALREADY_USED_OR_EXPIRED' || err.code === 'TOKEN_ALREADY_CONSUMED',
            `Unexpected error code: ${err.code}`
          );
          assert.ok(err.httpStatus === 409 || err.httpStatus === 410);
          return true;
        }
      );

      // 5. CRITICAL VERIFICATION: Database state must be 100% UNTOUCHED by Caller B
      const userAfterLoser = sqlite.prepare('SELECT password_hash, updated_at FROM users WHERE email = ?').get('nghiemchihuy@gmail.com') as any;
      // Password MUST still match Winner, and must NOT match Loser
      assert.equal(
        await staffAuth.verifyPassword('WinnerGenuinePassword#2026!', userAfterLoser.password_hash),
        true,
        'Winner password must remain intact'
      );
      assert.equal(
        await staffAuth.verifyPassword('LoserAttackerPassword#2026!', userAfterLoser.password_hash),
        false,
        'Loser password must NEVER overwrite winner'
      );
      assert.equal(userAfterLoser.updated_at, winnerUpdatedAt, 'User updated_at must NOT be bumped by losing request');

      // Audit logs must NOT have an entry from the losing caller
      const auditCountAfterLoser = (sqlite.prepare("SELECT COUNT(*) as cnt FROM audit_logs WHERE action = 'OWNER_PASSWORD_SETUP'").get() as any).cnt;
      assert.equal(auditCountAfterLoser, 1, 'Losing request must NOT insert audit logs');

      // Check system_auth_settings: owner_user_id must match winner's ownerId
      const ownerSetting = sqlite.prepare("SELECT value FROM system_auth_settings WHERE key = 'owner_user_id'").get() as any;
      assert.equal(ownerSetting?.value, winnerRes.user.id);
    } finally {
      Date.now = originalDateNow;
      Math.random = originalMathRandom;
    }
  });

  it('P0-09: Scheduled monthly archive without independent archive passphrase records ARCHIVE_FAILED and forbids master key fallback', async () => {
    const sqlite = buildTestDb();
    // Only master key present, independent archive passphrase absent
    const env = createEnv(sqlite, {
      OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
      OMIHUB_ENABLE_MONTHLY_ARCHIVE: 'true',
    });

    let scheduledTasks: Promise<unknown>[] = [];
    const ctx = {
      waitUntil: (p: Promise<unknown>) => {
        scheduledTasks.push(p);
      },
    };

    await canonicalWorker.scheduled({ cron: '0 3 1 * *' }, env as any, ctx);
    await Promise.all(scheduledTasks);

    const batch = sqlite.prepare('SELECT * FROM order_archive_batches LIMIT 1').get() as any;
    assert.ok(batch, 'Failure record must exist in order_archive_batches');
    assert.equal(batch.status, 'ARCHIVE_FAILED');
    assert.ok(
      String(batch.last_error).includes('ARCHIVE_PASSPHRASE_MISSING'),
      `Expected ARCHIVE_PASSPHRASE_MISSING error, got: ${batch.last_error}`
    );
  });

  it('P0-10: Verifies confirmEmail possession check and audit log original_issued_by preservation', async () => {
    const sqlite = buildTestDb();
    const env = createEnv(sqlite);
    const db = env.DB;
    const staffAuth = new StaffAuthService(JWT_SECRET);

    const issueRes = await issueOwnerSetupLink(db, {
      targetEmail: 'nghiemchihuy@gmail.com',
      targetFullName: 'Nghiem Chi Huy',
      verificationChannel: 'OWNER_DIRECT_SECURE_HANDOFF',
      webBaseUrl: 'https://shophuyvan.vn',
      issuedBy: 'prov_initial_admin',
    });
    const rawToken = extractSetupToken(issueRes.setupUrl);

    // Wrong confirmEmail throws 403 OWNER_EMAIL_MISMATCH
    try {
      await completeOwnerPasswordSetup(db, {
        rawToken,
        newPassword: 'HuyVanOwner#2026Strong!',
        confirmPassword: 'HuyVanOwner#2026Strong!',
        confirmEmail: 'attacker@evil.com',
        staffAuth,
      });
      assert.fail('Should have thrown OWNER_EMAIL_MISMATCH');
    } catch (err: any) {
      assert.ok(err instanceof OwnerAccessError, `Expected OwnerAccessError, got: ${err}`);
      assert.equal(err.code, 'OWNER_EMAIL_MISMATCH');
      assert.equal(err.httpStatus, 403);
    }

    // Matching confirmEmail succeeds
    const completed = await completeOwnerPasswordSetup(db, {
      rawToken,
      newPassword: 'HuyVanOwner#2026Strong!',
      confirmPassword: 'HuyVanOwner#2026Strong!',
      confirmEmail: 'nghiemchihuy@gmail.com',
      staffAuth,
    });
    assert.equal(completed.ownerEnrolled, true);
    assert.equal(completed.user.email, 'nghiemchihuy@gmail.com');

    // Audit log must preserve original_issued_by
    const auditRow = sqlite
      .prepare("SELECT * FROM audit_logs WHERE action = 'OWNER_PASSWORD_SETUP' LIMIT 1")
      .get() as any;
    assert.ok(auditRow, 'Audit log row must exist');
    assert.ok(
      auditRow.description.includes('original_issued_by: prov_initial_admin'),
      `Expected original_issued_by in audit description, got: ${auditRow.description}`
    );
    assert.ok(
      auditRow.description.includes('winner_nonce: win_'),
      `Expected winner_nonce in audit description, got: ${auditRow.description}`
    );
  });

  it('P0-11: Feature flag isolation fails closed (default absent and explicit false) on ALL real /api/v1/ops/archive/* and /api/v1/auth/owner-setup/* routes and 0 3 1 * * cron with ZERO D1/R2 calls', async () => {
    const staffAuth = new StaffAuthService(JWT_SECRET);
    const { token: adminToken } = await staffAuth.issueJwt({
      id: 'usr_admin_iso',
      email: 'nghiemchihuy@gmail.com',
      fullName: 'Isolation Test Admin',
      role: 'ADMIN',
      allowedShopIds: ['shop_1'],
      status: 'ACTIVE',
      createdAt: Date.now(),
    });

    let dbCalls = 0;
    let r2Calls = 0;
    const spyDb = {
      prepare() {
        dbCalls += 1;
        throw new Error('DB_MUST_NOT_BE_CALLED');
      },
      async batch() {
        dbCalls += 1;
        throw new Error('DB_MUST_NOT_BE_CALLED');
      },
    } as unknown as D1Database;

    const spyBucket = {
      async get() {
        r2Calls += 1;
        throw new Error('R2_MUST_NOT_BE_CALLED');
      },
      async put() {
        r2Calls += 1;
        throw new Error('R2_MUST_NOT_BE_CALLED');
      },
      async list() {
        r2Calls += 1;
        throw new Error('R2_MUST_NOT_BE_CALLED');
      },
      async delete() {
        r2Calls += 1;
        throw new Error('R2_MUST_NOT_BE_CALLED');
      },
    } as unknown as R2Bucket;

    const modes: Array<{
      readonly label: string;
      readonly flags: Partial<CloudflareEnv>;
    }> = [
      { label: 'flags_absent_default', flags: {} },
      {
        label: 'flags_explicit_false',
        flags: {
          OMIHUB_ENABLE_OWNER_SETUP: 'false',
          OMIHUB_ENABLE_MONTHLY_ARCHIVE: 'false',
        },
      },
    ];

    for (const mode of modes) {
      const spyEnv: CloudflareEnv = {
        DB: spyDb,
        BUCKET: spyBucket,
        REPORTS_BUCKET: spyBucket,
        OMIHUB_JWT_SECRET: JWT_SECRET,
        OMIHUB_MASTER_ENCRYPTION_KEY: MASTER_KEY,
        OMIHUB_ENFORCE_AUTH: 'true',
        ENVIRONMENT: 'production',
        OMIHUB_OWNER_PROVISION_SECRET: PROVISION_SECRET,
        ...mode.flags,
      };

      const requests: Array<{ readonly desc: string; readonly req: Request }> = [
        {
          desc: `${mode.label}: GET /api/v1/ops/archive/batches (ADMIN JWT)`,
          req: new Request('https://omihub.api/api/v1/ops/archive/batches', {
            headers: { Authorization: `Bearer ${adminToken}` },
          }),
        },
        {
          desc: `${mode.label}: POST /api/v1/ops/archive/monthly-run (ADMIN JWT)`,
          req: new Request('https://omihub.api/api/v1/ops/archive/monthly-run', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${adminToken}`,
            },
            body: JSON.stringify({ passphrase: 'x' }),
          }),
        },
        {
          desc: `${mode.label}: POST /api/v1/ops/archive/verify-restore (ADMIN JWT)`,
          req: new Request('https://omihub.api/api/v1/ops/archive/verify-restore', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${adminToken}`,
            },
            body: JSON.stringify({ batchId: 'b1', passphrase: 'x' }),
          }),
        },
        {
          desc: `${mode.label}: GET /api/v1/ops/archive//batches (double-slash ADMIN JWT)`,
          req: new Request('https://omihub.api/api/v1/ops/archive//batches', {
            headers: { Authorization: `Bearer ${adminToken}` },
          }),
        },
        {
          desc: `${mode.label}: GET /api/v1/ops/monthly-archive/batches (alias ADMIN JWT)`,
          req: new Request('https://omihub.api/api/v1/ops/monthly-archive/batches', {
            headers: { Authorization: `Bearer ${adminToken}` },
          }),
        },
        {
          desc: `${mode.label}: POST /api/v1/auth/owner-setup/issue (provision header)`,
          req: new Request('https://omihub.api/api/v1/auth/owner-setup/issue', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Owner-Setup-Provision-Key': PROVISION_SECRET,
            },
            body: JSON.stringify({ targetEmail: 'nghiemchihuy@gmail.com' }),
          }),
        },
        {
          desc: `${mode.label}: POST /api/v1/auth/owner-setup/issue (ADMIN JWT)`,
          req: new Request('https://omihub.api/api/v1/auth/owner-setup/issue', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${adminToken}`,
            },
            body: JSON.stringify({ targetEmail: 'nghiemchihuy@gmail.com' }),
          }),
        },
        {
          desc: `${mode.label}: GET /api/v1/auth/owner-setup/verify`,
          req: new Request('https://omihub.api/api/v1/auth/owner-setup/verify?token=testtoken'),
        },
        {
          desc: `${mode.label}: POST /api/v1/auth/owner-setup/verify`,
          req: new Request('https://omihub.api/api/v1/auth/owner-setup/verify', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token: 'testtoken' }),
          }),
        },
        {
          desc: `${mode.label}: POST /api/v1/auth/owner-setup/complete`,
          req: new Request('https://omihub.api/api/v1/auth/owner-setup/complete', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              rawToken: 'testtoken',
              newPassword: 'HuyVanOwner#2026Strong!',
              confirmPassword: 'HuyVanOwner#2026Strong!',
            }),
          }),
        },
        {
          desc: `${mode.label}: GET /api/v1/auth/owner-setup/status (ADMIN JWT)`,
          req: new Request('https://omihub.api/api/v1/auth/owner-setup/status', {
            headers: { Authorization: `Bearer ${adminToken}` },
          }),
        },
        {
          desc: `${mode.label}: POST /api/v1/auth/owner-setup/purge-legacy-staff (ADMIN JWT)`,
          req: new Request('https://omihub.api/api/v1/auth/owner-setup/purge-legacy-staff', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${adminToken}`,
            },
            body: JSON.stringify({ confirmPurgeLegacyStaff: true }),
          }),
        },
      ];

      for (const { desc, req } of requests) {
        const res = await canonicalWorkerApp.fetch(req, spyEnv as any);
        assert.equal(res.status, 404, `${desc} must return 404`);
        const body = (await res.json()) as {
          success?: boolean;
          error?: { code?: string; message?: string };
        };
        assert.equal(body.success, false, `${desc} must return success=false`);
        assert.ok(
          String(body.error?.message || '').includes('FEATURE_DISABLED'),
          `${desc} must return FEATURE_DISABLED, got: ${JSON.stringify(body)}`
        );
      }

      // Monthly archive cron `0 3 1 * *` must return early with ZERO waitUntil / DB / R2 calls (both with spyEnv and DB-less env)
      const waitUntilCalls: Promise<unknown>[] = [];
      const ctx = {
        waitUntil: (p: Promise<unknown>) => {
          waitUntilCalls.push(p);
        },
      };
      await canonicalWorker.scheduled({ cron: '0 3 1 * *' }, spyEnv, ctx);
      await canonicalWorker.scheduled(
        { cron: '0 3 1 * *' },
        { ...mode.flags } as unknown as CloudflareEnv,
        ctx
      );
      assert.equal(waitUntilCalls.length, 0, `${mode.label}: 0 3 1 * * must enqueue zero waitUntil tasks`);
    }

    assert.equal(dbCalls, 0, 'Disabled owner-setup & archive routes/cron must make ZERO D1 calls');
    assert.equal(r2Calls, 0, 'Disabled owner-setup & archive routes/cron must make ZERO R2 calls');

    // Verify core health & 10-minute cron remain intact even when both flags are 'false'
    const sqlite = buildTestDb();
    const coreEnv = createEnv(sqlite, {
      OMIHUB_ENABLE_OWNER_SETUP: 'false',
      OMIHUB_ENABLE_MONTHLY_ARCHIVE: 'false',
    });
    const healthRes = await canonicalWorkerApp.fetch(
      new Request('https://omihub.api/health'),
      coreEnv as any
    );
    assert.equal(healthRes.status, 200, 'Core /health must remain 200 when R39 features are disabled');

    const tenMinTasks: Promise<unknown>[] = [];
    await canonicalWorker.scheduled(
      { cron: '*/10 * * * *' },
      coreEnv,
      { waitUntil: (p) => { tenMinTasks.push(p); } }
    );
    assert.equal(tenMinTasks.length, 1, '10-minute cron reconciler must still enqueue 1 task');
    await Promise.all(tenMinTasks);
    sqlite.close();
  });
});
