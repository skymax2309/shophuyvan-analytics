/**
 * ShopHuyVan SaaS UI Redesign (ShipXanh ERP Standard) Test Suite
 * Validates design tokens, sidebar architecture, OMS 4-step lifecycle,
 * in-column table search, pick list & delivery bill modals, and file size limits.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAX_SOURCE_FILE_BYTES, MAX_SOURCE_FILE_KB } from './source-file-size-policy.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

let total = 0;
let failed = 0;
const results = [];

function assert(condition, name, details = '') {
  total++;
  if (condition) {
    results.push({ name, status: 'PASS', details });
  } else {
    failed++;
    results.push({ name, status: 'FAIL', details });
    console.error(`FAIL: ${name} - ${details}`);
  }
}

// 1. File Size Guard (single canonical repository policy)
const scopedFiles = [
  'apps/fe/css/theme/shophuyvan-design-tokens.css',
  'apps/fe/layout/sidebar.html',
  'apps/fe/pages/oms-dashboard.html',
  'apps/fe/css/oms-dashboard/oms-dashboard.css',
  'apps/fe/css/oms-dashboard/shipxanh-oms-redesign.css',
  'apps/fe/js/modules/oms-render.js',
  'apps/fe/js/modules/oms-actions.js',
  'apps/fe/js/components/recalc-status-ui.js',
  'apps/fe/css/components/recalc-status-ui.css',
  'governance/work-scopes/SHV-UI-REDESIGN-20261116.json'
];

for (const rel of scopedFiles) {
  const full = path.join(ROOT, rel);
  const exists = fs.existsSync(full);
  assert(exists, `File exists: ${rel}`);
  if (exists) {
    const size = fs.statSync(full).size;
    assert(size <= MAX_SOURCE_FILE_BYTES, `File size <= ${MAX_SOURCE_FILE_KB}KB: ${rel} (${size} bytes)`);
  }
}

// 2. Design Tokens Validation
const tokensCss = fs.readFileSync(path.join(ROOT, 'apps/fe/css/theme/shophuyvan-design-tokens.css'), 'utf8');
assert(tokensCss.includes('--shv-bg-app'), 'Tokens contain --shv-bg-app');
assert(tokensCss.includes('--shv-bg-surface'), 'Tokens contain --shv-bg-surface');
assert(tokensCss.includes('[data-theme="dark"]'), 'Tokens contain [data-theme="dark"] overrides');

// 3. Sidebar Architecture Validation (5 ShipXanh Groups + Independent CCTV)
const sidebarHtml = fs.readFileSync(path.join(ROOT, 'apps/fe/layout/sidebar.html'), 'utf8');
assert(sidebarHtml.includes('Đơn hàng TMĐT'), 'Sidebar contains Đơn hàng TMĐT group');
assert(sidebarHtml.includes('Trạm CCTV & Đóng gói'), 'Sidebar contains independent CCTV group');
assert(sidebarHtml.includes('Sản phẩm & Tồn kho'), 'Sidebar contains Sản phẩm & Tồn kho group');
assert(sidebarHtml.includes('Tăng trưởng & CSKH'), 'Sidebar contains Tăng trưởng & CSKH group');
assert(sidebarHtml.includes('Hệ thống & Cài đặt'), 'Sidebar contains Hệ thống & Cài đặt group');
assert(sidebarHtml.includes('@SHOP HUY VÂN'), 'Sidebar contains @SHOP HUY VÂN operator footer');

// Clean release must not request the deleted legacy config.js; runtime API has an existing default.
const homeHtml = fs.readFileSync(path.join(ROOT, 'apps/fe/index.html'), 'utf8');
const importHtml = fs.readFileSync(path.join(ROOT, 'apps/fe/pages/import-orders.html'), 'utf8');
assert(!homeHtml.includes('src="js/config.js'), 'Home does not request non-existent legacy config.js');
assert(!importHtml.includes('src="../js/config.js'), 'Import does not request non-existent legacy config.js');

// 4. OMS Dashboard & Table Validation
const omsHtml = fs.readFileSync(path.join(ROOT, 'apps/fe/pages/oms-dashboard.html'), 'utf8');
assert(omsHtml.includes('shv-tabs-row'), 'OMS contains horizontal shv-tabs-row');
assert(omsHtml.includes('id="tab-ALL"'), 'OMS preserves tab-ALL');
assert(omsHtml.includes('id="tab-PENDING"'), 'OMS preserves tab-PENDING');
assert(omsHtml.includes('QUẢN LÝ TRẢ HÀNG'), 'OMS contains QUẢN LÝ TRẢ HÀNG alert pill');
assert(omsHtml.includes('shv-action-toolbar'), 'OMS contains 4-step action toolbar');
assert(omsHtml.includes('id="btnPrepare"'), 'OMS contains btnPrepare');
assert(omsHtml.includes('id="btnPacked"'), 'OMS contains btnPacked');
assert(omsHtml.includes('id="btnHandedOver"'), 'OMS contains btnHandedOver');
assert(omsHtml.includes('th-search-box'), 'OMS contains in-column header search boxes');
assert(omsHtml.includes('id="deliveryBillModal"'), 'OMS contains deliveryBillModal');

// 5. Actions & Render Modules Validation
const actionsJs = fs.readFileSync(path.join(ROOT, 'apps/fe/js/modules/oms-actions.js'), 'utf8');
assert(actionsJs.includes('markPrepareSingle'), 'oms-actions exports markPrepareSingle');
assert(actionsJs.includes('markPackedSingle'), 'oms-actions exports markPackedSingle');
assert(actionsJs.includes('markHandedOverSingle'), 'oms-actions exports markHandedOverSingle');
assert(actionsJs.includes('showDeliveryBillModal'), 'oms-actions exports showDeliveryBillModal');

const renderJs = fs.readFileSync(path.join(ROOT, 'apps/fe/js/modules/oms-render.js'), 'utf8');
assert(renderJs.includes('shv-shelf-badge'), 'oms-render contains shelf location badge');
assert(renderJs.includes('shv-qty-badge'), 'oms-render contains quantity badge');
assert(renderJs.includes('shv-row-action-btn'), 'oms-render contains contextual row action buttons');

// Print summary
process.stdout.write(`\nTest results: ${total - failed}/${total} PASS (Failed: ${failed})` + '\n');

const report = {
  status: failed === 0 ? 'PASS' : 'FAIL',
  scope: 'analytics',
  timestamp: new Date().toISOString(),
  counts: {
    total,
    passed: total - failed,
    failed
  },
  results
};

// Write evidence JSON if directory exists
const evidenceDir = path.resolve(ROOT, '..', 'output', 'evidence', 'ui-redesign-20261116');
if (fs.existsSync(evidenceDir)) {
  const evidenceFile = path.join(evidenceDir, 'SHV_UI_REDESIGN_SOURCE_TEST_EVIDENCE.json');
  fs.writeFileSync(evidenceFile, JSON.stringify(report, null, 2), 'utf8');
  process.stdout.write(`Saved evidence to: ${evidenceFile}\n`);
}

if (failed > 0) process.exit(1);
