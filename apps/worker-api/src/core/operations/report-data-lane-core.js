import { addDaysYmd, cleanText } from '../orders/analytics-shared-core.js'

const SHOPEE_DATA_REPORTS = new Set(['hoa_don', 'don_hang'])

function numeric(value) {
  const number = Number(value)
  return Number.isFinite(number) ? number : 0
}

function positiveInt(value, min, max, fallback) {
  const number = Number.parseInt(value, 10)
  if (!Number.isFinite(number)) return fallback
  return Math.min(Math.max(number, min), max)
}

function normalizeDate(value) {
  const text = cleanText(value)
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : ''
}

function normalizePlatform(value) {
  return cleanText(value).toLowerCase()
}

function readShopList(value) {
  if (Array.isArray(value)) return value.map(cleanText).filter(Boolean)
  return cleanText(value).split(',').map(cleanText).filter(Boolean)
}

export function isSupportedReportDataLane(platform, reportKey) {
  return normalizePlatform(platform) === 'shopee' && SHOPEE_DATA_REPORTS.has(cleanText(reportKey))
}

export function csvEscape(value) {
  const text = value == null ? '' : String(value)
  if (!/[",\n]/.test(text)) return text
  return `"${text.replace(/"/g, '""')}"`
}

export function rowsToCsv(columns = [], rows = []) {
  const header = columns.map(column => csvEscape(column.label)).join(',')
  const lines = rows.map(row => columns.map(column => csvEscape(row[column.key])).join(','))
  return [header, ...lines].join('\n')
}

function baseFilters(options = {}) {
  const platform = normalizePlatform(options.platform)
  const reportKey = cleanText(options.report_key || options.reportKey)
  const from = normalizeDate(options.from || options.from_date || options.date_from)
  const to = normalizeDate(options.to || options.to_date || options.date_to)
  const shops = readShopList(options.shop || options.shops)
  const limit = positiveInt(options.limit, 1, 5000, 200)
  return { platform, reportKey, from, to, shops, limit }
}

function sqlWithShops(prefix, shops = []) {
  if (!shops.length) return { sql: '', params: [] }
  return {
    sql: ` AND ${prefix} IN (${shops.map(() => '?').join(',')})`,
    params: [...shops]
  }
}

function shopeeFeeNumberExpr(path) {
  return `COALESCE(ABS(CAST(CASE WHEN json_valid(f.raw_data) THEN json_extract(f.raw_data, '${path}') ELSE 0 END AS REAL)), 0)`
}

async function loadShopeeOrderData(env, filters) {
  const shopFilter = sqlWithShops(`COALESCE(NULLIF(o.shop, ''), '')`, filters.shops)
  const summary = await env.DB.prepare(`
    SELECT
      COUNT(*) AS row_count,
      SUM(COALESCE(o.revenue, 0)) AS revenue_total,
      SUM(CASE WHEN LOWER(COALESCE(o.oms_status, '')) IN ('completed', 'delivered') THEN 1 ELSE 0 END) AS completed_count,
      SUM(CASE WHEN LOWER(COALESCE(o.oms_status, '')) IN ('cancelled', 'canceled', 'returned') THEN 1 ELSE 0 END) AS cancelled_count
    FROM orders_v2 o
    WHERE LOWER(COALESCE(o.platform, '')) = 'shopee'
      AND LOWER(COALESCE(o.order_type, 'normal')) = 'normal'
      AND COALESCE(o.order_date, '') >= ?
      AND COALESCE(o.order_date, '') < ?
      ${shopFilter.sql}
  `).bind(filters.from, addDaysYmd(filters.to, 1), ...shopFilter.params).first()

  const { results } = await env.DB.prepare(`
    SELECT
      o.order_id,
      COALESCE(o.order_date, '') AS order_date,
      COALESCE(o.shop, '') AS shop,
      COALESCE(o.customer_name, '') AS customer_name,
      COALESCE(o.customer_phone, '') AS customer_phone,
      COALESCE(o.revenue, 0) AS revenue,
      COALESCE(o.oms_status, '') AS oms_status,
      COALESCE(o.shipping_status, '') AS shipping_status,
      COALESCE(o.tracking_number, '') AS tracking_number,
      COALESCE((
        SELECT COUNT(1)
        FROM order_items oi
        WHERE oi.order_id = o.order_id
      ), 0) AS item_count
    FROM orders_v2 o
    WHERE LOWER(COALESCE(o.platform, '')) = 'shopee'
      AND LOWER(COALESCE(o.order_type, 'normal')) = 'normal'
      AND COALESCE(o.order_date, '') >= ?
      AND COALESCE(o.order_date, '') < ?
      ${shopFilter.sql}
    ORDER BY COALESCE(o.order_date, '') DESC, o.order_id DESC
    LIMIT ?
  `).bind(filters.from, addDaysYmd(filters.to, 1), ...shopFilter.params, filters.limit).all()

  const rows = (results || []).map(row => ({
    order_id: cleanText(row.order_id),
    order_date: cleanText(row.order_date),
    shop: cleanText(row.shop),
    customer_name: cleanText(row.customer_name),
    customer_phone: cleanText(row.customer_phone),
    revenue: numeric(row.revenue),
    oms_status: cleanText(row.oms_status),
    shipping_status: cleanText(row.shipping_status),
    tracking_number: cleanText(row.tracking_number),
    item_count: Number(row.item_count || 0) || 0
  }))

  return {
    status: 'ok',
    mode: 'normalized_api_data',
    platform: 'shopee',
    report_key: 'don_hang',
    report_label: 'Đơn hàng',
    from_date: filters.from,
    to_date: filters.to,
    shop_count: filters.shops.length || 0,
    shops: filters.shops,
    source_label: 'Order Core từ Shopee API',
    source_routes: ['/api/orders/sync-api-orders'],
    summary: {
      row_count: Number(summary?.row_count || 0) || 0,
      revenue_total: numeric(summary?.revenue_total),
      completed_count: Number(summary?.completed_count || 0) || 0,
      cancelled_count: Number(summary?.cancelled_count || 0) || 0
    },
    columns: [
      { key: 'order_id', label: 'Mã đơn' },
      { key: 'order_date', label: 'Ngày đơn' },
      { key: 'shop', label: 'Shop' },
      { key: 'customer_name', label: 'Khách hàng' },
      { key: 'customer_phone', label: 'Điện thoại' },
      { key: 'revenue', label: 'Doanh thu' },
      { key: 'oms_status', label: 'Trạng thái OMS' },
      { key: 'shipping_status', label: 'Trạng thái vận chuyển' },
      { key: 'tracking_number', label: 'Mã vận đơn' },
      { key: 'item_count', label: 'Số dòng hàng' }
    ],
    rows
  }
}

async function loadShopeeFeeData(env, filters) {
  const shopFilter = sqlWithShops(`COALESCE(NULLIF(f.shop, ''), NULLIF(o.shop, ''), '')`, filters.shops)
  const summary = await env.DB.prepare(`
    SELECT
      COUNT(*) AS row_count,
      SUM(COALESCE(o.revenue, ${shopeeFeeNumberExpr("$.order_income.buyer_total_amount")}, 0)) AS revenue_total,
      SUM(COALESCE(f.total_fees, 0)) AS fee_total,
      SUM(COALESCE(f.settlement, ${shopeeFeeNumberExpr("$.order_income.escrow_amount")}, 0)) AS settlement_total,
      SUM(${shopeeFeeNumberExpr("$.order_income.voucher_from_seller")} + ${shopeeFeeNumberExpr("$.order_income.seller_discount")}) AS voucher_shop_total,
      SUM(${shopeeFeeNumberExpr("$.order_income.voucher_from_shopee")} + ${shopeeFeeNumberExpr("$.order_income.shopee_discount")} + ${shopeeFeeNumberExpr("$.order_income.coins")} + ${shopeeFeeNumberExpr("$.order_income.ads_voucher_discount")}) AS shopee_support_total
    FROM order_fee_details f
    LEFT JOIN orders_v2 o ON o.order_id = f.order_id
    WHERE LOWER(COALESCE(f.platform, '')) = 'shopee'
      AND COALESCE(f.source, '') = 'shopee.payment.get_escrow_detail'
      AND COALESCE(NULLIF(o.order_date, ''), substr(COALESCE(f.updated_at, ''), 1, 10)) >= ?
      AND COALESCE(NULLIF(o.order_date, ''), substr(COALESCE(f.updated_at, ''), 1, 10)) < ?
      ${shopFilter.sql}
  `).bind(filters.from, addDaysYmd(filters.to, 1), ...shopFilter.params).first()

  const { results } = await env.DB.prepare(`
    SELECT
      f.order_id,
      COALESCE(NULLIF(o.order_date, ''), substr(COALESCE(f.updated_at, ''), 1, 10)) AS order_date,
      COALESCE(NULLIF(f.shop, ''), NULLIF(o.shop, ''), '') AS shop,
      COALESCE(o.customer_name, '') AS customer_name,
      COALESCE(o.revenue, ${shopeeFeeNumberExpr("$.order_income.buyer_total_amount")}, 0) AS revenue,
      COALESCE(f.total_fees, 0) AS total_fees,
      COALESCE(f.settlement, ${shopeeFeeNumberExpr("$.order_income.escrow_amount")}, 0) AS settlement,
      COALESCE(f.fee_commission, 0) AS fee_commission,
      COALESCE(f.fee_payment, 0) AS fee_payment,
      COALESCE(f.fee_service, 0) AS fee_service,
      COALESCE(f.fee_affiliate, 0) AS fee_affiliate,
      COALESCE(f.fee_piship, 0) AS fee_piship,
      COALESCE(f.fee_handling, 0) AS fee_handling,
      COALESCE(f.fee_ads, 0) AS fee_ads,
      COALESCE(f.tax_vat, 0) AS tax_vat,
      COALESCE(f.tax_pit, 0) AS tax_pit,
      ${shopeeFeeNumberExpr("$.order_income.voucher_from_seller")} AS voucher_from_seller,
      ${shopeeFeeNumberExpr("$.order_income.seller_discount")} AS seller_discount,
      ${shopeeFeeNumberExpr("$.order_income.voucher_from_shopee")} AS voucher_from_shopee,
      ${shopeeFeeNumberExpr("$.order_income.shopee_discount")} AS shopee_discount,
      ${shopeeFeeNumberExpr("$.order_income.coins")} AS coins,
      ${shopeeFeeNumberExpr("$.order_income.ads_voucher_discount")} AS ads_voucher_discount
    FROM order_fee_details f
    LEFT JOIN orders_v2 o ON o.order_id = f.order_id
    WHERE LOWER(COALESCE(f.platform, '')) = 'shopee'
      AND COALESCE(f.source, '') = 'shopee.payment.get_escrow_detail'
      AND COALESCE(NULLIF(o.order_date, ''), substr(COALESCE(f.updated_at, ''), 1, 10)) >= ?
      AND COALESCE(NULLIF(o.order_date, ''), substr(COALESCE(f.updated_at, ''), 1, 10)) < ?
      ${shopFilter.sql}
    ORDER BY order_date DESC, f.order_id DESC
    LIMIT ?
  `).bind(filters.from, addDaysYmd(filters.to, 1), ...shopFilter.params, filters.limit).all()

  const rows = (results || []).map(row => {
    const voucherShop = numeric(row.voucher_from_seller) + numeric(row.seller_discount)
    const shopeeSupport = numeric(row.voucher_from_shopee) + numeric(row.shopee_discount) + numeric(row.coins) + numeric(row.ads_voucher_discount)
    return {
      order_id: cleanText(row.order_id),
      order_date: cleanText(row.order_date),
      shop: cleanText(row.shop),
      customer_name: cleanText(row.customer_name),
      revenue: numeric(row.revenue),
      total_fees: numeric(row.total_fees),
      settlement: numeric(row.settlement),
      fee_commission: numeric(row.fee_commission),
      fee_payment: numeric(row.fee_payment),
      fee_service: numeric(row.fee_service),
      fee_affiliate: numeric(row.fee_affiliate),
      fee_piship: numeric(row.fee_piship),
      fee_handling: numeric(row.fee_handling),
      fee_ads: numeric(row.fee_ads),
      tax_vat: numeric(row.tax_vat),
      tax_pit: numeric(row.tax_pit),
      voucher_shop: voucherShop,
      shopee_support_total: shopeeSupport
    }
  })

  return {
    status: 'ok',
    mode: 'normalized_api_data',
    platform: 'shopee',
    report_key: 'hoa_don',
    report_label: 'Hóa đơn và phí',
    from_date: filters.from,
    to_date: filters.to,
    shop_count: filters.shops.length || 0,
    shops: filters.shops,
    source_label: 'Finance Core từ Shopee escrow detail',
    source_routes: ['/api/income/shopee/escrow-list', '/api/income/shopee/escrow-detail', '/api/income/shopee/fee-discounts'],
    summary: {
      row_count: Number(summary?.row_count || 0) || 0,
      revenue_total: numeric(summary?.revenue_total),
      fee_total: numeric(summary?.fee_total),
      settlement_total: numeric(summary?.settlement_total),
      voucher_shop_total: numeric(summary?.voucher_shop_total),
      shopee_support_total: numeric(summary?.shopee_support_total)
    },
    columns: [
      { key: 'order_id', label: 'Mã đơn' },
      { key: 'order_date', label: 'Ngày đơn' },
      { key: 'shop', label: 'Shop' },
      { key: 'customer_name', label: 'Khách hàng' },
      { key: 'revenue', label: 'Doanh thu' },
      { key: 'total_fees', label: 'Tổng phí' },
      { key: 'settlement', label: 'Thanh toán ròng' },
      { key: 'fee_commission', label: 'Phí hoa hồng' },
      { key: 'fee_payment', label: 'Phí thanh toán' },
      { key: 'fee_service', label: 'Phí dịch vụ' },
      { key: 'fee_affiliate', label: 'Phí tiếp thị liên kết' },
      { key: 'fee_piship', label: 'PiShip/SFR' },
      { key: 'fee_handling', label: 'Phí xử lý' },
      { key: 'fee_ads', label: 'Phí quảng cáo' },
      { key: 'tax_vat', label: 'VAT' },
      { key: 'tax_pit', label: 'PIT' },
      { key: 'voucher_shop', label: 'Voucher shop' },
      { key: 'shopee_support_total', label: 'Shopee hỗ trợ' }
    ],
    rows
  }
}

export async function getReportDataLane(env, options = {}) {
  const filters = baseFilters(options)
  if (!filters.from || !filters.to) {
    return {
      status: 'error',
      error: 'date_range_required',
      message: 'Cần chọn từ ngày và đến ngày cho dữ liệu đã chuẩn hóa.'
    }
  }
  if (!isSupportedReportDataLane(filters.platform, filters.reportKey)) {
    return {
      status: 'error',
      error: 'report_data_lane_not_supported',
      message: 'Mục dữ liệu đã chuẩn hóa hiện chỉ mở cho Shopee Hóa đơn/phí và Đơn hàng.'
    }
  }
  if (filters.reportKey === 'don_hang') return loadShopeeOrderData(env, filters)
  return loadShopeeFeeData(env, filters)
}
