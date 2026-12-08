/**
 * TikTok Chrome Bridge HTTP Routes (R35 Phase C)
 *
 * UI routes: export createTikTokBridgeRoutes(deps)
 *   Mounted at /api/v1/channels/tiktok/bridge by index.ts
 *   Requires staff JWT authentication matching packing-recorder.routes.ts pattern.
 *   Routes:
 *     GET  /status
 *     POST /connect
 *     POST /verify-session
 *     POST /reauth
 *     POST /sync-readonly
 *     POST /disconnect
 *     POST /heartbeat
 *     POST /ingest-snapshot
 *     POST /attest-seller-center
 *     POST /sync-seller-center-orders
 *     POST /report-session-blocked
 *     POST /record-sync-error
 *
 * Internal collector routes: export createTikTokInternalBridgeRoutes(deps)
 *   Mounted at /api/internal/tiktok-bridge
 *   HMAC+timestamp+nonce verified, replay-protected via audit_logs, no Staff JWT.
 *   Routes:
 *     POST /heartbeat
 *     POST /snapshot
 *
 * Security:
 * - Reject any payload containing secret/credential field names (cookies, tokens, passwords).
 * - Enforce tenant shop isolation and channel='tiktok' verification.
 */

import { Hono } from 'hono';
import type { Context } from 'hono';
import { createHash } from 'node:crypto';
import type { CloudflareEnv } from '../../../config/env.schema.ts';
import type { StaffJwtClaims, StaffRole } from '../../auth/staff-auth.service.ts';
import {
  createErrorResponse,
  createSuccessResponse,
  StandardErrorCodes,
} from '../../../../../../packages/contracts/api-envelope.contract.ts';
import {
  TikTokBridgeService,
  OFFICIAL_SELLER_CENTER_ORIGINS,
  containsForbiddenField,
  containsForbiddenProfileOverride,
  validateAndNormalizeShopId,
  verifyBridgeSignature,
  type SellerIdentityProof,
} from './tiktok-bridge.service.ts';
import {
  TIKTOK_SELLER_CENTER_PROVIDER_LABEL,
  TIKTOK_SELLER_CATALOG_LIST,
  TIKTOK_SELLER_STOCK_SKU_LIST,
  parseSellerCenterCatalogPage,
  parseSellerCenterStockSkuListPage,
  SELLER_CENTER_SYNC_BATCH_CAP,
  mapSellerCenterPageToVerifiedCoreOrders,
  resolveVerifiedSellerCenterOmsStatus,
  verifySellerCenterEndpointAttestation,
  type SellerCenterOrderPage,
} from './tiktok-seller-private-readmodel.ts';
import type { WebhookIngestionService } from '../webhook-ingestion.service.ts';
import { SkuMappingService, RecipeValidationError } from '../../inventory/sku-mapping.service.ts';
import { AnalyticsService, AnalyticsError } from '../../analytics/analytics.service.ts';
import {
  OrderLogisticsTimelineError,
  OrderLogisticsTimelineService,
} from '../../orders/order-logistics-timeline.service.ts';
import { invalidateOrderReadCache } from '../../orders/order-read-cache.util.ts';
import {
  TIKTOK_REVERSE_BATCH_CAP,
  parseSellerCenterReturnsPage,
  sanitizeHttpsImageUrl,
  type NormalizedTikTokReturnRecord,
} from './tiktok-seller-returns-readmodel.ts';
import { hydrateReturnOrderIntoOrderCore } from '../../orders/order-returns-core-enricher.ts';
import { OrderReturnsService, classifyReturnType } from '../../orders/order-returns.service.ts';
import { TikTokRemoteQueueService } from './tiktok-remote-queue.service.ts';
import {
  getTikTokReconciliationSummary,
  loadTikTokOrderSyncState,
  recordTikTokFinanceReconcileOutcome,
  recordTikTokOrderBatchProgress,
  selectMissingTikTokFinanceOrderSns,
} from './tiktok-reconciliation.service.ts';
import {
  resolveQuotaStatus,
  canExecuteWriteClass,
  D1_WRITE_BUDGET_POLICY,
  type D1QuotaStatus,
} from '../../../core/d1-quota-guard.ts';
import { ShippingLabelService, isValidPdfBytes } from '../../orders/shipping-label.service.ts';

function isD1QuotaSafeForBackgroundSync(quotaStatus: D1QuotaStatus): boolean {
  return canExecuteWriteClass(quotaStatus, 'P2_BACKGROUND_ENRICHMENT');
}

// ---------------------------------------------------------------------------
// Types & Context
// ---------------------------------------------------------------------------

export type BridgeRouteVariables = { staffClaims?: StaffJwtClaims };
type BridgeContext = Context<{ Bindings: CloudflareEnv; Variables: BridgeRouteVariables }>;

export interface TikTokBridgeRouteDeps {
  readonly service?: TikTokBridgeService;
  readonly bridgeService?: TikTokBridgeService;
  readonly webhookService?: WebhookIngestionService;
  readonly ingestionService?: WebhookIngestionService;
  readonly analyticsService?: AnalyticsService;
  readonly enforceRbac: (
    c: BridgeContext,
    options: { readonly shopId?: string | null; readonly allowedRoles?: ReadonlyArray<StaffRole> }
  ) => void;
  readonly isForbiddenError: (err: unknown) => boolean;
}

export interface TikTokInternalBridgeRouteDeps {
  readonly service?: TikTokBridgeService;
  readonly bridgeService?: TikTokBridgeService;
  readonly webhookService?: WebhookIngestionService;
  readonly ingestionService?: WebhookIngestionService;
  readonly analyticsService?: AnalyticsService;
  readonly orderLogisticsTimelineService?: OrderLogisticsTimelineService;
  readonly bridgeSecret?: string;
}

// ---------------------------------------------------------------------------
// Role constants
// ---------------------------------------------------------------------------

const MUTATION_ROLES: ReadonlyArray<StaffRole> = ['ADMIN', 'WAREHOUSE_LEAD', 'OPERATOR'];
const VIEW_ROLES: ReadonlyArray<StaffRole> = ['ADMIN', 'WAREHOUSE_LEAD', 'OPERATOR', 'CSKH', 'PACKER'];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function resolveService(deps: TikTokBridgeRouteDeps | TikTokInternalBridgeRouteDeps): TikTokBridgeService {
  const s = deps.service ?? deps.bridgeService;
  if (!s) throw new Error('TikTokBridgeService dependency is required');
  return s;
}

function resolveWebhookService(deps: TikTokBridgeRouteDeps | TikTokInternalBridgeRouteDeps): WebhookIngestionService {
  const w = deps.webhookService ?? deps.ingestionService;
  if (!w) throw new Error('WebhookIngestionService dependency is required');
  return w;
}

function requireClaims(c: BridgeContext): StaffJwtClaims | null {
  return c.get('staffClaims') ?? null;
}

function unauthorized(c: BridgeContext): Response {
  return c.json(
    createErrorResponse(StandardErrorCodes.UNAUTHORIZED, 'TikTok bridge requires an authenticated staff session.'),
    401
  ) as unknown as Response;
}

function shopScope(claims: StaffJwtClaims): ReadonlyArray<string> | null {
  if (claims.role === 'ADMIN' || claims.allowedShopIds.includes('*')) return null;
  return claims.allowedShopIds;
}

function fail(c: BridgeContext, deps: TikTokBridgeRouteDeps, err: unknown): Response {
  if (deps.isForbiddenError(err)) {
    return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, (err as Error).message), 403) as unknown as Response;
  }
  const e = err as any;
  if (
    e?.httpStatus === 400 ||
    e?.code === 'INVALID_SHOP_ID' ||
    e?.code === 'INVALID_SELLER_VERIFICATION_PROOF' ||
    e?.message?.startsWith('DISCONNECT_NOT_CONFIRMED') ||
    e?.message?.startsWith('UNMASKED_IDENTITY')
  ) {
    return c.json(createErrorResponse(e?.code || StandardErrorCodes.BAD_REQUEST, e.message), 400) as unknown as Response;
  }
  if (e?.httpStatus === 409 || e?.code === 'SESSION_REAUTH_REQUIRED' || e?.message?.startsWith('SESSION_REAUTH_REQUIRED')) {
    return c.json(createErrorResponse(e?.code || 'SESSION_REAUTH_REQUIRED', e.message), 409) as unknown as Response;
  }
  if (e?.httpStatus === 404 || e?.message?.startsWith('SHOP_NOT_FOUND') || e?.message?.startsWith('SESSION_NOT_FOUND')) {
    return c.json(createErrorResponse(e?.code || StandardErrorCodes.NOT_FOUND, e.message), 404) as unknown as Response;
  }
  if (e?.httpStatus === 503) {
    return c.json(createErrorResponse(e?.code || 'SERVICE_UNAVAILABLE', e.message), 503) as unknown as Response;
  }
  if (e?.httpStatus === 403 || e?.message?.startsWith('WRONG_CHANNEL_SHOP')) {
    return c.json(createErrorResponse(e?.code || StandardErrorCodes.FORBIDDEN, e.message), 403) as unknown as Response;
  }
  return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, e?.message ?? 'Internal bridge error'), 500) as unknown as Response;
}

async function ingestTikTokFinanceBatch(
  db: any,
  analyticsSvc: AnalyticsService,
  shopId: string,
  parsedTransactions: ReadonlyArray<any>,
  buyerObservations: ReadonlyArray<any>,
  pendingEstimates: ReadonlyArray<any> = []
): Promise<{
  shopId: string;
  syncedCount: number;
  replayedCount: number;
  estimatedSyncedCount: number;
  observationCount: number;
  skippedUnsettledCount: number;
  skippedMissingOrderCount: number;
  blockers: Array<{ code: string; message: string; orderSn?: string }>;
}> {
  const shopRow = await db.prepare(
    "SELECT id, channel FROM shops WHERE shop_id = ? AND channel = 'tiktok' LIMIT 1"
  ).bind(shopId).first<{ id: string; channel: string }>();
  if (!shopRow) {
    throw new AnalyticsError('SHOP_NOT_FOUND', 404, `TikTok shop '${shopId}' not found.`);
  }

  try {
    await db.prepare('SELECT 1 FROM finance_source_events LIMIT 1').first();
  } catch (err: any) {
    if (/no such table/i.test(err?.message || String(err))) {
      throw new AnalyticsError('MIGRATION_0017_REQUIRED', 503, 'Finance ingest requires migration 0017.');
    }
    throw err;
  }

  let syncedCount = 0;
  let replayedCount = 0;
  let observationCount = 0;
  let skippedUnsettledCount = 0;
  let skippedMissingOrderCount = 0;
  const blockers: Array<{ code: string; message: string; orderSn?: string }> = [];

  for (const tx of parsedTransactions.slice(0, 50)) {
    try {
      const orderSn = String(tx?.orderSn ?? '').trim();
      if (!orderSn) continue;

      if (
        tx?.settlementStatus !== 2 ||
        tx.settlementAmountVnd === null ||
        tx.settlementAmountVnd === undefined ||
        !Number.isSafeInteger(Number(tx.settlementAmountVnd))
      ) {
        skippedUnsettledCount++;
        continue;
      }

      const orderExists = await db.prepare(
        "SELECT 1 FROM orders WHERE channel = 'tiktok' AND shop_id = ? AND order_sn = ? AND currency = 'VND'"
      ).bind(shopId, orderSn).first();
      if (!orderExists) {
        skippedMissingOrderCount++;
        blockers.push({ code: 'ORDER_NOT_FOUND', message: `Order ${orderSn} not found in D1`, orderSn });
        continue;
      }

      const rawOccurredAt = Number(tx.occurredAt);
      if (!Number.isSafeInteger(rawOccurredAt) || rawOccurredAt <= 0) {
        skippedUnsettledCount++;
        blockers.push({ code: 'MISSING_SOURCE_TIMESTAMP', message: `Missing valid occurredAt for TikTok order ${orderSn}`, orderSn });
        continue;
      }
      const statementDetailId = String(tx.statementDetailId ?? '').trim();
      const sourceEventId = String(tx.sourceEventId || `tiktok_stmt_${statementDetailId || orderSn}`).trim();
      const sourceRef = String(tx.sourceRef || `tiktok_settlement:${statementDetailId || orderSn}`).trim();
      const occurredAt = rawOccurredAt;

      const finRow = await db.prepare(
        'SELECT finance_revision, actual_income_vnd FROM order_financials WHERE shop_id = ? AND order_sn = ?'
      ).bind(shopId, orderSn).first<{ finance_revision: number; actual_income_vnd: number | null }>();
      const expectedRevision = finRow ? Number(finRow.finance_revision) : 0;
      const hasBase = finRow !== null && finRow !== undefined && finRow.actual_income_vnd !== null && finRow.actual_income_vnd !== undefined;

      const existingEv = await db.prepare(
        "SELECT event_kind FROM finance_source_events WHERE channel = 'tiktok' AND shop_id = ? AND order_sn = ? AND source_event_id = ? LIMIT 1"
      ).bind(shopId, orderSn, sourceEventId).first<{ event_kind: 'INITIAL_SETTLEMENT' | 'ADJUSTMENT' }>();

      const eventKind: 'INITIAL_SETTLEMENT' | 'ADJUSTMENT' = existingEv
        ? existingEv.event_kind
        : hasBase
          ? 'ADJUSTMENT'
          : 'INITIAL_SETTLEMENT';

      const digestInput = JSON.stringify({
        channel: 'tiktok',
        shopId,
        orderSn,
        statementDetailId,
        amountVnd: tx.settlementAmountVnd,
        details: tx.details ?? null,
        occurredAt,
      });
      const sourceDigest = createHash('sha256').update(digestInput, 'utf8').digest('hex');

      const writeResult = await analyticsSvc.recordSourceSettlementEvent(db, {
        channel: 'tiktok',
        shopId,
        orderSn,
        sourceEventId,
        sourceDigest,
        sourceRef,
        eventKind,
        amountVnd: Number(tx.settlementAmountVnd),
        occurredAt,
        expectedRevision,
        scopeShopIds: [shopId],
        details: tx.details,
        feeTree: tx.feeTree,
      });

      if (writeResult.applied) syncedCount++;
      if (writeResult.replayed) replayedCount++;
    } catch (err: any) {
      if (err instanceof AnalyticsError && err.httpStatus === 503) throw err;
      blockers.push({ code: err?.code || 'FINANCE_SYNC_ERROR', message: err?.message || 'Finance write error', orderSn: tx?.orderSn });
    }
  }

  for (const obs of buyerObservations.slice(0, 50)) {
    try {
      const orderSn = String(obs?.orderSn ?? '').trim();
      if (!orderSn || obs.grandTotalVnd === null || obs.grandTotalVnd === undefined) continue;

      const orderExists = await db.prepare(
        "SELECT 1 FROM orders WHERE channel = 'tiktok' AND shop_id = ? AND order_sn = ? AND currency = 'VND'"
      ).bind(shopId, orderSn).first();
      if (!orderExists) continue;

      const observedAt = Number.isSafeInteger(Number(obs.observedAt)) && Number(obs.observedAt) > 0
        ? Number(obs.observedAt)
        : Date.now();
      const sourceEventId = String(obs.sourceEventId || `tiktok_buyer_${orderSn}_${observedAt}`).trim();

      const revRow = await db.prepare(
        "SELECT MAX(expected_revision) AS max_rev FROM finance_order_observations WHERE channel = 'tiktok' AND shop_id = ? AND order_sn = ? AND observation_kind = 'BUYER_PAYMENT'"
      ).bind(shopId, orderSn).first<{ max_rev: number | null }>();
      const expectedRevision = (revRow?.max_rev ?? -1) + 1;

      const obsDigest = createHash('sha256')
        .update(`tiktok_buyer:${shopId}:${orderSn}:${obs.grandTotalVnd}:${observedAt}`)
        .digest('hex');

      const obsWrite = await analyticsSvc.recordSourceFinanceObservation(db, {
        channel: 'tiktok',
        shopId,
        orderSn,
        observationKind: 'BUYER_PAYMENT',
        sourceEventId,
        sourceDigest: obsDigest,
        sourceRef: `tiktok_order:${orderSn}`,
        amountVnd: Number(obs.grandTotalVnd),
        observedAt,
        expectedRevision,
        scopeShopIds: [shopId],
      });
      if (obsWrite.applied) observationCount++;
    } catch (err: any) {
      if (err instanceof AnalyticsError && err.httpStatus === 503) throw err;
    }
  }

function sanitizeTikTokEstimateDetails(raw: unknown) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const keys = [
    'productDiscount',
    'shopVoucher',
    'platformVoucher',
    'fixedFee',
    'serviceFee',
    'paymentFee',
    'affiliateFee',
    'otherFees',
    'totalFees',
    'vat',
    'pit',
    'taxWithheld',
    'shipping',
    'refund',
  ] as const;
  const out: Record<string, number | null> = {};
  let hasAny = false;
  for (const k of keys) {
    const val = r[k];
    if (val === null || val === undefined || val === '') {
      out[k] = null;
      continue;
    }
    const n = Number(val);
    if (Number.isSafeInteger(n)) {
      out[k] = n;
      hasAny = true;
    } else {
      out[k] = null;
    }
  }
  return hasAny ? out : null;
}

  let estimatedSyncedCount = 0;
  for (const est of pendingEstimates.slice(0, 50)) {
    try {
      const orderSn = String(est?.orderSn ?? '').trim();
      const hasEstAmount = est?.estimatedAmountVnd !== undefined && est?.estimatedAmountVnd !== null && est?.estimatedAmountVnd !== '';
      const estAmount = hasEstAmount ? Number(est.estimatedAmountVnd) : NaN;
      const validNonZeroEst = Number.isSafeInteger(estAmount) && estAmount !== 0;
      const estDetails = sanitizeTikTokEstimateDetails(est?.details);
      if (!orderSn || (!validNonZeroEst && !estDetails)) continue;

      const orderRow = await db.prepare(
        `SELECT f.actual_income_vnd, f.source_ref AS est_breakdown_ref
           FROM orders o
           LEFT JOIN order_financials f ON f.channel = o.channel AND f.shop_id = o.shop_id AND f.order_sn = o.order_sn
          WHERE o.channel = 'tiktok' AND o.shop_id = ? AND o.order_sn = ? AND o.currency = 'VND' LIMIT 1`
      ).bind(shopId, orderSn).first<{ actual_income_vnd: number | null; est_breakdown_ref: string | null }>();
      if (!orderRow) continue;
      if (orderRow.actual_income_vnd !== null && orderRow.actual_income_vnd !== undefined) continue;

      const hasBreakdownRef =
        typeof orderRow.est_breakdown_ref === 'string' && orderRow.est_breakdown_ref.startsWith('est_breakdown_v1:');
      const estRow = await db.prepare(
        "SELECT amount_vnd, observed_at, expected_revision FROM finance_order_observations WHERE channel = 'tiktok' AND shop_id = ? AND order_sn = ? AND observation_kind = 'SELLER_ESTIMATE' ORDER BY expected_revision DESC LIMIT 1"
      ).bind(shopId, orderSn).first<{ amount_vnd: number | null; observed_at: number; expected_revision: number }>();

      const estChanged = validNonZeroEst && (!estRow || estRow.amount_vnd !== estAmount);
      const shouldWriteBreakdown = Boolean(estDetails) && (!hasBreakdownRef || estChanged);
      if (!estChanged && !shouldWriteBreakdown) continue;

      const observedAt = Math.max(
        1,
        Number.isSafeInteger(Number(est?.observedAt)) ? Number(est.observedAt) : 0,
        (estRow?.observed_at ?? 0) + 1,
        Date.now()
      );
      let recordedThisOrder = false;

      if (estChanged) {
        const expectedRevision = (estRow?.expected_revision ?? -1) + 1;
        const sourceEventId = `tiktok_est_${orderSn}_r${expectedRevision}`;
        const sourceDigest = createHash('sha256')
          .update(`tiktok_est:${shopId}:${orderSn}:${estAmount}:${expectedRevision}`)
          .digest('hex');
        const safeRefId =
          String(est?.statementDetailId || orderSn)
            .replace(/[^A-Za-z0-9._:/-]+/g, '_')
            .slice(0, 120) || orderSn;

        const estWrite = await analyticsSvc.recordSourceFinanceObservation(db, {
          channel: 'tiktok',
          shopId,
          orderSn,
          observationKind: 'SELLER_ESTIMATE',
          sourceEventId,
          sourceDigest,
          sourceRef: `tiktok_estimate:${safeRefId}`,
          amountVnd: estAmount,
          observedAt,
          expectedRevision,
          scopeShopIds: [shopId],
        });
        if (estWrite.applied) recordedThisOrder = true;
      }

      if (shouldWriteBreakdown && estDetails) {
        const bdRes = await analyticsSvc.recordEstimatedOrderBreakdown(db, {
          channel: 'tiktok',
          shopId,
          orderSn,
          estimatedIncomeVnd: validNonZeroEst ? estAmount : null,
          details: estDetails,
          observedAt,
          scopeShopIds: [shopId],
        });
        if (bdRes.updated) recordedThisOrder = true;
      }

      if (recordedThisOrder) estimatedSyncedCount++;
    } catch (err: any) {
      if (err instanceof AnalyticsError && err.httpStatus === 503) throw err;
    }
  }

  return {
    shopId,
    syncedCount,
    replayedCount,
    estimatedSyncedCount,
    observationCount,
    skippedUnsettledCount,
    skippedMissingOrderCount,
    blockers,
  };
}

