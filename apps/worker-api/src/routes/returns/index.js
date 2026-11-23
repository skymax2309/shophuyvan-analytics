import {
  acceptShopeeReturnOffer,
  cancelShopeeReturnDispute,
  confirmShopeeReturn,
  disputeShopeeReturn,
  fetchShopeeReturnAvailableSolutions,
  fetchShopeeReturnDetail,
  fetchShopeeReturnDisputeReasons,
  fetchShopeeReturnList,
  fetchShopeeReturnShippingCarrier,
  offerShopeeReturn,
  fetchShopeeReverseTrackingInfo,
  queryShopeeReturnProof,
  fetchShopeeReturnProfitImpact,
  syncLazadaReverseOrders,
  syncShopeeReturns,
  uploadShopeeReturnProof,
  uploadShopeeReturnShippingProof
} from '../api/index.js'
import { loadReturnReverseLedgerSummary } from '../../core/returns/reverse-core.js'
import { getAdminUserFromRequest, requireAdminPermission, authenticateWarehouseOperator, authorizeShopAccess } from '../admin/index.js'
import { collectOrderScanCodes } from '../../core/orders/scan-code-core.js'
import { mutateOrderWorkflowState } from '../../core/orders/status-mutation-core.js'
import { createReturnComplaintHandlers } from './complaints.js'

function json(data, cors, status = 200) {
  return Response.json(data, { status, headers: cors })
}

function cleanText(value) {
  const text = String(value ?? '').replace(/\u00a0/g, ' ').trim()
  const lower = text.toLowerCase()
  if (!text || ['null', 'undefined', 'none', '-', '--', 'unknown', 'n/a', 'na', 'chưa rõ', 'chua ro'].includes(lower)) return ''
  return text
}

function compactJson(value, fallback = '{}') {
  try {
    return JSON.stringify(value ?? JSON.parse(fallback)).slice(0, 16000)
  } catch {
    return fallback
  }
}

function isConfirmedMarketplaceAction(options = {}) {
  const value = options.confirm_action ?? options.confirmAction ?? options.execute_return_action ?? options.executeReturnAction
  if (value === true) return true
  const text = cleanText(value).toLowerCase()
  return ['true', '1', 'yes', 'confirm', 'execute', 'i_understand'].includes(text)
}

async function readBody(request) {
  if (request.method !== 'POST') return {}
  try {
    return await request.json()
  } catch {
    return {}
  }
}

function pickOptions(url, body) {
  return {
    shop: body.shop || url.searchParams.get('shop'),
    platform: body.platform || url.searchParams.get('platform'),
    lifecycle: body.lifecycle || body.normalized_status || body.normalizedStatus || url.searchParams.get('lifecycle') || url.searchParams.get('normalized_status'),
    limit: body.limit || url.searchParams.get('limit'),
    shopLimit: body.shopLimit || body.shop_limit || url.searchParams.get('shop_limit'),
    page_no: body.page_no ?? body.pageNo ?? url.searchParams.get('page_no'),
    page_size: body.page_size || body.pageSize || url.searchParams.get('page_size'),
    date_from: body.date_from || body.dateFrom || url.searchParams.get('date_from'),
    date_to: body.date_to || body.dateTo || url.searchParams.get('date_to'),
    time_field: body.time_field || body.timeField || url.searchParams.get('time_field'),
    create_time_from: body.create_time_from || body.createTimeFrom || url.searchParams.get('create_time_from'),
    create_time_to: body.create_time_to || body.createTimeTo || url.searchParams.get('create_time_to'),
    update_time_from: body.update_time_from || body.updateTimeFrom || url.searchParams.get('update_time_from'),
    update_time_to: body.update_time_to || body.updateTimeTo || url.searchParams.get('update_time_to'),
    status: body.status || url.searchParams.get('status'),
    negotiation_status: body.negotiation_status || body.negotiationStatus || url.searchParams.get('negotiation_status'),
    seller_proof_status: body.seller_proof_status || body.sellerProofStatus || url.searchParams.get('seller_proof_status'),
    seller_compensation_status: body.seller_compensation_status || body.sellerCompensationStatus || url.searchParams.get('seller_compensation_status'),
    return_sn: body.return_sn || body.returnSn || url.searchParams.get('return_sn'),
    scan_all_shops: body.scan_all_shops ?? body.scanAllShops ?? url.searchParams.get('scan_all_shops'),
    confirm_action: body.confirm_action ?? body.confirmAction ?? url.searchParams.get('confirm_action'),
    execute_return_action: body.execute_return_action ?? body.executeReturnAction ?? url.searchParams.get('execute_return_action'),
    email: body.email || url.searchParams.get('email'),
    dispute_reason_id: body.dispute_reason_id ?? body.disputeReasonId ?? url.searchParams.get('dispute_reason_id'),
    dispute_text_reason: body.dispute_text_reason ?? body.disputeTextReason ?? url.searchParams.get('dispute_text_reason'),
    image_list: body.image_list ?? body.imageList,
    proposed_solution: body.proposed_solution ?? body.proposedSolution ?? url.searchParams.get('proposed_solution'),
    proposed_adjusted_refund_amount: body.proposed_adjusted_refund_amount ?? body.proposedAdjustedRefundAmount ?? url.searchParams.get('proposed_adjusted_refund_amount'),
    photo: body.photo,
    description: body.description ?? url.searchParams.get('description'),
    reverse_logistics_carrier_id: body.reverse_logistics_carrier_id ?? body.reverseLogisticsCarrierId ?? url.searchParams.get('reverse_logistics_carrier_id'),
    reverse_logistics_carrier_name: body.reverse_logistics_carrier_name ?? body.reverseLogisticsCarrierName ?? url.searchParams.get('reverse_logistics_carrier_name'),
    tracking_number: body.tracking_number ?? body.trackingNumber ?? url.searchParams.get('tracking_number'),
    image_id_list: body.image_id_list ?? body.imageIdList,
    remarks: body.remarks ?? url.searchParams.get('remarks'),
    code: body.code || body.scan_code || body.scanCode || url.searchParams.get('code') || url.searchParams.get('scan_code'),
    order_id: body.order_id || body.orderId || url.searchParams.get('order_id') || url.searchParams.get('orderId'),
    operator: body.operator || body.operator_name || body.operatorName || url.searchParams.get('operator'),
    note: body.note || body.remarks || url.searchParams.get('note') || url.searchParams.get('remarks')
  }
}

