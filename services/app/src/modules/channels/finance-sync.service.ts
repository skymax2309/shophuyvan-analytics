/**
 * Finance Sync Service (R39 Lane 1 — Canonical Channel Finance Adapters & Sync)
 *
 * Implements bounded, tenant-isolated finance reconciliation across Shopee, Lazada, and TikTok.
 * Invariants:
 * - Read-only upstream calls; zero unauthorized marketplace mutation.
 * - Sequential expectedRevision, deterministic SHA-256 sourceDigest, exact event replay idempotency.
 * - Never fails whole batch when one order is missing in D1 (reports skippedMissingOrderCount + blockers).
 * - Never emits INITIAL_SETTLEMENT = 0 for unsettled pending orders (unsettled placeholder zero suppression).
 * - Exact integer VND arithmetic; fee tree hierarchy without double-counting sub_fees.
 * - Fail-closed on missing permissions, invalid shop scopes, and pre-0017 databases.
 */

import { createHash } from 'node:crypto';
import type { D1Database } from '@cloudflare/workers-types';
import {
  AnalyticsService,
  AnalyticsError,
  resolveVietnamRange,
  type DatePreset,
} from '../analytics/analytics.service.ts';
import { ShopeeConnector } from './shopee/shopee.connector.ts';
import { LazadaOmsConnector, parseLazadaSignedAmount } from './lazada/lazada.connector.ts';
import { TikTokBridgeService } from './tiktok/tiktok-bridge.service.ts';
import { ShopCredentialsService } from '../auth/shop-credentials.service.ts';
import type { ConnectorRegistry } from '../../core/connector-registry.ts';
import type { ChannelAuthContext } from '../../../../../packages/contracts/channel-connector.contract.ts';

export type FinanceAuthorityStatus =
  | 'GRANTED'
  | 'READY_LOCAL_BRIDGE'
  | 'PERMISSION_MISSING'
  | 'TOKEN_REQUIRED'
  | 'TEST_ENV_UNVERIFIED'
  | 'REAUTH_REQUIRED'
  | 'PROBE_FAILED'
  | 'UNPROBED';

export interface FinanceAuthorityShopStatus {
  readonly channel: string;
  readonly shopId: string;
  readonly shopName: string;
  readonly authStatus: string;
  readonly environment: string;
  readonly authorityStatus: FinanceAuthorityStatus;
  readonly granted: boolean;
  readonly probeMethod: 'LIVE_PROBE' | 'SESSION_PROBE' | 'NONE';
  readonly missingPermission: string | null;
  readonly blockerCode: string | null;
  readonly message: string | null;
}

export interface CheckFinanceAuthorityResult {
  readonly checkedAtEpochMs: number;
  readonly probeExecuted: boolean;
  readonly shops: ReadonlyArray<FinanceAuthorityShopStatus>;
}

export type SyncFinanceStatus =
  | 'OK'
  | 'PARTIAL'
  | 'PERMISSION_BLOCKED'
  | 'REAUTH_REQUIRED'
  | 'TEST_ENV_UNVERIFIED'
  | 'USE_LOCAL_BRIDGE';

export interface SyncFinanceBlocker {
  readonly code: string;
  readonly message: string;
  readonly shopId?: string;
  readonly orderSn?: string;
  readonly missingPermission?: string;
}

export interface SyncShopFinanceResult {
  readonly shopId: string;
  readonly channel: string;
  readonly syncStatus: SyncFinanceStatus;
  readonly authority: FinanceAuthorityStatus;
  readonly syncedCount: number;
  readonly replayedCount: number;
  readonly observationCount: number;
  readonly skippedUnsettledCount: number;
  readonly skippedMissingOrderCount: number;
  readonly missingPermissions: ReadonlyArray<string>;
  readonly blockers: ReadonlyArray<SyncFinanceBlocker>;
}

export interface FinanceSyncServiceDeps {
  readonly analyticsService?: AnalyticsService;
  readonly connectorRegistry?: ConnectorRegistry;
  readonly shopeeConnector?: ShopeeConnector;
  readonly lazadaConnector?: LazadaOmsConnector;
  readonly tiktokBridgeService?: TikTokBridgeService;
  readonly credentialsService?: ShopCredentialsService;
}

export class FinanceSyncService {
  private readonly analyticsService: AnalyticsService;
  private readonly shopeeConnector: ShopeeConnector;
  private readonly lazadaConnector: LazadaOmsConnector;
  private readonly tiktokBridgeService: TikTokBridgeService;
  private readonly credentialsService?: ShopCredentialsService;

  constructor(deps?: FinanceSyncServiceDeps) {
    this.analyticsService = deps?.analyticsService ?? new AnalyticsService();
    this.shopeeConnector = deps?.shopeeConnector ?? new ShopeeConnector();
    this.lazadaConnector = deps?.lazadaConnector ?? new LazadaOmsConnector();
    this.tiktokBridgeService = deps?.tiktokBridgeService ?? new TikTokBridgeService();
    this.credentialsService = deps?.credentialsService;
  }

