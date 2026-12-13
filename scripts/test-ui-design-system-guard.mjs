import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { writeLine } from './test-output.mjs'

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function read(filePath) {
  return readFileSync(filePath, 'utf8')
}

function walk(dir, predicate, files = []) {
  if (!existsSync(dir)) return files
  for (const name of readdirSync(dir)) {
    const fullPath = join(dir, name)
    const stat = statSync(fullPath)
    if (stat.isDirectory()) {
      walk(fullPath, predicate, files)
      continue
    }
    if (predicate(fullPath)) files.push(fullPath)
  }
  return files
}

const pendingMarker = 'TO' + 'DO'
const mojibakePattern = /\u00c3[\u0080-\u00bf]|\u00c4[\u0080-\u00bf]|\u00e1\u00ba|\u00e2\u20ac|\ufffd/

// 1. Canonical UI contract docs exist & clean
for (const docPath of [
  'docs/features/ui-ux.md',
  'AGENTS.md',
  'skills/shophuyvan-ui-end-user-guard/SKILL.md',
  'skills/shophuyvan-ui-ux-master-skill/SKILL.md',
]) {
  assert(existsSync(docPath), `Missing canonical UI contract: ${docPath}`)
  const text = read(docPath)
  assert(text.length > 100, `Empty UI contract: ${docPath}`)
  assert(!text.includes(pendingMarker), `${docPath} contains pending marker`)
}

// 2. Canonical OmiHub Core FE entrypoints & active assets exist
for (const coreAsset of [
  'apps/fe/index.html',
  'apps/fe/login.html',
  'apps/fe/dashboard.html',
  'apps/fe/css/auth/admin-login.css',
  'apps/fe/css/dashboard-gate-shell.css',
  'apps/fe/css/omihub-dashboard-shell.css',
  'apps/fe/css/r35-erp-mobile.css',
  'apps/fe/css/orders/order-fulfillment.css',
  'apps/fe/js/auth/admin-gate.js',
  'apps/fe/js/auth/login-page.js',
  'apps/fe/js/auth/owner-access.js',
  'apps/fe/js/dashboard/omihub-gate-boot.js',
  'apps/fe/js/dashboard/omihub-live-bootstrap.js',
  'apps/fe/js/dashboard/omihub-live-hydrate.js',
]) {
  assert(existsSync(coreAsset), `Missing canonical OmiHub Core FE asset: ${coreAsset}`)
}

// 3. Deleted legacy Worker & FE directories/files stay deleted (Rule 0T).
// Exception (R39 2026-12-13): apps/worker-api is restored ONLY as the
// push-retention lane (live Worker verified, contract config path); the
// chat/ads legacy workers below stay deleted.
assert(existsSync('apps/worker-api/wrangler.push-retention.toml'), 'Push-retention config must exist')
assert(existsSync('apps/worker-api/src/maintenance/push-retention-worker.js'), 'Push-retention source must exist')
for (const deletedLegacy of [
  'apps/chat-worker-api',
  'apps/ads-archive-worker',
  'apps/fe/pages',
  'apps/fe/layout',
  'apps/fe/js/admin',
  'apps/fe/js/modules',
  'apps/fe/js/oms-dashboard',
  'apps/fe/js/cctv-packing',
  'apps/fe/js/video',
  'apps/fe/js/features',
  'apps/fe/js/dashboard/chat',
  'apps/fe/js/dashboard/ads.js',
  'apps/fe/js/auth/auth-guard.js',
  'apps/fe/css/oms-dashboard',
  'apps/fe/css/theme',
]) {
  assert(!existsSync(deletedLegacy), `Legacy artifact must stay physically deleted: ${deletedLegacy}`)
}

