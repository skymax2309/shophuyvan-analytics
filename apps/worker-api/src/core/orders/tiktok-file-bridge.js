// TikTok file bridge (SHV-TIKTOK-API-BRIDGE-20261116).
// Validates + parses a Seller Center order-report CSV into import-orders-v2
// payloads. Reuses the R04 TikTok revenue mapping (total_price ->
// revenue/raw_revenue) and the adapter's status mapping via
// tiktokOrderToImportPayload. Read-only reference behaviour of the Python
// parser/importer is preserved: this bridge does NOT rewrite the Python
// parser, does NOT touch Chrome, and does NOT write to D1 itself — the
// caller POSTs the returned payload to /api/import-orders-v2.
//
// Safety rules:
//   - Never overwrite a newer record with an older file: a row whose
//     source_updated_at is older than the existing D1 row is skipped
//     (filterStaleFileOrders) and reported, never applied.
//   - Dedupe within the file: same order_id keeps the newest
//     source_updated_at only.
//   - Bad files fail with clear per-row errors; no partial silent import.
//   - Synthetic CSV fixtures live under the RunId only, never committed.

import { tiktokOrderToImportPayload, TIKTOK_SOURCE_MODES } from './tiktok-order-source.js'

export const TIKTOK_FILE_BRIDGE_SOURCE = 'tiktok_file_bridge'

const REQUIRED_COLUMNS = ['order_id', 'total_price', 'order_date', 'order_status']

function cleanText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim()
}

function parseCsvLine(line) {
  const fields = []
  let current = ''
  let inQuotes = false
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') { current += '"'; i += 1 } else { inQuotes = false }
      } else { current += ch }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      fields.push(current)
      current = ''
    } else {
      current += ch
    }
  }
  fields.push(current)
  return fields.map((field) => cleanText(field))
}

function parseTimestampMs(value) {
  const text = cleanText(value)
  if (!text) return null
  const ms = Date.parse(text.replace(' ', 'T'))
  return Number.isFinite(ms) ? ms : null
}

// Compare source_updated_at values. Returns -1/0/1 (a vs b); unparseable or
// missing timestamps sort as oldest (fail closed: an undated file row never
// overwrites a dated D1 row).
export function compareSourceUpdatedAt(a, b) {
  const aMs = parseTimestampMs(a)
  const bMs = parseTimestampMs(b)
  if (aMs === null && bMs === null) return 0
  if (aMs === null) return -1
  if (bMs === null) return 1
  if (aMs === bMs) return 0
  return aMs < bMs ? -1 : 1
}

export function parseTikTokOrderCsv(text, options = {}) {
  const shop = cleanText(options.shop || '')
  const raw = String(text ?? '')
  const lines = raw.split(/\r?\n/).filter((line) => line.trim() !== '')
  const errors = []
  const orders = []
  if (!lines.length) {
    return { orders, items: [], errors: [{ row: 0, error: 'empty_file' }], shop, sourceMode: TIKTOK_SOURCE_MODES.FILE_IMPORT }
  }
  const header = parseCsvLine(lines[0]).map((name) => name.toLowerCase())
  const missing = REQUIRED_COLUMNS.filter((col) => !header.includes(col))
  if (missing.length) {
    return { orders, items: [], errors: [{ row: 1, error: 'missing_columns', columns: missing }], shop, sourceMode: TIKTOK_SOURCE_MODES.FILE_IMPORT }
  }
  const index = {}
  header.forEach((name, i) => { index[name] = i })
  const get = (fields, name) => fields[index[name]] ?? ''
  for (let lineNo = 2; lineNo <= lines.length; lineNo += 1) {
    const fields = parseCsvLine(lines[lineNo - 1])
    const orderId = get(fields, 'order_id')
    const totalPrice = get(fields, 'total_price')
    const orderDate = get(fields, 'order_date')
    const orderStatus = get(fields, 'order_status')
    if (!orderId) { errors.push({ row: lineNo, error: 'missing_order_id' }); continue }
    if (!orderDate) { errors.push({ row: lineNo, order_id: orderId, error: 'missing_order_date' }); continue }
    if (!orderStatus) { errors.push({ row: lineNo, order_id: orderId, error: 'missing_order_status' }); continue }
    const itemsRaw = get(fields, 'items')
    let items = []
    if (itemsRaw) {
      try {
        const parsed = JSON.parse(itemsRaw)
        items = Array.isArray(parsed) ? parsed : []
      } catch {
        errors.push({ row: lineNo, order_id: orderId, error: 'invalid_items_json' })
        continue
      }
    } else {
      const sku = get(fields, 'sku')
      if (sku) {
        items = [{
          sku,
          product_name: get(fields, 'product_name'),
          qty: Number(get(fields, 'qty') || 1) || 1,
          sale_price: Number(get(fields, 'sale_price') || 0) || 0
        }]
      }
    }
    orders.push({
      order_id: orderId,
      platform: 'tiktok',
      shop,
      order_date: orderDate,
      order_status: orderStatus.toUpperCase(),
      total_price: totalPrice,
      order_type: cleanText(get(fields, 'order_type') || '').toLowerCase(),
      cancel_reason: get(fields, 'cancel_reason'),
      return_status: get(fields, 'return_status'),
      refund_status: get(fields, 'refund_status'),
      fee_platform: Number(get(fields, 'fee_platform') || 0) || 0,
      tracking_number: get(fields, 'tracking_number'),
      shipping_carrier: get(fields, 'shipping_carrier'),
      customer_name: get(fields, 'customer_name'),
      buyer_username: get(fields, 'buyer_username'),
      source_updated_at: get(fields, 'source_updated_at'),
      items
    })
  }
  return { orders, items: orders.flatMap((o) => o.items.map((i) => ({ ...i, order_id: o.order_id }))), errors, shop, sourceMode: TIKTOK_SOURCE_MODES.FILE_IMPORT }
}

