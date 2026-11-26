// Lấy toàn bộ cost_settings thành object key→value để các route cũ dùng chung.
async function getCostSettings(env) {
  const rows = await env.DB.prepare(`SELECT cost_key, cost_value, cost_type FROM cost_settings`).all()
  const cfg = {}
  for (const r of rows.results) {
    cfg[r.cost_key] = { value: r.cost_value, type: r.cost_type }
  }
  return cfg
}

function roundMoney(value) {
  const n = Number(value || 0)
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0
}

function absMoney(value) {
  const n = Number(value || 0)
  return Number.isFinite(n) ? Math.abs(n) : 0
}

// Standalone cost-setting estimate helper for non-core legacy worker routes;
// canonical marketplace finance lives exclusively in OmiHub Core (services/app).
function calcProfit(order = {}, cfg = {}) {
  const qty = Math.max(Number(order.qty || 1) || 1, 1)
  const revenue = roundMoney(order.revenue || 0)
  const costInvoice = roundMoney(Number(order.cost_invoice || 0) * qty)
  const costReal = roundMoney(Number(order.cost_real || 0) * qty)
  const feePackaging = absMoney(order.fee_packaging)
  const feeOperation = absMoney(order.fee_operation)
  const feeLabor = absMoney(order.fee_labor)
  const returnFee = absMoney(order.return_fee)
  const orderType = String(order.order_type || 'normal').trim().toLowerCase()
  const isNormal = orderType === 'normal'
  const isReturn = orderType === 'return'
  const isCancel = orderType === 'cancel'
  const isCancelWithFee = isCancel && returnFee > 0

  if (isCancel && !isCancelWithFee) {
    return {
      revenue: 0, total_fee: 0, cost_invoice: 0, cost_real: 0,
      profit_invoice: 0, profit_real: 0, tax_flat: 0, tax_income: 0, profit_after_tax: 0,
      fee_platform: 0, fee_payment: 0, fee_affiliate: 0, fee_ads: 0,
      fee_piship: 0, fee_service: 0, fee_packaging: 0, fee_operation: 0, fee_labor: 0
    }
  }

  if (isCancelWithFee || isReturn) {
    const pack = order.shipped ? feePackaging : 0
    const total = roundMoney(returnFee + pack)
    return {
      revenue: 0, total_fee: total, cost_invoice: 0, cost_real: 0,
      profit_invoice: -total, profit_real: -total, tax_flat: 0, tax_income: 0, profit_after_tax: -total,
      fee_platform: 0, fee_payment: 0, fee_affiliate: 0, fee_ads: 0,
      fee_piship: returnFee, fee_service: 0, fee_packaging: pack, fee_operation: 0, fee_labor: 0
    }
  }

  const platform = String(order.platform || '').trim().toLowerCase()
  const feePlatform = roundMoney(absMoney(order.fee_platform) || (revenue * pct(cfg, `${platform}_platform_fee`)))
  const feePayment = roundMoney(absMoney(order.fee_payment) || (revenue * pct(cfg, `${platform}_payment_fee`)))
  const feeAffiliate = roundMoney(absMoney(order.fee_affiliate))
  const feeAds = roundMoney(absMoney(order.fee_ads))
  const feePiship = roundMoney(absMoney(order.fee_piship))
  const feeService = roundMoney(absMoney(order.fee_service) || (revenue * pct(cfg, `${platform}_service_fee`)))
  const totalFee = roundMoney(feePlatform + feePayment + feeAffiliate + feeService)
  const opsOther = roundMoney(feePackaging + feeOperation + feeLabor)
  const actualIncome = roundMoney(revenue - totalFee)
  const profitInvoice = roundMoney(actualIncome - costInvoice - feeAds - feePiship - opsOther)
  const profitReal = roundMoney(actualIncome - costReal - feeAds - feePiship - opsOther)
  const taxFlat = roundMoney(isNormal ? revenue * 0.015 : 0)
  const taxIncome = roundMoney(isNormal && profitInvoice > 0 ? profitInvoice * 0.17 : 0)

  return {
    revenue,
    total_fee: totalFee,
    cost_invoice: costInvoice,
    cost_real: costReal,
    profit_invoice: profitInvoice,
    profit_real: profitReal,
    tax_flat: taxFlat,
    tax_income: taxIncome,
    profit_after_tax: roundMoney(profitReal - taxFlat - taxIncome),
    fee_platform: feePlatform,
    fee_payment: feePayment,
    fee_affiliate: feeAffiliate,
    fee_ads: feeAds,
    fee_piship: feePiship,
    fee_service: feeService,
    fee_packaging: feePackaging,
    fee_operation: feeOperation,
    fee_labor: feeLabor
  }
}

function pct(cfg, key) {
  return cfg[key] ? (cfg[key].value / 100) : 0
}

function num(cfg, key) {
  return cfg[key] ? cfg[key].value : 0
}

export { getCostSettings, calcProfit, pct, num }
