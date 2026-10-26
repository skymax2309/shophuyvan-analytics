
import { getFilters, buildWhere }        from './utils/filters.js'
import { getCostSettings, calcProfit }   from './utils/db.js'
import { handleProducts, handleCostSettings, handleVariations } from './routes/products/index.js'
import { handleShopsWarehouse } from './routes/shops/index.js'
import { exportOrders, recalcCost, cleanupOrderFeePhase1, handleTiktokSellerCenterFinance, handleShopeeSellerCenterDetail, handleManualOrderBackfill, handleOffMarketOrderRoutes, importOrdersV2, normalizeOrderWorkflowStatuses, getOrders, getOrderFilterOptions, getOrderChanges, updateOmsStatus, normalizeOmsStatusPair } from './routes/orders/index.js'
import { dashboard, revenueByDay, profitByDay } from './routes/dashboard/index.js'
import { uniqueSkus, topSku, topProduct, topShop, topPlatform,
         cancelStats, priceCalc, topSkuFull } from './routes/dashboard/dashboard-aux.js'
import { uploadReport, getReportSummary, getOperationCosts,
         getReports, getReportFile, getReportCapabilities, createReportBackfillRun }     from './routes/reports/index.js'
import { createJob, getJobs, updateJob, deleteJob } from './routes/jobs/index.js'
import { handleBotSettings } from './routes/bot/index.js'
import { getApiShops, handleApiOrderSync, handleApiStatusSync, handleApiProductSync, handleLazadaPromoAction, handleBackfillMissingOrderItems, handleBuyerCancellationDecision, syncApiOrders, syncApiOrderStatuses, syncAdsCampaignSnapshots, syncLazadaReverseOrders, syncShopeeReturns } from './routes/api/index.js'
import { backfillEligibleLabels, getOrderLabel, getLabelStatus, refreshOrderLabel, recordLabelFile } from './routes/labels/index.js'
import { listShopeeSellerCenterDetailEligibleOrders, queueShopeeSellerCenterDetailJobs } from './core/orders/shopee-seller-center-detail-core.js'
import { listTiktokSellerCenterFinanceEligibleOrders, queueTiktokSellerCenterFinanceJobs } from './core/orders/tiktok-seller-center-finance-core.js'
import { handleShopeeMarketplaceWebhook, handleLazadaMarketplaceWebhook, handleWebhookEventsStatus, handleWebhookSyncQueue } from './routes/marketplace/index.js'
import { handleAdvancedApiFeatures } from './routes/api/features.js'
import { handleAdvancedModules } from './routes/api/modules.js'
import { handleChat } from './routes/marketplace-chat/index.js'
import { handleAds } from './routes/ads/index.js'
import { handleIncome } from './routes/finance/income.js'
import { handleOrderAnalytics } from './routes/order-analytics/index.js'
import { handleReturns } from './routes/returns/index.js'
import { handleReviews } from './routes/reviews/index.js'
import { handleTopPicks } from './routes/top-picks/index.js'
import { handleDiscounts } from './routes/discounts/index.js'
import { handleOperations } from './routes/operations/index.js'
import { handleVideo } from './routes/video/index.js'
import { handleLogisticsWatch } from './routes/logistics/index.js'
import { handleCustomerRisk } from './routes/customer/index.js'
import { handleAdminAuth, getAdminUserFromRequest } from './routes/admin/index.js'
import { handleExternalApi } from './routes/external/index.js'
import { handleCoreData } from './routes/core-data/index.js'
import { runWorkerScheduledJobs } from './cron/worker-scheduled-jobs.js'
import { handleShopeeDiagnostics } from './features/shopee/api/diagnostics.js'
import { buildPublicShopRows } from './core/shops/display-core.js'
import { parseInvoiceLocal, saveInvoice, listInvoices, getInvoiceFile,
         updateCostPrices, getSkuMap, getSkuGroups, saveSkuGroup,
         updateGroupPrice, deleteSkuGroup, deleteInvoice } from './routes/finance/invoices.js'
