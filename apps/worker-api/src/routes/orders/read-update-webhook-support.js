import { applyOrderFeePhase1ToOrderRow } from '../../core/orders/fee-phase1-core.js'
import { normalizeOrderListRowForCore } from '../../core/orders/read-core.js'
import { ensureOrderStatusAutomationColumns } from '../../core/orders/status-automation-core.js'
import { buildOrderTransportSummary, ensureOrderTransportColumns } from '../../core/orders/transport-core.js'
import { ensureExternalApiTables } from '../../core/external/schema-core.js'
import { externalOrderStatusWebhookPayload } from '../../core/external/order-core.js'
import { sendFacebookCrmWebhook } from '../../core/external/webhook-core.js'
import { mutateOrderWorkflowState, shouldPersistNormalizedOrderType } from '../../core/orders/status-mutation-core.js'
import { actualCarrierSql, ensureOrderFeeDetailsReadTable, feeRawNumberSql, loadOrderFeePhase1Context, normalizeCarrierFromRow } from './cost-resolution.js'
import { refreshInventoryMovementsForOrders } from './export-cost-stock.js'
import { cleanOrderText, normalizeImportedWorkflowStatus, normalizeOmsStatusPair, normalizePlatform, orderTypeFromWorkflowStatus, keepHigherPendingProgress } from './status-workflow.js'
import { buildOrdersJsonHeaders, ordersErrorResponse, ordersRequestId } from './orders-route-shared.js'

export async function normalizeOrderWorkflowStatuses(request, env, cors) {
  const url = new URL(request.url)
  const dryRun = url.searchParams.get('dry_run') === '1'
  const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit') || '5000', 10) || 5000, 1), 20000)
  const orderId = cleanOrderText(url.searchParams.get('order_id'))
  const conds = ['1=1']
  const params = []
  if (orderId) {
    conds.push('order_id = ?')
    params.push(orderId)
  } else {
    conds.push(`(
      oms_status = 'PENDING'
      OR COALESCE(oms_status, '') NOT IN ('UNPAID', 'PENDING', 'SHIPPING', 'SHIPPED', 'COMPLETED', 'CANCELLED', 'RETURN')
      OR (oms_status = 'CANCELLED' AND COALESCE(order_type, '') != 'cancel')
      OR (oms_status = 'RETURN' AND COALESCE(order_type, '') != 'return')
      OR (shipping_status IN ('RETURN', 'RETURN_REFUND', 'RETURN_COMPLAINT', 'TO_RETURN', 'FAILED_DELIVERY', 'FAILED_DELIVERY_ATTEMPT', 'LOGISTICS_IN_RETURN', 'LOGISTICS_RETURNED_BY_SHIPPER', 'LOGISTICS_RETURN_PACKAGE_RECEIVED', 'LOGISTICS_LOST') AND COALESCE(order_type, '') != 'return')
      OR (shipping_status IN ('CANCELLED', 'CANCELLED_TRANSIT') AND COALESCE(order_type, '') != 'cancel')
      OR (oms_status = 'COMPLETED' AND COALESCE(shipping_status, '') != 'COMPLETED')
      OR (oms_status = 'CANCELLED' AND COALESCE(shipping_status, '') != 'CANCELLED')
      OR (oms_status = 'RETURN' AND COALESCE(shipping_status, '') NOT IN ('RETURN', 'RETURN_REFUND', 'RETURN_COMPLAINT', 'TO_RETURN', 'FAILED_DELIVERY', 'FAILED_DELIVERY_ATTEMPT', 'LOGISTICS_IN_RETURN', 'LOGISTICS_RETURNED_BY_SHIPPER', 'LOGISTICS_RETURN_PACKAGE_RECEIVED', 'LOGISTICS_LOST'))
      OR (oms_status IN ('SHIPPING', 'SHIPPED') AND COALESCE(shipping_status, '') NOT IN ('SHIPPED', 'TO_CONFIRM_RECEIVE'))
      OR shipping_status NOT IN (
        'UNPAID',
        'LOGISTICS_PENDING_ARRANGE',
        'LOGISTICS_REQUEST_CREATED',
        'LOGISTICS_PACKAGED',
        'ADVANCE_FULFILMENT',
        'IN_CANCEL',
        'SHIPPED',
        'TO_CONFIRM_RECEIVE',
        'COMPLETED',
        'CANCELLED',
        'RETURN',
        'RETURN_REFUND',
        'RETURN_COMPLAINT',
        'TO_RETURN',
        'LOGISTICS_IN_RETURN',
        'LOGISTICS_RETURNED_BY_SHIPPER',
        'LOGISTICS_RETURN_PACKAGE_RECEIVED',
        'LOGISTICS_LOST',
        'FAILED_DELIVERY',
        'FAILED_DELIVERY_ATTEMPT'
      )
    )`)
  }

  const { results } = await env.DB.prepare(`
    SELECT order_id, order_type, oms_status, shipping_status, tracking_number, shipping_carrier, cancel_reason
    FROM orders_v2
    WHERE ${conds.join(' AND ')}
    ORDER BY order_date DESC, order_id DESC
    LIMIT ?
  `).bind(...params, limit).all()

  const changes = []
  for (const row of results || []) {
    let next = normalizeImportedWorkflowStatus(row, row.shipping_status)
    next = keepHigherPendingProgress(row, next)
    const nextOrderType = orderTypeFromWorkflowStatus(next, row.order_type)
    const currentOms = cleanOrderText(row.oms_status) || 'PENDING'
    const currentShipping = cleanOrderText(row.shipping_status)
    const currentOrderType = cleanOrderText(row.order_type).toLowerCase()
    const orderTypeNeedsPersistence = shouldPersistNormalizedOrderType(row, nextOrderType)
    if (currentOms === next.oms && currentShipping === next.shipping && !orderTypeNeedsPersistence) continue
    changes.push({
      order_id: row.order_id,
      from: { oms_status: currentOms, shipping_status: currentShipping, order_type: currentOrderType },
      to: { oms_status: next.oms, shipping_status: next.shipping, order_type: nextOrderType }
    })
  }

  if (!dryRun && changes.length) {
    for (const change of changes) {
      await mutateOrderWorkflowState(env, {
        orderId: change.order_id,
        source: 'orders.normalizeWorkflowStatuses',
        reason: 'normalize_history_status',
        requested: {
          oms_status: change.to.oms_status,
          shipping_status: change.to.shipping_status
        },
        metadata: {
          via: '/api/orders/normalize-workflow-status',
          previous: change.from
        }
      })
    }
    await refreshInventoryMovementsForOrders(env, changes.map(change => change.order_id)).catch(error => {
      console.error('[NORMALIZE_WORKFLOW] INVENTORY:', error.message)
    })
  }

  return Response.json({
    status: 'ok',
    dry_run: dryRun,
    scanned: results?.length || 0,
    updated: dryRun ? 0 : changes.length,
    would_update: changes.length,
    samples: changes.slice(0, 30)
  }, { headers: cors })
}

