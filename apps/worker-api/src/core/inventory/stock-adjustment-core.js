import { cleanSkuIdentityText } from '../products/sku-identity-core.js'

function numeric(value, fallback = 0) {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

function hasNumericValue(value) {
  return value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value))
}

function positiveLimit(value, fallback, maximum) {
  const requested = value === null || value === undefined || value === '' ? fallback : numeric(value, fallback)
  return Math.min(Math.max(requested, 1), maximum)
}

function text(value) {
  return cleanSkuIdentityText(value)
}

export function productInternalStock(row = {}) {
  const hasPartitions = hasNumericValue(row.stock_main) || hasNumericValue(row.stock_sub)
  if (hasPartitions) return numeric(row.stock_main) + numeric(row.stock_sub)
  return numeric(row.stock)
}

export function calculateAdjustedStock(currentStock, mode, amount) {
  const current = numeric(currentStock)
  const value = numeric(amount, Number.NaN)
  if (!Number.isFinite(value) || value < 0) throw new Error('Số lượng điều chỉnh không hợp lệ.')
  if (!['set', 'add', 'subtract'].includes(mode)) throw new Error('Kiểu điều chỉnh không hợp lệ.')
  const next = mode === 'set' ? value : (mode === 'add' ? current + value : current - value)
  if (next < 0) throw new Error('Không thể điều chỉnh tồn kho xuống số âm.')
  return next
}

function replacementNumber(value, label) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) throw new Error(`${label} không hợp lệ.`)
  if (parsed < 0) throw new Error(`${label} không được âm.`)
  if (!Number.isInteger(parsed)) throw new Error(`${label} phải là số nguyên.`)
  return parsed
}

export function normalizeStockReplacementChanges(changes = []) {
  if (!Array.isArray(changes) || !changes.length) throw new Error('Chưa có SKU cần điều chỉnh tồn kho.')
  if (changes.length > 100) throw new Error('Chỉ có thể điều chỉnh tối đa 100 SKU trong một lần.')
  const seen = new Set()
  return changes.map((change, index) => {
    const sku = text(change?.sku)
    if (!sku) throw new Error(`Thiếu SKU ở dòng ${index + 1}.`)
    const key = sku.toLocaleLowerCase('vi-VN')
    if (seen.has(key)) throw new Error('Một SKU chỉ được điều chỉnh một lần.')
    seen.add(key)
    const stock_main = replacementNumber(change?.stock_main, `Tồn kho chính dòng ${index + 1}`)
    const stock_sub = replacementNumber(change?.stock_sub, `Tồn kho phụ dòng ${index + 1}`)
    return { sku, stock_main, stock_sub, stock_after: stock_main + stock_sub }
  })
}

export function matchesStockCondition(row = {}, condition = null) {
  if (!condition || !condition.field) return true
  const field = String(condition.field)
  if (!['internal_stock', 'min_stock'].includes(field)) throw new Error('Điều kiện lọc không hỗ trợ.')
  const value = numeric(condition.value, Number.NaN)
  if (!Number.isFinite(value)) throw new Error('Giá trị điều kiện không hợp lệ.')
  const left = numeric(row[field])
  switch (condition.operator || 'lte') {
    case 'eq': return left === value
    case 'lt': return left < value
    case 'lte': return left <= value
    case 'gt': return left > value
    case 'gte': return left >= value
    default: throw new Error('Phép so sánh không hỗ trợ.')
  }
}

