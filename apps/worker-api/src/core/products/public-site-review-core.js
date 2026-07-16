import { getPublicSiteProduct } from './public-site-catalog-core.js'

const PUBLIC_REVIEW_DEFAULT_LIMIT = 12
const PUBLIC_REVIEW_MAX_LIMIT = 30
const PUBLIC_REVIEW_MAX_IMAGES = 8
const PUBLIC_REVIEW_MAX_VIDEOS = 3
const PUBLIC_REVIEW_LOOKUP_MAX_ITEM_IDS = 48
const PUBLIC_REVIEW_LOOKUP_MAX_SKUS = 48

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

function clampInteger(value, fallback, min, max) {
  const number = Math.round(Number(value))
  if (!Number.isFinite(number)) return fallback
  return Math.max(min, Math.min(max, number))
}

function parseJson(value, fallback) {
  if (!value) return fallback
  let current = value
  for (let i = 0; i < 2; i += 1) {
    if (typeof current !== 'string') return current
    try {
      current = JSON.parse(current)
    } catch {
      return fallback
    }
  }
  return current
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

function uniqueCleanValues(values = [], max = 80) {
  const seen = new Set()
  const output = []
  for (const value of values.flat(Infinity)) {
    const text = cleanText(value)
    if (!text || seen.has(text)) continue
    seen.add(text)
    output.push(text)
    if (output.length >= max) break
  }
  return output
}

export function productReviewLookupKeys(product, requestedId) {
  const variants = Array.isArray(product?.variants) ? product.variants : []
  const platformItemIds = uniqueCleanValues([
    requestedId,
    product?.platform_product_id,
    ...(product?.platform_product_ids || []),
    ...variants.flatMap(variant => [
      variant?.platform_product_id,
      ...(variant?.platform_product_ids || []),
      variant?.platform_item_id
    ])
  ], PUBLIC_REVIEW_LOOKUP_MAX_ITEM_IDS)
  const skus = uniqueCleanValues([
    requestedId,
    product?.sku,
    product?.platform_sku,
    product?.default_variant_sku,
    ...variants.flatMap(variant => [
      variant?.sku,
      variant?.platform_sku
    ])
  ], PUBLIC_REVIEW_LOOKUP_MAX_SKUS)
  return { platform_item_ids: platformItemIds, skus }
}

function isSafePublicUrl(value) {
  const text = cleanText(value)
  if (!text) return false
  try {
    const url = new URL(text)
    return ['http:', 'https:'].includes(url.protocol)
  } catch {
    return false
  }
}

function collectUrlValues(value) {
  if (!value) return []
  if (Array.isArray(value)) return value.flatMap(collectUrlValues)
  if (typeof value === 'string') return isSafePublicUrl(value) ? [value] : []
  if (typeof value !== 'object') return []

  return collectUrlValues(value.url || value.src || value.image_url || value.video_url || value.play_url)
}

function collectUrlsByKeys(value, keys = []) {
  if (!value) return []
  if (Array.isArray(value)) return value.flatMap(item => collectUrlsByKeys(item, keys))
  if (typeof value !== 'object') return []

  const output = []
  for (const [key, item] of Object.entries(value)) {
    if (keys.includes(key)) output.push(...collectUrlValues(item))
    else output.push(...collectUrlsByKeys(item, keys))
  }
  return output
}

export function collectPublicReviewMedia(mediaPayload) {
  const payload = parseJson(mediaPayload, {})
  const imageKeys = [
    'image_url_list',
    'review_images',
    'images',
    'image_urls',
    'image_url',
    'thumbnail_url',
    'thumb_url'
  ]
  const videoKeys = [
    'video_url_list',
    'review_videos',
    'videos',
    'video_urls',
    'video_url',
    'play_url'
  ]
  const images = uniqueCleanValues(collectUrlsByKeys(payload, imageKeys), PUBLIC_REVIEW_MAX_IMAGES)
  const videos = uniqueCleanValues(collectUrlsByKeys(payload, videoKeys), PUBLIC_REVIEW_MAX_VIDEOS)
  return { images, videos }
}

export function maskPublicBuyerName(value) {
  const text = cleanText(value).replace(/\s+/g, ' ')
  if (!text) return 'Khach mua hang'
  const safe = text.includes('@') ? text.split('@')[0] : text
  if (safe.length <= 1) return `${safe}***`
  if (safe.length <= 3) return `${safe.slice(0, 1)}***`
  return `${safe.slice(0, 2)}***${safe.slice(-1)}`
}

function sanitizePublicReviewText(value) {
  return cleanText(value)
    .replace(/https?:\/\/\S+/gi, '[link da an]')
    .replace(/(?:\+?84|0)(?:[\s.-]?\d){8,11}/g, '[so dien thoai da an]')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .slice(0, 900)
    .trim()
}

function isPublicReviewStatus(value) {
  const status = lowerText(value)
  return !['hidden', 'deleted', 'blocked', 'private', 'spam'].includes(status)
}

export function normalizePublicReviewRow(row = {}) {
  if (!isPublicReviewStatus(row.review_status)) return null
  const rating = numberValue(row.rating_overall || row.rating_product)
  if (!(rating > 0)) return null
  const media = collectPublicReviewMedia(row.media_payload)
  const text = sanitizePublicReviewText(row.review_text)
  if (!text && media.images.length === 0 && media.videos.length === 0) return null
  return {
    id: `rv_${cleanText(row.id) || cleanText(row.review_id)}`,
    platform: lowerText(row.platform),
    source_label: marketplaceLabel(row.platform),
    shop: cleanText(row.shop),
    buyer_name: maskPublicBuyerName(row.buyer_name),
    rating,
    text,
    has_media: media.images.length > 0 || media.videos.length > 0,
    images: media.images,
    videos: media.videos,
    reviewed_at: cleanText(row.reviewed_at),
    synced_at: cleanText(row.synced_at)
  }
}

function marketplaceLabel(platform) {
  const key = lowerText(platform)
  if (key === 'shopee') return 'Shopee'
  if (key === 'lazada') return 'Lazada'
  if (key === 'tiktok') return 'TikTok Shop'
  return key ? key.toUpperCase() : 'San TMDT'
}

function buildLookupWhere(keys, options = {}) {
  const conditions = []
  const binds = []
  if (keys.platform_item_ids.length) {
    conditions.push(`COALESCE(platform_item_id, '') IN (${keys.platform_item_ids.map(() => '?').join(', ')})`)
    binds.push(...keys.platform_item_ids)
  }
  if (keys.skus.length) {
    conditions.push(`COALESCE(item_sku, '') IN (${keys.skus.map(() => '?').join(', ')})`)
    binds.push(...keys.skus)
  }
  if (!conditions.length) return null

  const rating = clampInteger(options.rating, 0, 0, 5)
  const filters = [
    `(${conditions.join(' OR ')})`,
    `COALESCE(rating_overall, 0) > 0`,
    `(COALESCE(review_text, '') != '' OR COALESCE(has_media, 0) = 1)`,
    `LOWER(COALESCE(review_status, '')) NOT IN ('hidden', 'deleted', 'blocked', 'private', 'spam')`
  ]
  if (options.media === '1' || options.media === 'true') filters.push(`COALESCE(has_media, 0) = 1`)
  if (rating > 0) {
    filters.push(`CAST(COALESCE(rating_overall, 0) AS INTEGER) = ?`)
    binds.push(rating)
  }
  return { where: filters.join(' AND '), binds }
}

async function readReviewRows(env, keys, options = {}) {
  const lookup = buildLookupWhere(keys, options)
  if (!lookup) return { rows: [], summary: null }
  const limit = clampInteger(options.limit, PUBLIC_REVIEW_DEFAULT_LIMIT, 1, PUBLIC_REVIEW_MAX_LIMIT)
  const page = clampInteger(options.page, 1, 1, 1000)
  const offset = (page - 1) * limit

  const summary = await env.DB.prepare(`
    SELECT
      COUNT(*) AS total,
      COUNT(CASE WHEN COALESCE(has_media, 0) = 1 THEN 1 END) AS with_media,
      AVG(CASE WHEN COALESCE(rating_overall, 0) > 0 THEN rating_overall END) AS rating_avg,
      MAX(COALESCE(synced_at, '')) AS latest_synced_at
    FROM marketplace_product_reviews
    WHERE ${lookup.where}
  `).bind(...lookup.binds).first()

  const { results } = await env.DB.prepare(`
    SELECT
      id,
      platform,
      shop,
      review_id,
      buyer_name,
      rating_overall,
      rating_product,
      review_text,
      review_status,
      has_media,
      media_payload,
      reviewed_at,
      synced_at
    FROM marketplace_product_reviews
    WHERE ${lookup.where}
    ORDER BY
      COALESCE(has_media, 0) DESC,
      CASE WHEN COALESCE(review_text, '') != '' THEN 0 ELSE 1 END ASC,
      COALESCE(reviewed_at, '') DESC,
      COALESCE(rating_overall, 0) DESC
    LIMIT ? OFFSET ?
  `).bind(...lookup.binds, limit, offset).all()

  return {
    rows: results || [],
    summary: summary || {},
    page,
    limit
  }
}

export async function getPublicSiteProductReviews(env, id, options = {}) {
  const requestedId = cleanText(id)
  if (!requestedId) {
    return emptyPublicReviews('missing_product_id')
  }
  if (!await tableExists(env, 'marketplace_product_reviews')) {
    return emptyPublicReviews('review_table_missing')
  }

  const product = await getPublicSiteProduct(env, requestedId).catch(() => null)
  const keys = productReviewLookupKeys(product, requestedId)
  const data = await readReviewRows(env, keys, options)
  const reviews = data.rows
    .map(normalizePublicReviewRow)
    .filter(Boolean)

  return {
    ok: true,
    source: 'Product/Warehouse Review Core public read-model',
    source_note: 'Cap nhat tong tu cac san TMDT',
    match_state: reviews.length ? 'matched_public_reviews' : 'empty_public_reviews',
    product_id: requestedId,
    product_title: cleanText(product?.title || product?.name),
    page: data.page || 1,
    limit: data.limit || PUBLIC_REVIEW_DEFAULT_LIMIT,
    total: numberValue(data.summary?.total),
    with_media: numberValue(data.summary?.with_media),
    rating_avg: Math.round(numberValue(data.summary?.rating_avg) * 10) / 10,
    latest_synced_at: cleanText(data.summary?.latest_synced_at),
    lookup: {
      platform_item_count: keys.platform_item_ids.length,
      sku_count: keys.skus.length
    },
    reviews
  }
}

function emptyPublicReviews(matchState) {
  return {
    ok: true,
    source: 'Product/Warehouse Review Core public read-model',
    source_note: 'Cap nhat tong tu cac san TMDT',
    match_state: matchState,
    page: 1,
    limit: PUBLIC_REVIEW_DEFAULT_LIMIT,
    total: 0,
    with_media: 0,
    rating_avg: 0,
    latest_synced_at: '',
    lookup: { platform_item_count: 0, sku_count: 0 },
    reviews: []
  }
}
