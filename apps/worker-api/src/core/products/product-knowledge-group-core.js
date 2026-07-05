function cleanText(value, limit = 2000) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim().slice(0, limit)
}

function normalizePlatform(value) {
  return cleanText(value, 60).toLowerCase()
}

function normalizeItemId(source = {}) {
  return cleanText(
    source.platform_item_id ??
      source.item_id ??
      source.itemId ??
      source.listing_id ??
      source.listingId ??
      source.product_id ??
      source.productId,
    160
  )
}

function listingIdentity(source = {}) {
  return {
    platform: normalizePlatform(source.platform || source.marketplace || source.channel),
    shop_id: cleanText(source.shop_id || source.shop || source.shopId, 160),
    platform_item_id: normalizeItemId(source)
  }
}

function candidateSources(input = {}) {
  const sourceContext = input.source_context && typeof input.source_context === 'object'
    ? input.source_context
    : {}
  return [
    input,
    input.visual_dna,
    sourceContext,
    sourceContext.visual_dna,
    input.product,
    sourceContext.product
  ].filter(source => source && typeof source === 'object')
}

export function normalizeKnowledgeGroupScope(value, fallback = '') {
  const normalized = cleanText(value || fallback, 40).toLowerCase()
  if (!normalized) return ''
  if (normalized === 'product') return 'product'
  return normalized
}

export function buildProductKnowledgeGroupKey(input = {}) {
  const explicit = cleanText(
    input.knowledge_group_key ??
      input.product_group_key ??
      input.group_key ??
      input.source_context?.knowledge_group_key ??
      input.visual_dna?.knowledge_group_key,
    320
  )
  if (explicit) return explicit
  for (const source of candidateSources(input)) {
    const identity = listingIdentity(source)
    if (identity.platform && identity.shop_id && identity.platform_item_id) {
      return `product:${identity.platform}:${identity.shop_id}:${identity.platform_item_id}`
    }
  }
  return ''
}

export function resolveKnowledgeGrouping(input = {}, base = {}) {
  const merged = {
    ...base,
    ...input,
    product: input.product ?? base.product,
    visual_dna: input.visual_dna ?? base.visual_dna,
    source_context: input.source_context ?? base.source_context
  }
  const knowledgeGroupKey = buildProductKnowledgeGroupKey(merged)
  return {
    knowledge_group_key: knowledgeGroupKey,
    knowledge_group_scope: normalizeKnowledgeGroupScope(
      merged.knowledge_group_scope ??
        merged.product_group_scope ??
        merged.source_context?.knowledge_group_scope ??
        merged.visual_dna?.knowledge_group_scope,
      knowledgeGroupKey ? 'product' : ''
    )
  }
}
