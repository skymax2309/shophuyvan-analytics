import { listMarketplaceShopCapabilities } from '../marketplace/shop-capability-core.js'

const PLATFORM_ORDER = ['shopee', 'lazada', 'tiktok']
const REPORT_ORDER = ['doanh_thu', 'hoa_don', 'don_hang']

const PLATFORM_LABELS = {
  shopee: 'Shopee',
  lazada: 'Lazada',
  tiktok: 'TikTok'
}

const REPORT_LABELS = {
  doanh_thu: 'Doanh thu',
  hoa_don: 'Hoa don va phi',
  don_hang: 'Don hang'
}

function cleanText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim()
}

function lowerText(value) {
  return cleanText(value).toLowerCase()
}

function laneLabel(lane) {
  if (lane === 'api') return 'Tải thẳng'
  if (lane === 'browser_bot') return 'Bot trình duyệt'
  if (lane === 'manual_file') return 'Nhập file'
  return 'Chưa hỗ trợ'
}

function reportTypeLabel(reportKey) {
  return REPORT_LABELS[reportKey] || reportKey
}

function platformLabel(platform) {
  return PLATFORM_LABELS[platform] || platform.toUpperCase()
}

function shopKeyFromRow(row = {}) {
  return cleanText(row.shop_name) || cleanText(row.user_name) || cleanText(row.api_shop_id) || cleanText(row.id)
}

function baseLane(reportKey) {
  return {
    report_key: reportKey,
    report_label: reportTypeLabel(reportKey),
    lane: 'not_supported',
    lane_label: laneLabel('not_supported'),
    action_type: '',
    action_label: '',
    eligible: false,
    file_api_supported: false,
    data_api_supported: false,
    local_api_routes: [],
    official_api_endpoints: [],
    operator_message: 'Hệ thống chưa có cách lấy báo cáo cho mục này.'
  }
}

function shopeeLane(row, reportKey) {
  const isApiShop = lowerText(row.capability_mode) === 'api_active'
  if (reportKey === 'doanh_thu' && isApiShop) {
    return {
      report_key: reportKey,
      report_label: reportTypeLabel(reportKey),
      lane: 'api',
      lane_label: laneLabel('api'),
      action_type: 'shopee_income_report',
      action_label: 'Tải thẳng bằng API',
      eligible: true,
      file_api_supported: true,
      data_api_supported: true,
      local_api_routes: ['/api/income/shopee/generate-report', '/api/income/shopee/report'],
      official_api_endpoints: ['/api/v2/payment/generate_income_report', '/api/v2/payment/get_income_report'],
      api_endpoint: '/api/income/shopee/generate-report',
      api_status_endpoint: '/api/income/shopee/report',
      operator_message: 'Tải thẳng file doanh thu bằng Shopee Payment API, không cần mở trình duyệt.'
    }
  }

  if (reportKey === 'doanh_thu') {
    return {
      report_key: reportKey,
      report_label: reportTypeLabel(reportKey),
      lane: 'browser_bot',
      lane_label: laneLabel('browser_bot'),
      action_type: 'legacy_report',
      action_label: 'Tạo lệnh bot',
      eligible: true,
      file_api_supported: false,
      data_api_supported: false,
      local_api_routes: [],
      official_api_endpoints: [],
      operator_message: 'Shop này chưa có đường tải thẳng hợp lệ cho doanh thu, nên vẫn lấy file qua bot trình duyệt.'
    }
  }

  if (reportKey === 'hoa_don') {
    return {
      report_key: reportKey,
      report_label: reportTypeLabel(reportKey),
      lane: 'browser_bot',
      lane_label: laneLabel('browser_bot'),
      action_type: 'legacy_report',
      action_label: 'Tạo lệnh bot',
      eligible: true,
      file_api_supported: false,
      data_api_supported: isApiShop,
      local_api_routes: isApiShop ? ['/api/income/shopee/escrow-list', '/api/income/shopee/escrow-detail', '/api/income/shopee/fee-discounts', '/api/income/shopee/wallet-transactions'] : [],
      official_api_endpoints: isApiShop ? ['/api/v2/payment/get_escrow_list', '/api/v2/payment/get_escrow_detail', '/api/v2/payment/get_wallet_transaction_list', '/api/v2/order/get_buyer_invoice_info'] : [],
      operator_message: isApiShop
        ? 'Shop này đã có dữ liệu Payment API để đọc phí và hóa đơn theo giao dịch, nhưng chưa có đường tải file tháng phù hợp nên vẫn dùng bot trình duyệt.'
        : 'Shop này đang lấy file hóa đơn và phí qua bot trình duyệt.'
    }
  }

  if (reportKey === 'don_hang') {
    return {
      report_key: reportKey,
      report_label: reportTypeLabel(reportKey),
      lane: 'browser_bot',
      lane_label: laneLabel('browser_bot'),
      action_type: 'legacy_report',
      action_label: 'Tạo lệnh bot',
      eligible: true,
      file_api_supported: false,
      data_api_supported: isApiShop,
      local_api_routes: isApiShop ? ['/api/orders/sync-api-orders'] : [],
      official_api_endpoints: isApiShop ? ['/api/v2/order/get_order_list', '/api/v2/order/get_order_detail'] : [],
      operator_message: isApiShop
        ? 'Shop này đã có Order API để đọc danh sách và chi tiết đơn, nhưng chưa có đường tải file đơn hàng phù hợp nên vẫn dùng bot trình duyệt.'
        : 'Shop này đang lấy file báo cáo đơn hàng qua bot trình duyệt.'
    }
  }

  return baseLane(reportKey)
}

