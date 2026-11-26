/**
 * =========================================================================
 * OMIHUB ERP — R39 Finance UI E2E Playwright Matrix
 * Viewports: 1366x768, 1920x1080, 390x844 (Mobile)
 * Zero horizontal overflow, zero clipped controls, zero console/5xx errors
 * Validates Date pills, Custom dates, Shop & Channel filters, 4 Settlement tabs,
 * Signed seller values (-28.170 ₫, never --28.170), Badges, Authority & Sync,
 * and Order Detail Finance Panel with 2 sub-tabs, FeeTree & Revision Pagination.
 * Uses local HTTP fixture server — NEVER touches production D1.
 * =========================================================================
 */
import { chromium } from 'playwright';
import http from 'node:http';
import { readFileSync, existsSync, statSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHmac } from 'node:crypto';
import { buildAuthenticatedAppShell } from '../../services/app/src/modules/auth/app-shell.service.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../..');
const FE_ROOT = path.join(REPO_ROOT, 'apps/fe');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png'
};

function makeJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = createHmac('sha256', 'test-secret').update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${sig}`;
}

const RUN_ID = `r39_fin_ui_${Date.now()}`;
const TEST_TMP = path.join('E:\\ShopHuyVan\\output\\test-tmp', RUN_ID);
const SCREENSHOT_DIR = process.env.R39_SCREENSHOT_DIR || path.join(TEST_TMP, 'screenshots');

console.log(`[R39-E2E] Starting R39 Finance UI E2E test with RunId=${RUN_ID}`);

// 1. Setup test scratch lifecycle
try {
  execSync(`powershell -NoProfile -ExecutionPolicy Bypass -File E:\\ShopHuyVan\\tools\\SHV_TEST_ARTIFACT_LIFECYCLE.ps1 -Action Create -RunId ${RUN_ID}`, {
    stdio: 'inherit'
  });
} catch (e) {
  console.warn(`[R39-E2E] Lifecycle Create notice: ${e.message}`);
}
mkdirSync(SCREENSHOT_DIR, { recursive: true });

const jwt = makeJwt({
  sub: 'staff_r39_admin',
  email: 'admin@shv.local',
  fullName: 'Quản trị viên R39',
  role: 'ADMIN',
  allowedShopIds: ['shopA', 'shopB'],
  status: 'ACTIVE',
  createdAt: Date.now()
});

let server = null;
let context = null;
let failures = [];

function assert(condition, message) {
  if (!condition) {
    failures.push(message);
    console.error(`❌ FAIL: ${message}`);
  } else {
    console.log(`✔ PASS: ${message}`);
  }
}

try {
  // Start local HTTP server
  server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/' || rel === '/dashboard') rel = '/dashboard.html';

    const file = path.join(FE_ROOT, rel);
    if (!file.startsWith(FE_ROOT) || !existsSync(file) || !statSync(file).isFile()) {
      res.writeHead(404);
      return res.end('not found');
    }

    if (rel === '/dashboard.html') {
      let html = readFileSync(file, 'utf8');
      const injection = `
        <link rel="stylesheet" href="/css/r35-erp-mobile.css">
        <link rel="stylesheet" href="/css/orders/order-fulfillment.css">
        <script src="/js/analytics/sales-report.js"></script>
        <script src="/js/dashboard/omihub-live-hydrate.js"></script>
        <script src="/js/orders/order-fulfillment.js"></script>
      `;
      if (!html.includes('r35-erp-mobile.css')) {
        html = html.replace('</body>', `${injection}</body>`);
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(html);
    }

    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(readFileSync(file));
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const serverPort = server.address().port;
  const origin = `http://127.0.0.1:${serverPort}`;
  const API_ORIGIN = 'https://mock.omihub.local';

  console.log(`[R39-E2E] Static server listening on ${origin}`);

  // Launch Playwright visible Chrome
  context = await chromium.launchPersistentContext(path.join(TEST_TMP, 'browser-profile'), {
    channel: 'chrome',
    headless: false,
    viewport: { width: 1366, height: 768 }
  });

  await context.addInitScript((params) => {
    window.localStorage.setItem('omihub_staff_token', params.token);
    window.__OMIHUB_API_BASE__ = params.apiOrigin;
    window.__OMIHUB_LIVE_STATE__ = {
      apiBaseUrl: params.apiOrigin,
      shops: [
        { shop_id: 'shopA', shop_name: 'Huy Vân Official (Shopee)', channel: 'shopee' },
        { shop_id: 'shopB', shop_name: 'Huy Vân Store (TikTok)', channel: 'tiktok' }
      ],
      orders: [
        {
          id: 'SN-001',
          order_sn: 'SN-001',
          shop_id: 'shopA',
          channel: 'shopee',
          status: 'DELIVERED',
          total_amount: 250000,
          created_at: Date.now() - 3600000,
          payment_method: 'ShopeePay',
          shipping_carrier: 'SPX Express',
          items: [
            { item_name: 'Áo Thun Nam Cotton', sku: 'AT-001', quantity: 2, price: 125000 }
          ]
        }
      ]
    };
  }, { token: jwt, apiOrigin: API_ORIGIN });

  // Route API mock responses
  await context.route('**/*', async (route) => {
    const req = route.request();
    const u = new URL(req.url());

    if (u.origin === origin && !u.pathname.startsWith('/api/')) {
      return route.continue();
    }

    const pathname = u.pathname;
    const method = req.method();

    if (pathname === '/api/v1/auth/app-shell') {
      const shell = buildAuthenticatedAppShell({
        sub: 'staff_r39_admin',
        email: 'admin@shv.local',
        fullName: 'Quản trị viên R39',
        role: 'ADMIN',
        allowedShopIds: ['shopA', 'shopB'],
        status: 'ACTIVE',
        createdAt: Date.now()
      });
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: shell })
      });
    }

    if (pathname === '/api/v1/orders') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: [
            {
              id: 'SN-001',
              order_sn: 'SN-001',
              shop_id: 'shopA',
              channel: 'shopee',
              status: 'DELIVERED',
              total_amount: 250000,
              created_at: Date.now() - 3600000,
              payment_method: 'ShopeePay',
              shipping_carrier: 'SPX Express',
              items: [
                { item_name: 'Áo Thun Nam Cotton', sku: 'AT-001', quantity: 2, price: 125000 }
              ]
            }
          ]
        })
      });
    }

    if (pathname === '/api/v1/analytics/overview') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            totalOrders: 12,
            totalGmv: 2500000,
            settlementStatus: 'PENDING',
            gmvSourceStatus: 'ORDER_GMV_UNRECONCILED',
            netPayout: null,
            actualIncomeSubtotal: 2100000,
            buyerPaidSubtotal: 2450000,
            estimatedIncomeSubtotal: 2200000,
            cogsSubtotal: 1200000,
            operatingCostsSubtotal: 80000,
            actualProfitSubtotal: 820000,
            estimatedProfitSubtotal: 920000,
            settledOrdersCount: 9,
            unverifiedCreatedAtCount: 1,
            missingPriceOrderCount: 0,
            coverage: {
              totalOrders: 12,
              actualIncomeCount: 9,
              missingActualIncomeCount: 3,
              missingCogsCount: 0
            },
            timeSeries: [
              { date: '2026-11-20', orders: 2, gmv: 400000, profit: 120000 },
              { date: '2026-11-21', orders: 3, gmv: 600000, profit: 200000 },
              { date: '2026-11-22', orders: 2, gmv: 450000, profit: 150000 },
              { date: '2026-11-23', orders: 5, gmv: 1050000, profit: 350000 }
            ],
            byChannel: [
              { channel: 'shopee', orders: 8, gmv: 1700000, netPayout: 1450000, actualIncomeSubtotal: 1450000 },
              { channel: 'tiktok', orders: 4, gmv: 800000, netPayout: 650000, actualIncomeSubtotal: 650000 }
            ]
          }
        })
      });
    }

    if (pathname === '/api/v1/analytics/cashflow-breakdown') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            totalOrders: 12,
            gmvAmount: 2500000,
            buyerPaidSubtotal: 2450000,
            actualIncomeSubtotal: 2100000,
            estimatedIncomeSubtotal: 2200000,
            cogsSubtotal: 1200000,
            operatingCostsSubtotal: 80000,
            actualProfitSubtotal: 820000,
            estimatedProfitSubtotal: 920000,
            settlementStatus: 'PENDING',
            sourceBreakdown: {
              productDiscount: { amount: -28170, subtotal: -28170, knownOrders: 12, missingOrders: 0 },
              shopVoucher: { amount: -15000, subtotal: -15000, knownOrders: 12, missingOrders: 0 },
              platformVoucher: { amount: 10000, subtotal: 10000, knownOrders: 12, missingOrders: 0 },
              fixedFee: { amount: -35000, subtotal: -35000, knownOrders: 12, missingOrders: 0 },
              serviceFee: { amount: -25000, subtotal: -25000, knownOrders: 12, missingOrders: 0 },
              paymentFee: { amount: -18000, subtotal: -18000, knownOrders: 12, missingOrders: 0 },
              affiliateFee: { amount: -5000, subtotal: -5000, knownOrders: 12, missingOrders: 0 },
              otherFees: { amount: 0, subtotal: 0, knownOrders: 12, missingOrders: 0 },
              totalFees: { amount: -83000, subtotal: -83000, knownOrders: 12, missingOrders: 0 },
              vat: { amount: -3200, subtotal: -3200, knownOrders: 12, missingOrders: 0 },
              pit: { amount: 0, subtotal: 0, knownOrders: 12, missingOrders: 0 },
              taxWithheld: { amount: -3200, subtotal: -3200, knownOrders: 12, missingOrders: 0 },
              shipping: { amount: 0, subtotal: 0, knownOrders: 12, missingOrders: 0 },
              refund: { amount: 0, subtotal: 0, knownOrders: 12, missingOrders: 0 }
            },
            coverage: {
              totalOrders: 12,
              actualIncomeCount: 9,
              missingActualIncomeCount: 3,
              missingCogsCount: 0
            }
          }
        })
      });
    }

    if (pathname === '/api/v1/analytics/finance-authority') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            checkedAtEpochMs: Date.now(),
            probeExecuted: true,
            shops: [
              {
                channel: 'shopee',
                shopId: 'shopA',
                shopName: 'Huy Vân Official (Shopee)',
                authStatus: 'ACTIVE',
                environment: 'production',
                authorityStatus: 'GRANTED',
                granted: true,
                probeMethod: 'REST_PROBE',
                message: 'Shopee finance authority granted'
              },
              {
                channel: 'tiktok',
                shopId: 'shopB',
                shopName: 'Huy Vân Store (TikTok)',
                authStatus: 'ACTIVE',
                environment: 'local_bridge',
                authorityStatus: 'READY_LOCAL_BRIDGE',
                granted: true,
                probeMethod: 'LOCAL_BRIDGE_HTTP',
                message: 'TikTok bridge available at :19510'
              }
            ]
          }
        })
      });
    }

    if (pathname === '/api/v1/analytics/sync-finance') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            shopId: 'shopA',
            channel: 'shopee',
            syncStatus: 'OK',
            syncedCount: 5,
            replayedCount: 2,
            observationCount: 7,
            skippedUnsettledCount: 1,
            skippedMissingOrderCount: 0,
            missingPermissions: [],
            blockers: []
          }
        })
      });
    }

    if (pathname === '/api/v1/analytics/order-finance-detail') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            channel: 'shopee',
            shopId: 'shopA',
            orderSn: 'SN-001',
            orderCreatedAt: Date.now() - 3600000,
            orderStatus: 'DELIVERED',
            orderGmv: 250000,
            gmvSourceStatus: 'ORDER_GMV_UNRECONCILED',
            actualIncome: 218000,
            incomeProvenance: 'SOURCE_EVENT',
            revision: 2,
            lastSettlementEventAt: Date.now() - 1800000,
            details: {
              productDiscount: -10000,
              shopVoucher: 0,
              platformVoucher: 5000,
              fixedFee: -12000,
              serviceFee: -8000,
              paymentFee: -7000,
              affiliateFee: 0,
              otherFees: 0,
              totalFees: -27000,
              vat: 0,
              pit: 0,
              taxWithheld: 0,
              shipping: 0,
              refund: 0
            },
            feeSignConvention: 'SIGNED_SELLER_VND',
            buyerPaid: 245000,
            estimatedIncome: 223000,
            buyerObservation: {
              amountVnd: 245000,
              sourceRef: 'shopee_buyer:BOBS-001',
              observedAt: Date.now() - 3500000,
              revision: 1
            },
            estimateObservation: {
              amountVnd: 223000,
              sourceRef: 'shopee_est:EST-001',
              observedAt: Date.now() - 3500000,
              revision: 1
            },
            cogsSnapshot: 140000,
            operatingCosts: 10000,
            netProfit: 68000,
            estimatedProfit: 73000,
            costProvenance: 'FULFILLMENT_COST_EVIDENCE',
            fulfillmentCostSnapshot: {
              originalCostVnd: 140000,
              sourceRef: 'cost_batch:BATCH-001',
              fulfilledAt: Date.now() - 2500000,
              components: [
                { masterSku: 'AT-001', quantity: 2, unitCostVnd: 70000, costEffectiveAt: Date.now() - 2500000, costRef: 'cost_batch:BATCH-001' }
              ]
            },
            events: [
              {
                revision: 2,
                sourceEventId: 'evt_settle_002',
                sourceRef: 'shopee_payout:PAY-002',
                eventKind: 'ADJUSTMENT',
                amountVnd: -2000,
                occurredAt: Date.now() - 1800000,
                details: { totalFees: -2000, fixedFee: 0, serviceFee: 0, paymentFee: 0 },
                feeTree: [
                  { id: 'adj_fee', parentId: null, sourceCode: 'service_adjustment', amountVnd: -2000 }
                ]
              },
              {
                revision: 1,
                sourceEventId: 'evt_settle_001',
                sourceRef: 'shopee_payout:PAY-001',
                eventKind: 'INITIAL_SETTLEMENT',
                amountVnd: 220000,
                occurredAt: Date.now() - 2000000,
                details: { totalFees: -25000, fixedFee: -12000, serviceFee: -6000, paymentFee: -7000 },
                feeTree: [
                  { id: 'root_fee', parentId: null, sourceCode: 'platform_fees', amountVnd: -25000 },
                  { id: 'fee_fixed', parentId: 'root_fee', sourceCode: 'fixed_fee', amountVnd: -12000 }
                ]
              }
            ],
            nextBeforeRevision: 1
          }
        })
      });
    }

    if (pathname.includes('/logistics-timeline')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            timeline: {
              eventsCount: 3,
              events: [
                { status: 'DELIVERED', description: 'Giao hàng thành công', occurredAt: Date.now() - 3600000 }
              ]
            }
          }
        })
      });
    }

    if (pathname === '/api/v1/analytics/top-products') {
      const tabParam = u.searchParams.get('tab') || 'DELIVERED';
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: [
            { sku: 'AT-001', itemName: `Áo Thun (${tabParam})`, totalQty: 14, totalGmv: 1750000 }
          ]
        })
      });
    }

    if (pathname === '/api/v1/analytics/staff-packing') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: [
            { staffId: 'op_kho_01', operatorId: 'Kho Huy Vân 1', packedCount: 9, firstPackedAt: Date.now() - 7200000, lastPackedAt: Date.now() - 1800000 }
          ]
        })
      });
    }

    // Default 200 for other /api routes
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: [] })
    });
  });

  const page = await context.newPage();

  // Listen for console errors
  const pageErrors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      pageErrors.push(msg.text());
    }
  });
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });

  // Test across 3 viewports
  const viewports = [
    { name: 'Desktop HD', width: 1366, height: 768 },
    { name: 'Desktop FHD', width: 1920, height: 1080 },
    { name: 'Mobile iPhone', width: 390, height: 844 }
  ];

  for (const vp of viewports) {
    console.log(`\n--- Testing Viewport: ${vp.name} (${vp.width}x${vp.height}) ---`);
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.goto(`${origin}/dashboard.html#sales`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(600);

    // Ensure sales view is active and loaded
    await page.evaluate(() => {
      if (typeof window.switchMainView === 'function') {
        window.switchMainView('view-sales-statistics', 'Báo cáo bán hàng');
      } else {
        document.querySelectorAll('.view-panel').forEach(v => v.style.display = 'none');
        const v = document.getElementById('view-sales-statistics');
        if (v) v.style.display = 'block';
      }
      if (window.OmiHubSalesReport && typeof window.OmiHubSalesReport.ensureLoaded === 'function') {
        window.OmiHubSalesReport.ensureLoaded();
      }
    });
    await page.waitForTimeout(600);

    // 1. Layout check: horizontal overflow
    const overflow = await page.evaluate(() => {
      return document.documentElement.scrollWidth > document.documentElement.clientWidth + 2;
    });
    assert(!overflow, `[${vp.name}] No horizontal overflow (scrollWidth <= clientWidth)`);

    // 2. Obsolete manual settlement check
    const obsoleteCheck = await page.evaluate(() => {
      const btn = document.getElementById('r35-btn-open-settlement');
      const modal = document.getElementById('r35-modal-settlement');
      return { hasBtn: !!btn, hasModal: !!modal };
    });
    assert(!obsoleteCheck.hasBtn, `[${vp.name}] Obsolete #r35-btn-open-settlement completely removed`);
    assert(!obsoleteCheck.hasModal, `[${vp.name}] Obsolete #r35-modal-settlement completely removed`);

    // 3. Date Pills check
    await page.locator('button[data-sales-preset="today"]').click();
    await page.waitForTimeout(200);
    let curPreset = await page.evaluate(() => window.OmiHubSalesReport?.getState()?.preset);
    assert(curPreset === 'today', `[${vp.name}] Date pill Today sets preset to today`);

    await page.locator('button[data-sales-preset="yesterday"]').click();
    await page.waitForTimeout(200);
    curPreset = await page.evaluate(() => window.OmiHubSalesReport?.getState()?.preset);
    assert(curPreset === 'yesterday', `[${vp.name}] Date pill Yesterday sets preset to yesterday`);

    await page.locator('button[data-sales-preset="7d"]').click();
    await page.waitForTimeout(200);
    curPreset = await page.evaluate(() => window.OmiHubSalesReport?.getState()?.preset);
    assert(curPreset === '7d', `[${vp.name}] Date pill 7d sets preset to 7d`);

    await page.locator('button[data-sales-preset="30d"]').click();
    await page.waitForTimeout(200);
    curPreset = await page.evaluate(() => window.OmiHubSalesReport?.getState()?.preset);
    assert(curPreset === '30d', `[${vp.name}] Date pill 30d sets preset to 30d`);

    // 4. Custom date filter check
    await page.locator('#r35-sales-from').fill('2026-11-01');
    await page.locator('#r35-sales-to').fill('2026-11-20');
    await page.locator('#r35-btn-apply-dates').click();
    await page.waitForTimeout(300);
    curPreset = await page.evaluate(() => window.OmiHubSalesReport?.getState()?.preset);
    assert(curPreset === 'custom', `[${vp.name}] Custom date filter sets preset to custom`);

    // 5. 4 Settlement tabs check
    const tabs = ['ALL', 'PENDING_SETTLEMENT', 'SETTLED', 'CANCELLED'];
    for (const tab of tabs) {
      await page.locator(`button[data-settlement-tab="${tab}"]`).click();
      await page.waitForTimeout(200);
      const curTab = await page.evaluate(() => window.OmiHubSalesReport?.getState()?.settlementTab);
      assert(curTab === tab, `[${vp.name}] Settlement tab ${tab} successfully activated`);
    }

    // 6. Signed values check: -28.170 ₫ exists, --28.170 does NOT exist
    const hasCorrectSign = await page.evaluate(() => {
      const text = document.getElementById('sales-report-dynamic-root')?.innerText || '';
      return text.includes('-28.170') && !text.includes('--28.170');
    });
    assert(hasCorrectSign, `[${vp.name}] Signed seller discount renders as -28.170 ₫ without double negative`);

    // 7. Badges check
    const hasBadges = await page.evaluate(() => {
      const gmvBadge = document.querySelector('[data-settlement-badge="ORDER_GMV_UNRECONCILED"]');
      const covBadge = document.getElementById('r35-coverage-badge');
      const missIncome = document.getElementById('r35-missing-income-badge');
      return !!gmvBadge && !!covBadge && !!missIncome;
    });
    assert(hasBadges, `[${vp.name}] Honest badges (GMV unreconciled, coverage, missing income) present`);

    // 8. Finance Authority & Sync buttons check
    await page.locator('#r35-btn-finance-authority').click();
    await page.waitForTimeout(300);
    const authModalVisible = await page.locator('#r35-modal-finance-authority').isVisible();
    assert(authModalVisible, `[${vp.name}] Finance Authority modal opened`);

    // Close modal
    await page.locator('#r35-modal-finance-authority button:has-text("Đóng")').first().click();
    await page.waitForTimeout(200);

    // Bounding-box containment check for Sales Report root inside #view-sales-statistics
    const vpClean = vp.name.replace(/\s+/g, '_').toLowerCase();
    const salesReportContainment = await page.evaluate(() => {
      const parent = document.getElementById('view-sales-statistics')?.getBoundingClientRect();
      const child = (document.getElementById('r35-sales-report-root') || document.getElementById('sales-report-dynamic-root'))?.getBoundingClientRect();
      if (!parent || !child) return { fitsLeft: false, fitsRight: false, parentWidth: 0, childWidth: 0 };
      return {
        fitsLeft: child.left >= parent.left - 2,
        fitsRight: child.right <= parent.right + 2,
        parentLeft: child.left,
        parentRight: child.right,
        parentWidth: parent.width,
        childWidth: child.width
      };
    });
    assert(salesReportContainment.fitsLeft && salesReportContainment.fitsRight, `[${vp.name}] #r35-sales-report-root strictly contained within #view-sales-statistics (parent: ${salesReportContainment.parentWidth}px, child: ${salesReportContainment.childWidth}px)`);

    // Capture full screenshot of Sales Statistics View for this viewport
    const scReportPath = path.join(SCREENSHOT_DIR, `r39_sales_report_${vpClean}.png`);
    await page.screenshot({ path: scReportPath, fullPage: false });
    console.log(`Screenshot: ${scReportPath} | R39 Sales Report verified for ${vp.name}`);

    // 9. Order Fulfillment & On-Demand Finance Detail check
    // Switch to order list view
    await page.evaluate(() => {
      if (typeof switchMainView === 'function') switchMainView('view-order-list');
      else {
        document.querySelectorAll('.view-panel').forEach(v => v.style.display = 'none');
        const v = document.getElementById('view-order-list');
        if (v) v.style.display = 'block';
      }
      if (typeof window.viewOrderDetail === 'function') {
        window.viewOrderDetail('SN-001');
      }
    });
    await page.waitForTimeout(400);

    const orderModalVisible = await page.locator('#modal-view-items').isVisible();
    assert(orderModalVisible, `[${vp.name}] Order quick-view modal opened`);

    // Check that Finance Card exists
    const finCardVisible = await page.locator('#finance-card-SN-001').isVisible();
    assert(finCardVisible, `[${vp.name}] Finance detail card rendered inside order detail modal`);

    // Click toggle button to load D1 finance detail
    await page.locator('#finance-card-SN-001 [id^="btn-toggle-finance-"]').click();
    await page.waitForSelector('#section-fin-buyer-SN-001', { state: 'visible', timeout: 5000 });

    // Verify Tab 1 (Buyer Observation)
    const hasBuyerObs = await page.evaluate(() => {
      const el = document.getElementById('section-fin-buyer-SN-001');
      return el && el.innerText.includes('245.000 ₫') && el.innerText.includes('shopee_buyer:BOBS-001');
    });
    assert(hasBuyerObs, `[${vp.name}] Buyer payment observation rendered in Buyer Tab`);

    // Click Tab 2 (Settlement)
    await page.locator('#btn-fin-tab-settle-SN-001').click();
    await page.waitForSelector('#section-fin-settle-SN-001', { state: 'visible', timeout: 5000 });

    const hasSettleDetail = await page.evaluate(() => {
      const el = document.getElementById('section-fin-settle-SN-001');
      if (!el) return false;
      const text = el.innerText;
      return text.includes('218.000 ₫') && // Actual Income
             text.includes('140.000 ₫') && // COGS
             text.includes('68.000 ₫') &&  // Net Profit
             text.includes('FeeTree') &&   // Nested fee hierarchy
             text.includes('Revision #2'); // Revision history
    });
    assert(hasSettleDetail, `[${vp.name}] Platform settlement, fee tree, and revision history rendered`);

    // Bounding-box containment check for #finance-card-SN-001 inside #modal-view-items-list
    const finCardContainment = await page.evaluate(() => {
      const parent = document.getElementById('modal-view-items-list')?.getBoundingClientRect();
      const child = document.getElementById('finance-card-SN-001')?.getBoundingClientRect();
      if (!parent || !child) return { fitsLeft: false, fitsRight: false, parentWidth: 0, childWidth: 0 };
      return {
        fitsLeft: child.left >= parent.left - 2,
        fitsRight: child.right <= parent.right + 2,
        parentLeft: parent.left,
        parentRight: parent.right,
        childLeft: child.left,
        childRight: child.right,
        parentWidth: parent.width,
        childWidth: child.width
      };
    });
    assert(finCardContainment.fitsLeft && finCardContainment.fitsRight, `[${vp.name}] #finance-card-SN-001 strictly contained within #modal-view-items-list (parent: ${finCardContainment.parentWidth}px, child: ${finCardContainment.childWidth}px, leftDiff: ${(finCardContainment.childLeft - finCardContainment.parentLeft).toFixed(1)}px, rightDiff: ${(finCardContainment.parentRight - finCardContainment.childRight).toFixed(1)}px)`);

    // Take screenshot of the open order detail modal with finance panel for this viewport
    const scPath = path.join(SCREENSHOT_DIR, `r39_finance_ui_${vpClean}.png`);
    await page.screenshot({ path: scPath, fullPage: false });
    console.log(`Screenshot: ${scPath} | R39 Order Finance Detail Modal verified for ${vp.name}`);

    // Close order modal before next viewport
    await page.evaluate(() => {
      if (typeof window.closeModal === 'function') window.closeModal('modal-view-items');
    });
    await page.waitForTimeout(200);
  }

  assert(pageErrors.length === 0, `Zero page console errors encountered (actual: ${pageErrors.length})`);
  if (pageErrors.length > 0) {
    console.error('Page errors:', pageErrors);
  }

} catch (err) {
  console.error(`[R39-E2E] HARNESS EXCEPTION: ${err?.stack || err}`);
  failures.push(String(err));
} finally {
  if (context) {
    try { await context.close(); } catch (_) {}
  }
  if (server) {
    try { server.close(); } catch (_) {}
  }

  // Lifecycle cleanup
  try {
    execSync(`powershell -NoProfile -ExecutionPolicy Bypass -File E:\\ShopHuyVan\\tools\\SHV_TEST_ARTIFACT_LIFECYCLE.ps1 -Action Cleanup -RunId ${RUN_ID}`, {
      stdio: 'inherit'
    });
  } catch (e) {
    console.warn(`[R39-E2E] Lifecycle Cleanup notice: ${e.message}`);
  }
}

console.log('\n==========================================================');
console.log(`[R39-E2E] SUMMARY: ${failures.length === 0 ? 'ALL CHECKS PASSED ✅' : 'FAILURES OCCURRED ❌'}`);
console.log(`Failures count: ${failures.length}`);
console.log('==========================================================');

if (failures.length > 0) {
  process.exit(1);
} else {
  process.exit(0);
}