export async function ensureStockAdjustmentTables(env) {
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS stock_adjustments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sku TEXT NOT NULL,
      delta REAL NOT NULL,
      stock_before REAL NOT NULL,
      stock_after REAL NOT NULL,
      reason TEXT DEFAULT '',
      source TEXT NOT NULL DEFAULT 'manual_bulk',
      actor_user_id TEXT DEFAULT '',
      sync_result TEXT NOT NULL DEFAULT 'not_applicable',
      sync_detail TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now', '+7 hours'))
    )
  `).run()
  await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_stock_adjustments_created ON stock_adjustments(created_at DESC)').run()
  await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_stock_adjustments_sku ON stock_adjustments(sku, created_at DESC)').run()
}

async function productStockRows(env, options = {}) {
  const requested = [...new Set((options.skus || []).map(text).filter(Boolean))]
  const where = requested.length ? `WHERE sku IN (${requested.map(() => '?').join(',')})` : ''
  const result = await env.DB.prepare(`
    SELECT sku, product_name, stock, stock_main, stock_sub, min_stock
    FROM products
    ${where}
    ORDER BY product_name, sku
  `).bind(...requested).all()
  return (result.results || []).map(row => ({
    ...row,
    sku: text(row.sku),
    product_name: text(row.product_name),
    internal_stock: productInternalStock(row),
    min_stock: numeric(row.min_stock)
  }))
}

function selectedRows(rows, options = {}) {
  return rows.filter(row => matchesStockCondition(row, options.condition))
}

function queryText(value) {
  return String(value || '').trim().toLocaleLowerCase('vi-VN')
}

function hasTextMatch(row, query) {
  if (!query) return true
  return [row.product_name, row.sku].some(value => queryText(value).includes(query))
}

export function pageLowStockProducts(rows = [], options = {}) {
  const limit = positiveLimit(options.limit, 100, 300)
  const offset = Math.max(numeric(options.offset, 0), 0)
  const query = queryText(options.query)
  const matchingRows = rows
    .filter(row => row.internal_stock <= row.min_stock)
    .filter(row => hasTextMatch(row, query))
    .sort((left, right) => (left.internal_stock - left.min_stock) - (right.internal_stock - right.min_stock))
  return {
    total: matchingRows.length,
    limit,
    offset,
    rows: matchingRows.slice(offset, offset + limit)
  }
}

export async function previewStockAdjustments(env, options = {}) {
  const rows = selectedRows(await productStockRows(env, options), options)
  const mode = String(options.mode || 'set')
  const amount = options.amount
  return {
    mode,
    amount: numeric(amount, Number.NaN),
    selected_count: rows.length,
    rows: rows.map(row => {
      const stock_after = calculateAdjustedStock(row.internal_stock, mode, amount)
      return { ...row, stock_before: row.internal_stock, stock_after, delta: stock_after - row.internal_stock }
    })
  }
}

export async function previewStockReplacements(env, options = {}) {
  const changes = normalizeStockReplacementChanges(options.changes)
  const rows = await productStockRows(env, { skus: changes.map(change => change.sku) })
  const rowBySku = new Map(rows.map(row => [row.sku.toLocaleLowerCase('vi-VN'), row]))
  return {
    rows: changes.map(change => {
      const row = rowBySku.get(change.sku.toLocaleLowerCase('vi-VN'))
      if (!row) throw new Error(`Không tìm thấy SKU ${change.sku} trong Kho.`)
      return {
        ...row,
        stock_before: row.internal_stock,
        stock_main_before: hasNumericValue(row.stock_main) ? numeric(row.stock_main) : row.internal_stock,
        stock_sub_before: hasNumericValue(row.stock_sub) ? numeric(row.stock_sub) : 0,
        stock_main: change.stock_main,
        stock_sub: change.stock_sub,
        stock_after: change.stock_after,
        delta: change.stock_after - row.internal_stock
      }
    })
  }
}

export function stockReplacementStatements(env, preview = {}, options = {}) {
  const reason = text(options.reason) || 'Điều chỉnh tồn kho từ danh sách sản phẩm'
  const actor = text(options.actor_user_id) || 'operator'
  const source = text(options.source) || 'manual_card_editor'
  return (preview.rows || []).flatMap(row => [
    env.DB.prepare(`
      UPDATE products
      SET stock = ?, stock_main = ?, stock_sub = ?
      WHERE sku = ?
    `).bind(row.stock_after, row.stock_main, row.stock_sub, row.sku),
    env.DB.prepare(`
      INSERT INTO stock_adjustments
        (sku, delta, stock_before, stock_after, reason, source, actor_user_id, sync_result)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'not_applicable')
    `).bind(row.sku, row.delta, row.stock_before, row.stock_after, reason, source, actor)
  ])
}

export async function applyStockReplacements(env, options = {}) {
  if (!options.allow_internal_write) throw new Error('Kho thật đang tham chiếu ShipXanh; chưa thể sửa tồn nội bộ.')
  await ensureStockAdjustmentTables(env)
  const preview = await previewStockReplacements(env, options)
  await env.DB.batch(stockReplacementStatements(env, preview, options))
  return {
    selected_count: preview.rows.length,
    rows: preview.rows.map(row => ({
      sku: row.sku,
      stock_main: row.stock_main,
      stock_sub: row.stock_sub,
      stock_after: row.stock_after,
      delta: row.delta
    }))
  }
}

export async function applyStockAdjustments(env, options = {}) {
  if (!options.allow_internal_write) throw new Error('Kho thật đang tham chiếu ShipXanh; chưa thể sửa tồn nội bộ.')
  await ensureStockAdjustmentTables(env)
  const preview = await previewStockAdjustments(env, options)
  const reason = text(options.reason) || 'Điều chỉnh tồn kho hàng loạt'
  const actor = text(options.actor_user_id) || 'operator'
  const source = text(options.source) || 'manual_bulk'
  const results = []
  for (const row of preview.rows) {
    await env.DB.prepare(`
      UPDATE products
      SET stock = ?, stock_main = ?, stock_sub = 0
      WHERE sku = ?
    `).bind(row.stock_after, row.stock_after, row.sku).run()
    await env.DB.prepare(`
      INSERT INTO stock_adjustments
        (sku, delta, stock_before, stock_after, reason, source, actor_user_id, sync_result)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'not_applicable')
    `).bind(row.sku, row.delta, row.stock_before, row.stock_after, reason, source, actor).run()
    results.push({ sku: row.sku, stock_after: row.stock_after, delta: row.delta })
  }
  return { selected_count: results.length, rows: results }
}

function historyTime(row = {}) {
  return String(row.updated_at || row.created_at || '')
}

function manualHistoryRow(row = {}) {
  const syncFailed = row.sync_result === 'failed'
  return {
    ...row,
    id: `manual:${row.id}`,
    entry_type: 'manual_adjustment',
    delta: numeric(row.delta),
    stock_before: hasNumericValue(row.stock_before) ? numeric(row.stock_before) : null,
    stock_after: hasNumericValue(row.stock_after) ? numeric(row.stock_after) : null,
    display_status: syncFailed ? 'Đồng bộ chưa thành công' : 'Đã điều chỉnh kho nội bộ',
    display_reason: text(row.reason) || 'Điều chỉnh tồn kho',
    created_at: historyTime(row),
    order_id: '',
    platform: '',
    shop: ''
  }
}

function orderMovementReasonLabel(reason) {
  switch (String(reason || '').toLowerCase()) {
    case 'order_import': return 'Trừ tồn theo đơn hàng'
    case 'external_facebook_order': return 'Trừ tồn theo đơn Facebook'
    case 'off_market_confirmed_sale': return 'Trừ tồn theo đơn bán ngoài sàn'
    default: return 'Biến động tồn kho từ đơn hàng'
  }
}

function orderMovementHistoryRow(row = {}) {
  return {
    ...row,
    id: `movement:${row.movement_key}`,
    entry_type: 'order_movement',
    delta: numeric(row.delta),
    stock_before: null,
    stock_after: null,
    source: 'order_movement',
    sync_result: 'recorded',
    // NEO: Chỉ hiển thị biến động đã được Order/Warehouse ghi nhận, không suy diễn trạng thái đồng bộ sàn.
    display_status: 'Đã ghi nhận từ đơn',
    display_reason: orderMovementReasonLabel(row.reason),
    created_at: historyTime(row)
  }
}

export function mergeStockHistory(manualRows = [], movementRows = [], options = {}) {
  const filter = String(options.filter || 'all')
  const rows = [
    ...manualRows.map(manualHistoryRow),
    ...(filter === 'sync_failed' ? [] : movementRows.map(orderMovementHistoryRow))
  ]
  return rows
    .filter(row => filter !== 'sync_failed' || row.sync_result === 'failed')
    .sort((left, right) => historyTime(right).localeCompare(historyTime(left)))
}

async function hasInventoryMovementTable(env) {
  const row = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'inventory_movements'").first()
  return Boolean(row)
}

async function orderMovementHistoryRows(env, limit) {
  if (!await hasInventoryMovementTable(env)) return []
  const result = await env.DB.prepare(`
    SELECT
      m.key AS movement_key,
      m.order_id,
      m.platform,
      m.shop,
      m.sku,
      m.qty_delta AS delta,
      m.reason,
      m.order_status,
      m.created_at,
      m.updated_at,
      COALESCE(p.product_name, '') AS product_name
    FROM inventory_movements m
    LEFT JOIN products p ON p.sku = m.sku
    WHERE COALESCE(m.qty_delta, 0) <> 0
    ORDER BY COALESCE(m.updated_at, m.created_at) DESC
    LIMIT ?
  `).bind(limit).all()
  return result.results || []
}

export async function listStockAdjustments(env, options = {}) {
  await ensureStockAdjustmentTables(env)
  const filter = String(options.filter || 'all')
  const limit = positiveLimit(options.limit, 50, 200)
  const where = filter === 'sync_failed' ? "WHERE a.sync_result = 'failed'" : ''
  const result = await env.DB.prepare(`
    SELECT a.*, COALESCE(p.product_name, '') AS product_name
    FROM stock_adjustments a
    LEFT JOIN products p ON p.sku = a.sku
    ${where}
    ORDER BY a.id DESC
    LIMIT ?
  `).bind(limit).all()
  // NEO: Lịch sử chỉ đọc hai ledger chuẩn đã có; không tạo bảng phụ hay tự tính biến động trong giao diện.
  const rows = mergeStockHistory(result.results || [], await orderMovementHistoryRows(env, limit), { filter })
  return { filter, total: rows.length, rows: rows.slice(0, limit) }
}

export async function listLowStockProducts(env, options = {}) {
  const rows = await productStockRows(env)
  return pageLowStockProducts(rows, options)
}

export async function updateLowStockThreshold(env, sku, minStock) {
  const safeSku = text(sku)
  const value = numeric(minStock, Number.NaN)
  if (!safeSku) throw new Error('Thiếu mã SKU.')
  if (!Number.isFinite(value) || value < 0) throw new Error('Ngưỡng tồn kho phải là số không âm.')
  const result = await env.DB.prepare('UPDATE products SET min_stock = ? WHERE sku = ?').bind(value, safeSku).run()
  if (!result.meta?.changes) throw new Error('Không tìm thấy SKU cần cập nhật.')
  return { sku: safeSku, min_stock: value }
}
