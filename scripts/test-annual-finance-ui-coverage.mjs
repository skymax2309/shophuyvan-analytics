import assert from 'node:assert/strict'
import fs from 'node:fs'

const source = fs.readFileSync('apps/fe/js/dashboard/monthly.js', 'utf8')
const page = fs.readFileSync('apps/fe/pages/profit-dashboard.html', 'utf8')
assert.match(source, /monthlyCoverageDetail/)
assert.match(source, /Đã cộng.*báo cáo đã tải/)
assert.doesNotMatch(source, /group\.revenue \+= Number\(row\.revenue \|\| 0\)/)
assert.doesNotMatch(source, /group\.payout \+= Number\(row\.payout \|\| 0\)/)
assert.match(source, /hasRevenueGap/)
assert.match(source, /hasPayoutGap/)
assert.match(page, /monthly\.js\?v=annual-summary-20260807a/)

console.log('annual finance UI coverage regression passed')