export async function cleanupOrderFeePhase1(request, env, cors) {
  const url = new URL(request.url)
  let body = {}
  try {
    body = await request.json()
  } catch {
    body = {}
  }

  const platform = normalizePlatform(body.platform || url.searchParams.get('platform'))
  const shop = cleanOrderText(body.shop || url.searchParams.get('shop'))
  const limit = Math.min(Math.max(Number(body.limit || url.searchParams.get('limit') || 50000) || 50000, 1), 100000)

  await ensureOrderFeeDetailsReadTable(env)

  const conds = ['1=1']
  const params = []
  if (platform) {
    conds.push(`LOWER(COALESCE(o.platform, '')) = ?`)
    params.push(platform)
  }
  if (shop) {
    conds.push(`o.shop = ?`)
    params.push(shop)
  }

  const { results } = await env.DB.prepare(`
    SELECT
      o.order_id,
      o.platform,
      o.shop,
      o.order_type,
      o.revenue,
      o.fee,
      o.profit_real,
      o.profit_invoice,
      o.fee_packaging,
      o.fee_operation,
      o.fee_labor,
      o.return_fee,
      COALESCE(f.source, '') AS fee_source,
      COALESCE(f.raw_data, '') AS fee_raw_data,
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
      ${feeRawNumberSql('$.order_income.ads_voucher_discount')} AS fee_detail_ads_voucher_discount
    FROM orders_v2 o
    LEFT JOIN order_fee_details f ON f.order_id = o.order_id
    WHERE ${conds.join(' AND ')}
    ORDER BY datetime(COALESCE(o.order_date, '1970-01-01 00:00:00')) DESC, o.order_id DESC
    LIMIT ?
  `).bind(...params, limit).all()

  const phase1Context = await loadOrderFeePhase1Context(env)
  const updates = []
  const preview = []
  const modeStats = {
    api: 0,
    mixed: 0,
    estimate: 0
  }

  for (const row of results || []) {
    const patched = applyOrderFeePhase1ToOrderRow(row, phase1Context)
    const delta = Math.abs(Number(patched.fee_display_delta || 0))
    const status = cleanOrderText(patched.fee_display_status)
    if (status === 'api') modeStats.api += 1
    else if (status === 'mixed') modeStats.mixed += 1
    else modeStats.estimate += 1
    if (delta < 1) continue
    updates.push(env.DB.prepare(`
      UPDATE orders_v2
      SET fee = ?,
          profit_real = ?,
          profit_invoice = ?
      WHERE order_id = ?
    `).bind(
      patched.fee_display_total || 0,
      patched.profit_real || 0,
      patched.profit_invoice || 0,
      row.order_id
    ))
    if (preview.length < 20) {
      preview.push({
        order_id: row.order_id,
        platform: row.platform,
        shop: row.shop,
        fee_cu: Number(row.fee || 0),
        fee_moi: Number(patched.fee_display_total || 0),
        chenhlech: Number(patched.fee_display_delta || 0),
        nhan: patched.fee_display_badge
      })
    }
  }

  for (let i = 0; i < updates.length; i += 50) {
    await env.DB.batch(updates.slice(i, i + 50))
  }

  return Response.json({
    status: 'ok',
    mode: 'order_fee_phase1_cleanup',
    platform: platform || 'all',
    shop: shop || 'all',
    scanned: results?.length || 0,
    updated: updates.length,
    mode_stats: modeStats,
    preview
  }, { headers: cors })
}

