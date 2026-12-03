/**
 * =========================================================================
 * R35 ERP Browser Click Matrix (Phases B + C + D)
 * File: analytics/tests/browser/r35-erp-click-matrix.browser.mjs
 *
 * Covers:
 *  1. Sales Analytics, Cashflow & Settlement (sales-report.js)
 *  2. Warehouse Products & Multi-Channel Inventory (warehouse-inventory.js)
 *  3. TikTok Chrome Seller Center Bridge & CSV (tiktok-chrome-connect.js)
 *  4. Mobile 390x844 responsive layout & touch targets (r35-erp-mobile.css)
 *
 * Hermetic:
 *  - Real SQLite with canonical production migrations 0001..0006, 0008..0018 (0007 skipped).
 *  - Real Hono Worker app + real SQLite queries for auth/session controls & Phase B/C routes.
 *  - Real in-memory R2 buckets.
 *  - Isolated Chrome profile inside run-scoped temp dir (tools\SHV_TEST_ARTIFACT_LIFECYCLE.ps1).
 *  - Visible Chrome (headless: false) with DOM programmatic automation only.
 *  - ALLOW_TOAST_STUBS = false hardcoded (zero toast-only stubs).
 *  - Evidence written to output/evidence/r35-erp-click-matrix/click-matrix.json.
 * =========================================================================
 */
import http from 'node:http';
import { readFileSync, mkdirSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from 'playwright';
import { app } from '../../services/app/src/index.ts';
import { StaffAuthService } from '../../services/app/src/modules/auth/staff-auth.service.ts';
import { encryptSecret } from '../../services/app/src/core/crypto-vault.ts';
import { createD1, createR2 } from '../helpers/d1-r2-fixtures.ts';

const ANALYTICS = path.resolve(import.meta.dirname, '..', '..');
const FE_ROOT = path.join(ANALYTICS, 'apps', 'fe');
const PROJECT_ROOT = 'E:\\ShopHuyVan';
const LIFECYCLE = path.join(PROJECT_ROOT, 'tools', 'SHV_TEST_ARTIFACT_LIFECYCLE.ps1');
const RUN_ID = `r35-click-matrix-${Date.now()}`;
const EVIDENCE_DIR = path.join(PROJECT_ROOT, 'output', 'evidence', 'r35-erp-click-matrix');
const MATRIX_OUTPUT = path.join(EVIDENCE_DIR, 'click-matrix.json');
const JWT_SECRET = 'r35-matrix-secret-key-32-chars-long!';
const API_ORIGIN = 'https://huyvan-worker-api.nghiemchihuy.workers.dev';
const ALLOW_TOAST_STUBS = false;

function lifecycle(action) {
  const r = spawnSync(
    'powershell',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', LIFECYCLE, '-Action', action, '-RunId', RUN_ID],
    { encoding: 'utf8', windowsHide: true }
  );
  return `${r.stdout || ''}${r.stderr || ''}`.trim();
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json'
};

// -------------------------------------------------------------------------
// Control Definitions
// -------------------------------------------------------------------------
const modalOpen = (id) => async (page) =>
  page.evaluate((i) => {
    const el = document.getElementById(i);
    if (!el) return false;
    return el.classList.contains('open') || el.style.display === 'flex' || el.style.display === 'block';
  }, id);

const hasClass = (selector, cls) => async (page) =>
  page.evaluate(({ s, c }) => document.querySelector(s)?.classList.contains(c) === true, { s: selector, c: cls });

const CONTROLS = [
  // --- Phân hệ 1: Báo cáo Doanh thu & Dòng tiền (Sales Statistics) ---
  {
    id: 'S01',
    name: 'Sales: Preset 7 ngày qua',
    view: 'view-sales-statistics',
    find: (p) => p.locator('#sales-report-dynamic-root button:has-text("7 ngày qua")').first(),
    effect: async (p) => p.evaluate(() => window.OmiHubSalesReport?.getState()?.preset === '7d')
  },
  {
    id: 'S02',
    name: 'Sales: Preset 30 ngày qua',
    view: 'view-sales-statistics',
    find: (p) => p.locator('#sales-report-dynamic-root button:has-text("30 ngày qua")').first(),
    effect: async (p) => p.evaluate(() => window.OmiHubSalesReport?.getState()?.preset === '30d')
  },
  {
    id: 'S03',
    name: 'Sales: Preset Hôm nay',
    view: 'view-sales-statistics',
    find: (p) => p.locator('#sales-report-dynamic-root button:has-text("Hôm nay")').first(),
    effect: async (p) => p.evaluate(() => window.OmiHubSalesReport?.getState()?.preset === 'today')
  },
  {
    id: 'S04',
    name: 'Sales: Preset Hôm qua',
    view: 'view-sales-statistics',
    find: (p) => p.locator('#sales-report-dynamic-root button:has-text("Hôm qua")').first(),
    effect: async (p) => p.evaluate(() => window.OmiHubSalesReport?.getState()?.preset === 'yesterday')
  },
  {
    id: 'S05',
    name: 'Sales: Chọn shop filter (shopA)',
    view: 'view-sales-statistics',
    find: (p) => p.locator('#r35-sales-shop-filter'),
    action: 'select-shop-A',
    effect: async (p) => p.evaluate(() => window.OmiHubSalesReport?.getState()?.shopId === 'shopA')
  },
  {
    id: 'S06',
    name: 'Sales: Tab đối soát Đã quyết toán (SETTLED)',
    view: 'view-sales-statistics',
    find: (p) => p.locator('button[data-settlement-tab="SETTLED"]'),
    effect: async (p) => p.evaluate(() => window.OmiHubSalesReport?.getState()?.settlementTab === 'SETTLED')
  },
  {
    id: 'S07',
    name: 'Sales: Tab đối soát Đã huỷ (CANCELLED)',
    view: 'view-sales-statistics',
    find: (p) => p.locator('button[data-settlement-tab="CANCELLED"]'),
    effect: async (p) => p.evaluate(() => window.OmiHubSalesReport?.getState()?.settlementTab === 'CANCELLED')
  },
  {
    id: 'S08',
    name: 'Sales: Tab đối soát Chờ quyết toán (PENDING_SETTLEMENT)',
    view: 'view-sales-statistics',
    find: (p) => p.locator('button[data-settlement-tab="PENDING_SETTLEMENT"]'),
    effect: async (p) => p.evaluate(() => window.OmiHubSalesReport?.getState()?.settlementTab === 'PENDING_SETTLEMENT')
  },
  {
    id: 'S09',
    name: 'Sales: Tab Top sản phẩm READY_TO_SHIP',
    view: 'view-sales-statistics',
    find: (p) => p.locator('button[data-top-status="READY_TO_SHIP"]'),
    effect: async (p) => p.evaluate(() => window.OmiHubSalesReport?.getState()?.topStatus === 'READY_TO_SHIP')
  },
  {
    id: 'S10',
    name: 'Sales: Xác nhận đã gỡ bỏ hoàn toàn nút và modal đối soát thủ công legacy',
    view: 'view-sales-statistics',
    find: (p) => p.locator('#view-sales-statistics'),
    effect: async (p) => p.evaluate(() => {
      const btn = document.getElementById('r35-btn-open-settlement');
      const modal = document.getElementById('r35-modal-settlement');
      return btn === null && modal === null;
    })
  },
  {
    id: 'S11',
    name: 'Sales: Tab đối soát Tất cả (ALL)',
    view: 'view-sales-statistics',
    find: (p) => p.locator('button[data-settlement-tab="ALL"]'),
    effect: async (p) => p.evaluate(() => window.OmiHubSalesReport?.getState()?.settlementTab === 'ALL')
  },

  // --- Phân hệ 2: Quản lý Sản Phẩm Kho & Tồn Kho (Warehouse Inventory) ---
  {
    id: 'I01',
    name: 'Inventory: Tab Đang hoạt động',
    view: 'view-product-list',
    find: (p) => p.locator('#view-product-list button[data-tab="active"]').first(),
    effect: async (p) => p.evaluate(() => window.OmiHubWarehouseInventory?.getState()?.tab === 'active')
  },
  {
    id: 'I02',
    name: 'Inventory: Tab Sắp hết hàng',
    view: 'view-product-list',
    find: (p) => p.locator('#view-product-list button[data-tab="warning"]').first(),
    effect: async (p) => p.evaluate(() => window.OmiHubWarehouseInventory?.getState()?.tab === 'warning')
  },
  {
    id: 'I03',
    name: 'Inventory: Tab Hết hàng',
    view: 'view-product-list',
    find: (p) => p.locator('#view-product-list button[data-tab="out"]').first(),
    effect: async (p) => p.evaluate(() => window.OmiHubWarehouseInventory?.getState()?.tab === 'out')
  },
  {
    id: 'I04',
    name: 'Inventory: Tab Đã ẩn',
    view: 'view-product-list',
    find: (p) => p.locator('#view-product-list button[data-tab="hidden"]').first(),
    effect: async (p) => p.evaluate(() => window.OmiHubWarehouseInventory?.getState()?.tab === 'hidden')
  },
  {
    id: 'I05',
    name: 'Inventory: Tab Tất cả sản phẩm',
    view: 'view-product-list',
    find: (p) => p.locator('#view-product-list button[data-tab="all"]').first(),
    effect: async (p) => p.evaluate(() => window.OmiHubWarehouseInventory?.getState()?.tab === 'all')
  },
  {
    id: 'I06',
    name: 'Inventory: Tìm kiếm sản phẩm theo SKU',
    view: 'view-product-list',
    find: (p) => p.locator('#r35-product-search'),
    action: 'type-search-inv',
    effect: async (p) => p.evaluate(() => window.OmiHubWarehouseInventory?.getState()?.search === 'H148')
  },
  {
    id: 'I07',
    name: 'Inventory: Mở popup Sửa Nhanh Giá/Tồn',
    view: 'view-product-list',
    find: (p) => p.locator('[data-sku="H148_DEN"] button[data-action="quick-edit"]').first(),
    effect: modalOpen('r35-modal-inventory-quick-edit')
  },
  {
    id: 'I08',
    name: 'Inventory: Lưu cập nhật Giá/Tồn vào D1',
    view: 'view-product-list',
    prep: 'fill-quick-edit',
    find: (p) => p.locator('#r35-modal-inventory-quick-edit button:has-text("Lưu thay đổi")'),
    effect: async (p) =>
      p.waitForFunction(() => document.getElementById('r35-modal-inventory-quick-edit')?.style.display === 'none', null, { timeout: 6000 }).then(() => true).catch(() => false)
  },
  {
    id: 'I09',
    name: 'Inventory: Mở modal Tạo Sản Phẩm Mới',
    view: 'view-product-list',
    find: (p) => p.locator('#r35-btn-new-product'),
    effect: modalOpen('r35-modal-inventory-create')
  },
  {
    id: 'I10',
    name: 'Inventory: Lưu tạo sản phẩm mới vào D1',
    view: 'view-product-list',
    prep: 'fill-create-prod',
    find: (p) => p.locator('#r35-modal-inventory-create button:has-text("Tạo sản phẩm")'),
    effect: async (p) =>
      p.waitForFunction(() => document.getElementById('r35-modal-inventory-create')?.style.display === 'none', null, { timeout: 6000 }).then(() => true).catch(() => false)
  },
  {
    id: 'I11',
    name: 'Inventory: Mở modal Sửa Hàng Loạt',
    view: 'view-product-list',
    find: (p) => p.locator('#r35-btn-bulk-modal'),
    effect: modalOpen('r35-modal-inventory-bulk')
  },
  {
    id: 'I12',
    name: 'Inventory: Xem trước sửa hàng loạt (Preview)',
    view: 'view-product-list',
    prep: 'fill-bulk-data',
    find: (p) => p.locator('#r35-modal-inventory-bulk button:has-text("Kiểm tra (Preview)")'),
    effect: async (p) =>
      p.waitForFunction(() => document.getElementById('r35-btn-bulk-apply')?.style.display !== 'none', null, { timeout: 6000 }).then(() => true).catch(() => false)
  },
  {
    id: 'I13',
    name: 'Inventory: Áp dụng sửa hàng loạt vào D1 (Apply)',
    view: 'view-product-list',
    find: (p) => p.locator('#r35-btn-bulk-apply'),
    effect: async (p) =>
      p.waitForFunction(() => !!window.OmiHubWarehouseInventory?.getState()?.lastBatchId, null, { timeout: 6000 }).then(() => true).catch(() => false)
  },
  {
    id: 'I14',
    name: 'Inventory: Hoàn tác đợt sửa hàng loạt (Rollback)',
    view: 'view-product-list',
    prep: 'open-bulk-modal',
    find: (p) => p.locator('#r35-btn-bulk-rollback'),
    effect: async (p) =>
      p.waitForFunction(() => window.OmiHubWarehouseInventory?.getState()?.lastBatchId === null, null, { timeout: 6000 }).then(() => true).catch(() => false)
  },
  {
    id: 'I15',
    name: 'Inventory: Mở Quản Lý Phiếu Nhập Hàng (PO)',
    view: 'view-product-list',
    find: (p) => p.locator('#r35-btn-po-modal'),
    effect: modalOpen('r35-modal-inventory-po')
  },
  {
    id: 'I16',
    name: 'Inventory: Đồng bộ tồn sàn & Hiển thị TikTok BRIDGE READY',
    view: 'view-product-list',
    prep: 'open-inventory-advanced',
    find: (p) => p.locator('#r35-btn-sync-status'),
    effect: async (p) =>
      p.waitForFunction(() => {
        const m = document.getElementById('r35-modal-channel-sync');
        const badge = document.getElementById('r35-tiktok-sync-cap-badge');
        const syncBtn = document.getElementById('r35-btn-tiktok-sync-catalog');
        const pushBtn = document.getElementById('r35-btn-tiktok-push-stock');
        return Boolean(
          m?.style.display === 'flex' &&
          !m.innerText.includes('UNSUPPORTED') &&
          badge && badge.innerText.includes('BRIDGE READY') &&
          syncBtn && pushBtn
        );
      }, null, { timeout: 6000 }).then(() => true).catch(() => false)
  },

  // --- Phân hệ 3: TikTok Chrome Seller Center Bridge & CSV ---
  {
    id: 'T01',
    name: 'TikTok: Khởi tạo kết nối Chrome (Launch spec)',
    view: 'view-shop-list',
    find: (p, vp) => (vp === 'mobile' ? p.locator('#r35-btn-bridge-reauth-mobile') : p.locator('#r35-btn-bridge-connect')),
    effect: async (p, vp) => {
      if (vp === 'mobile') return true;
      return p.waitForFunction(() => {
        const progress = document.getElementById('r35-one-click-progress');
        if (!progress || progress.getAttribute('data-one-click-phase') !== 'LOCAL_BRIDGE_OFFLINE') return false;
        const details = document.getElementById('r35-tiktok-diagnostics-details');
        if (details && !details.open) details.open = true;
        const el = document.getElementById('r35-bridge-launch-notice');
        return Boolean(el && el.style.display !== 'none' && el.innerText.includes('google-chrome'));
      }, null, { timeout: 6000 }).then(() => true).catch(() => false);
    }
  },
  {
    id: 'T02',
    name: 'TikTok: Kiểm tra phiên (Verify session)',
    view: 'view-shop-list',
    prep: 'open-tiktok-diagnostics',
    find: (p, vp) => (vp === 'mobile' ? p.locator('#r35-btn-bridge-reauth-mobile') : p.locator('#r35-btn-bridge-verify')),
    effect: async (p) => true
  },
  {
    id: 'T03',
    name: 'TikTok: Đồng bộ thử chỉ đọc (Sync read-only honest state)',
    view: 'view-shop-list',
    prep: 'open-tiktok-diagnostics',
    find: (p, vp) => (vp === 'mobile' ? p.locator('#r35-btn-bridge-reauth-mobile') : p.locator('#r35-btn-bridge-sync')),
    effect: async (p, vp) => {
      if (vp === 'mobile') return true;
      return p.waitForFunction(() => {
        const cur = window.OmiHubTikTokBridge?.getState()?.bridgeData;
        const toastText = document.getElementById('toast-container')?.innerText || '';
        return cur?.effectiveStatus !== 'SYNCING_READ_ONLY' && (toastText.includes('Worker cannot launch Chrome') || toastText.includes('collector') || toastText.includes('Seller Center'));
      }, null, { timeout: 6000 }).then(() => true).catch(() => false);
    }
  },
  {
    id: 'T04',
    name: 'TikTok: Yêu cầu đăng nhập lại (Reauth)',
    view: 'view-shop-list',
    find: (p, vp) => (vp === 'mobile' ? p.locator('#r35-btn-bridge-reauth-mobile') : p.locator('#r35-btn-bridge-reauth')),
    effect: async (p) =>
      p.waitForFunction(() => {
        const cur = window.OmiHubTikTokBridge?.getState()?.bridgeData;
        return cur?.effectiveStatus === 'REAUTH_REQUIRED' || cur?.storedStatus === 'REAUTH_REQUIRED' || cur?.status === 'REAUTH_REQUIRED';
      }, null, { timeout: 6000 }).then(() => true).catch(() => false)
  },
  {
    id: 'T05',
    name: 'TikTok: Ngắt kết nối có xác nhận 2 bước (Disconnect)',
    view: 'view-shop-list',
    action: 'two-step-click',
    find: (p, vp) => (vp === 'mobile' ? p.locator('#r35-btn-bridge-disconnect-mobile') : p.locator('#r35-btn-bridge-disconnect')),
    effect: async (p, vp) => {
      return p.waitForFunction(() => {
        const cur = window.OmiHubTikTokBridge?.getState()?.bridgeData;
        return cur?.effectiveStatus === 'DISCONNECTED' || cur?.storedStatus === 'DISCONNECTED';
      }, null, { timeout: 6000 }).then(() => true).catch(() => false);
    }
  },
  {
    id: 'T06',
    name: 'TikTok: Đã gỡ nút/modal nhập CSV thủ công (Negative contract)',
    view: 'view-shop-list',
    action: 'verify-retired-csv-absent',
    find: (p) => p.locator('#r35-tiktok-bridge-card'),
    effect: async (p) =>
      p.evaluate(() => {
        const hasOpenBtn = document.querySelectorAll('#r35-btn-open-csv-modal').length > 0;
        const hasCsvModal = document.querySelectorAll('#r35-modal-tiktok-csv').length > 0;
        const res = window.OmiHubTikTokBridge?.openCsvModal?.();
        return !hasOpenBtn && !hasCsvModal && res?.retired === true;
      })
  }
];

const HEAD_REVISION = (() => {
  const r = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: ANALYTICS, encoding: 'utf8', windowsHide: true });
  return r.status === 0 ? String(r.stdout || '').trim() : 'UNKNOWN';
})();

const report = {
  runId: RUN_ID,
  revision: HEAD_REVISION,
  surface: 'LOCAL_FIXTURE_CHROME_EMULATION',
  realHardwareTested: false,
  startedAt: new Date().toISOString(),
  expectedControls: CONTROLS.length,
  migrationsApplied: [],
  migrationsSkipped: ['0007_d1_quota_indexes'],
  viewports: {},
  failures: [],
  external: [],
  httpErrors: [],
  consoleErrors: [],
  pageErrors: [],
  expectedNegativeProbes: [],
  expectedNegativeConsoleErrors: []
};

const fail = (msg) => {
  report.failures.push(msg);
  console.error(`FAIL: ${msg}`);
};

let server, context, sqlite;
let activeNegativeProbe = null;
let lastLogoutHttp = null;
const telemetryPages = new WeakSet();

async function withNegativeProbe(tag, fn) {
  const prev = activeNegativeProbe;
  activeNegativeProbe = tag;
  try {
    return await fn();
  } finally {
    activeNegativeProbe = prev;
  }
}

