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

export interface FinanceSyncCursor {
  readonly windowIndex: number;
  readonly pageNo: number;
  readonly offsetInPage: number;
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
  readonly skippedAlreadySettledCount?: number;
  readonly hasMore?: boolean;
  readonly nextCursor?: FinanceSyncCursor | null;
  readonly windowsTotal?: number;
  readonly detailFetchedCount?: number;
  readonly estimatedSyncedCount?: number;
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

function toSignedShopeeDeduction(v: unknown): number | null {
  if (v === undefined || v === null || v === '') return null;
  const n = Math.round(Number(v));
  if (!Number.isSafeInteger(n)) return null;
  if (n === 0) return 0;
  return n > 0 ? -n : n;
}

function toSignedShopeeRaw(v: unknown): number | null {
  if (v === undefined || v === null || v === '') return null;
  const n = Math.round(Number(v));
  return Number.isSafeInteger(n) ? (n === 0 ? 0 : n) : null;
}

export function extractShopeeEscrowBreakdown(income: any) {
  const fixedFee = toSignedShopeeDeduction(income?.commission_fee);
  const serviceFee = toSignedShopeeDeduction(income?.service_fee);
  const paymentFee = toSignedShopeeDeduction(income?.seller_transaction_fee);
  const affiliateFee = toSignedShopeeDeduction(income?.order_ams_commission_fee);
  const vat = toSignedShopeeDeduction(income?.withholding_vat_tax);
  const pit = toSignedShopeeDeduction(income?.withholding_pit_tax);
  const taxWithheld = vat !== null || pit !== null ? (vat ?? 0) + (pit ?? 0) : null;
  const shipping =
    income?.final_shipping_fee !== undefined && income?.final_shipping_fee !== null
      ? toSignedShopeeRaw(income.final_shipping_fee)
      : toSignedShopeeDeduction(income?.actual_shipping_fee);
  const shopVoucher = toSignedShopeeDeduction(income?.voucher_from_seller);
  const platformVoucher = toSignedShopeeRaw(income?.voucher_from_shopee ?? income?.shopee_discount);
  const refund = toSignedShopeeDeduction(income?.seller_return_refund);
  const productDiscount =
    income?.seller_discount !== undefined && income?.seller_discount !== null && income?.seller_discount !== ''
      ? toSignedShopeeDeduction(income.seller_discount)
      : undefined;
  const otherFeeKeys = [
    'reverse_shipping_fee',
    'drc_adjustable_refund',
    'seller_coin_cash_back',
    'seller_lost_compensation',
    'cross_border_tax',
  ] as const;
  const hasAnyOtherFee = otherFeeKeys.some(
    (k) => income?.[k] !== undefined && income?.[k] !== null && income?.[k] !== ''
  );
  const otherFees = hasAnyOtherFee
    ? otherFeeKeys.reduce((acc, k) => {
        const v = k === 'seller_lost_compensation' ? toSignedShopeeRaw(income?.[k]) : toSignedShopeeDeduction(income?.[k]);
        return acc + (v ?? 0);
      }, 0)
    : undefined;
  // Marketplace platform fees only; taxes (`taxWithheld`) and shipping (`shipping`) are tracked separately.
  const feeParts = [
    fixedFee,
    serviceFee,
    paymentFee,
    affiliateFee,
    ...(otherFees !== undefined ? [otherFees] : []),
  ].filter((v): v is number => v !== null);
  const totalFees = feeParts.length > 0 ? feeParts.reduce((a, b) => a + b, 0) : null;

  const details: Record<string, number | null | undefined> = {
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
    ...(productDiscount !== undefined ? { productDiscount } : {}),
    ...(otherFees !== undefined ? { otherFees } : {}),
  };

  const feeTree: Array<{ id: string; parentId: string | null; sourceCode: string; amountVnd: number | null }> = [];
  if (fixedFee !== null) feeTree.push({ id: 'fee_fixed', parentId: null, sourceCode: 'commission_fee', amountVnd: fixedFee });
  if (serviceFee !== null) feeTree.push({ id: 'fee_service', parentId: null, sourceCode: 'service_fee', amountVnd: serviceFee });
  if (paymentFee !== null) feeTree.push({ id: 'fee_payment', parentId: null, sourceCode: 'seller_transaction_fee', amountVnd: paymentFee });
  if (affiliateFee !== null) feeTree.push({ id: 'fee_affiliate', parentId: null, sourceCode: 'order_ams_commission_fee', amountVnd: affiliateFee });
  if (vat !== null) feeTree.push({ id: 'fee_vat', parentId: null, sourceCode: 'withholding_vat_tax', amountVnd: vat });
  if (pit !== null) feeTree.push({ id: 'fee_pit', parentId: null, sourceCode: 'withholding_pit_tax', amountVnd: pit });
  if (shipping !== null) feeTree.push({ id: 'fee_shipping', parentId: null, sourceCode: 'shipping_fee', amountVnd: shipping });
  if (otherFees !== undefined && otherFees !== null) {
    feeTree.push({ id: 'fee_other', parentId: null, sourceCode: 'other_marketplace_fees', amountVnd: otherFees });
  }

  return {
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
    productDiscount,
    otherFees,
    totalFees,
    details,
    feeTree,
  };
}


function addOptionalVnd(cur: number | null, delta: number | null): number | null {
  if (delta === null || !Number.isSafeInteger(delta)) return cur;
  return (cur ?? 0) + delta;
}

export function isLazadaLineItemTx(tx: any): boolean {
  if (!tx || typeof tx !== 'object') return false;
  return Boolean(
    (typeof tx.fee_name === 'string' && tx.fee_name.trim() !== '') ||
    (typeof tx.transaction_type === 'string' && tx.transaction_type.trim() !== '') ||
    (typeof tx.fee_type === 'string' && tx.fee_type.trim() !== '') ||
    (typeof tx.paid_status === 'string' && tx.paid_status.trim() !== '')
  );
}

export function isLazadaTxPaid(tx: any): boolean {
  const ps = String(tx?.paid_status ?? '').trim().toLowerCase();
  return ps === '' || ps === 'paid' || ps === 'settled';
}

export function aggregateLazadaTransactionLines(txRows: ReadonlyArray<any>) {
  let productDiscount: number | null = null;
  let shopVoucher: number | null = null;
  let platformVoucher: number | null = null;
  let fixedFee: number | null = null;
  let serviceFee: number | null = null;
  let paymentFee: number | null = null;
  let affiliateFee: number | null = null;
  let otherFees: number | null = null;
  let vat: number | null = null;
  let pit: number | null = null;
  let shipping: number | null = null;
  let refund: number | null = null;
  let buyerSalesCredit: number | null = null;
  let netAmountVnd = 0;
  let hasAnyAmount = false;
  let maxOccurredAt = 0;
  let firstTxNo = '';
  let statementLabel = '';
  const feeTree: Array<{ id: string; parentId: null; sourceCode: string; amountVnd: number }> = [];
  const lineSignatures: string[] = [];

  for (let idx = 0; idx < txRows.length; idx++) {
    const tx = txRows[idx];
    const parsedAmt = parseLazadaSignedAmount(tx?.amount);
    if (!parsedAmt.present || parsedAmt.value === null) continue;
    const amt = parsedAmt.value;
    hasAnyAmount = true;
    netAmountVnd += amt;

    const rawTxDate = tx?.transaction_date ?? tx?.created_at;
    const parsedTs = rawTxDate ? new Date(rawTxDate).getTime() : NaN;
    if (Number.isSafeInteger(parsedTs) && parsedTs > maxOccurredAt) {
      maxOccurredAt = parsedTs;
    }

    const txNo = String(tx?.transaction_number ?? '').trim();
    if (!firstTxNo && txNo) firstTxNo = txNo;
    if (!statementLabel && typeof tx?.statement === 'string' && tx.statement.trim()) {
      statementLabel = tx.statement.trim();
    }

    const feeType = String(tx?.fee_type ?? '').trim();
    const feeName = String(tx?.fee_name ?? '').trim();
    const txType = String(tx?.transaction_type ?? '').trim();
    const lowerName = feeName.toLowerCase();
    const lowerTxType = txType.toLowerCase();
    const itemNo = String(tx?.orderItem_no ?? tx?.order_item_no ?? '').trim();
    const paidStatus = String(tx?.paid_status ?? '').trim().toLowerCase();
    lineSignatures.push(`${txNo}|${itemNo}|${feeType}|${feeName}|${amt}|${paidStatus}`);

    const slug = (feeName || txType || feeType || 'lazada_line')
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 64) || 'lazada_line';
    if (feeTree.length < 128) {
      feeTree.push({
        id: `lzd_${idx + 1}`,
        parentId: null,
        sourceCode: slug,
        amountVnd: amt,
      });
    }

    if (
      feeType === '5250' ||
      lowerName.includes('withholding tax - vat') ||
      (lowerTxType.includes('withholding') && lowerName.includes('vat'))
    ) {
      vat = addOptionalVnd(vat, amt);
    } else if (
      feeType === '5252' ||
      lowerName.includes('withholding tax - pit') ||
      (lowerTxType.includes('withholding') && (lowerName.includes('pit') || lowerName.includes('income')))
    ) {
      pit = addOptionalVnd(pit, amt);
    } else if (
      (feeType === '13' || lowerName === 'item price credit' || lowerTxType === 'orders-sales') &&
      !lowerName.includes('refund') &&
      !lowerName.includes('reversal') &&
      !lowerName.includes('voucher') &&
      !lowerName.includes('discount') &&
      !lowerName.includes('shipping') &&
      amt >= 0
    ) {
      buyerSalesCredit = addOptionalVnd(buyerSalesCredit, amt);
    } else if (
      lowerName.includes('refund') ||
      lowerName.includes('reversal') ||
      lowerTxType.includes('return') ||
      lowerTxType.includes('refund')
    ) {
      refund = addOptionalVnd(refund, amt);
    } else if (
      lowerName.includes('free shipping') ||
      lowerName.includes('freeship') ||
      lowerName.includes('lazcoin') ||
      lowerName.includes('cashback') ||
      lowerName.includes('service fee') ||
      lowerName.includes('voucher max') ||
      lowerName.includes('bonus')
    ) {
      serviceFee = addOptionalVnd(serviceFee, amt);
    } else if (
      lowerName.includes('shipping fee') ||
      lowerName.includes('shipping charge') ||
      lowerName === 'shipping' ||
      lowerTxType.includes('shipping')
    ) {
      shipping = addOptionalVnd(shipping, amt);
    } else if (lowerName.includes('affiliate') || lowerName.includes('kol')) {
      affiliateFee = addOptionalVnd(affiliateFee, amt);
    } else if (feeType === '16' || lowerName.includes('commission')) {
      fixedFee = addOptionalVnd(fixedFee, amt);
    } else if (feeType === '3' || lowerName.includes('payment fee') || lowerName.includes('transaction fee')) {
      paymentFee = addOptionalVnd(paymentFee, amt);
    } else if (
      lowerName.includes('seller voucher') ||
      lowerName.includes('flexi combo') ||
      lowerName.includes('co-fund') ||
      lowerName.includes('seller discount')
    ) {
      shopVoucher = addOptionalVnd(shopVoucher, amt);
    } else if (
      lowerName.includes('platform voucher') ||
      lowerName.includes('lazada voucher') ||
      lowerName.includes('lazada subsidy')
    ) {
      platformVoucher = addOptionalVnd(platformVoucher, amt);
    } else if (lowerName.includes('discount') && amt < 0) {
      productDiscount = addOptionalVnd(productDiscount, amt);
    } else {
      otherFees = addOptionalVnd(otherFees, amt);
    }
  }

