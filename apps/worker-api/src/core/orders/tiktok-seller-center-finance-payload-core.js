import { cleanText, round2 } from './analytics-shared-core.js'
import { mapMarketplaceOrderStatus } from './status-core.js'

export const TIKTOK_SELLER_CENTER_DETAIL_SOURCE = 'tiktok_seller_center_detail'
export const TIKTOK_SELLER_CENTER_FINANCE_TRANSACTION_SOURCE = 'tiktok_seller_center_finance_transaction'
function numberOrNull(value) {
  if (value && typeof value === 'object' && 'value' in value) return numberOrNull(value.value)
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

export function parseJsonSafe(value) {
  try {
    return JSON.parse(value || '{}')
  } catch {
    return {}
  }
}

export function firstText(...values) {
  for (const value of values) {
    const text = cleanText(value)
    if (text && !text.includes('*')) return text
  }
  return ''
}

function moneyFieldMeta(fields = {}, key, value, source = TIKTOK_SELLER_CENTER_DETAIL_SOURCE, parsedAt = '') {
  const raw = fields?.field_meta?.[key] || fields?.__meta?.[key] || fields?.[key]
  const meta = raw && typeof raw === 'object' ? raw : {}
  const observedText = cleanText(meta.observed_text || meta.raw_label || meta.raw_text || meta.text)
  const hasValue = value !== null && value !== undefined
  return {
    value: hasValue ? round2(value) : null,
    source: cleanText(meta.source || source) || (hasValue ? source : ''),
    confidence: cleanText(meta.confidence) || (hasValue ? (Number(value) === 0 ? 'observed_zero' : 'observed') : 'missing'),
    observed_text: observedText,
    parsed_at: cleanText(meta.parsed_at || parsedAt)
  }
}

export function normalizeVietnamDateTime(value = '') {
  const text = cleanText(value)
  const match = text.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/)
  if (!match) return text
  const [, d, m, y, hh = '00', mm = '00', ss = '00'] = match
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')} ${String(hh).padStart(2, '0')}:${mm}:${ss}`
}

