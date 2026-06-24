import { customerRiskKeySql, customerRiskOrderFilterSql, ensureCustomerRiskTables } from '../../core/customer/risk-core.js'
import { buildLogisticsWatchFilterCondition } from '../../core/logistics/watch-core.js'
import { ensureOrderTrackingCore } from '../../core/logistics/tracking-core.js'
import { applyOrderFeePhase1ToOrderRow } from '../../core/orders/fee-phase1-core.js'
import { normalizeOrderListRowForCore } from '../../core/orders/read-core.js'
import { ensureOrderStatusAutomationColumns } from '../../core/orders/status-automation-core.js'
import { toOmsListRow } from '../../core/orders/oms-list-read-model.js'
import { activePendingOrderWindowSql } from '../../core/orders/status-core.js'
import { actualCarrierSql, ensureOrderFeeDetailsReadTable, feeRawNumberSql, loadOrderFeePhase1Context } from './cost-resolution.js'
import { dirtyOrderItemMarkerSql, withItemCostReadModel } from './orders-list-route-helpers.js'
import { buildOrdersJsonHeaders, ordersRequestId, ordersErrorResponse, cleanYmdParam, addDaysYmd } from './orders-route-shared.js'
import { addCancelledWorkflowCondition, addReturnWorkflowCondition, cleanOrderText, ensureOrderReturnComplaintColumns, expandOmsStatusFilter, normalizeDisplayItemsForOrder, shouldLimitActivePendingWindow, summarizeOrderItemDataStatus } from './status-workflow.js'