import { getInvoicesOverview } from './routes/finance/invoice-overview.js'
import { handleAnnualFinanceSummary } from './routes/finance/annual-summary.js'
import { handlePurchase } from './routes/purchase/index.js'
import {
  ACTIVE_PENDING_OPERATIONAL_STATUSES,
  ACTIVE_PENDING_ORDER_WINDOW_DAYS,
  isStaleOperationalPendingOrder,
  orderStatusParent,
  orderTypeFromStatus
} from './core/orders/status-core.js'
import { collectOrderScanCodes as collectWorkerOrderScanCodes } from './core/orders/scan-code-core.js'
import { handleAuth } from './handlers/auth.js' // Chèn Handler mới
import {
  getQuotaStatus,
  resolveQuotaStatus,
  getRequestPriority,
  createQuotaExceededResponse,
  createQuotaThrottledResponse,
  applyQuotaHeaders
} from './core/operations/d1-quota-guard.js'
		 
import { handlePrimaryWorkerRoutes } from './worker-router/primary-routes.js'
import { handleAutomationWorkerRoutes } from './worker-router/automation-routes.js'
import { handleDashboardWorkerRoutes } from './worker-router/dashboard-routes.js'
import { handleOrderWorkerRoutes } from './worker-router/order-routes.js'
import { handleFileWorkerRoutes } from './worker-router/file-routes.js'

const WORKER_ROUTE_DEPS = {
  handlePurchase,
  handleShopsWarehouse,
  handleProducts,
  handleVariations,
  handleCostSettings,
  importOrdersV2,
  handleTiktokSellerCenterFinance,
  handleShopeeSellerCenterDetail,
  handleManualOrderBackfill,
  handleApiOrderSync,
  handleApiStatusSync,
  handleApiProductSync,
  handleLazadaPromoAction,
  handleBackfillMissingOrderItems,
  handleAdvancedApiFeatures,
  handleAdvancedModules,
  handleChat,
  handleVideo,
  handleAds,
  handleIncome,
  handleOrderAnalytics,
  handleReturns,
  handleReviews,
  handleTopPicks,
  handleDiscounts,
  handleOperations,
  handleLogisticsWatch,
  handleShopeeMarketplaceWebhook,
  handleLazadaMarketplaceWebhook,
  handleWebhookEventsStatus,
  handleWebhookSyncQueue,
  syncApiOrders,
  syncApiOrderStatuses,
  syncAdsCampaignSnapshots,
  syncLazadaReverseOrders,
  syncShopeeReturns,
  dashboard,
  revenueByDay,
  profitByDay,
  uniqueSkus,
  topSku,
  topSkuFull,
  topProduct,
  topShop,
  topPlatform,
  cancelStats,
  priceCalc,
  getCostSettings,
  calcProfit,
  getFilters,
  buildWhere,
  getApiShops,
  buildPublicShopRows,
  exportOrders,
  recalcCost,
  cleanupOrderFeePhase1,
  updateCostPrices,
  getSkuMap,
  getSkuGroups,
  saveSkuGroup,
  updateGroupPrice,
  deleteSkuGroup,
  deleteInvoice,
  parseInvoiceLocal,
  saveInvoice,
  listInvoices,
  getInvoicesOverview,
  getInvoiceFile,
  getOrders,
  getOrderFilterOptions,
  getOrderChanges,
  normalizeOrderWorkflowStatuses,
  handleBuyerCancellationDecision,
  updateOmsStatus,
  normalizeOmsStatusPair,
  handleCustomerRisk,
  handleExternalApi,
  handleOffMarketOrderRoutes,
  handleAnnualFinanceSummary,
  handleCoreData,
  handleShopeeDiagnostics,
  uploadReport,
  getReports,
  getReportSummary,
  getOperationCosts,
  getReportCapabilities,
  getReportFile,
  createReportBackfillRun,
  createJob,
  getJobs,
  updateJob,
  deleteJob,
  handleBotSettings,
  getLabelStatus,
  backfillEligibleLabels,
  refreshOrderLabel,
  getOrderLabel,
  recordLabelFile,
  listShopeeSellerCenterDetailEligibleOrders,
  queueShopeeSellerCenterDetailJobs,
  listTiktokSellerCenterFinanceEligibleOrders,
  queueTiktokSellerCenterFinanceJobs,
  getAdminUserFromRequest,
  cleanText,
  ensurePackingVideosTable,
  ensureOrderLabelsReadTable,
  handlePackingScanOrder,
  isValidLabelObject,
  ACTIVE_PENDING_OPERATIONAL_STATUSES,
  ACTIVE_PENDING_ORDER_WINDOW_DAYS,
  isStaleOperationalPendingOrder,
  orderStatusParent,
  orderTypeFromStatus
}

