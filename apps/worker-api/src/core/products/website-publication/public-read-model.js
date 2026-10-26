import { loadWebsitePublicationRecords } from './read-model.js'
import { ensureWebsitePublicationTables } from './schema.js'
import { requireReviewDatabase } from '../../reviews/review-database-core.js'
import { publicCategoryFields } from '../public-site-catalog-category-fields.js'

function cleanText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim()
}

function lowerText(value) {
  return cleanText(value).toLowerCase()
}

function numberValue(value) {
  const number = Number(value)
  return Number.isFinite(number) ? number : 0
}

function normalizeSku(value) {
  return cleanText(value).toUpperCase()
}

function imageList(...values) {
  const output = []
  for (const value of values.flat(Infinity)) {
    const image = cleanText(value)
    if (image && !output.includes(image)) output.push(image)
  }
  return output
}

function variantPrice(variant = {}) {
  return numberValue(variant.discount_price || variant.sale_price || variant.price_sale || variant.price)
}

function sourceVariationName(variation = {}, fallback = '') {
  const name = cleanText(variation.variation_name || variation.model_name || variation.name || fallback)
  return ['mac dinh', 'mặc định', 'default'].includes(lowerText(name)) ? '' : name
}

function publicVariants(record = {}) {
  const sourceVariations = Array.isArray(record.source?.variations) ? record.source.variations : []
  const warehouseVariants = Array.isArray(record.variants) ? record.variants : []
  const warehouseBySku = new Map(warehouseVariants.map(variant => [normalizeSku(variant.sku), variant]))
  const onlyWarehouseVariant = warehouseVariants.length === 1 ? warehouseVariants[0] : null
  const variants = sourceVariations.map((sourceVariation, index) => {
    const sourceSku = cleanText(sourceVariation.sku || sourceVariation.platform_sku || sourceVariation.seller_sku)
    const warehouse = warehouseBySku.get(normalizeSku(sourceSku)) ||
      (sourceVariations.length === 1 ? onlyWarehouseVariant : null)
    const sku = cleanText(warehouse?.sku || sourceSku || `variant-${index + 1}`)
    const image = cleanText(sourceVariation.image_url || sourceVariation.variation_image || warehouse?.image_url)
    const price = variantPrice(sourceVariation)
    const stock = numberValue(warehouse?.available_stock)
    return {
      id: cleanText(sourceVariation.model_id || sku),
      sku,
      platform_sku: sourceSku || sku,
      name: sourceVariationName(sourceVariation, warehouse?.name),
      title: sourceVariationName(sourceVariation, warehouse?.name),
      price,
      sale_price: price,
      price_sale: price,
      stock,
      qty: stock,
      quantity: stock,
      image,
      images: image ? [image] : [],
      platform: cleanText(record.source?.platform),
      shop: cleanText(record.source?.shop),
      platform_product_id: cleanText(record.source?.platform_item_id),
      platform_variation_id: cleanText(sourceVariation.model_id),
      is_default_placeholder: !sourceVariationName(sourceVariation, warehouse?.name)
    }
  })
  if (variants.length) return variants
  return warehouseVariants.map(variant => ({
    id: cleanText(variant.sku),
    sku: cleanText(variant.sku),
    platform_sku: cleanText(variant.sku),
    name: cleanText(variant.name),
    title: cleanText(variant.name),
    price: 0,
    sale_price: 0,
    price_sale: 0,
    stock: numberValue(variant.available_stock),
    qty: numberValue(variant.available_stock),
    quantity: numberValue(variant.available_stock),
    image: cleanText(variant.image_url),
    images: variant.image_url ? [variant.image_url] : [],
    platform: cleanText(record.source?.platform),
    shop: cleanText(record.source?.shop),
    platform_product_id: cleanText(record.source?.platform_item_id),
    platform_variation_id: ''
  }))
}