async function addOrderColumnIfMissing(env, definition) {
  try {
    await env.DB.prepare(`ALTER TABLE orders_v2 ADD COLUMN ${definition}`).run()
  } catch (error) {
    const message = String(error?.message || '').toLowerCase()
    if (!message.includes('duplicate column') && !message.includes('already exists')) throw error
  }
}

async function ensureReturnReceiveSchema(env) {
  // Xác nhận nhận hàng hoàn là log kho nội bộ, tách khỏi API hoàn/trả của sàn để không ghi nhầm lên sàn.
  await addOrderColumnIfMissing(env, "return_received_at TEXT DEFAULT ''")
  await addOrderColumnIfMissing(env, "return_received_by TEXT DEFAULT ''")
  await addOrderColumnIfMissing(env, "return_received_note TEXT DEFAULT ''")
  await addOrderColumnIfMissing(env, "return_complaint_status TEXT DEFAULT ''")
  await addOrderColumnIfMissing(env, "return_complaint_updated_at TEXT DEFAULT ''")
  await addOrderColumnIfMissing(env, "return_complaint_note TEXT DEFAULT ''")
  await addOrderColumnIfMissing(env, "reverse_tracking_number TEXT DEFAULT ''")
  await addOrderColumnIfMissing(env, "rma_number TEXT DEFAULT ''")
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS packing_videos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id TEXT NOT NULL,
      video_url TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now', '+7 hours'))
    )
  `).run()
  await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_packing_videos_order ON packing_videos(order_id)`).run()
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
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS return_receive_scans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      scan_code TEXT NOT NULL,
      order_id TEXT NOT NULL,
      platform TEXT DEFAULT '',
      shop TEXT DEFAULT '',
      tracking_number TEXT DEFAULT '',
      operator TEXT DEFAULT '',
      note TEXT DEFAULT '',
      result_status TEXT DEFAULT 'received',
      created_at TEXT DEFAULT (datetime('now', '+7 hours'))
    )
  `).run()
  await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_return_receive_scans_order ON return_receive_scans(order_id)`).run()
  await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_return_receive_scans_code ON return_receive_scans(scan_code)`).run()
}

function returnLike(row = {}) {
  const text = [
    row.oms_status,
    row.shipping_status,
    row.order_type
  ].map(value => cleanText(value).toUpperCase()).join(' ')
  return text.includes('RETURN')
    || text.includes('REFUND')
    || text.includes('FAILED_DELIVERY')
    || text.includes('TO_RETURN')
    || text.includes('LOGISTICS_LOST')
}

function receivedLike(row = {}) {
  return cleanText(row.return_received_at)
    || cleanText(row.shipping_status).toUpperCase() === 'LOGISTICS_RETURN_PACKAGE_RECEIVED'
}

function returnOrderPayload(row = {}) {
  return {
    order_id: cleanText(row.order_id),
    platform: cleanText(row.platform),
    shop: cleanText(row.shop),
    oms_status: cleanText(row.oms_status),
    shipping_status: cleanText(row.shipping_status),
    tracking_number: cleanText(row.tracking_number),
    shipping_carrier: cleanText(row.shipping_carrier),
    return_received_at: cleanText(row.return_received_at),
    return_received_by: cleanText(row.return_received_by),
    return_received_note: cleanText(row.return_received_note),
    packing_video_count: Number(row.packing_video_count || 0),
    latest_packing_video_url: cleanText(row.latest_packing_video_url),
    latest_packing_video_at: cleanText(row.latest_packing_video_at),
    label_storage_key: cleanText(row.label_storage_key),
    label_error: cleanText(row.label_error),
    evidence_ready: Number(row.packing_video_count || 0) > 0,
    evidence_complete: Number(row.packing_video_count || 0) > 0 && !!cleanText(row.label_storage_key) && !cleanText(row.label_error)
  }
}

async function findReturnOrderByScan(env, code, options = {}) {
  const scanCodes = collectOrderScanCodes(code)
  if (!scanCodes.length) return null
  const upperCodes = scanCodes.map(value => value.toUpperCase())
  const placeholders = upperCodes.map(() => '?').join(', ')

  const targetOrderId = cleanText(options.order_id || options.orderId)
  const targetShop = cleanText(options.shop)

  // Check reverse ledger for reverse tracking or RMA/return_sn
  let reverseMatches = []
  try {
    const revRes = await env.DB.prepare(`
      SELECT order_id, platform, shop, reverse_id, tracking_number AS reverse_tracking_number, reverse_status
      FROM marketplace_return_reverse_ledger
      WHERE UPPER(TRIM(COALESCE(reverse_id, ''))) IN (${placeholders})
         OR UPPER(TRIM(COALESCE(tracking_number, ''))) IN (${placeholders})
      LIMIT 10
    `).bind(...upperCodes, ...upperCodes).all()
    reverseMatches = revRes?.results || []
  } catch (_) {}

  if (!targetOrderId && reverseMatches.length > 1) {
    const distinctRevOrders = [...new Set(reverseMatches.map(r => String(r.order_id || '').trim()).filter(Boolean))]
    const distinctRevShops = [...new Set(reverseMatches.map(r => String(r.shop || '').trim()).filter(Boolean))]
    if (distinctRevOrders.length > 1 || distinctRevShops.length > 1) {
      return {
        ambiguous: true,
        count: reverseMatches.length,
        distinct_orders: distinctRevOrders,
        distinct_shops: distinctRevShops,
        rows: reverseMatches
      }
    }
  }

  const revOrderIds = [...new Set(reverseMatches.map(r => String(r.order_id || '').toUpperCase()).filter(Boolean))]

  let query = `
    SELECT order_id, platform, shop, oms_status, shipping_status, order_type,
           tracking_number, shipping_carrier, return_received_at, return_received_by, return_received_note
    FROM orders_v2
    WHERE (UPPER(TRIM(COALESCE(order_id, ''))) IN (${placeholders})
       OR UPPER(TRIM(COALESCE(tracking_number, ''))) IN (${placeholders})
  `
  const binds = [...upperCodes, ...upperCodes]

  if (revOrderIds.length > 0) {
    const revPlaceholders = revOrderIds.map(() => '?').join(', ')
    query += ` OR UPPER(TRIM(COALESCE(order_id, ''))) IN (${revPlaceholders})`
    binds.push(...revOrderIds)
  }
  query += `)`

  if (targetOrderId) {
    query += ` AND UPPER(TRIM(COALESCE(order_id, ''))) = ?`
    binds.push(targetOrderId.toUpperCase())
  }

  query += `
    ORDER BY CASE
             WHEN UPPER(TRIM(COALESCE(order_id, ''))) = ? THEN 0
             WHEN UPPER(TRIM(COALESCE(tracking_number, ''))) = ? THEN 1
             ELSE 2
             END,
             datetime(COALESCE(NULLIF(oms_updated_at, ''), NULLIF(order_date, ''), '1970-01-01')) DESC
    LIMIT 5
  `
  binds.push(upperCodes[0], upperCodes[0])

  const res = await env.DB.prepare(query).bind(...binds).all()
  let rows = res?.results || []

  // If reverse ledger matched a different order_id than the explicit targetOrderId, load targetOrderId to report mismatch (409)
  if (!rows.length && targetOrderId && reverseMatches.length > 0) {
    const targetRes = await env.DB.prepare(`
      SELECT order_id, platform, shop, oms_status, shipping_status, order_type,
             tracking_number, shipping_carrier, return_received_at, return_received_by, return_received_note
      FROM orders_v2
      WHERE UPPER(TRIM(COALESCE(order_id, ''))) = ?
      LIMIT 1
    `).bind(targetOrderId.toUpperCase()).all().catch(() => null)
    rows = targetRes?.results || []
  }

  if (!rows.length) return null

  // If caller did not provide an explicit order_id, detect ambiguity across distinct orders or shops
  if (!targetOrderId && rows.length > 1) {
    const distinctOrders = [...new Set(rows.map(r => String(r.order_id || '').trim()))]
    const distinctShops = [...new Set(rows.map(r => String(r.shop || '').trim()).filter(Boolean))]
    if (distinctOrders.length > 1 || distinctShops.length > 1) {
      return {
        ambiguous: true,
        count: rows.length,
        distinct_orders: distinctOrders,
        distinct_shops: distinctShops,
        rows
      }
    }
  }

  const row = rows[0]
  const rowOrderIdUpper = String(row.order_id || '').trim().toUpperCase()
  const rowTrackingUpper = String(row.tracking_number || '').trim().toUpperCase()
  const rowShopLower = String(row.shop || '').trim().toLowerCase()
  const rowPlatformLower = String(row.platform || '').trim().toLowerCase()

  const matchedByOrderId = upperCodes.includes(rowOrderIdUpper)
  const matchedByOutboundTracking = Boolean(rowTrackingUpper && upperCodes.includes(rowTrackingUpper))

  const candidateReverseRows = reverseMatches.filter(r => String(r.order_id || '').trim().toUpperCase() === rowOrderIdUpper)
  let validReverseMatch = null
  let reverseIdentityMismatch = false
  let reverseMismatchReason = ''

  if (reverseMatches.length > 0 && candidateReverseRows.length === 0) {
    reverseIdentityMismatch = true
    reverseMismatchReason = `Mã vận đơn hoàn/RMA thuộc đơn hàng khác (${reverseMatches[0].order_id || 'UNKNOWN'}), không khớp với đơn yêu cầu (${row.order_id}).`
  }

  for (const rev of candidateReverseRows) {
    const revIdUpper = String(rev.reverse_id || '').trim().toUpperCase()
    const revTrkUpper = String(rev.reverse_tracking_number || '').trim().toUpperCase()
    const revShopLower = String(rev.shop || '').trim().toLowerCase()
    const revPlatformLower = String(rev.platform || '').trim().toLowerCase()
    const revStatusUpper = String(rev.reverse_status || '').trim().toUpperCase()

    const codeMatchedRevId = Boolean(revIdUpper && upperCodes.includes(revIdUpper))
    const codeMatchedRevTrk = Boolean(revTrkUpper && upperCodes.includes(revTrkUpper) && revTrkUpper !== rowTrackingUpper)
    if (!codeMatchedRevId && !codeMatchedRevTrk) {
      continue
    }
    if (revShopLower && rowShopLower && revShopLower !== rowShopLower) {
      reverseIdentityMismatch = true
      reverseMismatchReason = `Sổ hoàn trả ghi nhận shop "${rev.shop}" không khớp với shop của đơn "${row.shop}".`
      continue
    }
    if (revPlatformLower && rowPlatformLower && revPlatformLower !== rowPlatformLower) {
      reverseIdentityMismatch = true
      reverseMismatchReason = `Sổ hoàn trả ghi nhận sàn "${rev.platform}" không khớp với sàn của đơn "${row.platform}".`
      continue
    }
    if (/^(CANCELLED|CANCELED|REJECTED|INVALID|DENIED|CLOSED_NO_RETURN)$/.test(revStatusUpper)) {
      reverseIdentityMismatch = true
      reverseMismatchReason = `Phiếu hoàn trả/RMA đang ở trạng thái không hợp lệ để nhận hàng (${rev.reverse_status}).`
      continue
    }
    validReverseMatch = rev
    break
  }

  const matchedByReverse = Boolean(validReverseMatch)
  if (validReverseMatch) {
    reverseIdentityMismatch = false
    reverseMismatchReason = ''
  }

  let isOutboundTrackingOnly = false
  if (matchedByOutboundTracking && !matchedByOrderId && !matchedByReverse) {
    isOutboundTrackingOnly = true
  }

  return {
    ...row,
    matched_by_order_id: matchedByOrderId,
    matched_by_reverse: matchedByReverse,
    matched_by_outbound_tracking: matchedByOutboundTracking,
    is_outbound_tracking_only: isOutboundTrackingOnly,
    reverse_identity_mismatch: reverseIdentityMismatch,
    reverse_mismatch_reason: reverseMismatchReason,
    reverse_info: validReverseMatch || null
  }
}

async function listReturnReceiveOrders(env, options = {}) {
  await ensureReturnReceiveSchema(env)
  const status = cleanText(options.status || options.lifecycle).toLowerCase()
  const search = cleanText(options.code || options.search)
  const limit = Math.max(1, Math.min(Number(options.limit || 80) || 80, 200))
  const clauses = [`(
    UPPER(COALESCE(oms_status, '')) = 'RETURN'
    OR LOWER(COALESCE(order_type, '')) = 'return'
    OR UPPER(COALESCE(shipping_status, '')) LIKE '%RETURN%'
    OR UPPER(COALESCE(shipping_status, '')) IN ('TO_RETURN','RETURN_REFUND','FAILED_DELIVERY','FAILED_DELIVERY_ATTEMPT','LOGISTICS_LOST')
  )`]
  const binds = []
  if (status === 'received') {
    clauses.push(`(COALESCE(return_received_at, '') != '' OR UPPER(COALESCE(shipping_status, '')) = 'LOGISTICS_RETURN_PACKAGE_RECEIVED')`)
  } else if (status === 'pending' || status === 'open') {
    clauses.push(`COALESCE(return_received_at, '') = ''`)
    clauses.push(`UPPER(COALESCE(shipping_status, '')) != 'LOGISTICS_RETURN_PACKAGE_RECEIVED'`)
  }
  if (search) {
    clauses.push(`(order_id LIKE ? OR tracking_number LIKE ?)`)
    binds.push(`%${search}%`, `%${search}%`)
  }
  const rowClauses = clauses.map(clause => clause
    .replace(/\boms_status\b/g, 'o.oms_status')
    .replace(/\border_type\b/g, 'o.order_type')
    .replace(/\bshipping_status\b/g, 'o.shipping_status')
    .replace(/\breturn_received_at\b/g, 'o.return_received_at')
    .replace(/\border_id\b/g, 'o.order_id')
    .replace(/\btracking_number\b/g, 'o.tracking_number'))

  const [summary, rows] = await Promise.all([
    env.DB.prepare(`
      SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN COALESCE(return_received_at, '') = '' AND UPPER(COALESCE(shipping_status, '')) != 'LOGISTICS_RETURN_PACKAGE_RECEIVED' THEN 1 ELSE 0 END) AS pending,
        SUM(CASE WHEN COALESCE(return_received_at, '') != '' OR UPPER(COALESCE(shipping_status, '')) = 'LOGISTICS_RETURN_PACKAGE_RECEIVED' THEN 1 ELSE 0 END) AS received
      FROM orders_v2
      WHERE ${clauses[0]}
    `).first(),
    env.DB.prepare(`
      SELECT o.order_id, o.platform, o.shop, o.oms_status, o.shipping_status, o.tracking_number, o.shipping_carrier,
             o.return_received_at, o.return_received_by, o.return_received_note,
             COALESCE(vid.packing_video_count, 0) AS packing_video_count,
             COALESCE(vid.latest_packing_video_url, '') AS latest_packing_video_url,
             COALESCE(vid.latest_packing_video_at, '') AS latest_packing_video_at,
             COALESCE(ol.storage_key, '') AS label_storage_key,
             COALESCE(ol.error, '') AS label_error
      FROM orders_v2 o
      LEFT JOIN (
        SELECT pv.order_id,
               pv.video_url AS latest_packing_video_url,
               pv.created_at AS latest_packing_video_at,
               (SELECT COUNT(*) FROM packing_videos cnt WHERE cnt.order_id = pv.order_id) AS packing_video_count
        FROM packing_videos pv
        WHERE pv.id = (
          SELECT pvi.id
          FROM packing_videos pvi
          WHERE pvi.order_id = pv.order_id
          ORDER BY datetime(pvi.created_at) DESC, pvi.id DESC
          LIMIT 1
        )
      ) vid ON vid.order_id = o.order_id
      LEFT JOIN order_labels ol ON ol.order_id = o.order_id
      WHERE ${rowClauses.join(' AND ')}
      ORDER BY
        CASE WHEN COALESCE(o.return_received_at, '') = '' THEN 0 ELSE 1 END,
        datetime(COALESCE(NULLIF(o.return_received_at, ''), NULLIF(o.oms_updated_at, ''), NULLIF(o.order_date, ''), '1970-01-01')) DESC,
        o.order_id DESC
      LIMIT ?
    `).bind(...binds, limit).all()
  ])

  return {
    status: 'ok',
    summary: {
      total: Number(summary?.total || 0),
      pending: Number(summary?.pending || 0),
      received: Number(summary?.received || 0)
    },
    rows: (rows.results || []).map(returnOrderPayload)
  }
}

const returnComplaintHandlers = createReturnComplaintHandlers({
  ensureReturnReceiveSchema,
  cleanText,
  compactJson,
  isConfirmedMarketplaceAction,
  returnLike,
  returnOrderPayload,
  findReturnOrderByScan,
  uploadShopeeReturnProof,
  queryShopeeReturnProof,
  fetchShopeeReturnDetail
});

const loadReturnComplaintEvidence = returnComplaintHandlers.loadReturnComplaintEvidence;
const listReturnComplaintCases = returnComplaintHandlers.listReturnComplaintCases;
const startReturnComplaint = returnComplaintHandlers.startReturnComplaint;
const refreshReturnComplaint = returnComplaintHandlers.refreshReturnComplaint;

async function receiveReturnByScan(env, options = {}) {
  await ensureReturnReceiveSchema(env)
  const scanCode = cleanText(options.code)
  if (!scanCode) return { status: 'error', error: 'Thiếu mã đơn hoặc mã vận đơn để quét nhận hoàn.' }

  const targetOrderId = cleanText(options.order_id || options.orderId)
  const targetShop = cleanText(options.shop)

  const lookupResult = await findReturnOrderByScan(env, scanCode, {
    order_id: targetOrderId,
    shop: targetShop
  })

  if (!lookupResult) return { status: 'error', error: 'Không tìm thấy đơn theo mã vừa quét.', not_found: true }

  if (lookupResult.ambiguous) {
    return {
      status: 'blocked',
      error: `Mã quét trùng lặp giữa nhiều đơn hoặc shop khác nhau (${(lookupResult.distinct_shops || []).join(', ')}). Vui lòng quét chính xác mã đơn hàng cụ thể.`,
      ambiguous: true,
      distinct_shops: lookupResult.distinct_shops,
      distinct_orders: lookupResult.distinct_orders
    }
  }

  const row = lookupResult

  // Shop Authorization Guard (Server Session Tenant Check — Fail-Closed first)
  if (options.authUser && !authorizeShopAccess(options.authUser, row.shop)) {
    return {
      status: 'forbidden',
      error: `Tài khoản ${options.authUser.username} không có quyền xử lý đơn thuộc shop "${row.shop}".`,
      order: returnOrderPayload(row)
    }
  }

  // Identity guard: verify order_id, shop, and platform if provided by client
  if (targetOrderId && String(row.order_id || '').trim().toUpperCase() !== targetOrderId.toUpperCase()) {
    return {
      status: 'blocked',
      blocked_code: 'BLOCKED_RETURN_LABEL_IDENTITY',
      error: `Mã đơn tìm thấy (${row.order_id}) không khớp với mã đơn yêu cầu (${targetOrderId}).`,
      order: returnOrderPayload(row)
    }
  }

  if (targetShop && row.shop && String(row.shop).trim().toLowerCase() !== targetShop.toLowerCase()) {
    return {
      status: 'blocked',
      blocked_code: 'BLOCKED_RETURN_LABEL_IDENTITY',
      error: `Đơn thuộc shop "${row.shop}", không khớp với shop yêu cầu "${targetShop}".`,
      order: returnOrderPayload(row)
    }
  }

  const targetPlatform = cleanText(options.platform)
  if (targetPlatform && row.platform && String(row.platform).trim().toLowerCase() !== targetPlatform.toLowerCase()) {
    return {
      status: 'blocked',
      blocked_code: 'BLOCKED_RETURN_LABEL_IDENTITY',
      error: `Đơn thuộc sàn "${row.platform}", không khớp với sàn yêu cầu "${targetPlatform}".`,
      order: returnOrderPayload(row)
    }
  }

  if (!returnLike(row)) {
    return {
      status: 'blocked',
      error: 'Đơn này chưa nằm trong luồng hoàn/trả hoặc giao lỗi, không tự xác nhận nhận hoàn.',
      order: returnOrderPayload(row)
    }
  }

  // Strict Reverse Label & Parcel Identity Guard (P0-2 Fail-Closed):
  // Plain order_id is READ-ONLY lookup only; receiving a physical return parcel MUST match
  // a verified reverse tracking number or RMA in marketplace_return_reverse_ledger for the same order/shop/platform.
  if (!row.matched_by_reverse || row.reverse_identity_mismatch) {
    return {
      status: 'blocked',
      blocked_code: 'BLOCKED_RETURN_LABEL_IDENTITY',
      error: row.reverse_identity_mismatch
        ? (row.reverse_mismatch_reason || 'Thông tin vận đơn hoàn/RMA trong sổ hoàn trả không khớp với đơn hàng.')
        : row.matched_by_order_id
          ? 'Mã đơn hàng (order_id) chỉ dùng để tra cứu (Read-Only), không phải chứng từ/tem vận đơn chiều hoàn (reverse tracking/RMA). Vui lòng quét mã vận đơn chiều hoàn hoặc mã RMA hợp lệ.'
          : 'Mã quét là mã vận đơn giao đi ban đầu hoặc chưa có dữ liệu vận đơn chiều hoàn (reverse tracking/RMA) được xác thực trong sổ hoàn trả.',
      order: returnOrderPayload(row)
    }
  }

  const operator = cleanText(options.authUser?.username) || cleanText(options.authUser?.name) || 'Kho'
  const note = cleanText(options.note)
  const alreadyReceived = !!receivedLike(row)
  if (!alreadyReceived) {
    const mutation = await mutateOrderWorkflowState(env, {
      orderId: row.order_id,
      source: 'returns.receiveReturnByScan',
      reason: 'warehouse_receive_return_scan',
      requested: {
        oms_status: 'RETURN',
        shipping_status: 'LOGISTICS_RETURN_PACKAGE_RECEIVED'
      },
      extraColumns: {
        return_received_by: operator,
        return_received_note: note
      },
      extraRawSets: [
        "return_received_at = datetime('now', '+7 hours')"
      ],
      metadata: {
        scan_code: scanCode,
        operator,
        note
      }
    })
    if (!mutation.ok) {
      return {
        status: mutation.status === 'blocked' ? 'blocked' : 'error',
        error: mutation.reason || mutation.error || 'Không xác nhận được hàng hoàn.',
        order: returnOrderPayload(row)
      }
    }
  }

  await env.DB.prepare(`
    INSERT INTO return_receive_scans
      (scan_code, order_id, platform, shop, tracking_number, operator, note, result_status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    scanCode,
    row.order_id,
    row.platform || '',
    row.shop || '',
    row.tracking_number || '',
    operator,
    note,
    alreadyReceived ? 'already_received' : 'received'
  ).run()

  const updated = await findReturnOrderByScan(env, row.order_id, { order_id: row.order_id, shop: row.shop })
  const evidence = await loadReturnComplaintEvidence(env, { code: row.order_id }).catch(() => null)
  return {
    status: 'ok',
    already_received: alreadyReceived,
    order: returnOrderPayload(updated || row),
    evidence: evidence?.status === 'ok' ? evidence : null,
    message: alreadyReceived ? 'Đơn này đã được xác nhận nhận hoàn trước đó.' : 'Đã xác nhận hàng hoàn về kho.'
  }
}

