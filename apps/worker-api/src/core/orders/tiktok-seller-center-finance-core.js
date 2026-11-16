import { saveOrderTrackingCore } from '../logistics/tracking-core.js'
import { cleanText, ensureSourceTables, round2 } from './analytics-shared-core.js'
import { ensureOrderFinanceCoreTables, prepareFinanceFeePendingForRow } from './finance-core.js'
import { mapMarketplaceOrderStatus } from './status-core.js'
import {
  TIKTOK_SELLER_CENTER_DETAIL_SOURCE,
  TIKTOK_SELLER_CENTER_FINANCE_TRANSACTION_SOURCE,
  buildTiktokSellerCenterRawData,
  confirmedTiktokSellerIncomeFromRaw,
  extractTiktokOrderNoFromUrl,
  firstText,
  isInvalidTiktokCarrier,
  normalizeTiktokSellerCenterDetailPayload,
  normalizeVietnamDateTime,
  parseJsonSafe,
  promoteTiktokStatusFromTracking
} from './tiktok-seller-center-finance-payload-core.js'
import {
  guardMarketplaceWorkflowRollback,
  mutateOrderWorkflowState,
  preserveMarketplaceWorkflowProgress
} from './status-mutation-core.js'
import { duplicateJobReference, findActiveDuplicateJob } from './job-queue-core.js'

export {
  TIKTOK_SELLER_CENTER_DETAIL_SOURCE,
  TIKTOK_SELLER_CENTER_FINANCE_TRANSACTION_SOURCE,
  buildTiktokSellerCenterRawData,
  extractTiktokOrderNoFromUrl,
  normalizeTiktokSellerCenterDetailPayload
} from './tiktok-seller-center-finance-payload-core.js'

export const TIKTOK_SELLER_CENTER_DETAIL_JOB = 'tiktok_seller_detail_finance'

function hasPositive(value) {
  return Number(value || 0) > 0
}