export function publicProductFromWebsiteRecord(record = {}, metrics = {}, categoryName = '') {
  const variants = publicVariants(record)
  const positivePrices = variants.map(variantPrice).filter(price => price > 0)
  const minPrice = positivePrices.length ? Math.min(...positivePrices) : 0
  const maxPrice = positivePrices.length ? Math.max(...positivePrices) : minPrice
  const images = imageList(record.effective_images, variants.map(variant => variant.image))
  const firstVariant = variants.find(variant => variant.stock > 0) || variants[0] || {}
  const ratingCount = numberValue(metrics.rating_count)
  const ratingAvg = ratingCount > 0 ? Math.round(numberValue(metrics.rating_avg) * 10) / 10 : 0
  const slug = cleanText(record.slug || record.root_id)
  const sourceItemId = cleanText(record.source?.platform_item_id)
  const sourceItemIds = [...new Set([
    sourceItemId,
    ...(record.source_links || []).map(source => source.platform_item_id)
  ].map(cleanText).filter(Boolean))]
  const legacyIds = [...new Set([
    record.root_id,
    slug,
    ...sourceItemIds,
    ...(record.member_skus || []),
    ...variants.flatMap(variant => [variant.id, variant.sku, variant.platform_sku, variant.platform_variation_id])
  ].map(cleanText).filter(Boolean))]
  return {
    id: slug,
    key: cleanText(record.root_id),
    group_id: cleanText(record.root_id),
    product_group_key: `root:${cleanText(record.root_id)}`,
    public_root_key: cleanText(record.root_id),
    public_slug: slug,
    sku: cleanText(firstVariant.sku || record.member_skus?.[0]),
    platform_sku: cleanText(firstVariant.platform_sku || firstVariant.sku),
    platform: cleanText(record.source?.platform),
    shop: cleanText(record.source?.shop),
    platform_product_id: sourceItemId,
    platform_product_ids: sourceItemIds,
    title: cleanText(record.effective_title),
    name: cleanText(record.effective_title),
    description: String(record.effective_description || ''),
    desc: String(record.effective_description || ''),
    image: images[0] || cleanText(firstVariant.image),
    images,
    product_images: images,
    detail_images: images.slice(1),
    description_images: images.slice(1),
    video_url: cleanText(record.effective_video_url),
    videos: record.effective_video_url ? [record.effective_video_url] : [],
    price: minPrice,
    price_display: minPrice,
    price_final: minPrice,
    price_original: 0,
    compare_at_display: 0,
    discount_percent: 0,
    price_range: { min: minPrice, max: maxPrice },
    stock: numberValue(record.available_stock),
    stock_total: numberValue(record.available_stock),
    sold: numberValue(metrics.sold),
    sold_count: numberValue(metrics.sold),
    total_sold: numberValue(metrics.sold),
    rating: ratingAvg,
    rating_avg: ratingAvg,
    rating_count: ratingCount,
    review_count: ratingCount,
    review_media_count: numberValue(metrics.review_media_count),
    ...publicCategoryFields({
      id: record.root_id,
      sku: firstVariant.sku || record.member_skus?.[0],
      name: record.effective_title,
      title: record.effective_title,
      description: record.effective_description,
      category_id: record.effective_category_id,
      category_name: categoryName
    }),
    variants,
    variant_count: variants.length,
    variant_summary: variants.length > 1 ? `${variants.length} phân loại` : '',
    default_variant_id: cleanText(firstVariant.id || firstVariant.sku),
    default_variant_sku: cleanText(firstVariant.sku || firstVariant.platform_sku),
    legacy_ids: legacyIds,
    source: 'Website Product Root Core',
    source_badge: 'Core',
    source_listing_status: cleanText(record.source?.listing_status),
    website_state: cleanText(record.website_state),
    updated_at: cleanText(record.updated_at || record.source?.last_seen_at)
  }
}

