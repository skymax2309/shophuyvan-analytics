import { cleanSkuIdentityText } from './sku-identity-core.js'
import { ManualProductCreateError, ensureManualProductCreateColumns } from './manual-product-create-core.js'

const BLOCKED_VALUES = new Set(['default', 'test', 'sku mặc định', 'tên sản phẩm mặc định'])

function text(value, limit = 500) {
  return String(value ?? '').trim().slice(0, limit)
}

function sku(value) {
  return cleanSkuIdentityText(value).slice(0, 160)
}

function nullableNumber(value, label) {
  if (value === null || value === undefined || value === '') return null
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed < 0) throw new ManualProductCreateError('INVALID_NUMBER', `${label} không hợp lệ.`)
  return parsed
}

function cleanList(values, limit = 20) {
  const seen = new Set()
  const output = []
  for (const value of Array.isArray(values) ? values : []) {
    const item = text(value, 80)
    const key = item.toLocaleLowerCase('vi-VN')
    if (!item || seen.has(key)) continue
    seen.add(key)
    output.push(item)
    if (output.length >= limit) break
  }
  return output
}

function cleanImages(values) {
  return (Array.isArray(values) ? values : []).map(value => text(value, 2_000_000)).filter(Boolean).slice(0, 8)
}

function imageList(value) {
  try {
    return cleanImages(JSON.parse(String(value || '[]')))
  } catch {
    return []
  }
}