// 4. Surviving FE HTML/CSS/JS & Shell TS maintain encoding & interaction hygiene
const forbiddenJsInteractions = [
  /\bwindow\.alert\s*\(/,
  /\bwindow\.confirm\s*\(/,
  /(?:^|[\s!;({])(?:alert|confirm)\s*\(/m,
]
const decorativeEmojiPattern = /[\u{1F300}-\u{1FAFF}\u2139\u21A9\u2300-\u23FF\u2600-\u26FF\u2700-\u2712\u2714\u2716\u2718-\u27BF\u2B00-\u2BFF]/u

const canonicalCodeFiles = [
  'apps/fe/index.html',
  'apps/fe/login.html',
  'apps/fe/dashboard.html',
  'apps/fe/css/auth/admin-login.css',
  'apps/fe/css/dashboard-gate-shell.css',
  'apps/fe/css/omihub-dashboard-shell.css',
  'apps/fe/css/r35-erp-mobile.css',
  'apps/fe/css/orders/order-fulfillment.css',
  'apps/fe/css/orders/orders-desktop.css',
  'apps/fe/js/auth/admin-gate.js',
  'apps/fe/js/auth/login-page.js',
  'apps/fe/js/auth/owner-access.js',
  'apps/fe/js/dashboard/omihub-gate-boot.js',
  'apps/fe/js/dashboard/omihub-live-bootstrap.js',
  'apps/fe/js/dashboard/omihub-live-hydrate.js',
  'apps/fe/js/orders/orders-router.js',
  'apps/fe/js/orders/orders-desktop-view.js',
  'apps/fe/js/orders/orders-mobile-webapp.js',
  'apps/fe/js/orders/order-fulfillment.js',
  'apps/fe/js/orders/order-period-history.js',
  'apps/fe/js/orders/order-returns-manager.js',
  'apps/fe/js/orders/order-print-manager.js',
  'apps/fe/js/orders/order-warehouse-ops.js',
  'apps/fe/js/orders/order-row-enhancements.js',
  'apps/fe/js/packing-recorder/packing-recorder.js',
  'apps/fe/js/analytics/sales-report.js',
  'apps/fe/js/inventory/inventory-core-state.js',
  'apps/fe/js/inventory/inventory-ledger.js',
  'apps/fe/js/inventory/inventory-subtabs-mobile.js',
  'apps/fe/js/inventory/warehouse-inventory.js',
  'apps/fe/js/channels/tiktok-chrome-connect.js',
  'apps/fe/js/scanner/omihub-camera-scanner.js',
  ...walk('services/app/src/modules/auth/shell', (p) => p.endsWith('.ts')),
]

for (const filePath of canonicalCodeFiles) {
  const txt = read(filePath)
  assert(!mojibakePattern.test(txt), `${filePath} contains mojibake`)
  assert(!decorativeEmojiPattern.test(txt), `${filePath} contains decorative emoji`)
  if (!filePath.endsWith('.css')) {
    assert(!txt.includes('onclick="showToast('), `${filePath} contains fake onclick="showToast(" stub`)
    assert(!/<button[^>]*>\s*<\/button>/i.test(txt), `${filePath} contains empty <button></button> tag`)
  }
  if (filePath.endsWith('.js')) {
    const codeOnly = txt.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    for (const pat of forbiddenJsInteractions) {
      assert(!pat.test(codeOnly), `${filePath} contains native alert/confirm dialog (${pat})`)
    }
  }
}

for (const cssPath of [
  'apps/fe/css/auth/admin-login.css',
  'apps/fe/css/omihub-dashboard-shell.css',
  'apps/fe/css/orders/order-fulfillment.css',
  'apps/fe/css/orders/orders-desktop.css',
  'apps/fe/css/r35-erp-mobile.css',
]) {
  const cssTxt = read(cssPath)
  assert(!/transition\s*:\s*all\b/i.test(cssTxt), `${cssPath} contains transition: all`)
}

// 5. Enforce 8-view active dashboard shell contract & mobile card parity
const appShellTs = read('services/app/src/modules/auth/app-shell.service.ts')
const expectedActiveViews = [
  'view-sales-statistics',
  'view-order-list',
  'view-product-list',
  'view-stock-warning',
  'view-scan-packing',
  'view-recorder',
  'view-shop-list',
  'view-organization-members',
]
const viewsBlockMatch = appShellTs.match(/ALL_DASHBOARD_VIEWS[\s\S]*?\[([\s\S]*?)\];/)
assert(viewsBlockMatch, 'ALL_DASHBOARD_VIEWS definition missing in app-shell.service.ts')
const parsedViews = Array.from(viewsBlockMatch[1].matchAll(/'([^']+)'/g)).map((m) => m[1])
assert(
  JSON.stringify(parsedViews) === JSON.stringify(expectedActiveViews),
  `ALL_DASHBOARD_VIEWS must hold strictly the 8 real views, got: ${parsedViews.join(', ')}`
)

assert(read('services/app/src/modules/auth/shell/dashboard-shell-part1.ts').includes('id=\\"shv-shops-mobile-cards\\"'), 'Missing #shv-shops-mobile-cards')
assert(read('services/app/src/modules/auth/shell/dashboard-shell-part2.ts').includes('id=\\"shv-staff-mobile-cards\\"'), 'Missing #shv-staff-mobile-cards')
assert(read('apps/fe/js/dashboard/omihub-live-bootstrap.js').includes('function renderShopsMobileCards('), 'Missing renderShopsMobileCards')
assert(read('apps/fe/js/auth/owner-access.js').includes('function renderStaffMobileCards('), 'Missing renderStaffMobileCards')
assert(read('dashboard.html') === read('apps/fe/dashboard.html'), 'Root dashboard.html and apps/fe/dashboard.html must stay byte-identical')

writeLine('UI design system guard smoke passed')
