import assert from 'node:assert/strict'
import { mergeMarketplaceExpenseReadModels, resolveAnnualAdsExpense } from '../apps/worker-api/src/core/finance/annual-summary-core.js'
import { annualAdsRows } from '../apps/worker-api/src/core/finance/annual-summary-expenses-core.js'
import { allocationMonths, calculateConfiguredMonthlyShopCount, calculateCustomOperationCost } from '../apps/worker-api/src/core/operations/cost-core.js'
import { aggregateCampaignRows, dedupeCampaignSnapshotRows } from '../apps/worker-api/src/core/ads/campaign-snapshot-core.js'

const reports = [
  { report_month: '2026-01', platform: 'shopee', shop: 'chihuy1984', gross_revenue: 100000, refund_amount: 10000, total_payout: 70000, fee_total: 20000, fee_ads: 0 },
  { report_month: '2026-01', platform: 'tiktok', shop: '0909128999', gross_revenue: 50000, refund_amount: 0, total_payout: 40000, fee_total: 10000, fee_ads: 0 },
  { report_month: '2026-02', platform: 'lazada', shop: 'kinhdoanhonlinegiasoc@gmail.com', gross_revenue: 40000, refund_amount: 0, total_payout: 30000, fee_total: 10000, fee_ads: 0 },
  { report_month: '2026-02', platform: 'shopee', shop: 'khogiadungcona', gross_revenue: 0, refund_amount: 0, total_payout: 0, fee_total: 0, fee_ads: 0 }
]

const financeRows = [
  { report_month: '2026-01', platform: 'shopee', shop: 'chihuy1984', order_count: 4, missing_cogs_count: 0, cogs: 25000 },
  { report_month: '2026-01', platform: 'tiktok', shop: '0909128999', order_count: 2, missing_cogs_count: 0, cogs: 0 }
]

const operationRows = [
  { report_month: '2026-01', platform: 'shopee', shop: 'chihuy1984', order_count: 4, coverage_count: 1, operation_cost: 1500 },
  { report_month: '2026-01', platform: 'tiktok', shop: '0909128999', order_count: 2, coverage_count: 1, operation_cost: 0 }
]

const adsRows = [
  { report_month: '2026-01', platform: 'shopee', shop: 'chihuy1984', snapshot_count: 31, ads: 8000, ads_coverage: 'full' },
  { report_month: '2026-01', platform: 'tiktok', shop: '0909128999', snapshot_count: 31, ads: 0, ads_coverage: 'full' }
]

const adsFallbackRates = new Map([['lazada', 0.1], ['shopee', 0.1], ['tiktok', 0.1]])
const rows = mergeMarketplaceExpenseReadModels(reports, financeRows, operationRows, adsRows, 'revenue_1_5', adsFallbackRates)

assert.equal(rows[0].revenue, 90000, 'Shopee must retain gross minus refund for report revenue')
assert.equal(rows[0].cogs, 25000, 'COGS must come from Finance Core scope')
assert.equal(rows[0].ads, 8000, 'ADS must come from Finance Core allocation, not reconciliation fee_ads')
assert.equal(rows[0].adsSource, 'actual', 'Full daily ADS coverage must be marked as actual')
assert.equal(rows[0].adsCoverage, 'full', 'Full daily ADS coverage must remain visible to the UI')
assert.equal(rows[0].operationCost, 1500, 'Only non-settlement operating cost is included')
assert.equal(rows[0].tax, 1350, 'Selected 1.5% tax is calculated from reconciled revenue')
assert.equal(rows[0].netProfit, 34150, 'Net profit uses payout minus independent expenses once')

assert.equal(rows[1].cogs, 0, 'Observed zero COGS must remain zero')
assert.equal(rows[1].ads, 0, 'Observed zero ADS must remain zero')
assert.equal(rows[1].adsSource, 'actual', 'A covered zero ADS amount is real, not a fallback')
assert.equal(rows[1].operationCost, 0, 'Observed zero operation cost must remain zero')

assert.equal(rows[2].cogs, null, 'Missing Finance scope must remain null')
assert.equal(rows[2].ads, 4000, 'Missing ADS snapshots must use the approved 10% revenue fallback')
assert.equal(rows[2].adsSource, 'fallback_10pct', 'Fallback ADS must be explicit to the UI')
assert.equal(rows[2].adsCoverage, 'none', 'A missing ADS snapshot has no coverage')
assert.equal(rows[2].operationCost, null, 'Missing operation scope must remain null')
assert.equal(rows[2].netProfit, null, 'Net profit must not be guessed with missing costs')

