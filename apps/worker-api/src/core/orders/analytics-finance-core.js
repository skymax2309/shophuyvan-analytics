import { orderStatusKind } from './status-core.js'
import { buildZeroRevenueReturnFinance } from './return-inference-core.js'
import { cleanText, ESTIMATE_SOURCE, ESCROW_SOURCE, INFERRED_RETURN_SOURCE, LAZADA_FINANCE_SOURCE, PAYMENT_SOURCE, num, round2 } from './analytics-shared-core.js'
import { buildOrderFinanceTaxonomy } from './finance-taxonomy-core.js'

function parseJsonSafe(value) {
  try {
    return JSON.parse(value || '{}')
  } catch {
    return {}
  }
}

export function estimateOrderFeeNoAds(order) {
  return round2(
    num(order.fee_platform) + num(order.fee_payment) + num(order.fee_affiliate) +
    num(order.fee_piship) + num(order.fee_service) + num(order.fee_packaging) +
    num(order.fee_operation) + num(order.fee_labor)
  )
}

export function extractShopeeFinanceInfo(order) {
  const raw = parseJsonSafe(order.fee_raw_data)
  const income = raw.order_income || raw.escrow_detail?.order_income || raw || {}
  const buyerPayment = income.buyer_payment_info || {}
  const taxonomy = buildOrderFinanceTaxonomy(order)
  const refundAmount = round2(Math.max(
    Math.abs(num(income.seller_return_refund)),
    Math.abs(num(income.return_refund_amount)),
    Math.abs(num(income.refund_amount))
  ))
  const revenueBasis = round2(Math.max(
    num(taxonomy.gross_revenue),
    num(income.order_selling_price) + num(income.buyer_paid_shipping_fee),
    num(income.order_discounted_price) + num(income.buyer_paid_shipping_fee),
    num(buyerPayment.merchant_subtotal) + num(buyerPayment.shipping_fee),
    num(buyerPayment.order_amount)
  ))
  return {
    revenueBasis,
    taxonomy,
    refundAmount,
    returnOrderCount: Array.isArray(raw.return_order_sn_list) ? raw.return_order_sn_list.length : 0
  }
}

export function computeOrderRevenueBasis(order, orderItems, financeInfo = {}) {
  const itemRevenue = round2(orderItems.reduce((sum, item) => sum + num(item.revenue_line), 0))
  return round2(Math.max(num(order.revenue), itemRevenue, num(financeInfo.revenueBasis)))
}

export function resolvePlatformFees(order, revenueBasis, actualAmount) {
  const realFees = round2(num(order.real_total_fees))
  if (realFees > 0) return realFees
  const feeNoAds = estimateOrderFeeNoAds(order)
  if (feeNoAds > 0) return feeNoAds
  return Math.max(0, round2(num(revenueBasis) - num(actualAmount)))
}

export function buildReturnInfo(order, returnRow = {}, financeInfo = {}, revenueBasis = 0) {
  const inferred = financeInfo.inferredReturn || null
  const refundFromLedger = round2(num(returnRow.refund_amount))
  const refundFromFinance = round2(num(financeInfo.refundAmount))
  const refundAmount = round2(Math.max(refundFromLedger, refundFromFinance))
  const returnStatus = cleanText(returnRow.return_status) || cleanText(inferred?.returnStatus) || (refundFromFinance > 0 || num(financeInfo.returnOrderCount) > 0 ? 'RETURN_REFUND' : '')
  const refundReason = cleanText(returnRow.refund_reason) || cleanText(inferred?.refundReason) || (refundFromFinance > 0 ? 'Payment API đã trừ hoàn tiền.' : '')
  const financeAlreadyNetOfRefund = refundFromFinance > 0
  const isFullReturnRefund = Boolean(inferred) || (refundAmount > 0 && revenueBasis > 0 && refundAmount >= revenueBasis * 0.9)
  return {
    refundAmount,
    refundReason,
    returnStatus,
    refundFromLedger,
    refundFromFinance,
    inferredReturn: inferred,
    financeAlreadyNetOfRefund,
    isFullReturnRefund
  }
}

