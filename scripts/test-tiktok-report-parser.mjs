import assert from 'node:assert/strict'
import {
  detectAccountOwnerName,
  parseTiktokExpenseInvoice,
  parseTiktokReport,
  reportNumberOrNull
} from '../apps/worker-api/src/handlers/report-parsers.js'
import { uploadReport } from '../apps/worker-api/src/routes/reports/index.js'

const platformInvoice = `Tax Invoice
TIKTOK PTE. LTD.
-Order Processing Fee 1.080.409₫ 170.591₫ 1.251.000₫
-SFR service fee 719.938₫ 113.674₫ 833.612₫
-TikTok Shop commission fee 3.372.045₫ 532.428₫ 3.904.473₫
-Transaction fee 1.669.976₫ 263.680₫ 1.933.656₫
Subtotal (excluding Tax) 6.842.368₫
Total Tax 1.080.373₫
Total Amount 7.922.741₫`

const logisticsInvoice = `Tax Invoice
Tokgistic Pte. Ltd.
-Domestic delivery shipping fee 1.579.677₫ 249.423₫ 1.829.100₫
Subtotal (excluding Tax) 1.579.677₫
Total Tax 249.423₫
Total Amount 1.829.100₫`

const platform = parseTiktokExpenseInvoice(platformInvoice)
assert.equal(platform.fee_total, 6842368)
assert.equal(platform.tax_total, 1080373)
assert.equal(platform.total_payout, -7922741)

const logistics = parseTiktokExpenseInvoice(logisticsInvoice)
assert.equal(logistics.shipping_net, -1579677)
assert.equal(logistics.tax_total, 249423)
assert.equal(logistics.total_payout, -1829100)

const parsed = parseTiktokReport({
  _parse_status: 'partial',
  _recognized_fields: ['gross_revenue'],
  _missing_fields: ['fee_commission'],
  gross_revenue: 0,
  fee_commission: null
})

assert.equal(parsed.gross_revenue, 0)
assert.equal(parsed.fee_commission, null)
assert.equal(parsed._parse_status, 'partial')
assert.deepEqual(parsed._missing_fields, ['fee_commission'])
assert.equal(reportNumberOrNull(parsed, 'gross_revenue'), 0)
assert.equal(reportNumberOrNull(parsed, 'fee_commission'), null)
assert.equal(reportNumberOrNull({}, 'gross_revenue'), null)
assert.equal(detectAccountOwnerName('Tên chủ tài khoản : NGHIEM CHI HUY\nTài khoản ngân hàng'), 'NGHIEM CHI HUY')
assert.equal(detectAccountOwnerName('Tax Invoice\nClient Name: NGHIÊM CHÍ HUY\nTax Number: 079084002835'), 'NGHIEM CHI HUY')

const emptyPdfForm = new FormData()
emptyPdfForm.append('file', new File(['not a readable PDF'], 'tiktok-empty.pdf', {
  type: 'application/pdf'
}))
emptyPdfForm.append('platform', 'tiktok')
emptyPdfForm.append('shop', '0909128999')
emptyPdfForm.append('report_type', 'expense')
const emptyPdfResponse = await uploadReport(new Request('https://worker.test/api/upload-report', {
  method: 'POST',
  body: emptyPdfForm
}), {}, {})
assert.equal(emptyPdfResponse.status, 422)
assert.equal((await emptyPdfResponse.json()).error, 'pdf_text_missing')
