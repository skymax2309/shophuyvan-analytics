import { fetchShopeeEscrowDetail, fetchShopeeIncomeDetail, syncLazadaFinanceTransactions } from '../api/index.js'
import { buildReturnInfo, chooseActualIncome, computeOrderRevenueBasis, extractShopeeFinanceInfo, isAdsCpoEligibleOrder } from '../../core/orders/analytics-finance-core.js'
import { buildZeroRevenueReturnFinance } from '../../core/orders/return-inference-core.js'
import { loadReturnReverseOrderMap } from '../../core/returns/reverse-core.js'
import { clearFinanceFeePendingAfterRebuild, ensureOrderFinanceCoreTables, prepareFinanceDirtyMarkForOrderIds, prepareFinanceDirtyMarkForStaleOrders, readFinanceFeePendingForRebuild, rebuildOrderFinanceDailySnapshots } from '../../core/orders/finance-core.js'
import { buildAnalyticsWhere, buildOrderWhere, cleanText, ensureOrderAnalyticsTable, ensureSourceTables, ESTIMATE_SOURCE, ESCROW_SOURCE, FINANCE_CORE_CALC_VERSION, FINANCE_CORE_SOURCE_MARKER, INFERRED_RETURN_SOURCE, LAZADA_FINANCE_SOURCE, PAYMENT_SOURCE, mapKey, normalizeSku, num, round2 } from '../../core/orders/analytics-shared-core.js'
import { buildOrderFeePhase1Snapshot } from '../../core/orders/fee-phase1-core.js'
import { getCostSettings } from '../../utils/db.js'
import { allocateAdsForOrder, loadAdsSpend } from './order-analytics-ads-core.js'
import { classifyOrderAnalyticsLoss } from './order-analytics-loss-taxonomy.js'

async function loadShopeeOrdersForEscrowSync(env, options = {}) {
  const filter = buildOrderWhere({ ...options, platform: 'shopee' }, 'o')
  const limit = Math.min(Math.max(Number(options.escrow_limit || options.limit || 120) || 120, 1), 300)
  const rows = await env.DB.prepare(`
    SELECT COALESCE(o.shop, '') AS shop, o.order_id
    FROM orders_v2 o
    ${filter.where}
    ORDER BY date(o.order_date) DESC, o.order_id DESC
    LIMIT ?
  `).bind(...filter.params, limit).all()
  return rows.results || []
}

async function syncShopeeEscrowFeeDetails(env, options = {}) {
  const rows = await loadShopeeOrdersForEscrowSync(env, options)
  const grouped = new Map()
  for (const row of rows) {
    const shop = cleanText(row.shop)
    const orderId = cleanText(row.order_id)
    if (!shop || !orderId) continue
    if (!grouped.has(shop)) grouped.set(shop, [])
    grouped.get(shop).push(orderId)
  }
  let batches = 0
  let savedFeeDetails = 0
  let totalRows = 0
  const warnings = []
  for (const [shop, orderIds] of grouped.entries()) {
    for (let i = 0; i < orderIds.length; i += 50) {
      const chunk = orderIds.slice(i, i + 50)
      const result = await fetchShopeeEscrowDetail(env, {
        shop,
        order_sn_list: chunk.join(','),
        save_details: true
      })
      batches += 1
      totalRows += Number(result.total_rows || 0)
      savedFeeDetails += Number(result.saved_fee_details || 0)
      if (result.status !== 'ok') {
        warnings.push(result.message || result.error || `escrow_sync_failed:${shop}`)
      }
    }
  }
  return {
    requested_orders: rows.length,
    shop_count: grouped.size,
    batches,
    total_rows: totalRows,
    saved_fee_details: savedFeeDetails,
    warnings
  }
}