const filterOptionsCache = new Map()
const filterOptionsInFlight = new Map()
const FILTER_OPTIONS_CACHE_TTL_MS = 60 * 1000
let filterOptionsGeneration = 0

export function clearFilterOptionsCache() {
  filterOptionsGeneration += 1
  filterOptionsCache.clear()
  filterOptionsInFlight.clear()
}

export async function getOrderFilterOptions(request, env, cors) {
  const url = new URL(request.url)
  const platform = normalizePlatform(url.searchParams.get("platform"))
  const shop = cleanOrderText(url.searchParams.get("shop"))
  const forceFresh = url.searchParams.get("fresh") === "1"
  const cacheKey = JSON.stringify([platform, shop])

  if (!forceFresh) {
    const cached = filterOptionsCache.get(cacheKey)
    if (cached && cached.expiresAt > Date.now()) {
      return Response.json(cached.payload, {
        headers: { ...cors, 'X-Filter-Options-Cache': 'hit' }
      })
    }
    const inFlight = filterOptionsInFlight.get(cacheKey)
    if (inFlight) {
      const payload = await inFlight
      return Response.json(payload, {
        headers: { ...cors, 'X-Filter-Options-Cache': 'deduped' }
      })
    }
  }

  const generation = filterOptionsGeneration
  const computePromise = (async () => {
    await ensureOrderTransportColumns(env)

    // 1. Shops: read from shops Core table + distinct from orders_v2
    const shopSet = new Set()
    try {
      const { results: dbShops } = await env.DB.prepare(`
        SELECT DISTINCT TRIM(shop_name) AS shop FROM shops
        WHERE shop_name IS NOT NULL AND TRIM(shop_name) != ''
          AND (? = '' OR LOWER(platform) = ?)
      `).bind(platform, platform).all()
      for (const r of dbShops || []) if (r.shop) shopSet.add(r.shop)
    } catch {}

    const orderShopConds = ["shop IS NOT NULL", "shop != ''"]
    const orderShopParams = []
    if (platform) {
      orderShopConds.push("LOWER(COALESCE(platform, '')) = ?")
      orderShopParams.push(platform)
    }
    const { results: orderShops } = await env.DB.prepare(`
      SELECT DISTINCT shop FROM orders_v2
      WHERE ${orderShopConds.join(' AND ')}
      LIMIT 500
    `).bind(...orderShopParams).all()
    for (const r of orderShops || []) if (r.shop) shopSet.add(cleanOrderText(r.shop))
    const finalShops = [...shopSet].sort((a, b) => a.localeCompare(b, 'vi', { sensitivity: 'base' }))

    // 2. Carriers: query distinct shipping_carrier and tracking prefixes together
    const carrierConds = ["1=1"]
    const carrierParams = []
    if (platform) {
      carrierConds.push("LOWER(COALESCE(platform, '')) = ?")
      carrierParams.push(platform)
    }
    if (shop) {
      carrierConds.push("shop = ?")
      carrierParams.push(shop)
    }
    const carrierWhere = carrierConds.join(" AND ")
    // Do not cap raw pairs before normalization: LIMIT 500 silently loses valid carriers.
    const { results: rawCarriers } = await env.DB.prepare(`
      SELECT DISTINCT
        shipping_carrier,
        UPPER(SUBSTR(COALESCE(tracking_number, ''), 1, 4)) AS tracking_prefix
      FROM orders_v2
      WHERE ${carrierWhere}
        AND (
          (shipping_carrier IS NOT NULL AND shipping_carrier != '')
          OR (tracking_number IS NOT NULL AND tracking_number != '')
        )
    `).bind(...carrierParams).all()

    const carrierSet = new Set()
    for (const r of rawCarriers || []) {
      const norm = normalizeCarrierFromRow(r.shipping_carrier, r.tracking_prefix)
      if (norm) carrierSet.add(norm)
    }
    const finalCarriers = [...carrierSet].sort((a, b) => a.localeCompare(b, 'vi', { sensitivity: 'base' }))

    // 3. Transport modes summary
    const transportModes = await buildOrderTransportSummary(env, {
      platform,
      shop,
      limit: 200
    })

    const payload = {
      shops: finalShops,
      carriers: finalCarriers,
      transport_modes: transportModes
    }

    // An invalidated read must never repopulate the cache after a mutation.
    if (generation === filterOptionsGeneration) {
      filterOptionsCache.set(cacheKey, {
        payload,
        expiresAt: Date.now() + FILTER_OPTIONS_CACHE_TTL_MS
      })
    }

    return payload
  })()

  filterOptionsInFlight.set(cacheKey, computePromise)
  try {
    const payload = await computePromise
    return Response.json(payload, {
      headers: { ...cors, 'X-Filter-Options-Cache': 'miss' }
    })
  } finally {
    // A stale request cannot delete the newer request registered for this key.
    if (filterOptionsInFlight.get(cacheKey) === computePromise) {
      filterOptionsInFlight.delete(cacheKey)
    }
  }
}

