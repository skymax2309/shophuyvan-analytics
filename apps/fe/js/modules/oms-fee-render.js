import { fmt } from '../utils/helpers.js';
import {
  closeOmsFeePopup,
  escapeFeeHtml,
  installOmsFeePopupWindowBindings,
  toggleOmsFeePopup
} from './oms-fee-popup.js';

export const toMoneyNumber = value => {
  const raw = value && typeof value === 'object' && 'value' in value ? value.value : value
  const n = Number(raw ?? 0)
  return Number.isFinite(n) ? n : 0
}

const toNullableMoneyNumber = value => {
  const raw = value && typeof value === 'object' && 'value' in value ? value.value : value
  if (raw === null || raw === undefined || raw === '') return null
  const n = Number(raw)
  return Number.isFinite(n) ? n : null
}

const firstNullableMoney = (...values) => {
  for (const value of values) {
    const n = toNullableMoneyNumber(value)
    if (n !== null) return n
  }
  return null
}

const fmtFeeRate = (amount, revenueBase) => {
  const fee = Math.abs(toMoneyNumber(amount))
  const base = Math.abs(toMoneyNumber(revenueBase))
  if (!base || !fee) return fee ? 'â€”' : '0%'
  const rate = (fee / base) * 100
  return `${rate.toLocaleString('vi-VN', { minimumFractionDigits: rate < 1 ? 2 : 1, maximumFractionDigits: 2 })}%`
}

export const renderFeeRow = (label, amount, revenueBase, extraStyle = '') => {
  const fee = toMoneyNumber(amount)
  return `
    <div class="fee-detail-row" style="display:grid;grid-template-columns:minmax(116px,1fr) 58px 76px;gap:10px;align-items:center;${extraStyle}">
      <span>${label}</span>
      <span style="text-align:right;color:var(--muted);font-variant-numeric:tabular-nums">${fmtFeeRate(fee, revenueBase)}</span>
      <b style="text-align:right;font-variant-numeric:tabular-nums">${fmt(fee)}</b>
    </div>`
}

const feeSourceInfo = order => {
  const source = String(order?.fee_source || '').trim()
  const isReal = Number(order?.fee_is_real || 0) === 1 || /api|get_escrow|order\.items|report|fee_details/i.test(source)
  if (isReal) {
    const label = source.includes('get_escrow_detail')
      ? 'PhÃ­ tháº­t tá»« Shopee Payment API'
      : source.includes('lazada')
        ? 'PhÃ­ tháº­t tá»« Lazada API'
        : 'PhÃ­ tháº­t tá»« dá»¯ liá»‡u API/bÃ¡o cÃ¡o'
    return { isReal: true, label, source }
  }
  return {
    isReal: false,
    label: 'Táº¡m tÃ­nh tá»« cáº¥u hÃ¬nh',
    source: source || 'ChÆ°a cÃ³ dÃ²ng phÃ­ API'
  }
}

export const feeSourceInfoV2 = order => {
  const breakdown = order?.fee_breakdown
  if (breakdown?.badge_text) {
    const tone = String(breakdown.badge_tone || 'estimate').trim()
    const palette = tone === 'api'
      ? { color: 'var(--green)', bg: 'rgba(34,197,94,.12)', border: 'rgba(34,197,94,.25)' }
      : tone === 'mixed'
        ? { color: 'var(--teal)', bg: 'rgba(20,184,166,.12)', border: 'rgba(20,184,166,.25)' }
        : { color: 'var(--orange)', bg: 'rgba(249,115,22,.12)', border: 'rgba(249,115,22,.25)' }
    return {
      isReal: tone === 'api',
      label: breakdown.badge_text,
      note: String(breakdown.note || '').trim(),
      source: String(order?.fee_source || '').trim(),
      palette
    }
  }

  const fallback = feeSourceInfo(order)
  return {
    ...fallback,
    note: fallback.note || '',
    palette: fallback.palette || { color: fallback.isReal ? 'var(--green)' : 'var(--orange)', bg: fallback.isReal ? 'rgba(34,197,94,.12)' : 'rgba(249,115,22,.12)', border: fallback.isReal ? 'rgba(34,197,94,.25)' : 'rgba(249,115,22,.25)' }
  }
}