// Within-file dedupe: same order_id keeps only the newest source_updated_at.
export function dedupeTikTokFileOrders(orders = []) {
  const byId = new Map()
  let duplicates = 0
  for (const order of orders) {
    const id = cleanText(order?.order_id)
    if (!id) continue
    const existing = byId.get(id)
    if (!existing) { byId.set(id, order); continue }
    duplicates += 1
    if (compareSourceUpdatedAt(order.source_updated_at, existing.source_updated_at) > 0) {
      byId.set(id, order)
    }
  }
  return { orders: [...byId.values()], duplicates }
}

// Stale guard: drop file rows older than the D1 row for the same order_id.
// `existingById` maps order_id -> { source_updated_at }. A file row with no
// timestamp never overwrites a dated D1 row; a file row newer-or-equal is kept.
export function filterStaleTikTokFileOrders(orders = [], existingById = new Map()) {
  const kept = []
  const skipped = []
  for (const order of orders) {
    const id = cleanText(order?.order_id)
    const existing = existingById.get(id)
    if (!existing) { kept.push(order); continue }
    const cmp = compareSourceUpdatedAt(order.source_updated_at, existing.source_updated_at)
    if (cmp < 0) {
      skipped.push({ order_id: id, error: 'stale_file_row', file_updated_at: cleanText(order.source_updated_at), d1_updated_at: cleanText(existing.source_updated_at) })
    } else {
      kept.push(order)
    }
  }
  return { kept, skipped }
}

// Full bridge: parse -> dedupe -> stale-guard -> import payloads.
// Returns { payload: { orders, items, source_mode, source_detail,
// source_updated_at }, errors, skipped, duplicates, counts }.
// `existingById` is optional; when omitted the stale guard is skipped and
// the caller must apply it (or accept first-write).
export function buildTikTokFileImportPayload(csvText, options = {}) {
  const shop = cleanText(options.shop || '')
  const parsed = parseTikTokOrderCsv(csvText, { shop })
  if (parsed.errors.length && !parsed.orders.length) {
    return { payload: null, errors: parsed.errors, skipped: [], duplicates: 0, counts: { parsed: 0, kept: 0, skipped: 0, items: 0 } }
  }
  const deduped = dedupeTikTokFileOrders(parsed.orders)
  const existingById = options.existingById instanceof Map ? options.existingById : new Map()
  const guarded = existingById.size
    ? filterStaleTikTokFileOrders(deduped.orders, existingById)
    : { kept: deduped.orders, skipped: [] }
  const orders = []
  const items = []
  let missingTotalPrice = 0
  for (const order of guarded.kept) {
    const mapped = tiktokOrderToImportPayload(order, { sourceMode: TIKTOK_SOURCE_MODES.FILE_IMPORT, shop })
    orders.push(mapped.order)
    items.push(...mapped.items)
    if (mapped.missing_total_price) missingTotalPrice += 1
  }
  return {
    payload: orders.length
      ? {
          orders,
          items,
          mode: 'file_import',
          platform: 'tiktok',
          shop,
          source_mode: 'import_file_sync',
          source_detail: 'tiktok_file_import',
          source_updated_at: new Date().toISOString()
        }
      : null,
    errors: parsed.errors,
    skipped: guarded.skipped,
    duplicates: deduped.duplicates,
    missing_total_price: missingTotalPrice,
    counts: { parsed: parsed.orders.length, kept: orders.length, skipped: guarded.skipped.length, items: items.length }
  }
}
