import { getCoreProductBySku } from './core-product-read-core.js'
import { getCoreShopSummary, shopTermsFromCoreShop } from '../shared-data/shop-core-data.js'
import {
  extractModelCode,
  filterAvailablePublicProducts,
  groupPublicProducts,
  normalizePublicFamilyVariantLabels
} from './public-site-catalog-grouping.js'
import { applyPublicCatalogOverrides } from './public-site-catalog-overrides.js'
import { publicCategoryFields } from './public-site-catalog-category-fields.js'
import { requireReviewDatabase } from '../reviews/review-database-core.js'
import {
  getWebsitePublicationCatalogMode,
  tryGetRootPublicProduct,
  tryListRootPublicProducts
} from './website-publication/public-read-model.js'
import {
  catalogMetricsJoinSql,
  compactPublicProduct,
  firstPublicImage as firstImage,
  publicImageListFrom as imageListFrom,
  publicCatalogBooleanOption,
  roundPublicMetric
} from './public-site-catalog-helpers.js'
import { listOrphanVariationRows } from './public-site-catalog-orphans.js'
import { publicFamilySearchIdFromSyntheticId, publicSkuSearchIdFromSyntheticId } from './public-site-catalog-ids.js'

const PUBLIC_CATALOG_RAW_LIMIT_MAX = 1200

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

function firstText(...values) {
  for (const value of values) {
    const text = cleanText(value)
    if (text) return text
  }
  return ''
}

function parseJson(value, fallback) {
  if (!value) return fallback
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value)
  } catch {
    return fallback
  }
}

function parseArray(value) {
  const parsed = parseJson(value, [])
  if (Array.isArray(parsed)) return parsed
  if (parsed && typeof parsed === 'object') return Object.values(parsed)
  return []
}

async function tableExists(env, tableName) {
  const row = await env.DB.prepare(`
    SELECT name
    FROM sqlite_master
    WHERE type = 'table' AND name = ?
    LIMIT 1
  `).bind(tableName).first()
  return Boolean(row?.name)
}

async function tableExistsInDatabase(database, tableName) {
  const row = await database.prepare(`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1
  `).bind(tableName).first()
  return Boolean(row?.name)
}

function chunkValues(values = [], size = 90) {
  const chunks = []
  for (let index = 0; index < values.length; index += size) chunks.push(values.slice(index, index + size))
  return chunks
}

async function mergeReviewMetrics(reviewDb, rows = []) {
  const metrics = new Map()
  const itemsByPlatform = new Map()
  for (const row of rows) {
    const platform = lowerText(row.platform)
    const itemId = cleanText(row.platform_product_id)
    if (!platform || !itemId) continue
    if (!itemsByPlatform.has(platform)) itemsByPlatform.set(platform, new Set())
    itemsByPlatform.get(platform).add(itemId)
  }
  for (const [platform, itemSet] of itemsByPlatform.entries()) {
    for (const itemIds of chunkValues([...itemSet])) {
      const marks = itemIds.map(() => '?').join(',')
      const { results } = await reviewDb.prepare(`
        SELECT platform,
               platform_item_id,
               COUNT(CASE WHEN COALESCE(rating_overall, 0) > 0 THEN 1 END) AS review_count,
               AVG(CASE WHEN COALESCE(rating_overall, 0) > 0 THEN rating_overall END) AS review_rating_avg
        FROM marketplace_product_reviews
        WHERE platform = ?
          AND platform_item_id IN (${marks})
          AND LOWER(COALESCE(review_status, '')) NOT IN ('hidden', 'deleted', 'blocked', 'private', 'spam')
        GROUP BY platform, platform_item_id
      `).bind(platform, ...itemIds).all()
      for (const item of results || []) {
        metrics.set(`${lowerText(item.platform)}|${cleanText(item.platform_item_id)}`, item)
      }
    }
  }
  return rows.map(row => {
    const item = metrics.get(`${lowerText(row.platform)}|${cleanText(row.platform_product_id)}`) || {}
    return {
      ...row,
      review_count: numberValue(item.review_count),
      review_rating_avg: numberValue(item.review_rating_avg)
    }
  })
}