const renderFeeGroup = (group, revenueBase) => {
  if (!group?.rows?.length) return ''
  const rowsHtml = group.rows.map(row => renderFeeRow(row.label, row.amount, revenueBase)).join('')
  return `
    <div style="margin-bottom:8px;padding:8px 9px;border-radius:8px;border:1px dashed var(--border);background:rgba(255,255,255,.02);">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;">
        <b style="font-size:11px;color:var(--text)">${group.label}</b>
        <span style="font-size:11px;color:var(--muted);font-variant-numeric:tabular-nums">${fmt(group.total || 0)}</span>
      </div>
      ${rowsHtml}
    </div>
  `
}

const renderFeeComparisonRow = (row, revenueBase) => {
  const hasAmount = row?.amount !== null && row?.amount !== undefined && row?.amount !== ''
  const amount = hasAmount ? toMoneyNumber(row.amount) : null
  const source = String(row?.source || '').trim()
  const palette = source === 'api'
    ? { text: 'API', color: 'var(--green)', bg: 'rgba(34,197,94,.12)' }
    : source === 'order'
      ? { text: 'ÄÆ¡n hÃ ng', color: 'var(--teal)', bg: 'rgba(20,184,166,.12)' }
      : { text: 'ChÆ°a cÃ³', color: 'var(--orange)', bg: 'rgba(249,115,22,.12)' }
  return `
    <div style="padding:5px 0;border-top:1px dashed rgba(148,163,184,.16);">
      <div class="fee-detail-row" style="display:grid;grid-template-columns:minmax(126px,1fr) 64px 78px;gap:10px;align-items:center;">
        <span>
          ${row.label || 'Äá»‘i soÃ¡t API'}
          <small style="margin-left:5px;padding:1px 5px;border-radius:999px;color:${palette.color};background:${palette.bg};font-size:10px;">${palette.text}</small>
        </span>
        <span style="text-align:right;color:var(--muted);font-variant-numeric:tabular-nums">${hasAmount ? fmtFeeRate(amount, revenueBase) : 'â€”'}</span>
        <b style="text-align:right;font-variant-numeric:tabular-nums">${hasAmount ? fmt(amount) : 'ChÆ°a cÃ³'}</b>
      </div>
      ${row.note ? `<div style="margin-top:2px;font-size:10px;color:var(--muted);line-height:1.35;">${row.note}</div>` : ''}
    </div>`
}

export const buildLegacyFeeBreakdownHtml = (order, revenueBase) => {
  let html = ''
  html += renderFeeRow('PhÃ­ cá»‘ Ä‘á»‹nh:', order.fee_platform, revenueBase)
  html += renderFeeRow('PhÃ­ thanh toÃ¡n:', order.fee_payment, revenueBase)
  html += renderFeeRow('PhÃ­ Affiliate/Freeship:', order.fee_affiliate, revenueBase)
  html += renderFeeRow('PhÃ­ Quáº£ng cÃ¡o:', order.fee_ads, revenueBase)
  html += renderFeeRow('PhÃ­ Dá»‹ch vá»¥/Thuáº¿:', order.fee_service, revenueBase)
  html += renderFeeRow('PhÃ­ PiShip:', order.fee_piship, revenueBase)
  html += renderFeeRow('PhÃ­ ÄÃ³ng gÃ³i:', order.fee_packaging, revenueBase)
  html += renderFeeRow('PhÃ­ NhÃ¢n cÃ´ng:', order.fee_labor, revenueBase)
  if (toMoneyNumber(order.return_fee) > 0) {
    html += renderFeeRow('PhÃ­ HoÃ n/Pháº¡t:', order.return_fee, revenueBase, 'color:var(--red);')
  }
  return html
}