export async function syncOrderAnalyticsIncome(env, options = {}) {
  await ensureOrderAnalyticsTable(env)
  await ensureOrderFinanceCoreTables(env)
  const statuses = (options.income_statuses?.length ? options.income_statuses : ['1', '2'])
    .filter(status => ['0', '1', '2'].includes(String(status)))
  const shopFilters = options.shops?.length ? options.shops : [options.shop || '']
  const shopeeResults = []
  let shopeeEscrowResult = null
  let lazadaResult = null
  let saved = 0
  const warnings = []
  const platform = cleanText(options.platform).toLowerCase()
  const shouldSyncShopee = !platform || platform === 'shopee'
  const shouldSyncLazada = !platform || platform === 'lazada'

  if (shouldSyncShopee) {
    for (const incomeStatus of statuses) {
      for (const shopFilter of shopFilters) {
        const result = await fetchShopeeIncomeDetail(env, {
          shop: shopFilter,
          shopLimit: options.shopLimit || 100,
          income_status: incomeStatus,
          date_from: options.from,
          date_to: options.to,
          page_size: options.page_size || 30
        })
        shopeeResults.push(result)
        const details = result.details || []
        if (details.length >= (options.page_size || 30)) {
          warnings.push(`Income status ${incomeStatus}${shopFilter ? ` shop ${shopFilter}` : ''} co the con trang tiep theo; can sync tiep cursor neu muon day du hon.`)
        }
        for (let i = 0; i < details.length; i += 40) {
          const chunk = details.slice(i, i + 40).filter(row => cleanText(row.order_sn))
          if (!chunk.length) continue
          const sourceStatements = chunk.map(row => env.DB.prepare(`
            INSERT INTO order_analytics (
              order_sn, platform, shop, actual_income, actual_income_source,
              income_status, income_synced_at, source_json, computed_at
            )
            VALUES (?, ?, ?, ?, ?, ?, datetime('now', '+7 hours'), ?, datetime('now', '+7 hours'))
            ON CONFLICT(order_sn) DO UPDATE SET
              platform = CASE WHEN excluded.platform != '' THEN excluded.platform ELSE order_analytics.platform END,
              shop = CASE WHEN excluded.shop != '' THEN excluded.shop ELSE order_analytics.shop END,
              actual_income = excluded.actual_income,
              actual_income_source = excluded.actual_income_source,
              income_status = excluded.income_status,
              income_synced_at = excluded.income_synced_at,
              source_json = excluded.source_json,
              computed_at = excluded.computed_at
          `).bind(
            cleanText(row.order_sn),
            'shopee',
            cleanText(row.shop),
            round2(row.amount),
            PAYMENT_SOURCE,
            cleanText(row.income_status),
            JSON.stringify({
              source_marker: 'order_analytics.payment_sync_partial',
              calc_version: null,
              stale_requires_rebuild: true,
              payment_detail: row
            }).slice(0, 12000)
          ))
          const changedIds = chunk.map(row => cleanText(row.order_sn))
          await env.DB.batch([
            prepareFinanceDirtyMarkForOrderIds(env, changedIds),
            ...sourceStatements,
            prepareFinanceDirtyMarkForOrderIds(env, changedIds)
          ])
          saved += chunk.length
        }
      }
    }
    shopeeEscrowResult = await syncShopeeEscrowFeeDetails(env, options)
    saved += Number(shopeeEscrowResult.saved_fee_details || 0)
    warnings.push(...(shopeeEscrowResult.warnings || []))
  }

  if (shouldSyncLazada) {
    // Lazada Finance không ghi trực tiếp order_analytics tại đây; adapter lưu vào order_fee_details,
    // sau đó rebuild sẽ lấy settlement thật để giữ một core tài chính dùng chung cho mọi màn hình.
    lazadaResult = await syncLazadaFinanceTransactions(env, {
      shop: options.shop,
      shopLimit: options.shopLimit || options.shop_limit || 100,
      date_from: options.from,
      date_to: options.to,
      page_size: options.page_size || 100,
      max_pages: options.max_pages || options.maxPages || 1
    })
    saved += Number(lazadaResult.saved_fee_details || 0)
    warnings.push(...(lazadaResult.warnings || []).map(item => item.message || item.error || String(item)))
  }

  return {
    status: 'ok',
    mode: 'sync_marketplace_finance_to_order_analytics',
    endpoint: {
      shopee: shouldSyncShopee ? '/api/v2/payment/get_income_detail' : '',
      lazada: shouldSyncLazada ? '/finance/transaction/details/get' : ''
    },
    saved,
    total_rows: shopeeResults.reduce((sum, item) => sum + Number(item.total_rows || 0), 0) + Number(lazadaResult?.fetched_transactions || 0),
    statuses,
    warnings,
    shopee: {
      shop_count: shopeeResults.reduce((sum, item) => sum + Number(item.shop_count || 0), 0),
      ok_count: shopeeResults.reduce((sum, item) => sum + Number(item.ok_count || 0), 0),
      total_rows: shopeeResults.reduce((sum, item) => sum + Number(item.total_rows || 0), 0),
      results: shopeeResults,
      escrow_sync: shopeeEscrowResult
    },
    lazada: lazadaResult
  }
}

// C4: cap on the orders load. The single source of truth for the cap:
// the SQL below and the truncation check in rebuildOrderAnalytics
// both use this constant, so they cannot drift apart.
const ORDER_ANALYTICS_ORDER_LIMIT = 3000