function rejectForbiddenFields(c: BridgeContext, body: unknown): Response | null {
  const forbidden = containsForbiddenField(body);
  if (forbidden !== null) {
    return c.json(
      createErrorResponse('BRIDGE_FORBIDDEN_SECRET_FIELD', `Request payload contains forbidden credential/secret field: '${forbidden}'. Nothing was persisted.`),
      400
    ) as unknown as Response;
  }
  return null;
}

function rejectForbiddenProfileOverride(c: Context<any>, body?: unknown): Response | null {
  const queryHit = containsForbiddenProfileOverride(c.req.query());
  if (queryHit !== null) {
    return c.json(
      createErrorResponse(
        'BRIDGE_FORBIDDEN_PROFILE_OVERRIDE',
        `Query parameter '${queryHit}' cannot override isolated Chrome profile directory or key.`
      ),
      400
    ) as unknown as Response;
  }
  if (body !== undefined) {
    const bodyHit = containsForbiddenProfileOverride(body);
    if (bodyHit !== null) {
      return c.json(
        createErrorResponse(
          'BRIDGE_FORBIDDEN_PROFILE_OVERRIDE',
          `Request payload field '${bodyHit}' cannot override isolated Chrome profile directory or key.`
        ),
        400
      ) as unknown as Response;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// UI Routes: createTikTokBridgeRoutes
// ---------------------------------------------------------------------------

async function parseBodyOrEmpty(c: BridgeContext): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return {};
  }
}

function extractValidatedShopId(c: BridgeContext, body: unknown): { shopId?: string; errorResponse?: Response } {
  const raw = (body as any)?.shopId ?? (body as any)?.shop_id ?? c.req.query('shop_id') ?? c.req.query('shopId');
  if (raw === undefined || raw === null || raw === '') {
    return { errorResponse: c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'shopId is required'), 400) as unknown as Response };
  }
  if (typeof raw !== 'string') {
    return { errorResponse: c.json(createErrorResponse('INVALID_SHOP_ID', 'shopId must be a string'), 400) as unknown as Response };
  }
  const clean = validateAndNormalizeShopId(raw);
  return { shopId: clean };
}

const STRIPPED_UNTRUSTED_ATTESTATION_KEYS = new Set([
  'collectorauthenticated',
  'collector_authenticated',
  'vendorattestedbyserver',
  'vendor_attested_by_server',
  'vendorattestationverified',
  'vendor_attestation_verified',
]);

function stripUntrustedCollectorAuth(value: unknown, depth = 0): unknown {
  if (depth > 20 || value === null || value === undefined || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map((item) => stripUntrustedCollectorAuth(item, depth + 1));
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (STRIPPED_UNTRUSTED_ATTESTATION_KEYS.has(k.toLowerCase())) continue;
    out[k] = stripUntrustedCollectorAuth(v, depth + 1);
  }
  return out;
}