export const buildPhase1FeeBreakdownHtml = (order, revenueBase) => {
  const breakdown = order?.fee_breakdown
  const groups = Array.isArray(breakdown?.groups) ? breakdown.groups : []
  const sections = groups.map(group => renderFeeGroup(group, revenueBase)).filter(Boolean).join('')
  const comparisons = Array.isArray(breakdown?.comparisons) ? breakdown.comparisons : []
  const comparisonRows = comparisons.map(row => renderFeeComparisonRow(row, revenueBase)).filter(Boolean).join('')
  if (!sections && !comparisonRows) return ''

  const totals = breakdown?.totals || {}
  const summaryRows = [
    ['PhÃ­ sÃ n tá»« API', totals.api_fee],
    ['Thuáº¿/kháº¥u trá»« tá»« API', totals.api_tax],
    ['Chi phÃ­ ná»™i bá»™', totals.internal],
    ['Æ¯á»›c tÃ­nh cÃ²n thiáº¿u', totals.estimate]
  ]
    .filter(([, amount]) => toMoneyNumber(amount) > 0)
    .map(([label, amount]) => `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:4px 0;">
        <span>${label}</span>
        <b style="font-variant-numeric:tabular-nums">${fmt(amount)}</b>
      </div>
    `)
    .join('')

  return `
    ${summaryRows ? `
      <div style="margin-bottom:8px;padding:8px 9px;border-radius:8px;border:1px solid rgba(148,163,184,.2);background:rgba(15,23,42,.18);">
        <div style="font-size:11px;color:var(--muted);margin-bottom:4px;text-transform:uppercase;letter-spacing:.04em;">Tá»•ng há»£p nguá»“n phÃ­</div>
        ${summaryRows}
      </div>
    ` : ''}
    ${comparisonRows ? `
      <div style="margin-bottom:8px;padding:8px 9px;border-radius:8px;border:1px solid rgba(20,184,166,.28);background:rgba(20,184,166,.08);">
        <div style="font-size:11px;color:var(--teal);margin-bottom:4px;text-transform:uppercase;letter-spacing:.04em;">Äá»‘i soÃ¡t giáº£m giÃ¡ / TTLK / ADS</div>
        <div style="font-size:10px;color:var(--muted);line-height:1.35;margin-bottom:4px;">Hiá»ƒn thá»‹ Ä‘á»ƒ so sÃ¡nh nguá»“n API; khÃ´ng cá»™ng trÃ¹ng vÃ o tá»•ng phÃ­ náº¿u khoáº£n Ä‘Ã£ náº±m trong doanh thu hoáº·c phÃ­ sÃ n.</div>
        ${comparisonRows}
      </div>
    ` : ''}
    ${sections}
  `
}

const feeGroupByKey = (order, key) => {
  const groups = Array.isArray(order?.fee_breakdown?.groups) ? order.fee_breakdown.groups : []
  return groups.find(group => String(group?.key || '') === key) || { rows: [], total: 0 }
}

const feeComparisonByCode = (order, code) => {
  const rows = Array.isArray(order?.fee_breakdown?.comparisons) ? order.fee_breakdown.comparisons : []
  return rows.find(row => String(row?.code || '') === code) || null
}

const feeComparisonAmount = (order, code, fallback = 0) => {
  const row = feeComparisonByCode(order, code)
  return row?.amount !== null && row?.amount !== undefined ? toMoneyNumber(row.amount) : toMoneyNumber(fallback)
}

const feePanelRow = (label, value, options = {}) => {
  const hasValue = value !== null && value !== undefined && value !== ''
  const amount = hasValue ? toMoneyNumber(value) : null
  const signed = options.sign === 'negative' && amount !== null ? -Math.abs(amount) : amount
  const showPercent = Boolean(options.basis || options.showPercent)
  const percentText = amount === null
    ? 'â€”'
    : options.basis
      ? fmtFeeRate(amount, options.basis)
      : (options.percentText || 'â€”')
  const cls = ['oms-finance-row']
  if (options.indent) cls.push('is-child')
  if (options.total) cls.push('is-total')
  if (options.tone) cls.push(`tone-${options.tone}`)
  return `
    <div class="${cls.join(' ')}">
      <span>${escapeFeeHtml(label)}${options.source ? `<small>${escapeFeeHtml(options.source)}</small>` : ''}</span>
      ${showPercent ? `<em>${percentText}</em>` : '<em></em>'}
      <b>${amount === null ? 'ChÆ°a cÃ³ dá»¯ liá»‡u' : fmt(signed)}</b>
    </div>
  `
}