const REVIEWER_BLOCKED_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

function isReviewerWriteRequest(request, url) {
  return url.pathname.startsWith('/api/') && REVIEWER_BLOCKED_METHODS.has(request.method)
}

async function blockReviewerWriteAccess(request, env, url, cors) {
  if (!isReviewerWriteRequest(request, url)) return null
  if (SHOP_BOT_BRIDGE_OPERATIONS.has(`${request.method} ${url.pathname}`)) return null

  const user = await getAdminUserFromRequest(request, env)
  if (user?.role !== 'reviewer') return null

  return Response.json({
    ok: false,
    error: 'Tài khoản reviewer chỉ được xem dữ liệu, không được tạo/sửa/xóa/đồng bộ/gửi lên sàn.'
  }, {
    status: 403,
    headers: {
      ...cors,
      'Cache-Control': 'no-store'
    }
  })
}

const PROTECTED_OMS_READ_PATHS = new Set([
  '/api/orders',
  '/api/orders/filter-options',
  '/api/orders/changes',
  '/api/orders/badges',
  '/api/orders/debug-status'
])

const PROTECTED_CUSTOMER_READ_PATHS = new Set([
  '/api/customers/marketplace',
  '/api/customers/marketplace/summary',
  '/api/customer-risk/profiles',
  '/api/customer-risk/events'
])

const PROTECTED_CUSTOMER_WRITE_PATHS = new Set([
  '/api/customers/marketplace/rebuild',
  '/api/customers/marketplace/upsert',
  '/api/customer-risk/rebuild'
])

async function blockUnauthorizedDataAccess(request, env, url, cors) {
  const ordersRead = request.method === 'GET' && PROTECTED_OMS_READ_PATHS.has(url.pathname)
  const customersRead = request.method === 'GET' && PROTECTED_CUSTOMER_READ_PATHS.has(url.pathname)
  const customersWrite = request.method === 'POST' && PROTECTED_CUSTOMER_WRITE_PATHS.has(url.pathname)
  if (!ordersRead && !customersRead && !customersWrite) return null

  const user = await getAdminUserFromRequest(request, env, { readOnly: true })
  if (!user) return Response.json({ ok: false, error: 'Chưa đăng nhập hoặc phiên đã hết hạn.' }, {
    status: 401, headers: { ...cors, 'Cache-Control': 'no-store' }
  })
  const permission = ordersRead ? 'orders.read' : customersRead ? 'customers.read' : 'customers.write'
  if (!user.permissions?.includes('*') && !user.permissions?.includes(permission)) {
    return Response.json({ ok: false, error: 'Tài khoản không có quyền truy cập dữ liệu này.' }, {
      status: 403, headers: { ...cors, 'Cache-Control': 'no-store' }
    })
  }
  return null
}

const SHOP_BOT_BRIDGE_OPERATIONS = new Set([
  'GET /api/shops/tokens',
  'POST /api/shops/update-tokens',
  'POST /api/shops/sync'
])