function normalizeViText(value = '') {
  return cleanText(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

export function isInvalidTiktokCarrier(value = '') {
  const text = normalizeViText(value)
  return ['cach giao hang', 'phuong thuc van chuyen', 'van chuyen qua nen tang'].includes(text)
}

function tiktokTrackingText(events = []) {
  return (events || [])
    .map(event => [
      event?.status,
      event?.title,
      event?.description,
      event?.message,
      event?.raw_text,
      event?.time,
      event?.datetime
    ].map(cleanText).filter(Boolean).join(' '))
    .filter(Boolean)
    .join(' | ')
}

function hasTiktokCarrierMovement(events = []) {
  const text = normalizeViText(tiktokTrackingText(events))
  if (!text) return false
  if (/(da giao hang|giao hang thanh cong|da huy|hoan hang|tra hang)/.test(text)) return false
  return /(dang trung chuyen|trung tam khai thac|da den trung tam|da roi trung tam|don vi van chuyen da tiep nhan|hang chuyen phat dang tren duong|lay kien hang|da lay hang|da ban giao|buu cuc|in transit|picked up|pickup)/.test(text)
}

export function promoteTiktokStatusFromTracking(mapped = {}, detail = {}) {
  const oms = cleanText(mapped.oms).toUpperCase()
  const shipping = cleanText(mapped.shipping).toUpperCase()
  if (['DELIVERED', 'COMPLETED', 'CANCELLED', 'RETURNED'].includes(oms)) return mapped
  if (['DELIVERED', 'CANCELLED', 'RETURNED'].includes(shipping)) return mapped
  if (!hasTiktokCarrierMovement(detail.tracking_events || [])) return mapped
  // Tracking Core có event ĐVVC thật nên không giữ đơn ở "đã xử lý/sẵn sàng giao".
  return {
    ...mapped,
    oms: 'SHIPPING',
    shipping: 'SHIPPED',
    type: cleanText(mapped.type) || 'normal',
    reason: 'Tracking Core có event vận chuyển từ ĐVVC'
  }
}

export function confirmedTiktokSellerIncomeFromRaw(rawData, settlement) {
  const raw = typeof rawData === 'string' ? parseJsonSafe(rawData) : (rawData || {})
  const detail = raw.tiktok_seller_center_detail || {}
  const actualIncome = firstNumber(detail.actual_income, settlement)
  const confirmed = detail.actual_income_available === true
    && cleanText(detail.finance_confidence) === 'confirmed'
    && actualIncome !== null
  return confirmed ? actualIncome : null
}

function hasPositive(value) {
  return Number(value || 0) > 0
}

export function extractTiktokOrderNoFromUrl(value = '') {
  const text = cleanText(value)
  if (!text) return ''
  try {
    const url = new URL(text)
    return cleanText(url.searchParams.get('order_no') || url.searchParams.get('order_id') || url.searchParams.get('orderOrSkuId') || url.searchParams.get('order_or_sku_id'))
  } catch {
    const match = text.match(/(?:order_no|order_id|orderOrSkuId|order_or_sku_id)=([^&\s]+)/i)
    return cleanText(match?.[1] || text)
  }
}

export function normalizeTiktokSellerCenterDetailPayload(payload = {}) {
  const urlOrderNo = extractTiktokOrderNoFromUrl(payload.url || payload.detail_url || payload.detailUrl)
  const inputOrderNo = cleanText(payload.order_no || payload.orderNo || payload.order_id || payload.orderId || urlOrderNo)
  const headerOrderNo = cleanText(payload.header_order_no || payload.headerOrderNo || payload.display_order_no || payload.displayOrderNo || inputOrderNo)
  const orderNo = inputOrderNo || urlOrderNo || headerOrderNo
  if (!orderNo) {
    return { ok: false, error: 'missing_order_no' }
  }
  if (urlOrderNo && urlOrderNo !== orderNo) {
    return { ok: false, error: 'url_order_no_mismatch', order_no: orderNo, url_order_no: urlOrderNo }
  }
  if (headerOrderNo && headerOrderNo !== orderNo) {
    return { ok: false, error: 'header_order_no_mismatch', order_no: orderNo, header_order_no: headerOrderNo }
  }

  const fields = payload.fields || payload.amounts || payload.money || payload
  if (payload.field_meta && fields && typeof fields === 'object') fields.field_meta = payload.field_meta
  const parsedAt = cleanText(payload.parsed_at || payload.parsedAt) || new Date().toISOString()
  const payloadFinanceSource = firstText(payload.finance_source, payload.financeSource)
  const payloadDetailUrl = cleanText(payload.url || payload.detail_url || payload.detailUrl)
  const financeTransactionPayload = payloadFinanceSource === TIKTOK_SELLER_CENTER_FINANCE_TRANSACTION_SOURCE
    || payloadDetailUrl.includes('/finance/transactions')
  let productOriginalAmount = firstNumber(
    fields.product_original_amount,
    fields.total_items_before_discount,
    fields.item_total_before_discount,
    fields['Tổng các mặt hàng trước khi giảm giá'],
    fields['Tổng (các) mặt hàng trước khi giảm giá']
  )
  const sellerItemDiscountRaw = firstNumber(
    fields.seller_item_discount,
    fields.seller_discount,
    fields.shop_discount_amount,
    fields['Giảm giá của người bán cho các mặt hàng']
  )
  const sellerItemDiscount = Math.abs(sellerItemDiscountRaw || 0)
  const platformItemDiscountRaw = firstNumber(
    fields.platform_item_discount,
    fields.tiktok_item_discount,
    fields.platform_discount_amount,
    fields['Giảm giá của TikTok Shop cho các mặt hàng']
  )
  const platformItemDiscount = Math.abs(platformItemDiscountRaw || 0)
  const productAfterShopDiscount = firstNumber(
    fields.product_revenue_after_shop_discount,
    fields.total_items_after_discount,
    fields.item_total_after_discount,
    fields.estimated_revenue,
    fields['Tổng các mặt hàng sau khi giảm giá'],
    fields['Tổng (các) mặt hàng sau khi giảm giá']
  )
  if (
    productOriginalAmount === null
    && productAfterShopDiscount !== null
    && !financeTransactionPayload
    && (sellerItemDiscountRaw !== null || platformItemDiscountRaw !== null)
  ) {
    productOriginalAmount = round2(productAfterShopDiscount + sellerItemDiscount + platformItemDiscount)
  }
  let buyerShippingPaid = firstNumber(
    fields.buyer_shipping_paid,
    fields.shipping_fee_after_discount,
    fields['Phí vận chuyển sau khi giảm giá']
  )
  const paymentMethod = firstText(
    payload.payment_method,
    payload.paymentMethod,
    payload.buyer_payment_method,
    payload.buyerPaymentMethod,
    fields.payment_method,
    fields.paymentMethod,
    fields.buyer_payment_method,
    fields.buyerPaymentMethod,
    fields['Phương thức thanh toán']
  )
  const sellerShippingDiscount = Math.abs(firstNumber(
    fields.seller_shipping_discount,
    fields['Giảm phí vận chuyển của người bán']
  ) || 0)
  const platformShippingDiscount = Math.abs(firstNumber(
    fields.platform_shipping_discount,
    fields.tiktok_shipping_discount,
    fields['Giảm phí vận chuyển của TikTok Shop']
  ) || 0)
  const grossRevenue = firstNumber(
    fields.gross_revenue,
    fields.buyer_total_paid,
    fields.total_amount,
    fields['Tổng cộng']
  )
  if (
    buyerShippingPaid === null
    && grossRevenue !== null
    && productAfterShopDiscount !== null
    && !financeTransactionPayload
    && grossRevenue >= productAfterShopDiscount
  ) {
    buyerShippingPaid = round2(grossRevenue - productAfterShopDiscount)
  }
  const actualIncome = firstNumber(
    fields.actual_income,
    fields.earned_amount,
    fields.seller_income,
    fields['Số tiền bạn kiếm được']
  )
  const settlementTotal = firstNumber(
    fields.settlement_total,
    fields.estimated_settlement_total,
    fields['Tổng số tiền quyết toán']
  )
  const estimatedIncome = firstNumber(
    fields.estimated_income,
    settlementTotal,
    fields.estimated_seller_income,
    fields['Thu nhập ước tính']
  )
  const estimatedFeeTotal = firstNumber(fields.estimated_fee_total, fields.total_estimated_fee, fields['Phí ước tính'])
  const transactionFee = firstNumber(fields.transaction_fee, fields.payment_fee, fields['Phí giao dịch ước tính'])
  const commissionFee = firstNumber(fields.commission_fee, fields.platform_commission_fee, fields['Phí hoa hồng của TikTok Shop'])
  const sellerShippingFee = firstNumber(fields.seller_shipping_fee, fields.shipping_fee_seller, fields['Phí vận chuyển ước tính của người bán'])
  const handlingFee = firstNumber(fields.handling_fee, fields.order_handling_fee, fields['Phí xử lý đơn hàng'])
  const taxVat = firstNumber(fields.tax_vat, fields.vat_tax, fields['Thuế GTGT do TikTok Shop khấu trừ'])
  const taxPit = firstNumber(fields.tax_pit, fields.pit_tax, fields['Thuế TNCN do TikTok Shop khấu trừ'])
  const sfrServiceFee = firstNumber(fields.sfr_service_fee, fields.service_fee_sfr, fields['Phí dịch vụ SFR ước tính'])
  const incomeUnavailable = payload.income_unavailable === true
    || payload.actual_income_available === false
    || fields.actual_income_available === false
    || cleanText(payload.settlement_status || fields.settlement_status).toLowerCase().includes('pending')
  const actualIncomeLooksLikeSfr = actualIncome !== null
    && sfrServiceFee !== null
    && Math.abs(actualIncome) === Math.abs(sfrServiceFee)
    && !financeTransactionPayload
  const actualAvailable = actualIncome !== null && !incomeUnavailable && !actualIncomeLooksLikeSfr
  const customer = payload.customer || payload.customer_detail || {}
  const items = Array.isArray(payload.items) ? payload.items : []
  const trackingEvents = Array.isArray(payload.tracking_events || payload.trackingEvents)
    ? (payload.tracking_events || payload.trackingEvents)
    : []
  const trackingNumber = firstText(
    payload.tracking_number,
    payload.tracking_no,
    payload.tracking,
    customer.tracking_number
  )
  const shippingCarrier = firstText(
    payload.shipping_carrier,
    payload.logistics_provider,
    payload.shipping_provider,
    payload.carrier
  )
  const rawPlatformStatus = firstText(
    payload.raw_platform_status,
    payload.status,
    payload.status_text,
    payload.display_status
  )

  return {
    ok: true,
    order_no: orderNo,
    url_order_no: urlOrderNo,
    header_order_no: headerOrderNo,
    detail_url: cleanText(payload.url || payload.detail_url || payload.detailUrl) || `https://seller-vn.tiktok.com/order/detail?order_no=${encodeURIComponent(orderNo)}&shop_region=VN`,
    shop_region: cleanText(payload.shop_region || payload.shopRegion || 'VN') || 'VN',
    product_original_amount: productOriginalAmount,
    seller_item_discount: sellerItemDiscount,
    platform_item_discount: platformItemDiscount,
    product_revenue_after_shop_discount: productAfterShopDiscount,
    buyer_shipping_paid: buyerShippingPaid,
    payment_method: paymentMethod,
    seller_shipping_discount: sellerShippingDiscount,
    platform_shipping_discount: platformShippingDiscount,
    gross_revenue: grossRevenue,
    buyer_total_paid: grossRevenue,
    actual_income: actualAvailable ? actualIncome : null,
    settlement_total: settlementTotal,
    estimated_income: estimatedIncome,
    estimated_fee_total: estimatedFeeTotal,
    transaction_fee: transactionFee,
    commission_fee: commissionFee,
    seller_shipping_fee: sellerShippingFee,
    handling_fee: handlingFee,
    tax_vat: taxVat,
    tax_pit: taxPit,
    sfr_service_fee: sfrServiceFee,
    actual_income_available: actualAvailable,
    settlement_status: actualAvailable ? 'confirmed' : 'pending_settlement',
    finance_confidence: actualAvailable ? 'confirmed' : 'estimated',
    finance_source: payloadFinanceSource || (settlementTotal !== null ? TIKTOK_SELLER_CENTER_FINANCE_TRANSACTION_SOURCE : TIKTOK_SELLER_CENTER_DETAIL_SOURCE),
    finance_transaction_url: cleanText(payload.finance_transaction_url || payload.financeTransactionUrl),
    finance_detail_source: cleanText(payload.finance_detail_source || payload.financeDetailSource),
    shop: firstText(payload.shop, payload.shop_name, payload.shopName),
    order_created_at: firstText(payload.order_created_at, payload.created_at, payload.createdAt),
    raw_platform_status: rawPlatformStatus,
    display_status: firstText(payload.display_status, rawPlatformStatus),
    tracking_number: trackingNumber,
    shipping_carrier: shippingCarrier,
    customer_name: firstText(payload.customer_name, customer.customer_name_revealed, customer.customer_name),
    customer_phone: firstText(payload.customer_phone, customer.customer_phone),
    shipping_address: firstText(payload.shipping_address, customer.shipping_address),
    customer_revealed: customer.customer_revealed === true || Boolean(firstText(payload.customer_name, customer.customer_name_revealed, customer.customer_phone, customer.shipping_address)),
    items,
    tracking_events: trackingEvents,
    tracking_source: cleanText(payload.tracking_source || payload.trackingSource),
    parsed_at: parsedAt,
    field_meta: {
      product_original_amount: moneyFieldMeta(fields, 'product_original_amount', productOriginalAmount, TIKTOK_SELLER_CENTER_DETAIL_SOURCE, parsedAt),
      product_revenue_after_shop_discount: moneyFieldMeta(fields, 'product_revenue_after_shop_discount', productAfterShopDiscount, TIKTOK_SELLER_CENTER_FINANCE_TRANSACTION_SOURCE, parsedAt),
      buyer_shipping_paid: moneyFieldMeta(fields, 'buyer_shipping_paid', buyerShippingPaid, TIKTOK_SELLER_CENTER_DETAIL_SOURCE, parsedAt),
      settlement_total: moneyFieldMeta(fields, 'settlement_total', settlementTotal, TIKTOK_SELLER_CENTER_FINANCE_TRANSACTION_SOURCE, parsedAt),
      estimated_income: moneyFieldMeta(fields, 'estimated_income', estimatedIncome, TIKTOK_SELLER_CENTER_FINANCE_TRANSACTION_SOURCE, parsedAt),
      actual_income: moneyFieldMeta(fields, 'actual_income', actualIncome, TIKTOK_SELLER_CENTER_FINANCE_TRANSACTION_SOURCE, parsedAt),
      sfr_service_fee: moneyFieldMeta(fields, 'sfr_service_fee', sfrServiceFee, TIKTOK_SELLER_CENTER_FINANCE_TRANSACTION_SOURCE, parsedAt)
    },
    raw_text_hash: cleanText(payload.raw_text_hash || payload.rawTextHash || ''),
    order_detail_raw_text_hash: cleanText(payload.order_detail_raw_text_hash || payload.orderDetailRawTextHash || ''),
    finance_raw_text_hash: cleanText(payload.finance_raw_text_hash || payload.financeRawTextHash || '')
  }
}

export function buildTiktokSellerCenterRawData(detail = {}) {
  const actualAvailable = detail.actual_income_available === true
  const paymentMethod = firstText(detail.payment_method, detail.buyer_payment_method)
  const orderIncome = {
    order_selling_price: detail.product_revenue_after_shop_discount,
    order_discounted_price: detail.product_revenue_after_shop_discount,
    buyer_paid_shipping_fee: detail.buyer_shipping_paid,
    payment_method: paymentMethod,
    buyer_payment_method: paymentMethod,
    buyer_total_amount: detail.buyer_total_paid,
    seller_discount: detail.seller_item_discount,
    tiktok_platform_item_discount: detail.platform_item_discount,
    tiktok_seller_shipping_discount: detail.seller_shipping_discount,
    tiktok_platform_shipping_discount: detail.platform_shipping_discount
  }
  if (actualAvailable) {
    orderIncome.escrow_amount = detail.actual_income
    orderIncome.escrow_amount_after_adjustment = detail.actual_income
  }
  if (!actualAvailable && detail.settlement_total !== null && detail.settlement_total !== undefined) {
    orderIncome.estimated_settlement_total = detail.settlement_total
  }
  if (detail.seller_shipping_fee !== null && detail.seller_shipping_fee !== undefined) {
    orderIncome.final_shipping_fee = -Math.abs(detail.seller_shipping_fee || 0)
  }

  // Finance evidence stays here; item, tracking, and customer data have their own Core tables.
  return {
    source: TIKTOK_SELLER_CENTER_DETAIL_SOURCE,
    finance_source: detail.finance_source || TIKTOK_SELLER_CENTER_DETAIL_SOURCE,
    order_income: orderIncome,
    payment_method: paymentMethod,
    buyer_payment_info: {
      payment_method: paymentMethod,
      buyer_payment_method: paymentMethod,
      merchant_subtotal: detail.product_revenue_after_shop_discount,
      shipping_fee: detail.buyer_shipping_paid,
      buyer_total_amount: detail.buyer_total_paid,
      tiktok_platform_item_discount: detail.platform_item_discount
    },
    tiktok_seller_center_detail: {
      payload_compacted: true,
      source: TIKTOK_SELLER_CENTER_DETAIL_SOURCE,
      order_no: detail.order_no,
      detail_url: detail.detail_url,
      shop_region: detail.shop_region || 'VN',
      product_original_amount: detail.product_original_amount,
      seller_item_discount: detail.seller_item_discount,
      platform_item_discount: detail.platform_item_discount,
      product_revenue_after_shop_discount: detail.product_revenue_after_shop_discount,
      buyer_shipping_paid: detail.buyer_shipping_paid,
      payment_method: paymentMethod,
      seller_shipping_discount: detail.seller_shipping_discount,
      platform_shipping_discount: detail.platform_shipping_discount,
      gross_revenue: detail.gross_revenue,
      buyer_total_paid: detail.buyer_total_paid,
      actual_income: actualAvailable ? detail.actual_income : null,
      settlement_total: detail.settlement_total,
      estimated_income: detail.estimated_income,
      estimated_fee_total: detail.estimated_fee_total,
      transaction_fee: detail.transaction_fee,
      commission_fee: detail.commission_fee,
      seller_shipping_fee: detail.seller_shipping_fee,
      handling_fee: detail.handling_fee,
      tax_vat: detail.tax_vat,
      tax_pit: detail.tax_pit,
      sfr_service_fee: detail.sfr_service_fee,
      actual_income_available: actualAvailable,
      settlement_status: detail.settlement_status,
      finance_confidence: detail.finance_confidence,
      finance_source: detail.finance_source,
      finance_transaction_url: detail.finance_transaction_url,
      finance_detail_source: detail.finance_detail_source,
      raw_platform_status: detail.raw_platform_status,
      display_status: detail.display_status,
      tracking_number: detail.tracking_number,
      shipping_carrier: detail.shipping_carrier,
      items_count: Array.isArray(detail.items) ? detail.items.length : 0,
      tracking_events_count: Array.isArray(detail.tracking_events) ? detail.tracking_events.length : 0,
      customer_fields_written: {
        customer_name: Boolean(cleanText(detail.customer_name)),
        customer_phone: Boolean(cleanText(detail.customer_phone)),
        shipping_address: Boolean(cleanText(detail.shipping_address))
      },
      field_meta: detail.field_meta || {},
      profit_basis_when_pending: detail.product_revenue_after_shop_discount,
      parsed_at: detail.parsed_at,
      raw_text_hash: detail.raw_text_hash,
      order_detail_raw_text_hash: detail.order_detail_raw_text_hash,
      finance_raw_text_hash: detail.finance_raw_text_hash
    }
  }
}