async function addColumnIfMissing(env, table, column, definition) {
  try {
    await env.DB.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`).run()
  } catch (error) {
    const message = String(error?.message || '').toLowerCase()
    if (!message.includes('duplicate column') && !message.includes('already exists')) throw error
  }
}

async function ensureTiktokSellerDetailOrderColumns(env) {
  const columns = [
    ['customer_phone', "TEXT DEFAULT ''"],
    ['seller_center_detail_url', "TEXT DEFAULT ''"],
    ['detail_url_source', "TEXT DEFAULT ''"],
    ['detail_url_verified_at', "TEXT DEFAULT ''"],
    ['last_status_sync_at', "TEXT DEFAULT ''"],
    ['last_status_sync_status', "TEXT DEFAULT ''"],
    ['last_status_sync_error', "TEXT DEFAULT ''"],
    ['status_source', "TEXT DEFAULT ''"],
    ['status_changed_at', "TEXT DEFAULT ''"],
    ['status_touched_24h', 'INTEGER DEFAULT 0'],
    ['status_changed_count', 'INTEGER DEFAULT 0'],
    ['next_retry_at', "TEXT DEFAULT ''"]
  ]
  for (const [column, definition] of columns) {
    await addColumnIfMissing(env, 'orders_v2', column, definition)
  }
}

async function maybeReplaceTiktokDetailItems(env, orderId, items = [], options = {}) {
  const rows = Array.isArray(items) ? items.filter(item => firstText(item.sku, item.product_name, item.name, item.title)) : []
  if (!rows.length) return { inserted_items: 0, skipped_items: 0 }
  if (options.replace_items === false) {
    return { inserted_items: 0, skipped_items: rows.length, reason: 'replace_items_disabled' }
  }
  await env.DB.prepare(`DELETE FROM order_items WHERE order_id = ?`).bind(orderId).run()
  const stmts = rows.slice(0, 80).map(item => env.DB.prepare(`
    INSERT INTO order_items (order_id, sku, variation_name, product_name, qty, revenue_line, cost_real, cost_invoice, image_url)
    VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?)
  `).bind(
    orderId,
    firstText(item.sku, item.variation_sku, item.model_sku),
    firstText(item.variation_name, item.variation, item.model_name, item.classification),
    firstText(item.product_name, item.name, item.title),
    Math.max(Number(item.qty || item.quantity || 1) || 1, 1),
    Number(item.revenue_line || item.line_total || item.total || item.price || 0) || 0,
    firstText(item.image_url, item.image)
  ))
  if (stmts.length) await env.DB.batch(stmts)
  return { inserted_items: stmts.length, skipped_items: 0 }
}

export async function ensureJobsTable(env) {
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT,
      shop_name TEXT,
      platform TEXT,
      month INTEGER,
      year INTEGER,
      status TEXT DEFAULT 'queued',
      scheduled_at TEXT,
      task_type TEXT,
      from_date TEXT,
      to_date TEXT,
      payload TEXT,
      file_url TEXT,
      log_text TEXT,
      created_at TEXT DEFAULT (datetime('now', '+7 hours')),
      started_at TEXT,
      completed_at TEXT
    )
  `).run()
  // D1 quota 2026-10-30 (R05 Track 1, B1): retention lane Q11 filters jobs
  // by created_at. Rollback: DROP INDEX IF EXISTS idx_jobs_created_at.
  await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_jobs_created_at ON jobs(created_at)`).run()
}

export async function listTiktokSellerCenterFinanceEligibleOrders(env, options = {}) {
  await ensureSourceTables(env)
  const requestedOrderIds = []
  for (const key of ['order_id', 'orderId', 'order_no', 'orderNo']) {
    const value = cleanText(options[key])
    if (value) requestedOrderIds.push(value)
  }
  if (Array.isArray(options.order_ids)) {
    requestedOrderIds.push(...options.order_ids.map(cleanText).filter(Boolean))
  }
  const uniqueRequested = [...new Set(requestedOrderIds)]
  const limit = Math.min(Math.max(Number(options.limit || 20) || 20, 1), 20)
  const scanLimit = uniqueRequested.length ? Math.max(uniqueRequested.length, limit) : Math.min(Math.max(limit * 8, 50), 200)
  const shop = cleanText(options.shop || options.shop_id).toLowerCase()
  const from = cleanText(options.from || options.from_date)
  const to = cleanText(options.to || options.to_date)
  const missingOnly = options.missing_only === true || options.missingOnly === true || options.missing_only === '1'
  const retryFailed = options.retry_failed === true || options.retryFailed === true || options.retry_failed === '1'
  const pendingSettlementOnly = options.pending_settlement_only === true || options.pendingSettlementOnly === true || options.pending_settlement_only === '1'
  const params = []
  const where = [`LOWER(COALESCE(o.platform, '')) = 'tiktok'`]
  if (uniqueRequested.length) {
    where.push(`o.order_id IN (${uniqueRequested.map(() => '?').join(',')})`)
    params.push(...uniqueRequested)
  }
  if (shop) {
    where.push(`LOWER(COALESCE(o.shop, '')) = ?`)
    params.push(shop)
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(from)) {
    where.push(`date(COALESCE(NULLIF(o.order_date, ''), NULLIF(o.source_updated_at, ''), NULLIF(o.oms_updated_at, ''))) >= date(?)`)
    params.push(from)
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(to)) {
    where.push(`date(COALESCE(NULLIF(o.order_date, ''), NULLIF(o.source_updated_at, ''), NULLIF(o.oms_updated_at, ''))) <= date(?)`)
    params.push(to)
  }
  const rows = await env.DB.prepare(`
    SELECT
      o.order_id,
      o.platform,
      o.shop,
      o.order_date,
      o.order_type,
      o.shipping_status,
      o.oms_status,
      o.source_mode,
      o.source_detail,
      o.source_updated_at,
      o.last_status_sync_at,
      o.last_status_sync_error,
      o.next_retry_at,
      f.source AS fee_source,
      f.raw_data AS fee_raw_data,
      f.updated_at AS fee_updated_at
    FROM orders_v2 o
    LEFT JOIN order_fee_details f ON f.order_id = o.order_id
    WHERE ${where.join(' AND ')}
    ORDER BY date(o.order_date) DESC, o.order_id DESC
    LIMIT ?
  `).bind(...params, scanLimit).all()

  const now = Date.now()
  const freshMs = Math.max(Number(options.fresh_minutes || options.freshMinutes || 180) || 180, 15) * 60 * 1000
  const force = options.force === true || options.force === '1'
  const eligible = []
  for (const row of rows.results || []) {
    const raw = parseJsonSafe(row.fee_raw_data)
    const detail = raw.tiktok_seller_center_detail || {}
    const feeSource = cleanText(row.fee_source)
    const updatedAt = Date.parse(cleanText(row.fee_updated_at).replace(' ', 'T'))
    const isFresh = Number.isFinite(updatedAt) && now - updatedAt < freshMs
    const actualConfirmed = detail.actual_income_available === true && cleanText(detail.finance_confidence) === 'confirmed'
    const missingCoreAmounts = !hasPositive(detail.gross_revenue)
      || !hasPositive(detail.product_revenue_after_shop_discount)
      || detail.buyer_shipping_paid === undefined
    const pendingSettlement = detail.actual_income_available !== true
      || ['pending_settlement', 'income_unavailable', 'estimated'].includes(cleanText(detail.settlement_status || detail.finance_confidence))
    const sourceMode = cleanText(row.source_mode).toLowerCase()
    const sourceNeedsBackfill = ['manual_reference', 'import_file_sync', 'browser_sync', ''].includes(sourceMode)
    const cancelled = ['cancel', 'cancelled'].includes(cleanText(row.order_type).toLowerCase())
      || ['CANCELLED'].includes(cleanText(row.oms_status).toUpperCase())
    const failedBefore = cleanText(row.last_status_sync_error)

    let reason = ''
    if (force || uniqueRequested.includes(cleanText(row.order_id))) reason = 'requested'
    else if (cancelled && actualConfirmed && isFresh) reason = ''
    else if (retryFailed && failedBefore) reason = 'retry_failed'
    else if (feeSource !== TIKTOK_SELLER_CENTER_DETAIL_SOURCE) reason = 'missing_tiktok_seller_center_detail'
    else if (missingCoreAmounts) reason = 'missing_revenue_components'
    else if (pendingSettlement && !isFresh) reason = 'pending_settlement_refresh'
    else if (sourceNeedsBackfill && pendingSettlement) reason = 'source_needs_seller_detail'

    if (!reason) continue
    if (missingOnly && !['missing_tiktok_seller_center_detail', 'missing_revenue_components'].includes(reason)) continue
    if (pendingSettlementOnly && !['pending_settlement_refresh', 'source_needs_seller_detail', 'retry_failed'].includes(reason)) continue
    eligible.push({
      order_id: cleanText(row.order_id),
      order_no: cleanText(row.order_id),
      platform: 'tiktok',
      shop: cleanText(row.shop),
      order_date: cleanText(row.order_date),
      detail_url: `https://seller-vn.tiktok.com/order/detail?order_no=${encodeURIComponent(cleanText(row.order_id))}&shop_region=VN`,
      reason,
      settlement_status: cleanText(detail.settlement_status) || 'unknown',
      finance_confidence: cleanText(detail.finance_confidence) || 'missing',
      fee_updated_at: cleanText(row.fee_updated_at)
    })
    if (eligible.length >= limit) break
  }

  return {
    status: 'ok',
    source: TIKTOK_SELLER_CENTER_DETAIL_SOURCE,
    scanned: rows.results?.length || 0,
    eligible_count: eligible.length,
    limit,
    orders: eligible
  }
}