  /**
   * Check finance authority and capabilities across scoped shops.
   * By default, probe=false performs ZERO upstream calls.
   * When probe=true (ADMIN only), executes live read-only permission probes.
   */
  async checkShopFinanceAuthority(
    db: any,
    targetShopId?: string | null,
    options?: {
      readonly probe?: boolean;
      readonly channel?: string;
      readonly credentialsService?: ShopCredentialsService;
      readonly scopeShopIds?: ReadonlyArray<string> | null;
      readonly sampleOrderSn?: string;
    }
  ): Promise<CheckFinanceAuthorityResult> {
    const credService = options?.credentialsService ?? this.credentialsService;
    const probe = options?.probe === true;
    const now = Date.now();

    let query = "SELECT id, channel, shop_id, shop_name, auth_status, environment FROM shops WHERE channel IN ('shopee', 'lazada', 'tiktok')";
    const params: any[] = [];

    if (targetShopId) {
      query += ' AND shop_id = ?';
      params.push(targetShopId);
    }
    if (options?.channel) {
      query += ' AND channel = ?';
      params.push(options.channel.toLowerCase());
    }

    const rows = (await db.prepare(query).bind(...params).all())?.results ?? [];
    let shops = rows as Array<{
      id: string;
      channel: string;
      shop_id: string;
      shop_name: string;
      auth_status: string;
      environment: string;
    }>;

    if (options?.scopeShopIds && options.scopeShopIds.length > 0) {
      const allowed = new Set(options.scopeShopIds);
      shops = shops.filter((s) => allowed.has(s.shop_id));
    }

    const shopStatuses: FinanceAuthorityShopStatus[] = [];

    for (const s of shops) {
      const channel = s.channel.toLowerCase();
      const shopId = s.shop_id;
      const shopName = s.shop_name || `@${shopId}`;
      const authStatus = s.auth_status || 'UNKNOWN';
      const environment = s.environment || 'live';

      if (channel === 'tiktok') {
        // TikTok: Seller Center Chrome Bridge
        let authorityStatus: FinanceAuthorityStatus = 'READY_LOCAL_BRIDGE';
        let granted = false;
        let message: string | null = null;
        let blockerCode: string | null = null;

        try {
          const status = await this.tiktokBridgeService.getStatus(db, shopId, now);
          if (status?.effectiveStatus === 'CONNECTED_VERIFIED') {
            authorityStatus = 'READY_LOCAL_BRIDGE';
            granted = true;
          } else if (status?.effectiveStatus === 'REAUTH_REQUIRED') {
            authorityStatus = 'REAUTH_REQUIRED';
            granted = false;
            blockerCode = 'SESSION_REAUTH_REQUIRED';
            message = 'TikTok bridge session requires re-authentication in Chrome profile';
          } else {
            authorityStatus = 'READY_LOCAL_BRIDGE';
            granted = false;
            blockerCode = 'BRIDGE_NOT_CONNECTED';
            message = `Bridge status is '${status?.effectiveStatus || 'NOT_CONNECTED'}'`;
          }
        } catch {
          authorityStatus = 'READY_LOCAL_BRIDGE';
          granted = false;
        }

        shopStatuses.push({
          channel: 'tiktok',
          shopId,
          shopName,
          authStatus,
          environment,
          authorityStatus,
          granted,
          probeMethod: 'SESSION_PROBE',
          missingPermission: null,
          blockerCode,
          message,
        });
        continue;
      }

      if (channel === 'shopee') {
        if (!probe) {
          shopStatuses.push({
            channel: 'shopee',
            shopId,
            shopName,
            authStatus,
            environment,
            authorityStatus: 'UNPROBED',
            granted: false,
            probeMethod: 'NONE',
            missingPermission: null,
            blockerCode: null,
            message: 'Unprobed. Run with ?probe=1 to verify Open Platform V2 payment permissions.',
          });
          continue;
        }

        // Live signed probe
        try {
          if (!credService) throw new Error('CREDENTIALS_SERVICE_REQUIRED');
          const decrypted = await credService.getDecryptedShop(db, 'shopee', shopId);
          if (!decrypted || !decrypted.credentials.partnerKey) {
            shopStatuses.push({
              channel: 'shopee',
              shopId,
              shopName,
              authStatus,
              environment,
              authorityStatus: 'TOKEN_REQUIRED',
              granted: false,
              probeMethod: 'LIVE_PROBE',
              missingPermission: 'PARTNER_KEY_MISSING',
              blockerCode: 'CREDENTIALS_MISSING',
              message: 'Partner key or credentials not configured',
            });
            continue;
          }

          const authCtx: ChannelAuthContext = {
            channelId: 'shopee',
            shopId,
            credentials: decrypted.credentials,
            tokens: decrypted.tokens,
          };

          const probeRes = await this.shopeeConnector.probeFinancePermission(authCtx, options?.sampleOrderSn);
          shopStatuses.push({
            channel: 'shopee',
            shopId,
            shopName,
            authStatus,
            environment,
            authorityStatus: probeRes.status,
            granted: probeRes.granted,
            probeMethod: 'LIVE_PROBE',
            missingPermission: probeRes.code ?? null,
            blockerCode: probeRes.granted ? null : (probeRes.code ?? 'PROBE_FAILED'),
            message: probeRes.message ?? null,
          });
        } catch (err: any) {
          shopStatuses.push({
            channel: 'shopee',
            shopId,
            shopName,
            authStatus,
            environment,
            authorityStatus: 'PROBE_FAILED',
            granted: false,
            probeMethod: 'LIVE_PROBE',
            missingPermission: null,
            blockerCode: 'PROBE_ERROR',
            message: err.message || 'Probe execution failed',
          });
        }
        continue;
      }

      if (channel === 'lazada') {
        if (environment === 'test') {
          shopStatuses.push({
            channel: 'lazada',
            shopId,
            shopName,
            authStatus,
            environment,
            authorityStatus: 'TEST_ENV_UNVERIFIED',
            granted: false,
            probeMethod: probe ? 'LIVE_PROBE' : 'NONE',
            missingPermission: 'LAZADA_TEST_ENV',
            blockerCode: 'TEST_ENV_UNVERIFIED',
            message: 'Lazada shop is in test environment; live finance endpoints are unverified in test sandbox.',
          });
          continue;
        }

        if (!probe) {
          shopStatuses.push({
            channel: 'lazada',
            shopId,
            shopName,
            authStatus,
            environment,
            authorityStatus: 'UNPROBED',
            granted: false,
            probeMethod: 'NONE',
            missingPermission: null,
            blockerCode: null,
            message: 'Unprobed. Run with ?probe=1 to verify Lazada Open Platform finance permissions.',
          });
          continue;
        }

        // Live signed probe
        try {
          if (!credService) throw new Error('CREDENTIALS_SERVICE_REQUIRED');
          const decrypted = await credService.getDecryptedShop(db, 'lazada', shopId);
          if (!decrypted || !decrypted.credentials.partnerKey) {
            shopStatuses.push({
              channel: 'lazada',
              shopId,
              shopName,
              authStatus,
              environment,
              authorityStatus: 'TOKEN_REQUIRED',
              granted: false,
              probeMethod: 'LIVE_PROBE',
              missingPermission: 'APP_SECRET_MISSING',
              blockerCode: 'CREDENTIALS_MISSING',
              message: 'App secret or credentials not configured',
            });
            continue;
          }

          const authCtx: ChannelAuthContext = {
            channelId: 'lazada',
            shopId,
            credentials: decrypted.credentials,
            tokens: decrypted.tokens,
          };

          const probeRes = await this.lazadaConnector.probeFinancePermission(authCtx);
          shopStatuses.push({
            channel: 'lazada',
            shopId,
            shopName,
            authStatus,
            environment,
            authorityStatus: probeRes.status,
            granted: probeRes.granted,
            probeMethod: 'LIVE_PROBE',
            missingPermission: probeRes.code ?? null,
            blockerCode: probeRes.granted ? null : (probeRes.code ?? 'PROBE_FAILED'),
            message: probeRes.message ?? null,
          });
        } catch (err: any) {
          shopStatuses.push({
            channel: 'lazada',
            shopId,
            shopName,
            authStatus,
            environment,
            authorityStatus: 'PROBE_FAILED',
            granted: false,
            probeMethod: 'LIVE_PROBE',
            missingPermission: null,
            blockerCode: 'PROBE_ERROR',
            message: err.message || 'Probe execution failed',
          });
        }
        continue;
      }
    }

    return {
      checkedAtEpochMs: now,
      probeExecuted: probe,
      shops: shopStatuses,
    };
  }

