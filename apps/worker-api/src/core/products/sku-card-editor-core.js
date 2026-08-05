import { cleanSkuIdentityText } from './sku-identity-core.js'
import { ensureManualProductCreateColumns } from './manual-product-create-core.js'
import { getProductCatalogSettings } from './catalog-core.js'
import {
  ensureStockAdjustmentTables,
  previewStockReplacements,
  stockReplacementStatements
} from '../inventory/stock-adjustment-core.js'

const MAX_VARIANTS = 100

export class SkuCardEditorError extends Error {
  constructor(code, message, status = 400) {
    super(message)
    this.code = code
    this.status = status
  }
}

function text(value, limit = 500) {
  return String(value ?? '').trim().slice(0, limit)
}

function sku(value) {
  return cleanSkuIdentityText(value).slice(0, 160)
}

function numberOrNull(value, label = 'Giá trị', integer = false) {
  if (value === null || value === undefined || value === '') return null
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) throw new SkuCardEditorError('INVALID_NUMBER', `${label} không hợp lệ.`)
  if (parsed < 0) throw new SkuCardEditorError('NEGATIVE_NUMBER', `${label} không được âm.`)
  if (integer && !Number.isInteger(parsed)) throw new SkuCardEditorError('INVALID_NUMBER', `${label} phải là số nguyên.`)
  return parsed
}

