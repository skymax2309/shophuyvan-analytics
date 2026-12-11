import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const WORKTREE_ROOT = path.resolve(import.meta.dirname, '../..');
const salesJs = readFileSync(path.join(WORKTREE_ROOT, 'apps/fe/js/analytics/sales-report.js'), 'utf8').replace(/\r\n/g, '\n');
const financeJs = readFileSync(path.join(WORKTREE_ROOT, 'apps/fe/js/orders/order-finance-detail.js'), 'utf8').replace(/\r\n/g, '\n');
const fulfillJs = financeJs + '\n' + readFileSync(path.join(WORKTREE_ROOT, 'apps/fe/js/orders/order-fulfillment.js'), 'utf8').replace(/\r\n/g, '\n');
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
    assert.ok(toasts.some((t) => t.msg.startsWith('Đồng bộ xong:') && t.msg.includes('chế độ Test: LAZADA')));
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
    assert.ok(statusEl.innerHTML.includes('TikTok: +20 sự kiện mới, 20 đơn đã quyết toán, 0 đã khớp trước đó.'));
    assert.ok(toasts.some((t) => t.msg.includes('TikTok: +20 sự kiện mới, 20 đơn đã quyết toán') && (t.dur ?? 0) >= 5000));
    assert.ok(statusSnapshots.length >= 2);
  });

  it('TC-FE-08: separates Mobile (390px, 0-<table> across all 4 sections, bottom sheet) and Clean Desktop (1366px, catalog COGS + order-settlements)', async () => {
    const fourteenFields = [
      'productDiscount', 'shopVoucher', 'platformVoucher', 'fixedFee',
      'serviceFee', 'paymentFee', 'affiliateFee', 'otherFees',
      'totalFees', 'vat', 'pit', 'taxWithheld', 'shipping', 'refund'
    ];
    const nowTs = Date.now();
    const orderCalls: string[] = [];

    const runHarness = async (viewportWidth: number, withOrderApi = true) => {
      const rootEl = { id: 'sales-report-dynamic-root', className: '', innerHTML: '' };
      const win: any = {
        innerWidth: viewportWidth,
        localStorage: { getItem: () => 'fake-token' },
        __OMIHUB_LIVE_STATE__: {
          shops: [
            { shop_id: 'sp_1', channel: 'shopee', shop_name: 'Shopee VN' },
            { shop_id: 'tt_1', channel: 'tiktok', shop_name: 'TikTok VN' },
          ],
        },
        omihubLiveApi: {
          async request(_m: string, reqPath: string, opts?: any) {
            if (reqPath.includes('/overview')) {
              return {
                ok: true,
                status: 200,
                json: {
                  success: true,
                  data: {
                    totalOrders: 100,
                    totalGmv: 11345506,
                    settlementStatus: 'PENDING',
                    gmvSourceStatus: 'ORDER_GMV_UNRECONCILED',
                    netPayout: null,
                    actualIncomeSubtotal: 2500000,
                    estimatedIncomeSubtotal: 5100000,
                    cogsSubtotal: null,
                    catalogCogsSubtotal: withOrderApi ? 4100000 : undefined,
                    catalogCogsCount: withOrderApi ? 95 : undefined,
                    activeNonCancelledOrdersCount: withOrderApi ? 98 : undefined,
                    combinedIncomeSubtotal: withOrderApi ? 7600000 : undefined,
                    combinedIncomeCount: withOrderApi ? 92 : undefined,
                    estimatedNetProfitSubtotal: withOrderApi ? 3500000 : undefined,
                    lastAutoSyncAt: withOrderApi ? nowTs - 120_000 : undefined,
                    operatingCostsSubtotal: null,
                    actualProfitSubtotal: null,
                    estimatedProfitSubtotal: null,
                    settledOrdersCount: 28,
                    coverage: { totalOrders: 100, actualIncomeCount: 28, estimatedIncomeCount: 64, missingActualIncomeCount: 72, missingCogsCount: 100 },
                    timeSeries: [{ date: '2026-11-28', orders: 18, gmv: 2100000 }],
                    byChannel: [
                      { channel: 'shopee', orders: 83, gmv: 9200000, actualIncomeSubtotal: 2000000, estimatedNetProfitSubtotal: 2900000 },
                      { channel: 'tiktok', orders: 17, gmv: 2145506, actualIncomeSubtotal: 500000, estimatedNetProfitSubtotal: 600000 },
                    ],
                  },
                },
              };
            }
            if (reqPath.includes('/cashflow')) {
              return {
                ok: true,
                status: 200,
                json: {
                  success: true,
                  data: {
                    totalOrders: 100,
                    gmvAmount: 11345506,
                    actualIncomeSubtotal: 2500000,
                    settlementStatus: 'PENDING',
                    sourceBreakdown: {
                      productDiscount: { amount: null, subtotal: null, knownOrders: 0, missingOrders: 100 },
                      shopVoucher: { amount: -32000, subtotal: -32000, knownOrders: 28, missingOrders: 72 },
                      platformVoucher: { amount: 272493, subtotal: 272493, knownOrders: 28, missingOrders: 72 },
                      fixedFee: { amount: -465099, subtotal: -465099, knownOrders: 28, missingOrders: 72 },
                      serviceFee: { amount: -69000, subtotal: -69000, knownOrders: 28, missingOrders: 72 },
                      paymentFee: { amount: -196410, subtotal: -196410, knownOrders: 28, missingOrders: 72 },
                      affiliateFee: { amount: -26879, subtotal: -26879, knownOrders: 28, missingOrders: 72 },
                      otherFees: { amount: null, subtotal: null, knownOrders: 0, missingOrders: 100 },
                      totalFees: { amount: -851801, subtotal: -851801, knownOrders: 28, missingOrders: 72 },
                      vat: { amount: -32275, subtotal: -32275, knownOrders: 28, missingOrders: 72 },
                      pit: { amount: -16138, subtotal: -16138, knownOrders: 28, missingOrders: 72 },
                      taxWithheld: { amount: -48413, subtotal: -48413, knownOrders: 28, missingOrders: 72 },
                      shipping: { amount: -46000, subtotal: -46000, knownOrders: 28, missingOrders: 72 },
                      refund: { amount: 0, subtotal: 0, knownOrders: 28, missingOrders: 72 },
                    },
                    coverage: { totalOrders: 100, actualIncomeCount: 28, missingActualIncomeCount: 72, missingCogsCount: 100 },
                  },
                },
              };
            }
            if (reqPath === '/api/v1/analytics/order-settlements') {
              orderCalls.push(JSON.stringify(opts?.query || {}));
              return {
                ok: true,
                status: 200,
                json: {
                  success: true,
                  data: {
                    total: 2,
                    limit: 15,
                    offset: 0,
                    hasMore: false,
                    nextOffset: null,
                    items: [
                      {
                        orderSn: 'SP_TC2B_001',
                        channel: 'shopee',
                        status: 'COMPLETED',
                        settlementState: 'SETTLED',
                        gmv: 220000,
                        actualIncome: 192000,
                        estimatedIncome: null,
                        catalogCogs: 90000,
                        estimatedProfit: 102000,
                      },
                      {
                        orderSn: 'TT_TC2B_002',
                        channel: 'tiktok',
                        status: 'IN_TRANSIT',
                        settlementState: 'ESTIMATED',
                        gmv: 150000,
                        actualIncome: null,
                        estimatedIncome: 125000,
                        catalogCogs: 60000,
                        estimatedProfit: 65000,
                      },
                    ],
                  },
                },
              };
            }
            return { ok: true, status: 200, json: { success: true, data: [] } };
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
      await win.OmiHubSalesReport.refresh();
      return { win, rootEl };
    };

    // 1. Mobile WebApp (390px): 0 <table> across all 4 sections + bottom sheet + clean cashflow rows
    const mob = await runHarness(390, true);
    assert.ok(mob.rootEl.innerHTML.includes('data-viewport-mode="mobile"'));
    assert.equal(/<table\b/i.test(mob.rootEl.innerHTML), false, 'Mobile overview must have 0 <table> elements');
    assert.ok(mob.rootEl.innerHTML.includes('Tự động · 2p trước'));
    assert.ok(mob.rootEl.innerHTML.includes('4.100.000'));
    assert.ok(mob.rootEl.innerHTML.includes('3.500.000'));

    mob.win.OmiHubSalesReport.toggleFilterSheet(true);
    assert.ok(mob.rootEl.innerHTML.includes('r35-mobile-filter-sheet') && mob.rootEl.innerHTML.includes('is-open'));
    assert.equal(/<table\b/i.test(mob.rootEl.innerHTML), false);

    await mob.win.OmiHubSalesReport.setMobileSection('cashflow');
    assert.equal(/<table\b/i.test(mob.rootEl.innerHTML), false, 'Mobile cashflow must have 0 <table> elements');
    assert.equal(mob.rootEl.innerHTML.includes('đơn thiếu nguồn'), false, 'Per-row missing-source clutter must be eliminated');
    for (const f of fourteenFields) {
      assert.ok(mob.rootEl.innerHTML.includes(`cf-${f}`), `Mobile cashflow missing cf-${f}`);
    }

    await mob.win.OmiHubSalesReport.setMobileSection('orders');
    assert.equal(/<table\b/i.test(mob.rootEl.innerHTML), false, 'Mobile orders must have 0 <table> elements');
    assert.ok(mob.rootEl.innerHTML.includes('SP_TC2B_001'));
    assert.ok(mob.rootEl.innerHTML.includes('TT_TC2B_002'));

    await mob.win.OmiHubSalesReport.setMobileSection('more');
    assert.equal(/<table\b/i.test(mob.rootEl.innerHTML), false, 'Mobile Sàn & SP must have 0 <table> elements');
    assert.ok(mob.rootEl.innerHTML.includes('SHOPEE'));
    assert.ok(mob.rootEl.innerHTML.includes('TIKTOK'));

    // 2. Graceful pre-TC-2A fallback on mobile orders when backend lacks catalog/order-settlements fields (0 API errors)
    const callsBeforePre = orderCalls.length;
    const preMob = await runHarness(390, false);
    await preMob.win.OmiHubSalesReport.setMobileSection('orders');
    assert.equal(orderCalls.length, callsBeforePre, 'Must not fire 404 request when backend lacks TC-2A fields');
    assert.ok(preMob.rootEl.innerHTML.includes('/api/v1/analytics/order-settlements'));

    // 3. Desktop WebApp (1366px): separate desktop layout + tabbed bottom card + clean cashflow
    const desk = await runHarness(1366, true);
    assert.ok(desk.rootEl.innerHTML.includes('data-viewport-mode="desktop"'));
    assert.ok(desk.rootEl.innerHTML.includes('id="metric-cogs"'));
    assert.ok(desk.rootEl.innerHTML.includes('4.100.000'));
    assert.ok(desk.rootEl.innerHTML.includes('SP_TC2B_001'));
    assert.equal(desk.rootEl.innerHTML.includes('đơn thiếu nguồn'), false, 'Desktop cashflow must avoid per-row clutter');
    await desk.win.OmiHubSalesReport.setDesktopBottomTab('products');
    assert.ok(desk.rootEl.innerHTML.includes('id="r35-top-products-tbody"'));
    await desk.win.OmiHubSalesReport.setDesktopBottomTab('packing');
    assert.ok(desk.rootEl.innerHTML.includes('id="r35-staff-packing-tbody"'));
  });

  it('TC-FE-09: surfaces honest D1_QUOTA_THROTTLED alert banner on HTTP 429 and clears on subsequent HTTP 200', async () => {
    let return429 = true;
    const runQuotaHarness = async (viewportWidth: number) => {
      const rootEl = { id: 'sales-report-dynamic-root', className: '', innerHTML: '' };
      const win: any = {
        innerWidth: viewportWidth,
        localStorage: { getItem: () => 'fake-token' },
        __OMIHUB_LIVE_STATE__: { shops: [] },
        omihubLiveApi: {
          async request() {
            if (return429) {
              return {
                ok: false,
                status: 429,
                json: { ok: false, success: false, error: 'D1_QUOTA_THROTTLED', level: 'THROTTLE' },
              };
            }
            return {
              ok: true,
              status: 200,
              json: {
                success: true,
                data: {
                  totalOrders: 5,
                  totalGmv: 500000,
                  settledOrdersCount: 5,
                  coverage: { totalOrders: 5, actualIncomeCount: 5, missingActualIncomeCount: 0, missingCogsCount: 0 },
                  sourceBreakdown: {},
                  items: [],
                },
              },
            };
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
      await win.OmiHubSalesReport.refresh();
      return { win, rootEl };
    };

    const mob = await runQuotaHarness(390);
    assert.ok(mob.rootEl.innerHTML.includes('id="r35-finance-api-error-banner"'));
    assert.ok(mob.rootEl.innerHTML.includes('data-error-kind="d1_quota"'));
    assert.ok(mob.rootEl.innerHTML.includes('07:00 VN'));
    assert.equal(/<table\b/i.test(mob.rootEl.innerHTML), false, 'Mobile throttled banner view must keep 0 <table> elements');

    const desk = await runQuotaHarness(1366);
    assert.ok(desk.rootEl.innerHTML.includes('id="r35-finance-api-error-banner"'));
    assert.ok(desk.rootEl.innerHTML.includes('data-error-kind="d1_quota"'));

    return429 = false;
    await desk.win.OmiHubSalesReport.refresh();
    assert.equal(desk.rootEl.innerHTML.includes('id="r35-finance-api-error-banner"'), false, 'Banner must clear after HTTP 200');
  });

  it('TC-FE-10: lazy-loads analytics sections per active mobile/desktop tab and reuses filter cache until forced refresh', async () => {
    const runLazyHarness = async (viewportWidth: number) => {
      const calls: string[] = [];
      const rootEl = { id: 'sales-report-dynamic-root', className: '', innerHTML: '' };
      const win: any = {
        innerWidth: viewportWidth,
        localStorage: { getItem: () => 'fake-token' },
        __OMIHUB_LIVE_STATE__: { shops: [{ shop_id: 'sp_1', channel: 'shopee', shop_name: 'Shopee 1' }] },
        omihubLiveApi: {
          async request(_m: string, reqPath: string, opts?: any) {
            calls.push(`${reqPath}?${new URLSearchParams(opts?.query || {}).toString()}`);
            if (reqPath.includes('/overview')) {
              return {
                ok: true,
                status: 200,
                json: {
                  success: true,
                  data: {
                    totalOrders: 12,
                    totalGmv: 1200000,
                    catalogCogsSubtotal: 500000,
                    catalogCogsCount: 12,
                    activeNonCancelledOrdersCount: 12,
                    combinedIncomeSubtotal: 1000000,
                    combinedIncomeCount: 12,
                    estimatedNetProfitSubtotal: 500000,
                    settledOrdersCount: 8,
                    coverage: { totalOrders: 12, actualIncomeCount: 8, missingActualIncomeCount: 4, missingCogsCount: 0 },
                  },
                },
              };
            }
            if (reqPath.includes('/cashflow-breakdown')) {
              return {
                ok: true,
                status: 200,
                json: {
                  success: true,
                  data: {
                    totalOrders: 12,
                    gmvAmount: 1200000,
                    actualIncomeSubtotal: 800000,
                    sourceBreakdown: { totalFees: { amount: -90000, subtotal: -90000, knownOrders: 8, missingOrders: 4 } },
                    coverage: { totalOrders: 12, actualIncomeCount: 8, missingActualIncomeCount: 4, missingCogsCount: 0 },
                  },
                },
              };
            }
            if (reqPath.includes('/order-settlements')) {
              return { ok: true, status: 200, json: { success: true, data: { total: 0, limit: 15, offset: 0, hasMore: false, items: [] } } };
            }
            if (reqPath.includes('/top-products')) {
              return { ok: true, status: 200, json: { success: true, data: { items: [{ sku: 'SKU_1', totalQty: 5, totalGmv: 250000 }] } } };
            }
            if (reqPath.includes('/staff-packing')) {
              return { ok: true, status: 200, json: { success: true, data: { items: [{ staffName: 'Kho', packedCount: 10 }] } } };
            }
            return { ok: true, status: 200, json: { success: true, data: [] } };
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
      await win.OmiHubSalesReport.refresh();
      return { win, calls };
    };

    // 1. Mobile boot -> ONLY 1 call (/overview)
    const mob = await runLazyHarness(390);
    assert.equal(mob.calls.length, 1, 'Mobile boot must fire exactly 1 analytics call (/overview)');
    assert.ok(mob.calls[0].startsWith('/api/v1/analytics/overview?'));

    // Switching to cashflow -> ONLY /cashflow-breakdown
    await mob.win.OmiHubSalesReport.setMobileSection('cashflow');
    assert.equal(mob.calls.length, 2);
    assert.ok(mob.calls[1].startsWith('/api/v1/analytics/cashflow-breakdown?'));

    // Switching to more -> ONLY /top-products + /staff-packing
    await mob.win.OmiHubSalesReport.setMobileSection('more');
    assert.equal(mob.calls.length, 4);
    assert.ok(mob.calls.slice(2).some((c) => c.startsWith('/api/v1/analytics/top-products?')));
    assert.ok(mob.calls.slice(2).some((c) => c.startsWith('/api/v1/analytics/staff-packing?')));

    // Returning to overview or cashflow -> 0 new calls (cache hit)
    await mob.win.OmiHubSalesReport.setMobileSection('overview');
    await mob.win.OmiHubSalesReport.setMobileSection('cashflow');
    assert.equal(mob.calls.length, 4, 'Returning to already loaded sections must reuse cached data with 0 calls');

    // Forced refresh clears cache & reloads active sections
    await mob.win.OmiHubSalesReport.refresh({ force: true });
    assert.equal(mob.calls.length, 6, 'Forced refresh must bypass cache for active overview + cashflow');

    // 2. Desktop boot -> ONLY 2 analytics calls (/overview + /cashflow-breakdown) before clicking bottom tabs
    const desk = await runLazyHarness(1366);
    assert.equal(desk.calls.filter((c) => c.startsWith('/api/v1/analytics/overview?')).length, 1);
    assert.equal(desk.calls.filter((c) => c.startsWith('/api/v1/analytics/cashflow-breakdown?')).length, 1);
    assert.equal(desk.calls.some((c) => c.startsWith('/api/v1/analytics/top-products?')), false);
    assert.equal(desk.calls.some((c) => c.startsWith('/api/v1/analytics/staff-packing?')), false);

    await desk.win.OmiHubSalesReport.setDesktopBottomTab('products');
    assert.equal(desk.calls.filter((c) => c.startsWith('/api/v1/analytics/top-products?')).length, 1);
    await desk.win.OmiHubSalesReport.setDesktopBottomTab('packing');
    assert.equal(desk.calls.filter((c) => c.startsWith('/api/v1/analytics/staff-packing?')).length, 1);
  });

  it('TC-FE-11: renders cost settings modal on demand with 0 boot overhead, 0-table mobile layout, save/refresh wiring, and 404/429 graceful fallback', async () => {
    const createRichHarness = (viewportWidth: number, mode: 'ok' | '404' | '429' = 'ok') => {
      const rootEl = { id: 'sales-report-dynamic-root', className: '', innerHTML: '' };
      const elementsById = new Map<string, any>([['sales-report-dynamic-root', rootEl]]);
      const createdModalEls: any[] = [];
      const calls: Array<{ method: string; path: string; body?: any }> = [];
      let opConfiguredTotal: number | null = null;
      let missingCogsCount = 2;

      const makeEl = (tag: string) => {
        const classes = new Set<string>();
        const obj: any = {
          tagName: String(tag || 'DIV').toUpperCase(),
          id: '',
          className: '',
          style: {},
          _innerHTML: '',
          listeners: new Map<string, Function[]>(),
          classList: {
            add: (c: string) => classes.add(c),
            remove: (c: string) => classes.delete(c),
            contains: (c: string) => classes.has(c),
          },
          addEventListener: (ev: string, fn: Function) => {
            const arr = obj.listeners.get(ev) || [];
            arr.push(fn);
            obj.listeners.set(ev, arr);
          },
          appendChild: (child: any) => {
            if (child && child.id) elementsById.set(child.id, child);
          },
          querySelectorAll: () => [],
          set innerHTML(html: string) {
            obj._innerHTML = html;
            const modalBodyMatch = html.match(/id="r35-cost-settings-modal-body"/);
            if (modalBodyMatch && !elementsById.has('r35-cost-settings-modal-body')) {
              elementsById.set('r35-cost-settings-modal-body', makeEl('div'));
            }
          },
          get innerHTML() {
            return obj._innerHTML;
          },
        };
        createdModalEls.push(obj);
        return obj;
      };

      const win: any = {
        innerWidth: viewportWidth,
        localStorage: { getItem: () => 'fake-token' },
        __OMIHUB_LIVE_STATE__: { shops: [{ shop_id: 'sp_1', channel: 'shopee', shop_name: 'Shopee 1' }] },
        omihubLiveApi: {
          async request(method: string, reqPath: string, opts?: any) {
            calls.push({ method, path: reqPath, body: opts?.body });
            if (reqPath.includes('/overview')) {
              return {
                ok: true,
                status: 200,
                json: {
                  success: true,
                  data: {
                    totalOrders: 5,
                    totalGmv: 1000000,
                    catalogCogsSubtotal: 300000,
                    catalogCogsCount: missingCogsCount === 0 ? 5 : 3,
                    activeNonCancelledOrdersCount: 5,
                    combinedIncomeSubtotal: 850000,
                    combinedIncomeCount: 5,
                    configuredOperatingCostsSubtotal: opConfiguredTotal,
                    effectiveOperatingCostsSubtotal: opConfiguredTotal,
                    configuredOperatingCosts: opConfiguredTotal !== null ? { periodDays: 7, activeOrdersCount: 5, totalVnd: opConfiguredTotal } : { periodDays: 7, activeOrdersCount: 5, totalVnd: 0 },
                    estimatedNetProfitSubtotal: 550000 - (opConfiguredTotal || 0),
                    settledOrdersCount: 4,
                    coverage: { totalOrders: 5, actualIncomeCount: 4, missingActualIncomeCount: 1, missingCogsCount },
                  },
                },
              };
            }
            if (reqPath.includes('/cashflow-breakdown')) {
              return {
                ok: true,
                status: 200,
                json: {
                  success: true,
                  data: {
                    totalOrders: 5,
                    gmvAmount: 1000000,
                    actualIncomeSubtotal: 700000,
                    configuredOperatingCostsSubtotal: opConfiguredTotal,
                    effectiveOperatingCostsSubtotal: opConfiguredTotal,
                    sourceBreakdown: { totalFees: { amount: -80000, subtotal: -80000, knownOrders: 4, missingOrders: 1 } },
                    coverage: { totalOrders: 5, actualIncomeCount: 4, missingActualIncomeCount: 1, missingCogsCount },
                  },
                },
              };
            }
            if (reqPath.includes('/missing-cogs-skus') || reqPath.includes('/operating-costs') || reqPath.includes('/sku-costs')) {
              if (mode === '404') {
                return { ok: false, status: 404, json: { error: 'Not Found' } };
              }
              if (mode === '429') {
                return { ok: false, status: 429, json: { error: 'D1_QUOTA_SHED', level: 'SHED' } };
              }
            }
            if (reqPath.includes('/missing-cogs-skus')) {
              return {
                ok: true,
                status: 200,
                json: {
                  success: true,
                  data: {
                    summary: { totalDistinctSkus: 2, missingCostSkusCount: 2, inInventoryMissingCount: 1, unlinkedOrderSkusCount: 1 },
                    items: [
                      { targetSku: 'SKU_MISS_1', productName: 'Binh nuoc', inventoryExists: true, costPrice: 0, sellingPrice: 120000, stockQuantity: 25, orderCount: 4, totalQty: 6, channels: ['shopee'], sampleOrderSkus: ['SKU_MISS_1'] },
                      { targetSku: 'SKU_UNLINKED', productName: 'Chua lien ket', inventoryExists: false, costPrice: null, sellingPrice: null, stockQuantity: null, orderCount: 1, totalQty: 1, channels: ['tiktok'], sampleOrderSkus: ['SKU_UNLINKED'] },
                    ],
                  },
                },
              };
            }
            if (reqPath.includes('/sku-costs') && method === 'PUT') {
              missingCogsCount = 0;
              return { ok: true, status: 200, json: { success: true, data: { updatedCount: 1, skippedNotInInventory: [], items: [{ sku: 'SKU_MISS_1', previousCostPrice: 0, costPrice: 45000, updatedAt: Date.now() }] } } };
            }
            if (reqPath.includes('/operating-costs') && method === 'GET') {
              return {
                ok: true,
                status: 200,
                json: {
                  success: true,
                  data: { packagingPerOrderVnd: 2000, handlingPerOrderVnd: 1000, monthlyFixedCostVnd: 3000000, monthlyAdsBudgetVnd: 0, otherDailyCostVnd: 0, updatedAt: null, updatedBy: null },
                },
              };
            }
            if (reqPath.includes('/operating-costs') && method === 'PUT') {
              opConfiguredTotal = 715000;
              return {
                ok: true,
                status: 200,
                json: {
                  success: true,
                  data: { ...opts.body, updatedAt: Date.now(), updatedBy: 'admin' },
                },
              };
            }
            return { ok: true, status: 200, json: { success: true, data: [] } };
          },
        },
      };
      win.window = win;
      vm.runInNewContext(salesJs, {
        window: win,
        globalThis: win,
        document: {
          readyState: 'complete',
          getElementById: (id: string) => elementsById.get(id) || null,
          createElement: makeEl,
          querySelectorAll: () => [],
          body: {
            appendChild: (child: any) => {
              if (child && child.id) elementsById.set(child.id, child);
            },
          },
          addEventListener: () => {},
        },
        URL,
        URLSearchParams,
        setTimeout,
        clearTimeout,
      });
      return { win, rootEl, elementsById, calls };
    };

    // 1. Mobile boot fires 1 call only, 0 calls to missing-cogs or operating-costs
    const mob = createRichHarness(390, 'ok');
    await mob.win.OmiHubSalesReport.refresh();
    assert.equal(mob.calls.length, 1);
    assert.equal(mob.calls.some((c) => c.path.includes('missing-cogs-skus') || c.path.includes('operating-costs')), false);
    assert.ok(mob.rootEl.innerHTML.includes('id="r35-btn-mobile-cost-settings"'));

    // 2. Open modal on mobile: lazy-loads missing-cogs-skus, 0 <table>, displays unlinked SKU warning
    await mob.win.OmiHubSalesReport.openCostSettingsModal('missing-cogs');
    const modalBody = mob.elementsById.get('r35-cost-settings-modal-body');
    assert.ok(modalBody);
    assert.equal(/<table\b/i.test(modalBody.innerHTML), false, 'Cost settings modal MUST keep 0 <table> elements');
    assert.ok(modalBody.innerHTML.includes('SKU_MISS_1'));
    assert.ok(modalBody.innerHTML.includes('SKU_UNLINKED'));

    // Save SKU cost draft -> PUT /sku-costs -> refresh({ force: true })
    mob.win.OmiHubSalesReport.setSkuCostDraft('SKU_MISS_1', '45000');
    const skuSave = await mob.win.OmiHubSalesReport.saveMissingSkuCosts();
    assert.equal(skuSave.ok, true);
    const putSkuCall = mob.calls.find((c) => c.method === 'PUT' && c.path.includes('/sku-costs'));
    assert.ok(putSkuCall);
    assert.deepEqual(JSON.parse(JSON.stringify(putSkuCall!.body)), { items: [{ sku: 'SKU_MISS_1', costPrice: 45000 }] });

    // Switch tab -> load operating-costs -> save -> refresh updates metric-ops-cost & cf-operating-costs
    await mob.win.OmiHubSalesReport.setCostModalTab('operating-costs');
    assert.ok(modalBody.innerHTML.includes('id="r35-op-packaging"'));
    const opSave = await mob.win.OmiHubSalesReport.saveOperatingCostSettings({
      packagingPerOrderVnd: 5000,
      handlingPerOrderVnd: 0,
      monthlyFixedCostVnd: 3000000,
      monthlyAdsBudgetVnd: 0,
      otherDailyCostVnd: 0,
    });
    assert.equal(opSave.ok, true);
    assert.ok(mob.rootEl.innerHTML.includes('id="metric-ops-cost"'));
    assert.ok(mob.rootEl.innerHTML.includes('715.000'));
    await mob.win.OmiHubSalesReport.setMobileSection('cashflow');
    assert.ok(mob.rootEl.innerHTML.includes('id="cf-operating-costs"'));
    assert.ok(mob.rootEl.innerHTML.includes('715.000'));

    // 3. Desktop renders #r35-btn-cost-settings and #profit-item-ops
    const desk = createRichHarness(1366, 'ok');
    await desk.win.OmiHubSalesReport.refresh();
    assert.ok(desk.rootEl.innerHTML.includes('id="r35-btn-cost-settings"'));
    assert.ok(desk.rootEl.innerHTML.includes('id="profit-item-ops"'));

    // 4. Graceful fallback on pre-BE-deploy 404 and D1 quota 429
    for (const errMode of ['404', '429'] as const) {
      const fb = createRichHarness(390, errMode);
      await fb.win.OmiHubSalesReport.refresh();
      await fb.win.OmiHubSalesReport.openCostSettingsModal('missing-cogs');
      const fbBody = fb.elementsById.get('r35-cost-settings-modal-body');
      assert.ok(fbBody.innerHTML.includes('shv-fin-cost-notice is-warn'), `Fallback notice required on ${errMode}`);
    }
  });

  it('TC-FE-12: bootstrap stats never clobber #metric-revenue/#metric-profit and COGS badge prioritizes missingCatalogCogsCount', async () => {
    const bootstrapJs = readFileSync(
      path.join(WORKTREE_ROOT, 'apps/fe/js/dashboard/omihub-live-bootstrap.js'),
      'utf8'
    ).replace(/\r\n/g, '\n');
    const latestSalesJs = readFileSync(
      path.join(WORKTREE_ROOT, 'apps/fe/js/analytics/sales-report.js'),
      'utf8'
    ).replace(/\r\n/g, '\n');

    assert.ok(
      bootstrapJs.includes('salesReportOwned') &&
      bootstrapJs.includes('window.OmiHubSalesReport') &&
      bootstrapJs.includes("document.getElementById('r35-sales-report-root')"),
      'omihub-live-bootstrap.js must guard #metric-revenue/#metric-profit writes when OmiHubSalesReport owns the UI'
    );

    // 1. Runtime test on omihub-live-bootstrap.js: hydrateFromLiveApi() must NOT overwrite #metric-revenue when OmiHubSalesReport is present
    const metricRevenueEl = { id: 'metric-revenue', innerText: '10.468.275 ₫' };
    const metricProfitEl = { id: 'metric-profit', innerText: 'Chưa đủ dữ liệu đối soát' };
    const metricOrdersEl = { id: 'metric-orders', innerText: '95' };
    const salesRootEl = { id: 'r35-sales-report-root', getAttribute: () => 'mobile', setAttribute() {} };
    const bootElements = new Map<string, any>([
      ['metric-revenue', metricRevenueEl],
      ['metric-profit', metricProfitEl],
      ['metric-orders', metricOrdersEl],
      ['r35-sales-report-root', salesRootEl],
    ]);
    const bootWin: any = {
      location: { hash: '#sales-statistics', search: '', pathname: '/dashboard' },
      history: { replaceState() {} },
      localStorage: { getItem: () => 'staff-jwt-token', setItem() {}, removeItem() {} },
      addEventListener() {},
      scrollTo() {},
      showToast() {},
      OmiHubSalesReport: { getState: () => ({ _loaded: true }) },
      OmiHubAdminGate: {
        resolveApiBaseUrl: () => 'https://api.omihub.test',
        getStaffToken: () => 'staff-jwt-token',
        clearSessionAndRedirectToLogin() {},
        async apiFetch(_base: string, _method: string, pathname: string) {
          if (pathname === '/api/v1/dashboard/stats') {
            return { ok: true, status: 200, json: { success: true, data: { todayOrders: 2, todayGmv: 79200 } } };
          }
          if (pathname === '/api/v1/orders' || pathname === '/api/v1/bots' || pathname === '/api/v1/shops') {
            return { ok: true, status: 200, json: { success: true, data: [] } };
          }
          return { ok: true, status: 200, json: { success: true, data: {} } };
        },
      },
      document: {
        readyState: 'loading',
        title: 'OmiHub',
        getElementById: (id: string) => bootElements.get(id) || null,
        createElement: () => ({ id: '', style: {}, classList: { add() {}, remove() {} }, setAttribute() {}, appendChild() {} }),
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener() {},
      },
    };
    bootWin.window = bootWin;
    vm.runInNewContext(bootstrapJs, { window: bootWin, document: bootWin.document, localStorage: bootWin.localStorage, URL, URLSearchParams, setTimeout, clearTimeout, console });
    await bootWin.hydrateFromLiveApi();
    assert.equal(metricRevenueEl.innerText, '10.468.275 ₫', 'Bootstrap todayGmv must NOT clobber 7d sales-report GMV');
    assert.equal(metricProfitEl.innerText, 'Chưa đủ dữ liệu đối soát', 'Bootstrap must NOT clobber #metric-profit with 0 ₫');
    assert.equal(metricOrdersEl.innerText, '95');

    // 2. Runtime test on sales-report.js: badge prioritizes missingCatalogCogsCount (7 vs 95, and omits when 0)
    const runMissingBadgeCheck = async (missingCatalogCogsCount: number) => {
      const rootEl = { id: 'sales-report-dynamic-root', className: '', innerHTML: '' };
      const win: any = {
        innerWidth: 390,
        localStorage: { getItem: () => 'fake-token' },
        showToast() {},
        __OMIHUB_LIVE_STATE__: { shops: [] },
        omihubLiveApi: {
          async request(_m: string, p: string) {
            if (String(p).includes('/overview')) {
              return {
                ok: true,
                status: 200,
                json: {
                  success: true,
                  data: {
                    range: { preset: '7d', from: '2026-11-24', to: '2026-11-30' },
                    totalOrders: 95,
                    totalGmv: 10468275,
                    actualIncomeSubtotal: 1588092,
                    combinedIncomeSubtotal: 3059232,
                    combinedIncomeCount: 44,
                    catalogCogsSubtotal: 2514900,
                    catalogCogsCount: 74,
                    activeNonCancelledOrdersCount: 81,
                    missingCatalogCogsCount,
                    estimatedNetProfitSubtotal: 1985392,
                    settledOrdersCount: 19,
                    coverage: { totalOrders: 95, actualIncomeCount: 19, missingActualIncomeCount: 76, missingCogsCount: 95 },
                    timeSeries: [],
                    byChannel: [],
                  },
                },
              };
            }
            return { ok: true, status: 200, json: { success: true, data: {} } };
          },
        },
        OmiHubAdminGate: {
          resolveApiBaseUrl: () => 'https://api.omihub.test',
          getStaffToken: () => 'fake-token',
          clearSessionAndRedirectToLogin() {},
        },
      };
      win.window = win;
      vm.runInNewContext(latestSalesJs, {
        window: win,
        document: {
          readyState: 'loading',
          getElementById: (id: string) => (id === 'sales-report-dynamic-root' ? rootEl : null),
          createElement: () => ({ id: '', className: '', innerHTML: '', style: {}, setAttribute() {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {} }),
          querySelectorAll: () => [],
          body: { appendChild() {} },
          addEventListener() {},
        },
        URL,
        URLSearchParams,
        setTimeout,
        clearTimeout,
      });
      await win.OmiHubSalesReport.refresh();
      return rootEl.innerHTML;
    };

    const htmlWith7 = await runMissingBadgeCheck(7);
    assert.ok(htmlWith7.includes('10.468.275'), 'Mobile overview must render formatted totalGmv 10.468.275');
    assert.ok(htmlWith7.includes('7 thiếu giá vốn'), 'Badge must prioritize missingCatalogCogsCount (7), not strict 0017 (95)');
    assert.equal(htmlWith7.includes('95 thiếu giá vốn'), false);

    const htmlWith0 = await runMissingBadgeCheck(0);
    assert.equal(htmlWith0.includes('id="r35-missing-cogs-badge"'), false, 'Badge must be omitted when missingCatalogCogsCount is 0 even if coverage.missingCogsCount is 95');
  });

  it('TC-FE-13: renders 14-field combinedBreakdown with (ƯT) on ALL/PENDING_SETTLEMENT and strictly sourceBreakdown on SETTLED across mobile (0 tables) and desktop', async () => {
    const fourteenFields = [
      'productDiscount', 'shopVoucher', 'platformVoucher', 'fixedFee', 'serviceFee',
      'paymentFee', 'affiliateFee', 'otherFees', 'totalFees', 'vat', 'pit', 'taxWithheld', 'shipping', 'refund',
    ];
    const runS2CashflowHarness = async (viewportWidth: number) => {
      const rootEl = { id: 'sales-report-dynamic-root', className: '', innerHTML: '' };
      const win: any = {
        innerWidth: viewportWidth,
        localStorage: { getItem: () => 'fake-token' },
        showToast() {},
        __OMIHUB_LIVE_STATE__: { shops: [{ shop_id: 'sp_1', channel: 'shopee', shop_name: 'Shopee 1' }] },
        omihubLiveApi: {
          async request(_m: string, p: string, opts?: any) {
            const tab = opts?.query?.tab || 'ALL';
            if (String(p).includes('/overview')) {
              return {
                ok: true,
                status: 200,
                json: {
                  success: true,
                  data: {
                    totalOrders: tab === 'SETTLED' ? 1 : 4,
                    totalGmv: tab === 'SETTLED' ? 200000 : 800000,
                    actualIncomeSubtotal: 170000,
                    estimatedIncomeSubtotal: tab === 'SETTLED' ? null : 420000,
                    combinedIncomeSubtotal: tab === 'SETTLED' ? 170000 : 590000,
                    combinedIncomeCount: tab === 'SETTLED' ? 1 : 4,
                    catalogCogsSubtotal: 250000,
                    catalogCogsCount: 4,
                    activeNonCancelledOrdersCount: 4,
                    missingCatalogCogsCount: 0,
                    estimatedNetProfitSubtotal: tab === 'SETTLED' ? 100000 : 340000,
                    settledOrdersCount: 1,
                    coverage: { totalOrders: tab === 'SETTLED' ? 1 : 4, actualIncomeCount: 1, estimatedIncomeCount: tab === 'SETTLED' ? 0 : 3, missingActualIncomeCount: tab === 'SETTLED' ? 0 : 3, missingCogsCount: 0 },
                  },
                },
              };
            }
            if (String(p).includes('/cashflow-breakdown')) {
              const sb = Object.fromEntries(fourteenFields.map((f, i) => [f, { subtotal: -1000 * (i + 1), knownOrders: 1, missingOrders: tab === 'SETTLED' ? 0 : 3 }]));
              const eb = Object.fromEntries(fourteenFields.map((f, i) => [f, { subtotal: tab === 'SETTLED' ? null : -2000 * (i + 1), knownOrders: tab === 'SETTLED' ? 0 : 3, missingOrders: 1 }]));
              const cb = Object.fromEntries(fourteenFields.map((f, i) => [
                f,
                tab === 'SETTLED'
                  ? { subtotal: -1000 * (i + 1), knownOrders: 1, settledOrders: 1, estimatedOrders: 0, missingOrders: 0 }
                  : { subtotal: -3000 * (i + 1), knownOrders: 4, settledOrders: 1, estimatedOrders: 3, missingOrders: 0 },
              ]));
              return {
                ok: true,
                status: 200,
                json: {
                  success: true,
                  data: {
                    totalOrders: tab === 'SETTLED' ? 1 : 4,
                    gmvAmount: tab === 'SETTLED' ? 200000 : 800000,
                    actualIncomeSubtotal: 170000,
                    estimatedIncomeSubtotal: tab === 'SETTLED' ? null : 420000,
                    combinedIncomeSubtotal: tab === 'SETTLED' ? 170000 : 590000,
                    combinedIncomeCount: tab === 'SETTLED' ? 1 : 4,
                    catalogCogsSubtotal: 250000,
                    catalogCogsCount: 4,
                    activeNonCancelledOrdersCount: 4,
                    sourceBreakdown: sb,
                    estimatedBreakdown: eb,
                    combinedBreakdown: cb,
                    coverage: { totalOrders: tab === 'SETTLED' ? 1 : 4, actualIncomeCount: 1, estimatedIncomeCount: tab === 'SETTLED' ? 0 : 3, missingActualIncomeCount: tab === 'SETTLED' ? 0 : 3, missingCogsCount: 0 },
                  },
                },
              };
            }
            return { ok: true, status: 200, json: { success: true, data: { total: 0, limit: 15, offset: 0, hasMore: false, items: [] } } };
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
          createElement: () => ({ id: '', className: '', innerHTML: '', style: {}, setAttribute() {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {} }),
          querySelectorAll: () => [],
          body: { appendChild() {} },
          addEventListener: () => {},
        },
        URL,
        URLSearchParams,
        setTimeout,
        clearTimeout,
      });
      await win.OmiHubSalesReport.refresh();
      return { win, rootEl };
    };

    const mob = await runS2CashflowHarness(390);
    await mob.win.OmiHubSalesReport.setMobileSection('cashflow');
    assert.equal(/<table\b/i.test(mob.rootEl.innerHTML), false, 'Mobile cashflow must keep 0 <table> elements');
    assert.ok(mob.rootEl.innerHTML.includes('-27.000') && mob.rootEl.innerHTML.includes('(ƯT)'), 'ALL tab must show combined totalFees (-27.000) with (ƯT)');
    await mob.win.OmiHubSalesReport.setSettlementTab('SETTLED');
    assert.ok(mob.rootEl.innerHTML.includes('-9.000'), 'SETTLED tab must switch strictly to sourceBreakdown (-9.000)');
    assert.equal(mob.rootEl.innerHTML.includes('id="cf-totalFees"">-9.000 ₫ <span'), false, 'SETTLED tab must NOT include (ƯT) tag');

    const desk = await runS2CashflowHarness(1366);
    assert.ok(desk.rootEl.innerHTML.includes('-27.000') && desk.rootEl.innerHTML.includes('(ƯT)'));
    await desk.win.OmiHubSalesReport.setSettlementTab('PENDING_SETTLEMENT');
    assert.ok(desk.rootEl.innerHTML.includes('-27.000') && desk.rootEl.innerHTML.includes('(ƯT)'));
    await desk.win.OmiHubSalesReport.setSettlementTab('SETTLED');
    assert.ok(desk.rootEl.innerHTML.includes('-9.000'));
    assert.equal(desk.rootEl.innerHTML.includes('đơn ước tính'), false, 'SETTLED desktop subtitle must stay strictly settled-only');
  });

  it('TC-FE-14: displays activeGmv/soldOrdersCount/cancelledOrders, uses purePlatformFees on #cf-totalFees, and keeps Mobile 0-<table> + order detail parity', async () => {
    const runS1ParityHarness = async (viewportWidth: number) => {
      const rootEl = { id: 'sales-report-dynamic-root', className: '', innerHTML: '' };
      const win: any = {
        innerWidth: viewportWidth,
        localStorage: { getItem: () => 'fake-token' },
        __OMIHUB_LIVE_STATE__: { shops: [{ shop_id: 'sp_1', channel: 'shopee', shop_name: 'Shopee 1' }] },
        omihubLiveApi: {
          async request(_m: string, reqPath: string, opts?: any) {
            const tab = opts?.query?.tab || 'ALL';
            if (reqPath.includes('/overview')) {
              return {
                ok: true,
                status: 200,
                json: {
                  success: true,
                  data: {
                    totalOrders: 5,
                    totalGmv: 900000,
                    activeGmv: 650000,
                    cancelledGmv: 250000,
                    soldOrdersCount: 4,
                    cancelledOrders: 1,
                    actualIncomeSubtotal: 150000,
                    estimatedIncomeSubtotal: tab === 'SETTLED' ? null : 380000,
                    combinedIncomeSubtotal: tab === 'SETTLED' ? 150000 : 530000,
                    combinedIncomeCount: tab === 'SETTLED' ? 1 : 4,
                    catalogCogsSubtotal: 200000,
                    catalogCogsCount: 3,
                    activeNonCancelledOrdersCount: 4,
                    estimatedNetProfitSubtotal: 250000,
                    estimatedNetProfitCount: 3,
                    estimatedNetProfitMissingCogsIncomeSubtotal: 80000,
                    estimatedNetProfitMissingCogsCount: 1,
                    coverage: { totalOrders: 5, actualIncomeCount: 1, estimatedIncomeCount: tab === 'SETTLED' ? 0 : 3, missingActualIncomeCount: tab === 'SETTLED' ? 0 : 3, missingCogsCount: 1 },
                  },
                },
              };
            }
            if (reqPath.includes('/cashflow')) {
              return {
                ok: true,
                status: 200,
                json: {
                  success: true,
                  data: {
                    totalOrders: tab === 'SETTLED' ? 1 : 5,
                    gmvAmount: tab === 'SETTLED' ? 200000 : 900000,
                    activeGmv: tab === 'SETTLED' ? 200000 : 650000,
                    cancelledGmv: tab === 'SETTLED' ? 0 : 250000,
                    soldOrdersCount: tab === 'SETTLED' ? 1 : 4,
                    cancelledOrders: tab === 'SETTLED' ? 0 : 1,
                    purePlatformFees: {
                      subtotal: -12000,
                      knownOrders: 4,
                      settledSubtotal: -5000,
                      settledOrders: 1,
                      estimatedSubtotal: -7000,
                      estimatedOrders: 3,
                      missingOrders: 1,
                    },
                    sourceBreakdown: { totalFees: { subtotal: -99000, knownOrders: 1, missingOrders: 0 } },
                    estimatedBreakdown: { totalFees: { subtotal: -88000, knownOrders: 3, missingOrders: 1 } },
                    combinedBreakdown: { totalFees: { subtotal: -187000, knownOrders: 4, settledOrders: 1, estimatedOrders: 3, missingOrders: 1 } },
                    coverage: { totalOrders: 5, actualIncomeCount: 1, estimatedIncomeCount: tab === 'SETTLED' ? 0 : 3, missingActualIncomeCount: 4, missingCogsCount: 1 },
                  },
                },
              };
            }
            return { ok: true, status: 200, json: { success: true, data: { total: 0, limit: 15, offset: 0, hasMore: false, items: [] } } };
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
          createElement: () => ({ id: '', className: '', innerHTML: '', style: {}, setAttribute() {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {} }),
          querySelectorAll: () => [],
          body: { appendChild() {} },
          addEventListener: () => {},
        },
        URL,
        URLSearchParams,
        setTimeout,
        clearTimeout,
      });
      await win.OmiHubSalesReport.refresh();
      return { win, rootEl };
    };

    const mob = await runS1ParityHarness(390);
    assert.ok(mob.rootEl.innerHTML.includes('650.000'), 'Mobile metric-revenue must display activeGmv (650.000)');
    assert.equal(mob.rootEl.innerHTML.includes('900.000'), false, 'Mobile metric-revenue must NOT use cancelled-inflated totalGmv (900.000)');
    assert.equal(/<table\b/i.test(mob.rootEl.innerHTML), false, 'Mobile overview must keep 0 <table>');
    await mob.win.OmiHubSalesReport.setMobileSection('cashflow');
    assert.equal(/<table\b/i.test(mob.rootEl.innerHTML), false, 'Mobile cashflow must keep 0 <table>');
    assert.ok(mob.rootEl.innerHTML.includes('-12.000') && mob.rootEl.innerHTML.includes('(ƯT)'), 'Mobile cashflow must display normalized purePlatformFees (-12.000)');
    await mob.win.OmiHubSalesReport.setSettlementTab('SETTLED');
    assert.ok(mob.rootEl.innerHTML.includes('-5.000'), 'Mobile SETTLED tab must use purePlatformFees.settledSubtotal (-5.000)');

    const desk = await runS1ParityHarness(1366);
    assert.ok(desk.rootEl.innerHTML.includes('650.000'), 'Desktop must display activeGmv (650.000)');
    assert.ok(desk.rootEl.innerHTML.includes('Chưa tính 80.000 ₫ thiếu vốn'), 'Desktop estimated profit must show transparent missing-COGS income note');
    assert.ok(desk.rootEl.innerHTML.includes('-12.000') && desk.rootEl.innerHTML.includes('(ƯT)'));
    await desk.win.OmiHubSalesReport.setSettlementTab('SETTLED');
    assert.ok(desk.rootEl.innerHTML.includes('-5.000'), 'Desktop SETTLED tab must use purePlatformFees.settledSubtotal (-5.000)');

    assert.ok(fulfillJs.includes("k === 'totalFees' && d.pureTotalFees"), 'order-fulfillment.js must prefer d.pureTotalFees for totalFees display');
  });
});