export function createTikTokBridgeRoutes(deps: TikTokBridgeRouteDeps) {
  const routes = new Hono<{ Bindings: CloudflareEnv; Variables: BridgeRouteVariables }>();
  const service = resolveService(deps);
  const webhookService = resolveWebhookService(deps);

  // 1. GET /status - view bridge status for a shop (or all scoped shops)
  routes.get('/status', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      deps.enforceRbac(c, { allowedRoles: VIEW_ROLES });

      const override = rejectForbiddenProfileOverride(c);
      if (override) return override;

      const env = c.env;
      const db = env.DB;
      const shopId = c.req.query('shop_id') || c.req.query('shopId');

      if (shopId) {
        deps.enforceRbac(c, { shopId, allowedRoles: VIEW_ROLES });
        const cleanShopId = validateAndNormalizeShopId(shopId);
        const result = await service.getStatus(db, cleanShopId);
        if (!result) {
          return c.json(createErrorResponse(StandardErrorCodes.NOT_FOUND, `No bridge session found for shop '${cleanShopId}'`), 404);
        }
        const reconciliation = await getTikTokReconciliationSummary(db, cleanShopId).catch(() => null);
        return c.json(createSuccessResponse(reconciliation ? { ...result, reconciliation } : result));
      }

      const scope = shopScope(claims);
      const results = await service.listStatuses(db, scope);
      const enriched = await Promise.all(
        results.map(async (r) => {
          const reconciliation = await getTikTokReconciliationSummary(db, r.shopId).catch(() => null);
          return reconciliation ? { ...r, reconciliation } : r;
        })
      );
      return c.json(createSuccessResponse(enriched));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // 2. POST /connect - initiate manual login session
  routes.post('/connect', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);

      const body = await parseBodyOrEmpty(c);
      const forbidden = rejectForbiddenFields(c, body);
      if (forbidden) return forbidden;
      const override = rejectForbiddenProfileOverride(c, body);
      if (override) return override;

      const extracted = extractValidatedShopId(c, body);
      if (extracted.errorResponse) return extracted.errorResponse;
      const shopId = extracted.shopId!;

      deps.enforceRbac(c, { shopId, allowedRoles: MUTATION_ROLES });

      const result = await service.connect(c.env.DB, shopId, claims.sub);
      return c.json(createSuccessResponse(result));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // 3. POST /verify-session - check whether Seller Center identity is verified
  routes.post('/verify-session', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);

      const body = await parseBodyOrEmpty(c);
      const forbidden = rejectForbiddenFields(c, body);
      if (forbidden) return forbidden;
      const override = rejectForbiddenProfileOverride(c, body);
      if (override) return override;

      const extracted = extractValidatedShopId(c, body);
      if (extracted.errorResponse) return extracted.errorResponse;
      const shopId = extracted.shopId!;

      deps.enforceRbac(c, { shopId, allowedRoles: MUTATION_ROLES });

      const result = await service.verifySession(c.env.DB, shopId);
      return c.json(createSuccessResponse(result));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // 4. POST /reauth - request reauth for a shop
  routes.post('/reauth', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);

      const body = await parseBodyOrEmpty(c);
      const forbidden = rejectForbiddenFields(c, body);
      if (forbidden) return forbidden;
      const override = rejectForbiddenProfileOverride(c, body);
      if (override) return override;

      const extracted = extractValidatedShopId(c, body);
      if (extracted.errorResponse) return extracted.errorResponse;
      const shopId = extracted.shopId!;

      deps.enforceRbac(c, { shopId, allowedRoles: MUTATION_ROLES });

      const result = await service.requestReauth(c.env.DB, shopId, {
        requestedFrom: (body as any)?.requestedFrom ?? claims.sub,
      });
      return c.json(createSuccessResponse(result));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // 5. POST /sync-readonly - report honest sync state (never claims Worker can pull directly)
  routes.post('/sync-readonly', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);

      const body = await parseBodyOrEmpty(c);
      const forbidden = rejectForbiddenFields(c, body);
      if (forbidden) return forbidden;
      const override = rejectForbiddenProfileOverride(c, body);
      if (override) return override;

      const extracted = extractValidatedShopId(c, body);
      if (extracted.errorResponse) return extracted.errorResponse;
      const shopId = extracted.shopId!;

      deps.enforceRbac(c, { shopId, allowedRoles: MUTATION_ROLES });

      const result = await service.syncReadOnly(c.env.DB, shopId);
      return c.json(createSuccessResponse(result));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // 6. POST /disconnect - disconnect a session (requires confirmed: true)
  routes.post('/disconnect', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);

      const body = await parseBodyOrEmpty(c);
      const forbidden = rejectForbiddenFields(c, body);
      if (forbidden) return forbidden;
      const override = rejectForbiddenProfileOverride(c, body);
      if (override) return override;

      const extracted = extractValidatedShopId(c, body);
      if (extracted.errorResponse) return extracted.errorResponse;
      const shopId = extracted.shopId!;

      deps.enforceRbac(c, { shopId, allowedRoles: MUTATION_ROLES });

      const confirmed = (body as any)?.confirmed === true;
      const result = await service.disconnectSession(c.env.DB, shopId, confirmed);
      return c.json(createSuccessResponse(result));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // 7. POST /heartbeat - Staff JWT sessions MUST FAIL CLOSED (cannot forge collector heartbeats)
  routes.post('/heartbeat', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);

      const body = await parseBodyOrEmpty(c);
      const forbidden = rejectForbiddenFields(c, body);
      if (forbidden) return forbidden;
      const override = rejectForbiddenProfileOverride(c, body);
      if (override) return override;

      const rawShopId = (body as any)?.shopId ?? (body as any)?.shop_id ?? c.req.query('shop_id') ?? c.req.query('shopId');
      if (typeof rawShopId === 'string' && rawShopId.trim()) {
        deps.enforceRbac(c, { shopId: rawShopId, allowedRoles: MUTATION_ROLES });
      } else {
        deps.enforceRbac(c, { allowedRoles: MUTATION_ROLES });
      }

      return c.json(
        createErrorResponse(
          'STAFF_HEARTBEAT_FORBIDDEN',
          'Staff JWT sessions cannot emit collector heartbeats. Use the HMAC-authenticated internal collector endpoint (/api/internal/tiktok-bridge/heartbeat).'
        ),
        403
      );
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // 8. POST /ingest-snapshot - UI-facing snapshot ingestion (never verifies Chrome session!)
  routes.post('/ingest-snapshot', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);

      const body = await parseBodyOrEmpty(c);
      const forbidden = rejectForbiddenFields(c, body);
      if (forbidden) return forbidden;
      const override = rejectForbiddenProfileOverride(c, body);
      if (override) return override;

      const extracted = extractValidatedShopId(c, body);
      if (extracted.errorResponse) return extracted.errorResponse;
      const shopId = extracted.shopId!;

      deps.enforceRbac(c, { shopId, allowedRoles: MUTATION_ROLES });

      const env = c.env;
      const orders = Array.isArray((body as any)?.orders) ? (body as any).orders : [];
      const result = await service.ingestSnapshot(
        env.DB,
        env.BUCKET,
        shopId,
        orders,
        webhookService,
        undefined,
        { allowSessionVerification: false }
      );
      return c.json(createSuccessResponse(result));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // 9. POST /attest-seller-center - verifies Seller Center endpoint attestation in Chrome session (0 order writes)
  routes.post('/attest-seller-center', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);

      const rawBody = await parseBodyOrEmpty(c);
      const body = stripUntrustedCollectorAuth(rawBody) as Record<string, any>;
      const forbidden = rejectForbiddenFields(c, body);
      if (forbidden) return forbidden;
      const override = rejectForbiddenProfileOverride(c, body);
      if (override) return override;

      const extracted = extractValidatedShopId(c, body);
      if (extracted.errorResponse) return extracted.errorResponse;
      const shopId = extracted.shopId!;

      deps.enforceRbac(c, { shopId, allowedRoles: MUTATION_ROLES });

      const now = Date.now();
      const attCheck = verifySellerCenterEndpointAttestation(
        body?.attestation,
        shopId,
        now,
        OFFICIAL_SELLER_CENTER_ORIGINS,
      );
      if (!attCheck.ok) {
        return c.json(
          createErrorResponse(attCheck.code, attCheck.message),
          attCheck.code === 'SHOP_IDENTITY_MISMATCH' ? 403 : 400,
        );
      }

      const db = c.env.DB;
      const att = attCheck.attestation;

      // Check existing shop channel integrity before consuming nonce or persisting
      const existingShop = await (
        db.prepare(
          `SELECT id, channel, shop_name, auth_status
           FROM shops
           WHERE shop_id = ?
           ORDER BY CASE WHEN channel = 'tiktok' THEN 0 ELSE 1 END
           LIMIT 1`,
        ).bind(shopId) as any
      ).first<{ id: string; channel: string; shop_name: string; auth_status: string }>();

      if (existingShop && existingShop.channel !== 'tiktok') {
        return c.json(
          createErrorResponse(
            StandardErrorCodes.FORBIDDEN,
            `WRONG_CHANNEL_SHOP: shop '${shopId}' is channel '${existingShop.channel}', not 'tiktok'`,
          ),
          403,
        );
      }

      if (!existingShop && claims.role !== 'ADMIN' && !claims.allowedShopIds.includes('*')) {
        return c.json(
          createErrorResponse(
            StandardErrorCodes.NOT_FOUND,
            `SHOP_NOT_FOUND: shop '${shopId}' is not registered and caller lacks wildcard provisioning permission`,
          ),
          404,
        );
      }

      // Consume one-time attestation nonce in audit_logs to block replays
      const nonceInsert = await db.prepare(
        `INSERT OR IGNORE INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        `tts_attest_nonce_${att.nonce}`,
        claims.sub || 'staff_bridge',
        'TIKTOK_SELLER_CENTER_ATTEST_NONCE',
        'BRIDGE',
        shopId,
        `Attested Seller Center endpoint nonce at ${att.verifiedAtEpochMs}`,
        Math.floor(now / 1000),
      ).run();

      const nonceChanges = (nonceInsert as any)?.meta?.changes;
      if (typeof nonceChanges === 'number' && nonceChanges === 0) {
        return c.json(
          createErrorResponse('BRIDGE_REPLAY', 'Attestation nonce has already been consumed (replay rejected)'),
          401,
        );
      }

      const cleanShopName = att.shopName && att.shopName.trim()
        ? att.shopName.trim().slice(0, 120)
        : (existingShop?.shop_name || `TikTok Shop ${shopId.slice(0, 3)}***${shopId.slice(-4)}`);

      if (!existingShop) {
        const shopPk = `shop_tiktok_${shopId}`;
        await db.prepare(
          `INSERT INTO shops (
            id, channel, shop_id, shop_name, auth_status, app_category, environment,
            sync_orders, sync_inventory, created_at, updated_at
          ) VALUES (?, 'tiktok', ?, ?, 'VERIFIED', 'seller_center', 'live', 1, 0, ?, ?)`
        ).bind(shopPk, shopId, cleanShopName, now, now).run();
      } else {
        const nextAuthStatus = existingShop.auth_status === 'ACTIVE' ? 'ACTIVE' : 'VERIFIED';
        await db.prepare(
          `UPDATE shops
           SET shop_name = ?,
               auth_status = ?,
               app_category = CASE WHEN app_category = 'official_partner' THEN app_category ELSE 'seller_center' END,
               updated_at = ?
           WHERE id = ? AND channel = 'tiktok'`
        ).bind(cleanShopName, nextAuthStatus, now, existingShop.id).run();
      }

      const readbackShop = await (
        db.prepare('SELECT id, channel, shop_id, shop_name, auth_status FROM shops WHERE channel = ? AND shop_id = ? LIMIT 1')
          .bind('tiktok', shopId) as any
      ).first<{ id: string; channel: string; shop_id: string; shop_name: string; auth_status: string }>();

      if (!readbackShop) {
        return c.json(
          createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, `PERSISTENCE_READBACK_FAILED: TikTok shop '${shopId}' not readable after write`),
          500,
        );
      }

      const hostLabel = typeof body?.hostLabel === 'string' && body.hostLabel.trim()
        ? body.hostLabel.trim().slice(0, 80)
        : 'OWNER_CHROME_CDP';

      await service.recordHeartbeat(db, shopId, {
        sourceMode: 'TIKTOK_SELLER_CENTER_PRIVATE_ENDPOINT',
        maskedAccountIdentity: att.maskedAccountIdentity,
        hostLabel,
        now,
        allowStickyBlockRecovery: body?.recoverBlockedSession === true,
        sellerVerificationProof: {
          proofType: 'SELLER_CENTER_SESSION_VERIFIED',
          verifiedShopId: shopId,
          verifiedSellerOrigin: att.verifiedSellerOrigin,
          maskedAccountIdentity: att.maskedAccountIdentity,
          verifiedAtEpochMs: att.verifiedAtEpochMs,
          proofDigest: att.proofDigest,
          collectorAuthenticated: true,
          vendorAttestedByServer: true,
        },
      });

      const status = await service.getStatus(db, shopId, now);
      return c.json(createSuccessResponse({
        providerLabel: TIKTOK_SELLER_CENTER_PROVIDER_LABEL,
        shopId: readbackShop.shop_id,
        shopName: readbackShop.shop_name,
        authStatus: readbackShop.auth_status,
        providerConnectionState: status?.providerConnectionState ?? 'VERIFIED',
        status,
        endpointObserved: {
          registry: att.registryEndpoint,
          orderList: att.orderListEndpoint,
          httpStatus: att.endpointHttpStatus,
          appCode: att.endpointAppCode,
          sellerReportedTotalCount: att.totalCount,
          pageCount: att.pageCount,
          verifiedStatusCount: att.verifiedStatusCount,
          hasMore: att.hasMore,
        },
        d1OrderWrites: 0,
      }));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // 10. POST /sync-seller-center-orders - T3 verified bounded Seller Center order sync into Core D1
  routes.post('/sync-seller-center-orders', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);

      const rawBody = await parseBodyOrEmpty(c);
      const body = stripUntrustedCollectorAuth(rawBody) as Record<string, any>;
      const forbidden = rejectForbiddenFields(c, body);
      if (forbidden) return forbidden;
      const override = rejectForbiddenProfileOverride(c, body);
      if (override) return override;

      const extracted = extractValidatedShopId(c, body);
      if (extracted.errorResponse) return extracted.errorResponse;
      const shopId = extracted.shopId!;

      deps.enforceRbac(c, { shopId, allowedRoles: MUTATION_ROLES });

      const rawOrdersArray = Array.isArray(body?.orders) ? body.orders : null;
      const rawPage = body?.page as Record<string, any> | undefined;
      if (
        (rawOrdersArray && rawOrdersArray.length > SELLER_CENTER_SYNC_BATCH_CAP) ||
        (Array.isArray(rawPage?.orders) && rawPage.orders.length > SELLER_CENTER_SYNC_BATCH_CAP)
      ) {
        return c.json(
          createErrorResponse(
            'BRIDGE_BATCH_CAP_EXCEEDED',
            `Seller Center sync batch cannot exceed ${SELLER_CENTER_SYNC_BATCH_CAP} orders per request.`,
          ),
          400,
        );
      }

      if (
        !rawPage ||
        typeof rawPage !== 'object' ||
        Array.isArray(rawPage) ||
        rawPage.source !== 'TIKTOK_SELLER_CENTER_PRIVATE_ENDPOINT' ||
        !Array.isArray(rawPage.orders)
      ) {
        return c.json(
          createErrorResponse(
            'INVALID_SELLER_ORDER_PAGE',
            'Valid parsed SellerCenterOrderPage payload from Chrome endpoint reader is required.',
          ),
          400,
        );
      }

      const now = Date.now();
      const attCheck = verifySellerCenterEndpointAttestation(
        body?.attestation,
        shopId,
        now,
        OFFICIAL_SELLER_CENTER_ORIGINS,
      );
      if (!attCheck.ok) {
        return c.json(
          createErrorResponse(attCheck.code, attCheck.message),
          attCheck.code === 'SHOP_IDENTITY_MISMATCH' ? 403 : 400,
        );
      }
      const att = attCheck.attestation;

      const pageVerifiedCount = rawPage.orders.reduce(
        (n: number, o: any) =>
          n +
          (o && typeof o === 'object' && Array.isArray(o.lineStatuses) && resolveVerifiedSellerCenterOmsStatus(o).verified
            ? 1
            : 0),
        0,
      );

      if (
        rawPage.sellerId !== att.verifiedShopId ||
        rawPage.pageCount !== att.pageCount ||
        rawPage.totalCount !== att.totalCount ||
        rawPage.orders.length !== att.pageCount ||
        Boolean(rawPage.hasMore) !== att.hasMore ||
        pageVerifiedCount !== att.verifiedStatusCount
      ) {
        return c.json(
          createErrorResponse(
            'ATTESTATION_PAGE_MISMATCH',
            'SellerCenterOrderPage metadata does not match verified endpoint attestation.',
          ),
          400,
        );
      }

      const db = c.env.DB;
      const existingShop = await (
        db.prepare(
          `SELECT id, channel, shop_name, auth_status
           FROM shops
           WHERE shop_id = ?
           ORDER BY CASE WHEN channel = 'tiktok' THEN 0 ELSE 1 END
           LIMIT 1`,
        ).bind(shopId) as any
      ).first<{ id: string; channel: string; shop_name: string; auth_status: string }>();

      if (existingShop && existingShop.channel !== 'tiktok') {
        return c.json(
          createErrorResponse(
            StandardErrorCodes.FORBIDDEN,
            `WRONG_CHANNEL_SHOP: shop '${shopId}' is channel '${existingShop.channel}', not 'tiktok'`,
          ),
          403,
        );
      }
      if (!existingShop) {
        return c.json(
          createErrorResponse(
            StandardErrorCodes.NOT_FOUND,
            `SHOP_NOT_FOUND: TikTok shop '${shopId}' must be attested first before syncing orders.`,
          ),
          404,
        );
      }

      const curBridge = await service.getStatus(db, shopId, now);
      if (
        curBridge &&
        (curBridge.effectiveStatus === 'REAUTH_REQUIRED' ||
          curBridge.effectiveStatus === 'SESSION_EXPIRED' ||
          curBridge.effectiveStatus === 'DISCONNECTED')
      ) {
        return c.json(
          createErrorResponse(
            'SESSION_REAUTH_REQUIRED',
            `Bridge session for shop '${shopId}' is '${curBridge.effectiveStatus}' and requires owner recovery before syncing.`,
          ),
          409,
        );
      }
      if (
        !curBridge ||
        (curBridge.effectiveStatus !== 'CONNECTED_VERIFIED' && curBridge.effectiveStatus !== 'SYNC_STALE')
      ) {
        return c.json(
          createErrorResponse(
            'BRIDGE_ATTESTATION_REQUIRED',
            `TikTok shop '${shopId}' must pass Seller Center attestation (/attest-seller-center) first.`,
          ),
          409,
        );
      }

      let mapped: ReturnType<typeof mapSellerCenterPageToVerifiedCoreOrders>;
      try {
        mapped = mapSellerCenterPageToVerifiedCoreOrders(rawPage as SellerCenterOrderPage, shopId);
      } catch (err) {
        const msg = (err as Error)?.message ?? 'INVALID_SELLER_ORDER_PAGE';
        if (msg === 'TIKTOK_SELLER_SHOP_SCOPE_MISMATCH') {
          return c.json(createErrorResponse('SHOP_IDENTITY_MISMATCH', msg), 403);
        }
        return c.json(createErrorResponse('INVALID_SELLER_ORDER_PAGE', msg), 400);
      }

      // Consume one-time sync attestation nonce atomically in audit_logs to block replays
      const nonceInsert = await db.prepare(
        `INSERT OR IGNORE INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        `tts_sync_nonce_${att.nonce}`,
        claims.sub || 'staff_bridge',
        'TIKTOK_SELLER_CENTER_SYNC_NONCE',
        'BRIDGE',
        shopId,
        `Synced ${mapped.verifiedOrders.length} verified Seller Center orders at ${att.verifiedAtEpochMs}`,
        Math.floor(now / 1000),
      ).run();

      const nonceChanges = (nonceInsert as any)?.meta?.changes;
      if (typeof nonceChanges === 'number' && nonceChanges === 0) {
        return c.json(
          createErrorResponse('BRIDGE_REPLAY', 'Sync attestation nonce has already been consumed (replay rejected)'),
          401,
        );
      }

      const hostLabel = typeof body?.hostLabel === 'string' && body.hostLabel.trim()
        ? body.hostLabel.trim().slice(0, 80)
        : 'OWNER_CHROME_CDP';

      // Refresh heartbeat before snapshot ingestion so ingestSnapshot's last_error/last_success_at are preserved.
      await service.recordHeartbeat(db, shopId, {
        sourceMode: 'TIKTOK_SELLER_CENTER_PRIVATE_ENDPOINT',
        maskedAccountIdentity: att.maskedAccountIdentity,
        hostLabel,
        now,
        sellerVerificationProof: {
          proofType: 'SELLER_CENTER_SESSION_VERIFIED',
          verifiedShopId: shopId,
          verifiedSellerOrigin: att.verifiedSellerOrigin,
          maskedAccountIdentity: att.maskedAccountIdentity,
          verifiedAtEpochMs: att.verifiedAtEpochMs,
          proofDigest: att.proofDigest,
          collectorAuthenticated: true,
          vendorAttestedByServer: true,
        },
      });

      const ingestResult = mapped.verifiedOrders.length > 0
        ? await service.ingestSnapshot(
            db,
            c.env.BUCKET,
            shopId,
            mapped.verifiedOrders,
            webhookService,
            now,
            { allowSessionVerification: true },
          )
        : { success: true, ingested: 0, duplicate: 0, skipped: 0, rejected: 0, errors: [] };

      const status = await service.getStatus(db, shopId, now);
      return c.json(createSuccessResponse({
        providerLabel: TIKTOK_SELLER_CENTER_PROVIDER_LABEL,
        shopId,
        providerConnectionState: status?.providerConnectionState ?? 'VERIFIED',
        status,
        verifiedOrdersCount: mapped.verifiedOrders.length,
        blockedOrdersCount: mapped.blockedOrders.length,
        blockedOrders: mapped.blockedOrders,
        d1Ingested: ingestResult.ingested,
        d1Duplicate: ingestResult.duplicate,
        d1Skipped: ingestResult.skipped,
        d1Rejected: ingestResult.rejected,
        errors: ingestResult.errors,
      }));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // 11. POST /report-session-blocked - Fail-closed CAPTCHA/login-redirect blocker
  routes.post('/report-session-blocked', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);

      const rawBody = await parseBodyOrEmpty(c);
      const body = stripUntrustedCollectorAuth(rawBody) as Record<string, any>;
      const forbidden = rejectForbiddenFields(c, body);
      if (forbidden) return forbidden;
      const override = rejectForbiddenProfileOverride(c, body);
      if (override) return override;

      const extracted = extractValidatedShopId(c, body);
      if (extracted.errorResponse) return extracted.errorResponse;
      const shopId = extracted.shopId!;

      deps.enforceRbac(c, { shopId, allowedRoles: MUTATION_ROLES });

      const reason = typeof body?.reason === 'string' ? body.reason.trim().toUpperCase() : '';
      if (
        reason !== 'SESSION_EXPIRED' &&
        reason !== 'CAPTCHA_REQUIRED' &&
        reason !== 'LOGIN_REDIRECT' &&
        reason !== 'SELLER_VERIFICATION_FAILED' &&
        reason !== 'SHOP_IDENTITY_MISMATCH'
      ) {
        return c.json(
          createErrorResponse(
            'INVALID_BLOCKED_REASON',
            `Unsupported blocked reason '${String(body?.reason ?? '')}'. Allowed: SESSION_EXPIRED, CAPTCHA_REQUIRED, LOGIN_REDIRECT, SELLER_VERIFICATION_FAILED, SHOP_IDENTITY_MISMATCH.`,
          ),
          400,
        );
      }

      const hostLabel = typeof body?.hostLabel === 'string' && body.hostLabel.trim()
        ? body.hostLabel.trim().slice(0, 80)
        : 'OWNER_CHROME_CDP';

      const status = await service.markSessionBlocked(c.env.DB, shopId, {
        reason,
        hostLabel,
      });

      return c.json(createSuccessResponse({
        providerLabel: TIKTOK_SELLER_CENTER_PROVIDER_LABEL,
        shopId,
        blockedReason: reason,
        providerConnectionState: status.providerConnectionState,
        status,
      }));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // 12. POST /record-sync-error - Persist honest sync error while preserving last synced data
  routes.post('/record-sync-error', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);

      const rawBody = await parseBodyOrEmpty(c);
      const body = stripUntrustedCollectorAuth(rawBody) as Record<string, any>;
      const forbidden = rejectForbiddenFields(c, body);
      if (forbidden) return forbidden;
      const override = rejectForbiddenProfileOverride(c, body);
      if (override) return override;

      const extracted = extractValidatedShopId(c, body);
      if (extracted.errorResponse) return extracted.errorResponse;
      const shopId = extracted.shopId!;

      deps.enforceRbac(c, { shopId, allowedRoles: MUTATION_ROLES });

      const rawCode = typeof body?.errorCode === 'string' ? body.errorCode.trim().toUpperCase() : '';
      const errorCode = /^[A-Z][A-Z0-9_]{1,63}$/.test(rawCode) ? rawCode : 'SYNC_ERROR';
      const errorMessage = typeof body?.errorMessage === 'string' ? body.errorMessage : undefined;
      const hostLabel = typeof body?.hostLabel === 'string' && body.hostLabel.trim()
        ? body.hostLabel.trim().slice(0, 80)
        : 'OWNER_CHROME_CDP';

      const status = await service.recordSyncError(c.env.DB, shopId, {
        errorCode,
        errorMessage,
        hostLabel,
      });

      return c.json(createSuccessResponse({
        providerLabel: TIKTOK_SELLER_CENTER_PROVIDER_LABEL,
        shopId,
        errorCode,
        providerConnectionState: status.providerConnectionState,
        status,
      }));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // 11. POST /ingest-finance - staff-authenticated finance sync ingestion into Core D1
  routes.post('/ingest-finance', async (c) => {
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);

      const rawBody = await parseBodyOrEmpty(c);
      const forbidden = rejectForbiddenFields(c, rawBody);
      if (forbidden) return forbidden;
      const override = rejectForbiddenProfileOverride(c, rawBody);
      if (override) return override;

      const extracted = extractValidatedShopId(c, rawBody);
      if (extracted.errorResponse) return extracted.errorResponse;
      const shopId = extracted.shopId!;

      deps.enforceRbac(c, { shopId, allowedRoles: MUTATION_ROLES });

      const db = c.env.DB;
      const analyticsSvc = deps.analyticsService ?? new AnalyticsService();
      const body = rawBody as any;
      const parsedTransactions = Array.isArray(body?.parsedTransactions) ? body.parsedTransactions : [];
      const buyerObservations = Array.isArray(body?.buyerObservations) ? body.buyerObservations : [];

      const result = await ingestTikTokFinanceBatch(db, analyticsSvc, shopId, parsedTransactions, buyerObservations);
      return c.json(createSuccessResponse(result));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // 12. POST /commands - queue SYNC_CATALOG or VERIFY_SESSION command for PC Chrome bridge
  const queueService = new TikTokRemoteQueueService();
  routes.post('/commands', async (c) => {
    c.header('Cache-Control', 'no-store');
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);

      const rawBody = await parseBodyOrEmpty(c);
      const forbidden = rejectForbiddenFields(c, rawBody);
      if (forbidden) return forbidden;
      const override = rejectForbiddenProfileOverride(c, rawBody);
      if (override) return override;

      const body = rawBody as Record<string, any>;
      const extracted = extractValidatedShopId(c, body);
      if (extracted.errorResponse) return extracted.errorResponse;
      const shopId = extracted.shopId!;

      deps.enforceRbac(c, { shopId, allowedRoles: MUTATION_ROLES });

      const rawType = typeof body?.type === 'string' ? body.type.trim().toUpperCase() : '';
      if (rawType === 'PUSH_STOCK') {
        return c.json(
          createErrorResponse('USE_PUSH_STOCK_ENDPOINT', 'Use POST /api/v1/channels/tiktok/bridge/commands/push-stock for authoritative stock push.'),
          400
        );
      }
      if (
        rawType !== 'SYNC_CATALOG' &&
        rawType !== 'VERIFY_SESSION' &&
        rawType !== 'SYNC_FINANCE' &&
        rawType !== 'SYNC_ORDERS' &&
        rawType !== 'SYNC_RETURNS' &&
        rawType !== 'FETCH_LABELS'
      ) {
        return c.json(
          createErrorResponse(
            'INVALID_COMMAND_TYPE',
            'Command type must be SYNC_CATALOG, VERIFY_SESSION, SYNC_FINANCE, SYNC_ORDERS, SYNC_RETURNS, or FETCH_LABELS.'
          ),
          400
        );
      }
      if (rawType === 'SYNC_FINANCE' && claims.role !== 'ADMIN') {
        return c.json(
          createErrorResponse(StandardErrorCodes.FORBIDDEN, 'TikTok finance sync requires an administrator.'),
          403
        );
      }
      if (body?.items !== undefined || body?.targetQty !== undefined) {
        return c.json(
          createErrorResponse('INVALID_COMMAND_OPTIONS', 'Client-supplied stock targets are not allowed on /commands.'),
          400
        );
      }

      const enqueued = await queueService.enqueueCommand(c.env.DB, {
        shopId,
        type: rawType,
        ...(body?.mode !== undefined ? { mode: body.mode } : {}),
        requestedBy: claims.sub,
        requestedFrom: typeof body?.requestedFrom === 'string' ? body.requestedFrom : 'web',
        restart: Boolean(body?.restart),
        ...(body?.startOffset !== undefined ? { startOffset: Number(body.startOffset) } : {}),
        maxPages: body?.maxPages !== undefined ? Number(body.maxPages) : undefined,
        limit: body?.limit !== undefined ? Number(body.limit) : undefined,
        ...(body?.orderSns !== undefined ? { orderSns: body.orderSns } : {}),
        ...(body?.targetOrderSns !== undefined ? { targetOrderSns: body.targetOrderSns } : {}),
      });
      const bridgeStatus = await service.getStatus(c.env.DB, shopId);
      return c.json(
        createSuccessResponse({
          command: enqueued.command,
          deduplicated: enqueued.deduplicated,
          bridgeStatus,
        }),
        enqueued.deduplicated ? 200 : 201
      );
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // 13. POST /commands/push-stock - enqueue authoritative D1->TikTok stock push batch
  routes.post('/commands/push-stock', async (c) => {
    c.header('Cache-Control', 'no-store');
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);

      const rawBody = await parseBodyOrEmpty(c);
      const forbidden = rejectForbiddenFields(c, rawBody);
      if (forbidden) return forbidden;
      const override = rejectForbiddenProfileOverride(c, rawBody);
      if (override) return override;

      const body = rawBody as Record<string, any>;
      const allowedKeys = new Set(['shopId', 'shop_id', 'masterSkus', 'limit', 'afterItemId', 'afterVariantId', 'requestedFrom']);
      if (Object.keys(body).some((k) => !allowedKeys.has(k))) {
        return c.json(
          createErrorResponse('INVALID_STOCK_PUSH_OPTIONS', 'Unsupported fields in push-stock request; quantities are computed server-side.'),
          400
        );
      }

      const extracted = extractValidatedShopId(c, body);
      if (extracted.errorResponse) return extracted.errorResponse;
      const shopId = extracted.shopId!;

      deps.enforceRbac(c, { shopId, allowedRoles: MUTATION_ROLES });

      if (
        (body?.afterItemId !== undefined && typeof body.afterItemId !== 'string') ||
        (body?.afterVariantId !== undefined && typeof body.afterVariantId !== 'string')
      ) {
        return c.json(
          createErrorResponse('INVALID_STOCK_PUSH_CURSOR', 'afterItemId and afterVariantId must be strings.'),
          400
        );
      }

      const enqueued = await queueService.enqueueAuthoritativeStockPush(c.env.DB, {
        shopId,
        requestedBy: claims.sub,
        requestedFrom: typeof body?.requestedFrom === 'string' ? body.requestedFrom : 'web',
        masterSkus: body?.masterSkus,
        limit: body?.limit !== undefined ? Number(body.limit) : undefined,
        afterItemId: body?.afterItemId,
        afterVariantId: body?.afterVariantId,
      });
      const bridgeStatus = await service.getStatus(c.env.DB, shopId);
      if (!enqueued.command || enqueued.targetCount === 0) {
        return c.json(
          createSuccessResponse({
            command: null,
            deduplicated: false,
            targetCount: 0,
            hasMore: enqueued.hasMore,
            nextCursor: enqueued.nextCursor,
            bridgeStatus,
            message: 'Chưa có SKU TikTok nào được kích hoạt liên kết để đẩy tồn kho.',
          }),
          200
        );
      }

      return c.json(
        createSuccessResponse({
          command: enqueued.command,
          deduplicated: enqueued.deduplicated,
          targetCount: enqueued.targetCount,
          hasMore: enqueued.hasMore,
          nextCursor: enqueued.nextCursor,
          bridgeStatus,
        }),
        enqueued.deduplicated ? 200 : 201
      );
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // 14. GET /commands - list recent remote commands for a shop
  routes.get('/commands', async (c) => {
    c.header('Cache-Control', 'no-store');
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      const override = rejectForbiddenProfileOverride(c);
      if (override) return override;

      const rawShopId = c.req.query('shop_id') || c.req.query('shopId') || '';
      if (!rawShopId) {
        return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'shopId query parameter is required.'), 400);
      }
      const shopId = validateAndNormalizeShopId(rawShopId);
      deps.enforceRbac(c, { shopId, allowedRoles: VIEW_ROLES });

      const rawLimit = c.req.query('limit');
      const limit = rawLimit !== undefined ? parseInt(rawLimit, 10) : 10;
      const commands = await queueService.listCommands(c.env.DB, shopId, limit);
      const bridgeStatus = await service.getStatus(c.env.DB, shopId);
      return c.json(createSuccessResponse({ shopId, commands, bridgeStatus }));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  // 15. GET /commands/:id - read single remote command status
  routes.get('/commands/:id', async (c) => {
    c.header('Cache-Control', 'no-store');
    try {
      const claims = requireClaims(c);
      if (!claims) return unauthorized(c);
      const override = rejectForbiddenProfileOverride(c);
      if (override) return override;

      const rawShopId = c.req.query('shop_id') || c.req.query('shopId') || '';
      if (!rawShopId) {
        return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'shopId query parameter is required.'), 400);
      }
      const shopId = validateAndNormalizeShopId(rawShopId);
      deps.enforceRbac(c, { shopId, allowedRoles: VIEW_ROLES });

      const command = await queueService.getCommand(c.env.DB, shopId, c.req.param('id'));
      if (!command) {
        return c.json(createErrorResponse(StandardErrorCodes.NOT_FOUND, 'Remote command not found.'), 404);
      }
      const bridgeStatus = await service.getStatus(c.env.DB, shopId);
      return c.json(createSuccessResponse({ command, bridgeStatus }));
    } catch (err) {
      return fail(c, deps, err);
    }
  });

  return routes;
}

// ---------------------------------------------------------------------------
// Internal Collector Routes: createTikTokInternalBridgeRoutes
// ---------------------------------------------------------------------------

async function verifyAndConsumeNonce(
  db: any,
  secret: string | undefined,
  timestamp: string,
  nonce: string,
  signature: string,
  rawBody: string,
  now: number
): Promise<{ ok: true } | { ok: false; status: number; code: string; message: string }> {
  if (!secret || secret.length < 32) {
    return { ok: false, status: 503, code: 'BRIDGE_SECRET_NOT_CONFIGURED', message: 'TIKTOK_BRIDGE_SECRET is missing or shorter than 32 chars' };
  }

  const sigResult = verifyBridgeSignature({ secret, timestamp, nonce, signature, rawBody, now });
  if (!sigResult.valid) {
    return { ok: false, status: 401, code: sigResult.errorCode ?? 'BRIDGE_SIGNATURE_INVALID', message: sigResult.errorMessage ?? 'Invalid signature' };
  }

  // Nonce replay protection via audit_logs
  const nonceId = `tts_bridge_nonce_${nonce}`;
  const insertResult = await db.prepare(
    `INSERT OR IGNORE INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    nonceId,
    'tiktok_bridge_collector',
    'TIKTOK_BRIDGE_NONCE',
    'BRIDGE',
    nonce,
    `Nonce used at ts=${timestamp}`,
    Math.floor(now / 1000)
  ).run();

  const changes = insertResult?.meta?.changes;
  if (typeof changes === 'number' && changes === 0) {
    return { ok: false, status: 401, code: 'BRIDGE_REPLAY', message: 'Nonce has already been used (replay attack rejected)' };
  }

  return { ok: true };
}

export function createTikTokInternalBridgeRoutes(deps: TikTokInternalBridgeRouteDeps) {
  const routes = new Hono<{ Bindings: CloudflareEnv }>();
  const service = resolveService(deps);
  const webhookService = resolveWebhookService(deps);

  // Dedicated collector-only catalog ingress. HMAC authenticates the provisioned collector,
  // not TikTok itself; the collector must observe the registry and page in the same authorized tab.
  const catalogService = new SkuMappingService();
  routes.post('/catalog-page', async c=>{
    c.header('Cache-Control','no-store');
    const reject=(code:string,message:string,status:400|401|403|404|409|413|503)=>
      c.json(createErrorResponse(code,message),status);
    const key=c.env.TIKTOK_CATALOG_BRIDGE_SECRET;
    if(!key||key.length<32||key===c.env.TIKTOK_BRIDGE_SECRET||key===deps.bridgeSecret)
      return reject('CATALOG_COLLECTOR_NOT_CONFIGURED','Dedicated catalog collector is not configured.',503);
    const timestamp=c.req.header('x-omihub-bridge-timestamp')??'';
    const nonce=c.req.header('x-omihub-bridge-nonce')??'';
    const signature=c.req.header('x-omihub-bridge-signature')??'';
    if(!/^[1-9][0-9]{0,11}$/.test(timestamp)||!Number.isSafeInteger(Number(timestamp))||
      !/^[a-f0-9]{32,64}$/.test(nonce)||! /^[a-f0-9]{64}$/.test(signature))
      return reject('CATALOG_COLLECTOR_AUTH_INVALID','Invalid collector authentication.',401);
    const maximum=1024*1024;
    if(Number(c.req.header('content-length')??0)>maximum)
      return reject('CATALOG_BODY_TOO_LARGE','Catalog page exceeds size limit.',413);
    // Bound the actual bytes, even when the caller omits Content-Length.
    let rawBody:string;
    try{
      const reader=c.req.raw.body?.getReader();
      if(!reader)return reject('CATALOG_BODY_INVALID','Catalog page body required.',400);
      const decoder=new TextDecoder('utf-8',{fatal:true});
      let size=0, text='';
      while(true){
        const chunk=await reader.read();
        if(chunk.done)break;
        size+=chunk.value.byteLength;
        if(size>maximum){await reader.cancel();return reject('CATALOG_BODY_TOO_LARGE','Catalog page exceeds size limit.',413);}
        text+=decoder.decode(chunk.value,{stream:true});
      }
      rawBody=text+decoder.decode();
    }catch{return reject('CATALOG_BODY_INVALID','Invalid catalog page body.',400);}
    const now=Date.now();
    if(!verifyBridgeSignature({secret:key,timestamp,nonce,signature,rawBody,now}).valid)
      return reject('CATALOG_COLLECTOR_AUTH_INVALID','Invalid or expired collector authentication.',401);
    let body:any;
    try{body=JSON.parse(rawBody);}catch{return reject('CATALOG_BODY_INVALID','Invalid catalog page body.',400);}
    const fields=['purpose','shopId','expectedRevision','restart','origin','endpoint','httpStatus','observedAt','seller','catalog'];
    const allowedCatalogEndpoints=[TIKTOK_SELLER_CATALOG_LIST,TIKTOK_SELLER_STOCK_SKU_LIST];
    if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!fields.includes(k))||
      body.purpose!=='TIKTOK_CATALOG_PAGE_V1'||body.origin!=='https://seller-vn.tiktok.com'||
      !allowedCatalogEndpoints.includes(body.endpoint)||body.httpStatus!==200||
      typeof body.shopId!=='string'||!/^\d{1,64}$/.test(body.shopId)||
      !Number.isSafeInteger(body.expectedRevision)||body.expectedRevision<0||body.expectedRevision>=Number.MAX_SAFE_INTEGER||
      (body.restart!==undefined&&typeof body.restart!=='boolean')||
      !Number.isSafeInteger(body.observedAt)||Math.abs(now-body.observedAt)>120000||
      containsForbiddenField(body)!==null||containsForbiddenProfileOverride(body)!==null)
      return reject('CATALOG_BODY_INVALID','Invalid catalog collector envelope.',400);
    const seller=body.seller;
    if(!seller||typeof seller!=='object'||Array.isArray(seller)||
      Object.keys(seller).some(k=>!['sellerId','region','isVisible'].includes(k))||
      seller.sellerId!==body.shopId||seller.region!=='VN'||seller.isVisible!==true)
      return reject('CATALOG_SELLER_MISMATCH','Collector seller identity does not match selected shop.',403);
    try{
      const db=c.env.DB;
      const checkpoint=await catalogService.getCatalogCheckpoint(db,{channel:'tiktok',shopId:body.shopId});
      if(checkpoint.revision!==body.expectedRevision||checkpoint.completed!==Boolean(body.restart))
        return reject('CATALOG_CHECKPOINT_CONFLICT','Reload catalog checkpoint before requesting the next page.',409);
      let page;
      const expectedPage=Number(checkpoint.nextCursor??'1');
      const sessionSellers=[{sellerId:seller.sellerId,region:'VN',shopName:null,isVisible:true}];
      try{
        if(body.endpoint===TIKTOK_SELLER_STOCK_SKU_LIST){
          const rawStockSize=body.catalog?.data?.size??body.catalog?.size;
          const expectedPageSize=rawStockSize===undefined?50:rawStockSize;
          page=parseSellerCenterStockSkuListPage(body.catalog,body.shopId,sessionSellers,expectedPage,expectedPageSize);
        }else{
          page=parseSellerCenterCatalogPage(body.catalog,body.shopId,sessionSellers,expectedPage);
        }
      }catch{return reject('CATALOG_PAGE_INVALID','Seller Center page is incomplete or does not match shop and checkpoint.',400);}
      // Authenticate the exact envelope first, then consume a scoped nonce with strict write readback.
      // A fresh signed retry may use a new nonce; the catalog revision CAS remains the final guard.
      const consumed=await db.prepare(`INSERT OR IGNORE INTO audit_logs(id,operator_id,action,target_type,target_id,description,created_at)
        VALUES(?,?,?,?,?,?,?)`).bind('tts_catalog_nonce_'+nonce,'tiktok_catalog_collector','TIKTOK_CATALOG_NONCE','BRIDGE',
        body.shopId,'Authenticated catalog page request',Math.floor(now/1000)).run();
      if(consumed.meta?.changes!==1)
        return reject('CATALOG_COLLECTOR_REPLAY','Catalog collector nonce was already used or could not be confirmed.',401);
      const saved=await catalogService.saveCatalogPage(db,page,{
        operationId:'catalog-page:'+String(checkpoint.revision+1),expectedRevision:checkpoint.revision,cursor:checkpoint.nextCursor,
      });
      let autoActivated: Awaited<ReturnType<typeof catalogService.autoActivateCatalogPageMappings>> | null = null;
      if (page.products.length > 0 && !saved.replayed) {
        try {
          autoActivated = await catalogService.autoActivateCatalogPageMappings(
            db,
            'tiktok',
            body.shopId,
            page.products,
            'tiktok_catalog_collector'
          );
        } catch {
          // Auto-activation is additive; never fail a committed catalog page save.
        }
      }
      return c.json(createSuccessResponse({...saved,autoActivated}));
    }catch(err){
      if(err instanceof RecipeValidationError)return reject(err.code,err.message,err.httpStatus);
      return reject('CATALOG_COLLECTOR_UNAVAILABLE','Catalog ingestion unavailable. Reload checkpoint before retrying.',503);
    }
  });

  // POST /heartbeat - collector heartbeat (HMAC verified, no JWT)
  routes.post('/heartbeat', async (c) => {
    const rawBody = await c.req.text();

    const timestamp = c.req.header('x-omihub-bridge-timestamp') || c.req.header('X-OmiHub-Bridge-Timestamp') || '';
    const nonce = c.req.header('x-omihub-bridge-nonce') || c.req.header('X-OmiHub-Bridge-Nonce') || '';
    const signature = c.req.header('x-omihub-bridge-signature') || c.req.header('X-OmiHub-Bridge-Signature') || '';

    const env = c.env;
    const secret = env?.TIKTOK_BRIDGE_SECRET ?? deps.bridgeSecret;
    const now = Date.now();

    const auth = await verifyAndConsumeNonce(env.DB, secret, timestamp, nonce, signature, rawBody, now);
    if (!auth.ok) {
      return c.json(createErrorResponse(auth.code, auth.message), auth.status as any);
    }

    let parsedBody: unknown;
    try { parsedBody = JSON.parse(rawBody); } catch {
      return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'Invalid JSON body'), 400);
    }

    // Strip any client-supplied collectorAuthenticated claim from untrusted JSON
    const body = stripUntrustedCollectorAuth(parsedBody) as Record<string, any>;

    const forbidden = containsForbiddenField(body);
    if (forbidden !== null) {
      return c.json(createErrorResponse('BRIDGE_FORBIDDEN_SECRET_FIELD', `Forbidden field '${forbidden}' in payload`), 400);
    }

    const override = rejectForbiddenProfileOverride(c, body);
    if (override) return override;

    const rawShopId = body?.shopId ?? body?.shop_id;
    if (!rawShopId || typeof rawShopId !== 'string') {
      return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'shopId is required'), 400);
    }

    let cleanShopId: string;
    try {
      cleanShopId = validateAndNormalizeShopId(rawShopId);
    } catch (err) {
      return c.json(createErrorResponse('INVALID_SHOP_ID', (err as Error).message), 400);
    }

    // Verify shop exists and has channel='tiktok'
    try {
      const shopRow = await (env.DB.prepare('SELECT channel FROM shops WHERE shop_id = ? LIMIT 1').bind(cleanShopId) as any).first<{ channel: string }>();
      if (!shopRow) return c.json(createErrorResponse(StandardErrorCodes.NOT_FOUND, `Shop '${cleanShopId}' not found`), 404);
      if (shopRow.channel !== 'tiktok') return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, `Shop '${cleanShopId}' is channel '${shopRow.channel}', not 'tiktok'`), 403);
    } catch (err) {
      return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, (err as Error).message), 500);
    }

    let verifiedProof: SellerIdentityProof | undefined;
    let resolvedSourceMode: string | undefined;
    if (body?.sellerCenterEndpointAttestation !== undefined && body?.sellerCenterEndpointAttestation !== null) {
      const attCheck = verifySellerCenterEndpointAttestation(
        body.sellerCenterEndpointAttestation,
        cleanShopId,
        now,
        OFFICIAL_SELLER_CENTER_ORIGINS,
      );
      if (!attCheck.ok) {
        return c.json(
          createErrorResponse(attCheck.code, attCheck.message),
          attCheck.code === 'SHOP_IDENTITY_MISMATCH' ? 403 : 400,
        );
      }
      const att = attCheck.attestation;
      const attNonceInsert = await env.DB.prepare(
        `INSERT OR IGNORE INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        `tts_attest_nonce_${att.nonce}`,
        'tiktok_bridge_collector',
        'TIKTOK_SELLER_CENTER_ATTEST_NONCE',
        'BRIDGE',
        cleanShopId,
        `Attested internal heartbeat nonce at ${att.verifiedAtEpochMs}`,
        Math.floor(now / 1000),
      ).run();
      const attChanges = (attNonceInsert as any)?.meta?.changes;
      if (typeof attChanges === 'number' && attChanges === 0) {
        return c.json(createErrorResponse('BRIDGE_REPLAY', 'Attestation nonce has already been consumed'), 401);
      }
      resolvedSourceMode = 'TIKTOK_SELLER_CENTER_PRIVATE_ENDPOINT';
      verifiedProof = {
        proofType: 'SELLER_CENTER_SESSION_VERIFIED',
        verifiedShopId: cleanShopId,
        verifiedSellerOrigin: att.verifiedSellerOrigin,
        maskedAccountIdentity: att.maskedAccountIdentity,
        verifiedAtEpochMs: att.verifiedAtEpochMs,
        proofDigest: att.proofDigest,
        collectorAuthenticated: true,
        vendorAttestedByServer: true,
      };
    } else if (body?.sellerVerificationProof !== undefined && body?.sellerVerificationProof !== null) {
      if (typeof body.sellerVerificationProof !== 'object' || Array.isArray(body.sellerVerificationProof)) {
        return c.json(createErrorResponse('INVALID_SELLER_VERIFICATION_PROOF', 'sellerVerificationProof must be a JSON object'), 400);
      }
      // Grant collectorAuthenticated ONLY after verifyAndConsumeNonce succeeded
      verifiedProof = {
        ...body.sellerVerificationProof,
        collectorAuthenticated: true,
      } as SellerIdentityProof;
    }

    try {
      const result = await service.recordHeartbeat(env.DB, cleanShopId, {
        ...(resolvedSourceMode ? { sourceMode: resolvedSourceMode } : {}),
        maskedAccountIdentity: verifiedProof?.maskedAccountIdentity ?? body?.maskedAccountIdentity,
        hostLabel: body?.hostLabel,
        now,
        ...(verifiedProof ? { sellerVerificationProof: verifiedProof } : {}),
      });
      return c.json(createSuccessResponse(result));
    } catch (err) {
      const e = err as any;
      if (
        e?.httpStatus === 403 ||
        e?.code === 'SHOP_IDENTITY_MISMATCH' ||
        e?.code === 'UNAUTHORIZED_SELLER_PROOF' ||
        e?.code === 'VENDOR_ATTESTATION_REQUIRED'
      ) {
        return c.json(createErrorResponse(e?.code || StandardErrorCodes.FORBIDDEN, e.message), 403);
      }
      if (
        e?.httpStatus === 400 ||
        e?.code === 'INVALID_SELLER_VERIFICATION_PROOF' ||
        e?.code === 'UNMASKED_IDENTITY' ||
        e?.code === 'INVALID_SHOP_ID' ||
        e?.message?.startsWith('UNMASKED_IDENTITY')
      ) {
        return c.json(createErrorResponse(e?.code || StandardErrorCodes.BAD_REQUEST, e.message), 400);
      }
      return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, e?.message ?? 'Internal error'), 500);
    }
  });

  // POST /snapshot - collector snapshot ingestion (HMAC verified, no JWT)
  routes.post('/snapshot', async (c) => {
    const rawBody = await c.req.text();

    const timestamp = c.req.header('x-omihub-bridge-timestamp') || c.req.header('X-OmiHub-Bridge-Timestamp') || '';
    const nonce = c.req.header('x-omihub-bridge-nonce') || c.req.header('X-OmiHub-Bridge-Nonce') || '';
    const signature = c.req.header('x-omihub-bridge-signature') || c.req.header('X-OmiHub-Bridge-Signature') || '';

    const env = c.env;
    const secret = env?.TIKTOK_BRIDGE_SECRET ?? deps.bridgeSecret;
    const now = Date.now();

    const auth = await verifyAndConsumeNonce(env.DB, secret, timestamp, nonce, signature, rawBody, now);
    if (!auth.ok) {
      return c.json(createErrorResponse(auth.code, auth.message), auth.status as any);
    }

    let parsedBody: unknown;
    try { parsedBody = JSON.parse(rawBody); } catch {
      return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'Invalid JSON body'), 400);
    }

    const body = stripUntrustedCollectorAuth(parsedBody) as Record<string, any>;

    const forbidden = containsForbiddenField(body);
    if (forbidden !== null) {
      return c.json(createErrorResponse('BRIDGE_FORBIDDEN_SECRET_FIELD', `Forbidden field '${forbidden}' in payload`), 400);
    }

    const override = rejectForbiddenProfileOverride(c, body);
    if (override) return override;

    const rawShopId = body?.shopId ?? body?.shop_id;
    if (!rawShopId || typeof rawShopId !== 'string') {
      return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'shopId is required'), 400);
    }

    let cleanShopId: string;
    try {
      cleanShopId = validateAndNormalizeShopId(rawShopId);
    } catch (err) {
      return c.json(createErrorResponse('INVALID_SHOP_ID', (err as Error).message), 400);
    }

    const declaredSourceShopId = body?.sourceShopId ?? body?.source_shop_id;
    if (declaredSourceShopId !== undefined && declaredSourceShopId !== null) {
      if (typeof declaredSourceShopId !== 'string' || declaredSourceShopId.trim() !== cleanShopId) {
        return c.json(
          createErrorResponse('SHOP_IDENTITY_MISMATCH', `sourceShopId '${String(declaredSourceShopId)}' does not match shopId '${cleanShopId}'`),
          403
        );
      }
    }

    const declaredVerifiedShopId = body?.verifiedShopId ?? body?.verified_shop_id;
    if (declaredVerifiedShopId !== undefined && declaredVerifiedShopId !== null) {
      if (typeof declaredVerifiedShopId !== 'string' || declaredVerifiedShopId.trim() !== cleanShopId) {
        return c.json(
          createErrorResponse('SHOP_IDENTITY_MISMATCH', `verifiedShopId '${String(declaredVerifiedShopId)}' does not match shopId '${cleanShopId}'`),
          403
        );
      }
    }

    try {
      const shopRow = await (env.DB.prepare('SELECT channel FROM shops WHERE shop_id = ? LIMIT 1').bind(cleanShopId) as any).first<{ channel: string }>();
      if (!shopRow) return c.json(createErrorResponse(StandardErrorCodes.NOT_FOUND, `Shop '${cleanShopId}' not found`), 404);
      if (shopRow.channel !== 'tiktok') return c.json(createErrorResponse(StandardErrorCodes.FORBIDDEN, `Shop '${cleanShopId}' is channel '${shopRow.channel}', not 'tiktok'`), 403);
    } catch (err) {
      return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, (err as Error).message), 500);
    }

    try {
      const orders = Array.isArray(body?.orders) ? body.orders : [];
      const bucket = env.BUCKET;
      const result = await service.ingestSnapshot(env.DB, bucket, cleanShopId, orders, webhookService, now);
      return c.json(createSuccessResponse(result));
    } catch (err) {
      const e = err as any;
      if (e?.httpStatus === 409 || e?.code === 'SESSION_REAUTH_REQUIRED' || e?.message?.startsWith('SESSION_REAUTH_REQUIRED')) {
        return c.json(createErrorResponse('SESSION_REAUTH_REQUIRED', e.message), 409);
      }
      if (e?.httpStatus === 403) {
        return c.json(createErrorResponse(e?.code || StandardErrorCodes.FORBIDDEN, e.message), 403);
      }
      if (e?.httpStatus === 404) {
        return c.json(createErrorResponse(e?.code || StandardErrorCodes.NOT_FOUND, e.message), 404);
      }
      if (e?.httpStatus === 400) {
        return c.json(createErrorResponse(e?.code || StandardErrorCodes.BAD_REQUEST, e.message), 400);
      }
      return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, e?.message ?? 'Internal error'), 500);
    }
  });

  // POST /finance - collector-submitted finance sync (HMAC authenticated, no staff JWT)
  routes.post('/finance', async (c) => {
    try {
      const rawBody = await c.req.text();
      const timestamp = c.req.header('x-omihub-bridge-timestamp') || c.req.header('X-OmiHub-Bridge-Timestamp') || '';
      const nonce = c.req.header('x-omihub-bridge-nonce') || c.req.header('X-OmiHub-Bridge-Nonce') || '';
      const signature = c.req.header('x-omihub-bridge-signature') || c.req.header('X-OmiHub-Bridge-Signature') || '';

      const env = c.env;
      const secret = env?.TIKTOK_BRIDGE_SECRET ?? deps.bridgeSecret;
      const now = Date.now();

      const auth = await verifyAndConsumeNonce(env.DB, secret, timestamp, nonce, signature, rawBody, now);
      if (!auth.ok) {
        return c.json(createErrorResponse(auth.code, auth.message), auth.status as any);
      }

      let parsedBody: any;
      try { parsedBody = JSON.parse(rawBody); } catch {
        return c.json(createErrorResponse(StandardErrorCodes.BAD_REQUEST, 'Invalid JSON body'), 400);
      }

      const forbidden = containsForbiddenField(parsedBody);
      if (forbidden !== null) {
        return c.json(createErrorResponse('BRIDGE_FORBIDDEN_SECRET_FIELD', `Forbidden field: '${forbidden}'`), 400);
      }

      let shopId: string;
      try {
        shopId = validateAndNormalizeShopId(parsedBody.shopId);
      } catch (shopErr: any) {
        return c.json(createErrorResponse('INVALID_SHOP_ID', shopErr?.message ?? 'Invalid shopId'), 400);
      }
      const db = env.DB;
      const analyticsSvc = deps.analyticsService ?? new AnalyticsService();

      const parsedTransactions = Array.isArray(parsedBody.parsedTransactions) ? parsedBody.parsedTransactions : [];
      const pendingEstimates = Array.isArray(parsedBody.pendingEstimates) ? parsedBody.pendingEstimates : [];
      const buyerObservations = Array.isArray(parsedBody.buyerObservations) ? parsedBody.buyerObservations : [];

      const result = await ingestTikTokFinanceBatch(db, analyticsSvc, shopId, parsedTransactions, buyerObservations, pendingEstimates);
      return c.json(createSuccessResponse(result));
    } catch (err: any) {
      if (err instanceof AnalyticsError) {
        return c.json(createErrorResponse(err.code, err.message), err.httpStatus as any);
      }
      return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, err?.message ?? 'Internal error'), 500);
    }
  });

  const remoteQueue = new TikTokRemoteQueueService();
  const AUTO_FINANCE_COOLDOWN_MS = D1_WRITE_BUDGET_POLICY.TIKTOK_AUTO_FINANCE_HEAD_COOLDOWN_MS;
  const AUTO_FINANCE_TARGETED_COOLDOWN_MS = D1_WRITE_BUDGET_POLICY.TIKTOK_AUTO_FINANCE_TARGETED_COOLDOWN_MS;
  const AUTO_ORDERS_COOLDOWN_MS = D1_WRITE_BUDGET_POLICY.TIKTOK_AUTO_ORDERS_COOLDOWN_MS;
  const AUTO_BACKFILL_COOLDOWN_MS = D1_WRITE_BUDGET_POLICY.TIKTOK_AUTO_BACKFILL_COOLDOWN_MS;
  const POLL_NONCE_TTL_MS = 10 * 60 * 1000;
  const MAX_POLL_NONCES = 5000;
  const pollNonceCache = new Map<string, number>();
  const lastAutoFinanceCheckByShop = new Map<string, number>();
  const lastAutoOrdersCheckByShop = new Map<string, number>();

  async function authenticateCatalogCollectorJson(
    c: any,
    maximumBytes: number,
    noncePrefix: string,
    nonceAction: string,
    authOpts?: { readonly replayMode?: 'db' | 'memory' }
  ): Promise<{ ok: true; body: Record<string, any>; now: number } | { ok: false; response: Response }> {
    const reject = (code: string, message: string, status: 400 | 401 | 403 | 404 | 409 | 413 | 503) =>
      c.json(createErrorResponse(code, message), status);
    const key = c.env.TIKTOK_CATALOG_BRIDGE_SECRET;
    if (!key || key.length < 32 || key === c.env.TIKTOK_BRIDGE_SECRET || key === deps.bridgeSecret) {
      return {
        ok: false,
        response: reject('CATALOG_COLLECTOR_NOT_CONFIGURED', 'Dedicated catalog collector is not configured.', 503),
      };
    }
    const timestamp = c.req.header('x-omihub-bridge-timestamp') ?? '';
    const nonce = c.req.header('x-omihub-bridge-nonce') ?? '';
    const signature = c.req.header('x-omihub-bridge-signature') ?? '';
    if (
      !/^[1-9][0-9]{0,11}$/.test(timestamp) ||
      !Number.isSafeInteger(Number(timestamp)) ||
      !/^[a-f0-9]{32,64}$/.test(nonce) ||
      !/^[a-f0-9]{64}$/.test(signature)
    ) {
      return { ok: false, response: reject('CATALOG_COLLECTOR_AUTH_INVALID', 'Invalid collector authentication.', 401) };
    }
    if (Number(c.req.header('content-length') ?? 0) > maximumBytes) {
      return { ok: false, response: reject('CATALOG_BODY_TOO_LARGE', 'Request body exceeds size limit.', 413) };
    }
    let rawBody: string;
    try {
      const reader = c.req.raw.body?.getReader();
      if (!reader) return { ok: false, response: reject('CATALOG_BODY_INVALID', 'Request body required.', 400) };
      const decoder = new TextDecoder('utf-8', { fatal: true });
      let size = 0;
      let text = '';
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > maximumBytes) {
          await reader.cancel();
          return { ok: false, response: reject('CATALOG_BODY_TOO_LARGE', 'Request body exceeds size limit.', 413) };
        }
        text += decoder.decode(chunk.value, { stream: true });
      }
      rawBody = text + decoder.decode();
    } catch {
      return { ok: false, response: reject('CATALOG_BODY_INVALID', 'Invalid JSON body.', 400) };
    }
    const now = Date.now();
    if (!verifyBridgeSignature({ secret: key, timestamp, nonce, signature, rawBody, now }).valid) {
      return {
        ok: false,
        response: reject('CATALOG_COLLECTOR_AUTH_INVALID', 'Invalid or expired collector authentication.', 401),
      };
    }
    let parsed: any;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      return { ok: false, response: reject('CATALOG_BODY_INVALID', 'Invalid JSON body.', 400) };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, response: reject('CATALOG_BODY_INVALID', 'Payload must be a JSON object.', 400) };
    }
    const stripped = stripUntrustedCollectorAuth(parsed) as Record<string, any>;
    const forbidden = containsForbiddenField(stripped);
    if (forbidden !== null) {
      return {
        ok: false,
        response: reject('BRIDGE_FORBIDDEN_SECRET_FIELD', `Forbidden field '${forbidden}' in payload.`, 400),
      };
    }
    if (containsForbiddenProfileOverride(stripped) !== null) {
      return {
        ok: false,
        response: reject('BRIDGE_FORBIDDEN_PROFILE_OVERRIDE', 'Profile path override is forbidden.', 400),
      };
    }
    let shopId: string;
    try {
      shopId = validateAndNormalizeShopId(stripped.shopId ?? stripped.shop_id);
    } catch (err: any) {
      return {
        ok: false,
        response: reject('INVALID_SHOP_ID', err?.message ?? 'Invalid shopId.', 400),
      };
    }
    const shopRow = await (
      c.env.DB.prepare('SELECT channel FROM shops WHERE shop_id = ? LIMIT 1').bind(shopId) as any
    ).first<{ channel: string } | null>();
    if (!shopRow) {
      return { ok: false, response: reject('NOT_FOUND', `Shop '${shopId}' not found.`, 404) };
    }
    if (shopRow.channel !== 'tiktok') {
      return {
        ok: false,
        response: reject('FORBIDDEN', `Shop '${shopId}' is channel '${shopRow.channel}', not 'tiktok'.`, 403),
      };
    }
    const nonceKey = `${noncePrefix}${nonce}`;
    if (authOpts?.replayMode === 'memory') {
      if (pollNonceCache.size >= MAX_POLL_NONCES) {
        for (const [k, exp] of pollNonceCache.entries()) {
          if (exp <= now || pollNonceCache.size >= MAX_POLL_NONCES) {
            pollNonceCache.delete(k);
          } else {
            break;
          }
        }
      }
      const existingExp = pollNonceCache.get(nonceKey);
      if (existingExp !== undefined && existingExp > now) {
        return {
          ok: false,
          response: reject('CATALOG_COLLECTOR_REPLAY', 'Collector nonce was already used or could not be confirmed.', 401),
        };
      }
      pollNonceCache.set(nonceKey, now + POLL_NONCE_TTL_MS);
    } else {
      const nonceInsert = await c.env.DB.prepare(
        `INSERT OR IGNORE INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        nonceKey,
        'tiktok_catalog_collector',
        nonceAction,
        'BRIDGE',
        shopId,
        'Authenticated collector command request',
        Math.floor(now / 1000)
      ).run();
      if ((nonceInsert as any)?.meta?.changes !== 1) {
        return {
          ok: false,
          response: reject('CATALOG_COLLECTOR_REPLAY', 'Collector nonce was already used or could not be confirmed.', 401),
        };
      }
    }
    return { ok: true, body: { ...stripped, shopId }, now };
  }

  async function applyVerifiedAttestationHeartbeat(
    db: any,
    cleanShopId: string,
    attRaw: unknown,
    hostLabel: string,
    now: number
  ): Promise<{ ok: true } | { ok: false; code: string; message: string; status: 400 | 401 | 403 }> {
    const attCheck = verifySellerCenterEndpointAttestation(attRaw, cleanShopId, now, OFFICIAL_SELLER_CENTER_ORIGINS);
    if (!attCheck.ok) {
      return {
        ok: false,
        code: attCheck.code,
        message: attCheck.message,
        status: attCheck.code === 'SHOP_IDENTITY_MISMATCH' ? 403 : 400,
      };
    }
    const att = attCheck.attestation;
    const attInsert = await db.prepare(
      `INSERT OR IGNORE INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      `tts_attest_nonce_${att.nonce}`,
      'tiktok_catalog_collector',
      'TIKTOK_SELLER_CENTER_ATTEST_NONCE',
      'BRIDGE',
      cleanShopId,
      `Attested collector command poll nonce at ${att.verifiedAtEpochMs}`,
      Math.floor(now / 1000)
    ).run();
    if ((attInsert as any)?.meta?.changes !== 1) {
      return { ok: false, code: 'BRIDGE_REPLAY', message: 'Attestation nonce has already been consumed.', status: 401 };
    }
    await service.recordHeartbeat(db, cleanShopId, {
      sourceMode: 'TIKTOK_SELLER_CENTER_PRIVATE_ENDPOINT',
      maskedAccountIdentity: att.maskedAccountIdentity,
      hostLabel,
      now,
      allowStickyBlockRecovery: true,
      sellerVerificationProof: {
        proofType: 'SELLER_CENTER_SESSION_VERIFIED',
        verifiedShopId: cleanShopId,
        verifiedSellerOrigin: att.verifiedSellerOrigin,
        maskedAccountIdentity: att.maskedAccountIdentity,
        verifiedAtEpochMs: att.verifiedAtEpochMs,
        proofDigest: att.proofDigest,
        collectorAuthenticated: true,
        vendorAttestedByServer: true,
      },
    });
    return { ok: true };
  }

  // POST /commands/poll - authenticated PC bridge poll + optional Seller Center attestation + claim next command
  routes.post('/commands/poll', async (c) => {
    c.header('Cache-Control', 'no-store');
    try {
      const auth = await authenticateCatalogCollectorJson(c, 128 * 1024, 'tts_cmd_nonce_', 'TIKTOK_COMMAND_POLL', {
        replayMode: 'memory',
      });
      if (!auth.ok) return auth.response;

      const { body, now } = auth;
      const cleanShopId = body.shopId as string;
      const db = c.env.DB;
      const hostLabel =
        typeof body.hostLabel === 'string' && body.hostLabel.trim()
          ? body.hostLabel.trim().slice(0, 80)
          : 'OWNER_LOCAL_CHROME_BRIDGE';

      if (body.sellerCenterEndpointAttestation !== undefined && body.sellerCenterEndpointAttestation !== null) {
        const attRes = await applyVerifiedAttestationHeartbeat(
          db,
          cleanShopId,
          body.sellerCenterEndpointAttestation,
          hostLabel,
          now
        );
        if (!attRes.ok) {
          return c.json(createErrorResponse(attRes.code, attRes.message), attRes.status);
        }
      } else if (body.sessionState === 'WAITING_USER_LOGIN' || body.sessionState === 'CAPTCHA_REQUIRED') {
        const currentStatus = await service.getStatus(db, cleanShopId, now);
        if (body.sessionState === 'CAPTCHA_REQUIRED') {
          if (currentStatus?.effectiveStatus !== 'REAUTH_REQUIRED' || !currentStatus.lastError?.includes('CAPTCHA')) {
            await service.markSessionBlocked(db, cleanShopId, {
              reason: 'CAPTCHA_REQUIRED',
              hostLabel,
              now,
            });
          }
        } else {
          const heartbeatAge = currentStatus?.lastHeartbeatAt ? now - currentStatus.lastHeartbeatAt : Number.POSITIVE_INFINITY;
          if (!currentStatus || heartbeatAge >= 240_000) {
            await service.recordHeartbeat(db, cleanShopId, {
              sourceMode: 'TIKTOK_SELLER_CENTER_PRIVATE_ENDPOINT',
              hostLabel,
              now,
            });
          }
        }
      }

      let command = await remoteQueue.claimNextCommand(db, cleanShopId, hostLabel, now);
      let catalogCheckpoint: Awaited<ReturnType<typeof catalogService.getCatalogCheckpoint>> | null = null;
      if (command?.type === 'SYNC_CATALOG') {
        try {
          catalogCheckpoint = await catalogService.getCatalogCheckpoint(db, { channel: 'tiktok', shopId: cleanShopId });
        } catch {
          catalogCheckpoint = null;
        }
      }
      const sessionStatus = await service.getStatus(db, cleanShopId, now);
      const canAutoPollEnqueue =
        sessionStatus?.storedStatus === 'CONNECTED_VERIFIED' &&
        (sessionStatus.effectiveStatus === 'CONNECTED_VERIFIED' ||
          sessionStatus.effectiveStatus === 'SYNC_STALE' ||
          sessionStatus.effectiveStatus === 'PAUSED_PC_OFFLINE');

      if (!command && body.enableAutoOrders === true && canAutoPollEnqueue) {
        const lastMemOrdAt = lastAutoOrdersCheckByShop.get(cleanShopId) ?? 0;
        let headDue = now - lastMemOrdAt >= AUTO_ORDERS_COOLDOWN_MS;
        let quotaStatusCache: Awaited<ReturnType<typeof resolveQuotaStatus>> | null = null;
        const getQuota = async () => {
          if (!quotaStatusCache) {
            quotaStatusCache = await resolveQuotaStatus(c.env ?? {});
          }
          return quotaStatusCache;
        };

        if (headDue) {
          const quotaStatus = await getQuota();
          if (canExecuteWriteClass(quotaStatus, 'P1_OPERATIONAL_SYNC')) {
            const autoOrdKey = `tiktok_auto_orders_last::${cleanShopId}`;
            let lastDbOrdAt = 0;
            try {
              const row = await db
                .prepare('SELECT value FROM system_auth_settings WHERE key = ? LIMIT 1')
                .bind(autoOrdKey)
                .first<{ value?: string }>();
              lastDbOrdAt = Number(row?.value ?? 0) || 0;
            } catch {
              lastDbOrdAt = 0;
            }
            if (now - lastDbOrdAt >= AUTO_ORDERS_COOLDOWN_MS) {
              lastAutoOrdersCheckByShop.set(cleanShopId, now);
              try {
                await db
                  .prepare(
                    `INSERT INTO system_auth_settings (key, value, updated_at)
                     VALUES (?, ?, ?)
                     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at;`
                  )
                  .bind(autoOrdKey, String(now), now)
                  .run();
                await remoteQueue.enqueueCommand(db, {
                  shopId: cleanShopId,
                  type: 'SYNC_ORDERS',
                  mode: 'HEAD',
                  requestedBy: 'system_auto_orders',
                  requestedFrom: 'auto_poller',
                  startOffset: 0,
                  maxPages: 2,
                  limit: 40,
                  now,
                });
                command = await remoteQueue.claimNextCommand(db, cleanShopId, hostLabel, now);
              } catch {
                // Non-fatal: active command conflicts or transient D1 issues must not break /commands/poll
              }
            } else {
              lastAutoOrdersCheckByShop.set(cleanShopId, lastDbOrdAt);
              headDue = false;
            }
          }
        }

        // Historical/gap order backfill runs safely between head syncs while D1 quota is safe (< 60%)
        if (!command && !headDue) {
          const orderSyncState = await loadTikTokOrderSyncState(db, cleanShopId).catch(() => null);
          if (
            orderSyncState &&
            !orderSyncState.backfillComplete &&
            now - orderSyncState.lastBackfillSyncAt >= AUTO_BACKFILL_COOLDOWN_MS
          ) {
            const quotaStatus = await getQuota();
            if (isD1QuotaSafeForBackgroundSync(quotaStatus)) {
              try {
                await remoteQueue.enqueueCommand(db, {
                  shopId: cleanShopId,
                  type: 'SYNC_ORDERS',
                  mode: 'BACKFILL',
                  requestedBy: 'system_auto_orders_backfill',
                  requestedFrom: 'auto_poller',
                  startOffset: Math.max(0, orderSyncState.backfillOffset),
                  maxPages: D1_WRITE_BUDGET_POLICY.TIKTOK_AUTO_BACKFILL_MAX_PAGES,
                  limit: D1_WRITE_BUDGET_POLICY.TIKTOK_AUTO_BACKFILL_LIMIT,
                  now,
                });
                command = await remoteQueue.claimNextCommand(db, cleanShopId, hostLabel, now);
              } catch {
                // Non-fatal: transient conflict/D1 failure leaves backfill state intact for next tick
              }
            }
          }
        }
      }

      if (!command && body.enableAutoFinance === true && canAutoPollEnqueue) {
        const lastMemAt = lastAutoFinanceCheckByShop.get(cleanShopId) ?? 0;
        if (now - lastMemAt >= AUTO_FINANCE_TARGETED_COOLDOWN_MS) {
          const quotaStatus = await resolveQuotaStatus(c.env ?? {});
          if (canExecuteWriteClass(quotaStatus, 'P2_BACKGROUND_ENRICHMENT')) {
            const missingSelection = await selectMissingTikTokFinanceOrderSns(db, cleanShopId, { limit: 15, now }).catch(() => null);
            const targetOrderSns = missingSelection?.targetOrderSns ?? [];
            const isTargeted = targetOrderSns.length > 0;
            const finCooldownMs = isTargeted ? AUTO_FINANCE_TARGETED_COOLDOWN_MS : AUTO_FINANCE_COOLDOWN_MS;

            if (now - lastMemAt >= finCooldownMs) {
              const autoFinKey = `tiktok_auto_finance_last::${cleanShopId}`;
              let lastDbAt = 0;
              try {
                const row = await db
                  .prepare('SELECT value FROM system_auth_settings WHERE key = ? LIMIT 1')
                  .bind(autoFinKey)
                  .first<{ value?: string }>();
                lastDbAt = Number(row?.value ?? 0) || 0;
              } catch {
                lastDbAt = 0;
              }
              if (now - lastDbAt >= finCooldownMs) {
                lastAutoFinanceCheckByShop.set(cleanShopId, now);
                try {
                  await db
                    .prepare(
                      `INSERT INTO system_auth_settings (key, value, updated_at)
                       VALUES (?, ?, ?)
                       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at;`
                    )
                    .bind(autoFinKey, String(now), now)
                    .run();
                  await remoteQueue.enqueueCommand(db, {
                    shopId: cleanShopId,
                    type: 'SYNC_FINANCE',
                    mode: isTargeted ? 'TARGETED' : 'HEAD',
                    requestedBy: isTargeted ? 'system_auto_finance_targeted' : 'system_auto_finance',
                    requestedFrom: 'auto_poller',
                    limit: isTargeted ? targetOrderSns.length : 20,
                    ...(isTargeted ? { targetOrderSns } : {}),
                    now,
                  });
                  command = await remoteQueue.claimNextCommand(db, cleanShopId, hostLabel, now);
                } catch {
                  // Non-fatal: active command conflicts or transient D1 issues must not break /commands/poll
                }
              } else {
                lastAutoFinanceCheckByShop.set(cleanShopId, lastDbAt);
              }
            }
          }
        }
      }

      return c.json(
        createSuccessResponse({
          shopId: cleanShopId,
          command,
          catalogCheckpoint,
          sessionStatus,
          serverTime: now,
        })
      );
    } catch (err: any) {
      const code = err?.code || StandardErrorCodes.INTERNAL_ERROR;
      const status = err?.httpStatus === 400 || err?.httpStatus === 403 || err?.httpStatus === 404 || err?.httpStatus === 409 ? err.httpStatus : 500;
      return c.json(createErrorResponse(code, err?.message ?? 'Command poll failed.'), status);
    }
  });

  // POST /commands/complete - authenticated PC bridge reports command completion/failure
  routes.post('/commands/complete', async (c) => {
    c.header('Cache-Control', 'no-store');
    try {
      const auth = await authenticateCatalogCollectorJson(c, 256 * 1024, 'tts_cmd_nonce_', 'TIKTOK_COMMAND_COMPLETE');
      if (!auth.ok) return auth.response;

      const { body, now } = auth;
      const cleanShopId = body.shopId as string;
      const db = c.env.DB;
      const commandId = typeof body.commandId === 'string' ? body.commandId.trim() : '';
      const statusRaw = typeof body.status === 'string' ? body.status.trim().toUpperCase() : '';
      if (statusRaw !== 'COMPLETED' && statusRaw !== 'FAILED' && statusRaw !== 'REAUTH_REQUIRED') {
        return c.json(createErrorResponse('INVALID_COMMAND_STATUS', 'status must be COMPLETED, FAILED, or REAUTH_REQUIRED.'), 400);
      }
      const hostLabel =
        typeof body.hostLabel === 'string' && body.hostLabel.trim()
          ? body.hostLabel.trim().slice(0, 80)
          : 'OWNER_LOCAL_CHROME_BRIDGE';

      const hasAttestation =
        statusRaw === 'COMPLETED' &&
        body.sellerCenterEndpointAttestation !== undefined &&
        body.sellerCenterEndpointAttestation !== null;
      if (hasAttestation) {
        // Validate attestation structure/origin/identity read-only BEFORE completing or touching nonce/session state.
        const attPreCheck = verifySellerCenterEndpointAttestation(
          body.sellerCenterEndpointAttestation,
          cleanShopId,
          now,
          OFFICIAL_SELLER_CENTER_ORIGINS
        );
        if (!attPreCheck.ok) {
          return c.json(
            createErrorResponse(attPreCheck.code, attPreCheck.message),
            attPreCheck.code === 'SHOP_IDENTITY_MISMATCH' ? 403 : 400
          );
        }
      }

      // Transition RUNNING -> terminal FIRST so 404/409/already-expired commands never mutate session or consume nonces.
      const completed = await remoteQueue.completeCommand(db, {
        shopId: cleanShopId,
        commandId,
        status: statusRaw,
        result: body.result ?? null,
        errorCode: typeof body.errorCode === 'string' ? body.errorCode : null,
        errorMessage: typeof body.errorMessage === 'string' ? body.errorMessage : null,
        now,
      });

      const transitionedNow = completed.completedAt === now && completed.status === statusRaw;

      if (transitionedNow && hasAttestation) {
        const attRes = await applyVerifiedAttestationHeartbeat(
          db,
          cleanShopId,
          body.sellerCenterEndpointAttestation,
          hostLabel,
          now
        );
        if (!attRes.ok) {
          return c.json(createErrorResponse(attRes.code, attRes.message), attRes.status);
        }
      }

      if (transitionedNow && statusRaw === 'REAUTH_REQUIRED') {
        const rawCode = String(completed.errorCode || '').toUpperCase();
        const blockedReason =
          rawCode === 'CAPTCHA_REQUIRED'
            ? 'CAPTCHA_REQUIRED'
            : rawCode === 'LOGIN_REDIRECT'
              ? 'LOGIN_REDIRECT'
              : rawCode === 'SHOP_IDENTITY_MISMATCH'
                ? 'SHOP_IDENTITY_MISMATCH'
                : rawCode === 'SESSION_EXPIRED'
                  ? 'SESSION_EXPIRED'
                  : 'SELLER_VERIFICATION_FAILED';
        await service.markSessionBlocked(db, cleanShopId, {
          reason: blockedReason,
          hostLabel,
          now,
        });
      }

      return c.json(createSuccessResponse({ command: completed }));
    } catch (err: any) {
      const code = err?.code || StandardErrorCodes.INTERNAL_ERROR;
      const status = err?.httpStatus === 400 || err?.httpStatus === 403 || err?.httpStatus === 404 || err?.httpStatus === 409 ? err.httpStatus : 500;
      return c.json(createErrorResponse(code, err?.message ?? 'Command completion failed.'), status);
    }
  });

  // POST /finance-batch - authenticated collector finance batch bound to an active RUNNING SYNC_FINANCE command
  routes.post('/finance-batch', async (c) => {
    c.header('Cache-Control', 'no-store');
    try {
      const auth = await authenticateCatalogCollectorJson(c, 512 * 1024, 'tts_fin_col_nonce_', 'TIKTOK_FINANCE_COLLECTOR_SYNC');
      if (!auth.ok) return auth.response;

      const { body, now } = auth;
      const cleanShopId = body.shopId as string;
      const db = c.env.DB;
      const commandId = typeof body.commandId === 'string' ? body.commandId.trim() : '';
      if (!commandId) {
        return c.json(
          createErrorResponse('COMMAND_NOT_RUNNING', 'Active RUNNING SYNC_FINANCE commandId is required.'),
          409
        );
      }

      const activeCmd = await remoteQueue.getCommand(db, cleanShopId, commandId, now).catch((err: any) => {
        if (err?.code === 'INVALID_COMMAND_ID') return null;
        throw err;
      });
      if (!activeCmd || activeCmd.type !== 'SYNC_FINANCE' || activeCmd.status !== 'RUNNING') {
        return c.json(
          createErrorResponse('COMMAND_NOT_RUNNING', `Command '${commandId}' is not an active RUNNING SYNC_FINANCE command.`),
          409
        );
      }

      const analyticsSvc = deps.analyticsService ?? new AnalyticsService();
      const parsedTransactions = Array.isArray(body.parsedTransactions) ? body.parsedTransactions : [];
      const pendingEstimates = Array.isArray(body.pendingEstimates) ? body.pendingEstimates : [];
      const buyerObservations = Array.isArray(body.buyerObservations) ? body.buyerObservations : [];

      const result = await ingestTikTokFinanceBatch(
        db,
        analyticsSvc,
        cleanShopId,
        parsedTransactions,
        buyerObservations,
        pendingEstimates
      );
      const missingOrderSnSet = new Set(
        result.blockers.filter((b) => b.code === 'ORDER_NOT_FOUND' && b.orderSn).map((b) => String(b.orderSn))
      );
      const settledOrderSns = parsedTransactions
        .filter((tx: any) => tx?.settlementStatus === 2 && tx?.settlementAmountVnd !== null && tx?.settlementAmountVnd !== undefined)
        .map((tx: any) => String(tx?.orderSn || '').trim())
        .filter((sn: string) => sn && !missingOrderSnSet.has(sn));
      const unsettledOrderSns = Array.isArray(body.unsettledOrderSns)
        ? body.unsettledOrderSns
            .map((s: any) => String(s || '').trim())
            .filter(Boolean)
            .slice(0, 25)
        : [];
      if (settledOrderSns.length > 0 || unsettledOrderSns.length > 0) {
        await recordTikTokFinanceReconcileOutcome(db, cleanShopId, {
          settledOrderSns,
          unsettledOrderSns,
          now,
        }).catch(() => {});
      }
      if (result.syncedCount > 0 || result.estimatedSyncedCount > 0 || result.replayedCount > 0) {
        try {
          await db
            .prepare(
              `INSERT INTO system_auth_settings (key, value, updated_at)
               VALUES ('finance_auto_sync_last', ?, ?)
               ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at;`
            )
            .bind(String(now), now)
            .run();
        } catch {
          // Minimal test fixtures may omit system_auth_settings
        }
      }
      return c.json(createSuccessResponse(result));
    } catch (err: any) {
      if (err instanceof AnalyticsError) {
        return c.json(createErrorResponse(err.code, err.message), err.httpStatus as any);
      }
      return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, err?.message ?? 'Internal error'), 500);
    }
  });

  // POST /orders-batch - authenticated collector Seller Center order + logistics batch bound to an active RUNNING SYNC_ORDERS command
  routes.post('/orders-batch', async (c) => {
    c.header('Cache-Control', 'no-store');
    try {
      const auth = await authenticateCatalogCollectorJson(c, 512 * 1024, 'tts_ord_col_nonce_', 'TIKTOK_ORDERS_COLLECTOR_SYNC');
      if (!auth.ok) return auth.response;

      const { body, now } = auth;
      const cleanShopId = body.shopId as string;
      const db = c.env.DB;
      const commandId = typeof body.commandId === 'string' ? body.commandId.trim() : '';
      if (!commandId) {
        return c.json(
          createErrorResponse('COMMAND_NOT_RUNNING', 'Active RUNNING SYNC_ORDERS commandId is required.'),
          409
        );
      }

      const activeCmd = await remoteQueue.getCommand(db, cleanShopId, commandId, now).catch((err: any) => {
        if (err?.code === 'INVALID_COMMAND_ID') return null;
        throw err;
      });
      if (!activeCmd || activeCmd.type !== 'SYNC_ORDERS' || activeCmd.status !== 'RUNNING') {
        return c.json(
          createErrorResponse('COMMAND_NOT_RUNNING', `Command '${commandId}' is not an active RUNNING SYNC_ORDERS command.`),
          409
        );
      }

      if (body.providerLabel !== undefined && body.providerLabel !== TIKTOK_SELLER_CENTER_PROVIDER_LABEL) {
        return c.json(
          createErrorResponse('FORBIDDEN_TIKTOK_PROVIDER', 'Only verified TikTok Seller Center private endpoint snapshots are permitted.'),
          403
        );
      }

      const attCheck = verifySellerCenterEndpointAttestation(
        body.sellerCenterEndpointAttestation,
        cleanShopId,
        now,
        OFFICIAL_SELLER_CENTER_ORIGINS
      );
      if (!attCheck.ok) {
        return c.json(
          createErrorResponse(attCheck.code, attCheck.message),
          attCheck.code === 'SHOP_IDENTITY_MISMATCH' ? 403 : 400
        );
      }
      const att = attCheck.attestation;

      const rawPage = body.rawPage as any;
      if (!rawPage || typeof rawPage !== 'object' || !Array.isArray(rawPage.orders)) {
        return c.json(
          createErrorResponse('INVALID_SELLER_ORDER_PAGE', 'Valid SellerCenterOrderPage rawPage payload is required.'),
          400
        );
      }
      if (rawPage.orders.length > SELLER_CENTER_SYNC_BATCH_CAP) {
        return c.json(
          createErrorResponse('BATCH_SIZE_EXCEEDED', `Seller Center sync batch cannot exceed ${SELLER_CENTER_SYNC_BATCH_CAP} orders per request.`),
          400
        );
      }
      const pageVerifiedCount = rawPage.orders.reduce(
        (n: number, o: any) =>
          n +
          (o && typeof o === 'object' && Array.isArray(o.lineStatuses) && resolveVerifiedSellerCenterOmsStatus(o).verified
            ? 1
            : 0),
        0
      );
      if (
        rawPage.sellerId !== att.verifiedShopId ||
        rawPage.pageCount !== att.pageCount ||
        rawPage.totalCount !== att.totalCount ||
        rawPage.orders.length !== att.pageCount ||
        Boolean(rawPage.hasMore) !== att.hasMore ||
        pageVerifiedCount !== att.verifiedStatusCount
      ) {
        return c.json(
          createErrorResponse('ATTESTATION_PAGE_MISMATCH', 'SellerCenterOrderPage metadata does not match verified endpoint attestation.'),
          400
        );
      }

      const attNonceInsert = await db.prepare(
        `INSERT OR IGNORE INTO audit_logs (id, operator_id, action, target_type, target_id, description, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        `tts_attest_nonce_${att.nonce}`,
        'tiktok_catalog_collector',
        'TIKTOK_ORDERS_BATCH_ATTEST_NONCE',
        'BRIDGE',
        cleanShopId,
        `Attested orders batch nonce at ${att.verifiedAtEpochMs}`,
        Math.floor(now / 1000)
      ).run();
      if ((attNonceInsert as any)?.meta?.changes !== 1) {
        return c.json(
          createErrorResponse('ATTESTATION_NONCE_REPLAYED', 'Seller Center endpoint attestation nonce has already been consumed.'),
          409
        );
      }

      const mapped = mapSellerCenterPageToVerifiedCoreOrders(rawPage as SellerCenterOrderPage, cleanShopId);
      const ingestResult =
        mapped.verifiedOrders.length > 0
          ? await service.ingestSnapshot(
              db,
              c.env.BUCKET,
              cleanShopId,
              mapped.verifiedOrders,
              webhookService,
              now,
              { allowSessionVerification: true }
            )
          : { success: true, ingested: 0, duplicate: 0, skipped: 0, rejected: 0, errors: [] };

      if (ingestResult.ingested > 0) {
        invalidateOrderReadCache(db, cleanShopId);
      }

      const batchMode =
        body.mode === 'BACKFILL' || activeCmd.mode === 'BACKFILL'
          ? 'BACKFILL'
          : 'HEAD';
      const batchStartOffset =
        Number.isInteger(Number(body.startOffset)) && Number(body.startOffset) >= 0
          ? Math.trunc(Number(body.startOffset))
          : Number.isInteger(Number(activeCmd.startOffset)) && Number(activeCmd.startOffset) >= 0
            ? Math.trunc(Number(activeCmd.startOffset))
            : 0;
      await recordTikTokOrderBatchProgress(db, cleanShopId, {
        mode: batchMode,
        startOffset: batchStartOffset,
        fetchedCount: rawPage.orders.length,
        ingestedCount: Number((ingestResult as any)?.ingested ?? 0),
        hasMore: Boolean(rawPage.hasMore),
        sellerReportedTotalCount: Number(rawPage.totalCount ?? 0),
        blockedOrders: mapped.blockedOrders,
        now,
      }).catch(() => {});

      let timelinesRefreshedCount = 0;
      let timelinesUpdatedCount = 0;
      const rawLogistics = Array.isArray(body.rawSellerCenterLogisticDetails)
        ? body.rawSellerCenterLogisticDetails.slice(0, 10)
        : [];
      const observedOrderSns = Array.from(
        new Set(
          rawLogistics
            .filter((d: any) => d && typeof d === 'object' && d.observed !== false && d.payload !== null && d.payload !== undefined)
            .map((d: any) => String(d.mainOrderId ?? d.orderSn ?? d.main_order_id ?? '').trim())
            .filter(Boolean)
        )
      ).slice(0, 10);
      if (observedOrderSns.length > 0) {
        try {
          const timelineSvc = deps.orderLogisticsTimelineService ?? new OrderLogisticsTimelineService();
          const tlRes = await timelineSvc.reconcileTimelines(db, {
            shopId: cleanShopId,
            channel: 'tiktok',
            orderSns: observedOrderSns,
            dryRun: false,
            forceRefresh: true,
            limit: observedOrderSns.length,
            sellerCenterAttestation: att,
            rawSellerCenterLogisticDetails: rawLogistics,
            sellerCenterProviderLabel: TIKTOK_SELLER_CENTER_PROVIDER_LABEL,
            nowMs: now,
          });
          timelinesRefreshedCount = Number(tlRes.refreshedCount || 0);
          timelinesUpdatedCount = Number(tlRes.updatedCount || 0);
          if (timelinesUpdatedCount > 0) {
            invalidateOrderReadCache(db, cleanShopId);
          }
        } catch (tlErr: any) {
          if (tlErr instanceof OrderLogisticsTimelineError && tlErr.code === 'INVALID_TIKTOK_ATTESTATION') {
            throw tlErr;
          }
          // Non-fatal if migration 0012 is pending or one detail lookup had transient parse failure
        }
      }

      return c.json(
        createSuccessResponse({
          ok: true,
          shopId: cleanShopId,
          commandId,
          verifiedOrdersCount: mapped.verifiedOrders.length,
          blockedOrdersCount: mapped.blockedOrders.length,
          syncedOrdersCount: ingestResult.ingested,
          skippedUnchangedCount: ingestResult.duplicate,
          timelinesRefreshedCount,
          timelinesUpdatedCount,
        })
      );
    } catch (err: any) {
      if (err instanceof OrderLogisticsTimelineError) {
        return c.json(createErrorResponse(err.code, err.message), err.httpStatus as any);
      }
      return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, err?.message ?? 'Internal error'), 500);
    }
  });

  // POST /labels-batch - store verified official TikTok Seller Center PDF A6 labels in R2
  routes.post('/labels-batch', async (c) => {
    c.header('Cache-Control', 'no-store');
    try {
      const auth = await authenticateCatalogCollectorJson(c, 10 * 1024 * 1024, 'tts_lbl_nonce_', 'TIKTOK_LABELS_BATCH');
      if (!auth.ok) return auth.response;
      const { body, now } = auth;
      const cleanShopId = body.shopId as string;
      const db = c.env.DB;
      const bucket = c.env.BUCKET;

      const rawLabels = Array.isArray(body.labels) ? body.labels : [];
      if (rawLabels.length === 0) {
        return c.json(createSuccessResponse({ ok: true, shopId: cleanShopId, savedCount: 0, rejectedCount: 0, results: [] }));
      }
      if (rawLabels.length > 20) {
        return c.json(createErrorResponse('LABELS_BATCH_TOO_LARGE', 'Maximum 20 labels per batch.'), 400);
      }

      const candidateSns = Array.from(
        new Set(rawLabels.map((item: any) => String(item?.orderSn || '').trim()).filter(Boolean))
      );
      if (candidateSns.length === 0) {
        return c.json(createSuccessResponse({ ok: true, shopId: cleanShopId, savedCount: 0, rejectedCount: rawLabels.length, results: [] }));
      }

      const ph = candidateSns.map(() => '?').join(',');
      const ownedRes = await (
        db
          .prepare(`SELECT order_sn FROM orders WHERE shop_id = ? AND channel = 'tiktok' AND order_sn IN (${ph});`)
          .bind(cleanShopId, ...candidateSns) as any
      ).all();
      const ownedSet = new Set(
        (ownedRes?.results || []).map((r: any) => String(r?.order_sn || '').trim()).filter(Boolean)
      );

      const labelSvc = new ShippingLabelService();
      let savedCount = 0;
      let rejectedCount = 0;
      const results: Array<{ orderSn: string; ok: boolean; r2Key?: string; error?: string }> = [];

      for (const item of rawLabels) {
        const orderSn = String(item?.orderSn || '').trim();
        const b64 = typeof item?.pdfBase64 === 'string' ? item.pdfBase64.trim() : '';
        if (!orderSn || !ownedSet.has(orderSn)) {
          rejectedCount++;
          results.push({ orderSn: orderSn || 'UNKNOWN', ok: false, error: 'ORDER_NOT_IN_SHOP' });
          continue;
        }
        if (!b64 || b64.length > 4 * 1024 * 1024) {
          rejectedCount++;
          results.push({ orderSn, ok: false, error: 'INVALID_PDF_PAYLOAD' });
          continue;
        }
        let bytes: Uint8Array;
        try {
          bytes = new Uint8Array(Buffer.from(b64, 'base64'));
        } catch {
          rejectedCount++;
          results.push({ orderSn, ok: false, error: 'INVALID_BASE64' });
          continue;
        }
        if (!isValidPdfBytes(bytes)) {
          rejectedCount++;
          results.push({ orderSn, ok: false, error: 'INVALID_PDF_HEADER' });
          continue;
        }
        const saved = await labelSvc.saveLabelPdf(bucket, db, {
          shopId: cleanShopId,
          orderSn,
          pdfBytes: bytes,
          labelOrigin: 'TIKTOK_OFFICIAL_PDF',
        });
        savedCount++;
        results.push({ orderSn, ok: true, r2Key: saved.r2Key });
      }

      if (savedCount > 0) {
        invalidateOrderReadCache(db, cleanShopId);
      }
      return c.json(createSuccessResponse({
        ok: true,
        shopId: cleanShopId,
        savedCount,
        rejectedCount,
        timestampMs: now,
        results,
      }));
    } catch (err: any) {
      return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, err?.message ?? 'Internal error'), 500);
    }
  });

  // POST /returns-batch - authenticated Seller Center returns batch -> Order Core + Return Core unification
  routes.post('/returns-batch', async (c) => {
    c.header('Cache-Control', 'no-store');
    try {
      const auth = await authenticateCatalogCollectorJson(c, 512 * 1024, 'tts_ret_col_nonce_', 'TIKTOK_RETURNS_COLLECTOR_SYNC');
      if (!auth.ok) return auth.response;

      const { body, now } = auth;
      const cleanShopId = body.shopId as string;
      const db = c.env.DB;
      const commandId = typeof body.commandId === 'string' ? body.commandId.trim() : '';

      if (commandId) {
        const activeCmd = await remoteQueue.getCommand(db, cleanShopId, commandId, now).catch((err: any) => {
          if (err?.code === 'INVALID_COMMAND_ID') return null;
          throw err;
        });
        if (!activeCmd || activeCmd.type !== 'SYNC_RETURNS' || activeCmd.status !== 'RUNNING') {
          return c.json(
            createErrorResponse('COMMAND_NOT_RUNNING', `Command '${commandId}' is not an active RUNNING SYNC_RETURNS command.`),
            409
          );
        }
      }

      let normalizedRecords: NormalizedTikTokReturnRecord[] = [];
      if (body.rawPage !== undefined) {
        let parsedPage;
        try {
          parsedPage = parseSellerCenterReturnsPage(body.rawPage);
        } catch (parseErr: any) {
          return c.json(
            createErrorResponse('INVALID_SELLER_RETURNS_PAGE', parseErr?.message || 'Invalid TikTok reverse orders payload.'),
            400
          );
        }
        normalizedRecords = [...parsedPage.records];
      } else if (Array.isArray(body.records)) {
        if (body.records.length > TIKTOK_REVERSE_BATCH_CAP) {
          return c.json(
            createErrorResponse('BATCH_SIZE_EXCEEDED', `TikTok returns batch cannot exceed ${TIKTOK_REVERSE_BATCH_CAP} records.`),
            400
          );
        }
        normalizedRecords = body.records.map((r: any): NormalizedTikTokReturnRecord => ({
          returnId: String(r?.returnId ?? '').trim().slice(0, 128),
          orderSn: String(r?.orderSn ?? '').trim().slice(0, 128),
          reverseType: Number.isFinite(Number(r?.reverseType)) ? Number(r.reverseType) : null,
          requestTypeText: typeof r?.requestTypeText === 'string' ? r.requestTypeText.trim().slice(0, 128) || null : null,
          returnType:
            r?.returnType === 'FAILED_DELIVERY' || r?.returnType === 'LOST' ? r.returnType : 'RETURN_REFUND',
          canonicalRawStatus:
            r?.canonicalRawStatus === 'CANCELLED' || r?.canonicalRawStatus === 'REVERSE_COMPLETE'
              ? r.canonicalRawStatus
              : 'REVERSE_APPROVED',
          displayStatusText: typeof r?.displayStatusText === 'string' ? r.displayStatusText.trim().slice(0, 160) || null : null,
          refundAmountVnd: Number.isFinite(Number(r?.refundAmountVnd)) && Number(r.refundAmountVnd) > 0
            ? Math.round(Number(r.refundAmountVnd))
            : 0,
          paidAmountVnd: Number.isFinite(Number(r?.paidAmountVnd)) && Number(r.paidAmountVnd) > 0
            ? Math.round(Number(r.paidAmountVnd))
            : 0,
          trackingNumber: typeof r?.trackingNumber === 'string' && r.trackingNumber.trim() ? r.trackingNumber.trim().slice(0, 128) : null,
          reason: typeof r?.reason === 'string' && r.reason.trim() ? r.reason.trim().slice(0, 300) : null,
          subReason: typeof r?.subReason === 'string' && r.subReason.trim() ? r.subReason.trim().slice(0, 300) : null,
          buyerRemark: typeof r?.buyerRemark === 'string' && r.buyerRemark.trim() ? r.buyerRemark.trim().slice(0, 300) : null,
          createdAtMs: Number.isFinite(Number(r?.createdAtMs)) && Number(r.createdAtMs) > 0 ? Math.trunc(Number(r.createdAtMs)) : 0,
          updatedAtMs: Number.isFinite(Number(r?.updatedAtMs)) && Number(r.updatedAtMs) > 0 ? Math.trunc(Number(r.updatedAtMs)) : 0,
          items: Array.isArray(r?.items)
            ? r.items.slice(0, 25).map((it: any) => ({
                sku: String(it?.sku ?? '').trim() || 'TIKTOK-SKU',
                marketplaceVariantId: typeof it?.marketplaceVariantId === 'string' && it.marketplaceVariantId.trim() ? it.marketplaceVariantId.trim() : null,
                itemName: String(it?.itemName ?? 'Sản phẩm TikTok Shop').trim() || 'Sản phẩm TikTok Shop',
                variantName: typeof it?.variantName === 'string' && it.variantName.trim() ? it.variantName.trim() : null,
                quantity: Number.isFinite(Number(it?.quantity)) && Number(it.quantity) > 0 ? Math.trunc(Number(it.quantity)) : 1,
                priceVnd: Number.isFinite(Number(it?.priceVnd)) && Number(it.priceVnd) > 0 ? Math.round(Number(it.priceVnd)) : 0,
                imageUrl: sanitizeHttpsImageUrl(it?.imageUrl),
              }))
            : [],
        }));
      } else {
        return c.json(
          createErrorResponse('INVALID_SELLER_RETURNS_PAGE', 'Either rawPage or records array is required.'),
          400
        );
      }

      const returnsSvc = new OrderReturnsService();
      let syncedReturnsCount = 0;
      let hydratedOrdersCount = 0;

      for (const rec of normalizedRecords) {
        if (!rec.orderSn || !rec.returnId) continue;

        if (rec.items.length > 0 || rec.paidAmountVnd > 0 || rec.refundAmountVnd > 0) {
          const hydrated = await hydrateReturnOrderIntoOrderCore(db, {
            channel: 'tiktok',
            shopId: cleanShopId,
            orderSn: rec.orderSn,
            status: rec.returnType === 'FAILED_DELIVERY' ? 'FAILED_DELIVERY' : 'RETURNED',
            totalAmount: rec.paidAmountVnd || rec.refundAmountVnd,
            buyerName: null,
            trackingNumber: rec.trackingNumber,
            shippingCarrier: null,
            paymentMethod: null,
            createdAtMs: rec.createdAtMs || null,
            updatedAtMs: rec.updatedAtMs || rec.createdAtMs || null,
            items: rec.items.map((it) => ({
              sku: it.sku,
              marketplaceVariantId: it.marketplaceVariantId,
              itemName: it.variantName && !it.itemName.includes(it.variantName) ? `${it.itemName} (${it.variantName})` : it.itemName,
              quantity: it.quantity,
              price: it.priceVnd,
              imageUrl: it.imageUrl,
            })),
          });
          if (hydrated.hydratedItems > 0 || hydrated.orderCreated) {
            hydratedOrdersCount++;
          }
        }

        const reasonParts = [rec.reason, rec.subReason, rec.buyerRemark].filter(Boolean);
        const combinedReason = reasonParts.length > 0 ? reasonParts.join(' — ') : rec.requestTypeText;
        const authoritativeTs = rec.updatedAtMs || rec.createdAtMs || null;
        const up = await returnsSvc.upsertMarketplaceReturn(db, {
          returnId: rec.returnId,
          orderSn: rec.orderSn,
          shopId: cleanShopId,
          channel: 'tiktok',
          returnType: classifyReturnType(rec.canonicalRawStatus, rec.returnType),
          rawStatus: rec.canonicalRawStatus,
          trackingNumber: rec.trackingNumber,
          reason: combinedReason,
          refundAmount: rec.refundAmountVnd,
          createdAtTs: rec.createdAtMs || null,
          eventTs: authoritativeTs,
          authoritativeEventTs: Boolean(authoritativeTs),
        });
        if (up.changed) syncedReturnsCount++;
      }

      if (syncedReturnsCount > 0 || hydratedOrdersCount > 0) {
        invalidateOrderReadCache(db, cleanShopId);
      }

      return c.json(
        createSuccessResponse({
          ok: true,
          shopId: cleanShopId,
          ...(commandId ? { commandId } : {}),
          syncedReturnsCount,
          hydratedOrdersCount,
          totalReceived: normalizedRecords.length,
          timestampMs: now,
        })
      );
    } catch (err: any) {
      return c.json(createErrorResponse(StandardErrorCodes.INTERNAL_ERROR, err?.message ?? 'Internal error'), 500);
    }
  });

  return routes;
}