const feePanelTextRow = (label, value, options = {}) => `
  <div class="oms-finance-row ${options.total ? 'is-total' : ''}">
    <span>${escapeFeeHtml(label)}</span>
    <em></em>
    <b>${escapeFeeHtml(value || 'ChÆ°a cÃ³ dá»¯ liá»‡u')}</b>
  </div>
`

const isExplicitFalse = value => value === false || value === 0 || value === '0' || String(value).toLowerCase() === 'false'

const estimatedIncomeSourceLabel = source => {
  const value = String(source || '').toLowerCase()
  if (value.includes('tiktok_seller_center_finance_transaction')) return 'Nguá»“n: TikTok Seller Center giao dá»‹ch quyáº¿t toÃ¡n'
  if (value.includes('tiktok_estimated_fee')) return 'Nguá»“n: TikTok Seller Center Ä‘Ã£ quÃ©t, chá» settlement xÃ¡c nháº­n'
  if (value.includes('cost_setting')) return 'Nguá»“n: cost setting / estimate'
  if (value.includes('lazada_finance_api')) return 'Nguá»“n: thiáº¿u Lazada Finance API'
  if (value.includes('orders_v2')) return 'Nguá»“n: orders_v2 estimate'
  return 'Nguá»“n: estimate'
}

const renderRowsFromGroup = (group, options = {}) => {
  const rows = Array.isArray(group?.rows) ? group.rows : []
  if (!rows.length) return '<div class="oms-finance-empty">ChÆ°a cÃ³ dá»¯ liá»‡u.</div>'
  return rows.map(row => feePanelRow(row.label, row.amount, {
    sign: options.sign || 'negative',
    source: row.source ? String(row.source).toUpperCase() : '',
    indent: true,
    tone: options.tone,
    basis: options.basis,
    showPercent: true
  })).join('')
}

const renderGroupSummaryRows = (order, basis) => {
  const totals = order?.fee_breakdown?.totals || {}
  return [
    ['Äiá»u chá»‰nh doanh thu khÃ´ng thuá»™c PhÃ­ sÃ n', totals.discounts],
    ['PhÃ­ sÃ n tá»« API', totals.api_fee],
    ['Thuáº¿/kháº¥u trá»« tá»« API', totals.api_tax],
    ['Chi phÃ­ ná»™i bá»™', totals.internal],
    ['Æ¯á»›c tÃ­nh cÃ²n thiáº¿u', totals.estimate]
  ]
    .filter(([, amount]) => toMoneyNumber(amount) > 0)
    .map(([label, amount]) => feePanelRow(label, amount, { sign: 'negative', basis, showPercent: true }))
    .join('') || '<div class="oms-finance-empty">ChÆ°a cÃ³ dá»¯ liá»‡u tá»•ng há»£p.</div>'
}

const renderComparisonRows = (order, basis) => {
  const rows = Array.isArray(order?.fee_breakdown?.comparisons) ? order.fee_breakdown.comparisons : []
  if (!rows.length) return '<div class="oms-finance-empty">ChÆ°a cÃ³ dÃ²ng Ä‘á»‘i soÃ¡t API.</div>'
  return rows.map(row => `
    <div class="oms-finance-source-row">
      <div>
        <b>${escapeFeeHtml(row.label || 'Äá»‘i soÃ¡t')}</b>
        ${row.note ? `<span>${escapeFeeHtml(row.note)}</span>` : ''}
      </div>
      <em>${row.amount === null || row.amount === undefined ? 'â€”' : fmtFeeRate(row.amount, basis)}</em>
      <strong>${row.amount === null || row.amount === undefined ? 'ChÆ°a cÃ³' : fmt(row.amount)}</strong>
      <small>${escapeFeeHtml(String(row.source || '').toUpperCase() || 'N/A')}</small>
    </div>
  `).join('')
}

// Fee popup runtime bindings still initialize here until OMS moves them into an explicit page init.
// Popup re-render owner nam o oms-fee-popup.js / oms-render.js qua syncOmsFeePopupAfterRender.
installOmsFeePopupWindowBindings()

