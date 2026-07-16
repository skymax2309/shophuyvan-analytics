function cleanText(value) {
  return String(value ?? '').trim()
}

export function resolveInheritedValue(manualValue, sourceValue) {
  return manualValue === null || manualValue === undefined ? sourceValue : manualValue
}

export function resolveWebsiteProductState(input = {}) {
  const rootStatus = cleanText(input.root_status || 'active').toLowerCase()
  const publicationStatus = cleanText(input.publication_status || 'draft').toLowerCase()
  const relationshipStatus = cleanText(input.source_relationship_status).toLowerCase()
  const sourceStatus = cleanText(input.source_listing_status || 'NORMAL').toUpperCase()
  if (rootStatus !== 'active' || publicationStatus === 'archived') return 'archived'
  if (publicationStatus !== 'published') return 'draft'
  if (relationshipStatus === 'ambiguous' || relationshipStatus === 'needs_review') return 'duplicate_suspected'
  if (!cleanText(input.primary_source_link_id) || relationshipStatus !== 'linked') return 'pending_link'
  if (Number(input.available_stock || 0) <= 0) return 'out_of_stock'
  if (!cleanText(input.effective_title)) return 'incomplete_content'
  if (sourceStatus && sourceStatus !== 'NORMAL') return 'source_stale'
  return 'published'
}

export function websiteStateIsPublic(state) {
  return ['published', 'source_stale'].includes(cleanText(state).toLowerCase())
}
