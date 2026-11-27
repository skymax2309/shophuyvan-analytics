/**
 * ShopHuyVan OmiHub — R39 Mobile Scanner & Viewport Verification
 * File: analytics/scripts/test-r39-mobile-scanner.mjs
 *
 * Suites:
 * 1. CSS Viewport & Mobile Preview Bar Elimination (Part A)
 * 2. Date Presets & Dynamic Asia/Ho_Chi_Minh Timezone (Part A)
 * 3. Real Camera Scanner JS Module Structure & Workflows (Part B)
 * 4. HTML Viewport & View-Scan-Packing Template Parity (Part D)
 * 5. Scanner Logic Execution, Normalization & Two-Step Confirmation (Part B/D)
 * 6. P0 & P1 Negative Regression Tests (Fail-Closed Backend Boundaries, P0-1, P0-2, P1-1..P1-5)
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildAuthenticatedAppShell } from '../services/app/src/modules/auth/app-shell.service.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function createMockDOM() {
  const elements = {};
  return {
    elements,
    getElementById(id) {
      if (!this.elements[id]) {
        this.elements[id] = {
          id,
          innerText: '',
          innerHTML: '',
          value: '',
          style: {},
          classList: {
            classes: new Set(),
            add(c) { this.classes.add(c); },
            remove(c) { this.classes.delete(c); },
            contains(c) { return this.classes.has(c); }
          },
          addEventListener() {},
          removeEventListener() {},
          play() { return Promise.resolve(); },
          pause() {},
          setAttribute() {},
          appendChild(child) { if (child && child.id) elements[child.id] = child; return child; }
        };
      }
      return this.elements[id];
    },
    querySelectorAll() { return []; },
    createElement(tag) {
      return {
        tagName: tag.toUpperCase(),
        id: '',
        innerText: '',
        innerHTML: '',
        style: {},
        classList: {
          classes: new Set(),
          add(c) { this.classes.add(c); },
          remove(c) { this.classes.delete(c); },
          contains(c) { return this.classes.has(c); }
        },
        getContext() { return { drawImage() {}, toDataURL: () => 'data:image/jpeg;base64,mock' }; },
        addEventListener() {},
        setAttribute() {}
      };
    }
  };
}

test('R39-PART-A: CSS Viewport & Mobile Preview Bar Elimination', () => {
  const cssPath = path.join(ROOT, 'apps/fe/css/omihub-dashboard-shell.css');
  const css = fs.readFileSync(cssPath, 'utf8');

  // Verify @media (max-width: 1024px) hides .view-control-bar
  assert.ok(css.includes('@media (max-width: 1024px)'), 'CSS must include @media (max-width: 1024px)');
  assert.ok(css.includes('.view-control-bar {') && css.includes('display: none !important;'), 'Must hide .view-control-bar on mobile');
  assert.ok(css.includes('.canvas-stage.mobile-frame-active .app-root'), 'Must reset mobile-frame-active on real mobile');
  assert.ok(css.includes('safe-area-inset-top'), 'Must respect iOS safe-area-inset-top');
  assert.ok(css.includes('safe-area-inset-bottom'), 'Must respect iOS safe-area-inset-bottom');

  // Verify scanner viewfinder CSS
  assert.ok(css.includes('.scanner-viewfinder-container'), 'Must define .scanner-viewfinder-container');
  assert.ok(css.includes('.scanner-camera-stage'), 'Must define .scanner-camera-stage');
  assert.ok(css.includes('.scanner-reticle-overlay'), 'Must define .scanner-reticle-overlay');
  assert.ok(css.includes('.scanner-reticle-laser'), 'Must define .scanner-reticle-laser');
  assert.ok(css.includes('.scanner-toolbar-controls'), 'Must define .scanner-toolbar-controls');
  assert.ok(css.includes('.scanner-resolved-card'), 'Must define .scanner-resolved-card');
  assert.ok(css.includes('.scanner-timeline-node'), 'Must define .scanner-timeline-node');
});

test('R39-PART-A: Date Presets & Dynamic Asia/Ho_Chi_Minh Timezone', () => {
  const jsPath = path.join(ROOT, 'apps/fe/js/dashboard/omihub-live-hydrate.js');
  const js = fs.readFileSync(jsPath, 'utf8');

  // Verify no hardcoded 19/11/2026 in date filter logic
  assert.ok(!js.includes("'19/11/2026 — 19/11/2026'"), 'Must remove hardcoded 19/11/2026 from hydrate.js');
  assert.ok(js.includes('Asia/Ho_Chi_Minh'), 'Must use Asia/Ho_Chi_Minh timezone');
  assert.ok(js.includes('OmiHubSalesReport.setPreset'), 'Must delegate to OmiHubSalesReport.setPreset');

  // Verify unauthenticated entry HTML does not hardcode 19/11/2026 or leak post-auth shell elements
  const htmlFe = fs.readFileSync(path.join(ROOT, 'apps/fe/dashboard.html'), 'utf8');
  const htmlRoot = fs.readFileSync(path.join(ROOT, 'dashboard.html'), 'utf8');
  assert.ok(!htmlFe.includes('<span id="active-date-display">19/11/2026'), 'apps/fe/dashboard.html must not hardcode 19/11/2026');
  assert.ok(!htmlRoot.includes('<span id="active-date-display">19/11/2026'), 'root dashboard.html must not hardcode 19/11/2026');
  assert.ok(!htmlFe.includes('id="active-date-display"'), 'apps/fe/dashboard.html must not leak #active-date-display pre-auth');
  assert.ok(!htmlRoot.includes('id="active-date-display"'), 'root dashboard.html must not leak #active-date-display pre-auth');

  // Verify authenticated app-shell renders dynamic "Hôm nay" post-auth
  const adminShell = buildAuthenticatedAppShell({
    sub: 'admin_1',
    email: 'admin@test.local',
    fullName: 'Admin',
    role: 'ADMIN',
    allowedShopIds: ['*'],
    iat: 1,
    exp: 9999999999,
    tokenVersion: 1,
  }).shellHtml;
  assert.ok(adminShell.includes('<span id="active-date-display">Hôm nay</span>'), 'Authenticated shell must display Hôm nay');
  assert.ok(!adminShell.includes('<span id="active-date-display">19/11/2026'), 'Authenticated shell must not hardcode 19/11/2026 in active-date-display');
});

test('R39-PART-B: Real Camera Scanner JS Module Structure & Workflows', () => {
  const scannerPath = path.join(ROOT, 'apps/fe/js/scanner/omihub-camera-scanner.js');
  assert.ok(fs.existsSync(scannerPath), 'omihub-camera-scanner.js must exist');
  const code = fs.readFileSync(scannerPath, 'utf8');

  // Under 200KB limit
  const stat = fs.statSync(scannerPath);
  assert.ok(stat.size < 200000, `File size ${stat.size} exceeds 200KB`);

  // Verify Camera API
  assert.ok(code.includes('navigator.mediaDevices.getUserMedia'), 'Must use navigator.mediaDevices.getUserMedia');
  assert.ok(code.includes("facingMode: { ideal: state.facingMode }"), 'Must request rear camera by default');
  assert.ok(code.includes('BarcodeDetector'), 'Must support BarcodeDetector');
  assert.ok(code.includes('getReticleCropCanvas'), 'Must support reticle crop canvas for fast 1D/2D scanning');
  assert.ok(code.includes('stopCamera'), 'Must cleanly stop media tracks on exit/switch');
  assert.ok(code.includes('CAMERA_DECODE_UNSUPPORTED'), 'Must report hardware decode support warning');

  // Verify Workflows
  assert.ok(code.includes("mode: 'packing'"), 'Must have packing mode');
  assert.ok(code.includes('executePackingWorkflow'), 'Must implement packing workflow');
  assert.ok(code.includes('executeViewWorkflow'), 'Must implement view workflow');
  assert.ok(code.includes('executeReturnWorkflow'), 'Must implement return workflow');
  assert.ok(code.includes('confirmPackCurrentOrder'), 'Must support marking packed with server confirmation');
  assert.ok(code.includes('confirmReturnCurrentOrder'), 'Must support marking return receipt with server confirmation');
  assert.ok(code.includes('capturePhotoThumbnail'), 'Must support auto photo proof');
  assert.ok(code.includes('playScanBeep'), 'Must support Web Audio API beep');
  assert.ok(code.includes('setupPhysicalScannerListener'), 'Must support physical barcode gun Enter key');
  assert.ok(code.includes('teardownOnViewSwitch'), 'Must support teardown on view switch');

  // Verify Public API
  assert.ok(code.includes('window.OmiHubScanner ='), 'Must expose window.OmiHubScanner');
});

test('R39-PART-D: HTML Viewport & View-Scan-Packing Template Parity', () => {
  const htmlFe = fs.readFileSync(path.join(ROOT, 'apps/fe/dashboard.html'), 'utf8');
  const htmlRoot = fs.readFileSync(path.join(ROOT, 'dashboard.html'), 'utf8');
  const gateBoot = fs.readFileSync(path.join(ROOT, 'apps/fe/js/dashboard/omihub-gate-boot.js'), 'utf8');
  const bootstrapJs = fs.readFileSync(path.join(ROOT, 'apps/fe/js/dashboard/omihub-live-bootstrap.js'), 'utf8');

  // Both unauthenticated shell entry files must have exact same byte length
  assert.equal(htmlFe.length, htmlRoot.length, 'apps/fe/dashboard.html and root dashboard.html must be identical in length');

  // Check viewport-fit=cover + server gate bootloader on entry HTML and negative pre-auth non-leak
  assert.ok(htmlFe.includes('viewport-fit=cover'), 'Must include viewport-fit=cover in viewport meta');
  assert.ok(htmlFe.includes('./js/dashboard/omihub-gate-boot.js'), 'Must include omihub-gate-boot.js bootloader');
  assert.ok(!htmlFe.includes('omihub-camera-scanner.js'), 'Unauthenticated apps/fe/dashboard.html must not include scanner script pre-auth');
  assert.ok(!htmlRoot.includes('omihub-camera-scanner.js'), 'Unauthenticated root dashboard.html must not include scanner script pre-auth');
  assert.ok(!htmlFe.includes('id="view-scan-packing"'), 'Unauthenticated apps/fe/dashboard.html must not leak #view-scan-packing pre-auth');
  assert.ok(!htmlRoot.includes('id="view-scan-packing"'), 'Unauthenticated root dashboard.html must not leak #view-scan-packing pre-auth');

  // Check bootloader mobile webapp meta + post-auth scanner script order
  assert.ok(gateBoot.includes('ensureMobileWebAppMeta'), 'Gate bootloader must define ensureMobileWebAppMeta');
  assert.ok(gateBoot.includes('apple-mobile-web-app-capable'), 'Gate bootloader must set apple-mobile-web-app-capable');
  assert.ok(gateBoot.includes('theme-color'), 'Gate bootloader must set theme-color');
  const appShellIdx = gateBoot.indexOf("'/api/v1/auth/app-shell'");
  const scannerLoadIdx = gateBoot.indexOf('./js/scanner/omihub-camera-scanner.js');
  assert.ok(appShellIdx >= 0 && gateBoot.indexOf('AUTHENTICATED_SCRIPTS') >= 0 && scannerLoadIdx >= 0, 'Gate bootloader must include omihub-camera-scanner.js in AUTHENTICATED_SCRIPTS');

  // Check authenticated ADMIN shell scanner DOM parity
  const adminClaims = {
    sub: 'admin_1',
    email: 'admin@test.local',
    fullName: 'Admin',
    role: 'ADMIN',
    allowedShopIds: ['*'],
    iat: 1,
    exp: 9999999999,
    tokenVersion: 1,
  };
  const shellHtml = buildAuthenticatedAppShell(adminClaims).shellHtml;
  assert.ok(shellHtml.includes('id="view-scan-packing"'), 'Authenticated shell must have #view-scan-packing');
  assert.ok(shellHtml.includes('id="scanner-detector-warning-box"'), 'Authenticated shell must have #scanner-detector-warning-box');
  assert.ok(shellHtml.includes('class="scanner-viewfinder-container"'), 'Authenticated shell must have .scanner-viewfinder-container');
  assert.ok(shellHtml.includes('id="scanner-camera-video"'), 'Authenticated shell must have #scanner-camera-video');
  assert.ok(shellHtml.includes('id="btn-scanner-start-camera"'), 'Authenticated shell must have #btn-scanner-start-camera');
  assert.ok(shellHtml.includes('id="btn-scanner-flip-camera"'), 'Authenticated shell must have #btn-scanner-flip-camera');
  assert.ok(shellHtml.includes('id="btn-scanner-toggle-torch"'), 'Authenticated shell must have #btn-scanner-toggle-torch');
  assert.ok(shellHtml.includes('id="scanner-auto-photo-check"'), 'Authenticated shell must have #scanner-auto-photo-check');
  assert.ok(shellHtml.includes('id="scan-page-input"'), 'Authenticated shell must have #scan-page-input');
  assert.ok(shellHtml.includes('id="scanner-resolved-order-card"'), 'Authenticated shell must have #scanner-resolved-order-card');

  // Check 3 mode tabs
  assert.ok(shellHtml.includes('data-mode="packing"'), 'Must have packing mode tab');
  assert.ok(shellHtml.includes('data-mode="view"'), 'Must have view mode tab');
  assert.ok(shellHtml.includes('data-mode="return"'), 'Must have return mode tab');

  // Negative RBAC check: unauthorized role (SHIPPER) must not receive scanner view
  const shipperShell = buildAuthenticatedAppShell({ ...adminClaims, role: 'SHIPPER', allowedShopIds: ['shopA'] }).shellHtml;
  assert.ok(!shipperShell.includes('id="view-scan-packing"'), 'SHIPPER authenticated shell must not expose #view-scan-packing');

  // Check post-auth router teardown call in bootstrap module
  assert.ok(bootstrapJs.includes('window.OmiHubScanner.teardown()'), 'Must invoke OmiHubScanner.teardown in switchMainView');
});

test('R39-PART-B/D: Scanner Logic Execution, Normalization & Two-Step Confirmation', async () => {
  const scannerPath = path.join(ROOT, 'apps/fe/js/scanner/omihub-camera-scanner.js');
  const code = fs.readFileSync(scannerPath, 'utf8');

  const mockDOM = createMockDOM();
  const toasts = [];
  const mockWindow = {
    document: mockDOM,
    navigator: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } },
    showToast: (msg, type) => toasts.push({ msg, type }),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id),
    requestAnimationFrame: (fn) => setTimeout(fn, 16),
    URL: globalThis.URL,
    Date: globalThis.Date,
    Math: globalThis.Math,
    console: globalThis.console,
    apiRequest: async (method, path, options) => {
      if (path.includes('/returns/')) {
        return {
          ok: true,
          status: 200,
          json: {
            status: 'ok',
            already_received: false,
            order: {
              order_id: options?.body?.order_id || 'ord_shopee_return_9999',
              oms_status: 'RETURN',
              shipping_status: 'LOGISTICS_RETURN_PACKAGE_RECEIVED',
              return_received_at: '2026-11-23 14:00:00'
            }
          }
        };
      }
      var decodedId = path.split('/')[3] ? decodeURIComponent(path.split('/')[3]) : (options?.body?.order_ids?.[0] || 'ord_shopee_2611231XU9TD80');
      return {
        ok: true,
        status: 200,
        json: {
          success: true,
          status: 'ok',
          changed: true,
          order: {
            order_id: decodedId,
            oms_status: 'PENDING',
            shipping_status: 'LOGISTICS_PACKAGED'
          },
          data: { orderSn: options?.body?.orderSns?.[0] }
        }
      };
    },
    __OMIHUB_LIVE_STATE__: {
      orders: [
        {
          id: 'ord_shopee_2611231XU9TD80',
          order_sn: '2611231XU9TD80',
          shop_id: 'shop_shopee_01',
          channel: 'shopee',
          tracking_number: 'OFG249067487217585',
          shipping_carrier: 'SPX Express',
          warehouse_status: 'CHO_XAC_NHAN',
          status: 'READY_TO_SHIP',
          items: [{ item_name: 'Áo thun nam Huy Vân Premium', sku: 'AT-HV-01', quantity: 2 }]
        },
        {
          id: 'ord_lazada_534427514747949',
          order_sn: '534427514747949',
          shop_id: 'shop_lazada_01',
          channel: 'lazada',
          tracking_number: 'JNTMP0043882106VNA',
          shipping_carrier: 'J&T Express',
          warehouse_status: 'CHO_XAC_NHAN',
          status: 'READY_TO_SHIP',
          items: [{ item_name: 'Quần Jeans nam co giãn', sku: 'QJ-HV-02', quantity: 1 }]
        },
        {
          id: 'ord_shopee_return_9999',
          order_sn: '2611231RET9999',
          shop_id: 'shop_shopee_01',
          channel: 'shopee',
          tracking_number: 'RET88889999',
          shipping_carrier: 'SPX Return',
          warehouse_status: 'RETURN',
          status: 'RETURN',
          shipping_status: 'FAILED_DELIVERY',
          items: [{ item_name: 'Áo khoác gió hoàn hàng', sku: 'AK-HV-03', quantity: 1 }]
        }
      ]
    }
  };

  // Evaluate scanner script in mock sandbox
  const vm = await import('node:vm');
  const context = vm.createContext(mockWindow);
  vm.runInContext(code, context);

  assert.ok(mockWindow.OmiHubScanner, 'OmiHubScanner must be attached to window');
  const scanner = mockWindow.OmiHubScanner;

  // Step 1: Scan QR Code -> Stages pendingAction, does NOT auto-mutate status yet (P0-1 fix)
  const inputEl = mockDOM.getElementById('scan-page-input');
  inputEl.value = 'https://spx.vn/track?tracking_number=OFG249067487217585';
  scanner.manualSubmit();
  await new Promise(r => setTimeout(r, 100));

  const state1 = scanner.getState();
  assert.equal(state1.lastScannedCode, 'OFG249067487217585', 'Must normalize QR tracking number');
  assert.equal(state1.currentResolvedOrder.order_sn, '2611231XU9TD80', 'Must resolve to Shopee order');
  assert.equal(state1.pendingAction.type, 'pack', 'Must stage pending pack action');
  assert.equal(state1.currentResolvedOrder.warehouse_status, 'CHO_XAC_NHAN', 'Must NOT mutate status before user confirmation');

  // Step 2: User explicitly confirms packing -> Verified server mutation
  await scanner.confirmPackCurrentOrder();
  const stateConfirmed = scanner.getState();
  assert.equal(stateConfirmed.currentResolvedOrder.warehouse_status, 'DA_DONG_GOI', 'Must mark packed after server confirmation');
  assert.equal(stateConfirmed.shiftScans.length, 1, 'Must record 1 scan in shift log');
  assert.equal(stateConfirmed.pendingAction, null, 'Pending action must be cleared after success');

  // Step 3: Idempotent re-scan of same packed order after debounce cooldown
  await new Promise(r => setTimeout(r, 2600));
  inputEl.value = 'OFG249067487217585';
  toasts.length = 0;
  scanner.manualSubmit();
  await new Promise(r => setTimeout(r, 100));
  assert.ok(toasts.some(t => t.msg.includes('ĐÃ ĐÓNG GÓI')), 'Must warn idempotent on re-scan');
  assert.equal(scanner.getState().shiftScans.length, 1, 'Must not duplicate shift scan records');

  // Step 4: View mode (Read-only inspection)
  await new Promise(r => setTimeout(r, 2600));
  scanner.setScannerMode('view');
  inputEl.value = 'JNTMP0043882106VNA';
  scanner.manualSubmit();
  await new Promise(r => setTimeout(r, 100));
  const stateView = scanner.getState();
  assert.equal(stateView.currentResolvedOrder.order_sn, '534427514747949', 'Must resolve Lazada order');
  assert.equal(stateView.currentResolvedOrder.warehouse_status, 'CHO_XAC_NHAN', 'View mode must not alter warehouse status');

  // Step 5: Return mode on outbound parcel rejection
  await new Promise(r => setTimeout(r, 2600));
  scanner.setScannerMode('return');
  inputEl.value = 'JNTMP0043882106VNA';
  toasts.length = 0;
  scanner.manualSubmit();
  await new Promise(r => setTimeout(r, 100));
  assert.ok(toasts.some(t => t.msg.includes('bưu kiện giao đi (Outbound), không phải bưu kiện hoàn trả')), 'Must reject outbound order in return mode');

  // Step 6: Return mode on genuine return parcel -> Two-step confirmation
  await new Promise(r => setTimeout(r, 2600));
  inputEl.value = 'RET88889999';
  scanner.manualSubmit();
  await new Promise(r => setTimeout(r, 100));
  assert.equal(scanner.getState().pendingAction.type, 'return', 'Must stage return action');
  await scanner.confirmReturnCurrentOrder();
  const stateRet = scanner.getState();
  assert.equal(stateRet.currentResolvedOrder.warehouse_status, 'DA_NHAN_HOAN', 'Must mark return receipt after server confirmation');
  assert.equal(stateRet.shiftScans.length, 2, 'Must record return receipt in shift log');

  // Step 7: Unknown barcode resolution
  await new Promise(r => setTimeout(r, 2600));
  inputEl.value = 'UNKNOWN_BARCODE_XYZ_123';
  scanner.manualSubmit();
  await new Promise(r => setTimeout(r, 100));
  const resolvedCard = mockDOM.getElementById('scanner-resolved-order-card');
  assert.ok(resolvedCard.innerHTML.includes('Không tìm thấy đơn hàng trong hệ thống'), 'Must render not found card for unknown barcode');
});

test('R39-SUITE-6: P0 & P1 Negative Regression Tests (Fail-Closed Backend Boundaries)', async () => {
  const scannerPath = path.join(ROOT, 'apps/fe/js/scanner/omihub-camera-scanner.js');
  const code = fs.readFileSync(scannerPath, 'utf8');
  const vm = await import('node:vm');

  // 6.1: Missing apiRequest client (Offline / unauthenticated) -> Fail-Closed
  {
    const toasts = [];
    const mockDOM = createMockDOM();
    const mockWindow = {
      document: mockDOM,
      showToast: (msg, type) => toasts.push({ msg, type }),
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (id) => clearTimeout(id),
      URL: globalThis.URL,
      Date: globalThis.Date,
      Math: globalThis.Math,
      console: globalThis.console,
      apiRequest: null, // MISSING API CLIENT
      __OMIHUB_LIVE_STATE__: {
        orders: [{ id: 'ord_1', order_sn: 'SN100', channel: 'shopee', tracking_number: 'TRK100', warehouse_status: 'CHO_XAC_NHAN' }]
      }
    };
    const ctx = vm.createContext(mockWindow);
    vm.runInContext(code, ctx);
    const scanner = mockWindow.OmiHubScanner;

    mockDOM.getElementById('scan-page-input').value = 'TRK100';
    scanner.manualSubmit();
    await new Promise(r => setTimeout(r, 50));
    assert.equal(scanner.getState().pendingAction.type, 'pack');

    // Confirm pack when apiRequest is null
    await scanner.confirmPackCurrentOrder();
    const st = scanner.getState();
    assert.notEqual(st.currentResolvedOrder.warehouse_status, 'DA_DONG_GOI', 'Must NOT mutate warehouse_status when apiRequest missing');
    assert.equal(st.shiftScans.length, 0, 'Must NOT record shift scan on missing API client');
    assert.ok(toasts.some(t => t.msg.includes('Không tìm thấy API Client')), 'Must show error toast for missing API client');
  }

  // 6.2: Backend returns HTTP 403 / 500 error -> Fail-Closed, No Local Mutation
  {
    const toasts = [];
    const mockDOM = createMockDOM();
    const mockWindow = {
      document: mockDOM,
      showToast: (msg, type) => toasts.push({ msg, type }),
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (id) => clearTimeout(id),
      URL: globalThis.URL,
      Date: globalThis.Date,
      Math: globalThis.Math,
      console: globalThis.console,
      apiRequest: async () => ({
        ok: false,
        status: 403,
        json: { success: false, error: 'SHOP_ACCESS_DENIED: Bạn không có quyền thao tác trên shop này.' }
      }),
      __OMIHUB_LIVE_STATE__: {
        orders: [{ id: 'ord_2', order_sn: 'SN200', channel: 'shopee', tracking_number: 'TRK200', warehouse_status: 'CHO_XAC_NHAN' }]
      }
    };
    const ctx = vm.createContext(mockWindow);
    vm.runInContext(code, ctx);
    const scanner = mockWindow.OmiHubScanner;

    mockDOM.getElementById('scan-page-input').value = 'TRK200';
    scanner.manualSubmit();
    await new Promise(r => setTimeout(r, 50));
    await scanner.confirmPackCurrentOrder();

    const st = scanner.getState();
    assert.equal(st.currentResolvedOrder.warehouse_status, 'CHO_XAC_NHAN', 'Status must remain CHO_XAC_NHAN on HTTP 403');
    assert.equal(st.shiftScans.length, 0, 'Shift scans must remain empty on HTTP 403');
    assert.ok(toasts.some(t => t.msg.includes('Máy chủ từ chối đóng gói [HTTP 403]')), 'Must show HTTP 403 error toast');
    assert.ok(st.lastError.includes('SHOP_ACCESS_DENIED'), 'Last error must record server error reason');
  }

  // 6.3: Ambiguous tracking/order code across multiple shops -> Fail Closed
  {
    const toasts = [];
    const mockDOM = createMockDOM();
    const mockWindow = {
      document: mockDOM,
      showToast: (msg, type) => toasts.push({ msg, type }),
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (id) => clearTimeout(id),
      URL: globalThis.URL,
      Date: globalThis.Date,
      Math: globalThis.Math,
      console: globalThis.console,
      apiRequest: async () => ({ ok: true, status: 200, json: { success: true } }),
      __OMIHUB_LIVE_STATE__: {
        orders: [
          { id: 'ord_dup_1', order_sn: 'SN_DUP_1', shop_id: 'shop_A', channel: 'shopee', tracking_number: 'TRK_COLLISION' },
          { id: 'ord_dup_2', order_sn: 'SN_DUP_2', shop_id: 'shop_B', channel: 'lazada', tracking_number: 'TRK_COLLISION' }
        ]
      }
    };
    const ctx = vm.createContext(mockWindow);
    vm.runInContext(code, ctx);
    const scanner = mockWindow.OmiHubScanner;

    mockDOM.getElementById('scan-page-input').value = 'TRK_COLLISION';
    scanner.manualSubmit();
    await new Promise(r => setTimeout(r, 50));

    const st = scanner.getState();
    assert.equal(st.currentResolvedOrder._ambiguous, true, 'Must flag ambiguous order resolution');
    assert.equal(st.pendingAction, null, 'Must NOT stage pending action when duplicate tracking detected');
    assert.ok(toasts.some(t => t.msg.includes('trùng mã trên nhiều shop')), 'Must warn user about multi-shop ambiguity');
  }

  // 6.4: SKU code scanning must NOT resolve to order (P1-1 strict exact matching)
  {
    const mockDOM = createMockDOM();
    const mockWindow = {
      document: mockDOM,
      showToast: () => {},
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (id) => clearTimeout(id),
      requestAnimationFrame: (fn) => setTimeout(fn, 16),
      URL: globalThis.URL,
      Date: globalThis.Date,
      Math: globalThis.Math,
      console: globalThis.console,
      apiRequest: async () => ({ ok: false, status: 404, json: { data: [] } }),
      __OMIHUB_LIVE_STATE__: {
        orders: [
          { id: 'ord_3', order_sn: 'SN300', channel: 'shopee', tracking_number: 'TRK300', items: [{ sku: 'SKU-SHIRT-01' }] }
        ]
      }
    };
    const ctx = vm.createContext(mockWindow);
    vm.runInContext(code, ctx);
    const scanner = mockWindow.OmiHubScanner;

    mockDOM.getElementById('scan-page-input').value = 'SKU-SHIRT-01';
    scanner.manualSubmit();
    await new Promise(r => setTimeout(r, 50));

    const st = scanner.getState();
    assert.equal(st.currentResolvedOrder, null, 'Scanning product SKU must NOT hijack order matching');
  }

  // 6.5: Native BarcodeDetector absence detection (P1-3)
  {
    const mockDOMWarn = createMockDOM();
    const mockStream = {
      getTracks: () => [{ stop() {} }],
      getVideoTracks: () => [{ stop() {}, getCapabilities: () => ({ torch: false }), applyConstraints: async () => {} }]
    };
    const mockWindow = {
      __OMIHUB_ENABLE_DEFERRED_CAMERA_SCANNER: true,
      document: mockDOMWarn,
      navigator: { mediaDevices: { getUserMedia: async () => mockStream } },
      showToast: () => {},
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (id) => clearTimeout(id),
      requestAnimationFrame: (fn) => setTimeout(fn, 16),
      URL: globalThis.URL,
      Date: globalThis.Date,
      Math: globalThis.Math,
      console: globalThis.console
      // BarcodeDetector is omitted to simulate legacy/Safari
    };
    const ctx = vm.createContext(mockWindow);
    vm.runInContext(code, ctx);
    const scanner = mockWindow.OmiHubScanner;

    await scanner.startCamera();
    const st = scanner.getState();
    assert.equal(st.barcodeDetectorSupported, false, 'Must detect unsupported BarcodeDetector');
    const warningBox = mockDOMWarn.getElementById('scanner-detector-warning-box');
    assert.ok(warningBox.innerHTML.includes('CAMERA_DECODE_UNSUPPORTED'), 'Must render CAMERA_DECODE_UNSUPPORTED warning badge');

    // Teardown stops camera tracks
    scanner.teardown();
    assert.equal(scanner.getState().stream, null, 'Teardown must release camera stream');
  }

  // 6.6: Safe deferred camera scanner gate (R39 non-camera default isolation)
  {
    const mockDOMGate = createMockDOM();
    let getUserMediaCalls = 0;
    const gateToasts = [];
    const mockWindow = {
      document: mockDOMGate,
      navigator: {
        mediaDevices: {
          getUserMedia: async () => {
            getUserMediaCalls += 1;
            return { getTracks: () => [], getVideoTracks: () => [] };
          }
        }
      },
      showToast: (msg, type) => gateToasts.push({ msg, type }),
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (id) => clearTimeout(id),
      requestAnimationFrame: (fn) => setTimeout(fn, 16),
      URL: globalThis.URL,
      Date: globalThis.Date,
      Math: globalThis.Math,
      console: globalThis.console
    };
    const ctx = vm.createContext(mockWindow);
    vm.runInContext(code, ctx);
    const scanner = mockWindow.OmiHubScanner;

    await scanner.startCamera();
    assert.equal(getUserMediaCalls, 0, 'Deferred camera scanner must NOT call getUserMedia by default');
    assert.equal(scanner.getState().stream, null, 'Deferred camera scanner must leave stream null');
    assert.ok(
      mockDOMGate.getElementById('scanner-camera-status').innerText.includes('tạm hoãn'),
      'Deferred camera scanner must display maintenance/manual-entry fallback status'
    );
    assert.ok(gateToasts.some(t => String(t.msg).includes('tạm hoãn')), 'Deferred camera scanner must notify operator via toast');
  }
});

test('R39-SUITE-7: Real Backend Contract & Mutation Semantics (P0-1, P0-2, P0-3, P1-1)', async () => {
  const scannerPath = path.join(ROOT, 'apps/fe/js/scanner/omihub-camera-scanner.js');
  const code = fs.readFileSync(scannerPath, 'utf8');
  const vm = await import('node:vm');

  // 7.1: Genuine window.apiRequest envelope: HTTP 200 { status: 'ok', changed: true } where json.success is undefined
  // Must NOT trigger false failure!
  {
    const recordedCalls = [];
    const toasts = [];
    const mockDOM = createMockDOM();
    const mockWindow = {
      document: mockDOM,
      showToast: (msg, type) => toasts.push({ msg, type }),
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (id) => clearTimeout(id),
      URL: globalThis.URL,
      Date: globalThis.Date,
      Math: globalThis.Math,
      console: globalThis.console,
      localStorage: { getItem: (k) => 'Kho Huy Vân Test' },
      apiRequest: async (method, path, options) => {
        recordedCalls.push({ method, path, options });
        // Genuine dashboard.html apiRequest wrapper returns ok: false because json.success is undefined!
        return {
          ok: false,
          status: 200,
          json: {
            status: 'ok',
            changed: true,
            order: {
              order_id: 'ord_env_1',
              oms_status: 'PENDING',
              shipping_status: 'LOGISTICS_PACKAGED'
            }
          }
        };
      },
      __OMIHUB_LIVE_STATE__: {
        orders: [{ id: 'ord_env_1', order_sn: 'SN_ENV_1', channel: 'shopee', tracking_number: 'TRK_ENV_1', warehouse_status: 'CHO_XAC_NHAN' }]
      }
    };
    const ctx = vm.createContext(mockWindow);
    vm.runInContext(code, ctx);
    const scanner = mockWindow.OmiHubScanner;

    mockDOM.getElementById('scan-page-input').value = 'TRK_ENV_1';
    scanner.manualSubmit();
    await new Promise(r => setTimeout(r, 50));
    assert.equal(scanner.getState().pendingAction.type, 'pack');

    await scanner.confirmPackCurrentOrder();
    const st = scanner.getState();
    assert.equal(st.currentResolvedOrder.warehouse_status, 'DA_DONG_GOI', 'Must succeed on HTTP 200 status:ok despite json.success being undefined');
    assert.equal(st.shiftScans.length, 1, 'Must record shift scan');
    assert.ok(toasts.some(t => t.msg.includes('thành công')), 'Must show success toast');

    // 7.2 Verify NO arrange-shipment was called for warehouse packing!
    assert.ok(recordedCalls.every(c => !c.path.includes('arrange-shipment')), 'Must NEVER call arrange-shipment for warehouse packing');
    assert.ok(recordedCalls.some(c => c.path.includes('/api/orders/')), 'Must call canonical OMS status PATCH route');
  }

  // 7.3: Idempotent packing (HTTP 200 status: 'ok', changed: false)
  {
    const toasts = [];
    const mockDOM = createMockDOM();
    const mockWindow = {
      document: mockDOM,
      showToast: (msg, type) => toasts.push({ msg, type }),
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (id) => clearTimeout(id),
      URL: globalThis.URL,
      Date: globalThis.Date,
      Math: globalThis.Math,
      console: globalThis.console,
      localStorage: { getItem: () => 'Kho Huy Vân' },
      apiRequest: async () => ({
        ok: false,
        status: 200,
        json: {
          status: 'ok',
          changed: false,
          order: {
            order_id: 'ord_idemp',
            oms_status: 'PENDING',
            shipping_status: 'LOGISTICS_PACKAGED'
          }
        }
      }),
      __OMIHUB_LIVE_STATE__: {
        orders: [{ id: 'ord_idemp', order_sn: 'SN_IDEMP', channel: 'tiktok', tracking_number: 'TRK_IDEMP', warehouse_status: 'CHO_XAC_NHAN' }]
      }
    };
    const ctx = vm.createContext(mockWindow);
    vm.runInContext(code, ctx);
    const scanner = mockWindow.OmiHubScanner;

    mockDOM.getElementById('scan-page-input').value = 'SN_IDEMP';
    scanner.manualSubmit();
    await new Promise(r => setTimeout(r, 50));
    await scanner.confirmPackCurrentOrder();

    const st = scanner.getState();
    assert.equal(st.currentResolvedOrder.warehouse_status, 'DA_DONG_GOI');
    assert.ok(toasts.some(t => t.msg.includes('đã được ghi nhận đóng gói trước đó')), 'Must notify user of idempotent match');
  }

  // 7.4: Mutation Blocked (HTTP 409 status: 'blocked') -> Fail Closed
  {
    const toasts = [];
    const mockDOM = createMockDOM();
    const mockWindow = {
      document: mockDOM,
      showToast: (msg, type) => toasts.push({ msg, type }),
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (id) => clearTimeout(id),
      URL: globalThis.URL,
      Date: globalThis.Date,
      Math: globalThis.Math,
      console: globalThis.console,
      localStorage: { getItem: () => 'Kho Huy Vân' },
      apiRequest: async () => ({
        ok: false,
        status: 409,
        json: { status: 'blocked', error: 'Đơn hàng đã hủy bởi người mua, không thể đóng gói!' }
      }),
      __OMIHUB_LIVE_STATE__: {
        orders: [{ id: 'ord_blk', order_sn: 'SN_BLK', channel: 'shopee', tracking_number: 'TRK_BLK', warehouse_status: 'CHO_XAC_NHAN' }]
      }
    };
    const ctx = vm.createContext(mockWindow);
    vm.runInContext(code, ctx);
    const scanner = mockWindow.OmiHubScanner;

    mockDOM.getElementById('scan-page-input').value = 'SN_BLK';
    scanner.manualSubmit();
    await new Promise(r => setTimeout(r, 50));
    await scanner.confirmPackCurrentOrder();

    const st = scanner.getState();
    assert.equal(st.currentResolvedOrder.warehouse_status, 'CHO_XAC_NHAN', 'Status must NOT mutate on HTTP 409 blocked');
    assert.equal(st.shiftScans.length, 0, 'No shift scan on HTTP 409');
    assert.ok(st.lastError.includes('Đơn hàng đã hủy'), 'Last error records server blocked message');
  }

  // 7.5: Canonical Return Route: POST /api/returns/receive-scan
  {
    const returnCalls = [];
    const toasts = [];
    const mockDOM = createMockDOM();
    const mockWindow = {
      document: mockDOM,
      showToast: (msg, type) => toasts.push({ msg, type }),
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (id) => clearTimeout(id),
      URL: globalThis.URL,
      Date: globalThis.Date,
      Math: globalThis.Math,
      console: globalThis.console,
      localStorage: { getItem: (k) => 'KiemKho01' },
      apiRequest: async (method, path, options) => {
        returnCalls.push({ method, path, options });
        return {
          ok: false,
          status: 200,
          json: {
            status: 'ok',
            already_received: false,
            order: {
              order_id: 'ord_ret_canonical',
              oms_status: 'RETURN',
              shipping_status: 'LOGISTICS_RETURN_PACKAGE_RECEIVED',
              return_received_at: '2026-11-23 14:00:00'
            },
            message: 'Đã xác nhận hàng hoàn về kho.'
          }
        };
      },
      __OMIHUB_LIVE_STATE__: {
        orders: [{ id: 'ord_ret_canonical', order_sn: 'SN_RET_CANON', channel: 'shopee', tracking_number: 'TRK_RET_CANON', warehouse_status: 'RETURN', status: 'RETURN' }]
      }
    };
    const ctx = vm.createContext(mockWindow);
    vm.runInContext(code, ctx);
    const scanner = mockWindow.OmiHubScanner;

    scanner.setScannerMode('return');
    mockDOM.getElementById('scan-page-input').value = 'TRK_RET_CANON';
    scanner.manualSubmit();
    await new Promise(r => setTimeout(r, 50));
    await scanner.confirmReturnCurrentOrder();

    const st = scanner.getState();
    assert.equal(st.currentResolvedOrder.warehouse_status, 'DA_NHAN_HOAN');
    assert.ok(returnCalls.some(c => c.path === '/api/returns/receive-scan' && c.method === 'POST'), 'Must invoke canonical return route');
    assert.equal(returnCalls[0].options.body.operator, 'KiemKho01', 'Must pass authentic operator from localStorage');
  }

  // 7.6: Return Route Blocked (HTTP 409 when order is not return-like) -> Fail Closed
  {
    const toasts = [];
    const mockDOM = createMockDOM();
    const mockWindow = {
      document: mockDOM,
      showToast: (msg, type) => toasts.push({ msg, type }),
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (id) => clearTimeout(id),
      URL: globalThis.URL,
      Date: globalThis.Date,
      Math: globalThis.Math,
      console: globalThis.console,
      AbortController: globalThis.AbortController,
      localStorage: { getItem: () => 'Kho' },
      apiRequest: async () => ({
        ok: false,
        status: 409,
        json: {
          status: 'blocked',
          error: 'Đơn này chưa nằm trong luồng hoàn/trả hoặc giao lỗi, không tự xác nhận nhận hoàn.'
        }
      }),
      __OMIHUB_LIVE_STATE__: {
        orders: [{ id: 'ord_outbound', order_sn: 'SN_OUTBOUND', channel: 'shopee', tracking_number: 'TRK_OUTBOUND', warehouse_status: 'RETURN', status: 'RETURN' }]
      }
    };
    const ctx = vm.createContext(mockWindow);
    vm.runInContext(code, ctx);
    const scanner = mockWindow.OmiHubScanner;

    scanner.setScannerMode('return');
    mockDOM.getElementById('scan-page-input').value = 'TRK_OUTBOUND';
    scanner.manualSubmit();
    await new Promise(r => setTimeout(r, 50));
    await scanner.confirmReturnCurrentOrder();

    const st = scanner.getState();
    assert.equal(st.currentResolvedOrder.warehouse_status, 'RETURN', 'Outbound parcel must NOT be marked received when server returns 409');
    assert.equal(st.shiftScans.length, 0);
    assert.ok(toasts.some(t => t.msg.includes('chưa nằm trong luồng hoàn/trả')), 'Must warn user that parcel is not return-like');
  }

  // 7.7: Teardown & Stale In-Flight Request Protection
  {
    const mockDOM = createMockDOM();
    let resolveSlowFetch;
    const slowFetchPromise = new Promise(r => { resolveSlowFetch = r; });
    const mockWindow = {
      document: mockDOM,
      showToast: () => {},
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (id) => clearTimeout(id),
      URL: globalThis.URL,
      Date: globalThis.Date,
      Math: globalThis.Math,
      console: globalThis.console,
      AbortController: globalThis.AbortController,
      localStorage: { getItem: () => 'Kho' },
      apiRequest: async () => {
        await slowFetchPromise;
        return { ok: true, status: 200, json: { status: 'ok', changed: true } };
      },
      __OMIHUB_LIVE_STATE__: {
        orders: [{ id: 'ord_stale', order_sn: 'SN_STALE', channel: 'shopee', tracking_number: 'TRK_STALE', warehouse_status: 'CHO_XAC_NHAN' }]
      }
    };
    const ctx = vm.createContext(mockWindow);
    vm.runInContext(code, ctx);
    const scanner = mockWindow.OmiHubScanner;

    mockDOM.getElementById('scan-page-input').value = 'SN_STALE';
    scanner.manualSubmit();
    await new Promise(r => setTimeout(r, 50));

    // Trigger confirmation (promise is now pending in background)
    const packPromise = scanner.confirmPackCurrentOrder();

    // User navigates away -> teardown is called
    scanner.teardown();

    // Now slow fetch resolves
    resolveSlowFetch();
    await packPromise;

    const st = scanner.getState();
    assert.equal(st.currentResolvedOrder.warehouse_status, 'CHO_XAC_NHAN', 'Stale response after teardown must NOT mutate state');
    assert.equal(st.shiftScans.length, 0, 'Stale response must NOT add shift scan');
  }
});

test('R39-SUITE-8: Per-Order Server ACK & Cross-Shop Return Guard (GPT-6 Watchdog Remediation)', async () => {
  const scannerPath = path.join(ROOT, 'apps/fe/js/scanner/omihub-camera-scanner.js');
  const code = fs.readFileSync(scannerPath, 'utf8');
  const vm = await import('node:vm');

  // 8.1: Bulk packing HTTP 200 with status: 'ok', updated: 0, error_count: 1, errors: [{ order_id: 'ord_fail', error: 'order_not_found' }]
  // MUST fail closed! Previous vulnerability accepted status: 'ok' and falsely marked order packed.
  {
    const toasts = [];
    const mockDOM = createMockDOM();
    const mockWindow = {
      document: mockDOM,
      showToast: (msg, type) => toasts.push({ msg, type }),
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (id) => clearTimeout(id),
      URL: globalThis.URL,
      Date: globalThis.Date,
      Math: globalThis.Math,
      console: globalThis.console,
      localStorage: { getItem: () => 'Kho Huy Vân' },
      apiRequest: async (method, path) => {
        if (path.includes('/oms-status') && method === 'PATCH') {
          // Simulate route fallback to bulk
          return { ok: false, status: 404, json: { error: 'Not found' } };
        }
        return {
          ok: true,
          status: 200,
          json: {
            status: 'ok',
            updated: 0,
            skipped_no_change: 0,
            error_count: 1,
            errors: [{ order_id: 'ord_fail', error: 'order_not_found' }]
          }
        };
      },
      __OMIHUB_LIVE_STATE__: {
        orders: [{ id: 'ord_fail', order_sn: 'SN_FAIL', channel: 'shopee', tracking_number: 'TRK_FAIL', warehouse_status: 'CHO_XAC_NHAN' }]
      }
    };
    const ctx = vm.createContext(mockWindow);
    vm.runInContext(code, ctx);
    const scanner = mockWindow.OmiHubScanner;

    mockDOM.getElementById('scan-page-input').value = 'SN_FAIL';
    scanner.manualSubmit();
    await new Promise(r => setTimeout(r, 50));
    await scanner.confirmPackCurrentOrder();

    const st = scanner.getState();
    assert.equal(st.currentResolvedOrder.warehouse_status, 'CHO_XAC_NHAN', 'Order status must NOT mutate when bulk response reports error for target');
    assert.equal(st.shiftScans.length, 0, 'No shift scan recorded for failed bulk update');
    assert.ok(st.lastError.includes('order_not_found'), 'Must capture order_not_found error message');
    assert.ok(toasts.some(t => t.msg.includes('order_not_found') || t.msg.includes('Từ chối')), 'Must toast error to user');
  }

  // 8.2: Bulk packing with updated_ids containing target order -> Must succeed!
  {
    const toasts = [];
    const mockDOM = createMockDOM();
    const mockWindow = {
      document: mockDOM,
      showToast: (msg, type) => toasts.push({ msg, type }),
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (id) => clearTimeout(id),
      URL: globalThis.URL,
      Date: globalThis.Date,
      Math: globalThis.Math,
      console: globalThis.console,
      localStorage: { getItem: () => 'Kho Huy Vân' },
      apiRequest: async (method, path) => {
        if (path.includes('/oms-status') && method === 'PATCH') {
          return { ok: false, status: 404, json: { error: 'Not found' } };
        }
        return {
          ok: true,
          status: 200,
          json: {
            status: 'partial',
            updated: 1,
            skipped_no_change: 0,
            error_count: 1,
            updated_ids: ['ord_ok'],
            skipped_ids: [],
            orders: [{ order_id: 'ord_ok', oms_status: 'PENDING', shipping_status: 'LOGISTICS_PACKAGED' }],
            errors: [{ order_id: 'other_order', error: 'locked' }]
          }
        };
      },
      __OMIHUB_LIVE_STATE__: {
        orders: [{ id: 'ord_ok', order_sn: 'SN_OK', channel: 'shopee', tracking_number: 'TRK_OK', warehouse_status: 'CHO_XAC_NHAN' }]
      }
    };
    const ctx = vm.createContext(mockWindow);
    vm.runInContext(code, ctx);
    const scanner = mockWindow.OmiHubScanner;

    mockDOM.getElementById('scan-page-input').value = 'SN_OK';
    scanner.manualSubmit();
    await new Promise(r => setTimeout(r, 50));
    await scanner.confirmPackCurrentOrder();

    const st = scanner.getState();
    assert.equal(st.currentResolvedOrder.warehouse_status, 'DA_DONG_GOI', 'Must succeed when target order is explicitly in updated_ids');
    assert.equal(st.shiftScans.length, 1, 'Shift scan recorded');
  }

  // 8.3: Return receipt with mismatched order_id in server response -> Must fail closed!
  {
    const toasts = [];
    const mockDOM = createMockDOM();
    const mockWindow = {
      document: mockDOM,
      showToast: (msg, type) => toasts.push({ msg, type }),
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (id) => clearTimeout(id),
      URL: globalThis.URL,
      Date: globalThis.Date,
      Math: globalThis.Math,
      console: globalThis.console,
      localStorage: { getItem: () => 'Kho Huy Vân' },
      apiRequest: async () => ({
        ok: true,
        status: 200,
        json: {
          status: 'ok',
          order: {
            order_id: 'ord_wrong_server_returned',
            shop: 'shop_target'
          }
        }
      }),
      __OMIHUB_LIVE_STATE__: {
        orders: [{ id: 'ord_expected', order_sn: 'SN_EXP', shop: 'shop_target', tracking_number: 'TRK_EXP', warehouse_status: 'RETURN', status: 'RETURN' }]
      }
    };
    const ctx = vm.createContext(mockWindow);
    vm.runInContext(code, ctx);
    const scanner = mockWindow.OmiHubScanner;

    scanner.setScannerMode('return');
    mockDOM.getElementById('scan-page-input').value = 'TRK_EXP';
    scanner.manualSubmit();
    await new Promise(r => setTimeout(r, 50));
    await scanner.confirmReturnCurrentOrder();

    const st = scanner.getState();
    assert.equal(st.currentResolvedOrder.warehouse_status, 'RETURN', 'Order status must NOT mutate when server returns a different order_id');
    assert.equal(st.shiftScans.length, 0, 'No shift scan on mismatched return order_id');
    assert.ok(st.lastError.includes('không khớp'), 'Must report mismatch in lastError');
  }

  // 8.4: Return receipt with mismatched shop in server response -> Must fail closed!
  {
    const toasts = [];
    const mockDOM = createMockDOM();
    const mockWindow = {
      document: mockDOM,
      showToast: (msg, type) => toasts.push({ msg, type }),
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (id) => clearTimeout(id),
      URL: globalThis.URL,
      Date: globalThis.Date,
      Math: globalThis.Math,
      console: globalThis.console,
      localStorage: { getItem: () => 'Kho Huy Vân' },
      apiRequest: async () => ({
        ok: true,
        status: 200,
        json: {
          status: 'ok',
          order: {
            order_id: 'ord_shop_mismatch',
            shop: 'shop_wrong_store'
          }
        }
      }),
      __OMIHUB_LIVE_STATE__: {
        orders: [{ id: 'ord_shop_mismatch', order_sn: 'SN_SHOP', shop: 'shop_correct', tracking_number: 'TRK_SHOP', warehouse_status: 'RETURN', status: 'RETURN' }]
      }
    };
    const ctx = vm.createContext(mockWindow);
    vm.runInContext(code, ctx);
    const scanner = mockWindow.OmiHubScanner;

    scanner.setScannerMode('return');
    mockDOM.getElementById('scan-page-input').value = 'TRK_SHOP';
    scanner.manualSubmit();
    await new Promise(r => setTimeout(r, 50));
    await scanner.confirmReturnCurrentOrder();

    const st = scanner.getState();
    assert.equal(st.currentResolvedOrder.warehouse_status, 'RETURN', 'Order status must NOT mutate when server returns a different shop');
    assert.equal(st.shiftScans.length, 0);
  }

  // 8.5: Cross-shop return tracking collision (server returns 409 ambiguous) -> Must fail closed!
  {
    const toasts = [];
    const mockDOM = createMockDOM();
    const mockWindow = {
      document: mockDOM,
      showToast: (msg, type) => toasts.push({ msg, type }),
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (id) => clearTimeout(id),
      URL: globalThis.URL,
      Date: globalThis.Date,
      Math: globalThis.Math,
      console: globalThis.console,
      localStorage: { getItem: () => 'Kho Huy Vân' },
      apiRequest: async () => ({
        ok: false,
        status: 409,
        json: {
          status: 'blocked',
          ambiguous: true,
          error: 'Mã vận đơn trùng lặp giữa nhiều đơn hoặc shop khác nhau (Shop A, Shop B). Vui lòng quét chính xác mã đơn hàng cụ thể.'
        }
      }),
      __OMIHUB_LIVE_STATE__: {
        orders: [{ id: 'ord_ambig', order_sn: 'SN_AMBIG', shop: 'Shop A', tracking_number: 'TRK_DUP', warehouse_status: 'RETURN', status: 'RETURN' }]
      }
    };
    const ctx = vm.createContext(mockWindow);
    vm.runInContext(code, ctx);
    const scanner = mockWindow.OmiHubScanner;

    scanner.setScannerMode('return');
    mockDOM.getElementById('scan-page-input').value = 'TRK_DUP';
    scanner.manualSubmit();
    await new Promise(r => setTimeout(r, 50));
    await scanner.confirmReturnCurrentOrder();

    const st = scanner.getState();
    assert.equal(st.currentResolvedOrder.warehouse_status, 'RETURN');
    assert.equal(st.shiftScans.length, 0);
    assert.ok(st.lastError.includes('trùng lặp'), 'Must record ambiguous collision error');
  }

  // 8.6: AbortController instantiation & signal propagation
  {
    let receivedSignal = null;
    const mockDOM = createMockDOM();
    const mockWindow = {
      document: mockDOM,
      showToast: () => {},
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (id) => clearTimeout(id),
      URL: globalThis.URL,
      Date: globalThis.Date,
      Math: globalThis.Math,
      console: globalThis.console,
      AbortController: globalThis.AbortController,
      localStorage: { getItem: () => 'Kho' },
      apiRequest: async (method, path, options) => {
        receivedSignal = options?.signal;
        return {
          ok: true,
          status: 200,
          json: {
            status: 'ok',
            changed: true,
            order: { order_id: 'ord_signal', oms_status: 'PENDING', shipping_status: 'LOGISTICS_PACKAGED' }
          }
        };
      },
      __OMIHUB_LIVE_STATE__: {
        orders: [{ id: 'ord_signal', order_sn: 'SN_SIG', channel: 'shopee', tracking_number: 'TRK_SIG', warehouse_status: 'CHO_XAC_NHAN' }]
      }
    };
    const ctx = vm.createContext(mockWindow);
    vm.runInContext(code, ctx);
    const scanner = mockWindow.OmiHubScanner;

    mockDOM.getElementById('scan-page-input').value = 'SN_SIG';
    scanner.manualSubmit();
    await new Promise(r => setTimeout(r, 50));
    await scanner.confirmPackCurrentOrder();

    assert.ok(receivedSignal !== null && typeof receivedSignal === 'object', 'AbortSignal must be created and passed to apiRequest');
    assert.equal(receivedSignal.aborted, false, 'Signal must not be aborted during normal completion');
  }
});

test('R39-SUITE-9: Shift Scan Idempotency Deduplication & Authoritative Server D1 State Readback', async () => {
  const vm = await import('node:vm');
  const jsPath = path.join(ROOT, 'apps/fe/js/scanner/omihub-camera-scanner.js');
  const code = fs.readFileSync(jsPath, 'utf8');

  // 9.1: Packing Idempotency Deduplication & Server D1 Readback
  {
    let callCount = 0;
    const mockDOM = createMockDOM();
    const mockWindow = {
      document: mockDOM,
      showToast: () => {},
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (id) => clearTimeout(id),
      URL: globalThis.URL,
      Date: globalThis.Date,
      Math: globalThis.Math,
      console: globalThis.console,
      AbortController: globalThis.AbortController,
      localStorage: { getItem: () => 'Kho' },
      apiRequest: async (method, path) => {
        callCount++;
        if (callCount === 1) {
          return {
            ok: true,
            status: 200,
            json: {
              status: 'ok',
              changed: true,
              order: {
                order_id: 'ord_dedup_pack',
                shipping_status: 'LOGISTICS_PACKAGED',
                oms_status: 'PENDING'
              }
            }
          };
        } else {
          // Second call: idempotent no-op (server returns changed: false)
          return {
            ok: true,
            status: 200,
            json: {
              status: 'ok',
              changed: false,
              order: {
                order_id: 'ord_dedup_pack',
                shipping_status: 'LOGISTICS_PACKAGED',
                oms_status: 'PENDING'
              }
            }
          };
        }
      },
      __OMIHUB_LIVE_STATE__: {
        orders: [{ id: 'ord_dedup_pack', order_sn: 'SN_DEDUP_P', channel: 'shopee', tracking_number: 'TRK_DEDUP_P', warehouse_status: 'CHO_XAC_NHAN' }]
      }
    };
    const ctx = vm.createContext(mockWindow);
    vm.runInContext(code, ctx);
    const scanner = mockWindow.OmiHubScanner;

    // Scan 1: First pack
    mockDOM.getElementById('scan-page-input').value = 'SN_DEDUP_P';
    scanner.manualSubmit();
    await new Promise(r => setTimeout(r, 50));
    await scanner.confirmPackCurrentOrder();

    const st1 = scanner.getState();
    assert.equal(st1.shiftScans.length, 1, 'First pack must add 1 shift scan entry');
    assert.equal(st1.currentResolvedOrder.shipping_status, 'LOGISTICS_PACKAGED', 'Must adopt authoritative server shipping_status');
    assert.equal(st1.currentResolvedOrder.oms_status, 'PENDING', 'Must adopt authoritative server oms_status');

    // Scan 2: Reset order state to allow re-scan, then confirm idempotent pack
    mockWindow.__OMIHUB_LIVE_STATE__.orders[0].warehouse_status = 'CHO_XAC_NHAN';
    mockDOM.getElementById('scan-page-input').value = 'SN_DEDUP_P';
    scanner.manualSubmit();
    await new Promise(r => setTimeout(r, 50));
    await scanner.confirmPackCurrentOrder();

    const st2 = scanner.getState();
    assert.equal(st2.shiftScans.length, 1, 'Idempotent duplicate pack scan must NOT add duplicate shift scan entry');
  }

  // 9.2: Return Idempotency Deduplication & Server D1 Readback
  {
    let callCount = 0;
    const mockDOM = createMockDOM();
    const mockWindow = {
      document: mockDOM,
      showToast: () => {},
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (id) => clearTimeout(id),
      URL: globalThis.URL,
      Date: globalThis.Date,
      Math: globalThis.Math,
      console: globalThis.console,
      AbortController: globalThis.AbortController,
      localStorage: { getItem: () => 'Kho Huy Vân' },
      apiRequest: async () => {
        callCount++;
        if (callCount === 1) {
          return {
            ok: true,
            status: 200,
            json: {
              status: 'ok',
              already_received: false,
              order: {
                order_id: 'ord_dedup_ret',
                shipping_status: 'LOGISTICS_RETURN_PACKAGE_RECEIVED',
                oms_status: 'RETURN',
                return_received_at: '2026-11-23 14:00:00'
              }
            }
          };
        } else {
          return {
            ok: true,
            status: 200,
            json: {
              status: 'ok',
              already_received: true,
              order: {
                order_id: 'ord_dedup_ret',
                shipping_status: 'LOGISTICS_RETURN_PACKAGE_RECEIVED',
                oms_status: 'RETURN',
                return_received_at: '2026-11-23 14:00:00'
              }
            }
          };
        }
      },
      __OMIHUB_LIVE_STATE__: {
        orders: [{ id: 'ord_dedup_ret', order_sn: 'SN_DEDUP_R', channel: 'shopee', tracking_number: 'TRK_DEDUP_R', warehouse_status: 'RETURN', status: 'RETURN' }]
      }
    };
    const ctx = vm.createContext(mockWindow);
    vm.runInContext(code, ctx);
    const scanner = mockWindow.OmiHubScanner;

    scanner.setScannerMode('return');

    // Return Scan 1
    mockDOM.getElementById('scan-page-input').value = 'TRK_DEDUP_R';
    scanner.manualSubmit();
    await new Promise(r => setTimeout(r, 50));
    await scanner.confirmReturnCurrentOrder();

    const st1 = scanner.getState();
    assert.equal(st1.shiftScans.length, 1, 'First return must add 1 shift scan entry');
    assert.equal(st1.currentResolvedOrder.warehouse_status, 'DA_NHAN_HOAN');
    assert.equal(st1.currentResolvedOrder.shipping_status, 'LOGISTICS_RETURN_PACKAGE_RECEIVED');

    // Return Scan 2 (Idempotent duplicate return)
    mockDOM.getElementById('scan-page-input').value = 'TRK_DEDUP_R';
    scanner.manualSubmit();
    await new Promise(r => setTimeout(r, 50));
    await scanner.confirmReturnCurrentOrder();

    const st2 = scanner.getState();
    assert.equal(st2.shiftScans.length, 1, 'Idempotent duplicate return scan must NOT add duplicate shift scan entry');
  }
});

test('R39-SUITE-10: Typed Poststate Verification, Adversarial HTTP 200 Readback Mismatch & Timeout Reconciliation', async () => {
  const vm = await import('node:vm');
  const jsPath = path.join(ROOT, 'apps/fe/js/scanner/omihub-camera-scanner.js');
  const code = fs.readFileSync(jsPath, 'utf8');

  // 10.1: Direct evaluation of 3 adversarial HTTP 200 payloads reproduced by GPT-6 Watchdog + missing order readback
  {
    const mockDOM = createMockDOM();
    const mockWindow = {
      document: mockDOM,
      showToast: () => {},
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (id) => clearTimeout(id),
      URL: globalThis.URL,
      Date: globalThis.Date,
      Math: globalThis.Math,
      console: globalThis.console,
      localStorage: { getItem: () => 'Kho' }
    };
    const ctx = vm.createContext(mockWindow);
    vm.runInContext(code, ctx);
    const inspect = mockWindow.OmiHubScanner.inspectServerResponse;

    // Adversarial Case 1: pack_wrong_order_same_http200
    const r1 = inspect({
      ok: true,
      status: 200,
      json: {
        status: 'ok',
        changed: true,
        order: { order_id: 'OTHER_ORDER', shop: 'OtherShop', oms_status: 'RETURN', shipping_status: 'TO_RETURN' }
      }
    }, { operation: 'pack', targetOrderId: 'ORDER_A', targetShop: 'Shop_A' });
    assert.equal(r1.isSuccess, false, 'pack_wrong_order_same_http200 MUST NOT return isSuccess: true');
    assert.equal(r1.isBlocked, true);
    assert.equal(r1.blockedCode, 'BLOCKED_SERVER_READBACK_MISMATCH');

    // Adversarial Case 2: pack_noop_wrong_status
    const r2 = inspect({
      ok: true,
      status: 200,
      json: {
        status: 'ok',
        changed: false,
        order: { order_id: 'ORDER_A', shop: 'Shop_A', oms_status: 'RETURN', shipping_status: 'TO_RETURN' }
      }
    }, { operation: 'pack', targetOrderId: 'ORDER_A', targetShop: 'Shop_A' });
    assert.equal(r2.isSuccess, false, 'pack_noop_wrong_status MUST NOT return isSuccess: true');
    assert.equal(r2.isIdempotentNoOp, false, 'Must NOT treat TO_RETURN as idempotent packed no-op');
    assert.equal(r2.isBlocked, true);
    assert.equal(r2.blockedCode, 'BLOCKED_SERVER_READBACK_MISMATCH');

    // Adversarial Case 3: return_status_not_received
    const r3 = inspect({
      ok: true,
      status: 200,
      json: {
        status: 'ok',
        already_received: false,
        order: { order_id: 'ORDER_A', shop: 'Shop_A', oms_status: 'RETURN', shipping_status: 'TO_RETURN', return_received_at: '' }
      }
    }, { operation: 'return', targetOrderId: 'ORDER_A', targetShop: 'Shop_A' });
    assert.equal(r3.isSuccess, false, 'return_status_not_received MUST NOT return isSuccess: true');
    assert.equal(r3.isBlocked, true);
    assert.equal(r3.blockedCode, 'BLOCKED_SERVER_READBACK_MISMATCH');

    // Adversarial Case 4: HTTP 200 missing json.order readback on pack
    const r4 = inspect({
      ok: true,
      status: 200,
      json: { status: 'ok', changed: true }
    }, { operation: 'pack', targetOrderId: 'ORDER_A', targetShop: 'Shop_A' });
    assert.equal(r4.isSuccess, false, 'Missing json.order readback MUST fail closed');
    assert.equal(r4.blockedCode, 'BLOCKED_SERVER_READBACK_MISMATCH');
  }

  // 10.2: End-to-End Scanner Mutation Refuses to Update Local State or ShiftScans When Poststate Mismatches
  {
    const toasts = [];
    const mockDOM = createMockDOM();
    const mockWindow = {
      document: mockDOM,
      showToast: (msg, type) => toasts.push({ msg, type }),
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (id) => clearTimeout(id),
      URL: globalThis.URL,
      Date: globalThis.Date,
      Math: globalThis.Math,
      console: globalThis.console,
      localStorage: { getItem: () => 'Kho' },
      apiRequest: async () => ({
        ok: true,
        status: 200,
        json: {
          status: 'ok',
          changed: false,
          order: { order_id: 'ord_bad_post', shop: 'Shop_A', oms_status: 'RETURN', shipping_status: 'TO_RETURN' }
        }
      }),
      __OMIHUB_LIVE_STATE__: {
        orders: [{ id: 'ord_bad_post', order_sn: 'SN_BAD_POST', shop: 'Shop_A', channel: 'shopee', tracking_number: 'TRK_BAD_POST', warehouse_status: 'CHO_XAC_NHAN' }]
      }
    };
    const ctx = vm.createContext(mockWindow);
    vm.runInContext(code, ctx);
    const scanner = mockWindow.OmiHubScanner;

    mockDOM.getElementById('scan-page-input').value = 'SN_BAD_POST';
    scanner.manualSubmit();
    await new Promise(r => setTimeout(r, 50));
    await scanner.confirmPackCurrentOrder();

    const st = scanner.getState();
    assert.equal(st.currentResolvedOrder.warehouse_status, 'CHO_XAC_NHAN', 'Must NOT set DA_DONG_GOI when server poststate is TO_RETURN');
    assert.equal(st.shiftScans.length, 0, 'Must NOT add shift scan on poststate mismatch');
    assert.ok(st.lastError.includes('BLOCKED_SERVER_READBACK_MISMATCH'));
  }

  // 10.3: Timeout / Aborted Request Scoped GET Reconciliation Before Retry
  {
    const toasts = [];
    const mockDOM = createMockDOM();
    const mockWindow = {
      document: mockDOM,
      showToast: (msg, type) => toasts.push({ msg, type }),
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (id) => clearTimeout(id),
      URL: globalThis.URL,
      Date: globalThis.Date,
      Math: globalThis.Math,
      console: globalThis.console,
      localStorage: { getItem: () => 'Kho' },
      apiRequest: async (method, path) => {
        if (method === 'PATCH') {
          throw new Error('Network timeout after server commit');
        }
        if (method === 'GET' && path === '/api/v1/orders') {
          return {
            ok: true,
            status: 200,
            json: {
              data: [{
                order_id: 'ord_reconcile',
                order_sn: 'SN_RECON',
                shop: 'Shop_A',
                oms_status: 'PENDING',
                shipping_status: 'LOGISTICS_PACKAGED'
              }]
            }
          };
        }
        return { ok: false, status: 500, json: {} };
      },
      __OMIHUB_LIVE_STATE__: {
        orders: [{ id: 'ord_reconcile', order_sn: 'SN_RECON', shop: 'Shop_A', channel: 'shopee', tracking_number: 'TRK_RECON', warehouse_status: 'CHO_XAC_NHAN' }]
      }
    };
    const ctx = vm.createContext(mockWindow);
    vm.runInContext(code, ctx);
    const scanner = mockWindow.OmiHubScanner;

    mockDOM.getElementById('scan-page-input').value = 'SN_RECON';
    scanner.manualSubmit();
    await new Promise(r => setTimeout(r, 50));
    await scanner.confirmPackCurrentOrder();

    const st = scanner.getState();
    assert.equal(st.currentResolvedOrder.warehouse_status, 'DA_DONG_GOI', 'Must reconcile to DA_DONG_GOI when GET probe confirms server committed LOGISTICS_PACKAGED');
    assert.equal(st.currentResolvedOrder.shipping_status, 'LOGISTICS_PACKAGED');
    assert.equal(st.pendingAction, null, 'Must clear pendingAction after successful D1 reconciliation');
    assert.equal(st.shiftScans.length, 1, 'Must record 1 reconciled shift scan');
  }
});