function storedNumber(value) {
  if (value === null || value === undefined || value === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function parseArray(value) {
  if (Array.isArray(value)) return value
  try {
    const parsed = JSON.parse(String(value || '[]'))
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function cleanList(value, limit = 20, itemLimit = 160) {
  const seen = new Set()
  return (Array.isArray(value) ? value : []).map(item => text(item, itemLimit)).filter(item => {
    const key = item.toLocaleLowerCase('vi-VN')
    if (!item || seen.has(key)) return false
    seen.add(key)
    return true
  }).slice(0, limit)
}

function cleanImages(value) {
  return (Array.isArray(value) ? value : []).map(item => text(item, 2_000_000)).filter(Boolean).slice(0, 8)
}

function cleanGroups(value) {
  return parseArray(value).slice(0, 2).map((group, index) => ({
    name: text(group?.name, 80),
    options: cleanList(group?.options, 30, 80),
    order: Number(group?.order) || index + 1
  })).filter(group => group.name && group.options.length)
}

function bool(value) {
  return value === true || value === 1 || value === '1' || value === 'true'
}

function equal(left, right) {
  return JSON.stringify(left) === JSON.stringify(right)
}

function stockParts(row = {}) {
  const stock = storedNumber(row.stock)
  const rawMain = storedNumber(row.stock_main)
  const rawSub = storedNumber(row.stock_sub)
  if (stock !== null) {
    const stock_sub = rawSub ?? 0
    const stock_main = rawMain ?? Math.max(0, stock - stock_sub)
    return { stock_main, stock_sub, stock_total: stock_main + stock_sub }
  }
  if (rawMain !== null || rawSub !== null) {
    const stock_main = rawMain ?? 0
    const stock_sub = rawSub ?? 0
    return { stock_main, stock_sub, stock_total: stock_main + stock_sub }
  }
  return { stock_main: null, stock_sub: null, stock_total: null }
}

function editorRoot(rows = []) {
  return rows.find(row => !text(row.parent_sku)) || rows[0] || null
}

function variantRows(rows, root) {
  const children = rows.filter(row => text(row.parent_sku) === text(root?.sku))
  return children.length ? children : (root ? [root] : [])
}

function editorProduct(row = {}) {
  const primaryImage = text(row.image_url, 2_000_000) || text(parseArray(row.images)[0], 2_000_000)
  const images = cleanImages([primaryImage, ...parseArray(row.images)])
  return {
    sku: sku(row.sku),
    product_name: text(row.product_name),
    description: text(row.description, 30_000),
    image_url: primaryImage,
    images,
    tags: cleanList(parseArray(row.tags_json)),
    weight_g: storedNumber(row.weight_g),
    length_cm: storedNumber(row.length_cm),
    width_cm: storedNumber(row.width_cm),
    height_cm: storedNumber(row.height_cm),
    variant_groups: cleanGroups(row.variant_groups_json),
    hidden_from_mapping: bool(row.hidden_from_mapping)
  }
}

function editorVariant(row = {}) {
  return {
    sku: sku(row.sku),
    product_name: text(row.product_name),
    image_url: text(row.image_url, 2_000_000),
    sale_price: storedNumber(row.sale_price),
    cost_invoice: storedNumber(row.cost_invoice),
    cost_real: storedNumber(row.cost_real),
    min_stock: storedNumber(row.min_stock),
    hidden_from_mapping: bool(row.hidden_from_mapping),
    ...stockParts(row)
  }
}

export function buildSkuCardEditorReadModel(rows = [], settings = {}) {
  const root = editorRoot(rows)
  if (!root) throw new SkuCardEditorError('PRODUCT_NOT_FOUND', 'Không tìm thấy sản phẩm trong Kho.', 404)
  const variants = variantRows(rows, root).map(editorVariant)
  return {
    product: editorProduct(root),
    variants,
    permissions: {
      can_edit_internal_stock: Number(settings.manual_internal_stock_edit_enabled) === 1
    }
  }
}

export function normalizeSkuCardEditorChanges(input = {}) {
  const output = {}
  if (Object.hasOwn(input, 'product_name')) {
    output.product_name = text(input.product_name, 500)
    if (!output.product_name) throw new SkuCardEditorError('PRODUCT_NAME_REQUIRED', 'Tên sản phẩm là bắt buộc.')
  }
  if (Object.hasOwn(input, 'description')) output.description = text(input.description, 30_000)
  if (Object.hasOwn(input, 'tags')) output.tags = cleanList(input.tags, 20, 80)
  if (Object.hasOwn(input, 'images')) output.images = cleanImages(input.images)
  if (Object.hasOwn(input, 'image_url')) output.image_url = text(input.image_url, 2_000_000)
  for (const field of ['weight_g', 'length_cm', 'width_cm', 'height_cm']) {
    if (Object.hasOwn(input, field)) output[field] = numberOrNull(input[field], field === 'weight_g' ? 'Cân nặng' : 'Kích thước')
  }
  if (Object.hasOwn(input, 'hidden_from_mapping')) output.hidden_from_mapping = bool(input.hidden_from_mapping)
  if (Object.hasOwn(input, 'variants')) {
    if (!Array.isArray(input.variants) || !input.variants.length) throw new SkuCardEditorError('VARIANTS_REQUIRED', 'Cần ít nhất một SKU để lưu.')
    if (input.variants.length > MAX_VARIANTS) throw new SkuCardEditorError('TOO_MANY_VARIANTS', 'Chỉ hỗ trợ tối đa 100 SKU trong một lần lưu.')
    const seen = new Set()
    output.variants = input.variants.map((row, index) => {
      const originalSku = sku(row?.original_sku || row?.sku)
      const variantSku = sku(row?.sku)
      if (!variantSku) throw new SkuCardEditorError('SKU_REQUIRED', `Thiếu SKU ở dòng ${index + 1}.`)
      const key = variantSku.toLocaleLowerCase('vi-VN')
      if (seen.has(key)) throw new SkuCardEditorError('DUPLICATE_SKU', 'Các SKU không được trùng nhau.')
      seen.add(key)
      const variant = { original_sku: originalSku, sku: variantSku }
      if (Object.hasOwn(row || {}, 'sale_price')) variant.sale_price = numberOrNull(row.sale_price, `Giá bán dòng ${index + 1}`)
      if (Object.hasOwn(row || {}, 'cost_invoice')) variant.cost_invoice = numberOrNull(row.cost_invoice, `Giá hóa đơn dòng ${index + 1}`)
      if (Object.hasOwn(row || {}, 'cost_real')) variant.cost_real = numberOrNull(row.cost_real, `Giá vốn thực dòng ${index + 1}`)
      if (Object.hasOwn(row || {}, 'min_stock')) variant.min_stock = numberOrNull(row.min_stock, `Cảnh báo tồn dòng ${index + 1}`, true)
      const hasMain = Object.hasOwn(row || {}, 'stock_main')
      const hasSub = Object.hasOwn(row || {}, 'stock_sub')
      if (hasMain || hasSub) {
        if (!hasMain || !hasSub) throw new SkuCardEditorError('STOCK_PAIR_REQUIRED', `Cần nhập đủ tồn kho chính và phụ ở dòng ${index + 1}.`)
        variant.stock_main = numberOrNull(row.stock_main, `Tồn kho chính dòng ${index + 1}`, true)
        variant.stock_sub = numberOrNull(row.stock_sub, `Tồn kho phụ dòng ${index + 1}`, true)
        if (variant.stock_main === null || variant.stock_sub === null) throw new SkuCardEditorError('STOCK_REQUIRED', `Tồn kho ở dòng ${index + 1} không được để trống.`)
      }
      return variant
    })
  }
  return output
}

function bySku(variants = []) {
  return new Map(variants.map(item => [item.sku.toLocaleLowerCase('vi-VN'), item]))
}

export function summarizeSkuCardEditorChanges(editor = {}, changes = {}, settings = {}) {
  const product = editor.product || {}
  const metadata_changes = []
  for (const field of ['product_name', 'description', 'tags', 'images', 'image_url', 'weight_g', 'length_cm', 'width_cm', 'height_cm', 'hidden_from_mapping']) {
    if (Object.hasOwn(changes, field) && !equal(product[field], changes[field])) metadata_changes.push({ field, before: product[field], after: changes[field] })
  }
  const currentBySku = bySku(editor.variants || [])
  const price_changes = []
  const invoice_cost_changes = []
  const real_cost_changes = []
  const threshold_changes = []
  const stock_changes = []
  const sku_rename_changes = []
  for (const change of changes.variants || []) {
    const originalSku = change.original_sku || change.sku
    const current = currentBySku.get(originalSku.toLocaleLowerCase('vi-VN'))
    if (!current) throw new SkuCardEditorError('SKU_NOT_IN_PRODUCT', `SKU ${originalSku} không thuộc sản phẩm này.`)
    if (current.sku !== change.sku) sku_rename_changes.push({ before: current.sku, after: change.sku })
    if (Object.hasOwn(change, 'sale_price') && !equal(current.sale_price, change.sale_price)) price_changes.push({ sku: change.sku, before: current.sale_price, after: change.sale_price })
    if (Object.hasOwn(change, 'cost_invoice') && !equal(current.cost_invoice, change.cost_invoice)) invoice_cost_changes.push({ sku: change.sku, before: current.cost_invoice, after: change.cost_invoice })
    if (Object.hasOwn(change, 'cost_real') && !equal(current.cost_real, change.cost_real)) real_cost_changes.push({ sku: change.sku, before: current.cost_real, after: change.cost_real })
    if (Object.hasOwn(change, 'min_stock') && !equal(current.min_stock, change.min_stock)) threshold_changes.push({ sku: change.sku, before: current.min_stock, after: change.min_stock })
    if (Object.hasOwn(change, 'stock_main') && (current.stock_main !== change.stock_main || current.stock_sub !== change.stock_sub)) {
      stock_changes.push({
        sku: change.sku,
        stock_main_before: current.stock_main,
        stock_sub_before: current.stock_sub,
        stock_before: current.stock_total,
        stock_main: change.stock_main,
        stock_sub: change.stock_sub,
        stock_after: change.stock_main + change.stock_sub
      })
    }
  }
  return {
    changed: Boolean(metadata_changes.length || price_changes.length || invoice_cost_changes.length || real_cost_changes.length || threshold_changes.length || stock_changes.length || sku_rename_changes.length),
    metadata_changes,
    sku_rename_changes,
    price_changes,
    invoice_cost_changes,
    real_cost_changes,
    threshold_changes,
    stock_changes,
    stock_write_locked: stock_changes.length > 0 && Number(settings.manual_internal_stock_edit_enabled) !== 1
  }
}

function canonicalVersion(editor = {}) {
  return JSON.stringify({ product: editor.product, variants: editor.variants })
}

async function digest(value) {
  const bytes = new TextEncoder().encode(value)
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

async function editorVersion(editor = {}) {
  return digest(canonicalVersion(editor))
}

async function listEditorRows(env, requestedSku) {
  await ensureManualProductCreateColumns(env)
  const selected = await env.DB.prepare(`
    SELECT sku, parent_sku, product_name, description, images, image_url, tags_json,
      weight_g, length_cm, width_cm, height_cm, variant_groups_json, hidden_from_mapping,
      sale_price, cost_invoice, cost_real, stock, stock_main, stock_sub, min_stock, is_parent
    FROM products WHERE sku = ?
  `).bind(requestedSku).first()
  if (!selected) throw new SkuCardEditorError('PRODUCT_NOT_FOUND', 'Không tìm thấy sản phẩm trong Kho.', 404)
  const rootSku = text(selected.parent_sku) || text(selected.sku)
  const result = await env.DB.prepare(`
    SELECT sku, parent_sku, product_name, description, images, image_url, tags_json,
      weight_g, length_cm, width_cm, height_cm, variant_groups_json, hidden_from_mapping,
      sale_price, cost_invoice, cost_real, stock, stock_main, stock_sub, min_stock, is_parent
    FROM products
    WHERE sku = ? OR parent_sku = ?
    ORDER BY CASE WHEN sku = ? THEN 0 ELSE 1 END, product_name COLLATE NOCASE, sku COLLATE NOCASE
  `).bind(rootSku, rootSku, rootSku).all()
  return result.results || []
}

export async function getSkuCardEditor(env, requestedSku) {
  const safeSku = sku(requestedSku)
  if (!safeSku) throw new SkuCardEditorError('SKU_REQUIRED', 'Thiếu SKU sản phẩm.')
  const [rows, settings] = await Promise.all([listEditorRows(env, safeSku), getProductCatalogSettings(env)])
  const editor = buildSkuCardEditorReadModel(rows, settings)
  return { ...editor, version: await editorVersion(editor) }
}

async function prepareEditorPreview(env, input = {}) {
  const editor = await getSkuCardEditor(env, input.sku)
  if (!text(input.base_version, 128) || input.base_version !== editor.version) {
    throw new SkuCardEditorError('EDITOR_STALE', 'Sản phẩm vừa được cập nhật ở nơi khác. Hãy tải lại trước khi lưu.', 409)
  }
  const changes = normalizeSkuCardEditorChanges(input.changes || {})
  const settings = { manual_internal_stock_edit_enabled: editor.permissions.can_edit_internal_stock ? 1 : 0 }
  const summary = summarizeSkuCardEditorChanges(editor, changes, settings)
  if (!summary.changed) throw new SkuCardEditorError('NO_CHANGES', 'Chưa có thay đổi để xem trước.')
  if (summary.stock_write_locked) throw new SkuCardEditorError('STOCK_WRITE_LOCKED', 'Kho nội bộ đang ở chế độ chỉ xem nên chưa thể sửa tồn kho.', 403)
  const confirmation_token = await digest(`${editor.product.sku}|${editor.version}|${JSON.stringify(changes)}`)
  return { editor, changes, summary, confirmation_token }
}

export async function previewSkuCardEditorChanges(env, input = {}) {
  const prepared = await prepareEditorPreview(env, input)
  return {
    mode: 'preview',
    base_version: prepared.editor.version,
    confirmation_token: prepared.confirmation_token,
    marketplace_action: 'none',
    ...prepared
  }
}

function rootUpdateStatement(env, rootSku, changes) {
  const fieldMap = {
    product_name: 'product_name', description: 'description', tags: 'tags_json', images: 'images', image_url: 'image_url',
    weight_g: 'weight_g', length_cm: 'length_cm', width_cm: 'width_cm', height_cm: 'height_cm'
  }
  const assignments = []
  const values = []
  for (const [field, column] of Object.entries(fieldMap)) {
    if (!Object.hasOwn(changes, field)) continue
    assignments.push(`${column} = ?`)
    values.push(['tags', 'images'].includes(field) ? JSON.stringify(changes[field]) : changes[field])
  }
  if (!assignments.length) return null
  return env.DB.prepare(`UPDATE products SET ${assignments.join(', ')} WHERE sku = ?`).bind(...values, rootSku)
}

function directVariantStatements(env, summary = {}) {
  return [
    ...(summary.price_changes || []).map(change => env.DB.prepare('UPDATE products SET sale_price = ? WHERE sku = ?').bind(change.after, change.sku)),
    ...(summary.invoice_cost_changes || []).map(change => env.DB.prepare('UPDATE products SET cost_invoice = ? WHERE sku = ?').bind(change.after, change.sku)),
    ...(summary.real_cost_changes || []).map(change => env.DB.prepare('UPDATE products SET cost_real = ? WHERE sku = ?').bind(change.after, change.sku)),
    ...(summary.threshold_changes || []).map(change => env.DB.prepare('UPDATE products SET min_stock = ? WHERE sku = ?').bind(change.after, change.sku))
  ]
}

function comboItems(value) {
  return parseArray(value).map(item => ({ sku: sku(item?.sku), qty: Number(item?.qty) || 1 })).filter(item => item.sku)
}

async function skuRenameStatements(env, changes = []) {
  if (!changes.length) return []
  const statements = []
  const oldSkus = changes.map(item => item.before)
  const newSkus = changes.map(item => item.after)
  if (new Set(newSkus.map(value => value.toLocaleLowerCase('vi-VN'))).size !== newSkus.length) {
    throw new SkuCardEditorError('DUPLICATE_SKU', 'Các SKU sau khi đổi không được trùng nhau.')
  }
  for (const change of changes) {
    const conflict = await env.DB.prepare('SELECT sku FROM products WHERE sku = ?').bind(change.after).first()
    if (conflict && !oldSkus.some(value => value.toLocaleLowerCase('vi-VN') === change.after.toLocaleLowerCase('vi-VN'))) {
      throw new SkuCardEditorError('SKU_ALREADY_EXISTS', `SKU ${change.after} đã tồn tại trong Kho.`, 409)
    }
  }
  for (const change of changes) {
    const comboRows = await env.DB.prepare(`
      SELECT sku, combo_items FROM products
      WHERE is_combo = 1 AND combo_items LIKE ?
    `).bind(`%${change.before}%`).all()
    for (const combo of comboRows.results || []) {
      const before = comboItems(combo.combo_items)
      const after = before.map(item => item.sku === change.before ? { ...item, sku: change.after } : item)
      if (!equal(before, after)) statements.push(env.DB.prepare('UPDATE products SET combo_items = ? WHERE sku = ?').bind(JSON.stringify(after), combo.sku))
    }
    statements.push(env.DB.prepare('UPDATE products SET parent_sku = ? WHERE parent_sku = ?').bind(change.after, change.before))
    statements.push(env.DB.prepare('UPDATE products SET sku = ? WHERE sku = ?').bind(change.after, change.before))
    statements.push(env.DB.prepare('UPDATE product_variations SET internal_sku = ? WHERE internal_sku = ?').bind(change.after, change.before))
    statements.push(env.DB.prepare('UPDATE sku_alias SET internal_sku = ? WHERE internal_sku = ?').bind(change.after, change.before))
  }
  return statements
}

export async function confirmSkuCardEditorChanges(env, input = {}) {
  if (input.confirmed !== true) throw new SkuCardEditorError('CONFIRMATION_REQUIRED', 'Cần xác nhận trước khi lưu vào Kho.')
  const prepared = await prepareEditorPreview(env, input)
  if (text(input.confirmation_token, 128) !== prepared.confirmation_token) {
    throw new SkuCardEditorError('PREVIEW_EXPIRED', 'Bản xem trước không còn khớp. Hãy xem trước lại trước khi lưu.', 409)
  }
  const rootRename = prepared.summary.sku_rename_changes.find(change => change.before === prepared.editor.product.sku)
  const statements = []
  if (prepared.summary.sku_rename_changes.length) {
    await env.DB.prepare('CREATE TABLE IF NOT EXISTS sku_alias (platform_sku TEXT PRIMARY KEY, internal_sku TEXT)').run()
    statements.push(...await skuRenameStatements(env, prepared.summary.sku_rename_changes))
  }
  const rootStatement = rootUpdateStatement(env, rootRename?.after || prepared.editor.product.sku, prepared.changes)
  if (rootStatement) statements.push(rootStatement)
  if (Object.hasOwn(prepared.changes, 'hidden_from_mapping')) {
    const targetRootSku = rootRename?.after || prepared.editor.product.sku
    statements.push(env.DB.prepare('UPDATE products SET hidden_from_mapping = ? WHERE sku = ? OR parent_sku = ?')
      .bind(prepared.changes.hidden_from_mapping ? 1 : 0, targetRootSku, targetRootSku))
  }
  statements.push(...directVariantStatements(env, prepared.summary))
  if (prepared.summary.stock_changes.length) {
    await ensureStockAdjustmentTables(env)
    const preview = await previewStockReplacements(env, { changes: prepared.summary.stock_changes })
    statements.push(...stockReplacementStatements(env, preview, {
      source: 'manual_card_editor',
      reason: 'Điều chỉnh từ thẻ sản phẩm'
    }))
  }
  if (statements.length) await env.DB.batch(statements)
  return {
    mode: 'confirmed',
    marketplace_action: 'none',
    write_count: statements.length,
    editor: await getSkuCardEditor(env, rootRename?.after || prepared.editor.product.sku)
  }
}