function lazadaLane(row, reportKey) {
  const isApiShop = lowerText(row.capability_mode) === 'api_active'
  if (!REPORT_ORDER.includes(reportKey)) return baseLane(reportKey)
  if (reportKey === 'doanh_thu') {
    return {
      report_key: reportKey,
      report_label: reportTypeLabel(reportKey),
      lane: 'browser_bot',
      lane_label: laneLabel('browser_bot'),
      action_type: 'legacy_report',
      action_label: 'Tạo lệnh bot',
      eligible: true,
      file_api_supported: false,
      data_api_supported: isApiShop,
      local_api_routes: isApiShop ? ['/api/income/lazada/transactions', '/api/income/lazada/account-transactions', '/api/income/lazada/payout-status'] : [],
      official_api_endpoints: isApiShop ? ['/finance/transaction/details/get', '/finance/transaction/accountTransactions/query', '/finance/payout/status/get'] : [],
      operator_message: isApiShop
        ? 'Lazada shop này đã có Finance API để đối chiếu giao dịch và payout, nhưng chưa có đường tải file tháng nên vẫn dùng bot trình duyệt.'
        : 'Lazada shop này hiện đang lấy file báo cáo qua bot trình duyệt.'
    }
  }
  if (reportKey === 'hoa_don') {
    return {
      report_key: reportKey,
      report_label: reportTypeLabel(reportKey),
      lane: 'browser_bot',
      lane_label: laneLabel('browser_bot'),
      action_type: 'legacy_report',
      action_label: 'Tạo lệnh bot',
      eligible: true,
      file_api_supported: false,
      data_api_supported: isApiShop,
      local_api_routes: isApiShop ? ['/api/income/lazada/transactions', '/api/income/lazada/account-transactions', '/api/income/lazada/payout-status'] : [],
      official_api_endpoints: isApiShop ? ['/finance/transaction/details/get', '/finance/transaction/accountTransactions/query', '/finance/payout/status/get', '/order/document/get'] : [],
      operator_message: isApiShop
        ? 'Lazada đã có API để đọc giao dịch tài chính và tài liệu theo đơn, nhưng chưa có đường tải file phí và hóa đơn theo tháng nên vẫn dùng bot trình duyệt.'
        : 'Lazada shop này hiện đang lấy file báo cáo qua bot trình duyệt.'
    }
  }
  return {
    report_key: reportKey,
    report_label: reportTypeLabel(reportKey),
    lane: 'browser_bot',
    lane_label: laneLabel('browser_bot'),
    action_type: 'legacy_report',
    action_label: 'Tạo lệnh bot',
    eligible: true,
    file_api_supported: false,
    data_api_supported: isApiShop,
    local_api_routes: isApiShop ? ['/api/orders/sync-api-orders'] : [],
    official_api_endpoints: isApiShop ? ['/orders/get', '/order/items/get'] : [],
    operator_message: isApiShop
      ? 'Lazada shop này đã có Order API để đọc đơn và chi tiết đơn, nhưng chưa có đường tải file đơn hàng phù hợp nên vẫn dùng bot trình duyệt.'
      : 'Lazada shop này hiện đang lấy file báo cáo qua bot trình duyệt.'
  }
}