assert.equal(rows[3].cogs, 0, 'A zero-activity reconciliation row has zero COGS, not missing COGS')
assert.equal(rows[3].ads, 0, 'Zero revenue fallback ADS remains zero')
assert.equal(rows[3].adsSource, 'fallback_10pct', 'Zero fallback ADS must not be confused with observed zero')
assert.equal(rows[3].operationCost, 0, 'A zero-activity reconciliation row has zero independent operation cost')

assert.deepEqual(
  resolveAnnualAdsExpense({ snapshot_count: 31, ads: 0, ads_coverage: 'full' }, 100000, 0.1),
  { ads: 0, adsSource: 'actual', adsCoverage: 'full' },
  'Full coverage with observed zero ADS must remain actual zero'
)
assert.deepEqual(
  resolveAnnualAdsExpense({ snapshot_count: 12, ads: 1200, ads_coverage: 'partial' }, 100000, 0.1),
  { ads: 10000, adsSource: 'fallback_10pct', adsCoverage: 'partial' },
  'Partial daily coverage must use the 10% fallback for the complete report scope'
)
assert.deepEqual(
  resolveAnnualAdsExpense(null, 0, 0.1),
  { ads: 0, adsSource: 'fallback_10pct', adsCoverage: 'none' },
  'Zero revenue still needs an explicit fallback source, not an observed-zero source'
)

const partialCoverage = annualAdsRows([
  { platform: 'shopee', shop: 'chihuy1984', snapshot_date: '2026-01-01', campaign_id: 'all_cpc_ads_daily:shop', campaign_type: 'shop_level_cpc_daily', updated_at: '2026-01-01T08:00:00Z', spend: 100 },
  { platform: 'shopee', shop: 'chihuy1984', snapshot_date: '2026-01-02', campaign_id: 'all_cpc_ads_daily:shop', campaign_type: 'shop_level_cpc_daily', updated_at: '2026-01-02T08:00:00Z', spend: 200 }
], [{ report_month: '2026-01', platform: 'shopee', shop: 'chihuy1984', from: '2026-01-01', to: '2026-01-31' }])
assert.deepEqual(
  partialCoverage,
  [{ report_month: '2026-01', platform: 'shopee', shop: 'chihuy1984', snapshot_count: 2, ads: 300, ads_coverage: 'partial', ads_coverage_days: 2, ads_expected_days: 31 }],
  'ADS snapshots must retain daily coverage instead of treating any snapshot as full-period actual'
)

const configuredShops = [
  { platform: 'lazada', shop: 'kinhdoanhonlinegiasoc@gmail.com' },
  { platform: 'shopee', shop: 'chihuy1984' },
  { platform: 'shopee', shop: 'chihuy2309' },
  { platform: 'shopee', shop: 'khogiadungcona' },
  { platform: 'shopee', shop: 'phambich2312' },
  { platform: 'tiktok', shop: '0909128999' }
]
assert.equal(calculateConfiguredMonthlyShopCount(configuredShops), 6, 'Fixed operation cost must use all six configured shops even when a shop has no orders')
assert.equal(allocationMonths('2026-01-01', '2026-01-31'), 1, 'A full 31-day calendar month must count as exactly one monthly allocation')
assert.equal(calculateCustomOperationCost({ calc_type: 'per_month', cost_value: 18000000 }, { months: 1, shop_ratio: 1 / 6 }), 3000000, 'Global monthly Cost Setting must be allocated by configured shop count')
assert.equal(calculateCustomOperationCost({ calc_type: 'per_order', cost_value: 1000 }, { total_orders: 4, months: 1, shop_ratio: 1 }), 4000, 'Per-order Cost Setting must use normal order count')
assert.deepEqual(
  aggregateCampaignRows(dedupeCampaignSnapshotRows([
    { platform: 'shopee', shop: 'a', snapshot_date: '2026-02-01', campaign_id: 'all_cpc_ads_daily:a', campaign_type: 'shop_level_cpc_daily', updated_at: '2026-02-01T10:00:00Z', spend: 100 },
    { platform: 'shopee', shop: 'a', snapshot_date: '2026-02-01', campaign_id: 'campaign-1', updated_at: '2026-02-01T09:00:00Z', spend: 70 }
  ])).map(row => row.spend),
  [100],
  'Shop-level ADS snapshot must replace campaign sum for the same shop-day'
)

console.log('annual finance expense mapping regression passed')
