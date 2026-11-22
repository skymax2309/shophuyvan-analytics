/**
 * Owner Initial Password Setup, Legacy Staff Purge, Logout & Password Rotation HTTP Routes (R39 P0)
 *
 * Mounted cleanly by `services/app/src/index.ts` via `registerOwnerAccessRoutes(app, deps)`:
 * - POST /api/v1/auth/owner-setup/issue               (verified ADMIN JWT OR constant-time X-Owner-Setup-Provision-Key)
 * - GET  /api/v1/auth/owner-setup/verify              (public one-time setup link validation)
 * - POST /api/v1/auth/owner-setup/complete            (public one-time setup completion + Cache-Control: no-store)
 * - GET  /api/v1/auth/owner-setup/status              (verified ADMIN JWT required)
 * - POST /api/v1/auth/owner-setup/purge-legacy-staff  (verified Owner ADMIN JWT required)
 * - POST /api/v1/auth/logout                          (authenticated staff -> revokes sessions server-side)
 * - POST /api/v1/auth/change-password                 (authenticated staff -> rotates password + bumps token_version)
 */

import type { Context, Hono } from 'hono';
import {
  resolveWorkerConfig,
  validateCloudflareEnv,
  type CloudflareEnv,
} from '../../config/env.schema.ts';
import {
  createErrorResponse,
  createSuccessResponse,
  StandardErrorCodes,
} from '../../../../../packages/contracts/api-envelope.contract.ts';
import {
  StaffAuthService,
  revokeUserSessions,
  verifyActiveSession,
  type StaffJwtClaims,
  type StaffRole,
} from './staff-auth.service.ts';
import {
  OwnerAccessError,
  completeOwnerPasswordSetup,
  getOwnerAccessStatus,
  issueOwnerSetupLink,
  purgeLegacyStaffAccounts,
  verifyOwnerSetupToken,
} from './owner-access.service.ts';

export type OwnerAccessRouteVariables = { staffClaims?: StaffJwtClaims };
export type OwnerAccessContext = Context<{
  Bindings: CloudflareEnv;
  Variables: OwnerAccessRouteVariables;
}>;

export interface OwnerAccessRouteDeps {
  readonly getStaffAuthService?: (c: OwnerAccessContext) => StaffAuthService;
  readonly enforceRbac?: (
    c: OwnerAccessContext,
    options: { readonly shopId?: string | null; readonly allowedRoles?: ReadonlyArray<StaffRole> }
  ) => void;
  readonly isForbiddenError?: (err: unknown) => boolean;
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function resolveClientKey(c: OwnerAccessContext): string {
  const cfIp = c.req.header('cf-connecting-ip')?.trim();
  if (cfIp) return cfIp;
  const xff = c.req.header('x-forwarded-for')?.split(',')[0]?.trim();
  if (xff) return xff;
  const realIp = c.req.header('x-real-ip')?.trim();
  if (realIp) return realIp;
  return 'unknown';
}

function resolveStaffAuthService(c: OwnerAccessContext, deps: OwnerAccessRouteDeps): StaffAuthService {
  if (deps.getStaffAuthService) {
    return deps.getStaffAuthService(c);
  }
  const secret = c.env?.OMIHUB_JWT_SECRET || c.env?.OMIHUB_MASTER_ENCRYPTION_KEY;
  if (!secret || secret.length < 16) {
    throw new OwnerAccessError(
      'AUTH_SERVICE_UNAVAILABLE',
      'JWT_OR_MASTER_SECRET_REQUIRED',
      503
    );
  }
  return new StaffAuthService(secret);
}

function defaultEnforceRbac(
  c: OwnerAccessContext,
  deps: OwnerAccessRouteDeps,
  options: { readonly shopId?: string | null; readonly allowedRoles?: ReadonlyArray<StaffRole> }
): void {
  if (deps.enforceRbac) {
    deps.enforceRbac(c, options);
    return;
  }
  const claims = c.get('staffClaims');
  if (!claims) return;
  const auth = resolveStaffAuthService(c, deps);
  if (options.allowedRoles && options.allowedRoles.length > 0) {
    auth.assertRoleAccess(claims, options.allowedRoles);
  }
  if (options.shopId) {
    auth.assertShopAccess(claims, options.shopId);
  }
}

function defaultIsForbidden(deps: OwnerAccessRouteDeps, err: unknown): boolean {
  if (deps.isForbiddenError) {
    return deps.isForbiddenError(err);
  }
  const msg = err instanceof Error ? err.message : '';
  return msg.startsWith('SHOP_ACCESS_DENIED') || msg.startsWith('ROLE_ACCESS_DENIED');
}

function unauthorized(c: OwnerAccessContext, message: string): Response {
  c.header('Cache-Control', 'no-store');
  return c.json(createErrorResponse(StandardErrorCodes.UNAUTHORIZED, message), 401);
}

async function parseJsonBody(c: OwnerAccessContext): Promise<Record<string, unknown>> {
  try {
    const parsed = await c.req.json();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new OwnerAccessError('INVALID_JSON_BODY', 'Request JSON body must be an object.', 400);
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    if (err instanceof OwnerAccessError) throw err;
    throw new OwnerAccessError('INVALID_JSON_BODY', 'Request body must be valid JSON.', 400);
  }
}

function fail(c: OwnerAccessContext, deps: OwnerAccessRouteDeps, err: unknown): Response {
  c.header('Cache-Control', 'no-store');
  if (err instanceof OwnerAccessError) {
    const code =
      err.httpStatus === 401
        ? StandardErrorCodes.UNAUTHORIZED
        : err.httpStatus === 403
          ? StandardErrorCodes.FORBIDDEN
          : err.httpStatus === 404
            ? StandardErrorCodes.NOT_FOUND
            : err.httpStatus === 409
              ? StandardErrorCodes.CONFLICT
              : err.httpStatus === 429
                ? StandardErrorCodes.RATE_LIMITED
                : err.httpStatus === 500
                  ? StandardErrorCodes.INTERNAL_ERROR
                  : err.code;
    return c.json(
      createErrorResponse(code, err.message, { ownerAccessCode: err.code }),
      err.httpStatus
    );
  }
  if (defaultIsForbidden(deps, err)) {
    return c.json(
      createErrorResponse(StandardErrorCodes.FORBIDDEN, (err as Error).message),
      403
    );
  }
  const msg = err instanceof Error ? err.message : 'Owner access operation failed.';
  if (
    msg.startsWith('SESSION_REVOKED') ||
    msg.startsWith('SESSION_USER_REVOKED') ||
    msg.startsWith('ACCOUNT_LOCKED') ||
    msg.startsWith('INVALID_CREDENTIALS')
  ) {
    return c.json(createErrorResponse(StandardErrorCodes.UNAUTHORIZED, msg), 401);
  }
  if (msg.startsWith('WEAK_PASSWORD')) {
    return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, msg), 400);
  }
  if (msg.startsWith('USER_NOT_FOUND')) {
    return c.json(createErrorResponse(StandardErrorCodes.NOT_FOUND, msg), 404);
  }
  return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, msg), 500);
}

