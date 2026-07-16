import {
  firstPublicImage as firstImage,
  publicImageListFrom as imageListFrom,
  roundPublicMetric
} from './public-site-catalog-helpers.js'

const OVERRIDE_TABLE = 'public_catalog_overrides'
const OVERRIDE_STATUSES = new Set(['active', 'inactive'])

function cleanText(value, maxLength = 0) {
  const text = String(value ?? '').replace(/\u00a0/g, ' ').trim()
  return maxLength > 0 ? text.slice(0, maxLength) : text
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

function normalizeKey(value) {
  return lowerText(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\u0111/g, 'd')
    .replace(/\u0110/g, 'd')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function slugify(value) {
  return normalizeKey(value).replace(/\s+/g, '-').replace(/^-+|-+$/g, '').slice(0, 140)
}

function nowIso() {
  return new Date().toISOString()
}

function randomId() {
  return globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`
}

function publicRootIdFromKey(key) {
  const clean = cleanText(key)
  if (!clean) return ''
  const [kind, ...rest] = clean.split(':')
  const suffix = rest.join(':') || clean
  if (kind === 'model') return cleanText(suffix).replace(/\s+/g, '-')
  if (kind === 'sku') return `SKU-${slugify(suffix) || 'product'}`
  if (kind === 'listing') return cleanText(suffix).replace(/\s+/g, '-')
  if (kind === 'name') return `SP-${slugify(suffix) || 'product'}`
  return `ROOT-${slugify(suffix) || slugify(clean) || 'product'}`
}

function actorName(user = {}) {
  return cleanText(user.email || user.username || user.id || user.role || 'admin', 120)
}

function normalizeStatus(value) {
  const status = lowerText(value || 'active')
  return OVERRIDE_STATUSES.has(status) ? status : 'active'
}

async function tableExists(env, tableName) {
  if (!env?.DB) return false
  const row = await env.DB.prepare(`
    SELECT name
    FROM sqlite_master
    WHERE type = 'table' AND name = ?
    LIMIT 1
  `).bind(tableName).first()
  return Boolean(row?.name)
}

export async function ensurePublicCatalogOverrideTables(env) {
  await env.DB.batch([
    env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS ${OVERRIDE_TABLE} (
        id TEXT PRIMARY KEY,
        group_key TEXT NOT NULL UNIQUE,
        root_key TEXT NOT NULL,
        public_title TEXT DEFAULT '',
        public_slug TEXT DEFAULT '',
        status TEXT DEFAULT 'active',
        admin_note TEXT DEFAULT '',
        created_by TEXT DEFAULT '',
        updated_by TEXT DEFAULT '',
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP
      )
    `),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_public_catalog_overrides_status ON ${OVERRIDE_TABLE}(status, updated_at DESC)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_public_catalog_overrides_root ON ${OVERRIDE_TABLE}(root_key, status)`)
  ])
}

export function publicCatalogOverrideFromRow(row = {}) {
  const groupKey = cleanText(row.group_key, 220)
  const publicTitle = cleanText(row.public_title, 180)
  return {
    id: cleanText(row.id),
    group_key: groupKey,
    root_key: cleanText(row.root_key || groupKey, 220),
    public_title: publicTitle,
    public_slug: cleanText(row.public_slug || slugify(publicTitle), 140),
    status: normalizeStatus(row.status),
    admin_note: cleanText(row.admin_note, 500),
    created_by: cleanText(row.created_by, 120),
    updated_by: cleanText(row.updated_by, 120),
    created_at: cleanText(row.created_at),
    updated_at: cleanText(row.updated_at)
  }
}

function overrideInput(input = {}, user = {}) {
  const groupKey = cleanText(input.group_key || input.product_group_key, 220)
  if (!groupKey) throw new Error('PUBLIC_CATALOG_GROUP_REQUIRED')
  const publicTitle = cleanText(input.public_title || input.title || input.name, 180)
  const rootKey = cleanText(input.root_key || input.public_root_key || groupKey, 220)
  if (rootKey !== groupKey) {
    throw new Error('PUBLIC_CATALOG_CROSS_ROOT_NOT_READY')
  }
  return {
    id: cleanText(input.id) || randomId(),
    group_key: groupKey,
    root_key: rootKey,
    public_title: publicTitle,
    public_slug: cleanText(input.public_slug || input.slug || slugify(publicTitle), 140),
    status: normalizeStatus(input.status),
    admin_note: cleanText(input.admin_note || input.note, 500),
    actor: actorName(user),
    now: nowIso()
  }
}

export function applyPublicCatalogOverrideToProduct(product = {}, override = {}) {
  const row = publicCatalogOverrideFromRow(override)
  if (!row.group_key || row.status !== 'active') return { ...product }
  const nextTitle = row.public_title || product.title || product.name || ''
  const rootKey = row.root_key || product.product_group_key || row.group_key
  const rootId = publicRootIdFromKey(rootKey) || product.id
  return {
    ...product,
    id: rootId,
    key: rootId,
    group_id: rootId,
    public_catalog_detected_group_key: product.public_catalog_detected_group_key || product.product_group_key || row.group_key,
    public_catalog_override_id: row.id,
    public_title_override: Boolean(row.public_title),
    product_group_key: rootKey,
    public_root_key: rootKey,
    public_slug: row.public_slug || product.public_slug || '',
    title: nextTitle,
    name: nextTitle,
    source_badge: product.source_badge || 'Product Core',
    legacy_ids: [...new Set([...(product.legacy_ids || []), row.group_key, rootKey, product.product_group_key].map(value => cleanText(value)).filter(Boolean))]
  }
}

function variantKey(variant = {}, index = 0) {
  const primary = normalizeKey(firstText(variant.sku, variant.platform_sku, variant.id))
  if (primary) return primary
  const label = normalizeKey(firstText(variant.name, variant.title))
  if (!label || ['default', 'mac dinh'].includes(label)) return `anonymous:${index}`
  return `label:${label}:${index}`
}

function priceOfVariant(variant = {}) {
  const sale = numberValue(variant.price_sale ?? variant.sale_price)
  const price = numberValue(variant.price)
  return sale > 0 ? sale : price
}

function mergeVariants(left = [], right = []) {
  const map = new Map()
  const variants = [...left, ...right]
  for (let index = 0; index < variants.length; index += 1) {
    const variant = variants[index]
    const key = variantKey(variant, index)
    if (!key) continue
    if (!map.has(key)) {
      map.set(key, { ...variant })
      continue
    }
    const current = map.get(key)
    const currentPrice = priceOfVariant(current)
    const nextPrice = priceOfVariant(variant)
    if (nextPrice > 0 && (!currentPrice || nextPrice < currentPrice)) {
      current.price = variant.price
      current.sale_price = variant.sale_price
      current.price_sale = variant.price_sale
    }
    current.stock = Math.max(numberValue(current.stock), numberValue(variant.stock))
    current.qty = current.stock
    current.quantity = current.stock
    current.image = firstImage(current.image, variant.image)
    current.images = imageListFrom(current.images || [], variant.images || [])
  }
  return [...map.values()]
}

function mergePublicCatalogGroup(base = {}, incoming = {}) {
  const variants = mergeVariants(base.variants || [], incoming.variants || [])
  const prices = variants.map(priceOfVariant).filter(value => value > 0)
  const fallbackPrices = [base.price_display, base.price_final, base.price, incoming.price_display, incoming.price_final, incoming.price]
    .map(numberValue)
    .filter(value => value > 0)
  const minPrice = prices.length ? Math.min(...prices) : (fallbackPrices.length ? Math.min(...fallbackPrices) : 0)
  const maxPrice = prices.length ? Math.max(...prices) : minPrice
  const stockTotal = variants.reduce((sum, variant) => sum + numberValue(variant.stock), 0)
  const ratingWeight = numberValue(base.rating_count) + numberValue(incoming.rating_count)
  const ratingAvg = ratingWeight > 0
    ? roundPublicMetric(((numberValue(base.rating_avg || base.rating) * numberValue(base.rating_count)) + (numberValue(incoming.rating_avg || incoming.rating) * numberValue(incoming.rating_count))) / ratingWeight)
    : numberValue(base.rating_avg || base.rating || incoming.rating_avg || incoming.rating)
  const soldTotal = numberValue(base.sold || base.sold_count || base.total_sold) + numberValue(incoming.sold || incoming.sold_count || incoming.total_sold)
  return {
    ...base,
    variants,
    legacy_ids: [...new Set([...(base.legacy_ids || []), ...(incoming.legacy_ids || [])].map(value => cleanText(value)).filter(Boolean))],
    platform_product_ids: [...new Set([...(base.platform_product_ids || []), ...(incoming.platform_product_ids || [])].map(value => cleanText(value)).filter(Boolean))],
    images: imageListFrom(base.images || [], incoming.images || []),
    detail_images: imageListFrom(base.detail_images || [], incoming.detail_images || []),
    description_images: imageListFrom(base.description_images || [], incoming.description_images || []),
    videos: [...new Set([...(base.videos || []), ...(incoming.videos || [])].map(value => cleanText(value)).filter(Boolean))],
    image: firstImage(base.image, incoming.image, base.images, incoming.images),
    price: minPrice || numberValue(base.price || incoming.price),
    price_display: minPrice || numberValue(base.price_display || incoming.price_display),
    price_final: minPrice || numberValue(base.price_final || incoming.price_final),
    price_range: { min: minPrice || 0, max: maxPrice || minPrice || 0 },
    stock: stockTotal,
    stock_total: stockTotal,
    sold: soldTotal,
    sold_count: soldTotal,
    total_sold: soldTotal,
    rating: ratingAvg,
    rating_avg: ratingAvg,
    rating_count: ratingWeight,
    review_count: ratingWeight,
    variant_count: variants.length,
    variant_summary: variants.length > 1 ? `${variants.length} phân loại` : '',
    default_variant_id: firstText(variants[0]?.id, variants[0]?.sku, base.default_variant_id),
    default_variant_sku: firstText(variants[0]?.sku, variants[0]?.platform_sku, base.default_variant_sku),
    public_catalog_merged_group_keys: [...new Set([...(base.public_catalog_merged_group_keys || []), incoming.public_catalog_detected_group_key, incoming.product_group_key].map(value => cleanText(value)).filter(Boolean))]
  }
}

function mergePublicCatalogOverrides(products = []) {
  const map = new Map()
  const order = []
  for (const product of products) {
    const key = cleanText(product.product_group_key)
    if (!key) continue
    if (!map.has(key)) {
      map.set(key, product)
      order.push(key)
      continue
    }
    map.set(key, mergePublicCatalogGroup(map.get(key), product))
  }
  return order.map(key => map.get(key)).filter(Boolean)
}

async function activeOverridesForGroupKeys(env, groupKeys = []) {
  const keys = [...new Set(groupKeys.map(value => cleanText(value)).filter(Boolean))]
  if (!keys.length || !await tableExists(env, OVERRIDE_TABLE)) return new Map()
  const overrides = []
  const keySet = new Set(keys)
  if (keys.length > 80) {
    const { results } = await env.DB.prepare(`
      SELECT *
      FROM ${OVERRIDE_TABLE}
      WHERE status = 'active'
      LIMIT 2000
    `).all()
    return new Map((results || [])
      .map(publicCatalogOverrideFromRow)
      .filter(row => keySet.has(row.group_key))
      .map(row => [row.group_key, row]))
  }
  for (let i = 0; i < keys.length; i += 80) {
    const chunk = keys.slice(i, i + 80)
    const { results } = await env.DB.prepare(`
      SELECT *
      FROM ${OVERRIDE_TABLE}
      WHERE status = 'active'
        AND group_key IN (${chunk.map(() => '?').join(',')})
    `).bind(...chunk).all()
    overrides.push(...(results || []).map(publicCatalogOverrideFromRow))
  }
  return new Map(overrides.map(row => [row.group_key, row]))
}

export async function applyPublicCatalogOverrides(env, products = []) {
  if (!Array.isArray(products) || !products.length) return []
  const keys = products.map(product => product.product_group_key)
  const overrides = await activeOverridesForGroupKeys(env, keys)
  if (!overrides.size) return products
  const applied = products.map(product => {
    const override = overrides.get(cleanText(product.product_group_key))
    return override ? applyPublicCatalogOverrideToProduct(product, override) : product
  })
  return mergePublicCatalogOverrides(applied)
}

export async function listPublicCatalogOverrides(env, options = {}) {
  await ensurePublicCatalogOverrideTables(env)
  const where = []
  const params = []
  const status = cleanText(options.status)
  if (status && status !== 'all') {
    where.push('status = ?')
    params.push(normalizeStatus(status))
  }
  const query = cleanText(options.query || options.q || options.search, 160)
  if (query) {
    const like = `%${lowerText(query)}%`
    where.push(`(
      LOWER(COALESCE(group_key, '')) LIKE ?
      OR LOWER(COALESCE(root_key, '')) LIKE ?
      OR LOWER(COALESCE(public_title, '')) LIKE ?
      OR LOWER(COALESCE(admin_note, '')) LIKE ?
    )`)
    params.push(like, like, like, like)
  }
  const limit = Math.min(Math.max(Number(options.limit || 100) || 100, 1), 300)
  const sql = `
    SELECT *
    FROM ${OVERRIDE_TABLE}
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY updated_at DESC, group_key COLLATE NOCASE
    LIMIT ?
  `
  const { results } = await env.DB.prepare(sql).bind(...params, limit).all()
  return (results || []).map(publicCatalogOverrideFromRow)
}

export async function upsertPublicCatalogOverride(env, input = {}, user = {}) {
  const payload = overrideInput(input, user)
  await ensurePublicCatalogOverrideTables(env)
  const existing = await env.DB.prepare(`
    SELECT id, created_by, created_at
    FROM ${OVERRIDE_TABLE}
    WHERE group_key = ?
    LIMIT 1
  `).bind(payload.group_key).first()
  const id = existing?.id || payload.id
  await env.DB.prepare(`
    INSERT INTO ${OVERRIDE_TABLE} (
      id, group_key, root_key, public_title, public_slug, status,
      admin_note, created_by, updated_by, created_at, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(group_key) DO UPDATE SET
      root_key = excluded.root_key,
      public_title = excluded.public_title,
      public_slug = excluded.public_slug,
      status = excluded.status,
      admin_note = excluded.admin_note,
      updated_by = excluded.updated_by,
      updated_at = excluded.updated_at
  `).bind(
    id,
    payload.group_key,
    payload.root_key,
    payload.public_title,
    payload.public_slug,
    payload.status,
    payload.admin_note,
    existing?.created_by || payload.actor,
    payload.actor,
    existing?.created_at || payload.now,
    payload.now
  ).run()
  const row = await env.DB.prepare(`SELECT * FROM ${OVERRIDE_TABLE} WHERE group_key = ? LIMIT 1`).bind(payload.group_key).first()
  return publicCatalogOverrideFromRow(row)
}
