import { cleanSkuIdentityText } from './sku-identity-core.js'

const BLOCKED_VALUES = new Set(['default', 'test', 'sku mặc định', 'tên sản phẩm mặc định'])
const MAX_VARIANTS = 100

export class ManualProductCreateError extends Error {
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

function isBlocked(value) {
  return BLOCKED_VALUES.has(String(value || '').trim().toLowerCase())
}

function nullableNumber(value, label, options = {}) {
  if (value === null || value === undefined || value === '') return null
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) throw new ManualProductCreateError('INVALID_NUMBER', `${label} không hợp lệ.`)
  if (options.integer && !Number.isInteger(parsed)) throw new ManualProductCreateError('INVALID_NUMBER', `${label} phải là số nguyên.`)
  if (parsed < 0) throw new ManualProductCreateError('NEGATIVE_NUMBER', `${label} không được âm.`)
  return parsed
}

function cleanList(value, limit = 20, itemLimit = 100) {
  const source = Array.isArray(value) ? value : []
  const seen = new Set()
  const result = []
  for (const raw of source) {
    const item = text(raw, itemLimit)
    const key = item.toLocaleLowerCase('vi-VN')
    if (!item || seen.has(key)) continue
    seen.add(key)
    result.push(item)
    if (result.length >= limit) break
  }
  return result
}

function cleanImages(value) {
  const source = Array.isArray(value) ? value : []
  return source
    .map(item => text(item, 2_000_000))
    .filter(Boolean)
    .slice(0, 8)
}

function cleanGroups(value) {
  const source = Array.isArray(value) ? value : []
  if (source.length > 2) throw new ManualProductCreateError('TOO_MANY_GROUPS', 'Chỉ hỗ trợ tối đa hai nhóm phân loại.')
  const groups = source.map((group, index) => ({
    name: text(group?.name, 80),
    options: cleanList(group?.options, 30, 80),
    order: index + 1
  })).filter(group => group.name || group.options.length)
  if (groups.some(group => !group.name || !group.options.length)) {
    throw new ManualProductCreateError('INVALID_VARIANT_GROUP', 'Mỗi nhóm phân loại cần có tên và ít nhất một lựa chọn.')
  }
  return groups
}

function totalStock(main, sub) {
  if (main === null || sub === null) return null
  return main + sub
}

function normalizeVariant(raw, index, productName, hasVariants) {
  const variantSku = sku(raw?.sku)
  const variantName = text(raw?.variant_name, 180)
  if (!variantSku) throw new ManualProductCreateError('SKU_REQUIRED', `SKU ở dòng ${index + 1} là bắt buộc.`)
  if (isBlocked(variantSku)) throw new ManualProductCreateError('SKU_BLOCKED', `SKU ở dòng ${index + 1} chưa hợp lệ.`)
  if (hasVariants && !variantName) throw new ManualProductCreateError('VARIANT_NAME_REQUIRED', `Tên phân loại ở dòng ${index + 1} là bắt buộc.`)
  if (isBlocked(variantName)) throw new ManualProductCreateError('VARIANT_NAME_BLOCKED', `Tên phân loại ở dòng ${index + 1} chưa hợp lệ.`)
  const stockMain = nullableNumber(raw?.stock_main, `Kho chính dòng ${index + 1}`, { integer: true })
  const stockSub = nullableNumber(raw?.stock_sub, `Kho phụ dòng ${index + 1}`, { integer: true })
  return {
    sku: variantSku,
    variant_name: variantName || productName,
    image_url: text(raw?.image_url, 2_000_000),
    sale_price: nullableNumber(raw?.sale_price, `Giá bán dòng ${index + 1}`),
    cost_invoice: nullableNumber(raw?.cost_invoice, `Vốn hóa đơn dòng ${index + 1}`),
    cost_real: nullableNumber(raw?.cost_real, `Vốn thực dòng ${index + 1}`),
    stock_main: stockMain,
    stock_sub: stockSub,
    stock: totalStock(stockMain, stockSub),
    min_stock: nullableNumber(raw?.min_stock, `Cảnh báo tồn dòng ${index + 1}`, { integer: true })
  }
}

