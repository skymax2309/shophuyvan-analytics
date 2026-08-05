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

export function firstPublicImage(...values) {
  for (const value of values) {
    if (Array.isArray(value)) {
      const nested = firstPublicImage(...value)
      if (nested) return nested
      continue
    }
    if (value && typeof value === 'object') {
      const nested = firstPublicImage(value.image_url, value.image, value.url, value.src, value.thumbnail_url, value.thumb_url, value.poster_url)
      if (nested) return nested
      continue
    }
    const text = cleanText(value)
    if (text && !['undefined', 'null'].includes(text.toLowerCase())) return text
  }
  return ''
}

export function publicImageListFrom(...values) {
  const images = []
  for (const value of values) {
    if (Array.isArray(value)) {
      images.push(...publicImageListFrom(...value))
      continue
    }
    const image = firstPublicImage(value)
    if (image) images.push(image)
  }
  return [...new Set(images)]
}

export function roundPublicMetric(value, digits = 1) {
  const number = numberValue(value)
  if (number <= 0) return 0
  const scale = 10 ** digits
  return Math.round(number * scale) / scale
}

export function publicCatalogBooleanOption(value) {
  return value === true || value === 1 || value === '1' || lowerText(value) === 'true' || lowerText(value) === 'yes'
}

export function compactPublicProduct(product = {}) {
  const image = firstPublicImage(product.image, product.images)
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
    sold: numberValue(product.sold),
    sold_count: numberValue(product.sold_count || product.sold),
    total_sold: numberValue(product.total_sold || product.sold),
    rating: numberValue(product.rating),
    rating_avg: numberValue(product.rating_avg || product.rating),
    rating_count: numberValue(product.rating_count),
    review_count: numberValue(product.review_count || product.rating_count),
    category: product.category,
    category_id: product.category_id || product.category_slug,
    category_slug: product.category_slug,
    variant_count: numberValue(product.variant_count),
    variant_summary: product.variant_summary,
    product_group_key: product.product_group_key,
    public_root_key: product.public_root_key,
    public_slug: product.public_slug,
    public_title_override: Boolean(product.public_title_override),
    public_catalog_override_id: product.public_catalog_override_id,
    default_variant_id: product.default_variant_id,
    default_variant_sku: product.default_variant_sku,
    source: product.source,
    source_badge: product.source_badge,
    updated_at: product.updated_at
  }
}

export function catalogMetricsJoinSql(enabled) {
  return enabled ? `
    LEFT JOIN (
      SELECT
        LOWER(COALESCE(platform, '')) AS metric_platform,
        platform_item_id,
        MAX(COALESCE(product_name, '')) AS product_name,
        MAX(COALESCE(sale_count, 0)) AS sale_count,
        MAX(COALESCE(comment_count, 0)) AS comment_count,
        MAX(COALESCE(rating_star, 0)) AS rating_star
      FROM marketplace_product_catalog_snapshots
      WHERE COALESCE(platform_item_id, '') != ''
      GROUP BY LOWER(COALESCE(platform, '')), platform_item_id
    ) cms
      ON cms.metric_platform = LOWER(COALESCE(v.platform, ''))
     AND COALESCE(cms.platform_item_id, '') = COALESCE(v.platform_item_id, '')
  ` : ''
}

export function reviewMetricsJoinSql(enabled) {
  return enabled ? `
    LEFT JOIN (
      SELECT
        LOWER(COALESCE(platform, '')) AS review_platform,
        platform_item_id,
        COUNT(CASE WHEN COALESCE(rating_overall, 0) > 0 THEN 1 END) AS review_count,
        AVG(CASE WHEN COALESCE(rating_overall, 0) > 0 THEN rating_overall END) AS review_rating_avg
      FROM marketplace_product_reviews
      WHERE COALESCE(platform_item_id, '') != ''
      GROUP BY LOWER(COALESCE(platform, '')), platform_item_id
    ) rvm
      ON rvm.review_platform = LOWER(COALESCE(v.platform, ''))
     AND COALESCE(rvm.platform_item_id, '') = COALESCE(v.platform_item_id, '')
  ` : ''
}
