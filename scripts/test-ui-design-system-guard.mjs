import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { writeLine } from './test-output.mjs'

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function read(path) {
  return readFileSync(path, 'utf8')
}

function walk(dir, predicate, files = []) {
  if (!existsSync(dir)) return files
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    const stat = statSync(path)
    if (stat.isDirectory()) {
      walk(path, predicate, files)
      continue
    }
    if (predicate(path)) files.push(path)
  }
  return files
}

function assertIncludesAll(text, values, messagePrefix) {
  for (const value of values) {
    assert(text.includes(value), `${messagePrefix} missing marker: ${value}`)
  }
}

function assertExcludesAll(text, values, messagePrefix) {
  for (const value of values) {
    assert(!text.includes(value), `${messagePrefix} still contains forbidden marker: ${value}`)
  }
}

function assertRegexAll(text, checks, path) {
  for (const check of checks) {
    assert(check.test.test(text), `${path} missing ${check.label}`)
  }
}

function assertRegexNone(text, checks, path) {
  for (const check of checks) {
    assert(!check.test.test(text), `${path} still contains forbidden ${check.label}`)
  }
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const pendingMarker = 'TO' + 'DO'
const mojibakeMarkers = [
  String.fromCharCode(0x00c3),
  String.fromCharCode(0x00c4),
  String.fromCharCode(0x00e1, 0x00ba),
  String.fromCharCode(0x00e2, 0x20ac),
  String.fromCharCode(0xfffd)
]
const legacyEncodingMarkers = [
  'S' + String.fromCharCode(0x00e1, 0x00bb),
  String.fromCharCode(0x00c4),
  String.fromCharCode(0x00c6),
  String.fromCharCode(0x00c3)
]
const mojibakePattern = new RegExp(mojibakeMarkers.map(escapeRegExp).join('|'))

const skillPaths = [
  'skills/shophuyvan-ui-design-system-guard/SKILL.md',
  'C:/Users/Admin/.codex/skills/shophuyvan-ui-design-system-guard/SKILL.md'
]

for (const path of skillPaths) {
  assert(existsSync(path), `Missing UI guard skill: ${path}`)
  const text = read(path)
  assertIncludesAll(
    text,
    [
      'ShopHuyVan UI Design System Guard',
      'desktop/tablet/mobile',
      'font-variant-numeric: tabular-nums',
      '30%'
    ],
    path
  )
  assert(text.toLowerCase().includes('tooltip'), `${path} missing tooltip restraint`)
  assert(!text.includes(pendingMarker), `${path} still contains pending marker`)
}

const masterPromptSkillPath = 'C:/Users/Admin/.codex/skills/shophuyvan-ui-master-prompt/SKILL.md'
assert(existsSync(masterPromptSkillPath), `Missing UI master prompt skill: ${masterPromptSkillPath}`)
const masterPromptSkill = read(masterPromptSkillPath)
assertIncludesAll(
  masterPromptSkill,
  [
    'open-provider-runtime',
    'local-ai-gateway/chat',
    'bundle_path',
    'screenshot_paths',
    'claude_response_artifact'
  ],
  masterPromptSkillPath
)
assert(!masterPromptSkill.includes(pendingMarker), `${masterPromptSkillPath} still contains pending marker`)

const masterPromptReferencePath = 'C:/Users/Admin/.codex/skills/shophuyvan-ui-master-prompt/references/ui-master-prompt.md'
assert(existsSync(masterPromptReferencePath), `Missing UI master prompt reference: ${masterPromptReferencePath}`)
const masterPromptReference = read(masterPromptReferencePath)
assertIncludesAll(
  masterPromptReference,
  ['open-provider-runtime', 'local-ai-gateway/chat', 'claude_response_artifact'],
  masterPromptReferencePath
)
assert(!masterPromptReference.includes(pendingMarker), `${masterPromptReferencePath} still contains pending marker`)

const agents = read('AGENTS.md')
assertIncludesAll(
  agents,
  [
    'shophuyvan-ui-design-system-guard',
    'desktop/tablet/mobile',
    'open-provider-runtime',
    'local-ai-gateway/chat',
    'claude_response_artifact'
  ],
  'AGENTS.md'
)

const uiUxPath = 'docs/features/ui-ux.md'
assert(existsSync(uiUxPath), `Missing UI/UX source of truth: ${uiUxPath}`)
const uiUx = read(uiUxPath)
assertIncludesAll(
  uiUx,
  [
    'loading/empty/error state',
    'Mobile first',
    'font-variant-numeric: tabular-nums',
    'Desktop/tablet/mobile',
    'Product/Operator UI standard',
    'open-provider-runtime',
    'local-ai-gateway/chat',
    'claude_response_artifact'
  ],
  uiUxPath
)

const tokenPath = 'apps/fe/css/theme/shophuyvan-design-tokens.css'
assert(existsSync(tokenPath), `Missing design tokens: ${tokenPath}`)
const tokens = read(tokenPath)
assertIncludesAll(
  tokens,
  [
    '--shv-bg-page',
    '--shv-bg-panel',
    '--shv-bg-card',
    '--shv-border',
    '--shv-text-main',
    '--shv-text-muted',
    '--shv-primary',
    '--shv-success',
    '--shv-warning',
    '--shv-danger',
    '--shv-info',
    '--shv-radius-sm',
    '--shv-radius-md',
    '--shv-radius-lg',
    '--shv-space-xs',
    '--shv-space-sm',
    '--shv-space-md',
    '--shv-space-lg',
    '--shv-shadow-card',
    '--shv-ws-font-family: "Segoe UI", Arial, sans-serif;',
    '--shv-ws-font-page-title: 22px;',
    '--shv-ws-font-body: 13px;',
    '--shv-op-font-family: Arial, "Helvetica Neue", sans-serif;',
    '--shv-op-font-page-title: 14px;',
    '--shv-op-font-body: 11px;'
  ],
  tokenPath
)

const workspaceShellPath = 'apps/fe/css/theme/shv-workspace-shell.css'
assert(existsSync(workspaceShellPath), `Missing workspace shell CSS: ${workspaceShellPath}`)
const workspaceShell = read(workspaceShellPath)
assertIncludesAll(
  workspaceShell,
  [
    '.shv-workspace-page',
    'font-family: var(--shv-ws-font-family);',
    '.shv-workspace-shell',
    '.shv-shell-mobile-toggle',
    '.shv-workspace-title'
  ],
  workspaceShellPath
)
assert(!workspaceShell.includes('body.shv-product-workspace-page .shv-shell-nav-group'), `${workspaceShellPath} must not hide sidebar groups by product page CSS`)
assert(!/data-shell-section[\s\S]{0,160}display\s*:\s*none/.test(workspaceShell), `${workspaceShellPath} must not hide sidebar lanes with CSS`)

const productShellPath = 'apps/fe/css/product-ui/product-shell.css'
assert(existsSync(productShellPath), `Missing product shell CSS: ${productShellPath}`)
const productShell = read(productShellPath)
assertIncludesAll(
  productShell,
  [
    'body.product-page',
    'body.shv-product-workspace-page',
    'font-family: var(--shv-ws-font-family);',
    'font-variant-numeric: tabular-nums;',
    '.product-shell-topbar'
  ],
  productShellPath
)

const productHardeningPath = 'apps/fe/css/product-ui/product-hardening.css'
assert(existsSync(productHardeningPath), `Missing product hardening CSS: ${productHardeningPath}`)
const productHardening = read(productHardeningPath)
assertIncludesAll(
  productHardening,
  [
    'body.shv-product-workspace-page',
    '.sku-card',
    '.stock-card-actions button',
    '.catalog-warning-nav a',
    '.shop-connect-badge.manual',
    '.variation-parent-name',
    '.quick-map-option',
    '.product-modal-close',
    'font-variant-numeric: tabular-nums;'
  ],
  productHardeningPath
)

const shellLoaderPath = 'apps/fe/layout/shell-loader.js'
assert(existsSync(shellLoaderPath), `Missing shell loader: ${shellLoaderPath}`)
const shellLoader = read(shellLoaderPath)
assertIncludesAll(
  shellLoader,
  [
    "[data-shell-sidebar]",
    '/layout/sidebar.html',
    'shellSectionsByLane',
    "product: new Set(['operations', 'product', 'customer'])",
    "growth: new Set(['operations', 'growth', 'customer'])",
    "'oms-dashboard': 'workspace'",
    "'profit-dashboard': 'workspace'",
    "'dashboard-video': 'growth'",
    "'cctv-packing': 'growth'",
    "'cctv-ghi-hinh': 'growth'",
    "'video-packing': 'growth'",
    "'scan-qr': 'growth'",
    'filterShellSections',
    'group.remove()',
    '[data-shell-toggle]',
    '[data-shell-overlay]',
    '.shv-shell-link',
    '.shv-shell-tree',
    'is-active-tree'
  ],
  shellLoaderPath
)
assert(!shellLoader.includes(pendingMarker), `${shellLoaderPath} still contains pending marker`)

const sidebarPath = 'apps/fe/layout/sidebar.html'
assert(existsSync(sidebarPath), `Missing shared sidebar: ${sidebarPath}`)
const sidebar = read(sidebarPath)
assert(!mojibakePattern.test(sidebar), `${sidebarPath} still contains mojibake`)
assertIncludesAll(
  sidebar,
  [
    'data-shell-section="operations"',
    'data-shell-section="growth"',
    'data-shell-section="product"',
    'data-shell-section="customer"',
    'data-shell-section="system"'
  ],
  sidebarPath
)
assertIncludesAll(
  sidebar,
  [
    'data-shell-tree="cctv"',
    'data-shell-tree-toggle="cctv"',
    'shv-shell-link-parent',
    'shv-shell-subnav',
    'shv-shell-sublink',
    'aria-label="Menu con CCTV"',
    'id="shv-shell-subnav-cctv"'
  ],
  sidebarPath
)
for (const entry of [
  { page: 'profit-dashboard', href: '/pages/profit-dashboard.html' },
  { page: 'ads', href: '/pages/ads.html' },
  { page: 'promotions', href: '/pages/promotions.html' },
  { page: 'dashboard-video', href: '/pages/dashboard_video.html' },
  { page: 'cctv-packing' },
  { page: 'cctv-ghi-hinh', href: '/pages/cctv_packing.html' },
  { page: 'video-packing', href: '/pages/video_dong_goi.html' },
  { page: 'scan-qr', href: '/pages/scan-qr.html' },
  { page: 'admin-products', href: '/pages/admin-products.html' },
  { page: 'sku', href: '/pages/sku.html' },
  { page: 'product-knowledge', href: '/pages/product-knowledge.html' }
]) {
  assert(sidebar.includes(`data-shell-page="${entry.page}"`), `${sidebarPath} missing nav key: ${entry.page}`)
  if (entry.href) {
    assert(sidebar.includes(`href="${entry.href}"`), `${sidebarPath} missing nav href: ${entry.href}`)
  }
}

const migratedShellPages = [
  {
    path: 'apps/fe/pages/profit-dashboard.html',
    required: [
      'class="shv-workspace-page shv-profit-workspace-page"',
      'data-shell-page="profit-dashboard"',
      '/layout/shell-loader.js',
      'profit-dashboard-structure.css',
      'profit-dashboard-core.css',
      'profit-dashboard-desktop.css',
      'profit-dashboard-mobile.css'
    ],
    forbidden: [
      'dashboard.css',
      'profit-dashboard-shell.css',
      'profit-dashboard-inline-2.js',
      'onclick="toggleSidebar()"',
      'class="mobile-topbar"',
      'class="app-layout"',
      'class="sidebar-overlay"'
    ]
  },
  {
    path: 'apps/fe/pages/ads.html',
    required: [
      'class="shv-workspace-page shv-ads-workspace-page"',
      'data-shell-page="ads"',
      '/layout/shell-loader.js',
      '../css/ads/ads-core.css',
      '../css/ads/ads-desktop.css',
      '../css/ads/ads-mobile.css',
      '../css/ads/ads-help.css'
    ],
    forbidden: [
      'dashboard.css',
      'onclick="toggleSidebar()"',
      'class="mobile-topbar"',
      'class="app-layout"',
      'class="sidebar-overlay"',
      'class="main-wrapper"',
      '<aside class="sidebar"'
    ]
  },
  {
    path: 'apps/fe/pages/promotions.html',
    required: [
      'class="shv-workspace-page shv-promotions-workspace-page"',
      'data-shell-page="promotions"',
      '/layout/shell-loader.js',
      '../css/features/promotions/promotions-core.css',
      '../css/features/promotions/promotions-desktop.css',
      '../css/features/promotions/promotions-mobile.css',
      '../css/features/promotions/promotions-flash-auto.css'
    ],
    forbidden: [
      'dashboard.css',
      'onclick="toggleSidebar()"',
      'class="mobile-topbar"',
      'class="app-layout"',
      'class="sidebar-overlay"',
      'class="main-wrapper"',
      '<aside class="sidebar"'
    ]
  },
  {
    path: 'apps/fe/pages/dashboard_video.html',
    required: [
      'class="shv-workspace-page shv-video-workspace-page',
      'data-shell-page="dashboard-video"',
      'data-shell-lane="growth"',
      '/layout/shell-loader.js',
      'shv-workspace-shell.css',
      'video-dark-owner.css',
      'data-account-widget-host',
      '<span>Menu</span>'
    ],
    forbidden: [
      '>Trang chủ</a>',
      '>Về OMS</a>',
      '>Về sản phẩm / SKU</a>',
      'class="app-layout"',
      '<aside class="sidebar"'
    ]
  },
  {
    path: 'apps/fe/pages/oms-dashboard.html',
    required: [
      'class="shv-workspace-page shv-oms-workspace-page"',
      'data-shell-page="oms-dashboard"',
      '/layout/shell-loader.js?v=workspace-shell-20260702c',
      'shv-workspace-shell',
      'shv-workspace-sidebar-host',
      'oms-workspace-header'
    ],
    forbidden: [
      'oms-dashboard-light.css',
      'oms-dashboard-inline-a.css',
      'oms-dashboard-inline-b.css',
      'class="topbar"',
      'topNavMenu',
      'topbar-logo',
      'mobile-menu-btn'
    ]
  },
  {
    path: 'apps/fe/pages/admin-products.html',
    required: [
      'class="shv-workspace-page shv-product-workspace-page product-page product-page-admin-products"',
      'data-shell-page="admin-products"',
      '/layout/shell-loader.js?v=workspace-shell-20260702c',
      'product-hardening.css'
    ],
    forbidden: [
      '/layout/product-shell-migrate.js',
      'class="mobile-header"',
      'class="sidebar-overlay"',
      '<aside class="side-nav"',
      'class="app-wrapper"',
      'class="container"'
    ]
  },
  {
    path: 'apps/fe/pages/sku.html',
    required: [
      'class="shv-workspace-page shv-product-workspace-page product-page product-page-sku"',
      'data-shell-page="sku"',
      '/layout/shell-loader.js?v=workspace-shell-20260702c',
      'product-hardening.css'
    ],
    forbidden: [
      '/layout/product-shell-migrate.js',
      'class="mobile-header"',
      'class="sidebar-overlay"',
      '<aside class="side-nav"',
      'class="app-wrapper"',
      'class="container"'
    ]
  },
  {
    path: 'apps/fe/pages/product-knowledge.html',
    required: [
      'class="shv-workspace-page shv-product-workspace-page product-page product-page-knowledge"',
      'data-shell-page="product-knowledge"',
      '/layout/shell-loader.js?v=workspace-shell-20260702c',
      'product-hardening.css'
    ],
    forbidden: [
      '/layout/product-shell-migrate.js',
      'class="mobile-header"',
      'class="sidebar-overlay"',
      '<aside class="side-nav"',
      'class="app-wrapper product-knowledge-wrapper"',
      'class="pk-back"'
    ]
  }
].filter(entry => existsSync(entry.path))

for (const entry of migratedShellPages) {
  const html = read(entry.path)
  assert(!mojibakePattern.test(html), `${entry.path} still contains mojibake`)
  assertIncludesAll(html, entry.required, entry.path)
  for (const marker of entry.forbidden) {
    assert(!html.includes(marker), `${entry.path} still contains legacy shell marker: ${marker}`)
  }
}

const deletedLegacyDashboardCssPaths = [
  'apps/fe/css/oms-dashboard/oms-dashboard-inline-a.css',
  'apps/fe/css/oms-dashboard/oms-dashboard-inline-b.css',
  'apps/fe/css/oms-dashboard/oms-dashboard-light.css',
  'apps/fe/css/dashboard/dashboard.css',
  'apps/fe/css/dashboard/base-income.css',
  'apps/fe/css/dashboard/ads-controls.css',
  'apps/fe/css/dashboard/shared-controls.css',
  'apps/fe/css/dashboard/marketplace-mobile.css',
  'apps/fe/css/dashboard/chat-shell.css',
  'apps/fe/css/dashboard/chat-thread.css',
  'apps/fe/css/dashboard/chat-standalone-page.css',
  'apps/fe/css/ads/ads-page.css',
  'apps/fe/css/dashboard/promotions-page.css',
  'apps/fe/css/flash-auto.css'
]

for (const path of deletedLegacyDashboardCssPaths) {
  assert(!existsSync(path), `Legacy dashboard CSS should stay deleted: ${path}`)
}

const profitCssPaths = [
  'apps/fe/css/features/profit-dashboard/profit-dashboard-structure.css',
  'apps/fe/css/features/profit-dashboard/profit-dashboard-core.css',
  'apps/fe/css/features/profit-dashboard/profit-dashboard-desktop.css',
  'apps/fe/css/features/profit-dashboard/profit-dashboard-mobile.css'
]

const adsCssPaths = [
  'apps/fe/css/ads/ads-core.css',
  'apps/fe/css/ads/ads-desktop.css',
  'apps/fe/css/ads/ads-mobile.css',
  'apps/fe/css/ads/ads-help.css'
]

for (const path of adsCssPaths) {
  assert(existsSync(path), `Missing canonical ADS CSS lane: ${path}`)
}

const promotionCssPaths = [
  'apps/fe/css/features/promotions/promotions-core.css',
  'apps/fe/css/features/promotions/promotions-desktop.css',
  'apps/fe/css/features/promotions/promotions-mobile.css',
  'apps/fe/css/features/promotions/promotions-flash-auto.css'
]

for (const path of promotionCssPaths) {
  assert(existsSync(path), `Missing canonical promotion CSS lane: ${path}`)
}

for (const path of profitCssPaths) {
  assert(existsSync(path), `Missing canonical profit dashboard CSS lane: ${path}`)
}

assert(
  !existsSync('apps/fe/css/features/profit-dashboard/profit-dashboard-shell.css'),
  'Legacy profit dashboard shell CSS should not come back: apps/fe/css/features/profit-dashboard/profit-dashboard-shell.css'
)

const profitDashboardCssPath = 'apps/fe/css/features/profit-dashboard/profit-dashboard-core.css'
const profitDashboardDesktopPath = 'apps/fe/css/features/profit-dashboard/profit-dashboard-desktop.css'
const profitDashboardMobilePath = 'apps/fe/css/features/profit-dashboard/profit-dashboard-mobile.css'
assert(existsSync(profitDashboardCssPath), `Missing profit dashboard core CSS: ${profitDashboardCssPath}`)
assert(existsSync(profitDashboardDesktopPath), `Missing profit dashboard desktop CSS: ${profitDashboardDesktopPath}`)
assert(existsSync(profitDashboardMobilePath), `Missing profit dashboard mobile CSS: ${profitDashboardMobilePath}`)
const profitDashboardCss = [
  read(profitDashboardCssPath),
  read(profitDashboardDesktopPath),
  read(profitDashboardMobilePath)
].join('\n')
assertIncludesAll(
  profitDashboardCss,
  [
    '.shv-profit-workspace-page .income-heading',
    '.netprofit-panel',
    '.return-fee-table',
    '.shv-profit-workspace-page .shv-account-widget.shv-account-floating',
    '.profit-cancel-stats-body',
    '.shv-profit-workspace-page .profit-switcher-row',
    '.shv-profit-workspace-page .profit-filter-bar'
  ],
  profitDashboardCssPath
)
assertRegexNone(
  profitDashboardCss,
  [
    { label: 'white panel background', test: /background(?:-color)?\s*:\s*(?:#fff(?:fff)?|white)\b/i },
    { label: 'light gray panel background', test: /background(?:-color)?\s*:\s*#f(?:5f5f5|8fafc|afafa)\b/i }
  ],
  profitDashboardCssPath
)

const profitDashboardHtmlPath = 'apps/fe/pages/profit-dashboard.html'
const profitDashboardHtml = read(profitDashboardHtmlPath)
assertExcludesAll(
  profitDashboardHtml,
  ['Finance / Profit', 'Lãi ròng API', 'Return / Reverse Core', 'Tải ledger'],
  profitDashboardHtmlPath
)

const profitIncomeTemplatePaths = [
  'apps/fe/js/dashboard/templates/income-template-a.js',
  'apps/fe/js/dashboard/templates/income-template-b.js',
  'apps/fe/js/dashboard/income/income-render-overview-shops.js',
  'apps/fe/js/dashboard/income/income-actions-shopee-main.js',
  'apps/fe/js/dashboard/income/income-actions-report-statement.js',
  'apps/fe/js/dashboard/income/income-render-marketplace-docs.js',
  'apps/fe/js/dashboard/income/income-core-query.js'
].filter(existsSync)
for (const path of profitIncomeTemplatePaths) {
  const js = read(path)
  assertExcludesAll(
    js,
    [
      'Shopee Payment API',
      'Tất cả shop Shopee API',
      'Nguồn API',
      'endpoint',
      'Open Platform',
      'Report ID',
      'Request',
      'Statement ID',
      'Lazada Finance',
      'Payout Cross',
      'billing transaction',
      'payout CB',
      'payout detail',
      'billing CB',
      'Pending:',
      'To Release:',
      'Released:',
      'snapshot',
      'Shopee chưa release',
      'Khoản vay seller',
      'bảng tạo statement',
      'số dư seller',
      'API thật',
      'cost setting',
      'fallback',
      'raw escrow',
      'Shopee Payment API',
      'Shop API',
      'API OK',
      'Lỗi API',
      'Request ',
      'income report',
      'income statement',
      'Lazada Finance',
      'shop OK',
      'Dùng ID',
      'Đã tạo ID',
      ...legacyEncodingMarkers
    ],
    path
  )
}

const profitNetTemplatePath = 'apps/fe/js/dashboard/templates/netprofit-template.js'
if (existsSync(profitNetTemplatePath)) {
  const js = read(profitNetTemplatePath)
  assertExcludesAll(
    js,
    ['ORDER + PAYMENT', 'Payment API', 'Ads API', 'CPO Ads API', 'get_income_detail', 'Xuất CSV', 'fallback Ads'],
    profitNetTemplatePath
  )
}

const profitOrderAnalyticsPath = 'apps/fe/js/dashboard/order-analytics.js'
if (existsSync(profitOrderAnalyticsPath)) {
  const js = read(profitOrderAnalyticsPath)
  assertExcludesAll(
    js,
    ['chưa có Payment API', 'Payment/Escrow', 'Không dùng fallback Ads', 'CPO Ads API'],
    profitOrderAnalyticsPath
  )
}

const profitCancelPath = 'apps/fe/js/dashboard/cancel.js'
if (existsSync(profitCancelPath)) {
  const js = read(profitCancelPath)
  assertExcludesAll(
    js,
    ['Dòng ledger', 'Không tải được ledger', 'Hoàn tiền API', 'Shopee Returns API', 'Lazada Reverse API', '#fafafa', '#f5f5f5', '#fff8f8'],
    profitCancelPath
  )
  assertIncludesAll(js, ['profit-cancel-stats-body', 'profit-cancel-value', 'return-fee-table'], profitCancelPath)
}

const cssFiles = walk(
  'apps/fe/css',
  path => path.endsWith('.css') && !path.includes(`${join('css', 'theme')}`)
)
const dynamicCardPattern = /\.(?:summary-card|kpi-card|stat-card|metric-card|info-card|data-card)[\w-]*[^{]*\{[^}]*\bheight\s*:\s*(?:[1-9]\d{1,3}px|[1-9]\d?rem)/gi
const scrollCardPattern = /\.(?:summary-card|kpi-card|stat-card|metric-card)[\w-]*[^{]*overflow-y\s*:\s*(?:auto|scroll)/gi
const whiteDarkPattern = /background(?:-color)?\s*:\s*(?:#fff(?:fff)?|white)\b/gi

for (const path of cssFiles) {
  const css = read(path)
  assert(!dynamicCardPattern.test(css), `${path} still hard-codes fixed card height`)
  assert(!scrollCardPattern.test(css), `${path} still allows scrollable KPI cards`)

  const mustStayDark =
    path.endsWith(`${join('css', 'ads', 'ads-core.css')}`) ||
    path.endsWith(`${join('css', 'ads', 'ads-desktop.css')}`) ||
    path.endsWith(`${join('css', 'ads', 'ads-mobile.css')}`) ||
    path.endsWith(`${join('css', 'features', 'promotions', 'promotions-core.css')}`) ||
    path.endsWith(`${join('css', 'features', 'promotions', 'promotions-desktop.css')}`) ||
    path.endsWith(`${join('css', 'features', 'promotions', 'promotions-mobile.css')}`) ||
    path.endsWith(`${join('css', 'features', 'promotions', 'promotions-flash-auto.css')}`) ||
    path.endsWith(`${join('css', 'oms-dashboard', 'oms-dashboard.css')}`)

  if (mustStayDark) {
    assert(!whiteDarkPattern.test(css), `${path} still uses white background inside dark shell`)
  }

  if (path.endsWith(`${join('css', 'ads', 'ads-core.css')}`)) {
    assert(css.includes('.ads-num') && css.includes('font-variant-numeric:tabular-nums'), `${path} missing numeric tabular class`)
    assert(css.includes('.ads-user-task-grid{display:grid') && css.includes('overflow:visible'), `${path} missing visible task grid layout`)
    assert(css.includes('.ads-user-row-actions.compact'), `${path} missing compact row action layout`)
  }
  if (path.endsWith(`${join('css', 'ads', 'ads-desktop.css')}`)) {
    assert(css.includes('.ads-rule-switch') && css.includes('.ads-rules-support'), `${path} missing desktop ADS rule layout`)
  }
  if (path.endsWith(`${join('css', 'ads', 'ads-mobile.css')}`)) {
    assert(css.includes('.ads-rule-actions{display:grid') && css.includes('.ads-user-task-grid{grid-template-columns:1fr'), `${path} missing mobile ADS operator layout`)
  }
}

const productLegacyShellCss = [
  'apps/fe/css/admin/admin-products-page.css',
  'apps/fe/css/admin-products/workspace.css',
  'apps/fe/css/sku/workspace-compact.css',
  'apps/fe/css/sku/mobile-final.css'
].filter(existsSync)

for (const path of productLegacyShellCss) {
  const css = read(path)
  for (const marker of ['.app-wrapper', '.side-nav', '.mobile-header', '.sidebar-overlay']) {
    assert(!css.includes(marker), `${path} still owns legacy shell selector: ${marker}`)
  }
}

const productCoreLinkedCss = [
  'apps/fe/css/admin-products/workspace.css',
  'apps/fe/css/sku/workspace-compact.css',
  'apps/fe/css/sku/mobile-final.css'
].filter(existsSync)

for (const path of productCoreLinkedCss) {
  const css = read(path)
  assert(css.includes('var(--product-'), `${path} is not linked to product shell tokens`)
}

const interactionScriptChecks = [
  {
    path: 'apps/fe/js/dashboard/ads',
    paths: [
      'apps/fe/js/dashboard/ads.js',
      'apps/fe/js/dashboard/ads/ads-state-core.js',
      'apps/fe/js/dashboard/ads/ads-help-content.js',
      'apps/fe/js/dashboard/ads/ads-campaign-adjust.js',
      'apps/fe/js/dashboard/ads/ads-overview-products.js',
      'apps/fe/js/dashboard/ads/ads-settings-rules.js',
      'apps/fe/js/dashboard/ads/ads-runtime-actions.js',
      'apps/fe/js/dashboard/ads/ads-end-user-ui.js'
    ],
    required: [
      { label: 'help icon lane', test: /function helpIcon|ads-help-icon/ },
      { label: 'problem label lane', test: /function problemLabel/ },
      { label: 'row action lane', test: /function actionForRow/ },
      { label: 'action tone lane', test: /function actionTone/ },
      { label: 'empty state', test: /emptyState\(/ },
      { label: 'status stack', test: /ads-product-status-stack/ },
      { label: 'split loader state', test: /ads-state-core\.js/ },
      { label: 'non-tech calm state', test: /ads-user-calm-state/ }
    ]
  },
  {
    path: 'apps/fe/js/dashboard/promotions-core.js',
    required: [
      { label: 'loading state owner', test: /loading:\s*false/ },
      { label: 'empty state owner', test: /function emptyState|emptyState\s*=/ },
      { label: 'error state owner', test: /function errorState|errorState\s*=/ }
    ]
  },
  {
    path: 'apps/fe/js/dashboard/promotions-render.js',
    required: [
      { label: 'empty state render', test: /emptyState/ },
      { label: 'error state render', test: /errorState/ }
    ]
  },
  {
    path: 'apps/fe/js/dashboard/promotions-flash.js',
    required: [
      { label: 'loading copy', test: /Đang tải sản phẩm|Dang tai san pham/ },
      { label: 'empty state', test: /emptyState\(/ },
      { label: 'operator empty copy', test: /Chưa tìm thấy sản phẩm|Chua tim thay san pham/ }
    ]
  },
  {
    path: 'apps/fe/js/dashboard/promotions-cleanup.js',
    required: [
      { label: 'loading copy', test: /Đang tải danh sách|Dang tai danh sach/ },
      { label: 'error copy', test: /Lỗi tải danh sách|Loi tai danh sach/ },
      { label: 'empty state', test: /emptyState\(/ }
    ]
  },
  {
    path: 'apps/fe/js/dashboard/promotions-actions.js',
    required: [
      { label: 'state labels', test: /stateLabels\s*=\s*\['Chưa có dữ liệu',\s*'Đang tải',\s*'Lỗi'\]/ },
      { label: 'toast feedback', test: /\btoast\(/ },
      { label: 'user message mapping', test: /\buserMessage\(/ }
    ]
  }
]

const forbiddenInteractionMarkers = [
  { label: 'window.alert', test: /window\.alert\s*\(/ },
  { label: 'window.confirm', test: /window\.confirm\s*\(/ },
  { label: 'bare alert', test: /(^|[^\w.])alert\s*\(/ },
  { label: 'bare confirm', test: /(^|[^\w.])confirm\s*\(/ }
]

for (const entry of interactionScriptChecks) {
  if (entry.paths && entry.paths.some(path => !existsSync(path))) continue
  if (!entry.paths && !existsSync(entry.path)) continue
  const js = entry.paths ? entry.paths.map(read).join('\n') : read(entry.path)
  assert(!mojibakePattern.test(js), `${entry.path} still contains mojibake`)
  assertRegexAll(js, entry.required, entry.path)
  assertRegexNone(js, forbiddenInteractionMarkers, entry.path)
}

writeLine('UI design system guard smoke passed')
