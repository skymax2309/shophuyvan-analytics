function cleanText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim()
}

function parseArray(value) {
  if (Array.isArray(value)) return value
  if (value === null || value === undefined || value === '') return []
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function numberValue(value) {
  const number = Number(value)
  return Number.isFinite(number) ? number : 0
}

function hasManualContent(profile = {}) {
  return [
    'title_override',
    'description_override',
    'image_urls_override_json',
    'video_url_override',
    'category_id_override'
  ].some(field => profile[field] !== null && profile[field] !== undefined)
}

function unique(values) {
  return [...new Set(values.map(cleanText).filter(Boolean))]
}

function previewRoot(root, members, profile) {
  const rootMembers = members.filter(member => member.root_id === root.root_id)
  const availableStock = rootMembers.reduce((sum, member) => sum + Math.max(0, numberValue(member.available_stock)), 0)
  return {
    root_id: cleanText(root.root_id),
    root_kind: cleanText(root.root_kind || 'single'),
    status: cleanText(root.status || 'active'),
    member_count: rootMembers.length,
    available_stock: availableStock,
    has_parent: rootMembers.some(member => cleanText(member.member_role).toLowerCase() === 'parent'),
    has_manual_content: hasManualContent(profile),
    profile_version: numberValue(profile?.version || 1),
    publication_status: cleanText(profile?.publication_status || 'draft'),
    members: rootMembers.map(member => ({
      membership_id: cleanText(member.membership_id),
      sku: cleanText(member.sku),
      product_name: cleanText(member.product_name || member.sku),
      member_role: cleanText(member.member_role || 'primary'),
      available_stock: Math.max(0, numberValue(member.available_stock))
    }))
  }
}

function suggestedSurvivor(roots = []) {
  return [...roots].sort((left, right) => {
    if (left.has_manual_content !== right.has_manual_content) return left.has_manual_content ? -1 : 1
    if (left.has_parent !== right.has_parent) return left.has_parent ? -1 : 1
    if (left.available_stock !== right.available_stock) return right.available_stock - left.available_stock
    if (left.member_count !== right.member_count) return right.member_count - left.member_count
    return left.root_id.localeCompare(right.root_id)
  })[0]?.root_id || ''
}

export function buildWebsiteRootMergePreview(input = {}) {
  const source = input.source || {}
  const candidateRootIds = unique([
    ...parseArray(source.candidate_root_ids_json),
    source.root_id
  ])
  const rootById = new Map((input.roots || []).map(root => [cleanText(root.root_id), root]))
  const profileByRoot = new Map((input.profiles || []).map(profile => [cleanText(profile.root_id), profile]))
  const roots = candidateRootIds
    .map(rootId => rootById.get(rootId))
    .filter(root => root && cleanText(root.status || 'active') === 'active')
    .map(root => previewRoot(root, input.members || [], profileByRoot.get(cleanText(root.root_id)) || {}))
  const manualProfileRootIds = roots.filter(root => root.has_manual_content).map(root => root.root_id)
  let blockReason = ''
  if (roots.length < 2) blockReason = 'WEBSITE_ROOT_MERGE_NOT_REQUIRED'
  else if (manualProfileRootIds.length > 1) blockReason = 'WEBSITE_ROOT_MERGE_PROFILE_CONFLICT'
  const survivorRootId = suggestedSurvivor(roots)
  return {
    can_merge: !blockReason,
    block_reason: blockReason,
    survivor_root_id: survivorRootId,
    absorbed_root_ids: roots.map(root => root.root_id).filter(rootId => rootId !== survivorRootId).sort(),
    candidate_root_ids: roots.map(root => root.root_id).sort(),
    matched_skus: unique(parseArray(source.matched_skus_json)),
    root_count: roots.length,
    member_count: roots.reduce((sum, root) => sum + root.member_count, 0),
    available_stock: roots.reduce((sum, root) => sum + root.available_stock, 0),
    manual_profile_root_ids: manualProfileRootIds,
    roots,
    source: {
      source_link_id: cleanText(source.source_link_id),
      platform: cleanText(source.platform),
      shop: cleanText(source.shop),
      platform_item_id: cleanText(source.platform_item_id),
      relationship_status: cleanText(source.relationship_status),
      title: cleanText(source.product_name || source.source_product_name),
      listing_status: cleanText(source.item_status || source.source_listing_status || 'UNKNOWN'),
      updated_at: cleanText(source.updated_at || source.last_seen_at)
    }
  }
}

export async function createWebsiteRootMergeToken(preview = {}) {
  const tokenInput = JSON.stringify({
    source_link_id: cleanText(preview.source?.source_link_id),
    source_updated_at: cleanText(preview.source?.updated_at),
    survivor_root_id: cleanText(preview.survivor_root_id),
    candidate_root_ids: unique(preview.candidate_root_ids || []).sort(),
    roots: (preview.roots || []).map(root => ({
      root_id: cleanText(root.root_id),
      status: cleanText(root.status),
      profile_version: numberValue(root.profile_version),
      members: (root.members || []).map(member => `${cleanText(member.membership_id)}:${cleanText(member.sku)}`).sort()
    })).sort((left, right) => left.root_id.localeCompare(right.root_id))
  })
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(tokenInput))
  const hex = [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, '0')).join('')
  return `merge_${hex.slice(0, 32)}`
}
