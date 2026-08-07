(function (root, factory) {
  const api = factory()
  if (root) root.ShopeeIncomeParser = api
  if (typeof module === 'object' && module.exports) module.exports = api
})(typeof window !== 'undefined' ? window : globalThis, function () {
  function normalizeLabel(value) {
    return String(value ?? '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim()
  }

  function rowNumber(row, label) {
    const expected = normalizeLabel(label)
    if (!Array.isArray(row) || !row.some(cell => normalizeLabel(cell) === expected)) return null
    for (let index = row.length - 1; index >= 0; index -= 1) {
      const value = row[index]
      if (value === null || value === undefined || value === '') continue
      const number = Number(String(value).replace(/,/g, ''))
      if (Number.isFinite(number)) return number
    }
    return null
  }

  function summaryNumber(rows, label) {
    for (const row of rows || []) {
      const value = rowNumber(row, label)
      if (value !== null) return value
    }
    return null
  }

  function parseSummaryRows(rows) {
    const netRevenue = summaryNumber(rows, '1. Tổng doanh thu')
    const refund = summaryNumber(rows, 'Số tiền hoàn lại')
    const marketplaceFee = summaryNumber(rows, 'Phụ phí')
    const tax = summaryNumber(rows, 'Thuế')
    const payout = summaryNumber(rows, '3. Tổng số tiền')
    const required = [netRevenue, refund, marketplaceFee, payout]
    if (required.some(value => value === null)) {
      throw new Error('Không đọc đủ Doanh thu, Hoàn, Phí sàn và Tiền sàn trả trong sheet Summary.')
    }
    const refundAmount = Math.abs(refund)
    return {
      gross_revenue: Math.round(netRevenue + refundAmount),
      refund_amount: Math.round(refundAmount),
      fee_total: Math.round(Math.abs(marketplaceFee)),
      tax_total: tax === null ? null : Math.round(Math.abs(tax)),
      total_payout: Math.round(payout),
      _parse_status: 'complete',
      _parser: 'shopee_income_summary_v1'
    }
  }

  function workbookSummaryRows(workbook, XLSX) {
    const name = workbook.SheetNames.find(sheetName => normalizeLabel(sheetName) === 'summary')
    if (!name || !workbook.Sheets[name]) return null
    return XLSX.utils.sheet_to_json(workbook.Sheets[name], { header: 1, raw: true, defval: null })
  }

  async function innerWorkbookBytes(bytes, JSZip) {
    if (!JSZip || typeof JSZip.loadAsync !== 'function') {
      throw new Error('Chưa tải được bộ mở gói báo cáo Shopee. Vui lòng tải lại trang.')
    }
    const archive = await JSZip.loadAsync(bytes)
    const entries = Object.values(archive.files || {}).filter(entry => {
      const baseName = String(entry.name || '').split('/').pop().toLowerCase()
      return !entry.dir && baseName.startsWith('income.') && baseName.endsWith('.xlsx')
    })
    if (!entries.length) throw new Error('Gói Shopee không chứa workbook Income.')
    return entries[0].async('arraybuffer')
  }

  async function parseFile(file, XLSX, JSZip) {
    if (!XLSX || typeof XLSX.read !== 'function') {
      throw new Error('Chưa tải được bộ đọc Excel. Vui lòng tải lại trang.')
    }
    const bytes = await file.arrayBuffer()
    let workbook = null
    try {
      workbook = XLSX.read(bytes, { type: 'array' })
    } catch (_error) {
      workbook = null
    }
    let rows = workbook ? workbookSummaryRows(workbook, XLSX) : null
    if (!rows) {
      const innerBytes = await innerWorkbookBytes(bytes, JSZip)
      workbook = XLSX.read(innerBytes, { type: 'array' })
      rows = workbookSummaryRows(workbook, XLSX)
    }
    if (!rows) throw new Error('Không tìm thấy sheet Summary trong báo cáo Shopee.')
    return parseSummaryRows(rows)
  }

  return { parseFile, parseSummaryRows }
})
