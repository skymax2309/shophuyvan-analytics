import { ensureOrderTransportColumns, resolveOrderSourceMeta } from '../../core/orders/transport-core.js'
import { ensureOrderStatusAutomationColumns } from '../../core/orders/status-automation-core.js'
import { recordImportedOrderSyncDiagnostics } from '../../modules/api-sync/sync-diagnostics.js'
import { calcProfit, getCostSettings } from '../../utils/db.js'
import { notifyOrderSubscribers } from '../marketplace-chat/index.js'
import { backfillEligibleLabels } from '../labels/index.js'
import { queueShopeeSellerCenterDetailAfterImport } from '../../core/orders/shopee-seller-center-detail-core.js'
import { queueTiktokSellerCenterFinanceAfterImport } from '../../core/orders/tiktok-seller-center-finance-core.js'
import {
  guardMarketplaceWorkflowRollback,
  mutateOrderWorkflowState,
  preserveMarketplaceWorkflowProgress
} from '../../core/orders/status-mutation-core.js'
import { buildProductLookup, feeFieldsFromPayload, firstOrderText, getImportCarrier, getImportShippingStatus, getImportTracking, loadSkuResolutionMaps, normalizeCarrierByTracking, resolveItemProduct, skuLookupKeys } from './cost-resolution.js'
import { applyInventoryMovements, loadOrderPushRows, orderPushSignature } from './export-cost-stock.js'
import { cleanupDuplicateOrderItemsForOrders } from './order-items-dedupe.js'
import { cleanOrderText, compactOrderItemsByIdentity, dedupeIncomingItemsByOrder, ensureOrderBuyerIdentityColumns, normalizeImportedWorkflowStatus, orderTypeFromWorkflowStatus } from './status-workflow.js'
import { areOrderItemsChanged, isOrderRowChanged, loadExistingOrderItems, loadExistingWorkflowRows, markStatusOnlySyncAttempt, mergeOrderItems, parseItemQty, partitionStatusOnlyOrders, statusOnlyQueueSkipped } from './status-only-import.js'

async function responseJsonSafe(response) {
  try {
    return await response.json()
  } catch {
    return {}
  }
}

