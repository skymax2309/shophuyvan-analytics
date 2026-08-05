import { listMarketplaceShopCapabilities } from '../marketplace/shop-capability-core.js'

function text(value) {
  return String(value ?? '').trim()
}

function numberOrNull(value) {
  if (value === null || value === undefined || text(value) === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function apiShopKey(shop) {
  return `shopee|${text(shop).toLowerCase()}`
}

function candidateCompare(left, right) {
  return text(right.source_updated_at).localeCompare(text(left.source_updated_at))
    || text(left.shop).localeCompare(text(right.shop), 'vi')
    || text(left.platform_sku).localeCompare(text(right.platform_sku), 'vi')
}

async function addProductColumnIfMissing(env, definition) {
  try {
    await env.DB.prepare(`ALTER TABLE products ADD COLUMN ${definition}`).run()
  } catch (error) {
    const message = String(error?.message || '').toLowerCase()
    if (!message.includes('duplicate column') && !message.includes('already exists')) throw error
  }
}

async function productRowsBySku(env, skus = []) {
  const rows = []
  for (let index = 0; index < skus.length; index += 80) {
    const chunk = skus.slice(index, index + 80)
    if (!chunk.length) continue
    const placeholders = chunk.map(() => '?').join(', ')
    const result = await env.DB.prepare(`
      SELECT sku, sale_price, sale_price_source_platform, sale_price_source_shop, sale_price_source_updated_at
      FROM products
      WHERE sku IN (${placeholders})
    `).bind(...chunk).all()
    rows.push(...(result.results || []))
  }
  return rows
}

/** Giá hiện hành: giá khuyến mãi dương nếu có, nếu không là giá gốc từ Shopee. */
export function currentShopeePrice(row = {}) {
  const original = numberOrNull(row.price)
  if (original === null) return null
  const promotion = numberOrNull(row.discount_price)
  return promotion !== null && promotion > 0 ? promotion : original
}

export function apiShopKeys(rows = []) {
  const keys = new Set()
  for (const row of rows) {
    if (text(row.platform).toLowerCase() !== 'shopee') continue
    if (row.capability_mode !== 'api_active' || Number(row.supports_product_sync) !== 1) continue
    for (const alias of [row.shop_name, row.user_name, row.api_shop_id]) {
      const key = apiShopKey(alias)
      if (key !== 'shopee|') keys.add(key)
    }
  }
  return keys
}

/** Chỉ dùng variation Shopee đã map từ shop có Open Platform API đang hoạt động. */
export function filterOfficialShopeeVariationRows(rows = [], activeShopKeys = new Set()) {
  return rows.filter((row) => (
    text(row.platform).toLowerCase() === 'shopee'
    && text(row.map_status).toUpperCase() === 'MAPPED'
    && text(row.internal_sku)
    && activeShopKeys.has(apiShopKey(row.shop))
    && currentShopeePrice(row) !== null
  ))
}

export function chooseShopeeWarehousePriceRows(rows = []) {
  const candidates = new Map()
  for (const row of rows) {
    const sku = text(row.internal_sku)
    const salePrice = currentShopeePrice(row)
    if (!sku || salePrice === null) continue
    const candidate = {
      sku,
      sale_price: salePrice,
      shop: text(row.shop),
      platform_sku: text(row.platform_sku),
      source_updated_at: text(row.updated_at)
    }
    const current = candidates.get(sku)
    if (!current || candidateCompare(candidate, current) < 0) candidates.set(sku, candidate)
  }
  return [...candidates.values()]
    .sort((left, right) => left.sku.localeCompare(right.sku, 'vi'))
    .map(({ platform_sku, source_updated_at, ...row }) => ({
      ...row,
      synced_at: source_updated_at
    }))
}

export async function ensureShopeePriceSyncColumns(env) {
  await addProductColumnIfMissing(env, "sale_price_source_platform TEXT DEFAULT ''")
  await addProductColumnIfMissing(env, "sale_price_source_shop TEXT DEFAULT ''")
  await addProductColumnIfMissing(env, "sale_price_source_updated_at TEXT DEFAULT ''")
  await addProductColumnIfMissing(env, "sale_price_synced_at TEXT DEFAULT ''")
}

/**
 * NEO: Giá trên card Product chỉ được nhận từ variation Shopee đã map và shop API đang active.
 * Không ghi ngược giá ra sàn, không tự tạo SKU, và giữ giá Core cũ khi nguồn API không còn hợp lệ.
 */
export async function syncShopeePricesIntoWarehouse(env) {
  await ensureShopeePriceSyncColumns(env)
  const capabilities = await listMarketplaceShopCapabilities(env, {
    platform: 'shopee',
    fresh: true,
    limit: 200
  })
  const activeShopKeys = apiShopKeys(capabilities)
  const variations = await env.DB.prepare(`
    SELECT platform, shop, platform_sku, internal_sku, price, discount_price, map_status, updated_at
    FROM product_variations
    WHERE LOWER(COALESCE(platform, '')) = 'shopee'
      AND UPPER(COALESCE(map_status, '')) = 'MAPPED'
      AND COALESCE(TRIM(internal_sku), '') != ''
  `).all()
  const candidates = chooseShopeeWarehousePriceRows(
    filterOfficialShopeeVariationRows(variations.results || [], activeShopKeys)
  )
  if (!candidates.length) {
    return { candidates: 0, existing_skus: 0, updated: 0, skipped: 0, source_shops: [] }
  }

  const existingRows = await productRowsBySku(env, candidates.map((row) => row.sku))
  const existingSkus = new Set(existingRows.map((row) => text(row.sku)).filter(Boolean))
  const writable = candidates.filter((row) => existingSkus.has(row.sku))
  const now = new Date().toISOString()
  let updated = 0
  for (let index = 0; index < writable.length; index += 50) {
    const statements = writable.slice(index, index + 50).map((row) => env.DB.prepare(`
      UPDATE products
      SET sale_price = ?,
          sale_price_source_platform = 'shopee',
          sale_price_source_shop = ?,
          sale_price_source_updated_at = ?,
          sale_price_synced_at = ?
      WHERE sku = ?
        AND (
          COALESCE(sale_price_source_platform, '') != 'shopee'
          OR COALESCE(sale_price_source_updated_at, '') <= ?
        )
    `).bind(row.sale_price, row.shop, row.synced_at, now, row.sku, row.synced_at))
    const results = await env.DB.batch(statements)
    updated += results.reduce((total, result) => total + Number(result?.meta?.changes || 0), 0)
  }

  return {
    candidates: candidates.length,
    existing_skus: writable.length,
    updated,
    skipped: candidates.length - writable.length,
    source_shops: [...new Set(writable.map((row) => row.shop).filter(Boolean))].sort((left, right) => left.localeCompare(right, 'vi'))
  }
}