export async function upsertTiktokSellerCenterFinanceDetail(env, payload = {}) {
  await ensureSourceTables(env)
  await ensureTiktokSellerDetailOrderColumns(env)
  const normalized = normalizeTiktokSellerCenterDetailPayload(payload)
  if (!normalized.ok) {
    return { status: 'error', ...normalized }
  }
  let order = await env.DB.prepare(`
    SELECT
      o.order_id,
      o.platform,
      o.shop,
      o.order_date,
      o.oms_status,
      o.shipping_status,
      o.shipping_carrier,
      f.raw_data AS existing_fee_raw_data,
      f.settlement AS existing_settlement,
      f.platform AS existing_fee_platform,
      f.shop AS existing_fee_shop,
      f.fee_affiliate AS existing_fee_affiliate,
      f.fee_ads AS existing_fee_ads,
      date(o.order_date) AS fee_snapshot_date
    FROM orders_v2 o
    LEFT JOIN order_fee_details f ON f.order_id = o.order_id
    WHERE o.order_id = ?
  `).bind(normalized.order_no).first()
  if (!order) {
    const mappedForNewOrderBase = normalized.raw_platform_status
      ? mapMarketplaceOrderStatus('tiktok', normalized.raw_platform_status, {
          tracking: normalized.tracking_number,
          logisticsStatus: normalized.display_status
        })
      : { oms: 'PENDING', shipping: 'LOGISTICS_REQUEST_CREATED', type: '' }
    const mappedForNewOrder = promoteTiktokStatusFromTracking(mappedForNewOrderBase, normalized)
    // Never substitute sync/parse time for an unknown original order date.
    if (!cleanText(normalized.shop) || !cleanText(normalized.order_created_at)) {
      return { status: 'error', error: 'finance_fee_scope_unresolved', order_no: normalized.order_no }
    }
    const orderDate = normalizeVietnamDateTime(normalized.order_created_at)
    if (!/^\d{4}-\d{2}-\d{2}/.test(orderDate)) {
      return { status: 'error', error: 'finance_fee_scope_unresolved', order_no: normalized.order_no }
    }
    await env.DB.prepare(`
      INSERT INTO orders_v2
        (order_id, platform, shop, order_date, order_type, revenue, raw_revenue, cost_invoice, cost_real, fee, profit_invoice, profit_real, tax_flat, tax_income, fee_platform, fee_payment, fee_affiliate, fee_ads, fee_piship, fee_service, fee_packaging, fee_operation, fee_labor, cancel_reason, return_fee, shipped, discount_shop, discount_shopee, discount_combo, shipping_return_fee, shipping_status, shipping_carrier, tracking_number, customer_name, buyer_id, buyer_username, oms_status, source_mode, source_detail, source_updated_at)
      VALUES (?, 'tiktok', ?, ?, ?, ?, ?, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, '', 0, 0, ?, ?, 0, 0, ?, ?, ?, ?, '', '', ?, 'browser_sync', ?, datetime('now', '+7 hours'))
    `).bind(
      normalized.order_no,
      normalized.shop || '0909128999',
      orderDate,
      cleanText(mappedForNewOrder.type),
      normalized.gross_revenue || normalized.product_revenue_after_shop_discount || 0,
      normalized.product_original_amount || normalized.product_revenue_after_shop_discount || normalized.gross_revenue || 0,
      normalized.seller_item_discount || 0,
      normalized.platform_item_discount || 0,
      cleanText(mappedForNewOrder.shipping),
      normalized.shipping_carrier,
      normalized.tracking_number,
      normalized.customer_name,
      cleanText(mappedForNewOrder.oms),
      TIKTOK_SELLER_CENTER_DETAIL_SOURCE
    ).run()
    order = await env.DB.prepare(`
      SELECT
        o.order_id,
        o.platform,
        o.shop,
        o.order_date,
        o.oms_status,
        o.shipping_status,
        o.shipping_carrier,
        f.raw_data AS existing_fee_raw_data,
        f.settlement AS existing_settlement,
        f.platform AS existing_fee_platform,
        f.shop AS existing_fee_shop,
        f.fee_affiliate AS existing_fee_affiliate,
        f.fee_ads AS existing_fee_ads,
        date(o.order_date) AS fee_snapshot_date
      FROM orders_v2 o
      LEFT JOIN order_fee_details f ON f.order_id = o.order_id
      WHERE o.order_id = ?
    `).bind(normalized.order_no).first()
  }
  if (!order) {
    return { status: 'error', error: 'order_not_found_after_insert', order_no: normalized.order_no }
  }
  if (cleanText(order.platform).toLowerCase() !== 'tiktok') {
    return { status: 'error', error: 'not_tiktok_order', order_no: normalized.order_no, platform: cleanText(order.platform) }
  }
  if (!cleanText(order.shop) || (normalized.shop && cleanText(normalized.shop) !== cleanText(order.shop))) {
    return { status: 'error', error: 'order_shop_mismatch', order_no: normalized.order_no }
  }
  if (!cleanText(order.fee_snapshot_date)) {
    return { status: 'error', error: 'finance_fee_scope_unresolved', order_no: normalized.order_no }
  }

  const pendingFinanceTransaction = normalized.actual_income_available !== true
    && normalized.settlement_total !== null
    && normalized.settlement_total !== undefined
    && cleanText(normalized.finance_source) === TIKTOK_SELLER_CENTER_FINANCE_TRANSACTION_SOURCE
  // Finance transaction "Sẽ quyết toán" là nguồn mới hơn order detail, không được giữ SFR cũ như actual_income.
  const previousConfirmedIncome = !normalized.actual_income_available && !pendingFinanceTransaction
    ? confirmedTiktokSellerIncomeFromRaw(order.existing_fee_raw_data, order.existing_settlement)
    : null
  const finalDetail = previousConfirmedIncome !== null
    ? {
        ...normalized,
        actual_income: previousConfirmedIncome,
        actual_income_available: true,
        settlement_status: 'confirmed',
        finance_confidence: 'confirmed',
        preserved_confirmed_actual_income: true
      }
    : normalized
  const rawData = buildTiktokSellerCenterRawData(finalDetail)
  const settlement = finalDetail.actual_income_available ? finalDetail.actual_income : null
  const feeCommission = Math.abs(finalDetail.commission_fee || 0)
  const feePayment = Math.abs(finalDetail.transaction_fee || 0)
  const feeHandling = Math.abs(finalDetail.handling_fee || 0)
  const feeShipping = Math.abs(finalDetail.seller_shipping_fee || 0)
  const feeService = Math.abs(finalDetail.sfr_service_fee || 0)
  const feePiship = 0
  const taxVat = Math.abs(finalDetail.tax_vat || 0)
  const taxPit = Math.abs(finalDetail.tax_pit || 0)
  const totalFees = round2(feeCommission + feePayment + feeService + feeHandling + feeShipping + taxVat + taxPit)
  const mappedBase = finalDetail.raw_platform_status
    ? mapMarketplaceOrderStatus('tiktok', finalDetail.raw_platform_status, {
        tracking: finalDetail.tracking_number,
        logisticsStatus: finalDetail.display_status
      })
    : { oms: cleanText(order.oms_status), shipping: cleanText(order.shipping_status), type: '' }
  const mapped = promoteTiktokStatusFromTracking(mappedBase, finalDetail)
  const unknownStatus = cleanText(mapped.reason).includes('Raw status chưa có') || cleanText(mapped.shipping).toUpperCase() === 'UNKNOWN'
  const requestedWorkflow = preserveMarketplaceWorkflowProgress(order, {
    oms_status: mapped.oms,
    shipping_status: mapped.shipping,
    order_type: mapped.type
  })
  const workflowMutationRaw = await mutateOrderWorkflowState(env, {
    orderId: finalDetail.order_no,
    source: TIKTOK_SELLER_CENTER_DETAIL_SOURCE,
    reason: 'seller_center_detail_sync',
    requested: {
      oms_status: requestedWorkflow.oms_status,
      shipping_status: requestedWorkflow.shipping_status
    },
    guard: ({ row, next }) => guardMarketplaceWorkflowRollback(row, next),
    metadata: {
      raw_platform_status: finalDetail.raw_platform_status,
      display_status: finalDetail.display_status,
      detail_url: finalDetail.detail_url,
      finance_transaction_url: finalDetail.finance_transaction_url
    }
  })
  const workflowMutation = !workflowMutationRaw.ok && cleanText(workflowMutationRaw.error) === 'order_not_found'
    ? {
        ok: true,
        status: 'preloaded_order_fallback',
        reason: 'order_not_found_after_preload',
        before: {
          oms_status: cleanText(order.oms_status),
          shipping_status: cleanText(order.shipping_status)
        },
        after: {
          oms_status: cleanText(order.oms_status),
          shipping_status: cleanText(order.shipping_status)
        }
      }
    : workflowMutationRaw
  if (!workflowMutation.ok && workflowMutation.status !== 'blocked') {
    return { status: 'error', error: 'workflow_mutation_failed', order_no: finalDetail.order_no, detail_error: workflowMutation.error || workflowMutation.reason || workflowMutation.status }
  }
  const effectiveWorkflow = workflowMutation.after || workflowMutation.before || {
    oms_status: cleanText(order.oms_status),
    shipping_status: cleanText(order.shipping_status)
  }
  const statusChanged = workflowMutation.status === 'applied'
  const workflowBlockedReason = workflowMutation.status === 'blocked' ? cleanText(workflowMutation.reason) : ''
  const clearInvalidCarrier = !finalDetail.shipping_carrier && isInvalidTiktokCarrier(order.shipping_carrier)
  await ensureOrderFinanceCoreTables(env)
  const hasExistingFee = !!cleanText(order.existing_fee_platform)
  // Preserve fee fields not populated by TikTok Seller Center on update.
  const feeRow = {
    order_id: finalDetail.order_no, platform: 'tiktok', shop: cleanText(order.shop),
    source: cleanText(finalDetail.finance_source) || TIKTOK_SELLER_CENTER_DETAIL_SOURCE,
    fee_commission: feeCommission, fee_payment: feePayment, fee_service: feeService,
    fee_affiliate: hasExistingFee ? order.existing_fee_affiliate : 0,
    fee_piship: feePiship, fee_handling: feeHandling,
    fee_ads: hasExistingFee ? order.existing_fee_ads : 0,
    fee_shipping: feeShipping, tax_vat: taxVat, tax_pit: taxPit,
    total_fees: totalFees, settlement, raw_data: JSON.stringify(rawData)
  }
  if (hasExistingFee && (cleanText(order.existing_fee_platform).toLowerCase() !== 'tiktok' ||
      cleanText(order.existing_fee_shop) !== feeRow.shop)) throw new Error('ORDER_ID_OWNER_CONFLICT')
  const feeStatement = env.DB.prepare(`
    INSERT INTO order_fee_details (
      order_id, platform, shop, source,
      fee_commission, fee_payment, fee_service, fee_affiliate, fee_piship, fee_handling,
      fee_ads, fee_shipping, tax_vat, tax_pit, total_fees, settlement, raw_data, updated_at
    )
    SELECT ?, 'tiktok', ?, ?, ?, ?, ?, 0, ?, ?, 0, ?, ?, ?, ?, ?, ?, datetime('now', '+7 hours')
    FROM orders_v2 o
    WHERE o.order_id = ? AND LOWER(o.platform) = 'tiktok'
      AND o.shop = ? AND date(o.order_date) IS NOT NULL
    ON CONFLICT(order_id) DO UPDATE SET
      platform = 'tiktok',
      shop = excluded.shop,
      source = excluded.source,
      fee_commission = excluded.fee_commission,
      fee_payment = excluded.fee_payment,
      fee_service = excluded.fee_service,
      fee_piship = excluded.fee_piship,
      fee_handling = excluded.fee_handling,
      fee_shipping = excluded.fee_shipping,
      tax_vat = excluded.tax_vat,
      tax_pit = excluded.tax_pit,
      total_fees = excluded.total_fees,
      settlement = excluded.settlement,
      raw_data = excluded.raw_data,
      updated_at = excluded.updated_at
    WHERE order_fee_details.platform IS excluded.platform
      AND order_fee_details.shop IS excluded.shop
      AND (order_fee_details.source IS NOT excluded.source
        OR order_fee_details.fee_commission IS NOT excluded.fee_commission
        OR order_fee_details.fee_payment IS NOT excluded.fee_payment
        OR order_fee_details.fee_service IS NOT excluded.fee_service
        OR order_fee_details.fee_piship IS NOT excluded.fee_piship
        OR order_fee_details.fee_handling IS NOT excluded.fee_handling
        OR order_fee_details.fee_shipping IS NOT excluded.fee_shipping
        OR order_fee_details.tax_vat IS NOT excluded.tax_vat
        OR order_fee_details.tax_pit IS NOT excluded.tax_pit
        OR order_fee_details.total_fees IS NOT excluded.total_fees
        OR order_fee_details.settlement IS NOT excluded.settlement
        OR order_fee_details.raw_data IS NOT excluded.raw_data)
  `).bind(
    normalized.order_no,
    cleanText(order.shop),
    cleanText(finalDetail.finance_source) || TIKTOK_SELLER_CENTER_DETAIL_SOURCE,
    feeCommission,
    feePayment,
    feeService,
    feePiship,
    feeHandling,
    feeShipping,
    taxVat,
    taxPit,
    totalFees,
    settlement,
    feeRow.raw_data,
    feeRow.order_id,
    feeRow.shop
  )
  // Marker and fee UPSERT share the same D1 transaction; a fee failure rolls both back.
  const feeBatch = await env.DB.batch([prepareFinanceFeePendingForRow(env, feeRow), feeStatement])
  if (!Array.isArray(feeBatch) || feeBatch.length !== 2 ||
      feeBatch.some(result => result?.success !== true)) throw new Error('FINANCE_SELLER_FEE_BATCH_INVALID')
  if (Number(feeBatch[1]?.meta?.changes) === 0) {
    const owner = await env.DB.prepare('SELECT platform, shop FROM order_fee_details WHERE order_id = ?')
      .bind(feeRow.order_id).first()
    if (!owner || cleanText(owner.platform).toLowerCase() !== 'tiktok' ||
        cleanText(owner.shop) !== feeRow.shop) throw new Error('ORDER_ID_OWNER_CONFLICT')
  }

  await env.DB.prepare(`
    UPDATE orders_v2
    SET
      shipping_carrier = CASE WHEN ? != '' THEN ? WHEN ? THEN '' ELSE shipping_carrier END,
      tracking_number = CASE WHEN ? != '' THEN ? ELSE tracking_number END,
      revenue = CASE WHEN ? > 0 THEN ? ELSE revenue END,
      raw_revenue = CASE WHEN ? > 0 THEN ? ELSE raw_revenue END,
      discount_shop = ?,
      discount_shopee = ?,
      seller_center_detail_url = ?,
      detail_url_source = ?,
      detail_url_verified_at = datetime('now', '+7 hours'),
      last_status_sync_at = datetime('now', '+7 hours'),
      last_status_sync_status = ?,
      last_status_sync_error = ?,
      status_source = ?,
      status_changed_at = CASE WHEN ? THEN datetime('now', '+7 hours') ELSE status_changed_at END,
      status_touched_24h = 1,
      status_changed_count = COALESCE(status_changed_count, 0) + ?,
      next_retry_at = '',
      source_detail = ?,
      source_updated_at = datetime('now', '+7 hours')
    WHERE order_id = ?
  `).bind(
    finalDetail.shipping_carrier,
    finalDetail.shipping_carrier,
    clearInvalidCarrier ? 1 : 0,
    finalDetail.tracking_number,
    finalDetail.tracking_number,
    finalDetail.gross_revenue || 0,
    finalDetail.gross_revenue || 0,
    finalDetail.product_original_amount || 0,
    finalDetail.product_original_amount || 0,
    finalDetail.seller_item_discount || 0,
    finalDetail.platform_item_discount || 0,
    finalDetail.detail_url || `https://seller-vn.tiktok.com/order/detail?order_no=${encodeURIComponent(finalDetail.order_no)}&shop_region=VN`,
    finalDetail.finance_detail_source || TIKTOK_SELLER_CENTER_DETAIL_SOURCE,
    workflowBlockedReason ? 'workflow_blocked' : (unknownStatus ? 'unknown_status' : 'ok'),
    workflowBlockedReason || (unknownStatus ? 'status_parse_failed' : ''),
    TIKTOK_SELLER_CENTER_DETAIL_SOURCE,
    statusChanged ? 1 : 0,
    statusChanged ? 1 : 0,
    TIKTOK_SELLER_CENTER_DETAIL_SOURCE,
    finalDetail.order_no
  ).run()

  const items = await maybeReplaceTiktokDetailItems(env, finalDetail.order_no, finalDetail.items, {
    replace_items: payload.replace_items !== false && payload.replaceItems !== false
  })
  let trackingCore = null
  if ((finalDetail.tracking_events || []).length || finalDetail.tracking_number || finalDetail.shipping_carrier) {
    trackingCore = await saveOrderTrackingCore(env, {
      order_id: finalDetail.order_no,
      platform: 'tiktok',
      shop: cleanText(order.shop),
      tracking_number: finalDetail.tracking_number,
      logistics_provider: finalDetail.shipping_carrier,
      events: finalDetail.tracking_events || [],
      tracking_source: finalDetail.tracking_source || 'tiktok_seller_center_detail',
      raw_data: {
        finance_transaction_url: finalDetail.finance_transaction_url,
        order_detail_url: finalDetail.detail_url,
        customer_pii_status: finalDetail.customer_pii_status || 'platform_locked',
        customer_pii_source: finalDetail.customer_pii_source || 'tiktok_customer_privacy_locked'
      }
    })
  }

  return {
    status: workflowBlockedReason || unknownStatus ? 'partial_error' : 'ok',
    order_id: finalDetail.order_no,
    shop: cleanText(order.shop),
    order_date: cleanText(order.order_date),
    source: TIKTOK_SELLER_CENTER_DETAIL_SOURCE,
    raw_platform_status: finalDetail.raw_platform_status,
    oms_status: cleanText(effectiveWorkflow.oms_status),
    shipping_status: cleanText(effectiveWorkflow.shipping_status),
    status_changed: statusChanged,
    workflow_blocked_reason: workflowBlockedReason,
    tracking_number: finalDetail.tracking_number,
    logistics_provider: finalDetail.shipping_carrier,
    tracking_events_count: (finalDetail.tracking_events || []).length,
    customer_name_updated: false,
    customer_phone_updated: false,
    shipping_address_available: false,
    customer_pii_status: finalDetail.customer_pii_status || 'platform_locked',
    customer_pii_source: finalDetail.customer_pii_source || 'tiktok_customer_privacy_locked',
    ...items,
    tracking_core: trackingCore,
    gross_revenue: finalDetail.gross_revenue,
    buyer_total_paid: finalDetail.buyer_total_paid,
    product_revenue_after_shop_discount: finalDetail.product_revenue_after_shop_discount,
    buyer_shipping_paid: finalDetail.buyer_shipping_paid,
    actual_income: finalDetail.actual_income_available ? finalDetail.actual_income : null,
    settlement_total: finalDetail.settlement_total,
    estimated_income: finalDetail.estimated_income,
    estimated_fee_total: finalDetail.estimated_fee_total,
    marketplace_fee_total: round2(feeCommission + feePayment + feeHandling),
    tax_total: round2(taxVat + taxPit),
    seller_shipping_fee: feeShipping,
    sfr_service_fee: feeService,
    actual_income_available: finalDetail.actual_income_available,
    actual_income_preserved: previousConfirmedIncome !== null,
    settlement_status: finalDetail.settlement_status,
    finance_confidence: finalDetail.finance_confidence,
    finance_transaction_url: finalDetail.finance_transaction_url,
    finance_detail_source: finalDetail.finance_detail_source,
    profit_basis: finalDetail.actual_income_available ? finalDetail.actual_income : finalDetail.product_revenue_after_shop_discount,
    error: workflowBlockedReason || (unknownStatus ? 'status_parse_failed' : '')
  }
}