async function blockUnauthorizedShopBotBridge(request, env, url, cors) {
  if (!SHOP_BOT_BRIDGE_OPERATIONS.has(`${request.method} ${url.pathname}`)) return null
  const expected = String(env?.SHOP_TOKEN_BRIDGE_SECRET || '').trim()
  const received = String(request.headers.get('X-API-Key') || '').trim()
  const headers = { ...cors, 'Cache-Control': 'no-store' }
  if (!expected) {
    return Response.json({ ok: false, error: 'shop_token_bridge_not_configured' }, { status: 503, headers })
  }
  if (!received) {
    return Response.json({ ok: false, error: 'shop_token_bridge_forbidden' }, { status: 403, headers })
  }
  const encoder = new TextEncoder()
  const [expectedHash, receivedHash] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(expected)),
    crypto.subtle.digest('SHA-256', encoder.encode(received))
  ])
  const left = new Uint8Array(expectedHash)
  const right = new Uint8Array(receivedHash)
  let different = 0
  for (let i = 0; i < left.length; i += 1) different |= left[i] ^ right[i]
  if (different !== 0) {
    return Response.json({ ok: false, error: 'shop_token_bridge_forbidden' }, { status: 403, headers })
  }
  return null
}

function cleanText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim()
}

const PACKING_SCAN_FIELD_HINTS = new Set([
  'order_id',
  'orderid',
  'order_sn',
  'ordersn',
  'order_no',
  'orderno',
  'order_number',
  'ordernumber',
  'tracking_number',
  'trackingnumber',
  'tracking_no',
  'trackingno',
  'waybill',
  'waybill_no',
  'waybillno',
  'logistics_no',
  'logisticsno',
  'shipping_code',
  'shippingcode',
  'package_number',
  'packagenumber',
  'package_no',
  'packageno'
])

function isPackingScanToken(value) {
  const token = cleanText(value).replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9._-]+$/g, '')
  if (!token || token.length < 6 || token.length > 50) return false
  if (!/[0-9]/.test(token)) return false
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(token)) return false
  return !/^(HTTPS?|WWW|SELLER|SHOPEE|LAZADA|TIKTOK|ORDER|TRACKING|WAYBILL|NUMBER)$/i.test(token)
}

function addPackingScanCandidate(list, seen, value) {
  const token = cleanText(value).replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9._-]+$/g, '')
  if (!isPackingScanToken(token)) return
  const key = token.toUpperCase()
  if (seen.has(key)) return
  seen.add(key)
  list.push(token)
}

function addPackingScanJsonValues(list, seen, value, depth = 0) {
  if (depth > 3 || value == null) return
  if (typeof value === 'string' || typeof value === 'number') {
    addPackingScanCandidate(list, seen, value)
    return
  }
  if (Array.isArray(value)) {
    value.slice(0, 20).forEach(item => addPackingScanJsonValues(list, seen, item, depth + 1))
    return
  }
  if (typeof value !== 'object') return
  for (const [key, child] of Object.entries(value)) {
    const normalizedKey = cleanText(key).replace(/[^a-z0-9]/gi, '').toLowerCase()
    if (PACKING_SCAN_FIELD_HINTS.has(normalizedKey)) addPackingScanJsonValues(list, seen, child, depth + 1)
  }
}

function addPackingScanParams(list, seen, params) {
  for (const [key, value] of params.entries()) {
    const normalizedKey = cleanText(key).replace(/[^a-z0-9]/gi, '').toLowerCase()
    if (PACKING_SCAN_FIELD_HINTS.has(normalizedKey)) addPackingScanCandidate(list, seen, value)
  }
}

function safeDecodeScanText(value) {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function collectPackingScanCodes(value) {
  return collectWorkerOrderScanCodes(value)
}

function bytesHeadText(bytes, length = 2048) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  return new TextDecoder().decode(view.slice(0, Math.min(length, view.byteLength || view.length)))
}

function isValidLabelObject(bytes, contentType = '', key = '') {
  const head = bytesHeadText(bytes)
  const type = cleanText(contentType).toLowerCase()
  const lowerKey = cleanText(key).toLowerCase()
  if (head.slice(0, 5) === '%PDF-') return { ok: true, kind: 'pdf', content_type: 'application/pdf' }
  const html = head.trim().toLowerCase()
  if (html.includes('<!doctype') || html.includes('<html') || html.includes('<body') || html.includes('<table')) {
    return { ok: true, kind: 'html', content_type: 'text/html; charset=utf-8' }
  }
  if (type.includes('pdf') || lowerKey.endsWith('.pdf')) return { ok: false, error: 'invalid_pdf_label' }
  if (type.includes('html') || lowerKey.endsWith('.html') || lowerKey.endsWith('.htm')) return { ok: false, error: 'invalid_html_label' }
  return { ok: false, error: 'invalid_label_file' }
}