export async function getOrders(request, env, cors) {
  const requestId = ordersRequestId(request)
  const startedAt = Date.now()
  try {
    return await getOrdersUnsafe(request, env, cors, requestId, startedAt)
  } catch (error) {
    return ordersErrorResponse(error, cors, requestId)
  }
}
async function getOrdersUnsafe(request, env, cors, requestId, startedAt) {
  await ensureOrderReturnComplaintColumns(env)
  const url    = new URL(request.url)
  const from   = url.searchParams.get("from")
  const to     = url.searchParams.get("to")
  const plt    = url.searchParams.get("platform")
  const shop   = url.searchParams.get("shop")
  const type   = url.searchParams.get("order_type")
  const status = url.searchParams.get("oms_status")
  const search   = url.searchParams.get("search")
  const shipping = url.searchParams.get("shipping_status")
  const logisticsWatch = url.searchParams.get("logistics_watch")
  const customerRisk = url.searchParams.get("customer_risk")
  const includeStalePending = url.searchParams.get("include_stale") === "1"
  const express  = url.searchParams.get("express") // 🌟 Bổ sung Hỏa tốc
  const carrier  = url.searchParams.get("carrier") // 🌟 Bổ sung Lọc ĐVVC
  const dataStatus = url.searchParams.get("data_status") // 🌟 Bổ sung Lọc Khuyết Dữ Liệu
  const page   = Math.max(parseInt(url.searchParams.get("page") || "1", 10) || 1, 1)
  const limit  = Math.min(Math.max(parseInt(url.searchParams.get("limit") || "200", 10) || 200, 1), 500)
  const offset = (page - 1) * limit

  const conds  = ["1=1"]
  const params = []

    const fromYmd = cleanYmdParam(from)
  const toYmd = cleanYmdParam(to)

  if (fromYmd) {
    conds.push(`o.order_date >= ?`)
    params.push(fromYmd)
  }

  if (toYmd) {
    conds.push(`o.order_date < ?`)
    params.push(addDaysYmd(toYmd, 1))
  }

  if (plt) {
    conds.push(`o.platform = ?`)
    params.push(plt)
  }

  if (shop) {
    conds.push(`o.shop = ?`)
    params.push(shop)
  }
  if (type) {
    // Lọc theo loại đơn dựa trên core trạng thái, nên đơn RETURN/CANCELLED từ API vẫn lọt đúng tab dù order_type cũ chưa sạch.
    const normalizedType = cleanOrderText(type).toLowerCase()
    if (normalizedType === 'cancel') {
      addCancelledWorkflowCondition(conds, params, 'o')
    } else if (normalizedType === 'return') {
      addReturnWorkflowCondition(conds, params, 'o')
    } else {
      conds.push(`(
        COALESCE(o.order_type, 'normal') = 'normal'
        AND COALESCE(o.oms_status, '') NOT IN ('CANCELLED', 'RETURN')
        AND COALESCE(o.shipping_status, '') NOT IN ('CANCELLED', 'CANCELLED_TRANSIT', 'RETURN', 'RETURN_REFUND', 'TO_RETURN', 'FAILED_DELIVERY', 'FAILED_DELIVERY_ATTEMPT', 'LOGISTICS_IN_RETURN', 'LOGISTICS_RETURNED_BY_SHIPPER', 'LOGISTICS_RETURN_PACKAGE_RECEIVED', 'LOGISTICS_LOST')
      )`)
    }
  }
  if (status) {
    const requestedStatuses = cleanOrderText(status).split(',').map(item => item.trim().toUpperCase()).filter(Boolean)
    if (requestedStatuses.length === 1 && requestedStatuses[0] === 'RETURN') {
      // Tab Hoàn Hàng cần gom theo order_type + trạng thái hoàn thực tế, vì API sàn có thể giữ shipping_status là COMPLETED sau khi hàng hoàn đã về shop.
      addReturnWorkflowCondition(conds, params, 'o')
    } else if (requestedStatuses.length === 1 && requestedStatuses[0] === 'CANCELLED') {
      addCancelledWorkflowCondition(conds, params, 'o')
    } else {
      const statusArr = expandOmsStatusFilter(status)
      const marks = statusArr.map(() => '?').join(',')
      conds.push(`(o.oms_status IN (${marks}) OR o.shipping_status IN (${marks}))`)
      params.push(...statusArr, ...statusArr)
    }
  }
  if (search) {
    conds.push(`(o.order_id LIKE ? OR o.shop LIKE ? OR o.customer_name LIKE ? OR o.tracking_number LIKE ?)`)
    const q = `%${search}%`
    params.push(q, q, q, q)
  }
if (shipping) {
  // Gọt sạch khoảng trắng để bộ lọc con không lệch giữa count và list.
  const shipArr = shipping.split(',').map(s => s.trim()).filter(Boolean)
  const hasComplaintTab = shipArr.includes('RETURN_COMPLAINT')
  const virtualShipStatuses = new Set(['RETURN_COMPLAINT', 'WAITING_LABEL', 'LABEL_ERROR', 'TRACKING_MISSING'])
  const realShipArr = shipArr.filter(s => !virtualShipStatuses.has(s.toUpperCase()))
  const shipUpper = realShipArr.map(s => s.toUpperCase())
  const allShipUpper = shipArr.map(s => s.toUpperCase())
  const hasProcessedTab = shipUpper.includes('PROCESSED') || shipUpper.includes('LOGISTICS_REQUEST_CREATED')
  const hasTrackingMissingTab = allShipUpper.includes('TRACKING_MISSING')
    || allShipUpper.some(s => s.includes('CHƯA XỬ LÝ') || s.includes('CHUA XU LY'))
  const hasUnprocessedTab = shipUpper.includes('READY_TO_SHIP')
    || shipUpper.includes('LOGISTICS_PENDING_ARRANGE')
    || hasTrackingMissingTab
  const hasWaitingLabelTab = allShipUpper.includes('WAITING_LABEL')
    || allShipUpper.includes('LABEL_ERROR')
    || allShipUpper.some(s => s.includes('CHỜ TEM') || s.includes('LOI TEM') || s.includes('LỖI TEM'))
  const shopeeApiShopSql = `(
    LOWER(COALESCE(o.platform, '')) = 'shopee'
    AND EXISTS (
      SELECT 1 FROM shops s
      WHERE LOWER(COALESCE(s.platform, '')) = 'shopee'
        AND COALESCE(s.access_token, '') != ''
        AND (s.shop_name = o.shop OR s.user_name = o.shop OR CAST(s.api_shop_id AS TEXT) = o.shop)
      LIMIT 1
    )
  )`
  const validLabelSql = `EXISTS (
    SELECT 1 FROM order_labels olx
    WHERE olx.order_id = o.order_id
      AND COALESCE(olx.storage_key, '') != ''
      AND LOWER(COALESCE(olx.error, '')) NOT IN (
        'pending_document_generation',
        'shopee_pdf_not_ready',
        'pending_retry',
        'manual_required',
        'label_download_blocked',
        'tiktok_label_not_saved_before_packed',
        'not_found'
      )
  )`
  const validTrackingSql = `(
    COALESCE(o.tracking_number, '') != ''
    OR EXISTS (SELECT 1 FROM order_tracking_core otc WHERE otc.order_id = o.order_id AND COALESCE(otc.tracking_number, '') != '')
  )`
  const shopeeReadyForProcessedSql = `(NOT ${shopeeApiShopSql} OR (${validLabelSql} AND ${validTrackingSql}))`
  const shopeeProcessedSql = `(${shopeeApiShopSql} AND ${validLabelSql} AND ${validTrackingSql} AND COALESCE(o.oms_status, '') = 'PENDING')`
  const shopeeWaitingLabelSql = `(${shopeeApiShopSql} AND ${validTrackingSql} AND NOT ${validLabelSql} AND COALESCE(o.oms_status, '') = 'PENDING')`
  const shopeeNeedsProcessingSql = `(${shopeeApiShopSql} AND NOT ${validTrackingSql} AND COALESCE(o.oms_status, '') = 'PENDING')`
  const shippingParts = []
  if (realShipArr.length) {
    const marks = realShipArr.map(() => '?').join(',')
    const rawApiGuard = hasUnprocessedTab && !hasProcessedTab && !hasWaitingLabelTab
      ? `(NOT ${shopeeApiShopSql} OR COALESCE(o.oms_status, '') != 'PENDING')`
      : `(NOT ${shopeeApiShopSql} OR COALESCE(o.oms_status, '') != 'PENDING' OR (${validLabelSql} AND ${validTrackingSql}))`
    shippingParts.push(`(o.shipping_status IN (${marks}) AND ${rawApiGuard})`)
    params.push(...realShipArr)
  }
  if (hasUnprocessedTab) {
    shippingParts.push(shopeeNeedsProcessingSql)
  }
  if (hasWaitingLabelTab) {
    shippingParts.push(shopeeWaitingLabelSql)
  }
  if (hasProcessedTab) {
    shippingParts.push(shopeeProcessedSql)
  }
  if (hasComplaintTab) {
    shippingParts.push(`COALESCE(o.return_complaint_status, '') NOT IN ('', 'closed', 'resolved', 'cancelled')`)
  }
  if (shippingParts.length) conds.push(`(${shippingParts.join(' OR ')})`)
  if (hasProcessedTab) {
    conds.push(shopeeReadyForProcessedSql)
  }
}

  const logisticsWatchCondition = buildLogisticsWatchFilterCondition(logisticsWatch, 'o')
  if (logisticsWatchCondition) {
    // Bộ lọc này phục vụ panel Theo dõi vận chuyển ngay trên OMS, không bắt vận hành mở Trung tâm API.
    conds.push(logisticsWatchCondition)
  }

  const customerRiskCondition = customerRiskOrderFilterSql(customerRisk, 'o')
  if (customerRiskCondition) {
    // Cảnh báo khách rủi ro chỉ lọc hồ sơ đã lưu trong D1, không tự chặn hoặc hủy đơn.
    conds.push(customerRiskCondition)
  }
  
  // 🌟 Lọc chuẩn ĐVVC (Dropdown)
  if (carrier) {
    conds.push(`LOWER(${actualCarrierSql('o')}) LIKE LOWER(?)`);
    params.push(`%${carrier}%`);
  }

  // 🌟 Lọc đơn Hỏa tốc (Quét từ khóa ĐVVC)
  if (express === "1") {
    const carrierExpr = `LOWER(${actualCarrierSql('o')})`
    conds.push(`(${carrierExpr} LIKE '%ahamove%' OR ${carrierExpr} LIKE '%grab%' OR ${carrierExpr} LIKE '%bedelivery%' OR ${carrierExpr} LIKE '%instant%' OR ${carrierExpr} LIKE '%hỏa tốc%')`)
  }

  // 🌟 BỘ LỌC KHUYẾT DỮ LIỆU (QUAN TRỌNG)
  if (dataStatus === "unmapped") {
    // Marker hoàn/trả và placeholder thiếu item không phải sản phẩm thật, nên không kéo vào hàng đợi Map SKU.
    conds.push(`EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = o.order_id AND NOT ${dirtyOrderItemMarkerSql('oi')} AND (oi.sku IS NULL OR oi.sku = '' OR oi.sku LIKE '%Chưa Map%'))`)
  } else if (dataStatus === "no_cost") {
    // Tìm các đơn hàng có SKU đầy đủ nhưng cost_real = 0
    conds.push(`EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = o.order_id AND NOT ${dirtyOrderItemMarkerSql('oi')} AND oi.sku IS NOT NULL AND oi.sku != '' AND oi.sku NOT LIKE '%Chưa Map%' AND (oi.cost_real IS NULL OR oi.cost_real <= 0))`)
  }

  if (!includeStalePending && !search && !from && !to && shouldLimitActivePendingWindow(status, shipping)) {
    // Tab thao tác PENDING chỉ nên hiện đơn còn trong cửa sổ vận hành; đơn cũ vẫn tìm được bằng mã đơn hoặc lọc ngày rõ ràng.
    conds.push(activePendingOrderWindowSql('o'))
  }

  const where = conds.join(" AND ")
  await ensureOrderFeeDetailsReadTable(env)
  await ensureOrderTrackingCore(env)
  await ensureOrderStatusAutomationColumns(env)
  await ensureCustomerRiskTables(env)
  let queryCount = 0

  // Đếm tổng để trả về totalPages
  const { results: countRows } = await env.DB.prepare(`
    SELECT COUNT(*) AS total FROM orders_v2 o WHERE ${where}
  `).bind(...params).all()
  queryCount += 1
  const total = countRows[0]?.total || 0

  // Lấy các cột OMS đang dùng, tránh SELECT o.* vượt giới hạn cột của D1 sau khi Order Core mở rộng metadata.
  const { results: orders } = await env.DB.prepare(`
    SELECT
      o.id,
      o.order_id,
      o.platform,
      o.shop,
      o.order_date,
      o.order_type,
      o.revenue,
      o.raw_revenue,
      o.cost_invoice,
      o.cost_real,
      o.fee,
      o.profit_invoice,
      o.profit_real,
      o.tax_flat,
      o.tax_income,
      o.fee_platform,
      o.fee_payment,
      o.fee_affiliate,
      o.fee_ads,
      o.fee_piship,
      o.fee_service,
      o.fee_packaging,
      o.fee_operation,
      o.fee_labor,
      o.cancel_reason,
      o.return_fee,
      o.discount_shop,
      o.discount_shopee,
      o.discount_combo,
      o.shipping_return_fee,
      o.shipping_carrier,
      o.tracking_number,
      o.oms_status,
      o.customer_name,
      o.customer_phone,
      o.net_revenue,
      o.shipping_status,
      o.oms_updated_at,
      o.source_mode,
      o.source_detail,
      o.source_updated_at,
      o.return_complaint_status,
      o.return_complaint_updated_at,
      o.return_complaint_note,
      o.buyer_id,
      o.buyer_username,
      o.seller_center_detail_id,
      o.seller_center_detail_url,
      o.detail_url_source,
      o.detail_url_verified_at,
      o.last_status_sync_at,
      o.last_status_sync_status,
      o.last_status_sync_error,
      o.status_source,
      o.status_changed_at,
      o.status_touched_24h,
      o.status_changed_count,
      o.next_retry_at,
      COALESCE(f.source, '') AS fee_source,
      CASE WHEN f.order_id IS NOT NULL AND json_valid(f.raw_data)
        THEN COALESCE(
          json_extract(f.raw_data, '$.payment_method'),
          json_extract(f.raw_data, '$.order_income.payment_method'),
          json_extract(f.raw_data, '$.order_income.buyer_payment_method'),
          json_extract(f.raw_data, '$.buyer_payment_info.payment_method'),
          json_extract(f.raw_data, '$.buyer_payment_info.buyer_payment_method'),
          json_extract(f.raw_data, '$.tiktok_seller_center_detail.payment_method'),
          json_extract(f.raw_data, '$.tiktok_seller_center_detail.buyer_payment_method'),
          json_extract(f.raw_data, '$.escrow_detail.order_income.buyer_payment_method'),
          ''
        )
        ELSE '' END AS payment_method,
      CASE WHEN f.order_id IS NOT NULL AND json_valid(f.raw_data)
        AND COALESCE(
          json_extract(f.raw_data, '$.payment_method'),
          json_extract(f.raw_data, '$.order_income.payment_method'),
          json_extract(f.raw_data, '$.order_income.buyer_payment_method'),
          json_extract(f.raw_data, '$.buyer_payment_info.payment_method'),
          json_extract(f.raw_data, '$.buyer_payment_info.buyer_payment_method'),
          json_extract(f.raw_data, '$.tiktok_seller_center_detail.payment_method'),
          json_extract(f.raw_data, '$.tiktok_seller_center_detail.buyer_payment_method'),
          json_extract(f.raw_data, '$.escrow_detail.order_income.buyer_payment_method')
        ) IS NOT NULL
        THEN 'order_fee_details.raw_data'
        ELSE '' END AS payment_method_source,
      COALESCE(ol.storage_key, '') AS label_file_path,
      COALESCE(ol.content_type, '') AS label_content_type,
      COALESCE(ol.refreshed_at, '') AS last_label_download_at,
      COALESCE(ol.error, '') AS last_label_error,
      CASE WHEN LOWER(COALESCE(o.platform, '')) IN ('shopee', 'lazada')
        AND EXISTS (
          SELECT 1
          FROM shops s
          WHERE LOWER(COALESCE(s.platform, '')) = LOWER(COALESCE(o.platform, ''))
            AND COALESCE(s.access_token, '') != ''
            AND (
              s.shop_name = o.shop
              OR s.user_name = o.shop
              OR CAST(s.api_shop_id AS TEXT) = o.shop
            )
          LIMIT 1
        )
        THEN 1 ELSE 0 END AS label_api_connected,
      CASE
        WHEN LOWER(COALESCE(o.platform, '')) IN ('shopee', 'lazada')
          AND EXISTS (
            SELECT 1
            FROM shops s
            WHERE LOWER(COALESCE(s.platform, '')) = LOWER(COALESCE(o.platform, ''))
              AND COALESCE(s.access_token, '') != ''
              AND (
                s.shop_name = o.shop
                OR s.user_name = o.shop
                OR CAST(s.api_shop_id AS TEXT) = o.shop
              )
            LIMIT 1
          )
          THEN 'api'
        WHEN LOWER(COALESCE(o.platform, '')) = 'tiktok' THEN 'browser'
        ELSE 'manual'
      END AS label_refresh_mode,
      COALESCE(cr.risk_key, '') AS customer_risk_key,
      COALESCE(cr.risk_level, '') AS customer_risk_level,
      COALESCE(cr.risk_label, '') AS customer_risk_label,
      COALESCE(cr.risk_reason, '') AS customer_risk_reason,
      COALESCE(cr.total_orders, 0) AS customer_risk_total_orders,
      COALESCE(cr.return_count, 0) AS customer_risk_return_count,
      COALESCE(cr.failed_delivery_count, 0) AS customer_risk_failed_delivery_count,
      COALESCE(cr.cancel_count, 0) AS customer_risk_cancel_count,
      COALESCE(cr.warning_event_count, 0) AS customer_risk_warning_event_count,
      COALESCE(cr.last_risk_order_at, '') AS customer_risk_last_order_at,
      COALESCE(f.updated_at, '') AS fee_synced_at,
      COALESCE(f.raw_data, '') AS fee_raw_data,
      COALESCE(f.total_fees, 0) AS fee_api_total,
      f.settlement AS fee_detail_settlement,
      f.fee_commission AS fee_detail_commission,
      f.fee_payment AS fee_detail_payment,
      f.fee_service AS fee_detail_service,
      f.fee_affiliate AS fee_detail_affiliate,
      f.fee_piship AS fee_detail_piship,
      f.fee_handling AS fee_detail_handling,
      f.fee_ads AS fee_detail_ads,
      f.fee_shipping AS fee_detail_shipping,
      f.tax_vat AS fee_detail_tax_vat,
      f.tax_pit AS fee_detail_tax_pit,
      ${feeRawNumberSql('$.order_income.voucher_from_seller')} AS fee_detail_voucher_from_seller,
      ${feeRawNumberSql('$.order_income.seller_discount')} AS fee_detail_seller_discount,
      ${feeRawNumberSql('$.order_income.voucher_from_shopee')} AS fee_detail_voucher_from_shopee,
      ${feeRawNumberSql('$.order_income.shopee_discount')} AS fee_detail_shopee_discount,
      ${feeRawNumberSql('$.order_income.coins')} AS fee_detail_coins,
      ${feeRawNumberSql('$.order_income.ads_voucher_discount')} AS fee_detail_ads_voucher_discount,
      CASE WHEN f.order_id IS NOT NULL
         AND (
           f.fee_commission IS NOT NULL OR f.fee_payment IS NOT NULL OR
           f.fee_service IS NOT NULL OR f.fee_affiliate IS NOT NULL OR
           f.fee_piship IS NOT NULL OR f.fee_handling IS NOT NULL OR
           f.fee_ads IS NOT NULL OR f.fee_shipping IS NOT NULL OR
           f.tax_vat IS NOT NULL OR f.tax_pit IS NOT NULL OR
           f.total_fees IS NOT NULL
         )
        THEN 1 ELSE 0 END AS fee_is_real
    FROM orders_v2 o
    LEFT JOIN order_fee_details f ON f.order_id = o.order_id
    LEFT JOIN order_labels ol ON ol.order_id = o.order_id
    LEFT JOIN customer_risk_profiles cr ON cr.risk_key = ${customerRiskKeySql('o')}
    WHERE ${where}
    ORDER BY o.order_date DESC, o.order_id DESC
    LIMIT ${limit} OFFSET ${offset}
  `).bind(...params).all()
  queryCount += 1

  // Lấy order_items của các đơn này
  const orderIds = orders.map(o => o.order_id)
  const trackingByOrder = {}
  const returnMarkersByOrder = {}
  if (orderIds.length > 0) {
    const BATCH = 80
    for (let i = 0; i < orderIds.length; i += BATCH) {
      const chunk = orderIds.slice(i, i + BATCH)
      const placeholders = chunk.map(() => '?').join(',')
      const { results } = await env.DB.prepare(`
        SELECT
          order_id,
          tracking_number AS tracking_core_tracking_number,
          logistics_provider AS tracking_core_logistics_provider,
          tracking_status_core,
          tracking_events AS tracking_events_json,
          tracking_source AS tracking_core_source,
          last_tracking_sync_at AS tracking_last_sync_at,
          last_tracking_error AS tracking_last_error
        FROM order_tracking_core
        WHERE order_id IN (${placeholders})
      `).bind(...chunk).all()
      queryCount += 1
      for (const row of results || []) {
        trackingByOrder[row.order_id] = row
      }
    }
  }
  if (orderIds.length > 0) {
    const BATCH = 80
    for (let i = 0; i < orderIds.length; i += BATCH) {
      const chunk = orderIds.slice(i, i + BATCH)
      const placeholders = chunk.map(() => '?').join(',')
      const { results } = await env.DB.prepare(`
        SELECT order_id, marker_label, marker_kind, source, updated_at
        FROM order_return_refund_markers
        WHERE order_id IN (${placeholders})
      `).bind(...chunk).all().catch(() => ({ results: [] }))
      queryCount += 1
      for (const row of results || []) {
        if (!returnMarkersByOrder[row.order_id]) returnMarkersByOrder[row.order_id] = []
        returnMarkersByOrder[row.order_id].push(row)
      }
    }
  }
  let items = []
  if (orderIds.length > 0) {
    const BATCH = 80
    for (let i = 0; i < orderIds.length; i += BATCH) {
      const chunk = orderIds.slice(i, i + BATCH)
      const placeholders = chunk.map(() => "?").join(",")
      const { results } = await env.DB.prepare(`
        SELECT
          oi.id,
          oi.order_id,
          oi.sku,
          oi.variation_name,
          oi.product_name,
          oi.qty,
          oi.revenue_line,
          oi.cost_real,
          oi.cost_invoice,
          COALESCE(
            NULLIF(TRIM(oi.image_url), ''),
            NULLIF(TRIM(p.image_url), ''),
            (
              SELECT NULLIF(TRIM(v.image_url), '')
              FROM product_variations v
              WHERE LOWER(COALESCE(v.platform, '')) = LOWER(COALESCE(oix.platform, ''))
                AND (COALESCE(v.shop, '') = COALESCE(oix.shop, '') OR COALESCE(v.shop, '') = '')
                AND (
                  COALESCE(v.platform_sku, '') = COALESCE(oi.sku, '')
                  OR COALESCE(v.internal_sku, '') = COALESCE(oi.sku, '')
                  OR COALESCE(v.variation_name, '') = COALESCE(oi.variation_name, '')
                  OR COALESCE(v.product_name, '') = COALESCE(oi.product_name, '')
                )
                AND NULLIF(TRIM(v.image_url), '') IS NOT NULL
              ORDER BY datetime(COALESCE(NULLIF(v.updated_at, ''), '1970-01-01')) DESC
              LIMIT 1
            ),
            (
              SELECT NULLIF(TRIM(p2.image_url), '')
              FROM product_variations v
              JOIN products p2 ON p2.sku = v.internal_sku
              WHERE LOWER(COALESCE(v.platform, '')) = LOWER(COALESCE(oix.platform, ''))
                AND (COALESCE(v.shop, '') = COALESCE(oix.shop, '') OR COALESCE(v.shop, '') = '')
                AND (
                  COALESCE(v.platform_sku, '') = COALESCE(oi.sku, '')
                  OR COALESCE(v.internal_sku, '') = COALESCE(oi.sku, '')
                  OR COALESCE(v.variation_name, '') = COALESCE(oi.variation_name, '')
                  OR COALESCE(v.product_name, '') = COALESCE(oi.product_name, '')
                )
                AND NULLIF(TRIM(p2.image_url), '') IS NOT NULL
              ORDER BY datetime(COALESCE(NULLIF(v.updated_at, ''), '1970-01-01')) DESC
              LIMIT 1
            ),
            ''
          ) AS image_url,
          COALESCE(
            p.sku,
            (
              SELECT NULLIF(TRIM(v.internal_sku), '')
              FROM product_variations v
              WHERE LOWER(COALESCE(v.platform, '')) = LOWER(COALESCE(oix.platform, ''))
                AND (COALESCE(v.shop, '') = COALESCE(oix.shop, '') OR COALESCE(v.shop, '') = '')
                AND (
                  COALESCE(v.platform_sku, '') = COALESCE(oi.sku, '')
                  OR COALESCE(v.internal_sku, '') = COALESCE(oi.sku, '')
                  OR COALESCE(v.variation_name, '') = COALESCE(oi.variation_name, '')
                  OR COALESCE(v.product_name, '') = COALESCE(oi.product_name, '')
                )
              ORDER BY datetime(COALESCE(NULLIF(v.updated_at, ''), '1970-01-01')) DESC
              LIMIT 1
            )
          ) AS db_sku_check,
          COALESCE(
            NULLIF(p.cost_real, 0),
            NULLIF(p.cost_invoice, 0),
            (
              SELECT NULLIF(p2.cost_real, 0)
              FROM product_variations v
              JOIN products p2 ON p2.sku = v.internal_sku
              WHERE LOWER(COALESCE(v.platform, '')) = LOWER(COALESCE(oix.platform, ''))
                AND (COALESCE(v.shop, '') = COALESCE(oix.shop, '') OR COALESCE(v.shop, '') = '')
                AND (
                  COALESCE(v.platform_sku, '') = COALESCE(oi.sku, '')
                  OR COALESCE(v.internal_sku, '') = COALESCE(oi.sku, '')
                  OR COALESCE(v.variation_name, '') = COALESCE(oi.variation_name, '')
                  OR COALESCE(v.product_name, '') = COALESCE(oi.product_name, '')
                )
              ORDER BY datetime(COALESCE(NULLIF(v.updated_at, ''), '1970-01-01')) DESC
              LIMIT 1
            ),
            (
              SELECT NULLIF(p2.cost_invoice, 0)
              FROM product_variations v
              JOIN products p2 ON p2.sku = v.internal_sku
              WHERE LOWER(COALESCE(v.platform, '')) = LOWER(COALESCE(oix.platform, ''))
                AND (COALESCE(v.shop, '') = COALESCE(oix.shop, '') OR COALESCE(v.shop, '') = '')
                AND (
                  COALESCE(v.platform_sku, '') = COALESCE(oi.sku, '')
                  OR COALESCE(v.internal_sku, '') = COALESCE(oi.sku, '')
                  OR COALESCE(v.variation_name, '') = COALESCE(oi.variation_name, '')
                  OR COALESCE(v.product_name, '') = COALESCE(oi.product_name, '')
                )
              ORDER BY datetime(COALESCE(NULLIF(v.updated_at, ''), '1970-01-01')) DESC
              LIMIT 1
            ),
            0
          ) AS product_core_unit_cost
        FROM order_items oi
        LEFT JOIN orders_v2 oix ON oix.order_id = oi.order_id
        LEFT JOIN products p ON p.sku = oi.sku
        WHERE oi.order_id IN (${placeholders})
      `).bind(...chunk).all()
      queryCount += 1
      items.push(...results)
    }
  }

  // Gắn items vào từng order
  const itemsByOrder = {}
  for (const item of items) {
    if (!itemsByOrder[item.order_id]) itemsByOrder[item.order_id] = []
    itemsByOrder[item.order_id].push(item)
  }
  const phase1Context = await loadOrderFeePhase1Context(env)
  const data = orders.map(o => {
    const rawOrderItems = itemsByOrder[o.order_id] || []
    const normalizedItems = normalizeDisplayItemsForOrder(o, rawOrderItems)
    const displayItems = normalizedItems.map(item => withItemCostReadModel(item, o, normalizedItems.length))
    const itemData = summarizeOrderItemDataStatus(rawOrderItems)
    const returnMarkers = returnMarkersByOrder[o.order_id] || []
    const itemCostRealTotal = displayItems.reduce((sum, item) => sum + (Number(item.item_cost_total || item.cogs_total || 0) || 0), 0)
    const itemCostInvoiceTotal = rawOrderItems.reduce((sum, item) => sum + (Number(item.cost_invoice || 0) || 0), 0)
    const orderWithTracking = { ...o, ...(trackingByOrder[o.order_id] || {}) }
    if (!(Number(orderWithTracking.cost_real || 0) > 0) && itemCostRealTotal > 0) {
      orderWithTracking.cost_real = itemCostRealTotal
      orderWithTracking.item_cost_total = itemCostRealTotal
      orderWithTracking.cost_source = 'product_core_item_sum'
    }
    if (!(Number(orderWithTracking.cost_invoice || 0) > 0) && itemCostInvoiceTotal > 0) {
      orderWithTracking.cost_invoice = itemCostInvoiceTotal
    }
    const patched = applyOrderFeePhase1ToOrderRow(orderWithTracking, phase1Context)
    const fee = o.fee_source ? { source: o.fee_source, updated_at: o.fee_synced_at } : null
    const coreRow = normalizeOrderListRowForCore(patched, {
      fee,
      itemTable: 'order_items',
      feeTable: o.fee_source ? 'order_fee_details' : ''
    })
    const { fee_raw_data, ...coreRowForOms } = coreRow
    return toOmsListRow({
      ...coreRowForOms,
      item_data_status: itemData.item_data_status || coreRowForOms.item_data_status,
      item_missing_reason: itemData.item_missing_reason || coreRowForOms.item_missing_reason || '',
      return_refund_marker: itemData.return_refund_marker || (returnMarkers.length ? 1 : 0),
      dirty_item_markers: [
        ...(itemData.dirty_item_markers || []),
        ...returnMarkers.map(marker => ({
          status: marker.marker_kind || 'return_refund_marker',
          reason: marker.source || 'return_refund_marker_archive',
          label: marker.marker_label || 'Có yêu cầu trả hàng/hoàn tiền',
          updated_at: marker.updated_at || ''
        }))
      ],
      items: displayItems
    })
  })

  const durationMs = Date.now() - startedAt
  if (durationMs > 2000 || queryCount > 8 || data.length >= 200) {
    console.warn('[OMS orders] usage', {
      request_id: requestId,
      route: '/api/orders',
      limit,
      filters: { platform: plt || '', shop: shop || '', status: status || '', shipping: shipping || '', data_status: dataStatus || '' },
      query_count: queryCount,
      duration_ms: durationMs,
      ids_enriched: orderIds.length,
      response_rows: data.length
    })
  }

  return Response.json({
    data,
    total,
    page,
    totalPages: Math.ceil(total / limit)
  }, {
    headers: buildOrdersJsonHeaders(cors, {
      'X-Request-Id': requestId,
      'X-OMS-Query-Ms': String(durationMs),
      'X-OMS-Query-Count': String(queryCount),
      'X-OMS-Data-Source': 'orders_v2_core_runtime',
      'X-OMS-Cache': 'miss'
    })
  })
}