function encodeOrderChangesCursor(value) {
  const bytes = new TextEncoder().encode(JSON.stringify(value))
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function decodeOrderChangesCursor(value) {
  const raw = cleanOrderText(value)
  if (!raw) return null
  try {
    const padded = raw.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (raw.length % 4)) % 4)
    const binary = atob(padded)
    const bytes = Uint8Array.from(binary, char => char.charCodeAt(0))
    const parsed = JSON.parse(new TextDecoder().decode(bytes))
    const omsUpdatedAt = cleanOrderText(parsed?.oms_updated_at)
    const orderId = cleanOrderText(parsed?.order_id)
    if (!omsUpdatedAt || !orderId) return null
    return { oms_updated_at: omsUpdatedAt, order_id: orderId }
  } catch {
    return null
  }
}

function buildOrderChangesCursor(row) {
  const omsUpdatedAt = cleanOrderText(row?.oms_updated_at)
  const orderId = cleanOrderText(row?.order_id)
  if (!omsUpdatedAt || !orderId) return ''
  return encodeOrderChangesCursor({ oms_updated_at: omsUpdatedAt, order_id: orderId })
}

export async function getOrderChanges(request, env, cors) {
  const requestId = ordersRequestId(request)
  try {
    const url = new URL(request.url)
    const limit = Math.min(Math.max(parseInt(url.searchParams.get("limit") || "150", 10), 20), 500)
    const rawCursor = cleanOrderText(url.searchParams.get('cursor'))
    const legacyAfter = cleanOrderText(url.searchParams.get('after'))
    const legacyAfterOrderId = cleanOrderText(url.searchParams.get('after_order_id'))
    const cursorRequested = Boolean(rawCursor || legacyAfter || legacyAfterOrderId)
    const cursor = decodeOrderChangesCursor(rawCursor) || (
      legacyAfter && legacyAfterOrderId
        ? { oms_updated_at: legacyAfter, order_id: legacyAfterOrderId }
        : null
    )
    const cursorInvalid = cursorRequested && !cursor
    const whereSql = cursor
      ? 'WHERE o.oms_updated_at > ? OR (o.oms_updated_at = ? AND o.order_id > ?)'
      : ''
    const orderSql = cursor
      ? 'ORDER BY o.oms_updated_at ASC, o.order_id ASC'
      : 'ORDER BY o.oms_updated_at DESC, o.order_id DESC'
    const queryParams = cursor
      ? [cursor.oms_updated_at, cursor.oms_updated_at, cursor.order_id, limit]
      : [limit]
    const { results } = await env.DB.prepare(`
      SELECT
        o.order_id,
        o.platform,
        o.shop,
        o.order_date,
        o.order_type,
        o.oms_status,
        o.shipping_status,
        o.shipping_carrier,
        o.tracking_number,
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
        o.customer_name,
        o.revenue,
        o.fee,
        o.fee_platform,
        o.fee_payment,
        o.fee_affiliate,
        o.fee_ads,
        o.fee_piship,
        o.fee_service,
        o.fee_packaging,
        o.fee_labor,
        o.return_fee,
        o.profit_real,
        o.cost_real,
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
        o.oms_updated_at
      FROM orders_v2 o
      LEFT JOIN order_labels ol ON ol.order_id = o.order_id
      ${whereSql}
      ${orderSql}
      LIMIT ?
    `).bind(...queryParams).all()

    const rows = results || []
    const nextCursor = buildOrderChangesCursor(cursor ? rows.at(-1) : rows[0]) || (
      cursor ? encodeOrderChangesCursor(cursor) : ''
    )

    return Response.json({
      data: rows.map(row => normalizeOrderListRowForCore(row)),
      total: rows.length,
      cursor: nextCursor,
      has_more: Boolean(cursor && rows.length >= limit),
      mode: cursor ? 'delta' : 'snapshot',
      cursor_invalid: cursorInvalid,
      server_time: new Date().toISOString()
    }, {
      headers: buildOrdersJsonHeaders(cors, {
        'X-Request-Id': requestId
      })
    })
  } catch (error) {
    return ordersErrorResponse(error, cors, requestId)
  }
}