async function ensurePackingVideosTable(env) {
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS packing_videos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id TEXT NOT NULL,
      video_url TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now', '+7 hours'))
    )
  `).run()
  await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_packing_videos_order ON packing_videos(order_id)`).run()
}

async function ensureOrderLabelsReadTable(env) {
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS order_labels (
      order_id TEXT PRIMARY KEY,
      platform TEXT DEFAULT '',
      shop TEXT DEFAULT '',
      storage_key TEXT NOT NULL,
      content_type TEXT DEFAULT '',
      source TEXT DEFAULT '',
      size_bytes INTEGER DEFAULT 0,
      refreshed_at TEXT DEFAULT (datetime('now', '+7 hours')),
      last_checked_at TEXT,
      error TEXT DEFAULT ''
    )
  `).run()
}

async function findOrderForPackingScan(env, code) {
  const scanCodes = collectPackingScanCodes(code)
  if (!scanCodes.length) return null
  const upperCodes = scanCodes.map(item => item.toUpperCase())
  const placeholders = upperCodes.map(() => '?').join(', ')
  return env.DB.prepare(`
    SELECT order_id, platform, shop, oms_status, shipping_status, tracking_number, shipping_carrier, oms_updated_at
    FROM orders_v2
    WHERE UPPER(TRIM(COALESCE(order_id, ''))) IN (${placeholders})
       OR UPPER(TRIM(COALESCE(tracking_number, ''))) IN (${placeholders})
    ORDER BY CASE
             WHEN UPPER(TRIM(COALESCE(order_id, ''))) = ? THEN 0
             WHEN UPPER(TRIM(COALESCE(tracking_number, ''))) = ? THEN 1
             ELSE 2
             END,
             datetime(COALESCE(NULLIF(oms_updated_at, ''), NULLIF(order_date, ''), '1970-01-01')) DESC
    LIMIT 1
  `).bind(...upperCodes, ...upperCodes, upperCodes[0], upperCodes[0]).first()
}

function numberForPacking(value, fallback = 0) {
  const number = Number(value)
  return Number.isFinite(number) ? number : fallback
}

async function loadPackingOrderItems(env, orderId) {
  const id = cleanText(orderId)
  if (!id) {
    return { total_qty: 0, sku_count: 0, line_count: 0, items: [], speech_text: 'Chưa có dữ liệu sản phẩm.' }
  }

  const { results } = await env.DB.prepare(`
    SELECT DISTINCT sku, product_name, variation_name, qty, image_url
    FROM order_items
    WHERE order_id = ?
    ORDER BY id ASC
  `).bind(id).all().catch(() => ({ results: [] }))

  const items = (results || []).map(row => ({
    sku: cleanText(row.sku),
    product_name: cleanText(row.product_name),
    variation_name: cleanText(row.variation_name),
    qty: Math.max(numberForPacking(row.qty, 1), 0),
    image_url: cleanText(row.image_url)
  }))
  const totalQty = items.reduce((sum, item) => sum + item.qty, 0)
  const uniqueKeys = new Set(items.map(item => cleanText(item.sku || item.variation_name || item.product_name)).filter(Boolean))
  const productNames = items
    .map(item => cleanText(item.product_name || item.variation_name || item.sku))
    .filter(Boolean)
    .slice(0, 3)

  // Trạm quay cần câu ngắn, đọc rõ số lượng để nhân viên đóng gói nghe ngay khi quét mã vận đơn.
  const speechText = totalQty > 0
    ? `Đơn này có ${totalQty} sản phẩm${uniqueKeys.size > 1 ? `, ${uniqueKeys.size} mã hàng` : ''}.`
    : 'Đơn này chưa có dữ liệu sản phẩm trong OMS.'

  return {
    total_qty: totalQty,
    sku_count: uniqueKeys.size,
    line_count: items.length,
    product_names: productNames,
    items: items.slice(0, 20),
    speech_text: speechText
  }
}

function isReturnRefundOrder(row = {}) {
  const text = [
    row.oms_status,
    row.shipping_status,
    row.order_type
  ].map(value => cleanText(value).toUpperCase()).join(' ')
  return text.includes('RETURN')
    || text.includes('REFUND')
    || text.includes('TO_RETURN')
    || text.includes('FAILED_DELIVERY')
}

async function labelStatusForPackingScan(env, orderId) {
  const id = cleanText(orderId)
  if (!id) return { has_label: false, valid: false, error: 'missing_order_id' }
  await ensureOrderLabelsReadTable(env)
  let label = null
  try {
    label = await env.DB.prepare(`SELECT * FROM order_labels WHERE order_id = ? LIMIT 1`).bind(id).first()
  } catch {}

  const candidates = [
    cleanText(label?.storage_key),
    `labels/${id}.pdf`,
    `labels/${id}.html`
  ].filter((value, index, arr) => value && arr.indexOf(value) === index)

  for (const key of candidates) {
    const object = await env.STORAGE.get(key)
    if (!object) continue
    const bytes = await object.arrayBuffer()
    const validation = isValidLabelObject(bytes, object.httpMetadata?.contentType, key)
    return {
      has_label: true,
      valid: validation.ok,
      storage_key: key,
      content_type: validation.content_type || object.httpMetadata?.contentType || '',
      error: validation.ok ? '' : validation.error
    }
  }

  return {
    has_label: false,
    valid: false,
    storage_key: cleanText(label?.storage_key),
    content_type: cleanText(label?.content_type),
    error: cleanText(label?.error) || 'not_found'
  }
}

async function handlePackingScanOrder(request, env, cors) {
  const url = new URL(request.url)
  const body = request.method === 'POST' ? await request.json().catch(() => ({})) : {}
  const code = cleanText(body.code || body.scan_code || url.searchParams.get('code') || url.searchParams.get('scan_code'))
  const scanCandidates = collectPackingScanCodes(code)
  if (!code) return Response.json({ status: 'error', error: 'Thiếu mã đơn hoặc mã vận đơn.' }, { status: 400, headers: cors })

  await ensurePackingVideosTable(env)
  await ensureOrderLabelsReadTable(env)
  const order = await findOrderForPackingScan(env, code)
  const videoRows = await env.DB.prepare(`
    SELECT order_id, video_url, created_at
    FROM packing_videos
    WHERE order_id = ?
    ORDER BY datetime(created_at) DESC, id DESC
    LIMIT 5
  `).bind(order?.order_id || code).all().catch(() => ({ results: [] }))
  const videos = (videoRows.results || []).map(row => ({
    order_id: cleanText(row.order_id),
    video_url: cleanText(row.video_url),
    download_url: `/api/file/${encodeURIComponent(cleanText(row.video_url))}`,
    created_at: cleanText(row.created_at)
  }))
  const latestVideo = videos[0] || null
  const label = order ? await labelStatusForPackingScan(env, order.order_id) : { has_label: false, valid: false, error: 'order_not_found' }
  const itemSummary = order ? await loadPackingOrderItems(env, order.order_id) : { total_qty: 0, sku_count: 0, line_count: 0, items: [], speech_text: 'Không tìm thấy đơn trong OMS.' }
  const labelRequiredForPacking = cleanText(order?.platform).toLowerCase() === 'tiktok'
  const orderPayload = order ? {
    order_id: cleanText(order.order_id),
    platform: cleanText(order.platform),
    shop: cleanText(order.shop),
    oms_status: cleanText(order.oms_status),
    shipping_status: cleanText(order.shipping_status),
    tracking_number: cleanText(order.tracking_number),
    shipping_carrier: cleanText(order.shipping_carrier),
    is_return_refund: isReturnRefundOrder(order),
    total_qty: itemSummary.total_qty,
    sku_count: itemSummary.sku_count,
    item_count: itemSummary.line_count
  } : null
  const missing = []
  if (!latestVideo) missing.push('Chưa có video đóng gói để nộp khiếu nại.')
  if (!label.valid) missing.push('Tem tải về chưa hợp lệ hoặc chưa có trong kho R2.')
  // Gói bằng chứng này chỉ gom dữ liệu nội bộ để vận hành nộp khiếu nại, không tự gửi khiếu nại lên sàn.
  const evidence = {
    video_ready: !!latestVideo,
    label_ready: !!label.valid,
    label_required_for_packing: labelRequiredForPacking,
    can_mark_packed: !labelRequiredForPacking || !!label.valid,
    complaint_ready: !!latestVideo,
    complete_evidence: !!latestVideo && !!label.valid,
    videos,
    latest_video: latestVideo,
    label_url: label.valid && order ? `/api/label/${encodeURIComponent(order.order_id)}.pdf` : '',
    missing,
    advice: latestVideo
      ? (label.valid ? 'Đã có video đóng gói và tem hợp lệ để dùng khiếu nại.' : 'Đã có video đóng gói, cần kiểm tra hoặc tải lại tem nếu sàn yêu cầu.')
      : 'Đơn hoàn/trả chưa có video đóng gói, cần tìm video hoặc quay bổ sung trước khi khiếu nại.'
  }
  return Response.json({
    status: 'ok',
    found: !!order,
    code,
    scan_code: scanCandidates[0] || code,
    scan_candidates: scanCandidates,
    order: orderPayload,
    item_summary: itemSummary,
    speech_text: itemSummary.speech_text,
    label,
    videos,
    latest_video: latestVideo,
    evidence,
    advice: order
      ? (orderPayload.is_return_refund ? evidence.advice : (label.valid ? 'Tem hợp lệ, có thể đóng gói và quay video.' : (labelRequiredForPacking ? 'TikTok chưa có tem đã lưu. Cần tải lại tem trước khi chuyển sang Đã đóng gói.' : 'Chưa có tem hợp lệ. Cần tải/in lại tem trước khi đóng gói.')))
      : 'Không tìm thấy đơn trong OMS. Vẫn có thể lưu video làm bằng chứng, nhưng cần đồng bộ/import đơn trước khi chốt kho.'
  }, { headers: cors })
}

export default {
  // ── Tự động chạy mỗi 24h (Cron Trigger) ─────────────────
  /*
    scheduled() delegates to runWorkerScheduledJobs(event, env, ctx).
    Owner contract for worker cron:
    - syncApiOrders(env, {}, {
        platform,
        limit: platform === 'lazada' ? 2 : 20,
        fetch_trace: platform === 'lazada' ? '0' : '',
        suppress_push: true
      })
    - syncApiOrderStatuses(env, {
        platform,
        fetch_trace: platform === 'lazada' ? '0' : '',
        suppress_push: true
      })
    - Bỏ qua Chrome fallback no-API trong Worker cron
    - rebuild analytics daily with sync_payment: false
  */
  async scheduled(event, env, ctx) {
    return runWorkerScheduledJobs(event, env, ctx)
  },

  async fetch(request, env, ctx) {
    const url = new URL(request.url)

    const origin = request.headers.get("Origin") || "https://shophuyvan-analytics.nghiemchihuy.workers.dev"
    // Browser OMS/ADS gọi Worker API cross-origin; trả đúng Origin và không cache biến thể CORS.
    const cors = {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "GET,POST,PUT,DELETE,PATCH,OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization, X-API-Key, Idempotency-Key, X-Request-Id, X-Chat-Bridge-Secret, X-Shopee-Signature, X-Lazada-Signature, X-Webhook-Event, X-Webhook-Id, X-Webhook-Timestamp, X-Webhook-Signature",
      "Access-Control-Expose-Headers": "X-Request-Id, X-OMS-Query-Ms, X-OMS-Query-Count, X-OMS-Data-Source, X-OMS-Cache, X-OMS-Error",
      "Access-Control-Allow-Credentials": "true",
      "Access-Control-Max-Age": "86400",
      "Cache-Control": "no-store",
      "Vary": "Origin"
    }

    if (request.method === "OPTIONS")
      return new Response("", { headers: cors })

    if (url.pathname === "/favicon.ico")
      return new Response("", { status: 204 })

    if (url.pathname === "/")
      return new Response("ShopHuyVan Profit API v2")

    if (url.pathname === "/api/admin" || url.pathname.startsWith("/api/admin/")) {
      return handleAdminAuth(request, env, url, cors)
    }

    // ── Cổng VIP: Xử lý Ủy Quyền Shopee/Lazada ─────────────────
    if (url.pathname.startsWith("/api/auth/") || url.pathname.includes("/callback")) {
      return handleAuth(request, env, url)
    }

    const deniedShopBridge = await blockUnauthorizedShopBotBridge(request, env, url, cors)
    if (deniedShopBridge) return deniedShopBridge

    const reviewerBlocked = await blockReviewerWriteAccess(request, env, url, cors)
    if (reviewerBlocked) return reviewerBlocked

    // ── D1 Quota Guard & Traffic Shedding ─────────────────
    const quotaStatus = await resolveQuotaStatus(env)
    const requestPriority = getRequestPriority(url.pathname, request.method, request.headers)
    if (!quotaStatus.canExecute(requestPriority)) {
      if (quotaStatus.level === 'EXCEEDED') {
        return createQuotaExceededResponse(cors, `D1 Daily Quota Exceeded (100%). Route ${url.pathname} blocked until 00:00 UTC.`, quotaStatus)
      }
      if (quotaStatus.level === 'SHED') {
        return createQuotaThrottledResponse(cors, url.pathname, {
          level: 'SHED',
          priority: requestPriority,
          message: `D1 Quota in Shedding Mode (>90%). Non-essential route ${url.pathname} suspended to reserve quota for live orders.`,
          quotaStatus
        })
      }
      if (quotaStatus.level === 'THROTTLE') {
        return createQuotaThrottledResponse(cors, url.pathname, {
          level: 'THROTTLE',
          priority: requestPriority,
          message: `D1 Quota Throttled (>80%). Non-critical route ${url.pathname} deferred to protect core OMS traffic.`,
          quotaStatus
        })
      }
    }

    try {
	// ── Purchase Orders (Nhập hàng Chính ngạch) ───────────────────
      const deniedPrivateData = await blockUnauthorizedDataAccess(request, env, url, cors)
      if (deniedPrivateData) return applyQuotaHeaders(deniedPrivateData, quotaStatus)



      const workerRouteHandlers = [
        handlePrimaryWorkerRoutes,
        handleAutomationWorkerRoutes,
        handleDashboardWorkerRoutes,
        handleOrderWorkerRoutes,
        handleFileWorkerRoutes
      ]
      for (const workerRouteHandler of workerRouteHandlers) {
        const routeResponse = await workerRouteHandler(request, env, ctx, cors, url, WORKER_ROUTE_DEPS)
        if (routeResponse) return applyQuotaHeaders(routeResponse, quotaStatus)
      }
      if (url.pathname.startsWith("/api/")) {
        return Response.json({
          status: "error",
          error: "api_route_not_found",
          message: "Không tìm thấy API.",
          path: url.pathname
        }, { status: 404, headers: cors })
      }
      return new Response("Not found", { status: 404, headers: cors })

    } catch (e) {
      if (url.pathname.startsWith("/api/")) {
        const requestId = request.headers.get("X-Request-Id") || `worker-${Date.now()}`
        console.error("[Worker API] Unhandled error", { requestId, path: url.pathname, message: e?.message || String(e) })
        return Response.json({
          status: "error",
          error: "worker_unhandled_error",
          message: "API lỗi trong quá trình xử lý.",
          detail: e?.message || String(e),
          path: url.pathname,
          request_id: requestId,
          retryable: true
        }, {
          status: 500,
          headers: {
            ...cors,
            "Cache-Control": "no-store",
            "X-Request-Id": requestId
          }
        })
      }
      return new Response(e.toString(), { status: 500, headers: cors })
    }
  }
}
