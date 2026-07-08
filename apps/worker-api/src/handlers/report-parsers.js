// ════════════════════════════════════════════════════════════════════
// HELPERS — Parse từng loại báo cáo
// ════════════════════════════════════════════════════════════════════

function detectReportMonth(filename) {
  // 1. Chỉ bắt các năm bắt đầu bằng 20 (như 2024, 2025, 2026) chống nhầm SĐT
  const m1 = filename.match(/(20\d{2})-(\d{2})/)
  if (m1) return `${m1[1]}-${m1[2]}`

  const m3 = filename.match(/(20\d{2})_(\d{2})/)
  if (m3) return `${m3[1]}-${m3[2]}`

  // 2. Bắt định dạng YYYYMMDD (ví dụ: _20260308) ưu tiên nằm sau dấu gạch dưới
  const m4 = filename.match(/_(20\d{2})(\d{2})(\d{2})(?:_|\.|$)/)
  if (m4) {
    let y = parseInt(m4[1]), mo = parseInt(m4[2]) - 1
    if (mo < 1) { mo = 12; y-- }
    return `${y}-${String(mo).padStart(2, "0")}`
  }

  // 3. Bắt định dạng YYYYMM (ví dụ: _202602)
  const m2 = filename.match(/_(20\d{2})(\d{2})(?:_|\.|$)/)
  if (m2) return `${m2[1]}-${m2[2]}`
  
  // 4. Fallback cuối cùng cho YYYYMM liền nhau mà không có gạch dưới (VD: 202601.pdf)
  const m5 = filename.match(/(20\d{2})(\d{2})(?!\d)/)
  if (m5) return `${m5[1]}-${m5[2]}`

  // Fallback: tháng hiện tại
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`
}

// Extract text từ PDF (dùng text decoder cơ bản — Worker không có pdf-parse)
// Cloudflare Worker có thể đọc text layer của PDF nếu không bị encrypt
async function extractPdfText(bytes) {
  try {
    const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes)
    // Tìm các chuỗi text trong PDF (giữa BT...ET blocks)
    const matches = []
    const re = /\(([^)]{1,200})\)/g
    let m
    while ((m = re.exec(text)) !== null) {
      const s = m[1].replace(/\\n/g, "\n").replace(/\\r/g, "").trim()
      if (s.length > 1) matches.push(s)
    }
    return matches.join("\n")
  } catch {
    return ""
  }
}

async function extractExcelText(arrayBuffer) {
  // Trả về raw bytes để parse bên ngoài
  // Worker không có thư viện xlsx — dùng cách khác: client parse rồi gửi JSON
  return ""
}

function parseMoneyValue(value) {
  const text = String(value || '').replace(/[₫đ\s]/gi, '').trim()
  if (!text) return 0
  if (text.includes(',') && /\.\d{2}$/.test(text)) {
    return Math.round(Number(text.replace(/,/g, '')) || 0)
  }
  if (text.includes('.') && /,\d{2}$/.test(text)) {
    return Math.round(Number(text.replace(/\./g, '').replace(',', '.')) || 0)
  }
  return parseInt(text.replace(/[,.]/g, ''), 10) || 0
}

function moneyValues(segment = '') {
  const values = []
  const re = /(?:^|[^\d])(\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{2})?)(?=\s*(?:₫|đ)?(?:\D|$))/gi
  let match
  while ((match = re.exec(segment)) !== null) values.push(parseMoneyValue(match[1]))
  return values.filter(value => value > 0)
}

function moneyValuesAfterLabel(text = '', label, windowSize = 260) {
  const values = []
  const re = new RegExp(label, 'gi')
  let match
  while ((match = re.exec(text)) !== null) {
    const start = match.index + match[0].length
    const nearby = moneyValues(text.slice(start, start + windowSize))
    if (nearby.length) values.push(nearby[0])
  }
  return values
}

function firstMoneyAfterLabel(text, label, windowSize = 260) {
  return moneyValuesAfterLabel(text, label, windowSize)[0] || 0
}

function firstLooseMoneyAfterLabel(text = '', label, windowSize = 90) {
  const re = new RegExp(label, 'gi')
  let match
  while ((match = re.exec(text)) !== null) {
    const start = match.index + match[0].length
    const segment = text.slice(start, start + windowSize)
    // Một số hóa đơn Shopee ghi VAT nhỏ như 800đ, không có dấu nghìn nên cần bắt riêng.
    const amount = segment.match(/-?\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{2})?|-?\d{3,}/)
    if (amount) return parseMoneyValue(amount[0])
  }
  return 0
}

function lastMoneyAfterLabel(text, label, windowSize = 260) {
  const values = moneyValuesAfterLabel(text, label, windowSize)
  return values.length ? values[values.length - 1] : 0
}

function cleanReportText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim()
}

function normalizeAccountOwnerName(value) {
  return cleanReportText(value)
    .replace(/\s+(?:TP\.?\s*Hồ Chí Minh|Ho Chi Minh|Tel:|BANK:|Mã gian hàng:).*$/i, '')
    .replace(/[.,;:\-\s]+$/g, '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toUpperCase()
    .trim()
}

function detectAccountOwnerName(text = '') {
  const source = String(text || '')
  const patterns = [
    /Tên chủ tài khoản\s*:?\s*([^\n\r]+)/i,
    /Ten chu tai khoan\s*:?\s*([^\n\r]+)/i,
    /Client Name\s*:?\s*([^\n\r]+)/i
  ]
  for (const pattern of patterns) {
    const match = source.match(pattern)
    const owner = normalizeAccountOwnerName(match?.[1] || '')
    if (owner) return owner
  }
  return ''
}

function attachReportMetadata(parsed, text = '') {
  if (!parsed || !Object.keys(parsed).length) return parsed
  const owner = detectAccountOwnerName(text)
  if (!owner) return parsed
  return {
    ...parsed,
    account_owner_name: owner,
    account_owner_source: 'pdf_text'
  }
}

// ── Detect loại hóa đơn + parse tương ứng ────────────────────────────
function autoDetectAndParse(text, platform, reportType) {
  let parsed = {}

  // Shopee VAT Invoice (do Công ty TNHH Shopee xuất)
  if (text.includes("CÔNG TY TNHH SHOPEE") || text.includes("1K26TAC")) {
    parsed = parseShopeeExpenseInvoice(text)
    return attachReportMetadata(parsed, text)
  }
  // Fallback theo reportType từ tên file (phi-dau-thau, phi-san, phi-rut-tien)
  if (reportType && reportType.startsWith("phi-") && platform === "shopee") {
    parsed = parseShopeeExpenseInvoice(text)
    return attachReportMetadata(parsed, text)
  }
  // TikTok Tax Invoice
  if (text.includes("TIKTOK PTE") || text.includes("VNEC") || text.includes("Tokgistic")) {
    parsed = parseTiktokExpenseInvoice(text)
    return attachReportMetadata(parsed, text)
  }
  // Lazada doanh thu — ưu tiên check report_type=income TRƯỚC
  // vì file doanh thu cũng chứa "VN33W4TIY8" (mã gian hàng)
  if (platform === "lazada" && reportType === "income") {
    parsed = parseLazadaReport(text)
    return attachReportMetadata(parsed, text)
  }
  // Lazada hóa đơn chi phí / ADS
  if (text.includes("RECESS") || text.includes("VN33W4TIY8")) {
    const isAds = text.includes("Tài Trợ Hiển Thị") || text.includes("Tài trợ Hiển Thị") ||
                  text.includes("Sponsored") || text.includes("tài trợ hiển thị")
    parsed = parseLazadaExpenseInvoice(text, isAds)
    return attachReportMetadata(parsed, text)
  }
  // Shopee doanh thu
  if (platform === "shopee") return attachReportMetadata(parseShopeeReport(text), text)
  if (platform === "lazada") return attachReportMetadata(parseLazadaReport(text), text)
  return {}
}

// Shopee VAT Invoice — hóa đơn chi phí (phí HH, phí giao dịch, PiShip, đấu thầu, rút tiền...)
function parseShopeeExpenseInvoice(text) {
  const sub = lastMoneyAfterLabel(text, "Cộng tiền hàng")
  // Hóa đơn Shopee có cả tiêu đề cột "Tiền thuế GTGT"; lấy lần cuối để tránh nhầm sang dòng hàng.
  const vat = firstLooseMoneyAfterLabel(text, "Tiền thuế GTGT \\(VAT amount\\):|VAT amount\\):")
    || lastMoneyAfterLabel(text, "Tiền thuế GTGT")
  const total = lastMoneyAfterLabel(text, "Tổng cộng tiền thanh toán|Total Payment")

  const commission  = findAmtLine(text, "Phí hoa hồng cố định")
  const transaction = findAmtLine(text, "Phí xử lý giao dịch")
  const piship      = findAmtLine(text, "Phí dịch vụ PiShip")
  const withdrawal  = findAmtLine(text, "Phí rút tiền")
  const ads_line    = findAmtLine(text, "Phí dịch vụ đấu thầu")
  // fee_service: chỉ lấy "Phí dịch vụ" thuần, không lấy PiShip và đấu thầu
  const service     = findAmtLine(text, "Phí dịch vụ(?! PiShip)(?! đấu thầu)")
  const ads         = ads_line > 0 ? (sub > 0 ? sub : ads_line) : 0

  return {
    gross_revenue: 0, refund_amount: 0, net_product_revenue: 0,
    platform_subsidy: 0, seller_voucher: 0, co_funded_voucher: 0,
    shipping_net: 0,
    fee_commission:  commission,
    fee_payment:     transaction,
    fee_service:     service,
    fee_affiliate:   0,
    fee_piship_sfr:  piship,
    fee_handling:    withdrawal,
    fee_ads:         ads,
    fee_total:       sub > 0 ? sub : (commission + transaction + service + piship + ads + withdrawal),
    compensation:    0,
    tax_vat:         vat,
    tax_pit:         0,
    tax_total:       vat,
    total_payout:    -total,
  }
}

// TikTok Tax Invoice — hóa đơn chi phí platform + logistics
function parseTiktokExpenseInvoice(text) {
  const findAmt = (label) => firstMoneyAfterLabel(text, label, 180)

  const sub   = firstMoneyAfterLabel(text, "Subtotal \\(excluding Tax\\)")
  const tax   = firstMoneyAfterLabel(text, "Total Tax")
  const total = firstMoneyAfterLabel(text, "Total Amount")

  const isLogistics = text.includes("Tokgistic") || text.includes("Logistics fee") || text.includes("delivery shipping fee")
  const commission  = text.includes("commission fee") ? findAmt("TikTok Shop commission fee") : 0
  const transaction = text.includes("Transaction fee") ? findAmt("Transaction fee") : 0
  const sfr         = text.includes("SFR service fee") ? findAmt("SFR service fee") : 0
  const handling    = text.includes("Order Processing Fee") ? findAmt("Order Processing Fee") : 0
  const shipping    = isLogistics ? sub : 0

  return {
    gross_revenue: 0, refund_amount: 0, net_product_revenue: 0,
    platform_subsidy: 0, seller_voucher: 0, co_funded_voucher: 0,
    shipping_net: isLogistics ? -shipping : 0,
    fee_commission:  commission,
    fee_payment:     transaction,
    fee_service:     sfr,
    fee_affiliate:   0,
    fee_piship_sfr:  sfr,
    fee_handling:    handling,
    fee_total:       sub,
    compensation:    0,
    tax_vat:         tax,
    tax_pit:         0,
    tax_total:       tax,
    total_payout:    -total,
  }
}

// Lazada VAT Invoice (do RECESS xuất) — Chi Phí hoặc ADS
function parseLazadaExpenseInvoice(text, isAds = false) {
  text = text.normalize("NFC")

  const findLine = (label) => {
    return firstMoneyAfterLabel(text, label, 160)
  }

  // Lấy số tiền đã bao gồm thuế — "Tổng cộng tiền hàng (Total payment)"
  const total = lastMoneyAfterLabel(text, "Tổng cộng tiền hàng|Total payment")
  const vat   = lastMoneyAfterLabel(text, "Tiền thuế GTGT")
  const sub   = lastMoneyAfterLabel(text, "Cộng tiền hàng")

  // Đọc tháng từ nội dung PDF — VD: "tháng 02/2026" hoặc "02/2026"
  let reportMonthFromContent = ""
  const mMonth = text.match(/tháng\s+(\d{1,2})\/(\d{4})/i)
  if (mMonth) {
    reportMonthFromContent = `${mMonth[2]}-${mMonth[1].padStart(2, "0")}`
  }

  if (isAds) {
    // Hóa đơn ADS — Phí Dịch Vụ Tài Trợ Hiển Thị
    const ads = findLine("Phí Dịch Vụ Tài Trợ Hiển Thị") || sub || (total - vat)
    return {
      gross_revenue: 0, refund_amount: 0, net_product_revenue: 0,
      platform_subsidy: 0, seller_voucher: 0, co_funded_voucher: 0,
      shipping_net:   0,
      fee_commission: 0,
      fee_payment:    0,
      fee_service:    0,
      fee_affiliate:  0,
      fee_piship_sfr: 0,
      fee_handling:   0,
      fee_ads:        ads,
      fee_total:      ads,
      compensation:   0,
      tax_vat:        vat,
      tax_pit:        0,
      tax_total:      vat,
      total_payout:   -total,
      _report_month:  reportMonthFromContent,
      _invoice_type:  "ads",
    }
  }

  // Hóa đơn Chi Phí — Phí Xử lý, Phí Vận Chuyển, Phí Cố Định
  const handling   = findLine("Phí Xử lý đơn hàng")
  const shipping   = findLine("Phí Vận Chuyển")
  const commission = findLine("Phí Cố Định")

  return {
    gross_revenue: 0, refund_amount: 0, net_product_revenue: 0,
    platform_subsidy: 0, seller_voucher: 0, co_funded_voucher: 0,
    shipping_net:   0,
    fee_commission: commission,
    fee_payment:    shipping,
    fee_service:    0,
    fee_affiliate:  0,
    fee_piship_sfr: 0,
    fee_handling:   handling,
    fee_ads:        0,
    fee_total:      sub > 0 ? sub : (handling + shipping + commission),
    compensation:   0,
    tax_vat:        vat,
    tax_pit:        0,
    tax_total:      vat,
    total_payout:   -total,
    _report_month:  reportMonthFromContent,
    _invoice_type:  "expense",
  }
}

function findAmtLine(text, label) {
  const re = new RegExp(label, "i")
  const m = text.match(re)
  if (!m) return 0
  return firstMoneyAfterLabel(text.slice(m.index), label, 260)
}

// ── Parser Shopee PDF ────────────────────────────────────────────────
function parseShopeeReport(text) {
  const n = (pattern) => {
    const m = text.match(pattern)
    return m ? parseFloat(m[1].replace(/[,\.]/g, "").replace(/(\d+)$/, "$1")) : 0
  }

  // Tìm số sau label — cần xử lý format số VNĐ
  const findNum = (label) => {
    const re = new RegExp(label + "[\\s\\S]{0,50}?([\\d,\\.]+)")
    const m = text.match(re)
    if (!m) return 0
    return parseInt(m[1].replace(/[,.]/g, "").replace(/(\d+)$/, (s) => s)) || 0
  }

  const gross_revenue       = findNum("Giá sản phẩm")
  const refund_amount       = findNum("Số tiền hoàn lại")
  const platform_subsidy    = findNum("Sản phẩm được trợ giá từ Shopee")
  const co_funded_voucher   = findNum("Mã ưu đãi Đồng Tài Trợ do Người Bán chịu")
  const fee_commission      = findNum("Phí cố định")
  const fee_service         = findNum("Phí Dịch Vụ")
  const fee_payment         = findNum("Phí thanh toán")
  const fee_affiliate       = findNum("Phí hoa hồng Tiếp thị liên kết")
  const fee_piship_sfr      = findNum("Phí dịch vụ PiShip")
  const fee_handling        = 0
  const fee_ads             = 0
  // Phí vận chuyển trả hàng — 2 loại riêng biệt
  const shipping_return     = findNum("Phí vận chuyển trả hàng \\(đơn Trả hàng")
  const shipping_failed     = findNum("Phí vận chuyển trả hàng \\(đơn giao không thành công")
  const fee_total           = fee_commission + fee_service + fee_payment + fee_affiliate + fee_piship_sfr
  const tax_vat             = findNum("Thuế GTGT")
  const tax_pit             = findNum("Thuế TNCN")
  const tax_total           = tax_vat + tax_pit
  const total_payout        = findNum("Tổng thanh toán đã chuyển")
  const net_product_revenue = gross_revenue - refund_amount + platform_subsidy - co_funded_voucher

  return {
    gross_revenue, refund_amount, net_product_revenue,
    platform_subsidy, seller_voucher: 0, co_funded_voucher,
    shipping_net:    -(shipping_return + shipping_failed),
    shipping_return: shipping_return,
    shipping_failed: shipping_failed,
    fee_commission, fee_payment, fee_service,
       fee_affiliate, fee_piship_sfr, fee_handling, fee_ads, fee_total,
    compensation: 0,
    tax_vat, tax_pit, tax_total,
    total_payout,
  }
}

// ── Parser Lazada PDF ────────────────────────────────────────────────
function parseLazadaReport(text) {
  const findNum = (label) => {
    const re = new RegExp(label + "[\\s\\S]{0,80}?([\\d,\\.]+(?:\\.\\d{2})?)")
    const m = text.match(re)
    if (!m) return 0
    return parseFloat(m[1].replace(/,/g, "")) || 0
  }

  const gross_revenue  = findNum("Giá trị sản phẩm")
  const fee_commission = findNum("Phí cố định")
  const fee_service    = findNum("Phí xử lý đơn hàng")
  const fee_handling   = 0
  const shipping_net   = findNum("Điều chỉnh phí vận chuyển chênh lệch")
  const compensation   = findNum("Bồi thường đơn hàng thất lạc")
  const tax_vat        = findNum("Thuế GTGT nhà bán hàng")
  const tax_pit        = findNum("Thuế TNCN nhà bán hàng")
  const tax_total      = tax_vat + tax_pit
  const total_payout   = findNum("Tổng thanh toán")
  // fee_total = tổng tất cả khoản bị trừ = gross - payout (gồm phí + thuế)
  const fee_total      = gross_revenue - total_payout

  return {
    gross_revenue, refund_amount: 0, net_product_revenue: gross_revenue,
    platform_subsidy: 0, seller_voucher: 0, co_funded_voucher: 0,
    shipping_net: -shipping_net,
    fee_commission, fee_payment: 0, fee_service,
    fee_affiliate: 0, fee_piship_sfr: 0, fee_handling, fee_total,
    compensation,
    tax_vat, tax_pit, tax_total,
    total_payout,
  }
}

function reportNumberOrNull(data, key) {
  if (!data || !Object.prototype.hasOwnProperty.call(data, key)) return null
  const value = data[key]
  if (value === null || value === undefined || value === '') return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

// ── Parser TikTok (Excel đã được client convert sang JSON) ───────────
function parseTiktokReport(data = {}) {
  return {
    _month: data._month || '',
    _parse_status: data._parse_status || 'legacy_unverified',
    _template_language: data._template_language || '',
    _recognized_fields: Array.isArray(data._recognized_fields) ? data._recognized_fields : [],
    _missing_fields: Array.isArray(data._missing_fields) ? data._missing_fields : [],
    _source_total_fees: reportNumberOrNull(data, '_source_total_fees'),
    gross_revenue:       reportNumberOrNull(data, 'gross_revenue'),
    refund_amount:       reportNumberOrNull(data, 'refund_amount'),
    net_product_revenue: reportNumberOrNull(data, 'net_product_revenue'),
    platform_subsidy:    reportNumberOrNull(data, 'platform_subsidy'),
    seller_voucher:      reportNumberOrNull(data, 'seller_voucher'),
    co_funded_voucher:   reportNumberOrNull(data, 'co_funded_voucher'),
    shipping_net:        reportNumberOrNull(data, 'shipping_net'),
    fee_commission:      reportNumberOrNull(data, 'fee_commission'),
    fee_payment:         reportNumberOrNull(data, 'fee_payment'),
    fee_service:         reportNumberOrNull(data, 'fee_service'),
    fee_affiliate:       reportNumberOrNull(data, 'fee_affiliate'),
    fee_piship_sfr:      reportNumberOrNull(data, 'fee_piship_sfr'),
    fee_handling:        reportNumberOrNull(data, 'fee_handling'),
    fee_ads:             reportNumberOrNull(data, 'fee_ads'),
    fee_total:           reportNumberOrNull(data, 'fee_total'),
    compensation:        reportNumberOrNull(data, 'compensation'),
    tax_vat:             reportNumberOrNull(data, 'tax_vat'),
    tax_pit:             reportNumberOrNull(data, 'tax_pit'),
    tax_total:           reportNumberOrNull(data, 'tax_total'),
    total_payout:        reportNumberOrNull(data, 'total_payout'),
  }
}

export { detectReportMonth, extractPdfText, autoDetectAndParse,
         parseShopeeReport, parseLazadaReport, parseTiktokReport,
         parseShopeeExpenseInvoice, parseTiktokExpenseInvoice,
         parseLazadaExpenseInvoice, findAmtLine, reportNumberOrNull,
         detectAccountOwnerName, normalizeAccountOwnerName }