export function chooseActualIncome(order, revenueBasis, orderItems = []) {
  const inferred = buildZeroRevenueReturnFinance(order, orderItems)
  if (inferred) {
    return {
      amount: inferred.amount,
      source: INFERRED_RETURN_SOURCE,
      platformFees: inferred.platformFees,
      inferredReturn: inferred
    }
  }
  const taxonomy = buildOrderFinanceTaxonomy(order, orderItems)
  const platform = cleanText(order.platform).toLowerCase()
  const requiresConfirmedSettlement = platform === 'tiktok' || platform === 'lazada'
  const estimatedIncome = round2(taxonomy.estimated_income ?? taxonomy.profit_basis ?? taxonomy.actual_income ?? 0)
  const taxonomyFinanceSource = cleanText(taxonomy.finance_source)
  const taxonomyFinanceConfirmed = taxonomy.actual_income_available === true
    && taxonomy.actual_income !== null
    && taxonomy.actual_income !== undefined
    && (
      cleanText(taxonomy.finance_confidence).toLowerCase() === 'confirmed'
      || cleanText(taxonomy.actual_income_confidence).toLowerCase() === 'confirmed'
      || cleanText(taxonomy.settlement_status).toLowerCase() === 'confirmed'
    )
  if (platform === 'tiktok' && taxonomyFinanceSource.includes('tiktok_seller_center') && taxonomyFinanceConfirmed) {
    return {
      amount: round2(taxonomy.actual_income),
      source: taxonomyFinanceSource,
      platformFees: round2(taxonomy.platform_deduction_total),
      taxonomy
    }
  }
  const existingSource = cleanText(order.existing_actual_income_source)
  if ([PAYMENT_SOURCE, LAZADA_FINANCE_SOURCE].includes(existingSource)) {
    return {
      amount: round2(order.existing_actual_income),
      source: existingSource,
      platformFees: round2(Math.max(taxonomy.platform_deduction_total, resolvePlatformFees(order, revenueBasis, order.existing_actual_income))),
      taxonomy
    }
  }
  if (Number(order.has_fee_detail || 0) && cleanText(order.fee_source)) {
    const feeSource = cleanText(order.fee_source)
    if (taxonomy.actual_income_available === false || taxonomy.settlement_status === 'pending_settlement') {
      if (!requiresConfirmedSettlement) {
        return {
          amount: round2(taxonomy.actual_income),
          estimatedAmount: estimatedIncome,
          source: ESTIMATE_SOURCE,
          platformFees: round2(taxonomy.platform_deduction_total),
          actualIncomeAvailable: false,
          taxonomy
        }
      }
      return {
        amount: null,
        estimatedAmount: estimatedIncome,
        source: ESTIMATE_SOURCE,
        platformFees: round2(taxonomy.platform_deduction_total),
        actualIncomeAvailable: false,
        taxonomy
      }
    }
    return {
      amount: round2(taxonomy.actual_income),
      source: feeSource === LAZADA_FINANCE_SOURCE || feeSource === 'tiktok_seller_center_detail' ? feeSource : ESCROW_SOURCE,
      platformFees: round2(taxonomy.platform_deduction_total),
      taxonomy
    }
  }
  const feeNoAds = round2(taxonomy.platform_deduction_total || estimateOrderFeeNoAds(order))
  const fallbackEstimate = round2(num(revenueBasis) - feeNoAds)
  return {
    amount: requiresConfirmedSettlement ? null : fallbackEstimate,
    estimatedAmount: fallbackEstimate,
    source: ESTIMATE_SOURCE,
    platformFees: feeNoAds,
    actualIncomeAvailable: !requiresConfirmedSettlement,
    taxonomy
  }
}

export function isAdsCpoEligibleOrder(order, returnRow = {}) {
  const kind = orderStatusKind({
    order_type: order?.order_type,
    oms_status: order?.oms_status,
    shipping_status: order?.shipping_status,
    return_status: returnRow?.return_status
  }, returnRow?.return_status || '')
  if (['cancelled', 'return', 'failed'].includes(kind)) return false
  if (cleanText(returnRow?.return_status)) return false
  return true
}