function localJsonRequest(path, body = {}) {
  return new Request(`https://worker.local${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  })
}

function importRequestId() {
  return `import-orders-v2-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

export async function importOrdersV2(request, env, cors) {
  const url = new URL(request.url)
  const requestId = request.headers.get('X-Request-Id') || importRequestId()
  await ensureOrderTransportColumns(env)
  await ensureOrderStatusAutomationColumns(env)
  await ensureOrderBuyerIdentityColumns(env)
  const payload = await request.json()
  const importMode = cleanOrderText(payload.mode || payload.scrape_mode || payload.scrapeMode || url.searchParams.get('mode')).toLowerCase()
  // Radar quét hành trình chỉ cập nhật trạng thái, nên bỏ các bước tốn CPU như push realtime và trừ kho.
  const statusOnly = payload.status_only === true
    || url.searchParams.get('status_only') === '1'
    || ['status_only', 'status', 'journey', 'auto_status'].includes(importMode)
  const suppressPush = payload.suppress_push === true || url.searchParams.get('suppress_push') === '1' || statusOnly
  const skipInventory = payload.skip_inventory === true || url.searchParams.get('skip_inventory') === '1' || statusOnly
  const { orders, items } = payload
  const orderRows = Array.isArray(orders) ? orders : []
  const itemRows = dedupeIncomingItemsByOrder(Array.isArray(items) ? items : [], orderRows)
  const sourceMeta = await resolveOrderSourceMeta(env, payload, orderRows)
  
  // --- [QUY TẮC 14] LOG SERVER ĐỂ BẮT BỆNH ---
  console.info(`[IMPORT_V2] 📥 Nhận payload: ${orderRows.length} đơn hàng, ${items?.length || 0} sản phẩm`);
  if ((items?.length || 0) !== itemRows.length) {
      console.info(`[IMPORT_V2] 🧹 Đã bỏ ${items.length - itemRows.length} dòng sản phẩm lặp do tổng item vượt tổng tiền đơn.`);
  }
  if (itemRows.length > 0) {
      console.info(`[IMPORT_V2] 📦 Dữ liệu SP mẫu đầu tiên:`, JSON.stringify(itemRows[0]));
  } else {
      console.info(`[IMPORT_V2] ⚠️ CẢNH BÁO: Không nhận được mảng items nào từ Bot gửi lên!`);
  }

  const cfg = await getCostSettings(env)

  // status_only chỉ cập nhật hành trình đơn; không được quét Product Core/variation để tính giá vốn.
  let rawProcessedItems = []
  if (!statusOnly && itemRows.length) {
    const { varMap, aliasMap } = await loadSkuResolutionMaps(env, itemRows)

    // Tối ưu D1 Quota: Targeted SKU lookup replaces unbounded `FROM products` (scan eliminated)
    const candidateSkus = new Set()
    for (const i of itemRows) {
      if (i.sku) candidateSkus.add(String(i.sku).trim())
      if (i.platform_sku) candidateSkus.add(String(i.platform_sku).trim())
      const keys = skuLookupKeys(i)
      const mapped = keys.map(key => varMap[key]).find(Boolean)
      const aliasSku = keys.map(key => aliasMap[key]).find(Boolean)
      if (mapped?.internal_sku) candidateSkus.add(String(mapped.internal_sku).trim())
      if (aliasSku) candidateSkus.add(String(aliasSku).trim())
      if (mapped?.mapped_items) {
        try {
          const comps = JSON.parse(mapped.mapped_items)
          for (const c of comps) if (c.sku) candidateSkus.add(String(c.sku).trim())
        } catch {}
      }
    }

    const skuList = Array.from(candidateSkus).filter(Boolean)
    const productRows = { results: [] }
    if (skuList.length > 0) {
      const BATCH = 80
      for (let i = 0; i < skuList.length; i += BATCH) {
        const chunk = skuList.slice(i, i + BATCH)
        const placeholders = chunk.map(() => '?').join(',')
        const { results } = await env.DB.prepare(`
          SELECT sku, product_name, image_url, cost_invoice, cost_real, stock, stock_main, stock_sub, is_combo, combo_items
          FROM products
          WHERE sku IN (${placeholders})
        `).bind(...chunk).all()
        productRows.results.push(...(results || []))
      }

      // Kiểm tra các sản phẩm combo và tải tiếp các SKU thành phần (transitive combo dependency) nếu chưa có
      const missingComboSkus = new Set()
      for (const p of productRows.results) {
        if (p.is_combo === 1 && p.combo_items) {
          try {
            const components = JSON.parse(p.combo_items)
            for (const comp of components) {
              if (comp.sku && !productRows.results.some(x => x.sku === comp.sku)) {
                missingComboSkus.add(String(comp.sku).trim())
              }
            }
          } catch {}
        }
      }

      if (missingComboSkus.size > 0) {
        const compList = Array.from(missingComboSkus)
        const placeholders = compList.map(() => '?').join(',')
        const { results } = await env.DB.prepare(`
          SELECT sku, product_name, image_url, cost_invoice, cost_real, stock, stock_main, stock_sub, is_combo, combo_items
          FROM products
          WHERE sku IN (${placeholders})
        `).bind(...compList).all()
        productRows.results.push(...(results || []))
      }
    }

    // Bổ sung tìm kiếm fallback theo tên sản phẩm cho các dòng chưa tìm thấy SKU
    if (productRows.results.length === 0 && itemRows.some(i => i.product_name)) {
      const nameCandidates = itemRows.map(i => String(i.product_name || '').trim()).filter(Boolean).slice(0, 20)
      if (nameCandidates.length > 0) {
        const placeholders = nameCandidates.map(() => '?').join(',')
        const { results } = await env.DB.prepare(`
          SELECT sku, product_name, image_url, cost_invoice, cost_real, stock, stock_main, stock_sub, is_combo, combo_items
          FROM products
          WHERE product_name IN (${placeholders})
        `).bind(...nameCandidates).all()
        productRows.results.push(...(results || []))
      }
    }

    const productMap = {}
    for (const p of productRows.results || []) productMap[p.sku] = p

    for (const p of productRows.results || []) {
      if (p.is_combo === 1 && p.combo_items) {
        try {
          const components = JSON.parse(p.combo_items)
          if (components.length > 0) {
            let comboCostReal = 0
            let comboCostInvoice = 0
            for (const comp of components) {
              const compData = productMap[comp.sku] || { cost_real: 0, cost_invoice: 0 }
              comboCostReal += compData.cost_real * (comp.qty || 1)
              comboCostInvoice += compData.cost_invoice * (comp.qty || 1)
            }
            productMap[p.sku].cost_real = comboCostReal
            productMap[p.sku].cost_invoice = comboCostInvoice
          }
        } catch (e) {
          console.error("Lỗi parse combo_items cho SKU:", p.sku)
        }
      }
    }

    const productLookup = buildProductLookup(productRows)
    rawProcessedItems = itemRows.map(i => {
      const keys = skuLookupKeys(i)
      const mapped = keys.map(key => varMap[key]).find(Boolean)
      const aliasSku = keys.map(key => aliasMap[key]).find(Boolean)
      const finalSku = mapped?.internal_sku || aliasSku || i.sku || ''
      const prod = resolveItemProduct(productLookup, i, varMap, aliasMap)
      const itemQty = parseItemQty(i.qty)
      const finalImage = firstOrderText(i.image_url, mapped?.image_url, prod.image_url)
      return {
        ...i,
        sku: finalSku,
        image_url: finalImage,
        cost_real: Number(prod.cost_real || 0) * itemQty,
        cost_invoice: Number(prod.cost_invoice || 0) * itemQty
      }
    })
  }
  const processedItems = statusOnly ? [] : compactOrderItemsByIdentity(rawProcessedItems)

  // 2. TÍNH LỢI NHUẬN DỰA TRÊN SẢN PHẨM ĐÃ CÓ GIÁ VỐN & BẢO TOÀN DỮ LIỆU TÀI CHÍNH CŨ (LOSSLESS FINANCE)
  const allExistingWorkflowRows = await loadExistingWorkflowRows(env, orderRows)

  const processedOrders = orderRows.map(o => {
    const orderId = cleanOrderText(o.order_id)
    const existingRow = allExistingWorkflowRows.get(orderId)
    const orderItems = processedItems.filter(i => cleanOrderText(i.order_id) === orderId)
    const hasIncomingItems = orderItems.length > 0

    let totalCostReal = 0
    let totalCostInvoice = 0
    if (hasIncomingItems) {
      totalCostReal = orderItems.reduce((s, i) => s + (Number(i.cost_real) || 0), 0)
      totalCostInvoice = orderItems.reduce((s, i) => s + (Number(i.cost_invoice) || 0), 0)
    } else if (existingRow) {
      totalCostReal = o.cost_real !== undefined ? Number(o.cost_real) : (existingRow.cost_real ?? 0)
      totalCostInvoice = o.cost_invoice !== undefined ? Number(o.cost_invoice) : (existingRow.cost_invoice ?? 0)
    } else {
      totalCostReal = Number(o.cost_real) || 0
      totalCostInvoice = Number(o.cost_invoice) || 0
    }

    let return_fee = o.return_fee !== undefined
      ? o.return_fee
      : (existingRow && existingRow.return_fee !== undefined ? existingRow.return_fee : 0)

    if (o.order_type === "return") {
      return_fee = o.platform === "tiktok" ? (cfg["tiktok_return_fee"]?.value ?? 4620) : (cfg["shopee_return_fee"]?.value ?? 1620)
    } else if (o.order_type === "cancel" && /giao.*thất bại|không giao được|failed delivery/i.test(o.cancel_reason || "")) {
      return_fee = o.platform === "tiktok" ? (cfg["tiktok_failed_delivery_fee"]?.value ?? 1620) : (cfg["shopee_failed_delivery_fee"]?.value ?? 1620)
    }

    const payloadFees = feeFieldsFromPayload(o)
    let effectiveFees = payloadFees
    if (!payloadFees._fee_real && existingRow) {
      effectiveFees = {
        fee_platform: o.fee_platform !== undefined ? o.fee_platform : existingRow.fee_platform,
        fee_payment: o.fee_payment !== undefined ? o.fee_payment : existingRow.fee_payment,
        fee_affiliate: o.fee_affiliate !== undefined ? o.fee_affiliate : existingRow.fee_affiliate,
        fee_ads: o.fee_ads !== undefined ? o.fee_ads : existingRow.fee_ads,
        fee_piship: o.fee_piship !== undefined ? o.fee_piship : existingRow.fee_piship,
        fee_service: o.fee_service !== undefined ? o.fee_service : existingRow.fee_service,
        fee_packaging: o.fee_packaging !== undefined ? o.fee_packaging : existingRow.fee_packaging,
        fee_operation: o.fee_operation !== undefined ? o.fee_operation : existingRow.fee_operation,
        fee_labor: o.fee_labor !== undefined ? o.fee_labor : existingRow.fee_labor,
        _fee_real: true
      }
    }

    const effectiveRevenue = o.revenue !== undefined
      ? Number(o.revenue)
      : (existingRow ? (existingRow.revenue ?? 0) : 0)

    const effectiveRawRevenue = o.raw_revenue !== undefined
      ? (o.raw_revenue === null ? null : Number(o.raw_revenue))
      : (existingRow ? existingRow.raw_revenue : effectiveRevenue)

    const p = calcProfit({
      ...(existingRow || {}),
      ...o,
      revenue: effectiveRevenue,
      raw_revenue: effectiveRawRevenue,
      cost_invoice: totalCostInvoice,
      cost_real: totalCostReal,
      is_first_sku: 1,
      return_fee,
      ...effectiveFees
    }, cfg)

    const workflowStatus = normalizeImportedWorkflowStatus(o, getImportShippingStatus(o))
    const workflowOrderType = orderTypeFromWorkflowStatus(workflowStatus, o.order_type || existingRow?.order_type)

    // Merge financial fields: preserve existing value if omitted in payload; recalculate dependent profit/tax if revenue or cost/fees changed
    const resolvedCostInvoice = (o.cost_invoice !== undefined || hasIncomingItems)
      ? totalCostInvoice
      : (existingRow ? existingRow.cost_invoice : (p.cost_invoice ?? 0))

    const resolvedCostReal = (o.cost_real !== undefined || hasIncomingItems)
      ? totalCostReal
      : (existingRow ? existingRow.cost_real : (p.cost_real ?? 0))

    const resolvedRevenue = o.revenue !== undefined
      ? Number(o.revenue)
      : (existingRow ? existingRow.revenue : (p.revenue ?? 0))

    const resolvedRawRevenue = o.raw_revenue !== undefined
      ? (o.raw_revenue === null ? null : Number(o.raw_revenue))
      : (existingRow ? existingRow.raw_revenue : resolvedRevenue)

    const resolvedFeePlatform = o.fee_platform !== undefined
      ? (o.fee_platform === null ? null : Number(o.fee_platform))
      : (existingRow ? existingRow.fee_platform : (p.fee_platform || 0))

    const resolvedFeePayment = o.fee_payment !== undefined
      ? (o.fee_payment === null ? null : Number(o.fee_payment))
      : (existingRow ? existingRow.fee_payment : (p.fee_payment || 0))

    const resolvedFeeAffiliate = o.fee_affiliate !== undefined
      ? (o.fee_affiliate === null ? null : Number(o.fee_affiliate))
      : (existingRow ? existingRow.fee_affiliate : (p.fee_affiliate || 0))

    const resolvedFeeAds = o.fee_ads !== undefined
      ? (o.fee_ads === null ? null : Number(o.fee_ads))
      : (existingRow ? existingRow.fee_ads : (p.fee_ads || 0))

    const resolvedFeePiship = o.fee_piship !== undefined
      ? (o.fee_piship === null ? null : Number(o.fee_piship))
      : (existingRow ? existingRow.fee_piship : (p.fee_piship || 0))

    const resolvedFeeService = o.fee_service !== undefined
      ? (o.fee_service === null ? null : Number(o.fee_service))
      : (existingRow ? existingRow.fee_service : (p.fee_service || 0))

    const resolvedFeePackaging = o.fee_packaging !== undefined
      ? (o.fee_packaging === null ? null : Number(o.fee_packaging))
      : (existingRow ? existingRow.fee_packaging : (p.fee_packaging || 0))

    const resolvedFeeOperation = o.fee_operation !== undefined
      ? (o.fee_operation === null ? null : Number(o.fee_operation))
      : (existingRow ? existingRow.fee_operation : (p.fee_operation || 0))

    const resolvedFeeLabor = o.fee_labor !== undefined
      ? (o.fee_labor === null ? null : Number(o.fee_labor))
      : (existingRow ? existingRow.fee_labor : (p.fee_labor || 0))

    const resolvedDiscountShop = o.discount_shop !== undefined
      ? (o.discount_shop === null ? null : Number(o.discount_shop))
      : (existingRow ? existingRow.discount_shop : 0)

    const resolvedDiscountShopee = o.discount_shopee !== undefined
      ? (o.discount_shopee === null ? null : Number(o.discount_shopee))
      : (existingRow ? existingRow.discount_shopee : 0)

    const resolvedDiscountCombo = o.discount_combo !== undefined
      ? (o.discount_combo === null ? null : Number(o.discount_combo))
      : (existingRow ? existingRow.discount_combo : 0)

    const resolvedShippingReturnFee = o.shipping_return_fee !== undefined
      ? (o.shipping_return_fee === null ? null : Number(o.shipping_return_fee))
      : (existingRow ? existingRow.shipping_return_fee : 0)

    const resolvedProfitInvoice = o.profit_invoice !== undefined
      ? (o.profit_invoice === null ? null : Number(o.profit_invoice))
      : (p.profit_invoice ?? (existingRow ? existingRow.profit_invoice : 0))

    const resolvedProfitReal = o.profit_real !== undefined
      ? (o.profit_real === null ? null : Number(o.profit_real))
      : (p.profit_real ?? (existingRow ? existingRow.profit_real : 0))

    const resolvedTaxFlat = o.tax_flat !== undefined
      ? (o.tax_flat === null ? null : Number(o.tax_flat))
      : (p.tax_flat ?? (existingRow ? existingRow.tax_flat : 0))

    const resolvedTaxIncome = o.tax_income !== undefined
      ? (o.tax_income === null ? null : Number(o.tax_income))
      : (p.tax_income ?? (existingRow ? existingRow.tax_income : 0))

    const resolvedFee = o.fee !== undefined
      ? (o.fee === null ? null : Number(o.fee))
      : (p.total_fee ?? (existingRow ? existingRow.fee : 0))

    return {
      ...(existingRow || {}),
      ...o,
      order_type: workflowOrderType,
      revenue: resolvedRevenue,
      raw_revenue: resolvedRawRevenue,
      cost_invoice: resolvedCostInvoice,
      cost_real: resolvedCostReal,
      fee: resolvedFee,
      profit_invoice: resolvedProfitInvoice,
      profit_real: resolvedProfitReal,
      tax_flat: resolvedTaxFlat,
      tax_income: resolvedTaxIncome,
      fee_platform: resolvedFeePlatform,
      fee_payment: resolvedFeePayment,
      fee_affiliate: resolvedFeeAffiliate,
      fee_ads: resolvedFeeAds,
      fee_piship: resolvedFeePiship,
      fee_service: resolvedFeeService,
      fee_packaging: resolvedFeePackaging,
      fee_operation: resolvedFeeOperation,
      fee_labor: resolvedFeeLabor,
      return_fee,
      discount_shop: resolvedDiscountShop,
      discount_shopee: resolvedDiscountShopee,
      discount_combo: resolvedDiscountCombo,
      shipping_return_fee: resolvedShippingReturnFee,
      oms_status: workflowStatus.oms,
      shipping_status: workflowStatus.shipping
    }
  })

  const importOrderIds = [...new Set(processedOrders.map(o => cleanOrderText(o.order_id)).filter(Boolean))]
  const pushBeforeRows = suppressPush ? [] : await loadOrderPushRows(env, importOrderIds).catch(error => {
    console.error("[IMPORT_V2] ORDER_PUSH_BEFORE:", error.message)
    return []
  })
  const pushBefore = new Map(pushBeforeRows.map(row => [cleanOrderText(row.order_id), orderPushSignature(row)]))

  const BATCH = 50
  let importedOrders = 0, importedItems = 0, skipped = 0
  const workflowMutationStats = { applied: 0, blocked: 0, skipped: 0 }
  const statusOnlyMissingOrderIds = new Set()
  const statusOnlyStatusChangedOrderIds = new Set()
  const statusOnlyTrackingChangedOrderIds = new Set()
  const statusOnlyCarrierChangedOrderIds = new Set()
  const allOrdersToPersist = new Set()
  let statusOnlySyncTouchCount = 0

  async function updateOrderPaymentEvidence(chunk = []) {
    const stmts = chunk
      .filter(o => cleanOrderText(o.payment_time || o.paymentTime || o.pay_time || o.paid_at))
      .map(o => {
        const paymentTime = cleanOrderText(o.payment_time || o.paymentTime || o.pay_time || o.paid_at)
        const paymentTimeSource = cleanOrderText(o.payment_time_source || o.paymentTimeSource || (paymentTime ? 'Order Core import payload' : ''))
        return env.DB.prepare(`
          UPDATE orders_v2
          SET payment_time = CASE WHEN ? != '' THEN ? ELSE payment_time END,
              payment_time_source = CASE WHEN ? != '' THEN ? ELSE payment_time_source END
          WHERE order_id = ?
            AND (? != '' AND COALESCE(payment_time, '') != ?)
        `).bind(paymentTime, paymentTime, paymentTimeSource, paymentTimeSource, o.order_id ?? '', paymentTime, paymentTime)
      })
    if (stmts.length) await env.DB.batch(stmts)
  }

  async function reconcileImportedWorkflow(chunk = [], existingRows = new Map()) {
    const stats = { applied: 0, blocked: 0, skipped: 0, applied_ids: [], blocked_ids: [], skipped_ids: [] }
    for (const order of chunk) {
      const orderId = cleanOrderText(order.order_id)
      const existingRow = existingRows.get(orderId)
      if (!existingRow) continue
      const rawShippingStatus = getImportShippingStatus(order)
      const workflowStatus = normalizeImportedWorkflowStatus(order, rawShippingStatus)
      const requestedWorkflow = preserveMarketplaceWorkflowProgress(existingRow, {
        oms_status: workflowStatus.oms,
        shipping_status: workflowStatus.shipping,
        order_type: existingRow.order_type
      })
      const mutation = await mutateOrderWorkflowState(env, {
        orderId,
        source: 'import_orders_v2',
        reason: statusOnly ? 'status_only_import_reconcile' : 'order_import_reconcile',
        requested: {
          oms_status: requestedWorkflow.oms_status,
          shipping_status: requestedWorkflow.shipping_status
        },
        guard: ({ row, next }) => guardMarketplaceWorkflowRollback(row, next),
        metadata: {
          request_id: requestId,
          import_mode: importMode || 'full',
          status_only: statusOnly,
          raw_shipping_status: rawShippingStatus,
          source_mode: cleanOrderText(order.source_mode || order.sourceMode || sourceMeta.source_mode || ''),
          source_detail: cleanOrderText(order.source_detail || order.sourceDetail || sourceMeta.source_detail || '')
        }
      })
      if (!mutation.ok && mutation.status !== 'blocked') {
        throw new Error(`workflow_reconcile_failed:${orderId}:${mutation.error || mutation.reason || mutation.status || 'unknown'}`)
      }
      if (mutation.status === 'applied') {
        stats.applied += 1
        stats.applied_ids.push(orderId)
      } else if (mutation.status === 'blocked') {
        stats.blocked += 1
        stats.blocked_ids.push(orderId)
      } else {
        stats.skipped += 1
        stats.skipped_ids.push(orderId)
      }
    }
    return stats
  }

  for (let i = 0; i < processedOrders.length; i += BATCH) {
    const chunk = processedOrders.slice(i, i + BATCH)
    const existingWorkflowRows = allExistingWorkflowRows
    const statusPartition = statusOnly
      ? partitionStatusOnlyOrders(chunk, existingWorkflowRows)
      : { existingOrders: chunk, missingOrderIds: [] }
    const writeChunk = statusPartition.existingOrders
    if (statusOnly) {
      for (const orderId of statusPartition.missingOrderIds) statusOnlyMissingOrderIds.add(orderId)
      skipped += statusPartition.missingOrderIds.length
      for (const order of writeChunk) {
        const orderId = cleanOrderText(order.order_id)
        if (!orderId) continue
        const existingRow = existingWorkflowRows.get(orderId)
        const trackingNumber = getImportTracking(order)
        const shippingCarrier = normalizeCarrierByTracking(getImportCarrier(order), trackingNumber)
        if (trackingNumber && cleanOrderText(existingRow.tracking_number) !== trackingNumber) {
          statusOnlyTrackingChangedOrderIds.add(orderId)
        }
        if (shippingCarrier && cleanOrderText(existingRow.shipping_carrier) !== shippingCarrier) {
          statusOnlyCarrierChangedOrderIds.add(orderId)
        }
      }
    }
    if (!writeChunk.length) continue
    const ordersToPersist = []
    for (const o of writeChunk) {
      const orderId = cleanOrderText(o.order_id)
      const existingRow = existingWorkflowRows.get(orderId)
      const rawShippingStatus = getImportShippingStatus(o)
      const trackingNumber = getImportTracking(o)
      const shippingCarrier = normalizeCarrierByTracking(getImportCarrier(o), trackingNumber)
      const workflowStatus = normalizeImportedWorkflowStatus(o, rawShippingStatus)
      const orderType = orderTypeFromWorkflowStatus(workflowStatus, o.order_type)
      const rowChanged = isOrderRowChanged(existingRow, o, statusOnly, workflowStatus, shippingCarrier, trackingNumber, orderType)
      if (rowChanged) {
        ordersToPersist.push({
          order: o,
          rawShippingStatus,
          trackingNumber,
          shippingCarrier,
          workflowStatus,
          orderType
        })
        allOrdersToPersist.add(orderId)
      }
    }

    if (ordersToPersist.length) {
      const stmts = ordersToPersist.map(({ order: o, trackingNumber, shippingCarrier, workflowStatus, orderType }) => {
        const shippingStatus = workflowStatus.shipping
        const omsStatus = workflowStatus.oms
        const sourceMode = cleanOrderText(o.source_mode || o.sourceMode || sourceMeta.source_mode || '')
        const sourceDetail = cleanOrderText(o.source_detail || o.sourceDetail || sourceMeta.source_detail || '')
        const sourceUpdatedAt = cleanOrderText(o.source_updated_at || o.sourceUpdatedAt || sourceMeta.source_updated_at || '')
        const moneyValue = value => statusOnly ? null : (value === null ? null : (value !== undefined ? Number(value) : 0))
        const financeUpdate = column => statusOnly ? `orders_v2.${column}` : `excluded.${column}`

        return env.DB.prepare(`
          INSERT INTO orders_v2
            (order_id, platform, shop, order_date, order_type, revenue, raw_revenue, cost_invoice, cost_real, fee, profit_invoice, profit_real, tax_flat, tax_income, fee_platform, fee_payment, fee_affiliate, fee_ads, fee_piship, fee_service, fee_packaging, fee_operation, fee_labor, cancel_reason, return_fee, shipped, discount_shop, discount_shopee, discount_combo, shipping_return_fee, shipping_status, shipping_carrier, tracking_number, customer_name, buyer_id, buyer_username, payment_method, payment_method_source, customer_note, customer_note_source, oms_status, source_mode, source_detail, source_updated_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(order_id) DO UPDATE SET
            order_date = CASE WHEN excluded.order_date != '' AND excluded.order_date IS NOT NULL THEN excluded.order_date ELSE orders_v2.order_date END,
            platform = excluded.platform,
            shop = excluded.shop,
            revenue = ${financeUpdate('revenue')},
            raw_revenue = ${financeUpdate('raw_revenue')},
            cost_invoice = ${financeUpdate('cost_invoice')},
            cost_real = ${financeUpdate('cost_real')},
            fee = ${financeUpdate('fee')},
            profit_invoice = ${financeUpdate('profit_invoice')},
            profit_real = ${financeUpdate('profit_real')},
            tax_flat = ${financeUpdate('tax_flat')},
            tax_income = ${financeUpdate('tax_income')},
            fee_platform = ${financeUpdate('fee_platform')},
            fee_payment = ${financeUpdate('fee_payment')},
            fee_affiliate = ${financeUpdate('fee_affiliate')},
            fee_ads = ${financeUpdate('fee_ads')},
            fee_piship = ${financeUpdate('fee_piship')},
            fee_service = ${financeUpdate('fee_service')},
            fee_packaging = ${financeUpdate('fee_packaging')},
            fee_operation = ${financeUpdate('fee_operation')},
            fee_labor = ${financeUpdate('fee_labor')},
            cancel_reason = excluded.cancel_reason,
            return_fee = ${financeUpdate('return_fee')},
            shipped = excluded.shipped,
            discount_shop = ${financeUpdate('discount_shop')},
            discount_shopee = ${financeUpdate('discount_shopee')},
            discount_combo = ${financeUpdate('discount_combo')},
            shipping_return_fee = ${financeUpdate('shipping_return_fee')},
            tracking_number = CASE WHEN excluded.tracking_number != '' THEN excluded.tracking_number ELSE orders_v2.tracking_number END,
            customer_name = excluded.customer_name,
            buyer_id = CASE WHEN excluded.buyer_id != '' THEN excluded.buyer_id ELSE orders_v2.buyer_id END,
            buyer_username = CASE WHEN excluded.buyer_username != '' THEN excluded.buyer_username ELSE orders_v2.buyer_username END,
            payment_method = CASE WHEN excluded.payment_method != '' THEN excluded.payment_method ELSE orders_v2.payment_method END,
            payment_method_source = CASE WHEN excluded.payment_method_source != '' THEN excluded.payment_method_source ELSE orders_v2.payment_method_source END,
            customer_note = CASE WHEN excluded.customer_note != '' THEN excluded.customer_note ELSE orders_v2.customer_note END,
            customer_note_source = CASE WHEN excluded.customer_note_source != '' THEN excluded.customer_note_source ELSE orders_v2.customer_note_source END,
            shipping_carrier = CASE WHEN excluded.shipping_carrier != '' THEN excluded.shipping_carrier ELSE orders_v2.shipping_carrier END,
            source_mode = CASE WHEN excluded.source_mode != '' THEN excluded.source_mode ELSE orders_v2.source_mode END,
            source_detail = CASE WHEN excluded.source_detail != '' THEN excluded.source_detail ELSE orders_v2.source_detail END,
            source_updated_at = CASE WHEN excluded.source_updated_at != '' THEN excluded.source_updated_at ELSE orders_v2.source_updated_at END,
            oms_updated_at = CASE
              WHEN (
                excluded.tracking_number != ''
                AND COALESCE(orders_v2.tracking_number, '') != excluded.tracking_number
              ) OR (
                excluded.shipping_carrier != ''
                AND COALESCE(orders_v2.shipping_carrier, '') != excluded.shipping_carrier
              ) THEN datetime('now', '+7 hours')
              ELSE orders_v2.oms_updated_at
            END
        `).bind(
          o.order_id ?? null, o.platform ?? '', o.shop ?? '', o.order_date ?? null, orderType, moneyValue(o.revenue), moneyValue(o.raw_revenue), moneyValue(o.cost_invoice), moneyValue(o.cost_real), moneyValue(o.fee), moneyValue(o.profit_invoice), moneyValue(o.profit_real), moneyValue(o.tax_flat), moneyValue(o.tax_income), moneyValue(o.fee_platform), moneyValue(o.fee_payment), moneyValue(o.fee_affiliate), moneyValue(o.fee_ads), moneyValue(o.fee_piship), moneyValue(o.fee_service), moneyValue(o.fee_packaging), moneyValue(o.fee_operation), moneyValue(o.fee_labor), o.cancel_reason ?? null, moneyValue(o.return_fee), o.shipped ?? 0, moneyValue(o.discount_shop), moneyValue(o.discount_shopee), moneyValue(o.discount_combo), moneyValue(o.shipping_return_fee), shippingStatus, shippingCarrier, trackingNumber, o.customer_name ?? '', o.buyer_id ?? '', o.buyer_username ?? '', o.payment_method ?? '', o.payment_method_source ?? '', o.customer_note ?? '', o.customer_note_source ?? '', omsStatus, sourceMode, sourceDetail, sourceUpdatedAt
        )
      })
      const persistedOrders = ordersToPersist.map(item => item.order)
      try {
        await env.DB.batch(stmts)
        await updateOrderPaymentEvidence(persistedOrders)
        const workflowMutation = await reconcileImportedWorkflow(persistedOrders, existingWorkflowRows)
        workflowMutationStats.applied += Number(workflowMutation.applied || 0)
        workflowMutationStats.blocked += Number(workflowMutation.blocked || 0)
        workflowMutationStats.skipped += Number(workflowMutation.skipped || 0)
        if (statusOnly) {
          for (const orderId of workflowMutation.applied_ids || []) statusOnlyStatusChangedOrderIds.add(orderId)
          statusOnlySyncTouchCount += await markStatusOnlySyncAttempt(env, persistedOrders)
        }
      } catch(e) {
        console.error("[IMPORT_V2] ❌ LỖI BATCH ORDERS_V2:", e.message);
        return Response.json({ error: "LỖI DB D1 (Orders): " + e.message }, { status: 500, headers: cors });
      }
    }
    importedOrders += writeChunk.length
  }

  const isItemsSnapshot = payload.items_mode === 'snapshot'
    || payload.items_snapshot === true
    || payload.full_items === true
    || payload.authoritative === true
    || importMode === 'snapshot'

  const incomingItemsByOrder = new Map()
  for (const item of processedItems) {
    const oid = cleanOrderText(item.order_id)
    if (!oid) continue
    if (!incomingItemsByOrder.has(oid)) incomingItemsByOrder.set(oid, [])
    incomingItemsByOrder.get(oid).push(item)
  }

  const ordersNeedingItemUpdate = new Set()
  const resolvedItemsByOrder = new Map()

  if (!statusOnly && processedItems.length) {
    const candidateOrderIds = [...incomingItemsByOrder.keys()].filter(id => allExistingWorkflowRows.has(id))
    const existingItemsByOrder = await loadExistingOrderItems(env, candidateOrderIds)
    for (const [orderId, incomingList] of incomingItemsByOrder.entries()) {
      if (!allExistingWorkflowRows.has(orderId)) {
        // Brand new order -> must insert items
        ordersNeedingItemUpdate.add(orderId)
        resolvedItemsByOrder.set(orderId, incomingList)
        continue
      }
      const existingList = existingItemsByOrder.get(orderId) || []
      const mergedList = mergeOrderItems(existingList, incomingList, isItemsSnapshot)
      if (areOrderItemsChanged(existingList, mergedList)) {
        ordersNeedingItemUpdate.add(orderId)
        resolvedItemsByOrder.set(orderId, mergedList)
      }
    }
  }

  const distinctItemOrderIds = [...ordersNeedingItemUpdate]
  if (!statusOnly && distinctItemOrderIds.length) {
    for (const orderId of distinctItemOrderIds) {
      const itemsForOrder = resolvedItemsByOrder.get(orderId) || []
      const batchStmts = []
      // 1. DELETE existing items for this order
      batchStmts.push(env.DB.prepare(`DELETE FROM order_items WHERE order_id = ?`).bind(orderId))
      // 2. INSERT statements for merged items
      for (const item of itemsForOrder) {
        const itemQty = parseItemQty(item.qty)
        batchStmts.push(env.DB.prepare(`
          INSERT INTO order_items (order_id, sku, variation_name, product_name, qty, revenue_line, cost_real, cost_invoice, image_url)
          VALUES (?,?,?,?,?,?,?,?,?)
        `).bind(
          orderId,
          item.sku || '',
          item.variation_name || '',
          item.product_name || '',
          itemQty,
          item.revenue_line ?? item.price ?? 0,
          item.cost_real || 0,
          item.cost_invoice || 0,
          item.image_url || ''
        ))
      }
      try {
        // Execute DELETE and INSERTs together inside ONE atomic transaction
        await env.DB.batch(batchStmts)
        importedItems += itemsForOrder.length
      } catch(e) {
        console.error("[IMPORT_V2] ❌ LỖI ATOMIC BATCH SẢN PHẨM:", e.message)
        return Response.json({ error: "LỖI DB D1 (Items): " + e.message }, { status: 500, headers: cors })
      }
    }
  }

  let orderItemDedupe = {
    checked_orders: distinctItemOrderIds.length,
    duplicate_groups_before: 0,
    duplicate_extra_rows_before: 0,
    deleted_rows: 0,
    duplicate_groups_after: 0,
    duplicate_extra_rows_after: 0
  }
  try {
    if (!statusOnly && distinctItemOrderIds.length) {
      orderItemDedupe = await cleanupDuplicateOrderItemsForOrders(env, distinctItemOrderIds)
      importedItems = Math.max(0, importedItems - Number(orderItemDedupe.deleted_rows || 0))
      if (orderItemDedupe.deleted_rows) {
        console.info(`[IMPORT_V2] 🧹 Dọn ${orderItemDedupe.deleted_rows} dòng order_items trùng tuyệt đối sau import.`)
      }
    } else {
      orderItemDedupe.status_only_skipped = true
    }
  } catch (e) {
    console.error("[IMPORT_V2] ❌ LỖI DEDUPE ORDER_ITEMS:", e.message)
    return Response.json({ error: "LỖI DB D1 (Order Items Dedupe): " + e.message }, { status: 500, headers: cors })
  }

  let inventory = skipInventory ? { adjusted: 0, restored: 0, skipped: true } : { adjusted: 0, restored: 0 }
  if (!skipInventory) {
    try {
      inventory = await applyInventoryMovements(env, processedOrders, processedItems)
    } catch (e) {
      console.error("[IMPORT_V2] INVENTORY_MOVEMENTS:", e.message)
    }
  }

  let orderPush = suppressPush
    ? { sent: 0, total: 0, notified: 0, suppressed: true }
    : { sent: 0, total: 0, notified: 0 }
  try {
    if (!suppressPush) {
      const pushAfterRows = await loadOrderPushRows(env, importOrderIds)
      const changedRows = []
      for (const row of pushAfterRows) {
        const id = cleanOrderText(row.order_id)
        const before = pushBefore.get(id)
        const after = orderPushSignature(row)
        if (!before) changedRows.push({ ...row, _push_reason: 'new' })
        else if (before !== after) changedRows.push({ ...row, _push_reason: 'changed' })
      }
      if (changedRows.length) {
        orderPush = await notifyOrderSubscribers(env, changedRows, {
          reason: changedRows.some(row => row._push_reason === 'new') ? 'new' : 'changed'
        })
      }
    }
  } catch (e) {
    console.error("[IMPORT_V2] ORDER_PUSH:", e.message)
    orderPush = { sent: 0, total: 0, notified: 0, error: e.message }
  }

  let syncDiagnostics = { updated_shops: 0, shops: [] }
  try {
    syncDiagnostics = await recordImportedOrderSyncDiagnostics(env, processedOrders, {
      ...sourceMeta,
      imported_orders: importedOrders,
      imported_items: importedItems,
      warnings: [],
      source_updated_at: sourceMeta.source_updated_at
    })
  } catch (e) {
    console.error("[IMPORT_V2] ORDER_SYNC_DIAGNOSTIC:", e.message)
    syncDiagnostics = { updated_shops: 0, shops: [], error: e.message }
  }

  const statusOnlyChangedOrderIds = new Set([
    ...statusOnlyStatusChangedOrderIds,
    ...statusOnlyTrackingChangedOrderIds,
    ...statusOnlyCarrierChangedOrderIds
  ])
  const statusOnlyStats = {
    scanned_orders: importOrderIds.length,
    created_orders: 0,
    missing_orders: statusOnly ? statusOnlyMissingOrderIds.size : 0,
    missing_order_ids: statusOnly ? [...statusOnlyMissingOrderIds] : [],
    changed_orders: statusOnly ? statusOnlyChangedOrderIds.size : 0,
    status_changed_orders: statusOnly ? statusOnlyStatusChangedOrderIds.size : 0,
    tracking_changed_orders: statusOnly ? statusOnlyTrackingChangedOrderIds.size : 0,
    carrier_changed_orders: statusOnly ? statusOnlyCarrierChangedOrderIds.size : 0,
    status_sync_touch_orders: statusOnly ? statusOnlySyncTouchCount : 0,
    unchanged_orders: statusOnly ? Math.max(0, importOrderIds.length - statusOnlyMissingOrderIds.size - statusOnlyChangedOrderIds.size) : 0,
    blocked_workflow_orders: statusOnly ? workflowMutationStats.blocked : 0,
    skipped_workflow_orders: statusOnly ? workflowMutationStats.skipped : 0
  }

  let tiktokSellerDetailQueue = statusOnly ? statusOnlyQueueSkipped(importOrderIds.length) : { eligible_count: 0, queued_jobs: 0, queued_orders: 0, orders: [] }
  if (!statusOnly) {
    try {
      tiktokSellerDetailQueue = await queueTiktokSellerCenterFinanceAfterImport(env, processedOrders, {
        trigger: 'after_order_import',
        limit: 20
      })
    } catch (e) {
      console.error("[IMPORT_V2] TIKTOK_SELLER_DETAIL_QUEUE:", e.message)
      tiktokSellerDetailQueue = { eligible_count: 0, queued_jobs: 0, queued_orders: 0, orders: [], error: e.message }
    }
  }

  let shopeeSellerDetailQueue = statusOnly ? statusOnlyQueueSkipped(importOrderIds.length) : { eligible_count: 0, queued_jobs: 0, queued_orders: 0, orders: [] }
  if (!statusOnly) {
    try {
      shopeeSellerDetailQueue = await queueShopeeSellerCenterDetailAfterImport(env, processedOrders, {
        trigger: 'after_order_import',
        limit: 20
      })
    } catch (e) {
      console.error("[IMPORT_V2] SHOPEE_SELLER_DETAIL_QUEUE:", e.message)
      shopeeSellerDetailQueue = { eligible_count: 0, queued_jobs: 0, queued_orders: 0, orders: [], error: e.message }
    }
  }

  let labelBackfill = statusOnly
    ? { scanned: importOrderIds.length, eligible: 0, downloaded: 0, manual_required: 0, skipped: importOrderIds.length, status_only_skipped: true, reason: 'status_only_action_separation' }
    : { scanned: 0, eligible: 0, downloaded: 0, manual_required: 0, skipped: 0 }
  if (!statusOnly) {
    try {
      const labelResponse = await backfillEligibleLabels(localJsonRequest('/api/label/backfill-eligible', {
        order_ids: importOrderIds,
        limit: Math.min(importOrderIds.length || 20, 50),
        trigger: 'after_order_import',
        dry_run: false
      }), env, cors)
      labelBackfill = await responseJsonSafe(labelResponse)
    } catch (e) {
      console.error("[IMPORT_V2] LABEL_BACKFILL:", e.message)
      labelBackfill = { scanned: importOrderIds.length, eligible: 0, downloaded: 0, manual_required: 0, skipped: 0, error: e.message }
    }
  }

  return Response.json({
    status: "ok",
    request_id: requestId,
    imported_orders: importedOrders,
    imported_items: importedItems,
    skipped,
    mode: importMode || 'full',
    status_only: statusOnly,
    status_only_finance_safe: statusOnly,
    status_only_stats: statusOnlyStats,
    inventory_adjusted: inventory.adjusted,
    inventory_restored: inventory.restored,
    inventory_skipped: Boolean(inventory.skipped),
    workflow_mutation: workflowMutationStats,
    order_item_dedupe: orderItemDedupe,
    sync_diagnostics: syncDiagnostics,
    tiktok_seller_detail_queue: tiktokSellerDetailQueue,
    shopee_seller_detail_queue: shopeeSellerDetailQueue,
    label_backfill: labelBackfill,
    order_push: orderPush
  }, { headers: { ...cors, 'X-Request-Id': requestId } })
}