function compactProduct(product = {}) {
  const image = cleanText(product.image || product.images?.[0])
  return {
    id: product.id,
    key: product.key,
    sku: product.sku,
    platform_sku: product.platform_sku,
    platform: product.platform,
    shop: product.shop,
    platform_product_id: product.platform_product_id,
    platform_product_ids: product.platform_product_ids,
    title: product.title,
    name: product.name,
    image,
    images: image ? [image] : [],
    price: product.price,
    price_display: product.price_display,
    price_final: product.price_final,
    price_original: product.price_original,
    compare_at_display: product.compare_at_display,
    discount_percent: product.discount_percent,
    price_range: product.price_range,
    stock: product.stock,
    stock_total: product.stock_total,
    sold: product.sold,
    sold_count: product.sold_count,
    total_sold: product.total_sold,
    rating: product.rating,
    rating_avg: product.rating_avg,
    rating_count: product.rating_count,
    review_count: product.review_count,
    category: product.category,
    category_id: product.category_id || product.category_slug,
    category_slug: product.category_slug,
    variant_count: product.variant_count,
    variant_summary: product.variant_summary,
    product_group_key: product.product_group_key,
    public_root_key: product.public_root_key,
    public_slug: product.public_slug,
    default_variant_id: product.default_variant_id,
    default_variant_sku: product.default_variant_sku,
    source: product.source,
    source_badge: product.source_badge,
    updated_at: product.updated_at
  }
}

async function tableExists(env, tableName) {
  const row = await env.DB.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1`)
    .bind(tableName).first()
  return Boolean(row?.name)
}

async function tableExistsInDatabase(database, tableName) {
  const row = await database.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1`)
    .bind(tableName).first()
  return Boolean(row?.name)
}

function chunkValues(values = [], size = 90) {
  const chunks = []
  for (let index = 0; index < values.length; index += size) chunks.push(values.slice(index, index + size))
  return chunks
}

async function rootPublicationEnabled(env) {
  if (!await tableExists(env, 'product_roots') || !await tableExists(env, 'website_product_profiles')) return false
  const row = await env.DB.prepare(`SELECT COUNT(*) AS count FROM product_roots`).first()
  return Number(row?.count || 0) > 0
}

export async function getWebsitePublicationCatalogMode(env) {
  if (!await tableExists(env, 'website_publication_settings')) return 'shadow'
  const row = await env.DB.prepare(`
    SELECT value FROM website_publication_settings WHERE key = 'catalog_mode' LIMIT 1
  `).first()
  return cleanText(row?.value).toLowerCase() === 'live' ? 'live' : 'shadow'
}

export async function setWebsitePublicationCatalogMode(env, mode, actor = {}) {
  await ensureWebsitePublicationTables(env)
  const normalized = cleanText(mode).toLowerCase()
  if (!['shadow', 'live'].includes(normalized)) throw new Error('WEBSITE_CATALOG_MODE_INVALID')
  const by = cleanText(actor?.username || actor?.id || actor || 'system').slice(0, 160)
  await env.DB.prepare(`
    INSERT INTO website_publication_settings(key, value, updated_by, updated_at)
    VALUES ('catalog_mode', ?, ?, datetime('now', '+7 hours'))
    ON CONFLICT(key) DO UPDATE SET
      value = excluded.value,
      updated_by = excluded.updated_by,
      updated_at = excluded.updated_at
  `).bind(normalized, by).run()
  return { ok: true, catalog_mode: normalized }
}

