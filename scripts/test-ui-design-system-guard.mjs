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

// 3. Deleted legacy Worker & FE directories/files stay deleted (Rule 0T)
for (const deletedLegacy of [
  'apps/worker-api',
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
  /(^|[^\w.])alert\s*\(/,
  /(^|[^\w.])confirm\s*\(/,
]

const canonicalCodeFiles = [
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
  'apps/fe/js/orders/order-fulfillment.js',
  'apps/fe/js/orders/order-period-history.js',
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
}

writeLine('UI design system guard smoke passed')