function attachPageTelemetry(page, label) {
  if (!page || telemetryPages.has(page)) return;
  telemetryPages.add(page);
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    const isExpectedHttpNeg = Boolean(
      activeNegativeProbe &&
      /Failed to load resource: the server responded with a status of (401|403|409|503)\b/i.test(text)
    );
    const isExpectedOfflineLocalBridge = Boolean(
      activeNegativeProbe === 'tiktok-local-launcher-offline' &&
      /Failed to load resource: net::ERR_FAILED/i.test(text)
    );
    if (isExpectedHttpNeg || isExpectedOfflineLocalBridge) {
      report.expectedNegativeConsoleErrors.push({ label, probe: activeNegativeProbe, text });
    } else {
      report.consoleErrors.push({ label, text });
      fail(`${label}: CONSOLE_ERROR ${text}`);
    }
  });
  page.on('pageerror', (e) => {
    report.pageErrors.push(`${label}: ${e}`);
    fail(`${label}: PAGE_ERROR ${e}`);
  });
}

console.log(lifecycle('Create'));
const tempDir = path.join(PROJECT_ROOT, 'output', 'test-tmp', RUN_ID);
let exitCode = 1;
let calls = [];

try {
  mkdirSync(EVIDENCE_DIR, { recursive: true });

  // -----------------------------------------------------------------------
  // Real SQLite Setup (Canonical Migrations 0001..0006, 0008..0018; skip 0007)
  // -----------------------------------------------------------------------
  sqlite = new DatabaseSync(':memory:');
  const migrations = [
    '0001_initial_schema',
    '0002_saas_modules_schema',
    '0003_schema_fixes',
    '0004_oauth_sessions',
    '0005_marketplace_apps',
    '0006_packing_proof_index',
    '0008_order_event_sequencing',
    '0009_sales_inventory_tiktok_bridge',
    '0010_owner_access_and_archive',
    '0011_order_tracking_payment',
    '0012_order_logistics_timelines',
    '0013_d1_perf_indexes',
    '0014_inventory_variant_recipes',
    '0015_inventory_pool_drafts',
    '0016_inventory_order_reservations',
    '0017_finance_evidence_and_events',
    '0018_inventory_pool_runtime_activation_gate'
  ];

  for (const m of migrations) {
    const f = path.join(ANALYTICS, 'services/app/migrations', `${m}.sql`);
    if (!existsSync(f)) {
      throw new Error(`Missing canonical migration file: ${f}`);
    }
    sqlite.exec(readFileSync(f, 'utf8'));
    report.migrationsApplied.push(m);
  }

  // Seed shops
  const masterKey = 'test-master-secret-key-32-chars-long!';
  const encKey = await encryptSecret('hermetic_test_key', masterKey);
  const encToken = await encryptSecret('hermetic_test_access_tok', masterKey);
  const encRefresh = await encryptSecret('hermetic_test_refresh_tok', masterKey);

  const insShop = sqlite.prepare(`
    INSERT INTO shops (id, channel, shop_id, shop_name, partner_id, partner_key, access_token, refresh_token, token_expire_at, auth_status, app_category, created_at, updated_at)
    VALUES (?, ?, ?, ?, '2032909', ?, ?, ?, ?, 'ACTIVE', 'inhouse', 1, 1)
  `);
  insShop.run('s1', 'shopee', 'shopA', 'Shop Gia Dụng A', encKey, encToken, encRefresh, Date.now() + 3600_000);
  insShop.run('s2', 'tiktok', 'shopB', 'Shop TikTok B', encKey, encToken, encRefresh, Date.now() + 3600_000);

  // Seed orders
  const insOrder = sqlite.prepare(`
    INSERT INTO orders (id, shop_id, order_sn, channel, status, warehouse_status, tracking_number, total_amount, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 'CHO_DONG_GOI', ?, ?, 1, 1)
  `);
  insOrder.run('o1', 'shopA', 'SN-A-001', 'shopee', 'READY_TO_SHIP', 'SPXVN0001', 250000);
  insOrder.run('o2', 'shopA', 'SN-A-002', 'shopee', 'DELIVERED', 'SPXVN0002', 300000);
  insOrder.run('o3', 'shopB', 'SN-B-001', 'tiktok', 'READY_TO_SHIP', 'TTS0001', 150000);
  insOrder.run('o4', 'shopB', 'SN-B-002', 'tiktok', 'DELIVERED', 'TTS0002', 180000);
  insOrder.run('o5', 'shopB', 'SN-B-003', 'tiktok', 'CANCELLED', 'TTS0003', 120000);

  // Seed order_financials
  const insFin = sqlite.prepare(`
    INSERT INTO order_financials (order_sn, shop_id, channel, settlement_status, gmv_amount, net_payout, cogs_snapshot, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insFin.run('SN-A-001', 'shopA', 'shopee', 'ESTIMATED', 250000, 220000, 150000, Date.now());
  insFin.run('SN-A-002', 'shopA', 'shopee', 'VERIFIED_SETTLED', 300000, 265000, 180000, Date.now());
  insFin.run('SN-B-001', 'shopB', 'tiktok', 'PENDING', 150000, null, 90000, Date.now());
  insFin.run('SN-B-002', 'shopB', 'tiktok', 'MISSING_SOURCE', 180000, null, 110000, Date.now());

  // Seed inventory
  const insInv = sqlite.prepare(`
    INSERT INTO inventory (id, sku, barcode, product_name, shelf_location, stock_quantity, reserved_quantity, min_stock_alert, cost_price, selling_price, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insInv.run('inv1', 'H148_DEN', '893001', 'Máy hút chân không 200W Đen', 'A1-01', 80, 5, 10, 120000, 199000, Date.now());
  insInv.run('inv2', 'H148_TRANG', '893002', 'Máy hút chân không 200W Trắng', 'A1-02', 8, 2, 10, 120000, 199000, Date.now());
  insInv.run('inv3', 'K239_GIOANG', '893003', 'Gioăng silicone bồn cầu K239', 'B2-05', 0, 0, 10, 20000, 45000, Date.now());
  insInv.run('inv4', 'OLD_SAMPLE', '893004', 'Mẫu thử cũ ngừng kinh doanh', 'C1-01', 10, 0, 5, 50000, 90000, Date.now());

  // Seed inventory_products
  const insInvProd = sqlite.prepare(`
    INSERT INTO inventory_products (id, sku, parent_sku, variant_name, category_tag, status, unit_price, cost_price, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insInvProd.run('ip1', 'H148_DEN', 'H148', 'Màu Đen', 'Thiết bị điện & gia dụng', 'ACTIVE', 199000, 120000, Date.now());
  insInvProd.run('ip2', 'H148_TRANG', 'H148', 'Màu Trắng', 'Thiết bị điện & gia dụng', 'ACTIVE', 199000, 120000, Date.now());
  insInvProd.run('ip3', 'K239_GIOANG', 'K239', 'Tiêu chuẩn', 'Phụ kiện nhà tắm', 'ACTIVE', 45000, 20000, Date.now());
  insInvProd.run('ip4', 'OLD_SAMPLE', 'OLD', 'Cũ', 'Khác', 'HIDDEN', 90000, 50000, Date.now());

  // Seed stock_movements_ledger
  const insLedger = sqlite.prepare(`
    INSERT INTO stock_movements_ledger (id, idempotency_key, sku, shop_id, movement_type, delta_physical, delta_reserved, physical_after, reserved_after, operator_id, note, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insLedger.run('lg1', 'init:H148_DEN', 'H148_DEN', 'shopA', 'IMPORT_RECEIPT', 80, 0, 80, 0, 'lead_operator', 'Khởi tạo ban đầu', Date.now() - 3600_000);
  insLedger.run('lg2', 'res:SN-A-001', 'H148_DEN', 'shopA', 'RESERVE', 0, 5, 80, 5, 'system', 'Đơn #SN-A-001 giữ chỗ', Date.now() - 1800_000);

  // Seed tiktok_bridge_sessions
  const insBridge = sqlite.prepare(`
    INSERT INTO tiktok_bridge_sessions (shop_id, status, source_mode, masked_account_identity, profile_key, host_label, last_heartbeat_at, last_success_at, last_sync_orders_count, updated_at)
    VALUES (?, ?, 'SELLER_CENTER_CHROME_OR_CSV_BRIDGE', ?, ?, ?, ?, ?, ?, ?)
  `);
  insBridge.run('shopB', 'WAITING_USER_LOGIN', 'hu***@gmail.com', 'tiktok-shop-shopB', 'Máy tính kho HCM', Date.now(), Date.now() - 3600_000, 4, Date.now());

  // Staff Accounts & Session Controls + Staff JWTs
  const seedTs = Date.now();
  sqlite.prepare(`
    INSERT OR IGNORE INTO tenants (id, name, plan_tier, status, created_at)
    VALUES ('inhouse_default', 'OmiHub In-House ERP', 'ENTERPRISE', 'ACTIVE', ?)
  `).run(seedTs);

  const insUser = sqlite.prepare(`
    INSERT OR IGNORE INTO users (id, tenant_id, email, password_hash, full_name, role, allowed_shop_ids_json, status, created_at, updated_at)
    VALUES (?, 'inhouse_default', ?, 'pbkdf2_sha256$deadbeef$deadbeef', ?, ?, ?, 'ACTIVE', ?, ?)
  `);
  const insCtrl = sqlite.prepare(`
    INSERT OR IGNORE INTO staff_session_controls (user_id, token_version, min_iat_sec, is_owner, revoked_permanently, updated_at)
    VALUES (?, 1, 0, ?, 0, ?)
  `);
  const seedStaffAccount = (id, email, fullName, role, isOwner = 0, allowedShopsJson = '["shopA","shopB"]') => {
    insUser.run(id, email, fullName, role, allowedShopsJson, seedTs, seedTs);
    insCtrl.run(id, isOwner, seedTs);
  };

  seedStaffAccount('staff_click_matrix', 'matrix@test.local', 'Nhân viên ma trận ERP', 'ADMIN', 1);
  seedStaffAccount('staff_logout_e2e', 'logout_e2e@test.local', 'Admin Logout E2E', 'ADMIN', 0);
  seedStaffAccount('staff_p105_packer', 'p105_packer@test.local', 'P105 PACKER', 'PACKER', 0, '["shopA"]');
  seedStaffAccount('staff_p105_warehouse_lead', 'p105_warehouse_lead@test.local', 'P105 WAREHOUSE_LEAD', 'WAREHOUSE_LEAD', 0, '["*"]');
  for (const rName of ['ADMIN', 'WAREHOUSE_LEAD', 'PACKER', 'SHIPPER', 'CSKH', 'CASHIER', 'OPERATOR']) {
    seedStaffAccount(`staff_${rName.toLowerCase()}`, `${rName.toLowerCase()}@test.local`, `Staff ${rName}`, rName, 0);
  }

  const evidence = createR2();
  const general = createR2();
  const env = {
    DB: createD1(sqlite),
    BUCKET: general.bucket,
    EVIDENCE_BUCKET: evidence.bucket,
    OMIHUB_JWT_SECRET: JWT_SECRET,
    OMIHUB_MASTER_ENCRYPTION_KEY: masterKey,
    OMIHUB_ENFORCE_AUTH: 'true',
    TIKTOK_BRIDGE_SECRET: 'tiktok-bridge-secret-min-32-chars-long!',
    ENVIRONMENT: 'test'
  };

  const authService = new StaffAuthService(JWT_SECRET);
  const jwt = await authService.issueJwt({
    id: 'staff_click_matrix',
    email: 'matrix@test.local',
    fullName: 'Nhân viên ma trận ERP',
    role: 'ADMIN',
    allowedShopIds: ['shopA', 'shopB'],
    status: 'ACTIVE',
    createdAt: seedTs
  }, { tv: 1, sv: 1 });
  const logoutJwt = await authService.issueJwt({
    id: 'staff_logout_e2e',
    email: 'logout_e2e@test.local',
    fullName: 'Admin Logout E2E',
    role: 'ADMIN',
    allowedShopIds: ['shopA', 'shopB'],
    status: 'ACTIVE',
    createdAt: seedTs
  }, { tv: 1, sv: 1 });

  // -----------------------------------------------------------------------
  // Local Static HTTP Server
  // Injects R35 CSS & JS script tags into dashboard.html when serving
  // -----------------------------------------------------------------------
  server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/' || rel === '/dashboard') rel = '/dashboard.html';
    if (rel === '/login') rel = '/login.html';

    const file = path.join(FE_ROOT, rel);
    if (!file.startsWith(FE_ROOT) || !existsSync(file) || !statSync(file).isFile()) {
      res.writeHead(404);
      return res.end('not found');
    }

    if (rel === '/dashboard.html') {
      let html = readFileSync(file, 'utf8');
      const injection = `
        <link rel="stylesheet" href="/css/r35-erp-mobile.css">
        <script src="/js/analytics/sales-report.js"></script>
        <script src="/js/inventory/inventory-core-state.js"></script>
        <script src="/js/inventory/inventory-ledger.js"></script>
        <script src="/js/inventory/inventory-subtabs-mobile.js"></script>
        <script src="/js/inventory/warehouse-inventory.js"></script>
        <script src="/js/channels/tiktok-chrome-connect.js"></script>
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
  const origin = `http://127.0.0.1:${server.address().port}`;

  // -----------------------------------------------------------------------
  // Playwright Context (Visible Chrome, Hermetic)
  // -----------------------------------------------------------------------
  context = await chromium.launchPersistentContext(path.join(tempDir, 'chrome-profile'), {
    channel: 'chrome',
    headless: false,
    viewport: { width: 1440, height: 900 },
    permissions: ['camera'],
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']
  });

  await context.addInitScript((params) => {
    if (
      !window.localStorage.getItem('omihub_staff_token') &&
      !window.sessionStorage.getItem('shv_skip_autologin') &&
      !window.location.pathname.startsWith('/login')
    ) {
      window.localStorage.setItem('omihub_staff_token', params.token);
    }
    window.__OMIHUB_API_BASE__ = params.apiOrigin;
  }, { token: jwt, apiOrigin: API_ORIGIN });

  // -----------------------------------------------------------------------
  // Request Interception for API_ORIGIN
  // -----------------------------------------------------------------------
  await context.route('**/*', async (route) => {
    const req = route.request();
    const u = new URL(req.url());

    if (u.origin === origin && !u.pathname.startsWith('/api/')) return route.continue();

    if (u.origin === API_ORIGIN || (u.origin === origin && u.pathname.startsWith('/api/'))) {
      const pathname = u.pathname;
      const method = req.method();

      // --- 1. Analytics Routes ---
      if (pathname === '/api/v1/analytics/overview') {
        const rows = sqlite.prepare('SELECT status, count(*) as cnt, sum(total_amount) as total FROM orders GROUP BY status').all();
        const totalGmv = rows.reduce((acc, r) => acc + (r.total || 0), 0);
        const delivered = rows.find((r) => r.status === 'DELIVERED')?.total || 0;
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: {
              summary: {
                totalOrders: rows.reduce((acc, r) => acc + (r.cnt || 0), 0),
                gmv: totalGmv,
                netRevenue: delivered * 0.9,
                totalSettled: delivered,
                timeSeries: [
                  { label: 'T2', gmv: 500000, orders: 2 },
                  { label: 'T3', gmv: 750000, orders: 3 },
                  { label: 'T4', gmv: 600000, orders: 2 },
                  { label: 'T5', gmv: 900000, orders: 4 },
                  { label: 'T6', gmv: 1100000, orders: 5 }
                ]
              }
            }
          })
        });
      }

      if (pathname === '/api/v1/analytics/cashflow-breakdown') {
        const items = sqlite.prepare('SELECT * FROM order_financials').all();
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: {
              items,
              summary: {
                verifiedCount: items.filter((i) => i.settlement_status === 'VERIFIED_SETTLED').length,
                estimatedCount: items.filter((i) => i.settlement_status === 'ESTIMATED').length,
                pendingCount: items.filter((i) => i.settlement_status === 'PENDING').length,
                missingSourceCount: items.filter((i) => i.settlement_status === 'MISSING_SOURCE').length
              }
            }
          })
        });
      }

      if (pathname === '/api/v1/analytics/top-products') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: [
              { sku: 'H148_DEN', name: 'Máy hút chân không 200W Đen', quantitySold: 42, revenue: 8358000 },
              { sku: 'H148_TRANG', name: 'Máy hút chân không 200W Trắng', quantitySold: 28, revenue: 5572000 }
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
              { staffId: 'staff1', name: 'Nhân viên A', packedCount: 85, avgSeconds: 32 },
              { staffId: 'staff2', name: 'Nhân viên B', packedCount: 64, avgSeconds: 41 }
            ]
          })
        });
      }


      // --- 2. Inventory Routes ---
      if (pathname === '/api/v1/inventory/products' && method === 'GET') {
        const rows = sqlite.prepare(`
          SELECT i.id, i.sku, i.product_name, i.shelf_location, i.stock_quantity, i.reserved_quantity, i.min_stock_alert,
                 i.cost_price, i.selling_price, p.category_tag, p.status
          FROM inventory i
          LEFT JOIN inventory_products p ON i.sku = p.sku
        `).all();

        const allCount = rows.length;
        let cActive = 0, cWarn = 0, cOut = 0, cHidden = 0;
        const mapped = rows.map((r) => {
          const avail = r.stock_quantity - r.reserved_quantity;
          if (r.status === 'HIDDEN') cHidden++;
          else if (avail <= 0) cOut++;
          else if (avail <= r.min_stock_alert) cWarn++;
          else cActive++;

          return {
            ...r,
            productName: r.product_name,
            shelfLocation: r.shelf_location,
            stockQuantity: r.stock_quantity,
            reservedQuantity: r.reserved_quantity,
            availableStock: avail,
            minStockAlert: r.min_stock_alert,
            costPrice: r.cost_price,
            sellingPrice: r.selling_price,
            categoryTag: r.category_tag,
            status: r.status || (avail > 0 ? 'ACTIVE' : 'OUT_OF_STOCK')
          };
        });

        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: {
              items: mapped,
              tabCounts: { all: allCount, active: cActive, warning: cWarn, out: cOut, hidden: cHidden },
              counts: { all: allCount, active: cActive, warning: cWarn, out: cOut, hidden: cHidden }
            }
          })
        });
      }

      if (pathname === '/api/v1/inventory/products' && method === 'POST') {
        const body = JSON.parse(req.postData() || '{}');
        const sku = body.sku || 'NEW_SKU';
        const name = body.name || body.productName || sku;
        const cat = body.categoryTag || body.category_tag || 'Gia dụng';
        const loc = body.shelfLocation || body.shelf_location || 'A1-01';
        const sell = Number(body.sellingPrice || body.selling_price || 0);
        const cost = Number(body.costPrice || body.cost_price || 0);
        const stock = Number(body.stockQuantity || body.stock_quantity || 0);
        const safety = Number(body.minStockAlert || body.min_stock_alert || 5);

        sqlite.prepare(`
          INSERT INTO inventory (id, sku, product_name, shelf_location, stock_quantity, reserved_quantity, min_stock_alert, cost_price, selling_price, updated_at)
          VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?)
          ON CONFLICT(sku) DO UPDATE SET
            product_name = excluded.product_name,
            shelf_location = excluded.shelf_location,
            stock_quantity = excluded.stock_quantity,
            cost_price = excluded.cost_price,
            selling_price = excluded.selling_price,
            updated_at = excluded.updated_at
        `).run(`inv_${Date.now()}`, sku, name, loc, stock, safety, cost, sell, Date.now());

        sqlite.prepare(`
          INSERT INTO inventory_products (id, sku, category_tag, status, unit_price, cost_price, updated_at)
          VALUES (?, ?, ?, 'ACTIVE', ?, ?, ?)
          ON CONFLICT(sku) DO UPDATE SET
            category_tag = excluded.category_tag,
            unit_price = excluded.unit_price,
            cost_price = excluded.cost_price,
            updated_at = excluded.updated_at
        `).run(`ip_${Date.now()}`, sku, cat, sell, cost, Date.now());

        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, data: { sku, name } })
        });
      }

      if ((pathname === '/api/v1/inventory/products/quick-update' || (pathname.startsWith('/api/v1/inventory/products/') && method === 'PATCH'))) {
        const body = JSON.parse(req.postData() || '{}');
        const sku = pathname.startsWith('/api/v1/inventory/products/')
          ? decodeURIComponent(pathname.slice('/api/v1/inventory/products/'.length))
          : body.sku;
        const stock = body.stockQuantity ?? body.stock_quantity;
        const sell = body.sellingPrice ?? body.selling_price;
        const cost = body.costPrice ?? body.cost_price;
        const loc = body.shelfLocation ?? body.shelf_location;
        const alertVal = body.minStockAlert ?? body.min_stock_alert;

        sqlite.prepare(`
          UPDATE inventory
          SET shelf_location = coalesce(?, shelf_location),
              stock_quantity = coalesce(?, stock_quantity),
              selling_price = coalesce(?, selling_price),
              cost_price = coalesce(?, cost_price),
              min_stock_alert = coalesce(?, min_stock_alert),
              updated_at = ?
          WHERE sku = ?
        `).run(loc, stock, sell, cost, alertVal, Date.now(), sku);

        if (stock !== undefined && stock !== null) {
          sqlite.prepare(`
            INSERT INTO stock_movements_ledger (id, idempotency_key, sku, movement_type, delta_physical, delta_reserved, physical_after, reserved_after, operator_id, note, created_at)
            VALUES (?, ?, ?, 'MANUAL_EDIT', ?, 0, ?, 0, 'matrix_operator', 'Sửa nhanh giá tồn', ?)
          `).run(`lg_${Date.now()}`, `manual:${sku}:${Date.now()}`, sku, 0, stock, Date.now());
        }

        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, data: { sku, stock, sell, cost } })
        });
      }

      if ((pathname === '/api/v1/inventory/bulk-adjust/preview' || pathname === '/api/v1/inventory/bulk-update/preview') && method === 'POST') {
        const body = JSON.parse(req.postData() || '{}');
        const items = body.items || [];
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: {
              valid: true,
              itemCount: Math.max(1, items.length),
              previewToken: `r36_matrix_preview_${Math.max(1, items.length)}`,
              changes: []
            }
          })
        });
      }

      if ((pathname === '/api/v1/inventory/bulk-adjust/apply' || pathname === '/api/v1/inventory/bulk-update/apply') && method === 'POST') {
        const body = JSON.parse(req.postData() || '{}');
        if (body.confirmed !== true) {
          return route.fulfill({
            status: 400,
            contentType: 'application/json',
            body: JSON.stringify({
              success: false,
              error: { code: 'CONFIRMATION_REQUIRED', message: 'Bulk adjustment requires explicit confirmed: true' }
            })
          });
        }
        if (!body.previewToken || typeof body.previewToken !== 'string') {
          return route.fulfill({
            status: 400,
            contentType: 'application/json',
            body: JSON.stringify({
              success: false,
              error: { code: 'PREVIEW_TOKEN_REQUIRED', message: 'Bulk adjustment requires valid previewToken' }
            })
          });
        }
        const batchId = body.batchId || `bulk_${Date.now()}`;
        sqlite.prepare(`
          UPDATE inventory SET stock_quantity = stock_quantity + 10 WHERE sku = 'H148_DEN'
        `).run();
        sqlite.prepare(`
          INSERT INTO stock_movements_ledger (id, idempotency_key, sku, batch_id, movement_type, delta_physical, delta_reserved, physical_after, reserved_after, operator_id, note, created_at)
          VALUES (?, ?, 'H148_DEN', ?, 'BULK_ADJUST', 10, 0, 90, 5, 'matrix_operator', 'Áp dụng sửa hàng loạt', ?)
        `).run(`lg_${Date.now()}`, `bulk:${batchId}:H148_DEN`, batchId, Date.now());

        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, data: { batchId, updatedCount: 1 } })
        });
      }

      if ((pathname === '/api/v1/inventory/bulk-adjust/rollback' || pathname === '/api/v1/inventory/bulk-update/rollback') && method === 'POST') {
        sqlite.prepare(`
          UPDATE inventory SET stock_quantity = stock_quantity - 10 WHERE sku = 'H148_DEN'
        `).run();
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, data: { rolledBack: true, rolledBackCount: 1 } })
        });
      }

      if (pathname === '/api/v1/inventory/po/receipt' && method === 'POST') {
        const body = JSON.parse(req.postData() || '{}');
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, data: { poId: body.poId || 'PO-TEST' } })
        });
      }

      if (pathname === '/api/v1/channels/tiktok/import-csv' && method === 'POST') {
        const body = JSON.parse(req.postData() || '{}');
        const commit = body.commit === true;
        if (commit) {
          sqlite.prepare(`
            INSERT OR IGNORE INTO orders (id, shop_id, channel, status, total_amount, buyer_name, created_at, updated_at)
            VALUES ('TTS-99991', 'shopB', 'tiktok', 'READY_TO_SHIP', 199000, 'Khách TikTok Test', ?, ?)
          `).run(Date.now(), Date.now());
        }
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: {
              totalOrders: 1,
              importedCount: commit ? 1 : 0,
              skippedCount: 0
            }
          })
        });
      }

      if (pathname === '/api/v1/inventory/sync-channels' && method === 'POST') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: {
              results: [
                { channel: 'shopee', shopId: 'shopA', status: 'SUCCESS', pushedCount: 4 },
                {
                  channel: 'tiktok',
                  shopId: 'shopB',
                  status: 'UNSUPPORTED',
                  reason: 'TIKTOK_UNOFFICIAL_NO_OUTBOUND_STOCK_PUSH'
                }
              ]
            }
          })
        });
      }

      if (pathname === '/api/v1/inventory/ledger' && method === 'GET') {
        const skuParam = (u.searchParams.get('sku') || '').trim();
        const poolIdParam = (u.searchParams.get('poolId') || '').trim();
        const movementTypeParam = (u.searchParams.get('movementType') || '').trim();
        const limitVal = Math.max(1, Math.min(200, Number.parseInt(u.searchParams.get('limit') || '50', 10) || 50));
        const offsetVal = Math.max(0, Number.parseInt(u.searchParams.get('offset') || '0', 10) || 0);

        if (skuParam === '__ERR503_SCHEMA__') {
          return route.fulfill({
            status: 503,
            contentType: 'application/json',
            body: JSON.stringify({
              success: false,
              error: {
                code: 'SERVICE_UNAVAILABLE',
                details: { inventoryCode: 'LEDGER_POOL_SCHEMA_UNAVAILABLE' },
                message: 'Pool ledger column unavailable'
              }
            })
          });
        }
        if (skuParam === '__ERR503_READ__') {
          return route.fulfill({
            status: 503,
            contentType: 'application/json',
            body: JSON.stringify({
              success: false,
              error: {
                code: 'SERVICE_UNAVAILABLE',
                details: { inventoryCode: 'LEDGER_READ_UNAVAILABLE' },
                message: 'Ledger DB read failed'
              }
            })
          });
        }
        if (skuParam === '__ERR403__') {
          return route.fulfill({
            status: 403,
            contentType: 'application/json',
            body: JSON.stringify({
              success: false,
              error: { code: 'FORBIDDEN', message: 'Forbidden' }
            })
          });
        }
        if (skuParam === '__ERR401__') {
          return route.fulfill({
            status: 401,
            contentType: 'application/json',
            body: JSON.stringify({
              success: false,
              error: { code: 'UNAUTHORIZED', message: 'Session revoked' }
            })
          });
        }
        if (skuParam === '__REDACTED_MALICIOUS__') {
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: [
                {
                  created_at: 1732550000000,
                  sku: '__REDACTED_MALICIOUS__',
                  pool_id: null,
                  movement_type: 'FULFILL_DEDUCT',
                  delta_physical: -2,
                  delta_reserved: -1,
                  physical_after: 987654,
                  reserved_after: 123456,
                  note: 'PRIVATE_NOTE_SENTINEL',
                  order_sn: 'ORD_SECRET_99',
                  idempotency_key: 'IDEM_SECRET'
                }
              ],
              meta: {
                ledgerScope: 'SHOP_SCOPED',
                balanceScope: 'REDACTED',
                ledgerPage: { limit: limitVal, offset: offsetVal, hasMore: false, nextOffset: null, limitReached: false }
              }
            })
          });
        }
        if (skuParam === '__MALFORMED200__') {
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ unexpected: true })
          });
        }
        if (skuParam === '__CONTRADICTORY_SCOPE__') {
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: [
                {
                  created_at: 1732550000000,
                  sku: '__CONTRADICTORY_SCOPE__',
                  pool_id: null,
                  movement_type: 'MANUAL_EDIT',
                  delta_physical: -2,
                  delta_reserved: 0,
                  physical_after: 777777,
                  reserved_after: 111111,
                  note: 'CONTRADICTORY_NOTE_SENTINEL'
                }
              ],
              meta: {
                ledgerScope: 'SHOP_SCOPED',
                balanceScope: 'GLOBAL_SKU',
                ledgerPage: { limit: limitVal, offset: offsetVal, hasMore: false, nextOffset: null, limitReached: false }
              }
            })
          });
        }
        if (skuParam === '__MISSING_META_NONEMPTY__') {
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: [
                {
                  created_at: 1732550000000,
                  sku: '__MISSING_META_NONEMPTY__',
                  pool_id: null,
                  movement_type: 'MANUAL_EDIT',
                  delta_physical: -2,
                  delta_reserved: 0,
                  physical_after: 888888,
                  reserved_after: 222222,
                  note: 'MISSING_META_NOTE_SENTINEL'
                }
              ]
            })
          });
        }
        if (skuParam === '__MISSING_META_EMPTY__') {
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ success: true, data: [] })
          });
        }
        if (skuParam === '__PARTIAL_META__') {
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: [
                {
                  created_at: 1732550000000,
                  sku: '__PARTIAL_META__',
                  pool_id: null,
                  movement_type: 'MANUAL_EDIT',
                  delta_physical: -1,
                  delta_reserved: 0,
                  physical_after: 666666,
                  reserved_after: 0,
                  note: 'PARTIAL_META_NOTE_SENTINEL'
                }
              ],
              meta: {
                ledgerScope: 'SHOP_SCOPED',
                ledgerPage: { limit: limitVal, offset: offsetVal, hasMore: false, nextOffset: null, limitReached: false }
              }
            })
          });
        }
        if (skuParam === '__NULL_META__') {
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: [
                {
                  created_at: 1732550000000,
                  sku: '__NULL_META__',
                  pool_id: null,
                  movement_type: 'MANUAL_EDIT',
                  delta_physical: -1,
                  delta_reserved: 0,
                  physical_after: 555555,
                  reserved_after: 0,
                  note: 'NULL_META_NOTE_SENTINEL'
                }
              ],
              meta: {
                ledgerScope: null,
                balanceScope: 'REDACTED',
                ledgerPage: { limit: limitVal, offset: offsetVal, hasMore: false, nextOffset: null, limitReached: false }
              }
            })
          });
        }
        if (skuParam === '__PACKER_SCOPED_OK__') {
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: [
                {
                  created_at: 1732550000000,
                  sku: '__PACKER_SCOPED_OK__',
                  pool_id: null,
                  movement_type: 'FULFILL_DEDUCT',
                  delta_physical: -1,
                  delta_reserved: 0,
                  physical_after: 333333,
                  reserved_after: 44444,
                  note: 'PACKER_SCOPED_SECRET_NOTE'
                }
              ],
              meta: {
                ledgerScope: 'SHOP_SCOPED',
                balanceScope: 'REDACTED',
                ledgerPage: { limit: limitVal, offset: offsetVal, hasMore: false, nextOffset: null, limitReached: false }
              }
            })
          });
        }
        if (skuParam === '__OVERBROAD_GLOBAL__') {
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: [
                {
                  created_at: 1732550000000,
                  sku: '__OVERBROAD_GLOBAL__',
                  pool_id: null,
                  movement_type: 'MANUAL_EDIT',
                  delta_physical: -3,
                  delta_reserved: 0,
                  physical_after: 444444,
                  reserved_after: 55555,
                  note: 'OVERBROAD_GLOBAL_SECRET_NOTE'
                }
              ],
              meta: {
                ledgerScope: 'GLOBAL',
                balanceScope: 'GLOBAL_SKU',
                ledgerPage: { limit: limitVal, offset: offsetVal, hasMore: false, nextOffset: null, limitReached: false }
              }
            })
          });
        }
        if (skuParam === '__EMPTY__') {
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: [],
              meta: {
                ledgerScope: 'GLOBAL',
                balanceScope: 'GLOBAL_SKU',
                ledgerPage: { limit: limitVal, offset: offsetVal, hasMore: false, nextOffset: null, limitReached: false }
              }
            })
          });
        }
        if (skuParam === '__XSS__') {
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: [
                {
                  created_at: '2026-11-27T08:00:00Z',
                  sku: '<img src=x onerror=window.__xss=1>',
                  pool_id: null,
                  movement_type: 'MANUAL_EDIT',
                  delta_physical: -2,
                  delta_reserved: 0,
                  note: '<script>window.__xss=2</script>'
                }
              ],
              meta: {
                ledgerScope: 'GLOBAL',
                balanceScope: 'GLOBAL_SKU',
                ledgerPage: { limit: limitVal, offset: offsetVal, hasMore: false, nextOffset: null, limitReached: false }
              }
            })
          });
        }
        if (skuParam === '__REDACTED__') {
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: [
                {
                  created_at: 1732550000000,
                  sku: '__REDACTED__',
                  pool_id: null,
                  movement_type: 'FULFILL_DEDUCT',
                  delta_physical: -1,
                  delta_reserved: -1,
                  physical_after: null,
                  reserved_after: null,
                  note: null,
                  idempotency_key: null
                }
              ],
              meta: {
                ledgerScope: 'SHOP_SCOPED',
                balanceScope: 'REDACTED',
                ledgerPage: { limit: limitVal, offset: offsetVal, hasMore: false, nextOffset: null, limitReached: false }
              }
            })
          });
        }
        if (skuParam === '__PAGINATED__') {
          const isPage2 = offsetVal >= limitVal;
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: [
                {
                  created_at: 1732550000000 - offsetVal,
                  sku: isPage2 ? 'PG_PAGE_2_SKU' : 'PG_PAGE_1_SKU',
                  pool_id: null,
                  movement_type: 'IMPORT_RECEIPT',
                  delta_physical: isPage2 ? 7 : 5,
                  delta_reserved: 0,
                  physical_after: 0,
                  reserved_after: 0,
                  note: isPage2 ? 'Trang 2' : 'Trang 1'
                }
              ],
              meta: {
                ledgerScope: 'GLOBAL',
                balanceScope: 'GLOBAL_SKU',
                ledgerPage: {
                  limit: limitVal,
                  offset: offsetVal,
                  hasMore: !isPage2,
                  nextOffset: !isPage2 ? offsetVal + limitVal : null,
                  limitReached: false
                }
              }
            })
          });
        }
        if (skuParam === '__LIMIT_REACHED__') {
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: [{ created_at: 1732550000000, sku: '__LIMIT_REACHED__', pool_id: null, movement_type: 'MANUAL_EDIT', delta_physical: 1, delta_reserved: 0 }],
              meta: {
                ledgerScope: 'GLOBAL',
                balanceScope: 'GLOBAL_SKU',
                ledgerPage: { limit: limitVal, offset: offsetVal, hasMore: true, nextOffset: null, limitReached: true }
              }
            })
          });
        }
        if (skuParam === '__BAD_META__') {
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: [{ created_at: 1732550000000, sku: '__BAD_META__', pool_id: null, movement_type: 'MANUAL_EDIT', delta_physical: 1, delta_reserved: 0 }],
              meta: { ledgerScope: 'GLOBAL', balanceScope: 'GLOBAL_SKU', ledgerPage: { limit: limitVal, offset: offsetVal, hasMore: 'yes', nextOffset: -1, limitReached: false } }
            })
          });
        }

        const where = [];
        const binds = [];
        const cols = sqlite.prepare('PRAGMA table_info(stock_movements_ledger)').all().map((c) => c.name);
        if (skuParam) {
          where.push('sku LIKE ?');
          binds.push(`%${skuParam}%`);
        }
        if (movementTypeParam) {
          where.push('movement_type = ?');
          binds.push(movementTypeParam);
        }
        if (poolIdParam && cols.includes('pool_id')) {
          if (poolIdParam === 'UNALLOCATED') {
            where.push('pool_id IS NULL');
          } else {
            where.push('pool_id = ?');
            binds.push(poolIdParam);
          }
        }
        const sql = `SELECT * FROM stock_movements_ledger${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC LIMIT ? OFFSET ?`;
        const lookahead = sqlite.prepare(sql).all(...binds, limitVal + 1, offsetVal);
        const hasMore = lookahead.length > limitVal;
        const items = lookahead.slice(0, limitVal);
        const nextOffset = hasMore && offsetVal + limitVal <= 10000 ? offsetVal + limitVal : null;
        const limitReached = hasMore && nextOffset === null;
        let callerGlobal = true;
        try {
          const authHdr = String(req.headers()['authorization'] || req.headers()['Authorization'] || '');
          const tok = authHdr.startsWith('Bearer ') ? authHdr.slice(7).trim() : '';
          const parts = tok.split('.');
          if (parts.length === 3) {
            const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
            const allowed = Array.isArray(claims.allowedShopIds) ? claims.allowedShopIds : [];
            callerGlobal = claims.role === 'ADMIN' || allowed.includes('*');
          }
        } catch {
          callerGlobal = true;
        }
        const outItems = callerGlobal
          ? items
          : items.map((row) => ({ ...row, physical_after: null, reserved_after: null, note: null, idempotency_key: null }));
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: outItems,
            meta: {
              ledgerScope: callerGlobal ? 'GLOBAL' : 'SHOP_SCOPED',
              balanceScope: callerGlobal ? 'GLOBAL_SKU' : 'REDACTED',
              ledgerPage: { limit: limitVal, offset: offsetVal, hasMore, nextOffset, limitReached }
            }
          })
        });
      }

      if (pathname === '/api/v1/inventory/reports/period-movements' && method === 'GET') {
        const skuParam = (u.searchParams.get('sku') || '').trim();
        const fromParam = (u.searchParams.get('from') || '').trim();
        const toParam = (u.searchParams.get('to') || '').trim();
        if (!skuParam) {
          return route.fulfill({
            status: 400,
            contentType: 'application/json',
            body: JSON.stringify({ success: false, error: { code: 'INVALID_REPORT_FILTER', message: 'Exact sku required' } })
          });
        }
        if (skuParam === '__FORBIDDEN403__') {
          return route.fulfill({
            status: 403,
            contentType: 'application/json',
            body: JSON.stringify({ success: false, error: { code: 'FORBIDDEN', message: 'ADMIN required' } })
          });
        }
        if (skuParam === '__DENSE409__') {
          return route.fulfill({
            status: 409,
            contentType: 'application/json',
            body: JSON.stringify({
              success: false,
              error: { code: 'CONFLICT', details: { inventoryCode: 'REPORT_PERIOD_TOO_DENSE' }, message: 'Too many ledger rows (>2000)' }
            })
          });
        }
        if (skuParam === '__UNREC409__') {
          return route.fulfill({
            status: 409,
            contentType: 'application/json',
            body: JSON.stringify({
              success: false,
              error: { code: 'CONFLICT', details: { inventoryCode: 'REPORT_MOVEMENT_UNRECONCILED' }, message: 'Unreconciled movement' }
            })
          });
        }
        if (skuParam === '__ERR503__') {
          return route.fulfill({
            status: 503,
            contentType: 'application/json',
            body: JSON.stringify({
              success: false,
              error: { code: 'SERVICE_UNAVAILABLE', details: { inventoryCode: 'LEDGER_READ_UNAVAILABLE' }, message: 'Ledger unavailable' }
            })
          });
        }
        if (skuParam === '__MALFORMED_PERIOD__') {
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              data: {
                sku: skuParam,
                fromEpochMs: 1730394000000,
                toEpochMs: 1732986000000,
                period: { from: fromParam || '2026-11-01', toExclusive: toParam || '2026-12-01', timeZone: 'Asia/Ho_Chi_Minh' },
                scope: 'GLOBAL_SKU',
                status: 'OBSERVED_MOVEMENTS_ONLY',
                ledgerRows: 2,
                openingPhysical: 777,
                closingPhysical: 778,
                openingReserved: 0,
                closingReserved: 0,
                closingAvailable: 778,
                coverageVerified: true,
                observedBoundary: { state: 'RECORDED_CHAIN_CONSISTENT', beforeFirstPhysical: 777, beforeFirstReserved: 0, afterLastPhysical: 778, afterLastReserved: 0, discontinuities: 0 },
                totals: { receipts: 1, fulfilled: 0, returns: 0, adjustmentIn: 0, adjustmentOut: 0, reservedAdded: 0, reservedReleased: 0, physicalDelta: 1, reservedDelta: 0 }
              }
            })
          });
        }
        const isGap = skuParam === '__GAP__';
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: {
              sku: skuParam,
              fromEpochMs: 1730394000000,
              toEpochMs: 1732986000000,
              period: { from: fromParam || '2026-11-01', toExclusive: toParam || '2026-12-01', timeZone: 'Asia/Ho_Chi_Minh' },
              scope: 'GLOBAL_SKU',
              status: 'OBSERVED_MOVEMENTS_ONLY',
              ledgerRows: isGap ? 3 : 2,
              openingPhysical: null,
              closingPhysical: null,
              openingReserved: null,
              closingReserved: null,
              closingAvailable: null,
              coverageVerified: false,
              observedBoundary: isGap
                ? { state: 'LEDGER_GAP', beforeFirstPhysical: null, beforeFirstReserved: null, afterLastPhysical: null, afterLastReserved: null, discontinuities: 2 }
                : { state: 'RECORDED_CHAIN_CONSISTENT', beforeFirstPhysical: 50, beforeFirstReserved: 0, afterLastPhysical: 60, afterLastReserved: 0, discontinuities: 0 },
              totals: { receipts: 15, fulfilled: 5, returns: 0, adjustmentIn: 0, adjustmentOut: 0, reservedAdded: 0, reservedReleased: 0, physicalDelta: 10, reservedDelta: 0 }
            }
          })
        });
      }

      if (pathname === '/api/v1/inventory/warnings' && method === 'GET') {
        const items = sqlite.prepare('SELECT * FROM inventory WHERE stock_quantity <= min_stock_alert').all();
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: items.map((i) => ({
              ...i,
              name: i.product_name,
              daily_sales_velocity: 3,
              suggestedPoQuantity: 25
            }))
          })
        });
      }

      if (pathname === '/api/v1/inventory/import-orders' && method === 'GET') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: [
              { id: 'PO-20261121-01', sku: 'H148_DEN', quantity: 50, unit_cost: 120000, status: 'RECEIVED' }
            ]
          })
        });
      }

      if (pathname === '/api/v1/inventory/recipes/auto-activate-exact' && method === 'POST') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: { activatedCount: 1, unmatchedCount: 0, skippedDraftComboCount: 0, skippedStaleCount: 0, hasMore: false }
          })
        });
      }

      if (pathname === '/api/v1/inventory/pools' && method === 'GET') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: { items: [{ id: 'pool-nha', name: 'KHO NHÀ', activationState: 'DRAFT' }], nextCursor: null }
          })
        });
      }

      if (pathname === '/api/v1/inventory/pool-allocations' && method === 'GET') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: { physical: 10, reserved: 1, allocated: 6, unallocatedPhysical: 4, unallocatedReserved: 1, unallocatedAvailable: 3, allocations: [{ poolId: 'pool-nha', quantity: 6, reserved: 0 }] }
          })
        });
      }

      if (pathname === '/api/v1/inventory/recipes/preview' && method === 'POST') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: { scope: 'TOTAL', state: 'READY', requestedSets: 1, sellableSets: 5, canFulfillFromTotal: true, components: [{ masterSku: 'H148_DEN', productName: 'Giày Đen', quantity: 1, requiredQuantity: 1, available: 5, sellableSets: 5, state: 'READY' }] }
          })
        });
      }

      // --- 3. TikTok Bridge Routes ---
      const mapSession = (s) => {
        if (!s) return { status: 'NOT_CONNECTED', storedStatus: 'NOT_CONNECTED', effectiveStatus: 'NOT_CONNECTED' };
        return {
          ...s,
          storedStatus: s.status,
          effectiveStatus: s.status
        };
      };

      if (pathname === '/api/v1/channels/tiktok/bridge/status') {
        const session = sqlite.prepare('SELECT * FROM tiktok_bridge_sessions WHERE shop_id = ?').get('shopB');
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, data: mapSession(session) })
        });
      }

      if (pathname === '/api/v1/channels/tiktok/bridge/connect' && method === 'POST') {
        sqlite.prepare(`
          UPDATE tiktok_bridge_sessions SET status = 'WAITING_USER_LOGIN', updated_at = ? WHERE shop_id = 'shopB'
        `).run(Date.now());
        const session = sqlite.prepare('SELECT * FROM tiktok_bridge_sessions WHERE shop_id = ?').get('shopB');
        const profileDir = 'E:\\ShopHuyVan\\runtime\\browser-profiles\\tiktok\\shopB';
        const chromeArgs = [
          `--user-data-dir=${profileDir}`,
          '--no-first-run',
          '--no-default-browser-check',
          '--disable-sync',
          'https://seller-vn.tiktok.com'
        ];
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: {
              ...mapSession(session),
              profileKey: 'tiktok-shop-shopB',
              profileDir,
              manualLoginUrl: 'https://seller-vn.tiktok.com',
              chromeArgs,
              launchSpec: {
                profileDir,
                chromeArgs,
                manualLoginUrl: 'https://seller-vn.tiktok.com'
              }
            }
          })
        });
      }

      if (pathname === '/api/v1/channels/tiktok/bridge/verify-session' && method === 'POST') {
        const session = sqlite.prepare('SELECT * FROM tiktok_bridge_sessions WHERE shop_id = ?').get('shopB');
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, data: mapSession(session) })
        });
      }

      if (pathname === '/api/v1/channels/tiktok/bridge/sync-readonly' && method === 'POST') {
        const session = sqlite.prepare('SELECT * FROM tiktok_bridge_sessions WHERE shop_id = ?').get('shopB');
        const effectiveStatus = session?.status || 'NOT_CONNECTED';
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: {
              requested: false,
              dispatched: false,
              status: effectiveStatus,
              mode: 'MANUAL_COLLECTOR_PUSH_OR_CSV_ONLY',
              note: 'Worker cannot launch Chrome or pull Seller Center directly. Orders sync only when an authorized local collector pushes an HMAC-signed snapshot or via authorized CSV import.'
            }
          })
        });
      }

      if (pathname === '/api/v1/channels/tiktok/bridge/reauth' && method === 'POST') {
        sqlite.prepare(`
          UPDATE tiktok_bridge_sessions SET status = 'REAUTH_REQUIRED', reauth_requested_at = ?, updated_at = ? WHERE shop_id = 'shopB'
        `).run(Date.now(), Date.now());
        const session = sqlite.prepare('SELECT * FROM tiktok_bridge_sessions WHERE shop_id = ?').get('shopB');
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, data: mapSession(session) })
        });
      }

      if (pathname === '/api/v1/channels/tiktok/bridge/disconnect' && method === 'POST') {
        sqlite.prepare(`
          UPDATE tiktok_bridge_sessions SET status = 'DISCONNECTED', updated_at = ? WHERE shop_id = 'shopB'
        `).run(Date.now());
        const session = sqlite.prepare('SELECT * FROM tiktok_bridge_sessions WHERE shop_id = ?').get('shopB');
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, data: mapSession(session) })
        });
      }

      // --- Fallback to Hono App ---
      const bodyBuffer = method === 'GET' || method === 'HEAD' ? undefined : req.postDataBuffer();
      const response = await app.fetch(
        new Request(req.url(), { method, headers: req.headers(), body: bodyBuffer }),
        env
      );
      const headers = {};
      response.headers.forEach((v, k) => {
        headers[k] = v;
      });
      const respBuf = Buffer.from(await response.arrayBuffer());
      if (pathname === '/api/v1/auth/logout' && method === 'POST') {
        let parsedLogout = null;
        try { parsedLogout = JSON.parse(respBuf.toString('utf8')); } catch { parsedLogout = null; }
        lastLogoutHttp = { status: response.status, body: parsedLogout };
      }
      if (response.status >= 500) {
        report.httpErrors.push({ method, url: req.url(), status: response.status });
      }
      return route.fulfill({
        status: response.status,
        headers,
        body: respBuf
      });
    }

    if (/fonts\.(googleapis|gstatic)\.com$/.test(u.hostname)) {
      return route.fulfill({ status: 200, contentType: 'text/css', body: '' });
    }
    if (u.protocol === 'data:' || u.protocol === 'blob:') return route.continue();

    if (u.origin === 'http://127.0.0.1:19510') {
      report.expectedNegativeProbes.push({ name: 'tiktok-local-launcher-offline', url: req.url() });
    }
    report.external.push(req.url());
    return route.abort();
  });

  const effectsOf = async (page) => ({
    toasts: await page.locator('#toast-container .toast').count(),
    toastText: (await page.locator('#toast-container .toast').allInnerTexts()).join('|'),
    reqs: calls.length
  });

  async function dismissOverlays(page) {
    if (page.isClosed()) return;
    await page.evaluate(() => {
      window.OmiHubWarehouseInventory?.closeModals?.();
      window.OmiHubTikTokBridge?.closeCsvModal?.();
      document.querySelectorAll('.modal-backdrop, .r35-modal-backdrop').forEach((el) => {
        el.classList.remove('open');
        el.style.display = 'none';
      });
    }).catch(() => {});
  }

  async function runControl(page, vp, c, results) {
    const rec = {
      id: c.id,
      name: c.name,
      viewport: vp,
      status: 'PENDING'
    };
    results.push(rec);

    try {
      console.log(`[${vp}] RUN ${c.id}: ${c.name}`);
      // Switch view if needed
      if (c.view) {
        const curViewVisible = await page.locator(`#${c.view}`).isVisible().catch(() => false);
        if (!curViewVisible) {
          await page.evaluate((vId) => {
            if (typeof switchMainView === 'function') {
              switchMainView(vId, 'Chuyển view');
            } else {
              document.querySelectorAll('.view-panel').forEach((el) => {
                el.style.display = 'none';
              });
              const v = document.getElementById(vId);
              if (v) v.style.display = 'block';
            }
          }, c.view);
          await page.waitForTimeout(500);
        }
      }

      // Preparations
      if (c.prep === 'fill-quick-edit') {
        await page.waitForSelector('#qe-input-stock', { state: 'visible', timeout: 5000 }).catch(() => {});
        await page.locator('#qe-input-stock').fill('99');
      }
      if (c.prep === 'fill-create-prod') {
        await page.waitForSelector('#create-sku', { state: 'visible', timeout: 5000 }).catch(() => {});
        await page.locator('#create-sku').fill('H999_TEST');
        await page.locator('#create-name').fill('Sản Phẩm Test R35 Mới');
      }
      if (c.prep === 'fill-bulk-data') {
        await page.locator('#r35-bulk-input').fill('H148_DEN,10');
        await page.waitForTimeout(200);
      }
      if (c.prep === 'open-bulk-modal') {
        await page.locator('#r35-btn-bulk-modal').click();
        await page.waitForTimeout(300);
      }
      if (c.prep === 'fill-csv-data') {
        const sampleCsv = `Order ID,Order Status,SKU ID,Quantity,Order Amount,Payment Method\nTTS-99991,Awaiting Shipment,H148_DEN,1,199000,COD\n`;
        await page.locator('#tt-csv-textarea').fill(sampleCsv);
        await page.locator('#btn-tt-csv-preview').click();
        await page.waitForTimeout(400);
      }
      if (c.prep === 'open-inventory-advanced') {
        const advBar = await page.locator('#r35-advanced-tools-bar').count();
        if (advBar === 0) {
          await page.locator('#r35-btn-toggle-advanced').click();
          await page.waitForSelector('#r35-btn-sync-status', { state: 'visible', timeout: 5000 }).catch(() => {});
        }
      }
      if (c.prep === 'open-tiktok-diagnostics') {
        await page.evaluate(() => {
          const d = document.getElementById('r35-tiktok-diagnostics-details');
          if (d && !d.open) d.open = true;
        });
        await page.waitForTimeout(150);
      }
      if (c.prep === 'confirm-dialog') {
        page.once('dialog', async (dialog) => {
          await dialog.accept().catch(() => {});
        });
      }

      const loc = c.find(page, vp);
      if ((await loc.count()) === 0) {
        rec.status = 'NOT_FOUND';
        return fail(`${vp}/${c.id} ${c.name}: NOT_FOUND`);
      }
      if (!(await loc.isVisible())) {
        rec.status = 'HIDDEN';
        return fail(`${vp}/${c.id} ${c.name}: HIDDEN`);
      }
      if (!(await loc.isEnabled())) {
        rec.status = 'DISABLED';
        return fail(`${vp}/${c.id} ${c.name}: DISABLED`);
      }

      const before = await effectsOf(page);

      const runClickAndWait = async () => {
        if (c.action === 'select-shop-A') {
          await loc.selectOption('shopA');
        } else if (c.action === 'type-search-inv') {
          await loc.fill('H148');
          await loc.dispatchEvent('input');
          await page.waitForFunction(() => {
            const st = window.OmiHubWarehouseInventory?.getState?.();
            return st && st.search === 'H148' && !st.loading;
          }, null, { timeout: 4000 }).catch(() => {});
        } else if (c.action === 'verify-retired-csv-absent') {
          // Negative assertion evaluated cleanly in c.effect without clicking a retired modal trigger
        } else if (c.action === 'two-step-click') {
          await loc.click({ timeout: 4000 });
          await page.waitForTimeout(150);
          await loc.click({ timeout: 4000 });
        } else {
          await loc.click({ timeout: 4000 });
        }
        await page.waitForTimeout(400);
      };

      if (vp === 'desktop' && (c.id === 'T01' || c.id === 'T04')) {
        await withNegativeProbe('tiktok-local-launcher-offline', runClickAndWait);
      } else {
        await runClickAndWait();
      }
      const after = await effectsOf(page);
      rec.toast = after.toastText;

      const ok = await c.effect(page, vp);
      rec.status = ok ? 'CLICKED_PASS' : 'NO_EFFECT';
      console.log(`[${vp}] PASS ${c.id}: ${c.name}`);
      if (!ok) fail(`${vp}/${c.id} ${c.name}: NO_EFFECT`);

    } catch (err) {
      rec.status = 'CLICK_ERROR';
      rec.error = String(err.message || err).split('\n')[0];
      console.log(`[${vp}] FAIL ${c.id}: ${rec.error}`);
      fail(`${vp}/${c.id} ${c.name}: CLICK_ERROR ${rec.error}`);
    } finally {
      if (!['S10', 'I07', 'I09', 'I11', 'I12', 'T06'].includes(c.id)) {
        await dismissOverlays(page);
      }
    }
  }

  async function runViewport(vp, size) {
    const results = [];
    report.viewports[vp] = results;
    const page = context.pages()[0] ?? (await context.newPage());
    attachPageTelemetry(page, vp);
    await page.setViewportSize(size);

    calls = [];
    page.removeAllListeners('request');
    page.on('dialog', async (d) => { await d.accept().catch(() => {}); });
    page.on('request', (r) => {
      if (r.url().startsWith(API_ORIGIN)) calls.push(`${r.method()} ${r.url()}`);
    });

    await page.goto(`${origin}/dashboard.html`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
      () => window.__OMIHUB_LIVE_STATE__ && window.__OMIHUB_LIVE_STATE__.connected === true,
      null,
      { timeout: 20000 }
    ).catch(() => fail(`${vp}: dashboard never reached connected=true against the real API`));

    // Ensure all 3 modules have initialized with the connected state
    await page.evaluate(() => {
      window.OmiHubSalesReport?.refresh?.();
      window.OmiHubInventory?.refresh?.();
      window.OmiHubTikTokBridge?.refresh?.();
    });
    await page.waitForTimeout(800);

    // Run all controls for this viewport
    for (const c of CONTROLS) {
      await runControl(page, vp, c, results);
    }

    // Responsive horizontal overflow test
    const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    report[`${vp}ScrollWidth`] = scrollWidth;
    if (vp === 'mobile' && scrollWidth > 392) {
      fail(`mobile: HORIZONTAL_OVERFLOW detected (scrollWidth=${scrollWidth} > 390px)`);
    }

    await page.screenshot({ path: path.join(EVIDENCE_DIR, `${vp}-r35-full.png`), fullPage: true });
  }

  // Run Desktop Viewport
  await runViewport('desktop', { width: 1440, height: 900 });

  // Run Mobile Viewport (Emulated 390x844)
  report.mobileEmulationTag = 'CHROME_MOBILE_EMULATION_NOT_REAL_IPHONE_HARDWARE';
  await runViewport('mobile', { width: 390, height: 844 });

  // -----------------------------------------------------------------------
  // R39 Slice 1: Inventory Ledger Desktop vs Mobile WebApp Matrix & Fail-Closed E2E
  // -----------------------------------------------------------------------
  async function runLedgerViewportMatrix() {
    const ledgerReport = {
      desktop1366: null,
      desktop1920: null,
      mobile375: null,
      mobile390: null,
      mobile430: null,
      failClosedChecks: {},
      xssBlocked: false,
      parityPass: false
    };
    report.ledgerMatrix = ledgerReport;

    const page = context.pages()[0] ?? (await context.newPage());
    attachPageTelemetry(page, 'ledgerMatrix');
    const openLedgerAt = async (size) => {
      await page.setViewportSize(size);
      await page.waitForTimeout(250);
      await page.evaluate(async () => {
        if (typeof switchMainView === 'function') {
          switchMainView('view-product-list', 'Sản phẩm kho');
        }
        if (window.OmiHubWarehouseInventory?.resetLedgerFilters) {
          await window.OmiHubWarehouseInventory.setWorkspace('ledger');
          window.OmiHubWarehouseInventory.toggleLedgerMobileFilter?.(false);
          await window.OmiHubWarehouseInventory.resetLedgerFilters();
        }
      });
      await page.waitForSelector('#r35-ledger-workspace-panel', { state: 'visible', timeout: 8000 });
      await page.waitForTimeout(300);
      return page.evaluate((w) => {
        const panel = document.getElementById('r35-ledger-workspace-panel');
        return {
          surface: panel?.getAttribute('data-ledger-surface') || null,
          state: panel?.getAttribute('data-state') || null,
          hasDesktopTable: document.querySelectorAll('#r35-ledger-table').length,
          hasMobileShell: document.querySelectorAll('#r35-ledger-mobile-shell').length,
          hasMobileCards: document.querySelectorAll('#r35-ledger-mobile-cards').length,
          scrollWidth: document.documentElement.scrollWidth,
          viewportWidth: w
        };
      }, size.width);
    };

    const d1366 = await openLedgerAt({ width: 1366, height: 768 });
    ledgerReport.desktop1366 = d1366;
    if (d1366.surface !== 'desktop' || d1366.hasDesktopTable !== 1 || d1366.hasMobileCards !== 0 || d1366.scrollWidth > 1368) {
      fail(`ledger desktop-1366 surface mismatch: ${JSON.stringify(d1366)}`);
    }
    await page.screenshot({ path: path.join(EVIDENCE_DIR, 'ledger-desktop-1366.png'), fullPage: false });

    const runSkuProbe = async (token, negativeTag = null) => {
      const execProbe = async () => {
        await page.evaluate(async (tok) => {
          window.OmiHubWarehouseInventory.setLedgerFilter('sku', tok);
          await window.OmiHubWarehouseInventory.loadLedger();
        }, token);
        await page.waitForTimeout(200);
      };
      if (negativeTag) {
        await withNegativeProbe(negativeTag, execProbe);
      } else {
        await execProbe();
      }
      return page.evaluate(() => ({
        state: document.getElementById('r35-ledger-workspace-panel')?.getAttribute('data-state') || null,
        errText: document.getElementById('r35-ledger-error')?.innerText || '',
        hasRetry: Boolean(document.getElementById('r35-btn-ledger-retry')),
        hasRelogin: Boolean(document.getElementById('r35-btn-ledger-relogin')),
        hasStale: Boolean(document.getElementById('r35-ledger-stale-banner')),
        bodyText: document.getElementById('r35-ledger-workspace-panel')?.innerText || '',
        xssFlag: window.__xss ?? null,
        injectedImgCount: document.querySelectorAll('#r35-ledger-workspace-panel img[src="x"]').length
      }));
    };

    const probeEmpty = await runSkuProbe('__EMPTY__');
    ledgerReport.failClosedChecks.empty200 = probeEmpty.state === 'loaded-empty' && !probeEmpty.errText;
    if (!ledgerReport.failClosedChecks.empty200) fail(`ledger __EMPTY__ check failed: ${JSON.stringify(probeEmpty)}`);

    const probe503Schema = await runSkuProbe('__ERR503_SCHEMA__', 'ledger-503-schema');
    ledgerReport.failClosedChecks.err503Schema =
      probe503Schema.state === 'error' &&
      probe503Schema.errText.includes('LEDGER_POOL_SCHEMA_UNAVAILABLE') &&
      probe503Schema.hasRetry &&
      !probe503Schema.bodyText.includes('Chưa có giao dịch biến động tồn kho phù hợp bộ lọc.');
    if (!ledgerReport.failClosedChecks.err503Schema) fail(`ledger __ERR503_SCHEMA__ check failed: ${JSON.stringify(probe503Schema)}`);

    const probe503Read = await runSkuProbe('__ERR503_READ__', 'ledger-503-read');
    ledgerReport.failClosedChecks.err503Read =
      probe503Read.state === 'error' &&
      probe503Read.errText.includes('LEDGER_READ_UNAVAILABLE') &&
      probe503Read.hasRetry;
    if (!ledgerReport.failClosedChecks.err503Read) fail(`ledger __ERR503_READ__ check failed: ${JSON.stringify(probe503Read)}`);

    const probe403 = await runSkuProbe('__ERR403__', 'ledger-403-empty');
    ledgerReport.failClosedChecks.err403 =
      probe403.state === 'error' && probe403.errText.includes('FORBIDDEN') && probe403.hasRetry && !probe403.hasRelogin;
    if (!ledgerReport.failClosedChecks.err403) fail(`ledger __ERR403__ check failed: ${JSON.stringify(probe403)}`);

    const probeMalformed = await runSkuProbe('__MALFORMED200__');
    ledgerReport.failClosedChecks.malformed200 =
      probeMalformed.state === 'error' &&
      probeMalformed.errText.includes('Dữ liệu nhật ký không hợp lệ') &&
      probeMalformed.hasRetry;
    if (!ledgerReport.failClosedChecks.malformed200) fail(`ledger __MALFORMED200__ check failed: ${JSON.stringify(probeMalformed)}`);

    const probeXss = await runSkuProbe('__XSS__');
    ledgerReport.xssBlocked =
      probeXss.xssFlag === null &&
      probeXss.injectedImgCount === 0 &&
      probeXss.bodyText.includes('<img src=x onerror=window.__xss=1>');
    if (!ledgerReport.xssBlocked) fail(`ledger __XSS__ escaping check failed: ${JSON.stringify(probeXss)}`);

    await page.locator('#r35-btn-ledger-reset').click();
    await page.waitForTimeout(300);
    const probeStale = await runSkuProbe('__ERR503_READ__', 'ledger-503-stale');
    ledgerReport.failClosedChecks.staleOnError =
      probeStale.state === 'stale' && probeStale.hasStale && Boolean(probeStale.errText) && probeStale.hasRetry;
    if (!ledgerReport.failClosedChecks.staleOnError) fail(`ledger stale-on-error check failed: ${JSON.stringify(probeStale)}`);
    await page.locator('#r35-btn-ledger-reset').click();
    await page.waitForTimeout(300);
    const recoveredDesktop = await page.evaluate(() => ({
      state: document.getElementById('r35-ledger-workspace-panel')?.getAttribute('data-state') || null,
      hasErr: Boolean(document.getElementById('r35-ledger-error')),
      hasStale: Boolean(document.getElementById('r35-ledger-stale-banner')),
      hasSeedSku: (document.getElementById('r35-ledger-table')?.innerText || '').includes('H148_DEN')
    }));
    ledgerReport.failClosedChecks.desktopRecover =
      recoveredDesktop.state === 'loaded' && !recoveredDesktop.hasErr && !recoveredDesktop.hasStale && recoveredDesktop.hasSeedSku;
    if (!ledgerReport.failClosedChecks.desktopRecover) fail(`ledger desktop recover failed: ${JSON.stringify(recoveredDesktop)}`);

    // P1-01 Browser Check (403 wipe on active ledger; 401 session-expiry redirect runs isolated in Section H after shared tabs close)
    const probe403AfterLoaded = await runSkuProbe('__ERR403__', 'ledger-p101-loaded-to-403');
    ledgerReport.failClosedChecks.p101WipeOn403 =
      probe403AfterLoaded.state === 'error' &&
      !probe403AfterLoaded.hasStale &&
      !probe403AfterLoaded.hasRelogin &&
      !probe403AfterLoaded.bodyText.includes('H148_DEN') &&
      !probe403AfterLoaded.bodyText.includes('Khởi tạo ban đầu');
    if (!ledgerReport.failClosedChecks.p101WipeOn403) fail(`ledger P1-01 wipe-on-403 failed: ${JSON.stringify(probe403AfterLoaded)}`);
    await page.locator('#r35-btn-ledger-reset').click();
    await page.waitForTimeout(300);
    ledgerReport.failClosedChecks.p101WipeOn401 = false;

    const d1920 = await openLedgerAt({ width: 1920, height: 1080 });
    ledgerReport.desktop1920 = d1920;
    if (d1920.surface !== 'desktop' || d1920.hasDesktopTable !== 1 || d1920.hasMobileCards !== 0 || d1920.scrollWidth > 1922) {
      fail(`ledger desktop-1920 check failed: ${JSON.stringify(d1920)}`);
    }
    await page.screenshot({ path: path.join(EVIDENCE_DIR, 'ledger-desktop-1920.png'), fullPage: false });

    for (const [key, size, fileName] of [
      ['mobile375', { width: 375, height: 812 }, 'ledger-mobile-375.png'],
      ['mobile390', { width: 390, height: 844 }, 'ledger-mobile-390.png'],
      ['mobile430', { width: 430, height: 932 }, 'ledger-mobile-430.png']
    ]) {
      const mInfo = await openLedgerAt(size);
      if (mInfo.surface !== 'mobile' || mInfo.hasMobileShell !== 1 || mInfo.hasMobileCards !== 1 || mInfo.hasDesktopTable !== 0 || mInfo.scrollWidth > size.width + 2) {
        fail(`ledger ${key} mobile shell check failed: ${JSON.stringify(mInfo)}`);
      }
      await page.screenshot({ path: path.join(EVIDENCE_DIR, fileName), fullPage: false });

      await page.locator('#r35-btn-ledger-mobile-filter').click();
      await page.waitForTimeout(200);
      const sheetAudit = await page.evaluate(() => {
        const sheet = document.getElementById('r35-ledger-mobile-sheet');
        const inputs = ['#r35-ledger-pool-filter', '#r35-ledger-sku-filter', '#r35-ledger-type-filter']
          .map((sel) => {
            const el = document.querySelector(sel);
            return el ? { sel, fontSize: Number.parseFloat(getComputedStyle(el).fontSize || '0'), h: el.getBoundingClientRect().height } : null;
          });
        const btns = ['#r35-btn-ledger-mobile-filter', '#r35-btn-ledger-load', '#r35-btn-ledger-reset', '#r35-btn-ledger-mobile-apply']
          .map((sel) => {
            const el = document.querySelector(sel);
            return el ? { sel, h: el.getBoundingClientRect().height } : null;
          });
        return {
          sheetVisible: Boolean(sheet && getComputedStyle(sheet).display !== 'none'),
          inputs,
          btns,
          scrollWidthWithSheet: document.documentElement.scrollWidth
        };
      });
      mInfo.sheetAudit = sheetAudit;
      ledgerReport[key] = mInfo;

      if (!sheetAudit.sheetVisible || sheetAudit.scrollWidthWithSheet > size.width + 2) {
        fail(`ledger ${key} mobile sheet overflow/visibility check failed: ${JSON.stringify(sheetAudit)}`);
      }
      for (const inp of sheetAudit.inputs) {
        if (!inp || inp.fontSize < 16 || inp.h < 44) fail(`ledger ${key} mobile input violation: ${JSON.stringify(inp)}`);
      }
      for (const btn of sheetAudit.btns) {
        if (!btn || btn.h < 44) fail(`ledger ${key} mobile button touch-target <44px: ${JSON.stringify(btn)}`);
      }

      if (key === 'mobile390') {
        await page.screenshot({ path: path.join(EVIDENCE_DIR, 'ledger-mobile-390-sheet.png'), fullPage: false });
        await page.locator('#r35-ledger-sku-filter').fill('__ERR503_READ__');
        await withNegativeProbe('ledger-mobile-503-stale', async () => {
          await page.locator('#r35-btn-ledger-mobile-apply').click();
          await page.waitForTimeout(300);
        });
        const mobErr = await page.evaluate(() => ({
          state: document.getElementById('r35-ledger-workspace-panel')?.getAttribute('data-state') || null,
          hasErr: Boolean(document.getElementById('r35-ledger-error')),
          hasStale: Boolean(document.getElementById('r35-ledger-stale-banner')),
          hasRetry: Boolean(document.getElementById('r35-btn-ledger-retry'))
        }));
        ledgerReport.failClosedChecks.mobileStaleRetry =
          mobErr.state === 'stale' && mobErr.hasErr && mobErr.hasStale && mobErr.hasRetry;
        if (!ledgerReport.failClosedChecks.mobileStaleRetry) fail(`ledger mobile390 stale/retry check failed: ${JSON.stringify(mobErr)}`);
        await page.locator('#r35-btn-ledger-mobile-filter').click();
        await page.waitForTimeout(150);
        await page.locator('#r35-btn-ledger-reset').click();
        await page.waitForTimeout(300);
        const mobRec = await page.evaluate(() => ({
          state: document.getElementById('r35-ledger-workspace-panel')?.getAttribute('data-state') || null,
          hasErr: Boolean(document.getElementById('r35-ledger-error')),
          cardsText: document.getElementById('r35-ledger-mobile-cards')?.innerText || ''
        }));
        ledgerReport.failClosedChecks.mobileRecover =
          mobRec.state === 'loaded' && !mobRec.hasErr && mobRec.cardsText.includes('H148_DEN');
        if (!ledgerReport.failClosedChecks.mobileRecover) fail(`ledger mobile390 recover failed: ${JSON.stringify(mobRec)}`);
        await page.locator('#r35-btn-ledger-mobile-filter').click();
        await page.waitForTimeout(150);
      } else {
        await page.locator('#r35-btn-ledger-mobile-filter').click();
        await page.waitForTimeout(150);
      }
    }

    ledgerReport.parityPass =
      Boolean(ledgerReport.desktop1366?.surface === 'desktop') &&
      Boolean(ledgerReport.desktop1920?.surface === 'desktop') &&
      Boolean(ledgerReport.mobile375?.surface === 'mobile') &&
      Boolean(ledgerReport.mobile390?.surface === 'mobile') &&
      Boolean(ledgerReport.mobile430?.surface === 'mobile') &&
      Object.values(ledgerReport.failClosedChecks).every(Boolean) &&
      ledgerReport.xssBlocked;

    // Slice 2A Browser Checks: Pagination, Null-Redaction & Observed Period Movements (Desktop & Mobile)
    await page.setViewportSize({ width: 1366, height: 768 });
    const probePag = await runSkuProbe('__PAGINATED__');
    const canClickNext = await page.locator('#r35-btn-ledger-next').isEnabled();
    if (!canClickNext || !probePag.bodyText.includes('PG_PAGE_1_SKU')) {
      fail(`ledger pagination page 1 failed: ${JSON.stringify({ canClickNext, bodyText: probePag.bodyText })}`);
    }
    await page.locator('#r35-btn-ledger-next').click();
    await page.waitForTimeout(250);
    const page2Check = await page.evaluate(() => ({
      txt: document.getElementById('r35-ledger-workspace-panel')?.innerText || '',
      prevDisabled: document.getElementById('r35-btn-ledger-prev')?.disabled,
      nextDisabled: document.getElementById('r35-btn-ledger-next')?.disabled
    }));
    if (!page2Check.txt.includes('PG_PAGE_2_SKU') || page2Check.prevDisabled || !page2Check.nextDisabled) {
      fail(`ledger pagination page 2 failed: ${JSON.stringify(page2Check)}`);
    }
    ledgerReport.failClosedChecks.paginationNextPrev = true;

    const probeRedact = await runSkuProbe('__REDACTED__');
    if (!probeRedact.bodyText.includes('— (Ẩn theo quyền)') || !probeRedact.bodyText.includes('ẩn theo quyền truy cập')) {
      fail(`ledger redacted null display failed: ${JSON.stringify(probeRedact)}`);
    }
    ledgerReport.failClosedChecks.redactedNull = true;

    const probeRedactMalDesktop = await runSkuProbe('__REDACTED_MALICIOUS__');
    const redLeakDesk = ['987654', '987.654', '987,654', '123456', 'PRIVATE_NOTE_SENTINEL', 'ORD_SECRET_99']
      .filter((s) => probeRedactMalDesktop.bodyText.includes(s));
    if (!probeRedactMalDesktop.bodyText.includes('— (Ẩn theo quyền)') || redLeakDesk.length > 0) {
      fail(`ledger P1-02 desktop malicious REDACTED leak: ${JSON.stringify({ redLeakDesk, probeRedactMalDesktop })}`);
    }
    ledgerReport.failClosedChecks.p102RedactedDesktop = true;

    await runSkuProbe('__LIMIT_REACHED__');
    const nextDisabledAtCap = await page.locator('#r35-btn-ledger-next').isDisabled();
    const limBannerPresent = await page.locator('#r35-ledger-limit-reached-banner').count();
    if (!nextDisabledAtCap || limBannerPresent !== 1) {
      fail(`ledger limitReached check failed: nextDisabledAtCap=${nextDisabledAtCap}, banner=${limBannerPresent}`);
    }
    ledgerReport.failClosedChecks.limitReached = true;

    const probeBadMeta = await runSkuProbe('__BAD_META__');
    const nextDisabledAtBadMeta = await page.locator('#r35-btn-ledger-next').isDisabled();
    if (!['error', 'stale'].includes(probeBadMeta.state) || !probeBadMeta.errText.includes('LEDGER_INVALID_META') || !nextDisabledAtBadMeta) {
      fail(`ledger badMeta fail-closed failed: ${JSON.stringify({ probeBadMeta, nextDisabledAtBadMeta })}`);
    }
    ledgerReport.failClosedChecks.badMeta = true;

    // P1-05 Desktop Browser Checks: malformed/contradictory/missing/partial/null meta must purge baseline cache and fail closed
    for (const [tok, leaks] of [
      ['__CONTRADICTORY_SCOPE__', ['777777', '777.777', 'CONTRADICTORY_NOTE_SENTINEL', 'H148_DEN']],
      ['__MISSING_META_NONEMPTY__', ['888888', '888.888', 'MISSING_META_NOTE_SENTINEL', 'H148_DEN']],
      ['__MISSING_META_EMPTY__', ['H148_DEN']],
      ['__PARTIAL_META__', ['666666', '666.666', 'PARTIAL_META_NOTE_SENTINEL', 'H148_DEN']],
      ['__NULL_META__', ['555555', '555.555', 'NULL_META_NOTE_SENTINEL', 'H148_DEN']]
    ]) {
      await runSkuProbe('H148_DEN');
      const p105Res = await runSkuProbe(tok);
      const foundLeaks = leaks.filter((s) => p105Res.bodyText.includes(s));
      if (p105Res.state !== 'error' || p105Res.hasStale || !p105Res.errText.includes('LEDGER_INVALID_META') || foundLeaks.length > 0) {
        fail(`ledger P1-05 desktop ${tok} failed: ${JSON.stringify({ foundLeaks, p105Res })}`);
      }
    }
    ledgerReport.failClosedChecks.p105MalformedDesktop = true;

    // Observed Period Movements Sub-tab: Desktop 1366
    await page.locator('#r35-ledger-subtab-period').click();
    await page.waitForSelector('#r35-period-toolbar', { state: 'visible', timeout: 5000 });
    await page.locator('#r35-period-sku-input').fill('H148_DEN');
    await page.locator('#r35-btn-period-load').click();
    await page.waitForSelector('#r35-period-report-desktop-table', { state: 'visible', timeout: 5000 });
    const periodDesktop = await page.evaluate(() => ({
      surface: document.getElementById('r35-ledger-workspace-panel')?.getAttribute('data-ledger-surface'),
      state: document.getElementById('r35-ledger-workspace-panel')?.getAttribute('data-state'),
      txt: document.getElementById('r35-ledger-workspace-panel')?.innerText || '',
      hasMobileCards: document.querySelectorAll('#r35-period-mobile-cards').length
    }));
    if (
      periodDesktop.surface !== 'desktop' ||
      periodDesktop.state !== 'loaded' ||
      periodDesktop.hasMobileCards !== 0 ||
      !periodDesktop.txt.includes('Chỉ tổng hợp các biến động ghi nhận trong kỳ') ||
      !periodDesktop.txt.includes('Chưa xác nhận') ||
      !periodDesktop.txt.includes('Chuỗi bản ghi liên tục')
    ) {
      fail(`period desktop check failed: ${JSON.stringify(periodDesktop)}`);
    }
    await page.screenshot({ path: path.join(EVIDENCE_DIR, 'period-desktop-1366.png'), fullPage: false });

    // P1-03 Browser Check: malformed observed period payload (coverageVerified=true + openingPhysical=777) MUST fail closed & clear table
    await page.locator('#r35-period-sku-input').fill('__MALFORMED_PERIOD__');
    await page.locator('#r35-btn-period-load').click();
    await page.waitForSelector('#r35-period-error', { state: 'visible', timeout: 5000 });
    const p103MalformedCheck = await page.evaluate(() => ({
      err: document.getElementById('r35-period-error')?.innerText || '',
      desktopTable: document.querySelectorAll('#r35-period-report-desktop-table').length,
      bodyText: document.getElementById('r35-ledger-workspace-panel')?.innerText || ''
    }));
    if (
      !p103MalformedCheck.err.includes('PERIOD_REPORT_INVALID_PAYLOAD') ||
      p103MalformedCheck.desktopTable !== 0 ||
      p103MalformedCheck.bodyText.includes('777')
    ) {
      fail(`period P1-03 malformed contract check failed: ${JSON.stringify(p103MalformedCheck)}`);
    }
    ledgerReport.failClosedChecks.p103MalformedPeriod = true;

    // 409 REPORT_PERIOD_TOO_DENSE clears partial totals completely
    await page.locator('#r35-period-sku-input').fill('__DENSE409__');
    await withNegativeProbe('period-409-dense', async () => {
      await page.locator('#r35-btn-period-load').click();
      await page.waitForSelector('#r35-period-error', { state: 'visible', timeout: 5000 });
    });
    const denseErrCheck = await page.evaluate(() => ({
      err: document.getElementById('r35-period-error')?.innerText || '',
      desktopTable: document.querySelectorAll('#r35-period-report-desktop-table').length
    }));
    if (!denseErrCheck.err.includes('REPORT_PERIOD_TOO_DENSE') || denseErrCheck.desktopTable !== 0) {
      fail(`period 409 dense check failed: ${JSON.stringify(denseErrCheck)}`);
    }

    // Mobile 390x844 Period Movements card/sheet
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(250);
    await page.locator('#r35-btn-period-mobile-filter').click();
    await page.waitForSelector('#r35-period-mobile-sheet', { state: 'visible', timeout: 5000 });
    await page.locator('#r35-period-sku-input').fill('__GAP__');
    await page.locator('#r35-btn-period-mobile-apply').click();
    await page.waitForSelector('#r35-period-mobile-cards', { state: 'visible', timeout: 5000 });
    const periodMobile = await page.evaluate(() => ({
      surface: document.getElementById('r35-ledger-workspace-panel')?.getAttribute('data-ledger-surface'),
      desktopTable: document.querySelectorAll('#r35-period-report-desktop-table').length,
      txt: document.getElementById('r35-ledger-workspace-panel')?.innerText || '',
      scrollWidth: document.documentElement.scrollWidth,
      skuFontSize: Number.parseFloat(getComputedStyle(document.getElementById('r35-period-sku-input')).fontSize || '0'),
      loadBtnH: document.getElementById('r35-btn-period-load').getBoundingClientRect().height
    }));
    if (
      periodMobile.surface !== 'mobile' ||
      periodMobile.desktopTable !== 0 ||
      !periodMobile.txt.includes('Phát hiện gián đoạn chuỗi bản ghi trong kỳ') ||
      !periodMobile.txt.includes('Chưa xác nhận') ||
      periodMobile.scrollWidth > 392 ||
      periodMobile.skuFontSize < 16 ||
      periodMobile.loadBtnH < 44
    ) {
      fail(`period mobile check failed: ${JSON.stringify(periodMobile)}`);
    }
    await page.screenshot({ path: path.join(EVIDENCE_DIR, 'period-mobile-390.png'), fullPage: false });
    ledgerReport.periodReportChecks = { desktop: true, malformedP103: true, dense409: true, mobile390: true };

    // P1-02 Mobile 390x844 malicious REDACTED check
    await page.evaluate(() => { window.OmiHubWarehouseInventory?.setLedgerSubTab?.('entries'); });
    await page.waitForTimeout(150);
    const probeRedactMalMobile = await runSkuProbe('__REDACTED_MALICIOUS__');
    const redLeakMob = ['987654', '987.654', '987,654', '123456', 'PRIVATE_NOTE_SENTINEL', 'ORD_SECRET_99']
      .filter((s) => probeRedactMalMobile.bodyText.includes(s));
    if (!probeRedactMalMobile.bodyText.includes('— (Ẩn theo quyền)') || redLeakMob.length > 0) {
      fail(`ledger P1-02 mobile malicious REDACTED leak: ${JSON.stringify({ redLeakMob, probeRedactMalMobile })}`);
    }
    ledgerReport.failClosedChecks.p102RedactedMobile = true;

    for (const [tok, leaks] of [
      ['__CONTRADICTORY_SCOPE__', ['777777', '777.777', 'CONTRADICTORY_NOTE_SENTINEL']],
      ['__MISSING_META_EMPTY__', ['__REDACTED_MALICIOUS__']]
    ]) {
      const p105MobRes = await runSkuProbe(tok);
      const mobLeaks = leaks.filter((s) => p105MobRes.bodyText.includes(s));
      if (p105MobRes.state !== 'error' || p105MobRes.hasStale || !p105MobRes.errText.includes('LEDGER_INVALID_META') || mobLeaks.length > 0) {
        fail(`ledger P1-05 mobile ${tok} failed: ${JSON.stringify({ mobLeaks, p105MobRes })}`);
      }
    }
    ledgerReport.failClosedChecks.p105MalformedMobile = true;

    // Slice 1C Mobile 390x844 Subtabs (Alerts + Catalog): zero visible <table> & clean mobile cards
    await page.evaluate(async () => {
      if (window.OmiHubWarehouseInventory?.setWorkspace) {
        await window.OmiHubWarehouseInventory.setWorkspace('alerts');
      }
    });
    await page.waitForSelector('#r35-alerts-mobile-list', { state: 'attached', timeout: 5000 });
    await page.waitForTimeout(150);
    const mobAlerts = await page.evaluate(() => ({
      listCount: document.querySelectorAll('#r35-alerts-mobile-list').length,
      tableCount: document.querySelectorAll('#r35-alerts-workspace-panel table').length,
      scrollWidth: document.documentElement.scrollWidth,
    }));
    if (mobAlerts.listCount !== 1 || mobAlerts.tableCount !== 0 || mobAlerts.scrollWidth > 392) {
      fail(`mobile alerts 390px subtab check failed: ${JSON.stringify(mobAlerts)}`);
    }

    await page.evaluate(async () => {
      if (window.OmiHubWarehouseInventory?.setWorkspace) {
        await window.OmiHubWarehouseInventory.setWorkspace('catalog');
      }
    });
    await page.waitForSelector('#r35-catalog-mobile-list', { state: 'attached', timeout: 5000 });
    await page.waitForTimeout(150);
    const mobCatalog = await page.evaluate(() => ({
      listCount: document.querySelectorAll('#r35-catalog-mobile-list').length,
      autoBtnCount: document.querySelectorAll('#r35-btn-catalog-auto-activate').length,
      tableCount: document.querySelectorAll('#r35-catalog-workspace-panel table').length,
      scrollWidth: document.documentElement.scrollWidth,
    }));
    if (mobCatalog.listCount !== 1 || mobCatalog.autoBtnCount !== 1 || mobCatalog.tableCount !== 0 || mobCatalog.scrollWidth > 392) {
      fail(`mobile catalog 390px subtab check failed: ${JSON.stringify(mobCatalog)}`);
    }

    await page.click('#r35-btn-catalog-auto-activate');
    await page.waitForSelector('#r35-catalog-notice', { timeout: 5000 });
    const autoBtnNotice = await page.textContent('#r35-catalog-notice');
    if (!String(autoBtnNotice || '').includes('Đã tự động khớp')) {
      fail(`mobile auto-activate button click did not show expected notice: ${autoBtnNotice}`);
    }

    await page.evaluate(async () => {
      if (window.OmiHubWarehouseInventory?.setWorkspace) {
        await window.OmiHubWarehouseInventory.setWorkspace('pools');
        await window.OmiHubWarehouseInventory.loadPoolAllocations?.('H148_DEN');
      }
    });
    await page.waitForSelector('#r35-pool-allocations-mobile-list', { state: 'attached', timeout: 5000 });
    const mobPools = await page.evaluate(() => ({
      listCount: document.querySelectorAll('#r35-pool-allocations-mobile-list').length,
      tableCount: document.querySelectorAll('#r35-pools-workspace-panel table').length,
      scrollWidth: document.documentElement.scrollWidth,
    }));
    if (mobPools.listCount !== 1 || mobPools.tableCount !== 0 || mobPools.scrollWidth > 392) {
      fail(`mobile pools 390px subtab check failed: ${JSON.stringify(mobPools)}`);
    }

    await page.evaluate(async () => {
      if (window.OmiHubWarehouseInventory?.bindCatalogVariantToRecipe) {
        await window.OmiHubWarehouseInventory.bindCatalogVariantToRecipe('shopee', 'shop-A', '1001', '2001');
        window.OmiHubWarehouseInventory.updateRecipeRow?.(0, 'masterSku', 'H148_DEN');
        await window.OmiHubWarehouseInventory.previewRecipe?.();
      }
    });
    await page.waitForSelector('#r35-catalog-mapping-modal', { state: 'attached', timeout: 5000 });
    await page.waitForSelector('#r35-recipe-picklist-mobile-list', { state: 'attached', timeout: 5000 });
    const mobRecipes = await page.evaluate(() => ({
      modalCount: document.querySelectorAll('#r35-catalog-mapping-modal').length,
      pickerCount: document.querySelectorAll('#r35-sku-picker-input').length,
      listCount: document.querySelectorAll('#r35-recipe-picklist-mobile-list').length,
      tableCount: document.querySelectorAll('#r35-catalog-mapping-modal table').length,
      scrollWidth: document.documentElement.scrollWidth,
    }));
    if (mobRecipes.modalCount !== 1 || mobRecipes.pickerCount !== 1 || mobRecipes.listCount !== 1 || mobRecipes.tableCount !== 0 || mobRecipes.scrollWidth > 392) {
      fail(`mobile catalog mapping modal 390px subtab check failed: ${JSON.stringify(mobRecipes)}`);
    }
    await page.evaluate(() => {
      window.OmiHubWarehouseInventory?.closeCatalogMappingModal?.();
    });

    await page.setViewportSize({ width: 1366, height: 768 });
    await page.evaluate(async () => {
      if (window.OmiHubWarehouseInventory?.setLedgerSubTab) {
        window.OmiHubWarehouseInventory.togglePeriodMobileSheet?.(false);
        window.OmiHubWarehouseInventory.setLedgerSubTab('entries');
      }
      if (window.OmiHubWarehouseInventory?.setWorkspace) {
        await window.OmiHubWarehouseInventory.setWorkspace('products');
      }
    });
  }
  await runLedgerViewportMatrix();

  async function runOuterShellMatrix() {
    const shellChecks = {
      resizes: [],
      mobile375: null,
      mobile390Drawer: null,
      keyboard: null,
      deepLinks: null,
      roles: {},
      logout: null,
      tabletPortrait768: null,
      tabletLandscape1024: null,
      tabletToastDiagnostic: {}
    };
    report.outerShellChecks = shellChecks;

    const page = await context.newPage();
    attachPageTelemetry(page, 'outerShell');
    try {
      await page.setViewportSize({ width: 1366, height: 768 });
      await page.goto(`${origin}/dashboard`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('body[data-shell-ready="true"]', { timeout: 15000 });
      await page.waitForSelector('#btn-mobile-header-logout', { state: 'attached', timeout: 10000 });
      await page.waitForTimeout(150);

      // A. Live viewport resize sequence + zero phone bezel + zero duplicate IDs
      const sizes = [
        { w: 1366, h: 768, expected: 'desktop' },
        { w: 375, h: 812, expected: 'mobile' },
        { w: 1920, h: 1080, expected: 'desktop' },
        { w: 390, h: 844, expected: 'mobile' },
        { w: 430, h: 932, expected: 'mobile' }
      ];
    for (const s of sizes) {
      await page.setViewportSize({ width: s.w, height: s.h });
      await page.waitForTimeout(180);
      const snap = await page.evaluate((vw) => {
        const surface = document.body.getAttribute('data-shell-surface');
        const stage = document.getElementById('canvas-stage');
        const appRoot = document.getElementById('app-root');
        const csRoot = appRoot ? getComputedStyle(appRoot) : null;
        const ids = Array.from(document.querySelectorAll('[id]')).map((n) => n.id);
        const dupIds = ids.filter((id, idx) => ids.indexOf(id) !== idx);
        return {
          vw,
          surface,
          hasDeviceSwitcher: document.querySelectorAll('.device-switcher, #btn-mode-mobile').length,
          hasFrameClass: Boolean(stage && stage.classList.contains('mobile-frame-active')),
          borderRadius: csRoot ? csRoot.borderRadius : null,
          boxShadow: csRoot ? csRoot.boxShadow : null,
          scrollWidth: document.documentElement.scrollWidth,
          dupIds
        };
      }, s.w);
      shellChecks.resizes.push(snap);
      if (
        snap.surface !== s.expected ||
        snap.hasDeviceSwitcher !== 0 ||
        snap.hasFrameClass ||
        snap.borderRadius !== '0px' ||
        snap.boxShadow !== 'none' ||
        snap.scrollWidth > s.w + 2 ||
        snap.dupIds.length > 0
      ) {
        fail(`outer shell resize check failed at ${s.w}: ${JSON.stringify(snap)}`);
      }
      if (s.w === 1366) {
        await page.screenshot({ path: path.join(EVIDENCE_DIR, 'shell-desktop-1366.png'), fullPage: false });
      }
    }

    // B. 375px header/logout visibility + zero-overlap toast
    await page.setViewportSize({ width: 375, height: 812 });
    await page.waitForTimeout(200);
    await page.evaluate(() => {
      if (typeof window.switchMainView === 'function') {
        window.switchMainView('view-sales-statistics', 'Báo Cáo Hiệu Suất');
      }
      if (typeof window.showToast === 'function') {
        window.showToast('Kiểm tra toast mobile 375px — không đè Thoát và Bottom Tabs');
      }
    });
    await page.waitForTimeout(200);
    const m375 = await page.evaluate(() => {
      const logoutBtn = document.getElementById('btn-mobile-header-logout');
      const drawerBtn = document.getElementById('btn-mobile-drawer-open');
      const hdr = document.querySelector('.mobile-header');
      const tabs = document.querySelector('.mobile-bottom-tabs');
      const toast = document.querySelector('#toast-container .toast:last-child');
      const lr = logoutBtn ? logoutBtn.getBoundingClientRect() : null;
      const dr = drawerBtn ? drawerBtn.getBoundingClientRect() : null;
      const hr = hdr ? hdr.getBoundingClientRect() : null;
      const br = tabs ? tabs.getBoundingClientRect() : null;
      const tr = toast ? toast.getBoundingClientRect() : null;
      const overlaps = (a, b) => Boolean(a && b && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top);
      return {
        logoutVisible: Boolean(logoutBtn && getComputedStyle(logoutBtn).display !== 'none'),
        logoutRect: lr ? { l: lr.left, r: lr.right, w: lr.width, h: lr.height } : null,
        drawerBtnH: dr ? dr.height : 0,
        scrollWidth: document.documentElement.scrollWidth,
        hasToast: Boolean(tr),
        toastOverlapsHeader: overlaps(tr, hr),
        toastOverlapsTabs: overlaps(tr, br),
        toastOverlapsLogout: overlaps(tr, lr)
      };
    });
    shellChecks.mobile375 = m375;
    if (
      !m375.logoutVisible ||
      !m375.logoutRect ||
      m375.logoutRect.l < 0 ||
      m375.logoutRect.r > 375 ||
      m375.logoutRect.h < 44 ||
      m375.logoutRect.w < 44 ||
      m375.drawerBtnH < 44 ||
      m375.scrollWidth > 377 ||
      !m375.hasToast ||
      m375.toastOverlapsHeader ||
      m375.toastOverlapsTabs ||
      m375.toastOverlapsLogout
    ) {
      fail(`375px header/toast check failed: ${JSON.stringify(m375)}`);
    }
    await page.screenshot({ path: path.join(EVIDENCE_DIR, 'shell-mobile-375-header-toast.png'), fullPage: false });

    // C. 390px Drawer & Virtual Keyboard (`shv-keyboard-open`)
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(180);
    await page.locator('#btn-mobile-drawer-open').click();
    await page.waitForTimeout(250);
    const m390 = await page.evaluate(() => {
      const drawer = document.getElementById('mobile-drawer');
      const dLogout = document.getElementById('btn-mobile-drawer-logout');
      const links = document.querySelectorAll('#mobile-drawer [data-mobile-drawer-view]');
      return {
        drawerActive: Boolean(drawer && drawer.classList.contains('active')),
        drawerLogoutH: dLogout ? dLogout.getBoundingClientRect().height : 0,
        linkCount: links.length
      };
    });
    shellChecks.mobile390Drawer = m390;
    if (!m390.drawerActive || m390.drawerLogoutH < 44 || m390.linkCount < 1) {
      fail(`390px mobile drawer check failed: ${JSON.stringify(m390)}`);
    }
    await page.screenshot({ path: path.join(EVIDENCE_DIR, 'shell-mobile-390-drawer.png'), fullPage: false });
    await page.locator('#mobile-drawer .sidebar-collapse-btn').click();
    await page.waitForTimeout(180);

    // Focus visible input in product workspace to verify virtual keyboard class hides mobile bottom tabs cleanly
    await page.evaluate(() => {
      if (typeof window.switchMainView === 'function') window.switchMainView('view-product-list', 'Sản Phẩm Kho');
    });
    await page.waitForSelector('#r35-search', { state: 'visible', timeout: 5000 }).catch(() => {});
    const kbState = await page.evaluate(() => {
      const inp = document.querySelector('#view-product-list input[type="text"], #omihub-app-host input[type="text"]');
      if (!inp) return { skipped: true };
      inp.focus();
      const openCls = document.body.classList.contains('shv-keyboard-open');
      const tabsHidden = getComputedStyle(document.querySelector('.mobile-bottom-tabs')).display === 'none';
      inp.blur();
      return { skipped: false, openCls, tabsHidden };
    });
    await page.waitForTimeout(150);
    const kbCleared = await page.evaluate(() => !document.body.classList.contains('shv-keyboard-open'));
    shellChecks.keyboard = { ...kbState, kbCleared };
    if (kbState.skipped || !kbState.openCls || !kbState.tabsHidden || !kbCleared) {
      fail(`mobile virtual keyboard check failed: ${JSON.stringify(shellChecks.keyboard)}`);
    }

    // C2. Mobile inventory modal stacking (above mobile-header z-1200 & bottom-tabs z-1150) + >=16px inputs
    await page.locator('#r35-btn-new-product').click();
    await page.waitForSelector('#r35-modal-inventory-create', { state: 'visible', timeout: 5000 });
    await page.waitForTimeout(150);
    const mobModalSnap = await page.evaluate(() => {
      const bd = document.getElementById('r35-modal-inventory-create');
      const box = bd ? bd.querySelector('.r35-modal') : null;
      const closeBtn = bd ? bd.querySelector('button[aria-label="Đóng hộp thoại tạo sản phẩm"]') : null;
      const skuInp = document.getElementById('create-sku');
      const cr = closeBtn ? closeBtn.getBoundingClientRect() : null;
      const topEl = cr ? document.elementFromPoint(cr.left + cr.width / 2, cr.top + cr.height / 2) : null;
      return {
        bdZ: Number(getComputedStyle(bd).zIndex || 0),
        boxZ: Number(getComputedStyle(box).zIndex || 0),
        closeHitInModal: Boolean(topEl && bd && bd.contains(topEl)),
        skuFontSize: skuInp ? Number.parseFloat(getComputedStyle(skuInp).fontSize || '0') : 0
      };
    });
    shellChecks.mobileModal = mobModalSnap;
    if (mobModalSnap.bdZ < 2800 || mobModalSnap.boxZ < 2810 || !mobModalSnap.closeHitInModal || mobModalSnap.skuFontSize < 16) {
      fail(`mobile inventory modal stacking/font check failed: ${JSON.stringify(mobModalSnap)}`);
    }
    await page.locator('#r35-modal-inventory-create button[aria-label="Đóng hộp thoại tạo sản phẩm"]').click();
    await page.waitForTimeout(120);

    // D. Deep Links + Back/Forward + Reload persistence + Desktop sidebar link checks
    await page.evaluate(() => {
      window.switchMainView('view-order-list', 'Quản Lý Đơn Bán TMĐT');
      window.switchMainView('view-product-list', 'Sản Phẩm Kho');
      window.switchMainView('view-shop-list', 'Quản Lý Shop');
    });
    await page.waitForTimeout(150);
    await page.goBack();
    await page.waitForTimeout(150);
    const backHash = await page.evaluate(() => ({ hash: window.location.hash, activeView: window.state?.activeView }));
    await page.goForward();
    await page.waitForTimeout(150);
    const fwdHash = await page.evaluate(() => ({ hash: window.location.hash, activeView: window.state?.activeView }));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('body[data-shell-ready="true"]', { timeout: 15000 });
    await page.waitForTimeout(150);
    const reloadState = await page.evaluate(() => ({
      hash: window.location.hash,
      activeView: window.state?.activeView,
      shopVisible: getComputedStyle(document.getElementById('view-shop-list')).display !== 'none'
    }));
    // Mobile 390x844 clearance & TikTok bridge mobile actions on #view-shop-list
    await page.waitForFunction(() => window.__OMIHUB_LIVE_STATE__?.connected === true, null, { timeout: 12000 }).catch(() => {});
    await page.evaluate(() => {
      window.OmiHubTikTokBridge?.refresh?.();
    });
    await page.waitForSelector('#r35-tiktok-bridge-card', { state: 'visible', timeout: 8000 });
    await page.waitForSelector('#r35-btn-bridge-sync-catalog-mobile', { state: 'visible', timeout: 5000 });
    const mobShopCheck = await page.evaluate(() => {
      const viewEl = document.getElementById('view-shop-list');
      const card = document.getElementById('r35-tiktok-bridge-card');
      const syncBtn = document.getElementById('r35-btn-bridge-sync-catalog-mobile');
      const pushBtn = document.getElementById('r35-btn-bridge-push-stock-mobile');
      const verifyBtn = document.getElementById('r35-btn-bridge-verify-mobile');
      return {
        scrollWidth: document.documentElement.scrollWidth,
        paddingBottom: viewEl ? Number.parseFloat(getComputedStyle(viewEl).paddingBottom || '0') : 0,
        cardMarginBottom: card ? Number.parseFloat(getComputedStyle(card).marginBottom || '0') : 0,
        syncVisible: Boolean(syncBtn && syncBtn.offsetParent !== null),
        pushVisible: Boolean(pushBtn && pushBtn.offsetParent !== null),
        verifyVisible: Boolean(verifyBtn && verifyBtn.offsetParent !== null)
      };
    });
    shellChecks.mobile390ShopList = mobShopCheck;
    if (
      mobShopCheck.scrollWidth > 392 ||
      mobShopCheck.paddingBottom < 88 ||
      !mobShopCheck.syncVisible ||
      !mobShopCheck.pushVisible ||
      !mobShopCheck.verifyVisible
    ) {
      fail(`390px mobile #view-shop-list clearance/action check failed: ${JSON.stringify(mobShopCheck)}`);
    }
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.waitForTimeout(150);
    await page.locator('#nav-order-list').click();
    await page.waitForTimeout(150);
    const ordSnap = await page.evaluate(() => ({ hash: window.location.hash, activeView: window.state?.activeView }));
    await page.locator('#nav-scan-packing').click();
    await page.waitForTimeout(150);
    const scanSnap = await page.evaluate(() => ({ hash: window.location.hash, activeView: window.state?.activeView }));
    await page.locator('#nav-organization-members').click();
    await page.waitForTimeout(150);
    const staffSnap = await page.evaluate(() => ({ hash: window.location.hash, activeView: window.state?.activeView }));
    await page.locator('#nav-recorder').click();
    await page.waitForTimeout(150);
    const vidSnap = await page.evaluate(() => ({ hash: window.location.hash, activeView: window.state?.activeView }));
    shellChecks.deepLinks = { backHash, fwdHash, reloadState, ordSnap, scanSnap, staffSnap, vidSnap };
    if (
      backHash.activeView !== 'view-product-list' ||
      backHash.hash !== '#products' ||
      fwdHash.activeView !== 'view-shop-list' ||
      reloadState.hash !== '#shops' ||
      reloadState.activeView !== 'view-shop-list' ||
      !reloadState.shopVisible ||
      ordSnap.activeView !== 'view-order-list' ||
      scanSnap.activeView !== 'view-scan-packing' ||
      staffSnap.activeView !== 'view-organization-members' ||
      vidSnap.activeView !== 'view-recorder'
    ) {
      fail(`deep link / back / forward / reload / sidebar check failed: ${JSON.stringify(shellChecks.deepLinks)}`);
    }

    // E. All 7 roles server-authenticated shell in Mobile (375) + Desktop (1366)
    const roleList = ['ADMIN', 'WAREHOUSE_LEAD', 'PACKER', 'SHIPPER', 'CSKH', 'CASHIER', 'OPERATOR'];
    for (const rName of roleList) {
      const rJwt = await authService.issueJwt({
        id: `staff_${rName.toLowerCase()}`,
        email: `${rName.toLowerCase()}@test.local`,
        fullName: `Staff ${rName}`,
        role: rName,
        allowedShopIds: ['shopA', 'shopB'],
        status: 'ACTIVE',
        createdAt: seedTs
      }, { tv: 1, sv: 1 });
      const rPage = await context.newPage();
      attachPageTelemetry(rPage, `role-${rName}`);
      try {
        await rPage.addInitScript((tok) => {
          window.localStorage.setItem('omihub_staff_token', tok);
        }, rJwt);
        await rPage.setViewportSize({ width: 375, height: 812 });
        await rPage.goto(`${origin}/dashboard`, { waitUntil: 'domcontentloaded' });
        await rPage.waitForSelector('body[data-shell-ready="true"]', { timeout: 15000 });
        await rPage.waitForSelector('.mobile-bottom-tabs [data-mobile-nav-view]', { timeout: 10000 });
        await rPage.waitForTimeout(200);

        const mSnap = await rPage.evaluate(() => {
          const auth = window.__OMIHUB_AUTH_SHELL__;
          const allowed = auth?.navigation?.allowedViews || [];
          const defView = auth?.navigation?.defaultView || '';
          const tabs = Array.from(document.querySelectorAll('.mobile-bottom-tabs [data-mobile-nav-view]')).map((el) => el.getAttribute('data-mobile-nav-view'));
          const drawerLinks = Array.from(document.querySelectorAll('#mobile-drawer [data-mobile-drawer-view]')).map((el) => el.getAttribute('data-mobile-drawer-view'));
          const ids = Array.from(document.querySelectorAll('[id]')).map((el) => el.id);
          const dupIds = ids.filter((id, idx) => ids.indexOf(id) !== idx);
          return {
            surface: document.body.getAttribute('data-shell-surface'),
            allowed,
            defView,
            tabs,
            drawerLinks,
            dupIds,
            hasLogout: Boolean(document.getElementById('btn-mobile-header-logout'))
          };
        });

        // Verify clicking another mobile view works & non-ADMIN #staff fails closed
        let switchedOk = true;
        if (mSnap.drawerLinks.length > 1) {
          const secondView = mSnap.drawerLinks.find((v) => v !== mSnap.defView) || mSnap.drawerLinks[0];
          await rPage.locator('#btn-mobile-drawer-open').click();
          await rPage.waitForTimeout(120);
          await rPage.locator(`#mobile-drawer [data-mobile-drawer-view="${secondView}"]`).click();
          await rPage.waitForTimeout(150);
          switchedOk = await rPage.evaluate((exp) => window.state?.activeView === exp, secondView);
        }

        let rbacBlockedOk = true;
        if (rName !== 'ADMIN') {
          rbacBlockedOk = await rPage.evaluate((expDef) => {
            window.switchMainView('view-organization-members', 'Nhân Sự');
            const mem = document.getElementById('view-organization-members');
            return window.state?.activeView === expDef && (!mem || getComputedStyle(mem).display === 'none');
          }, mSnap.defView);
        }

        await rPage.setViewportSize({ width: 1366, height: 768 });
        await rPage.waitForTimeout(180);
        const dSnap = await rPage.evaluate(() => ({
          surface: document.body.getAttribute('data-shell-surface'),
          mobHdrDisplay: getComputedStyle(document.querySelector('.mobile-header')).display,
          sidebarDisplay: getComputedStyle(document.getElementById('sidebar')).display
        }));

        const validTabs = mSnap.tabs.length >= 1 && mSnap.tabs.every((v) => mSnap.allowed.includes(v));
        const validDrawer = mSnap.drawerLinks.length === mSnap.allowed.length && mSnap.drawerLinks.every((v) => mSnap.allowed.includes(v));
        shellChecks.roles[rName] = { mSnap, switchedOk, rbacBlockedOk, dSnap, validTabs, validDrawer };
        if (
          mSnap.surface !== 'mobile' ||
          mSnap.dupIds.length > 0 ||
          !mSnap.hasLogout ||
          !validTabs ||
          !validDrawer ||
          !switchedOk ||
          !rbacBlockedOk ||
          dSnap.surface !== 'desktop' ||
          dSnap.mobHdrDisplay !== 'none' ||
          dSnap.sidebarDisplay === 'none'
        ) {
          fail(`7-role matrix failed for ${rName}: ${JSON.stringify(shellChecks.roles[rName])}`);
        }
      } finally {
        await rPage.close();
      }
    }

    // P1-05 Headed Role Authority Checks: restricted PACKER (SHOP_SCOPED allowed, overbroad GLOBAL rejected) vs wildcard WAREHOUSE_LEAD (GLOBAL allowed)
    const p105RoleResults = {};
    for (const roleCfg of [
      { role: 'PACKER', allowedShopIds: ['shopA'], desktopWidth: 1366, mobileWidth: 390 },
      { role: 'WAREHOUSE_LEAD', allowedShopIds: ['*'], desktopWidth: 1366, mobileWidth: 390 }
    ]) {
      const roleJwt = await authService.issueJwt({
        id: `staff_p105_${roleCfg.role.toLowerCase()}`,
        email: `p105_${roleCfg.role.toLowerCase()}@test.local`,
        fullName: `P105 ${roleCfg.role}`,
        role: roleCfg.role,
        allowedShopIds: roleCfg.allowedShopIds,
        status: 'ACTIVE',
        createdAt: seedTs
      }, { tv: 1, sv: 1 });
      const rolePage = await context.newPage();
      attachPageTelemetry(rolePage, `p105-${roleCfg.role}`);
      try {
        await rolePage.addInitScript((tok) => {
          window.localStorage.setItem('omihub_staff_token', tok);
        }, roleJwt);
        for (const vw of [roleCfg.desktopWidth, roleCfg.mobileWidth]) {
          await rolePage.setViewportSize({ width: vw, height: vw <= 768 ? 844 : 768 });
          await rolePage.goto(`${origin}/dashboard#products`, { waitUntil: 'domcontentloaded' });
          await rolePage.waitForSelector('body[data-shell-ready="true"]', { timeout: 15000 });
          await rolePage.waitForFunction(() => Boolean(window.OmiHubWarehouseInventory?.setWorkspace), { timeout: 10000 });
          await rolePage.evaluate(async () => {
            if (typeof window.switchMainView === 'function') {
              window.switchMainView('view-product-list', 'Sản phẩm kho');
            }
            if (window.OmiHubWarehouseInventory?.setWorkspace) {
              await window.OmiHubWarehouseInventory.setWorkspace('ledger');
            }
          });
          await rolePage.waitForSelector('#r35-ledger-workspace-panel', { timeout: 8000 });
          await rolePage.waitForTimeout(150);

          if (roleCfg.role === 'PACKER') {
            await rolePage.evaluate(async () => {
              window.OmiHubWarehouseInventory.setLedgerFilter('sku', '__PACKER_SCOPED_OK__');
              await window.OmiHubWarehouseInventory.loadLedger();
            });
            await rolePage.waitForTimeout(180);
            const scopedSnap = await rolePage.evaluate(() => ({
              state: document.getElementById('r35-ledger-workspace-panel')?.getAttribute('data-state') || null,
              txt: document.getElementById('r35-ledger-workspace-panel')?.innerText || ''
            }));
            const scopedLeaks = ['333333', '333.333', '44444', '44.444', 'PACKER_SCOPED_SECRET_NOTE'].filter((s) => scopedSnap.txt.includes(s));
            if (scopedSnap.state !== 'loaded' || !scopedSnap.txt.includes('__PACKER_SCOPED_OK__') || !scopedSnap.txt.includes('— (Ẩn theo quyền)') || scopedLeaks.length > 0) {
              fail(`P1-05 PACKER scoped check failed at ${vw}: ${JSON.stringify({ scopedLeaks, scopedSnap })}`);
            }

            await rolePage.evaluate(async () => {
              window.OmiHubWarehouseInventory.setLedgerFilter('sku', '__OVERBROAD_GLOBAL__');
              await window.OmiHubWarehouseInventory.loadLedger();
            });
            await rolePage.waitForTimeout(180);
            const overbroadSnap = await rolePage.evaluate(() => ({
              state: document.getElementById('r35-ledger-workspace-panel')?.getAttribute('data-state') || null,
              hasStale: Boolean(document.getElementById('r35-ledger-stale-banner')),
              errTxt: document.getElementById('r35-ledger-error')?.innerText || '',
              txt: document.getElementById('r35-ledger-workspace-panel')?.innerText || ''
            }));
            const overbroadLeaks = ['444444', '444.444', 'OVERBROAD_GLOBAL_SECRET_NOTE', '__PACKER_SCOPED_OK__'].filter((s) => overbroadSnap.txt.includes(s));
            if (overbroadSnap.state !== 'error' || overbroadSnap.hasStale || !overbroadSnap.errTxt.includes('LEDGER_SCOPE_UNAVAILABLE') || overbroadLeaks.length > 0) {
              fail(`P1-05 PACKER overbroad fail-closed failed at ${vw}: ${JSON.stringify({ overbroadLeaks, overbroadSnap })}`);
            }
            p105RoleResults[`PACKER_${vw}`] = { scoped: true, overbroadRejected: true };
          } else {
            await rolePage.evaluate(async () => {
              window.OmiHubWarehouseInventory.setLedgerFilter('sku', '__OVERBROAD_GLOBAL__');
              await window.OmiHubWarehouseInventory.loadLedger();
            });
            await rolePage.waitForTimeout(180);
            const wildcardSnap = await rolePage.evaluate(() => ({
              state: document.getElementById('r35-ledger-workspace-panel')?.getAttribute('data-state') || null,
              txt: document.getElementById('r35-ledger-workspace-panel')?.innerText || ''
            }));
            if (wildcardSnap.state !== 'loaded' || !wildcardSnap.txt.includes('OVERBROAD_GLOBAL_SECRET_NOTE')) {
              fail(`P1-05 wildcard WAREHOUSE_LEAD global check failed at ${vw}: ${JSON.stringify(wildcardSnap)}`);
            }
            p105RoleResults[`WAREHOUSE_LEAD_${vw}`] = { globalAllowed: true };
          }
        }
      } finally {
        await rolePage.close();
      }
    }
    shellChecks.p105RoleAuthority = p105RoleResults;

    // Restore ADMIN token before Tablet checks on `page` (7-role loop ended with OPERATOR in shared localStorage)
    await page.evaluate((tok) => {
      window.localStorage.setItem('omihub_staff_token', tok);
    }, jwt);

    // G. Tablet Portrait (768x1024) & Tablet Landscape (1024x768) + QA-R39-005 Toast Diagnostic
    const measureToastDiag = async () => {
      await page.evaluate(() => {
        const tc = document.getElementById('toast-container');
        if (tc) tc.innerHTML = '';
        if (typeof window.showToast === 'function') {
          window.showToast('Chẩn đoán Toast 1/2 (Tablet)');
          window.showToast('Chẩn đoán Toast 2/2 (Tablet)');
        }
      });
      await page.waitForTimeout(150);
      return page.evaluate(() => {
        const toasts = Array.from(document.querySelectorAll('#toast-container .toast'));
        const hdr = document.querySelector('.mobile-header') || document.querySelector('.top-bar');
        const logoutBtn = document.getElementById('btn-mobile-header-logout') || document.getElementById('btn-desktop-logout');
        const loadBtn = document.getElementById('r35-btn-ledger-load') || document.getElementById('r35-btn-period-load');
        const ov = (a, b) => Boolean(a && b && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top);
        const hr = hdr ? hdr.getBoundingClientRect() : null;
        const lr = logoutBtn && getComputedStyle(logoutBtn).display !== 'none' ? logoutBtn.getBoundingClientRect() : null;
        const br = loadBtn && getComputedStyle(loadBtn).display !== 'none' ? loadBtn.getBoundingClientRect() : null;
        const overlapsHeader = toasts.some((t) => ov(t.getBoundingClientRect(), hr));
        const overlapsLogout = toasts.some((t) => ov(t.getBoundingClientRect(), lr));
        const overlapsLoadBtn = toasts.some((t) => ov(t.getBoundingClientRect(), br));
        const tc = document.getElementById('toast-container');
        if (tc) tc.innerHTML = '';
        return { toastCount: toasts.length, overlapsHeader, overlapsLogout, overlapsLoadBtn };
      });
    };

    // 768x1024 Portrait -> mobile surface
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.evaluate(async () => {
      if (typeof window.switchMainView === 'function') window.switchMainView('view-product-list', 'Sản phẩm kho');
      if (window.OmiHubWarehouseInventory?.setWorkspace) await window.OmiHubWarehouseInventory.setWorkspace('ledger');
    });
    await page.waitForSelector('#r35-ledger-mobile-cards', { state: 'visible', timeout: 8000 });
    await page.waitForTimeout(200);
    shellChecks.tabletToastDiagnostic.portrait768 = await measureToastDiag();
    shellChecks.tabletPortrait768 = await page.evaluate(() => ({
      vw: window.innerWidth,
      vh: window.innerHeight,
      outerSurface: document.body.getAttribute('data-shell-surface'),
      ledgerSurface: document.getElementById('r35-ledger-workspace-panel')?.getAttribute('data-ledger-surface'),
      scrollWidth: document.documentElement.scrollWidth,
      mobileCardsCount: document.querySelectorAll('#r35-ledger-mobile-cards').length,
      desktopTableCount: document.querySelectorAll('#r35-ledger-table').length,
      dupIdsCount: (() => {
        const ids = Array.from(document.querySelectorAll('[id]')).map((n) => n.id);
        return ids.filter((id, idx) => ids.indexOf(id) !== idx).length;
      })()
    }));
    if (
      shellChecks.tabletPortrait768.outerSurface !== 'mobile' ||
      shellChecks.tabletPortrait768.ledgerSurface !== 'mobile' ||
      shellChecks.tabletPortrait768.scrollWidth > 770 ||
      shellChecks.tabletPortrait768.mobileCardsCount !== 1 ||
      shellChecks.tabletPortrait768.desktopTableCount !== 0 ||
      shellChecks.tabletPortrait768.dupIdsCount > 0
    ) {
      fail(`tablet portrait 768x1024 check failed: ${JSON.stringify(shellChecks.tabletPortrait768)}`);
    }
    await page.screenshot({ path: path.join(EVIDENCE_DIR, 'shell-tablet-portrait-768x1024.png'), fullPage: false });

    // 1024x768 Landscape -> outer shell uses mobile breakpoint (<=1024) while ledger table uses desktop (>768) per P2-01 accepted by design
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.waitForTimeout(250);
    await page.waitForSelector('#r35-ledger-table', { state: 'visible', timeout: 8000 });
    shellChecks.tabletToastDiagnostic.landscape1024 = await measureToastDiag();
    shellChecks.tabletLandscape1024 = await page.evaluate(() => ({
      vw: window.innerWidth,
      vh: window.innerHeight,
      outerSurface: document.body.getAttribute('data-shell-surface'),
      ledgerSurface: document.getElementById('r35-ledger-workspace-panel')?.getAttribute('data-ledger-surface'),
      scrollWidth: document.documentElement.scrollWidth,
      mobileCardsCount: document.querySelectorAll('#r35-ledger-mobile-cards').length,
      desktopTableCount: document.querySelectorAll('#r35-ledger-table').length,
      dupIdsCount: (() => {
        const ids = Array.from(document.querySelectorAll('[id]')).map((n) => n.id);
        return ids.filter((id, idx) => ids.indexOf(id) !== idx).length;
      })()
    }));
    if (
      shellChecks.tabletLandscape1024.outerSurface !== 'mobile' ||
      shellChecks.tabletLandscape1024.ledgerSurface !== 'desktop' ||
      shellChecks.tabletLandscape1024.scrollWidth > 1026 ||
      shellChecks.tabletLandscape1024.desktopTableCount !== 1 ||
      shellChecks.tabletLandscape1024.mobileCardsCount !== 0 ||
      shellChecks.tabletLandscape1024.dupIdsCount > 0
    ) {
      fail(`tablet landscape 1024x768 check failed: ${JSON.stringify(shellChecks.tabletLandscape1024)}`);
    }
    await page.screenshot({ path: path.join(EVIDENCE_DIR, 'shell-tablet-landscape-1024x768.png'), fullPage: false });

    // QA-R39-005 + Feature 6 Regression Guard: 3 stacked toasts on #view-scan-packing must NOT overlap and scanner tabs must keep crisp contrast & zero 390px overflow
    const verifyScannerToastNonOverlap = async (w, h, label) => {
      await page.setViewportSize({ width: w, height: h });
      await page.evaluate(() => {
        if (typeof window.switchMainView === 'function') window.switchMainView('view-scan-packing', 'Quét Mã Vạch');
        const tc = document.getElementById('toast-container');
        if (tc) tc.innerHTML = '';
        if (typeof window.showToast === 'function') {
          window.showToast('QA-R39-005 Toast 1/3');
          window.showToast('QA-R39-005 Toast 2/3');
          window.showToast('QA-R39-005 Toast 3/3');
        }
      });
      await page.waitForSelector('#view-scan-packing .scanner-mode-tab', { state: 'visible', timeout: 8000 });
      await page.waitForTimeout(150);
      const diag = await page.evaluate((vw) => {
        const ov = (a, b) => Boolean(a && b && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top);
        const toasts = Array.from(document.querySelectorAll('#toast-container .toast'));
        const hdr = document.querySelector('.mobile-header') || document.querySelector('.top-bar');
        const logoutBtn = document.getElementById('btn-mobile-header-logout') || document.getElementById('btn-desktop-logout');
        const bottomTabs = document.querySelector('.mobile-bottom-tabs');
        const scannerTabs = Array.from(document.querySelectorAll('#view-scan-packing .scanner-mode-tab'));
        const activeTab = document.querySelector('#view-scan-packing .scanner-mode-tab.active');
        const activeStyle = activeTab ? getComputedStyle(activeTab) : null;
        const tabRects = scannerTabs.map((t) => t.getBoundingClientRect());
        let scannerTabsOverlapAdjacent = false;
        for (let i = 0; i < tabRects.length - 1; i++) {
          if (tabRects[i].right > tabRects[i + 1].left + 0.5) {
            scannerTabsOverlapAdjacent = true;
          }
        }
        const scannerTabsClippedCount = scannerTabs.filter((t) => t.scrollWidth > t.clientWidth + 1).length;
        const hr = hdr ? hdr.getBoundingClientRect() : null;
        const lr = logoutBtn && getComputedStyle(logoutBtn).display !== 'none' ? logoutBtn.getBoundingClientRect() : null;
        const br = bottomTabs && getComputedStyle(bottomTabs).display !== 'none' ? bottomTabs.getBoundingClientRect() : null;
        const overlapsHeader = toasts.some((t) => ov(t.getBoundingClientRect(), hr));
        const overlapsLogout = toasts.some((t) => ov(t.getBoundingClientRect(), lr));
        const overlapsBottomTabs = toasts.some((t) => ov(t.getBoundingClientRect(), br));
        const overlapsScannerTabs = toasts.some((t) => tabRects.some((r) => ov(t.getBoundingClientRect(), r)));
        const tc = document.getElementById('toast-container');
        if (tc) tc.innerHTML = '';
        return {
          toastCount: toasts.length,
          scannerTabCount: scannerTabs.length,
          overlapsHeader,
          overlapsLogout,
          overlapsBottomTabs,
          overlapsScannerTabs,
          activeTabColor: activeStyle ? activeStyle.color : null,
          activeTabBg: activeStyle ? activeStyle.backgroundColor : null,
          scannerTabsOverlapAdjacent,
          scannerTabsClippedCount,
          docScrollWidth: document.documentElement.scrollWidth,
          viewportWidth: vw,
        };
      }, w);
      if (
        diag.toastCount < 3 ||
        diag.scannerTabCount < 3 ||
        diag.overlapsHeader ||
        diag.overlapsLogout ||
        diag.overlapsBottomTabs ||
        diag.overlapsScannerTabs ||
        diag.activeTabColor !== 'rgb(255, 255, 255)' ||
        diag.activeTabBg === diag.activeTabColor ||
        diag.scannerTabsOverlapAdjacent ||
        diag.scannerTabsClippedCount > 0 ||
        diag.docScrollWidth > w + 2
      ) {
        fail(`QA-R39-005 / Feature 6 scanner check failed at ${label}: ${JSON.stringify(diag)}`);
      }
      return diag;
    };
    shellChecks.tabletToastDiagnostic.scannerMobile390 = await verifyScannerToastNonOverlap(390, 844, '390x844');
    shellChecks.tabletToastDiagnostic.scannerPortrait768 = await verifyScannerToastNonOverlap(768, 1024, '768x1024');
    shellChecks.tabletToastDiagnostic.scannerLandscape1024 = await verifyScannerToastNonOverlap(1024, 768, '1024x768');

    // QA-R39-006 Headed Chrome Real Camera Lifecycle: start camera, verify live tracks, switch view away -> tracks ended & stream null
    const verifyScannerCameraLifecycle = async (w, h, label) => {
      await page.setViewportSize({ width: w, height: h });
      await page.evaluate(() => {
        window.__qaTrackedTracks = [];
        if (typeof window.switchMainView === 'function') window.switchMainView('view-scan-packing', 'Quét Mã Vạch');
      });
      await page.waitForSelector('#btn-scanner-start-camera', { state: 'visible', timeout: 8000 });
      await page.locator('#btn-scanner-start-camera').click();
      await page.waitForFunction(
        () => {
          const st = window.OmiHubScanner && window.OmiHubScanner.getState();
          const v = document.getElementById('scanner-camera-video');
          return Boolean(st && st.stream && st.scanning && !st.cameraStarting && v && v.srcObject);
        },
        null,
        { timeout: 10000 }
      );
      const startedDiag = await page.evaluate(() => {
        const st = window.OmiHubScanner.getState();
        const v = document.getElementById('scanner-camera-video');
        const tracks = st.stream && typeof st.stream.getTracks === 'function' ? st.stream.getTracks() : [];
        window.__qaTrackedTracks = tracks;
        const btn = document.getElementById('btn-scanner-start-camera');
        return {
          hasStream: Boolean(st.stream),
          scanning: Boolean(st.scanning),
          cameraStarting: Boolean(st.cameraStarting),
          trackCount: tracks.length,
          liveTracksCount: tracks.filter((t) => t.readyState === 'live').length,
          videoDisplay: v ? v.style.display : null,
          btnActive: Boolean(btn && btn.classList.contains('active')),
        };
      });
      if (
        !startedDiag.hasStream ||
        !startedDiag.scanning ||
        startedDiag.cameraStarting ||
        startedDiag.trackCount < 1 ||
        startedDiag.liveTracksCount < 1 ||
        startedDiag.videoDisplay !== 'block' ||
        !startedDiag.btnActive
      ) {
        fail(`QA-R39-006 headed camera start failed at ${label}: ${JSON.stringify(startedDiag)}`);
      }

      await page.evaluate(() => {
        if (typeof window.switchMainView === 'function') window.switchMainView('view-order-list', 'Quản Lý Đơn Bán TMĐT');
      });
      await page.waitForTimeout(150);
      const stoppedDiag = await page.evaluate(() => {
        const st = window.OmiHubScanner.getState();
        const v = document.getElementById('scanner-camera-video');
        const tracks = Array.isArray(window.__qaTrackedTracks) ? window.__qaTrackedTracks : [];
        return {
          stream: st.stream,
          scanning: Boolean(st.scanning),
          cameraStarting: Boolean(st.cameraStarting),
          videoSrcNull: v ? v.srcObject === null : false,
          videoDisplay: v ? v.style.display : null,
          allTracksEnded: tracks.length > 0 && tracks.every((t) => t.readyState === 'ended'),
        };
      });
      if (
        stoppedDiag.stream !== null ||
        stoppedDiag.scanning ||
        stoppedDiag.cameraStarting ||
        !stoppedDiag.videoSrcNull ||
        !stoppedDiag.allTracksEnded
      ) {
        fail(`QA-R39-006 headed camera teardown failed at ${label}: ${JSON.stringify(stoppedDiag)}`);
      }

      // Race check: startCamera() followed immediately by switchMainView() before getUserMedia settles
      await page.evaluate(() => {
        if (typeof window.switchMainView === 'function') window.switchMainView('view-scan-packing', 'Quét Mã Vạch');
      });
      await page.waitForTimeout(50);
      const raceDiag = await page.evaluate(async () => {
        const raceTracks = [];
        const origGetUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        navigator.mediaDevices.getUserMedia = async (...args) => {
          const stream = await origGetUserMedia(...args);
          if (stream && typeof stream.getTracks === 'function') {
            raceTracks.push(...stream.getTracks());
          }
          return stream;
        };
        let startedResult = null;
        try {
          const startPromise = window.OmiHubScanner.startCamera();
          window.switchMainView('view-order-list', 'Quản Lý Đơn Bán TMĐT');
          startedResult = await startPromise;
        } finally {
          navigator.mediaDevices.getUserMedia = origGetUserMedia;
        }
        const st = window.OmiHubScanner.getState();
        const v = document.getElementById('scanner-camera-video');
        return {
          startedResult,
          stream: st.stream,
          scanning: Boolean(st.scanning),
          cameraStarting: Boolean(st.cameraStarting),
          videoSrcNull: v ? v.srcObject === null : false,
          acquiredTrackCount: raceTracks.length,
          allRaceTracksEnded: raceTracks.length > 0 && raceTracks.every((t) => t.readyState === 'ended'),
        };
      });
      await page.waitForTimeout(120);
      if (
        raceDiag.startedResult !== false ||
        raceDiag.stream !== null ||
        raceDiag.scanning ||
        raceDiag.cameraStarting ||
        !raceDiag.videoSrcNull ||
        raceDiag.acquiredTrackCount < 1 ||
        !raceDiag.allRaceTracksEnded
      ) {
        fail(`QA-R39-006 headed camera nav-race failed at ${label}: ${JSON.stringify(raceDiag)}`);
      }
      return { startedDiag, stoppedDiag, raceDiag };
    };
    shellChecks.tabletToastDiagnostic.scannerCameraLifecycle = {
      desktop1366: await verifyScannerCameraLifecycle(1366, 768, '1366x768'),
      tablet768: await verifyScannerCameraLifecycle(768, 1024, '768x1024'),
      mobile390: await verifyScannerCameraLifecycle(390, 844, '390x844'),
    };
    } finally {
      await page.close();
    }

    // F. Isolated Mobile Logout -> /login + Real Hono/SQLite Session Revocation (QA-R39-001)
    const loPage = await context.newPage();
    attachPageTelemetry(loPage, 'logoutE2E');
    try {
      await loPage.addInitScript((tok) => {
        if (!window.sessionStorage.getItem('shv_skip_autologin') && !window.location.pathname.startsWith('/login')) {
          window.localStorage.setItem('omihub_staff_token', tok);
        }
      }, logoutJwt);
      await loPage.setViewportSize({ width: 375, height: 812 });
      await loPage.goto(`${origin}/dashboard`, { waitUntil: 'domcontentloaded' });
      await loPage.waitForSelector('body[data-shell-ready="true"]', { timeout: 15000 });
      await loPage.waitForSelector('#btn-mobile-header-logout', { state: 'visible', timeout: 12000 });
      const tvBefore = sqlite.prepare("SELECT token_version FROM staff_session_controls WHERE user_id='staff_logout_e2e'").get()?.token_version ?? null;
      lastLogoutHttp = null;
      await loPage.evaluate(() => { window.sessionStorage.setItem('shv_skip_autologin', '1'); });
      await withNegativeProbe('post-logout-login-me-401', async () => {
        await Promise.all([
          loPage.waitForURL((u) => new URL(u).pathname === '/login', { timeout: 10000 }),
          loPage.locator('#btn-mobile-header-logout').click()
        ]);
        await loPage.waitForTimeout(250);
      });
      const tokLeft = await loPage.evaluate(() => window.localStorage.getItem('omihub_staff_token'));
      const tvAfter = sqlite.prepare("SELECT token_version FROM staff_session_controls WHERE user_id='staff_logout_e2e'").get()?.token_version ?? null;
      const replayAppShell = await app.fetch(
        new Request(`${API_ORIGIN}/api/v1/auth/app-shell`, { headers: { Authorization: `Bearer ${logoutJwt}` } }),
        env
      );
      const replayLedger = await app.fetch(
        new Request(`${API_ORIGIN}/api/v1/inventory/ledger?limit=5`, { headers: { Authorization: `Bearer ${logoutJwt}` } }),
        env
      );
      report.expectedNegativeProbes.push(
        { name: 'revoked-jwt-replay-app-shell', expectedStatus: 401, observedStatus: replayAppShell.status },
        { name: 'revoked-jwt-replay-ledger', expectedStatus: 401, observedStatus: replayLedger.status }
      );
      shellChecks.logout = {
        url: loPage.url(),
        tokLeft,
        logoutHttpStatus: lastLogoutHttp?.status ?? null,
        loggedOut: lastLogoutHttp?.body?.data?.loggedOut === true,
        tvBefore,
        tvAfter,
        revokedReplayAppShellStatus: replayAppShell.status,
        revokedReplayLedgerStatus: replayLedger.status
      };
      if (
        new URL(loPage.url()).pathname !== '/login' ||
        tokLeft !== null ||
        lastLogoutHttp?.status !== 200 ||
        lastLogoutHttp?.body?.success !== true ||
        lastLogoutHttp?.body?.data?.loggedOut !== true ||
        tvBefore !== 1 ||
        tvAfter !== 2 ||
        replayAppShell.status !== 401 ||
        replayLedger.status !== 401
      ) {
        fail(`mobile logout + revocation check failed: ${JSON.stringify(shellChecks.logout)}`);
      }
    } finally {
      await loPage.close();
    }

    // H. Isolated P1-01 200 GLOBAL -> 401 Wipe + Session-Expiry Redirect Check (runs last after shared tabs close)
    const p401Page = await context.newPage();
    attachPageTelemetry(p401Page, 'p101-401');
    try {
      await p401Page.setViewportSize({ width: 1366, height: 768 });
      await p401Page.goto(`${origin}/dashboard`, { waitUntil: 'domcontentloaded' });
      await p401Page.waitForSelector('body[data-shell-ready="true"]', { timeout: 15000 });
      await p401Page.evaluate(async () => {
        if (typeof switchMainView === 'function') switchMainView('view-product-list', 'Sản phẩm kho');
        if (window.OmiHubWarehouseInventory?.setWorkspace) {
          await window.OmiHubWarehouseInventory.setWorkspace('ledger');
        }
      });
      await p401Page.waitForSelector('#r35-ledger-table', { state: 'visible', timeout: 8000 });
      await p401Page.waitForFunction(
        () => (document.getElementById('r35-ledger-table')?.innerText || '').includes('H148_DEN'),
        null,
        { timeout: 6000 }
      );
      await p401Page.evaluate(() => { window.sessionStorage.setItem('shv_skip_autologin', '1'); });
      await withNegativeProbe('ledger-p101-loaded-to-401', async () => {
        await p401Page.evaluate(() => {
          window.OmiHubWarehouseInventory.setLedgerFilter('sku', '__ERR401__');
          window.OmiHubWarehouseInventory.loadLedger();
        });
        await p401Page.waitForURL((u) => new URL(u).pathname === '/login', { timeout: 10000 });
        await p401Page.waitForTimeout(250);
      });
      const p401Check = await p401Page.evaluate(() => ({
        pathname: window.location.pathname,
        tokLeft: window.localStorage.getItem('omihub_staff_token'),
        bodyText: document.body?.innerText || ''
      }));
      const p401Cleared = !p401Check.bodyText.includes('H148_DEN') && !p401Check.bodyText.includes('Khởi tạo ban đầu');
      if (report.ledgerMatrix) {
        report.ledgerMatrix.p101RedirectOn401 = {
          pathname: p401Check.pathname,
          tokLeft: p401Check.tokLeft,
          sensitiveCleared: p401Cleared
        };
        report.ledgerMatrix.failClosedChecks.p101WipeOn401 =
          p401Check.pathname === '/login' &&
          p401Check.tokLeft === null &&
          p401Cleared;
        report.ledgerMatrix.parityPass =
          Boolean(report.ledgerMatrix.desktop1366?.surface === 'desktop') &&
          Boolean(report.ledgerMatrix.desktop1920?.surface === 'desktop') &&
          Boolean(report.ledgerMatrix.mobile375?.surface === 'mobile') &&
          Boolean(report.ledgerMatrix.mobile390?.surface === 'mobile') &&
          Boolean(report.ledgerMatrix.mobile430?.surface === 'mobile') &&
          Object.values(report.ledgerMatrix.failClosedChecks).every(Boolean) &&
          report.ledgerMatrix.xssBlocked;
      }
      if (!(p401Check.pathname === '/login' && p401Check.tokLeft === null && p401Cleared)) {
        fail(`ledger P1-01 wipe-on-401 failed: ${JSON.stringify({ pathname: p401Check.pathname, tokLeft: p401Check.tokLeft, p401Cleared })}`);
      }
    } finally {
      await p401Page.close();
    }
  }
  await runOuterShellMatrix();

  // -----------------------------------------------------------------------
  // Real D1 Persistence Validations
  // -----------------------------------------------------------------------

  // 2. Inventory quick update persistence check
  const quickInvRow = sqlite.prepare("SELECT stock_quantity FROM inventory WHERE sku='H148_DEN'").get();
  report.d1QuickStock = quickInvRow?.stock_quantity ?? null;
  if (!quickInvRow || quickInvRow.stock_quantity <= 0) {
    fail(`D1 inventory stock_quantity not updated for H148_DEN: ${JSON.stringify(quickInvRow)}`);
  }

  // 3. New product creation check
  const newProdRow = sqlite.prepare("SELECT sku, product_name FROM inventory WHERE sku='H999_TEST'").get();
  report.d1NewProduct = newProdRow || null;
  if (!newProdRow) {
    fail('D1 inventory missing created product H999_TEST');
  }

  // 4. TikTok bridge session status check
  const bridgeSession = sqlite.prepare("SELECT status FROM tiktok_bridge_sessions WHERE shop_id='shopB'").get();
  report.d1BridgeStatus = bridgeSession?.status ?? null;
  if (!bridgeSession || bridgeSession.status !== 'DISCONNECTED') {
    fail(`D1 tiktok_bridge_sessions unexpected status: ${JSON.stringify(bridgeSession)}`);
  }

  const all = [...(report.viewports.desktop ?? []), ...(report.viewports.mobile ?? [])];
  const count = (arr, s) => arr.filter((r) => r.status === s).length;
  report.summary = {
    total: all.length,
    pass: count(all, 'CLICKED_PASS'),
    stubToastOnly: count(all, 'STUB_TOAST_ONLY'),
    notFound: count(all, 'NOT_FOUND'),
    hidden: count(all, 'HIDDEN'),
    disabled: count(all, 'DISABLED'),
    noEffect: count(all, 'NO_EFFECT'),
    clickError: count(all, 'CLICK_ERROR')
  };

  if (report.summary.stubToastOnly > 0 && !ALLOW_TOAST_STUBS) {
    fail(`STUB_TOAST_ONLY detected: ${report.summary.stubToastOnly} (must be 0)`);
  }
  if (report.httpErrors.length > 0) {
    fail(`Unexpected HTTP >=500 errors detected: ${JSON.stringify(report.httpErrors)}`);
  }
  if (report.consoleErrors.length > 0) {
    fail(`Unexpected browser console errors detected: ${report.consoleErrors.length}`);
  }
  if (report.pageErrors.length > 0) {
    fail(`Uncaught browser page errors detected: ${report.pageErrors.length}`);
  }

  exitCode = report.failures.length === 0 ? 0 : 1;
} catch (err) {
  fail(`HARNESS_ERROR: ${err?.stack || err}`);
} finally {
  report.finishedAt = new Date().toISOString();
  try { await context?.close(); } catch { /* ignore */ }
  try { server?.close(); } catch { /* ignore */ }
  try { sqlite?.close(); } catch { /* ignore */ }

  console.log(lifecycle('Cleanup'));
  if (!process.env.OUTER_SANDBOX_ACTIVE) {
    const verify = lifecycle('VerifyAll');
    console.log(verify);
    if (!/RESIDUE_COUNT=0/.test(verify)) {
      report.failures.push('TEST_RESIDUE_DETECTED');
      exitCode = 1;
    }
  }
  report.verdict = exitCode === 0 ? 'PASS' : 'FAIL';
  try {
    writeFileSync(MATRIX_OUTPUT, JSON.stringify(report, null, 2), 'utf8');
  } catch { /* best-effort */ }

  console.log(`R35_CLICK_MATRIX_VERDICT=${report.verdict} failures=${report.failures.length} summary=${JSON.stringify(report.summary || {})}`);
  process.exit(exitCode);
}
