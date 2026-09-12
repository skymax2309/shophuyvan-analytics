import {
  firstPublicImage as firstImage,
  publicImageListFrom as imageListFrom,
  roundPublicMetric
} from './public-site-catalog-helpers.js'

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

function normalizeKey(value) {
  return lowerText(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\u0111/g, 'd')
    .replace(/\u0110/g, 'd')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function normalizeModelCode(value) {
  const match = cleanText(value).match(/^([KH])\s*[-_]?\s*(\d{2,5})$/i)
  if (!match) return ''
  return `K${match[2]}`
}

export function extractModelCodes(...values) {
  const joined = values.map(cleanText).filter(Boolean).join(' ')
  if (!joined) return []

  const strict = [...joined.matchAll(/(^|[^A-Za-z0-9])([KH]\s*[-_]?\s*\d{2,5})(?=$|[^A-Za-z0-9])/gi)]
    .map(match => normalizeModelCode(match[2]))
    .filter(Boolean)
  const compact = [...joined.matchAll(/[KH]\d{2,5}/gi)]
    .map(match => normalizeModelCode(match[0]))
    .filter(Boolean)

  const codes = [...new Set([...strict, ...compact])]
  const codeSet = new Set(codes)
  return codes.map(code => {
    const compactDigits = code.slice(1).replace(/^0+(?=\d)/, '')
    const withoutLeadingZero = `K${compactDigits}`
    return code !== withoutLeadingZero && codeSet.has(withoutLeadingZero)
      ? withoutLeadingZero
      : code
  }).filter((code, index, all) => all.indexOf(code) === index)
}

export function extractModelCode(...values) {
  const codes = extractModelCodes(...values)
  return codes.length === 1 ? codes[0] : ''
}

function groupIdFromKey(key) {
  const cleanKey = cleanText(key)
  const familyParts = cleanKey.startsWith('family:') ? cleanKey.split(':') : []
  const publicKey = familyParts.length >= 3
    ? `SP-${familyParts.at(-2)}-${familyParts.at(-1)}`
    : cleanKey
  return publicKey
    .replace(/^model:/, '')
    .replace(/^sku:/, 'SKU-')
    .replace(/^listing:/, '')
    .replace(/^name:/, 'SP-')
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
}

function priceOfVariant(variant = {}) {
  const sale = numberValue(variant.price_sale ?? variant.sale_price)
  const price = numberValue(variant.price)
  return sale > 0 ? sale : price
}

function sortableVariantPrice(variant = {}) {
  const price = priceOfVariant(variant)
  return price > 0 ? price : Number.MAX_SAFE_INTEGER
}

function variantKey(variant = {}) {
  return normalizeKey(firstText(variant.sku, variant.platform_sku, variant.id, variant.name, variant.title))
}

function looksDefaultPlaceholderVariant(variant = {}) {
  const label = normalizeKey(firstText(variant.name, variant.title))
  const sku = normalizeKey(firstText(variant.sku, variant.platform_sku, variant.id))
  return Boolean(variant.is_default_placeholder)
    || !label
    || ['mac dinh', 'default'].includes(label)
    || ['mac dinh', 'default'].includes(sku)
}

function removeDefaultPlaceholderVariants(variants = []) {
  const keep = variants.filter(variant => !looksDefaultPlaceholderVariant(variant))
  return keep.length ? keep : variants
}

function mergeVariant(existing, incoming) {
  const existingPrice = priceOfVariant(existing)
  const incomingPrice = priceOfVariant(incoming)
  if (incomingPrice > 0 && (!existingPrice || incomingPrice < existingPrice)) {
    existing.price = incoming.price
    existing.sale_price = incoming.sale_price
    existing.price_sale = incoming.price_sale
  }
  existing.stock = Math.max(numberValue(existing.stock), numberValue(incoming.stock))
  existing.qty = existing.stock
  existing.quantity = existing.stock
  existing.is_default_placeholder = Boolean(existing.is_default_placeholder || incoming.is_default_placeholder)
  existing.image = firstImage(existing.image, incoming.image)
  const existingImages = imageListFrom(existing.images || [])
  const incomingImages = imageListFrom(incoming.images || [])
  existing.images = existingImages.length ? existingImages : incomingImages
  existing.platform_product_ids = [...new Set([...(existing.platform_product_ids || []), incoming.platform_product_id].filter(Boolean))]
  existing.platform_variation_ids = [...new Set([...(existing.platform_variation_ids || []), incoming.platform_variation_id].filter(Boolean))]
  existing.sold = Math.max(numberValue(existing.sold), numberValue(incoming.sold))
  existing.sold_count = existing.sold
  existing.total_sold = existing.sold
  existing.rating_count = Math.max(numberValue(existing.rating_count), numberValue(incoming.rating_count))
  existing.review_count = Math.max(numberValue(existing.review_count), numberValue(incoming.review_count))
  existing.rating_avg = numberValue(existing.rating_avg) || numberValue(incoming.rating_avg)
  existing.rating = numberValue(existing.rating) || numberValue(incoming.rating)
  return existing
}

function titleWithoutDefaultSuffix(value) {
  const text = cleanText(value)
  if (!text) return ''
  for (const separator of [' - ', ' \u2013 ', ' \u2014 ', ' | ', ' / ', ': ']) {
    const index = text.lastIndexOf(separator)
    if (index <= 0) continue
    const suffix = normalizeKey(text.slice(index + separator.length))
    if (['mac dinh', 'default'].includes(suffix)) return text.slice(0, index).trim()
  }
  return text
}

function repairCommonGluedWords(value) {
  return cleanText(value)
    .replace(/\b(M[UŨ]I)\s*KHOAN\b/gi, '$1 KHOAN')
    .replace(/\bTAC\s*KE\b/gi, 'TAC KE')
    .replace(/\bTẮC\s*KÊ\b/gi, 'TẮC KÊ')
}

function stripQuantityPrefix(value) {
  return cleanText(value)
    .replace(/^\s*\d+\s*(?=(?:mũi|mui|bộ|bo|cái|cai|miếng|mieng|remote|combo|cuộn|cuon|cây|cay|tắc|tac)\b)/i, '')
    .replace(/^\s*\d+(?=Bộ|Bo|bộ|bo)/, '')
    .replace(/^\s*\d+\s+(?=\p{L})/u, '')
    .trim()
}

function stripVariantPackagingPrefix(value) {
  return cleanText(value)
    .replace(/^\s*combo\s*\d+\s*(?:lọ|lo)?\s+/iu, '')
    .replace(/^\s*\d+\s*(?:lọ|lo)\s+/iu, '')
    .replace(/^\s*(?:lọ|lo)\s+/iu, '')
    .trim()
}

function humanizeSkuTitle(value) {
  return cleanText(value)
    .replace(/^\d{5,}[_\s-]+(?=[A-Za-zÀ-ỹ])/u, '')
    .replace(/_+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/([A-Za-zÀ-ỹ])([KH]\d{2,5})$/iu, '$1 $2')
    .trim()
}

function looksTechnicalSkuTitle(value) {
  const text = cleanText(value)
  return /^\d{5,}[_\s-]+[A-Za-zÀ-ỹ]/u.test(text) || (/\d/.test(text) && /_/.test(text))
}

function stripModelCodes(value, codes = []) {
  let text = cleanText(value)
  for (const code of codes) {
    const digits = code.replace(/^\D+/, '')
    text = text.replace(new RegExp(`\\b[KH]\\s*[-_]?\\s*${digits}\\b`, 'gi'), ' ')
    text = text.replace(new RegExp(`[KH]${digits}(?=$|[^A-Za-z0-9])`, 'gi'), ' ')
  }
  return text.replace(/\s+/g, ' ').trim()
}

function stripVariantDimensionSize(value) {
  const text = cleanText(value)
  const normalized = normalizeKey(text)
  if (!/\b(mui khoan|tac ke)\b/i.test(normalized)) return text
  return text
    .replace(/\b\d+(?:[.,]\d+)?\s*(?:mm|cm)\s*(?:x|×|\*)\s*\d+(?:[.,]\d+)?\s*(?:mm|cm)\b/gi, ' ')
    .replace(/\b\d+(?:[.,]\d+)?\s*(?:mm|cm)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function publicTitleCandidate(value, modelCodes = []) {
  let title = titleWithoutDefaultSuffix(value)
  title = repairCommonGluedWords(title)
  if (looksTechnicalSkuTitle(title)) title = humanizeSkuTitle(title)
  title = stripVariantPackagingPrefix(title)
  title = stripQuantityPrefix(title)
  title = stripModelCodes(title, modelCodes)
  title = stripVariantDimensionSize(title)
  title = title.replace(/\s+/g, ' ').trim()
  if (!title) return ''
  return title
}

function scoreTitle(title, count) {
  const normalized = normalizeKey(title)
  let score = count * 1000 + Math.min(cleanText(title).length, 120)
  if (/^(mui khoan|mũi khoan|tac ke|tắc kê|remote|combo|bo |bộ |cuon |cuộn |mieng |miếng )/.test(normalized)) score += 80
  if (/\b(tac ke|tắc kê)\b/.test(normalized)) score += 5000
  if (/\bkt\b/i.test(title) || /\bbo kt\b/.test(normalized)) score -= 1200
  if (/^\d/.test(title)) score -= 100
  return score
}

function selectPublicGroupTitle(group) {
  const modelCodes = group._ambiguous_model_codes?.length ? group._ambiguous_model_codes : (group.product_model_code ? [group.product_model_code] : [])
  const catalogTitles = [...new Set((group._catalog_title_candidates || [])
    .map(rawTitle => publicTitleCandidate(rawTitle, modelCodes))
    .filter(Boolean))]
    .sort((left, right) => right.length - left.length)
  if (catalogTitles[0]) return catalogTitles[0]
  const counts = new Map()
  for (const rawTitle of group._title_candidates || []) {
    const title = publicTitleCandidate(rawTitle, modelCodes)
    const key = normalizeKey(title)
    if (!key) continue
    const current = counts.get(key) || { title, count: 0, score: 0 }
    current.count += 1
    current.score = scoreTitle(current.title, current.count)
    counts.set(key, current)
  }
  const ranked = [...counts.values()].sort((left, right) => right.score - left.score || right.title.length - left.title.length)
  return ranked[0]?.title || publicTitleCandidate(group.title || group.name, modelCodes) || cleanText(group.title || group.name)
}

function pushTitleCandidates(group, item, variant) {
  if (item.catalog_title) group._catalog_title_candidates.push(item.catalog_title)
  group._title_candidates.push(
    item.title,
    item.name,
    variant.name,
    variant.title
  )
}

function normalizedSkuKey(item, variant) {
  return normalizeKey(firstText(item.sku, item.platform_sku, variant.sku, variant.platform_sku))
}

function normalizedNameKey(item) {
  return normalizeKey(firstText(item.title, item.name))
}

function stableTextHash(value) {
  let hash = 2166136261
  for (const char of cleanText(value)) {
    hash ^= char.codePointAt(0)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(36)
}

function fallbackFamilyKey(item, listingId, platformKey, shopKey) {
  if (listingId) return ''
  const detailImages = [...new Set(imageListFrom(item.detail_images, item.description_images))].sort()
  if (detailImages.length < 2) return ''
  const familyName = normalizeKey(stripVariantPackagingPrefix(firstText(item.title, item.name)))
  if (!familyName) return ''
  const sourceScope = [platformKey || 'unknown-platform', shopKey || 'unknown-shop'].join(':')
  return `${sourceScope}:${familyName}:${stableTextHash(detailImages.join('|'))}`
}

function familyVariantLabel(variant, productTitle) {
  let label = humanizeSkuTitle(firstText(variant.sku, variant.platform_sku, variant.name, variant.title))
  const suffix = cleanText(productTitle).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (suffix) label = label.replace(new RegExp(`\\s*${suffix}$`, 'iu'), '')
  label = label
    .replace(/_+/g, ' ')
    .replace(/^combo\b/iu, 'Combo')
    .replace(/(^|\s)(?:lọ|lo)(?=\s|$)/giu, '$1lọ')
    .replace(/\s+/g, ' ')
    .trim()
  return label || firstText(variant.name, variant.title, variant.sku)
}

function familyVariantQuantity(variant) {
  const label = normalizeKey(firstText(variant.name, variant.sku))
  const match = label.match(/(?:^combo\s*)?(\d+)/)
  return match ? numberValue(match[1]) : Number.MAX_SAFE_INTEGER
}

function countKeys(rows, keyFn) {
  const counts = new Map()
  for (const row of rows) {
    const key = keyFn(row)
    if (!key) continue
    counts.set(key, (counts.get(key) || 0) + 1)
  }
  return counts
}

function unionFindNode(parent, key) {
  if (!parent.has(key)) parent.set(key, key)
  let root = key
  while (parent.get(root) !== root) root = parent.get(root)
  let cursor = key
  while (parent.get(cursor) !== cursor) {
    const next = parent.get(cursor)
    parent.set(cursor, root)
    cursor = next
  }
  return root
}

function unionFindMerge(parent, left, right) {
  const leftRoot = unionFindNode(parent, left)
  const rightRoot = unionFindNode(parent, right)
  if (leftRoot !== rightRoot) parent.set(rightRoot, leftRoot)
}

function listingGroupKey(scopeKey) {
  const safeScope = cleanText(scopeKey).replace(/[^a-z0-9]+/gi, '-')
  return safeScope ? `listing:${safeScope}` : ''
}

export function groupPublicProducts(items = []) {
  const input = items.map(item => {
    const variant = Array.isArray(item.variants) ? item.variants[0] || {} : {}
    const listingId = firstText(item.platform_product_id, variant.platform_product_id)
    const platformKey = normalizeKey(firstText(item.platform, variant.platform))
    const shopKey = normalizeKey(firstText(item.shop, variant.shop))
    const listingScopeKey = listingId
      ? [platformKey, shopKey, normalizeKey(listingId)].filter(Boolean).join(':')
      : ''
    const modelCodes = extractModelCodes(item.title, item.name, item.sku, item.platform_sku, variant.name, variant.sku)
    const code = modelCodes.length === 1 ? modelCodes[0] : ''
    const skuKey = normalizedSkuKey(item, variant)
    const familyKey = fallbackFamilyKey(item, listingId, platformKey, shopKey)
    return {
      item,
      variant,
      listingId,
      listingScopeKey,
      code,
      modelCodes,
      modelAmbiguous: modelCodes.length > 1,
      skuKey,
      familyKey,
      nameKey: normalizedNameKey(item),
      productIdentityKey: [platformKey, shopKey, skuKey || normalizeKey(firstText(item.id, item.name))]
        .filter(Boolean)
        .join('::')
    }
  })
  const skuCounts = countKeys(input, row => row.skuKey)
  const nameCounts = countKeys(input, row => row.nameKey)
  const familyCounts = countKeys(input, row => row.familyKey)
  const listingProducts = new Map()
  const productParent = new Map()
  for (const row of input) {
    if (!row.listingScopeKey || !row.productIdentityKey) continue
    const members = listingProducts.get(row.listingScopeKey) || new Set()
    members.add(row.productIdentityKey)
    listingProducts.set(row.listingScopeKey, members)
    unionFindNode(productParent, row.productIdentityKey)
  }
  for (const members of listingProducts.values()) {
    const [first, ...rest] = members
    for (const member of rest) unionFindMerge(productParent, first, member)
  }
  const componentProducts = new Map()
  const componentListings = new Map()
  for (const row of input) {
    if (!row.productIdentityKey) continue
    const root = unionFindNode(productParent, row.productIdentityKey)
    const products = componentProducts.get(root) || new Set()
    products.add(row.productIdentityKey)
    componentProducts.set(root, products)
    if (row.listingScopeKey) {
      const listings = componentListings.get(root) || new Set()
      listings.add(row.listingScopeKey)
      componentListings.set(root, listings)
    }
  }
  const listingFamilyByProduct = new Map()
  for (const [root, products] of componentProducts.entries()) {
    if (products.size <= 1) continue
    const canonicalScope = [...(componentListings.get(root) || [])].sort()[0]
    const familyKey = listingGroupKey(canonicalScope)
    if (!familyKey) continue
    for (const productKey of products) listingFamilyByProduct.set(productKey, familyKey)
  }
  const listingModel = new Map()
  for (const row of input) {
    if (row.listingId && row.code && !listingModel.has(row.listingId)) {
      listingModel.set(row.listingId, row.code)
    }
  }

  const groups = new Map()
  for (const row of input) {
    const modelCode = row.listingId ? (listingModel.get(row.listingId) || row.code) : row.code
    const listingFamilyKey = listingFamilyByProduct.get(row.productIdentityKey)
    const key = modelCode
      ? `model:${modelCode}`
      : (listingFamilyKey
          ? listingFamilyKey
          : (row.familyKey && familyCounts.get(row.familyKey) > 1
            ? `family:${row.familyKey}`
            : (row.skuKey && skuCounts.get(row.skuKey) > 1
          ? `sku:${row.skuKey}`
          : (row.nameKey && nameCounts.get(row.nameKey) > 1
              ? `name:${row.nameKey}`
              : (row.listingId ? `listing:${row.listingId}` : `name:${row.nameKey || normalizeKey(row.item.sku)}`)))))
    if (!groups.has(key)) {
      const id = groupIdFromKey(key)
      groups.set(key, {
        ...row.item,
        id,
        key: id,
        group_id: id,
        product_group_key: key,
        product_model_code: modelCode || '',
        ambiguous_model_code: Boolean(row.modelAmbiguous),
        model_codes: row.modelCodes,
        platform_product_id: row.listingId || row.item.platform_product_id || '',
        platform_product_ids: [],
        legacy_ids: [],
        variants: [],
        variant_count: 0,
        variant_summary: '',
        detail_images: [],
        description_images: [],
        price_range: { min: 0, max: 0 },
        stock_total: 0,
        sold: 0,
        sold_count: 0,
        total_sold: 0,
        rating: 0,
        rating_avg: 0,
        rating_count: 0,
        review_count: 0,
        _metric_keys: [],
        _product_images: [],
        _detail_images: [],
        _rating_weight_sum: 0,
        _rating_weight: 0,
        _title_candidates: [],
        _catalog_title_candidates: [],
        _ambiguous_model_codes: []
      })
    }
    const group = groups.get(key)
    if (row.modelAmbiguous) {
      group.ambiguous_model_code = true
      group._ambiguous_model_codes = [...new Set([...(group._ambiguous_model_codes || []), ...row.modelCodes])]
      group.model_codes = [...new Set([...(group.model_codes || []), ...row.modelCodes])]
    }
    pushTitleCandidates(group, row.item, row.variant)
    group.description = firstText(group.description, row.item.description)
    group.desc = firstText(group.desc, row.item.desc)
    group.image = firstImage(group.image, row.item.image)
    const rowProductImages = (row.item.product_images || []).length ? row.item.product_images : row.item.images
    group._product_images = imageListFrom(group._product_images, rowProductImages)
    group._detail_images = imageListFrom(group._detail_images, row.item.detail_images, row.item.description_images)
    group.video_url = firstText(group.video_url, row.item.video_url)
    group.videos = [...new Set([...(group.videos || []), ...(row.item.videos || [])].filter(Boolean))]
    group.platform_product_ids = [...new Set([...(group.platform_product_ids || []), row.listingId].filter(Boolean))]
    group.legacy_ids = [...new Set([...(group.legacy_ids || []), ...(row.item.legacy_ids || []), row.item.id, row.item.sku, row.item.platform_sku].map(cleanText).filter(Boolean))]

    const metricKey = [
      lowerText(row.item.platform || row.variant.platform),
      firstText(row.item.shop, row.variant.shop),
      row.listingId || row.item.id || row.item.sku
    ].join('::')
    if (metricKey.replace(/:/g, '').trim() && !group._metric_keys.includes(metricKey)) {
      group._metric_keys.push(metricKey)
      const sold = numberValue(row.item.sold || row.item.sold_count || row.item.total_sold)
      const rating = numberValue(row.item.rating_avg || row.item.rating)
      const ratingCount = numberValue(row.item.rating_count || row.item.review_count)
      group.sold += sold
      group.sold_count = group.sold
      group.total_sold = group.sold
      if (rating > 0 && ratingCount > 0) {
        group._rating_weight_sum += rating * ratingCount
        group._rating_weight += ratingCount
      }
    }

    const incomingVariant = { ...(Array.isArray(row.item.variants) ? row.item.variants[0] || {} : row.variant) }
    const keyVariant = variantKey(incomingVariant)
    if (!keyVariant) continue
    const existing = group.variants.find(item => variantKey(item) === keyVariant)
    if (existing) mergeVariant(existing, incomingVariant)
    else group.variants.push(incomingVariant)
  }

  return [...groups.values()].map(group => {
    group.variants = removeDefaultPlaceholderVariants(group.variants)
    group.variants.sort((left, right) => sortableVariantPrice(left) - sortableVariantPrice(right) || lowerText(left.name).localeCompare(lowerText(right.name)))
    const prices = group.variants.map(priceOfVariant).filter(value => value > 0)
    const minPrice = prices.length ? Math.min(...prices) : numberValue(group.price_display || group.price_final || group.price)
    const maxPrice = prices.length ? Math.max(...prices) : minPrice
    const hasStockData = group.variants.some(item => item.stock !== null && item.stock !== undefined && item.stock !== '')
    const stockTotal = hasStockData
      ? group.variants.reduce((sum, item) => sum + numberValue(item.stock), 0)
      : null
    const firstVariant = group.variants[0] || {}
    const productImages = imageListFrom(group._product_images)
    const variantImages = imageListFrom(group.variants.flatMap(variant => [
      variant.image,
      ...(variant.images || [])
    ]))
    const detailImages = imageListFrom(group._detail_images)
    group.title = selectPublicGroupTitle(group)
    group.name = group.title
    if (group.product_group_key.startsWith('family:')) {
      group.variants = group.variants
        .map(variant => ({ ...variant, name: familyVariantLabel(variant, group.title), title: familyVariantLabel(variant, group.title) }))
        .sort((left, right) => familyVariantQuantity(left) - familyVariantQuantity(right))
    }
    group.price = minPrice
    group.price_display = minPrice
    group.price_final = minPrice
    group.price_original = 0
    group.compare_at_display = 0
    group.price_range = { min: minPrice, max: maxPrice }
    group.stock = stockTotal
    group.stock_total = stockTotal
    group.variant_count = group.variants.length
    group.variant_summary = group.variant_count > 1 ? `${group.variant_count} phân loại` : ''
    group.rating_count = numberValue(group._rating_weight)
    group.review_count = group.rating_count
    group.rating_avg = group.rating_count > 0 ? roundPublicMetric(group._rating_weight_sum / group.rating_count) : 0
    group.rating = group.rating_avg
    group.default_variant_id = firstText(firstVariant.id, firstVariant.sku)
    group.default_variant_sku = firstText(firstVariant.sku, firstVariant.platform_sku)
    group.image = firstImage(group.image, productImages, firstVariant.image)
    group.images = imageListFrom(productImages, variantImages, group.image)
    group.detail_images = detailImages
    group.description_images = detailImages
    group.video_url = firstText(group.video_url, ...(group.videos || []))
    delete group._metric_keys
    delete group._product_images
    delete group._detail_images
    delete group._rating_weight_sum
    delete group._rating_weight
    delete group._title_candidates
    delete group._catalog_title_candidates
    delete group._ambiguous_model_codes
    return group
  })
}

export function filterAvailablePublicProducts(products = [], limit) {
  const available = products.filter(product => Number(product.stock_total ?? product.stock) > 0)
  const requestedLimit = Number(limit)
  return Number.isFinite(requestedLimit)
    ? available.slice(0, Math.max(requestedLimit, 0))
    : available
}

export function normalizePublicFamilyVariantLabels(products = []) {
  return products.map(product => {
    if (!cleanText(product.product_group_key).startsWith('family:')) return product
    const variants = (product.variants || [])
      .map(variant => ({ ...variant, name: familyVariantLabel(variant, product.title || product.name), title: familyVariantLabel(variant, product.title || product.name) }))
      .sort((left, right) => familyVariantQuantity(left) - familyVariantQuantity(right))
    return { ...product, variants, variant_count: variants.length }
  })
}
