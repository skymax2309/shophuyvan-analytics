/**
 * Monthly Closed-Order Archive HTTP Routes (ADMIN only).
 * Registers:
 * - POST /api/v1/ops/archive/monthly-run
 * - GET  /api/v1/ops/archive/batches
 * - POST /api/v1/ops/archive/verify-restore
 */

import type { Context, Hono } from 'hono';
import type { CloudflareEnv } from '../../config/env.schema.ts';
import type { StaffJwtClaims, StaffRole } from '../auth/staff-auth.service.ts';
import {
  createErrorResponse,
  createSuccessResponse,
  StandardErrorCodes,
} from '../../../../../packages/contracts/api-envelope.contract.ts';
import {
  resolveGoogleDriveArchiveConfig,
  type FetchLike,
} from './google-drive-archive.adapter.ts';
import {
  listArchiveBatches,
  runMonthlyClosedOrderArchive,
  verifyArchiveBatchRestore,
} from './monthly-archive.service.ts';

type ArchiveContext = Context<{
  Bindings: CloudflareEnv;
  Variables: { staffClaims?: StaffJwtClaims };
}>;

export interface MonthlyArchiveRouteDeps {
  readonly enforceRbac?: (
    c: ArchiveContext,
    options: { readonly shopId?: string | null; readonly allowedRoles?: ReadonlyArray<StaffRole> }
  ) => void;
  readonly isForbiddenError?: (err: unknown) => boolean;
  readonly fetchImpl?: FetchLike;
}

const ADMIN_ONLY_ROLES: ReadonlyArray<StaffRole> = ['ADMIN'];

function defaultIsForbiddenError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : '';
  return msg.startsWith('SHOP_ACCESS_DENIED') || msg.startsWith('ROLE_ACCESS_DENIED');
}

function assertAdminSession(
  c: ArchiveContext,
  deps?: MonthlyArchiveRouteDeps
): Response | null {
  const claims = c.get('staffClaims');
  if (!claims) {
    return c.json(
      createErrorResponse(
        StandardErrorCodes.UNAUTHORIZED,
        'UNAUTHORIZED: Authenticated ADMIN staff session is required.'
      ),
      401
    );
  }
  if (deps?.enforceRbac) {
    deps.enforceRbac(c, { allowedRoles: ADMIN_ONLY_ROLES });
  }
  if (claims.role !== 'ADMIN') {
    return c.json(
      createErrorResponse(
        StandardErrorCodes.FORBIDDEN,
        `ROLE_ACCESS_DENIED: Role "${claims.role}" is not permitted for monthly archive operations.`
      ),
      403
    );
  }
  return null;
}

function resolveReportsBucket(env: CloudflareEnv): R2Bucket {
  const bucket = env?.REPORTS_BUCKET ?? env?.BUCKET;
  if (!bucket || typeof bucket.get !== 'function' || typeof bucket.put !== 'function') {
    throw new Error('MISSING_REPORTS_R2_BINDING: REPORTS_BUCKET or BUCKET binding is required.');
  }
  return bucket;
}

function mapArchiveError(
  c: ArchiveContext,
  err: unknown,
  deps?: MonthlyArchiveRouteDeps
): Response {
  const checkForbidden = deps?.isForbiddenError ?? defaultIsForbiddenError;
  if (checkForbidden(err)) {
    const msg = err instanceof Error ? err.message : 'Forbidden';
    return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, msg), 403);
  }

  const msg = err instanceof Error ? err.message : String(err ?? 'Archive operation failed');
  if (msg.startsWith('ARCHIVE_BATCH_NOT_FOUND')) {
    return c.json(createErrorResponse(StandardErrorCodes.NOT_FOUND, msg), 404);
  }
  if (
    msg.startsWith('INVALID_') ||
    msg.startsWith('ARCHIVE_DECRYPT_') ||
    msg.startsWith('ARCHIVE_CIPHERTEXT_') ||
    msg.startsWith('ARCHIVE_PLAINTEXT_') ||
    msg.startsWith('ARCHIVE_MANIFEST_') ||
    msg.startsWith('ARCHIVE_RESTORE_') ||
    msg.startsWith('ARCHIVE_LEDGER_')
  ) {
    return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, msg), 400);
  }
  return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, msg), 500);
}

/**
 * Registers ADMIN-only monthly archive operational endpoints on the provided Hono app.
 */
export function registerMonthlyArchiveRoutes(
  app: Hono<any>,
  deps?: MonthlyArchiveRouteDeps
): void {
  app.post('/api/v1/ops/archive/monthly-run', async (c: ArchiveContext) => {
    try {
      const authError = assertAdminSession(c, deps);
      if (authError) return authError;

      const body = await c.req.json().catch(() => null);
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return c.json(
          createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'INVALID_BODY: JSON object body is required.'),
          400
        );
      }

      const payload = body as Record<string, unknown>;
      const passphrase = typeof payload.passphrase === 'string' ? payload.passphrase : '';
      const periodKey = typeof payload.periodKey === 'string' ? payload.periodKey : undefined;
      const referenceNowMs =
        typeof payload.referenceNowMs === 'number' ? payload.referenceNowMs : undefined;

      const db = c.env?.DB;
      if (!db || typeof db.prepare !== 'function') {
        throw new Error('MISSING_D1_BINDING: DB binding is required.');
      }
      const reportsBucket = resolveReportsBucket(c.env);
      const driveConfig = resolveGoogleDriveArchiveConfig(c.env as unknown as Record<string, unknown>);

      const result = await runMonthlyClosedOrderArchive(db, reportsBucket, {
        passphrase,
        periodKey,
        referenceNowMs,
        driveConfig,
        fetchImpl: deps?.fetchImpl,
      });

      c.header('Cache-Control', 'no-store');
      return c.json(createSuccessResponse(result));
    } catch (err: unknown) {
      return mapArchiveError(c, err, deps);
    }
  });

  app.get('/api/v1/ops/archive/batches', async (c: ArchiveContext) => {
    try {
      const authError = assertAdminSession(c, deps);
      if (authError) return authError;

      const db = c.env?.DB;
      if (!db || typeof db.prepare !== 'function') {
        throw new Error('MISSING_D1_BINDING: DB binding is required.');
      }
      const rawLimit = c.req.query('limit');
      const limit = rawLimit ? Number.parseInt(rawLimit, 10) : 24;
      const batches = await listArchiveBatches(db, limit);

      c.header('Cache-Control', 'no-store');
      return c.json(createSuccessResponse(batches));
    } catch (err: unknown) {
      return mapArchiveError(c, err, deps);
    }
  });

  app.post('/api/v1/ops/archive/verify-restore', async (c: ArchiveContext) => {
    try {
      const authError = assertAdminSession(c, deps);
      if (authError) return authError;

      const body = await c.req.json().catch(() => null);
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return c.json(
          createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'INVALID_BODY: JSON object body is required.'),
          400
        );
      }

      const payload = body as Record<string, unknown>;
      const batchId = typeof payload.batchId === 'string' ? payload.batchId : '';
      const passphrase = typeof payload.passphrase === 'string' ? payload.passphrase : '';

      const db = c.env?.DB;
      if (!db || typeof db.prepare !== 'function') {
        throw new Error('MISSING_D1_BINDING: DB binding is required.');
      }
      const reportsBucket = resolveReportsBucket(c.env);

      const result = await verifyArchiveBatchRestore(db, reportsBucket, {
        batchId,
        passphrase,
      });

      c.header('Cache-Control', 'no-store');
      return c.json(createSuccessResponse(result));
    } catch (err: unknown) {
      return mapArchiveError(c, err, deps);
    }
  });
}