function storedNumber(value) {
  if (value === null || value === undefined || value === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function aggregateKnown(values) {
  return values.every(value => value !== null) ? values.reduce((total, value) => total + value, 0) : null
}

export function summarizeManualComboComponents(components = []) {
  const normalized = components.map(item => ({
    qty: Number(item?.qty) || 0,
    sale_price: storedNumber(item?.sale_price),
    cost_invoice: storedNumber(item?.cost_invoice),
    cost_real: storedNumber(item?.cost_real),
    stock_total: storedNumber(item?.stock_total)
  }))
  const stockCandidates = normalized.map(item => item.qty > 0 && item.stock_total !== null
    ? Math.floor(item.stock_total / item.qty)
    : null)
  return {
    sale_price: aggregateKnown(normalized.map(item => item.sale_price === null ? null : item.sale_price * item.qty)),
    cost_invoice: aggregateKnown(normalized.map(item => item.cost_invoice === null ? null : item.cost_invoice * item.qty)),
    cost_real: aggregateKnown(normalized.map(item => item.cost_real === null ? null : item.cost_real * item.qty)),
    stock_total: stockCandidates.every(value => value !== null) ? Math.min(...stockCandidates) : null
  }
}

function normalizeComponents(values, comboSku) {
  const merged = new Map()
  for (const item of Array.isArray(values) ? values : []) {
    const componentSku = sku(item?.sku)
    const quantity = Number(item?.qty)
    if (!componentSku) throw new ManualProductCreateError('COMPONENT_SKU_REQUIRED', 'Mỗi thành phần cần có SKU.')
    if (!Number.isInteger(quantity) || quantity <= 0) throw new ManualProductCreateError('COMPONENT_QTY_INVALID', 'Số lượng mỗi thành phần phải là số nguyên lớn hơn 0.')
    if (componentSku.toLocaleLowerCase('vi-VN') === comboSku.toLocaleLowerCase('vi-VN')) {
      throw new ManualProductCreateError('COMBO_SELF_REFERENCE', 'Combo không được tự chứa chính SKU của mình.')
    }
    merged.set(componentSku, (merged.get(componentSku) || 0) + quantity)
  }
  const components = [...merged.entries()].map(([componentSku, qty]) => ({ sku: componentSku, qty }))
  if (!components.length) throw new ManualProductCreateError('COMPONENT_REQUIRED', 'Combo cần ít nhất một SKU thành phần.')
  if (components.length > 50) throw new ManualProductCreateError('TOO_MANY_COMPONENTS', 'Combo chỉ hỗ trợ tối đa 50 SKU thành phần.')
  return components
}

export function normalizeManualComboCreatePayload(input = {}) {
  const productName = text(input.product_name, 500)
  const comboSku = sku(input.sku)
  if (!productName || BLOCKED_VALUES.has(productName.toLocaleLowerCase('vi-VN'))) {
    throw new ManualProductCreateError('PRODUCT_NAME_REQUIRED', 'Tên sản phẩm Combo là bắt buộc.')
  }
  if (!comboSku || BLOCKED_VALUES.has(comboSku.toLocaleLowerCase('vi-VN'))) {
    throw new ManualProductCreateError('COMBO_SKU_REQUIRED', 'SKU Combo là bắt buộc.')
  }
  const images = cleanImages(input.images)
  const imageUrl = text(input.image_url, 2_000_000) || images[0] || ''
  return {
    sku: comboSku,
    product_name: productName,
    description: text(input.description, 30_000),
    image_url: imageUrl,
    images,
    sale_price: nullableNumber(input.sale_price, 'Giá bán'),
    tags: cleanList(input.tags),
    components: normalizeComponents(input.components, comboSku)
  }
}

async function componentRows(env, components) {
  const placeholders = components.map(() => '?').join(', ')
  const result = await env.DB.prepare(`
    SELECT sku, product_name, is_combo, sale_price, cost_invoice, cost_real, stock, stock_main, stock_sub, image_url, images
    FROM products WHERE sku IN (${placeholders})
  `).bind(...components.map(item => item.sku)).all()
  const rows = result.results || []
  const bySku = new Map(rows.map(row => [String(row.sku || ''), row]))
  const missing = components.filter(item => !bySku.has(item.sku)).map(item => item.sku)
  if (missing.length) throw new ManualProductCreateError('COMPONENT_NOT_FOUND', `Không tìm thấy SKU thành phần: ${missing.join(', ')}.`, 404)
  const nested = components.filter(item => Number(bySku.get(item.sku)?.is_combo || 0) === 1).map(item => item.sku)
  if (nested.length) throw new ManualProductCreateError('NESTED_COMBO_NOT_ALLOWED', `SKU Combo không thể dùng làm thành phần: ${nested.join(', ')}.`)
  return components.map(item => {
    const row = bySku.get(item.sku) || {}
    const stockMain = storedNumber(row.stock_main)
    const stockSub = storedNumber(row.stock_sub)
    const stock = storedNumber(row.stock)
    const stock_total = stock !== null ? stock : (stockMain !== null || stockSub !== null ? (stockMain || 0) + (stockSub || 0) : null)
    return {
      ...item,
      product_name: String(row.product_name || item.sku),
      image_url: text(row.image_url, 2_000_000) || imageList(row.images)[0] || '',
      sale_price: storedNumber(row.sale_price),
      cost_invoice: storedNumber(row.cost_invoice),
      cost_real: storedNumber(row.cost_real),
      stock_total
    }
  })
}

export async function previewManualComboCreate(env, input = {}) {
  const combo = normalizeManualComboCreatePayload(input)
  const components = await componentRows(env, combo.components)
  const derived = summarizeManualComboComponents(components)
  return {
    combo,
    components,
    summary: {
      sku: combo.sku,
      product_name: combo.product_name,
      component_count: components.length,
      total_component_quantity: components.reduce((total, item) => total + item.qty, 0),
      sale_price: combo.sale_price ?? derived.sale_price,
      sale_price_source: combo.sale_price === null ? 'component_formula' : 'manual_override',
      cost_invoice: derived.cost_invoice,
      cost_real: derived.cost_real,
      stock_total: derived.stock_total,
      marketplace_action: 'none',
      warehouse_action: 'create_internal_combo'
    }
  }
}

export async function createManualComboInWarehouse(env, input = {}) {
  const { combo, components, summary } = await previewManualComboCreate(env, input)
  await ensureManualProductCreateColumns(env)
  const existing = await env.DB.prepare('SELECT sku FROM products WHERE sku = ?').bind(combo.sku).first()
  if (existing) throw new ManualProductCreateError('SKU_ALREADY_EXISTS', `SKU đã có trong Kho: ${combo.sku}.`, 409)

  await env.DB.prepare(`
    INSERT INTO products (
      sku, product_name, parent_sku, is_parent, description, images, image_url,
      cost_invoice, cost_real, stock, stock_main, stock_sub, min_stock,
      sale_price, is_combo, combo_items, tags_json, variant_groups_json
    ) VALUES (?, ?, NULL, 0, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, NULL, ?, 1, ?, ?, '[]')
  `).bind(
    combo.sku, combo.product_name, combo.description, JSON.stringify(combo.images), combo.image_url,
    combo.sale_price, JSON.stringify(combo.components), JSON.stringify(combo.tags)
  ).run()

  return { ...summary, created_skus: [combo.sku], components, write_count: 1 }
}