async function tableColumnSet(env, tableName) {
  if (!await tableExists(env, tableName)) return new Set()
  const { results } = await env.DB.prepare(`PRAGMA table_info(${tableName})`).all()
  return new Set((results || []).map(row => cleanText(row.name)))
}

function normalizeKey(value) {
  return lowerText(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\u0111/g, 'd')
    .replace(/\u0110/g, 'd')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function isDefaultDisplayText(value) {
  return ['mac dinh', 'default'].includes(normalizeKey(value))
}

function stripDefaultVariantSuffix(value) {
  const text = cleanText(value)
  if (!text) return ''
  for (const separator of [' - ', ' \u2013 ', ' \u2014 ', ' | ', ' / ', ': ']) {
    const index = text.lastIndexOf(separator)
    if (index <= 0) continue
    const suffix = text.slice(index + separator.length)
    if (isDefaultDisplayText(suffix)) return text.slice(0, index).trim()
  }
  return text
}

function hasDefaultVariantMarker(...values) {
  return values.some(value => {
    const text = cleanText(value)
    if (!text) return false
    return isDefaultDisplayText(text) || stripDefaultVariantSuffix(text) !== text
  })
}

function displayVariantName(...values) {
  const name = stripDefaultVariantSuffix(firstText(...values))
  return isDefaultDisplayText(name) ? '' : name
}

function humanizeSkuLabel(value) {
  return cleanText(value)
    .replace(/^\d{5,}[_\s-]+(?=[A-Za-zÀ-ỹ])/u, '')
    .replace(/_+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/([A-Za-zÀ-ỹ])([KH]\d{2,5})$/iu, '$1 $2')
    .trim()
}

function displayProductTitle(...values) {
  const title = stripDefaultVariantSuffix(firstText(...values))
  const sku = cleanText(values[values.length - 1])
  if (title && sku && normalizeKey(title) === normalizeKey(sku) && (/^\d{5,}[_\s-]/u.test(title) || title.includes('_'))) {
    return humanizeSkuLabel(title)
  }
  return title
}

function priceOfVariant(variant = {}) {
  const sale = numberValue(variant.price_sale ?? variant.sale_price)
  const price = numberValue(variant.price)
  return sale > 0 ? sale : price
}

function publicProductFromCore(product = {}) {
  const price = numberValue(product?.price?.value ?? product?.price_display ?? product?.price_final ?? product?.price)
  const stock = numberValue(product?.stock?.value ?? product?.stock_total ?? product?.stock)
  const images = imageListFrom(product.image_url, product.image, parseArray(product.images))
  const detailImages = images.slice(1)
  const image = firstImage(images)
  const videoUrl = firstText(product.video_url, product.video)
  const name = displayProductTitle(product.name, product.title, product.product_name, product.variation_name, product.sku)
  const sku = firstText(product.sku, product.platform_sku, product.id)
  const id = firstText(sku, product.platform_product_id, product.platform_variation_id)
  const variantName = displayVariantName(product.variation_name, product.name)
  const variant = {
    id: firstText(product.platform_variation_id, sku, id),
    sku,
    platform_sku: firstText(product.platform_sku, sku),
    name: variantName,
    title: variantName,
    price,
    sale_price: price,
    price_sale: price,
    stock,
    qty: stock,
    quantity: stock,
    image,
    images,
    platform_product_id: firstText(product.platform_product_id),
    platform_variation_id: firstText(product.platform_variation_id),
    is_default_placeholder: hasDefaultVariantMarker(product.variation_name, product.name)
  }

  return {
    id,
    key: id,
    sku,
    platform_sku: firstText(product.platform_sku, sku),
    platform_product_id: firstText(product.platform_product_id),
    platform_variation_id: firstText(product.platform_variation_id),
    title: name,
    name,
    description: firstText(product.description, product.desc),
    desc: firstText(product.description, product.desc),
    image,
    images,
    product_images: images,
    detail_images: detailImages,
    description_images: detailImages,
    video_url: videoUrl,
    videos: videoUrl ? [videoUrl] : [],
    price,
    price_display: price,
    price_final: price,
    price_original: 0,
    compare_at_display: 0,
    discount_percent: 0,
    stock,
    stock_total: stock,
    sold: 0,
    rating: 5,
    rating_avg: 5,
    rating_count: 0,
    ...publicCategoryFields(product),
    variants: variant.id ? [variant] : [],
    legacy_ids: [id, sku, product.platform_sku, product.platform_product_id, product.platform_variation_id].map(cleanText).filter(Boolean),
    source: 'Product/Warehouse Core',
    source_badge: firstText(product.badge, 'Snapshot'),
    updated_at: firstText(product.updated_at)
  }
}

export function publicProductFromRow(row = {}) {
  const productImages = imageListFrom(row.product_image_url, row.image_url, parseArray(row.images))
  const variationImage = firstImage(row.variation_image_url)
  const images = imageListFrom(productImages, variationImage)
  const detailImages = productImages.slice(1)
  const price = numberValue(row.discount_price || row.sale_price || row.price || row.original_price)
  // NEO: Catalog sàn ưu tiên tồn của phân loại; tồn Product Master chỉ là fallback khi dòng không có phân loại.
  const stock = numberValue(row.variation_stock ?? row.product_stock ?? row.stock)
  const image = firstImage(images)
  const videoUrl = firstText(row.video_url)
  const sku = firstText(row.product_sku, row.internal_sku, row.platform_sku, row.sku)
  const platformProductId = firstText(row.platform_product_id, row.platform_item_id)
  const platformVariationId = firstText(row.platform_variation_id, row.model_id)
  const title = displayProductTitle(row.catalog_product_name, row.variation_product_name, row.product_name, row.variation_name, sku)
  const variantName = displayVariantName(row.variation_name, row.platform_sku, sku, title)
  const sold = numberValue(row.sale_count)
  const snapshotRating = numberValue(row.rating_star)
  const snapshotReviewCount = numberValue(row.comment_count)
  const reviewRating = numberValue(row.review_rating_avg)
  const reviewCount = numberValue(row.review_count)
  const ratingCount = Math.max(reviewCount, snapshotReviewCount)
  const ratingAvg = roundPublicMetric((reviewCount > 0 && reviewRating > 0) ? reviewRating : snapshotRating)
  const variant = {
    id: firstText(platformVariationId, row.platform_sku, sku, platformProductId),
    sku,
    platform_sku: firstText(row.platform_sku, sku),
    name: variantName,
    title: variantName,
    price,
    sale_price: price,
    price_sale: price,
    stock,
    qty: stock,
    quantity: stock,
    image: firstImage(variationImage, image),
    images: variationImage ? [variationImage] : [],
    platform_product_id: platformProductId,
    platform_variation_id: platformVariationId,
    platform: lowerText(row.platform),
    shop: firstText(row.shop, row.shop_id),
    is_default_placeholder: hasDefaultVariantMarker(row.variation_name, row.variation_product_name, row.product_name),
    sold,
    sold_count: sold,
    total_sold: sold,
    rating: ratingAvg,
    rating_avg: ratingAvg,
    rating_count: ratingCount,
    review_count: ratingCount
  }

  return {
    id: firstText(sku, platformProductId, platformVariationId),
    key: firstText(sku, platformProductId, platformVariationId),
    sku,
    platform_sku: firstText(row.platform_sku, sku),
    platform: lowerText(row.platform),
    shop: firstText(row.shop, row.shop_id),
    platform_product_id: platformProductId,
    platform_variation_id: platformVariationId,
    title,
    name: title,
    catalog_title: displayProductTitle(row.catalog_product_name),
    description: firstText(row.description),
    desc: firstText(row.description),
    image,
    images,
    product_images: productImages,
    detail_images: detailImages,
    description_images: detailImages,
    video_url: videoUrl,
    videos: videoUrl ? [videoUrl] : [],
    price,
    price_display: price,
    price_final: price,
    price_original: 0,
    compare_at_display: 0,
    discount_percent: 0,
    stock,
    stock_total: stock,
    sold,
    sold_count: sold,
    total_sold: sold,
    rating: ratingAvg,
    rating_avg: ratingAvg,
    rating_count: ratingCount,
    review_count: ratingCount,
    ...publicCategoryFields(row),
    variants: variant.id ? [variant] : [],
    legacy_ids: [sku, row.platform_sku, platformProductId, platformVariationId].map(cleanText).filter(Boolean),
    source: 'Product/Warehouse Core',
    source_badge: row.platform ? 'Snapshot' : 'Product Master',
    updated_at: firstText(row.updated_at)
  }
}

async function productSearchShopTerms(env, platform, shopId) {
  const raw = cleanText(shopId)
  if (!raw) return []
  const shop = await getCoreShopSummary(env, raw, { platform }).catch(() => null)
  return shopTermsFromCoreShop(shop, raw)
}

function escapeLikeValue(value) {
  return cleanText(value).replace(/[\\%_]/g, char => `\\${char}`)
}

function productSearchNeedles(query) {
  const clean = cleanText(query).slice(0, 160)
  if (!clean) return []
  if (/[_+]/.test(clean)) return [escapeLikeValue(clean)]
  const tokens = [...clean.matchAll(/[\p{L}\p{N}_-]+/gu)]
    .map(match => match[0])
    .map(token => token.replace(/^-+|-+$/g, ''))
    .filter(Boolean)
  const usefulTokens = []
  for (const token of tokens) {
    const lower = lowerText(token)
    const hasNumber = /\d/.test(token)
    const skuLike = hasNumber || /_/.test(token) || /-/.test(token) || /[A-Z]{2,}/.test(token)
    if (lower.length < 3 && !skuLike) continue
    if (['shop', 'giup', 'giupm', 'san', 'pham', 'hang', 'con', 'khong'].includes(lower)) continue
    usefulTokens.push(token)
  }
  const prioritized = [...new Set([
    ...usefulTokens.filter(token => /\d/.test(token)),
    ...usefulTokens
  ])].slice(0, 8)
  const numericNeedles = prioritized.filter(token => /\d/.test(token))
  if (numericNeedles.length && tokens.length > 1) {
    return [...new Set(numericNeedles.map(escapeLikeValue).filter(Boolean))]
  }
  if (clean.length <= 48 && tokens.length <= 6) prioritized.unshift(clean)
  return [...new Set(prioritized.map(escapeLikeValue).filter(Boolean))]
}

function appendSearchWhere(conds, params, query, fields) {
  const needles = productSearchNeedles(query)
  if (!needles.length) return
  const groups = []
  for (const needle of needles) {
    const like = `%${lowerText(needle)}%`
    groups.push(`(${fields.map(field => `LOWER(COALESCE(${field}, '')) LIKE ? ESCAPE '\\'`).join(' OR ')})`)
    params.push(...fields.map(() => like))
  }
  conds.push(`(${groups.join(' OR ')})`)
}

function variationScopeSql(platform, shopTerms, alias = 'v') {
  const conds = []
  const params = []
  if (platform) {
    conds.push(`LOWER(COALESCE(${alias}.platform, '')) = ?`)
    params.push(platform)
  }
  if (shopTerms.length) {
    conds.push(`COALESCE(${alias}.shop, '') IN (${shopTerms.map(() => '?').join(',')})`)
    params.push(...shopTerms)
  }
  return { conds, params }
}

async function listPublicSiteProductRows(env, options = {}) {
  if (!await tableExists(env, 'products')) return { products: [], total: 0, page: 1, limit: 0 }
  const hasVariations = await tableExists(env, 'product_variations')
  const hasCatalogMetrics = hasVariations && await tableExists(env, 'marketplace_product_catalog_snapshots')
  const reviewDb = requireReviewDatabase(env)
  const hasReviewMetrics = hasVariations && await tableExistsInDatabase(reviewDb, 'marketplace_product_reviews')
  const hasMarketplaceKnowledge = hasVariations && await tableExists(env, 'marketplace_product_knowledge')
  const hasShopeeCategorySnapshot = hasMarketplaceKnowledge && await tableExists(env, 'shopee_category_snapshot')
  const productColumns = await tableColumnSet(env, 'products')
  const page = Math.max(Number(options.page || 1) || 1, 1)
  const limit = Math.min(Math.max(Number(options.limit || 40) || 40, 1), 200)
  const rawLimitMultiplier = options.compact ? 4 : 16
  const rawLimit = Math.min(Math.max(limit * rawLimitMultiplier, limit), PUBLIC_CATALOG_RAW_LIMIT_MAX)
  const offset = (page - 1) * rawLimit
  const platform = lowerText(options.platform || '')
  const shopTerms = options.shopTerms || []
  const productNameSql = productColumns.has('product_name') ? 'p.product_name' : 'p.sku'
  const descriptionSql = productColumns.has('description') ? 'p.description' : `''`
  const imagesSql = productColumns.has('images') ? 'p.images' : `'[]'`
  const imageUrlSql = productColumns.has('image_url') ? 'p.image_url' : `''`
  const videoUrlSql = productColumns.has('video_url') ? 'p.video_url' : `''`
  const stockSql = productColumns.has('stock') ? 'p.stock' : `0`
  const productUpdatedAtSql = productColumns.has('updated_at') ? 'p.updated_at' : `''`
  const scope = hasVariations ? variationScopeSql(platform, shopTerms, 'v') : { conds: [], params: [] }
  const joinConds = hasVariations ? ['v.internal_sku = p.sku', ...scope.conds] : []
  const catalogMetricsJoin = catalogMetricsJoinSql(hasCatalogMetrics)
  const marketplaceKnowledgeJoin = hasMarketplaceKnowledge ? `
    LEFT JOIN marketplace_product_knowledge knowledge
      ON LOWER(COALESCE(knowledge.platform, '')) = LOWER(COALESCE(v.platform, ''))
     AND LOWER(COALESCE(knowledge.shop, '')) = LOWER(COALESCE(v.shop, ''))
     AND (
       (COALESCE(v.platform_item_id, '') != '' AND knowledge.platform_item_id = v.platform_item_id)
       OR (COALESCE(v.platform_item_id, '') = '' AND COALESCE(v.platform_sku, '') != '' AND knowledge.item_sku = v.platform_sku)
     )
  ` : ''
  const shopeeCategoryJoin = hasShopeeCategorySnapshot ? `
    LEFT JOIN shopee_category_snapshot category_snapshot
      ON category_snapshot.language = 'vi'
     AND category_snapshot.category_id = knowledge.category_id
     AND LOWER(COALESCE(v.platform, '')) = 'shopee'
  ` : ''
  const where = [`COALESCE(p.sku, '') != ''`, `COALESCE(${productNameSql}, '') != ''`]
  const params = []
  if (options.query) {
    const fields = ['p.sku', productNameSql, descriptionSql]
    if (hasVariations) fields.push('v.platform_sku', 'v.product_name', 'v.variation_name', 'v.platform_item_id')
    appendSearchWhere(where, params, options.query, fields)
  }
  const countRow = await env.DB.prepare(`
    SELECT COUNT(*) AS total
    FROM products p
    ${hasVariations ? `LEFT JOIN product_variations v ON ${joinConds.join(' AND ')}` : ''}
    WHERE ${where.join(' AND ')}
  `).bind(...scope.params, ...params).first()

  const { results } = await env.DB.prepare(`
    SELECT
      p.sku AS product_sku,
      ${productNameSql} AS product_name,
      ${descriptionSql} AS description,
      ${imagesSql} AS images,
      ${imageUrlSql} AS product_image_url,
      ${videoUrlSql} AS video_url,
      ${stockSql} AS product_stock,
      ${productUpdatedAtSql} AS product_updated_at,
      ${hasVariations ? `v.platform` : `''`} AS platform,
      ${hasVariations ? `v.shop` : `''`} AS shop,
      ${hasVariations ? `v.platform_sku` : `''`} AS platform_sku,
      ${hasVariations ? `v.platform_item_id` : `''`} AS platform_product_id,
      ${hasVariations ? `v.model_id` : `''`} AS platform_variation_id,
      ${hasVariations ? `v.product_name` : `''`} AS variation_product_name,
      ${hasVariations ? `v.variation_name` : `''`} AS variation_name,
      ${hasVariations ? `v.image_url` : `''`} AS variation_image_url,
      ${hasVariations ? `v.price` : `0`} AS price,
      ${hasVariations ? `v.discount_price` : `0`} AS discount_price,
      ${hasVariations ? `v.stock` : `${stockSql}`} AS variation_stock,
      ${hasCatalogMetrics ? `COALESCE(cms.sale_count, 0)` : `0`} AS sale_count,
      ${hasCatalogMetrics ? `COALESCE(cms.product_name, '')` : `''`} AS catalog_product_name,
      ${hasCatalogMetrics ? `COALESCE(cms.comment_count, 0)` : `0`} AS comment_count,
      ${hasCatalogMetrics ? `COALESCE(cms.rating_star, 0)` : `0`} AS rating_star,
      0 AS review_count,
      0 AS review_rating_avg,
      ${hasMarketplaceKnowledge ? `COALESCE(knowledge.category_id, '')` : `''`} AS category_id,
      ${hasShopeeCategorySnapshot ? `COALESCE(category_snapshot.display_category_name, '')` : `''`} AS category_name,
      COALESCE(${hasVariations ? `NULLIF(v.updated_at, '')` : `NULL`}, ${productUpdatedAtSql}, '') AS updated_at
    FROM products p
    ${hasVariations ? `LEFT JOIN product_variations v ON ${joinConds.join(' AND ')}` : ''}
    ${catalogMetricsJoin}
    ${marketplaceKnowledgeJoin}
    ${shopeeCategoryJoin}
    WHERE ${where.join(' AND ')}
    ORDER BY COALESCE(${hasVariations ? `NULLIF(v.updated_at, '')` : `NULL`}, ${productUpdatedAtSql}, '') DESC, ${productNameSql} COLLATE NOCASE, p.sku
    LIMIT ? OFFSET ?
  `).bind(...scope.params, ...params, rawLimit, offset).all()

  const orphanRows = hasVariations
    ? await listOrphanVariationRows(env, { query: options.query, platform, shopTerms, limit: rawLimit })
    : []
  const catalogRows = [...orphanRows, ...(results || [])]
  const rowsWithReviewMetrics = hasReviewMetrics
    ? await mergeReviewMetrics(reviewDb, catalogRows)
    : catalogRows
  const grouped = normalizePublicFamilyVariantLabels(
    await applyPublicCatalogOverrides(env, groupPublicProducts(rowsWithReviewMetrics.map(publicProductFromRow)))
  ).map(product => ({ ...product, ...publicCategoryFields(product) }))
  // NEO: Lọc nhóm còn hàng trước khi cắt trang để đủ số sản phẩm website yêu cầu.
  const products = options.availableOnly === false
    ? grouped.slice(0, limit)
    : filterAvailablePublicProducts(grouped, limit)
  return {
    products,
    total: numberValue(countRow?.total),
    page,
    limit
  }
}

export async function listPublicSiteProducts(env, options = {}) {
  if (await getWebsitePublicationCatalogMode(env) === 'live') {
    const rooted = await tryListRootPublicProducts(env, options)
    if (rooted) return rooted
  }
  const rawQuery = cleanText(options.query || options.search || options.q).slice(0, 160)
  const query = extractModelCode(rawQuery) || rawQuery
  const platform = lowerText(options.platform || 'shopee')
  const compact = publicCatalogBooleanOption(options.compact) || lowerText(options.view) === 'home' || lowerText(options.fields) === 'card'
  const shopTerms = await productSearchShopTerms(env, platform, options.shop_id || options.shop)
  const result = await listPublicSiteProductRows(env, {
    page: options.page,
    limit: options.limit,
    query,
    platform,
    shopTerms,
    compact,
    availableOnly: options.availableOnly
  })
  const products = compact ? result.products.map(compactPublicProduct) : result.products
  return {
    products,
    total_products: products.length,
    matched_products: products.length,
    match_state: result.products.length ? (query ? 'matched_public_catalog_groups' : 'public_catalog_groups') : 'empty_public_catalog',
    source: 'Product/Warehouse Core public catalog',
    shop_terms: shopTerms,
    search_needles: query ? productSearchNeedles(query) : undefined,
    page: result.page,
    limit: result.limit,
    total_pages: result.limit ? Math.max(1, Math.ceil(result.total / result.limit)) : 1
  }
}

function matchesPublicProductId(group, id) {
  const cleanId = cleanText(id)
  if (!cleanId) return false
  const values = [
    group.id,
    group.key,
    group.group_id,
    group.product_model_code,
    group.platform_product_id,
    ...(group.platform_product_ids || []),
    ...(group.legacy_ids || []),
    ...(group.variants || []).flatMap(variant => [
      variant.id,
      variant.sku,
      variant.platform_sku,
      variant.platform_product_id,
      variant.platform_variation_id,
      ...(variant.platform_product_ids || []),
      ...(variant.platform_variation_ids || [])
    ])
  ].map(cleanText)
  return values.includes(cleanId)
}

export function canonicalPublicCatalogLookupId(id) {
  const cleanId = cleanText(id)
  if (!cleanId) return ''
  return publicSkuSearchIdFromSyntheticId(cleanId)
    || publicFamilySearchIdFromSyntheticId(cleanId)
    || extractModelCode(cleanId)
    || cleanId
}

function skuGroupKeyFromPublicId(id) {
  const searchId = publicSkuSearchIdFromSyntheticId(id) || cleanText(id)
  const key = normalizeKey(searchId)
  return key ? `sku:${key}` : ''
}

function modelCodeFromPublicProduct(product = {}) {
  return extractModelCode(
    product.product_model_code,
    product.product_group_key,
    product.id,
    product.key,
    product.sku,
    product.platform_sku
  )
}

function findPreferredPublicProduct(products = [], ...ids) {
  const skuGroupKeys = new Set(ids.map(skuGroupKeyFromPublicId).filter(Boolean))
  const modelCodes = new Set(ids.map(id => extractModelCode(id)).filter(Boolean))
  const modelGroupKeys = new Set([...modelCodes].map(code => `model:${code}`))
  return products.find(item => modelGroupKeys.has(item.product_group_key) || modelCodes.has(item.product_model_code))
    || products.find(item => skuGroupKeys.has(item.product_group_key))
    || products.find(item => modelCodes.has(modelCodeFromPublicProduct(item)))
    || ids.map(id => products.find(item => matchesPublicProductId(item, id))).find(Boolean)
    || null
}

function isConfidentPublicProductMatch(product, ...ids) {
  if (!product) return false
  const modelCodes = new Set(ids.map(id => extractModelCode(id)).filter(Boolean))
  if (modelCodes.size && modelCodes.has(modelCodeFromPublicProduct(product))) return true
  if (isExactSkuGroupProduct(product, ...ids)) return true
  return ids.some(id => matchesPublicProductId(product, id))
}

function isExactSkuGroupProduct(product, ...ids) {
  if (!product?.product_group_key?.startsWith('sku:')) return false
  const skuGroupKeys = new Set(ids.map(skuGroupKeyFromPublicId).filter(Boolean))
  return skuGroupKeys.has(product.product_group_key)
}

function withRequestedVariant(product, id) {
  const cleanId = cleanText(id)
  const variants = Array.isArray(product?.variants) ? [...product.variants] : []
  const selectedIndex = variants.findIndex(variant => [
    variant.id,
    variant.sku,
    variant.platform_sku,
    variant.platform_product_id,
    variant.platform_variation_id,
    ...(variant.platform_product_ids || []),
    ...(variant.platform_variation_ids || [])
  ].map(cleanText).includes(cleanId))
  if (selectedIndex <= 0) {
    return {
      ...product,
      requested_variant_id: selectedIndex === 0 ? firstText(variants[0]?.id, variants[0]?.sku) : ''
    }
  }
  const selected = variants[selectedIndex]
  variants.splice(selectedIndex, 1)
  variants.unshift(selected)
  const selectedPrice = priceOfVariant(selected)
  const selectedStock = numberValue(selected.stock)
  return {
    ...product,
    variants,
    image: firstImage(selected.image, product.image),
    images: firstImage(selected.image) ? [selected.image, ...(product.images || []).filter(image => image !== selected.image)] : product.images,
    price: selectedPrice || product.price,
    price_display: selectedPrice || product.price_display,
    price_final: selectedPrice || product.price_final,
    stock: selectedStock,
    requested_variant_id: firstText(selected.id, selected.sku),
    requested_variant_sku: firstText(selected.sku, selected.platform_sku),
    default_variant_id: firstText(selected.id, selected.sku),
    default_variant_sku: firstText(selected.sku, selected.platform_sku)
  }
}

function lookupExpansionQueries(cleanId, product, coreProduct) {
  const coreModelCode = coreProduct
    ? extractModelCode(
      coreProduct.title,
      coreProduct.name,
      coreProduct.product_name,
      coreProduct.variation_name,
      coreProduct.sku,
      coreProduct.platform_sku
    )
    : ''
  return [...new Set([
    product?.product_model_code,
    product?.title,
    product?.name,
    coreModelCode,
    product?.sku,
    product?.platform_sku,
    product?.platform_product_id,
    ...(product?.platform_product_ids || []),
    ...(product?.legacy_ids || []),
    coreProduct?.platform_product_id,
    coreProduct?.platform_item_id,
    coreProduct?.platform_variation_id
  ].map(cleanText).filter(value => value && value !== cleanId))]
}

export async function getPublicSiteProduct(env, id) {
  const cleanId = cleanText(id)
  if (!cleanId) return null
  if (await getWebsitePublicationCatalogMode(env) === 'live') {
    const rooted = await tryGetRootPublicProduct(env, cleanId)
    if (rooted !== null) return rooted || null
  }
  const lookupId = canonicalPublicCatalogLookupId(cleanId)
  const result = await listPublicSiteProducts(env, {
    query: lookupId,
    platform: 'shopee',
    limit: 120,
    availableOnly: false
  })
  const product = findPreferredPublicProduct(result.products || [], cleanId, lookupId)
  const coreProduct = await getCoreProductBySku(env, cleanId)
    || (lookupId !== cleanId ? await getCoreProductBySku(env, lookupId) : null)
  const exactSkuGroup = isExactSkuGroupProduct(product, cleanId, lookupId)
  if (isConfidentPublicProductMatch(product, cleanId, lookupId)
    && (!exactSkuGroup || numberValue(product?.variant_count) > 1)) {
    return withRequestedVariant(product, cleanId)
  }
  if (product && numberValue(product.variant_count) > 1) {
    return withRequestedVariant(product, cleanId)
  }
  for (const query of lookupExpansionQueries(cleanId, product, coreProduct)) {
    const expanded = await listPublicSiteProducts(env, {
      query,
      platform: 'shopee',
      limit: 120,
      availableOnly: false
    })
    const grouped = findPreferredPublicProduct(expanded.products || [], cleanId, lookupId, query)
    if (grouped && numberValue(grouped.variant_count) > 1) {
      return withRequestedVariant(grouped, cleanId)
    }
  }
  if (product) return withRequestedVariant(product, cleanId)
  const grouped = coreProduct ? await applyPublicCatalogOverrides(env, groupPublicProducts([publicProductFromCore(coreProduct)])) : []
  return grouped[0] ? withRequestedVariant(grouped[0], cleanId) : null
}