/**
 * Registers R39 P0 owner-setup, legacy-purge, logout, and password-rotation routes onto a Hono app.
 */
export function registerOwnerAccessRoutes<
  TEnv extends { Bindings: CloudflareEnv; Variables: OwnerAccessRouteVariables },
>(app: Hono<TEnv>, deps: OwnerAccessRouteDeps = {}): void {
  // 1. Issue a one-time owner password setup link (verified Owner ADMIN session OR constant-time provision secret)
  app.post('/api/v1/auth/owner-setup/issue', async (c) => {
    const ctx = c as unknown as OwnerAccessContext;
    try {
      const env = validateCloudflareEnv(ctx.env);
      const configuredOwnerEmail = (env.OMIHUB_OWNER_EMAIL || '').trim().toLowerCase();
      // When OMIHUB_OWNER_EMAIL is configured (e.g. in production wrangler.toml), strictly pin to that single email.
      // In unconfigured/test environments, admit canonical owner addresses.
      const allowedOwnerEmails = new Set<string>(
        configuredOwnerEmail
          ? [configuredOwnerEmail]
          : ['nghiemchihuy@gmail.com', 'owner@shophuyvan.vn']
      );
      const claims = ctx.get('staffClaims');
      let issuedBy = '';
      let verificationChannel = 'VERIFIED_OWNER_EMAIL';

      if (claims) {
        await verifyActiveSession(env.DB, claims);
        defaultEnforceRbac(ctx, deps, { allowedRoles: ['ADMIN'] });

        // Anti-takeover check: legacy or untrusted staff cannot issue or claim Owner credentials
        const claimEmail = String(claims.email || '').trim().toLowerCase();
        if (!allowedOwnerEmails.has(claimEmail)) {
          throw new OwnerAccessError(
            'LEGACY_ADMIN_CANNOT_ISSUE_OWNER_SETUP',
            'Legacy or non-owner staff sessions cannot issue Owner setup credentials.',
            403
          );
        }

        // Verify that the active session is already a certified enrolled Owner in staff_session_controls
        const sessionControl = await env.DB
          .prepare('SELECT is_owner FROM staff_session_controls WHERE user_id = ? LIMIT 1;')
          .bind(claims.sub)
          .first<{ is_owner: number }>();
        if (!sessionControl || sessionControl.is_owner !== 1) {
          throw new OwnerAccessError(
            'LEGACY_ADMIN_CANNOT_ISSUE_OWNER_SETUP',
            'Unenrolled legacy staff accounts cannot issue Owner setup credentials.',
            403
          );
        }

        issuedBy = claims.sub;
        verificationChannel = 'VERIFIED_OWNER_LOCAL_SESSION';
      } else {
        const provisionKey = (
          ctx.req.header('X-Owner-Setup-Provision-Key') ||
          ctx.req.header('x-owner-setup-provision-key') ||
          ''
        ).trim();
        const configuredSecret = (env.OMIHUB_OWNER_PROVISION_SECRET || '').trim();

        if (!configuredSecret) {
          throw new OwnerAccessError(
            'PROVISION_SECRET_NOT_CONFIGURED',
            'Neither an authenticated ADMIN session nor OMIHUB_OWNER_PROVISION_SECRET is configured.',
            503
          );
        }
        if (!provisionKey) {
          return unauthorized(
            ctx,
            'Owner setup link issuance requires an authenticated Owner session or X-Owner-Setup-Provision-Key.'
          );
        }
        if (!constantTimeEqual(provisionKey, configuredSecret)) {
          throw new OwnerAccessError(
            'INVALID_PROVISION_KEY',
            'X-Owner-Setup-Provision-Key is invalid.',
            403
          );
        }
        issuedBy = 'owner_provision_secret';
        verificationChannel = 'OWNER_DIRECT_SECURE_HANDOFF';
      }

      const body = await parseJsonBody(ctx);
      const defaultOwnerEmail = configuredOwnerEmail || 'nghiemchihuy@gmail.com';
      const requestedEmail = String(body.targetEmail ?? body.email ?? defaultOwnerEmail).trim().toLowerCase();
      if (!allowedOwnerEmails.has(requestedEmail)) {
        throw new OwnerAccessError(
          'OWNER_EMAIL_MISMATCH',
          `Only authorized owner emails (${Array.from(allowedOwnerEmails).join(', ')}) can be enrolled.`,
          403
        );
      }

      const defaultWebBaseUrl = resolveWorkerConfig(env).webBaseUrl;
      const requestedUrl =
        typeof body.webBaseUrl === 'string' && body.webBaseUrl.trim()
          ? body.webBaseUrl.trim()
          : defaultWebBaseUrl;

      const result = await issueOwnerSetupLink(env.DB, {
        targetEmail: requestedEmail,
        targetFullName: String(body.targetFullName ?? body.fullName ?? body.full_name ?? 'ShopHuyVan Owner'),
        verificationChannel,
        webBaseUrl: requestedUrl,
        issuedBy,
        ttlMinutes: body.ttlMinutes !== undefined ? Number(body.ttlMinutes) : undefined,
        isProduction: env.ENVIRONMENT === 'production',
      });

      ctx.header('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      ctx.header('Referrer-Policy', 'no-referrer');
      return ctx.json(createSuccessResponse(result));
    } catch (err) {
      return fail(ctx, deps, err);
    }
  });

  // 2. Public verification of one-time owner setup link (GET ?token=... OR POST body { token })
  app.get('/api/v1/auth/owner-setup/verify', async (c) => {
    const ctx = c as unknown as OwnerAccessContext;
    try {
      const env = validateCloudflareEnv(ctx.env);
      const rawToken = ctx.req.query('token') ?? '';
      const result = await verifyOwnerSetupToken(env.DB, rawToken, resolveClientKey(ctx));
      ctx.header('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      ctx.header('Referrer-Policy', 'no-referrer');
      return ctx.json(createSuccessResponse(result));
    } catch (err) {
      return fail(ctx, deps, err);
    }
  });

  app.post('/api/v1/auth/owner-setup/verify', async (c) => {
    const ctx = c as unknown as OwnerAccessContext;
    try {
      const env = validateCloudflareEnv(ctx.env);
      const body = await parseJsonBody(ctx);
      const rawToken = String(body.token ?? '').trim();
      const result = await verifyOwnerSetupToken(env.DB, rawToken, resolveClientKey(ctx));
      ctx.header('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      ctx.header('Referrer-Policy', 'no-referrer');
      return ctx.json(createSuccessResponse(result));
    } catch (err) {
      return fail(ctx, deps, err);
    }
  });

  // 3. Public completion of one-time owner password enrollment
  app.post('/api/v1/auth/owner-setup/complete', async (c) => {
    const ctx = c as unknown as OwnerAccessContext;
    try {
      const env = validateCloudflareEnv(ctx.env);
      const body = await parseJsonBody(ctx);
      const staffAuth = resolveStaffAuthService(ctx, deps);
      const result = await completeOwnerPasswordSetup(env.DB, {
        rawToken: String(body.token ?? body.rawToken ?? ''),
        newPassword: String(body.newPassword ?? ''),
        confirmPassword: String(body.confirmPassword ?? ''),
        confirmEmail:
          typeof body.confirmEmail === 'string'
            ? body.confirmEmail
            : typeof body.confirm_email === 'string'
              ? body.confirm_email
              : undefined,
        fullName:
          typeof body.fullName === 'string'
            ? body.fullName
            : typeof body.full_name === 'string'
              ? body.full_name
              : undefined,
        clientKey: resolveClientKey(ctx),
        staffAuth,
      });

      ctx.header('Cache-Control', 'no-store');
      return ctx.json(createSuccessResponse(result));
    } catch (err) {
      return fail(ctx, deps, err);
    }
  });

  // 4. Masked non-secret Owner enrollment & legacy account status (ADMIN only)
  app.get('/api/v1/auth/owner-setup/status', async (c) => {
    const ctx = c as unknown as OwnerAccessContext;
    try {
      const env = validateCloudflareEnv(ctx.env);
      const claims = ctx.get('staffClaims');
      if (!claims) {
        return unauthorized(ctx, 'Owner access status requires an authenticated ADMIN session.');
      }
      await verifyActiveSession(env.DB, claims);
      defaultEnforceRbac(ctx, deps, { allowedRoles: ['ADMIN'] });
      const status = await getOwnerAccessStatus(env.DB);
      ctx.header('Cache-Control', 'no-store');
      return ctx.json(createSuccessResponse(status));
    } catch (err) {
      return fail(ctx, deps, err);
    }
  });

  // 5. Purge legacy staff accounts while retaining verified Owner ADMIN (Owner ADMIN only)
  app.post('/api/v1/auth/owner-setup/purge-legacy-staff', async (c) => {
    const ctx = c as unknown as OwnerAccessContext;
    try {
      const env = validateCloudflareEnv(ctx.env);
      const claims = ctx.get('staffClaims');
      if (!claims) {
        return unauthorized(ctx, 'Legacy staff purge requires an authenticated Owner ADMIN session.');
      }
      await verifyActiveSession(env.DB, claims);
      defaultEnforceRbac(ctx, deps, { allowedRoles: ['ADMIN'] });
      const body = await parseJsonBody(ctx);
      const result = await purgeLegacyStaffAccounts(env.DB, {
        callerUserId: claims.sub,
        confirmPurgeLegacyStaff: body.confirmPurgeLegacyStaff === true,
      });

      ctx.header('Cache-Control', 'no-store');
      return ctx.json(createSuccessResponse(result));
    } catch (err) {
      return fail(ctx, deps, err);
    }
  });

  // 6. Server-side logout (bumps token_version + min_iat_sec)
  app.post('/api/v1/auth/logout', async (c) => {
    const ctx = c as unknown as OwnerAccessContext;
    try {
      const env = validateCloudflareEnv(ctx.env);
      const claims = ctx.get('staffClaims');
      if (!claims) {
        return unauthorized(ctx, 'Logout requires an authenticated staff session.');
      }
      await verifyActiveSession(env.DB, claims);
      const revoked = await revokeUserSessions(env.DB, claims.sub);
      ctx.header('Cache-Control', 'no-store');
      return ctx.json(
        createSuccessResponse({
          loggedOut: true,
          userId: claims.sub,
          tokenVersion: revoked.tokenVersion,
        })
      );
    } catch (err) {
      return fail(ctx, deps, err);
    }
  });

  // 7. Authenticated password rotation (verifies currentPassword, bumps token_version, returns fresh JWT)
  app.post('/api/v1/auth/change-password', async (c) => {
    const ctx = c as unknown as OwnerAccessContext;
    try {
      const env = validateCloudflareEnv(ctx.env);
      const claims = ctx.get('staffClaims');
      if (!claims) {
        return unauthorized(ctx, 'Changing password requires an authenticated staff session.');
      }
      await verifyActiveSession(env.DB, claims);
      const body = await parseJsonBody(ctx);
      const staffAuth = resolveStaffAuthService(ctx, deps);
      const result = await staffAuth.changePassword(env.DB, {
        userId: claims.sub,
        currentPassword: String(body.currentPassword ?? ''),
        newPassword: String(body.newPassword ?? ''),
      });
      ctx.header('Cache-Control', 'no-store');
      return ctx.json(createSuccessResponse(result));
    } catch (err) {
      return fail(ctx, deps, err);
    }
  });
}
