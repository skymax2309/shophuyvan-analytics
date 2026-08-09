import assert from 'node:assert/strict'
import {
  calculateMarketplaceReportRevenue,
  selectCanonicalAnnualReportRows,
  summarizeAnnualRows
} from '../apps/worker-api/src/core/finance/annual-summary-core.js'

const sourceRows = [
  {
    revenue: 90000,
    payout: 70000,
    marketplaceFee: 20000,
    ads: 8000,
    refund: 10000,
    cogs: 25000,
    operationCost: 1500,
    tax: 1350
  },
  {
    revenue: null,
    payout: null,
    marketplaceFee: null,
    ads: null,
    refund: null,
    cogs: null,
    operationCost: null,
    tax: null
  }
]

const summary = summarizeAnnualRows(sourceRows, 'marketplace', 'revenue_1_5')
assert.equal(summary.revenue, 90000, 'Observed revenue subtotal must remain visible')
assert.deepEqual(summary.coverage.revenue, {
  status: 'partial',
  observed: 1,
  total: 2,
  missing: 1,
  basis: 'loaded_reports'
})
assert.equal(summary.netProfit, null, 'Net profit must remain fail-closed when any required row is missing')

const undefinedSummary = summarizeAnnualRows([
  sourceRows[0],
  { ...sourceRows[0], revenue: undefined }
], 'marketplace', 'revenue_1_5')
assert.equal(undefinedSummary.revenue, 90000, 'Undefined revenue must be treated as missing, not NaN')
assert.equal(undefinedSummary.coverage.revenue.status, 'partial')

const zeroSummary = summarizeAnnualRows([{ ...sourceRows[0], revenue: 0, refund: 0 }], 'marketplace', 'none')
assert.equal(zeroSummary.revenue, 0, 'Observed zero must not be changed to null')
assert.equal(zeroSummary.coverage.revenue.status, 'full')

const shopeeGolden = [
  [37432619, 670000, 36762619],
  [29554841, 817000, 28737841],
  [19181517, 145000, 19036517]
]
for (const [gross_revenue, refund_amount, expected] of shopeeGolden) {
  assert.equal(
    calculateMarketplaceReportRevenue({ platform: 'shopee', gross_revenue, refund_amount }),
    expected,
    'Shopee gross minus refund must match the Summary workbook revenue'
  )
}

const canonicalReports = selectCanonicalAnnualReportRows([
  {
    id: 1035,
    report_month: '2026-07',
    platform: 'shopee',
    shop: 'chihuy1984',
    file_name: 'shopee_chihuy1984_doanhthu_202607.xlsx',
    content_type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    storage_status: 'ready',
    gross_revenue: 37432619,
    refund_amount: 670000,
    total_payout: 26506352,
    fee_total: 9704827
  },
  {
    id: 1082,
    report_month: '2026-07',
    platform: 'Shopee',
    shop: 'CHIHUY1984',
    file_name: 'monthly_report_20260701.pdf',
    content_type: 'application/pdf',
    storage_status: 'ready',
    gross_revenue: 38183343,
    refund_amount: 670000,
    total_payout: 26506352,
    fee_total: 7452919
  },
  {
    id: 1083,
    report_month: '2026-07',
    platform: 'shopee',
    shop: 'chihuy2309',
    file_name: 'monthly_report_20260701.pdf',
    content_type: 'application/pdf',
    storage_status: 'ready',
    gross_revenue: 30287320,
    refund_amount: 817000,
    total_payout: 20312317,
    fee_total: 6226003
  }
])
assert.equal(canonicalReports.length, 2, 'Annual Finance must expose one canonical report per month/platform/shop')
assert.equal(canonicalReports[0].id, 1082, 'Shopee original monthly PDF must replace the secondary workbook in the annual read-model')
assert.equal(canonicalReports[1].id, 1083, 'A distinct shop in the same month must remain visible')
assert.equal(
  canonicalReports.reduce((sum, row) => sum + calculateMarketplaceReportRevenue(row), 0),
  66983663,
  'Annual revenue must not add the secondary workbook on top of the official PDF'
)

console.log('annual finance summary coverage regression passed')
