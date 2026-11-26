const round2 = value => Math.round((Number(value) || 0) * 100) / 100
import {
  cleanStatusAutomationText as cleanText,
  extractShopeeSellerCenterDetailId,
  normalizeSellerCenterDetailUrl
} from './status-automation-core.js'

function numberOrNull(value) {
  if (value === null || value === undefined || value === '') return null
  const number = Number(value)
  return Number.isFinite(number) ? round2(number) : null
}

function firstNumber(...values) {
  for (const value of values) {
    const number = numberOrNull(value)
    if (number !== null) return number
  }
  return null
}

function firstText(...values) {
  for (const value of values) {
    const text = cleanText(value)
    if (text) return text
  }
  return ''
}

export function normalizeShopeeSellerCenterDetailPayload(payload = {}) {
  const detailUrl = normalizeSellerCenterDetailUrl(
    payload.seller_center_detail_url
    || payload.detail_url
    || payload.url
    || payload.raw_detail_url
    || ''
  )
  const detailId = firstText(
    payload.seller_center_detail_id,
    payload.seller_order_detail_id,
    payload.detail_id,
    extractShopeeSellerCenterDetailId(detailUrl)
  )
  const inputOrderSn = firstText(payload.order_sn, payload.order_id, payload.orderId, payload.order_no)
  const displayedOrderSn = firstText(
    payload.display_order_sn,
    payload.header_order_sn,
    payload.display_order_id,
    payload.displayed_order_id,
    inputOrderSn
  )
  const orderSn = inputOrderSn || displayedOrderSn
  if (!orderSn) return { ok: false, error: 'missing_order_sn' }
  if (inputOrderSn && displayedOrderSn && inputOrderSn !== displayedOrderSn) {
    return {
      ok: false,
      error: 'order_sn_mismatch',
      order_sn: inputOrderSn,
      display_order_sn: displayedOrderSn,
      seller_center_detail_url: detailUrl,
      seller_center_detail_id: detailId
    }
  }
  if (!detailUrl || !detailId) {
    return {
      ok: false,
      error: 'missing_verified_seller_center_detail_url',
      order_sn: orderSn,
      seller_center_detail_url: detailUrl,
      seller_center_detail_id: detailId
    }
  }

  const shipping = payload.shipping || payload.logistics || {}
  const fields = payload.fields || payload.payment || payload.finance || payload.amounts || payload
  const items = Array.isArray(payload.items) ? payload.items : []
  const tracking = firstText(
    payload.tracking_number,
    payload.tracking_no,
    payload.tracking,
    shipping.tracking_number,
    shipping.tracking_no,
    shipping.tracking
  )
  const logisticsProvider = firstText(
    payload.logistics_provider,
    payload.shipping_provider,
    payload.shipping_carrier,
    shipping.logistics_provider,
    shipping.shipping_provider,
    shipping.shipping_carrier
  )
  const rawStatus = firstText(
    payload.raw_platform_status,
    payload.status,
    payload.status_text,
    payload.display_status,
    shipping.shipping_status,
    shipping.logistics_status
  )
  const productAfterShopDiscount = firstNumber(
    fields.product_revenue_after_shop_discount,
    fields.product_selling_amount,
    fields.item_total_after_discount,
    fields['Tiá»n sáº£n pháº©m sau KM shop'],
    fields['Tá»•ng tiá»n sáº£n pháº©m'],
    fields['Tá»•ng doanh thu']
  )
  const buyerShippingPaid = firstNumber(
    fields.shipping_fee_buyer_paid,
    fields.buyer_shipping_paid,
    fields['PhÃ­ váº­n chuyá»ƒn ngÆ°á»i mua tráº£']
  )
  const buyerTotalPaid = firstNumber(
    fields.buyer_total_paid,
    fields.gross_revenue,
    fields.total_amount,
    fields['Tá»•ng thanh toÃ¡n'],
    fields['Tá»•ng doanh thu']
  )
  const actualIncome = firstNumber(
    fields.actual_income,
    fields.net_received_amount,
    fields.escrow_amount,
    fields['Thá»±c nháº­n vÃ­'],
    fields['Doanh thu Ä‘Æ¡n hÃ ng Æ°á»›c tÃ­nh']
  )
  const sellerCofundedVoucher = firstNumber(fields.seller_cofunded_voucher_amount, fields.seller_cofunded_voucher)
  const fixedFee = firstNumber(fields.fixed_fee, fields.commission_fee, fields.fee_commission)
  const serviceFee = firstNumber(fields.service_fee, fields.fee_service)
  const transactionFee = firstNumber(fields.transaction_fee, fields.payment_fee, fields.fee_payment)
  const shippingFeeEstimated = firstNumber(fields.shipping_fee_estimated, fields.shipping_fee_seller)
  const shippingSubsidyPlatform = firstNumber(fields.shipping_subsidy_platform, fields.platform_shipping_subsidy)
  const taxVat = firstNumber(fields.tax_vat, fields.vat_tax)
  const taxPit = firstNumber(fields.tax_pit, fields.pit_tax)
  const taxAmount = firstNumber(fields.tax_amount, fields.tax, fields['Thuáº¿'])
  const hasMarketplaceFeeParts = [fixedFee, serviceFee, transactionFee].some(value => numberOrNull(value) !== null)
  const summedMarketplaceFee = hasMarketplaceFeeParts
    ? round2(Math.abs(fixedFee || 0) + Math.abs(serviceFee || 0) + Math.abs(transactionFee || 0))
    : null
  const marketplaceFeeTotal = firstNumber(
    fields.marketplace_fee_total,
    fields.platform_fee,
    fields['PhÃ­ sÃ n'],
    summedMarketplaceFee
  )
  const paymentSeen = [
    productAfterShopDiscount,
    buyerShippingPaid,
    buyerTotalPaid,
    actualIncome,
    fields.shop_discount_amount,
    fields.platform_voucher_amount,
    sellerCofundedVoucher,
    marketplaceFeeTotal,
    taxAmount,
    taxVat,
    taxPit
  ].some(value => numberOrNull(value) !== null)

  return {
    ok: true,
    order_sn: orderSn,
    display_order_sn: displayedOrderSn || orderSn,
    seller_center_detail_id: detailId,
    seller_order_detail_id: detailId,
    seller_center_detail_url: detailUrl,
    detail_url_source: firstText(payload.detail_url_source, payload.url_source) || 'shopee_seller_center_search',
    detail_url_verified_at: firstText(payload.detail_url_verified_at, payload.verified_at, payload.parsed_at) || new Date().toISOString(),
    shop: firstText(payload.shop, payload.shop_name, payload.account_name),
    raw_platform_status: rawStatus,
    display_status: rawStatus,
    tracking_number: tracking,
    logistics_provider: logisticsProvider,
    shipping_status_text: firstText(shipping.shipping_status, shipping.logistics_status),
    order_created_at: firstText(payload.order_created_at, payload.created_at, payload.order_date),
    parsed_at: firstText(payload.parsed_at) || new Date().toISOString(),
    items,
    payment_seen: paymentSeen,
    finance_detail_missing: !paymentSeen,
    finance: {
      product_original_amount: firstNumber(fields.product_original_amount, fields.original_amount, fields['GiÃ¡ sáº£n pháº©m ban Ä‘áº§u']),
      product_revenue_after_shop_discount: productAfterShopDiscount,
      buyer_shipping_paid: buyerShippingPaid,
      buyer_total_paid: buyerTotalPaid,
      shop_discount_amount: firstNumber(fields.shop_discount_amount, fields.seller_discount, fields['Voucher shop']),
      platform_voucher_amount: firstNumber(fields.platform_voucher_amount, fields.platform_discount, fields['Voucher tá»« sÃ n']),
      seller_cofunded_voucher_amount: sellerCofundedVoucher,
      shipping_fee_estimated: shippingFeeEstimated,
      shipping_subsidy_platform: shippingSubsidyPlatform,
      fixed_fee: fixedFee,
      service_fee: serviceFee,
      transaction_fee: transactionFee,
      marketplace_fee_total: marketplaceFeeTotal,
      tax_amount: taxAmount,
      tax_vat: taxVat,
      tax_pit: taxPit,
      actual_income: actualIncome,
      finance_confidence: actualIncome !== null ? 'confirmed' : (paymentSeen ? 'estimated' : 'missing')
    },
    tracking_events: Array.isArray(payload.tracking_events || payload.trackingEvents)
      ? (payload.tracking_events || payload.trackingEvents)
      : [],
    tracking_source: firstText(payload.tracking_source, payload.trackingSource),
    raw_text_hash: cleanText(payload.raw_text_hash || payload.rawTextHash || ''),
    raw: payload
  }
}
