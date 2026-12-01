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

  // Both unauthenticated shell entry files must be byte-for-byte identical
  assert.equal(htmlFe.length, htmlRoot.length, 'apps/fe/dashboard.html and root dashboard.html must be identical in length');
  assert.equal(
    Buffer.compare(Buffer.from(htmlFe, 'utf8'), Buffer.from(htmlRoot, 'utf8')),
    0,
    'apps/fe/dashboard.html and root dashboard.html must be byte-for-byte identical'
  );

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
      AbortController: globalThis.AbortController,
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
      AbortController: globalThis.AbortController,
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
      AbortController: globalThis.AbortController,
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
      AbortController: globalThis.AbortController,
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
      document: mockDOMWarn,
      navigator: { mediaDevices: { getUserMedia: async () => mockStream } },
      showToast: () => {},
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (id) => clearTimeout(id),
      requestAnimationFrame: (fn) => setTimeout(fn, 16),
      URL: globalThis.URL,
      AbortController: globalThis.AbortController,
      Date: globalThis.Date,
      Math: globalThis.Math,
      console: globalThis.console
      // BarcodeDetector is omitted to simulate legacy/Safari
    };
    const ctx = vm.createContext(mockWindow);
    vm.runInContext(code, ctx);
    const scanner = mockWindow.OmiHubScanner;

    const started = await scanner.startCamera();
    assert.equal(started, true, 'Camera must start directly without a deferred enable flag');
    const st = scanner.getState();
    assert.ok(st.stream !== null, 'Active stream must be attached when view is open');
    assert.equal(st.barcodeDetectorSupported, false, 'Must detect unsupported BarcodeDetector');
    const warningBox = mockDOMWarn.getElementById('scanner-detector-warning-box');
    assert.ok(warningBox.innerHTML.includes('CAMERA_DECODE_UNSUPPORTED'), 'Must render CAMERA_DECODE_UNSUPPORTED warning badge');

    // Teardown stops camera tracks
    scanner.teardown();
    assert.equal(scanner.getState().stream, null, 'Teardown must release camera stream');
  }

  // 6.6: Direct camera scanner activation when view is active & clean stop on teardown (QA-R39-006)
  {
    const mockDOMDirect = createMockDOM();
    let getUserMediaCalls = 0;
    let trackStoppedCount = 0;
    const gateToasts = [];
    const mockStream = {
      getTracks: () => [{ stop() { trackStoppedCount += 1; } }],
      getVideoTracks: () => [{ stop() { trackStoppedCount += 1; }, getCapabilities: () => ({ torch: true }), applyConstraints: async () => {} }]
    };
    const mockWindow = {
      document: mockDOMDirect,
      navigator: {
        mediaDevices: {
          getUserMedia: async () => {
            getUserMediaCalls += 1;
            return mockStream;
          }
        }
      },
      showToast: (msg, type) => gateToasts.push({ msg, type }),
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (id) => clearTimeout(id),
      requestAnimationFrame: (fn) => setTimeout(fn, 16),
      URL: globalThis.URL,
      AbortController: globalThis.AbortController,
      Date: globalThis.Date,
      Math: globalThis.Math,
      console: globalThis.console
    };
    const ctx = vm.createContext(mockWindow);
    vm.runInContext(code, ctx);
    const scanner = mockWindow.OmiHubScanner;

    const started = await scanner.startCamera();
    assert.equal(started, true, 'Direct startCamera must succeed on active scanner view');
    assert.equal(getUserMediaCalls, 1, 'Direct startCamera must call getUserMedia once without deferred flag');
    assert.ok(scanner.getState().stream !== null, 'Direct startCamera must retain active stream');
    assert.ok(gateToasts.some(t => String(t.msg).includes('Đã bật camera')), 'Direct startCamera must notify operator');

    scanner.teardown();
    assert.equal(scanner.getState().stream, null, 'Teardown must clear stream');
    assert.equal(scanner.getState().scanning, false, 'Teardown must stop scan loop');
    assert.ok(trackStoppedCount >= 1, 'Teardown must stop acquired media track');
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
      AbortController: globalThis.AbortController,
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
      AbortController: globalThis.AbortController,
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
      AbortController: globalThis.AbortController,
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
      AbortController: globalThis.AbortController,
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
      AbortController: globalThis.AbortController,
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
      AbortController: globalThis.AbortController,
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
      AbortController: globalThis.AbortController,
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
      AbortController: globalThis.AbortController,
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
      AbortController: globalThis.AbortController,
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
      AbortController: globalThis.AbortController,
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
      AbortController: globalThis.AbortController,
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
      AbortController: globalThis.AbortController,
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
      AbortController: globalThis.AbortController,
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
      AbortController: globalThis.AbortController,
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
      AbortController: globalThis.AbortController,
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
      AbortController: globalThis.AbortController,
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
      AbortController: globalThis.AbortController,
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

function createDeferredPromise() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeTrackedStream(label) {
  let stopped = 0;
  const track = {
    label,
    stop() { stopped += 1; },
    getCapabilities: () => ({ torch: true }),
    applyConstraints: async () => {}
  };
  return {
    stream: {
      label,
      getTracks: () => [track],
      getVideoTracks: () => [track]
    },
    getStoppedCount: () => stopped
  };
}

test('R39-SUITE-11: Camera Lifecycle Race & Async Cancellation (QA-R39-006)', async () => {
  const scannerPath = path.join(ROOT, 'apps/fe/js/scanner/omihub-camera-scanner.js');
  const code = fs.readFileSync(scannerPath, 'utf8');
  const vm = await import('node:vm');

  function makeHarness(extra = {}) {
    const mockDOM = createMockDOM();
    const docListeners = {};
    const winListeners = {};
    mockDOM.hidden = false;
    mockDOM.addEventListener = (evt, fn) => {
      docListeners[evt] = docListeners[evt] || [];
      docListeners[evt].push(fn);
    };
    const viewEl = mockDOM.getElementById('view-scan-packing');
    viewEl.hidden = false;
    viewEl.style.display = 'block';
    viewEl.isConnected = true;

    const toasts = [];
    const scheduledTimers = [];
    const rafCallbacks = [];
    const mockWindow = {
      document: mockDOM,
      state: { activeView: 'view-scan-packing' },
      showToast: (msg, type) => toasts.push({ msg, type }),
      setTimeout: (fn, ms) => {
        const entry = { id: scheduledTimers.length + 1, fn, ms, cleared: false };
        scheduledTimers.push(entry);
        return entry.id;
      },
      clearTimeout: (id) => {
        const entry = scheduledTimers.find((t) => t.id === id);
        if (entry) entry.cleared = true;
      },
      requestAnimationFrame: (fn) => {
        rafCallbacks.push(fn);
        return rafCallbacks.length;
      },
      addEventListener: (evt, fn) => {
        winListeners[evt] = winListeners[evt] || [];
        winListeners[evt].push(fn);
      },
      URL: globalThis.URL,
      AbortController: globalThis.AbortController,
      Date: globalThis.Date,
      Math: globalThis.Math,
      console: globalThis.console,
      navigator: extra.navigator || { mediaDevices: { getUserMedia: async () => makeTrackedStream('default').stream } },
      ...extra
    };
    if (!mockWindow.document) mockWindow.document = mockDOM;
    const ctx = vm.createContext(mockWindow);
    vm.runInContext(code, ctx);
    return { scanner: mockWindow.OmiHubScanner, mockDOM, mockWindow, viewEl, toasts, scheduledTimers, rafCallbacks, docListeners, winListeners };
  }

  // 11.1: teardown() while getUserMedia is pending releases late-resolved stream cleanly
  {
    const d1 = createDeferredPromise();
    const s1 = makeTrackedStream('late-11.1');
    const h = makeHarness({
      navigator: { mediaDevices: { getUserMedia: () => d1.promise } }
    });
    const startP = h.scanner.startCamera();
    assert.equal(h.scanner.getState().cameraStarting, true);
    h.scanner.teardown();
    assert.equal(h.scanner.getState().cameraStarting, false);

    d1.resolve(s1.stream);
    const res = await startP;
    assert.equal(res, false, 'Aborted startCamera must return false');
    assert.ok(s1.getStoppedCount() >= 1, 'Orphan stream track must be stopped immediately');
    assert.equal(h.scanner.getState().stream, null, 'State stream must remain null');
    assert.equal(h.mockDOM.getElementById('scanner-camera-video').srcObject, null, 'Video srcObject must be cleared');
  }

  // 11.2: Navigation away (#view-scan-packing display:none + activeView switched) while getUserMedia pending
  {
    const d1 = createDeferredPromise();
    const s1 = makeTrackedStream('nav-11.2');
    const h = makeHarness({
      navigator: { mediaDevices: { getUserMedia: () => d1.promise } }
    });
    const startP = h.scanner.startCamera();
    h.viewEl.style.display = 'none';
    h.mockWindow.state.activeView = 'view-order-list';

    d1.resolve(s1.stream);
    const res = await startP;
    assert.equal(res, false, 'View-switched startCamera must abort with false');
    assert.ok(s1.getStoppedCount() >= 1, 'Late stream resolved after view switch must be stopped');
    assert.equal(h.scanner.getState().stream, null);
  }

  // 11.3: Inactive view BEFORE startCamera() skips getUserMedia completely
  {
    let calls = 0;
    const h = makeHarness({
      navigator: {
        mediaDevices: {
          getUserMedia: async () => {
            calls += 1;
            return makeTrackedStream('never-11.3').stream;
          }
        }
      }
    });
    h.viewEl.style.display = 'none';
    const res = await h.scanner.startCamera();
    assert.equal(res, false);
    assert.equal(calls, 0, 'Inactive scanner view must never acquire hardware camera');
  }

  // 11.4: Rapid flipCamera() race stops stale first stream and keeps latest stream active
  {
    const d1 = createDeferredPromise();
    const d2 = createDeferredPromise();
    const d3 = createDeferredPromise();
    const s1 = makeTrackedStream('flip-1');
    const s2 = makeTrackedStream('flip-2');
    const s3 = makeTrackedStream('flip-3');
    const queue = [d1.promise, d2.promise, d3.promise];
    const h = makeHarness({
      navigator: { mediaDevices: { getUserMedia: () => queue.shift() } }
    });
    const p1 = h.scanner.startCamera();
    const p2 = h.scanner.flipCamera();
    const p3 = h.scanner.flipCamera();

    d2.resolve(s2.stream);
    d1.resolve(s1.stream);
    d3.resolve(s3.stream);
    await Promise.all([p1, p2, p3]);

    assert.ok(s1.getStoppedCount() >= 1, 'First stale flip stream must be stopped');
    assert.ok(s2.getStoppedCount() >= 1, 'Second stale flip stream must be stopped');
    assert.equal(s3.getStoppedCount(), 0, 'Winning third stream must remain active');
    assert.equal(h.scanner.getState().stream, s3.stream, 'Winning stream must be stored on state.stream');
    assert.equal(h.scanner.getState().facingMode, 'environment', 'Double flip returns to environment facingMode');
  }

  // 11.5: stopCamera() during pending video.play() stops acquired tracks
  {
    const playDef = createDeferredPromise();
    const s1 = makeTrackedStream('play-11.5');
    const h = makeHarness({
      navigator: { mediaDevices: { getUserMedia: async () => s1.stream } }
    });
    const vid = h.mockDOM.getElementById('scanner-camera-video');
    vid.play = () => playDef.promise;

    const startP = h.scanner.startCamera();
    await Promise.resolve();
    h.scanner.stopCamera();
    playDef.resolve();

    const res = await startP;
    assert.equal(res, false);
    assert.ok(s1.getStoppedCount() >= 1, 'Stream stopped during pending video.play()');
    assert.equal(h.scanner.getState().stream, null);
    assert.equal(vid.srcObject, null);
  }

  // 11.6: stopCamera() during pending BarcodeDetector.getSupportedFormats() cancels startup
  {
    const fmtDef = createDeferredPromise();
    const s1 = makeTrackedStream('fmt-11.6');
    class MockDetector {
      constructor() {}
      static getSupportedFormats() { return fmtDef.promise; }
      async detect() { return []; }
    }
    const h = makeHarness({
      BarcodeDetector: MockDetector,
      navigator: { mediaDevices: { getUserMedia: async () => s1.stream } }
    });
    const startP = h.scanner.startCamera();
    await Promise.resolve();
    await Promise.resolve();
    h.scanner.stopCamera();
    fmtDef.resolve(['qr_code']);

    const res = await startP;
    assert.equal(res, false);
    assert.ok(s1.getStoppedCount() >= 1, 'Stream must stop when canceled during getSupportedFormats()');
    assert.equal(h.scanner.getState().detector, null);
    assert.equal(h.scanner.getState().scanning, false);
  }

  // 11.7: teardown() while BarcodeDetector.detect() is awaiting suppresses handleScanCode & RAF respawn
  {
    const detectDef = createDeferredPromise();
    const s1 = makeTrackedStream('detect-11.7');
    let apiCalls = 0;
    class MockDetector {
      constructor() {}
      static async getSupportedFormats() { return ['qr_code']; }
      detect() { return detectDef.promise; }
    }
    const h = makeHarness({
      BarcodeDetector: MockDetector,
      navigator: { mediaDevices: { getUserMedia: async () => s1.stream } },
      apiRequest: async () => { apiCalls += 1; return { ok: false, status: 404, json: {} }; }
    });
    const vid = h.mockDOM.getElementById('scanner-camera-video');
    vid.videoWidth = 640;
    vid.videoHeight = 480;

    const ok = await h.scanner.startCamera();
    assert.equal(ok, true);
    assert.equal(h.rafCallbacks.length, 1);

    const framePromise = h.rafCallbacks.shift()();
    h.scanner.teardown();
    detectDef.resolve([{ rawValue: 'SN_SHOULD_IGNORE', format: 'qr_code' }]);
    await framePromise;

    assert.equal(apiCalls, 0, 'Late detect resolution after teardown must not resolve or execute scans');
    assert.equal(h.rafCallbacks.length, 0, 'Canceled loop must not schedule new animation frame');
    assert.equal(h.scanner.getState().scanning, false);
    assert.equal(h.scanner.getState().stream, null);
  }

  // 11.8: Stale resolveAndExecute 1500ms resume timer does NOT restart stopped session OR hijack newer active session s2 (P2-F16-02)
  {
    const s1 = makeTrackedStream('s1-11.8');
    const s2 = makeTrackedStream('s2-11.8');
    const streams = [s1.stream, s2.stream];
    const h = makeHarness({
      navigator: { mediaDevices: { getUserMedia: async () => streams.shift() } },
      __OMIHUB_LIVE_STATE__: {
        orders: [{ id: 'ord_t', order_sn: 'SN_TIMER', shop: 'Shop_A', tracking_number: 'TRK_T', warehouse_status: 'CHO_XAC_NHAN' }]
      }
    });
    await h.scanner.startCamera();
    h.mockDOM.getElementById('scan-page-input').value = 'SN_TIMER';
    h.scanner.manualSubmit();
    await Promise.resolve();
    const resumeTimer = h.scheduledTimers.find((t) => t.ms === 1500);
    assert.ok(resumeTimer, 'resolveAndExecute must schedule 1500ms loop resume timer');

    // Part A: Stop camera -> clearTimeout cancels timer AND direct callback invocation stays stopped
    h.scanner.stopCamera();
    assert.equal(resumeTimer.cleared, true, 'stopCamera must clear pending 1500ms resume timer');
    const rafCountStopped = h.rafCallbacks.length;
    resumeTimer.fn();
    assert.equal(h.scanner.getState().scanning, false, 'Stale timer must never restart stopped scanner');
    assert.equal(h.rafCallbacks.length, rafCountStopped, 'Stale timer must not enqueue RAF while stopped');

    // Part B: Start session 2 (s2 active + scanning) -> stale session-1 timer must NOT spawn duplicate loop or swap stream
    await h.scanner.startCamera();
    assert.equal(h.scanner.getState().stream, s2.stream);
    assert.equal(h.scanner.getState().scanning, true);
    const s2SessionId = h.scanner.getState().cameraSessionId;
    const rafCountS2 = h.rafCallbacks.length;
    resumeTimer.fn();
    assert.equal(h.scanner.getState().stream, s2.stream, 'Stale timer must keep active session s2 stream');
    assert.equal(s2SessionId, 5, 'Camera session count reflects s1 start (stop=1,start=2), explicit stop (3), s2 start (stop=4,start=5)');
    assert.equal(h.rafCallbacks.length, rafCountS2, 'Stale session-1 timer must not hijack/duplicate session-2 RAF loop');
    assert.equal(h.scanner.getState().cameraSessionId, s2SessionId);
  }

  // 11.9: getUserMedia rejection after teardown does not overwrite stopped UI or emit error toast
  {
    const d1 = createDeferredPromise();
    const h = makeHarness({
      navigator: { mediaDevices: { getUserMedia: () => d1.promise } }
    });
    const startP = h.scanner.startCamera();
    h.viewEl.style.display = 'none';
    h.scanner.teardown();
    d1.reject(new Error('late permission error'));
    const res = await startP;

    assert.equal(res, false);
    assert.equal(h.toasts.filter((t) => t.type === 'error').length, 0, 'Inactive view rejection must suppress stale error toast');
    assert.ok(h.mockDOM.getElementById('scanner-camera-status').innerText.includes('Camera đang tắt'));
  }

  // 11.10: visibilitychange (hidden=true) and pagehide auto-stop active camera streams
  {
    const s1 = makeTrackedStream('vis-11.10');
    const s2 = makeTrackedStream('hide-11.10');
    const streams = [s1.stream, s2.stream];
    const h = makeHarness({
      navigator: { mediaDevices: { getUserMedia: async () => streams.shift() } }
    });
    await h.scanner.startCamera();
    assert.equal(h.scanner.getState().stream, s1.stream);
    h.mockDOM.hidden = true;
    for (const fn of (h.docListeners.visibilitychange || [])) fn();
    assert.equal(h.scanner.getState().stream, null, 'visibilitychange hidden=true must stop stream');
    assert.ok(s1.getStoppedCount() >= 1);

    h.mockDOM.hidden = false;
    await h.scanner.startCamera();
    assert.equal(h.scanner.getState().stream, s2.stream);
    for (const fn of (h.winListeners.pagehide || [])) fn();
    assert.equal(h.scanner.getState().stream, null, 'pagehide must stop active stream');
    assert.ok(s2.getStoppedCount() >= 1);
  }

  // 11.11: Continuous scan loop survives empty rawValue AND 1500ms < 2500ms cooldown debounce (P1-F16-01)
  {
    let fakeNow = 10000;
    class ControlledDate extends Date {
      static now() { return fakeNow; }
    }
    const detectedQueue = [
      [{ rawValue: '   ', format: 'qr_code' }],
      [],
      [{ rawValue: 'SN_LOOP_1', format: 'code_128' }],
      [{ rawValue: 'SN_LOOP_1', format: 'code_128' }],
      [{ rawValue: 'SN_LOOP_1', format: 'code_128' }],
      [{ rawValue: 'SN_LOOP_2', format: 'code_128' }]
    ];
    class SequenceDetector {
      static async getSupportedFormats() { return ['qr_code', 'code_128']; }
      async detect() { return detectedQueue.shift() || []; }
    }
    const s1 = makeTrackedStream('cooldown-11.11');
    const h = makeHarness({
      Date: ControlledDate,
      BarcodeDetector: SequenceDetector,
      navigator: { mediaDevices: { getUserMedia: async () => s1.stream } },
      __OMIHUB_LIVE_STATE__: {
        orders: [
          { id: 'ord_l1', order_sn: 'SN_LOOP_1', shop: 'Shop_A', warehouse_status: 'CHO_XAC_NHAN' },
          { id: 'ord_l2', order_sn: 'SN_LOOP_2', shop: 'Shop_A', warehouse_status: 'CHO_XAC_NHAN' }
        ]
      }
    });
    const vid = h.mockDOM.getElementById('scanner-camera-video');
    vid.videoWidth = 640;
    vid.videoHeight = 480;

    await h.scanner.startCamera();
    // Frame 1: whitespace-only code must NOT stall loop
    await h.rafCallbacks.shift()();
    assert.equal(h.rafCallbacks.length, 1, 'Whitespace barcode read must reschedule RAF loop');

    // Frame 2: real SN_LOOP_1 resolves and schedules 1500ms resume timer
    await h.rafCallbacks.shift()();
    await Promise.resolve();
    assert.equal(h.scanner.getState().currentResolvedOrder.order_sn, 'SN_LOOP_1');
    const resumeTimer = h.scheduledTimers.filter((t) => t.ms === 1500).pop();
    assert.ok(resumeTimer, 'First barcode resolution must schedule 1500ms timer');

    // Advance time 1500ms (< scanCooldownMs 2500ms), fire timer, run Frame 3 seeing same SN_LOOP_1
    fakeNow += 1500;
    resumeTimer.fn();
    assert.equal(h.rafCallbacks.length, 1, '1500ms timer must resume RAF');
    await h.rafCallbacks.shift()();
    assert.equal(h.rafCallbacks.length, 1, 'Cooldown debounce (1500ms < 2500ms) MUST keep RAF alive instead of stalling scanner');

    // Advance past 2500ms cooldown and scan second parcel SN_LOOP_2 on same continuous camera session
    fakeNow += 1200;
    await h.rafCallbacks.shift()();
    await Promise.resolve();
    assert.equal(h.scanner.getState().currentResolvedOrder.order_sn, 'SN_LOOP_2', 'Second parcel must scan cleanly after cooldown');
  }

  // 11.12: Mutation overlap resumes scan loop when confirmPack & confirmReturn finish after 1500ms cooldown elapsed (P1-F16-01)
  for (const scenario of ['packing', 'return']) {
    const isReturn = scenario === 'return';
    const orderSn = isReturn ? 'SN_RET_MUT_1' : 'SN_PACK_MUT_1';
    const orderId = isReturn ? 'ord_rm1' : 'ord_pm1';
    const s1 = makeTrackedStream(`mut-${scenario}-11.12`);
    let serverMutDef = null;
    let firstFrame = true;
    class MutDetector {
      static async getSupportedFormats() { return ['code_128']; }
      async detect() {
        if (firstFrame) {
          firstFrame = false;
          return [{ rawValue: orderSn, format: 'code_128' }];
        }
        return [];
      }
    }
    const h = makeHarness({
      BarcodeDetector: MutDetector,
      navigator: { mediaDevices: { getUserMedia: async () => s1.stream } },
      apiRequest: () => serverMutDef.promise,
      __OMIHUB_LIVE_STATE__: {
        orders: [{ id: orderId, order_sn: orderSn, shop: 'Shop_A', warehouse_status: 'CHO_XAC_NHAN', oms_status: isReturn ? 'RETURN' : 'PENDING', shipping_status: isReturn ? 'TO_RETURN' : 'READY_TO_SHIP' }]
      }
    });
    const vid = h.mockDOM.getElementById('scanner-camera-video');
    vid.videoWidth = 640;
    vid.videoHeight = 480;
    if (isReturn) h.scanner.setScannerMode('return');

    await h.scanner.startCamera();
    assert.equal(h.rafCallbacks.length, 1);
    // Tick RAF frame: BarcodeDetector detects order -> exits checkFrame cleanly and pauses RAF
    await h.rafCallbacks.shift()();
    await Promise.resolve();
    assert.equal(h.rafCallbacks.length, 0, 'RAF loop pauses while waiting post-scan 1500ms cooldown');
    const resumeTimer = h.scheduledTimers.filter((t) => t.ms === 1500).pop();
    assert.ok(resumeTimer);

    serverMutDef = createDeferredPromise();
    const confirmP = isReturn ? h.scanner.confirmReturnCurrentOrder() : h.scanner.confirmPackCurrentOrder();
    assert.equal(h.scanner.getState().mutating, true);

    // 1500ms timer fires while state.mutating === true -> skips RAF cleanly
    resumeTimer.fn();
    assert.equal(h.rafCallbacks.length, 0, 'Must not resume loop while mutation is in flight');

    serverMutDef.resolve({
      ok: true,
      status: 200,
      json: {
        status: 'ok',
        changed: true,
        order: {
          order_id: orderId,
          shop: 'Shop_A',
          oms_status: isReturn ? 'RETURN' : 'PENDING',
          shipping_status: isReturn ? 'LOGISTICS_RETURN_PACKAGE_RECEIVED' : 'LOGISTICS_PACKAGED'
        }
      }
    });
    await confirmP;
    assert.equal(h.scanner.getState().mutating, false);
    assert.equal(h.rafCallbacks.length, 1, `${scenario} mutation completion after cooldown MUST resume live camera RAF loop`);
  }

  // 11.13: Remote lookup AbortSignal + resolveToken isolation across view teardown/re-entry (P2-F16-01)
  {
    const lookupDef = createDeferredPromise();
    const s1 = makeTrackedStream('abort-11.13');
    let capturedSignal = null;
    const h = makeHarness({
      navigator: { mediaDevices: { getUserMedia: async () => s1.stream } },
      apiRequest: async (method, reqPath, opts) => {
        if (method === 'GET' && reqPath === '/api/v1/orders') {
          capturedSignal = opts && opts.signal;
          return lookupDef.promise;
        }
        return { ok: false, status: 404, json: {} };
      }
    });
    await h.scanner.startCamera();
    h.mockDOM.getElementById('scan-page-input').value = 'SN_REMOTE_ABORT';
    h.scanner.manualSubmit();
    assert.ok(capturedSignal, 'resolveAndExecute remote GET probe must pass AbortSignal');
    assert.equal(capturedSignal.aborted, false);

    h.viewEl.style.display = 'none';
    h.mockWindow.state.activeView = 'view-order-list';
    h.scanner.teardown();
    assert.equal(capturedSignal.aborted, true, 'teardownOnViewSwitch must abort pending resolve GET probe');

    lookupDef.resolve({
      ok: true,
      status: 200,
      json: { data: [{ order_id: 'ord_stale', order_sn: 'SN_REMOTE_ABORT', shop: 'Shop_A', oms_status: 'PENDING', shipping_status: 'READY_TO_SHIP' }] }
    });
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(h.scanner.getState().currentResolvedOrder, null, 'Stale remote resolve after teardown must not populate resolved order');
    assert.equal(h.scanner.getState().pendingAction, null, 'Stale remote resolve after teardown must not arm pendingAction');
  }
});

test('R39-SUITE-12: Executable P1-04 Auth Boot, Teardown Wiring, Byte Parity & 5/5 Mutation Self-Test', async () => {
  const vm = await import('node:vm');
  const htmlFe = fs.readFileSync(path.join(ROOT, 'apps/fe/dashboard.html'), 'utf8');
  const htmlRoot = fs.readFileSync(path.join(ROOT, 'dashboard.html'), 'utf8');
  const gateBootCode = fs.readFileSync(path.join(ROOT, 'apps/fe/js/dashboard/omihub-gate-boot.js'), 'utf8');
  const bootstrapCode = fs.readFileSync(path.join(ROOT, 'apps/fe/js/dashboard/omihub-live-bootstrap.js'), 'utf8');
  const scannerCode = fs.readFileSync(path.join(ROOT, 'apps/fe/js/scanner/omihub-camera-scanner.js'), 'utf8');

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
  const realShellHtml = buildAuthenticatedAppShell(adminClaims).shellHtml;

  async function verifyP104Contracts({ feHtml, rootHtml, gateBoot, bootstrap, scanner }) {
    // 1. Strict byte-for-byte pre-auth entry parity (catches SAME_LENGTH_PARITY)
    assert.equal(feHtml.length, rootHtml.length, 'Entry dashboard HTML byte length mismatch');
    assert.equal(
      Buffer.compare(Buffer.from(feHtml, 'utf8'), Buffer.from(rootHtml, 'utf8')),
      0,
      'Entry dashboard HTML files must be byte-for-byte identical'
    );

    // 2. DOM-aware & quote-agnostic pre-auth non-leak checks (catches SINGLE_QUOTE_PREAUTH & EARLY_LOAD)
    const scriptSrcRegex = /<script\b[^>]*\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
    for (const [label, html] of [['apps/fe/dashboard.html', feHtml], ['dashboard.html', rootHtml]]) {
      const preAuthSrcs = [];
      for (const m of html.matchAll(scriptSrcRegex)) {
        preAuthSrcs.push(String(m[1] || m[2] || m[3] || '').trim());
      }
      assert.ok(
        !preAuthSrcs.some((s) => s.includes('omihub-camera-scanner.js')),
        `${label} must NOT pre-load omihub-camera-scanner.js in pre-auth HTML (quote-agnostic)`
      );
      assert.ok(
        !/\bid\s*=\s*["']?view-scan-packing["']?/i.test(html),
        `${label} must NOT expose #view-scan-packing pre-auth`
      );
      assert.ok(
        preAuthSrcs.some((s) => s.includes('omihub-gate-boot.js')),
        `${label} must boot via omihub-gate-boot.js`
      );
    }

    // 3. Real execution of omihub-gate-boot.js in node:vm (catches EARLY_LOAD & SCANNER_REMOVED)
    for (const scenario of ['unauthenticated', 'authenticated']) {
      const loadedScripts = [];
      let redirectedReason = null;
      let mounted = false;
      const appHostEl = { id: 'omihub-app-host', hidden: true, innerHTML: '' };
      const bootScreenEl = {
        id: 'omihub-auth-boot-screen',
        removed: false,
        remove() { this.removed = true; },
        querySelector: () => null
      };
      const dom = {
        readyState: 'complete',
        head: { querySelector: () => null, appendChild() {} },
        body: {
          setAttribute() {},
          appendChild(el) {
            if (el && el.tagName === 'SCRIPT') {
              loadedScripts.push(el.src);
              if (typeof el.onload === 'function') el.onload();
            }
          }
        },
        createElement(tag) {
          return {
            tagName: String(tag).toUpperCase(),
            src: '',
            async: true,
            style: {},
            setAttribute() {},
            addEventListener() {}
          };
        },
        getElementById(id) {
          if (id === 'omihub-app-host') return appHostEl;
          if (id === 'omihub-auth-boot-screen') return bootScreenEl;
          return null;
        }
      };
      const win = {
        innerWidth: 1366,
        location: { search: '', hash: '', replace() {}, reload() {} },
        OmiHubAdminGate: {
          installLogoutLifecycleGuards() {},
          resolveApiBaseUrl: () => 'https://api.test.local',
          getStaffToken: () => (scenario === 'authenticated' ? 'jwt-ok' : ''),
          clearAllSessionData() {},
          redirectToLogin: (opts) => { redirectedReason = opts && opts.reason; },
          clearSessionAndRedirectToLogin: (opts) => { redirectedReason = opts && opts.reason; },
          apiFetch: async () => ({
            ok: true,
            status: 200,
            json: {
              data: {
                user: { role: 'ADMIN' },
                navigation: { defaultView: 'view-sales-statistics', allowedViews: ['view-sales-statistics', 'view-scan-packing', 'view-order-list'] },
                features: {},
                shellHtml: realShellHtml
              }
            }
          })
        },
        OmiHubDashboardBootstrap: {
          mountAndStart: async () => { mounted = true; }
        }
      };
      win.window = win;
      win.document = dom;
      const ctx = vm.createContext(win);
      vm.runInContext(gateBoot, ctx);
      await new Promise((r) => setTimeout(r, 15));

      if (scenario === 'unauthenticated') {
        assert.equal(redirectedReason, 'session_required', 'Missing token must redirect to login');
        assert.equal(loadedScripts.length, 0, 'Unauthenticated boot must load ZERO authenticated scripts');
      } else {
        assert.equal(mounted, true, 'Authenticated boot must call mountAndStart');
        assert.ok(appHostEl.innerHTML.includes('id="view-scan-packing"'), 'Authenticated boot must mount scanner DOM');
        const bootIdx = loadedScripts.indexOf('./js/dashboard/omihub-live-bootstrap.js');
        const scanIdx = loadedScripts.indexOf('./js/scanner/omihub-camera-scanner.js');
        assert.ok(bootIdx >= 0, 'Gate boot must load omihub-live-bootstrap.js');
        assert.ok(scanIdx > bootIdx, 'Gate boot must load omihub-camera-scanner.js AFTER omihub-live-bootstrap.js');
      }
    }

    // 4. Real execution of omihub-live-bootstrap.js + omihub-camera-scanner.js teardown wiring in node:vm (catches TEARDOWN_DISABLED)
    const tracked = makeTrackedStream('p1-04-teardown');
    const dom = createMockDOM();
    const elSales = dom.getElementById('view-sales-statistics');
    const elScan = dom.getElementById('view-scan-packing');
    const elOrders = dom.getElementById('view-order-list');
    elScan.hidden = false;
    elScan.isConnected = true;
    const viewPanels = [elSales, elScan, elOrders];
    dom.readyState = 'complete';
    dom.body = {
      classList: { classes: new Set(), add(c) { this.classes.add(c); }, remove(c) { this.classes.delete(c); }, contains(c) { return this.classes.has(c); } },
      setAttribute() {},
      querySelectorAll: () => []
    };
    dom.querySelector = () => null;
    dom.querySelectorAll = (sel) => (sel === '.view-panel' ? viewPanels : []);
    dom.addEventListener = () => {};

    const bootWin = {
      document: dom,
      innerWidth: 1366,
      location: { hash: '#sales-statistics', search: '', pathname: '/dashboard' },
      history: { pushState() {}, replaceState() {} },
      localStorage: { getItem: () => '', setItem() {}, removeItem() {} },
      sessionStorage: { getItem: () => '', setItem() {}, removeItem() {} },
      addEventListener() {},
      removeEventListener() {},
      scrollTo() {},
      showToast() {},
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (id) => clearTimeout(id),
      requestAnimationFrame: () => 1,
      navigator: { mediaDevices: { getUserMedia: async () => tracked.stream } },
      URL: globalThis.URL,
      AbortController: globalThis.AbortController,
      Date: globalThis.Date,
      Math: globalThis.Math,
      console: globalThis.console,
      OmiHubAdminGate: {
        resolveApiBaseUrl: () => 'https://api.test.local',
        getStaffToken: () => 'jwt-ok',
        installLogoutLifecycleGuards() {},
        clearSessionAndRedirectToLogin() {},
        apiFetch: async () => ({ ok: true, status: 200, json: { data: {} } })
      },
      __OMIHUB_AUTH_SHELL__: {
        user: { role: 'ADMIN' },
        navigation: {
          defaultView: 'view-sales-statistics',
          allowedViews: ['view-sales-statistics', 'view-scan-packing', 'view-order-list']
        }
      }
    };
    bootWin.window = bootWin;
    const bootCtx = vm.createContext(bootWin);
    vm.runInContext(bootstrap, bootCtx);
    vm.runInContext(scanner, bootCtx);

    bootWin.switchMainView('view-scan-packing', 'Quét Mã');
    const camStarted = await bootWin.OmiHubScanner.startCamera();
    assert.equal(camStarted, true, 'Scanner camera must start inside active view-scan-packing');
    assert.equal(bootWin.OmiHubScanner.getState().stream, tracked.stream);

    bootWin.switchMainView('view-order-list', 'Đơn Hàng');
    assert.equal(bootWin.OmiHubScanner.getState().stream, null, 'switchMainView away from scanner must tear down active stream');
    assert.equal(bootWin.OmiHubScanner.getState().scanning, false, 'switchMainView away from scanner must stop scan loop');
    assert.ok(tracked.getStoppedCount() >= 1, 'switchMainView must invoke track.stop() via OmiHubScanner.teardown()');
  }

  // Verify real untouched source files PASS every executable P1-04 contract
  await verifyP104Contracts({
    feHtml: htmlFe,
    rootHtml: htmlRoot,
    gateBoot: gateBootCode,
    bootstrap: bootstrapCode,
    scanner: scannerCode
  });

  // In-memory 5/5 P1-04 mutation self-test
  const mutants = [
    {
      name: 'EARLY_LOAD',
      input: {
        feHtml: htmlFe.replace('</body>', '<script src="./js/scanner/omihub-camera-scanner.js"></script>\n</body>'),
        rootHtml: htmlRoot.replace('</body>', '<script src="./js/scanner/omihub-camera-scanner.js"></script>\n</body>'),
        gateBoot: gateBootCode,
        bootstrap: bootstrapCode,
        scanner: scannerCode
      }
    },
    {
      name: 'SCANNER_REMOVED',
      input: {
        feHtml: htmlFe,
        rootHtml: htmlRoot,
        gateBoot: gateBootCode.replace("    './js/scanner/omihub-camera-scanner.js',\r\n", '').replace("    './js/scanner/omihub-camera-scanner.js',\n", ''),
        bootstrap: bootstrapCode,
        scanner: scannerCode
      }
    },
    {
      name: 'TEARDOWN_DISABLED',
      input: {
        feHtml: htmlFe,
        rootHtml: htmlRoot,
        gateBoot: gateBootCode,
        bootstrap: bootstrapCode.replace('window.OmiHubScanner.teardown();', '/* disabled by mutant */ void 0;'),
        scanner: scannerCode
      }
    },
    {
      name: 'SAME_LENGTH_PARITY',
      input: {
        feHtml: htmlFe,
        rootHtml: htmlRoot.replace('omihub-gate-boot.js', 'omihub-gate-bo0t.js'),
        gateBoot: gateBootCode,
        bootstrap: bootstrapCode,
        scanner: scannerCode
      }
    },
    {
      name: 'SINGLE_QUOTE_PREAUTH',
      input: {
        feHtml: htmlFe.replace('</body>', "<script src='./js/scanner/omihub-camera-scanner.js'></script>\n</body>"),
        rootHtml: htmlRoot.replace('</body>', "<script src='./js/scanner/omihub-camera-scanner.js'></script>\n</body>"),
        gateBoot: gateBootCode,
        bootstrap: bootstrapCode,
        scanner: scannerCode
      }
    }
  ];

  const mutationResults = [];
  for (const m of mutants) {
    let killed = false;
    try {
      await verifyP104Contracts(m.input);
    } catch (_) {
      killed = true;
    }
    assert.equal(killed, true, `P1-04 mutation self-test FAILED to catch mutant: ${m.name}`);
    mutationResults.push(`${m.name}:KILLED`);
  }
  assert.equal(mutationResults.length, 5, 'Must verify all 5 P1-04 mutants killed');
});

test('ZXing WASM ponyfill fallback + self-hosted vendor assets + iOS warning behavior', async () => {
  const ponyfillPath = path.join(ROOT, 'apps', 'fe', 'js', 'vendor', 'barcode-detector-ponyfill.min.js');
  const wasmPath = path.join(ROOT, 'apps', 'fe', 'js', 'vendor', 'zxing_reader.wasm');
  const scannerPath = path.join(ROOT, 'apps', 'fe', 'js', 'scanner', 'omihub-camera-scanner.js');
  assert.equal(fs.existsSync(ponyfillPath), true, 'Self-hosted barcode-detector-ponyfill.min.js must exist');
  assert.equal(fs.existsSync(wasmPath), true, 'Self-hosted zxing_reader.wasm must exist');
  assert.ok(fs.statSync(ponyfillPath).size > 10_000);
  assert.ok(fs.statSync(wasmPath).size > 200_000);

  const scannerSrc = fs.readFileSync(scannerPath, 'utf8');
  assert.equal(/jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com/i.test(scannerSrc), false, 'Scanner must NEVER load decoder assets from external CDNs');

  const vm = await import('node:vm');
  const runWasmScenario = async (simulateWasmSuccess) => {
    const elements = {};
    const appendedScripts = [];
    const mockCtx = {
      drawImage() {},
      getImageData: (_x, _y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
      putImageData() {},
    };
    const mockDOM = {
      hidden: false,
      addEventListener() {},
      querySelectorAll: () => [],
      getElementById(id) {
        if (!elements[id]) {
          elements[id] = {
            id, innerText: '', innerHTML: '', value: '', style: {},
            classList: { add() {}, remove() {}, contains: () => false },
            addEventListener() {}, removeEventListener() {},
            play: async () => {}, pause() {}, setAttribute() {},
          };
        }
        return elements[id];
      },
      createElement(tag) {
        if (tag === 'canvas') {
          return { width: 0, height: 0, getContext: () => mockCtx };
        }
        return {
          tagName: String(tag).toUpperCase(),
          src: '', async: false, onload: null, onerror: null,
        };
      },
      head: {
        appendChild(el) {
          appendedScripts.push(el);
          if (simulateWasmSuccess) {
            mockWin.BarcodeDetectionAPI = {
              setZXingModuleOverrides(opts) { mockWin.__zxingOverrides = opts; },
              prepareZXingModule: async () => true,
              BarcodeDetector: class WasmDetector {
                static async getSupportedFormats() { return ['qr_code', 'code_128']; }
                async detect() { return [{ rawValue: 'SPXVN06776305227B', format: 'code_128' }]; }
              },
            };
            if (typeof el.onload === 'function') el.onload();
          } else {
            if (typeof el.onerror === 'function') el.onerror(new Error('load failed'));
          }
        },
      },
    };
    const track = { readyState: 'live', stop() {}, applyConstraints: async () => {} };
    const stream = { getTracks: () => [track], getVideoTracks: () => [track] };
    const rafCallbacks = [];
    const mockWin = {
      document: mockDOM,
      location: { href: 'https://shophuyvan-analytics.pages.dev/dashboard.html' },
      state: { activeView: 'view-scan-packing' },
      showToast() {},
      requestAnimationFrame: (fn) => { rafCallbacks.push(fn); return rafCallbacks.length; },
      setTimeout: (fn) => 1,
      clearTimeout() {},
      addEventListener() {},
      URL: globalThis.URL,
      AbortController: globalThis.AbortController,
      Date: globalThis.Date,
      Math: globalThis.Math,
      console: globalThis.console,
      navigator: { mediaDevices: { getUserMedia: async () => stream } },
      apiRequest: async () => ({ ok: false, status: 404, json: {} }),
      __OMIHUB_LIVE_STATE__: {
        orders: [{ id: 'ord_spx', order_sn: '261130SPX1', tracking_number: 'SPXVN06776305227B', warehouse_status: 'CHO_XAC_NHAN' }],
      },
    };
    const viewEl = mockDOM.getElementById('view-scan-packing');
    viewEl.style.display = 'block';
    const ctx = vm.createContext(mockWin);
    vm.runInContext(scannerSrc, ctx);
    const vid = mockDOM.getElementById('scanner-camera-video');
    vid.videoWidth = 1080;
    vid.videoHeight = 1920;

    await mockWin.OmiHubScanner.startCamera();
    return { mockWin, mockDOM, appendedScripts, rafCallbacks };
  };

  // Scenario A: iOS Safari (no native BarcodeDetector) -> loads self-hosted ZXing WASM, suppresses warning, decodes
  const simOk = await runWasmScenario(true);
  assert.equal(simOk.appendedScripts.length, 1);
  assert.ok(simOk.appendedScripts[0].src.includes('js/vendor/barcode-detector-ponyfill.min.js'));
  assert.equal(typeof simOk.mockWin.__zxingOverrides?.locateFile, 'function');
  assert.ok(simOk.mockWin.__zxingOverrides.locateFile('zxing_reader.wasm').includes('js/vendor/zxing_reader.wasm'));
  assert.equal(simOk.mockWin.OmiHubScanner.getState().decoderEngine, 'zxing-wasm');
  assert.equal(simOk.mockDOM.getElementById('scanner-detector-warning-box').style.display, 'none', 'Warning MUST stay hidden when ZXing WASM active on iOS');
  assert.equal(simOk.rafCallbacks.length, 1);
  await simOk.rafCallbacks.shift()();
  assert.equal(simOk.mockWin.OmiHubScanner.getState().lastScannedCode, 'SPXVN06776305227B');

  // Scenario B: Both native AND WASM fail -> honest CAMERA_DECODE_UNSUPPORTED warning displayed & failed <script> removed for clean retry
  const simFail = await runWasmScenario(false);
  assert.equal(simFail.mockWin.OmiHubScanner.getState().decoderEngine, 'none');
  const warnEl = simFail.mockDOM.getElementById('scanner-detector-warning-box');
  assert.equal(warnEl.style.display, 'block');
  assert.ok(warnEl.innerHTML.includes('CAMERA_DECODE_UNSUPPORTED'));

  // Scenario C: Failed script cleanup on retry + real ponyfill bundle singleton wasmOverrides reuse + purgeZXingModule on WASM error
  {
    const ponyfillSrc = fs.readFileSync(ponyfillPath, 'utf8');
    const headChildren = [];
    const byId = {};
    const els = {};
    const track = { readyState: 'live', stop() {}, applyConstraints: async () => {} };
    const stream = { getTracks: () => [track], getVideoTracks: () => [track] };
    let scriptFailOnce = true;
    const mockDOM = {
      hidden: false,
      addEventListener() {},
      querySelectorAll: () => [],
      getElementById(id) {
        if (byId[id]) return byId[id];
        if (!els[id]) {
          els[id] = {
            id, innerText: '', innerHTML: '', value: '', style: {},
            classList: { add() {}, remove() {}, contains: () => false },
            addEventListener() {}, removeEventListener() {},
            play: async () => {}, pause() {}, setAttribute() {},
          };
        }
        return els[id];
      },
      createElement(tag) {
        return {
          tagName: String(tag).toUpperCase(),
          id: '', src: '', async: false, onload: null, onerror: null, parentNode: null,
        };
      },
      head: {
        appendChild(el) {
          el.parentNode = mockDOM.head;
          headChildren.push(el);
          if (el.id) byId[el.id] = el;
          if (scriptFailOnce) {
            scriptFailOnce = false;
            if (typeof el.onerror === 'function') el.onerror(new Error('net'));
            return;
          }
          vm.runInContext(ponyfillSrc, ctx);
          // Wrap real ponyfill methods to spy on singleton reference stability & prepareZXingModule failure recovery
          const origSet = mockWin.BarcodeDetectionAPI.setZXingModuleOverrides;
          let prepShouldFail = false;
          let purgeCount = 0;
          mockWin.__overrideRefs = [];
          mockWin.__getPurgeCount = () => purgeCount;
          mockWin.__setPrepFail = v => { prepShouldFail = v; };
          mockWin.BarcodeDetectionAPI.setZXingModuleOverrides = (o) => { mockWin.__overrideRefs.push(o); return origSet(o); };
          mockWin.BarcodeDetectionAPI.prepareZXingModule = async () => { if (prepShouldFail) throw new Error('wasm_404'); return true; };
          mockWin.BarcodeDetectionAPI.purgeZXingModule = () => { purgeCount += 1; };
          mockWin.BarcodeDetectionAPI.BarcodeDetector = class MockRealWrapped {
            static async getSupportedFormats() { return ['qr_code', 'code_128']; }
            async detect() { return []; }
          };
          if (typeof el.onload === 'function') el.onload();
        },
        removeChild(el) {
          const i = headChildren.indexOf(el);
          if (i >= 0) headChildren.splice(i, 1);
          if (el.id && byId[el.id] === el) delete byId[el.id];
          el.parentNode = null;
        },
      },
    };
    const mockWin = {
      document: mockDOM,
      location: { href: 'https://shophuyvan-analytics.pages.dev/dashboard.html' },
      state: { activeView: 'view-scan-packing' },
      showToast() {},
      requestAnimationFrame: () => 1,
      setTimeout: () => 1,
      clearTimeout() {},
      addEventListener() {},
      URL: globalThis.URL, AbortController: globalThis.AbortController,
      Date: globalThis.Date, Math: globalThis.Math, console: globalThis.console,
      Uint8Array: globalThis.Uint8Array, Promise: globalThis.Promise,
      navigator: { mediaDevices: { getUserMedia: async () => stream } },
      apiRequest: async () => ({ ok: false, status: 404, json: {} }),
      __OMIHUB_LIVE_STATE__: { orders: [] },
    };
    mockDOM.getElementById('view-scan-packing').style.display = 'block';
    const ctx = vm.createContext(mockWin);
    vm.runInContext(scannerSrc, ctx);
    mockDOM.getElementById('scanner-camera-video').videoWidth = 640;

    // 1st attempt fails on script.onerror -> script node removed cleanly (0 stale scripts)
    await mockWin.OmiHubScanner.startCamera();
    assert.equal(headChildren.length, 0, 'Failed ponyfill script tag must be removed on error');
    // 2nd attempt succeeds using real ponyfill bundle; 3rd attempt (flip/restart) reuses IDENTICAL override reference!
    await mockWin.OmiHubScanner.startCamera();
    await mockWin.OmiHubScanner.startCamera();
    assert.equal(headChildren.length, 1, 'Retry must not create duplicate #omihub-barcode-ponyfill-script tags');
    assert.equal(mockWin.__overrideRefs.length, 2);
    assert.strictEqual(mockWin.__overrideRefs[0], mockWin.__overrideRefs[1], 'WASM overrides object MUST remain reference-stable to prevent redundant 946KB fetches');
    // Force WASM prepare error -> purgeZXingModule invoked and warning shown
    mockWin.__setPrepFail(true);
    await mockWin.OmiHubScanner.startCamera();
    assert.equal(mockWin.__getPurgeCount(), 1, 'Failed WASM preparation must purge module for clean retry');
    assert.ok(mockDOM.getElementById('scanner-detector-warning-box').innerHTML.includes('CAMERA_DECODE_UNSUPPORTED'));
  }
});