async function loadOrdersForAnalytics(env, options) {
  const filter = buildOrderWhere(options, 'o')
  const orders = await env.DB.prepare(`
    SELECT
      o.order_id,
      LOWER(COALESCE(o.platform, '')) AS platform,
      COALESCE(o.shop, '') AS shop,
      COALESCE(o.order_type, '') AS order_type,
      substr(COALESCE(o.order_date, ''), 1, 10) AS order_date,
      CAST(strftime('%H', COALESCE(NULLIF(o.order_date, ''), o.created_at)) AS INTEGER) AS order_hour,
      COALESCE(o.customer_name, '') AS customer_name,
      COALESCE(o.oms_status, '') AS oms_status,
      COALESCE(o.shipping_status, '') AS shipping_status,
      COALESCE(o.revenue, 0) AS revenue,
      COALESCE(o.raw_revenue, 0) AS raw_revenue,
      COALESCE(o.cost_real, 0) AS cost_real,
      COALESCE(o.cost_invoice, 0) AS cost_invoice,
      COALESCE(o.fee, 0) AS fee,
      COALESCE(o.fee_platform, 0) AS fee_platform,
      COALESCE(o.fee_payment, 0) AS fee_payment,
      COALESCE(o.fee_affiliate, 0) AS fee_affiliate,
      COALESCE(o.fee_ads, 0) AS fee_ads,
      COALESCE(o.fee_piship, 0) AS fee_piship,
      COALESCE(o.fee_service, 0) AS fee_service,
      COALESCE(o.fee_packaging, 0) AS fee_packaging,
      COALESCE(o.fee_operation, 0) AS fee_operation,
      COALESCE(o.fee_labor, 0) AS fee_labor,
      COALESCE(f.total_fees, 0) AS real_total_fees,
      f.settlement AS settlement,
      COALESCE(f.source, '') AS fee_source,
      COALESCE(f.raw_data, '') AS fee_raw_data,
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
      CASE WHEN f.order_id IS NOT NULL THEN 1 ELSE 0 END AS has_fee_detail,
      COALESCE(a.actual_income, 0) AS existing_actual_income,
      COALESCE(a.actual_income_source, '') AS existing_actual_income_source,
      COALESCE(a.income_status, '') AS income_status,
      COALESCE(a.income_synced_at, '') AS income_synced_at
    FROM orders_v2 o
    LEFT JOIN order_fee_details f ON f.order_id = o.order_id
    LEFT JOIN order_analytics a ON a.order_sn = o.order_id
    ${filter.where}
    ORDER BY date(o.order_date) DESC, o.order_id DESC
    LIMIT ${ORDER_ANALYTICS_ORDER_LIMIT}
  `).bind(...filter.params).all()
  return orders.results || []
}

async function pruneStaleOrderAnalyticsRows(env, options) {
  const filter = buildAnalyticsWhere(options, 'a')
  // Rebuild theo kỳ phải dọn row cũ không còn là đơn hợp lệ, nếu không snapshot cũ vẫn lẫn vào Finance Core.
  const markStaleScopes = prepareFinanceDirtyMarkForStaleOrders(env, filter)
  const deleteStatement = env.DB.prepare(`
    DELETE FROM order_analytics
    WHERE order_sn IN (
      SELECT a.order_sn
      FROM order_analytics a
      LEFT JOIN orders_v2 o ON o.order_id = a.order_sn
      ${filter.where}
        AND (o.order_id IS NULL OR COALESCE(o.order_type, '') != 'normal')
    )
  `).bind(...filter.params)
  const results = await env.DB.batch([markStaleScopes, deleteStatement])
  const deleted = results?.[1]
  return Number(deleted?.meta?.changes ?? deleted?.changes ?? 0) || 0
}

async function loadOrderItems(env, options) {
  const filter = buildOrderWhere(options, 'o')
  const rows = await env.DB.prepare(`
    SELECT
      oi.order_id,
      COALESCE(oi.sku, '') AS sku,
      COALESCE(oi.product_name, '') AS product_name,
      COALESCE(oi.qty, 0) AS qty,
      COALESCE(oi.revenue_line, 0) AS revenue_line,
      COALESCE(oi.cost_real, 0) AS cost_real,
      COALESCE(oi.cost_invoice, 0) AS cost_invoice,
      LOWER(COALESCE(o.platform, '')) AS platform,
      COALESCE(o.shop, '') AS shop,
      substr(COALESCE(o.order_date, ''), 1, 10) AS order_date,
      CAST(strftime('%H', COALESCE(NULLIF(o.order_date, ''), o.created_at)) AS INTEGER) AS order_hour
    FROM order_items oi
    JOIN orders_v2 o ON o.order_id = oi.order_id
    ${filter.where}
  `).bind(...filter.params).all()
  return rows.results || []
}

