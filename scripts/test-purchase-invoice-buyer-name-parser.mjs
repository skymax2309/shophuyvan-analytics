import assert from 'node:assert/strict'
import { classifyInvoiceDocument, parseInvoiceText } from '../apps/worker-api/src/routes/finance/invoices.js'

const invoice440Text = `
HÓA ĐƠN GIÁ TRỊ GIA TĂNG
Đơn vị bán hàng(Seller):CÔNG TY TNHH THƯƠNG MẠI & XUẤT NHẬP KHẨU QUỐC TẾ VĨNH PHÁT
Mã số thuế(Tax code):0100000000
Họ tên người mua hàng(Buyer's fullname):
Tên đơn vị(Company's name):NGHIÊM CHÍ HUY
Địa chỉ(Address):91/6 Liên Khu
Mã số thuế(Tax code):079084002835
Số(No.):440
Ngày(Date):07/02/2026
Hình thức thanh toán(Payment method):TM/CK
`

const invoice439Text = `
HÓA ĐƠN GIÁ TRỊ GIA TĂNG
Đơn vị bán hàng(Seller):CÔNG TY TNHH THƯƠNG MẠI & XUẤT NHẬP KHẨU QUỐC TẾ VĨNH PHÁT
Mã số thuế(Tax code):0100000000
Họ tên người mua hàng(Buyer's fullname):
Tên đơn vị(Company's name):LƯU THẾ HẢI
Mã số thuế(Tax code):079079009657
Số(No.):439
Ngày(Date):07/02/2026
Hình thức thanh toán(Payment method):TM/CK
`

const inlineBuyerText = `
HÓA ĐƠN GIÁ TRỊ GIA TĂNG
Đơn vị bán hàng(Seller):NHÀ CUNG CẤP A
Mã số thuế(Tax code):0100000000
Người mua: NGUYEN VAN A
Mã số thuế(Tax code):079084002835
Hình thức thanh toán(Payment method):TM/CK
`

const taxOnlyBuyerText = `
HÓA ĐƠN GIÁ TRỊ GIA TĂNG
Đơn vị bán hàng(Seller):NHÀ CUNG CẤP A
Mã số thuế(Tax code):0100000000
Người mua:
Mã số thuế(Tax code):079084002835
Địa chỉ(Address):91/6 Liên Khu
Hình thức thanh toán(Payment method):TM/CK
`

const spInvoiceText = `
CÔNG TY TNHH VẬN CHUYỂN QUỐC TẾ SP
Mã số thuế: 4900890190
Địa chỉ: Số 17/234, đường Chu Văn An, khối 5, Phường Đông Kinh, Tỉnh Lạng Sơn, Việt Nam
Điện thoại: 0978025656
Số tài khoản: 119002923165
Họ tên người mua hàng: Lưu Thế Hải CCCD người mua:
Tên đơn vị: .
Mã số thuế: 079079009657
Địa chỉ: 91/12 Liên Khu 5-11-12, Phường Bình Trị Đông, Thành Phố Hồ Chí Minh, Việt Nam
HÓA ĐƠN GIÁ TRỊ GIA TĂNG
Ngày 25 tháng 03 năm 2026
Mã CQT: 0059221F2DF6034A9AA487A0498D2ECC31
Ký hiệu: 1C26TYY
Số: 00000983
STT Tên hàng hóa, dịch vụ Đơn vị tính Số lượng Đơn giá Thành tiền Thuế suất
1 Đui đèn compac Cái 200,00 20.214,00 4.042.800 8%
`

const taxWithholdingText = `
Tầng 4-5-6, Tòa nhà Capital Place, số 29 đường Liễu Giai, Phường Ngọc Hà, Thành phố Hà Nội
02873082221
LƯU THẾ HẢI
079079009657
Mẫu số(Form No.): 01/CTKT-TMĐT
Ký hiệu(Serial No.): CT/26E
Số (No.): 16758
CHỨNG TỪ KHẤU TRỪ THUẾ ĐỐI VỚI HỘ, CÁ NHÂN CÓ HOẠT ĐỘNG KINH DOANH
TAX WITHHOLDING CERTIFICATE FOR HOUSEHOLDS, BUSINESS INDIVIDUALS
Năm (Year): 2025
`

const parsed440 = parseInvoiceText(invoice440Text)
const parsed439 = parseInvoiceText(invoice439Text)

assert.equal(parsed440.buyer_name, 'NGHIÊM CHÍ HUY')
assert.equal(parsed439.buyer_name, 'LƯU THẾ HẢI')
assert.equal(parseInvoiceText(inlineBuyerText).buyer_name, 'NGUYEN VAN A')
assert.equal(parseInvoiceText(taxOnlyBuyerText).buyer_name, '')
assert.equal(parsed440.buyer_name.includes('Tên đơn vị'), false)
assert.equal(parsed439.buyer_name.includes("Company's name"), false)

const parsedSpInvoice = parseInvoiceText(spInvoiceText)
assert.equal(parsedSpInvoice.invoice_no, '00000983')
assert.equal(parsedSpInvoice.buyer_name, 'Lưu Thế Hải')
assert.notEqual(parsedSpInvoice.invoice_no, '17/234')
assert.notEqual(parsedSpInvoice.buyer_name, '.')

const parsedTaxWithholding = parseInvoiceText(taxWithholdingText)
assert.equal(classifyInvoiceDocument(taxWithholdingText), 'tax_withholding_cert')
assert.equal(parsedTaxWithholding.document_type, 'tax_withholding_cert')
assert.equal(parsedTaxWithholding.invoice_no, '16758')
assert.notEqual(parsedTaxWithholding.invoice_no, '29')

process.stdout.write('purchase invoice buyer-name parser passed\n')
