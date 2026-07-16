import assert from 'node:assert/strict'
import { mergeMarketplaceExpenseReadModels } from '../apps/worker-api/src/core/finance/annual-summary-core.js'

const reports = [
  { report_month: '2026-01', platform: 'shopee', shop: 'chihuy1984', gross_revenue: 100000, refund_amount: 10000, total_payout: 70000, fee_total: 20000, fee_ads: 0 },
  { report_month: '2026-01', platform: 'tiktok', shop: '0909128999', gross_revenue: 50000, refund_amount: 0, total_payout: 40000, fee_total: 10000, fee_ads: 0 },
  { report_month: '2026-02', platform: 'lazada', shop: 'kinhdoanhonlinegiasoc@gmail.com', gross_revenue: 40000, refund_amount: 0, total_payout: 30000, fee_total: 10000, fee_ads: 0 },
  { report_month: '2026-02', platform: 'shopee', shop: 'khogiadungcona', gross_revenue: 0, refund_amount: 0, total_payout: 0, fee_total: 0, fee_ads: 0 }
]

const financeRows = [
  { report_month: '2026-01', platform: 'shopee', shop: 'chihuy1984', order_count: 4, missing_cogs_count: 0, cogs: 25000, ads: 8000 },
  { report_month: '2026-01', platform: 'tiktok', shop: '0909128999', order_count: 2, missing_cogs_count: 0, cogs: 0, ads: 0 }
]

const operationRows = [
  { report_month: '2026-01', platform: 'shopee', shop: 'chihuy1984', order_count: 4, operation_cost: 1500 },
  { report_month: '2026-01', platform: 'tiktok', shop: '0909128999', order_count: 2, operation_cost: 0 }
]

const rows = mergeMarketplaceExpenseReadModels(reports, financeRows, operationRows, 'revenue_1_5')

assert.equal(rows[0].revenue, 90000, 'Shopee must retain gross minus refund for report revenue')
assert.equal(rows[0].cogs, 25000, 'COGS must come from Finance Core scope')
assert.equal(rows[0].ads, 8000, 'ADS must come from Finance Core allocation, not reconciliation fee_ads')
assert.equal(rows[0].operationCost, 1500, 'Only non-settlement operating cost is included')
assert.equal(rows[0].tax, 1350, 'Selected 1.5% tax is calculated from reconciled revenue')
assert.equal(rows[0].netProfit, 34150, 'Net profit uses payout minus independent expenses once')

assert.equal(rows[1].cogs, 0, 'Observed zero COGS must remain zero')
assert.equal(rows[1].ads, 0, 'Observed zero ADS must remain zero')
assert.equal(rows[1].operationCost, 0, 'Observed zero operation cost must remain zero')

assert.equal(rows[2].cogs, null, 'Missing Finance scope must remain null')
assert.equal(rows[2].ads, null, 'Missing ADS scope must remain null')
assert.equal(rows[2].operationCost, null, 'Missing operation scope must remain null')
assert.equal(rows[2].netProfit, null, 'Net profit must not be guessed with missing costs')

assert.equal(rows[3].cogs, 0, 'A zero-activity reconciliation row has zero COGS, not missing COGS')
assert.equal(rows[3].ads, 0, 'A zero-activity reconciliation row has zero ADS, not missing ADS')
assert.equal(rows[3].operationCost, 0, 'A zero-activity reconciliation row has zero independent operation cost')

console.log('annual finance expense mapping regression passed')