export function normalizeManualProductCreatePayload(input = {}) {
  const productName = text(input.product_name, 500)
  const parentSku = sku(input.parent_sku)
  if (!productName) throw new ManualProductCreateError('PRODUCT_NAME_REQUIRED', 'Tên sản phẩm là bắt buộc.')
  if (isBlocked(productName)) throw new ManualProductCreateError('PRODUCT_NAME_BLOCKED', 'Tên sản phẩm chưa hợp lệ.')
  if (!parentSku) throw new ManualProductCreateError('PARENT_SKU_REQUIRED', 'SKU sản phẩm là bắt buộc.')
  if (isBlocked(parentSku)) throw new ManualProductCreateError('PARENT_SKU_BLOCKED', 'SKU sản phẩm chưa hợp lệ.')

  const variantGroups = cleanGroups(input.variant_groups)
  const hasVariants = variantGroups.length > 0
  const rawVariants = Array.isArray(input.variants) ? input.variants : []
  if (!rawVariants.length) throw new ManualProductCreateError('VARIANT_REQUIRED', 'Cần ít nhất một SKU để lưu vào kho.')
  if (rawVariants.length > MAX_VARIANTS) throw new ManualProductCreateError('TOO_MANY_VARIANTS', `Chỉ hỗ trợ tối đa ${MAX_VARIANTS} SKU trong một lần lưu.`)
  if (!hasVariants && rawVariants.length !== 1) {
    throw new ManualProductCreateError('SINGLE_SKU_REQUIRED', 'Sản phẩm không có phân loại chỉ được có một SKU.')
  }

  const variants = rawVariants.map((variant, index) => normalizeVariant(variant, index, productName, hasVariants))
  const keys = new Set()
  for (const variant of variants) {
    const key = variant.sku.toLocaleLowerCase('vi-VN')
    if (keys.has(key)) throw new ManualProductCreateError('DUPLICATE_SKU', 'Các SKU phân loại không được trùng nhau.')
    keys.add(key)
  }
  if (hasVariants && keys.has(parentSku.toLocaleLowerCase('vi-VN'))) {
    throw new ManualProductCreateError('PARENT_SKU_CONFLICT', 'SKU sản phẩm không được trùng SKU phân loại.')
  }
  if (!hasVariants && variants[0].sku.toLocaleLowerCase('vi-VN') !== parentSku.toLocaleLowerCase('vi-VN')) {
    throw new ManualProductCreateError('SINGLE_SKU_MISMATCH', 'SKU của dòng sản phẩm cần khớp với SKU sản phẩm.')
  }

  const images = cleanImages(input.images)
  const mainImage = text(input.image_url, 2_000_000) || images[0] || ''
  const packageData = {
    weight_g: nullableNumber(input.weight_g, 'Cân nặng'),
    length_cm: nullableNumber(input.length_cm, 'Chiều dài'),
    width_cm: nullableNumber(input.width_cm, 'Chiều rộng'),
    height_cm: nullableNumber(input.height_cm, 'Chiều cao')
  }

  return {
    parent_sku: parentSku,
    product_name: productName,
    description: text(input.description, 30_000),
    video_url: text(input.video_url, 2_000),
    image_url: mainImage,
    images,
    tags: cleanList(input.tags, 20, 80),
    ...packageData,
    variant_groups: variantGroups,
    has_variants: hasVariants,
    variants
  }
}

export function buildManualProductCreatePreview(input = {}) {
  const product = normalizeManualProductCreatePayload(input)
  return {
    product,
    summary: {
      parent_sku: product.parent_sku,
      product_name: product.product_name,
      sku_count: product.variants.length,
      has_variants: product.has_variants,
      tags_count: product.tags.length,
      image_count: product.images.length + (product.image_url && !product.images.includes(product.image_url) ? 1 : 0),
      marketplace_action: 'none',
      warehouse_action: 'create_internal_product'
    }
  }
}

async function addColumnIfMissing(env, definition) {
  try {
    await env.DB.prepare(`ALTER TABLE products ADD COLUMN ${definition}`).run()
  } catch (error) {
    const message = String(error?.message || '').toLowerCase()
    if (!message.includes('duplicate column') && !message.includes('already exists')) throw error
  }
}

