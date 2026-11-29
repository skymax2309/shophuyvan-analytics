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

  it('TC-FE-02: sales-report.js exposes locked finance authority, paginated Shopee sync, and remote TikTok SYNC_FINANCE APIs', async () => {
    assert.ok(salesJs.includes('openFinanceAuthorityPanel'));
    assert.ok(salesJs.includes('syncFinanceData'));
    assert.ok(salesJs.includes('syncTikTokLocalFinance'));
    assert.ok(salesJs.includes('r35-btn-finance-authority'));
    assert.ok(salesJs.includes('r35-btn-sync-finance'));
    assert.ok(salesJs.includes('r35-btn-sync-tiktok-finance'));
    assert.ok(salesJs.includes('/api/v1/analytics/finance-authority'));
    assert.ok(salesJs.includes('/api/v1/analytics/sync-finance'));
    assert.ok(salesJs.includes('/api/v1/channels/tiktok/bridge/commands'));
    assert.ok(salesJs.includes("type: 'SYNC_FINANCE'"));
    assert.ok(salesJs.includes('d.hasMore === true && d.nextCursor'));
    assert.equal(salesJs.includes('127.0.0.1:19510/api/local/tiktok/finance/sync'), false, 'FE must queue remote SYNC_FINANCE command rather than calling localhost :19510 directly');

    // Runtime VM verification of paginated Shopee loop & remote TikTok SYNC_FINANCE polling
    const rootEl = { id: 'sales-report-dynamic-root', className: '', innerHTML: '' };
    const calls: Array<{ method: string; path: string; body?: any }> = [];
    const toasts: string[] = [];
    const win: any = {
      innerWidth: 390,
      localStorage: { getItem: () => 'fake-token' },
      showToast: (m: string) => toasts.push(m),
      __OMIHUB_LIVE_STATE__: {
        shops: [
          { shop_id: 'sp_1', channel: 'shopee', shop_name: 'Shopee 1' },
          { shop_id: 'tt_1', channel: 'tiktok', shop_name: 'TikTok 1' },
        ],
      },
      omihubLiveApi: {
        async request(m: string, reqPath: string, opts?: any) {
          calls.push({ method: m, path: reqPath, body: opts?.body });
          if (reqPath === '/api/v1/analytics/sync-finance') {
            if (!opts?.body?.cursor) {
              return {
                ok: true,
                status: 200,
                json: {
                  success: true,
                  data: {
                    syncStatus: 'OK',
                    syncedCount: 20,
                    replayedCount: 0,
                    skippedAlreadySettledCount: 2,
                    observationCount: 20,
                    hasMore: true,
                    nextCursor: { windowIndex: 0, pageNo: 1, offsetInPage: 20 },
                  },
                },
              };
            }
            return {
              ok: true,
              status: 200,
              json: {
                success: true,
                data: {
                  syncStatus: 'OK',
                  syncedCount: 5,
                  replayedCount: 1,
                  skippedAlreadySettledCount: 3,
                  observationCount: 5,
                  hasMore: false,
                  nextCursor: null,
                },
              },
            };
          }
          if (reqPath === '/api/v1/channels/tiktok/bridge/commands' && m === 'POST') {
            return {
              ok: true,
              status: 201,
              json: { success: true, data: { command: { id: '1795940000000_abcd1234', status: 'QUEUED', type: 'SYNC_FINANCE' } } },
            };
          }
          if (reqPath.startsWith('/api/v1/channels/tiktok/bridge/commands/')) {
            return {
              ok: true,
              status: 200,
              json: {
                success: true,
                data: {
                  command: {
                    id: '1795940000000_abcd1234',
                    status: 'COMPLETED',
                    result: { syncedCount: 4, settledCount: 4, replayedCount: 2 },
                  },
                },
              },
            };
          }
          return { ok: true, status: 200, json: { success: true, data: {} } };
        },
      },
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
        addEventListener: () => {},
      },
      URL,
      URLSearchParams,
      setTimeout,
      clearTimeout,
    });

    await win.OmiHubSalesReport.setChannelFilter('shopee');
    await win.OmiHubSalesReport.syncFinanceData();
    const syncCalls = calls.filter((c) => c.path === '/api/v1/analytics/sync-finance');
    assert.equal(syncCalls.length, 2, 'Should loop pagination until hasMore is false');
    assert.equal(syncCalls[0].body.cursor, undefined);
    assert.deepEqual(syncCalls[1].body.cursor, { windowIndex: 0, pageNo: 1, offsetInPage: 20 });

    await win.OmiHubSalesReport.setChannelFilter('tiktok');
    await win.OmiHubSalesReport.syncTikTokLocalFinance({ pollIntervalMs: 0, maxPolls: 3 });
    const postCmd = calls.find((c) => c.method === 'POST' && c.path === '/api/v1/channels/tiktok/bridge/commands');
    assert.ok(postCmd);
    assert.equal(postCmd.body.type, 'SYNC_FINANCE');
    assert.equal(postCmd.body.requestedFrom, 'mobile_web');
    assert.ok(toasts.some((t) => t.includes('+4 sự kiện mới, 4 đơn đã quyết toán, 2 đã khớp')));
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

  it('TC-FE-07: skips Lazada test shop in bulk sync, surfaces explicit test sandbox notice, and gives immediate + live inline progress for TikTok sync', async () => {
    const rootEl = { id: 'sales-report-dynamic-root', className: '', innerHTML: '' };
    const statusEl: any = {
      id: 'r35-finance-sync-status',
      attrs: {} as Record<string, string>,
      style: {} as Record<string, string>,
      innerHTML: '',
      setAttribute(k: string, v: string) { this.attrs[k] = v; },
    };
    const btnMarket: any = { id: 'r35-btn-sync-finance', disabled: false, style: {}, textContent: '' };
    const btnTikTok: any = { id: 'r35-btn-sync-tiktok-finance', disabled: false, style: {}, textContent: '' };
    const toasts: Array<{ msg: string; dur?: number }> = [];
    const calls: Array<{ method: string; path: string; body?: any }> = [];
    const statusSnapshots: Array<{ tone?: string; html: string }> = [];

    let resolvePostCmd: ((val: any) => void) | null = null;
    let pollStep = 0;

    const win: any = {
      innerWidth: 400,
      localStorage: { getItem: () => 'fake-token' },
      showToast: (msg: string, dur?: number) => toasts.push({ msg, dur }),
      __OMIHUB_LIVE_STATE__: {
        shops: [
          { shop_id: '200166591213', channel: 'lazada', shop_name: 'Lazada Test', environment: 'test' },
          { shop_id: '166563639', channel: 'shopee', shop_name: 'chihuy2309', environment: 'live' },
          { shop_id: '7494533412491856679', channel: 'tiktok', shop_name: 'Shop Huy Vân', environment: 'live' },
        ],
      },
      omihubLiveApi: {
        async request(m: string, reqPath: string, opts?: any) {
          calls.push({ method: m, path: reqPath, body: opts?.body });
          if (reqPath === '/api/v1/analytics/sync-finance') {
            return {
              ok: true,
              status: 200,
              json: {
                success: true,
                data: {
                  syncStatus: 'OK',
                  syncedCount: 2,
                  replayedCount: 67,
                  skippedAlreadySettledCount: 5,
                  observationCount: 0,
                  hasMore: false,
                  nextCursor: null,
                },
              },
            };
          }
          if (reqPath === '/api/v1/channels/tiktok/bridge/commands' && m === 'POST') {
            return new Promise((resolve) => {
              resolvePostCmd = resolve;
            });
          }
          if (reqPath.startsWith('/api/v1/channels/tiktok/bridge/commands/')) {
            pollStep++;
            statusSnapshots.push({ tone: statusEl.attrs['data-tone'], html: statusEl.innerHTML });
            if (pollStep === 1) {
              return { ok: true, status: 200, json: { success: true, data: { command: { id: 'cmd_tt_1', status: 'QUEUED' } } } };
            }
            if (pollStep === 2) {
              return { ok: true, status: 200, json: { success: true, data: { command: { id: 'cmd_tt_1', status: 'RUNNING' } } } };
            }
            return {
              ok: true,
              status: 200,
              json: {
                success: true,
                data: {
                  command: {
                    id: 'cmd_tt_1',
                    status: 'COMPLETED',
                    result: { syncedCount: 20, settledCount: 20, replayedCount: 0 },
                  },
                },
              },
            };
          }
          return { ok: true, status: 200, json: { success: true, data: {} } };
        },
      },
    };
    win.window = win;
    vm.runInNewContext(salesJs, {
      window: win,
      globalThis: win,
      document: {
        readyState: 'complete',
        getElementById: (id: string) => {
          if (id === 'sales-report-dynamic-root') return rootEl;
          if (id === 'r35-finance-sync-status') return statusEl;
          if (id === 'r35-btn-sync-finance') return btnMarket;
          if (id === 'r35-btn-sync-tiktok-finance') return btnTikTok;
          return null;
        },
        createElement: () => ({ id: '', className: '', innerHTML: '', querySelectorAll: () => [], appendChild: () => {} }),
        body: { appendChild: () => {} },
        addEventListener: () => {},
      },
      URL,
      URLSearchParams,
      setTimeout,
      clearTimeout,
    });

    // 1. Bulk sync ('all' channel & 'all' shop) must skip Lazada 'test' shop and succeed cleanly for Shopee
    await win.OmiHubSalesReport.syncFinanceData();
    const bulkSyncCalls = calls.filter((c) => c.path === '/api/v1/analytics/sync-finance');
    assert.equal(bulkSyncCalls.length, 1, 'Bulk sync must call /sync-finance ONLY for live Shopee shop, skipping Lazada test shop');
    assert.equal(bulkSyncCalls[0].body.shopId, '166563639');
    assert.equal(toasts.some((t) => t.msg.includes('test sandbox') || t.msg.includes('Đồng bộ một phần')), false);
    assert.ok(toasts.some((t) => t.msg.startsWith('✅ Đồng bộ xong:') && t.msg.includes('chế độ Test: LAZADA')));
    assert.equal(statusEl.attrs['data-tone'], 'success');
    assert.ok(statusEl.innerHTML.includes('Bỏ qua 1 shop chế độ Test: LAZADA'));

    // 2. Explicit Lazada channel on 'test' shop must surface clean Vietnamese notice without calling /sync-finance
    calls.length = 0;
    toasts.length = 0;
    await win.OmiHubSalesReport.setChannelFilter('lazada');
    await win.OmiHubSalesReport.syncFinanceData();
    assert.equal(calls.some((c) => c.path === '/api/v1/analytics/sync-finance'), false);
    assert.equal(statusEl.attrs['data-tone'], 'warn');
    assert.ok(toasts.some((t) => t.msg.includes('chế độ Test (sandbox)')));

    // 3. TikTok sync gives immediate UI feedback BEFORE POST resolves, warns on double-click, transitions QUEUED -> RUNNING -> COMPLETED
    await win.OmiHubSalesReport.setChannelFilter('all');
    toasts.length = 0;
    const pendingTikTok = win.OmiHubSalesReport.syncTikTokLocalFinance({ pollIntervalMs: 0, maxPolls: 5 });
    assert.equal(btnTikTok.disabled, true, 'TikTok button must be disabled immediately on click');
    assert.equal(btnMarket.disabled, true, 'Marketplace button must also lock during active sync');
    assert.equal(statusEl.attrs['data-tone'], 'loading');
    assert.ok(statusEl.innerHTML.includes('Đang gửi lệnh đồng bộ tài chính TikTok'), 'Inline banner must update BEFORE POST resolves');
    assert.ok(toasts.some((t) => t.msg.includes('Đang gửi lệnh đồng bộ tài chính TikTok')));

    // Calling again while in-flight must emit a visible toast instead of returning silently
    await win.OmiHubSalesReport.syncTikTokLocalFinance({ pollIntervalMs: 0, maxPolls: 1 });
    assert.ok(toasts.some((t) => t.msg.includes('Đang có tiến trình đồng bộ khác đang chạy')));

    resolvePostCmd!({
      ok: true,
      status: 201,
      json: { success: true, data: { command: { id: 'cmd_tt_1', status: 'QUEUED', type: 'SYNC_FINANCE' } } },
    });
    await pendingTikTok;

    assert.equal(btnTikTok.disabled, false, 'Buttons must re-enable after completion');
    assert.equal(statusEl.attrs['data-tone'], 'success');
    assert.ok(statusEl.innerHTML.includes('✅ TikTok: +20 sự kiện mới, 20 đơn đã quyết toán, 0 đã khớp trước đó.'));
    assert.ok(toasts.some((t) => t.msg.includes('✅ TikTok: +20 sự kiện mới, 20 đơn đã quyết toán') && (t.dur ?? 0) >= 5000));
    assert.ok(statusSnapshots.length >= 2);
  });
});
