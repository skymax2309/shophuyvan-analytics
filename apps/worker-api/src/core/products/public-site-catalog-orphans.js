function cleanText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim()
}

function lowerText(value) {
  return cleanText(value).toLowerCase()
}

function searchNeedles(value) {
  const query = cleanText(value).slice(0, 160)
  if (!query) return []
  const codes = [...query.matchAll(/[KH]\s*[-_]?\s*\d{2,5}/gi)].map(match => match[0].replace(/\s+/g, ''))
  return [...new Set([query, ...codes].map(lowerText).filter(Boolean))]
}

export function buildOrphanVariationWhere({ query = '', platform = '', shopTerms = [] } = {}) {
  const where = ['(p.sku IS NULL OR COALESCE(p.product_name, \'\') = \'\')', "COALESCE(v.internal_sku, '') != ''", "COALESCE(v.product_name, '') != ''"]
  const params = []
  const cleanPlatform = lowerText(platform)
  if (cleanPlatform) {
    where.push("LOWER(COALESCE(v.platform, '')) = ?")
    params.push(cleanPlatform)
  }
  const shops = shopTerms.map(cleanText).filter(Boolean)
  if (shops.length) {
    where.push(`COALESCE(v.shop, '') IN (${shops.map(() => '?').join(',')})`)
    params.push(...shops)
  }
  const needles = searchNeedles(query)
  if (needles.length) {
    const fields = ['v.internal_sku', 'v.platform_sku', 'v.product_name', 'v.variation_name', 'v.platform_item_id']
    const groups = needles.map(needle => {
      const like = `%${needle.replace(/[%_\\]/g, '\\$&')}%`
      params.push(...fields.map(() => like))
      return `(${fields.map(field => `LOWER(COALESCE(${field}, '')) LIKE ? ESCAPE '\\'`).join(' OR ')})`
    })
    where.push(`(${groups.join(' OR ')})`)
  }
  return { sql: where.join(' AND '), params }
}

export async function listOrphanVariationRows(env, options = {}) {
  if (!env?.DB?.prepare) return []
  const { sql, params } = buildOrphanVariationWhere(options)
  const limit = Math.min(Math.max(Number(options.limit || 200) || 200, 1), 2000)
  const { results } = await env.DB.prepare(`
    SELECT
      v.internal_sku AS product_sku,
      v.internal_sku AS sku,
      v.product_name,
      v.product_name AS variation_product_name,
      v.variation_name,
      v.image_url AS variation_image_url,
      v.platform,
      v.shop,
      v.platform_sku,
      v.platform_item_id AS platform_product_id,
      v.model_id AS platform_variation_id,
      v.price,
      v.discount_price,
      v.stock AS variation_stock,
      v.updated_at
    FROM product_variations v
    LEFT JOIN products p ON p.sku = v.internal_sku
    WHERE ${sql}
    ORDER BY COALESCE(v.updated_at, '') DESC, v.internal_sku, v.platform_sku
    LIMIT ?
  `).bind(...params, limit).all()
  return results || []
}
