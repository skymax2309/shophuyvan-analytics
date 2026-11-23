/**
 * ShopHuyVan OmiHub — R39 Mobile Scanner & Viewport Verification
 * File: analytics/scripts/test-r39-mobile-scanner.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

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

  // Verify dashboard.html has dynamic "Hôm nay" instead of hardcoded 19/11/2026
  const htmlFe = fs.readFileSync(path.join(ROOT, 'apps/fe/dashboard.html'), 'utf8');
  const htmlRoot = fs.readFileSync(path.join(ROOT, 'dashboard.html'), 'utf8');
  assert.ok(!htmlFe.includes('<span id="active-date-display">19/11/2026'), 'apps/fe/dashboard.html must not hardcode 19/11/2026');
  assert.ok(!htmlRoot.includes('<span id="active-date-display">19/11/2026'), 'root dashboard.html must not hardcode 19/11/2026');
  assert.ok(htmlFe.includes('<span id="active-date-display">Hôm nay</span>'), 'apps/fe/dashboard.html must display Hôm nay');
  assert.ok(htmlRoot.includes('<span id="active-date-display">Hôm nay</span>'), 'root dashboard.html must display Hôm nay');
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

  // Verify Workflows
  assert.ok(code.includes("mode: 'packing'"), 'Must have packing mode');
  assert.ok(code.includes('executePackingWorkflow'), 'Must implement packing workflow');
  assert.ok(code.includes('executeViewWorkflow'), 'Must implement view workflow');
  assert.ok(code.includes('executeReturnWorkflow'), 'Must implement return workflow');
  assert.ok(code.includes('confirmPackOrder'), 'Must support marking packed');
  assert.ok(code.includes('confirmReturnOrder'), 'Must support marking return receipt');
  assert.ok(code.includes('capturePhotoThumbnail'), 'Must support auto photo proof');
  assert.ok(code.includes('playScanBeep'), 'Must support Web Audio API beep');
  assert.ok(code.includes('setupPhysicalScannerListener'), 'Must support physical barcode gun Enter key');

  // Verify Public API
  assert.ok(code.includes('window.OmiHubScanner ='), 'Must expose window.OmiHubScanner');
});

test('R39-PART-D: HTML Viewport & View-Scan-Packing Template Parity', () => {
  const htmlFe = fs.readFileSync(path.join(ROOT, 'apps/fe/dashboard.html'), 'utf8');
  const htmlRoot = fs.readFileSync(path.join(ROOT, 'dashboard.html'), 'utf8');

  // Both files must have exact same byte length
  assert.equal(htmlFe.length, htmlRoot.length, 'apps/fe/dashboard.html and root dashboard.html must be identical in length');

  // Check script tags
  assert.ok(htmlFe.includes('omihub-camera-scanner.js'), 'Must include omihub-camera-scanner.js');

  // Check scanner elements
  assert.ok(htmlFe.includes('id="view-scan-packing"'), 'Must have #view-scan-packing');
  assert.ok(htmlFe.includes('class="scanner-viewfinder-container"'), 'Must have .scanner-viewfinder-container');
  assert.ok(htmlFe.includes('id="scanner-camera-video"'), 'Must have #scanner-camera-video');
  assert.ok(htmlFe.includes('id="btn-scanner-start-camera"'), 'Must have #btn-scanner-start-camera');
  assert.ok(htmlFe.includes('id="btn-scanner-flip-camera"'), 'Must have #btn-scanner-flip-camera');
  assert.ok(htmlFe.includes('id="btn-scanner-toggle-torch"'), 'Must have #btn-scanner-toggle-torch');
  assert.ok(htmlFe.includes('id="scanner-auto-photo-check"'), 'Must have #scanner-auto-photo-check');
  assert.ok(htmlFe.includes('id="scan-page-input"'), 'Must have #scan-page-input');
  assert.ok(htmlFe.includes('id="scanner-resolved-order-card"'), 'Must have #scanner-resolved-order-card');

  // Check 3 mode tabs
  assert.ok(htmlFe.includes('data-mode="packing"'), 'Must have packing mode tab');
  assert.ok(htmlFe.includes('data-mode="view"'), 'Must have view mode tab');
  assert.ok(htmlFe.includes('data-mode="return"'), 'Must have return mode tab');
});

test('R39-PART-B/D: Scanner Logic Execution, Normalization & Workflow Transitions', async () => {
  const scannerPath = path.join(ROOT, 'apps/fe/js/scanner/omihub-camera-scanner.js');
  const code = fs.readFileSync(scannerPath, 'utf8');

  // Create isolated DOM-like mock environment
  const mockDOM = {
    elements: {},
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
          setAttribute() {}
        };
      }
      return this.elements[id];
    },
    querySelectorAll() { return []; }
  };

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
    __OMIHUB_LIVE_STATE__: {
      orders: [
        {
          id: 'ord_shopee_2611231XU9TD80',
          order_sn: '2611231XU9TD80',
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

  // Test 1: Code normalization & QR URL extraction
  const inputEl = mockDOM.getElementById('scan-page-input');

  // Input QR URL for Shopee order
  inputEl.value = 'https://spx.vn/track?tracking_number=OFG249067487217585';
  scanner.manualSubmit();

  const state1 = scanner.getState();
  assert.equal(state1.lastScannedCode, 'OFG249067487217585', 'Must normalize QR tracking number');
  assert.equal(state1.currentResolvedOrder.order_sn, '2611231XU9TD80', 'Must resolve to Shopee order');
  assert.equal(state1.currentResolvedOrder.warehouse_status, 'DA_DONG_GOI', 'Must mark packed in packing mode');
  assert.equal(state1.shiftScans.length, 1, 'Must record 1 scan in shift log');

  // Test 2: Idempotent re-scan of same packed order after debounce cooldown
  await new Promise(r => setTimeout(r, 2600));
  inputEl.value = 'OFG249067487217585';
  toasts.length = 0;
  scanner.manualSubmit();
  assert.ok(toasts.some(t => t.msg.includes('ĐÃ ĐÓNG GÓI')), 'Must warn idempotent on re-scan');
  assert.equal(scanner.getState().shiftScans.length, 1, 'Must not duplicate shift scan records');

  // Test 3: View mode (Read-only inspection)
  await new Promise(r => setTimeout(r, 2600));
  scanner.setScannerMode('view');
  inputEl.value = 'JNTMP0043882106VNA';
  scanner.manualSubmit();
  const stateView = scanner.getState();
  assert.equal(stateView.currentResolvedOrder.order_sn, '534427514747949', 'Must resolve Lazada order');
  assert.equal(stateView.currentResolvedOrder.warehouse_status, 'CHO_XAC_NHAN', 'View mode must not alter warehouse status');

  // Test 4: Return mode on outbound parcel rejection
  await new Promise(r => setTimeout(r, 2600));
  scanner.setScannerMode('return');
  inputEl.value = 'JNTMP0043882106VNA';
  toasts.length = 0;
  scanner.manualSubmit();
  assert.ok(toasts.some(t => t.msg.includes('bưu kiện giao đi (Outbound), không phải bưu kiện hoàn trả')), 'Must reject outbound order in return mode');

  // Test 5: Return mode on genuine return parcel confirmation
  await new Promise(r => setTimeout(r, 2600));
  inputEl.value = 'RET88889999';
  scanner.manualSubmit();
  const stateRet = scanner.getState();
  assert.equal(stateRet.currentResolvedOrder.warehouse_status, 'DA_NHAN_HOAN', 'Must accept and mark return receipt');
  assert.equal(stateRet.shiftScans.length, 2, 'Must record return receipt in shift log');

  // Test 6: Unknown barcode resolution
  await new Promise(r => setTimeout(r, 2600));
  inputEl.value = 'UNKNOWN_BARCODE_XYZ_123';
  scanner.manualSubmit();
  const resolvedCard = mockDOM.getElementById('scanner-resolved-order-card');
  assert.ok(resolvedCard.innerHTML.includes('Không tìm thấy đơn hàng trong hệ thống'), 'Must render not found card for unknown barcode');
});
