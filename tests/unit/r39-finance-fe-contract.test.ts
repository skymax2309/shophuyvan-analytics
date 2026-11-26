import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const WORKTREE_ROOT = path.resolve(import.meta.dirname, '../..');
const salesJs = readFileSync(path.join(WORKTREE_ROOT, 'apps/fe/js/analytics/sales-report.js'), 'utf8').replace(/\r\n/g, '\n');
const fulfillJs = readFileSync(path.join(WORKTREE_ROOT, 'apps/fe/js/orders/order-fulfillment.js'), 'utf8').replace(/\r\n/g, '\n');
const hydrateJs = readFileSync(path.join(WORKTREE_ROOT, 'apps/fe/js/dashboard/omihub-live-hydrate.js'), 'utf8').replace(/\r\n/g, '\n');

describe('R39 Finance Frontend Contract & Elimination of Obsolete Manual Settlement', () => {
  it('TC-FE-01: sales-report.js completely eliminates manual settlement modal and endpoint', () => {
    // Assert obsolete manual settlement modal and submit endpoint are gone
    assert.equal(salesJs.includes('r35-modal-settlement'), false, 'Must not contain r35-modal-settlement');
    assert.equal(salesJs.includes('r35-btn-open-settlement'), false, 'Must not contain r35-btn-open-settlement');
    assert.equal(salesJs.includes('submitSettlement'), false, 'Must not contain submitSettlement');
    assert.equal(salesJs.includes('/api/v1/analytics/settlements'), false, 'Must not contain POST /api/v1/analytics/settlements');
  });

  it('TC-FE-02: sales-report.js exposes locked finance authority and sync APIs', () => {
    assert.ok(salesJs.includes('openFinanceAuthorityPanel'));
    assert.ok(salesJs.includes('syncFinanceData'));
    assert.ok(salesJs.includes('syncTikTokLocalFinance'));
    assert.ok(salesJs.includes('r35-btn-finance-authority'));
    assert.ok(salesJs.includes('r35-btn-sync-finance'));
    assert.ok(salesJs.includes('r35-btn-sync-tiktok-finance'));
    assert.ok(salesJs.includes('/api/local/tiktok/finance/sync'));
    assert.ok(salesJs.includes('/api/v1/analytics/finance-authority'));
    assert.ok(salesJs.includes('/api/v1/analytics/sync-finance'));
  });

  it('TC-FE-03: sales-report.js renders 4 normalized settlement tabs and all 14 cashflow fields without double negative', async () => {
    // Check that all 14 fields of sourceBreakdown are present in the script
    const fourteenFields = [
      'productDiscount', 'shopVoucher', 'platformVoucher', 'fixedFee',
      'serviceFee', 'paymentFee', 'affiliateFee', 'otherFees',
      'totalFees', 'vat', 'pit', 'taxWithheld', 'shipping', 'refund'
    ];
    for (const f of fourteenFields) {
      assert.ok(salesJs.includes(`cf-${f}`), `Missing cashflow breakdown row for ${f}`);
    }

    // Run in VM to verify DOM rendering
    const rootEl = { id: 'sales-report-dynamic-root', className: '', innerHTML: '' };
    const win: any = {
      localStorage: { getItem: () => 'fake-token' },
      __OMIHUB_LIVE_STATE__: { shops: [{ shop_id: 'shopA', shop_name: 'Shop A' }] },
      omihubLiveApi: {
        async request(_m: string, reqPath: string) {
          if (reqPath.includes('/overview')) {
            return {
              ok: true,
              status: 200,
              json: {
                success: true,
                data: {
                  totalOrders: 10,
                  totalGmv: 1500000,
                  settlementStatus: 'PENDING',
                  gmvSourceStatus: 'ORDER_GMV_UNRECONCILED',
                  netPayout: null,
                  actualIncomeSubtotal: 1200000,
                  buyerPaidSubtotal: 1450000,
                  estimatedIncomeSubtotal: 1250000,
                  cogsSubtotal: 800000,
                  operatingCostsSubtotal: 50000,
                  actualProfitSubtotal: 350000,
                  estimatedProfitSubtotal: 400000,
                  settledOrdersCount: 8,
                  unverifiedCreatedAtCount: 1,
                  missingPriceOrderCount: 0,
                  coverage: {
                    totalOrders: 10,
                    actualIncomeCount: 8,
                    missingActualIncomeCount: 2,
                    missingCogsCount: 0,
                  },
                  timeSeries: [{ date: '2026-11-26', orders: 10, gmv: 1500000, profit: 350000 }],
                  byChannel: [{ channel: 'shopee', orders: 10, gmv: 1500000, netPayout: 1200000 }]
                }
              }
            };
          }
          if (reqPath.includes('/cashflow')) {
            return {
              ok: true,
              status: 200,
              json: {
                success: true,
                data: {
                  totalOrders: 10,
                  gmvAmount: 1500000,
                  buyerPaidSubtotal: 1450000,
                  actualIncomeSubtotal: 1200000,
                  estimatedIncomeSubtotal: 1250000,
                  cogsSubtotal: 800000,
                  operatingCostsSubtotal: 50000,
                  actualProfitSubtotal: 350000,
                  estimatedProfitSubtotal: 400000,
                  settlementStatus: 'PENDING',
                  sourceBreakdown: {
                    productDiscount: { amount: -28170, subtotal: -28170, knownOrders: 10, missingOrders: 0 },
                    shopVoucher: { amount: -10000, subtotal: -10000, knownOrders: 10, missingOrders: 0 },
                    platformVoucher: { amount: 5000, subtotal: 5000, knownOrders: 10, missingOrders: 0 },
                    fixedFee: { amount: -15000, subtotal: -15000, knownOrders: 10, missingOrders: 0 },
                    serviceFee: { amount: -12000, subtotal: -12000, knownOrders: 10, missingOrders: 0 },
                    paymentFee: { amount: -8000, subtotal: -8000, knownOrders: 10, missingOrders: 0 },
                    affiliateFee: { amount: 0, subtotal: 0, knownOrders: 10, missingOrders: 0 },
                    otherFees: { amount: 0, subtotal: 0, knownOrders: 10, missingOrders: 0 },
                    totalFees: { amount: -35000, subtotal: -35000, knownOrders: 10, missingOrders: 0 },
                    vat: { amount: -1500, subtotal: -1500, knownOrders: 10, missingOrders: 0 },
                    pit: { amount: 0, subtotal: 0, knownOrders: 10, missingOrders: 0 },
                    taxWithheld: { amount: -1500, subtotal: -1500, knownOrders: 10, missingOrders: 0 },
                    shipping: { amount: 0, subtotal: 0, knownOrders: 10, missingOrders: 0 },
                    refund: { amount: 0, subtotal: 0, knownOrders: 10, missingOrders: 0 },
                  },
                  coverage: {
                    totalOrders: 10,
                    actualIncomeCount: 8,
                    missingActualIncomeCount: 2,
                    missingCogsCount: 0,
                  }
                }
              }
            };
          }
          return { ok: true, status: 200, json: { success: true, data: [] } };
        }
      }
    };
    win.window = win;
    vm.runInNewContext(salesJs, {
      window: win,
      globalThis: win,
      document: {
        readyState: 'complete',
        getElementById: (id: string) => (id === 'sales-report-dynamic-root' ? rootEl : null),
        createElement: () => ({ id: '', className: '', innerHTML: '', querySelectorAll: () => [], appendChild: () => {} }),
        body: { appendChild: () => {} },
        addEventListener: () => {}
      },
      URL,
      URLSearchParams,
      setTimeout,
      clearTimeout
    });

    await win.OmiHubSalesReport.refresh();

    // Verify 4 tabs rendered
    assert.ok(rootEl.innerHTML.includes('data-settlement-tab="ALL"'));
    assert.ok(rootEl.innerHTML.includes('data-settlement-tab="PENDING_SETTLEMENT"'));
    assert.ok(rootEl.innerHTML.includes('data-settlement-tab="SETTLED"'));
    assert.ok(rootEl.innerHTML.includes('data-settlement-tab="CANCELLED"'));

    // Verify signed numbers render correctly without double negative
    assert.ok(rootEl.innerHTML.includes('-28.170 ₫') || rootEl.innerHTML.includes('-28.170'));
    assert.equal(rootEl.innerHTML.includes('--28.170'), false, 'Must NEVER prepend double negative sign!');

    // Verify badges (including partial-cohort notice when netPayout===null but actualIncomeSubtotal exists)
    assert.ok(rootEl.innerHTML.includes('data-settlement-badge="ORDER_GMV_UNRECONCILED"'));
    assert.ok(rootEl.innerHTML.includes('r35-coverage-badge'));
    assert.ok(rootEl.innerHTML.includes('Tiến độ đối soát: 8/10 đơn'));
    assert.ok(rootEl.innerHTML.includes('r35-missing-income-badge'));
    assert.ok(rootEl.innerHTML.includes('2 đơn chưa có quyết toán sàn'));
    assert.ok(rootEl.innerHTML.includes('Một phần (8/10)'));
    assert.equal(salesJs.includes("opsVal !== null ? formatVnd(opsVal) : 'Chưa có dữ liệu'"), true, 'Unknown operating costs must render Chưa có dữ liệu rather than 0 ₫');

    // Verify 8 KPI metrics exist
    assert.ok(rootEl.innerHTML.includes('id="metric-revenue"'));
    assert.ok(rootEl.innerHTML.includes('id="metric-buyer-paid"'));
    assert.ok(rootEl.innerHTML.includes('id="metric-net-payout"'));
    assert.ok(rootEl.innerHTML.includes('id="metric-estimated-income"'));
    assert.ok(rootEl.innerHTML.includes('id="metric-cogs"'));
    assert.ok(rootEl.innerHTML.includes('id="metric-ops-cost"'));
    assert.ok(rootEl.innerHTML.includes('id="metric-profit"'));
    assert.ok(rootEl.innerHTML.includes('id="metric-estimated-profit"'));

    // Test settlement tab normalization
    await win.OmiHubSalesReport.setSettlementTab('pending');
    assert.equal(win.OmiHubSalesReport.getState().settlementTab, 'PENDING_SETTLEMENT');
    await win.OmiHubSalesReport.setSettlementTab('settled');
    assert.equal(win.OmiHubSalesReport.getState().settlementTab, 'SETTLED');
    await win.OmiHubSalesReport.setSettlementTab('cancelled');
    assert.equal(win.OmiHubSalesReport.getState().settlementTab, 'CANCELLED');
    await win.OmiHubSalesReport.setSettlementTab('all');
    assert.equal(win.OmiHubSalesReport.getState().settlementTab, 'ALL');
  });

  it('TC-FE-04: omihub-live-hydrate.js normalizes presets and does not clobber D1 metrics', () => {
    assert.ok(hydrateJs.includes('normalizeFilterPreset'));
    assert.ok(hydrateJs.includes("filter === '7days'"));
    assert.ok(hydrateJs.includes("filter === '30days'"));
    assert.ok(hydrateJs.includes('window.OmiHubSalesReport.getState()._loaded'));
  });

  it('TC-FE-05: order-fulfillment.js renders on-demand order finance card with 2 tabs and revision list', () => {
    assert.ok(fulfillJs.includes('renderOrderDetailFinanceCard'));
    assert.ok(fulfillJs.includes('toggleOrderFinancePanel'));
    assert.ok(fulfillJs.includes('loadOrderFinanceDetail'));
    assert.ok(fulfillJs.includes('switchOrderFinanceTab'));
    assert.ok(fulfillJs.includes('/api/v1/analytics/order-finance-detail'));
    assert.ok(fulfillJs.includes('section-fin-buyer-'));
    assert.ok(fulfillJs.includes('section-fin-settle-'));
    assert.ok(fulfillJs.includes('nextBeforeRevision'));
    assert.ok(fulfillJs.includes('feeTree'));
  });

  it('TC-FE-06: aligns FE/BE DTO contracts (tab, totalQty/totalGmv/packedCount, masterSku, multi-shop sync, composite cache)', () => {
    assert.match(salesJs, /apiRequest\('GET',\s*'\/api\/v1\/analytics\/top-products',\s*\{\s*query:\s*\{\s*\.\.\.baseQuery,\s*tab:\s*state\.topStatus\s*\}/, 'top-products must send query.tab');
    assert.ok(salesJs.includes('item.totalQty'), 'top-products must read totalQty');
    assert.ok(salesJs.includes('item.totalGmv'), 'top-products must read totalGmv');
    assert.ok(salesJs.includes('st.packedCount'), 'staff-packing must read packedCount');
    assert.ok(salesJs.includes('resolveTargetShops'), 'sync must resolve explicit target shops instead of sending undefined shopId');
    const syncSection = salesJs.slice(salesJs.indexOf('async function syncFinanceData('));
    assert.equal(syncSection.includes("shopId: state.shopId !== 'all' ? state.shopId : undefined"), false, 'must never send shopId: undefined to sync-finance');
    assert.ok(salesJs.includes("id=\"metric-estimated-profit\" style=\"color:#475569;\">${escapeHtml(estimatedProfitVal !== null ? formatSignedVnd(estimatedProfitVal) : 'Chưa có dữ liệu')}"), 'metric-estimated-profit null state must render Chưa có dữ liệu');
    assert.ok(fulfillJs.includes('c.masterSku'), 'order-fulfillment must read masterSku');
    assert.ok(fulfillJs.includes('Number(c.unitCostVnd) * qty'), 'order-fulfillment must compute line cost when lineCostVnd absent');
    assert.ok(fulfillJs.includes('getOrderFinanceCacheKey'), 'orderFinanceCache must use composite channel:shopId:orderSn key');
    assert.ok(fulfillJs.includes('data-fin-action'), 'order finance actions must use data-* attributes and delegated listener');
  });
});
