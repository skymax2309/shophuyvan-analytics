import assert from 'node:assert/strict'
import fs from 'node:fs'

const source = fs.readFileSync('apps/fe/js/dashboard/monthly.js', 'utf8')
const page = fs.readFileSync('apps/fe/pages/profit-dashboard.html', 'utf8')
const desktopCss = fs.readFileSync(
  'apps/fe/css/features/profit-dashboard/profit-dashboard-desktop.css',
  'utf8'
)
const structureCss = fs.readFileSync(
  'apps/fe/css/features/profit-dashboard/profit-dashboard-structure.css',
  'utf8'
)
assert.match(source, /monthlyCoverageDetail/)
assert.match(source, /Đã cộng.*báo cáo đã tải/)
assert.doesNotMatch(source, /group\.revenue \+= Number\(row\.revenue \|\| 0\)/)
assert.doesNotMatch(source, /group\.payout \+= Number\(row\.payout \|\| 0\)/)
assert.match(source, /hasRevenueGap/)
assert.match(source, /hasPayoutGap/)
assert.match(page, /monthly\.js\?v=annual-summary-20260807a/)
assert.match(
  page,
  /profit-dashboard-structure\.css\?v=profit-structure-20260809a/
)
assert.match(
  page,
  /profit-dashboard-desktop\.css\?v=profit-desktop-20260809a/
)
assert.match(
  desktopCss,
  /\.shv-profit-workspace-page \.col2\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/s
)
assert.match(
  desktopCss,
  /\.shv-profit-workspace-page \.col3\s*\{[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/s
)
assert.match(
  structureCss,
  /\.shv-profit-workspace-page canvas\s*\{[^}]*display:\s*block;[^}]*max-width:\s*100%;/s
)
assert.match(
  structureCss,
  /\.shv-profit-workspace-page \.profit-monthly-table-wrap\s*\{[^}]*overflow-x:\s*auto;/s
)
assert.match(
  structureCss,
  /\.shv-profit-workspace-page \.profit-monthly-table\s*\{[^}]*min-width:\s*1480px;/s
)

console.log('annual finance UI coverage and responsive containment regression passed')
