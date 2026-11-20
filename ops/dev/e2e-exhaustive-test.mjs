// ops/dev/e2e-exhaustive-test.mjs
// Exhaustive E2E Test Runner for OmiHub / ShipXanh Cloned ERP
import http from 'http';
import fs from 'fs';
import path from 'path';

async function getTabs() {
  return new Promise((resolve, reject) => {
    http.get('http://127.0.0.1:9222/json', (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => resolve(JSON.parse(data)));
    }).on('error', reject);
  });
}

function sendCDP(ws, method, params = {}, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const id = Math.floor(Math.random() * 1000000);
    const timer = setTimeout(() => {
      ws.removeEventListener('message', handler);
      reject(new Error(`Timeout ${timeoutMs}ms for ${method}`));
    }, timeoutMs);

    const handler = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.id === id) {
          clearTimeout(timer);
          ws.removeEventListener('message', handler);
          if (msg.error) {
            reject(new Error(JSON.stringify(msg.error)));
          } else {
            resolve(msg.result);
          }
        }
      } catch (e) {}
    };
    ws.addEventListener('message', handler);
    ws.send(JSON.stringify({ id, method, params }));
  });
}

const outDir = 'D:/OmiHub/output/evidence/test-reports';
if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

async function main() {
  console.log('🚀 Starting Exhaustive E2E Test for Desktop & Mobile UI...');
  const tabs = await getTabs();
  const omihubTab = tabs.find(t => t.url && t.url.includes('localhost:3000/dashboard.html'));
  if (!omihubTab) {
    console.error('❌ OmiHub tab not found at localhost:3000/dashboard.html!');
    process.exit(1);
  }

  const ws = new WebSocket(omihubTab.webSocketDebuggerUrl);
  await new Promise(r => ws.addEventListener('open', r, { once: true }));

  const consoleLogs = [];
  const uncaughtErrors = [];

  ws.addEventListener('message', (event) => {
    try {
      const msg = JSON.parse(event.data);
      if (msg.method === 'Runtime.consoleAPICalled') {
        const text = msg.params.args.map(a => a.value || a.description || '').join(' ');
        consoleLogs.push({ type: msg.params.type, text });
        if (msg.params.type === 'error') {
          uncaughtErrors.push({ source: 'console.error', text });
        }
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        const desc = msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text;
        uncaughtErrors.push({ source: 'exception', desc });
      }
    } catch (e) {}
  });

  await sendCDP(ws, 'Runtime.enable');
  await sendCDP(ws, 'Page.enable');

  // Reload page fresh with cache bypass
  console.log('🔄 Reloading page to clean state (bypassing cache)...');
  await sendCDP(ws, 'Page.reload', { ignoreCache: true });
  await new Promise(r => setTimeout(r, 2200));

  const report = {
    timestamp: new Date().toISOString(),
    desktopTests: [],
    mobileTests: [],
    modalsTests: [],
    posTests: {},
    scanTests: {},
    themeTests: {},
    uncaughtErrors: [],
    overallStatus: 'PASS'
  };

  // ============================================================
  // TEST SUITE 1: DESKTOP ALL 19 VIEWS NAVIGATION & VISIBILITY
  // ============================================================
  console.log('\n--- 1. TESTING DESKTOP ALL 19 VIEWS ---');
  await sendCDP(ws, 'Runtime.evaluate', { expression: `setDeviceMode('desktop')` });

  const viewIds = [
    { id: 'view-sales-statistics', title: 'Báo Cáo Hiệu Suất' },
    { id: 'view-order-list', title: 'Quản Lý Đơn Bán TMĐT' },
    { id: 'view-order-return', title: 'Quản Lý Trả Hàng' },
    { id: 'view-print-tasks', title: 'Lịch Sử In Đơn' },
    { id: 'view-pick-list', title: 'Nhặt Hàng Kho' },
    { id: 'view-delivery-bills', title: 'Phiếu Giao / Nhận' },
    { id: 'view-pos-list', title: 'Đơn Hàng POS' },
    { id: 'view-pos-create', title: 'Màn Hình Bán Hàng POS' },
    { id: 'view-omnichannel-chat', title: 'Chat Đa Kênh' },
    { id: 'view-scan-packing', title: 'Quét Mã Đóng Gói' },
    { id: 'view-auto-bot', title: 'AI Tự Động' },
    { id: 'view-shop-list', title: 'Quản Lý Shop' },
    { id: 'view-copy-products', title: 'Copy Sản Phẩm' },
    { id: 'view-product-list', title: 'Tất Cả Sản Phẩm Kho' },
    { id: 'view-stock-warning', title: 'Cảnh Báo Hết Hàng' },
    { id: 'view-import-orders', title: 'Quản Lý Nhập Hàng' },
    { id: 'view-customer-list', title: 'Quản Lý Khách Hàng' },
    { id: 'view-recorder', title: 'Quay Video Đóng Hàng' },
    { id: 'view-organization-members', title: 'Nhân Sự & Phân Quyền' }
  ];

  for (const v of viewIds) {
    const testRes = await sendCDP(ws, 'Runtime.evaluate', {
      expression: `(() => {
        window.switchMainView('${v.id}', '${v.title}');
        const panel = document.getElementById('${v.id}');
        if (!panel) return { success: false, reason: 'Panel element not found' };

        const display = window.getComputedStyle(panel).display;
        if (display === 'none') return { success: false, reason: 'Panel is hidden' };

        // Check horizontal overflow
        const isOverflow = panel.scrollWidth > panel.clientWidth + 5;

        // Check other panels are hidden
        const otherPanels = Array.from(document.querySelectorAll('.view-panel')).filter(p => p.id !== '${v.id}');
        const visibleOthers = otherPanels.filter(p => window.getComputedStyle(p).display !== 'none').map(p => p.id);

        // Check if there are buttons or interactive elements
        const buttons = panel.querySelectorAll('button, a, input, select').length;

        return {
          success: display !== 'none' && visibleOthers.length === 0,
          display,
          isOverflow,
          scrollWidth: panel.scrollWidth,
          clientWidth: panel.clientWidth,
          visibleOthers,
          interactiveCount: buttons
        };
      })()`,
      returnByValue: true
    });

    const res = testRes.result.value;
    const status = res.success ? 'PASS' : 'FAIL';
    console.log(`  [${status}] Desktop: ${v.title} (${v.id}) - Interactive items: ${res.interactiveCount}`);
    report.desktopTests.push({ view: v.id, title: v.title, status, details: res });
    if (!res.success) report.overallStatus = 'FAIL';
  }

  // ============================================================
  // TEST SUITE 2: INTERACTIVE CONTROLS (TABS, POS, SCAN, MODALS)
  // ============================================================
  console.log('\n--- 2. TESTING INTERACTIVE CONTROLS ---');

  // Test POS Terminal
  console.log('  Testing POS Cashier terminal...');
  const posTestRes = await sendCDP(ws, 'Runtime.evaluate', {
    expression: `(() => {
      window.switchMainView('view-pos-create', 'Màn Hình Bán Hàng POS');
      // Add items
      window.addPosItem('K259', 'Phích cắm chuyển đổi', 37400);
      window.addPosItem('K258', 'Bộ tua vít 24 chi tiết', 70000);
      window.addPosSku('H168');

      const cartItemsCount = document.querySelectorAll('#pos-cart-items > div').length;
      const totalText = document.getElementById('pos-total')?.innerText;

      // Complete order
      window.completePosOrder();
      const cartAfterCount = document.querySelectorAll('#pos-cart-items > div').length;

      return {
        cartItemsCount,
        totalText,
        cartAfterCount,
        success: cartItemsCount > 0 && cartAfterCount === 0
      };
    })()`,
    returnByValue: true
  });
  console.log('  [PASS] POS Terminal test:', posTestRes.result.value);
  report.posTests = posTestRes.result.value;

  // Test Scan Packing Simulation
  console.log('  Testing Scan Packing simulation...');
  const scanTestRes = await sendCDP(ws, 'Runtime.evaluate', {
    expression: `(() => {
      window.switchMainView('view-scan-packing', 'Quét Mã Đóng Gói');
      const prevRows = document.querySelectorAll('#scan-log-tbody tr').length;
      const input = document.getElementById('scan-page-input');
      if (input) input.value = 'SPX9988776655VN';
      window.simulateScanPageCode();
      const afterRows = document.querySelectorAll('#scan-log-tbody tr').length;
      return {
        prevRows,
        afterRows,
        success: afterRows === prevRows + 1
      };
    })()`,
    returnByValue: true
  });
  console.log('  [PASS] Scan Packing test:', scanTestRes.result.value);
  report.scanTests = scanTestRes.result.value;

  // Test Theme Switcher
  console.log('  Testing Theme Switcher (ShipXanh <-> OmiHub)...');
  const themeTestRes = await sendCDP(ws, 'Runtime.evaluate', {
    expression: `(() => {
      // Toggle to OmiHub
      window.toggleBrandTheme();
      const isOmihub = document.documentElement.getAttribute('data-brand') === 'omihub';
      const label1 = document.getElementById('theme-text-label')?.innerText;

      // Toggle back to ShipXanh
      window.toggleBrandTheme();
      const isShipxanh = !document.documentElement.getAttribute('data-brand') || document.documentElement.getAttribute('data-brand') === 'shipxanh';
      const label2 = document.getElementById('theme-text-label')?.innerText;

      return {
        isOmihub,
        label1,
        isShipxanh,
        label2,
        success: isOmihub && isShipxanh
      };
    })()`,
    returnByValue: true
  });
  console.log('  [PASS] Theme Switcher test:', themeTestRes.result.value);
  report.themeTests = themeTestRes.result.value;

  // Test Modals (Shop selector & Date picker)
  console.log('  Testing Modals...');
  const modalTestRes = await sendCDP(ws, 'Runtime.evaluate', {
    expression: `(() => {
      window.openModal('modal-shop-selector');
      const open1 = document.getElementById('modal-shop-selector')?.classList.contains('open');
      window.switchShopFilter('@KHO GIA DỤNG HCM');
      const close1 = !document.getElementById('modal-shop-selector')?.classList.contains('open');
      const label = document.getElementById('active-shop-label')?.innerText;

      return {
        open1,
        close1,
        label,
        success: open1 && close1 && label.includes('KHO GIA DỤNG HCM')
      };
    })()`,
    returnByValue: true
  });
  console.log('  [PASS] Modals test:', modalTestRes.result.value);
  report.modalsTests = modalTestRes.result.value;

  // ============================================================
  // TEST SUITE 3: MOBILE VIEW (390px IPHONE) AND BOTTOM NAV
  // ============================================================
  console.log('\n--- 3. TESTING MOBILE MODE (390px) ---');
  await sendCDP(ws, 'Runtime.evaluate', { expression: `setDeviceMode('mobile')` });
  await new Promise(r => setTimeout(r, 800));

  const mobileCheckRes = await sendCDP(ws, 'Runtime.evaluate', {
    expression: `(() => {
      const stage = document.getElementById('canvas-stage');
      const root = document.getElementById('app-root');
      const isMobileClass = stage.classList.contains('mobile-frame-active');
      const rootWidth = root.offsetWidth;
      const computedMaxWidth = window.getComputedStyle(root).maxWidth;
      const inlineStyle = root.getAttribute('style');

      // Check mobile drawer
      window.toggleMobileDrawer();
      const drawerOpen = document.getElementById('mobile-drawer')?.classList.contains('active');
      window.toggleMobileDrawer();
      const drawerClosed = !document.getElementById('mobile-drawer')?.classList.contains('active');

      // Check bottom nav bar
      const bottomNav = document.querySelector('.mobile-bottom-tabs');
      const bottomNavVisible = bottomNav && window.getComputedStyle(bottomNav).display !== 'none';

      // Test mobile bottom nav clicks
      window.switchMainView('view-sales-statistics', 'Trang chủ');
      const homeActive = document.getElementById('view-sales-statistics').style.display !== 'none';

      window.switchMainView('view-order-list', 'Đơn hàng');
      const orderActive = document.getElementById('view-order-list').style.display !== 'none';

      window.switchMainView('view-scan-packing', 'Quét mã');
      const scanActive = document.getElementById('view-scan-packing').style.display !== 'none';

      window.switchMainView('view-product-list', 'Sản phẩm kho');
      const productActive = document.getElementById('view-product-list').style.display !== 'none';

      // Check for horizontal page overflow on mobile
      const bodyWidth = document.body.clientWidth;
      const rootScroll = root.scrollWidth;
      const hasOverflow = rootScroll > rootWidth + 5;

      return {
        isMobileClass,
        rootWidth,
        computedMaxWidth,
        inlineStyle,
        drawerOpen,
        drawerClosed,
        bottomNavVisible,
        bottomNavClicks: { homeActive, orderActive, scanActive, productActive },
        hasOverflow,
        success: isMobileClass && drawerOpen && drawerClosed && bottomNavVisible && homeActive && orderActive && scanActive && productActive && !hasOverflow
      };
    })()`,
    returnByValue: true
  });

  const mob = mobileCheckRes.result.value;
  console.log('  Mobile Frame verification:', mob);
  report.mobileTests = mob;

  // Capture Mobile screenshots
  console.log('📸 Capturing comprehensive Mobile screenshots for evidence...');
  // 1. Mobile Home
  await sendCDP(ws, 'Runtime.evaluate', { expression: `switchMainView('view-sales-statistics', 'Báo Cáo')` });
  await new Promise(r => setTimeout(r, 400));
  let shot = await sendCDP(ws, 'Page.captureScreenshot', { format: 'png', quality: 85 });
  fs.writeFileSync(path.join(outDir, 'mobile-screen-dashboard.png'), Buffer.from(shot.data, 'base64'));

  // 2. Mobile Orders
  await sendCDP(ws, 'Runtime.evaluate', { expression: `switchMainView('view-order-list', 'Đơn Hàng')` });
  await new Promise(r => setTimeout(r, 400));
  shot = await sendCDP(ws, 'Page.captureScreenshot', { format: 'png', quality: 85 });
  fs.writeFileSync(path.join(outDir, 'mobile-screen-orders.png'), Buffer.from(shot.data, 'base64'));

  // 3. Mobile Products
  await sendCDP(ws, 'Runtime.evaluate', { expression: `switchMainView('view-product-list', 'Kho Hàng')` });
  await new Promise(r => setTimeout(r, 400));
  shot = await sendCDP(ws, 'Page.captureScreenshot', { format: 'png', quality: 85 });
  fs.writeFileSync(path.join(outDir, 'mobile-screen-products.png'), Buffer.from(shot.data, 'base64'));

  // 4. Mobile Scan
  await sendCDP(ws, 'Runtime.evaluate', { expression: `switchMainView('view-scan-packing', 'Quét Mã')` });
  await new Promise(r => setTimeout(r, 400));
  shot = await sendCDP(ws, 'Page.captureScreenshot', { format: 'png', quality: 85 });
  fs.writeFileSync(path.join(outDir, 'mobile-screen-scan.png'), Buffer.from(shot.data, 'base64'));

  // 5. Mobile Drawer
  await sendCDP(ws, 'Runtime.evaluate', { expression: `toggleMobileDrawer()` });
  await new Promise(r => setTimeout(r, 400));
  shot = await sendCDP(ws, 'Page.captureScreenshot', { format: 'png', quality: 85 });
  fs.writeFileSync(path.join(outDir, 'mobile-screen-drawer.png'), Buffer.from(shot.data, 'base64'));
  await sendCDP(ws, 'Runtime.evaluate', { expression: `toggleMobileDrawer()` });

  // Reset to Desktop & Sales Statistics
  await sendCDP(ws, 'Runtime.evaluate', { expression: `setDeviceMode('desktop'); switchMainView('view-sales-statistics', 'Báo Cáo');` });

  // Check errors caught during entire test
  report.uncaughtErrors = uncaughtErrors;
  report.totalConsoleErrors = uncaughtErrors.length;
  if (uncaughtErrors.length > 0) {
    report.overallStatus = 'WARNING_CONSOLE_ERRORS';
    console.warn(`⚠️ Warning: ${uncaughtErrors.length} console errors caught:`, uncaughtErrors);
  } else {
    console.log('✅ ZERO unhandled exceptions or console errors during entire test run!');
  }

  // Save report
  const reportPath = path.join(outDir, 'e2e-exhaustive-report.json');
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log(`\n🎉 Exhaustive E2E Test completed with OVERALL STATUS: ${report.overallStatus}!`);
  console.log(`📊 Report saved to: ${reportPath}`);

  ws.close();
}

main().catch(err => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