function tiktokLane(reportKey) {
  if (!REPORT_ORDER.includes(reportKey)) return baseLane(reportKey)
  return {
    report_key: reportKey,
    report_label: reportTypeLabel(reportKey),
    lane: 'browser_bot',
    lane_label: laneLabel('browser_bot'),
    action_type: 'legacy_report',
    action_label: 'Tạo lệnh bot',
    eligible: true,
    file_api_supported: false,
    data_api_supported: false,
    local_api_routes: [],
    official_api_endpoints: [],
    operator_message: 'TikTok hiện đang lấy file báo cáo qua bot trình duyệt Seller Center.'
  }
}

function laneForShop(row = {}, reportKey) {
  const platform = lowerText(row.platform)
  if (platform === 'shopee') return shopeeLane(row, reportKey)
  if (platform === 'lazada') return lazadaLane(row, reportKey)
  if (platform === 'tiktok') return tiktokLane(reportKey)
  return baseLane(reportKey)
}

function summarizePlatformShops(shops = []) {
  const matrix = REPORT_ORDER.map(reportKey => {
    let apiCount = 0
    let browserCount = 0
    let notSupportedCount = 0
    for (const shop of shops) {
      const lane = shop.report_lanes.find(item => item.report_key === reportKey)
      if (!lane) continue
      if (lane.lane === 'api') apiCount += 1
      else if (lane.lane === 'browser_bot') browserCount += 1
      else notSupportedCount += 1
    }
    return {
      report_key: reportKey,
      report_label: reportTypeLabel(reportKey),
      api_count: apiCount,
      browser_count: browserCount,
      not_supported_count: notSupportedCount
    }
  })

  return {
    shop_count: shops.length,
    api_shop_count: shops.filter(shop => shop.report_lanes.some(lane => lane.lane === 'api')).length,
    browser_shop_count: shops.filter(shop => shop.report_lanes.some(lane => lane.lane === 'browser_bot')).length,
    matrix
  }
}

export function buildReportLaneMatrixFromRows(rows = []) {
  const grouped = new Map()

  for (const raw of rows || []) {
    const platform = lowerText(raw.platform)
    const shopKey = shopKeyFromRow(raw)
    if (!platform || !shopKey) continue

    const reportLanes = REPORT_ORDER.map(reportKey => laneForShop(raw, reportKey))
    const normalized = {
      shop_key: shopKey,
      shop_name: shopKey,
      shop_display_name: cleanText(raw.shop_display_name) || shopKey,
      platform,
      platform_label: platformLabel(platform),
      api_status: lowerText(raw.capability_mode) || 'manual_reference',
      api_status_label: cleanText(raw.capability_badge) || (lowerText(raw.capability_mode) === 'api_active' ? 'Có API' : 'Chưa có API'),
      operator_guide: cleanText(raw.operator_guide),
      report_lanes: reportLanes
    }

    if (!grouped.has(platform)) grouped.set(platform, [])
    grouped.get(platform).push(normalized)
  }

  return PLATFORM_ORDER
    .filter(platform => grouped.has(platform))
    .map(platform => {
      const shops = grouped.get(platform)
        .sort((a, b) => a.shop_display_name.localeCompare(b.shop_display_name, 'vi'))
      return {
        platform,
        platform_label: platformLabel(platform),
        summary: summarizePlatformShops(shops),
        shops
      }
    })
}

export async function listReportLaneCapabilities(env, options = {}) {
  const platformFilter = lowerText(options.platform)
  const rows = await listMarketplaceShopCapabilities(env, {
    platform: platformFilter,
    limit: options.limit || 300
  })
  return {
    generated_at: new Date().toISOString(),
    platforms: buildReportLaneMatrixFromRows(rows)
  }
}
