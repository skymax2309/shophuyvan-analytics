import { ESTIMATE_SOURCE, INFERRED_RETURN_SOURCE, cleanText, num, round2 } from '../../core/orders/analytics-shared-core.js'

function inferConfidence(actualSource) {
  if (actualSource === ESTIMATE_SOURCE) return 'ESTIMATE'
  if (actualSource === INFERRED_RETURN_SOURCE) return 'MISSING'
  return 'CONFIRMED'
}

function adsNoteLabel(adsCost = {}) {
  if (num(adsCost.amount) <= 0) return 'Không có chi phí ADS trong đơn'
  if (String(adsCost.method || '').includes('no_matching_sku')) return 'Có chi phí ADS nhưng chưa khớp SKU'
  if (String(adsCost.method || '').includes('product_sku_daily')) return 'Chi phí ADS đã phân bổ theo SKU/ngày'
  if (String(adsCost.method || '').includes('shop_hourly')) return 'Chi phí ADS đã phân bổ theo shop/giờ'
  if (String(adsCost.method || '').includes('shop_daily')) return 'Chi phí ADS đã phân bổ theo shop/ngày'
  if (String(adsCost.method || '').includes('cost_setting')) return 'Chi phí ADS đang lấy từ cost setting'
  return 'Chi phí ADS đã được ghi nhận'
}

export function classifyOrderAnalyticsLoss({
  actualSource,
  orderDate,
  profitIncomeAmount,
  costOfGoods,
  adsCost,
  refundInNet,
  netProfit
}) {
  const income = round2(profitIncomeAmount)
  const cogs = round2(costOfGoods)
  const ads = round2(adsCost?.amount || 0)
  const refund = round2(refundInNet)
  const net = round2(netProfit)
  const confidence = inferConfidence(actualSource)
  const base = {
    loss_reason_code: net < 0 ? 'LOSS_REVIEW' : 'PROFIT_OK',
    loss_reason_label_vi: net < 0 ? 'Âm tiền cần kiểm tra' : 'Đang có lãi',
    loss_priority: net < 0 ? 90 : 0,
    suggested_action_code: net < 0 ? 'REVIEW_FINANCE' : 'FOLLOW_UP',
    suggested_action_label_vi: net < 0 ? 'Kiểm tra giá vốn, ADS và phí' : 'Theo dõi',
    data_confidence: confidence,
    ads_note_label_vi: adsNoteLabel(adsCost),
    formula_display: {
      income,
      cogs,
      ads,
      refund,
      net,
      actual_source: cleanText(actualSource),
      order_date: cleanText(orderDate)
    }
  }

  if (net >= 0) return base

  if (actualSource === ESTIMATE_SOURCE) {
    return {
      ...base,
      loss_reason_code: 'PAYMENT_PENDING',
      loss_reason_label_vi: 'Thiếu dữ liệu thanh toán sàn',
      loss_priority: 10,
      suggested_action_code: 'SYNC_PAYMENT',
      suggested_action_label_vi: 'Đồng bộ thanh toán sàn'
    }
  }

  if (refund > 0 && refund >= Math.max(1000, Math.abs(net) * 0.3)) {
    return {
      ...base,
      loss_reason_code: 'RETURN_REFUND',
      loss_reason_label_vi: 'Hoàn trả làm giảm lãi',
      loss_priority: 20,
      suggested_action_code: 'CHECK_RETURN',
      suggested_action_label_vi: 'Kiểm tra đơn hoàn và phí hoàn'
    }
  }

  if (cogs > 0 && cogs >= income) {
    return {
      ...base,
      loss_reason_code: 'HIGH_COGS',
      loss_reason_label_vi: 'Giá vốn cao hơn thực nhận',
      loss_priority: 30,
      suggested_action_code: 'CHECK_COGS',
      suggested_action_label_vi: 'Kiểm tra giá vốn và phí'
    }
  }

  if (ads > 0 && ads >= Math.max(1000, income * 0.2)) {
    return {
      ...base,
      loss_reason_code: 'ADS_HEAVY',
      loss_reason_label_vi: 'Chi phí cao hơn doanh thu',
      loss_priority: 40,
      suggested_action_code: 'REVIEW_ADS',
      suggested_action_label_vi: 'Kiểm tra tạm dừng Ads'
    }
  }

  return base
}