  /**
   * Bounded finance sync for a single shop.
   * Default current-month VN, capped at 50 orders per execution.
   * Never fails whole batch when an order is missing in D1.
   */
  async syncShopFinance(
    db: any,
    params: {
      readonly shopId: string;
      readonly channel?: string;
      readonly preset?: string;
      readonly from?: string;
      readonly to?: string;
      readonly limit?: number;
      readonly sampleOrderSns?: ReadonlyArray<string>;
      readonly scopeShopIds: ReadonlyArray<string>;
      readonly credentialsService?: ShopCredentialsService;
    }
  ): Promise<SyncShopFinanceResult> {
    const cleanShopId = String(params.shopId || '').trim();
    if (!cleanShopId) {
      throw new AnalyticsError('INVALID_SHOP_ID', 400, 'shopId is required');
    }

    if (!params.scopeShopIds.includes('*') && !params.scopeShopIds.includes(cleanShopId)) {
      throw new AnalyticsError('SHOP_ACCESS_DENIED', 403, `Access denied for shop '${cleanShopId}'`);
    }

    // Identify shop channel
    const shopRow = await db.prepare(
      'SELECT channel, shop_name, auth_status, environment FROM shops WHERE shop_id = ? LIMIT 1'
    ).bind(cleanShopId).first<{ channel: string; shop_name: string; auth_status: string; environment: string }>();

    if (!shopRow) {
      throw new AnalyticsError('SHOP_NOT_FOUND', 404, `Shop '${cleanShopId}' not found`);
    }

    // Pre-0017 check: ensure finance tables and 0017 projection columns exist
    try {
      await db.prepare('SELECT 1 FROM finance_source_events LIMIT 1').first();
      await db.prepare('SELECT 1 FROM finance_order_observations LIMIT 1').first();
      await db.prepare('SELECT finance_revision, actual_income_vnd, source_total_fees_vnd FROM order_financials LIMIT 1').first();
    } catch (err: any) {
      if (/no such (table|column)/i.test(err?.message || '')) {
        throw new AnalyticsError('MIGRATION_0017_REQUIRED', 503, 'Finance sync requires migration 0017.');
      }
      throw err;
    }

    const channel = (params.channel || shopRow.channel).toLowerCase();
    const credService = params.credentialsService ?? this.credentialsService;
    const maxLimit = Math.min(50, Math.max(1, Number(params.limit) || 50));

    // Resolve date range (default today/current Vietnam month)
    const range = resolveVietnamRange({
      preset: params.preset || (params.from || params.to ? 'custom' : '30d'),
      from: params.from,
      to: params.to,
    });

    const blockers: SyncFinanceBlocker[] = [];
    const missingPermissions: string[] = [];
    let syncedCount = 0;
    let replayedCount = 0;
    let observationCount = 0;
    let skippedUnsettledCount = 0;
    let skippedMissingOrderCount = 0;

    // -------------------------------------------------------------------------
    // 1. TIKTOK
    // -------------------------------------------------------------------------
    if (channel === 'tiktok') {
      return {
        shopId: cleanShopId,
        channel: 'tiktok',
        syncStatus: 'USE_LOCAL_BRIDGE',
        authority: 'READY_LOCAL_BRIDGE',
        syncedCount: 0,
        replayedCount: 0,
        observationCount: 0,
        skippedUnsettledCount: 0,
        skippedMissingOrderCount: 0,
        missingPermissions: [],
        blockers: [
          {
            code: 'USE_LOCAL_BRIDGE',
            message: 'TikTok Seller Center finance sync operates strictly via local bridge port 19510 (/api/local/tiktok/finance/sync). Core does not call external TikTok partner APIs directly.',
            shopId: cleanShopId,
          },
        ],
      };
    }

    // -------------------------------------------------------------------------
    // 2. SHOPEE
    // -------------------------------------------------------------------------
    if (channel === 'shopee') {
      if (!credService) throw new AnalyticsError('INTERNAL_ERROR', 500, 'Credentials service required for Shopee finance sync');
      const decrypted = await credService.getDecryptedShop(db, 'shopee', cleanShopId);
      if (!decrypted || !decrypted.credentials.partnerKey) {
        return {
          shopId: cleanShopId,
          channel: 'shopee',
          syncStatus: 'REAUTH_REQUIRED',
          authority: 'TOKEN_REQUIRED',
          syncedCount: 0,
          replayedCount: 0,
          observationCount: 0,
          skippedUnsettledCount: 0,
          skippedMissingOrderCount: 0,
          missingPermissions: ['PARTNER_KEY_MISSING'],
          blockers: [{ code: 'CREDENTIALS_MISSING', message: 'Shopee partner key not configured', shopId: cleanShopId }],
        };
      }

      const authCtx: ChannelAuthContext = {
        channelId: 'shopee',
        shopId: cleanShopId,
        credentials: decrypted.credentials,
        tokens: decrypted.tokens,
      };

      // Probe permission first
      const probe = await this.shopeeConnector.probeFinancePermission(authCtx);
      if (!probe.granted) {
        return {
          shopId: cleanShopId,
          channel: 'shopee',
          syncStatus: 'PERMISSION_BLOCKED',
          authority: probe.status,
          syncedCount: 0,
          replayedCount: 0,
          observationCount: 0,
          skippedUnsettledCount: 0,
          skippedMissingOrderCount: 0,
          missingPermissions: [probe.code || 'error_permission'],
          blockers: [
            {
              code: 'PERMISSION_BLOCKED',
              message: probe.message || 'Shopee payment escrow API permission not granted to this partner app.',
              shopId: cleanShopId,
              missingPermission: probe.code,
            },
          ],
        };
      }

      // Collect order SNs & release timestamps to sync
      let candidateOrderSns: string[] = [];
      const releaseTimeByOrderSn = new Map<string, number>();
      if (params.sampleOrderSns && params.sampleOrderSns.length > 0) {
        candidateOrderSns = [...params.sampleOrderSns].slice(0, maxLimit);
      } else {
        try {
          const listRes = await this.shopeeConnector.fetchEscrowList(authCtx, {
            releaseTimeFrom: Math.floor(range.fromEpochMs / 1000),
            releaseTimeTo: Math.floor(range.toEpochMsExclusive / 1000),
            pageSize: maxLimit,
          });
          const escrowList = Array.isArray(listRes?.escrow_list) ? listRes.escrow_list : [];
          for (const entry of escrowList) {
            const sn = String(entry?.order_sn || '').trim();
            if (!sn) continue;
            candidateOrderSns.push(sn);
            const tsRaw = Number(entry?.escrow_release_time ?? entry?.payout_time);
            if (Number.isFinite(tsRaw) && tsRaw > 0) {
              releaseTimeByOrderSn.set(sn, Math.trunc(tsRaw * (tsRaw < 1e11 ? 1000 : 1)));
            }
          }
        } catch (err: any) {
          blockers.push({ code: 'ESCROW_LIST_FAILED', message: err.message, shopId: cleanShopId });
        }
      }

      for (const orderSn of candidateOrderSns) {
        try {
          // Check if order exists in D1
          const d1Order = await db.prepare(
            "SELECT 1 FROM orders WHERE channel = 'shopee' AND shop_id = ? AND order_sn = ? AND currency = 'VND'"
          ).bind(cleanShopId, orderSn).first();

          if (!d1Order) {
            skippedMissingOrderCount++;
            blockers.push({
              code: 'ORDER_NOT_FOUND',
              message: `Order ${orderSn} not found in D1 orders table; skipped to avoid batch failure.`,
              orderSn,
              shopId: cleanShopId,
            });
            continue;
          }

          // Fetch escrow detail
          const detail = await this.shopeeConnector.fetchOrderEscrowDetail(authCtx, orderSn);
          const income = detail?.order_income ?? detail;
          if (income?.escrow_amount === undefined || income?.escrow_amount === null || income?.escrow_amount === '') {
            skippedUnsettledCount++;
            continue;
          }
          const escrowAmount = Math.round(Number(income.escrow_amount));
          if (!Number.isSafeInteger(escrowAmount)) {
            skippedUnsettledCount++;
            continue;
          }

          const toSignedDeduction = (v: unknown): number | null => {
            if (v === undefined || v === null || v === '') return null;
            const n = Math.round(Number(v));
            if (!Number.isSafeInteger(n)) return null;
            if (n === 0) return 0;
            return n > 0 ? -n : n;
          };
          const toSignedRaw = (v: unknown): number | null => {
            if (v === undefined || v === null || v === '') return null;
            const n = Math.round(Number(v));
            return Number.isSafeInteger(n) ? (n === 0 ? 0 : n) : null;
          };

          const rawReleaseTime = income?.escrow_release_time ?? income?.occurred_at;
          const rawTsNum = rawReleaseTime !== undefined && rawReleaseTime !== null && rawReleaseTime !== '' ? Number(rawReleaseTime) : NaN;
          const parsedOccurredAt = Number.isFinite(rawTsNum) && rawTsNum > 0
            ? Math.trunc(rawTsNum * (rawTsNum < 1e11 ? 1000 : 1))
            : (releaseTimeByOrderSn.get(orderSn) ?? null);
          if (parsedOccurredAt === null || !Number.isSafeInteger(parsedOccurredAt) || parsedOccurredAt <= 0) {
            skippedUnsettledCount++;
            blockers.push({
              code: 'MISSING_SOURCE_TIMESTAMP',
              message: `Missing escrow_release_time for Shopee order ${orderSn}; skipped fail-closed.`,
              orderSn,
              shopId: cleanShopId,
            });
            continue;
          }

          // Get current projection from order_financials for accurate initial vs adjustment delta computation
          const finRow = await db.prepare(
            `SELECT finance_revision, actual_income_vnd, finance_event_at,
                    source_product_discount_vnd, source_shop_voucher_vnd, source_platform_voucher_vnd,
                    source_fixed_fee_vnd, source_service_fee_vnd, source_payment_fee_vnd,
                    source_affiliate_fee_vnd, source_other_fees_vnd, source_total_fees_vnd,
                    source_vat_vnd, source_pit_vnd, source_tax_withheld_vnd,
                    source_shipping_vnd, source_refund_vnd
               FROM order_financials WHERE shop_id = ? AND order_sn = ?`
          ).bind(cleanShopId, orderSn).first<Record<string, number | null>>();
          const expectedRevision = finRow ? Number(finRow.finance_revision) : 0;
          const hasBase = finRow !== null && finRow !== undefined && finRow.actual_income_vnd !== null && finRow.actual_income_vnd !== undefined;

          const fixedFee = toSignedDeduction(income?.commission_fee);
          const serviceFee = toSignedDeduction(income?.service_fee);
          const paymentFee = toSignedDeduction(income?.seller_transaction_fee);
          const affiliateFee = toSignedDeduction(income?.order_ams_commission_fee);
          const vat = toSignedDeduction(income?.withholding_vat_tax);
          const pit = toSignedDeduction(income?.withholding_pit_tax);
          const taxWithheld = (vat !== null || pit !== null) ? (vat ?? 0) + (pit ?? 0) : null;
          const shipping = income?.final_shipping_fee !== undefined && income?.final_shipping_fee !== null
            ? toSignedRaw(income.final_shipping_fee)
            : toSignedDeduction(income?.actual_shipping_fee);
          const shopVoucher = toSignedDeduction(income?.voucher_from_seller);
          const platformVoucher = toSignedRaw(income?.voucher_from_shopee ?? income?.shopee_discount);
          const refund = toSignedDeduction(income?.seller_return_refund);
          const feeParts = [fixedFee, serviceFee, paymentFee, affiliateFee, taxWithheld, shipping].filter((v): v is number => v !== null);
          const totalFees = feeParts.length > 0 ? feeParts.reduce((a, b) => a + b, 0) : null;

          const details = {
            fixedFee,
            serviceFee,
            paymentFee,
            affiliateFee,
            vat,
            pit,
            taxWithheld,
            shipping,
            shopVoucher,
            platformVoucher,
            refund,
            totalFees,
          };

          const feeTree: Array<{ id: string; parentId: string | null; sourceCode: string; amountVnd: number | null }> = [];
          if (fixedFee !== null) feeTree.push({ id: 'fee_fixed', parentId: null, sourceCode: 'commission_fee', amountVnd: fixedFee });
          if (serviceFee !== null) feeTree.push({ id: 'fee_service', parentId: null, sourceCode: 'service_fee', amountVnd: serviceFee });
          if (paymentFee !== null) feeTree.push({ id: 'fee_payment', parentId: null, sourceCode: 'seller_transaction_fee', amountVnd: paymentFee });
          if (affiliateFee !== null) feeTree.push({ id: 'fee_affiliate', parentId: null, sourceCode: 'order_ams_commission_fee', amountVnd: affiliateFee });
          if (vat !== null) feeTree.push({ id: 'fee_vat', parentId: null, sourceCode: 'withholding_vat_tax', amountVnd: vat });
          if (pit !== null) feeTree.push({ id: 'fee_pit', parentId: null, sourceCode: 'withholding_pit_tax', amountVnd: pit });
          if (shipping !== null) feeTree.push({ id: 'fee_shipping', parentId: null, sourceCode: 'shipping_fee', amountVnd: shipping });

          const digestInput = JSON.stringify({
            channel: 'shopee',
            shopId: cleanShopId,
            orderSn,
            amount: escrowAmount,
            details,
            occurredAt: parsedOccurredAt,
          });
          const sourceDigest = createHash('sha256').update(digestInput, 'utf8').digest('hex');

          let eventKind: 'INITIAL_SETTLEMENT' | 'ADJUSTMENT' = 'INITIAL_SETTLEMENT';
          let sourceEventId = `shopee_escrow_${orderSn}`;
          let eventAmountVnd = escrowAmount;
          let eventOccurredAt = parsedOccurredAt;
          let eventDetails: Record<string, number | null | undefined> = details;
          let shouldRecordSettlement = true;

          if (hasBase && finRow) {
            const existingSameDigest = await db.prepare(
              "SELECT source_event_id FROM finance_source_events WHERE channel = 'shopee' AND shop_id = ? AND order_sn = ? AND source_digest = ? LIMIT 1"
            ).bind(cleanShopId, orderSn, sourceDigest).first<{ source_event_id: string }>();

            const diffCol = (nextVal: number | null, prevVal: unknown): number | null => {
              if (nextVal === null) return null;
              const prevNum = prevVal !== null && prevVal !== undefined ? Number(prevVal) : 0;
              return nextVal - prevNum;
            };
            const deltaAmount = escrowAmount - Number(finRow.actual_income_vnd);
            const deltaDetails = {
              fixedFee: diffCol(fixedFee, finRow.source_fixed_fee_vnd),
              serviceFee: diffCol(serviceFee, finRow.source_service_fee_vnd),
              paymentFee: diffCol(paymentFee, finRow.source_payment_fee_vnd),
              affiliateFee: diffCol(affiliateFee, finRow.source_affiliate_fee_vnd),
              vat: diffCol(vat, finRow.source_vat_vnd),
              pit: diffCol(pit, finRow.source_pit_vnd),
              taxWithheld: diffCol(taxWithheld, finRow.source_tax_withheld_vnd),
              shipping: diffCol(shipping, finRow.source_shipping_vnd),
              shopVoucher: diffCol(shopVoucher, finRow.source_shop_voucher_vnd),
              platformVoucher: diffCol(platformVoucher, finRow.source_platform_voucher_vnd),
              refund: diffCol(refund, finRow.source_refund_vnd),
              totalFees: diffCol(totalFees, finRow.source_total_fees_vnd),
            };
            const hasColDelta =
              deltaAmount !== 0 ||
              (fixedFee !== null && (deltaDetails.fixedFee !== 0 || finRow.source_fixed_fee_vnd === null)) ||
              (serviceFee !== null && (deltaDetails.serviceFee !== 0 || finRow.source_service_fee_vnd === null)) ||
              (paymentFee !== null && (deltaDetails.paymentFee !== 0 || finRow.source_payment_fee_vnd === null)) ||
              (affiliateFee !== null && (deltaDetails.affiliateFee !== 0 || finRow.source_affiliate_fee_vnd === null)) ||
              (vat !== null && (deltaDetails.vat !== 0 || finRow.source_vat_vnd === null)) ||
              (pit !== null && (deltaDetails.pit !== 0 || finRow.source_pit_vnd === null)) ||
              (taxWithheld !== null && (deltaDetails.taxWithheld !== 0 || finRow.source_tax_withheld_vnd === null)) ||
              (shipping !== null && (deltaDetails.shipping !== 0 || finRow.source_shipping_vnd === null)) ||
              (shopVoucher !== null && (deltaDetails.shopVoucher !== 0 || finRow.source_shop_voucher_vnd === null)) ||
              (platformVoucher !== null && (deltaDetails.platformVoucher !== 0 || finRow.source_platform_voucher_vnd === null)) ||
              (refund !== null && (deltaDetails.refund !== 0 || finRow.source_refund_vnd === null)) ||
              (totalFees !== null && (deltaDetails.totalFees !== 0 || finRow.source_total_fees_vnd === null));

            if (existingSameDigest || !hasColDelta) {
              replayedCount++;
              shouldRecordSettlement = false;
            } else {
              eventKind = 'ADJUSTMENT';
              sourceEventId = `shopee_escrow_${orderSn}_adj_${sourceDigest.slice(0, 12)}`;
              eventAmountVnd = deltaAmount;
              eventDetails = deltaDetails;
              eventOccurredAt = Math.max(parsedOccurredAt, Number(finRow.finance_event_at || 0));
            }
          }

          if (shouldRecordSettlement) {
            const res = await this.analyticsService.recordSourceSettlementEvent(db, {
              channel: 'shopee',
              shopId: cleanShopId,
              orderSn,
              sourceEventId,
              sourceDigest,
              sourceRef: `shopee_payout:${orderSn}`,
              eventKind,
              amountVnd: eventAmountVnd,
              occurredAt: eventOccurredAt,
              expectedRevision,
              scopeShopIds: [cleanShopId],
              details: eventDetails,
              feeTree,
            });

            if (res.applied) syncedCount++;
            if (res.replayed) replayedCount++;
          }

          const buyerTotal = toSignedRaw(income?.buyer_total_amount);
          if (buyerTotal !== null && buyerTotal >= 0) {
            try {
              const revRow = await db.prepare(
                "SELECT MAX(expected_revision) AS max_rev FROM finance_order_observations WHERE channel = 'shopee' AND shop_id = ? AND order_sn = ? AND observation_kind = 'BUYER_PAYMENT'"
              ).bind(cleanShopId, orderSn).first<{ max_rev: number | null }>();
              const obsRev = (revRow?.max_rev ?? -1) + 1;
              const obsEventId = `shopee_buyer_${orderSn}_${parsedOccurredAt}`;
              const obsDigest = createHash('sha256')
                .update(`shopee_buyer:${cleanShopId}:${orderSn}:${buyerTotal}:${parsedOccurredAt}`)
                .digest('hex');
              const obsRes = await this.analyticsService.recordSourceFinanceObservation(db, {
                channel: 'shopee',
                shopId: cleanShopId,
                orderSn,
                observationKind: 'BUYER_PAYMENT',
                sourceEventId: obsEventId,
                sourceDigest: obsDigest,
                sourceRef: `shopee_order:${orderSn}`,
                amountVnd: buyerTotal,
                observedAt: parsedOccurredAt,
                expectedRevision: obsRev,
                scopeShopIds: [cleanShopId],
              });
              if (obsRes.applied) observationCount++;
            } catch (obsErr: any) {
              if (obsErr instanceof AnalyticsError && obsErr.httpStatus === 503) throw obsErr;
              blockers.push({
                code: obsErr?.code || 'SHOPEE_OBSERVATION_ERROR',
                message: obsErr?.message || String(obsErr),
                orderSn,
                shopId: cleanShopId,
              });
            }
          }
        } catch (err: any) {
          if (err instanceof AnalyticsError && err.httpStatus === 503) throw err;
          blockers.push({
            code: err.code || 'SHOPEE_ORDER_SYNC_ERROR',
            message: err.message,
            orderSn,
            shopId: cleanShopId,
          });
        }
      }

      return {
        shopId: cleanShopId,
        channel: 'shopee',
        syncStatus: blockers.length > 0 && syncedCount === 0 && replayedCount === 0 ? 'PARTIAL' : 'OK',
        authority: 'GRANTED',
        syncedCount,
        replayedCount,
        observationCount,
        skippedUnsettledCount,
        skippedMissingOrderCount,
        missingPermissions,
        blockers,
      };
    }

    // -------------------------------------------------------------------------
    // 3. LAZADA
    // -------------------------------------------------------------------------
    if (channel === 'lazada') {
      if (shopRow.environment === 'test') {
        return {
          shopId: cleanShopId,
          channel: 'lazada',
          syncStatus: 'TEST_ENV_UNVERIFIED',
          authority: 'TEST_ENV_UNVERIFIED',
          syncedCount: 0,
          replayedCount: 0,
          observationCount: 0,
          skippedUnsettledCount: 0,
          skippedMissingOrderCount: 0,
          missingPermissions: ['LAZADA_TEST_ENV'],
          blockers: [
            {
              code: 'TEST_ENV_UNVERIFIED',
              message: 'Lazada shop environment is set to test. Live finance endpoints cannot be synchronized in test sandbox.',
              shopId: cleanShopId,
            },
          ],
        };
      }

      if (!credService) throw new AnalyticsError('INTERNAL_ERROR', 500, 'Credentials service required for Lazada finance sync');
      const decrypted = await credService.getDecryptedShop(db, 'lazada', cleanShopId);
      if (!decrypted || !decrypted.credentials.partnerKey) {
        return {
          shopId: cleanShopId,
          channel: 'lazada',
          syncStatus: 'REAUTH_REQUIRED',
          authority: 'TOKEN_REQUIRED',
          syncedCount: 0,
          replayedCount: 0,
          observationCount: 0,
          skippedUnsettledCount: 0,
          skippedMissingOrderCount: 0,
          missingPermissions: ['APP_SECRET_MISSING'],
          blockers: [{ code: 'CREDENTIALS_MISSING', message: 'Lazada app secret not configured', shopId: cleanShopId }],
        };
      }

      const authCtx: ChannelAuthContext = {
        channelId: 'lazada',
        shopId: cleanShopId,
        credentials: decrypted.credentials,
        tokens: decrypted.tokens,
      };

      const probe = await this.lazadaConnector.probeFinancePermission(authCtx);
      if (!probe.granted) {
        return {
          shopId: cleanShopId,
          channel: 'lazada',
          syncStatus: 'PERMISSION_BLOCKED',
          authority: probe.status,
          syncedCount: 0,
          replayedCount: 0,
          observationCount: 0,
          skippedUnsettledCount: 0,
          skippedMissingOrderCount: 0,
          missingPermissions: [probe.code || 'ACCESS_DENIED'],
          blockers: [
            {
              code: 'PERMISSION_BLOCKED',
              message: probe.message || 'Lazada finance API permission not granted to this partner app.',
              shopId: cleanShopId,
              missingPermission: probe.code,
            },
          ],
        };
      }

      try {
        const txRes = await this.lazadaConnector.fetchTransactionDetails(authCtx, {
          startTime: range.from,
          endTime: range.to,
          limit: maxLimit,
        });

        const txList = Array.isArray(txRes?.data) ? txRes.data : [];
        for (const tx of txList) {
          const orderSn = String(tx.trade_order_id ?? tx.order_no ?? '').trim();
          const txNo = String(tx.transaction_number ?? '').trim();
          if (!orderSn || !txNo) continue;

          const d1Order = await db.prepare(
            "SELECT 1 FROM orders WHERE channel = 'lazada' AND shop_id = ? AND order_sn = ? AND currency = 'VND'"
          ).bind(cleanShopId, orderSn).first();

          if (!d1Order) {
            skippedMissingOrderCount++;
            blockers.push({
              code: 'ORDER_NOT_FOUND',
              message: `Order ${orderSn} not found in D1 orders table; skipped.`,
              orderSn,
              shopId: cleanShopId,
            });
            continue;
          }

          try {
            const parsedAmt = parseLazadaSignedAmount(tx.amount);
            if (!parsedAmt.present || parsedAmt.value === null) {
              skippedUnsettledCount++;
              continue;
            }
            const amountVnd = parsedAmt.value;

            const finRow = await db.prepare(
              'SELECT finance_revision, actual_income_vnd FROM order_financials WHERE shop_id = ? AND order_sn = ?'
            ).bind(cleanShopId, orderSn).first<{ finance_revision: number; actual_income_vnd: number | null }>();
            const expectedRevision = finRow ? Number(finRow.finance_revision) : 0;
            const hasBase = finRow !== null && finRow !== undefined && finRow.actual_income_vnd !== null && finRow.actual_income_vnd !== undefined;

            const rawTxDate = tx.transaction_date ?? tx.created_at;
            const parsedTs = rawTxDate ? new Date(rawTxDate).getTime() : NaN;
            if (!Number.isSafeInteger(parsedTs) || parsedTs <= 0) {
              skippedUnsettledCount++;
              blockers.push({
                code: 'MISSING_SOURCE_TIMESTAMP',
                message: `Missing transaction_date for Lazada order ${orderSn} (tx ${txNo}); skipped fail-closed.`,
                orderSn,
                shopId: cleanShopId,
              });
              continue;
            }
            const occurredAt = parsedTs;
            const sourceEventId = `lazada_stmt_${txNo}`;

            const existingEv = await db.prepare(
              "SELECT event_kind FROM finance_source_events WHERE channel = 'lazada' AND shop_id = ? AND order_sn = ? AND source_event_id = ? LIMIT 1"
            ).bind(cleanShopId, orderSn, sourceEventId).first<{ event_kind: 'INITIAL_SETTLEMENT' | 'ADJUSTMENT' }>();
            const eventKind: 'INITIAL_SETTLEMENT' | 'ADJUSTMENT' = existingEv
              ? existingEv.event_kind
              : hasBase
                ? 'ADJUSTMENT'
                : 'INITIAL_SETTLEMENT';

            const parseLzdOptionalSigned = (raw: unknown): number | null => {
              if (raw === undefined || raw === null || raw === '') return null;
              const p = parseLazadaSignedAmount(raw);
              return p.present && p.value !== null ? p.value : null;
            };
            const totalFees = parseLzdOptionalSigned(tx.fees_total);
            const vat = parseLzdOptionalSigned(tx.VAT_in_amount);
            const pit = parseLzdOptionalSigned(tx.WHT_amount);
            const taxWithheld = (vat !== null || pit !== null) ? (vat ?? 0) + (pit ?? 0) : null;
            const details = { totalFees, vat, pit, taxWithheld };

            const sourceDigest = createHash('sha256')
              .update(JSON.stringify({ channel: 'lazada', shopId: cleanShopId, orderSn, txNo, amountVnd, details, occurredAt }))
              .digest('hex');

            const res = await this.analyticsService.recordSourceSettlementEvent(db, {
              channel: 'lazada',
              shopId: cleanShopId,
              orderSn,
              sourceEventId,
              sourceDigest,
              sourceRef: `lazada_statement:${txNo}`,
              eventKind,
              amountVnd,
              occurredAt,
              expectedRevision,
              scopeShopIds: [cleanShopId],
              details,
            });

            if (res.applied) syncedCount++;
            if (res.replayed) replayedCount++;
          } catch (txErr: any) {
            if (txErr instanceof AnalyticsError && txErr.httpStatus === 503) throw txErr;
            blockers.push({
              code: txErr?.code || 'LAZADA_ORDER_SYNC_ERROR',
              message: txErr?.message || 'Lazada transaction write failed',
              orderSn,
              shopId: cleanShopId,
            });
          }
        }
      } catch (err: any) {
        if (err instanceof AnalyticsError && err.httpStatus === 503) throw err;
        blockers.push({ code: 'LAZADA_TX_FETCH_FAILED', message: err.message, shopId: cleanShopId });
      }

      return {
        shopId: cleanShopId,
        channel: 'lazada',
        syncStatus: blockers.length > 0 && syncedCount === 0 && replayedCount === 0 ? 'PARTIAL' : 'OK',
        authority: 'GRANTED',
        syncedCount,
        replayedCount,
        observationCount,
        skippedUnsettledCount,
        skippedMissingOrderCount,
        missingPermissions,
        blockers,
      };
    }

    throw new AnalyticsError('UNSUPPORTED_CHANNEL', 400, `Unsupported finance sync channel '${channel}'`);
  }
}