export async function updateOmsStatus(request, env, cors, orderId, ctx) {
  const body = await request.json()
  const { oms_status, shipping_status, tracking_number } = body
  const normalized = normalizeOmsStatusPair(oms_status, shipping_status)

  if (!normalized.oms && !normalized.shipping && !tracking_number) {
    return Response.json({ error: 'Thiếu dữ liệu trạng thái!' }, { status: 400, headers: cors })
  }

  await ensureExternalApiTables(env)
  const mutation = await mutateOrderWorkflowState(env, {
    orderId,
    source: 'orders.updateOmsStatus',
    reason: 'manual_status_update',
    requested: {
      ...(normalized.oms ? { oms_status: normalized.oms } : {}),
      ...(Object.prototype.hasOwnProperty.call(body, 'shipping_status') ? { shipping_status: normalized.shipping } : {}),
      ...(Object.prototype.hasOwnProperty.call(body, 'tracking_number') ? { tracking_number } : {})
    },
    metadata: {
      via: 'api/orders/:orderId/status'
    }
  })

  if (!mutation.ok && mutation.status === 'blocked') {
    return Response.json({ error: mutation.reason || 'mutation_blocked' }, { status: 409, headers: cors })
  }
  if (!mutation.ok) {
    return Response.json({ error: mutation.error || 'order_update_failed' }, { status: 400, headers: cors })
  }
  if (!mutation.changed) {
    return Response.json({ status: 'ok', changed: false }, { headers: cors })
  }

  try {
    await refreshInventoryMovementsForOrders(env, [orderId])
  } catch (e) {
    console.error("[UPDATE_OMS_INVENTORY]", e.message)
  }
  try {
    const beforeOrder = mutation.previousRow
    const afterOrder = mutation.row
    if (beforeOrder?.external_source_order_id && afterOrder) {
      const payload = externalOrderStatusWebhookPayload(beforeOrder, afterOrder)
      const task = sendFacebookCrmWebhook(env, 'order.status_changed', payload)
      if (ctx?.waitUntil) ctx.waitUntil(task)
      else await task
    }
  } catch (e) {
    console.error("[UPDATE_OMS_EXTERNAL_WEBHOOK]", e.message)
  }
  return Response.json({ status: 'ok', changed: true }, { headers: cors })
}