async function loadReturns(env, orders = []) {
  // C2: the rebuild only ever looks up window orders (returnsMap.get by
  // platform|orderId for loaded orders), so scope the ledger read to the
  // loaded (platform, order_id) pairs instead of scanning full history.
  // Pairs use exactly the lookup key's components (lowercased platform,
  // cleaned order_id), so the scoped map contains precisely the entries
  // the rebuild can look up, no more and no fewer.
  const seen = new Set()
  const orderPairs = []
  for (const order of orders) {
    const platform = cleanText(order.platform).toLowerCase()
    const orderId = cleanText(order.order_id)
    if (!platform || !orderId) continue
    const key = `${platform}|${orderId}`
    if (seen.has(key)) continue
    seen.add(key)
    orderPairs.push([platform, orderId])
  }
  return loadReturnReverseOrderMap(env, { orderPairs })
}

async function countOrdersForAnalytics(env, options) {
  const filter = buildOrderWhere(options, 'o')
  const row = await env.DB.prepare(`
    SELECT COUNT(*) AS total
    FROM orders_v2 o
    ${filter.where}
  `).bind(...filter.params).first()
  return Number(row?.total || 0)
}

export async function rebuildOrderAnalytics(env, options = {}) {
  await ensureSourceTables(env)
  await ensureOrderFinanceCoreTables(env)
  // Snapshot fee-pending generations BEFORE reading the source fee rows.
  // A newer concurrent fee write cannot be cleared by an older rebuild.
  const observedFeePending = await readFinanceFeePendingForRebuild(env, options)
  const warnings = []
  let paymentSync = null
  if (options.sync_payment) {
    paymentSync = await syncOrderAnalyticsIncome(env, options)
    warnings.push(...(paymentSync.warnings || []))
  }

  const costSettings = await getCostSettings(env).catch(() => ({}))
  const orders = (await loadOrdersForAnalytics(env, options)).map(order => {
    const phase1 = buildOrderFeePhase1Snapshot(order, costSettings)
    return {
      ...order,
      gross_revenue: phase1.gross_revenue,
      product_revenue_after_shop_discount: phase1.product_revenue_after_shop_discount,
      buyer_shipping_paid: phase1.buyer_shipping_paid,
      buyer_total_paid: phase1.buyer_total_paid,
      platform_voucher_total: phase1.platform_voucher_total,
      seller_cofunded_voucher_amount: phase1.seller_cofunded_voucher_amount,
      platform_funded_voucher_amount: phase1.platform_funded_voucher_amount,
      actual_income: phase1.actual_income,
      actual_income_settlement: phase1.actual_income_settlement,
      actual_income_available: phase1.actual_income_available,
      profit_basis: phase1.profit_basis,
      profit_status: phase1.profit_status,
      settlement_status: phase1.settlement_status,
      marketplace_fee_total: phase1.marketplace_fee_total,
      tax_total: phase1.tax_total,
      ads_fee_total: phase1.ads_fee_total,
      piship_fee: phase1.piship_fee,
      piship_fee_source: phase1.piship_fee_source,
      piship_fee_source_type: phase1.piship_fee_source_type,
      piship_fee_confidence: phase1.piship_fee_confidence,
      ops_cost_setting_total: phase1.ops_cost_setting_total
    }
  })
  // C4: the orders load above is capped at ORDER_ANALYTICS_ORDER_LIMIT.
  // Without a truncation signal, an overfull window silently reports
  // status 'ok' while its oldest orders are never processed (the same
  // newest-N rows every run: stable incompleteness, not transient lag).
  // When the cap binds, count the window with the same filter as the
  // load. The fee/analytics joins are 1:1 (both join keys are PRIMARY
  // KEYs), so joined rows == orders_v2 rows and the comparison is exact.
  // The count runs only when the cap binds, so the common path costs no
  // extra read. Keyset pagination was NOT chosen here: (order_date,
  // order_id) ties across platforms/shops make keyset boundaries unsafe
  // without a proven-unique tiebreaker, and orders_v2's schema is not
  // proven from worker-api source (created outside it).
  let truncated = false
  let totalOrdersInWindow = orders.length
  if (orders.length >= ORDER_ANALYTICS_ORDER_LIMIT) {
    totalOrdersInWindow = await countOrdersForAnalytics(env, options)
    truncated = totalOrdersInWindow > orders.length
  }
  if (truncated) {
    warnings.push(`rebuild_truncated_window: ${totalOrdersInWindow} orders in window, processed ${orders.length}`)
  }
  const items = await loadOrderItems(env, options)
  const returnsMap = await loadReturns(env, orders)
  const ads = await loadAdsSpend(env, options)

  const byOrder = new Map()
  const skuOrderCount = new Map()
  const shopDayOrders = new Map()
  const shopHourOrders = new Map()
  const eligibleOrders = new Set()
  const financeInfoMap = new Map()
  const returnInfoMap = new Map()

  for (const item of items) {
    const id = cleanText(item.order_id)
    if (!byOrder.has(id)) byOrder.set(id, [])
    byOrder.get(id).push(item)
  }

  for (const order of orders) {
    const orderId = cleanText(order.order_id)
    const orderItems = byOrder.get(orderId) || []
    const inferredReturn = buildZeroRevenueReturnFinance(order, orderItems)
    const financeInfo = { ...extractShopeeFinanceInfo(order), inferredReturn }
    const revenueBasis = computeOrderRevenueBasis(order, orderItems, financeInfo)
    const returnRow = returnsMap.get(`${cleanText(order.platform).toLowerCase()}|${orderId}`) || {}
    const returnInfo = buildReturnInfo(order, returnRow, financeInfo, revenueBasis)
    financeInfoMap.set(orderId, { ...financeInfo, revenueBasis })
    returnInfoMap.set(orderId, returnInfo)
    if (!isAdsCpoEligibleOrder(order, returnInfo)) continue
    eligibleOrders.add(orderId)
    const dayKey = mapKey(order.platform, order.shop, order.order_date)
    const hourKey = mapKey(order.platform, order.shop, order.order_date, String(Number(order.order_hour || 0)))
    shopDayOrders.set(dayKey, (shopDayOrders.get(dayKey) || 0) + 1)
    shopHourOrders.set(hourKey, (shopHourOrders.get(hourKey) || 0) + 1)
    const orderSkus = [...new Set(orderItems.map(item => normalizeSku(item.sku)).filter(Boolean))]
    for (const sku of orderSkus) {
      const key = mapKey(order.platform, order.shop, order.order_date, sku)
      skuOrderCount.set(key, (skuOrderCount.get(key) || 0) + 1)
    }
  }

  const maps = { ads, skuOrderCount, shopDayOrders, shopHourOrders, eligibleOrders }
  const rows = []
  for (const order of orders) {
    const orderId = cleanText(order.order_id)
    const orderItems = byOrder.get(orderId) || []
    const financeInfo = financeInfoMap.get(orderId) || {}
    const revenueBasis = round2(num(financeInfo.revenueBasis) || computeOrderRevenueBasis(order, orderItems, financeInfo))
    const actual = chooseActualIncome(order, revenueBasis, orderItems)
    const taxonomy = actual.taxonomy || financeInfo.taxonomy || {}
    const actualIncomeAmount = actual.amount === null || actual.amount === undefined ? null : round2(actual.amount)
    const estimatedIncomeAmount = actual.estimatedAmount === null || actual.estimatedAmount === undefined
      ? round2(taxonomy.estimated_income ?? taxonomy.profit_basis ?? taxonomy.actual_income ?? 0)
      : round2(actual.estimatedAmount)
    const profitIncomeAmount = actualIncomeAmount === null ? estimatedIncomeAmount : actualIncomeAmount
    const outputTaxonomy = {
      ...taxonomy,
      actual_income: actualIncomeAmount,
      actual_income_available: actualIncomeAmount !== null,
      estimated_income: actualIncomeAmount === null ? estimatedIncomeAmount : null
    }
    const returnInfo = returnInfoMap.get(orderId) || buildReturnInfo(order)
    // NEO: Đơn hoàn/trả toàn phần không còn doanh thu giữ lại nên không phân bổ thêm CPO ADS vào lãi ròng.
    const adsCost = returnInfo.isFullReturnRefund
      ? { amount: 0, method: 'return_refund_no_ads_allocation', basis: 'full_return_refund', denominator: 0, totalSpend: 0, components: [] }
      : (num(taxonomy.ads_fee_total) > 0
        ? { amount: round2(taxonomy.ads_fee_total), method: 'orders_v2_fee_ads_cost_setting', basis: 'cost_setting_per_order', denominator: 1, totalSpend: round2(taxonomy.ads_fee_total), components: [] }
        : allocateAdsForOrder(order, orderItems, maps))
    const rawCostOfGoods = round2(num(order.cost_real) || orderItems.reduce((sum, item) => sum + num(item.cost_real), 0))
    const costOfGoods = returnInfo.isFullReturnRefund ? 0 : rawCostOfGoods
    const refund = round2(returnInfo.refundAmount)
    const refundInNet = returnInfo.financeAlreadyNetOfRefund ? 0 : refund
    const pishipCost = returnInfo.isFullReturnRefund ? 0 : round2(taxonomy.piship_fee || 0)
    const opsCostSettingOther = returnInfo.isFullReturnRefund ? 0 : round2(taxonomy.ops_cost_setting_other || 0)
    const netProfit = round2(profitIncomeAmount - costOfGoods - adsCost.amount - pishipCost - opsCostSettingOther - refundInNet)
    const marginPct = profitIncomeAmount > 0 ? round2(netProfit / profitIncomeAmount * 100) : 0
    const lossTaxonomy = classifyOrderAnalyticsLoss({
      actualSource: actual.source,
      orderDate: order.order_date,
      profitIncomeAmount,
      costOfGoods,
      adsCost,
      refundInNet,
      netProfit
    })
    const warningParts = []
    if (netProfit < 0) warningParts.push('loss')
    if (actual.source === ESTIMATE_SOURCE) warningParts.push('payment_api_missing')
    if (actual.source === INFERRED_RETURN_SOURCE) warningParts.push('zero_revenue_return_inferred')
    if (refund > 0) warningParts.push('return_closed')
    if (returnInfo.refundFromFinance > 0) warningParts.push('finance_return_refund')
    if (returnInfo.isFullReturnRefund) warningParts.push('cogs_released_return_refund')
    rows.push({
      order_sn: orderId,
      platform: cleanText(order.platform),
      shop: cleanText(order.shop),
      order_date: cleanText(order.order_date),
      order_hour: Number(order.order_hour || 0),
      customer_name: cleanText(order.customer_name),
      oms_status: cleanText(order.oms_status),
      shipping_status: cleanText(order.shipping_status),
      revenue: revenueBasis,
      actual_income: actualIncomeAmount,
      actual_income_source: actual.source,
      income_status: cleanText(order.income_status),
      income_synced_at: cleanText(order.income_synced_at),
      platform_fees: round2(actual.platformFees),
      cost_of_goods: costOfGoods,
      ads_cost_allocated: adsCost.amount,
      ads_cpo: adsCost.amount,
      ads_cpo_basis: adsCost.basis || '',
      ads_cpo_denominator: Number(adsCost.denominator || 0),
      ads_cpo_total_spend: round2(adsCost.totalSpend || 0),
      ads_allocation_method: adsCost.method || 'no_real_ads_spend_for_order',
      refund_deduction: refund,
      refund_reason: cleanText(returnInfo.refundReason),
      return_status: cleanText(returnInfo.returnStatus),
      net_profit: netProfit,
      margin_pct: marginPct,
      sku_count: new Set(orderItems.map(item => normalizeSku(item.sku)).filter(Boolean)).size || orderItems.length,
      qty_total: round2(orderItems.reduce((sum, item) => sum + num(item.qty), 0)),
      warning: warningParts.join(','),
      loss_reason_code: lossTaxonomy.loss_reason_code,
      loss_reason_label_vi: lossTaxonomy.loss_reason_label_vi,
      loss_priority: lossTaxonomy.loss_priority,
      suggested_action_code: lossTaxonomy.suggested_action_code,
      suggested_action_label_vi: lossTaxonomy.suggested_action_label_vi,
      data_confidence: lossTaxonomy.data_confidence,
      ads_note_label_vi: lossTaxonomy.ads_note_label_vi,
      formula_display_json: JSON.stringify(lossTaxonomy.formula_display || {}).slice(0, 2000),
      source_json: JSON.stringify({
        source_marker: FINANCE_CORE_SOURCE_MARKER,
        calc_version: FINANCE_CORE_CALC_VERSION,
        revenue_formula: 'max(orders_v2.revenue,sum(order_items.revenue_line),marketplace_finance_revenue_basis)',
        profit_basis_formula: actual.source === ESTIMATE_SOURCE && taxonomy.profit_basis_source === 'tiktok_seller_center_detail.product_revenue_after_shop_discount'
          ? 'tiktok_product_after_shop_discount - marketplace_fees - tax - cost - ads - piship - ops_cost_setting'
          : actual.source === ESTIMATE_SOURCE
            ? 'gross_revenue - seller_cofunded_voucher - marketplace_fees - tax - cost - ads - piship - ops_cost_setting'
            : 'actual_income - cost - ads - piship - ops_cost_setting - refund_not_already_in_settlement',
        shop_discount_double_count_guard: 'shop_discount/seller_discount không thuộc platform_deductions khi gross_revenue đã là giá sau KM shop',
        taxonomy: outputTaxonomy,
        loss_taxonomy: lossTaxonomy,
        actual_income_source: actual.source,
        actual_income_available: actualIncomeAmount !== null,
        actual_income_value: actualIncomeAmount,
        estimated_income: estimatedIncomeAmount,
        profit_income_amount: profitIncomeAmount,
        revenue_basis: revenueBasis,
        finance_refund_amount: round2(returnInfo.refundFromFinance || 0),
        refund_in_net: refundInNet,
        payment_api_already_net_of_refund: Boolean(returnInfo.financeAlreadyNetOfRefund),
        ads_source: 'marketplace_ads_campaign_snapshots/marketplace_ads_hourly_snapshots',
        ads_allocation_method: adsCost.method || 'none',
        ads_cpo_basis: adsCost.basis || 'none',
        ads_cpo_denominator: Number(adsCost.denominator || 0),
        ads_cpo_total_spend: round2(adsCost.totalSpend || 0),
        ads_cpo_components: adsCost.components || [],
        returns_source: returnInfo.refundFromLedger > 0 && returnInfo.refundFromFinance > 0
          ? 'marketplace_return_reverse_ledger + shopee_payment_escrow'
          : returnInfo.refundFromLedger > 0
            ? 'marketplace_return_reverse_ledger closed'
            : returnInfo.refundFromFinance > 0
              ? 'shopee_payment_escrow_detail'
              : returnInfo.inferredReturn
                ? 'orders_v2_zero_revenue_return_fee'
              : 'none',
        items: orderItems.slice(0, 20).map(item => ({
          sku: item.sku,
          product_name: item.product_name,
          qty: item.qty,
          revenue_line: item.revenue_line,
          cost_real: item.cost_real
        }))
      }).slice(0, 12000)
    })
  }

  // Change-only save: an order whose computed analytics payload is
  // identical to the stored row is skipped instead of being upserted
  // again (the previous behavior rewrote the whole window every day).
  const ANALYTICS_COMPARE_FIELDS = ['platform', 'shop', 'order_date', 'order_hour', 'customer_name', 'oms_status', 'shipping_status', 'revenue', 'actual_income', 'actual_income_source', 'income_status', 'income_synced_at', 'platform_fees', 'cost_of_goods', 'ads_cost_allocated', 'ads_cpo', 'ads_cpo_basis', 'ads_cpo_denominator', 'ads_cpo_total_spend', 'ads_allocation_method', 'refund_deduction', 'refund_reason', 'return_status', 'net_profit', 'margin_pct', 'sku_count', 'qty_total', 'warning', 'loss_reason_code', 'loss_reason_label_vi', 'loss_priority', 'suggested_action_code', 'suggested_action_label_vi', 'data_confidence', 'ads_note_label_vi', 'formula_display_json', 'source_json']
  const normAnalyticsValue = (value) => {
    if (value === null || value === undefined) return ''
    if (typeof value === 'number') return String(Math.round((value + Number.EPSILON) * 100) / 100)
    return String(value)
  }
  const analyticsFingerprint = (row) => ANALYTICS_COMPARE_FIELDS.map(field => normAnalyticsValue(row?.[field])).join('|')
  const existingAnalytics = new Map()
  const CHUNK_SIZE = 100
  for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
    const ids = rows.slice(i, i + CHUNK_SIZE).map(row => row.order_sn).filter(Boolean)
    if (!ids.length) continue
    const found = await env.DB.prepare(`SELECT order_sn, ${ANALYTICS_COMPARE_FIELDS.join(', ')} FROM order_analytics WHERE order_sn IN (${ids.map(() => '?').join(',')})`).bind(...ids).all()
    for (const foundRow of found.results || []) existingAnalytics.set(foundRow.order_sn, foundRow)
  }
  const rowsToSave = rows.filter(row => {
    const existing = existingAnalytics.get(row.order_sn)
    return !existing || analyticsFingerprint(existing) !== analyticsFingerprint(row)
  })
  const skippedUnchanged = rows.length - rowsToSave.length

  let saved = 0
  for (let i = 0; i < rowsToSave.length; i += 40) {
    const chunk = rowsToSave.slice(i, i + 40)
    const sourceStatements = chunk.map(row => env.DB.prepare(`
      INSERT INTO order_analytics (
        order_sn, platform, shop, order_date, order_hour, customer_name,
        oms_status, shipping_status, revenue, actual_income, actual_income_source,
        income_status, income_synced_at, platform_fees, cost_of_goods,
        ads_cost_allocated, ads_cpo, ads_cpo_basis, ads_cpo_denominator,
        ads_cpo_total_spend, ads_allocation_method, refund_deduction,
        refund_reason, return_status, net_profit, margin_pct, sku_count,
        qty_total, warning, loss_reason_code, loss_reason_label_vi, loss_priority,
        suggested_action_code, suggested_action_label_vi, data_confidence,
        ads_note_label_vi, formula_display_json, source_json, computed_at
      )
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,datetime('now', '+7 hours'))
      ON CONFLICT(order_sn) DO UPDATE SET
        platform = excluded.platform,
        shop = excluded.shop,
        order_date = excluded.order_date,
        order_hour = excluded.order_hour,
        customer_name = excluded.customer_name,
        oms_status = excluded.oms_status,
        shipping_status = excluded.shipping_status,
        revenue = excluded.revenue,
        actual_income = excluded.actual_income,
        actual_income_source = excluded.actual_income_source,
        income_status = excluded.income_status,
        income_synced_at = excluded.income_synced_at,
        platform_fees = excluded.platform_fees,
        cost_of_goods = excluded.cost_of_goods,
        ads_cost_allocated = excluded.ads_cost_allocated,
        ads_cpo = excluded.ads_cpo,
        ads_cpo_basis = excluded.ads_cpo_basis,
        ads_cpo_denominator = excluded.ads_cpo_denominator,
        ads_cpo_total_spend = excluded.ads_cpo_total_spend,
        ads_allocation_method = excluded.ads_allocation_method,
        refund_deduction = excluded.refund_deduction,
        refund_reason = excluded.refund_reason,
        return_status = excluded.return_status,
        net_profit = excluded.net_profit,
        margin_pct = excluded.margin_pct,
        sku_count = excluded.sku_count,
        qty_total = excluded.qty_total,
        warning = excluded.warning,
        loss_reason_code = excluded.loss_reason_code,
        loss_reason_label_vi = excluded.loss_reason_label_vi,
        loss_priority = excluded.loss_priority,
        suggested_action_code = excluded.suggested_action_code,
        suggested_action_label_vi = excluded.suggested_action_label_vi,
        data_confidence = excluded.data_confidence,
        ads_note_label_vi = excluded.ads_note_label_vi,
        formula_display_json = excluded.formula_display_json,
        source_json = excluded.source_json,
        computed_at = excluded.computed_at
    `).bind(
      row.order_sn, row.platform, row.shop, row.order_date, row.order_hour,
      row.customer_name, row.oms_status, row.shipping_status, row.revenue,
      row.actual_income, row.actual_income_source, row.income_status,
      row.income_synced_at, row.platform_fees, row.cost_of_goods,
      row.ads_cost_allocated, row.ads_cpo, row.ads_cpo_basis, row.ads_cpo_denominator,
      row.ads_cpo_total_spend, row.ads_allocation_method, row.refund_deduction,
      row.refund_reason, row.return_status, row.net_profit, row.margin_pct,
      row.sku_count, row.qty_total, row.warning, row.loss_reason_code,
      row.loss_reason_label_vi, row.loss_priority, row.suggested_action_code,
      row.suggested_action_label_vi, row.data_confidence, row.ads_note_label_vi,
      row.formula_display_json, row.source_json
    ))
    const changedIds = chunk.map(row => cleanText(row.order_sn))
    await env.DB.batch([
      prepareFinanceDirtyMarkForOrderIds(env, changedIds),
      ...sourceStatements,
      prepareFinanceDirtyMarkForOrderIds(env, changedIds)
    ])
    saved += chunk.length
  }

  const deletedStale = await pruneStaleOrderAnalyticsRows(env, options)

  let financeSnapshot = null
  try {
    financeSnapshot = await rebuildOrderFinanceDailySnapshots(env, options)
  } catch (error) {
    warnings.push(`order_finance_daily_snapshot_failed: ${error.message}`)
  }
  // A snapshot-only rebuild must never clear upstream fee-pending entries.
  // Only a COMPLETE analytics rebuild with a successful snapshot may ACK
  // the observed generations; CAS preserves a later fee write.
  const feePendingCleared = !truncated && financeSnapshot?.status === 'ok'
    ? (await clearFinanceFeePendingAfterRebuild(env, observedFeePending)).cleared
    : 0

  return {
    status: truncated ? 'incomplete' : 'ok',
    mode: 'rebuild_order_analytics',
    from: options.from,
    to: options.to,
    orders: rows.length,
    truncated,
    total_orders_in_window: totalOrdersInWindow,
    saved,
    skipped_unchanged: skippedUnchanged,
    deleted_stale: deletedStale,
    fee_pending_cleared: feePendingCleared,
    payment_sync: paymentSync ? {
      saved: paymentSync.saved,
      total_rows: paymentSync.total_rows,
      statuses: paymentSync.statuses
    } : null,
    finance_snapshot: financeSnapshot,
    real_ads_snapshots: {
      daily: ads.realDailySnapshots,
      hourly: ads.realHourlySnapshots,
      product_sku_days: ads.productDays.size
    },
    warnings
  }
}