export async function handleReturns(request, env, cors) {
  const url = new URL(request.url)
  if (!['GET', 'POST'].includes(request.method)) return json({ error: 'Method not allowed' }, cors, 405)
  const body = await readBody(request)
  const options = pickOptions(url, body)

  if (url.pathname === '/api/returns/receive' ||
      url.pathname === '/api/returns/receive/list') {
    const result = await listReturnReceiveOrders(env, options)
    return json(result, cors, result.status === 'error' ? 400 : 200)
  }

  if (url.pathname === '/api/returns/evidence' ||
      url.pathname === '/api/returns/complaint-evidence') {
    const result = await loadReturnComplaintEvidence(env, options)
    return json(result, cors, result.status === 'error' ? 404 : result.status === 'blocked' ? 409 : 200)
  }

  if (url.pathname === '/api/returns/complaints' ||
      url.pathname === '/api/returns/complaints/list') {
    const result = await listReturnComplaintCases(env, options)
    return json(result, cors, result.status === 'error' ? 400 : 200)
  }

  if (request.method === 'POST' && (
      url.pathname === '/api/returns/complaints/start' ||
      url.pathname === '/api/returns/complaints/submit')) {
    const result = await startReturnComplaint(env, options, url.origin)
    return json(result, cors, result.status === 'error' ? 400 : 200)
  }

  if (request.method === 'POST' && (
      url.pathname === '/api/returns/complaints/refresh' ||
      url.pathname === '/api/returns/complaints/check')) {
    const result = await refreshReturnComplaint(env, options)
    return json(result, cors, result.status === 'error' ? 400 : 200)
  }

  if (request.method === 'POST' && (
      url.pathname === '/api/returns/receive-scan' ||
      url.pathname === '/api/returns/receive/scan')) {
    const auth = await authenticateWarehouseOperator(request, env, 'warehouse.write')
    if (!auth.ok) {
      return json({
        status: auth.status === 401 ? 'unauthorized' : 'forbidden',
        error: auth.error
      }, cors, auth.status)
    }

    const adminUser = auth.user
    if (options.shop && !authorizeShopAccess(adminUser, options.shop)) {
      return json({
        status: 'forbidden',
        error: `Tài khoản ${adminUser.username} không có quyền xử lý đơn thuộc shop "${options.shop}".`
      }, cors, 403)
    }

    const canonicalOperator = adminUser.username || adminUser.name || 'Kho'
    const result = await receiveReturnByScan(env, { ...options, operator: canonicalOperator, authUser: adminUser })
    const httpStatus = result.status === 'unauthorized' ? 401
                     : result.status === 'forbidden' ? 403
                     : result.status === 'error' ? 404
                     : result.status === 'blocked' ? 409
                     : 200
    return json(result, cors, httpStatus)
  }

  if (url.pathname === '/api/returns' ||
      url.pathname === '/api/returns/shopee' ||
      url.pathname === '/api/returns/shopee/list' ||
      url.pathname === '/api/returns/shopee/get-return-list') {
    const result = await fetchShopeeReturnList(env, options)
    return json(result, cors, result.status === 'error' ? 400 : 200)
  }

  if (url.pathname === '/api/returns/shopee/detail' ||
      url.pathname === '/api/returns/shopee/get-return-detail') {
    const result = await fetchShopeeReturnDetail(env, options)
    return json(result, cors, result.status === 'error' ? 400 : 200)
  }

  if (url.pathname === '/api/returns/shopee/sync') {
    if (request.method !== 'POST') {
      return Response.json({ error: 'Method not allowed', message: 'Đồng bộ phải dùng POST.' }, { status: 405, headers: { ...cors, Allow: 'POST' } })
    }
    const operator = await getAdminUserFromRequest(request, env)
    if (!operator) {
      return json({ ok: false, error: 'Chưa đăng nhập hoặc phiên đã hết hạn.' }, cors, 401)
    }
    const auth = await requireAdminPermission(request, env, 'orders.sync')
    if (!auth.allowed) {
      return json({ ok: false, error: 'Tài khoản không có quyền thao tác mục này.' }, cors, 403)
    }
    const result = await syncShopeeReturns(env, {
      ...options,
      hours: body.hours || body.last_hours || url.searchParams.get('hours') || url.searchParams.get('last_hours'),
      max_pages: body.max_pages || body.maxPages || url.searchParams.get('max_pages'),
      include_detail: body.include_detail ?? body.includeDetail ?? url.searchParams.get('include_detail')
    })
    return json(result, cors, result.status === 'error' ? 400 : 200)
  }

  if (url.pathname === '/api/returns/ledger' ||
      url.pathname === '/api/returns/summary') {
    const result = await loadReturnReverseLedgerSummary(env, {
      ...options,
      from: body.from || body.date_from || body.dateFrom || url.searchParams.get('from') || url.searchParams.get('date_from'),
      to: body.to || body.date_to || body.dateTo || url.searchParams.get('to') || url.searchParams.get('date_to')
    })
    return json(result, cors, result.status === 'error' ? 400 : 200)
  }

  if (url.pathname === '/api/returns/lazada/sync') {
    const result = await syncLazadaReverseOrders(env, {
      ...options,
      from: body.from || body.date_from || body.dateFrom || url.searchParams.get('from') || url.searchParams.get('date_from'),
      to: body.to || body.date_to || body.dateTo || url.searchParams.get('to') || url.searchParams.get('date_to'),
      days: body.days || url.searchParams.get('days'),
      max_pages: body.max_pages || body.maxPages || url.searchParams.get('max_pages'),
      include_fbl: body.include_fbl ?? body.includeFbl ?? url.searchParams.get('include_fbl'),
      include_detail: body.include_detail ?? body.includeDetail ?? url.searchParams.get('include_detail'),
      include_history: body.include_history ?? body.includeHistory ?? url.searchParams.get('include_history'),
      history_pages: body.history_pages || body.historyPages || url.searchParams.get('history_pages')
    })
    return json(result, cors, result.status === 'error' ? 400 : 200)
  }

  if (url.pathname === '/api/returns/shopee/impact' ||
      url.pathname === '/api/returns/shopee/profit-impact') {
    const result = await fetchShopeeReturnProfitImpact(env, {
      ...options,
      from: body.from || url.searchParams.get('from'),
      to: body.to || url.searchParams.get('to'),
      limit: body.limit || url.searchParams.get('limit')
    })
    return json(result, cors, result.status === 'error' ? 400 : 200)
  }

  if (url.pathname === '/api/returns/shopee/reverse-tracking' ||
      url.pathname === '/api/returns/shopee/get-reverse-tracking-info') {
    const result = await fetchShopeeReverseTrackingInfo(env, options)
    return json(result, cors, result.status === 'error' ? 400 : 200)
  }

  if (url.pathname === '/api/returns/shopee/dispute-reasons' ||
      url.pathname === '/api/returns/shopee/get-return-dispute-reason') {
    const result = await fetchShopeeReturnDisputeReasons(env, options)
    return json(result, cors, result.status === 'error' ? 400 : 200)
  }

  if (url.pathname === '/api/returns/shopee/available-solutions' ||
      url.pathname === '/api/returns/shopee/get-available-solutions') {
    const result = await fetchShopeeReturnAvailableSolutions(env, options)
    return json(result, cors, result.status === 'error' ? 400 : 200)
  }

  if (url.pathname === '/api/returns/shopee/shipping-carrier' ||
      url.pathname === '/api/returns/shopee/get-shipping-carrier') {
    const result = await fetchShopeeReturnShippingCarrier(env, options)
    return json(result, cors, result.status === 'error' ? 400 : 200)
  }

  if (url.pathname === '/api/returns/shopee/proof' ||
      url.pathname === '/api/returns/shopee/query-proof') {
    const result = await queryShopeeReturnProof(env, options)
    return json(result, cors, result.status === 'error' ? 400 : 200)
  }

  if (request.method === 'POST' && url.pathname === '/api/returns/shopee/confirm') {
    const result = await confirmShopeeReturn(env, options)
    return json(result, cors, result.status === 'error' ? 400 : 200)
  }

  if (request.method === 'POST' && url.pathname === '/api/returns/shopee/offer') {
    const result = await offerShopeeReturn(env, options)
    return json(result, cors, result.status === 'error' ? 400 : 200)
  }

  if (request.method === 'POST' && url.pathname === '/api/returns/shopee/accept-offer') {
    const result = await acceptShopeeReturnOffer(env, options)
    return json(result, cors, result.status === 'error' ? 400 : 200)
  }

  if (request.method === 'POST' && url.pathname === '/api/returns/shopee/dispute') {
    const result = await disputeShopeeReturn(env, options)
    return json(result, cors, result.status === 'error' ? 400 : 200)
  }

  if (request.method === 'POST' && url.pathname === '/api/returns/shopee/cancel-dispute') {
    const result = await cancelShopeeReturnDispute(env, options)
    return json(result, cors, result.status === 'error' ? 400 : 200)
  }

  if (request.method === 'POST' && url.pathname === '/api/returns/shopee/upload-proof') {
    const result = await uploadShopeeReturnProof(env, options)
    return json(result, cors, result.status === 'error' ? 400 : 200)
  }

  if (request.method === 'POST' && url.pathname === '/api/returns/shopee/upload-shipping-proof') {
    const result = await uploadShopeeReturnShippingProof(env, options)
    return json(result, cors, result.status === 'error' ? 400 : 200)
  }

  return json({
    status: 'ok',
    module: 'returns',
    note: 'Core hoàn/trả đã tách riêng cho Shopee Returns và Lazada Reverse. Shop có API đi luồng API thật; shop không có API phải đi browser_sync, import_file_sync hoặc manual_reference. Các KPI tài chính chỉ nên dùng dữ liệu API hoặc file chuẩn hóa đã kiểm tra.',
    endpoints: [
      '/api/returns/shopee/list',
      '/api/returns/shopee/sync',
      '/api/returns/lazada/sync',
      '/api/returns/shopee/impact',
      '/api/returns/shopee/detail?return_sn=...',
      '/api/returns/shopee/reverse-tracking?return_sn=...',
      '/api/returns/shopee/dispute-reasons?return_sn=...',
      '/api/returns/shopee/available-solutions?return_sn=...',
      '/api/returns/shopee/shipping-carrier?return_sn=...',
      '/api/returns/shopee/proof?return_sn=...',
      'POST /api/returns/shopee/confirm',
      'POST /api/returns/shopee/offer',
      'POST /api/returns/shopee/accept-offer',
      'POST /api/returns/shopee/dispute',
      'POST /api/returns/shopee/cancel-dispute',
      'POST /api/returns/shopee/upload-proof',
      'POST /api/returns/shopee/upload-shipping-proof'
    ]
  }, cors)
}