export const buildOrderFinanceTabsHtml = (order, revenueBase, options = {}) => {
  const breakdown = order?.fee_breakdown || {}
  const totals = breakdown.totals || {}
  const taxonomy = breakdown.taxonomy || {}
  const taxonomyFields = taxonomy.fields || {}
  const fieldAmount = key => firstNullableMoney(
    taxonomyFields[key],
    taxonomyFields[key]?.value,
    order?.[key],
    totals?.[key],
    taxonomy?.[key]
  )
  const technicalFinanceSource = String(order.fee_source || order.source_detail || taxonomy.finance_source || order.finance_source || '').trim()
  const isTiktokSellerCenterFinance = /tiktok_seller_center/i.test(technicalFinanceSource)
  const discountGroup = feeGroupByKey(order, 'discounts')
  const settlementGroup = feeGroupByKey(order, 'settlement_deduction')
  const apiFeeGroup = feeGroupByKey(order, 'api_fee')
  const apiTaxGroup = feeGroupByKey(order, 'api_tax')
  const internalGroup = feeGroupByKey(order, 'internal')
  const estimateGroupRaw = feeGroupByKey(order, 'estimate')
  const estimateGroup = isTiktokSellerCenterFinance ? { ...estimateGroupRaw, rows: [] } : estimateGroupRaw
  const shopDiscount = feeComparisonAmount(order, 'discount_shop', toMoneyNumber(order.discount_shop) + toMoneyNumber(order.discount_combo))
  const platformDiscount = toMoneyNumber(order.platform_voucher_total ?? totals.platform_voucher_total ?? order.discount_shopee)
  const platformFundedVoucher = toMoneyNumber(order.platform_funded_voucher_amount ?? totals.platform_funded_voucher_amount)
  const sellerCofundedVoucher = toMoneyNumber(order.seller_cofunded_voucher_amount ?? totals.seller_cofunded_voucher_amount)
  const buyerShippingPaid = fieldAmount('buyer_shipping_paid')
  const productAfterShopDiscount = fieldAmount('product_revenue_after_shop_discount') ?? toMoneyNumber(revenueBase)
  const buyerTotalPaid = toMoneyNumber(order.buyer_total_paid ?? totals.buyer_total_paid ?? revenueBase - platformDiscount)
  const productOriginal = fieldAmount('product_original_amount')
  const feeDisplayTotal = toMoneyNumber(options.feeDisplayTotal ?? order.fee_display_total ?? order.fee)
  const actualIncomeFlag = order.actual_income_available ?? totals.actual_income_available ?? breakdown.taxonomy?.actual_income_available
  const actualIncomeAvailable = !isExplicitFalse(actualIncomeFlag)
  const settlementAmount = firstNullableMoney(order.actual_income_settlement, totals.actual_income_settlement, order.fee_detail_settlement)
  const estimatedIncome = firstNullableMoney(order.estimated_income, totals.estimated_income, taxonomy.estimated_income)
  const estimatedSource = order.estimated_income_source ?? totals.estimated_income_source ?? breakdown.taxonomy?.estimated_income_source
  const estimatedSourceText = estimatedIncomeSourceLabel(estimatedSource)
  const tiktokPendingSettlementLabel = 'Thực nhận tạm tính'
  const tiktokPendingSettlementRefreshNote = 'Sẽ cập nhật lại khi quét được settlement thật từ TikTok'
  const netReceived = actualIncomeAvailable
    ? (settlementAmount ?? firstNullableMoney(order.actual_income, totals.actual_income) ?? (toMoneyNumber(revenueBase) - feeDisplayTotal))
    : 0
  const profitBasis = toMoneyNumber(order.profit_basis ?? totals.profit_basis ?? breakdown.taxonomy?.profit_basis ?? (actualIncomeAvailable ? netReceived : productAfterShopDiscount))
  const estimatedIncomeDisplay = estimatedIncome ?? profitBasis
  const tiktokPendingSettlementNote = `${tiktokPendingSettlementLabel}: <b>${fmt(estimatedIncomeDisplay)}</b>. ${escapeFeeHtml(estimatedSourceText)}. ${tiktokPendingSettlementRefreshNote}.`
  const profitLabel = actualIncomeAvailable ? 'LÃ£i thá»±c' : 'LÃ£i táº¡m tÃ­nh'
  const profitReal = toMoneyNumber(order.profit_real)
  const feeInfo = options.feeInfo || feeSourceInfoV2(order)
  const feeDelta = toMoneyNumber(options.feeDelta)
  const totalTax = toMoneyNumber(totals.api_tax) || toMoneyNumber(order.tax_flat) + toMoneyNumber(order.tax_income)
  const adsFee = toMoneyNumber(order.ads_fee_total ?? totals.ads_fee_total ?? order.fee_ads)
  const pishipFee = toMoneyNumber(order.piship_fee ?? totals.piship_fee ?? order.fee_piship)
  const sfrServiceFee = toMoneyNumber(order.sfr_service_fee ?? totals.sfr_service_fee ?? breakdown.taxonomy?.sfr_service_fee)
  const platformDeductionTotal = toMoneyNumber(order.platform_deduction_total ?? totals.platform_deduction_total ?? breakdown.taxonomy?.platform_deduction_total ?? feeDisplayTotal)
  const pishipLabel = isTiktokSellerCenterFinance
    ? 'PiShip'
    : (order.piship_fee_source_type === 'api' || totals.piship_fee_source_type === 'api'
      ? 'PiShip tá»« API Shopee'
      : 'PiShip / Cost setting')
  const opsOther = isTiktokSellerCenterFinance ? 0 : Math.max(0, toMoneyNumber(order.ops_cost_setting_total ?? totals.ops_cost_setting_total) - pishipFee)
  const percentBasisLabel = totals.percent_basis_label || 'NgÆ°á»i mua thanh toÃ¡n'

  return `
    <div class="oms-fee-panel-head">
      <div>
        <span>Báº£ng kÃª Ä‘Æ¡n hÃ ng</span>
        <b>${escapeFeeHtml(order.order_id || '')}</b>
      </div>
      <small style="background:${feeInfo.palette.bg};color:${feeInfo.palette.color};border-color:${feeInfo.palette.border};">${escapeFeeHtml(feeInfo.label)}</small>
    </div>
    ${feeInfo.note ? `<div class="oms-fee-note" style="background:${feeInfo.palette.bg};border-color:${feeInfo.palette.border};color:${feeInfo.palette.color};">${escapeFeeHtml(feeInfo.note)}</div>` : ''}
    ${Math.abs(feeDelta) >= 1 ? `<div class="oms-fee-note muted">ChÃªnh lá»‡ch so vá»›i dá»¯ liá»‡u cÅ© trong orders_v2: <b>${feeDelta >= 0 ? '+' : ''}${fmt(feeDelta)}</b>.</div>` : ''}
    <div class="oms-fee-note muted">% tính trên ${escapeFeeHtml(percentBasisLabel)}. Giảm giá shop tự cài chỉ dùng để giải thích giá, không nằm trong Tổng khấu trừ.</div>
    ${isTiktokSellerCenterFinance ? `<div class="oms-fee-note muted">Nguá»“n doanh thu TikTok: <b>TikTok Seller Center</b>. ${actualIncomeAvailable ? 'Đã có <b>Thực nhận ví</b> từ settlement đã chốt.' : tiktokPendingSettlementNote}</div>` : ''}
    <div class="oms-finance-tabs" role="tablist" aria-label="NhÃ³m sá»‘ liá»‡u Ä‘Æ¡n hÃ ng">
      <button type="button" class="active" data-oms-finance-tab="customer" onclick="event.stopPropagation();switchOmsFinanceTab(this,'customer')">KhÃ¡ch thanh toÃ¡n</button>
      <button type="button" data-oms-finance-tab="platform" onclick="event.stopPropagation();switchOmsFinanceTab(this,'platform')">SÃ n thanh toÃ¡n</button>
      <button type="button" data-oms-finance-tab="profit" onclick="event.stopPropagation();switchOmsFinanceTab(this,'profit')">Lá»£i nhuáº­n</button>
      <button type="button" data-oms-finance-tab="source" onclick="event.stopPropagation();switchOmsFinanceTab(this,'source')">Nguá»“n API</button>
    </div>
    <div class="oms-finance-panels">
      <section class="oms-finance-panel active" data-oms-finance-panel="customer">
        ${feePanelTextRow('PhÆ°Æ¡ng thá»©c thanh toÃ¡n', order.payment_method || order.payment_channel || 'ChÆ°a cÃ³ dá»¯ liá»‡u')}
        ${feePanelRow('Tiá»n sáº£n pháº©m sau KM shop', productAfterShopDiscount, { tone: 'positive', basis: revenueBase, showPercent: true })}
        ${feePanelRow('GiÃ¡ sáº£n pháº©m ban Ä‘áº§u', productOriginal, { indent: true, basis: revenueBase, showPercent: true })}
        ${feePanelRow('Giáº£m giÃ¡ shop tá»± cÃ i', shopDiscount, { sign: 'negative', indent: true, basis: revenueBase, showPercent: true })}
        ${feePanelRow('PhÃ­ váº­n chuyá»ƒn ngÆ°á»i mua tráº£', buyerShippingPaid, { tone: 'positive', basis: revenueBase, showPercent: true })}
        ${feePanelRow('Tá»•ng doanh thu bÃ¡o cÃ¡o', revenueBase, { total: true, tone: 'positive', basis: revenueBase, showPercent: true })}
        ${feePanelRow('Shopee Voucher / voucher sÃ n', platformDiscount, { sign: 'negative', basis: revenueBase, showPercent: true })}
        ${feePanelRow('NgÆ°á»i mua thanh toÃ¡n', buyerTotalPaid, { total: true, tone: 'positive', basis: revenueBase, showPercent: true })}
      </section>
      <section class="oms-finance-panel" data-oms-finance-panel="platform">
        ${feePanelRow(isTiktokSellerCenterFinance && !actualIncomeAvailable ? 'Doanh thu Æ°á»›c tÃ­nh' : 'Tá»•ng doanh thu bÃ¡o cÃ¡o', revenueBase, { tone: 'positive', basis: revenueBase, showPercent: true })}
        ${sellerCofundedVoucher > 0 ? feePanelRow('Voucher Ä‘á»“ng tÃ i trá»£ ngÆ°á»i bÃ¡n chá»‹u', sellerCofundedVoucher, { sign: 'negative', basis: revenueBase, showPercent: true }) : ''}
        ${platformFundedVoucher > 0 ? feePanelRow('Voucher pháº§n sÃ n tÃ i trá»£', platformFundedVoucher, { basis: revenueBase, showPercent: true, source: 'KhÃ´ng trá»« shop' }) : ''}
        ${settlementGroup.rows?.length ? `<div class="oms-finance-section-title">Kháº¥u trá»« settlement</div>${renderRowsFromGroup(settlementGroup, { sign: 'negative', basis: revenueBase })}` : ''}
        ${apiFeeGroup.rows?.length ? `<div class="oms-finance-section-title">${escapeFeeHtml(apiFeeGroup.label || (isTiktokSellerCenterFinance ? 'PhÃ­ sÃ n tá»« TikTok Seller Center' : 'PhÃ­ sÃ n tá»« API'))}</div>${renderRowsFromGroup(apiFeeGroup, { sign: 'negative', basis: revenueBase })}` : ''}
        ${apiTaxGroup.rows?.length ? `<div class="oms-finance-section-title">${escapeFeeHtml(apiTaxGroup.label || (isTiktokSellerCenterFinance ? 'Thuáº¿/kháº¥u trá»« tá»« TikTok Seller Center' : 'Thuáº¿/kháº¥u trá»«'))}</div>${renderRowsFromGroup(apiTaxGroup, { sign: 'negative', basis: revenueBase })}` : ''}
        ${estimateGroup.rows?.length ? `<div class="oms-finance-section-title">Æ¯á»›c tÃ­nh cÃ²n thiáº¿u</div>${renderRowsFromGroup(estimateGroup, { sign: 'negative', tone: 'warning', basis: revenueBase })}` : ''}
        ${isTiktokSellerCenterFinance && !actualIncomeAvailable && platformDeductionTotal > 0 ? feePanelRow('Tá»•ng phÃ­ Æ°á»›c tÃ­nh', platformDeductionTotal, { sign: 'negative', tone: 'warning', basis: revenueBase, showPercent: true }) : ''}
        ${sfrServiceFee > 0 ? feePanelRow('PhÃ­ SFR', sfrServiceFee, { sign: 'negative', basis: revenueBase, showPercent: true }) : ''}
        ${actualIncomeAvailable
          ? feePanelRow('Thá»±c nháº­n vá» vÃ­', netReceived, { total: true, tone: netReceived >= 0 ? 'positive' : 'negative', basis: revenueBase, showPercent: true })
          : `${feePanelRow(isTiktokSellerCenterFinance ? tiktokPendingSettlementLabel : 'Thá»±c nháº­n táº¡m tÃ­nh', estimatedIncomeDisplay, { total: true, tone: estimatedIncomeDisplay >= 0 ? 'positive' : 'warning', basis: revenueBase, showPercent: true })}${feePanelTextRow('Nguá»“n Æ°á»›c tÃ­nh', estimatedSourceText)}`}
      </section>
      <section class="oms-finance-panel" data-oms-finance-panel="profit">
        ${actualIncomeAvailable
          ? feePanelRow('Thá»±c nháº­n vÃ­', netReceived, { tone: 'positive', basis: revenueBase, showPercent: true })
          : `${feePanelRow(isTiktokSellerCenterFinance ? tiktokPendingSettlementLabel : 'Thá»±c nháº­n táº¡m tÃ­nh', estimatedIncomeDisplay, { tone: 'positive', basis: revenueBase, showPercent: true })}${feePanelTextRow('Nguá»“n', estimatedSourceText)}`}
        ${feePanelRow('GiÃ¡ vá»‘n', order.cost_real || 0, { sign: 'negative', basis: profitBasis || revenueBase, showPercent: true })}
        ${feePanelRow('ADS ngoÃ i vÃ­', adsFee, { sign: 'negative', basis: profitBasis || revenueBase, showPercent: true })}
        ${feePanelRow(pishipLabel, pishipFee, { sign: 'negative', basis: profitBasis || revenueBase, showPercent: true })}
        ${opsOther > 0 ? feePanelRow('PhÃ­ váº­n hÃ nh khÃ¡c', opsOther, { sign: 'negative', basis: profitBasis || revenueBase, showPercent: true }) : ''}
        ${feePanelRow(profitLabel, profitReal, { total: true, tone: profitReal >= 0 ? 'positive' : 'negative', basis: profitBasis || revenueBase, showPercent: true })}
      </section>
      <section class="oms-finance-panel" data-oms-finance-panel="source">
        ${isTiktokSellerCenterFinance ? `
          ${feePanelTextRow('Nguá»“n dá»¯ liá»‡u', 'TikTok Seller Center detail')}
          ${feePanelTextRow('Tráº¡ng thÃ¡i settlement', actualIncomeAvailable ? 'ÄÃ£ cÃ³ Thá»±c nháº­n vÃ­' : 'Chờ settlement / chưa có Thực nhận ví')}
          ${actualIncomeAvailable
            ? feePanelTextRow('Thá»±c nháº­n vÃ­', 'Đã chốt từ settlement')
            : `${feePanelRow(tiktokPendingSettlementLabel, estimatedIncomeDisplay, { total: true, tone: 'warning', basis: revenueBase, showPercent: true })}${feePanelTextRow('Nguá»“n Æ°á»›c tÃ­nh', estimatedSourceText)}${feePanelTextRow('Ghi chÃº', tiktokPendingSettlementRefreshNote)}`}
        ` : ''}
        ${renderGroupSummaryRows(order, revenueBase)}
        <div class="oms-finance-section-title">Äá»‘i soÃ¡t API</div>
        ${renderComparisonRows(order, revenueBase)}
      </section>
    </div>
  `
}