async function loadRootMetrics(env) {
  const metrics = new Map()
  if (await tableExists(env, 'marketplace_product_catalog_snapshots')) {
    const { results } = await env.DB.prepare(`
      SELECT link.root_id,
             SUM(COALESCE(snapshot.sale_count, 0)) AS sold,
             SUM(COALESCE(snapshot.comment_count, 0)) AS catalog_rating_count,
             SUM(COALESCE(snapshot.rating_star, 0) * COALESCE(snapshot.comment_count, 0)) AS catalog_rating_weight
      FROM website_product_source_links link
      JOIN marketplace_product_catalog_snapshots snapshot
        ON LOWER(COALESCE(snapshot.platform, '')) = LOWER(COALESCE(link.platform, ''))
       AND LOWER(COALESCE(snapshot.shop, '')) = LOWER(COALESCE(link.shop, ''))
       AND snapshot.platform_item_id = link.platform_item_id
      WHERE link.root_id IS NOT NULL AND link.relationship_status IN ('linked', 'needs_review')
      GROUP BY link.root_id
    `).all()
    for (const row of results || []) metrics.set(row.root_id, {
      sold: numberValue(row.sold),
      catalog_rating_count: numberValue(row.catalog_rating_count),
      catalog_rating_weight: numberValue(row.catalog_rating_weight)
    })
  }
  const reviewDb = requireReviewDatabase(env)
  if (await tableExistsInDatabase(reviewDb, 'marketplace_product_reviews')) {
    const { results: links } = await env.DB.prepare(`
      SELECT root_id, LOWER(COALESCE(platform, '')) AS platform, platform_item_id
      FROM website_product_source_links
      WHERE root_id IS NOT NULL
        AND relationship_status IN ('linked', 'needs_review')
        AND COALESCE(platform_item_id, '') != ''
    `).all()
    const rootsByItem = new Map()
    const itemsByPlatform = new Map()
    for (const link of links || []) {
      const key = `${cleanText(link.platform).toLowerCase()}|${cleanText(link.platform_item_id)}`
      if (!rootsByItem.has(key)) rootsByItem.set(key, new Set())
      rootsByItem.get(key).add(link.root_id)
      if (!itemsByPlatform.has(link.platform)) itemsByPlatform.set(link.platform, new Set())
      itemsByPlatform.get(link.platform).add(cleanText(link.platform_item_id))
    }
    for (const [platform, itemSet] of itemsByPlatform.entries()) {
      for (const itemIds of chunkValues([...itemSet])) {
        const marks = itemIds.map(() => '?').join(',')
        const { results } = await reviewDb.prepare(`
          SELECT LOWER(COALESCE(platform, '')) AS platform,
                 platform_item_id,
                 COUNT(id) AS rating_count,
                 AVG(rating_overall) AS rating_avg,
                 SUM(CASE WHEN COALESCE(has_media, 0) = 1 THEN 1 ELSE 0 END) AS review_media_count
          FROM marketplace_product_reviews
          WHERE LOWER(COALESCE(platform, '')) = ?
            AND platform_item_id IN (${marks})
            AND COALESCE(rating_overall, 0) > 0
            AND LOWER(COALESCE(review_status, '')) NOT IN ('hidden', 'deleted', 'blocked', 'private', 'spam')
          GROUP BY LOWER(COALESCE(platform, '')), platform_item_id
        `).bind(platform, ...itemIds).all()
        for (const row of results || []) {
          const key = `${cleanText(row.platform).toLowerCase()}|${cleanText(row.platform_item_id)}`
          for (const rootId of rootsByItem.get(key) || []) {
            const current = metrics.get(rootId) || {}
            const previousCount = numberValue(current.rating_count)
            const nextCount = numberValue(row.rating_count)
            const combinedCount = previousCount + nextCount
            metrics.set(rootId, {
              ...current,
              rating_count: combinedCount,
              rating_avg: combinedCount
                ? ((numberValue(current.rating_avg) * previousCount) + (numberValue(row.rating_avg) * nextCount)) / combinedCount
                : 0,
              review_media_count: numberValue(current.review_media_count) + numberValue(row.review_media_count)
            })
          }
        }
      }
    }
  }
  for (const [rootId, value] of metrics.entries()) {
    if (!numberValue(value.rating_count) && numberValue(value.catalog_rating_count)) {
      value.rating_count = numberValue(value.catalog_rating_count)
      value.rating_avg = numberValue(value.catalog_rating_weight) / numberValue(value.catalog_rating_count)
    }
    metrics.set(rootId, value)
  }
  return metrics
}

