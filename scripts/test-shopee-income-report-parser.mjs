import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { normalizeShopeeIncomeReport } from '../apps/worker-api/src/handlers/shopee-income-report.js'

const parserSource = fs.readFileSync('apps/fe/js/reports/shopee-income-parser.js', 'utf8')
const context = { window: {} }
vm.createContext(context)
vm.runInContext(parserSource, context)

const rows = [
  ['1. Tổng doanh thu', null, null, 36762619],
  [null, 'Số tiền hoàn lại', -670000, null],
  ['Phụ phí', null, null, -9704827],
  ['Thuế', null, null, -551440],
  ['3. Tổng số tiền', null, null, 26506352]
]
const parsed = context.window.ShopeeIncomeParser.parseSummaryRows(rows)
assert.deepEqual(JSON.parse(JSON.stringify(parsed)), {
  gross_revenue: 37432619,
  refund_amount: 670000,
  fee_total: 9704827,
  tax_total: 551440,
  total_payout: 26506352,
  _parse_status: 'complete',
  _parser: 'shopee_income_summary_v1'
})

assert.deepEqual(normalizeShopeeIncomeReport(parsed), JSON.parse(JSON.stringify(parsed)))
assert.throws(
  () => normalizeShopeeIncomeReport({ gross_revenue: 100, refund_amount: null, fee_total: 20, total_payout: 80 }),
  /shopee_income_required_fields_missing/
)

const uploadRoute = fs.readFileSync('apps/worker-api/src/routes/reports/index.js', 'utf8')
assert.match(uploadRoute, /platformKey === 'shopee'/)
assert.match(uploadRoute, /normalizeShopeeIncomeReport/)
assert.match(uploadRoute, /income_parser_not_matched/)

console.log('shopee income report parser regression passed')