  const taxWithheld = vat !== null || pit !== null ? (vat ?? 0) + (pit ?? 0) : null;
  const hasAnyFeeOrTax =
    fixedFee !== null ||
    serviceFee !== null ||
    paymentFee !== null ||
    affiliateFee !== null ||
    otherFees !== null ||
    shipping !== null ||
    taxWithheld !== null;
  const totalFees = hasAnyFeeOrTax
    ? (fixedFee ?? 0) +
      (serviceFee ?? 0) +
      (paymentFee ?? 0) +
      (affiliateFee ?? 0) +
      (otherFees ?? 0) +
      (shipping ?? 0) +
      (taxWithheld ?? 0)
    : null;

  lineSignatures.sort();
  return {
    hasAnyAmount,
    netAmountVnd,
    buyerSalesCredit,
    maxOccurredAt,
    firstTxNo,
    statementLabel,
    lineSignatureHash: createHash('sha256').update(lineSignatures.join('\n')).digest('hex').slice(0, 16),
    details: {
      productDiscount,
      shopVoucher,
      platformVoucher,
      fixedFee,
      serviceFee,
      paymentFee,
      affiliateFee,
      otherFees,
      totalFees,
      vat,
      pit,
      taxWithheld,
      shipping,
      refund,
    },
    feeTree,
  };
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
      readonly cursor?: { readonly windowIndex?: number; readonly pageNo?: number; readonly offsetInPage?: number } | null;
      readonly skipExistingSettled?: boolean;
      readonly forceResync?: boolean;
      readonly includePendingEstimates?: boolean;
      readonly skipPermissionProbe?: boolean;
      readonly scopeShopIds: ReadonlyArray<string>;
      readonly credentialsService?: ShopCredentialsService;
    }
  ): Promise<SyncShopFinanceResult> {
    const cleanShopId = String(params.shopId || '').trim();
    if (!cleanShopId) {
      throw new AnalyticsError('INVALID_SHOP_ID', 400, 'shopId is required');
    }

    let normalizedCursor: FinanceSyncCursor | null = null;
    if (params.cursor !== undefined && params.cursor !== null) {
      if (typeof params.cursor !== 'object' || Array.isArray(params.cursor)) {
        throw new AnalyticsError('INVALID_FINANCE_CURSOR', 400, 'Invalid finance sync cursor.');
      }
      const wIdx = params.cursor.windowIndex ?? 0;
      const pageNo = params.cursor.pageNo ?? 1;
      const offsetInPage = params.cursor.offsetInPage ?? 0;
      if (
        !Number.isInteger(wIdx) || wIdx < 0 || wIdx > 30 ||
        !Number.isInteger(pageNo) || pageNo < 1 || pageNo > 200 ||
        !Number.isInteger(offsetInPage) || offsetInPage < 0 || offsetInPage > 100
      ) {
        throw new AnalyticsError('INVALID_FINANCE_CURSOR', 400, 'Invalid finance sync cursor.');
      }
      normalizedCursor = { windowIndex: wIdx, pageNo, offsetInPage };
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
    let skippedAlreadySettledCount = 0;
    let detailFetchedCount = 0;
    let estimatedSyncedCount = 0;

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
            message: 'TikTok Seller Center finance sync operates strictly via the authorized Local Chrome Bridge queue. Core does not call external TikTok partner APIs directly.',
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
          skippedAlreadySettledCount: 0,
          hasMore: false,
          nextCursor: null,
          windowsTotal: 0,
          detailFetchedCount: 0,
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

      const isContinuation = Boolean(
        normalizedCursor &&
          (normalizedCursor.windowIndex > 0 || normalizedCursor.pageNo > 1 || normalizedCursor.offsetInPage > 0)
      );

      // Probe permission once at start of paginated manual sync (cron may skip upfront probe to save 1 API call)
      if (!isContinuation && params.skipPermissionProbe !== true) {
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
            skippedAlreadySettledCount: 0,
            hasMore: false,
            nextCursor: null,
            windowsTotal: 0,
            detailFetchedCount: 0,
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
      }

      const loadShopeeOrderFinanceState = async (batchOrderSns: ReadonlyArray<string>) => {
        const unique = Array.from(new Set(batchOrderSns.map((s) => s.trim()).filter(Boolean)));
        const existingOrders = new Set<string>();
        const finByOrderSn = new Map<string, Record<string, number | null>>();
        const obsMaxRevByOrderSn = new Map<string, number | null>();
        if (unique.length === 0) return { existingOrders, finByOrderSn, obsMaxRevByOrderSn };
        const jsonList = JSON.stringify(unique);
        const [ordRes, finRes, obsRes] = await Promise.all([
          db.prepare(
            "SELECT o.order_sn FROM json_each(?) AS j CROSS JOIN orders o ON o.order_sn = j.value WHERE o.channel = 'shopee' AND o.shop_id = ? AND o.currency = 'VND'"
          ).bind(jsonList, cleanShopId).all<{ order_sn: string }>(),
          db.prepare(
            `SELECT order_sn, finance_revision, actual_income_vnd, finance_event_at,
                    source_product_discount_vnd, source_shop_voucher_vnd, source_platform_voucher_vnd,
                    source_fixed_fee_vnd, source_service_fee_vnd, source_payment_fee_vnd,
                    source_affiliate_fee_vnd, source_other_fees_vnd, source_total_fees_vnd,
                    source_vat_vnd, source_pit_vnd, source_tax_withheld_vnd,
                    source_shipping_vnd, source_refund_vnd
               FROM order_financials
              WHERE shop_id = ? AND order_sn IN (SELECT value FROM json_each(?))`
          ).bind(cleanShopId, jsonList).all<Record<string, any>>(),
          db.prepare(
            "SELECT order_sn, MAX(expected_revision) AS max_rev FROM finance_order_observations WHERE channel = 'shopee' AND shop_id = ? AND observation_kind = 'BUYER_PAYMENT' AND order_sn IN (SELECT value FROM json_each(?)) GROUP BY order_sn"
          ).bind(cleanShopId, jsonList).all<{ order_sn: string; max_rev: number | null }>(),
        ]);
        for (const r of (ordRes?.results ?? [])) {
          if (r?.order_sn) existingOrders.add(String(r.order_sn));
        }
        for (const r of (finRes?.results ?? [])) {
          if (r?.order_sn) finByOrderSn.set(String(r.order_sn), r);
        }
        for (const r of (obsRes?.results ?? [])) {
          if (r?.order_sn) obsMaxRevByOrderSn.set(String(r.order_sn), r.max_rev ?? null);
        }
        return { existingOrders, finByOrderSn, obsMaxRevByOrderSn };
      };

      const releaseTimeByOrderSn = new Map<string, number>();
      const processShopeeEscrowOrder = async (
        orderSn: string,
        finRow: Record<string, number | null> | null,
        obsMaxRev: number | null,
        finByOrderSn: Map<string, Record<string, number | null>>,
        obsMaxRevByOrderSn: Map<string, number | null>,
        prefetchedDetail?: any
      ) => {
        try {
          const detail = prefetchedDetail ?? (await this.shopeeConnector.fetchOrderEscrowDetail(authCtx, orderSn));
          const income = detail?.order_income ?? detail;
          if (income?.escrow_amount === undefined || income?.escrow_amount === null || income?.escrow_amount === '') {
            skippedUnsettledCount++;
            return;
          }
          const escrowAmount = Math.round(Number(income.escrow_amount));
          if (!Number.isSafeInteger(escrowAmount)) {
            skippedUnsettledCount++;
            return;
          }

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
            return;
          }

          const expectedRevision = finRow ? Number(finRow.finance_revision) : 0;
          const hasBase = finRow !== null && finRow !== undefined && finRow.actual_income_vnd !== null && finRow.actual_income_vnd !== undefined;

          const {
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
            productDiscount,
            otherFees,
            totalFees,
            details,
            feeTree,
          } = extractShopeeEscrowBreakdown(income);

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

            const diffCol = (nextVal: number | null | undefined, prevVal: unknown): number | null => {
              if (nextVal === undefined || nextVal === null) return null;
              const prevNum = prevVal !== null && prevVal !== undefined ? Number(prevVal) : 0;
              return nextVal - prevNum;
            };
            const deltaAmount = escrowAmount - Number(finRow.actual_income_vnd);
            const deltaDetails: Record<string, number | null | undefined> = {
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
              ...(productDiscount !== undefined ? { productDiscount: diffCol(productDiscount, finRow.source_product_discount_vnd) } : {}),
              ...(otherFees !== undefined ? { otherFees: diffCol(otherFees, finRow.source_other_fees_vnd) } : {}),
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
              (totalFees !== null && (deltaDetails.totalFees !== 0 || finRow.source_total_fees_vnd === null)) ||
              (productDiscount !== undefined && productDiscount !== null && (deltaDetails.productDiscount !== 0 || finRow.source_product_discount_vnd === null)) ||
              (otherFees !== undefined && otherFees !== null && (deltaDetails.otherFees !== 0 || finRow.source_other_fees_vnd === null));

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

            if (res.applied) {
              syncedCount++;
              finByOrderSn.set(orderSn, {
                finance_revision: expectedRevision + 1,
                actual_income_vnd: escrowAmount,
                finance_event_at: eventOccurredAt,
                source_fixed_fee_vnd: fixedFee,
                source_service_fee_vnd: serviceFee,
                source_payment_fee_vnd: paymentFee,
                source_affiliate_fee_vnd: affiliateFee,
                source_vat_vnd: vat,
                source_pit_vnd: pit,
                source_tax_withheld_vnd: taxWithheld,
                source_shipping_vnd: shipping,
                source_shop_voucher_vnd: shopVoucher,
                source_platform_voucher_vnd: platformVoucher,
                source_refund_vnd: refund,
                source_total_fees_vnd: totalFees,
                source_product_discount_vnd: productDiscount ?? finRow?.source_product_discount_vnd ?? null,
                source_other_fees_vnd: otherFees ?? finRow?.source_other_fees_vnd ?? null,
              });
            }
            if (res.replayed) replayedCount++;
          }

          const buyerTotal = toSignedShopeeRaw(income?.buyer_total_amount);
          if (buyerTotal !== null && buyerTotal >= 0) {
            try {
              const obsRev = (obsMaxRev ?? -1) + 1;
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
              if (obsRes.applied) {
                observationCount++;
                obsMaxRevByOrderSn.set(orderSn, obsRev);
              }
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
      };

      const skipExistingSettled =
        params.sampleOrderSns && params.sampleOrderSns.length > 0
          ? false
          : params.forceResync === true
            ? false
            : params.skipExistingSettled !== false;

      let hasMore = false;
      let nextCursor: FinanceSyncCursor | null = null;
      let windowsTotal = 0;

      if (params.sampleOrderSns && params.sampleOrderSns.length > 0) {
        const candidateOrderSns = [...params.sampleOrderSns]
          .map((s) => String(s || '').trim())
          .filter(Boolean)
          .slice(0, maxLimit);
        const state = await loadShopeeOrderFinanceState(candidateOrderSns);
        for (const orderSn of candidateOrderSns) {
          if (!state.existingOrders.has(orderSn)) {
            skippedMissingOrderCount++;
            blockers.push({
              code: 'ORDER_NOT_FOUND',
              message: `Order ${orderSn} not found in D1 orders table; skipped to avoid batch failure.`,
              orderSn,
              shopId: cleanShopId,
            });
            continue;
          }
          detailFetchedCount++;
          await processShopeeEscrowOrder(
            orderSn,
            state.finByOrderSn.get(orderSn) ?? null,
            state.obsMaxRevByOrderSn.get(orderSn) ?? null,
            state.finByOrderSn,
            state.obsMaxRevByOrderSn
          );
        }
      } else {
        const SHOPEE_WINDOW_SEC = 14 * 24 * 60 * 60;
        const rangeFromSec = Math.floor(range.fromEpochMs / 1000);
        const rangeToSec = Math.floor(range.toEpochMsExclusive / 1000);
        const windows: Array<{ from: number; to: number }> = [];
        let curTo = rangeToSec;
        while (curTo > rangeFromSec && windows.length < 30) {
          const curFrom = Math.max(rangeFromSec, curTo - SHOPEE_WINDOW_SEC);
          windows.push({ from: curFrom, to: curTo });
          curTo = curFrom;
        }
        if (windows.length === 0) {
          windows.push({ from: rangeFromSec, to: rangeToSec });
        }
        windowsTotal = windows.length;

        const detailBudgetMax = Math.min(25, maxLimit);
        let wIdx = normalizedCursor?.windowIndex ?? 0;
        let pageNo = normalizedCursor?.pageNo ?? 1;
        let offsetInPage = normalizedCursor?.offsetInPage ?? 0;
        let listCallsUsed = 0;
        let stoppedByBudget = false;

        while (wIdx < windows.length) {
          if (listCallsUsed >= 4) {
            hasMore = true;
            nextCursor = { windowIndex: wIdx, pageNo, offsetInPage };
            break;
          }

          let listRes: any;
          try {
            listCallsUsed++;
            listRes = await this.shopeeConnector.fetchEscrowList(authCtx, {
              releaseTimeFrom: windows[wIdx].from,
              releaseTimeTo: windows[wIdx].to,
              pageSize: 100,
              pageNo,
            });
          } catch (err: any) {
            if (isContinuation) {
              const errStr = String(err?.shopeeError || err?.message || '').toLowerCase();
              const msg = err?.shopeeMessage || err?.message || '';
              if (errStr.includes('permission') || errStr.includes('scope') || errStr.includes('forbidden') || errStr.includes('no_access')) {
                return {
                  shopId: cleanShopId,
                  channel: 'shopee',
                  syncStatus: 'PERMISSION_BLOCKED',
                  authority: 'PERMISSION_MISSING',
                  syncedCount,
                  replayedCount,
                  observationCount,
                  skippedUnsettledCount,
                  skippedMissingOrderCount,
                  skippedAlreadySettledCount,
                  hasMore: false,
                  nextCursor: null,
                  windowsTotal,
                  detailFetchedCount,
                  missingPermissions: [err?.shopeeError || 'error_permission'],
                  blockers: [
                    {
                      code: 'PERMISSION_BLOCKED',
                      message: msg || 'Shopee payment escrow API permission not granted to this partner app.',
                      shopId: cleanShopId,
                      missingPermission: err?.shopeeError,
                    },
                  ],
                };
              }
              if (errStr.includes('token') || errStr.includes('auth') || errStr.includes('expired')) {
                return {
                  shopId: cleanShopId,
                  channel: 'shopee',
                  syncStatus: 'REAUTH_REQUIRED',
                  authority: 'REAUTH_REQUIRED',
                  syncedCount,
                  replayedCount,
                  observationCount,
                  skippedUnsettledCount,
                  skippedMissingOrderCount,
                  skippedAlreadySettledCount,
                  hasMore: false,
                  nextCursor: null,
                  windowsTotal,
                  detailFetchedCount,
                  missingPermissions: [err?.shopeeError || 'error_auth'],
                  blockers: [
                    {
                      code: 'REAUTH_REQUIRED',
                      message: msg || 'Shopee token expired or unauthorized.',
                      shopId: cleanShopId,
                    },
                  ],
                };
              }
            }
            blockers.push({ code: 'ESCROW_LIST_FAILED', message: err.message, shopId: cleanShopId });
            hasMore = false;
            nextCursor = null;
            break;
          }

          const escrowList = Array.isArray(listRes?.escrow_list) ? listRes.escrow_list : [];
          const moreInWindow = Boolean(listRes?.more);
          const pageOrderSns: string[] = [];
          for (let j = 0; j < escrowList.length; j++) {
            const entry = escrowList[j];
            const sn = String(entry?.order_sn || '').trim();
            if (!sn) continue;
            const tsRaw = Number(entry?.escrow_release_time ?? entry?.payout_time);
            if (Number.isFinite(tsRaw) && tsRaw > 0) {
              releaseTimeByOrderSn.set(sn, Math.trunc(tsRaw * (tsRaw < 1e11 ? 1000 : 1)));
            }
            if (j >= offsetInPage) {
              pageOrderSns.push(sn);
            }
          }

          const state = await loadShopeeOrderFinanceState(pageOrderSns);

          for (let i = offsetInPage; i < escrowList.length; i++) {
            const orderSn = String(escrowList[i]?.order_sn || '').trim();
            if (!orderSn) continue;
            if (!state.existingOrders.has(orderSn)) {
              skippedMissingOrderCount++;
              blockers.push({
                code: 'ORDER_NOT_FOUND',
                message: `Order ${orderSn} not found in D1 orders table; skipped to avoid batch failure.`,
                orderSn,
                shopId: cleanShopId,
              });
              continue;
            }
            const finRow = state.finByOrderSn.get(orderSn) ?? null;
            const isSettled = Boolean(
              finRow &&
                Number(finRow.finance_revision) > 0 &&
                finRow.actual_income_vnd !== null &&
                finRow.actual_income_vnd !== undefined
            );
            if (skipExistingSettled && isSettled) {
              skippedAlreadySettledCount++;
              replayedCount++;
              continue;
            }
            if (detailFetchedCount >= detailBudgetMax) {
              hasMore = true;
              nextCursor = { windowIndex: wIdx, pageNo, offsetInPage: i };
              stoppedByBudget = true;
              break;
            }
            detailFetchedCount++;
            await processShopeeEscrowOrder(
              orderSn,
              finRow,
              state.obsMaxRevByOrderSn.get(orderSn) ?? null,
              state.finByOrderSn,
              state.obsMaxRevByOrderSn
            );
          }

          if (stoppedByBudget) break;

          offsetInPage = 0;
          if (moreInWindow && escrowList.length > 0 && pageNo < 200) {
            pageNo++;
          } else {
            wIdx++;
            pageNo = 1;
          }

          if (wIdx < windows.length && listCallsUsed >= 4) {
            hasMore = true;
            nextCursor = { windowIndex: wIdx, pageNo, offsetInPage: 0 };
            break;
          }
        }
      }

      if (params.includePendingEstimates === true && !hasMore && !(params.sampleOrderSns && params.sampleOrderSns.length > 0)) {
        const remainingBudget = Math.max(0, Math.min(12, Math.min(25, maxLimit) - detailFetchedCount));
        if (remainingBudget > 0) {
          const estRes = await this.syncPendingShopeeEstimatesInternal(db, authCtx, cleanShopId, {
            fromEpochMs: range.fromEpochMs,
            toEpochMsExclusive: range.toEpochMsExclusive,
            limit: remainingBudget,
          });
          detailFetchedCount += estRes.fetchedCount;
          estimatedSyncedCount += estRes.estimateCount;
          observationCount += estRes.observationCount;
          if (estRes.settledDetails.length > 0) {
            const settledState = await loadShopeeOrderFinanceState(estRes.settledDetails.map((d) => d.orderSn));
            for (const sItem of estRes.settledDetails) {
              await processShopeeEscrowOrder(
                sItem.orderSn,
                settledState.finByOrderSn.get(sItem.orderSn) ?? null,
                settledState.obsMaxRevByOrderSn.get(sItem.orderSn) ?? null,
                settledState.finByOrderSn,
                settledState.obsMaxRevByOrderSn,
                sItem.detail
              );
            }
          }
        }
      }

      return {
        shopId: cleanShopId,
        channel: 'shopee',
        syncStatus: blockers.length > 0 && syncedCount === 0 && replayedCount === 0 && estimatedSyncedCount === 0 ? 'PARTIAL' : 'OK',
        authority: 'GRANTED',
        syncedCount,
        replayedCount,
        observationCount,
        skippedUnsettledCount,
        skippedMissingOrderCount,
        skippedAlreadySettledCount,
        hasMore,
        nextCursor,
        windowsTotal,
        detailFetchedCount,
        estimatedSyncedCount,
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

      if (params.skipPermissionProbe !== true) {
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
      }

      try {
        const dedupedTx: any[] = [];
        const seenTxOccurrenceKey = new Set<string>();
        const appendBatchWithOccDedup = (rows: ReadonlyArray<any>) => {
          const batchOcc = new Map<string, number>();
          for (const tx of rows) {
            const orderSn = String(tx?.trade_order_id ?? tx?.order_no ?? '').trim();
            const txNo = String(tx?.transaction_number ?? '').trim();
            if (!orderSn || !txNo) continue;
            const baseKey = [
              orderSn,
              txNo,
              String(tx?.orderItem_no ?? tx?.order_item_no ?? ''),
              String(tx?.fee_type ?? ''),
              String(tx?.fee_name ?? ''),
              String(tx?.transaction_type ?? ''),
              String(tx?.amount ?? ''),
              String(tx?.paid_status ?? ''),
              String(tx?.transaction_date ?? tx?.created_at ?? ''),
            ].join('|');
            const occ = (batchOcc.get(baseKey) ?? 0) + 1;
            batchOcc.set(baseKey, occ);
            const occKey = `${baseKey}#${occ}`;
            if (seenTxOccurrenceKey.has(occKey)) continue;
            seenTxOccurrenceKey.add(occKey);
            dedupedTx.push(tx);
          }
        };

        const pageLimit = 100;
        for (let pageIdx = 0; pageIdx < 4; pageIdx++) {
          const offset = pageIdx * pageLimit;
          const txRes = await this.lazadaConnector.fetchTransactionDetails(authCtx, {
            startTime: range.from,
            endTime: range.to,
            limit: pageLimit,
            ...(pageIdx > 0 ? { offset } : {}),
          });
          const batchRows = Array.isArray(txRes?.data) ? txRes.data : [];
          if (batchRows.length === 0) break;
          appendBatchWithOccDedup(batchRows);
          if (batchRows.length < pageLimit) break;
        }

        const seenOrderSns = new Set<string>(
          dedupedTx
            .map((tx) => String(tx?.trade_order_id ?? tx?.order_no ?? '').trim())
            .filter(Boolean)
        );
        if (params.includePendingEstimates) {
          try {
            const pendingLzdRows = (
              await db
                .prepare(
                  `SELECT o.order_sn
                     FROM orders o
                     LEFT JOIN order_financials f ON f.channel = o.channel AND f.shop_id = o.shop_id AND f.order_sn = o.order_sn
                    WHERE o.channel = 'lazada' AND o.shop_id = ? AND o.currency = 'VND'
                      AND o.created_at >= ? AND o.created_at < ?
                      AND o.status NOT IN ('CANCELLED', 'CANCELED', 'IN_CANCEL', 'RETURNED', 'REFUNDED')
                      AND (f.finance_revision IS NULL OR f.finance_revision = 0 OR f.actual_income_vnd IS NULL)
                    ORDER BY o.created_at DESC
                    LIMIT 12`
                )
                .bind(cleanShopId, range.fromEpochMs, range.toEpochMsExclusive)
                .all<{ order_sn: string }>()
            )?.results ?? [];
            let tradeLookups = 0;
            for (const row of pendingLzdRows) {
              const sn = String(row?.order_sn || '').trim();
              if (!sn || seenOrderSns.has(sn)) continue;
              if (tradeLookups >= 8) break;
              tradeLookups++;
              const orderTxRes = await this.lazadaConnector.fetchTransactionDetails(authCtx, {
                startTime: range.from,
                endTime: range.to,
                tradeOrderId: sn,
                limit: 50,
              });
              const orderTxRows = Array.isArray(orderTxRes?.data) ? orderTxRes.data : [];
              if (orderTxRows.length > 0) {
                appendBatchWithOccDedup(orderTxRows);
                seenOrderSns.add(sn);
              }
            }
          } catch (_) {
            // Non-fatal bounded per-order pending scan
          }
        }

        const legacySimpleTxs: any[] = [];
        const lineTxsByOrder = new Map<string, any[]>();
        for (const tx of dedupedTx) {
          const orderSn = String(tx.trade_order_id ?? tx.order_no ?? '').trim();
          if (isLazadaLineItemTx(tx)) {
            const arr = lineTxsByOrder.get(orderSn) ?? [];
            arr.push(tx);
            lineTxsByOrder.set(orderSn, arr);
          } else {
            legacySimpleTxs.push(tx);
          }
        }

        for (const tx of legacySimpleTxs) {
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

        // Grouped real Lazada transaction lines per orderSn (settled paid lines + unpaid estimates)
        for (const [orderSn, orderLines] of lineTxsByOrder.entries()) {
          const d1Order = await db.prepare(
            "SELECT updated_at FROM orders WHERE channel = 'lazada' AND shop_id = ? AND order_sn = ? AND currency = 'VND' LIMIT 1"
          ).bind(cleanShopId, orderSn).first<{ updated_at?: number }>();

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
            const paidLines = orderLines.filter((tx) => isLazadaTxPaid(tx));
            const unpaidLines = orderLines.filter((tx) => !isLazadaTxPaid(tx));

            if (paidLines.length > 0) {
              const groupsByStatement = new Map<string, any[]>();
              for (const tx of paidLines) {
                const stKey =
                  [tx.statement, tx.transaction_date, tx.transaction_number]
                    .map((v) => String(v ?? '').trim())
                    .find(Boolean) || 'default';
                const list = groupsByStatement.get(stKey) ?? [];
                list.push(tx);
                groupsByStatement.set(stKey, list);
              }
              const parsedGroups = Array.from(groupsByStatement.entries())
                .map(([statementKey, lines]) => ({
                  statementKey,
                  stmtKeyHash: createHash('sha256').update(statementKey).digest('hex').slice(0, 8),
                  agg: aggregateLazadaTransactionLines(lines),
                }))
                .filter((g) => g.agg.hasAnyAmount)
                .sort((a, b) => a.agg.maxOccurredAt - b.agg.maxOccurredAt);

              for (const grp of parsedGroups) {
                const { agg, stmtKeyHash } = grp;
                if (agg.maxOccurredAt <= 0) {
                  skippedUnsettledCount++;
                  blockers.push({
                    code: 'MISSING_SOURCE_TIMESTAMP',
                    message: `Missing transaction_date for Lazada order ${orderSn}; skipped fail-closed.`,
                    orderSn,
                    shopId: cleanShopId,
                  });
                  continue;
                }

                const finRow = await db.prepare(
                  'SELECT finance_revision, actual_income_vnd, finance_event_at, source_vat_vnd, source_pit_vnd, source_tax_withheld_vnd FROM order_financials WHERE shop_id = ? AND order_sn = ?'
                ).bind(cleanShopId, orderSn).first<{
                  finance_revision: number;
                  actual_income_vnd: number | null;
                  finance_event_at: number | null;
                  source_vat_vnd: number | null;
                  source_pit_vnd: number | null;
                  source_tax_withheld_vnd: number | null;
                }>();
                const expectedRevision = finRow ? Number(finRow.finance_revision) : 0;
                const hasBase =
                  finRow !== null &&
                  finRow !== undefined &&
                  finRow.actual_income_vnd !== null &&
                  finRow.actual_income_vnd !== undefined;

                const stmtPrefix = `lazada_stmtgrp_${orderSn}_${stmtKeyHash}_`;
                const sourceEventId = `${stmtPrefix}${agg.lineSignatureHash}`;
                const existingEv = await db.prepare(
                  "SELECT event_kind FROM finance_source_events WHERE channel = 'lazada' AND shop_id = ? AND order_sn = ? AND source_event_id = ? LIMIT 1"
                ).bind(cleanShopId, orderSn, sourceEventId).first<{ event_kind: 'INITIAL_SETTLEMENT' | 'ADJUSTMENT' }>();

                let writeOccurredAt = agg.maxOccurredAt;
                if (existingEv) {
                  // sourceEventId hashes stmtKeyHash + exact sorted lineSignatureHash; avoid recomputing revision-1 self-heal deltas on replay
                  replayedCount++;
                } else {
                  let writeAmountVnd = agg.netAmountVnd;
                  let writeDetails: any = agg.details;
                  const eventKind: 'INITIAL_SETTLEMENT' | 'ADJUSTMENT' = hasBase
                    ? 'ADJUSTMENT'
                    : 'INITIAL_SETTLEMENT';

                  if (hasBase) {
                    const priorSameStmtRows = (
                      await db
                        .prepare(
                          `SELECT amount_vnd,
                                  source_product_discount_vnd, source_shop_voucher_vnd, source_platform_voucher_vnd,
                                  source_fixed_fee_vnd, source_service_fee_vnd, source_payment_fee_vnd,
                                  source_affiliate_fee_vnd, source_other_fees_vnd, source_total_fees_vnd,
                                  source_vat_vnd, source_pit_vnd, source_tax_withheld_vnd,
                                  source_shipping_vnd, source_refund_vnd
                             FROM finance_source_events
                            WHERE channel = 'lazada' AND shop_id = ? AND order_sn = ? AND source_event_id LIKE ?`
                        )
                        .bind(cleanShopId, orderSn, `${stmtPrefix}%`)
                        .all<Record<string, number | null>>()
                    )?.results ?? [];

                    if (priorSameStmtRows.length > 0) {
                      // Late line posted under an already-synced statement: emit delta only so statement totals never double-count.
                      let prevAmt = 0;
                      const sumCol = (col: string) =>
                        priorSameStmtRows.reduce<number | null>((acc, r) => {
                          const v = r[col];
                          return v !== null && v !== undefined ? (acc ?? 0) + Number(v) : acc;
                        }, null);
                      for (const r of priorSameStmtRows) prevAmt += Number(r.amount_vnd ?? 0);
                      writeAmountVnd = agg.netAmountVnd - prevAmt;
                      const deltaField = (val: number | null, col: string) => {
                        if (val === null) return null;
                        const prev = sumCol(col);
                        return prev === null ? val : val - prev;
                      };
                      writeDetails = {
                        productDiscount: deltaField(agg.details.productDiscount, 'source_product_discount_vnd'),
                        shopVoucher: deltaField(agg.details.shopVoucher, 'source_shop_voucher_vnd'),
                        platformVoucher: deltaField(agg.details.platformVoucher, 'source_platform_voucher_vnd'),
                        fixedFee: deltaField(agg.details.fixedFee, 'source_fixed_fee_vnd'),
                        serviceFee: deltaField(agg.details.serviceFee, 'source_service_fee_vnd'),
                        paymentFee: deltaField(agg.details.paymentFee, 'source_payment_fee_vnd'),
                        affiliateFee: deltaField(agg.details.affiliateFee, 'source_affiliate_fee_vnd'),
                        otherFees: deltaField(agg.details.otherFees, 'source_other_fees_vnd'),
                        totalFees: deltaField(agg.details.totalFees, 'source_total_fees_vnd'),
                        vat: deltaField(agg.details.vat, 'source_vat_vnd'),
                        pit: deltaField(agg.details.pit, 'source_pit_vnd'),
                        taxWithheld: deltaField(agg.details.taxWithheld, 'source_tax_withheld_vnd'),
                        shipping: deltaField(agg.details.shipping, 'source_shipping_vnd'),
                        refund: deltaField(agg.details.refund, 'source_refund_vnd'),
                      };
                    } else {
                      const priorGroupedEv = await db.prepare(
                        "SELECT 1 FROM finance_source_events WHERE channel = 'lazada' AND shop_id = ? AND order_sn = ? AND (source_event_id LIKE 'lazada_stmtgrp_%' OR source_event_id LIKE 'lazada_ord_%') LIMIT 1"
                      ).bind(cleanShopId, orderSn).first();
                      if (!priorGroupedEv) {
                        // Self-heal order where earlier ungrouped lazada_stmt_<txNo> collided mid-order
                        writeAmountVnd = agg.netAmountVnd - Number(finRow!.actual_income_vnd ?? 0);
                        writeDetails = {
                          ...(finRow!.source_vat_vnd !== null && agg.details.vat !== null
                            ? { vat: agg.details.vat - Number(finRow!.source_vat_vnd) }
                            : {}),
                          ...(finRow!.source_pit_vnd !== null && agg.details.pit !== null
                            ? { pit: agg.details.pit - Number(finRow!.source_pit_vnd) }
                            : {}),
                          ...(finRow!.source_tax_withheld_vnd !== null && agg.details.taxWithheld !== null
                            ? { taxWithheld: agg.details.taxWithheld - Number(finRow!.source_tax_withheld_vnd) }
                            : {}),
                        };
                      }
                    }
                    if (finRow!.finance_event_at && writeOccurredAt <= Number(finRow!.finance_event_at)) {
                      writeOccurredAt = Number(finRow!.finance_event_at) + 1;
                    }
                  }

                  const refToken = agg.firstTxNo || agg.lineSignatureHash;
                  const sourceRef = `lazada_statement:${refToken}`;
                  const sourceDigest = createHash('sha256')
                    .update(JSON.stringify({
                      channel: 'lazada',
                      shopId: cleanShopId,
                      orderSn,
                      sourceEventId,
                      amountVnd: writeAmountVnd,
                      details: writeDetails,
                      occurredAt: writeOccurredAt,
                    }))
                    .digest('hex');

                  const res = await this.analyticsService.recordSourceSettlementEvent(db, {
                    channel: 'lazada',
                    shopId: cleanShopId,
                    orderSn,
                    sourceEventId,
                    sourceDigest,
                    sourceRef,
                    eventKind,
                    amountVnd: writeAmountVnd,
                    occurredAt: writeOccurredAt,
                    expectedRevision,
                    scopeShopIds: [cleanShopId],
                    details: writeDetails,
                    feeTree: agg.feeTree,
                  });
                  if (res.applied) syncedCount++;
                  if (res.replayed) replayedCount++;
                }

                if (agg.buyerSalesCredit !== null && agg.buyerSalesCredit > 0) {
                  const buyerRow = await db.prepare(
                    "SELECT amount_vnd, observed_at, expected_revision FROM finance_order_observations WHERE channel = 'lazada' AND shop_id = ? AND order_sn = ? AND observation_kind = 'BUYER_PAYMENT' ORDER BY expected_revision DESC LIMIT 1"
                  ).bind(cleanShopId, orderSn).first<{ amount_vnd: number | null; observed_at: number; expected_revision: number }>();
                  if (!buyerRow || buyerRow.amount_vnd !== agg.buyerSalesCredit) {
                    const bRev = (buyerRow?.expected_revision ?? -1) + 1;
                    const bObsAt = Math.max(1, writeOccurredAt, (buyerRow?.observed_at ?? 0) + 1, Date.now());
                    const bObsRes = await this.analyticsService.recordSourceFinanceObservation(db, {
                      channel: 'lazada',
                      shopId: cleanShopId,
                      orderSn,
                      observationKind: 'BUYER_PAYMENT',
                      sourceEventId: `lazada_buyer_${orderSn}_r${bRev}`,
                      sourceDigest: createHash('sha256').update(`lazada_buyer:${cleanShopId}:${orderSn}:${agg.buyerSalesCredit}:${bRev}`).digest('hex'),
                      sourceRef: `lazada_order:${orderSn}`,
                      amountVnd: agg.buyerSalesCredit,
                      observedAt: bObsAt,
                      expectedRevision: bRev,
                      scopeShopIds: [cleanShopId],
                    });
                    if (bObsRes.applied) observationCount++;
                  }
                }
              }
            } else if (unpaidLines.length > 0 && params.includePendingEstimates !== false) {
              const finRow = await db.prepare(
                'SELECT finance_revision, actual_income_vnd, source_ref FROM order_financials WHERE shop_id = ? AND order_sn = ?'
              ).bind(cleanShopId, orderSn).first<{ finance_revision: number; actual_income_vnd: number | null; source_ref: string | null }>();
              if (finRow && finRow.actual_income_vnd !== null && finRow.actual_income_vnd !== undefined) {
                continue;
              }
              const agg = aggregateLazadaTransactionLines(unpaidLines);
              if (!agg.hasAnyAmount) {
                skippedUnsettledCount++;
                continue;
              }
              const baseObsAt = agg.maxOccurredAt > 0 ? agg.maxOccurredAt : Number(d1Order.updated_at || Date.now());
              let anyEstRecorded = false;

              const canRecordEstimate = agg.netAmountVnd > 0 || (agg.buyerSalesCredit !== null && agg.buyerSalesCredit > 0 && agg.netAmountVnd !== 0);
              if (canRecordEstimate) {
                const estRow = await db.prepare(
                  "SELECT amount_vnd, observed_at, expected_revision FROM finance_order_observations WHERE channel = 'lazada' AND shop_id = ? AND order_sn = ? AND observation_kind = 'SELLER_ESTIMATE' ORDER BY expected_revision DESC LIMIT 1"
                ).bind(cleanShopId, orderSn).first<{ amount_vnd: number | null; observed_at: number; expected_revision: number }>();
                if (!estRow || estRow.amount_vnd !== agg.netAmountVnd) {
                  const eRev = (estRow?.expected_revision ?? -1) + 1;
                  const eObsAt = Math.max(1, baseObsAt, (estRow?.observed_at ?? 0) + 1, Date.now());
                  const estObs = await this.analyticsService.recordSourceFinanceObservation(db, {
                    channel: 'lazada',
                    shopId: cleanShopId,
                    orderSn,
                    observationKind: 'SELLER_ESTIMATE',
                    sourceEventId: `lazada_est_${orderSn}_r${eRev}`,
                    sourceDigest: createHash('sha256').update(`lazada_est:${cleanShopId}:${orderSn}:${agg.netAmountVnd}:${eRev}`).digest('hex'),
                    sourceRef: `lazada_estimate:${orderSn}`,
                    amountVnd: agg.netAmountVnd,
                    observedAt: eObsAt,
                    expectedRevision: eRev,
                    scopeShopIds: [cleanShopId],
                  });
                  if (estObs.applied) anyEstRecorded = true;
                }
              }

              if (agg.buyerSalesCredit !== null && agg.buyerSalesCredit > 0) {
                const buyerRow = await db.prepare(
                  "SELECT amount_vnd, observed_at, expected_revision FROM finance_order_observations WHERE channel = 'lazada' AND shop_id = ? AND order_sn = ? AND observation_kind = 'BUYER_PAYMENT' ORDER BY expected_revision DESC LIMIT 1"
                ).bind(cleanShopId, orderSn).first<{ amount_vnd: number | null; observed_at: number; expected_revision: number }>();
                if (!buyerRow || buyerRow.amount_vnd !== agg.buyerSalesCredit) {
                  const bRev = (buyerRow?.expected_revision ?? -1) + 1;
                  const bObsAt = Math.max(1, baseObsAt, (buyerRow?.observed_at ?? 0) + 1, Date.now());
                  const bObs = await this.analyticsService.recordSourceFinanceObservation(db, {
                    channel: 'lazada',
                    shopId: cleanShopId,
                    orderSn,
                    observationKind: 'BUYER_PAYMENT',
                    sourceEventId: `lazada_buyer_${orderSn}_r${bRev}`,
                    sourceDigest: createHash('sha256').update(`lazada_buyer:${cleanShopId}:${orderSn}:${agg.buyerSalesCredit}:${bRev}`).digest('hex'),
                    sourceRef: `lazada_order:${orderSn}`,
                    amountVnd: agg.buyerSalesCredit,
                    observedAt: bObsAt,
                    expectedRevision: bRev,
                    scopeShopIds: [cleanShopId],
                  });
                  if (bObs.applied) observationCount++;
                }
              }

              const hasBreakdown = Object.values(agg.details).some((v) => v !== null && v !== undefined);
              if (hasBreakdown) {
                const bdRes = await this.analyticsService.recordEstimatedOrderBreakdown(db, {
                  channel: 'lazada',
                  shopId: cleanShopId,
                  orderSn,
                  estimatedIncomeVnd: canRecordEstimate ? agg.netAmountVnd : null,
                  details: agg.details,
                  observedAt: Math.max(1, baseObsAt, Date.now()),
                  scopeShopIds: [cleanShopId],
                });
                if (bdRes.updated) anyEstRecorded = true;
              }

              if (anyEstRecorded) {
                estimatedSyncedCount++;
              } else {
                skippedUnsettledCount++;
              }
            } else {
              skippedUnsettledCount++;
            }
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
        syncStatus: blockers.length > 0 && syncedCount === 0 && replayedCount === 0 && estimatedSyncedCount === 0 ? 'PARTIAL' : 'OK',
        authority: 'GRANTED',
        syncedCount,
        replayedCount,
        observationCount,
        skippedUnsettledCount,
        skippedMissingOrderCount,
        estimatedSyncedCount,
        missingPermissions,
        blockers,
      };
    }

    throw new AnalyticsError('UNSUPPORTED_CHANNEL', 400, `Unsupported finance sync channel '${channel}'`);
  }

  private async recordShopeeOrderObservationsFromIncome(
    db: any,
    cleanShopId: string,
    orderSn: string,
    income: any,
    baseObservedAt: number,
    prev: {
      estAmount?: number | null;
      estObservedAt?: number | null;
      estMaxRev?: number | null;
      buyerAmount?: number | null;
      buyerObservedAt?: number | null;
      buyerMaxRev?: number | null;
    }
  ): Promise<{ estimateRecorded: boolean; buyerRecorded: boolean; breakdownRecorded: boolean }> {
    let estimateRecorded = false;
    let buyerRecorded = false;
    let breakdownRecorded = false;
    const rawEst = income?.escrow_amount ?? income?.estimated_escrow_amount;
    const estAmountNum =
      rawEst !== undefined && rawEst !== null && rawEst !== '' && Number.isSafeInteger(Math.round(Number(rawEst)))
        ? Math.round(Number(rawEst))
        : null;
    if (estAmountNum !== null) {
      const hasPrevEst = prev.estMaxRev !== null && prev.estMaxRev !== undefined;
      if (!hasPrevEst || prev.estAmount !== estAmountNum) {
        const nextRev = (prev.estMaxRev ?? -1) + 1;
        const obsAt = Math.max(1, baseObservedAt, (prev.estObservedAt ?? 0) + 1, Date.now());
        const sourceEventId = `shopee_est_${orderSn}_r${nextRev}`;
        const sourceDigest = createHash('sha256')
          .update(`shopee_est:${cleanShopId}:${orderSn}:${estAmountNum}:${nextRev}`)
          .digest('hex');
        const res = await this.analyticsService.recordSourceFinanceObservation(db, {
          channel: 'shopee',
          shopId: cleanShopId,
          orderSn,
          observationKind: 'SELLER_ESTIMATE',
          sourceEventId,
          sourceDigest,
          sourceRef: `shopee_estimate:${orderSn}`,
          amountVnd: estAmountNum,
          observedAt: obsAt,
          expectedRevision: nextRev,
          scopeShopIds: [cleanShopId],
        });
        if (res.applied) estimateRecorded = true;
      }
    }

    const rawBuyer = income?.buyer_total_amount;
    if (rawBuyer !== undefined && rawBuyer !== null && rawBuyer !== '') {
      const buyerAmount = Math.round(Number(rawBuyer));
      const hasPrevBuyer = prev.buyerMaxRev !== null && prev.buyerMaxRev !== undefined;
      if (Number.isSafeInteger(buyerAmount) && buyerAmount >= 0 && (!hasPrevBuyer || prev.buyerAmount !== buyerAmount)) {
        const nextRev = (prev.buyerMaxRev ?? -1) + 1;
        const obsAt = Math.max(1, baseObservedAt, (prev.buyerObservedAt ?? 0) + 1, Date.now());
        const sourceEventId = `shopee_buyer_${orderSn}_r${nextRev}`;
        const sourceDigest = createHash('sha256')
          .update(`shopee_buyer:${cleanShopId}:${orderSn}:${buyerAmount}:${nextRev}`)
          .digest('hex');
        const res = await this.analyticsService.recordSourceFinanceObservation(db, {
          channel: 'shopee',
          shopId: cleanShopId,
          orderSn,
          observationKind: 'BUYER_PAYMENT',
          sourceEventId,
          sourceDigest,
          sourceRef: `shopee_order:${orderSn}`,
          amountVnd: buyerAmount,
          observedAt: obsAt,
          expectedRevision: nextRev,
          scopeShopIds: [cleanShopId],
        });
        if (res.applied) buyerRecorded = true;
      }
    }

    const { details: estDetails } = extractShopeeEscrowBreakdown(income);
    const hasAnyBreakdownField = Object.values(estDetails).some((v) => v !== null && v !== undefined);
    if (hasAnyBreakdownField) {
      const bdObsAt = Math.max(1, baseObservedAt, (prev.estObservedAt ?? 0) + 1, Date.now());
      try {
        const bdRes = await this.analyticsService.recordEstimatedOrderBreakdown(db, {
          channel: 'shopee',
          shopId: cleanShopId,
          orderSn,
          estimatedIncomeVnd: estAmountNum,
          details: estDetails,
          observedAt: bdObsAt,
          scopeShopIds: [cleanShopId],
        });
        if (bdRes.updated) breakdownRecorded = true;
      } catch (err) {
        if (err instanceof AnalyticsError && err.code === 'MIGRATION_0017_REQUIRED') {
          throw err;
        }
      }
    }
    return { estimateRecorded, buyerRecorded, breakdownRecorded };
  }

  private async syncPendingShopeeEstimatesInternal(
    db: any,
    authCtx: ChannelAuthContext,
    cleanShopId: string,
    opts: { readonly fromEpochMs: number; readonly toEpochMsExclusive: number; readonly limit: number }
  ): Promise<{
    fetchedCount: number;
    estimateCount: number;
    observationCount: number;
    settledDetails: Array<{ orderSn: string; detail: any }>;
  }> {
    const scanLimit = Math.min(40, Math.max(opts.limit * 2, opts.limit));
    const candidates = (
      await db
        .prepare(
          `SELECT o.order_sn, o.status, o.updated_at,
                  f.source_ref AS est_breakdown_ref,
                  (SELECT e.amount_vnd FROM finance_order_observations e
                    WHERE e.channel = 'shopee' AND e.shop_id = o.shop_id AND e.order_sn = o.order_sn
                      AND e.observation_kind = 'SELLER_ESTIMATE'
                    ORDER BY e.expected_revision DESC LIMIT 1) AS est_amount_vnd,
                  (SELECT MAX(e.observed_at) FROM finance_order_observations e
                    WHERE e.channel = 'shopee' AND e.shop_id = o.shop_id AND e.order_sn = o.order_sn
                      AND e.observation_kind = 'SELLER_ESTIMATE') AS est_observed_at,
                  (SELECT MAX(e.expected_revision) FROM finance_order_observations e
                    WHERE e.channel = 'shopee' AND e.shop_id = o.shop_id AND e.order_sn = o.order_sn
                      AND e.observation_kind = 'SELLER_ESTIMATE') AS est_max_rev,
                  (SELECT b.amount_vnd FROM finance_order_observations b
                    WHERE b.channel = 'shopee' AND b.shop_id = o.shop_id AND b.order_sn = o.order_sn
                      AND b.observation_kind = 'BUYER_PAYMENT'
                    ORDER BY b.expected_revision DESC LIMIT 1) AS buyer_amount_vnd,
                  (SELECT MAX(b.observed_at) FROM finance_order_observations b
                    WHERE b.channel = 'shopee' AND b.shop_id = o.shop_id AND b.order_sn = o.order_sn
                      AND b.observation_kind = 'BUYER_PAYMENT') AS buyer_observed_at,
                  (SELECT MAX(b.expected_revision) FROM finance_order_observations b
                    WHERE b.channel = 'shopee' AND b.shop_id = o.shop_id AND b.order_sn = o.order_sn
                      AND b.observation_kind = 'BUYER_PAYMENT') AS buyer_max_rev
             FROM orders o
             LEFT JOIN order_financials f ON f.channel = o.channel AND f.shop_id = o.shop_id AND f.order_sn = o.order_sn
            WHERE o.channel = 'shopee' AND o.shop_id = ? AND o.currency = 'VND'
              AND o.created_at >= ? AND o.created_at < ?
              AND o.status NOT IN ('CANCELLED', 'CANCELED', 'IN_CANCEL', 'RETURNED', 'REFUNDED')
              AND (f.finance_revision IS NULL OR f.finance_revision = 0 OR f.actual_income_vnd IS NULL)
            ORDER BY CASE WHEN est_max_rev IS NULL THEN 0 WHEN f.source_ref IS NULL OR f.source_ref NOT LIKE 'est_breakdown_v1:%' THEN 1 ELSE 2 END ASC, o.created_at DESC
            LIMIT ?`
        )
        .bind(cleanShopId, opts.fromEpochMs, opts.toEpochMsExclusive, scanLimit)
        .all()
    )?.results ?? [];

    let fetchedCount = 0;
    let estimateCount = 0;
    let observationCount = 0;
    const settledDetails: Array<{ orderSn: string; detail: any }> = [];

    for (const row of candidates) {
      if (fetchedCount >= opts.limit) break;
      const orderSn = String(row?.order_sn || '').trim();
      if (!orderSn) continue;
      const hasEstimate = row.est_max_rev !== null && row.est_max_rev !== undefined;
      const hasBreakdown = typeof row?.est_breakdown_ref === 'string' && row.est_breakdown_ref.startsWith('est_breakdown_v1:');
      const status = String(row?.status || '').toUpperCase();
      const updatedMs = Number(row?.updated_at || 0);
      const lastEstMs = Number(row?.est_observed_at || 0);
      if (hasEstimate && hasBreakdown && status !== 'COMPLETED' && updatedMs <= lastEstMs + 60_000) {
        continue;
      }

      fetchedCount++;
      try {
        const detail = await this.shopeeConnector.fetchOrderEscrowDetail(authCtx, orderSn);
        const income = detail?.order_income ?? detail;
        const relRaw = Number(income?.escrow_release_time ?? income?.occurred_at);
        const hasValidRelease = Number.isFinite(relRaw) && relRaw > 0;
        const estRaw = income?.escrow_amount;
        const hasValidEscrow = estRaw !== undefined && estRaw !== null && estRaw !== '' && Number.isSafeInteger(Math.round(Number(estRaw)));

        if (status === 'COMPLETED' && hasValidRelease && hasValidEscrow) {
          settledDetails.push({ orderSn, detail });
          continue;
        }

        const obsRes = await this.recordShopeeOrderObservationsFromIncome(db, cleanShopId, orderSn, income, updatedMs || Date.now(), {
          estAmount: row.est_amount_vnd ?? null,
          estObservedAt: row.est_observed_at ?? null,
          estMaxRev: row.est_max_rev ?? null,
          buyerAmount: row.buyer_amount_vnd ?? null,
          buyerObservedAt: row.buyer_observed_at ?? null,
          buyerMaxRev: row.buyer_max_rev ?? null,
        });
        if (obsRes.estimateRecorded || obsRes.breakdownRecorded) estimateCount++;
        if (obsRes.buyerRecorded) observationCount++;
      } catch (err) {
        if (err instanceof AnalyticsError && err.code === 'MIGRATION_0017_REQUIRED') {
          throw err;
        }
        // Non-fatal per-order estimate failure: do not fail batch or cron cycle
      }
    }

    return { fetchedCount, estimateCount, observationCount, settledDetails };
  }

  /** Event-driven single-order Shopee finance sync (webhook handler via waitUntil). */
  async syncSingleShopeeOrderFinance(
    db: any,
    shopId: string,
    orderSn: string,
    credentialsService?: ShopCredentialsService
  ): Promise<{ settled: boolean; estimated: boolean; skipped: boolean }> {
    const cleanShopId = String(shopId || '').trim();
    const cleanOrderSn = String(orderSn || '').trim();
    const credSvc = credentialsService ?? this.credentialsService;
    if (!cleanShopId || !cleanOrderSn || !credSvc) {
      return { settled: false, estimated: false, skipped: true };
    }
    const shopRow = await db
      .prepare("SELECT channel, environment, auth_status FROM shops WHERE shop_id = ? AND channel = 'shopee' LIMIT 1")
      .bind(cleanShopId)
      .first<{ channel: string; environment: string; auth_status: string }>();
    if (!shopRow || shopRow.environment === 'test' || shopRow.auth_status !== 'ACTIVE') {
      return { settled: false, estimated: false, skipped: true };
    }
    const ord = await db
      .prepare(
        `SELECT o.status, o.updated_at, f.finance_revision, f.actual_income_vnd
           FROM orders o
           LEFT JOIN order_financials f ON f.channel = o.channel AND f.shop_id = o.shop_id AND f.order_sn = o.order_sn
          WHERE o.channel = 'shopee' AND o.shop_id = ? AND o.order_sn = ? AND o.currency = 'VND' LIMIT 1`
      )
      .bind(cleanShopId, cleanOrderSn)
      .first<{ status: string; updated_at: number; finance_revision: number | null; actual_income_vnd: number | null }>();
    if (!ord) return { settled: false, estimated: false, skipped: true };

    const st = String(ord.status || '').toUpperCase();
    if (['CANCELLED', 'CANCELED', 'IN_CANCEL', 'RETURNED', 'REFUNDED'].includes(st)) {
      return { settled: false, estimated: false, skipped: true };
    }
    const alreadySettled = Number(ord.finance_revision || 0) > 0 && ord.actual_income_vnd !== null && ord.actual_income_vnd !== undefined;
    if (alreadySettled) {
      return { settled: false, estimated: false, skipped: true };
    }

    const decrypted = await credSvc.getDecryptedShop(db, 'shopee', cleanShopId);
    if (!decrypted || !decrypted.credentials.partnerKey) {
      return { settled: false, estimated: false, skipped: true };
    }
    const authCtx: ChannelAuthContext = {
      channelId: 'shopee',
      shopId: cleanShopId,
      credentials: decrypted.credentials,
      tokens: decrypted.tokens,
    };

    try {
      const detail = await this.shopeeConnector.fetchOrderEscrowDetail(authCtx, cleanOrderSn);
      const income = detail?.order_income ?? detail;
      const relRaw = Number(income?.escrow_release_time ?? income?.occurred_at);
      const hasRelease = Number.isFinite(relRaw) && relRaw > 0;
      if (st === 'COMPLETED' && hasRelease) {
        const res = await this.syncShopFinance(db, {
          shopId: cleanShopId,
          channel: 'shopee',
          sampleOrderSns: [cleanOrderSn],
          scopeShopIds: [cleanShopId],
          credentialsService: credSvc,
          skipPermissionProbe: true,
        });
        return { settled: res.syncedCount > 0, estimated: false, skipped: res.syncedCount === 0 };
      }

      const [estRow, buyerRow] = await Promise.all([
        db.prepare(
          "SELECT amount_vnd, observed_at, expected_revision FROM finance_order_observations WHERE channel = 'shopee' AND shop_id = ? AND order_sn = ? AND observation_kind = 'SELLER_ESTIMATE' ORDER BY expected_revision DESC LIMIT 1"
        ).bind(cleanShopId, cleanOrderSn).first<{ amount_vnd: number | null; observed_at: number; expected_revision: number }>(),
        db.prepare(
          "SELECT amount_vnd, observed_at, expected_revision FROM finance_order_observations WHERE channel = 'shopee' AND shop_id = ? AND order_sn = ? AND observation_kind = 'BUYER_PAYMENT' ORDER BY expected_revision DESC LIMIT 1"
        ).bind(cleanShopId, cleanOrderSn).first<{ amount_vnd: number | null; observed_at: number; expected_revision: number }>(),
      ]);
      const obsRes = await this.recordShopeeOrderObservationsFromIncome(db, cleanShopId, cleanOrderSn, income, Number(ord.updated_at || Date.now()), {
        estAmount: estRow?.amount_vnd ?? null,
        estObservedAt: estRow?.observed_at ?? null,
        estMaxRev: estRow?.expected_revision ?? null,
        buyerAmount: buyerRow?.amount_vnd ?? null,
        buyerObservedAt: buyerRow?.observed_at ?? null,
        buyerMaxRev: buyerRow?.expected_revision ?? null,
      });
      const isEstimated = obsRes.estimateRecorded || obsRes.breakdownRecorded;
      return { settled: false, estimated: isEstimated, skipped: !isEstimated && !obsRes.buyerRecorded };
    } catch {
      return { settled: false, estimated: false, skipped: true };
    }
  }
}