async function loadCategoryNames(env) {
  const map = new Map()
  if (!await tableExists(env, 'shopee_category_snapshot')) return map
  const { results } = await env.DB.prepare(`
    SELECT category_id, display_category_name
    FROM shopee_category_snapshot
    WHERE language = 'vi'
  `).all()
  for (const row of results || []) map.set(cleanText(row.category_id), cleanText(row.display_category_name))
  return map
}

function matchesQuery(product, query) {
  const needle = lowerText(query)
  if (!needle) return true
  return [product.title, product.slug, product.root_id, ...(product.member_skus || [])]
    .some(value => lowerText(value).includes(needle))
}

export async function tryListRootPublicProducts(env, options = {}) {
  if (!await rootPublicationEnabled(env)) return null
  const [records, metrics, categoryNames] = await Promise.all([
    loadWebsitePublicationRecords(env, { ensure: false }),
    loadRootMetrics(env),
    loadCategoryNames(env)
  ])
  const query = cleanText(options.query || options.search || options.q)
  let products = records
    .filter(record => record.is_public && matchesQuery(record, query))
    .map(record => publicProductFromWebsiteRecord(
      record,
      metrics.get(record.root_id) || {},
      categoryNames.get(record.effective_category_id) || ''
    ))
  products.sort((left, right) => query
    ? left.title.localeCompare(right.title, 'vi')
    : numberValue(right.sold) - numberValue(left.sold) || left.title.localeCompare(right.title, 'vi'))
  const page = Math.max(Number(options.page || 1) || 1, 1)
  const limit = Math.min(Math.max(Number(options.limit || 40) || 40, 1), 200)
  const total = products.length
  products = products.slice((page - 1) * limit, page * limit)
  const compact = options.compact === true || ['1', 'true', 'yes'].includes(lowerText(options.compact)) || lowerText(options.view) === 'home' || lowerText(options.fields) === 'card'
  if (compact) products = products.map(compactProduct)
  return {
    products,
    total_products: products.length,
    matched_products: products.length,
    match_state: total ? (query ? 'matched_website_product_roots' : 'website_product_roots') : 'empty_public_catalog',
    source: 'Website Product Root Core',
    shop_terms: [...new Set(records.flatMap(record => (record.source_links || []).map(source => cleanText(source.shop))).filter(Boolean))],
    search_needles: query ? [query] : undefined,
    page,
    limit,
    total_pages: Math.max(1, Math.ceil(total / limit)),
    total_catalog_products: total
  }
}

function productLookupValues(product = {}) {
  return [
    product.id,
    product.key,
    product.group_id,
    product.public_root_key,
    product.public_slug,
    product.sku,
    product.platform_sku,
    product.platform_product_id,
    ...(product.platform_product_ids || []),
    ...(product.legacy_ids || []),
    ...(product.variants || []).flatMap(variant => [variant.id, variant.sku, variant.platform_sku, variant.platform_variation_id])
  ].map(lowerText).filter(Boolean)
}

function withRequestedVariant(product, requestedId) {
  const requested = lowerText(requestedId)
  const variants = [...(product.variants || [])]
  const index = variants.findIndex(variant => [variant.id, variant.sku, variant.platform_sku, variant.platform_variation_id]
    .map(lowerText).includes(requested))
  if (index <= 0) return product
  const selected = variants.splice(index, 1)[0]
  variants.unshift(selected)
  const price = variantPrice(selected)
  return {
    ...product,
    variants,
    image: cleanText(selected.image || product.image),
    price: price || product.price,
    price_display: price || product.price_display,
    price_final: price || product.price_final,
    stock: numberValue(selected.stock),
    requested_variant_id: cleanText(selected.id || selected.sku),
    requested_variant_sku: cleanText(selected.sku)
  }
}

export async function tryGetRootPublicProduct(env, id) {
  if (!await rootPublicationEnabled(env)) return null
  const result = await tryListRootPublicProducts(env, { limit: 200 })
  const requested = lowerText(id)
  const product = (result?.products || []).find(item => productLookupValues(item).includes(requested))
  return product ? withRequestedVariant(product, id) : false
}