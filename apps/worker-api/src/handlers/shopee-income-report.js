const REQUIRED_SHOPEE_INCOME_FIELDS = [
  'gross_revenue',
  'refund_amount',
  'fee_total',
  'total_payout'
]

function finiteNumber(value) {
  if (value === null || value === undefined || value === '') return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

export function normalizeShopeeIncomeReport(input = {}) {
  const source = input && typeof input === 'object' ? input : {}
  const parsed = {
    gross_revenue: finiteNumber(source.gross_revenue),
    refund_amount: finiteNumber(source.refund_amount),
    fee_total: finiteNumber(source.fee_total),
    tax_total: finiteNumber(source.tax_total),
    total_payout: finiteNumber(source.total_payout),
    _parse_status: String(source._parse_status || '').trim(),
    _parser: String(source._parser || '').trim()
  }
  const missing = REQUIRED_SHOPEE_INCOME_FIELDS.filter(key => parsed[key] === null)
  if (missing.length) {
    throw new Error(`shopee_income_required_fields_missing:${missing.join(',')}`)
  }
  if (parsed.gross_revenue < 0 || parsed.refund_amount < 0 || parsed.fee_total < 0) {
    throw new Error('shopee_income_negative_amount_invalid')
  }
  if (parsed.refund_amount > parsed.gross_revenue) {
    throw new Error('shopee_income_refund_exceeds_gross')
  }
  if (!parsed._parse_status) parsed._parse_status = 'complete'
  if (!parsed._parser) parsed._parser = 'shopee_income_summary_v1'
  return parsed
}