export async function queueTiktokSellerCenterFinanceJobs(env, orders = [], options = {}) {
  const rows = (orders || [])
    .map(order => ({
      order_id: cleanText(order.order_id || order.order_no || order.orderNo),
      shop: cleanText(order.shop || order.shop_name || order.user_name)
    }))
    .filter(row => row.order_id && row.shop)
  if (!rows.length) return { queued_jobs: 0, queued_orders: 0, jobs: [] }

  await ensureJobsTable(env)
  const grouped = new Map()
  for (const row of rows.slice(0, Math.min(Number(options.limit || 20) || 20, 20))) {
    if (!grouped.has(row.shop)) grouped.set(row.shop, [])
    grouped.get(row.shop).push(row.order_id)
  }

  const now = new Date()
  const jobs = []
  for (const [shop, orderIds] of grouped.entries()) {
    const payload = {
      task_type: TIKTOK_SELLER_CENTER_DETAIL_JOB,
      action_type: cleanText(options.action_type || options.actionType || 'sync_finance') || 'sync_finance',
      trigger: cleanText(options.trigger || 'manual'),
      scope: Array.isArray(options.scope) ? options.scope.map(cleanText).filter(Boolean) : [],
      order_ids: orderIds,
      limit: Math.min(orderIds.length, 20),
      source: TIKTOK_SELLER_CENTER_DETAIL_SOURCE
    }
    const duplicate = await findActiveDuplicateJob(env, {
      platform: 'tiktok',
      shop,
      taskType: TIKTOK_SELLER_CENTER_DETAIL_JOB,
      actionType: payload.action_type,
      payload
    })
    if (duplicate) {
      jobs.push({
        ...duplicateJobReference(duplicate, {
          platform: 'tiktok',
          shop,
          taskType: TIKTOK_SELLER_CENTER_DETAIL_JOB,
          actionType: payload.action_type
        }),
        order_ids: orderIds,
        queued_order_count: orderIds.length
      })
      continue
    }
    const result = await env.DB.prepare(`
      INSERT INTO jobs (user_id, shop_name, platform, month, year, status, scheduled_at, task_type, from_date, to_date, payload)
      VALUES ('admin', ?, 'tiktok', ?, ?, 'queued', NULL, ?, NULL, NULL, ?)
    `).bind(
      shop,
      now.getMonth() + 1,
      now.getFullYear(),
      TIKTOK_SELLER_CENTER_DETAIL_JOB,
      JSON.stringify(payload)
    ).run()
    jobs.push({
      id: result?.meta?.last_row_id || result?.lastRowId || null,
      shop,
      order_ids: orderIds,
      task_type: TIKTOK_SELLER_CENTER_DETAIL_JOB,
      action_type: payload.action_type,
      queued_order_count: orderIds.length
    })
  }
  const createdJobs = jobs.filter(job => !job.deduped)
  const duplicateJobs = jobs.filter(job => job.deduped)

  return {
    queued_jobs: createdJobs.length,
    queued_orders: createdJobs.reduce((sum, job) => sum + (Number(job.queued_order_count || 0) || 0), 0),
    duplicate_jobs: duplicateJobs.length,
    duplicate_orders: duplicateJobs.reduce((sum, job) => sum + (Number(job.queued_order_count || 0) || 0), 0),
    jobs
  }
}

export async function queueTiktokSellerCenterFinanceAfterImport(env, processedOrders = [], options = {}) {
  const tiktokOrderIds = [...new Set((processedOrders || [])
    .filter(order => cleanText(order.platform).toLowerCase() === 'tiktok')
    .map(order => cleanText(order.order_id))
    .filter(Boolean))]
  if (!tiktokOrderIds.length) return { eligible_count: 0, queued_jobs: 0, queued_orders: 0, orders: [] }

  const eligible = await listTiktokSellerCenterFinanceEligibleOrders(env, {
    order_ids: tiktokOrderIds,
    limit: Math.min(Number(options.limit || 20) || 20, 20),
    force: options.force
  })
  const queued = await queueTiktokSellerCenterFinanceJobs(env, eligible.orders, {
    trigger: options.trigger || 'after_order_import',
    limit: eligible.limit
  })
  return {
    ...eligible,
    ...queued,
    trigger: options.trigger || 'after_order_import'
  }
}