export async function ensureManualProductCreateColumns(env) {
  await addColumnIfMissing(env, "tags_json TEXT DEFAULT '[]'")
  await addColumnIfMissing(env, 'weight_g REAL')
  await addColumnIfMissing(env, 'length_cm REAL')
  await addColumnIfMissing(env, 'width_cm REAL')
  await addColumnIfMissing(env, 'height_cm REAL')
  await addColumnIfMissing(env, 'sale_price REAL')
  await addColumnIfMissing(env, "variant_groups_json TEXT DEFAULT '[]'")
}

function productStatement(env, row) {
  return env.DB.prepare(`
    INSERT INTO products (
      sku, product_name, parent_sku, is_parent, description, video_url, images, image_url,
      cost_invoice, cost_real, stock, stock_main, stock_sub, min_stock, sale_price,
      tags_json, weight_g, length_cm, width_cm, height_cm, variant_groups_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    row.sku, row.product_name, row.parent_sku, row.is_parent, row.description, row.video_url,
    JSON.stringify(row.images), row.image_url, row.cost_invoice, row.cost_real, row.stock,
    row.stock_main, row.stock_sub, row.min_stock, row.sale_price, JSON.stringify(row.tags),
    row.weight_g, row.length_cm, row.width_cm, row.height_cm, JSON.stringify(row.variant_groups)
  )
}

export async function createManualProductInWarehouse(env, input = {}) {
  const { product, summary } = buildManualProductCreatePreview(input)
  await ensureManualProductCreateColumns(env)
  const skuList = product.has_variants ? [product.parent_sku, ...product.variants.map(item => item.sku)] : [product.parent_sku]
  const placeholders = skuList.map(() => '?').join(', ')
  const exists = await env.DB.prepare(`SELECT sku FROM products WHERE sku IN (${placeholders})`).bind(...skuList).all()
  const duplicateSkus = (exists?.results || []).map(row => row.sku)
  if (duplicateSkus.length) {
    throw new ManualProductCreateError('SKU_ALREADY_EXISTS', `SKU đã có trong Kho: ${duplicateSkus.join(', ')}.`, 409)
  }

  const statements = []
  if (product.has_variants) {
    statements.push(productStatement(env, {
      sku: product.parent_sku,
      product_name: product.product_name,
      parent_sku: null,
      is_parent: 1,
      description: product.description,
      video_url: product.video_url,
      images: product.images,
      image_url: product.image_url,
      cost_invoice: null,
      cost_real: null,
      stock: null,
      stock_main: null,
      stock_sub: null,
      min_stock: null,
      sale_price: null,
      tags: product.tags,
      weight_g: product.weight_g,
      length_cm: product.length_cm,
      width_cm: product.width_cm,
      height_cm: product.height_cm,
      variant_groups: product.variant_groups
    }))
  }

  for (const variant of product.variants) {
    const isSingleProduct = !product.has_variants
    statements.push(productStatement(env, {
      sku: variant.sku,
      product_name: isSingleProduct ? product.product_name : variant.variant_name,
      parent_sku: isSingleProduct ? null : product.parent_sku,
      is_parent: 0,
      description: product.description,
      video_url: product.video_url,
      images: product.images,
      image_url: variant.image_url || product.image_url,
      cost_invoice: variant.cost_invoice,
      cost_real: variant.cost_real,
      stock: variant.stock,
      stock_main: variant.stock_main,
      stock_sub: variant.stock_sub,
      min_stock: variant.min_stock,
      sale_price: variant.sale_price,
      tags: isSingleProduct ? product.tags : [],
      weight_g: isSingleProduct ? product.weight_g : null,
      length_cm: isSingleProduct ? product.length_cm : null,
      width_cm: isSingleProduct ? product.width_cm : null,
      height_cm: isSingleProduct ? product.height_cm : null,
      variant_groups: isSingleProduct ? product.variant_groups : []
    }))
  }
  await env.DB.batch(statements)
  return { ...summary, created_skus: skuList, write_count: statements.length }
}
